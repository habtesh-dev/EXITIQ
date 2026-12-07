# EXITIQ — Technical Spike 02A Preflight Readiness Report

**Date (UTC):** 2026-12-05  
**Preflight Verdict:** **PASS — READY FOR AUTHORIZED LIVE EXECUTION**  
**Live Network Requests Executed During Preflight:** `0` (strictly offline deterministic verification; awaiting explicit authorization before running `npm run experiment:spike02a`).

---

## 1. Preflight Verification Checklist

| # | Check | Verification Method | Actual Result | Status |
| :---: | :--- | :--- | :--- | :---: |
| 1 | TypeScript Typecheck | `npm run typecheck` (`tsc --noEmit`) | Exit code `0`, `0` errors across `src/**/*.ts` and `tests/**/*.ts` | **PASS** |
| 2 | Full Automated Test Suite | `npm test` (`vitest run`) | `4` test files passed, **`60 / 60` tests passed** in `1.75 s` | **PASS** |
| 3 | Rate-Limiter & Timestamp Integrity | `tests/rate-limit.test.ts` (`8 / 8`) + `tests/spike02a.test.ts` | Verified `>= 2,500 ms` completion-to-start cooldown across requests & retries, slow-request non-bypass, early wakeup re-check, zero overlap, 5-min (`300,000 ms`) inter-sweep pauses, and explicit `request_started_at_utc` / `response_received_at_utc` / `cooldown_before_next_request_ms` | **PASS** |
| 4 | Quote, Fee Accounting & Non-Interpolation | `tests/jupiter.test.ts` (`29 / 29`) + `tests/spike02a.test.ts` (`15 / 15`) | Verified top-level `outAmount` preserved untouched, no double fee subtraction, neutral `routePlan` / `platformFee` / `otherAmountThreshold` discrepancy recording, exact `BigInt` half-up interpolation & R-7 percentiles, and **zero interpolation** across missing quotes or `reference_switched` unstable references | **PASS** |
| 5 | 78-Request Planned Budget & Hard 200 Ceiling | `tests/spike02a.test.ts` | Verified `6` sweeps × `13` steps = exact `78` planned requests; `sweepsPlanned > 6` rejected; `hardMaxHttpAttempts > 200` rejected; budgeted fetch wrapper + retry capping guarantees HTTP attempts never exceed ceiling even under repeated transient `503` retries | **PASS** |
| 6 | Automated Circuit Breakers | `tests/spike02a.test.ts` | Verified all 5 abort triggers (`consecutive_auth_errors`, `consecutive_rate_limits`, `schema_or_security_anomaly` incl. unexpected `transaction`, `excessive_error_rate > 25%` after `>= 10` obs, and `request_budget_reached`) halt cleanly and preserve partial raw data | **PASS** |
| 7 | Read-Only & Unauthenticated Security Controls | `tests/security.test.ts` (`8 / 8`) + `tests/spike02a.test.ts` | Verified `/execute` and `taker` blocked, `GET`-only, zero wallet/signing/execution deps or primitives, zero `x-api-key` or `Authorization` headers even when `process.env.JUPITER_API_KEY` is populated, and `SOL -> USDC` default meta-routing only | **PASS** |
| 8 | Output Isolation & Preservation of Prior Artifacts | Directory inspection + `assertIsolatedSpike02AOutputPath()` tests | Confirmed `data/quotes.json` (`6,676 B`), `data/quotes.csv` (`4,293 B`), `reports/TECHNICAL_SPIKE_01.md`, `reports/TECHNICAL_SPIKE_01_1_AUDIT.md`, and `reports/TECHNICAL_SPIKE_02_DESIGN.md` are untouched; Spike 02A outputs isolated to `data/spike02a_*.{json,csv}` and guarded against writing protected filenames | **PASS** |

---

## 2. Actual Test Suite Output Summary

Executed locally (`2026-12-05`):

```text
> tsc --noEmit
(exit code 0, 0 errors)

> vitest run
 ✓ tests/rate-limit.test.ts (8 tests) 45ms
 ✓ tests/security.test.ts (8 tests) 74ms
 ✓ tests/jupiter.test.ts (29 tests) 153ms
 ✓ tests/spike02a.test.ts (15 tests) 347ms

 Test Files  4 passed (4)
      Tests  60 passed (60)
   Duration  1.75s
```

---

## 3. Preserved Baseline File Check

Confirmed untouched prior artifacts before live authorization:

| File | Size (bytes) | Status |
| :--- | :---: | :--- |
| `data/quotes.json` | `6,676` | Preserved untouched (Spike 01) |
| `data/quotes.csv` | `4,293` | Preserved untouched (Spike 01) |
| `reports/TECHNICAL_SPIKE_01.md` | `10,734` | Preserved untouched |
| `reports/TECHNICAL_SPIKE_01_1_AUDIT.md` | `19,138` | Preserved untouched |
| `reports/TECHNICAL_SPIKE_02_DESIGN.md` | `29,838` | Preserved untouched |

No `data/spike02a_*` live output files have been created yet.

---

## 4. Expected Live Run Profile (Upon Explicit Authorization)

When authorized and executed via `npm run experiment:spike02a`:
- **Pair & Routing:** `SOL -> USDC`, unauthenticated, default Jupiter Swap API V2 meta-routing (`GET https://api.jup.ag/swap/v2/order`), `taker` omitted.
- **Planned Volume:** `6` sweeps × `13` sequential requests = `78` planned requests (`36` brackets: `6` per size tier `0.1`, `1`, `10`, `100`, `500`, `1,000 SOL`).
- **Expected Wall-Clock Runtime:** ~`29–32 minutes` (`5` × `5-minute` inter-sweep pauses = `25 min`, plus `6` × `~45–60 s` active sweep time).
- **Hard Upper Bound:** `200` total HTTP attempts including retries; automated circuit breakers active throughout.
- **Outputs Written:**
  - `data/spike02a_quotes.json`
  - `data/spike02a_quotes.csv`
  - `data/spike02a_brackets.json`
  - `data/spike02a_brackets.csv`

**Action Required:** Preflight is complete with zero failures. Waiting for explicit user authorization before executing the live Technical Spike 02A experiment.
