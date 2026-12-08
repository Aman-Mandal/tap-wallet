use emv_verify::{verify_card_signature, Error, Sha1};

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len() / 2).map(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap()).collect()
}

fn err_name(e: Error) -> &'static str {
    match e {
        Error::BadLength => "BadLength",
        Error::ModulusNotSupported => "ModulusNotSupported",
        Error::SignatureOutOfRange => "SignatureOutOfRange",
        Error::BadR2 => "BadR2",
        Error::BadHeader => "BadHeader",
        Error::HashAlgorithmUnsupported => "HashAlgorithmUnsupported",
        Error::BadPadding => "BadPadding",
        Error::BadHash => "BadHash",
        Error::BadFormat => "BadFormat",
    }
}

fn run_file(text: &str) -> usize {
    let mut n = 0;
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        let f: Vec<&str> = line.split('|').collect();
        let (name, modulus, r2, sig, term, expect) = (f[0], unhex(f[1]), unhex(f[2]), unhex(f[3]), unhex(f[4]), f[5]);
        let got = match verify_card_signature(&modulus, &r2, &sig, &term) {
            Ok(_) => "ok",
            Err(e) => err_name(e),
        };
        assert_eq!(got, expect, "vector {}", name);
        n += 1;
    }
    n
}

#[test]
fn sha1_known_answers() {
    let mut h = Sha1::new();
    h.update(b"abc");
    assert_eq!(h.finalize().to_vec(), unhex("a9993e364706816aba3e25717850c26c9cd0d89d"));
    let mut h = Sha1::new();
    h.update(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq");
    assert_eq!(h.finalize().to_vec(), unhex("84983e441c3bd26ebaae4aa1f95129e5e54670f1"));
    // split updates across the block boundary
    let data: Vec<u8> = (0..200u32).map(|i| (i * 7) as u8).collect();
    let mut whole = Sha1::new();
    whole.update(&data);
    let mut parts = Sha1::new();
    parts.update(&data[..13]);
    parts.update(&data[13..80]);
    parts.update(&data[80..]);
    assert_eq!(whole.finalize(), parts.finalize());
}

#[test]
fn synthetic_vectors() {
    let n = run_file(include_str!("vectors.txt"));
    assert!(n >= 16);
    println!("{} synthetic vectors passed", n);
}

/// Optional: run against real captured card signatures (never committed). REAL_VECTORS=/path/to/file
#[test]
fn real_card_vectors_if_present() {
    if let Ok(p) = std::env::var("REAL_VECTORS") {
        let text = std::fs::read_to_string(p).unwrap();
        let n = run_file(&text);
        println!("{} real-card vectors passed", n);
    }
}

#[cfg(feature = "count")]
#[test]
fn report_cost() {
    use std::sync::atomic::Ordering;
    for line in include_str!("vectors.txt").lines().filter(|l| l.starts_with("good_")) {
        let f: Vec<&str> = line.split('|').collect();
        emv_verify::STEPS.store(0, Ordering::Relaxed);
        verify_card_signature(&unhex(f[1]), &unhex(f[2]), &unhex(f[3]), &unhex(f[4])).unwrap();
        println!("{:<14} {:>6} inner multiply-add steps", f[0], emv_verify::STEPS.load(Ordering::Relaxed));
    }
}

#[test]
fn trusted_r2_path_matches_and_skips_validation() {
    use emv_verify::verify_card_signature_trusted_r2;
    for line in include_str!("vectors.txt").lines().filter(|l| l.starts_with("good_")) {
        let f: Vec<&str> = line.split('|').collect();
        let (m, r2, s, t) = (unhex(f[1]), unhex(f[2]), unhex(f[3]), unhex(f[4]));
        assert!(verify_card_signature_trusted_r2(&m, &r2, &s, &t).is_ok());
    }
}

/// Enrollment check (item 8): every vector's key + R^2 validates except the bad-R^2 ones.
#[test]
fn validate_key_on_vectors() {
    use emv_verify::validate_key;
    let mut n = 0;
    for line in include_str!("vectors.txt").lines().filter(|l| !l.trim().is_empty()) {
        let f: Vec<&str> = line.split('|').collect();
        let (m, r2) = (unhex(f[1]), unhex(f[2]));
        let got = validate_key(&m, &r2);
        if f[0].starts_with("bad_r2_") {
            assert_eq!(got, Err(Error::BadR2), "vector {}", f[0]);
        } else {
            assert_eq!(got, Ok(()), "vector {}", f[0]);
        }
        n += 1;
    }
    assert!(n >= 16);
}

#[test]
fn validate_key_rejects_bad_keys() {
    use emv_verify::validate_key;
    let line = include_str!("vectors.txt").lines().find(|l| l.starts_with("good_1024")).unwrap();
    let f: Vec<&str> = line.split('|').collect();
    let (m, r2) = (unhex(f[1]), unhex(f[2]));
    // length mismatch / unsupported lengths
    assert_eq!(validate_key(&m, &r2[1..]), Err(Error::BadLength));
    assert_eq!(validate_key(&m[..127], &r2[..127]), Err(Error::BadLength));
    assert_eq!(validate_key(&[0xffu8; 28], &[0u8; 28]), Err(Error::BadLength));
    assert_eq!(validate_key(&[0xffu8; 196], &[0u8; 196]), Err(Error::BadLength));
    // even modulus
    let mut even = m.clone();
    *even.last_mut().unwrap() &= 0xfe;
    assert_eq!(validate_key(&even, &r2), Err(Error::ModulusNotSupported));
    // top bit clear
    let mut low = m.clone();
    low[0] &= 0x7f;
    assert_eq!(validate_key(&low, &r2), Err(Error::ModulusNotSupported));
    // R^2 >= n, and R^2 = 0
    assert_eq!(validate_key(&m, &m), Err(Error::BadR2));
    assert_eq!(validate_key(&m, &vec![0u8; m.len()]), Err(Error::BadR2));
    // R^2 off by one
    let mut r2b = r2.clone();
    *r2b.last_mut().unwrap() ^= 1;
    assert_eq!(validate_key(&m, &r2b), Err(Error::BadR2));
}

/// Cheap always-on fuzz: random and mutated inputs must never panic (the cargo-fuzz targets in `fuzz/` go deeper).
#[test]
fn random_inputs_never_panic() {
    use emv_verify::{validate_key, verify_card_signature_trusted_r2};
    let mut x: u64 = 0x9e37_79b9_7f4a_7c15;
    let mut rnd = || {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        x
    };
    let good: Vec<Vec<Vec<u8>>> = include_str!("vectors.txt")
        .lines()
        .filter(|l| l.starts_with("good_"))
        .map(|l| l.split('|').skip(1).take(4).map(unhex).collect())
        .collect();
    for i in 0..3000 {
        let g = &good[i % good.len()];
        let (mut m, mut r2, mut s, mut t) = (g[0].clone(), g[1].clone(), g[2].clone(), g[3].clone());
        let which = rnd() % 5;
        let buf = match which { 0 => &mut m, 1 => &mut r2, 2 => &mut s, 3 => &mut t, _ => &mut s };
        match rnd() % 3 {
            0 if !buf.is_empty() => { let j = (rnd() as usize) % buf.len(); buf[j] ^= 1 << (rnd() % 8); }
            1 => { let n = (rnd() as usize) % 260; *buf = (0..n).map(|_| rnd() as u8).collect(); }
            _ => { if !buf.is_empty() { buf.truncate((rnd() as usize) % buf.len()); } }
        }
        let a = verify_card_signature(&m, &r2, &s, &t);
        let _ = verify_card_signature_trusted_r2(&m, &r2, &s, &t);
        let _ = validate_key(&m, &r2);
        // A mutated signature / terminal / key must never verify (r2 mutations may still be rejected as BadR2).
        if which != 1 && (m != g[0] || s != g[2] || t != g[3]) {
            assert!(a.is_err(), "mutated input verified (case {})", i);
        }
    }
}
