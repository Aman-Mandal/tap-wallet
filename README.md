# tap

**Your bank card is your hardware wallet, on Solana Mobile.**

tap is an Android wallet where every payment needs two things you already own: your phone's key (Seed Vault on Seeker,
or your wallet app) and a tap of your everyday contactless bank card. The card's chip signs a challenge made from the
exact transaction; a Solana program verifies that RSA signature on-chain and only then co-signs. No extra device, no
seed phrase on screen, and a stolen phone alone can't move anything.

> Devnet only. Not audited. Do not use with real funds.

## How it works

```
 phone key (MWA: Seed Vault / wallet app)  ─┐
                                            ├─ Squads v4 2-of-2 multisig ── your funds
 card-vault cosigner PDA ───────────────────┘
        ▲ votes only after: bank card chip signs sha256(transaction) → RSA verified on-chain (program/)
```

1. **Send / swap**: you review on the phone, then hold your card to the back of the phone. The app reads the card over
   NFC (EMV), the chip signs a challenge derived from the Squads transaction, and card-vault verifies it on-chain
   (~173k CU) and approves. One-time: the card's transaction counter must increase.
2. **Check before you tap**: the card has no screen, so the review screen is the last thing you read. It shows CoinGecko
   market data for every token involved and compares a swap's rate with the market price.
3. **Lost something**: freeze with any one factor; a lost card is removed instantly with phone + another card or phone +
   recovery phrase; a lost phone is replaced with card + recovery phrase after 24 h.

Spec: `docs/vault-spec.md` · security model and limits: `docs/security.md`.

## How Solana Mobile is used

- **Mobile Wallet Adapter is the phone's key.** At onboarding you choose who holds factor 1: *Seed Vault or my wallet
  app* (default) or *let tap keep it*. With MWA, the connected account becomes the Squads member, the card-vault owner
  and the fee payer; every transaction is signed by your wallet over MWA (`app/src/chain/keys.ts`, `WalletSigner`). On a
  Seeker that is **Seed Vault, so both factors are hardware: Seeker's secure element + your card's chip.**
- The app signs its own extra keys first, then asks the wallet, and refuses to send if the wallet returns a changed
  message (`app/src/chain/rpc.ts` `mergeExternalSignature`; tested in `app/scripts/wallet-signer-e2e.ts`).
- Native Android (Expo / React Native), scaffolded from the Solana Mobile `expo-web3js-minimal` template; NFC via
  `react-native-nfc-manager` (IsoDep APDUs). Android only: iOS doesn't let apps talk to payment cards.

## How CoinGecko API is used

All calls go through our server (`server/src/market.ts`), so the API key is never in the APK. Endpoints (Solana onchain):

| In the app | CoinGecko endpoint |
|---|---|
| Prices, 24 h change, portfolio value (Home, Send, Swap) | `/onchain/simple/networks/solana/token_price/{mints}` |
| Token screen: market cap, volume, liquidity, holders, top-10 share, trust score | `/onchain/networks/solana/tokens/{mint}/info` + `/tokens/{mint}/pools` |
| Token screen chart (1D / 7D / 30D) | `/onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}` |
| **Check before you tap** (Send and Swap review): low liquidity, holder concentration, mint / freeze authority, low trust score; swap rate vs market price | the token info + prices above |

Devnet balances are priced with their mainnet twin (devnet USDC → USDC, SOL → wrapped SOL). Every screen with market
data says "Data by CoinGecko API". Jupiter's free token list supplies names and logos, and prices only if CoinGecko has
none.

## Repository

```
app/      Android app (Expo SDK 58, React Native 0.88, web3.js, Squads SDK, MWA, NFC)
program/  card-vault Solana program + emv-verify (no_std RSA / SHA-1 verifier) + end-to-end tests
server/   devnet funding for new testers + CoinGecko proxy (Node 22, no framework)
docs/     vault spec, edge cases, security model
```

Deployed on devnet: card-vault `HkXd4voUantxwKLCbTeexxrDbLQbB8d8qESZovAXMmSq`, Squads v4
`SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf`.

## Run it

**Install the APK** (`tap-judge.apk` in the GitHub release). Devnet only; new wallets are funded with
devnet SOL automatically.

- **Android phone with NFC + a contactless Visa or Mastercard**: create a wallet, hold the card to the back of the phone.
- **No card / no NFC / emulator**: pick the **devnet test card** when asked for a card. It is a software key that signs
  like a card chip, labelled "Test card" everywhere; the program verifies it exactly like a real one.
- **Phone key**: "Seed Vault or my wallet app" (Seed Vault on Seeker, Phantom / Solflare, or
  [Fake Wallet](https://github.com/solana-mobile/mobile-wallet-adapter/releases) on an emulator), or "Let tap keep it".

A short path through the app: create wallet → Home → Send 0.01 SOL (review shows CoinGecko value and checks) → tap →
Sent; then Swap SOL → USDC (review compares our pool's rate with the CoinGecko market price); open a token for its
chart and market facts.

**Expo Go** (iPhone or Android, no build): `cd app && pnpm install && pnpm exec expo start --go`, with
`EXPO_PUBLIC_TEST_CARDS=1` in `app/.env.local`. Use "Let tap keep it" and the test card: Expo Go has neither NFC nor
Mobile Wallet Adapter.

**Build from source**

```
# server (devnet funding + market data)
cd server && npm ci && npm run keygen        # creates .env with a fresh devnet key; fund it with devnet SOL
echo 'COINGECKO_API_KEY=…' >> .env           # COINGECKO_PLAN=pro (Analyst) or demo
npm start                                    # :8787, GET /health

# app (Node ≥ 22, pnpm)
cd app && pnpm install
cp .env.example .env.local                   # EXPO_PUBLIC_SPONSOR_URL=http://10.0.2.2:8787 on an emulator
npx expo run:android                         # dev build; Expo Go can't do NFC or MWA

# program
cd program && cargo test -p emv-verify && cargo +nightly test -p card-vault && cargo build-sbf
```

Tests: `program/client/e2e.mjs` (179 checks against the real Squads program on a local validator),
`app/scripts/chain-e2e.ts` (40 checks of the app's chain code on devnet), `app/scripts/wallet-signer-e2e.ts` (MWA
signing path on devnet).

## Before and during the hackathon

tap started before the Long Tail hackathon. Built **before 1 Dec 2026**: the card-vault program (card signature
verification, Squads cosigner, time-locked recovery rules, single-use "lock then randomness" taps), EMV card reading, the
devnet funding service, and the first version of the app (create, cards, send, receive, freeze).

Built **during the hackathon (from 1 Dec)**:
- Swap (Raydium CPMM, approved by one card tap)
- Mastercard support (card-vault v5.2: INTERNAL AUTHENTICATE over the one-time code)
- Lost-phone recovery in the app (card + recovery phrase on a new phone)
- **Mobile Wallet Adapter phone key** (Seed Vault / wallet app as factor 1, tamper-checked signing)
- **CoinGecko**: server proxy, prices, token chart + market facts, "Check before you tap" on Send and Swap
- This repository's app scaffold from the Solana Mobile template, and the judge build

## Limits (stated plainly)

The card proves the card was **present**, not that you **meant** this transaction: it has no screen and the phone is
the card reader, so malware on the phone at tap time could ask it to sign something else. Freeze, time-locks and the
review screen are the defence. See `docs/security.md`.
