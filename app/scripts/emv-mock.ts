// Mock-card test of the app's EMV code (src/chain/emv.ts CardSession) for Mastercard-style cards, no phone needed:
// a simulated chip answers the real APDUs (PPSE, SELECT, GPO, READ RECORD, INTERNAL AUTHENTICATE) with a certificate
// chain built like EMV (test CA 1408 → issuer 1280 with remainder → card 1152 with remainder, e = 3, DDOL 9F37 04,
// dynamic data 08 || random). Then the card key it read is enrolled and its tap approves a locked send ON CHAIN.
// No real card data anywhere (made-up card number in the mock certificate, never printed).
// Usage (from app/):  EXPO_PUBLIC_RPC_URL=http://127.0.0.1:8899 FUND_FROM=<funded keypair> npx tsx scripts/emv-mock.ts
import fs from 'node:fs';
import os from 'node:os';
import { Keypair, LAMPORTS_PER_SOL, SystemProgram } from '@solana/web3.js';
import { Buffer, concat, fromHex, hex, randomBytes, sha1 } from '../src/chain/bytes';
import { addTestCaKey, CardError, CardSession, signatureMatches, signedTerminal } from '../src/chain/emv';
import { generateKey, modpow, toBig, toBytes, type RsaKey } from '../src/chain/rsa';
import { POLICY } from '../src/chain/config';
import { conn, humanError, sendTx } from '../src/chain/rpc';
import * as V from '../src/chain/vault';
import { toRaw } from '../src/chain/tokens';

let pass = 0;
let fail = 0;
const ok = (name: string, cond: boolean, extra = '') => {
  if (cond) pass++;
  else fail++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};

// ---------- TLV encoding ----------
const len = (n: number) => (n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff]);
const tlv = (tag: string, ...v: Uint8Array[]) => {
  const val = concat(...v);
  return concat(fromHex(tag), len(val.length), val);
};
const sign = (k: RsaKey, m: Uint8Array, n: number) => toBytes(modpow(toBig(m), k.d, k.n), n);
const RID = 'A000000004';
const IDX = 'F1';

type MockOpts = { ddol?: string; refuseIa?: boolean; badIa?: boolean };
function makeCard(opts: MockOpts = {}) {
  const ca = generateKey(1408);
  const iss = generateKey(1280);
  const icc = generateKey(1152);
  const nca = 176;
  const ni = 160;
  const nicc = 144;
  addTestCaKey(RID, IDX, ca.n.toString(16).padStart(nca * 2, '0'));
  const issMod = toBytes(iss.n, ni);
  const iccMod = toBytes(icc.n, nicc);
  // issuer certificate (format 02), signed by the CA
  const issField = issMod.subarray(0, nca - 36);
  const issRem = issMod.subarray(nca - 36);
  const iexp = Buffer.from([3]);
  const ib = concat([0x02], fromHex('55555555'), fromHex('1230'), fromHex('000001'), [0x01, 0x01, ni, 1], issField);
  const issCert = sign(ca, concat([0x6a], ib, sha1(ib, issRem, iexp), [0xbc]), nca);
  // card certificate (format 04), signed by the issuer (made-up card number)
  const iccField = iccMod.subarray(0, ni - 42);
  const iccRem = iccMod.subarray(ni - 42);
  const cb = concat([0x04], fromHex('5555000000000000FFFF'), fromHex('1230'), fromHex('000001'), [0x01, 0x01, nicc, 1], iccField);
  const iccCert = sign(iss, concat([0x6a], cb, sha1(cb, iccRem, iexp), [0xbc]), ni);
  const aid = fromHex('A0000000041010');
  const rec1 = tlv('70', tlv('8F', fromHex(IDX)), tlv('90', issCert), tlv('92', issRem), tlv('9F32', iexp));
  const rec2 = tlv('70', tlv('9F46', iccCert), tlv('9F47', iexp), tlv('9F48', iccRem), tlv('9F49', fromHex(opts.ddol ?? '9F3704')), tlv('5F28', fromHex('0840')), tlv('9F42', fromHex('0840')));
  let iaCount = 0;
  const ok9000 = (d: Uint8Array) => concat(d, [0x90, 0x00]);
  const transceive = async (apdu: Uint8Array): Promise<Uint8Array> => {
    const a = Buffer.from(apdu);
    if (a[1] === 0xa4) {
      const name = a.subarray(5, 5 + a[4]);
      if (name.toString() === '2PAY.SYS.DDF01') return ok9000(tlv('6F', tlv('84', name), tlv('A5', tlv('BF0C', tlv('61', tlv('4F', aid))))));
      if (name.equals(aid)) return ok9000(tlv('6F', tlv('84', aid), tlv('A5', tlv('50', Buffer.from('MOCKCARD')))));
      return Buffer.from([0x6a, 0x82]);
    }
    if (a[1] === 0xa8) return ok9000(tlv('77', tlv('82', fromHex('1980')), tlv('94', fromHex('08010200'))));
    if (a[1] === 0xb2) return a[2] === 1 ? ok9000(rec1) : a[2] === 2 ? ok9000(rec2) : Buffer.from([0x6a, 0x83]);
    if (a[1] === 0x88) {
      if (opts.refuseIa) return Buffer.from([0x6d, 0x00]);
      iaCount++;
      const un = a.subarray(5, 5 + a[4]);
      const dyn = concat([8], randomBytes(8));
      const body = concat([0x05, 0x01, dyn.length], dyn, Buffer.alloc(nicc - 21 - 4 - dyn.length, 0xbb));
      const signed = opts.badIa ? concat(un, [0]) : un;
      return ok9000(tlv('80', sign(icc, concat([0x6a], body, sha1(body, signed), [0xbc]), nicc)));
    }
    return Buffer.from([0x6d, 0x00]);
  };
  return { transceive, iccMod, iaCount: () => iaCount };
}

