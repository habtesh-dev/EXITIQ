# EXITIQ v0.1 — Phase 3C Final Acceptance Testing Report

**Project:** EXITIQ — Independent Solana Exit-Risk & Liquidity Intelligence  
**Phase:** Phase 3C — Final Acceptance & v0.1 Sign-Off (Updated with Completed Manual Browser Walkthrough)  
**Date:** 2026-12-06  
**Target URL:** `http://127.0.0.1:3000` (localhost only; zero public deployment; zero live APIs/RPC/Pyth/wallets/transactions; zero code, formula, or historical dataset modifications)  
**Test Plan Reference:** [USER_ACCEPTANCE_TEST_PLAN.md](./USER_ACCEPTANCE_TEST_PLAN.md) (`35` cases across Suites A–G)  
**Companion Sign-Off Record:** [EXITIQ_V0_1_SIGNOFF.md](./EXITIQ_V0_1_SIGNOFF.md)

---

## 1. Final Acceptance Recommendation

**APPROVED FOR CONTROLLED LOCALHOST DEMONSTRATION — FUNCTIONAL ACCEPTANCE PASSED.**

> **Scope Boundary:** This approval applies strictly to **controlled localhost demonstration (`http://127.0.0.1:3000`)** in read-only simulated + historical archive mode. Public internet deployment remains **BLOCKED** by `PUB-OPS-01`.

---

## 2. Final Acceptance Tally (`35 / 35` Cases Accounted For)

| Status | Count | Verification Source & Case IDs |
|---|---:|---|
| **PASS — Live Server / TCP / Integrity** | **10** | `UAT-A01`, `UAT-E01`, `UAT-E03`, `UAT-E04`, `UAT-F01`, `UAT-F02`, `UAT-F03`, `UAT-F04`, `UAT-F06`, `UAT-F07` |
| **PASS — Manual User Browser Walkthrough** | **20** | `UAT-A02`–`A04`, `UAT-B01`–`B08`, `UAT-C01`–`C04`, `UAT-D01`–`D04`, `UAT-E02` |
| **FAIL** | **0** | None (`0` open functional, API, calculation, or security defects) |
| **NOT TESTED (Not Performed — Not Failed)** | **5** | Responsive layout checks (`3`: `UAT-G01` separate formal desktop viewport/responsive check, `UAT-G02` tablet layout, `UAT-G03` mobile layout) plus DevTools-specific checks not separately executed in the manual walkthrough (`2`: `UAT-D05` DevTools network-blocking archive retry, `UAT-F05` dedicated browser XSS `<img src=x>` injection) |

---

## 3. Verification Evidence (Distinguishing Automated vs. Manual Confirmation)

### 3.1 Completed Manual Browser Walkthrough Confirmation (User-Verified on `http://127.0.0.1:3000`)
Automated Chrome DevTools MCP remained unavailable on this host (`ENOENT` on `<LOCAL_CHROME_USER_DATA>\DevToolsActivePort`). Functional browser acceptance was completed via a **manual user browser walkthrough** confirming all `10` core functional checks:
1. Dashboard loads and navigation works.
2. JUP assessment works.
3. RAY assessment works.
4. JitoSOL assessment works.
5. Charts, tables and assessment history work.
6. Copy buttons work.
7. Historical JUP and RAY archive works.
8. Simulated and historical banners switch correctly.
9. Invalid input and ORCA are rejected safely.
10. No unexpected JavaScript errors were observed.

### 3.2 Checks Explicitly Documented as Not Tested (Not Failed)
- **Tablet layout (`UAT-G02`):** Not tested (not performed).
- **Mobile layout (`UAT-G03`):** Not tested (not performed).
- **Separate formal desktop viewport/responsive check (`UAT-G01`):** Not tested (not performed).
- **DevTools-specific automated checks (`UAT-D05` network-blocking retry & `UAT-F05` dedicated browser XSS payload injection):** Not separately performed in the manual browser walkthrough (underlying error/retry hooks, `esc()` escaping across all `10` DOM sinks, strict `script-src 'self'` CSP, and invalid input/ORCA rejection are verified statically and via automated tests).

