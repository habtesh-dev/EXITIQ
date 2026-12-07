# EXITIQ — Technical Spike 02B: Offline Investigation of Spike 02A Results

**Date (UTC):** 2026-12-05  
**Source Datasets Analyzed (Read-Only, Unmodified):**  
- [`data/spike02a_quotes.json`](../data/spike02a_quotes.json) (`78` observations, `6` sweeps, `2026-12-05T15:54:59Z` – `16:23:43Z`)  
- [`data/spike02a_brackets.json`](../data/spike02a_brackets.json) (`36` brackets: `22` clean, `14` excluded)  
- Cross-referenced against [`data/quotes.json`](../data/quotes.json), [`TECHNICAL_SPIKE_01.md`](TECHNICAL_SPIKE_01.md), and [`TECHNICAL_SPIKE_01_1_AUDIT.md`](TECHNICAL_SPIKE_01_1_AUDIT.md).  
**Live API Requests Made:** `0` (strictly offline investigation).

---

## 1. Router Switching Analysis (All 78 Observations)

### 1.1 Observed Router & Maker Composition

Only two Jupiter Swap API V2 routers appeared across all `78` observations: **`jupiterz` (`54 / 78`, `69.2%`)** and **`metis` (`24 / 78`, `30.8%`)**. Neither `okx` nor `dflow` appeared during this 29-minute session.

Crucially, offline inspection of `unknown_fields.maker` revealed a **second, hidden layer of venue switching inside `jupiterz`**: JupiterZ rotated across **three distinct off-chain RFQ market makers**:
- `5g1mPD...`: `33` quotes (`61.1%` of `jupiterz`)
- `Grr9Wn...`: `16` quotes (`29.6%` of `jupiterz`)
- `FkaLnX...`: `5` quotes (`9.3%` of `jupiterz`)

Meanwhile, `metis` routed across **8 distinct on-chain DEX / proprietary AMM venues** (`BisonFi`, `GoonFi V2`, `ZeroFi`, `Meteora DLMM`, `Obsidian`, `Whirlpool`, `Archer`, `Byreal`, plus `Manifest` and `Meteora DAMM v2` as secondary legs in multi-hop routes).

### 1.2 Transition Matrix & Impact on Bracket Validity

Across the `72` sequential within-sweep step transitions (`6` sweeps × `12` transitions):
- `jupiterz -> jupiterz`: `36` (`50.0%`)
- `jupiterz -> metis`: `13` (`18.1%`)
- `metis -> jupiterz`: `13` (`18.1%`)
- `metis -> metis`: `10` (`13.9%`)

Across the `36` reference-to-reference bracket boundaries (`R_pre -> R_post`, all at `0.1 SOL`):
- `jupiterz -> jupiterz`: `20` (`55.6%`) — **valid**
- `metis -> metis`: `2` (`5.6%`) — **valid**
- `jupiterz -> metis`: `7` (`19.4%`) — **excluded (`router_instability_ref`)**
- `metis -> jupiterz`: `7` (`19.4%`) — **excluded (`router_instability_ref`)**

**Per-sweep reference stability:**

| Sweep | `0.1 SOL` Reference Sequence (`R_0 -> ... -> R_6`) | `metis` Refs | Excluded Brackets |
| :---: | :--- | :---: | :---: |
| 0 | `J -> J -> J -> J -> J -> M -> J` | `1 / 7` | `2 / 6` |
| 1 | `M -> J -> J -> M -> J -> M -> M` | `4 / 7` | `4 / 6` |
| 2 | `J -> J -> J -> M -> M -> J -> J` | `2 / 7` | `2 / 6` |
| 3 | `J -> J -> J -> J -> J -> J -> J` | `0 / 7` | `0 / 6` |
| 4 | `J -> M -> J -> J -> M -> J -> J` | `2 / 7` | `4 / 6` |
| 5 | `J -> J -> J -> J -> M -> J -> J` | `1 / 7` | `2 / 6` |

