# EXITIQ — Technical Spike 02D: Experimental Design
## Independent Bracket Validation & Cross-Asset Robustness

**Project:** EXITIQ  
**Phase:** Technical Spike 02D (Design Specification Only — NOT Authorized for Live Execution)  
**Date:** 2026-12-05  
**Mode:** Strictly offline experimental design (zero live HTTP calls, zero code implementation, zero modifications to existing datasets/reports)  
**Companion Documents:**
- [JUPITER_FEE_ACCOUNTING_DOCUMENTATION_REVIEW.md](./JUPITER_FEE_ACCOUNTING_DOCUMENTATION_REVIEW.md)
- [TECHNICAL_SPIKE_02D_PREFLIGHT.md](./TECHNICAL_SPIKE_02D_PREFLIGHT.md)
- [TECHNICAL_SPIKE_02D_DECISION_RECORD.md](./TECHNICAL_SPIKE_02D_DECISION_RECORD.md)

---

## 1. Research Objectives & Questions

### 1.1 Main Research Question
> **Does position-size quote sensitivity remain observable when reference brackets are independent, routing classifications are strict, and multiple Solana asset pairs are studied separately?**

### 1.2 Secondary Questions
1. Can we obtain enough clean, strictly venue-matched non-RFQ (`same_router_non_rfq`) observations under default Jupiter Swap V2 meta-routing?
2. Does maker-stable RFQ sensitivity (`rfq_maker_stable`) behave differently from strictly matched non-RFQ aggregator sensitivity (`same_router_non_rfq`)?
3. Does the position-size sensitivity signal persist across two distinct Solana SPL asset pairs (`JUP -> USDC` and a thinner SPL token `RAY -> USDC`)?
4. How much measurement uncertainty and sample attrition remains after strict 6-way exclusions?
5. Does the experiment produce actionable, honest evidence for EXITIQ's proposed MVP v0.1 ([EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md](./EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md))?

### 1.3 Scope Boundary
This experiment measures **read-only provider quote behavior only**. It makes **zero** claims regarding on-chain execution quality, fillability, MEV protection, transaction landing, or realized settlement slippage.

---

## 2. Explicit Falsifiable Hypotheses

We do **not** assume prior findings from Spike 02B will replicate or survive stricter controls. Each hypothesis below is explicitly falsifiable:

- **H1 (Unchained Bracket Integrity):** Dedicated unchained brackets (`R_pre -> T -> R_post` with zero reference reuse) eliminate adjacent-bracket error covariance while keeping clean bracket spans `<= 12,000 ms` under the `>= 2,500 ms` sequential post-completion cooldown.
- **H2 (Strict Hybrid Quarantine):** Quarantining `hybrid_or_unidentifiable` quotes on **all three legs** (`R_pre`, `T`, `R_post`) prevents the Spike 02B Sweep 4 `500 JUP` (`+10.16 bps`, `100% JupiterRfqV2`) contamination pattern from entering pure non-RFQ summaries.
- **H3 (JUP -> USDC Routing Reality Check):** On `JUP -> USDC`, strict 3-leg 6-way classification will sharply separate venue-matched quotes from cross-venue transitions. Because historical 02B retrofitting shows **`0 / 16`** strict 3-leg matches at `125k–250k JUP` (due to `metis`/`5g1mPD` references vs. `jupiterz:FkaLnX` targets), Arm 1 explicitly tests whether `250,000 JUP` produces *any* strict 3-leg `same_router_non_rfq` or `rfq_maker_stable` brackets — or whether large `JUP` exits are structurally cross-venue under default meta-routing.
- **H4 (Cross-Asset Non-RFQ Persistence on Thinner SPL Pair):** On `RAY -> USDC` (Arm 2, a thinner native-AMM SPL DeFi token observed `21` times in Spike 02B `routePlan` hops), pure `same_router_non_rfq` (`metis` across all 3 legs) will occur at higher rates at intermediate (`~\$10.5k`) and large (`~\$52.4k`) notional tiers than on `JUP -> USDC`, allowing direct observation of pure non-RFQ position-size sensitivity relative to null-control baseline variation.
- **H5 (Null-Control Separation):** Where clean brackets exist at the large tier (`~\$45k–\$52k`), observed negative sensitivity will exceed the pair's same-session null-control range (`min` to `max`). If it does not, the null hypothesis of baseline quote noise dominance is not rejected.

---

## 3. Experimental Methodology

