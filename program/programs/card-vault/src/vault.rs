//! Vault instructions (tags 2..15). Reference: `docs/vault-spec.md` (v4). Edge cases: `docs/edge-cases.md`.

use crate::squads::{self, read_multisig, read_proposal, squads_account, SimpleSend, DISC_VAULT_TX, PERM_ALL, PERM_VOTE, PROPOSAL_ACTIVE};
use crate::state::*;
use crate::*;
use solana_program::{
    account_info::{next_account_info, AccountInfo},
    clock::Clock,
    entrypoint::ProgramResult,
    hash::hashv,
    msg,
    program::invoke_signed,
    program_error::ProgramError,
    pubkey::Pubkey,
    rent::Rent,
    sysvar::Sysvar,
};

/// Challenge domain for spending approvals (binds multisig, proposal and the VaultTransaction data).
const APPROVE_DOMAIN: &[u8] = b"emvprobe:card-challenge:v2";
/// Challenge domain for card taps that authorise vault actions. v2 (vault v4): purposes carry generation counters.
const ACTION_DOMAIN: &[u8] = b"emvprobe:card-action:v2";
/// Visa fDDA dynamic-data format byte; the two bytes after it are the ATC counter.
const VISA_DYNAMIC_FORMAT: u8 = 0x02;
/// Domain tag of the 4-byte code a "lock, then randomness" tap signs (see TapCommit in state.rs).
const TAP_DOMAIN: &[u8] = b"emvprobe:card-tap-commit:v1";
/// A new lock is allowed only after this many slots (~10 s) unless the previous one was used: each retry of a
/// would-be forger costs a real on-chain lock and a wait (≈ 2^32 · 10 s / k for k skimmed signatures).
const TAP_GAP_SLOTS: u64 = 25;
/// A lock expires after this many slots (~2 min); the slot-hash list keeps only the last 512 slots anyway.
const TAP_MAX_AGE_SLOTS: u64 = 300;

const MIN_TTL: u32 = 30;
const MAX_TTL: u32 = 3600;
/// Time-lock bounds (seconds). The short minimum exists for tests; the app uses hours/days (see spec). The user chooses.
const MIN_DELAY: u32 = 5;
const MAX_DELAY: u32 = 60 * 86_400;
const MAX_SEND_DELAY: u32 = 30 * 86_400;
const MIN_WINDOW: u32 = 60;
const MAX_WINDOW: u32 = 365 * 86_400;
const MAX_CARDS: u8 = 4;
/// v5 (2026-11-22): the phone-alone paths (AddCard with the long delay, time-locked RemoveCard, time-locked Unfreeze) are
/// DEPRECATED and disabled: a found/stolen phone must not be able to start anything that changes control, however slow
/// (the user has no alert channel off the phone yet). Recovery uses two factors: phone + recovery key, phone + another
/// card, or card + recovery key. Kept behind this switch so they can come back if needed.
const PHONE_ALONE_RECOVERY: bool = false;

/// ApproveWithCard flags.
const FLAG_BACKUP_COSIGN: u8 = 1;

type Iter<'a, 'b> = core::slice::Iter<'a, AccountInfo<'b>>;

fn now() -> Result<i64, ProgramError> {
    Ok(Clock::get()?.unix_timestamp)
}

fn load_config(program_id: &Pubkey, ai: &AccountInfo) -> Result<Config, ProgramError> {
    if ai.owner != program_id {
        return Err(ProgramError::IllegalOwner);
    }
    Config::unpack(&ai.try_borrow_data()?).map_err(|e| {
        msg!("config is not a v4 card-vault config (older vaults must be recreated)");
        e
    })
}

fn save_config(cfg: &Config, ai: &AccountInfo) -> ProgramResult {
    cfg.pack(&mut ai.try_borrow_mut_data()?);
    Ok(())
}

fn cosigner_of(program_id: &Pubkey, multisig: &Pubkey, bump: u8) -> Result<Pubkey, ProgramError> {
    Ok(Pubkey::create_program_address(&[SEED_COSIGNER, multisig.as_ref(), &[bump]], program_id)?)
}

fn create_pda<'a>(
    payer: &AccountInfo<'a>,
    new_acc: &AccountInfo<'a>,
    system_program: &AccountInfo<'a>,
    program_id: &Pubkey,
    space: usize,
    seeds: &[&[u8]],
) -> ProgramResult {
    if !payer.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    let rent = Rent::get()?.minimum_balance(space);
    let lamports = new_acc.lamports();
    if lamports == 0 {
        let ix = solana_system_interface::instruction::create_account(payer.key, new_acc.key, rent, space as u64, program_id);
        return invoke_signed(&ix, &[payer.clone(), new_acc.clone(), system_program.clone()], &[seeds]);
    }
    // Someone pre-funded the address (griefing create_account, which fails on a non-zero balance): top up, allocate, assign.
    if lamports < rent {
        let ix = solana_system_interface::instruction::transfer(payer.key, new_acc.key, rent - lamports);
        invoke_signed(&ix, &[payer.clone(), new_acc.clone(), system_program.clone()], &[])?;
    }
    let ix = solana_system_interface::instruction::allocate(new_acc.key, space as u64);
    invoke_signed(&ix, &[new_acc.clone(), system_program.clone()], &[seeds])?;
    let ix = solana_system_interface::instruction::assign(new_acc.key, program_id);
    invoke_signed(&ix, &[new_acc.clone(), system_program.clone()], &[seeds])
}

/// Closes a program-owned account: all lamports to `dest`, data cleared, ownership back to the System program.
fn close_account(ai: &AccountInfo, dest: &AccountInfo) -> ProgramResult {
    let l = ai.lamports();
    **dest.try_borrow_mut_lamports()? = dest.lamports().checked_add(l).ok_or(ProgramError::ArithmeticOverflow)?;
    **ai.try_borrow_mut_lamports()? = 0;
    ai.resize(0)?;
    ai.assign(&solana_system_interface::program::ID);
    Ok(())
}

fn not_frozen(cfg: &Config) -> ProgramResult {
    if cfg.frozen {
        return Err(fail(E_FROZEN, "vault is frozen"));
    }
    Ok(())
}

fn delay_ok(d: u32) -> bool {
    (MIN_DELAY..=MAX_DELAY).contains(&d)
}

fn policy_ok(p: &Policy) -> bool {
    (MIN_TTL..=MAX_TTL).contains(&p.proposal_ttl)
        && delay_ok(p.enroll_delay)
        && delay_ok(p.recovery_delay)
        && delay_ok(p.long_recovery_delay)
        && p.long_recovery_delay >= p.recovery_delay
        && p.send_delay <= MAX_SEND_DELAY
        && delay_ok(p.address_delay)
        && (MIN_WINDOW..=MAX_WINDOW).contains(&p.action_window)
}

/// The rent destination for closed accounts is always the current phone key.
fn rent_dest<'a, 'b>(cfg: &Config, ai: &'a AccountInfo<'b>) -> Result<&'a AccountInfo<'b>, ProgramError> {
    if *ai.key != cfg.owner || !ai.is_writable {
        return Err(fail(E_BAD_PARAMS, "rent goes back to the owner (phone) account"));
    }
    Ok(ai)
}

// ---- card tap verification (shared by approvals and action auth) ----------------------------------

/// Verifies that an enrolled, active card of this vault signed `challenge_fields(h)` and that its ATC advanced;
/// records the new ATC. The card key comes from the card account (stored at enrollment, R^2 validated there).
/// `card_data` = Visa 9F69 (≤ 64 bytes). Returns the card's key hash.
///
/// Two ways to bind the tap to `h`:
/// * `commit = None` — the card signs `challenge_fields(h)` (84 bits in UN + amount + currency; cards that sign any
///   digits). The signed dynamic data must be `02 || ATC` and the ATC must increase.
/// * `commit = Some((tap, slot_hashes, term))` — "lock, then randomness" for cards that sign only a 4-byte UN: `h` was
///   locked by `CommitTap` at slot s; the card signs UN = code(h, s, first slot after s) followed by `term` = whatever
///   else the reader sent and the card hashed (0..=32 bytes, client-chosen and free: the code is the binding):
///   amount(6) || currency(2) for Visa (v5.1), nothing for Mastercard INTERNAL AUTHENTICATE over a 4-byte UN (v5.2).
///   Single use. If the dynamic data carries an ATC it must still increase.
/// Longest `term` (bytes after the code) a locked-code tap may carry.
const MAX_TERM: usize = 32;

