# 05 — Hackathon Pitch Blueprint & 2-Minute Spoken Script

**Source Pack Component:** `05_HACKATHON_PITCH.md`  
**Prepared For:** 7-Slide Hackathon Pitch Deck (Google NotebookLM Source Pack)  
**Target Event:** Solana Perpetuals & Prediction Markets Hackathon  
**Primary Evidence References:** `LIVE_DATA_VERIFICATION.md`, `EXITIQ_MVP_USER_FLOW.md`, `FINAL_LIVE_MVP_ACCEPTANCE.md`, `reports/PERPS_HACKATHON_IMPLEMENTATION.md`, `reports/PHOENIX_INTEGRATION_EVIDENCE.md`

---

## 1. The Five Core Pillars Strengthened for Judges

| Pillar | Evidence-Backed Narrative Point |
|---|---|
| **1. Problem** | Aggregate market liquidity, TVL, and top-of-book spreads do not answer a trader's position-specific exit question. Closing a `$100k` or `$500k` Long requires walking resting **Bids** (Short → resting **Asks**), where book concentration and simultaneous price/depth stress determine real unwind cost. |
| **2. Differentiation** | Unlike **market dashboards** (Birdeye, DEX Screener) that display aggregate pool stats and **swap aggregators** (Jupiter) built for single-shot execution conversion, EXITIQ is strictly read-only, position-specific, direction-aware, and transparent — exposing size sensitivity (`0.25×–4×`), Top-3 level concentration, adverse stress, and 5 traceable resilience dimensions with **no 0–100 risk score**. |
| **3. Technical Proof** | Live read-only Phoenix Perpetuals REST integration (`115` active markets on `perp-api.phoenix.trade`) deployed publicly at `https://exitiq-alpha.vercel.app`, independently audited to **`0` delta** on live production (`2026-12-08 UTC`) and local (`2026-12-07 UTC`), backed by **`13/13` test files (`116/116` tests PASS)**, `tsc --noEmit` exit `0`, live Chromium E2E (`0` errors), and desktop/mobile responsive QA (`0` overflow). |
| **4. Why Solana** | Solana's high-throughput CLOB perpetuals (Phoenix) publish verifiable slot-anchored order books (`orderbook_slot`, `mark_price_slot`), while exit friction diverges sharply (`5.08×`–`8.77×` observed at `$100k`) between deep benchmark markets (`SOL`) and thinner ecosystem perpetuals (`JUP`, `RAY`, long-tail markets). |
| **5. Hackathon Contribution** | Explicitly separates pre-existing foundation (offline Spot simulator, Dec 5 Spike 02D archive, HTTP security harness) from everything **built specifically during this hackathon**: Phoenix read-only REST client & Zod schemas, deterministic Long/Short book-walk & stress engine, dual-mode snapshot persistence (local SQLite + Vercel stateless/browser `localStorage`) & 7-metric reassessment diff engine, Market Explorer + 6-screen institutional responsive UI, Vercel production deployment (`https://exitiq-alpha.vercel.app`), and automated Perps/Vercel test suites. |

---

## 2. Recommended 7-Slide Hackathon Deck Blueprint

### Slide 1 — EXITIQ: What We Are Building
- **Headline:** **EXITIQ — Independent Exit Intelligence for Solana Perpetuals**
- **Subhead:** Pre-trade and point-in-time exit-risk analysis powered by live, read-only Phoenix Perpetuals order books.
- **Key Points:**
  - Answers one critical question before you trade: *What will it cost to exit this exact position — and how fragile is closing liquidity?*
  - Strictly **read-only**: zero wallet connection, zero signing, zero trade execution.
  - Deterministic book-walking & stress math — no opaque 0–100 scores, no AI black box.
- **Visual:** `pitch-deck-source-pack/screenshots/01_live_sol_perps_workspace.png`

### Slide 2 — The Problem: Entering a Position Is Not the Same as Being Able to Exit It
- **Headline:** **Headline Liquidity Figures Do Not Answer a Trader's Exit Question**
- **Key Points:**
  - **Wrong side of the book:** Combined liquidity/TVL ignores direction — a Long must exit into resting **Bids**; a Short must exit into resting **Asks**.
  - **Spread hides size:** Tight top-of-book spreads (`1.67 bps` on `SOL`, `10.40 bps` on `JUP`) conceal multi-level book walking at `$100k–$500k`.
  - **Concentration & stress compound:** Nearly half of resting depth can sit in just 3 price levels (`48.9%` on `SOL` Bids), and during drawdowns price moves and liquidity thinning hit at the same time.
  - **Empirical motivation (Archived Dec 5, 2026 Spot Research):** In our earlier archived Jupiter spot study (`180` quotes), `39/40` large `$10k–$53k` exits concentrated inside a single private RFQ maker (`FkaLnX`) — proving headline liquidity masks structural exit fragility.