1. **Read-Only Quote Collection:** Sequential `GET` requests to Jupiter Swap API V2 `/swap/v2/order` (unauthenticated, default meta-routing only, no `taker`, no `/execute`, no Pyth/RPC).
2. **Two Separate Single-Pair Arms (Analyzed Independently — Never Pooled):**
   - **Arm 1 (`2D-JUP`):** `JUP -> USDC` (replication & strict 6-way test against Spike 02B).
   - **Arm 2 (`2D-RAY`):** `RAY -> USDC` (preferred second asset; cross-asset generalization on a thinner SPL token). *(Backup: `JitoSOL -> USDC` if project lead elects an LST pair instead.)*
3. **Strict Non-Chained Brackets:** Every tier in every sweep receives its own dedicated `(R_pre, T, R_post)` triplet. Zero reference quotes are shared across tiers or brackets.
4. **Neutral Accounting Preservation:** Top-level `outAmount` is preserved verbatim without modification. Any difference between terminal `routePlan` outputs and `outAmount` is logged neutrally via `inspectQuoteAccounting()` with the verbatim statement: *"Observed quote accounting difference. Settlement interpretation not independently verified."* (See [JUPITER_FEE_ACCOUNTING_DOCUMENTATION_REVIEW.md](./JUPITER_FEE_ACCOUNTING_DOCUMENTATION_REVIEW.md).)

---

## 4. Independent Bracket Structure

### 4.1 Triplet Architecture & Zero-Reuse Invariant
Each bracket $b = (\text{sweep\_index}, \text{bracket\_index})$ consists of exactly three dedicated, consecutive sequential quote requests:
$$R_{\text{pre}}^{(b)} \longrightarrow T^{(b)} \longrightarrow R_{\text{post}}^{(b)}$$

**Strict Invariants (enforced by schema & tests):**
- **Same Configuration:** All three quotes share identical `inputMint`, `outputMint`, direction (`ExactIn`), provider endpoint, and unauthenticated default meta-routing mode.
- **Same Reference Size:** `R_pre.input_amount_base_units === R_post.input_amount_base_units === pair.reference_amount_base_units`.
- **Zero Reference Reuse:** Every `observation_id` in the entire run may appear in **at most one** bracket and **at most one** role (`ref_pre`, `target`, or `ref_post`). Set intersection across all brackets' `{ref_pre_observation_id, target_observation_id, ref_post_observation_id}` MUST be empty.
- **Per-Sweep Structure (`3` tiers × `3` quotes = `9` requests/sweep):**
  ```
  Bracket 0: [R_pre_0, T_tierA, R_post_0]   (seq 0, 1, 2)
  Bracket 1: [R_pre_1, T_tierB, R_post_1]   (seq 3, 4, 5)
  Bracket 2: [R_pre_2, T_tierC, R_post_2]   (seq 6, 7, 8)
  ```
  Notice there is NO chaining between `R_post_0` (seq 2) and `R_pre_1` (seq 3).

