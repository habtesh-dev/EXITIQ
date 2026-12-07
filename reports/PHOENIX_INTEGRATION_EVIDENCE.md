# EXITIQ Perps — Live Phoenix Perpetuals Integration Evidence

**Data Source:** Phoenix Perpetuals Public REST API (`https://perp-api.phoenix.trade`)  
**Official Reference:** `https://www.phoenix.trade/learn/trade-perps-with-api`  
**Integration Mode:** Strictly Read-Only Public HTTPS `GET` (Zero wallet, zero signing, zero order execution)  
**Live Verification Timestamp:** `2026-12-06T19:34:48Z – 2026-12-06T19:34:51Z`

---

## 1. Verified Live Endpoints & Schema Findings

All four runtime endpoints were inspected directly against live `https://perp-api.phoenix.trade` responses and enforced with strict Zod runtime validation in `src/perps/phoenix.schema.ts`:

| Endpoint | Verified Behavior | Key Live Fields Used by EXITIQ |
|---|---|---|
| `GET /v1/view/exchange/markets` | `HTTP 200` · `266,559 B` · `115` active markets (`56` active crypto) | `symbol` (plain tickers like `"SOL"`, `"BTC"`, `"JUP"`, `"RAY"`, `"kBONK"` — no `"-PERP"` suffix), `marketStatus`, `metadata.name`, `metadata.assetClass`, `marketPubkey`, `tickSize`, `baseLotsDecimals` (signed integer — can be negative on high-supply markets), `takerFee` (`0.00035`), `makerFee` (`0.00005`), `leverageTiers[0].maxLeverage`, `riskFactors.maintenanceBps` (`5000`), `fundingIntervalSeconds` (`3600`), `statsSnapshot.slot` |
| `GET /v1/view/orderbook/{symbol}` | `HTTP 200` · `~3.7 KB` on `SOL` | `slot`, `symbol`, `bids: [price, baseSize][]`, `asks: [price, baseSize][]` |
| `GET /v1/market/{symbol}/mark-price` | `HTTP 200` · `~92 B` | `slot`, `symbol`, `markPrice.price`, `markPrice.slot` |
| `GET /v1/funding/{symbol}/rates` | `HTTP 200` · `~10 KB` (`168` hourly samples on `SOL`) | `marketId`, `symbol`, `rates[].timestamp`, `rates[].fundingRatePercentage` |

### Key Engineering Findings from Live Integration
1. **Abandoned `/v1/funding/overview` (`2.42 MB` payload):** Live probing showed `GET /v1/funding/overview` returns `2,419,826` bytes and timed out after 15 seconds on partial transfer (`580 KB`). EXITIQ explicitly blocks `/v1/funding/overview` from its allowlist and instead queries the lightweight per-symbol endpoint `/v1/funding/{symbol}/rates` (`~10 KB`), with non-fatal degradation if funding is temporarily unavailable.
2. **Negative `baseLotsDecimals` on live Phoenix markets:** Live verification against all 115 active markets caught that certain high-supply Phoenix perpetuals return negative `baseLotsDecimals` (representing lot steps of `10` or `100` base units). `PhoenixMarketSchema` was updated to `z.number().int()` and covered by a regression fixture in `tests/perps.test.ts`.
3. **IPv4 Keep-Alive Transport (`family: 4` + `gzip`):** On Windows hosts where IPv6 happy-eyeballs stalls against `perp-api.phoenix.trade:443`, forcing IPv4 (`family: 4`) over `node:https` with `keepAlive: true` and `Accept-Encoding: gzip, deflate` eliminated connection timeouts while keeping response size capped at `2 MiB` and refusing all `3xx` redirects.

---

## 2. Live Read-Only Verification Results (`2026-12-06T19:34:48Z`)

Verified end-to-end through EXITIQ's live HTTP API (`GET /api/perps/markets`, `GET /api/perps/market/SOL`, `POST /api/perps/assessments`) against live `perp-api.phoenix.trade`:

### A. Live Markets Discovery (`GET /api/perps/markets`)
- **HTTP Status:** `200` (`freshness_status: "live"`, Solana slot `478301437`)
- **Active Markets Returned:** `115` total active markets (`56` active crypto perpetuals)
- **Top Verified Active Crypto Markets:** `SOL` (`25×`, `3.5 bps` taker), `BTC` (`40×`), `ETH` (`25×`), `JUP` (`10×`), `RAY` (`5×`), `kBONK` (`10×`), `LINK` (`10×`), `DOGE` (`10×`), `ADA` (`10×`), `TAO` (`5×`).

### B. Live `SOL` Market Snapshot (`GET /api/perps/market/SOL`)
- **Fetched At:** `2026-12-06T19:34:48.949Z` (`freshness_status: "live"`, `age_seconds: 0`)
- **Mark Price:** `$61.86` (mark slot `478301445`)
- **Top of Book:** Best Bid `$61.85` / Best Ask `$61.86` (`spread: 1.62 bps`, book slot `478301444`)
- **Visible Book Depth:** Bids `$2,828,711.92` (`122` levels) | Asks `$3,119,695.99` (`137` levels)
- **Live Funding Rate:** `0.001297%` per `3600s` interval (`~11.36%` est. APR; `168` hourly samples; latest `2026-12-06T19:00:00.000Z`)
- **Verified Risk Parameters:** `maxLeverage: 25×`, initial margin `4%`, `maintenanceBps: 5000` → illustrative single-position MMR `2%`, taker fee `3.5 bps`, maker fee `0.5 bps`.

