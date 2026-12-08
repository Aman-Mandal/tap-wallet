//! Account layouts (hand-packed, little-endian). See `docs/vault-spec.md` (v4).

use solana_program::{program_error::ProgramError, pubkey::Pubkey};

pub const SEED_CONFIG: &[u8] = b"config";
pub const SEED_CARD: &[u8] = b"card";
pub const SEED_COSIGNER: &[u8] = b"cosigner";
pub const SEED_ACTION: &[u8] = b"action";
pub const SEED_ADDRESS: &[u8] = b"addr";
pub const SEED_APPROVAL: &[u8] = b"approval";
pub const SEED_TAP: &[u8] = b"tap";

/// Factor bits (used in auth masks, `starters`, `cancellers`).
pub const F_OWNER: u8 = 1;
pub const F_BACKUP: u8 = 2;
pub const F_CARD: u8 = 4;

pub fn factor_count(mask: u8) -> u32 {
    (mask & (F_OWNER | F_BACKUP | F_CARD)).count_ones()
}

fn key(b: &[u8]) -> Pubkey {
    Pubkey::new_from_array(b.try_into().unwrap())
}
fn u16_(b: &[u8]) -> u16 {
    u16::from_le_bytes(b.try_into().unwrap())
}
fn u32_(b: &[u8]) -> u32 {
    u32::from_le_bytes(b.try_into().unwrap())
}
fn u64_(b: &[u8]) -> u64 {
    u64::from_le_bytes(b.try_into().unwrap())
}
fn i64_(b: &[u8]) -> i64 {
    i64::from_le_bytes(b.try_into().unwrap())
}

// ---- Policy (user-chosen time settings; InitConfig data and the SetPolicy payload) ----------------

pub const POLICY_LEN: usize = 32;

/// All values in seconds. There are no amount limits (decision 3): protection comes from delays the user chooses.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Policy {
    /// Card approvals are accepted only within this many seconds of the proposal becoming Active.
    pub proposal_ttl: u32,
    /// Time-lock for AddCard (two factors) and RemoveCard by the phone alone.
    pub enroll_delay: u32,
    /// Time-lock for SetBackup, SetPolicy and ReplaceOwner started by two factors.
    pub recovery_delay: u32,
    /// Time-lock for single-factor recovery paths: ReplaceOwner by the backup alone, AddCard / Unfreeze by the phone alone.
    pub long_recovery_delay: u32,
    /// Wait before a card approval counts for a send to an address outside the address book, or for any transaction
    /// that is not a simple send. 0 = no wait (the user opts out).
    pub send_delay: u32,
    /// Time-lock for adding an address-book entry.
    pub address_delay: u32,
    /// A ready action / delayed approval must be executed / finalized within this window, or it expires.
    pub action_window: u32,
}

impl Policy {
    pub fn pack(&self, d: &mut [u8]) {
        let v = [
            self.proposal_ttl,
            self.enroll_delay,
            self.recovery_delay,
            self.long_recovery_delay,
            self.send_delay,
            self.address_delay,
            self.action_window,
            0,
        ];
        for (i, x) in v.iter().enumerate() {
            d[4 * i..4 * i + 4].copy_from_slice(&x.to_le_bytes());
        }
    }
    pub fn unpack(d: &[u8]) -> Result<Policy, ProgramError> {
        if d.len() < POLICY_LEN {
            return Err(ProgramError::InvalidInstructionData);
        }
        let u = |i: usize| u32_(&d[4 * i..4 * i + 4]);
        if u(7) != 0 {
            return Err(ProgramError::InvalidInstructionData); // reserved
        }
        Ok(Policy {
            proposal_ttl: u(0),
            enroll_delay: u(1),
            recovery_delay: u(2),
            long_recovery_delay: u(3),
            send_delay: u(4),
            address_delay: u(5),
            action_window: u(6),
        })
    }
}

// ---- Config ---------------------------------------------------------------------------------------

pub const CONFIG_VERSION: u8 = 4;
/// 167 bytes used + 64 reserved (zero) for future fields, so adding a field does not need a realloc/migration.
pub const CONFIG_LEN: usize = 231;

