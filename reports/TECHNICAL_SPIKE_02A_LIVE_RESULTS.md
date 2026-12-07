# EXITIQ — Technical Spike 02A Live Experiment Results

**Date (UTC):** 2026-12-05  
**Run ID:** `47a51aed-a8da-498f-90e2-3793da3bfea4` | **PRNG Seed:** `20260201`  
**Execution Window (UTC):** `2026-12-05T15:54:59.660Z` – `2026-12-05T16:23:43.133Z` (`28m 43.5s` wall-clock; process duration `28m 46s`)  
**Scope:** Exploratory, strictly read-only, unauthenticated `SOL -> USDC` position-size exit sensitivity measurement using Jupiter Swap API V2 (`GET https://api.jup.ag/swap/v2/order`, default meta-routing only).  
**Framing:** Exploratory measurement — **not statistical proof**.

---

## 1. Execution Telemetry, Request Counts & Security Verification

| Metric | Planned / Limit | Actual Observed |
| :--- | :---: | :---: |
| Sweeps completed | `6` | **`6 / 6`** |
| Quote requests planned / executed | `78` | **`78 / 78`** |
| Total HTTP attempts (incl. retries) | `<= 200` (hard ceiling) | **`78 / 200`** (`0` retries needed) |
| HTTP `200` valid responses | `78` | **`78 / 78` (`100.0%`)** |
| Failed / invalid / non-200 responses | `0` | **`0`** |
| `data_completeness = "complete"` | — | **`78 / 78` (`100.0%`)** |
| Circuit-breaker aborts | None | **`null` (0 triggered)** |
| Min within-sweep post-completion cooldown | `>= 2,500 ms` | **`2,500 ms`** (all 72 within-sweep transitions `>= 2,500 ms`) |
| Inter-sweep pauses (5 intervals) | `300,000 ms` (5 min) | **`300,025 / 300,021 / 300,047 / 300,048 / 300,007 ms`** |
| Client HTTP latency (min / avg / max) | `<= 10,000 ms` timeout | **`179 ms` / `549 ms` / `8,268 ms`** |
| Authentication mode | Unauthenticated | **`api_key_configured: false`** |
| Read-only invariants (`taker`, `transaction`) | Both `null` | **`78 / 78` `taker: null`, `78 / 78` `transaction: null`** |

### Output Artifacts Written (Isolated from Spike 01)
- [`data/spike02a_quotes.json`](../data/spike02a_quotes.json) (`220,826` bytes — all 78 raw observations)
- [`data/spike02a_quotes.csv`](../data/spike02a_quotes.csv) (`133,087` bytes)
- [`data/spike02a_brackets.json`](../data/spike02a_brackets.json) (`60,206` bytes — all 36 derived brackets + summaries)
- [`data/spike02a_brackets.csv`](../data/spike02a_brackets.csv) (`17,445` bytes)

Preserved untouched: [`data/quotes.json`](../data/quotes.json) (`6,676` bytes), [`data/quotes.csv`](../data/quotes.csv) (`4,293` bytes), and all prior reports (`TECHNICAL_SPIKE_01.md`, `TECHNICAL_SPIKE_01_1_AUDIT.md`, `TECHNICAL_SPIKE_02_DESIGN.md`, `TECHNICAL_SPIKE_02A_IMPLEMENTATION.md`, `TECHNICAL_SPIKE_02A_PREFLIGHT.md`).

---

## 2. Per-Position-Size Measurements (Exploratory Summary)

All rates and bps metrics were computed with exact `BigInt` rational arithmetic rounded half-up away from zero (rates to `6` decimals, bps and R-7 percentiles to `2` decimals). Negative bps indicates a *worse* quoted USDC/SOL rate at the target size relative to the time-interpolated `0.1 SOL` reference; positive bps indicates a *better* quoted rate.

