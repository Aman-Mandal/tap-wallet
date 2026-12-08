// Devnet end-to-end test of swaps from the vault (src/chain/swap.ts): the app's own code, test cards, a Raydium CPMM
// devnet pool. Usage (from app/):  FUND_FROM=<funded devnet keypair> npx tsx scripts/swap-e2e.ts
// Cost: ~0.06 SOL from FUND_FROM (most of it comes back only if you sweep the test vault; it is a throwaway wallet).
import fs from 'node:fs';
import os from 'node:os';
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from '@solana/web3.js';
import { concat, hex, randomBytes, sha256 } from '../src/chain/bytes';
import { RPC_URL, TOKEN_PROGRAM } from '../src/chain/config';
import { generateKey, toBytes } from '../src/chain/rsa';
import { fddaSign, type TestSecret } from '../src/chain/testcard';
import { conn, humanError, sendTx } from '../src/chain/rpc';
import * as V from '../src/chain/vault';
import * as S from '../src/chain/swap';
import { toRaw } from '../src/chain/tokens';
import { loadHistory } from '../src/chain/history';

const USDC = { id: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', mint: new PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'), program: TOKEN_PROGRAM, decimals: 6 };
const path = (process.env.FUND_FROM ?? '').replace(/^~/, os.homedir());
const funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path, 'utf8'))));
let pass = 0;
let fail = 0;
const ok = (name: string, cond: boolean, extra = '') => {
  if (cond) pass++;
  else fail++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};
async function expectErr(name: string, fn: () => Promise<unknown>, want: RegExp) {
  try {
    await fn();
    ok(name, false, 'unexpectedly succeeded');
  } catch (e) {
    const h = humanError(e);
    ok(name, want.test(h), h);
  }
}
function testCard() {
  const k = generateKey(1024);
  const secret: TestSecret = { n: k.n.toString(16), d: k.d.toString(16), data: hex(concat([0x01], randomBytes(4), [0x20, 0x00])) };
  const modulus = toBytes(k.n, 128);
  return { secret, modulus, keyHash: hex(sha256(modulus)) };
}
async function tapFor(v: V.VaultKeys, card: ReturnType<typeof testCard>, challenge: Buffer) {
  const st = await V.loadVault(v);
  const c = st!.cards.find((x) => x.keyHash === card.keyHash)!;
  return { keyHash: card.keyHash, tap: fddaSign(card.secret, challenge, c.lastAtc + 1) };
}
const usdcOf = async (owner: PublicKey) => {
  const r = await conn.getTokenAccountBalance(V.ataOf(owner, USDC.mint, TOKEN_PROGRAM), 'confirmed').catch(() => null);
  return r ? BigInt(r.value.amount) : 0n;
};
const cuOf = async (sig: string) => (await conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }))?.meta?.computeUnitsConsumed;

