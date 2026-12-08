# card-vault specification (v5.2, 2026-12-03)

**v5.2 changes (2026-12-03, no account-layout change; v5.1 clients keep working):** on the locked path ("lock, then
randomness") the tap's `term` (bytes the card hashed after the 4-byte code) may be **0..=32 bytes** (was exactly 8). The
signed terminal data is `code || term || card_data`. Visa keeps sending amount 0 + currency (8 bytes); Mastercard
INTERNAL AUTHENTICATE over the default DDOL `9F37 04` signs the code alone (`term` and card data empty, dynamic data
`08 || 8 random bytes`, no ATC). `term` is client-chosen and free on purpose: the unpredictable single-use code is the
binding, exactly as before. Without a lock, signed data without an ATC is still refused (110). Longer `term` → invalid
instruction data. Tests: e2e MC1–MC9 (local validator 179/179; devnet, upgraded at slot 528971850, 174/179: MC all pass).

**v5.1 changes (2026-11-26, no account-layout change; v5 accounts and clients keep working):** "lock, then randomness" taps
for cards that sign only a 4-byte number (see the section of that name below): new instruction **CommitTap (tag 16)**, new
PDA **TapCommit** `[tap, config]`, an optional second way to bind a card tap in ApproveWithCard and in every factor proof,
errors 120 / 121. Signed dynamic data without an ATC is accepted only on this path (the single-use lock replaces the ATC as
the replay guard; an ATC, if present, must still increase).

**v5 changes (2026-11-22, no account-layout change; v4 accounts keep working):**
- **Phone-alone paths disabled** (`PHONE_ALONE_RECOVERY = false` in `vault.rs`): AddCard by the owner alone
  (`long_recovery_delay`), RemoveCard (kind 4, phone alone) and time-locked Unfreeze (kind 7, phone alone) now fail with 113.
  A found/stolen phone can start nothing that changes control. Marked *deprecated* in the tables below; they can be
  switched back on after tester feedback.
- **Single-use recovery key**: when an AddCard or ReplaceOwner whose starters include the backup executes, `backup` is
  cleared and `control_gen += 1`. The user sets a fresh recovery phrase afterwards (SetBackup).
- The backup key is presented in the app as the **recovery phrase** (12 BIP-39 words, SLIP-0010 m/44'/501'/0'/0'); set at
  InitConfig (instant) or via SetBackup.

Reference for the audit and for every client (Java test app, `card-vault/client/e2e.mjs`, the future RN app). Keep it in
sync with `card-vault/programs/card-vault/src/{lib,state,squads,vault}.rs`. Edge cases and their tests:
`edge-cases.md`. Finding IDs (C1, H2, …) refer to the security review in `security.md`.

Program id (devnet): `HkXd4voUantxwKLCbTeexxrDbLQbB8d8qESZovAXMmSq`. Squads v4: `SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf`
(hardcoded; never taken from the caller).

## Model

- The wallet is a **controlled** Squads v4 multisig: `config_authority` = card-vault config PDA, threshold 2, `time_lock` 0,
  exactly two members: the phone key (`owner`, all permissions) and the card-vault **cosigner PDA** `[b"cosigner", multisig]`
  (Vote only). Squads refuses config transactions on a controlled multisig (`NotSupportedForControlled`, tested), so **only
  card-vault can change members**, and only through its time-locked actions.
- **Spending** = phone vote (Squads) + card tap (`ApproveWithCard` → cosigner PDA vote). The card signs a challenge bound to the
  proposal and the exact VaultTransaction; the proposal must be fresh.
- **No amount limits** (decision 3, 2026-11-14: rules imposed on the user break decentralisation). Instead:
  - **address book**: a simple send to a saved address gets the card vote at once; adding an address waits `address_delay`.
  - **delay + finalize**: anything else (new address, or not a simple send) waits `send_delay` (user-chosen, 0 = off). Any
    single factor can cancel during the wait; then anyone sends `FinalizeApproval`.
  - **second-device confirm**: the backup key co-signing the approval makes it instant.
  - **freeze**: any single factor.
- **Factors**: owner (phone key, Ed25519 signer), backup (optional Ed25519 key, not a Squads member), card (EMV tap).
- **Changes of control** are `PendingAction`s: started by the required factors, executable by anyone after `ready_at` and
  before `expires_at`, cancellable by any one factor in the action's `cancellers` set.
- **Generations**: `freeze_gen` (bumped by every Freeze) and `control_gen` (bumped when a factor loses power: owner replaced,
  backup changed, card revoked). Pending actions and delayed approvals from an older generation can never execute.
- Solana has no timers: after a time-lock passes, someone (the app, or anyone) must send `ExecuteAction` / `FinalizeApproval`.

## Policy (user-chosen; InitConfig data and the SetPolicy payload)

32 bytes, u32 LE seconds: `proposal_ttl · enroll_delay · recovery_delay · long_recovery_delay · send_delay · address_delay ·
action_window · reserved (0)`.

| Field | Bounds | App default (RN) | Java test app | e2e |
|---|---|---|---|---|
| proposal_ttl | 30 – 3600 | 900 | 900 | 900 (30 in L) |
| enroll_delay | 5 s – 60 d | 24 h (48 h before 2026-12-03) | 48 h | 5 |
| recovery_delay | 5 s – 60 d | 24 h (72 h before 2026-12-03) | 72 h | 5 |
| long_recovery_delay | ≥ recovery_delay, ≤ 60 d | 14 d | 14 d | 10 |
| send_delay | 0 – 30 d | 24 h | **0** (one-tap demo) | 5 |
| address_delay | 5 s – 60 d | 24 h | 24 h | 5 |
| action_window | 60 s – 365 d | 7 d | 7 d | 60 |

## Accounts

| Account | Seeds (card-vault) | Size |
|---|---|---|
| Config | `[b"config", multisig]` | 231 (167 used + 64 reserved) |
| EnrolledCard | `[b"card", config, sha256(modulus)]` | 73 + 2 × key length (329 for a 1024-bit key) |
| PendingAction | `[b"action", config, nonce u64 LE]` | 110 |
| AddressEntry | `[b"addr", config, address]` | 74 |
| CardApproval | `[b"approval", config, proposal]` | 171 |
| Cosigner | `[b"cosigner", multisig]` | keyless PDA (Squads member) |

Config (v4): `0 version=4 · 1 multisig 32 · 33 owner 32 · 65 backup 32 (zeros = none) · 97 cards_active u8 · 98 cards_total u16 ·
100 config_bump · 101 cosigner_bump · 102 frozen u8 · 103 frozen_at i64 · 111 action_nonce u64 · 119 policy [32] ·
151 freeze_gen u32 · 155 control_gen u32 · 159 created_at i64 · 167 reserved [64]`.

EnrolledCard (v2): `0 version=2 · 1 config 32 · 33 key_hash 32 · 65 last_atc u32 · 69 status (0 active, 1 revoked) · 70 bump ·
71 key_len u16 · 73 modulus [key_len] · r2 [key_len]`. Revoked cards are never closed (their `last_atc` is the replay floor if
re-added).

PendingAction (v2): `0 version=2 · 1 config 32 · 33 nonce u64 · 41 kind u8 · 42 payload 32 · 74 starters u8 · 75 cancellers u8 ·
76 created_at i64 · 84 ready_at i64 · 92 expires_at i64 · 100 status (0 pending, 1 executed, 2 cancelled) · 101 bump ·
102 freeze_gen u32 · 106 control_gen u32`.

AddressEntry (v1): `0 version=1 · 1 config 32 · 33 address 32 · 65 bump · 66 added_at i64`. For token sends the address is the
destination **token account** named by `transfer_checked`.

CardApproval (v1): `0 version=1 · 1 config 32 · 33 proposal 32 · 65 transaction_index u64 · 73 vt_hash 32 · 105 card_hash 32 ·
137 created_at i64 · 145 ready_at i64 · 153 expires_at i64 · 161 status (0 pending, 1 finalized, 2 cancelled) · 162 bump ·
163 freeze_gen u32 · 167 control_gen u32`.

Little-endian integers. No certificate or PAN is stored. The card **public key** (modulus) is stored at enrollment (M1: it is
public and linkable by anyone who reads the card; ZK later).

## "Lock, then randomness" taps (v5.1)

Why: some cards sign only a domestic amount-0 request (e.g. an HDFC Visa debit),
so only the 4-byte unpredictable number is free: 32 bits. A transaction-derived 32-bit challenge can be ground: a thief who
skimmed k signatures earlier and holds the phone key tweaks a transaction until `C(T)` equals one of them (~2³²/k hashes,
about a second). The fix takes away the tweaking: **the payment is locked on-chain before the randomness exists.**

1. **CommitTap** stores `h` (the exact challenge hash the tap must be bound to: the ApproveWithCard hash of a proposal, or
   an action hash) and the current slot `s`. From then on the payment cannot change.
2. The card signs `UN = sha256("emvprobe:card-tap-commit:v1" || config || h || s || r || hash(r))[0..4]`, where `r` = the first
   produced slot strictly after `s` (skipped slots are absent from the list). Nobody knows `hash(r)` while locking; the
   rest of the request is the client's `term8` = amount(6) || currency(2) (the card's own currency, amount 0).
