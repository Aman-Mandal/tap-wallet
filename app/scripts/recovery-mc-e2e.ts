// End-to-end test of (1) lost-phone recovery onto a NEW phone (card + recovery phrase → ReplaceOwner → old phone key
// removed, phrase retired) and (2) Mastercard-style cards (INTERNAL AUTHENTICATE over the locked 4-byte code alone,
// card-vault v5.2), through the app's own src/chain code with software test cards. Waits are shortened (5 s) by the
// wallet's own policy. Needs card-vault v5.2: run against a local validator until devnet is upgraded.
// Usage (from app/):  EXPO_PUBLIC_RPC_URL=http://127.0.0.1:8899 FUND_FROM=<funded keypair> npx tsx scripts/recovery-mc-e2e.ts
import fs from 'node:fs';
import os from 'node:os';
import { Keypair, LAMPORTS_PER_SOL, SystemProgram } from '@solana/web3.js';
import * as multisig from '@sqds/multisig';
import { concat, hex, randomBytes, sha256 } from '../src/chain/bytes';
import { POLICY, RPC_URL } from '../src/chain/config';
import { generateKey, toBytes } from '../src/chain/rsa';
import { fddaSign, iaSign, type TestSecret } from '../src/chain/testcard';
import { conn, humanError, sendTx } from '../src/chain/rpc';
import { signatureMatches } from '../src/chain/emv';
import * as V from '../src/chain/vault';
import { keyFromWords, newRecoveryPhrase } from '../src/chain/recovery';
import { toRaw } from '../src/chain/tokens';

const path = (process.env.FUND_FROM ?? '').replace(/^~/, os.homedir());
const funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(path, 'utf8'))));
const FAST: V.Policy = { ...POLICY, enroll: 5, recovery: 5, long: 10, addrDelay: 5, window: 600 };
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
    const logs = ((e as { logs?: string[] }).logs ?? []).join(' ');
    ok(name, want.test(h) || want.test(logs) || want.test(String((e as Error)?.message)), h);
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fund = (to: Keypair['publicKey'], sol: number) => sendTx([SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: to, lamports: Math.round(sol * LAMPORTS_PER_SOL) })], [funder]);

function card(bits = 1024) {
  const k = generateKey(bits);
  const secret: TestSecret = { n: k.n.toString(16), d: k.d.toString(16), data: hex(concat([0x01], randomBytes(4), [0x20, 0x00])) };
  const modulus = toBytes(k.n, bits / 8);
  return { secret, modulus, keyHash: hex(sha256(modulus)), len: bits / 8 };
}
type TC = ReturnType<typeof card>;
const atcOf = async (v: V.VaultKeys, c: TC) => (await V.loadVault(v))!.cards.find((x) => x.keyHash === c.keyHash)!.lastAtc;
/** Plain (84-bit) Visa-like tap. */
const plainTap = async (v: V.VaultKeys, c: TC, challenge: Buffer) => ({ keyHash: c.keyHash, tap: fddaSign(c.secret, challenge, (await atcOf(v, c)) + 1) });
/** Locked-code Visa-like tap: signs code · amount 0 · currency (term8 = those 8 bytes). */
const lockedVisaTap = async (v: V.VaultKeys, c: TC, challenge: Buffer) => ({ keyHash: c.keyHash, tap: { ...fddaSign(c.secret, challenge, (await atcOf(v, c)) + 1), term8: Buffer.from(challenge.subarray(4, 12)) } });
/** Mastercard-like tap: INTERNAL AUTHENTICATE over the 4-byte code only. */
const mcTap = (c: TC, challenge: Buffer) => ({ keyHash: c.keyHash, tap: iaSign(c.secret, challenge.subarray(0, 4), c.len) });

