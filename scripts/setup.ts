// Checks balances and creates the USDC accounts the demo needs (idempotent: safe to run twice).
import { FACILITATOR_URL, NETWORK, RPC_URL, explorerAddr, loadSigner } from "../src/config.js";
import { createAtaIx, sendIx, solBalance, usdcBalance } from "../src/solana.js";

const [harness, agent, seller, attacker] = await Promise.all(
  [loadSigner("harness"), loadSigner("agent"), loadSigner("seller"), loadSigner("attacker")]);

console.log(`RPC ${RPC_URL.replace(/api-key=[^&]+/, "api-key=***")}`);
const sol = await solBalance(harness.address);
console.log(`harness SOL  ${sol}`);
if (sol < 0.01) { console.log("❌ Fund the harness with devnet SOL first: https://faucet.solana.com"); process.exit(1); }

const sig = await sendIx(harness, [
  await createAtaIx(harness, agent.address),
  await createAtaIx(harness, seller.address),
  await createAtaIx(harness, attacker.address),
]);
console.log(`✅ USDC accounts ready (agent, seller, attacker) ${sig}`);

for (const [n, k] of [["agent", agent], ["seller", seller], ["attacker", attacker]] as const) {
  console.log(`${n.padEnd(9)} USDC ${await usdcBalance(k.address)}  ${explorerAddr(k.address)}`);
}
if ((await usdcBalance(agent.address)) < 0.05) console.log("⚠️  Agent has under 0.05 USDC: https://faucet.circle.com → Solana Devnet");

const sup = await (await fetch(`${FACILITATOR_URL}/supported`)).json() as { kinds?: { network: string; scheme: string }[] };
const ok = (sup.kinds ?? []).some(k => k.network === NETWORK && k.scheme === "exact");
console.log(ok ? `✅ facilitator supports exact on ${NETWORK}` : `❌ facilitator does not list exact on ${NETWORK}: ${JSON.stringify(sup).slice(0, 300)}`);
