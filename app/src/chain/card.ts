import { NativeModules, Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { Buffer, concat, hex, randomBytes, sha256 } from './bytes';
import { CardError, CardSession, signatureMatches, signedTerminal, type CardInfo } from './emv';
import { generateKey, toBytes } from './rsa';
import { fddaSign, type TestSecret } from './testcard';

/**
 * Two ways to produce a card tap:
 * - **nfc**: a real bank card over NFC IsoDep (Android dev build only; iOS cannot read payment cards, Expo Go has no NFC).
 * - **test**: a devnet *test card* — a software RSA key on this phone that signs exactly like a Visa fDDA card. It is
 *   clearly labelled everywhere; it exercises the real on-chain path but gives no real second-factor security.
 */
export type CardKind = 'nfc' | 'test';
/** A card signature. `term8` marks a locked-code tap (card-vault CommitTap): the bytes the card hashed after the 4-byte code — amount 6 · currency 2 for Visa, none (empty) for Mastercard INTERNAL AUTHENTICATE. */
export type Tap = { signature: Buffer; cardData: Buffer; term8?: Buffer };

// ---------------- test card ----------------

const testKey = (keyHash: string) => `testcard.${keyHash}`;
const SS_OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

/** Creates a new test card (1024-bit, e = 3) and keeps its private key in the secure store. */
export async function createTestCard(): Promise<{ modulus: Buffer; keyHash: string }> {
  // Let the UI paint the "creating" state before the CPU-heavy key generation.
  await new Promise((r) => setTimeout(r, 60));
  const k = generateKey(1024);
  const modulus = toBytes(k.n, 128);
  const keyHash = hex(sha256(modulus));
  const secret: TestSecret = { n: k.n.toString(16), d: k.d.toString(16), data: hex(concat([0x01], randomBytes(4), [0x20, 0x00])) };
  await SecureStore.setItemAsync(testKey(keyHash), JSON.stringify(secret), SS_OPTS);
  return { modulus, keyHash };
}

export async function hasTestCard(keyHash: string) {
  return !!(await SecureStore.getItemAsync(testKey(keyHash)).catch(() => null));
}
export async function deleteTestCard(keyHash: string) {
  await SecureStore.deleteItemAsync(testKey(keyHash)).catch(() => {});
}

export async function testCardSign(keyHash: string, challenge12: Uint8Array, atc: number): Promise<Tap> {
  const raw = await SecureStore.getItemAsync(testKey(keyHash));
  if (!raw) throw new CardError('unknown-card', 'This test card’s key is not on this phone.');
  await new Promise((r) => setTimeout(r, 30));
  return fddaSign(JSON.parse(raw) as TestSecret, challenge12, atc);
}

// ---------------- NFC (react-native-nfc-manager, dev build only) ----------------

type NfcModule = typeof import('react-native-nfc-manager');
let nfcMod: NfcModule | null | undefined;
function nfc(): NfcModule | null {
  if (nfcMod !== undefined) return nfcMod;
  nfcMod = null;
  // Expo Go and iOS: no usable reader for payment cards. Never touch the module there.
  if (Platform.OS !== 'android' || !NativeModules.NfcManager) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    nfcMod = require('react-native-nfc-manager') as NfcModule;
  } catch {
    nfcMod = null;
  }
  return nfcMod;
}

export type NfcState = 'ready' | 'off' | 'unavailable';
export async function nfcState(): Promise<NfcState> {
  const m = nfc();
  if (!m) return 'unavailable';
  try {
    const mgr = m.default;
    if (!(await mgr.isSupported())) return 'unavailable';
    await mgr.start();
    return (await mgr.isEnabled()) ? 'ready' : 'off';
  } catch {
    return 'unavailable';
  }
}

/**
 * NFC sessions run one at a time. react-native-nfc-manager's cancelTechnologyRequest() on Android turns the reader OFF
 * one second after a session ends (delayMsAndroid = 1000 → unregisterTagEvent). A new session started inside that
 * second (Add card: read the new card, then "tap a current card" 0.5 s later) was silently switched off under us: the
 * tap went to Android's own NFC handler and the screen waited forever (first testers, 2026-11-25). So every session
 * waits for the previous one's full shutdown, and a cancel issued while a session is still queued drops it.
 */
let nfcIdle: Promise<void> = Promise.resolve();
let nfcGen = 0;

async function withIsoDep<T>(op: 'read' | 'sign', fn: (s: CardSession) => Promise<T>, onDetected?: () => void): Promise<T> {
  const m = nfc();
  if (!m) throw new CardError('no-nfc', 'This phone can’t read bank cards.');
  const mgr = m.default;
  const gen = nfcGen;
  const prev = nfcIdle;
  let release!: () => void;
  nfcIdle = new Promise<void>((r) => (release = r));
  await Promise.race([prev, new Promise((r) => setTimeout(r, 4000))]); // never wait forever on a stuck shutdown
  if (gen !== nfcGen) {
    release();
    throw new CardError('cancelled', 'Cancelled');
  }
  let s: CardSession | null = null;
  let t0 = 0;
  let native: string | undefined;
  const withDiag = (e: CardError) => {
    if (s) e.diag = { ...s.diag, op, ms: t0 ? Date.now() - t0 : undefined, native };
    else e.diag = { op, step: 'connect', apdus: 0, native };
    return e;
  };
  try {
    await mgr.start();
    if (!(await mgr.isEnabled())) throw new CardError('nfc-off', 'Turn on NFC in your phone settings.');
    await mgr.requestTechnology(m.NfcTech.IsoDep);
    onDetected?.();
    t0 = Date.now();
    s = new CardSession(async (apdu) => {
      try {
        return Uint8Array.from(await mgr.isoDepHandler.transceive(Array.from(apdu)));
      } catch (e) {
        native = String((e as Error)?.message ?? e).slice(0, 200);
        throw new CardError('moved', 'Card moved too soon');
      }
    });
    return await fn(s);
  } catch (e) {
    if (e instanceof CardError) throw withDiag(e);
    const msg = String((e as Error)?.message ?? e);
    native = msg.slice(0, 200);
    if (/cancel/i.test(msg)) throw new CardError('cancelled', 'Cancelled');
    throw withDiag(new CardError('moved', 'Card moved too soon'));
  } finally {
    // Resolves only after the library's delayed reader shutdown; the next session starts after that.
    mgr.cancelTechnologyRequest().catch(() => {}).finally(release);
  }
}

export const nfcReadKey = (onDetected?: () => void): Promise<CardInfo> => withIsoDep('read', (s) => s.readKey(), onDetected);
export const nfcSign = (challenge12: Uint8Array, onDetected?: () => void, country?: string) => withIsoDep('sign', (s) => s.sign(challenge12, country), onDetected);
/** Stops the current session (and any queued one). */
export const nfcCancel = () => {
  nfcGen++;
  return nfc()?.default.cancelTechnologyRequest().catch(() => {});
};

/** Which of the given card keys made this signature (the tap itself does not say which card it was). */
export function whichCard<T extends { modulus: Buffer }>(cards: T[], challenge12: Uint8Array, tap: Tap): T | undefined {
  return cards.find((c) => signatureMatches(tap.signature, c.modulus, signedTerminal(challenge12, tap), tap.cardData));
}
