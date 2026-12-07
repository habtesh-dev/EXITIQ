# EXITIQ — Technical Spike 02B Design (Finalized — Option B: Strictly Jupiter-Only)

**Status:** Approved & Implemented (Option B — Strictly Jupiter-Only) — Offline Validation Passed (`68 / 68` tests); Awaiting Explicit Project-Lead Authorization for Live Execution (Zero live experiment requests executed; Technical Spike 03 not started)  
**Prerequisite Baseline:** Technical Spike 01 ([`TECHNICAL_SPIKE_01.md`](TECHNICAL_SPIKE_01.md)), Spike 01.1 Audit ([`TECHNICAL_SPIKE_01_1_AUDIT.md`](TECHNICAL_SPIKE_01_1_AUDIT.md)), Spike 02A Live Results ([`TECHNICAL_SPIKE_02A_LIVE_RESULTS.md`](TECHNICAL_SPIKE_02A_LIVE_RESULTS.md)), and Spike 02B Offline Investigation ([`TECHNICAL_SPIKE_02B_INVESTIGATION.md`](TECHNICAL_SPIKE_02B_INVESTIGATION.md))  
**Companion Reports:** [`TECHNICAL_SPIKE_02B_IMPLEMENTATION.md`](TECHNICAL_SPIKE_02B_IMPLEMENTATION.md) · [`TECHNICAL_SPIKE_02B_PREFLIGHT.md`](TECHNICAL_SPIKE_02B_PREFLIGHT.md)  
**Mode:** Strictly Read-Only Research — No wallet connection, no `taker` parameter, no `/execute` endpoint, no transaction construction, signing, or submission, no Pyth calls, no API keys, no paid services.

---

## 1. Approved Experiment Configuration (Option B — Strictly Jupiter-Only)

| Parameter | Approved Decision | Verification Status |
| :--- | :--- | :---: |
| Experiment arm & option | **Arm 2B-2 — Option B (Strictly Jupiter-Only)** | **VERIFIED** |
| Token pair | **`JUP -> USDC`** (`6` decimals → `6` decimals; no token substitution) | **VERIFIED** *(live V2 probe `2026-12-05T17:33:27Z`)* |
| JUP input mint | `JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN` (`6` decimals) | **VERIFIED** *(Jupiter docs + live V2 probe)* |
| USDC output mint | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (`6` decimals) | **VERIFIED** *(Spikes 01, 02A & live JUP probe)* |
| Locked `BigInt` position ladder | **`50` (`50000000`), `500` (`500000000`), `5,000` (`5000000000`), `50,000` (`50000000000`), `125,000` (`125000000000`), `250,000 JUP` (`250000000000`)** | **VERIFIED** *(exact 6-decimal `BigInt` strings)* |
| Reference & null control | **`50 JUP` (`"50000000"`)** | **VERIFIED** |
| Sweeps & steps | **`8`** chained alternating sweeps × **`13`** Jupiter requests/sweep | **VERIFIED** |
| Planned requests | **`104`** planned Jupiter requests (`0` Pyth requests) | **VERIFIED** *(deterministic tests)* |
| Hard total-attempt ceiling | **`200`** HTTP attempts including bounded transient retries | **VERIFIED** *(atomic fetch guard + test)* |
| Inter-sweep pause | **`3 minutes` (`180,000 ms`)** | **VERIFIED** *(deterministic test)* |
| Post-completion cooldown | **`>= 2,500 ms`** between consecutive requests & retries | **VERIFIED** *(monotonic `while` limiter)* |
| Jupiter endpoint & auth | **`GET https://api.jup.ag/swap/v2/order`**, **Unauthenticated**, **`taker` omitted**, default meta-routing only | **VERIFIED** *(static audit + tests)* |
| Pyth Hermes | **Excluded from Spike 02B** (`pyth_enabled: false`, zero Pyth HTTP calls, zero Pyth keys) | **VERIFIED** *(static audit + tests)* |
| Max bracket span / ref drift | **`12,000 ms`** / **`25.00 bps`** | **VERIFIED** *(exact boundary tests)* |
| `alpha_skew_flag` | Diagnostic only (`alpha < 0.35 \|\| alpha > 0.65`); never modifies quotes | **VERIFIED** *(boundary test)* |
| Reference stability populations | Separate **Population A (`same_router_same_maker`, RFQ)** and **Population B (`same_router_non_rfq`, confirmed non-RFQ Metis, `maker_identity = NOT_APPLICABLE`)** | **VERIFIED** *(5-way unit tests)* |
| Transaction signing / execution | **Strictly prohibited** | **VERIFIED** (`tests/security.test.ts`) |

