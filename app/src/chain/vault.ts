import { type AddressLookupTableAccount, Keypair, PublicKey, SYSVAR_SLOT_HASHES_PUBKEY, SystemProgram, TransactionInstruction, TransactionMessage, type AccountMeta } from '@solana/web3.js';
import * as multisig from '@sqds/multisig';
import { Buffer, concat, hex, lp, sha256, u32, u64 } from './bytes';
import { POLICY, SQUADS_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, ATA_PROGRAM, VAULT_PROGRAM } from './config';
import { challengeFields, DEFAULT_COUNTRY } from './emv';
import { r2Of } from './rsa';
import { conn, retry, sendTx, type AnySigner } from './rpc';
import type { PhoneSigner } from './keys';
import type { Tap } from './card';

// Client for card-vault v4 + Squads v4 (docs/vault-spec.md). Port of program/client/e2e.mjs, with the phone key
// as fee payer (the e2e uses a separate payer). Every builder here mirrors a tested e2e builder.

const { Permission, Permissions } = multisig.types;
const APPROVE_DOMAIN = Buffer.from('emvprobe:card-challenge:v2');
const ACTION_DOMAIN = Buffer.from('emvprobe:card-action:v2');
export const CU_TAP = 400_000;
/** "Lock, then randomness" (card-vault CommitTap, docs/vault-spec.md). */
const TAP_DOMAIN = Buffer.from('emvprobe:card-tap-commit:v1');
const TAP_GAP_SLOTS = 25n;

const W = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });
const R = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false });
const S = (pubkey: PublicKey, isWritable = false): AccountMeta => ({ pubkey, isSigner: true, isWritable });
const pda = (...seeds: Uint8Array[]) => PublicKey.findProgramAddressSync(seeds as Buffer[], VAULT_PROGRAM)[0];

export type VaultKeys = { msPda: PublicKey; configPda: PublicKey; cosigner: PublicKey; vaultPda: PublicKey };
export function vaultKeys(msPda: PublicKey): VaultKeys {
  const configPda = pda(Buffer.from('config'), msPda.toBuffer());
  return { msPda, configPda, cosigner: pda(Buffer.from('cosigner'), msPda.toBuffer()), vaultPda: multisig.getVaultPda({ multisigPda: msPda, index: 0 })[0] };
}
export const cardPda = (v: VaultKeys, keyHash: Uint8Array) => pda(Buffer.from('card'), v.configPda.toBuffer(), keyHash);
const approvalPda = (v: VaultKeys, proposal: PublicKey) => pda(Buffer.from('approval'), v.configPda.toBuffer(), proposal.toBuffer());
const addrPda = (v: VaultKeys, a: PublicKey) => pda(Buffer.from('addr'), v.configPda.toBuffer(), a.toBuffer());
const txPda = (v: VaultKeys, i: bigint) => multisig.getTransactionPda({ multisigPda: v.msPda, index: i })[0];
const propPda = (v: VaultKeys, i: bigint) => multisig.getProposalPda({ multisigPda: v.msPda, transactionIndex: i })[0];

// ---------------- account decoding (layouts in the spec) ----------------

export type ConfigState = {
  owner: PublicKey;
  backup: PublicKey | null;
  cardsActive: number;
  frozen: boolean;
  frozenAt: number;
  actionNonce: bigint;
  policy: { ttl: number; enroll: number; recovery: number; long: number; sendDelay: number; addrDelay: number; window: number };
  freezeGen: number;
  controlGen: number;
  createdAt: number;
};
export function decodeConfig(d: Buffer): ConfigState {
  if (d[0] !== 4) throw new Error('This wallet was made by an older version. Create a new one.');
  const p = (i: number) => d.readUInt32LE(119 + i * 4);
  const backup = new PublicKey(d.subarray(65, 97));
  return {
    owner: new PublicKey(d.subarray(33, 65)),
    backup: backup.equals(PublicKey.default) ? null : backup,
    cardsActive: d[97],
    frozen: d[102] === 1,
    frozenAt: Number(d.readBigInt64LE(103)),
    actionNonce: d.readBigUInt64LE(111),
    policy: { ttl: p(0), enroll: p(1), recovery: p(2), long: p(3), sendDelay: p(4), addrDelay: p(5), window: p(6) },
    freezeGen: d.readUInt32LE(151),
    controlGen: d.readUInt32LE(155),
    createdAt: Number(d.readBigInt64LE(159)),
  };
}

