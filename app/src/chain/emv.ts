import { Buffer, concat, fromHex, hex, randomBytes, sha1 } from './bytes';
import { rsaOpen } from './rsa';

// EMV contactless (port of the Java probe: CardSession / EmvCrypto / Tlv / CaKeys). Runs on the phone only.
// Privacy (docs/security.md, privacy): certificates contain the card number once opened. They stay in memory inside readKey(),
// are never logged, stored or returned. Only the card's public key leaves this module.

export type Tlv = { tag: string; value: Buffer; children: Tlv[] };

export function parseTlv(d: Uint8Array, off = 0, end = d.length): Tlv[] {
  const out: Tlv[] = [];
  let i = off;
  while (i < end) {
    const first = d[i];
    if (first === 0x00 || first === 0xff) {
      i++;
      continue;
    }
    const tagStart = i++;
    if ((first & 0x1f) === 0x1f) {
      while (i < end) {
        const b = d[i++];
        if ((b & 0x80) === 0) break;
      }
    }
    if (i >= end) break;
    const tag = Buffer.from(d.subarray(tagStart, i)).toString('hex').toUpperCase();
    let len = d[i++];
    if (len & 0x80) {
      const n = len & 0x7f;
      if (n === 0 || n > 3 || i + n > end) break;
      len = 0;
      for (let k = 0; k < n; k++) len = (len << 8) | d[i++];
    }
    if (i + len > end) break;
    const value = Buffer.from(d.subarray(i, i + len));
    out.push({ tag, value, children: first & 0x20 ? parseTlv(value) : [] });
    i += len;
  }
  return out;
}

export function findTlv(list: Tlv[], tag: string): Tlv | undefined {
  for (const t of list) {
    if (t.tag === tag) return t;
    const inner = findTlv(t.children, tag);
    if (inner) return inner;
  }
  return undefined;
}

// ---------------- challenge (card-vault `challenge_fields`) ----------------

const bcd = (v: bigint, n: number) => {
  const o = Buffer.alloc(n);
  for (let i = n - 1; i >= 0; i--) {
    const lo = Number(v % 10n);
    v /= 10n;
    const hi = Number(v % 10n);
    v /= 10n;
    o[i] = (hi << 4) | lo;
  }
  return o;
};

/** 32-byte challenge hash → the 12 bytes the card signs: UN(4) · amount(6, BCD) · currency(2, BCD). */
export function challengeFields(h: Uint8Array) {
  const b = Buffer.from(h);
  const amt = b.readBigUInt64BE(4) & ((1n << 39n) - 1n);
  return concat(b.subarray(0, 4), bcd(amt, 6), bcd(BigInt(b.readUInt16BE(12) & 0x1fff), 2));
}

/**
 * Checks a dynamic signature (Visa fDDA, format 0x95, or EMV SDAD 0x05) against a card key exactly like
 * emv-verify does on-chain. Used to tell which enrolled card was tapped and to fail fast before sending.
 */
export function signatureMatches(sig: Uint8Array, modulus: Uint8Array, challenge12: Uint8Array, cardData: Uint8Array) {
  try {
    const r = rsaOpen(sig, modulus, 3);
    const n = r.length;
    if (r[0] !== 0x6a || r[n - 1] !== 0xbc || (r[1] !== 0x95 && r[1] !== 0x05)) return false;
    const want = r.subarray(n - 21, n - 1);
    return Buffer.from(sha1(r.subarray(1, n - 21), challenge12, cardData)).equals(Buffer.from(want));
  } catch {
    return false;
  }
}

/** What the card hashed before its card data: the 12 challenge bytes, or (locked tap) the 4-byte code + `term8`. */
export const signedTerminal = (challenge12: Uint8Array, tap: { term8?: Uint8Array }) => (tap.term8 ? concat(challenge12.subarray(0, 4), tap.term8) : Buffer.from(challenge12));

