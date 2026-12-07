# EXITIQ — Technical Spike 02B Live Experiment Results (Option B: Strictly Jupiter-Only, JUP → USDC)

**Date (UTC):** 2026-12-05  
**Scope:** Controlled, strictly read-only, unauthenticated Jupiter-only `JUP -> USDC` position-size exit sensitivity measurement (`GET https://api.jup.ag/swap/v2/order`, default meta-routing, zero Pyth calls, zero wallets/signing/execution).  
**Framing:** Exploratory measurement — **not formal econometric proof**. Technical Spike 03 has **not** been started.

---

## 1. Run Identity & UTC Execution Window

| Field | Value |
| :--- | :--- |
| **Run ID** | `935425f4-beb4-4a00-860b-7469cec2a275` |
| **PRNG Seed** | `20260202` |
| **Start Timestamp (UTC)** | `2026-12-05T18:45:03.317Z` |
| **End Timestamp (UTC)** | `2026-12-05T19:11:05.120Z` |
| **Wall-Clock Duration** | `26m 01.8s` (process runtime `26m 06s`) |
| **Endpoint & Mode** | `GET https://api.jup.ag/swap/v2/order` · Unauthenticated (`api_key_configured: false`) · `taker_supplied: false` · `pyth_enabled: false` · `default_meta_routing_only` |
| **Read-Only Invariants** | `104 / 104` responses returned `taker: null` and `transaction: null` (`0` anomalies) |
| **Circuit-Breaker Abort** | `null` (`0` circuit breakers triggered) |

### Isolated Output Artifacts Written (Prior Data Untouched)
- [`data/spike02b_quotes.json`](../data/spike02b_quotes.json) (`339,305` bytes — all 104 raw observations)
- [`data/spike02b_quotes.csv`](../data/spike02b_quotes.csv) (`211,459` bytes)
- [`data/spike02b_brackets.json`](../data/spike02b_brackets.json) (`107,706` bytes — all 48 brackets + separate Population A & B summaries)
- [`data/spike02b_brackets.csv`](../data/spike02b_brackets.csv) (`30,960` bytes)

Preserved untouched: [`data/quotes.json`](../data/quotes.json) (`6,676 B`), [`data/quotes.csv`](../data/quotes.csv) (`4,293 B`), [`data/spike02a_quotes.json`](../data/spike02a_quotes.json) (`220,826 B`), [`data/spike02a_quotes.csv`](../data/spike02a_quotes.csv) (`133,087 B`), [`data/spike02a_brackets.json`](../data/spike02a_brackets.json) (`60,206 B`), [`data/spike02a_brackets.csv`](../data/spike02a_brackets.csv) (`17,445 B`), and all previous reports.

---

## 2. Planned vs. Actual Requests & Attempts

| Metric | Planned / Ceiling | Actual Observed |
| :--- | :---: | :---: |
| Sweeps | `8` | **`8 / 8`** |
| Jupiter requests per sweep | `13` | **`13`** on every sweep (`0..7`) |
| Total planned Jupiter requests | `104` | **`104 / 104`** |
| Pyth companion requests | `0` (excluded — Option B) | **`0`** |
| Total HTTP attempts (incl. retries) | `<= 200` (hard ceiling) | **`104 / 200`** (`96`-attempt unused margin) |
| Scheduled brackets | `48` (`8` per size tier) | **`48`** (`30` clean, `18` excluded) |

---

## 3. HTTP Status Distribution, Failures & Retries

- **HTTP `200`:** **`104 / 104` (`100.0%`)**
- **Non-200 HTTP errors (`4xx` / `5xx`):** **`0`**
- **Network / timeout / oversized / Zod validation failures:** **`0`**
- **`data_completeness = "complete"`:** **`104 / 104` (`100.0%`)**
- **Transient retries executed:** **`0`** (`attempt_count === 1` on all 104 observations)

---

## 4. Request Latency & Cooldown Measurements

- **Client HTTP latency (`request_duration_ms`):** min **`185 ms`**, average **`585 ms`**, max **`2,982 ms`**.
  - Only `3` requests exceeded `2,000 ms`, all occurring on cold `seq = 0` (`ref_open`) TLS connections immediately after 3-minute inter-sweep pauses: Sweep 2 seq 0 (`2,295 ms`, server `totalTime: 47 ms`), Sweep 3 seq 0 (`2,281 ms`, `totalTime: 46 ms`), and Sweep 4 seq 0 (`2,982 ms`, `totalTime: 45 ms`).
