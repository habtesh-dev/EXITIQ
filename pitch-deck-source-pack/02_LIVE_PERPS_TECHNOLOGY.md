# 02 — Live Perpetuals Technology & Architecture

**Source Pack Component:** `02_LIVE_PERPS_TECHNOLOGY.md`  
**Prepared For:** 7-Slide Hackathon Pitch Deck (Google NotebookLM Source Pack)  
**Primary Code & Evidence References:** `src/perps/phoenix-client.ts`, `src/perps/exit-engine.ts`, `src/perps/phoenix.schema.ts`, `src/mvp/server.ts`, `src/mvp/database.ts`, `api/[...route].ts`, `vercel.json`, `reports/PHOENIX_INTEGRATION_EVIDENCE.md`, `LIVE_DATA_VERIFICATION.md`

---

## 1. Central Architecture Diagram — How EXITIQ Works

> **Pitch Deck Note (Recommended Slide 4 Central Diagram):** This is the core end-to-end architecture diagram showing how EXITIQ transforms live public Phoenix Perpetuals REST data into deterministic, position-specific exit-risk insights.

### Structured Visual Layout (For Slide Designers & NotebookLM)

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│                         LIVE PHOENIX MARKET DATA                             │
│         Markets · Order books · Mark prices · Funding (Read-Only REST)       │
│                  https://perp-api.phoenix.trade (HTTPS GET)                  │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │
                                       ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                       POSITION-SPECIFIC ANALYSIS                             │
│           Long / Short · Position size · Closing-side liquidity              │
│       (Long → walk resting Bids ↓  |  Short → walk resting Asks ↑)           │
└───────┬─────────────────────┬─────────────────────┬──────────────────┬───────┘
        │                     │                     │                  │
        ▼                     ▼                     ▼                  ▼
┌───────────────┐   ┌───────────────────┐   ┌───────────────┐   ┌──────────────┐
│   EXIT COST   │   │     LIQUIDITY     │   │  SENSITIVITY  │   │    STRESS    │
│               │   │                   │   │               │   │   ANALYSIS   │
│ VWAP close    │   │ Visible depth     │   │ 0.25× to 4×   │   │ Hypothetical │
│ Est. friction │   │ Coverage %        │   │ position      │   │ adverse      │
│ (+ taker fee) │   │ Top-3 conc. %     │   │ sizes         │   │ scenarios    │
└───────┬───────┘   └─────────┬─────────┘   └───────┬───────┘   └──────┬───────┘
        │                     │                     │                  │
        └─────────────────────┴──────────┬──────────┴──────────────────┘
                                         │
                                         ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                     INDEPENDENT EXIT-RISK INSIGHTS                           │
│           Understand potential exit costs and risks before acting.           │
│     (5-dimension traceable report · No 0–100 score · Zero execution)         │
└──────────────────────────────────────────────────────────────────────────────┘
```

### Mermaid Diagram Equivalent

```mermaid
flowchart TD
    A["Live Phoenix Market Data<br/>Markets · Order books · Mark prices · Funding"]
    B["Position-Specific Analysis<br/>Long / Short · Position size · Closing-side liquidity"]
    C1["Exit Cost<br/>VWAP · Estimated friction"]
    C2["Liquidity<br/>Depth · Coverage · Concentration"]
    C3["Sensitivity<br/>Different position sizes (0.25x - 4x)"]
    C4["Stress Analysis<br/>Hypothetical adverse scenarios"]
    D["Independent Exit-Risk Insights<br/>Understand potential exit costs and risks before acting"]

    A --> B
    B --> C1
    B --> C2
    B --> C3
    B --> C4
    C1 --> D
    C2 --> D
    C3 --> D
    C4 --> D
```

---

## 2. Actual Phoenix Perpetuals API Integration

EXITIQ connects exclusively to the **Phoenix Perpetuals Public REST API** (`https://perp-api.phoenix.trade`) via `src/perps/phoenix-client.ts`.

### Strictly Allowlisted Read-Only Endpoints
Every outbound request is validated by `assertReadOnlyPhoenixEndpoint()`, enforcing HTTPS `GET` only, hostname allowlist (`perp-api.phoenix.trade`), refusal of all `3xx` redirects (`redirect: "error"`), a `2 MiB` response ceiling, and an explicit blocklist of execution/account paths (`/trade`, `/execute`, `/cancel`, `/withdraw`, `/deposit`, `/sign`, `/wallet`, `/account`):

