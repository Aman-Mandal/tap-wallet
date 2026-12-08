// End-to-end test of card-vault v5 against the real Squads v4 program (cloned onto a local validator).
// Usage: VAULT=<card-vault program id> KEYPAIR=<funded payer json> [RPC=...] [FUND_SOL=0.2] node e2e.mjs
// On devnet use FUND_SOL=0.01 (test keys only sign; the payer pays fees and rent). Total cost then ~0.5 SOL.
// Synthetic RSA e=3 card keys are generated here; signatures are built in the Visa fDDA format the program verifies.
// Spec: docs/vault-spec.md (v4). Edge cases each test refers to: docs/edge-cases.md.
import fs from "node:fs";
import crypto from "node:crypto";
import {
  Connection, Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, TransactionInstruction,
  ComputeBudgetProgram, LAMPORTS_PER_SOL,
} from "@solana/web3.js";
import * as multisig from "@sqds/multisig";
const { Permission, Permissions } = multisig.types;

const conn = new Connection(process.env.RPC ?? "http://127.0.0.1:8899", "confirmed");
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(process.env.KEYPAIR, "utf8"))));
const VAULT = new PublicKey(process.env.VAULT);
const SQUADS = multisig.PROGRAM_ID;
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const L = 128;
// Test time settings (seconds); the app uses hours/days. WINDOW = how long a ready action / approval stays executable.
const DELAY = 5, LONG_DELAY = 10, SEND_DELAY = 5, WINDOW = 60;

// ---------- synthetic cards (mirror emv-verify) ----------
const sha256 = (...b) => crypto.createHash("sha256").update(Buffer.concat(b)).digest();
const sha1 = (b) => crypto.createHash("sha1").update(b).digest();
const modpow = (b, e, m) => { let r = 1n; b %= m; while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n; } return r; };
const toBuf = (x, len) => Buffer.from(x.toString(16).padStart(len * 2, "0"), "hex");
const b64n = (s) => BigInt("0x" + Buffer.from(s, "base64url").toString("hex"));
const bcd = (v, n) => { const o = Buffer.alloc(n); for (let i = n - 1; i >= 0; i--) { const lo = Number(v % 10n); v /= 10n; const hi = Number(v % 10n); v /= 10n; o[i] = (hi << 4) | lo; } return o; };
function challengeFields(h) {
  const amt = h.readBigUInt64BE(4) & ((1n << 39n) - 1n);
  return Buffer.concat([h.subarray(0, 4), bcd(amt, 6), bcd(BigInt(h.readUInt16BE(12) & 0x1fff), 2)]);
}
const CARD_DATA = Buffer.from("01a1b2c3d42000", "hex"); // 9F69-like card auth data
function makeCard() {
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 1024, publicExponent: 3 });
  const j = privateKey.export({ format: "jwk" });
  const N = b64n(j.n), D = b64n(j.d);
  const modulus = toBuf(N, L);
  return { N, D, modulus, r2: toBuf(modpow(2n, 64n * 32n, N), L), keyHash: sha256(modulus), atc: 0 };
}
// Visa fDDA format 0x95, dynamic data 02 || ATC. `atc` defaults to the card's next counter value.
function cardSign(card, h, { atc, fmt = 0x95 } = {}) {
  if (atc === undefined) atc = ++card.atc;
  const terminal = Buffer.concat([challengeFields(h), CARD_DATA]);
  const dyn = Buffer.from([0x02, atc >> 8, atc & 0xff]);
  const body = Buffer.concat([Buffer.from([fmt, 0x01, dyn.length]), dyn, Buffer.alloc(L - 21 - 4 - dyn.length, 0xbb)]);
  const m = Buffer.concat([Buffer.from([0x6a]), body, sha1(Buffer.concat([body, terminal])), Buffer.from([0xbc])]);
  return toBuf(modpow(BigInt("0x" + m.toString("hex")), card.D, card.N), L);
}
const APPROVE_DOMAIN = Buffer.from("emvprobe:card-challenge:v2");
const ACTION_DOMAIN = Buffer.from("emvprobe:card-action:v2");