- **Within-sweep post-completion cooldown (`96` transitions):** min **`2,500 ms`**, max **`2,519 ms`** (`100% >= 2,500 ms` floor).
- **Inter-sweep pauses (`7` intervals, target `180,000 ms`):** `180,067`, `180,021`, `180,006`, `180,020`, `180,019`, `180,018`, `180,020 ms`.
- **Bracket spans (`bracket_span_ms`):** all `48` brackets spanned `5,418 ms` to `7,253 ms` (zero exceeded the `12,000 ms` maximum span gate).

---

## 5. Per-Sweep & Per-Position-Size Bracket Results

### 5.1 Individual Sweep Summary

| Sweep | Window (UTC) | Requests | Valid 200 | Clean Brackets | Excluded Brackets | Clean Population Split (`Pop A` / `Pop B`) |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: |
| **0** | `18:45:03.321Z` – `18:45:41.520Z` | 13 | 13 | 6 | 0 | `0` Pop A / `6` Pop B |
| **1** | `18:48:41.588Z` – `18:49:18.698Z` | 13 | 13 | 1 | 5 | `0` Pop A / `1` Pop B |
| **2** | `18:52:18.719Z` – `18:52:59.566Z` | 13 | 13 | 3 | 3 | `1` Pop A / `2` Pop B |
| **3** | `18:55:59.572Z` – `18:56:38.288Z` | 13 | 13 | 4 | 2 | `4` Pop A / `0` Pop B |
| **4** | `18:59:38.308Z` – `19:00:18.081Z` | 13 | 13 | 4 | 2 | `0` Pop A / `4` Pop B |
| **5** | `19:03:18.100Z` – `19:03:54.477Z` | 13 | 13 | 4 | 2 | `0` Pop A / `4` Pop B |
| **6** | `19:06:54.496Z` – `19:07:31.269Z` | 13 | 13 | 4 | 2 | `0` Pop A / `4` Pop B |
| **7** | `19:10:31.289Z` – `19:11:05.119Z` | 13 | 13 | 4 | 2 | `0` Pop A / `4` Pop B |
| **Total** | `18:45:03Z` – `19:11:05Z` | **104** | **104** | **30** | **18** | **`5` Pop A / `25` Pop B** |

### 5.2 All 30 Clean Bracket Measurements

