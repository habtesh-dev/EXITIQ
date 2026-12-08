# EXITIQ Pitch Deck Source Pack — Claim Validation Ledger

**File:** `pitch-deck-source-pack/SOURCE_PACK_VALIDATION.md`  
**Validation Date (UTC):** `2026-12-08T14:02:00Z`  
**Live Production URL:** `https://exitiq-alpha.vercel.app`  
**GitHub Repository:** `https://github.com/habtesh-dev/EXITIQ`  
**Purpose:** Audit every factual claim in `pitch-deck-source-pack/` against the actual codebase, live verification logs, automated tests, and immutable archives so Google NotebookLM and deck authors include **only accurate, properly labeled claims** and exclude **all prohibited or unsupported claims**.

---

## 1. Category A — Verified Live & Codebase Claims (Safe to Use Directly in Pitch Deck)

| Claim | Verification Status | Exact Source / Evidence |
|---|:---:|---|
| EXITIQ integrates live read-only Phoenix Perpetuals public REST API (`https://perp-api.phoenix.trade`) covering `115` active perpetual markets (`56` active crypto). | **VERIFIED LIVE** | `src/perps/phoenix-client.ts`, `LIVE_DATA_VERIFICATION.md` (`2026-12-07T17:53Z` & `18:57Z`), `reports/PHOENIX_INTEGRATION_EVIDENCE.md` |
| Four read-only HTTPS `GET` endpoints are allowlisted (`/v1/view/exchange/markets`, `/v1/view/orderbook/{symbol}`, `/v1/market/{symbol}/mark-price`, `/v1/funding/{symbol}/rates`); execution paths and `3xx` redirects are hard-blocked. | **VERIFIED IN CODE & TESTS** | `src/perps/phoenix-client.ts` (`assertReadOnlyPhoenixEndpoint`), `tests/perps.test.ts` |
| Long exits walk descending resting Bids; Short exits walk ascending resting Asks to compute VWAP close, close cost vs. mid, verified taker fee (`3.5 bps` on SOL/JUP), visible depth coverage %, Top-3 level concentration, `0.25×–4×` sensitivity curve, and 3 directional adverse stress scenarios. | **VERIFIED IN CODE & MATH AUDIT (`0` DELTA)** | `src/perps/exit-engine.ts`, `LIVE_DATA_VERIFICATION.md` §3 (`6` live cases recomputed with exact `0` delta) |
| Live Phoenix `SOL` (`2026-12-07T17:53:37Z`, Slot `#478678478`): `$50k` Long = `8.71 bps` (`$43.52`, VWAP `$60.193652`); `$100k` Long = `9.84 bps` (`$98.37`); `$500k` Long = `14.42 bps` (`$720.99`, VWAP `$60.159219`); `$100k` Short = `6.79 bps` (`$67.89`, VWAP `$60.244800`). | **VERIFIED LIVE (`0` DELTA)** | `LIVE_DATA_VERIFICATION.md` §3.2 |
| Live Phoenix `SOL` vs. `JUP` (`2026-12-07T18:56:58Z–18:57:16Z`): `$100k` `SOL` Long = `+9.89 bps` (`$98.87`, Slot `#478696284`) vs. `$100k` `JUP` Long = `+50.29 bps` (`$502.85`, Slot `#478696340`) — `5.08×` higher closing friction on thinner JUP depth (`$476.0k` Bids vs. `$2.73M` SOL Bids). | **VERIFIED LIVE IN BROWSER** | `LIVE_DATA_VERIFICATION.md` §3.3, `screenshots/01_live_sol_perps_workspace.png`, `screenshots/02_live_phoenix_market_explorer.png` |
| Partial-depth cliff detection verified live (`2026-12-07T17:53:37Z`, Slot `#478678484`): `$5M` `JUP` Long covers `9.68%` across all `275` visible Bid levels (`165.89 bps` on filled portion), explicitly flagged `PARTIAL_VISIBLE_BOOK_DEPTH`. | **VERIFIED LIVE (`0` DELTA)** | `LIVE_DATA_VERIFICATION.md` §3.2 |
| Explicit `LIVE`, `STALE CACHE`, and `UNAVAILABLE` freshness handling is implemented and tested (including live stale fallback verified during an actual transient DNS error and cold-cache `HTTP 503` verified in tests). | **VERIFIED LIVE & TESTS** | `src/perps/phoenix-client.ts`, `tests/perps.test.ts`, `FINAL_LIVE_MVP_ACCEPTANCE.md` |
| Live production verification (`https://exitiq-alpha.vercel.app`, `2026-12-08T14:01:25Z`, `0` delta): `$100k` `SOL` Long (`Slot #479018020`) = `6.87 bps` (`$59.714858`), `$100k` `SOL` Short (`Slot #479018020`) = `8.41 bps` (`$59.764336`), `$100k` `JUP` Long (`Slot #479018028`) = `60.26 bps` (`$0.197418`, `8.77×` SOL Long). | **VERIFIED LIVE ON VERCEL (`0` DELTA)** | Live production audit (`2026-12-08 UTC`) against `https://exitiq-alpha.vercel.app` |
| Dual-mode persistence: local SQLite (`perps_assessments`, WAL mode, cap `250`) in local development; strictly stateless serverless adapter (`api/[...route].ts`) + browser `localStorage` (`BROWSER LOCAL STORAGE · THIS DEVICE ONLY · NOT CLOUD STORAGE`) on hosted Vercel (`https://exitiq-alpha.vercel.app`), supporting saving, reopening, and 7-metric `Reassess & Compare` diffs. | **VERIFIED LIVE & TESTS** | `src/mvp/database.ts`, `src/mvp/server.ts`, `api/[...route].ts`, `tests/perps.test.ts`, `tests/vercel-deployment.test.ts` |
| Automated quality gates pass: `node --check public/app.js` & `public/dashboard-utils.js` (exit `0`), `npm run typecheck` (exit `0`), `npm run build` (exit `0`), `npm test` (`13/13` files, `116/116` tests PASS), `18/18` immutable historical datasets unchanged (SHA-256). | **VERIFIED** | Fresh rerun (`2026-12-08 UTC`), `tests/perps.test.ts`, `tests/vercel-deployment.test.ts` |
| Live Chromium browser E2E (`11/11` steps) and 7-viewport responsive QA (`1440×900` down to `360×800`) passed with `0` console errors, `0` JS exceptions, `0` failed network requests, `0` horizontal overflow, and `0` sub-`44px` touch targets (`<= 1024px`). | **VERIFIED IN CHROMIUM CDP** | `EXITIQ_MVP_USER_FLOW.md`, `FINAL_LIVE_MVP_ACCEPTANCE.md` |
| Strictly read-only security posture: zero wallet SDKs, zero signing primitives, `HTTP 403` on `/execute` & `/wallet`, `HTTP 400` on unknown fields, `64 KiB` body limit (`HTTP 413`), strict CSP (`default-src 'self'`). | **VERIFIED IN CODE & TESTS** | `src/mvp/server.ts`, `SECURITY.md`, `tests/security.test.ts`, `tests/phase2-hardening.test.ts`, `tests/perps.test.ts` |
| Six genuine PNG screenshots of the live running product exist in `pitch-deck-source-pack/screenshots/` and were visually inspected. | **VERIFIED** | `pitch-deck-source-pack/screenshots/01_*.png` through `06_*.png` |

