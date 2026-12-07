# EXITIQ v0.1 — Known Limitations & Epistemic Boundaries

**Project:** EXITIQ — Solana Exit Intelligence  
**Version:** `0.1.0-mvp-simulated`  
**Date:** 2026-12-05

---

## 1. Data Source & Simulation Boundaries

1. **Simulated Mock Data Only:** Every quote, route plan, maker identifier, and sensitivity number currently produced by the MVP v0.1 application comes from `src/mvp/simulator.ts` (deterministic offline Mulberry32 + exact `BigInt` pricing calibrated to `2026-12-05` repository rates). **Zero live Jupiter API, Solana RPC, or Pyth requests are enabled.**
2. **Does Not Establish Live Market Liquidity:** Simulated sensitivity results demonstrate EXITIQ's measurement pipeline, 6-way routing classification, hybrid quarantine, and evidence-quality reporting — they **never** establish real-world Solana liquidity or current token pricing.
3. **Static Simulated Spot Reference:** Approximate simulated notional USD values are derived from repository-observed `2026-12-05` reference rates (`JUP 0.182682`, `RAY 1.047200`, `JitoSOL 71.050000`) and do not track live market price movement.

---

## 2. Measurement & Statistical Limitations

1. **No Execution Verification (`UNVERIFIED_QUOTE_ONLY`):** Even after live Jupiter quote validation is authorized in a future milestone, quotes are neither RPC simulations nor confirmed on-chain executions. Real trades face quote expiry, MEV/sandwich extraction, Solana block congestion, priority fees, and private RFQ last-look rejections. `"Execution-verified evidence"` is hard-blocked at the schema level.
2. **Small-Sample Observational Uncertainty:** Bounded `3–10` sweep runs yield small sample sizes (`n <= 10`) from a single simulated or calm window. IQR, MAD, and LOSO describe observed dispersion only — never formal `p`-values or causal market-impact proof.
3. **Unresolved Metis `10 bps` Accounting Settlement:** Per [JUPITER_FEE_ACCOUNTING_DOCUMENTATION_REVIEW.md](./JUPITER_FEE_ACCOUNTING_DOCUMENTATION_REVIEW.md), official Jupiter docs do not resolve why `80/80` historical `metis` `/order` quotes showed a `floor(termSum * feeBps / 10000)` delta vs. `0/104` `jupiterz` and `0/1` `okx` quotes. EXITIQ preserves top-level `outAmount` verbatim and retains the neutral disclosure: *"Observed quote accounting difference. Settlement interpretation not independently verified."*
4. **No Independent Market-Context Feeds Yet:** On-chain AMM pool reserves (Raydium/Orca/Meteora via Solana RPC) and independent price oracles (Pyth Hermes moved behind `HTTP 401` Bearer auth) are not yet integrated, capping future live quote-only runs at `"Limited evidence"`.
5. **Narrow Verified Asset Registry:** Only `JUP`, `RAY`, and backup `JitoSOL` exiting to `USDC` are currently whitelisted; `ORCA` remains rejected (`UNVERIFIED`) until primary issuer documentation and price context are verified.

---

## 3. Operational, Testing & Environment Limitations

1. **Localhost-Only Single-User Deployment:** `src/mvp/start-server.ts` binds strictly to `127.0.0.1` (`PORT=3000` default) with no multi-user authentication, TLS termination, or production rate-limiting middleware (appropriate for local demonstration only).
2. **In-Process HTTP Tests in Network-Disabled Sandbox:** Automated API tests in `tests/mvp.test.ts` invoke the exact `handleRequest()` handler in-process because Windows AppContainer sandbox blocks loopback TCP `connect()` (`EACCES`). Full `http.createServer()` binding is exercised when running `npm run mvp:start` locally.
3. **Automated Browser Screenshots Unavailable on Current Host:** During the dashboard refinement pass, the browser subagent could not attach to Chrome because Chrome remote debugging (`DevToolsActivePort` at `<LOCAL_CHROME_USER_DATA>\DevToolsActivePort`) was not enabled (`ENOENT`). Visual verification via automated DOM/SVG unit tests (`tests/mvp-ui.test.ts`) passed `100%`, and manual browser inspection at `http://127.0.0.1:3000` is recommended once refreshed.
4. **Live Jupiter Unauthenticated Sustainability Unverified:** Before enabling live Jupiter validation, unauthenticated access to `https://api.jup.ag/swap/v2/order` must be confirmed under separate explicit project-lead authorization (and aborts safely on `HTTP 401/403`).
