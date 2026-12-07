# EXITIQ — Jupiter Fee Accounting Documentation Review

**Project:** EXITIQ  
**Phase:** Technical Spike 02D — Investigation A & Investigation I (Offline Documentation Review)  
**Retrieval & Review Date:** 2026-12-05  
**Mode:** Strictly offline review of official public Jupiter developer documentation and historical repository datasets (zero live API calls, zero code changes, zero modification to accounting logic).

---

## 1. Executive Conclusion

**Status of Historical Metis `10 bps` Discrepancy: UNRESOLVED WITH RESPECT TO ON-CHAIN SETTLEMENT.**

Current official Jupiter Swap API V2 documentation (`developers.jup.ag`) clearly defines `feeBps`, `platformFee.feeBps`, `platformFee.amount`, `feeMint`, and the `/execute` settlement accounting fields (`totalInputAmount`, `inputAmountResult`, `outputAmountResult`, `totalOutputAmount`), and documents a standard Swap V2 `/order` fee tier schedule that matches the numeric rates observed in EXITIQ's historical datasets (`2 bps` for `SOL -> USDC` in Spikes 01/02A; `10 bps` for `JUP -> USDC` in Spike 02B).

**However, official documentation does NOT resolve the exact historical `/order` quote accounting discrepancy observed across EXITIQ's `185` read-only quotes:**
1. The docs do **not** state why `80 / 80` historical `metis` quotes exhibited `sum(terminal_routePlan_outAmount) - outAmount === floor(sum * feeBps / 10000)` with zero 1-base-unit exceptions while `0 / 104` `jupiterz` quotes and `0 / 1` `okx` quote exhibited any difference despite returning the identical `feeBps` and `feeMint`.
2. In Spikes 01 and 02A (`SOL -> USDC`), `feeMint` was `So11111111111111111111111111111111111111112` (SOL = `inputMint`), yet the exact `2 bps` difference still appeared in **USDC (`outputMint`)** between terminal `routePlan` outputs and top-level `outAmount` — whereas `/execute` documentation states input-mint fees appear in `totalInputAmount - inputAmountResult`.
3. Historical `/order` payloads in EXITIQ's datasets omitted `platformFee.amount` entirely (`185 / 185` quotes contained only `platformFee.feeBps` and `platformFee.feeMint`), and zero `/execute` calls or confirmed Solana mainnet transactions were performed.

**Mandatory Neutral Product Wording (Retained):**
> *"Observed quote accounting difference. Settlement interpretation not independently verified."*

---

## 2. Official Documentation References Reviewed

All conclusions in this review draw strictly from official Jupiter developer documentation (`developers.jup.ag`), retrieved via documentation search on **2026-12-05** (zero live Jupiter API endpoint calls):

| # | Official URL | Page / Section | Retrieval Date | Documented Scope |
|---|---|---|---|---|
| 1 | `https://developers.jup.ag/docs/swap/order-and-execute` | Swap API — Order and Execute (Fee Parameters & `/execute` Transaction Accounting) | 2026-12-05 | Defines `/order` + `/execute` flow, `feeBps`, `platformFee`, `feeMint`, and `/execute` balance fields (`totalInputAmount`, `inputAmountResult`, `outputAmountResult`, `totalOutputAmount`). |
| 2 | `https://developers.jup.ag/docs/api-reference/swap/order` | Swap API Reference — `GET /swap/v2/order` (Request Parameters & Response Schema) | 2026-12-05 | Defines `/order` response fields (`outAmount`, `routePlan`, `feeMint`, `feeBps`, `platformFee.{amount, feeBps, feeMint}`, `transaction`) and illustrative JSON schema examples. |
| 3 | `https://developers.jup.ag/docs/swap` | Swap API Overview — Fee Tiers, Integrator Fees, and Router vs. Order Paths | 2026-12-05 | Documents Jupiter's Swap V2 standard platform fee tiers across pair categories (`0 / 2 / 5 / 10 / 50 bps`), `feeMint` priority rules, `ExactIn` vs. `ExactOut` `feeAccount` rules, and `/swap/v2/build` vs. `/swap/v2/order`. |

