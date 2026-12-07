# EXITIQ — Technical Spike 02 Design: Controlled Position-Size Exit Sensitivity Measurement

**Status:** Proposed Design (Pre-Implementation — No code written, no live API requests executed)  
**Prerequisite Baseline:** Technical Spike 01 ([`TECHNICAL_SPIKE_01.md`](TECHNICAL_SPIKE_01.md)) & Technical Spike 01.1 Measurement Integrity Audit ([`TECHNICAL_SPIKE_01_1_AUDIT.md`](TECHNICAL_SPIKE_01_1_AUDIT.md))  
**Mode:** Strictly Read-Only Research — No wallet connection, no `taker` parameter, no `/execute` endpoint, no transaction construction, signing, or submission.

---

## 1. Research Question and Hypotheses

### Primary Research Question
Can **symmetrically bracketed, strictly read-only sequential quote sampling** against Jupiter Swap API V2 (`GET https://api.jup.ag/swap/v2/order`) isolate statistically consistent **position-size exit sensitivity** (marginal degradation in quoted USDC per SOL as exit size grows) from short-horizon spot-price drift and cross-router venue switching?

### Secondary Research Questions
1. At what exit notional on `SOL -> USDC` does bracketed position-size exit sensitivity reliably exceed the empirical noise floor of sequential rate-limited sampling (`>= 2,500 ms` spacing)?
2. How does quoted exit sensitivity behave across router regimes (`jupiterz` RFQ vs. `metis` AMM aggregator vs. external routers such as `okx`/`dflow`)?
3. How much does bracketed position-size exit sensitivity diverge from Jupiter's provider-reported `priceImpact` and USD-reference deviation (`outUsdValue` vs. `inUsdValue`)?

### Falsifiable Hypotheses

| ID | Hypothesis | Operational Test |
| :---: | :--- | :--- |
| **H1 (Drift Cancellation)** | Linear time-interpolated bracketing (`R_pre -> T -> R_post`) cancels linear short-horizon spot drift, centering null-control triplets (`0.1 SOL` bracketed by `0.1 SOL`) near `0 bps`. | Null-control median within `±2.0 bps` and IQR strictly lower than naive unbracketed pairwise deltas. |
| **H2 (Size-Dependent Exit Degradation)** | Across an expanded exit ladder (`0.1` to `1,000 SOL`), median bracketed sensitivity becomes consistently negative (worse USDC/SOL rate) once exit size exceeds top-of-book RFQ / single-pool depth (`>= 100 SOL`). | Non-parametric trend across clean brackets (`100`, `500`, `1,000 SOL`) exceeds the null-control IQR noise floor. |
| **H3 (Router Regime Discontinuity)** | Router switching across sizes (observed in Spike 01 between `jupiterz` and `metis`/`okx`) introduces a discrete pricing-regime shift; stratifying by router agreement explains variance that trade size alone cannot. | Compare spread and median sensitivity between `router_regime = "matched"` and `router_regime = "target_switched"`. |
| **H4 (Metric Separation)** | Provider-reported `price_impact` does not track bracketed position-size sensitivity 1:1 (because Spike 01 showed `priceImpact` tracks reference USD-feed deviation and can turn positive). | Measure empirical divergence between `bracketed_sensitivity_bps` and `provider_price_impact` across sizes without merging them. |

---

## 2. Experimental Methodology and Position-Size Selection

### 2.1 Core Methodology: Chained Symmetrically Bracketed Sweeps

Spike 01 demonstrated that unbracketed sequential queries (`0.1 -> 1 -> 10 SOL` over ~8.5 s) confound static size impact with spot-price drift (producing apparent `+15.34 bps` and `+12.87 bps` price *improvement* at larger sizes as SOL ticked up).

Spike 02 addresses this without violating sequential rate limits by using a **chained alternating bracket sweep**:

$$R_0 \;\rightarrow\; T_1 \;\rightarrow\; R_1 \;\rightarrow\; T_2 \;\rightarrow\; R_2 \;\rightarrow\; \cdots \;\rightarrow\; T_m \;\rightarrow\; R_m$$

