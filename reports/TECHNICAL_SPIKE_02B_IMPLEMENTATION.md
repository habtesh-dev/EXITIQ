# EXITIQ — Technical Spike 02B Implementation Report (Option B: Strictly Jupiter-Only)

**Date (UTC):** 2026-12-05  
**Scope:** Implementation and offline validation of Technical Spike 02B (Arm 2B-2, Option B — strictly Jupiter-only `JUP -> USDC` controlled position-size exit sensitivity measurement).  
**Live HTTP Requests Executed During Implementation & Validation:** `0` (strictly offline; awaiting explicit project-lead authorization before running `npm run experiment:spike02b`).  
**New Dependencies Added:** None (`package.json` dependencies unchanged).

---

## 1. Files Created and Modified

### Created
- [`src/schemas/spike02b.schema.ts`](../src/schemas/spike02b.schema.ts)
  - Approved constants: `SPIKE02B_JUP_MINT` (`JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN`, `6` decimals), `SPIKE02B_USDC_MINT` (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, `6` decimals), locked 6-tier `BigInt` base-unit ladder (`"50000000"` through `"250000000000"`), `SPIKE02B_SWEEP_COUNT = 8`, `SPIKE02B_REQUESTS_PER_SWEEP = 13`, `SPIKE02B_PLANNED_REQUESTS = 104`, `SPIKE02B_INTER_SWEEP_DELAY_MS = 180_000`, `SPIKE02B_HARD_MAX_HTTP_ATTEMPTS = 200`, `SPIKE02B_DEFAULT_MAX_BRACKET_SPAN_MS = 12_000`, `SPIKE02B_DEFAULT_MAX_REF_DRIFT_BPS = "25.00"`.
  - Zod schemas enforcing `option: "OPTION_B_JUPITER_ONLY"`, `pyth_enabled: false`, `api_key_configured: false`, `read_only: true`, `taker_supplied: false`, `input_decimals: 6`, `output_decimals: 6`, 5-way `RefStabilityClassSchema`, separate `AnalysisPopulationSchema` (`rfq_maker_stable`, `non_rfq_metis`, `excluded`), `alpha_skew_flag`, and adjacent-reference diagnostics (`raw_target_vs_ref_pre_bps`, `raw_target_vs_ref_post_bps`).
  - Positive venue classifier `identifyQuoteVenue()`: distinguishes confirmed RFQ (`swapType === "rfq"` + valid Base58 `maker`), confirmed non-RFQ Metis (`router === "metis"` + positive `swapType === "aggregator"` + non-empty `route_plan` → `makerIdentity = "NOT_APPLICABLE"`), and `unidentifiable` (never inferring stability from missing fields).
  - Exact 6-decimal `BigInt` bracket evaluator `evaluateSpike02BBracket()` and strictly separate population summarizer `summarizeSpike02BByPopulation()`.
- [`src/experiments/spike02b-sensitivity.ts`](../src/experiments/spike02b-sensitivity.ts)
  - Chained alternating 8-sweep runner (`104` planned requests, `3-minute` inter-sweep pauses, `>= 2,500 ms` post-completion cooldown via `SequentialRateLimiter`).
  - Atomic `budgetedJupiterOnlyFetch` enforcing the hard `200`-attempt ceiling, strictly permitting only `https://api.jup.ag/swap/v2/order`, and rejecting any `x-api-key` or `Authorization` header.
  - All 5 circuit breakers (`consecutive_auth_errors`, `consecutive_rate_limits`, `schema_or_security_anomaly`, `excessive_error_rate`, `request_budget_reached`).
  - Isolated output path guardrail (`assertIsolatedSpike02BOutputPath`) protecting all Spike 01 and Spike 02A datasets and reports, plus RFC 4180 CSV and JSON serializers targeting `data/spike02b_quotes.{json,csv}` and `data/spike02b_brackets.{json,csv}`.
- [`tests/spike02b.test.ts`](../tests/spike02b.test.ts) — 8 comprehensive deterministic test suites (fake clocks, seeded PRNG, mocked `fetch`, zero live requests).
- [`reports/TECHNICAL_SPIKE_02B_IMPLEMENTATION.md`](TECHNICAL_SPIKE_02B_IMPLEMENTATION.md) (this report).