fn verify_tap(
    program_id: &Pubkey,
    config_key: &Pubkey,
    card_ai: &AccountInfo,
    signature: &[u8],
    card_data: &[u8],
    h: &[u8; 32],
    commit: Option<(&AccountInfo, &AccountInfo, &[u8])>,
) -> Result<[u8; 32], ProgramError> {
    if card_ai.owner != program_id {
        return Err(ProgramError::IllegalOwner);
    }
    if card_data.len() > 64 {
        return Err(ProgramError::InvalidInstructionData);
    }
    // terminal data folded into the card's hash = UN(4) || rest || card data (Visa 9F69). Plain path: rest =
    // Amount(6) || Currency(2). Locked path: rest = `term` (0..=MAX_TERM bytes).
    let mut terminal = [0u8; 4 + MAX_TERM + 64];
    let mut used = 12;
    let tap = match commit {
        None => {
            let (un, amount, currency) = emv_verify::challenge_fields(h);
            terminal[0..4].copy_from_slice(&un);
            terminal[4..10].copy_from_slice(&amount);
            terminal[10..12].copy_from_slice(&currency);
            None
        }
        Some((tap_ai, slot_hashes_ai, term)) => {
            if term.len() > MAX_TERM {
                return Err(ProgramError::InvalidInstructionData);
            }
            let (un, tap_ai) = committed_code(program_id, config_key, tap_ai, slot_hashes_ai, h)?;
            terminal[0..4].copy_from_slice(&un);
            terminal[4..4 + term.len()].copy_from_slice(term);
            used = 4 + term.len();
            Some(tap_ai)
        }
    };
    terminal[used..used + card_data.len()].copy_from_slice(card_data);
    let terminal = &terminal[..used + card_data.len()];

    let mut card = {
        let d = card_ai.try_borrow_data()?;
        let card = EnrolledCard::unpack(&d)?;
        if card.config != *config_key || card.status != CARD_ACTIVE {
            return Err(fail(E_CARD_INACTIVE, "card not enrolled/active in this vault"));
        }
        let pda = Pubkey::create_program_address(&[SEED_CARD, config_key.as_ref(), &card.key_hash, &[card.bump]], program_id)?;
        if pda != *card_ai.key {
            return Err(ProgramError::InvalidSeeds);
        }
        let (modulus, r2) = card.key(&d);
        let v = emv_verify::verify_card_signature_trusted_r2(modulus, r2, signature, terminal).map_err(|e| {
            msg!("card signature INVALID: {:?}", e);
            ProgramError::Custom(err_code(e))
        })?;
        let has_atc = v.dynamic_len >= 3 && v.dynamic_data[0] == VISA_DYNAMIC_FORMAT;
        let mut c = card;
        if has_atc {
            let atc = u16::from_be_bytes([v.dynamic_data[1], v.dynamic_data[2]]) as u32;
            if atc <= c.last_atc {
                msg!("stale ATC {} <= last {} (replay rejected)", atc, c.last_atc);
                return Err(ProgramError::Custom(E_STALE_ATC));
            }
            c.last_atc = atc;
        } else if tap.is_none() {
            // Without a single-use lock the ATC is the only replay guard.
            return Err(fail(E_BAD_DYNAMIC, "unsupported dynamic data (needs 02 || ATC)"));
        }
        c
    };
    card.pack(&mut card_ai.try_borrow_mut_data()?);
    if let Some(tap_ai) = tap {
        tap_ai.try_borrow_mut_data()?[73] = 1; // used: one tap per lock
    }
    msg!("card tap verified (ATC {}{})", card.last_atc, if tap.is_some() { ", locked code" } else { "" });
    Ok(core::mem::take(&mut card.key_hash))
}

/// The 4-byte code for a locked challenge: checks the lock (this wallet, same h, unused, not expired) and finds the
/// first slot after the lock slot in the SlotHashes sysvar (raw account data: u64 count, then (u64 slot, [u8;32] hash)
/// entries, newest first). Error if that slot does not exist yet (tap too early) or is gone (too old).
fn committed_code<'a, 'b>(
    program_id: &Pubkey,
    config_key: &Pubkey,
    tap_ai: &'a AccountInfo<'b>,
    slot_hashes_ai: &AccountInfo,
    h: &[u8; 32],
) -> Result<([u8; 4], &'a AccountInfo<'b>), ProgramError> {
    if tap_ai.owner != program_id || !tap_ai.is_writable {
        return Err(fail(E_BAD_TAP, "not a writable card-vault tap lock"));
    }
    let tc = TapCommit::unpack(&tap_ai.try_borrow_data()?)?;
    let pda = Pubkey::create_program_address(&[SEED_TAP, config_key.as_ref(), &[tc.bump]], program_id)?;
    if pda != *tap_ai.key || tc.config != *config_key {
        return Err(fail(E_BAD_TAP, "tap lock belongs to another wallet"));
    }
    if tc.used {
        return Err(fail(E_BAD_TAP, "tap lock already used; lock again"));
    }
    if tc.h != *h {
        return Err(fail(E_BAD_TAP, "tap lock is for a different payment or action"));
    }
    let slot = Clock::get()?.slot;
    if slot > tc.slot.saturating_add(TAP_MAX_AGE_SLOTS) {
        return Err(fail(E_EXPIRED, "tap lock expired; lock again"));
    }
    if *slot_hashes_ai.key != solana_program::sysvar::slot_hashes::ID {
        return Err(fail(E_BAD_TAP, "not the SlotHashes sysvar"));
    }
    let d = slot_hashes_ai.try_borrow_data()?;
    let (reveal_slot, reveal_hash) = match first_slot_after(&d, tc.slot) {
        Reveal::Found(slot, hash) => (slot, hash),
        Reveal::NotYet => return Err(fail(E_NOT_READY, "the slot after the lock is not produced yet; tap again in a moment")),
        Reveal::Gone => return Err(fail(E_EXPIRED, "tap lock too old for the slot-hash list; lock again")),
    };
    let code = hashv(&[TAP_DOMAIN, config_key.as_ref(), h, &tc.slot.to_le_bytes(), &reveal_slot.to_le_bytes(), &reveal_hash]).to_bytes();
    Ok(([code[0], code[1], code[2], code[3]], tap_ai))
}

pub(crate) enum Reveal {
    Found(u64, [u8; 32]),
    /// No slot after the lock yet (tap too early).
    NotYet,
    /// The list no longer reaches back to the lock (or is malformed): the reveal slot may have been dropped.
    Gone,
}

