# EXITIQ MVP v0.1 — Evidence & Assessment Specification

**Status:** Proposed Specification Only (Not Approved for Implementation — Do Not Implement Yet)  
**Version:** `0.1.0-spec`  
**Date:** 2026-12-05  
**Source Basis:** Empirical evidence from Technical Spikes 01, 01.1, 02A, 02B, and [TECHNICAL_SPIKE_02C_INVESTIGATION.md](./TECHNICAL_SPIKE_02C_INVESTIGATION.md)  
**Operational Mode:** Strictly read-only quote observation and deterministic analysis (zero wallet connections, zero transaction construction, zero signing, zero execution).

---

## 1. What an EXITIQ Assessment Means

An EXITIQ MVP v0.1 assessment is a **timestamped, reproducible, read-only observational diagnostic** of how a quote provider's quoted output rate for a specific Solana token exit (`inputMint -> outputMint`) changes at a requested position size relative to a small-size time-bracketed reference quote under explicitly classified routing conditions.

Specifically, an EXITIQ MVP v0.1 assessment reports:
1. **Verified Provider Quote Observations:** Exact base-unit `inAmount` and `outAmount`, UTC request/response timestamps, top-level `router`, `swapType`, identifiable RFQ `maker` (when present), and raw `routePlan` leg metadata.
2. **Bracketed Position-Size Quote Sensitivity:** Exact `BigInt` basis-point (`bps`) deviation of a target position's quoted rate relative to a strictly time-ordered, stability-gated small reference quote, evaluated alongside a same-session null-control baseline (`target_size === reference_size`).
3. **Routing & Counterparty Attribution:** Positive 6-way classification of both reference and target quotes, explicitly separating pure non-RFQ aggregator routes, identifiable single-maker RFQ routes, cross-venue transitions (e.g., non-RFQ reference vs. RFQ target), and hybrid `aggregator+rfq` routes.
4. **Accounting Transparency:** Neutral reporting of any exact base-unit difference between terminal `routePlan` outputs and top-level `outAmount` without mutating quoted output or assuming fee settlement mechanics.
5. **Multi-Dimensional Evidence Quality:** Eight separate operational and statistical reliability dimensions plus one deterministic evidence-level label governing how strongly the observation can be interpreted.

---

## 2. What an EXITIQ Assessment Does NOT Mean

An EXITIQ MVP v0.1 assessment **NEVER** represents and **MUST NOT** be presented as:
- **Not a confirmed execution outcome:** A quote is not a simulation, and a simulation is not a confirmed on-chain transaction.
- **Not guaranteed fillability or executable price:** Private RFQ quotes (`jupiterz`, `JupiterRfqV2`) expire within seconds, may enforce last-look or counterparty inventory limits, and can disappear during market stress.
- **Not realized slippage or MEV-adjusted exit cost:** On-chain block contention, priority fees, sandwich/MEV extraction, and failed transactions are unobserved.
- **Not pure AMM orderbook depth (unless `target_venue_class === "matched_non_rfq_aggregator"`):** When large target quotes route through RFQ makers, the measured sensitivity reflects private maker pricing, not on-chain AMM pool reserves.
- **Not a formal statistical proof or confidence interval:** With bounded observational sweeps, reported dispersion (`IQR`, `MAD`, `min`/`max`) describes observed variation only — never `p`-values or formal inferential confidence bounds.
- **Not an investment recommendation, credit rating, or 0–100 safety score:** MVP v0.1 explicitly prohibits any composite scalar risk score.
- **Not proof of platform fee deduction mechanics:** Provider `feeBps` and route-plan deltas are reported as observed quote metadata, not verified on-chain fee collection.

---

## 3. Input Requirements

Every assessment request MUST pass strict schema validation (rejecting unknown keys, including any `taker`, wallet address, private key, or execution flag):