### Modified
- [`package.json`](../package.json) — Added `"experiment:spike02b": "tsx src/experiments/spike02b-sensitivity.ts"` script only (zero dependency changes).
- [`tests/security.test.ts`](../tests/security.test.ts) — Added `src/schemas/spike02b.schema.ts` and `src/experiments/spike02b-sensitivity.ts` to forbidden-primitive source scans, added Spike 02A dataset preservation verification, and verified zero references to `JUPITER_API_KEY`, `PYTH_API_KEY`, `hermes.pyth.network`, or router-override flags in Spike 02B code.
- [`reports/TECHNICAL_SPIKE_02B_DESIGN.md`](TECHNICAL_SPIKE_02B_DESIGN.md) & [`reports/TECHNICAL_SPIKE_02B_PREFLIGHT.md`](TECHNICAL_SPIKE_02B_PREFLIGHT.md) — Finalized for Option B (Jupiter-only), retaining verified Pyth JUP/USD feed ID and `401` findings strictly as future research.

---

## 2. Verification Results (Actual Offline Run)

### 2.1 TypeScript & Full Vitest Suite
Executed locally (`2026-12-05`, zero live HTTP requests):
- **`npm run typecheck` (`tsc --noEmit`):** **PASS** (exit code `0`, `0` errors).
- **`npm test` (`vitest run`):** **PASS** — **`5` test files, `68 / 68` tests passed** (`6.37 s`):
  - `tests/rate-limit.test.ts`: `8 / 8` passed (`102 ms`)
  - `tests/security.test.ts`: `8 / 8` passed (`184 ms`)
  - `tests/jupiter.test.ts`: `29 / 29` passed (`255 ms`)
  - `tests/spike02a.test.ts`: `15 / 15` passed (`760 ms`)
  - `tests/spike02b.test.ts`: `8 / 8` passed (`820 ms`)

### 2.2 Static Inspection of All Network-Call Paths (`src/**/*.ts`)
Searched all source files for `fetch(`, `globalThis.fetch`, `https?://`, `hermes`, `pyth`, and `/execute`:
- **Only outbound network endpoint in the entire repository:** `GET https://api.jup.ag/swap/v2/order` (enforced inside `src/providers/jupiter.ts` and additionally guarded by origin/pathname check in `src/experiments/spike02b-sensitivity.ts`).
- **Zero Pyth HTTP endpoints or `hermes.pyth.network` references** in any `src/` file (`pyth_enabled: z.literal(false)` enforced by Zod schema).
- **Zero `/execute` calls** (appears only in `assertReadOnlyOrderEndpoint()` to block execution endpoints).
- **Zero `POST` requests, zero wallet/signing libraries, zero API credential headers.**

### 2.3 Request Budget & Hard 200-Attempt Ceiling Verification
- Verified `8` sweeps × `13` steps = exact **`104` planned requests** (`48` brackets, `7 × 180,000 ms` inter-sweep pauses, `>= 2,500 ms` post-completion cooldown on all 103 transitions).
- Verified `sweepsPlanned > 8` and `hardMaxHttpAttempts > 200` throw `RangeError`.
- Verified full-scale `hardMaxHttpAttempts = 200` enforcement under repeated transient `503` retries: run halts at **exact `200` HTTP attempts** (`abort_reason: "request_budget_reached"`), never dispatching attempt `201`, while preserving every captured raw observation.

### 2.4 Repository & Prior Dataset Preservation Confirmed
Verified via `Get-ChildItem data`:
- `data/quotes.csv` (`4,293 B`), `data/quotes.json` (`6,676 B`) — **untouched** (Spike 01).
- `data/spike02a_brackets.csv` (`17,445 B`), `data/spike02a_brackets.json` (`60,206 B`), `data/spike02a_quotes.csv` (`133,087 B`), `data/spike02a_quotes.json` (`220,826 B`) — **untouched** (Spike 02A).
- No `data/spike02b_*` live files exist yet.
- Technical Spike 03 has **not** been started.
