# EXITIQ V2 — Reference Design Comparison Report

**References Studied:**
1. **Hyperliquid** (`https://app.hyperliquid.xyz/trade`) — Primary market workspace & order-book reference
2. **TradingView** (`https://www.tradingview.com/chart/` and Supercharts documentation) — Secondary analytical chart & scale reference
3. **Coinbase Advanced** (`https://www.coinbase.com/advanced-trade`) — Tertiary interface organization & form ergonomics reference

> **Honest Methodology Disclosure:** External reference sites were studied through official product documentation and published interface architecture (`search_web`), rather than live rendered Chrome screenshots. EXITIQ V2 itself was rendered and inspected directly via local headless Chrome screenshots against `http://127.0.0.1:3000`. No logos, proprietary layouts, dark-mode palettes, or trade-execution mechanisms were copied.

---

## 1. Side-by-Side Architectural Comparison

| Design Dimension | Hyperliquid | TradingView | Coinbase Advanced | EXITIQ V2 Implementation |
| :--- | :--- | :--- | :--- | :--- |
| **Overall Layout Grid** | Dense multi-pane dark terminal (market bar + chart + order book + order ticket + bottom positions drawer) | Edge-to-edge analytical chart canvas with minimal toolbars and docked right scale | Calm, modular light/dark layout separating market context, order form, and analytical views with restrained hairlines | **Balanced 2-column institutional light workspace** (`336px` sticky left Position Risk Ticket + `~980px` right Analytical Stage) beneath a full-width 2-tier Market Overview Band |
| **Header & Navigation** | Compact top bar with inline market tabs and wallet connect | Clean top toolbar separating symbol, intervals, indicators, and settings | Crisp flat underline tabs with minimal chrome and clear active state | **Flat institutional underline navigation** (`Overview`, `Perps Exit (Live)`, `Spot Exit`, `Historical Research`, `Learn & Understand`) with explicit read-only mode strip & status badges — zero wallet connect |
| **Market Context Strip** | Single high-density horizontal ticker showing Mark, Oracle, 24h Change, Funding/Countdown, Open Interest | Symbol header with OHLC status line above chart | Clean horizontal market stats strip with consistent typography and dividers | **2-Tier Market Overview Band:** Row 1 = selector (`115` Phoenix markets) + 5 quick chips + live freshness/slot provenance + refresh; Row 2 = 5-column hairline-divided strip (Mark, Top of Book/Spread, Visible Liquidity + Bid/Ask bar, Funding + APR, Phoenix Risk Params) |
| **Analytical Chart Design** | Embedded price/candle chart | **Right-aligned Y-axis scale**, horizontal price-level badge on the right axis, top-left dynamic hover status bar, uncluttered gridlines, tabular figures | Clean lightweight charts with clear timeframe/metric toggles | **Spacious `880×290` Position-Size Sensitivity Chart:** right-aligned Y-axis scale, dashed `1x Target` reference line ending in a solid `#0F4C5C` right-axis badge, top hover status readout, `Friction (bps)` / `Est. Cost (USD)` / `Coverage (%)` switcher, and 3-color coverage legend |
| **Order Book Presentation** | Tight mono ladder: asks descending in red, mid/spread bar, bids ascending in green, horizontal cumulative depth shading | N/A (chart-first) | Clear 3-column order book (`Price`, `Size`, `Total`) with subtle depth fills and crisp alignment | **Live Phoenix CLOB Ladder:** asks descending in muted crimson, spread & mark divider with active close-side tag (`SELLING BIDS` / `BUYING ASKS`), bids ascending in slate-teal, right-aligned cumulative depth fills, and left-edge accent markers highlighting exact levels consumed by the hypothetical close |
| **Position Input Form** | Trade execution ticket with Buy/Sell toggle, size, leverage slider, margin mode, and Place Order CTA | N/A | Clean segmented Buy/Sell tabs, currency-prefixed input with quick presets, collapsible advanced options, summary box | **Read-Only Position Risk Ticket:** solid directional Long/Short toggle, `$`/`USD` notional field + 5 presets (`$25k`–`$2.5M`), leverage + 4 presets, live 2-row `Implied Base Size` / `Est. Collateral` preview, collapsible optional entry/collateral section, and explicit `Read-Only` / `Assess Perpetual Exit` boundary |
| **Depth & Risk Exploration** | Bottom tabbed drawer (`Positions`, `Open Orders`, `Trade History`, `Funding`) | Bottom strategy tester / screener tabs | Tabbed order & fill drawers | **5-Tab Institutional Analytical Workspace** docked below the Executive Assessment Masthead: `Exit Overview` \| `Liquidity & Depth` \| `Position Sensitivity` \| `Stress Analysis` \| `Resilience & Evidence` |

---

## 2. What EXITIQ V2 Adopted, Adapted, and Deliberately Rejected

