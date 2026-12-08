import { SPONSOR_URL } from './config';

/**
 * Market data from CoinGecko, through our server (`server/src/market.ts`), so no API key is in the app. Mainnet mints
 * only: devnet tokens are mapped to their mainnet twin by the caller (`tokens.ts` mainnetMint). Never throws for
 * "no data": callers get null and show the app without market data.
 */
export const MARKET_SOURCE = 'CoinGecko';
export const marketEnabled = !!SPONSOR_URL;

export type Price = { usd: number | null; change24h: number | null; marketCap: number | null; volume24h: number | null };
export type TokenInfo = {
  mint: string;
  name: string | null;
  symbol: string | null;
  image: string | null;
  description: string | null;
  websites: string[];
  gtScore: number | null;
  holders: { count: number | null; top10Pct: number | null };
  mintAuthority: string | null;
  freezeAuthority: string | null;
  liquidityUsd: number | null;
  pools: number;
  topPool: { address: string | null; name: string | null; dex: string | null; priceUsd: number | null; liquidityUsd: number | null; volume24h: number | null; change24h: number | null } | null;
};
export type ChartRange = '1d' | '7d' | '30d';

async function get<T>(path: string): Promise<T | null> {
  if (!SPONSOR_URL) return null;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 12_000);
  try {
    const r = await fetch(`${SPONSOR_URL.replace(/\/$/, '')}${path}`, { signal: ctl.signal });
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

export async function marketPrices(mints: string[]): Promise<Record<string, Price>> {
  const list = [...new Set(mints)].slice(0, 30);
  if (!list.length) return {};
  const j = await get<{ prices: Record<string, Price> }>(`/v1/market/prices?mints=${list.join(',')}`);
  return j?.prices ?? {};
}

const infoCache = new Map<string, { at: number; v: TokenInfo | null }>();
export async function marketToken(mint: string): Promise<TokenInfo | null> {
  const hit = infoCache.get(mint);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.v;
  const v = await get<TokenInfo>(`/v1/market/token?mint=${mint}`);
  infoCache.set(mint, { at: Date.now(), v });
  return v;
}

export async function marketChart(mint: string, range: ChartRange): Promise<[number, number][]> {
  const j = await get<{ points: [number, number][] }>(`/v1/market/chart?mint=${mint}&range=${range}`);
  return j?.points ?? [];
}

export type Warning = { level: 'info' | 'warn'; text: string };
/**
 * Plain-language warnings for the review screen before a card tap, from CoinGecko data. Conservative: only facts
 * CoinGecko reports, no score of our own.
 */
export function tokenWarnings(t: TokenInfo | null, opts: { known?: boolean } = {}): Warning[] {
  if (!t) return opts.known ? [] : [{ level: 'warn', text: 'CoinGecko has no market data for this token. It may be new or unknown. Check the token address.' }];
  const out: Warning[] = [];
  if (t.liquidityUsd !== null && t.liquidityUsd < 50_000) out.push({ level: 'warn', text: `Low liquidity: about $${Math.round(t.liquidityUsd).toLocaleString('en-US')} across ${t.pools} pool${t.pools === 1 ? '' : 's'}. Prices can move a lot.` });
  if (t.holders.top10Pct !== null && t.holders.top10Pct >= 50) out.push({ level: 'warn', text: `Top 10 holders own ${Math.round(t.holders.top10Pct)}% of the supply.` });
  if (t.mintAuthority && t.mintAuthority !== 'no') out.push({ level: 'info', text: 'The issuer can still create more of this token.' });
  if (t.freezeAuthority && t.freezeAuthority !== 'no') out.push({ level: 'info', text: 'The issuer can freeze this token in any wallet.' });
  if (t.gtScore !== null && t.gtScore < 30) out.push({ level: 'warn', text: `Low trust score on CoinGecko (${Math.round(t.gtScore)}/100).` });
  return out;
}
