# EXITIQ — Differentiation Assessment

**Project:** EXITIQ — Independent Exit Intelligence  
**Date:** 2026-12-06  
**Mode:** Strictly Read-Only Strategic Assessment (Zero code, dataset, or application changes)  
**Companion Reports:**
- [COMPETITIVE_LANDSCAPE.md](./COMPETITIVE_LANDSCAPE.md)
- [COMPETITIVE_GAPS_AND_OPPORTUNITIES.md](./COMPETITIVE_GAPS_AND_OPPORTUNITIES.md)

---

## 1. Honest Verdict

### **Recommendation: `Partial differentiation`**

**Why `Partial differentiation` — and neither `Strong` nor `Weak`:**
- **Why NOT `Weak differentiation` or `Insufficient evidence`:**  
  EXITIQ has already produced **verified primary empirical evidence** (Technical Spike 02D: `39 / 40` `~$10k–$53k` JUP and RAY quotes under default Jupiter Swap V2 routing were absorbed by a single private RFQ maker `FkaLnX`, with `0` maker overlap against small reference quotes and only `1 / 40` surviving as pure non-RFQ AMM). None of the six primary competitors (Solgraph, Jupiter, Kaiko, Amberdata, Birdeye, DEX Screener) currently packages an **independent, self-serve, pre-trade diagnostic** that exposes this exact structural blind spot — private RFQ counterparty concentration, cross-venue router switching, and evidence-graded quote sensitivity — for arbitrary Solana SPL positions.
- **Why NOT `Strong differentiation` today:**  
  1. **Current v0.1 is NOT yet a live operational engine:** Today EXITIQ v0.1 runs **offline deterministic simulations** plus a single **62-minute historical archive** (`2026-12-05 UTC`, 2 pairs: `JUP`, `RAY`). Buyers cannot yet use EXITIQ to evaluate live positions.
  2. **Strong incumbent adjacency:** **Solgraph** already owns exact Solana pool-state replay math (currently post-trade) and could move upstream to pre-trade exit diagnostics; **Birdeye** already owns `Exit Liquidity` metrics and Solana developer distribution (`\$39–\$499/mo`); **Kaiko + Amberdata** own institutional data budgets and Snowflake/gRPC plumbing; and **SolPilled** already demonstrates free pre-trade exit-cost transparency in the Solana LST niche.
  3. **Missing counterfactual proof:** Quote-only observation alone — even once live — cannot yet answer the decisive risk question: *"If the dominant private RFQ maker (`FkaLnX`) steps back during volatility, how deep is the fallback public on-chain AMM exit?"*

---

## 2. Current Reality vs. Intended Differentiation

To prevent strategic self-deception, EXITIQ must separate **what exists today (v0.1)** from **what is planned**:

| Dimension | EXITIQ v0.1 Today (Verified Reality) | Intended Future EXITIQ | Competitive Position Today |
|---|---|---|---|
| **Live Market Coverage** | **None** (offline simulator + 2-asset Dec 2026 historical archive) | Live multi-router Solana quote + pool-state intelligence | **Behind** all live competitors (Birdeye, Jupiter, Kaiko/Amberdata, DEX Screener, SolPilled) |
| **Position-Specific Sensitivity** | Exact `BigInt` unchained 3-leg brackets + null-control jitter separation (simulated + 2 historical arms) | Live on-demand & scheduled position-size exit curves across SPL assets | **Differentiated in methodology**, not yet live |
| **RFQ Maker Concentration Intelligence** | Implemented & empirically validated on Spike 02D (`39/40` `FkaLnX` finding, `>=70%` warning, ref-vs.-target overlap) | Live multi-maker concentration tracking across JupiterZ, DFlow, Titan | **Genuine whitespace** — not visibly offered as a pre-trade self-serve tool by any of the 6 primary competitors |
| **Route Dependency & Switching Diagnostics** | Strict 6-way classifier + hybrid quarantine + explicit `Pure AMM Depth Claim: BLOCKED` gate | Cross-router comparison + AMM-only counterfactual fallback depth | **Genuine whitespace** vs. single-shot aggregator quotes and headline TVL screeners |
| **Independence & Epistemic Rigor** | Read-only, zero wallet/execution, zero 0–100 fabricated risk scores, 8 evidence dimensions | Independent third-party exit-risk auditor for treasuries, funds, and risk teams | **Clear structural trust advantage** over conflicted execution venues (Jupiter, Titan, DFlow) |

---

## 3. Feature Overlap Analysis

### Where EXITIQ Overlaps with Existing Products
1. **Pool-Level Liquidity Screening (Birdeye `Exit Liquidity`, DEX Screener `liquidity.usd`):**  
   If a user only wants to know whether a token has `$500k` vs. `$5M` in pool liquidity or whether a memecoin is a rug pull, **Birdeye** (`\$39–\$499/mo`, slot-level `Exit Liquidity`) and **DEX Screener** (free) already solve that far better and faster.
2. **Single-Shot Indicative Swap Output (Jupiter, Titan, DFlow):**  
   If a user simply wants the best current quote for a trade right now and plans to execute immediately, **Jupiter** and **Titan** already return quotes in `<100 ms` for free or near-free.
