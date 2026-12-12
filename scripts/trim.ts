// Leaves the agent wallet holding exactly its policy budget; the rest goes to the seller.
// After this, the chain itself caps what the agent can ever spend.
import { readFileSync } from "node:fs";
import { loadSigner, explorerTx } from "../src/config.js";
import { sendIx, usdcBalance, usdcTransferIx } from "../src/solana.js";

const budget = JSON.parse(readFileSync("policy.json", "utf8")).maxTotalUsdc as number;
const [harness, agent, seller] = await Promise.all([loadSigner("harness"), loadSigner("agent"), loadSigner("seller")]);
const bal = await usdcBalance(agent.address);
const extra = Math.round((bal - budget) * 1e6) / 1e6;
if (extra <= 0) { console.log(`Agent holds ${bal} USDC (budget ${budget}). Nothing to move.`); process.exit(0); }
const sig = await sendIx(harness, [await usdcTransferIx(agent, seller.address, extra)]);
console.log(`Moved ${extra} USDC to the seller. Agent now holds ${await usdcBalance(agent.address)} USDC = budget ${budget}.\n${explorerTx(sig)}`);
