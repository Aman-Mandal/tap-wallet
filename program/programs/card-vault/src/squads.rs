//! Reading Squads v4 accounts (minimal Borsh) and calling Squads (CPI). Layouts from the Squads v4 IDL.

use crate::{fail, SQUADS_ID, E_BAD_VAULT_TX, E_NOT_SIMPLE_SEND, E_NOT_SQUADS};
use solana_program::{
    account_info::AccountInfo,
    entrypoint::ProgramResult,
    instruction::{AccountMeta, Instruction},
    program::invoke_signed,
    program_error::ProgramError,
    pubkey,
    pubkey::Pubkey,
};

const SYSTEM_ID: Pubkey = Pubkey::new_from_array([0u8; 32]);
const TOKEN_ID: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022_ID: Pubkey = pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");

/// Anchor account discriminators (sha256("account:<Name>")[..8]).
const DISC_MULTISIG: [u8; 8] = [224, 116, 121, 186, 68, 161, 79, 236];
const DISC_PROPOSAL: [u8; 8] = [26, 94, 189, 187, 116, 136, 53, 33];
pub const DISC_VAULT_TX: [u8; 8] = [168, 250, 162, 100, 81, 14, 162, 207];
/// Anchor instruction discriminators (sha256("global:<name>")[..8]).
const IX_PROPOSAL_APPROVE: [u8; 8] = [144, 37, 164, 136, 188, 216, 42, 248];
const IX_ADD_MEMBER: [u8; 8] = [1, 219, 215, 108, 184, 229, 214, 8];
const IX_REMOVE_MEMBER: [u8; 8] = [217, 117, 177, 210, 182, 145, 218, 72];

/// Squads `Permissions` mask bits.
pub const PERM_VOTE: u8 = 2;
pub const PERM_ALL: u8 = 7;
/// Squads `ProposalStatus::Active` variant index.
pub const PROPOSAL_ACTIVE: u8 = 1;
pub const MAX_MEMBERS_READ: usize = 4;

pub struct Rd<'a> {
    b: &'a [u8],
    at: usize,
}

impl<'a> Rd<'a> {
    pub fn new(b: &'a [u8]) -> Self {
        Rd { b, at: 0 }
    }
    pub fn bytes(&mut self, n: usize) -> Result<&'a [u8], ProgramError> {
        let end = self.at.checked_add(n).ok_or(ProgramError::InvalidAccountData)?;
        if end > self.b.len() {
            return Err(ProgramError::InvalidAccountData);
        }
        let s = &self.b[self.at..end];
        self.at = end;
        Ok(s)
    }
    pub fn u8(&mut self) -> Result<u8, ProgramError> {
        Ok(self.bytes(1)?[0])
    }
    pub fn u16(&mut self) -> Result<u16, ProgramError> {
        Ok(u16::from_le_bytes(self.bytes(2)?.try_into().unwrap()))
    }
    pub fn u32(&mut self) -> Result<u32, ProgramError> {
        Ok(u32::from_le_bytes(self.bytes(4)?.try_into().unwrap()))
    }
    pub fn u64(&mut self) -> Result<u64, ProgramError> {
        Ok(u64::from_le_bytes(self.bytes(8)?.try_into().unwrap()))
    }
    pub fn i64(&mut self) -> Result<i64, ProgramError> {
        Ok(i64::from_le_bytes(self.bytes(8)?.try_into().unwrap()))
    }
    pub fn key(&mut self) -> Result<Pubkey, ProgramError> {
        Ok(Pubkey::new_from_array(self.bytes(32)?.try_into().unwrap()))
    }
    pub fn vec_u8(&mut self) -> Result<&'a [u8], ProgramError> {
        let n = self.u32()? as usize;
        self.bytes(n)
    }
}

/// Squads account owned by the real Squads program with the expected Anchor discriminator.
pub fn squads_account<'a>(
    ai: &'a AccountInfo,
    disc: &[u8; 8],
) -> Result<core::cell::Ref<'a, &'a mut [u8]>, ProgramError> {
    if *ai.owner != SQUADS_ID {
        return Err(fail(E_NOT_SQUADS, "account not owned by Squads v4"));
    }
    let d = ai.try_borrow_data()?;
    if d.len() < 8 || d[..8] != disc[..] {
        return Err(ProgramError::InvalidAccountData);
    }
    Ok(d)
}

pub struct MultisigView {
    pub config_authority: Pubkey,
    pub threshold: u16,
    pub time_lock: u32,
    pub member_count: u32,
    pub members: [(Pubkey, u8); MAX_MEMBERS_READ],
}

