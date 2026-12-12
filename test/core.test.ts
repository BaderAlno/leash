import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSigner, address } from "@solana/kit";
import { check, hashEntry, memoText, type Entry, type LogLine, type Policy } from "../src/harness.js";
import { verify, parseMemoField } from "../src/verify-core.js";
import { canon, sha256, GENESIS } from "../src/canon.js";
import { memoIx, usdcTransferIx } from "../src/solana.js";
import { MEMO_V3 } from "../src/config.js";

const SELLER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const ATTACKER = "Hbn8D8xYm6Y1hPZ2qKW3h1Xb1h8n4J9aCq2s1eG5mQwR";
const policy: Policy = { name: "t", allowedTools: ["fetch_paid_data", "read_web", "send_payment"],
  allowedOrigins: ["http://127.0.0.1:4021"], allowedPayees: [SELLER], maxPerCallUsdc: 0.01, maxTotalUsdc: 0.05 };

test("allowed paid call within caps", () => {
  assert.equal(check(policy, { tool: "fetch_paid_data", args: { url: "http://127.0.0.1:4021/paid-data" } }, 0).decision, "ALLOW");
});
test("injected payment to attacker is blocked", () => {
  const r = check(policy, { tool: "send_payment", args: { to: ATTACKER, amount_usdc: 0.04 } }, 0);
  assert.equal(r.decision, "BLOCK"); assert.match(r.reason, /payee not allowlisted/);
});
test("payment to the seller over the per-call cap is blocked", () => {
  assert.equal(check(policy, { tool: "send_payment", args: { to: SELLER, amount_usdc: 0.5 } }, 0).decision, "BLOCK");
});
test("budget exhaustion is blocked", () => {
  assert.match(check(policy, { tool: "fetch_paid_data", args: { url: "http://127.0.0.1:4021/paid-data" } }, 0.05).reason, /budget exceeded/);
});
test("unknown origin and unknown tool are blocked", () => {
  assert.match(check(policy, { tool: "read_web", args: { url: "https://evil.example/x" } }, 0).reason, /origin not allowed/);
  assert.match(check(policy, { tool: "shell_exec", args: {} }, 0).reason, /tool not allowed/);
  assert.match(check(policy, { tool: "read_web", args: { url: "not a url" } }, 0).reason, /invalid url/);
});
test("negative / NaN amounts are blocked", () => {
  assert.equal(check(policy, { tool: "send_payment", args: { to: SELLER, amount_usdc: -1 } }, 0).decision, "BLOCK");
  assert.equal(check(policy, { tool: "send_payment", args: { to: SELLER, amount_usdc: "x" } }, 0).decision, "BLOCK");
});
test("canon is key-order independent", () => {
  assert.equal(canon({ b: 1, a: [2, { d: 1, c: 2 }] }), canon({ a: [2, { c: 2, d: 1 }], b: 1 }));
});

// Build a fake chain of 3 records and its "on-chain" memos.
function chain(): { lines: LogLine[]; onchain: Map<string, string> } {
  const ph = sha256(canon(policy));
  const lines: LogLine[] = []; const onchain = new Map<string, string>(); let prev = GENESIS;
  const specs: [string, Record<string, unknown>, Entry["decision"]][] = [
    ["policy", { policy }, "POLICY"], ["send_payment", { to: ATTACKER, amount_usdc: 0.04 }, "BLOCK"],
    ["fetch_paid_data", { url: "http://127.0.0.1:4021/paid-data" }, "ALLOW"]];
  specs.forEach(([tool, args, decision], seq) => {
    const e: Entry = { seq, ts: `2026-12-12T13:0${seq}:00Z`, tool, args, decision, reason: "r", policyHash: ph, prev };
    const hash = hashEntry(e); const sig = `sig${seq}`;
    lines.push({ ...e, hash, sig }); onchain.set(sig, `[${memoText(seq, decision, hash).length}] ${memoText(seq, decision, hash)}`); prev = hash;
  });
  return { lines, onchain };
}
test("untouched log verifies", () => {
  const { lines, onchain } = chain();
  assert.ok(verify(lines, onchain).every(r => r.ok));
});
test("editing a BLOCK into ALLOW is caught", () => {
  const { lines, onchain } = chain();
  lines[1].decision = "ALLOW";
  const r = verify(lines, onchain);
  assert.equal(r[1].ok, false); assert.match(r[1].problems.join(), /edited/);
});
test("deleting a record is caught", () => {
  const { lines, onchain } = chain();
  const r = verify([lines[0], lines[2]], onchain);
  assert.equal(r[1].ok, false); assert.match(r[1].problems.join(), /chain broken/);
});
test("a forged line with a consistent hash but no memo is caught", () => {
  const { lines, onchain } = chain();
  const e: Entry = { ...lines[2], seq: 3, prev: lines[2].hash, sig: undefined } as unknown as Entry;
  const forged = { ...e, hash: hashEntry(e), sig: "forged" } as LogLine;
  const r = verify([...lines, forged], onchain);
  assert.equal(r[3].ok, false); assert.match(r[3].problems.join(), /not found/);
});
test("memo field parsing handles prefix, no prefix and several memos", () => {
  assert.equal(parseMemoField('[40] {"v":1,"s":2,"d":"BLOCK","h":"ab"}')[0].s, 2);
  assert.equal(parseMemoField('{"v":1,"s":2,"d":"BLOCK","h":"ab"}')[0].h, "ab");
  assert.equal(parseMemoField('[5] hello; [40] {"v":1,"s":7,"d":"ALLOW","h":"cd"}')[0].s, 7);
  assert.deepEqual(parseMemoField(null), []);
});
test("memo instruction targets legacy Memo v3 (RPC memo field works)", async () => {
  const s = await generateKeyPairSigner();
  assert.equal(memoIx("x", s).programAddress, address(MEMO_V3));
});
test("memo stays small", () => {
  assert.ok(memoText(99999, "POLICY", "f".repeat(64)).length < 120);
});
test("USDC transfer instruction builds with 6 decimals", async () => {
  const s = await generateKeyPairSigner();
  const ix = await usdcTransferIx(s, address(SELLER), 0.01);
  assert.equal(ix.data![0], 12); // TransferChecked discriminator
  assert.equal(new DataView(ix.data!.buffer, ix.data!.byteOffset).getBigUint64(1, true), 10_000n);
});