pub struct Config {
    pub multisig: Pubkey,
    /// The phone key (a Squads member with all permissions).
    pub owner: Pubkey,
    /// Optional backup key (all zeros = none). Never a Squads member; a recovery / freeze / second-device factor.
    pub backup: Pubkey,
    pub cards_active: u8,
    /// Cards ever enrolled; the first one may be enrolled without a time-lock.
    pub cards_total: u16,
    pub config_bump: u8,
    pub cosigner_bump: u8,
    pub frozen: bool,
    pub frozen_at: i64,
    pub action_nonce: u64,
    pub policy: Policy,
    /// Bumped by every Freeze. Pending actions (except ReplaceOwner) and delayed approvals from an older generation are
    /// dead: unfreezing never revives something started before the panic button was pressed.
    pub freeze_gen: u32,
    /// Bumped when a factor loses power (owner replaced, backup changed, card revoked). Pending actions and delayed
    /// approvals from an older generation are dead.
    pub control_gen: u32,
    pub created_at: i64,
}

impl Config {
    pub fn has_backup(&self) -> bool {
        self.backup != Pubkey::default()
    }
    pub fn pack(&self, d: &mut [u8]) {
        d[0] = CONFIG_VERSION;
        d[1..33].copy_from_slice(self.multisig.as_ref());
        d[33..65].copy_from_slice(self.owner.as_ref());
        d[65..97].copy_from_slice(self.backup.as_ref());
        d[97] = self.cards_active;
        d[98..100].copy_from_slice(&self.cards_total.to_le_bytes());
        d[100] = self.config_bump;
        d[101] = self.cosigner_bump;
        d[102] = self.frozen as u8;
        d[103..111].copy_from_slice(&self.frozen_at.to_le_bytes());
        d[111..119].copy_from_slice(&self.action_nonce.to_le_bytes());
        self.policy.pack(&mut d[119..151]);
        d[151..155].copy_from_slice(&self.freeze_gen.to_le_bytes());
        d[155..159].copy_from_slice(&self.control_gen.to_le_bytes());
        d[159..167].copy_from_slice(&self.created_at.to_le_bytes());
    }
    pub fn unpack(d: &[u8]) -> Result<Config, ProgramError> {
        if d.len() < CONFIG_LEN || d[0] != CONFIG_VERSION {
            return Err(ProgramError::InvalidAccountData);
        }
        Ok(Config {
            multisig: key(&d[1..33]),
            owner: key(&d[33..65]),
            backup: key(&d[65..97]),
            cards_active: d[97],
            cards_total: u16_(&d[98..100]),
            config_bump: d[100],
            cosigner_bump: d[101],
            frozen: d[102] != 0,
            frozen_at: i64_(&d[103..111]),
            action_nonce: u64_(&d[111..119]),
            policy: Policy::unpack(&d[119..151])?,
            freeze_gen: u32_(&d[151..155]),
            control_gen: u32_(&d[155..159]),
            created_at: i64_(&d[159..167]),
        })
    }
}

// ---- EnrolledCard ---------------------------------------------------------------------------------
// The card's public key (modulus) and its validated R^2 are stored at enrollment (item 8): approvals carry no key
// material and use the cheaper trusted-R^2 path. Revoked cards are never closed, so `last_atc` stays as a replay floor.

pub const CARD_VERSION: u8 = 2;
pub const CARD_HEADER: usize = 73;
pub const CARD_ACTIVE: u8 = 0;
pub const CARD_REVOKED: u8 = 1;

pub fn card_len(key_len: usize) -> usize {
    CARD_HEADER + 2 * key_len
}

pub struct EnrolledCard {
    pub config: Pubkey,
    pub key_hash: [u8; 32],
    pub last_atc: u32,
    pub status: u8,
    pub bump: u8,
    pub key_len: u16,
}

