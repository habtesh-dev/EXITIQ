# EXITIQ — Security Policy & Hardening Posture

## 1. Operational Scope & Hard Boundaries

EXITIQ is a **strictly read-only** exit-risk intelligence and research platform with **zero wallet connection, zero private-key handling, zero transaction signing, and zero trade execution capabilities**.

EXITIQ supports two explicitly separated deployment modes:
1. **Local Development Mode (`npm run mvp:start`):** Binds strictly to loopback (`127.0.0.1`) with bounded local WAL-mode SQLite persistence (`data/mvp/exitiq_mvp.sqlite`).
2. **Hosted Read-Only Serverless Demo Mode (Vercel — `https://exitiq-alpha.vercel.app`):** Runs via `api/[...route].ts` and `vercel.json` in explicit stateless mode (`storageMode: "stateless"`, zero server-side SQLite disk writes, zero database credentials, zero API keys). Saved snapshots persist strictly in the visitor's browser `window.localStorage` with the visible disclosure: **`BROWSER LOCAL STORAGE · THIS DEVICE ONLY · NOT CLOUD STORAGE`**.

Hard-enforced invariants across **both** modes:
- **Zero execution or wallet surface:** No wallet SDKs, signing primitives, Solana RPC transaction clients, or private-key handling exist in the repository. Any request matching `/execute`, `/build`, `/submit`, `/sign`, or `/wallet` is hard-blocked with `HTTP 403` (enforced both in `src/mvp/server.ts` and via explicit `vercel.json` rewrites on hosted production).
- **Strict live vs. offline data boundaries:**
  - **Live Read-Only Phoenix Perpetuals (`/api/perps/*`):** Performs strictly read-only HTTPS `GET` requests exclusively to 7 allowlisted public endpoints on `https://perp-api.phoenix.trade` (Section 2). Zero API keys, zero authentication headers, and zero write/account endpoints are permitted.
  - **Offline Simulated Spot Assessments (`/api/assessments`, `/api/assets`):** Execute strictly against a local deterministic mock provider with zero live Jupiter API, Solana RPC, or Pyth requests.
  - **Historical Spike 02D Archive (`/api/research/spike02d`):** Loads strictly from immutable read-only JSON datasets (`data/spike02d_*.json`), pre-bundled read-only in Vercel via `vercel.json` `includeFiles`.
- **Preserved Jupiter provider SSRF allowlist:** The shared Jupiter quote client (`src/providers/jupiter.ts`, used only by offline/optional research scripts) restricts outbound URLs to `https://api.jup.ag/swap/v2/order` and `https://lite-api.jup.ag/swap/v2/order`, forbids `taker`, disables redirects, caps responses at `1 MiB`, and redacts secrets.

---

## 2. Live Read-Only Phoenix Perpetuals Security Controls (`src/perps/`)

The Phoenix Perpetuals integration (`src/perps/phoenix-client.ts`, `src/perps/phoenix.schema.ts`, and `/api/perps/*` routes in `src/mvp/server.ts`) enforces defense-in-depth outbound and inbound controls:

1. **Strict Outbound Hostname, Path & Query-Safe Allowlist (`assertReadOnlyPhoenixEndpoint()` & `createDefaultIPv4Transport()` — C-1):**
   - Permits **HTTPS `GET` only** to `ALLOWED_PHOENIX_HOSTNAMES = {"perp-api.phoenix.trade"}` with zero embedded URL userinfo (`username`/`password`), zero explicit non-default port, and zero fragments (`#`).
   - `assertReadOnlyPhoenixEndpoint(path: string)` validates path strings pre-parse (rejecting missing leading slash, `//`, whitespace, raw or URL-encoded path traversal such as `..`, `%2e`, `%2f`, `%5c`, backslashes, and control characters, and restricting market symbols to `^[A-Za-z0-9_-]{1,24}$`), constructs and validates `new URL(path, "https://perp-api.phoenix.trade")`, and enforces exact canonical round-trip equality.
   - `createDefaultIPv4Transport()` validates `URL` objects directly (`url instanceof URL`, `https:`, allowlisted hostname, exact origin, empty `username`/`password`/`port`/`hash`, and canonical round-trip match) before delegating the request path to `assertReadOnlyPhoenixEndpoint()`.
   - Restricts paths to exactly **7** read-only endpoints:
     - `GET /v1/view/exchange/markets` (no query parameters permitted)
     - `GET /v1/view/orderbook/{symbol}` (no query parameters permitted)
     - `GET /v1/market/{symbol}/mark-price` (no query parameters permitted)
     - `GET /v1/funding/{symbol}/rates` (no query parameters permitted)
     - `GET /v1/market/{symbol}/stats/latest` (no query parameters permitted)
     - `GET /v1/trades/{symbol}/fills?limit=200` (exact single query parameter `limit=200` only; duplicate `limit` keys, extra query parameters, or any other value fail closed)
     - `GET /v1/market/{symbol}/next-market-calendar-transition` (no query parameters permitted; gated by raw market metadata `metadata.calendar` / non-crypto `assetClass`)
   - Explicitly blocks write/account/traversal routes (`/execute`, `/trade`, `/cancel`, `/withdraw`, `/deposit`, `/sign`, `/wallet`, `/account`) and excludes the oversized `2.42 MB` `/v1/funding/overview` endpoint.