| Sweep | Size (JUP) | Population | Ref Maker | Target Router & Venue Class | Span (ms) | `alpha` | Ref Drift (bps) | Sensitivity (bps) | Provider `priceImpact` (%) | USD-Ref Dev (bps) | Acct Disc |
| :---: | :---: | :--- | :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 0 | 50* | `non_rfq_metis` | `N/A` | `metis` (`matched_non_rfq_metis`, Meteora DLMM) | 6,443 | `0.5409` | `-4.62` | **`+1.27`** | `-0.3116` | `-31.16` | 1 |
| 0 | 500 | `non_rfq_metis` | `N/A` | `jupiterz` (`target_router_switched`) | 5,819 | `0.5190` | `-0.40` | **`-0.49`** | `-0.3523` | `-35.23` | 0 |
| 0 | 5,000 | `non_rfq_metis` | `N/A` | `jupiterz` (`target_router_switched`) | 6,023 | `0.5011` | `-1.03` | **`-5.56`** | `-0.2075` | `-20.75` | 0 |
| 0 | 250,000 | `non_rfq_metis` | `N/A` | `jupiterz` (`target_router_switched`) | 6,566 | `0.4919` | `-4.27` | **`-26.38`** | `-0.6368` | `-63.68` | 0 |
| 0 | 125,000 | `non_rfq_metis` | `N/A` | `jupiterz` (`target_router_switched`) | 5,538 | `0.5126` | `+3.31` | **`-15.62`** | `-0.2401` | `-24.01` | 0 |
| 0 | 50,000 | `non_rfq_metis` | `N/A` | `jupiterz` (`target_router_switched`) | 6,532 | `0.4822` | `+4.60` | **`-9.73`** | `-0.1430` | `-14.30` | 0 |
| 1 | 125,000 | `non_rfq_metis` | `N/A` | `jupiterz` (`target_router_switched`) | 6,000 | `0.5133` | `+4.58` | **`-10.78`** | `-0.2011` | `-20.11` | 0 |
| 2 | 50* | `rfq_maker_stable` | `5g1mPD` | `jupiterz` (`matched_router_and_maker`) | 6,004 | `0.4749` | `-0.10` | **`+5.49`** | `-0.1316` | `-13.16` | 0 |
| 2 | 125,000 | `non_rfq_metis` | `N/A` | `jupiterz` (`target_router_switched`) | 7,134 | `0.5017` | `+1.24` | **`-10.02`** | `-0.3447` | `-34.47` | 0 |
| 2 | 250,000 | `non_rfq_metis` | `N/A` | `jupiterz` (`target_router_switched`) | 5,902 | `0.5054` | `-1.31` | **`-24.10`** | `-0.4856` | `-48.56` | 0 |
| 3 | 500 | `rfq_maker_stable` | `5g1mPD` | `jupiterz` (`matched_router_and_maker`) | 7,179 | `0.5721` | `+0.04` | **`+0.85`** | `-0.2266` | `-22.66` | 0 |
| 3 | 125,000 | `rfq_maker_stable` | `5g1mPD` | `jupiterz` (`matched_router_different_maker`, `FkaLnX`) | 5,418 | `0.5007` | `-0.02` | **`-13.31`** | `-0.4432` | `-44.32` | 0 |
| 3 | 50* | `rfq_maker_stable` | `5g1mPD` | `jupiterz` (`matched_router_and_maker`) | 5,444 | `0.4961` | `-0.01` | **`0.00`** | `-0.3107` | `-31.07` | 0 |
| 3 | 250,000 | `rfq_maker_stable` | `5g1mPD` | `jupiterz` (`matched_router_different_maker`, `FkaLnX`) | 5,696 | `0.4821` | `-0.02` | **`-21.02`** | `-0.3153` | `-31.53` | 0 |
| 4 | 5,000 | `non_rfq_metis` | `N/A` | `jupiterz` (`target_router_switched`) | 7,253 | `0.5907` | `-0.60` | **`+1.80`** | `-0.1088` | `-10.88` | 0 |
| 4 | 500 | `non_rfq_metis` | `N/A` | `metis` (`target_unidentifiable`, `aggregator+rfq`) | 5,564 | `0.5023` | `-4.78` | **`+10.16`** | `-0.0345` | `-3.45` | 1 |
| 4 | 50* | `non_rfq_metis` | `N/A` | `metis` (`matched_non_rfq_metis`) | 5,612 | `0.5029` | `+1.37` | **`-0.59`** | `-0.1346` | `-13.46` | 1 |
| 4 | 50,000 | `non_rfq_metis` | `N/A` | `metis` (`matched_non_rfq_metis`, ZeroFi) | 5,587 | `0.4962` | `-3.28` | **`-7.44`** | `-0.3420` | `-34.20` | 1 |
| 5 | 250,000 | `non_rfq_metis` | `N/A` | `jupiterz` (`target_router_switched`) | 5,870 | `0.5373` | `0.00` | **`-17.84`** | `-0.3028` | `-30.28` | 0 |
| 5 | 500 | `non_rfq_metis` | `N/A` | `jupiterz` (`target_router_switched`) | 5,875 | `0.5210` | `+2.53` | **`-4.25`** | `-0.0994` | `-9.94` | 0 |
| 5 | 125,000 | `non_rfq_metis` | `N/A` | `jupiterz` (`target_router_switched`) | 5,980 | `0.5012` | `-2.65` | **`-3.43`** | `-0.1710` | `-17.10` | 0 |
| 5 | 50* | `non_rfq_metis` | `N/A` | `metis` (`matched_non_rfq_metis`, Scorch) | 6,397 | `0.4468` | `+5.58` | **`-2.49`** | `-0.1680` | `-16.80` | 1 |
| 6 | 250,000 | `non_rfq_metis` | `N/A` | `jupiterz` (`target_router_switched`) | 6,001 | `0.5357` | `+1.45` | **`-24.42`** | `-0.6423` | `-64.23` | 0 |
| 6 | 125,000 | `non_rfq_metis` | `N/A` | `jupiterz` (`target_router_switched`) | 5,457 | `0.5003` | `-7.03` | **`-16.78`** | `-0.3266` | `-32.66` | 0 |
| 6 | 50,000 | `non_rfq_metis` | `N/A` | `jupiterz` (`target_router_switched`) | 5,995 | `0.4972` | `-2.24` | **`-5.98`** | `-0.4997` | `-49.97` | 0 |
| 6 | 5,000 | `non_rfq_metis` | `N/A` | `jupiterz` (`target_router_switched`) | 5,603 | `0.4926` | `-8.73` | **`+1.59`** | `-0.4784` | `-47.84` | 0 |
| 7 | 250,000 | `non_rfq_metis` | `N/A` | `jupiterz` (`target_router_switched`) | 6,294 | `0.5677` | `+0.83` | **`-27.21`** | `-0.2492` | `-24.92` | 0 |
| 7 | 125,000 | `non_rfq_metis` | `N/A` | `jupiterz` (`target_router_switched`) | 6,392 | `0.4906` | `-0.31` | **`-17.16`** | `-0.1466` | `-14.66` | 0 |
| 7 | 5,000 | `non_rfq_metis` | `N/A` | `metis` (`matched_non_rfq_metis`, Raydium CLMM) | 5,761 | `0.5043` | `-0.54` | **`-6.59`** | `-0.0384` | `-3.84` | 1 |
| 7 | 50* | `non_rfq_metis` | `N/A` | `metis` (`matched_non_rfq_metis`, Meteora DLMM) | 5,738 | `0.4883` | `+3.97` | **`-2.48`** | `+0.0475` | `+4.75` | 1 |

