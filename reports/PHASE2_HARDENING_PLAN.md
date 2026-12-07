# EXITIQ v0.1 — Phase 2 Offline Public-Demo Hardening Implementation Plan

**Project:** EXITIQ — Independent Solana Exit-Risk & Liquidity Intelligence  
**Phase:** Phase 2 — Offline Public-Demo Hardening & Polish (Localhost Demo Readiness)  
**Date:** 2026-12-06  
**Operating Boundary:** Strictly offline — zero live API/RPC/Pyth/wallet/execution calls, zero public deployment, zero new runtime dependencies, zero modifications to historical Spike 01–02D datasets, calculation formulas, or prior research reports.

---

## Implementation Plan

| Track | Phase 1 IDs | Target Files | Planned Changes |
|---|---|---|---|
| **1. HTTP Rate Limiting** | `SEC-01` | `src/mvp/http-rate-limit.ts` (new), `src/mvp/server.ts` | Bounded in-memory sliding-window rate limiter with separate per-IP and global budgets for write (`POST /api/assessments`: `10/min/IP`, `60/min` global) and read (`GET/HEAD /api/*`: `60/min/IP`, `300/min` global), `HTTP 429` + integer `Retry-After` headers, deterministic expiry cleanup + bounded client-IP tracking (`maxTrackedIps = 1000`), and strict socket-IP resolution (ignores `X-Forwarded-For` / forwarded headers unless `trustProxy` is explicitly enabled and the peer is in `trustedProxyIps`). |
| **2. Archive Caching & Error/CSRF/Timeout Hardening** | `SEC-03`, `SEC-04`, `SEC-05`, `SEC-06`, `OPS-01` | `src/mvp/server.ts`, `src/mvp/start-server.ts`, `src/mvp/historical-02d.ts`, `package.json` | Freeze & cache validated Historical Spike 02D payload + serialized JSON once per server instance; mask unexpected `500` errors to generic `"Internal server error"` with redacted server logs; return `413` on oversized JSON body; enforce `Content-Type: application/json` (`415`) and same-origin `Origin` (`403`) on `POST`; support `HEAD /api/health` and `HEAD` static assets; set explicit `http.Server` timeouts (`requestTimeout`, `headersTimeout`, `keepAliveTimeout`, `maxHeadersCount`); validate `PORT` (`1–65535`) and Node `>= 22.5.0` at startup; update `package.json` `engines.node` to `">=22.5.0"`. |
| **3. SQLite Persistence Hardening** | `SEC-02` | `src/mvp/database.ts` | Enable `PRAGMA journal_mode = WAL` (file-backed DBs) and `PRAGMA busy_timeout = 3000`; enforce deterministic transactional FIFO row retention cap (`maxStoredAssessments = 250` default); add Spike 02D filenames to `assertIsolatedMvpDbPath()`. |
| **4. Frontend Resilience & 3-State Clarity** | `FUNC-01`, `CLARITY-01` | `public/index.html`, `public/styles.css`, `public/app.js` | Wrap all `fetch()` flows (`init`, `loadHistory`, `loadAssessmentById`, `switchWorkspace`, `submitAssessment`) in `try/catch` + `resp.ok` handling with inline error alerts, `429 Retry-After` guidance, and Retry actions; dynamically update the top banner and mode badge between **Simulated Mode** and **Historical Spike 02D Archive (`2026-12-05 UTC`)** alongside a constant `LIVE MARKET DATA: DISABLED (v0.1)` pill; add `Copy Historical 02D Summary`. |
| **5. Docs, `.gitignore` & Security Policy** | `DOC-01` | `README.md`, `.gitignore`, `SECURITY.md` (new), `reports/MVP_IMPLEMENTATION_PROGRESS.md` | Ignore `data/mvp/*.sqlite*`; update `README.md` for EXITIQ MVP v0.1; add `SECURITY.md` documenting offline/localhost posture and hardening controls; record Phase 2 verification results in `MVP_IMPLEMENTATION_PROGRESS.md`. |
| **6. Verification & Regression Tests** | All | `tests/phase2-hardening.test.ts` (new) | Add comprehensive Vitest tests for every Phase 2 control; run `npm run typecheck` (`0` errors) and `npm test` (preserving all `91` existing tests); verify all `18` historical Spike 01–02D files remain untouched. |
