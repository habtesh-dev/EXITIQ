# EXITIQ v0.1 — Security Readiness Audit (Phase 1)

**Project:** EXITIQ — Solana Exit Intelligence  
**Audit Phase:** Public Demo Readiness — Phase 1 Security Audit (Offline Static & Behavioral Review)  
**Audit Date:** 2026-12-06  
**Audited Modules:** `src/mvp/server.ts`, `src/mvp/start-server.ts`, `src/mvp/database.ts`, `src/mvp/schema.ts`, `src/mvp/historical-02d.ts`, `src/mvp/assessment-service.ts`, `src/providers/jupiter.ts`, `src/schemas/jupiter.schema.ts`, `public/app.js`, `public/dashboard-utils.js`, `package.json`.

---

## 1. Security Posture Summary

EXITIQ v0.1 has **strong core application-layer & research-safety guardrails** (strict Zod input validation, zero execution/wallet stack, parameterized SQLite, path-traversal defense, strict CSP, and Jupiter hostname allowlist), **but is NOT yet hardened against public-internet abuse (DoS, disk exhaustion, CSRF/Origin abuse, and `500` error leakage).**

---

## 2. Detailed Control-by-Control Audit (§3)

### 2.1 Verified Facts (Passing Security Controls)
| Security Domain | Verified Implementation | Audit Result |
|---|---|---|
| **API Input Validation** | `MvpAssessmentRequestSchema` (`.strict()`) rejects unknown keys (`taker`, `wallet`, `userPublicKey`, `apiKey`), restricts `sweeps` to `3–10`, locks `output_mint` to USDC, enforces verified mint allowlist (rejects `ORCA`), validates `assessment_id` with strict UUID regex, and parses decimals via exact `BigInt`. | **PASS** |
| **Provider Hostname Restrictions & SSRF** | `assertReadOnlyOrderEndpoint()` in `src/providers/jupiter.ts` enforces `https:`, `ALLOWED_JUPITER_HOSTNAMES = {"api.jup.ag", "lite-api.jup.ag"}`, strict `pathname === "/swap/v2/order"`, `redirect: "error"`, `1 MiB` response byte cap, and `10s` timeout. MVP v0.1 makes **zero** outbound HTTP calls (`fetchImpl` is strictly local `createSimulatedJupiterFetch`). | **PASS** |
| **Execution & Wallet Endpoint Restrictions** | `src/mvp/server.ts` hard-blocks `/execute`, `/build`, `/submit`, `/sign`, and `/wallet` with `HTTP 403`. Zero wallet, signing, or RPC packages exist in `package.json`. | **PASS** |
| **SQL Injection Protection** | `MvpAssessmentRepository` (`src/mvp/database.ts`) uses parameterized prepared statements exclusively (`?` placeholders) and enforces `assertIsolatedMvpDbPath()` to protect Spike 01–02B files. | **PASS** |
| **Path Traversal Protection** | `serveStaticAsset()` rejects `\0` and `..` and verifies `targetResolved.startsWith(rootResolved + sep)` before calling `readFileSync`. Verified by automated test (`tests/mvp.test.ts`). | **PASS** |
| **Request Body Cap** | `readBoundedJsonBody()` enforces `MAX_REQUEST_BODY_BYTES = 65_536` (`64 KiB`) and destroys oversized streams immediately. | **PASS** |
| **HTTP Security Headers** | Sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, and `Content-Security-Policy` (`default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`). | **PASS** *(see CSP `unsafe-inline` note below)* |
| **Client-Side XSS Defense** | All `10` `innerHTML` sinks in `public/app.js` and SVG generators in `public/dashboard-utils.js` escape dynamic strings via `esc()`; zero `eval()` or `new Function()` calls; `script-src 'self'` blocks inline JS execution. | **PASS** |
| **Secret & Credential Hygiene** | Zero `.env` file in workspace; `.env.example` contains placeholders only; `redactSecrets()` redacts `x-api-key`, `Authorization`, and `Bearer` tokens; MVP v0.1 uses zero credentials. | **PASS** |

---

### 2.2 Critical & High Potential Risks (Public-Demo Blockers)

