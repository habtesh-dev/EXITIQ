# EXITIQ — Competitive Landscape Investigation

**Project:** EXITIQ — Independent Exit Intelligence  
**Date:** 2026-12-06  
**Mode:** Strictly Read-Only Desk Research (Zero code, dataset, or application changes; zero live requests from EXITIQ)  
**Companion Reports:**
- [EXITIQ_DIFFERENTIATION_ASSESSMENT.md](./EXITIQ_DIFFERENTIATION_ASSESSMENT.md)
- [COMPETITIVE_GAPS_AND_OPPORTUNITIES.md](./COMPETITIVE_GAPS_AND_OPPORTUNITIES.md)

---

## 1. Investigation Scope & Epistemic Method

This investigation evaluates **six mandatory primary comparables** — **Solgraph**, **Jupiter**, **Kaiko**, **Amberdata**, **Birdeye**, and **DEX Screener** — plus **four directly relevant adjacent Solana/DeFi competitors** identified during research (**SolPilled**, **Titan / DFlow**, and **Gauntlet / Chaos Labs**).

Every profile explicitly separates:
- **Verified Capabilities:** Directly corroborated by official vendor documentation, public API specifications, or verified market records.
- **Vendor Positioning / Claims:** Capabilities described in vendor marketing copy that are not independently audited here.
- **Unverified / Not Publicly Disclosed:** Pricing, private customer lists, or internal analytics features not published openly.

**EXITIQ Baseline (Honest Current State):**  
EXITIQ v0.1 is currently a **localhost, read-only MVP** featuring (a) an offline deterministic simulated exit-sensitivity engine (`JUP`, `RAY`, `JitoSOL` → `USDC`), (b) an audited read-only Historical Research archive from **Technical Spike 02D** (`2026-12-05 UTC`, `180/180` HTTP `200` across `JUP → USDC` and `RAY → USDC`, documenting `39/40` large quotes routed to a single private RFQ maker `FkaLnX`), and (c) evidence-graded 6-way routing & RFQ concentration intelligence. **EXITIQ v0.1 is NOT yet a live, real-time exit-risk engine.**

---

## 2. Master Competitive Comparison Matrix