---

## 2. Category B — Verified Historical Research Claims (MUST Be Explicitly Labeled `"Archived 2026-12-05 UTC · Not Live"`)

| Claim | Required Label / Qualification | Original Evidence Document |
|---|---|---|
| Technical Spike 02D executed `180/180` HTTP `200` unauthenticated Jupiter Swap V2 quotes across `JUP -> USDC` and `RAY -> USDC` during a `62`-minute window on `2026-12-05 UTC`. | **Historical Research Archive (`2026-12-05 UTC`) — NOT live market data.** | `reports/TECHNICAL_SPIKE_02D_LIVE_RESULTS.md` |
| `39 / 40` (`97.5%`) of `$10k–$53k` exit quotes across `JUP` and `RAY` routed to a single private RFQ maker (`FkaLnX`), leaving only `1 / 40` as pure 3-leg non-RFQ AMM. | **Historical empirical motivation (`2026-12-05 UTC`, quote-only, calm window) — NOT current live routing.** | `reports/TECHNICAL_SPIKE_02D_LIVE_RESULTS.md`, `reports/TECHNICAL_SPIKE_02D_LIVE_DATA_AUDIT.md` |
| `RAY -> USDC` diagnostic medians scaled from `-0.01 bps` (null `10 RAY`) to `-12.64 bps` (`10k RAY`) and `-40.75 bps` (`50k RAY`) via `metis`-ref → `jupiterz:FkaLnX`. | **Historical archived finding (`2026-12-05 UTC`) — never mix with live Phoenix numbers.** | `reports/TECHNICAL_SPIKE_02D_LIVE_RESULTS.md` |

---

## 3. Category C — Simulated Spot Module Claims (MUST Be Explicitly Labeled `"Offline Simulated v0.1"`)

| Claim | Required Label / Qualification | Original Evidence Document |
|---|---|---|
| Spot Exit module demonstrates 6-way routing classification, hybrid `aggregator+rfq` quarantine, RFQ concentration alerts, `BigInt` atomic math, and 8-dimension evidence quality across `JUP`, `RAY`, and `JitoSOL` → `USDC`. | **Offline deterministic simulation (`SIMULATED MOCK DATA ONLY`, `LIVE MARKET DATA: DISABLED`) — NOT live spot quotes.** | `reports/MVP_KNOWN_LIMITATIONS.md`, `reports/EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md`, `src/mvp/simulator.ts` |

---

## 4. Category D — Prohibited Claims (MUST NOT Appear Anywhere in the Pitch Deck)

Google NotebookLM and deck authors **MUST NOT** generate, imply, or include any of the following:

| Prohibited Claim / Framing | Why It Is Prohibited | Correct Replacement Framing |
|---|---|---|
| Any invented user counts, active traders, waitlist numbers, TVL analyzed, partnerships, Phoenix endorsement, or revenue/ARR. | **Unverified / Zero commercial traction today.** | *"Pre-commercial hackathon MVP deployed at `exitiq-alpha.vercel.app`, verified with live public Phoenix API data and 116 automated tests."* |
| *"AI-powered"*, *"machine learning exit prediction"*, *"predictive liquidity AI"*. | **False.** All calculations are deterministic order-book & stress formulas. | *"Deterministic order-book walking, sensitivity, and adverse-stress math."* |
| *"EXITIQ guarantees safe exits / prevents slippage / ensures fills."* | **False.** Resting book snapshots cannot guarantee realized fills. | *"Estimates potential closing cost and visible liquidity risk before acting."* |
| *"Reads live on-chain Solana RPC order books / AMM pools directly."* | **Imprecise / False.** Live perps data comes from Phoenix's public REST API (`perp-api.phoenix.trade`), which returns slot-stamped snapshots. | *"Reads live slot-anchored market and order-book data from Phoenix Perpetuals' public REST API."* |
| *"Calculates official Phoenix liquidation prices."* | **False.** Official Phoenix liquidations use unified cross-margin Account Health. | *"Computes an illustrative single-position maintenance margin estimate from Phoenix's verified `maxLeverage` and `maintenanceBps`."* |
| *"Continuous real-time position monitoring / automated alerts / cloud portfolio tracking."* | **False.** Snapshots persist only in browser `localStorage` (hosted Vercel) or local SQLite (local dev) and are reassessed on demand only. | *"Dual-mode local snapshot storage (browser `localStorage` on hosted Vercel — this device only, not cloud storage — or local SQLite locally) with on-demand live reassessment and 7-metric change-detection diffs."* |
| *"EXITIQ assigns a 0–100 liquidity risk score."* | **False.** EXITIQ intentionally forbids synthetic 0–100 scores. | *"Five traceable resilience dimensions — zero synthetic 0–100 score."* |
| Presenting `2026-12-05` Spike 02D (`FkaLnX`, `39/40`, `RAY -40.75 bps`) or Spot Simulator numbers as live current market data. | **Misleading.** Spike 02D is archived historical research; Spot v0.1 is offline simulated. | Use fresh `2026-12-07 UTC` live Phoenix Perps numbers for live proof; label Spike 02D strictly as archived historical motivation. |
| Claiming live multi-venue perpetual coverage (Drift, Jupiter Perps) or live trade execution already works today. | **False.** Roadmap items only; live perps venue today is Phoenix Perpetuals, read-only. | Place multi-venue adapters and on-chain RPC pool depth strictly on **Slide 7 (Future Vision / Roadmap)**. |

---

## 5. Complete Original Evidence Document Index

| Document | Role in Verification |
|---|---|
| `LIVE_DATA_VERIFICATION.md` | Fresh `2026-12-07 UTC` live Phoenix endpoint audit, `0`-delta independent math verification, and data-source boundary matrix. |
| `EXITIQ_MVP_USER_FLOW.md` | Live Chromium CDP 11-step user workflow verification, reference inspection disclosure, and 2-minute live demo script. |
| `FINAL_LIVE_MVP_ACCEPTANCE.md` | Consolidated acceptance scorecard, 7-viewport responsive visual QA matrix, and live/simulated/historical/not-implemented accounting. |
| `FINAL_PRE_SUBMISSION_AUDIT.md` | Full `18/18` immutable historical dataset SHA-256 manifest and static/runtime security audit. |
| `SECURITY.md` | Read-only security architecture, allowlists, CSP, body caps, and rate-limit policy. |
| `reports/PHOENIX_INTEGRATION_EVIDENCE.md` | Phoenix Perpetuals API schema verification, negative `baseLotsDecimals` & `/v1/funding/overview` findings, and margin model disclosure. |
| `reports/PERPS_HACKATHON_IMPLEMENTATION.md` | Exact provenance split between pre-existing v0.1 foundation and newly built hackathon perpetuals architecture. |
| `reports/COMPETITIVE_LANDSCAPE.md` & `reports/EXITIQ_COMPETITIVE_DIFFERENTIATION.md` | Audited competitive categories (`Solgraph`, `Jupiter`, `Kaiko`, `Amberdata`, `Birdeye`, `DEX Screener`, `SolPilled`, `Titan/DFlow`, `Gauntlet/Chaos Labs`). |
| `reports/TECHNICAL_SPIKE_02D_LIVE_RESULTS.md` | Primary empirical record of archived `2026-12-05 UTC` Jupiter Swap V2 spot study (`180/180` HTTP `200`, `39/40` `FkaLnX`). |
| `reports/MVP_KNOWN_LIMITATIONS.md` | Offline simulated Spot v0.1 boundaries and unverified-quote disclosures. |
