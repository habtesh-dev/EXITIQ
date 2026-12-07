# EXITIQ — Final Institutional Design Refinement Report

**Date:** December 6, 2026  
**Product Identity:** EXITIQ — Independent Exit Intelligence (*"Know your exit before you need it."*)  
**Scope:** High-craft institutional visual & UX refinements exclusively within `public/index.html`, `public/styles.css`, and `public/app.js`. Zero backend, calculation, API, security, test, SQLite, or historical dataset modifications.

---

## 1. Exactly What Changed

### `public/index.html`
- **Overview 5-Second Hero:** Anchored the primary headline directly to `"Know your exit before you need it."` with a concise 2-sentence institutional explanation, one dominant primary CTA (`Launch Live Perps Exit →`), restrained secondary/ghost navigation links, and a crisp 3-pillar proof strip (`Phoenix Perps` · `3 Stress Regimes` · `100% Read-Only`).
- **Elevated Flagship Live Perps Scenarios:** Promoted **Quick Live Phoenix Perps Scenarios** directly beneath the Hero (above the 6-card capability grid) and upgraded the 3 scenarios (`SOL $500,000 Long 5x`, `SOL $500,000 Short 5x`, `JUP $50,000 Long 5x`) into a 3-column institutional scenario launch card grid (`.perps-scenario-grid` / `.scenario-launch-card`).
- **Updated Capability Story:** Aligned the 6 *"What EXITIQ investigates"* cards so perpetual order-book walking, stress haircuts, concentration, and size sensitivity stand coherently alongside the audited Spot & Spike 02D research foundation.
- **Perps Position Risk Ticket:** Upgraded the left Perps builder with a clean `Position Risk Ticket · Read-Only` header, desktop sticky container (`.perps-builder-sticky`), and `$` / `USD` input adornments (`.currency-input-wrap`) on the notional field.

### `public/styles.css`
- **Institutional Geometry & Chrome:** Tightened `--radius` from `10px` to `8px`, added subtle frosted sticky header polish (`rgba(255, 255, 255, 0.94)` + `backdrop-filter: blur(8px)`), refined mode-strip spacing (`6px 24px`, `0.78rem`), and tightened vertical page rhythm (`24px` section gaps).
- **Overview Scenario Cards & Proof Strip:** Added clean flat-surface styling for `.hero-proof-bar`, `.overview-spotlight-head`, `.perps-scenario-grid`, and `.scenario-launch-card` with crisp tabular monospace notionals (`1.45rem`) and subtle border/shadow hover cues (no neon, no gradients).
- **Bid vs. Ask Visible Depth Balance Bar:** Styled `.book-balance-strip`, `.book-balance-track`, `.book-balance-bid` (teal), `.book-balance-ask` (muted crimson), and `.perps-stat-primary` (brand-tinted focal cell for Live Mark Price).
- **Sticky Risk-Ticket & Currency Input:** Styled `.perps-builder-sticky` (`position: sticky; top: 76px` on desktop, reverting cleanly to `static` at `<= 1180px`), `.ticket-header`, and `.currency-input-wrap`.
- **Results Visual Hierarchy:** Added `.kpi-card-focal` (top brand accent on primary Coverage & Total Friction KPIs), left status-accent borders on Resilience Dimension cards (`.dim-card-favorable`, `.dim-card-moderate`, `.dim-card-risk`, `.dim-card-info`), flex layout for `.perps-risk-card` with `78ch` readable line measure, subtle hover feedback on SVG bar groups (`.bar-group`), and an intermediate `@media (max-width: 900px)` breakpoint so `.perps-scenario-grid` stacks cleanly on `768×1024` tablets.

### `public/app.js`
- **Live Market Header Depth Balance:** Added a real-time **Visible Bids vs. Visible Asks** proportional balance bar inside `renderPerpsTelemetryBar()` derived directly from `snapshot.total_bid_depth_usd` and `snapshot.total_ask_depth_usd`, plus `.perps-stat-primary` focus on Live Mark Price.
- **Executive & Depth Clarity:** Applied `.kpi-card-focal` to Visible Book Coverage and Total Est. Exit Friction; added explicit directional side pills (`CLOSING INTO BIDS · SELL` teal vs. `CLOSING INTO ASKS · BUY` crimson) to the Order-Book Depth & Concentration header.
- **Chart, Resilience & Risk Polish:** Added `.bar-group` hover polish and sharper `rx="3"` bars in `renderPerpsSizeSensitivitySvg()`; mapped left status-accent borders onto all 5 Resilience Dimension cards; added explicit `RISK` tags and `.risk-text` readability wrappers to Main Identified Risks.

