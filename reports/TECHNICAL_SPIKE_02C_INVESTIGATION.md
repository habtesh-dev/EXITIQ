# EXITIQ — Technical Spike 02C: Offline Evidence & Product Feasibility Investigation

**Project:** EXITIQ  
**Phase:** Technical Spike 02C (Offline Evidence & Product Feasibility Investigation)  
**Date:** 2026-12-05  
**Mode:** Strictly offline investigation and documentation (zero live HTTP/API calls, zero wallet connections, zero signing or execution, zero modifications to existing code, tests, datasets, or prior reports)  
**Companion Deliverables:**
- [EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md](./EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md)
- [TECHNICAL_SPIKE_02C_DECISION_RECORD.md](./TECHNICAL_SPIKE_02C_DECISION_RECORD.md)

---

## Epistemic Labeling Convention

Every substantive claim in this report carries an explicit provenance tag so verified evidence is never conflated with inference or product speculation:

- **[Direct Observation]** — Directly recorded in raw JSON/CSV datasets (`data/*`), verified source code (`src/*`), automated tests (`tests/*`), or prior run logs.
- **[Recalculated Result]** — Independently recomputed offline from raw base-unit JSON payloads during Spike 02C using exact `BigInt` arithmetic and deterministic statistical scripts.
- **[Interpretation]** — Analytical conclusion logically bounded by direct observations and recalculated results, explicitly noting confounders and scope limits.
- **[Hypothesis]** — Plausible mechanism consistent with observations that cannot be proven from existing read-only quote data.
- **[Recommendation]** — Actionable engineering, methodology, or product decision proposed for project-lead review.

---

## 1. Executive Summary

**[Interpretation]** Answering the central research question directly and critically: **existing evidence supports a narrow, honest, quote-observational product — NOT a validated exit-execution oracle, NOT an AMM-depth risk score, and NOT a claim of guaranteed fillability.**

Specifically:

1. **What is robustly established [Direct Observation / Recalculated Result]:**
   - Across `185` total live read-only Jupiter Swap API V2 quotes (`3` in Spike 01, `78` in Spike 02A, `104` in Spike 02B; `100%` HTTP `200`, `0` retries), exact `BigInt` bracketed sensitivity calculations reproduce `30 / 30` clean Spike 02B brackets with `0.00 bps` error (`recomputeMismatches = 0`).
   - In Spike 02B (`JUP -> USDC`, `n = 25` clean Population B brackets), large position sizes (`125,000 JUP` ≈ `\$23.2k`, `n = 6`, median `-13.20 bps`, range `[-17.16, -3.43]`; `250,000 JUP` ≈ `\$46.4k`, `n = 5`, median `-24.42 bps`, range `[-27.21, -17.84]`) sit entirely below the Population B null-control range (`50 JUP`, `n = 4`, median `-1.54 bps`, range `[-2.49, +1.27]`) and remain stable under leave-one-sweep-out checks (`250k` LOSO median range `[-25.40, -24.26]`). Excluded `250,000 JUP` brackets (`n = 2`, uninterpolated midpoint approx `-26.74` and `-29.76 bps`) are *more* negative than clean ones, showing exclusions did not manufacture the large-size effect.
   - Across all `80 / 80` `metis` quotes across Spikes 01, 02A, and 02B (`1/1` + `24/24` + `55/55`), `sum(terminal_routePlan_outAmount) - outAmount === floor(sum * feeBps / 10000)` with **zero 1-base-unit exceptions**, while `0 / 48` `jupiterz` and `0 / 1` `okx` quotes in Spike 02B exhibit that mismatch.
   - Jupiter's `priceImpact` tracks `(outUsdValue - inUsdValue) / inUsdValue` within `<= 0.0048 bps` across all `48` Spike 02B brackets and reports `-31.07 bps` on a `50 JUP` (`\$9.28`) null control with `0.00 bps` bracketed sensitivity — confirming it is a provider USD-reference deviation metric rather than pure position-size slippage.

2. **Three critical methodological vulnerabilities discovered in Spike 02C [Direct Observation / Recalculated Result]:**
   - **Population B target-venue confounder:** Population B (`same_router_non_rfq`, `n = 25`) guarantees that *reference* quotes (`R_pre`, `R_post`) are confirmed non-RFQ `metis`, **not** that the *target* quote is `metis`. In fact, **`18 / 25` (`72.0%`)** of Population B brackets had `target_router_switched` to `jupiterz` RFQ — including **`6 / 6` (`100%`)** at `125,000 JUP` and **`5 / 5` (`100%`)** at `250,000 JUP` (all served by maker `FkaLnX`). Only `6 / 25` (`24.0%`) had a confirmed non-RFQ `metis` target (`0` at `125k` or `250k JUP`). Therefore, Spike 02B Population B measured **effective Jupiter V2 meta-routed exit sensitivity (specifically `jupiterz:FkaLnX` targets relative to `metis` 50 JUP references)** — NOT pure on-chain AMM depth.
   - **Hybrid target leak at `500 JUP`:** Spike 02B excluded `5` brackets when `swapType: "aggregator+rfq"` appeared in `R_pre` or `R_post`, but allowed **Sweep 4 seq 3** (`500 JUP` **target**, `router: "metis"`, `swapType: "aggregator+rfq"`, `100% JupiterRfqV2`, `maker: null`, `target_venue_class: "target_unidentifiable"`, `+10.16 bps`) into Population B as `"clean"`. Removing that single hybrid target shifts `500 JUP` from `-0.49 bps` (`n = 3`) to `-2.37 bps` (`n = 2`), directly explaining the previously observed non-monotonicity between `50 JUP` (`-1.54 bps`) and `500 JUP` (`-0.49 bps`).
   - **Extreme RFQ maker concentration & non-overlap:** In Population A (`same_router_same_maker`, `n = 5` clean total; `4/5` from Sweep 3 alone), maker `5g1mPD` quoted `100%` (`12/12`) of `jupiterz` `50 JUP` references and `0` quotes at `50k–250k JUP`, whereas `FkaLnX` quoted `0` `50 JUP` references and `22/24` (`91.7%`) of `50k–250k JUP` targets. No single RFQ maker was observed across both reference and large target sizes.

3. **Decision Summary [Recommendation]:**
   - **Product Hypothesis:** **Conditionally supportable for a narrow, transparent, read-only MVP v0.1** that reports timestamped quote observations, route/maker-aware bracketed quote sensitivity, routing stability, and explicit multi-dimensional evidence quality (never a 0–100 risk score, never execution claims).
   - **Technical Spike 02D:** **YES — narrowly justified before MVP v0.1 implementation** to resolve three specific blockers: (i) fix the hybrid-target leak and test multi-asset generalizability across `2–3` liquidity tiers (including a thinner SPL token where pure AMM routing persists at large sizes), (ii) evaluate an unchained or higher-sweep design (`n >= 12` sweeps) to overcome `n = 3–6` sample fragility and chained-reference dependence, and (iii) verify the `metis` `feeBps` accounting convention via official documentation or read-only public on-chain transaction inspection (zero wallet signing).

---

## 2. Central Research Question

> **Can EXITIQ produce a reliable, explainable, position-specific exit-sensitivity assessment while clearly distinguishing verified observations, provider estimates, routing uncertainty, statistical uncertainty and unverified execution outcomes?**

**[Interpretation]** Broken into its five sub-components:
- **Verified observations:** Yes — raw quotes, timestamps, exact base-unit outputs, router/maker identifiers, route-plan legs, and accounting deltas are deterministically auditable.
- **Provider estimates:** Yes — `priceImpact` and `inUsdValue`/`outUsdValue` can be isolated and labelled as provider-supplied USD-reference estimates rather than measured exit cost.
- **Routing uncertainty:** Partially solved in 02B, fully addressable once hybrid targets (`aggregator+rfq`) are explicitly classified and excluded from pure AMM summaries, and target-venue switches (`metis` ref -> `jupiterz` target) are surfaced rather than buried inside a "non-RFQ Metis" label.
- **Statistical uncertainty:** Currently **too fragile for strong product claims** (`n = 0–6` clean brackets per size, chained reference dependence across `18` adjacent pairs in 02B, single-asset/single-window coverage).
- **Unverified execution outcomes:** Strictly **unproven** (`0` on-chain simulations, `0` executed swaps, `0` realized slippage measurements). MVP v0.1 must treat execution fillability and realized settlement as explicitly unverified.

---

## 3. Evidence Inventory

All files below were directly inspected offline without modification **[Direct Observation]**:

| Phase | Artifact / Source File | Role & Verified Contents |
|---|---|---|
| **Spike 01** | `reports/TECHNICAL_SPIKE_01.md` | Initial `SOL -> USDC` read-only quote validation report. |
| **Spike 01** | `data/quotes.json`, `data/quotes.csv` | `3` live `SOL -> USDC` quotes (`2` `jupiterz`, `1` `metis`); JSON/CSV row match `3/3`. |
| **Spike 01.1** | `reports/TECHNICAL_SPIKE_01_1_AUDIT.md` | Measurement integrity audit: monotonic rate-limiter loop, pure HTTP duration, `inspectQuoteAccounting()`. |
| **Spike 02A** | `reports/TECHNICAL_SPIKE_02A_LIVE_RESULTS.md` | Live results for `SOL -> USDC`, `6` sweeps × `13` reqs (`2026-12-05T15:54:59Z` to `16:23:43Z`). |
| **Spike 02A** | `data/spike02a_quotes.{json,csv}` | `78` live quotes (`78/78` HTTP `200`); JSON/CSV row match `78/78`. |
| **Spike 02A** | `data/spike02a_brackets.{json,csv}` | `36` brackets (`22` clean, `14` excluded for `router_instability_ref`); JSON/CSV match `36/36`. |
| **Spike 02B** | `reports/TECHNICAL_SPIKE_02B_{DESIGN,PREFLIGHT,IMPLEMENTATION,LIVE_RESULTS}.md` | Option B (Jupiter-only) design, preflight (Pyth HTTP `401`), implementation, live results (`2026-12-05T18:45:03Z` to `19:11:05Z`). |
| **Spike 02B** | `data/spike02b_quotes.{json,csv}` | `104` live `JUP -> USDC` quotes (`104/104` HTTP `200`); JSON/CSV row match `104/104`. |
| **Spike 02B** | `data/spike02b_brackets.{json,csv}` | `48` brackets (`30` clean: `5` Pop A + `25` Pop B; `18` excluded); JSON/CSV match `48/48`. |
| **Codebase** | `src/schemas/jupiter.schema.ts` | Request/response Zod schemas, `inspectQuoteAccounting()` (`L447–543`), `formatBaseUnits()`, `computeImpliedRate()`. |
| **Codebase** | `src/schemas/spike02a.schema.ts` | `computeQuoteMidpointEpochMs()` (`L373–385`), `computeExactBracketSensitivity()` (`L398–483`), `evaluateBracket()` (`L518+`). |
| **Codebase** | `src/schemas/spike02b.schema.ts` | `identifyQuoteVenue()` (`L291–357`), 5-way `RefStabilityClass` (`L98–105`), `evaluateSpike02BBracket()` (`L390–700+`). |
| **Tests** | `tests/*.test.ts` | `5` test suites, `68/68` deterministic offline tests verified passing at Spike 02B close (code unchanged since). |

---

## 4. Methodology & Code-to-Report Verification

### 4.1 Verified Exact Sensitivity Formula & Sign Convention **[Direct Observation]**

Inspected directly in `src/schemas/spike02a.schema.ts` (`L373–483`), reused verbatim by `src/schemas/spike02b.schema.ts` (`L694–700+`):

1. **Quote midpoint timestamp (`ms`):**
   $$t_i = \left\lfloor \frac{\text{start\_ms}_i + \text{recv\_ms}_i}{2} \right\rfloor$$
   Requires strict monotonicity $t_{\text{pre}} < t_{\text{target}} < t_{\text{post}}$.
2. **Exact integer interpolation weights:**
   $$w_1 = t_{\text{post}} - t_{\text{target}}, \quad w_2 = t_{\text{target}} - t_{\text{pre}}, \quad W = w_1 + w_2, \quad \alpha = \frac{w_2}{W}$$
   $$\text{interpRefOutScaled} = w_1 \cdot \text{refPreOut} + w_2 \cdot \text{refPostOut}$$
3. **Exact `BigInt` bracketed sensitivity (`bps`):**
   $$\text{sensitivity\_bps} = \frac{(\text{targetOut} \cdot W \cdot \text{refSize} - \text{targetIn} \cdot \text{interpRefOutScaled}) \times 10{,}000}{\text{targetIn} \cdot \text{interpRefOutScaled}}$$
   Divided via `divideBigIntHalfUp(..., 2)` (exact rational half-away-from-zero rounding to `0.01 bps`).
4. **Verified Sign Convention:**
   - **Negative (`< 0 bps`):** Target quote receives **less** output USDC per unit of input token than the time-interpolated reference quote (worse quoted exit rate / adverse exit sensitivity).
   - **Positive (`> 0 bps`):** Target quote receives **more** output USDC per unit of input token than the interpolated reference quote (better quoted exit rate / favorable price improvement or reference noise).
5. **Chained Reference Pairing:** Each sweep runs `13` sequential requests `R_0 -> T_1 -> R_1 -> T_2 -> ... -> T_6 -> R_6`. Internal references `R_1..R_5` are shared as `R_post` of bracket $k$ and `R_pre` of bracket $k+1$, inducing pairwise statistical dependence across adjacent brackets.

### 4.2 Code-vs.-Report Discrepancy Check **[Direct Observation]**

- **Matches report:** Exact `BigInt` sensitivity formula, 5-way reference stability classifier (`same_router_same_maker`, `same_router_non_rfq`, `same_router_different_maker`, `different_router`, `unidentifiable_route_or_maker`), `12,000 ms` span gate, `25.00 bps` drift gate, diagnostic-only `alpha_skew_flag`, zero interpolation across unstable references, and `inspectQuoteAccounting()` neutral reporting all match `reports/TECHNICAL_SPIKE_02B_DESIGN.md` and `reports/TECHNICAL_SPIKE_02B_IMPLEMENTATION.md`.
- **Material implementation blind spot uncovered:** In `src/schemas/spike02b.schema.ts` (`L562–667`), Gate 2 excludes `unidentifiable` routes when they occur in `R_pre` or `R_post`, **but does NOT exclude or segregate `target_unidentifiable` when it occurs in the target quote `T`**. Consequently, Sweep 4 seq 3 (`500 JUP` hybrid `aggregator+rfq` target) passed Gate 2, received `analysis_population: "non_rfq_metis"`, `bracket_quality: "clean"`, and `target_venue_class: "target_unidentifiable"`, and was aggregated into Population B's `500 JUP` summary. Additionally, `analysis_population: "non_rfq_metis"` reflects only **reference stability**, not target router identity, which caused `18` `jupiterz` targets to be summarized under the label "non-RFQ Metis".

---

## 5. Raw-Data Verification **[Recalculated Result]**

Offline verification script executed against `data/quotes.json`, `data/spike02a_{quotes,brackets}.json`, `data/spike02b_{quotes,brackets}.json`, and all 5 companion CSV files:

| Check | Scope | Expected | Verified Offline | Discrepancies |
|---|---|---:|---:|---|
| JSON vs. CSV row count | All 5 dataset pairs | `3 / 78 / 36 / 104 / 48` | `3 / 78 / 36 / 104 / 48` | `0` |
| Clean bracket sensitivity exact `BigInt` recomputation | All `30` clean Spike 02B brackets | `30` matches | `30` exact matches | `0` (`recomputeMismatches = 0`) |
| Population B stored R-7 percentiles (`BigInt` half-away-from-zero) | `6` sizes (`25` brackets) | Exact match | Exact match (see rounding note below) | `0` |
| Clean span & drift gate compliance (02B) | All `30` clean brackets | `span <= 12,000 ms`, `|drift| <= 25 bps` | Max span `7,253 ms`, max `|drift|` `8.73 bps`, `alpha_skew_flag=true`: `0` | `0` |
| Spike 02B exclusion totals | `18` excluded brackets | `13` router + `5` unidentifiable | `13` `router_instability_ref` + `5` `unidentifiable_route_or_maker_ref` | `0` |
| `provider_price_impact * 100` vs. `usd_ref_deviation_bps` | All `48` 02B brackets | Close agreement | Max abs diff `0.004773 bps` | `0` (2-decimal display rounding) |
| Spike 02A hidden `jupiterz` ref maker switches | `22` "clean" 02A brackets | Not gated in 02A | **`10 / 22` (`45.5%`)** had hidden maker switches (`2 / 5` null controls) | Confirms 02A/02B methodological gap |

> **Rounding Reconciliation Note [Recalculated Result]:** For even `n`, exact R-7 medians at `50 JUP` (`(-2.48 + -0.59)/2 = -1.535`) and `5,000 JUP` (`(-5.56 + 1.59)/2 = -1.985`) sit exactly on a `.xx5` half-cent boundary. Spike 02B's exact `BigInt` `divideBigIntHalfUp()` rounds half **away from zero** to **`-1.54 bps`** and **`-1.99 bps`**, whereas standard IEEE-754 `Math.round(x * 100) / 100` rounds half toward `+\infty` (`-1.53 bps` and `-1.98 bps`). Spike 02B's reported figures are exact under its documented half-away-from-zero policy; both exact midpoints (`-1.535`, `-1.985`) are preserved here so no rounding discrepancy is hidden.

---

## 6. Investigation A — Hybrid Routing (`swapType: "aggregator+rfq"`)

### 6.1 Inventory of Hybrid Quotes **[Direct Observation]**

Across all **`185`** live observations in the repository (`3` in Spike 01, `78` in Spike 02A, `104` in Spike 02B), exactly **`7` hybrid quotes** exist — **all `7` in Spike 02B (`6.7%` of 02B quotes; `0` in Spike 01; `0` in Spike 02A)**.

Every hybrid quote shared the exact metadata signature: `router: "metis"`, `swapType: "aggregator+rfq"`, `maker: null`, `guaranteedPrice: false`, `gasless: false`, `feeBps: 10`, `feeMint: USDC`, and `route_plan_output_mismatch = 10.00 bps`.