2. **Transport & Upstream Response Protections:**
   - Refuses all HTTP `3xx` redirects to prevent cross-host SSRF redirection.
   - Caps upstream response payloads at `2 MiB` (`MAX_RESPONSE_BYTES`), uses bounded per-request timeouts (`8s` default) over IPv4 keep-alive HTTPS, and validates every upstream payload with strict Zod schemas before use.
   - Enforces explicit live, cached (`from_cache: true`), and stale-while-error caching (`freshness_status: "stale"` + redacted `upstream_warning`) and fails closed with `HTTP 503` (`{ status: "unavailable" }`) when core upstream feeds are unreachable on a cold cache. Optional M4/M5 feeds (`/stats/latest`, `/fills?limit=200`, and `/next-market-calendar-transition`) fail closed independently to `status: "unavailable"` (or neutral `not_found` on calendar HTTP `404`) without breaking core order-book assessments. Blocked redirects on the optional calendar endpoint fail closed without retries, without serving stale calendar state, and without leaking redirect URLs or headers.
3. **Untrusted External Data Handling, Payload Boundaries, Market-Calendar Isolation & Empirical Fill-Direction Disclosure:**
   - **Untrusted market-calendar metadata & zero `calendarUri` following (M5):** Market-session context (`open` or `afterHours` only) is strictly informational and read-only — it does not execute trades or alter core exit-risk calculations. Calendar metadata is treated as untrusted external data: `calendarUri` is never followed, fetched, cached, persisted, or displayed, and raw provider calendar payloads or untrusted upstream text are never rendered in the UI. Missing metadata or HTTP `404` is never interpreted as a 24/7 or open market; stale cached session state is explicitly disclosed as stale and never labeled live. Both SQLite (`isValidStoredPerpsAssessment`) and browser `localStorage` (`isValidBrowserPerpsAssessment`) enforce exact 11-key own-key allowlists, strict ISO-8601 timestamp validation, prototype-pollution rejection (`__proto__`, `constructor`, `prototype`), and cross-field consistency on `market_calendar_context`.
   - **Cross-symbol fill isolation:** Rows returned by `/v1/trades/{symbol}/fills?limit=200` are checked against the requested market symbol; cross-symbol or malformed rows are discarded and counted in `discarded_rows_count`.
   - **Bounded summary-only persistence (`< 3,072` UTF-8 bytes):** Raw fill arrays are never persisted in SQLite, browser `localStorage`, or assessment responses. `recent_fills_context` retains only a bounded summary (at most 5 `top_recent_sweeps`) strictly enforced below `3,072` UTF-8 bytes.
   - **Strict own-key allowlists & numeric integrity:** Both SQLite (`isValidStoredPerpsAssessment` in `src/mvp/database.ts`) and browser `localStorage` (`isValidBrowserPerpsAssessment` in `public/app.js`) validators verify `Object.prototype`, reject dangerous keys (`__proto__`, `constructor`, `prototype`) and unexpected keys (`raw_fills`, `rawFills`, `fills`, `data`), validate finite numeric domains, and reject `NaN`/`Infinity` or negative counts/volumes rather than substituting `0`.
   - **Empirical fill-direction interpretation (not guaranteed by Phoenix OpenAPI):** Phoenix's documented OpenAPI specification does not formally guarantee the sign convention of `baseQty` or `quoteQty` on `/v1/trades/{symbol}/fills`. Taker-side direction attribution in EXITIQ (`direction_inference_status: "EMPIRICAL_OPPOSITE_SIGN_INFERENCE"`) is strictly an empirical inference — not an authoritative exchange contract. Whenever sign conventions are ambiguous or unverified (`UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION` or `NONE`), directional counts, sweep `taker_side`, `touch_price`, and `intra_tx_sweep_bps` fail closed to `null` / `unknown` / `Unavailable` (never `0` or a fabricated direction).
   - **Safe DOM rendering:** All backend-derived strings (`warning`, `disclosure`, `sign_convention_note`, `oi_headroom_scope_note`, `transaction_signature`, symbols, timestamps, and error text) are treated as untrusted and rendered strictly via `esc()` or safe DOM text APIs with zero inline event handlers.
4. **Inbound `/api/perps/*` API Protections (`src/mvp/server.ts`):**
   - `GET /api/perps/market/:symbol` validates symbols against `PhoenixMarketSymbolSchema` (`^[A-Za-z0-9_-]{1,24}$`, returning `HTTP 400` on invalid input and `HTTP 404` on unknown markets).
   - `POST /api/perps/assessments` and `POST /api/perps/assessments/:id/save` enforce `Content-Type: application/json` (`HTTP 415`), same-origin `Origin` CSRF validation (`HTTP 403`), bounded `64 KiB` JSON body cap with clean `HTTP 413` responses, `.strict()` Zod schema validation rejecting unknown keys (e.g., `wallet`, `walletAddress`, `signTransaction`), UUID v4 validation on saved-snapshot IDs, and sliding-window rate limiting (`HTTP 429`).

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
