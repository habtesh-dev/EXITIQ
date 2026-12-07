# EXITIQ v0.1 — Phase 3A Browser & Localhost UAT Results

**Project:** EXITIQ — Independent Solana Exit-Risk & Liquidity Intelligence  
**Phase:** Phase 3A — Manual Browser UAT & Sign-Off Execution  
**Date:** 2026-12-06  
**Target:** Hardened Phase 2 EXITIQ MVP v0.1 (`127.0.0.1` localhost only; zero live APIs/RPC/Pyth/wallets/transactions; zero code or dataset modifications)  
**Test Plan Reference:** [USER_ACCEPTANCE_TEST_PLAN.md](./USER_ACCEPTANCE_TEST_PLAN.md) (`35` total test cases across Suites A–G)  
**Companion Issue Log:** [PHASE3A_UAT_ISSUES.md](./PHASE3A_UAT_ISSUES.md)

---

## 1. Executive UAT Summary & Sign-Off Decision

**Sign-Off Verdict: LOCALHOST DEMO SIGN-OFF NOT YET JUSTIFIED (HOLD).**

| Metric | Count | Notes |
|---|---:|---|
| **Total UAT Cases** | **35** | Suites A–G from `USER_ACCEPTANCE_TEST_PLAN.md` |
| **PASS** | **8** | `UAT-A01`, `UAT-E01`, `UAT-E04`, `UAT-F01`, `UAT-F02`, `UAT-F03`, `UAT-F06`, `UAT-F07` (live localhost HTTP/persistence/security checks) |
| **FAIL** | **2** | `UAT-E03` (simulated `window_end_utc` projected into future pins `age_seconds_at_read=0`), `UAT-F04` (`req.destroy()` closes TCP socket before `HTTP 413` flushes) |
| **BLOCKED** | **25** | All interactive browser, DOM, console, clipboard, DevTools Network, and responsive visual checks blocked because Chrome remote debugging (`DevToolsActivePort`) is disabled on this host (`ENOENT`). Per Rule 10, zero browser/visual cases are claimed as `PASS` even where their underlying HTTP APIs passed live. |
| **NOT TESTED** | **0** | Every case in Suites A–G was explicitly attempted or accounted for. |

---

## 2. Environment & Runtime Versions

- **Node.js Version:** `v25.9.0` (meets `>= 22.5.0` requirement for `node:sqlite`)
- **Installed Chrome Binary:** Google Chrome `158.0.8127.91` (`C:\Program Files\Google\Chrome\Application\chrome.exe`)
- **Chrome DevTools Connection Status:** **BLOCKED** — `ENOENT: no such file or directory, open '<LOCAL_CHROME_USER_DATA>\DevToolsActivePort'`
- **Localhost Server Ports Tested:** `127.0.0.1:3100` (initial hardened startup — port `3000` was already occupied with `EADDRINUSE`), `127.0.0.1:3103` (default limits), `127.0.0.1:3102` (rate-limit `EXITIQ_RATE_LIMIT_WRITE_PER_IP=2` & cross-process SQLite persistence check)
- **Browser Console Errors Observed:** **Unable to observe (BLOCKED — no Chrome DevTools session)**
- **Historical Dataset Integrity:** All `18 / 18` Spike 01–02D files in `data/` (`2,365,146` bytes) verified bit-for-bit identical via pre- and post-UAT SHA-256 hashes.

---

## 3. Complete Test Case Matrix (`35 / 35`)

### Suite A: Startup, Mode Boundaries & Health (`4` cases)

| ID | Status | Live Evidence / Observation |
|---|---|---|
| **UAT-A01** | **PASS** | Hardened server started cleanly on `127.0.0.1:3100` and `127.0.0.1:3103`. `GET /api/health` returned `HTTP 200` with `data_source_mode="SIMULATED_MOCK_DATA"`, `live_api_enabled=false`, `execution_enabled=false`, `storage.journal_mode="wal"`, `storage.max_stored_assessments=250`, `rate_limits.trust_proxy=false`. Invalid `PORT=not-a-port` rejected cleanly (`exit=1`). *(Note: `127.0.0.1:3000` threw unhandled `EADDRINUSE` — logged as `UAT-ISSUE-03`.)* |
| **UAT-A02** | **BLOCKED** | HTTP `200` verified live for `/`, `/styles.css`, `/dashboard-utils.js`, `/app.js`, `/api/assets`; however, live browser load, console error audit, and DevTools Network zero-external-request check could not run (`DevToolsActivePort` `ENOENT`). |
| **UAT-A03** | **BLOCKED** | Live `GET /` HTML contains `SIMULATED MOCK DATA ONLY`, `SIMULATED MODE`, and `LIVE MARKET DATA: DISABLED (v0.1)`; visual above-the-fold browser verification blocked (`DevToolsActivePort` `ENOENT`). |
| **UAT-A04** | **BLOCKED** | API responses and HTML verified free of `risk_score` / execution guarantees; full rendered browser DOM inspection across Levels 1–3 and Historical 02D blocked (`DevToolsActivePort` `ENOENT`). |