// ---------------- APDUs ----------------

const TTQ_ODA = fromHex('27000000');
/** Default terminal country / currency (India) until the card's own are known (tags 5F28 / 9F42). */
export const DEFAULT_COUNTRY = '0356';

const cmdSelect = (name: Uint8Array) => concat([0x00, 0xa4, 0x04, 0x00, name.length], name, [0x00]);
const cmdGpo = (pdolData: Uint8Array) => {
  const body = concat([0x83, pdolData.length], pdolData);
  return concat([0x80, 0xa8, 0x00, 0x00, body.length], body, [0x00]);
};
const readRecord = (sfi: number, rec: number) => Buffer.from([0x00, 0xb2, rec, (sfi << 3) | 4, 0x00]);

const fit = (v: Uint8Array, len: number) => {
  const out = Buffer.alloc(len);
  if (v.length >= len) Buffer.from(v.subarray(v.length - len)).copy(out);
  else Buffer.from(v).copy(out, len - v.length);
  return out;
};
const dateBcd = () => {
  const d = new Date();
  const p = (x: number) => String(x).padStart(2, '0');
  return fromHex(p(d.getFullYear() % 100) + p(d.getMonth() + 1) + p(d.getDate()));
};

function buildPdolData(pdol: Uint8Array, amount: Uint8Array, currency: Uint8Array, un: Uint8Array, country: Uint8Array) {
  const parts: Buffer[] = [];
  let i = 0;
  while (i < pdol.length) {
    const start = i;
    const first = pdol[i++];
    if ((first & 0x1f) === 0x1f) {
      while (i < pdol.length) {
        const b = pdol[i++];
        if ((b & 0x80) === 0) break;
      }
    }
    if (i >= pdol.length) break;
    const tag = Buffer.from(pdol.subarray(start, i)).toString('hex').toUpperCase();
    const len = pdol[i++];
    const v =
      tag === '9F66' ? TTQ_ODA : tag === '9F02' ? amount : tag === '5F2A' ? currency : tag === '9F37' ? un : tag === '9F1A' ? country : tag === '9A' ? dateBcd() : tag === '9F35' ? Buffer.from([0x22]) : tag === '9F33' ? Buffer.from([0xe0, 0x08, 0x08]) : Buffer.alloc(0);
    parts.push(fit(v, len));
  }
  return Buffer.concat(parts);
}

// ---------------- network CA keys (roots of the certificate chain) ----------------

const CA: Record<string, { mod: string; sha: string }> = {
  'A000000003/09': {
    mod: '9D912248DE0A4E39C1A7DDE3F6D2588992C1A4095AFBD1824D1BA74847F2BC4926D2EFD904B4B54954CD189A54C5D1179654F8F9B0D2AB5F0357EB642FEDA95D3912C6576945FAB897E7062CAA44A4AA06B8FE6E3DBA18AF6AE3738E30429EE9BE03427C9D64F695FA8CAB4BFE376853EA34AD1D76BFCAD15908C077FFE6DC5521ECEF5D278A96E26F57359FFAEDA19434B937F1AD999DC5C41EB11935B44C18100E857F431A4A5A6BB65114F174C2D7B59FDF237D6BB1DD0916E644D709DED56481477C75D95CDD68254615F7740EC07F330AC5D67BCD75BF23D28A140826C026DBDE971A37CD3EF9B8DF644AC385010501EFC6509D7A41',
    sha: '1FF80A40173F52D7D27E0F26A146A1C8CCB29046',
  },
  'A000000004/06': {
    mod: 'CB26FC830B43785B2BCE37C81ED334622F9622F4C89AAE641046B2353433883F307FB7C974162DA72F7A4EC75D9D657336865B8D3023D3D645667625C9A07A6B7A137CF0C64198AE38FC238006FB2603F41F4F3BB9DA1347270F2F5D8C606E420958C5F7D50A71DE30142F70DE468889B5E3A08695B938A50FC980393A9CBCE44AD2D64F630BB33AD3F5F5FD495D31F37818C1D94071342E07F1BEC2194F6035BA5DED3936500EB82DFDA6E8AFB655B1EF3D0D7EBF86B66DD9F29F6B1D324FE8B26CE38AB2013DD13F611E7A594D675C4432350EA244CC34F3873CBA06592987A1D7E852ADC22EF5A2EE28132031E48F74037E3B34AB747F',
    sha: 'F910A1504D5FFB793D94F3B500765E1ABCAD72D9',
  },
};