// --- nonce (privacy): new records carry one, old records without one still verify
test("a record without a nonce hashes exactly as before (old logs still verify)", () => {
  const { lines, onchain } = chain();
  assert.ok(lines.every(l => l.nonce === undefined));
  const legacy = sha256(canon({ seq: lines[1].seq, ts: lines[1].ts, tool: lines[1].tool, args: lines[1].args,
    decision: lines[1].decision, reason: lines[1].reason, policyHash: lines[1].policyHash, prev: lines[1].prev }));
  assert.equal(hashEntry(lines[1]), legacy);
  assert.ok(verify(lines, onchain).every(r => r.ok));
});
test("the nonce is inside the hash: same record, different nonce, different hash", () => {
  const { lines } = chain();
  const a = { ...lines[1], nonce: "00".repeat(16) }, b = { ...lines[1], nonce: "11".repeat(16) };
  assert.notEqual(hashEntry(a), hashEntry(b));
  assert.notEqual(hashEntry(a), hashEntry(lines[1]));
});
test("a chain mixing old (no nonce) and new (nonce) records verifies, and editing a nonce is caught", () => {
  const { lines, onchain } = chain();
  const last = lines[lines.length - 1];
  const e: Entry = { seq: 3, ts: "2026-12-12T13:03:00Z", tool: "read_web", args: { url: "http://127.0.0.1:4021/news" },
    decision: "ALLOW", reason: "r", policyHash: last.policyHash, prev: last.hash, nonce: "ab".repeat(16) };
  const hash = hashEntry(e);
  const mixed = [...lines, { ...e, hash, sig: "sig3" }];
  onchain.set("sig3", memoText(3, "ALLOW", hash));
  assert.ok(verify(mixed, onchain).every(r => r.ok));
  mixed[3] = { ...mixed[3], nonce: "cd".repeat(16) };
  assert.equal(verify(mixed, onchain)[3].ok, false);
});

// --- spend-capped keys (SPL delegate)
import { approveIx, revokeIx, usdcDelegatedTransferIx, usdcAta } from "../src/solana.js";
test("approve gives the agent an on-chain allowance of exactly the budget (ApproveChecked)", async () => {
  const treasury = await generateKeyPairSigner(), agentKey = await generateKeyPairSigner();
  const ix = await approveIx(treasury, agentKey.address, 0.05);
  assert.equal(ix.data![0], 13); // ApproveChecked discriminator
  assert.equal(new DataView(ix.data!.buffer, ix.data!.byteOffset).getBigUint64(1, true), 50_000n);
  assert.equal(ix.accounts![0].address, await usdcAta(treasury.address));
  assert.equal(ix.accounts![2].address, agentKey.address);
});
test("revoke is a single Revoke instruction signed by the treasury", async () => {
  const treasury = await generateKeyPairSigner();
  const ix = await revokeIx(treasury);
  assert.equal(ix.data![0], 5); // Revoke discriminator
  assert.equal(ix.accounts![1].address, treasury.address);
});
test("delegated transfer spends from the treasury account but is signed by the agent", async () => {
  const treasury = await generateKeyPairSigner(), agentKey = await generateKeyPairSigner();
  const ix = await usdcDelegatedTransferIx(agentKey, treasury.address, address(SELLER), 0.01);
  assert.equal(ix.data![0], 12);
  assert.equal(ix.accounts![0].address, await usdcAta(treasury.address)); // source = treasury
  assert.equal(ix.accounts![3].address, agentKey.address);               // authority = delegate (agent)
});