- Every target quote $T_k$ is immediately preceded by a reference quote $R_{k-1}$ and immediately followed by a closing reference quote $R_k$ at fixed reference size $S_{\text{ref}} = 0.1\text{ SOL}$.
- Chaining reuses $R_k$ as the closing reference for $T_k$ and the opening reference for $T_{k+1}$, reducing request count from $3m$ (isolated triplets) to $2m + 1$ (~33% fewer API calls per sweep) while keeping every target tightly bracketed (~6–10 seconds between $R_{k-1}$ and $R_k$).
- **Order Randomization:** In every sweep $s$, the order of the $m$ targets is permuted using a **deterministic, logged PRNG seed** (e.g., Mulberry32 seeded from `run_seed + sweep_index`). This prevents any systematic time-of-sweep bias (such as monotonically rising prices favoring later/larger sizes) while keeping sweep schedules 100% reproducible.
- **Built-in Null Calibration Control:** Every sweep includes one target at $T_{\text{ctrl}} = S_{\text{ref}} = 0.1\text{ SOL}$ (`is_null_control = true`). Because its true static size sensitivity is identically `0 bps`, the distribution of null-control brackets directly measures residual non-linear drift, quote jitter, and RFQ tick noise.

### 2.2 Pair & Position-Size Ladder Selection

