import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assessWallet, runAgent, loadMemory, previousSnapshot } from "../lib/agent.mjs";

const h = (symbol, valueIdr, extra = {}) => ({ symbol, amount: 1, priceIdr: valueIdr, valueIdr, change24h: 1, change7d: 2, stable: false, ...extra });

test("dompet seimbang + buffer stablecoin = AMAN", () => {
  const a = assessWallet({ holdings: [h("SOL", 4_000_000), h("JUP", 3_000_000), h("USDC", 3_000_000, { stable: true })], totalIdr: 10_000_000 });
  assert.equal(a.status, "AMAN");
});

test("konsentrasi >65% satu token = BAHAYA + aksi trim konkret", () => {
  const a = assessWallet({ holdings: [h("SOL", 8_000_000), h("USDC", 2_000_000, { stable: true })], totalIdr: 10_000_000 });
  assert.equal(a.status, "BAHAYA");
  assert.ok(a.actions.some((x) => x.includes("Kurangi SOL") && x.includes("Rp4.000.000")));
});

test("konsentrasi 50% = WASPADA", () => {
  const a = assessWallet({ holdings: [h("SOL", 5_000_000), h("JUP", 2_500_000), h("USDC", 2_500_000, { stable: true })], totalIdr: 10_000_000 });
  assert.equal(a.status, "WASPADA");
});

test("data kosong = ABSTAIN, tidak mengarang", () => {
  const a = assessWallet({ holdings: [], totalIdr: 0, unvaluedAccounts: 3 });
  assert.equal(a.status, "ABSTAIN");
  assert.ok(a.audit[0].conclusion.includes("abstain"));
});

test("token volatil ekstrem porsi besar menaikkan status", () => {
  const a = assessWallet({
    holdings: [h("BONK", 3_000_000, { change24h: -22, change7d: -40 }), h("SOL", 4_000_000), h("USDC", 3_000_000, { stable: true })],
    totalIdr: 10_000_000,
  });
  assert.equal(a.status, "BAHAYA"); // 30% weight + extreme move
  assert.ok(a.audit.some((x) => x.rule === "volatil-ekstrem"));
});

test("turun tajam sejak run terakhir terdeteksi dari memori", () => {
  const a = assessWallet({
    holdings: [h("SOL", 4_000_000), h("USDC", 4_000_000, { stable: true })], totalIdr: 8_000_000,
    previous: { totalIdr: 10_000_000, at: "2026-12-14T00:00:00.000Z" },
  });
  assert.equal(a.delta.deltaPct, -20);
  assert.equal(a.status, "BAHAYA");
});

test("naik tajam -> saran kunci setengah kenaikan ke stablecoin", () => {
  const a = assessWallet({
    holdings: [h("SOL", 6_000_000), h("USDC", 6_000_000, { stable: true })], totalIdr: 12_000_000,
    previous: { totalIdr: 10_000_000, at: "2026-12-14T00:00:00.000Z" },
  });
  assert.ok(a.actions.some((x) => x.includes("Rp1.000.000")));
});

test("buffer stablecoin tipis = WASPADA + nominal parkir dihitung", () => {
  const a = assessWallet({ holdings: [h("SOL", 4_000_000), h("JUP", 4_000_000), h("USDC", 2_000_000, { stable: true })], totalIdr: 10_000_000 });
  // stable exactly 20% -> not low; use 10% variant:
  const b = assessWallet({ holdings: [h("SOL", 4_500_000), h("JUP", 4_500_000), h("USDC", 1_000_000, { stable: true })], totalIdr: 10_000_000 });
  assert.equal(a.status, "AMAN");
  assert.equal(b.status, "WASPADA");
  assert.ok(b.actions.some((x) => x.includes("Rp1.000.000")));
});

test("akun tak ter-value dilaporkan jujur, tidak masuk total", () => {
  const a = assessWallet({ holdings: [h("SOL", 4_000_000), h("USDC", 6_000_000, { stable: true })], totalIdr: 10_000_000, unvaluedAccounts: 5 });
  assert.ok(a.audit.some((x) => x.rule === "token-tak-ter-value" && x.evidence.includes("5")));
});

test("audit trail selalu mencatat angka bukti", () => {
  const a = assessWallet({ holdings: [h("SOL", 9_000_000), h("USDC", 1_000_000, { stable: true })], totalIdr: 10_000_000 });
  assert.ok(a.audit.length >= 3);
  assert.ok(a.audit.every((x) => x.rule && x.evidence && x.conclusion));
});

test("agent loop: tool-calls ter-trace, memori tersimpan & terbaca run berikutnya", async () => {
  const dir = await mkdtemp(join(tmpdir(), "senja-penjaga-"));
  const statePath = join(dir, "state.json");
  const prices = [
    { id: "solana", symbol: "SOL", mint: null, stable: false, priceIdr: 1_000_000, change24h: 2, change7d: 3 },
    { id: "usd-coin", symbol: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", stable: true, priceIdr: 16_000, change24h: 0, change7d: 0 },
  ];
  const tools = {
    coingecko_markets_idr: { description: "fake cg", run: async () => prices },
    solana_get_balance: { description: "fake bal", run: async () => ({ value: 5_000_000_000 }) },
    solana_get_token_accounts: { description: "fake tok", run: async () => ({ value: [] }) },
    solana_get_slot: { description: "fake slot", run: async () => 123456 },
  };
  const r1 = await runAgent({ address: "WalletTest111", statePath, tools });
  assert.equal(r1.slot, 123456);
  assert.equal(r1.assessment.totalIdr, 5_000_000);
  assert.deepEqual(r1.trace.map((t) => t.tool), ["plan", "coingecko_markets_idr", "solana_get_balance", "solana_get_token_accounts", "solana_get_slot", "decide", "memory_save"]);
  const memory = await loadMemory(statePath);
  assert.equal(previousSnapshot(memory, "WalletTest111").totalIdr, 5_000_000);
  const raw = JSON.parse(await readFile(statePath, "utf8"));
  assert.equal(raw.lastDecision.status, r1.assessment.status);
  const r2 = await runAgent({ address: "WalletTest111", statePath, tools });
  assert.equal(r2.assessment.delta.deltaIdr, 0); // compared against memory of run 1
});