(async () => {
  console.log('RPC', RPC_URL.replace(/api-key=[^&]+/, 'api-key=…'));

  // ================= 1. lost phone → new phone =================
  const oldPhone = Keypair.generate();
  await fund(oldPhone.publicKey, 0.05);
  const c1 = card();
  const words = newRecoveryPhrase().words;
  const rec = keyFromWords(words);
  const { keys: v } = await V.createVault(oldPhone, c1.modulus, rec.publicKey, FAST);
  await fund(v.vaultPda, 0.02);
  let st = (await V.loadVault(v))!;
  ok('R1 wallet created with a recovery phrase key (instant at creation)', !!st.config.backup?.equals(rec.publicKey) && st.config.policy.recovery === 5);

  // the NEW phone: knows only the 12 words and has the card
  const newPhone = Keypair.generate();
  await fund(newPhone.publicKey, 0.05);
  const typed = keyFromWords(words);
  const found = await V.findVaultByRecovery(typed.publicKey);
  ok('R2 the new phone finds the wallet from the phrase alone', !!found && found.msPda.equals(v.msPda));
  ok('R3 an unknown phrase finds nothing', (await V.findVaultByRecovery(Keypair.generate().publicKey)) === null);

  // start + cancel by a card (the real owner stopping a thief's recovery), then start again
  let action = V.nextActionPda(v, st.config.actionNonce);
  let ch = V.actionChallenge(v, V.purpose.start(action, V.KIND.REPLACE_OWNER, newPhone.publicKey.toBuffer()));
  await V.startRecovery(v, newPhone, typed, await plainTap(v, c1, ch), action);
  st = (await V.loadVault(v))!;
  const a1 = st.actions.find((a) => a.address.equals(action));
  ok('R4 card + phrase start "move to the new phone" (new phone pays, is not a member yet)', !!a1 && a1.kind === V.KIND.REPLACE_OWNER && a1.status === 0 && a1.starters === 6);
  await expectErr('R5 the OLD phone cannot cancel its own removal', () => V.cancelAction(v, oldPhone, action), /not allowed|113|authorized|denied|Something went wrong/i);
  const cch = V.actionChallenge(v, V.purpose.cancel(action));
  await V.cancelActionWithCard(v, oldPhone, action, await plainTap(v, c1, cch));
  st = (await V.loadVault(v))!;
  ok('R6 any card can stop it (status cancelled)', st.actions.find((a) => a.address.equals(action))?.status === 2);

  // start again on the locked path (what the app always uses on a new phone: works for every card kind); the phrase
  // key signs the lock because the new phone is not the owner yet
  action = V.nextActionPda(v, st.config.actionNonce);
  const h = V.actionHash(v, V.purpose.start(action, V.KIND.REPLACE_OWNER, newPhone.publicKey.toBuffer()));
  await V.lockTap(v, newPhone, h, typed);
  ch = V.lockedChallenge(await V.revealCode(v, h), '0356');
  await V.startRecovery(v, newPhone, typed, await lockedVisaTap(v, c1, ch), action);
  ok('R7 recovery restarted with a locked-code tap (lock signed by the phrase key)', (await V.loadVault(v))!.actions.some((a) => a.address.equals(action) && a.status === 0));
  st = (await V.loadVault(v))!;
  const pend = st.actions.find((a) => a.address.equals(action))!;
  await expectErr('R8 executing before the wait is refused', () => V.executeAction(v, newPhone, pend), /.+/);
  await sleep(6500);
  await V.executeAction(v, newPhone, pend);
  st = (await V.loadVault(v))!;
  const ms = await multisig.accounts.Multisig.fromAccountAddress(conn, v.msPda);
  const members = ms.members.map((m) => m.key.toBase58());
  ok('R9 after the wait the new phone is the owner', st.config.owner.equals(newPhone.publicKey));
  ok('R10 old phone key removed from the wallet, new one added', !members.includes(oldPhone.publicKey.toBase58()) && members.includes(newPhone.publicKey.toBase58()) && members.length === 2);
  ok('R11 the recovery phrase is retired (single use)', st.config.backup === null);
  ok('R12 the phrase no longer finds the wallet', (await V.findVaultByRecovery(typed.publicKey)) === null);
  ok('R13 the new phone finds its wallet by its own key', !!(await V.findVaultByOwner(newPhone.publicKey))?.msPda.equals(v.msPda));
  await expectErr('R14 the old phone can no longer propose a payment', () => V.prepareSend(v, oldPhone, { kind: 'sol', to: Keypair.generate().publicKey, amount: toRaw('0.002', 9) }), /no longer the owner|NotAMember|Unauthorized|Something went wrong/i);
  const to = Keypair.generate().publicKey;
  const p = await V.prepareSend(v, newPhone, { kind: 'sol', to, amount: toRaw('0.002', 9) });
  await V.approveAndExecute(v, newPhone, p, await plainTap(v, c1, p.challenge));
  ok('R15 the new phone + the card send money', (await conn.getBalance(to, 'confirmed')) === 2_000_000);
  // a new phrase for the recovered wallet: phone + card, waits recovery_delay
  const rec2 = keyFromWords(newRecoveryPhrase().words);
  const a2 = V.nextActionPda(v, st.config.actionNonce);
  const ch2 = V.actionChallenge(v, V.purpose.start(a2, V.KIND.SET_BACKUP, rec2.publicKey.toBuffer()));
  await V.startAction(v, newPhone, a2, V.KIND.SET_BACKUP, rec2.publicKey.toBuffer(), await plainTap(v, c1, ch2));
  await sleep(6500);
  await V.executeAction(v, newPhone, (await V.loadVault(v))!.actions.find((a) => a.address.equals(a2))!);
  ok('R16 a new recovery phrase is set after the wait', !!(await V.loadVault(v))!.config.backup?.equals(rec2.publicKey));

  // ================= 2. Mastercard-like card (v5.2) =================
  const phone = Keypair.generate();
  await fund(phone.publicKey, 0.05);
  const mc = card(1152);
  const { keys: vm } = await V.createVault(phone, mc.modulus, undefined, FAST);
  await fund(vm.vaultPda, 0.02);
  ok('M1 wallet with a 1152-bit Mastercard-like card', !!(await V.loadVault(vm))?.cards.some((c) => c.keyHash === mc.keyHash));
  const to2 = Keypair.generate().publicKey;
  const pm = await V.prepareSend(vm, phone, { kind: 'sol', to: to2, amount: toRaw('0.003', 9) }, { lock: { currency: '0840' } });
  const t = mcTap(mc, pm.challenge);
  ok('M2 the phone recognises the card from a code-only signature', signatureMatches(t.tap.signature, mc.modulus, pm.challenge.subarray(0, 4), t.tap.cardData) && !signatureMatches(t.tap.signature, mc.modulus, pm.challenge, t.tap.cardData));
  await V.approveAndExecute(vm, phone, pm, t);
  ok('M3 Mastercard-style locked tap approves a send', (await conn.getBalance(to2, 'confirmed')) === 3_000_000);
  const pm2 = await V.prepareSend(vm, phone, { kind: 'sol', to: to2, amount: toRaw('0.001', 9) });
  await expectErr('M4 without a lock the same kind of signature is refused', () => V.approveAndExecute(vm, phone, pm2, { keyHash: mc.keyHash, tap: { ...iaSign(mc.secret, pm2.challenge.subarray(0, 4), mc.len), term8: undefined } }), /signed something else|Something went wrong|invalid|error/i);
  // freeze + unfreeze with the Mastercard card (action path, locked)
  await V.freeze(vm, phone);
  const fz = (await V.loadVault(vm))!.config;
  const hu = V.actionHash(vm, V.purpose.unfreeze(fz.freezeGen));
  await V.lockTap(vm, phone, hu);
  const chu = V.lockedChallenge(await V.revealCode(vm, hu), '0840');
  await V.unfreeze(vm, phone, mcTap(mc, chu));
  ok('M5 unfreeze with phone + Mastercard-style tap', !(await V.loadVault(vm))!.config.frozen);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('FATAL', humanError(e), (e as Error)?.message, ((e as { logs?: string[] }).logs ?? []).slice(-8).join('\n'));
  process.exit(1);
});
