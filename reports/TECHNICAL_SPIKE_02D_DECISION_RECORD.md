# EXITIQ — Technical Spike 02D: Decision Record

**Project:** EXITIQ  
**Phase:** Technical Spike 02D — Design & Offline Preflight Decision Record  
**Date:** 2026-12-05  
**Status:** Proposed for Project-Lead Review (NO Live Execution Authorized)  
**Companion Documents:**
- [TECHNICAL_SPIKE_02D_DESIGN.md](./TECHNICAL_SPIKE_02D_DESIGN.md)
- [TECHNICAL_SPIKE_02D_PREFLIGHT.md](./TECHNICAL_SPIKE_02D_PREFLIGHT.md)
- [JUPITER_FEE_ACCOUNTING_DOCUMENTATION_REVIEW.md](./JUPITER_FEE_ACCOUNTING_DOCUMENTATION_REVIEW.md)

---

## 1. Decisions Made (Offline Design & Preflight)

1. **Adopted Strictly Independent Unchained Brackets:** Every tier in every sweep receives its own dedicated `R_pre -> T -> R_post` triplet (`3` quotes/bracket, `9` quotes/sweep). Zero reference quotes may be reused across brackets or tiers.
2. **Adopted Strict 3-Leg Six-Way Routing Classification:** Every bracket is classified across all three legs (`R_pre`, `T`, `R_post`) into `same_router_non_rfq`, `rfq_maker_stable`, `rfq_maker_changed`, `router_changed`, `hybrid_or_unidentifiable`, or `unknown_or_incomplete`. Hybrid (`aggregator+rfq` or embedded `JupiterRfqV2`) and unidentifiable quotes are quarantined on **both** references and targets (closing the Spike 02B Sweep 4 `500 JUP` leak).
3. **Strict Population Separation:** Pure `same_router_non_rfq` and per-maker `rfq_maker_stable` are never pooled. Reference-stable target-switched brackets (`ref_stable__target_router_changed` and `ref_maker_stable__target_maker_changed`) are segregated into their own diagnostic bucket — never mislabeled as pure non-RFQ AMM depth.
4. **Locked In Neutral Metis Accounting Policy:** Official Jupiter docs do not resolve the historical per-router `/order` quote accounting difference (`80/80` `metis` vs. `0/104` `jupiterz` and `0/1` `okx`). Accounting logic in `inspectQuoteAccounting()` remains unmodified, and the verbatim neutral statement is retained: *"Observed quote accounting difference. Settlement interpretation not independently verified."*
5. **Retained Conservative `200`-Attempt Combined Ceiling:** Planned budget is `180` requests (`90` per pair) with an atomic, retry-inclusive hard ceiling of `100` attempts per arm (`200` combined) — refusing to inflate ceilings to compensate for routing instability.
6. **Rejected Unverified Token Candidate:** `ORCA` (`orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE`) is marked **`UNVERIFIED`** due to lack of primary first-party documentation in offline lookup and zero repository price evidence, and is NOT approved.
7. **Identified 7 Concrete Code Gaps Before Execution:** Hostname allowlist, intra-retry atomic budget guard, embedded-RFQ leg scan, 6-way 3-leg classifier, parameterized pair decimals, unchained schedule builder, and expanded `PROTECTED_PRIOR_FILES` set.

---

## 2. Decisions Still Unresolved (Require Project-Lead Input)

1. **Arm 2 Asset Selection Confirmation:** Confirm **Preferred `RAY -> USDC`** (`10 / 10,000 / 50,000 RAY`) vs. **Backup `JitoSOL -> USDC`** (`0.15 / 150 / 700 JitoSOL`), and confirm whether Arm 2 Large tier should be `50,000 RAY` (`~\$52.4k`, exact `1:1,000:5,000` symmetry with `JUP`) or `45,000 RAY` (`~\$47.1k`, tighter USD match to `250,000 JUP` ≈ `\$45.7k`).
2. **Execution Sequencing:** Approve running Arm 1 (`2D-JUP`) and Arm 2 (`2D-RAY`) sequentially in two isolated runs (each capped at `100` HTTP attempts / `45 min`) vs. a single combined command.
3. **Future Accounting Settlement Verification (Optional Separate Track):** Decide whether actual on-chain `metis` vs. `jupiterz` fee settlement should remain permanently out of scope (keeping neutral wording) or be investigated later via a separately authorized read-only inspection of confirmed public Solana mainnet transactions.
4. **Contingency If Unauthenticated Jupiter `/order` Returns `HTTP 401`:** Confirm that `HTTP 401/403` remains a hard immediate stop (never adding an unapproved API key).