/** Test scripts only (scripts/emv-mock.ts): a mock network CA. Refused in production bundles. */
export function addTestCaKey(rid: string, idx: string, modHex: string) {
  if (process.env.NODE_ENV === 'production') throw new Error('test CA keys are not allowed');
  const mod = fromHex(modHex);
  CA[`${rid.toUpperCase()}/${idx.toUpperCase()}`] = { mod: modHex, sha: hex(sha1(fromHex(rid + idx), mod, Buffer.from([3]))).toUpperCase() };
}

function caKey(rid: string, idx: string) {
  const k = CA[`${rid.toUpperCase()}/${idx.toUpperCase()}`];
  if (!k) return null;
  const mod = fromHex(k.mod);
  // Only accept a CA key whose published checksum matches (same check as CaKeys.java).
  if (!sha1(fromHex(rid + idx), mod, Buffer.from([3])).equals(fromHex(k.sha))) return null;
  return mod;
}

/** Network CA → issuer certificate (hash checked) → card certificate. Returns the card modulus and exponent. */
function verifyChain(t: Map<string, Buffer>, ca: Buffer) {
  const req = (tag: string) => {
    const v = t.get(tag);
    if (!v) throw new CardError('unsupported', 'This card did not share its security certificate.');
    return v;
  };
  const toInt = (b: Uint8Array) => b.reduce((v, x) => (v << 8) | x, 0);
  const nca = ca.length;
  const r = rsaOpen(req('90'), ca, 3);
  if (r[0] !== 0x6a || r[1] !== 0x02 || r[nca - 1] !== 0xbc) throw new CardError('unsupported', 'This card’s certificate is not from a supported network.');
  const issLen = r[13];
  const field = r.subarray(15, nca - 21);
  const rem = t.get('92') ?? Buffer.alloc(0);
  const iexp = req('9F32');
  if (!sha1(r.subarray(1, nca - 21), rem, iexp).equals(Buffer.from(r.subarray(nca - 21, nca - 1)))) throw new CardError('unsupported', 'This card’s certificate did not check out.');
  const issMod = issLen <= field.length ? field.subarray(0, issLen) : concat(field, rem);
  const ni = issMod.length;
  const r2 = rsaOpen(req('9F46'), issMod, toInt(iexp));
  if (r2[0] !== 0x6a || r2[1] !== 0x04 || r2[ni - 1] !== 0xbc) throw new CardError('unsupported', 'This card’s certificate did not check out.');
  const iccLen = r2[19];
  const f2 = r2.subarray(21, ni - 21);
  const modulus = Buffer.from(iccLen <= f2.length ? f2.subarray(0, iccLen) : concat(f2, t.get('9F48') ?? Buffer.alloc(0)));
  return { modulus, exponent: toInt(req('9F47')) };
}

// ---------------- card session over any APDU transport ----------------

export class CardError extends Error {
  constructor(
    public kind: 'moved' | 'unsupported' | 'refused' | 'cancelled' | 'nfc-off' | 'no-nfc' | 'unknown-card' | 'other',
    message: string,
  ) {
    super(message);
  }
  /** Where a card read failed, for the failure log: step, last status word, network RID, native error. No card data. */
  diag?: CardDiag;
}

