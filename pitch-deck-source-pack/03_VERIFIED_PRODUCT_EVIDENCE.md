# 03 — Verified Product Evidence & Live Numerical Proof

**Source Pack Component:** `03_VERIFIED_PRODUCT_EVIDENCE.md`  
**Prepared For:** 7-Slide Hackathon Pitch Deck (Google NotebookLM Source Pack)  
**Primary Evidence References:** `LIVE_DATA_VERIFICATION.md`, `EXITIQ_MVP_USER_FLOW.md`, `FINAL_LIVE_MVP_ACCEPTANCE.md`, `FINAL_PRE_SUBMISSION_AUDIT.md`, `reports/PHOENIX_INTEGRATION_EVIDENCE.md`

---

## 1. Featured Live Numerical Example (Ready for Slide 5)

All numbers below are **fresh, verified live outputs** collected from EXITIQ's live Phoenix Perpetuals integration (`https://perp-api.phoenix.trade`) on **`2026-12-07 UTC`** — **not** historical Spike 02D spot data and **not** simulated mock data.

### Example A — Same-Slot Scaling & Direction on Live Phoenix `SOL` (`2026-12-07T17:53:37Z`, Slot `#478678478`)
*Independently recalculated outside the engine with exact **`0` delta** on VWAP, total friction (bps), and coverage %:*

| Market & Side | Hypothetical Position (5×) | Closing Book Walked | Est. Closing VWAP | Est. Closing Friction | Visible Depth Coverage | Levels Walked |
|---|---:|---|---:|---:|---:|---:|
| **SOL Perpetual · Long** | **`$50,000`** | Resting Bids | `$60.193652` | **`8.71 bps`** (`$43.52`) | `100.0%` | `5` |
| **SOL Perpetual · Long** | **`$100,000`** | Resting Bids | `$60.186826` | **`9.84 bps`** (`$98.37`) | `100.0%` | `5` |
| **SOL Perpetual · Long** | **`$500,000`** *(5× larger)* | Resting Bids | `$60.159219` | **`14.42 bps`** (`$720.99`) | `100.0%` | `7` |
| **SOL Perpetual · Short** | **`$100,000`** | Resting Asks | `$60.244800` | **`6.79 bps`** (`$67.89`) | `100.0%` | `3` |