**Primary Pair (Spike 02A):** `SOL -> USDC`
- `inputMint`: `So11111111111111111111111111111111111111112` (SOL, 9 decimals)
- `outputMint`: `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (USDC, 6 decimals)

**Reference Size ($S_{\text{ref}}$):** `100000000` lamports (`0.1 SOL`, ~\$5.50 at Spike 01 spot ~\$55/SOL).
- Small enough to incur negligible top-of-book depth impact.
- Large enough that USDC micro-unit integer rounding is negligible (`1 micro-USDC / 5,500,000 ≈ 0.0018 bps`).

**Target Size Ladder ($m = 6$ targets per sweep, including null control):**

| Target Tier | Input Amount (Base Units) | Human Size | Approx. Notional (at \$55/SOL) | Experimental Role |
| :--- | :---: | :---: | :---: | :--- |
| `ctrl_0.1` | `100000000` | `0.1 SOL` | ~\$5.50 | **Null calibration control** (empirical noise floor) |
| `size_1` | `1000000000` | `1 SOL` | ~\$55 | Retail baseline (continuity with Spike 01) |
| `size_10` | `10000000000` | `10 SOL` | ~\$550 | Small exit / Spike 01 router-transition region |
| `size_100` | `100000000000` | `100 SOL` | ~\$5,500 | Mid-size exit (probes RFQ ceiling & AMM transition) |
| `size_500` | `500000000000` | `500 SOL` | ~\$27,500 | Large exit (multi-pool / CLMM tick traversal expected) |
| `size_1000` | `1000000000000` | `1,000 SOL` | ~\$55,000 | Stress tier (meaningful liquidity depth consumption) |

*Note:* Lower-liquidity SPL pairs (e.g., `JUP -> USDC` or a mid-cap SPL token) are intentionally deferred to a follow-up arm (**Spike 02B**, see Unresolved Decisions) so that the bracketing methodology and noise floor are validated cleanly on a deep, continuous market first.

---

## 3. Sampling Frequency, Repetition and Temporal Controls

### 3.1 Cadence and Repetition Plan
- **Requests per sweep:** $2m + 1 = 2(6) + 1 = 13$ sequential requests.
- **Estimated sweep duration:** At `>= 2,500 ms` post-completion cooldown plus `~800–2,000 ms` observed client HTTP latency (Spike 01), each request cycle takes `~3.5–4.5 s`, giving **`~45–60 seconds` per sweep**.
- **Repetitions:** **`10` sweeps** per run (`130` total requests = `70` reference quotes + `60` bracketed target measurements = `10` independent bracketed observations per size tier).
- **Inter-sweep spacing:** **`5 minutes` (`300,000 ms`)** between the end of sweep $s$ and the start of sweep $s + 1$ (~50–60 minutes wall-clock span). This avoids sustained request bursts and samples across distinct market-microstructure windows rather than a single 5-minute volatility spike.

### 3.2 Temporal Controls and Bracket Quality Gates

Building directly on the explicit timestamps audited in Spike 01.1 (`request_started_at_utc`, `response_received_at_utc`, `request_duration_ms`, `cooldown_before_next_request_ms`):

1. **Midpoint Timestamping:** Each valid quote $i$ is anchored to its UTC midpoint timestamp:
   $$t_i = \left\lfloor \frac{t_{\text{start},i} + t_{\text{recv},i}}{2} \right\rfloor$$
   This minimizes timing bias when HTTP latency varies between `798 ms` and `2,681 ms` (as observed in Spike 01).
2. **Strict Monotonic Ordering Check:** A bracket is valid only if $t_{R_{\text{pre}}} < t_T < t_{R_{\text{post}}}$.
3. **Maximum Bracket Span Gate (`max_bracket_span_ms = 20,000 ms`):** If slow responses or transient retries stretch $t_{R_{\text{post}}} - t_{R_{\text{pre}}} > 20,000\text{ ms}$, the bracket is preserved with `bracket_quality = "degraded_span"` and excluded from primary clean summary statistics.
4. **Reference Drift Stability Gate (`max_ref_drift_bps = 25.00 bps`):** If the opening and closing reference quotes diverge by $|\Delta_{\text{drift,bps}}| > 25.00\text{ bps}$ within a single ~8 s bracket, linear interpolation becomes unreliable during fast repricing. The bracket is preserved with `bracket_quality = "high_drift"` and excluded from primary clean aggregates.

---

## 4. Jupiter Quote Parameters That Must Remain Consistent

To prevent experimental drift or hidden confounders, the following parameters must remain **strictly invariant** across every request in a Spike 02 run:

| Parameter / Control | Invariant Value | Rationale |
| :--- | :--- | :--- |
| Endpoint | `GET https://api.jup.ag/swap/v2/order` | Identical to Spike 01; `/execute` strictly blocked |
| Query keys | Strictly `{ inputMint, outputMint, amount }` | Zero extra routing overrides (`slippageBps`, `onlyDirectRoutes`, `excludeRouters`, etc. omitted to preserve default Swap V2 meta-router behavior) |
| `taker` | **Never supplied** | Enforced by strict Zod schema and runtime guardrail |
| HTTP method & redirects | `GET`, `redirect: "error"` | Prevents silent redirects or state-changing verbs |
| Headers | `Accept: application/json`; optional `x-api-key` | Authentication mode must stay constant for the entire run (`api_key_configured` logged in run metadata; never mixed mid-run) |
| Timeout & size cap | `timeoutMs = 10,000 ms` (cap `30,000 ms`); `maxResponseBytes = 1 MiB` | Prevents hung sweeps and memory abuse |
| Retry policy | `maxRetries = 2` on transient network / `408` / `429` / `5xx` only | Validation and `4xx` errors never retried |
| Accounting rule | Top-level `outAmount` used verbatim; `fee_bps` never subtracted twice | Audited in Spike 01.1 |

---

## 5. Handling Router Changes and Incomplete Observations

### 5.1 Router Change Classification (`router_regime`)

Spike 01 showed Jupiter Swap V2 switching from `jupiterz` (RFQ) at `0.1–1 SOL` to `metis` (`ZeroFi`) or `okx` at `10 SOL`. Rather than suppressing router switches or blindly pooling them, every valid bracket is tagged with `router_regime`:

| `router_regime` | Condition | Analytical Treatment |
| :--- | :--- | :--- |
| `"matched"` | `R_pre.router === T.router === R_post.router` | Cleanest same-router size-sensitivity measurement. Included in both primary pooled and router-stratified summaries. |
| `"target_switched"` | `R_pre.router === R_post.router` AND `T.router !== R_pre.router` | Reflects real effective Jupiter V2 routing transition at size $S_k$. Included in pooled effective exit sensitivity and reported in its own `(target_router, "target_switched")` stratum so venue-switch jumps are transparent. |
| `"reference_switched"` | `R_pre.router !== R_post.router` | Reference endpoints themselves switched venues across the bracket, blending cross-venue spread into the interpolated baseline. Preserved in output, flagged `bracket_quality = "router_instability_ref"`, and excluded from primary clean aggregates. |

