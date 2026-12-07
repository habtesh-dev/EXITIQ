# EXITIQ v0.1 — Public Demo Blockers & Phase 2 Hardening Roadmap

**Project:** EXITIQ — Independent Solana Exit-Risk & Liquidity Intelligence  
**Audit Phase:** Updated after Phase 3C Final Acceptance & Completed Manual Browser Walkthrough  
**Date:** 2026-12-06  
**Verdict:** **APPROVED FOR CONTROLLED LOCALHOST DEMONSTRATION — FUNCTIONAL ACCEPTANCE PASSED** *(responsive layout testing not performed / not failed)* · **BLOCKED FOR PUBLIC INTERNET EXPOSURE (`PUB-OPS-01`)** — Zero open code/API/security/math defects (`100 / 100` Vitest tests PASS, `0` TypeScript errors, `18 / 18` historical dataset SHA-256 hashes unchanged, `10 / 10` live server UAT cases PASS, `10 / 10` manual browser functional checks confirmed).  
**Companion Reports:**
- [PUBLIC_DEMO_READINESS_AUDIT.md](./PUBLIC_DEMO_READINESS_AUDIT.md)
- [SECURITY_READINESS_AUDIT.md](./SECURITY_READINESS_AUDIT.md)
- [USER_ACCEPTANCE_TEST_PLAN.md](./USER_ACCEPTANCE_TEST_PLAN.md)
- [PHASE2_HARDENING_PLAN.md](./PHASE2_HARDENING_PLAN.md)
- [PHASE3A_BROWSER_UAT_RESULTS.md](./PHASE3A_BROWSER_UAT_RESULTS.md)
- [PHASE3A_UAT_ISSUES.md](./PHASE3A_UAT_ISSUES.md)
- [PHASE3B_DEFECT_REMEDIATION.md](./PHASE3B_DEFECT_REMEDIATION.md)
- [PHASE3C_FINAL_ACCEPTANCE.md](./PHASE3C_FINAL_ACCEPTANCE.md)
- [EXITIQ_V0_1_SIGNOFF.md](./EXITIQ_V0_1_SIGNOFF.md)
- [MVP_IMPLEMENTATION_PROGRESS.md](./MVP_IMPLEMENTATION_PROGRESS.md)

---

## 0. Current Blocker Status After Phase 2, Phase 3A & Phase 3B (2026-12-06)

### Closed in Phase 2 & Phase 3B (Verified by `100 / 100` Tests Including Live TCP Sockets)
- `SEC-01` (Bounded sliding-window rate limiting + `429` + `Retry-After` + `XFF` anti-spoofing) — **CLOSED (Phase 2)**
- `SEC-02` (SQLite `WAL` mode + `busy_timeout = 3000` + deterministic FIFO cap `250` rows) — **CLOSED (Phase 2)**
- `SEC-03` (Immutable startup/cached `GET`/`HEAD` `/api/research/spike02d`, `~0.7–1.1 ms` live) — **CLOSED (Phase 2)**
- `SEC-04` (Generic `500` masking + `redactSecrets()` Bearer-token fix) — **CLOSED (Phase 2)**
- `SEC-05` (`Content-Type: application/json` `415` + same-origin `Origin` `403` + `HEAD`/`OPTIONS`) — **CLOSED (Phase 2)**
- `SEC-06` (Explicit `http.Server` timeouts + `PORT` validation) — **CLOSED (Phase 2)**
- `OPS-01` (`package.json` `engines.node >= 22.5.0` + startup version check) — **CLOSED (Phase 2)**
- `FUNC-01`, `CLARITY-01`, `DOC-01` (Frontend error/retry UI, dynamic 3-state top banner + `LIVE MARKET DATA: DISABLED (v0.1)`, updated `README.md`, `.gitignore`, `SECURITY.md`) — **IMPLEMENTED (Phase 2; awaiting final live browser UAT confirmation)**
- `UAT-ISSUE-01` (Live TCP `HTTP 413` JSON flush for declared & chunked `> 64 KiB` bodies + safe client disconnect handling) — **CLOSED (Phase 3B)**
- `UAT-ISSUE-02` (Backward-anchored deterministic simulated freshness timestamps so `window_end_utc <= Date.now()` and `age_seconds_at_read` advances accurately) — **CLOSED (Phase 3B)**
- `UAT-ISSUE-03` (Clean `server.on("error")` `EADDRINUSE` handling with actionable `PORT=` diagnostic) — **CLOSED (Phase 3B)**
- `UAT-BLOCKER-01` (Core functional browser UAT on `http://127.0.0.1:3000` — dashboard load & navigation, JUP/RAY/JitoSOL assessments, charts/tables/history, copy buttons, Historical JUP & RAY archive, simulated/historical banner switching, safe invalid-input & ORCA rejection, zero unexpected JS errors) — **CLOSED FOR CONTROLLED LOCALHOST DEMO via Completed Manual Browser Walkthrough (2026-12-06)** *(responsive layout checks `UAT-G01`–`G03` documented as not tested, not failed)*

