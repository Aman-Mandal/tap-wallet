// Devnet end-to-end test of the wallet's chain layer (src/chain/*) — the same code the app runs, minus React Native.
// Usage (from app/):  FUND_FROM=<funded devnet keypair> npx tsx scripts/chain-e2e.ts
// RPC: EXPO_PUBLIC_RPC_URL (e.g. from .env.local) or public devnet. Cost: ~0.12 SOL from FUND_FROM. Test cards are
// software keys (src/chain/testcard.ts); nothing card-identifying is involved.
// Sponsor mode: also set EXPO_PUBLIC_SPONSOR_URL=http://localhost:8787 (sponsor/ running) — the phone key and the wallet
// are then funded by the sponsor through the app's own client (src/chain/sponsor.ts), and its limits are checked.
import fs from 'node:fs';
import os from 'node:os';
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import { Buffer, concat, hex, randomBytes, sha256, u64 } from '../src/chain/bytes';
import { POLICY, RPC_URL, TOKEN_PROGRAM } from '../src/chain/config';
import { generateKey, toBytes } from '../src/chain/rsa';
import { fddaSign, type TestSecret } from '../src/chain/testcard';
import { conn, humanError, sendTx } from '../src/chain/rpc';
import * as V from '../src/chain/vault';
import { loadHoldings, loadMeta, toRaw } from '../src/chain/tokens';
import { loadHistory } from '../src/chain/history';
import { signatureMatches } from '../src/chain/emv';
import { fundPhone, fundWallet, sponsorEnabled, SponsorError } from '../src/chain/sponsor';
import { isValidPhrase, keyFromWords, newRecoveryPhrase, normalizeWords } from '../src/chain/recovery';
import * as multisig from '@sqds/multisig';

