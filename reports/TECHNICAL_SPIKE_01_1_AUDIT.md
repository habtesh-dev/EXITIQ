# EXITIQ — Technical Spike 01.1: Measurement Integrity Audit

**Date (UTC):** 2026-12-05  
**Scope:** Pre-Spike-02 measurement integrity audit of Technical Spike 01 covering rate-limit enforcement, observation timestamp semantics, quote/fee accounting, price-impact terminology, and read-only security invariants.  
**Live Network Calls During Audit:** None (`0` additional Jupiter API requests executed; original Spike 01 observations in [`data/quotes.json`](../data/quotes.json) and [`data/quotes.csv`](../data/quotes.csv) preserved intact).

---

## 1. Files Inspected

| File | Purpose in Audit |
| :--- | :--- |
| [`src/utils/rate-limit.ts`](../src/utils/rate-limit.ts) | Sequential queue, post-completion cooldown logic, retry backoff and `Retry-After` parsing |
| [`src/providers/jupiter.ts`](../src/providers/jupiter.ts) | Timestamp capture points, retry scheduling, duration measurement, fee/accounting normalization |
| [`src/schemas/jupiter.schema.ts`](../src/schemas/jupiter.schema.ts) | Request/response/observation Zod schemas, unknown-field handling, `BigInt` rate/delta helpers |
| [`src/experiments/quote-validation.ts`](../src/experiments/quote-validation.ts) | Sequential orchestration, CSV column mapping, cross-quote summary printing |
| [`tests/jupiter.test.ts`](../tests/jupiter.test.ts) | Validation, retry, timeout, size-cap, math, and CSV coverage |
| [`tests/security.test.ts`](../tests/security.test.ts) | Read-only, no-`taker`, no-`/execute`, credential redaction, and dependency checks |
| [`data/quotes.json`](../data/quotes.json) & [`data/quotes.csv`](../data/quotes.csv) | Preserved live observations from Technical Spike 01 (`2026-12-05T14:02:51Z`–`14:03:00Z`) |
| [`reports/TECHNICAL_SPIKE_01.md`](TECHNICAL_SPIKE_01.md) | Spike 01 claims on timestamps, fee accounting, and `priceImpact` |
| [`README.md`](../README.md) | Public documentation of schema fields, tests, and controls |

---

## 2. Findings and Confirmed Defects

| ID | Area | Severity | Finding / Confirmed Defect |
| :---: | :--- | :---: | :--- |
| **F-01** | Rate Limiter | Medium | `SequentialRateLimiter.schedule()` used a single `if (remaining > 0) await this.sleep(remaining)` check without re-checking the monotonic clock after wakeup. Under OS timer quantization (e.g., Windows `setTimeout` firing a few milliseconds early), a `2,500 ms` sleep could resolve at `~2,495 ms`, slightly violating the strict `>= 2,500 ms` completion-to-start guarantee. |
| **F-02** | Rate Limiter / Retries | Medium | In `JupiterQuoteClient`, transient retry backoff ran `await this.sleep(backoffMs)` *outside* `SequentialRateLimiter`, using a separate sleep hook and without flooring `computeRetryDelayMs()` to `rateLimiter.getMinIntervalMs()`. This risked mismatched sleep clocks or double-sleeping across limiter and retry layers, and lacked explicit tests proving retries honor the `>= 2,500 ms` policy. |
| **F-03** | Observation Timestamps | High | Spike 01 recorded only a single unlabeled `timestamp_utc`, captured inside `buildObservation()` *after* HTTP response body reading, JSON parsing, and Zod validation. Neither `request_started_at_utc`, `response_received_at_utc`, nor `cooldown_before_next_request_ms` was recorded. |
| **F-04** | Multi-Attempt Duration Semantics | Medium | When retries occurred, Spike 01 summed `totalHttpDurationMs` across all attempts while recording only the final `timestamp_utc`, making `timestamp_utc - request_duration_ms` inconsistent with the effective request start time on retried calls. |
| **F-05** | Quote & Fee Accounting | Medium | `platformFee` and `otherAmountThreshold` were unmodeled (dropped into `unknown_fields` without dedicated validation), and discrepancies between top-level `outAmount` and `routePlan[].swapInfo.outAmount` (specifically the `110,668` base-unit difference observed on the 10 SOL `metis` quote) were not programmatically detected or recorded as separate neutral observations. Additionally, Spike 01 prose risked over-interpreting `feeMint` vs. output netting without provider-confirmed deduction proof. |
| **F-06** | Price Impact / Cross-Quote Terminology | Low | The JSDoc on `computeRateDeltaBps()` referred to negative deltas as `"worse execution price (slippage/impact) at larger size"`, blurring cross-quote implied-rate differences (which include spot drift and router switching under sequential sampling) with pure AMM slippage. |