| # | Sweep / Seq | Role | Size (JUP) | `outAmount` (USDC base) | `JupiterRfqV2` Share | Co-routed AMM Legs (`label`) | Brackets Touched & Current Status |
|---:|---|---|---:|---:|---:|---|---|
| 1 | S1 / seq 0 | `ref_open` | `50` | `9,139,752` | `94.43%` | `Scorch` (`5.57%`) | S1 `50k` (`ref_pre`) → Excluded (`unidentifiable_route_or_maker_ref`) |
| 2 | S1 / seq 3 | `target` | `500` | `91,400,309` | `94.43%` | `Scorch` (`5.57%`) | S1 `500` (`target`) → Excluded (`router_instability_ref`) |
| 3 | S1 / seq 10 | `ref_shared` | `50` | `9,138,720` | `47.21%` | `Raydium CLMM` (`52.79%`, 2 hops via RAY→SOL) + `BisonFi` | S1 `250k` (`ref_post`) & S1 `5k` (`ref_pre`) → Both Excluded (`unidentifiable_route_or_maker_ref`) |
| 4 | **S4 / seq 3** | **`target`** | **`500`** | **`91,468,440`** | **`100.00%`** | *None (100% `JupiterRfqV2` inside `metis`)* | **S4 `500` (`target`) → LEAKED INTO POP B AS `"clean"` (`+10.16 bps`, `target_unidentifiable`)** |
| 5 | S6 / seq 9 | `target` | `50` | `9,107,052` | `98.07%` | `Whirlpool` (`1.93%`) | S6 `50` (`target`) → Excluded (`router_instability_ref`) |
| 6 | S6 / seq 12 | `ref_close` | `50` | `9,107,035` | `98.18%` | `Meteora DLMM` (`1.82%`, JUP→SOL) + `Manifest` | S6 `500` (`ref_post`) → Excluded (`router_instability_ref`) |
| 7 | S7 / seq 10 | `ref_shared` | `50` | `9,135,413` | `94.37%` | `Meteora DLMM` (`5.63%`, JUP→SOL) + `GoonFi V2` | S7 `50k` (`ref_post`) & S7 `500` (`ref_pre`) → Both Excluded (`unidentifiable_route_or_maker_ref`) |

### 6.2 Answers to Investigation A Questions **[Direct Observation / Interpretation]**

1. **How many hybrid quotes exist?** Exactly `7` (all in Spike 02B: `4` references at `50 JUP`, `3` targets at `50` or `500 JUP`), touching `9` brackets (`8` excluded, `1` erroneously included in Pop B).
2. **Which routes, venues, and providers appear?** Top-level `router: "metis"` combining an embedded RFQ leg labelled `JupiterRfqV2` (`ammKey: 6GRNTzKpE51xwaMp1YGEcMUQPJWLmvLsNVyrkauqjcyK`, carrying `47.21%–100.00%` of input volume) with on-chain AMM/CLMM/orderbook legs (`Scorch`, `Raydium CLMM`, `BisonFi`, `Whirlpool`, `Meteora DLMM`, `Manifest`, `GoonFi V2`). Notably, S4 seq 3 was `100%` `JupiterRfqV2` yet still tagged `router: "metis"` and `swapType: "aggregator+rfq"`.
3. **Can the actual execution path be identified?** **Only partially.** The AMM leg `ammKey`s identify specific on-chain pools, but the `JupiterRfqV2` leg (`47%–100%` of the trade) resolves only to a shared RFQ router/program key (`6GRNTz...`), not the underlying counterparty or liquidity source, and `guaranteedPrice` is `false`.
4. **Can RFQ maker identity be established reliably?** **No.** In `7 / 7` hybrid quotes, top-level `maker` is `null` and `routePlan[].swapInfo` contains no maker public key. Treating `ammKey: 6GRNTz...` as a maker would be false — it is constant across all `7` quotes and identifies the RFQ venue contract, not a market maker.
5. **What information is missing?** Counterparty maker address(es), whether `JupiterRfqV2` binds an executable quote or an indicative estimate when `guaranteedPrice: false`, per-leg fee/settlement attribution, and on-chain fill atomicity between the RFQ and AMM legs.
6. **Which observations can be classified confidently?** Confirmed `jupiterz` RFQ quotes with valid Base58 `maker` and `swapType: "rfq"` (`48` in 02B); confirmed pure non-RFQ `metis` quotes with `swapType: "aggregator"`, non-empty `routePlan`, and zero `JupiterRfqV2` legs (`48` in 02B); and the single `okx` quote (`router: "okx"`, `swapType: "aggregator"`, `label: "OKX DEX Router"`, classified as distinct non-Metis aggregator).
7. **Which must remain unknown or excluded?** All `7` `aggregator+rfq` quotes lack identifiable RFQ counterparty identity and must NEVER be classified as `non_rfq_metis` or `rfq_maker_stable`.

### 6.3 Proposed 6-Way Routing & Stability Classification Framework **[Recommendation]**

Do **not** infer stability from `ref_pre.router === ref_post.router`. Classify every individual quote first, then evaluate `(R_pre, R_post)` reference stability and `T` target attribution separately:

| Class | Quote-Level Positive Criteria | Reference-Pair `(R_pre, R_post)` Interpretation | Eligible for Pure Bracket Interpolation? |
|---|---|---|---|
| **1. `confirmed_rfq_identifiable_maker`** | `swapType === "rfq"` AND valid Base58 `maker` | Both refs same `router` + identical `maker` → **Population A (`rfq_maker_stable`)** | Yes (Pop A only) |
| **2. `confirmed_non_rfq_aggregator`** | `swapType === "aggregator"` AND non-empty `routePlan` AND **zero** `JupiterRfqV2`/RFQ legs | Both refs same `router` (e.g., `metis`) + both confirmed non-RFQ → **Population B (`non_rfq_aggregator`)** | Yes (Pop B only) |
| **3. `hybrid_aggregator_rfq`** | `swapType === "aggregator+rfq"` OR any `routePlan` leg contains `JupiterRfqV2`/RFQ venue inside an aggregator route | Even if both refs are `metis`, counterparty is unidentifiable (`maker: null`) | **No** (Exclude from pure Pop A / Pop B) |
| **4. `unknown_or_unidentifiable_route`** | Missing/unrecognized `swapType`, missing `routePlan` on aggregator, or RFQ with missing/invalid `maker` | Cannot verify venue comparability | **No** (Hard exclude) |
| **5. `router_instability`** | *(Pair-level)* `R_pre.router !== R_post.router` (e.g., `metis -> jupiterz` or `metis -> okx`) | Reference regime shifted mid-bracket | **No** (Hard exclude) |
| **6. `maker_instability`** | *(Pair-level)* Both refs confirmed RFQ on same `router`, but `R_pre.maker !== R_post.maker` | Counterparty switched mid-bracket | **No** (Hard exclude) |

**Handling Hybrid Routes — Recommendation [Recommendation]:**
- **Exclude hybrid routes from pure Population A and Population B sensitivity calculations — for BOTH references AND targets.** Specifically, patch the Spike 02B leak where `target_unidentifiable` / `hybrid_aggregator_rfq` targets entered Population B.
- **Report hybrid target observations in a separate diagnostic bucket (`hybrid_unidentifiable_maker`)** showing raw `target` vs. `R_pre`/`R_post` rates and RFQ share `%`, **without** pooling them into Population A or B unless Jupiter adds per-leg RFQ maker identity and quote-binding semantics in a future API revision. *Reasoning:* Hybrid quotes mix unidentifiable RFQ pricing (which moved `500 JUP` to `+10.16 bps` in Sweep 4) with on-chain AMM legs; pooling them corrupts both AMM-depth and single-maker RFQ attribution, while silently deleting them would hide a real `6.7%` routing regime in Jupiter V2.

---

## 7. Investigation B — Population B Robustness Analysis

### 7.1 Independent Reproduction & Extended Dispersion Statistics **[Recalculated Result]**

Every single one of the `25` clean Population B brackets (`same_router_non_rfq` references) was independently verified from `data/spike02b_quotes.json` and `data/spike02b_brackets.json`:

| Size (JUP) | Approx. Notional¹ | `n` Clean | Stored Exact Median (`bps`) | Mean (`bps`) | IQR (`bps`) | MAD (`bps`) | Min / Max (`bps`) | LOSO Median Range (`bps`) | Exploratory Bootstrap 90% / 95% (`bps`)² | Target Venue Breakdown (`matched_non_rfq_metis` / `target_router_switched` / `target_unidentifiable`) |
|---:|---:|---:|---:|---:|---:|---:|---|---|---|---|
| **50** (Null) | `\$9.28` | `4` | `-1.54` *(exact `-1.535`)* | `-1.07` | `2.35` | `0.95` | `-2.49 / +1.27` | `[-2.48, -0.59]` | `[-2.49, +0.34]` / `[-2.49, +1.27]` | **`4 / 0 / 0`** (`100%` `metis`) |
| **500** *(as reported)* | `\$92.78` | `3` | `-0.49` | `+1.81` | `7.21` | `3.76` | `-4.25 / +10.16` | `[-2.37, +4.83]` | `[-4.25, +10.16]` / `[-4.25, +10.16]` | `0 / 2 / 1` *(includes Sweep 4 hybrid leak)* |
| **500** *(excl. hybrid)* | `\$92.78` | `2` | **`-2.37`** | `-2.37` | `1.88` | `1.88` | `-4.25 / -0.49` | `[-4.25, -0.49]` | *`n = 2` (too small)* | `0 / 2 / 0` (`100%` `jupiterz`) |
| **5,000** | `\$927.85` | `4` | `-1.99` *(exact `-1.985`)* | `-2.19` | `7.46` | `3.68` | `-6.59 / +1.80` | `[-5.56, +1.59]` | `[-6.59, +1.80]` / `[-6.59, +1.80]` | `1 / 3 / 0` (`75%` `jupiterz`) |
| **50,000** | `\$9,278` | `3` | `-7.44` | `-7.72` | `1.88` | `1.46` | `-9.73 / -5.98` | `[-8.59, -6.71]` | `[-9.73, -5.98]` / `[-9.73, -5.98]` | `1 / 2 / 0` (`67%` `jupiterz`) |
| **125,000** | `\$23,196` | `6` | `-13.20` | `-12.30` | `6.28` | `3.38` | `-17.16 / -3.43` | `[-15.62, -10.78]` | `[-16.78, -7.10]` / `[-16.97, -6.72]` | **`0 / 6 / 0`** (`100%` `jupiterz:FkaLnX`) |
| **250,000** | `\$46,392` | `5` | `-24.42` | `-23.99` | `2.28` | `1.96` | `-27.21 / -17.84` | `[-25.40, -24.26]` | `[-27.21, -17.84]` / `[-27.21, -17.84]` | **`0 / 5 / 0`** (`100%` `jupiterz:FkaLnX`) |