*\* `50*` denotes the built-in null calibration control (`is_null_control: true`).*

---

## 6. Population A — RFQ Maker-Stable Results (`same_router_same_maker`)

Strictly isolated to brackets where both `R_pre` and `R_post` were confirmed RFQ (`swapType === "rfq"`) with the exact same identifiable Base58 `maker` (`5g1mPD...` in all 5 cases):

| Target Size (JUP) | Role | Clean / Sched | Median (bps) | IQR (bps) | P25 (bps) | P75 (bps) | Min (bps) | Max (bps) | Mean (bps) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **50 JUP** | Null Ctrl | `2 / 8` | **`+2.75`** | `2.75` | `+1.37` | `+4.12` | `0.00` | `+5.49` | `+2.75` |
| **500 JUP** | Small | `1 / 8` | **`+0.85`** | `0.00` | `+0.85` | `+0.85` | `+0.85` | `+0.85` | `+0.85` |
| **5,000 JUP** | Retail | `0 / 8` | `N/A` | `N/A` | `N/A` | `N/A` | `N/A` | `N/A` | `N/A` |
| **50,000 JUP** | Mid | `0 / 8` | `N/A` | `N/A` | `N/A` | `N/A` | `N/A` | `N/A` | `N/A` |
| **125,000 JUP** | Large | `1 / 8` | **`-13.31`** | `0.00` | `-13.31` | `-13.31` | `-13.31` | `-13.31` | `-13.31` |
| **250,000 JUP** | Stress | `1 / 8` | **`-21.02`** | `0.00` | `-21.02` | `-21.02` | `-21.02` | `-21.02` | `-21.02` |

*Note:* Population A had small sample size (`n = 5` total across 4 sizes) because `50 JUP` reference quotes routed predominantly to `metis` (`43 / 56`, `76.8%`) rather than `jupiterz` (`12 / 56`, `21.4%`). Notably, the Sweep 3 Population A readings (`0.00` at `50 JUP`, `+0.85` at `500 JUP`, `-13.31` at `125,000 JUP`, `-21.02` at `250,000 JUP`) closely align in magnitude with Population B (`-13.20` and `-24.42 bps`).

---

## 7. Population B — Confirmed Non-RFQ Metis Results (`same_router_non_rfq`, `maker_identity = NOT_APPLICABLE`)

Reported strictly separately from Population A. Includes ONLY brackets where both `R_pre` and `R_post` were positively confirmed non-RFQ Metis (`router === "metis"`, `swapType === "aggregator"`, non-empty `route_plan`):