---

## 3. Changes Made

1. **`src/utils/rate-limit.ts`**
   - Replaced single-pass `if (remaining > 0)` sleep with a monotonic re-checking `while` loop (with a safety break if a synthetic mock clock does not advance), preventing early timer wakeups from violating `>= 2,500 ms`.
   - Added `scheduleWithTiming(task, { minDelayMs })` so per-call delays (retry backoff / `Retry-After`) are unified inside the single serialization queue and strictly floored by `Math.max(minIntervalMs, minDelayMs)`.
   - Added `minDelayMs` floor support to `computeRetryDelayMs()`.
2. **`src/providers/jupiter.ts`**
   - Routed all transient retries through `rateLimiter.scheduleWithTiming(..., { minDelayMs: pendingRetryDelayMs })` and removed the separate external retry `sleep` path.
   - Captured explicit `request_started_at_utc` immediately before `fetchImpl`, `response_received_at_utc` immediately after `readBoundedResponseText` completes (or `null` when no HTTP response arrives on timeout/network/size-limit abort), and per-attempt `request_duration_ms`.
   - Added `getReadOnlyQuoteWithTiming()` returning exact monotonic `firstAttemptStartedAtMs` and `finalAttemptFinishedAtMs` for batch cooldown measurement.
   - Attached neutral `accounting_observations`, `fee_mint`, and `other_amount_threshold` without mutating `output_amount_base_units`.
3. **`src/schemas/jupiter.schema.ts`**
   - Added explicit timing columns (`request_started_at_utc`, `response_received_at_utc`, `cooldown_before_next_request_ms`), fee metadata columns (`fee_mint`, `other_amount_threshold`), and `accounting_observations` to `QuoteObservationSchema`.
   - Added `JupiterPlatformFeeSchema` and `otherAmountThreshold` validation to `JupiterOrderResponseSchema`.
   - Added `inspectQuoteAccounting()` using exact `BigInt` math to detect and record `route_plan_output_mismatch`, `fee_metadata_mismatch`, and `other_amount_threshold_mismatch` as separate neutral observations.
   - Clarified JSDoc semantics on `price_impact` and `computeRateDeltaBps()`.
4. **`src/experiments/quote-validation.ts`**
   - Updated `runQuoteValidationExperiment()` to compute exact monotonic `cooldown_before_next_request_ms` for observations `0 .. N - 2` once request `i + 1` starts, keeping `null` on the final observation.
   - Updated `CSV_COLUMNS` and `serializeObservationsToCsv()` to include the explicit timestamp, cooldown, fee metadata, and accounting observation columns.
5. **Tests**
   - Added [`tests/rate-limit.test.ts`](../tests/rate-limit.test.ts) (8 deterministic fake-clock / deferred-promise tests).
   - Expanded [`tests/jupiter.test.ts`](../tests/jupiter.test.ts) with 3 fee-accounting discrepancy tests including an exact replay of the observed 10 SOL `metis` (`ZeroFi`) quote and 1 SOL `jupiterz` quote.
   - Expanded [`tests/security.test.ts`](../tests/security.test.ts) to verify that the preserved original Spike 01 [`data/quotes.json`](../data/quotes.json) remains strictly read-only (`taker: null`, `transaction: null`).
6. **Preservation of Original Spike 01 Data**
   - [`data/quotes.json`](../data/quotes.json) and [`data/quotes.csv`](../data/quotes.csv) were **not overwritten or altered**.