| Product | Primary Category | Pre-Trade / Post-Trade | Position-Specific Exit Risk? | LP / Maker Concentration? | Route Dependency & Switching? | Historical Research / Archive? | Public API / SDK? | Public Pricing? | Evidence Confidence |
|---|---|---|---|---|---|---|---|---|---|
| **EXITIQ (v0.1 Current)** | Independent Exit Intelligence (MVP) | **Pre-trade** *(simulated + historical archive only)* | **Yes** *(simulated quote brackets; not live yet)* | **Yes** *(RFQ maker share >=70% alerts + ref/target overlap)* | **Yes** *(6-way classifier; blocks false AMM depth claims)* | **Yes** *(Spike 02D `JUP`/`RAY` archive, 62-min window)* | Local REST API *(localhost only)* | N/A *(pre-commercial MVP)* | **Verified (Internal)** |
| **Solgraph** (`solgraph.org`) | Solana Execution Intelligence & Forensics | **Post-trade** *(primary focus)* | No publicly documented self-serve pre-trade tool | Not publicly documented *(custom microstructure audits)* | **Partial (Post-trade)** *(benchmarks Jupiter, DFlow, custom routers on realized fills)* | **Yes** *(historical block/state replay & incident investigations)* | Custom / contact-led (`contact@solgraph.org`) | Not public *(sales-led)* | **Medium–High** |
| **Jupiter** (`dev.jup.ag`) | Solana DEX Aggregator, RFQ & Execution Stack | **Pre-trade quote + Execution** | **Partial** *(single-shot quote + `priceImpact`, no bracketing or null control)* | **No** *(routes to JupiterZ makers, does not surface concentration risk warnings)* | **No** *(returns chosen route plan, not venue-switching risk diagnostics)* | **No** *(real-time quote/execution engine)* | **Yes** *(Swap V2, Ultra, JupiterZ gRPC, Rust/Python SDKs)* | **Yes** *(Free `1 RPS`, Dev `\$25`, Launch `\$100`, Pro `\$500/mo`; Ultra dynamic)* | **High** |
| **Kaiko** (`kaiko.com`) | Institutional CEX + DeFi Market Data | **Both** *(data feeds for pre-trade modeling & post-trade TCA)* | **Indirect** *(provides CEX order-book slippage & DEX State Price/reserves; client builds model)* | **No** *(pool-level reserves, not Solana private RFQ maker concentration)* | **No** *(venue/pool data, not meta-router switching analysis)* | **Yes** *(deep institutional multi-year archives & research reports)* | **Yes** *(REST, WebSocket, gRPC, Snowflake, AWS S3)* | Not public *(enterprise sales-led)* | **High** |
| **Amberdata** *(acquired by Kaiko)* (`amberdata.io`) | Institutional On-Chain & DeFi Data | **Both** *(feeds for backtesting & live monitoring)* | **Indirect** *(pool reserves, TVL & swap logs for quant slippage modeling)* | **Partial (LP/Pool level)** *(pool reserves/LP flows; no Solana RFQ maker concentration)* | **No** *(on-chain pool/trade data, not aggregator switching)* | **Yes** *(historical on-chain DEX trades & pool states)* | **Yes** *(REST, WebSocket, Snowflake via Kaiko/Amberdata)* | Not public *(enterprise custom)* | **High** |
| **Birdeye / BDS** (`birdeye.so`) | Solana DEX Analytics & Data APIs | **Pre-trade screening + live/historical feeds** | **Partial (Pool-level)** *(exposes `Exit Liquidity` & `Stable Liquidity` totals, not size-specific quote curves)* | **No** *(pool liquidity & wallet money-flow, not RFQ maker share)* | **No** *(token/pool metrics, not meta-router transitions)* | **Yes** *(slot/time liquidity history & OHLCV candles)* | **Yes** *(REST + WebSockets via `bds.birdeye.so`)* | **Yes** *(Free, Lite `\$39`, Starter `\$99`, Premium `\$199`, Business `\$499/mo`, Enterprise)* | **High** |
| **DEX Screener** (`dexscreener.com`) | Multi-Chain Retail DEX Token & Pair Screener | **Pre-trade discovery** | **No** *(headline `liquidity.usd` per pool only)* | **No** | **No** | **No API OHLC** *(UI charts only; no historical candle REST API)* | **Yes** *(keyless public REST: ~300 RPM pairs)* | **Free** *(ad/boost monetized)* | **High** |
| **SolPilled** (`solpilled.com`) *(Adjacent)* | Solana LST Exit-Cost Analytics | **Pre-trade** *(LST instant exit vs. redemption)* | **Yes — LSTs only** *(e.g., 10 / 1k / 10k SOL on BNSOL, JitoSOL, mSOL)* | **No** | **Partial (descriptive)** *(notes CLMM vs. direct vault routing on LSTs)* | **Yes** *(open CC BY 4.0 datasets)* | **Yes** *(free read-only MCP at `solpilled.com/mcp`)* | **Free / Open Data** | **High** |
| **Titan & DFlow** *(Adjacent)* | Meta-Aggregator / Wholesale JIT-RFQ Routers | **Pre-trade quote + Execution** | **No** *(execution optimization, not independent risk reporting)* | **No** *(supply-side order-flow routing)* | **No** *(optimizes execution; conflicted if self-auditing)* | **No** *(community Dune/Bitquery dashboards only)* | **Yes** *(QuickNode/API integrations)* | Fee/wholesale order-flow models *(not flat SaaS)* | **Medium–High** |
| **Gauntlet & Chaos Labs** *(Adjacent)* | Institutional DeFi Protocol Risk Managers | **Pre-trade stress simulation + Real-time Risk Oracles** | **Yes — Protocol/Vault level** *(liquidation slippage & collateral exit caps, e.g., Kamino)* | **Indirect** *(collateral & venue liquidity concentration in risk models)* | **No** *(focuses on lending/perp protocol solvency, not spot RFQ routing)* | **Yes** *(internal simulation backtests & risk reports)* | Enterprise Risk Oracles / protocol governance integrations | Enterprise B2B retainers *(not public)* | **High** |

---

## 3. Detailed Competitor Profiles

### 3.1 Solgraph (`https://solgraph.org/`)
- **Primary Product & Purpose:** Specialized Solana execution intelligence, post-trade Transaction Cost Analysis (TCA), router benchmarking, and ledger microstructure auditing.
- **Target Users:** Wallets, trading systems, routing teams, protocols, and institutional Solana participants auditing realized trade quality.
- **Pre-Trade vs. Post-Trade:** Primarily **post-trade** and historical forensic reconstruction. Reconstructs exact block ordering, pool math, and market conditions around executed swaps.
- **Verified Capabilities:**
  - Benchmarks realized execution quality across Solana routers (explicitly including **Jupiter**, **DFlow**, and custom routers) normalized by pair, size, and market state.
  - Decomposes realized trade cost into quote-to-landing price movement/slippage, routing loss, MEV exposure, priority fees, Jito tips, and hidden wallet/integrator fees.
  - Incorporates exact pool mathematics and state replays across **Jupiter, Meteora (DLMM), Orca, Raydium, Pump.fun, and Jito** for launch/incident/sniping/wash-trading investigations.
