//! Verifies the dynamic signature an EMV bank card produces (fDDA / DDA, RSA with exponent 3 and SHA-1)
//! without heap allocation, so it can run inside a Solana program.
//!
//! What it checks (EMV Book 2, "dynamic signature"):
//!   m = signature^3 mod n                       (card public key n, exponent 3)
//!   m = 6A | format | hash_alg | LDD | dynamic data (LDD bytes) | BB..BB padding | SHA1 hash (20) | BC
//!   hash == SHA1( m[1 .. len-21] || terminal_data )
//! `terminal_data` is whatever the reader sent that the card folds into the hash. For Mastercard that is the
//! 4-byte unpredictable number; for Visa fDDA it is UN(4) | amount(6) | currency(2) | card-auth-related-data(9F69).
//!
//! The big-number work is Montgomery multiplication on 32-bit limbs (SBF has no native 64x64->128 multiply).
//! Callers supply R^2 mod n (public, derivable from n off-chain); it is validated here at the cost of one extra
//! Montgomery multiplication, so a wrong or malicious R^2 can never make a bad signature pass.
#![no_std]

mod sha1;
pub use sha1::Sha1;

/// Largest supported modulus: 48 limbs = 1536 bits (Visa/Mastercard card keys seen so far are 1024-1152 bits).
pub const MAX_LIMBS: usize = 48;
pub const MAX_BYTES: usize = MAX_LIMBS * 4;
/// Accepted format bytes of signed dynamic data: 0x05 = EMV Book 2 Signed Dynamic Application Data (DDA / CDA,
/// e.g. Mastercard INTERNAL AUTHENTICATE); 0x95 = Visa fDDA (what our Visa cards / mock return in GPO).
/// Anything else (e.g. 0x02/0x04 certificate formats) is rejected.
pub const SDAD_FORMATS: [u8; 2] = [0x05, 0x95];

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Error {
    /// modulus length must be a multiple of 4 bytes, between 32 and 192 bytes
    BadLength,
    /// modulus must be odd and have its top bit set
    ModulusNotSupported,
    SignatureOutOfRange,
    BadR2,
    BadHeader,
    HashAlgorithmUnsupported,
    BadPadding,
    BadHash,
    /// Signed data format byte is not one of SDAD_FORMATS.
    BadFormat,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Verified {
    pub format: u8,
    pub dynamic_len: u8,
    /// first 32 bytes of the card's dynamic data (for Visa this holds the card's counter, for Mastercard 8 random bytes)
    pub dynamic_data: [u8; 32],
}

#[cfg(feature = "count")]
pub static STEPS: core::sync::atomic::AtomicU64 = core::sync::atomic::AtomicU64::new(0);

#[inline(always)]
fn count(_n: u64) {
    #[cfg(feature = "count")]
    STEPS.fetch_add(_n, core::sync::atomic::Ordering::Relaxed);
}

fn load_be(bytes: &[u8], out: &mut [u32; MAX_LIMBS]) -> usize {
    let k = bytes.len() / 4;
    for i in 0..k {
        let off = bytes.len() - 4 * (i + 1);
        out[i] = u32::from_be_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]]);
    }
    k
}

fn store_be(limbs: &[u32; MAX_LIMBS], k: usize, out: &mut [u8]) {
    for i in 0..k {
        let off = out.len() - 4 * (i + 1);
        out[off..off + 4].copy_from_slice(&limbs[i].to_be_bytes());
    }
}

/// returns -1, 0, 1
fn cmp(a: &[u32; MAX_LIMBS], b: &[u32; MAX_LIMBS], k: usize) -> i32 {
    for i in (0..k).rev() {
        if a[i] != b[i] {
            return if a[i] > b[i] { 1 } else { -1 };
        }
    }
    0
}

fn sub_assign(a: &mut [u32; MAX_LIMBS], b: &[u32; MAX_LIMBS], k: usize) {
    let mut borrow = 0i64;
    for i in 0..k {
        let d = a[i] as i64 - b[i] as i64 - borrow;
        a[i] = d as u32;
        borrow = if d < 0 { 1 } else { 0 };
    }
}

/// -n^{-1} mod 2^32 for odd n0
fn neg_inv32(n0: u32) -> u32 {
    let mut x = n0; // correct to 3 bits for odd n0
    for _ in 0..5 {
        x = x.wrapping_mul(2u32.wrapping_sub(n0.wrapping_mul(x)));
    }
    x.wrapping_neg()
}