export type ChainCard = { address: PublicKey; keyHash: string; lastAtc: number; active: boolean; modulus: Buffer };
export type ChainAction = { address: PublicKey; kind: number; payload: Buffer; createdAt: number; readyAt: number; expiresAt: number; status: number; starters: number; cancellers: number; freezeGen: number; controlGen: number };
export const KIND = { ADD_CARD: 1, SET_BACKUP: 2, REPLACE_OWNER: 3, REMOVE_CARD: 4, ADD_ADDRESS: 5, SET_POLICY: 6, UNFREEZE: 7 } as const;

/** Everything card-vault holds for this wallet: config, cards, time-locked actions. */
export async function loadVault(v: VaultKeys) {
  const [cfgInfo, accts] = await Promise.all([
    retry(() => conn.getAccountInfo(v.configPda)),
    retry(() => conn.getProgramAccounts(VAULT_PROGRAM, { filters: [{ memcmp: { offset: 1, bytes: v.configPda.toBase58() } }] })),
  ]);
  if (!cfgInfo) return null;
  const config = decodeConfig(Buffer.from(cfgInfo.data));
  const cards: ChainCard[] = [];
  const actions: ChainAction[] = [];
  for (const { pubkey, account } of accts) {
    const d = Buffer.from(account.data);
    if (d.length === 110 && d[0] === 2) {
      actions.push({
        address: pubkey,
        kind: d[41],
        payload: Buffer.from(d.subarray(42, 74)),
        starters: d[74],
        cancellers: d[75],
        createdAt: Number(d.readBigInt64LE(76)),
        readyAt: Number(d.readBigInt64LE(84)),
        expiresAt: Number(d.readBigInt64LE(92)),
        status: d[100],
        freezeGen: d.readUInt32LE(102),
        controlGen: d.readUInt32LE(106),
      });
    } else if (d[0] === 2 && d.length > 73 && d.length !== 171) {
      const len = d.readUInt16LE(71);
      if (d.length !== 73 + 2 * len) continue;
      cards.push({ address: pubkey, keyHash: hex(d.subarray(33, 65)), lastAtc: d.readUInt32LE(65), active: d[69] === 0, modulus: Buffer.from(d.subarray(73, 73 + len)) });
    }
  }
  return { config, cards, actions };
}

/** Finds a wallet owned by this phone key (e.g. after the app's local data was cleared but the key survived). */
export async function findVaultByOwner(owner: PublicKey): Promise<VaultKeys | null> {
  const res = await retry(() => conn.getProgramAccounts(VAULT_PROGRAM, { filters: [{ dataSize: 231 }, { memcmp: { offset: 33, bytes: owner.toBase58() } }] }));
  const live = res.filter((r) => r.account.data[0] === 4);
  if (!live.length) return null;
  return vaultKeys(new PublicKey(Buffer.from(live[live.length - 1].account.data).subarray(1, 33)));
}

/**
 * Lost phone: finds the wallet whose recovery key (Config.backup, offset 65) is this phrase's public key. The phrase key
 * is unique per wallet and single-use, so at most one live wallet matches.
 */
export async function findVaultByRecovery(recovery: PublicKey): Promise<VaultKeys | null> {
  const res = await retry(() => conn.getProgramAccounts(VAULT_PROGRAM, { filters: [{ dataSize: 231 }, { memcmp: { offset: 65, bytes: recovery.toBase58() } }] }));
  const live = res.filter((r) => r.account.data[0] === 4);
  if (!live.length) return null;
  return vaultKeys(new PublicKey(Buffer.from(live[live.length - 1].account.data).subarray(1, 33)));
}

