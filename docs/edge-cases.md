# card-vault edge cases (v4, 2026-11-14)

Every edge case we looked at for card-vault v4, what the program does about it, and the e2e test that proves it
(`card-vault/client/e2e.mjs`, test IDs like `B14`). "Unit" = host unit test only (`cargo test -p card-vault`), not run
on a validator. "Doc" = accepted and documented, no code. Spec: `vault-spec.md`. Finding IDs (C1, H2, M1 …)
refer to the security review in `security.md`.

Factors: **P** phone key (owner), **C** any active enrolled card (a tap), **B** optional backup key.

## 1. Spending and card approvals

| # | Edge case | What v4 does | Test |
|---|---|---|---|
| S1 | Malware on the phone at tap time gets the card to sign *its* proposal (the fundamental limit). | Only a send to an **address-book** entry (or with a second-device confirm) gets the card vote at once. Anything else waits `send_delay` (user-chosen, 0–30 days), and any single factor can cancel it during the wait. No amount limits (decision 3). | B7–B13, C5 |
| S2 | Several signatures from one tap (re-SELECT + GPO). | Each extra signature can only (a) send instantly to the user's own address book, or (b) start a delayed send or action that sets off an alert and can be cancelled. ATC order still applies. No per-card rate limit (it would not stop a single extra signature and is a protocol-imposed rule). How many signatures a real card gives per tap is still item D.22. | Doc |
| S3 | Card signature replayed. | Challenge binds multisig + proposal + exact VaultTransaction bytes. ATC must strictly increase per card. | B14, B15 |
| S4 | Signature for transaction A used for B (H2). | Same as S3. | B15 |
| S5 | Second tap after the user cancelled a delayed approval. | One `CardApproval` per proposal, ever. Its record can only be closed once the proposal can no longer be card-approved (not Active, gone, or past `proposal_ttl`). | B10, B21, B22, L8 |
| S6 | Not a simple send (DeFi, several instructions, unknown program). | v3 refused these. v4 lets them through the delay path or a second-device confirm, never instantly via the address book. | B23–B25 |
| S7 | Address lookup tables in the VaultTransaction. | Refused: ALT contents can be appended after the card signed, so the phone could not show the final account list. | Unit |
| S8 | Address-book entry passed for a different destination. | Ignored (not in book → delay). | C6 |
| S9 | Token sends: the destination is a token account. | The address book stores the destination **token account** named by `transfer_checked`. An SPL Token (classic) account's owner can be changed by its current owner, so the entry trusts the recipient. Token-2022 ATAs have immutable owners. | C9, C10 (SPL Token, first on-chain test of this branch) |
| S10 | Token-2022. Plain `transfer_checked` is a simple send (instant to a book entry, delayed otherwise). With a transfer hook (extra accounts) it is not a simple send, so it always takes the delay path. | C10b–C10d (plain Token-2022); hook: Doc |
| S11 | Old proposal approved by card much later (M2). | `proposal_ttl` (30–3600 s) from the proposal's Active timestamp. | L2 |
| S12 | Delayed approval finalized long after the tap. | Expires `action_window` after `ready_at`. | L4 |
| S13 | Delayed approval revived by Unfreeze. | Every Freeze bumps `freeze_gen`; approvals from an older generation are dead. | E8 |
| S14 | Card revoked while its delayed approval waits. | Revoke bumps `control_gen` (approval dead); finalize also requires the approving card to be active. | F19 |
| S15 | Phone replaced while a delayed approval waits. | `control_gen` bump (dead). Squads also marks older proposals stale on member change. | Code path shared with S14; rotation tested in H4–H9 |
| S16 | VaultTransaction changed between tap and finalize. | Squads VaultTransactions are immutable; finalize re-checks `sha256(VT data)` anyway. | Doc (cannot be produced on-chain) |
| S17 | Speed up a pending delayed send with the backup. | Not supported: a proposal with any `CardApproval` refuses further card approvals. Cancel and make a new proposal with the backup co-signing. | B10 |
| S18 | User opts out of the delay (`send_delay = 0`). | Allowed (user's choice); every card approval is then instant. | K6 |
| S19 | A stranger claims to be the second device. | Backup co-signer must be `config.backup` and sign. | D2 |
| S20 | Tx size limit (1232 B) with modulus + R² + signature per approval. | v4 stores modulus + R² at enrollment; approval data is 141 B. | B6 |
| S21 | Wrong / malicious R². | Validated once at enrollment (`emv_verify::validate_key`); approvals use the stored pair. | B2, `cargo test -p emv-verify` |

## 2. Changes of control (PendingAction) and freeze

| # | Edge case | What v4 does | Test |
|---|---|---|---|
| A1 | **Stolen phone strips the user's cards.** v3 allowed instant `RevokeCard` by the phone alone, so a thief could remove the cards (the user's freeze/cancel factors), then add their own card. | Instant revoke needs **two factors** (any of P, B, C; the target card may be one). The phone alone uses time-locked `RemoveCard`, which **any card (including the target)** or B can cancel. | F14–F18, F24–F26 |
| A2 | Stolen phone adds the thief's card. | P + (C or B): `enroll_delay`. P alone: `long_recovery_delay`. Any factor can cancel. | F1–F6 |
| A3 | Stolen phone sets a thief backup (v3: phone alone). | `SetBackup` needs P + (C or B). | G1 |
| A4 | Stolen old backup blocks its own replacement. | The backup being replaced cancels only if it helped start the change. | G3 |
| A5 | Action started before a freeze executes after unfreeze. | `freeze_gen` kills AddCard / SetBackup / AddAddress / SetPolicy / Unfreeze actions from before the freeze. ReplaceOwner (recovery) survives a freeze. | E9 |
| A6 | Action started before a change of control (owner, backup, revoked card). | `control_gen` kills it. | G7 |
| A7 | Ready action executed months later. | `expires_at = ready_at + action_window` (fixed at start). | L3 |
| A8 | Rent of finished / dead actions. | `CloseAction` (anyone may send it; rent goes to the phone key). | E10, F12, L6 |
| A9 | Closing to steal rent. | Rent always goes to `config.owner`. | C11, L5 |
| A10 | Closing a live action. | Refused. | L1 |
| A11 | Account created long ago, first card never enrolled; thief with the phone enrolls theirs directly. | Direct `EnrollCard` only within `enroll_delay` of creation. After that the time-locked AddCard is just as fast. | L10, L11 |
| A12 | Permissionless executor supplies a different key for AddCard. | `sha256(modulus)` must equal the action's key hash, and the account must be that key's PDA. | F7, F8 |
| A13 | Re-adding a revoked card resets its ATC (old signatures live again). | Revoked cards are never closed; re-adding reactivates the account and keeps `last_atc`. | F22, F23 |
| A14 | More than 4 cards (limit kept). | Checked at start and at execute (104); a revoke frees a slot. | N1–N5 |
| A15 | Vault frozen and the user has no second factor at hand. | Phone-alone time-locked `Unfreeze` (`long_recovery_delay`); any card or B cancels it. | E14–E20 |
| A16 | Old freeze signature replayed later. | Freeze/unfreeze purposes include `freeze_gen` (ATC also blocks it). | E11 |
| A17 | Two freezes in the same second (v3 unfreeze purpose used `frozen_at`). | Purpose uses `freeze_gen`. | E11 |
| A18 | ReplaceOwner to the backup key, the current owner, or the cosigner. | Refused (116), checked again at execute. | J9 |
| A19 | Someone pre-funds a PDA address so `create_account` fails (griefing). | `create_pda` tops up, then `allocate` + `assign`. | M1 |
| A20 | Squads multisig with its own `time_lock`. | Refused at InitConfig (it would delay every send and break the TTL logic). | A10 |
| A21 | Policy changes (delays, TTL, window). | `SetPolicy`: P + (C or B), waits the current `recovery_delay`, bounds checked at start and execute. Lowering a delay takes the old, longer delay. | K1–K5 |
| A22 | Only two factors (P + one card) and one is stolen. | Tie, so stalemate (safety over liveness): the vault can be frozen and nothing moves, but neither side recovers alone. The app must push a second card or a backup key at setup. | Doc |
| A23 | Lost the only card, no backup. | v4: phone alone RemoveCard + AddCard (long delay), but the finder could cancel both and a found phone could add a card if the user missed the delay. **v5: phone-alone paths disabled**; the user needs a second card or the recovery phrase (phone + phrase: instant revoke, then AddCard 48 h; the revoked card can no longer cancel). No backup at all = funds stuck. | F2, F15, L11 |
| A24 | Recovery phrase typed into a phone that may be infected. | v5: single-use. The AddCard / ReplaceOwner it starts clears it on execution; the user sets a new one. | F22b, H8b |
| A24 | Solana has no timers. | Execute / finalize can be sent by anyone after `ready_at` and before expiry; the app does it. Alerts are required (spec, client obligations). | Doc |
| A25 | Clock drift. | `unix_timestamp` can differ from wall time by seconds to minutes; delays are approximate. | Doc |
| A26 | ATC is 16-bit (M4). | At 65,535 the card can no longer sign for us (stale ATC); add a new card. | Doc |
| A27 | Generation counters overflow. | `u32` `wrapping_add`; 4 billion freezes. | Doc |
| A28 | The card being revoked is also the tapping factor (same account twice). | Supported (borrows are released between auth and revoke). | Not tested on-chain |

