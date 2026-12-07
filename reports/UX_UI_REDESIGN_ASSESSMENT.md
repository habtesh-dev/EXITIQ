# EXITIQ v0.1 — UI/UX Redesign Assessment & Design System Plan

**Project:** EXITIQ — Independent Exit Intelligence  
**Date:** 2026-12-06  
**Scope:** Strictly frontend UX/UI redesign (`public/index.html`, `public/styles.css`, `public/dashboard-utils.js`, `public/app.js`) within the existing zero-dependency `node:http` + vanilla HTML/CSS/JS architecture. Zero backend API changes, zero new dependencies, zero calculation or historical dataset modifications, zero weakening of Phase 2/3B security controls.

---

## 1. Existing Architecture Audit (§10)

| Layer | Verified Implementation | Preserved Unchanged? |
|---|---|---|
| **Server & Security** | `src/mvp/server.ts`, `src/mvp/http-rate-limit.ts`, `src/mvp/start-server.ts` (`127.0.0.1`, strict `script-src 'self'` CSP, `429` sliding-window rate limiter, `64 KiB` HTTP `413` cap, CSRF `Content-Type`/`Origin` guards, `403` forbidden routes) | **Yes — 100% untouched** |
| **Engine & Data** | `src/mvp/assessment-service.ts`, `src/mvp/simulator.ts`, `src/mvp/rfq-intelligence.ts`, `src/mvp/historical-02d.ts`, `src/mvp/database.ts`, `data/*` (`18` historical files) | **Yes — 100% untouched** |
| **API Contracts** | `GET /api/health`, `GET /api/assets`, `GET /api/research/spike02d`, `GET /api/assessments`, `GET /api/assessments/:id`, `POST /api/assessments` | **Yes — 100% untouched** |
| **Frontend Delivery** | Static assets in `public/`: `index.html`, `styles.css`, `dashboard-utils.js`, `app.js` (vanilla JS, `esc()` on all DOM sinks, zero external CDNs/fonts so offline localhost works cleanly under strict CSP) | **Redesigned cleanly in place** |

---

## 2. Current UX/UI Audit Findings (§11)

1. **Navigation & Architecture Problems:**
   - Only two workspace buttons (`Simulated Assessments` vs. `Historical Research · Spike 02D`) squeezed into a dense badge bar beside 4 technical pills (`SIMULATED MODE`, `LIVE MARKET DATA: DISABLED`, `READ-ONLY · NO WALLET`, `UNVERIFIED_QUOTE_ONLY`).
   - No dedicated **Overview** landing experience and no standalone **Learn & Understand** hub — users land directly next to a technical form sidebar and dense jargon.
2. **Confusing Terminology:**
   - Internal/research terms (`ref_stable_target_switched_diagnostic`, `hybrid_or_unidentifiable`, `UNVERIFIED_QUOTE_ONLY`, raw scenario keys, `R_pre/T/R_post`) surface too early before plain-language interpretation.
   - Metrics show numbers (`-24.42 bps`, `IQR`, `MAD`, `LOSO`) without structured inline context explaining *what it measures*, *why it matters*, *what the value means*, and *what it does not prove*.
3. **Layout & Hierarchy Problems:**
   - Permanent `360 px` form + history sidebar occupies ~28% of screen width even while reading the Historical Spike 02D research archive, squeezing reading width and visually competing with results.
   - Results mix overview, evidence tables, and dense technical rows in a long vertical wall without a clear narrative flow from *Overall Summary → Identified Risks → Concentration → Routing → Sensitivity → Charts/Tables → Methodology/Limitations*.
4. **Unnecessary Visual Complexity & Crypto Aesthetics:**
   - Dark navy background (`#090e18`) with bright cyan/teal/amber/rose accents resembles typical crypto trading terminals rather than an independent, institutional financial-risk research product.
   - Too many simultaneous pills (`SIM`, `HIST 02D`, `UNVERIFIED`, `ARCHIVE`) competing for visual attention on every card and table row.
5. **Weak Onboarding & Education:**
   - First-time users are dropped onto an empty state listing technical bullets instead of a clear explanation of what EXITIQ is, what data mode is active, and a guided 6-stage assessment flow.
   - Education is buried inside a collapsed accordion inside Level 1 of an already-completed assessment.

---

## 3. EXITIQ Institutional Design System & Target Architecture

### Primary Navigation (4 Clear Destinations)
1. **`Overview`** — Immediate product identity (*Independent Exit Intelligence*), clear 3-state data status bar, prominent **Start Exit Assessment** CTA, Historical Spike 02D entry point, and clear scope differentiation.
2. **`Exit Assessment`** — Guided 6-stage workflow (1. Token → 2. Receiving Asset → 3. Position Size → 4. Plain-Language Scenario → 5. Run → 6. Narrative-Ordered Results) with clean human-readable scenario cards, optional collapsible advanced settings, and a compact Saved Assessments drawer/panel.
3. **`Historical Research`** — Dedicated full-width editorial research view for Technical Spike 02D (`JUP` & `RAY`) structured cleanly around *What Was Tested*, *What Was Observed*, *Populations Included*, *RFQ Concentration Found*, *Supported Conclusions*, and *What Cannot Be Concluded*.
4. **`Learn & Understand`** — Standalone plain-language education hub covering all `9` core concepts (`Quote`, `Simulation`, `RFQ`, `Liquidity Provider`, `Maker Concentration`, `Route Dependency`, `Position Sensitivity`, `Historical Evidence`, `Confidence & Data Limitations`) plus a visual 3-leg bracket explainer.

### Institutional Visual System ("Research Slate & Alabaster")
- **Palette:** Cool alabaster canvas (`#F6F7F9`), crisp elevated white cards (`#FFFFFF`), `1px` slate-200 hairline borders (`#E2E8F0`), deep slate-900 primary ink (`#0F172A`, contrast `> 15:1`), slate-600 body copy (`#475569`), authoritative **Slate-Teal** brand accent (`#0F4C5C`), restrained semantic tones for **Simulated Mode** (warm ochre `#92400E` on `#FFFBEB`), **Historical Archive** (institutional cobalt `#1E40AF` on `#EFF6FF`), **Risk/Adverse** (restrained crimson `#991B1B` on `#FEF2F2`), and **Clean/Neutral** (pine-teal `#115E59` on `#F0FDFA`). Zero gradients, zero neon accents.
- **Typography:** Offline system editorial sans (`system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`) paired with crisp `tabular-nums` monospace strictly for numbers, bps, addresses, and run provenance.
- **Results Presentation Order (§6):**
  1. Overall Assessment Summary (plain-language takeaway + structured metric interpretation)
  2. Main Identified Risks
  3. Liquidity-Provider Concentration (`RFQ Concentration Intelligence`)
  4. Route & Dependency Analysis (`Simulated Routing Observations` + transition matrix)
  5. Position-Size Sensitivity (light-canvas independently scaled dual-panel SVG charts + plain-language chart guide)
  6. Supporting Tables (filterable Independent Brackets + Technical Details quote log & raw JSON)
  7. Evidence, Methodology & Limitations (8-dimension quality grid, neutral Metis accounting disclosure, isolated provider estimates, mandatory disclaimers, expandable interpretation guide).
