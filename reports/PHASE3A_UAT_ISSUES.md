# EXITIQ v0.1 — Phase 3A UAT Issues & Defects Log

**Project:** EXITIQ — Independent Solana Exit-Risk & Liquidity Intelligence  
**Phase:** Phase 3A — Manual Browser UAT & Sign-Off  
**Date:** 2026-12-06  
**Companion Results Report:** [PHASE3A_BROWSER_UAT_RESULTS.md](./PHASE3A_BROWSER_UAT_RESULTS.md)

---

## 1. Summary of Discovered Issues (`3` Defects + `1` Environment Blocker)

| Issue ID | Severity | Category | Linked UAT | Status | Summary |
|---|---|---|---|---|---|
| **UAT-ISSUE-01** | **HIGH** | Security / HTTP API | `UAT-F04` | **OPEN (FAIL)** | Oversized `POST /api/assessments` (`> 64 KiB`) drops the live TCP socket (`UND_ERR_SOCKET`, `bytesRead: 0`) instead of returning `HTTP 413 Payload Too Large` because `readBoundedJsonBody()` calls `req.destroy()` before `sendJson(res, 413, ...)` flushes. |
| **UAT-ISSUE-02** | **MEDIUM** | Functional | `UAT-E03` | **OPEN (FAIL)** | Simulated assessment `window_end_utc` is projected ~60–150 s into the future by the forward-advancing fake clock in `runSimulatedMvpAssessment()`, pinning `age_seconds_at_read` at `0` for ~1–2.5 minutes after creation. |
| **UAT-ISSUE-03** | **LOW** | Operational / Startup | `UAT-A01` | **OPEN** | `src/mvp/start-server.ts` lacks a `server.on("error", ...)` handler, so starting on an occupied port (`EADDRINUSE`, observed on `127.0.0.1:3000`) crashes with an unhandled Node `'error'` event stack trace instead of a clean diagnostic exit. |
| **UAT-BLOCKER-01** | **HIGH (Sign-Off)** | Test Environment | `25` Browser UAT Cases | **BLOCKED** | Automated Chrome UAT is blocked on this host because Google Chrome (`158.0.8127.91`) does not have remote debugging enabled (`<LOCAL_CHROME_USER_DATA>\DevToolsActivePort` missing, `ENOENT`). |

---

## 2. Detailed Reproducible Issue Reports

### `UAT-ISSUE-01` — Live Oversized Request (`> 64 KiB`) Resets TCP Socket Instead of Returning `HTTP 413`
- **Severity:** High (Security / API contract defect)
- **Affected File:** `src/mvp/server.ts` (`readBoundedJsonBody()`, lines `173–185`)
- **Why Unit Tests Missed It:** `tests/phase2-hardening.test.ts` runs in-process with a stubbed `req.destroy = () => req` that does not close a real TCP socket.
- **Reproducible Steps:**
  1. Start the hardened server: `$env:PORT='3103'; npm run mvp:start`.
  2. Send a live `POST http://127.0.0.1:3103/api/assessments` with `Content-Type: application/json` and body `{"pad":"<70,000 'A' chars>"}`.
- **Expected Result:** Server rejects the oversized payload and returns `HTTP 413 Payload Too Large` JSON (`{ "error": "Request body exceeded maximum allowed size (65536 bytes)" }`) cleanly before closing the connection.
- **Observed Result:** Client receives `TypeError: fetch failed` (`UND_ERR_SOCKET: other side closed`, `bytesWritten: 70250, bytesRead: 0`) because `req.destroy()` destroys the underlying socket immediately before `sendJson(res, 413, ...)` flushes.
- **Recommended Fix (Phase 3B):** Check `Content-Length` upfront when declared (`> MAX_REQUEST_BODY_BYTES`), stop buffering chunks with `req.pause()` (and `res.setHeader("Connection", "close")`) when streaming exceeds the limit, send `HTTP 413` cleanly, and destroy the socket only on `res.on("finish")`!

---