**Key quantitative insight on chaining vs. isolated triplets:**
With an empirical reference `metis` rate of $p = 10/42 = 23.81\%$, the theoretical expected mismatch probability for *independent* isolated triplets is $2p(1-p) = 36.28\%$ — nearly identical to the observed chained attrition of $14/36 = 38.89\%$. Chaining does **not** substantially increase the *expected* exclusion rate; rather, it **correlates exclusions into adjacent pairs** whenever an isolated `metis` quote sits between two `jupiterz` references.

**Hidden maker churn inside the `22` "clean" brackets:**
Even after excluding all `14` `reference_switched` brackets:
- Only **`12 / 22` (`54.5%`)** clean brackets shared the same reference maker/router on `R_pre` and `R_post`.
- **`10 / 22` (`45.5%`)** clean brackets switched `jupiterz` makers between `R_pre` and `R_post` (e.g., `5g1mPD -> ... -> Grr9Wn`).
- Only **`7 / 22` (`31.8%`)** clean brackets used the exact same router **and** maker across all three legs (`R_pre`, `T`, `R_post`).

### 1.3 Are Router-Specific Comparisons Defensible?

**With the current Spike 02A dataset: NO for statistical conclusions; YES only for descriptive stratification.**
- Once the `22` clean brackets are split by `(size, target_router, router_regime)`, most cells contain **`n = 1` to `n = 3`** observations (`metis:matched` has `n = 1` total across the entire run; `jupiterz:matched` at `10 SOL` has `n = 1`, at `500 SOL` has `n = 2`, at `1,000 SOL` has `n = 2`).
- Moreover, router selection under default Jupiter V2 meta-routing is **endogenous** (Jupiter chooses whichever router quotes highest at that millisecond). Comparing `metis` quotes against `jupiterz` quotes observed at different timestamps suffers from **selection bias**: `metis` appears precisely when `metis` temporarily beats `jupiterz` (or when `jupiterz` makers widen/pause), NOT as a random sample of `metis` pricing.

### 1.4 What Can and Cannot Be Inferred

| Can Be Inferred (Supported by Data) | Cannot Be Inferred (Unsupported) |
| :--- | :--- |
| Under default meta-routing, Jupiter Swap V2 switches frequently between `jupiterz` and `metis` even at fixed `0.1 SOL` (`~24%` `metis`, `~76%` `jupiterz`), and rotates across 3 RFQ makers within `jupiterz`. | That `jupiterz` systematically beats `metis` (or vice versa) at any given size — router appearance is endogenous to best-quote selection. |
| `jupiterz` RFQ actively competed on `1,000 SOL` (~\$54k) in `5 / 6` sweeps during this session, so large-size routing on `SOL -> USDC` does not cleanly transition to AMM-only at `1,000 SOL`. | That `jupiterz` will continue quoting `1,000+ SOL` during high volatility, off-hours, or on less liquid SPL pairs. |
| Reference-router switching is the dominant cause of bracket attrition (`14 / 14` exclusions) under strict same-router reference rules. | The exact `metis` vs. `jupiterz` instantaneous cross-venue spread at a single timestamp (never observed simultaneously in Spike 02A). |

---

## 2. Metis Accounting Investigation (All 24 Mismatches)

### 2.1 Exact Empirical Audit of All 24 `metis` vs. 54 `jupiterz` Quotes

Inspecting every single observation in [`data/spike02a_quotes.json`](../data/spike02a_quotes.json) revealed an **exact, zero-exception integer identity** across all `24` `metis` observations (spanning `0.1` to `1,000 SOL`, single-hop, split-hop, and 4-hop USDT-intermediated routes):

Let $A_{\text{term}}$ be the sum of `routePlan[i].swapInfo.outAmount` across all **terminal hops** where `swapInfo.outputMint === USDC` (`EPjF...`), and $A_{\text{out}}$ be top-level `outAmount`:

