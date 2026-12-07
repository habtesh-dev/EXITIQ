# EXITIQ — Technical Spike 02D: Offline Preflight Report

**Project:** EXITIQ  
**Phase:** Technical Spike 02D — Offline Preflight & Readiness Audit  
**Date:** 2026-12-05  
**Mode:** Strictly offline verification (zero live HTTP calls, zero production code changes, zero modifications to historical datasets/reports)  
**Companion Documents:**
- [TECHNICAL_SPIKE_02D_DESIGN.md](./TECHNICAL_SPIKE_02D_DESIGN.md)
- [JUPITER_FEE_ACCOUNTING_DOCUMENTATION_REVIEW.md](./JUPITER_FEE_ACCOUNTING_DOCUMENTATION_REVIEW.md)
- [TECHNICAL_SPIKE_02D_DECISION_RECORD.md](./TECHNICAL_SPIKE_02D_DECISION_RECORD.md)

---

## 1. Documentation Research Findings Summary

Reviewed official Jupiter developer documentation (`developers.jup.ag/docs/swap/order-and-execute`, `developers.jup.ag/docs/api-reference/swap/order`, `developers.jup.ag/docs/swap`) on `2026-12-05` (full analysis in [JUPITER_FEE_ACCOUNTING_DOCUMENTATION_REVIEW.md](./JUPITER_FEE_ACCOUNTING_DOCUMENTATION_REVIEW.md)):

- **Fee Tier Alignment:** Official Swap V2 `/order` fee tiers (`0 bps` buying Jupiter/pegged pairs, `2 bps` SOL-to-stablecoin, `5 bps` LST-to-stablecoin, `10 bps` general pairs, `50 bps` tokens `< 24h`) align numerically with EXITIQ's historical observations (`2 bps` on `SOL -> USDC` in Spikes 01/02A; `10 bps` on `JUP -> USDC` in Spike 02B) and predict `10 bps` for `RAY -> USDC` (or `5 bps` for backup `JitoSOL -> USDC`).
- **Endpoint & Authentication Watch Item:** Official `/order` API reference examples show `https://api.jup.ag/swap/v2/order` with an `x-api-key` header, whereas Spikes 01, 02A, and 02B succeeded unauthenticated (`185/185` HTTP `200`). Unauthenticated availability is NOT guaranteed indefinitely; Spike 02D's abort rules (`HTTP 401/403` immediate stop) handle this cleanly.
- **Unresolved Accounting Settlement:** Official docs explain `/execute` wallet-vs.-route balance fields (`totalInputAmount`, `inputAmountResult`, `outputAmountResult`, `totalOutputAmount`), **but do not resolve** why `80/80` historical `metis` `/order` quotes showed a `floor(termSum * feeBps / 10000)` mismatch (even when `feeMint` was `SOL` in 01/02A) while `0/104` `jupiterz` and `0/1` `okx` quotes showed none, and `0/185` historical responses contained `platformFee.amount`. Neutral product wording is retained verbatim: *"Observed quote accounting difference. Settlement interpretation not independently verified."*

---

## 2. Asset Candidate Verification Matrix

