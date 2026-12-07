# EXITIQ — Technical Spike 02A Implementation Report

**Date (UTC):** 2026-12-05  
**Scope:** Controlled, strictly read-only exploratory position-size exit sensitivity measurement on `SOL -> USDC` using Jupiter Swap API V2 (`GET https://api.jup.ag/swap/v2/order`).  
**Live API Requests Made:** `0` (awaiting explicit authorization following preflight).  
**New Dependencies Added:** None (`package.json` runtime and dev dependencies unchanged).

---

## 1. Approved Configuration Encoded in Code

All 10 approved decisions from the Spike 02A authorization are enforced as constants and runtime invariants in [`src/schemas/spike02a.schema.ts`](../src/schemas/spike02a.schema.ts) and [`src/experiments/spike02a-sensitivity.ts`](../src/experiments/spike02a-sensitivity.ts):

| Decision | Implemented Enforcement |
| :--- | :--- |
| 1. `SOL -> USDC` only | Hard-coded `SPIKE02A_SOL_MINT` (`So11111111111111111111111111111111111111112`) -> `SPIKE02A_USDC_MINT` (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`); no other pairs accepted. |
| 2. Position-size ladder | `SPIKE02A_TARGET_LADDER_BASE_UNITS`: `0.1`, `1`, `10`, `100`, `500`, `1,000 SOL` (`100000000` through `1000000000000` lamports). |
| 3. `0.1 SOL` null calibration reference | `SPIKE02A_REFERENCE_AMOUNT_BASE_UNITS = "100000000"`; every sweep includes `0.1 SOL` as a target bracketed by `0.1 SOL` (`is_null_control = true`). |
| 4. Six chained alternating bracketed sweeps | `SPIKE02A_SWEEP_COUNT = 6`; `buildChainedSweepSchedule()` builds `R_0 -> T_1 -> R_1 -> ... -> T_6 -> R_6` (`13` steps/sweep, seeded Mulberry32 Fisher-Yates permutation per sweep). |
| 5. Maximum `78` planned requests | `SPIKE02A_PLANNED_REQUESTS = 78`; `runSpike02AExperiment()` rejects `sweepsPlanned > 6` with `RangeError`. |
| 6. Five-minute inter-sweep interval | `SPIKE02A_INTER_SWEEP_DELAY_MS = 300_000` ms executed between sweeps `0..4 -> 1..5`. |
| 7. `>= 2,500 ms` post-completion cooldown | Enforced via Spike 01.1's `SequentialRateLimiter` (monotonic re-checking `while` loop across all normal requests and transient retries). |
| 8. Unauthenticated Jupiter API access | `JupiterQuoteClient` constructed with `apiKey: undefined`; Spike 02A never reads `JUPITER_API_KEY`; fetch wrapper throws `SecurityGuardrailError` if `x-api-key` or `authorization` is ever present. |
| 9. Default Jupiter Swap V2 meta-routing only | Query parameters restricted strictly to `{ inputMint, outputMint, amount }`; no `taker`, no `/execute`, no `slippageBps`, `excludeRouters`, or `onlyDirectRoutes`. |
| 10. No router-filtered comparison arm | Single baseline meta-routing path only. |

---

## 2. Files Created and Modified

### Created
- [`src/schemas/spike02a.schema.ts`](../src/schemas/spike02a.schema.ts)
  - Zod schemas: `Spike02ARawObservationSchema`, `Spike02ABracketSchema`, `SizeSummaryStatsSchema`, `SweepSummarySchema`, `AbortReasonSchema`, `Spike02ARawArtifactSchema`, `Spike02ABracketsArtifactSchema`.
  - Exact `BigInt` rational/scaled-integer math: `divideBigIntHalfUp()`, `parseDecimalToScaledBigInt()`, `parseDecimalNumberToRational()`, `computeUsdRefDeviationBps()`, `computeQuoteMidpointEpochMs()`, `computeExactBracketSensitivity()`, `computeExactPercentileBps()`, `evaluateBracket()`, and `summarizeBracketsBySize()`.
- [`src/experiments/spike02a-sensitivity.ts`](../src/experiments/spike02a-sensitivity.ts)
  - Deterministic PRNG (`createMulberry32`, `shuffleDeterministic`) and chained sweep scheduler (`buildChainedSweepSchedule`).
  - Hard 200-attempt HTTP budget wrapper (`budgetedUnauthenticatedFetch`) plus per-request retry capping so total HTTP attempts (including transient retries) can never exceed `200`.
  - Five automated circuit breakers (`Spike02ACircuitBreaker` + budget ceiling).
  - Isolated output path guardrail (`assertIsolatedSpike02AOutputPath`) and RFC 4180 CSV / JSON serializers targeting `data/spike02a_quotes.{json,csv}` and `data/spike02a_brackets.{json,csv}`.
  - Exploratory CLI summary reporting median, dispersion (IQR, P25, P75, min, max), valid/clean counts, router breakdown, and individual sweep summaries.
- [`tests/spike02a.test.ts`](../tests/spike02a.test.ts) — 15 deterministic fake-clock / mocked-fetch tests covering math, schedule, non-interpolation, quality gates, accounting, circuit breakers, 200-attempt ceiling, and isolated file serialization.

### Modified
- [`package.json`](../package.json) — Added `"experiment:spike02a": "tsx src/experiments/spike02a-sensitivity.ts"` script only (no dependency changes).
- [`tests/security.test.ts`](../tests/security.test.ts) — Extended static source-code scanning to include `src/schemas/spike02a.schema.ts` and `src/experiments/spike02a-sensitivity.ts`, and added an explicit assertion that Spike 02A never references `JUPITER_API_KEY` or router-filter query parameters.

### Preserved Untouched
- [`data/quotes.json`](../data/quotes.json) & [`data/quotes.csv`](../data/quotes.csv)
- [`reports/TECHNICAL_SPIKE_01.md`](TECHNICAL_SPIKE_01.md), [`reports/TECHNICAL_SPIKE_01_1_AUDIT.md`](TECHNICAL_SPIKE_01_1_AUDIT.md), [`reports/TECHNICAL_SPIKE_02_DESIGN.md`](TECHNICAL_SPIKE_02_DESIGN.md)

---

## 3. Exact Arithmetic & Documented Rounding Policy

All rate, drift, interpolation, sensitivity, and percentile calculations execute strictly in **`BigInt`** without IEEE-754 float division on token base units:

1. **Half-Up Rounding Away From Zero (`divideBigIntHalfUp`):**
   - For rational $\frac{N}{D}$ ($D > 0$) scaled by $10^p$: compute $q = \lfloor |N \cdot 10^p| / D \rfloor$ and $r = |N \cdot 10^p| \bmod D$.
   - Round magnitude to $q + 1$ iff $2r \ge D$; restore sign (`0` is always unsigned `"0.00"`).
2. **Interpolation & Sensitivity (`computeExactBracketSensitivity`):**
   - Midpoint timestamp: $t_i = \lfloor(t_{\text{start},i} + t_{\text{recv},i})/2\rfloor$ (integer ms).
   - Weights $w_1 = t_{\text{post}} - t_T$, $w_2 = t_T - t_{\text{pre}}$, $W = w_1 + w_2$.
   - Exact cross-multiplied sensitivity:
     $$\text{sensitivity}_{\text{bps}} = \frac{(A_{\text{out},T} \cdot W \cdot S_{\text{ref}} - A_{\text{in},T} \cdot (w_1 A_{\text{out,pre}} + w_2 A_{\text{out,post}})) \cdot 10{,}000}{A_{\text{in},T} \cdot (w_1 A_{\text{out,pre}} + w_2 A_{\text{out,post}})}$$
   - Precision: implied rates and $\alpha$ rounded to `6` decimal places; `ref_drift_bps`, `bracketed_sensitivity_bps`, `usd_ref_deviation_bps`, and summary statistics rounded to `2` decimal places (`0.01 bps`).
3. **Summary Percentiles (`computeExactPercentileBps`):**
   - Computed over exact integer hundredths of a bps using standard R-7 linear interpolation (`pos = p * (n - 1) / 100`) rounded half-up to `0.01 bps`.

---

## 4. Non-Interpolation & Accounting Integrity

- **Missing/failed quotes (`bracket_status = "incomplete_quote"`):** If any of `R_pre`, `T`, or `R_post` fails HTTP 200 or Zod validation, `interpolated_ref_rate` and `bracketed_sensitivity_bps` remain `null`. Non-adjacent references are never bridged.
- **Unstable references (`bracket_status = "unstable_reference"`):** If `R_pre.router !== R_post.router` (`router_regime = "reference_switched"`), **zero interpolation is performed** (`interpolated_ref_rate = null`, `bracketed_sensitivity_bps = null`, `bracket_quality = "router_instability_ref"`).
- **Non-monotonic timestamps (`bracket_status = "invalid_timing"`):** If `!(t_pre < t_T < t_post)`, zero interpolation is performed.
- **Temporal quality gates:** Brackets with `bracket_span_ms > 20,000 ms` (`degraded_span`) or `|ref_drift_bps| > 25.00 bps` (`high_drift`) are preserved in full in both JSON and CSV outputs and excluded from `n_clean` summaries.
- **Fee & price-impact separation:** Top-level `outAmount` is preserved verbatim without double-subtracting `fee_bps`; `accounting_observations` discrepancies are counted per bracket; `provider_price_impact`, `usd_ref_deviation_bps`, and `bracketed_sensitivity_bps` remain strictly separate columns.

---

## 5. Circuit Breakers & Isolated Outputs

| Stop Condition | Trigger | `abort_reason` |
| :--- | :--- | :--- |
| Auth failure | `>= 3` consecutive HTTP `401` / `403` | `consecutive_auth_errors` |
| Rate-limit exhaustion | `>= 3` consecutive exhausted HTTP `429` | `consecutive_rate_limits` |
| Schema / security anomaly | `>= 3` consecutive `invalid` OR any unexpected non-empty `transaction` | `schema_or_security_anomaly` |
| Elevated error share | Non-200 or `invalid` share `> 25%` once `>= 10` observations attempted | `excessive_error_rate` |
| Hard attempt ceiling | Total HTTP attempts (including retries) reaches `200` | `request_budget_reached` |

Isolated live output destinations (will be created only after explicit live authorization):
- `data/spike02a_quotes.json`
- `data/spike02a_quotes.csv`
- `data/spike02a_brackets.json`
- `data/spike02a_brackets.csv`
