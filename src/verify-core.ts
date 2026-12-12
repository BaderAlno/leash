import { canon, GENESIS, sha256 } from "./canon.js";
import { hashEntry, type LogLine } from "./harness.js";

export type Check = { seq: number; ok: boolean; problems: string[] };

/** RPC memo field looks like "[66] {...}" (several memos joined by "; "). Return the JSON memos found. */
export function parseMemoField(field: string | null | undefined): { v: number; s: number; d: string; h: string }[] {
  if (!field) return [];
  return field.split(/;\s*(?=\[\d+\]|\{)/).map(p => p.replace(/^\[\d+\]\s*/, "").trim()).flatMap(p => {
    try { const j = JSON.parse(p); return j && typeof j.h === "string" ? [j] : []; } catch { return []; }
  });
}

/** Pure check of a local log against memos found on-chain for the harness address (sig -> memo field). */
export function verify(lines: LogLine[], onchain: Map<string, string | null>): Check[] {
  let prev = lines[0]?.prev ?? GENESIS;
  let policyHash: string | undefined;
  return lines.map(line => {
    const problems: string[] = [];
    const h = hashEntry(line);
    if (h !== line.hash) problems.push("log line was edited (hash mismatch)");
    if (line.prev !== prev) problems.push("chain broken (a line was removed or reordered)");
    if (line.decision === "POLICY") {
      policyHash = sha256(canon((line.args as { policy: unknown }).policy));
      if (policyHash !== line.policyHash) problems.push("policy text does not match its hash");
    } else if (policyHash && line.policyHash !== policyHash) problems.push("policy changed without a new POLICY record");
    if (!onchain.has(line.sig)) problems.push("transaction not found for the harness address");
    else {
      const memos = parseMemoField(onchain.get(line.sig));
      const m = memos.find(x => x.s === line.seq);
      if (!m) problems.push("no memo for this record in the transaction");
      else {
        if (m.h !== h) problems.push("on-chain hash differs from the log");
        if (m.d !== line.decision) problems.push("on-chain decision differs from the log");
      }
    }
    prev = line.hash;
    return { seq: line.seq, ok: problems.length === 0, problems };
  });
}
