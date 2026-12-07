# EXITIQ — Technical Spike 02D: Offline Implementation Report

**Project:** EXITIQ  
**Phase:** Technical Spike 02D (Offline Implementation & Validation Only — NO Live Execution)  
**Date:** 2026-12-05  
**Authorization Basis:** Project-lead conditional approval for offline implementation and validation of Arm 1 (`JUP -> USDC`), Arm 2 (`RAY -> USDC`), and Backup (`JitoSOL -> USDC`), with `ORCA` remaining rejected.  
**Companion Documents:**
- [TECHNICAL_SPIKE_02D_DESIGN.md](./TECHNICAL_SPIKE_02D_DESIGN.md)
- [TECHNICAL_SPIKE_02D_PREFLIGHT.md](./TECHNICAL_SPIKE_02D_PREFLIGHT.md)
- [TECHNICAL_SPIKE_02D_OFFLINE_VALIDATION.md](./TECHNICAL_SPIKE_02D_OFFLINE_VALIDATION.md)
- [TECHNICAL_SPIKE_02D_DECISION_RECORD.md](./TECHNICAL_SPIKE_02D_DECISION_RECORD.md)

---

## 1. Summary of Created & Modified Files

| Action | Path | Purpose |
|---|---|---|
| **Modified** | [src/providers/jupiter.ts](../src/providers/jupiter.ts) | Hardened read-only endpoint validator with Jupiter hostname allowlist & `/build`/`/submit` rejection (**Gap 1**); added `AtomicHttpAttemptBudget` (parent/child atomic counter), `BudgetExceededError`, intra-retry budget checks, and fail-closed rethrow of `SecurityGuardrailError`/`BudgetExceededError` (**Gap 2**). 100% backward compatible with Spikes 01, 02A, and 02B. |
| **Created** | [src/schemas/spike02d.schema.ts](../src/schemas/spike02d.schema.ts) | Approved pair registry (`jup_usdc`, `ray_usdc`, backup `jitosol_usdc`; `ORCA` excluded), parameterized pair decimals (**Gap 5**), embedded-RFQ `routePlan` scanner (**Gap 3**), strict 3-leg 6-way classifier with hybrid-target quarantine (**Gap 4**), `assertZeroReferenceReuse()`, exact `BigInt` MAD & LOSO summary statistics, and verbatim neutral accounting note. |
| **Created** | [src/experiments/spike02d-sensitivity.ts](../src/experiments/spike02d-sensitivity.ts) | Independent unchained bracket schedule builder (`buildIndependentBracketSchedule()`, **Gap 6**), expanded historical file protection + `spike02d_` prefix isolation (**Gap 7**), fail-closed live-execution lock (`allowLiveExecution` required when `fetchImpl` omitted), single-arm & combined-arm atomic budget runner (`100`/arm, `200` combined), circuit breakers, early-stop gate, and JSON/CSV serializers. |
| **Created** | [tests/spike02d.test.ts](../tests/spike02d.test.ts) | 10-vector deterministic offline validation test suite (fake clocks, zero network calls, including real Spike 02B Sweep 4 seq 3 hybrid-target replay & 48-bracket historical 6-way retrofit). |
| **Untouched** | `src/schemas/jupiter.schema.ts`, `src/schemas/spike02a.schema.ts`, `src/schemas/spike02b.schema.ts`, `src/experiments/spike02a-sensitivity.ts`, `src/experiments/spike02b-sensitivity.ts`, `src/utils/rate-limit.ts`, `package.json`, `data/*`, all prior `reports/*` | Preserved intact; `inspectQuoteAccounting()` was **not** modified and zero npm scripts were wired to execute Spike 02D live. |

---

## 2. Resolution of All Seven Preflight Implementation Gaps