### 3.3 Live Localhost Server & Phase 3B Verification (Automated / Live TCP)
- **Port `127.0.0.1:3000` Status:** Live `GET http://127.0.0.1:3000/api/health` returned `HTTP 200` with `storage.journal_mode="wal"` and active `rate_limits`; duplicate-port startup confirmed clean `EADDRINUSE` exit `1` (`UAT-ISSUE-03`).
- **`UAT-F04` (Live TCP — PASS):** All `5` HTTP security headers verified; `70,000`-byte (`> 64 KiB`) `POST /api/assessments` returned clean `HTTP 413` JSON (`{ "error": "Request body exceeded maximum allowed size (65536 bytes)" }`).
- **`UAT-E03` (Live TCP — PASS):** `window_end_utc <= Date.now()`; `age_seconds_at_read` advanced `0 -> 2` after `2.1 s`.
- **`UAT-F01`–`F03`, `UAT-F06`–`F07` (Live TCP — PASS):** `403` on `/execute`, `/build`, `/submit`, `/sign`, `/wallet`; `400` on `taker`; path traversal blocked; `415` on `text/plain`, `403` on foreign `Origin`, `429` + `Retry-After` + `X-Forwarded-For` anti-spoofing, `HEAD`/`OPTIONS`, cached archive (`~0.7–1.1 ms`), SQLite WAL + FIFO cap (`250`).

---

## 4. Suite-by-Suite Final Matrix (`35 / 35`)

| Suite | Case IDs | Final Status | Source / Notes |
|---|---|---|---|
| **Suite A** (Startup & Health) | `UAT-A01` | **PASS** | Automated live localhost TCP check. |
| **Suite A** (Load, Navigation, Banners & Console) | `UAT-A02`, `UAT-A03`, `UAT-A04` | **PASS** | Manual user browser walkthrough (dashboard loads, navigation works, banners switch correctly, no unexpected JS errors observed). |
| **Suite B** (Simulated Assessment Workflow) | `UAT-B01`–`UAT-B08` (`8` cases) | **PASS** | Manual user browser walkthrough (JUP/RAY/JitoSOL assessments, invalid input & ORCA rejected safely, charts, tables, copy buttons) + live API verification. |
| **Suite C** (RFQ Concentration & Router-Switching) | `UAT-C01`–`UAT-C04` (`4` cases) | **PASS** | Manual user browser walkthrough (JUP/RAY/JitoSOL assessments, charts, tables) + live API verification. |
| **Suite D** (Historical Spike 02D Archive & 3-State Banner) | `UAT-D01`–`UAT-D04` (`4` cases) | **PASS** | Manual user browser walkthrough (Historical JUP & RAY archive works, simulated/historical banners switch correctly, copy buttons work) + live cached API verification. |
| **Suite D** (DevTools Network-Blocking Retry) | `UAT-D05` | **NOT TESTED** | Not performed (DevTools network blocking unavailable; frontend retry UI verified in automated source assertions). |
| **Suite E** (SQLite Persistence, Freshness & Immutability) | `UAT-E01`, `UAT-E03`, `UAT-E04` | **PASS** | Automated live TCP & SHA-256 verification. |
| **Suite E** (Assessment History UI) | `UAT-E02` | **PASS** | Manual user browser walkthrough (assessment history works) + live `pair_id` API check. |
| **Suite F** (Server Security, Rate Limits & Caching) | `UAT-F01`, `UAT-F02`, `UAT-F03`, `UAT-F04`, `UAT-F06`, `UAT-F07` | **PASS** | Automated live localhost TCP checks. |
| **Suite F** (Dedicated Browser XSS Injection) | `UAT-F05` | **NOT TESTED** | Not separately performed in browser (all `10` DOM sinks escaped via `esc()`, strict `script-src 'self'` CSP verified, and invalid input/ORCA rejected safely in browser). |
| **Suite G** (Desktop, Tablet & Mobile Responsive Checks) | `UAT-G01`, `UAT-G02`, `UAT-G03` | **NOT TESTED** | Responsive testing not performed (not failed). |

---

## 5. Preserved Automated & Integrity Baseline

- **Node.js Version:** `v25.9.0`
- **`npm run typecheck` (`tsc --noEmit`):** **PASS (`0` errors)**
- **`npm test` (`vitest run` over live localhost TCP sockets):** **PASS — `11 / 11` test files, `100 / 100` tests passed** (`0` failed, `0` skipped).
- **Historical Research Datasets (`data/`):** All **`18 / 18`** Spike 01–02D files verified bit-for-bit unchanged via SHA-256 hashes.
- **Security & Methodology Invariants:** Zero live API/RPC/Pyth/wallet/execution calls, zero new runtime dependencies, zero formula changes, and all Phase 2/3B security controls preserved intact.
