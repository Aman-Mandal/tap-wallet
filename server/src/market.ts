// CoinGecko proxy for the app: the API key stays on this server (never in the APK). Three typed, cached endpoints
// that return only what the app shows, all Solana onchain data (CoinGecko onchain / GeckoTerminal), mainnet mints.
//   GET /v1/market/prices?mints=a,b,…      USD price, 24 h change, market cap, 24 h volume (max 30 mints)
//   GET /v1/market/token?mint=…            name, image, GT score, holders + top-10 share, top pool, liquidity, links
//   GET /v1/market/chart?mint=…&range=1d|7d|30d   close prices from the token's top pool (OHLCV)
// Every reply carries `source: "CoinGecko"` so the app can attribute it.

export class MarketError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const PLAN = (process.env.COINGECKO_PLAN || 'pro').toLowerCase();
const KEY = process.env.COINGECKO_API_KEY || '';
const BASE = PLAN === 'demo' ? 'https://api.coingecko.com/api/v3' : 'https://pro-api.coingecko.com/api/v3';
const HEADER = PLAN === 'demo' ? 'x-cg-demo-api-key' : 'x-cg-pro-api-key';
const NET = 'solana';
export const marketEnabled = !!KEY;

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
function mintParam(v: string | null) {
  if (!v || !MINT.test(v)) throw new MarketError(400, 'bad_mint', 'mint must be a Solana address');
  return v;
}