| Target Size | Role | Scheduled | Valid / Clean | Excluded | Median (bps) | IQR (bps) | P25 (bps) | P75 (bps) | Min (bps) | Max (bps) | Mean (bps) | Clean Router Breakdown |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **0.1 SOL** | Null Ctrl | 6 | **5** | 1 | **`-3.03`** | **`2.12`** | `-4.63` | `-2.51` | `-5.68` | `+9.46` | `-1.28` | `jupiterz:matched` (4), `metis:target_switched` (1) |
| **1 SOL** | Retail | 6 | **3** | 3 | **`+2.29`** | **`2.77`** | `+0.89` | `+3.66` | `-0.51` | `+5.02` | `+2.27` | `jupiterz:matched` (3) |
| **10 SOL** | Small | 6 | **3** | 3 | **`+1.48`** | **`1.80`** | `-0.12` | `+1.68` | `-1.71` | `+1.88` | `+0.55` | `jupiterz:matched` (1), `metis:matched` (1), `metis:target_switched` (1) |
| **100 SOL** | Mid | 6 | **4** | 2 | **`-4.64`** | **`5.49`** | `-7.29` | `-1.80` | `-10.53` | `+2.03` | `-4.45` | `jupiterz:matched` (3), `metis:target_switched` (1) |
| **500 SOL** | Large | 6 | **3** | 3 | **`-3.20`** | **`5.79`** | `-4.48` | `+1.31` | `-5.76` | `+5.82` | `-1.05` | `jupiterz:matched` (2), `metis:target_switched` (1) |
| **1,000 SOL** | Stress | 6 | **4** | 2 | **`-3.93`** | **`5.85`** | `-6.18` | `-0.33` | `-7.38` | `+4.89` | `-2.59` | `jupiterz:matched` (2), `metis:target_switched` (1), `jupiterz:target_switched` (1) |

Total across all 6 sizes: **`36` scheduled brackets → `22` clean (`61.1%`), `14` excluded (`38.9%`)**.

---

## 3. Individual Sweep Summaries & Complete 36-Bracket Ledger

### 3.1 Per-Sweep Summary

| Sweep | Window (UTC) | Target Order (SOL) | Requests | Valid 200 | Clean Brackets | Excluded Brackets |
| :---: | :--- | :--- | :---: | :---: | :---: | :---: |
| **0** | `15:54:59.664Z` – `15:55:34.322Z` | `100, 0.1, 1000, 10, 500, 1` | 13 | 13 | 4 | 2 |
| **1** | `16:00:34.347Z` – `16:01:08.628Z` | `0.1, 500, 1, 100, 1000, 10` | 13 | 13 | 2 | 4 |
| **2** | `16:06:08.649Z` – `16:06:46.211Z` | `500, 100, 1, 1000, 10, 0.1` | 13 | 13 | 4 | 2 |
| **3** | `16:11:46.258Z` – `16:12:25.823Z` | `1, 500, 100, 1000, 0.1, 10` | 13 | 13 | 6 | 0 |
| **4** | `16:17:25.871Z` – `16:18:01.051Z` | `10, 100, 0.1, 1000, 500, 1` | 13 | 13 | 2 | 4 |
| **5** | `16:23:01.056Z` – `16:23:43.132Z` | `1, 100, 0.1, 500, 10, 1000` | 13 | 13 | 4 | 2 |

### 3.2 All 36 Individual Bracket Measurements