| Field | Type & Validation | Required | Rules |
|---|---|---|---|
| `input_mint` | Base58 string (`32–44` chars) | Yes | Must exist in verified token metadata registry (mint + verified `decimals`). Must differ from `output_mint`. |
| `output_mint` | Base58 string (`32–44` chars) | Yes | Whitelisted quote asset (MVP v0.1 default: USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, `6` decimals). |
| `input_decimals` | Integer (`0–18`) | Yes | Must match verified token metadata; never guessed. |
| `output_decimals` | Integer (`0–18`) | Yes | Must match verified token metadata; never guessed. |
| `target_position_base_units` | Unsigned integer string (`BigInt > 0n`) | Yes | Exact integer base units; floating-point amounts are rejected at API boundary. |
| `reference_size_base_units` | Unsigned integer string (`BigInt > 0n`) | Yes | Small calibration size (`target >= reference`); must be explicitly configured per pair. |
| `sweep_count` | Integer (`1–20`) | Yes | Minimum `3` recommended for `Exploratory`, `>= 10` unchained for `Limited` target. |
| `sampling_topology` | `"unchained_independent"` \| `"chained_alternating"` | Yes | Default for MVP v0.1: `"unchained_independent"` (eliminates adjacent-bracket reference covariance). |
| `max_bracket_span_ms` | Integer (`1,000–20,000`) | Optional | Default `12,000 ms`. |
| `max_ref_drift_bps` | Decimal string (`> 0`) | Optional | Default `"25.00"`. |
| `min_request_cooldown_ms` | Integer (`>= 2,500`) | Optional | Sequential post-completion cooldown; never below `2,500 ms`. |
| `hard_max_http_attempts` | Integer (`<= 200` per run) | Optional | Hard budget ceiling including any retries (`0` retries default). |

**Prohibited Inputs:** `taker`, `userPublicKey`, `wallet`, `signedTransaction`, `execute`, `apiKey` (unless explicitly authorized in a later authenticated tier), or arbitrary unverified token mints without verified decimals.

---

## 4. Output Schema Proposal (Specification Only)

Every numeric amount uses exact base-unit integer strings or fixed-precision decimal strings (`BigInt`-derived) to eliminate IEEE-754 rounding drift. Composite 0–100 risk scores are **forbidden** by schema.