/// SlotHashes sysvar raw data = u64 count, then (u64 slot, [u8; 32] hash) entries, newest first. Returns the first
/// (lowest) produced slot strictly after `lock_slot`. Skipped slots are simply absent from the list.
pub(crate) fn first_slot_after(d: &[u8], lock_slot: u64) -> Reveal {
    if d.len() < 8 {
        return Reveal::Gone;
    }
    let n = (u64::from_le_bytes(d[0..8].try_into().unwrap()) as usize).min((d.len() - 8) / 40);
    let slot_at = |i: usize| u64::from_le_bytes(d[8 + i * 40..16 + i * 40].try_into().unwrap());
    // Count the entries with slot > lock_slot (they form a prefix); the last of them is the first slot after the lock.
    let (mut lo, mut hi) = (0usize, n);
    while lo < hi {
        let mid = (lo + hi) / 2;
        if slot_at(mid) > lock_slot {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    if lo == 0 {
        return Reveal::NotYet;
    }
    if lo == n {
        // Every kept slot is after the lock: we cannot tell whether an earlier one was dropped, so give up.
        return Reveal::Gone;
    }
    let i = lo - 1;
    Reveal::Found(slot_at(i), d[16 + i * 40..48 + i * 40].try_into().unwrap())
}

#[cfg(test)]
mod tap_tests {
    use super::*;

    fn list(slots: &[u64]) -> Vec<u8> {
        let mut d = (slots.len() as u64).to_le_bytes().to_vec();
        for &s in slots {
            d.extend_from_slice(&s.to_le_bytes());
            d.extend_from_slice(&[s as u8; 32]);
        }
        d
    }

    #[test]
    fn finds_the_first_slot_after_the_lock() {
        let d = list(&[110, 109, 107, 106, 105, 100, 99]); // 108, 104..101 skipped
        assert!(matches!(first_slot_after(&d, 100), Reveal::Found(105, h) if h == [105u8; 32]));
        assert!(matches!(first_slot_after(&d, 105), Reveal::Found(106, _)));
        assert!(matches!(first_slot_after(&d, 107), Reveal::Found(109, _))); // 108 skipped
        assert!(matches!(first_slot_after(&d, 103), Reveal::Found(105, _)));
    }

    #[test]
    fn too_early_and_too_old() {
        let d = list(&[110, 109, 108]);
        assert!(matches!(first_slot_after(&d, 110), Reveal::NotYet));
        assert!(matches!(first_slot_after(&d, 200), Reveal::NotYet));
        assert!(matches!(first_slot_after(&d, 50), Reveal::Gone)); // list no longer reaches back to slot 50
        assert!(matches!(first_slot_after(&[], 1), Reveal::Gone));
        assert!(matches!(first_slot_after(&list(&[]), 1), Reveal::NotYet));
    }
}

// ---- tag 16: CommitTap ("lock, then randomness") --------------------------------------------------------------
// accounts: 0 payer(s,w) 1 config 2 tap lock(w) [tap, config] 3 owner or backup (s) 4 system_program
//           mode 0 only: 5 multisig 6 proposal 7 vault_tx
// data: mode 0 = lock the ApproveWithCard challenge of this proposal (h computed here from the VaultTransaction, so it
//       can sit in the same transaction that creates it) · mode 1 + h[32] = lock an action challenge hash.
// One lock per wallet; a new lock needs the previous one used or TAP_GAP_SLOTS old. Allowed while frozen (unfreeze).

pub fn commit_tap(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let (&mode, rest) = data.split_first().ok_or(ProgramError::InvalidInstructionData)?;
    let ai = &mut accounts.iter();
    let payer = next_account_info(ai)?;
    let config_ai = next_account_info(ai)?;
    let tap_ai = next_account_info(ai)?;
    let signer = next_account_info(ai)?;
    let system_program = next_account_info(ai)?;

    let cfg = load_config(program_id, config_ai)?;
    if !signer.is_signer || !(*signer.key == cfg.owner || (cfg.has_backup() && *signer.key == cfg.backup)) {
        return Err(fail(E_NOT_AUTHORIZED, "only the owner or the backup key can lock a tap"));
    }
    let h: [u8; 32] = match mode {
        0 => {
            if !rest.is_empty() {
                return Err(ProgramError::InvalidInstructionData);
            }
            let multisig = next_account_info(ai)?;
            let proposal = next_account_info(ai)?;
            let vault_tx = next_account_info(ai)?;
            if *multisig.key != cfg.multisig {
                return Err(ProgramError::InvalidArgument);
            }
            let vt = squads_account(vault_tx, &DISC_VAULT_TX)?;
            hashv(&[APPROVE_DOMAIN, multisig.key.as_ref(), proposal.key.as_ref(), &vt]).to_bytes()
        }
        1 => rest.try_into().map_err(|_| ProgramError::InvalidInstructionData)?,
        _ => return Err(ProgramError::InvalidInstructionData),
    };

    let (pda, bump) = Pubkey::find_program_address(&[SEED_TAP, config_ai.key.as_ref()], program_id);
    if pda != *tap_ai.key {
        return Err(ProgramError::InvalidSeeds);
    }
    let slot = Clock::get()?.slot;
    if tap_ai.data_is_empty() {
        create_pda(payer, tap_ai, system_program, program_id, TAP_LEN, &[SEED_TAP, config_ai.key.as_ref(), &[bump]])?;
    } else {
        if tap_ai.owner != program_id {
            return Err(ProgramError::IllegalOwner);
        }
        let prev = TapCommit::unpack(&tap_ai.try_borrow_data()?)?;
        if !prev.used && slot < prev.slot.saturating_add(TAP_GAP_SLOTS) {
            return Err(fail(E_TOO_SOON, "a tap lock is pending; wait a few seconds before locking again"));
        }
    }
    TapCommit { config: *config_ai.key, h, slot, used: false, bump }.pack(&mut tap_ai.try_borrow_mut_data()?);
    msg!("tap locked at slot {}", slot);
    Ok(())
}

/// Reads the factor proofs for a vault action and returns the mask of factors proven.
/// Data: `mask u8` then, if F_CARD, `len|signature len|card_data`, optionally `len|term` (locked-code tap, 0..=32 bytes).
/// Accounts (in this order, only those in the mask): owner (signer), backup (signer), enrolled card (writable),
/// and for a locked-code tap: tap lock (writable), SlotHashes sysvar.
/// A card tap must sign `challenge_fields(sha256(ACTION_DOMAIN || config || purpose))`.
fn read_auth(
    program_id: &Pubkey,
    cfg: &Config,
    config_key: &Pubkey,
    ai: &mut Iter,
    data: &mut &[u8],
    purpose: &[u8],
) -> Result<u8, ProgramError> {
    let (&mask, rest) = data.split_first().ok_or(ProgramError::InvalidInstructionData)?;
    *data = rest;
    if mask == 0 || mask & !(F_OWNER | F_BACKUP | F_CARD) != 0 {
        return Err(fail(E_NOT_AUTHORIZED, "bad factor mask"));
    }
    if mask & F_OWNER != 0 {
        let a = next_account_info(ai)?;
        if !a.is_signer || *a.key != cfg.owner {
            return Err(fail(E_NOT_AUTHORIZED, "owner signature missing"));
        }
    }
    if mask & F_BACKUP != 0 {
        let a = next_account_info(ai)?;
        if !cfg.has_backup() || !a.is_signer || *a.key != cfg.backup {
            return Err(fail(E_NOT_AUTHORIZED, "backup signature missing"));
        }
    }
    if mask & F_CARD != 0 {
        let card_ai = next_account_info(ai)?;
        let sig = take(data)?;
        let card_data = take(data)?;
        let h = hashv(&[ACTION_DOMAIN, config_key.as_ref(), purpose]).to_bytes();
        if data.is_empty() {
            verify_tap(program_id, config_key, card_ai, sig, card_data, &h, None)?;
        } else {
            let term = take(data)?;
            let tap_ai = next_account_info(ai)?;
            let sh_ai = next_account_info(ai)?;
            verify_tap(program_id, config_key, card_ai, sig, card_data, &h, Some((tap_ai, sh_ai, term)))?;
        }
    }
    if !data.is_empty() {
        return Err(ProgramError::InvalidInstructionData);
    }
    Ok(mask)
}

// ---- tag 2: InitConfig ----------------------------------------------------------------------------
// accounts: 0 payer(s,w) 1 config(w) 2 multisig 3 owner(s) 4 system_program
// data: policy [32] · backup [32] (zeros = none)
//
// Sent in the same transaction, after Squads multisig_create_v2. The multisig must be CONTROLLED by our config PDA,
// threshold 2, exactly {owner, cosigner PDA (Vote only)}.

pub fn init_config(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    if data.len() != POLICY_LEN + 32 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let policy = Policy::unpack(&data[..POLICY_LEN])?;
    let backup = Pubkey::new_from_array(data[POLICY_LEN..].try_into().unwrap());
    if !policy_ok(&policy) {
        return Err(fail(E_BAD_PARAMS, "policy values out of range"));
    }

    let ai = &mut accounts.iter();
    let payer = next_account_info(ai)?;
    let config_ai = next_account_info(ai)?;
    let multisig = next_account_info(ai)?;
    let owner = next_account_info(ai)?;
    let system_program = next_account_info(ai)?;

    if !payer.is_signer || !owner.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    let (config_pda, config_bump) = Pubkey::find_program_address(&[SEED_CONFIG, multisig.key.as_ref()], program_id);
    if config_pda != *config_ai.key {
        return Err(ProgramError::InvalidSeeds);
    }
    if !config_ai.data_is_empty() {
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    let (cosigner, cosigner_bump) = Pubkey::find_program_address(&[SEED_COSIGNER, multisig.key.as_ref()], program_id);
    if backup == *owner.key || backup == cosigner {
        return Err(fail(E_BAD_PARAMS, "backup must differ from owner and cosigner"));
    }

    let ms = read_multisig(multisig)?;
    if ms.config_authority != config_pda {
        return Err(fail(E_BAD_MULTISIG, "multisig must be controlled by the card-vault config PDA"));
    }
    if ms.threshold != 2 || ms.member_count != 2 {
        return Err(fail(E_BAD_MEMBERS, "multisig must be 2-of-2"));
    }
    if ms.time_lock != 0 {
        return Err(fail(E_BAD_MULTISIG, "Squads time_lock must be 0 (card-vault applies its own delays)"));
    }
    match (ms.mask_of(owner.key), ms.mask_of(&cosigner)) {
        (Some(_), Some(PERM_VOTE)) => {}
        _ => return Err(fail(E_BAD_MEMBERS, "members must be {owner, cosigner PDA with Vote only}")),
    }

    create_pda(payer, config_ai, system_program, program_id, CONFIG_LEN, &[SEED_CONFIG, multisig.key.as_ref(), &[config_bump]])?;
    let cfg = Config {
        multisig: *multisig.key,
        owner: *owner.key,
        backup,
        cards_active: 0,
        cards_total: 0,
        config_bump,
        cosigner_bump,
        frozen: false,
        frozen_at: 0,
        action_nonce: 0,
        policy,
        freeze_gen: 0,
        control_gen: 0,
        created_at: now()?,
    };
    save_config(&cfg, config_ai)?;
    msg!("vault config initialized for multisig {}", multisig.key);
    Ok(())
}

// ---- tag 3: EnrollCard (first card only) ----------------------------------------------------------
// accounts: 0 payer(s,w) 1 config(w) 2 enrolled_card(w) 3 owner(s) 4 system_program   data: modulus · r2
// Only the very first card of a vault, and only within `enroll_delay` of account creation, is enrolled immediately;
// every later card is a time-locked AddCard (C1). After that window the time-locked path is just as fast.

/// Creates (or re-activates a revoked) EnrolledCard holding the validated key. `expected` = key hash from an AddCard.
#[allow(clippy::too_many_arguments)]
fn create_card<'a>(
    program_id: &Pubkey,
    cfg: &mut Config,
    config_ai: &AccountInfo<'a>,
    card_ai: &AccountInfo<'a>,
    payer: &AccountInfo<'a>,
    system_program: &AccountInfo<'a>,
    modulus: &[u8],
    r2: &[u8],
    expected: Option<&[u8; 32]>,
) -> ProgramResult {
    emv_verify::validate_key(modulus, r2).map_err(|e| {
        msg!("card key rejected: {:?}", e);
        ProgramError::Custom(err_code(e))
    })?;
    let key_hash = hashv(&[modulus]).to_bytes();
    if let Some(x) = expected {
        if *x != key_hash {
            return Err(fail(E_BAD_ACTION, "card key does not match the AddCard key hash"));
        }
    }
    if cfg.cards_active >= MAX_CARDS {
        return Err(fail(E_CARD_LIMIT, "too many active cards"));
    }
    let (pda, bump) = Pubkey::find_program_address(&[SEED_CARD, config_ai.key.as_ref(), &key_hash], program_id);
    if pda != *card_ai.key {
        return Err(ProgramError::InvalidSeeds);
    }
    let last_atc = if card_ai.data_is_empty() {
        let space = card_len(modulus.len());
        create_pda(payer, card_ai, system_program, program_id, space, &[SEED_CARD, config_ai.key.as_ref(), &key_hash, &[bump]])?;
        0
    } else {
        // Re-adding a revoked card keeps its ATC floor (old signatures stay dead).
        if card_ai.owner != program_id {
            return Err(ProgramError::IllegalOwner);
        }
        let old = EnrolledCard::unpack(&card_ai.try_borrow_data()?)?;
        if old.status != CARD_REVOKED || old.config != *config_ai.key {
            return Err(ProgramError::AccountAlreadyInitialized);
        }
        old.last_atc
    };
    let card = EnrolledCard {
        config: *config_ai.key,
        key_hash,
        last_atc,
        status: CARD_ACTIVE,
        bump,
        key_len: modulus.len() as u16,
    };
    let mut d = card_ai.try_borrow_mut_data()?;
    card.pack(&mut d);
    EnrolledCard::write_key(&mut d, modulus, r2);
    cfg.cards_active += 1;
    cfg.cards_total = cfg.cards_total.saturating_add(1);
    msg!("card enrolled ({} active)", cfg.cards_active);
    Ok(())
}

pub fn enroll_first_card(program_id: &Pubkey, accounts: &[AccountInfo], mut data: &[u8]) -> ProgramResult {
    let modulus = take(&mut data)?;
    let r2 = take(&mut data)?;
    if !data.is_empty() {
        return Err(ProgramError::InvalidInstructionData);
    }
    let ai = &mut accounts.iter();
    let payer = next_account_info(ai)?;
    let config_ai = next_account_info(ai)?;
    let card_ai = next_account_info(ai)?;
    let owner = next_account_info(ai)?;
    let system_program = next_account_info(ai)?;

    let mut cfg = load_config(program_id, config_ai)?;
    if !owner.is_signer || *owner.key != cfg.owner {
        return Err(ProgramError::MissingRequiredSignature);
    }
    not_frozen(&cfg)?;
    if cfg.cards_total != 0 {
        return Err(fail(E_CARD_LIMIT, "only the first card enrolls directly; use AddCard (time-locked)"));
    }
    if now()?.saturating_sub(cfg.created_at) > cfg.policy.enroll_delay as i64 {
        return Err(fail(E_EXPIRED, "first-card window passed; use AddCard (time-locked)"));
    }
    create_card(program_id, &mut cfg, config_ai, card_ai, payer, system_program, modulus, r2, None)?;
    save_config(&cfg, config_ai)
}

// ---- tag 4: RevokeCard (instant, two factors) -----------------------------------------------------
// accounts: 0 config(w) 1 enrolled_card(w), then auth accounts   data: auth
// Card-tap purpose: [4] || card || control_gen. Needs two factors (owner, backup, any active card — the card being
// revoked may be one of them). The phone alone uses the time-locked RemoveCard, so a stolen phone cannot strip the
// user's cards (which are their freeze / cancel factors). Allowed while frozen.

fn revoke(cfg: &mut Config, config_key: &Pubkey, card_ai: &AccountInfo, program_id: &Pubkey, expected: Option<&[u8; 32]>) -> ProgramResult {
    if card_ai.owner != program_id {
        return Err(ProgramError::IllegalOwner);
    }
    let mut card = EnrolledCard::unpack(&card_ai.try_borrow_data()?)?;
    if card.config != *config_key {
        return Err(ProgramError::InvalidAccountData);
    }
    if let Some(x) = expected {
        if card.key_hash != *x {
            return Err(fail(E_BAD_ACTION, "card account does not match the RemoveCard key hash"));
        }
    }
    if card.status != CARD_ACTIVE {
        return Err(fail(E_CARD_INACTIVE, "card already revoked"));
    }
    card.status = CARD_REVOKED;
    card.pack(&mut card_ai.try_borrow_mut_data()?);
    cfg.cards_active -= 1;
    cfg.control_gen = cfg.control_gen.wrapping_add(1);
    msg!("card revoked ({} active)", cfg.cards_active);
    Ok(())
}

pub fn revoke_card(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut rest = data;
    let ai = &mut accounts.iter();
    let config_ai = next_account_info(ai)?;
    let card_ai = next_account_info(ai)?;
    let mut cfg = load_config(program_id, config_ai)?;
    let mut purpose = [0u8; 1 + 32 + 4];
    purpose[0] = 4;
    purpose[1..33].copy_from_slice(card_ai.key.as_ref());
    purpose[33..].copy_from_slice(&cfg.control_gen.to_le_bytes());
    let mask = read_auth(program_id, &cfg, config_ai.key, ai, &mut rest, &purpose)?;
    if factor_count(mask) < 2 {
        return Err(fail(E_NOT_AUTHORIZED, "instant revoke needs two factors; the phone alone uses RemoveCard (time-locked)"));
    }
    revoke(&mut cfg, config_ai.key, card_ai, program_id, None)?;
    save_config(&cfg, config_ai)
}

// ---- tag 5: ApproveWithCard -----------------------------------------------------------------------
// accounts: 0 config 1 enrolled_card(w) 2 cosigner(w) 3 squads_program 4 multisig 5 proposal(w) 6 vault_transaction
//           7 payer(s,w) 8 approval(w, PDA [approval, config, proposal]) 9 address_entry (PDA [addr, config, dest], or any
//           account if none) 10 system_program [11 backup(s) — only with FLAG_BACKUP_COSIGN]
//           [then tap lock(w), SlotHashes sysvar — only for a locked-code tap]
// data: flags u8 · len|signature · len|card_data [· len|term (0..=32 bytes after the code) = locked-code tap, see CommitTap]
//
// The vote is cast now ("instant") if: the backup key co-signs (second-device confirm), or the transaction is a simple
// send to an address-book entry, or the user's send_delay is 0. Otherwise a CardApproval records the tap and
// FinalizeApproval votes after send_delay (cancellable meanwhile by any one factor; frozen = blocked).

pub fn approve_with_card(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let (&flags, mut rest) = data.split_first().ok_or(ProgramError::InvalidInstructionData)?;
    if flags & !FLAG_BACKUP_COSIGN != 0 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let signature = take(&mut rest)?;
    let card_data = take(&mut rest)?;
    let term = if rest.is_empty() { None } else { Some(take(&mut rest)?) };
    if !rest.is_empty() {
        return Err(ProgramError::InvalidInstructionData);
    }

    let ai = &mut accounts.iter();
    let config_ai = next_account_info(ai)?;
    let card_ai = next_account_info(ai)?;
    let cosigner = next_account_info(ai)?;
    let squads_program = next_account_info(ai)?;
    let multisig = next_account_info(ai)?;
    let proposal = next_account_info(ai)?;
    let vault_tx = next_account_info(ai)?;
    let payer = next_account_info(ai)?;
    let approval_ai = next_account_info(ai)?;
    let address_ai = next_account_info(ai)?;
    let system_program = next_account_info(ai)?;

    let cfg = load_config(program_id, config_ai)?;
    not_frozen(&cfg)?;
    if *squads_program.key != SQUADS_ID {
        return Err(fail(E_NOT_SQUADS, "not the Squads v4 program"));
    }
    if *multisig.key != cfg.multisig {
        return Err(ProgramError::InvalidArgument);
    }
    if *cosigner.key != cosigner_of(program_id, &cfg.multisig, cfg.cosigner_bump)? {
        return Err(ProgramError::InvalidSeeds);
    }
    let second_device = if flags & FLAG_BACKUP_COSIGN != 0 {
        let b = next_account_info(ai)?;
        if !cfg.has_backup() || !b.is_signer || *b.key != cfg.backup {
            return Err(fail(E_NOT_AUTHORIZED, "backup co-signature missing"));
        }
        true
    } else {
        false
    };

    // The proposal: this multisig, still Active, and fresh (M2).
    let p = read_proposal(proposal)?;
    if p.multisig != cfg.multisig {
        return Err(fail(E_BAD_PROPOSAL, "proposal belongs to another multisig"));
    }
    if p.status != PROPOSAL_ACTIVE {
        return Err(fail(E_BAD_PROPOSAL, "proposal not Active"));
    }
    let t = now()?;
    if t.saturating_sub(p.status_ts) > cfg.policy.proposal_ttl as i64 {
        return Err(fail(E_PROPOSAL_EXPIRED, "proposal older than the card-approval window"));
    }

    // One card decision per proposal: a cancelled (or pending) delayed approval cannot be overridden by another tap.
    let (apr_pda, apr_bump) = Pubkey::find_program_address(&[SEED_APPROVAL, config_ai.key.as_ref(), proposal.key.as_ref()], program_id);
    if apr_pda != *approval_ai.key {
        return Err(ProgramError::InvalidSeeds);
    }
    if !approval_ai.data_is_empty() {
        return Err(fail(E_ALREADY, "this proposal already has a card approval (pending, finalized or cancelled)"));
    }

    let vt = squads_account(vault_tx, &DISC_VAULT_TX)?;
    let send = squads::parse_vault_tx(&vt, &cfg.multisig, p.transaction_index)?;
    // Challenge bound to this proposal AND the exact transaction contents (H2).
    let h = hashv(&[APPROVE_DOMAIN, multisig.key.as_ref(), proposal.key.as_ref(), &vt]).to_bytes();
    let vt_hash = hashv(&[&vt]).to_bytes();
    drop(vt);

    // Locked-code tap: tap lock + SlotHashes follow the (optional) backup account.
    let commit = match term {
        None => None,
        Some(t) => Some((next_account_info(ai)?, next_account_info(ai)?, t)),
    };
    let card_hash = verify_tap(program_id, config_ai.key, card_ai, signature, card_data, &h, commit)?;

    let in_book = match send {
        Some(s) => in_address_book(program_id, config_ai.key, address_ai, &s.destination())?,
        None => false,
    };
    let instant = second_device || in_book || cfg.policy.send_delay == 0;
    describe(&send, in_book, second_device);
    if instant {
        squads::approve(squads_program, multisig, cosigner, proposal, &[SEED_COSIGNER, multisig.key.as_ref(), &[cfg.cosigner_bump]])?;
        msg!("proposal {} approved by card", proposal.key);
        return Ok(());
    }

    create_pda(payer, approval_ai, system_program, program_id, APPROVAL_LEN,
        &[SEED_APPROVAL, config_ai.key.as_ref(), proposal.key.as_ref(), &[apr_bump]])?;
    let ready_at = t + cfg.policy.send_delay as i64;
    let apr = CardApproval {
        config: *config_ai.key,
        proposal: *proposal.key,
        transaction_index: p.transaction_index,
        vt_hash,
        card_hash,
        created_at: t,
        ready_at,
        expires_at: ready_at + cfg.policy.action_window as i64,
        status: APR_PENDING,
        bump: apr_bump,
        freeze_gen: cfg.freeze_gen,
        control_gen: cfg.control_gen,
    };
    apr.pack(&mut approval_ai.try_borrow_mut_data()?);
    msg!("card approval recorded; the vote is cast by FinalizeApproval after {} (cancellable until then)", ready_at);
    Ok(())
}

fn describe(send: &Option<SimpleSend>, in_book: bool, second_device: bool) {
    match send {
        Some(SimpleSend::Sol { to, lamports }) => msg!("send {} lamports to {} (address book: {})", lamports, to, in_book),
        Some(SimpleSend::Token { program, mint, to, amount }) => {
            msg!("send {} of mint {} ({}) to {} (address book: {})", amount, mint, program, to, in_book)
        }
        None => msg!("not a simple send"),
    }
    if second_device {
        msg!("second-device (backup) confirm present");
    }
}

fn in_address_book(program_id: &Pubkey, config_key: &Pubkey, ai: &AccountInfo, dest: &Pubkey) -> Result<bool, ProgramError> {
    if ai.owner != program_id || ai.data_is_empty() {
        return Ok(false);
    }
    let e = match AddressEntry::unpack(&ai.try_borrow_data()?) {
        Ok(e) => e,
        Err(_) => return Ok(false),
    };
    if e.config != *config_key || e.address != *dest {
        return Ok(false);
    }
    let pda = Pubkey::create_program_address(&[SEED_ADDRESS, config_key.as_ref(), dest.as_ref(), &[e.bump]], program_id)?;
    Ok(pda == *ai.key)
}

// ---- tag 6: StartAction ---------------------------------------------------------------------------
// accounts: 0 payer(s,w) 1 config(w) 2 action(w, PDA [action, config, nonce]) 3 system_program, then auth accounts
// data: kind u8 · payload [32] · auth
// Card-tap purpose: [6] || action || kind || payload

pub fn start_action(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    if data.len() < 34 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let kind = data[0];
    let payload: [u8; 32] = data[1..33].try_into().unwrap();
    let mut rest = &data[33..];

    let ai = &mut accounts.iter();
    let payer = next_account_info(ai)?;
    let config_ai = next_account_info(ai)?;
    let action_ai = next_account_info(ai)?;
    let system_program = next_account_info(ai)?;

    let mut cfg = load_config(program_id, config_ai)?;
    let nonce = cfg.action_nonce.to_le_bytes();
    let (pda, bump) = Pubkey::find_program_address(&[SEED_ACTION, config_ai.key.as_ref(), &nonce], program_id);
    if pda != *action_ai.key {
        return Err(ProgramError::InvalidSeeds);
    }
    if !action_ai.data_is_empty() {
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    let mut purpose = [0u8; 1 + 32 + 1 + 32];
    purpose[0] = 6;
    purpose[1..33].copy_from_slice(action_ai.key.as_ref());
    purpose[33] = kind;
    purpose[34..66].copy_from_slice(&payload);
    let mask = read_auth(program_id, &cfg, config_ai.key, ai, &mut rest, &purpose)?;

    let target = Pubkey::new_from_array(payload);
    let cosigner = cosigner_of(program_id, &cfg.multisig, cfg.cosigner_bump)?;
    let has = |f: u8| mask & f == f;
    // "two factors including the phone": owner + (card or backup)
    let owner_plus = has(F_OWNER) && mask & (F_CARD | F_BACKUP) != 0;
    let pol = cfg.policy;
    let (delay, cancellers) = match kind {
        KIND_ADD_CARD => {
            not_frozen(&cfg)?;
            if payload == [0u8; 32] {
                return Err(fail(E_BAD_ACTION, "AddCard needs a card key hash"));
            }
            if cfg.cards_active >= MAX_CARDS {
                return Err(fail(E_CARD_LIMIT, "too many active cards"));
            }
            if owner_plus {
                (pol.enroll_delay, F_OWNER | F_BACKUP | F_CARD)
            } else if PHONE_ALONE_RECOVERY && mask == F_OWNER {
                // DEPRECATED (v5): lost every card and no backup: phone alone, long delay; any card or the backup stops it.
                (pol.long_recovery_delay, F_OWNER | F_BACKUP | F_CARD)
            } else {
                return Err(fail(E_NOT_AUTHORIZED, "AddCard needs the owner plus a card or the recovery key"));
            }
        }
        KIND_SET_BACKUP => {
            not_frozen(&cfg)?;
            if !owner_plus {
                return Err(fail(E_NOT_AUTHORIZED, "SetBackup needs the owner plus a card or the backup"));
            }
            if target == cfg.owner || target == cosigner || (target != Pubkey::default() && target == cfg.backup) {
                return Err(fail(E_BAD_ACTION, "backup must be a new key, not the owner or cosigner"));
            }
            // The backup being replaced may cancel only if it helped start the change (cancel rule).
            let c = F_OWNER | F_CARD | if has(F_BACKUP) { F_BACKUP } else { 0 };
            (pol.recovery_delay, c)
        }
        KIND_REPLACE_OWNER => {
            // Allowed while frozen: this is the recovery path.
            if target == Pubkey::default() || target == cfg.owner || target == cosigner || target == cfg.backup {
                return Err(fail(E_BAD_ACTION, "new owner must be a fresh key"));
            }
            if has(F_CARD | F_BACKUP) {
                // Lost/stolen phone: card + backup. The old phone cannot cancel its own removal.
                (pol.recovery_delay, F_CARD | F_BACKUP)
            } else if has(F_OWNER | F_CARD) {
                // Voluntary move to a new phone.
                (pol.recovery_delay, F_OWNER | F_CARD | F_BACKUP)
            } else if mask == F_BACKUP {
                // Lost phone and card: backup alone, long delay; any surviving factor can stop it.
                (pol.long_recovery_delay, F_OWNER | F_CARD)
            } else {
                return Err(fail(E_NOT_AUTHORIZED, "ReplaceOwner needs card+backup, owner+card, or backup alone"));
            }
        }
        KIND_REMOVE_CARD => {
            // Phone alone (lost card, nothing else to prove with). Two factors use the instant RevokeCard.
            // Any card — including the one being removed — or the backup stops it: a stolen phone cannot strip cards.
            if !PHONE_ALONE_RECOVERY {
                return Err(fail(E_NOT_AUTHORIZED, "phone-alone RemoveCard is disabled (v5); revoke with two factors (RevokeCard)"));
            }
            if mask != F_OWNER || payload == [0u8; 32] {
                return Err(fail(E_NOT_AUTHORIZED, "RemoveCard is the phone-alone path (two factors: use RevokeCard)"));
            }
            (pol.recovery_delay, F_BACKUP | F_CARD)
        }
        KIND_ADD_ADDRESS => {
            not_frozen(&cfg)?;
            if !owner_plus || target == Pubkey::default() {
                return Err(fail(E_NOT_AUTHORIZED, "AddAddress needs the owner plus a card or the backup"));
            }
            (pol.address_delay, F_OWNER | F_BACKUP | F_CARD)
        }
        KIND_SET_POLICY => {
            not_frozen(&cfg)?;
            if !owner_plus {
                return Err(fail(E_NOT_AUTHORIZED, "SetPolicy needs the owner plus a card or the backup"));
            }
            let np = Policy::unpack(&payload)?;
            if !policy_ok(&np) {
                return Err(fail(E_BAD_PARAMS, "policy values out of range"));
            }
            (pol.recovery_delay, F_OWNER | F_BACKUP | F_CARD)
        }
        KIND_UNFREEZE => {
            // Frozen and no second factor left: the phone alone, long delay; any card or the backup stops it.
            if !PHONE_ALONE_RECOVERY {
                return Err(fail(E_NOT_AUTHORIZED, "phone-alone Unfreeze is disabled (v5); unfreeze with two factors"));
            }
            if !cfg.frozen {
                return Err(fail(E_NOT_FROZEN, "vault is not frozen"));
            }
            if mask != F_OWNER || payload != [0u8; 32] {
                return Err(fail(E_NOT_AUTHORIZED, "time-locked Unfreeze is the phone-alone path (two factors: Unfreeze)"));
            }
            (pol.long_recovery_delay, F_BACKUP | F_CARD)
        }
        _ => return Err(fail(E_BAD_ACTION, "unknown action kind")),
    };

    create_pda(payer, action_ai, system_program, program_id, ACTION_LEN, &[SEED_ACTION, config_ai.key.as_ref(), &nonce, &[bump]])?;
    let t = now()?;
    let ready_at = t + delay as i64;
    let act = PendingAction {
        config: *config_ai.key,
        nonce: cfg.action_nonce,
        kind,
        payload,
        starters: mask,
        cancellers,
        created_at: t,
        ready_at,
        expires_at: ready_at + pol.action_window as i64,
        status: ACT_PENDING,
        bump,
        freeze_gen: cfg.freeze_gen,
        control_gen: cfg.control_gen,
    };
    act.pack(&mut action_ai.try_borrow_mut_data()?);
    cfg.action_nonce += 1;
    save_config(&cfg, config_ai)?;
    msg!("action {} kind {} started by factors {:#x}; ready at {}", act.nonce, kind, mask, act.ready_at);
    Ok(())
}

// ---- tag 7: CancelAction --------------------------------------------------------------------------
// accounts: 0 config 1 action(w), then auth accounts   data: auth   Card-tap purpose: [7] || action

pub fn cancel_action(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut rest = data;
    let ai = &mut accounts.iter();
    let config_ai = next_account_info(ai)?;
    let action_ai = next_account_info(ai)?;

    let cfg = load_config(program_id, config_ai)?;
    let mut act = load_action(program_id, config_ai.key, action_ai)?;
    if act.status != ACT_PENDING {
        return Err(fail(E_NOT_PENDING, "action is not pending"));
    }
    let mut purpose = [0u8; 33];
    purpose[0] = 7;
    purpose[1..].copy_from_slice(action_ai.key.as_ref());
    let mask = read_auth(program_id, &cfg, config_ai.key, ai, &mut rest, &purpose)?;
    if mask & act.cancellers == 0 {
        return Err(fail(E_NOT_AUTHORIZED, "these factors may not cancel this action"));
    }
    act.status = ACT_CANCELLED;
    act.pack(&mut action_ai.try_borrow_mut_data()?);
    msg!("action {} cancelled by factors {:#x}", act.nonce, mask);
    Ok(())
}

fn load_action(program_id: &Pubkey, config_key: &Pubkey, ai: &AccountInfo) -> Result<PendingAction, ProgramError> {
    if ai.owner != program_id {
        return Err(ProgramError::IllegalOwner);
    }
    let act = PendingAction::unpack(&ai.try_borrow_data()?)?;
    if act.config != *config_key {
        return Err(ProgramError::InvalidAccountData);
    }
    Ok(act)
}

/// Kinds that are blocked while frozen also die when a Freeze happens after they were started.
fn freeze_gated(kind: u8) -> bool {
    matches!(kind, KIND_ADD_CARD | KIND_SET_BACKUP | KIND_ADD_ADDRESS | KIND_SET_POLICY | KIND_UNFREEZE)
}

/// A pending action that can never execute any more (expired, or superseded by a freeze / a change of control).
fn action_dead(cfg: &Config, act: &PendingAction, t: i64) -> bool {
    t > act.expires_at || act.control_gen != cfg.control_gen || (freeze_gated(act.kind) && act.freeze_gen != cfg.freeze_gen)
}

// ---- tag 8: ExecuteAction (permissionless, after the time-lock, before expiry) --------------------
// accounts: 0 payer(s,w) 1 config(w) 2 action(w) 3 multisig(w) 4 squads_program 5 system_program
//           [6 enrolled_card(w) — AddCard, RemoveCard · address entry(w) — AddAddress]
// data: AddCard: len|modulus len|r2 (the key whose hash the action names) · otherwise empty

pub fn execute_action(program_id: &Pubkey, accounts: &[AccountInfo], mut data: &[u8]) -> ProgramResult {
    let ai = &mut accounts.iter();
    let payer = next_account_info(ai)?;
    let config_ai = next_account_info(ai)?;
    let action_ai = next_account_info(ai)?;
    let multisig = next_account_info(ai)?;
    let squads_program = next_account_info(ai)?;
    let system_program = next_account_info(ai)?;

    let mut cfg = load_config(program_id, config_ai)?;
    let mut act = load_action(program_id, config_ai.key, action_ai)?;
    if act.status != ACT_PENDING {
        return Err(fail(E_NOT_PENDING, "action is not pending"));
    }
    let t = now()?;
    if t < act.ready_at {
        return Err(fail(E_NOT_READY, "time-lock has not passed"));
    }
    if action_dead(&cfg, &act, t) {
        return Err(fail(E_EXPIRED, "action expired or superseded (freeze / change of control since it started)"));
    }
    if !payer.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if act.kind != KIND_ADD_CARD && !data.is_empty() {
        return Err(ProgramError::InvalidInstructionData);
    }
    let target = Pubkey::new_from_array(act.payload);

    match act.kind {
        KIND_ADD_CARD => {
            not_frozen(&cfg)?;
            let card_ai = next_account_info(ai)?;
            let modulus = take(&mut data)?;
            let r2 = take(&mut data)?;
            if !data.is_empty() {
                return Err(ProgramError::InvalidInstructionData);
            }
            create_card(program_id, &mut cfg, config_ai, card_ai, payer, system_program, modulus, r2, Some(&act.payload))?;
        }
        KIND_SET_BACKUP => {
            not_frozen(&cfg)?;
            let cosigner = cosigner_of(program_id, &cfg.multisig, cfg.cosigner_bump)?;
            if target == cfg.owner || target == cosigner {
                return Err(fail(E_BAD_ACTION, "backup must differ from owner and cosigner"));
            }
            cfg.backup = target;
            cfg.control_gen = cfg.control_gen.wrapping_add(1);
            msg!("backup key set to {}", target);
        }
        KIND_REPLACE_OWNER => {
            if *squads_program.key != SQUADS_ID {
                return Err(fail(E_NOT_SQUADS, "not the Squads v4 program"));
            }
            if *multisig.key != cfg.multisig {
                return Err(ProgramError::InvalidArgument);
            }
            if target == cfg.backup || target == cfg.owner {
                return Err(fail(E_BAD_ACTION, "new owner must be a fresh key"));
            }
            let seeds: &[&[u8]] = &[SEED_CONFIG, multisig.key.as_ref(), &[cfg.config_bump]];
            squads::add_member(&target, PERM_ALL, squads_program, multisig, config_ai, payer, system_program, seeds)?;
            squads::remove_member(&cfg.owner, squads_program, multisig, config_ai, payer, system_program, seeds)?;
            msg!("owner replaced: {} -> {}", cfg.owner, target);
            cfg.owner = target;
            cfg.control_gen = cfg.control_gen.wrapping_add(1);
        }
        KIND_REMOVE_CARD => {
            let card_ai = next_account_info(ai)?;
            revoke(&mut cfg, config_ai.key, card_ai, program_id, Some(&act.payload))?;
        }
        KIND_ADD_ADDRESS => {
            not_frozen(&cfg)?;
            let entry_ai = next_account_info(ai)?;
            let (pda, bump) = Pubkey::find_program_address(&[SEED_ADDRESS, config_ai.key.as_ref(), target.as_ref()], program_id);
            if pda != *entry_ai.key {
                return Err(ProgramError::InvalidSeeds);
            }
            if !entry_ai.data_is_empty() {
                return Err(ProgramError::AccountAlreadyInitialized);
            }
            create_pda(payer, entry_ai, system_program, program_id, ADDRESS_LEN, &[SEED_ADDRESS, config_ai.key.as_ref(), target.as_ref(), &[bump]])?;
            AddressEntry { config: *config_ai.key, address: target, bump, added_at: t }.pack(&mut entry_ai.try_borrow_mut_data()?);
            msg!("address book: added {}", target);
        }
        KIND_SET_POLICY => {
            not_frozen(&cfg)?;
            let np = Policy::unpack(&act.payload)?;
            if !policy_ok(&np) {
                return Err(fail(E_BAD_PARAMS, "policy values out of range"));
            }
            cfg.policy = np;
            msg!("policy updated: {:?}", np);
        }
        KIND_UNFREEZE => {
            if !cfg.frozen {
                return Err(fail(E_NOT_FROZEN, "vault is not frozen"));
            }
            cfg.frozen = false;
            msg!("vault unfrozen by time-locked phone-alone action");
        }
        _ => return Err(fail(E_BAD_ACTION, "unknown action kind")),
    }
    // Single-use recovery key (v5): a recovery the backup helped start (new card, new phone) spends it. It was typed into
    // a phone, so the user sets a fresh one afterwards (SetBackup). Pending actions die with the control change.
    if act.starters & F_BACKUP != 0 && matches!(act.kind, KIND_ADD_CARD | KIND_REPLACE_OWNER) && cfg.has_backup() {
        cfg.backup = Pubkey::default();
        cfg.control_gen = cfg.control_gen.wrapping_add(1);
        msg!("recovery key used: cleared (set a new one)");
    }
    act.status = ACT_EXECUTED;
    act.pack(&mut action_ai.try_borrow_mut_data()?);
    save_config(&cfg, config_ai)
}

// ---- tag 9: Freeze (any single factor) ------------------------------------------------------------
// accounts: 0 config(w), then auth accounts   data: auth   Card-tap purpose: [9] || freeze_gen
// Frozen: no card approvals / finalizes, no AddCard/SetBackup/AddAddress/SetPolicy. Everything of those kinds that was
// pending dies (freeze_gen). Still allowed: revoke/remove card, cancels, ReplaceOwner (recovery), unfreeze.

pub fn freeze(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut rest = data;
    let ai = &mut accounts.iter();
    let config_ai = next_account_info(ai)?;
    let mut cfg = load_config(program_id, config_ai)?;
    not_frozen(&cfg)?;
    let mut purpose = [0u8; 5];
    purpose[0] = 9;
    purpose[1..].copy_from_slice(&cfg.freeze_gen.to_le_bytes());
    let mask = read_auth(program_id, &cfg, config_ai.key, ai, &mut rest, &purpose)?;
    cfg.frozen = true;
    cfg.frozen_at = now()?;
    cfg.freeze_gen = cfg.freeze_gen.wrapping_add(1);
    save_config(&cfg, config_ai)?;
    msg!("vault frozen by factors {:#x}", mask);
    Ok(())
}

// ---- tag 10: Unfreeze (owner + card or backup) ----------------------------------------------------
// accounts: 0 config(w), then auth accounts   data: auth   Card-tap purpose: [10] || freeze_gen

pub fn unfreeze(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut rest = data;
    let ai = &mut accounts.iter();
    let config_ai = next_account_info(ai)?;
    let mut cfg = load_config(program_id, config_ai)?;
    if !cfg.frozen {
        return Err(fail(E_NOT_FROZEN, "vault is not frozen"));
    }
    let mut purpose = [0u8; 5];
    purpose[0] = 10;
    purpose[1..].copy_from_slice(&cfg.freeze_gen.to_le_bytes());
    let mask = read_auth(program_id, &cfg, config_ai.key, ai, &mut rest, &purpose)?;
    if mask & F_OWNER == 0 || mask & (F_CARD | F_BACKUP) == 0 {
        return Err(fail(E_NOT_AUTHORIZED, "unfreeze needs the owner plus a card or the backup"));
    }
    cfg.frozen = false;
    save_config(&cfg, config_ai)?;
    msg!("vault unfrozen by factors {:#x}", mask);
    Ok(())
}

// ---- tag 11: FinalizeApproval (permissionless, after send_delay, before expiry) -------------------
// accounts: 0 config 1 approval(w) 2 enrolled_card 3 cosigner(w) 4 squads_program 5 multisig 6 proposal(w) 7 vault_transaction

fn load_approval(program_id: &Pubkey, config_key: &Pubkey, ai: &AccountInfo) -> Result<CardApproval, ProgramError> {
    if ai.owner != program_id {
        return Err(ProgramError::IllegalOwner);
    }
    let a = CardApproval::unpack(&ai.try_borrow_data()?)?;
    if a.config != *config_key {
        return Err(ProgramError::InvalidAccountData);
    }
    Ok(a)
}

fn approval_dead(cfg: &Config, a: &CardApproval, t: i64) -> bool {
    t > a.expires_at || a.control_gen != cfg.control_gen || a.freeze_gen != cfg.freeze_gen
}

pub fn finalize_approval(program_id: &Pubkey, accounts: &[AccountInfo]) -> ProgramResult {
    let ai = &mut accounts.iter();
    let config_ai = next_account_info(ai)?;
    let approval_ai = next_account_info(ai)?;
    let card_ai = next_account_info(ai)?;
    let cosigner = next_account_info(ai)?;
    let squads_program = next_account_info(ai)?;
    let multisig = next_account_info(ai)?;
    let proposal = next_account_info(ai)?;
    let vault_tx = next_account_info(ai)?;

    let cfg = load_config(program_id, config_ai)?;
    not_frozen(&cfg)?;
    let mut apr = load_approval(program_id, config_ai.key, approval_ai)?;
    if apr.status != APR_PENDING {
        return Err(fail(E_NOT_PENDING, "approval is not pending"));
    }
    let t = now()?;
    if t < apr.ready_at {
        return Err(fail(E_NOT_READY, "send delay has not passed"));
    }
    if approval_dead(&cfg, &apr, t) {
        return Err(fail(E_EXPIRED, "approval expired or superseded (freeze / change of control since the tap)"));
    }
    if *squads_program.key != SQUADS_ID {
        return Err(fail(E_NOT_SQUADS, "not the Squads v4 program"));
    }
    if *multisig.key != cfg.multisig || *proposal.key != apr.proposal {
        return Err(ProgramError::InvalidArgument);
    }
    if *cosigner.key != cosigner_of(program_id, &cfg.multisig, cfg.cosigner_bump)? {
        return Err(ProgramError::InvalidSeeds);
    }
    // The card that tapped must still be active (revoking it during the delay kills the approval).
    if card_ai.owner != program_id {
        return Err(ProgramError::IllegalOwner);
    }
    let card = EnrolledCard::unpack(&card_ai.try_borrow_data()?)?;
    let card_pda = Pubkey::create_program_address(&[SEED_CARD, config_ai.key.as_ref(), &apr.card_hash, &[card.bump]], program_id)?;
    if card_pda != *card_ai.key || card.key_hash != apr.card_hash || card.config != *config_ai.key || card.status != CARD_ACTIVE {
        return Err(fail(E_CARD_INACTIVE, "the approving card is no longer active"));
    }
    let p = read_proposal(proposal)?;
    if p.multisig != cfg.multisig || p.transaction_index != apr.transaction_index || p.status != PROPOSAL_ACTIVE {
        return Err(fail(E_BAD_PROPOSAL, "proposal no longer Active"));
    }
    let vt = squads_account(vault_tx, &DISC_VAULT_TX)?;
    if hashv(&[&vt]).to_bytes() != apr.vt_hash {
        return Err(fail(E_BAD_VAULT_TX, "vault transaction differs from the one the card approved"));
    }
    drop(vt);
    squads::approve(squads_program, multisig, cosigner, proposal, &[SEED_COSIGNER, multisig.key.as_ref(), &[cfg.cosigner_bump]])?;
    apr.status = APR_FINALIZED;
    apr.pack(&mut approval_ai.try_borrow_mut_data()?);
    msg!("delayed card approval finalized for proposal {}", proposal.key);
    Ok(())
}

// ---- tag 12: CancelApproval (any single factor) ---------------------------------------------------
// accounts: 0 config 1 approval(w), then auth accounts   data: auth   Card-tap purpose: [12] || approval

pub fn cancel_approval(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut rest = data;
    let ai = &mut accounts.iter();
    let config_ai = next_account_info(ai)?;
    let approval_ai = next_account_info(ai)?;
    let cfg = load_config(program_id, config_ai)?;
    let mut apr = load_approval(program_id, config_ai.key, approval_ai)?;
    if apr.status != APR_PENDING {
        return Err(fail(E_NOT_PENDING, "approval is not pending"));
    }
    let mut purpose = [0u8; 33];
    purpose[0] = 12;
    purpose[1..].copy_from_slice(approval_ai.key.as_ref());
    let mask = read_auth(program_id, &cfg, config_ai.key, ai, &mut rest, &purpose)?;
    apr.status = APR_CANCELLED;
    apr.pack(&mut approval_ai.try_borrow_mut_data()?);
    msg!("delayed card approval cancelled by factors {:#x}", mask);
    Ok(())
}

// ---- tag 13: RemoveAddress (any single factor; instant, protective) -------------------------------
// accounts: 0 config 1 address_entry(w) 2 owner wallet(w, rent destination), then auth accounts   data: auth
// Card-tap purpose: [13] || address_entry

pub fn remove_address(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let mut rest = data;
    let ai = &mut accounts.iter();
    let config_ai = next_account_info(ai)?;
    let entry_ai = next_account_info(ai)?;
    let dest = next_account_info(ai)?;
    let cfg = load_config(program_id, config_ai)?;
    let dest = rent_dest(&cfg, dest)?;
    if entry_ai.owner != program_id {
        return Err(ProgramError::IllegalOwner);
    }
    let e = AddressEntry::unpack(&entry_ai.try_borrow_data()?)?;
    if e.config != *config_ai.key {
        return Err(ProgramError::InvalidAccountData);
    }
    let mut purpose = [0u8; 33];
    purpose[0] = 13;
    purpose[1..].copy_from_slice(entry_ai.key.as_ref());
    let mask = read_auth(program_id, &cfg, config_ai.key, ai, &mut rest, &purpose)?;
    close_account(entry_ai, dest)?;
    msg!("address book: removed {} (factors {:#x})", e.address, mask);
    Ok(())
}

// ---- tag 14: CloseAction (permissionless; rent back to the owner) ---------------------------------
// accounts: 0 config 1 action(w) 2 owner wallet(w). Only finished (executed / cancelled) or dead actions. Action PDAs
// come from an ever-increasing nonce, so a closed address is never reused.

pub fn close_action(program_id: &Pubkey, accounts: &[AccountInfo]) -> ProgramResult {
    let ai = &mut accounts.iter();
    let config_ai = next_account_info(ai)?;
    let action_ai = next_account_info(ai)?;
    let dest = next_account_info(ai)?;
    let cfg = load_config(program_id, config_ai)?;
    let dest = rent_dest(&cfg, dest)?;
    let act = load_action(program_id, config_ai.key, action_ai)?;
    if act.status == ACT_PENDING && !action_dead(&cfg, &act, now()?) {
        return Err(fail(E_NOT_PENDING, "action is still pending"));
    }
    close_account(action_ai, dest)
}

// ---- tag 15: CloseApproval (permissionless; rent back to the owner) -------------------------------
// accounts: 0 config 1 approval(w) 2 owner wallet(w) 3 proposal. Only when the approval is finished or dead AND its
// proposal can no longer be card-approved (not Active / gone / past the approval window) — otherwise closing would let
// a second tap re-approve a proposal the user cancelled.

pub fn close_approval(program_id: &Pubkey, accounts: &[AccountInfo]) -> ProgramResult {
    let ai = &mut accounts.iter();
    let config_ai = next_account_info(ai)?;
    let approval_ai = next_account_info(ai)?;
    let dest = next_account_info(ai)?;
    let proposal = next_account_info(ai)?;
    let cfg = load_config(program_id, config_ai)?;
    let dest = rent_dest(&cfg, dest)?;
    let apr = load_approval(program_id, config_ai.key, approval_ai)?;
    if *proposal.key != apr.proposal {
        return Err(ProgramError::InvalidArgument);
    }
    let t = now()?;
    if apr.status == APR_PENDING && !approval_dead(&cfg, &apr, t) {
        return Err(fail(E_NOT_PENDING, "approval is still pending"));
    }
    let reapprovable = match read_proposal(proposal) {
        Ok(p) => p.status == PROPOSAL_ACTIVE && t.saturating_sub(p.status_ts) <= cfg.policy.proposal_ttl as i64,
        Err(_) => false, // closed / not a proposal any more
    };
    if reapprovable {
        return Err(fail(E_ALREADY, "proposal is still card-approvable; close after it leaves Active or its window"));
    }
    close_account(approval_ai, dest)
}
