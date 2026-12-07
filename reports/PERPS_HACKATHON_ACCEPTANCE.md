# EXITIQ Perps — Hackathon Acceptance & Verification Report

**Product:** EXITIQ — Independent Perpetual Position Exit Intelligence  
**Date:** December 6, 2026  
**Acceptance Verdict:** **READY FOR LOCALHOST HACKATHON DEMONSTRATION (LIVE READ-ONLY PHOENIX PERPS VERIFIED; SPOT & HISTORICAL BASELINE 100% PRESERVED)**

---

## 1. Automated Verification Summary

| Check | Scope | Result | Details |
|---|---|---|---|
| **JS Frontend Syntax** | `node --check public/app.js` | **PASS** | Zero syntax errors |
| **TypeScript Compile** | `npm run typecheck` (`tsc --noEmit`) | **PASS** | `0` errors across all `src/` (including `src/perps/*`) and `tests/` |
| **Automated Test Suite** | `npm test` (`vitest run`) | **PASS** | **`12 / 12` test files, `110 / 110` tests passed** (`100 / 100` existing Spot/Historical/Security/Phase 3B tests + `10 / 10` new Perps tests) |
| **Live Phoenix Read-Only API** | Real `https://perp-api.phoenix.trade` via EXITIQ server | **PASS** | Verified `115` active markets (`56` crypto), live `SOL` telemetry (`slot 478301444`), and 5 live `POST /api/perps/assessments` runs (`SOL` Long/Short `$50k` & `$500k` + `JUP` Long `$50k`) |
| **Historical Dataset Integrity** | SHA-256 verification of `data/` | **PASS** | **`18 / 18` historical Spike 01–02D datasets bit-for-bit unchanged** |
| **Read-Only & Security Guardrails** | Allowlist, CSRF, 64 KiB cap, zero wallet/signing | **PASS** | Verified `415`, `403`, `413`, `.strict()` Zod `400`, `3xx` redirect refusal, and zero execution/wallet code in frontend & backend |

---

## 2. Live vs. Simulated / Estimated Boundary Matrix

| Capability | Classification | Source / Basis |
|---|---|---|
| Phoenix market list, `maxLeverage`, `takerFee`, `riskFactors` | **Live Read-Only** | `https://perp-api.phoenix.trade/v1/view/exchange/markets` |
| Phoenix order-book Bids/Asks & Solana `orderbook_slot` | **Live Read-Only** | `https://perp-api.phoenix.trade/v1/view/orderbook/{symbol}` |
| Phoenix live Mark Price & `mark_price_slot` | **Live Read-Only** | `https://perp-api.phoenix.trade/v1/market/{symbol}/mark-price` |
| Phoenix latest Funding Rate & interval | **Live Read-Only** | `https://perp-api.phoenix.trade/v1/funding/{symbol}/rates` |
| VWAP close price, coverage %, exit friction, concentration, size curve | **Analytical Estimate on Live Book** | Deterministic book-walking on point-in-time visible snapshot (NOT a guaranteed fill) |
| Adverse market stress scenarios (`±5%/-25%`, `±12%/-50%`, `±20%/-75%`) | **Hypothetical Stress Estimate** | Explicit analytical shocks applied to live book & mark price |
| Single-position maintenance margin buffer | **Illustrative Single-Position Estimate** | Derived strictly from verified `maxLeverage` + `maintenanceBps`; NOT official Phoenix cross-margin Account Health |
| Spot Exit Assessment tab (`JUP`, `RAY`, `JitoSOL`) | **Simulated Mock Data (Preserved v0.1)** | Offline deterministic simulator (`LIVE MARKET DATA: DISABLED (v0.1)`) |
| Historical Research · Spike 02D tab (`JUP` & `RAY`) | **Historical Archive (Preserved v0.1)** | Audited `2026-12-05 UTC` Jupiter quote snapshots (`18` immutable files) |

---

## 3. Known Limitations & Explicit Non-Claims

1. **Single-venue live scope (Phoenix Perpetuals):** Live perpetual exit intelligence currently integrates Phoenix Perpetuals (`perp-api.phoenix.trade`). Multi-venue Solana perps comparison (e.g., Drift, Jupiter Perps) is a natural post-hackathon extension, not claimed in this build.
2. **Visible book ≠ guaranteed execution:** Point-in-time resting order-book depth does not guarantee fill prices under latency, order cancellations, queue priority, MEV, or sudden volatility.
3. **Illustrative margin vs. unified cross-margin:** Official Phoenix liquidations depend on account-wide unified cross-margin Account Health across all positions, collateral types, and open orders. EXITIQ never connects to wallets or computes official cross-margin liquidation prices.
4. **Manual browser visual check pending restart:** Interactive browser rendering of the new `Perps Exit (Live)` tab has been verified via static/syntax checks, live backend HTTP responses, and automated DOM-hook tests, but has **not** yet been inspected inside a live Chrome window because an earlier server instance was already occupying `127.0.0.1:3000` (`data/mvp/exitiq_mvp.sqlite` lock). Restarting the local server and visually walking through the `Perps Exit (Live)` tab before recording the hackathon demo video is recommended.
5. **Localhost demonstration only (`PUB-OPS-01` retained):** EXITIQ remains loopback-only (`127.0.0.1`) with no public deployment or live wallet execution.

---

## 4. Demo Startup Instructions (Localhost)

> **Important:** If an earlier EXITIQ v0.1 server process is still running on `127.0.0.1:3000`, stop it first (`Ctrl+C` in its terminal) so the server loads the newly added `/api/perps/*` routes and updated frontend assets.

1. Start the local server from the project root:
   ```powershell
   npm run mvp:start
   ```
2. Open `http://127.0.0.1:3000` in your browser.
3. Click **`Launch Live Perps Exit (Phoenix)`** on the Overview hero (or the **`Perps Exit (Live)`** tab in the top navigation).
4. Observe the pine-teal **`LIVE PHOENIX PERPS · READ-ONLY`** banner, live `SOL` mark price/slot/bid-ask depth/funding telemetry bar, and default `$100,000` Long assessment.
5. Demonstrate key workflows:
   - Toggle **Long** vs. **Short** on `SOL` and compare `$50,000` vs. `$500,000` vs. `$2,500,000` (shows size sensitivity curve, depth ladder coverage bars, and stress scenarios).
   - Switch to **`JUP`** (`$50,000` Long) to contrast thinner Solana perpetual order-book concentration (`~60%` top-3 concentration) and stressed close cost against `SOL`.
   - Click **`Copy Perps Exit Summary`** to export a clean plain-text risk summary.
   - Switch to **Spot Exit (Simulated)** and **Historical Research** tabs to show seamless mode-banner switching and full preservation of EXITIQ v0.1.