### Open Remaining Limitations & Public-Deployment Blockers

| Blocker / Note ID | Priority | Scope | Status & Detail | Closure Requirement |
|---|---|---|---|---|
| **PUB-OPS-01** | **P0 (Public Only)** | Public Deployment Only | **BLOCKED:** No TLS-terminating reverse proxy, explicit `allowedOrigins` / `trustedProxyIps` deployment config, or multi-user session-scoped history isolation (currently single shared localhost SQLite history). | Required before any separately authorized public deployment; NOT a blocker for controlled localhost demonstration. |
| **UAT-RESP-01** | **P1 (Public / Non-Blocking Localhost Note)** | Responsive Viewports | **NOT TESTED (not failed):** Tablet layout (`UAT-G02`), mobile layout (`UAT-G03`), and a separate formal desktop viewport/responsive check (`UAT-G01`) were not performed during the manual browser walkthrough. | Recommended before any multi-device external or public demonstration. |

---

## 1. Release Gate Summary

| Environment | Current Status | Gate Requirement |
|---|---|---|
| **Controlled Localhost Demo (`127.0.0.1:3000`, Node `>= 22.5`)** | **READY (with caveats)** | Operator runs locally on Node `>= 22.5` and verbally notes `CLARITY-01` when switching to Historical Spike 02D tab. |
| **Controlled Public Demo (TLS reverse proxy, external reviewers)** | **BLOCKED** | Must resolve all **P0 Hard Blockers (`6`)** and recommended **P1 Blockers (`4`)**, then pass full [USER_ACCEPTANCE_TEST_PLAN.md](./USER_ACCEPTANCE_TEST_PLAN.md). |
| **Live Read-Only Market Quote Mode** | **OUT OF SCOPE (NOT AUTHORIZED)** | Requires separate project-lead authorization, API key/budget governance, and live provider circuit breakers. |

---

## 2. Prioritized Blocker Register

### 2.1 P0 — Hard Blockers (Must Fix Before Any Public Demo Exposure)

| Blocker ID | Severity | Source Audit | Exact Location | Verified Issue | Concrete Closure Acceptance Criteria |
|---|---|---|---|---|---|
| **SEC-01** | **CRITICAL** | Security | `src/mvp/server.ts` | Zero HTTP rate limiting on `POST /api/assessments` (runs up to `60` simulated quotes + Zod + synchronous SQLite write per request) and `GET /api/research/spike02d`. | Implement sliding-window per-IP + global rate limiting (e.g., `10 POST/min/IP`, `60 GET/min/IP`, configurable via env, optional trusted-proxy `X-Forwarded-For` opt-in) returning `HTTP 429` + `Retry-After` header, covered by automated tests. |
| **SEC-02** | **HIGH** | Security | `src/mvp/database.ts` | Live `data/mvp/exitiq_mvp.sqlite` is `446,464` bytes for `3` rows (`~148 KB`/row), uses default `journal_mode = "delete"`, no `busy_timeout`, and zero row retention cap (`~7,000` POSTs ≈ `1 GB`). | Enable `PRAGMA journal_mode = WAL` and `PRAGMA busy_timeout = 3000`, enforce a deterministic FIFO retention cap (e.g., max `250` rows, configurable), and verify DB size stays bounded under repeated inserts in Vitest. |
| **SEC-03** | **HIGH** | Security | `src/mvp/server.ts:219`, `src/mvp/historical-02d.ts` | Every `GET /api/research/spike02d` synchronously reads `4` JSON files (`791,666` bytes total), parses JSON, runs full Zod validation, and recomputes all metrics on the Node event loop. | Load, validate, and `Object.freeze()` the Historical Spike 02D archive payload once at server startup (or lazily cached once in memory), eliminating repeated synchronous disk I/O and CPU amplification. |
| **SEC-04** | **MEDIUM** | Security | `src/mvp/server.ts:340` | Catch-all `HTTP 500` handler returns `unexpected.message` directly to clients, risking leakage of local filesystem paths or SQLite internals. | Return a fixed generic `{ error: "Internal server error" }` payload on unexpected `500` errors while logging structured diagnostics server-side only (passing through `redactSecrets()`). |
| **SEC-05** | **MEDIUM** | Security | `src/mvp/server.ts` | `POST /api/assessments` accepts arbitrary `Content-Type` (allowing cross-origin `text/plain` simple POST CSRF without preflight), enforces no `Origin` check, and lacks `HEAD` / `OPTIONS` support. | Enforce `Content-Type: application/json` (`415 Unsupported Media Type` otherwise), validate `Origin` against same-origin / explicit allowlist on `POST` (`403` on foreign origins), and support `HEAD /api/health` (`200`). |
| **OPS-01** | **HIGH** | Integrity | `package.json` (`engines.node`) | Declares `"node": ">=20.0.0"`, but `src/mvp/database.ts` imports `node:sqlite`, which does not exist in Node `20.x` (requires Node `>= 22.5.0`; verified on `v25.9.0`). | Update `package.json` `engines.node` to `">=22.5.0"`, add a clean startup version check in `src/mvp/start-server.ts`, and document Node `>= 22.5.0` explicitly in `README.md`. |

