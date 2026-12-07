# EXITIQ — Technical Spike 02C: Decision Record

**Project:** EXITIQ  
**Phase:** Technical Spike 02C (Offline Evidence & Product Feasibility Investigation)  
**Date:** 2026-12-05  
**Status:** Proposed for Project-Lead Decision  
**Companion Documents:**
- [TECHNICAL_SPIKE_02C_INVESTIGATION.md](./TECHNICAL_SPIKE_02C_INVESTIGATION.md)
- [EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md](./EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md)

---

## 1. What the Research Established (Verified Evidence)

1. **Deterministic Read-Only Measurement Pipeline Works [Direct Observation / Recalculated Result]:**
   - `185 / 185` live unauthenticated Jupiter Swap V2 quotes (`3` in 01, `78` in 02A, `104` in 02B) completed with `100%` HTTP `200`, zero retries, zero wallet connections, and zero execution payloads.
   - All `30 / 30` clean Spike 02B bracket sensitivities independently reproduce to `0.00 bps` under exact `BigInt` half-away-from-zero arithmetic (`recomputeMismatches = 0`).
2. **Large-Position Quote Sensitivity Is Observable on `JUP -> USDC` Beyond Null Noise [Recalculated Result / Interpretation]:**
   - In Spike 02B Population B, `125,000 JUP` (`n = 6`, median `-13.20 bps`, range `[-17.16, -3.43]`, LOSO `[-15.62, -10.78]`) and `250,000 JUP` (`n = 5`, median `-24.42 bps`, range `[-27.21, -17.84]`, LOSO `[-25.40, -24.26]`) sit cleanly below the `50 JUP` null-control baseline (`n = 4`, median `-1.54 bps`, range `[-2.49, +1.27]`).
   - Selection-bias diagnostics confirm excluded `250,000 JUP` brackets (`n = 2`, uninterpolated approx `-26.74` and `-29.76 bps`) were *more* negative than clean ones — exclusions did not fabricate the effect.
3. **Provider `priceImpact` Is NOT Pure Position-Size Slippage [Direct Observation / Recalculated Result]:**
   - Across all `48` Spike 02B brackets, `|provider_price_impact * 100 - usd_ref_deviation_bps| <= 0.0048 bps`. On a `50 JUP` (`~\$9.28`) null control with `0.00 bps` bracketed sensitivity (Sweep 3), Jupiter reported `priceImpact = -31.07 bps`.
4. **Exact `metis` Route-Plan vs. `outAmount` Arithmetic Identity [Direct Observation / Recalculated Result]:**
   - Across `80 / 80` `metis` quotes (`1/1` Spike 01, `24/24` Spike 02A, `55/55` Spike 02B), `sum(terminal_routePlan_outAmount) - top_level_outAmount === floor(sum * feeBps / 10000)` with **zero** 1-unit exceptions, vs. `0 / 104` `jupiterz` and `0 / 1` `okx` quotes.
5. **Two Concrete Methodology Defects Discovered Offline [Direct Observation]:**
   - **Hybrid target leak:** Spike 02B Sweep 4 seq 3 (`500 JUP` target, `router: "metis"`, `swapType: "aggregator+rfq"`, `100% JupiterRfqV2`, `maker: null`, `+10.16 bps`) entered Population B as `"clean"` (`target_unidentifiable`), causing the apparent `500 JUP` non-monotonicity (`-0.49 bps` vs. `-2.37 bps` without it).
   - **Target-venue confounder:** `18 / 25` (`72%`) of Population B brackets — including `100%` of `125k` (`6/6`) and `250k` (`5/5`) — had `target_router_switched` to `jupiterz` RFQ maker `FkaLnX`, meaning Population B measured cross-venue meta-routed exit sensitivity rather than pure on-chain Metis AMM depth.

---

## 2. What Remains Unproven

1. **Generalizability beyond one 26-minute calm `JUP -> USDC` session:** Zero maker-stable evidence exists for `SOL -> USDC` (02A had `10/22` hidden maker switches), thinner SPL tokens, or stressed/volatile market regimes.
2. **Pure on-chain AMM sensitivity at large size:** Zero clean `matched_non_rfq_metis` brackets occurred at `125k` or `250k JUP` (`0/11`), and only `1` occurred at `50k JUP`.
3. **Repeatability of higher sample sufficiency (`Limited evidence`, `n >= 8` independent brackets):** Chained sweeps in 02B produced only `n = 2–6` clean brackets per size and `18` dependent adjacent pairs.
4. **Actual on-chain settlement mechanics of the `metis` `10 bps` discrepancy:** Quote payloads cannot prove whether `feeBps` is deducted as a user fee on-chain or reflects a gross/net display convention across routers.
5. **Real-world execution outcomes:** Zero transactions have been simulated or executed; fillability, RFQ expiry/last-look rejection, MEV, and realized slippage are completely unverified.
6. **Commercial demand and product-market fit:** Zero evidence exists for user willingness to pay, market uniqueness, or premium feature conversion.

---

## 3. Assumptions Explicitly Rejected

