//! Starts from a valid synthetic vector (good_1024) and applies fuzzer-chosen byte edits to the signature and the
//! terminal data. A changed input must never verify (that would be a forgery of the hash check).
#![no_main]
use libfuzzer_sys::fuzz_target;

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len() / 2).map(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap()).collect()
}

fuzz_target!(|edits: &[u8]| {
    let line = include_str!("../../tests/vectors.txt").lines().find(|l| l.starts_with("good_1024|")).unwrap();
    let f: Vec<&str> = line.split('|').collect();
    let (m, r2, mut s, mut t) = (unhex(f[1]), unhex(f[2]), unhex(f[3]), unhex(f[4]));
    let (s0, t0) = (s.clone(), t.clone());
    for e in edits.chunks(3) {
        if e.len() < 3 {
            break;
        }
        let pos = ((e[0] as usize) << 8 | e[1] as usize) % (s.len() + t.len());
        if pos < s.len() { s[pos] ^= e[2]; } else { t[pos - s.len()] ^= e[2]; }
    }
    let r = emv_verify::verify_card_signature(&m, &r2, &s, &t);
    if s != s0 || t != t0 {
        assert!(r.is_err(), "mutated signature/terminal verified");
    } else {
        assert!(r.is_ok());
    }
});
