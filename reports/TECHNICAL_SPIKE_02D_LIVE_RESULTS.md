# EXITIQ — Technical Spike 02D: Live Execution Results
## Independent Bracket Validation & Cross-Asset Robustness (`JUP -> USDC` & `RAY -> USDC`)

**Project:** EXITIQ  
**Phase:** Technical Spike 02D — Live Read-Only Execution Results  
**Execution Date (UTC):** `2026-12-05T21:11:38.120Z` to `2026-12-05T22:13:56.929Z` (`1h 02m 23s`)  
**Mode:** Strictly read-only, unauthenticated `GET https://api.jup.ag/swap/v2/order` only (zero wallets, zero `taker`, zero signing, zero execution, zero RPC, zero Pyth)  
**Output Datasets:**
- Arm 1 (`JUP -> USDC`): `data/spike02d_jup_quotes.{json,csv}`, `data/spike02d_jup_brackets.{json,csv}`
- Arm 2 (`RAY -> USDC`): `data/spike02d_ray_quotes.{json,csv}`, `data/spike02d_ray_brackets.{json,csv}`  
**Companion Audit & Decision Records:**
- [TECHNICAL_SPIKE_02D_LIVE_DATA_AUDIT.md](./TECHNICAL_SPIKE_02D_LIVE_DATA_AUDIT.md)
- [TECHNICAL_SPIKE_02D_DECISION_RECORD.md](./TECHNICAL_SPIKE_02D_DECISION_RECORD.md)

---

## 1. Executive Summary

Technical Spike 02D completed **both authorized arms with zero failures, zero retries, and zero aborts**:

- **Total Requests & Budget:** **`180 / 180` planned HTTP `200` responses** (`90 / 100` Arm 1 + `90 / 100` Arm 2 = **`180 / 200` combined atomic attempts**; `0` retries; `0` auth/rate-limit/security errors; `0` reference-reuse violations).
- **Decisive Cross-Asset Finding (Informative Structural Pivot Confirmed):**
  - Under **independent unchained brackets** and **strict 3-leg 6-way classification**, position-size quote sensitivity **persists strongly and scales with asset thinness** across both `JUP -> USDC` and `RAY -> USDC`:
    - **`JUP -> USDC`** (median ref rate `0.189506 USDC/JUP`): Null `50 JUP` (`~\$9.48`, strict `same_router_non_rfq`, `n = 5`) = **`+0.27 bps`** (range `[-2.59, +0.50]`); `50,000 JUP` (`~\$9.48k`, diagnostic target-switched `n = 7`: `4` `metis`-ref `-3.63 bps` + `3` `5g1mPD`-ref `-3.09 bps`) = **`-3.09 bps`**; `250,000 JUP` (`~\$47.4k`) = **`-19.33 bps`** (`n = 1` strict `same_router_non_rfq`, Sweep 5) and **`-25.22 bps`** (`n = 3` diagnostic target-switched: `2` `metis`-ref at `-25.22` & `-25.47 bps`, `1` `5g1mPD`-ref at `-16.92 bps`) — closely replicating Spike 02B's `-24.42 bps`.
    - **`RAY -> USDC`** (median ref rate `1.070045 USDC/RAY`): Null `10 RAY` (`~\$10.70`, strict `same_router_non_rfq`, **`n = 8`**) = **`-0.01 bps`** (range `[-4.95, +4.95]`, LOSO `[-0.02, 0.00]`); `10,000 RAY` (`~\$10.70k`, `n = 9` homogeneous `metis`-ref → `jupiterz:FkaLnX` target) = **`-12.64 bps`** (IQR `6.23`, MAD `3.25`, LOSO `[-13.47, -11.88]`); `50,000 RAY` (`~\$53.5k`, `n = 9` homogeneous `metis`-ref → `jupiterz:FkaLnX` target) = **`-40.75 bps`** (IQR `3.63`, MAD `2.20`, LOSO `[-41.08, -40.45]`).
  - **Hypothesis H4 Falsified (Pure AMM Persistence):** Even on the thinner DeFi SPL token `RAY -> USDC`, **`20 / 20` (`100%`)** of intermediate (`10k RAY`) and large (`50k RAY`) targets — and **`19 / 20` (`95%`)** of `50k–250k JUP` targets — were absorbed by a **single private RFQ maker (`FkaLnX`)**. Across both arms combined, **`39 / 40` (`97.5%`)** of `\$10k–\$53k` exit quotes routed to `jupiterz:FkaLnX`, leaving only **`1 / 40`** (`2.5%`, Arm 1 Sweep 5 `250k JUP`) as strict 3-leg `same_router_non_rfq`.
  - **Product Implication:** This confirms Design §14's **Informative Pivot** outcome — under default Jupiter Swap V2 meta-routing, EXITIQ's live quote-sensitivity signal at meaningful exit sizes (`>= \$10k`) is structurally **reference-stable cross-venue meta-routed sensitivity** (`metis` small reference → `jupiterz:FkaLnX` large target) paired with mandatory single-maker RFQ concentration alerts, NOT pure on-chain AMM depth.