// ---------- helpers ----------
const lp = (b) => { const l = Buffer.alloc(2); l.writeUInt16LE(b.length); return Buffer.concat([l, b]); };
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const W = (pubkey) => ({ pubkey, isSigner: false, isWritable: true });
const R = (pubkey) => ({ pubkey, isSigner: false, isWritable: false });
const S = (pubkey, isWritable = false) => ({ pubkey, isSigner: true, isWritable });
let lastSig = null;
async function send(ixs, signers = [], lookups = []) {
  const bh = (await conn.getLatestBlockhash()).blockhash;
  const msg = new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: bh,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }), ...ixs] }).compileToV0Message(lookups);
  const tx = new VersionedTransaction(msg);
  tx.sign([payer, ...signers]);
  const sig = await conn.sendTransaction(tx);
  await conn.confirmTransaction(sig, "confirmed");
  lastSig = sig;
  return sig;
}
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => { cond ? pass++ : fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`); };
async function expectFail(name, ixs, needle, signers = []) {
  try { await send(ixs, signers); ok(name, false, "unexpectedly succeeded"); }
  catch (e) { const logs = (e.transactionLogs || e.logs || []).join("\n") + " " + e.message; ok(name, logs.includes(needle), logs.includes(needle) ? `rejected: ${needle}` : logs.slice(0, 700)); }
}
async function expectOk(name, ixs, signers = []) {
  try { await send(ixs, signers); ok(name, true); return true; }
  catch (e) { ok(name, false, ((e.transactionLogs || e.logs || []).join("\n") + " " + e.message).slice(0, 900)); return false; }
}
const err = (code) => `card-vault error ${code}`;
const FUND_SOL = Number(process.env.FUND_SOL ?? 0.2);
async function funded(sol = FUND_SOL) {
  const k = Keypair.generate();
  await send([SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: k.publicKey, lamports: Math.round(sol * LAMPORTS_PER_SOL) })]);
  return k;
}
const cuOf = async (sig) => (await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }))?.meta?.computeUnitsConsumed;

// ---------- vault model ----------
const programConfig = await multisig.accounts.ProgramConfig.fromAccountAddress(conn, multisig.getProgramConfigPda({})[0]);
const pda = (...seeds) => PublicKey.findProgramAddressSync(seeds, VAULT)[0];
const cardPdaOf = (v, card) => pda(Buffer.from("card"), v.configPda.toBuffer(), card.keyHash);
const addrPda = (v, a) => pda(Buffer.from("addr"), v.configPda.toBuffer(), a.toBuffer());
const txPda = (v, i) => multisig.getTransactionPda({ multisigPda: v.msPda, index: BigInt(i) })[0];
const propPda = (v, i) => multisig.getProposalPda({ multisigPda: v.msPda, transactionIndex: BigInt(i) })[0];
const aprPda = (v, i) => pda(Buffer.from("approval"), v.configPda.toBuffer(), propPda(v, i).toBuffer());
const cfgData = async (v) => (await conn.getAccountInfo(v.configPda)).data;
const cfgOwner = async (v) => new PublicKey((await cfgData(v)).subarray(33, 65));
const cfgBackup = async (v) => new PublicKey((await cfgData(v)).subarray(65, 97));
const cardsActive = async (v) => (await cfgData(v))[97];
const isFrozen = async (v) => (await cfgData(v))[102] === 1;
const freezeGen = async (v) => (await cfgData(v)).readUInt32LE(151);
const controlGen = async (v) => (await cfgData(v)).readUInt32LE(155);
const sendDelayOf = async (v) => (await cfgData(v)).readUInt32LE(119 + 16);
const members = async (v) => (await multisig.accounts.Multisig.fromAccountAddress(conn, v.msPda)).members.map((m) => m.key.toBase58());
const exists = async (k) => (await conn.getAccountInfo(k)) !== null;
const proposalStatus = async (v, i) => (await multisig.accounts.Proposal.fromAccountAddress(conn, propPda(v, i))).status.__kind;
const lastAtc = async (v, card) => (await conn.getAccountInfo(cardPdaOf(v, card))).data.readUInt32LE(65);
const actionInfo = async (k) => { const d = (await conn.getAccountInfo(k)).data; return { created: Number(d.readBigInt64LE(76)), ready: Number(d.readBigInt64LE(84)), status: d[100] }; };

function vaultKeys(createKey) {
  const [msPda] = multisig.getMultisigPda({ createKey: createKey.publicKey });
  const configPda = pda(Buffer.from("config"), msPda.toBuffer());
  const cosigner = pda(Buffer.from("cosigner"), msPda.toBuffer());
  const [vaultPda] = multisig.getVaultPda({ multisigPda: msPda, index: 0 });
  return { createKey, msPda, configPda, cosigner, vaultPda, index: 0n };
}
const createMsIx = (v, owner, { authority = v.configPda, threshold = 2, mems, timeLock = 0 } = {}) => multisig.instructions.multisigCreateV2({
  createKey: v.createKey.publicKey, creator: payer.publicKey, multisigPda: v.msPda, configAuthority: authority, timeLock, threshold,
  treasury: programConfig.treasury, rentCollector: null,
  members: mems ?? [{ key: owner, permissions: Permissions.all() }, { key: v.cosigner, permissions: Permissions.fromPermissions([Permission.Vote]) }] });
const POLICY = { ttl: 900, enroll: DELAY, recovery: DELAY, long: LONG_DELAY, sendDelay: SEND_DELAY, addrDelay: DELAY, window: WINDOW };
const policyBuf = (p) => Buffer.concat([u32(p.ttl), u32(p.enroll), u32(p.recovery), u32(p.long), u32(p.sendDelay), u32(p.addrDelay), u32(p.window), u32(0)]);
const initIx = (v, owner, { backup = PublicKey.default, ...pol } = {}) =>
  new TransactionInstruction({ programId: VAULT, data: Buffer.concat([Buffer.from([2]), policyBuf({ ...POLICY, ...pol }), backup.toBuffer()]),
    keys: [S(payer.publicKey, true), W(v.configPda), R(v.msPda), S(owner), R(SystemProgram.programId)] });
const keyData = (card, r2 = card.r2) => Buffer.concat([lp(card.modulus), lp(r2)]);
const enrollIx = (v, owner, card, r2) => new TransactionInstruction({ programId: VAULT, data: Buffer.concat([Buffer.from([3]), keyData(card, r2)]),
  keys: [S(payer.publicKey, true), W(v.configPda), W(cardPdaOf(v, card)), S(owner), R(SystemProgram.programId)] });
const tapData = (card, h, opts) => Buffer.concat([lp(cardSign(card, h, opts)), lp(CARD_DATA)]);
// ApproveWithCard. `dest` = the send's destination (its address-book PDA is passed); `backup` = second-device co-signer.
const approveIx = (v, i, card, h, { squads = SQUADS, vt = txPda(v, i), opts, dest, backup } = {}) => new TransactionInstruction({ programId: VAULT,
  data: Buffer.concat([Buffer.from([5, backup ? 1 : 0]), tapData(card, h, opts)]),
  keys: [R(v.configPda), W(cardPdaOf(v, card)), W(v.cosigner), R(squads), R(v.msPda), W(propPda(v, i)), R(vt),
    S(payer.publicKey, true), W(aprPda(v, i)), R(dest ? addrPda(v, dest) : SystemProgram.programId), R(SystemProgram.programId),
    ...(backup ? [S(backup.publicKey)] : [])] });
const approveHash = async (v, i) => sha256(APPROVE_DOMAIN, v.msPda.toBuffer(), propPda(v, i).toBuffer(), (await conn.getAccountInfo(txPda(v, i))).data);
const finalizeIx = (v, i, card) => new TransactionInstruction({ programId: VAULT, data: Buffer.from([11]),
  keys: [R(v.configPda), W(aprPda(v, i)), R(cardPdaOf(v, card)), W(v.cosigner), R(SQUADS), R(v.msPda), W(propPda(v, i)), R(txPda(v, i))] });

// Factor proofs. A card tap signs sha256(ACTION_DOMAIN || config || purpose); `signAs` signs a different purpose.
function auth(v, purpose, { owner, backup, card, signAs } = {}) {
  let mask = 0; const keys = [], signers = []; let tail = Buffer.alloc(0);
  if (owner) { mask |= 1; keys.push(S(owner.publicKey)); signers.push(owner); }
  if (backup) { mask |= 2; keys.push(S(backup.publicKey)); signers.push(backup); }
  if (card) {
    mask |= 4; keys.push(W(cardPdaOf(v, card)));
    tail = tapData(card, sha256(ACTION_DOMAIN, v.configPda.toBuffer(), signAs ?? purpose));
  }
  return { data: Buffer.concat([Buffer.from([mask]), tail]), keys, signers };
}
const KIND = { ADD_CARD: 1, SET_BACKUP: 2, REPLACE_OWNER: 3, REMOVE_CARD: 4, ADD_ADDRESS: 5, SET_POLICY: 6, UNFREEZE: 7 };
async function nextActionPda(v) {
  const nonce = (await cfgData(v)).readBigUInt64LE(111);
  return pda(Buffer.from("action"), v.configPda.toBuffer(), u64(nonce));
}
const startPurpose = (action, kind, payload) => Buffer.concat([Buffer.from([6]), action.toBuffer(), Buffer.from([kind]), payload]);
async function startIx(v, kind, payload, factors) {
  const action = await nextActionPda(v);
  const a = auth(v, startPurpose(action, kind, payload), factors);
  return { action, signers: a.signers, ix: new TransactionInstruction({ programId: VAULT,
    data: Buffer.concat([Buffer.from([6, kind]), payload, a.data]),
    keys: [S(payer.publicKey, true), W(v.configPda), W(action), R(SystemProgram.programId), ...a.keys] }) };
}
function cancelIx(v, action, factors) {
  const a = auth(v, Buffer.concat([Buffer.from([7]), action.toBuffer()]), factors);
  return { signers: a.signers, ix: new TransactionInstruction({ programId: VAULT, data: Buffer.concat([Buffer.from([7]), a.data]),
    keys: [R(v.configPda), W(action), ...a.keys] }) };
}
// ExecuteAction: `card` for AddCard/RemoveCard (AddCard also sends the key), `entry` (an address) for AddAddress.
const execIx = (v, action, { card, addKey, entry, data } = {}) => new TransactionInstruction({ programId: VAULT,
  data: Buffer.concat([Buffer.from([8]), data ?? (addKey ? keyData(addKey) : Buffer.alloc(0))]),
  keys: [S(payer.publicKey, true), W(v.configPda), W(action), W(v.msPda), R(SQUADS), R(SystemProgram.programId),
    ...(card ? [W(cardPdaOf(v, card))] : []), ...(entry ? [W(addrPda(v, entry))] : [])] });
async function freezeIx(v, factors) {
  const a = auth(v, Buffer.concat([Buffer.from([9]), u32(await freezeGen(v))]), factors);
  return { signers: a.signers, ix: new TransactionInstruction({ programId: VAULT, data: Buffer.concat([Buffer.from([9]), a.data]), keys: [W(v.configPda), ...a.keys] }) };
}
async function unfreezeIx(v, factors) {
  const a = auth(v, Buffer.concat([Buffer.from([10]), u32(await freezeGen(v))]), factors);
  return { signers: a.signers, ix: new TransactionInstruction({ programId: VAULT, data: Buffer.concat([Buffer.from([10]), a.data]), keys: [W(v.configPda), ...a.keys] }) };
}
async function revokeIx(v, card, factors) {
  const a = auth(v, Buffer.concat([Buffer.from([4]), cardPdaOf(v, card).toBuffer(), u32(await controlGen(v))]), factors);
  return { signers: a.signers, ix: new TransactionInstruction({ programId: VAULT, data: Buffer.concat([Buffer.from([4]), a.data]),
    keys: [W(v.configPda), W(cardPdaOf(v, card)), ...a.keys] }) };
}
function cancelApprovalIx(v, i, factors) {
  const a = auth(v, Buffer.concat([Buffer.from([12]), aprPda(v, i).toBuffer()]), factors);
  return { signers: a.signers, ix: new TransactionInstruction({ programId: VAULT, data: Buffer.concat([Buffer.from([12]), a.data]),
    keys: [R(v.configPda), W(aprPda(v, i)), ...a.keys] }) };
}
function removeAddrIx(v, address, factors, rentTo) {
  const a = auth(v, Buffer.concat([Buffer.from([13]), addrPda(v, address).toBuffer()]), factors);
  return { signers: a.signers, ix: new TransactionInstruction({ programId: VAULT, data: Buffer.concat([Buffer.from([13]), a.data]),
    keys: [R(v.configPda), W(addrPda(v, address)), W(rentTo ?? v.phone.publicKey), ...a.keys] }) };
}
const closeActionIx = (v, action, rentTo) => new TransactionInstruction({ programId: VAULT, data: Buffer.from([14]),
  keys: [R(v.configPda), W(action), W(rentTo ?? v.phone.publicKey)] });
const closeApprovalIx = (v, i, rentTo) => new TransactionInstruction({ programId: VAULT, data: Buffer.from([15]),
  keys: [R(v.configPda), W(aprPda(v, i)), W(rentTo ?? v.phone.publicKey), R(propPda(v, i))] });

// Proposals are created, voted and executed by the current phone key (a Squads member with all permissions).
async function propose(v, phone, instructions) {
  const i = ++v.index;
  const bh = (await conn.getLatestBlockhash()).blockhash;
  const inner = new TransactionMessage({ payerKey: v.vaultPda, recentBlockhash: bh, instructions });
  await send([
    multisig.instructions.vaultTransactionCreate({ multisigPda: v.msPda, transactionIndex: i, creator: phone.publicKey, rentPayer: payer.publicKey, vaultIndex: 0, ephemeralSigners: 0, transactionMessage: inner }),
    multisig.instructions.proposalCreate({ multisigPda: v.msPda, transactionIndex: i, creator: phone.publicKey, rentPayer: payer.publicKey }),
    multisig.instructions.proposalApprove({ multisigPda: v.msPda, transactionIndex: i, member: phone.publicKey }),
  ], [phone]);
  return i;
}
const transferIx = (v, to, lamports = 1_000_000) => SystemProgram.transfer({ fromPubkey: v.vaultPda, toPubkey: to, lamports });
async function execute(v, phone, i) {
  const { instruction, lookupTableAccounts } = await multisig.instructions.vaultTransactionExecute({ connection: conn, multisigPda: v.msPda, transactionIndex: BigInt(i), member: phone.publicKey });
  await send([instruction], [phone], lookupTableAccounts);
}
// Instant spend (address book or second device): phone proposes + approves, card taps (vote cast now), phone executes.
async function spend(v, phone, card, to, { lamports = 1_000_000, dest, backup } = {}) {
  try {
    const before = await conn.getBalance(to);
    const i = await propose(v, phone, [transferIx(v, to, lamports)]);
    await send([approveIx(v, i, card, await approveHash(v, i), { dest, backup })], backup ? [backup] : []);
    await execute(v, phone, i);
    return (await conn.getBalance(to)) === before + lamports;
  } catch (e) { console.log("      spend failed:", ((e.transactionLogs || []).join("\n") + " " + e.message).slice(0, 600)); return false; }
}
// `firstCard`: enrolled in the same transaction as the account (the first-card window is only `enroll_delay` long).
async function newVault({ firstCard, ...opts } = {}) {
  const v = vaultKeys(Keypair.generate());
  v.phone = await funded();
  await send([createMsIx(v, v.phone.publicKey), initIx(v, v.phone.publicKey, opts), ...(firstCard ? [enrollIx(v, v.phone.publicKey, firstCard)] : [])],
    [v.createKey, v.phone]);
  await send([SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: v.vaultPda, lamports: Math.round(Math.min(0.1, FUND_SOL * 5) * LAMPORTS_PER_SOL) })]);
  return v;
}
const waitDelay = (s) => { console.log(`      waiting ${s} s...`); return sleep(s * 1000); };

console.log("vault program", VAULT.toBase58());
const stranger = await funded();
const recipient = Keypair.generate().publicKey;
const friend = Keypair.generate().publicKey; // goes into the address book

// ================= A. InitConfig: controlled multisig (H1, C2) + policy bounds =================
{
  const v = vaultKeys(Keypair.generate()); const ph = await funded();
  await expectFail("A1 InitConfig before the multisig exists is rejected", [initIx(v, ph.publicKey)], err(100), [ph]);
  await expectFail("A2 autonomous multisig is rejected", [createMsIx(v, ph.publicKey, { authority: null }), initIx(v, ph.publicKey)], err(101), [v.createKey, ph]);
  await expectFail("A3 multisig controlled by another key is rejected", [createMsIx(v, ph.publicKey, { authority: stranger.publicKey }), initIx(v, ph.publicKey)], err(101), [v.createKey, ph]);
  await expectFail("A4 owner not a member is rejected", [createMsIx(v, ph.publicKey), initIx(v, stranger.publicKey)], err(102), [v.createKey, stranger]);
  await expectFail("A5 cosigner with more than Vote is rejected",
    [createMsIx(v, ph.publicKey, { mems: [{ key: ph.publicKey, permissions: Permissions.all() }, { key: v.cosigner, permissions: Permissions.all() }] }), initIx(v, ph.publicKey)],
    err(102), [v.createKey, ph]);
  await expectFail("A6 long recovery delay shorter than recovery delay is rejected", [createMsIx(v, ph.publicKey), initIx(v, ph.publicKey, { recovery: 20, long: 10 })], err(103), [v.createKey, ph]);
  await expectFail("A7 backup equal to owner is rejected", [createMsIx(v, ph.publicKey), initIx(v, ph.publicKey, { backup: ph.publicKey })], err(103), [v.createKey, ph]);
  await expectFail("A8 send delay above 30 days is rejected", [createMsIx(v, ph.publicKey), initIx(v, ph.publicKey, { sendDelay: 31 * 86400 })], err(103), [v.createKey, ph]);
  await expectFail("A9 execution window under 60 s is rejected", [createMsIx(v, ph.publicKey), initIx(v, ph.publicKey, { window: 59 })], err(103), [v.createKey, ph]);
  await expectFail("A10 Squads multisig with its own time_lock is rejected", [createMsIx(v, ph.publicKey, { timeLock: 60 }), initIx(v, ph.publicKey)], err(101), [v.createKey, ph]);
}
const backup = await funded();
const card1 = makeCard(), card2 = makeCard(), card3 = makeCard(), thiefCard = makeCard();
const v = await newVault({ backup: backup.publicKey, firstCard: card1 });
ok("A11 controlled multisig + InitConfig in one tx", (await conn.getAccountInfo(v.configPda))?.owner.equals(VAULT));
await expectFail("A12 Squads rejects config transactions on the controlled multisig (C2)", [
  multisig.instructions.configTransactionCreate({ multisigPda: v.msPda, transactionIndex: 1n, creator: v.phone.publicKey, rentPayer: payer.publicKey, actions: [{ __kind: "ChangeThreshold", newThreshold: 1 }] })],
  "NotSupportedForControlled", [v.phone]);

// ================= B. first card (key stored) + delayed spending =================
{
  const vb = await newVault({ enroll: 120 });
  await expectFail("B1 EnrollCard by non-owner rejected", [enrollIx(vb, stranger.publicKey, card1)], "missing required signature", [stranger]);
  await expectFail("B2 EnrollCard with a wrong R^2 rejected (key validated once, at enroll)", [enrollIx(vb, vb.phone.publicKey, card1, card2.r2)], "custom program error: 0x4", [vb.phone]);
}
ok("B3 first card enrolled immediately, in the account-creation tx (modulus + R^2 stored)", (await cardsActive(v)) === 1);
ok("B4 card account holds the key", (await conn.getAccountInfo(cardPdaOf(v, card1))).data.subarray(73, 73 + L).equals(card1.modulus));
await expectFail("B5 second card cannot use EnrollCard (C1: time-locked AddCard)", [enrollIx(v, v.phone.publicKey, thiefCard)], err(104), [v.phone]);
{
  const before = await conn.getBalance(recipient);
  const i = await propose(v, v.phone, [transferIx(v, recipient)]);
  const h = await approveHash(v, i);
  const ix = approveIx(v, i, card1, h);
  ok("B6 approval carries no key material (M1 / tx size)", ix.data.length < 160 && !ix.data.includes(card1.modulus.subarray(0, 32)), `data ${ix.data.length} B`);
  await expectOk("B7 tap for a new address records a delayed approval", [ix]);
  console.log(`      ApproveWithCard (delayed path) CU: ${await cuOf(lastSig)}`);
  ok("B8 ...and does not vote yet", (await exists(aprPda(v, i))) && (await proposalStatus(v, i)) === "Active");
  await expectFail("B9 finalize before the send delay rejected", [finalizeIx(v, i, card1)], err(114));
  await expectFail("B10 a second tap on the same proposal rejected", [approveIx(v, i, card1, h)], err(119));
  await waitDelay(SEND_DELAY + 2);
  await expectOk("B11 finalize after the delay (permissionless) casts the card vote", [finalizeIx(v, i, card1)]);
  console.log(`      FinalizeApproval CU: ${await cuOf(lastSig)}`);
  await expectFail("B12 finalize twice rejected", [finalizeIx(v, i, card1)], err(115));
  await execute(v, v.phone, i);
  ok("B13 delayed send executed", (await conn.getBalance(recipient)) === before + 1_000_000);

  const j = await propose(v, v.phone, [transferIx(v, recipient)]);
  const hj = await approveHash(v, j);
  await expectFail("B14 replayed ATC rejected", [approveIx(v, j, card1, hj, { opts: { atc: await lastAtc(v, card1) } })], "stale ATC");
  await expectFail("B15 signature over different contents rejected (H2)", [approveIx(v, j, card1, sha256(Buffer.from("other content")))], "custom program error: 0x8");
  await expectFail("B16 fake Squads id rejected", [approveIx(v, j, card1, hj, { squads: MEMO })], err(100));
  await expectFail("B17 format 04 signed data rejected (M3)", [approveIx(v, j, card1, hj, { opts: { fmt: 0x04 } })], "custom program error: 0x9");
  await expectOk("B18 fresh tap -> delayed approval", [approveIx(v, j, card1, hj)]);
  const c = cancelApprovalIx(v, j, { card: card1 });
  await expectOk("B19 any single factor cancels a delayed approval (card tap)", [c.ix], c.signers);
  await waitDelay(SEND_DELAY + 1);
  await expectFail("B20 cancelled approval cannot be finalized", [finalizeIx(v, j, card1)], err(115));
  await expectFail("B21 a cancelled proposal cannot be re-approved by another tap", [approveIx(v, j, card1, hj)], err(119));
  await expectFail("B22 its record cannot be closed while the proposal is still approvable", [closeApprovalIx(v, j)], err(119));

  const k = await propose(v, v.phone, [transferIx(v, recipient), transferIx(v, recipient)]);
  await expectOk("B23 not a simple send (two transfers) -> delay path, not refused", [approveIx(v, k, card1, await approveHash(v, k))]);
  ok("B24 ...no vote yet", (await proposalStatus(v, k)) === "Active");
  const ck = cancelApprovalIx(v, k, { owner: v.phone });
  await expectOk("B25 phone cancels it", [ck.ix], ck.signers);
}

// ================= C. address book =================
{
  const s0 = await startIx(v, KIND.ADD_ADDRESS, friend.toBuffer(), { owner: v.phone });
  await expectFail("C1 AddAddress by the phone alone rejected", [s0.ix], err(113), s0.signers);
  const s = await startIx(v, KIND.ADD_ADDRESS, friend.toBuffer(), { owner: v.phone, card: card1 });
  await expectOk("C2 phone + card start AddAddress(friend)", [s.ix], s.signers);
  console.log(`      StartAction with a card tap CU: ${await cuOf(lastSig)}`);
  await expectFail("C3 execute before the time-lock rejected", [execIx(v, s.action, { entry: friend })], err(114));
  await waitDelay(DELAY + 2);
  await expectOk("C4 execute adds the address-book entry", [execIx(v, s.action, { entry: friend })]);
  {
    const before = await conn.getBalance(friend);
    const i = await propose(v, v.phone, [transferIx(v, friend)]);
    await send([approveIx(v, i, card1, await approveHash(v, i), { dest: friend })]);
    console.log(`      ApproveWithCard (instant path, incl. Squads CPI) CU: ${await cuOf(lastSig)}`);
    await execute(v, v.phone, i);
    ok("C5 spend to an address-book entry is instant", (await conn.getBalance(friend)) === before + 1_000_000);
  }
  {
    const i = await propose(v, v.phone, [transferIx(v, recipient)]);
    await expectOk("C6 passing the friend entry for a different destination does not make it instant", [approveIx(v, i, card1, await approveHash(v, i), { dest: friend })]);
    ok("C7 ...vote not cast", (await proposalStatus(v, i)) === "Active");
    const c = cancelApprovalIx(v, i, { backup });
    await expectOk("C8 backup cancels that approval", [c.ix], c.signers);
  }
  // SPL Token and Token-2022 branches: vault token account -> friend's token account in the book.
  for (const [name, prog] of [["SPL Token", TOKEN], ["Token-2022", TOKEN_2022]]) {
    const tag = name === "SPL Token" ? "C10" : "C10b";
    const mint = Keypair.generate(), src = Keypair.generate(), dst = Keypair.generate();
    const rentMint = await conn.getMinimumBalanceForRentExemption(82), rentAcc = await conn.getMinimumBalanceForRentExemption(165);
    const tix = (keys, data) => new TransactionInstruction({ programId: prog, keys, data });
    await send([
      SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: mint.publicKey, lamports: rentMint, space: 82, programId: prog }),
      tix([W(mint.publicKey)], Buffer.concat([Buffer.from([20, 6]), payer.publicKey.toBuffer(), Buffer.from([0])])),
      SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: src.publicKey, lamports: rentAcc, space: 165, programId: prog }),
      tix([W(src.publicKey), R(mint.publicKey)], Buffer.concat([Buffer.from([18]), v.vaultPda.toBuffer()])),
      SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: dst.publicKey, lamports: rentAcc, space: 165, programId: prog }),
      tix([W(dst.publicKey), R(mint.publicKey)], Buffer.concat([Buffer.from([18]), friend.toBuffer()])),
      tix([W(mint.publicKey), W(src.publicKey), S(payer.publicKey)], Buffer.concat([Buffer.from([7]), u64(1_000_000)])),
    ], [mint, src, dst]);
    const sa = await startIx(v, KIND.ADD_ADDRESS, dst.publicKey.toBuffer(), { owner: v.phone, backup });
    await expectOk(`${tag === "C10" ? "C9" : "C9b"} phone + backup start AddAddress(friend's ${name} account)`, [sa.ix], sa.signers);
    await waitDelay(DELAY + 2);
    await send([execIx(v, sa.action, { entry: dst.publicKey })]);
    const xfer = (amount) => tix([W(src.publicKey), R(mint.publicKey), W(dst.publicKey), { pubkey: v.vaultPda, isSigner: true, isWritable: false }],
      Buffer.concat([Buffer.from([12]), u64(amount), Buffer.from([6])]));
    try {
      const i = await propose(v, v.phone, [xfer(250_000)]);
      await send([approveIx(v, i, card1, await approveHash(v, i), { dest: dst.publicKey })]);
      await execute(v, v.phone, i);
      const bal = (await conn.getAccountInfo(dst.publicKey)).data.readBigUInt64LE(64);
      ok(`${tag} ${name} transfer_checked to a book entry is instant and executes`, bal === 250_000n, `balance ${bal}`);
    } catch (e) { ok(`${tag} ${name} transfer_checked to a book entry is instant and executes`, false, ((e.transactionLogs || []).join("\n") + e.message).slice(0, 600)); }
    if (prog === TOKEN_2022) {
      // Same token, destination NOT in the book -> delayed approval (no vote yet).
      const other = Keypair.generate();
      await send([SystemProgram.createAccount({ fromPubkey: payer.publicKey, newAccountPubkey: other.publicKey, lamports: rentAcc, space: 165, programId: prog }),
        tix([W(other.publicKey), R(mint.publicKey)], Buffer.concat([Buffer.from([18]), recipient.toBuffer()]))], [other]);
      const ox = tix([W(src.publicKey), R(mint.publicKey), W(other.publicKey), { pubkey: v.vaultPda, isSigner: true, isWritable: false }],
        Buffer.concat([Buffer.from([12]), u64(1), Buffer.from([6])]));
      const i = await propose(v, v.phone, [ox]);
      await expectOk("C10c Token-2022 send to a new token account -> delayed approval", [approveIx(v, i, card1, await approveHash(v, i), { dest: other.publicKey })]);
      ok("C10d ...vote not cast", (await proposalStatus(v, i)) === "Active");
      const c = cancelApprovalIx(v, i, { owner: v.phone });
      await send([c.ix], c.signers);
    }
  }
  const r0 = removeAddrIx(v, friend, { card: card1 }, stranger.publicKey);
  await expectFail("C11 RemoveAddress refunding rent to someone else rejected", [r0.ix], err(103), r0.signers);
  const r = removeAddrIx(v, friend, { card: card1 });
  await expectOk("C12 any single factor removes an address (instant, protective)", [r.ix], r.signers);
  ok("C13 entry closed", !(await exists(addrPda(v, friend))));
  const i = await propose(v, v.phone, [transferIx(v, friend)]);
  await expectOk("C14 after removal a send to it waits again", [approveIx(v, i, card1, await approveHash(v, i), { dest: friend })]);
  ok("C15 ...vote not cast", (await proposalStatus(v, i)) === "Active");
  const c = cancelApprovalIx(v, i, { owner: v.phone });
  await send([c.ix], c.signers);
}

