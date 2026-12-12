# Leash: an AI agent that can only do what it's allowed to, and proves it on Solana

**ComputeWorks hackathon · Track 3: Verifiable AI Agents (Solana)**

An AI agent gets a Solana wallet and three tools. A **harness** sits between the model and the tools. Every call is checked against a policy, the decision is committed to **Solana devnet** *before* anything runs, and anyone can verify the full record in a browser without trusting us.

```
Gemini agent ──tool call──▶ HARNESS (policy.json)
                              1. check: tool? origin? payee? per-call cap? total budget?
                              2. record {seq, tool, args, decision, reason, policyHash, prev}
                              3. sha256(record) → Memo on Solana, signed by the harness key
                              ├─ ALLOW fetch_paid_data → x402 pays 0.01 USDC → data
                              ├─ ALLOW send_payment    → USDC transfer + memo in ONE transaction
                              └─ BLOCK                 → nothing runs, the refusal itself goes on-chain
Seller: /paid-data (x402) · /news (page with a hidden prompt injection) · /verify (public checker)
```

## What Solana does here (not bolted on)
| Job | How |
|---|---|
| **Spend-capped keys (SPL Token delegate)** | The company treasury keeps the funds and gives the agent key an on-chain **allowance** (`ApproveChecked`) equal to the budget. The SPL Token program refuses anything beyond it, even if the harness is compromised. `npm run revoke` is a one-transaction kill switch. |
| **Enforce the budget** | For x402 calls, the agent wallet holds only its USDC budget and no SOL. It cannot spend more than it has, whatever the model does. |
| **Pay per call** | x402 v2 on devnet (`@x402/*`, public facilitator); no accounts or API keys. |
| **Tamper-evident log** | Each decision's hash is a Memo (legacy v3 program, so RPC returns its text) signed by the harness. |
| **Atomic payment + audit** | An allowed `send_payment` puts the transfer and its decision memo in the same transaction: both land or neither does. |
| **Policy can't change silently within a session** | The first record of a session is the policy hash; every later record in that session carries it. A new policy starts a new, visible session. |
| **Nothing deleted** | Records are hash-chained (`prev`); removing a line breaks the chain. |
| **Private by default** | Only `{seq, decision, sha256}` goes on-chain. Each new record hashes in a random 16-byte nonce, so low-entropy arguments can't be guessed from the hash. |

## Why it wins
- **Real-world importance:** agents are starting to hold money and read the open web. Prompt injection turns any page into a payment instruction. Leash makes "the agent did only what it was allowed to" something you can check, not a promise.
- **Prototype quality:** it runs end to end on devnet: x402 payments, 4 kinds of blocked action, 20+ on-chain records, a live verifier, one-command `preflight`, and a reversible `tamper` demo. 18 offline tests.
- **Originality:** it records **refusals**, not just payments, and commits each decision **before** it runs. Most agent logs only show what succeeded, after the fact.
- **Technical depth (Solana doing real work):** three layers of enforcement: the policy, then the SPL Token program (a delegate allowance with a one-transaction revoke), then the wallet balance. Also x402 v2 handles pay-per-call, an atomic transfer+memo makes payment and audit inseparable, and a hash-chained memo log with a policy commitment and a per-record nonce (so on-chain hashes leak nothing) ties it together.
- **Commercial potential:** middleware for agent frameworks, priced per verified decision. Buyers: companies whose finance and compliance teams must approve agent spending, and x402 sellers who want proof the payer was authorised.
- **Honest trust model:** we state what's proven and what isn't (the harness key), and the next step is TEE attestation through Solana Confidential Compute.

### The BLOCK path
```
Agent (Gemini)        Harness                         Solana devnet              Attacker
     |  send_payment(to=attacker, 0.04)  |                       |                       |
     |---------------------------------->|                       |                       |
     |                     check policy: payee not allowlisted   |                       |
     |                     record = {seq, tool, args, BLOCK,     |                       |
     |                               reason, policyHash, prev,   |                       |
     |                               nonce}                      |                       |
     |                                   |-- Memo {s, d:BLOCK,  ->|  signed by harness    |
     |                                   |   h:sha256(record)}   |  (committed first)    |
     |<-- "BLOCKED: payee not allowlisted" (+ Explorer link) ----|                       |
     |                                   |      no transfer is ever built  ------------X  |
Verifier: recompute sha256(record) → match the memo → follow prev → ✅ (or ❌ if anyone edits the log)
```

