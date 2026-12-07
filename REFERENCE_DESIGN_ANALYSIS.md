# EXITIQ — Reference-Led Design Analysis

**Date:** December 6, 2026  
**Design Goal:** Transform EXITIQ from a loose card-stack web app into an institutional, reference-led Solana exit-intelligence cockpit combining the best analytical workspace patterns of **Hyperliquid**, **TradingView**, and **Coinbase Advanced** — while preserving EXITIQ's approved light institutional palette (`#F6F7F9` / `#FFFFFF` / `#0F4C5C` / `#0F172A`), Concept A brand identity, and strictly read-only non-execution architecture.

---

## 1. Honest Reference Access Disclosure

Because automated Chrome remote debugging (`DevToolsActivePort`) is inactive on this workstation, live interactive DOM rendering of `app.hyperliquid.xyz/trade`, `tradingview.com/chart/`, `coinbase.com/advanced-trade`, and YouTube video playback (`NnuoXwDVsLE`) could not be inspected inside a live Chrome window.

All three product references were inspected directly through published documentation, official help-center guides (including TradingView's *"Getting Started with Supercharts"* `43000746464`), and documented product interface architectures via web search. No live browser screenshots of external platforms are falsely claimed.

---

## 2. Patterns Adopted From Each Reference (And What Was Intentionally Excluded)

### Primary Reference — Hyperliquid (`app.hyperliquid.xyz/trade`)
**Adopted Patterns:**
1. **Unified Top Market Ticker Bar:** Replaces oversized marketing page headings with a single horizontal docked market strip displaying Market Selector, Live Mark Price, Top-of-Book Bid/Ask & Spread, Visible Bid/Ask Depth, 1h Funding & Est. APR, Risk Parameters (`maxLeverage` / `takerFee`), Solana Slot, and Live Freshness — separated by crisp `1px` vertical hairlines.
2. **Three-Zone Analytical Cockpit (`[Main Analytical Stage | Live Order Book | Position Ticket]`):** Mirrors the spatial muscle memory of experienced perpetuals traders on `1440×900` desktop viewports without feeling like a generic admin template.
3. **Live Dual-Sided CLOB Order-Book Ladder:** Utilizes the real `bids` and `asks` already returned by `GET /api/perps/market/:symbol` to render resting Asks (top, subtle crimson cumulative depth bars), a centered Spread & Mark Price divider bar, and resting Bids (bottom, subtle teal cumulative depth bars), visually highlighting the closing side and price levels consumed by the user's hypothetical position.
4. **Full-Width Bottom Analytical Workbench:** Places Stress Analysis, Depth Bands & Concentration, and Exit Resilience Dimensions in a structured lower workspace with instant focus-filter tabs (`All Analytics` | `Stress Analysis` | `Depth & Concentration` | `Resilience & Risks`), modeled on Hyperliquid's bottom Positions/Funding workspace.

**Intentionally Excluded (EXITIQ Boundary):**
- Zero wallet connect, deposit/withdraw USDC, buy/sell execution buttons, limit/market/TWAP order entry, or dark neon trading aesthetics.

---

### Secondary Reference — TradingView (`tradingview.com/chart/` & Supercharts Docs)
**Adopted Patterns:**
1. **Docked Top Chart Toolbar:** Houses analytical metric selectors (`Total Friction (bps)` | `Est. Cost (USD)` | `Book Coverage (%)`) and live legend controls directly inside the chart header bar (`36px`), eliminating decorative card clutter.
2. **Top-Left Dynamic Status Line Readout:** Displays an OHLC-style live analytical readout inside the upper-left of the chart canvas that updates interactively on pointer hover across every size multiplier (`0.25×`–`4×`), showing notional, friction (`bps`), USD cost, VWAP close price, and visible coverage `%`.
3. **Right-Hand Numeric Scale + Pinned Target Value Callout Badge:** Moves the primary Y-axis scale to the **right side** of the plot (TradingView's signature analytical pattern), paired with restrained dashed gridlines and a solid brand-teal `#0F4C5C` callout pill pinned directly to the `1×` Target Position value on the right axis.
4. **Combined Bar + Curve Visual Encoding:** Pairs precision vertical columns (`rx="2"`) with a subtle connecting sensitivity line and target crosshair line so nonlinear friction escalation (and partial-coverage cliffs) are immediately legible without clutter.

**Intentionally Excluded:**
- Drawing-tool sidebars, candlestick/OHLCV price indicators (EXITIQ analyzes exit friction vs. position size, not technical price charting).

---

### Tertiary Reference — Coinbase Advanced (`coinbase.com/advanced-trade`)
**Adopted Patterns:**
1. **Tight Hairline Modular Panel Architecture:** Replaces floating `24px`-spaced rounded cards with tightly docked `6px`-gutter, `1px solid #DCE2EA`, sharp-cornered (`6px` radius) financial panes on a calm `#F6F7F9` frame.
2. **Strict Tabular Monospace vs. Sans-Serif Typographic Discipline:** Pairs crisp system sans-serif for navigation, titles, and plain-language explanations with locked `font-variant-numeric: tabular-nums` monospace across every price, dollar amount, basis-point figure, slot number, and order-book column so digits align vertically across rows.
3. **Order-Book Ladder + Depth-Band Switchability:** Pairs the live Price/Size/Cum USD order-book ladder with a quick **`Ladder` / `Bands`** toggle inside the book pane (and a full Depth & Concentration panel below) so analysts can inspect both granular resting levels and cumulative basis-point bands.
4. **Persistent Right-Side Position Form with Live Previews:** Keeps the hypothetical Position Risk Ticket clean, compact, directional (`Long` teal / `Short` crimson), and immediately adjacent to the live order book and analytical output.

---

## 3. EXITIQ-Original Synthesis (Brand & Safety Preserved)

| Dimension | Reference Inspiration | EXITIQ Implementation |
|---|---|---|
| **Palette** | Institutional light surface clarity | Strict preservation of `#F6F7F9` canvas, `#FFFFFF` panes, `#0F4C5C` brand teal, `#0F172A` primary ink, restrained teal/amber/crimson/blue data semantics |
| **Workspace Density** | Hyperliquid + Coinbase Advanced | `1440px` docked cockpit with `8px` gutters, `48px` app bar, `26px` data-mode rail, and `56px` market ticker strip |
| **Order-Book Intelligence** | Hyperliquid CLOB + Coinbase Ladder | Live Phoenix resting Bids/Asks with cumulative depth bars, consumed-level shading, closing-side indicator, and Top-1/3/5 concentration |
| **Charting** | TradingView Supercharts | Right-aligned Y-axis, target value callout tag, interactive hover status line, and `Friction (bps)` / `Est. Cost (USD)` / `Coverage (%)` toolbar switcher |
| **Risk Integrity** | EXITIQ Core Differentiator | Zero synthetic `0–100` risk score; mandatory non-guaranteed execution, hypothetical stress, and Phoenix unified cross-margin Account Health disclosures preserved everywhere |