```json
{
  "spec_version": "0.1.0-spec",
  "assessment_id": "uuid-v4",
  "assessment_timestamp_utc": "2026-12-05T19:11:05.120Z",
  "read_only": true,
  "execution_verification_status": "UNVERIFIED_QUOTE_ONLY",
  "pair": {
    "input_mint": "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    "input_symbol": "JUP",
    "input_decimals": 6,
    "output_mint": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    "output_symbol": "USDC",
    "output_decimals": 6,
    "metadata_verification_status": "documented_registry_unverified_onchain"
  },
  "position": {
    "target_size_base_units": "250000000000",
    "target_size_human": "250000",
    "reference_size_base_units": "50000000",
    "reference_size_human": "50"
  },
  "provider_and_routing": {
    "quote_provider": "Jupiter Swap API V2",
    "endpoint": "https://lite-api.jup.ag/swap/v2/order",
    "routing_mode": "default_meta_routing_only",
    "authenticated": false,
    "dominant_target_route_class": "confirmed_rfq_identifiable_maker",
    "dominant_target_router": "jupiterz",
    "dominant_target_maker_identity": "FkaLnX...",
    "rfq_maker_concentration": {
      "distinct_target_makers": 1,
      "top_maker_identity": "FkaLnX...",
      "top_maker_share_pct": "100.00",
      "single_maker_warning": true
    },
    "hybrid_target_quotes_observed": 0,
    "route_plan_summary": []
  },
  "reference_and_target_observations": {
    "reference_median_implied_rate": "0.185568",
    "target_median_implied_rate": "0.181115",
    "provider_estimates_isolated": {
      "label": "PROVIDER_USD_REFERENCE_DEVIATION_NOT_MEASURED_SENSITIVITY",
      "provider_price_impact_pct_median": "-0.34",
      "usd_ref_deviation_bps_median": "-34.00"
    },
    "accounting_observations": {
      "total_discrepancy_quotes": 0,
      "discrepancy_summary": [],
      "neutral_accounting_note": "Top-level outAmount is preserved verbatim without assuming gross/net fee settlement."
    }
  },
  "sensitivity_measurement": {
    "formula_id": "exact_bigint_linear_time_bracket_v1",
    "rounding_policy": "exact_bigint_half_away_from_zero_2dp",
    "sign_convention": "negative_bps_means_target_receives_less_output_per_input_than_interpolated_reference",
    "sampling_topology": "unchained_independent",
    "stratified_populations": {
      "non_rfq_aggregator_ref__matched_target": {
        "n_clean": 0,
        "median_bps": null,
        "iqr_bps": null,
        "mad_bps": null,
        "min_bps": null,
        "max_bps": null,
        "per_sweep_values_bps": []
      },
      "non_rfq_aggregator_ref__switched_rfq_target": {
        "n_clean": 5,
        "median_bps": "-24.42",
        "iqr_bps": "2.28",
        "mad_bps": "1.96",
        "min_bps": "-27.21",
        "max_bps": "-17.84",
        "per_sweep_values_bps": ["-26.38", "-24.10", "-17.84", "-24.42", "-27.21"]
      },
      "rfq_maker_stable_ref__same_maker_target": {
        "n_clean": 0,
        "median_bps": null,
        "iqr_bps": null,
        "mad_bps": null,
        "min_bps": null,
        "max_bps": null,
        "per_sweep_values_bps": []
      },
      "rfq_maker_stable_ref__different_maker_target": {
        "n_clean": 1,
        "median_bps": "-21.02",
        "iqr_bps": null,
        "mad_bps": null,
        "min_bps": "-21.02",
        "max_bps": "-21.02",
        "per_sweep_values_bps": ["-21.02"]
      },
      "hybrid_target_diagnostic_excluded": {
        "n_observed": 0,
        "raw_target_vs_ref_pre_bps_values": [],
        "raw_target_vs_ref_post_bps_values": []
      }
    },
    "null_control_baseline": {
      "reference_population": "non_rfq_aggregator_ref__matched_target",
      "n_clean": 4,
      "median_bps": "-1.54",
      "iqr_bps": "2.35",
      "mad_bps": "0.95",
      "min_bps": "-2.49",
      "max_bps": "1.27"
    }
  },
  "counts_and_exclusions": {
    "planned_requests": 90,
    "completed_http_200": 90,
    "planned_brackets": 10,
    "valid_clean_brackets": 5,
    "excluded_brackets": 5,
    "exclusion_breakdown": {
      "incomplete_quote": 0,
      "router_instability_ref": 3,
      "maker_instability_ref": 0,
      "hybrid_or_unidentifiable_ref": 2,
      "hybrid_or_unidentifiable_target": 0,
      "invalid_timing": 0,
      "degraded_span": 0,
      "high_drift": 0
    }
  },
  "market_context": {
    "independent_spot_ref_usd": null,
    "onchain_pool_tvl_usd": null,
    "market_context_status": "NOT_INTEGRATED_IN_MVP_V0_1"
  },
  "data_freshness": {
    "window_start_utc": "2026-12-05T18:45:03.317Z",
    "window_end_utc": "2026-12-05T19:11:05.120Z",
    "assessment_window_ms": 1561803,
    "max_quote_age_at_emit_ms": 1561803,
    "freshness_status": "historical"
  },
  "evidence_quality": {
    "evidence_level": "Exploratory evidence",
    "dimensions": {
      "observation_completeness": { "http_200_pct": "100.00", "schema_valid_pct": "100.00" },
      "sample_sufficiency": { "n_clean": 5, "distinct_sweeps": 5, "sampling_topology": "chained_alternating" },
      "routing_stability": { "clean_bracket_pct": "62.50", "target_venue_homogeneous": true, "cross_venue_comparison": true },
      "maker_identifiability": { "identifiable_target_pct": "100.00", "top_maker_share_pct": "100.00" },
      "reference_stability": { "max_abs_ref_drift_bps": "8.73", "max_bracket_span_ms": 7253, "null_control_range_bps": "3.76" },
      "data_freshness": { "status": "historical" },
      "measurement_uncertainty": { "iqr_bps": "2.28", "mad_bps": "1.96", "min_max_span_bps": "9.37" },
      "execution_verification": { "status": "UNVERIFIED_QUOTE_ONLY" }
    }
  },
  "confidence_limitations": [],
  "known_unknowns": [],
  "disclaimers": {
    "execution_disclaimer": "MANDATORY_TEXT",
    "provider_estimate_disclaimer": "MANDATORY_TEXT",
    "accounting_disclaimer": "MANDATORY_TEXT"
  }
}
```

---

## 5. Measurement Definitions