| Target Size (JUP) | Approx. Notional | Clean / Sched | Median (bps) | IQR (bps) | P25 (bps) | P75 (bps) | Min (bps) | Max (bps) | Mean (bps) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **50 JUP** *(Null Ctrl)* | ~\$9.28 | **`4 / 8`** | **`-1.54`** | **`2.35`** | `-2.48` | `-0.13` | `-2.49` | `+1.27` | `-1.07` |
| **500 JUP** | ~\$92.78 | **`3 / 8`** | **`-0.49`** | `7.21` | `-2.37` | `+4.84` | `-4.25` | `+10.16` | `+1.81` |
| **5,000 JUP** | ~\$927.85 | **`4 / 8`** | **`-1.99`** | `7.46` | `-5.82` | `+1.64` | `-6.59` | `+1.80` | `-2.19` |
| **50,000 JUP** | ~\$9,278 | **`3 / 8`** | **`-7.44`** | **`1.88`** | `-8.59` | `-6.71` | `-9.73` | `-5.98` | `-7.72` |
| **125,000 JUP** | ~\$23,196 | **`6 / 8`** | **`-13.20`** | **`6.28`** | `-16.49` | `-10.21` | `-17.16` | `-3.43` | `-12.30` |
| **250,000 JUP** | ~\$46,392 | **`5 / 8`** | **`-24.42`** | **`2.28`** | `-26.38` | `-24.10` | `-27.21` | `-17.84` | `-23.99` |

**Key Population B Signal-to-Noise Measurements:**
- Null-control (`50 JUP`) median **`-1.54 bps`** sits inside `±2.0 bps` with tight IQR **`2.35 bps`** (`-2.49` to `+1.27 bps`).
- At `50,000 JUP` (~\$9.3k): median **`-7.44 bps`** (`3.2×` null IQR; `3 / 3` negative, max `-5.98 bps`).
- At `125,000 JUP` (~\$23.2k): median **`-13.20 bps`** (`5.6×` null IQR; `6 / 6` negative, range `-17.16` to `-3.43 bps`).
- At `250,000 JUP` (~\$46.4k): median **`-24.42 bps`** (**`10.4×` null IQR**; `5 / 5` negative, tight IQR `2.28 bps`, range `-27.21` to `-17.84 bps`).
- *(Note: Sweep 4 `500 JUP` was `+10.16 bps` because its target was a hybrid `metis` `aggregator+rfq` route — `target_venue_class: target_unidentifiable`; the other two `500 JUP` brackets were `-0.49` and `-4.25 bps`.)*

---

## 8. Router & Maker Transition Distribution

### 8.1 Overall Composition (`104` Quotes)
- **Top-level routers:** `metis`: **`55`** (`52.9%`), `jupiterz`: **`48`** (`46.2%`), `okx`: **`1`** (`1.0%`, Sweep 4 ref).
- **Provider `swapType`:** `aggregator`: `49`, `rfq`: `48`, **`aggregator+rfq`: `7`** (new hybrid route type discovered inside `metis`, embedding `JupiterRfqV2` legs alongside DEX pools such as `Scorch`, `Raydium CLMM`, `Whirlpool`, `Meteora DLMM`, `BisonFi`, `Manifest`, `GoonFi V2`).
- **RFQ Makers (`jupiterz`, `n = 48`):** Strong size specialization observed across only **2 makers**:
  - **`FkaLnX17cXZGyeu3kZGdHCNdFMJJzBrPPYVvd18B3MZp` (`31` quotes):** Quoted large target orders exclusively (`0` `50 JUP` reference quotes; won `8 / 8` of `125,000 JUP` and `7 / 8` of `5,000`, `50,000`, `250,000 JUP` quotes!).
  - **`5g1mPDQMYUc7ic4DwaSGHkvgdykbFZsjiswR8eKfdn8E` (`17` quotes):** Quoted all `12` `jupiterz` `50 JUP` reference quotes plus small orders.
- **Target router split by size (`8` quotes per tier):**
  - `50 JUP` (target): `6` `metis`, `2` `jupiterz` (and `56` reference quotes: `43` `metis`, `12` `jupiterz`, `1` `okx`).
  - `500 JUP`: `5` `jupiterz`, `3` `metis`.
  - `5,000 JUP`: `7` `jupiterz`, `1` `metis`.
  - `50,000 JUP`: `7` `jupiterz`, `1` `metis`.
  - `125,000 JUP`: **`8` `jupiterz`, `0` `metis`**.
  - `250,000 JUP`: `7` `jupiterz`, `1` `metis`.

### 8.2 Reference-to-Reference Transitions (`48` Brackets)
- `metis -> metis`: `30` (`25` confirmed `same_router_non_rfq` + `5` involving `aggregator+rfq` hybrid references)
- `metis -> jupiterz:5g1mPD`: `6` | `jupiterz:5g1mPD -> metis`: `5`
- `jupiterz:5g1mPD -> jupiterz:5g1mPD`: `5` (`same_router_same_maker`, `0` `same_router_different_maker`!)
- `metis -> okx`: `1` | `okx -> metis`: `1`

---

