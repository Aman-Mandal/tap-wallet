// One-time ops: creates OUR devnet SOL/USDC market (Raydium CPMM) at the live SOL price, funded by the sponsor key.
// Devnet pools made by strangers have meaningless prices, so the app uses only this pool (swap.ts DEVNET_POOLS).
// Usage (from app/):  set -a; . ../sponsor/.env; set +a; npx tsx scripts/make-devnet-pool.ts <usdc> [--send]
// Without --send it only simulates. Prints the new pool id. The pool account is a fresh keypair (all PDA pool
// addresses for SOL/USDC on the standard fee configs are already taken by other people's devnet pools).
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { Buffer, concat, sha256, u64 } from '../src/chain/bytes';
import { ATA_PROGRAM, TOKEN_PROGRAM } from '../src/chain/config';
import { RAYDIUM_CPMM_DEVNET } from '../src/chain/swap';

const USDC = new PublicKey('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU');
const WSOL = new PublicKey('So11111111111111111111111111111111111111112');
const AMM_CONFIG = new PublicKey('5MxLgy9oPdTC3YgkiePHqr3EoCRD9uLVYRQS2ANAs7wy'); // index 0, 0.25 % trade fee
const CREATE_POOL_FEE = new PublicKey('3oE58BKVt8KuYkGxx8zBojugnymWmBiyafWgMrnb6eYy'); // Raydium devnet DEVNET_PROGRAM_ID.CREATE_CPMM_POOL_FEE_ACC
const P = RAYDIUM_CPMM_DEVNET;

const ata = (owner: PublicKey, mint: PublicKey) => PublicKey.findProgramAddressSync([owner.toBuffer(), TOKEN_PROGRAM.toBuffer(), mint.toBuffer()], ATA_PROGRAM)[0];
const pda = (...s: Buffer[]) => PublicKey.findProgramAddressSync(s, P)[0];
const W = (pubkey: PublicKey, isSigner = false) => ({ pubkey, isSigner, isWritable: true });
const R = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });

(async () => {
  const usdc = Number(process.argv[2]);
  const send = process.argv.includes('--send');
  if (!(usdc > 0)) throw new Error('usage: make-devnet-pool.ts <usdc> [--send]');
  const conn = new Connection(process.env.RPC_URL || 'https://api.devnet.solana.com', 'confirmed');
  if ((await conn.getGenesisHash()) !== 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG') throw new Error('not devnet');
  const creator = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(process.env.SPONSOR_SECRET_KEY!)));
  const price = (await (await fetch(`https://lite-api.jup.ag/price/v3?ids=${WSOL.toBase58()}`)).json())[WSOL.toBase58()].usdPrice as number;
  const usdcRaw = BigInt(Math.round(usdc * 1e6));
  const solRaw = BigInt(Math.round((usdc / price) * 1e9));
  console.log(`creator ${creator.publicKey.toBase58()}  SOL $${price.toFixed(2)}  → ${Number(solRaw) / 1e9} SOL + ${usdc} USDC`);

  const [t0, t1] = Buffer.compare(WSOL.toBuffer(), USDC.toBuffer()) < 0 ? [WSOL, USDC] : [USDC, WSOL];
  const [a0, a1] = t0.equals(WSOL) ? [solRaw, usdcRaw] : [usdcRaw, solRaw];
  const pool = Keypair.generate();
  const lpMint = pda(Buffer.from('pool_lp_mint'), pool.publicKey.toBuffer());
  const wsolAta = ata(creator.publicKey, WSOL);
  const ixs = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
    new TransactionInstruction({ programId: ATA_PROGRAM, data: Buffer.from([1]), keys: [W(creator.publicKey, true), W(wsolAta), R(creator.publicKey), R(WSOL), R(SystemProgram.programId), R(TOKEN_PROGRAM)] }),
    SystemProgram.transfer({ fromPubkey: creator.publicKey, toPubkey: wsolAta, lamports: solRaw }),
    new TransactionInstruction({ programId: TOKEN_PROGRAM, data: Buffer.from([17]), keys: [W(wsolAta)] }),
    new TransactionInstruction({
      programId: P,
      data: concat(sha256(Buffer.from('global:initialize')).subarray(0, 8), u64(a0), u64(a1), u64(0)),
      keys: [
        W(creator.publicKey, true),
        R(AMM_CONFIG),
        R(PublicKey.findProgramAddressSync([Buffer.from('vault_and_lp_mint_auth_seed')], P)[0]),
        W(pool.publicKey, true),
        R(t0),
        R(t1),
        W(lpMint),
        W(ata(creator.publicKey, t0)),
        W(ata(creator.publicKey, t1)),
        W(ata(creator.publicKey, lpMint)),
        W(pda(Buffer.from('pool_vault'), pool.publicKey.toBuffer(), t0.toBuffer())),
        W(pda(Buffer.from('pool_vault'), pool.publicKey.toBuffer(), t1.toBuffer())),
        W(CREATE_POOL_FEE),
        W(pda(Buffer.from('observation'), pool.publicKey.toBuffer())),
        R(TOKEN_PROGRAM),
        R(TOKEN_PROGRAM),
        R(TOKEN_PROGRAM),
        R(ATA_PROGRAM),
        R(SystemProgram.programId),
        R(SYSVAR_RENT_PUBKEY),
      ],
    }),
    // leftover wrapped SOL back to plain SOL
    new TransactionInstruction({ programId: TOKEN_PROGRAM, data: Buffer.from([9]), keys: [W(wsolAta), W(creator.publicKey), { pubkey: creator.publicKey, isSigner: true, isWritable: false }] }),
  ];
  const { blockhash } = await conn.getLatestBlockhash();
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: creator.publicKey, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message());
  tx.sign([creator, pool]);
  const sim = await conn.simulateTransaction(tx, { sigVerify: false });
  console.log(sim.value.err ? `SIMULATION FAILED ${JSON.stringify(sim.value.err)}\n${(sim.value.logs ?? []).slice(-12).join('\n')}` : `simulation ok, ${sim.value.unitsConsumed} CU`);
  if (sim.value.err || !send) return;
  const sig = await conn.sendRawTransaction(tx.serialize());
  for (let i = 0; i < 60 && !(await conn.getSignatureStatus(sig)).value?.confirmationStatus; i++) await new Promise((r) => setTimeout(r, 1000));
  console.log(`POOL ${pool.publicKey.toBase58()}  tx ${sig}`);
})().catch((e) => {
  console.error('FATAL', e?.message ?? e);
  process.exit(1);
});