### 5.2 Incomplete, Invalid, or Error Observations

- Every raw HTTP attempt is persisted in the raw quotes table using Spike 01.1's `data_completeness` (`complete | partial | invalid | error`), with `null` for any missing fields (never invented).
- A bracket produces a numeric `bracketed_sensitivity_bps` **only** when all three constituent quotes (`R_pre`, `T`, `R_post`) have `http_status === 200`, non-null `output_amount_base_units`, and `data_completeness ∈ {"complete", "partial"}`.
- If any constituent quote fails (`error` or `invalid` — including no-route responses at `1,000 SOL`):
  - **Do not** bridge across the missing quote using non-adjacent references.
  - Emit a bracket row with `bracket_status = "incomplete_quote"`, `bracketed_sensitivity_bps = null`, and a structured `exclusion_reason` (e.g., `"target_http_429"`, `"ref_post_validation_invalid"`).
  - Note: In a chained sweep, a single failed shared reference $R_k$ affects only its two adjacent brackets ($T_k$ and $T_{k+1}$); all other brackets in the sweep remain intact.
- **Accounting discrepancies (`routePlan`, `platformFee`, `otherAmountThreshold`):** Recorded separately via `inspectQuoteAccounting()` from Spike 01.1 and counted per bracket (`target_accounting_discrepancy_count`) without modifying `outAmount` or claiming deduction currency.

---

## 6. Benchmark Definitions and Calculation Formulas

All rate, drift, and sensitivity calculations MUST use **exact `BigInt` rational / scaled-integer arithmetic** (zero IEEE-754 floating-point division on token base units). All four execution/impact concepts from Spike 01.1 remain strictly separate and are **never combined into one score**.

### 6.1 Per-Quote Implied Execution Rate
For quote $i$ with input base units $A_{\text{in},i}$, top-level `outAmount` $A_{\text{out},i}$, and decimals $d_{\text{in}} = 9$, $d_{\text{out}} = 6$:
$$r_i = \frac{A_{\text{out},i} \cdot 10^{d_{\text{in}}}}{A_{\text{in},i} \cdot 10^{d_{\text{out}}}}$$
Displayed to `6` decimal places (`USDC/SOL`) using half-up `BigInt` rounding (`computeImpliedRate`).

### 6.2 Linear Time-Interpolated Reference Benchmark
Given integer midpoint epoch milliseconds $t_{\text{pre}} < t_T < t_{\text{post}}$, define positive integer weights:
$$w_1 = t_{\text{post}} - t_T, \qquad w_2 = t_T - t_{\text{pre}}, \qquad W = w_1 + w_2 = t_{\text{post}} - t_{\text{pre}}, \qquad \alpha = \frac{w_2}{W} \in (0, 1)$$

Because both reference quotes use the same input amount $S_{\text{ref}} = A_{\text{in,pre}} = A_{\text{in,post}}$, the linearly time-interpolated reference output at $t_T$ is:
$$\hat{A}_{\text{out,ref}}(t_T) = \frac{w_1 A_{\text{out,pre}} + w_2 A_{\text{out,post}}}{W}$$
with interpolated reference rate $\hat{r}_{\text{ref}}(t_T) = \frac{\hat{A}_{\text{out,ref}}(t_T) \cdot 10^{d_{\text{in}}}}{S_{\text{ref}} \cdot 10^{d_{\text{out}}}}$.

### 6.3 Bracketed Position-Size Exit Sensitivity (Primary Metric, bps)
Cross-multiplying exact `BigInt` terms eliminates intermediate rounding error completely:
$$\text{sensitivity}_{\text{bps}} = \frac{r_T - \hat{r}_{\text{ref}}(t_T)}{\hat{r}_{\text{ref}}(t_T)} \times 10{,}000 = \frac{A_{\text{out},T} \cdot W \cdot S_{\text{ref}} - A_{\text{in},T} \cdot (w_1 A_{\text{out,pre}} + w_2 A_{\text{out,post}})}{A_{\text{in},T} \cdot (w_1 A_{\text{out,pre}} + w_2 A_{\text{out,post}})} \times 10{,}000$$