### 4.2 Deterministic Randomization & Seeding
- **PRNG:** Existing 32-bit deterministic `Mulberry32` + Fisher-Yates `shuffleDeterministic()` ([spike02a-sensitivity.ts](../src/experiments/spike02a-sensitivity.ts#L136-L159)).
- **Reproducible Seeds:**
  - Arm 1 (`2D-JUP`): `baseSeed = 20260204`; sweep $s \in \{0..9\}$ permutes `[tier_null, tier_mid, tier_large]` using `seed = (baseSeed + s * 1009) >>> 0`.
  - Arm 2 (`2D-RAY`): `baseSeed = 20260205`; sweep $s \in \{0..9\}$ uses `seed = (baseSeed + s * 1009) >>> 0`.
- **Purpose:** Randomizing tier order per sweep prevents systematic time-of-sweep ordering bias (e.g., always quoting the large tier last in a sweep).

### 4.3 Timing, Cooldown, Span, Drift, Retry & Incomplete Handling
- **Sequential Post-Completion Cooldown:** Minimum **`2,500 ms`** between HTTP completion of request $k$ and start of request $k+1$, enforced by `SequentialRateLimiter`'s monotonic re-checking wait loop ([rate-limit.ts](../src/utils/rate-limit.ts#L156-L269)).
- **Expected Bracket Span:** With median Jupiter V2 latency `~351 ms` (p95 `1,567 ms` in Spike 02B) and `2 × 2,500 ms` post-completion cooldowns inside a triplet, clean bracket spans `t_post - t_pre` are expected around `5,400 – 7,500 ms` — comfortably below the **`12,000 ms` maximum bracket span gate** (matching Spike 02B, where max clean span was `7,253 ms`).
- **Diagnostic `alpha_skew_flag`:** Flag `true` when $\alpha = (t_{\text{target}} - t_{\text{pre}}) / (t_{\text{post}} - t_{\text{pre}}) < 0.35$ or $> 0.65$; diagnostic only, never adjusts quote math.
- **Reference Drift Gate:** $|(R_{\text{post}} - R_{\text{pre}}) / R_{\text{pre}}| \times 10{,}000 \le 25.00\text{ bps}$ (exact `BigInt`, `2500n` hundredths of a bps).
- **Bounded Retry Policy:** Maximum **`1` retry** (`maxRetries: 1`) **only** for transient HTTP statuses (`408, 429, 500, 502, 503, 504`) or network timeout, subject strictly to the global atomic HTTP attempt budget and respecting `Retry-After` floored at `2,500 ms`. Zero retries on `400/401/403/404` or schema errors. Note: if a retry causes `bracket_span_ms > 12,000 ms`, the bracket is preserved as raw data and gated out as `degraded_span`.
- **Incomplete Bracket Handling:** If any of `R_pre`, `T`, or `R_post` fails HTTP `200`, fails Zod validation, or lacks valid positive `outAmount` or monotonic timestamps, the bracket is classified `unknown_or_incomplete`, `bracketed_sensitivity_bps = null`, zero interpolation is performed, and all raw observations are retained.

---

## 5. Position Tiers (Three Tiers Per Pair)

Equal token quantities across assets are **not** comparable. Tiers are aligned by approximate USD notional using **strictly repository-observed empirical rates from `2026-12-05`** (zero live market-data API calls) while specifying exact `BigInt` base-unit inputs, maintaining an identical **`1 : 1,000 : 5,000`** tier ratio across both pairs:

### 5.1 Arm 1: `JUP -> USDC`
- **Mint & Decimals:** `JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN` (`6` decimals) $\to$ `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (`6` decimals).
- **Repo-Observed Rate (`data/spike02b_quotes.json`, `2026-12-05`):** Median `50 JUP` ref rate = `0.182682 USDC/JUP` (range `0.181722 – 0.183136`).
- **Evaluation of Historical Tiers (`50 / 50,000 / 250,000 JUP`):** **Retained — strongly justified.** In Spike 02B, `500` and `5,000 JUP` were statistically indistinguishable from `50 JUP` null-control noise, whereas `50,000 JUP` (`-7.44 bps`) marked the onset of separation and `250,000 JUP` (`-24.42 bps`) showed the clearest large-position effect. Dropping `500`, `5,000`, and `125,000 JUP` concentrates the entire request budget on maximizing independent sweep counts across the three most informative tiers.

| Tier | Role | Human Amount | Exact Base Units (`BigInt`, 6 dec) | Ratio to Ref | Approx. Notional (at `0.1827 USDC/JUP`) |
|---|---|---:|---:|---:|---:|
| Tier 0 | Null / Reference Control | `50 JUP` | `"50000000"` | `1×` | `~\$9.13` |
| Tier 1 | Intermediate Position | `50,000 JUP` | `"50000000000"` | `1,000×` | `~\$9,134` |
| Tier 2 | Large Position | `250,000 JUP` | `"250000000000"` | `5,000×` | `~\$45,671` |

### 5.2 Arm 2 (Preferred): `RAY -> USDC`
- **Mint & Decimals:** `4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R` (`6` decimals) $\to$ `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (`6` decimals).
- **Repo-Observed Rate (`data/spike02b_quotes.json` `routePlan` hops, `n = 10`, `2026-12-05`):** Median `1.0472 USDC/RAY` (range `1.0460 – 1.0486`).

| Tier | Role | Human Amount | Exact Base Units (`BigInt`, 6 dec) | Ratio to Ref | Approx. Notional (at `1.0472 USDC/RAY`) |
|---|---|---:|---:|---:|---:|
| Tier 0 | Null / Reference Control | `10 RAY` | `"10000000"` | `1×` | `~\$10.47` |
| Tier 1 | Intermediate Position | `10,000 RAY` | `"10000000000"` | `1,000×` | `~\$10,472` |
| Tier 2 | Large Position | `50,000 RAY` | `"50000000000"` | `5,000×` | `~\$52,360` |

*(Alternative exact-notional large tier option: `45,000 RAY` = `"45000000000"` ≈ `\$47,124`. `50,000 RAY` is recommended to preserve the exact `1 : 1,000 : 5,000` multiplicative symmetry with `JUP`.)*

---

## 6. Candidate Second Asset Pair Shortlist (Investigation F)

Three Solana SPL candidates were evaluated strictly offline using primary issuer documentation and existing repository evidence:

| Candidate | Mint Address | Decimals | Verification Status & Primary Source | Existing Repo Evidence (`data/*`) | Proposed Ladder (Base Units) | Verdict |
|---|---|---:|---|---|---|---|
| **1. RAY (Raydium)** | `4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R` | `6` | **VERIFIED (Primary Official Docs)** — `docs.raydium.io` (retrieved 2026-12-05; max supply `555M`, mint authority revoked). | **Strong:** Appeared **`21` times** in live Spike 02B `routePlan` hops including direct `RAY -> USDC` `Raydium CLMM` legs (median `1.0472 USDC/RAY`). | `10` (`10000000`), `10,000` (`10000000000`), `50,000` (`50000000000`) | **PREFERRED** |
| **2. JitoSOL (Jito Staked SOL)** | `J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn` | `9` | **VERIFIED (Primary Official Docs)** — `docs.jito.network` (retrieved 2026-12-05; stake pool `Jito4APy...`, SPL Token Program). | **Present:** Appeared **`2` times** in live Spike 02B `routePlan` hops (`Meteora DLMM` / `Manifest`), `1.3139 SOL/JitoSOL` (`~\$71.05` at Spike 02A median `54.08 USDC/SOL`). | `0.15` (`150000000`), `150` (`150000000000`), `700` (`700000000000`) | **BACKUP** |
| **3. ORCA (Orca)** | `orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE` | `6` *(secondary only)* | **`UNVERIFIED`** — Offline search returned only third-party pages (`cherry.fun`, `securities.io`), NOT first-party `docs.orca.so` primary mint table. | **None (`0` repo observations)** — no offline empirical price to ground notional tiers without external market API. | *Not defined (unverified)* | **REJECTED / DO NOT APPROVE** |

**Selection Rationale:**
- **Why `RAY -> USDC` is Preferred:** (1) Verified by both primary issuer docs AND `21` live repo `routePlan` appearances; (2) genuine non-LST DeFi SPL token thinner than SOL and JUP with native on-chain `Raydium CLMM` / `Meteora` / `Whirlpool` AMM liquidity, giving a realistic chance of observing clean 3-leg `same_router_non_rfq` alongside potential RFQ quoting; (3) shares `6` decimals and Jupiter's `10 bps` general-pair fee tier with `JUP -> USDC`, avoiding fee-tier confounding; (4) zero ticker ambiguity. *Risks:* Price could move between `2026-12-05` and live execution, shifting exact USD notionals slightly; RFQ makers might still absorb large `RAY` quotes (which would itself be an informative result).
- **Why `JitoSOL -> USDC` is Backup (not Preferred):** Verified via primary Jito docs and repo data, and tests `9 -> 6` decimal math + Jupiter's `5 bps` LST-to-stablecoin fee tier — **but** because JitoSOL is a SOL-pegged LST that routes smoothly through deep `JitoSOL -> SOL -> USDC` liquidity, it is less representative of thinner standalone SPL tokens.

---

## 7. Six-Way Strict Routing Classification & Output Populations (Investigation G)

Top-level router equality (`ref_pre.router === ref_post.router`) **NEVER** proves stability. Every individual observation (`R_pre`, `T`, `R_post`) is first positively classified without inferring missing fields:
- `confirmed_non_rfq(router)`: `http_status === 200`, valid positive `outAmount`, `swapType === "aggregator"`, non-empty `routePlan`, AND zero `routePlan` legs with label/ammKey matching `JupiterRfqV2` or any RFQ venue.
- `confirmed_rfq(router, maker)`: `http_status === 200`, valid positive `outAmount`, `swapType === "rfq"`, AND valid Base58 `maker` (`32–44` chars).
- `hybrid_or_unidentifiable_leg`: `swapType === "aggregator+rfq"`, OR `swapType === "aggregator"` containing an embedded `JupiterRfqV2`/RFQ leg, OR missing/unrecognized `swapType`, OR aggregator with empty `routePlan`, OR RFQ with missing/invalid `maker`.
- `incomplete_leg`: HTTP error, timeout, schema failure, missing `outAmount`, or missing/non-monotonic timestamp.

### 7.1 Exact 6-Way Bracket Classification Across All Three Legs `(R_pre, T, R_post)`

| # | Bracket Class | Exact Inclusion Rule Across All 3 Legs | Eligible for Strict Sensitivity Interpolation? | Output Population |
|---|---|---|---|---|
| **1** | **`same_router_non_rfq`** | All 3 legs are `confirmed_non_rfq`, all 3 have identical `router`, monotonic timestamps, `span <= 12,000 ms`, `|ref_drift| <= 25.00 bps`. | **YES** (Strict Primary) | **Matched non-RFQ** |
| **2** | **`rfq_maker_stable`** | All 3 legs are `confirmed_rfq`, all 3 have identical `router` AND identical Base58 `maker`, monotonic timestamps, `span <= 12,000 ms`, `|ref_drift| <= 25.00 bps`. | **YES** (Strict Primary — stratified per `maker`, NEVER pooled across makers) | **Maker-stable RFQ** |
| **3** | **`rfq_maker_changed`** | All 3 legs are `confirmed_rfq` on identical `router`, but at least one leg has a different identifiable `maker`. Sub-tagged: `ref_maker_changed` (no interpolation) vs. `ref_maker_stable__target_maker_changed` (diagnostic only, never pooled with Class 2). | **NO** (Strict) / Diagnostic sub-tag only when `R_pre.maker === R_post.maker` | **Router or maker changed** |
| **4** | **`router_changed`** | All 3 legs are complete & identifiable (`confirmed_non_rfq` or `confirmed_rfq`), but `!(R_pre.router === T.router && T.router === R_post.router)`. Sub-tagged: `ref_router_changed` (no interpolation) vs. `ref_stable__target_router_changed` (e.g., `metis` refs + `jupiterz:FkaLnX` target — tracked in a separate diagnostic bucket, NEVER pooled with Class 1 or Class 2). | **NO** (Strict) / Diagnostic sub-tag only when `(R_pre, R_post)` is reference-stable | **Router or maker changed** |
| **5** | **`hybrid_or_unidentifiable`** | Any of `R_pre`, `T`, or `R_post` is `hybrid_or_unidentifiable_leg` (including `aggregator+rfq` on target OR reference). | **NO** (Hard quarantine; raw adjacent deltas only) | **Hybrid/unidentifiable** |
| **6** | **`unknown_or_incomplete`** | Any leg is `incomplete_leg`, OR non-monotonic timestamps, OR valid-route bracket violating `span > 12,000 ms` or `|ref_drift| > 25.00 bps` (tagged with exact failure reason `degraded_span` / `high_drift` / `incomplete_quote`). | **NO** (Hard exclude) | **Incomplete / Gate-Failed** |

### 7.2 Historical 02B Retrofit Check (Why This Distinction Is Crucial)
Applying this exact 3-leg 6-way classifier offline to historical Spike 02B (`48` `JUP -> USDC` brackets) yields:
- `same_router_non_rfq`: **`6 / 48` (`12.5%`)** (`4` at 50 JUP, `0` at 500, `1` at 5k, `1` at 50k, **`0` at 125k**, **`0` at 250k**)
- `rfq_maker_stable`: **`3 / 48` (`6.25%`)** (`2` at 50 JUP, `1` at 500, **`0` at 5k/50k/125k/250k**)
- `rfq_maker_changed`: **`2 / 48` (`4.17%`)** (both `ref_maker_stable__target_maker_changed` at `125k`/`250k`: `5g1mPD -> FkaLnX`)
- `router_changed`: **`28 / 48` (`58.33%`)** (`10` ref-unstable + `18` `ref_stable__target_router_changed`, including `11/11` clean 02B brackets at `125k` and `250k`)
- `hybrid_or_unidentifiable`: **`9 / 48` (`18.75%`)** (including Sweep 4 `500 JUP` hybrid target, now properly quarantined!)
- `unknown_or_incomplete`: **`0 / 48` (`0.0%`)**

**Design Implication:** Requiring strict 3-leg matching makes pure venue attribution 100% honest, **and** keeping the sub-tagged `ref_stable__target_router_changed` diagnostic bucket separate ensures we simultaneously observe Jupiter's cross-venue meta-routed exit sensitivity without EVER mislabeling it as pure non-RFQ AMM depth.

---

## 8. Sample Design & Operational Assessment (Investigation D)

### 8.1 Proposed Schedule
- **Sweeps per asset pair:** `10` independent sweeps.
- **Tiers per sweep:** `3` (`Null`, `Intermediate`, `Large`), randomized deterministically per sweep.
- **Requests per bracket:** `3` (`R_pre`, `T`, `R_post`, zero reuse).
- **Requests per sweep:** `9` planned requests (`~26–30 s` active sweep duration at `2,500 ms` cooldown + `~350 ms` median latency).
- **Inter-sweep delay:** **`180,000 ms` (`3 minutes`)** between completion of sweep $s$ and start of sweep $s+1$ (reduces short-term autocorrelation while keeping session duration manageable).
- **Planned requests per pair:** `90` planned requests (`10` independent brackets per tier).
- **Candidate pairs:** `2` (`JUP -> USDC` + `RAY -> USDC`), executed in **two separate sequential arms** (or separate runs) so failure/abort in one pair does not corrupt the other.
- **Total planned requests:** **`180`** across both pairs before retries.
- **Estimated wall-clock runtime:** `~31–33 minutes` per pair (`9 × 3 min` pauses = `27 min` + `10 × ~28 s` active ≈ `31.7 min`); maximum runtime cap `45 minutes` per pair (`90 minutes` combined).

### 8.2 Critical Statistical Appropriateness Evaluation
- **Is `n = 10` automatically sufficient for strong confidence? NO.** Ten independent brackets per tier is **exploratory-to-limited**, NOT strong statistical proof. Even with `10 / 10` clean brackets, nonparametric uncertainty bounds remain wide, and all `10` sweeps fall within one ~32-minute market session (single volatility regime).
- **Minimum Analyzable Sample:**
  - `n_clean < 3` in a stratum: **`Insufficient evidence`** (report raw individual values only; suppress headline median claim).
  - `3 <= n_clean <= 7`: **`Exploratory evidence`** (directional only; show every individual sweep value).
  - `n_clean >= 8` (unchained, homogeneous venue, with `n_null >= 6`): reaches EXITIQ's **`Limited evidence`** tier (still observational, non-execution).
- **Strict-Filtering Attrition Risk:** Based on the Spike 02B retrofit above, strict 3-leg matching on `JUP -> USDC` at `250,000 JUP` may yield `0–2` `same_router_non_rfq` brackets and `0–2` `rfq_maker_stable` brackets (while yielding `5–8` `ref_stable__target_router_changed` diagnostic brackets). **We explicitly do NOT inflate the request ceiling to "chase" clean brackets.** Low yield under strict 3-leg rules is itself a critical empirical finding about Jupiter meta-routing.

---

## 9. Exact Calculations & Analysis Suite (Investigation H)

Verified verbatim against `computeExactBracketSensitivity()` in [spike02a.schema.ts](../src/schemas/spike02a.schema.ts#L398-L483):

1. **Exact Base-Unit Normalization (Zero Floating-Point Math):**
   - Implied rate (output token per `1` input token, `6` decimal places via `BigInt`):
     $$\text{implied\_rate} = \text{roundHalfAwayFromZero}_{6\text{dp}}\!\left(\frac{\text{outBaseUnits} \times 10^{\text{inDec}}}{\text{inBaseUnits} \times 10^{\text{outDec}}}\right)$$
   - Note that for both `JUP -> USDC` (`6 -> 6`) and `RAY -> USDC` (`6 -> 6`), $10^{\text{inDec}} / 10^{\text{outDec}} = 1$, while for backup `JitoSOL -> USDC` (`9 -> 6`), $10^9 / 10^6 = 10^3$ is handled strictly in `BigInt`.
2. **Midpoint Timestamps & Exact Linear Time Interpolation:**
   - $t_i = \lfloor (\text{start\_ms}_i + \text{recv\_ms}_i) / 2 \rfloor$, requiring strict $t_{\text{pre}} < t_{\text{target}} < t_{\text{post}}$.
   - $w_1 = t_{\text{post}} - t_{\text{target}}$, $w_2 = t_{\text{target}} - t_{\text{pre}}$, $W = w_1 + w_2$, $\text{interpRefOutScaled} = w_1 \cdot R_{\text{pre}} + w_2 \cdot R_{\text{post}}$.
3. **Exact `BigInt` Bracketed Sensitivity (`bps`):**
   $$\text{sensitivity\_bps} = \text{roundHalfAwayFromZero}_{2\text{dp}}\!\left(\frac{(T_{\text{out}} \cdot W \cdot R_{\text{size}} - T_{\text{in}} \cdot \text{interpRefOutScaled}) \times 10{,}000}{T_{\text{in}} \cdot \text{interpRefOutScaled}}\right)$$
   - **Sign Convention:** Negative `bps` = target receives **less** output USDC per input token than interpolated reference (adverse exit sensitivity); Positive `bps` = target receives **more** output per input than reference.
   - **Rounding Method:** Exact rational `BigInt` half-away-from-zero (`divideBigIntHalfUp`) to `2` decimal places (`0.01 bps`).
4. **Invalid / Non-Interpolated Conditions:** Never interpolate when any leg is incomplete, timestamps are non-monotonic, `R_pre` or `R_post` is hybrid/unidentifiable, `R_pre.router !== R_post.router`, or `R_pre.maker !== R_post.maker` (for RFQ).
5. **Descriptive Analysis for Non-Strict Brackets:**
   - Excluded brackets preserve non-interpolated `raw_target_vs_ref_pre_bps` and `raw_target_vs_ref_post_bps` purely for selection-bias auditing.
   - Reference-stable target-switched brackets (`ref_stable__target_router_changed`, `ref_maker_stable__target_maker_changed`) may compute bracketed sensitivity **strictly inside their own separate diagnostic population**, never pooled into `same_router_non_rfq` or `rfq_maker_stable`.
6. **Required Statistical Outputs (No Formal Significance Claims):**
   - Median, IQR (`P75 - P25` via exact `BigInt` R-7), MAD, Min, Max, `n_clean`, `n_excluded` by reason, full per-sweep table, null-control baseline range, leave-one-sweep-out (LOSO) median range, and exploratory percentile intervals (only when `n >= 5`, explicitly labeled *exploratory descriptive only*). Zero `p`-values or *"statistically significant"* claims.

---

## 10. Statistical Limitations

1. **Single-window temporal clustering:** Each `~32`-minute arm captures one calm or active market slice; results cannot generalize to crash/liquidation regimes.
2. **Bounded sample size (`n <= 10` per tier):** Even with `100%` clean survival, dispersion estimates (`IQR`, `MAD`) have substantial sampling noise.
3. **Router/maker selection bias:** Default meta-routing chooses whichever venue quotes highest output at moment $t$; conditioning on a single venue (`same_router_non_rfq`) conditions on the market states where AMMs beat RFQ. Selection-bias checks against excluded brackets remain mandatory.
4. **No independent external price oracle:** Without Pyth (blocked by `HTTP 401`) or Solana RPC pool snapshots, all measurements remain internal to Jupiter's quote engine.

---

## 11. Request Budget & Retry Ceiling (Atomic & Enforceable)

| Parameter | Arm 1 (`2D-JUP`) | Arm 2 (`2D-RAY`) | Combined Ceiling |
|---|---:|---:|---:|
| Planned requests | `90` | `90` | **`180`** |
| Retry policy | Max `1` retry on transient HTTP (`408/429/5xx`)/timeout only | Max `1` retry on transient HTTP/timeout only | Bounded |
| Retry budget reserve | Max `10` extra attempts | Max `10` extra attempts | Max `20` extra attempts |
| **Hard HTTP Attempt Ceiling (incl. retries)** | **`100` attempts** | **`100` attempts** | **`200` total HTTP attempts** |
| Minimum post-completion cooldown | `2,500 ms` | `2,500 ms` | `2,500 ms` |
| Inter-sweep delay | `180,000 ms` (`3 min`) | `180,000 ms` (`3 min`) | `180,000 ms` (`3 min`) |
| Max wall-clock runtime per arm | `45 min` | `45 min` | `90 min` |

**Atomic Budget Invariant:** A single monotonic counter increments **before** every `fetch()` call (initial attempt or retry). If `attemptsUsed >= hardMaxHttpAttempts`, the runner MUST fail closed immediately and skip any remaining requests. The `200`-attempt combined ceiling is conservative, matches prior Spike 02A/02B governance, and **cannot** be exceeded or expanded to compensate for routing instability.

---

## 12. Abort Conditions & Early-Stop Policy

An arm MUST abort safely (preserving all collected raw observations and partial brackets to disk) if **any** condition triggers:

1. **Hard Budget Reached:** `attemptsUsed >= 100` (per arm) or `200` (combined).
2. **Security Invariant Breach (Immediate):** Any response containing a non-empty `transaction` field, any attempt to query a non-allowlisted host/path, or any detected `taker`/authorization header.
3. **Auth / Rate-Limit Block:** Any HTTP `401` or `403`, OR `3` consecutive HTTP `429`/`5xx`/network errors, OR `>= 5` total HTTP `429` responses in an arm.
4. **Mint / Pair Integrity Failure:** Any HTTP `200` quote whose returned `inputMint` or `outputMint` mismatches the requested pair.
5. **Runtime Ceiling:** Arm elapsed wall-clock time exceeds `45 minutes`.
6. **Early-Stop Quality Gate (Operational Efficiency):** After `5` completed sweeps (`45` planned requests) in an arm, if `> 80%` of brackets (`>= 13 / 15`) are `unknown_or_incomplete` or `hybrid_or_unidentifiable` (indicating broken data/schema rather than informative router switching), abort the arm early to avoid wasting requests. *(Note: high `router_changed` rate alone is NOT an abort trigger unless incomplete/unidentifiable, because quantifying router switching is a core research question.)*

---

## 13. Security & Operational Boundaries (Investigation J)

Any future Spike 02D runner (only if separately authorized) MUST enforce fail-closed guardrails:

- **HTTP Method & Destination Allowlist:** `GET` only; HTTPS only; strict destination hostname allowlist (`api.jup.ag` or explicitly approved `lite-api.jup.ag`) AND strict pathname `=== "/swap/v2/order"` (rejecting `/execute`, `/build`, `/submit`, or any other path).
- **Parameter Allowlist:** Strictly `{inputMint, outputMint, amount}` validated by `.strict()` Zod schema; explicitly rejects `taker`, `userPublicKey`, wallet addresses, or unknown keys.
- **Zero Credentials:** No API keys unless separately authorized; zero `Authorization` or `x-api-key` headers sent; secret-redaction filter active on all error/log output.
- **Zero Execution Stack:** Zero wallet SDKs, zero transaction deserialization/signing/submission, zero Solana RPC calls, zero Pyth calls, zero provider fallbacks.
- **Response Guards:** Reject any non-empty `transaction` field; enforce `1 MiB` max response byte limit and `10,000 ms` per-attempt timeout.
- **Storage Isolation:** Output paths strictly restricted to `data/spike02d_*` and `reports/TECHNICAL_SPIKE_02D_*`; fail-closed write guard forbidding overwrite of any Spike 01, 01.1, 02A, 02B, or 02C files.

---

## 14. Success & Failure Criteria

| Outcome | Objective Criteria |
|---|---|
| **Technical Success** | `>= 95%` HTTP `200`, `0` security/schema violations, `0` reference reuse across brackets, `0` hybrid quotes leaking into `same_router_non_rfq` or `rfq_maker_stable`, atomic budget `<= 100` attempts/arm (`<= 200` combined). |
| **Strong Scientific Confirmation** | On `RAY -> USDC` (and/or `JUP -> USDC`), at least one non-null tier reaches `n_clean >= 8` strict 3-leg `same_router_non_rfq` (or `rfq_maker_stable`) brackets with large-tier sensitivity clearly separated below the null-control range. |
| **Informative Negative / Pivot Result** | Technical execution succeeds cleanly, **but** strict 3-leg matching yields `< 3` large-size `same_router_non_rfq` brackets on *both* `JUP` and `RAY` due to pervasive RFQ target switching or hybrid routing. **Decision impact:** Confirms EXITIQ MVP v0.1 must center on **reference-stable cross-venue meta-routed exit sensitivity** (explicitly documenting venue transitions) rather than assuming pure on-chain AMM isolation under default Jupiter meta-routing. |
| **Operational Failure** | Auth block (`HTTP 401/403`), sustained `HTTP 429` throttling, or `> 50%` `unknown_or_incomplete` quotes → stop safely and reassess unauthenticated Jupiter V2 viability. |

---

## 15. Expected Output Files (Future Live Run Only — Not Created Now)

If separately authorized and implemented in a future phase:
- `data/spike02d_jup_quotes.json` & `data/spike02d_jup_quotes.csv`
- `data/spike02d_jup_brackets.json` & `data/spike02d_jup_brackets.csv`
- `data/spike02d_ray_quotes.json` & `data/spike02d_ray_quotes.csv`
- `data/spike02d_ray_brackets.json` & `data/spike02d_ray_brackets.csv`
- `reports/TECHNICAL_SPIKE_02D_LIVE_RESULTS.md`

---

## 16. Remaining Uncertainties

1. Whether `RAY -> USDC` at `10,000` and `50,000 RAY` routes predominantly through pure non-RFQ `metis` AMMs (`Raydium CLMM`/`Meteora`/`Whirlpool`) or gets absorbed by private `jupiterz` RFQ makers like `JUP -> USDC`.
2. Whether unauthenticated `https://api.jup.ag/swap/v2/order` remains open without an API key when Spike 02D is eventually authorized (recall Pyth Hermes moved behind `HTTP 401` right before Spike 02B).
3. Whether actual on-chain fee settlement matches `metis`'s `10 bps` quote discrepancy (remains unresolved until confirmed public on-chain settlement evidence is inspected).
4. How quote sensitivity behaves during high-volatility or stressed Solana market conditions (not captured by calm-session sweeps).
