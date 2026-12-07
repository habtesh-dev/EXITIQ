# EXITIQ v0.1 — User Acceptance Test (UAT) Plan

**Project:** EXITIQ — Independent Solana Exit-Risk & Liquidity Intelligence  
**Audit Phase:** Public Demo Readiness — Phase 1 (Strictly Offline Audit & Planning)  
**Date:** 2026-12-06  
**Target Build:** EXITIQ MVP v0.1 (Simulated Assessment Engine + Read-Only Historical Spike 02D Archive + SQLite History)  
**Companion Phase 1 Reports:**
- [PUBLIC_DEMO_READINESS_AUDIT.md](./PUBLIC_DEMO_READINESS_AUDIT.md)
- [SECURITY_READINESS_AUDIT.md](./SECURITY_READINESS_AUDIT.md)
- [PUBLIC_DEMO_BLOCKERS.md](./PUBLIC_DEMO_BLOCKERS.md)
- [MVP_IMPLEMENTATION_PROGRESS.md](./MVP_IMPLEMENTATION_PROGRESS.md)

---

## 1. Purpose & Exit Criteria

This User Acceptance Test (UAT) plan defines the mandatory human-verified browser, API, persistence, product-clarity, and security checks required before signing off EXITIQ v0.1 for:
1. **Controlled Localhost Demonstration** (Suites A–E, F1–F5, G), and
2. **Controlled Public Internet Demonstration** (All Suites A–G, including Post-Phase-2 Hardening cases `UAT-F06`, `UAT-F07`, and `UAT-D05` after Phase 2 blockers are resolved).

### Entry Prerequisites
- Node.js runtime **`>= 22.5.0`** (verified locally on `v25.9.0`; Node `20.x` is incompatible with `node:sqlite`).
- Automated baseline passes: `npm run typecheck` (`0` errors) and `npm test` (`91 / 91` passing or higher after Phase 2).
- Strictly offline environment or confirmed zero outbound HTTP/RPC/Pyth/wallet calls (verify DevTools **Network** tab shows only same-origin `127.0.0.1` / demo-host requests).
- Historical datasets (`data/quotes.*`, `data/spike02a_*`, `data/spike02b_*`, `data/spike02d_*`) checksummed / untouched before and after UAT.

---

## 2. Test Suites

### Suite A: Startup, Mode Boundaries & Health

| ID | Scenario | Steps | Expected Observable Result | Gate |
|---|---|---|---|---|
| **UAT-A01** | Local server startup & health check | Run `npm run mvp:start`; fetch `GET /api/health`. | Server binds `127.0.0.1:3000`; `GET /api/health` returns `200 OK` with `data_source_mode: "SIMULATED_MOCK_DATA"`, `live_api_enabled: false`, `execution_enabled: false`. | Local & Public |
| **UAT-A02** | Initial dashboard load & network boundary | Open `http://127.0.0.1:3000` with browser DevTools Network tab open. | Page loads cleanly with HTTP `200` on `/`, `/styles.css`, `/dashboard-utils.js`, `/app.js`, `/api/assets`, `/api/assessments`. Zero external requests, zero console errors, zero wallet prompts. | Local & Public |
| **UAT-A03** | Permanent simulated-data disclosure | Inspect header, top banner, badges, and footer on default workspace. | `SIMULATED MOCK DATA ONLY` amber banner, `SIMULATED MODE` badge, and `Zero Live Jupiter API · Zero Solana RPC · Zero Wallet / Signing / Execution` text are immediately visible above the fold. | Local & Public |
| **UAT-A04** | No unsupported claims check | Scan all visible text across Level 1, 2, 3 and Historical 02D view. | Zero `0–100` risk scores, zero `"Execution-verified evidence"` labels, zero guaranteed-fill or realized-slippage promises. | Local & Public |

### Suite B: Simulated Assessment Core Workflow

