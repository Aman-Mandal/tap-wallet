import { ComputeBudgetProgram, Connection, Keypair, type PublicKey, TransactionMessage, VersionedTransaction, type AddressLookupTableAccount, type TransactionInstruction } from '@solana/web3.js';
import { Buffer } from './bytes';
import { RPC_URL, SQUADS_PROGRAM, VAULT_PROGRAM } from './config';

export const conn = new Connection(RPC_URL, { commitment: 'confirmed', disableRetryOnRateLimit: false });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retries reads on rate limits / flaky networks (public devnet answers 429 often). */
export async function retry<T>(fn: () => Promise<T>, tries = 4): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      const m = String((e as Error)?.message ?? e);
      if (!/429|Too Many|fetch failed|Network request failed|timed? ?out|ECONN|503|502|504/i.test(m)) throw e;
      await sleep(500 * 2 ** i);
    }
  }
  throw last;
}

export class TxError extends Error {
  constructor(
    message: string,
    public logs: string[] = [],
    public signature?: string,
    /** true = we know nothing was applied on-chain (safe to retry). */
    public notSent = false,
  ) {
    super(message);
  }
}

/**
 * Builds, signs, sends and confirms a v0 transaction. The first signer pays the fee. Re-broadcasts until confirmed or
 * the blockhash expires (then nothing was applied). Program errors come back as TxError with the logs.
 */
/** A signer that signs elsewhere (the phone key held by an MWA wallet, `keys.ts` WalletSigner). Kept structural so this
 * file never imports the wallet code (the Node test scripts load it). */
export type ExternalSigner = { publicKey: PublicKey; signTransaction(tx: VersionedTransaction): Promise<VersionedTransaction> };
/**
 * Takes the phone key's signature from what a wallet returned and puts it into `tx`. Refuses if the wallet changed the
 * message (other signatures would no longer match, and the user would have approved something else) or didn't sign.
 */
export function mergeExternalSignature(tx: VersionedTransaction, signed: VersionedTransaction, signer: PublicKey) {
  if (!Buffer.from(signed.message.serialize()).equals(Buffer.from(tx.message.serialize()))) throw new Error('Your wallet app changed the transaction, so it can’t be sent. Try again or use another wallet.');
  const i = tx.message.staticAccountKeys.findIndex((k) => k.equals(signer));
  const sig = i < 0 ? undefined : signed.signatures[i];
  if (!sig || sig.every((b) => b === 0)) throw new Error('Your wallet app didn’t sign.');
  tx.signatures[i] = sig;
  return tx;
}

/** A transaction signer: a local key (recovery phrase, fresh account keys, built-in phone key) or a wallet-held phone key. */
export type AnySigner = Keypair | ExternalSigner;

export async function sendTx(ixs: TransactionInstruction[], signers: AnySigner[], opts: { cu?: number; lookups?: AddressLookupTableAccount[] } = {}) {
  const payer = signers[0];
  const { blockhash, lastValidBlockHeight } = await retry(() => conn.getLatestBlockhash('confirmed'));
  const all = opts.cu ? [ComputeBudgetProgram.setComputeUnitLimit({ units: opts.cu }), ...ixs] : ixs;
  const msg = new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: blockhash, instructions: all }).compileToV0Message(opts.lookups);
  const tx = new VersionedTransaction(msg);
  // Local keys sign first; a wallet-held phone key (MWA) signs last, so its approval screen sees the final transaction.
  const local = signers.filter((k): k is Keypair => k instanceof Keypair);
  if (local.length) tx.sign(local);
  for (const k of signers) if (!(k instanceof Keypair)) await k.signTransaction(tx);
  const raw = tx.serialize();
  let sig: string;
  try {
    sig = await retry(() => conn.sendRawTransaction(raw, { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 0 }));
  } catch (e) {
    const logs = ((e as { logs?: string[] }).logs ?? (e as { transactionLogs?: string[] }).transactionLogs ?? []) as string[];
    throw new TxError(String((e as Error)?.message ?? e), logs, undefined, true);
  }
  const started = Date.now();
  for (let n = 0; ; n++) {
    await sleep(n < 4 ? 600 : 1200);
    const st = await retry(() => conn.getSignatureStatuses([sig])).catch(() => null);
    const s = st?.value?.[0];
    if (s?.err) {
      const t = await conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }).catch(() => null);
      throw new TxError(JSON.stringify(s.err), t?.meta?.logMessages ?? [], sig);
    }
    if (s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) return sig;
    if (n % 3 === 2) conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }).catch(() => {});
    if (n % 5 === 4) {
      const h = await conn.getBlockHeight('confirmed').catch(() => 0);
      if (h > lastValidBlockHeight) throw new TxError('expired', [], sig, true);
    }
    if (Date.now() - started > 90_000) throw new TxError('timeout', [], sig);
  }
}

// ---------------- human error messages ----------------