| ID | Severity | Finding (Verified Directly in Code) | Exploit / Impact on Public Demo |
|---|---|---|---|
| **SEC-01** | **CRITICAL** | **No HTTP Rate Limiting on Public API (`src/mvp/server.ts`):** `POST /api/assessments` and `GET /api/research/spike02d` have zero per-IP or global rate limits. | Any single client can flood `POST /api/assessments` (each executing up to `60` simulated quotes + Zod validations + synchronous SQLite write), causing CPU exhaustion and rapid disk fill. |
| **SEC-02** | **HIGH** | **Unbounded SQLite Disk Growth & Synchronous `delete` Journal (`src/mvp/database.ts`):** Live DB verified at `446,464` bytes for `3` rows (`~148 KB`/row), `journal_mode = "delete"`, zero `busy_timeout`, zero max-row retention/pruning cap. | `~7,000` POST requests write `~1 GB` to disk; synchronous `DatabaseSync` writes in `delete` journal mode block the event loop and risk `SQLITE_BUSY` under concurrent demo traffic. |
| **SEC-03** | **HIGH** | **Uncached `792 KB` Synchronous Disk Read Per `GET /api/research/spike02d` (`src/mvp/server.ts:219`, `historical-02d.ts`):** Every request calls `readFileSync` on `4` JSON files (`791,666` bytes total), parses JSON, runs full Zod validation, and recomputes all stats on the main thread. | Trivial single-client CPU amplification DoS against the public demo server. |
| **SEC-04** | **MEDIUM** | **Raw Internal Error Message Returned on HTTP `500` (`src/mvp/server.ts:340`):** `unexpected instanceof Error ? unexpected.message : "Internal server error"` leaks raw Node/OS/SQLite messages (potentially exposing host filesystem paths). | Information disclosure of server internals and directory structure. |
| **SEC-05** | **MEDIUM** | **No Explicit CORS / `Origin` / `Content-Type` Enforcement on `POST` (`src/mvp/server.ts`):** `POST /api/assessments` accepts any `Content-Type` (including `text/plain` cross-origin simple POSTs that skip CORS preflight!), sets no `Access-Control-Allow-Origin` policy, does not validate `Origin`/`Referer` on state-changing requests, and does not handle `OPTIONS` or `HEAD`. | Cross-site request forgery (CSRF) from third-party websites can trigger unwanted simulated assessments against a demo instance; health checks using `HEAD` receive `405`. |
| **SEC-06** | **MEDIUM** | **Missing Explicit Node HTTP Server Timeouts & Reverse-Proxy Trust Controls (`src/mvp/server.ts` / `start-server.ts`):** No explicit `requestTimeout`, `headersTimeout`, `keepAliveTimeout`, or `maxHeadersCount` set on the `http.Server` instance; `PORT` env var is not range-validated (`Number(process.env.PORT ?? 3000)` could become `NaN`). | Slowloris / slow-body socket exhaustion risk if exposed directly without a hardened reverse proxy. |
| **SEC-07** | **LOW** | **CSP `style-src 'unsafe-inline'` (`src/mvp/server.ts:46`):** Permitted solely for inline `style="width:...%"` attributes on the routing bar and minor inline margins in `public/app.js`. | Minor defense-in-depth weakening; `script-src 'self'` remains strict. |

---

### 2.3 Missing Security Functionality (Before Public Exposure)
- In-memory sliding-window per-IP rate limiter (e.g., `10` `POST /api/assessments` per minute per IP, `60` `GET`s per minute per IP, global concurrency cap) with `HTTP 429` + `Retry-After`.
- Immutable startup cache for `GET /api/research/spike02d` (read once, freeze in memory).
- SQLite `PRAGMA journal_mode = WAL`, `PRAGMA busy_timeout = 3000`, and deterministic FIFO retention cap (e.g., retain latest `250` rows max, automatically pruning older rows on insert).
- Strict `Content-Type: application/json` enforcement + same-origin `Origin` check on `POST /api/assessments` + explicit `403` on disallowed cross-origin writes.
- Generic `500` client response (`{ error: "Internal server error" }`) with structured server-side logging only.
- Explicit `http.Server` timeout settings (`requestTimeout: 10_000`, `headersTimeout: 5_000`, `keepAliveTimeout: 5_000`) and strict `PORT` integer validation.
- Structured access logging & health/readiness probe (`HEAD /api/health` support).

---

### 2.4 Recommendations
Resolve **SEC-01 through SEC-06** in a dedicated offline **Public Demo Hardening (Phase 2)** sprint before exposing EXITIQ v0.1 behind a TLS-terminating reverse proxy (e.g., Caddy/Nginx/Cloudflare Tunnel). Keep `HOST=127.0.0.1` as the default so the app can never accidentally bind `0.0.0.0` without explicit deployment configuration.
