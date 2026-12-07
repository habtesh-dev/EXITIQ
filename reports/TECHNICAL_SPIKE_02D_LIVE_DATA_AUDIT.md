# EXITIQ — Technical Spike 02D: Post-Run Live Data Audit

**Project:** EXITIQ  
**Phase:** Technical Spike 02D — Post-Run Independent Integrity & Data Audit  
**Audit Date:** 2026-12-06  
**Audited Files:**
- `data/spike02d_jup_quotes.json`, `data/spike02d_jup_quotes.csv`, `data/spike02d_jup_brackets.json`, `data/spike02d_jup_brackets.csv`
- `data/spike02d_ray_quotes.json`, `data/spike02d_ray_quotes.csv`, `data/spike02d_ray_brackets.json`, `data/spike02d_ray_brackets.csv`

---

## 1. Eight-Point Post-Run Validation Checklist (§5)

| # | Post-Run Validation Check | Result | Verified Evidence |
|---|---|---|---|
| **1** | `npm run typecheck` (`tsc --noEmit`) | **PASS** | `0` compiler errors across all source and test files. |
| **2** | `npm test` (`vitest run`) | **PASS** | **`8 / 8` test files passed, `88 / 88` tests passed** (`4.23 s`, zero regressions). |
| **3** | Request-budget reconciliation | **PASS** | Arm 1: `90 / 100` (`maxAttempt = 1`, `0` retries); Arm 2: `90 / 100` (`maxAttempt = 1`, `0` retries); Combined: **`180 / 200`** (`0` retries, `180 / 180` HTTP `200`). |
| **4** | Arm, mint, pair & bracket association | **PASS** | `0` mint/pair/run_id mismatches across all `180` observations; JSON and CSV row counts match identically (`90/90` quotes & `30/30` brackets per arm). |
| **5** | Zero reference reuse verification | **PASS** | Arm 1: `90` distinct `observation_id`s across `30` brackets (`0` reuse); Arm 2: `90` distinct `observation_id`s across `30` brackets (`0` reuse); `0` cross-arm ID overlap. |
| **6** | Independent exact `BigInt` recomputation | **PASS** | Arm 1: `6 / 6` strict + `10 / 10` diagnostic exact matches (`0` mismatches); Arm 2: `8 / 8` strict + `18 / 18` diagnostic exact matches (`0` mismatches). |
| **7** | Historical datasets & prior reports preserved | **PASS** | Verified file sizes and timestamps: `data/quotes.*` (`17:03:00`), `data/spike02a_*` (`19:23:43`), `data/spike02b_*` (`22:11:05`), `data/mvp/` (`00:06:35`), and all prior Spike 01–02D reports remain completely unmodified. |
| **8** | Accounting & anomaly review (neutral) | **PASS** | `115 / 115` `metis` quotes matched exact `floor(termSum * 10 / 10000)` (`0` non-floor anomalies); `0 / 65` `jupiterz` quotes showed mismatch. Neutral settlement conclusion preserved. |

---

## 2. Cooldown, Latency & Gate Compliance Audit

| Metric | Arm 1 (`JUP -> USDC`) | Arm 2 (`RAY -> USDC`) | Policy Threshold | Status |
|---|---|---|---|---|
| Minimum inter-request cooldown (`ms`) | `2,500` | `2,500` | `>= 2,500 ms` | **PASS** |
| Median inter-request cooldown (`ms`) | `2,508` | `2,509` | `>= 2,500 ms` | **PASS** |
| Max inter-request cooldown (`ms`, inter-sweep) | `180,040` | `180,020` | `~180,000 ms` | **PASS** |
| Latency min / median / P95 / max (`ms`) | `180 / 232 / 1,401 / 2,995` | `176 / 249 / 2,118 / 4,630` | `< 10,000 ms` timeout | **PASS** |
| Max clean/diagnostic bracket span (`ms`) | `7,455` | `8,713` | `<= 12,000 ms` | **PASS** |
| Max clean/diagnostic `|ref_drift_bps|` | `9.04 bps` | `9.32 bps` | `<= 25.00 bps` | **PASS** |
| `unknown_or_incomplete` brackets | `0 / 30` | `0 / 30` | — | **PASS** |

---

## 3. Detailed Hybrid Quarantine & Diagnostic Sub-Class Audit