| Upstream Endpoint | Purpose in EXITIQ | Cache TTL | Verified Live Fields |
|---|---|---:|---|
| `GET /v1/view/exchange/markets` | Active market catalog (`115` active markets) | `60s` | `symbol`, `marketStatus`, `metadata.name`, `metadata.assetClass`, `takerFee`, `makerFee`, `leverageTiers[0].maxLeverage`, `riskFactors.maintenanceBps`, `fundingIntervalSeconds` |
| `GET /v1/view/orderbook/{symbol}` | Slot-anchored CLOB resting Bids & Asks | `5s` | `slot`, `symbol`, `bids: [price, baseSize][]`, `asks: [price, baseSize][]` |
| `GET /v1/market/{symbol}/mark-price` | Slot-anchored market mark price | `5s` | `slot`, `symbol`, `markPrice.price`, `markPrice.slot` |
| `GET /v1/funding/{symbol}/rates` | Hourly funding history (non-fatal if unavailable) | `30s` | `marketId`, `symbol`, `rates[].timestamp`, `rates[].fundingRatePercentage` |

### Engineering Hardening Built Into the Client
- **Strict Runtime Schema Validation (`src/perps/phoenix.schema.ts`):** Every upstream JSON payload and every incoming `POST /api/perps/assessments` body is validated with Zod (`.strict()` on assessment requests so unexpected fields like `walletAddress` fail with `HTTP 400`). Supports negative `baseLotsDecimals` observed on high-supply live Phoenix markets.
- **Avoided Oversized Endpoint:** Explicitly excludes `/v1/funding/overview` (`~2.42 MB` live payload that stalled on partial transfer) in favor of lightweight per-symbol `/v1/funding/{symbol}/rates` (`~10 KB`).
- **IPv4 Keep-Alive Transport:** Dedicated `node:https` IPv4 transport (`family: 4`, `gzip`/`deflate`, `8s` timeout, `1` bounded transient retry).
- **Explicit Freshness & Degradation:**
  - `LIVE`: Fresh response within TTL (`age_seconds` displayed alongside Solana slot & UTC timestamp).
  - `STALE CACHE`: Stale-while-error fallback after TTL expiry when upstream fails, tagged `freshness_status: "stale"`, `from_cache: true`, and deduplicated `upstream_warning`.
  - `UNAVAILABLE`: Cold-cache upstream failure returns `HTTP 503` without affecting secondary Spot or Historical tabs. Funding feed outages degrade non-fatally (`funding.available: false`).

---

## 3. Deterministic Exit Calculation Engine (`src/perps/exit-engine.ts`)

**Important Technical Clarification:** Every metric in EXITIQ is computed via **deterministic mathematical algorithms** — **NOT AI, NOT machine learning, and NOT probabilistic forecasting**. Given the same Phoenix order-book snapshot and position inputs, EXITIQ produces the exact same output every time (independently verified to **`0` delta** across 6 live test cases).

### 3.1 Long vs. Short Closing-Side Book Walking
- **Implied Base Position Size:** `base_size = notional_usd / mark_price`.
- **Closing-Side Selection:**
  - **Closing a Long** = selling base size into **resting Bids** (defensively sorted highest price → lowest price).
  - **Closing a Short** = buying base size from **resting Asks** (defensively sorted lowest price → highest price).
- **Order-Book Walk (`walkOrderBookForClose()`):** Iteratively consumes resting level sizes `[price_i, size_i]` until `filled_base = base_size` or all visible levels on the closing side are exhausted:
  - `vwap_close_price = sum(fill_i × price_i) / filled_base`
  - `coverage_pct = (filled_base / base_size) × 100`
  - `sufficient_visible_depth = coverage_pct >= 99.9999%`
  - Tracks exact `levels_consumed` and `unfilled_notional_usd` when visible book depth is insufficient (`PARTIAL_VISIBLE_BOOK_DEPTH`).

### 3.2 VWAP & Estimated Closing Friction
- **Close Cost vs. Mid-Price (bps):**
  - Long: `((mid_price − vwap_close_price) / mid_price) × 10,000`
  - Short: `((vwap_close_price − mid_price) / mid_price) × 10,000`
  - Captures both half-spread and cumulative order-book walk slippage.
- **Verified Taker Fee:** Read directly from Phoenix's live market metadata (`takerFee × 10,000`, e.g., `3.5 bps` on `SOL` and `JUP`).
- **Total Estimated Exit Friction:** `close_cost_vs_mid_bps + taker_fee_bps` (reported in both `bps` and `USD`).