const VAULT_ERR: Record<number, string> = {
  1: 'The card’s signature didn’t check out. Tap again.',
  3: 'The card’s signature didn’t check out. Tap again.',
  5: 'The card’s signature didn’t check out. Tap again.',
  7: 'The card’s signature didn’t check out. Tap again.',
  8: 'The card signed something else. Tap again.',
  9: 'This card signs in a format we don’t support.',
  104: 'This wallet already has 4 cards.',
  105: 'This payment request is no longer valid. Start again.',
  106: 'The payment request timed out. Start again.',
  107: 'This payment request changed. Start again.',
  109: 'That card tap was already used. Tap again.',
  110: 'This card signs in a format we don’t support.',
  111: 'That card isn’t active on this wallet.',
  112: 'Your wallet is frozen.',
  113: 'This needs a second factor: a card tap or your recovery phrase.',
  114: 'Not ready yet — the waiting time isn’t over.',
  115: 'This was already done or cancelled.',
  116: 'That card doesn’t match this request.',
  117: 'Your wallet isn’t frozen.',
  118: 'This change expired or was replaced.',
  119: 'This payment was already approved.',
  120: 'One moment — wait a few seconds, then try again.',
  121: 'That card approval expired or was already used. Tap again.',
};

type Reporter = (e: unknown, shown: string) => void;
let reporter: Reporter | null = null;
/** The app registers its failure log here (src/lib/telemetry.ts); chain code stays free of app imports. */
export function setErrorReporter(fn: Reporter | null) {
  reporter = fn;
}

/** One short sentence for a toast or an error state (and reported to the failure log). Never includes raw logs. */
export function humanError(e: unknown): string {
  const shown = humanErrorText(e);
  try {
    reporter?.(e, shown);
  } catch {}
  return shown;
}

function humanErrorText(e: unknown): string {
  const msg = String((e as Error)?.message ?? e ?? '');
  const logs = e instanceof TxError ? e.logs.join('\n') : '';
  const all = msg + '\n' + logs + '\n' + String((e as { code?: unknown })?.code ?? '');
  if ((e as { kind?: string })?.kind && e instanceof Error) return e.message; // CardError: already human
  // Mobile Wallet Adapter (phone key held by Seed Vault / a wallet app)
  if (/^Your wallet app/.test(msg)) return msg;
  if (/ERROR_WALLET_NOT_FOUND|Found no installed wallet/i.test(all)) return 'No wallet app found on this phone. Install one, or use Seed Vault on Seeker.';
  if (/declined|rejected|not signed|ERROR_AUTHORIZATION_FAILED|ERROR_NOT_SIGNED|cancell?ed by the user|^-[13]$/im.test(all)) return 'You cancelled in your wallet app. Nothing was sent.';
  if (/ERROR_SESSION_CLOSED|ERROR_SESSION_TIMEOUT|ERROR_ASSOCIATION/i.test(all)) return 'Your wallet app closed before signing. Try again.';
  const vc = /card-vault error (\d+)/.exec(all);
  if (vc && VAULT_ERR[+vc[1]]) return VAULT_ERR[+vc[1]];
  const vaultFail = new RegExp(`Program ${VAULT_PROGRAM.toBase58()} failed: custom program error: 0x([0-9a-f]+)`, 'i').exec(all);
  if (vaultFail && VAULT_ERR[parseInt(vaultFail[1], 16)]) return VAULT_ERR[parseInt(vaultFail[1], 16)];
  if (/stale ATC/.test(all)) return VAULT_ERR[109];
  if (/Attempt to debit an account but found no record of a prior credit|insufficient funds for fee|InsufficientFundsForFee/i.test(all)) return 'This phone needs test SOL for network fees. Top it up in Settings.';
  if (/InsufficientFundsForRent|insufficient funds for rent/i.test(all)) return 'Sends of SOL to a brand-new address must be at least 0.001 SOL.';
  if (/insufficient lamports|InsufficientFunds|insufficient funds/i.test(all)) return 'Not enough balance for this.';
  if (new RegExp(`Program ${SQUADS_PROGRAM.toBase58()}`).test(all) && /NotAMember/.test(all)) return 'This phone is no longer the owner of this wallet.';
  if (/ExceededSlippage|SlippageToleranceExceeded/.test(all)) return 'The price moved more than your slippage allows. Nothing was swapped. Get a new quote.';
  if (/StaleProposal|InvalidProposalStatus/.test(all)) return 'This payment request is no longer valid. Start again.';
  if (/429|Too Many Requests/i.test(all)) return 'The network is busy. Try again in a moment.';
  if (/Network request failed|fetch failed|offline/i.test(all)) return 'You’re offline. Check your connection.';
  if (/expired|block height exceeded/i.test(msg)) return 'The network took too long. Nothing was sent — try again.';
  if (/timeout/i.test(msg)) return 'Still waiting for the network. Check Activity in a minute.';
  if (/airdrop/i.test(all)) return 'The test faucet is busy. Try again later or use faucet.solana.com.';
  return 'Something went wrong. Please try again.';
}
