import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js';
import { Buffer, fromHex, hex, sha256 } from '@/chain/bytes';
import { conn, humanError, retry } from '@/chain/rpc';
import * as V from '@/chain/vault';
import * as S from '@/chain/swap';
import { POLICY, waitText } from '@/chain/config';
import { connectWallet as mwaConnect, createPhoneKey, deletePhoneKey, isWallet, loadPhoneKey, type PhoneSigner } from '@/chain/keys';
import { deleteTestCard, type CardKind, type Tap } from '@/chain/card';
import { DEFAULT_COUNTRY, type SigKind } from '@/chain/emv';
import { fundPhone, fundWallet, sponsorEnabled, SponsorError } from '@/chain/sponsor';
import { loadHoldings, loadMeta, toRaw, type Holding, type TokenMeta } from '@/chain/tokens';
import { loadHistory, type ChainTx } from '@/chain/history';
import { toast } from '@/components/Toast';
import { setWallet, track } from './telemetry';
import type { Alert, Card, Contact, Token, Tx } from './mock';
import type { CardTheme } from './theme';

/** Draft of the send being built (recipient → amount → review → tap). `amountText` is exact (no float rounding). */
export type Draft = { contactId: string; amount: number; amountText: string; tokenId: string; symbol: string; note?: string };
/** Swap being built (swap → review → tap): the reviewed quote; `inText` is the exact typed amount. */
export type SwapDraft = { quote: S.Quote; inText: string };

/**
 * `sig` / `country` / `currency`: how the card signs and what to present to it (read at enrollment; phone-only, never
 * sent). Cards enrolled before 2026-11-26 have none → treated as 'fdda' in India.
 */
type LocalCard = { nickname: string; theme: CardTheme; kind: CardKind; addedAt: number; sig?: SigKind; country?: string; currency?: string };
export type CardMeta = { kind: CardKind; nickname: string; theme: CardTheme; sig?: SigKind; country?: string; currency?: string };
type Local = {
  /** Squads multisig address of this phone's wallet */
  ms: string | null;
  cards: Record<string, LocalCard>;
  /** public keys of cards waiting for their AddCard time-lock (needed to execute it); public data only */
  pendingKeys: Record<string, string>;
  contacts: Contact[];
  /** per signature: what this phone knows about its own sends */
  notes: Record<string, { note?: string; cardId?: string }>;
  alerts: Alert[];
  seen: string[];
  askEverySend: boolean;
  alertsOn: boolean;
  name: string;
  /** Lost-phone recovery in progress on THIS (new) phone: the pending ReplaceOwner action. */
  restore?: { action: string; readyAt: number } | null;
  /** This phone took the wallet over from a lost phone: other cards' signing kinds are unknown here. */
  restored?: boolean;
};
const EMPTY: Local = { ms: null, cards: {}, pendingKeys: {}, contacts: [], notes: {}, alerts: [], seen: [], askEverySend: false, alertsOn: true, name: '' };
const STORE_KEY = 'wallet.local.v2';

type Chain = NonNullable<Awaited<ReturnType<typeof V.loadVault>>>;
/** restoring = this new phone waits for its lost-phone recovery; removed = another phone took this wallet over. */
type Status = 'booting' | 'new' | 'ready' | 'restoring' | 'removed';
export type RestoreState = { phase: 'waiting' | 'finishing' | 'done' | 'stopped'; readyAt: number };

const HUES: [string, string][] = [
  ['#FFB3A3', '#E5262E'],
  ['#FFD08A', '#E08A1E'],
  ['#9ED6FF', '#3D7BD9'],
  ['#C9B3FF', '#7A4FE0'],
  ['#A6F0C6', '#2E9B63'],
];
const hueFor = (s: string) => HUES[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % HUES.length];
const shortA = (a: string) => a.slice(0, 4) + '…' + a.slice(-4);
const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase() || '•';
export const isAddress = (s: string) => {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return false;
  try {
    return new PublicKey(s).toBytes().length === 32;
  } catch {
    return false;
  }
};
const TOKEN_LOOK: Record<string, { glyph: string; colors: [string, string] }> = {
  SOL: { glyph: 'S', colors: ['#B98CFF', '#19C3A6'] },
  USDC: { glyph: '$', colors: ['#5AA2FF', '#1F5FBF'] },
};

