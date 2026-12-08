# card-vault program

Two parts:

* `crates/emv-verify`: `#![no_std]`, no-heap Rust that verifies the signature an EMV bank card makes over a
  reader-chosen challenge: RSA (exponent 3) with Montgomery multiplication on 32-bit limbs (SBF has no native
  64×64→128 multiply), SHA-1 written by hand (Solana has no SHA-1 syscall), Visa fDDA and EMV SDAD (format 05) formats.
* `programs/card-vault`: the Solana program. It holds the wallet's rules and is the second member of a **controlled**
  Squads v4 multisig: members = {phone key, card-vault cosigner PDA}, threshold 2, config authority = the card-vault
  config PDA. The cosigner PDA votes (CPI `invoke_signed`) only after a bank-card signature over a challenge derived
  from the exact Squads transaction is verified on-chain.

Code: `programs/card-vault/src/{lib,state,squads,vault}.rs`. Reference: `../docs/vault-spec.md`; edge cases and the
test that covers each: `../docs/edge-cases.md`.

Devnet: `HkXd4voUantxwKLCbTeexxrDbLQbB8d8qESZovAXMmSq`. Squads v4: `SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf`.

## What the program enforces

* **Sends**: phone vote + one card tap (`ApproveWithCard`). The challenge is
  `sha256(domain ‖ multisig ‖ proposal ‖ VaultTransaction data)`, so a signature is valid for one transaction only.
  Replay: the card's transaction counter (ATC) in the signed data must increase.
* **Cards that sign only a 4-byte number** (some Visa debit cards at amount 0, Mastercard INTERNAL AUTHENTICATE):
  "lock, then randomness". `CommitTap` locks the challenge hash at slot s; the card must sign a code derived from it and
  the slot hash of the first slot after s (unknown when the lock is made). Single use, rate limited.
* **Changes of control** (add a card, set the recovery key, replace the phone) are time-locked `PendingAction`s that
  another factor can cancel. Any single factor can `Freeze`. A lost card is revoked at once with phone + another card or
  phone + recovery key. A lost phone is replaced with card + recovery key after the wait.
* Proposal expiry, single-use recovery key, up to 4 cards, account closing.

Compute: ~173k CU per approval with a 1024-bit Visa key (key + R² stored at enrollment), worst case (1408-bit locked
tap) ~282k, under the 1.4M budget.

## Build and test

```
cargo test -p emv-verify                 # SHA-1 known answers + synthetic RSA vectors (768–1408 bit)
cargo +nightly test -p card-vault        # host tests (Solana crates need a newer rustc than 1.88)
cargo build-sbf                          # target/deploy/card_vault.so
```

End to end against the real Squads program on a local validator:

```
solana-test-validator --reset --url https://api.mainnet-beta.solana.com \
  --clone-upgradeable-program SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf --clone BSTq9w3kZwNwpBXJEvTZz2G9ZTNyKBvoSeXMvwb4cNZr \
  --upgradeable-program HkXd4voUantxwKLCbTeexxrDbLQbB8d8qESZovAXMmSq target/deploy/card_vault.so $(solana address) &
cd client && npm i && VAULT=HkXd4voUantxwKLCbTeexxrDbLQbB8d8qESZovAXMmSq KEYPAIR=<funded keypair> node e2e.mjs
# devnet: add RPC=https://api.devnet.solana.com FUND_SOL=0.01
```

Card keys in the tests are synthetic (generated RSA e=3); no real card data is in this repository.
Your own captured vectors can be run with `REAL_VECTORS=file cargo test -p emv-verify real_card -- --nocapture`.

Fuzzing:

```
cargo +nightly install cargo-fuzz --locked
cd crates/emv-verify/fuzz && cargo +nightly fuzz run -s none verify -- -max_total_time=60
```

## Not built yet

* Proving at enrollment that the key belongs to a real bank card without revealing the card number (ZK proof of the
  certificate chain). Today the phone checks the issuer and card certificates before enrolling (the full certificate hash check is not built yet).
* An independent audit. Devnet only: do not use with real funds.
