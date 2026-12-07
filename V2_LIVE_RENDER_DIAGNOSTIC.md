# EXITIQ V2 — Live Render Diagnostic Report

**Diagnostic Date:** 2026-12-07  
**Scope:** Forensic verification of project files, running server process on port 3000, live HTTP asset delivery, and fresh headless Chrome (CDP) browser rendering with cache disabled. No code redesign, no server restart, and zero modifications to backend, calculations, tests, SQLite, or the 18 historical datasets were performed.

---

## 1. Actual Project Directory & Disk File Verification

- **Project Working Directory:** `<PROJECT_ROOT>` (repository root containing `public/`, `src/`, `data/`, `tests/`)
- **Other EXITIQ Copies Checked:** Searched parent user document and desktop folders. **Only one EXITIQ directory exists** (`<PROJECT_ROOT>`).
- **No extra bundles or service workers:** Listed all files in `public/` — only `index.html`, `styles.css`, `app.js`, `dashboard-utils.js`, `favicon.ico`, `favicon.svg`, and `assets/*.svg` exist. No service worker (`navigator.serviceWorker.controller === null`) and no alternate JS/CSS bundle exists.

### Verified V2 Files on Disk

| File | Size (bytes) | Last Modified (Local) | SHA-256 | V2 Markers Confirmed |
| :--- | ---: | :--- | :--- | :--- |
| `public\index.html` | 47,874 | `2026-12-07T00:04:29+03:00` | `1f83dcf3e0fd34f7213937ee6fca75d847fdbc9adb2d67453d9204c1804dd36e` | `.v2-market-band` (L260), `.v2-workspace-grid` (L293), `.v2-ticket-rail` (L295) |
| `public\styles.css` | 75,817 | `2026-12-07T00:16:46+03:00` | `d4d4ea72c3d118ac104b6586af58a2fd2cf60b9ef71a75c44cd736d211816528` | `EXITIQ V2` section (L2784), `.v2-workspace-grid` (L2933), `.v2-tab-bar` (L3222) |
| `public\app.js` | 156,512 | `2026-12-07T00:12:55+03:00` | `957492e801bd8296536fc812e639221bccb03a16c1f4cefc32c734df006e9400` | `buildLiveOrderbookLadderHtml` (L1964), `.v2-exec-card` (L2854), `.v2-tab-btn` (L2919) |
| `public\dashboard-utils.js` | 16,335 | `2026-12-06T15:56:11+03:00` | `241386a578c8e6bcc0a5598476d5678055b406ccf537fe3d0bf319e474248bd5` | Utility helpers intact |

---

## 2. Running Server Process & Working Directory

- **Port 3000 Listener (`netstat -ano` & `Get-NetTCPConnection`):**
  - **Local Address:** `127.0.0.1:3000` (IPv4 only; no listener on `[::1]:3000`)
  - **PID:** `10440` (child of `tsx` PID `8300` ← `npm run mvp:start` PID `7584`)
  - **Executable:** `C:\Program Files\nodejs\node.exe`
  - **Command Line:** `"node" --require <PROJECT_ROOT>/node_modules/tsx/dist/preflight.cjs --import file:///<PROJECT_ROOT>/node_modules/tsx/dist/loader.mjs src/mvp/start-server.ts`
  - **Working Directory / Project Served:** `<PROJECT_ROOT>`
- **Static Asset Routing Verification (`src/mvp/server.ts`):**
  - `serveStaticAsset()` reads directly from `resolve(publicDir, ...)` via `readFileSync()` on every request (no in-memory static file caching).
  - `applySecurityHeaders()` sets `Cache-Control: no-store` on every HTTP response.
- **Both `http://127.0.0.1:3000/` and `http://localhost:3000/`** resolve to this exact server and return identical `47,874`-byte responses (`SHA-256: 1f83dcf3e0fd34f7...`).

---

## 3. Served HTTP Assets vs. Disk Files (Byte-for-Byte Audit)

Every asset served over HTTP matches the V2 file on disk **100% byte-for-byte**:

| URL | HTTP Status | Content-Type | Cache-Control | HTTP Bytes | Disk Bytes | Exact SHA-256 Match |
| :--- | :---: | :--- | :--- | ---: | ---: | :---: |
| `http://127.0.0.1:3000/` | `200` | `text/html; charset=utf-8` | `no-store` | 47,874 | 47,874 | **YES (`1f83dcf3...`)** |
| `http://127.0.0.1:3000/styles.css` | `200` | `text/css; charset=utf-8` | `no-store` | 75,817 | 75,817 | **YES (`d4d4ea72...`)** |
| `http://127.0.0.1:3000/app.js` | `200` | `application/javascript; charset=utf-8` | `no-store` | 156,512 | 156,512 | **YES (`957492e8...`)** |
| `http://127.0.0.1:3000/dashboard-utils.js` | `200` | `application/javascript; charset=utf-8` | `no-store` | 16,335 | 16,335 | **YES (`241386a5...`)** |

---

## 4. Root Cause of the Unchanged Dashboard

The server is **not** stale, there is **no** second project copy, and there is **no** HTTP/service-worker caching defect. The discrepancy has **three concrete causes** confirmed directly in the live DOM and screenshots:

1. **Primary Root Cause — Default Root URL (`http://127.0.0.1:3000/`) Still Opens the Unchanged `Overview` Page (`#view-overview`), Not the V2 Perps Workspace (`#view-perps`):**
   - On page load at `http://127.0.0.1:3000/` (without `?view=perps`), `public/index.html` and `public/app.js` display `#view-overview` (`activeNav: "Overview"`, top banner `"SIMULATED MOCK DATA ONLY"`).
   - The V2 redesign rebuilt **`#view-perps`** (the Perps Exit Live workspace) and softened the top navigation bar into underline tabs, but **did not redesign `#view-overview`** (nor `Spot Exit`, `Historical Research`, or `Learn & Understand`). Even the 3 quick-start buttons on `#view-overview` still carry the prior label `"Open in Perps Cockpit →"`.
   - Consequently, opening or refreshing `http://127.0.0.1:3000/` immediately presents an almost identical first screen, hiding the entire V2 workspace behind `class="view-section hidden"` until the user explicitly clicks **`Perps Exit (Live)`** or navigates to `http://127.0.0.1:3000/?view=perps`.

2. **Secondary Root Cause — SPA Tab State Is Not Persisted in the URL on Refresh:**
   - Clicking `Perps Exit (Live)` switches views purely in JS memory without updating `window.location` (no `?view=perps` or hash update).
   - If the owner had an already-open tab sitting on `Perps Exit (Live)` from before V2 and refreshed (`F5` / `Ctrl+R`), the browser reloaded `http://127.0.0.1:3000/` and **bounced them straight back to the unchanged `#view-overview` screen**. (And if the tab was not refreshed at all, the pre-V2 DOM remained in memory.)

3. **Design-Scope Perception Factor:**
   - Even after clicking into **`Perps Exit (Live)`**, V2 kept the same light alabaster/slate-teal color system (`#F6F7F9` / `#FFFFFF` / `#0F4C5C`), font stack, and card border style to preserve EXITIQ's brand identity. While the workspace geometry genuinely changed (2-tier Market Overview, `336px` + `980px` 2-column layout, Executive Assessment Masthead, and 5 analytical tabs), the visual palette remains intentionally close to prior versions rather than shifting to a dark-terminal aesthetic.

---

## 5. Corrective Action Taken

- **No server restart or code rewrite was performed**, because:
  1. PID `10440` is already serving the exact V2 files from `<PROJECT_ROOT>` with `Cache-Control: no-store` and 100% SHA-256 parity.
  2. Changing the default landing view (`Overview` → `Perps Exit (Live)`) or redesigning `#view-overview` is a product/UX behavior decision (and could affect existing UI tests expecting `Overview` / `SIMULATED MOCK DATA ONLY` at `/`) that should be explicitly approved by the owner first.
- **Immediate way to view the live V2 workspace right now:** Open `http://127.0.0.1:3000/?view=perps` (or hard-reload `http://127.0.0.1:3000/` and click **`Perps Exit (Live)`** in the top navigation bar).

---

## 6. Actual Browser Verification Results (Fresh Headless Chrome via CDP)