// ---------- cache + upstream ----------
const cache = new Map<string, { at: number; ttl: number; value: unknown }>();
const inflight = new Map<string, Promise<unknown>>();
async function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.value as T;
  const running = inflight.get(key);
  if (running) return running as Promise<T>;
  const p = load()
    .then((value) => {
      cache.set(key, { at: Date.now(), ttl: ttlMs, value });
      if (cache.size > 2000) cache.delete(cache.keys().next().value!);
      return value;
    })
    .catch((e) => {
      // Serve the last good answer if upstream fails (rate limit, outage).
      if (hit) return hit.value as T;
      throw e;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function cg(path: string): Promise<any> {
  if (!KEY) throw new MarketError(503, 'market_off', 'Market data is not configured');
  const r = await fetch(BASE + path, { headers: { [HEADER]: KEY, accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
  if (r.status === 404) return null;
  if (r.status === 429) throw new MarketError(503, 'busy', 'Market data is busy, try again shortly');
  if (!r.ok) throw new MarketError(502, 'upstream', `Market data unavailable (${r.status})`);
  return r.json();
}
const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

// ---------- per-IP limit (in memory; generous: the app caches too) ----------
const hits = new Map<string, number[]>();
export function marketLimit(ip: string) {
  const now = Date.now();
  const list = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (list.length >= 120) throw new MarketError(429, 'rate_limited', 'Too many requests, slow down');
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 10_000) hits.clear();
}

// ---------- endpoints ----------
export async function prices(q: URLSearchParams) {
  const mints = [...new Set((q.get('mints') ?? '').split(',').filter(Boolean))];
  if (!mints.length || mints.length > 30) throw new MarketError(400, 'bad_mints', 'mints: 1 to 30 addresses, comma separated');
  mints.forEach((m) => mintParam(m));
  const out: Record<string, { usd: number | null; change24h: number | null; marketCap: number | null; volume24h: number | null }> = {};
  const missing: string[] = [];
  for (const m of mints) {
    const hit = cache.get('p:' + m);
    if (hit && Date.now() - hit.at < hit.ttl) out[m] = hit.value as (typeof out)[string];
    else missing.push(m);
  }
  if (missing.length) {
    const j = await cached('pb:' + missing.sort().join(','), 30_000, () =>
      cg(`/onchain/simple/networks/${NET}/token_price/${missing.join(',')}?include_24hr_price_change=true&include_market_cap=true&include_24hr_vol=true`),
    );
    const a = j?.data?.attributes ?? {};
    for (const m of missing) {
      const v = {
        usd: num(a.token_prices?.[m]),
        change24h: num(a.h24_price_change_percentage?.[m]),
        marketCap: num(a.market_cap_usd?.[m]),
        volume24h: num(a.h24_volume_usd?.[m]),
      };
      cache.set('p:' + m, { at: Date.now(), ttl: 30_000, value: v });
      out[m] = v;
    }
  }
  return { source: 'CoinGecko', prices: out };
}

export async function token(q: URLSearchParams) {
  const mint = mintParam(q.get('mint'));
  return cached('t:' + mint, 10 * 60_000, async () => {
    const [info, pools] = await Promise.all([cg(`/onchain/networks/${NET}/tokens/${mint}/info`), cg(`/onchain/networks/${NET}/tokens/${mint}/pools?page=1`)]);
    if (!info?.data) throw new MarketError(404, 'unknown_token', 'CoinGecko has no data for this token');
    const a = info.data.attributes ?? {};
    const dist = a.holders?.distribution_percentage ?? {};
    const list: any[] = Array.isArray(pools?.data) ? pools.data : [];
    const top = list[0];
    const pa = top?.attributes ?? {};
    // The pool lists our token as base or quote; take that side's price (e.g. SOL is the quote of MONERO / SOL).
    const isQuote = top?.relationships?.quote_token?.data?.id === `${NET}_${mint}`;
    const liquidity = list.reduce((s, p) => s + (num(p?.attributes?.reserve_in_usd) ?? 0), 0);
    return {
      source: 'CoinGecko',
      mint,
      name: a.name ?? null,
      symbol: a.symbol ?? null,
      image: a.image_url && a.image_url !== 'missing.png' ? a.image_url : null,
      description: typeof a.description === 'string' ? a.description.slice(0, 600) : null,
      websites: Array.isArray(a.websites) ? a.websites.slice(0, 3) : [],
      gtScore: num(a.gt_score),
      holders: { count: num(a.holders?.count), top10Pct: num(dist.top_10) },
      mintAuthority: a.mint_authority ?? null,
      freezeAuthority: a.freeze_authority ?? null,
      liquidityUsd: list.length ? liquidity : null,
      pools: list.length,
      topPool: top
        ? {
            address: pa.address ?? top.id?.replace(/^solana_/, '') ?? null,
            name: pa.name ?? null,
            dex: top.relationships?.dex?.data?.id ?? null,
            priceUsd: num(isQuote ? pa.quote_token_price_usd : pa.base_token_price_usd),
            liquidityUsd: num(pa.reserve_in_usd),
            volume24h: num(pa.volume_usd?.h24),
            // Pool price change is for the base token; only meaningful when ours is the base.
            change24h: isQuote ? null : num(pa.price_change_percentage?.h24),
          }
        : null,
    };
  });
}

const RANGES: Record<string, { tf: string; agg: number; limit: number; ttl: number }> = {
  '1d': { tf: 'minute', agg: 15, limit: 96, ttl: 2 * 60_000 },
  '7d': { tf: 'hour', agg: 4, limit: 42, ttl: 10 * 60_000 },
  '30d': { tf: 'day', agg: 1, limit: 30, ttl: 30 * 60_000 },
};
export async function chart(q: URLSearchParams) {
  const mint = mintParam(q.get('mint'));
  const range = q.get('range') ?? '1d';
  const r = RANGES[range];
  if (!r) throw new MarketError(400, 'bad_range', 'range: 1d, 7d or 30d');
  const t = await token(q);
  const pool = t.topPool?.address;
  if (!pool) return { source: 'CoinGecko', mint, range, points: [] as [number, number][] };
  return cached(`c:${mint}:${range}`, r.ttl, async () => {
    const j = await cg(`/onchain/networks/${NET}/pools/${pool}/ohlcv/${r.tf}?aggregate=${r.agg}&limit=${r.limit}&currency=usd&token=${mint}`);
    const list: unknown[][] = j?.data?.attributes?.ohlcv_list ?? [];
    const points = list
      .map((c) => [Number(c[0]) * 1000, Number(c[4])] as [number, number])
      .filter(([ts, close]) => Number.isFinite(ts) && Number.isFinite(close))
      .sort((x, y) => x[0] - y[0]);
    return { source: 'CoinGecko', mint, range, pool, points };
  });
}
