// Sends each "good_*" synthetic vector to the deployed card-vault program and prints compute units used.
// Usage: PROGRAM_ID=<deployed id> [RPC=https://api.devnet.solana.com] [KEYPAIR=~/.config/solana/id.json] node measure.mjs
// UNTESTED against a live cluster (the sandbox that wrote this has no Solana access). Treat errors as bugs in this script first.
import fs from "node:fs";
import os from "node:os";
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, Transaction, TransactionInstruction, sendAndConfirmTransaction,
} from "@solana/web3.js";

const rpc = process.env.RPC ?? "https://api.devnet.solana.com";
const programId = new PublicKey(process.env.PROGRAM_ID);
const keyPath = (process.env.KEYPAIR ?? "~/.config/solana/id.json").replace("~", os.homedir());
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(keyPath, "utf8"))));
const conn = new Connection(rpc, "confirmed");

const field = (hex) => {
  const b = Buffer.from(hex, "hex");
  const len = Buffer.alloc(2);
  len.writeUInt16LE(b.length);
  return Buffer.concat([len, b]);
};

const lines = fs.readFileSync(new URL("./vectors.txt", import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("good_"));
for (const tag of [0, 1]) {
  console.log(tag === 0 ? "\n== tag 0: validates R^2 each call ==" : "\n== tag 1: trusts enrolled R^2 ==");
  for (const line of lines) {
    const [name, modulus, r2, sig, term] = line.split("|");
    const data = Buffer.concat([Buffer.from([tag]), field(modulus), field(r2), field(sig), field(term)]);
    const ix = new TransactionInstruction({ programId, keys: [], data });
    const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ix);
    try {
      const signature = await sendAndConfirmTransaction(conn, tx, [payer]);
      const meta = (await conn.getTransaction(signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" })).meta;
      console.log(`${name.padEnd(12)} OK    compute units: ${meta.computeUnitsConsumed}`);
    } catch (e) {
      console.log(`${name.padEnd(12)} FAILED ${e.message.split("\n")[0]}`);
    }
  }
}