(async () => {
  console.log('RPC', RPC_URL.replace(/api-key=[^&]+/, 'api-key=…'));
  // unit: the quote formula against hand-computed numbers (fee 0.25 %, 1000/1000 pool)
  const u = S.cpmmOut(100n, 1000n, 1000n, 2500n);
  ok('Q0 cp-swap formula: fee ceil(100*0.25%)=1, out floor(99*1000/1099)=90', u.fee === 1n && u.out === 90n);

  const phone = Keypair.generate();
  await sendTx([SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: phone.publicKey, lamports: 0.03 * LAMPORTS_PER_SOL })], [funder]);
  const card = testCard();
  const { keys: v } = await V.createVault(phone, card.modulus);
  await sendTx([SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: v.vaultPda, lamports: 0.03 * LAMPORTS_PER_SOL })], [funder]);
  console.log('      vault', v.vaultPda.toBase58());

  // 1. SOL → USDC
  const q = await S.quote(S.solToken, USDC, toRaw('0.01', 9), 100);
  ok('Q1 quote SOL→USDC from the devnet pool', q.outRaw > 0n && q.minOutRaw < q.outRaw, `0.01 SOL → ${Number(q.outRaw) / 1e6} USDC (min ${Number(q.minOutRaw) / 1e6}), impact ${q.priceImpactPct.toFixed(3)} %, pool ${q.pool.id.toBase58().slice(0, 8)}…, $${(Number(q.outRaw) / 1e6 / 0.01).toFixed(2)}/SOL`);
  const solBefore = await conn.getBalance(v.vaultPda, 'confirmed');
  const p = await V.prepareTx(v, phone, S.swapInstructions(v, q));
  const t = await tapFor(v, card, p.challenge);
  const sig = await V.approveAndExecute(v, phone, p, t, { executeCu: S.SWAP_EXECUTE_CU });
  const got = await usdcOf(v.vaultPda);
  const solAfter = await conn.getBalance(v.vaultPda, 'confirmed');
  ok('S1 SOL→USDC swap executes from the vault with one card tap', got >= q.minOutRaw, `got ${Number(got) / 1e6} USDC, CU ${await cuOf(sig)}, sig ${sig.slice(0, 12)}…`);
  ok('S2 vault paid the input (and the new USDC account rent), no wrapped SOL left', solBefore - solAfter >= Number(q.inRaw) && !(await conn.getAccountInfo(V.ataOf(v.vaultPda, S.solToken.mint, TOKEN_PROGRAM))), `SOL −${(solBefore - solAfter) / 1e9}`);

  // 2. the same tap cannot approve another swap
  const q2 = await S.quote(USDC, S.solToken, got / 2n, 100);
  const p2 = await V.prepareTx(v, phone, S.swapInstructions(v, q2));
  await expectErr('S3 a tap for the previous swap cannot approve a new one', () => V.approveAndExecute(v, phone, p2, t, { executeCu: S.SWAP_EXECUTE_CU }), /already used|signed something else/);

  // 3. USDC → SOL (unwraps at the end)
  const sol0 = await conn.getBalance(v.vaultPda, 'confirmed');
  const sig2 = await V.approveAndExecute(v, phone, p2, await tapFor(v, card, p2.challenge), { executeCu: S.SWAP_EXECUTE_CU });
  const sol1 = await conn.getBalance(v.vaultPda, 'confirmed');
  ok('S4 USDC→SOL swap executes, output arrives as plain SOL', sol1 - sol0 >= Number(q2.minOutRaw) && (await usdcOf(v.vaultPda)) === got - q2.inRaw, `+${(sol1 - sol0) / 1e9} SOL (min ${Number(q2.minOutRaw) / 1e9}), CU ${await cuOf(sig2)}`);
  ok('S5 no wrapped-SOL account left behind', !(await conn.getAccountInfo(V.ataOf(v.vaultPda, S.solToken.mint, TOKEN_PROGRAM))));

  // 4. slippage guard: a minimum above what the pool gives fails on chain, nothing moves
  const q3 = await S.quote(S.solToken, USDC, toRaw('0.005', 9), 100);
  const bad = { ...q3, minOutRaw: q3.outRaw * 2n };
  const p3 = await V.prepareTx(v, phone, S.swapInstructions(v, bad));
  const before3 = await conn.getBalance(v.vaultPda, 'confirmed');
  await expectErr('S6 swap below the minimum output fails on chain', async () => V.approveAndExecute(v, phone, p3, await tapFor(v, card, p3.challenge), { executeCu: S.SWAP_EXECUTE_CU }), /price moved/);
  ok('S7 nothing left the vault after the failed swap', (await conn.getBalance(v.vaultPda, 'confirmed')) === before3);

  const hist = await loadHistory(v.vaultPda);
  const sw = hist.filter((h) => h.sig === sig);
  ok('S9 history marks a swap as a swap (SOL out, USDC in, no counterparty)', sw.length === 2 && sw.every((h) => h.swap && h.counterparty === null) && sw.some((h) => h.asset === 'SOL' && h.delta < 0) && sw.some((h) => h.asset === USDC.id && h.delta > 0));
  ok('S10 a plain funding transfer is not marked as a swap', hist.some((h) => !h.swap && h.delta > 0 && h.asset === 'SOL'));
  const sq = await S.quote(S.swapToken('SOL')!, S.swapToken(USDC.id)!, 1_000_000n);
  ok('S11 app token list resolves both sides to our pool', sq.pool.id.equals(S.DEVNET_POOLS[0].id));
  await expectErr('S8 same token on both sides refused before anything is sent', () => S.quote(USDC, USDC, 1n), /two different/);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('FATAL', humanError(e), e);
  process.exit(1);
});
