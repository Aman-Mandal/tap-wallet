//! Arbitrary bytes split into (modulus, r2, signature, terminal): the verifier must never panic, and anything it
//! accepts must re-verify identically on the trusted-R^2 path and have a key that passes `validate_key`.
#![no_main]
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    if data.len() < 2 {
        return;
    }
    let klen = (data[0] as usize % 49) * 4; // 0..=192, multiples of 4 (plus odd lengths below)
    let klen = if data[1] & 1 == 1 { klen.saturating_sub(1) } else { klen };
    let rest = &data[2..];
    if rest.len() < 3 * klen {
        let _ = emv_verify::verify_card_signature(rest, rest, rest, rest);
        return;
    }
    let (m, rest) = rest.split_at(klen);
    let (r2, rest) = rest.split_at(klen);
    let (s, t) = rest.split_at(klen);
    let a = emv_verify::verify_card_signature(m, r2, s, t);
    let b = emv_verify::verify_card_signature_trusted_r2(m, r2, s, t);
    let k = emv_verify::validate_key(m, r2);
    if let Ok(v) = a {
        assert_eq!(b, Ok(v));
        assert_eq!(k, Ok(()));
    }
    let mut h = [0u8; 32];
    h.copy_from_slice(&data.iter().cycle().take(32).copied().collect::<Vec<u8>>());
    let _ = emv_verify::challenge_fields(&h);
});
