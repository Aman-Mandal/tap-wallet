import type { CardTheme } from './theme';

// UI data shapes. Since the integration these are built from chain reads (src/lib/store.tsx), not hard-coded.
// The file name is kept so older imports keep working.

export type Token = {
  /** 'SOL' or the devnet mint */
  id: string;
  symbol: string;
  name: string;
  amount: number;
  /** exact balance in base units */
  raw: bigint;
  /** USD price, 0 when unknown (unknown devnet token) */
  price: number;
  hasPrice: boolean;
  /** where the price came from (CoinGecko, or Jupiter as fallback) */
  priceSource?: string;
  icon?: string;
  decimals: number;
  change24h: number;
  glyph: string;
  colors: [string, string];
};
export type Card = {
  /** sha256(card public key), hex */
  id: string;
  kind: 'nfc' | 'test';
  bank: string;
  nickname: string;
  /** Not the card number (we never read it): first 4 hex digits of the key fingerprint. */
  last4: string;
  theme: CardTheme;
  status: 'active' | 'pending' | 'removing';
  readyAt?: number;
  /** pending AddCard / RemoveCard action account */
  action?: string;
  approvals: number;
  addedAt: number;
};
export type Contact = { id: string; name: string; initials: string; address: string; saved: boolean; savedReadyAt?: number; hue: [string, string] };
export type TxStatus = 'done' | 'scheduled' | 'cancelled' | 'failed';
export type Tx = {
  /** transaction signature (+ asset when one tx moved several) */
  id: string;
  sig: string;
  kind: 'send' | 'receive';
  contactId: string;
  amount: number;
  symbol: string;
  tokenId: string;
  ts: number;
  status: TxStatus;
  readyAt?: number;
  cardId?: string;
  note?: string;
  /** one side of a swap (kind = which way this token moved) */
  swap?: boolean;
};
export type Alert = { id: string; title: string; body: string; ts: number; kind: 'security' | 'money' | 'info'; read: boolean };