*(Distinction note: Documentation reflects **current** published Swap V2 docs as of 2026-12-05. Documentation examples are illustrative and are NOT treated as proof of historical API behavior or historical on-chain settlement.)*

---

## 3. Current Official Fee Definitions (Answers to Questions 1–7)

### Q1. What does `feeBps` mean?
- **Documented Definition (`order-and-execute`, `api-reference/swap/order`):** Top-level `feeBps` is the **total fee rate charged for the swap**, expressed in basis points (`1 bps = 0.01%`, so `10 bps = 0.10%`, `2 bps = 0.02%`). It aggregates the base Jupiter platform fee (`platformFee.feeBps`) plus any additional automatic charges, such as gasless transaction support cost recoups when a user lacks SOL for gas.

### Q2. What does `platformFee.feeBps` mean?
- **Documented Definition (`order-and-execute`, `api-reference/swap/order`):** `platformFee.feeBps` is the **base Jupiter platform fee rate** in basis points, excluding extra dynamic charges (such as gasless recoupment). When no additional charges apply (e.g., `gasless: false` in EXITIQ's unauthenticated quotes), `feeBps` and `platformFee.feeBps` are equal.

### Q3. What does `platformFee.amount` represent?
- **Documented Definition (`api-reference/swap/order`):** `platformFee.amount` represents the **absolute platform fee amount** in integer base units of the designated `feeMint`.
- **Critical Historical Contrast:** In EXITIQ's historical raw datasets (`data/quotes.json`, `data/spike02a_quotes.json`, `data/spike02b_quotes.json`), **`0 / 185` responses contained `platformFee.amount`** — only `platformFee.feeBps` and `platformFee.feeMint` were present. We do **not** infer an absent `platformFee.amount` field onto historical payloads.

### Q4. How does Jupiter describe `feeMint`?
- **Documented Definition (`order-and-execute`, `api-reference/swap/order`, `docs/swap`):** `feeMint` is the Solana token mint address specifying **which currency the swap/platform fees are collected in**. On managed `/order` flows, Jupiter automatically selects `feeMint` from a prioritized list (SOL, stablecoins such as USDC/USDT, LSTs, bluechips). For custom integrator `ExactIn` swaps, `feeAccount` must match either `inputMint` or `outputMint`; for `ExactOut`, `inputMint` only.

### Q5. How does Jupiter distinguish route output from the final amount reflected in a user's wallet?
- **Documented Definition (`order-and-execute`):** Jupiter explicitly distinguishes internal **swap-route execution amounts** (`inputAmountResult`, `outputAmountResult`) from **wallet-level amounts** (`totalInputAmount`, `totalOutputAmount`).
  - Route output (`outputAmountResult`) is the gross destination token output produced by the underlying liquidity route **before** deducting any output-mint fee.
  - Wallet output (`totalOutputAmount`) is the final net destination token amount **reflected and deposited in the user's wallet** after any output-mint fee is settled.
  - On `/order` (pre-execution quote), `outAmount` is described as the expected output amount of the destination token the user will receive after accounting for price impact, slippage thresholds, and fees.

### Q6. What do the `/execute` response fields mean?
- **Documented Definition (`order-and-execute`):**
  - `totalInputAmount`: Total input token base units **deducted from the user's wallet** (including any fee if `feeMint === inputMint`).
  - `inputAmountResult`: Actual input token base units **sent into the swap route** after deducting any input-mint fee.
  - `outputAmountResult`: Output token base units **produced by the swap route** before deducting any output-mint fee.
  - `totalOutputAmount`: Final output token base units **credited to the user's wallet** after deducting any output-mint fee.
- **Documented Fee Identities on `/execute`:**
  - If `feeMint === inputMint`: $\text{Fee Collected (Input)} = \text{totalInputAmount} - \text{inputAmountResult}$.
  - If `feeMint === outputMint`: $\text{Fee Collected (Output)} = \text{outputAmountResult} - \text{totalOutputAmount}$ (illustrated in docs with `outputAmountResult: "2103"`, `totalOutputAmount: "2101"` $\Rightarrow$ `2` units deducted).

### Q7. What fee examples does Jupiter document for different token pairs?
- **Documented Standard Swap V2 `/order` Platform Fee Tiers (`docs/swap`):**
  - **`0 bps` (`0.00%`):** Buying Jupiter ecosystem tokens (e.g., JUP, jupSOL) or pegged/stable swaps (LST-to-LST, Stable-to-Stable).
  - **`2 bps` (`0.02%`):** SOL to Stablecoin pairs (e.g., `SOL -> USDC`). *(Note: one search summary contained a typographical percentage rendering of `2 bps` / `5 bps`; exact basis-point definition is `1 bps = 0.01%`, i.e., `2 bps = 0.02%`, `5 bps = 0.05%`, `10 bps = 0.10%`.)*
  - **`5 bps` (`0.05%`):** Liquid Staking Token (LST) to Stablecoin pairs (e.g., `JitoSOL -> USDC`).
  - **`10 bps` (`0.10%`):** General / other token pairs (e.g., selling `JUP -> USDC` or `RAY -> USDC`).
  - **`50 bps` (`0.50%`):** Brand-new tokens (< 24 hours old).
- **Router vs. Order Contrast (`docs/swap`):** Raw instruction-building endpoints (`/swap/v2/build`) document no Jupiter swap fee, whereas managed `/swap/v2/order` routes carry the tiered platform fee metadata above.

---

## 4. Historical Observed Discrepancy vs. Official Documentation (Answers to Questions 8–10)

### 4.1 Verified Historical Arithmetic Across All 185 Repository Quotes
Directly verified from `data/quotes.json`, `data/spike02a_quotes.json`, and `data/spike02b_quotes.json` via `inspectQuoteAccounting()` ([jupiter.schema.ts](../src/schemas/jupiter.schema.ts#L447-L543)):

| Dataset | Pair | Observed `feeBps` | Observed `feeMint` | `platformFee.amount` Present? | `metis` Quotes Matching `termSum - outAmount === floor(termSum * feeBps / 10000)` | `jupiterz` Mismatch Count | `okx` Mismatch Count |
|---|---|---:|---|---|---:|---:|---:|
| Spike 01 (`n=3`) | `SOL -> USDC` | `2` | `SOL` (`inputMint`) | `0 / 3` | `1 / 1` (`100%`, `0` exceptions) | `0 / 2` | — |
| Spike 02A (`n=78`) | `SOL -> USDC` | `2` | `SOL` (`inputMint`) | `0 / 78` | `24 / 24` (`100%`, `0` exceptions) | `0 / 54` | — |
| Spike 02B (`n=104`) | `JUP -> USDC` | `10` | `USDC` (`outputMint`) | `0 / 104` | `55 / 55` (`100%`, `0` exceptions; `48` pure + `7` hybrid) | `0 / 48` | `0 / 1` |
| **Total (`n=185`)** | — | — | — | **`0 / 185`** | **`80 / 80` (`100%`, exact floor)** | **`0 / 104`** | **`0 / 1`** |

### Q8. Does the documentation explicitly explain the exact historical relationship between terminal Metis `routePlan` amounts and top-level `outAmount`?
**No.** Official documentation describes `outAmount` as expected final output and `routePlan` as the underlying pool routing split, and even shows an illustrative `/order` example where `routePlan[0].swapInfo.outAmount` (`"17057460"`) **equals** top-level `outAmount` (`"17057460"`) despite `feeBps: 5` and `platformFee.amount: "8529"`. The documentation does **not** explain:
- Why `metis` quotes deduct `floor(termSum * feeBps / 10000)` between `routePlan` terminal sum and top-level `outAmount`, whereas `jupiterz` and `okx` report `routePlan` terminal output equal to `outAmount` under the identical `feeBps` and `feeMint`.
- Why Spike 01 and Spike 02A `metis` quotes (`SOL -> USDC`) showed the `2 bps` deduction in **USDC (`outputMint`)** even though `feeMint` was **SOL (`inputMint`)**.

### Q9. Does the documentation establish whether the historical `10 bps` difference was actually settled on-chain?
**No.** Documentation explains intended `/execute` settlement semantics for executed swaps, **not** what happened on unexecuted read-only `/order` quotes — and EXITIQ never invoked `/execute`, never supplied a `taker`, and never settled a swap on-chain. An illustrative documentation snippet is not empirical proof of on-chain settlement across routers (`metis` vs. `jupiterz` vs. `okx`).

### Q10. What evidence would be required to establish actual on-chain fee collection?
Establishing actual settlement semantics across routers would require **both**:
1. **Explicit provider specification** documenting per-router (`metis`, `jupiterz`, `okx`) gross-vs.-net `routePlan` and `outAmount` conventions for both `feeMint === inputMint` and `feeMint === outputMint`; AND
2. **Confirmed on-chain settlement verification** — specifically, read-only inspection of confirmed public Solana mainnet transactions routed via Jupiter Swap V2 (`metis`, `jupiterz`, `okx`) comparing actual `preTokenBalances` / `postTokenBalances` of the trader account and fee-recipient accounts against the `/order` quote metadata and `/execute` fields (`totalInputAmount`, `inputAmountResult`, `outputAmountResult`, `totalOutputAmount`).

---

## 5. Separation of Provenance (Investigation I Summary)

| Epistemic Category | Exact Statement |
|---|---|
| **Directly Documented Fee Definitions** | Jupiter Swap V2 `/order` documents `feeBps` (total fee rate), `platformFee.feeBps` (base Jupiter platform fee rate), `platformFee.amount` (absolute fee in `feeMint`), `feeMint` (fee token mint), standard pair fee tiers (`0/2/5/10/50 bps`), and `/execute` wallet-vs.-route accounting fields (`totalInputAmount`, `inputAmountResult`, `outputAmountResult`, `totalOutputAmount`). |
| **Historical Observed Arithmetic** | Across `185` historical read-only `/order` quotes, `80 / 80` `metis` quotes satisfy `sum(terminal_routePlan_outAmount) - outAmount === floor(sum * feeBps / 10000)` with `0` exceptions (even when `feeMint` was `SOL` in 01/02A), while `0 / 104` `jupiterz` and `0 / 1` `okx` quotes show any mismatch, and `0 / 185` quotes included `platformFee.amount`. |
| **Reasonable Interpretations (Hypotheses Only)** | It is plausible that `metis` populates `routePlan` with gross AMM leg outputs and reflects the `feeBps` deduction in top-level `outAmount`, while `jupiterz` and `okx` either embed fees inside their single-leg quoted output or apply router-specific display/settlement rules. This remains an unverified hypothesis. |
| **Unverified Settlement Behaviour** | Whether `10 bps` (or `2 bps`) is actually deducted from the user's wallet on-chain across `metis`, `jupiterz`, and `okx`, which mint is debited on-chain when `feeMint === inputMint`, and whether `outAmount` matches realized `totalOutputAmount`. |

---

## 6. Final Neutral Conclusion & Accounting Policy

1. **Do not modify existing accounting logic** in `inspectQuoteAccounting()` ([jupiter.schema.ts](../src/schemas/jupiter.schema.ts#L447-L543)). Always preserve top-level `outAmount` verbatim and log terminal `routePlan` mismatches as neutral, non-mutating observations.
2. **Use verbatim neutral product language** across Technical Spike 02D and any future MVP specification:
   > **"Observed quote accounting difference. Settlement interpretation not independently verified."**