| Sweep | Size (SOL) | Ref Routers (`pre->post`) | Target Router | Regime | Span (ms) | Ref Drift (bps) | Bracketed Sensitivity (bps) | Provider `priceImpact` (%) | USD-Ref Dev (bps) | Acct Disc | Status / Quality |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| 0 | 100 | `jupiterz->jupiterz` | `jupiterz` | `matched` | 6,038 | `+19.39` | **`+2.03`** | `+0.3237` | `+32.37` | 0 | `clean` |
| 0 | 0.1* | `jupiterz->jupiterz` | `jupiterz` | `matched` | 5,397 | `+11.92` | **`-4.63`** | `+0.0722` | `+7.22` | 0 | `clean` |
| 0 | 1000 | `jupiterz->jupiterz` | `metis` | `target_switched` | 5,461 | `-23.89` | **`-2.07`** | `-0.0836` | `-8.36` | 1 | `clean` |
| 0 | 10 | `jupiterz->jupiterz` | `jupiterz` | `matched` | 5,429 | `-1.84` | **`+1.48`** | `+0.0450` | `+4.50` | 0 | `clean` |
| 0 | 500 | `jupiterz->metis` | `jupiterz` | `reference_switched` | 5,741 | `-2.75` | `null` | `+0.0344` | `+3.44` | 0 | `router_instability_ref` |
| 0 | 1 | `metis->jupiterz` | `metis` | `reference_switched` | 5,790 | `-4.50` | `null` | `-0.2547` | `-25.47` | 1 | `router_instability_ref` |
| 1 | 0.1* | `metis->jupiterz` | `jupiterz` | `reference_switched` | 6,143 | `-2.05` | `null` | `-0.0051` | `-0.51` | 0 | `router_instability_ref` |
| 1 | 500 | `jupiterz->jupiterz` | `metis` | `target_switched` | 5,451 | `+0.08` | **`+5.82`** | `+0.0360` | `+3.60` | 1 | `clean` |
| 1 | 1 | `jupiterz->metis` | `jupiterz` | `reference_switched` | 5,468 | `+8.26` | `null` | `+0.0667` | `+6.67` | 0 | `router_instability_ref` |
| 1 | 100 | `metis->jupiterz` | `metis` | `reference_switched` | 5,445 | `-3.55` | `null` | `-0.0391` | `-3.91` | 1 | `router_instability_ref` |
| 1 | 1000 | `jupiterz->metis` | `jupiterz` | `reference_switched` | 5,450 | `+5.65` | `null` | `+0.0182` | `+1.82` | 0 | `router_instability_ref` |
| 1 | 10 | `metis->metis` | `metis` | `matched` | 5,438 | `+12.59` | **`+1.88`** | `+0.0551` | `+5.51` | 1 | `clean` |
| 2 | 500 | `jupiterz->jupiterz` | `jupiterz` | `matched` | 6,667 | `-9.28` | **`-5.76`** | `-0.1170` | `-11.70` | 0 | `clean` |
| 2 | 100 | `jupiterz->jupiterz` | `metis` | `target_switched` | 6,191 | `-2.56` | **`-6.21`** | `-0.0755` | `-7.55` | 1 | `clean` |
| 2 | 1 | `jupiterz->metis` | `metis` | `reference_switched` | 7,859 | `+34.47` | `null` | `+0.5340` | `+53.40` | 1 | `router_instability_ref` |
| 2 | 1000 | `metis->metis` | `jupiterz` | `target_switched` | 5,433 | `+1.19` | **`-5.78`** | `-0.0881` | `-8.81` | 0 | `clean` |
| 2 | 10 | `metis->jupiterz` | `metis` | `reference_switched` | 5,443 | `-9.64` | `null` | `-0.0386` | `-3.86` | 1 | `router_instability_ref` |
| 2 | 0.1* | `jupiterz->jupiterz` | `jupiterz` | `matched` | 5,387 | `+0.69` | **`-2.51`** | `-0.0482` | `-4.82` | 0 | `clean` |
| 3 | 1 | `jupiterz->jupiterz` | `jupiterz` | `matched` | 6,258 | `+0.03` | **`-0.51`** | `+0.0039` | `+0.39` | 0 | `clean` |
| 3 | 500 | `jupiterz->jupiterz` | `jupiterz` | `matched` | 5,862 | `-0.99` | **`-3.20`** | `-0.0557` | `-5.57` | 0 | `clean` |
| 3 | 100 | `jupiterz->jupiterz` | `jupiterz` | `matched` | 7,850 | `+1.60` | **`-10.53`** | `-0.0602` | `-6.02` | 0 | `clean` |
| 3 | 1000 | `jupiterz->jupiterz` | `jupiterz` | `matched` | 7,909 | `-8.10` | **`-7.38`** | `-0.1310` | `-13.10` | 0 | `clean` |
| 3 | 0.1* | `jupiterz->jupiterz` | `jupiterz` | `matched` | 5,484 | `+9.67` | **`+9.46`** | `+0.0842` | `+8.42` | 0 | `clean` |
| 3 | 10 | `jupiterz->jupiterz` | `metis` | `target_switched` | 5,541 | `-11.29` | **`-1.71`** | `-0.0330` | `-3.30` | 1 | `clean` |
| 4 | 10 | `jupiterz->metis` | `metis` | `reference_switched` | 6,638 | `-5.38` | `null` | `-0.0066` | `-0.66` | 1 | `router_instability_ref` |
| 4 | 100 | `metis->jupiterz` | `jupiterz` | `reference_switched` | 5,407 | `-22.23` | `null` | `-0.2018` | `-20.18` | 0 | `router_instability_ref` |
| 4 | 0.1* | `jupiterz->jupiterz` | `metis` | `target_switched` | 5,421 | `+0.44` | **`-3.03`** | `-0.0107` | `-1.07` | 1 | `clean` |
| 4 | 1000 | `jupiterz->metis` | `jupiterz` | `reference_switched` | 5,394 | `+8.02` | `null` | `+0.0891` | `+8.91` | 0 | `router_instability_ref` |
| 4 | 500 | `metis->jupiterz` | `metis` | `reference_switched` | 5,422 | `+8.57` | `null` | `+0.1379` | `+13.79` | 1 | `router_instability_ref` |
| 4 | 1 | `jupiterz->jupiterz` | `jupiterz` | `matched` | 5,471 | `-3.70` | **`+5.02`** | `+0.0254` | `+2.54` | 0 | `clean` |
| 5 | 1 | `jupiterz->jupiterz` | `jupiterz` | `matched` | 5,758 | `-1.84` | **`+2.29`** | `-0.0144` | `-1.44` | 0 | `clean` |
| 5 | 100 | `jupiterz->jupiterz` | `jupiterz` | `matched` | 9,542 | `+12.91` | **`-3.07`** | `-0.0612` | `-6.12` | 0 | `clean` |
| 5 | 0.1* | `jupiterz->jupiterz` | `jupiterz` | `matched` | 9,631 | `+5.59` | **`-5.68`** | `-0.0574` | `-5.74` | 0 | `clean` |
| 5 | 500 | `jupiterz->metis` | `metis` | `reference_switched` | 5,679 | `+3.81` | `null` | `+0.0142` | `+1.42` | 1 | `router_instability_ref` |
| 5 | 10 | `metis->jupiterz` | `metis` | `reference_switched` | 5,470 | `+10.91` | `null` | `+0.0694` | `+6.94` | 1 | `router_instability_ref` |
| 5 | 1000 | `jupiterz->jupiterz` | `jupiterz` | `matched` | 5,456 | `+3.67` | **`+4.89`** | `+0.1077` | `+10.77` | 0 | `clean` |