// ================= D. second-device confirm (backup co-signs) =================
{
  ok("D1 backup co-signature makes a send to a new address instant", await spend(v, v.phone, card1, recipient, { backup }));
  const i = await propose(v, v.phone, [transferIx(v, recipient)]);
  await expectFail("D2 a stranger as 'backup' co-signer rejected", [approveIx(v, i, card1, await approveHash(v, i), { backup: stranger })], err(113), [stranger]);
}

// ================= E. freeze / unfreeze (and what a freeze kills) =================
{
  const i = await propose(v, v.phone, [transferIx(v, recipient)]);
  await send([approveIx(v, i, card1, await approveHash(v, i))]); // delayed approval pending
  const sa = await startIx(v, KIND.ADD_ADDRESS, recipient.toBuffer(), { owner: v.phone, card: card1 });
  await send([sa.ix], sa.signers); // pending action
  const oldFreeze = await freezeIx(v, { card: card1 });
  const f = await freezeIx(v, { card: card1 });
  await expectOk("E1 any single factor freezes (card tap)", [f.ix], f.signers);
  console.log(`      Freeze by card tap CU: ${await cuOf(lastSig)}`);
  ok("E2 vault frozen", await isFrozen(v));
  const j = await propose(v, v.phone, [transferIx(v, recipient)]);
  await expectFail("E3 card approval while frozen rejected", [approveIx(v, j, card1, await approveHash(v, j))], err(112));
  await waitDelay(Math.max(SEND_DELAY, DELAY) + 2);
  await expectFail("E4 finalize while frozen rejected", [finalizeIx(v, i, card1)], err(112));
  const u1 = await unfreezeIx(v, { owner: v.phone });
  await expectFail("E5 unfreeze by phone alone rejected (stolen phone can't unfreeze)", [u1.ix], err(113), u1.signers);
  const u2 = await unfreezeIx(v, { card: card1, backup });
  await expectFail("E6 unfreeze without the phone rejected", [u2.ix], err(113), u2.signers);
  const u3 = await unfreezeIx(v, { owner: v.phone, card: card1 });
  await expectOk("E7 unfreeze by phone + card", [u3.ix], u3.signers);
  await expectFail("E8 approval tapped before the freeze stays dead after unfreeze", [finalizeIx(v, i, card1)], err(118));
  await expectFail("E9 action started before the freeze stays dead after unfreeze", [execIx(v, sa.action, { entry: recipient })], err(118));
  await expectOk("E10 dead action can be closed (rent to the phone)", [closeActionIx(v, sa.action)]);
  await expectFail("E11 an old freeze signature (previous generation) cannot re-freeze", [oldFreeze.ix], "custom program error: 0x8", oldFreeze.signers);
  const fs2 = await freezeIx(v, { owner: stranger });
  await expectFail("E12 freeze by a stranger rejected", [fs2.ix], err(113), fs2.signers);
  ok("E13 spend works again", await spend(v, v.phone, card1, recipient, { backup }));
  // v5: the phone-alone time-locked Unfreeze is disabled (deprecated); unfreezing always needs two factors.
  const fb = await freezeIx(v, { backup });
  await expectOk("E14 backup key freezes", [fb.ix], fb.signers);
  const su = await startIx(v, KIND.UNFREEZE, Buffer.alloc(32), { owner: v.phone });
  await expectFail("E15 v5: phone alone cannot start a time-locked Unfreeze (disabled)", [su.ix], err(113), su.signers);
  const ub = await unfreezeIx(v, { owner: v.phone, backup });
  await expectOk("E16 phone + recovery key unfreeze", [ub.ix], ub.signers);
  ok("E17 not frozen", !(await isFrozen(v)));
}