3. The program recomputes `UN` from the SlotHashes sysvar, verifies the signature over `UN || term8 || card data`, and marks
   the lock used.

Each retry by a forger therefore costs a real lock and a new slot: one 1-in-2³² draw per lock, and a lock needs the previous
one used or 25 slots (~10 s) old → about 2³²·10 s / k (≈ 1,360 years / k). Rules the code follows (any one broken undoes the
fix): the code uses only the locked `h`, the lock slot and the slot hash (fixed labels aside), never anything from the
approving transaction; a slot after the lock, never the lock's own slot; one lock per wallet + the rate limit; expiry after
300 slots (~2 min; the sysvar keeps ~512); SlotHashes is read as raw account data (the usual accessor is unsupported for this
sysvar); the ATC check stays when the card provides one. The slot's validator can influence its hash a little (e.g. by trying
several blocks); that gives a few extra draws, nowhere near 2³², and needs the phone key and a skimmed card as well.
Not stopped (by this or any challenge design): a live relay of the card to the attacker's phone, or malware on the phone at
tap time — the real card really signs then; freeze, delays for new addresses, the address book and second-device confirm
are the defence.

Clients (`wallet/src/chain/vault.ts`): sends put CommitTap (mode 0) in the same transaction as the proposal (no extra step);
actions send a small CommitTap (mode 1) first. The card is presented with `UN, amount 0, own currency, own country`.