### Slide 3 — Our Solution: Position-Specific Exit-Risk Intelligence
- **Headline:** **Model Your Exit Before Capital Is at Risk**
- **Key Points:**
  - **Explore 115 Live Phoenix Markets** with zero fabricated volume or open interest.
  - **Configure Any Hypothetical Position:** Asset, Long or Short, Notional USD, Leverage or Collateral.
  - **Decision-First Exit Report:** Estimated Close Cost (`bps` & `USD`), VWAP Close, Visible Depth Coverage %, Top-3 Book Concentration, `0.25×–4×` Sensitivity Curve, and 3 Adverse-Market Stress Scenarios.
  - **5 Traceable Resilience Dimensions (No 0–100 Score):** Every card explains *Observed*, *Why it matters*, *Evidence* (Solana slot), and *Limitation*.
  - **Save Locally & Reassess on Demand:** Persist snapshots (in explicitly disclosed browser `localStorage` on hosted Vercel `https://exitiq-alpha.vercel.app`, or local SQLite locally) and run a 7-metric change-detection diff against fresh live books.
- **Visuals:** `02_live_phoenix_market_explorer.png` & `04_exit_resilience_dimensions.png`

### Slide 4 — How It Works: Technical Architecture
- **Headline:** **Deterministic Live Order-Book Engine (Read-Only, Slot-Anchored)**
- **Central Diagram (Use Exact Structure):**
  - **Live Phoenix Market Data** *(Markets · Order books · Mark prices · Funding via `perp-api.phoenix.trade`)*
  - ↓
  - **Position-Specific Analysis** *(Long / Short · Position size · Closing-side liquidity)*
  - ↓ (4 parallel engines)
    1. **Exit Cost** *(VWAP · Estimated friction + verified taker fee)*
    2. **Liquidity** *(Visible depth · Coverage % · Top-3 concentration)*
    3. **Sensitivity** *(Different position sizes `0.25×–4×`)*
    4. **Stress Analysis** *(Hypothetical adverse scenarios `±5% / ±12% / ±20%` + `-25% / -50% / -75%` depth)*
  - ↓
  - **Independent Exit-Risk Insights** *(Understand potential exit costs and risks before acting)*
- **Technical Hardening Footnote:** Strict Zod validation, HTTPS `GET` allowlist, `3xx` redirect refusal, `LIVE` / `STALE CACHE` / `UNAVAILABLE` freshness state machine, `116/116` passing Vitest tests (`13/13` files), Vercel stateless serverless adapter (`api/[...route].ts`), `0` wallet/execution hooks.

### Slide 5 — Live Product: Genuine Screenshots & Verified Numerical Proof
- **Headline:** **Verified Live Phoenix Results (`2026-12-07 UTC`)**
- **Featured Live Comparison Table (Fresh Verified Data):**

| Live Market & Side | Position Size | Slot (UTC) | Est. Closing VWAP | Est. Closing Friction | Visible Coverage | Key Takeaway |
|---|---:|---|---:|---:|---:|---|
| **SOL · Long** (Bids) | `$50,000` | `#478678478` (`17:53Z`) | `$60.193652` | **`8.71 bps`** (`$43.52`) | `100.0%` (`5` lvls) | Baseline deep book |
| **SOL · Long** (Bids) | `$500,000` *(10×)* | `#478678478` (`17:53Z`) | `$60.159219` | **`14.42 bps`** (`$720.99`) | `100.0%` (`7` lvls) | `16.6×` higher USD friction |
| **SOL · Short** (Asks) | `$100,000` | `#478678478` (`17:53Z`) | `$60.244800` | **`6.79 bps`** (`$67.89`) | `100.0%` (`3` lvls) | `45%` cheaper than `$100k` Long (`9.84 bps`) |
| **JUP · Long** (Bids) | `$100,000` | `#478696340` (`18:57Z`) | `$0.2009` | **`50.29 bps`** (`$502.85`) | `100.0%` (`8` lvls) | **`5.08×`** cost of `$100k` SOL Long (`9.89 bps`) |
| **JUP · Long** (Bids) | `$5,000,000` | `#478678484` (`17:53Z`) | `$0.198921` | **`165.89 bps`** (`$8,034.40`) | **`9.68%` (Partial)** | Book exhausted across all `275` levels |

- **Verification Badges:** Live Vercel URL (`https://exitiq-alpha.vercel.app`) · Independent recomputation **`0` delta** (re-verified `2026-12-08 UTC`: `SOL` Long `6.87 bps`, `SOL` Short `8.41 bps`, `JUP` Long `60.26 bps` = `8.77×`) · **`116/116` tests PASS (`13/13` files)** · **Responsive QA PASS (`0` errors, `0` overflow)**.
- **Visuals:** `01_live_sol_perps_workspace.png`, `03_stress_and_sensitivity.png`, `05_reassessment_change_detection.png`

### Slide 6 — Differentiation & Why Solana
- **Headline:** **Independent Exit Intelligence Built for Solana's Order-Book Ecosystem**
- **Differentiation Grid:**
  - *Market Dashboards (Birdeye, DEX Screener)* → Aggregate liquidity & discovery (not directional position-exit math).
  - *Swap Aggregators (Jupiter)* → Single-shot execution routing (optimized for conversion, not independent risk disclosure).
  - *Post-Trade Forensics (Solgraph)* → After-the-fact TCA (after slippage already happened).
  - **EXITIQ** → Pre-trade, read-only, directional, position-specific exit cost, concentration, stress, and reassessment diffs.