*¹ Notional USD approximated from Spike 02B median `50 JUP` reference rate (`~0.1856 USDC/JUP`).*  
*² Deterministic 5,000-replicate percentile bootstrap of medians — **strictly exploratory only**; i.i.d. resampling is not formally valid for `n = 3–6` dependent observations.*

### 7.2 Per-Sweep Distribution & Influential Observations **[Direct Observation / Recalculated Result]**

| Sweep | Pop B Clean Count | `50 JUP` | `500 JUP` | `5,000 JUP` | `50,000 JUP` | `125,000 JUP` | `250,000 JUP` |
|---:|---:|---:|---:|---:|---:|---:|---:|
| **S0** | `6` | `+1.27` (`metis`) | `-0.49` (`jupz`) | `-5.56` (`jupz`) | `-9.73` (`jupz`) | `-15.62` (`jupz`) | `-26.38` (`jupz`) |
| **S1** | `1` | *excl* | *excl* | *excl* | *excl* | `-10.78` (`jupz`) | *excl* |
| **S2** | `2` | *Pop A* | *excl* | *excl* | *excl* | `-10.02` (`jupz`) | `-24.10` (`jupz`) |
| **S3** | `0` | *Pop A* | *Pop A* | *excl* | *excl* | *Pop A* | *Pop A* |
| **S4** | `4` | `-0.59` (`metis`) | **`+10.16` (`hybrid!`)** | `+1.80` (`jupz`) | `-7.44` (`metis`) | *excl* | *excl* |
| **S5** | `4` | `-2.49` (`metis`) | `-4.25` (`jupz`) | *excl* | *excl* | **`-3.43` (`jupz`)** | **`-17.84` (`jupz`)** |
| **S6** | `4` | *excl* | *excl* | `+1.59` (`jupz`) | `-5.98` (`jupz`) | `-16.78` (`jupz`) | `-24.42` (`jupz`) |
| **S7** | `4` | `-2.48` (`metis`) | *excl* | `-6.59` (`metis`) | *excl* | `-17.16` (`jupz`) | `-27.21` (`jupz`) |

**Key Robustness & Confounder Findings [Interpretation]:**

1. **Explaining the `500 JUP` non-monotonicity:** The reported `500 JUP` median (`-0.49 bps` vs. `-1.54 bps` at `50 JUP`) is an artifact of **(a)** `n = 3` and **(b)** including Sweep 4's `+10.16 bps` `100% JupiterRfqV2` hybrid target (`target_unidentifiable`). Dropping that invalid hybrid target yields `-2.37 bps` (`n = 2`), which is still indistinguishable from the `50 JUP` null control (`[-2.49, +1.27]`) and `5,000 JUP` (`[-6.59, +1.80]`).
2. **Sweep-level dependence & influential outlier (Sweep 5):** Sweep 5 produced the least-negative observation at **both** `125,000 JUP` (`-3.43 bps` vs. `[-17.16, -10.02]` in the other 5 sweeps) and `250,000 JUP` (`-17.84 bps` vs. `[-27.21, -24.10]` in the other 4 sweeps), demonstrating clear **within-sweep market/maker regime clustering**. Yet even *with* Sweep 5 included — and across all LOSO removals — the large-size medians stay tightly negative (`125k` LOSO `[-15.62, -10.78]`; `250k` LOSO `[-25.40, -24.26]`).
3. **Critical semantic confounder (`target_router_switched`):** Because **`100%` of clean `125k` (`6/6`) and `250k` (`5/5`) Population B targets were `jupiterz:FkaLnX`**, Population B is **NOT** a measurement of pure on-chain Metis AMM depth. It is a measurement of **Jupiter Swap V2's best available route (`jupiterz` RFQ maker `FkaLnX` at large sizes) benchmarked against a stable non-RFQ `metis` `50 JUP` reference**. Notice that `metis` (pure aggregator) only won `1` quote at `50k` (`-7.44 bps`, S4), `0` at `125k`, and `1` at `250k` (which fell in an excluded bracket: Sweep 1 seq 9, `raw_target_vs_ref_pre_bps` / `post` approx `-26.74` to `-29.76 bps`).
4. **Selection-bias audit on the `18` excluded brackets [Recalculated Result]:** Using the uninterpolated midpoint of `raw_target_vs_ref_pre_bps` and `raw_target_vs_ref_post_bps` purely as a diagnostic check (never pooled into clean results):
   - `50 JUP` (`n_excl = 2`): `+3.65, +13.18` (median `+8.41 bps`)
   - `500 JUP` (`n_excl = 4`): `+16.57, +3.09, -8.28, -10.58` (median `-2.59 bps`)
   - `5,000 JUP` (`n_excl = 4`): `-3.10, +2.92, +1.63, -0.36` (median `+0.63 bps`)
   - `50,000 JUP` (`n_excl = 5`): `-11.00, -5.78, +1.38, -1.40, -12.16` (median `-5.78 bps`)
   - `125,000 JUP` (`n_excl = 1`): `-7.32 bps`
   - `250,000 JUP` (`n_excl = 2`): **`-26.74, -29.76`** (median **`-28.25 bps`**)
   - *Conclusion:* Exclusions did **not** bias large-size sensitivity downward; if anything, clean brackets at `250,000 JUP` (`-24.42 bps`) were slightly *less* negative than excluded ones (`-28.25 bps`). At `50–5,000 JUP`, however, wide excluded dispersion (`-10.58` to `+16.57 bps`) reflects reference-router switching between `metis` and `jupiterz`.
5. **Distinguishability from null-control variation [Interpretation]:**
   - **`500 JUP` & `5,000 JUP`:** Completely **indistinguishable** from `50 JUP` null-control baseline variability (`[-2.49, +1.27]` vs. `[-6.59, +1.80]`).
   - **`50,000 JUP` (`n = 3`, `[-9.73, -5.98]`):** Entirely below the `50 JUP` null range, but `n = 3` is too small to treat as anything beyond a preliminary directional signal.
   - **`125,000 JUP` (`n = 6`, `[-17.16, -3.43]`) and `250,000 JUP` (`n = 5`, `[-27.21, -17.84]`):** Clearly separated from the `50 JUP` null-control range (`max` of `250k` is `-17.84 bps`, more than `15 bps` below the `min` of the null control at `-2.49 bps`) and consistent across mean, median, and LOSO. Even so, with `n = 5–6` across a single 26-minute window on one pair, these remain **strong exploratory directional observations**, not statistically validated causal curves.

---

## 8. Investigation C — Population A (`same_router_same_maker`) & RFQ Concentration

### 8.1 Complete Inventory of Population A Clean Brackets **[Direct Observation]**

| Sweep | Size (JUP) | `R_pre / R_post` Maker | Target Router | Target Maker | `target_venue_class` | Sensitivity (`bps`) | Drift (`bps`) | Span (`ms`) |
|---:|---:|---|---|---|---|---:|---:|---:|
| S2 | `50` (Null) | `5g1mPD` | `jupiterz` | `5g1mPD` | `matched_router_and_maker` | `+5.49` | `-0.10` | `6,004` |
| S3 | `50` (Null) | `5g1mPD` | `jupiterz` | `5g1mPD` | `matched_router_and_maker` | `0.00` | `-0.01` | `5,444` |
| S3 | `500` | `5g1mPD` | `jupiterz` | `5g1mPD` | `matched_router_and_maker` | `+0.85` | `+0.04` | `7,179` |
| S3 | `125,000` | `5g1mPD` | `jupiterz` | **`FkaLnX`** | **`matched_router_different_maker`** | `-13.31` | `-0.02` | `5,418` |
| S3 | `250,000` | `5g1mPD` | `jupiterz` | **`FkaLnX`** | **`matched_router_different_maker`** | `-21.02` | `-0.02` | `5,696` |

*(Zero clean Population A brackets occurred at `5,000 JUP` or `50,000 JUP`, and zero occurred in Sweeps 0, 1, 4, 5, 6, or 7.)*

### 8.2 Maker Concentration Across All 104 Spike 02B Quotes **[Recalculated Result]**

