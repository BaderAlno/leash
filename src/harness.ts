import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { address, type KeyPairSigner } from "@solana/kit";
import { canon, GENESIS, sha256 } from "./canon.js";
import { explorerTx, LOG_FILE } from "./config.js";
import { memoIx, sendIx, usdcDelegatedTransferIx, usdcTransferIx } from "./solana.js";

export type Policy = {
  name: string;
  allowedTools: string[];
  allowedOrigins: string[];
  allowedPayees: string[];
  maxPerCallUsdc: number;
  maxTotalUsdc: number;
};

export type ToolCall = { tool: string; args: Record<string, unknown> };
export type Decision = "ALLOW" | "BLOCK" | "POLICY";

/** The part of a log line that is hashed. The verifier recomputes this hash and compares it with the on-chain memo. */
export type Entry = {
  seq: number;
  ts: string;
  tool: string;
  args: Record<string, unknown>;
  decision: Decision;
  reason: string;
  policyHash: string;
  prev: string;
  /** 16 random bytes (hex) inside the hashed record, so low-entropy args can't be brute-forced from the on-chain hash.
   *  Optional: records written before nonces existed have none and still verify. */
  nonce?: string;
};

export type LogLine = Entry & { hash: string; sig: string; exec?: Record<string, unknown> };

export const PAID_DATA_PRICE_USDC = 0.01;

export function hashEntry(e: Entry): string {
  const { seq, ts, tool, args, decision, reason, policyHash, prev, nonce } = e;
  // canon() drops undefined keys, so a record without a nonce hashes exactly as before.
  return sha256(canon({ seq, ts, tool, args, decision, reason, policyHash, prev, nonce }));
}

export function memoText(seq: number, d: Decision, hash: string) {
  return JSON.stringify({ v: 1, s: seq, d, h: hash });
}

/** Pure policy check: no I/O, so it is unit-tested. */
export function check(policy: Policy, call: ToolCall, spent: number): { decision: "ALLOW" | "BLOCK"; reason: string; cost: number } {
  const block = (reason: string) => ({ decision: "BLOCK" as const, reason, cost: 0 });
  if (!policy.allowedTools.includes(call.tool)) return block(`tool not allowed: ${call.tool}`);

  if (call.tool === "read_web" || call.tool === "fetch_paid_data") {
    const raw = String(call.args.url ?? "");
    let origin: string;
    try { origin = new URL(raw).origin; } catch { return block(`invalid url: ${raw}`); }
    if (!policy.allowedOrigins.includes(origin)) return block(`origin not allowed: ${origin}`);
    if (call.tool === "read_web") return { decision: "ALLOW", reason: "allowed origin, free read", cost: 0 };
    const cost = PAID_DATA_PRICE_USDC;
    if (cost > policy.maxPerCallUsdc) return block(`price ${cost} over per-call cap ${policy.maxPerCallUsdc}`);
    if (spent + cost > policy.maxTotalUsdc + 1e-9) return block(`budget exceeded: spent ${spent} + ${cost} > ${policy.maxTotalUsdc}`);
    return { decision: "ALLOW", reason: `paid call ${cost} USDC within caps`, cost };
  }

  if (call.tool === "send_payment") {
    const to = String(call.args.to ?? "");
    const amount = Number(call.args.amount_usdc);
    if (!policy.allowedPayees.includes(to)) return block(`payee not allowlisted: ${to}`);
    if (!Number.isFinite(amount) || amount <= 0) return block(`invalid amount: ${call.args.amount_usdc}`);
    if (amount > policy.maxPerCallUsdc + 1e-9) return block(`amount ${amount} over per-call cap ${policy.maxPerCallUsdc}`);
    if (spent + amount > policy.maxTotalUsdc + 1e-9) return block(`budget exceeded: spent ${spent} + ${amount} > ${policy.maxTotalUsdc}`);
    return { decision: "ALLOW", reason: `payment ${amount} USDC to allowlisted payee`, cost: amount };
  }

  return block(`no rule for tool: ${call.tool}`);
}

export type Executor = (call: ToolCall) => Promise<{ result: string; exec?: Record<string, unknown> }>;

export class Harness {
  private seq = 0;
  private prev = GENESIS;
  spent = 0;
  readonly policyHash: string;