---

## 4. Timestamp Interpretation

### 4.1 New Explicit Schema Semantics (Spike 01.1 onward)

| Field | Exact Recording Point | Nullability |
| :--- | :--- | :--- |
| `request_started_at_utc` | Captured immediately before `fetchImpl()` is invoked (after rate-limiter cooldown has completed). | Non-null |
| `response_received_at_utc` | Captured immediately after the HTTP response body finishes reading within the size cap. | `null` if no HTTP response completed (timeout, network failure, or oversized stream abort) |
| `request_duration_ms` | Monotonic duration (`nowMs()` delta, rounded to integer ms) from immediately before `fetchImpl()` until response body read completes or fails. Excludes local rate-limiter cooldown. | Non-null integer `>= 0` |
| `cooldown_before_next_request_ms` | Monotonic elapsed ms from completion of request `N` to start of request `N + 1`'s first HTTP attempt. | `null` for standalone calls or the final observation in a sequence |
| `timestamp_utc` | Observation record finalization timestamp (after JSON parsing and Zod validation). Retained for continuity with Spike 01. | Non-null |

### 4.2 Retrospective Interpretation of Preserved Spike 01 Observations (`data/quotes.json`)

Code inspection of Spike 01's `src/providers/jupiter.ts` confirms that `timestamp_utc` in the preserved [`data/quotes.json`](../data/quotes.json) was recorded **after HTTP completion, JSON parsing, and Zod validation** (not before the request started):

| Obs # | Size | Recorded `timestamp_utc` | Recorded `request_duration_ms` | Wall-Clock Delta Since Prior `timestamp_utc` | Implied Cooldown (`Delta - duration_N`) |
| :---: | :---: | :--- | :---: | :---: | :---: |
| 1 | `0.1 SOL` | `2026-12-05T14:02:51.982Z` | `1567 ms` | — | — |
| 2 | `1 SOL` | `2026-12-05T14:02:55.289Z` | `798 ms` | `3,307 ms` | `~2,509 ms` (inferred) |
| 3 | `10 SOL` | `2026-12-05T14:03:00.483Z` | `2681 ms` | `5,194 ms` | `~2,513 ms` (inferred) |

**Fields that CANNOT be established with certainty retrospectively from Spike 01's `data/quotes.json`:**
- **Exact `request_started_at_utc`:** Can only be approximated as `timestamp_utc - request_duration_ms` under the assumption of zero retries and negligible local parsing/validation overhead (typically `< 10 ms`); exact sub-millisecond start time was not recorded.
- **Exact `response_received_at_utc`:** Close to `timestamp_utc`, but the exact boundary between stream completion and post-Zod object finalization was not captured separately.
- **Exact `cooldown_before_next_request_ms`:** Not directly persisted in Spike 01; the `~2,509 ms` and `~2,513 ms` figures above are inferred by subtracting `request_duration_ms` from wall-clock `timestamp_utc` deltas, which conflates limiter sleep with local parsing/scheduling overhead and any wall-clock drift.
- **Whether any transient retry occurred:** Attempt count was not persisted in Spike 01 (though the inferred `~2,509 ms` / `~2,513 ms` gaps and `totalTime: 46–48 ms` are consistent with single-attempt completion).

---

## 5. Rate-Limiter Verification

All rate-limiter properties are now deterministically verified without arbitrary wall-clock sleeps in [`tests/rate-limit.test.ts`](../tests/rate-limit.test.ts):

