import { Keypair } from '@solana/web3.js';
import * as SecureStore from 'expo-secure-store';
import { fromHex, hex } from './bytes';

/**
 * The phone key (Squads member + card-vault owner + fee payer). Its 32-byte seed lives in the OS secure store
 * (iOS Keychain / Android Keystore-backed), only readable while the device is unlocked, never backed up off-device.
 * The app gates use with biometrics once per session (unlock screen). Production target: Seed Vault on Seeker.
 */
const KEY = 'phone-seed.v1';
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

export async function loadPhoneKey(): Promise<Keypair | null> {
  const s = await SecureStore.getItemAsync(KEY, OPTS);
  return s ? Keypair.fromSeed(fromHex(s)) : null;
}

export async function createPhoneKey(): Promise<Keypair> {
  const existing = await loadPhoneKey();
  if (existing) return existing;
  const k = Keypair.generate();
  await SecureStore.setItemAsync(KEY, hex(k.secretKey.subarray(0, 32)), OPTS);
  return k;
}

export async function deletePhoneKey() {
  await SecureStore.deleteItemAsync(KEY, OPTS).catch(() => {});
}