### 3.3 Position-Size Sensitivity Curve (`0.25×` – `4×`)
EXITIQ re-runs `walkOrderBookForClose()` deterministically across 5 size multipliers (`0.25×`, `0.5×`, `1×` target, `2×`, `4×`) on the exact same live book snapshot, exposing non-linear cost escalation and the size threshold where visible depth coverage drops below `100%`.

### 3.4 Visible Depth Ladder & Liquidity Concentration
- **Distance-from-Mid Depth Bands:** Computes cumulative closing-side USD depth and position coverage within `10`, `25`, `50`, `100`, and `250 bps` from mid-price, plus full visible book depth.
- **Top-1 / Top-3 / Top-5 Concentration:** Sorts all resting closing-side price levels by USD notional descending and calculates the share of total visible closing-side book held by the **1, 3, and 5 largest price levels**, plus `position_share_of_visible_book_pct`. Classifies concentration qualitatively (`THIN_BOOK`, `HIGH_TOP_LEVEL_CONCENTRATION`, `MODERATE_CONCENTRATION`, `DISPERSED_BOOK`) without hiding raw percentages.

### 3.5 Adverse-Market Stress Analysis
Applies 3 explicit, hypothetical simultaneous shock scenarios to the live closing book:
- **Long Positions:**
  1. *Mild Adverse Move:* `-5%` price move & `-25%` visible depth haircut
  2. *Sharp Volatility Shock:* `-12%` price move & `-50%` visible depth haircut
  3. *Severe Liquidity Crunch:* `-20%` price move & `-75%` visible depth haircut
- **Short Positions:** Identical depth haircuts (`-25%`, `-50%`, `-75%`) paired with **upside adverse price moves** (`+5%`, `+12%`, `+20%`).
- **Illustrative Single-Position Maintenance Margin:** Derived solely from Phoenix's verified `maxLeverage` and `riskFactors.maintenanceBps` (`MMR = (1 / maxLeverage) × (maintenanceBps / 10,000)`), assuming `100%` USDC collateral, zero other positions, and zero unsettled funding. Explicitly disclosed as **illustrative only — NOT an official Phoenix unified cross-margin liquidation price**.

### 3.6 Dual-Mode Persistence & On-Demand Reassessment (`src/mvp/database.ts`, `api/[...route].ts`, `public/app.js`)
- **Local Development Mode (`npm run mvp:start`):** Local SQLite database (`data/mvp/exitiq_mvp.sqlite`, `WAL` mode, bounded FIFO cap `250` rows) stores user-requested snapshots (`POST /api/perps/assessments?save=1`) in table `perps_assessments`.
- **Hosted Vercel Production Mode (`https://exitiq-alpha.vercel.app`):** `api/[...route].ts` runs in explicit stateless mode (`storageMode: "stateless"`, zero disk writes on Vercel's read-only filesystem). Saved Perps and Spot snapshots persist strictly in the visitor's browser `window.localStorage` (bounded FIFO cap `50`) with the visible disclosure **`BROWSER LOCAL STORAGE · THIS DEVICE ONLY · NOT CLOUD STORAGE`**.
- Both modes support client-side 7-metric signed change-detection diffs (`Reassess & Compare` and A-B saved comparison).

---

## 4. Data Provenance & Technical Limitations Summary

- **Live Exchange REST API vs. Direct On-Chain RPC:** Live perpetuals data originates from Phoenix's public REST API (`perp-api.phoenix.trade`) stamped with Solana slot numbers (`orderbook_slot`, `mark_price_slot`). EXITIQ does **not** currently query raw Solana RPC validator nodes directly.
- **Arithmetic Precision Scope:** Phoenix REST returns floating-point `[price, size]` book tuples (`exit-engine.ts` uses deterministic rounded floating-point math verified to `0` delta). The separate offline Spot simulator (`src/mvp/simulator.ts`) uses strict `BigInt` atomic integer arithmetic.
- **Security Guardrails (`src/mvp/server.ts`, `api/[...route].ts`, `vercel.json`):** Loopback-bound (`127.0.0.1`) locally and stateless read-only serverless on Vercel (`https://exitiq-alpha.vercel.app`), strict CSP (`default-src 'self'`), `64 KiB` body cap (`HTTP 413`), Content-Type enforcement (`HTTP 415`), same-origin POST validation (`HTTP 403`), bounded sliding-window rate limits (`10/min` write, `60/min` read; proxy-aware via `x-vercel-forwarded-for` only on Vercel), and hard `HTTP 403` blocks on `/execute`, `/build`, `/submit`, `/sign`, `/wallet`.
