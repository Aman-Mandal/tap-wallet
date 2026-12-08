import { SPONSOR_URL } from './config';

/**
 * Devnet sponsor client (`sponsor/` backend): funds a new phone key (fees + account deposits) and, once the wallet
 * exists, the wallet itself so testers can send right away. Optional: without EXPO_PUBLIC_SPONSOR_URL the app falls back
 * to the public devnet faucet.
 */
export class SponsorError extends Error {
  kind = 'sponsor' as const; // humanError() shows `message` as is
  code: string;
  status: number;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const sponsorEnabled = !!SPONSOR_URL;

async function post(path: string, body: object): Promise<{ signature: string | null; sol: number }> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 45_000); // the sponsor waits for confirmation
  try {
    const r = await fetch(`${SPONSOR_URL!.replace(/\/$/, '')}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new SponsorError(r.status, j.error ?? 'error', j.message ?? 'The test-SOL service is unavailable.');
    return j;
  } catch (e) {
    if (e instanceof SponsorError) throw e;
    throw new SponsorError(0, 'unreachable', 'The test-SOL service is unreachable.');
  } finally {
    clearTimeout(t);
  }
}

/** New phone key: PHONE_GRANT (0.1 SOL). Later calls refill it when it runs low (once a day, limited). */
export const fundPhone = (address: string) => post('/v1/fund/phone', { address });

/** Once per wallet: WALLET_GRANT (0.2 SOL) to the wallet this phone key owns. Retries while the new wallet becomes visible. */
export async function fundWallet(owner: string) {
  for (let i = 0; ; i++) {
    try {
      return await post('/v1/fund/wallet', { owner });
    } catch (e) {
      if (!(e instanceof SponsorError) || e.code !== 'no_wallet' || i >= 4) throw e;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}
