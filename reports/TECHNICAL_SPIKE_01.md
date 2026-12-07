# EXITIQ — Technical Spike 01: Jupiter Read-Only Quote Validation

**Date (UTC):** 2026-12-05  
**Scope:** Isolated read-only validation of Jupiter Swap API V2 (`GET https://api.jup.ag/swap/v2/order`) across three SOL → USDC exit sizes (`0.1 SOL`, `1 SOL`, `10 SOL`).  
**Mode:** Research / observation only — no `taker` parameter, no `/execute` calls, no wallet access, no transaction construction or signing.

---

## 1. Executive Verdict

**Go (with scoped caveats) — The experiment supports proceeding to the next EXITIQ research phase.**

Jupiter Swap API V2 reliably returns complete, schema-valid, read-only SOL → USDC quotes without supplying `taker`, without generating unsigned transactions (`transaction: null`, `taker: null`), and with rich execution metadata (`router`, `feeBps`, `priceImpact`, `routePlan`, and supplementary RFQ/aggregator fields). However, live observations revealed four structural nuances that EXITIQ's modeling layer must explicitly account for before relying on Swap V2 quotes for liquidity or exit-cost estimation:

1. **Temporal drift under sequential rate-limiting** makes cross-size comparisons noisy during volatile windows.
2. **Router switching across size tiers** (`jupiterz` RFQ vs. `metis` / `okx` aggregators) changes quote semantics (`guaranteedPrice`, `gasless`, and fee accounting).
3. **USD-oracle-based `priceImpact`** can be positive when a maker quote beats Jupiter's reference USD price, so it cannot be treated as pure AMM depth slippage.
4. **Opaque sub-pool routing** for RFQ/meta-aggregator venues hides underlying liquidity fragmentation.

---

## 2. Experiment Setup & Controls

