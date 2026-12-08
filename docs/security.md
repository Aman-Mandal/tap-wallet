# Security model

Devnet only. Not audited. Do not use with real funds.

## What protects the money

Funds sit in a **Squads v4 2-of-2 multisig**: the phone key + the card-vault cosigner PDA. card-vault votes only after an
RSA signature from the bank card's chip, over a challenge hashed from the exact transaction, is verified on-chain. The
signature is single use (the card's transaction counter must increase, or a one-time "lock, then randomness" code for
cards that sign only 4 bytes). So neither the phone alone nor the card alone moves funds. Spec: `vault-spec.md`.

## The fundamental limit

The card proves **presence** (the card was near the phone), not **intent** (the user approved this transaction): it has
no screen and signs whatever challenge the phone sends. The phone is also the card reader, so malware on the phone at
tap time can ask the card to sign its own transaction.

| Threat | Card factor stops it? |
|---|---|
| Phone key stolen remotely (no card) | yes |
| Phone lost or stolen, thief has no card | yes |
| Card stolen, thief has no phone | yes |
| Card skimmed earlier, phone stolen later | yes: the counter / one-time code kills old signatures |
| Malware on the phone at tap time | **no**: freeze, delays and alerts help |
| Phone + card stolen together | **no**: freeze from the other factor, recovery |
| Relay: an accomplice near the card relays it live to the stolen phone | **no**: same defences |

That is why the app shows a clear summary before every tap and why changes of control wait and can be cancelled.

## Findings (security review of the program and app)

- **C1 fixed**: a stolen phone can't add the thief's card instantly. The first card enrolls only at creation; later cards
  wait 24 h and any other factor can cancel.
- **C2 fixed**: a card tap can't approve membership changes. The multisig is *controlled* (config authority = card-vault),
  so Squads refuses config transactions; membership changes go only through card-vault's time-locked actions.
- **C3 reduced**: enrollment trusts the phone. The program sees only the card's public key, because the certificate chain
  that proves "real bank card" contains the card number and must never go on-chain. A ZK proof would fix this.
- **C4 open**: the program upgrade authority is one key on devnet. Mainnet plan: Squads multisig + time-lock as the
  authority, verifiable build, immutable after an audit.
- **H1, H2, H3 fixed**: init checks the real Squads program and membership; the challenge binds the transaction contents;
  a lost phone is replaced with card + recovery phrase.
- **M1 accepted**: the card public key is on-chain once per wallet and linkable by anyone who reads the card. ZK later.
- **M3**: hand-written RSA / SHA-1 (`program/crates/emv-verify`), fuzzed (8M runs, no findings); an audit is required.

## Privacy

A card's certificate contains its full card number once opened with the network CA key. The app never exports, logs,
stores or sends certificates, card numbers, track 2 data or raw card signatures. Certificates stay in memory while the
phone checks them. On-chain: the card public key (modulus + R²) and its hash only. Failure logs (PostHog, off without
a key) carry EMV step names, status words and tag *names*, never values; everything is scrubbed (`app/src/lib/scrub.ts`).

## Recovery phrase

1. Made on the phone only (system RNG); only its public key goes on-chain. Never sent to a backend, logged, or put in
   analytics or crash reports.
2. Never stored on the phone: a phone thief would otherwise hold two factors. It can't be shown again; a lost paper
   means making a new phrase.
3. Shown once: biometric first, words revealed by holding, screenshots and recording blocked, hidden in the app
   switcher, no copy button; confirm 3 words.
4. Typed in only for one transaction: no suggestions, autocorrect or autofill; single use on-chain.
5. Residual risk: our own JavaScript (a compromised dependency or update). Before mainnet the phrase moves to a native
   module.

## Phone key

Today the phone key is created by this app and kept in `expo-secure-store` (Android Keystore-backed); biometrics gate
the app UI. Mobile Wallet Adapter support (Seed Vault on Seeker, or your wallet app holding the key) is being added.
