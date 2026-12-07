# EXITIQ v0.1 — Public Demo Readiness Audit (Phase 1)

**Project:** EXITIQ — Independent Solana Exit-Risk & Liquidity Intelligence  
**Audit Phase:** Public Demo Readiness — Phase 1 (Strictly Offline Audit Only)  
**Audit Date:** 2026-12-06  
**Scope:** Project integrity, functional workflows, product clarity, automated tests, and public-demo readiness (zero live API/RPC/Pyth/wallet calls; zero deployment; zero modifications to historical datasets, calculation formulas, or prior reports).  
**Companion Phase 1 Reports:**
- [SECURITY_READINESS_AUDIT.md](./SECURITY_READINESS_AUDIT.md)
- [USER_ACCEPTANCE_TEST_PLAN.md](./USER_ACCEPTANCE_TEST_PLAN.md)
- [PUBLIC_DEMO_BLOCKERS.md](./PUBLIC_DEMO_BLOCKERS.md)
- [MVP_IMPLEMENTATION_PROGRESS.md](./MVP_IMPLEMENTATION_PROGRESS.md)

---

## 1. Executive Readiness Verdict

**Current Status: NOT READY FOR PUBLIC INTERNET DEMONSTRATION — READY FOR CONTROLLED LOCALHOST DEMONSTRATION ONLY.**

The core EXITIQ MVP v0.1 architecture, exact `BigInt` measurement math, 6-way routing classifier, RFQ Concentration Intelligence, read-only Historical Spike 02D archive, SQLite history store, and automated test suite (`91 / 91` passing, `0` TypeScript errors) are **technically solid**. However, exposing the current local server publicly without Phase 2 hardening would introduce **five hard blockers** (no API rate limiting, uncached `792 KB` synchronous disk reads per `/api/research/spike02d` request, unbounded SQLite disk growth in `delete` journal mode, raw `500` error leakage + missing `Content-Type`/`Origin` CSRF guard, and Node `>= 22.5` engine mismatch / missing error UI on archive fetches).

---

## 2. Project Integrity Audit (§1)

### 2.1 Verified Facts
- **Repository Structure:** Cleanly organized across `src/providers/`, `src/schemas/`, `src/utils/`, `src/experiments/`, `src/mvp/`, `public/`, `tests/`, `data/`, and `reports/`.
- **Dependencies (`package.json`):** Zero external runtime dependencies beyond `zod` (`^3.24.2`); dev dependencies limited to `@types/node`, `tsx`, `typescript`, and `vitest`. Zero wallet, signing, or blockchain RPC packages.
- **TypeScript Configuration (`tsconfig.json`):** Strict mode enabled (`strict: true`, `noUncheckedIndexedAccess: true`, `noImplicitReturns: true`, `noFallthroughCasesInSwitch: true`, `isolatedModules: true`, `NodeNext` ESM). `npm run typecheck` passes with `0` errors.
- **Automated Test Baseline (`npm test`):** `9 / 9` test files, **`91 / 91` tests passed** in `4.63 s` (zero skipped, zero failed).
- **Historical Datasets Preserved Intact:**
  - Spike 01 (`data/quotes.{json,csv}`), Spike 02A (`data/spike02a_*.{json,csv}`), Spike 02B (`data/spike02b_*.{json,csv}`), and Spike 02D (`data/spike02d_jup_*.{json,csv}`, `data/spike02d_ray_*.{json,csv}`) — all `18` research data files verified present and unmodified.
  - All `29` prior research/MVP reports in `reports/` verified intact.
  - Isolated MVP SQLite database (`data/mvp/exitiq_mvp.sqlite`) verified at `446,464` bytes with `3` persisted simulated assessment rows (`~148 KB`/row).

### 2.2 Potential Risks
- **`package.json` Node Engine Mismatch (High Operational Risk):** `package.json` declares `"engines": { "node": ">=20.0.0" }`, whereas `src/mvp/database.ts` imports Node's built-in `node:sqlite`, which is unavailable in Node `20.x` (introduced in Node `22.5+`, verified locally on `v25.9.0`). Deploying on a Node 20 container will crash immediately at import time.
- **`.gitignore` Missing SQLite Exclusion:** `.gitignore` excludes `node_modules/`, `dist/`, `.env*`, `coverage/`, and `*.log`, but does **not** exclude `data/mvp/*.sqlite*` (risking committing transient user demo databases if Git is initialized).
- **Outdated `README.md` & `package.json` Metadata:** `README.md` (`6,252` B) still describes only Technical Spike 01 (`SOL -> USDC` 3-quote script), and `package.json` is still named `exitiq-spike-01-jupiter-quote-validation`. External reviewers inspecting the repo will see conflicting documentation.