---

## 2. Execution Metadata & Operational Summary

| Parameter | Arm 1 (`JUP -> USDC`) | Arm 2 (`RAY -> USDC`) | Combined |
|---|---|---|---|
| `run_id` | `0138df54-277d-4ba2-bfce-4371b422b56d` | `25372c16-f16b-46fc-ae0a-ad1f0400be69` | — |
| `prng_seed` | `20260204` | `20260205` | — |
| Started (UTC) | `2026-12-05T21:11:38.120Z` | `2026-12-05T21:42:41.356Z` | `21:11:38Z` |
| Finished (UTC) | `2026-12-05T21:42:38.753Z` | `2026-12-05T22:13:56.929Z` | `22:13:56Z` |
| Sweeps completed / planned | `10 / 10` | `10 / 10` | `20 / 20` |
| HTTP `200` / Planned | `90 / 90` (`100%`) | `90 / 90` (`100%`) | `180 / 180` (`100%`) |
| HTTP Attempts / Ceiling | `90 / 100` (`0` retries) | `90 / 100` (`0` retries) | **`180 / 200`** (`0` retries) |
| Abort / Early-Stop Reason | `null` (none) | `null` (none) | None |
| Min / Median / Max Cooldown (`ms`) | `2,500` / `2,508` / `180,040` | `2,500` / `2,509` / `180,020` | `>= 2,500 ms` (`100%`) |
| Min / Median / P95 / Max Latency (`ms`) | `180` / `232` / `1,401` / `2,995` | `176` / `249` / `2,118` / `4,630` | All `< 10,000 ms` |
| Median Reference Rate (`USDC/token`) | `0.189506` (`[0.185562, 0.190882]`) | `1.070045` (`[1.066547, 1.076164]`) | — |
| `feeBps` / `feeMint` Observed | `10` / `USDC` (`90/90`) | `10` / `USDC` (`90/90`) | `10` / `USDC` (`180/180`) |

---

## 3. Six-Way Routing Classification & Venue Concentration

### 3.1 Strict 3-Leg 6-Way Bracket Counts (`30` Independent Brackets Per Arm)

| 6-Way Routing Class | Arm 1 (`JUP -> USDC`) | Arm 2 (`RAY -> USDC`) | Disposition |
|---|---:|---:|---|
| `same_router_non_rfq` | `6` (`5` null, `0` mid, `1` large) | `8` (`8` null, `0` mid, `0` large) | **Strict Matched Non-RFQ** |
| `rfq_maker_stable` | `0` | `0` | **Strict Maker-Stable RFQ** |
| `rfq_maker_changed` | `4` (`4` `5g1mPD -> FkaLnX` ref-stable diag) | `0` | **Diagnostic / Excluded** |
| `router_changed` | `15` (`6` ref-stable diag + `9` ref-unstable excl) | `20` (`18` ref-stable diag + `2` ref-unstable excl) | **Diagnostic / Excluded** |
| `hybrid_or_unidentifiable` | `5` (`4` in ref + `1` in null target) | `2` (`1` in ref + `1` in null target) | **Quarantined (`0` leaks)** |
| `unknown_or_incomplete` | `0` | `0` | **Excluded** |