impl EnrolledCard {
    /// Writes the header only (modulus and R^2 are written once by `write_key`).
    pub fn pack(&self, d: &mut [u8]) {
        d[0] = CARD_VERSION;
        d[1..33].copy_from_slice(self.config.as_ref());
        d[33..65].copy_from_slice(&self.key_hash);
        d[65..69].copy_from_slice(&self.last_atc.to_le_bytes());
        d[69] = self.status;
        d[70] = self.bump;
        d[71..73].copy_from_slice(&self.key_len.to_le_bytes());
    }
    pub fn write_key(d: &mut [u8], modulus: &[u8], r2: &[u8]) {
        let n = modulus.len();
        d[CARD_HEADER..CARD_HEADER + n].copy_from_slice(modulus);
        d[CARD_HEADER + n..CARD_HEADER + 2 * n].copy_from_slice(r2);
    }
    pub fn unpack(d: &[u8]) -> Result<EnrolledCard, ProgramError> {
        if d.len() < CARD_HEADER || d[0] != CARD_VERSION {
            return Err(ProgramError::InvalidAccountData);
        }
        let key_len = u16_(&d[71..73]);
        if d.len() < card_len(key_len as usize) {
            return Err(ProgramError::InvalidAccountData);
        }
        Ok(EnrolledCard {
            config: key(&d[1..33]),
            key_hash: d[33..65].try_into().unwrap(),
            last_atc: u32_(&d[65..69]),
            status: d[69],
            bump: d[70],
            key_len,
        })
    }
    /// (modulus, r2) slices of a card account's data.
    pub fn key<'a>(&self, d: &'a [u8]) -> (&'a [u8], &'a [u8]) {
        let n = self.key_len as usize;
        (&d[CARD_HEADER..CARD_HEADER + n], &d[CARD_HEADER + n..CARD_HEADER + 2 * n])
    }
}

// ---- PendingAction --------------------------------------------------------------------------------

pub const ACTION_VERSION: u8 = 2;
pub const ACTION_LEN: usize = 110;
pub const KIND_ADD_CARD: u8 = 1;
pub const KIND_SET_BACKUP: u8 = 2;
pub const KIND_REPLACE_OWNER: u8 = 3;
pub const KIND_REMOVE_CARD: u8 = 4;
pub const KIND_ADD_ADDRESS: u8 = 5;
pub const KIND_SET_POLICY: u8 = 6;
pub const KIND_UNFREEZE: u8 = 7;
pub const ACT_PENDING: u8 = 0;
pub const ACT_EXECUTED: u8 = 1;
pub const ACT_CANCELLED: u8 = 2;

pub struct PendingAction {
    pub config: Pubkey,
    pub nonce: u64,
    pub kind: u8,
    /// AddCard / RemoveCard: card key hash · SetBackup: new backup key (zeros = remove) · ReplaceOwner: new phone key ·
    /// AddAddress: the address · SetPolicy: packed Policy · Unfreeze: zeros.
    pub payload: [u8; 32],
    /// Factors that started it.
    pub starters: u8,
    /// Factors allowed to cancel it (any one suffices).
    pub cancellers: u8,
    pub created_at: i64,
    pub ready_at: i64,
    /// Not executable after this (ready_at + action_window at start time).
    pub expires_at: i64,
    pub status: u8,
    pub bump: u8,
    pub freeze_gen: u32,
    pub control_gen: u32,
}

impl PendingAction {
    pub fn pack(&self, d: &mut [u8]) {
        d[0] = ACTION_VERSION;
        d[1..33].copy_from_slice(self.config.as_ref());
        d[33..41].copy_from_slice(&self.nonce.to_le_bytes());
        d[41] = self.kind;
        d[42..74].copy_from_slice(&self.payload);
        d[74] = self.starters;
        d[75] = self.cancellers;
        d[76..84].copy_from_slice(&self.created_at.to_le_bytes());
        d[84..92].copy_from_slice(&self.ready_at.to_le_bytes());
        d[92..100].copy_from_slice(&self.expires_at.to_le_bytes());
        d[100] = self.status;
        d[101] = self.bump;
        d[102..106].copy_from_slice(&self.freeze_gen.to_le_bytes());
        d[106..110].copy_from_slice(&self.control_gen.to_le_bytes());
    }
    pub fn unpack(d: &[u8]) -> Result<PendingAction, ProgramError> {
        if d.len() < ACTION_LEN || d[0] != ACTION_VERSION {
            return Err(ProgramError::InvalidAccountData);
        }
        Ok(PendingAction {
            config: key(&d[1..33]),
            nonce: u64_(&d[33..41]),
            kind: d[41],
            payload: d[42..74].try_into().unwrap(),
            starters: d[74],
            cancellers: d[75],
            created_at: i64_(&d[76..84]),
            ready_at: i64_(&d[84..92]),
            expires_at: i64_(&d[92..100]),
            status: d[100],
            bump: d[101],
            freeze_gen: u32_(&d[102..106]),
            control_gen: u32_(&d[106..110]),
        })
    }
}

