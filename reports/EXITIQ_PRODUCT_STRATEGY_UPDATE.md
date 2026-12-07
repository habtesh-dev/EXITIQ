# EXITIQ — Post-02D Product Strategy Update

**Project:** EXITIQ — Independent Solana Exit-Risk & Liquidity Intelligence  
**Date:** 2026-12-06  
**Evidence Basis:** Completed & audited Technical Spikes 01, 01.1, 02A, 02B, 02C, and live Spike 02D (`JUP -> USDC` & `RAY -> USDC`, `180 / 180` HTTP `200`, `0` retries, `0` reference reuse, `0` `BigInt` recomputation mismatches)  
**Companion Reports:**
- [EXITIQ_RFQ_CONCENTRATION_INTELLIGENCE.md](./EXITIQ_RFQ_CONCENTRATION_INTELLIGENCE.md)
- [EXITIQ_COMPETITIVE_DIFFERENTIATION.md](./EXITIQ_COMPETITIVE_DIFFERENTIATION.md)
- [TECHNICAL_SPIKE_02D_LIVE_RESULTS.md](./TECHNICAL_SPIKE_02D_LIVE_RESULTS.md)
- [MVP_IMPLEMENTATION_PROGRESS.md](./MVP_IMPLEMENTATION_PROGRESS.md)

---

## 1. Strategic Pivot Driven by Empirical Evidence

Technical Spike 02D tested whether pure on-chain non-RFQ aggregator routing (`same_router_non_rfq`) persists across `\$10k–\$53k` exit tiers on a thinner SPL token (`RAY -> USDC`) when unchained independent brackets and strict 3-leg 6-way classification are enforced.

**Verified Empirical Outcome (`data/spike02d_jup_*.json`, `data/spike02d_ray_*.json`):**
- Across both live arms (`JUP -> USDC` and `RAY -> USDC`), **`39 / 40` (`97.5%`)** of `~\$10k–\$53k` target quotes routed through a **single private RFQ maker (`FkaLnX`)** (`19/20` JUP, `20/20` RAY).
- Only **`1 / 40` (`2.5%`)** non-null brackets (Arm 1 Sweep 5, `250,000 JUP` = `-19.33 bps`) stayed on strict 3-leg `same_router_non_rfq`.
- **Falsified Hypothesis:** Under default Jupiter Swap V2 meta-routing, large-position sensitivity **cannot generally be measured as pure non-RFQ AMM persistence**.
- **Supported Product Interpretation:**
  > **Reference-stable, cross-venue meta-routed quote sensitivity with observed single-maker RFQ concentration.**
  *(Strictly scoped to the tested assets, position sizes, provider, methodology, and `2026-12-05T21:11Z–22:13Z` UTC experiment window.)*

---

## 2. What EXITIQ Now Builds (Evidence-Aligned Product Architecture)

Rather than treating private RFQ absorption as an inconvenient "exclusion", EXITIQ turns this verified empirical discovery into its core diagnostic pillar:

### 2.1 Core Product Pillars (MVP v0.1 → v0.2)
1. **Cross-Venue Meta-Routed Exit Sensitivity (Strictly Sub-Stratified):**
   - Preserve **strict 3-leg matched populations** (`same_router_non_rfq`, per-maker `rfq_maker_stable`) completely separate from **reference-stable target-switched diagnostic populations** (`ref_stable_non_rfq__target_router_changed` vs. `ref_maker_stable__target_maker_changed`).
   - **Never pool** strict non-RFQ results with target-switched RFQ results, and never label target-switched results as "pure AMM depth".
2. **RFQ Concentration Intelligence (New Core Capability):**
   - Surface reference vs. target routing, maker identity share `%`, reference-vs.-target maker non-overlap (`5g1mPD` vs. `FkaLnX`), explicit transition matrices, plain-language router-switching explanations, and single-maker concentration warnings (`>= 70%`).
   - Hard-enforce `pure_amm_depth_claim_permitted: false` whenever target quotes route through RFQ or hybrid venues.
3. **Hybrid Quarantine & Neutral Accounting Discipline:**
   - Quarantine `aggregator+rfq` (`JupiterRfqV2`, `maker: null`) on **both** references and targets (`7/7` quarantined with `0` leaks in live Spike 02D).
   - Keep `inspectQuoteAccounting()` unmodified and retain the verbatim neutral disclosure across all `195 / 195` cumulative `metis` observations: *"Observed quote accounting difference. Settlement interpretation not independently verified."*
4. **Historical Experiment Provenance vs. Simulated vs. Future Live Modes:**
   - Strictly isolate three data modes in API and UI:
     - `SIMULATED_MOCK_DATA` (interactive offline MVP workspace — clearly badged everywhere),
     - `HISTORICAL_EXPERIMENT_ARCHIVE` (read-only Spike 02D `JUP` & `RAY` archive with exact UTC window, `run_id`, and `prng_seed` — never presented as live quotes), and
     - Future separately authorized read-only live quote mode (not yet enabled).

---

## 3. Product Claims Matrix (Permitted vs. Strictly Prohibited)

| Permitted (Evidence-Backed) | Strictly Prohibited (Unsupported) |
|---|---|
| Reporting exact `BigInt` bracketed quote sensitivity (`bps`) with explicit reference/target routing attribution. | Claiming pure on-chain AMM depth when target quotes routed via private RFQ. |
| Reporting observed single-maker RFQ concentration (`39/40` `FkaLnX` in Spike 02D) scoped to tested pair/size/window. | Inventing market-wide Solana RFQ share or generalizing to untested tokens/regimes. |
| Separating provider USD-reference `priceImpact` from bracketed position-size sensitivity. | Calling quote sensitivity "realized slippage" or predicting actual trading loss. |
| Reporting 8 independent evidence-quality dimensions and deterministic evidence levels (`Insufficient` / `Exploratory` / `Limited`). | Emitting a 0–100 exit-safety score or claiming guaranteed liquidity/fillability. |
| Reporting Metis `10 bps` route-plan differences neutrally without mutating `outAmount`. | Claiming proven on-chain fee collection or settlement mechanics from quote payloads. |

---

## 4. Phased Post-02D Roadmap (No Unapproved Live Activity)

- **Completed Now (Offline Product Alignment):** Implemented `src/mvp/rfq-intelligence.ts`, `src/mvp/historical-02d.ts`, `GET /api/research/spike02d`, dashboard RFQ Concentration Intelligence panel, and read-only Historical Spike 02D archive view (`91/91` tests passing).
- **Next Gate 1 (Requires Separate Project-Lead Authorization):** Add an opt-in, strictly budgeted, read-only Live Jupiter Quote Adapter to the MVP backend (preserving all `>= 2,500 ms` cooldown, hostname allowlist, `100`-attempt cap, and `HTTP 401/403` abort guardrails) with clear separation from simulated and historical modes.
- **Next Gate 2 (Future v0.2 Architecture):** If true on-chain AMM liquidity depth (independent of private RFQ absorption) is prioritized, integrate a dedicated read-only Solana RPC AMM/CLMM pool-state reader (Raydium CLMM / Orca Whirlpool / Meteora DLMM) rather than inferring AMM depth from default Jupiter meta-routing.
