// Senja Penjaga — autonomous wallet-guardian agent.
//
// Agent loop: PLAN -> call tools (CoinGecko IDR markets, Solana RPC read-only)
// -> deterministic, auditable decision engine -> persist memory (state JSON)
// -> report in plain Indonesian. Every decision records the rule and the exact
// numbers from the tool calls; the agent never invents a price and abstains
// when the data is not enough. No seed/private key, no signing, no deposit.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { tokenPricesIdr, rpc, valueHoldings, demoHoldings, TOKEN_PROGRAM } from "./data.mjs";

export const THRESHOLDS = {
  concentrationWarnPct: 45,   // one non-stable token above this share
  concentrationDangerPct: 65,
  targetTopPct: 40,           // action plan trims the top token toward this
  stableBufferTargetPct: 20,  // park-to-stablecoin target share
  volatile24hPct: 15,         // extreme daily move
  volatile7dPct: 35,
  volatileMinWeightPct: 10,   // only matters if it is a real share of the wallet
  dropWarnPct: -5,            // value change since last run
  dropDangerPct: -12,
  surgePct: 15,               // sharp gain since last run -> consider locking some
};

const idr = (n) => "Rp" + Math.round(n).toLocaleString("id-ID");
const pct = (n, d = 1) => `${n >= 0 ? "+" : ""}${n.toFixed(d)}%`;

/**
 * Deterministic decision engine. Input holdings are already valued in IDR by
 * the tool layer. Returns status AMAN | WASPADA | BAHAYA | ABSTAIN, an audit
 * trail (rule + evidence numbers + conclusion), and a concrete action plan.
 */
