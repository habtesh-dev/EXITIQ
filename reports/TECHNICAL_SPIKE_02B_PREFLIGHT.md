# EXITIQ — Technical Spike 02B Preflight Readiness Report (Option B — Jupiter-Only)

**Date (UTC):** 2026-12-05  
**Preflight Verdict:** **PASS — READY FOR AUTHORIZED LIVE EXECUTION (OPTION B — STRICTLY JUPITER-ONLY)**  
**Live Experiment Requests Executed During Implementation & Validation:** `0` (strictly offline deterministic verification; awaiting explicit project-lead authorization before running `npm run experiment:spike02b`).  
**Prior Datasets & Reports:** All Spike 01, 01.1, and 02A datasets and reports preserved untouched.

---

## 1. Blocker Clearance Register (All Blockers Cleared Under Option B)

| ID | Blocker | Final Status | Resolution Summary |
| :---: | :--- | :---: | :--- |
| **B-01** | Pyth Hermes JUP/USD feed ID & `HTTP 401` unauthenticated blocker | **RESOLVED *(Excluded — Option B)*** | Feed ID `0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996` (`Crypto.JUP/USD`) and `HTTP 401 unauthorized` finding retained in `TECHNICAL_SPIKE_02B_DESIGN.md` §8 for future research; Pyth excluded from Spike 02B (`pyth_enabled: false`, `0` Pyth calls). |
| **B-02** | Current Jupiter Swap API V2 `JUP -> USDC` live routability | **VERIFIED** | Preflight read-only probe (`10 JUP -> USDC`, unauthenticated, `taker` omitted) returned `HTTP 200` (`1.855698 USDC`, `0.185570 USDC/JUP`, `router: metis`, `swapType: aggregator`, `feeBps: 10`, `feeMint: USDC`, `taker: null`, `transaction: null`). |
| **B-03** | Final fixed integer base-unit JUP ladder | **VERIFIED** | Locked 6-decimal `BigInt` amounts in `src/schemas/spike02b.schema.ts`: `50` (`50000000`), `500` (`500000000`), `5,000` (`5000000000`), `50,000` (`50000000000`), `125,000` (`125000000000`), `250,000 JUP` (`250000000000`). |
| **B-04** | Offline verification of `104` planned requests, `200`-attempt hard ceiling & 5-way stability implementation | **VERIFIED** | Confirmed via `tsc --noEmit` (`0` errors), **`68 / 68` Vitest tests passing** across 5 files, and static network-call audit of all `src/**/*.ts`. |

---

## 2. Preflight Verification Checklist

| # | Check | Verification Method | Actual Result | Status |
| :---: | :--- | :--- | :--- | :---: |
| 1 | TypeScript Typecheck | `npm run typecheck` (`tsc --noEmit`) | Exit code `0`, `0` errors | **VERIFIED** |
| 2 | Full Automated Test Suite | `npm test` (`vitest run`) | `5` test files, **`68 / 68` tests passed** (`6.37 s`) | **VERIFIED** |
| 3 | Request Budget (`8 × 13 = 104`) & Cadence | `tests/spike02b.test.ts` | Exact `104` planned Jupiter requests, `48` brackets, `7 × 180,000 ms` inter-sweep pauses, `>= 2,500 ms` post-completion cooldown on all 103 transitions, `sweepsPlanned > 8` rejected | **VERIFIED** |
| 4 | Hard `200`-Attempt Ceiling | `tests/spike02b.test.ts` | Under repeated transient `503` retries across 8 sweeps, halts at exact `200` HTTP attempts (`abort_reason: "request_budget_reached"`), never dispatching attempt `201`; `hardMaxHttpAttempts > 200` rejected | **VERIFIED** |
| 5 | 6-Decimal `JUP -> USDC` `BigInt` Math & `10 bps` Accounting | `tests/spike02b.test.ts` | Exact `0.185570 USDC/JUP` replay, `10.00 bps` `route_plan_output_mismatch` preserved neutrally without double-subtracting `fee_bps`, exact `BigInt` half-up interpolation & R-7 percentiles | **VERIFIED** |
| 6 | 5-Way Router/Maker Stability & Separate Populations | `tests/spike02b.test.ts` | Verified `same_router_same_maker` (Population A), `same_router_non_rfq` (Population B, `maker_identity = NOT_APPLICABLE`, never pooled with Pop A), and zero interpolation on `same_router_different_maker`, `different_router`, and `unidentifiable_route_or_maker` (missing maker or missing `swapType`) | **VERIFIED** |
| 7 | Boundaries, `alpha_skew_flag` & Adjacent-Ref Diagnostics | `tests/spike02b.test.ts` | Verified exact `12,000 ms` vs. `12,001 ms` span boundary, `25.00` vs. `25.01 bps` drift boundary, diagnostic-only `alpha_skew_flag` (no quote modification), and non-interpolated `raw_target_vs_ref_pre_bps` / `raw_target_vs_ref_post_bps` on excluded brackets | **VERIFIED** |
| 8 | Circuit Breakers | `tests/spike02b.test.ts` | Verified `consecutive_auth_errors` (`401`), `consecutive_rate_limits` (`429`), `schema_or_security_anomaly` (unexpected `transaction`), `excessive_error_rate` (`> 25%` after `>= 10` obs), and `request_budget_reached` (`200`) | **VERIFIED** |
| 9 | Security & Static Network-Call Audit | `tests/security.test.ts` (`8 / 8`) + `Select-String src/**/*.ts` | Sole outbound path is `GET https://api.jup.ag/swap/v2/order`; zero Pyth calls, zero `/execute`, zero `taker`, zero `POST`, zero API keys, zero wallet/signing deps | **VERIFIED** |
| 10 | Output Isolation & Preservation of Prior Data | `assertIsolatedSpike02BOutputPath()` tests + `Get-ChildItem data` | `data/quotes.*` and `data/spike02a_*` untouched; Spike 02B blocks overwriting all prior datasets and reports; zero `data/spike02b_*` files exist yet | **VERIFIED** |

---

## 3. Expected Live Run Profile (Upon Explicit Project-Lead Authorization)

When authorized and executed via `npm run experiment:spike02b`:
- **Pair & Routing:** `JUP -> USDC` (`6` decimals → `6` decimals), unauthenticated, default Jupiter Swap API V2 meta-routing (`GET https://api.jup.ag/swap/v2/order`), `taker` omitted, zero Pyth requests.
- **Planned Volume:** `8` sweeps × `13` sequential requests = **`104` planned Jupiter requests** (`48` brackets: `8` per size tier `50`, `500`, `5,000`, `50,000`, `125,000`, `250,000 JUP`).
- **Expected Wall-Clock Runtime:** ~`27–29 minutes` (`7` × `3-minute` inter-sweep pauses = `21 min`, plus `8` × `~45–60 s` active sweep time).
- **Hard Upper Bound:** `200` total HTTP attempts including retries; all 5 circuit breakers active throughout.
- **Isolated Outputs Written Upon Live Run:**
  - `data/spike02b_quotes.json`
  - `data/spike02b_quotes.csv`
  - `data/spike02b_brackets.json`
  - `data/spike02b_brackets.csv`

**Action Required:** All preflight checks passed (`68 / 68` tests, `0` typecheck errors, `0` live experiment calls). Stopped and waiting for explicit project-lead authorization before running the live Technical Spike 02B experiment.