### Adopted (Proven Institutional Patterns)
- **From Hyperliquid:**
  - Slot-anchored market telemetry strip separating live mark price, top-of-book spread, visible liquidity imbalance, funding rate, and venue risk parameters.
  - True CLOB order-book ladder anatomy (descending asks, centered spread/mark divider, ascending bids, cumulative horizontal depth shading, tabular monospace alignment).
  - Tabbed analytical workbench below the primary summary so deep inspection never clutters the executive view.
- **From TradingView:**
  - Right-aligned Y-axis scale with a solid accent callout badge anchoring the user's `1x Target` position size.
  - Persistent top-left interactive status bar updating dynamically as the user hovers across `0.25x`, `0.5x`, `1x`, `2x`, and `4x` points.
  - Segmented metric toggles (`Friction (bps)` | `Est. Cost (USD)` | `Coverage (%)`) directly inside the chart header.
- **From Coinbase Advanced:**
  - Calm, high-contrast light surface hierarchy (`#F6F7F9` canvas, `#FFFFFF` cards, hairline `#DCE2EA` dividers, generous whitespace).
  - Clean flat underline tab navigation rather than nested gray pill bars.
  - Structured input ticket with currency framing, quick-select size presets, compact live summary preview, and progressive disclosure for optional overrides.

### Adapted to EXITIQ's Independent Intelligence Identity
- **Order Ticket → Position Risk Ticket:** Retains institutional ticket ergonomics while removing all execution language, wallet selectors, and order-type toggles — explicitly labeled `HYPOTHETICAL POSITION · Read-Only`.
- **Order Book → Consumed-Liquidity Visualizer:** Rather than acting as a click-to-fill trading ladder, EXITIQ highlights the exact resting Phoenix CLOB price tiers that a hypothetical Long or Short close would walk through, linking directly to concentration metrics (Top 1 / Top 3 / Top 5 share) and bps-from-mid cumulative depth bands.
- **Executive Assessment Masthead:** Introduces an institutional risk-desk summary layer above the 5 analytical tabs so traders and judges can read `Total Est. Friction`, `Est. VWAP Close`, `Visible Coverage`, and `Top-3 Book Share` in under two seconds before drilling down.

### Deliberately Rejected (Preserving Trust & Positioning)
- **Dark Neon / Crypto Casino Aesthetics:** Rejected in favor of EXITIQ's approved high-contrast light institutional palette (`#F6F7F9` / `#FFFFFF` / `#0F4C5C` / `#0F172A`), keeping dense financial tables readable in daylight and presentation environments.
- **Cramped 3-Column Layout:** Rejected after V1 showed that placing a chart, order book, and ticket side-by-side compressed analytical charts and labels; moving to a balanced 2-column layout (`336px` rail + `~980px` stage) restored chart authority and order-book legibility.
- **Synthetic 0–100 Risk Scores & Fake Execution Claims:** Rejected in favor of 5 traceable resilience dimensions (`NO 0-100 SCORE`), explicit Solana slot provenance, and clear non-guaranteed-fill and illustrative cross-margin disclosures.
- **Wallet Connection, Signing, or Order Submission:** Strictly absent across all UI and backend layers.

---

## 3. Before (V1 Three-Column Cockpit) vs. After (V2 Two-Column Institutional Workspace)

| Area | V1 (Prior Attempt) | V2 (Current Reset) |
| :--- | :--- | :--- |
| **Primary Workspace Grid** | 3 narrow columns (`Chart \| Order Book \| Ticket`) fighting for horizontal width | Balanced 2-column grid (`336px` sticky Ticket + `~980px` Analytical Stage) |
| **Navigation Chrome** | Boxed gray segmented container competing with status badges | Clean flat underline tabs aligned to the header baseline |
| **Market Header** | Wrapped onto 2 lines at `1440px` due to verbose dropdown labels | Clean 2-tier band: single-row market/freshness top bar + 5-column hairline-divided telemetry strip |
| **Sensitivity Chart** | Compressed horizontally inside a narrow center column | Spacious `880×290` TradingView-style chart with right-aligned Y-axis, `1x Target` badge, and 3-metric switcher |
| **Order Book Readability** | Narrow column with tight spacing | Full-width columns with explicit `.ob-col-price`/`.ob-col-size`/`.ob-col-cum` alignment and zero text collisions |
| **Deep Analysis Organization** | Stacked vertical sections requiring long scrolling | Clean 5-tab institutional workspace (`Exit Overview` \| `Liquidity & Depth` \| `Position Sensitivity` \| `Stress Analysis` \| `Resilience & Evidence`) |
| **Price Precision** | 2-decimal rounding masked sub-cent SOL closing impact (`$62.00 vs $62.00`) | 3-decimal mid-range precision surfaces real book-walk impact (`$61.825 vs $61.830 mark`) |