### 5.1 Midpoint Timestamps & Bracket Span
For each quote $i$ with UTC timestamps $\text{start}_i \le \text{recv}_i$:
$$t_i = \left\lfloor \frac{\text{start\_ms}_i + \text{recv\_ms}_i}{2} \right\rfloor, \qquad \text{bracket\_span\_ms} = t_{\text{post}} - t_{\text{pre}}$$
Strict monotonicity $t_{\text{pre}} < t_{\text{target}} < t_{\text{post}}$ is mandatory.

### 5.2 Exact `BigInt` Bracketed Sensitivity
Let $w_1 = t_{\text{post}} - t_{\text{target}}$, $w_2 = t_{\text{target}} - t_{\text{pre}}$, $W = w_1 + w_2$, and $\text{interpRefOutScaled} = w_1 \cdot \text{refPreOut} + w_2 \cdot \text{refPostOut}$. All inputs are exact `BigInt` integers:
$$\text{sensitivity\_bps} = \text{roundHalfAwayFromZero}_{2\text{dp}}\!\left(\frac{(\text{targetOut} \cdot W \cdot \text{refSize} - \text{targetIn} \cdot \text{interpRefOutScaled}) \times 10{,}000}{\text{targetIn} \cdot \text{interpRefOutScaled}}\right)$$
- **Sign convention:** Negative `bps` = worse quoted exit rate at target size than interpolated reference; Positive `bps` = better quoted exit rate than interpolated reference.
- **Rounding policy:** Exact rational `BigInt` half-away-from-zero to `2` decimal places (`0.01 bps`), matching `divideBigIntHalfUp()` in `src/schemas/spike02a.schema.ts`.
- **No pooling rule:** Never pool `non_rfq_aggregator` reference brackets with `rfq_maker_stable` reference brackets, and never pool `matched_non_rfq_aggregator` targets with `target_router_switched` (RFQ) targets into a single unlabeled summary.

### 5.3 Reference Drift & Diagnostic Non-Interpolated Deltas
- **Reference drift (`bps`):** $\frac{(\text{refPostOut} - \text{refPreOut}) \times 10{,}000}{\text{refPreOut}}$ (exact `BigInt`, `2 dp`).
- **Diagnostic-only `alpha_skew_flag`:** `true` when $\alpha = w_2 / W < 0.35$ or $> 0.65$; never alters quote math.
- **Raw non-interpolated diagnostics:** `raw_target_vs_ref_pre_bps` and `raw_target_vs_ref_post_bps` are preserved on excluded brackets strictly for selection-bias auditing and MUST NEVER be averaged into clean sensitivity summaries.

### 5.4 Dispersion Summaries
- `median_bps`, `p25_bps`, `p75_bps`, `iqr_bps` (`p75 - p25`): Exact `BigInt` R-7 quantile interpolation (`null` when `n = 0`; `iqr_bps` and `mad_bps` set to `null` when `n < 2`).
- `mad_bps`: Median absolute deviation from the exact median ($\text{median}(|x_i - \text{median}(x)|)$).
- `per_sweep_values_bps`: Always exposed verbatim when `n <= 20` so outliers (like Spike 02B Sweep 5) cannot hide behind summary statistics.

---

## 6. Evidence Provenance

Every field in an EXITIQ assessment belongs to one of five strict provenance classes, which UI/API consumers MUST distinguish visually and structurally:

| Provenance Class | Examples | Rules |
|---|---|---|
| **1. Direct Observation** | `inAmount`, `outAmount`, `router`, `swapType`, `maker`, `routePlan`, `feeBps`, `feeMint`, UTC timestamps, HTTP status | Stored verbatim; never mutated or fee-adjusted. |
| **2. Computed Metric** | `implied_rate`, `ref_drift_bps`, `bracketed_sensitivity_bps`, `median_bps`, `iqr_bps`, `mad_bps` | Deterministic exact `BigInt` function of Direct Observations; reproducible offline. |
| **3. Provider Estimate** | `priceImpact`, `inUsdValue`, `outUsdValue`, `usd_ref_deviation_bps` | Isolated in `provider_estimates_isolated`; NEVER labeled as AMM slippage or EXITIQ sensitivity. |
| **4. Diagnostic / Excluded** | `raw_target_vs_ref_pre_bps`, `alpha_skew_flag`, `hybrid_target_diagnostic_excluded`, `accounting_observations` | Preserved for auditability; never pooled into primary sensitivity outputs. |
| **5. Unverified / Absent** | `market_context.*` (when unintegrated), `execution_verification_status: "UNVERIFIED_QUOTE_ONLY"` | Explicitly `null` or `UNVERIFIED_QUOTE_ONLY`; never backfilled with estimates. |