- **Why Solana:**
  - Slot-anchored transparent CLOB perpetuals (Phoenix) make deterministic book-walking verifiable down to the Solana slot.
  - Sharp liquidity cliffs across Solana's `115` active Phoenix markets (benchmark `SOL` vs. ecosystem perps like `JUP`/`RAY`) create immediate pre-trade sizing value.
  - Fast block times mean books move quickly — traders need honest freshness badges (`LIVE` / `STALE` / `UNAVAILABLE`) and stress awareness before acting.

### Slide 7 — Vision: EXITIQ as Independent Exit-Intelligence Infrastructure
- **Headline:** **From Single-Venue MVP to Multi-Venue Solana Exit Infrastructure**
- **What We Built During This Hackathon (Verified Today):**
  - Live read-only Phoenix Perpetuals REST client (`115` markets) + Zod validation + freshness/stale/unavailable state machine.
  - Deterministic Long/Short book-walk, VWAP, depth ladder, Top-3 concentration, `0.25×–4×` sensitivity, and 3-scenario adverse stress engine.
  - Dual-mode snapshot persistence (local SQLite locally; explicitly disclosed browser `localStorage` on hosted Vercel `https://exitiq-alpha.vercel.app`) + 7-metric on-demand Reassessment & Change Detection diff engine.
  - Responsive 6-screen institutional web workspace verified across 7 desktop/tablet/mobile viewports.
- **Roadmap (Clearly Framed as Future Work — Not Yet Built):**
  1. **Multi-Venue Perpetuals Coverage:** Expand read-only adapters beyond Phoenix to additional Solana perpetual venues (e.g., Drift, Jupiter Perps) for cross-venue exit comparison.
  2. **Direct On-Chain Solana RPC & Spot Pool Depth:** Add direct on-chain AMM/CLMM reserve ingestion alongside live order books to replace the currently simulated Spot module.
  3. **Longitudinal Regime Analytics & Read-Only Risk API:** Capture multi-regime stress history and expose a read-only exit-risk API for vaults, treasuries, and risk desks.
- **Closing Line:** *Know your exit before you need it — read-only, transparent, and evidence-backed.*

---

## 3. Concise 2-Minute Spoken Pitch (~285 Words · ~1:55–2:00 at Natural Pace)

> **[Slide 1 — 0:00–0:15]**  
> Hi everyone — I'm presenting **EXITIQ**, an independent, read-only exit-intelligence product for Solana perpetuals. EXITIQ connects to zero wallets and executes zero trades. It exists to answer one question before you put capital at risk: *if I need to close this exact position right now, what will it cost, and how fragile is the liquidity?*
>
> **[Slide 2 — 0:15–0:35]**  
> Entering a leveraged position is easy; exiting under size or stress is where traders get hurt. Existing market dashboards show aggregate liquidity or tight top-of-book spreads, but a Long can only exit into resting Bids, and a Short can only exit into resting Asks. Aggregate figures hide how fast slippage scales with size, how concentrated resting depth is, and what happens when price drops and liquidity thins at the same time.
>
> **[Slide 3 & Slide 4 — 0:35–1:05]**  
> During this hackathon, we built a live read-only integration with **Phoenix Perpetuals' public REST API** covering all 115 active markets. When a trader selects a market, direction, notional size, and leverage, EXITIQ's deterministic engine walks the exact closing side of the live slot-anchored order book. It computes closing VWAP, total friction including Phoenix's verified taker fee, visible depth coverage, Top-3 level concentration, a `0.25×` to `4×` size-sensitivity curve, and three adverse-market stress scenarios — presented across five traceable dimensions with **no synthetic 0-to-100 risk score**.
>
> **[Slide 5 — 1:05–1:30]**  
> EXITIQ is live today at `exitiq-alpha.vercel.app`. On live Phoenix books, scaling a SOL Long from `$50,000` to `$500,000` increases closing friction from `8.71` to `14.42` basis points — `$43` to `$721`. At `$100,000` notional, closing a JUP Long costs `50` to `60` basis points — five to nearly nine times more than SOL. And at `$5 million` on JUP, EXITIQ explicitly flags that visible depth covers just `9.68%` of the exit across all 275 resting levels. Users can also save snapshots locally in browser storage on the hosted demo (or SQLite locally) and run on-demand reassessment diffs to see exactly what changed.
>
> **[Slide 6 & Slide 7 — 1:30–2:00]**  
> Unlike market screeners or swap aggregators optimized for trade conversion, EXITIQ is an independent pre-trade risk layer built for Solana's high-velocity CLOB ecosystem — verified by `116` passing automated tests, zero-delta math audits, and responsive live browser QA. Next, we plan to expand read-only adapters across additional Solana perpetual venues and direct on-chain pool liquidity so traders, vaults, and treasuries always know their exit before they need it. Thank you.