3. **LST Instant-Exit Discount vs. Redemption Parity (SolPilled):**  
   For Solana Liquid Staking Tokens (`JitoSOL`, `BNSOL`, `mSOL`) specifically, **SolPilled** already publishes free size-tier exit-cost telemetry (`10`, `1k`, `10k SOL`) and a keyless MCP server (`solpilled.com/mcp`).
4. **Post-Trade Execution Quality, MEV & Landing Forensics (Solgraph):**  
   Once a trade executes on-chain, **Solgraph** already provides deep post-trade shortfall, MEV, Jito tip, hidden-fee, and router-benchmarking forensics using exact pool replays.
5. **Broad Institutional Historical Market Data & Enterprise Delivery (Kaiko + Amberdata):**  
   Quant funds needing multi-chain, multi-year raw tick/pool/CEX feeds over Snowflake, S3, or gRPC will buy **Kaiko/Amberdata**, not a focused Solana exit workbench.

---

## 4. Genuine Differentiation Opportunities (Defensible Whitespace)

Where EXITIQ can carve out a **real, non-trivial, defensible product wedge** — if executed cleanly in live mode:

1. **Private RFQ Counterparty Concentration & Fragility Intelligence (Strongest Wedge):**  
   Solana's mid-to-large swap flow (`$10k–$250k+`) has quietly shifted from public AMM pools into private off-chain RFQ / JIT market makers (JupiterZ, DFlow). Pool-TVL dashboards (Birdeye, DEX Screener) are blind to off-chain RFQ concentration, while aggregators (Jupiter) have little incentive to warn users that 95%+ of their `$50k` quotes depend on one private "Last Look" maker. Exposing **who is actually quoting your exit and how concentrated that dependency is** is a genuinely distinct, high-stakes risk signal for DAO treasuries, venture/liquid funds, market makers, and risk officers.
2. **Public AMM Counterfactual Fallback Analysis ("What If the RFQ Maker Leaves?"):**  
   Pairing default meta-routed quotes with an **explicit non-RFQ public AMM fallback measurement** (e.g., AMM-only quote / direct on-chain pool-state curve simulation) directly quantifies the hidden "cliff risk" between calm-market RFQ pricing and stressed-market public-pool exit cost. Neither Jupiter UI, Birdeye, DEX Screener, nor SolPilled currently gives treasuries this side-by-side counterfactual for general SPL tokens.
3. **Methodological Independence & Audit-Grade Epistemic Transparency:**  
   Instead of black-box 0–100 liquidity scores or uncalibrated single-point `priceImpact` percentages, EXITIQ's unchained bracketing, null-control jitter separation, hybrid quarantine, exact `BigInt` reproducibility, and 8-dimension evidence reporting align naturally with institutional risk committees, treasury governance proposals, and compliance documentation.
4. **Pre-Trade Complement to Post-Trade Forensics (Solgraph):**  
   Solgraph analyzes *what happened after execution*; EXITIQ targets *what structural exit dependencies exist before execution*. For treasuries, liquid token funds, and lending protocols deciding position sizing or treasury diversification schedules, pre-trade resilience intelligence addresses a distinct decision point.

---

## 5. Areas Where EXITIQ Has NO Defensible Advantage (Do Not Compete Here)

EXITIQ should explicitly **refuse to compete** in these arenas where incumbents hold overwhelming structural moats:

| Arena | Incumbent Moat | Why EXITIQ Cannot Win Here |
|---|---|---|
| **Retail token discovery & memecoin screening** | DEX Screener (free, viral UI), Birdeye (deep Solana coverage) | Zero differentiation; massive indexing cost; low willingness to pay. |
| **Swap execution, wallet UX, or order routing** | Jupiter, Titan, DFlow | Destroys EXITIQ's core asset (**independence**) and requires massive routing/MEV infrastructure. |
| **Broad multi-chain raw market-data feeds (CEX + DEX)** | Kaiko + Amberdata | Multi-year enterprise data moat, Snowflake/S3 pipelines, institutional compliance teams. |
| **Post-trade MEV, landing-rate & forensic block reconstruction** | Solgraph | Deep specialized ledger-replay stack already live across Jupiter, Meteora, Orca, Raydium, Pump, Jito. |
| **Protocol-level lending parameter governance retainers** | Gauntlet, Chaos Labs | High-touch PhD quant risk-management firms with entrenched protocol governance mandates. |
| **Free retail LST exit-cost calculators** | SolPilled | Already free, open CC BY 4.0 data, keyless MCP server for LST-to-SOL parity. |

---

## 6. Condition to Upgrade from `Partial` to `Strong Differentiation`

EXITIQ moves from **`Partial differentiation`** to **`Strong differentiation`** only when it proves three things empirically in live operation:
1. **Live Multi-Provider Coverage:** Real-time read-only measurement across at least two routing venues (e.g., Jupiter Swap V2 + AMM-only / Titan or DFlow or direct on-chain AMM pool state) across a meaningful set of institutional Solana SPL tokens (`10–25` tokens, not just `2`).
2. **Quantified RFQ-Withdrawal Cliff:** Empirical evidence showing the exact basis-point gap between default RFQ-routed quotes and pure on-chain AMM fallback depth under both calm and volatile market windows.
3. **Validated Buyer Willingness to Pay:** Confirmed demand from a concrete ICP (e.g., Solana DAO treasuries, liquid token funds, token issuers/market-making oversight desks, or lending protocol risk analysts) for recurring pre-trade exit-resilience reports or monitoring alerts.
