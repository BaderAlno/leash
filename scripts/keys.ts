// Creates 4 disposable devnet keypairs in keys/ (Solana CLI format: 64-byte JSON array). Never reuse them on mainnet.
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { keyPath, loadSigner, type KeyName } from "../src/config.js";

if (!existsSync("keys")) mkdirSync("keys");
const names: KeyName[] = ["harness", "agent", "seller", "attacker", "treasury"];
for (const n of names) {
  if (existsSync(keyPath(n))) { console.log(`keep    ${n}`); continue; }
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const priv = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32);
  const pub = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  writeFileSync(keyPath(n), JSON.stringify([...priv, ...pub]), { mode: 0o600 });
  console.log(`created ${n}`);
}
console.log("");
for (const n of names) console.log(`${n.padEnd(9)} ${(await loadSigner(n)).address}`);
console.log(`
Fund them:
  harness  → devnet SOL  (https://faucet.solana.com, sign in with GitHub)  pays every fee
  agent    → devnet USDC (https://faucet.circle.com → Solana Devnet)        its whole budget
  seller   → devnet USDC (same faucet, creates its USDC account)
  treasury → nothing: npm run allowance grant moves USDC to it from the seller
Then: npm run setup`);