// ---- AddressEntry (address book) ------------------------------------------------------------------
// PDA [addr, config, address]. Existence = the address is in the book. For token sends the address is the destination
// token account (what the transfer_checked instruction names), not the wallet that owns it.

pub const ADDRESS_VERSION: u8 = 1;
pub const ADDRESS_LEN: usize = 74;

pub struct AddressEntry {
    pub config: Pubkey,
    pub address: Pubkey,
    pub bump: u8,
    pub added_at: i64,
}

impl AddressEntry {
    pub fn pack(&self, d: &mut [u8]) {
        d[0] = ADDRESS_VERSION;
        d[1..33].copy_from_slice(self.config.as_ref());
        d[33..65].copy_from_slice(self.address.as_ref());
        d[65] = self.bump;
        d[66..74].copy_from_slice(&self.added_at.to_le_bytes());
    }
    pub fn unpack(d: &[u8]) -> Result<AddressEntry, ProgramError> {
        if d.len() < ADDRESS_LEN || d[0] != ADDRESS_VERSION {
            return Err(ProgramError::InvalidAccountData);
        }
        Ok(AddressEntry { config: key(&d[1..33]), address: key(&d[33..65]), bump: d[65], added_at: i64_(&d[66..74]) })
    }
}

// ---- TapCommit (lock, then randomness) ----------------------------------------------------------
// PDA [tap, config], one per wallet, reused. For cards that sign only a 4-byte unpredictable number (e.g. Visa cards
// that approve offline only at amount 0 and put the signature in a record; Mastercard later): `CommitTap` LOCKS the
// exact challenge hash `h` (the same h the tap must be bound to) at slot `slot`; the 4-byte code the card signs is then
// sha256(TAP_DOMAIN || config || h || slot || reveal_slot || hash(reveal_slot))[..4], where reveal_slot is the first
// slot AFTER `slot` (unknown when locking). Single use; see vault.rs `commit_tap` / `verify_tap`.

pub const TAP_VERSION: u8 = 1;
pub const TAP_LEN: usize = 75;

pub struct TapCommit {
    pub config: Pubkey,
    pub h: [u8; 32],
    pub slot: u64,
    pub used: bool,
    pub bump: u8,
}

impl TapCommit {
    pub fn pack(&self, d: &mut [u8]) {
        d[0] = TAP_VERSION;
        d[1..33].copy_from_slice(self.config.as_ref());
        d[33..65].copy_from_slice(&self.h);
        d[65..73].copy_from_slice(&self.slot.to_le_bytes());
        d[73] = self.used as u8;
        d[74] = self.bump;
    }
    pub fn unpack(d: &[u8]) -> Result<TapCommit, ProgramError> {
        if d.len() < TAP_LEN || d[0] != TAP_VERSION {
            return Err(ProgramError::InvalidAccountData);
        }
        Ok(TapCommit { config: key(&d[1..33]), h: d[33..65].try_into().unwrap(), slot: u64_(&d[65..73]), used: d[73] != 0, bump: d[74] })
    }
}

// ---- CardApproval (delayed card vote) -------------------------------------------------------------
// PDA [approval, config, proposal]. Created by ApproveWithCard when the send must wait; FinalizeApproval casts the
// cosigner vote after `ready_at`. One per proposal, ever (kept until the proposal can no longer be card-approved).

pub const APPROVAL_VERSION: u8 = 1;
pub const APPROVAL_LEN: usize = 171;
pub const APR_PENDING: u8 = 0;
pub const APR_FINALIZED: u8 = 1;
pub const APR_CANCELLED: u8 = 2;

pub struct CardApproval {
    pub config: Pubkey,
    pub proposal: Pubkey,
    pub transaction_index: u64,
    /// sha256 of the VaultTransaction account data at approval time.
    pub vt_hash: [u8; 32],
    /// The card that tapped (must still be active at finalize).
    pub card_hash: [u8; 32],
    pub created_at: i64,
    pub ready_at: i64,
    pub expires_at: i64,
    pub status: u8,
    pub bump: u8,
    pub freeze_gen: u32,
    pub control_gen: u32,
}