---

## 7. Confidence Dimensions & Evidence-Level Labels

EXITIQ MVP v0.1 **prohibits any single 0–100 score**. Instead, every assessment reports **eight separate dimensions** (`observation_completeness`, `sample_sufficiency`, `routing_stability`, `maker_identifiability`, `reference_stability`, `data_freshness`, `measurement_uncertainty`, `execution_verification`) plus one deterministic `evidence_level` determined by the **lowest** satisfied tier:

| Evidence Level | Deterministic Gate Criteria (ALL required for that tier) | Required UI / API Interpretation |
|---|---|---|
| **`Insufficient evidence`** | Default whenever any `Exploratory` criterion fails: `n_clean < 3`, OR `distinct_sweeps < 2`, OR HTTP `200` completeness `< 70%`, OR target is `hybrid_aggregator_rfq` / `unknown_or_unidentifiable_route`, OR `freshness_status === "expired_live"`. | Suppress primary point-estimate headline; show raw counts, exclusions, and missing-evidence reason. |
| **`Exploratory evidence`** | `n_clean >= 3`, `distinct_sweeps >= 2`, HTTP `200` completeness `>= 70%`, `max_abs_ref_drift <= 25.00 bps`, `max_bracket_span <= 12,000 ms`, identifiable target route class, same-session null control present (`n_null >= 2`), `UNVERIFIED_QUOTE_ONLY`. | Show median + full `min/max` + individual values + explicit exploratory caveat. |
| **`Limited evidence`** | All `Exploratory` gates PLUS: `n_clean >= 8`, `distinct_sweeps >= 6`, `sampling_topology === "unchained_independent"`, homogeneous target venue class (`>= 80%` in one stratum), `n_null >= 6`, `freshness_status` in `{live_snapshot, recent}`. | Show stratified sensitivity + null-control comparison + maker concentration warning if applicable. |
| **`Stronger observational evidence`** | All `Limited` gates PLUS: `n_clean >= 15` across `>= 2` distinct time windows/regimes, corroborated by `>= 1` independent market-context source (e.g., on-chain pool state or secondary aggregator), still strictly `UNVERIFIED_QUOTE_ONLY`. | Strongest possible tier for read-only quote infrastructure; still explicitly non-execution. |
| **`Execution-verified evidence`** | Confirmed on-chain Solana settlement telemetry comparing quoted `outAmount` vs. realized post-swap token balance deltas (`n >= 20` confirmed executions). | **HARD-BLOCKED in MVP v0.1.** Schema validation MUST reject `"Execution-verified evidence"` whenever `execution_verification_status !== "ONCHAIN_EXECUTION_VERIFIED"`. |

**Non-Conflation Rule:** `evidence_level` measures confidence in the **historical quote observation**, NEVER confidence in future market liquidity or fillability.

---

## 8. Six-Way Routing Classification Rules

Positive identification is required at every step. Missing fields NEVER imply stability or non-RFQ status.

### 8.1 Per-Quote Classification (`R_pre`, `T`, `R_post`)

| Quote Class | Exact Positive Criteria | `maker_identity` Value |
|---|---|---|
| `confirmed_rfq_identifiable_maker` | `swapType === "rfq"` AND valid Base58 `maker` (`32–44` chars) | Base58 `maker` address |
| `confirmed_non_rfq_aggregator` | `swapType === "aggregator"` AND non-empty `routePlan` AND zero `routePlan` legs containing `JupiterRfqV2` or RFQ venue labels | `"NOT_APPLICABLE"` |
| `hybrid_aggregator_rfq` | `swapType === "aggregator+rfq"` OR (`swapType === "aggregator"` AND any `routePlan` leg contains `JupiterRfqV2`/RFQ) | `"UNIDENTIFIABLE_HYBRID"` (unless per-leg maker exists and is validated) |
| `unknown_or_unidentifiable_route` | Any missing/unrecognized `swapType`, aggregator with empty/missing `routePlan`, or RFQ with missing/invalid `maker` | `"UNIDENTIFIABLE"` |

