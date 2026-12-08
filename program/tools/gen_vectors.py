#!/usr/bin/env python3
"""Generate synthetic EMV-style dynamic-signature test vectors (random RSA keys, e=3). No real card data.
Line format:  name|modulus|r2|signature|terminal_data|expect     (hex; expect = ok | BadHash | BadR2 | ...)"""
import hashlib
import random
import sys

rnd = random.Random(20261110)


def is_prime(n):
    if n < 2:
        return False
    for p in (2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37):
        if n % p == 0:
            return n == p
    d, r = n - 1, 0
    while d % 2 == 0:
        d //= 2
        r += 1
    for _ in range(24):
        a = rnd.randrange(2, n - 2)
        x = pow(a, d, n)
        if x in (1, n - 1):
            continue
        for _ in range(r - 1):
            x = x * x % n
            if x == n - 1:
                break
        else:
            return False
    return True


def prime(bits):
    while True:
        p = rnd.getrandbits(bits) | (1 << (bits - 1)) | (1 << (bits - 2)) | 1
        if p % 3 != 1 and is_prime(p):  # need gcd(3, p-1) == 1
            return p


def keygen(bits):
    while True:
        p, q = prime(bits // 2), prime(bits // 2)
        n = p * q
        if p != q and n.bit_length() == bits:
            d = pow(3, -1, (p - 1) * (q - 1))
            return n, d


def build(n, d, terminal, dyn, fmt=0x05):
    L = (n.bit_length() + 7) // 8
    ldd = len(dyn)
    pad = b"\xbb" * (L - 21 - 4 - ldd)
    body = bytes([fmt, 0x01, ldd]) + dyn + pad
    h = hashlib.sha1(body + terminal).digest()
    m = b"\x6a" + body + h + b"\xbc"
    assert len(m) == L
    s = pow(int.from_bytes(m, "big"), d, n)
    assert pow(s, 3, n) == int.from_bytes(m, "big")
    return s.to_bytes(L, "big")


def r2_of(n):
    k = (n.bit_length() + 31) // 32
    return pow(2, 64 * k, n).to_bytes(k * 4, "big")


def main():
    out = []
    for bits in (768, 1024, 1152, 1408):
        n, d = keygen(bits)
        L = bits // 8
        terminal = bytes(rnd.getrandbits(8) for _ in range(19))
        dyn = bytes(rnd.getrandbits(8) for _ in range(9))
        sig = build(n, d, terminal, dyn)
        nb, r2 = n.to_bytes(L, "big"), r2_of(n)
        out.append(("good_%d" % bits, nb, r2, sig, terminal, "ok"))
        out.append(("wrong_terminal_%d" % bits, nb, r2, sig, bytes([terminal[0] ^ 1]) + terminal[1:], "BadHash"))
        flipped = bytearray(sig)
        flipped[-1] ^= 1
        out.append(("flipped_sig_%d" % bits, nb, r2, bytes(flipped), terminal, "BadHeader"))
        badr2 = bytearray(r2)
        badr2[-1] ^= 2
        out.append(("bad_r2_%d" % bits, nb, bytes(badr2), sig, terminal, "BadR2"))
        # a signature by a different key must not verify under this one
        n2, d2 = keygen(bits)
        other = build(n2, d2, terminal, dyn)
        if int.from_bytes(other, "big") < n:
            out.append(("other_key_%d" % bits, nb, r2, other, terminal, "BadHeader"))
    # Appended after the loop so the vectors above stay byte-identical. A correctly signed block whose format byte
    # is not 05 (EMV SDAD) or 95 (Visa fDDA) must be rejected.
    n, d = keygen(1024)
    terminal = bytes(rnd.getrandbits(8) for _ in range(19))
    dyn = bytes(rnd.getrandbits(8) for _ in range(3))
    out.append(("bad_format_04_1024", n.to_bytes(128, "big"), r2_of(n), build(n, d, terminal, dyn, fmt=0x04), terminal,
                "BadFormat"))
    out.append(("good_fmt95_1024", n.to_bytes(128, "big"), r2_of(n), build(n, d, terminal, dyn, fmt=0x95), terminal, "ok"))
    with open(sys.argv[1], "w") as f:
        for name, nb, r2, sig, term, exp in out:
            f.write("|".join([name, nb.hex(), r2.hex(), sig.hex(), term.hex(), exp]) + "\n")
    print("wrote %d vectors" % len(out))


if __name__ == "__main__":
    main()