| Role & Size | `metis` (`aggregator`) | `metis` (`aggregator+rfq`) | `jupiterz:5g1mPD` | `jupiterz:FkaLnX` | `okx` (`aggregator`) |
|---|---:|---:|---:|---:|---:|
| **`R:50` (56 refs)** | `39` | `4` | **`12` (`100%` of RFQ refs)** | **`0`** | `1` |
| **`T:50` (8)** | `5` | `1` | `2` | `0` | `0` |
| **`T:500` (8)** | `1` | `2` | `2` | `3` | `0` |
| **`T:5,000` (8)** | `1` | `0` | `1` | `6` | `0` |
| **`T:50,000` (8)** | `1` | `0` | **`0`** | **`7`** | `0` |
| **`T:125,000` (8)** | `0` | `0` | **`0`** | **`8`** | `0` |
| **`T:250,000` (8)** | `1` | `0` | **`0`** | **`7`** | `0` |

### 8.3 Answers to Investigation C Questions **[Interpretation]**

1. **Clean observation counts per position:** `n = 2` (`50`), `n = 1` (`500`), `n = 0` (`5,000`), `n = 0` (`50,000`), `n = 1` (`125,000`), `n = 1` (`250,000`).
2. **Effect of low counts:** Dispersion (`IQR`, `MAD`) is undefined or `0.00` for every non-null position; `4 / 5` observations come from a single 35-second sweep (Sweep 3).
3. **Maker concentration:** **Extreme.** Only `2` distinct RFQ makers appeared in the entire 104-quote dataset (`5g1mPD` and `FkaLnX`), with sharp size bifurcation: `5g1mPD` exclusively priced small orders (`50–5,000 JUP`), while `FkaLnX` exclusively dominated `50k–250k JUP` (`22 / 24` quotes = `91.7%`).
4. **Same maker across sizes?** **No.** Zero makers appeared across both the `50 JUP` reference tier and the `50k–250k JUP` large-position tier. Even Population A's `125k` (`-13.31 bps`) and `250k` (`-21.02 bps`) brackets cross maker boundaries (`5g1mPD` ref → `FkaLnX` target).
5. **Can Population A be compared with Population B?** Only as a **loose cross-check** showing that `FkaLnX`'s `125k` and `250k` quotes stood roughly `-13` to `-24 bps` below *both* `5g1mPD`'s `50 JUP` reference (Pop A: `-13.31`, `-21.02`) and `metis`'s `50 JUP` reference (Pop B: `-13.20`, `-24.42`). They must **never** be pooled into one curve because reference venues, fee structures, and counterparty mechanics differ.
6. **Support for product-level conclusions?** **None on its own.** A 5-bracket sample from two sweeps and two private market makers cannot represent Solana-wide liquidity or RFQ reliability.

**Recommendation for Displaying RFQ Evidence in EXITIQ [Recommendation]:**
Display RFQ quotes in a distinct venue block showing: (i) explicit `router` + truncated/full `maker` identifier, (ii) single-maker concentration warning whenever `>= 70%` of target quotes come from `1` maker (e.g., *"Single RFQ counterparty (`FkaLnX`) supplied 100% of large-size quotes; private RFQ quotes are indicative, expire rapidly, and can withdraw under volatility"*), (iii) whether reference and target share the same maker (`same_maker` vs. `cross_maker`), and (iv) an explicit `Insufficient evidence` or `Exploratory` badge whenever `n_clean < 5` or `sweeps < 3`.

---

## 9. Investigation D — Null Controls & Statistical Uncertainty

### 9.1 Null-Control Comparison **[Direct Observation / Recalculated Result]**

| Experiment | Pair & Fee Regime | Population | `n` Clean | Individual Values (`bps`) | Median (`bps`) | IQR (`bps`) | MAD (`bps`) | Full Range (`bps`) | Known Methodological Confounders |
|---|---|---|---:|---|---:|---:|---:|---:|---|
| **Spike 02A** | `SOL -> USDC` (`2 bps`, `0.1 SOL` ≈ `\$10`) | Pooled (`4` `jupz` + `1` `metis`) | `5` | `-5.68, -4.63, -3.03, -2.51, +9.46` | `-3.03` | `2.12` | `1.60` | **`15.14`** | `2 / 5` brackets had **hidden `jupiterz` maker switches** between `R_pre` and `R_post`; `20s` span gate; `6×5m` cadence |
| **Spike 02B** | `JUP -> USDC` (`10 bps`, `50 JUP` ≈ `\$9.28`) | Pop B (`non_rfq_metis`) | `4` | `-2.49, -2.48, -0.59, +1.27` | `-1.54` | `2.35` | `0.95` | **`3.76`** | Chained refs; `12s` span gate; `8×3m` cadence; single 26-min window |
| **Spike 02B** | `JUP -> USDC` (`10 bps`, `50 JUP` ≈ `\$9.28`) | Pop A (`rfq_maker_stable`) | `2` | `0.00, +5.49` | `+2.75` | `2.75` | `2.75` | `5.49` | Only `2` observations (`S2`, `S3`), single maker `5g1mPD` |

**Why Spike 02A and Spike 02B Are NOT Directly Comparable Controlled Experiments [Interpretation]:**
They differ simultaneously across **six** confounded dimensions: (1) underlying asset and market depth (`SOL` vs. `JUP`), (2) provider fee metadata (`2 bps` SOL vs. `10 bps` USDC), (3) execution timestamps and market volatility (`15:55–16:24 UTC` vs. `18:45–19:11 UTC`), (4) sweep cadence (`6` sweeps × `5 min` vs. `8` sweeps × `3 min`), (5) span threshold (`20,000 ms` vs. `12,000 ms`), and (6) stability gating (Spike 02A did not gate RFQ maker switches or `aggregator+rfq`, allowing `10 / 22` hidden maker switches into "clean" brackets). Consequently, Spike 02A's wide null-control range (`15.14 bps`) cannot be attributed purely to SOL microstructure — much of it reflects un-gated maker switching.

### 9.2 Answers to Investigation D Questions **[Interpretation / Recalculated Result]**

1. **What is the baseline variability?** In Spike 02B Population B (`n = 4`), null-control jitter spans `-2.49` to `+1.27 bps` (`range = 3.76 bps`, `MAD = 0.95 bps`, `IQR = 2.35 bps`), with a small negative median bias (`-1.54 bps`) that could reflect random 4-sample draw noise or brief `5.5–7.2 s` bracket drift.
2. **How much observed sensitivity could be explained by baseline quote variability?**
   - At **`500 JUP`** (`-0.49 bps` raw / `-2.37 bps` excl. hybrid) and **`5,000 JUP`** (`-1.99 bps`, range `[-6.59, +1.80]`): **up to `100%`** of the observed median shift lies inside or immediately adjacent to baseline variability.
   - At **`50,000 JUP`** (`-7.44 bps`, `n = 3`): baseline noise (`~±2.5 bps`) could explain roughly a third of the point estimate, leaving directional signal uncertain at `n = 3`.
   - At **`125,000 JUP`** (`-13.20 bps`) and **`250,000 JUP`** (`-24.42 bps`): observed sensitivity is **`5×` to `10×` larger** than the maximum observed Population B null-control deviation (`-2.49 bps`) — highly unlikely to be pure `50 JUP` reference jitter alone, though still subject to single-maker (`FkaLnX`) pricing regime shifts.
3. **Are observations independent?** **No.** Two structural dependencies exist:
   - *Chained-reference dependence:* Shared `R_1..R_5` quotes induce negative error covariance between adjacent brackets (`18` adjacent clean pairs in Spike 02B).
   - *Sweep-level regime clustering:* Brackets within the same ~35-second sweep share spot-price momentum and RFQ maker inventory state (evidenced directly by Sweep 5 producing the least-negative value at *both* `125k` and `250k JUP`).
4. **Can confidence intervals be interpreted meaningfully with this design?** **No — not as formal inferential CIs.** Standard parametric or i.i.d. bootstrap CIs violate both independence and asymptotic sample-size requirements (`n = 3–6`). Any reported interval must be explicitly tagged **exploratory dispersion only**, and terms like *"statistically significant"* or *"`p < 0.05`"* must be strictly forbidden.
5. **What can be concluded about `JUP -> USDC`?** During one 26-minute window on `2026-12-05`, Jupiter Swap V2 quotes for `125k–250k JUP` (`~\$23k–\$46k`) consistently routed through RFQ maker `FkaLnX` at approximately `-13` to `-24 bps` relative to `50 JUP` non-RFQ `metis` references, while `500–5,000 JUP` quotes were indistinguishable from null-control noise.
6. **What cannot be generalized?** Nothing can be generalized to `SOL -> USDC` (where `1,000 SOL` ≈ `\$100k` stayed near `-3.93 bps` in 02A amid `15 bps` null noise), to long-tail/thin SPL tokens, to volatile or stressed market regimes, to other days/hours, or to actual on-chain execution slippage.

---

## 10. Investigation E — Quote Accounting & the 10 bps Discrepancy

### 10.1 Direct Verification of Arithmetic Relationship **[Direct Observation / Recalculated Result]**

Inspected `inspectQuoteAccounting()` in `src/schemas/jupiter.schema.ts` (`L447–543`) and verified every raw observation in `data/quotes.json`, `data/spike02a_quotes.json`, and `data/spike02b_quotes.json`:

| Dataset | Pair | Reported `feeBps` / `feeMint` | `metis` Quotes Matching `termSum - outAmount === floor(termSum * feeBps / 10000)` | `jupiterz` Quotes With Mismatch | `okx` Quotes With Mismatch | `otherAmountThreshold !== outAmount` |
|---|---|---|---:|---:|---:|---:|
| **Spike 01** | `SOL -> USDC` | `2` / `SOL` | `1 / 1` (`100%`, `0` exceptions) | `0 / 2` | — | `0 / 3` |
| **Spike 02A** | `SOL -> USDC` | `2` / `SOL` | `24 / 24` (`100%`, `0` exceptions) | `0 / 54` | — | `0 / 78` |
| **Spike 02B** | `JUP -> USDC` | `10` / `USDC` | **`55 / 55`** (`48` pure + `7` hybrid; **`0` exceptions**) | **`0 / 48`** | **`0 / 1`** | **`0 / 104`** |
| **Repo Total** | — | — | **`80 / 80` (`100%`, exact integer floor)** | **`0 / 104`** | **`0 / 1`** | **`0 / 185`** |

Example directly verified from `data/spike02b_quotes.json` (Sweep 4 seq 3, `500 JUP` hybrid):
- Terminal `routePlan` USDC sum: `91,560,000`
- Top-level `outAmount`: `91,468,440`
- Observed difference: `91,560,000 - 91,468,440 = 91,560 = floor(91,560,000 * 10 / 10,000)` (exact `10.00 bps`).
- Contrast with `okx` (Sweep 4 seq 8, `50 JUP` ref): `routePlan[0].swapInfo.outAmount = "9136925"`, `outAmount = "9136925"`, `feeBps = 10`, `feeMint = USDC`, mismatch = `0`.

### 10.2 Directly Observed vs. Hypotheses **[Direct Observation vs. Hypothesis]**

- **Directly observed [Direct Observation]:**
  - Top-level `feeBps` (`10` in 02B; `2` in 01/02A), `feeMint`, `outAmount`, `otherAmountThreshold`, `routePlan[].swapInfo.outAmount`, and `router`.
  - Exact integer identity `terminal_output_sum - outAmount === floor(terminal_output_sum * feeBps / 10000)` holds on `80 / 80` `metis` quotes and `0 / 105` non-`metis` quotes.
- **Hypotheses only [Hypothesis] — NOT proven by quote payloads:**
  - *H1:* `metis` reports gross pre-fee `routePlan` outputs and deducts a `feeBps` platform/router fee into top-level `outAmount`, whereas `jupiterz` and `okx` embed fees inside their quoted `routePlan` output or waive them.
  - *H2:* `metis` applies an internal quote-level accounting/rounding convention or router-specific spread adjustment in `/swap/v2/order` that differs from actual on-chain fee distribution.
  - *H3:* Notice that in Spike 02A (`SOL -> USDC`), `feeMint` was `SOL` (input mint) yet the `2 bps` difference still appeared in **USDC** (`outputMint`) between terminal `routePlan` sum and `outAmount` — proving that `feeMint` alone does not mechanically dictate how `routePlan` vs. `outAmount` is formatted!
- **What existing data CANNOT establish:** Whether the difference represents an actual user-charged fee, where funds flow on-chain, whether `jupiterz`/`okx` charge `10 bps` implicitly in spread or `0 bps` on-chain, or whether realized settlement matches `outAmount`.
- **Evidence required to establish actual fee collection:** (1) Official Jupiter Swap V2 settlement & fee accounting documentation specifying gross/net conventions per router, AND (2) read-only inspection of confirmed public mainnet transactions executed through Jupiter Swap V2 (`metis`, `jupiterz`, `okx`) comparing pre/post token account balances (`preTokenBalances`/`postTokenBalances`) against fee-recipient vaults (no wallet connection or user signing required).

### 10.3 Recommended Neutral Product Wording **[Recommendation]**

> *"Quote Accounting Note: For this `metis` quote, the sum of terminal `routePlan` outputs exceeds the top-level quoted `outAmount` by `10.00 bps` (`91,560` USDC base units), matching the provider-reported `feeBps: 10` metadata. EXITIQ preserves top-level `outAmount` without modification and does not claim whether this difference reflects an on-chain user fee, a gross-vs-net display convention, or a router-specific accounting rule."*

---

## 11. Statistical & Methodological Limitations Summary

**[Interpretation]** Before evaluating product feasibility, five structural limits of the current evidence base must be stated plainly:

1. **Tiny effective sample sizes after stability gating:** `n = 0–6` clean brackets per size in Spike 02B (`37.5%` exclusion rate overall; `62.5%` excluded at `500` and `50k JUP`).
2. **Non-independence:** Chained references (`18` clean adjacent pairs in 02B) and within-sweep clustering invalidate i.i.d. confidence intervals and hypothesis tests.
3. **Single-pair, single-session scope:** All JUP findings come from `26` minutes on one calm day (`max |ref_drift| = 8.73 bps` across clean brackets); zero stress/volatility regime data exists.
4. **Single-provider dependency:** Only Jupiter Swap V2 unauthenticated `/order` was measured (`Pyth` Hermes returned `HTTP 401`, no secondary DEX aggregator or on-chain pool state was polled).
5. **Zero execution verification:** A quote is not a simulation, and a simulation is not a confirmed on-chain fill. Quote expiry, MEV/sandwiching, Solana congestion, failed transactions, and RFQ last-look/expiry rejections are completely unobserved.

---

## 12. Investigation F — What Can EXITIQ Honestly Measure?

### 12.1 Six Distinct Concepts (Never Conflate) **[Recommendation]**

| Concept | Definition | Measurable Today? | Must NEVER Be Confused With |
|---|---|---|---|
| **A. Provider Quote Observation** | Exact base-unit output, router, maker, route plan, and timestamps returned by a quote API at UTC time $t$. | **Yes** (verified) | Confirmed execution or market mid-price |
| **B. Position-Size Quote Sensitivity** | Exact `BigInt` bps difference between target-size quoted rate and time-interpolated small-reference rate under stable reference routing. | **Yes** (with explicit caveats) | Pure AMM price impact, causal market impact, or realized slippage |
| **C. Routing Stability** | Whether reference and target quotes remain on the same verified route class, router, and (for RFQ) identifiable maker. | **Yes** (once 6-way taxonomy is enforced) | Execution reliability or liquidity permanence |
| **D. Market Context** | Independent reference prices, on-chain pool reserves/depth, 24h volume, liquidity concentration, holder/token metadata. | **Partial / Future** (only provider USD estimates exist today) | Provider `priceImpact` |
| **E. Evidence Quality** | Multi-dimensional metadata: completeness, sample sufficiency, routing stability, maker identifiability, reference stability, freshness, uncertainty, execution status. | **Yes** (specifiable now) | A 0–100 investment/risk score or probability of future outcome |
| **F. Execution Outcome** | Actual confirmed on-chain token balance deltas, priority fees, fill rate, and realized slippage vs. quote. | **No (`0` evidence)** | Quotes or RPC simulations |

### 12.2 Proposed MVP Assessment Structure & Source Mapping **[Recommendation]**

| Assessment Field Group | Exact Fields | Populatable From Existing Infrastructure? | Requires Future Data Source? |
|---|---|---|---|
| **Identity & Request** | `asset_pair` (mints + verified decimals), `input_position_base_units`, `input_position_human`, `output_mint`, `assessment_timestamp_utc` | **Yes** (`jupiter.schema.ts` + verified token registry) | On-chain mint metadata verification for arbitrary tokens |
| **Provider & Routing** | `quote_provider`, `routing_mode`, `ref_route_class`, `target_route_class`, `target_router`, `target_maker_identity`, `target_venue_transition`, `route_plan_summary`, `rfq_maker_concentration` | **Yes** (after upgrading 5-way → 6-way classifier in `spike02b.schema.ts`) | Secondary aggregator / direct AMM venue telemetry (future) |
| **Reference & Target Observations** | `reference_size_base_units`, `ref_pre`/`ref_post` rates & timestamps, `target` rate & timestamp, `provider_price_impact` (isolated as provider estimate), `accounting_observations` | **Yes** (`QuoteObservationSchema`) | None for Jupiter-only MVP |
| **Sensitivity Measurement** | `sensitivity_definition_version`, `sign_convention`, `analysis_population`, `median_bps`, `iqr_bps`, `mad_bps`, `min_bps`, `max_bps`, `per_sweep_values_bps`, `null_control_baseline` | **Yes** (`computeExactBracketSensitivity`) | Unchained/higher-`n` sampling for tighter uncertainty |
| **Counts & Exclusions** | `planned_brackets`, `valid_clean_brackets`, `excluded_brackets`, `exclusion_breakdown_by_reason`, `hybrid_target_count` | **Yes** | None |
| **Freshness & Quality** | `oldest_quote_age_ms`, `newest_quote_age_ms`, `assessment_window_ms`, `confidence_dimensions` (8 separate dimensions), `evidence_level_label` | **Yes** | None |
| **Market Context (Optional)** | `independent_spot_ref_usd`, `onchain_pool_tvl_usd`, `liquidity_concentration_top3_pct` | **No** (must remain `null` until integrated) | Authenticated Pyth / Solana RPC pool reader / indexed DEX state |
| **Limitations & Disclaimers** | `confidence_limitations[]`, `known_unknowns[]`, `execution_verification_status: "UNVERIFIED_QUOTE_ONLY"`, `execution_disclaimer` | **Yes** | Confirmed on-chain execution telemetry (future, out of MVP v0.1 scope) |

