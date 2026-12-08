# 06 — Product Limitations, Epistemic Boundaries & Risk Disclosures

**Source Pack Component:** `06_PRODUCT_LIMITATIONS.md`  
**Prepared For:** 7-Slide Hackathon Pitch Deck (Google NotebookLM Source Pack)  
**Primary Evidence References:** `LIVE_DATA_VERIFICATION.md`, `FINAL_LIVE_MVP_ACCEPTANCE.md`, `reports/MVP_KNOWN_LIMITATIONS.md`, `reports/PHOENIX_INTEGRATION_EVIDENCE.md`, `SECURITY.md`

---

## 1. Strictly Read-Only Operation (Zero Wallet & Zero Execution)

- **No Wallet Connection or Private Keys:** EXITIQ never requests wallet connection, never accesses browser wallet providers (`window.solana`, Phantom, Solflare), never holds secrets or keys, and never signs messages or transactions.
- **No Trade Execution:** EXITIQ does not build transactions, submit orders, cancel orders, or route swaps. HTTP routes matching `/execute`, `/trade`, `/wallet`, `/sign`, `/cancel`, `/withdraw`, and `/deposit` are hard-blocked with `HTTP 403` on the local server and rejected by the outbound Phoenix client allowlist.
- **Implication for Pitch Deck:** Always present EXITIQ as a **read-only analytical and risk-assessment tool** — never as a trading bot, execution engine, or automated liquidation protector.

---

## 2. No Guaranteed Fills (Point-in-Time Resting Order-Book Estimates)

- **Snapshot Liquidity ≠ Realized Execution:** Phoenix Perpetuals order-book levels (`bids`, `asks`) represent **displayed resting liquidity at a single Solana slot**. Between reading a snapshot and placing a real order on an exchange, market makers can cancel, reprice, or fill quotes ahead of a trader.
- **Unmodeled Execution Factors:** Deterministic book-walking estimates do **not** model order-submission latency, queue priority, partial fills during volatile bursts, MEV, transaction landing failure, or price movement during execution.
- **Implication for Pitch Deck:** Never claim EXITIQ "guarantees safe exits", "ensures fills", or "prevents slippage". Use precise phrasing: *"estimates potential closing cost and visible liquidity risk based on resting order-book snapshots."*

---

## 3. Live Exchange REST API vs. Direct On-Chain Solana RPC

- **Actual Live Source:** EXITIQ's live perpetuals data comes from the **Phoenix Perpetuals Public REST API** (`https://perp-api.phoenix.trade`), which returns slot-stamped order-book and mark-price snapshots (`orderbook_slot`, `mark_price_slot`).
- **Not Direct Solana RPC Ingestion:** EXITIQ does **not** currently read raw Solana validator RPC accounts, AMM/CLMM pool reserves (Raydium, Orca, Meteora), or user cross-margin account state on-chain.
- **Transient Upstream Outages:** Because EXITIQ depends on `perp-api.phoenix.trade`, upstream network/DNS issues trigger explicit `STALE CACHE` fallback (when a prior validated snapshot exists past its `5s` TTL) or `HTTP 503 UNAVAILABLE` (on cold cache).

---

## 4. Deterministic Mathematical Engine (Not AI / Machine Learning)

- Every EXITIQ calculation — closing-side book walking, VWAP, spread, taker-fee friction, depth bands, Top-3 concentration, `0.25×–4×` size sensitivity, and 3-tier stress shocks — is **100% deterministic TypeScript mathematics** (`src/perps/exit-engine.ts`).
- **No AI, No LLM Predictions, No Synthetic 0–100 Score:** EXITIQ deliberately avoids opaque AI forecasts and synthetic 0–100 risk scores in favor of reproducible, auditable formulas and 5 qualitative dimensions.

---

## 5. Phoenix Perpetuals Venue & Margin Model Limitations

- **Single Live Perpetual Venue:** Live perpetuals coverage is currently limited to **Phoenix Perpetuals** (`115` active markets). Other Solana perpetual venues (e.g., Drift, Jupiter Perps) are roadmap items, not implemented today.
- **No Fabricated Volume or Open Interest:** Phoenix's verified public endpoints used by EXITIQ expose mark price, order-book depth, spread, funding rates, leverage tiers, and fee/risk parameters — EXITIQ deliberately does **not** invent 24h volume or open-interest figures.
- **Illustrative Single-Position Maintenance Margin Only:** Official Phoenix Perpetuals liquidations rely on **unified cross-margin Account Health** across all open positions, collateral haircuts, open orders, and unsettled funding. Because EXITIQ reads no wallet/account state, its stress panel computes an **illustrative single-position maintenance margin** from Phoenix's verified `maxLeverage` and `riskFactors.maintenanceBps` (`100%` USDC collateral, zero other positions). It must **never** be presented as an official Phoenix liquidation price.

---

## 6. Dual-Mode Local Persistence & On-Demand Scope

- **Hosted Vercel Demo (`https://exitiq-alpha.vercel.app`):** Runs strictly stateless (`storageMode: "stateless"`, zero server-side SQLite disk writes). Saved Perps and simulated Spot snapshots persist solely in the visitor's own browser `window.localStorage` (bounded FIFO cap `50`) with the explicit disclosure **`BROWSER LOCAL STORAGE · THIS DEVICE ONLY · NOT CLOUD STORAGE`**.
- **Local Development (`npm run mvp:start`):** Saved snapshots are stored locally in `data/mvp/exitiq_mvp.sqlite` (`WAL` mode, bounded FIFO cap `250` rows).
- **No Cloud Accounts or Continuous Monitoring:** In both modes, there are **no cloud user accounts**, **no cross-device sync**, and **no background polling/WebSocket alert streams**. `Reassess & Compare` is strictly **on-demand** when triggered by the user.

---

## 7. Strict Separation of Simulated Spot Module

- The **Spot Exit (`#view-assessment`)** module runs strictly in **offline deterministic simulated mode** (`SIMULATED MOCK DATA ONLY`, `LIVE MARKET DATA: DISABLED (v0.1)`), calibrated to static `2026-12-05` reference rates (`JUP`, `RAY`, `JitoSOL` → `USDC`) with zero live Jupiter API calls.
- **Implication for Pitch Deck:** Never present Spot Exit outputs as live spot market data. Clearly label Spot Exit as a preserved offline simulation module demonstrating EXITIQ's 6-way routing & RFQ concentration pipeline.

---

## 8. Historical Research Archive Limitations (`Spike 02D`, `2026-12-05 UTC`)

- The **Historical Research (`#view-historical`)** view displays audited empirical data collected during a single `~62`-minute calm window on **`2026-12-05 UTC`** (`180/180` HTTP `200` unauthenticated Jupiter Swap V2 quotes on `JUP -> USDC` and `RAY -> USDC`, documenting `39/40` large quotes routed to private RFQ maker `FkaLnX`).
- **Strict Limitations:**
  - Archived past observations — **never current live market quotes**.
  - Quote-only (`UNVERIFIED_QUOTE_ONLY`) — does not prove realized on-chain fillability, MEV impact, or maker behavior during sudden market stress.
  - Tested on `JUP` and `RAY` only (`ORCA` remained rejected/unverified); does not generalize to all Solana tokens.
  - Unresolved `10 bps` Metis route-plan vs. top-level `outAmount` accounting difference is retained with neutral disclosure rather than claiming unverified fee settlement mechanics.
