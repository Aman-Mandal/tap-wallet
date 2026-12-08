import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { hmac } from '@noble/hashes/hmac';
import { sha512 } from '@noble/hashes/sha512';
import { Keypair } from '@solana/web3.js';

/**
 * Recovery phrase = card-vault's "backup" factor (docs/vault-spec.md). 12 BIP-39 words → ed25519 key via SLIP-0010
 * at m/44'/501'/0'/0' (empty passphrase), the path common Solana wallets use, so standard tools reproduce it:
 * `solana-keygen pubkey "prompt://?key=0/0"` prints the same public key (checked with solana-keygen 4.3.2).
 *
 * Rules (docs/security.md, "Recovery phrase"): made on the phone from the system RNG; NEVER stored (not in secure store, not in
 * app storage), never sent anywhere, never logged; only its public key goes on chain. It can't send — it is not a Squads
 * member — it only helps change the wallet's setup (add a card, replace the phone), and a recovery it starts spends it.
 */
export const WORDS = wordlist;

/** A new phrase (128-bit entropy, 12 words) and its public key. The caller shows it once and drops it. */
export function newRecoveryPhrase() {
  const phrase = generateMnemonic(wordlist, 128);
  return { words: phrase.split(' '), publicKey: keyFromWords(phrase.split(' ')).publicKey };
}

export function normalizeWords(input: string) {
  return input.toLowerCase().replace(/[^a-z\s]/g, ' ').trim().split(/\s+/).filter(Boolean);
}

export const isValidPhrase = (words: string[]) => words.length === 12 && validateMnemonic(words.join(' '), wordlist);

const PATH = [44, 501, 0, 0]; // all hardened

/** SLIP-0010 ed25519 derivation (hardened only). */
function slip10(seed: Uint8Array, path: number[]) {
  let I = hmac(sha512, Uint8Array.from('ed25519 seed', (ch) => ch.charCodeAt(0)), seed);
  let key = I.slice(0, 32);
  let chain = I.slice(32);
  for (const i of path) {
    const data = new Uint8Array(37);
    data.set(key, 1);
    new DataView(data.buffer).setUint32(33, (i | 0x80000000) >>> 0);
    I = hmac(sha512, chain, data);
    key = I.slice(0, 32);
    chain = I.slice(32);
  }
  return key;
}

/** The signing key for this phrase. Use it for one transaction and let it go out of scope. */
export function keyFromWords(words: string[]) {
  if (!isValidPhrase(words)) throw new RecoveryError('Those words aren’t a valid recovery phrase. Check each word and the order.');
  return Keypair.fromSeed(slip10(mnemonicToSeedSync(words.join(' '), ''), PATH));
}

export class RecoveryError extends Error {
  kind = 'recovery' as const; // humanError() shows the message as is
}