*(All figures include Phoenix's verified `3.5 bps` taker fee.)*

**What This Proves to Judges:**
- Scaling a `SOL` Long from `$50,000` to `$500,000` (`10×` size) increases estimated closing friction from **`8.71 bps` (`$43.52`)** to **`14.42 bps` (`$720.99`)** — **`16.6×` higher USD exit cost** as the exit walks deeper into the Bid ladder (`5` → `7` levels).
- At the exact same Solana slot (`#478678478`) and notional (`$100,000`), closing a **Long** (`9.84 bps` into Bids) costs **`45%` more** than closing a **Short** (`6.79 bps` into Asks) — proving why directional closing-side modeling matters.

### Example B — Cross-Market Thinness & Partial-Depth Cliff on Live Phoenix `JUP` (`2026-12-07T17:53:37Z` & `18:56–18:57Z`)

| Timestamp (UTC) | Market & Side | Hypothetical Position | Book Slot | Live Mark | Est. Closing VWAP | Est. Closing Friction | Visible Depth Coverage |
|---|---|---:|---:|---:|---:|---:|---:|
| `18:56:58Z` | **SOL · Long** | `$100,000` (`5×`) | `#478696284` | `$59.830` | `$59.807` | **`+9.89 bps`** (`$98.87`) | `100.0%` (`5` lvls of `$2.73M`) |
| `18:57:11Z` | **JUP · Long** | `$100,000` (`5×`) | `#478696340` | `$0.2018` | `$0.2009` | **`+50.29 bps`** (`$502.85`) | `100.0%` (`8` lvls of `$476.0k`) |
| `18:57:13Z` | **SOL · Long** | `$500,000` (`5×`) | `#478696355` | `$59.790` | `$59.759` | **`+12.86 bps`** (`$643.32`) | `100.0%` (`6` lvls of `$2.72M`) |
| `18:57:16Z` | **SOL · Short** | `$100,000` (`5×`) | `#478696355` | `$59.790` | `$59.835` | **`+6.87 bps`** (`$68.79`) | `100.0%` (`3` lvls of `$3.03M`) |
| `17:53:37Z` | **JUP · Long** | `$50,000` (`5×`) | `#478678484` | `$0.2023` | `$0.201614` | **`+32.74 bps`** (`$163.76`) | `100.0%` (`7` lvls) |
| `17:53:37Z` | **JUP · Long** | **`$5,000,000`** (`2×`) | `#478678484` | `$0.2023` | `$0.198921` | **`+165.89 bps`** (`$8,034.40` on filled portion) | **`9.68%` (Partial Book Exhausted)** (`275` lvls) |

**Headline Takeaway for Slide 5:**
- At identical `$100,000` notional on `2026-12-07`, closing `JUP` on Phoenix (`+50.29 bps` / `$502.85`) cost **`5.08×` more** than closing `SOL` (`+9.89 bps` / `$98.87`).
- Independently re-verified on the **live Vercel production deployment** (`https://exitiq-alpha.vercel.app`, `2026-12-08T14:01:25Z`, exact **`0` delta** against raw Phoenix order books): `$100,000` `SOL` Long (`Slot #479018020`) = **`6.87 bps`** (VWAP `$59.714858`), `$100,000` `SOL` Short (`Slot #479018020`) = **`8.41 bps`** (VWAP `$59.764336`), and `$100,000` `JUP` Long (`Slot #479018028`) = **`60.26 bps`** (VWAP `$0.197418`, **`8.77×`** SOL Long friction).
- When a position exceeds visible book depth (`$5M` on `JUP`), EXITIQ explicitly flags **`Partial Visible Book Depth` (`9.68%` covered across all `275` resting levels)** instead of pretending an instant fill exists.

---

## 2. Automated Verification: Tests, Typecheck, Syntax & Dataset Integrity

All checks were re-executed on `2026-12-08` across both the local codebase and the live production deployment (`https://exitiq-alpha.vercel.app`):

| Verification Check | Command | Result | Scope |
|---|---|:---:|---|
| JavaScript Syntax Check | `node --check public/app.js` & `public/dashboard-utils.js` | **PASS (exit 0)** | Entire frontend application bundle (`4,870+` lines) |
| TypeScript Strict Typecheck & Build | `npm run typecheck` & `npm run build` | **PASS (exit 0)** | All `src/`, `api/`, & `tests/` TypeScript modules |
| Full Automated Test Suite | `npm test` (`vitest run`) | **PASS (`13/13` files, `116/116` tests)** | Phoenix client & security guardrails (`11` tests), Vercel stateless/proxy/health suite (`5` tests), SQLite persistence, HTTP `413`/`415`/`403`/`503` hardening, UI contracts, Spot simulator, Spike 02A–02D math |
| Historical Dataset Integrity | SHA-256 checksum audit on `data/` | **PASS (`18/18` bit-for-bit unchanged)** | All Spike 01, 02A, 02B, and 02D CSV/JSON archives preserved untouched |
| Live Production & Security Audit | Live HTTPS + Chromium CDP on `https://exitiq-alpha.vercel.app` | **PASS (`0` console/JS/network errors)** | `115` live Phoenix markets, `0`-delta live math checks, `0 px` overflow on desktop (`1440×900`) & mobile (`390×844`), `HTTP 403` on `/execute` & `/wallet` & cross-origin POST, `HTTP 400` on unknown `walletAddress` field, strict CSP & headers |

---

## 3. Live Browser & Responsive Verification (`2026-12-07T18:56:58Z – 18:57:29Z`)

Executed in headless Chromium via Chrome DevTools Protocol against the running local EXITIQ server (`http://127.0.0.1:3000/`, browser cache disabled):

- **End-to-End 11-Step Workflow:** **PASS** — Default `/` lands on `Perps Exit (Live)` (`115` active markets); Market Explorer filters `JUP`, loads live inspector (`Slot #478696340`), and launches `Analyze an Exit on JUP →`; `SOL` `$500k` Long and `$100k` Short run end-to-end; `Save Snapshot` persists to local SQLite (`Saved ✓`, count `2` → `3`); `Reassess & Compare` renders 7-metric diff card; `Saved` view lists snapshots, compares A-B pairs, and opens saved records with explicit `SAVED SNAPSHOT · NOT CURRENT LIVE BOOK` banner; `Spot Exit` (`SIMULATED MOCK DATA ONLY`) and `Historical` (`2026-12-05 UTC`, `39 / 40`, `FkaLnX`) remain strictly separated.
- **Runtime Cleanliness:** **`0` console errors**, **`0` uncaught JavaScript exceptions**, **`0` failed network requests**.
- **7-Viewport Responsive QA:** Tested across `1440×900`, `1280×800`, `1024×768`, `768×1024`, `430×932`, `390×844`, and `360×800` — **`0` horizontal overflow** across Perps, Markets, Saved, and Overview on all `7` viewports, **`0` SVG chart overflow**, and **`0` sub-`44px` touch targets** across all `5` tablet/mobile viewports (`<= 1024px`).

---

## 4. Genuine Live Screenshots Available in This Source Pack

All six PNG screenshots below were captured directly from the live running EXITIQ application on `2026-12-07T18:56:58Z–18:57:20Z` (`1440×900` desktop) and visually verified:

| File Path | Recommended Deck Slide | What the Genuine Screenshot Shows |
|---|---|---|
| `pitch-deck-source-pack/screenshots/01_live_sol_perps_workspace.png` | **Slide 1 / Slide 5** | Live `Perps Exit (Live)` flagship workspace: `SOL` mark `$59.830`, `LIVE · 1s ago`, `Slot #478696284`, `$100,000 Hypothetical LONG Exit Report`, `+9.89 bps` (`$98.87`), VWAP `$59.807`, `100.0%` coverage (`$2.73M`), `48.9%` Top-3 concentration, and red `PRIMARY RISK` callout banner. |
| `pitch-deck-source-pack/screenshots/02_live_phoenix_market_explorer.png` | **Slide 3 / Slide 5** | Searchable `Market Explorer` showing `1 of 115` filtered to `JUP` alongside the live right-hand `Live Market Conditions` inspector (`JUP · $0.2018`, `LIVE · 1s ago`, `10.40 bps` spread, `-0.003461% / 1h` funding, `$476.0k` Bids / `$490.4k` Asks, `Slot #478696340`, `Analyze an Exit on JUP →`). |
| `pitch-deck-source-pack/screenshots/03_stress_and_sensitivity.png` | **Slide 3 / Slide 5** | `Stress Scenarios` tab with explicit amber `Modeled Stress vs. Live Observations` banner, 3 adverse scenarios (`Mild -5%/-25%`, `Sharp -12%/-50%`, `Severe -20%/-75%`), illustrative single-position MM transition (`Above` → `Below Illustrative MM`), and `Phoenix Cross-Margin Disclosure`. |
| `pitch-deck-source-pack/screenshots/04_exit_resilience_dimensions.png` | **Slide 3 / Slide 4** | `Exit Resilience` tab showing `NO 0–100 SCORE` badge and all `5` traceable dimension cards structured by `Observed`, `Why it matters`, `Evidence`, and `Limitation`. |
| `pitch-deck-source-pack/screenshots/05_reassessment_change_detection.png` | **Slide 5** | `Reassessment & Change Detection` diff panel showing `IDENTICAL POSITION INPUTS · MARKET CHANGE ONLY`, 7-metric comparison table (Close Cost, Coverage, Spread, Close-Side Liquidity, Top-3 Concentration, Freshness/Slot, Severe Stress), and on-demand disclosure. |
| `pitch-deck-source-pack/screenshots/06_saved_local_sqlite_snapshots.png` | **Slide 5 / Slide 7** | `Saved Assessments & Change Detection` screen captured in **local SQLite mode** (`LOCAL SQLITE SNAPSHOTS` banner, `3` persisted snapshots with `Open` and `Reassess & Compare` actions). *Note: On the hosted Vercel demo (`https://exitiq-alpha.vercel.app`), this identical screen explicitly displays `BROWSER LOCAL STORAGE · THIS DEVICE ONLY · NOT CLOUD STORAGE`.* |

*(Additional non-live brand vector assets in `public/`: `public/favicon.svg`, `public/favicon.ico`, `public/assets/exit-iq-logo.svg`, `public/assets/exit-iq-mark.svg`, `public/assets/exit-iq-mark-dark.svg`.)*
