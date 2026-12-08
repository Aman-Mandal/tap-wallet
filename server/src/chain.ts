// Solana side: balances, the transfer, and finding a tap wallet on chain from its phone key.
import { Connection, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from '@solana/web3.js';
import { SQUADS_PROGRAM, VAULT_PROGRAM, config } from './config.ts';

export const conn = new Connection(config.rpcUrl, 'confirmed');

/** Refuses to run against anything but devnet (the genesis hash identifies the cluster). */
export async function assertDevnet() {
  const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
  const g = await conn.getGenesisHash();
  if (g !== DEVNET_GENESIS && process.env.ALLOW_NON_DEVNET !== '1') throw new Error(`RPC is not devnet (genesis ${g}); the sponsor is devnet-only`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Public devnet RPC rate-limits (429); retry a few times with backoff. */
export async function retry<T>(fn: () => Promise<T>, tries = 5): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries - 1) throw e;
      await sleep(400 * 2 ** i);
    }
  }
}

export const balance = (a: PublicKey) => retry(() => conn.getBalance(a, 'confirmed'));

export async function transfer(to: PublicKey, lamports: number) {
  const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: config.sponsor.publicKey, toPubkey: to, lamports }));
  return sendAndConfirmTransaction(conn, tx, [config.sponsor], { commitment: 'confirmed' });
}

/**
 * The tap wallet owned by this phone key, read from card-vault's Config account (layout: docs/vault-spec.md;
 * same as wallet/src/chain/vault.ts): 231 bytes, version byte 4, multisig at [1..33), owner (phone key) at [33..65).
 * Returns the Squads vault address (index 0) that holds the user's money.
 */
export async function walletOf(owner: PublicKey) {
  const res = await retry(() =>
    conn.getProgramAccounts(VAULT_PROGRAM, { filters: [{ dataSize: 231 }, { memcmp: { offset: 33, bytes: owner.toBase58() } }] }),
  );
  const live = res.filter((r) => r.account.data[0] === 4);
  if (!live.length) return null;
  const { pubkey: config_, account } = live[live.length - 1];
  const ms = new PublicKey(account.data.subarray(1, 33));
  // The multisig must really be a Squads account (card-vault's InitConfig checked membership + config authority).
  const msInfo = await retry(() => conn.getAccountInfo(ms));
  if (!msInfo || !msInfo.owner.equals(SQUADS_PROGRAM)) return null;
  const [vault] = PublicKey.findProgramAddressSync([Buffer.from('multisig'), ms.toBuffer(), Buffer.from('vault'), Buffer.from([0])], SQUADS_PROGRAM);
  return { config: config_, multisig: ms, vault };
}