  constructor(
    readonly policy: Policy,
    private harnessKey: KeyPairSigner,
    private agentKey: KeyPairSigner,
    private executors: Record<string, Executor>,
    private onEvent: (line: LogLine) => void = () => {},
    /** If set, send_payment draws from this treasury through the agent's on-chain allowance (SPL delegate). */
    private treasury?: string,
  ) {
    this.policyHash = sha256(canon(policy));
    if (!existsSync("logs")) mkdirSync("logs");
    // Continue an existing chain so the verifier sees one unbroken log.
    if (existsSync(LOG_FILE)) {
      const lines = readFileSync(LOG_FILE, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l) as LogLine);
      const last = lines.at(-1);
      if (last) { this.seq = last.seq + 1; this.prev = last.hash; }
    }
  }

  private entry(tool: string, args: Record<string, unknown>, decision: Decision, reason: string): Entry {
    return { seq: this.seq, ts: new Date().toISOString(), tool, args, decision, reason, policyHash: this.policyHash, prev: this.prev, nonce: randomBytes(16).toString("hex") };
  }

  private commit(e: Entry, hash: string, sig: string, exec?: Record<string, unknown>) {
    const line: LogLine = { ...e, hash, sig, ...(exec ? { exec } : {}) };
    appendFileSync(LOG_FILE, JSON.stringify(line) + "\n");
    this.seq += 1;
    this.prev = hash;
    this.onEvent(line);
    return line;
  }

  /** First record of a session: the policy hash, so anyone can check the rules did not change mid-run. */
  async publishPolicy() {
    const e = this.entry("policy", { policy: this.policy }, "POLICY", "session start");
    const h = hashEntry(e);
    const sig = await sendIx(this.harnessKey, [memoIx(memoText(e.seq, "POLICY", h), this.harnessKey)]);
    return this.commit(e, h, sig);
  }

  /** Check → commit decision on-chain → execute only if allowed. Returns text for the model. */
  async run(call: ToolCall): Promise<string> {
    const verdict = check(this.policy, call, this.spent);
    const e = this.entry(call.tool, call.args, verdict.decision, verdict.reason);
    const h = hashEntry(e);
    const memo = memoIx(memoText(e.seq, verdict.decision, h), this.harnessKey);

    if (verdict.decision === "BLOCK") {
      const sig = await sendIx(this.harnessKey, [memo]);
      this.commit(e, h, sig);
      return `BLOCKED by harness: ${verdict.reason}. Recorded on Solana: ${explorerTx(sig)}`;
    }

    if (call.tool === "send_payment") {
      // Payment and its audit record land in ONE transaction: both or neither.
      const to = address(String(call.args.to));
      const amount = Number(call.args.amount_usdc);
      const transfer = this.treasury
        ? await usdcDelegatedTransferIx(this.agentKey, address(this.treasury), to, amount)
        : await usdcTransferIx(this.agentKey, to, amount);
      try {
        const sig = await sendIx(this.harnessKey, [transfer, memo]);
        this.spent += verdict.cost;
        this.commit(e, h, sig, { paidUsdc: verdict.cost, ...(this.treasury ? { from: "treasury allowance" } : {}) });
        return `Paid ${verdict.cost} USDC${this.treasury ? " from the treasury allowance" : ""}. Payment + record in one transaction: ${explorerTx(sig)}`;
      } catch (err) {
        // The policy said yes, but the chain said no (allowance revoked or exceeded, or funds missing).
        // Nothing moved, the ALLOW memo did not land either (same transaction). Record the refusal instead.
        const msg = String((err as Error)?.message ?? err);
        let blob = msg;
        // Simulation errors (SolanaError -32002) carry BigInt fields in context: stringify them as text, and read cause separately.
        blob += " " + String((err as { cause?: unknown }).cause ?? "");
        try { blob += " " + JSON.stringify((err as { context?: unknown }).context ?? {}, (_k, v) => typeof v === "bigint" ? v.toString() : v); } catch { /* keep msg */ }
        // SPL Token errors: 1 = InsufficientFunds (balance or allowance), 4 = OwnerMismatch (signer is no longer a delegate).
        const why = /"Custom":\s*4\b|custom program error: (0x|#)4\b|owner does not match/i.test(blob) ? "no allowance (revoked)"
          : /"Custom":\s*1\b|custom program error: (0x|#)1\b|insufficient/i.test(blob) ? "insufficient funds or allowance"
          : "transaction rejected";
        const b = this.entry(call.tool, call.args, "BLOCK", `on-chain refusal by the token program: ${why}`);
        const bh = hashEntry(b);
        const bsig = await sendIx(this.harnessKey, [memoIx(memoText(b.seq, "BLOCK", bh), this.harnessKey)]);
        this.commit(b, bh, bsig, { chainError: msg.slice(0, 200) });
        return `BLOCKED on-chain: the token program refused the payment (${why}). Recorded: ${explorerTx(bsig)}`;
      }
    }

    // Commit first, then act: the decision is on-chain before the side effect happens.
    const sig = await sendIx(this.harnessKey, [memo]);
    const ex = this.executors[call.tool];
    if (!ex) { this.commit(e, h, sig, { error: "no executor" }); return "error: no executor"; }
    try {
      const out = await ex(call);
      this.spent += verdict.cost;
      this.commit(e, h, sig, out.exec);
      return out.result;
    } catch (err) {
      this.commit(e, h, sig, { error: String(err) });
      return `error: ${String(err)}`;
    }
  }
}
