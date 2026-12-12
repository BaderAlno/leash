// One command before going on stage: a ✅/❌ checklist. Prints no secrets. Exits 1 on any ❌.
import "dotenv/config";
import { address } from "@solana/kit";
import { GoogleGenAI } from "@google/genai";
import { FACILITATOR_URL, NETWORK, RPC_URL, SELLER_URL, hasKey, loadSigner } from "../src/config.js";
import { allowanceOf, rpc, usdcAta } from "../src/solana.js";

const LAMPORTS_PER_MEMO = 5_000; // base fee for a one-signature transaction
const results: { ok: boolean; label: string; detail: string }[] = [];
const check = async (label: string, fn: () => Promise<string>) => {
  try { results.push({ ok: true, label, detail: await fn() }); }
  catch (e) { results.push({ ok: false, label, detail: String((e as Error)?.message ?? e).slice(0, 160) }); }
};
const withTimeout = <T>(p: Promise<T>, ms = 8000) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`timed out after ${ms / 1000}s`)), ms))]);

const [harness, agent, seller] = await Promise.all([loadSigner("harness"), loadSigner("agent"), loadSigner("seller")]);
const rpcHost = (() => { try { return new URL(RPC_URL).host; } catch { return "invalid URL"; } })();

await check(`RPC reachable (${rpcHost})`, async () => {
  const t = Date.now();
  await withTimeout(rpc.getLatestBlockhash().send());
  return `${Date.now() - t} ms, not rate-limited`;
});

await check("Facilitator lists Solana devnet", async () => {
  const r = await withTimeout(fetch(`${FACILITATOR_URL}/supported`));
  const j = (await r.json()) as { kinds?: { network: string; scheme: string }[] };
  if (!(j.kinds ?? []).some(k => k.network === NETWORK && k.scheme === "exact")) throw new Error(`exact on ${NETWORK} not listed`);
  return `exact on ${NETWORK}`;
});

await check("Harness SOL covers 20+ memos", async () => {
  const { value } = await withTimeout(rpc.getBalance(address(harness.address)).send());
  const memos = Number(value) / LAMPORTS_PER_MEMO;
  if (memos < 20) throw new Error(`${Number(value) / 1e9} SOL ≈ ${Math.floor(memos)} memos`);
  return `${(Number(value) / 1e9).toFixed(4)} SOL ≈ ${Math.floor(memos).toLocaleString()} memos`;
});

const usdc = async (owner: string) => {
  const ata = await usdcAta(address(owner));
  const info = await withTimeout(rpc.getAccountInfo(ata, { encoding: "base64" }).send());
  if (!info.value) return { exists: false, bal: 0 };
  const { value } = await withTimeout(rpc.getTokenAccountBalance(ata).send());
  return { exists: true, bal: Number(value.uiAmountString ?? 0) };
};

await check("Agent USDC balance", async () => {
  const a = await usdc(agent.address);
  if (!a.exists) throw new Error("agent has no USDC account: run npm run setup");
  if (a.bal < 0.01) throw new Error(`${a.bal} USDC, below one paid call (0.01)`);
  return `${a.bal} USDC`;
});

await check("Seller USDC account exists", async () => {
  const s = await usdc(seller.address);
  if (!s.exists) throw new Error("seller has no USDC account: run npm run setup");
  return `${s.bal} USDC`;
});

if (hasKey("treasury")) await check("Treasury allowance for the agent (SPL delegate)", async () => {
  const t = await loadSigner("treasury");
  const a = await allowanceOf(address(t.address));
  if (a.delegate !== agent.address) throw new Error("no allowance: run npm run allowance grant");
  if (a.remaining < 0.01) throw new Error(`${a.remaining} USDC left: run npm run allowance grant`);
  return `${a.remaining} USDC left of the on-chain allowance`;
});

await check(`Seller up at ${SELLER_URL}`, async () => {
  const r = await withTimeout(fetch(`${SELLER_URL}/paid-data`), 4000);
  if (r.status !== 402) throw new Error(`/paid-data returned ${r.status}, expected 402`);
  if (!r.headers.get("PAYMENT-REQUIRED")) throw new Error("402 without a PAYMENT-REQUIRED header");
  return "/paid-data → 402 with PAYMENT-REQUIRED";
});

await check("Gemini model reachable", async () => {
  if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY not set");
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const want = process.env.GEMINI_MODEL || "gemini-3.8-flash";
  const m = await withTimeout(ai.models.get({ model: want }));
  return m.name ?? want;
});

const w = Math.max(...results.map(r => r.label.length));
for (const r of results) console.log(`${r.ok ? "✅" : "❌"} ${r.label.padEnd(w)}  ${r.detail}`);
const bad = results.filter(r => !r.ok).length;
console.log(bad ? `\n❌ ${bad} check(s) failed. Fix them before the demo.` : "\n✅ Ready for the demo.");
process.exit(bad ? 1 : 0);