### C. Live Hypothetical Position Exit Assessments (`POST /api/perps/assessments`)

| Market | Side | Hypothetical Notional (5×) | Book Slot | Live Mark | Coverage | Est. VWAP Close | Levels Walked | Close Cost vs Mid | Total Est. Exit Friction | Top-3 Book Conc. | Severe Stress (`±20% / -75%` Depth) Cost vs Mid & Illustrative MM |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **SOL** | **Long** | `$50,000` | `478301444` | `$61.86` | `100%` | `$61.825459` | `5` | `4.78 bps` | `8.28 bps` (`$41.37`) | `48.7%` (Moderate) | `6.69 bps` · Est. Equity `$0` · `BELOW_ILLUSTRATIVE_MM` (`-$800`) |
| **SOL** | **Long** | `$500,000` | `478301444` | `$61.86` | `100%` | `$61.790158` | `7` | `10.48 bps` | `13.98 bps` (`$698.90`) | `48.7%` (Moderate) | `20.37 bps` · Est. Equity `$0` · `BELOW_ILLUSTRATIVE_MM` (`-$8,000`) |
| **SOL** | **Short** | `$50,000` | `478301444` | `$61.86` | `100%` | `$61.870034` | `3` | `2.43 bps` | `5.93 bps` (`$29.65`) | `44.3%` (Moderate) | `3.71 bps` · Est. Equity `$0` · `BELOW_ILLUSTRATIVE_MM` (`-$1,200`) |
| **SOL** | **Short** | `$500,000` | `478301444` | `$61.86` | `100%` | `$61.900486` | `6` | `7.35 bps` | `10.85 bps` (`$542.77`) | `44.3%` (Moderate) | `17.17 bps` · Est. Equity `$0` · `BELOW_ILLUSTRATIVE_MM` (`-$12,000`) |
| **JUP** | **Long** | `$50,000` | `478301448` | `$0.2128` | `100%` | `$0.212129` | `7` | `26.36 bps` | `29.86 bps` (`$149.17`) | `59.8%` (High) | `72.42 bps` · Est. Equity `$0` · `BELOW_ILLUSTRATIVE_MM` (`-$2,000`) |

**Analytical Takeaway:** Live Phoenix data immediately validates EXITIQ's core premise. Scaling a `SOL` Long from `$50k` to `$500k` more than doubles close cost vs. mid (`4.78` → `10.48 bps`), and moving to a thinner Solana market (`JUP`) increases `$50k` exit friction by `3.6×` (`8.28` → `29.86 bps`) with `59.8%` top-3 level concentration and `72.42 bps` stressed close cost.

---

## 3. Official Phoenix Margin Model & Honest Disclosure

Official Phoenix Perpetuals documentation specifies a **unified cross-margin Account Health** model (`Account Health = Effective Collateral − Margin Requirement`) across 6 Risk Tiers (Tier 0 Low Risk through Tier 5 ADL), incorporating multi-position netting, collateral haircuts, unsettled funding, and open orders.

Because EXITIQ is strictly read-only and evaluates a single hypothetical position without reading any user wallet or cross-margin account:
- EXITIQ computes an **illustrative single-position maintenance margin estimate** solely from Phoenix's verified `leverageTiers[0].maxLeverage` and `riskFactors.maintenanceBps` (`MMR = (1 / maxLeverage) × (maintenanceBps / 10,000)`).
- Every API response (`illustrative_maintenance_margin.single_position_illustrative_only: true`, `disclaimers.margin`) and the UI stress panel explicitly state that this is **not an official Phoenix cross-margin liquidation price**.

---

## 4. Failure, Stale Cache & Non-Fatal Degradation Verification

Verified deterministically in `tests/perps.test.ts`:
- **Stale-while-error fallback:** When Phoenix becomes unreachable after a valid snapshot is cached and past its `5s` TTL, `PhoenixPerpsClient` serves the last validated snapshot tagged `freshness_status: "stale"`, `from_cache: true`, accurate `age_seconds`, and an explicit `upstream_warning` — never silently presenting stale data as live.
- **Cold-cache upstream outage:** When Phoenix is unreachable with no cached snapshot, `GET /api/perps/markets`, `GET /api/perps/market/:symbol`, and `POST /api/perps/assessments` return `HTTP 503` with `{ status: "unavailable", source: "PHOENIX_PERPS_PUBLIC_REST_API", error: "..." }`, and the UI renders an explicit `UNAVAILABLE` banner with a Retry button while Spot and Historical tabs remain fully functional.
- **Non-fatal funding failure:** When `/v1/funding/{symbol}/rates` returns `HTTP 503`, order-book exit intelligence continues operating with `funding.available: false` and an explicit warning string.