export type CardDiag = {
  op?: 'read' | 'sign';
  step: string;
  sw?: string;
  rid?: string;
  /** Full AID = network + product (e.g. A0000000031010 Visa credit/debit), not card-specific. */
  aid?: string;
  apdus: number;
  ms?: number;
  native?: string;
  caIndex?: string;
  /** Capability flags only (AIP 82, card transaction qualifiers 9F6C) and tag NAMES — never tag values. */
  aip?: string;
  ctq?: string;
  gpoTags?: string;
  pdolTags?: string;
  /** Which certificate tags the chip holds (8F 90 9F46 …), names only: a card with 9F46 has its own RSA key. */
  certTags?: string;
  /** Enrollment: how the card signs ('fdda' | 'zero'). */
  kind?: string;
  /** 'record' when the signature came from a record after an offline approval. */
  sigIn?: string;
};

/** Tag names in a TLV tree (for diagnostics; values are never included). */
function tagNames(list: Tlv[], out: string[] = []): string[] {
  for (const t of list) {
    out.push(t.tag.toUpperCase());
    tagNames(t.children, out);
  }
  return out;
}

/** Tag names requested by a DOL (tag + length pairs). */
function dolTags(dol: Uint8Array): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < dol.length) {
    const start = i;
    if ((dol[i++] & 0x1f) === 0x1f) while (i < dol.length && dol[i++] & 0x80);
    out.push(hex(dol.subarray(start, i)).toUpperCase());
    i++; // length byte
  }
  return out;
}

export type Transceive = (apdu: Uint8Array) => Promise<Uint8Array>;
const CERT_TAGS = ['8F', '90', '92', '9F32', '9F46', '9F47', '9F48'];
/** Issuer country (5F28) and application currency (9F42): only used to talk to the card like a domestic terminal. */
const LOCALE_TAGS = ['5F28', '9F42'];
const SIG_TAGS = ['9F4B', '9F69'];
/** Dynamic Data Object List: what INTERNAL AUTHENTICATE signs. We support the EMV default (UN only, 4 bytes). */
const DDOL_TAG = '9F49';
const DDOL_UN_ONLY = '9f3704';
const cmdInternalAuth = (data: Uint8Array) => concat([0x00, 0x88, 0x00, 0x00, data.length], data, [0x00]);

/**
 * How a card signs (decided at enrollment, stored on the phone):
 * - `fdda`: signs any digits in amount + currency → the 84-bit challenge, one transaction per send (most Visa cards).
 * - `zero`: signs only a domestic amount-0 request (e.g. the HDFC Visa debit seen 2026-11-26) → only the 4-byte number
 *   is free → "lock, then randomness" (card-vault CommitTap) and the request is UN = code, amount 0, own currency.
 * - `ia`: signs nothing in GPO; signs a 4-byte number with INTERNAL AUTHENTICATE (Mastercard: dynamic data
 *   08 || random, no ATC) → locked path, the card signs the code alone (card-vault v5.2: nothing after the code).
 */
export type SigKind = 'fdda' | 'zero' | 'ia';
export type CardInfo = { modulus: Buffer; sig: SigKind; country: string; currency: string };
const numericCode = (v?: Buffer) => (v && v.length === 2 && /^[0-9]{4}$/.test(hex(v)) && hex(v) !== '0000' ? hex(v) : undefined);

export class CardSession {
  private aid: Buffer = Buffer.alloc(0);
  private pdol: Buffer = Buffer.alloc(0);
  private afl: Buffer | null = null;
  /** Diagnostics only (see CardDiag): never holds card data. */
  diag: CardDiag = { step: 'connect', apdus: 0 };
  constructor(private tx: Transceive) {}