// ---------------- instruction builders ----------------

export type Policy = typeof POLICY;
const policyBuf = (p: Policy = POLICY) => concat(u32(p.ttl), u32(p.enroll), u32(p.recovery), u32(p.long), u32(p.sendDelay), u32(p.addrDelay), u32(p.window), u32(0));
const keyData = (modulus: Uint8Array) => concat(lp(modulus), lp(r2Of(modulus)));
const tapData = (t: Tap) => concat(lp(t.signature), lp(t.cardData), t.term8 ? lp(t.term8) : Buffer.alloc(0));

/**
 * Account creation in ONE transaction (spec "client obligations"): Squads controlled multisig {phone, cosigner PDA},
 * card-vault InitConfig, and the first card. Atomic: either the whole wallet exists or nothing does.
 */
export async function createVault(phone: PhoneSigner, modulus: Buffer, recovery?: PublicKey, policy: Policy = POLICY) {
  const createKey = Keypair.generate();
  const [msPda] = multisig.getMultisigPda({ createKey: createKey.publicKey });
  const v = vaultKeys(msPda);
  const programConfig = await retry(() => multisig.accounts.ProgramConfig.fromAccountAddress(conn, multisig.getProgramConfigPda({})[0]));
  const createMs = multisig.instructions.multisigCreateV2({
    createKey: createKey.publicKey,
    creator: phone.publicKey,
    multisigPda: msPda,
    configAuthority: v.configPda,
    timeLock: 0,
    threshold: 2,
    treasury: programConfig.treasury,
    // Rent of each send's Squads accounts (transaction + proposal) goes back to the phone key when they are closed
    // after execution (reclaimRent). Without a collector Squads can't close them and every send locks its rent forever.
    rentCollector: phone.publicKey,
    members: [
      { key: phone.publicKey, permissions: Permissions.all() },
      { key: v.cosigner, permissions: Permissions.fromPermissions([Permission.Vote]) },
    ],
  });
  const init = new TransactionInstruction({
    programId: VAULT_PROGRAM,
    data: concat([2], policyBuf(policy), (recovery ?? PublicKey.default).toBuffer()), // recovery phrase key, set instantly at creation
    keys: [S(phone.publicKey, true), W(v.configPda), R(msPda), S(phone.publicKey), R(SystemProgram.programId)],
  });
  const keyHash = sha256(modulus);
  const enroll = new TransactionInstruction({
    programId: VAULT_PROGRAM,
    data: concat([3], keyData(modulus)),
    keys: [S(phone.publicKey, true), W(v.configPda), W(cardPda(v, keyHash)), S(phone.publicKey), R(SystemProgram.programId)],
  });
  const sig = await sendTx([createMs, init, enroll], [phone, createKey], { cu: 400_000 });
  return { keys: v, signature: sig, keyHash: hex(keyHash) };
}

// Factor proofs ("auth"): mask (1 owner, 2 recovery key = backup, 4 card) + the card tap over
// sha256(ACTION_DOMAIN || config || purpose). Account order: owner, backup, card.
export const actionHash = (v: VaultKeys, purpose: Uint8Array) => sha256(ACTION_DOMAIN, v.configPda.toBuffer(), purpose);
export const actionChallenge = (v: VaultKeys, purpose: Uint8Array) => challengeFields(actionHash(v, purpose));

// ---------------- "lock, then randomness" (cards that sign only a 4-byte number) ----------------
// The phone locks the exact challenge hash h on-chain (CommitTap); the 4-byte code the card signs is
// sha256(TAP_DOMAIN || config || h || lock slot || r || hash(r))[..4], r = the first slot after the lock: nobody knows it
// when the payment is locked, and a locked payment can no longer be changed. Single use, ~2 min, one per wallet.