Rounded half-up to `2` decimal places (`0.01 bps`):
- **Negative bps** (e.g., `-8.45 bps`): target size receives a *worse* USDC/SOL rate than the interpolated reference (exit price degradation).
- **Positive bps** (e.g., `+1.20 bps`): target size receives a *better* USDC/SOL rate than the interpolated reference (venue/RFQ price improvement or residual non-linear drift).

### 6.4 Reference Bracket Drift (Temporal Control Metric, bps)
$$\Delta_{\text{drift,bps}} = \frac{A_{\text{out,post}} - A_{\text{out,pre}}}{A_{\text{out,pre}}} \times 10{,}000$$
Measures spot-price movement across the bracket window.

### 6.5 Distinct Companion Metrics (Reported Separately, Never Merged)
1. **Provider-reported `price_impact`:** Exact string from Jupiter (`priceImpact`), preserved verbatim.
2. **Quote vs. USD reference-price deviation (`usd_ref_deviation_bps`):** When both `inUsdValue > 0` and `outUsdValue` are present in `unknown_fields`:
   $$\Delta_{\text{usd\_ref,bps}} = \frac{\text{outUsdValue} - \text{inUsdValue}}{\text{inUsdValue}} \times 10{,}000$$
   Recorded separately solely to track Jupiter's internal USD-oracle deviation.
3. **Actual realized execution cost:** Explicitly **not measurable** in a read-only quote spike; remains separate and out of scope.

### 6.6 Aggregate Summary Estimators (Per Size Tier & Router Stratum)
For each size tier (overall clean, `matched`, and `target_switched` strata):
- Counts: `n_scheduled`, `n_valid`, `n_clean`, `n_excluded` (by reason).
- Distribution of `bracketed_sensitivity_bps` over clean brackets: **Median (P50)**, **P25**, **P75**, **IQR (`P75 - P25`)**, **Min**, **Max**, and **Mean**.
- Signal-to-noise comparison against the `0.1 SOL` null control IQR.

---

## 7. Required Data Schema and CSV Output

Original Spike 01 files ([`data/quotes.json`](../data/quotes.json) and [`data/quotes.csv`](../data/quotes.csv)) MUST remain untouched. Spike 02 writes two linked, immutable tables plus run metadata:

### 7.1 Raw Quote Observations (`data/spike02_quotes.json` & `data/spike02_quotes.csv`)
Extends Spike 01.1's `QuoteObservationSchema` with experiment-linkage columns:
- **New linkage fields:**
  - `run_id` (UUID v4)
  - `sweep_index` (0-based integer)
  - `sequence_index` (0-based monotonic index within sweep: `0 .. 2m`)
  - `quote_role` (`"ref_open" | "ref_shared" | "ref_close" | "target"`)
  - `attempt_count` (integer `>= 1`, capturing whether transient retries occurred)
- **Existing Spike 01.1 fields (unchanged):**
  - `observation_id`, `timestamp_utc`, `request_started_at_utc`, `response_received_at_utc`, `request_duration_ms`, `cooldown_before_next_request_ms`, `input_mint`, `output_mint`, `input_amount_base_units`, `output_amount_base_units`, `router`, `fee_bps`, `fee_mint`, `other_amount_threshold`, `price_impact`, `route_plan`, `accounting_observations`, `http_status`, `provider_error`, `data_completeness`, `unknown_fields`.

### 7.2 Derived Bracketed Sensitivity Output (`data/spike02_brackets.json` & `data/spike02_brackets.csv`)

