# EXITIQ — Independent Exit Intelligence for Solana

> **Know your exit before you need it.**

**EXITIQ** is an independent, **strictly read-only** exit-risk and liquidity-resilience intelligence platform for Solana perpetual and spot markets.

Built for traders, DeFi funds, vaults, and risk analysts, EXITIQ answers one operational question that price charts and trading terminals leave unanswered:

> *"If I need to close this perpetual position right now — or during an adverse market drawdown when liquidity thins — how much executable depth is actually visible, what could closing cost, and where does exit resilience break down?"*

---

## Live Phoenix Perpetuals Integration (Flagship Hackathon Experience)

EXITIQ connects **read-only** to the live **Phoenix Perpetuals Public REST API** (`https://perp-api.phoenix.trade`) — requiring **zero API keys, zero wallet connection, zero private keys, and zero transaction execution**.

### What EXITIQ Perps Evaluates
1. **Live Market Telemetry (`115` Active Phoenix Markets / `56` Crypto Perpetuals):**
   - Slot-anchored live mark price (`mark_price_slot`), order-book slot (`orderbook_slot`), top-of-book bid/ask & spread (`bps`), visible Bid vs. Ask depth balance bar, latest hourly funding rate & annualized estimate, and Phoenix's verified `maxLeverage`, `takerFee`, and `riskFactors.maintenanceBps`.
   - Explicit **`LIVE`** / **`STALE CACHE`** (stale-while-error fallback) / **`UNAVAILABLE`** (`HTTP 503`) freshness banners and non-fatal funding degradation.
2. **Deterministic Order-Book Exit Walking (`Long` → Bids · `Short` → Asks):**
   - Walks resting Phoenix Bids (descending) for hypothetical Long closes or resting Asks (ascending) for hypothetical Short closes to compute visible depth coverage `%`, estimated VWAP close price, levels consumed, spread + price impact vs. mid/mark, verified taker fee (`3.5 bps`), and total estimated exit friction (`bps` & USD).
3. **Order-Book Depth Ladder & Level Concentration:**
   - Cumulative visible depth at `10`, `25`, `50`, `100`, and `250 bps` from mid-price plus full visible book, highlighting the exact band where `100%` position coverage is achieved.
   - Visual **Top-1 / Top-3 / Top-5 Closing-Book Level Concentration** bars (`%` and USD) plus plain-language concentration rationale.
4. **Position-Size Sensitivity (`0.25×` – `4×`):**
   - Full-width comparative bar chart and aligned tabular breakdown showing how total estimated closing friction scales across `0.25×`, `0.5×`, `1×` (target), `2×`, and `4×` notional — flagging any scale that exceeds `100%` visible book depth.
5. **Explicit Adverse-Market Stress Testing:**
   - Tests three explicit hypothetical stress regimes (`-5%` price / `-25%` depth, `-12%` / `-50%`, `-20%` / `-75%` for Longs; `+5%`, `+12%`, `+20%` with identical depth haircuts for Shorts).
   - Reports stressed mark price, stressed coverage `%`, stressed close cost vs. mid, stressed unrealized PnL, stressed estimated equity, and an **illustrative single-position maintenance margin buffer** derived strictly from Phoenix's verified `maxLeverage` and `riskFactors.maintenanceBps`.
6. **Traceable Exit Resilience Dimensions (Zero Synthetic 0–100 Scores):**
   - Five plain-language, evidence-backed dimensions (Book Coverage, Close Cost, Order-Book Concentration, Size Sensitivity & Stress, Data Freshness) plus Main Identified Risks and 1-click **Copy Perps Exit Summary**.

### Why EXITIQ Matters for Solana Perpetuals
Solana perpetual venues like Phoenix publish transparent, slot-anchored central limit order books (CLOBs), yet real exit friction diverges sharply across markets and sizes. Live read-only verification (`2026-12-06 UTC`) confirmed that scaling a `SOL` Long from `$50k` to `$500k` more than doubles close cost vs. mid (`4.78 bps` → `10.48 bps`), while a `$50k` Long on a thinner ecosystem perpetual like `JUP` incurs `29.86 bps` total exit friction (`59.8%` Top-3 concentration) and jumps to `72.42 bps` close cost under `-20% / -75%` stress.

---

## Hackathon Contribution Statement (Provenance Disclosure)

EXITIQ was extended for the **Solana Foundation Perps and Prediction Markets Hackathon** on top of a preserved pre-existing Spot research MVP. To ensure complete transparency for judges:

| Layer | Provenance | Contents |
|---|---|---|
| **Newly Built for This Hackathon (Perps Infrastructure & Institutional UI)** | **Built during hackathon sprint** | Live read-only Phoenix Perpetuals REST client (`src/perps/phoenix-client.ts`), live-verified Zod schemas (`src/perps/phoenix.schema.ts`), deterministic perpetual order-book walking & adverse stress engine (`src/perps/exit-engine.ts`), read-only `/api/perps/*` HTTP endpoints (`src/mvp/server.ts`), flagship `Perps Exit (Live)` dashboard + Overview live demo cards + institutional UX/UI polish (`public/index.html`, `public/styles.css`, `public/app.js`), `10` new Perps tests (`tests/perps.test.ts`), and Phoenix evidence/acceptance reports. |
| **Pre-Existing Foundation (Preserved Untouched)** | **Built prior to hackathon** | Offline simulated Spot Exit Assessment engine (`JUP`, `RAY`, `JitoSOL` → `USDC` in `src/mvp/simulator.ts`, `assessment-service.ts`, `database.ts`, `rfq-intelligence.ts`), Historical Research Archive from Technical Spikes 01–02D (`18` immutable datasets in `data/`, `39/40` single-maker RFQ finding), Phase 2 & 3B HTTP/SQLite security hardening, Concept A (*Precision Exit Path*) SVG/ICO brand identity, and `100` pre-existing automated tests. |

---

## Explicit Boundaries, Limitations & Non-Claims