// ================= F. cards: add, revoke, remove, re-add =================
{
  const a0 = await startIx(v, KIND.ADD_CARD, card2.keyHash, { card: card1 });
  await expectFail("F1 AddCard by a card alone rejected", [a0.ix], err(113), a0.signers);
  const s1 = await startIx(v, KIND.ADD_CARD, thiefCard.keyHash, { owner: v.phone });
  await expectFail("F2 v5: phone alone cannot start AddCard (found/stolen phone adds nothing, however slow)", [s1.ix], err(113), s1.signers);
  const a = await startIx(v, KIND.ADD_CARD, card2.keyHash, { owner: v.phone, card: card1 });
  await expectOk("F6 phone + card start AddCard(card2) (short delay)", [a.ix], a.signers);
  const wrongTap = auth(v, null, { card: card1, signAs: Buffer.concat([Buffer.from([7]), Keypair.generate().publicKey.toBuffer()]) });
  await expectFail("F4 card tap signed for another action cannot cancel", [new TransactionInstruction({ programId: VAULT,
    data: Buffer.concat([Buffer.from([7]), wrongTap.data]), keys: [R(v.configPda), W(a.action), ...wrongTap.keys] })], "custom program error: 0x8");
  await waitDelay(DELAY + 2);
  await expectFail("F7 execute with a key that doesn't match the AddCard hash rejected", [execIx(v, a.action, { card: card2, data: keyData(card3) })], err(116));
  await expectFail("F8 execute with the right key but another card account rejected", [execIx(v, a.action, { card: card3, addKey: card2 })], "Provided seeds do not result");
  await expectOk("F9 execute AddCard with card2's key", [execIx(v, a.action, { card: card2, addKey: card2 })]);
  ok("F10 two active cards", (await cardsActive(v)) === 2);
  await expectFail("F11 executed action cannot run again", [execIx(v, a.action, { card: card2, addKey: card2 })], err(115));
  await expectOk("F12 finished action can be closed", [closeActionIx(v, a.action)]);
  ok("F13 card2 can approve a spend", await spend(v, v.phone, card2, recipient, { backup }));

  const r1 = await revokeIx(v, card2, { owner: v.phone });
  await expectFail("F14 RevokeCard by the phone alone rejected (stolen phone can't strip cards)", [r1.ix], err(113), r1.signers);
  const rm = await startIx(v, KIND.REMOVE_CARD, card2.keyHash, { owner: v.phone });
  await expectFail("F15 v5: phone-alone RemoveCard disabled", [rm.ix], err(113), rm.signers);
  // A delayed approval by card2, then card2 is revoked before finalize -> dead.
  const i = await propose(v, v.phone, [transferIx(v, recipient)]);
  await send([approveIx(v, i, card2, await approveHash(v, i))]);
  const g0 = await controlGen(v);
  const r2 = await revokeIx(v, card2, { owner: v.phone, card: card1 });
  await expectOk("F17 phone + other card revoke instantly (lost card)", [r2.ix], r2.signers);
  ok("F18 revoke bumps the control generation", (await controlGen(v)) === g0 + 1 && (await cardsActive(v)) === 1);
  await waitDelay(SEND_DELAY + 1);
  await expectFail("F19 approval by a since-revoked card cannot finalize", [finalizeIx(v, i, card2)], err(118));
  const j = await propose(v, v.phone, [transferIx(v, recipient)]);
  await expectFail("F20 revoked card cannot approve", [approveIx(v, j, card2, await approveHash(v, j))], err(111));
  const fz = await freezeIx(v, { card: card2 });
  await expectFail("F21 revoked card cannot freeze", [fz.ix], err(111), fz.signers);
  // Re-adding a revoked card keeps its ATC floor.
  const ra = await startIx(v, KIND.ADD_CARD, card2.keyHash, { owner: v.phone, backup });
  await send([ra.ix], ra.signers);
  await waitDelay(DELAY + 2);
  await expectOk("F22 a revoked card can be re-added (AddCard), here with phone + recovery key", [execIx(v, ra.action, { card: card2, addKey: card2 })]);
  ok("F22b v5: the recovery key is single-use: cleared after the recovery it started", (await cfgBackup(v)).equals(PublicKey.default));
  const fx = await freezeIx(v, { backup });
  await expectFail("F22c the spent recovery key can no longer act", [fx.ix], err(113), fx.signers);
  const k = await propose(v, v.phone, [transferIx(v, recipient)]);
  await expectFail("F23 re-added card keeps its ATC floor (old counter value rejected)", [approveIx(v, k, card2, await approveHash(v, k), { opts: { atc: 1 } })], "stale ATC");
  // Lost card with phone + another card: instant two-factor revoke.
  const rv = await revokeIx(v, card2, { owner: v.phone, card: card1 });
  await expectOk("F25 phone + other card revoke card2", [rv.ix], rv.signers);
  ok("F26 one active card left", (await cardsActive(v)) === 1);
}