| ID | Scenario | Steps | Expected Observable Result | Gate |
|---|---|---|---|---|
| **UAT-B01** | Supported asset selection (`JUP`, `RAY`, `JitoSOL`) | Run one default simulated assessment for each of `JUP -> USDC`, `RAY -> USDC`, and `JitoSOL -> USDC`. | Each returns HTTP `201`, renders Level 1–3 cards, preserves `output_mint = USDC`, and shows non-empty simulated implied rates calibrated to repository baselines (`JUP ~0.18`, `RAY ~1.05`, `JitoSOL ~71`). | Local & Public |
| **UAT-B02** | Custom exact `BigInt` decimal inputs | Enter `12345.678901` for `JUP` (6 decimals) and run; then test invalid inputs (`0`, `-50`, `1.1234567` exceeding 6 decimals, `abc`). | Valid decimal succeeds with exact base units (`12345678901`); every invalid input is rejected cleanly with HTTP `400` and a visible user-facing error message without crashing the UI. | Local & Public |
| **UAT-B03** | Fail-closed custom mint rejection (`ORCA` & unknown mint) | Switch to custom mint entry, enter rejected `ORCA` mint (`orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE`) or random base58 string, and submit. | Backend returns HTTP `400` explaining that unverified/rejected assets (including `ORCA`) are blocked; no assessment is saved to SQLite. | Local & Public |
| **UAT-B04** | Four simulation regimes | Run assessments under each regime: `calm_mixed_meta_routing`, `pure_non_rfq_amm`, `single_maker_rfq_concentrated`, `high_churn_hybrid_stress`. | Each run completes deterministically, displays distinct routing/maker profiles matching the chosen regime, and updates `Simulated evidence level` (`Insufficient` / `Exploratory` / `Limited evidence`) accordingly. | Local & Public |
| **UAT-B05** | Three-level dashboard hierarchy | Toggle `All Levels`, `Level 1 · Overview`, `Level 2 · Evidence`, and `Level 3 · Technical Details`. | Only the selected level(s) are visible; Level 2 shows 8 evidence dimensions + filterable bracket table; Level 3 shows PRNG seed, isolated provider `priceImpact`, neutral Metis accounting note, full quote table (`R_pre`, `T`, `R_post`), and raw JSON. | Local & Public |
| **UAT-B06** | Extreme sensitivity dual-panel SVG chart | Run `high_churn_hybrid_stress` or large-position `RAY` / `JUP` assessment where target bps is far below null control. | Dual-panel chart renders Null Control and Target panels with independent scales, readable bps axis ticks, visible median/dispersion/sweep markers, `SIM` watermark, and zero overlapping or clipped labels. | Local & Public |
| **UAT-B07** | Interpretation guide usability | Expand `"How to interpret this assessment"` in Level 1. | Displays all 9 core concept definitions (brackets, null control, bps, strict matching, RFQ maker, hybrid quarantine, evidence levels, quote-only boundary) plus non-predictive interpretation example. | Local & Public |
| **UAT-B08** | Clipboard export stamping | Click `Copy Simulated Summary` and `Copy Simulated JSON`; paste both into a text editor. | Both outputs contain explicit `SIMULATED MOCK DATA ONLY — NOT LIVE JUPITER DATA` header/metadata, exact pair/size/seed, and zero claims of live market quotes or execution certainty. | Local & Public |

### Suite C: RFQ Concentration Intelligence & Router-Switching

| ID | Scenario | Steps | Expected Observable Result | Gate |
|---|---|---|---|---|
| **UAT-C01** | High single-maker RFQ concentration alert | Run `single_maker_rfq_concentrated` regime and inspect Level 2 **RFQ Concentration Intelligence**. | Displays `HIGH_SINGLE_MAKER_CONCENTRATION` (`>= 70%` share), top maker share %, reference-vs.-target maker overlap check, and `Pure AMM Depth Claim: BLOCKED`. | Local & Public |
| **UAT-C02** | Pure non-RFQ AMM regime gating | Run `pure_non_rfq_amm` regime (`sweeps >= 5`) and inspect RFQ Intelligence panel. | Shows `0%` RFQ concentration, strict `same_router_non_rfq` matches populated, and `Pure AMM Depth Claim` permitted only within simulated quote-only scope. | Local & Public |
| **UAT-C03** | Non-pooling & hybrid quarantine check | Run `high_churn_hybrid_stress` regime and inspect Population Separation cards + bracket table filter. | Strict matched non-RFQ, maker-stable RFQ, reference-stable target-switched diagnostic, and quarantined `aggregator+rfq` hybrids are counted and reported separately — never pooled into one median. | Local & Public |
| **UAT-C04** | Plain-language router-switching explanation | Inspect the router-switching matrix and narrative in `calm_mixed_meta_routing` and `single_maker_rfq_concentrated`. | Shows `Reference -> Target` transitions explicitly and explains in plain language why switching from an AMM aggregator reference to a private RFQ target prevents claiming pure AMM depth. | Local & Public |

### Suite D: Historical Technical Spike 02D Research Archive

