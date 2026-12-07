# EXITIQ — Competitive Gaps & Strategic Opportunities

**Project:** EXITIQ — Independent Exit Intelligence  
**Date:** 2026-12-06  
**Mode:** Strictly Read-Only Strategic Analysis (Zero code, dataset, or application changes)  
**Companion Reports:**
- [COMPETITIVE_LANDSCAPE.md](./COMPETITIVE_LANDSCAPE.md)
- [EXITIQ_DIFFERENTIATION_ASSESSMENT.md](./EXITIQ_DIFFERENTIATION_ASSESSMENT.md)

---

## 1. Critical Capability Gaps Holding EXITIQ Back Today

Before EXITIQ can compete credibly for external users or paying institutional/treasury customers, it must close five concrete product gaps exposed by this competitive review:

| Gap ID | Severity | Gap Description | Why Competitors Beat EXITIQ Today |
|---|---|---|---|
| **GAP-01** | **CRITICAL** | **No Live Market Data Mode:** v0.1 operates only on an offline simulator + one 62-minute historical archive (`2026-12-05 UTC`, `JUP` & `RAY`). | Every live competitor (Birdeye, Jupiter, Kaiko/Amberdata, DEX Screener, SolPilled) provides real-time data today. Simulated demos validate methodology, not current exit risk. |
| **GAP-02** | **CRITICAL** | **No Public AMM Counterfactual Fallback ("RFQ Withdrawal Cliff"):** EXITIQ detects when quotes switch to a single RFQ maker (`FkaLnX`), but does not yet measure what the exit rate would be on public on-chain AMM pools if that private maker stopped quoting. | Without the AMM fallback counterfactual, a user sees a concentration warning (`39/40 FkaLnX`) but still does not know whether losing that maker costs `15 bps` or `400 bps`. |
| **GAP-03** | **HIGH** | **Single-Provider Dependency (Jupiter Only):** Historical research and simulator architecture model Jupiter Swap V2 alone, whereas Solana routing increasingly spans **Jupiter, Titan, and DFlow**. | Relying on one aggregator makes EXITIQ look like a "Jupiter wrapper" and misses routing divergence across competing wholesale/meta-routers. |
| **GAP-04** | **HIGH** | **Narrow Asset & Time-Window Evidence Base:** Verified live empirical evidence covers only 2 SPL pairs (`JUP`, `RAY`) over one calm 62-minute window (`180` quotes). | Institutional buyers require longitudinal stability (calm vs. volatile regimes) and coverage across major Solana treasury/fund holdings (e.g., `SOL`, `JitoSOL`, `JUP`, `RAY`, `PYTH`, `BONK`, `DRIFT`, `KMNO`, `W`, `ORCA` once verified). |
| **GAP-05** | **MEDIUM** | **No Continuous Monitoring, Alerts, or Public API / MCP Surface:** EXITIQ runs as a manual localhost app; competitors offer scheduled APIs (`bds.birdeye.so`), Snowflake/gRPC (`Kaiko`), or keyless agent MCP servers (`solpilled.com/mcp`). | Treasuries and risk analysts rarely want to manually click a dashboard every hour — they want scheduled position-exit snapshots, concentration-spike alerts, and shareable audit-grade reports. |

---

## 2. High-Leverage Opportunities Where EXITIQ Can Win

### Opportunity 1: Own the "Private RFQ Concentration & Fallback Cliff" Category on Solana
- **Why Now:** Technical Spike 02D revealed a striking, under-reported microstructure shift: even on liquid flagship Solana tokens (`JUP`, `RAY`) at modest institutional sizes (`$10k–$53k`), default meta-routing shifted **97.5% (`39/40`)** of quotes to a **single private RFQ maker (`FkaLnX`)**.
- **Product Expression:** Show every user two clear, side-by-side numbers for their exact position size:
  1. **Default Meta-Routed Exit Quote** (showing exact venue & maker concentration share), and
  2. **Public AMM-Only Fallback Quote** (measuring pure on-chain pool depth if private RFQ liquidity withdraws).
- **Competitive Defense:** Neither DEX Screener (`liquidity.usd`), Birdeye (`Exit Liquidity` reserve totals), nor Jupiter (`priceImpact`) presents this counterfactual cleanly with independent bracketing and null-control noise separation.

### Opportunity 2: Target Underserved Mid-Market Treasuries, Liquid Funds & Token Teams
- **Pricing White Space:** Look at the sharp bifurcation in verified market pricing:
  - **Free / Retail Tools (`\$0–\$499/mo`):** DEX Screener (`\$0`), SolPilled (`\$0`), Jupiter (`\$0–\$500/mo`), Birdeye (`\$39–\$499/mo`) — high-speed token/price/pool APIs, **not** institutional exit-resilience intelligence.
  - **Enterprise Data & Risk Retainers (`\$50k–\$500k+/yr` estimated market tier, sales-led):** Kaiko + Amberdata, Gauntlet, Chaos Labs, bespoke Solgraph audits — priced and structured for large institutions with internal quant teams.