| Column | Type | Description |
| :--- | :--- | :--- |
| `run_id` | UUID string | Experiment run identifier |
| `sweep_index` | integer | 0-based sweep index |
| `bracket_id` | UUID string | Unique bracket identifier |
| `is_null_control` | boolean | `true` when `target_size_base_units === ref_size_base_units` |
| `target_size_base_units` | integer string | Exact lamports for target quote |
| `target_size_human` | decimal string | Exact SOL display (e.g., `"100"`) |
| `ref_size_base_units` | integer string | Exact lamports for reference quotes (`"100000000"`) |
| `ref_pre_observation_id` | UUID string | Foreign key to opening reference quote |
| `target_observation_id` | UUID string | Foreign key to target quote |
| `ref_post_observation_id` | UUID string | Foreign key to closing reference quote |
| `ref_pre_midpoint_utc` | ISO-8601 \| null | Opening reference midpoint UTC |
| `target_midpoint_utc` | ISO-8601 \| null | Target midpoint UTC |
| `ref_post_midpoint_utc` | ISO-8601 \| null | Closing reference midpoint UTC |
| `bracket_span_ms` | integer \| null | `t_post - t_pre` in ms |
| `interpolation_alpha` | decimal string \| null | Exact `w_2 / W` formatted to 6 decimals |
| `ref_pre_router` | string \| null | Opening reference router |
| `target_router` | string \| null | Target router |
| `ref_post_router` | string \| null | Closing reference router |
| `router_regime` | enum \| null | `"matched" \| "target_switched" \| "reference_switched"` |
| `target_swap_type` | string \| null | Extracted from `unknown_fields.swapType` if present (e.g., `"rfq"`, `"aggregator"`) |
| `ref_pre_rate` | decimal string \| null | Opening reference USDC/SOL (6 decimals) |
| `target_rate` | decimal string \| null | Target USDC/SOL (6 decimals) |
| `ref_post_rate` | decimal string \| null | Closing reference USDC/SOL (6 decimals) |
| `interpolated_ref_rate` | decimal string \| null | Time-interpolated reference USDC/SOL at `t_T` (6 decimals) |
| `ref_drift_bps` | decimal string \| null | Reference drift from `R_pre` to `R_post` (2 decimals) |
| `bracketed_sensitivity_bps` | decimal string \| null | Primary metric: target vs. interpolated reference (2 decimals) |
| `provider_price_impact` | decimal string \| null | Verbatim Jupiter `priceImpact` on target quote |
| `usd_ref_deviation_bps` | decimal string \| null | Separate diagnostic: `(outUsdValue - inUsdValue) / inUsdValue * 10000` |
| `target_fee_bps` | integer \| null | Provider-reported `fee_bps` on target quote |
| `target_accounting_discrepancy_count` | integer | Count of `accounting_observations` on target quote |
| `bracket_status` | enum | `"computed" \| "incomplete_quote" \| "invalid_timing"` |
| `bracket_quality` | enum | `"clean" \| "high_drift" \| "degraded_span" \| "router_instability_ref" \| "excluded_incomplete"` |
| `exclusion_reason` | string \| null | Explicit machine-readable reason when `bracket_quality !== "clean"` |

JSON artifact (`data/spike02_brackets.json`) additionally wraps `brackets` with run-level metadata: `run_id`, `prng_seed`, `endpoint`, `read_only: true`, `taker_supplied: false`, `api_key_configured`, `min_interval_ms`, `inter_sweep_delay_ms`, `max_bracket_span_ms`, `max_ref_drift_bps`, `sweeps_planned`, `sweeps_completed`, `abort_reason`, and `summary_by_size`.

---

## 8. Rate-Limit, Cost and Security Constraints

### Rate-Limit Controls
- Reuse Spike 01.1's audited `SequentialRateLimiter` with `minIntervalMs >= 2,500 ms` enforced by the monotonic re-checking `while` loop across every request and transient retry.
- Zero concurrent/parallel HTTP requests; every sweep runs strictly sequentially.
- Inter-sweep cooldown (`300,000 ms` default) between sweeps.
- Hard run-level request ceiling (`max_total_requests = 200` HTTP attempts including retries) so bugs or retry storms cannot produce unbounded traffic.

### Cost Controls
- Zero paid subscriptions required; compatible with Jupiter's free/public access or an optional free-tier `JUPITER_API_KEY` from `.env`.
- Zero Solana RPC costs, zero SOL gas spent, zero funded accounts.

