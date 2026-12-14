// Data layer: CoinGecko (IDR prices) + Solana JSON-RPC (read-only).
// No API key required (CoinGecko public API). Set COINGECKO_API_KEY to use a
// Demo/Analyst key for higher limits. Keys are never committed.
const CG_PUBLIC = "https://api.coingecko.com/api/v3";
const CG_PRO = "https://pro-api.coingecko.com/api/v3";
export const SOLANA_RPC = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";

export const TOKENS = [
  { id: "solana", symbol: "SOL", mint: null, stable: false },
  { id: "usd-coin", symbol: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", stable: true },
  { id: "tether", symbol: "USDT", mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", stable: true },
  { id: "jupiter-exchange-solana", symbol: "JUP", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", stable: false },
  { id: "bonk", symbol: "BONK", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", stable: false },
  { id: "pyth-network", symbol: "PYTH", mint: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3", stable: false },
  { id: "raydium", symbol: "RAY", mint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R", stable: false },
];

async function cg(path) {
  const key = process.env.COINGECKO_API_KEY;
  const res = await fetch(`${key ? CG_PRO : CG_PUBLIC}${path}`, {
    headers: key ? { "x-cg-pro-api-key": key } : {},
  });
  if (!res.ok) throw new Error(`CoinGecko ${res.status} for ${path}`);
  return res.json();
}

export async function tokenPricesIdr() {
  const ids = TOKENS.map((t) => t.id).join(",");
  const rows = await cg(`/coins/markets?vs_currency=idr&ids=${ids}&price_change_percentage=24h,7d`);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return TOKENS.filter((t) => byId.has(t.id)).map((t) => {
    const r = byId.get(t.id);
    return {
      ...t, name: r.name, priceIdr: r.current_price,
      change24h: r.price_change_percentage_24h_in_currency ?? r.price_change_percentage_24h ?? 0,
      change7d: r.price_change_percentage_7d_in_currency ?? 0,
      marketCapIdr: r.market_cap, volume24hIdr: r.total_volume,
    };
  });
}

export async function rpc(method, params) {
  const res = await fetch(SOLANA_RPC, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) throw new Error(`Solana RPC ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error(`Solana RPC: ${data.error.message}`);
  return data.result;
}

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

/** Value raw on-chain balances in IDR. Unpriced SPL accounts are counted, never guessed. */
export function valueHoldings({ solLamports = 0, tokenAccounts = [] }, prices) {
  const priceByMint = new Map(prices.filter((p) => p.mint).map((p) => [p.mint, p]));
  const solPrice = prices.find((p) => p.id === "solana");
  const sol = solLamports / 1e9;
  const holdings = [];
  let unvaluedAccounts = 0;
  if (sol > 0 && solPrice) holdings.push(enrich(solPrice, sol));
  for (const acc of tokenAccounts) {
    const info = acc.account?.data?.parsed?.info;
    const amount = info?.tokenAmount?.uiAmount ?? 0;
    if (!amount) continue;
    const priced = priceByMint.get(info.mint);
    if (priced) holdings.push(enrich(priced, amount));
    else unvaluedAccounts++;
  }
  // Merge duplicate mints (multiple token accounts for same mint).
  const merged = new Map();
  for (const h of holdings) {
    const m = merged.get(h.symbol);
    if (m) { m.amount += h.amount; m.valueIdr += h.valueIdr; } else merged.set(h.symbol, { ...h });
  }
  const list = [...merged.values()].sort((a, b) => b.valueIdr - a.valueIdr);
  return { sol, holdings: list, unvaluedAccounts, totalIdr: list.reduce((s, h) => s + h.valueIdr, 0) };
}

function enrich(price, amount) {
  return {
    symbol: price.symbol, amount, priceIdr: price.priceIdr,
    valueIdr: amount * price.priceIdr,
    change24h: price.change24h, change7d: price.change7d, stable: !!price.stable,
  };
}

/** Synthetic demo holdings valued at live prices (labelled demo, never a real wallet). */
export function demoHoldings(prices) {
  const amounts = { SOL: 6, USDC: 120, JUP: 900, BONK: 40_000_000 };
  const holdings = prices.filter((p) => amounts[p.symbol]).map((p) => enrich(p, amounts[p.symbol]));
  holdings.sort((a, b) => b.valueIdr - a.valueIdr);
  return { sol: 6, holdings, unvaluedAccounts: 2, totalIdr: holdings.reduce((s, h) => s + h.valueIdr, 0) };
}
