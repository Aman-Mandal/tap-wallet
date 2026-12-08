import { wordlist } from '@scure/bip39/wordlists/english';

/** Privacy scrubber for the failure log (see telemetry.ts). Pure, so it can be tested in Node. */
const WORDS = new Set(wordlist);
const ALLOWED_LONG = new Set(['wallet', 'phone_key', 'signature']); // public devnet addresses / tx ids we add on purpose

/** Removes anything that could be key / card material or a recovery phrase from a string. */
export function scrubText(s: string): string {
  let out = s
    .replace(/\b(?:0x)?[0-9a-fA-F]{32,}\b/g, '[hex]')
    .replace(/[A-Za-z0-9+/]{60,}={0,2}/g, '[b64]')
    .replace(/\b\d{12,19}\b/g, '[digits]'); // anything shaped like a card number
  // Runs of 4+ BIP-39 words in a row → drop (a phrase must never reach analytics, even by a bug).
  const toks = out.split(/(\s+)/);
  let run: number[] = [];
  const flush = () => {
    if (run.length >= 4) for (const i of run) toks[i] = '';
    run = [];
  };
  toks.forEach((t, i) => {
    if (/^\s+$/.test(t)) return;
    if (WORDS.has(t.toLowerCase())) run.push(i);
    else flush();
  });
  flush();
  out = toks.join('').replace(/\s{2,}/g, ' ');
  return out.length > 1500 ? out.slice(0, 1500) + '…' : out;
}

export function scrubValue(k: string, v: unknown, depth = 0): unknown {
  if (ALLOWED_LONG.has(k)) return v;
  if (typeof v === 'string') return scrubText(v);
  if (depth > 4 || v == null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => scrubValue('', x, depth + 1));
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([kk, vv]) => [kk, scrubValue(kk, vv, depth + 1)]));
}
