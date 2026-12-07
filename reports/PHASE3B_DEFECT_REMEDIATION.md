# EXITIQ v0.1 — Phase 3B UAT Defect Remediation Report

**Project:** EXITIQ — Independent Solana Exit-Risk & Liquidity Intelligence  
**Phase:** Phase 3B — Narrowly Scoped Localhost UAT Defect Remediation  
**Date:** 2026-12-06  
**Scope:** Resolve `UAT-ISSUE-01` (P0), `UAT-ISSUE-02` (P1), and `UAT-ISSUE-03` (P2) discovered during Phase 3A live localhost UAT. Zero live APIs/RPC/Pyth/wallets/transactions, zero public deployment, zero new runtime dependencies, zero modifications to historical datasets or calculation formulas.  
**Companion Reports:**
- [PHASE3A_BROWSER_UAT_RESULTS.md](./PHASE3A_BROWSER_UAT_RESULTS.md)
- [PHASE3A_UAT_ISSUES.md](./PHASE3A_UAT_ISSUES.md)
- [PUBLIC_DEMO_BLOCKERS.md](./PUBLIC_DEMO_BLOCKERS.md)
- [MVP_IMPLEMENTATION_PROGRESS.md](./MVP_IMPLEMENTATION_PROGRESS.md)

---

## 1. Remediated Defects Summary

| Issue ID | Priority | File Changed | Root Cause | Fix Implemented | Status |
|---|---|---|---|---|---|
| **UAT-ISSUE-01** | **P0** | [src/mvp/server.ts](../src/mvp/server.ts) | `readBoundedJsonBody()` called `req.destroy()` synchronously upon exceeding `64 KiB`, tearing down the live TCP socket (`UND_ERR_SOCKET`, `bytesRead: 0`) before `sendJson(res, 413, ...)` could flush `HTTP 413 Payload Too Large` to the client. | Added upfront declared `Content-Length > 65,536` fast-path rejection without buffering; switched streaming overflow handling to clear `chunks`, call `req.pause()`, clean up listeners, and reject with `PayloadTooLargeError` without calling `req.destroy()`; added `ClientDisconnectedError` handling for abrupt mid-body client disconnects (`aborted`/`close`) and `res.writableEnded || res.destroyed` guards in `sendJson`/`sendPreSerializedJson`; set `Connection: close` before flushing `HTTP 413` JSON so clients reliably receive the full `413` response without keep-alive desynchronization. Preserved the exact `64 KiB` (`65,536` B) limit. | **CLOSED** |
| **UAT-ISSUE-02** | **P1** | [src/mvp/assessment-service.ts](../src/mvp/assessment-service.ts) | `runSimulatedMvpAssessment()` initialized `simElapsedMs = 0` at `baseEpochMs = Date.now()` and advanced the fake clock forward (`+2,500 ms`/quote + `10 s`/sweep), placing `window_end_utc` ~60–150 s into the future so `refreshAssessmentFreshness()` clamped `age_seconds_at_read` to `0` for ~1–2.5 minutes after creation. | Collected simulated triplets during the deterministic sweep loop, recorded `totalSimulatedSpanMs = simElapsedMs`, and anchored every simulated observation timestamp and window boundary backward by `totalSimulatedSpanMs` (`window_start_utc = baseEpochMs - totalSimulatedSpanMs`, `window_end_utc = baseEpochMs`, `assessment_timestamp_utc = window_end_utc`) before calling `evaluateSpike02DBracket()`. Relative bracket spans (`bracket_span_ms`), linear time-interpolation weights, PRNG outputs, and exact `BigInt` calculations remain bit-for-bit identical; `age_seconds_at_read` starts at `0`, never goes negative on future timestamps, and advances realistically on repeated reads. Historical Spike 02D archive timestamps remain untouched. | **CLOSED** |
| **UAT-ISSUE-03** | **P2** | [src/mvp/start-server.ts](../src/mvp/start-server.ts) | `startMvpServerFromEnv()` invoked `server.listen()` without a `server.on("error", ...)` listener, causing `EADDRINUSE` on occupied ports (e.g., `127.0.0.1:3000`) to throw an unhandled Node `'error'` event stack trace. | Exported and attached `attachServerStartupErrorHandler()`, which logs a concise actionable diagnostic for `EADDRINUSE` (`Stop the existing process or set PORT=<available-port> and retry`), preserves clear error code + message visibility for all unexpected startup failures, closes SQLite cleanly, and exits with code `1`. | **CLOSED** |

---

## 2. Files Changed & Tests Added

