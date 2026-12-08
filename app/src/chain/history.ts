import { PublicKey, type ParsedTransactionWithMeta } from '@solana/web3.js';
import { conn, retry } from './rpc';
import { SWAP_PROGRAMS } from './swap';

/** One balance change of the wallet (vault) address, read from chain. */
export type ChainTx = {
  sig: string;
  ts: number;
  /** 'SOL' or the devnet mint */
  asset: string;
  /** signed, in whole units (negative = sent) */
  delta: number;
  counterparty: string | null;
  failed: boolean;
  /** the wallet swapped one token for another in this transaction (no counterparty) */
  swap: boolean;
};

/** Recent incoming/outgoing transfers of `owner`, newest first. Works on any RPC (no indexer API needed). */
export async function loadHistory(owner: PublicKey, limit = 25): Promise<ChainTx[]> {
  const sigs = await retry(() => conn.getSignaturesForAddress(owner, { limit }, 'confirmed'));
  if (!sigs.length) return [];
  const txs: (ParsedTransactionWithMeta | null)[] = [];
  // Small batches: the public devnet RPC rate-limits large batch requests.
  for (let i = 0; i < sigs.length; i += 5) {
    const part = await retry(() => conn.getParsedTransactions(sigs.slice(i, i + 5).map((s) => s.signature), { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
    txs.push(...part);
  }
  const me = owner.toBase58();
  const out: ChainTx[] = [];
  txs.forEach((t, k) => {
    if (!t?.meta) return;
    const ts = (t.blockTime ?? sigs[k].blockTime ?? Date.now() / 1000) * 1000;
    const failed = !!t.meta.err;
    const keys = t.transaction.message.accountKeys.map((a) => a.pubkey.toBase58());
    const swap = keys.some((x) => SWAP_PROGRAMS.includes(x));
    const i = keys.indexOf(me);
    if (i >= 0 && !failed) {
      const d = (t.meta.postBalances[i] - t.meta.preBalances[i]) / 1e9;
      if (Math.abs(d) > 0) {
        // Counterparty: the account whose SOL moved the opposite way by the same amount.
        let cp: string | null = null;
        keys.forEach((kk, j) => {
          if (j !== i && !cp && Math.abs((t.meta!.postBalances[j] - t.meta!.preBalances[j]) / 1e9 + d) < 1e-9) cp = kk;
        });
        out.push({ sig: sigs[k].signature, ts, asset: 'SOL', delta: d, counterparty: swap ? null : cp, failed, swap });
      }
    }
    const pre = t.meta.preTokenBalances ?? [];
    const post = t.meta.postTokenBalances ?? [];
    const amt = (b?: { uiTokenAmount: { amount: string; decimals: number } }) => (b ? Number(b.uiTokenAmount.amount) / 10 ** b.uiTokenAmount.decimals : 0);
    const mine = new Set([...pre, ...post].filter((b) => b.owner === me).map((b) => b.mint));
    for (const mint of mine) {
      const at = (list: typeof pre, owner?: string) => list.filter((b) => b.mint === mint && (owner ? b.owner === owner : true));
      const d = at(post, me).reduce((a, b) => a + amt(b), 0) - at(pre, me).reduce((a, b) => a + amt(b), 0);
      if (!d || failed) continue;
      const others = new Set([...at(pre), ...at(post)].map((b) => b.owner).filter((o): o is string => !!o && o !== me));
      let cp: string | null = null;
      for (const o of others) {
        const od = at(post, o).reduce((a, b) => a + amt(b), 0) - at(pre, o).reduce((a, b) => a + amt(b), 0);
        if (Math.abs(od + d) < 1e-9) cp = o;
      }
      out.push({ sig: sigs[k].signature, ts, asset: mint, delta: d, counterparty: swap ? null : cp, failed, swap });
    }
  });
  return out;
}
