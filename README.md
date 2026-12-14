# 🌇 Senja Penjaga — autonomous wallet-guardian agent for Indonesian Solana users

Built for **Long Tail: AI Agents** (CoinGecko × Superteam, deadline 15 Dec 2026 23:59 UTC / 16 Dec 06:59 WIB).

Most "AI agents" in crypto ask for your keys and trade for you. Senja Penjaga does the opposite: it is an autonomous **guardian** agent that watches a Solana wallet read-only, thinks in **rupiah**, remembers what the wallet looked like last run, and tells its owner in plain Indonesian whether the wallet is **AMAN** (safe), **WASPADA** (caution) or **BAHAYA** (danger) — with every decision auditable back to the exact tool-call numbers. When the data is not enough, it **abstains** instead of inventing a valuation.

![Dashboard](docs/screenshot-1.png)

## How the agent works

```
PLAN ──► tool calls ──► deterministic decision engine ──► memory (state.json) ──► report + action plan
         ├─ coingecko_markets_idr      (IDR prices, 24h/7d change)
         ├─ solana_get_balance         (getBalance, read-only)
         ├─ solana_get_token_accounts  (getTokenAccountsByOwner, read-only)
         └─ solana_get_slot            (getSlot, freshness proof)
```

- **Agent loop with traced tool-calls:** every run plans its tools, executes them, and records a trace (tool, description, duration) shown in the CLI and dashboard. Tools are injectable, so the loop is unit-tested offline with fake tool results.
- **Memory between runs:** each run persists a snapshot (total IDR, status, holdings, slot) and the last decision to `state.json`. The next run compares against it: value change since last run in rupiah and percent, sharp-drop and sharp-surge detection.
- **Deterministic, auditable decisions:** no LLM guessing. Five rules — single-token concentration (>45% caution, >65% danger), extreme volatility on a meaningful holding (|24h| ≥ 15% or |7d| ≥ 35% at ≥10% weight), stablecoin buffer (<20% is thin), change since last run (≤−5% caution, ≤−12% danger, ≥+15% lock in gains), and honesty about unpriced SPL accounts (counted, never valued by guessing). Each rule logs its evidence numbers and conclusion.
- **Concrete action plan in plain Indonesian:** e.g. "Kurangi SOL sekitar Rp1.060.584 supaya porsinya turun ke ±40% dari dompet, parkir hasilnya ke stablecoin" — amounts computed from the live valuation, not generic advice.
- **Abstention:** an empty or unpriceable wallet returns `ABSTAIN` with the reason, instead of a fabricated health score.
- **Safe by design:** public address only. No seed phrase, no private key, no signing, no deposit, no trading.

Demo video (30s): [docs/senja-penjaga-demo.mp4](docs/senja-penjaga-demo.mp4)

## Run it (zero dependencies, Node ≥ 18)

```bash
node server.mjs                 # dashboard at http://localhost:8793 (demo mode by default)
node cli.mjs --demo             # synthetic holdings valued at live CoinGecko IDR prices
node cli.mjs <wallet-solana>    # guard a real wallet, read-only
node --test                     # 11 unit tests (decision rules, memory, agent loop)
```

No API key required. Set `COINGECKO_API_KEY` (see `.env.example`) to use a Demo/Analyst key for higher limits; keys are never committed. `state.json` (agent memory) is gitignored.

Live verification (15 Dec 2026): demo run valued Rp13.061.701 at SOL Rp1.047.544, status WASPADA (SOL 48.1% concentration, 16.9% stablecoin buffer), Solana slot 481528554; second run correctly compared against memory. A real empty wallet correctly returned ABSTAIN at slot 481528566.

## How CoinGecko API is used

Core data source for the agent's `coingecko_markets_idr` tool: `GET /coins/markets?vs_currency=idr&ids=solana,usd-coin,tether,jupiter-exchange-solana,bonk,pyth-network,raydium&price_change_percentage=24h,7d`. The IDR price values every holding in the currency the user actually thinks in; the 24h/7d percentage changes drive the extreme-volatility rule. CoinGecko is attributed in the UI and CLI output.

## How Solana is used

Live Solana mainnet JSON-RPC, read-only, via three agent tools: `getBalance` (SOL), `getTokenAccountsByOwner` (SPL holdings matched by mint for USDC/USDT/JUP/BONK/PYTH/RAY), and `getSlot` as freshness proof recorded in memory. The agent never asks for a seed/private key and never signs a transaction — the human stays in control of every action the agent recommends.

## Notes

- Built during the hackathon window (15 Dec 2026). This is a different project from our other Long Tail entries, per the one-project-per-track rule: Senja Scout (Analytics — token health scores), Senja Tabungan (Consumer Apps — savings goals), and Senja Jaga Posisi (Trading — position sizing & stop guard). Senja Penjaga is the AI Agents entry: an autonomous loop with tool-calls, memory, and auditable decisions about a whole wallet over time, not a one-shot calculator or dashboard.
- A wallet-health guardian, **not financial advice**. It shows its reasoning and its uncertainty on purpose.