### `UAT-ISSUE-02` — Simulated Assessment Freshness (`age_seconds_at_read`) Stays Pinned at `0` for ~1–2.5 Minutes
- **Severity:** Medium (Functional defect)
- **Affected File:** `src/mvp/assessment-service.ts` (`runSimulatedMvpAssessment()`, lines `133–153`, and `refreshAssessmentFreshness()`, lines `57–65`)
- **Reproducible Steps:**
  1. Start the hardened server: `$env:PORT='3103'; npm run mvp:start`.
  2. `POST http://127.0.0.1:3103/api/assessments` with `{ "pair_id": "ray_usdc", "output_mint": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "position_size_human": "50000", "sweeps": 6, "scenario_profile": "pure_non_rfq_amm" }`.
  3. Immediately `GET /api/assessments/<id>`, wait `2.1` seconds, and `GET /api/assessments/<id>` again.
- **Expected Result:** `data_freshness.age_seconds_at_read` increments from `0` to `>= 2` on the second read.
- **Observed Result:** Both reads returned `age_seconds_at_read = 0` (`age1=0s, age2=0s`). Because `simElapsedMs` starts at `baseEpochMs = Date.now()` and advances forward by `+2,500 ms` per simulated quote (`6 sweeps × 6 quotes = 36 quotes ≈ +90 s`), `window_end_utc` is recorded ~90 seconds in the future, causing `Math.max(0, Math.floor((Date.now() - endMs) / 1000))` to clamp to `0` until real wall-clock time catches up.
- **Recommended Fix (Phase 3B):** Anchor simulated quote timestamps backward from `baseEpochMs` (so `window_end_utc <= assessment_timestamp_utc <= Date.now()`), preserving exact relative inter-quote and bracket-span intervals (`bracket_span_ms` unchanged!) while ensuring `age_seconds_at_read` ages accurately from `0` seconds immediately upon creation.

---

### `UAT-ISSUE-03` — Unhandled `EADDRINUSE` Error Event on Startup
- **Severity:** Low (Operational UX)
- **Affected File:** `src/mvp/start-server.ts` (`server.listen(port, HOST, ...)`)
- **Reproducible Steps:**
  1. Ensure `127.0.0.1:3000` is already bound by another process.
  2. Run `npm run mvp:start`.
- **Expected Result:** Concise single-line error message (`Port 3000 on 127.0.0.1 is already in use; set PORT=<other> or stop the existing process.`), clean `repository.close()`, and exit code `1`.
- **Observed Result:** Unhandled `'error'` event stack trace (`Error: listen EADDRINUSE: address already in use 127.0.0.1:3000`) emitted from `node:events`.
- **Recommended Fix (Phase 3B):** Attach `server.on("error", ...)` before `server.listen()` to log a clean error message, close the SQLite handle cleanly, and exit with status `1`.

---

### `UAT-BLOCKER-01` — Chrome Remote Debugging Disabled on Host (Blocks Automated Browser UAT)
- **Severity:** High (Blocks Phase 3A visual/browser sign-off)
- **Affected Cases:** `25` browser-dependent UAT cases (`UAT-A02`–`A04`, `UAT-B01`–`B08`, `UAT-C01`–`C04`, `UAT-D01`–`D05`, `UAT-E02`, `UAT-F05`, `UAT-G01`–`G03`) plus browser console & responsive visual review.
- **Verbatim Error:**
  ```
  Could not connect to Chrome. Check if Chrome is running and remote debugging is enabled by going to chrome://inspect/#remote-debugging.
  Cause: Could not find DevToolsActivePort for chrome at <LOCAL_CHROME_USER_DATA>\DevToolsActivePort
  Cause: ENOENT: no such file or directory, open '<LOCAL_CHROME_USER_DATA>\DevToolsActivePort'
  ```
- **How to Unblock:** Either enable Chrome remote debugging (`chrome://inspect/#remote-debugging`) so the browser subagent can re-run Suites A–G, or have a human operator execute Suites A–G directly in Chrome `158.0.8127.91` against `http://127.0.0.1:3000` (after stopping any stale pre-Phase-2 server on port `3000`).
