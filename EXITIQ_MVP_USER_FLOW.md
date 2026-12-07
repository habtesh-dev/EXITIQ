# EXITIQ — MVP End-to-End User Flow & Product UX Verification

**Project:** EXITIQ — Independent Solana Exit-Risk & Liquidity Intelligence  
**Verification Date (UTC):** `2026-12-07T18:56:58Z` – `2026-12-07T18:57:29Z`  
**Browser Engine:** Headless Chromium via Chrome DevTools Protocol (`Network.setCacheDisabled: true`, fresh profile)  
**Console Errors / JS Exceptions / Failed Network Requests:** **`0` / `0` / `0`**

---

## 1. End-to-End 11-Step User Workflow Verification Matrix

| Step | User Action | Observed Live Result | Status |
|:---:|---|---|:---:|
| **1** | Open EXITIQ at `/` | Defaults directly to `Perps Exit (Live)` (`#view-perps`), displaying `LIVE PHOENIX PERPS` banner, `115` active markets, and auto-evaluated `SOL $100k Long` report. | **PASS** |
| **2** | Discover & filter live Phoenix markets (`Markets` / `/` shortcut) | `Markets` view renders searchable directory (`115` active markets), category filters (`All`, `Featured Solana`, `Crypto`, `Equities & Other`), and zero fabricated volume/OI. Searching `JUP` narrows cleanly to `1 of 115`. | **PASS** |
| **3** | Inspect live market conditions & freshness | Selecting `JUP` loads right-hand Live Market Conditions inspector: `JUP · $0.2018`, `LIVE · 1s ago`, `$0.2017 / $0.2019` (`10.40 bps` spread), `-0.003461% / 1h` funding, `$476.0k` Bids (`275` lvls) / `$490.4k` Asks (`273` lvls), `Slot #478696340`. | **PASS** |
| **4** | Launch position analysis directly from Market Explorer | Clicking `Analyze an Exit on JUP →` transitions cleanly to `Perps Exit (Live)`, sets `JUP`, fetches live telemetry, and renders `$100,000 Hypothetical LONG Exit Report` (`+50.29 bps` / `$502.85`, `8` lvls walked). | **PASS** |
| **5** | Build hypothetical Long & Short positions across sizes | Tested `SOL` `$100k` Long (`+9.89 bps`, `Resting Bids (Sell)`), `SOL` `$500k` Long (`+12.86 bps`), and `SOL` `$100k` Short (`+6.87 bps`, `Resting Asks (Buy)`). Real-time implied base size, collateral, and closing-side preview update instantaneously. | **PASS** |
| **6** | Understand closing cost & visible liquidity at a glance | Decision-first masthead surfaces `Est. Cost to Close`, `Est. VWAP Close`, `Visible Depth Coverage`, `Top-3 Book Concentration`, and red `PRIMARY RISK` callout banner above the fold. | **PASS** |
| **7** | Inspect order book, concentration, sensitivity & stress | Five decision-oriented tabs (`Exit Summary`, `Order Book & Depth`, `Size Sensitivity`, `Stress Scenarios`, `Exit Resilience`) switch cleanly with URL synchronization (`?view=perps&tab=...`). `Stress Scenarios` displays explicit `Modeled Stress vs. Live Observations` banner and flips shock direction for Short (`+5% / +12% / +20%`). | **PASS** |
| **8** | Review structured qualitative resilience (no synthetic score) | `Exit Resilience` renders `5` cards with `NO 0–100 SCORE` badge and 4 structured lenses (`Observed`, `Why it matters`, `Evidence`, `Limitation`) anchored to live Solana slot `#478696284`. | **PASS** |
| **9** | Save point-in-time snapshot to local SQLite | Clicking `Save Snapshot` executes `POST /api/perps/assessments?save=1`, shows `Saved ✓`, and increments header/ribbon badges (`2` → `3`). | **PASS** |
| **10** | Refresh & compare against previous observation | Clicking `Reassess & Compare` fetches a fresh live Phoenix snapshot and renders the 7-row `Reassessment & Change Detection` diff panel (`IDENTICAL POSITION INPUTS · MARKET CHANGE ONLY` badge + signed deltas + plain-language change summary). | **PASS** |
| **11** | Revisit Saved History & compare A-B snapshots + verify boundaries | `Saved` view displays `LOCAL SQLITE SNAPSHOTS` banner (`data/mvp/exitiq_mvp.sqlite`, cap `250`, not cloud / not continuous monitoring), `3` persisted rows, A-B diff (`Compare Selected (2/2)`), and `Open` loads saved record with explicit `SAVED SNAPSHOT · NOT CURRENT LIVE BOOK` warning banner. `Spot Exit` remains `SIMULATED MOCK DATA ONLY`; `Historical` retains `2026-12-05 UTC` Spike 02D provenance (`39 / 40`, `FkaLnX`). | **PASS** |

