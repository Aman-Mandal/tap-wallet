// Ops: top up OUR devnet SOL/USDC pool from the sponsor key and pull its price back to the live SOL price.
// 1. If the pool price is off the Jupiter price by > 1 %, the sponsor swaps in the pool to move it back (x*y = k).
// 2. Deposits <usdc> USDC + the matching SOL (proportional, cp-swap `deposit`); the sponsor gets LP tokens.
// Usage (from app/):  set -a; . ../sponsor/.env; set +a; npx tsx scripts/pool-add.ts <usdc> [--send]
// Without --send it only simulates.
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { Buffer, concat, sha256, u64 } from '../src/chain/bytes';
import { ATA_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from '../src/chain/config';
import { DEVNET_POOLS, loadCpmmPool, RAYDIUM_CPMM_DEVNET as P } from '../src/chain/swap';

const WSOL = new PublicKey('So11111111111111111111111111111111111111112');
const ata = (owner: PublicKey, mint: PublicKey) => PublicKey.findProgramAddressSync([owner.toBuffer(), TOKEN_PROGRAM.toBuffer(), mint.toBuffer()], ATA_PROGRAM)[0];
const W = (pubkey: PublicKey, isSigner = false) => ({ pubkey, isSigner, isWritable: true });
const R = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });
const disc = (n: string) => sha256(Buffer.from(`global:${n}`)).subarray(0, 8);
const AUTH = PublicKey.findProgramAddressSync([Buffer.from('vault_and_lp_mint_auth_seed')], P)[0];