| Gap ID | Preflight Finding | Implemented Resolution & Source Reference |
|---|---|---|
| **Gap 1** | Missing destination hostname allowlist in `assertReadOnlyOrderEndpoint()`. | Added `ALLOWED_JUPITER_HOSTNAMES = Set(["api.jup.ag", "lite-api.jup.ag"])` plus explicit rejection of `/execute`, `/build`, `/submit` in [jupiter.ts](../src/providers/jupiter.ts#L29-L32) & [L138-L165](../src/providers/jupiter.ts#L138-L165). |
| **Gap 2** | No intra-retry atomic HTTP attempt budget guard inside `JupiterQuoteClient`. | Added `AtomicHttpAttemptBudget` (supporting optional parent combined budget) and `BudgetExceededError` in [jupiter.ts](../src/providers/jupiter.ts#L45-L94), checked atomically before every initial and retry attempt in `getReadOnlyQuoteWithTiming()` ([L460-L470](../src/providers/jupiter.ts#L460-L470)) with fail-closed rethrow ([L517-L523](../src/providers/jupiter.ts#L517-L523)). |
| **Gap 3** | `identifyQuoteVenue()` did not scan `routePlan` legs for embedded `JupiterRfqV2`/RFQ venues when `swapType === "aggregator"`. | Implemented `hasEmbeddedRfqRouteLeg()` scanning every leg's `label` (`/rfq/i`) and `ammKey === JUPITER_RFQ_V2_AMM_KEY` inside `identifySpike02DQuoteVenue()` ([spike02d.schema.ts](../src/schemas/spike02d.schema.ts#L492-L579)). |
| **Gap 4** | 5-way reference-only classifier allowed hybrid targets (Sweep 4 `500 JUP` leak) into clean summaries and grouped RFQ-switched targets under `non_rfq_metis`. | Implemented strict 3-leg 6-way `evaluateSpike02DBracket()` ([spike02d.schema.ts](../src/schemas/spike02d.schema.ts#L604-L905)) with explicit `hybrid_or_unidentifiable` quarantine on **all three legs**, strict `same_router_non_rfq` & per-maker `rfq_maker_stable` populations, and a separate diagnostic-only bucket for reference-stable target venue switches. |
| **Gap 5** | Spike 02B hardcoded `6 -> 6` decimals. | Parameterized `Spike02DPairConfig` (`inputDecimals`, `outputDecimals`) across `computeImpliedRate()`, `formatBaseUnits()`, and `computeExactBracketSensitivity()`, verified for `6 -> 6` (`JUP`, `RAY`) and `9 -> 6` (`JitoSOL`) ([spike02d.schema.ts](../src/schemas/spike02d.schema.ts#L102-L189)). |
| **Gap 6** | Spike 02A/02B used chained alternating reference schedules. | Implemented `buildIndependentBracketSchedule()` emitting 3 dedicated `[ref_pre, target, ref_post]` quotes per tier per sweep (`9` reqs/sweep, `90`/arm) plus post-run `assertZeroReferenceReuse()` ([spike02d-sensitivity.ts](../src/experiments/spike02d-sensitivity.ts#L172-L240)). |
| **Gap 7** | `PROTECTED_PRIOR_FILES` did not cover Spike 02B or 02C artifacts. | Implemented `assertIsolatedSpike02DOutputPath()` blocking all `24` Spike 01–02C historical files AND enforcing a mandatory `spike02d_` filename prefix ([spike02d-sensitivity.ts](../src/experiments/spike02d-sensitivity.ts#L121-L162)). |

---

## 3. Approved Pair Configuration Implemented

| Pair ID | Arm | Input Mint | Decimals | Tier 0 (Null/Ref) | Tier 1 (Intermediate) | Tier 2 (Large) | Base PRNG Seed |
|---|---|---|---|---:|---:|---:|---:|
| `jup_usdc` | `ARM_1_JUP_USDC` | `JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN` | `6 -> 6` | `"50000000"` (`50`) | `"50000000000"` (`50,000`) | `"250000000000"` (`250,000`) | `20260204` |
| `ray_usdc` | `ARM_2_RAY_USDC` | `4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R` | `6 -> 6` | `"10000000"` (`10`) | `"10000000000"` (`10,000`) | `"50000000000"` (`50,000`) | `20260205` |
| `jitosol_usdc` | `BACKUP_JITOSOL_USDC` | `J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn` | `9 -> 6` | `"150000000"` (`0.15`) | `"150000000000"` (`150`) | `"700000000000"` (`700`) | `20260206` |

- `ORCA` (`orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE`) is excluded from `Spike02DPairIdSchema` and rejected at validation time.

---

## 4. Neutral Accounting & Live-Execution Safety Locks

- **Accounting Integrity:** `inspectQuoteAccounting()` in [jupiter.schema.ts](../src/schemas/jupiter.schema.ts#L447-L543) is **completely unmodified**. Every Spike 02D raw and bracket JSON artifact embeds the exact schema-enforced literal:
  > `"Observed quote accounting difference. Settlement interpretation not independently verified."`
- **Fail-Closed Live Lock:** `runSpike02DArm()` throws `SecurityGuardrailError` immediately if invoked without an injected offline `fetchImpl` unless `allowLiveExecution: true` is explicitly passed. No CLI entry point or `package.json` live script was added for Spike 02D during this offline-only phase.
- **No MVP Code:** Zero MVP v0.1 application code, wallet SDKs, signing code, RPC clients, or Pyth clients were added.

---

## 5. Remaining Gaps Before Any Future Live Run

1. **No Live-Execution CLI Entrypoint Yet (Intentional):** A thin CLI entry script (`package.json` `experiment:spike02d`) is intentionally withheld until the project lead grants separate explicit live-execution authorization.
2. **Live Endpoint Unauthenticated Status Unknown:** Offline validation cannot verify whether `https://api.jup.ag/swap/v2/order` remains unauthenticated at the future moment of live execution; `HTTP 401/403` triggers immediate safe abort on attempt 1.
3. **RAY Live Quote Verification:** `RAY -> USDC` mint/decimals are verified via `docs.raydium.io` and `21` Spike 02B `routePlan` hops, but a direct `GET /swap/v2/order` `RAY -> USDC` call has not yet been executed live (prohibited in this phase).
