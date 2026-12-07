# EXITIQ — Complete Visual Design Reset (V2) Report

**Scope:** Presentation-layer architectural redesign of EXITIQ (`public/index.html`, `public/styles.css`, `public/app.js` only)  
**Product Identity Preserved:** EXITIQ — *Independent Exit Intelligence* (`#F6F7F9` canvas, `#FFFFFF` surfaces, `#0F4C5C` slate-teal brand accent, `#0F172A` primary ink, Concept A SVG/ICO brand marks)  
**Backend, Calculations, Security & Data:** 100% untouched and verified

---

## 1. Why a Complete V2 Reset Was Needed

Earlier iterations introduced live Phoenix Perpetuals functionality and a three-column cockpit (`Chart | Order Book | Position Ticket`), but visual inspection revealed structural layout issues that prevented the product from feeling calm, cohesive, and institutional:

1. **Cramped Three-Column Proportions:** Squeezing the main analytical stage, live order book, and position risk ticket side-by-side compressed the Position-Size Sensitivity chart, cramped order-book labels, and introduced excessive nested card borders.
2. **Visual Noise in Header & Market Ticker:** The boxed gray primary navigation container competed visually with status badges, and long market dropdown labels wrapped the market header onto awkward multi-line rows on `1440px` desktop.
3. **Fragmented Analytical Hierarchy:** Secondary panels below the fold lacked a clean institutional tab structure, forcing users to scroll through stacked blocks rather than moving intentionally between executive overview, order-book depth, size sensitivity, stress scenarios, and evidence provenance.

Rather than applying another cosmetic polish pass, V2 resets the workspace architecture from first principles around **Hyperliquid's** market workspace discipline, **TradingView's** chart readability, and **Coinbase Advanced's** calm, structured panel hierarchy.

---

## 2. Architectural Changes Delivered in V2

### A. Global Header & Institutional Underline Navigation (`public/styles.css`)
- Replaced the boxed gray navigation pill container with a clean **bottom-border underline navigation bar** (`Overview` | `• Perps Exit (Live)` | `Spot Exit` | `Historical Research` | `Learn & Understand`), freeing horizontal breathing room and aligning the navigation baseline with the header bottom border.
- Retained the EXITIQ Concept A mark, tagline (*Independent Exit Intelligence*), top mode status strip, and read-only status badges (`LIVE PHOENIX` / `PHOENIX API: LIVE (READ-ONLY)` on Perps; `SIMULATED MODE` on Spot; `HISTORICAL ARCHIVE` on Historical Research).

### B. Clean Two-Tier Market Overview Band (`public/index.html`, `public/styles.css`, `public/app.js`)
- **Row 1 (Market Identity & Provenance):** Compact market selector (`SOL · Solana (25x)` across 115 live Phoenix markets), 5 instant market chips (`SOL`, `BTC`, `ETH`, `JUP`, `RAY`), live freshness pill (`LIVE · Ns ago`), explicit `perp-api.phoenix.trade` source chip, Solana slot + UTC timestamp, and `Refresh Live` button — fitting cleanly on a single line at `1440px`.
- **Row 2 (5-Column Hairline-Divided Telemetry Strip):** `LIVE MARK PRICE` (primary focal figure), `TOP OF BOOK & SPREAD`, `VISIBLE LIQUIDITY (BIDS / ASKS)` with an integrated proportional bid/ask balance bar, `LATEST FUNDING RATE` (+ est. APR), and `PHOENIX RISK PARAMS` (`Max Leverage · Taker Fee` + illustrative MMR).

### C. Balanced Two-Column Assessment Workspace (`336px` Sticky Rail + `~980px` Analytical Stage)
- **Left Rail (`336px` sticky — Position Risk Ticket):** Clean institutional order-ticket ergonomics adapted strictly for read-only risk modeling:
  - Solid directional segmented toggle (`Long · Sell into Bids` in `#0F4C5C` vs. `Short · Buy from Asks` in `#991B1B`).
  - Currency-framed Position Notional input (`$` / `USD`) with 5 one-click presets (`$25k`, `$100k`, `$500k`, `$1M`, `$2.5M`).
  - Leverage input bounded by Phoenix market max leverage with 4 quick presets (`1x`, `3x`, `5x`, `10x`).
  - Live 2-row summary box (`Implied Base Size` + `Est. Collateral`) updated immediately on input change.
  - Collapsible `Entry price & explicit collateral (optional)` disclosure to keep the default ticket calm.
  - Full-width `Assess Perpetual Exit` primary CTA and explicit read-only disclaimer (*No wallet, no execution, not a guaranteed fill*).
