// Devnet test of the "phone key held by a wallet" path (Mobile Wallet Adapter) without a phone: a simulated wallet
// signs a serialized COPY of each transaction, like an MWA wallet, and the app merges the signature back
// (src/chain/rpc.ts mergeExternalSignature, the same code keys.ts WalletSigner uses). Checks: a wallet-held phone key
// creates a wallet and sends with a card tap; a wallet that changes the transaction or doesn't sign is refused.
// Usage (from app/):  FUND_FROM=<funded devnet keypair> npx tsx scripts/wallet-signer-e2e.ts   (~0.06 SOL)
import fs from 'node:fs';
import os from 'node:os';
import { ComputeBudgetProgram, Keypair, LAMPORTS_PER_SOL, SystemProgram, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { concat, hex, randomBytes, sha256 } from '../src/chain/bytes';
import { generateKey, toBytes } from '../src/chain/rsa';
import { fddaSign, type TestSecret } from '../src/chain/testcard';
import { conn, humanError, mergeExternalSignature, sendTx, type ExternalSigner } from '../src/chain/rpc';
import * as V from '../src/chain/vault';
import { toRaw } from '../src/chain/tokens';

const path = (process.env.FUND_FROM ?? '').replace(/^~/, os.homedir());
const funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path, 'utf8'))));
let pass = 0;
let fail = 0;
const ok = (name: string, cond: boolean, extra = '') => {
  if (cond) pass++;
  else fail++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};

type Mode = 'honest' | 'tamper' | 'nosign';
/** A wallet app reached over MWA: gets bytes, returns bytes. Its key never leaves it. */
class SimWallet implements ExternalSigner {
  calls = 0;
  mode: Mode = 'honest';
  constructor(private key = Keypair.generate()) {}
  get publicKey() {
    return this.key.publicKey;
  }
  async signTransaction(tx: VersionedTransaction) {
    this.calls++;
    const copy = VersionedTransaction.deserialize(tx.serialize());
    if (this.mode === 'tamper') {
      // e.g. a wallet that adds its own priority fee instruction
      const msg = TransactionMessage.decompile(copy.message);
      msg.instructions.unshift(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }));
      const t = new VersionedTransaction(msg.compileToV0Message());
      t.sign([this.key]);
      return mergeExternalSignature(tx, t, this.publicKey);
    }
    if (this.mode === 'honest') copy.sign([this.key]);
    return mergeExternalSignature(tx, copy, this.publicKey);
  }
}

function testCard() {
  const k = generateKey(1024);
  const modulus = toBytes(k.n, 128);
  const secret: TestSecret = { n: k.n.toString(16), d: k.d.toString(16), data: hex(concat([0x01], randomBytes(4), [0x20, 0x00])) };
  return { modulus, secret, keyHash: hex(sha256(modulus)) };
}

async function main() {
  const phone = new SimWallet();
  await sendTx([SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: phone.publicKey, lamports: 0.05 * LAMPORTS_PER_SOL })], [funder]);
  const card = testCard();

  phone.calls = 0;
  const { keys: v } = await V.createVault(phone, card.modulus);
  const st = await V.loadVault(v);
  ok('W1 wallet-held phone key creates the wallet (owner = wallet account)', !!st && st.config.owner.equals(phone.publicKey), `${phone.calls} wallet approval(s)`);
  await sendTx([SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: v.vaultPda, lamports: 0.01 * LAMPORTS_PER_SOL })], [funder]);

  const to = Keypair.generate().publicKey;
  const amount = toRaw('0.002', 9);
  phone.calls = 0;
  const p = await V.prepareSend(v, phone, { kind: 'sol', to, amount });
  const c = (await V.loadVault(v))!.cards[0];
  await V.approveAndExecute(v, phone, p, { keyHash: card.keyHash, tap: fddaSign(card.secret, p.challenge, c.lastAtc + 1) });
  ok('W2 send with wallet-held phone key + card tap arrives', (await conn.getBalance(to, 'confirmed')) === Number(amount), `${phone.calls} wallet approval(s) per send`);

  phone.mode = 'tamper';
  try {
    await V.freeze(v, phone);
    ok('W3 wallet that changes the transaction is refused', false, 'unexpectedly sent');
  } catch (e) {
    ok('W3 wallet that changes the transaction is refused', /changed the transaction/.test(humanError(e)), humanError(e));
  }
  phone.mode = 'nosign';
  try {
    await V.freeze(v, phone);
    ok('W4 wallet that returns no signature is refused', false, 'unexpectedly sent');
  } catch (e) {
    ok('W4 wallet that returns no signature is refused', /didn’t sign/.test(humanError(e)), humanError(e));
  }
  ok('W5 nothing changed on chain after the refused attempts', !(await V.loadVault(v))!.config.frozen);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