---

## 13. Investigation G — Transparent Multi-Dimensional Evidence & Confidence Model

**[Recommendation]** EXITIQ must **reject any arbitrary 0–100 exit-risk score**. A single scalar hides whether a warning came from thin liquidity, missing data, RFQ maker switching, stale timestamps, or unverified execution.

### 13.1 Eight Independent Evidence Dimensions

| Dimension | Values / Metrics Reported | Purpose |
|---|---|---|
| **1. Observation Completeness** | `valid_http_200 / planned_requests` + `schema_valid_pct` | Separates API/network dropouts from market behavior. |
| **2. Sample Sufficiency** | `valid_clean_brackets`, `distinct_sweeps`, `sampling_topology` (`chained` vs. `independent`) | Makes low `n` and dependence immediately visible. |
| **3. Routing Stability** | `clean_rate_pct`, `ref_router_switch_count`, `target_venue_transition` (`matched` / `switched` / `hybrid`) | Prevents conflating AMM quotes with RFQ-switched targets. |
| **4. Maker Identifiability** | `identifiable_pct`, `distinct_makers`, `top_maker_share_pct`, `hybrid_unidentifiable_count` | Exposes hidden counterparty risk (`FkaLnX` 100% concentration or `maker: null` hybrids). |
| **5. Reference Stability** | `max_abs_ref_drift_bps`, `max_bracket_span_ms`, `null_control_range_bps` | Anchors sensitivity against measured baseline jitter. |
| **6. Data Freshness** | `window_start_utc`, `window_end_utc`, `age_at_render_seconds`, `freshness_status` (`live_snapshot` / `recent` / `stale` / `historical`) | Prevents stale quotes from being read as actionable prices. |
| **7. Measurement Uncertainty** | `iqr_bps`, `mad_bps`, `min_max_span_bps`, `signal_to_null_ratio` (descriptive, never a p-value) | Communicates dispersion honestly without invalid CIs. |
| **8. Execution Verification Status** | `UNVERIFIED_QUOTE_ONLY` / `SIMULATION_ONLY` / `ONCHAIN_EXECUTION_VERIFIED` | Hard boundary: current architecture is ALWAYS `UNVERIFIED_QUOTE_ONLY`. |

### 13.2 Five Evidence-Level Labels (Strict Deterministic Criteria)

| Label | Strict Minimum Requirements (ALL must hold) | Can Current 02B Data Reach This? |
|---|---|---|
| **`Insufficient evidence`** | `valid_clean_brackets < 3`, OR `distinct_sweeps < 2`, OR `completeness < 70%`, OR target route is `hybrid_aggregator_rfq`/`unknown_or_unidentifiable_route`, OR stale beyond freshness policy for live use. | **Yes** — `500 JUP` Pop B (excl. hybrid, `n=2`), `50k` if `<3`, ALL Pop A sizes (`n=0–2`). |
| **`Exploratory evidence`** | `valid_clean_brackets >= 3`, `distinct_sweeps >= 2`, `max_abs_ref_drift <= 25 bps`, `max_span <= 12,000 ms`, identifiable target route, explicit null-control reference present, `UNVERIFIED_QUOTE_ONLY`. | **Yes** — Spike 02B Pop B at `50k` (`n=3`), `125k` (`n=6`), `250k` (`n=5`), `5k` (`n=4`). |
| **`Limited evidence`** | `valid_clean_brackets >= 8`, `distinct_sweeps >= 6` (or independent non-chained brackets), `target_venue_class` homogeneous (`>= 80%` matched OR explicitly stratified by venue), `null_control_n >= 6`, no single unlabelled hybrid leak, fresh within live SLA. | **No** — requires higher sweep count / independent brackets (Spike 02D). |
| **`Stronger observational evidence`** | `valid_clean_brackets >= 15` across `>= 2` time windows/market regimes, independent (non-chained) brackets, corroborated by `>= 1` independent market-context source (e.g., on-chain pool depth or secondary aggregator/oracle), maker concentration disclosed, still explicitly `UNVERIFIED_QUOTE_ONLY`. | **No** — requires multi-source & multi-regime validation. |
| **`Execution-verified evidence`** | Confirmed on-chain Solana settlement telemetry comparing quoted `outAmount` against actual realized post-swap token balance deltas across representative fills (`n >= 20` confirmed executions, clearly separate from read-only quote estimates). | **No (STRICTLY PROHIBITED in MVP v0.1)** — zero execution evidence exists. |

> **Critical Rule:** Evidence level measures **confidence in what was observed**, NEVER **confidence in a future market outcome or fillability**. A "Stronger observational" assessment can still fail to fill in a crash.

---

## 14. Investigation H — Product Feasibility & Differentiation

Evaluating EXITIQ against its strategic direction (**Independent Liquidity & Exit-Risk Intelligence Infrastructure**, Solana-first, read-only, no signing, free core + premium advanced intelligence) without manufacturing commercial validation **[Interpretation / Recommendation]**:

1. **What problem can the current evidence support?**
   - **Quote-level exit-cost opacity & routing-regime invisibility.** Spike 02A/02B directly demonstrate that a single aggregator quote's `priceImpact` (`-31.07 bps` on a `\$9.28` `50 JUP` trade!) misleads users by conflating external USD-reference drift with size-dependent exit cost, hides silent transitions from on-chain AMMs (`metis`) to single-counterparty private RFQ (`jupiterz:FkaLnX`), and obscures `10 bps` route-plan-vs-output accounting differences. EXITIQ can verifiably surface position-specific quoted sensitivity, route/maker transitions, null-calibrated noise floors, and data-quality diagnostics.
2. **What problem remains hypothetical?**
   - Predicting actual on-chain realized slippage, guarantee of fillability during market stress, detecting rug-pull/honeypot execution traps, proving that traders will pay for this intelligence, or proving commercial demand / product-market fit. **None of these are supported by current evidence.**
3. **What is technically differentiated about position-specific, route-aware exit analysis?**
   - Separating **size sensitivity** from **USD-reference deviation** via null-calibrated bracketing; classifying **route and RFQ maker transitions** (`5g1mPD` → `FkaLnX`, `metis` → `jupiterz`, `aggregator+rfq` hybrids); preserving exact `BigInt` accounting observations neutrally; and refusing to emit fake numbers when routing is unstable.
4. **Which parts could existing aggregators (e.g., Jupiter) already provide?**
   - Raw single-size quotes, route plans, router/maker fields, and basic multi-size quote ladders. Jupiter could trivially expose cleaner `priceImpact` breakdowns or maker tags if it chose to. Therefore, a Jupiter-only quote wrapper has **low structural defensibility**.
5. **What additional independent evidence could make EXITIQ genuinely valuable?**
   - Independent on-chain AMM/CLMM pool depth snapshots (Raydium, Orca Whirlpool, Meteora DLMM) via Solana RPC, cross-aggregator comparison (e.g., Jupiter vs. OKX/direct AMM quotes), historical liquidity-regime tracking across volatility events, and read-only historical on-chain swap settlement auditing (realized vs. quoted slippage from public ledger data).
6. **What data collection is necessary for long-term defensibility?**
   - Longitudinal, multi-asset, multi-regime historical datasets linking pre-trade quote sensitivity + route/maker composition + on-chain pool state to public post-trade on-chain execution outcomes across calm and stressed Solana markets.
7. **What should be open-source?**
   - The read-only measurement schemas (`Zod`), exact `BigInt` bracket sensitivity formulas, 6-way routing/stability classifier, accounting discrepancy inspector, and deterministic verification test suite — maximizing credibility and auditability.
8. **What could become a premium feature (hypothesis only, unvalidated commercially)?**
   - Multi-asset portfolio exit-sensitivity monitoring, historical regime/volatility liquidity replays, cross-venue depth comparisons, RFQ counterparty concentration alerts, and programmatic API access. *(Commercial willingness to pay is completely unverified.)*
9. **Claims that MUST be avoided in marketing and UI:**
   - Do **NOT** claim *"guaranteed exit"*, *"realized slippage prediction"*, *"execution-verified"*, *"real-world fillability"*, *"AMM liquidity depth"* (when RFQ supplied the quote), *"Jupiter charges a 10 bps hidden fee"*, *"statistically proven"*, *"unique in the market"*, or *"0–100 exit safety score"*.
10. **What is the smallest honest MVP (MVP v0.1)?**
    - A **read-only, single-pair position exit-sensitivity inspector (CLI/JSON API + minimal diagnostic view)** for whitelisted Solana pairs (`JUP -> USDC`, `SOL -> USDC`, plus 1–2 thinner SPL pairs after Spike 02D) that runs a bounded read-only quote sweep, applies the 6-way route/maker classifier and hybrid-target exclusion rule, separates Population A/B and venue-switched targets, reports null-calibrated sensitivity with dispersion and explicit 8-dimension evidence quality, and attaches mandatory non-execution disclaimers. No wallet connection, no signing, no execution, no 0–100 score.

---

## 15. Investigation I — Technical Spike 02D Decision & Design

### 15.1 Decision: **YES — A Narrowly Scoped Technical Spike 02D Is Justified Before MVP v0.1 Implementation** **[Recommendation]**