| Property | `metis` (`n = 24`) | `jupiterz` (`n = 54`) |
| :--- | :---: | :---: |
| Top-level `feeBps === 2` | `24 / 24` (`100%`) | `54 / 54` (`100%`) |
| Top-level `feeMint === SOL` (`So111...`) | `24 / 24` (`100%`) | `54 / 54` (`100%`) |
| `platformFee` matches top-level `{ feeBps: 2, feeMint: SOL }` | `24 / 24` (`100%`) | `54 / 54` (`100%`) |
| `otherAmountThreshold === outAmount` (`slippageBps === 0`) | `24 / 24` (`100%`) | `54 / 54` (`100%`) |
| `routePlan[].swapInfo` contains `feeAmount` or `feeMint` | `0 / 24` (`0%`) | `0 / 54` (`0%`) |
| Multi-hop / split routes (`routePlan.length > 1`) | `11 / 24` (`45.8%`; `2` routed via USDT `Es9v...`) | `0 / 54` (`0%`) |
| `A_term - A_out === 0` | `0 / 24` (`0%`) | **`54 / 54` (`100%`)** |
| **`A_term - A_out === floor(A_term * 2 / 10000)`** | **`24 / 24` (`100%`, 0-unit residual on every quote)** | `0 / 54` (`0%`) |

Concrete multi-hop verification examples from Sweep 4 (`0.1 SOL`):
- Sweep 4 seq 2 (`Whirlpool + ZeroFi + Meteora DLMM + Byreal`, 4 hops, 2 terminal USDC hops via USDT intermediate): `termSum = 5,413,659`, `outAmount = 5,412,577`, difference = `1,082` = exact `floor(5,413,659 * 2 / 10,000)`.
- Sweep 4 seq 5 (`Whirlpool + Manifest + Obsidian + Meteora DAMM v2`, 4 hops, 3 terminal USDC hops via USDT intermediate): `termSum = 5,400,104`, `outAmount = 5,399,024`, difference = `1,080` = exact `floor(5,400,104 * 2 / 10,000)`.
- Sweep 0 seq 5 (`1,000 SOL`, `GoonFi V2`, 1 hop): `termSum = 54,184,926,873`, `outAmount = 54,174,089,888`, difference = `10,836,985` = exact `floor(54,184,926,873 * 2 / 10,000)`.

### 2.2 What the Response Fields Establish vs. What Remains Unknown

**Established with certainty from response fields:**
1. On `metis`, top-level `outAmount` is deterministically lower than the terminal `routePlan` USDC output sum by exact integer `floor(termSum * 2 / 10,000)` across all 24 observations regardless of size, venue, or hop count.
2. On `jupiterz`, top-level `outAmount` identically equals `routePlan[0].swapInfo.outAmount` across all 54 observations.
3. Both routers report identical metadata: `feeBps: 2`, `feeMint: SOL`, `platformFee: { feeBps: 2, feeMint: SOL }`, and `otherAmountThreshold === outAmount`.
4. None of the 78 `routePlan[].swapInfo` entries expose a per-hop `feeAmount` or `feeMint`.

**Remains unknown (cannot be assumed without independent evidence):**
1. **Why the numerical `2 bps` gap appears on USDC outputs while `feeMint` lists SOL:** Quote-only responses do **not** establish whether on-chain settlement collects the platform fee in SOL, in USDC, or whether `metis`'s route-plan serializer emits pre-fee pool simulation outputs while top-level `outAmount` applies a `floor(x * feeBps / 10000)` adjustment (or vice versa).
2. **How `jupiterz` accounts for `feeBps: 2`:** Quote-only responses do **not** establish whether `jupiterz`'s `routePlan[0].swapInfo.outAmount` is already net of `2 bps`, or whether `jupiterz` settles the fee differently in its RFQ escrow program.
3. **Actual user-received net settlement amount:** Confirming whether a real swap lands `outAmount` (minus zero additional fee) requires either official Jupiter Swap V2 settlement specifications or read-only inspection of publicly settled Solana transactions on-chain — NOT inference from quote fields alone.