impl CardApproval {
    pub fn pack(&self, d: &mut [u8]) {
        d[0] = APPROVAL_VERSION;
        d[1..33].copy_from_slice(self.config.as_ref());
        d[33..65].copy_from_slice(self.proposal.as_ref());
        d[65..73].copy_from_slice(&self.transaction_index.to_le_bytes());
        d[73..105].copy_from_slice(&self.vt_hash);
        d[105..137].copy_from_slice(&self.card_hash);
        d[137..145].copy_from_slice(&self.created_at.to_le_bytes());
        d[145..153].copy_from_slice(&self.ready_at.to_le_bytes());
        d[153..161].copy_from_slice(&self.expires_at.to_le_bytes());
        d[161] = self.status;
        d[162] = self.bump;
        d[163..167].copy_from_slice(&self.freeze_gen.to_le_bytes());
        d[167..171].copy_from_slice(&self.control_gen.to_le_bytes());
    }
    pub fn unpack(d: &[u8]) -> Result<CardApproval, ProgramError> {
        if d.len() < APPROVAL_LEN || d[0] != APPROVAL_VERSION {
            return Err(ProgramError::InvalidAccountData);
        }
        Ok(CardApproval {
            config: key(&d[1..33]),
            proposal: key(&d[33..65]),
            transaction_index: u64_(&d[65..73]),
            vt_hash: d[73..105].try_into().unwrap(),
            card_hash: d[105..137].try_into().unwrap(),
            created_at: i64_(&d[137..145]),
            ready_at: i64_(&d[145..153]),
            expires_at: i64_(&d[153..161]),
            status: d[161],
            bump: d[162],
            freeze_gen: u32_(&d[163..167]),
            control_gen: u32_(&d[167..171]),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_roundtrip_fits() {
        let p = Policy { proposal_ttl: 1, enroll_delay: 2, recovery_delay: 3, long_recovery_delay: 4, send_delay: 5, address_delay: 6, action_window: 7 };
        let c = Config {
            multisig: Pubkey::new_unique(), owner: Pubkey::new_unique(), backup: Pubkey::new_unique(), cards_active: 2,
            cards_total: 3, config_bump: 9, cosigner_bump: 8, frozen: true, frozen_at: -5, action_nonce: 77, policy: p,
            freeze_gen: 11, control_gen: 12, created_at: 13,
        };
        let mut d = [0u8; CONFIG_LEN];
        c.pack(&mut d);
        let u = Config::unpack(&d).unwrap();
        assert_eq!((u.owner, u.backup, u.policy, u.freeze_gen, u.control_gen, u.created_at), (c.owner, c.backup, p, 11, 12, 13));
        assert!(d[167..].iter().all(|&b| b == 0), "reserved bytes untouched");
    }

    #[test]
    fn other_roundtrips() {
        let a = PendingAction { config: Pubkey::new_unique(), nonce: 5, kind: 6, payload: [7; 32], starters: 5, cancellers: 7,
            created_at: 1, ready_at: 2, expires_at: 3, status: 0, bump: 254, freeze_gen: 4, control_gen: 9 };
        let mut d = [0u8; ACTION_LEN];
        a.pack(&mut d);
        let u = PendingAction::unpack(&d).unwrap();
        assert_eq!((u.expires_at, u.bump, u.freeze_gen, u.control_gen), (3, 254, 4, 9));
        let ap = CardApproval { config: Pubkey::new_unique(), proposal: Pubkey::new_unique(), transaction_index: 3, vt_hash: [1; 32],
            card_hash: [2; 32], created_at: 4, ready_at: 5, expires_at: 6, status: 2, bump: 7, freeze_gen: 8, control_gen: 10 };
        let mut d = [0u8; APPROVAL_LEN];
        ap.pack(&mut d);
        let u = CardApproval::unpack(&d).unwrap();
        assert_eq!((u.card_hash, u.expires_at, u.status, u.control_gen), ([2; 32], 6, 2, 10));
        let mut pol = [0u8; 32];
        pol[28] = 1;
        assert!(Policy::unpack(&pol).is_err(), "reserved policy word must be zero");
    }
}
