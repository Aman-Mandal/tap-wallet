# sponsor: devnet test-SOL for new testers

**DEVNET ONLY.** A small HTTP service that holds a sponsor key with devnet SOL and funds every new wallet made in the app,
so testers never touch a faucet:

| Endpoint | Gives | Rules |
|---|---|---|
| `POST /v1/fund/phone` `{ "address": "<phone key>" }` | 0.1 SOL to a new phone key (network fees + account deposits) | first grant once per key; later calls = refill only when below 0.02 SOL, once per 24 h, max 5; new keys max 10 per IP per day |
| `POST /v1/fund/wallet` `{ "owner": "<phone key>" }` | 0.2 SOL once to the wallet that phone key owns | phone must have been funded here first; wallet is looked up on chain (card-vault Config → Squads multisig → vault address) |
| `GET /health` | sponsor address, balance, `low` flag, today's spend, totals | — |
| `GET /v1/ip` | the client IP the per-IP limit uses for you | — (checks the proxy setup) |

All grants together are capped per UTC day (`DAILY_CAP_SOL`, default 5). Errors are JSON `{ error, message }` with a
human message the app shows as is (`409 not_low`, `409 already_funded`, `429 ip_limit|refill_wait|refill_limit|daily_cap`,
`403 not_sponsored`, `404 no_wallet`, `503 sponsor_empty`). It refuses to start unless the RPC's genesis hash is devnet's.

Stored (SQLite, `data/sponsor.db`): one row per grant: funded address, its phone key, amount, client IP, time,
signature. No card data, no user data.

## Run locally (Docker)

```bash
cd sponsor
npm install            # only needed for keygen / typecheck on the host (Node >= 22.18)
npm run keygen         # creates .env with a NEW sponsor key (git-ignored) and prints its address
# fund that address with devnet SOL (faucet.solana.com, or: solana transfer -u devnet <addr> 5)
docker compose up --build -d
curl localhost:8787/health
```

Without Docker: `npm start` (reads `.env`). Settings: `.env.example`.

The sponsor key is a dedicated devnet key. Never reuse the card-vault upgrade authority here,
and never use this key on mainnet.

## Market data (CoinGecko proxy)

The app gets prices, token details and charts from CoinGecko through this service, so the API key never ships in the
APK. Set `COINGECKO_API_KEY` (and `COINGECKO_PLAN=pro` for Analyst keys, `demo` for a free Demo key).

| Route | CoinGecko endpoint(s) | Cache |
|---|---|---|
| `GET /v1/market/prices?mints=a,b` (≤ 30) | `/onchain/simple/networks/solana/token_price/…` (price, 24 h change, market cap, volume) | 30 s |
| `GET /v1/market/token?mint=…` | `/onchain/networks/solana/tokens/{mint}/info` + `/tokens/{mint}/pools` (GT score, holders, top-10 share, liquidity, top pool) | 10 min |
| `GET /v1/market/chart?mint=…&range=1d\|7d\|30d` | `/onchain/networks/solana/pools/{top pool}/ohlcv/…` | 2–30 min |

Mints are validated, replies contain only the fields the app shows plus `source: "CoinGecko"`, the last good answer is
served if CoinGecko is down, and each IP gets 120 requests a minute. `GET /health` shows `market: true` once a key is set.

## App

The app reads the service URL from `EXPO_PUBLIC_SPONSOR_URL`. Local: `http://localhost:8787` (emulator: `http://10.0.2.2:8787`;
a phone on the same Wi-Fi: `http://<LAN IP>:8787`, debug builds only, a release APK needs HTTPS).
Unset = the app uses the public devnet faucet. If the service is unreachable or empty the app falls back to the faucet.

## Deploy (Railway)

This repo, branch `main`, **Root Directory `server`** (Railway builds this Dockerfile).
1. Variables: `SPONSOR_SECRET_KEY` (the byte array from your local `.env`), `RPC_URL` (Helius devnet), `PORT=8787`,
   `IP_HEADER=x-real-ip`. Other settings default as in `.env.example`.
2. Volume mounted at `/app/data` (the grant ledger; without it limits reset on every deploy) **and** the variable
   `RAILWAY_RUN_UID=0`: Railway mounts volumes owned by root, and the image runs as `node`, so without it SQLite fails
   with `unable to open database file` and the service crash-loops.
3. Settings → Networking → Generate Domain → `https://….up.railway.app`; `GET /health` must show the sponsor address.
4. Spoof check (the per-IP limit must not trust client headers):
   `curl -H 'X-Real-IP: 1.2.3.4' -H 'X-Forwarded-For: 1.2.3.4' https://<host>/v1/ip` must print your real IP, not 1.2.3.4.
   If it prints 1.2.3.4, unset `IP_HEADER` and use `TRUST_PROXY=1` instead, then check again.
5. Point the app at it: EAS env `EXPO_PUBLIC_SPONSOR_URL=https://<host>` (environment `preview`), then rebuild the APK.
