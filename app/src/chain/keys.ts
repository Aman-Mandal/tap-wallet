import { Keypair, PublicKey, VersionedTransaction } from '@solana/web3.js';
import { NativeModules, Platform, TurboModuleRegistry } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { Buffer, fromHex, hex } from './bytes';
import { mergeExternalSignature } from './rpc';

/**
 * The phone key (Squads member + card-vault owner + fee payer). Two kinds:
 *
 * - **Wallet** (default): held by a Mobile Wallet Adapter wallet: Seed Vault on Seeker (secure hardware), or a wallet app
 *   such as Phantom / Solflare. We store only its address and the MWA auth token; every signature is a round trip to the
 *   wallet, which shows its own approval screen.
 * - **Built-in**: a 32-byte seed in the OS secure store (Android Keystore-backed), only readable while the device is
 *   unlocked, never backed up off-device. The app gates use with biometrics once per session.
 */
const SEED = 'phone-seed.v1';
const WALLET = 'phone-wallet.v1';
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

/**
 * MWA needs its native module: Android dev/release builds only. Expo Go and iPhone don't have it, and the package looks the
 * module up as soon as it is imported (getEnforcing), so it is loaded lazily and only when the module exists.
 */
export const walletAppAvailable =
  Platform.OS === 'android' && !!(TurboModuleRegistry.get('SolanaMobileWalletAdapter') ?? NativeModules.SolanaMobileWalletAdapter);

type Transact = typeof import('@solana-mobile/mobile-wallet-adapter-protocol-web3js').transact;
const transact: Transact = (cb, config) => {
  if (!walletAppAvailable) throw new Error('Wallet apps need the tap Android app. Here, let tap keep the key.');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require('@solana-mobile/mobile-wallet-adapter-protocol-web3js') as { transact: Transact }).transact(cb, config);
};

export const MWA_CHAIN = 'solana:devnet';
export const APP_IDENTITY = { name: 'tap', uri: 'https://tap-landing-orpin.vercel.app', icon: 'icon.png' };

/** A phone key held by an MWA wallet. Signs one transaction at a time, inside a wallet session. */
export class WalletSigner {
  readonly kind = 'wallet' as const;
  constructor(
    readonly publicKey: PublicKey,
    private authToken: string,
    readonly label?: string,
  ) {}

  /** Asks the wallet to sign. Throws if the wallet answers with another account or changes the transaction. */
  async signTransaction(tx: VersionedTransaction): Promise<VersionedTransaction> {
    const signed = await transact(async (w) => {
      const auth = await w.authorize({ chain: MWA_CHAIN, identity: APP_IDENTITY, auth_token: this.authToken });
      const addr = auth.accounts.map((a) => new PublicKey(Buffer.from(a.address, 'base64')));
      if (!addr.some((a) => a.equals(this.publicKey))) throw new Error('Your wallet app is signed in with a different account. Switch back to the account you set up tap with.');
      if (auth.auth_token !== this.authToken) {
        this.authToken = auth.auth_token;
        await saveWallet(this.publicKey, auth.auth_token, this.label);
      }
      const [out] = await w.signTransactions({ transactions: [tx] });
      return out;
    });
    return mergeExternalSignature(tx, signed, this.publicKey);
  }
}

export type PhoneSigner = Keypair | WalletSigner;
export const isWallet = (k: PhoneSigner | null | undefined): k is WalletSigner => k instanceof WalletSigner;

async function saveWallet(pk: PublicKey, authToken: string, label?: string) {
  await SecureStore.setItemAsync(WALLET, JSON.stringify({ address: pk.toBase58(), authToken, label }), OPTS);
}

/** Opens the wallet picker (Seed Vault / Phantom / Solflare / Fake Wallet), asks for an account, keeps it as the phone key. */
export async function connectWallet(): Promise<WalletSigner> {
  const auth = await transact((w) => w.authorize({ chain: MWA_CHAIN, identity: APP_IDENTITY }));
  const acc = auth.accounts[0];
  if (!acc) throw new Error('Your wallet app didn’t share an account.');
  const pk = new PublicKey(Buffer.from(acc.address, 'base64'));
  await SecureStore.deleteItemAsync(SEED, OPTS).catch(() => {});
  await saveWallet(pk, auth.auth_token, acc.label);
  return new WalletSigner(pk, auth.auth_token, acc.label);
}

export async function loadPhoneKey(): Promise<PhoneSigner | null> {
  const w = await SecureStore.getItemAsync(WALLET, OPTS);
  if (w) {
    const { address, authToken, label } = JSON.parse(w) as { address: string; authToken: string; label?: string };
    return new WalletSigner(new PublicKey(address), authToken, label);
  }
  const s = await SecureStore.getItemAsync(SEED, OPTS);
  return s ? Keypair.fromSeed(fromHex(s)) : null;
}

/** The phone key: the connected wallet or the existing built-in key, else a new built-in key. */
export async function createPhoneKey(): Promise<PhoneSigner> {
  const existing = await loadPhoneKey();
  if (existing) return existing;
  const k = Keypair.generate();
  await SecureStore.setItemAsync(SEED, hex(k.secretKey.subarray(0, 32)), OPTS);
  return k;
}

export async function deletePhoneKey() {
  await SecureStore.deleteItemAsync(SEED, OPTS).catch(() => {});
  await SecureStore.deleteItemAsync(WALLET, OPTS).catch(() => {});
}
