# EXITIQ — Live Data & Calculation Verification Report

**Project:** EXITIQ — Independent Solana Exit-Risk & Liquidity Intelligence  
**Verification Date (UTC):** `2026-12-07T17:53:37Z` – `2026-12-07T18:57:29Z`  
**Live Upstream Source:** Phoenix Perpetuals Public REST API (`https://perp-api.phoenix.trade`)  
**Official Reference Docs Checked:** `https://www.phoenix.trade/learn/trade-perps-with-api`, `https://docs.phoenixperpsfunding.com/`  
**Execution Mode:** Strictly read-only HTTPS `GET` — zero wallet connection, zero signing, zero trade submission, zero on-chain writes.

---

## 1. Capability Verification Matrix (`PASS` / `FAIL` / `BLOCKED`)

| Capability | Status | Concrete Evidence |
|---|:---:|---|
| Live Phoenix Markets Discovery (`GET /v1/view/exchange/markets`) | **PASS** | HTTP `200`, `115` active perpetual markets (`56` active crypto), live slot metadata, `takerFee`, `maxLeverage`, `maintenanceBps` validated by strict Zod schema. |
| Live Phoenix Order Book (`GET /v1/view/orderbook/{symbol}`) | **PASS** | HTTP `200` on `SOL` (`95` bids / `155`–`156` asks) and `JUP` (`275` bids / `273`–`274` asks) with live Solana slots (`#478678461`–`#478696355`). |
| Live Phoenix Mark Price (`GET /v1/market/{symbol}/mark-price`) | **PASS** | HTTP `200` on `SOL` (`$59.83`–`$60.62`) and `JUP` (`$0.2018`–`$0.2023`) with slot-stamped responses. |
| Live Phoenix Funding Rates (`GET /v1/funding/{symbol}/rates`) | **PASS** | HTTP `200` on `SOL` (`0.001166%`–`0.001268% / 1h`) and `JUP` (`-0.003461% / 1h`); non-fatal degradation verified when funding feed is unavailable. |
| Long Bid-Walk & Short Ask-Walk Independent Math Audit | **PASS** | Independently recomputed `6` live cases (`SOL` `$50k`/`$100k`/`$500k` Long, `SOL` `$100k` Short, `JUP` `$50k` Long, `JUP` `$5M` Partial-Depth Long): **exact `0` delta** on VWAP, total friction (bps), and coverage %. |
| Multi-Market & Multi-Size Live Browser Verification | **PASS** | Live Chrome CDP verified `SOL` (`$100k` Long `+9.89 bps`, `$500k` Long `+12.86 bps`, `$100k` Short `+6.87 bps`) and `JUP` (`$100k` Long `+50.29 bps`) on `2026-12-07T18:56:58Z–18:57:16Z`. |
| Freshness States (`LIVE`, `STALE CACHE`, `UNAVAILABLE`) | **PASS** | `LIVE` verified directly; `STALE CACHE` verified both in automated tests (`tests/perps.test.ts`) and during a live transient upstream DNS blip (`ENOTFOUND`, cleanly flagged amber `STALE CACHE · 98s ago`); `HTTP 503 UNAVAILABLE` cold-cache failure verified in `tests/perps.test.ts`. |
| Local SQLite Snapshot Persistence (`perps_assessments`) | **PASS** | Verified live `POST /api/perps/assessments?save=1`, `GET /api/perps/assessments`, and `GET /api/perps/assessments/:id` (`3` snapshots saved, WAL mode, FIFO cap `250`, clearly labeled `LOCAL_SQLITE_SNAPSHOTS`). |
| Live Spot Market Data (Jupiter Swap V2) | **INTENTIONALLY DISABLED (SIMULATED)** | Spot Exit module runs deterministic offline mock simulation (`SIMULATED MOCK DATA ONLY`, `LIVE MARKET DATA: DISABLED (v0.1)`). Clearly separated from Live Phoenix Perps. |
| On-Chain Solana RPC / Direct Account Reading | **NOT IMPLEMENTED** | Live data comes exclusively from Phoenix's public REST API (`perp-api.phoenix.trade`), **not** direct Solana RPC pool/account queries or wallet connections. |

---

## 2. Direct Live Phoenix Upstream Endpoint Audit (`2026-12-07T17:53:37Z`)

All four allowlisted read-only REST endpoints were probed directly against `https://perp-api.phoenix.trade` using IPv4 HTTPS `GET` (no redirects allowed, `2 MiB` ceiling, zero API keys):