### 3.2 Quote-Level Router & Maker Distribution (`90` Quotes Per Arm)

| Role & Tier | Arm 1 (`JUP -> USDC`) | Arm 2 (`RAY -> USDC`) |
|---|---|---|
| **References (`60` quotes)** | `metis(agg)`: `34`, `jupiterz:5g1mPD`: `22`, `metis(agg+rfq)`: `4` | `metis(agg)`: `57`, `jupiterz:FkaLnX`: `2`, `metis(agg+rfq)`: `1` |
| **Target — Null (`10` quotes)** | `metis(agg)`: `7`, `jupiterz:5g1mPD`: `2`, `metis(agg+rfq)`: `1` | `metis(agg)`: `9`, `metis(agg+rfq)`: `1` |
| **Target — Intermediate (`10` quotes)** | **`jupiterz:FkaLnX`: `10 / 10` (`100%`)** | **`jupiterz:FkaLnX`: `10 / 10` (`100%`)** |
| **Target — Large (`10` quotes)** | **`jupiterz:FkaLnX`: `9 / 10` (`90%`)**, `metis(agg)`: `1` (S5) | **`jupiterz:FkaLnX`: `10 / 10` (`100%`)** |

**Key Routing Observation:** On both assets, private RFQ maker **`FkaLnX`** captured `95%–100%` of `\$10k–\$53k` exit quotes, while **`metis` (`aggregator`)** dominated small `\$10` reference quotes (`95%` on `RAY`, `57%` on `JUP`, where `5g1mPD` took `37%` of small references). All `7` `aggregator+rfq` hybrid quotes (`5` in Arm 1, `2` in Arm 2 — including `100% JupiterRfqV2` in Arm 1 S7 and `98.26% JupiterRfqV2` in Arm 1 S4 target) were quarantined with **zero** leaks into pure populations.

---

## 4. Arm 1 (`JUP -> USDC`) Position-Size Sensitivity Results

*(All numbers verified by exact `BigInt` half-away-from-zero recomputation; negative bps = worse quoted exit rate than interpolated reference.)*

### 4.1 Strict Matched Non-RFQ (`same_router_non_rfq`)
| Tier | Approx. Notional | `n` | Median (`bps`) | IQR (`bps`) | MAD (`bps`) | Min / Max (`bps`) | LOSO Median Range (`bps`) | Per-Sweep Values (`bps`) |
|---|---:|---:|---:|---:|---:|---|---|---|
| `50 JUP` (Null) | `\$9.48` | `5` | **`+0.27`** | `1.74` | `0.23` | `-2.59 / +0.50` | `[-0.49, +0.39]` | S0 `+0.50`, S1 `+0.27`, S5 `+0.50`, S7 `-2.59`, S8 `-1.24` |
| `50,000 JUP` | `\$9,475` | `0` | `null` | `null` | `null` | — | — | *(10/10 targets switched to `jupiterz:FkaLnX`)* |
| `250,000 JUP` | `\$47,377` | `1` | **`-19.33`** | `null` | `null` | `-19.33 / -19.33` | `null` | S5 **`-19.33`** *(first strict 3-leg non-RFQ Metis `250k JUP` bracket observed!)* |