| Control | Configured Value | Verification |
| :--- | :--- | :--- |
| Endpoint | `GET https://api.jup.ag/swap/v2/order` | Hard-checked by `assertReadOnlyOrderEndpoint()`; `/execute` blocked at construction & test time |
| Input Mint | `So11111111111111111111111111111111111111112` (SOL, 9 decimals) | Validated via Base58 Zod schema |
| Output Mint | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` (USDC, 6 decimals) | Validated via Base58 Zod schema |
| Test Sizes | `100000000` (0.1 SOL), `1000000000` (1 SOL), `10000000000` (10 SOL) | Exact integer strings / `BigInt` arithmetic |
| `taker` Parameter | **Omitted** | Forbidden by strict Zod request schema and runtime guardrail |
| Execution Order | Strictly sequential (`SequentialRateLimiter`) | `>= 2,500 ms` enforced cooldown between end of request _i_ and start of request _i + 1_ |
| HTTP Timeout | `10,000 ms` (capped at `30,000 ms`) | `AbortController` timeout per attempt |
| Max Response Size | `1,048,576 bytes` (1 MiB) | Stream byte-counter + `Content-Length` pre-check |
| Retries | Bounded `maxRetries = 2` for transient network / 408 / 429 / 5xx only | Validation & 4xx client errors never retried |
| Authentication | No `JUPITER_API_KEY` configured during spike run | Optional `x-api-key` supported via `.env` and redacted from all logs/errors |

---

## 3. Empirical Results (Live Run: `2026-12-05T14:02:51Z` – `14:03:00Z`)

Source artifacts: [`data/quotes.json`](../data/quotes.json) and [`data/quotes.csv`](../data/quotes.csv).

| # | Timestamp (UTC) | Input (SOL) | Input (Base Units) | Output (USDC) | Output (Base Units) | Implied Rate (USDC/SOL) | Delta vs. 0.1 SOL | Router | Swap Type | Venue Label | Fee (bps) | Reported `priceImpact` (%) | HTTP Status | Client Latency (ms) | Provider `totalTime` (ms) | Completeness |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | `14:02:51.982Z` | 0.1 | `100000000` | `5.525182` | `5525182` | `55.251820` | — | `jupiterz` | `rfq` | `JupiterZ` | `2` | `-0.018455` | `200` | `1567` | `46` | `complete` |
| 2 | `14:02:55.289Z` | 1 | `1000000000` | `55.336590` | `55336590` | `55.336590` | `+15.34 bps` | `jupiterz` | `rfq` | `JupiterZ` | `2` | `+0.177119` | `200` | `798` | `46` | `complete` |
| 3 | `14:03:00.483Z` | 10 | `10000000000` | `553.229429` | `553229429` | `55.322943` | `+12.87 bps` | `metis` | `aggregator` | `ZeroFi` | `2` | `-0.071035` | `200` | `2681` | `48` | `complete` |

All implied rates and basis-point deltas above were computed with exact `BigInt` integer scaling (`computeImpliedRate`, `computeRateDeltaBps`), without IEEE-754 floating-point division on token amounts.

### Inter-Request Spacing Verification

- Gap between Observation 1 completion and Observation 2 completion: `3,307 ms` (`>= 2,500 ms` cooldown + `798 ms` HTTP latency).
- Gap between Observation 2 completion and Observation 3 completion: `5,194 ms` (`>= 2,500 ms` cooldown + `2,681 ms` HTTP latency).

---

## 4. Key Technical Findings

### 4.1 Read-Only Safety Confirmed End-to-End
Every live response returned `transaction: null` and `taker: null` inside the preserved provider metadata (`unknown_fields`). The Zod schema enforces that any unexpected non-empty `transaction` string would be rejected as `invalid` rather than accepted, and all security unit tests confirm that neither `taker` nor `/execute` can be sent.

### 4.2 Unauthenticated Access Works at Low Cadence (with Production Caveats)
All three requests returned `HTTP 200` without an `x-api-key` header at 2.5-second sequential spacing. However, Jupiter's public/unauthenticated tier carries strict rate limits and no SLA guarantees; sustained multi-pair or higher-frequency EXITIQ research sweeps will require a Jupiter Developer Portal API key (`JUPITER_API_KEY`).

### 4.3 Router Switching & Heterogeneous Quote Semantics
Even across modest retail sizes (`0.1` to `10` SOL), Jupiter Swap V2 dynamically switched execution engines:
- `0.1 SOL` and `1 SOL` routed through **`jupiterz`** (`swapType: "rfq"`, `guaranteedPrice: true`, `gasless: true`).
- `10 SOL` routed through **`metis`** (`swapType: "aggregator"`, `guaranteedPrice: false`, `gasless: false`, venue `ZeroFi`). In an earlier diagnostic run during development, `10 SOL` also routed through **`okx`** (`OKX DEX Router`).

This means EXITIQ cannot assume a single continuous AMM pricing curve across sizes: small exits may be filled by off-chain RFQ market makers while larger exits spill into on-chain AMMs or external aggregators with different execution guarantees and slippage risk.

### 4.4 Subtle Fee Accounting Difference Between `outAmount` and `routePlan`
Inspecting Observation 3 (`10 SOL`, `router: "metis"`) reveals a critical accounting detail:
- Top-level `outAmount`: `553229429` (`553.229429` USDC)
- `routePlan[0].swapInfo.outAmount`: `553340097` (`553.340097` USDC)
- Difference: `110668` micro-USDC = **exactly `2.00 bps`** (`feeBps: 2`).

In contrast, for `jupiterz` RFQ observations (Observations 1 and 2), `routePlan[0].swapInfo.outAmount` already equals top-level `outAmount`. Additionally, `platformFee.feeMint` reports the SOL mint even when the 2 bps delta appears netted from USDC output on `metis`. EXITIQ must always use top-level `outAmount` as the net user output and never double-count `feeBps`.

### 4.5 Meaning of `priceImpact` in Swap V2
In all three observations, `priceImpact` closely matches Jupiter's USD-value ratio:
$$\text{priceImpact} \approx \frac{\text{outUsdValue} - \text{inUsdValue}}{\text{inUsdValue}} \times 100$$
For Observation 2 (`1 SOL`), `inUsdValue` was `55.2070` while `outUsdValue` was `55.3048`, yielding a **positive** `priceImpact` of `+0.1771%`. Because Jupiter's `inUsdValue` relies on a reference price feed that can lag fast market ticks, `priceImpact` reflects **quote vs. reference oracle deviation** rather than pure orderbook/AMM depth impact.

### 4.6 Value of Preserving Unknown Fields
Preserving unmodeled fields in `unknown_fields` captured 25 additional provider properties per observation (`swapType`, `guaranteedPrice`, `gasless`, `slippageBps`, `inUsdValue`, `outUsdValue`, `swapUsdValue`, `otherAmountThreshold`, `platformFee`, `maker`, `totalTime`, fee lamports, `mode`, `requestId`, `quoteId`). These fields proved essential to explaining why `priceImpact` turned positive and how RFQ vs. aggregator quotes differ.

---

## 5. Limitations

1. **Non-Atomic Size Snapshots:** Because requests run sequentially with a `>= 2.5s` delay, SOL spot price moved over the 8.5-second window (`inUsdValue/SOL` shifted from ~\$55.23 to ~\$55.33). As a result, the `1 SOL` and `10 SOL` quotes showed *higher* USDC/SOL than the `0.1 SOL` quote (`+15.34 bps` and `+12.87 bps`), masking true static size impact. Measuring an exit liquidity curve accurately will require repeated randomized/interleaved sampling or paired control quotes (e.g., `0.1 SOL -> 10 SOL -> 0.1 SOL` bracketing).
2. **Indicative Quotes Only (No Realized Slippage or Landing Rate):** Omitting `taker` returns indicative quotes only. Realized exit proceeds on Solana also depend on transaction landing latency, priority fees, MEV/sandwich exposure (for non-RFQ routes), and RFQ quote expiry/rejection rates.
3. **Small Sample Size & Single Pair:** Only one highly liquid pair (`SOL -> USDC`) and three small sizes (`0.1`, `1`, `10` SOL — roughly \$5.50 to \$553) were tested in a single run. Illiquid SPL tokens and larger exit sizes (100–10,000+ SOL) will exhibit dramatically different routing, partial-fill failures, and price impact behavior.
4. **Opaque Liquidity Sources on RFQ/External Aggregators:** `jupiterz` and external routers report a single 100% wrapper entry in `routePlan`, preventing pool-level TVL or AMM concentration inspection.
5. **Network Latency Variance:** Client-side HTTP latency ranged from `798 ms` to `2,681 ms` while Jupiter's server-side `totalTime` stayed tightly bounded at `46–48 ms`, indicating network/TLS overhead dominates single-request latency from a residential/edge client.

---

## 6. Recommendation for Next Development Steps

**Decision: Proceed to Technical Spike 02 (Multi-Size Bracketed Sampling & Illiquid Token Stress Testing).**

Recommended follow-ups (still strictly read-only):
1. **Bracketed size sampling:** Bracket larger test sizes with a small reference size (e.g., `0.1 SOL -> X SOL -> 0.1 SOL`) and interpolate the mid-time reference rate to isolate true size impact from spot drift.
2. **Expand size ladder & token tiers:** Test larger SOL sizes (`100`, `500`, `1000` SOL) and mid-/low-liquidity SPL tokens to verify how `routePlan`, error payloads, and `data_completeness` behave under thin liquidity.
3. **Promote key `unknown_fields` to first-class schema columns:** Specifically `swapType`, `guaranteedPrice`, `inUsdValue`, `outUsdValue`, `slippageBps`, and `totalTime`.
4. **Provision a dedicated `JUPITER_API_KEY`:** Required before running multi-hour time-series collection so rate limits and stability can be benchmarked cleanly.