impl MultisigView {
    pub fn mask_of(&self, k: &Pubkey) -> Option<u8> {
        self.members.iter().take(self.member_count.min(MAX_MEMBERS_READ as u32) as usize).find(|m| m.0 == *k).map(|m| m.1)
    }
}

pub fn read_multisig(ai: &AccountInfo) -> Result<MultisigView, ProgramError> {
    let d = squads_account(ai, &DISC_MULTISIG)?;
    let mut r = Rd::new(&d[8..]);
    let _create_key = r.key()?;
    let config_authority = r.key()?;
    let threshold = r.u16()?;
    let time_lock = r.u32()?;
    let _tx_index = r.u64()?;
    let _stale_index = r.u64()?;
    if r.u8()? == 1 {
        let _rent_collector = r.key()?;
    }
    let _bump = r.u8()?;
    let member_count = r.u32()?;
    let mut members = [(Pubkey::default(), 0u8); MAX_MEMBERS_READ];
    for m in members.iter_mut().take(member_count.min(MAX_MEMBERS_READ as u32) as usize) {
        *m = (r.key()?, r.u8()?);
    }
    Ok(MultisigView { config_authority, threshold, time_lock, member_count, members })
}

pub struct ProposalView {
    pub multisig: Pubkey,
    pub transaction_index: u64,
    pub status: u8,
    pub status_ts: i64,
}

pub fn read_proposal(ai: &AccountInfo) -> Result<ProposalView, ProgramError> {
    let d = squads_account(ai, &DISC_PROPOSAL)?;
    let mut r = Rd::new(&d[8..]);
    let multisig = r.key()?;
    let transaction_index = r.u64()?;
    let status = r.u8()?;
    // Every variant except Executing (4) carries an i64 timestamp.
    let status_ts = if status == 4 { 0 } else { r.i64()? };
    Ok(ProposalView { multisig, transaction_index, status, status_ts })
}

/// What a recognised simple send moves (used to look the destination up in the address book).
#[derive(Debug, Clone, Copy)]
pub enum SimpleSend {
    Sol { to: Pubkey, lamports: u64 },
    Token { program: Pubkey, mint: Pubkey, to: Pubkey, amount: u64 },
}

impl SimpleSend {
    pub fn destination(&self) -> Pubkey {
        match self {
            SimpleSend::Sol { to, .. } | SimpleSend::Token { to, .. } => *to,
        }
    }
}

/// Parses a Squads `VaultTransaction` of this multisig at this index.
/// * Rejected outright: another multisig / index (107), address lookup tables (108: their contents can be appended to
///   after the card signed, so the phone could not show the final account list).
/// * `Some(send)` if it is "one plain transfer out of the vault": exactly one instruction, no ephemeral signers, the
///   vault as the only signer, and a System `transfer` or an SPL Token / Token-2022 `transfer_checked` (4 accounts).
/// * `None` for anything else (DeFi, several instructions, unknown programs) — the caller treats it as "must wait".
pub fn parse_vault_tx(d: &[u8], multisig: &Pubkey, index: u64) -> Result<Option<SimpleSend>, ProgramError> {
    let bad = |why| fail(E_BAD_VAULT_TX, why);
    let mut r = Rd::new(&d[8..]);
    if r.key()? != *multisig {
        return Err(bad("vault transaction belongs to another multisig"));
    }
    let _creator = r.key()?;
    if r.u64()? != index {
        return Err(bad("vault transaction index != proposal index"));
    }
    let _bump = r.u8()?;
    let vault_index = r.u8()?;
    let vault_bump = r.u8()?;
    let ephemeral = r.vec_u8()?.len();
    let vault = Pubkey::create_program_address(
        &[b"multisig", multisig.as_ref(), b"vault", &[vault_index], &[vault_bump]],
        &SQUADS_ID,
    )
    .map_err(|_| bad("bad vault bump"))?;

    let num_signers = r.u8()?;
    let _num_writable_signers = r.u8()?;
    let _num_writable_non_signers = r.u8()?;
    let n_keys = r.u32()? as usize;
    let keys = r.bytes(n_keys.checked_mul(32).ok_or(ProgramError::InvalidAccountData)?)?;
    let key = |i: u8| -> Result<Pubkey, ProgramError> {
        let i = i as usize;
        if i >= n_keys {
            return Err(ProgramError::InvalidAccountData);
        }
        Ok(Pubkey::new_from_array(keys[32 * i..32 * i + 32].try_into().unwrap()))
    };
    let n_ix = r.u32()?;
    let mut first: Option<(u8, &[u8], &[u8])> = None;
    for _ in 0..n_ix {
        let program_index = r.u8()?;
        let accs = r.vec_u8()?;
        let data = r.vec_u8()?;
        if first.is_none() {
            first = Some((program_index, accs, data));
        }
    }
    if r.u32()? != 0 {
        return Err(fail(E_NOT_SIMPLE_SEND, "address lookup tables not allowed"));
    }

    let simple = n_ix == 1 && ephemeral == 0 && num_signers == 1 && key(0)? == vault;
    let (program_index, accs, data) = match first {
        Some(f) if simple => f,
        _ => return Ok(None),
    };
    let program = key(program_index)?;
    if program == SYSTEM_ID {
        // SystemInstruction::Transfer = u32 LE 2, then u64 lamports; accounts [from, to].
        if data.len() == 12 && data[..4] == [2, 0, 0, 0] && accs.len() == 2 && key(accs[0])? == vault {
            let lamports = u64::from_le_bytes(data[4..12].try_into().unwrap());
            return Ok(Some(SimpleSend::Sol { to: key(accs[1])?, lamports }));
        }
    } else if program == TOKEN_ID || program == TOKEN_2022_ID {
        // TransferChecked = 12, amount u64, decimals u8; accounts [source, mint, destination, authority].
        if data.len() == 10 && data[0] == 12 && accs.len() == 4 && key(accs[3])? == vault {
            let amount = u64::from_le_bytes(data[1..9].try_into().unwrap());
            return Ok(Some(SimpleSend::Token { program, mint: key(accs[1])?, to: key(accs[2])?, amount }));
        }
    }
    Ok(None)
}