Verified with a brand-new empty Chrome profile, `Network.clearBrowserCache`, and `Network.setCacheDisabled({ cacheDisabled: true })` against `http://127.0.0.1:3000/`:

### Console & Network Health
- **Console Errors / Warnings:** `0` (`consoleLogs: []`)
- **Uncaught JS Exceptions:** `0` (`exceptions: []`)
- **Failed Network Requests:** `0` (`networkFailures: []`)
- **Network Responses (`12/12` HTTP `200`, all `fromDiskCache: false`, `cache-control: no-store`):**
  - `/`, `/styles.css` (`554` CSS rules loaded), `/favicon.svg`, `/assets/exit-iq-mark.svg`, `/app.js`, `/dashboard-utils.js`, `/api/assets`, `/api/assessments`, `/favicon.ico`, `/api/perps/markets`, `/api/perps/market/SOL`, `/api/perps/assessments`.

### Viewport & Live DOM Verification

| Capture / State | Viewport | Verified Live DOM & Layout Measurements |
| :--- | :---: | :--- |
| **Root URL (`http://127.0.0.1:3000/`)** | `1440 × 900` | `visibleViews: ["view-overview"]`, `activeNav: "Overview"`, `banner: "SIMULATED MOCK DATA ONLY"`, `scrollWidth: 1425 <= 1440`. Confirmed visually: shows unchanged Overview marketing hero + 3 quick-start cards (with underline top nav). |
| **Perps Workspace (after real DOM click on `#nav-perps`)** | `1440 × 900` | `visibleViews: ["view-perps"]`, `activeNav: "Perps Exit (Live)"`, `banner: "LIVE PHOENIX PERPS · READ-ONLY ORDER-BOOK INTELLIGENCE"`, `freshness: "LIVE · 0s ago · perp-api.phoenix.trade · Slot #478340606 · 21:54:04 UTC"`.<br>• `.v2-market-band`: `1332 × 160px`, all 5 metric columns rendered (`Live Mark Price · SOL`, `Top of Book & Spread`, `Visible Liquidity (Bids / Asks)`, `Latest Funding Rate`, `Phoenix Risk Params`).<br>• `.v2-workspace-grid`: computed `grid-template-columns: 336px 980px` (Left `.v2-ticket-rail` `336 × 653px`, Right `.v2-stage-col` `980 × 1794px`).<br>• `.v2-exec-card`: `"$100,000 Hypothetical LONG Exit Assessment"` with 4 KPIs (`+9.52 bps`, `$61.828`, `100.0%`, `48.7%`).<br>• **All 5 analytical tabs rendered:** `Exit Overview`, `Liquidity & Depth`, `Position Sensitivity`, `Stress Analysis`, `Resilience & Evidence`. |
| **Perps Workspace (true CDP mobile emulation)** | `390 × 844` (`mobile: true`, `2x`) | `innerWidth: 390`, `documentElement.scrollWidth: 390`, `body.scrollWidth: 390` — **zero horizontal page overflow**. Single-column `362px` stack (`workspaceGridColumns: "362px"`, `marketBandWidth: 362`, `ticketWidth: 362`, `stageWidth: 362`). Clean borders and full readability across all 5 stacked telemetry metrics. |

---

## 7. Remaining Issues & Recommended Next Decisions

1. **Default Landing Page Mismatch:** Visiting `http://127.0.0.1:3000/` still lands on the largely unchanged `Overview` marketing page (`SIMULATED MOCK DATA ONLY`) instead of the V2 Live Perps Workspace.
2. **No URL Sync on Tab Switch:** Clicking `Perps Exit (Live)` does not update the URL (`history.replaceState`), so pressing Refresh resets the user back to `Overview`.
3. **Other Views Untouched by V2:** `Overview` (including its `"Open in Perps Cockpit →"` button copy), `Spot Exit`, `Historical Research`, and `Learn & Understand` were not redesigned in V2.
4. **Minor Mobile Note:** On `390 × 844`, the page body has zero overflow (`scrollWidth: 390`), while `.primary-nav`, `.v2-tab-bar`, and the sensitivity chart scroll horizontally inside their own scroll containers by design.
