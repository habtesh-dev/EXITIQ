# EXITIQ Perps — Final Hackathon Browser Acceptance & Demo Readiness Report

**Date:** December 6, 2026 (`2026-12-06T19:48:58Z`)  
**Target URL:** `http://127.0.0.1:3000` (Localhost-only, Read-Only)  
**Overall Automated & Server Status:** **PASS** (`npm run typecheck` 0 errors · `110 / 110` tests · `18 / 18` historical dataset hashes intact · restarted localhost server live with Phoenix Perps)  
**Automated Chrome DevTools Browser Execution Status:** **BLOCKED (`CHROME-DEVTOOLS-UNAVAILABLE`)** — Chrome remote debugging (`DevToolsActivePort`) is not active on this host. Zero Chrome UI, console, or visual observations were fabricated. Manual browser walkthrough checklist is provided below for immediate sign-off against the already-running server at `http://127.0.0.1:3000`.

---

## 1. Step-by-Step Verification Ledger (Honest Status)

| Step | Scope | Status | Verified Evidence / Honest Notes |
|---|---|---|---|
| **Step 1 — Safe Server Restart** | Identify & stop old port `3000` process, preserve SQLite, restart `npm run mvp:start`, confirm live response | **PASS** | Identified `PID 17740` (`node.exe ... src/mvp/start-server.ts` on `127.0.0.1:3000`), stopped only `PID 17740` without touching `data/mvp/exitiq_mvp.sqlite*`, restarted via `npm run mvp:start`, and confirmed live responses on `http://127.0.0.1:3000`: `GET /` (`200`, `view-perps` present), `GET /api/perps/markets` (`200`, `115` active markets, `56` active crypto, `freshness: "live"`, `2026-12-06T19:48:58.871Z`), `GET /api/assets` (`200`), `GET /api/research/spike02d` (`200`). |
| **Step 2 — Chrome Perps Workspace** | Interactive Chrome walkthrough of `SOL` Long/Short (`$50k` & `$500k`), `JUP` Long (`$50k`), charts, stress table, disclosures | **NOT PERFORMED IN CHROME (BLOCKED)** | Automated Chrome agent failed with `ENOENT: no such file or directory, open '<LOCAL_CHROME_USER_DATA>\DevToolsActivePort'`. Live backend calculations for all 5 scenarios were previously verified via live `perp-api.phoenix.trade` (`reports/PHOENIX_INTEGRATION_EVIDENCE.md`); visual Chrome verification requires user's 2-minute walkthrough on `http://127.0.0.1:3000` (Section 2 below). |
| **Step 3 — Data Boundaries** | Live / Stale / Outage labeling, non-guaranteed fill disclosure, illustrative MM vs. official liquidation, non-fatal funding | **PARTIAL (BACKEND & TESTS PASS; CHROME VISUAL UNVERIFIED)** | Verified in automated tests (`tests/perps.test.ts` — stale-while-error `freshness_status: "stale"`, cold outage `HTTP 503` `{ status: "unavailable" }`, non-fatal funding `funding.available: false`, mandatory execution/margin/stress disclosures) and static UI checks. Live visual inspection of banners in Chrome remains pending user walkthrough. |
| **Step 4 — Existing Functionality** | Spot Exit Assessment, Historical Research, Concept A branding, zero JS console errors, zero wallet/execution | **PARTIAL (BACKEND & TESTS PASS; CHROME CONSOLE UNVERIFIED)** | Spot routes (`GET /api/assets`, `POST /api/assessments`), Historical Spike 02D archive (`GET /api/research/spike02d`), `100 / 100` pre-existing tests, `node --check public/app.js`, and zero wallet/signing/execution strings verified. Live Chrome console error check remains pending user walkthrough. |
| **Step 5 — Final Automated Verification** | `npm run typecheck`, `npm test`, `18 / 18` historical dataset SHA-256 hashes | **PASS** | `tsc --noEmit`: `0` errors. `vitest run`: **`12 / 12` files, `110 / 110` tests passed**. All **`18 / 18`** files in `data/` matched their exact baseline SHA-256 hashes. |
| **Step 6 — Evidence & Demo Pack** | Acceptance report, screenshot checklist, 90-second demo script | **PASS** | Documented in this report (`reports/PERPS_HACKATHON_BROWSER_ACCEPTANCE.md`). |

---

## 2. Two-Minute Manual Chrome Walkthrough Checklist (`http://127.0.0.1:3000`)

The updated EXITIQ server is **already running** at `http://127.0.0.1:3000`. Open Chrome (`F12` → Console tab open) and confirm these 10 quick checks:

1. **Overview & Branding:** Open `http://127.0.0.1:3000`. Confirm the Concept A SVG logo (`EXIT`/`IQ` wordmark + *Independent Exit Intelligence*), browser tab favicon, `SIMULATED MODE` amber banner, and **Launch Live Perps Exit (Phoenix)** button.
2. **Perps Live Telemetry:** Click **Perps Exit (Live)**. Confirm the top banner switches to pine-teal **`LIVE PHOENIX PERPS · READ-ONLY ORDER-BOOK INTELLIGENCE`**, header pill switches to **`PHOENIX API: LIVE (READ-ONLY)`**, and the live `SOL` telemetry bar displays `LIVE` badge, UTC timestamp, mark price, Solana book slot, bid/ask depth, and funding rate.
3. **SOL Long `$50,000` (5×):** Enter `50000`, Long, click **Assess Perpetual Exit**. Confirm VWAP close price, Total Est. Exit Friction (`bps` + `$`), `100%` coverage, Top-3 concentration, Depth Ladder coverage bars, inline SVG Size Sensitivity chart, 3 adverse stress rows (`-5%`, `-12%`, `-20%`), and click **Copy Perps Exit Summary** (`Copied!`).
4. **SOL Short `$50,000` (5×):** Toggle **Short**, click **Assess Perpetual Exit**. Confirm `BUY FROM ASKS`, VWAP above mark, and upward adverse stress shocks (`+5%`, `+12%`, `+20%`).
5. **SOL Long `$500,000` (5×):** Toggle **Long**, click `$500k` preset, submit. Confirm exit friction increases vs. `$50k` and stressed equity / illustrative maintenance margin buffer updates cleanly.
6. **SOL Short `$500,000` (5×):** Toggle **Short**, keep `$500k`, submit. Confirm higher ask-side friction vs. `$50k` Short.
7. **JUP Long `$50,000` (5×):** Click **`JUP`** quick chip, toggle **Long**, click `$50k`, submit. Confirm thinner book vs. `SOL`, higher exit friction, higher Top-3 concentration badge, and sharper stressed close cost.
8. **Disclosures & Safety:** Confirm the **Phoenix Cross-Margin Disclosure** explicitly labels maintenance margin as illustrative (not official liquidation), the **Execution Boundary** states displayed depth is not a guaranteed fill, and zero wallet-connect or trade buttons appear anywhere.
9. **Spot & Historical Preservation:** Click **Spot Exit (Simulated)** (confirm banner reverts to `SIMULATED MOCK DATA ONLY` + `LIVE MARKET DATA: DISABLED (v0.1)` and run one `JUP → USDC` assessment) and click **Historical Research** (confirm blue `HISTORICAL EXPERIMENT ARCHIVE (2026-12-05 UTC)` banner and Spike 02D JUP/RAY data).
10. **Console Check:** Confirm Chrome DevTools Console shows **0 unexpected JavaScript errors**.

---

## 3. Required Screenshots for Hackathon Submission (6 Shots)

Capture at `1440 × 900` desktop viewport for clean legibility:

1. **`01_overview_and_positioning.png`** — Landing Overview showing the EXITIQ brand mark, clear value proposition, and explicit separation of Live Phoenix Perps vs. Simulated Spot vs. Historical Research.
2. **`02_perps_live_telemetry_sol_500k_long.png`** — `Perps Exit (Live)` tab showing the pine-teal `LIVE PHOENIX` banner, live `SOL` telemetry bar (mark price, slot, bid/ask depth, funding, UTC timestamp), and the `$500,000` Long executive summary + 4 KPI cards.
3. **`03_depth_ladder_and_size_sensitivity.png`** — Dual-panel view of the Phoenix Closing Book Depth Ladder (with progress bars) alongside the inline SVG Position Size Sensitivity (`0.25×`–`4×`) chart and table.
4. **`04_adverse_stress_and_cross_margin_disclosure.png`** — Adverse Market Stress Testing table (`-5%/-25%`, `-12%/-50%`, `-20%/-75%`) with Illustrative Single-Position MM badges and the Phoenix Cross-Margin & Stress Disclosure box directly beneath.
5. **`05_jup_50k_long_thin_book_contrast.png`** — `JUP` `$50,000` Long assessment highlighting higher exit friction, `HIGH TOP LEVEL CONCENTRATION`, and severe stressed close cost vs. `SOL` (proves why position-specific exit intelligence matters across Solana markets).
6. **`06_resilience_dimensions_no_synthetic_score.png`** — The 5 traceable Exit Resilience Dimension cards (`No Synthetic 0–100 Score`), Main Identified Risks, and Execution Boundary disclaimer.

---

## 4. Recommended 90-Second Hackathon Demo Sequence

- **0:00 – 0:15 · The Problem & Positioning (Overview Screen):**
  > *"Perp traders and funds on Solana have plenty of price charts and execution terminals, but no independent tool that answers one critical risk question before volatility hits: if I have to close this perpetual position right now — or during a 20% drawdown when liquidity thins — what will exiting actually cost?"*  
  - Point to EXITIQ's read-only architecture (zero wallet, zero execution) and click **Launch Live Perps Exit (Phoenix)**.