### 4.2 Reference-Stable Target-Switched Diagnostic (Separate Bucket — NEVER Pooled With Pure Non-RFQ)
| Tier & Sub-Stratum | `n` | Median (`bps`) | IQR (`bps`) | MAD (`bps`) | Min / Max (`bps`) | LOSO Range (`bps`) | Individual Sweep Values (`bps`) |
|---|---:|---:|---:|---:|---|---|---|
| **`50,000 JUP` — Combined Ref-Stable Switched** | `7` | **`-3.09`** | `3.32` | `1.88` | `-6.65 / +0.24` | `[-3.81, -2.53]` | See sub-strata below |
| ↳ `metis`-ref → `jupiterz:FkaLnX` (`ref_stable_non_rfq__target_router_changed`) | `4` | **`-3.63`** | — | — | `-6.65 / -1.21` | — | S0 `-5.29`, S5 `-1.21`, S6 `-6.65`, S8 `-1.97` |
| ↳ `5g1mPD`-ref → `FkaLnX` (`ref_maker_stable__target_maker_changed`) | `3` | **`-3.09`** | — | — | `-4.52 / +0.24` | — | S4 `-3.09`, S7 `+0.24`, S9 `-4.52` |
| **`250,000 JUP` — Combined Ref-Stable Switched** | `3` | **`-25.22`** | `4.28` | `0.25` | `-25.47 / -16.92` | `[-25.35, -21.07]` | See sub-strata below |
| ↳ `metis`-ref → `jupiterz:FkaLnX` (`ref_stable_non_rfq__target_router_changed`) | `2` | **`-25.35`** | — | — | `-25.47 / -25.22` | — | S0 `-25.22`, S1 `-25.47` |
| ↳ `5g1mPD`-ref → `FkaLnX` (`ref_maker_stable__target_maker_changed`) | `1` | **`-16.92`** | — | — | `-16.92 / -16.92` | — | S9 `-16.92` |

*(Excluded `250,000 JUP` brackets [`n = 6`: `4` `ref_router_changed` + `2` `hybrid_in_reference`] showed raw adjacent deltas around `-16.9` to `-33.8 bps` — confirming exclusions did not create the negative effect.)*

---

## 5. Arm 2 (`RAY -> USDC`) Position-Size Sensitivity Results

### 5.1 Strict Matched Non-RFQ (`same_router_non_rfq`)
| Tier | Approx. Notional | `n` | Median (`bps`) | IQR (`bps`) | MAD (`bps`) | Min / Max (`bps`) | LOSO Median Range (`bps`) | Per-Sweep Values (`bps`) |
|---|---:|---:|---:|---:|---:|---|---|---|
| `10 RAY` (Null) | `\$10.70` | **`8`** | **`-0.01`** | `2.79` | `2.40` | `-4.95 / +4.95` | `[-0.02, 0.00]` | S0 `+4.95`, S1 `-0.02`, S3 `-0.07`, S5 `-4.95`, S6 `+4.19`, S7 `-3.81`, S8 `0.00`, S9 `+0.98` |
| `10,000 RAY` | `\$10,700` | `0` | `null` | `null` | `null` | — | — | *(10/10 targets switched to `jupiterz:FkaLnX`)* |
| `50,000 RAY` | `\$53,502` | `0` | `null` | `null` | `null` | — | — | *(10/10 targets switched to `jupiterz:FkaLnX`)* |

### 5.2 Reference-Stable Target-Switched Diagnostic (`100%` Homogeneous `metis`-ref → `jupiterz:FkaLnX`)
| Tier | Approx. Notional | `n` | Median (`bps`) | IQR (`bps`) | MAD (`bps`) | Min / Max (`bps`) | LOSO Median Range (`bps`) | Per-Sweep Values (`bps`) |
|---|---:|---:|---:|---:|---:|---|---|---|
| **`10,000 RAY`** | `\$10,700` | **`9`** | **`-12.64`** | `6.23` | `3.25` | `-16.38 / -4.15` | **`[-13.47, -11.88]`** | S0 `-12.64`, S1 `-8.59`, S2 `-4.15`, S3 `-14.29`, S4 `-16.38`, S5 `-15.89`, S7 `-4.81`, S8 `-14.82`, S9 `-11.11` |
| **`50,000 RAY`** | `\$53,502` | **`9`** | **`-40.75`** | `3.63` | `2.20` | `-50.17 / -33.30` | **`[-41.08, -40.45]`** | S0 `-41.41`, S1 `-36.64`, S3 `-45.43`, S4 `-42.95`, S5 `-39.32`, S6 `-33.30`, S7 `-40.75`, S8 `-50.17`, S9 `-40.15` |