---

## 3. Recommended Asset Pairs & Exact Base-Unit Tiers

| Arm | Pair | Input Mint | Decimals | Tier 0 (Null / Ref) | Tier 1 (Intermediate) | Tier 2 (Large) | Verification Basis |
|---|---|---|---:|---:|---:|---:|---|
| **Arm 1** | `JUP -> USDC` | `JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN` | `6` | `50 JUP` (`"50000000"`) | `50,000 JUP` (`"50000000000"`) | `250,000 JUP` (`"250000000000"`) | Jupiter docs + Spike 02B live data (`0.1827 USDC/JUP`) |
| **Arm 2 (Preferred)** | `RAY -> USDC` | `4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R` | `6` | `10 RAY` (`"10000000"`) | `10,000 RAY` (`"10000000000"`) | `50,000 RAY` (`"50000000000"`) | `docs.raydium.io` + `21` Spike 02B `routePlan` hops (`1.0472 USDC/RAY`) |
| **Arm 2 (Backup)** | `JitoSOL -> USDC` | `J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn` | `9` | `0.15 JitoSOL` (`"150000000"`) | `150 JitoSOL` (`"150000000000"`) | `700 JitoSOL` (`"700000000000"`) | `docs.jito.network` + `2` Spike 02B hops (`~\$71.05`) |

