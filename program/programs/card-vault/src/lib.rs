//! card-vault: on-chain EMV card verifier + policy engine for a Squads v4 smart account.
//!
//! * tags 0/1  — stateless `VerifyCardSignature`, used by `client/measure.mjs` to measure compute units.
//! * tags 2..15 — the vault. Full reference: `docs/vault-spec.md`; edge cases: `docs/edge-cases.md`.
//!
//! The wallet is a **controlled** Squads multisig (config authority = this program's config PDA), threshold 2,
//! members {phone key (owner), cosigner PDA (Vote only)}. Spending = phone vote + card tap (the program verifies the
//! card's EMV signature over a challenge bound to the exact transaction, then votes as the cosigner PDA). Changes of
//! control (add a card, change the backup key, replace the phone) are `PendingAction`s that wait out a time-lock and
//! can be cancelled by the factors that are not being removed. Any single factor can freeze spending.
//! There are no amount limits: sends to the address book are instant; other sends wait a user-chosen delay
//! (cancellable, then `FinalizeApproval`) unless the backup key co-signs as a second device.
//!
//! History: v2 (2026-11-13) security fixes B0; v3 (2026-11-13) controlled multisig, PendingAction, freeze, recovery;
//! v4 (2026-11-14) card key stored at enroll, address book, delayed approvals + finalize, expiry, generations,
//! two-factor revoke, phone-alone slow paths, account closing.
//! v5 (2026-11-22) phone-alone paths off, single-use recovery key; v5.1 (2026-11-26) "lock, then randomness" taps
//! (CommitTap); v5.2 (2026-12-03) locked taps carry 0..=32 bytes after the code (Mastercard INTERNAL AUTHENTICATE signs
//! the 4-byte code alone).

use solana_program::{
    account_info::AccountInfo, entrypoint, entrypoint::ProgramResult, log::sol_log_compute_units, msg,
    program_error::ProgramError, pubkey, pubkey::Pubkey,
};

mod squads;
mod state;
mod vault;

entrypoint!(process);

/// Squads v4 (same id on devnet and mainnet). Hardcoded: never trust a caller-supplied "Squads" (H1).
pub const SQUADS_ID: Pubkey = pubkey!("SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf");

// Custom error codes 1..=9 come from emv-verify (see err_code); vault errors start at 100.
pub(crate) const E_NOT_SQUADS: u32 = 100;
pub(crate) const E_BAD_MULTISIG: u32 = 101;
pub(crate) const E_BAD_MEMBERS: u32 = 102;
pub(crate) const E_BAD_PARAMS: u32 = 103;
pub(crate) const E_CARD_LIMIT: u32 = 104;
pub(crate) const E_BAD_PROPOSAL: u32 = 105;
pub(crate) const E_PROPOSAL_EXPIRED: u32 = 106;
pub(crate) const E_BAD_VAULT_TX: u32 = 107;
pub(crate) const E_NOT_SIMPLE_SEND: u32 = 108;
pub(crate) const E_STALE_ATC: u32 = 109;
pub(crate) const E_BAD_DYNAMIC: u32 = 110;
pub(crate) const E_CARD_INACTIVE: u32 = 111;
pub(crate) const E_FROZEN: u32 = 112;
pub(crate) const E_NOT_AUTHORIZED: u32 = 113;
pub(crate) const E_NOT_READY: u32 = 114;
pub(crate) const E_NOT_PENDING: u32 = 115;
pub(crate) const E_BAD_ACTION: u32 = 116;
pub(crate) const E_NOT_FROZEN: u32 = 117;
pub(crate) const E_EXPIRED: u32 = 118;
pub(crate) const E_ALREADY: u32 = 119;
pub(crate) const E_TOO_SOON: u32 = 120;
pub(crate) const E_BAD_TAP: u32 = 121;

pub(crate) fn fail(code: u32, why: &str) -> ProgramError {
    msg!("card-vault error {}: {}", code, why);
    ProgramError::Custom(code)
}

pub(crate) fn err_code(e: emv_verify::Error) -> u32 {
    use emv_verify::Error::*;
    match e {
        BadLength => 1,
        ModulusNotSupported => 2,
        SignatureOutOfRange => 3,
        BadR2 => 4,
        BadHeader => 5,
        HashAlgorithmUnsupported => 6,
        BadPadding => 7,
        BadHash => 8,
        BadFormat => 9,
    }
}

/// Reads one u16-LE length-prefixed byte string.
pub(crate) fn take<'a>(data: &mut &'a [u8]) -> Result<&'a [u8], ProgramError> {
    if data.len() < 2 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let n = u16::from_le_bytes([data[0], data[1]]) as usize;
    if data.len() < 2 + n {
        return Err(ProgramError::InvalidInstructionData);
    }
    let (head, tail) = data[2..].split_at(n);
    *data = tail;
    Ok(head)
}

pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let (tag, rest) = data.split_first().ok_or(ProgramError::InvalidInstructionData)?;
    match tag {
        0 | 1 => measure_verify(*tag, rest),
        2 => vault::init_config(program_id, accounts, rest),
        3 => vault::enroll_first_card(program_id, accounts, rest),
        4 => vault::revoke_card(program_id, accounts, rest),
        5 => vault::approve_with_card(program_id, accounts, rest),
        6 => vault::start_action(program_id, accounts, rest),
        7 => vault::cancel_action(program_id, accounts, rest),
        8 => vault::execute_action(program_id, accounts, rest),
        9 => vault::freeze(program_id, accounts, rest),
        10 => vault::unfreeze(program_id, accounts, rest),
        11 => vault::finalize_approval(program_id, accounts),
        12 => vault::cancel_approval(program_id, accounts, rest),
        13 => vault::remove_address(program_id, accounts, rest),
        14 => vault::close_action(program_id, accounts),
        15 => vault::close_approval(program_id, accounts),
        16 => vault::commit_tap(program_id, accounts, rest),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

fn measure_verify(tag: u8, mut rest: &[u8]) -> ProgramResult {
    let modulus = take(&mut rest)?;
    let r2 = take(&mut rest)?;
    let sig = take(&mut rest)?;
    let terminal = take(&mut rest)?;
    sol_log_compute_units();
    let res = if tag == 0 {
        emv_verify::verify_card_signature(modulus, r2, sig, terminal)
    } else {
        emv_verify::verify_card_signature_trusted_r2(modulus, r2, sig, terminal)
    };
    sol_log_compute_units();
    match res {
        Ok(v) => {
            msg!("card signature VALID, format {:#04x}, dyn len {}", v.format, v.dynamic_len);
            Ok(())
        }
        Err(e) => {
            msg!("card signature INVALID: {:?}", e);
            Err(ProgramError::Custom(err_code(e)))
        }
    }
}