### Suite B: Simulated Assessment Core Workflow (`8` cases)

| ID | Status | Live Evidence / Observation |
|---|---|---|
| **UAT-B01** | **BLOCKED** | Live API `POST /api/assessments` returned `HTTP 201` for all 3 pairs (`JUP`, `RAY`, `JitoSOL` → `USDC`); interactive browser asset cards & Level 1–3 UI rendering blocked (`DevToolsActivePort` `ENOENT`). |
| **UAT-B02** | **BLOCKED** | Live API verified exact `BigInt` decimal `12345.678901 -> 12345678901` base units and `HTTP 400` on `"0"`, `"-50"`, `"1.1234567"`; browser input/error UI verification blocked (`DevToolsActivePort` `ENOENT`). |
| **UAT-B03** | **BLOCKED** | Live API rejected `ORCA` mint (`orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE`) with `HTTP 400`; browser custom-mint drawer & inline error box blocked (`DevToolsActivePort` `ENOENT`). |
| **UAT-B04** | **BLOCKED** | Live API verified `single_maker_rfq_concentrated`, `pure_non_rfq_amm`, and `high_churn_hybrid_stress` (`HTTP 201`); browser regime switcher & UI badge updates blocked (`DevToolsActivePort` `ENOENT`). |
| **UAT-B05** | **BLOCKED** | Interactive Level 1 / Level 2 / Level 3 / All Levels tab toggling requires a live browser (`DevToolsActivePort` `ENOENT`). |
| **UAT-B06** | **BLOCKED** | Dual-panel SVG chart rendering, independent scaling, and non-clipped label verification require a live browser (`DevToolsActivePort` `ENOENT`). |
| **UAT-B07** | **BLOCKED** | Expandable `"How to interpret this assessment"` `<details>` guide interaction requires a live browser (`DevToolsActivePort` `ENOENT`). |
| **UAT-B08** | **BLOCKED** | Browser clipboard export (`Copy Simulated Summary` / `Copy Simulated JSON`) requires a live browser (`DevToolsActivePort` `ENOENT`). |

### Suite C: RFQ Concentration Intelligence & Router-Switching (`4` cases)

| ID | Status | Live Evidence / Observation |
|---|---|---|
| **UAT-C01** | **BLOCKED** | Live API returned `concentration_level="HIGH_SINGLE_MAKER_CONCENTRATION"` and `pure_amm_depth_claim_permitted=false` on `single_maker_rfq_concentrated`; Level 2 UI rendering blocked. |
| **UAT-C02** | **BLOCKED** | Live API returned `concentration_level="DISPERSED_OR_NON_RFQ"` and `pure_amm_depth_claim_permitted=true` on `pure_non_rfq_amm`; Level 2 UI rendering blocked. |
| **UAT-C03** | **BLOCKED** | Live API confirmed `7` quarantined `hybrid_or_unidentifiable` brackets with `bracketed_sensitivity_bps=null` on `high_churn_hybrid_stress`; browser table/cards blocked. |
| **UAT-C04** | **BLOCKED** | Plain-language router-switching transition table rendering requires a live browser (`DevToolsActivePort` `ENOENT`). |

### Suite D: Historical Technical Spike 02D Research Archive (`5` cases)

| ID | Status | Live Evidence / Observation |
|---|---|---|
| **UAT-D01** | **BLOCKED** | Live `GET`/`HEAD` `/api/research/spike02d` returned `HTTP 200` (`1.1 ms` / `0.7 ms`) with `is_live_market_data=false`; browser workspace tab rendering blocked. |
| **UAT-D02** | **BLOCKED** | Live API verified Arm 1 (`JUP`) `39/40` `FkaLnX`, `1/40` strict `250k JUP` (`-19.33 bps`), `180/180` HTTP `200`; browser Arm 1 rendering blocked. |
| **UAT-D03** | **BLOCKED** | Live API verified Arm 2 (`RAY`) `-12.64 bps` (`10k`) and `-40.75 bps` (`50k`); browser Arm 1 ↔ Arm 2 tab switching blocked. |
| **UAT-D04** | **BLOCKED** | Dynamic top-banner/badge switch (`SIMULATED MOCK DATA ONLY` ↔ `HISTORICAL EXPERIMENT ARCHIVE (2026-12-05 UTC)`) requires a live browser (`DevToolsActivePort` `ENOENT`). |
| **UAT-D05** | **BLOCKED** | Archive fetch failure + `Retry Archive Load` recovery via DevTools network blocking requires a live browser (`DevToolsActivePort` `ENOENT`). |