export function assessWallet({ holdings = [], totalIdr = 0, unvaluedAccounts = 0, previous = null, now = new Date() } = {}) {
  const audit = [];
  const actions = [];
  let score = 0; // 0 aman, 1 waspada, 2 bahaya

  const priced = holdings.filter((h) => h.valueIdr > 0);
  if (!priced.length || !(totalIdr > 0)) {
    audit.push({
      rule: "data-cukup",
      evidence: `holding ter-value=${priced.length}, total=${idr(totalIdr)}, akun tak ter-value=${unvaluedAccounts}`,
      conclusion: "Data tidak cukup untuk menilai — agent abstain, tidak mengarang nilai.",
    });
    return {
      status: "ABSTAIN", score: null, totalIdr, holdings: [], audit,
      actions: ["Isi wallet dengan SOL/token yang bisa di-value, atau cek alamatnya lagi. Agent tidak akan menebak nilai token yang tidak ada harganya."],
      delta: null, assessedAt: now.toISOString(),
    };
  }

  const enriched = priced.map((h) => ({ ...h, weightPct: (h.valueIdr / totalIdr) * 100 }));
  const nonStable = enriched.filter((h) => !h.stable);
  const stablePct = enriched.filter((h) => h.stable).reduce((s, h) => s + h.weightPct, 0);
  const top = nonStable[0] || null;

  // Rule 1: concentration in a single non-stable token.
  if (top) {
    const danger = top.weightPct > THRESHOLDS.concentrationDangerPct;
    const warn = top.weightPct > THRESHOLDS.concentrationWarnPct;
    if (danger) score = Math.max(score, 2); else if (warn) score = Math.max(score, 1);
    audit.push({
      rule: "konsentrasi",
      evidence: `${top.symbol} ${top.weightPct.toFixed(1)}% dari ${idr(totalIdr)} (ambang waspada >${THRESHOLDS.concentrationWarnPct}%, bahaya >${THRESHOLDS.concentrationDangerPct}%)`,
      conclusion: danger ? "Konsentrasi berlebih — satu token menentukan nasib dompet."
        : warn ? "Konsentrasi tinggi, perlu dikurangi bertahap."
        : "Konsentrasi masih wajar.",
    });
    if (warn) {
      const trimIdr = top.valueIdr - (THRESHOLDS.targetTopPct / 100) * totalIdr;
      actions.push(`Kurangi ${top.symbol} sekitar ${idr(trimIdr)} supaya porsinya turun ke ±${THRESHOLDS.targetTopPct}% dari dompet, parkir hasilnya ke stablecoin (USDC/USDT).`);
    }
  }

  // Rule 2: extreme volatility on a meaningful holding (CoinGecko 24h/7d).
  for (const h of nonStable) {
    const extreme = Math.abs(h.change24h) >= THRESHOLDS.volatile24hPct || Math.abs(h.change7d) >= THRESHOLDS.volatile7dPct;
    if (extreme && h.weightPct >= THRESHOLDS.volatileMinWeightPct) {
      const severe = h.weightPct >= 25;
      score = Math.max(score, severe ? 2 : 1);
      audit.push({
        rule: "volatil-ekstrem",
        evidence: `${h.symbol} porsi ${h.weightPct.toFixed(1)}%, gerak 24j ${pct(h.change24h, 2)}, 7h ${pct(h.change7d, 2)} (CoinGecko)`,
        conclusion: `${h.symbol} sedang bergerak ekstrem dan porsinya besar — risiko dompet ikut ekstrem.`,
      });
      actions.push(`Pertimbangkan kurangi ${h.symbol} (sekarang ${idr(h.valueIdr)}) selagi geraknya ekstrem; jangan tambah posisi dulu.`);
    }
  }

  // Rule 3: stablecoin buffer.
  const bufferLow = stablePct < THRESHOLDS.stableBufferTargetPct && nonStable.length > 0;
  if (bufferLow) score = Math.max(score, 1);
  audit.push({
    rule: "buffer-stablecoin",
    evidence: `stablecoin ${stablePct.toFixed(1)}% dari dompet (target ≥${THRESHOLDS.stableBufferTargetPct}%)`,
    conclusion: bufferLow ? "Buffer tipis — hampir semua nilai ikut naik-turun pasar." : "Buffer stablecoin cukup.",
  });
  if (bufferLow) {
    const needIdr = ((THRESHOLDS.stableBufferTargetPct - stablePct) / 100) * totalIdr;
    actions.push(`Parkir sekitar ${idr(needIdr)} ke stablecoin supaya buffer mencapai ±${THRESHOLDS.stableBufferTargetPct}% (${idr((THRESHOLDS.stableBufferTargetPct / 100) * totalIdr)}).`);
  }

  // Rule 4: change since the agent's last run (memory).
  let delta = null;
  if (previous && previous.totalIdr > 0) {
    const deltaIdr = totalIdr - previous.totalIdr;
    const deltaPct = (deltaIdr / previous.totalIdr) * 100;
    delta = { previousTotalIdr: previous.totalIdr, previousAt: previous.at, deltaIdr, deltaPct };
    if (deltaPct <= THRESHOLDS.dropDangerPct) score = Math.max(score, 2);
    else if (deltaPct <= THRESHOLDS.dropWarnPct || deltaPct >= THRESHOLDS.surgePct) score = Math.max(score, 1);
    audit.push({
      rule: "perubahan-sejak-run-terakhir",
      evidence: `${idr(previous.totalIdr)} (${previous.at}) -> ${idr(totalIdr)} = ${deltaIdr >= 0 ? "+" : "-"}${idr(Math.abs(deltaIdr))} (${pct(deltaPct)})`,
      conclusion: deltaPct <= THRESHOLDS.dropDangerPct ? "Nilai dompet turun tajam sejak run terakhir."
        : deltaPct <= THRESHOLDS.dropWarnPct ? "Nilai dompet turun cukup terasa sejak run terakhir."
        : deltaPct >= THRESHOLDS.surgePct ? "Nilai naik tajam — momen bagus mengunci sebagian ke stablecoin."
        : "Perubahan nilai masih dalam batas normal.",
    });
    if (deltaPct >= THRESHOLDS.surgePct) actions.push(`Kunci sebagian keuntungan: pindahkan sekitar ${idr(deltaIdr / 2)} (setengah kenaikan) ke stablecoin.`);
    if (deltaPct <= THRESHOLDS.dropDangerPct) actions.push("Jangan panik jual semua; cek dulu token mana yang jatuh (lihat audit), lalu kurangi yang paling volatil.");
  } else {
    audit.push({
      rule: "perubahan-sejak-run-terakhir",
      evidence: "belum ada snapshot sebelumnya di memori agent",
      conclusion: "Run pertama — snapshot ini jadi patokan run berikutnya.",
    });
  }

  // Rule 5: honesty about unpriced accounts.
  if (unvaluedAccounts > 0) {
    audit.push({
      rule: "token-tak-ter-value",
      evidence: `${unvaluedAccounts} akun token SPL tidak ada di daftar harga CoinGecko agent`,
      conclusion: "Akun itu TIDAK dihitung ke total — nilai aslinya bisa lebih besar, agent tidak menebak.",
    });
    actions.push(`Ada ${unvaluedAccounts} akun token lain yang belum ter-value; cek manual di explorer sebelum ambil keputusan besar.`);
  }

  const status = score >= 2 ? "BAHAYA" : score === 1 ? "WASPADA" : "AMAN";
  if (!actions.length) actions.push("Tidak ada aksi mendesak. Jalankan agent lagi besok untuk membandingkan snapshot.");
  return { status, score, totalIdr, holdings: enriched, stablePct, topSymbol: top?.symbol ?? null, audit, actions, delta, assessedAt: now.toISOString() };
}