---

### 2.2 P1 — High-Priority Demo Quality, UX Clarity & Operational Polish

| Blocker ID | Severity | Source Audit | Exact Location | Verified Issue | Concrete Closure Acceptance Criteria |
|---|---|---|---|---|---|
| **SEC-06** | **MEDIUM** | Security | `src/mvp/server.ts`, `src/mvp/start-server.ts` | No explicit `requestTimeout`, `headersTimeout`, `keepAliveTimeout`, or `maxHeadersCount` set on `http.Server`; `PORT` env var not range-validated (`NaN` / out-of-range possible). | Set explicit server timeouts (`requestTimeout: 10_000`, `headersTimeout: 5_000`, `keepAliveTimeout: 5_000`), validate `PORT` as integer `1–65535`, and preserve default `HOST=127.0.0.1`. |
| **FUNC-01** | **MEDIUM** | Functional | `public/app.js` | `init()`, `loadHistory()`, `loadAssessmentById()`, and `switchWorkspace('historical02d')` lack `try/catch` and non-`200` error UI; a failed `/api/research/spike02d` fetch leaves `"Loading read-only Historical Spike 02D archive…"` stuck indefinitely. | Wrap all frontend `fetch()` paths in `try/catch` + `res.ok` checks, render accessible inline error alerts (including rate-limit `429` messaging), and provide a one-click Retry button. |
| **CLARITY-01** | **MEDIUM** | Clarity | `public/index.html`, `public/app.js` | Static amber `SIMULATED MOCK DATA ONLY` banner & `SIMULATED MODE` pill remain visible when viewing the real `2026-12-05` Historical Spike 02D archive, creating a direct contradiction with `"HISTORICAL EXPERIMENT ARCHIVE"` right below it. | Dynamically switch the top status banner and mode badge between **Simulated Assessment Mode** and **Historical Research Archive Mode (2026-12-05 UTC)**, and display a constant `LIVE MARKET DATA: DISABLED (v0.1)` pill so all three states are unmistakable. |
| **DOC-01** | **LOW-MED** | Integrity | `README.md`, `.gitignore`, `package.json`, `reports/` | `README.md` still describes Spike 01 only; `package.json` still uses Spike 01 name; `.gitignore` omits `data/mvp/*.sqlite*`; missing `SECURITY.md` and reverse-proxy deployment runbook; no real browser UAT execution log yet. | Update `README.md` for EXITIQ MVP v0.1, add `data/mvp/*.sqlite*` to `.gitignore`, add `SECURITY.md` + offline reverse-proxy deployment checklist, and execute & log real browser UAT (`Suite A–G`). |

---

### 2.3 P2 — Post-Demo / Defense-in-Depth Enhancements (Non-Blocking)

