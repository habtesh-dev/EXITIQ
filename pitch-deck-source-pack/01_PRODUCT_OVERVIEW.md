# 01 — EXITIQ Product Overview

**Source Pack Component:** `01_PRODUCT_OVERVIEW.md`  
**Prepared For:** 7-Slide Hackathon Pitch Deck (Google NotebookLM Source Pack)  
**Product Name:** EXITIQ — Independent Exit Intelligence  
**Live Production Demo:** `https://exitiq-alpha.vercel.app`  
**GitHub Repository:** `https://github.com/habtesh-dev/EXITIQ`  
**Current Verified Build:** Live Read-Only Phoenix Perpetuals Exit Intelligence MVP (Vercel Hosted Dual-Mode + Local SQLite) + Separated Offline Simulated Spot Simulator + Read-Only Historical Spike 02D Research Archive  
**Primary Evidence References:** `README.md`, `LIVE_DATA_VERIFICATION.md`, `EXITIQ_MVP_USER_FLOW.md`, `FINAL_LIVE_MVP_ACCEPTANCE.md`, `reports/PERPS_HACKATHON_IMPLEMENTATION.md`

---

## 1. What EXITIQ Is

EXITIQ is an **independent, read-only exit-risk and liquidity intelligence product** for Solana markets, built with **live Phoenix Perpetuals integration** as its primary workspace.

Before a trader, vault operator, or risk analyst opens, scales, or unwinds a perpetual position, EXITIQ answers one specific operational question using deterministic calculations on live order-book data:

> *"If I need to close this exact perpetual position right now — Long or Short, at this notional size and leverage — how much visible closing liquidity exists, what is my estimated closing cost, how concentrated is the book, and how does my exit degrade if the market moves against me?"*

EXITIQ is **not** an exchange, **not** a swap router, **not** a wallet, and **not** an execution bot. It connects to **zero wallets**, signs **zero transactions**, and executes **zero orders**. All outputs are deterministic, reproducible calculations grounded in live read-only public REST data from Phoenix Perpetuals (`https://perp-api.phoenix.trade`).

---

## 2. The Problem EXITIQ Solves

### Why Existing Market Liquidity Figures Do Not Answer a Trader's Exit Question

Entering a leveraged perpetual position is easy; exiting a large position cleanly — especially when volatility spikes — is where real losses happen. Existing market screens and dashboards display aggregate figures that **fail to answer a position-specific exit question**:

1. **Headline Market Liquidity & TVL Are Not Directional Closing Depth:**
   - Dashboards typically show a single combined liquidity or TVL number. A trader holding a **$500,000 Long** cannot exit into resting Asks — they must sell exclusively into **resting Bids**. Conversely, a **$500,000 Short** must buy exclusively from **resting Asks**. Aggregate liquidity obscures directional asymmetry.
2. **Mid-Price and Top-of-Book Spread Ignore Position Size:**
   - Top-of-book spread on a Solana perpetual might look tight (`1.67 bps` on `SOL`, or `10.40 bps` on `JUP`), while closing a `$100,000` or `$500,000` position requires walking multiple resting order-book levels. Two markets with similar-looking headline UIs behave radically differently at real size: on `2026-12-07T18:56–18:57 UTC`, closing a `$100,000` Long cost **`+9.89 bps` (`$98.87`)** on `SOL` versus **`+50.29 bps` (`$502.85`)** on `JUP` — **`5.08×` more friction** for the exact same notional size.
3. **Static Snapshots Hide Concentration and Stress Fragility:**
   - Even when visible depth covers `100%` of a position today, liquidity concentrated in just 3 resting price levels (`48.9%` on `SOL` Bids; `59.8%` observed on `JUP` Bids) can evaporate rapidly if a small number of quotes pull. Worse, during an adverse market move, **price drawdown and book-depth thinning happen simultaneously** — widening exit cost at the exact moment collateral equity is shrinking.
4. **Execution Venues Have Structural Conflicts as Risk Auditors:**
   - Trading terminals and swap aggregators are built to maximize order conversion and display clean single-shot headline quotes. They are not designed to highlight concentration warnings, partial-depth failure modes, or explicit limitations of displayed liquidity.

---