- **Right Analytical Stage (`minmax(0, 1fr)`, ~`980px` on `1440px` desktop):**
  1. **Executive Assessment Masthead:** Displays position title, liquidity depth verdict pill, `Copy Perps Exit Summary` button, 4 spacious hairline-divided KPIs (`Total Est. Friction`, `Est. VWAP Close`, `Visible Coverage`, `Top-3 Book Share`), a left-bordered executive verdict statement, and a compact inline position/slot provenance strip.
  2. **5-Tab Institutional Analytical Workspace:**
     - **Exit Overview:** Full-width TradingView-style `Position-Size Sensitivity (0.25x – 4x)` chart with metric switcher (`Friction (bps)` | `Est. Cost (USD)` | `Coverage (%)`), interactive hover status bar, right-aligned Y-axis scale, and solid `#0F4C5C` right-axis `1x Target` callout badge — paired below with a balanced 2-column split showing the **Live Phoenix Order Book** (7 levels per side) alongside an **Adverse Stress Snapshot** with direct jump links to full tabs.
     - **Liquidity & Depth:** Expanded 12-level **Live Phoenix CLOB Order Book** (asks descending, spread/mark divider, bids ascending, proportional depth bars, and consumed-level left highlights) paired with **Closing-Book Level Concentration** (Top 1 / Top 3 / Top 5 share bars) and the **Cumulative Depth by Distance from Mid** ladder table.
     - **Position Sensitivity:** Full-width TradingView-style sensitivity chart paired directly with the complete `0.25x`–`4x` numeric sensitivity breakdown table.
     - **Stress Analysis:** Full 3-scenario adverse stress table (`Mild Adverse Move`, `Sharp Volatility Shock`, `Severe Liquidity Crunch`) with explicit price-move and depth-haircut assumptions, stressed mark price, coverage, close cost vs. mid, stressed PnL, estimated equity, illustrative single-position MM status/buffer, and prominent Phoenix Cross-Margin Disclosure callout.
     - **Resilience & Evidence:** All 5 **Exit Resilience Dimensions** (`NO 0-100 SCORE`), structured **Main Identified Risks & Structural Limitations**, 6-cell **Live Data Freshness & Evidence Provenance** grid (upstream host, freshness status, UTC timestamp, order-book slot, mark-price slot, queried endpoints), and complete execution/margin/stress disclaimers.

---

## 3. Exact Files Modified

Only the three approved presentation-layer files were edited (plus these two markdown reports):

| File | Role of Changes |
| :--- | :--- |
| `public/index.html` | Rebuilt `#view-perps` into the 2-tier Market Overview Band and 2-column Position Risk Ticket + Analytical Stage shell; preserved all Spot, Overview, Historical Research, Learn & Understand views and all existing DOM IDs/contracts. |
| `public/styles.css` | Upgraded `.primary-nav` to institutional underline tabs; added the `.v2-*` layout, typography, market band, ticket, order-book column, and 5-tab workspace rules; updated `<= 1180px` and `<= 640px` responsive breakpoints; preserved all existing Spot, Historical, and test-asserted selectors. |
| `public/app.js` | Implemented the 5-column Market Overview renderer, reusable `buildLiveOrderbookLadderHtml`, spacious `880×290` TradingView-inspired `renderPerpsSizeSensitivitySvg`, Executive Assessment Masthead, 5-tab analytical workspace renderer, 3-decimal mid-range price formatting (`fmtPrice`), and read-only URL view/tab deep-linking (`?view=...&tab=...`). |

**Untouched & Verified Protected Assets:**
- `src/` (backend server, Phoenix read-only client, schemas, perps exit engine, Spot simulator, security middleware) — **0 changes**
- `tests/` — **0 changes**
- `data/mvp/exitiq_mvp.sqlite*` — **0 changes**
- `data/` (`18` historical Spike 01 / 02A / 02B / 02D files) — **0 changes (18/18 SHA-256 hashes verified identical)**
- `package.json` / `package-lock.json` — **0 changes**

---

## 4. Real Visual QA Inspection & Defects Caught / Fixed

Because Chrome DevTools remote debugging (`DevToolsActivePort`) was unavailable in this environment, real visual QA was performed by launching local Chrome headless (`chrome.exe --headless=new`) directly against the running live server (`http://127.0.0.1:3000`, fetching live Phoenix API order books and mark prices) and inspecting every rendered PNG screenshot pixel-by-pixel across **3 iterative QA rounds**.