### 2.3 Missing Functionality / Documentation
- Missing updated top-level `README.md` documenting MVP v0.1 (`npm run mvp:start`), Simulated Mode vs. Historical Spike 02D Archive, and Node `>= 22.5` requirement.
- Missing `LICENSE`, `SECURITY.md`, and a public-demo deployment/operations runbook (reverse proxy, TLS, process manager, environment variables).
- No `.git` repository initialized yet in the workspace.

### 2.4 Recommendations
1. Update `package.json` `engines.node` to `">=22.5.0"` (or `">=24.0.0"`), rename project metadata to EXITIQ MVP v0.1, and add `data/mvp/*.sqlite*` to `.gitignore`.
2. Rewrite `README.md` for MVP v0.1 while linking to archived Spike 01–02D reports.
3. Add `SECURITY.md` and a reverse-proxy/TLS hosting guide before any public deployment.

---

## 3. Functional Audit (§2)

### 3.1 Verified Facts (Passing Functional Checks)
| Workflow Area | Verification Method | Status | Evidence |
|---|---|---|---|
| Dashboard load & static assets (`/`, `/styles.css`, `/dashboard-utils.js`, `/app.js`) | `tests/mvp.test.ts`, static inspection | **PASS** | Returns `200`, strict CSP, permanent simulation banner. |
| Asset selection (`JUP`, `RAY`, `JitoSOL`) & fail-closed custom mint rejection (`ORCA`) | `tests/mvp.test.ts`, `src/mvp/schema.ts` | **PASS** | Verified 3 supported assets + explicit `400` on rejected `ORCA` or unknown mints. |
| Exact `BigInt` position-size input & presets | `tests/mvp.test.ts`, `public/app.js` | **PASS** | `parseHumanAmountToBaseUnits()` rejects `0`, negatives, excess decimals, and non-decimal input; zero float math. |
| Simulated assessment generation (4 regimes) | `tests/mvp.test.ts` | **PASS** | Independent unchained brackets, zero reference reuse, strict 6-way classification, hybrid quarantine, 8 evidence dimensions. |
| SQLite assessment history persistence & pair filter | `tests/mvp.test.ts`, live DB read | **PASS** | Verified `3` live rows in `data/mvp/exitiq_mvp.sqlite`, newest-first ordering, pair filtering, freshness aging. |
| RFQ Concentration Intelligence display | `tests/rfq-intelligence.test.ts`, `public/app.js` | **PASS** | Displays routing transitions, maker share `%`, ref-vs.-target maker overlap, strict vs. diagnostic counts, `Pure AMM Depth Claim` gate, limitations. |
| Historical Spike 02D research archive (`GET /api/research/spike02d`) & JUP/RAY switching | `tests/rfq-intelligence.test.ts`, `public/app.js` | **PASS** | Verified exact `39/40` `FkaLnX`, `1/40` strict `250k JUP` (`-19.33 bps`), `180/180` HTTP `200`, strictly sub-stratified medians, Arm 1 / Arm 2 tabs. |
| Dual-panel independently scaled charts & tables | `tests/mvp-ui.test.ts` | **PASS** | Verified extreme sensitivity (`-1,250 bps` vs. `[-2.1, +1.4] bps`), `n=0`, `n=1`, zero `NaN`/`Infinity`, filterable bracket table + Level 3 quote table. |
| Exported simulated summary & JSON labels | `tests/mvp-ui.test.ts`, `public/app.js` | **PASS** | `Copy Simulated Summary` & `Copy Simulated JSON` stamp `SIMULATED MOCK DATA ONLY — NOT LIVE JUPITER DATA`. |

### 3.2 Potential Risks & Functional Defects Found
1. **Unhandled Fetch Errors in Frontend (`public/app.js`) — DEFECT:** `init()` (`fetch('/api/assets')`), `loadHistory()`, `loadAssessmentById()`, and `switchWorkspace('historical02d')` (`fetch('/api/research/spike02d')`) lack `try/catch` and non-`200` error rendering. If `GET /api/research/spike02d` fails, the UI remains stuck indefinitely on `"Loading read-only Historical Spike 02D archive…"`.
2. **Global Shared History Across Public Visitors — RISK:** In a multi-user public demo, `GET /api/assessments` returns a single shared SQLite table, meaning all visitors see every other visitor's simulated runs and any visitor can flood history out of view.
3. **No Live Browser E2E Verification Yet:** Automated Chrome DevTools visual verification was blocked on this host because `DevToolsActivePort` is not enabled (`ENOENT`). All UI assertions are currently verified via unit/VM tests (`tests/mvp-ui.test.ts`, `tests/rfq-intelligence.test.ts`).