## Factor proofs ("auth")

Used by RevokeCard, StartAction, CancelAction, Freeze, Unfreeze, CancelApproval, RemoveAddress. Data: `mask u8` (bit 1
owner, 2 backup, 4 card), then if card: `len|signature len|card_data`, optionally `len|term8` (a locked-code tap: then the
TapCommit PDA (writable) and the SlotHashes sysvar follow the card account). Accounts appended in this order, only those in the
mask: owner (signer), backup (signer), enrolled card (writable). Card tap challenge:
`challenge_fields(sha256("emvprobe:card-action:v2" || config || purpose))` with `purpose` per instruction (below). The tap
is verified like an approval (stored key, signature, Visa dynamic data, ATC strictly increasing → each tap is single-use).
Unknown mask bits, missing signers, or leftover data are rejected.

## Instructions

Byte strings in instruction data are `u16 LE length || bytes`.

**CommitTap (16, v5.1)**: accounts `0 payer(s,w) 1 config 2 TapCommit(w, PDA [tap, config]) 3 owner or backup (s)
4 system_program`, mode 0 also `5 multisig 6 proposal 7 vault_transaction`. Data `mode u8`: 0 = lock the ApproveWithCard
challenge of that proposal (`h` computed on-chain from the VaultTransaction, so it can sit in the transaction that creates
it); 1 + `h[32]` = lock an action challenge `sha256("emvprobe:card-action:v2" || config || purpose)`. Creates the PDA on
first use (payer pays rent), then overwrites it; refused with 120 while an unused lock is younger than 25 slots. Allowed while
frozen. ApproveWithCard: data may end with `len|term8`; then accounts `… [backup] , TapCommit(w), SlotHashes` follow.

