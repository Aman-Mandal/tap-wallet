// Settings from the environment (see .env.example). DEVNET ONLY: the sponsor refuses to start on any other cluster.
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js';

function num(name: string, def: number) {
  const v = process.env[name];
  if (v === undefined || v === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number`);
  return n;
}
const sol = (name: string, def: number) => Math.round(num(name, def) * LAMPORTS_PER_SOL);

function sponsorKey() {
  const raw = process.env.SPONSOR_SECRET_KEY;
  if (!raw) throw new Error('SPONSOR_SECRET_KEY is not set (run `npm run keygen` to create one)');
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)));
}

export const RPC_URL = process.env.RPC_URL || 'https://api.devnet.solana.com';

export const config = {
  port: num('PORT', 8787),
  rpcUrl: RPC_URL,
  sponsor: sponsorKey(),
  dbPath: process.env.DB_PATH || './data/sponsor.db',
  /**
   * Client IP behind a proxy. IP_HEADER names a header the proxy sets itself (Railway: x-real-ip); otherwise
   * TRUST_PROXY=1 takes the LAST X-Forwarded-For entry (the one our proxy appended; earlier entries are client-written).
   */
  ipHeader: (process.env.IP_HEADER || '').trim().toLowerCase(),
  trustProxy: process.env.TRUST_PROXY === '1',

  /** First grant to a new phone key (fees + account deposits). */
  phoneGrant: sol('PHONE_GRANT_SOL', 0.1),
  /** One grant to each new wallet (the Squads vault address), so testers can send straight away. */
  walletGrant: sol('WALLET_GRANT_SOL', 0.2),
  /** Phone refill: only when its balance is below this, at most once per REFILL_EVERY_HOURS, at most REFILL_MAX times. */
  refillBelow: sol('REFILL_BELOW_SOL', 0.02),
  refillEveryMs: num('REFILL_EVERY_HOURS', 24) * 3600_000,
  refillMax: num('REFILL_MAX', 5),
  /** New phone keys funded per client IP per day (refills don't count). */
  perIpPerDay: num('PER_IP_PER_DAY', 10),
  /** Total SOL the sponsor may give out per UTC day, all endpoints. */
  dailyCap: sol('DAILY_CAP_SOL', 5),
  /** Log a warning (and report in /health) when the sponsor balance drops below this. */
  lowBalance: sol('LOW_BALANCE_SOL', 1),
};

export const VAULT_PROGRAM = new PublicKey(process.env.VAULT_PROGRAM || 'HkXd4voUantxwKLCbTeexxrDbLQbB8d8qESZovAXMmSq');
export const SQUADS_PROGRAM = new PublicKey('SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf');