*(Single excluded bracket at `10,000 RAY` [S6, `ref_router_changed`] had raw deltas `-10.12 / -9.67 bps`; single excluded bracket at `50,000 RAY` [S2, `ref_router_changed`] had raw deltas `-39.00 / -40.85 bps` — tightly aligned with the clean diagnostic medians.)*

---

## 6. Hypothesis Verdicts (`H1–H5`)

| Hypothesis | Verdict | Empirical Evidence |
|---|---|---|
| **H1 (Unchained Bracket Integrity)** | **CONFIRMED** | `0` reference reuse across `180` quotes; `0` `degraded_span` (`> 12,000 ms`) and `0` `high_drift` (`> 25 bps`) failures across all `60` brackets (max clean span `8,713 ms`). |
| **H2 (Strict Hybrid Quarantine)** | **CONFIRMED** | All `7` `aggregator+rfq` quotes (`5` JUP, `2` RAY — including `2` hybrid targets and `5` hybrid refs) quarantined cleanly with `0` leaks. |
| **H3 (`JUP -> USDC` Routing Reality)** | **CONFIRMED** | Only `1 / 20` non-null JUP brackets (`S5 250k = -19.33 bps`) remained strict 3-leg `same_router_non_rfq`; `19 / 20` switched to `jupiterz:FkaLnX`. |
| **H4 (`RAY -> USDC` Pure Non-RFQ Persistence)** | **FALSIFIED (Informative Pivot)** | `0 / 20` non-null RAY brackets stayed on `metis`; **`20 / 20` (`100%`)** routed to `jupiterz:FkaLnX`, demonstrating that single-maker RFQ absorption generalizes across mid-cap SPL pairs under default Jupiter V2 meta-routing. |
| **H5 (Null-Control Separation)** | **CONFIRMED (Cross-Venue)** | At `~\$50k`, both `250k JUP` (`-25.22 bps`, `n=3`; `-19.33 bps`, `n=1` strict) and `50k RAY` (`-40.75 bps`, `n=9`, max `-33.30`) separate decisively below their null-control ranges (`[-2.59, +0.50]` JUP; `[-4.95, +4.95]` RAY), with thinner `RAY` ~`1.6×` steeper than `JUP`. |

---

## 7. Accounting, Limitations & Deviations

- **Accounting Observation (Neutral Conclusion Retained):** `115 / 115` `metis` quotes (`47/47` JUP + `68/68` RAY) matched `sum(terminal_routePlan_outAmount) - outAmount === floor(sum * 10 / 10000)` with `0` exceptions, vs. `0 / 65` `jupiterz` quotes (`43` JUP + `22` RAY). Settlement interpretation remains unverified: *"Observed quote accounting difference. Settlement interpretation not independently verified."*
- **Provider `priceImpact`:** Tracked `usd_ref_deviation_bps` within `<= 0.004852 bps` (JUP) and `<= 0.004239 bps` (RAY).
- **Deviations:** None from approved parameters (`180/180` planned, `0` retries, `0` aborts, exact approved seeds and tiers).
- **Key Limitations:** Single ~31-minute calm session per pair; `97.5%` of `\$10k–\$53k` quotes supplied by a single private RFQ maker (`FkaLnX`); zero on-chain simulations or confirmed executions (`UNVERIFIED_QUOTE_ONLY`).