| Upstream Endpoint | HTTP | Latency | Live Observed Output |
|---|:---:|---:|---|
| `GET /v1/view/exchange/markets` | `200` | `1,441 ms` | `115` active markets (`SOL`, `BTC`, `ETH`, `JUP`, `RAY`, `kBONK`, etc.) |
| `GET /v1/view/orderbook/SOL` | `200` | `271 ms` | Slot `#478678461` · `95` bids, `155` asks |
| `GET /v1/market/SOL/mark-price` | `200` | `254 ms` | Slot `#478678462` · Live SOL mark price |
| `GET /v1/funding/SOL/rates` | `200` | `1,420 ms` | `fundingRatePercentage: "0.001268"` (`1h` interval) |
| `GET /v1/view/orderbook/JUP` | `200` | `245 ms` | Slot `#478678470` · `275` bids, `274` asks |
| `GET /v1/market/JUP/mark-price` | `200` | `231 ms` | Slot `#478678471` · Live JUP mark price |

*Note on blocked endpoint:* `GET /v1/funding/overview` (`~2.42 MB` payload) is explicitly excluded from `src/perps/phoenix-client.ts`'s allowlist in favor of per-symbol `/v1/funding/{symbol}/rates`.

---

## 3. Independent Exit Calculation Audit (Exact `0` Delta Proof)

### 3.1 Verified Formulas (`src/perps/exit-engine.ts`)
- **Closing-Side Direction Mapping:**
  - **Long position** exits by **selling into resting Bids** (sorted descending by price).
  - **Short position** exits by **buying from resting Asks** (sorted ascending by price).
- **Base Size:** `base_size = notional_usd / mark_price`.
- **Book-Walk VWAP:** Walk closing-side levels `[price_i, size_i]` until `filled_base = base_size` or visible book exhausts:
  - `vwap_close = sum(fill_i * price_i) / filled_base`
  - `coverage_pct = (filled_base / base_size) * 100`
- **Close Cost vs. Mid & Total Friction:**
  - Long: `close_cost_vs_mid_bps = ((mid_price - vwap_close) / mid_price) * 10,000`
  - Short: `close_cost_vs_mid_bps = ((vwap_close - mid_price) / mid_price) * 10,000`
  - `total_estimated_exit_friction_bps = close_cost_vs_mid_bps + taker_fee_bps` (where `taker_fee_bps = 3.5` from live Phoenix market config)
  - `total_estimated_exit_friction_usd = filled_notional_at_mid * (total_estimated_exit_friction_bps / 10,000)`
- **Top-3 Book Concentration (`top_3_levels_share_pct`):** Computed across the **3 largest resting price levels by USD notional** on the closing side (sorted by level USD descending, divided by total visible closing-side book USD) — measuring concentration of total resting depth rather than only the 3 ticks nearest top-of-book.
- **Arithmetic Precision Distinction (Honest Disclosure):**
  - Spot v0.1 (`src/providers/jupiter.ts`, `src/mvp/simulator.ts`) uses strict **`BigInt` atomic integer math** for SPL token units.
  - Phoenix Perpetuals REST API returns floating-point `[price, size]` order-book tuples; `src/perps/exit-engine.ts` therefore uses deterministic IEEE-754 floating-point arithmetic with explicit `roundTo()` precision boundaries, independently verified to **`0` delta** across all 6 live test cases below.

### 3.2 Independent Recomputation Results (`2026-12-07T17:53:37Z`)

| Test Case | Book Slot | Est. VWAP Close | Total Friction (bps) | Est. Friction (USD) | Visible Coverage | Levels Walked | Independent Delta |
|---|---:|---:|---:|---:|---:|---:|:---:|
| `SOL` Long `$50,000` (`5x`) | `#478678478` | `$60.193652` | `8.71 bps` | `$43.52` | `100.0%` | `5` | **`0`** |
| `SOL` Long `$100,000` (`5x`) | `#478678478` | `$60.186826` | `9.84 bps` | `$98.37` | `100.0%` | `5` | **`0`** |
| `SOL` Long `$500,000` (`5x`) | `#478678478` | `$60.159219` | `14.42 bps` | `$720.99` | `100.0%` | `7` | **`0`** |
| `SOL` Short `$100,000` (`5x`) | `#478678478` | `$60.244800` | `6.79 bps` | `$67.89` | `100.0%` | `3` | **`0`** |
| `JUP` Long `$50,000` (`5x`) | `#478678484` | `$0.201614` | `32.74 bps` | `$163.76` | `100.0%` | `7` | **`0`** |
| `JUP` Long `$5,000,000` (`2x`) | `#478678484` | `$0.198921` | `165.89 bps` | `$8,034.40` | **`9.68%` (Partial)** | `275` | **`0`** |