### 8.2 Pair-Level Reference Stability (`R_pre`, `R_post`) & Target Stratification

| Pair Stability Class | Condition | Bracket Eligible? |
|---|---|---|
| `same_router_same_maker` | Both refs `confirmed_rfq_identifiable_maker`, same `router`, identical `maker` | Yes → RFQ-ref strata |
| `same_router_non_rfq` | Both refs `confirmed_non_rfq_aggregator`, same `router` | Yes → Non-RFQ-ref strata |
| `hybrid_aggregator_rfq` | Either ref is `hybrid_aggregator_rfq` | **No** (Hard exclude) |
| `unknown_or_unidentifiable_route` | Either ref is `unknown_or_unidentifiable_route` | **No** (Hard exclude) |
| `router_instability` | `R_pre.router !== R_post.router` | **No** (Hard exclude) |
| `maker_instability` | Both refs confirmed RFQ on same `router`, `R_pre.maker !== R_post.maker` | **No** (Hard exclude) |

When the reference pair is eligible, the **target quote `T`** MUST also be positively classified into one of four clean strata or excluded:
1. `non_rfq_aggregator_ref__matched_target` (both refs & target are `confirmed_non_rfq_aggregator` on same `router`)
2. `non_rfq_aggregator_ref__switched_rfq_target` (refs are `confirmed_non_rfq_aggregator`, target is `confirmed_rfq_identifiable_maker`)
3. `rfq_maker_stable_ref__same_maker_target` (refs & target are `confirmed_rfq_identifiable_maker` with identical `maker`)
4. `rfq_maker_stable_ref__different_maker_target` (refs & target are `confirmed_rfq_identifiable_maker` with different `maker`s)
5. **Excluded target classes:** `T` is `hybrid_aggregator_rfq` or `unknown_or_unidentifiable_route` → **MUST be excluded from clean sensitivity strata** and logged in `hybrid_target_diagnostic_excluded` (fixes the Spike 02B Sweep 4 `500 JUP` leak).

---

## 9. Exclusion Rules

A bracket MUST be excluded (`bracketed_sensitivity_bps = null`, zero interpolation) if **any** of the following hold:
1. **Incomplete quote:** Any of `R_pre`, `T`, `R_post` has `http_status !== 200`, schema validation failure, missing `outAmount`, or network timeout.
2. **Reference router instability:** `R_pre.router !== R_post.router`.
3. **Reference maker instability:** Both refs are confirmed RFQ on the same `router`, but `R_pre.maker !== R_post.maker`.
4. **Hybrid or unidentifiable reference:** Either `R_pre` or `R_post` is `hybrid_aggregator_rfq` or `unknown_or_unidentifiable_route`.
5. **Hybrid or unidentifiable target:** `T` is `hybrid_aggregator_rfq` or `unknown_or_unidentifiable_route` (logged separately in diagnostic block; never included in clean median/IQR/MAD).
6. **Invalid timing:** Missing timestamp or violation of $t_{\text{pre}} < t_{\text{target}} < t_{\text{post}}$.
7. **Span gate violation:** `bracket_span_ms > max_bracket_span_ms` (default `12,000 ms`).
8. **Drift gate violation:** `|ref_drift_bps| > max_ref_drift_bps` (default `25.00 bps`).

**Zero-Interpolation Rule:** Never interpolate across missing quotes, across router switches, across maker switches, across hybrid/unidentifiable quotes, or across sweeps.

---

## 10. Missing-Data & Failure Behaviour

| Condition | Required Behaviour |
|---|---|
| `n_clean === 0` in a stratum | Emit `median_bps: null`, `iqr_bps: null`, `mad_bps: null`, `min_bps: null`, `max_bps: null`, `evidence_level: "Insufficient evidence"`. Never emit `0.00` as a placeholder! |
| `n_clean === 1` | Emit `median_bps = min_bps = max_bps = value`, `iqr_bps: null`, `mad_bps: null`, `evidence_level: "Insufficient evidence"`. |
| Provider HTTP `401`/`403`/`429`/`5xx` | Do not silently retry past budget; abort sweep after `3` consecutive errors, preserve all valid raw observations collected before abort, record `abort_reason`, and evaluate `evidence_level` on actual completed brackets. |
| Missing `priceImpact` or USD fields | Set `provider_estimates_isolated` fields to `null`; do not fail the bracket (sensitivity does not depend on provider USD fields). |
| Non-empty `transaction` returned on read-only query | Hard schema rejection (`data_completeness: "invalid"`) and immediate circuit-breaker abort (security boundary violation). |
| Stale assessment rendered later | Recompute `age_at_render_seconds` and downgrade `freshness_status`: `< 60 s` = `"live_snapshot"`, `60–300 s` = `"recent"`, `300–1,800 s` = `"stale"`, `> 1,800 s` = `"historical"`. Live UI MUST badge stale/historical assessments clearly and disallow live-action framing. |