**Operational policy preserved:** EXITIQ continues to treat top-level `outAmount` as the provider's quoted output, never subtracts `feeBps` a second time, and records `route_plan_output_mismatch` neutrally without asserting an unproven fee-deduction mechanism.

---

## 3. Measurement Methodology Evaluation

### 3.1 Clean Brackets (`n = 22`) and Null-Control Variation (`n = 5`)

Inspecting all `5` clean `0.1 SOL` null-control brackets explains why the null-control median sat at `-3.03 bps` (range `-5.68` to `+9.46 bps`):

| Sweep | Sensitivity (bps) | Ref Drift (bps) | Span (ms) | `alpha` | Makers (`pre -> tgt -> post`) | Likely Noise Source |
| :---: | :---: | :---: | :---: | :---: | :--- | :--- |
| 0 | `-4.63` | `+11.92` | 5,397 | `0.499` | `Grr9Wn -> Grr9Wn -> Grr9Wn` | Concave upward spot move (`54.185 -> 54.193 -> 54.250`) |
| 2 | `-2.51` | `+0.69` | 5,387 | `0.501` | `Grr9Wn -> Grr9Wn -> Grr9Wn` | Minor RFQ tick jitter (`54.014 -> 54.003 -> 54.018`) |
| 3 | `+9.46` | `+9.67` | 5,484 | `0.502` | `5g1mPD -> 5g1mPD -> Grr9Wn` | Non-linear price spike + **reference maker switch** (`5g1mPD -> Grr9Wn`) |
| 4 | `-3.03` | `+0.44` | 5,421 | `0.499` | `5g1mPD -> metis -> 5g1mPD` | Target switched to `metis` (`target_switched`) |
| 5 | `-5.68` | `+5.59` | 9,631 | `0.699` | `Grr9Wn -> 5g1mPD -> 5g1mPD` | **Reference maker switch** + `8,268 ms` client latency stall |

### 3.2 Sample-Size & Signal-to-Noise Limitations

1. **Severely underpowered clean sample sizes (`n = 3–5` per tier):** With `n = 3` (at `1`, `10`, and `500 SOL`), the median is literally the 2nd of 3 numbers and the IQR is just `0.5 × (max - min)`. A single `5–10 bps` non-linear market tick shifts the entire tier median by several bps.
2. **Signal-to-noise mismatch on `SOL -> USDC` at `<= 1,000 SOL`:** Even restricting purely to `jupiterz:matched` brackets (`n = 1` to `4` per size), `100–1,000 SOL` sensitivities (`-10.53` to `+4.89 bps`) are the same order of magnitude as the `0.1 SOL` null-control jitter (`-5.68` to `+9.46 bps`). On Solana's deepest pair, `<= $54k` exits simply do not move the market enough to stand cleanly above ~5-second sequential quote jitter.
3. **Hidden `jupiterz` maker switches:** The two largest null-control excursions (`+9.46 bps` and `-5.68 bps`) **both** coincided with reference maker switches (`5g1mPD <-> Grr9Wn`) inside `jupiterz`.

### 3.3 Alternative Reference Strategies — Can Noise Be Reduced Without Misleading Comparisons?