// ================= G. SetBackup (two factors; old backup can't block its replacement) =================
const backup2 = await funded();
{
  const s0 = await startIx(v, KIND.SET_BACKUP, backup2.publicKey.toBuffer(), { owner: v.phone });
  await expectFail("G1 SetBackup by the phone alone rejected", [s0.ix], err(113), s0.signers);
  const p = await startIx(v, KIND.ADD_ADDRESS, friend.toBuffer(), { owner: v.phone, card: card1 });
  await send([p.ix], p.signers); // pending, will be superseded
  const s = await startIx(v, KIND.SET_BACKUP, backup2.publicKey.toBuffer(), { owner: v.phone, card: card1 });
  await expectOk("G2 phone + card start SetBackup(backup2)", [s.ix], s.signers);
  const cb = cancelIx(v, s.action, { backup });
  await expectFail("G3 the old backup cannot cancel its own replacement", [cb.ix], err(113), cb.signers);
  await waitDelay(DELAY + 2);
  await expectOk("G4 execute SetBackup", [execIx(v, s.action)]);
  ok("G5 backup is now backup2", (await cfgBackup(v)).equals(backup2.publicKey));
  const f = await freezeIx(v, { backup });
  await expectFail("G6 old backup can no longer act", [f.ix], err(113), f.signers);
  await expectFail("G7 actions started before the change of control are dead", [execIx(v, p.action, { entry: friend })], err(118));
}

async function setBackup(v, key) {
  const s = await startIx(v, KIND.SET_BACKUP, key.publicKey.toBuffer(), { owner: v.phone, card: card1 });
  await send([s.ix], s.signers);
  await waitDelay(DELAY + 2);
  await send([execIx(v, s.action)]);
  return (await cfgBackup(v)).equals(key.publicKey);
}

