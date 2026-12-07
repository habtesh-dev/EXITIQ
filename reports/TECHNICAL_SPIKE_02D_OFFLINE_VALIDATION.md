# EXITIQ — Technical Spike 02D: Offline Validation Report

**Project:** EXITIQ  
**Phase:** Technical Spike 02D (Offline Validation Results Only — ZERO Live HTTP Requests)  
**Date:** 2026-12-05  
**Validation Suite:** [tests/spike02d.test.ts](../tests/spike02d.test.ts) + full repository regression suite  
**Companion Documents:**
- [TECHNICAL_SPIKE_02D_IMPLEMENTATION.md](./TECHNICAL_SPIKE_02D_IMPLEMENTATION.md)
- [TECHNICAL_SPIKE_02D_DECISION_RECORD.md](./TECHNICAL_SPIKE_02D_DECISION_RECORD.md)

---

## 1. Execution Summary

| Verification Gate | Command | Result | Details |
|---|---|---|---|
| TypeScript Strict Typecheck | `npm run typecheck` (`tsc --noEmit`) | **PASS** | `0` compiler errors across all source and test files. |
| Full Automated Offline Test Suite | `npm test` (`vitest run`) | **PASS** | **6 / 6 test files passed; 78 / 78 tests passed** (`5.47 s`, zero live network calls). |
| Historical Regression Protection | `tests/security.test.ts` (8), `tests/jupiter.test.ts` (29), `tests/rate-limit.test.ts` (8), `tests/spike02a.test.ts` (15), `tests/spike02b.test.ts` (8) | **PASS** | `68 / 68` prior tests pass unchanged after `src/providers/jupiter.ts` hardening. |
| Spike 02D 10-Vector Offline Suite | `tests/spike02d.test.ts` | **PASS** | **`10 / 10` mandatory offline vectors passed** (`979 ms`). |

---

## 2. Detailed 10-Vector Offline Validation Matrix

Every vector ran strictly offline with deterministic fixtures and fake monotonic clocks (`makeFakeClock()`):

