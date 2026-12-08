// Must be imported before anything from @solana/web3.js or @sqds/multisig (first import in app/_layout.tsx).
import { Buffer } from 'buffer';
import * as ExpoCrypto from 'expo-crypto';

const g = globalThis as unknown as { Buffer?: typeof Buffer; crypto?: { getRandomValues?: <T extends ArrayBufferView>(a: T) => T } };
if (!g.Buffer) g.Buffer = Buffer;
if (!g.crypto) g.crypto = {};
if (!g.crypto.getRandomValues) {
  // expo-crypto ships in Expo Go and dev builds; it fills the array in place.
  g.crypto.getRandomValues = <T extends ArrayBufferView>(a: T) => ExpoCrypto.getRandomValues(a as unknown as Uint8Array) as unknown as T;
}
