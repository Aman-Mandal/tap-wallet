import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CardError, signatureMatches, type SigKind } from '@/chain/emv';
import { createTestCard, nfcCancel, nfcReadKey, nfcSign, nfcState, testCardSign, whichCard, type CardKind, type Tap } from '@/chain/card';
import { Buffer } from '@/chain/bytes';
import { TEST_CARDS } from '@/chain/config';
import type { TapPhase } from '@/components/TapScene';
import { haptic } from './haptics';
import { reportFailure, track } from './telemetry';

export type TapCard = { keyHash: string; modulus: Buffer; lastAtc: number; kind: CardKind; nickname: string };
/** How a newly read card signs + the country / currency to present to it (phone-only). */
export type ReadInfo = { sig: SigKind; country: string; currency: string };
export type Method = 'nfc' | 'test' | 'none' | 'checking';

/**
 * A card tap that signs `challenge` (card-vault approval or action). Real cards: NFC on Android (dev build). Test cards:
 * the user taps the scene. The tapped card is identified by checking the signature against each allowed card key, and
 * checked locally before anything is sent, so a wrong card fails fast with a clear message.
 */
export function useSignTap({
  challenge,
  cards,
  onTap,
  locked = false,
  country,
}: {
  challenge: Buffer | null;
  cards: TapCard[];
  onTap: (r: { keyHash: string; tap: Tap }) => Promise<void> | void;
  /** The challenge is a locked code (card-vault CommitTap): the tap carries amount + currency (term8) for the program. */
  locked?: boolean;
  /** Terminal country to present to the card (its own, from enrollment). */
  country?: string;
}) {
  const [phase, setPhase] = useState<TapPhase>('waiting');
  const [error, setError] = useState<string | null>(null);
  const [method, setMethod] = useState<Method>('checking');
  const alive = useRef(true);
  const running = useRef(false);
  const onTapRef = useRef(onTap);
  useLayoutEffect(() => {
    onTapRef.current = onTap;
  });
  const hasNfcCard = cards.some((c) => c.kind === 'nfc');
  const testCard = cards.find((c) => c.kind === 'test');

  useEffect(() => {
    alive.current = true;
    nfcState().then((s) => {
      if (!alive.current) return;
      if (s === 'ready' && hasNfcCard) setMethod('nfc');
      else if (testCard) setMethod('test');
      else if (hasNfcCard && s === 'off') {
        setMethod('nfc');
        setError('Turn on NFC in your phone settings.');
        setPhase('error');
      } else setMethod('none');
    });
    return () => {
      alive.current = false;
      nfcCancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasNfcCard, !!testCard]);

  const finish = useCallback(
    async (r: { keyHash: string; tap: Tap }) => {
      setPhase('read');
      haptic.success();
      // Locked tap: the bytes after the code that the card hashed (Visa: amount 0 · currency; Mastercard: none).
      const tap = locked && challenge ? { ...r.tap, term8: r.tap.term8 ?? Buffer.from(challenge.subarray(4, 12)) } : r.tap;
      await onTapRef.current({ keyHash: r.keyHash, tap });
    },
    [locked, challenge],
  );

  const fail = useCallback((e: unknown) => {
    if (!alive.current) return;
    if (e instanceof CardError && e.kind === 'cancelled') return;
    reportFailure(e, e instanceof CardError ? e.message : 'Card moved too soon', 'card_sign');
    setError(e instanceof CardError ? e.message : 'Card moved too soon');
    setPhase('error');
    haptic.error();
  }, []);

  /** NFC: start listening as soon as the challenge exists. */
  const listen = useCallback(async () => {
    if (!challenge || running.current) return;
    running.current = true;
    setError(null);
    setPhase('waiting');
    track('card_tap_waiting', { op: 'sign' }); // a waiting event with no ok/failure after it = a stuck tap
    try {
      const tap = await nfcSign(
        challenge,
        () => {
          if (!alive.current) return;
          setPhase('reading');
          haptic.cardDetected();
        },
        country,
      );
      const c = whichCard(cards, challenge, tap);
      if (!c) throw new CardError('unknown-card', 'This card isn’t on your wallet. Try another card.');
      track('card_sign_ok', { method: 'nfc' });
      if (alive.current) await finish({ keyHash: c.keyHash, tap });
    } catch (e) {
      fail(e);
    } finally {
      running.current = false;
    }
  }, [challenge, cards, finish, fail, country]);

  useEffect(() => {
    if (method === 'nfc' && challenge && phase === 'waiting') setTimeout(listen, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [method, challenge]);

  /** Test card: the user taps the scene. */
  const tapTest = useCallback(async () => {
    if (!challenge || !testCard || running.current || phase === 'read') return;
    running.current = true;
    setError(null);
    setPhase('reading');
    haptic.cardDetected();
    try {
      await new Promise((r) => setTimeout(r, 650));
      const tap = await testCardSign(testCard.keyHash, challenge, testCard.lastAtc + 1);
      if (!signatureMatches(tap.signature, testCard.modulus, challenge, tap.cardData)) throw new CardError('unknown-card', 'This test card doesn’t match your wallet.');
      await finish({ keyHash: testCard.keyHash, tap });
    } catch (e) {
      fail(e);
    } finally {
      running.current = false;
    }
  }, [challenge, testCard, phase, finish, fail]);

  const retry = useCallback(() => {
    setError(null);
    setPhase('waiting');
    if (method === 'nfc') setTimeout(listen, 50);
  }, [method, listen]);

  return { phase, error, method, tapTest, retry, setPhase, setError };
}

/** Reads a new card's public key: a real card over NFC, or creates a new test card. */
export function useReadCard({ onKey }: { onKey: (r: { modulus: Buffer; kind: CardKind; info?: ReadInfo }) => Promise<void> | void }) {
  const [phase, setPhase] = useState<TapPhase>('waiting');
  const [error, setError] = useState<string | null>(null);
  const [nfc, setNfc] = useState<'checking' | 'ready' | 'off' | 'unavailable'>('checking');
  const alive = useRef(true);
  const running = useRef(false);
  const onKeyRef = useRef(onKey);
  useLayoutEffect(() => {
    onKeyRef.current = onKey;
  });

  useEffect(() => {
    alive.current = true;
    nfcState().then((s) => alive.current && setNfc(s));
    return () => {
      alive.current = false;
      nfcCancel();
    };
  }, []);

  const fail = (e: unknown) => {
    if (!alive.current || (e instanceof CardError && e.kind === 'cancelled')) return;
    reportFailure(e, e instanceof CardError ? e.message : 'Card moved too soon', 'card_read');
    setError(e instanceof CardError ? e.message : 'Card moved too soon');
    setPhase('error');
    haptic.error();
  };

  const readNfc = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setError(null);
    setPhase('waiting');
    try {
      const info = await nfcReadKey(() => {
        if (!alive.current) return;
        setPhase('reading');
        haptic.cardDetected();
      });
      setPhase('read');
      haptic.success();
      track('card_read_ok', { method: 'nfc', sig: info.sig });
      await onKeyRef.current({ modulus: info.modulus, kind: 'nfc', info: { sig: info.sig, country: info.country, currency: info.currency } });
    } catch (e) {
      fail(e);
    } finally {
      running.current = false;
    }
  }, []);

  useEffect(() => {
    if (nfc !== 'ready') return;
    const t = setTimeout(readNfc, 0);
    return () => clearTimeout(t);
  }, [nfc, readNfc]);

  const useTestCard = useCallback(async () => {
    if (running.current || !TEST_CARDS) return; // test cards can only be created in dev builds
    running.current = true;
    nfcCancel();
    setError(null);
    setPhase('reading');
    haptic.cardDetected();
    try {
      const { modulus } = await createTestCard();
      setPhase('read');
      haptic.success();
      await onKeyRef.current({ modulus, kind: 'test' });
    } catch (e) {
      fail(e);
    } finally {
      running.current = false;
    }
  }, []);

  return { phase, error, nfc, useTestCard, retry: readNfc, setPhase, setError };
}
