import { PublicKey } from '@solana/web3.js';
import { conn, retry } from './rpc';
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from './config';

// Balances come from devnet. Names, logos and USD prices come from Jupiter (free, no key), which only knows mainnet,
// so devnet mints are mapped to their mainnet twin. Unknown devnet tokens get no price and a neutral icon.

export const SOL_MINT = 'So11111111111111111111111111111111111111112';
const MAINNET_TWIN: Record<string, string> = {
  '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU': 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // Circle devnet USDC → USDC
};
const JUP = 'https://lite-api.jup.ag';

export type Holding = {
  /** devnet mint ('SOL' for native SOL) */
  id: string;
  mint: PublicKey | null;
  program: PublicKey | null;
  decimals: number;
  raw: bigint;
  amount: number;
};

export type TokenMeta = { symbol: string; name: string; icon?: string; price?: number; change24h?: number; verified: boolean };

export async function loadHoldings(owner: PublicKey): Promise<Holding[]> {
  const [lamports, ...lists] = await Promise.all([
    retry(() => conn.getBalance(owner, 'confirmed')),
    ...[TOKEN_PROGRAM, TOKEN_2022_PROGRAM].map((programId) => retry(() => conn.getParsedTokenAccountsByOwner(owner, { programId }, 'confirmed'))),
  ]);
  const out: Holding[] = [{ id: 'SOL', mint: null, program: null, decimals: 9, raw: BigInt(lamports), amount: lamports / 1e9 }];
  lists.forEach((res, k) => {
    for (const { account } of res.value) {
      const info = (account.data as { parsed?: { info?: { mint: string; tokenAmount: { amount: string; decimals: number } } } }).parsed?.info;
      if (!info) continue;
      const raw = BigInt(info.tokenAmount.amount);
      const prev = out.find((h) => h.id === info.mint);
      if (prev) {
        prev.raw += raw;
        prev.amount = Number(prev.raw) / 10 ** prev.decimals;
        continue;
      }
      out.push({ id: info.mint, mint: new PublicKey(info.mint), program: k ? TOKEN_2022_PROGRAM : TOKEN_PROGRAM, decimals: info.tokenAmount.decimals, raw, amount: Number(raw) / 10 ** info.tokenAmount.decimals });
    }
  });
  return out;
}

const twin = (id: string) => (id === 'SOL' ? SOL_MINT : MAINNET_TWIN[id]);
const metaCache = new Map<string, TokenMeta>();

async function getJson<T>(url: string): Promise<T> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return (await r.json()) as T;
  } finally {
    clearTimeout(t);
  }
}

/** Metadata + price for each holding id. Never throws: on failure tokens keep their last known (or neutral) look. */
export async function loadMeta(ids: string[]): Promise<Record<string, TokenMeta>> {
  const out: Record<string, TokenMeta> = {};
  const mains = [...new Set(ids.map(twin).filter(Boolean))] as string[];
  const missing = mains.filter((m) => !metaCache.has(m));
  if (missing.length) {
    try {
      type J = { id: string; name: string; symbol: string; icon?: string; isVerified?: boolean };
      const res = await getJson<J[]>(`${JUP}/tokens/v2/search?query=${missing.join(',')}`);
      for (const t of res) metaCache.set(t.id, { symbol: t.symbol === 'WSOL' ? 'SOL' : t.symbol, name: t.id === SOL_MINT ? 'Solana' : t.name, icon: t.icon, verified: !!t.isVerified });
    } catch {
      /* offline / rate limited: fall back below */
    }
  }
  let prices: Record<string, { usdPrice: number; priceChange24h?: number }> = {};
  if (mains.length) {
    try {
      prices = await getJson(`${JUP}/price/v3?ids=${mains.join(',')}`);
    } catch {
      /* keep no price */
    }
  }
  for (const id of ids) {
    const m = twin(id);
    const base = (m && metaCache.get(m)) || (id === 'SOL' ? { symbol: 'SOL', name: 'Solana', verified: true } : { symbol: id.slice(0, 4).toUpperCase(), name: 'Unknown token', verified: false });
    const p = m ? prices[m] : undefined;
    out[id] = { ...base, price: p?.usdPrice, change24h: p?.priceChange24h };
  }
  return out;
}

/** Converts a typed decimal string to base units without floating-point loss. */
export function toRaw(amount: string, decimals: number): bigint {
  const [w, f = ''] = amount.trim().split('.');
  if (!/^\d*$/.test(w) || !/^\d*$/.test(f)) throw new Error('bad amount');
  return BigInt((w || '0') + f.padEnd(decimals, '0').slice(0, decimals));
}
