# EXITIQ — Independent Exit-Risk Intelligence for Solana

> **Know your exit before you need it.**

- **Live Production Demo:** [https://exitiq-alpha.vercel.app](https://exitiq-alpha.vercel.app)
- **GitHub Repository:** [https://github.com/habtesh-dev/EXITIQ](https://github.com/habtesh-dev/EXITIQ)
- **Operating Posture:** Strictly **read-only** — zero wallet connection, zero private keys, zero transaction signing, and zero trade execution.

**EXITIQ** is an independent, position-specific exit-risk and liquidity-resilience intelligence platform for Solana perpetual markets, alongside clearly separated offline Spot simulation and archived historical empirical research modules.

Built for active perpetual traders, DeFi funds, vaults, and market-risk analysts, EXITIQ answers one operational question that price charts, TVL totals, and execution terminals leave unanswered:

> *"If I need to close this exact perpetual position right now — Long or Short, at this notional size and leverage — how much resting closing liquidity is actually visible, what could closing cost, how concentrated is the book, and how does exit resilience degrade under adverse market stress?"*

---

## 1. Module & Data-Mode Separation

EXITIQ strictly separates three distinct operating modes in both code and UI so live market data is never confused with simulated or archived data:

| Module / View | Data Mode | Live Network Calls | Dimensions Model | Persistence Scope |
|---|---|---|---|---|
| **Perps Exit (Live)** & **Markets** (`/`, `/?view=markets`) | **Live Read-Only Phoenix Perpetuals REST API** (`https://perp-api.phoenix.trade`) | Yes — 7 allowlisted HTTPS `GET` endpoints (dynamically discovered active markets) | **5 Exit Resilience Dimensions** (no 0–100 score) | Dual-mode: local SQLite (`npm run mvp:start`) or browser `localStorage` on Vercel |
| **Spot Exit** (`/?view=assessment`) | **Offline Deterministic Simulator** (`SIMULATED_MOCK_DATA`) | None (`0` live Jupiter, RPC, or Pyth calls) | **8 Evidence-Quality Dimensions** (no 0–100 score) | Dual-mode: local SQLite locally or browser `localStorage` on Vercel |
| **Historical Research** (`/?view=historical`) | **Immutable Historical Archive** (`HISTORICAL_EXPERIMENT_ARCHIVE`, `2026-12-05 UTC`) | None (loaded from immutable `data/spike02d_*.json`) | Empirical `Spike 02D` (`180/180` HTTP `200`, `39/40` `FkaLnX`) | Read-only immutable JSON/CSV datasets |

---

## 2. Architecture Overview

```text
Browser UI (public/index.html, public/app.js, public/styles.css)
  ├── Perps Exit (Live) & Markets  ──►  /api/perps/*
  ├── Saved & Reassess Diffs       ──►  Local SQLite (localhost) OR window.localStorage (Vercel)
  ├── Spot Exit (Simulated v0.1)   ──►  /api/assets, /api/assessments (offline deterministic mock)
  └── Historical Spike 02D Archive ──►  /api/research/spike02d (cached immutable JSON)
                │
                ▼
Hardened Read-Only HTTP Router (src/mvp/server.ts)
  ├── Local Entrypoint:  src/mvp/start-server.ts (127.0.0.1 + WAL SQLite data/mvp/exitiq_mvp.sqlite)
  └── Hosted Entrypoint: api/[...route].ts + vercel.json (Vercel Node 22 stateless, zero disk writes)
                │
                ├──► PhoenixPerpsClient (src/perps/phoenix-client.ts)
                │      • Allowlisted HTTPS GET only (7 routes, C-1 query-safe) → https://perp-api.phoenix.trade
                │      • Strict Zod schemas (src/perps/phoenix.schema.ts), 3xx refused, 2 MiB cap
                │      • Explicit LIVE / CACHED / STALE CACHE / UNAVAILABLE state machine + non-fatal optional feeds (stats, fills, RWA calendar)
                │
                ├──► Recent Fills Analyzer (src/perps/fills-analyzer.ts)
                │      • Bounded limit=200 sample summarized to < 3 KB (no raw fills persisted)
                │      • Segregates PlaceMarketOrder, UncrossCrank, LiquidateViaMarketOrder & unknown instructions
                │      • Empirical direction inference with fail-closed unavailable/unknown states
                │
                ├──► Deterministic Perps Exit Engine (src/perps/exit-engine.ts)
                │      • Long → Bids ↓ | Short → Asks ↑ book walk, 4-component cost attribution, depth ladder,
                │        Top-1/3/5 concentration, uniform 1-tick grid detection, 0.25×–4× size curve,
                │        3 stress shocks, illustrative single-position liquidation & optional M4 stats/fills context
                │
                └──► Preserved Offline Spot & Spike 02D Modules
                       • src/mvp/simulator.ts, assessment-service.ts, rfq-intelligence.ts, historical-02d.ts
```

### Dual-Mode Persistence Design
- **Local Development (`npm run mvp:start`):** Persists saved Perps and simulated Spot snapshots in WAL-mode SQLite (`data/mvp/exitiq_mvp.sqlite`, bounded FIFO cap `250` rows, isolated from immutable Spike 01–02D datasets in `data/`).
- **Hosted Vercel Production (`https://exitiq-alpha.vercel.app`):** Runs `api/[...route].ts` in explicit stateless mode (`storageMode: "stateless"`, zero disk writes on Vercel's read-only filesystem). Saved Perps and Spot snapshots persist strictly in the visitor's browser `window.localStorage` with the visible disclosure: **`BROWSER LOCAL STORAGE · THIS DEVICE ONLY · NOT CLOUD STORAGE`**.

---

## 3. Live Phoenix Perpetuals Integration

EXITIQ connects **read-only** to the **Phoenix Perpetuals Public REST API** (`https://perp-api.phoenix.trade`) — requiring **zero API keys, zero wallet connection, and zero execution endpoints**.

### Allowlisted Upstream Endpoints (`src/perps/phoenix-client.ts`)
Every outbound request is gated by `assertReadOnlyPhoenixEndpoint(path)` (pre-parse path validation and canonical `URL` construction) and `createDefaultIPv4Transport()` (direct `URL`-object verification, HTTPS `GET` only, hostname allowlist, exact path regex and query allowlist, `3xx` redirect refusal, `2 MiB` response ceiling, `8s` timeout, execution/account/traversal blocklist):

| Upstream Endpoint | Purpose | Optional / Core | Cache TTL |
|---|---|---|---:|
| `GET /v1/view/exchange/markets` | Dynamic active market catalog, `maxLeverage`, leverage tiers, market-wide OI caps, `takerFee`, `tickSize`, `riskFactors.maintenanceBps`, `fundingIntervalSeconds` | Core | `60s` |
| `GET /v1/view/orderbook/{symbol}` | Slot-anchored CLOB resting `[price, baseSize]` Bids and Asks | Core | `5s` |
| `GET /v1/market/{symbol}/mark-price` | Slot-anchored mark price (`markPrice.price`, `markPrice.slot`) | Core | `5s` |
| `GET /v1/funding/{symbol}/rates` | Per-symbol hourly funding history (excludes oversized `2.42 MB` `/v1/funding/overview`) | Optional (non-fatal) | `30s` |
| `GET /v1/market/{symbol}/stats/latest` | Live market statistics: mark price, oracle price, previous-day mark price, human-unit open interest, 24-hour USD/base volume, and current/8-hour/annualized funding rates | Optional (non-fatal) | `15s` |
| `GET /v1/trades/{symbol}/fills?limit=200` | Bounded latest-200 fills sample summarized into observed historical fill context (`< 3 KB`; exact `limit=200` query only) | Optional (non-fatal) | `15s` |
| `GET /v1/market/{symbol}/next-market-calendar-transition` | Read-only RWA market-session transition context (`open` / `afterHours` and optional UTC transition; query-free, gated by raw `metadata.calendar` / non-crypto `assetClass`; `calendarUri` never followed) | Optional (non-fatal) | `60s` |

### Optional Live Market Statistics, Observed Recent Fills & Market-Session Disclosure (M4 / M5)
- **Informational RWA Market-Session Disclosure (Read-Only, Non-Fatal):** For markets with configured calendar metadata or explicit non-crypto asset classes, EXITIQ displays read-only session context (`OPEN`, `AFTER-HOURS`, `STALE`, or `UNAVAILABLE`) and the next scheduled UTC transition only when a valid timestamp is available. Session context is strictly informational — it does not execute trades and does not alter core order-book, friction, margin, stress, or liquidation calculations. Missing calendar metadata or HTTP `404` is never interpreted as a 24/7 or open market; stale cached session state is clearly disclosed as stale and never labeled live; calendar metadata is treated as untrusted external data and `calendarUri` links are never followed, fetched, persisted, or displayed.
- **Optional Market Statistics (Separate from Core Exit Calculations):** Displays mark price, oracle price, previous-day mark price, open interest in human-readable base units (never scaled by `baseLotsDecimals`), 24-hour USD and base volume, current/8-hour/annualized funding rates, and position-relative / market-wide OI utilization and headroom context. Missing, `null`, or invalid numeric fields render as `Unavailable` (never fabricated zeros) and never modify core order-book exit calculations.
- **Observed Recent Fills Context (Bounded Sample, Non-Predictive):** Summarizes the latest `limit=200` fills into a compact `< 3,072`-byte summary (raw fill arrays are intentionally excluded from API responses, UI rendering, SQLite, and browser `localStorage`). Segregates `PlaceMarketOrder`, `UncrossCrank`, `LiquidateViaMarketOrder`, and unknown/other instruction types, reports up to 5 bounded `top_recent_sweeps`, and frames all numbers strictly as **observed historical activity** — never a complete trade history, liquidity prediction, or execution guarantee.
- **Limits of Empirical Direction Inference:** Phoenix's published OpenAPI does not formally guarantee `baseQty`/`quoteQty` sign conventions on `/v1/trades/{symbol}/fills`. Taker-side classification (`direction_inference_status: "EMPIRICAL_OPPOSITE_SIGN_INFERENCE"`) is explicitly disclosed as empirical and unverified. When signs are ambiguous or unverified (`UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION` or `NONE`), directional counts, sweep `taker_side`, `touch_price`, and `intra_tx_sweep_bps` fail closed to `Unavailable` / `Unknown` rather than `0` or a fabricated direction.
- **Freshness & Optional-Feed Behavior:** Core snapshots and optional feeds explicitly distinguish `LIVE`, `CACHED` (`from_cache: true`), `STALE CACHE` (with visible warning banners — stale data is never labeled live), and `UNAVAILABLE`. If `/stats/latest` or `/fills?limit=200` fails or times out, EXITIQ surfaces an explicit `UNAVAILABLE` notice for that panel while keeping core order-book exit assessments fully operational.

### Why EXITIQ Matters for Solana Perpetuals
Solana CLOB perpetuals like Phoenix publish transparent, slot-anchored resting order books, yet actual closing friction diverges sharply across markets, sizes, and directions. In independent live production verification (`2026-12-08T14:01:25Z` on `https://exitiq-alpha.vercel.app`, `0`-delta verified against raw order books):
- Closing a `$100,000` `SOL` Long (`Slot #479018020`) incurred **`6.87 bps`** total friction (VWAP `$59.714858`), while an identical `$100,000` `SOL` Short at the same slot incurred **`8.41 bps`** (VWAP `$59.764336`).
- Closing an identical `$100,000` `JUP` Long (`Slot #479018028`) incurred **`60.26 bps`** (VWAP `$0.197418`) — **`8.77×`** the closing friction of `SOL` Long at that moment.

---

## 4. Deterministic Calculation Methodology (`src/perps/exit-engine.ts`)

All Perps calculations are **100% deterministic TypeScript mathematics** — no AI/ML black box, no price forecasting, and no synthetic 0–100 risk scores.

1. **Closing-Side Selection & Book Walk (`walkOrderBookForClose`):**
   - Implied base size: $\text{base\_size} = \text{notional\_usd} / \text{mark\_price}$.
   - **Long** exits walk resting **Bids** descending (`SELL_INTO_BIDS`); **Short** exits walk resting **Asks** ascending (`BUY_FROM_ASKS`), taking $\min(\text{remaining}, \text{size}_i)$ per price level until filled or visible levels are exhausted.
   - $\text{VWAP} = \frac{\sum (\text{fill}_i \times \text{price}_i)}{\text{filled\_base}}$, $\text{coverage\_pct} = \min\!\left(100,\ \frac{\text{filled\_base}}{\text{target\_base}} \times 100\right)$.
2. **Estimated Exit Friction:**
   - Adverse close cost vs. mid-price:
     - Long: $\frac{\text{mid} - \text{VWAP}}{\text{mid}} \times 10{,}000\text{ bps}$
     - Short: $\frac{\text{VWAP} - \text{mid}}{\text{mid}} \times 10{,}000\text{ bps}$
   - Verified taker fee: $\text{taker\_fee\_bps} = \text{takerFee} \times 10{,}000$ (e.g., `3.5 bps` on `SOL` and `JUP`); $\text{taker\_fee\_usd} = \text{filled\_usd} \times \text{takerFee}$.
   - Total estimated exit friction: $\text{close\_cost\_vs\_mid\_bps} + \text{taker\_fee\_bps}$ (and corresponding USD sum).
3. **Visible Depth Ladder & Level Concentration:**
   - Cumulative closing-side USD depth within `10`, `25`, `50`, `100`, and `250 bps` from mid-price plus full visible closing book.
   - Top-1, Top-3, and Top-5 resting price-level concentration (`%` of total visible closing depth), classified deterministically into `THIN_BOOK` (`< 5` levels or total depth `< targetNotional`), `HIGH_TOP_LEVEL_CONCENTRATION` (`top1 >= 35%` or `top3 >= 65%`), `MODERATE_CONCENTRATION` (`top3 >= 40%`), or `DISPERSED_BOOK`.
4. **Position-Size Sensitivity (`0.25×` – `4×`):**
   - Re-runs `walkOrderBookForClose()` on the exact same slot snapshot across `0.25×`, `0.5×`, `1×`, `2×`, and `4×` notional.
5. **Adverse-Market Stress Testing (3 Explicit Hypothetical Scenarios):**
   - Applies simultaneous directional mark/book price shocks and visible depth haircuts:
     - **Mild Adverse Move:** `-5%` (Long) / `+5%` (Short) price shock + `-25%` visible depth haircut
     - **Sharp Volatility Shock:** `-12%` (Long) / `+12%` (Short) price shock + `-50%` visible depth haircut
     - **Severe Liquidity Crunch:** `-20%` (Long) / `+20%` (Short) price shock + `-75%` visible depth haircut
   - Illustrative single-position maintenance margin rate: $\text{MMR} = \frac{1}{\text{maxLeverage}} \times \frac{\text{maintenanceBps}}{10{,}000}$, assuming 100% USDC collateral, zero other positions, and zero unsettled funding.
6. **Five Traceable Perps Exit Resilience Dimensions:**
   - `Visible Closing Book Coverage`, `Estimated Close Cost`, `Order-Book Level Concentration`, `Size Sensitivity & Stress Fragility`, and `Data Freshness & Provenance` — presented with explicit Observed, Why it matters, Evidence (Solana slot), and Limitation lenses.

---

## 5. Hackathon Contribution Statement (Provenance Disclosure)

EXITIQ builds on a preserved pre-existing offline Spot research MVP. For full transparency:

| Layer | Provenance | Contents |
|---|---|---|
| **Built for This Hackathon (Live Phoenix Perps, Institutional UI & Vercel Hosted Demo)** | **Built during hackathon** | Live read-only Phoenix Perpetuals REST client (`src/perps/phoenix-client.ts`), live-verified Zod schemas (`src/perps/phoenix.schema.ts`), deterministic Long/Short book-walk, sensitivity & adverse stress engine (`src/perps/exit-engine.ts`), read-only `/api/perps/*` routes and SQLite/stateless dual-mode adapter (`src/mvp/server.ts`, `api/[...route].ts`, `vercel.json`), flagship `Perps Exit (Live)`, `Markets`, `Saved` + 7-metric `Reassess & Compare` UI (`public/index.html`, `public/styles.css`, `public/app.js`), browser `localStorage` hosted persistence disclosures, and `16` new Perps & Vercel deployment tests (`tests/perps.test.ts`, `tests/vercel-deployment.test.ts`). |
| **Pre-Existing Foundation (Preserved Untouched)** | **Built prior to hackathon** | Offline deterministic Spot Exit simulator (`JUP`, `RAY`, `JitoSOL` → `USDC` in `src/mvp/simulator.ts`, `assessment-service.ts`, `database.ts`, `rfq-intelligence.ts`), immutable Historical Research Archive from Technical Spikes 01–02D (`18` datasets in `data/`, `39/40` `FkaLnX` finding), Phase 2 & 3B HTTP/SQLite security hardening, SVG/ICO brand assets, and `100` pre-existing automated tests. |

---

## 6. Requirements, Setup & Local Verification

### Prerequisites
- **Node.js `>= 22.5.0`** (required for built-in `node:sqlite`; verified on Node `v25.9.0`).
- **Single runtime dependency:** `zod` (HTTP/HTTPS, SQLite, zlib, and crypto use Node.js built-ins).
- **Zero API keys required** to run live read-only Phoenix Perps, offline Spot simulations, or Historical Research.

### Install, Test & Run Locally
```bash
npm install
npm run typecheck
npm run build
npm test
npm run mvp:start
```

Open **`http://127.0.0.1:3000`** in Chrome or any modern browser.

### Optional Environment Variables
All environment variables are optional and validated at startup (see [.env.example](./.env.example); never commit `.env` or real keys):

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Localhost TCP port (`1–65535`). |
| `EXITIQ_MAX_STORED_ASSESSMENTS` | `250` | Maximum local SQLite rows retained (FIFO pruning). |
| `EXITIQ_RATE_LIMIT_WRITE_PER_IP` | `10` | Sliding-window `POST` limit per IP per `60s`. |
| `EXITIQ_RATE_LIMIT_WRITE_GLOBAL` | `60` | Global sliding-window `POST` limit per `60s`. |
| `EXITIQ_RATE_LIMIT_READ_PER_IP` | `60` | Sliding-window `GET`/`HEAD` `/api/*` limit per IP per `60s`. |
| `EXITIQ_RATE_LIMIT_READ_GLOBAL` | `300` | Global sliding-window `GET`/`HEAD` `/api/*` limit per `60s`. |
| `EXITIQ_RATE_LIMIT_MAX_TRACKED_IPS` | `1000` | Upper bound on tracked client-IP entries per limiter bucket. |

### Latest Verified Automated Test & Build Status
Run the full sequential verification suite:
- `npm run typecheck` (`tsc --noEmit`) — TypeScript strict typecheck.
- `npm run build` (`tsc`) — Production compilation.
- `node --check public/app.js` & `node --check public/dashboard-utils.js` — Frontend syntax validation.
- `npm test` (`vitest run`) — Covers deterministic Phoenix order-book walking, M1–M3 coverage/collateral/cost-attribution/grid/liquidation math, M4 C-1 query-safe transport, market statistics, bounded recent-fills analysis, empirical direction-inference fail-closed rules, security headers/XSS escaping, frontend DOM rendering & async response ordering, Vercel stateless/proxy handling, and preserved Spot & Historical Spike 02D suites.
- Historical datasets — **`18 / 18`** Spike 01–02D files in `data/` preserved bit-for-bit unchanged.

---

## 7. Read-Only API Endpoints

| Method & Path | Data Mode | Purpose & Notes |
|---|---|---|
| `GET /api/perps/markets` | **Live Read-Only (Phoenix)** | Lists active Phoenix perpetual markets (`max_leverage`, `taker_fee_bps`, `maintenance_bps_of_initial`, Solana slot, freshness). |
| `GET /api/perps/market/:symbol` | **Live Read-Only (Phoenix)** | Fetches live order book, mark price, bid/ask depth, funding rates, risk parameters, and optional M4 `market_stats` + compact `recent_fills` summaries for one symbol (returns `400` on invalid format, `404` if unknown, `503` on cold-cache core outage). |
| `POST /api/perps/assessments` | **Live Read-Only (Phoenix)** | Runs hypothetical Long/Short book walk, 4-component cost attribution, depth ladder, concentration, uniform 1-tick grid detection, `0.25×–4×` sensitivity, 3 stress scenarios, illustrative single-position liquidation, 5 resilience dimensions, and optional `market_stats_context` / `recent_fills_context`. Rejects unknown fields (`400`), non-JSON (`415`), >64 KiB bodies (`413`), and foreign origins (`403`). |
| `POST /api/perps/assessments/:id/save` | **Exact-Slot Persistence** | Persists an already-computed assessment from the bounded server cache to local SQLite without re-fetching Phoenix or shifting Solana slots (returns `409` with `BROWSER_LOCAL_STORAGE_DEMO` in stateless Vercel mode). |
| `GET /api/perps/assessments` / `/:id` | **Local SQLite / Stateless Meta** | Lists or retrieves saved Perps snapshots locally (`LOCAL_SQLITE_SNAPSHOTS`); returns stateless browser-storage metadata (`BROWSER_LOCAL_STORAGE_DEMO`) on Vercel. |
| `GET /api/assets` | **Offline Simulated (Spot)** | Supported v0.1 Spot pairs (`JUP`, `RAY`, `JitoSOL` → `USDC`), rejected tokens (`ORCA`), and simulated scenario profiles. |
| `POST /api/assessments` | **Offline Simulated (Spot)** | Runs offline deterministic Spot exit-sensitivity assessment (persists to SQLite locally or returns browser-storage metadata on Vercel). |
| `GET /api/assessments` / `/:id` | **Offline Simulated (Spot)** | Retrieves persisted local simulated Spot history locally or returns stateless browser-storage metadata on Vercel. |
| `GET /api/research/spike02d` | **Historical Archive (`2026-12-05`)** | Serves cached immutable read-only Technical Spike 02D empirical `JUP` & `RAY` observations (`180` quotes). |
| `GET /api/health` | **Dual-Mode Readiness** | Reports `status: "ok"`, `perps_live_api_enabled: true`, backward-compatible Spot v0.1 fields (`live_api_enabled: false`, `is_simulated: true`), `wallet_enabled: false`, `execution_enabled: false`, `storage_mode`, and `storage.disclosure`. |

All execution-like routes (`/execute`, `/build`, `/submit`, `/sign`, `/wallet`) are hard-blocked with **`HTTP 403`**.

---

## 8. Explicit Boundaries, Limitations & Non-Claims

- **Strictly Read-Only Analytics — Zero Execution:** EXITIQ is a pre-trade analytical tool, not an execution venue or order router. It never connects wallets, accesses private keys, builds/signs transactions, or submits orders.
- **Displayed Order-Book Depth & Recent Fills ≠ Guaranteed Execution or Liquidity Prediction:** Resting Phoenix order-book levels are point-in-time read-only snapshots, and recent fills are bounded (`limit=200`) historical observations — not complete market history, not liquidity forecasts, and not guaranteed fills. Orders can be cancelled, modified, or repriced before execution; real fills also face queue priority, latency, MEV, and sudden liquidity withdrawal.
- **Empirical Fill-Direction Interpretation Is Not Guaranteed by Phoenix's OpenAPI:** Because Phoenix's documented OpenAPI does not formally guarantee `baseQty`/`quoteQty` sign conventions, inferred taker direction on recent fills is empirical and labeled unverified. Ambiguous or unverified samples display `Unavailable` / `Unknown` rather than `0` or a guessed direction.
- **Optional Feeds & Market-Session Context Fail Closed Independently:** Live market statistics (`/stats/latest`), recent fills (`/fills?limit=200`), and RWA market-calendar transitions (`/next-market-calendar-transition`) are optional informational context kept separate from core exit-risk calculations. Unavailable or invalid figures display as `Unavailable` (never fabricated zeros), stale cached data displays explicit stale-cache warnings and is never labeled live, no 24/7 or open-market claim is inferred from missing calendar metadata or HTTP `404`, and `calendarUri` targets are never followed or displayed.
- **Live Public REST API vs. Direct Solana RPC:** Live perpetual data comes from Phoenix's slot-stamped public REST API (`perp-api.phoenix.trade`), not direct raw Solana validator RPC account ingestion, WebSockets, or Geyser feeds.
- **Illustrative Single-Position Margin ≠ Official Phoenix Liquidation Price:** Official Phoenix liquidations depend on unified cross-margin Account Health across all positions, collateral haircuts, unsettled funding, and open orders. EXITIQ's stress margin figure is an illustrative single-position estimate only.
- **Stress Scenarios Are Hypothetical:** Explicit adverse price moves (`±5%`, `±12%`, `±20%`) and depth haircuts (`-25%`, `-50%`, `-75%`) are analytical stress tests, not market predictions.
- **Single-Venue Live Scope Today:** Live perpetuals coverage currently supports **Phoenix Perpetuals** only. Spot Exit is offline simulated (`SIMULATED_MOCK_DATA`), and Historical Research is an immutable `2026-12-05 UTC` archive.
- **No Cloud Accounts or Continuous Monitoring:** Snapshots persist locally in SQLite (localhost) or browser `localStorage` (hosted Vercel — this device only, not cloud storage). `Reassess & Compare` is strictly on-demand.

---

## 9. Proposed Future Roadmap & Business Model *(Future Vision — Not Yet Implemented)*

*Everything in this section is proposed future work and is **not** implemented in the current hackathon release.*

### Proposed Technical Roadmap
1. **Multi-Venue Solana Perpetuals Coverage:** Add read-only adapters for additional Solana perpetual venues (e.g., Drift, Jupiter Perps) to enable side-by-side cross-venue exit cost and liquidity comparison.
2. **Direct On-Chain Solana RPC & Spot Liquidity Ingestion:** Ingest live on-chain CLOB and AMM/CLMM reserves directly via Solana RPC so Spot Exit transitions from offline simulation to live multi-pool depth analysis.
3. **Longitudinal Liquidity Regime Analytics:** Archive slot-level depth, concentration, and spread telemetry across volatility events to benchmark normal vs. stressed exit regimes.
4. **Read-Only Risk API & Alerts:** Expose authenticated read-only exit-risk APIs and webhook alerts for vaults, DAO treasuries, and trading desks.

### Proposed Business Model *(Pre-Commercial — Zero Current Revenue)*
- **Free Tier (Public Good / Trader Adoption):** Free read-only web workbench for individual Solana perpetual traders checking pre-trade exit friction and stress fragility.
- **Pro / Desk API Tier (Future):** Usage-based read-only API for multi-venue exit-cost estimation, concentration telemetry, and pre-trade risk checks integrated into trading bots, vaults, and treasury dashboards.
- **Institutional / Protocol Risk Reports (Future):** Custom liquidity-resilience monitoring and stress-testing feeds for Solana DeFi protocols, market makers, and risk committees.

---

## 10. Two-Minute Live Demo Walkthrough

1. **Default Landing (`https://exitiq-alpha.vercel.app`):** Show live Phoenix `SOL` telemetry (`LIVE`, Solana slot, Bid/Ask depth balance bar, mark price, funding), VWAP & friction KPIs, `PRIMARY RISK` callout, `0.25×–4×` Size Sensitivity chart, Live Order Book, and Adverse Stress snapshot.
2. **Switch Direction & Scale Size:** Toggle `Short` and scale notional (`$100k` → `$500k`) to show closing liquidity switching between `Resting Bids (Sell)` and `Resting Asks (Buy)`, non-linear closing-cost growth, and directional adverse stress (`-12%` Long vs. `+12%` Short).
3. **Market Explorer (`Markets`):** Search `JUP` across dynamically loaded active Phoenix markets, inspect live spread/depth/funding/optional market stats & recent fills, and click **`Analyze an Exit on JUP →`** to contrast thinner ecosystem liquidity against `SOL`.
4. **Traceable Resilience (`Exit Resilience`):** Show all 5 structured dimension cards (`Observed`, `Why it matters`, `Evidence`, `Limitation`) with **`NO 0–100 SCORE`**.
5. **Save & Reassess (`Save Snapshot` → `Reassess & Compare` → `Saved`):** Save to explicitly disclosed browser `localStorage` (`BROWSER LOCAL STORAGE · THIS DEVICE ONLY · NOT CLOUD STORAGE`), run the 7-metric change-detection diff, and briefly highlight the separated **Spot Exit (Simulated)** and **Historical Research (Spike 02D)** tabs.

---

## 11. Third-Party Attribution, Security & Documentation Index

- **Third-Party Data & Runtime Attribution:** Live perpetual market, order-book, mark-price, and funding data is queried read-only from the public **Phoenix Perpetuals REST API** (`https://perp-api.phoenix.trade`). Runtime schema validation uses **Zod** (MIT License). Archived Spike 01–02D datasets record empirical public quote observations from Jupiter endpoints on `2026-12-05 UTC`.
- **Security Policy & Dual-Mode Controls:** [SECURITY.md](./SECURITY.md)
- **Live Phoenix Integration Evidence:** [reports/PHOENIX_INTEGRATION_EVIDENCE.md](./reports/PHOENIX_INTEGRATION_EVIDENCE.md)
- **Perps Hackathon Implementation & Provenance:** [reports/PERPS_HACKATHON_IMPLEMENTATION.md](./reports/PERPS_HACKATHON_IMPLEMENTATION.md)
- **Perps Acceptance & Verification:** [reports/PERPS_HACKATHON_ACCEPTANCE.md](./reports/PERPS_HACKATHON_ACCEPTANCE.md)
- **Preserved Spot v0.1 & Empirical Research Archive (Spikes 01–02D):**
  - [reports/EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md](./reports/EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md)
  - [reports/TECHNICAL_SPIKE_02D_LIVE_RESULTS.md](./reports/TECHNICAL_SPIKE_02D_LIVE_RESULTS.md)
  - [reports/COMPETITIVE_LANDSCAPE.md](./reports/COMPETITIVE_LANDSCAPE.md)
  - [reports/SECURITY_READINESS_AUDIT.md](./reports/SECURITY_READINESS_AUDIT.md)
