import { PublicKey } from '@solana/web3.js';

/**
 * DEVNET ONLY. card-vault is not audited (do not use with real funds). The RPC URL comes from `EXPO_PUBLIC_RPC_URL`
 * (e.g. a free Helius devnet URL in `app/.env.local`, never committed); otherwise the public devnet RPC.
 * Note: EXPO_PUBLIC_* values are compiled into the app bundle, so only use a free-tier key here.
 */
export const CLUSTER = 'devnet' as const;
export const RPC_URL = process.env.EXPO_PUBLIC_RPC_URL || 'https://api.devnet.solana.com';
export const RPC_IS_PUBLIC = !process.env.EXPO_PUBLIC_RPC_URL;
/** Devnet sponsor (`sponsor/` backend) that funds new testers; unset = public faucet. */
export const SPONSOR_URL = process.env.EXPO_PUBLIC_SPONSOR_URL || null;
/**
 * Devnet test cards (a software key that signs like a Visa card). Hidden from testers: only builds with
 * EXPO_PUBLIC_TEST_CARDS=1 (local dev / Expo Go via app/.env.local) can CREATE one. A wallet that already has a test
 * card can still use it.
 */
export const TEST_CARDS = process.env.EXPO_PUBLIC_TEST_CARDS === '1';

export const VAULT_PROGRAM = new PublicKey('HkXd4voUantxwKLCbTeexxrDbLQbB8d8qESZovAXMmSq');
export const SQUADS_PROGRAM = new PublicKey('SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf');
export const TOKEN_PROGRAM = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const TOKEN_2022_PROGRAM = new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
export const ATA_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');

/**
 * Policy for new vaults, seconds (docs/vault-spec.md). send_delay = 0: big-payment protection is off by default.
 * Every user-facing wait is 24 h (was: new card 48 h, recovery / new phrase 72 h); user-chosen later.
 * `long` (recovery phrase ALONE, lost phone AND every card) stays 14 days: a found paper must not take a wallet in a day.
 * Wallets keep the policy they were created with; screens show the wallet's own values (`waits` in the store).
 */
export const POLICY = {
  ttl: 900,
  enroll: 24 * 3600,
  recovery: 24 * 3600,
  long: 14 * 86400,
  sendDelay: 0,
  addrDelay: 24 * 3600,
  window: 7 * 86400,
};

/** "24 h", "3 days" — a policy wait in seconds, for copy. */
export const waitText = (s: number) => (s >= 72 * 3600 && s % 86400 === 0 ? `${s / 86400} days` : s >= 3600 ? `${Math.round(s / 3600)} h` : `${Math.max(1, Math.round(s / 60))} min`);

export const explorerTx = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=${CLUSTER}`;
export const explorerAddr = (a: string) => `https://explorer.solana.com/address/${a}?cluster=${CLUSTER}`;
export const FAUCET_URL = 'https://faucet.solana.com';
export const USDC_FAUCET_URL = 'https://faucet.circle.com';