*(Output asset for all arms: USDC `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, `6` decimals.)*

---

## 4. Proposed Future Methodology (Summary)

- **Structure:** `10` independent sweeps per pair × `3` randomized tiers (Mulberry32 deterministic PRNG) × `3` dedicated quotes (`R_pre -> T -> R_post`), `180,000 ms` (`3 min`) inter-sweep pause, `>= 2,500 ms` monotonic sequential cooldown.
- **Gates:** `bracket_span_ms <= 12,000 ms`, `|ref_drift_bps| <= 25.00 bps`, strict midpoint monotonicity $t_{\text{pre}} < t_{\text{target}} < t_{\text{post}}$, diagnostic-only `alpha_skew_flag`.
- **Calculations:** Exact `BigInt` rational interpolation and half-away-from-zero rounding to `0.01 bps` (negative `bps` = worse target exit rate than interpolated reference). Zero interpolation across unstable routes, maker changes, hybrids, or incomplete quotes.
- **Statistics:** Median, IQR, MAD, min/max, full per-sweep table, null-control baseline, leave-one-sweep-out (LOSO), and exploratory descriptive intervals only (zero formal significance claims).
- **Security:** `GET`-only `https://api.jup.ag/swap/v2/order` with hostname allowlist, no `taker`, no wallet, no API key/auth headers, no `/execute`/`/build`/`/submit`, no signing/RPC/Pyth/fallback, isolated `data/spike02d_*` outputs.

---

## 5. Exact Planned Request Budget

- **Arm 1 (`JUP -> USDC`):** `90` planned requests; max `1` retry on transient HTTP (`408/429/5xx`)/timeout; **hard ceiling `100` HTTP attempts** (max `10` retry reserve); max runtime `45 min`.
- **Arm 2 (`RAY -> USDC`):** `90` planned requests; max `1` retry on transient HTTP/timeout; **hard ceiling `100` HTTP attempts** (max `10` retry reserve); max runtime `45 min`.
- **Combined Spike 02D Total:** **`180` planned requests**; **hard atomic ceiling `200` total HTTP attempts** including all retries; max runtime `90 min`.

---

## 6. Documentation Findings on Fee Semantics

- Official Jupiter Swap V2 docs (`developers.jup.ag`, retrieved `2026-12-05`) define `feeBps` (total fee bps), `platformFee.feeBps` (base Jupiter platform fee bps), `platformFee.amount` (absolute fee in `feeMint`), `feeMint` (fee token mint), standard pair fee tiers (`0 / 2 / 5 / 10 / 50 bps`), and `/execute` wallet-vs.-route balance fields (`totalInputAmount`, `inputAmountResult`, `outputAmountResult`, `totalOutputAmount`).
- **Unresolved Gap:** Docs do **not** explain why `80 / 80` historical `metis` `/order` quotes showed `sum(terminal_routePlan_outAmount) - outAmount === floor(sum * feeBps / 10000)` (including when `feeMint` was `SOL` in Spikes 01/02A) while `0 / 104` `jupiterz` and `0 / 1` `okx` quotes showed any difference, nor why `platformFee.amount` was absent in `185 / 185` historical responses.
- **Conclusion:** Settlement semantics remain unverified without confirmed on-chain transaction balance-delta evidence. Neutral wording is mandatory.

---

## 7. Required Project-Lead Approvals Before Any Next Step

Two separate, explicit authorizations are required:

1. **Authorization 1 — Offline Implementation & Test Suite Only:** *(COMPLETED on 2026-12-05 — see Section 8 Addendum below.)*
   - Approved [TECHNICAL_SPIKE_02D_DESIGN.md](./TECHNICAL_SPIKE_02D_DESIGN.md), confirmed Arm 1 (`JUP -> USDC`), Arm 2 (`RAY -> USDC`), Backup (`JitoSOL -> USDC`), kept `ORCA` rejected, and authorized offline implementation & 10-vector validation.
2. **Authorization 2 — Separate Explicit Live Execution Authorization (PENDING):**
   - Required before wiring a live CLI command or sending a single live HTTP request under the `180`-planned / `200`-attempt combined ceiling.

---

## 8. Offline Implementation & Validation Addendum (2026-12-05)

**Status:** Offline implementation and deterministic validation are **COMPLETE**. All **7 preflight gaps** are resolved and verified offline:

- **Hardened & Created Code:**
  - [src/providers/jupiter.ts](../src/providers/jupiter.ts) — Destination hostname allowlist (`api.jup.ag`, `lite-api.jup.ag`), explicit `/build`/`/submit`/`/execute` blocking, parent/child `AtomicHttpAttemptBudget`, `BudgetExceededError`, and fail-closed error rethrow.
  - [src/schemas/spike02d.schema.ts](../src/schemas/spike02d.schema.ts) — Approved pair registry (`jup_usdc`, `ray_usdc`, backup `jitosol_usdc`; `ORCA` excluded), parameterized decimals (`6 -> 6` and `9 -> 6`), embedded-RFQ `routePlan` scanner, strict 3-leg 6-way classifier with hybrid-target quarantine, `assertZeroReferenceReuse()`, exact `BigInt` MAD/LOSO statistics, and verbatim neutral accounting statement.
  - [src/experiments/spike02d-sensitivity.ts](../src/experiments/spike02d-sensitivity.ts) — Independent unchained schedule builder (`buildIndependentBracketSchedule()`), fail-closed live-execution guard (`allowLiveExecution` required when `fetchImpl` omitted), expanded `PROTECTED_HISTORICAL_FILES` + `spike02d_` prefix isolation, circuit breakers, and JSON/CSV serializers.
  - [tests/spike02d.test.ts](../tests/spike02d.test.ts) — 10-vector deterministic offline validation suite (fake clocks, zero network calls).
- **Verification Results:**
  - `npm run typecheck`: **PASS (`0` errors)**.
  - `npm test`: **PASS (`6 / 6` test files, `78 / 78` tests — `68` historical + `10` new Spike 02D vectors)**.
  - Exact historical Spike 02B Sweep 4 seq 3 hybrid-target replay verified quarantined (`hybrid_or_unidentifiable`, `bracketed_sensitivity_bps = null`), and 48-bracket Spike 02B retrofit reproduced exact 6-way counts (`6` `same_router_non_rfq`, `3` `rfq_maker_stable`, `2` `rfq_maker_changed`, `28` `router_changed`, `9` `hybrid_or_unidentifiable`).
- **Preserved History & Neutral Accounting:** `inspectQuoteAccounting()` unmodified; verbatim neutral statement retained; zero historical datasets or prior reports altered; zero live HTTP requests sent; zero MVP code implemented.
- **Next Gate (STOPPED):** Awaiting separate explicit project-lead authorization before any live Spike 02D execution (`Arm 1: JUP -> USDC` + `Arm 2: RAY -> USDC`, `180` planned / `200` hard attempt ceiling).

---

## 9. Live Execution Results & Post-Run Decision Addendum (2026-12-06)

**Status:** Authorized live execution of Technical Spike 02D (`Arm 1: JUP -> USDC` + `Arm 2: RAY -> USDC`) **COMPLETED CLEANLY** (`2026-12-05T21:11:38Z` → `22:13:56Z`, `1h 02m 23s`). All live activity is now **STOPPED** awaiting project-lead review.

### 9.1 Verified Operational & Integrity Results
- **Budget & Reliability:** `180 / 180` HTTP `200` responses (`90 / 100` Arm 1 + `90 / 100` Arm 2 = `180 / 200` combined atomic attempts; `0` retries; `0` aborts; `>= 2,500 ms` cooldown verified on `100%` of gaps; `0` reference reuse across `60` independent brackets; `0` `BigInt` recomputation mismatches).
- **Post-Run Checks:** `npm run typecheck` **PASS (`0` errors)**; `npm test` **PASS (`8/8` files, `88/88` tests)**; all Spike 01–02B datasets, MVP SQLite records, and prior reports preserved untouched.
- **Guarded CLI Added:** [src/experiments/spike02d-live-runner.ts](../src/experiments/spike02d-live-runner.ts) (`npm run experiment:spike02d`, requiring `--authorize-live-spike02d`).

### 9.2 Key Scientific Outcomes
1. **Independent Unchained Brackets & Hybrid Quarantine Validated (H1 & H2 Confirmed):** `0` span/drift gate failures (`max span = 8,713 ms`, `max |drift| = 9.32 bps`), `7 / 7` live `aggregator+rfq` quotes (`5` JUP, `2` RAY) quarantined with `0` leaks.
2. **Cross-Asset Sensitivity Confirmed & Scales With Thinness (H5 Confirmed):**
   - `JUP -> USDC`: Null `50 JUP` (`n=5` strict) `+0.27 bps` vs. `50k JUP` (`n=7` diag) `-3.09 bps` vs. `250k JUP` (`n=1` strict `-19.33 bps`; `n=3` diag `-25.22 bps` [two `metis`-ref brackets `-25.22` & `-25.47 bps`]).
   - `RAY -> USDC`: Null `10 RAY` (`n=8` strict) **`-0.01 bps`** vs. `10k RAY` (`n=9` homogeneous `metis`-ref → `jupiterz:FkaLnX`) **`-12.64 bps`** (LOSO `[-13.47, -11.88]`) vs. `50k RAY` (`n=9` homogeneous `metis`-ref → `jupiterz:FkaLnX`) **`-40.75 bps`** (LOSO `[-41.08, -40.45]`).
3. **Pure Non-RFQ Persistence Falsified — Informative Product Pivot Confirmed (H4 Falsified):** Across both arms, **`39 / 40` (`97.5%`)** of `\$10k–\$53k` exit quotes (`19/20` JUP, `20/20` RAY) routed to a **single private RFQ maker (`FkaLnX`)**. Default Jupiter Swap V2 meta-routing does NOT yield pure 3-leg `same_router_non_rfq` curves at institutional exit sizes on either `JUP` or `RAY`.
4. **Metis Accounting Consistency Extended (`195 / 195` Cumulative):** `115 / 115` live `metis` quotes (`47` JUP + `68` RAY) matched exact `floor(termSum * 10 / 10000)` vs. `0 / 65` `jupiterz`. Neutral conclusion retained verbatim: *"Observed quote accounting difference. Settlement interpretation not independently verified."*

### 9.3 Recommended Next Decisions for Project Lead
1. **Accept the Informative Pivot for MVP v0.1 Live Read-Only Integration:** Position EXITIQ's Jupiter V2 live read-only mode honestly around **reference-stable cross-venue meta-routed exit sensitivity** (strictly sub-stratifying `metis_ref_to_rfq_target` vs. `rfq_ref_to_different_maker_target`) with prominent **single-maker RFQ concentration alerts (`FkaLnX` 95%–100%)** and strict `UNVERIFIED_QUOTE_ONLY` framing.
2. **Do Not Conflate Jupiter Meta-Routing With Pure AMM Depth:** If pure on-chain AMM depth measurement is desired later, plan a separate read-only Solana RPC pool-state / direct AMM depth module rather than relying on default Jupiter V2 meta-routing alone.
3. **Hold All Further Live Activity:** No additional live experiments or live MVP API enablement will begin without explicit project-lead authorization.