*\* `0.1*` denotes the built-in null calibration control (`is_null_control: true`).*

---

## 4. Excluded Brackets and Router-Switching Behavior

### 4.1 Cause of All 14 Exclusions (`38.9%` of Brackets)
- **Every single excluded bracket (`14 / 14`)** failed exclusively due to **`router_instability_ref`** (`bracket_status = "unstable_reference"`), where `R_pre.router !== R_post.router` (`7` `jupiterz->metis` and `7` `metis->jupiterz`).
- **Zero** brackets failed due to `incomplete_quote` (`0`), `invalid_timing` (`0`), `degraded_span` (`0`; max span `9,631 ms < 20,000 ms`), or `high_drift` (`0` among computed brackets — Sweep 2 `1 SOL` exhibited `ref_drift_bps = +34.47 bps` and was already blocked from interpolation by `router_instability_ref`).
- As designed, **no interpolation was performed** on any of the 14 unstable-reference brackets (`interpolated_ref_rate = null`, `bracketed_sensitivity_bps = null`).

### 4.2 Structural Amplification in Chained Sweeps
Across the `42` reference quotes (`0.1 SOL`), Jupiter Swap API V2 routed `32` (`76.2%`) through `jupiterz` (RFQ) and `10` (`23.8%`) through `metis` (on-chain aggregator). Because Spike 02A used **chained** shared references (`R_shared`), each isolated `metis` reference flanked by two `jupiterz` references invalidated **two adjacent brackets simultaneously** (e.g., Sweep 0 steps `8–12`, Sweep 1 steps `4–8`, Sweep 4 steps `0–4` and `6–10`, Sweep 5 steps `6–10`). Only Sweep 3 had `7 / 7` consistent `jupiterz` references, producing `6 / 6` clean brackets.