  private async send(apdu: Uint8Array) {
    this.diag.apdus++;
    const parse = (raw: Uint8Array) => {
      if (!raw || raw.length < 2) throw new CardError('moved', 'Card moved too soon');
      return { data: Buffer.from(raw.subarray(0, raw.length - 2)), sw: (raw[raw.length - 2] << 8) | raw[raw.length - 1] };
    };
    let r = parse(await this.tx(apdu));
    if (r.sw >> 8 === 0x6c) {
      const a = Buffer.from(apdu);
      a[a.length - 1] = r.sw & 0xff;
      r = parse(await this.tx(a));
    }
    let buf = r.data;
    for (let g = 0; r.sw >> 8 === 0x61 && g < 8; g++) {
      r = parse(await this.tx(Buffer.from([0x00, 0xc0, 0x00, 0x00, r.sw & 0xff])));
      buf = Buffer.concat([buf, r.data]);
    }
    this.diag.sw = r.sw.toString(16).padStart(4, '0');
    return { data: buf, sw: r.sw };
  }

  private async selectApp() {
    this.diag.step = 'ppse';
    const ppse = await this.send(cmdSelect(Buffer.from('2PAY.SYS.DDF01')));
    if (ppse.sw !== 0x9000) throw new CardError('unsupported', 'This isn’t a contactless bank card.');
    const a = findTlv(parseTlv(ppse.data), '4F');
    if (!a) throw new CardError('unsupported', 'This card has no payment app we can use.');
    this.aid = a.value;
    this.diag.rid = hex(this.aid.subarray(0, 5)).toUpperCase(); // network id (Visa A000000003…), not card data
    this.diag.aid = hex(this.aid).toUpperCase();
    this.diag.step = 'select';
    const sel = await this.send(cmdSelect(this.aid));
    if (sel.sw !== 0x9000) throw new CardError('unsupported', 'This card refused to start.');
    this.pdol = findTlv(parseTlv(sel.data), '9F38')?.value ?? Buffer.alloc(0);
    this.diag.pdolTags = dolTags(this.pdol).join(' ');
  }

  private async gpo(un: Uint8Array, amount: Uint8Array, currency: Uint8Array, country: Uint8Array) {
    this.diag.step = 'gpo';
    const r = await this.send(cmdGpo(buildPdolData(this.pdol, amount, currency, un, country)));
    if (r.sw === 0x6a80) throw new CardError('refused', 'This card refused the request.');
    if (r.sw !== 0x9000) throw new CardError('refused', 'This card refused to sign.');
    const g = parseTlv(r.data);
    const t94 = findTlv(g, '94');
    const t80 = findTlv(g, '80');
    // Why a card did or didn't sign: which fields it returned (names only) and its capability flags.
    this.diag.gpoTags = tagNames(g).join(' ');
    const aip = findTlv(g, '82')?.value ?? (t80 && t80.value.length >= 2 ? t80.value.subarray(0, 2) : undefined);
    if (aip) this.diag.aip = hex(aip).toUpperCase();
    const ctq = findTlv(g, '9F6C')?.value;
    if (ctq) this.diag.ctq = hex(ctq).toUpperCase();
    this.afl = t94 ? t94.value : t80 && t80.value.length > 2 ? t80.value.subarray(2) : null;
    return g;
  }

  /** CID (9F27) says the card approved offline: it must then have produced its signature (reply or a record). */
  private static offline(g: Tlv[]) {
    const cid = findTlv(g, '9F27')?.value;
    return !!cid && (cid[0] & 0xc0) === 0x40;
  }

  /**
   * The signature (9F4B) + card data (9F69) of the GPO just made: in the reply, or — Visa allows this after an offline
   * approval — in a record (read right after this GPO). `records` = the records already read after this GPO, if any.
   */
  private async signedOutput(g: Tlv[], records?: Map<string, Buffer>) {
    let sdad = findTlv(g, '9F4B')?.value;
    let cardData = findTlv(g, '9F69')?.value;
    if ((!sdad && CardSession.offline(g)) || (sdad && !cardData)) {
      const r = records ?? (await this.readRecords(SIG_TAGS).catch(() => new Map<string, Buffer>()));
      if (!sdad && r.get('9F4B')) {
        sdad = r.get('9F4B');
        this.diag.sigIn = 'record';
      }
      if (!cardData) cardData = r.get('9F69');
    }
    return { sdad, cardData };
  }