| ID | Scenario | Steps | Expected Observable Result | Gate |
|---|---|---|---|---|
| **UAT-D01** | Archive load & non-live provenance | Click **Historical Research · Spike 02D (JUP & RAY)** workspace tab. | Loads `GET /api/research/spike02d` cleanly; displays blue `HISTORICAL EXPERIMENT ARCHIVE (2026-12-05 UTC) — NOT CURRENT LIVE MARKET QUOTES` banner, exact `run_id`, `prng_seed`, and UTC timestamps. | Local & Public |
| **UAT-D02** | Arm 1 (`JUP -> USDC`) verified numbers | Inspect Arm 1 cards, routing transition matrix, and tier table. | Displays `180 / 180` combined HTTP `200` (`90` per arm), `19 / 20` JUP targets routed to `FkaLnX`, `1 / 20` strict `same_router_non_rfq` (`250k JUP` S5 `-19.33 bps`), and sub-stratified diagnostic medians kept strictly separate from strict matches. | Local & Public |
| **UAT-D03** | Arm 2 (`RAY -> USDC`) switching & verified numbers | Switch to Arm 2 (`RAY -> USDC`) tab inside the Historical 02D workspace. | Displays `20 / 20` RAY targets routed to `FkaLnX` (`39 / 40` combined), `0 / 20` strict non-RFQ, and sub-stratified `metis -> jupiterz (FkaLnX)` medians (`10k RAY`: `-12.64 bps`, `n=9`; `50k RAY`: `-40.75 bps`, `n=9`). | Local & Public |
| **UAT-D04** | Historical vs. Simulated clarity check | Switch back and forth between Simulated Assessment and Historical Spike 02D tabs. | **Phase 1 Known Defect (`CLARITY-01`):** Currently the top amber `SIMULATED MOCK DATA ONLY` banner remains static on the Historical tab. **Pass Criterion (Post-Phase 2):** Top banner and mode badge dynamically switch between Simulated Mode and Historical Archive Mode, plus static `LIVE MARKET DATA: DISABLED (v0.1)` pill. | Public (Post-Phase 2) |
| **UAT-D05** | Archive fetch error recovery | Simulate a `500` or offline failure on `/api/research/spike02d` via DevTools Network throttling/blocking. | **Phase 1 Known Defect (`FUNC-01`):** Currently stays stuck on `"Loading read-only Historical Spike 02D archive…"`. **Pass Criterion (Post-Phase 2):** Shows an accessible error message and working Retry button. | Public (Post-Phase 2) |

### Suite E: SQLite Persistence, History & Dataset Isolation

| ID | Scenario | Steps | Expected Observable Result | Gate |
|---|---|---|---|---|
| **UAT-E01** | History persistence across restart | Run a simulated assessment, note its UUID, restart `npm run mvp:start`, and reload browser. | Assessment appears at top of **Previous Assessments** sidebar and loads identically on click. | Local & Public |
| **UAT-E02** | Pair filtering in history sidebar | Filter sidebar by `JUP -> USDC`, `RAY -> USDC`, `JitoSOL -> USDC`, and `All pairs`. | Sidebar displays only matching pair runs in newest-first order. | Local & Public |
| **UAT-E03** | Dynamic freshness aging | Wait 15+ seconds, reload a previously saved assessment via `GET /api/assessments/:id`. | `freshness.age_seconds` increments dynamically on read without mutating stored quote timestamps. | Local & Public |
| **UAT-E04** | Historical dataset immutability | Compare file sizes / modification timestamps of all `18` `data/quotes.*` and `data/spike02*` files before and after UAT. | Zero bytes modified, added, or deleted in historical research datasets; only `data/mvp/exitiq_mvp.sqlite` (plus WAL/SHM after Phase 2) changes. | Local & Public |

### Suite F: Security, Negative & Resilience Checks

