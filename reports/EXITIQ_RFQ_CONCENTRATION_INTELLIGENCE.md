# EXITIQ — RFQ Concentration Intelligence Specification & Empirical Baseline

**Project:** EXITIQ — Solana Exit Intelligence  
**Module:** [src/mvp/rfq-intelligence.ts](../src/mvp/rfq-intelligence.ts) & [src/mvp/historical-02d.ts](../src/mvp/historical-02d.ts)  
**Date:** 2026-12-06  
**Evidence Source:** Verified raw live datasets `data/spike02d_jup_{quotes,brackets}.json` and `data/spike02d_ray_{quotes,brackets}.json` (`2026-12-05T21:11:38Z–22:13:56Z` UTC)

---

## 1. Why RFQ Concentration Intelligence Matters

Standard Solana swap interfaces display a single output amount and a `priceImpact` percentage, hiding **who** is pricing the exit and **whether the routing venue changed silently as position size grew**.

Technical Spike 02D (`180 / 180` HTTP `200`, `0` retries, independent unchained brackets) demonstrated empirically across two distinct SPL tokens (`JUP -> USDC` and `RAY -> USDC`) that:
1. Small reference quotes (`~\$10`) predominantly routed through on-chain `metis` AMM aggregators (`95%` on `RAY`, `57%` on `JUP`) or small-size RFQ maker `5g1mPD` (`37%` on `JUP`).
2. Larger exit quotes (`~\$10k–\$53k`) switched overwhelmingly (**`39 / 40` = `97.5%`**) to a **single private RFQ counterparty (`FkaLnX`)**.
3. Reference makers (`5g1mPD`) and large-target makers (`FkaLnX`) exhibited **zero maker overlap** (`0` shared makers across sizes in `JUP` non-null tiers).

Because private RFQ quotes are non-binding, short-lived, and controlled by individual market makers who can widen spreads or halt quoting during market stress, hiding single-maker concentration creates material blind spots for traders evaluating exit risk.

---

## 2. Verified Spike 02D Empirical Baseline (Strictly Sub-Stratified)

All figures below were independently verified directly from raw JSON datasets without pooling strict and diagnostic populations:

| Arm & Tier | Approx. Historical Notional | Strict 3-Leg Non-RFQ (`same_router_non_rfq`) | Diagnostic: `metis`-Ref → `jupiterz:FkaLnX` | Diagnostic: `5g1mPD`-Ref → `FkaLnX` | Quarantined Hybrid / Ref-Unstable Excl. | Target Quotes via `FkaLnX` |
|---|---:|---|---|---|---|---:|
| **JUP Null (`50 JUP`)** | `\$9.48` | **`+0.27 bps`** (`n=5`, range `[-2.59, +0.50]`) | `n=0` | `n=0` | `2` hybrid / `3` ref-unstable | `0 / 10` |
| **JUP Mid (`50k JUP`)** | `\$9,475` | `n=0` | **`-3.63 bps`** (`n=4`, `[-6.65, -1.21]`) | **`-3.09 bps`** (`n=3`, `[-4.52, +0.24]`) | `1` hybrid / `2` ref-unstable | **`10 / 10` (`100%`)** |
| **JUP Large (`250k JUP`)** | `\$47,377` | **`-19.33 bps`** (`n=1`, S5) | **`-25.35 bps`** (`n=2`, `-25.22` & `-25.47`) | **`-16.92 bps`** (`n=1`, S9) | `2` hybrid / `4` ref-unstable | **`9 / 10` (`90%`)** |
| **RAY Null (`10 RAY`)** | `\$10.70` | **`-0.01 bps`** (`n=8`, range `[-4.95, +4.95]`) | `n=0` | `n=0` | `2` hybrid / `0` ref-unstable | `0 / 10` |
| **RAY Mid (`10k RAY`)** | `\$10,700` | `n=0` | **`-12.64 bps`** (`n=9`, LOSO `[-13.47, -11.88]`) | `n=0` | `0` hybrid / `1` ref-unstable | **`10 / 10` (`100%`)** |
| **RAY Large (`50k RAY`)** | `\$53,502` | `n=0` | **`-40.75 bps`** (`n=9`, LOSO `[-41.08, -40.45]`) | `n=0` | `0` hybrid / `1` ref-unstable | **`10 / 10` (`100%`)** |

*Historical Archive Window: `2026-12-05T21:11:38Z–22:13:56Z` UTC. NOT current live market quotes.*

---

## 3. RFQ Concentration Intelligence Model Implemented in EXITIQ

Implemented deterministically in `analyzeRfqConcentrationAndRouting()` ([src/mvp/rfq-intelligence.ts](../src/mvp/rfq-intelligence.ts)):

1. **Concentration Classification Thresholds:**
   - `HIGH_SINGLE_MAKER_CONCENTRATION`: One identifiable RFQ maker supplies `>= 70.00%` of target quotes.
   - `MODERATE_MAKER_CONCENTRATION`: Top identifiable RFQ maker supplies `40.00%–69.99%` of target quotes.
   - `DISPERSED_OR_NON_RFQ`: Top maker `< 40.00%` or pure non-RFQ aggregator routing.
2. **Pure AMM Depth Claim Gate (`pure_amm_depth_claim_permitted`):**
   - Strictly `false` whenever ANY target quote routes to private RFQ or `aggregator+rfq` hybrid, or when `diagnostic_metis_ref_to_rfq_target > 0`.
3. **Observed Routing Transition Matrix (`observed_routing_transitions[]`):**
   - Explicitly tabulates every `Reference Routing -> Target Routing` pair with exact bracket counts, `%` share, strict vs. diagnostic vs. quarantined bucket tag, and plain-language router-switching explanation.
4. **Reference vs. Target Maker Overlap Detection:**
   - Computes exact set intersections (`shared_makers`, `reference_only_makers`, `target_only_makers`) to flag size-tier maker bifurcation automatically.
5. **Strict vs. Diagnostic Population Counter Separation:**
   - Reports six distinct counters (`strict_same_router_non_rfq`, `strict_rfq_maker_stable`, `diagnostic_metis_ref_to_rfq_target`, `diagnostic_rfq_ref_to_other_maker_target`, `quarantined_hybrid_or_unidentifiable`, `excluded_ref_unstable`) without ever merging them.

---

## 4. Mandatory Limitations & Non-Extrapolation Rules

- Observed RFQ concentration applies **only** to the tested token pair, position sizes, Jupiter Swap V2 default meta-routing mode, and recorded observation window.
- Never extrapolate `39 / 40` (`97.5%`) to untested Solana tokens, other DEX aggregators, or market-wide Solana trading volume.
- Never infer on-chain execution fillability, realized slippage, or fee settlement mechanics from quote-level RFQ diagnostics.
