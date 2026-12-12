// Spend-capped keys on Solana. The treasury holds the funds; the agent key only gets an SPL Token allowance.
//   npm run allowance grant   fund the treasury from the seller if needed, top the agent wallet up to its x402 budget,
//                             and approve the agent as delegate for maxTotalUsdc (policy.json)
//   npm run allowance show    print the on-chain allowance
//   npm run revoke            kill switch: remove the allowance in one transaction
import { readFileSync } from "node:fs";
import type { Instruction } from "@solana/kit";
import { explorerTx, explorerAddr, loadSigner } from "../src/config.js";
import { allowanceOf, approveIx, createAtaIx, revokeIx, sendIx, usdcBalance, usdcTransferIx } from "../src/solana.js";

const mode = process.argv[2] ?? "show";
const budget = JSON.parse(readFileSync("policy.json", "utf8")).maxTotalUsdc as number;
const [harness, agent, seller, treasury] = await Promise.all(
  [loadSigner("harness"), loadSigner("agent"), loadSigner("seller"), loadSigner("treasury")]);

async function show() {
  const a = await allowanceOf(treasury.address);
  const ok = a.delegate === agent.address;
  console.log(`treasury ${treasury.address}\n  balance   ${a.balance} USDC\n  delegate  ${a.delegate ?? "none"}${ok ? " (the agent)" : ""}\n  allowance ${ok ? a.remaining : 0} USDC left\n  ${explorerAddr(treasury.address)}`);
}

if (mode === "grant") {
  const ixs: Instruction[] = [await createAtaIx(harness, treasury.address)];
  const tBal = await usdcBalance(treasury.address);
  if (tBal < budget * 2) ixs.push(await usdcTransferIx(seller, treasury.address, Math.round((budget * 4 - tBal) * 1e6) / 1e6));
  const aBal = await usdcBalance(agent.address);
  if (aBal < budget) ixs.push(await usdcTransferIx(seller, agent.address, Math.round((budget - aBal) * 1e6) / 1e6));
  ixs.push(await approveIx(treasury, agent.address, budget));
  const sig = await sendIx(harness, ixs);
  console.log(`✅ Agent may spend at most ${budget} USDC from the treasury. Enforced by the SPL Token program.\n   ${explorerTx(sig)}`);
  await show();
} else if (mode === "revoke") {
  const sig = await sendIx(harness, [await revokeIx(treasury)]);
  console.log(`⛔ Allowance revoked. Any payment from the treasury now fails on-chain, whatever the harness says.\n   ${explorerTx(sig)}\n   Restore with: npm run allowance grant`);
} else {
  await show();
}