const path = (process.env.FUND_FROM ?? '').replace(/^~/, os.homedir());
const funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path, 'utf8'))));
let pass = 0;
let fail = 0;
const ok = (name: string, cond: boolean, extra = '') => {
  if (cond) pass++;
  else fail++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
};
async function expectErr(name: string, fn: () => Promise<unknown>, want: RegExp) {
  try {
    await fn();
    ok(name, false, 'unexpectedly succeeded');
  } catch (e) {
    const h = humanError(e);
    ok(name, want.test(h), h);
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function testCard() {
  const t0 = Date.now();
  const k = generateKey(1024);
  const secret: TestSecret = { n: k.n.toString(16), d: k.d.toString(16), data: hex(concat([0x01], randomBytes(4), [0x20, 0x00])) };
  const modulus = toBytes(k.n, 128);
  return { secret, modulus, keyHash: hex(sha256(modulus)), ms: Date.now() - t0 };
}
async function tapFor(v: V.VaultKeys, card: ReturnType<typeof testCard>, challenge: Buffer) {
  const st = await V.loadVault(v);
  const c = st!.cards.find((x) => x.keyHash === card.keyHash)!;
  return { keyHash: card.keyHash, tap: fddaSign(card.secret, challenge, c.lastAtc + 1) };
}

(async () => {
  console.log('RPC', RPC_URL.replace(/api-key=[^&]+/, 'api-key=…'));
  const phone = Keypair.generate();
  const sponsorErr = async (fn: () => Promise<unknown>) => fn().then(() => 'ok', (e) => (e instanceof SponsorError ? e.code : String(e)));
  if (sponsorEnabled) {
    console.log('      sponsor mode:', process.env.EXPO_PUBLIC_SPONSOR_URL);
    ok('S1 wallet grant refused before the phone key was sponsored', (await sponsorErr(() => fundWallet(phone.publicKey.toBase58()))) === 'not_sponsored');
    const g = await fundPhone(phone.publicKey.toBase58());
    ok('S2 sponsor funds a new phone key with 0.1 SOL', (await conn.getBalance(phone.publicKey, 'confirmed')) === 0.1 * LAMPORTS_PER_SOL, `sig ${g.signature?.slice(0, 12)}…`);
    ok('S3 second phone request refused (still has enough)', (await sponsorErr(() => fundPhone(phone.publicKey.toBase58()))) === 'not_low');
    ok('S4 wallet grant refused while no wallet exists yet', (await sponsorErr(() => fundWallet(phone.publicKey.toBase58()))) === 'no_wallet');
    // The rest of this test does far more than a tester (freezes, actions, a token mint): top up from FUND_FROM.
    await sendTx([SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: phone.publicKey, lamports: 0.03 * LAMPORTS_PER_SOL })], [funder]);
  } else {
    await sendTx([SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: phone.publicKey, lamports: 0.12 * LAMPORTS_PER_SOL })], [funder]);
  }
  const card1 = testCard();
  const card2 = testCard();
  console.log(`      test-card keygen ${card1.ms} ms / ${card2.ms} ms (node)`);

  // 1. account creation: multisig + InitConfig + first card in one tx
  const { keys: v } = await V.createVault(phone, card1.modulus);
  let st = await V.loadVault(v);
  ok('T1 wallet created with the first card active', !!st && st.config.cardsActive === 1 && st.cards[0]?.keyHash === card1.keyHash);
  ok('T2 policy: send_delay 0 (big-payment protection off), ttl 900', st!.config.policy.sendDelay === 0 && st!.config.policy.ttl === 900);
  ok('T3 owner is the phone key', st!.config.owner.equals(phone.publicKey));
  ok('T4 card key stored on chain equals the card modulus', st!.cards[0].modulus.equals(card1.modulus));
  const found = await V.findVaultByOwner(phone.publicKey);
  ok('T5 wallet can be found again from the phone key', !!found && found.msPda.equals(v.msPda));

  if (sponsorEnabled) {
    await fundWallet(phone.publicKey.toBase58());
    ok('S5 sponsor funds the new wallet with 0.2 SOL', (await conn.getBalance(v.vaultPda, 'confirmed')) === 0.2 * LAMPORTS_PER_SOL);
    ok('S6 second wallet grant refused', (await sponsorErr(() => fundWallet(phone.publicKey.toBase58()))) === 'already_funded');
  } else {
    await sendTx([SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: v.vaultPda, lamports: 0.03 * LAMPORTS_PER_SOL })], [funder]);
  }
  const msAcc = await multisig.accounts.Multisig.fromAccountAddress(conn, v.msPda);
  ok('R1 new wallets set the phone key as Squads rent collector', !!msAcc.rentCollector?.equals(phone.publicKey));

  // 2. SOL send: propose → tap → approve + execute in one tx
  const to = Keypair.generate().publicKey;
  const amount = toRaw('0.005', 9);
  const p = await V.prepareSend(v, phone, { kind: 'sol', to, amount });
  const t1 = await tapFor(v, card1, p.challenge);
  ok('T6 local signature check identifies the card', signatureMatches(t1.tap.signature, card1.modulus, p.challenge, t1.tap.cardData) && !signatureMatches(t1.tap.signature, card2.modulus, p.challenge, t1.tap.cardData));
  const sig = await V.approveAndExecute(v, phone, p, t1);
  const cu = (await conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }))?.meta?.computeUnitsConsumed;
  ok('T7 SOL send arrives', (await conn.getBalance(to, 'confirmed')) === Number(amount), `approve+execute CU ${cu}`);
  const txAcc = multisig.getTransactionPda({ multisigPda: v.msPda, index: p.index })[0];
  const propAcc = multisig.getProposalPda({ multisigPda: v.msPda, transactionIndex: p.index })[0];
  const rentLocked = ((await conn.getAccountInfo(txAcc))?.lamports ?? 0) + ((await conn.getAccountInfo(propAcc))?.lamports ?? 0);
  const before = await conn.getBalance(phone.publicKey, 'confirmed');
  await V.reclaimRent(v, phone, p.index);
  const after = await conn.getBalance(phone.publicKey, 'confirmed');
  ok(
    'R2 send accounts closed after execution, rent back to the phone key',
    !(await conn.getAccountInfo(txAcc)) && !(await conn.getAccountInfo(propAcc)) && after - before === rentLocked - 5000,
    `${(rentLocked / LAMPORTS_PER_SOL).toFixed(5)} SOL per send returned`,
  );

  // 3. replayed tap on a fresh proposal is refused, with a human message
  const p2 = await V.prepareSend(v, phone, { kind: 'sol', to, amount });
  await expectErr('T8 a tap made for an earlier payment cannot approve a new one', () => V.approveAndExecute(v, phone, p2, t1), /already used|signed something else/);
  await expectErr('T9 tap signed for another payment rejected', async () => V.approveAndExecute(v, phone, p2, { keyHash: card1.keyHash, tap: fddaSign(card1.secret, p.challenge, 50) }), /signed something else/);
  await expectErr('T10 overspend rejected before anything moves', async () => {
    const p3 = await V.prepareSend(v, phone, { kind: 'sol', to, amount: toRaw('5', 9) });
    return V.approveAndExecute(v, phone, p3, await tapFor(v, card1, p3.challenge));
  }, /Not enough balance/);

  // 4. freeze (phone alone) blocks sends; unfreeze needs phone + card
  await V.freeze(v, phone);
  st = await V.loadVault(v);
  ok('T11 frozen by the phone alone', st!.config.frozen);
  await expectErr('T12 send while frozen rejected', async () => {
    const p4 = await V.prepareSend(v, phone, { kind: 'sol', to, amount });
    return V.approveAndExecute(v, phone, p4, await tapFor(v, card1, p4.challenge));
  }, /frozen/);
  const ch = V.actionChallenge(v, V.purpose.unfreeze(st!.config.freezeGen));
  await V.unfreeze(v, phone, await tapFor(v, card1, ch));
  st = await V.loadVault(v);
  ok('T13 unfrozen with phone + card tap', !st!.config.frozen);

  // 5. add a second card: phone + card1 start a time-locked AddCard (48 h), then cancel it
  const action = V.nextActionPda(v, st!.config.actionNonce);
  const payload = Buffer.from(card2.keyHash, 'hex');
  const tapAdd = await tapFor(v, card1, V.actionChallenge(v, V.purpose.start(action, V.KIND.ADD_CARD, payload)));
  await V.startAction(v, phone, action, V.KIND.ADD_CARD, payload, tapAdd);
  st = await V.loadVault(v);
  const a = st!.actions.find((x) => x.address.equals(action));
  ok('T14 AddCard pending, ready after the wallet enroll delay (24 h for new wallets)', !!a && a.status === 0 && a.readyAt - a.createdAt === POLICY.enroll && POLICY.enroll === 24 * 3600);
  await expectErr('T15 executing before the time-lock is refused', () => V.executeAction(v, phone, a!, { modulus: card2.modulus }), /Not ready/);
  await V.cancelAction(v, phone, action);
  st = await V.loadVault(v);
  ok('T16 phone cancels the pending AddCard', st!.actions.find((x) => x.address.equals(action))?.status === 2);
  await V.closeAction(v, phone, action, st!.config.owner);
  ok('T17 finished action closed (rent back)', !(await conn.getAccountInfo(action)));

  // 6. SPL token send (own test mint), recipient token account created by the phone
  const mint = Keypair.generate();
  const rentMint = await conn.getMinimumBalanceForRentExemption(82);
  const vaultAta = V.ataOf(v.vaultPda, mint.publicKey, TOKEN_PROGRAM);
  const W = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
  const R = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });
  await sendTx(
    [
      SystemProgram.createAccount({ fromPubkey: funder.publicKey, newAccountPubkey: mint.publicKey, lamports: rentMint, space: 82, programId: TOKEN_PROGRAM }),
      new TransactionInstruction({ programId: TOKEN_PROGRAM, keys: [W(mint.publicKey)], data: concat([20, 6], funder.publicKey.toBuffer(), [0]) }),
      new TransactionInstruction({ programId: new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'), data: Buffer.from([1]), keys: [{ pubkey: funder.publicKey, isSigner: true, isWritable: true }, W(vaultAta), R(v.vaultPda), R(mint.publicKey), R(SystemProgram.programId), R(TOKEN_PROGRAM)] }),
      new TransactionInstruction({ programId: TOKEN_PROGRAM, keys: [W(mint.publicKey), W(vaultAta), { pubkey: funder.publicKey, isSigner: true, isWritable: false }], data: concat([7], u64(5_000_000)) }),
    ],
    [funder, mint],
  );
  const hold = await loadHoldings(v.vaultPda);
  const h = hold.find((x) => x.id === mint.publicKey.toBase58());
  ok('T18 holdings: SOL + the test token', !!h && h.amount === 5 && hold[0].id === 'SOL');
  const sp = await V.prepareSend(v, phone, { kind: 'spl', to, amount: toRaw('1.25', 6), mint: mint.publicKey, decimals: 6, program: TOKEN_PROGRAM });
  await V.approveAndExecute(v, phone, sp, await tapFor(v, card1, sp.challenge));
  const dst = await conn.getTokenAccountBalance(V.ataOf(to, mint.publicKey, TOKEN_PROGRAM), 'confirmed');
  ok('T19 SPL send arrives (recipient account created by the phone)', dst.value.amount === '1250000');

  // 7. metadata (Jupiter) + history
  const meta = await loadMeta(['SOL', '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', mint.publicKey.toBase58()]);
  ok('T20 Jupiter: SOL + devnet USDC get logos and prices; unknown token none', !!meta.SOL.icon && (meta.SOL.price ?? 0) > 0 && meta['4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'].symbol === 'USDC' && meta[mint.publicKey.toBase58()].price === undefined);
  await sleep(1500);
  const hist = await loadHistory(v.vaultPda);
  ok('T21 history: the SOL send, the token send and both deposits', hist.some((x) => x.asset === 'SOL' && Math.abs(x.delta + 0.005) < 1e-9 && x.counterparty === to.toBase58()) && hist.some((x) => x.asset === mint.publicKey.toBase58() && x.delta === -1.25) && hist.some((x) => x.asset === 'SOL' && x.delta > 0.029));

  // 8. remove the only card with phone + that card (instant revoke)
  st = await V.loadVault(v);
  await V.revokeCard(v, phone, card1.keyHash, await tapFor(v, card1, V.actionChallenge(v, V.purpose.revoke(v, card1.keyHash, st!.config.controlGen))));
  st = await V.loadVault(v);
  ok('T22 card removed instantly with phone + card', st!.config.cardsActive === 0 && st!.cards[0].active === false);

  // ---- recovery phrase (card-vault v5): set at creation, used with the phone for a lost card; phone alone does nothing
  {
    const phone2 = Keypair.generate();
    await sendTx([SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: phone2.publicKey, lamports: 0.05 * LAMPORTS_PER_SOL })], [funder]);
    const rp = newRecoveryPhrase();
    const again = keyFromWords(normalizeWords(' ' + rp.words.join('  ').toUpperCase() + ' '));
    ok('P1 phrase: 12 valid words; typing it back (any case/spacing) gives the same key', rp.words.length === 12 && isValidPhrase(rp.words) && again.publicKey.equals(rp.publicKey));
    const c3 = testCard();
    const { keys: v2 } = await V.createVault(phone2, c3.modulus, rp.publicKey);
    let s2 = await V.loadVault(v2);
    ok('P2 wallet created with the recovery key set instantly (only its public key on chain)', !!s2?.config.backup?.equals(rp.publicKey));
    const c4 = testCard();
    await expectErr('P3 v5: the phone alone cannot add a card (found phone is useless)', () => V.startAction(v2, phone2, V.nextActionPda(v2, s2!.config.actionNonce), V.KIND.ADD_CARD, Buffer.from(c4.keyHash, 'hex')), /needs a second factor/);
    const wrong = newRecoveryPhrase();
    await expectErr('P4 a different phrase cannot act for this wallet', () => V.revokeCard(v2, phone2, c3.keyHash, { recovery: keyFromWords(wrong.words) }), /needs a second factor/);
    await V.revokeCard(v2, phone2, c3.keyHash, { recovery: keyFromWords(rp.words) });
    s2 = await V.loadVault(v2);
    ok('P5 lost card: phone + recovery phrase remove it instantly', s2!.config.cardsActive === 0 && !s2!.cards[0].active);
    await V.startAction(v2, phone2, V.nextActionPda(v2, s2!.config.actionNonce), V.KIND.ADD_CARD, Buffer.from(c4.keyHash, 'hex'), { recovery: keyFromWords(rp.words) });
    s2 = await V.loadVault(v2);
    const pa = s2!.actions.find((x) => x.kind === V.KIND.ADD_CARD && x.status === 0);
    ok('P6 phone + recovery phrase start AddCard for the new card (24 h, phrase recorded as a starter)', !!pa && pa.readyAt - pa.createdAt === POLICY.enroll && (pa.starters & 2) === 2);
  }

  // ---- "lock, then randomness" (cards that sign only amount 0, e.g. the HDFC Visa debit): the app's own src/chain code.
  // The test card stands in for such a card: it signs whatever 12 bytes it gets, here code(4) + amount 0 + INR.
  {
    const phone3 = Keypair.generate();
    await sendTx([SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: phone3.publicKey, lamports: 0.05 * LAMPORTS_PER_SOL })], [funder]);
    const c5 = testCard();
    const { keys: v3 } = await V.createVault(phone3, c5.modulus);
    await sendTx([SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: v3.vaultPda, lamports: 0.02 * LAMPORTS_PER_SOL })], [funder]);
    const locked = { lock: { currency: '0356' } };
    const lp1 = await V.prepareSend(v3, phone3, { kind: 'sol', to, amount }, locked);
    ok('L1 prepareSend locks the payment in the same transaction and reveals a 4-byte code', lp1.locked && lp1.challenge.length === 12 && lp1.challenge.subarray(4, 10).equals(Buffer.alloc(6)) && lp1.challenge.subarray(10).toString('hex') === '0356');
    const lt = await tapFor(v3, c5, lp1.challenge);
    const before = await conn.getBalance(to, 'confirmed');
    await V.approveAndExecute(v3, phone3, lp1, { keyHash: lt.keyHash, tap: { ...lt.tap, term8: lp1.challenge.subarray(4, 12) } });
    ok('L2 locked-code send arrives', (await conn.getBalance(to, 'confirmed')) === before + Number(amount));
    const lp2 = await V.prepareSend(v3, phone3, { kind: 'sol', to, amount });
    await expectErr('L3 the used code cannot approve another payment', async () => {
      const t = await tapFor(v3, c5, lp1.challenge);
      return V.approveAndExecute(v3, phone3, lp2, { keyHash: t.keyHash, tap: { ...t.tap, term8: lp1.challenge.subarray(4, 12) } });
    }, /expired or was already used|signed something else/);
    await V.freeze(v3, phone3);
    let s3 = await V.loadVault(v3);
    const h = V.actionHash(v3, V.purpose.unfreeze(s3!.config.freezeGen));
    await V.lockTap(v3, phone3, h);
    const ch = V.lockedChallenge(await V.revealCode(v3, h), '0356');
    const ut = await tapFor(v3, c5, ch);
    await V.unfreeze(v3, phone3, { keyHash: ut.keyHash, tap: { ...ut.tap, term8: ch.subarray(4, 12) } });
    s3 = await V.loadVault(v3);
    ok('L4 unfreeze (phone + card) with a locked code', !s3!.config.frozen);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('ABORT', humanError(e), e);
  process.exit(1);
});