| Reference Strategy | Noise Reduction? | Misleading-Comparison Risk | Assessment |
| :--- | :--- | :--- | :--- |
| **1. Interpolate across `jupiterz` and `metis` references** | Recovers the 14 excluded brackets | **HIGH** — blends cross-venue spread into spot drift (e.g., Sweep 2 `1 SOL`: `+34.47 bps` `jupiterz->metis` jump) | **Reject** for strict same-router metric. May only be shown as an explicitly labeled secondary "unconditional meta-router" sensitivity check alongside its own null control. |
| **2. Require identical `jupiterz` maker on `R_pre` & `R_post`** | Removes maker-switch noise (drops null-control range from `15.14 bps` to `2.12 bps` on `n = 2`) | Low — cleaner apples-to-apples, **but** discards `~60–70%` of brackets (`10` more of `22` lost!), starving sample size | **Use as a diagnostic flag (`same_ref_maker: boolean`)**, not a hard exclusion gate. |
| **3. Larger exit sizes (`2,500–25,000 SOL`) or thinner SPL pairs (`JUP` / mid-cap SPL → `USDC`)** | Does not reduce bps noise, but **increases true exit-impact signal by 5x–50x** (`20–500+ bps` vs. `~5 bps` noise floor) | **NONE** — directly measures EXITIQ's real-world target problem (illiquid / large exits where users actually lose money!) | **Strongly Recommended** — highest SNR gain without distorting quote semantics. |
| **4. Concurrent free external spot mark (e.g., Pyth Hermes read-only HTTP) as a SEPARATE companion reference** | Breaks dependence on Jupiter reference-router stability; provides sub-second spot + confidence band (`±conf`) | **LOW** if kept as a strictly separate column (`external_ref_deviation_bps`), never merged with Jupiter-internal bracketing | **Recommended as an optional companion reference** (justified free public Solana infrastructure; requires explicit user approval). |
| **5. Tighter bracket-span gate (`<= 10,000 ms` vs. `20,000 ms`) & `alpha` symmetry flag (`0.35 <= alpha <= 0.65`)** | Filters client-stall asymmetric brackets like Sweep 5 (`8,268 ms` stall -> `alpha = 0.699`) | Low — prevents client network stalls from skewing interpolation weights | **Recommended** as a clean quality refinement. |

---

## 4. Independent Intelligence Assessment

What additional liquidity or market data would **materially** improve EXITIQ beyond Jupiter quote-only polling?

1. **Free, High-Value Additions (No Paid Subscriptions Required):**
   - **Pyth Hermes Read-Only Spot Price + Confidence Feed (Free Public HTTPS):**
     - *Why it matters:* Spike 02A proved Jupiter's internal `inUsdValue` oracle stayed completely frozen on **`29 / 72` (`40.3%`)** of consecutive ~3-second steps, and Jupiter's `priceImpact` simply echoed that stale USD oracle (`<= 0.0049 bps` difference across all 36 brackets). Pyth provides live Solana-native spot prices with explicit `publish_time` and `conf` (uncertainty band), allowing EXITIQ to detect stale provider oracles and separate market spot drift from quote spread even when Jupiter switches routers.
   - **Public Read-Only Solana On-Chain Pool / Settlement Inspection (Later Phase, Free/Public RPC):**
     - *Why it matters:* Directly resolves two unknowns that quote APIs cannot answer: (a) actual on-chain fee collection mechanics on `metis` vs. `jupiterz`, and (b) underlying AMM liquidity depth / pool concentration hidden behind RFQ (`jupiterz`) and meta-aggregator (`okx`) single-hop wrappers.
2. **Not Justified Yet (Avoid Paid Providers for Now):**
   - **Paid DEX/CEX orderbook subscriptions, proprietary MEV/Jito analytics APIs, or paid high-QPS RPC tiers** are **not justified** before EXITIQ validates that its read-only bracketing methodology cleanly resolves real liquidity impact on (a) deeper SOL sizes and (b) mid-/low-liquidity SPL tokens where exit slippage actually dominates noise.

---

## 5. Business Implications (Validated Capabilities vs. Hypotheses)

### 5.1 Strictly Separated Capability Matrix