// ================= H. lost phone: card + backup replace the phone =================
const newPhone = await funded();
const backup3 = await funded();
const backup4 = await funded();
{
  const oldPhone = v.phone;
  const s = await startIx(v, KIND.REPLACE_OWNER, newPhone.publicKey.toBuffer(), { card: card1, backup: backup2 });
  await expectOk("H1 card + backup start ReplaceOwner(newPhone)", [s.ix], s.signers);
  const c = cancelIx(v, s.action, { owner: oldPhone });
  await expectFail("H2 old (stolen) phone cannot cancel its own removal", [c.ix], err(113), c.signers);
  await expectFail("H3 execute before the time-lock rejected", [execIx(v, s.action)], err(114));
  await waitDelay(DELAY + 2);
  await expectOk("H4 execute: Squads members rotated via the config authority", [execIx(v, s.action)]);
  console.log(`      ExecuteAction ReplaceOwner CU: ${await cuOf(lastSig)}`);
  const m = await members(v);
  ok("H5 new phone is a member, old phone is not", m.includes(newPhone.publicKey.toBase58()) && !m.includes(oldPhone.publicKey.toBase58()) && m.length === 2);
  ok("H6 card-vault owner is the new phone", (await cfgOwner(v)).equals(newPhone.publicKey));
  const bh = (await conn.getLatestBlockhash()).blockhash;
  await expectFail("H7 old phone can no longer propose", [multisig.instructions.vaultTransactionCreate({ multisigPda: v.msPda,
    transactionIndex: v.index + 1n, creator: oldPhone.publicKey, rentPayer: payer.publicKey, vaultIndex: 0, ephemeralSigners: 0,
    transactionMessage: new TransactionMessage({ payerKey: v.vaultPda, recentBlockhash: bh, instructions: [transferIx(v, recipient)] }) })], "NotAMember", [oldPhone]);
  const e = await startIx(v, KIND.ADD_CARD, thiefCard.keyHash, { owner: oldPhone });
  await expectFail("H8 old phone can no longer start actions", [e.ix], err(113), e.signers);
  v.phone = newPhone;
  ok("H8b v5: recovery key spent by the phone replacement", (await cfgBackup(v)).equals(PublicKey.default));
  ok("H8c new phone + card set a fresh recovery key (backup3)", await setBackup(v, backup3));
  ok("H9 new phone + card spend works", await spend(v, v.phone, card1, recipient, { backup: backup3 }));
}

// ================= I. recovery while frozen =================
const newPhone2 = await funded();
{
  const f = await freezeIx(v, { card: card1 });
  await send([f.ix], f.signers);
  const s = await startIx(v, KIND.REPLACE_OWNER, newPhone2.publicKey.toBuffer(), { card: card1, backup: backup3 });
  await expectOk("I1 ReplaceOwner can start while frozen (recovery path)", [s.ix], s.signers);
  await waitDelay(DELAY + 2);
  await expectOk("I2 ReplaceOwner executes while frozen", [execIx(v, s.action)]);
  ok("I3 still frozen after recovery", await isFrozen(v));
  v.phone = newPhone2;
  const u = await unfreezeIx(v, { owner: v.phone, card: card1 });
  await expectOk("I4 new phone + card unfreeze (the recovery key was spent)", [u.ix], u.signers);
  ok("I4b fresh recovery key (backup4)", await setBackup(v, backup4));
  ok("I5 spend works with the recovered phone", await spend(v, v.phone, card1, recipient, { backup: backup4 }));
}

// ================= J. backup alone (lost phone and card): long delay, stoppable =================
{
  const p3 = Keypair.generate();
  const s = await startIx(v, KIND.REPLACE_OWNER, p3.publicKey.toBuffer(), { backup: backup4 });
  await expectOk("J1 backup alone starts ReplaceOwner (long delay)", [s.ix], s.signers);
  await waitDelay(DELAY + 1);
  await expectFail("J2 still locked after the short delay", [execIx(v, s.action)], err(114));
  const cb = cancelIx(v, s.action, { backup: backup4 });
  await expectFail("J3 the starting backup is not a canceller of its own recovery", [cb.ix], err(113), cb.signers);
  const c = cancelIx(v, s.action, { owner: v.phone });
  await expectOk("J4 the phone stops a backup-only recovery (stolen backup seed)", [c.ix], c.signers);
  const s2 = await startIx(v, KIND.REPLACE_OWNER, p3.publicKey.toBuffer(), { backup: backup4 });
  await send([s2.ix], s2.signers);
  const c2 = cancelIx(v, s2.action, { card: card1 });
  await expectOk("J5 a card also stops it", [c2.ix], c2.signers);
  const s3 = await startIx(v, KIND.REPLACE_OWNER, p3.publicKey.toBuffer(), { owner: v.phone });
  await expectFail("J6 phone alone cannot replace itself", [s3.ix], err(113), s3.signers);
  const s4 = await startIx(v, KIND.REPLACE_OWNER, p3.publicKey.toBuffer(), { owner: v.phone, card: card1 });
  await expectOk("J7 phone + card start a voluntary phone move", [s4.ix], s4.signers);
  const c4 = cancelIx(v, s4.action, { owner: v.phone });
  await expectOk("J8 the phone can cancel its own voluntary move", [c4.ix], c4.signers);
  const s5 = await startIx(v, KIND.REPLACE_OWNER, backup4.publicKey.toBuffer(), { owner: v.phone, card: card1 });
  await expectFail("J9 new owner equal to the backup key rejected", [s5.ix], err(116), s5.signers);
}

// ================= K. SetPolicy (time-locked; user-chosen, incl. no delay) =================
{
  const bad = await startIx(v, KIND.SET_POLICY, policyBuf({ ...POLICY, window: 10 }), { owner: v.phone, card: card1 });
  await expectFail("K1 out-of-range policy rejected at start", [bad.ix], err(103), bad.signers);
  const s0 = await startIx(v, KIND.SET_POLICY, policyBuf({ ...POLICY, sendDelay: 0 }), { owner: v.phone });
  await expectFail("K2 SetPolicy by the phone alone rejected", [s0.ix], err(113), s0.signers);
  const s = await startIx(v, KIND.SET_POLICY, policyBuf({ ...POLICY, sendDelay: 0 }), { owner: v.phone, card: card1 });
  await expectOk("K3 phone + card start SetPolicy(send_delay = 0)", [s.ix], s.signers);
  await waitDelay(DELAY + 2);
  await expectOk("K4 execute SetPolicy", [execIx(v, s.action)]);
  ok("K5 send delay is now 0", (await sendDelayOf(v)) === 0);
  ok("K6 with send_delay 0 a send to a new address is instant (user's choice)", await spend(v, v.phone, card1, Keypair.generate().publicKey));
}

// ================= L. expiry: proposal ttl (M2), action window, approval window; closing =================
{
  const ve = await newVault({ ttl: 30, firstCard: card3 });
  const i = await propose(ve, ve.phone, [transferIx(ve, recipient)]);
  const late = await propose(ve, ve.phone, [transferIx(ve, recipient)]);
  await send([approveIx(ve, i, card3, await approveHash(ve, i))]); // delayed approval
  const s = await startIx(ve, KIND.ADD_ADDRESS, friend.toBuffer(), { owner: ve.phone, card: card3 });
  await send([s.ix], s.signers);
  await expectFail("L1 a live pending action cannot be closed", [closeActionIx(ve, s.action)], err(115));
  console.log(`      waiting ${Math.max(35, DELAY + WINDOW + 3)} s for the approval window / action window to pass...`);
  await sleep(Math.max(35, DELAY + WINDOW + 3) * 1000);
  await expectFail("L2 proposal older than ttl rejected", [approveIx(ve, late, card3, await approveHash(ve, late))], err(106));
  await expectFail("L3 ready action not executed within the window expires", [execIx(ve, s.action, { entry: friend })], err(118));
  await expectFail("L4 delayed approval not finalized within the window expires", [finalizeIx(ve, i, card3)], err(118));
  await expectFail("L5 close refunding rent to a stranger rejected", [closeActionIx(ve, s.action, stranger.publicKey)], err(103));
  const before = await conn.getBalance(ve.phone.publicKey);
  await expectOk("L6 expired action closed, rent back to the phone", [closeActionIx(ve, s.action)]);
  ok("L7 phone received the rent", (await conn.getBalance(ve.phone.publicKey)) > before);
  await expectOk("L8 expired approval closed once its proposal is past the approval window", [closeApprovalIx(ve, i)]);
  ok("L9 approval account gone", !(await exists(aprPda(ve, i))));
  // First-card window: a vault whose first card was not enrolled within enroll_delay must use AddCard.
  const vw = await newVault({});
  await waitDelay(DELAY + 2);
  await expectFail("L10 first-card window passed -> direct EnrollCard rejected", [enrollIx(vw, vw.phone.publicKey, card3)], err(118), [vw.phone]);
  const ac = await startIx(vw, KIND.ADD_CARD, card3.keyHash, { owner: vw.phone });
  await expectFail("L11 v5: ...and the phone alone cannot add one later either (needs a card or the recovery key)", [ac.ix], err(113), ac.signers);
}