// ---- CPI ------------------------------------------------------------------------------------------

/// `proposal_approve` voted by the cosigner PDA.
pub fn approve<'a>(
    squads: &AccountInfo<'a>,
    multisig: &AccountInfo<'a>,
    cosigner: &AccountInfo<'a>,
    proposal: &AccountInfo<'a>,
    cosigner_seeds: &[&[u8]],
) -> ProgramResult {
    let mut data = IX_PROPOSAL_APPROVE.to_vec();
    data.push(0); // ProposalVoteArgs { memo: None }
    let ix = Instruction {
        program_id: SQUADS_ID,
        accounts: vec![
            AccountMeta::new_readonly(*multisig.key, false),
            AccountMeta::new(*cosigner.key, true),
            AccountMeta::new(*proposal.key, false),
        ],
        data,
    };
    invoke_signed(&ix, &[multisig.clone(), cosigner.clone(), proposal.clone(), squads.clone()], &[cosigner_seeds])
}

/// `multisig_add_member` / `multisig_remove_member`, signed by our config PDA as the controlled multisig's
/// config authority. `payer` pays any realloc rent.
fn member_change<'a>(
    data: Vec<u8>,
    squads: &AccountInfo<'a>,
    multisig: &AccountInfo<'a>,
    config: &AccountInfo<'a>,
    payer: &AccountInfo<'a>,
    system: &AccountInfo<'a>,
    config_seeds: &[&[u8]],
) -> ProgramResult {
    let ix = Instruction {
        program_id: SQUADS_ID,
        accounts: vec![
            AccountMeta::new(*multisig.key, false),
            AccountMeta::new_readonly(*config.key, true),
            AccountMeta::new(*payer.key, true),
            AccountMeta::new_readonly(*system.key, false),
        ],
        data,
    };
    invoke_signed(
        &ix,
        &[multisig.clone(), config.clone(), payer.clone(), system.clone(), squads.clone()],
        &[config_seeds],
    )
}

#[allow(clippy::too_many_arguments)]
pub fn add_member<'a>(
    new: &Pubkey,
    mask: u8,
    squads: &AccountInfo<'a>,
    multisig: &AccountInfo<'a>,
    config: &AccountInfo<'a>,
    payer: &AccountInfo<'a>,
    system: &AccountInfo<'a>,
    config_seeds: &[&[u8]],
) -> ProgramResult {
    let mut data = IX_ADD_MEMBER.to_vec();
    data.extend_from_slice(new.as_ref());
    data.push(mask);
    data.push(0); // memo: None
    member_change(data, squads, multisig, config, payer, system, config_seeds)
}