export const tapPda = (v: VaultKeys) => pda(Buffer.from('tap'), v.configPda.toBuffer());
const commitIx = (v: VaultKeys, signer: PublicKey, payer: PublicKey, target: { index: bigint } | { h: Buffer }) =>
  new TransactionInstruction({
    programId: VAULT_PROGRAM,
    data: 'h' in target ? concat([16, 1], target.h) : Buffer.from([16, 0]),
    keys: [
      S(payer, true),
      R(v.configPda),
      W(tapPda(v)),
      S(signer),
      R(SystemProgram.programId),
      ...('index' in target ? [R(v.msPda), R(propPda(v, target.index)), R(txPda(v, target.index))] : []),
    ],
  });

/** A new lock needs the previous one used or ~10 s old (rate limit): wait for that if needed. */
async function waitTapFree(v: VaultKeys) {
  for (let i = 0; i < 40; i++) {
    const a = await retry(() => conn.getAccountInfo(tapPda(v), 'confirmed'));
    if (!a || a.data.length < 75 || a.data[73] === 1) return;
    const slot = BigInt(await retry(() => conn.getSlot('confirmed')));
    if (slot >= a.data.readBigUInt64LE(65) + TAP_GAP_SLOTS) return;
    await new Promise((r) => setTimeout(r, 600));
  }
}

/**
 * Lock an action challenge hash (freeze/unfreeze/revoke/AddCard/...): its own small transaction. The lock must be
 * signed by the owner or the recovery key: on a new phone (lost-phone recovery) `signer` = the recovery key, `phone`
 * (the new phone key, not yet a member) only pays.
 */
export async function lockTap(v: VaultKeys, phone: PhoneSigner, h: Buffer, signer: AnySigner = phone) {
  await waitTapFree(v);
  return sendTx([commitIx(v, signer.publicKey, phone.publicKey, { h })], signer === phone ? [phone] : [phone, signer]);
}

