import { PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from '@solana/web3.js';
import { Buffer, concat, sha256, u64 } from './bytes';
import { ATA_PROGRAM, CLUSTER, TOKEN_PROGRAM } from './config';
import { conn, retry } from './rpc';
import { SOL_MINT } from './tokens';
import { ataOf, type VaultKeys } from './vault';

// Swaps from the vault. Every swap is a Squads vault transaction (vault = the user, as signer) approved by a card tap,
// like a send (vault.prepareTx). Providers:
//  - devnet: our own Raydium CPMM pools (DEVNET_POOLS; Raydium's constant-product program runs on devnet, Jupiter is
//    mainnet-only).
//    Quotes are computed here from the pool's on-chain reserves with the program's own formula.
//  - mainnet: Jupiter (not built yet).
// Token ids follow tokens.ts Holding.id: 'SOL' for native SOL, else the mint. Native SOL is wrapped inside the vault
// transaction and unwrapped at the end, so the vault never keeps a wrapped-SOL balance.

export const RAYDIUM_CPMM_DEVNET = new PublicKey('DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb');
const WSOL = new PublicKey(SOL_MINT);
/** A swap problem the user can act on (already human; humanError shows it as is). */
export class SwapError extends Error {
  kind = 'swap' as const;
}
const disc = (name: string) => sha256(Buffer.from(`global:${name}`)).subarray(0, 8);

export type SwapToken = { id: string; mint: PublicKey; program: PublicKey; decimals: number };
export const solToken: SwapToken = { id: 'SOL', mint: WSOL, program: TOKEN_PROGRAM, decimals: 9 };
export const DEVNET_USDC = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
/** Tokens the swap screen offers (those with a market in DEVNET_POOLS). */
export const SWAP_TOKENS: SwapToken[] = [solToken, { id: DEVNET_USDC, mint: new PublicKey(DEVNET_USDC), program: TOKEN_PROGRAM, decimals: 6 }];
export const swapToken = (id: string) => SWAP_TOKENS.find((t) => t.id === id) ?? null;
/** SOL kept back on a SOL → token swap: the vault pays rent for its new token account (~0.00204 SOL) + margin. */
export const SOL_RESERVE = 3_000_000n;
/** Programs a swap goes through (history shows these as swaps, not as payments to a stranger). */
export const SWAP_PROGRAMS = [RAYDIUM_CPMM_DEVNET.toBase58()];

export type Quote = {
  provider: 'raydium-devnet';
  input: SwapToken;
  output: SwapToken;
  inRaw: bigint;
  outRaw: bigint;
  /** the least the vault accepts; the swap fails on chain below it */
  minOutRaw: bigint;
  slippageBps: number;
  /** pool fee taken from the input (raw input units) */
  feeRaw: bigint;
  /** how far this trade moves the price, percent (output vs. the pool's current price) */
  priceImpactPct: number;
  pool: CpmmPool;
  at: number;
};

// ---------------- Raydium CPMM (cp-swap) ----------------

export type CpmmPool = {
  id: PublicKey;
  ammConfig: PublicKey;
  vault0: PublicKey;
  vault1: PublicKey;
  mint0: PublicKey;
  mint1: PublicKey;
  program0: PublicKey;
  program1: PublicKey;
  observation: PublicKey;
  decimals0: number;
  decimals1: number;
  status: number;
  /** fees held in the vaults that are not part of the reserves */
  owed0: bigint;
  owed1: bigint;
  tradeFeeRate: bigint; // per 1_000_000
};

/** PoolState layout (raydium-cp-swap states/pool.rs), checked against a live devnet pool 2026-12-03. */
export async function loadCpmmPool(id: PublicKey): Promise<CpmmPool> {
  const a = await retry(() => conn.getAccountInfo(id, 'confirmed'));
  if (!a || !a.owner.equals(RAYDIUM_CPMM_DEVNET) || a.data.length < 413) throw new SwapError('swap pool not found');
  const d = Buffer.from(a.data);
  const key = (i: number) => new PublicKey(d.subarray(8 + 32 * i, 40 + 32 * i));
  const r = (o: number) => d.readBigUInt64LE(o);
  const ammConfig = key(0);
  const cfg = await retry(() => conn.getAccountInfo(ammConfig, 'confirmed'));
  if (!cfg) throw new SwapError('swap pool config not found');
  return {
    id,
    ammConfig,
    vault0: key(2),
    vault1: key(3),
    mint0: key(5),
    mint1: key(6),
    program0: key(7),
    program1: key(8),
    observation: key(9),
    status: d[329],
    decimals0: d[331],
    decimals1: d[332],
    // protocol + fund + creator fees, per token
    owed0: r(341) + r(357) + r(397),
    owed1: r(349) + r(365) + r(405),
    // AmmConfig: disc 8, bump 1, disable_create_pool 1, index 2, trade_fee_rate u64
    tradeFeeRate: Buffer.from(cfg.data).readBigUInt64LE(12),
  };
}

/**
 * Our own devnet markets (scripts/make-devnet-pool.ts, funded by the sponsor key at the live price). Pools made by
 * strangers on devnet have meaningless prices, so only these are used. Small: big swaps move the price a lot.
 */
export const DEVNET_POOLS: { id: PublicKey; mints: [string, string] }[] = [
  // SOL / USDC (Circle devnet), created 2026-12-15 with 0.5219 SOL + 29 USDC at $55.56; sponsor-owned only.
  // (The 2026-12-03 pool 2wGNwS7B… drifted to $4 after other LPs joined; the emvprobe app still uses it.)
  { id: new PublicKey('GvDiUh57USf3e4rihXA88kHhMs2iWA6iN1RDKVLmDCam'), mints: [SOL_MINT, DEVNET_USDC] },
];
export const poolFor = (a: PublicKey, b: PublicKey) => DEVNET_POOLS.find((p) => p.mints.includes(a.toBase58()) && p.mints.includes(b.toBase58()) && !a.equals(b))?.id ?? null;

async function reserves(p: CpmmPool) {
  const [b0, b1] = await Promise.all([p.vault0, p.vault1].map((v) => retry(() => conn.getTokenAccountBalance(v, 'confirmed'))));
  return { r0: BigInt(b0.value.amount) - p.owed0, r1: BigInt(b1.value.amount) - p.owed1 };
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** cp-swap swap_base_input: fee = ceil(in * rate / 1e6) off the input, then x * y = k. */
export function cpmmOut(inRaw: bigint, rIn: bigint, rOut: bigint, feeRate: bigint) {
  const fee = ceilDiv(inRaw * feeRate, 1_000_000n);
  const net = inRaw - fee;
  return { out: (net * rOut) / (rIn + net), fee };
}

export async function quote(input: SwapToken, output: SwapToken, inRaw: bigint, slippageBps = 100): Promise<Quote> {
  if (CLUSTER !== 'devnet') throw new SwapError('Swaps on this network are not available yet');
  if (input.mint.equals(output.mint)) throw new SwapError('Pick two different tokens');
  if (inRaw <= 0n) throw new SwapError('Enter an amount');
  const id = poolFor(input.mint, output.mint);
  if (!id) throw new SwapError('No market for this pair yet');
  const pool = await loadCpmmPool(id);
  if (pool.status & 0b100) throw new SwapError('This market is paused');
  const zeroIn = pool.mint0.equals(input.mint);
  const { r0, r1 } = await reserves(pool);
  const [rIn, rOut] = zeroIn ? [r0, r1] : [r1, r0];
  if (rIn <= 0n || rOut <= 0n) throw new SwapError('This market has no liquidity');
  const { out, fee } = cpmmOut(inRaw, rIn, rOut, pool.tradeFeeRate);
  if (out <= 0n) throw new SwapError('Amount too small to swap');
  // price impact: output at the pool's current price (fee-free) vs. what this trade gets
  const spot = (Number(inRaw - fee) * Number(rOut)) / Number(rIn);
  const priceImpactPct = spot > 0 ? Math.max(0, (1 - Number(out) / spot) * 100) : 0;
  const minOutRaw = (out * BigInt(10_000 - slippageBps)) / 10_000n;
  return { provider: 'raydium-devnet', input, output, inRaw, outRaw: out, minOutRaw, slippageBps, feeRaw: fee, priceImpactPct, pool, at: Date.now() };
}

// ---------------- instructions (run inside the vault transaction, vault = signer) ----------------

const W = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });
const R = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false });