---

## 2. Research Questions & Falsifiable Hypotheses

**Primary Research Question:**  
On a mid-liquidity SPL token (`JUP -> USDC`), does EXITIQ's strictly read-only, Jupiter-only bracketed estimator cleanly resolve monotonic position-size exit sensitivity well above the sequential rate-limited null-control noise floor when RFQ maker-stable (`same_router_same_maker`) and confirmed non-RFQ Metis (`same_router_non_rfq`) populations are analyzed separately?

| ID | Hypothesis | Operational Evaluation |
| :---: | :--- | :--- |
| **H1 (Mid-Liquidity Signal Separation)** | Realistic exit sizes on `JUP -> USDC` (`500` to `250,000 JUP`, ~\$93 to ~\$46.4k at probe spot) incur measurable negative bracketed sensitivity exceeding `2×–3×` the `50 JUP` null-control IQR. | Evaluate clean tier medians and IQRs against the `50 JUP` null-control tier within each separate population (Population A: RFQ maker-stable; Population B: confirmed non-RFQ Metis). |
| **H2 (Strict Stability Noise Reduction)** | Enforcing non-interpolation across router switches, RFQ-maker switches, and unidentifiable routes/makers tightens null-control dispersion compared to Spike 02A's router-only gating. | Compare null-control median, IQR, and range within Population A (`same_router_same_maker`) and Population B (`same_router_non_rfq`) separately. |
| **H3 (Pair-Specific Fee & Accounting Consistency)** | The preflight `JUP -> USDC` probe revealed `feeBps: 10`, `feeMint: USDC`, and an exact `10.00 bps` terminal-leg gap (`1857555 - 1855698 = 1857 = floor(1857555 * 10 / 10000)`). Spike 02B evaluates whether this pattern holds across all `JUP -> USDC` sizes and routers. | Inspect `accounting_observations` neutrally without double-subtracting `fee_bps` or asserting unproven on-chain fee collection currency. |
| **H4 (Metric Separation on SPL Pairs)** | Jupiter's `priceImpact` continues to reflect USD-reference deviation (`usd_ref_deviation_bps`) rather than pure position-size depth impact on `JUP -> USDC`. | Report `bracketed_sensitivity_bps`, `provider_price_impact`, and `usd_ref_deviation_bps` strictly as separate columns. |

---

## 3. Token Pair & Locked Integer Base-Unit Ladder (`JUP -> USDC`)

From the read-only preflight probe (`2026-12-05T17:33:27Z`, `10 JUP -> 1.855698 USDC`, implied rate `0.185570 USDC/JUP`, `6` decimals → `6` decimals):

| Tier ID | Experimental Role | Human Size (JUP) | Exact Base Units (`BigInt` String) | Multiplier vs. Ref | Approx. USD Notional (at `$0.185570/JUP`) |
| :--- | :--- | :---: | :---: | :---: | :---: |
| `ctrl_ref` | Reference size $S_{\text{ref}}$ & Null calibration control | **`50 JUP`** | **`"50000000"`** | `1×` | ~\$9.28 |
| `tier_2` | Small retail exit | **`500 JUP`** | **`"500000000"`** | `10×` | ~\$92.78 |
| `tier_3` | Retail exit | **`5,000 JUP`** | **`"5000000000"`** | `100×` | ~\$927.85 |
| `tier_4` | Mid-size exit | **`50,000 JUP`** | **`"50000000000"`** | `1,000×` | ~\$9,278.49 |
| `tier_5` | Large exit | **`125,000 JUP`** | **`"125000000000"`** | `2,500×` | ~\$23,196.23 |
| `tier_6` | Stress-tier exit | **`250,000 JUP`** | **`"250000000000"`** | `5,000×` | ~\$46,392.45 |

---

