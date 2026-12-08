import { Buffer, randomBytes } from './bytes';

// RSA maths for EMV keys (public exponent 3). Used to (a) verify certificates / signatures on the phone and
// (b) run the devnet *test card*: a software key that signs exactly like a Visa fDDA card (same format as e2e.mjs).

export const toBig = (b: Uint8Array) => (b.length ? BigInt('0x' + Buffer.from(b).toString('hex')) : 0n);
export const toBytes = (x: bigint, len: number) => Buffer.from(x.toString(16).padStart(len * 2, '0'), 'hex');

export function modpow(b: bigint, e: bigint, m: bigint) {
  let r = 1n;
  b %= m;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return r;
}

function modInv(a: bigint, m: bigint) {
  let [r0, r1] = [a % m, m];
  let [s0, s1] = [1n, 0n];
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1] = [r1, r0 - q * r1];
    [s0, s1] = [s1, s0 - q * s1];
  }
  if (r0 !== 1n) throw new Error('no inverse');
  return ((s0 % m) + m) % m;
}
const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b));

const SMALL = (() => {
  const out: bigint[] = [];
  for (let n = 3; out.length < 300; n += 2) if (out.every((p) => BigInt(n) % p !== 0n)) out.push(BigInt(n));
  return out;
})();

function probablePrime(n: bigint) {
  for (const p of SMALL) if (n % p === 0n) return n === p;
  let d = n - 1n;
  let s = 0;
  while ((d & 1n) === 0n) {
    d >>= 1n;
    s++;
  }
  for (let i = 0; i < 12; i++) {
    const a = (toBig(randomBytes(64)) % (n - 4n)) + 2n;
    let x = modpow(a, d, n);
    if (x === 1n || x === n - 1n) continue;
    let comp = true;
    for (let r = 1; r < s; r++) {
      x = (x * x) % n;
      if (x === n - 1n) {
        comp = false;
        break;
      }
    }
    if (comp) return false;
  }
  return true;
}

/** Prime of `bits` bits with the top two bits set (so p·q has exactly 2·bits bits) and p ≡ 2 mod 3 (e = 3 works). */
function prime(bits: number) {
  for (;;) {
    let p = toBig(randomBytes(bits / 8));
    p |= (3n << BigInt(bits - 2)) | 1n;
    while (p % 3n !== 2n) p += 2n;
    if (probablePrime(p)) return p;
  }
}

export type RsaKey = { n: bigint; d: bigint };

/** 1024-bit RSA key with e = 3 (what Visa card keys use). Takes ~1 s on a phone. */
export function generateKey(bits = 1024): RsaKey {
  for (;;) {
    const p = prime(bits / 2);
    const q = prime(bits / 2);
    if (p === q) continue;
    const n = p * q;
    const l = ((p - 1n) * (q - 1n)) / gcd(p - 1n, q - 1n);
    if (gcd(3n, l) !== 1n) continue;
    return { n, d: modInv(3n, l) };
  }
}

/** Montgomery R² for card-vault (32-bit limbs): R = 2^(8·len), R² mod n. Validated once on-chain at enrollment. */
export const r2Of = (modulus: Uint8Array) => toBytes(modpow(2n, BigInt(16 * modulus.length), toBig(modulus)), modulus.length);

/** RSA "open" (public operation) with exponent e; returns len bytes. */
export function rsaOpen(sig: Uint8Array, modulus: Uint8Array, e: number) {
  if (sig.length !== modulus.length) throw new Error('signature length does not match the key');
  const n = toBig(modulus);
  const s = toBig(sig);
  if (s >= n) throw new Error('signature larger than modulus');
  return toBytes(modpow(s, BigInt(e), n), modulus.length);
}