| Tag | Name | Accounts | Data | Card-tap purpose |
|---|---|---|---|---|
| 0/1 | VerifyCardSignature (CU measurement) | — | modulus · r2 · signature · terminal | — |
| 2 | InitConfig | payer(s,w) config(w) multisig owner(s) system | policy [32] · backup [32] | — |
| 3 | EnrollCard (first card only) | payer(s,w) config(w) card(w) owner(s) system | modulus · r2 | — |
| 4 | RevokeCard (two factors) | config(w) card(w) + auth | auth | `[4] ‖ card ‖ control_gen` |
| 5 | ApproveWithCard | config card(w) cosigner(w) squads multisig proposal(w) vault_tx payer(s,w) approval(w) address_entry system [backup(s)] | flags u8 · signature · card_data | (approval challenge) |
| 6 | StartAction | payer(s,w) config(w) action(w) system + auth | kind u8 · payload [32] · auth | `[6] ‖ action ‖ kind ‖ payload` |
| 7 | CancelAction | config action(w) + auth | auth | `[7] ‖ action` |
| 8 | ExecuteAction | payer(s,w) config(w) action(w) multisig(w) squads system [+ card(w) / address_entry(w)] | AddCard: modulus · r2 | — |
| 9 | Freeze | config(w) + auth | auth | `[9] ‖ freeze_gen` |
| 10 | Unfreeze | config(w) + auth | auth | `[10] ‖ freeze_gen` |
| 11 | FinalizeApproval | config approval(w) card cosigner(w) squads multisig proposal(w) vault_tx | — | — |
| 12 | CancelApproval | config approval(w) + auth | auth | `[12] ‖ approval` |
| 13 | RemoveAddress | config address_entry(w) owner_wallet(w) + auth | auth | `[13] ‖ address_entry` |
| 14 | CloseAction | config action(w) owner_wallet(w) | — | — |
| 15 | CloseApproval | config approval(w) owner_wallet(w) proposal | — | — |

**InitConfig**: sent in the same tx, after Squads `multisig_create_v2`. Checks: policy bounds (103); backup ≠ owner,
≠ cosigner (103); multisig owned by Squads (100); `config_authority == config PDA` (101); Squads `time_lock == 0` (101);
threshold 2, exactly 2 members = {owner, cosigner with mask Vote} (102). Records `created_at`.

**EnrollCard**: owner; not frozen; only if `cards_total == 0` (104) and `now − created_at ≤ enroll_delay` (118). Validates the
key (`emv_verify::validate_key`: length, odd, top bit set, R² correct; errors 1–4) and stores modulus + R². Max 4 active
cards (104).

**RevokeCard**: two factors (any of owner, backup, a card; the card being revoked may be one); immediate; allowed while
frozen; `cards_active −= 1`; `control_gen += 1`. The phone alone uses RemoveCard (time-locked).

**ApproveWithCard**: not frozen (112); squads id (100); multisig = config's; cosigner = config's PDA; if flags bit 1: backup
account signs and equals `config.backup` (113); proposal owned by Squads, same multisig, status Active (105),
`now − active_ts ≤ proposal_ttl` (106); approval PDA must be empty (119: one card decision per proposal); VaultTransaction
owned by Squads, discriminator, same multisig + index (107), no address lookup tables (108). Challenge
`sha256("emvprobe:card-challenge:v2" || multisig || proposal || VaultTransaction data)`; card tap (below). Then:
- **instant** (Squads `proposal_approve` CPI signed by the cosigner PDA) if backup co-signed, or the transaction is a
  **simple send** whose destination has an AddressEntry in this vault, or `send_delay == 0`;
