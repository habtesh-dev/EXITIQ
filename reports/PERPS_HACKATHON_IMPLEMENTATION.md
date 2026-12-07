# EXITIQ Perps — Solana Hackathon Implementation Report

**Project:** EXITIQ — Independent Perpetual Position Exit Intelligence  
**Target Event:** Solana Foundation Perps and Prediction Markets Hackathon (Submission deadline: December 8, 2026, 4:00 PM ET)  
**Date:** December 6, 2026  
**Scope:** Strictly read-only live Phoenix Perpetuals exit-intelligence extension built on top of the preserved EXITIQ v0.1 foundation.

---

## 1. Product Thesis & Problem Solved

**Core user question:**
> *"If I need to close this perpetual position, how much executable liquidity is available, what could closing cost, and how does that change under adverse market conditions?"*

Perpetual traders, DeFi funds, vaults, and market-risk analysts on Solana already have trading terminals, charting screens, and funding-rate dashboards. What they lack is an **independent, position-specific exit-resilience engine** that walks the real closing side of an on-chain perpetual order book (Bids for closing a Long; Asks for closing a Short), exposes order-book level concentration and size sensitivity (`0.25×`–`4×`), and stress-tests how closing cost and margin headroom deteriorate when price moves adversely and visible liquidity simultaneously thins.

### Why EXITIQ Perps Belongs on Solana
- **Transparent CLOB microstructure:** Phoenix Perpetuals publishes verifiable slot-anchored central limit order books (`orderbook_slot`, `mark_price_slot`), allowing deterministic book-walking exit analysis rather than opaque off-chain mid-price guesses.
- **High-velocity tail liquidity shifts:** On Solana perpetuals, exit friction diverges sharply between deep benchmark books (`SOL`) and thinner ecosystem perpetuals (`JUP`, `RAY`, meme perps) under stress — as confirmed directly in our live verification (`SOL` `$50k` Long exit friction `8.28 bps` vs. `JUP` `$50k` Long `29.86 bps`, rising to `72.42 bps` under `-20% / -75%` stress).
- **Non-custodial read-only architecture:** Zero wallet connection, zero signing, zero transaction construction, and zero order execution — making EXITIQ safe for pre-trade sizing, ongoing risk monitoring, and treasury/vault oversight.

---

## 2. Provenance Disclosure: Pre-Existing Foundation vs. Newly Built Hackathon Work

To maintain strict transparency for hackathon judges and reviewers, EXITIQ clearly separates its pre-existing foundation from the new perpetuals infrastructure built during this hackathon sprint:

### Pre-Existing Foundation (Preserved Untouched)
- **EXITIQ v0.1 Spot Exit Intelligence MVP:** Offline deterministic simulated Spot exit assessment engine (`src/mvp/simulator.ts`, `src/mvp/assessment-service.ts`, `src/mvp/database.ts`, `src/mvp/schema.ts`), bounded SQLite assessment history, and `POST /api/assessments`, `GET /api/assets`, `GET /api/assessments` routes.
- **Historical Research Archive (Technical Spikes 01–02D):** Audited December 5, 2026 empirical Jupiter/Solana spot routing research and all `18` immutable datasets in `data/` (SHA-256 hashes verified unchanged).
- **Phase 2 & Phase 3B Security Controls:** Loopback-bound server, strict CSP/security headers, CSRF Origin/Content-Type checks, 64 KiB bounded JSON body parser with clean `HTTP 413` responses, rate limiting, and `100` pre-existing automated Vitest tests.
- **UX/UI Design System & Brand Identity:** Research Slate & Alabaster visual system and Concept A (*Precision Exit Path*) SVG/ICO brand assets (`public/assets/exit-iq-*.svg`, `public/favicon.svg`, `public/favicon.ico`).

### Newly Built for This Solana Perps Hackathon
1. **Verified Phoenix Perps Schemas (`src/perps/phoenix.schema.ts`):** Strict Zod schemas validated against live `https://perp-api.phoenix.trade` responses (`/v1/view/exchange/markets`, `/v1/view/orderbook/{symbol}`, `/v1/market/{symbol}/mark-price`, `/v1/funding/{symbol}/rates`), `.strict()` hypothetical position request validation, and mandatory Execution, Margin, and Stress disclosures.
2. **Read-Only Phoenix Perps REST Client (`src/perps/phoenix-client.ts`):**
   - Strictly read-only HTTPS `GET` client pinned to `perp-api.phoenix.trade` via `assertReadOnlyPhoenixEndpoint()`.
   - Explicit allowlist of 4 read-only paths and blocklist of execution/write tokens (`/trade`, `/execute`, `/cancel`, `/wallet`, `/account`, `/sign`, `..`, query strings).
   - Dedicated IPv4 (`family: 4`) keep-alive `node:https` transport with `gzip`/`deflate` decompression, `2 MiB` response cap, `3xx` redirect refusal, `1` bounded transient retry, and injectable transport/clock for deterministic testing.
   - Multi-tier TTL caching (`60s` markets, `5s` orderbook/mark, `30s` funding) with **explicit stale-while-error fallback** (`freshness_status: "stale"` + `upstream_warning`) and non-fatal funding degradation.
