// Ops: withdraw the sponsor's liquidity from OUR devnet SOL/USDC pool (Raydium CPMM `withdraw`), e.g. before a reset when
// the pool price has drifted far and there isn't enough USDC to swap it back. Then run pool-add.ts with the USDC to
// re-seed at the live price (on a near-empty pool its rebalance swap is tiny).
// Usage (from app/):  set -a; . ../server/.env; set +a; npx tsx scripts/pool-withdraw.ts [--send]
// Without --send it only simulates.
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { Buffer, concat, sha256, u64 } from '../src/chain/bytes';
import { ATA_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from '../src/chain/config';
import { DEVNET_POOLS, loadCpmmPool, RAYDIUM_CPMM_DEVNET as P } from '../src/chain/swap';

const WSOL = new PublicKey('So11111111111111111111111111111111111111112');
const MEMO = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
const ata = (owner: PublicKey, mint: PublicKey) => PublicKey.findProgramAddressSync([owner.toBuffer(), TOKEN_PROGRAM.toBuffer(), mint.toBuffer()], ATA_PROGRAM)[0];
const W = (pubkey: PublicKey, isSigner = false) => ({ pubkey, isSigner, isWritable: true });
const R = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });
const disc = (n: string) => sha256(Buffer.from(`global:${n}`)).subarray(0, 8);
const AUTH = PublicKey.findProgramAddressSync([Buffer.from('vault_and_lp_mint_auth_seed')], P)[0];

(async () => {
  const send = process.argv.includes('--send');
  const conn = new Connection(process.env.RPC_URL || 'https://api.devnet.solana.com', 'confirmed');
  if ((await conn.getGenesisHash()) !== 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG') throw new Error('not devnet');
  const me = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(process.env.SPONSOR_SECRET_KEY!)));
  const poolId = DEVNET_POOLS[0].id;
  const pool = await loadCpmmPool(poolId);
  const info = await conn.getAccountInfo(poolId);
  const lpMint = new PublicKey(info!.data.subarray(136, 168));
  const lpSupply = Buffer.from(info!.data).readBigUInt64LE(333);
  const lpAta = ata(me.publicKey, lpMint);
  const mine = BigInt((await conn.getTokenAccountBalance(lpAta)).value.amount);
  console.log(`sponsor LP ${mine} of ${lpSupply} (${((Number(mine) / Number(lpSupply)) * 100).toFixed(4)} %)`);
  if (mine === 0n) throw new Error('sponsor holds no LP');

  const ixs: TransactionInstruction[] = [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 })];
  for (const m of [pool.mint0, pool.mint1]) ixs.push(new TransactionInstruction({ programId: ATA_PROGRAM, data: Buffer.from([1]), keys: [W(me.publicKey, true), W(ata(me.publicKey, m)), R(me.publicKey), R(m), R(SystemProgram.programId), R(TOKEN_PROGRAM)] }));
  ixs.push(
    new TransactionInstruction({
      programId: P,
      data: concat(disc('withdraw'), u64(mine), u64(0), u64(0)),
      keys: [{ pubkey: me.publicKey, isSigner: true, isWritable: false }, R(AUTH), W(poolId), W(lpAta), W(ata(me.publicKey, pool.mint0)), W(ata(me.publicKey, pool.mint1)), W(pool.vault0), W(pool.vault1), R(TOKEN_PROGRAM), R(TOKEN_2022_PROGRAM), R(pool.mint0), R(pool.mint1), W(lpMint), R(MEMO)],
    }),
  );
  // unwrap: close the wSOL account back to native SOL
  ixs.push(new TransactionInstruction({ programId: TOKEN_PROGRAM, data: Buffer.from([9]), keys: [W(ata(me.publicKey, WSOL)), W(me.publicKey), { pubkey: me.publicKey, isSigner: true, isWritable: false }] }));

  const { blockhash } = await conn.getLatestBlockhash();
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: me.publicKey, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message());
  tx.sign([me]);
  const sim = await conn.simulateTransaction(tx, { sigVerify: false });
  console.log(sim.value.err ? `SIMULATION FAILED ${JSON.stringify(sim.value.err)}\n${(sim.value.logs ?? []).slice(-14).join('\n')}` : `simulation ok, ${sim.value.unitsConsumed} CU`);
  if (sim.value.err || !send) return;
  const sig = await conn.sendRawTransaction(tx.serialize());
  for (let i = 0; i < 60 && !(await conn.getSignatureStatus(sig)).value?.confirmationStatus; i++) await new Promise((r) => setTimeout(r, 1000));
  const [a, b] = [await conn.getTokenAccountBalance(pool.vault0), await conn.getTokenAccountBalance(pool.vault1)];
  console.log(`DONE tx ${sig}\npool vaults now ${a.value.uiAmountString} / ${b.value.uiAmountString}`);
})().catch((e) => {
  console.error('FATAL', e?.message ?? e);
  process.exit(1);
});