- **Position-Specific Exit Risk / Maker Concentration / Route Switching:** Does not publicly offer a self-serve pre-trade exit-resilience workbench or RFQ maker-concentration analyzer; benchmarks realized router performance post-trade.
- **API, Pricing & Evidence Confidence:** No public self-serve pricing table or public REST endpoint catalog verified; access and custom integrations are sales/outreach-led via `contact@solgraph.org`. **Confidence: Medium–High** (primary site capabilities verified; private client tools not publicly inspectable).
- **Strengths vs. Weaknesses / Overlap with EXITIQ:**
  - *Strength:* Realized on-chain truth (exact pool state replays + MEV + landing-rate measurement — things quote-only tools cannot see).
  - *Weakness (relative to EXITIQ's niche):* Focused on *after-the-fact* execution auditing and bespoke B2B engagements rather than accessible pre-trade position-exit diagnostics.
  - *Overlap Risk:* **High strategic adjacency.** Solgraph already owns the exact Solana pool-replay math needed to build a pre-trade exit-risk engine if it chose to move upstream.

---

### 3.2 Jupiter (`https://dev.jup.ag/` · `https://portal.jup.ag/`)
- **Primary Product & Purpose:** Solana's dominant swap aggregator, RFQ network (**JupiterZ**), and end-to-end execution stack (**Swap API V2** and **Ultra API**).
- **Target Users:** Retail Solana traders, wallets, trading bots, DeFi frontends, and market makers integrating into JupiterZ.
- **Pre-Trade vs. Post-Trade:** **Pre-trade quoting + execution** (not independent risk auditing or post-trade analytics).
- **Verified Capabilities:**
  - **Metis (AMM aggregator)** splits swaps across Solana AMM pools; **JupiterZ** connects professional market makers via gRPC (~70 ms typical quote latency, multi-level books, and "Last Look" validation).
  - **Swap V2 (`/swap/v2/order`)** and **Ultra (`/ultra/v1/order`)** return single-shot quotes, route plans, and provider-calculated `priceImpact`.
  - **Published API Pricing (`portal.jup.ag`):** Keyless (`0.5 RPS` / `30 RPM`), Free (`\$0/mo`, `1 RPS`, API key), Developer (`\$25/mo`, `10 RPS`, 25M credits), Launch (`\$100/mo`, `50 RPS`, 100M credits), Pro (`\$500/mo`, `150 RPS`, 500M credits), Enterprise (custom). Ultra API is free with dynamic quota starting at `50 req / 10s` scaling with 24h executed volume (incurring built-in swap/integrator fees).
- **Position-Specific Exit Risk / Maker Concentration / Route Switching:** Returns only a single-point quote and provider `priceImpact` per request. Does **not** run multi-sweep unchained bracketing, null-control jitter baselines, maker-concentration warnings, or cross-venue route-switching diagnostics.
- **Strengths vs. Weaknesses / Overlap with EXITIQ:**
  - *Strength:* Primary liquidity & execution ubiquity on Solana; cheap, fast programmatic access.
  - *Weakness:* **Structural conflict of interest as a self-auditor** — Jupiter optimizes for best single-shot headline quote and execution conversion, not exposing when its own default meta-router quietly shifts `$10k–$53k` exits into a single private "Last Look" RFQ maker (as EXITIQ's Spike 02D documented).

---

### 3.3 Kaiko (`https://www.kaiko.com/`)
- **Primary Product & Purpose:** Institutional cryptocurrency market data provider spanning CEX spot/derivatives and DeFi DEX pools across major chains including Solana. **Completed acquisition of Amberdata**, combining CEX market depth with on-chain DeFi/smart-contract analytics.
- **Target Users:** Institutional asset managers, hedge funds, market makers, banks, index providers, and regulators.
- **Pre-Trade vs. Post-Trade:** **Both** (supplies raw historical and real-time data feeds used by institutional clients for pre-trade slippage modeling, valuation, and post-trade TCA).
- **Verified Capabilities:**
  - Indexes Solana DEX liquidity pools (via base58 pool addresses), swaps, **DEX OHLCV**, and **State Price** metrics evaluating pool reserves and liquidity curves.
  - Strong CEX order-book depth (0.1%–10% depth) and simulated slippage analytics; multi-year historical archives and institutional research reports.
  - Delivery via REST API, WebSocket/gRPC (**Kaiko Stream**), Snowflake shares, and AWS S3.
- **API, Pricing & Evidence Confidence:** Sales-led custom enterprise pricing (no self-serve public checkout). **Confidence: High.**
- **Strengths vs. Weaknesses / Overlap with EXITIQ:**
  - *Strength:* Unmatched institutional trust, compliance pedigree, CEX+DEX breadth, and enterprise cloud distribution (now strengthened by Amberdata).
  - *Weakness:* Expensive enterprise data plumbing ("bring your own quant team"); does not provide an out-of-the-box Solana pre-trade RFQ maker-concentration or meta-router switching diagnostic UI.

---

### 3.4 Amberdata (`https://amberdata.io/` — Acquired by Kaiko)
- **Primary Product & Purpose:** Institutional blockchain, DeFi, and digital-asset market data infrastructure (now operating under Kaiko).
- **Target Users:** Quantitative trading desks, hedge funds, exchanges, custodians, and financial institutions.
- **Pre-Trade vs. Post-Trade:** **Both** (feeds for historical slippage backtesting and live pool liquidity monitoring).
- **Verified Capabilities:**
  - Tracks DEX liquidity pools, TVL, token reserves, on-chain swap logs, historical OHLCV, impermanent loss, and cross-venue liquidity distribution across chains including Solana (Raydium, Orca).
  - REST APIs, low-latency WebSockets, and Snowflake data shares.
- **API, Pricing & Evidence Confidence:** No public self-serve pricing or free tier; enterprise custom pricing via unified Kaiko/Amberdata sales. **Confidence: High.**
- **Strengths vs. Weaknesses / Overlap with EXITIQ:**
  - *Strength:* Granular historical on-chain pool reserve and trade logs for quantitative backtesting.
  - *Weakness:* Raw institutional data feed requiring internal engineering/quant resources; not focused on Solana meta-router behavior or private off-chain RFQ counterparty concentration.

---

### 3.5 Birdeye / Birdeye Data Services (`https://birdeye.so/` · `https://bds.birdeye.so/`)
- **Primary Product & Purpose:** Leading Solana-first (and multi-chain) DEX market analytics terminal and developer Data Services API (**BDS**).
- **Target Users:** Active DeFi traders, wallets, trading bots, token security tools, and Solana dApp developers.
- **Pre-Trade vs. Post-Trade:** Primarily **pre-trade market screening, live price/liquidity lookups, and historical pool/wallet analytics**.
- **Verified Capabilities:**
  - Explicit Solana liquidity endpoints exposing **Total Liquidity**, **Exit Liquidity** (quote-side withdrawable baseline depth in SOL/stablecoins to gate thin/manipulated pools), and **Stable Liquidity** (`POST /defi/v3/liquidity/latest/token`, `GET /defi/v3/liquidity/ohlc/token`, `GET /defi/v3/liquidity/history/pair` by timestamp or Solana slot).
  - Real-time/historical pricing, OHLCV, live trade feeds, and wallet cohort **Money Flow** (`POST /defi/v3/token/money-flow`).
  - **Published Pricing (CU model):** Standard/Free tier, Lite (`\$39/mo`, 2.5M CUs, 15 RPS), Starter (`\$99/mo`, 8M CUs, 15 RPS), Premium (`\$199/mo`, 20M CUs, 50 RPS + WebSockets), Business (`\$499/mo`, 60M CUs, 100 RPS), Growth Autoscale & Enterprise.
- **Position-Specific Exit Risk / Maker Concentration / Route Switching:**
  - *Important Distinction:* Birdeye's `Exit Liquidity` measures **aggregate pool-level withdrawable quote reserves**, NOT position-size-specific multi-venue quote degradation, meta-router switching (Metis → JupiterZ), or private RFQ maker concentration.
- **Strengths vs. Weaknesses / Overlap with EXITIQ:**
  - *Strength:* Massive Solana distribution, affordable transparent self-serve pricing, slot-level historical liquidity snapshots, and strong developer adoption.
  - *Weakness:* Designed as a broad token screener and data API — pool-level `Exit Liquidity` does not tell a treasury whether a `$50k` or `$250k` exit actually routes through public pools or depends on one private RFQ maker.

---

### 3.6 DEX Screener (`https://dexscreener.com/`)
- **Primary Product & Purpose:** Free, high-speed multi-chain DEX token/pair discovery, live charting, and pair analytics dashboard.
- **Target Users:** Retail DeFi/memecoin traders, token communities, and lightweight bots.
- **Pre-Trade vs. Post-Trade:** **Pre-trade token discovery and basic pool screening**.
- **Verified Capabilities:**
  - Free keyless public REST API (`api.dexscreener.com`, ~300 RPM pair/token lookups, ~60 RPM profiles/boosts).
  - Returns `priceUsd`, `priceNative`, headline `liquidity.usd`, rolling volumes (`1h`/`6h`/`24h`), buy/sell counts, FDV/market cap, and DEX venue tag (Raydium, Orca, Pump.fun).
  - **Verified Limitations:** No historical OHLC/candle REST API; WebSockets primarily serve token boosts/profiles rather than tick-by-tick trade streams.
- **Strengths vs. Weaknesses / Overlap with EXITIQ:**
  - *Strength:* Ubiquitous free discovery UX and zero-friction keyless API.
  - *Weakness:* Headline `liquidity.usd` is notoriously misleading for large exits (treats total pool TVL as usable exit depth; zero position-size sensitivity, zero RFQ visibility, zero route-switching or evidence-quality analysis). Minimal real functional overlap with EXITIQ.

---

### 3.7 Adjacent Solana & DeFi Competitors Worth Tracking

1. **SolPilled (`https://solpilled.com/`) — Closest Pre-Trade Exit-Cost Comparable (LST Niche):**
   - Explicitly calculates pre-trade **Exit Cost** for Solana Liquid Staking Tokens (`BNSOL`, `JitoSOL`, `mSOL`, `INF`) at specific position sizes (`10`, `1,000`, `10,000 SOL`) comparing Jupiter quotes vs. protocol redemption value and expressing friction as *"Days of Staking Rewards Lost"*.
   - Publishes open datasets (CC BY 4.0) and a **free, keyless MCP server (`https://solpilled.com/mcp`)**.
   - *Boundary:* Focused narrowly on LST-to-SOL redemption parity; does not analyze general SPL tokens (`JUP`, `RAY`, governance/treasury tokens), RFQ maker concentration, or 6-way routing stability.
2. **Titan (`titan.exchange`) & DFlow (`dflow.net`) — Next-Gen Solana Routers / Wholesale RFQ Layers:**
   - **Titan** operates as a Solana meta-aggregator simulating quotes across multiple aggregators (Argos/Kairos); **DFlow** provides wholesale JIT/RFQ routing via Concurrent Liquidity Programs.
   - *Relevance:* They are **execution venues**, not independent risk auditors — but their rapid adoption proves that **measuring Jupiter alone is insufficient** for long-term Solana exit intelligence.
3. **Gauntlet (`gauntlet.xyz`) & Chaos Labs (`chaoslabs.xyz`) — Enterprise DeFi Economic Risk Managers:**
   - Active on Solana (e.g., Gauntlet curating Kamino vaults using agent-based slippage simulations; Chaos Labs deploying real-time Risk Oracles and withdrawal-surge exit-path monitoring).
   - *Relevance:* Validate that institutional DeFi cares deeply about liquidity exit risk — but operate as high-touch B2B protocol/vault risk managers optimizing lending/liquidation caps rather than a self-serve position-specific spot exit diagnostic tool.

---

## 4. Primary Sources Inspected

- Solgraph: `https://solgraph.org/` (execution intelligence, router benchmarking, microstructure investigations, contact-led access)
- Jupiter Developer Docs & Portal: `https://dev.jup.ag/`, `https://portal.jup.ag/`, `https://jupiterz.jup.ag/` (Swap V2, Ultra, Metis, JupiterZ RFQ, pricing & rate limits)
- Kaiko & Amberdata: `https://www.kaiko.com/`, `https://amberdata.io/` (Kaiko–Amberdata acquisition, Solana DEX pool OHLCV/State Price, REST/gRPC/Snowflake delivery, enterprise sales-led pricing)
- Birdeye Data Services: `https://birdeye.so/`, `https://bds.birdeye.so/` (Total/Exit/Stable Liquidity endpoints, slot liquidity history, Money Flow, CU pricing tiers `\$39–\$499/mo`)
- DEX Screener: `https://dexscreener.com/`, `https://api.dexscreener.com` (keyless free REST API, ~300 RPM pair lookups, no historical OHLC API)
- Adjacent Comparables: `https://solpilled.com/` (`solpilled.com/mcp`), `https://dflow.net/`, `https://titan.exchange` / QuickNode & Dune references, `https://www.gauntlet.xyz/`, `https://chaoslabs.xyz/`
- Internal EXITIQ Baseline: `reports/TECHNICAL_SPIKE_02D_AUDIT_REPORT.md`, `reports/EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md`, `reports/MVP_IMPLEMENTATION_PROGRESS.md`, `reports/EXITIQ_V0_1_SIGNOFF.md`