| Prior Assumption | Why Rejected by Evidence |
|---|---|
| *"Population B (`same_router_non_rfq`) measures pure on-chain Metis AMM depth."* | **Rejected.** `72%` (`18/25`) of Pop B targets — and `100%` (`11/11`) at `125k–250k JUP` — switched to `jupiterz` RFQ maker `FkaLnX`. |
| *"Stable top-level `router: 'metis'` means pure non-RFQ aggregator routing."* | **Rejected.** `7` `metis` quotes in Spike 02B had `swapType: "aggregator+rfq"` with `47.21%–100.00%` routed via `JupiterRfqV2` and `maker: null`. |
| *"Gating references (`R_pre`, `R_post`) alone is sufficient to keep hybrid quotes out of clean summaries."* | **Rejected.** Sweep 4 seq 3 (`100% JupiterRfqV2` target) leaked between two pure `metis` references into Pop B `500 JUP` (`+10.16 bps`). |
| *"A single RFQ maker provides consistent pricing across reference and large position sizes."* | **Rejected.** `5g1mPD` quoted `100%` (`12/12`) of `50 JUP` RFQ references and `0` large orders; `FkaLnX` quoted `0` references and `91.7%` (`22/24`) of `50k–250k JUP` targets. |
| *"Spike 02A and Spike 02B can be compared directly as controlled experiments."* | **Rejected.** Asset, fee tier (`2` vs. `10 bps`), window, cadence, span gate (`20s` vs. `12s`), and maker-stability gating all changed simultaneously (`10/22` 02A clean brackets had hidden maker switches). |
| *"Jupiter's `priceImpact` approximates position-size slippage."* | **Rejected.** Tracks USD-reference valuation delta within `0.0048 bps` and reports `-31.07 bps` on a `\$9.28` trade with `0.00 bps` sensitivity. |
| *"A `0–100` exit-risk score is appropriate for MVP v0.1."* | **Rejected.** Collapsing sample size, routing switches, RFQ concentration, staleness, and unverified execution into one number misleads users. |

---

## 4. Recommended Decisions for Project Lead

1. **Approve the EXITIQ MVP v0.1 Evidence Specification ([EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md](./EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md)) as the binding epistemic contract** for any future product code:
   - 8 independent evidence dimensions + 5 deterministic evidence-level labels (`Execution-verified evidence` hard-blocked in MVP v0.1).
   - Zero `0–100` risk scores.
   - Neutral accounting wording (`outAmount` preserved verbatim).
   - Mandatory separation of pure venue-matched sensitivity vs. cross-venue meta-routed sensitivity.
2. **Adopt the 6-way routing & stability classifier** (explicit `hybrid_aggregator_rfq` class, excluding hybrid/unidentifiable quotes on **both** references and targets from clean sensitivity summaries).
3. **Switch from chained alternating sweeps to unchained independent brackets** (`R_pre -> T -> R_post` with dedicated references per bracket) in future experiments and MVP v0.1 to eliminate adjacent-bracket covariance.
4. **Scope MVP v0.1 narrowly** as an open-spec, read-only single-pair position exit-sensitivity inspector (no wallet, no signing, no multi-division buildout, no premature monetization claims).

---

## 5. Is Technical Spike 02D Justified?

**Decision Recommendation: YES — Narrowly Scoped Technical Spike 02D Is Justified (Do Not Skip Straight to MVP Implementation or Spike 03).**

- **Why:** Implementing MVP v0.1 now would ship untested 6-way hybrid-target exclusion logic, unvalidated unchained sampling, single-asset (`JUP -> USDC`) evidence dominated `100%` by one RFQ maker (`FkaLnX`) at large sizes, and an unverified `metis` `10 bps` accounting convention.
- **Proposed Scope (see [TECHNICAL_SPIKE_02C_INVESTIGATION.md §15](./TECHNICAL_SPIKE_02C_INVESTIGATION.md#15-investigation-i--technical-spike-02d-decision--design)):**
  - Two unchained read-only Jupiter V2 arms (`JUP -> USDC` replication + one thinner verified SPL `-> USDC` pair selected by project lead), `3` sizes (`Null`, `Mid`, `Large`) × `3` dedicated quotes × `10` sweeps = `90` planned requests per arm (`180` total; hard ceiling `<= 120` per single-pair session / `220` combined).
  - Optional separately authorized offline/read-only check of `5–10` historical public confirmed Jupiter V2 mainnet transactions (or official Jupiter settlement spec) to resolve the `metis` `feeBps` convention without wallet signing.

---

## 6. Mandatory Prerequisites Before MVP v0.1 Implementation Begins

Implementation of EXITIQ MVP v0.1 MUST NOT begin until all five gates below are completed:

1. **Project-lead sign-off** on [EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md](./EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md) (including 6-way classifier, 8-dimension quality model, no 0–100 score, and mandatory disclaimers).
2. **Project-lead selection of the thinner SPL pair** (and verified on-chain mint + decimals) for Technical Spike 02D.
3. **Completion & review of Technical Spike 02D**, confirming zero hybrid-target leaks, testing whether unchained sweeps reach `Limited evidence` (`n >= 8`), and determining whether pure non-RFQ AMM sensitivity or effective cross-venue meta-routed sensitivity is the primary viable signal on thinner tokens.
4. **Resolution (or permanent neutral lock-in) of the `metis` `feeBps` settlement convention** via official Jupiter documentation or read-only public transaction inspection.
5. **Explicit API dependency risk decision** regarding unauthenticated Jupiter public endpoint sustainability vs. an authorized authenticated tier / secondary independent data source (e.g., Solana RPC pool state or authenticated oracle).