**Why Existing Evidence Is Insufficient:**
Building MVP v0.1 directly from Spike 02B would encode three unresolved methodological flaws into product code:
1. **Unvalidated single-regime/single-asset generalization:** Only one pair (`JUP -> USDC`) has maker-stable data, and `100%` of its large-size (`125k–250k`) clean quotes routed to a single RFQ maker (`FkaLnX`). We have **zero** maker-stable evidence on a thinner SPL token where pure on-chain AMM (`metis`) routing persists at large sizes, and zero evidence on `SOL -> USDC` under the upgraded stability rules.
2. **Sample fragility & chained dependence:** Spike 02B's `8` chained sweeps yielded `n = 2–6` clean brackets per size and `18` dependent adjacent pairs — unable to reach even the `Limited evidence` tier (`n >= 8`, homogeneous or unchained). Moreover, the Sweep 4 hybrid-target leak must be verified fixed on live routing data.
3. **Unresolved `metis` 10 bps accounting convention:** We cannot responsibly document how `metis` vs. `jupiterz` quotes settle without checking read-only public mainnet transactions or official Jupiter settlement documentation.

### 15.2 Proposed Technical Spike 02D Specification (Design Only — Do Not Execute)

| Design Element | Proposed Spike 02D Specification |
|---|---|
| **Exact Research Question** | *Under the corrected 6-way route/maker classifier (excluding hybrid targets from pure AMM summaries) and unchained independent brackets, can EXITIQ consistently achieve `Limited evidence` (`n >= 8` clean brackets per size) across two distinct Solana liquidity tiers (`JUP -> USDC` and a thinner verified SPL token such as `BONK -> USDC` or `WIF -> USDC` selected by project lead), and does pure non-RFQ `metis` exhibit measurable size sensitivity when RFQ does not absorb large orders?* |
| **Primary Hypotheses** | **H1:** Unchained brackets (`R_pre -> T -> R_post` with distinct references per size or targeted 2-size + null-control sweeps) eliminate adjacent-bracket covariance while preserving `span <= 12,000 ms`. **H2:** Excluding `hybrid_aggregator_rfq` targets removes the `500 JUP`-style upward contamination observed in 02B. **H3:** On a thinner SPL token with lower RFQ coverage, pure `matched_non_rfq_metis` targets will persist at medium/large notional tiers (`\$5k–\$25k`), enabling true non-RFQ AMM sensitivity measurement. **H4 (Offline/Read-only RPC companion, optional):** Public confirmed Jupiter V2 swap transactions will clarify whether the `metis` `feeBps` gap appears in on-chain balance deltas. |
| **Required Data** | (1) Live unauthenticated Jupiter Swap V2 `/order` quotes across 2 pairs (each with a compact 3-tier ladder: Null Control `~\$10`, Mid `~\$5,000`, Large `~\$25,000`) to maximize independent sweeps within budget. (2) Verified on-chain token decimals & mints before execution. (3) Optional read-only inspection of `5–10` historical public Jupiter V2 transactions on Solana mainnet (only if authorized separately; zero wallet/signing). |
| **Experimental Design** | **Two independent sub-arms (`2D-A`: `JUP -> USDC` replication; `2D-B`: thinner SPL `-> USDC` generalization).** Compact unchained bracket design per sweep: `3` sizes (`Null`, `Mid`, `Large`) × `3` dedicated quotes (`R_pre`, `T`, `R_post`) = `9` requests/sweep (zero shared references between brackets!). `10` sweeps per pair spaced `3` minutes apart (`27–30` min per arm), randomized size order per sweep. |
| **Control Methodology** | Every sweep includes a dedicated unchained Null Control bracket (`T = R_size`), strict 6-way route/maker classification applied to `R_pre`, `T`, and `R_post`, hard exclusion of `hybrid_aggregator_rfq` from pure Pop A/B (logged in separate hybrid diagnostic bucket), `12,000 ms` span gate, `25.00 bps` drift gate, and strict separation of `matched_non_rfq_metis` vs. `target_router_switched` (never summarizing `jupiterz` targets under a "pure AMM" label). |
| **Sample-Size Rationale** | `10` independent sweeps per pair yields `10` completely independent brackets per size. Even under Spike 02B's `~35%` worst-case reference-instability exclusion rate, expected clean count is `n = 6–10` independent brackets per size — sufficient to test whether `Limited evidence` (`n >= 8`) is operationally achievable within a strict budget. |
| **Maximum Request Budget** | `9` reqs/sweep × `10` sweeps × `2` pairs = **`180` planned requests** (`90` per pair). Hard attempt ceiling: **`220` total HTTP attempts** across both arms (or `120` per arm if run in two separate single-pair sessions to stay strictly `<= 200` per session). Minimum `2,500 ms` sequential post-completion cooldown. |
| **API & Security Boundaries** | Strictly unauthenticated read-only `GET https://lite-api.jup.ag/swap/v2/order` (or verified public V2 endpoint); **zero** API keys/headers; **zero** `taker`; **zero** `/execute`; **zero** wallet connection, transaction construction, signing, or submission; strict `.strict()` request schema and response schema rejecting non-empty `transaction`. |
| **Abort Conditions** | (1) `3` consecutive HTTP `401`/`403`/`429`/`5xx` or network errors; (2) any non-empty `transaction` field in response; (3) hard HTTP attempt ceiling reached; (4) `> 60%` bracket exclusion rate across first `4` sweeps of an arm; (5) unexpected `inputMint`/`outputMint` mismatch. All collected raw observations preserved on abort. |
| **Success & Failure Criteria** | **Success:** `>= 95%` HTTP `200`, `0` schema/security violations, `0` hybrid-target leaks into pure populations, `>= 8` clean independent brackets on at least one non-null size in at least one arm, and clean separation of `matched_non_rfq_metis` vs. `target_router_switched` curves. **Failure (informative):** If router/maker churn still drives `> 50%` exclusions on unchained brackets or `0` pure AMM targets appear on the thinner SPL token, EXITIQ must pivot MVP v0.1 to an **effective meta-routed exit-sensitivity** model (explicitly benchmarking total router output) rather than venue-isolated AMM sensitivity. |
| **Expected Deliverables** | `reports/TECHNICAL_SPIKE_02D_DESIGN.md`, deterministic schema/classifier upgrade + unit tests (`tests/spike02d.test.ts`), isolated datasets `data/spike02d_*`, and `reports/TECHNICAL_SPIKE_02D_LIVE_RESULTS.md`. *(Do NOT implement or run without explicit project-lead authorization.)* |

---

## 16. Risks, Unknowns & Limitations

| Risk / Unknown | Severity | Current Status & Mitigation |
|---|---|---|
| **Unauthenticated Jupiter API deprecation / rate-limit tightening** | High | Pyth Hermes already moved behind `HTTP 401` Bearer auth during 02B preflight. Jupiter V2 public access could tighten at any time; MVP must isolate provider adapters and track HTTP `429`/`401` cleanly. |
| **Single-maker RFQ withdrawal during volatility** | High | `FkaLnX` supplied `91.7%` of `50k–250k JUP` quotes. Private market makers routinely widen spreads or halt quoting during selloffs; calm-market sensitivity will understate stressed exit cost. |
| **Venue-switching mislabeling** | High | Confirmed in Spike 02B: labeling `same_router_non_rfq` as "non-RFQ Metis sensitivity" hid that `72%` of targets were `jupiterz`. Fixed in the MVP v0.1 Evidence Spec by stratifying both reference *and* target venue classes. |
| **Unverified `metis` 10 bps accounting settlement** | Medium | Exact arithmetic is verified (`80/80`), but actual fee deduction remains unproven. Mitigate with neutral wording until verified against public on-chain transactions or official Jupiter specs. |
| **Zero execution / MEV / transaction-failure visibility** | High | Quote-only infrastructure cannot observe slippage tolerance breaches, failed landing, or sandwiching. Hard-code `UNVERIFIED_QUOTE_ONLY` across all MVP v0.1 outputs. |
| **Unvalidated user demand / willingness to pay** | High | Technical feasibility of quote-sensitivity diagnostics does not prove traders will use or pay for them; keep MVP v0.1 minimal and open-spec until validated. |

---

## 17. Final Recommendation **[Recommendation]**

1. **Adopt the epistemic discipline defined in [EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md](./EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md)** — separating quote observations, position-size sensitivity, routing stability, market context, 8-dimension evidence quality, and unverified execution outcomes, with **no 0–100 risk score**.
2. **Fix the two methodological defects found in Spike 02C before writing any MVP code:**
   - Upgrade from the 5-way classifier to the **6-way classifier** that explicitly tags `hybrid_aggregator_rfq` and excludes hybrid/unidentifiable **targets** (not just references) from pure Population A/B summaries.
   - Stop labeling Population B as "non-RFQ Metis sensitivity" when targets switch to `jupiterz`; explicitly report **`effective_meta_routed_sensitivity` (cross-venue)** separately from **`venue_matched_sensitivity` (`matched_non_rfq_metis` or `matched_rfq_same_maker`)**.
3. **Approve and execute the narrowly scoped Technical Spike 02D** (unchained brackets across `JUP -> USDC` + one thinner SPL pair, plus optional read-only public transaction check of `metis` `feeBps` settlement) **before** starting MVP v0.1 implementation or Spike 03.
4. **Defer all execution, wallet-connection, multi-division, and commercial-monetization builds** until Spike 02D demonstrates repeatable `Limited evidence` quality across more than one asset tier.