### 4.3 Router Distribution Across All 78 Quotes
Only two routers appeared during the 29-minute run: **`jupiterz` (`54 / 78`, `69.2%`)** and **`metis` (`24 / 78`, `30.8%`)**. No `okx` or `dflow` routes appeared.

| Size (SOL) | Role | `jupiterz` (RFQ) | `metis` (Aggregator) |
| :---: | :---: | :---: | :---: |
| `0.1` | Reference (`42`) | 32 (`76.2%`) | 10 (`23.8%`) |
| `0.1` | Null Control Target (`6`) | 5 | 1 |
| `1` | Target (`6`) | 4 | 2 |
| `10` | Target (`6`) | 1 | 5 |
| `100` | Target (`6`) | 4 | 2 |
| `500` | Target (`6`) | 3 | 3 |
| `1,000` | Target (`6`) | 5 | 1 |

---

## 5. Strict Separation: Empirical Observations vs. Exploratory Conclusions

### 5.1 Direct Empirical Observations (Facts in the Recorded Data)
1. **Unauthenticated reliability:** All `78 / 78` unauthenticated requests succeeded with HTTP `200` and `data_completeness = "complete"` at `>= 2,500 ms` spacing and `5-minute` inter-sweep pauses (`0` rate limits, `0` retries).
2. **RFQ participation at large size:** `jupiterz` RFQ quoted `1,000 SOL` (~\$54,000) in `5 / 6` sweeps (`4` clean brackets total, `2` `jupiterz:matched`, `1` `jupiterz:target_switched`, `1` `metis:target_switched`).
3. **Null-control dispersion:** Across `5` clean `0.1 SOL` null-control brackets, median sensitivity was `-3.03 bps`, IQR was `2.12 bps`, and values spanned `-5.68 bps` to `+9.46 bps` (`15.14 bps` full range).
4. **Tier medians:** Clean medians were `+2.29 bps` (`1 SOL`), `+1.48 bps` (`10 SOL`), `-4.64 bps` (`100 SOL`), `-3.20 bps` (`500 SOL`), and `-3.93 bps` (`1,000 SOL`), with IQRs widening from `1.80–2.77 bps` (`0.1–10 SOL`) to `5.49–5.85 bps` (`100–1,000 SOL`). Every tier from `100` to `1,000 SOL` still produced at least one positive clean bracket (`+2.03`, `+5.82`, `+4.89 bps`).
5. **100% deterministic `metis` vs. `jupiterz` accounting pattern:** All **`24 / 24` (`100%`)** `metis` observations showed `route_plan_output_mismatch` of exact **`+2.00 bps`** (across 8 venues: `BisonFi` 8, `GoonFi V2` 4, `ZeroFi` 4, `Meteora DLMM` 2, `Obsidian` 2, `Whirlpool` 2, `Archer` 1, `Byreal` 1), matching `feeBps: 2`. Zero **`0 / 54` (`0%`)** `jupiterz` observations showed a `route_plan_output_mismatch`.
6. **Provider `priceImpact` equals USD-reference deviation:** Across all `36` brackets, `|provider_price_impact * 100 - usd_ref_deviation_bps|` never exceeded **`0.0049 bps`** (exact equivalence up to `0.01 bps` half-up rounding), while frequently diverging from `bracketed_sensitivity_bps` by `5–30+ bps` (e.g., Sweep 0 `100 SOL`: `priceImpact = +0.3237%` / `+32.37 bps` vs. `bracketed_sensitivity_bps = +2.03 bps`).