| Pair / Token | Mint Address (Base58) | Decimals | Primary Official Documentation Source | Historical Repo Evidence (`data/*`) | Verification Status |
|---|---|---:|---|---|---|
| **USDC** *(output asset)* | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | `6` | Jupiter Swap V2 API docs (`developers.jup.ag`) + prior spikes | `510` appearances across Spikes 01, 02A, 02B | **VERIFIED** (Approved) |
| **JUP** *(Arm 1 input)* | `JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN` | `6` | Jupiter documentation + Spike 02B live dataset (`104/104` HTTP `200`) | `246` appearances; median `50 JUP` rate `0.182682 USDC/JUP` | **VERIFIED** (Approved) |
| **RAY** *(Arm 2 preferred)* | `4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R` | `6` | Raydium official documentation (`docs.raydium.io`, retrieved `2026-12-05`; max supply `555M`, mint authority revoked) | **`21` appearances** in live Spike 02B `routePlan` hops including direct `RAY -> USDC` `Raydium CLMM` legs (median `1.0472 USDC/RAY`) | **VERIFIED** (Preferred — note: documented + hop-observed; direct `/order` `RAY -> USDC` quote not yet tested live) |
| **JitoSOL** *(Arm 2 backup)* | `J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn` | `9` | Jito official documentation (`docs.jito.network`, retrieved `2026-12-05`; stake pool `Jito4APy...`) | **`2` appearances** in live Spike 02B `routePlan` hops (`1.313893 SOL/JitoSOL` ≈ `\$71.05` at 02A median SOL) | **VERIFIED** (Backup) |
| **ORCA** *(evaluated #3)* | `orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE` | `6` *(unverified)* | Offline search returned third-party sites only (`cherry.fun`, `securities.io`), not first-party `docs.orca.so` | `0` repo observations; no offline price anchor | **`UNVERIFIED`** (Not Approved) |

---

## 3. Exact `BigInt` Mint & Decimal Base-Unit Calculations

All input quantities are integer strings computed strictly via `humanUnits * 10n ** BigInt(decimals)` (zero IEEE-754 floating-point math):

| Arm / Pair | Input Decimals | Tier | Human Amount | Exact `BigInt` Formula | Exact Base-Unit String | Repo-Anchored Approx. Notional (`2026-12-05`) |
|---|---:|---|---:|---|---|---:|
| **Arm 1:** `JUP -> USDC` | `6` | Null / Ref | `50` | `50n * 10n ** 6n` | `"50000000"` | `~\$9.13` (`@ 0.182682`) |
| **Arm 1:** `JUP -> USDC` | `6` | Intermediate | `50,000` | `50_000n * 10n ** 6n` | `"50000000000"` | `~\$9,134` |
| **Arm 1:** `JUP -> USDC` | `6` | Large | `250,000` | `250_000n * 10n ** 6n` | `"250000000000"` | `~\$45,671` |
| **Arm 2 (Pref):** `RAY -> USDC` | `6` | Null / Ref | `10` | `10n * 10n ** 6n` | `"10000000"` | `~\$10.47` (`@ 1.0472`) |
| **Arm 2 (Pref):** `RAY -> USDC` | `6` | Intermediate | `10,000` | `10_000n * 10n ** 6n` | `"10000000000"` | `~\$10,472` |
| **Arm 2 (Pref):** `RAY -> USDC` | `6` | Large | `50,000` | `50_000n * 10n ** 6n` | `"50000000000"` | `~\$52,360` |
| **Arm 2 (Backup):** `JitoSOL -> USDC` | `9` | Null / Ref | `0.15` | `15n * 10n ** 7n` | `"150000000"` | `~\$10.66` (`@ 71.05`) |
| **Arm 2 (Backup):** `JitoSOL -> USDC` | `9` | Intermediate | `150` | `150n * 10n ** 9n` | `"150000000000"` | `~\$10,658` |
| **Arm 2 (Backup):** `JitoSOL -> USDC` | `9` | Large | `700` | `700n * 10n ** 9n` | `"700000000000"` | `~\$49,735` |

All Base58 mint strings satisfy `BASE58_MINT_REGEX` (`/^[1-9A-HJ-NP-Za-km-z]{32,44}$/`) in [jupiter.schema.ts](../src/schemas/jupiter.schema.ts#L6), and all base-unit strings satisfy `PositiveBaseUnitAmountSchema` (`L28–40`).

---

## 4. Existing-Code Compatibility Assessment

Audited all relevant modules offline (`src/providers/jupiter.ts`, `src/schemas/jupiter.schema.ts`, `src/schemas/spike02a.schema.ts`, `src/schemas/spike02b.schema.ts`, `src/experiments/spike02a-sensitivity.ts`, `src/experiments/spike02b-sensitivity.ts`, `src/utils/rate-limit.ts`). **Zero production files were modified.**

| Module & Lines | What Already Works & Can Be Reused | Documented Gap Required Before Spike 02D Execution |
|---|---|---|
| [jupiter.schema.ts](../src/schemas/jupiter.schema.ts#L60-L157), `L447–600` | `.strict()` request schema rejecting `taker`; response schema rejecting non-empty `transaction`; `inspectQuoteAccounting()` preserving `outAmount` neutrally; exact `BigInt` `formatBaseUnits()` & `computeImpliedRate()`. | **No breaking gaps.** Must keep `inspectQuoteAccounting()` unmodified. |
| [rate-limit.ts](../src/utils/rate-limit.ts#L9-L160) | Monotonic re-checking wait loop in `SequentialRateLimiter` enforcing `>= 2,500 ms` post-completion cooldown; bounded transient retry delay math. | **No breaking gaps.** |
| [jupiter.ts](../src/providers/jupiter.ts#L102-L178), `L393–430` | `GET` only, `redirect: "error"`, `https:` only, strict `pathname === "/swap/v2/order"` (already blocks `/execute`, `/build`, `/submit`), `1 MiB` byte cap, `10s` timeout, secret redaction. | **Gap 1 (Hostname Allowlist):** `assertReadOnlyOrderEndpoint()` does not yet enforce a hostname allowlist (e.g., `api.jup.ag` / `lite-api.jup.ag`). **Gap 2 (Atomic Retry Budget):** `getReadOnlyQuoteWithTiming()` loops `0..maxRetries` internally without a `beforeAttempt` atomic budget guard; Spike 02D must clamp `maxRetries` per call to `Math.min(maxRetries, remainingAttempts - 1)` OR add an atomic pre-fetch budget callback so retries can NEVER exceed the `100`-attempt arm ceiling. |
| [spike02a.schema.ts](../src/schemas/spike02a.schema.ts#L373-L483) | `computeQuoteMidpointEpochMs()` and `computeExactBracketSensitivity()` already accept configurable `inputDecimals` and `outputDecimals` and use exact `BigInt` half-away-from-zero rounding. | **No breaking gaps** in core math. |
| [spike02b.schema.ts](../src/schemas/spike02b.schema.ts#L291-L667) | Positive `identifyQuoteVenue()`, `12,000 ms` span gate, `25.00 bps` drift gate, diagnostic `alpha_skew_flag`, non-interpolated raw deltas. | **Gap 3 (Embedded RFQ Check):** `identifyQuoteVenue()` does not scan `route_plan` legs for `JupiterRfqV2`/RFQ labels when `swapType === "aggregator"`. **Gap 4 (6-Way 3-Leg Classifier & Hybrid-Target Quarantine):** Gate 2 only checks `(R_pre, R_post)` and lets `target_unidentifiable` / `aggregator+rfq` targets (Sweep 4 `500 JUP` leak) enter `non_rfq_metis` as `"clean"`; does not separate strict 3-leg `same_router_non_rfq` / `rfq_maker_stable` from `router_changed` / `rfq_maker_changed`. **Gap 5 (Decimals Hardcoding):** `evaluateSpike02BBracket()` hardcodes `6 -> 6` decimals rather than parameterizing per pair. |
| [spike02b-sensitivity.ts](../src/experiments/spike02b-sensitivity.ts#L44), `L98–125` | Deterministic Mulberry32 shuffling, CSV escaping, isolated output path check. | **Gap 6 (Chained Schedule):** Imports `buildChainedSweepSchedule()` instead of an independent unchained triplet builder (`buildIndependentBracketSchedule()`). **Gap 7 (Protected Files List):** `PROTECTED_PRIOR_FILES` must be expanded in a new `spike02d-sensitivity.ts` runner to also protect all `spike02b_*`, `spike02c_*`, and `exitiq_mvp_v0_1_evidence_spec.md` artifacts. |

---

## 5. Design Feasibility Assessment

1. **Timing & Span Feasibility (PASS):** In Spike 02B (`104` live quotes), request latency had median `351 ms`, p95 `1,567 ms`, max `2,982 ms`, yielding clean bracket spans of `5,457 – 7,253 ms`. An unchained 3-quote bracket (`R_pre -> T -> R_post`) has identical internal spacing (`2 × 2,500 ms` cooldown + `~1,000 ms` HTTP latency ≈ `~6,000 ms`), giving `~6,000 ms` headroom below the `12,000 ms` span gate.
2. **Runtime & Rate-Limit Feasibility (PASS):** `9` requests/sweep × `~3.0 s`/request ≈ `27 s` active sweep time; `10` sweeps with `9 × 180 s` inter-sweep pauses = `~31.5 min` per arm (`~63 min` across 2 sequential arms), well inside the `45 min`/arm cap and identical to Spike 02B's `2,500 ms` sequential cooldown (`0` HTTP `429`s in `185` historical calls).
3. **Request Budget Feasibility (PASS):** `90` planned requests/arm vs. `100`-attempt hard ceiling (`180` planned vs. `200` combined) provides a strict `10`-attempt transient-retry reserve per arm without inflating the historical `200`-attempt project ceiling.
4. **Statistical Yield Feasibility (CONDITIONAL — KEY RISK):** Retrofitting strict 3-leg 6-way classification onto historical Spike 02B (`48` `JUP -> USDC` brackets) produced only `6` `same_router_non_rfq` and `3` `rfq_maker_stable` brackets (`0` at `125k` or `250k JUP`), because large `JUP` orders switched to `jupiterz:FkaLnX`. Consequently, **Arm 1 (`JUP -> USDC`) may yield `0` strict 3-leg clean brackets at `250,000 JUP`** while yielding `5–8` diagnostic `ref_stable__target_router_changed` brackets. Adding **Arm 2 (`RAY -> USDC`)** directly tests whether pure 3-leg `same_router_non_rfq` survives on a thinner native-AMM SPL pair. This risk is expected, acceptable, and scientifically valuable — provided strict populations and diagnostic target-switched populations are never conflated.

---

## 6. Offline Validation Test Plan (§15 Specification)

Before any future live execution is requested, a dedicated offline test suite (`tests/spike02d.test.ts` — **not yet created; specification only**) MUST pass with **zero network calls** and **injected fake clocks / deterministic fixtures**, covering all `10` mandatory invariants:

1. **Request-budget arithmetic & fail-closed ceiling:** Verify atomic counter counts initial attempts + retries, blocks attempt `101` (per arm) and `201` (combined), and clamps `maxRetries` when remaining budget `< 2`.
2. **Independent bracket identity:** Verify `10` sweeps × `3` tiers × `3` quotes = `90` scheduled requests with deterministic Mulberry32 order per sweep.
3. **Zero reference reuse across brackets:** Assert `new Set(allBracketObservationIds).size === brackets.length * 3` — throwing if any `observation_id` appears in two brackets or two roles.
4. **Strict hybrid exclusion (both reference AND target):** Replay the exact Spike 02B Sweep 4 seq 3 payload (`swapType: "aggregator+rfq"`, `100% JupiterRfqV2`, `maker: null`) as both a reference and a target; assert classification is `hybrid_or_unidentifiable`, `bracketed_sensitivity_bps === null`, and exclusion from `same_router_non_rfq`. Also test `swapType: "aggregator"` containing an embedded `JupiterRfqV2` leg.
5. **Maker stability (`rfq_maker_stable` vs. `rfq_maker_changed`):** Assert 3-leg `5g1mPD/5g1mPD/5g1mPD` qualifies as `rfq_maker_stable`, while `5g1mPD/FkaLnX/5g1mPD` classifies as `rfq_maker_changed` (`ref_maker_stable__target_maker_changed` diagnostic only) and `5g1mPD/5g1mPD/FkaLnX` classifies as `rfq_maker_changed` (`ref_maker_changed`, zero interpolation).
6. **Router stability (`same_router_non_rfq` vs. `router_changed`):** Assert `metis/metis/metis` (all `aggregator`, non-empty `routePlan`, no RFQ legs) qualifies as `same_router_non_rfq`; `metis/jupiterz/metis` classifies as `router_changed` (`ref_stable__target_router_changed` diagnostic only); `metis/metis/okx` classifies as `router_changed` (`ref_router_changed`, zero interpolation).
7. **Incomplete & gate-failed brackets (`unknown_or_incomplete`):** Test HTTP `500`, timeout, non-monotonic midpoint timestamps, `span = 12,001 ms`, and `|ref_drift| = 25.01 bps` — asserting `bracketed_sensitivity_bps === null` and preservation of raw quotes.
8. **Exact `BigInt` amount conversion & sensitivity math:** Verify `6 -> 6` (`JUP`, `RAY`) and `9 -> 6` (`JitoSOL`) base-unit conversions, sign convention, half-away-from-zero rounding (`.xx5` tie cases), and exact agreement with Spike 02B's `30` clean brackets.
9. **Fake-clock cooldown & abort triggers:** Verify `>= 2,500 ms` monotonic cooldown across retries and immediate abort on HTTP `401`, `3` consecutive `429`s, non-empty `transaction`, mint mismatch, or `45 min` timeout.
10. **Zero live-execution path invoked:** Assert `fetchImpl` spy receives zero calls unless explicitly injected in offline mock tests, hostname allowlist rejects non-Jupiter hosts, `/execute`/`/build`/`/submit` and `taker` throw `SecurityGuardrailError`, and protected historical files cannot be overwritten.

---

## 7. Security & Safety Review

| Guardrail | Design Spec Status | Existing Code Status | Preflight Verdict |
|---|---|---|---|
| `GET`-only `/swap/v2/order` | Required | Enforced (`jupiter.ts:123,414`) | PASS |
| Destination hostname allowlist | Required | **Missing** (Gap 1) | **FIX BEFORE LIVE** |
| Reject `taker`, wallet, unknown params | Required | Enforced (`jupiter.ts:147–175`) | PASS |
| Reject `/execute`, `/build`, `/submit` | Required | Enforced by strict `=== "/swap/v2/order"` | PASS |
| No API keys / auth headers | Required | Enforced when `apiKey` omitted | PASS |
| Reject non-empty `transaction` | Required | Enforced (`jupiter.schema.ts:150`) | PASS |
| No RPC / Pyth / fallback providers | Required | None in Spike 02B runner | PASS |
| Atomic retry-inclusive HTTP budget | Required | **Needs intra-retry clamping/hook** (Gap 2) | **FIX BEFORE LIVE** |
| `>= 2,500 ms` monotonic cooldown | Required | Enforced (`rate-limit.ts:9,156`) | PASS |
| Protect all prior Spike 01–02C files | Required | **Must expand protected set** (Gap 7) | **FIX BEFORE LIVE** |

---

## 8. Known Blockers Before Live Execution

1. **No Live Authorization Yet:** Explicit project-lead authorization is required first for implementation + offline testing, and separately before any live HTTP execution.
2. **Implementation Gaps 1–7:** Spike 02D schema, unchained schedule builder, 6-way 3-leg classifier, hostname allowlist, atomic retry budget guard, expanded file-protection list, and `tests/spike02d.test.ts` do not exist yet.
3. **Asset Pair Sign-Off:** Project lead must confirm `RAY -> USDC` as Arm 2 (or elect backup `JitoSOL -> USDC`) and approve the `50,000 RAY` vs. `45,000 RAY` large-tier choice.
4. **Unauthenticated Endpoint Sustainability:** Live unauthenticated availability of `https://api.jup.ag/swap/v2/order` cannot be checked during offline preflight; if Jupiter begins returning `HTTP 401`, Arm 1 will abort immediately on request 1.

---

## 9. Explicit Go / No-Go Recommendation

- **Live Execution Today:** **NO-GO** (prohibited by authorization boundary and blocked by Implementation Gaps 1–7).
- **Proceeding to Spike 02D Implementation & Offline Validation Suite:** **CONDITIONAL GO** — contingent on project-lead sign-off on:
  1. [TECHNICAL_SPIKE_02D_DESIGN.md](./TECHNICAL_SPIKE_02D_DESIGN.md) (independent brackets, 6-way 3-leg classification, `180` planned / `200` hard attempt ceiling),
  2. Arm 2 pair selection (`RAY -> USDC` preferred), and
  3. Neutral accounting policy from [JUPITER_FEE_ACCOUNTING_DOCUMENTATION_REVIEW.md](./JUPITER_FEE_ACCOUNTING_DOCUMENTATION_REVIEW.md).
- **Separate Live Execution Gate:** Even after Spike 02D code and all offline deterministic tests pass `100%`, **STOP** and obtain a **separate explicit live-execution authorization** from the project lead before sending a single live HTTP request.