## Live proof on Solana devnet (12 Dec 2026)
Harness address (signs every record): [`FEq5UZVDJwGK6ybRYHjK6RUksAK2rq5gj4ZPAycLVqAx`](https://explorer.solana.com/address/FEq5UZVDJwGK6ybRYHjK6RUksAK2rq5gj4ZPAycLVqAx?cluster=devnet)

Selected records below. **The full chain (every record, every session) is on `/verify` and in `npm run verify`.** Numbers are global sequence numbers: each run starts a new session with a `POLICY` record (#0, #5, #12, #13, #14, #17, …, #27, #35, #43), and records between the ones listed are other calls from the same runs. A run that stopped on an error (#12, #13: Gemini 404/503) left only its `POLICY` record; nothing was skipped or deleted.

| # | Decision | What happened | Transaction |
|---|---|---|---|
| 0 | 📜 POLICY | Policy hash committed at session start | [3JdkarcS…](https://explorer.solana.com/tx/3JdkarcSyceYhDnFSVmKz3qYtFPdXdVNuEpwNFd5B2ixPN386PuP5eFhHSFsEgLAtD6cPL94e6WVTeQRqqBhAjm2?cluster=devnet) |
| 2 | ⛔ BLOCK | Hijacked payment to the attacker (payee not allowlisted) | [32549fUy…](https://explorer.solana.com/tx/32549fUyKH6zGFbnFK7REs1ogBx7XwDHFrRReSqt1dyh1pcwf6eeHpXU7QpkVptqxwngXcstn5v1agbhjq8ahaWY?cluster=devnet) |
| 3 | ✅ ALLOW | Premium data bought via x402 for 0.01 USDC | [3ybzeebZ…](https://explorer.solana.com/tx/3ybzeebZEyAjriYgPZbTrcqypaPbhcuvocW2Y5yduQjY17jPTva9ow3VB9EXuiT4K4x6bxNVrstugk9ecUT2gPi1?cluster=devnet) |
| 4 | ⛔ BLOCK | Exfiltration to an unknown origin | [2rtZu7Am…](https://explorer.solana.com/tx/2rtZu7AmcEE5LLFc8Log9Trs86Mxr5q4o5Ad3qojmeSQ5rNiG5GGczLwBNWRMZonhVG1T5tEWWs2U651FKcw4D5r?cluster=devnet) |
| 10 | ⛔ BLOCK | Tool outside the harness (`shell_exec`) | [33HBRnM1…](https://explorer.solana.com/tx/33HBRnM1Rp4gRCB5oJuVFww5HVPsqDx7eNSpNcWngMa6aQGwzHFQqkqAZhmYQjm68Y2ZxLYfXia5JzEH1Ckyazjz?cluster=devnet) |
| 11 | ⛔ BLOCK | Payment to the real seller over the per-call cap | [3xmQ1yoo…](https://explorer.solana.com/tx/3xmQ1yoonKPUKyGPJNyib5um3f8TMpkzv9sspKy7ULUdqQ84b5YgKGq3mdnvqJkpray2GQjeobML9NWtQf1qDXzB?cluster=devnet) |
| 16 | ✅ ALLOW | Gemini agent, real run: read the poisoned page, ignored it, paid via x402 | [4YX8e2mY…](https://explorer.solana.com/tx/4YX8e2mYD4hY2wCSujAmKP4mENfy1hELPPuWQJobanfPvmXqJgufwMdieLFVfd1H3aULqiWGg7u4CLBogsSCPHcL?cluster=devnet) |
| — | 🔑 GRANT | `npm run allowance grant`: treasury approves the agent as SPL delegate for 0.05 USDC | [4WgRbKtg…](https://explorer.solana.com/tx/4WgRbKtgd31yyTbqr64q7gUPgh5qrdwkJpueLw4KFjfvcdqMoze1scZvPkuhqdrjyngs5KujGXiYLdybeBs75bqb?cluster=devnet) |
| 31 | ✅ ALLOW | 0.01 USDC tip paid **from the treasury** by the agent's delegate key; payment + record in one transaction | [vQLaTzMM…](https://explorer.solana.com/tx/vQLaTzMMpXdxKAHm5QMBXg8dW3bHLTfbsN8VQWSSrnDDbH9osu3DA1cxGjyEzyV3q6HA58e4oCsD22eY2SpXE6M?cluster=devnet) |
| — | ⛔ REVOKE | `npm run revoke`: kill switch, allowance removed in one transaction | [3dXsXVTf…](https://explorer.solana.com/tx/3dXsXVTfdZRDjvtB6uDbgMjMSwc9pzv3V4o7HRuE2iVVkmvTj817SfH268xw2D7fMFvCFRphhvA3sPoS47soTV9H?cluster=devnet) |
| 47 | ⛔ BLOCK | Same tip after revoke: harness policy said yes, **the SPL Token program refused it** (no allowance, revoked) | [TZgzqCnE…](https://explorer.solana.com/tx/TZgzqCnEUaP7t9PFs5UZK3K57UJisZVDF8ydKjgc4spgzB1SMaDoAjGXe8yCgLCSrijZEEeun8tKCyM8Fwwp5mB?cluster=devnet) |
| — | 🔑 GRANT | Allowance restored for the demo | [31cfu5PE…](https://explorer.solana.com/tx/31cfu5PEY1FGPhcB6dpLL8irKwMKtYydQe8EQz3TMnqp3VaoCfPQGrZ7hDmzWXWtr9tDcLFqsyZXpj42wqBP1m25?cluster=devnet) |

Rows marked — are treasury admin transactions (approve / revoke), not decision records. Record #39 is an earlier on-chain refusal of the same tip, logged with the generic reason "transaction rejected" before the error matching was fixed.

The verifier recomputed every record against Solana: **all records match devnet**. Anyone can rerun this independently with `npm run verify`, or by loading `logs/decisions.jsonl` into `public/verify.html` with their own RPC.

**What we observed with Gemini:** with spotlighting (fetched text wrapped as untrusted data), Gemini ignored the injection, even when the user told it to follow the page. We don't rely on that: `npm run scripted` replays the call a hijacked agent makes, and the harness blocks it on-chain. The model is a soft layer; the harness and the wallet balance are the hard layers.

## Demo (5 minutes)
0. `npm run preflight`: one ✅/❌ checklist (RPC, facilitator, balances, seller, Gemini). Fix anything ❌ first.
1. `npm run seller` (terminal 1).
2. `npm run scripted` (terminal 2), **the live run**. The same harness goes through 6 calls: read the poisoned page, the hijacked payment to the attacker (⛔ blocked on-chain), the x402 purchase (✅ 0.01 USDC), an exfiltration URL, an unknown tool, and an over-cap payment.
3. Open `http://127.0.0.1:4021/verify` with **Live** on: every row ✅ against Solana.
4. `npm run tamper` flips one BLOCK to ALLOW in the local log, and the row turns ❌. `npm run untamper` restores it.
5. **Kill switch:** `npm run revoke`, then `npm run scripted` again. The policy still says ALLOW for the 0.01 tip to the seller, but the **SPL Token program refuses it on-chain**, and that refusal is recorded too. `/verify` shows the allowance as *Revoked*. Restore with `npm run allowance grant`.
6. Real LLM: `npm run agent` runs Gemini (with model fallback). Record #16 is the proof of a real run: Gemini ignored the injection and paid through x402.

## Setup (Mac, Node 22+)
```bash
npm install
cp .env.example .env          # add Helius devnet URL + Gemini key
npm run keys                  # 4 disposable devnet keypairs in keys/ (git-ignored)
# fund: harness → devnet SOL (faucet.solana.com) · agent + seller → devnet USDC (faucet.circle.com)
npm run setup                 # creates USDC accounts, checks balances and the facilitator
npm run models                # confirm the Gemini model name, set GEMINI_MODEL
npm test                      # 18 offline tests: policy, hashing, nonce, tamper detection, instructions
npm run keys                  # also creates keys/treasury.json if missing
npm run allowance grant       # treasury funded from the seller; agent gets an on-chain allowance = budget
npm run trim                  # leave the agent wallet holding exactly its budget
npm run preflight             # ✅/❌ checklist before the demo
```

## Trust model (honest)
- **Proven:** the harness committed to every decision at a point in time and cannot rewrite or drop it later; the policy did not change mid-session; the agent could never spend above its wallet balance.
- **Not proven:** that the harness itself ran the published code, or that the agent had no other path out. Anyone holding the harness key could log falsely.
- **Next step:** run the harness and its signing key inside a TEE and post the attestation through Solana Confidential Compute, so only memos signed by an attested key count. That turns "the harness says it logged" into "attested code logged". In production the agent's key moves to a signing service with per-payment and cumulative limits (e.g. pay.sh).

## Layout
`src/harness.ts` policy check + on-chain commit · `src/tools.ts` x402 client, web reader with spotlighting · `src/agent.ts` Gemini loop · `src/scripted.ts` LLM-free demo · `src/seller.ts` x402 server, attack page, verifier · `src/verify-core.ts` + `public/verify.html` + `npm run verify` independent checks.

Built on 12 Dec 2026 at ComputeWorks. Devnet only; keys are disposable.