  private async readRecords(keep: string[]) {
    const out = new Map<string, Buffer>();
    this.diag.step = 'records';
    if (!this.afl) throw new CardError('unsupported', 'This card did not list its records.');
    for (let j = 0; j + 3 < this.afl.length; j += 4) {
      const sfi = this.afl[j] >> 3;
      const first = this.afl[j + 1];
      const last = this.afl[j + 2];
      for (let rec = first; rec <= last && rec - first < 16; rec++) {
        const r = await this.send(readRecord(sfi, rec));
        if (r.sw !== 0x9000) continue;
        const parsed = parseTlv(r.data);
        for (const tag of keep) {
          const t = findTlv(parsed, tag);
          if (t && !out.has(tag)) out.set(tag, t.value);
        }
      }
    }
    return out;
  }

  /**
   * INTERNAL AUTHENTICATE over a 4-byte number (needs a GPO first: the card must be in a transaction). Returns the
   * signature (template 80, or 77 with 9F4B), or null if the card doesn't do it.
   */
  private async internalAuth(un4: Uint8Array): Promise<Buffer | null> {
    this.diag.step = 'ia';
    const r = await this.send(cmdInternalAuth(un4));
    if (r.sw !== 0x9000) return null;
    const t = parseTlv(r.data);
    const sig = findTlv(t, '9F4B')?.value ?? findTlv(t, '80')?.value;
    return sig ? Buffer.from(sig) : null;
  }