/** CreateIdempotent paid by the vault itself (rent stays the user's: a closed wrapped-SOL account returns it). */
const createAtaByVault = (vault: PublicKey, mint: PublicKey, program: PublicKey) =>
  new TransactionInstruction({
    programId: ATA_PROGRAM,
    data: Buffer.from([1]),
    keys: [{ pubkey: vault, isSigner: true, isWritable: true }, W(ataOf(vault, mint, program)), R(vault), R(mint), R(SystemProgram.programId), R(program)],
  });
const syncNative = (account: PublicKey) => new TransactionInstruction({ programId: TOKEN_PROGRAM, data: Buffer.from([17]), keys: [W(account)] });
const closeAccount = (account: PublicKey, owner: PublicKey) =>
  new TransactionInstruction({ programId: TOKEN_PROGRAM, data: Buffer.from([9]), keys: [W(account), W(owner), { pubkey: owner, isSigner: true, isWritable: false }] });

const authorityOf = (program: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from('vault_and_lp_mint_auth_seed')], program)[0];

/** The vault transaction's instructions for a quote: wrap SOL if needed, swap, unwrap. */
export function swapInstructions(v: VaultKeys, q: Quote): TransactionInstruction[] {
  const vault = v.vaultPda;
  const p = q.pool;
  const zeroIn = p.mint0.equals(q.input.mint);
  const [inVault, outVault, inProg, outProg] = zeroIn ? [p.vault0, p.vault1, p.program0, p.program1] : [p.vault1, p.vault0, p.program1, p.program0];
  const inAta = ataOf(vault, q.input.mint, inProg);
  const outAta = ataOf(vault, q.output.mint, outProg);
  const solIn = q.input.id === 'SOL';
  const solOut = q.output.id === 'SOL';
  const ixs: TransactionInstruction[] = [];
  if (solIn) ixs.push(createAtaByVault(vault, WSOL, TOKEN_PROGRAM), SystemProgram.transfer({ fromPubkey: vault, toPubkey: inAta, lamports: q.inRaw }), syncNative(inAta));
  ixs.push(createAtaByVault(vault, q.output.mint, outProg));
  ixs.push(
    new TransactionInstruction({
      programId: RAYDIUM_CPMM_DEVNET,
      data: concat(disc('swap_base_input'), u64(q.inRaw), u64(q.minOutRaw)),
      keys: [
        { pubkey: vault, isSigner: true, isWritable: false },
        R(authorityOf(RAYDIUM_CPMM_DEVNET)),
        R(p.ammConfig),
        W(p.id),
        W(inAta),
        W(outAta),
        W(inVault),
        W(outVault),
        R(inProg),
        R(outProg),
        R(q.input.mint),
        R(q.output.mint),
        W(p.observation),
      ],
    }),
  );
  if (solIn) ixs.push(closeAccount(inAta, vault));
  if (solOut) ixs.push(closeAccount(outAta, vault));
  return ixs;
}

/** Compute for the execute transaction (Squads execute + wrap + swap + unwrap). */
export const SWAP_EXECUTE_CU = 300_000;