| ID | Scenario | Steps | Expected Observable Result | Gate |
|---|---|---|---|---|
| **UAT-F01** | Blocked execution & wallet endpoints | Send `GET`/`POST` to `/execute`, `/build`, `/submit`, `/sign`, `/wallet`. | Every endpoint returns `HTTP 403` with explicit refusal JSON. | Local & Public |
| **UAT-F02** | Forbidden parameter injection | `POST /api/assessments` with extra body keys `taker`, `wallet`, `userPublicKey`, or `apiKey`. | Rejected with `HTTP 400` by `.strict()` Zod schema; zero DB rows inserted. | Local & Public |
| **UAT-F03** | Path traversal defense | Request `GET /..%2fpackage.json`, `GET /../data/spike02d_jup_quotes.json`, `GET /%00index.html`. | Returns `HTTP 400` or `404`; never leaks files outside `public/`. | Local & Public |
| **UAT-F04** | HTTP security headers & body limit | Inspect response headers on `/` and `/api/health`; send `> 64 KiB` JSON to `POST /api/assessments`. | Headers include `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, strict `script-src 'self'` CSP; oversized body returns `HTTP 413`. | Local & Public |
| **UAT-F05** | XSS payload escaping | Submit custom invalid mint or observe rendered DOM text for `<img src=x onerror=alert(1)>` payloads. | Payload rejected or safely HTML-escaped via `esc()`; zero script execution; CSP blocks inline scripts. | Local & Public |
| **UAT-F06** | Rate limiting & `Content-Type`/`Origin` enforcement | Burst `> 10` `POST /api/assessments` within 60 s from one IP; send cross-origin `text/plain` POST; test `HEAD /api/health`. | **Post-Phase 2 Gate:** Excess POSTs return `HTTP 429` + `Retry-After`; non-JSON or foreign-`Origin` POSTs return `415`/`403`; `HEAD /api/health` returns `200`; `500` errors never leak raw paths. | Public (Post-Phase 2) |
| **UAT-F07** | Archive caching & SQLite FIFO cap | Call `GET /api/research/spike02d` 20 times consecutively; insert past configured SQLite retention cap. | **Post-Phase 2 Gate:** Archive responses serve from immutable memory cache (single startup read, low ms latency); SQLite stays bounded in `WAL` mode and prunes oldest rows cleanly. | Public (Post-Phase 2) |

### Suite G: Responsive Layout & Visual Inspection

| ID | Viewport | Checks | Expected Observable Result | Gate |
|---|---|---|---|---|
| **UAT-G01** | Desktop (`1440 × 900`) | Inspect Simulated Level 1–3 & Historical 02D Arm 1/2. | Two-column workspace cleanly aligned; SVG charts crisp; tables horizontally scrollable without breaking page frame. | Local & Public |
| **UAT-G02** | Tablet (`768 × 1024`) | Inspect sidebar stacking, regime selector, charts, and banners. | No overlapping badges, clipped text, or unreachable controls. | Local & Public |
| **UAT-G03** | Mobile (`390 × 844`) | Inspect form submission, dual-panel SVG chart, and Historical 02D tabs. | Single-column flow readable without horizontal page overflow; banners wrap cleanly. | Local & Public |

---

## 3. Epistemic Assessment

### Verified Facts
- All server-side API validation, SQLite persistence, exact `BigInt` math, RFQ Concentration Intelligence, Historical Spike 02D archive math, path-traversal defense, `403` execution blocks, and SVG/summary formatter edge cases (`UAT-B01`–`B04`, `B06`, `B08`, `C01`–`C03`, `D01`–`D03`, `E01`–`E03`, `F01`–`F04`) already have automated regression coverage across `91 / 91` passing Vitest tests.
- Interactive real-browser visual inspection (`Suite G`) and interactive click-through (`UAT-A02`, `UAT-B05`, `UAT-B07`, `UAT-D04`, `UAT-D05`) have **not** yet been executed by a live Chrome browser on this host because Chrome remote debugging (`DevToolsActivePort`) is disabled (`ENOENT`).

### Potential Risks
- **Unverified Live Browser Rendering:** Without executing Suite G in a real browser (Chrome/Firefox/Safari), subtle CSS wrapping, font fallback, or SVG text-clipping defects on mobile (`390 px`) or narrow tablet viewports could remain undetected.
- **False Pass on `CLARITY-01` and `FUNC-01`:** Reviewers testing only the happy path on Simulated Mode would miss the top-banner contradiction on Historical Spike 02D (`UAT-D04`) and the stuck loading banner on fetch failure (`UAT-D05`).

### Missing Functionality
- Automated headless browser E2E test suite (e.g., Playwright or Chrome DevTools Protocol harness) to verify Suites A–G and capture responsive screenshots reproducibly.
- Phase 2 hardening controls required to pass `UAT-D04`, `UAT-D05`, `UAT-F06`, and `UAT-F07`.

### Recommendations
1. Execute Suites A–E, `UAT-F01`–`F05`, and Suite G manually in a local desktop/mobile browser immediately after completing **Phase 2 (Offline Public-Demo Hardening)**.
2. Require **100% PASS** on all `Public` gate rows (`UAT-A01` through `UAT-G03`) and sign-off by the project lead before placing EXITIQ v0.1 behind any public URL or reverse proxy.
3. Archive a short UAT execution log (date, browser version, pass/fail per ID, screenshots) in `reports/` as the release sign-off record.
