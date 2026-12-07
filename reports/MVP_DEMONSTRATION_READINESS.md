# EXITIQ v0.1 — Demonstration Readiness Checklist

**Project:** EXITIQ — Solana Exit Intelligence  
**Version:** `0.1.0-mvp-simulated`  
**Date:** 2026-12-05  
**Readiness Status:** **READY FOR LOCAL SIMULATED DEMONSTRATION** (NOT Authorized for Live Jupiter API or Execution)

---

## 1. Pre-Demonstration Verification Checklist

| Check | Status | Verification Evidence |
|---|---|---|
| TypeScript strict typecheck (`npm run typecheck`) | **PASS** | `0` errors across `src/` and `tests/`. |
| Full automated test suite (`npm test`) | **PASS** | `8 / 8` test files, `88 / 88` tests passed (`4.64 s`). |
| Extreme-value dual-panel chart readability (`-1,250 bps` vs. `[-2.1, +1.4] bps`) | **PASS** | Verified in [tests/mvp-ui.test.ts](../tests/mvp-ui.test.ts); zero `NaN`/distortion. |
| Permanent simulated banner & simulated terminology across cards, charts, tables, exports | **PASS** | Verified across `public/index.html`, `public/app.js`, `public/dashboard-utils.js`. |
| Expandable `"How to interpret this assessment"` guide (9 concepts + non-predictive example) | **PASS** | Verified in `public/app.js` and `tests/mvp-ui.test.ts`. |
| 3-level hierarchy (`Overview` / `Evidence` / `Technical Details`) | **PASS** | Verified with tab filtering and Level 3 quote-level table + raw JSON. |
| SQLite assessment history persistence & pair filtering | **PASS** | Verified in [tests/mvp.test.ts](../tests/mvp.test.ts). |
| Security guardrails (`CSP`, `X-Frame-Options: DENY`, `403` on `/execute` & `/wallet`, `.strict()` rejection of `taker` & `ORCA`) | **PASS** | Verified in `tests/mvp.test.ts` and `tests/security.test.ts`. |
| Zero live external requests / zero wallet / zero signing | **PASS** | Verified via static scans & offline sandbox execution. |
| Historical Spike 01–02D datasets & reports preserved untouched | **PASS** | Zero modifications to `data/quotes.*`, `data/spike02a_*`, `data/spike02b_*`, or Spike 01–02D reports. |
| Manual browser visual spot-check (`http://127.0.0.1:3000`) | **RECOMMENDED BEFORE DEMO** | Automated Chrome DevTools capture was blocked by disabled remote debugging (`DevToolsActivePort` absent); refresh `http://127.0.0.1:3000` directly in Chrome before presenting. |

---

## 2. Recommended 5-Minute Stakeholder Demo Flow

1. **Start Local Server (Offline Simulated Mode):**
   - Run `npm run mvp:start` and open `http://127.0.0.1:3000`.
   - Point immediately to the permanent top **`SIMULATED MOCK DATA ONLY`** banner and explain that MVP v0.1 validates the architecture, math, routing classifier, and UX offline before live Jupiter validation.
2. **Demo 1 — Mixed Meta-Routing (`250k JUP · Mixed Meta-Routing`, 8 sweeps):**
   - Show **Level 1 · Overview**: main simulated sensitivity result, null-control baseline, plain-language summary, cross-venue/concentration warnings, and the **Dual-Panel Independently Scaled Chart** (highlighting why separate axes preserve both null-control jitter and target spread without distortion).
   - Open **`How to interpret this assessment`** to demonstrate accessibility for non-quant stakeholders.
   - Switch to **Level 2 · Evidence**: show 6-way simulated routing observations, strict population separation, and the 8-dimension evidence quality grid (emphasizing why EXITIQ refuses arbitrary `0–100` risk scores).
   - Switch to **Level 3 · Technical Details**: show exact `BigInt` calculation parameters, isolated provider `priceImpact`, neutral Metis accounting disclosure, and individual simulated quote observations.
3. **Demo 2 — Pure Non-RFQ AMM (`50k RAY · Pure Non-RFQ AMM`, 10 sweeps):**
   - Show how clean 3-leg `same_router_non_rfq` matches with `10` independent sweeps reach **`Limited evidence`**.
4. **Demo 3 — Hybrid Stress & Fail-Closed Guardrails (`50k JUP · Hybrid Stress Quarantine` + Rejected `ORCA` Mint):**
   - Show hybrid `aggregator+rfq` brackets quarantined cleanly (`bracketed_sensitivity_bps = null`) and evidence downgraded to **`Insufficient evidence`**.
   - Expand `"Or enter / test a Solana mint address"`, paste `orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE`, and show fail-closed rejection of unverified tokens.
5. **Demo 4 — SQLite History & Simulated Export:**
   - Click any saved assessment in **Previous Assessments** to show instant SQLite reload + refreshed freshness age, and click **`Copy Simulated Summary`** to show simulated-data stamping on exported details.

---

## 3. Mandatory Demo Communication Boundaries (What NEVER to Claim)

- **Never** describe simulated numbers as live Jupiter quotes or actual Solana liquidity.
- **Never** claim that negative sensitivity predicts an actual dollar trading loss or guarantees a fill price.
- **Never** claim that EXITIQ has verified on-chain execution, MEV protection, or Metis fee settlement.
- **Never** frame the `Simulated evidence level` as a confidence percentage or investment safety rating.

---

## 4. Next Milestone Gate

The next project milestone after this demonstration-ready simulated MVP is **separately authorized live Jupiter validation** (Technical Spike 02D live arms: `JUP -> USDC` and `RAY -> USDC`, `180` planned / `200` hard HTTP attempt ceiling, strictly read-only). No live requests will occur until explicit project-lead authorization is granted.