---

## 2. Design Reference Inspection Record (Honest Disclosure)

External product references were inspected via headless Chrome prior to finalizing the 6-screen product workflow:

| Reference | Inspection Status | Practical Patterns Adopted |
|---|:---:|---|
| **Phoenix Trade** (`https://www.phoenix.trade/`) & **Phoenix API Docs** (`https://docs.phoenixperpsfunding.com/`) | **Inspected Live** | `/` quick market search convention, slot-anchored telemetry discipline, transparent CLOB ladder legibility, verified API field schemas. |
| **TradingView Supercharts** (`https://www.tradingview.com/chart/`) | **Inspected Live** | Crisp chart axis typography, interactive metric toggle (`Friction (bps)` / `Est. Cost (USD)` / `Coverage (%)`), live status line readout, restrained border hierarchy. |
| **Hyperliquid** (`https://app.hyperliquid.xyz/trade`) | **Partial** *(Top nav & `• Online` footer rendered; inner WebSocket trade pane remained blank under headless Chrome)* | Workspace structural rhythm and compact market-header telemetry bar. |
| **Coinbase Advanced** (`https://www.coinbase.com/advanced-trade`) | **BLOCKED** *(Gated by Cloudflare `"Just a moment..."` verification; not bypassed)* | No live DOM extracted from Coinbase; clean two-column ticket-plus-report layout applied from general institutional UX principles while preserving EXITIQ's approved `#F6F7F9` / `#FFFFFF` / `#0F4C5C` palette. |

---

## 3. Reliable Two-Minute Live Demonstration Script

1. **`0:00–0:20` — Opening Thesis (`/`):** Open `http://127.0.0.1:3000/`. Point out the `LIVE PHOENIX PERPS` banner, live `SOL` mark price, Solana slot number, and the default `$100,000 Hypothetical LONG Exit Report` showing closing cost (`bps` and `USD`), VWAP close, visible depth coverage, Top-3 concentration, and the `PRIMARY RISK` strip.
2. **`0:20–0:45` — Position Direction & Size Sensitivity:** Switch `Long` → `Short` (point out closing liquidity flips from `Resting Bids (Sell)` to `Resting Asks (Buy)`), or click `$500k` and click **`Analyze Exit`** to show non-linear friction growth on the live Phoenix book and the `0.25x – 4x` sensitivity curve.
3. **`0:45–1:10` — Cross-Market Thinness (`Markets`):** Click **`Explore Markets`** (or press `/`), search `JUP`, inspect live JUP book depth and spread on the right, and click **`Analyze an Exit on JUP →`** to contrast JUP's much higher closing friction (~`5×` SOL at `$100k`) on thinner resting depth.
4. **`1:10–1:35` — Adverse Stress & Traceable Resilience:** Open **`Stress Scenarios`** (highlighting the explicit `Modeled Stress vs. Live Observations` banner and Phoenix Cross-Margin Disclosure) and **`Exit Resilience`** (5 structured 4-lens cards, `NO 0–100 SCORE`).
5. **`1:35–2:00` — Local Persistence & Reassessment Diff:** Click **`Save Snapshot`**, then **`Reassess & Compare`** to display the 7-metric change-detection table, and click **`Saved`** to show local SQLite snapshot history cleanly separated from the simulated `Spot Exit` and archived `Historical` Spike 02D research.