/// Montgomery product a*b*R^-1 mod n (CIOS). Inputs must be < n; output < n.
fn mont_mul(
    a: &[u32; MAX_LIMBS],
    b: &[u32; MAX_LIMBS],
    n: &[u32; MAX_LIMBS],
    n0inv: u32,
    k: usize,
    out: &mut [u32; MAX_LIMBS],
) {
    let mut t = [0u32; MAX_LIMBS + 2];
    for i in 0..k {
        let bi = b[i] as u64;
        let mut carry = 0u64;
        for j in 0..k {
            let tmp = t[j] as u64 + a[j] as u64 * bi + carry;
            t[j] = tmp as u32;
            carry = tmp >> 32;
        }
        let tmp = t[k] as u64 + carry;
        t[k] = tmp as u32;
        t[k + 1] = (tmp >> 32) as u32;

        let m = t[0].wrapping_mul(n0inv) as u64;
        let tmp = t[0] as u64 + m * n[0] as u64;
        let mut carry = tmp >> 32;
        for j in 1..k {
            let tmp = t[j] as u64 + m * n[j] as u64 + carry;
            t[j - 1] = tmp as u32;
            carry = tmp >> 32;
        }
        let tmp = t[k] as u64 + carry;
        t[k - 1] = tmp as u32;
        t[k] = t[k + 1] + (tmp >> 32) as u32;
        count(2 * k as u64);
    }
    for i in 0..k {
        out[i] = t[i];
    }
    for i in k..MAX_LIMBS {
        out[i] = 0;
    }
    if t[k] != 0 || cmp(out, n, k) >= 0 {
        sub_assign(out, n, k);
    }
}

/// Verify a card dynamic signature. `r2` is R^2 mod n with R = 2^(32*limbs), big-endian, same length as `modulus`.
/// R^2 is validated on every call (one extra Montgomery multiplication, about 20% of the cost).
pub fn verify_card_signature(
    modulus: &[u8],
    r2: &[u8],
    signature: &[u8],
    terminal_data: &[u8],
) -> Result<Verified, Error> {
    verify_inner(modulus, r2, signature, terminal_data, true)
}

/// Same, but trusts `r2` without checking it. Only use with an R^2 that was already validated by
/// `verify_card_signature` when the card key was enrolled and is stored by the program itself.
pub fn verify_card_signature_trusted_r2(
    modulus: &[u8],
    r2: &[u8],
    signature: &[u8],
    terminal_data: &[u8],
) -> Result<Verified, Error> {
    verify_inner(modulus, r2, signature, terminal_data, false)
}

/// Checks a card public key once, at enrollment: supported modulus (length, odd, top bit set) and a correct
/// R^2 mod n. After this, `verify_card_signature_trusted_r2` may be used with the stored (modulus, r2) pair.
pub fn validate_key(modulus: &[u8], r2: &[u8]) -> Result<(), Error> {
    let len = modulus.len();
    if len % 4 != 0 || len < 32 || len > MAX_BYTES || r2.len() != len {
        return Err(Error::BadLength);
    }
    let mut n = [0u32; MAX_LIMBS];
    let mut r2l = [0u32; MAX_LIMBS];
    let k = load_be(modulus, &mut n);
    load_be(r2, &mut r2l);
    check_modulus_and_r2(&n, &r2l, k, true)
}

fn check_modulus_and_r2(n: &[u32; MAX_LIMBS], r2l: &[u32; MAX_LIMBS], k: usize, validate_r2: bool) -> Result<(), Error> {
    if n[0] & 1 == 0 || n[k - 1] >> 31 == 0 {
        return Err(Error::ModulusNotSupported);
    }
    if cmp(r2l, n, k) >= 0 {
        return Err(Error::BadR2);
    }
    // Validate R2: montmul(R2, 1) = R2 / R must equal R mod n. Because the top bit of n is set, R mod n = R - n,
    // which as k limbs is the two's complement negation of n.
    if validate_r2 {
        let mut one = [0u32; MAX_LIMBS];
        one[0] = 1;
        let mut x = [0u32; MAX_LIMBS];
        mont_mul(r2l, &one, n, neg_inv32(n[0]), k, &mut x);
        let mut r_mod_n = [0u32; MAX_LIMBS];
        let mut borrow = 0i64;
        for i in 0..k {
            let d = 0i64 - n[i] as i64 - borrow;
            r_mod_n[i] = d as u32;
            borrow = if d < 0 { 1 } else { 0 };
        }
        if cmp(&x, &r_mod_n, k) != 0 {
            return Err(Error::BadR2);
        }
    }
    Ok(())
}