/** The 4-byte code for the current lock of `h`: waits until the slot after the lock exists. */
export async function revealCode(v: VaultKeys, h: Buffer): Promise<Buffer> {
  for (let i = 0; i < 60; i++) {
    const t = await retry(() => conn.getAccountInfo(tapPda(v), 'confirmed'));
    if (t && t.data.length >= 75 && Buffer.from(t.data.subarray(33, 65)).equals(h)) {
      const lock = Buffer.from(t.data).readBigUInt64LE(65);
      const sh = await retry(() => conn.getAccountInfo(SYSVAR_SLOT_HASHES_PUBKEY, 'confirmed'));
      if (sh) {
        const d = Buffer.from(sh.data);
        const n = Number(d.readBigUInt64LE(0));
        let best = -1;
        for (let k = 0; k < n; k++) {
          if (d.readBigUInt64LE(8 + k * 40) > lock) best = k;
          else break;
        }
        if (best >= 0) {
          const slot = d.readBigUInt64LE(8 + best * 40);
          return sha256(TAP_DOMAIN, v.configPda.toBuffer(), h, u64(lock), u64(slot), d.subarray(16 + best * 40, 48 + best * 40)).subarray(0, 4);
        }
      }
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error('timeout: the network did not produce the next block in time');
}

/** What a locked-code card is asked to sign: UN = code, amount 0, its own currency. */
export const lockedChallenge = (code: Buffer, currency = DEFAULT_COUNTRY) => concat(code, Buffer.alloc(6), Buffer.from(currency, 'hex'));
export type CardProof = { keyHash: string; tap: Tap };
/** The second factor next to the phone: a card tap, or the recovery phrase's key (used once, never stored). */
export type Second = CardProof | { recovery: Keypair };
const split = (x?: Second) => (!x ? {} : 'recovery' in x ? { backup: x.recovery } : { card: x });
function auth(v: VaultKeys, { owner, backup, card }: { owner?: PhoneSigner; backup?: Keypair; card?: CardProof }) {
  let mask = 0;
  const keys: AccountMeta[] = [];
  const signers: AnySigner[] = [];
  let tail = Buffer.alloc(0);
  if (owner) {
    mask |= 1;
    keys.push(S(owner.publicKey));
    signers.push(owner);
  }
  if (backup) {
    mask |= 2;
    keys.push(S(backup.publicKey));
    signers.push(backup);
  }
  if (card) {
    mask |= 4;
    keys.push(W(cardPda(v, Buffer.from(card.keyHash, 'hex'))));
    if (card.tap.term8) keys.push(W(tapPda(v)), R(SYSVAR_SLOT_HASHES_PUBKEY));
    tail = tapData(card.tap);
  }
  return { data: concat([mask], tail), keys, signers };
}

// Purposes (what a card tap for each instruction must sign).
export const purpose = {
  freeze: (gen: number) => concat([9], u32(gen)),
  unfreeze: (gen: number) => concat([10], u32(gen)),
  revoke: (v: VaultKeys, keyHash: string, controlGen: number) => concat([4], cardPda(v, Buffer.from(keyHash, 'hex')).toBuffer(), u32(controlGen)),
  start: (action: PublicKey, kind: number, payload: Uint8Array) => concat([6], action.toBuffer(), [kind], payload),
  cancel: (action: PublicKey) => concat([7], action.toBuffer()),
};
export const nextActionPda = (v: VaultKeys, nonce: bigint) => pda(Buffer.from('action'), v.configPda.toBuffer(), u64(nonce));

export async function freeze(v: VaultKeys, phone: PhoneSigner) {
  const a = auth(v, { owner: phone });
  return sendTx([new TransactionInstruction({ programId: VAULT_PROGRAM, data: concat([9], a.data), keys: [W(v.configPda), ...a.keys] })], [phone]);
}

export async function unfreeze(v: VaultKeys, phone: PhoneSigner, second: Second) {
  const a = auth(v, { owner: phone, ...split(second) });
  return sendTx([new TransactionInstruction({ programId: VAULT_PROGRAM, data: concat([10], a.data), keys: [W(v.configPda), ...a.keys] })], [phone, ...a.signers.slice(1)], { cu: CU_TAP });
}

/** Instant removal with two factors: this phone + a card tap (any active card, the one being removed included) or the recovery phrase. */
export async function revokeCard(v: VaultKeys, phone: PhoneSigner, targetKeyHash: string, second: Second) {
  const a = auth(v, { owner: phone, ...split(second) });
  return sendTx(
    [new TransactionInstruction({ programId: VAULT_PROGRAM, data: concat([4], a.data), keys: [W(v.configPda), W(cardPda(v, Buffer.from(targetKeyHash, 'hex'))), ...a.keys] })],
    [phone, ...a.signers.slice(1)],
    { cu: CU_TAP },
  );
}

/** StartAction (time-locked): this phone + a card tap or the recovery phrase (v5: the phone alone can't start anything). */
export async function startAction(v: VaultKeys, phone: PhoneSigner, action: PublicKey, kind: number, payload: Buffer, second?: Second) {
  const a = auth(v, { owner: phone, ...split(second) });
  const ix = new TransactionInstruction({
    programId: VAULT_PROGRAM,
    data: concat([6, kind], payload, a.data),
    keys: [S(phone.publicKey, true), W(v.configPda), W(action), R(SystemProgram.programId), ...a.keys],
  });
  return sendTx([ix], [phone, ...a.signers.slice(1)], { cu: second && !('recovery' in second) ? CU_TAP : 200_000 });
}

/**
 * Lost phone, on the NEW phone: card + recovery phrase start ReplaceOwner(new phone key). Waits recovery_delay; then
 * anyone (this new phone) executes it: card-vault adds the new key to the Squads multisig, removes the old phone key,
 * makes it the owner and retires the phrase (single use). Cancellers: any card or the recovery key, never the old phone.
 * `newPhone` only pays here (it is not a member yet).
 */
export async function startRecovery(v: VaultKeys, newPhone: PhoneSigner, recovery: Keypair, card: CardProof, action: PublicKey) {
  const a = auth(v, { backup: recovery, card });
  const ix = new TransactionInstruction({
    programId: VAULT_PROGRAM,
    data: concat([6, KIND.REPLACE_OWNER], newPhone.publicKey.toBuffer(), a.data),
    keys: [S(newPhone.publicKey, true), W(v.configPda), W(action), R(SystemProgram.programId), ...a.keys],
  });
  return sendTx([ix], [newPhone, recovery], { cu: CU_TAP });
}

export async function cancelAction(v: VaultKeys, phone: PhoneSigner, action: PublicKey) {
  const a = auth(v, { owner: phone });
  return sendTx([new TransactionInstruction({ programId: VAULT_PROGRAM, data: concat([7], a.data), keys: [R(v.configPda), W(action), ...a.keys] })], [phone]);
}

/** CancelAction proven by a card tap only (e.g. stopping a phone-alone RemoveCard, where the phone is not a canceller). */
export async function cancelActionWithCard(v: VaultKeys, phone: PhoneSigner, action: PublicKey, card: { keyHash: string; tap: Tap }) {
  const a = auth(v, { card });
  return sendTx([new TransactionInstruction({ programId: VAULT_PROGRAM, data: concat([7], a.data), keys: [R(v.configPda), W(action), ...a.keys] })], [phone], { cu: CU_TAP });
}

/** ExecuteAction after the time-lock (anyone may send it; the app does). AddCard needs the new card's key. */
export async function executeAction(v: VaultKeys, phone: PhoneSigner, action: ChainAction, opts: { modulus?: Buffer } = {}) {
  const extra: AccountMeta[] = [];
  let data = Buffer.alloc(0);
  if (action.kind === KIND.ADD_CARD) {
    if (!opts.modulus) throw new Error('missing card key');
    extra.push(W(cardPda(v, action.payload)));
    data = keyData(opts.modulus);
  } else if (action.kind === KIND.REMOVE_CARD) {
    extra.push(W(cardPda(v, action.payload)));
  } else if (action.kind === KIND.ADD_ADDRESS) {
    extra.push(W(addrPda(v, new PublicKey(action.payload))));
  }
  const ix = new TransactionInstruction({
    programId: VAULT_PROGRAM,
    data: concat([8], data),
    keys: [S(phone.publicKey, true), W(v.configPda), W(action.address), W(v.msPda), R(SQUADS_PROGRAM), R(SystemProgram.programId), ...extra],
  });
  return sendTx([ix], [phone], { cu: 300_000 });
}

export async function closeAction(v: VaultKeys, phone: PhoneSigner, action: PublicKey, owner: PublicKey) {
  return sendTx([new TransactionInstruction({ programId: VAULT_PROGRAM, data: Buffer.from([14]), keys: [R(v.configPda), W(action), W(owner)] })], [phone]);
}

// ---------------- sending ----------------

export type SendSpec = { to: PublicKey; amount: bigint } & ({ kind: 'sol' } | { kind: 'spl'; mint: PublicKey; decimals: number; program: PublicKey });

export const ataOf = (owner: PublicKey, mint: PublicKey, program: PublicKey) =>
  PublicKey.findProgramAddressSync([owner.toBuffer(), program.toBuffer(), mint.toBuffer()], ATA_PROGRAM)[0];

/** CreateIdempotent for the recipient's token account, paid by the phone (kept out of the vault tx so it stays a simple send). */
const createAtaIx = (payer: PublicKey, owner: PublicKey, mint: PublicKey, program: PublicKey) =>
  new TransactionInstruction({
    programId: ATA_PROGRAM,
    data: Buffer.from([1]),
    keys: [S(payer, true), W(ataOf(owner, mint, program)), R(owner), R(mint), R(SystemProgram.programId), R(program)],
  });

function innerIx(v: VaultKeys, s: SendSpec): { ix: TransactionInstruction; dest: PublicKey } {
  if (s.kind === 'sol') return { ix: SystemProgram.transfer({ fromPubkey: v.vaultPda, toPubkey: s.to, lamports: s.amount }), dest: s.to };
  const src = ataOf(v.vaultPda, s.mint, s.program);
  const dst = ataOf(s.to, s.mint, s.program);
  // TransferChecked (12): source, mint, destination, authority (the vault) — exactly 4 accounts = a "simple send".
  const ix = new TransactionInstruction({
    programId: s.program,
    data: concat([12], u64(s.amount), [s.decimals]),
    keys: [W(src), R(s.mint), W(dst), { pubkey: v.vaultPda, isSigner: true, isWritable: false }],
  });
  return { ix, dest: dst };
}

/** `locked`: the card signs a locked code (CommitTap sent with the proposal) instead of the 84-bit challenge. */
export type Prepared = { index: bigint; proposal: PublicKey; challenge: Buffer; h: Buffer; locked: boolean; dest: PublicKey; spec?: SendSpec; createdAt: number };
export type PrepareOpts = { lock?: { currency: string } };

/**
 * Step 1 of a send: the phone creates the Squads VaultTransaction + Proposal and votes. Returns the challenge the card
 * must sign, computed from the VaultTransaction as stored on chain (spec: never from local data).
 */
export async function prepareSend(v: VaultKeys, phone: PhoneSigner, s: SendSpec, opts: PrepareOpts = {}): Promise<Prepared> {
  const pre: TransactionInstruction[] = [];
  if (s.kind === 'spl') {
    const dst = ataOf(s.to, s.mint, s.program);
    const info = await retry(() => conn.getAccountInfo(dst));
    if (!info) pre.push(createAtaIx(phone.publicKey, s.to, s.mint, s.program));
  }
  const { ix, dest } = innerIx(v, s);
  return { ...(await prepareTx(v, phone, [ix], { ...opts, pre, dest })), spec: s };
}

/**
 * Step 1 for ANY vault transaction (sends, swaps): `inner` runs with the vault as signer when Squads executes it; `pre`
 * runs in the propose transaction, paid by the phone. Anything but one plain transfer is "not a simple send" for
 * card-vault: instant while send_delay = 0 (wallets made by this app), otherwise it takes the delay path.
 * No address lookup tables in `inner` (card-vault refuses them, error 108).
 */
export async function prepareTx(
  v: VaultKeys,
  phone: PhoneSigner,
  inner: TransactionInstruction[],
  opts: PrepareOpts & { pre?: TransactionInstruction[]; dest?: PublicKey } = {},
): Promise<Prepared> {
  const ms = await retry(() => multisig.accounts.Multisig.fromAccountAddress(conn, v.msPda));
  const index = BigInt(ms.transactionIndex.toString()) + 1n;
  const { blockhash } = await retry(() => conn.getLatestBlockhash('confirmed'));
  const message = new TransactionMessage({ payerKey: v.vaultPda, recentBlockhash: blockhash, instructions: inner });
  if (opts.lock) await waitTapFree(v);
  const create = multisig.instructions.vaultTransactionCreate({ multisigPda: v.msPda, transactionIndex: index, creator: phone.publicKey, rentPayer: phone.publicKey, vaultIndex: 0, ephemeralSigners: 0, transactionMessage: message });
  const rest = [
    multisig.instructions.proposalCreate({ multisigPda: v.msPda, transactionIndex: index, creator: phone.publicKey, rentPayer: phone.publicKey }),
    multisig.instructions.proposalApprove({ multisigPda: v.msPda, transactionIndex: index, member: phone.publicKey }),
    // The lock goes in the SAME transaction as the proposal: the payment is fixed before the randomness exists.
    ...(opts.lock ? [commitIx(v, phone.publicKey, phone.publicKey, { index })] : []),
  ];
  const pre = opts.pre ?? [];
  try {
    await sendTx([...pre, create, ...rest], [phone]);
  } catch (e) {
    // A bigger vault transaction (e.g. a swap) does not fit next to the proposal: store it first, then propose.
    if (!tooLarge(e)) throw e;
    await sendTx([...pre, create], [phone], { cu: 200_000 });
    await sendTx(rest, [phone]);
  }
  const proposal = propPda(v, index);
  const dest = opts.dest ?? v.vaultPda;
  const vt = await retry(async () => {
    const a = await conn.getAccountInfo(txPda(v, index));
    if (!a) throw new Error('503 vault transaction not visible yet');
    return a;
  });
  const h = sha256(APPROVE_DOMAIN, v.msPda.toBuffer(), proposal.toBuffer(), Buffer.from(vt.data));
  const challenge = opts.lock ? lockedChallenge(await revealCode(v, h), opts.lock.currency) : challengeFields(h);
  return { index, proposal, challenge, h, locked: !!opts.lock, dest, createdAt: Date.now() };
}

const tooLarge = (e: unknown) => /too large|overrun|exceeds|RangeError|encoding/i.test(String((e as Error)?.message ?? e));

/**
 * Step 2: card-vault checks the tap and votes with the cosigner PDA (instant: send_delay is 0 for wallets made by this
 * app), then Squads executes the transfer — both in one transaction, so the money moves or nothing happens.
 */
export async function approveAndExecute(v: VaultKeys, phone: PhoneSigner, p: Prepared, card: { keyHash: string; tap: Tap }, opts: { executeCu?: number; lookups?: AddressLookupTableAccount[] } = {}) {
  const approve = new TransactionInstruction({
    programId: VAULT_PROGRAM,
    data: concat([5, 0], tapData(card.tap)),
    keys: [
      R(v.configPda),
      W(cardPda(v, Buffer.from(card.keyHash, 'hex'))),
      W(v.cosigner),
      R(SQUADS_PROGRAM),
      R(v.msPda),
      W(p.proposal),
      R(txPda(v, p.index)),
      S(phone.publicKey, true),
      W(approvalPda(v, p.proposal)),
      R(addrPda(v, p.dest)),
      R(SystemProgram.programId),
      ...(card.tap.term8 ? [W(tapPda(v)), R(SYSVAR_SLOT_HASHES_PUBKEY)] : []),
    ],
  });
  const { instruction, lookupTableAccounts } = await retry(() => multisig.instructions.vaultTransactionExecute({ connection: conn, multisigPda: v.msPda, transactionIndex: p.index, member: phone.publicKey }));
  try {
    return await sendTx([approve, instruction], [phone], { cu: CU_TAP + (opts.executeCu ?? 100_000), lookups: [...lookupTableAccounts, ...(opts.lookups ?? [])] });
  } catch (e) {
    // Big card keys (1408-bit) + a locked-code tap can make one transaction too large: approve, then execute.
    if (!tooLarge(e)) throw e;
    await sendTx([approve], [phone], { cu: CU_TAP });
    return sendTx([instruction], [phone], { cu: opts.executeCu ?? 200_000, lookups: [...lookupTableAccounts, ...(opts.lookups ?? [])] });
  }
}

/**
 * After a send executed: close its Squads transaction + proposal accounts, rent back to the phone key. Only works for
 * wallets created with a rent collector (all wallets made after 2026-11-22); older ones keep the accounts.
 */
export async function reclaimRent(v: VaultKeys, phone: PhoneSigner, index: bigint) {
  const ms = await retry(() => multisig.accounts.Multisig.fromAccountAddress(conn, v.msPda));
  if (!ms.rentCollector?.equals(phone.publicKey)) return null;
  return sendTx([multisig.instructions.vaultTransactionAccountsClose({ multisigPda: v.msPda, rentCollector: phone.publicKey, transactionIndex: index })], [phone]);
}

export const TOKEN_PROGRAMS = [TOKEN_PROGRAM, TOKEN_2022_PROGRAM];