pub fn remove_member<'a>(
    old: &Pubkey,
    squads: &AccountInfo<'a>,
    multisig: &AccountInfo<'a>,
    config: &AccountInfo<'a>,
    payer: &AccountInfo<'a>,
    system: &AccountInfo<'a>,
    config_seeds: &[&[u8]],
) -> ProgramResult {
    let mut data = IX_REMOVE_MEMBER.to_vec();
    data.extend_from_slice(old.as_ref());
    data.push(0); // memo: None
    member_change(data, squads, multisig, config, payer, system, config_seeds)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Builds VaultTransaction account data like Squads does (disc, multisig, creator, index, bump, vault_index,
    /// vault_bump, ephemeral_signer_bumps, message).
    fn vt(ms: &Pubkey, index: u64, ephemeral: usize, keys: &[Pubkey], num_signers: u8, ixs: &[(u8, Vec<u8>, Vec<u8>)], alts: u32) -> Vec<u8> {
        let (vault, vbump) = Pubkey::find_program_address(&[b"multisig", ms.as_ref(), b"vault", &[0]], &SQUADS_ID);
        let _ = vault;
        let mut d = DISC_VAULT_TX.to_vec();
        d.extend_from_slice(ms.as_ref());
        d.extend_from_slice(Pubkey::new_unique().as_ref());
        d.extend_from_slice(&index.to_le_bytes());
        d.extend_from_slice(&[255, 0, vbump]);
        d.extend_from_slice(&(ephemeral as u32).to_le_bytes());
        d.extend(std::iter::repeat(254u8).take(ephemeral));
        d.extend_from_slice(&[num_signers, 1, 1]);
        d.extend_from_slice(&(keys.len() as u32).to_le_bytes());
        for k in keys {
            d.extend_from_slice(k.as_ref());
        }
        d.extend_from_slice(&(ixs.len() as u32).to_le_bytes());
        for (p, a, data) in ixs {
            d.push(*p);
            d.extend_from_slice(&(a.len() as u32).to_le_bytes());
            d.extend_from_slice(a);
            d.extend_from_slice(&(data.len() as u32).to_le_bytes());
            d.extend_from_slice(data);
        }
        d.extend_from_slice(&alts.to_le_bytes());
        // a real ALT entry would follow; tests only need the count
        d
    }
    fn transfer(l: u64) -> Vec<u8> {
        let mut v = vec![2, 0, 0, 0];
        v.extend_from_slice(&l.to_le_bytes());
        v
    }

    #[test]
    fn parses_sends_and_classifies_others() {
        let ms = Pubkey::new_unique();
        let (vault, _) = Pubkey::find_program_address(&[b"multisig", ms.as_ref(), b"vault", &[0]], &SQUADS_ID);
        let to = Pubkey::new_unique();
        let keys = [vault, to, SYSTEM_ID];
        let one = vt(&ms, 7, 0, &keys, 1, &[(2, vec![0, 1], transfer(5))], 0);
        match parse_vault_tx(&one, &ms, 7).unwrap() {
            Some(SimpleSend::Sol { to: t, lamports }) => assert!(t == to && lamports == 5),
            _ => panic!("simple send not recognised"),
        }
        assert!(parse_vault_tx(&one, &ms, 8).is_err(), "index mismatch");
        assert!(parse_vault_tx(&one, &Pubkey::new_unique(), 7).is_err(), "multisig mismatch");
        let two = vt(&ms, 7, 0, &keys, 1, &[(2, vec![0, 1], transfer(5)), (2, vec![0, 1], transfer(5))], 0);
        assert!(parse_vault_tx(&two, &ms, 7).unwrap().is_none(), "two transfers = not simple (delay path)");
        let eph = vt(&ms, 7, 1, &keys, 1, &[(2, vec![0, 1], transfer(5))], 0);
        assert!(parse_vault_tx(&eph, &ms, 7).unwrap().is_none(), "ephemeral signer = not simple");
        let other = vt(&ms, 7, 0, &[vault, to, Pubkey::new_unique()], 1, &[(2, vec![0, 1], vec![1, 2, 3])], 0);
        assert!(parse_vault_tx(&other, &ms, 7).unwrap().is_none(), "unknown program = not simple");
        let from_other = vt(&ms, 7, 0, &keys, 1, &[(2, vec![1, 0], transfer(5))], 0);
        assert!(parse_vault_tx(&from_other, &ms, 7).unwrap().is_none(), "transfer not from the vault");
        let alt = vt(&ms, 7, 0, &keys, 1, &[(2, vec![0, 1], transfer(5))], 1);
        assert!(parse_vault_tx(&alt, &ms, 7).is_err(), "lookup tables rejected");
        let truncated = &one[..one.len() - 3];
        assert!(parse_vault_tx(truncated, &ms, 7).is_err(), "truncated data rejected");
        let tk = [vault, Pubkey::new_unique(), Pubkey::new_unique(), to, TOKEN_ID];
        let mut tdata = vec![12];
        tdata.extend_from_slice(&9u64.to_le_bytes());
        tdata.push(6);
        let tok = vt(&ms, 7, 0, &tk, 1, &[(4, vec![1, 2, 3, 0], tdata)], 0);
        match parse_vault_tx(&tok, &ms, 7).unwrap() {
            Some(SimpleSend::Token { to: t, amount, .. }) => assert!(t == to && amount == 9),
            _ => panic!("token transfer_checked not recognised"),
        }
    }
}