## 3. Program, keys and clients

| # | Edge case | Status |
|---|---|---|
| P1 | Upgrade authority is a master key (C4). | Mainnet plan (Squads multisig + time-lock as authority, verifiable build, then immutable after the audit). Devnet keeps a single key for iteration. |
| P2 | Enrollment trusts the phone (C3). | Reduced: first card only in the creation window, later cards time-locked and cancellable. Full fix needs a ZK proof of the certificate chain (later). |
| P3 | Card key is public and linkable (M1). | The key is now public on-chain once, at enrollment (before: at the first approval). Same linkability; ZK later. Hard rule 1 updated. |
| P4 | v3 accounts on devnet. | v4 refuses to load them (version byte) and logs "older vaults must be recreated". |
| P5 | Future config fields. | 64 reserved zero bytes in Config. Adding a field does not need a realloc or migration. |
| P6 | Malicious RPC lies to the app. | App-side: build the transaction summary from chain data and check it. |
| P7 | Test-app phone seed in plaintext (H4). | Wrapped with an Android Keystore AES-GCM key; old plaintext seeds are migrated on load. FlowTest checks the wrap / migrate / reload logic with a JDK AES key; the Android Keystore code is compiled by CI and **not yet run on a phone**. |
| P8 | Custom crypto (M3). | Format byte checked (v2). `validate_key` added with tests. `cargo fuzz` targets `verify` and `verify_mutated`: 6.4M + 1.6M runs, no crash or failed assertion (2026-11-14). The audit is still required. |
| P9 | `sol_big_mod_exp`. | Not expected to be live soon. The custom bignum stays and is fuzzed. |
| P10 | Cards that sign only a 4-byte number (amount 0 only; v5.1). A 32-bit transaction-derived challenge can be ground (skim earlier, steal the phone later). | "Lock, then randomness" (spec section of that name): CommitTap locks `h`, the code uses the slot after the lock, single use, ~2 min expiry, one lock per wallet + 25-slot gap. e2e Z1–Z15 (local 170/170): happy path with a 1408-bit key, single use (Z4), other payment (Z5), rate limit (Z6), wrong code (Z7), stale ATC (Z8), lock + tap in the same slot (Z10), stranger (Z11), no-ATC data accepted only here (Z12), locked unfreeze (Z13). Unit: slot search incl. skipped slots, too early, too old. |
| P11 | Validator influence on the slot hash. | Doc: the leader of the reveal slot can try a few block variants → a few extra draws, far from 2³², and still needs the phone key + a skimmed card. Docs say "unpredictable to everyone except, partly, that slot's validator". |
| P12 | Relay attack: an accomplice relays the user's card live to the stolen phone (or malware asks the card at tap time). | Not stoppable by any challenge design (the real card signs). Defences: freeze, delay for new addresses, address book, second-device confirm, alerts. Named in CLAUDE.md's threat table. |
