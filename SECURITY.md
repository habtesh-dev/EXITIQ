# EXITIQ — Security Policy & Hardening Posture

## 1. Operational Scope & Hard Boundaries

EXITIQ is a **strictly read-only** exit-risk intelligence and research platform with **zero wallet connection, zero private-key handling, zero transaction signing, and zero trade execution capabilities**.

EXITIQ supports two explicitly separated deployment modes:
1. **Local Development Mode (`npm run mvp:start`):** Binds strictly to loopback (`127.0.0.1`) with bounded local WAL-mode SQLite persistence (`data/mvp/exitiq_mvp.sqlite`).
2. **Hosted Read-Only Serverless Demo Mode (Vercel — `https://exitiq-alpha.vercel.app`):** Runs via `api/[...route].ts` and `vercel.json` in explicit stateless mode (`storageMode: "stateless"`, zero server-side SQLite disk writes, zero database credentials, zero API keys). Saved snapshots persist strictly in the visitor's browser `window.localStorage` with the visible disclosure: **`BROWSER LOCAL STORAGE · THIS DEVICE ONLY · NOT CLOUD STORAGE`**.

Hard-enforced invariants across **both** modes:
- **Zero execution or wallet surface:** No wallet SDKs, signing primitives, Solana RPC transaction clients, or private-key handling exist in the repository. Any request matching `/execute`, `/build`, `/submit`, `/sign`, or `/wallet` is hard-blocked with `HTTP 403` (enforced both in `src/mvp/server.ts` and via explicit `vercel.json` rewrites on hosted production).
- **Strict live vs. offline data boundaries:**
  - **Live Read-Only Phoenix Perpetuals (`/api/perps/*`):** Performs strictly read-only HTTPS `GET` requests exclusively to 4 allowlisted public endpoints on `https://perp-api.phoenix.trade` (Section 2). Zero API keys, zero authentication headers, and zero write/account endpoints are permitted.
  - **Offline Simulated Spot Assessments (`/api/assessments`, `/api/assets`):** Execute strictly against a local deterministic mock provider with zero live Jupiter API, Solana RPC, or Pyth requests.
  - **Historical Spike 02D Archive (`/api/research/spike02d`):** Loads strictly from immutable read-only JSON datasets (`data/spike02d_*.json`), pre-bundled read-only in Vercel via `vercel.json` `includeFiles`.
- **Preserved Jupiter provider SSRF allowlist:** The shared Jupiter quote client (`src/providers/jupiter.ts`, used only by offline/optional research scripts) restricts outbound URLs to `https://api.jup.ag/swap/v2/order` and `https://lite-api.jup.ag/swap/v2/order`, forbids `taker`, disables redirects, caps responses at `1 MiB`, and redacts secrets.

---

## 2. Live Read-Only Phoenix Perpetuals Security Controls (`src/perps/`)

The Phoenix Perpetuals integration (`src/perps/phoenix-client.ts`, `src/perps/phoenix.schema.ts`, and `/api/perps/*` routes in `src/mvp/server.ts`) enforces defense-in-depth outbound and inbound controls:

1. **Strict Outbound Hostname & Path Allowlist (`assertReadOnlyPhoenixEndpoint()`):**
   - Permits **HTTPS `GET` only** to `ALLOWED_PHOENIX_HOSTNAMES = {"perp-api.phoenix.trade"}`.
   - Restricts paths to exactly 4 read-only endpoints:
     - `/v1/view/exchange/markets`
     - `/v1/view/orderbook/{symbol}`
     - `/v1/market/{symbol}/mark-price`
     - `/v1/funding/{symbol}/rates`
   - Explicitly blocks write/account/traversal tokens (`/execute`, `/trade`, `/cancel`, `/withdraw`, `/deposit`, `/sign`, `/wallet`, `/account`, `..`, `\0`, `?`, `#`) and excludes the oversized `2.42 MB` `/v1/funding/overview` endpoint.
2. **Transport & Upstream Response Protections:**
   - Refuses all HTTP `3xx` redirects to prevent cross-host SSRF redirection.
   - Caps upstream response payloads at `2 MiB` (`MAX_RESPONSE_BYTES`), uses bounded per-request timeouts (`8s` default) over IPv4 keep-alive HTTPS, and validates every upstream payload with strict Zod schemas before use.
   - Enforces explicit stale-while-error caching (`freshness_status: "stale"` + redacted `upstream_warning`) and fails closed with `HTTP 503` (`{ status: "unavailable" }`) when upstream is unreachable on a cold cache.
3. **Inbound `/api/perps/*` API Protections (`src/mvp/server.ts`):**
   - `GET /api/perps/market/:symbol` validates symbols against `PhoenixMarketSymbolSchema` (`^[A-Za-z0-9_-]{1,24}$`, returning `HTTP 400` on invalid input and `HTTP 404` on unknown markets).
   - `POST /api/perps/assessments` enforces `Content-Type: application/json` (`HTTP 415`), same-origin `Origin` CSRF validation (`HTTP 403`), bounded `64 KiB` JSON body cap with clean `HTTP 413` responses, `.strict()` Zod schema validation rejecting unknown keys (e.g., `wallet`, `walletAddress`, `signTransaction`), and sliding-window rate limiting (`HTTP 429`).