fn verify_inner(
    modulus: &[u8],
    r2: &[u8],
    signature: &[u8],
    terminal_data: &[u8],
    validate_r2: bool,
) -> Result<Verified, Error> {
    let len = modulus.len();
    if len % 4 != 0 || len < 32 || len > MAX_BYTES || r2.len() != len || signature.len() != len {
        return Err(Error::BadLength);
    }
    let mut n = [0u32; MAX_LIMBS];
    let mut r2l = [0u32; MAX_LIMBS];
    let mut s = [0u32; MAX_LIMBS];
    let k = load_be(modulus, &mut n);
    load_be(r2, &mut r2l);
    load_be(signature, &mut s);

    if n[0] & 1 == 0 || n[k - 1] >> 31 == 0 {
        return Err(Error::ModulusNotSupported);
    }
    if cmp(&s, &n, k) >= 0 {
        return Err(Error::SignatureOutOfRange);
    }
    check_modulus_and_r2(&n, &r2l, k, validate_r2)?;
    let n0inv = neg_inv32(n[0]);

    let mut one = [0u32; MAX_LIMBS];
    one[0] = 1;

    // m = s^3 mod n via Montgomery form
    let mut a = [0u32; MAX_LIMBS];
    let mut b = [0u32; MAX_LIMBS];
    let mut c = [0u32; MAX_LIMBS];
    mont_mul(&s, &r2l, &n, n0inv, k, &mut a); // sR
    mont_mul(&a, &a, &n, n0inv, k, &mut b); // s^2 R
    mont_mul(&b, &a, &n, n0inv, k, &mut c); // s^3 R
    mont_mul(&c, &one, &n, n0inv, k, &mut b); // s^3

    let mut m = [0u8; MAX_BYTES];
    store_be(&b, k, &mut m[..len]);
    let m = &m[..len];

    if m[0] != 0x6A || m[len - 1] != 0xBC {
        return Err(Error::BadHeader);
    }
    if !SDAD_FORMATS.contains(&m[1]) {
        return Err(Error::BadFormat);
    }
    if m[2] != 0x01 {
        return Err(Error::HashAlgorithmUnsupported);
    }
    let ldd = m[3] as usize;
    if 4 + ldd > len - 21 {
        return Err(Error::BadHeader);
    }
    if m[4 + ldd..len - 21].iter().any(|&p| p != 0xBB) {
        return Err(Error::BadPadding);
    }
    let mut h = Sha1::new();
    h.update(&m[1..len - 21]);
    h.update(terminal_data);
    if h.finalize()[..] != m[len - 21..len - 1] {
        return Err(Error::BadHash);
    }
    let mut dynamic_data = [0u8; 32];
    let take = core::cmp::min(ldd, 32);
    dynamic_data[..take].copy_from_slice(&m[4..4 + take]);
    Ok(Verified { format: m[1], dynamic_len: ldd as u8, dynamic_data })
}

/// Split a 32-byte transaction hash into the three reader-chosen fields a Visa card folds into its signature:
/// unpredictable number (4), amount (6), currency (2). 12 bytes of the hash are committed to.
pub fn challenge_fields(tx_hash: &[u8; 32]) -> ([u8; 4], [u8; 6], [u8; 2]) {
    // Real Visa cards (2 of 3 tested) reject raw bytes in the amount and
    // currency fields (SW 6A80): they only accept valid BCD digits. So we
    // derive decimal digits: 39 bits -> 12 digits (2^39 < 10^12) and
    // 13 bits -> 4 digits (2^13 < 10^4). Total binding: 32 + 39 + 13 = 84 bits.
    let mut un = [0u8; 4];
    un.copy_from_slice(&tx_hash[0..4]);
    let mut a = [0u8; 8];
    a.copy_from_slice(&tx_hash[4..12]);
    let amount_val = u64::from_be_bytes(a) & ((1u64 << 39) - 1);
    let cur_val = (u16::from_be_bytes([tx_hash[12], tx_hash[13]]) & 0x1FFF) as u32;
    (un, bcd6(amount_val), bcd2(cur_val))
}

fn bcd6(mut v: u64) -> [u8; 6] {
    let mut out = [0u8; 6];
    let mut i = 6;
    while i > 0 {
        i -= 1;
        let lo = (v % 10) as u8;
        v /= 10;
        let hi = (v % 10) as u8;
        v /= 10;
        out[i] = (hi << 4) | lo;
    }
    out
}

fn bcd2(mut v: u32) -> [u8; 2] {
    let mut out = [0u8; 2];
    let mut i = 2;
    while i > 0 {
        i -= 1;
        let lo = (v % 10) as u8;
        v /= 10;
        let hi = (v % 10) as u8;
        v /= 10;
        out[i] = (hi << 4) | lo;
    }
    out
}

#[cfg(test)]
mod challenge_tests {
    use super::*;
    fn all_digits(b: &[u8]) -> bool { b.iter().all(|x| (x >> 4) <= 9 && (x & 0xF) <= 9) }
    #[test]
    fn fields_are_valid_bcd() {
        let mut h = [0u8; 32];
        for seed in 0..2000u32 {
            for (i, b) in h.iter_mut().enumerate() {
                *b = (seed.wrapping_mul(2654435761).wrapping_add(i as u32 * 40503) >> 8) as u8;
            }
            let (_, a, c) = challenge_fields(&h);
            assert!(all_digits(&a) && all_digits(&c));
        }
        let ff = [0xFFu8; 32];
        let (_, a, c) = challenge_fields(&ff);
        assert!(all_digits(&a) && all_digits(&c));
    }
}