(async () => {
  // ---- 1. enrollment read + sign, card only ----
  const m = makeCard();
  const info = await new CardSession(m.transceive).readKey();
  ok('E1 Mastercard-like card: chain verified on the phone (with certificate remainders), key returned', info.modulus.equals(m.iccMod));
  ok('E2 kind = ia (INTERNAL AUTHENTICATE), own country/currency read', info.sig === 'ia' && info.currency === '0840' && info.country === '0840', `${info.sig} ${info.country}/${info.currency}`);
  const code = randomBytes(4);
  const challenge = concat(code, Buffer.alloc(6), fromHex('0840'));
  const tap = await new CardSession(m.transceive).sign(challenge, info.country);
  ok('E3 sign(): INTERNAL AUTHENTICATE over the code alone, nothing after it, no card data', !!tap.term8 && tap.term8.length === 0 && tap.cardData.length === 0);
  ok('E4 the phone checks it against the code (and not the 12 bytes)', signatureMatches(tap.signature, m.iccMod, signedTerminal(challenge, tap), tap.cardData) && !signatureMatches(tap.signature, m.iccMod, challenge, tap.cardData));

  const refuse = async (o: MockOpts, want: RegExp, name: string) => {
    try {
      await new CardSession(makeCard(o).transceive).readKey();
      ok(name, false, 'accepted');
    } catch (e) {
      ok(name, e instanceof CardError && want.test(e.message), (e as Error).message);
    }
  };
  await refuse({ ddol: '9F37049F0206' }, /can’t sign on tap/, 'E5 a card whose INTERNAL AUTHENTICATE needs more than the 4-byte number is refused');
  await refuse({ refuseIa: true }, /can’t sign on tap/, 'E6 a card that refuses INTERNAL AUTHENTICATE is refused');
  await refuse({ badIa: true }, /didn’t check out/, 'E7 a signature not over our number is refused at enrollment');

  // ---- 2. on chain (needs card-vault v5.2): enroll the key read above, approve a locked send with a mock tap ----
  const path = (process.env.FUND_FROM ?? '').replace(/^~/, os.homedir());
  if (!path) {
    console.log('      (no FUND_FROM: on-chain part skipped)');
  } else {
    const funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path, 'utf8'))));
    const phone = Keypair.generate();
    await sendTx([SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: phone.publicKey, lamports: 0.05 * LAMPORTS_PER_SOL })], [funder]);
    const { keys: v, keyHash } = await V.createVault(phone, info.modulus, undefined, { ...POLICY });
    await sendTx([SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: v.vaultPda, lamports: 0.02 * LAMPORTS_PER_SOL })], [funder]);
    const to = Keypair.generate().publicKey;
    const p = await V.prepareSend(v, phone, { kind: 'sol', to, amount: toRaw('0.004', 9) }, { lock: { currency: info.currency } });
    const t = await new CardSession(m.transceive).sign(p.challenge, info.country);
    await V.approveAndExecute(v, phone, p, { keyHash, tap: { ...t, term8: t.term8 ?? Buffer.from(p.challenge.subarray(4, 12)) } });
    ok('C1 a send approved by the mock card through CardSession arrives on chain', (await conn.getBalance(to, 'confirmed')) === 4_000_000);
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('FATAL', humanError(e), (e as Error)?.stack);
  process.exit(1);
});
void hex;