### Modified Application Files (`3`)
1. [src/mvp/server.ts](../src/mvp/server.ts) — `UAT-ISSUE-01` (`readBoundedJsonBody`, `ClientDisconnectedError`, `sendJson`/`sendPreSerializedJson` closed-stream guards, `Connection: close` on `HTTP 413`).
2. [src/mvp/assessment-service.ts](../src/mvp/assessment-service.ts) — `UAT-ISSUE-02` (backward-anchored deterministic simulated window timestamps).
3. [src/mvp/start-server.ts](../src/mvp/start-server.ts) — `UAT-ISSUE-03` (`attachServerStartupErrorHandler` for `EADDRINUSE` and unexpected startup failures).

### New Regression Test Suite (`1` file, `3` comprehensive tests)
- [tests/phase3b-remediation.test.ts](../tests/phase3b-remediation.test.ts):
  1. **`UAT-ISSUE-01` Live TCP Test:** Binds a real `http.Server` on `127.0.0.1:0` and verifies:
     - `POST /api/assessments` with declared `Content-Length` (`70,000` B `> 64 KiB`) via live `fetch()` receives `HTTP 413` with valid JSON error and `0` assessments stored.
     - Streaming `Transfer-Encoding: chunked` `POST /api/assessments` (`70,000` B, no `Content-Length`) via `node:http` receives `HTTP 413` with valid JSON error and `0` assessments stored.
     - Abrupt mid-request raw TCP socket disconnect is handled safely without crashing the server.
     - Subsequent valid `POST /api/assessments` (`50,000 JUP`, `3` sweeps) succeeds with `HTTP 201` and persists `1` row.
  2. **`UAT-ISSUE-02` Simulated Freshness & Determinism Test:** Verifies `window_end_utc === baseEpochMs` (`<= Date.now()`), `window_start_utc < window_end_utc`, all observations bounded within `[window_start_utc, window_end_utc]`, bit-for-bit determinism across repeated seeded runs, `age_seconds_at_read` advancing `0 -> 5 -> 75` (`live_snapshot -> recent`) without resetting stored timestamps, non-negative clamping (`0`) on synthetic future timestamps, and untouched Historical Spike 02D `2026-12-05` archive timestamps.
  3. **`UAT-ISSUE-03` Occupied Localhost Port Test:** Occupies an ephemeral `127.0.0.1:0` port with `net.createServer()`, attempts `bundle.server.listen(occupiedPort, "127.0.0.1")` with `attachServerStartupErrorHandler()`, verifies clean exit code `1`, actionable `EADDRINUSE` + `PORT=` diagnostic with zero unhandled exception stack, and confirms unexpected errors (`EACCES`) remain clearly visible.

---

## 3. Exact Verification Results

- **`npm run typecheck` (`tsc --noEmit`):** **PASS** (exit code `0`, `0` errors).
- **`npm test` (`vitest run`, executed with live TCP sockets enabled on Windows, Node `v25.9.0`):**
  - **PASS — `11 / 11` test files, `100 / 100` tests passed in `6.51 s`** (`0` failed, `0` skipped).
  - Includes all `97` pre-existing tests (`jupiter`, `security`, `rate-limit`, `spike02a`, `spike02b`, `spike02d`, `mvp`, `mvp-ui`, `rfq-intelligence`, `phase2-hardening`) **plus** `3 / 3` new Phase 3B live TCP/freshness/startup tests in `tests/phase3b-remediation.test.ts`.
  - *(Note: When run inside the restricted Windows sandbox, the loopback TCP `fetch()` test fails with OS sandbox `EACCES 127.0.0.1` while `99 / 100` pass; running on the host TCP stack passes `100 / 100`.)*
- **Historical Research Datasets Integrity:** All `18 / 18` Spike 01–02D files in `data/` verified bit-for-bit identical via SHA-256 hashes (zero bytes altered).
- **Security Controls & Formulas:** `64 KiB` body limit preserved unchanged; rate limits, CSRF guards, `403` forbidden routes, `500` masking, SQLite `WAL` + FIFO cap, and all Spike 02D `BigInt` formulas remain intact.

---

## 4. Remaining Blockers

1. **`UAT-BLOCKER-01` [P0 — Localhost & Public Sign-Off]:** Live browser execution of the `25` blocked UI/visual/console/responsive UAT cases in [USER_ACCEPTANCE_TEST_PLAN.md](./USER_ACCEPTANCE_TEST_PLAN.md) (`Suites A2–A4, B1–B8, C1–C4, D1–D5, E2, F5, G1–G3`) remains required before formal localhost demo sign-off (blocked on this host until Chrome remote debugging is enabled via `chrome://inspect/#remote-debugging` or a human tester completes the browser walkthrough on `http://127.0.0.1:3000`).
2. **`PUB-OPS-01` [P0 — Public Deployment Only]:** TLS-terminating reverse proxy, explicit `allowedOrigins` / `trustedProxyIps` config, and multi-user history scoping/disclosure if public deployment is ever separately authorized.