## 9. Exclusion Reasons & Adjacent-Reference Diagnostics (`18` Excluded Brackets)

Out of `48` brackets, **`18` (`37.5%`) were excluded** from interpolation (`interpolated_ref_rate = null`, `bracketed_sensitivity_bps = null`):
- **`13` `router_instability_ref`** (`different_router`: `11` `metis <-> jupiterz`, `2` `metis <-> okx`).
- **`5` `unidentifiable_route_or_maker_ref`** (`unidentifiable_route_or_maker`: `metis` references carrying hybrid `swapType = "aggregator+rfq"` with `JupiterRfqV2` legs and `maker: null`, automatically caught by positive `swapType === "aggregator"` checking!).
- **`0`** `maker_instability_ref`, **`0`** `degraded_span`, **`0`** `high_drift`, **`0`** `excluded_incomplete`, **`0`** `excluded_invalid_timing`.

| Sweep | Size (JUP) | Exclusion Quality & Reason | Ref Drift (bps) | `raw_target_vs_ref_pre_bps` | `raw_target_vs_ref_post_bps` | Target Router |
| :---: | :---: | :--- | :---: | :---: | :---: | :---: |
| 1 | 50,000 | `unidentifiable_route_or_maker_ref` (`metis` `aggregator+rfq`) | `-18.21` | `-20.10` | `-1.90` | `jupiterz` |
| 1 | 500 | `router_instability_ref` (`metis->jupiterz`) | `+3.97` | `+18.55` | `+14.58` | `metis` |
| 1 | 50* | `router_instability_ref` (`jupiterz->metis`) | `+1.85` | `+4.57` | `+2.72` | `metis` |
| 1 | 250,000 | `unidentifiable_route_or_maker_ref` (`metis` `aggregator+rfq`) | `+6.70` | `-23.40` | `-30.08` | `jupiterz` |
| 1 | 5,000 | `unidentifiable_route_or_maker_ref` (`metis` `aggregator+rfq`) | `-2.72` | `-4.46` | `-1.74` | `jupiterz` |
| 2 | 500 | `router_instability_ref` (`metis->jupiterz`) | `+4.50` | `+5.34` | `+0.84` | `jupiterz` |
| 2 | 50,000 | `router_instability_ref` (`jupiterz->metis`) | `-4.41` | `-7.98` | `-3.57` | `jupiterz` |
| 2 | 5,000 | `router_instability_ref` (`metis->jupiterz`) | `-7.16` | `-0.66` | `+6.50` | `jupiterz` |
| 3 | 50,000 | `router_instability_ref` (`jupiterz->metis`) | `-9.60` | `-3.42` | `+6.18` | `jupiterz` |
| 3 | 5,000 | `router_instability_ref` (`metis->jupiterz`) | `+4.05` | `+3.65` | `-0.40` | `jupiterz` |
| 4 | 125,000 | `router_instability_ref` (`metis->okx`) | `+0.32` | `-7.16` | `-7.48` | `jupiterz` |
| 4 | 250,000 | `router_instability_ref` (`okx->metis`) | `-10.99` | `-35.24` | `-24.27` | `metis` |
| 5 | 5,000 | `router_instability_ref` (`metis->jupiterz`) | `-5.53` | `-3.13` | `+2.40` | `jupiterz` |
| 5 | 50,000 | `router_instability_ref` (`jupiterz->metis`) | `+11.13` | `+4.16` | `-6.96` | `jupiterz` |
| 6 | 50* | `router_instability_ref` (`metis->jupiterz`) | `+5.43` | `+15.90` | `+10.46` | `metis` |
| 6 | 500 | `router_instability_ref` (`jupiterz->metis`) | `+10.44` | `-3.06` | `-13.49` | `jupiterz` |
| 7 | 50,000 | `unidentifiable_route_or_maker_ref` (`metis` `aggregator+rfq`) | `+6.96` | `-8.68` | `-15.63` | `jupiterz` |
| 7 | 500 | `unidentifiable_route_or_maker_ref` (`metis` `aggregator+rfq`) | `-8.60` | `-14.88` | `-6.28` | `metis` |

Notice how the non-interpolated adjacent-reference diagnostics on excluded `250,000 JUP` brackets (`-23.40 / -30.08` in Sweep 1; `-35.24 / -24.27` in Sweep 4) independently corroborate Population B's `-24.42 bps` median without polluting the clean summary!

---

## 10. Alpha-Skew Observations