---

## 3. HTTP, Proxy & Storage Hardening Controls

1. **Bounded Sliding-Window Rate Limiting (`src/mvp/http-rate-limit.ts`):**
   - Enforces separate per-IP and global sliding-window limits for write (`POST`) and read (`GET`/`HEAD` `/api/*`) routes, returning `HTTP 429` with integer `Retry-After`, `X-RateLimit-Limit`, and `X-RateLimit-Remaining`.
   - Deterministically prunes expired timestamps and caps tracked client IPs (`maxTrackedIps = 1,000` default) with LRU eviction to prevent memory exhaustion.
   - **Local Mode Client IP Handling:** Resolves client IPs strictly from `req.socket.remoteAddress`. Forwarded headers (`X-Forwarded-For`, `x-vercel-forwarded-for`) are **ignored by default** (`trustProxy: false`, `trustVercelProxy: false`).
   - **Hosted Vercel Mode Client IP Handling:** `api/[...route].ts` explicitly enables `trustVercelProxy: true` so client IPs are extracted from Vercel edge headers (`x-vercel-forwarded-for` / `x-forwarded-for`). Note: in stateless serverless environments, in-memory rate-limit counters are scoped per warm serverless instance (appropriate for a read-only demo without user accounts; a future commercial API should back rate limits with distributed edge storage).
2. **Immutable Historical Archive Caching (`src/mvp/server.ts`):**
   - `GET /api/research/spike02d` validates, deeply freezes, and pre-serializes the Historical Spike 02D payload once per server lifecycle, preventing repeated synchronous disk reads and CPU amplification.
3. **Input Validation, CSRF Defense & Body Caps (`src/mvp/server.ts`, `src/mvp/schema.ts`):**
   - `.strict()` Zod schemas reject unknown keys (`taker`, `wallet`, etc.), non-USDC outputs in Spot assessments, and unverified/rejected mints (`ORCA`).
   - `POST` routes require `Content-Type: application/json` (`HTTP 415`), validate `Origin` against the request host / explicit allowlists (`HTTP 403` on foreign origins), and enforce a `64 KiB` body cap (`HTTP 413`).
4. **Error Masking & Secret Hygiene:**
   - Unexpected `HTTP 500` responses return only `{ "error": "Internal server error" }` to clients while logging redacted diagnostics server-side via `redactSecrets()`.
   - Zero secrets, API keys, wallet credentials, or database passwords are required or committed to the repository.
5. **Explicit HTTP Server Timeouts & Startup Validation:**
   - Local server sets explicit `requestTimeout` (`10s`), `headersTimeout` (`5s`), `keepAliveTimeout` (`5s`), and `maxHeadersCount` (`100`), plus strict `PORT` (`1–65535`) and Node `>= 22.5.0` startup checks. Vercel serverless functions enforce `maxDuration: 30` in `vercel.json`.
6. **Storage Isolation (Dual-Mode):**
   - **Local Mode (`src/mvp/database.ts`):** Parameterized prepared statements only, `PRAGMA journal_mode = WAL`, `PRAGMA busy_timeout = 3000`, transactional FIFO row cap (`250` rows default), and `assertIsolatedMvpDbPath()` blocking all Spike 01–02D dataset filenames.
   - **Hosted Mode (`api/[...route].ts`):** `storageMode: "stateless"` skips SQLite initialization entirely (`repository = null`) and performs zero filesystem writes.
7. **HTTP Security Headers & XSS Defense (`src/mvp/server.ts` & `vercel.json`):**
   - `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, strict CSP (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`), static path-traversal verification, and `esc()` escaping across all dynamic DOM sinks.

---

## 4. Hosted Deployment Scope & Operational Security Notes

- The hosted deployment at `https://exitiq-alpha.vercel.app` is a **strictly read-only public demonstration** with no user accounts, no cloud database, no wallet connections, and no privileged secrets.
- Do **not** bind the local SQLite development server (`npm run mvp:start`) directly to `0.0.0.0` or expose it directly to the public internet without a hardened TLS reverse proxy and explicit `allowedOrigins` / `trustedProxyIps` configuration.
- Any future transition from read-only demonstration to authenticated APIs or multi-user cloud storage will require a dedicated security review, distributed rate limiting, and separate authorization.

---

## 5. Responsible Disclosure

If you discover a security vulnerability, XSS vector, SSRF bypass, or boundary regression in EXITIQ:
- **Please report it privately** via GitHub Security Advisories on `https://github.com/habtesh-dev/EXITIQ/security/advisories/new` (or contact the repository maintainer directly) rather than opening a public issue with exploit details.
- Include reproduction steps, affected route or file, and impact assessment.
- Note that EXITIQ is strictly read-only and holds **zero user funds, zero private keys, and zero customer credentials**; no bug bounty program is currently active.
