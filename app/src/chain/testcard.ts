import { Buffer, concat, fromHex, sha1 } from './bytes';
import { modpow, toBig, toBytes } from './rsa';

export type TestSecret = { n: string; d: string; data: string };

/** Signs like a Visa fDDA card: format 0x95, dynamic data 02 || ATC (same construction as card-vault/client/e2e.mjs). */
/**
 * Signs like a Mastercard over INTERNAL AUTHENTICATE with DDOL 9F37 04: EMV SDAD format 05, dynamic data
 * 08 || 8 random bytes (no ATC), hash over the 4-byte UN ONLY. Used only by the test scripts (card-vault v5.2).
 */
export function iaSign(s: Pick<TestSecret, 'n' | 'd'>, un4: Uint8Array, len: number) {
  const N = BigInt('0x' + s.n);
  const D = BigInt('0x' + s.d);
  const dyn = concat([8], Uint8Array.from({ length: 8 }, () => Math.floor(Math.random() * 256)));
  const body = concat([0x05, 0x01, dyn.length], dyn, Buffer.alloc(len - 21 - 4 - dyn.length, 0xbb));
  const m = concat([0x6a], body, sha1(body, un4), [0xbc]);
  return { signature: toBytes(modpow(toBig(m), D, N), len), cardData: Buffer.alloc(0), term8: Buffer.alloc(0) };
}

export function fddaSign(s: TestSecret, challenge12: Uint8Array, atc: number) {
  const N = BigInt('0x' + s.n);
  const D = BigInt('0x' + s.d);
  const L = 128;
  const cardData = fromHex(s.data);
  const dyn = Buffer.from([0x02, (atc >> 8) & 0xff, atc & 0xff]);
  const body = concat([0x95, 0x01, dyn.length], dyn, Buffer.alloc(L - 21 - 4 - dyn.length, 0xbb));
  const m = concat([0x6a], body, sha1(body, challenge12, cardData), [0xbc]);
  return { signature: toBytes(modpow(toBig(m), D, N), L), cardData };
}