// ---- Memory (state JSON between runs) ----
export async function loadMemory(statePath) {
  try { return JSON.parse(await readFile(statePath, "utf8")); }
  catch { return { snapshots: [], lastDecision: null }; }
}

export async function saveMemory(statePath, memory) {
  await mkdir(dirname(statePath), { recursive: true });
  await writeFile(statePath, JSON.stringify(memory, null, 2));
}

export function recordRun(memory, { address, assessment, slot }) {
  const snapshot = {
    at: assessment.assessedAt, address, slot: slot ?? null,
    totalIdr: assessment.totalIdr, status: assessment.status,
    holdings: assessment.holdings.map((h) => ({ symbol: h.symbol, amount: h.amount, valueIdr: Math.round(h.valueIdr) })),
  };
  const snapshots = [...(memory.snapshots || []), snapshot].slice(-50);
  return { snapshots, lastDecision: { at: assessment.assessedAt, status: assessment.status, actions: assessment.actions } };
}

export function previousSnapshot(memory, address) {
  const list = (memory.snapshots || []).filter((s) => s.address === address);
  return list.length ? list[list.length - 1] : null;
}

// ---- Tool registry + agent loop ----
export function defaultTools() {
  return {
    coingecko_markets_idr: {
      description: "Harga IDR + perubahan 24j/7h token Solana dari CoinGecko /coins/markets",
      run: async () => tokenPricesIdr(),
    },
    solana_get_balance: {
      description: "Solana RPC getBalance (lamport SOL, read-only)",
      run: async (address) => rpc("getBalance", [address]),
    },
    solana_get_token_accounts: {
      description: "Solana RPC getTokenAccountsByOwner (SPL, read-only)",
      run: async (address) => rpc("getTokenAccountsByOwner", [address, { programId: TOKEN_PROGRAM }, { encoding: "jsonParsed" }]),
    },
    solana_get_slot: {
      description: "Solana RPC getSlot (bukti kesegaran data)",
      run: async () => rpc("getSlot", []),
    },
  };
}

/**
 * One autonomous run: plan -> tool calls (traced) -> decide -> remember.
 * `tools` is injectable so tests run offline with fake tool results.
 */
export async function runAgent({ address = null, demo = false, statePath, tools = defaultTools(), now = new Date() } = {}) {
  const trace = [];
  const call = async (name, arg) => {
    const started = Date.now();
    const result = await tools[name].run(arg);
    trace.push({ tool: name, description: tools[name].description, ok: true, ms: Date.now() - started });
    return result;
  };

  const plan = demo
    ? ["coingecko_markets_idr", "solana_get_slot"]
    : ["coingecko_markets_idr", "solana_get_balance", "solana_get_token_accounts", "solana_get_slot"];
  trace.push({ tool: "plan", description: `Rencana agent: ${plan.join(" -> ")} -> putuskan -> simpan memori`, ok: true, ms: 0 });

  const prices = await call("coingecko_markets_idr");
  let valued, slot;
  if (demo) {
    slot = await call("solana_get_slot");
    valued = demoHoldings(prices);
  } else {
    if (!address) throw new Error("Alamat wallet wajib (atau pakai --demo)");
    const [balance, tokens, s] = await Promise.all([
      call("solana_get_balance", address),
      call("solana_get_token_accounts", address),
      call("solana_get_slot"),
    ]);
    slot = s;
    valued = valueHoldings({ solLamports: balance?.value ?? 0, tokenAccounts: tokens?.value ?? [] }, prices);
  }

  const key = demo ? "demo" : address;
  const memory = statePath ? await loadMemory(statePath) : { snapshots: [], lastDecision: null };
  const previous = previousSnapshot(memory, key);
  const assessment = assessWallet({ ...valued, previous, now });
  trace.push({ tool: "decide", description: `Mesin keputusan deterministik -> ${assessment.status} (${assessment.audit.length} aturan diaudit)`, ok: true, ms: 0 });

  if (statePath) {
    await saveMemory(statePath, recordRun(memory, { address: key, assessment, slot }));
    trace.push({ tool: "memory_save", description: `Snapshot + keputusan disimpan ke memori agent (state.json)`, ok: true, ms: 0 });
  }

  return { demo, address: key, slot, prices, valued, assessment, trace, previous };
}