### 3.1 All `7` Quarantined Hybrid Quotes (`0` Leaks)
1. **Arm 1 (`JUP`, `5` hybrids):**
   - S2 B0 `ref_post` (`50k` bracket): `JupiterRfqV2` `94.98%` + `Scorch` `5.02%` → `hybrid_in_reference` (quarantined).
   - S4 B1 `target` (`50 JUP` null control): `JupiterRfqV2` `98.26%` + `ZeroFi` `1.74%` → `hybrid_in_target` (raw deltas `+12.90 / +7.62 bps`; quarantined cleanly, preventing Repeat of Spike 02B Sweep 4 leak!).
   - S7 B0 `ref_pre` (`250k` bracket): `JupiterRfqV2` `100%` inside `metis` → `hybrid_in_reference` (quarantined).
   - S8 B2 `ref_post` (`250k` bracket): `JupiterRfqV2` `93.78%` + `Scorch` `6.22%` + `Flint` → `hybrid_in_reference` (quarantined).
   - S9 B0 `ref_pre` (`50 JUP` null control): `JupiterRfqV2` `95.24%` + `Whirlpool` `4.76%` + `Meteora DLMM` → `hybrid_in_reference` (quarantined).
2. **Arm 2 (`RAY`, `2` hybrids):**
   - S2 B0 `ref_post` (`10 RAY` null control): `Raydium CLMM` + `Scorch` `92.04%` + `JupiterRfqV2` + `WhaleStreet` `7.96%` → `hybrid_in_reference` (raw drift `+23.45 bps`; quarantined cleanly).
   - S4 B0 `target` (`10 RAY` null control): `Raydium CLMM` + `Whirlpool` + `JupiterRfqV2` → `hybrid_in_target` (quarantined cleanly).

### 3.2 Audit Finding on Diagnostic Bucket Sub-Stratification (Arm 1)
In `src/schemas/spike02d.schema.ts`, `summary_ref_stable_target_switched_diagnostic` aggregates all brackets with `output_population === "ref_stable_target_switched_diagnostic"` per tier.
- On **Arm 2 (`RAY -> USDC`)**, `18 / 18` (`100%`) diagnostic brackets were strictly homogeneous (`ref_stable_non_rfq__target_router_changed`: `metis/metis` → `jupiterz:FkaLnX`), so no sub-mixing occurred.
- On **Arm 1 (`JUP -> USDC`)**, the `10` diagnostic brackets consisted of **`6` `ref_stable_non_rfq__target_router_changed`** (`metis/metis` → `jupiterz:FkaLnX`) and **`4` `ref_maker_stable__target_maker_changed`** (`5g1mPD/5g1mPD` → `FkaLnX`). Both sub-classes are preserved individually in every bracket row (`diagnostic_sub_class`) and reported separately in [TECHNICAL_SPIKE_02D_LIVE_RESULTS.md §4.2](./TECHNICAL_SPIKE_02D_LIVE_RESULTS.md#42-reference-stable-target-switched-diagnostic-separate-bucket--never-pooled-with-pure-non-rfq).
- **Recommendation for Live MVP Integration:** When integrating live Jupiter quotes into MVP v0.1, stratify the diagnostic target-switched summary by `diagnostic_sub_class` (`metis_ref_to_rfq_target` vs. `rfq_ref_to_different_maker_target`) so cross-router and cross-maker transitions are never summarized in the same row.

---

## 4. Cumulative Accounting Verification Across All Live EXITIQ Spikes (`365` Quotes)

| Spike | Pair | `feeBps` / `feeMint` | `metis` Exact `floor(termSum * feeBps / 10000)` Match | `jupiterz` Mismatches | `okx` Mismatches |
|---|---|---|---:|---:|---:|
| Spike 01 (`n=3`) | `SOL -> USDC` | `2` / `SOL` | `1 / 1` (`0` exceptions) | `0 / 2` | — |
| Spike 02A (`n=78`) | `SOL -> USDC` | `2` / `SOL` | `24 / 24` (`0` exceptions) | `0 / 54` | — |
| Spike 02B (`n=104`) | `JUP -> USDC` | `10` / `USDC` | `55 / 55` (`0` exceptions) | `0 / 48` | `0 / 1` |
| **Spike 02D Arm 1 (`n=90`)** | **`JUP -> USDC`** | **`10` / `USDC`** | **`47 / 47` (`0` exceptions)** | **`0 / 43`** | — |
| **Spike 02D Arm 2 (`n=90`)** | **`RAY -> USDC`** | **`10` / `USDC`** | **`68 / 68` (`0` exceptions)** | **`0 / 22`** | — |
| **Repo Cumulative (`n=365`)** | — | — | **`195 / 195` (`100%`, exact floor)** | **`0 / 169`** | **`0 / 1`** |

**Neutral Accounting Conclusion Retained:** *"Observed quote accounting difference. Settlement interpretation not independently verified."*

---

## 5. Final Audit Verdict

**PASS — Complete Integrity Verified.** All `180` live quotes and `60` independent brackets are mathematically audited, zero reference reuse occurred, budgets and cooldowns were respected strictly (`180/200`, `>= 2,500 ms`), all prior Spike 01–02B datasets and MVP SQLite records remain untouched, and `88/88` automated tests + `tsc --noEmit` pass cleanly.