---

## 2. Visual Issues Resolved

1. **5-Second First-Impression Gap on Overview:** Previously, a first-time hackathon judge saw a generic Spot-leaning headline and had to scroll past a 6-card wall of text before finding the 3 live Phoenix Perps scenarios. Now the tagline headline, 1 dominant CTA, and the 3-column live scenario launch cards communicate the entire product in under five seconds.
2. **Bid/Ask Liquidity Asymmetry Visibility:** Previously, visible Bid and Ask depths were just two separate numbers among six stat boxes; now a crisp Bid vs. Ask proportional balance bar makes order-book skew visible at a glance.
3. **Long-Scroll Form Ergonomics:** Previously, adjusting notional or toggling Long/Short while inspecting lower charts/stress tables required scrolling back to the top of the page. On desktop (`> 1180px`), the compact sticky Position Risk Ticket stays cleanly accessible beside the results stack.
4. **Equal-Weight Card Flatness:** Focal KPI cards (`Visible Book Coverage`, `Total Est. Exit Friction`), directional depth headers (`CLOSING INTO BIDS · SELL` vs. `CLOSING INTO ASKS · BUY`), and status-accented Resilience Dimension cards now create immediate visual hierarchy without clutter or synthetic 0–100 scores.
5. **Tablet (`768×1024`) Scenario Card Crowding:** Adding the `<= 900px` stacking breakpoint ensures the 3 scenario cards never squeeze into narrow columns on tablet viewports.

---

## 3. Remaining Issues & Honest Limitations

1. **Automated Chrome Visual Inspection Not Executed:** Chrome remote debugging (`DevToolsActivePort`) is not active on this machine, so no live rendered screenshots at `1440×900`, `768×1024`, or `390×844` were captured by the agent. **Visual pixel sign-off is not claimed** — please hard-refresh `http://127.0.0.1:3000` (`Ctrl+Shift+R`) to confirm final aesthetics visually.
2. **Static `LIVE MARKET DATA: DISABLED (v0.1)` Initial Pill Copy:** Preserved verbatim in `public/index.html` because `tests/phase2-hardening.test.ts` explicitly asserts its presence in static HTML; dynamically updates to `PHOENIX API: LIVE (READ-ONLY)` / `STALE CACHE` / `UNAVAILABLE` whenever the user views `Perps Exit (Live)`.

---

## 4. Potential Regressions to Check During Visual Review

- **Sticky Risk Ticket Height on Short Desktop Viewports (`1440×900` or `1280×768`):** When the user expands `<details class="subtle-disclosure">` (*"Or specify explicit USDC collateral instead"*) inside `#perps-form`, the sticky sidebar may exceed viewport height slightly; scrolling naturally reveals the bottom submit button, and at `<= 1180px` sticky positioning is disabled (`position: static`).
- **Number Input Spinner Alignment with `USD` Suffix:** Native browser number input up/down arrows sit on the right edge; `padding-right: 48px` reserves room for the `USD` suffix, which is worth a 2-second visual check in Chrome to ensure no overlap on hover.

---

## 5. Final Verification Ledger

| Check | Status | Details |
|---|---|---|
| `node --check public/app.js` | **PASS** | Exit code `0` |
| `npm run typecheck` (`tsc --noEmit`) | **PASS** | `0` TypeScript errors |
| `npm test` (`vitest run`) | **PASS** | **`12 / 12` test files, `110 / 110` tests passed** (zero tests altered) |
| `18 / 18` Historical Dataset SHA-256 Hashes | **PASS** | All `18` files in `data/` matched exact baseline SHA-256 hashes |
| Live Localhost Server (`http://127.0.0.1:3000`) | **PASS** | Confirmed `HTTP 200` on `/`, `/styles.css`, `/app.js` (serving all refined markup/CSS/JS), `/api/perps/markets`, `/api/assets`, `/api/research/spike02d`, and all 5 nav tab IDs present |
| Live Chrome Pixel Rendering Inspection | **NOT PERFORMED** | Blocked by inactive Chrome `DevToolsActivePort` (honestly disclosed; zero fabricated claims) |