3. **Perpetual Position Exit & Stress Calculation Engine (`src/perps/exit-engine.ts`):**
   - `walkOrderBookForClose()`: Walks descending Bids (Long close) or ascending Asks (Short close) to compute visible depth coverage %, VWAP close price, levels consumed, close cost vs. mid/mark, verified Phoenix taker fee (`3.5 bps`), and total estimated exit friction.
   - Depth ladder at `10`, `25`, `50`, `100`, `250 bps` from mid-price plus full visible book.
   - Closing-book level concentration metrics (Top 1 / Top 3 / Top 5 share %, position share of visible book, qualitative concentration tier).
   - Size sensitivity curve (`0.25×`, `0.5×`, `1×`, `2×`, `4×` notional).
   - Explicit 3-scenario adverse stress testing (`-5%/-25%`, `-12%/-50%`, `-20%/-75%` for Long; `+5%/+12%/+20%` for Short) reporting stressed price, stressed coverage, stressed close cost, stressed equity, and an **illustrative single-position maintenance margin estimate** strictly derived from Phoenix's verified `maxLeverage` and `riskFactors.maintenanceBps` (never mislabeled as an official cross-margin liquidation price).
   - Traceable 5-dimension qualitative exit resilience summary with **zero synthetic 0–100 risk score**.
4. **Read-Only Perps Backend API Endpoints (`src/mvp/server.ts`):**
   - `GET/HEAD /api/perps/markets`
   - `GET/HEAD /api/perps/market/:symbol`
   - `POST /api/perps/assessments` (protected by existing `415`, `403`, `413`, rate-limiting, and `.strict()` Zod controls; returns explicit `HTTP 503` `{ status: "unavailable" }` on cold upstream outage).
5. **Perps Exit (Live) Frontend Workspace (`public/index.html`, `public/styles.css`, `public/app.js`):**
   - Dedicated `Perps Exit (Live)` navigation tab and Overview launch CTA cleanly separated from Simulated Spot and Historical Spike 02D views.
   - Dynamic mode banner and header pills reflecting `LIVE PHOENIX`, `STALE CACHE`, or `UNAVAILABLE` without breaking the v0.1 Spot banner contract.
   - Live Phoenix market telemetry bar (mark price, Solana slots, spread, visible Bid/Ask depth & level counts, latest funding & APR estimate, Phoenix risk parameters, UTC timestamp).
   - 4-step hypothetical position builder (active Phoenix market selector + quick chips, Long/Short toggle, notional USD + presets, optional entry price / leverage / explicit USDC collateral).
   - Full results workspace with executive verdict & copyable summary, 4 core KPI cards, depth ladder with visual coverage bars, inline SVG size-sensitivity bar chart + numeric table, adverse stress table with Phoenix cross-margin disclosure, and traceable 5-dimension qualitative resilience cards.
6. **Automated Perps Test Suite (`tests/perps.test.ts`):** 10 comprehensive tests covering endpoint allowlists, redirect refusal, strict request validation, Long/Short VWAP math, multi-size & partial-coverage behavior, adverse stress & illustrative maintenance margin, stale-cache fallback, non-fatal funding outage, HTTP 503 cold outage, CSRF/body-cap security, and frontend read-only boundaries.

---

## 3. Exact Files Created & Modified

### Created
- `src/perps/phoenix.schema.ts`
- `src/perps/phoenix-client.ts`
- `src/perps/exit-engine.ts`
- `tests/perps.test.ts`
- `reports/PERPS_HACKATHON_IMPLEMENTATION.md`
- `reports/PHOENIX_INTEGRATION_EVIDENCE.md`
- `reports/PERPS_HACKATHON_ACCEPTANCE.md`

### Modified (Additive Integration Only)
- `src/mvp/server.ts` — Added `/api/perps/markets`, `/api/perps/market/:symbol`, `/api/perps/assessments`, and injectable `options.phoenixClient` while preserving all Spot & Historical routes and security controls.
- `public/index.html` — Added `Perps Exit (Live)` tab, `#top-live-pill` ID hook, Overview Perps CTA, and `#view-perps` workspace.
- `public/styles.css` — Added Pine-teal live banner/pill, telemetry grid, side toggle, 4-column KPI, depth-bar, SVG chart, and responsive rules for Perps.
- `public/app.js` — Added Perps view routing, dynamic mode banner updates, live Phoenix telemetry loader, hypothetical assessment submission, inline SVG chart renderer, and copyable summary generator.

### Unmodified (Verified Preserved)
- Zero new runtime dependencies added to `package.json`.
- All Spot MVP calculation modules (`src/mvp/simulator.ts`, `src/mvp/assessment-service.ts`, `src/mvp/database.ts`, `src/mvp/schema.ts`) untouched.
- All `18` historical research datasets in `data/` and all Technical Spike reports (`reports/TECHNICAL_SPIKE_*.md`) untouched.
- All Concept A brand assets (`public/assets/*`, `public/favicon.svg`, `public/favicon.ico`) untouched.