function useWalletState() {
  const [status, setStatus] = useState<Status>('booting');
  const [unlocked, setUnlocked] = useState(false);
  const [local, setLocal] = useState<Local>(EMPTY);
  const [chain, setChain] = useState<Chain | null>(null);
  const [holdings, setHoldings] = useState<Holding[]>([]);
  const [meta, setMeta] = useState<Record<string, TokenMeta>>({});
  const [history, setHistory] = useState<ChainTx[]>([]);
  const [feeLamports, setFeeLamports] = useState<number | null>(null);
  const [loaded, setLoaded] = useState({ chain: false, balances: false, history: false });
  const [refreshing, setRefreshing] = useState(false);
  const [netError, setNetError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [swapDraft, setSwapDraft] = useState<SwapDraft | null>(null);
  const phone = useRef<PhoneSigner | null>(null);
  /** Who holds the phone key: a Mobile Wallet Adapter wallet (Seed Vault / wallet app) or this app. */
  const [phoneHolder, setPhoneHolder] = useState<{ kind: 'wallet' | 'builtin'; label?: string } | null>(null);
  const setPhone = (k: PhoneSigner | null) => {
    phone.current = k;
    setPhoneHolder(!k ? null : isWallet(k) ? { kind: 'wallet', label: k.label } : { kind: 'builtin' });
  };
  const localRef = useRef(local);
  const chainRef = useRef(chain);
  const busy = useRef(false);
  const failedActions = useRef(new Set<string>());

  const keys = useMemo(() => (local.ms ? V.vaultKeys(new PublicKey(local.ms)) : null), [local.ms]);
  const keysRef = useRef(keys);
  const holdingsRef = useRef(holdings);
  useLayoutEffect(() => {
    localRef.current = local;
    chainRef.current = chain;
    keysRef.current = keys;
    holdingsRef.current = holdings;
  });
  // Failure logs carry the devnet wallet address (public on chain) so a failed tx can be looked up.
  useEffect(() => {
    if (keys) setWallet(keys.vaultPda.toBase58(), phone.current?.publicKey.toBase58());
  }, [keys]);

  const save = useCallback((p: Partial<Local> | ((l: Local) => Partial<Local>)) => {
    setLocal((prev) => {
      const next = { ...prev, ...(typeof p === 'function' ? p(prev) : p) };
      AsyncStorage.setItem(STORE_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);
  const alert = useCallback(
    (title: string, body: string, kind: Alert['kind']) => save((l) => ({ alerts: [{ id: 'a' + Date.now() + Math.random(), title, body, ts: Date.now(), kind, read: false }, ...l.alerts].slice(0, 60) })),
    [save],
  );

  // ---------- boot: local data + phone key; re-find the wallet on chain if local data was lost ----------
  useEffect(() => {
    (async () => {
      let l = EMPTY;
      try {
        const raw = await AsyncStorage.getItem(STORE_KEY);
        if (raw) l = { ...EMPTY, ...(JSON.parse(raw) as Local) };
      } catch {}
      const k = await loadPhoneKey().catch(() => null);
      setPhone(k);
      if (k && !l.ms) {
        const found = await V.findVaultByOwner(k.publicKey).catch(() => null);
        if (found) l = { ...l, ms: found.msPda.toBase58() };
      }
      setLocal(l);
      setStatus(k && l.ms ? (l.restore ? 'restoring' : 'ready') : 'new');
    })();
  }, []);

  // ---------- reads ----------
  const refresh = useCallback(
    async (opts: { quiet?: boolean } = {}) => {
      const v = keysRef.current;
      if (!v || busy.current) return;
      busy.current = true;
      if (!opts.quiet) setRefreshing(true);
      try {
        const [st, hold, hist, fee] = await Promise.all([
          V.loadVault(v),
          loadHoldings(v.vaultPda),
          loadHistory(v.vaultPda).catch(() => null),
          phone.current ? retry(() => conn.getBalance(phone.current!.publicKey, 'confirmed')).catch(() => null) : Promise.resolve(null),
        ]);
        if (st) setChain(st);
        // Another phone took this wallet over (lost-phone recovery executed): this phone can no longer act.
        if (st && phone.current && !st.config.owner.equals(phone.current.publicKey) && !localRef.current.restore) {
          setStatus('removed');
          return;
        }
        setHoldings(hold);
        if (hist) setHistory(hist);
        if (fee !== null) setFeeLamports(fee);
        setLoaded((p) => ({ chain: true, balances: true, history: !!hist || p.history }));
        setNetError(null);
        loadMeta([...new Set([...hold.map((h) => h.id), ...S.SWAP_TOKENS.map((t) => t.id)])]).then((m) => setMeta((p) => ({ ...p, ...m })));
        // new incoming payments → alerts (first load just marks everything as seen)
        if (hist) {
          const l = localRef.current;
          const seen = new Set(l.seen);
          const fresh = hist.filter((t) => !seen.has(t.sig + t.asset));
          if (l.seen.length && fresh.length) {
            for (const t of fresh) if (t.delta > 0) alert('Money received', `${fmtNum(t.delta)} ${t.asset === 'SOL' ? 'SOL' : 'tokens'} arrived in your wallet.`, 'money');
          }
          if (fresh.length || !l.seen.length) save({ seen: [...hist.map((t) => t.sig + t.asset), ...l.seen].slice(0, 300) });
        }
        if (st) await runDueActions(v, st);
      } catch (e) {
        setNetError(humanError(e));
        if (!opts.quiet) toast.error(humanError(e));
      } finally {
        busy.current = false;
        setRefreshing(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [save, alert],
  );

  /** Solana has no timers: once a time-lock passes, this phone sends ExecuteAction itself (and closes finished ones). */
  async function runDueActions(v: V.VaultKeys, st: Chain) {
    const k = phone.current;
    if (!k) return;
    const now = Date.now() / 1000;
    for (const a of st.actions) {
      if (failedActions.current.has(a.address.toBase58())) continue;
      try {
        const dead = a.expiresAt < now || a.controlGen !== st.config.controlGen;
        if (a.status === 0 && !dead && a.readyAt <= now && !st.config.frozen) {
          if (a.kind === V.KIND.ADD_CARD) {
            const mod = localRef.current.pendingKeys[hex(a.payload)];
            if (!mod) continue;
            await V.executeAction(v, k, a, { modulus: fromHex(mod) });
            toast.success('Your new card is active');
            alert('Card active', 'Your new card can now approve payments.', 'security');
            if (a.starters & 2) alert('Recovery phrase used', 'It worked once and is now retired. Make a new one in Security.', 'security');
          } else if (a.kind === V.KIND.SET_BACKUP) {
            await V.executeAction(v, k, a);
            toast.success('Your new recovery phrase is active');
            alert('Recovery phrase active', 'Your new recovery phrase can now help you get back in.', 'security');
          } else if (a.kind === V.KIND.REMOVE_CARD) {
            // Older wallets only: phone-alone removal is disabled since card-vault v5.
            await V.executeAction(v, k, a);
            toast.success('Card removed');
          } else continue;
          await V.closeAction(v, k, a.address, st.config.owner).catch(() => {});
          const fresh = await V.loadVault(v);
          if (fresh) setChain(fresh);
        } else if (a.status !== 0 || dead) {
          await V.closeAction(v, k, a.address, st.config.owner).catch(() => failedActions.current.add(a.address.toBase58()));
        }
      } catch (e) {
        failedActions.current.add(a.address.toBase58());
        toast.error(humanError(e));
      }
    }
  }

  // auto refresh while unlocked and in the foreground
  useEffect(() => {
    if (status !== 'ready' || !unlocked) return;
    const first = setTimeout(() => refresh({ quiet: true }), 0);
    const id = setInterval(() => {
      if (AppState.currentState === 'active') refresh({ quiet: true });
    }, 20_000);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') refresh({ quiet: true });
      else if (s === 'background') setUnlocked(false); // biometric once per session: a new session after backgrounding
    });
    return () => {
      clearTimeout(first);
      clearInterval(id);
      sub.remove();
    };
  }, [status, unlocked, refresh]);

  // ---------- onboarding ----------
  const pendingRecovery = useRef<PublicKey | null>(null);
  const requirePhone = () => {
    if (!phone.current) throw new Error('No phone key. Restart the app.');
    return phone.current;
  };

  /** Step 1: phone key in the secure store + test SOL for network fees (devnet faucet). */
  const preparePhone = useCallback(async () => {
    const k = await createPhoneKey();
    setPhone(k);
    const bal = await retry(() => conn.getBalance(k.publicKey, 'confirmed'));
    setFeeLamports(bal);
    if (bal < 0.05 * LAMPORTS_PER_SOL) await fundFees(k.publicKey);
    return k.publicKey.toBase58();
  }, []);

  /** Phone key held by a Mobile Wallet Adapter wallet (Seed Vault on Seeker, or a wallet app). Opens the wallet picker. */
  const connectWallet = useCallback(async () => {
    const k = await mwaConnect();
    setPhone(k);
    track('wallet_connected', {});
    return { address: k.publicKey.toBase58(), label: k.label };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The phone key's address (creates the key if missing; idempotent). Shown when the faucet fails so the user can fund it. */
  const phoneAddress = useCallback(async () => {
    const k = await createPhoneKey();
    setPhone(k);
    return k.publicKey.toBase58();
  }, []);

  /** Test SOL for the phone key: our sponsor when configured (falls back to the public faucet if it's unreachable). */
  async function fundFees(k: PublicKey) {
    if (sponsorEnabled) {
      try {
        await fundPhone(k.toBase58());
        setFeeLamports(await retry(() => conn.getBalance(k, 'confirmed')));
        return;
      } catch (e) {
        // Limits and "already has enough" are real answers; only an unreachable sponsor falls back to the faucet.
        if (!(e instanceof SponsorError) || (e.code !== 'unreachable' && e.status < 500)) throw e;
      }
    }
    await airdrop(k);
  }

  async function airdrop(to: PublicKey, sol = 1) {
    try {
      const sig = await conn.requestAirdrop(to, sol * LAMPORTS_PER_SOL);
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        const s = (await conn.getSignatureStatuses([sig])).value[0];
        if (s?.err) throw new Error('airdrop failed');
        if (s?.confirmationStatus === 'confirmed' || s?.confirmationStatus === 'finalized') break;
      }
      const bal = await conn.getBalance(phone.current!.publicKey, 'confirmed');
      setFeeLamports(bal);
    } catch (e) {
      throw new Error('airdrop: ' + String((e as Error)?.message ?? e));
    }
  }

  /**
   * Step 2: one transaction creates the wallet with its first card. ONE wallet per phone key: if this phone already owns
   * a wallet (saved here, or found on chain after the app was killed mid-onboarding), that wallet is opened instead —
   * a second wallet would be invisible and unfunded (first testers hit this via Android back).
   */
  const createWallet = useCallback(
    async (modulus: Buffer, card: CardMeta): Promise<{ existing: boolean }> => {
      const k = requirePhone();
      if (localRef.current.ms) return { existing: true };
      const found = await V.findVaultByOwner(k.publicKey);
      if (found) {
        save({ ms: found.msPda.toBase58() });
        track('wallet_reopened', {});
        return { existing: true };
      }
      const r = await V.createVault(k, modulus, pendingRecovery.current ?? undefined);
      pendingRecovery.current = null;
      track('wallet_created', { card_kind: card.kind });
      save((l) => ({ ms: r.keys.msPda.toBase58(), cards: { ...l.cards, [r.keyHash]: { ...card, addedAt: Date.now() } } }));
      // Starter test SOL in the wallet itself, so a new tester can send right away. Best effort: never blocks onboarding.
      if (sponsorEnabled) fundWallet(k.publicKey.toBase58()).then(() => refresh({ quiet: true })).catch(() => {});
      alert('Wallet created', `${card.nickname} approves your payments.`, 'security');
      return { existing: false };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [save, alert, refresh],
  );

  const finishOnboarding = useCallback(() => {
    setStatus('ready');
    setUnlocked(true);
  }, []);

  // ---------- how card taps are bound ----------
  /**
   * Plain path: the card signs the 84-bit challenge (one transaction). Locked path (card-vault CommitTap, "lock, then
   * randomness"): used as soon as ANY active card of this wallet signs only amount 0 (sig 'zero'); every card signs the
   * locked code then (cards that sign anything sign it too). Country / currency: the cards' own (phone-only).
   */
  const tapPlanFor = (l: Local, ch: Chain | null) => {
    const active = (ch?.cards ?? []).filter((c) => c.active).map((c) => l.cards[c.keyHash]).filter(Boolean) as LocalCard[];
    // 'zero' (Visa, amount 0 only) and 'ia' (Mastercard INTERNAL AUTHENTICATE) cards sign only the 4-byte code.
    const zero = active.find((c) => c.sig === 'zero' || c.sig === 'ia');
    // A wallet taken over from a lost phone doesn't know how its other cards sign: the locked path works for all.
    const unknown = l.restored && (ch?.cards ?? []).some((c) => c.active && !l.cards[c.keyHash]?.sig);
    return {
      locked: !!zero || !!unknown,
      country: (zero ?? active[0])?.country ?? DEFAULT_COUNTRY,
      currency: (zero ?? active[0])?.currency ?? DEFAULT_COUNTRY,
    };
  };
  /** The challenge a card tap for this action must sign (locks it first on the locked path: one small transaction). */
  const actionTap = useCallback(async (purpose: Buffer): Promise<{ challenge: Buffer; locked: boolean }> => {
    const v = keysRef.current!;
    const plan = tapPlanFor(localRef.current, chainRef.current);
    if (!plan.locked) return { challenge: V.actionChallenge(v, purpose), locked: false };
    const h = V.actionHash(v, purpose);
    await V.lockTap(v, requirePhone(), h);
    return { challenge: V.lockedChallenge(await V.revealCode(v, h), plan.currency), locked: true };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- send ----------
  const prepareSend = useCallback(async (d: Draft) => {
    const v = keysRef.current!;
    const k = requirePhone();
    const h = holdingsRef.current.find((x) => x.id === d.tokenId);
    if (!h) throw new Error('Token not found');
    const contact = contactById(localRef.current.contacts, d.contactId);
    const to = new PublicKey(contact.address);
    const amount = toRaw(d.amountText, h.decimals);
    if (amount <= 0n) throw new Error('Enter an amount');
    if (amount > h.raw) throw new Error('insufficient funds');
    const spec: V.SendSpec = h.mint && h.program ? { kind: 'spl', to, amount, mint: h.mint, decimals: h.decimals, program: h.program } : { kind: 'sol', to, amount };
    const plan = tapPlanFor(localRef.current, chainRef.current);
    return V.prepareSend(v, k, spec, plan.locked ? { lock: { currency: plan.currency } } : {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const approveSend = useCallback(
    async (p: V.Prepared, card: { keyHash: string; tap: Tap }, d: Draft) => {
      const sig = await V.approveAndExecute(keysRef.current!, requirePhone(), p, card);
      track('send_ok', { token: d.symbol, card_kind: localRef.current.cards[card.keyHash]?.kind });
      // Get this send's Squads account rent back (best effort, in the background).
      V.reclaimRent(keysRef.current!, requirePhone(), p.index).catch(() => {});
      save((l) => ({
        notes: { ...l.notes, [sig]: { note: d.note, cardId: card.keyHash } },
        seen: [sig + d.tokenId, ...l.seen],
      }));
      const c = contactById(localRef.current.contacts, d.contactId);
      alert('Payment sent', `${d.amountText} ${d.symbol} to ${c.name}, approved with ${localRef.current.cards[card.keyHash]?.nickname ?? 'your card'}.`, 'money');
      // optimistic: show it right away, the next refresh replaces it with chain data
      setHistory((hst) => [{ sig, ts: Date.now(), asset: d.tokenId, delta: -d.amount, counterparty: c.address, failed: false, swap: false }, ...hst]);
      setHoldings((hs) => hs.map((h) => (h.id === d.tokenId ? { ...h, raw: h.raw - toRaw(d.amountText, h.decimals), amount: h.amount - d.amount } : h)));
      setTimeout(() => refresh({ quiet: true }), 2500);
      return sig;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [save, alert, refresh],
  );

  // ---------- lost phone: recovery on THIS new phone (card + recovery phrase → ReplaceOwner) ----------
  // The phrase key lives in memory only, from typing it until the start transaction is sent (never stored).
  const restoreCtx = useRef<{ v: V.VaultKeys; st: Chain; recovery: Keypair; action?: PublicKey; card?: { keyHash: string; info: CardMeta } } | null>(null);

  /** Step 1: phone key + fee SOL for this new phone, then find the wallet from the phrase's public key. */
  const restoreFind = useCallback(async (recovery: Keypair) => {
    restoreCtx.current = null;
    const k = await createPhoneKey();
    setPhone(k);
    const v = await V.findVaultByRecovery(recovery.publicKey);
    if (!v) throw new Error('No wallet uses this recovery phrase. It may have been used already or replaced by a newer one.');
    const st = await V.loadVault(v);
    if (!st) throw new Error('No wallet uses this recovery phrase.');
    if (st.config.owner.equals(k.publicKey)) throw new Error('This phone already owns that wallet.');
    const bal = await retry(() => conn.getBalance(k.publicKey, 'confirmed'));
    setFeeLamports(bal);
    if (bal < 0.02 * LAMPORTS_PER_SOL) await fundFees(k.publicKey);
    restoreCtx.current = { v, st, recovery };
    track('restore_found', {});
    return { cards: st.cards.filter((c) => c.active).length, waits: waitText(st.config.policy.recovery) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Step 2: the card read on this phone must be one of the wallet's active cards. Returns the challenge it must sign:
   * plain for cards that sign any digits (one transaction), else locked first (the phrase key signs the lock).
   */
  const restoreChallenge = useCallback(async (modulus: Buffer, info: { sig: SigKind; country: string; currency: string }) => {
    const c = restoreCtx.current;
    if (!c) throw new Error('Start again from your recovery phrase.');
    const keyHash = hex(sha256(modulus));
    if (!c.st.cards.some((x) => x.active && x.keyHash === keyHash)) throw new Error('This card isn’t one of that wallet’s cards. Try another of your cards.');
    const k = requirePhone();
    const fresh = (await V.loadVault(c.v)) ?? c.st;
    const action = V.nextActionPda(c.v, fresh.config.actionNonce);
    const purpose = V.purpose.start(action, V.KIND.REPLACE_OWNER, k.publicKey.toBuffer());
    c.action = action;
    c.card = { keyHash, info: { kind: 'nfc', nickname: 'Bank card', theme: 'graphite', sig: info.sig, country: info.country, currency: info.currency } };
    if (info.sig === 'fdda') return { challenge: V.actionChallenge(c.v, purpose), locked: false, card: { keyHash, modulus, lastAtc: fresh.cards.find((x) => x.keyHash === keyHash)!.lastAtc } };
    const h = V.actionHash(c.v, purpose);
    await V.lockTap(c.v, k, h, c.recovery);
    return { challenge: V.lockedChallenge(await V.revealCode(c.v, h), info.currency), locked: true, card: { keyHash, modulus, lastAtc: fresh.cards.find((x) => x.keyHash === keyHash)!.lastAtc } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Step 3: card tap + phrase start the move to this phone. The phrase key is dropped right after. */
  const restoreStart = useCallback(
    async (tap: { keyHash: string; tap: Tap }) => {
      const c = restoreCtx.current;
      if (!c?.action || !c.card) throw new Error('Start again from your recovery phrase.');
      const k = requirePhone();
      await V.startRecovery(c.v, k, c.recovery, tap, c.action);
      const st = await V.loadVault(c.v);
      const a = st?.actions.find((x) => x.address.equals(c.action!));
      const card = c.card;
      restoreCtx.current = null; // drop the phrase key
      save({ ms: c.v.msPda.toBase58(), restore: { action: c.action.toBase58(), readyAt: a?.readyAt ?? Date.now() / 1000 }, restored: true, cards: { [card.keyHash]: { ...card.info, addedAt: Date.now() } } });
      track('restore_started', { card_sig: card.info.sig });
      setStatus('restoring');
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [save],
  );
  const restoreCancel = useCallback(() => {
    restoreCtx.current = null;
  }, []);

  /** While restoring: once the wait is over, this phone completes the move (anyone may; card-vault checks the rules). */
  const restoreCheck = useCallback(async (): Promise<RestoreState> => {
    const v = keysRef.current;
    const r = localRef.current.restore;
    const k = phone.current;
    if (!v || !r || !k) return { phase: 'stopped', readyAt: 0 };
    const st = await V.loadVault(v);
    if (!st) return { phase: 'stopped', readyAt: r.readyAt };
    const done = () => {
      save({ restore: null });
      setChain(st);
      alert('Wallet moved to this phone', 'Your old phone was removed from the wallet. Make a new recovery phrase in Security: the old one was used up.', 'security');
      track('restore_done', {});
      return { phase: 'done' as const, readyAt: r.readyAt };
    };
    if (st.config.owner.equals(k.publicKey)) return done();
    const a = st.actions.find((x) => x.address.toBase58() === r.action);
    const now = Date.now() / 1000;
    if (!a || a.status === 2 || a.expiresAt < now || a.controlGen !== st.config.controlGen) return { phase: 'stopped', readyAt: r.readyAt };
    if (a.readyAt > now) return { phase: 'waiting', readyAt: a.readyAt };
    await V.executeAction(v, k, a);
    const after = await V.loadVault(v);
    if (after?.config.owner.equals(k.publicKey)) {
      V.closeAction(v, k, a.address, k.publicKey).catch(() => {});
      return done();
    }
    return { phase: 'finishing', readyAt: a.readyAt };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [save, alert]);

  /** Recovery finished: into the wallet (the phone is the owner now). */
  const enterRestored = useCallback(() => {
    setStatus('ready');
    setUnlocked(true);
  }, []);

  // ---------- swap ----------
  /** Live quote for the swap screen (on-chain pool reserves; no transaction). */
  const quoteSwap = useCallback(async (inId: string, outId: string, amountText: string, slippageBps: number) => {
    const i = S.swapToken(inId);
    const o = S.swapToken(outId);
    if (!i || !o) throw new S.SwapError('This token can’t be swapped yet');
    return S.quote(i, o, toRaw(amountText, i.decimals), slippageBps);
  }, []);

  /**
   * Step 1 of a swap: re-quote right now (the reviewed quote may be a minute old), refuse if the price got worse than
   * the reviewed minimum, then propose the vault transaction. The card signs exactly this transaction, minimum included.
   */
  const prepareSwap = useCallback(async (reviewed: S.Quote) => {
    const v = keysRef.current!;
    const k = requirePhone();
    const h = holdingsRef.current.find((x) => x.id === reviewed.input.id);
    const need = reviewed.inRaw + (reviewed.input.id === 'SOL' ? S.SOL_RESERVE : 0n);
    if (!h || h.raw < need) throw new Error('insufficient funds');
    const q = await S.quote(reviewed.input, reviewed.output, reviewed.inRaw, reviewed.slippageBps);
    if (q.outRaw < reviewed.minOutRaw) throw new S.SwapError('The price moved since you reviewed it. Go back for a new quote.');
    const plan = tapPlanFor(localRef.current, chainRef.current);
    const p = await V.prepareTx(v, k, S.swapInstructions(v, q), plan.locked ? { lock: { currency: plan.currency } } : {});
    return { p, q };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Step 2: card-vault checks the tap and votes, Squads executes the swap (wrap, swap, unwrap) in the same transaction. */
  const approveSwap = useCallback(
    async (p: V.Prepared, card: { keyHash: string; tap: Tap }, q: S.Quote, labels: { in: string; out: string }) => {
      const sig = await V.approveAndExecute(keysRef.current!, requirePhone(), p, card, { executeCu: S.SWAP_EXECUTE_CU });
      track('swap_ok', { pair: `${labels.in}>${labels.out}`, card_kind: localRef.current.cards[card.keyHash]?.kind });
      V.reclaimRent(keysRef.current!, requirePhone(), p.index).catch(() => {});
      save((l) => ({ notes: { ...l.notes, [sig]: { cardId: card.keyHash } }, seen: [sig + q.input.id, sig + q.output.id, ...l.seen] }));
      alert('Swap done', `${labels.in} → ${labels.out}, approved with ${localRef.current.cards[card.keyHash]?.nickname ?? 'your card'}.`, 'money');
      setTimeout(() => refresh({ quiet: true }), 2000);
      return sig;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [save, alert, refresh],
  );

  // ---------- security ----------
  const freeze = useCallback(async () => {
    await V.freeze(keysRef.current!, requirePhone());
    alert('Wallet frozen', 'Sends and pending changes are blocked until you unfreeze with this phone + a card.', 'security');
    setChain((c) => (c ? { ...c, config: { ...c.config, frozen: true } } : c));
    refresh({ quiet: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alert, refresh]);

  /** Signs-and-sends any action that needs a card tap. Returns the challenge first so the tap screen can show it. */
  const actionChallenge = useCallback((purpose: Buffer) => V.actionChallenge(keysRef.current!, purpose), []);

  const unfreeze = useCallback(
    async (second: V.Second) => {
      await V.unfreeze(keysRef.current!, requirePhone(), second);
      alert('Wallet unfrozen', 'Sends work again.', 'security');
      await refresh({ quiet: true });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [alert, refresh],
  );

  const revokeCard = useCallback(
    async (target: string, second: V.Second) => {
      await V.revokeCard(keysRef.current!, requirePhone(), target, second);
      const lc = localRef.current.cards[target];
      if (lc?.kind === 'test') deleteTestCard(target);
      alert('Card removed', `${lc?.nickname ?? 'A card'} can no longer approve payments.`, 'security');
      await refresh({ quiet: true });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [alert, refresh],
  );

  /** AddCard: phone + an existing card (or the recovery phrase) start it; it waits enroll_delay (24 h for new wallets), then this phone executes it. */
  const startAddCard = useCallback(
    async (modulus: Buffer, meta: CardMeta, second: V.Second, action: PublicKey) => {
      const keyHash = hex(sha256(modulus));
      await V.startAction(keysRef.current!, requirePhone(), action, V.KIND.ADD_CARD, Buffer.from(keyHash, 'hex'), second);
      save((l) => ({ pendingKeys: { ...l.pendingKeys, [keyHash]: hex(modulus) }, cards: { ...l.cards, [keyHash]: { ...meta, addedAt: Date.now() } } }));
      alert('New card waiting', `${meta.nickname} becomes active in ${waitText(chainRef.current?.config.policy.enroll ?? POLICY.enroll)}. Any of your cards or this phone can stop it.`, 'security');
      await refresh({ quiet: true });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [save, alert, refresh],
  );

  // (v5) No phone-alone removal: a found phone must not be able to strip cards. Lost card = phone + another card or
  // the recovery phrase (revokeCard). The phone-alone path is disabled in the program.

  /** New recovery phrase for an existing wallet: phone + a card tap start SetBackup; it waits recovery_delay (24 h for new wallets). */
  const startSetRecovery = useCallback(
    async (recoveryKey: PublicKey, card: V.CardProof, action: PublicKey) => {
      await V.startAction(keysRef.current!, requirePhone(), action, V.KIND.SET_BACKUP, recoveryKey.toBuffer(), card);
      alert('New recovery phrase waiting', `It becomes active in ${waitText(chainRef.current?.config.policy.recovery ?? POLICY.recovery)}. Your phone or a card can stop it.`, 'security');
      await refresh({ quiet: true });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [alert, refresh],
  );
  /** Onboarding: the new phrase's public key, kept in memory only until the wallet is created with it. */
  const setPendingRecovery = useCallback((k: PublicKey | null) => {
    pendingRecovery.current = k;
  }, []);

  const cancelAction = useCallback(
    async (action: string) => {
      await V.cancelAction(keysRef.current!, requirePhone(), new PublicKey(action));
      alert('Change stopped', 'Nothing was changed.', 'security');
      await refresh({ quiet: true });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [alert, refresh],
  );

  /** Cancelling a phone-alone RemoveCard needs a card (the phone is not a canceller: a stolen phone must not block it). */
  const cancelActionWithCard = useCallback(
    async (action: string, card: { keyHash: string; tap: Tap }) => {
      await V.cancelActionWithCard(keysRef.current!, requirePhone(), new PublicKey(action), card);
      alert('Change stopped', 'Your card stays active.', 'security');
      await refresh({ quiet: true });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [alert, refresh],
  );

  const topUpFees = useCallback(async () => {
    await fundFees(requirePhone().publicKey);
    toast.success('Added test SOL for fees');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const airdropToWallet = useCallback(async () => {
    const v = keysRef.current!;
    const sig = await conn.requestAirdrop(v.vaultPda, LAMPORTS_PER_SOL);
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const s = (await conn.getSignatureStatuses([sig])).value[0];
      if (s?.confirmationStatus === 'confirmed' || s?.confirmationStatus === 'finalized') break;
    }
    await refresh({ quiet: true });
  }, [refresh]);

  /** Wipes this phone: local data, phone key and test cards. The wallet stays on chain (devnet). */
  const resetPhone = useCallback(async () => {
    for (const [kh, c] of Object.entries(localRef.current.cards)) if (c.kind === 'test') await deleteTestCard(kh);
    await deletePhoneKey();
    await AsyncStorage.removeItem(STORE_KEY).catch(() => {});
    setPhone(null);
    setLocal(EMPTY);
    setChain(null);
    setHoldings([]);
    setHistory([]);
    setLoaded({ chain: false, balances: false, history: false });
    setStatus('new');
    setUnlocked(false);
  }, []);

  // ---------- contacts ----------
  const addContact = useCallback(
    (name: string, address: string, saved = false) => {
      const existing = localRef.current.contacts.find((c) => c.address === address);
      if (existing) {
        if (saved && !existing.saved) save((l) => ({ contacts: l.contacts.map((c) => (c.id === existing.id ? { ...c, saved: true, name: name || c.name, initials: initialsOf(name || c.name) } : c)) }));
        return existing.id;
      }
      const id = 'c' + Date.now();
      const nm = name || shortA(address);
      save((l) => ({ contacts: [...l.contacts, { id, name: nm, initials: name ? initialsOf(name) : address.slice(0, 2).toUpperCase(), address, saved, hue: hueFor(address) }] }));
      return id;
    },
    [save],
  );
  const saveContact = useCallback((id: string, saved: boolean) => save((l) => ({ contacts: saved ? l.contacts.map((c) => (c.id === id ? { ...c, saved } : c)) : l.contacts.filter((c) => c.id !== id) })), [save]);
  const renameCard = useCallback((id: string, nickname: string) => save((l) => ({ cards: { ...l.cards, [id]: { ...(l.cards[id] ?? { theme: 'graphite', kind: 'nfc', addedAt: Date.now() }), nickname } } })), [save]);

  // ---------- derived (shapes used by the screens) ----------
  const derived = useMemo(() => {
    const toToken = (h: Pick<Holding, 'id' | 'amount' | 'raw' | 'decimals'>): Token => {
        const m = meta[h.id];
        const sym = m?.symbol ?? (h.id === 'SOL' ? 'SOL' : h.id.slice(0, 4).toUpperCase());
        return {
          id: h.id,
          symbol: sym,
          name: m?.name ?? (h.id === 'SOL' ? 'Solana' : 'Unknown token'),
          amount: h.amount,
          raw: h.raw,
          price: m?.price ?? 0,
          hasPrice: m?.price !== undefined,
          priceSource: m?.priceSource,
          icon: m?.icon,
          decimals: h.decimals,
          change24h: m?.change24h ?? 0,
          glyph: TOKEN_LOOK[sym]?.glyph ?? sym[0],
          colors: TOKEN_LOOK[sym]?.colors ?? ['#6B6B73', '#2C2C31'],
        };
      };
    const tokens: Token[] = holdings
      .filter((h) => h.id === 'SOL' || h.raw > 0n)
      .map(toToken)
      .sort((a, b) => b.amount * b.price - a.amount * a.price || (a.id === 'SOL' ? -1 : 1));
    const total = tokens.reduce((a, t) => a + t.amount * t.price, 0);
    const change24h = tokens.reduce((a, t) => (t.change24h ? a + (t.amount * t.price * t.change24h) / (100 + t.change24h) : a), 0);

    const now = Date.now() / 1000;
    const cards: Card[] = [];
    const lc = (kh: string): LocalCard => local.cards[kh] ?? { nickname: 'Bank card', theme: 'graphite', kind: 'nfc', addedAt: Date.now() };
    for (const c of chain?.cards ?? []) {
      if (!c.active) continue;
      const l = lc(c.keyHash);
      const removal = chain!.actions.find((a) => a.kind === V.KIND.REMOVE_CARD && a.status === 0 && hex(a.payload) === c.keyHash && a.expiresAt > now);
      cards.push({ id: c.keyHash, kind: l.kind, bank: l.kind === 'test' ? 'Test card' : 'Bank card', nickname: l.nickname, last4: c.keyHash.slice(0, 4).toUpperCase(), theme: l.theme, status: removal ? 'removing' : 'active', readyAt: removal ? removal.readyAt * 1000 : undefined, action: removal?.address.toBase58(), approvals: 0, addedAt: l.addedAt });
    }
    for (const a of chain?.actions ?? []) {
      if (a.kind !== V.KIND.ADD_CARD || a.status !== 0 || a.expiresAt < now || a.controlGen !== chain!.config.controlGen) continue;
      const kh = hex(a.payload);
      const l = lc(kh);
      cards.push({ id: kh, kind: l.kind, bank: l.kind === 'test' ? 'Test card' : 'Bank card', nickname: l.nickname, last4: kh.slice(0, 4).toUpperCase(), theme: l.theme, status: 'pending', readyAt: a.readyAt * 1000, action: a.address.toBase58(), approvals: 0, addedAt: a.createdAt * 1000 });
    }
    const activeCards = cards.filter((c) => c.status !== 'pending');

    // contacts: saved/recent locally + every counterparty seen on chain
    const contacts = [...local.contacts];
    const txs: Tx[] = history.map((h) => {
      let c = contacts.find((x) => x.address === h.counterparty);
      if (!c && h.counterparty) {
        c = { id: h.counterparty, name: shortA(h.counterparty), initials: h.counterparty.slice(0, 2).toUpperCase(), address: h.counterparty, saved: false, hue: hueFor(h.counterparty) };
        contacts.push(c);
      }
      if (h.swap) c = SWAP_CONTACT;
      const n = local.notes[h.sig];
      const tok = tokens.find((t) => t.id === h.asset);
      const sym = tok?.symbol ?? meta[h.asset]?.symbol ?? (h.asset === 'SOL' ? 'SOL' : h.asset.slice(0, 4).toUpperCase());
      return { id: h.sig + ':' + h.asset, sig: h.sig, kind: h.delta < 0 ? 'send' : 'receive', contactId: c?.id ?? 'unknown', amount: Math.abs(h.delta), symbol: sym, tokenId: h.asset, ts: h.ts, status: h.failed ? 'failed' : 'done', cardId: n?.cardId, note: n?.note, swap: h.swap };
    });
    const priceOf = (id: string) => tokens.find((t) => t.id === id)?.price ?? meta[id]?.price ?? 0;

    /** Tokens the swap screen offers, with this wallet's balance (0 if it holds none). */
    const swapTokens: Token[] = S.SWAP_TOKENS.map((st) => tokens.find((t) => t.id === st.id) ?? toToken({ id: st.id, amount: 0, raw: 0n, decimals: st.decimals }));

    const pol = chain?.config.policy;
    const nowS = Date.now() / 1000;
    // Someone (card + recovery phrase) is moving this wallet to another phone: shown on the OLD phone with a way to stop it.
    const mv = (chain?.actions ?? []).find((a) => a.kind === V.KIND.REPLACE_OWNER && a.status === 0 && a.expiresAt > nowS && a.controlGen === chain!.config.controlGen);
    return {
      movingAway: mv && !local.restore ? { action: mv.address.toBase58(), readyAt: mv.readyAt * 1000 } : null,
      /** This wallet's own waits (its on-chain policy; new wallets: 24 h), for copy. */
      waits: { card: waitText(pol?.enroll ?? POLICY.enroll), recovery: waitText(pol?.recovery ?? POLICY.recovery) },
      tokens,
      swapTokens,
      total,
      change24h,
      cards,
      activeCards: activeCards.filter((c) => c.status === 'active' || c.status === 'removing'),
      contacts,
      txs,
      frozen: !!chain?.config.frozen,
      priceOf,
      contact: (id: string) => contactById(contacts, id),
      card: (id?: string) => cards.find((c) => c.id === id),
      isSaved: (c?: Contact) => !!c?.saved,
      /** Hours a send waits. Wallets made by this app have big-payment protection off (send_delay 0): always 0. */
      delayFor: (_contactId: string, _usd: number) => (chain?.config.policy.sendDelay ?? 0) / 3600,
      feeSol: feeLamports === null ? null : feeLamports / LAMPORTS_PER_SOL,
      lowFees: feeLamports !== null && feeLamports < 0.01 * LAMPORTS_PER_SOL,
      walletAddress: keys?.vaultPda.toBase58() ?? '',
    };
  }, [holdings, meta, chain, local, history, feeLamports, keys]);

  /** Card keys the tap screens check a signature against (and the ATC floor for test cards). */
  const tapPlan = useMemo(() => tapPlanFor(local, chain), [local, chain]);
  const tapCards = useMemo(
    () => (chain?.cards ?? []).filter((c) => c.active).map((c) => ({ keyHash: c.keyHash, modulus: c.modulus, lastAtc: c.lastAtc, kind: local.cards[c.keyHash]?.kind ?? ('nfc' as CardKind), nickname: local.cards[c.keyHash]?.nickname ?? 'Bank card' })),
    [chain, local.cards],
  );

  return {
    status,
    onboarded: status === 'ready',
    /** This phone already has a wallet (onboarding may still be unfinished). */
    hasWallet: !!local.ms,
    unlocked,
    unlock: () => setUnlocked(true),
    lock: () => setUnlocked(false),
    chain,
    keys,
    loaded,
    refreshing,
    netError,
    refresh,
    draft,
    setDraft,
    askEverySend: local.askEverySend,
    setAskEverySend: (askEverySend: boolean) => save({ askEverySend }),
    alertsOn: local.alertsOn,
    setAlertsOn: (alertsOn: boolean) => save({ alertsOn }),
    alerts: local.alerts,
    markAlertsRead: () => save((l) => ({ alerts: l.alerts.map((a) => ({ ...a, read: true })) })),
    /** Recovery phrase state: on chain (active), waiting (SetBackup pending), or none. */
    recovery: (chain?.config.backup ? 'active' : chain?.actions.some((a) => a.kind === V.KIND.SET_BACKUP && a.status === 0 && a.expiresAt > Date.now() / 1000 && a.controlGen === chain.config.controlGen) ? 'pending' : 'none') as 'active' | 'pending' | 'none',
    recoveryKey: chain?.config.backup ?? null,
    tapCards,
    preparePhone,
    phoneAddress,
    connectWallet,
    phoneHolder,
    createWallet,
    finishOnboarding,
    prepareSend,
    approveSend,
    restoreFind,
    restoreChallenge,
    restoreStart,
    restoreCancel,
    restoreCheck,
    enterRestored,
    swapDraft,
    setSwapDraft,
    quoteSwap,
    prepareSwap,
    approveSwap,
    freeze,
    unfreeze,
    actionChallenge,
    actionTap,
    tapPlan,
    revokeCard,
    startAddCard,
    startSetRecovery,
    setPendingRecovery,
    cancelAction,
    cancelActionWithCard,
    topUpFees,
    airdropToWallet,
    resetPhone,
    addContact,
    saveContact,
    renameCard,
    ...derived,
  };
}

/** Pseudo-contact for swap rows in history (a swap has no counterparty). */
const SWAP_CONTACT: Contact = { id: 'swap', name: 'Swap', initials: '⇄', address: '', saved: false, hue: ['#8C6BFF', '#3A2A8C'] };

function contactById(list: Contact[], id: string): Contact {
  if (id === 'swap') return SWAP_CONTACT;
  const c = list.find((x) => x.id === id || x.address === id);
  if (c) return c;
  const addr = isAddress(id) ? id : '';
  return { id, name: addr ? shortA(addr) : 'Unknown', initials: addr ? addr.slice(0, 2).toUpperCase() : '?', address: addr, saved: false, hue: hueFor(id) };
}
const fmtNum = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 4 });

type Wallet = ReturnType<typeof useWalletState>;
const Ctx = createContext<Wallet | null>(null);

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const w = useWalletState();
  return <Ctx.Provider value={w}>{children}</Ctx.Provider>;
}

export function useWallet() {
  const w = useContext(Ctx);
  if (!w) throw new Error('useWallet outside WalletProvider');
  return w;
}