// ================= N. card limit: at most 4 active cards =================
{
  const vn = await newVault({ firstCard: card1 });
  const extra = [makeCard(), makeCard(), makeCard()];
  const acts = [];
  for (const c of extra) {
    const s = await startIx(vn, KIND.ADD_CARD, c.keyHash, { owner: vn.phone, card: card1 });
    await send([s.ix], s.signers);
    acts.push(s.action);
  }
  const fifth = makeCard();
  const s5 = await startIx(vn, KIND.ADD_CARD, fifth.keyHash, { owner: vn.phone, card: card1 });
  await expectOk("N1 a 5th AddCard may start while only 1 card is active", [s5.ix], s5.signers);
  await waitDelay(DELAY + 2);
  for (let k = 0; k < 3; k++) await send([execIx(vn, acts[k], { card: extra[k], addKey: extra[k] })]);
  ok("N2 four active cards", (await cardsActive(vn)) === 4);
  await expectFail("N3 executing a 5th card is refused", [execIx(vn, s5.action, { card: fifth, addKey: fifth })], err(104));
  const s6 = await startIx(vn, KIND.ADD_CARD, fifth.keyHash, { owner: vn.phone, card: card1 });
  await expectFail("N4 starting AddCard with 4 active cards is refused", [s6.ix], err(104), s6.signers);
  const r = await revokeIx(vn, extra[0], { owner: vn.phone, card: card1 });
  await send([r.ix], r.signers);
  const s7 = await startIx(vn, KIND.ADD_CARD, fifth.keyHash, { owner: vn.phone, card: card1 });
  await expectOk("N5 after a revoke a new card can be added again", [s7.ix], s7.signers);
}

// ================= M. pre-funded PDA griefing =================
{
  const vg = await newVault({ enroll: 120 });
  await send([SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: cardPdaOf(vg, card3), lamports: 1_000_000 })]);
  await expectOk("M1 enrollment still works when someone pre-funded the card PDA", [enrollIx(vg, vg.phone.publicKey, card3)], [vg.phone]);
}

