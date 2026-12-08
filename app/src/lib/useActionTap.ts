import { useEffect, useState } from 'react';
import { hex, type Buffer } from '@/chain/bytes';
import { humanError } from '@/chain/rpc';
import { useWallet } from './store';

type Result = { id: string; challenge: Buffer | null; locked: boolean; error: string | null };

/**
 * The challenge a card tap for an action (unfreeze, revoke, AddCard, …) must sign. Plain path: computed at once. Locked
 * path ("lock, then randomness", for wallets with a card that signs only amount 0): locks the action on-chain first
 * (one small transaction) and waits for the next block, then returns the 4-byte code + amount 0 + the card's currency.
 * Pass `null` until the purpose is known (nothing is locked before that). `relock()` = lock again (single-use codes).
 */
export function useActionTap(purpose: Buffer | null) {
  const w = useWallet();
  const [n, setN] = useState(0);
  const id = purpose ? `${hex(purpose)}:${n}` : null;
  const [res, setRes] = useState<Result | null>(null);
  useEffect(() => {
    if (!purpose || !id) return;
    let alive = true;
    w.actionTap(purpose)
      .then((r) => alive && setRes({ id, challenge: r.challenge, locked: r.locked, error: null }))
      .catch((e) => alive && setRes({ id, challenge: null, locked: false, error: humanError(e) }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const cur = id && res?.id === id ? res : null;
  return {
    challenge: cur?.challenge ?? null,
    locked: cur?.locked ?? false,
    error: cur?.error ?? null,
    preparing: !!id && !cur,
    relock: () => setN((x) => x + 1),
  };
}
