# EXITIQ — Security Policy & Hardening Posture

## 1. Operational Scope & Hard Boundaries

EXITIQ is designed as a **strictly read-only, localhost-only** (`127.0.0.1`) exit-intelligence and research workspace with **zero wallet, signing, or trade execution capabilities**.

Hard-enforced invariants:
- **Zero execution or wallet surface:** No wallet SDKs, signing primitives, Solana RPC transaction clients, or private-key handling exist in the repository. Any request containing `/execute`, `/build`, `/submit`, `/sign`, or `/wallet` is rejected with `HTTP 403`.
- **Separated live vs. offline data boundaries:**
  - **Live Read-Only Phoenix Perpetuals (`/api/perps/*`):** Performs strictly read-only HTTPS `GET` requests exclusively to allowlisted public endpoints on `https://perp-api.phoenix.trade` (detailed in Section 2 below). Zero API keys, zero authentication headers, and zero write/account endpoints are permitted.
  - **Offline Simulated Spot Assessments (`/api/assessments`, `/api/assets`):** Execute strictly against a local deterministic mock provider with zero live Jupiter API, RPC, or Pyth requests.
  - **Historical Spike 02D Archive (`/api/research/spike02d`):** Loads strictly from immutable read-only local JSON datasets in `data/`.
- **Preserved Jupiter provider SSRF allowlist:** The shared Jupiter quote client (`src/providers/jupiter.ts`) restricts any separately authorized research runner use to `https://api.jup.ag/swap/v2/order` and `https://lite-api.jup.ag/swap/v2/order`, forbids `taker`, disables redirects, caps responses at `1 MiB`, and redacts secrets.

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
   - Explicitly blocks write/account/traversal tokens (`/execute`, `/trade`, `/cancel`, `/withdraw`, `/deposit`, `/sign`, `/wallet`, `/account`, `..`, `\0`, `?`, `#`) and blocks the `2.42 MB` `/v1/funding/overview` endpoint.
2. **Transport & Upstream Response Protections:**
   - Refuses all HTTP `3xx` redirects to prevent cross-host SSRF redirection.
   - Caps upstream response payloads at `2 MiB` (`MAX_RESPONSE_BYTES`), uses bounded per-request timeouts (`8s` default) over IPv4 keep-alive HTTPS, and validates every upstream payload with strict Zod schemas before use.
   - Enforces explicit stale-while-error caching (`freshness_status: "stale"` + redacted `upstream_warning`) and fails closed with `HTTP 503` (`{ status: "unavailable" }`) when upstream is unreachable on a cold cache.
3. **Inbound `/api/perps/*` API Protections (`src/mvp/server.ts`):**
   - `GET /api/perps/market/:symbol` validates symbols against `PhoenixMarketSymbolSchema` (`^[A-Za-z0-9_-]{1,24}$`, returning `HTTP 400` on invalid input).
   - `POST /api/perps/assessments` enforces `Content-Type: application/json` (`HTTP 415`), same-origin `Origin` CSRF validation (`HTTP 403`), bounded `64 KiB` JSON body cap with clean `HTTP 413` responses, `.strict()` Zod schema validation rejecting unknown keys (e.g. `wallet`, `signTransaction`), and sliding-window rate limiting (`HTTP 429`).

---

## 3. Implemented HTTP & Storage Controls (Phase 2 & 3B Hardened)

1. **Bounded Sliding-Window Rate Limiting (`src/mvp/http-rate-limit.ts`):**
   - Enforces separate per-IP and global sliding-window limits for write (`POST /api/assessments`) and read (`GET`/`HEAD` `/api/*`) routes, returning `HTTP 429` with integer `Retry-After`, `X-RateLimit-Limit`, and `X-RateLimit-Remaining`.
   - Deterministically prunes expired timestamps and caps tracked client IPs (`maxTrackedIps = 1,000` default) with LRU eviction to prevent memory exhaustion.
   - Resolves client IPs strictly from `req.socket.remoteAddress`. `X-Forwarded-For` and other forwarded headers are **ignored by default** and are only honored when `trustProxy: true` is explicitly configured **and** the direct socket peer belongs to `trustedProxyIps` (selecting the rightmost untrusted hop to defeat leftmost header spoofing).
2. **Immutable Historical Archive Caching (`src/mvp/server.ts`):**
   - `GET /api/research/spike02d` validates, deeply freezes, and pre-serializes the Historical Spike 02D payload once per server lifecycle, preventing repeated synchronous disk reads and CPU amplification.
3. **Input Validation, CSRF Defense & Body Caps (`src/mvp/server.ts`, `src/mvp/schema.ts`):**
   - `.strict()` Zod schemas reject unknown keys (`taker`, `wallet`, etc.), non-USDC outputs, and unverified/rejected mints (`ORCA`).
   - `POST /api/assessments` requires `Content-Type: application/json` (`HTTP 415` otherwise), validates `Origin` against same-origin / explicit allowlists (`HTTP 403` on foreign origins), and enforces a `64 KiB` body cap (`HTTP 413`).
4. **Error Masking & Secret Hygiene:**
   - Unexpected `HTTP 500` responses return only `{ "error": "Internal server error" }` to clients while logging redacted diagnostics server-side via `redactSecrets()`.
5. **Explicit HTTP Server Timeouts & Startup Validation:**
   - Explicit `requestTimeout` (`10s`), `headersTimeout` (`5s`), `keepAliveTimeout` (`5s`), and `maxHeadersCount` (`100`), plus strict `PORT` (`1–65535`) and Node `>= 22.5.0` startup checks.
6. **Bounded Isolated SQLite Storage (`src/mvp/database.ts`):**
   - Parameterized prepared statements only, `PRAGMA journal_mode = WAL` (file-backed DBs), `PRAGMA busy_timeout = 3000`, transactional FIFO row retention cap (`250` rows default), and `assertIsolatedMvpDbPath()` blocking all Spike 01–02D dataset filenames.
7. **HTTP Security Headers & XSS Defense:**
   - `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, strict `script-src 'self'` CSP, static path-traversal verification, and `esc()` escaping across all dynamic DOM sinks.

---

## 4. Non-Public Deployment Notice

Do **not** expose EXITIQ directly to the public internet. Any future controlled public demonstration requires separate authorization, TLS termination via a hardened reverse proxy, explicit `allowedOrigins` / `trustedProxyIps` configuration, and passing the full [User Acceptance Test Plan](./reports/USER_ACCEPTANCE_TEST_PLAN.md).