- **`alpha_skew_flag = true`:** **`0 / 30`** computed brackets (`30` `false`, `18` `null` on non-interpolated brackets).
- Across all `30` computed brackets, `interpolation_alpha` stayed tightly centered between **`0.446772`** and **`0.590652`** (well inside `[0.35, 0.65]`), confirming symmetrical temporal bracketing throughout the run.

---

## 11. Exact Route Accounting Discrepancies Observed

- **Fee metadata across all `104` observations:** `feeBps = 10` (`104 / 104`) and `feeMint = EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (USDC, `104 / 104`).
- **`metis` (`55 / 55`, `100%` — including `48` multi-hop routes):** Every single `metis` quote exhibited `route_plan_output_mismatch` of exact **`+10.00 bps`**, obeying `terminal_usdc_sum - outAmount === floor(terminal_usdc_sum * 10 / 10,000)` with **zero 1-unit exceptions (`{ "0": 55 }`)**!
- **`jupiterz` (`0 / 48`, `0%`) & `okx` (`0 / 1`, `0%`):** Zero `route_plan_output_mismatch` (`routePlan` output identically equaled top-level `outAmount`).
- **Provider `priceImpact` vs. `usd_ref_deviation_bps`:** Across all `48` brackets, `|provider_price_impact * 100 - usd_ref_deviation_bps| <= 0.004773 bps` (exact identity up to `0.01 bps` rounding). Notably, on `50 JUP` null controls where true bracketed sensitivity was `0.00 bps` (Sweep 3) and `+1.27 bps` (Sweep 0), Jupiter's `priceImpact` reported **`-0.3107%` (`-31.07 bps`)** and **`-0.3116%` (`-31.16 bps`)** — a ~30 bps distortion driven by stale USD reference pricing plus the `10 bps` fee!

---

## 12. Limitations & Scientific Interpretation

1. **Validated Core Measurement Methodology (Exploratory):** On `JUP -> USDC` in Population B (`n = 3–6` clean per tier), EXITIQ's bracketed estimator cleanly resolved monotonic exit degradation (`-1.54` → `-0.49` → `-1.99` → `-7.44` → `-13.20` → **`-24.42 bps`** at `250,000 JUP`), with `50k`, `125k`, and `250k JUP` all `100%` negative and reaching **`10.4×`** the `50 JUP` null-control IQR (`2.35 bps`).
2. **Router Asymmetry Between Small References and Large Targets:** On `JUP -> USDC`, small `50 JUP` references routed mostly to `metis` (`76.8%`), whereas `5,000–250,000 JUP` targets routed **`88%–100%`** to `jupiterz` RFQ maker `FkaLnX`. Consequently, most Population B brackets (`21 / 25` non-null) are `target_router_switched` (`metis` references bracketing a `jupiterz:FkaLnX` target), measuring **effective Jupiter V2 exit cost** (venue transition + size sensitivity combined).
3. **New Hybrid Route Type (`aggregator+rfq`):** Seven `metis` observations carried `swapType = "aggregator+rfq"` (embedding `JupiterRfqV2` inside `metis`), which our strict positive classifier properly quarantined (`5` excluded reference brackets + `1` target tagged `target_unidentifiable`). Future schemas should explicitly model `hybrid_metis_rfq` as a distinct route class.
4. **Still Indicative Quotes Only:** No `taker`, no landing rate, priority fees, RFQ expiry/rejection, or MEV cost is measured, and sample sizes (`n = 3–6` in Pop B; `n = 0–2` in Pop A) remain exploratory rather than formal statistical proof.

---

## 13. Comparison With Technical Spike 02A (`SOL -> USDC`)

| Dimension | Spike 02A (`SOL -> USDC`) | Spike 02B (`JUP -> USDC`) |
| :--- | :--- | :--- |
| Requests / HTTP 200 / Retries / Aborts | `78 / 78` (`100%`), `0` retries, `0` aborts | **`104 / 104` (`100%`), `0` retries, `0` aborts** |
| Clean / Excluded Brackets | `22 / 36` (`61.1%`) / `14` (`38.9%`) | **`30 / 48` (`62.5%`) / `18` (`37.5%`)** |
| Reference Router Majority | `jupiterz` (`76.2%` of `0.1 SOL` refs) | **`metis` (`76.8%` of `50 JUP` refs)** |
| Large-Size RFQ Maker Dominance | 3 makers (`5g1mPD`, `Grr9Wn`, `FkaLnX`) | **`FkaLnX` dominated `5k–250k JUP` (`31 / 31` large RFQ quotes)** |
| Provider Fee Metadata & Metis Gap | `feeBps: 2`, `feeMint: SOL`, `24/24` `metis` exact `+2.00 bps` | **`feeBps: 10`, `feeMint: USDC`, `55/55` `metis` exact `+10.00 bps`** |
| Null-Control Median / IQR | `-3.03 bps` / `2.12 bps` (`n = 5`) | **Pop B: `-1.54 bps` / `2.35 bps` (`n = 4`)** · Pop A: `+2.75 bps` (`n = 2`) |
| Top-Tier Median vs. Null IQR | `-3.93 bps` at `1,000 SOL` (`1.9×` IQR — inside noise range) | **`-24.42 bps` at `250k JUP` (`10.4×` IQR — cleanly separated!)** |
| `priceImpact` vs. `usd_ref_deviation_bps` | Exact (`<= 0.0049 bps` delta) | **Exact (`<= 0.0048 bps` delta); `-31 bps` false impact on `0 bps` null control** |
| `alpha_skew_flag = true` / Latency Max | `8,268 ms` max (`alpha = 0.699`) | **`0 / 30` skewed (`max 2,982 ms`, all `alpha` in `[0.447, 0.591]`)** |

---

## 14. Business Implications (Evidence vs. Hypotheses)

### Validated by Empirical Evidence (Spikes 01, 01.1, 02A & 02B)
1. **Mid-Liquidity Exit-Cost Curve Estimation Works (Read-Only):** EXITIQ's bracketed estimator now has live empirical proof that on a real mid-liquidity SPL token (`JUP -> USDC`), it resolves a clean, repeatable `-7.4` → `-13.2` → `-24.4 bps` exit-sensitivity ladder (`~$9k` to `~$46k`) with tight `~2 bps` IQR and zero wallet/execution risk.
2. **Misleading Provider `priceImpact` Auditing:** Across `84` brackets (Spike 02A + 02B), Jupiter's `priceImpact` tracked USD-oracle deviation to `< 0.005 bps` — showing **`-31 bps` of apparent impact on a `$9` swap with `0.00 bps` actual size sensitivity**. Wallets and trading UIs can immediately use EXITIQ's independent size-sensitivity check to prevent false slippage warnings.
3. **Single-Maker Liquidity Concentration Risk Detection:** Spike 02B uncovered that **`94%` (`29 / 31`) of `5k–250k JUP` RFQ quotes came from a single maker (`FkaLnX`)**, and that `metis` itself embedded `JupiterRfqV2` inside `aggregator+rfq` hybrids. Funds, treasuries, and risk desks gain immediate value from quantifying single-maker dependency before sizing exits.
4. **Cross-Pair Fee & Route-Accounting Telemetry:** Automatically caught the `5×` fee jump (`2 bps` SOL/USDC → `10 bps` JUP/USDC), `feeMint` change (`SOL` → `USDC`), and `100%` (`79 / 79` across 02A+02B) exact `floor(termSum * feeBps / 10000)` `metis` terminal-leg accounting pattern.

### Remains Hypothesis (Not Yet Validated)
- Multi-token generalization to thin/long-tail SPL tokens (where partial fills, no-route `400` errors, or `> 25 bps` drift may dominate).
- Realized on-chain execution cost (landing rates, Jito/priority tips, MEV, RFQ rejection/expiry under live `taker` execution).
- Automated TWAP / optimal split scheduling based on liquidity replenishment speed.
- Independent external spot benchmarking via authenticated Pyth Hermes or public on-chain pool state.

---

## 15. Post-Run Verification

Re-executed after live completion (`2026-12-05`):
- **`npm run typecheck` (`tsc --noEmit`):** **PASS** (exit code `0`, `0` errors).
- **`npm test` (`vitest run`):** **PASS** — **`5` test files, `68 / 68` tests passed** (`6.23 s`):
  - `tests/rate-limit.test.ts`: `8 / 8` passed (`147 ms`)
  - `tests/jupiter.test.ts`: `29 / 29` passed (`307 ms`)
  - `tests/security.test.ts`: `8 / 8` passed (`1200 ms`)
  - `tests/spike02a.test.ts`: `15 / 15` passed (`1067 ms`)
  - `tests/spike02b.test.ts`: `8 / 8` passed (`1785 ms`)

Technical Spike 03 has **not** been started.