- **0:15 – 0:30 · Live Phoenix Perpetuals Integration (`SOL` Telemetry):**
  > *"EXITIQ pulls live, slot-anchored order books, mark prices, funding rates, and verified risk parameters directly from Phoenix Perpetuals' public REST API across 115 active markets."*  
  - Point briefly to the pine-teal `LIVE PHOENIX` banner, live Solana book slot, mark price, bid/ask depth, and UTC timestamp.
- **0:30 – 0:50 · Position-Specific Book Walking & Size Sensitivity (`SOL` `$50k` → `$500k` Long, then Short):**
  > *"Instead of guessing from mid-price, EXITIQ walks the actual closing side of the book — Bids for a Long, Asks for a Short."*  
  - Show `SOL` Long `$500,000` (5×): highlight VWAP close price, total estimated exit friction (`bps` + `$`), depth coverage bars, and the `0.25×`–`4×` size sensitivity SVG chart. Toggle to **Short** briefly to show Ask-side walking (`BUY FROM ASKS`).
- **0:50 – 1:10 · Stress Testing & Thin-Book Reality Check (`JUP` `$50k` Long):**
  > *"Where exit risk really bites is under stress and outside the deepest pairs."*  
  - Switch to **`JUP`** (`$50,000` Long, 5×): highlight the jump in closing friction and top-3 book concentration compared with `SOL`, then scroll to the **Adverse Stress Scenarios** (`-5%/-25%`, `-12%/-50%`, `-20%/-75%`) showing stressed close cost and our **illustrative single-position maintenance margin** — explicitly noting Phoenix's unified cross-margin Account Health disclosure.
- **1:10 – 1:30 · Explainable Intelligence & Foundation (Resilience Cards + Quick Tab Flash):**
  > *"We deliberately avoid opaque 0–100 risk scores. Every assessment breaks down into 5 traceable dimensions and plain-language risks you can copy straight into a risk memo — built cleanly atop EXITIQ's existing Solana spot and historical Spike 02D research platform, 100% read-only and open for pre-trade and vault risk teams."*  
  - Click **Copy Perps Exit Summary**, flash **Historical Research** briefly to show mode-banner integrity, and end on the **Perps Exit (Live)** summary card.

---

## 5. Final Verified SHA-256 Dataset Manifest (`18 / 18` Unchanged)

- `quotes.csv`: `c1b96c3dedf284e6e002d252b370247fb3c2a57e6f4f2e7608c8d43826634c19`
- `quotes.json`: `11e1fa49422e5d41edfaf2eda64dbec98a742a72e4a7511549d82c22cffb658c`
- `spike02a_brackets.csv`: `08a9956329878b7754cb3218acd071e7d93d64f86f1a83c24a3e8244bf8f0e68`
- `spike02a_brackets.json`: `a2f7611804f47a8ef9027900f16cadd416356257263c89b1194f2f441a643ea6`
- `spike02a_quotes.csv`: `abc0129552a18a62854fc4ee9bd83a8ed4169932dbb0a71bc206bd361bea7b8c`
- `spike02a_quotes.json`: `5aceb5788f4080b90e36b3e74bdfd20fba80bb5790f3b5822dc5a29d5df0b0dc`
- `spike02b_brackets.csv`: `a33a56a87883a7b018564943ef22cae4643a8c6b8762ce6d224c44bc51906942`
- `spike02b_brackets.json`: `e1ca07010deadaaa55568fa6468333b31cfd3f814252d56029aaf65d5a89849a`
- `spike02b_quotes.csv`: `89667a1368c12b9c093455eb0da29387cd916ca0ca0811a154c7baaff78dfa55`
- `spike02b_quotes.json`: `281e2453c8c5b37d7979256a44bf2b9e377fc2a4d66606cd79d2d75fc31f8b8f`
- `spike02d_jup_brackets.csv`: `c970e153687b16ab156d0d266312a10ade433dfc78829687acd89d4040ae447b`
- `spike02d_jup_brackets.json`: `e9757ca5474e2ddf0f1cde6e657a7222cf4f3018884e4845fc3d428351da6280`
- `spike02d_jup_quotes.csv`: `34982a40d77617db03f5af6f5f01f7d5d30aa25f13035fc6d7183c50b4fa3438`
- `spike02d_jup_quotes.json`: `341f44e9e325f182b6b066c355f32ee9bdaec6f875f54b857fbd78d89d1ba54e`
- `spike02d_ray_brackets.csv`: `193f12147f4e5052b8ebf5f73bebad6243ff59be6cd7cea256777b902a8e7220`
- `spike02d_ray_brackets.json`: `dfa99e7c4e0d488b332eeef1195ccd6d1bc92eab0ba92a6eb87250ee305ec31a`
- `spike02d_ray_quotes.csv`: `b283369ea9bd2a7283d90c3872753fc526bba50673bacc7be18562da6ab91225`
- `spike02d_ray_quotes.json`: `ac199f97a2e6407b0c2566d1bd9c758de6c1a056c0207f537532dde3b0bbb654`
