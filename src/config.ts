import "dotenv/config";
import { readFileSync, existsSync } from "node:fs";
import { createKeyPairSignerFromBytes, type KeyPairSigner } from "@solana/kit";

export const NETWORK = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1" as const; // Solana devnet (x402 v2, CAIP-2)
export const USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"; // devnet USDC, 6 decimals
export const USDC_DECIMALS = 6;
export const MEMO_V3 = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"; // legacy v3: RPC fills the `memo` field
export const RPC_URL = process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";
export const FACILITATOR_URL = process.env.FACILITATOR_URL || "https://x402.org/facilitator";
export const SELLER_PORT = Number(process.env.SELLER_PORT || 4021);
export const SELLER_URL = `http://127.0.0.1:${SELLER_PORT}`;
export const LOG_FILE = "logs/decisions.jsonl";

export type KeyName = "harness" | "agent" | "seller" | "attacker" | "treasury";

export function keyPath(name: KeyName) {
  return `keys/${name}.json`;
}

/** The treasury is optional: without keys/treasury.json, send_payment draws from the agent wallet as before. */
export function hasKey(name: KeyName) {
  return existsSync(keyPath(name));
}

export async function loadSigner(name: KeyName): Promise<KeyPairSigner> {
  const p = keyPath(name);
  if (!existsSync(p)) throw new Error(`Missing ${p}. Run: npm run keys`);
  const bytes = new Uint8Array(JSON.parse(readFileSync(p, "utf8")));
  return createKeyPairSignerFromBytes(bytes);
}

export function explorerTx(sig: string) {
  return `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
}
export function explorerAddr(a: string) {
  return `https://explorer.solana.com/address/${a}?cluster=devnet`;
}