### Security Constraints (Unchanged Read-Only Boundary)
- Strictly `GET https://api.jup.ag/swap/v2/order`; `/execute` and `taker` remain forbidden at compile time, Zod schema level, and runtime guardrails.
- Non-empty `transaction` strings rejected as `invalid`.
- No wallet connections, no signing/Solana execution packages (`@solana/web3.js`, `@solana/kit`, `tweetnacl`, `bip39`, etc.), no private keys or seed phrases.
- `redirect: "error"`, `10,000 ms` per-attempt timeout, `1 MiB` streaming body limit, full credential redaction (`x-api-key`, `Authorization`, `Bearer`), prototype-pollution key stripping.

---

## 9. Deterministic Automated Tests

Before any live Spike 02 run is permitted, a deterministic Vitest suite (`tests/spike02-sensitivity.test.ts` plus extensions to `tests/security.test.ts`) using fake clocks, seeded PRNG, and mocked `fetch` must verify:

1. **Exact `BigInt` Interpolation & Sensitivity Math**
   - Linear upward/downward spot drift with zero size impact produces exact `0.00 bps` sensitivity on both symmetric (`alpha = 0.500000`) and asymmetric (`alpha = 0.250000`, `0.750000`) midpoints.
   - Known hand-calculated degradation at `100 SOL` and `1,000 SOL` matches expected exact bps to `0.01 bps` with zero float rounding drift.
   - Sign convention verified: worse target rate -> negative bps; better target rate -> positive bps.
2. **Chained Sweep Scheduling & Seeded Randomization**
   - `m = 6` targets produce exactly `13` sequential requests (`ref_open`, alternating `target` / `ref_shared`, ending `ref_close`).
   - Same `prng_seed` reproduces identical sweep permutations; different sweeps within a run permute target ordering.
   - `cooldown_before_next_request_ms >= 2,500 ms` recorded on requests `0 .. 11` and `null` on request `12`.
3. **Router Regime & Quality Gate Classification**
   - Verifies `"matched"`, `"target_switched"`, and `"reference_switched"` tagging.
   - Verifies `high_drift` (`|ref_drift_bps| > 25`), `degraded_span` (`bracket_span_ms > 20,000`), and `router_instability_ref` exclude brackets from clean summaries while preserving all rows in JSON/CSV.
4. **Incomplete Quote & Accounting Discrepancy Preservation**
   - Failed `R_shared` invalidates only its two adjacent brackets (`bracket_status = "incomplete_quote"`, `bracketed_sensitivity_bps = null`) without bridging or inventing values.
   - Replaying the Spike 01 `10 SOL` `metis` discrepancy (`553229429` vs. `553340097`) preserves top-level `outAmount` in `target_rate`, does not double-subtract `fee_bps`, increments `target_accounting_discrepancy_count = 1`, and keeps `provider_price_impact`, `usd_ref_deviation_bps`, and `bracketed_sensitivity_bps` strictly distinct.
5. **Circuit Breakers & Stop Conditions**
   - Consecutive HTTP `401`/`403` (`>= 3`), consecutive exhausted `429` (`>= 3`), overall error rate `> 25%` (after `>= 10` requests), consecutive `invalid` payloads (`>= 3`), and `max_total_requests` ceiling all halt the run cleanly and persist partial artifacts with explicit `abort_reason`.
6. **Security Regression Coverage**
   - Extends `tests/security.test.ts` to scan all new Spike 02 modules for forbidden primitives (`taker`, `/execute`, `POST`, signing/wallet libs) and confirm Spike 01's `data/quotes.json` / `data/quotes.csv` remain unmodified.

---

## 10. Success Criteria, Limitations and Stop Conditions

### 10.1 Success Criteria (Go to Spike 03)
1. **Execution & Data Integrity:** `>= 90%` HTTP 200 valid completion rate across scheduled sweeps, zero security guardrail violations, and `100%` passing deterministic TypeScript/Vitest checks.
2. **Noise-Floor Validation:** Clean null-control brackets (`0.1 SOL` vs. `0.1 SOL`) achieve `|median| <= 2.0 bps` and `IQR <= 10.0 bps`, confirming that sequential bracketing controls linear drift effectively.
3. **Actionable Signal:** At least the upper size tiers (`500` / `1,000 SOL`) produce a repeatable exit sensitivity estimate separable from the null-control noise floor, with router-stratified attribution (`matched` vs. `target_switched`).
4. **Schema Stability:** `routePlan`, `fee_bps`, `accounting_observations`, and `unknown_fields` remain schema-valid across all tested sizes without unmodeled breaking changes.