| Item ID | Priority | Area | Description |
|---|---|---|---|
| **SEC-07** | P2 (Low) | Security | Replace inline `style="width:...%"` attributes in `public/app.js` with CSS classes / CSS custom properties or SVG bars so `style-src 'unsafe-inline'` can be removed from CSP. |
| **UX-01** | P2 (Low) | Functional | Add a `Copy Historical 02D Summary` button stamped `HISTORICAL EXPERIMENT ARCHIVE (2026-12-05 UTC) — NOT CURRENT LIVE MARKET QUOTES`. |
| **UX-02** | P2 (Low) | Functional | Either scope history by browser session or clearly label the sidebar `"Shared Public Demo History (Latest N Runs)"` and add optional pagination (`offset`) to `GET /api/assessments`. |
| **QA-01** | P2 (Low) | Testing | Add automated headless browser E2E checks (Playwright / CDP) covering desktop, tablet, and mobile viewports once browser automation is enabled on the host or CI runner. |

---

## 3. Recommended Next Implementation Milestone

### Milestone: **Public Demo Readiness — Phase 2 (Offline Hardening & Polish Sprint)**
- **Mode:** Strictly offline (zero live API, RPC, Pyth, wallet, or transaction execution code; zero modifications to historical Spike 01–02D datasets, calculation formulas, or prior reports).
- **Zero New Dependencies Required:** All `6` P0 blockers and `4` P1 blockers can be resolved cleanly using Node built-ins (`node:http`, `node:sqlite`, `Map`-based sliding-window rate limiter) and vanilla JS/CSS.
- **Scope of Phase 2 Deliverables:**
  1. Harden `src/mvp/server.ts` & `src/mvp/start-server.ts` (`SEC-01`, `SEC-03`, `SEC-04`, `SEC-05`, `SEC-06`, `OPS-01`).
  2. Harden `src/mvp/database.ts` with `WAL`, `busy_timeout`, and FIFO retention cap (`SEC-02`).
  3. Fix frontend error handling & 3-state mode banner clarity in `public/index.html` and `public/app.js` (`FUNC-01`, `CLARITY-01`, plus optional `UX-01`/`UX-02`).
  4. Update `package.json`, `.gitignore`, `README.md`, and add `SECURITY.md` (`OPS-01`, `DOC-01`).
  5. Add automated Vitest tests covering `429` rate limiting, cached archive reads, SQLite FIFO pruning, `415`/`403` CSRF defense, generic `500` masking, and `HEAD /api/health`.
  6. Execute full manual browser UAT ([USER_ACCEPTANCE_TEST_PLAN.md](./USER_ACCEPTANCE_TEST_PLAN.md)) and record sign-off before any public reverse-proxy deployment.

---

## 4. Epistemic Assessment

### Verified Facts
- Every P0 and P1 finding above (`SEC-01`–`SEC-06`, `OPS-01`, `FUNC-01`, `CLARITY-01`, `DOC-01`) was verified directly by reading source files, inspecting live `data/mvp/exitiq_mvp.sqlite` (`446,464` B, `3` rows, `journal_mode: 'delete'`), measuring `791,666` B of Spike 02D JSON read per archive request, and running `npm run typecheck` + `npm test` (`91 / 91` pass).
- No calculation formulas, historical datasets, or live endpoints need to change to resolve any P0 or P1 blocker.

### Potential Risks
- Exposing the current unhardened localhost build via a tunnel (e.g., ngrok, Cloudflare Tunnel) or VPS without completing Phase 2 exposes the host to trivial single-client CPU/disk DoS (`SEC-01`–`SEC-03`), cross-origin POST abuse (`SEC-05`), and potential confusion among external reviewers on the Historical 02D view (`CLARITY-01`).
- Deploying behind a reverse proxy without deciding how client IPs are extracted (`socket.remoteAddress` vs. trusted proxy header) could cause all public users to share one rate-limit bucket if misconfigured.

### Missing Functionality
- Server-side rate limiting, startup caching for the Historical 02D payload, SQLite retention pruning + WAL mode, strict `Content-Type`/`Origin` enforcement, sanitized `500` responses, explicit server timeouts, frontend fetch error recovery UI, dynamic 3-state mode banner, updated `README.md`, and `SECURITY.md`.

### Recommendations
1. **Do NOT expose EXITIQ v0.1 publicly** until Phase 2 resolves all `6` P0 blockers and `4` P1 blockers.
2. **Authorize Phase 2 (Offline Hardening Sprint)** as the immediate next milestone, preserving the zero-external-dependency, zero-live-API architecture.
3. Defer **Live Read-Only Quote Integration** until after the controlled public demo is hardened, reviewed, and explicitly approved for live API spend/rate-limit governance.