(async () => {
  const usdc = Number(process.argv[2]);
  const send = process.argv.includes('--send');
  if (!(usdc > 0)) throw new Error('usage: pool-add.ts <usdc> [--send]');
  const conn = new Connection(process.env.RPC_URL || 'https://api.devnet.solana.com', 'confirmed');
  if ((await conn.getGenesisHash()) !== 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG') throw new Error('not devnet');
  const me = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(process.env.SPONSOR_SECRET_KEY!)));
  const price = (await (await fetch(`https://lite-api.jup.ag/price/v3?ids=${WSOL.toBase58()}`)).json())[WSOL.toBase58()].usdPrice as number;
  const poolId = DEVNET_POOLS[0].id;
  const pool = await loadCpmmPool(poolId);
  const lpInfo = await conn.getAccountInfo(poolId);
  const lpMint = new PublicKey(lpInfo!.data.subarray(136, 168));
  const lpSupply = Buffer.from(lpInfo!.data).readBigUInt64LE(333);
  const solIs0 = pool.mint0.equals(WSOL);
  const bal = async (a: PublicKey) => BigInt((await conn.getTokenAccountBalance(a)).value.amount);
  const [v0, v1] = [await bal(pool.vault0), await bal(pool.vault1)];
  let rSol = (solIs0 ? v0 - pool.owed0 : v1 - pool.owed1);
  let rUsd = (solIs0 ? v1 - pool.owed1 : v0 - pool.owed0);
  const poolPrice = (Number(rUsd) / 1e6) / (Number(rSol) / 1e9);
  console.log(`live SOL $${price.toFixed(2)}  pool $${poolPrice.toFixed(2)}  reserves ${Number(rSol) / 1e9} SOL / ${Number(rUsd) / 1e6} USDC  lp supply ${lpSupply}`);

  const ixs: TransactionInstruction[] = [ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 })];
  const wsolAta = ata(me.publicKey, WSOL);
  const usdcAta = ata(me.publicKey, solIs0 ? pool.mint1 : pool.mint0);
  ixs.push(new TransactionInstruction({ programId: ATA_PROGRAM, data: Buffer.from([1]), keys: [W(me.publicKey, true), W(wsolAta), R(me.publicKey), R(WSOL), R(SystemProgram.programId), R(TOKEN_PROGRAM)] }));
  let wrap = 0n;
  let usdcSpent = 0n;

  // 1. rebalance: target reserves x' = sqrt(k / p), y' = sqrt(k * p) (fee ignored, so it lands within ~0.25 %)
  if (Math.abs(poolPrice / price - 1) > 0.01) {
    const k = (Number(rSol) / 1e9) * (Number(rUsd) / 1e6);
    const xT = Math.sqrt(k / price);
    const yT = Math.sqrt(k * price);
    const buySol = poolPrice < price; // pool SOL too cheap → put USDC in, take SOL out
    const amountIn = buySol ? BigInt(Math.round(((yT - Number(rUsd) / 1e6) / 0.9975) * 1e6)) : BigInt(Math.round(((xT - Number(rSol) / 1e9) / 0.9975) * 1e9));
    console.log(`rebalance: swap ${buySol ? Number(amountIn) / 1e6 + ' USDC → SOL' : Number(amountIn) / 1e9 + ' SOL → USDC'}`);
    if (buySol) usdcSpent += amountIn;
    else wrap += amountIn;
    const [inMint, outMint] = buySol ? [solIs0 ? pool.mint1 : pool.mint0, WSOL] : [WSOL, solIs0 ? pool.mint1 : pool.mint0];
    const inVault = inMint.equals(pool.mint0) ? pool.vault0 : pool.vault1;
    const outVault = inMint.equals(pool.mint0) ? pool.vault1 : pool.vault0;
    ixs.push(
      new TransactionInstruction({
        programId: P,
        data: concat(disc('swap_base_input'), u64(amountIn), u64(0)),
        keys: [{ pubkey: me.publicKey, isSigner: true, isWritable: false }, R(AUTH), R(pool.ammConfig), W(poolId), W(ata(me.publicKey, inMint)), W(ata(me.publicKey, outMint)), W(inVault), W(outVault), R(TOKEN_PROGRAM), R(TOKEN_PROGRAM), R(inMint), R(outMint), W(pool.observation)],
      }),
    );
    // after the swap the reserves are ~ the targets (used for the deposit ratio below)
    rSol = BigInt(Math.round(xT * 1e9));
    rUsd = BigInt(Math.round(yT * 1e6));
  }

  // 2. deposit: LP amount from the USDC side, SOL capped at +1 % of its proportional share
  const usdcIn = BigInt(Math.round(usdc * 1e6)) - usdcSpent;
  if (usdcIn <= 0n) throw new Error('nothing left to deposit after the rebalance');
  const lp = (lpSupply * usdcIn * 99n) / (rUsd * 100n); // 1 % under, so the program's rounding never needs more than we allow
  const solMax = (rSol * usdcIn * 101n) / (rUsd * 100n);
  wrap += solMax;
  console.log(`deposit: ${Number(usdcIn) / 1e6} USDC + up to ${Number(solMax) / 1e9} SOL for ${lp} LP`);
  ixs.splice(2, 0, SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: wsolAta, lamports: wrap }), new TransactionInstruction({ programId: TOKEN_PROGRAM, data: Buffer.from([17]), keys: [W(wsolAta)] }));
  const lpAta = ata(me.publicKey, lpMint);
  ixs.push(new TransactionInstruction({ programId: ATA_PROGRAM, data: Buffer.from([1]), keys: [W(me.publicKey, true), W(lpAta), R(me.publicKey), R(lpMint), R(SystemProgram.programId), R(TOKEN_PROGRAM)] }));
  const [max0, max1] = solIs0 ? [solMax, usdcIn] : [usdcIn, solMax];
  ixs.push(
    new TransactionInstruction({
      programId: P,
      data: concat(disc('deposit'), u64(lp), u64(max0), u64(max1)),
      keys: [{ pubkey: me.publicKey, isSigner: true, isWritable: false }, R(AUTH), W(poolId), W(lpAta), W(ata(me.publicKey, pool.mint0)), W(ata(me.publicKey, pool.mint1)), W(pool.vault0), W(pool.vault1), R(TOKEN_PROGRAM), R(TOKEN_2022_PROGRAM), R(pool.mint0), R(pool.mint1), W(lpMint)],
    }),
  );
  ixs.push(new TransactionInstruction({ programId: TOKEN_PROGRAM, data: Buffer.from([9]), keys: [W(wsolAta), W(me.publicKey), { pubkey: me.publicKey, isSigner: true, isWritable: false }] }));

  const { blockhash } = await conn.getLatestBlockhash();
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: me.publicKey, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message());
  tx.sign([me]);
  const sim = await conn.simulateTransaction(tx, { sigVerify: false });
  console.log(sim.value.err ? `SIMULATION FAILED ${JSON.stringify(sim.value.err)}\n${(sim.value.logs ?? []).slice(-14).join('\n')}` : `simulation ok, ${sim.value.unitsConsumed} CU`);
  if (sim.value.err || !send) return;
  const sig = await conn.sendRawTransaction(tx.serialize());
  for (let i = 0; i < 60 && !(await conn.getSignatureStatus(sig)).value?.confirmationStatus; i++) await new Promise((r) => setTimeout(r, 1000));
  const p2 = await loadCpmmPool(poolId);
  const [a, b] = [await bal(p2.vault0), await bal(p2.vault1)];
  const s2 = solIs0 ? a - p2.owed0 : b - p2.owed1;
  const u2 = solIs0 ? b - p2.owed1 : a - p2.owed0;
  console.log(`DONE tx ${sig}\npool now ${Number(s2) / 1e9} SOL / ${Number(u2) / 1e6} USDC = $${(Number(u2) / 1e6 / (Number(s2) / 1e9)).toFixed(2)}`);
})().catch((e) => {
  console.error('FATAL', e?.message ?? e);
  process.exit(1);
});