### 5.2 Exploratory Conclusions (Interpretations — Not Statistical Proof)
1. **Why `100–1,000 SOL` exit impact was NOT cleanly separable from noise on `SOL -> USDC`:** Although `100`, `500`, and `1,000 SOL` all showed negative medians (`-3.20` to `-4.64 bps`), their magnitudes sit inside the `0.1 SOL` null-control variation (`-5.68` to `+9.46 bps`, median `-3.03 bps`). On Solana's deepest pair (`SOL -> USDC`), ~\$54,000 (`1,000 SOL`) appears to remain inside competitive RFQ and prop-AMM liquidity where static depth impact is only a few basis points—comparable to non-linear 5-second spot/RFQ quote jitter.
2. **Design criterion check (`TECHNICAL_SPIKE_02_DESIGN.md` §10.1):**
   - Execution & integrity (`>= 90%` HTTP 200): **Met (`100%`)**.
   - Null-control IQR (`<= 10.0 bps`): **Met (`2.12 bps`)**, **but** null-control median (`-3.03 bps`) missed the `±2.0 bps` centering target due to small sample size (`n = 5`) and non-linear mid-bracket ticks.
   - Separable upper-tier signal: **Not yet met** at `<= 1,000 SOL` on `SOL -> USDC` with `n = 3–4` clean brackets per tier.
3. **Methodology takeaway:** Default meta-routing on `0.1 SOL` references switches unpredictably between `jupiterz` and `metis` (`~24%` `metis`), costing `38.9%` of chained brackets via `router_instability_ref`. Future work should account for this reference-router churn (e.g., larger sweep counts, isolated vs. chained brackets, testing deeper sizes `> 1,000 SOL`, or testing thinner SPL pairs where true exit impact is tens to hundreds of bps rather than single-digit bps).
4. **Confirmed confirmation of H4 (Metric Separation):** Jupiter Swap V2's `priceImpact` is empirically confirmed to track Jupiter's internal USD-oracle deviation (`(outUsdValue - inUsdValue) / inUsdValue`) rather than pure pool depth impact, reinforcing EXITIQ's rule to keep it strictly separate from bracketed exit sensitivity.

---

## 6. Limitations and Anomalies

1. **Small Clean Sample Counts (`n = 3–5` per size):** With `6` sweeps and `38.9%` excluded for reference-router switches, medians and quartiles are highly sensitive to single observations (e.g., removing the single `+9.46 bps` null-control outlier in Sweep 3 leaves 4 negative null-control brackets `-5.68` to `-2.51 bps`, reflecting short-horizon RFQ quote asymmetry / random sampling noise in `n = 5`).
2. **Non-linear Mid-Bracket Price Jumps:** Sweep 3 `0.1 SOL` (`+9.46 bps` over `5.48 s` as `R_pre = 53.975 -> T = 54.052 -> R_post = 54.027`) and Sweep 0 `1,000 SOL` (`ref_drift_bps = -23.89 bps`, just under the `25.00 bps` gate) show that rapid concave/convex ticks within 5–6 seconds are not eliminated by linear interpolation.
3. **Client/Network Latency Outliers:** Four requests exceeded `2,000 ms` (`2,524 ms`, `2,628 ms`, `5,117 ms`, and `8,268 ms`), stretching Sweep 5 brackets 1 & 2 to `9,542–9,631 ms` and creating asymmetric interpolation weights (`alpha = 0.289` and `0.699`). Jupiter's server-side `totalTime` remained `45–55 ms` on all four calls, pointing to transient network/TLS stalls on the client side.
4. **Accounting Discrepancy Interpretation Boundary:** While `metis` consistently showed a `+2.00 bps` `routePlan` vs. `outAmount` gap (`24 / 24`) and `jupiterz` showed `0.00 bps` (`54 / 54`), quote-only payloads still do not independently prove on-chain fee collection currency (`feeMint` reported SOL on all 78 quotes).
5. **Indicative Quotes Only:** No `taker`, transaction landing latency, priority/Jito fee, RFQ quote expiry, or MEV cost is measured.

---

## 7. Post-Run Verification

Re-executed after the live experiment completed (`2026-12-05`):
- **`npm run typecheck` (`tsc --noEmit`):** **PASS** (exit code `0`, `0` errors).
- **`npm test` (`vitest run`):** **PASS** — **`4` test files, `60 / 60` tests passed** (`1.47 s`):
  - `tests/rate-limit.test.ts`: `8 / 8` passed (`44 ms`)
  - `tests/security.test.ts`: `8 / 8` passed (`55 ms`)
  - `tests/jupiter.test.ts`: `29 / 29` passed (`149 ms`)
  - `tests/spike02a.test.ts`: `15 / 15` passed (`304 ms`)

Technical Spike 03 has **not** been started.