---

## 11. Mandatory User-Facing Disclaimers

Every MVP v0.1 JSON response and UI view MUST surface the following verbatim (or strictly equivalent) notices:

1. **Execution Disclaimer (Always Visible):**
   > *"Read-only quote observation only. EXITIQ did not connect a wallet, simulate a transaction, or execute a swap on-chain. Quoted rates are indicative, expire rapidly, and do not guarantee fillability, realized slippage, MEV protection, or settlement outcome."*
2. **Provider Estimate Disclaimer (Whenever `priceImpact` is displayed):**
   > *"Provider-reported `priceImpact` reflects the provider's internal USD reference valuation deviation and may report non-zero impact even on small null-control trades. It is displayed separately from EXITIQ's bracketed position-size sensitivity."*
3. **Neutral Accounting Disclaimer (Whenever route-plan output differs from `outAmount`):**
   > *"For one or more quotes, the sum of terminal `routePlan` outputs differs from top-level `outAmount` (matching reported `feeBps` metadata). EXITIQ preserves top-level `outAmount` verbatim and does not claim whether this difference reflects an on-chain user fee, gross-vs-net display convention, or router accounting rule."*
4. **Single-Maker RFQ Concentration Warning (Whenever `top_maker_share_pct >= 70.00`):**
   > *"Counterparty concentration notice: `>= 70%` of target quotes in this stratum were supplied by a single private RFQ maker. Private RFQ liquidity is non-binding and may widen or withdraw abruptly under volatile market conditions."*

---

## 12. Objective Acceptance Criteria (Before MVP v0.1 Implementation Can Ship)

An implementation of this specification is **NOT acceptable** unless every criterion below passes deterministic automated verification:

1. **Exact Arithmetic & Rounding:** `100%` of sensitivity, drift, implied-rate, and percentile calculations use `BigInt` rational math with documented half-away-from-zero rounding; `0` IEEE-754 float math in core calculations.
2. **Hybrid-Target Leak Closure:** Automated regression test using the exact Spike 02B Sweep 4 seq 3 payload (`swapType: "aggregator+rfq"`, `100% JupiterRfqV2`) MUST classify it as `hybrid_aggregator_rfq` and **exclude** it from clean `non_rfq_aggregator` sensitivity summaries.
3. **Strict Stratification:** Automated tests confirm `non_rfq_aggregator_ref__matched_target` and `non_rfq_aggregator_ref__switched_rfq_target` are NEVER merged into one summary, and Population A (`rfq_maker_stable`) and Population B (`non_rfq_aggregator`) are NEVER pooled.
4. **No Scalar Risk Score:** Schema and UI contain zero 0–100 composite exit-risk scores.
5. **Execution-Verified Hard Block:** Schema tests confirm `"Execution-verified evidence"` throws a validation error whenever `execution_verification_status !== "ONCHAIN_EXECUTION_VERIFIED"`.
6. **Zero-Execution Security Boundary:** Request schema rejects `taker` and unknown keys; response schema rejects any non-empty `transaction`; zero wallet SDKs, signing libraries, or `/execute` references exist in the codebase.
7. **Neutral Accounting Integrity:** `inspectQuoteAccounting()` preserves `outAmount` unmodified and passes tests verifying neutral wording without claiming user fee deduction.
8. **Budget & Cooldown Enforcement:** Sequential cooldown `>= 2,500 ms` (verified with monotonic clock tests) and hard HTTP attempt ceiling strictly enforced across normal runs and error/abort paths.
9. **Prerequisite Research Gate:** Technical Spike 02D is completed and reviewed before MVP v0.1 production implementation begins.
