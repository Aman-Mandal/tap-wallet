import { Buffer } from 'buffer';
import { sha256 as nobleSha256 } from '@noble/hashes/sha2';
import { sha1 as nobleSha1 } from '@noble/hashes/legacy';

export { Buffer };

export const concat = (...parts: (Uint8Array | number[])[]) => Buffer.concat(parts.map((p) => Buffer.from(p as Uint8Array)));
export const sha256 = (...parts: Uint8Array[]) => Buffer.from(nobleSha256(concat(...parts)));
export const sha1 = (...parts: Uint8Array[]) => Buffer.from(nobleSha1(concat(...parts)));
export const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
export const fromHex = (h: string) => Buffer.from(h, 'hex');

/** card-vault byte strings: u16 LE length || bytes. */
export const lp = (b: Uint8Array) => {
  const o = Buffer.alloc(2 + b.length);
  o.writeUInt16LE(b.length, 0);
  Buffer.from(b).copy(o, 2);
  return o;
};
export const u8 = (v: number) => Buffer.from([v & 0xff]);
export const u32 = (v: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v >>> 0, 0);
  return b;
};
export const u64 = (v: bigint | number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(v), 0);
  return b;
};
export const randomBytes = (n: number) => {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return Buffer.from(a);
};