- **Opportunity:** Mid-sized Solana liquid funds, DAO treasuries, token foundations, and market-maker oversight desks need **audit-grade, explainable pre-trade exit resilience reports** without hiring a quant team or buying an enterprise Kaiko/Gauntlet contract.

### Opportunity 3: Complementary Integration — Never Fight Solgraph or Jupiter, Complement Them
- **Pre-Trade + Post-Trade Pairing:** Solgraph proves *what happened after execution* (realized shortfall, MEV, landing rates); EXITIQ proves *what structural exit dependencies exist before execution* (RFQ concentration, venue switching, AMM fallback depth). In the long term, validating EXITIQ's pre-trade sensitivity against post-trade on-chain execution logs (directly or via partnership) would close the `UNVERIFIED_QUOTE_ONLY` epistemic loop.
- **Agent-Ready Read-Only Intelligence:** Following SolPilled's signal (`solpilled.com/mcp`), exposing EXITIQ's strictly read-only, provenance-stamped exit assessments via an authenticated API and/or read-only MCP endpoint makes EXITIQ directly consumable by institutional risk workflows and AI research agents without ever touching wallets or execution.

### Opportunity 4: Publish Recurring Primary-Source Empirical Research ("State of Solana Exit Resilience")
- **Why It Matters:** EXITIQ's Spike 02D discovery (`39/40` single-maker RFQ absorption) is genuinely publishable institutional research. Regular, reproducible empirical briefs (covering 10–15 Solana assets across calm and high-volatility windows, with open methodology and exact provenance) establish **independent brand authority** that execution venues cannot credibly mimic due to commercial conflicts.

---

## 3. Strategic Traps to Avoid

1. **Do NOT build another DEX screener or token discovery terminal:** DEX Screener and Birdeye own retail eyeballs; chasing price charts, trending tokens, or memecoin discovery dilutes EXITIQ's institutional identity.
2. **Do NOT add swap execution, wallet connect, or affiliate routing fees:** Monetizing via swap fees immediately destroys EXITIQ's sharpest differentiator (**independence** from Jupiter, Titan, and DFlow).
3. **Do NOT collapse evidence into a 0–100 "Exit Score":** Simplicity should come from clear plain-language interpretation (as implemented in the EXITIQ redesign), not from hiding concentration risk and sample-size limits behind a synthetic score.
4. **Do NOT overclaim quote data as realized liquidity:** Keep the `UNVERIFIED_QUOTE_ONLY` boundary prominent until real on-chain pool simulation and/or post-trade execution calibration exists.

---

## 4. Prioritized Next-Phase Validation Roadmap (For Project-Lead Consideration Only)

*Note: All items below require separate project-lead authorization; nothing is started or deployed in this read-only investigation.*

1. **Step 1 — Counterfactual Research Spike (Authorized Read-Only):** Measure **Default Meta-Routed Quotes vs. Non-RFQ Public AMM Fallback Quotes** across `5–10` verified Solana SPL assets (and across multiple time-of-day / volatility windows) to quantify whether the "RFQ withdrawal cliff" is empirically large enough to compel buyer demand.
2. **Step 2 — Customer Discovery Interviews (Zero Code):** Show the redesigned EXITIQ v0.1 localhost demo + Spike 02D findings to `10–15` target decision-makers (Solana liquid funds, DAO treasuries, token issuers monitoring market makers, lending risk teams) to test willingness to pay and identify whether they value (a) on-demand pre-trade sizing diagnostics, (b) recurring maker-concentration alerts, or (c) governance-ready exit-risk reports.
3. **Step 3 — Authorized Live Read-Only Engine (Only After Step 1 & Step 2 Validate Demand):** Introduce a strictly rate-limited, budget-capped live quote adapter (preserving simulated and historical archive modes) + multi-router comparison (Jupiter + AMM-only / second router) + `PUB-OPS-01` deployment hardening.

---

## 5. Unresolved Questions Requiring Future Primary Verification

1. **Solgraph Private Capabilities:** Does Solgraph privately offer pre-trade exit simulation or RFQ maker-concentration tools to enterprise clients beyond what is documented on `solgraph.org`? (Publicly unverified; contact-led access.)
2. **Kaiko + Amberdata Post-Merger Solana Roadmap:** Following Kaiko's acquisition of Amberdata, how deeply does the unified platform plan to index Solana off-chain RFQ / JupiterZ maker flows vs. on-chain AMM pools? (Not publicly disclosed.)
3. **JupiterZ Maker Diversity Across Volatility Regimes:** Was the `39/40` `FkaLnX` concentration observed in Spike 02D (`2026-12-05 UTC`, 62-minute window) persistent across days, larger sizes (`$100k–$500k`), and stressed market volatility, or specific to that window and pair set?
4. **Target Buyer Budget Ownership:** In Solana funds and treasuries, who owns budget for an independent pre-trade exit-intelligence tool (trading desk, risk committee, or token foundation overseeing MM SLAs), and what price point clears procurement?
