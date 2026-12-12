import {
  address, appendTransactionMessageInstructions, createSolanaRpc, createTransactionMessage,
  getSignatureFromTransaction, pipe, setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners,
  getBase64EncodedWireTransaction, type Address, type Instruction, type KeyPairSigner, type TransactionSigner,
} from "@solana/kit";
import { getAddMemoInstruction } from "@solana-program/memo";
import {
  findAssociatedTokenPda, getApproveCheckedInstruction, getCreateAssociatedTokenIdempotentInstructionAsync,
  getRevokeInstruction, getTransferCheckedInstruction, TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import { MEMO_V3, RPC_URL, USDC_DECIMALS, USDC_MINT } from "./config.js";

export const rpc = createSolanaRpc(RPC_URL);
const MINT = address(USDC_MINT);

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Retry on HTTP 429 (shared venue IP on the public RPC) with backoff: 1, 2, 4, 8, 8, 8 s. */
export async function retry429<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      const is429 = /429|Too Many Requests/i.test(msg) || (e as { context?: { statusCode?: number } })?.context?.statusCode === 429;
      if (!is429 || i >= 6) throw e;
      const wait = Math.min(1000 * 2 ** i, 8000);
      console.log(`   … RPC rate-limited (429), retrying in ${wait / 1000}s`);
      await sleep(wait);
    }
  }
}

/** Build, sign, send, and wait until confirmed (polling: no websocket needed on a shared venue network). */
export async function sendIx(feePayer: KeyPairSigner, ixs: Instruction[]): Promise<string> {
  const { value: blockhash } = await retry429(() => rpc.getLatestBlockhash().send());
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    m => setTransactionMessageFeePayerSigner(feePayer, m),
    m => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    m => appendTransactionMessageInstructions(ixs, m),
  );
  const signed = await signTransactionMessageWithSigners(msg);
  const sig = getSignatureFromTransaction(signed);
  const wire = getBase64EncodedWireTransaction(signed);
  // Re-sending the same signed transaction is safe: same signature, the network processes it once.
  await retry429(() => rpc.sendTransaction(wire, { encoding: "base64", preflightCommitment: "confirmed" }).send());
  await sleep(1500);
  for (let i = 0; i < 40; i++) {
    const { value } = await retry429(() => rpc.getSignatureStatuses([sig]).send());
    const st = value[0];
    if (st?.err) throw new Error(`Transaction failed: ${JSON.stringify(st.err)} ${sig}`);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return sig;
    await sleep(1500);
  }
  throw new Error(`Not confirmed after 60 s: ${sig}`);
}

/** Memo on the legacy v3 program, signed by `signer` (so getSignaturesForAddress(signer) finds it). */
export function memoIx(text: string, signer: TransactionSigner) {
  return getAddMemoInstruction({ memo: text, signers: [signer] }, { programAddress: address(MEMO_V3) });
}

export async function usdcAta(owner: Address) {
  const [ata] = await findAssociatedTokenPda({ owner, mint: MINT, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  return ata;
}

export async function createAtaIx(payer: TransactionSigner, owner: Address) {
  return getCreateAssociatedTokenIdempotentInstructionAsync({ payer, owner, mint: MINT });
}

/** USDC transfer: `from` signs as token owner; the fee payer is whoever sends the transaction. */
export async function usdcTransferIx(from: TransactionSigner, to: Address, usdc: number) {
  return getTransferCheckedInstruction({
    source: await usdcAta(from.address),
    mint: MINT,
    destination: await usdcAta(to),
    authority: from,
    amount: BigInt(Math.round(usdc * 10 ** USDC_DECIMALS)),
    decimals: USDC_DECIMALS,
  });
}

const units = (usdc: number) => BigInt(Math.round(usdc * 10 ** USDC_DECIMALS));

/** Spend-capped key: the treasury lets `delegate` move at most `usdc` from its USDC account. The token program enforces it. */
export async function approveIx(owner: TransactionSigner, delegate: Address, usdc: number) {
  return getApproveCheckedInstruction({ source: await usdcAta(owner.address), mint: MINT, delegate, owner, amount: units(usdc), decimals: USDC_DECIMALS });
}

/** Kill switch: removes the delegate's allowance in one instruction. */
export async function revokeIx(owner: TransactionSigner) {
  return getRevokeInstruction({ source: await usdcAta(owner.address), owner });
}

/** Transfer from `owner`'s USDC account signed by its delegate. Fails on-chain if it exceeds the allowance or was revoked. */
export async function usdcDelegatedTransferIx(delegate: TransactionSigner, owner: Address, to: Address, usdc: number) {
  return getTransferCheckedInstruction({
    source: await usdcAta(owner), mint: MINT, destination: await usdcAta(to),
    authority: delegate, amount: units(usdc), decimals: USDC_DECIMALS,
  });
}

/** On-chain allowance state of an owner's USDC account. */
export async function allowanceOf(owner: Address): Promise<{ delegate: string | null; remaining: number; balance: number }> {
  const { value } = await retry429(async () => rpc.getAccountInfo(await usdcAta(owner), { encoding: "jsonParsed" }).send());
  const info = (value?.data as { parsed?: { info?: { delegate?: string; delegatedAmount?: { uiAmountString?: string }; tokenAmount?: { uiAmountString?: string } } } })?.parsed?.info;
  return { delegate: info?.delegate ?? null, remaining: Number(info?.delegatedAmount?.uiAmountString ?? 0), balance: Number(info?.tokenAmount?.uiAmountString ?? 0) };
}

export async function usdcBalance(owner: Address): Promise<number> {
  try {
    const { value } = await rpc.getTokenAccountBalance(await usdcAta(owner)).send();
    return Number(value.uiAmountString ?? 0);
  } catch {
    return 0;
  }
}

export async function solBalance(owner: Address): Promise<number> {
  const { value } = await rpc.getBalance(owner).send();
  return Number(value) / 1e9;
}