| Capability | Evidence Status | Empirical Basis in Spikes 01 / 01.1 / 02A |
| :--- | :---: | :--- |
| **Read-only quote & routing telemetry pipeline** (zero wallet risk, schema validation, exact `BigInt` math, rate-limit compliance) | **Validated** | `78 / 78` HTTP 200 unauthenticated, `0` security violations, `60 / 60` deterministic tests passing. |
| **Router & RFQ-maker transparency / regime detection** (`jupiterz` 3 makers vs. `metis` 8 AMM venues, `swapType`, `guaranteedPrice`, `gasless`) | **Validated** | Directly observed across all 78 quotes; detects when execution flips between RFQ guaranteed-price makers and non-guaranteed AMM aggregation. |
| **Provider `priceImpact` auditing / stale-oracle warning** | **Validated** | Empirically proven (`<= 0.0049 bps` delta across 36 brackets; `40.3%` frozen `inUsdValue` steps) that Jupiter's `priceImpact` reflects USD-reference deviation and can turn falsely positive (`+32 to +53 bps`) during fast moves. |
| **Route-plan vs. quoted-output accounting discrepancy monitoring** | **Validated** | `24 / 24` `metis` vs. `0 / 54` `jupiterz` deterministic `+2.00 bps` terminal-leg gap automatically flagged without double-counting fees. |
| **Multi-tier position-size exit cost curve estimation (bps vs. size)** | **Hypothesis (Partially Tested — Unproven at `<= 1,000 SOL` on `SOL -> USDC`)** | Small `n = 3–5` and deep `SOL -> USDC` liquidity kept `100–1,000 SOL` medians (`-3.2` to `-4.6 bps`) inside the `0.1 SOL` null-control noise band. Needs deeper sizes and thinner SPL pairs (Spike 02B). |
| **Optimal trade splitting / TWAP exit scheduling** | **Hypothesis (Untested)** | Requires validated size-sensitivity curves, quote refresh/replenishment dynamics, and cross-venue depth modeling. |
| **Realized net execution cost forecasting (incl. landing rate, priority fees, MEV)** | **Hypothesis (Out of Scope of Quote-Only Spikes)** | Cannot be estimated from indicative `taker=null` quotes alone; requires on-chain post-trade settlement data. |

### 5.2 Commercial Relevance by Buyer Segment (Grounded in Validated vs. Target Capabilities)

1. **Consumer & Institutional Solana Wallets (e.g., Phantom, Backpack, Squads):**
   - *Near-term (Validated):* **"True Quote Quality & Stale-Price Warning" layer** — flagging when a displayed `priceImpact` is misleadingly positive/negative due to a lagging USD oracle, surfacing whether a quote is a guaranteed RFQ fill (`jupiterz`) vs. slippage-exposed AMM aggregation (`metis`), and auditing route-plan vs. output discrepancies.
   - *Future (Pending Spike 02B+):* Pre-trade "Exit Liquidity Health" badges warning users *before* buying or holding an illiquid SPL token how much exit cost they face at their actual position size.
2. **Crypto Funds, Treasuries & Liquid Token Desks:**
   - *Near-term (Validated):* **Venue & Maker Dependency Monitoring** — tracking how heavily a token's liquidity relies on 1–3 off-chain RFQ makers (`5g1mPD`, `Grr9Wn`, `FkaLnX`) vs. on-chain AMM pools (`BisonFi`, `ZeroFi`, `Meteora DLMM`, `Whirlpool`), which is critical for tail-risk / liquidity-withdrawal planning.
   - *Future (Pending Spike 02B+):* Size-ladder exit-cost curves (`$10k` to `$1M+`) for portfolio liquidation risk limits and mark-to-liquidation NAV haircuts.
3. **Trading Platforms, Aggregators & Risk Engines:**
   - *Near-term (Validated):* **Provider Quality & Quote Integrity Telemetry** — automated detection of router switching, malformed quotes, latency anomalies (client vs. server `totalTime`), and accounting divergences across routing engines.
   - *Future (Pending Spike 02B+):* Dynamic size-threshold alerts indicating when an order exceeds RFQ capacity and spills into high-impact AMM depth.
