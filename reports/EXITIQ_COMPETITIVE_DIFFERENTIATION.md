# EXITIQ — Evidence-Grounded Competitive Differentiation

**Project:** EXITIQ — Independent Solana Exit-Risk & Liquidity Intelligence  
**Date:** 2026-12-06  
**Standard:** Grounded strictly in verified technical capabilities from Spikes 01–02D and MVP v0.1; makes **zero** unsupported claims of market uniqueness, customer demand, or commercial validation.

---

## 1. What Standard Swap Aggregators Already Provide (No Illusion of Moat)

Existing Solana DEX aggregators (such as Jupiter's swap UI/API) already provide:
- Instant single-size execution quotes (`inAmount` → `outAmount`) and transaction assembly (`/order` + `/execute`).
- Basic route-plan venue lists and provider-computed `priceImpact` percentages.
- Direct swap execution with wallet connection.

**Honest Assessment:** A thin wrapper re-displaying raw single-size Jupiter quotes has **low defensibility**. EXITIQ does not compete on swap execution — it is explicitly read-only, wallet-free, and execution-free.

---

## 2. Technically Verified Capabilities That Differentiate EXITIQ

Every capability below is directly demonstrated in EXITIQ's live research datasets (`365` verified live quotes across Spikes 01–02D) and implemented in MVP v0.1:

| Technical Capability | What Standard Swap UIs Hide or Conflate | What EXITIQ Verifiably Surfaces | Empirical Evidence in Repo |
|---|---|---|---|
| **1. Separating Size Sensitivity From Provider `priceImpact`** | Jupiter's `priceImpact` reflects internal USD reference valuation drift (`-31.07 bps` on a `\$9.28` `50 JUP` trade with `0.00 bps` size sensitivity!). | Independent, unchained small-reference time-bracketed sensitivity (`BigInt` exact) benchmarked against a same-session null control. | `<= 0.0049 bps` tracking between `priceImpact` and `usd_ref_deviation_bps` across Spikes 02A, 02B, 02D. |
| **2. RFQ Concentration Intelligence & Router-Switching Visibility** | Single-quote UX hides that `\$10k–\$53k` exits silently switch from on-chain AMMs (`metis`) to a single private RFQ maker (`FkaLnX`). | Explicit Reference vs. Target routing breakdown, maker share `%`, zero-overlap maker bifurcation detection, transition explanations, and `Pure AMM Depth Claim: NOT PERMITTED` gating. | Live Spike 02D: `39 / 40` (`97.5%`) `\$10k–\$53k` targets on `JUP` & `RAY` routed to `FkaLnX` with `0` shared makers across JUP sizes. |
| **3. Strict 6-Way Routing & Hybrid Quarantine** | Hybrid `aggregator+rfq` quotes (`JupiterRfqV2`, `maker: null`) silently mix opaque private RFQ pricing with AMM legs (producing `+10.16 bps` outliers). | Positive 3-leg 6-way classification quarantining `aggregator+rfq` on **both** references and targets, with zero interpolation across unstable regimes. | Spike 02B Sweep 4 leak fixed; `7 / 7` live hybrids quarantined cleanly in Spike 02D (`0` leaks). |
| **4. Multi-Dimensional Evidence Quality (No 0–100 Risk Score)** | Scalar risk scores conceal sample size, routing churn, staleness, and unverified execution behind one arbitrary number. | 8 independent evidence dimensions + deterministic evidence labels (`Insufficient` / `Exploratory` / `Limited`), hard-blocking `"Execution-verified evidence"` without confirmed fills. | Enforced by Zod schema in `src/mvp/schema.ts` and displayed in dashboard Level 2. |
| **5. Neutral Exact `BigInt` Accounting Transparency** | `metis` quotes consistently differ from terminal `routePlan` outputs by `floor(termSum * feeBps / 10000)` while `jupiterz` does not — undocumented in official `/order` docs. | Non-mutating `inspectQuoteAccounting()` preserving top-level `outAmount` verbatim with neutral disclosure, never fabricating fee claims. | `195 / 195` live `metis` quotes vs. `0 / 169` `jupiterz` and `0 / 1` `okx` across Spikes 01–02D. |

---

## 3. What Remains Required for Long-Term Defensibility (Not Yet Built)

Being transparent about current gaps prevents premature overclaiming:
1. **Multi-Source Independence:** Today EXITIQ relies on Jupiter Swap V2 quote methodology alone (currently simulated in MVP v0.1, plus read-only Spike 02D archive). Long-term defensibility requires independent **on-chain Solana RPC AMM/CLMM pool depth** (Raydium CLMM, Orca Whirlpool, Meteora DLMM) and/or secondary aggregators so users can compare private RFQ pricing directly against fallback on-chain AMM depth if a single maker (`FkaLnX`) withdraws.
2. **Multi-Regime Longitudinal History:** All live datasets so far come from calm `~30`-minute windows. Capturing liquidity degradation and RFQ withdrawal across volatile/stressed regimes is essential for institutional value.
3. **Commercial Validation:** Technical differentiation does not prove user demand or willingness to pay; commercial validation remains completely unverified and is out of scope of this technical phase.