| Vector | Validated Invariant | Key Offline Test Scenarios & Assertions | Outcome |
|---|---|---|---|
| **Vector 1** | Request-budget arithmetic & atomic fail-closed ceiling (incl. retries) | Verified parent/child `AtomicHttpAttemptBudget` fails closed without mutating parent on overflow; ran arm with `hardMaxHttpAttempts: 5` + transient `503` retries confirming exact `5` fetches (`abort_reason: "hard_attempt_ceiling_reached"`); ran combined 2-arm (`jup_usdc` + `ray_usdc`) simulation confirming exact `180` fetches (`90 + 90`), `30 + 30` brackets, and `200`-attempt combined cap. | **PASS** |
| **Vector 2** | Independent bracket identity & deterministic Mulberry32 schedule | Verified `buildIndependentBracketSchedule()` produces identical `10`-sweep × `3`-tier × `3`-quote (`90`-step) schedules for identical seed, exact `[ref_pre, target, ref_post]` triplets, and all 3 tiers represented once per sweep. | **PASS** |
| **Vector 3** | Zero reference reuse across brackets | Verified `assertZeroReferenceReuse()` passes on independent brackets and throws `/reuse violation/i` when any `observation_id` is reused as `ref_pre` of a subsequent bracket (chained style). | **PASS** |
| **Vector 4** | Strict hybrid exclusion (target + ref + embedded RFQ leg + Spike 02B replay) | Replayed exact historical Spike 02B Sweep 4 seq 3 payload from `data/spike02b_quotes.json` (`swapType: "aggregator+rfq"`, `100% JupiterRfqV2`, `maker: null`) as target → classified `hybrid_or_unidentifiable` (`hybrid_in_target`), `bracketed_sensitivity_bps === null`; verified `swapType: "aggregator"` with embedded `JupiterRfqV2` `ammKey` is caught; retrofitted all `48` Spike 02B brackets verifying exact distribution: `same_router_non_rfq: 6`, `rfq_maker_stable: 3`, `rfq_maker_changed: 2`, `router_changed: 28`, `hybrid_or_unidentifiable: 9`. | **PASS** |
| **Vector 5** | Maker stability & strict per-maker stratification | Verified `5g1mPD/5g1mPD/5g1mPD` → `rfq_maker_stable` (`-10.00 bps`), `5g1mPD/FkaLnX/5g1mPD` → `rfq_maker_changed` (separate diagnostic bucket, `bracketed_sensitivity_bps === null`), `5g1mPD/5g1mPD/FkaLnX` → `rfq_maker_changed` (zero interpolation); verified 2-sweep run with `MAKER_A` (sweep 0) and `MAKER_B` (sweep 1) produces strictly separate maker entries in `summary_maker_stable_rfq_by_maker` (never pooled). | **PASS** |
| **Vector 6** | Router stability (`same_router_non_rfq` vs. `router_changed`) | Verified pure `metis/metis/metis` → `same_router_non_rfq` (`-30.00 bps`); `metis/jupiterz/metis` → `router_changed` (`ref_stable_target_switched_diagnostic`, `bracketed_sensitivity_bps === null`); `metis/metis/okx` → `router_changed` (`ref_router_changed`, zero interpolation). | **PASS** |
| **Vector 7** | Incomplete, non-monotonic, `degraded_span`, and `high_drift` gates | Verified HTTP `500` target (`incomplete_quote`), `12,001 ms` span (`degraded_span`), and `+25.01 bps` drift (`high_drift`) all classify `unknown_or_incomplete` with `bracketed_sensitivity_bps === null` and zero interpolation. | **PASS** |
| **Vector 8** | Exact `BigInt` base-unit math (`6->6` & `9->6`), MAD, LOSO & neutral accounting | Verified exact `BigInt` base-unit formatting for `JUP`, `RAY`, and 9-decimal `JitoSOL` (`71.050000 USDC/JitoSOL`, `-10.00 bps`); verified exact `BigInt` R-7 median (`-1.54 bps` half-away-from-zero of `-1.535`), IQR (`2.35`), MAD (`0.95`), and LOSO (`[-2.48, -0.59]`) on Spike 02B `50 JUP` values; verified `metis` `10 bps` mismatch is logged neutrally without mutating `outAmount` and verbatim neutral accounting statement appears on raw and bracket artifacts. | **PASS** |
| **Vector 9** | Fake-clock `>= 2,500 ms` cooldown & abort triggers | Verified every inter-request cooldown `>= 2,500 ms` across 2-sweep fake-clock run; verified immediate abort on HTTP `401` (`auth_error_401_or_403`, 1 call), unexpected non-empty `transaction` (`schema_or_security_anomaly`, 1 call), and 5-sweep `> 80%` hybrid early-stop (`early_stop_unusable_quality`, exact `45` attempts / `5` sweeps). | **PASS** |
| **Vector 10** | Zero live-execution path & fail-closed security guardrails | Verified `runSpike02DArm({ pairId: "jup_usdc" })` without `fetchImpl` throws `SecurityGuardrailError`; verified hostname allowlist blocks `evil.example.com`, blocks `/execute`/`/build`/`/submit` and `taker`; verified `orca_usdc` rejected; verified `assertIsolatedSpike02DOutputPath()` blocks all historical Spike 01–02C files and non-`spike02d_` names; static source scan confirmed zero API keys, Pyth, signing, or routing-override primitives in Spike 02D modules; direct `JupiterQuoteClient` budget test confirmed retries stop at budget `1`. | **PASS** |

---

## 3. Safety & Repository Integrity Verification

- **Zero Live Requests:** All `78` tests ran entirely inside the offline sandbox using deterministic mock `fetchImpl` spies and fake clocks. No external HTTP/API or RPC calls occurred.
- **Historical Data & Reports Preserved:** All files in `data/` (`quotes.*`, `spike02a_*`, `spike02b_*`) and all prior reports (`TECHNICAL_SPIKE_01*`, `TECHNICAL_SPIKE_02_*`, `TECHNICAL_SPIKE_02A_*`, `TECHNICAL_SPIKE_02B_*`, `TECHNICAL_SPIKE_02C_*`, `EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md`, `JUPITER_FEE_ACCOUNTING_DOCUMENTATION_REVIEW.md`) remain completely unmodified.
- **No Unapproved Scope:** Zero live experiment executed, zero Spike 03 started, zero MVP code implemented.

---

## 4. Offline Validation Verdict

**OFFLINE VALIDATION: PASS (78/78 tests, 0 typecheck errors, all 7 preflight gaps closed).**  
**LIVE EXECUTION STATUS: LOCKED & STOPPED — awaiting separate explicit project-lead authorization.**