## 4. Request Budget Arithmetic & Cadence (Jupiter-Only)

- **Chained alternating sequence per sweep (`13` Jupiter requests):**
  $$R_0 \;\rightarrow\; T_1 \;\rightarrow\; R_1 \;\rightarrow\; T_2 \;\rightarrow\; R_2 \;\rightarrow\; T_3 \;\rightarrow\; R_3 \;\rightarrow\; T_4 \;\rightarrow\; R_4 \;\rightarrow\; T_5 \;\rightarrow\; R_5 \;\rightarrow\; T_6 \;\rightarrow\; R_6$$
- **Planned Jupiter requests:** `8` sweeps × `13` steps = **`104`** (`48` scheduled brackets = `8` per size tier).
- **Pyth requests:** **`0`** (Pyth excluded under Option B).
- **Hard total-attempt ceiling:** **`200`** HTTP attempts across initial requests + bounded transient retries (`maxRetries = 2` on transient network / `408` / `429` / `5xx` only), leaving `96` retry headroom and enforced atomically inside `budgetedJupiterOnlyFetch` + per-quote retry capping.
- **Temporal controls:** `>= 2,500 ms` post-completion cooldown between requests via `SequentialRateLimiter`; `180,000 ms` (`3-minute`) pause between sweeps (`7` pauses = `21 min` + `8 × ~45–60 s` active sweep time ≈ **`27–29 minutes`** wall-clock); deterministic Mulberry32 target-order permutation per sweep (`prng_seed = 20260202`).

---

## 5. Router and RFQ-Maker Stability Classification (5-Way Rules & Separate Populations)

A bracket is NEVER classified as maker-stable merely because both `R_pre` and `R_post` report `router === "jupiterz"`, and maker stability or non-RFQ classification is NEVER inferred from missing fields.

### 5.1 Positive Per-Quote Venue Identification (`identifyQuoteVenue`)
- **Confirmed RFQ (`routeType = "rfq"`):** `swapType === "rfq"` AND valid Base58 `unknown_fields.maker` → `makerIdentity = <maker>`.
- **Confirmed Non-RFQ Metis (`routeType = "non_rfq_metis"`):** `router === "metis"` AND positive `swapType === "aggregator"` AND non-empty `route_plan` → `makerIdentity = "NOT_APPLICABLE"`.
- **Unidentifiable (`routeType = "unidentifiable"`):** Missing/unrecognized `swapType`, missing/invalid RFQ `maker`, or `metis` lacking positive `swapType === "aggregator"` or non-empty `route_plan` → `makerIdentity = "UNIDENTIFIABLE"`.

### 5.2 Five-Way Reference Stability Matrix (`ref_stability_class`)

| # | `ref_stability_class` | `ref_maker_identity` | Interpolation? | `bracket_quality` | Separate Analysis Population |
| :---: | :--- | :---: | :---: | :--- | :--- |
| **1** | `same_router_same_maker` | `<maker>` | **YES** *(span `<= 12s`, drift `<= 25 bps`, monotonic)* | `clean` *(or `degraded_span` / `high_drift`)* | **Population A (`summary_by_size_rfq_maker_stable`)** |
| **2** | `same_router_non_rfq` | `NOT_APPLICABLE` | **YES** *(span `<= 12s`, drift `<= 25 bps`, monotonic)* | `clean` *(or `degraded_span` / `high_drift`)* | **Population B (`summary_by_size_non_rfq_metis`)** — strictly separate from Population A |
| **3** | `same_router_different_maker` | `MISMATCH` | **NO** | `maker_instability_ref` | Excluded; raw & adjacent-ref diagnostics preserved |
| **4** | `different_router` | `MISMATCH` | **NO** | `router_instability_ref` | Excluded; raw & adjacent-ref diagnostics preserved |
| **5** | `unidentifiable_route_or_maker` | `UNIDENTIFIABLE` | **NO** | `unidentifiable_route_or_maker_ref` | Excluded; raw & adjacent-ref diagnostics preserved |

---

## 6. Measurement Methodology & Exact `BigInt` Calculations