### Views & Viewports Visually Inspected
- **Desktop (`1440×900` & `1440×1180`):** Overview, Perps Exit (`Exit Overview`, `Liquidity & Depth`, `Position Sensitivity`, `Stress Analysis`, `Resilience & Evidence`), and Historical Research (`Spike 02D`).
- **Tablet (`768×1024`):** Perps Exit responsive stacking (3-column telemetry grid, full-width Position Risk Ticket, clean horizontal navigation).
- **Mobile (`@media (max-width: 640px)`):** Rendered at `390×844` and `500×920`.
  - *Honest Environment Note:* On Windows, `chrome.exe --headless=new --window-size=390,844` enforces Chromium's native desktop minimum layout viewport width (~`500px`) while cropping the captured PNG surface to `390px`. Rendering at `500×920` (which still triggers `@media (max-width: 640px)`) confirmed the full single-column mobile layout with zero clipping and clean card borders.

### Visual Defects Caught & Fixed During Inspection
1. **Order-Book Column Overlap (Fixed):** In Round 1, `<div class="ob-depth-fill">` sat as the first DOM child inside `.ob-row`, shifting `:nth-child(2)`/`:nth-child(3)` alignment onto Price and Size so Size and Cumulative USD touched (`6,463.8$1.24M`). Fixed with explicit `.ob-col-price` (`left`), `.ob-col-size` (`right`), `.ob-col-cum` (`right`), and `gap: 8px`; verified cleanly separated in Round 2 (`$62.050 | 6,463.8 | $1.25M`).
2. **Desktop Market Bar Wrapping (Fixed):** In Round 1 at `1440px`, verbose `<option>` labels (`SOL · Solana (Max 25x · Taker 3.5 bps)`) pushed the freshness cluster onto a second row. Shortened option labels to `SOL · Solana (25x)` and capped `.v2-market-select` at `max-width: 230px`; verified single-row alignment in Round 2.
3. **Sub-Cent VWAP Rounding & Minor Copy Clutter (Fixed):** `fmtPrice` previously rounded SOL prices to 2 decimals (`$62.00 vs $62.00`), hiding real sub-cent closing impact. Updated `fmtPrice` to 3 decimals for prices `< $500` (displaying e.g. `$61.825 vs $61.830 mark`), removed a duplicate outer `Closing-Book Concentration` heading on `Liquidity & Depth`, and cleaned the chart X-axis label to `1x Target`.
4. **Responsive Grid Track Min-Content Expansion (Fixed):** Replaced bare `grid-template-columns: 1fr` with `minmax(0, 1fr)` on `.v2-workspace-grid`, `.v2-split-overview`, `.v2-metrics-grid-5`, `.v2-exec-kpi-row`, and `.v2-provenance-grid`, and added `min-width: 0; max-width: 100%` on `.v2-surface`, `.v2-subcard`, `.v2-ticket-rail`, `.view-section`, and `.page-shell`, plus `overflow-x: clip` on `html` and `body`. Verified clean single-column rendering under `@media (max-width: 640px)` in Round 3.

---

## 5. Automated Verification Ledger (Post-Final Edit)

| Check | Command | Result |
| :--- | :--- | :--- |
| Frontend JS syntax | `node --check public/app.js` | **PASS (exit 0)** |
| TypeScript typecheck | `npm run typecheck` (`tsc --noEmit`) | **PASS (exit 0)** |
| Full automated test suite | `npm test` (`vitest run`) | **PASS — 12/12 test files, 110/110 tests** |
| Historical dataset integrity | SHA-256 verification across `data/` | **PASS — 18/18 files unchanged** |
| Read-only & zero-execution boundary | `tests/perps.test.ts` + `tests/security.test.ts` | **PASS — zero wallet/signing/execution hooks** |

---

## 6. Remaining Honest Limitations

- **Narrow-Phone Emulation (`390px` exact viewport):** While CSS rules for `<= 640px` are single-column with `minmax(0, 1fr)` and verified pixel-clean at `500px` native Chrome headless width, true `390px` device emulation via Chrome DevTools Protocol was not available in this session due to `DevToolsActivePort` unavailability.
- **Read-Only Live Snapshot Nature:** Displayed Phoenix order books, VWAP closing estimates, and stress scenarios are point-in-time read-only snapshots from `perp-api.phoenix.trade` — they are not guaranteed fills, not official Phoenix cross-margin liquidation prices, and never execute trades.