  /**
   * Enrollment read: verifies the certificate chain on the phone and works out how the card signs. Returns the card's
   * public key (modulus, e = 3), its kind, and the country / currency to present to it (phone-only, never logged).
   * Card counter cost: 2–3 requests (one enrollment only).
   */
  async readKey(): Promise<CardInfo> {
    await this.selectApp();
    let country = DEFAULT_COUNTRY;
    let currency = DEFAULT_COUNTRY;
    // 1. Amount 0, like a domestic terminal: every card we support signs this (in the reply or, offline, in a record).
    let g = await this.gpo(Buffer.alloc(4), Buffer.alloc(6), fromHex(currency), fromHex(country));
    const rec = await this.readRecords([...CERT_TAGS, ...LOCALE_TAGS, ...SIG_TAGS, DDOL_TAG]).catch(() => new Map<string, Buffer>());
    let { sdad } = await this.signedOutput(g, rec);
    const ownCountry = numericCode(rec.get('5F28'));
    const ownCurrency = numericCode(rec.get('9F42'));
    if (!sdad && ((ownCountry && ownCountry !== country) || (ownCurrency && ownCurrency !== currency))) {
      // Not domestic for this card: ask again in its own country / currency (foreign requests go online, unsigned).
      country = ownCountry ?? country;
      currency = ownCurrency ?? currency;
      await this.selectApp();
      g = await this.gpo(Buffer.alloc(4), Buffer.alloc(6), fromHex(currency), fromHex(country));
      ({ sdad } = await this.signedOutput(g));
    } else {
      country = ownCountry ?? country;
      currency = ownCurrency ?? currency;
    }
    // No signature in GPO: Mastercard-style cards sign with INTERNAL AUTHENTICATE over a 4-byte number instead.
    let iaProof: { un: Buffer; sig: Buffer } | null = null;
    if (!sdad) {
      const ddol = rec.get(DDOL_TAG);
      if (!ddol || hex(ddol).toLowerCase() === DDOL_UN_ONLY) {
        const un = randomBytes(4);
        const s = await this.internalAuth(un);
        if (s) iaProof = { un, sig: s };
      } else this.diag.pdolTags = `${this.diag.pdolTags ?? ''} ddol:${dolTags(ddol).join(' ')}`.trim();
    }
    if (!sdad && !iaProof) {
      // Diagnosis only: which certificate tags the chip holds (names only; the certificates are dropped right here).
      this.diag.certTags = CERT_TAGS.filter((t) => rec.has(t)).join(' ') || 'none';
      rec.clear();
      this.diag.step = 'gpo';
      throw new CardError('unsupported', 'This card can’t sign on tap. Most Visa debit cards work.');
    }
    // 2. Kind: does it also sign random digits in amount + currency (the 84-bit challenge)? (INTERNAL AUTHENTICATE
    // cards: always the 4-byte number, nothing to probe.)
    let sig: SigKind = 'ia';
    if (!iaProof) {
      await this.selectApp();
      const probe = challengeFields(randomBytes(32));
      const g2 = await this.gpo(probe.subarray(0, 4), probe.subarray(4, 10), probe.subarray(10, 12), fromHex(country));
      const k = await this.signedOutput(g2);
      sig = k.sdad ? 'fdda' : 'zero';
    }
    this.diag.kind = sig;

    // 3. Certificate chain → the card key.
    // hex(), not .subarray().toString('hex'): on Hermes, subarray() of a polyfilled Buffer is a plain Uint8Array,
    // whose toString ignores 'hex' and returns "160,0,0,0,3" (Node hides this; it broke the first real-card tap).
    const rid = hex(this.aid.subarray(0, 5));
    const idx = rec.has('8F') ? hex(rec.get('8F')!) : undefined;
    const ca = idx ? caKey(rid, idx) : null;
    this.diag.step = 'chain';
    this.diag.caIndex = idx?.toUpperCase();
    // RID + CA index are public network identifiers (not card data), safe to show for diagnosis.
    if (!ca) throw new CardError('unsupported', `This card’s network isn’t supported yet (${rid.toUpperCase()}/${idx?.toUpperCase() ?? 'no CA index'}).`);
    const chain = verifyChain(rec, ca);
    rec.clear();
    if (chain.exponent !== 3) throw new CardError('unsupported', 'This card’s key type isn’t supported yet.');
    // The INTERNAL AUTHENTICATE signature must be the certified key's, over our number alone (what card-vault checks).
    if (iaProof && !signatureMatches(iaProof.sig, chain.modulus, iaProof.un, Buffer.alloc(0)))
      throw new CardError('unsupported', 'This card’s signature didn’t check out.');
    return { modulus: chain.modulus, sig, country, currency };
  }

  /**
   * The card signs our 12 bytes (UN 4 · amount 6 · currency 2) inside GPO, presented as a terminal in `country`.
   * Returns the signature + card data (9F69), from the reply or (offline approval) a record.
   */
  async sign(challenge12: Uint8Array, country: string = DEFAULT_COUNTRY): Promise<{ signature: Buffer; cardData: Buffer; term8?: Buffer }> {
    await this.selectApp();
    const g = await this.gpo(challenge12.subarray(0, 4), challenge12.subarray(4, 10), challenge12.subarray(10, 12), fromHex(country));
    const { sdad, cardData } = await this.signedOutput(g);
    this.diag.step = 'sdad';
    if (!sdad) {
      // Mastercard-style: INTERNAL AUTHENTICATE over the 4-byte code alone (`term8` = nothing after the code).
      const ia = await this.internalAuth(challenge12.subarray(0, 4));
      if (ia) return { signature: ia, cardData: Buffer.alloc(0), term8: Buffer.alloc(0) };
      throw new CardError('unsupported', 'This card didn’t sign. Most Visa debit cards work.');
    }
    if (!cardData) throw new CardError('unsupported', 'This card didn’t return its signing data.');
    return { signature: Buffer.from(sdad), cardData: Buffer.from(cardData) };
  }
}
