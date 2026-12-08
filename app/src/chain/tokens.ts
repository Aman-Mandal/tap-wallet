import { PublicKey } from '@solana/web3.js';
import { conn, retry } from './rpc';
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from './config';
import { MARKET_SOURCE, marketPrices } from './market';

// Balances come from devnet. USD prices come from CoinGecko (through our server, market.ts); names and logos from
// Jupiter's free token list, which is also the price fallback when market data is off. Both only know mainnet, so
// devnet mints are mapped to their mainnet twin. Unknown devnet tokens get no price and a neutral icon.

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

export type TokenMeta = { symbol: string; name: string; icon?: string; price?: number; change24h?: number; verified: boolean; priceSource?: string };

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
/** The mainnet mint whose market data stands in for a devnet holding ('SOL' → wrapped SOL), or undefined. */
export const mainnetMint = twin;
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
  // CoinGecko first; Jupiter only for mints CoinGecko didn't price (or when market data is off).
  const cg = mains.length ? await marketPrices(mains) : {};
  const prices: Record<string, { usd: number; change24h?: number; source: string }> = {};
  for (const m of mains) if (cg[m]?.usd != null) prices[m] = { usd: cg[m].usd!, change24h: cg[m].change24h ?? undefined, source: MARKET_SOURCE };
  const rest = mains.filter((m) => !prices[m]);
  if (rest.length) {
    try {
      const j = await getJson<Record<string, { usdPrice: number; priceChange24h?: number }>>(`${JUP}/price/v3?ids=${rest.join(',')}`);
      for (const m of rest) if (j[m]) prices[m] = { usd: j[m].usdPrice, change24h: j[m].priceChange24h, source: 'Jupiter' };
    } catch {
      /* keep no price */
    }
  }
  for (const id of ids) {
    const m = twin(id);
    const base = (m && metaCache.get(m)) || (id === 'SOL' ? { symbol: 'SOL', name: 'Solana', verified: true } : { symbol: id.slice(0, 4).toUpperCase(), name: 'Unknown token', verified: false });
    const p = m ? prices[m] : undefined;
    out[id] = { ...base, price: p?.usd, change24h: p?.change24h, priceSource: p?.source };
  }
  return out;
}

/** Converts a typed decimal string to base units without floating-point loss. */
export function toRaw(amount: string, decimals: number): bigint {
  const [w, f = ''] = amount.trim().split('.');
  if (!/^\d*$/.test(w) || !/^\d*$/.test(f)) throw new Error('bad amount');
  return BigInt((w || '0') + f.padEnd(decimals, '0').slice(0, decimals));
}
