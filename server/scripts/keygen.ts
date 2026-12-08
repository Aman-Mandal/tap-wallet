// Creates the sponsor keypair and writes it to sponsor/.env (git-ignored). Refuses to overwrite an existing key.
// Usage (from sponsor/): npm run keygen
import fs from 'node:fs';
import { Keypair } from '@solana/web3.js';

const file = new URL('../.env', import.meta.url);
const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
if (/^SPONSOR_SECRET_KEY=/m.test(existing)) {
  console.error('sponsor/.env already has SPONSOR_SECRET_KEY; not overwriting. Delete that line first to make a new key.');
  process.exit(1);
}
const k = Keypair.generate();
const base = existing || fs.readFileSync(new URL('../.env.example', import.meta.url), 'utf8').replace(/^SPONSOR_SECRET_KEY=.*\n?/m, '');
fs.writeFileSync(file, `${base.trimEnd()}\nSPONSOR_SECRET_KEY=${JSON.stringify(Array.from(k.secretKey))}\n`, { mode: 0o600 });
console.log(`Sponsor address (fund this with devnet SOL): ${k.publicKey.toBase58()}`);
console.log('Private key written to sponsor/.env (git-ignored). Never use this key on mainnet.');