### 3.3 Fresh Live End-to-End Browser Verification (`2026-12-07T18:56:58Z – 18:57:16Z`)

Verified live inside Chromium against `http://127.0.0.1:3000/` with cache disabled:

| Live Run (UTC) | Market & Side | Notional (5x) | Slot | Live Mark | Est. VWAP Close | Total Friction | Visible Coverage | Visible Closing Book |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| `18:56:58Z` | `SOL` Long (Bids) | `$100,000` | `#478696284` | `$59.830` | `$59.807` | **`+9.89 bps`** (`$98.87`) | `100.0%` (`5` lvls) | `$2.73M` (`95` lvls) |
| `18:57:11Z` | `JUP` Long (Bids) | `$100,000` | `#478696340` | `$0.2018` | `$0.2009` | **`+50.29 bps`** (`$502.85`) | `100.0%` (`8` lvls) | `$476.0k` (`275` lvls) |
| `18:57:13Z` | `SOL` Long (Bids) | `$500,000` | `#478696355` | `$59.790` | `$59.759` | **`+12.86 bps`** (`$643.32`) | `100.0%` (`6` lvls) | `$2.72M` (`94` lvls) |
| `18:57:16Z` | `SOL` Short (Asks) | `$100,000` | `#478696355` | `$59.790` | `$59.835` | **`+6.87 bps`** (`$68.79`) | `100.0%` (`3` lvls) | `$3.03M` (`156` lvls) |

**Key Live Insight:** At identical `$100,000` Long notional, closing `JUP` on Phoenix (`+50.29 bps` / `$502.85`) costs **`5.08×`** more than closing `SOL` (`+9.89 bps` / `$98.87`), and scaling `SOL` Long `5×` from `$100,000` to `$500,000` increases total closing friction from `+9.89 bps` (`$98.87`) to `+12.86 bps` (`$643.32`).

---

## 4. Strict Data-Source Separation Boundary Matrix

| Application Surface | Data Label Displayed | Actual Data Source | Live? | Execution? |
|---|---|---|:---:|:---:|
| **Perps Exit (Live)** & **Markets** | `LIVE PHOENIX PERPS` / `LIVE · Ns ago` | `https://perp-api.phoenix.trade` public REST API | **Yes** (Exchange REST) | No |
| **Perps Fallback State** | `STALE CACHE · Ns ago` / `UNAVAILABLE` | In-memory validated cache (`5s` TTL) or `HTTP 503` | Degraded / Offline | No |
| **Stress Scenarios** | `HYPOTHETICAL MODELLED SCENARIOS` | Deterministic shock model applied on top of live book | Modelled on Live | No |
| **Saved Assessments** | `LOCAL SQLITE SNAPSHOTS` | `data/mvp/exitiq_mvp.sqlite` (`perps_assessments`, cap `250`) | Point-in-time Saved | No |
| **Spot Exit** | `SIMULATED MOCK DATA ONLY` | Offline deterministic Mulberry32 simulator (`src/mvp/simulator.ts`) | **No (Simulated)** | No |
| **Historical Research** | `HISTORICAL EXPERIMENT ARCHIVE (2026-12-05 UTC)` | Preserved Spike 02D datasets (`18` immutable files in `data/`) | **No (Archived)** | No |

---

## 5. Remaining Risks & Limitations

1. **Exchange REST vs. On-Chain Truth:** Displayed resting Phoenix order-book levels are point-in-time snapshots from Phoenix's public REST API. Orders can cancel, reprice, or fill ahead of a real trader; EXITIQ estimates do **not** guarantee realized fills.
2. **Single-Venue Live Coverage:** Live perpetuals support covers Phoenix Perpetuals only (`115` active markets). Multi-venue Solana perpetuals (e.g., Drift, Jupiter Perps) are future roadmap items.
3. **Illustrative Single-Position Maintenance Margin:** Stress scenarios derive illustrative single-position maintenance margin from Phoenix's verified `maxLeverage` and `riskFactors.maintenanceBps`, assuming `100%` USDC collateral and zero other positions. Official Phoenix liquidations depend on unified cross-margin Account Health across all positions and unsettled funding.
4. **Transient Upstream Availability:** Upstream DNS or network blips on `perp-api.phoenix.trade` trigger explicit `STALE CACHE` fallback (when warm) or `HTTP 503 UNAVAILABLE` (when cold). This behavior was observed and confirmed working during live testing.