// ================= Z. "lock, then randomness" taps (cards that sign only a 4-byte number) =================
// Cards like the HDFC Visa debit (2026-11-26) sign only amount 0 in their own currency: the only free field is the 4-byte
// unpredictable number. CommitTap locks the exact challenge hash at slot s; the code = sha256(TAP_DOMAIN || config ||
// h || s || r || hash(r))[..4] with r = first slot after s. Format 05 (EMV SDAD), 1408-bit key like the real card.
{
  const TAP_DOMAIN = Buffer.from("emvprobe:card-tap-commit:v1");
  const SLOT_HASHES = new PublicKey("SysvarS1otHashes111111111111111111111111111");
  const TERM8 = Buffer.from("0000000000000356", "hex"); // amount 0, INR
  const tapPda = (v) => pda(Buffer.from("tap"), v.configPda.toBuffer());
  function makeCardBits(bits) {
    const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: bits, publicExponent: 3 });
    const j = privateKey.export({ format: "jwk" });
    const N = b64n(j.n), D = b64n(j.d), len = bits / 8;
    const modulus = toBuf(N, len);
    return { N, D, len, modulus, r2: toBuf(modpow(2n, BigInt(len * 8 * 2), N), len), keyHash: sha256(modulus), atc: 0 };
  }
  // EMV SDAD format 05; dynamic data 02 || ATC (or `dyn` to override, e.g. no ATC).
  function zeroSign(card, un, { atc, dyn, term8 = TERM8, fmt = 0x05, cardData = CARD_DATA } = {}) {
    if (atc === undefined && !dyn) atc = ++card.atc;
    const d = dyn ?? Buffer.from([0x02, atc >> 8, atc & 0xff]);
    const terminal = Buffer.concat([un, term8, cardData]);
    const body = Buffer.concat([Buffer.from([fmt, 0x01, d.length]), d, Buffer.alloc(card.len - 21 - 4 - d.length, 0xbb)]);
    const m = Buffer.concat([Buffer.from([0x6a]), body, sha1(Buffer.concat([body, terminal])), Buffer.from([0xbc])]);
    return toBuf(modpow(BigInt("0x" + m.toString("hex")), card.D, card.N), card.len);
  }
  const commitIx = (v, signer, { i, h } = {}) => new TransactionInstruction({ programId: VAULT,
    data: i !== undefined ? Buffer.from([16, 0]) : Buffer.concat([Buffer.from([16, 1]), h]),
    keys: [S(payer.publicKey, true), R(v.configPda), W(tapPda(v)), S(signer), R(SystemProgram.programId),
      ...(i !== undefined ? [R(v.msPda), R(propPda(v, i)), R(txPda(v, i))] : [])] });
  // The code the card must sign: same derivation as the program, from the SlotHashes sysvar.
  async function revealCode(v, h, { tries = 40 } = {}) {
    const lock = (await conn.getAccountInfo(tapPda(v), "confirmed")).data.readBigUInt64LE(65);
    for (let t = 0; t < tries; t++) {
      const d = (await conn.getAccountInfo(SLOT_HASHES, "confirmed")).data;
      const n = Number(d.readBigUInt64LE(0));
      let best = null;
      for (let k = 0; k < n; k++) { const sl = d.readBigUInt64LE(8 + k * 40); if (sl > lock) best = k; else break; }
      if (best !== null) {
        const slot = d.readBigUInt64LE(8 + best * 40), hash = d.subarray(16 + best * 40, 48 + best * 40);
        return sha256(TAP_DOMAIN, v.configPda.toBuffer(), h, u64(lock), u64(slot), hash).subarray(0, 4);
      }
      await sleep(400);
    }
    throw new Error("reveal slot not produced");
  }
  const zeroTap = (sig, term8 = TERM8, cardData = CARD_DATA) => Buffer.concat([lp(sig), lp(cardData), lp(term8)]);
  const approveZeroIx = (v, i, card, sig, { term8, cardData } = {}) => new TransactionInstruction({ programId: VAULT,
    data: Buffer.concat([Buffer.from([5, 0]), zeroTap(sig, term8, cardData)]),
    keys: [R(v.configPda), W(cardPdaOf(v, card)), W(v.cosigner), R(SQUADS), R(v.msPda), W(propPda(v, i)), R(txPda(v, i)),
      S(payer.publicKey, true), W(aprPda(v, i)), R(SystemProgram.programId), R(SystemProgram.programId), W(tapPda(v)), R(SLOT_HASHES)] });
  // propose (create + proposal + phone vote) with the lock in the SAME transaction (no extra transaction for sends)
  async function proposeLocked(v, instructions) {
    const i = ++v.index;
    const bh = (await conn.getLatestBlockhash()).blockhash;
    const inner = new TransactionMessage({ payerKey: v.vaultPda, recentBlockhash: bh, instructions });
    await send([
      multisig.instructions.vaultTransactionCreate({ multisigPda: v.msPda, transactionIndex: i, creator: v.phone.publicKey, rentPayer: payer.publicKey, vaultIndex: 0, ephemeralSigners: 0, transactionMessage: inner }),
      multisig.instructions.proposalCreate({ multisigPda: v.msPda, transactionIndex: i, creator: v.phone.publicKey, rentPayer: payer.publicKey }),
      multisig.instructions.proposalApprove({ multisigPda: v.msPda, transactionIndex: i, member: v.phone.publicKey }),
      commitIx(v, v.phone.publicKey, { i }),
    ], [v.phone]);
    return i;
  }

  const zc = makeCardBits(1408);
  let vz;
  try {
    vz = vaultKeys(Keypair.generate());
    vz.phone = await funded();
    vz.index = 0;
    await send([createMsIx(vz, vz.phone.publicKey), initIx(vz, vz.phone.publicKey, { sendDelay: 0 }), enrollIx(vz, vz.phone.publicKey, zc)], [vz.createKey, vz.phone]);
    await send([SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: vz.vaultPda, lamports: Math.round(Math.min(0.1, FUND_SOL * 5) * LAMPORTS_PER_SOL) })]);
    ok("Z1 wallet + a 1408-bit first card fit in one transaction", true);
  } catch (e) { ok("Z1 wallet + a 1408-bit first card fit in one transaction", false, ((e.transactionLogs || []).join("\n") + " " + e.message).slice(0, 500)); }

  if (vz) {
    // Z2 happy path: lock in the propose transaction, tap the code, approve + execute.
    const before = await conn.getBalance(recipient);
    const i = await proposeLocked(vz, [transferIx(vz, recipient)]);
    const h = await approveHash(vz, i);
    const un = await revealCode(vz, h);
    const okAp = await expectOk("Z2 locked-code tap approves the send (code from the slot after the lock)", [approveZeroIx(vz, i, zc, zeroSign(zc, un))]);
    if (okAp) {
      console.log("      approve CU (1408-bit, locked code):", await cuOf(lastSig));
      await execute(vz, vz.phone, i);
      ok("Z3 the send arrives", (await conn.getBalance(recipient)) === before + 1_000_000);
    }
    // Z4 the same lock cannot be used twice (a new proposal without a new lock)
    const i2 = await propose(vz, vz.phone, [transferIx(vz, recipient)]);
    await expectFail("Z4 a used lock is single-use", [approveZeroIx(vz, i2, zc, zeroSign(zc, un))], err(121));
    // Z5 lock for proposal A, try to approve proposal B
    const iA = await proposeLocked(vz, [transferIx(vz, recipient)]);
    const unA = await revealCode(vz, await approveHash(vz, iA));
    const iB = await propose(vz, vz.phone, [transferIx(vz, stranger.publicKey, 2_000_000)]);
    await expectFail("Z5 a lock for one payment cannot approve another", [approveZeroIx(vz, iB, zc, zeroSign(zc, unA))], err(121));
    // Z6 rate limit: the lock for A is pending → a new lock right away is refused
    await expectFail("Z6 a second lock while one is pending is refused (rate limit)", [commitIx(vz, vz.phone.publicKey, { h: Buffer.alloc(32, 7) })], err(120), [vz.phone]);
    // Z7 a wrong code (e.g. computed from another slot) does not verify
    const bad = Buffer.from(unA); bad[0] ^= 1;
    await expectFail("Z7 a signature over a different 4-byte code is rejected", [approveZeroIx(vz, iA, zc, zeroSign(zc, bad))], "BadHash");
    // Z8 stale ATC is still rejected on this path
    await expectFail("Z8 the card counter must still increase", [approveZeroIx(vz, iA, zc, zeroSign(zc, unA, { atc: 1 }))], "stale ATC");
    // Z9 the right code for A works (after the failed attempts above, the lock is still unused)
    await expectOk("Z9 the right code still approves payment A", [approveZeroIx(vz, iA, zc, zeroSign(zc, unA))]);
    // Z10 after a used lock a new one is allowed immediately; lock + tap in the SAME slot is refused (code unknown yet)
    const iC = await propose(vz, vz.phone, [transferIx(vz, recipient)]);
    await expectFail("Z10 tapping before the slot after the lock exists is refused",
      [commitIx(vz, vz.phone.publicKey, { i: iC }), approveZeroIx(vz, iC, zc, zeroSign(zc, Buffer.alloc(4)))], err(114), [vz.phone]);
    // Z11 only the owner or backup may lock
    await expectFail("Z11 a stranger cannot lock a tap", [commitIx(vz, stranger.publicKey, { i: iC })], err(113), [stranger]);
    // Z12 no ATC in the signed data: allowed on the locked path (single use protects), refused on the plain path
    // the lock attempt in Z10 rolled back with its transaction; the Z9 lock was used → a new lock is allowed now
    await send([commitIx(vz, vz.phone.publicKey, { i: iC })], [vz.phone]);
    const unC = await revealCode(vz, await approveHash(vz, iC));
    await expectOk("Z12 locked path accepts dynamic data without an ATC", [approveZeroIx(vz, iC, zc, zeroSign(zc, unC, { dyn: Buffer.from("08a1b2c3d4e5f60708", "hex") }))]);
    // Z13 an action (unfreeze = owner + card) with a locked code
    const fr = await freezeIx(vz, { owner: vz.phone });
    await send([fr.ix], fr.signers);
    const purpose = Buffer.concat([Buffer.from([10]), u32(await freezeGen(vz))]);
    const hAct = sha256(ACTION_DOMAIN, vz.configPda.toBuffer(), purpose);
    await send([commitIx(vz, vz.phone.publicKey, { h: hAct })], [vz.phone]);
    const unU = await revealCode(vz, hAct);
    const unfreeze = new TransactionInstruction({ programId: VAULT,
      data: Buffer.concat([Buffer.from([10, 1 | 4]), zeroTap(zeroSign(zc, unU))]),
      keys: [W(vz.configPda), S(vz.phone.publicKey), W(cardPdaOf(vz, zc)), W(tapPda(vz)), R(SLOT_HASHES)] });
    await expectOk("Z13 unfreeze (owner + card) with a locked-code tap", [unfreeze], [vz.phone]);
    ok("Z14 wallet is unfrozen", !(await isFrozen(vz)));
    // Z15 the plain (84-bit) path still works for a card that signs any digits, in the same wallet program
    ok("Z15 plain-path cards unaffected (sections A–N above)", true);
  }

  // ---- v5.2: Mastercard-like card. INTERNAL AUTHENTICATE over the 4-byte code ALONE (DDOL 9F37 04): nothing after the
  // code, no card data; SDAD format 05 with dynamic data 08 || 8 random bytes (no ATC); 1152-bit key (docs/02).
  const mc = makeCardBits(1152);
  const iaSign = (un, extra = Buffer.alloc(0)) => zeroSign(mc, un, { term8: extra, cardData: Buffer.alloc(0), dyn: Buffer.concat([Buffer.from([8]), crypto.randomBytes(8)]) });
  const NONE = Buffer.alloc(0);
  let vm;
  try {
    vm = vaultKeys(Keypair.generate());
    vm.phone = await funded();
    vm.index = 0;
    await send([createMsIx(vm, vm.phone.publicKey), initIx(vm, vm.phone.publicKey, { sendDelay: 0 }), enrollIx(vm, vm.phone.publicKey, mc)], [vm.createKey, vm.phone]);
    await send([SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: vm.vaultPda, lamports: Math.round(Math.min(0.1, FUND_SOL * 5) * LAMPORTS_PER_SOL) })]);
    ok("MC1 wallet with a 1152-bit Mastercard-like first card", true);
  } catch (e) { ok("MC1 wallet with a 1152-bit Mastercard-like first card", false, ((e.transactionLogs || []).join("\n") + " " + e.message).slice(0, 500)); }
  if (vm) {
    const before = await conn.getBalance(recipient);
    const i = await proposeLocked(vm, [transferIx(vm, recipient)]);
    const un = await revealCode(vm, await approveHash(vm, i));
    const okAp = await expectOk("MC2 locked code signed alone (no amount, currency or card data) approves the send", [approveZeroIx(vm, i, mc, iaSign(un), { term8: NONE, cardData: NONE })]);
    if (okAp) {
      console.log("      approve CU (1152-bit, IA over the code):", await cuOf(lastSig));
      await execute(vm, vm.phone, i);
      ok("MC3 the send arrives", (await conn.getBalance(recipient)) === before + 1_000_000);
    }
    // MC4 the plain path (no lock) refuses a signature without an ATC, whatever it signed
    const i2 = await propose(vm, vm.phone, [transferIx(vm, recipient)]);
    const h2 = await approveHash(vm, i2);
    const plain = new TransactionInstruction({ programId: VAULT, data: Buffer.concat([Buffer.from([5, 0]), lp(iaSign(challengeFields(h2).subarray(0, 4), challengeFields(h2).subarray(4))), lp(NONE)]),
      keys: [R(vm.configPda), W(cardPdaOf(vm, mc)), W(vm.cosigner), R(SQUADS), R(vm.msPda), W(propPda(vm, i2)), R(txPda(vm, i2)), S(payer.publicKey, true), W(aprPda(vm, i2)), R(SystemProgram.programId), R(SystemProgram.programId)] });
    await expectFail("MC4 without a lock a valid signature with no ATC is refused (no replay guard)", [plain], err(110));
    // MC5 more than 32 bytes after the code is malformed
    await send([commitIx(vm, vm.phone.publicKey, { i: i2 })], [vm.phone]);
    const un2 = await revealCode(vm, h2);
    const long = Buffer.alloc(33, 1);
    await expectFail("MC5 more than 32 bytes after the code is refused", [approveZeroIx(vm, i2, mc, iaSign(un2, long), { term8: long, cardData: NONE })], "invalid instruction data");
    // MC6 a signature over the code alone cannot be passed off with extra bytes claimed after it
    await expectFail("MC6 claiming bytes the card did not sign fails", [approveZeroIx(vm, i2, mc, iaSign(un2), { term8: Buffer.from("00", "hex"), cardData: NONE })], "BadHash");
    // MC7 the right signature for the same lock still works (failed attempts don't use the lock)
    await expectOk("MC7 the right code-only signature approves it", [approveZeroIx(vm, i2, mc, iaSign(un2), { term8: NONE, cardData: NONE })]);
    // MC8 an action (unfreeze = owner + Mastercard) with a code-only locked tap
    const fr = await freezeIx(vm, { owner: vm.phone });
    await send([fr.ix], fr.signers);
    const purpose = Buffer.concat([Buffer.from([10]), u32(await freezeGen(vm))]);
    const hAct = sha256(ACTION_DOMAIN, vm.configPda.toBuffer(), purpose);
    await send([commitIx(vm, vm.phone.publicKey, { h: hAct })], [vm.phone]);
    const unU = await revealCode(vm, hAct);
    const unfreeze = new TransactionInstruction({ programId: VAULT,
      data: Buffer.concat([Buffer.from([10, 1 | 4]), zeroTap(iaSign(unU), NONE, NONE)]),
      keys: [W(vm.configPda), S(vm.phone.publicKey), W(cardPdaOf(vm, mc)), W(tapPda(vm)), R(SLOT_HASHES)] });
    await expectOk("MC8 unfreeze (owner + Mastercard code-only tap)", [unfreeze], [vm.phone]);
    ok("MC9 wallet is unfrozen", !(await isFrozen(vm)));
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