### 3.3 Missing Functionality
- No **Copy / Export Historical Archive Summary** button on the Historical Spike 02D view (only Simulated Assessments currently have copy buttons).
- No pagination (`offset`/`cursor`) on `GET /api/assessments` beyond the `50`-row UI fetch.
- No graceful frontend retry button when an API call fails.

### 3.4 Recommendations
1. Wrap all frontend `fetch()` calls in `try/catch` with explicit, accessible error banners and a retry button.
2. Add a `Copy Historical 02D Summary` button stamped `HISTORICAL EXPERIMENT ARCHIVE (2026-12-05 UTC) — NOT CURRENT LIVE MARKET QUOTES`.
3. For a controlled public demo, either scope history per browser session (`session_id` cookie/header) or clearly badge the history panel as *"Shared Public Demo History (Last 50 Runs)"* with a FIFO retention cap.

---

## 4. Product Clarity Audit (§4)

### 4.1 Verified Facts
- **Simulated Mode Disclosures:** Permanent top amber banner (`SIMULATED MOCK DATA ONLY`), `SIM` tags on cards/charts/tables, `SIMULATED_MOCK_DATA` in JSON payloads, `UNVERIFIED_QUOTE_ONLY` badge, and mandatory disclaimers are consistently visible.
- **Historical Archive Disclosures:** The Historical Spike 02D view displays a dedicated blue `HISTORICAL EXPERIMENT ARCHIVE (2026-12-05 UTC) — NOT CURRENT LIVE MARKET QUOTES` banner, exact `run_id`, `prng_seed`, UTC window, `HIST 02D` table tags, and `HISTORICAL 2026-12-05 · NOT LIVE` chart tags.
- **No Unsupported Claims:** Zero `0–100` risk scores, zero execution guarantees, zero realized-slippage claims, and verbatim neutral Metis accounting disclosure retained everywhere.

### 4.2 Potential Risks (Product Clarity Defect)
- **Top-Banner Visual Contradiction When Viewing Historical Spike 02D Archive:** In `public/index.html`, the top amber banner (`SIMULATED MOCK DATA ONLY`) and topbar pill (`SIMULATED MODE`) remain static even when the user switches to the **Historical Research · Spike 02D** tab. Because Spike 02D contains **real historical `2026-12-05` live Jupiter observations** (NOT simulated mock quotes, and NOT current live quotes), showing `"SIMULATED MOCK DATA ONLY"` directly above `"HISTORICAL EXPERIMENT ARCHIVE"` creates avoidable confusion for external demo viewers!

### 4.3 Missing Functionality
- Dynamic topbar mode indicator explicitly distinguishing all three states:
  1. **Simulated Assessment Mode** (`Locally generated mock quotes — not live`),
  2. **Historical Research Archive Mode** (`Real 2026-12-05 Spike 02D observations — not current live market quotes`),
  3. **Live Market Data Status** (`Not implemented / disabled in v0.1`).

### 4.4 Recommendations
Update the top status banner and mode badge dynamically when switching workspaces, and add a crisp static status pill `LIVE MARKET DATA: DISABLED (v0.1)` so all three states are unmistakably separated at a glance.

---

## 5. Automated Testing Audit (§5)

- **`npm run typecheck` (`tsc --noEmit`):** **PASS (`0` errors)**
- **`npm test` (`vitest run`):** **PASS — `9 / 9` test files, `91 / 91` tests passed (`4.63 s`)**:
  - `tests/jupiter.test.ts` (`29/29`), `tests/spike02a.test.ts` (`15/15`), `tests/spike02d.test.ts` (`10/10`), `tests/security.test.ts` (`8/8`), `tests/rate-limit.test.ts` (`8/8`), `tests/spike02b.test.ts` (`8/8`), `tests/mvp.test.ts` (`6/6`), `tests/mvp-ui.test.ts` (`4/4`), `tests/rfq-intelligence.test.ts` (`3/3`).
- **Testing Gap:** Zero automated load/rate-limit tests (because HTTP rate limiting is not implemented yet) and no real browser E2E test execution on this host.
