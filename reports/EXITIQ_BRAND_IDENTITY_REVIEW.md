# EXITIQ — Brand Identity Review & Logo Proposal

**Project:** EXITIQ — Independent Exit Intelligence  
**Positioning:** Independent Exit Risk and Resilience Intelligence for Solana Markets  
**Date:** 2026-12-06  
**Stage:** Brand Audit & Direction Proposal (**Review Only — No Brand Assets Implemented Yet**)  
**Scope:** Strictly read-only inspection of repository assets and frontend design system. Zero modifications to application code, backend APIs, calculations, historical datasets, security controls, or acceptance criteria.

---

## 1. Existing Brand Asset Inventory

A full repository inspection (`public/`, `src/`, `reports/`, and root configuration) verified the exact current brand state:

| Asset Category | Current Status | Exact Repository Findings |
|---|---|---|
| **Official Logo (SVG / PNG)** | **None** | Zero `.svg`, `.png`, `.jpg`, `.webp`, or vector brand files exist anywhere in the repository. |
| **Header Brand Display** | **Placeholder CSS Monogram + Text Heading** | [public/index.html](../public/index.html#L26-L32) renders a `36 × 36 px` solid `#0F4C5C` rounded square containing plain white bold letters `EQ` (`<span class="brand-monogram">EQ</span>`), paired with plain system text `EXITIQ v0.1` and subtitle `Independent Exit Intelligence`. **Not an official logo.** |
| **Favicon (`favicon.ico` / `.svg`)** | **Missing** | `<head>` in [public/index.html](../public/index.html#L3-L8) contains no `<link rel="icon">` tag. Browsers requesting `/favicon.ico` currently receive `HTTP 404` from `serveStaticAsset()`. |
| **App Icons / Social / Deck Assets** | **None** | No `apple-touch-icon`, manifest icons, dark-mode logo variant, or presentation lockup files exist. |
| **Custom Typography Assets** | **None (Offline System Stack)** | Uses local system sans (`system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, ...`) and system monospace (`ui-monospace, SFMono-Regular, ...`), preserving 100% offline localhost operation under strict CSP (`default-src 'self'`). |
| **Server Static Asset Readiness** | **Ready** | [src/mvp/server.ts](../src/mvp/server.ts#L60-L69) already registers MIME types `.svg: "image/svg+xml"` and `.ico: "image/x-icon"`, and CSP already allows `img-src 'self' data:`. Future logo/favicon integration requires **zero backend or security changes**. |

---

## 2. Current Visual Identity Assessment

### What Works Well
- **Institutional Credibility:** The post-redesign Research Slate & Alabaster system feels calm, restrained, high-contrast, and clearly distinct from neon crypto DEX screeners and swap terminals.
- **Clear Product Voice:** Headlines (*"Independent Exit Intelligence"*, *"Understand how a Solana position behaves when you try to exit"*) and transparent non-claim framing reinforce trustworthiness and analytical precision.
- **Clean Structural Restraint:** Zero decorative gradients, zero glow effects, consistent hairline borders (`1px solid #E2E8F0`), and `tabular-nums` alignment give the interface genuine financial-infrastructure poise.

### Current Identity Gaps
1. **No Recognizable Visual Signature:** A plain text square (`EQ`) looks like a generic default user avatar or early prototype placeholder rather than an established independent intelligence brand.
2. **Missing Browser Tab Presence:** Without a favicon, the browser tab renders a blank default globe/page icon and logs a `404` on `/favicon.ico`.
3. **Weak Brand Continuity Across Surfaces:** Outside the top-left `EQ` box, there is no cohesive mark tying together the header, footer, browser tab, future presentation decks, or exported research reports.
4. **Version Tag Coupling:** Placing `v0.1` inside `.brand-name` visually attaches a pre-release label to the brand wordmark itself; `v0.1` belongs cleanly beside the status pills or footer so the **EXITIQ** wordmark stands cleanly on its own.

---

## 3. Color Usage Assessment

### Current Palette Audit ([public/styles.css](../public/styles.css) & [public/dashboard-utils.js](../public/dashboard-utils.js))

| Role | Token / Hex | Current Component Application | Assessment |
|---|---|---|---|
| **Main Canvas** | `--bg: #F6F7F9` | Page body background | **Keep.** Calm, glare-free institutional canvas that creates clean depth separation beneath white cards. |
| **Elevated Surface** | `--surface: #FFFFFF` | Header, hero, assessment form, result panels, cards, footer | **Keep.** Crisp and trustworthy with `1px solid #E2E8F0` hairline borders. |
| **Subtle / Muted Surfaces** | `#F8FAFC` / `#F1F5F9` | KPI sub-cards, table headers, nav pill track, metric explainers | **Keep.** Provides quiet hierarchy without adding extra colors. |
| **Primary Brand Accent** | `--brand: #0F4C5C` (`hover: #0B3A47`, `tint: #EEF6F8`, `border: #B8D8E0`) | Placeholder `EQ` box, primary CTA buttons, eyebrow kickers, active level/filter tabs, selected asset/scenario/history borders, step numbers, takeaway callout bar | **Keep — core brand anchor.** Authoritative, distinctive, and high-contrast (`9.4:1` white text on `#0F4C5C`, WCAG AAA). |
| **Primary & Secondary Ink** | `#0F172A` / `#475569` / `#64748B` | Headings (`17.8:1` on white), body (`7.6:1`), captions (`4.76:1`), SVG chart median bar (`#0F172A`) | **Keep.** Meets WCAG AA/AAA across every text size. |
| **Semantic Status Colors** | Amber (`#D97706` / `#92400E` on `#FFFBEB`), Cobalt (`#2563EB` / `#1E40AF` on `#EFF6FF`), Pine-Teal (`#0D9488` / `#115E59` on `#F0FDFA`), Crimson (`#DC2626` / `#991B1B` on `#FEF2F2`) | Top mode strip, simulated vs. historical badges, risk callouts, routing bar, dual-panel SVG dispersion series (`#0D9488`, `#B91C1C`, `#1D4ED8`, `#B45309`) | **Keep with strict semantic discipline.** Clearly separates *data mode* (amber/blue) and *risk/direction* (crimson/teal) from *brand identity* (`#0F4C5C`). |

### Targeted Palette Refinement Recommendations (Preserving Core Palette)
1. **Preserve `#F6F7F9`, `#FFFFFF`, `#0F4C5C`, and `#0F172A` unchanged** as EXITIQ's permanent foundation.
2. **Add one official Dark-Surface Companion Tint (`#38A3B8` or `#E6F4F6` / `#FFFFFF`)** exclusively for future dark backgrounds (dark slides, dark JSON/code surfaces, or dark-mode favicons), because `#0F4C5C` on `#0F172A` has insufficient contrast (`~2.0:1`).
3. **Subtle Brand Cue on Active Primary Nav Tab:** Add a subtle `2px` bottom indicator or `#0F4C5C` active text color on `.nav-tab.active` so primary navigation visually echoes the `#0F4C5C` brand accent rather than looking purely grayscale.
4. **Reserve Brand Accent for Identity & Primary Actions Only:** Never use `#0F4C5C` for warning states or adverse negative bps so users never confuse brand chrome with risk signals.

---

## 4. Logo Concept Exploration & Evaluation

All three concepts were evaluated strictly against EXITIQ's brand character (*trustworthy, independent, analytical, precise, modern financial infrastructure*) and the six mandatory functional criteria:

| Evaluation Criterion | Concept A: **Exit Path** | Concept B: **Intelligence Compass** | Concept C: **Liquidity Convergence** |
|---|---|---|---|
| **1. Standalone Icon Clarity** | **Strong (5/5)** — Crisp architectural exit geometry reads instantly without text. | **Moderate (3/5)** — Recognizable shape, but looks generic (resembles browser/travel/generic fintech icons). | **Moderate (3/5)** — Conceptually rich, but multi-stream junctions need more space to read cleanly. |
| **2. Pairing with `EXITIQ` Wordmark** | **Strong (5/5)** — Clean square/upright proportion aligns naturally beside bold uppercase `EXITIQ`. | **Good (4/5)** — Circular/diamond mark pairs acceptably beside uppercase wordmark. | **Good (4/5)** — Horizontal flow pairs well at medium sizes, less balanced in compact headers. |
| **3. Small-Size Legibility (`16×16 px` Favicon)** | **Strong (5/5)** — Built from 3 bold geometric strokes on a `24×24` grid; zero tiny details to blur at `16 px`. | **Weak–Moderate (2.5/5)** — Fine needle tips, inner ring, and cardinal ticks collapse at `16 px`. | **Weak–Moderate (2.5/5)** — Converging lines and node junctions crowd together and lose separation at `16 px`. |
| **4. Light & Dark Background Versatility** | **Strong (5/5)** — Works natively in 1-color monochrome (`#0F4C5C` on light, `#FFFFFF` on dark, or `#FFFFFF` inside `#0F4C5C` badge). | **Good (4/5)** — Works in monochrome, though thin internal rings need weight adjustments on dark. | **Moderate (3/5)** — Needs careful stroke spacing to avoid halation on dark surfaces. |
| **5. Multi-Channel Fit (Web, Favicon, Decks, Reports)** | **Strong (5/5)** — Scales seamlessly from `16 px` favicon to slide covers and PDF report headers. | **Moderate (3.5/5)** — Usable in decks, weak in brand memorability. | **Moderate (3.5/5)** — Better as an editorial diagram than a primary brand mark. |
| **6. Free of Crypto / AI Clichés** | **Strong (5/5)** — Architectural, disciplined, zero coins/rockets/neon/neural-net tropes. | **Good (4/5)** — Free of crypto clichés, though heavily overused across general tech/advisory brands. | **Caution (2.5/5)** — Multi-line converging node paths risk resembling generic AI/neural-network or Git-branch icons. |
| **Conceptual Alignment with EXITIQ** | **Directly embodies *Exit* + *Independent Bracketing* + *Resilient Path*.** | Communicates "direction" generically, not exit risk or liquidity structure. | Communicates liquidity routing well, but blurs into an infographic rather than an enduring emblem. |

### Concept Breakdowns

#### Concept A — **Exit Path** *(Architectural Bracketed Exit Mark)*
- **Form:** A precision architectural bracket/frame (two calibrated structural walls subtly echoing EXITIQ's independent `Pre` / `Post` reference brackets) opening cleanly on the right to an unobstructed, measured exit channel with a subtle terminal vector/aperture.
- **Why It Works:** Immediately communicates *measured exit capability* without falling into the trap of a generic UI "logout door + arrow" icon. Geometric, authoritative, and unmistakable even as a 1-color `16×16 px` silhouette.

#### Concept B — **Intelligence Compass**
- **Form:** Minimal geometric diamond/circle with a two-tone analytical pointer.
- **Why It Is Secondary:** Feels interchangeable with dozens of advisory, wealth-management, and navigation brands. Fails to visually distinguish EXITIQ's specialized *exit-resilience* domain and degrades at favicon scale.

#### Concept C — **Liquidity Convergence**
- **Form:** Two or three asymmetric input channels converging through a central node into a single exit channel.
- **Why It Is Secondary:** While accurate to EXITIQ's routing-dependency research, it works far better as an **in-product methodology diagram** (such as inside `Learn & Understand`) than as a crisp `16 px` favicon or timeless institutional mark.

---

## 5. Recommended Logo Direction

### **Recommendation: Concept A — Precision Exit Path (Bracketed Channel Mark)**

**Why Concept A Wins:**
1. **Unmistakable Brand Meaning:** Ties directly to **EXITIQ** ("Independent Exit Intelligence") — visually expressing a structured boundary and a clearly measured exit path.
2. **Domain Authenticity Without Literal Clichés:** Subtle architectural framing nods to EXITIQ's independent bracketing methodology while staying 100% free of coins, rockets, candles, or AI sparkle tropes.
3. **Maximum Technical Durability:** Engineered from **3 clean geometric primitives** on a strict `24 × 24` integer grid (`2.25 px` optical stroke weight, crisp `1.5 px`–`2 px` corner discipline), guaranteeing razor-sharp rendering at `16 px` (favicon), `28–36 px` (web header), and `120 px+` (presentations and report covers).

### Proposed Colorways (Preserving Core Palette)
- **Primary Mark (Light Canvas `#FFFFFF` / `#F6F7F9`):** Solid `#0F4C5C` icon mark (or `#FFFFFF` icon inside a `#0F4C5C` `8 px`-radius container for favicon/app-icon contexts).
- **Inverted Mark (Dark Surface `#0F172A`):** Pure `#FFFFFF` mark (or `#FFFFFF` frame with subtle `#5EEAD4` / `#38A3B8` exit-path highlight in presentation contexts — never neon).
- **Monochrome Print / Watermark:** Solid `#0F172A` (high-contrast print/PDF) or `#64748B` (subtle footer mark).

---

## 6. Wordmark & Typography Recommendations

- **Primary Wordmark Styling (`EXITIQ`):**
  - **Case & Weight:** All-caps **`EXITIQ`** with refined optical differentiation: **`EXIT`** in bold (`700`) `#0F172A` paired with **`IQ`** in semibold (`600`) `#0F4C5C` (or unified `#0F172A` bold `700` in monochrome contexts) with crisp tracking (`letter-spacing: 0.04em`). This subtly emphasizes both *Exit* and *Intelligence (IQ)* without adding extra colors or decorative clutter.
  - **Tagline Pairing:** `Independent Exit Intelligence` in `0.75rem` regular (`400`) `#64748B`, aligned cleanly to the left baseline of `EXITIQ`.
  - **Decouple `v0.1`:** Remove `v0.1` from inside the wordmark itself; display `v0.1` only in the status pill (`LIVE MARKET DATA: DISABLED (v0.1)`) and footer metadata so the brand lockup looks like a mature product.
- **Typography Stack (Offline-Safe, Zero External CDNs):**
  - **UI & Editorial Headings:** `system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif` (zero external font latency or CSP exceptions; optionally bundle a self-hosted institutional grotesk like `Inter` or `IBM Plex Sans` only in a future dedicated milestone if desired).
  - **Data, BPS, Addresses & Provenance:** `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace` with `font-variant-numeric: tabular-nums` enforced across all KPIs, tables, and chart ticks.
- **Lockup Proportions & Clearspace:**
  - **Horizontal Lockup:** Icon mark (`32 × 32 px` in header) + `10 px` gap + wordmark/tagline stack.
  - **Clearspace:** Minimum clearspace equal to `0.5×` icon height on all four sides.
  - **Minimum Sizes:** Standalone icon `16 × 16 px` (favicon); horizontal lockup minimum `120 px` width.

---

## 7. Recommended Logo Placement Throughout the Application

| Placement | Recommended Treatment | Restraint / What to Avoid |
|---|---|---|
| **1. Primary Header (Top-Left)** | Horizontal lockup: `32 × 32 px` Exit Path SVG mark + `EXITIQ` wordmark + `Independent Exit Intelligence` tagline (clickable button returning to `Overview`). | Do not oversize the header or add drop shadows/glows. Keep height compact (`~60 px`). |
| **2. Browser Favicon (`<head>`)** | Dedicated `/favicon.svg` (scalable crisp vector: white Exit Path mark on `#0F4C5C` rounded square) + `/favicon.ico` fallback. Eliminates the current `/favicon.ico` `404`. | Avoid putting the full `EXITIQ` text inside a `16 px` favicon. |
| **3. Site Footer (Bottom-Left)** | Subtle `18 × 18 px` monochrome slate (`#64748B` or `#0F4C5C`) standalone mark alongside `EXITIQ v0.1 · Independent Exit Risk & Resilience Intelligence for Solana Markets`. | Keep muted; never compete with content. |
| **4. Overview / Assessment / Historical / Learn Views** | **Do not repeat the logo** inside the hero, cards, or charts. Keep the page body clean and analytical so data and interpretation own the screen. | No oversized background watermarks, hero illustrations, or repeated logos in panels. |
| **5. Future Presentations & Exported Reports** | Light cover (`#F6F7F9` background + `#0F4C5C` lockup) and dark cover (`#0F172A` background + `#FFFFFF` / `#38A3B8` lockup), plus crisp plain-text `EXITIQ` header stamps on clipboard exports (already in place). | Never alter the mandatory `SIMULATED MOCK DATA ONLY` or `HISTORICAL EXPERIMENT ARCHIVE` provenance banners for aesthetic reasons. |

---

## 8. Decision Requested Before Implementation

No files in `public/` or `src/` have been modified yet. To proceed to logo implementation, please confirm:
1. **Approve Concept A (Precision Exit Path — Bracketed Channel Mark)** as EXITIQ's official icon mark (or select Concept B / Concept C / adjustments).
2. **Approve the `EXIT` (`#0F172A`) + `IQ` (`#0F4C5C`) wordmark lockup** and decoupling `v0.1` from the wordmark into status/footer metadata.
3. **Approve the placement plan** (header SVG lockup, `/favicon.svg` + `/favicon.ico`, muted footer mark, and subtle `#0F4C5C` active primary-nav accent).