1. **Bracket Midpoint Timestamps:** $t_i = \lfloor(t_{\text{start},i} + t_{\text{recv},i})/2\rfloor$; strict monotonic $t_{\text{pre}} < t_T < t_{\text{post}}$ required.
2. **Exact `BigInt` Arithmetic (`inputDecimals = 6`, `outputDecimals = 6`):** Half-up rounding away from zero (`divideBigIntHalfUp`) to `6` decimals for rates/`alpha` and `2` decimals (`0.01 bps`) for all bps metrics & R-7 percentiles.
3. **`12,000 ms` Max Bracket Span & `25.00 bps` Max Reference Drift Gates:** Brackets strictly exceeding `12,000 ms` (`degraded_span`) or `25.00 bps` (`high_drift`) are preserved in full and excluded from clean summaries.
4. **Diagnostic-Only `alpha_skew_flag`:** Exact `BigInt` check `w2 * 100n < W * 35n || w2 * 100n > W * 65n` ($\alpha < 0.35$ or $\alpha > 0.65$), `null` when non-interpolated. Never alters quote values or sensitivity.
5. **Adjacent-Reference Diagnostics:** `raw_target_vs_ref_pre_bps` and `raw_target_vs_ref_post_bps` computed via exact `BigInt` on all valid-quote pairs so excluded brackets retain transparent context while keeping `interpolated_ref_rate = null` and `bracketed_sensitivity_bps = null`.
6. **Missing / Failed Requests:** Zero interpolation; never bridge non-adjacent references; all raw observations preserved unconditionally.
7. **Fee & Price-Impact Discipline:** Top-level `outAmount` preserved verbatim (never subtracting `fee_bps` twice); `accounting_observations` recorded neutrally; `bracketed_sensitivity_bps`, `provider_price_impact`, and `usd_ref_deviation_bps` remain strictly separate columns.

---

## 7. Safety, Circuit Breakers & Isolated Outputs

- **Sole Permitted Network Path:** `GET https://api.jup.ag/swap/v2/order` only (enforced by both `JupiterQuoteClient` and Spike 02B's origin/path fetch wrapper). Zero Pyth calls, zero `/execute`, zero `taker`, zero `POST`, zero auth headers, zero wallet/signing libraries.
- **Circuit Breakers:** `>= 3` consecutive HTTP `401`/`403`; `>= 3` consecutive exhausted HTTP `429`; `>= 3` consecutive `invalid` or unexpected non-empty `transaction`; `> 25%` error/invalid share after `>= 10` observations; or `200`-attempt hard ceiling.
- **Isolated Future Live Outputs:** `data/spike02b_quotes.{json,csv}` and `data/spike02b_brackets.{json,csv}`. Output guardrail (`assertIsolatedSpike02BOutputPath`) explicitly blocks writing to Spike 01 (`data/quotes.*`), Spike 02A (`data/spike02a_*`), and all prior reports.

---

## 8. Future Research Note: Pyth Hermes Findings Retained (Excluded From Spike 02B)

Although Pyth Hermes is excluded from Spike 02B under Option B, the following preflight findings are retained for potential future phases (e.g., Spike 03+):
1. **Verified Official Pyth Feed ID (`Crypto.JUP/USD`):** `0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996` (`JUPITER / US DOLLAR`, `min_channel: "fixed_rate@200ms"`, verified via `GET https://hermes.pyth.network/v2/price_feeds?query=JUP&asset_type=crypto`; disambiguated from `Crypto.JUPUSD/USD` stablecoin feed `8ed858a2...`).
2. **Authentication Requirement Confirmed (`HTTP 401 unauthorized`):** Direct unauthenticated `GET https://hermes.pyth.network/v2/updates/price/latest?ids[]=...` returned **`HTTP 401`** (`"unauthorized"`) on `2026-12-05T17:59:43Z`. Pyth now requires `Authorization: Bearer <PYTH_API_KEY>` (obtainable via Pyth Terminal) for direct Hermes price-update endpoints.
3. **One-Minute Sponsored Heartbeat Caveat:** Pyth's sponsored Solana feed heartbeat (`60,000 ms`) does not guarantee fresh observations during shorter `~3–6 s` quote intervals; any future integration must track `pyth_age_vs_target_midpoint_ms` and `pyth_status = "stale"` explicitly and keep Pyth strictly separate from Jupiter quote calculations.