- **Strictly Read-Only — Zero Execution:** EXITIQ **never** connects wallets, accesses private keys, builds or signs transactions, or submits orders. All execution-like paths (`/execute`, `/build`, `/submit`, `/sign`, `/wallet`) are hard-blocked (`HTTP 403`).
- **Displayed Depth ≠ Guaranteed Fill:** Visible resting Phoenix order-book levels are point-in-time read-only snapshots. Real execution faces queue priority, order cancellations, latency, MEV, and sudden liquidity withdrawal.
- **Illustrative Single-Position Margin ≠ Official Phoenix Liquidation Price:** Official Phoenix Perpetuals liquidations depend on **unified cross-margin Account Health** (`Effective Collateral − Margin Requirement`) across all positions, collateral haircuts, unsettled funding, and open orders. EXITIQ's stress margin column is strictly an *illustrative single-position maintenance margin estimate* computed from verified `maxLeverage` and `riskFactors.maintenanceBps`.
- **Stress Scenarios Are Hypothetical:** Explicit adverse price shocks (`±5%`, `±12%`, `±20%`) and visible depth haircuts (`-25%`, `-50%`, `-75%`) are analytical stress tests, not market forecasts.
- **Single-Venue Live Scope:** Live perpetual integration currently covers **Phoenix Perpetuals** (`perp-api.phoenix.trade`). The **Spot Exit** tab runs on an offline deterministic simulator (`SIMULATED_MOCK_DATA`), and the **Historical Research** tab displays audited `2026-12-05 UTC` Spike 02D records (`HISTORICAL_EXPERIMENT_ARCHIVE`).
- **Localhost & Dual-Mode Hosting Storage Scope:**
  - **Local Development (`npm run mvp:start`):** Binds strictly to `127.0.0.1` and persists saved Perps and simulated Spot snapshots locally in WAL-mode SQLite (`data/mvp/exitiq_mvp.sqlite`, FIFO cap `250` rows, isolated from historical `data/` files).
  - **Hosted Serverless Demo (Vercel):** Uses `api/[...route].ts` in explicit stateless mode (`storageMode: "stateless"` — zero disk writes on Vercel's read-only filesystem). Saved snapshots persist strictly in the visitor's own browser `localStorage` with the visible disclosure **`BROWSER LOCAL STORAGE · THIS DEVICE ONLY · NOT CLOUD STORAGE`**.

---

## Requirements & Quick Start (Clean Environment)

### Prerequisites
- **Node.js `>= 22.5.0`** (required for built-in `node:sqlite`; verified on Node `v25.9.0`).
- **Only one runtime dependency:** `zod` (all HTTP/HTTPS, SQLite, and crypto primitives use Node.js built-ins).
- **No API keys required** to run live read-only Phoenix Perpetuals assessments, Spot simulations, or Historical Research.

### Install, Verify & Run
```bash
npm install
npm run typecheck
npm test
npm run mvp:start
```

Open **`http://127.0.0.1:3000`** in Chrome or any modern browser.

> **Note on default landing & storage:** Opening `http://127.0.0.1:3000/` lands directly on **`Perps Exit (Live)`** backed by live read-only Phoenix Perpetuals data (`LIVE PHOENIX PERPS · READ-ONLY`), with dedicated **`Markets`** (searchable 115-market directory & live inspector) and **`Saved`** (point-in-time snapshot history & 7-metric on-demand reassessment diffs) views alongside clearly separated **`Spot Exit`** (offline simulated) and **`Historical`** (audited Spike 02D archive) tabs. Locally, saved Perps and simulated Spot snapshots are stored in `data/mvp/exitiq_mvp.sqlite` (auto-created on first start, FIFO-capped at `250` rows, strictly isolated from historical datasets in `data/`).

### Vercel Serverless Deployment Configuration (Read-Only Hosted Demo)

EXITIQ includes a zero-dependency Vercel compatibility layer (`vercel.json` + `api/[...route].ts`) that preserves all live Phoenix Perps endpoints, offline Spot simulation, immutable Historical Spike 02D archive (`includeFiles: "data/spike02d_*.json"`), and security controls without requiring any hosted database or API keys:

- **Runtime:** Node.js `22.x` (`package.json` `engines.node >= 22.5.0`)
- **Output Directory:** `public` (static assets served with strict CSP and security headers via `vercel.json`)
- **API & Forbidden-Route Adapter:** `api/[...route].ts` (`maxDuration: 30`, `storageMode: "stateless"`, `trustVercelProxy: true`)
- **Hosted Persistence Disclosure:** Because Vercel's deployment filesystem is read-only, the hosted serverless adapter performs zero SQLite disk writes; the frontend stores saved Perps and Spot snapshots in `window.localStorage` and explicitly displays **`BROWSER LOCAL STORAGE · THIS DEVICE ONLY · NOT CLOUD STORAGE`**.
- **Required Secrets:** None (`0` API keys, `0` database credentials, `0` wallet secrets). Optional rate-limit tuning variables are listed below.

---

## Read-Only API Endpoints

| Method & Path | Data Mode | Purpose |
|---|---|---|
| `GET /api/perps/markets` | **Live Read-Only (Phoenix)** | Lists active Phoenix perpetual markets (`max_leverage`, `taker_fee_bps`, `maintenance_bps_of_initial`, Solana slot, freshness). |
| `GET /api/perps/market/:symbol` | **Live Read-Only (Phoenix)** | Fetches live order book, mark price, bid/ask depth, funding rates, and risk parameters for one symbol (e.g. `SOL`, `BTC`, `ETH`, `JUP`, `RAY`). |
| `POST /api/perps/assessments` | **Live Read-Only (Phoenix)** | Runs hypothetical position exit walking, depth ladder, concentration, `0.25×–4×` sensitivity, 3 stress scenarios, and 5 resilience dimensions; optional `?save=1` saves locally in SQLite (or returns browser-storage metadata in stateless hosted mode). |
| `GET /api/perps/assessments` / `/:id` | **Local SQLite / Browser Storage** | Lists or retrieves saved perpetual exit snapshots in local SQLite mode (`LOCAL_SQLITE_SNAPSHOTS`); returns stateless metadata (`BROWSER_LOCAL_STORAGE_DEMO`) on Vercel. |
| `GET /api/assets` | **Offline Simulated (Spot)** | Supported v0.1 Spot pairs (`JUP`, `RAY`, `JitoSOL` → `USDC`), rejected tokens (`ORCA`), and simulated scenario profiles. |
| `POST /api/assessments` | **Offline Simulated (Spot)** | Runs offline deterministic Spot exit-sensitivity assessment and persists summary to bounded SQLite history. |
| `GET /api/assessments` / `/:id` | **Offline Simulated (Spot)** | Retrieves persisted local simulated Spot assessment history. |
| `GET /api/research/spike02d` | **Historical Archive (Dec 2026)** | Serves cached immutable read-only Technical Spike 02D empirical JUP & RAY observations. |
| `GET /api/health` | **Local Health** | Server readiness check (`127.0.0.1`). |

---

## Automated Verification & Demo Process

### Verified Test Suite
- `node --check public/app.js` — `0` syntax errors.
- `npm run typecheck` (`tsc --noEmit`) — `0` TypeScript errors.
- `npm test` (`vitest run`) — **`12 / 12` test files, `110 / 110` tests passing** (`10` Perps unit/API/security/stale/outage tests + `100` preserved Spot/Historical/Security/Phase 2/Phase 3B tests).
- Historical datasets — **`18 / 18`** Spike 01–02D files in `data/` preserved bit-for-bit unchanged.

### Two-Minute Live Demo Walkthrough
1. **Default Landing (`Perps Exit (Live)` at `/`):** Show live Phoenix `SOL` telemetry (`LIVE` badge, Solana slot, Bid/Ask depth balance bar, mark price, funding), executive VWAP/friction KPIs, `PRIMARY RISK` callout strip, `0.25×–4×` Size Sensitivity chart, Live Order Book, and Adverse Stress snapshot.
2. **Toggle `Short` & Scale Size (`$500k`):** Show closing liquidity switch between `Resting Bids (Sell)` and `Resting Asks (Buy)`, non-linear closing-cost growth, and directional adverse stress shocks (`±5% / ±12% / ±20%`).
3. **Market Explorer (`Markets` / `/` shortcut):** Search `JUP` across `115` live active Phoenix markets, inspect live spread/depth/funding on the right, and click **`Analyze an Exit on JUP →`** to contrast thinner Solana ecosystem liquidity against `SOL`.
4. **Traceable Resilience (`Exit Resilience`):** Show the 5 structured 4-lens dimension cards (`Observed`, `Why it matters`, `Evidence`, `Limitation`) with **`NO 0–100 SCORE`**.
5. **Save & Reassess (`Save Snapshot` → `Reassess & Compare` → `Saved`):** Save a snapshot (local SQLite locally, or explicitly disclosed browser `localStorage` on hosted Vercel), run the 7-metric change-detection diff, and briefly show the separated **Spot Exit (Simulated)** and **Historical Research (Spike 02D)** tabs.

---

## Optional Environment Variables

All environment variables are optional and strictly validated at startup (see [.env.example](./.env.example)):

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Localhost TCP port (`1–65535`). |
| `EXITIQ_MAX_STORED_ASSESSMENTS` | `250` | Maximum local SQLite rows retained (FIFO pruning). |
| `EXITIQ_RATE_LIMIT_WRITE_PER_IP` | `10` | Sliding-window `POST` limit per IP per 60 s. |
| `EXITIQ_RATE_LIMIT_WRITE_GLOBAL` | `60` | Global sliding-window `POST` limit per 60 s. |
| `EXITIQ_RATE_LIMIT_READ_PER_IP` | `60` | Sliding-window `GET`/`HEAD` `/api/*` limit per IP per 60 s. |
| `EXITIQ_RATE_LIMIT_READ_GLOBAL` | `300` | Global sliding-window `GET`/`HEAD` `/api/*` limit per 60 s. |
| `EXITIQ_RATE_LIMIT_MAX_TRACKED_IPS` | `1000` | Upper bound on tracked client-IP entries per limiter bucket. |

---

## Documentation & Evidence Index

- **Security Policy & Phoenix Allowlist:** [SECURITY.md](./SECURITY.md)
- **Perps Hackathon Implementation & Provenance:** [reports/PERPS_HACKATHON_IMPLEMENTATION.md](./reports/PERPS_HACKATHON_IMPLEMENTATION.md)
- **Live Phoenix Integration Evidence:** [reports/PHOENIX_INTEGRATION_EVIDENCE.md](./reports/PHOENIX_INTEGRATION_EVIDENCE.md)
- **Perps Acceptance & Verification:** [reports/PERPS_HACKATHON_ACCEPTANCE.md](./reports/PERPS_HACKATHON_ACCEPTANCE.md)
- **Perps Browser Acceptance & Demo Script:** [reports/PERPS_HACKATHON_BROWSER_ACCEPTANCE.md](./reports/PERPS_HACKATHON_BROWSER_ACCEPTANCE.md)
- **UI & Institutional Design Refinement Reports:**
  - [HACKATHON_UI_IMPLEMENTATION_REPORT.md](./HACKATHON_UI_IMPLEMENTATION_REPORT.md)
  - [FINAL_DESIGN_REFINEMENT_REPORT.md](./FINAL_DESIGN_REFINEMENT_REPORT.md)
- **Preserved Spot v0.1 & Empirical Research Archive (Spikes 01–02D):**
  - [reports/EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md](./reports/EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md)
  - [reports/TECHNICAL_SPIKE_02D_LIVE_RESULTS.md](./reports/TECHNICAL_SPIKE_02D_LIVE_RESULTS.md)
  - [reports/COMPETITIVE_LANDSCAPE.md](./reports/COMPETITIVE_LANDSCAPE.md)
  - [reports/SECURITY_READINESS_AUDIT.md](./reports/SECURITY_READINESS_AUDIT.md)
