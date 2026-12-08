// Grant ledger in SQLite (node:sqlite, no native deps). One row per transfer the sponsor sends.
// Stored: the funded address, which phone key it belongs to, amount, client IP, time, signature. Nothing else.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Kind = 'phone' | 'refill' | 'wallet';
export type Grant = { id: number; kind: Kind; owner: string; address: string; lamports: number; ip: string; at: number; signature: string | null };

export function openDb(file: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS grants (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      kind      TEXT    NOT NULL,           -- phone | refill | wallet
      owner     TEXT    NOT NULL,           -- the phone key this grant belongs to
      address   TEXT    NOT NULL,           -- where the SOL went (phone key, or the wallet's vault address)
      lamports  INTEGER NOT NULL,
      ip        TEXT    NOT NULL,
      at        INTEGER NOT NULL,           -- ms since epoch
      signature TEXT                        -- null while the transfer is in flight
    );
    CREATE INDEX IF NOT EXISTS grants_owner ON grants (owner, kind);
    CREATE INDEX IF NOT EXISTS grants_ip    ON grants (ip, kind, at);
    CREATE INDEX IF NOT EXISTS grants_at    ON grants (at);
  `);

  const q = {
    byOwner: db.prepare('SELECT * FROM grants WHERE owner = ? AND kind = ? ORDER BY at DESC'),
    byAddress: db.prepare('SELECT * FROM grants WHERE address = ? AND kind = ? LIMIT 1'),
    ipCount: db.prepare("SELECT COUNT(*) AS n FROM grants WHERE ip = ? AND kind = 'phone' AND at >= ?"),
    since: db.prepare('SELECT COALESCE(SUM(lamports), 0) AS s FROM grants WHERE at >= ?'),
    insert: db.prepare('INSERT INTO grants (kind, owner, address, lamports, ip, at) VALUES (?, ?, ?, ?, ?, ?)'),
    done: db.prepare('UPDATE grants SET signature = ? WHERE id = ?'),
    drop: db.prepare('DELETE FROM grants WHERE id = ?'),
    totals: db.prepare('SELECT kind, COUNT(*) AS n, COALESCE(SUM(lamports), 0) AS s FROM grants WHERE signature IS NOT NULL GROUP BY kind'),
  };

  return {
    byOwner: (owner: string, kind: Kind) => q.byOwner.all(owner, kind) as Grant[],
    byAddress: (address: string, kind: Kind) => q.byAddress.get(address, kind) as Grant | undefined,
    phoneGrantsFromIp: (ip: string, sinceMs: number) => Number((q.ipCount.get(ip, sinceMs) as { n: number }).n),
    lamportsSince: (sinceMs: number) => Number((q.since.get(sinceMs) as { s: number }).s),
    /** Reserve a grant before sending, so two parallel requests can't both pass the checks. */
    reserve: (g: Omit<Grant, 'id' | 'signature'>) => Number(q.insert.run(g.kind, g.owner, g.address, g.lamports, g.ip, g.at).lastInsertRowid),
    confirm: (id: number, signature: string) => void q.done.run(signature, id),
    release: (id: number) => void q.drop.run(id),
    totals: () => q.totals.all() as { kind: Kind; n: number; s: number }[],
  };
}
export type Db = ReturnType<typeof openDb>;