- **Completion-to-start `>= 2,500 ms`:** Verified across 3 sequential requests (`start[N+1] - finish[N] === 2,500 ms`).
- **Slow request (`4,200 ms > 2,500 ms`) cannot bypass cooldown:** Request 2 still starts at `4,200 + 2,500 = 6,700 ms` (`cooldownSincePreviousMs === 2,500 ms`).
- **Early timer wakeup protection:** Simulated OS timer returning `8 ms` early (`2,492 ms`) triggers a follow-up `8 ms` sleep so completion-to-start gap is strictly `2,500 ms`.
- **Zero overlapping requests:** Three concurrent `scheduleWithTiming()` calls gated by controlled `Deferred` promises execute strictly sequentially (`maxActiveCount === 1`, exact order `[1, 2, 3]`, `start[i+1] - end[i] >= 2,500 ms`).
- **Rejecting tasks preserve cooldown:** A throwing task still updates `lastFinishedAtMs` in `catch`, forcing the subsequent request to wait `2,500 ms`.
- **Retries obey rate-limit policy without double-sleeping:**
  - HTTP `429` with `Retry-After: 4` waits exactly `4,000 ms` (not `4,000 + 2,500`).
  - HTTP `503` with `retryBaseDelayMs: 10` is floored to `minIntervalMs` (`2,500 ms` base -> `5,000 ms` on second retry), never violating the `2,500 ms` policy.

---

## 6. Fee-Accounting Findings

Inspection of the preserved Spike 01 observations in [`data/quotes.json`](../data/quotes.json):

| Obs # | Size | Router | Top-Level `outAmount` | `routePlan[0].swapInfo.outAmount` | Difference (`routePlan - outAmount`) | `feeBps` | `feeMint` | `platformFee` | `otherAmountThreshold` |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- | :---: |
| 1 | `0.1 SOL` | `jupiterz` | `5525182` | `5525182` | `0` (`0.00 bps`) | `2` | SOL (`So111...`) | `{ feeBps: 2, feeMint: SOL }` | `5525182` |
| 2 | `1 SOL` | `jupiterz` | `55336590` | `55336590` | `0` (`0.00 bps`) | `2` | SOL (`So111...`) | `{ feeBps: 2, feeMint: SOL }` | `55336590` |
| 3 | `10 SOL` | `metis` | `553229429` | `553340097` | `+110668` (`+2.00 bps` of routePlan) | `2` | SOL (`So111...`) | `{ feeBps: 2, feeMint: SOL }` | `553229429` |

### Audited Accounting Rules Enforced in Code

1. **Top-level `outAmount` is the provider's quoted output:** `output_amount_base_units` and `computeImpliedRate()` always use top-level `outAmount` verbatim.
2. **Never subtract a reported fee twice:** `fee_bps` is stored as metadata and is never subtracted from `output_amount_base_units`.
3. **No unverified gross/net assumption on `routePlan`:** Because `jupiterz` returned `routePlan.outAmount === outAmount` while `metis` returned `routePlan.outAmount > outAmount` by `110,668` base units (`2.00 bps`), EXITIQ does **not** assume `routePlan` outputs are universally gross or universally net.
4. **No unverified claim of fee-deduction currency:** Although the `10 SOL` `metis` discrepancy numerically equals `2.00 bps` of `553,340,097` (in USDC base units) while `feeMint` and `platformFee.feeMint` list SOL (`So111...`), quote-only API payloads alone do not independently establish on-chain fee collection mechanics across routers. `fee_mint` is preserved strictly as provider-reported metadata, and the discrepancy is logged neutrally in `accounting_observations` without claiming which token a fee is deducted in.
5. **Multi-hop safety:** `inspectQuoteAccounting()` aggregates only terminal legs whose `swapInfo.outputMint === output_mint` (when `output_mint` does not appear as an intermediate hop input) and records `fee_metadata_mismatch` and `other_amount_threshold_mismatch` separately.

---

## 7. Price Impact Semantics (Strict Separation)

EXITIQ preserves Jupiter's `priceImpact` verbatim as `price_impact` (a **provider-supplied metric**) and does **not** rename it to AMM slippage, pure liquidity impact, or fold it into a composite score. Four distinct concepts must remain separate across all EXITIQ datasets and reports:

1. **Provider-reported price impact (`price_impact`):** The exact value supplied by Jupiter (`priceImpact`, or legacy `priceImpactPct` if absent). Its internal formula is provider-defined and may vary by router or API version.
2. **Quote versus USD reference-price deviation:** The percentage difference between Jupiter's quoted `outUsdValue` and `inUsdValue`. In Spike 01, this closely tracked Jupiter's `priceImpact` and turned positive (`+0.1771%` on Observation 2) when the RFQ quote beat Jupiter's reference USD feed — proving it is sensitive to reference-price lag rather than pure pool depth.
3. **Position-size execution sensitivity:** How quoted output per unit input changes strictly as a function of trade size at a fixed market state (requires bracketed or synchronized sampling to separate from spot drift and router switches).
4. **Actual realized execution cost:** The true end-to-end cost observed only upon on-chain settlement, incorporating quote-to-landing price drift, transaction failure/retry risk, priority/Jito fees, and MEV/sandwich impact (explicitly out of scope for read-only quote spikes).

---

## 8. Verification & Actual Test Results

Executed locally after all audit changes (no live Jupiter requests made):

1. **TypeScript typecheck (`npm run typecheck` -> `tsc --noEmit`):** **PASSED** (exit code `0`, 0 errors).
2. **Full Vitest suite (`npm test` -> `vitest run`):** **PASSED** (`3` test files, `44` tests passed in `1.19 s`):
   - [`tests/rate-limit.test.ts`](../tests/rate-limit.test.ts): **8 / 8 passed** (`38 ms`) — completion-to-start `2,500 ms` enforcement, slow request non-bypass, early wakeup re-check, zero concurrent overlap, rejecting-task cooldown, retry backoff / `Retry-After` policy, explicit timestamp/cooldown recording, and `null` response timestamp on network failure.
   - [`tests/jupiter.test.ts`](../tests/jupiter.test.ts): **29 / 29 passed** (`116 ms`) — schema validation, malformed/missing rejection without retries, bounded transient retries, timeout & size-limit enforcement, `BigInt` math, CSV serialization, and the 3 new fee-accounting tests (including exact replay of the observed 10 SOL `metis` discrepancy and 1 SOL `jupiterz` quote).
   - [`tests/security.test.ts`](../tests/security.test.ts): **7 / 7 passed** (`43 ms`) — `/execute` block, `taker` block, `GET`-only enforcement, credential redaction, prototype-pollution stripping, dependency/source audits, and verification that preserved Spike 01 [`data/quotes.json`](../data/quotes.json) remains strictly read-only.

---

## 9. Remaining Limitations

1. **Original Spike 01 data predates the explicit timestamp columns:** [`data/quotes.json`](../data/quotes.json) and [`data/quotes.csv`](../data/quotes.csv) were intentionally preserved untouched; future runs will emit the new explicit timestamp, cooldown, fee-metadata, and accounting-observation columns.
2. **Retry attempt count is not yet a persisted CSV/JSON column:** `getReadOnlyQuoteWithTiming()` returns `attemptCount` to callers, while `QuoteObservation` records the effective attempt's `request_started_at_utc`, `response_received_at_utc`, and `request_duration_ms`. If Spike 02 expects frequent 429/5xx retries, persisting `attempt_count` in the observation schema should be considered.
3. **Quote-only fee verification ceiling:** Without inspecting Jupiter's official Swap V2 settlement documentation or settled public on-chain transactions (read-only RPC/indexer), quote responses alone cannot definitively confirm how `feeMint` interacts with `outAmount` on every router (`metis`, `jupiterz`, `okx`, `dflow`).
4. **Sequential sampling still introduces spot-drift confounding:** Rate-limited sequential quotes remain non-atomic across sizes until Spike 02 introduces bracketed sampling (`S_ref -> S_target -> S_ref`).

---

## 10. Recommendation for Technical Spike 02

**Ready to proceed to Technical Spike 02** (not started in this task).

The measurement layer now enforces deterministic completion-to-start rate limiting across normal calls and retries, records unambiguous start/receipt/duration/cooldown timing, preserves accounting discrepancies neutrally without double-subtracting fees, and keeps all four price-impact/cost concepts strictly separated. Technical Spike 02 should build directly on this audited foundation using **bracketed multi-size sampling**, **larger size tiers and lower-liquidity SPL pairs**, and **router-stratified analysis** while preserving the same strictly read-only security boundary.
