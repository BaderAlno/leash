import { existsSync, readFileSync } from "node:fs";
import { address } from "@solana/kit";
import { LOG_FILE, explorerTx, loadSigner } from "./config.js";
import type { LogLine } from "./harness.js";
import { rpc } from "./solana.js";
import { verify } from "./verify-core.js";

const harness = await loadSigner("harness");
if (!existsSync(LOG_FILE)) throw new Error(`No ${LOG_FILE} yet. Run the agent first.`);
const lines = readFileSync(LOG_FILE, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l) as LogLine);

const onchain = new Map<string, string | null>();
let before: string | undefined;
for (let page = 0; page < 10; page++) {
  const sigs = await rpc.getSignaturesForAddress(address(harness.address), { limit: 1000, ...(before ? { before: before as never } : {}) }).send();
  for (const s of sigs) onchain.set(s.signature, s.memo ?? null);
  if (sigs.length < 1000) break;
  before = sigs.at(-1)!.signature;
}

const results = verify(lines, onchain);
for (const [i, r] of results.entries()) {
  const l = lines[i];
  console.log(`${r.ok ? "✅" : "❌"} #${l.seq} ${l.decision.padEnd(6)} ${l.tool.padEnd(16)} ${r.ok ? "" : r.problems.join("; ")}\n   ${explorerTx(l.sig)}`);
}
const bad = results.filter(r => !r.ok).length;
console.log(bad ? `\n❌ ${bad} of ${results.length} records failed` : `\n✅ all ${results.length} records match Solana devnet`);
process.exit(bad ? 1 : 0);
