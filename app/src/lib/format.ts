export const usd = (n: number, decimals = 2) =>
  '$' + n.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

/** Token amounts: enough decimals to never show a small amount as 0 (0.005 SOL stays 0.005). */
export const num = (n: number) => {
  const a = Math.abs(n);
  const max = a === 0 ? 2 : a >= 1000 ? 2 : a >= 1 ? 4 : Math.min(9, Math.max(2, 1 - Math.floor(Math.log10(a)) + 2));
  return n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: max });
};

export const token = (n: number, sym: string, decimals?: number) =>
  (decimals === undefined ? num(n) : n.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })) + ' ' + sym;

export const signed = (n: number, sym: string) => (n >= 0 ? '+' : '−') + token(Math.abs(n), sym);

/** Split "$12,480.50" into whole and decimal parts so decimals can be dimmed. */
export const splitAmount = (s: string) => {
  const i = s.lastIndexOf('.');
  return i < 0 ? { whole: s, dec: '' } : { whole: s.slice(0, i), dec: s.slice(i) };
};

export const countdown = (ms: number) => {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const p = (x: number) => String(x).padStart(2, '0');
  return { h, m, s, text: `${p(h)}:${p(m)}:${p(s)}`, short: h > 0 ? `${h}h ${p(m)}m` : `${m}m ${p(s)}s` };
};

export const shortAddr = (a: string) => a.slice(0, 4) + '…' + a.slice(-4);

export const timeAgo = (ts: number) => {
  const d = (Date.now() - ts) / 1000;
  if (d < 60) return 'just now';
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  if (d < 172800) return 'Yesterday';
  return `${Math.floor(d / 86400)}d ago`;
};

/** Base units → whole tokens (display only; amounts sent on chain stay bigint). */
export const fromRaw = (raw: bigint, decimals: number) => Number(raw) / 10 ** decimals;