- otherwise create the CardApproval (`ready_at = now + send_delay`, `expires_at = ready_at + action_window`, current
  generations, card key hash, `sha256(VT data)`).

Simple send = exactly one instruction, no ephemeral signers, the vault as the only signer, and either a System `Transfer`
from the vault or an SPL Token / Token-2022 `TransferChecked` with exactly 4 accounts and the vault as authority.

**Card tap** (approvals and auth): card owned by card-vault, belongs to this config, active (111), is the PDA for its key
hash; `emv-verify` with the stored key and R² (trusted path; 3, 5–9; format byte 05 or 95); dynamic data `02 || ATC` (110);
`ATC > last_atc` (109, log "stale ATC"); stores ATC. Locked path (v5.1/v5.2): signed data `code || term (0..=32) || card
data`; dynamic data without an ATC accepted only here (the lock is single-use).

**StartAction**: PDA from the current `action_nonce` (then incremented). Records `expires_at = ready_at + action_window` and
both generations.

| kind | payload | Start needs | Delay | Cancellers | While frozen |
|---|---|---|---|---|---|
| 1 AddCard | card key hash | owner + (card or backup) | enroll_delay | owner, backup, card | no |
| 1 AddCard | 〃 | ~~owner alone (lost every card)~~ **disabled v5** | long_recovery_delay | owner, backup, card | no |
| 2 SetBackup | new backup key (zeros = remove) | owner + (card or backup) | recovery_delay | owner, card (+ backup only if it was a starter) | no |
| 3 ReplaceOwner | new phone key | card + backup | recovery_delay | card, backup (not the old phone) | yes |
| 3 ReplaceOwner | 〃 | owner + card (voluntary move) | recovery_delay | owner, card, backup | yes |
| 3 ReplaceOwner | 〃 | backup alone (lost phone and card) | long_recovery_delay | owner, card | yes |
| 4 RemoveCard | card key hash | ~~owner alone (two factors use RevokeCard)~~ **disabled v5** | recovery_delay | backup, any card (incl. the target) | yes |
| 5 AddAddress | address | owner + (card or backup) | address_delay | owner, backup, card | no |
| 6 SetPolicy | packed Policy (bounds checked) | owner + (card or backup) | recovery_delay | owner, backup, card | no |
| 7 Unfreeze | zeros | ~~owner alone, only while frozen~~ **disabled v5** | long_recovery_delay | backup, card | (only while frozen) |

ReplaceOwner payload must be a fresh key (≠ owner, cosigner, backup; err 116). SetBackup target ≠ owner, cosigner, current
backup (116). Unauthorised factor sets → 113. AddCard when 4 cards are active → 104.

**CancelAction**: action pending (115); `auth mask ∩ cancellers ≠ ∅` (113). Allowed while frozen.

**ExecuteAction**: anyone (payer signs); pending (115); `now ≥ ready_at` (114); not dead (118): `now ≤ expires_at`,
`control_gen` unchanged, and for kinds AddCard / SetBackup / AddAddress / SetPolicy / Unfreeze also `freeze_gen` unchanged.
- AddCard: not frozen; data = modulus · r2, `sha256(modulus) == payload` (116), key validated, creates the EnrolledCard (or
  re-activates the same revoked card, keeping `last_atc`).
- SetBackup: not frozen; sets backup; `control_gen += 1`.
- ReplaceOwner: CPI Squads `multisig_add_member(new, all permissions)` then `multisig_remove_member(old)`, both signed by the
  config PDA as config authority; `owner = new`; `control_gen += 1`. Squads marks older proposals stale.
- RemoveCard: card account must hold the payload key hash (116); revoke as above.
- AddAddress: not frozen; creates the AddressEntry PDA.
- SetPolicy: not frozen; bounds re-checked; replaces the policy.
- Unfreeze: must be frozen (117); unfreezes.
- v5, all kinds: if the action was AddCard or ReplaceOwner and its starters include the backup, the backup is cleared
  (single-use recovery key) and `control_gen += 1`.