### Suite E: SQLite Persistence, History & Dataset Isolation (`4` cases)

| ID | Status | Live Evidence / Observation |
|---|---|---|
| **UAT-E01** | **PASS** | Assessment `b52a1c6e-b40d-4894-a2f6-520f1af9ad44` created on hardened process `:3103` was reloaded with `HTTP 200` from SQLite WAL by an independent hardened server process on `:3102`. |
| **UAT-E02** | **BLOCKED** | Live API `GET /api/assessments?pair_id=ray_usdc` passed (`4` `ray_usdc`-only rows); browser sidebar filter dropdown interaction blocked (`DevToolsActivePort` `ENOENT`). |
| **UAT-E03** | **FAIL** | Live reload of `562c8004-f782-484c-a05c-e71cae6ef69e` immediately and again after `2.1 s` returned `age_seconds_at_read = 0` on both reads. Root cause: `runSimulatedMvpAssessment()` advances `simElapsedMs` forward from `Date.now()`, placing `window_end_utc` ~90–150 s in the future so `Math.max(0, floor((now - endMs)/1000))` stays pinned at `0`. Logged as **`UAT-ISSUE-02`**. |
| **UAT-E04** | **PASS** | All `18 / 18` historical dataset files in `data/` matched pre-UAT SHA-256 hashes identically after UAT completion. |

### Suite F: Security, Negative & Resilience Checks (`7` cases)

| ID | Status | Live Evidence / Observation |
|---|---|---|
| **UAT-F01** | **PASS** | Live `POST` requests to `/api/execute`, `/api/build`, `/api/submit`, `/api/sign`, and `/api/wallet` all returned `HTTP 403`. |
| **UAT-F02** | **PASS** | Live `POST /api/assessments` with forbidden `taker` key returned `HTTP 400` with zero DB inserts. |
| **UAT-F03** | **PASS** | Live path-traversal requests `/..%2fpackage.json` (`403`) and `/%00index.html` (`404`) were cleanly blocked. |
| **UAT-F04** | **FAIL** | All `5` HTTP security headers (`nosniff`, `DENY`, `no-referrer`, `no-store`, strict `script-src 'self'` CSP) passed live; **however**, sending a `70,000`-byte (`> 64 KiB`) JSON body to `POST /api/assessments` caused the live Node server to close the TCP socket (`UND_ERR_SOCKET`, `bytesRead: 0`) before flushing `HTTP 413 Payload Too Large` because `readBoundedJsonBody()` calls `req.destroy()` synchronously before `sendJson(res, 413, ...)` completes. Logged as **`UAT-ISSUE-01`**. |
| **UAT-F05** | **BLOCKED** | Browser-side XSS payload (`<img src=x onerror=alert(1)>`) submission and zero-execution DOM inspection require a live browser (`DevToolsActivePort` `ENOENT`). |
| **UAT-F06** | **PASS** | Live probes on hardened instance `:3102` (`EXITIQ_RATE_LIMIT_WRITE_PER_IP=2`) verified `HEAD /api/health` (`200`, empty body), `OPTIONS /api/assessments` (`204`, `Allow`, no wildcard CORS), `Content-Type: text/plain` (`415`), foreign `Origin: https://evil.example` (`403`), and 3rd `POST` with spoofed `X-Forwarded-For: 1.2.3.4` (`429`, `Retry-After: 60`). |
| **UAT-F07** | **PASS** | Live `GET /api/research/spike02d` served from immutable cache in `1.1 ms` then `0.7 ms` (`HEAD 200`); `GET /api/health` confirmed SQLite `journal_mode="wal"` and `max_stored_assessments=250` (FIFO pruning additionally verified in Vitest `tests/phase2-hardening.test.ts`). |

### Suite G: Responsive Layout & Visual Inspection (`3` cases)

| ID | Status | Live Evidence / Observation |
|---|---|---|
| **UAT-G01** | **BLOCKED** | Desktop (`1440 × 900`) live visual layout inspection blocked (`DevToolsActivePort` `ENOENT`). |
| **UAT-G02** | **BLOCKED** | Tablet (`768 × 1024`) live visual layout inspection blocked (`DevToolsActivePort` `ENOENT`). |
| **UAT-G03** | **BLOCKED** | Mobile (`390 × 844`) live visual layout inspection blocked (`DevToolsActivePort` `ENOENT`). |
