// tap devnet sponsor. Funds new testers so they never touch a faucet:
//   POST /v1/fund/phone  { address }  -> PHONE_GRANT_SOL to a new phone key (fees + account deposits);
//                                        later calls refill it when low (rate-limited)
//   POST /v1/fund/wallet { owner }    -> WALLET_GRANT_SOL once to the wallet that phone key owns (found on chain)
//   GET  /health                      -> sponsor address + balance, today's spend, totals
// DEVNET ONLY. No accounts, no card data: the ledger holds addresses, amounts, client IPs and times.
import { chart, marketEnabled, marketLimit, MarketError, prices, token } from './market.ts';
import http from 'node:http';
import { LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js';
import { config } from './config.ts';
import { assertDevnet, balance, transfer, walletOf } from './chain.ts';
import { openDb, type Kind } from './db.ts';

const db = openDb(config.dbPath);
const FEE_MARGIN = 10_000; // lamports kept for the sponsor's own transfer fee
const sol = (l: number) => +(l / LAMPORTS_PER_SOL).toFixed(4);
const dayStart = () => {
  const d = new Date();
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
};

class HttpError extends Error {
  status: number;
  code: string;
  extra?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

function parseKey(v: unknown, field: string) {
  if (typeof v !== 'string' || v.length < 32 || v.length > 44) throw new HttpError(400, 'bad_request', `${field} must be a base58 address`);
  try {
    return new PublicKey(v);
  } catch {
    throw new HttpError(400, 'bad_request', `${field} must be a base58 address`);
  }
}

/** Checks that apply to every grant; synchronous so nothing can slip in between the check and the reservation. */
function guardSpend(lamports: number, sponsorBalance: number) {
  const today = db.lamportsSince(dayStart());
  if (today + lamports > config.dailyCap) throw new HttpError(429, 'daily_cap', 'The test-SOL budget for today is used up. Try again tomorrow, or use faucet.solana.com.');
  if (sponsorBalance < lamports + FEE_MARGIN) throw new HttpError(503, 'sponsor_empty', 'The sponsor is out of test SOL. Use faucet.solana.com for now.');
}

async function send(kind: Kind, owner: PublicKey, to: PublicKey, lamports: number, ip: string) {
  const id = db.reserve({ kind, owner: owner.toBase58(), address: to.toBase58(), lamports, ip, at: Date.now() });
  try {
    const signature = await transfer(to, lamports);
    db.confirm(id, signature);
    console.log(`grant ${kind} ${sol(lamports)} SOL -> ${to.toBase58()} ${signature}`);
    balance(config.sponsor.publicKey)
      .then((b) => b < config.lowBalance && console.warn(`LOW BALANCE: sponsor ${config.sponsor.publicKey.toBase58()} has ${sol(b)} SOL`))
      .catch(() => {});
    return { signature, lamports, sol: sol(lamports), address: to.toBase58() };
  } catch (e) {
    db.release(id);
    console.error(`grant ${kind} failed`, (e as Error).message);
    throw new HttpError(502, 'transfer_failed', 'Sending test SOL failed. Try again in a moment.');
  }
}

async function fundPhone(body: Record<string, unknown>, ip: string) {
  const phone = parseKey(body.address, 'address');
  if (!PublicKey.isOnCurve(phone.toBytes())) throw new HttpError(400, 'bad_request', 'address must be a wallet key, not a program address');
  const [bal, sponsorBal] = await Promise.all([balance(phone), balance(config.sponsor.publicKey)]);

  // --- synchronous from here to the reservation ---
  const first = db.byOwner(phone.toBase58(), 'phone');
  if (!first.length) {
    if (db.phoneGrantsFromIp(ip, Date.now() - 86_400_000) >= config.perIpPerDay)
      throw new HttpError(429, 'ip_limit', 'Too many new wallets from this network today. Try again tomorrow.');
    const lamports = Math.max(0, config.phoneGrant - bal);
    if (lamports === 0) {
      // Already funded elsewhere: record it (so the wallet grant works) without sending anything.
      const id = db.reserve({ kind: 'phone', owner: phone.toBase58(), address: phone.toBase58(), lamports: 0, ip, at: Date.now() });
      db.confirm(id, 'none');
      return { signature: null, lamports: 0, sol: 0, address: phone.toBase58() };
    }
    guardSpend(lamports, sponsorBal);
    return send('phone', phone, phone, lamports, ip);
  }

  // Refill: only when low, once per REFILL_EVERY_HOURS, at most REFILL_MAX times.
  if (bal >= config.refillBelow) throw new HttpError(409, 'not_low', 'This key still has enough test SOL for fees.', { balance: sol(bal) });
  const refills = db.byOwner(phone.toBase58(), 'refill');
  if (refills.length >= config.refillMax) throw new HttpError(429, 'refill_limit', 'This wallet has had all its refills. Use faucet.solana.com.');
  const last = Math.max(first[0].at, refills[0]?.at ?? 0);
  const wait = last + config.refillEveryMs - Date.now();
  if (wait > 0) throw new HttpError(429, 'refill_wait', 'Refills are once a day. Try again later.', { retryAfterSec: Math.ceil(wait / 1000) });
  const lamports = config.phoneGrant - bal;
  guardSpend(lamports, sponsorBal);
  return send('refill', phone, phone, lamports, ip);
}

async function fundWallet(body: Record<string, unknown>, ip: string) {
  const owner = parseKey(body.owner, 'owner');
  if (!db.byOwner(owner.toBase58(), 'phone').length) throw new HttpError(403, 'not_sponsored', 'Fund the phone key through this service first.');
  const [w, sponsorBal] = await Promise.all([walletOf(owner), balance(config.sponsor.publicKey)]);
  if (!w) throw new HttpError(404, 'no_wallet', 'No wallet for this phone key on chain yet. Try again in a few seconds.');

  // --- synchronous from here to the reservation ---
  if (db.byOwner(owner.toBase58(), 'wallet').length || db.byAddress(w.vault.toBase58(), 'wallet'))
    throw new HttpError(409, 'already_funded', 'This wallet already got its test SOL.');
  guardSpend(config.walletGrant, sponsorBal);
  return send('wallet', owner, w.vault, config.walletGrant, ip);
}

async function health() {
  const b = await balance(config.sponsor.publicKey);
  return {
    ok: true,
    cluster: 'devnet',
    sponsor: config.sponsor.publicKey.toBase58(),
    balance: sol(b),
    low: b < config.lowBalance,
    grants: { phone: sol(config.phoneGrant), wallet: sol(config.walletGrant) },
    today: sol(db.lamportsSince(dayStart())),
    dailyCap: sol(config.dailyCap),
    market: marketEnabled,
    totals: Object.fromEntries(db.totals().map((t) => [t.kind, { count: t.n, sol: sol(t.s) }])),
  };
}

// ---------------- HTTP ----------------

function clientIp(req: http.IncomingMessage) {
  if (config.ipHeader) {
    const v = req.headers[config.ipHeader];
    const ip = (Array.isArray(v) ? v[v.length - 1] : v)?.split(',').pop()?.trim();
    if (ip) return ip;
  }
  if (config.trustProxy) {
    const v = req.headers['x-forwarded-for'];
    const ip = (Array.isArray(v) ? v.join(',') : v)?.split(',').pop()?.trim();
    if (ip) return ip;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c: string) => {
      raw += c;
      if (raw.length > 2048) {
        reject(new HttpError(413, 'too_large', 'Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        const v = raw ? JSON.parse(raw) : {};
        resolve(v && typeof v === 'object' ? v : {});
      } catch {
        reject(new HttpError(400, 'bad_json', 'Body must be JSON'));
      }
    });
    req.on('error', reject);
  });
}

const routes: Record<string, (req: http.IncomingMessage) => Promise<unknown>> = {
  'GET /health': () => health(),
  // The IP the limits use for this caller (to check the proxy setup after a deploy).
  'GET /v1/ip': async (req) => ({ ip: clientIp(req) }),
  'POST /v1/fund/phone': async (req) => fundPhone(await readJson(req), clientIp(req)),
  'POST /v1/fund/wallet': async (req) => fundWallet(await readJson(req), clientIp(req)),
  'GET /v1/market/prices': async (req) => market(req, prices),
  'GET /v1/market/token': async (req) => market(req, token),
  'GET /v1/market/chart': async (req) => market(req, chart),
};

/** CoinGecko proxy routes (src/market.ts): per-IP limit, query string only. */
function market(req: http.IncomingMessage, fn: (q: URLSearchParams) => Promise<unknown>) {
  marketLimit(clientIp(req));
  return fn(new URL(req.url ?? '/', 'http://x').searchParams);
}

const server = http.createServer(async (req, res) => {
  const reply = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' });
    res.end(JSON.stringify(body));
  };
  if (req.method === 'OPTIONS') return reply(204, {});
  const route = routes[`${req.method} ${(req.url ?? '/').split('?')[0]}`];
  if (!route) return reply(404, { error: 'not_found', message: 'Not found' });
  try {
    reply(200, await route(req));
  } catch (e) {
    if (e instanceof HttpError) return reply(e.status, { error: e.code, message: e.message, ...e.extra });
    if (e instanceof MarketError) return reply(e.status, { error: e.code, message: e.message });
    console.error(e);
    reply(500, { error: 'internal', message: 'Something went wrong' });
  }
});

await assertDevnet();
const b = await balance(config.sponsor.publicKey);
server.listen(config.port, () => {
  console.log(`tap sponsor on :${config.port} — devnet, sponsor ${config.sponsor.publicKey.toBase58()} (${sol(b)} SOL)`);
  console.log(`grants: phone ${sol(config.phoneGrant)} SOL, wallet ${sol(config.walletGrant)} SOL; daily cap ${sol(config.dailyCap)} SOL`);
  if (b < config.lowBalance) console.warn('LOW BALANCE: fund the sponsor address above with devnet SOL');
});
const stop = () => server.close(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
