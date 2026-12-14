#!/usr/bin/env node
// CLI: node cli.mjs <wallet-solana>   |   node cli.mjs --demo
import { runAgent } from "./lib/agent.mjs";

const args = process.argv.slice(2);
const demo = args.includes("--demo");
const address = args.find((a) => !a.startsWith("--"));
const statePath = process.env.SENJA_STATE || new URL("./state.json", import.meta.url).pathname;
const idr = (n) => "Rp" + Math.round(n).toLocaleString("id-ID");
const price = (n) => n < 100 ? "Rp" + n.toLocaleString("id-ID", { maximumFractionDigits: 4 }) : idr(n);

try {
  const r = await runAgent({ address, demo, statePath });
  const a = r.assessment;
  console.log(`🌇 Senja Penjaga — agent penjaga dompet (read-only, tanpa seed/signing)`);
  console.log(`Mode: ${demo ? "DEMO (holding contoh, harga live)" : `wallet ${address}`} · slot Solana ${r.slot}`);
  console.log(`\nTool calls agent:`);
  for (const t of r.trace) console.log(`  [${t.tool}] ${t.description}${t.ms ? ` (${t.ms}ms)` : ""}`);
  console.log(`\nTotal ter-value: ${idr(a.totalIdr)}${r.valued.unvaluedAccounts ? ` (+${r.valued.unvaluedAccounts} akun token tak ter-value, tidak ditebak)` : ""}`);
  for (const h of a.holdings) console.log(`  ${h.symbol.padEnd(5)} ${h.amount} @ ${price(h.priceIdr)} = ${idr(h.valueIdr)} (${h.weightPct.toFixed(1)}%) 24j ${h.change24h.toFixed(2)}%`);
  if (a.delta) console.log(`Sejak run terakhir (${a.delta.previousAt}): ${a.delta.deltaIdr >= 0 ? "+" : "-"}${idr(Math.abs(a.delta.deltaIdr))} (${a.delta.deltaPct.toFixed(1)}%)`);
  console.log(`\nSTATUS: ${a.status}`);
  console.log(`Audit keputusan:`);
  for (const x of a.audit) console.log(`  - ${x.rule}: ${x.evidence} -> ${x.conclusion}`);
  console.log(`Rencana aksi:`);
  for (const x of a.actions) console.log(`  * ${x}`);
  console.log(`\nData: CoinGecko API (IDR) + Solana mainnet RPC read-only. Bukan saran keuangan.`);
} catch (e) {
  console.error("Error:", e.message);
  console.error("Pakai: node cli.mjs <wallet-solana>  atau  node cli.mjs --demo");
  process.exit(1);
}