## 3. Target Users

EXITIQ is built for participants who care about **exit feasibility before capital is committed or while risk is actively managed**:

- **Active Solana Perpetuals Traders:** Sizing leveraged Long or Short positions across deep (`SOL`, `BTC`, `ETH`) and thinner ecosystem perpetuals (`JUP`, `RAY`, long-tail markets) and checking closing cost across size brackets before entering.
- **DeFi Funds, Vault Operators & On-Chain Treasuries:** Evaluating whether a position size is proportional to visible closing-side book depth and stress-testing unwind friction under adverse shocks.
- **Market-Risk Analysts & Protocol Researchers:** Comparing liquidity structure across markets, saving point-in-time snapshots (locally in SQLite during local development, or in browser `localStorage` on the hosted Vercel demo), and running on-demand reassessments to observe how closing cost, spread, depth, and concentration shift between Solana slots.

*(Note: Target user segments reflect product design intent; EXITIQ has zero claimed commercial customers, partnerships, or revenue at this hackathon stage.)*

---

## 4. Product Positioning

| Dimension | EXITIQ Position |
|---|---|
| **Product Category** | Independent Pre-Trade & Point-in-Time Exit-Risk Intelligence |
| **Primary Live Workspace** | **Perps Exit (Live)** + **Market Explorer** (`115` live active Phoenix Perpetuals markets via `perp-api.phoenix.trade`) |
| **Workflow Architecture** | 6-stage product workflow: Market Discovery → Live Conditions Inspector → Position Builder → Decision-First Exit Report (5 tabs) → Dual-Mode Snapshot History (local SQLite locally; `BROWSER LOCAL STORAGE · THIS DEVICE ONLY · NOT CLOUD STORAGE` on Vercel) → On-Demand Reassessment & Change Detection Diff |
| **Custody & Execution Model** | Strictly **Read-Only** — zero wallet connection, zero private keys, zero transaction building, zero trade execution |
| **Methodology Philosophy** | Deterministic book-walking & stress math + traceable 5-dimension qualitative resilience (**no synthetic 0–100 risk score**, **no AI/ML black box**) |
| **Secondary / Preserved Modules** | Clearly separated **Spot Exit (Simulated Mock Data Only)** and **Historical Research (Archived Spike 02D, 2026-12-05 UTC)** |

---

## 5. What Makes EXITIQ Different

1. **Position-Specific Closing-Side Intelligence (Not Generic Market Stats):** Every calculation is anchored to the user's exact **asset, direction (Long → Bids, Short → Asks), notional size, and leverage/collateral**.
2. **Multi-Size Sensitivity & Adverse Stress Built In:** Automatically evaluates `0.25×`, `0.5×`, `1×`, `2×`, and `4×` position scales alongside 3 explicit adverse-market stress scenarios combining directional price shocks (`±5%`, `±12%`, `±20%`) with visible book-depth haircuts (`-25%`, `-50%`, `-75%`).
3. **No Opaque 0–100 Risk Score:** Instead of collapsing liquidity, cost, concentration, stress, and freshness into one arbitrary number, EXITIQ surfaces **5 traceable resilience dimensions**, each structured across 4 explicit lenses: **Observed**, **Why it matters**, **Evidence** (Solana slot & level count), and **Limitation**.
4. **Honest Data Provenance & Freshness Discipline:** Distinguishes `LIVE PHOENIX`, `STALE CACHE`, `UNAVAILABLE`, `BROWSER LOCAL STORAGE · THIS DEVICE ONLY · NOT CLOUD STORAGE` (hosted Vercel) / `LOCAL SQLITE SNAPSHOTS` (local dev), `SIMULATED MOCK DATA ONLY`, and `HISTORICAL EXPERIMENT ARCHIVE (2026-12-05 UTC)` with explicit badges and disclosures — never fabricating volume, open interest, or guaranteed fills.
5. **On-Demand Snapshot Persistence & Change Detection:** Traders can save validated point-in-time snapshots (browser `localStorage` on hosted Vercel or local SQLite locally) and run `Reassess & Compare` to see a 7-metric signed delta table showing exactly how close cost, depth, spread, concentration, slot, and stress outcomes changed between observations.