### 10.2 Known Limitations
- **Non-linear / jump volatility:** Linear interpolation cancels constant-velocity drift only; sudden mid-bracket jumps (e.g., macro candle spikes) introduce residual error that is mitigated—not eliminated—by the `25 bps` drift gate and multi-sweep medians.
- **Indicative quotes only:** Without `taker` or execution, results do not capture Solana transaction landing rates, priority/Jito tip costs, RFQ quote expiration/rejections, or MEV/sandwich loss.
- **Endogenous router switching:** Comparing `jupiterz` RFQ at `0.1 SOL` to `metis` AMM at `1,000 SOL` measures *effective Jupiter V2 exit cost*, which combines venue-type spread with pool depth impact.
- **Single-pair liquidity ceiling:** `SOL -> USDC` is the deepest pair on Solana; results from Spike 02A will not generalize directly to mid-/low-cap SPL tokens without a follow-up Spike 02B run.

### 10.3 Automated Stop Conditions (During Live Run)

| Stop Trigger | Threshold | Action |
| :--- | :--- | :--- |
| **Auth / Access Failure** | `>= 3` consecutive HTTP `401` or `403` responses | Abort immediately; persist collected data with `abort_reason = "consecutive_auth_errors"`. |
| **Rate-Limit Exhaustion** | `>= 3` consecutive observations ending in HTTP `429` after bounded retries | Abort immediately; persist data with `abort_reason = "consecutive_rate_limits"`. |
| **Schema / Security Anomaly** | `>= 3` consecutive `invalid` observations OR any unexpected non-empty `transaction` payload | Abort immediately; persist data with `abort_reason = "schema_or_security_anomaly"`. |
| **Elevated Failure Rate** | Non-200 or `invalid` share `> 25%` once `>= 10` requests have been attempted | Abort immediately; persist data with `abort_reason = "excessive_error_rate"`. |
| **Hard Request Budget Cap** | Total HTTP attempts (including retries) reaches `max_total_requests` (default `200`) | Stop cleanly; persist data with `abort_reason = "request_budget_reached"`. |

### 10.4 Post-Run Stop / Pivot Condition (Before Spike 03)
If clean null-control IQR exceeds `20.0 bps` across `>= 10` sweeps (even after applying the `25 bps` drift and `20 s` span gates), sequential `2.5 s` quote bracketing is too noisy to resolve sub-20 bps exit sensitivity on `SOL -> USDC`. In that case, pause before Spike 03 and evaluate either higher-cadence authenticated polling (with an official Jupiter API tier) or direct read-only on-chain liquidity snapshot augmentation.

---

## 11. Unresolved Decisions Requiring Confirmation Before Implementation

1. **Token Pair Scope (Spike 02A vs. 02B):** Should Spike 02 run strictly on `SOL -> USDC` first (recommended to validate the bracketing estimator cleanly), or include a mid-/lower-liquidity SPL pair (e.g., `JUP -> USDC`) in the same spike?
2. **Upper Position-Size Cap:** Is `1,000 SOL` (~\$55k at Spike 01 prices) high enough to observe clear AMM depth impact on `SOL -> USDC`, or should we extend the ladder to `2,500 SOL` / `5,000 SOL`?
3. **Live Run Duration & Sweep Count:** Confirm the default live run profile — `10` sweeps spaced `5 minutes` apart (`130` requests, ~55 min total) vs. a faster `6`-sweep validation run (`78` requests, ~15–20 min with `2-minute` inter-sweep pause).
4. **Jupiter API Key Usage:** Should the live Spike 02 run use a free Jupiter Developer Portal `JUPITER_API_KEY` via `.env` (recommended for predictable quota across `130` requests), or run unauthenticated to test public-tier stability first?
5. **Default Meta-Routing vs. Router-Filtered Arm:** Confirm whether Spike 02 should keep Jupiter V2's default query parameters only (`inputMint`, `outputMint`, `amount` — recommended baseline) or also evaluate an optional router-pinned comparison arm if supported by Swap V2.