**Freeze**: any one factor; not already frozen (112); `frozen = true`, `freeze_gen += 1`. Blocks card approvals, finalize,
AddCard, SetBackup, AddAddress, SetPolicy. Still allowed: revoke/remove card, cancels, ReplaceOwner, unfreeze, address removal,
closing. **Unfreeze**: frozen (117); owner + (card or backup) (113).

**FinalizeApproval**: anyone; not frozen (112); approval pending (115); `now ≥ ready_at` (114); not dead (118: expired or
either generation changed); the approving card is still active (111); proposal = the recorded one, same multisig/index,
Active (105); `sha256(VT data) == vt_hash` (107); cosigner vote via CPI; status finalized.

**CancelApproval**: any single factor; approval pending (115); status cancelled.

**RemoveAddress**: any single factor (protective); closes the entry; rent to `config.owner` (103 otherwise). Allowed while frozen.

**CloseAction**: anyone; action not pending, or dead; rent to `config.owner` (103 otherwise).

**CloseApproval**: anyone; approval not pending, or dead; and its proposal can no longer be card-approved (not Active, closed,
or older than `proposal_ttl`), otherwise 119; rent to `config.owner`.

## Error codes
1–9 `emv-verify` (1 BadLength, 2 ModulusNotSupported, 3 SignatureOutOfRange, 4 BadR2, 5 BadHeader, 6 HashAlgorithmUnsupported,
7 BadPadding, 8 BadHash, 9 BadFormat). Vault: 100 not Squads · 101 bad multisig · 102 bad members · 103 bad params ·
104 card limit · 105 bad proposal · 106 proposal expired · 107 bad vault tx · 108 not allowed (lookup tables) · 109 stale ATC ·
110 bad dynamic data · 111 card inactive · 112 frozen · 113 not authorised · 114 not ready · 115 not pending ·
116 bad action · 117 not frozen · 118 expired / superseded · 119 already card-approved / still approvable ·
120 a tap lock is pending (wait ~10 s) · 121 bad / used / foreign tap lock.
Vault errors also log `card-vault error <code>: <reason>`.

## Compute (local validator, 1024-bit card key, 2026-11-14)
v5.1: ApproveWithCard with a **1408-bit** key on the locked-code path: **282k CU** (local validator, 2026-11-26).
ApproveWithCard, instant path incl. Squads CPI: ~173k CU (v3: 198k; R² is no longer validated per tap). Delayed path (creates
the CardApproval): ~157k. **Clients should set a
compute-unit limit ≥ 300k for any instruction with a card tap** (the Java app uses 400k, the e2e 600k).

## Client obligations
- Create the controlled multisig and call InitConfig in one transaction (multisig first). Enroll the first card within
  `enroll_delay`.
- Read the VaultTransaction from chain after creating a proposal and compute the challenge from it. Show the user the
  decoded transaction from chain data before the tap.
- Pass the destination's AddressEntry PDA in ApproveWithCard (any account if none).
- Tap within `proposal_ttl` of creating the proposal.
- Watch the config / PendingAction / CardApproval accounts and alert the user on any StartAction or delayed approval
  (delays are useless without alerts).
- After a time-lock: send ExecuteAction / FinalizeApproval before `expires_at` (nothing happens on its own). Close finished
  accounts to reclaim rent.

## Known limits / not in v4
- Tie case: with only phone + one card, a thief holding one of them causes a stalemate (safety over liveness). A thief holding
  as many factors as the user is a tie in any scheme; guardians would break it (not built).
- Enrollment still trusts the phone (C3); mainnet upgrade-authority handling is a plan, not code (C4:
  Squads multisig + time-lock as the authority, verifiable build, immutable after an audit).
- Untested on a validator: address lookup tables (unit test only), Token-2022 extensions (transfer hook, fees), a card revoking itself.
  Untested anywhere: any real card on v2/v3/v4.
