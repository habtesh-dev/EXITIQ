(() => {
  const UI = window.EXITIQ_UI;

  // Human-readable scenario presentation (never exposing raw snake_case keys as primary titles)
  const FRIENDLY_SCENARIOS = {
    calm_mixed_meta_routing: {
      title: "Mixed Market Routing (Typical)",
      description:
        "Small baseline checks often use public pools while larger exits may route to private RFQ market makers.",
    },
    pure_non_rfq_amm: {
      title: "Public AMM Pools Only",
      description:
        "All quotes stay on public automated market maker aggregators without private RFQ intervention.",
    },
    single_maker_rfq_concentrated: {
      title: "Single Private Market Maker (RFQ)",
      description:
        "Larger exits concentrate inside one private counterparty, illustrating single-maker dependency risk.",
    },
    high_churn_hybrid_stress: {
      title: "Stressed & Unstable Routing",
      description:
        "Frequent venue switches and mixed aggregator+RFQ hybrid routes trigger EXITIQ's quarantine filters.",
    },
  };

  const state = {
    assets: [],
    rejectedAssets: [],
    scenarios: {},
    selectedPairId: "jup_usdc",
    selectedScenario: "calm_mixed_meta_routing",
    activeView: "perps", // "perps" | "overview" | "assessment" | "historical" | "learn"
    activeAssessmentId: null,
    activeAssessment: null,
    historical02d: null,
    activeHistoricalArmIndex: 0,
    activeLevel: "all", // "all" | "level1" | "level2" | "level3"
    bracketFilter: "all",
    historyOpen: false,
    perpsMarkets: [],
    perpsMarketsLoaded: false,
    perpsMarketsStatus: "loading", // "loading" | "ready" | "unavailable"
    perpsMarketsRequestSeq: 0,
    perpsMarketsInFlightPromise: null,
    perpsSelectedSymbol: "SOL",
    perpsSelectedSide: "long",
    perpsSnapshot: null,
    perpsAssessment: null,
    perpsLastSubmittedSignature: null,
    perpsOrderbookMode: "ladder", // "ladder" | "bands"
    perpsChartMetric: "friction_bps", // "friction_bps" | "cost_usd" | "coverage_pct"
    perpsWorkbenchTab: "overview", // "overview" | "liquidity" | "sensitivity" | "stress" | "resilience"
    perpsBannerState: "perps-live", // "perps-live" | "perps-stale" | "perps-unavailable"
    perpsViewingSavedMeta: null, // { saved_id, saved_at_utc } when inspecting a saved snapshot
    perpsComparison: null, // { baseline, fresh, baselineLabel, freshLabel }
    marketsSearchQuery: "",
    marketsCategory: "all",
    marketsInspectedSymbol: "SOL",
    marketsInspectedSnapshot: null,
    savedPerpsList: [],
    savedSelectedIds: [],
    savedComparison: null,
    storageMode: "PENDING", // "PENDING" | "LOCAL_SQLITE_SNAPSHOTS" | "BROWSER_LOCAL_STORAGE_DEMO"
    perpsSaveInFlight: false,
  };

  const BROWSER_PERPS_STORAGE_KEY = "exitiq_browser_perps_snapshots_v1";
  const BROWSER_SPOT_STORAGE_KEY = "exitiq_browser_spot_assessments_v1";
  const MAX_BROWSER_SAVED_ITEMS = 50;
  const BROWSER_STORAGE_DISCLOSURE =
    "BROWSER LOCAL STORAGE · THIS DEVICE ONLY · NOT CLOUD STORAGE";

  function isBrowserStorageMode() {
    return state.storageMode === "BROWSER_LOCAL_STORAGE_DEMO";
  }

  function isLocalSqliteMode() {
    return state.storageMode === "LOCAL_SQLITE_SNAPSHOTS";
  }

  function applyStorageModeFromServer(storageMode) {
    if (storageMode === "BROWSER_LOCAL_STORAGE_DEMO") {
      state.storageMode = "BROWSER_LOCAL_STORAGE_DEMO";
      syncStorageDisclosures();
    } else if (storageMode === "LOCAL_SQLITE_SNAPSHOTS") {
      state.storageMode = "LOCAL_SQLITE_SNAPSHOTS";
      syncStorageDisclosures();
    }
  }

  function getStorageMode() {
    return state.storageMode;
  }

  function tryReadBrowserStorageArray(key) {
    let raw;
    try {
      raw = window.localStorage.getItem(key);
    } catch (err) {
      return { ok: false, items: [], error: err };
    }
    if (!raw) return { ok: true, items: [] };
    try {
      const parsed = JSON.parse(raw);
      return { ok: true, items: Array.isArray(parsed) ? parsed : [] };
    } catch {
      return { ok: true, items: [] };
    }
  }

  function readBrowserStorageArray(key) {
    return tryReadBrowserStorageArray(key).items;
  }

  function writeBrowserStorageArray(key, items) {
    try {
      window.localStorage.setItem(
        key,
        JSON.stringify(items.slice(0, MAX_BROWSER_SAVED_ITEMS)),
      );
      return true;
    } catch {
      return false;
    }
  }

  const VALID_BROWSER_COLLATERAL_INPUT_MODES = new Set([
    "explicit_collateral",
    "leverage",
    "default_1x",
  ]);
  const VALID_BROWSER_FRESHNESS_STATUSES = new Set([
    "live",
    "stale",
    "unavailable",
  ]);

  function isPlainBrowserRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function isFiniteBrowserNumber(value) {
    return typeof value === "number" && Number.isFinite(value);
  }

  function isNullableFiniteBrowserNumber(value) {
    return value === null || isFiniteBrowserNumber(value);
  }

  function isNonEmptyBrowserString(value) {
    return typeof value === "string" && value.trim().length > 0;
  }

  function isNonNegativeSafeBrowserInt(value) {
    return (
      typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    );
  }

  /**
   * Defensive structural validator for Perps assessments stored in browser
   * `localStorage` (mirrors M2-A's `isValidStoredPerpsAssessment()`, including
   * A-01 nested checks and A-05 `position.closing_action`, while keeping newer
   * v1.1/M1-B/M1-C/M2-A fields optional for historical v1.0 compatibility).
   */
  function isValidBrowserPerpsAssessment(value) {
    if (!isPlainBrowserRecord(value)) return false;
    if (value.assessment_kind !== "PERPS_EXIT_INTELLIGENCE") return false;
    if (value.source !== "PHOENIX_PERPS_PUBLIC_REST_API") return false;
    if (value.read_only !== true) return false;
    if (
      value.schema_version !== undefined &&
      !isNonEmptyBrowserString(value.schema_version)
    ) {
      return false;
    }

    const mc = value.market_context;
    if (!isPlainBrowserRecord(mc)) return false;
    if (!isNonEmptyBrowserString(mc.symbol)) return false;
    if (
      mc.mark_price !== null &&
      !(isFiniteBrowserNumber(mc.mark_price) && mc.mark_price > 0)
    ) {
      return false;
    }
    if (!isNonNegativeSafeBrowserInt(mc.orderbook_slot)) return false;
    if (
      mc.mark_price_slot !== null &&
      !isNonNegativeSafeBrowserInt(mc.mark_price_slot)
    ) {
      return false;
    }
    if (!isNullableFiniteBrowserNumber(mc.best_bid)) return false;
    if (!isNullableFiniteBrowserNumber(mc.best_ask)) return false;
    if (!isNullableFiniteBrowserNumber(mc.mid_price)) return false;
    if (!isNullableFiniteBrowserNumber(mc.spread_bps)) return false;

    const mkt = value.market;
    if (!isPlainBrowserRecord(mkt)) return false;
    if (!isNonEmptyBrowserString(mkt.symbol)) return false;
    if (typeof mkt.name !== "string") return false;

    const disc = value.disclaimers;
    if (!isPlainBrowserRecord(disc)) return false;
    if (typeof disc.execution !== "string") return false;
    if (typeof disc.margin !== "string") return false;
    if (typeof disc.stress !== "string") return false;

    const pos = value.position;
    if (!isPlainBrowserRecord(pos)) return false;
    if (pos.side !== "long" && pos.side !== "short") return false;
    if (
      pos.closing_action !== "SELL_INTO_BIDS" &&
      pos.closing_action !== "BUY_FROM_ASKS"
    ) {
      return false;
    }
    if (!(isFiniteBrowserNumber(pos.notional_usd) && pos.notional_usd > 0)) {
      return false;
    }
    if (
      pos.base_size !== null &&
      !(isFiniteBrowserNumber(pos.base_size) && pos.base_size >= 0)
    ) {
      return false;
    }
    if (!(isFiniteBrowserNumber(pos.collateral_usd) && pos.collateral_usd >= 0)) {
      return false;
    }
    if (
      pos.implied_leverage !== null &&
      !(isFiniteBrowserNumber(pos.implied_leverage) && pos.implied_leverage > 0)
    ) {
      return false;
    }
    if (
      pos.collateral_input_mode !== undefined &&
      (typeof pos.collateral_input_mode !== "string" ||
        !VALID_BROWSER_COLLATERAL_INPUT_MODES.has(pos.collateral_input_mode))
    ) {
      return false;
    }

    const est = value.exit_execution_estimate;
    if (!isPlainBrowserRecord(est)) return false;
    if (!isNullableFiniteBrowserNumber(est.coverage_pct)) return false;
    if (typeof est.sufficient_visible_depth !== "boolean") return false;
    if (!isNullableFiniteBrowserNumber(est.vwap_close_price)) return false;
    if (!isNullableFiniteBrowserNumber(est.total_estimated_exit_friction_bps)) {
      return false;
    }
    if (!isNullableFiniteBrowserNumber(est.total_estimated_exit_friction_usd)) {
      return false;
    }

    const conc = value.orderbook_concentration;
    if (!isPlainBrowserRecord(conc)) return false;
    if (conc.closing_side !== "bids" && conc.closing_side !== "asks") {
      return false;
    }
    if (!isNonEmptyBrowserString(conc.classification)) return false;
    if (!isNonNegativeSafeBrowserInt(conc.visible_levels_count)) return false;
    if (!isNullableFiniteBrowserNumber(conc.top_1_level_share_pct)) return false;
    if (!isNullableFiniteBrowserNumber(conc.top_3_levels_share_pct)) return false;
    if (!isNullableFiniteBrowserNumber(conc.top_5_levels_share_pct)) return false;
    if (
      conc.total_visible_closing_depth_usd !== undefined &&
      !isNullableFiniteBrowserNumber(conc.total_visible_closing_depth_usd)
    ) {
      return false;
    }

    const ra = value.resilience_assessment;
    if (!isPlainBrowserRecord(ra)) return false;
    if (!isNonEmptyBrowserString(ra.overall_liquidity_verdict)) return false;
    if (typeof ra.plain_language_summary !== "string") return false;
    if (!Array.isArray(ra.dimensions)) return false;
    for (const dim of ra.dimensions) {
      if (
        !isPlainBrowserRecord(dim) ||
        !isNonEmptyBrowserString(dim.key) ||
        !isNonEmptyBrowserString(dim.label) ||
        !isNonEmptyBrowserString(dim.status) ||
        typeof dim.headline_value !== "string" ||
        typeof dim.explanation !== "string"
      ) {
        return false;
      }
    }
    if (!Array.isArray(ra.main_risks)) return false;
    for (const risk of ra.main_risks) {
      if (typeof risk !== "string") return false;
    }

    const df = value.data_freshness;
    if (!isPlainBrowserRecord(df)) return false;
    if (!isNonEmptyBrowserString(df.fetched_at_utc)) return false;
    if (!(isFiniteBrowserNumber(df.age_seconds) && df.age_seconds >= 0)) {
      return false;
    }
    if (
      typeof df.freshness_status !== "string" ||
      !VALID_BROWSER_FRESHNESS_STATUSES.has(df.freshness_status)
    ) {
      return false;
    }
    if (typeof df.from_cache !== "boolean") return false;
    if (
      df.slot_skew !== undefined &&
      df.slot_skew !== null &&
      !isNonNegativeSafeBrowserInt(df.slot_skew)
    ) {
      return false;
    }
    if (
      df.mixed_feed_freshness !== undefined &&
      typeof df.mixed_feed_freshness !== "boolean"
    ) {
      return false;
    }
    if (
      df.slot_skew_warning !== undefined &&
      df.slot_skew_warning !== null &&
      typeof df.slot_skew_warning !== "string"
    ) {
      return false;
    }

    if (!Array.isArray(value.depth_ladder)) return false;
    for (const band of value.depth_ladder) {
      if (
        !isPlainBrowserRecord(band) ||
        typeof band.band_label !== "string" ||
        !isNullableFiniteBrowserNumber(band.covers_position_pct) ||
        !isNullableFiniteBrowserNumber(band.notional_usd) ||
        !isNonNegativeSafeBrowserInt(band.levels_count)
      ) {
        return false;
      }
    }

    if (!Array.isArray(value.size_sensitivity_curve)) return false;
    for (const pt of value.size_sensitivity_curve) {
      if (
        !isPlainBrowserRecord(pt) ||
        !isFiniteBrowserNumber(pt.multiplier) ||
        typeof pt.multiplier_label !== "string" ||
        !isFiniteBrowserNumber(pt.notional_usd) ||
        !isNullableFiniteBrowserNumber(pt.coverage_pct) ||
        !isNullableFiniteBrowserNumber(pt.vwap_close_price) ||
        !isNullableFiniteBrowserNumber(pt.total_estimated_exit_friction_bps) ||
        !isNullableFiniteBrowserNumber(pt.total_estimated_exit_friction_usd) ||
        typeof pt.sufficient_visible_depth !== "boolean"
      ) {
        return false;
      }
    }

    if (!Array.isArray(value.stress_scenarios)) return false;
    for (const scenario of value.stress_scenarios) {
      if (!isPlainBrowserRecord(scenario)) return false;
      if (typeof scenario.label !== "string") return false;
      const assumptions = scenario.assumptions;
      if (
        !isPlainBrowserRecord(assumptions) ||
        !isFiniteBrowserNumber(assumptions.adverse_price_move_pct) ||
        !isFiniteBrowserNumber(assumptions.book_depth_haircut_pct)
      ) {
        return false;
      }
      const mm = scenario.illustrative_maintenance_margin;
      if (
        !isPlainBrowserRecord(mm) ||
        typeof mm.status !== "string" ||
        !isNullableFiniteBrowserNumber(mm.estimated_buffer_above_maintenance_usd)
      ) {
        return false;
      }
    }

    return true;
  }

  function isValidBrowserPerpsRecord(record) {
    if (!isPlainBrowserRecord(record)) return false;
    if (!isNonEmptyBrowserString(record.saved_id)) return false;
    if (!isNonEmptyBrowserString(record.saved_at_utc)) return false;
    return isValidBrowserPerpsAssessment(record.assessment);
  }

  function readValidBrowserPerpsRecords() {
    const rawItems = readBrowserStorageArray(BROWSER_PERPS_STORAGE_KEY);
    return rawItems.filter(isValidBrowserPerpsRecord);
  }

  function buildBrowserPerpsSummary(rec) {
    const a = rec.assessment;
    return {
      saved_id: rec.saved_id,
      saved_at_utc: rec.saved_at_utc,
      storage_mode: "BROWSER_LOCAL_STORAGE_DEMO",
      symbol: a.market_context.symbol,
      side: a.position.side,
      notional_usd: a.position.notional_usd,
      leverage: a.position.implied_leverage,
      mark_price: a.market_context.mark_price,
      orderbook_slot: a.market_context.orderbook_slot,
      freshness_status: a.data_freshness.freshness_status,
      coverage_pct: a.exit_execution_estimate.coverage_pct,
      total_friction_bps:
        a.exit_execution_estimate.total_estimated_exit_friction_bps,
      total_friction_usd:
        a.exit_execution_estimate.total_estimated_exit_friction_usd,
      spread_bps: a.market_context.spread_bps,
      top_3_share_pct: a.orderbook_concentration.top_3_levels_share_pct,
      overall_verdict: a.resilience_assessment.overall_liquidity_verdict,
    };
  }

  function cloneAssessmentSnapshot(assessment) {
    if (typeof structuredClone === "function") {
      return structuredClone(assessment);
    }
    return JSON.parse(JSON.stringify(assessment));
  }

  function saveBrowserPerpsSnapshot(assessment, savedMeta) {
    if (!isValidBrowserPerpsAssessment(assessment)) {
      return null;
    }
    const readRes = tryReadBrowserStorageArray(BROWSER_PERPS_STORAGE_KEY);
    if (!readRes.ok) {
      return null;
    }
    const existing = readRes.items.filter(isValidBrowserPerpsRecord);
    const savedId =
      (isNonEmptyBrowserString(savedMeta?.saved_id)
        ? savedMeta.saved_id.trim()
        : null) ||
      (isNonEmptyBrowserString(assessment.assessment_id)
        ? assessment.assessment_id.trim()
        : null) ||
      (window.crypto && typeof window.crypto.randomUUID === "function"
        ? window.crypto.randomUUID()
        : `browser-${Date.now()}`);
    const savedAtUtc =
      (isNonEmptyBrowserString(savedMeta?.saved_at_utc)
        ? savedMeta.saved_at_utc.trim()
        : null) || new Date().toISOString();
    const record = {
      saved_id: savedId,
      saved_at_utc: savedAtUtc,
      storage_mode: "BROWSER_LOCAL_STORAGE_DEMO",
      is_saved_snapshot: true,
      assessment: cloneAssessmentSnapshot(assessment),
    };
    const next = [
      record,
      ...existing.filter((item) => item.saved_id !== savedId),
    ].slice(0, MAX_BROWSER_SAVED_ITEMS);
    const wrote = writeBrowserStorageArray(BROWSER_PERPS_STORAGE_KEY, next);
    if (!wrote) {
      return null;
    }
    return record;
  }

  function getBrowserPerpsRecordById(savedId) {
    const records = readValidBrowserPerpsRecords();
    return records.find((r) => r.saved_id === savedId) || null;
  }

  function buildBrowserSpotSummary(a) {
    return {
      assessment_id: a.assessment_id,
      created_at_utc: a.assessment_timestamp_utc,
      data_source_mode: a.data_source_mode,
      pair_id: a.pair.pair_id,
      input_symbol: a.pair.input_symbol,
      output_symbol: a.pair.output_symbol,
      target_size_human: a.position.target_size_human,
      target_size_base_units: a.position.target_size_base_units,
      approx_target_notional_usdc: a.position.approx_target_notional_usdc,
      scenario_profile: a.scenario_profile,
      evidence_level: a.evidence_quality.evidence_level,
      primary_display_stratum: a.sensitivity_measurement.primary_display_stratum,
      primary_display_median_bps:
        a.sensitivity_measurement.primary_display_median_bps,
    };
  }

  function saveBrowserSpotAssessment(assessment) {
    const existing = readBrowserStorageArray(BROWSER_SPOT_STORAGE_KEY);
    const next = [
      assessment,
      ...existing.filter(
        (item) => item && item.assessment_id !== assessment.assessment_id,
      ),
    ].slice(0, MAX_BROWSER_SAVED_ITEMS);
    writeBrowserStorageArray(BROWSER_SPOT_STORAGE_KEY, next);
  }

  function getBrowserSpotAssessmentById(assessmentId) {
    const records = readBrowserStorageArray(BROWSER_SPOT_STORAGE_KEY);
    return records.find((r) => r && r.assessment_id === assessmentId) || null;
  }

  function syncStorageDisclosures() {
    if (el.savedStorageNotice) {
      if (isBrowserStorageMode()) {
        el.savedStorageNotice.innerHTML = `
          <span class="badge badge-historical">${esc(BROWSER_STORAGE_DISCLOSURE)}</span>
          <span>
            Hosted serverless demo mode: saved assessments are stored in this browser's <code>localStorage</code> on this device only (bounded FIFO cap: ${MAX_BROWSER_SAVED_ITEMS} snapshots).
            They are point-in-time records — <strong>not</strong> cloud storage, <strong>not</strong> shared across devices, and <strong>not</strong> continuously monitored.
          </span>
        `;
      } else if (isLocalSqliteMode()) {
        el.savedStorageNotice.innerHTML = `
          <span class="badge badge-historical">LOCAL SQLITE SNAPSHOTS</span>
          <span>
            Saved assessments are stored locally in <code>data/mvp/exitiq_mvp.sqlite</code> on this machine (bounded FIFO cap: 250 rows).
            They are point-in-time records — <strong>not</strong> cloud account storage and <strong>not</strong> continuously monitored.
          </span>
        `;
      } else {
        el.savedStorageNotice.innerHTML = `
          <span class="badge badge-historical">CHECKING STORAGE MODE</span>
          <span>
            Saved assessments are point-in-time local records — <strong>not</strong> cloud account storage and <strong>not</strong> continuously monitored.
          </span>
        `;
      }
    }
    if (el.historyStorageCaption) {
      el.historyStorageCaption.textContent = isBrowserStorageMode()
        ? `${BROWSER_STORAGE_DISCLOSURE} — simulated records stored in this browser only.`
        : isLocalSqliteMode()
          ? "Stored locally in bounded SQLite history (read-only simulated records)."
          : "Point-in-time saved simulated records (this device only — not cloud storage).";
    }
    const perpsSaveBtn = document.getElementById("perps-save-btn");
    if (perpsSaveBtn) {
      perpsSaveBtn.title = isBrowserStorageMode()
        ? `Save this validated snapshot (${BROWSER_STORAGE_DISCLOSURE})`
        : isLocalSqliteMode()
          ? "Save this validated snapshot to local SQLite history"
          : "Save this validated point-in-time snapshot locally";
    }
    if (state.activeView === "saved") {
      syncTopModeBanner("saved");
    }
  }

  const VALID_VIEWS = new Set([
    "perps",
    "markets",
    "saved",
    "overview",
    "assessment",
    "historical",
    "learn",
  ]);
  const VALID_PERPS_TABS = new Set([
    "overview",
    "liquidity",
    "sensitivity",
    "stress",
    "resilience",
  ]);
  let activePerpsTabSwitcher = null;

  function parseRouteFromUrl() {
    const params = new URLSearchParams(window.location.search);
    let rawView = (params.get("view") || "").trim().toLowerCase();
    if (rawView === "spot") rawView = "assessment";
    const view = VALID_VIEWS.has(rawView) ? rawView : "perps";
    const rawTab = (params.get("tab") || "").trim().toLowerCase();
    const tab = VALID_PERPS_TABS.has(rawTab) ? rawTab : "overview";
    return { view, tab };
  }

  function buildRouteUrl(viewName, tabName) {
    const safeView = VALID_VIEWS.has(viewName) ? viewName : "perps";
    const safeTab = VALID_PERPS_TABS.has(tabName) ? tabName : "overview";
    if (safeView === "perps") {
      return safeTab === "overview"
        ? "/"
        : `/?view=perps&tab=${encodeURIComponent(safeTab)}`;
    }
    return `/?view=${encodeURIComponent(safeView)}`;
  }

  function syncBrowserHistory(viewName, tabName, historyMode = "push") {
    if (historyMode === "none" || !window.history) return;
    const nextUrl = buildRouteUrl(viewName, tabName);
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    const routeState = { view: viewName, tab: tabName };
    if (historyMode === "replace") {
      window.history.replaceState(routeState, "", nextUrl);
    } else if (nextUrl !== currentUrl) {
      window.history.pushState(routeState, "", nextUrl);
    }
  }

  const el = {
    topModeBanner: document.getElementById("top-mode-banner"),
    topModeBannerTitle: document.getElementById("top-mode-banner-title"),
    topModeBannerDetail: document.getElementById("top-mode-banner-detail"),
    topModeBadge: document.getElementById("top-mode-badge"),
    topLivePill: document.getElementById("top-live-pill"),
    globalErrorBanner: document.getElementById("global-error-banner"),

    brandHomeBtn: document.getElementById("brand-home-btn"),
    navTabs: Array.from(document.querySelectorAll(".nav-tab")),
    views: {
      overview: document.getElementById("view-overview"),
      perps: document.getElementById("view-perps"),
      markets: document.getElementById("view-markets"),
      saved: document.getElementById("view-saved"),
      assessment: document.getElementById("view-assessment"),
      historical: document.getElementById("view-historical"),
      learn: document.getElementById("view-learn"),
    },

    navSavedCount: document.getElementById("nav-saved-count"),
    perpsBarSavedCount: document.getElementById("perps-bar-saved-count"),
    perpsOpenMarketsBtn: document.getElementById("perps-open-markets-btn"),
    perpsOpenSavedBtn: document.getElementById("perps-open-saved-btn"),
    perpsFocusBuilderBtn: document.getElementById("perps-focus-builder-btn"),
    perpsQuickSearchBtn: document.getElementById("perps-quick-search-btn"),
    perpsPreviewSide: document.getElementById("perps-preview-side"),
    perpsComparisonSlot: document.getElementById("perps-comparison-slot"),

    marketsSearchInput: document.getElementById("markets-search-input"),
    marketsCategoryPills: document.getElementById("markets-category-pills"),
    marketsCountMeta: document.getElementById("markets-count-meta"),
    marketsTableBody: document.getElementById("markets-table-body"),
    marketsInspectorBody: document.getElementById("markets-inspector-body"),
    marketsRefreshBtn: document.getElementById("markets-refresh-btn"),

    savedSymbolFilter: document.getElementById("saved-symbol-filter"),
    savedStorageNotice: document.getElementById("saved-storage-notice"),
    savedListCount: document.getElementById("saved-list-count"),
    savedCompareSelectedBtn: document.getElementById("saved-compare-selected-btn"),
    savedRefreshBtn: document.getElementById("saved-refresh-btn"),
    savedNewAssessmentBtn: document.getElementById("saved-new-assessment-btn"),
    savedOpenHistoricalBtn: document.getElementById("saved-open-historical-btn"),
    savedOpenSpotBtn: document.getElementById("saved-open-spot-btn"),
    savedAssessmentsContainer: document.getElementById("saved-assessments-container"),
    savedComparisonSlot: document.getElementById("saved-comparison-slot"),

    ctaOpenPerps: document.getElementById("cta-open-perps"),
    ctaStartAssessment: document.getElementById("cta-start-assessment"),
    ctaOpenHistorical: document.getElementById("cta-open-historical"),
    ctaOpenLearn: document.getElementById("cta-open-learn"),
    overviewActiveMarketsCount: document.getElementById("overview-active-markets-count"),
    overviewHistoricalLink: document.getElementById("overview-historical-link"),
    learnToAssessmentBtn: document.getElementById("learn-to-assessment-btn"),

    perpsRefreshBtn: document.getElementById("perps-refresh-btn"),
    perpsMarketFreshnessMeta: document.getElementById("perps-market-freshness-meta"),
    perpsMarketBar: document.getElementById("perps-market-bar"),
    perpsForm: document.getElementById("perps-form"),
    perpsMarketSelect: document.getElementById("perps-market-select"),
    perpsSideLong: document.getElementById("perps-side-long"),
    perpsSideShort: document.getElementById("perps-side-short"),
    perpsNotionalInput: document.getElementById("perps-notional-input"),
    perpsPreviewBase: document.getElementById("perps-preview-base"),
    perpsPositionPreview: document.getElementById("perps-position-preview"),
    perpsEntryInput: document.getElementById("perps-entry-input"),
    perpsLeverageLabel: document.getElementById("perps-leverage-label"),
    perpsLeverageInput: document.getElementById("perps-leverage-input"),
    perpsCollateralInput: document.getElementById("perps-collateral-input"),
    perpsFormError: document.getElementById("perps-form-error"),
    perpsRunBtn: document.getElementById("perps-run-btn"),
    perpsStaleNotice: document.getElementById("perps-stale-notice"),
    perpsResultsView: document.getElementById("perps-results-view"),
    perpsOrderbookBody: document.getElementById("perps-orderbook-body"),
    perpsObTabLadder: document.getElementById("perps-ob-tab-ladder"),
    perpsObTabBands: document.getElementById("perps-ob-tab-bands"),
    perpsWorkbenchView: document.getElementById("perps-workbench-view"),

    toggleHistoryBtn: document.getElementById("toggle-history-btn"),
    closeHistoryBtn: document.getElementById("close-history-btn"),
    historyDrawer: document.getElementById("history-drawer"),
    historyStorageCaption: document.getElementById("history-storage-caption"),
    historyCount: document.getElementById("history-count"),
    historyPairFilter: document.getElementById("history-pair-filter"),
    historyList: document.getElementById("history-list"),

    assetCards: document.getElementById("asset-cards"),
    customMintInput: document.getElementById("custom-mint-input"),
    selectedSymbolLabel: document.getElementById("selected-symbol-label"),
    positionSizeInput: document.getElementById("position-size-input"),
    presetButtons: document.getElementById("preset-buttons"),
    notionalPreview: document.getElementById("notional-preview-value"),
    scenarioCards: document.getElementById("scenario-cards"),
    scenarioSelect: document.getElementById("scenario-select"),
    scenarioHelp: document.getElementById("scenario-help"),
    sweepsInput: document.getElementById("sweeps-input"),
    sweepsSummaryVal: document.getElementById("sweeps-summary-val"),
    form: document.getElementById("assessment-form"),
    formError: document.getElementById("form-error"),
    runBtn: document.getElementById("run-btn"),
    rejectedNote: document.getElementById("rejected-assets-note"),

    emptyState: document.getElementById("empty-state"),
    assessmentView: document.getElementById("assessment-view"),
    historical02dView: document.getElementById("historical-02d-view"),
  };

  const esc = UI.esc;
  const fmtBps = UI.fmtBps;
  const shortAddr = UI.shortAddr;

  function bpsClass(v) {
    if (v === null || v === undefined) return "neutral";
    const n = Number(v);
    if (n < 0) return "neg";
    if (n > 0) return "pos";
    return "neutral";
  }

  function evidenceBadgeClass(level) {
    if (level === "Limited evidence") return "badge-limited";
    if (level === "Exploratory evidence") return "badge-exploratory";
    return "badge-insufficient";
  }

  function friendlyScenarioTitle(key) {
    if (FRIENDLY_SCENARIOS[key]) return FRIENDLY_SCENARIOS[key].title;
    if (state.scenarios[key] && state.scenarios[key].label) {
      return state.scenarios[key].label;
    }
    return key;
  }

  function syncTopModeBanner(mode) {
    const isHist = mode === "historical" || mode === "historical02d";
    const isPerpsLive = mode === "perps-live";
    const isPerpsStale = mode === "perps-stale";
    const isPerpsUnavailable = mode === "perps-unavailable";
    const isOverview = mode === "overview";
    const isSaved = mode === "saved";

    if (el.topModeBanner) {
      el.topModeBanner.classList.toggle("mode-historical", isHist || isSaved);
      el.topModeBanner.classList.toggle("mode-live-perps", isPerpsLive || isOverview);
      el.topModeBanner.classList.toggle("mode-unavailable", isPerpsUnavailable);
      el.topModeBanner.classList.toggle(
        "mode-simulated",
        !isHist && !isSaved && !isPerpsLive && !isOverview && !isPerpsUnavailable,
      );
    }

    if (el.topModeBannerTitle) {
      if (isPerpsLive) {
        el.topModeBannerTitle.textContent =
          "LIVE PHOENIX PERPS · READ-ONLY ORDER-BOOK INTELLIGENCE";
      } else if (isSaved) {
        el.topModeBannerTitle.textContent = isBrowserStorageMode()
          ? BROWSER_STORAGE_DISCLOSURE
          : isLocalSqliteMode()
            ? "LOCAL SQLITE SNAPSHOTS · SAVED EXIT ASSESSMENTS"
            : "SAVED EXIT SNAPSHOTS · POINT-IN-TIME HISTORY";
      } else if (isOverview) {
        el.topModeBannerTitle.textContent =
          "EXITIQ · INDEPENDENT SOLANA EXIT INTELLIGENCE";
      } else if (isPerpsStale) {
        el.topModeBannerTitle.textContent =
          "PHOENIX PERPS · SERVING STALE CACHED SNAPSHOT";
      } else if (isPerpsUnavailable) {
        el.topModeBannerTitle.textContent =
          "PHOENIX PERPS · UPSTREAM DATA UNAVAILABLE";
      } else if (isHist) {
        el.topModeBannerTitle.textContent =
          "HISTORICAL EXPERIMENT ARCHIVE (2026-12-05 UTC)";
      } else {
        el.topModeBannerTitle.textContent = "SIMULATED MOCK DATA ONLY";
      }
    }

    if (el.topModeBannerDetail) {
      if (isPerpsLive) {
        el.topModeBannerDetail.textContent =
          "Live read-only Phoenix Perpetuals API (perp-api.phoenix.trade) · Hypothetical position estimates only · No wallet or trade execution";
      } else if (isSaved) {
        el.topModeBannerDetail.textContent = isBrowserStorageMode()
          ? "Point-in-time snapshots stored in this browser's localStorage only · Not cloud storage · Compare on demand, not continuous monitoring"
          : isLocalSqliteMode()
            ? "Point-in-time assessments saved locally in SQLite · Compare with a fresh live Phoenix reassessment on demand · Not continuous monitoring"
            : "Point-in-time saved snapshots · Not cloud storage · Compare with a fresh live Phoenix reassessment on demand";
      } else if (isOverview) {
        el.topModeBannerDetail.textContent =
          "Primary Live Phoenix Perps workspace · Secondary offline Spot simulator & audited Spike 02D archive · Read-only, zero execution";
      } else if (isPerpsStale) {
        el.topModeBannerDetail.textContent =
          "Upstream Phoenix refresh failed; showing last validated cached snapshot with explicit staleness notice · Read-only";
      } else if (isPerpsUnavailable) {
        el.topModeBannerDetail.textContent =
          "Unable to reach live Phoenix Perpetuals API and no cached snapshot is available · Spot & Historical tabs remain operational";
      } else if (isHist) {
        el.topModeBannerDetail.textContent =
          "Audited past Technical Spike 02D observations (JUP & RAY) · Not simulated and not current live market quotes · Read-only";
      } else {
        el.topModeBannerDetail.textContent =
          "Offline deterministic simulation · No live market quotes · Read-only, no wallet or trade execution";
      }
    }

    if (el.topModeBadge) {
      el.topModeBadge.classList.toggle("pill-historical", isHist || isSaved);
      el.topModeBadge.classList.toggle("pill-live-perps", isPerpsLive || isOverview);
      el.topModeBadge.classList.toggle("pill-unavailable", isPerpsUnavailable);
      el.topModeBadge.classList.toggle(
        "pill-simulated",
        !isHist && !isSaved && !isPerpsLive && !isOverview && !isPerpsUnavailable,
      );
      if (isPerpsLive) {
        el.topModeBadge.textContent = "LIVE PHOENIX";
      } else if (isSaved) {
        el.topModeBadge.textContent = "SAVED SNAPSHOTS";
      } else if (isOverview) {
        el.topModeBadge.textContent = "READ-ONLY";
      } else if (isPerpsStale) {
        el.topModeBadge.textContent = "STALE CACHE";
      } else if (isPerpsUnavailable) {
        el.topModeBadge.textContent = "UNAVAILABLE";
      } else if (isHist) {
        el.topModeBadge.textContent = "HISTORICAL ARCHIVE";
      } else {
        el.topModeBadge.textContent = "SIMULATED MODE";
      }
    }

    if (el.topLivePill) {
      el.topLivePill.classList.toggle("pill-live-perps", isPerpsLive || isOverview);
      el.topLivePill.classList.toggle("pill-historical", isSaved);
      el.topLivePill.classList.toggle("pill-unavailable", isPerpsUnavailable);
      el.topLivePill.classList.toggle("pill-simulated", isPerpsStale);
      el.topLivePill.classList.toggle(
        "pill-neutral",
        !isPerpsLive && !isOverview && !isSaved && !isPerpsStale && !isPerpsUnavailable,
      );
      if (isPerpsLive) {
        el.topLivePill.textContent = "PHOENIX API: LIVE (READ-ONLY)";
      } else if (isSaved) {
        el.topLivePill.textContent = isBrowserStorageMode()
          ? "BROWSER LOCAL STORAGE · THIS DEVICE ONLY"
          : isLocalSqliteMode()
            ? "LOCAL SQLITE · POINT-IN-TIME"
            : "SAVED · POINT-IN-TIME";
      } else if (isOverview) {
        el.topLivePill.textContent = "LIVE PHOENIX + ARCHIVE";
      } else if (isPerpsStale) {
        el.topLivePill.textContent = "PHOENIX API: STALE CACHE";
      } else if (isPerpsUnavailable) {
        el.topLivePill.textContent = "PHOENIX API: UNAVAILABLE";
      } else if (isHist) {
        el.topLivePill.textContent = "HISTORICAL ARCHIVE: READ-ONLY";
      } else {
        el.topLivePill.textContent = "LIVE MARKET DATA: DISABLED (v0.1)";
      }
    }

    if (isPerpsLive || isPerpsStale || isPerpsUnavailable) {
      document.title =
        "EXITIQ — Live Perpetual Position Exit Intelligence (Phoenix Read-Only)";
    } else if (isSaved) {
      document.title = isBrowserStorageMode()
        ? "EXITIQ — Saved Assessments & Change Detection (Browser Local Storage)"
        : isLocalSqliteMode()
          ? "EXITIQ — Saved Assessments & Change Detection (Local SQLite)"
          : "EXITIQ — Saved Assessments & Change Detection";
    } else if (isOverview) {
      document.title =
        "EXITIQ — Independent Solana Exit Intelligence (Overview)";
    } else if (isHist) {
      document.title =
        "EXITIQ — Historical Research Archive · Spike 02D (Not Live)";
    } else {
      document.title =
        "EXITIQ — Independent Exit Intelligence (Simulated Mode)";
    }
  }

  function showGlobalError(message, onRetry) {
    if (!el.globalErrorBanner) return;
    el.globalErrorBanner.innerHTML = `
      <div class="error-retry-row">
        <span>${esc(message)}</span>
        ${onRetry ? `<button type="button" id="global-error-retry-btn" class="btn btn-secondary">Retry</button>` : ""}
      </div>
    `;
    el.globalErrorBanner.classList.remove("hidden");
    if (onRetry) {
      const btn = document.getElementById("global-error-retry-btn");
      if (btn) btn.addEventListener("click", onRetry);
    }
  }

  function clearGlobalError() {
    if (!el.globalErrorBanner) return;
    el.globalErrorBanner.classList.add("hidden");
    el.globalErrorBanner.innerHTML = "";
  }

  async function safeParseJson(resp) {
    try {
      return await resp.json();
    } catch {
      return null;
    }
  }

  function formatApiError(resp, data, fallback) {
    if (resp && resp.status === 429) {
      const retry =
        (data && data.retry_after_seconds) ||
        resp.headers.get("Retry-After") ||
        "a few";
      return `Rate limit reached (HTTP 429). Please retry in ${retry}s.`;
    }
    if (data && Array.isArray(data.issues) && data.issues.length > 0) {
      return data.issues
        .map((i) => `${i.path || "request"}: ${i.message}`)
        .join(" | ");
    }
    if (data && typeof data.error === "string" && data.error.length > 0) {
      return data.error;
    }
    return resp ? `${fallback} (HTTP ${resp.status})` : fallback;
  }

  function setHistoryDrawerOpen(open) {
    state.historyOpen = open;
    if (el.historyDrawer) {
      el.historyDrawer.classList.toggle("hidden", !open);
    }
    if (el.toggleHistoryBtn) {
      el.toggleHistoryBtn.setAttribute("aria-expanded", String(open));
    }
  }

  async function switchView(viewName, opts = {}) {
    const targetView = VALID_VIEWS.has(viewName) ? viewName : "perps";
    state.activeView = targetView;
    const historyMode = opts.historyMode ?? "push";

    if (opts.perpsTab && VALID_PERPS_TABS.has(opts.perpsTab)) {
      state.perpsWorkbenchTab = opts.perpsTab;
    }

    syncBrowserHistory(targetView, state.perpsWorkbenchTab, historyMode);

    if (targetView === "historical") {
      syncTopModeBanner("historical02d");
    } else if (targetView === "perps" || targetView === "markets") {
      syncTopModeBanner(state.perpsBannerState || "perps-live");
    } else if (targetView === "saved") {
      syncTopModeBanner("saved");
    } else if (targetView === "overview") {
      syncTopModeBanner("overview");
    } else {
      syncTopModeBanner("sim");
    }

    for (const tab of el.navTabs) {
      const active = tab.dataset.view === targetView;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
    }

    for (const [key, section] of Object.entries(el.views)) {
      if (section) {
        section.classList.toggle("hidden", key !== targetView);
      }
    }

    if (targetView === "overview") {
      syncActiveMarketsCountUi();
      await ensurePerpsMarketsLoaded(false);
    }

    if (targetView === "historical") {
      if (!state.historical02d) {
        await loadHistoricalArchive();
      } else {
        renderHistorical02DView();
      }
    }

    if (targetView === "perps") {
      if (!opts.skipPerpsAutoInit) {
        await ensurePerpsInitialized();
      }
      if (activePerpsTabSwitcher && state.perpsAssessment) {
        activePerpsTabSwitcher(state.perpsWorkbenchTab, { historyMode: "none" });
      }
    }

    if (targetView === "markets") {
      await ensureMarketsExplorerInitialized();
    }

    if (targetView === "saved") {
      await loadSavedPerpsAssessments();
    }

    if (!opts.preserveScroll) {
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }

  function getSelectedAsset() {
    return (
      state.assets.find((a) => a.pairId === state.selectedPairId) ||
      state.assets[0]
    );
  }

  function updateNotionalPreview() {
    const asset = getSelectedAsset();
    if (!asset) return;
    const raw = (el.positionSizeInput.value || "").trim().replace(/,/g, "");
    const num = Number(raw);
    const spot = Number(asset.simulatedSpotReferenceUsdc);
    if (!Number.isFinite(num) || num <= 0) {
      el.notionalPreview.textContent = "Enter a positive token amount";
      return;
    }
    const approx = num * spot;
    el.notionalPreview.textContent = `~$${approx.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} USDC (simulated ref)`;
  }

  function renderAssetControls() {
    el.assetCards.innerHTML = state.assets
      .map(
        (a) => `
      <button type="button" class="asset-card ${a.pairId === state.selectedPairId ? "active" : ""}" data-pair="${esc(a.pairId)}" role="radio" aria-checked="${a.pairId === state.selectedPairId}">
        <span class="sym">${esc(a.inputSymbol)}</span>
        <span class="meta">${esc(a.inputDecimals)} dec · ${esc(a.inputMint.slice(0, 4))}…</span>
      </button>
    `,
      )
      .join("");

    for (const btn of el.assetCards.querySelectorAll(".asset-card")) {
      btn.addEventListener("click", () => {
        state.selectedPairId = btn.dataset.pair;
        el.customMintInput.value = "";
        const asset = getSelectedAsset();
        if (asset) {
          el.positionSizeInput.value =
            asset.presetSizesHuman[2] || asset.presetSizesHuman[0];
        }
        renderAssetControls();
      });
    }

    const asset = getSelectedAsset();
    if (!asset) return;
    el.selectedSymbolLabel.textContent = asset.inputSymbol;
    el.presetButtons.innerHTML = asset.presetSizesHuman
      .map(
        (sz) =>
          `<button type="button" class="preset-btn" data-size="${esc(sz)}">${esc(Number(sz).toLocaleString("en-US"))} ${esc(asset.inputSymbol)}</button>`,
      )
      .join("");

    for (const pbtn of el.presetButtons.querySelectorAll(".preset-btn")) {
      pbtn.addEventListener("click", () => {
        el.positionSizeInput.value = pbtn.dataset.size;
        updateNotionalPreview();
      });
    }

    updateNotionalPreview();
  }

  function renderScenarios() {
    const entries = Object.entries(state.scenarios);
    el.scenarioSelect.innerHTML = entries
      .map(
        ([key, info]) =>
          `<option value="${esc(key)}" ${key === state.selectedScenario ? "selected" : ""}>${esc(friendlyScenarioTitle(key) || info.label)}</option>`,
      )
      .join("");
    el.scenarioSelect.value = state.selectedScenario;

    el.scenarioCards.innerHTML = entries
      .map(([key, info]) => {
        const friendly = FRIENDLY_SCENARIOS[key];
        const title = friendly ? friendly.title : info.label;
        const desc = friendly ? friendly.description : info.summary;
        const active = key === state.selectedScenario;
        return `
        <button type="button" class="scenario-option ${active ? "active" : ""}" data-scenario="${esc(key)}" role="radio" aria-checked="${active}">
          <span class="scenario-title">${esc(title)}</span>
          <span class="scenario-desc">${esc(desc)}</span>
        </button>
      `;
      })
      .join("");

    for (const btn of el.scenarioCards.querySelectorAll(".scenario-option")) {
      btn.addEventListener("click", () => {
        state.selectedScenario = btn.dataset.scenario;
        el.scenarioSelect.value = state.selectedScenario;
        renderScenarios();
      });
    }
  }

  function renderRejectedAssets() {
    if (!state.rejectedAssets.length) return;
    el.rejectedNote.innerHTML = state.rejectedAssets
      .map(
        (r) =>
          `<div><strong>Blocked (${esc(r.symbol)}):</strong> <code>${esc(shortAddr(r.mint))}</code> — ${esc(r.reason)}</div>`,
      )
      .join("");
  }

  async function loadHistory() {
    const pairFilter = el.historyPairFilter.value;
    const query = pairFilter ? `?pair_id=${encodeURIComponent(pairFilter)}` : "";
    try {
      let list = [];
      if (isBrowserStorageMode()) {
        const stored = readBrowserStorageArray(BROWSER_SPOT_STORAGE_KEY);
        list = stored
          .filter((a) => a && a.pair && (!pairFilter || a.pair.pair_id === pairFilter))
          .map(buildBrowserSpotSummary);
      } else {
        const resp = await fetch(`/api/assessments${query}`);
        const data = await safeParseJson(resp);
        if (!resp.ok || !data) {
          const msg = formatApiError(
            resp,
            data,
            "Could not load local assessment history",
          );
          el.historyList.innerHTML = `<div class="alert-banner alert-danger" role="alert"><div class="error-retry-row"><span>${esc(msg)}</span><button type="button" id="history-retry-btn" class="btn btn-secondary">Retry</button></div></div>`;
          const retryBtn = document.getElementById("history-retry-btn");
          if (retryBtn) retryBtn.addEventListener("click", () => void loadHistory());
          return;
        }
        if (data.storage_mode === "BROWSER_LOCAL_STORAGE_DEMO") {
          state.storageMode = "BROWSER_LOCAL_STORAGE_DEMO";
          syncStorageDisclosures();
          const stored = readBrowserStorageArray(BROWSER_SPOT_STORAGE_KEY);
          list = stored
            .filter((a) => a && a.pair && (!pairFilter || a.pair.pair_id === pairFilter))
            .map(buildBrowserSpotSummary);
        } else {
          list = data.assessments || [];
        }
      }
      el.historyCount.textContent = `${list.length} saved`;

      if (list.length === 0) {
        el.historyList.innerHTML = `<p class="empty-inline">No saved simulated assessments match this filter yet.</p>`;
        return;
      }

      el.historyList.innerHTML = list
        .map((item) => {
          const dt = new Date(item.created_at_utc).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
          });
          return `
          <button type="button" class="history-item ${item.assessment_id === state.activeAssessmentId ? "active" : ""}" data-id="${esc(item.assessment_id)}">
            <div class="history-top">
              <span>${esc(Number(item.target_size_human).toLocaleString("en-US"))} ${esc(item.input_symbol)} → USDC</span>
              <span class="${bpsClass(item.primary_display_median_bps)}">${esc(fmtBps(item.primary_display_median_bps))}</span>
            </div>
            <div class="history-mid">
              <span>~$${esc(item.approx_target_notional_usdc)} (sim)</span>
              <span>${esc(dt)}</span>
            </div>
            <div class="history-bot">
              <span class="badge ${evidenceBadgeClass(item.evidence_level)}">${esc(item.evidence_level)}</span>
              <span class="tag-sm tag-sim">SIMULATED</span>
            </div>
          </button>
        `;
        })
        .join("");

      for (const btn of el.historyList.querySelectorAll(".history-item")) {
        btn.addEventListener("click", () => void loadAssessmentById(btn.dataset.id));
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Network error loading assessment history";
      el.historyList.innerHTML = `<div class="alert-banner alert-danger" role="alert"><div class="error-retry-row"><span>${esc(msg)}</span><button type="button" id="history-retry-btn" class="btn btn-secondary">Retry</button></div></div>`;
      const retryBtn = document.getElementById("history-retry-btn");
      if (retryBtn) retryBtn.addEventListener("click", () => void loadHistory());
    }
  }

  async function loadAssessmentById(id) {
    clearGlobalError();
    try {
      if (isBrowserStorageMode()) {
        const localRec = getBrowserSpotAssessmentById(id);
        if (!localRec) {
          showGlobalError("Saved simulated assessment was not found in this browser's localStorage.");
          return;
        }
        state.activeAssessmentId = localRec.assessment_id;
        state.activeAssessment = localRec;
        state.bracketFilter = "all";
        await switchView("assessment");
        renderAssessment(localRec);
        setHistoryDrawerOpen(false);
        await loadHistory();
        return;
      }
      const resp = await fetch(`/api/assessments/${encodeURIComponent(id)}`);
      const data = await safeParseJson(resp);
      if (!resp.ok || !data) {
        showGlobalError(
          formatApiError(resp, data, "Failed to load saved simulated assessment"),
          () => void loadAssessmentById(id),
        );
        return;
      }
      state.activeAssessmentId = data.assessment_id;
      state.activeAssessment = data;
      state.bracketFilter = "all";
      setHistoryDrawerOpen(false);
      await switchView("assessment");
      renderAssessment(data);
      await loadHistory();
    } catch (err) {
      showGlobalError(
        err instanceof Error
          ? `Could not load assessment: ${err.message}`
          : "Could not load saved simulated assessment",
        () => void loadAssessmentById(id),
      );
    }
  }

  function renderInterpretGuideHtml() {
    return `
      <details class="guide-details" id="interpret-guide">
        <summary>
          <span>How to interpret this assessment</span>
          <span class="status-pill pill-neutral">Plain-language guide · Click to expand</span>
        </summary>
        <div class="guide-grid">
          <div class="guide-item">
            <h4>Reference Quote (R<sub>pre</sub> / R<sub>post</sub>)</h4>
            Small calibration quote (e.g., 50 JUP or 10 RAY) taken immediately before and after your target quote to anchor the baseline exit rate at that exact moment.
          </div>
          <div class="guide-item">
            <h4>Target Quote (T)</h4>
            Quote for your requested exit position size, timed strictly between the pre- and post-reference quotes inside an independent, unchained bracket.
          </div>
          <div class="guide-item">
            <h4>Basis Points (bps)</h4>
            Standard unit for small rate differences: <code>1 bps = 0.01%</code>, <code>10 bps = 0.10%</code>, and <code>100 bps = 1.00%</code>.
          </div>
          <div class="guide-item">
            <h4>Why Negative Sensitivity Is Worse</h4>
            Negative bps means the target quote returns <em>less</em> USDC per token than the interpolated small reference quote (adverse exit-rate degradation at larger size).
          </div>
          <div class="guide-item">
            <h4>Null-Control Results</h4>
            Independent brackets where Target size equals Reference size. They measure baseline quote noise/jitter when position size has zero effect.
          </div>
          <div class="guide-item">
            <h4>Routing Changes</h4>
            When the quote provider switches between aggregators (e.g., Metis AMMs) and private RFQ venues (e.g., JupiterZ), EXITIQ separates those brackets instead of mixing venues.
          </div>
          <div class="guide-item">
            <h4>Why RFQ Maker Stability Matters</h4>
            Private RFQ quotes come from specific counterparties whose pricing can shift or vanish under volatility. Keeping makers separate prevents single-counterparty quotes from masquerading as market-wide liquidity.
          </div>
          <div class="guide-item">
            <h4>MAD, IQR &amp; LOSO</h4>
            <strong>IQR</strong> (P75 − P25) and <strong>MAD</strong> (median absolute deviation) measure spread across sweeps. <strong>LOSO</strong> (leave-one-sweep-out) shows how much the median shifts if any single sweep is dropped.
          </div>
          <div class="guide-item">
            <h4>Quotes Do Not Guarantee Execution</h4>
            A quote is not a simulation, and a simulation is not a confirmed on-chain swap. Real trades face expiry, MEV, congestion, and last-look rejections not captured by quotes.
          </div>
        </div>
        <div class="guide-example">
          <strong>Illustrative Example (Non-Predictive):</strong> Suppose a simulated <code>250,000 JUP</code> assessment shows a sensitivity of <code>-24.42 bps</code> relative to a <code>50 JUP</code> reference while null-control brackets span <code>[-2.49, +1.27] bps</code>. That means the simulated target quote offered <code>0.2442%</code> less USDC per JUP than the small reference quote — well beyond baseline quote noise. It illustrates quote-rate degradation at size under simulated conditions, and <strong>does not predict actual realized trading loss or guarantee an executable fill price</strong>.
        </div>
      </details>
    `;
  }

  function renderBracketsTableRows(a) {
    let rows = a.brackets;
    if (state.bracketFilter === "target") {
      rows = rows.filter((b) => b.bracket_index === 1);
    } else if (state.bracketFilter === "null") {
      rows = rows.filter((b) => b.bracket_index === 0);
    } else if (state.bracketFilter === "quarantined") {
      rows = rows.filter(
        (b) =>
          b.output_population === "hybrid_or_unidentifiable" ||
          b.output_population === "router_or_maker_changed" ||
          b.output_population === "incomplete_or_gate_failed",
      );
    }

    if (rows.length === 0) {
      return `<tr><td colspan="10" style="text-align:center;color:#64748b;">No simulated brackets match this filter.</td></tr>`;
    }

    return rows
      .map((b) => {
        const popTag =
          b.output_population === "matched_non_rfq" ||
          b.output_population === "maker_stable_rfq"
            ? `<span class="tag-sm tag-clean">${esc(b.routing_class)}</span>`
            : b.output_population === "ref_stable_target_switched_diagnostic"
              ? `<span class="tag-sm tag-diag">${esc(b.routing_class)} (diag)</span>`
              : `<span class="tag-sm tag-excl">${esc(b.routing_class)}</span>`;

        const sensDisplay =
          b.bracketed_sensitivity_bps !== null
            ? fmtBps(b.bracketed_sensitivity_bps)
            : b.diagnostic_target_switched_sensitivity_bps !== null
              ? `${fmtBps(b.diagnostic_target_switched_sensitivity_bps)} (diag)`
              : "Excluded";

        return `
        <tr>
          <td><span class="tag-sm tag-sim">SIM</span></td>
          <td>S${esc(b.sweep_index)}</td>
          <td>${b.bracket_index === 0 ? "Null Ref" : esc(b.target_size_human)}</td>
          <td>${esc(b.ref_pre_router || "—")} / ${esc(b.target_router || "—")} / ${esc(b.ref_post_router || "—")}</td>
          <td>${esc(shortAddr(b.target_maker_identity))}</td>
          <td>${popTag}</td>
          <td class="${bpsClass(b.bracketed_sensitivity_bps ?? b.diagnostic_target_switched_sensitivity_bps)}">${esc(sensDisplay)}</td>
          <td>${b.ref_drift_bps !== null ? `${esc(b.ref_drift_bps)} bps` : "—"}</td>
          <td>${b.bracket_span_ms !== null ? `${esc(b.bracket_span_ms)} ms` : "—"}</td>
          <td>${esc(b.exclusion_reason || "Simulated strict match")}</td>
        </tr>
      `;
      })
      .join("");
  }

  function renderQuoteObservationsRows(a) {
    return a.observations
      .map((o) => {
        const swapType =
          o.unknown_fields && o.unknown_fields.swapType
            ? String(o.unknown_fields.swapType)
            : "—";
        const maker =
          o.unknown_fields && o.unknown_fields.maker
            ? shortAddr(String(o.unknown_fields.maker))
            : "—";
        return `
        <tr>
          <td><span class="tag-sm tag-sim">SIM</span></td>
          <td>S${esc(o.sweep_index)}·B${esc(o.bracket_index)}·#${esc(o.sequence_index)}</td>
          <td>${esc(o.quote_role)}</td>
          <td>${esc(o.input_amount_base_units)}</td>
          <td>${esc(o.output_amount_base_units || "—")}</td>
          <td>${esc(o.router || "—")}</td>
          <td>${esc(swapType)}</td>
          <td>${esc(maker)}</td>
          <td>${esc(o.fee_bps ?? "—")}</td>
          <td>${esc(o.request_duration_ms)} ms</td>
          <td>${o.accounting_observations.length > 0 ? `${esc(o.accounting_observations.length)} diff` : "0"}</td>
        </tr>
      `;
      })
      .join("");
  }

  function buildIdentifiedRisksHtml(a) {
    const intel = a.rfq_concentration_intelligence;
    const items = [];

    if (intel && intel.concentration_level === "HIGH_SINGLE_MAKER_CONCENTRATION") {
      items.push(`
        <div class="risk-item risk-high">
          <div class="risk-item-head">
            <h4>High Single-Maker RFQ Concentration</h4>
            <span class="tag-sm tag-excl">CONCENTRATION RISK</span>
          </div>
          <p>
            ${esc(intel.target_routing_summary.top_maker_target_share_pct ?? "—")}% of simulated target quotes routed to a single private RFQ maker
            (<code>${esc(shortAddr(intel.target_routing_summary.top_maker_identity))}</code>). Apparent exit pricing depends heavily on one counterparty continuing to quote.
          </p>
        </div>
      `);
    }

    if (intel && !intel.pure_amm_depth_claim_permitted) {
      items.push(`
        <div class="risk-item risk-warn">
          <div class="risk-item-head">
            <h4>Cross-Venue Routing Dependency (Not Pure Public AMM Depth)</h4>
            <span class="tag-sm tag-diag">ROUTE SWITCHING</span>
          </div>
          <p>${esc(intel.pure_amm_depth_claim_rationale)}</p>
        </div>
      `);
    }

    if (a.counts_and_exclusions.target_brackets_excluded_or_quarantined > 0) {
      items.push(`
        <div class="risk-item risk-warn">
          <div class="risk-item-head">
            <h4>Quarantined Hybrid or Unstable Brackets (${esc(a.counts_and_exclusions.target_brackets_excluded_or_quarantined)} of ${esc(a.counts_and_exclusions.target_brackets_total)})</h4>
            <span class="tag-sm tag-diag">DATA QUALITY</span>
          </div>
          <p>
            Mixed aggregator-plus-RFQ quotes or drifting reference brackets were quarantined rather than blended into sensitivity averages, reducing usable sample depth.
          </p>
        </div>
      `);
    }

    items.push(`
      <div class="risk-item risk-info">
        <div class="risk-item-head">
          <h4>Simulated Quote-Only Boundary (Execution Unverified)</h4>
          <span class="tag-sm tag-sim">SIMULATED · UNVERIFIED</span>
        </div>
        <p>
          All figures are generated by EXITIQ's offline simulator and measure quote-level rate changes only. They do not verify live liquidity, on-chain fillability, or realized execution slippage.
        </p>
      </div>
    `);

    return items.join("");
  }

  function renderRfqConcentrationSection(intel, sourceBadge) {
    if (!intel) return "";
    const isHist = sourceBadge.indexOf("HISTORICAL") !== -1;
    const tagCls = isHist ? "tag-hist" : "tag-sim";
    const levelClass =
      intel.concentration_level === "HIGH_SINGLE_MAKER_CONCENTRATION"
        ? "badge-insufficient"
        : intel.concentration_level === "MODERATE_RFQ_CONCENTRATION"
          ? "badge-exploratory"
          : "badge-limited";
    const levelLabel =
      intel.concentration_level === "HIGH_SINGLE_MAKER_CONCENTRATION"
        ? "High Single-Maker Concentration"
        : intel.concentration_level === "MODERATE_RFQ_CONCENTRATION"
          ? "Moderate RFQ Dependency"
          : "Dispersed / Non-RFQ Routing";

    const refS = intel.reference_routing_summary;
    const tgtS = intel.target_routing_summary;
    const pc = intel.population_counts;

    const transitionRows = intel.observed_routing_transitions.length
      ? intel.observed_routing_transitions
          .map(
            (t) => `
          <tr>
            <td><span class="tag-sm ${t.strict_same_venue ? "tag-clean" : "tag-diag"}">${t.strict_same_venue ? "Strict Match" : "Switched / Excluded"}</span></td>
            <td>${esc(t.reference_label)}</td>
            <td>${esc(t.target_label)}</td>
            <td>${esc(t.population_bucket)}</td>
            <td><strong>${esc(t.bracket_count)}</strong> (${esc(t.share_of_brackets_pct)}%)</td>
            <td>${esc(t.explanation)}</td>
          </tr>
        `,
          )
          .join("")
      : `<tr><td colspan="6" style="text-align:center;color:#64748b;">No bracket routing transitions observed.</td></tr>`;

    const refMakers = refS.makers.length
      ? refS.makers
          .map(
            (m) =>
              `<code>${esc(shortAddr(m.maker_identity))}</code> (${esc(m.quote_count)} · ${esc(m.share_pct)}%)`,
          )
          .join(", ")
      : "None (public AMM / non-RFQ)";
    const tgtMakers = tgtS.makers.length
      ? tgtS.makers
          .map(
            (m) =>
              `<code>${esc(shortAddr(m.maker_identity))}</code> (${esc(m.quote_count)} · ${esc(m.share_pct)}%)`,
          )
          .join(", ")
      : "None (public AMM / non-RFQ)";

    return `
      <div class="panel">
        <div class="panel-header-row">
          <div>
            <div class="card-kicker ${isHist ? "kicker-blue" : ""}">Liquidity-Provider Concentration</div>
            <h3>RFQ Concentration Intelligence</h3>
            <p class="muted-caption">Distinguishes broad public AMM pool depth from reliance on specific private RFQ market makers.</p>
          </div>
          <div class="header-status">
            <span class="badge ${levelClass}">${esc(levelLabel)}</span>
            <span class="tag-sm ${intel.pure_amm_depth_claim_permitted ? "tag-clean" : "tag-excl"}">
              Pure AMM Depth Claim: ${intel.pure_amm_depth_claim_permitted ? "PERMITTED (WITHIN SCOPE)" : "BLOCKED"}
            </span>
          </div>
        </div>

        <div class="alert-banner ${intel.pure_amm_depth_claim_permitted ? "alert-info" : "alert-warn"}">
          <strong>Interpretation:</strong> ${esc(intel.pure_amm_depth_claim_rationale)}
        </div>

        <div class="kpi-grid">
          <div class="kpi-card">
            <div class="kpi-label"><span>Small Reference Routing (${esc(refS.total_reference_quotes)} quotes)</span><span class="tag-sm ${tagCls}">${esc(sourceBadge)}</span></div>
            <div class="kpi-sub">
              Public AMM Aggregator: <strong>${esc(refS.non_rfq_aggregator_quotes)}</strong> · Hybrid: <strong>${esc(refS.hybrid_quotes)}</strong><br/>
              Private RFQ Share: <strong>${esc(refS.rfq_reference_share_pct)}%</strong> (${esc(refS.rfq_quotes)}/${esc(refS.total_reference_quotes)})<br/>
              Reference Makers: ${refMakers}
            </div>
          </div>

          <div class="kpi-card">
            <div class="kpi-label"><span>Target Exit Routing (${esc(tgtS.total_target_quotes)} quotes)</span><span class="tag-sm ${tagCls}">${esc(sourceBadge)}</span></div>
            <div class="kpi-sub">
              Public AMM Aggregator: <strong>${esc(tgtS.non_rfq_aggregator_quotes)}</strong> · Hybrid: <strong>${esc(tgtS.hybrid_quotes)}</strong><br/>
              Private RFQ Share: <strong>${esc(tgtS.rfq_target_share_pct)}%</strong> (${esc(tgtS.rfq_quotes)}/${esc(tgtS.total_target_quotes)})<br/>
              Top Target Maker: ${tgtS.top_maker_identity ? `<code>${esc(shortAddr(tgtS.top_maker_identity))}</code> (${esc(tgtS.top_maker_target_share_pct)}%)` : "None"}<br/>
              Target Makers: ${tgtMakers}
            </div>
          </div>

          <div class="kpi-card">
            <div class="kpi-label"><span>Reference vs. Target Maker Overlap</span><span class="tag-sm ${tagCls}">${esc(sourceBadge)}</span></div>
            <div class="kpi-sub">
              Shared Makers: <strong>${esc(intel.maker_overlap_between_ref_and_target.shared_makers.length)}</strong><br/>
              ${esc(intel.maker_overlap_between_ref_and_target.explanation)}
            </div>
          </div>
        </div>

        <div class="pop-compare-grid" aria-label="Strict versus diagnostic population counts">
          <div class="pop-mini"><div class="k">Strict Non-RFQ</div><div class="v">${esc(pc.strict_same_router_non_rfq)}</div></div>
          <div class="pop-mini"><div class="k">Strict RFQ Same-Maker</div><div class="v">${esc(pc.strict_rfq_maker_stable)}</div></div>
          <div class="pop-mini"><div class="k">Diag: Metis → RFQ</div><div class="v">${esc(pc.diagnostic_metis_ref_to_rfq_target)}</div></div>
          <div class="pop-mini"><div class="k">Diag: Maker Switch</div><div class="v">${esc(pc.diagnostic_rfq_ref_to_other_maker_target)}</div></div>
          <div class="pop-mini"><div class="k">Hybrid Quarantined</div><div class="v">${esc(pc.quarantined_hybrid_or_unidentifiable)}</div></div>
          <div class="pop-mini"><div class="k">Ref Unstable Excl.</div><div class="v">${esc(pc.excluded_ref_unstable)}</div></div>
        </div>

        <div class="table-scroll" style="margin-bottom:14px;">
          <table>
            <thead>
              <tr>
                <th>Status</th>
                <th>Reference Routing</th>
                <th>Target Routing</th>
                <th>Population Bucket</th>
                <th>Count (%)</th>
                <th>Plain-Language Routing Explanation</th>
              </tr>
            </thead>
            <tbody>${transitionRows}</tbody>
          </table>
        </div>

        <div class="two-col">
          <div class="disclaimer-box">
            <h4>Router-Switching Diagnostics</h4>
            <ul>${intel.router_switching_explanations.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
          </div>
          <div class="disclaimer-box">
            <h4>Evidence &amp; Scope Limitations</h4>
            <ul>${intel.evidence_limitations.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
          </div>
        </div>
      </div>
    `;
  }

  function applyLevelVisibility() {
    const l1 = document.getElementById("section-level-1");
    const l2 = document.getElementById("section-level-2");
    const l3 = document.getElementById("section-level-3");
    if (!l1 || !l2 || !l3) return;
    l1.classList.toggle("hidden", state.activeLevel !== "all" && state.activeLevel !== "level1");
    l2.classList.toggle("hidden", state.activeLevel !== "all" && state.activeLevel !== "level2");
    l3.classList.toggle("hidden", state.activeLevel !== "all" && state.activeLevel !== "level3");

    for (const tab of el.assessmentView.querySelectorAll(".level-tab")) {
      tab.classList.toggle("active", tab.dataset.level === state.activeLevel);
    }
  }

  function renderAssessment(a) {
    el.emptyState.classList.add("hidden");
    el.assessmentView.classList.remove("hidden");

    const sm = a.sensitivity_measurement;
    const eq = a.evidence_quality;
    const d = eq.dimensions;
    const pr = a.provider_and_routing;
    const rc = pr.routing_class_counts;
    const totalT = Math.max(1, a.counts_and_exclusions.target_brackets_total);

    const nullStats =
      sm.null_control_baseline.matched_non_rfq.valid_count > 0
        ? sm.null_control_baseline.matched_non_rfq
        : sm.null_control_baseline.maker_stable_rfq_by_maker[0] ||
          sm.null_control_baseline.matched_non_rfq;

    const primaryStratumLabel =
      sm.primary_display_stratum === "matched_non_rfq"
        ? "Simulated strict matches (Public AMM / Non-RFQ)"
        : sm.primary_display_stratum === "maker_stable_rfq"
          ? "Simulated strict matches (Maker-Stable RFQ)"
          : sm.primary_display_stratum === "ref_stable_target_switched_diagnostic"
            ? "Cross-venue switched diagnostic (Not pure AMM)"
            : "No valid simulated matches";

    const exportJsonObj = {
      _EXITIQ_DATA_SOURCE_NOTICE:
        "SIMULATED MOCK DATA ONLY — NOT LIVE JUPITER DATA — UNVERIFIED_QUOTE_ONLY",
      ...a,
    };

    const pct = (n) => ((n / totalT) * 100).toFixed(1);

    el.assessmentView.innerHTML = `
      <!-- Report Navigation & Export Bar -->
      <div class="level-nav-bar">
        <div class="level-tabs" role="tablist" aria-label="Assessment detail level">
          <button type="button" class="level-tab ${state.activeLevel === "all" ? "active" : ""}" data-level="all">Full Report</button>
          <button type="button" class="level-tab ${state.activeLevel === "level1" ? "active" : ""}" data-level="level1">Level 1 · Overview</button>
          <button type="button" class="level-tab ${state.activeLevel === "level2" ? "active" : ""}" data-level="level2">Level 2 · Evidence</button>
          <button type="button" class="level-tab ${state.activeLevel === "level3" ? "active" : ""}" data-level="level3">Level 3 · Technical Details</button>
        </div>
        <div class="export-bar">
          <button type="button" id="copy-summary-btn" class="btn btn-secondary">Copy Simulated Summary</button>
          <button type="button" id="copy-json-btn" class="btn btn-secondary">Copy Simulated JSON</button>
          <span id="copy-feedback" class="copy-feedback" aria-live="polite"></span>
        </div>
      </div>

      <!-- 1 & 2: OVERALL ASSESSMENT SUMMARY + MAIN IDENTIFIED RISKS (Level 1 · Overview) -->
      <section id="section-level-1" class="results-stack" aria-label="Level 1 Overview">
        <div class="panel">
          <div class="panel-header-row">
            <div>
              <div class="card-kicker">1 · Overall Assessment Summary · Simulated</div>
              <h2>${esc(Number(a.position.target_size_human).toLocaleString("en-US"))} ${esc(a.pair.input_symbol)} → USDC (~$${esc(a.position.approx_target_notional_usdc)} simulated)</h2>
              <p class="muted-caption">
                Scenario: <strong>${esc(friendlyScenarioTitle(a.scenario_profile))}</strong> · ${esc(a.counts_and_exclusions.sweeps_completed)} independent sweeps · Reference: ${esc(a.position.reference_size_human)} ${esc(a.pair.input_symbol)}
              </p>
            </div>
            <div class="header-status">
              <span class="badge ${evidenceBadgeClass(eq.evidence_level)}">Simulated evidence level: ${esc(eq.evidence_level)}</span>
              <span class="tag-sm tag-sim">SIMULATED · QUOTE-ONLY</span>
            </div>
          </div>

          <div class="summary-takeaway">
            <strong>Plain-Language Summary:</strong> ${esc(UI.buildPlainLanguageInterpretation(a))}
          </div>

          <div class="kpi-grid">
            <div class="kpi-card kpi-primary">
              <div class="kpi-label"><span>Simulated Sensitivity Results</span><span class="tag-sm tag-sim">SIMULATED</span></div>
              <div class="kpi-value ${bpsClass(sm.primary_display_median_bps)}">${esc(fmtBps(sm.primary_display_median_bps))}</div>
              <div class="kpi-sub">${esc(primaryStratumLabel)}</div>
            </div>

            <div class="kpi-card">
              <div class="kpi-label"><span>Null-Control Baseline</span><span class="tag-sm tag-sim">NOISE CHECK</span></div>
              <div class="kpi-value ${bpsClass(nullStats.median_bps)}">${esc(fmtBps(nullStats.median_bps))}</div>
              <div class="kpi-sub">Small-vs-small baseline spread · IQR ${esc(nullStats.iqr_bps ?? "N/A")} bps (n=${esc(nullStats.valid_count)})</div>
            </div>

            <div class="kpi-card">
              <div class="kpi-label"><span>Simulated Strict Matches</span><span class="tag-sm tag-sim">QUALITY</span></div>
              <div class="kpi-value neutral">${esc(a.counts_and_exclusions.target_brackets_strict_valid)} / ${esc(a.counts_and_exclusions.target_brackets_total)}</div>
              <div class="kpi-sub">Diagnostic switched: ${esc(a.counts_and_exclusions.target_brackets_diagnostic_switched)} · Quarantined/excl: ${esc(a.counts_and_exclusions.target_brackets_excluded_or_quarantined)}</div>
            </div>
          </div>

          <div class="metric-explainer-grid">
            <div class="metric-explainer">
              <h4>Position-Size Sensitivity (${esc(fmtBps(sm.primary_display_median_bps))})</h4>
              <dl>
                <dt>What it measures</dt>
                <dd>Rate difference between your target exit size and independent small-size reference quotes before and after.</dd>
                <dt>Why it matters</dt>
                <dd>Shows whether exiting your full size receives a materially worse quoted rate than ordinary quote jitter.</dd>
                <dt>Observed value</dt>
                <dd>${esc(fmtBps(sm.primary_display_median_bps))} compared against a ${esc(fmtBps(nullStats.median_bps))} null-control baseline.</dd>
                <dt>Does not prove</dt>
                <dd>Real live market liquidity, guaranteed fill price, or realized on-chain execution slippage.</dd>
              </dl>
            </div>
            <div class="metric-explainer">
              <h4>Evidence Quality (${esc(eq.evidence_level)})</h4>
              <dl>
                <dt>What it measures</dt>
                <dd>Sample count, routing stability, maker identifiability, reference drift, and spread across independent sweeps.</dd>
                <dt>Why it matters</dt>
                <dd>Prevents thin, unstable, or single-counterparty quotes from being misread as dependable exit depth.</dd>
                <dt>Observed value</dt>
                <dd>${esc(eq.evidence_level_rationale)}</dd>
                <dt>Does not prove</dt>
                <dd>A numeric risk score or probability of trade success — EXITIQ deliberately avoids 0–100 scores.</dd>
              </dl>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-header-row">
            <div>
              <div class="card-kicker kicker-risk">2 · Main Identified Risks</div>
              <h3>Key Exit Risks &amp; Structural Dependencies</h3>
            </div>
          </div>
          <div class="risk-list">
            ${buildIdentifiedRisksHtml(a)}
          </div>
        </div>
      </section>

      <!-- 3, 4, 5, 6 & 7: CONCENTRATION, ROUTING, SENSITIVITY CHARTS, TABLES & EVIDENCE (Level 2 · Evidence) -->
      <section id="section-level-2" class="results-stack" aria-label="Level 2 Evidence">
        <!-- 3. Liquidity-Provider Concentration -->
        ${renderRfqConcentrationSection(a.rfq_concentration_intelligence, "SIMULATED")}

        <!-- 4. Route & Dependency Analysis -->
        <div class="panel">
          <div class="panel-header-row">
            <div>
              <div class="card-kicker">4 · Route &amp; Dependency Analysis</div>
              <h3>Simulated Routing Observations</h3>
              <p class="muted-caption">How target-size brackets routed relative to their small pre/post reference quotes.</p>
            </div>
            <span class="tag-sm tag-sim">6-WAY CLASSIFIER</span>
          </div>

          <div class="route-bar" aria-label="Routing classification proportions">
            <div class="route-seg seg-nonrfq" style="width:${pct(rc.same_router_non_rfq)}%" title="Strict Non-RFQ: ${rc.same_router_non_rfq}"></div>
            <div class="route-seg seg-rfq" style="width:${pct(rc.rfq_maker_stable)}%" title="Maker-Stable RFQ: ${rc.rfq_maker_stable}"></div>
            <div class="route-seg seg-switch" style="width:${pct(rc.router_changed + rc.rfq_maker_changed)}%" title="Router / Maker Switched: ${rc.router_changed + rc.rfq_maker_changed}"></div>
            <div class="route-seg seg-hybrid" style="width:${pct(rc.hybrid_or_unidentifiable)}%" title="Hybrid Quarantined: ${rc.hybrid_or_unidentifiable}"></div>
            <div class="route-seg seg-other" style="width:${pct(rc.unknown_or_incomplete)}%" title="Unknown/Incomplete: ${rc.unknown_or_incomplete}"></div>
          </div>
          <div class="route-legend">
            <span class="legend-item"><span class="legend-swatch seg-nonrfq"></span>Strict Public AMM (${esc(rc.same_router_non_rfq)})</span>
            <span class="legend-item"><span class="legend-swatch seg-rfq"></span>Same-Maker RFQ (${esc(rc.rfq_maker_stable)})</span>
            <span class="legend-item"><span class="legend-swatch seg-switch"></span>Venue/Maker Switched (${esc(rc.router_changed + rc.rfq_maker_changed)})</span>
            <span class="legend-item"><span class="legend-swatch seg-hybrid"></span>Hybrid Quarantined (${esc(rc.hybrid_or_unidentifiable)})</span>
            <span class="legend-item"><span class="legend-swatch seg-other"></span>Incomplete (${esc(rc.unknown_or_incomplete)})</span>
          </div>
        </div>

        <!-- 5. Position-Size Sensitivity Charts -->
        <div class="panel">
          <div class="panel-header-row">
            <div>
              <div class="card-kicker">5 · Position-Size Sensitivity</div>
              <h3>Target Sensitivity vs. Null-Control Baseline (Independently Scaled)</h3>
              <p class="muted-caption">
                Each dot represents one independent simulated sweep. Negative values (left) indicate a lower quoted exit rate than small reference quotes.
              </p>
            </div>
            <span class="tag-sm tag-sim">SIMULATED CHARTS</span>
          </div>
          ${UI.buildDualPanelSensitivityChart(a)}
        </div>

        <!-- 6. Supporting Tables: Independent Bracket Results -->
        <div class="panel">
          <div class="panel-header-row">
            <div>
              <div class="card-kicker">6 · Supporting Table</div>
              <h3>Independent Bracket Results</h3>
              <p class="muted-caption">${esc(a.brackets.length)} unchained brackets · Zero reference reuse verified · All rows simulated</p>
            </div>
          </div>
          <div class="table-controls">
            <button type="button" class="filter-tab ${state.bracketFilter === "all" ? "active" : ""}" data-bfilter="all">All (${esc(a.brackets.length)})</button>
            <button type="button" class="filter-tab ${state.bracketFilter === "target" ? "active" : ""}" data-bfilter="target">Target (${esc(a.counts_and_exclusions.target_brackets_total)})</button>
            <button type="button" class="filter-tab ${state.bracketFilter === "null" ? "active" : ""}" data-bfilter="null">Null Controls (${esc(a.counts_and_exclusions.null_brackets_total)})</button>
            <button type="button" class="filter-tab ${state.bracketFilter === "quarantined" ? "active" : ""}" data-bfilter="quarantined">Quarantined / Excluded</button>
          </div>
          <div class="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Source</th>
                  <th>Sweep</th>
                  <th>Size</th>
                  <th>Routers (Pre / Target / Post)</th>
                  <th>Target Maker</th>
                  <th>6-Way Class</th>
                  <th>Sensitivity</th>
                  <th>Ref Drift</th>
                  <th>Span</th>
                  <th>Disposition</th>
                </tr>
              </thead>
              <tbody id="brackets-tbody">${renderBracketsTableRows(a)}</tbody>
            </table>
          </div>
        </div>

        <!-- 7. Evidence Quality, Methodology & Limitations -->
        <div class="panel">
          <div class="panel-header-row">
            <div>
              <div class="card-kicker">7 · Evidence, Methodology &amp; Limitations</div>
              <h3>8-Dimension Simulated Evidence Quality Model</h3>
              <p class="muted-caption">Every assessment dimension is reported separately — EXITIQ never collapses evidence into a single 0–100 score.</p>
            </div>
          </div>
          <div class="dim-grid" style="margin-bottom:16px;">
            <div class="dim-card"><div class="dim-name">1. Completeness</div><div class="dim-desc">Share of planned simulated quotes returning valid payloads.</div><div class="dim-body">HTTP 200: ${esc(d.observation_completeness.http_200_pct)}%<br/>Schema: ${esc(d.observation_completeness.schema_valid_pct)}%</div></div>
            <div class="dim-card"><div class="dim-name">2. Sample Sufficiency</div><div class="dim-desc">Independent unchained brackets surviving strict gates.</div><div class="dim-body">Strict: ${esc(d.sample_sufficiency.strict_valid_target_brackets)} · Diag: ${esc(d.sample_sufficiency.diagnostic_switched_target_brackets)}<br/>Nulls: ${esc(d.sample_sufficiency.strict_valid_null_brackets)} · Sweeps: ${esc(d.sample_sufficiency.distinct_sweeps)}</div></div>
            <div class="dim-card"><div class="dim-name">3. Routing Stability</div><div class="dim-desc">Consistency of router identity across bracket legs.</div><div class="dim-body">Strict Match: ${esc(d.routing_stability.strict_match_rate_pct)}%<br/>Switches: ${esc(d.routing_stability.target_router_switch_count)} · Ref Unst: ${esc(d.routing_stability.ref_instability_count)}</div></div>
            <div class="dim-card"><div class="dim-name">4. Maker Identity</div><div class="dim-desc">Counterparty traceability and single-maker concentration.</div><div class="dim-body">Identifiable: ${esc(d.maker_identifiability.identifiable_target_pct)}%<br/>Top Maker: ${esc(d.maker_identifiability.top_maker_share_pct ? d.maker_identifiability.top_maker_share_pct + "%" : "N/A")}</div></div>
            <div class="dim-card"><div class="dim-name">5. Reference Stability</div><div class="dim-desc">Max reference drift (&le;25 bps) and span (&le;12s).</div><div class="dim-body">Max |Drift|: ${esc(d.reference_stability.max_abs_ref_drift_bps ?? "—")} bps<br/>Max Span: ${esc(d.reference_stability.max_bracket_span_ms ?? "—")} ms</div></div>
            <div class="dim-card"><div class="dim-name">6. Data Freshness</div><div class="dim-desc">Elapsed age since simulated snapshot window closed.</div><div class="dim-body">Status: ${esc(d.data_freshness.status)}<br/>Age: ${esc(a.data_freshness.age_seconds_at_read)}s · Simulated: ${esc(d.data_freshness.is_simulated)}</div></div>
            <div class="dim-card"><div class="dim-name">7. Uncertainty</div><div class="dim-desc">Observed spread across independent sweeps (not a p-value).</div><div class="dim-body">IQR: ${esc(d.measurement_uncertainty.primary_iqr_bps ?? "N/A")} · MAD: ${esc(d.measurement_uncertainty.primary_mad_bps ?? "N/A")}<br/>Span: ${esc(d.measurement_uncertainty.primary_min_max_span_bps ?? "N/A")} bps</div></div>
            <div class="dim-card"><div class="dim-name">8. Execution Status</div><div class="dim-desc">Hard boundary: quotes are never confirmed fills.</div><div class="dim-body">${esc(d.execution_verification.status)}<br/>Zero reuse: VERIFIED</div></div>
          </div>

          <div class="two-col">
            <div class="disclaimer-box">
              <h4>Mandatory Disclaimers</h4>
              <p style="margin-bottom:8px;">${esc(a.disclaimers.simulated_data_disclaimer)}</p>
              <p>${esc(a.disclaimers.execution_disclaimer)}</p>
            </div>
            <div class="disclaimer-box">
              <h4>Confidence Limitations &amp; Known Unknowns</h4>
              <ul>
                ${a.confidence_limitations.map((l) => `<li>${esc(l)}</li>`).join("")}
                ${a.known_unknowns.map((u) => `<li>${esc(u)}</li>`).join("")}
              </ul>
            </div>
          </div>
        </div>

        ${renderInterpretGuideHtml()}
      </section>

      <!-- LEVEL 3 · TECHNICAL DETAILS (Optional Deep Inspection) -->
      <section id="section-level-3" class="results-stack" aria-label="Level 3 Technical Details">
        <div class="panel">
          <div class="panel-header-row">
            <div>
              <div class="card-kicker">Level 3 · Technical Details</div>
              <h3>Exact Calculation Provenance &amp; Neutral Quote Accounting</h3>
            </div>
          </div>
          <div class="two-col">
            <div class="tech-details-box">
              <div><strong>Assessment ID:</strong> <code>${esc(a.assessment_id)}</code></div>
              <div><strong>Target Base Units:</strong> <code>${esc(a.position.target_size_base_units)}</code></div>
              <div><strong>Formula ID:</strong> <code>${esc(sm.formula_id)}</code></div>
              <div><strong>Rounding Policy:</strong> ${esc(sm.rounding_policy)}</div>
              <div><strong>Reference Median Implied Rate:</strong> ${esc(a.reference_and_target_observations.reference_median_implied_rate ?? "N/A")} USDC/${esc(a.pair.input_symbol)}</div>
              <div><strong>Target Median Implied Rate:</strong> ${esc(a.reference_and_target_observations.target_median_implied_rate ?? "N/A")} USDC/${esc(a.pair.input_symbol)}</div>
              <div><strong>Deterministic PRNG Seed:</strong> <code>${esc(a.prng_seed)}</code></div>
              <div><strong>Simulated Window (UTC):</strong> ${esc(a.data_freshness.window_start_utc)} → ${esc(a.data_freshness.window_end_utc)}</div>
            </div>
            <div class="disclaimer-box">
              <h4>Isolated Provider Estimates &amp; Metis Accounting</h4>
              <p style="margin-bottom:8px;">
                <strong>Simulated provider <code>priceImpact</code> median:</strong> ${esc(a.reference_and_target_observations.provider_estimates_isolated.provider_price_impact_pct_median ?? "N/A")}% ·
                <strong>USD ref deviation:</strong> ${esc(a.reference_and_target_observations.provider_estimates_isolated.usd_ref_deviation_bps_median ?? "N/A")} bps
              </p>
              <p style="margin-bottom:8px;">${esc(a.disclaimers.provider_estimate_disclaimer)}</p>
              <p>
                <strong>Metis Accounting (${esc(a.reference_and_target_observations.accounting_observations.metis_discrepancy_quotes)} Metis / ${esc(a.reference_and_target_observations.accounting_observations.total_discrepancy_quotes)} total simulated quotes):</strong>
                ${esc(a.reference_and_target_observations.accounting_observations.neutral_accounting_statement)}
              </p>
            </div>
          </div>
        </div>

        <details class="guide-details">
          <summary>
            <span>Individual Simulated Quote Observations (${esc(a.observations.length)} Quotes)</span>
            <span class="status-pill pill-neutral">Expand technical quote log</span>
          </summary>
          <div class="table-scroll" style="margin-top:14px;">
            <table>
              <thead>
                <tr>
                  <th>Source</th>
                  <th>Sweep·Bracket·Seq</th>
                  <th>Role</th>
                  <th>Input (Base Units)</th>
                  <th>Output (Base Units)</th>
                  <th>Router</th>
                  <th>swapType</th>
                  <th>Maker</th>
                  <th>feeBps</th>
                  <th>Duration</th>
                  <th>Acct Diff</th>
                </tr>
              </thead>
              <tbody>${renderQuoteObservationsRows(a)}</tbody>
            </table>
          </div>
        </details>

        <details class="guide-details">
          <summary>
            <span>Raw Diagnostic JSON Payload (Stamped SIMULATED_MOCK_DATA)</span>
            <span class="status-pill pill-neutral">Expand JSON</span>
          </summary>
          <pre class="raw-json-pre">${esc(JSON.stringify(exportJsonObj, null, 2))}</pre>
        </details>
      </section>
    `;

    for (const tab of el.assessmentView.querySelectorAll(".level-tab")) {
      tab.addEventListener("click", () => {
        state.activeLevel = tab.dataset.level;
        applyLevelVisibility();
      });
    }
    applyLevelVisibility();

    for (const tab of el.assessmentView.querySelectorAll(".filter-tab")) {
      tab.addEventListener("click", () => {
        state.bracketFilter = tab.dataset.bfilter;
        for (const t of el.assessmentView.querySelectorAll(".filter-tab")) {
          t.classList.toggle("active", t.dataset.bfilter === state.bracketFilter);
        }
        const tbody = document.getElementById("brackets-tbody");
        if (tbody) tbody.innerHTML = renderBracketsTableRows(a);
      });
    }

    const feedback = document.getElementById("copy-feedback");
    const copyText = async (text, label) => {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
        }
        if (feedback) {
          feedback.textContent = `${label} copied (stamped SIMULATED)`;
          setTimeout(() => {
            feedback.textContent = "";
          }, 3000);
        }
      } catch {
        if (feedback) feedback.textContent = "Clipboard unavailable in this browser";
      }
    };

    const sumBtn = document.getElementById("copy-summary-btn");
    if (sumBtn) {
      sumBtn.addEventListener("click", () =>
        copyText(UI.formatExportableSimulatedSummary(a), "Simulated summary"),
      );
    }
    const jsonBtn = document.getElementById("copy-json-btn");
    if (jsonBtn) {
      jsonBtn.addEventListener("click", () =>
        copyText(JSON.stringify(exportJsonObj, null, 2), "Simulated JSON"),
      );
    }
  }

  function renderHistorical02DView() {
    const archive = state.historical02d;
    if (!archive) return;
    const cf = archive.core_finding;
    const arm = archive.arms[state.activeHistoricalArmIndex] || archive.arms[0];

    const tierRows = arm.tiers
      .map((t) => {
        const strictTxt =
          t.strict_matched_non_rfq.valid_count > 0
            ? `${fmtBps(t.strict_matched_non_rfq.median_bps)} (n=${t.strict_matched_non_rfq.valid_count}, IQR=${t.strict_matched_non_rfq.iqr_bps ?? "—"}, MAD=${t.strict_matched_non_rfq.mad_bps ?? "—"})`
            : "None (n=0)";
        const diagMetisTxt =
          t.diagnostic_metis_ref_to_rfq_target.valid_count > 0
            ? `${fmtBps(t.diagnostic_metis_ref_to_rfq_target.median_bps)} (n=${t.diagnostic_metis_ref_to_rfq_target.valid_count}, LOSO [${t.diagnostic_metis_ref_to_rfq_target.loso_median_min_bps ?? "—"}, ${t.diagnostic_metis_ref_to_rfq_target.loso_median_max_bps ?? "—"}])`
            : "None (n=0)";
        const diagRfqTxt =
          t.diagnostic_rfq_ref_to_other_maker_target.valid_count > 0
            ? `${fmtBps(t.diagnostic_rfq_ref_to_other_maker_target.median_bps)} (n=${t.diagnostic_rfq_ref_to_other_maker_target.valid_count})`
            : "None (n=0)";

        return `
        <tr>
          <td><span class="tag-sm tag-hist">HIST 02D</span></td>
          <td><strong>${esc(t.target_size_human)} ${esc(arm.input_symbol)}</strong> (~$${esc(t.approx_notional_usdc)} · ${esc(t.tier)})</td>
          <td class="${bpsClass(t.strict_matched_non_rfq.median_bps)}">${esc(strictTxt)}</td>
          <td class="${bpsClass(t.diagnostic_metis_ref_to_rfq_target.median_bps)}">${esc(diagMetisTxt)}</td>
          <td class="${bpsClass(t.diagnostic_rfq_ref_to_other_maker_target.median_bps)}">${esc(diagRfqTxt)}</td>
          <td>${esc(t.quarantined_hybrid_count)} hybrid / ${esc(t.excluded_ref_unstable_count)} ref-unstable</td>
        </tr>
      `;
      })
      .join("");

    const nullTier = arm.tiers[0];
    const largeTier = arm.tiers[2];
    const largeDiag =
      largeTier.diagnostic_metis_ref_to_rfq_target.valid_count > 0
        ? largeTier.diagnostic_metis_ref_to_rfq_target
        : largeTier.strict_matched_non_rfq;

    const histChartsHtml = `
      <div class="dual-chart-grid">
        ${UI.renderSingleDispersionPanelSvg({
          title: `Historical Null Baseline — ${nullTier.target_size_human} ${arm.input_symbol} (Strict Non-RFQ)`,
          subtitle: `n=${nullTier.strict_matched_non_rfq.valid_count} · IQR=${nullTier.strict_matched_non_rfq.iqr_bps ?? "N/A"} · MAD=${nullTier.strict_matched_non_rfq.mad_bps ?? "N/A"} bps`,
          values: nullTier.strict_matched_non_rfq.per_sweep_values_bps,
          medianStr: nullTier.strict_matched_non_rfq.median_bps,
          p25Str: nullTier.strict_matched_non_rfq.p25_bps,
          p75Str: nullTier.strict_matched_non_rfq.p75_bps,
          color: "#0d9488",
          includeZero: true,
          statusTag: "HISTORICAL 2026-12-05 · NOT LIVE",
          tooltipPrefix: "HISTORICAL 02D",
        })}
        ${UI.renderSingleDispersionPanelSvg({
          title: `Historical Large Tier — ${largeTier.target_size_human} ${arm.input_symbol} (Metis-Ref → RFQ FkaLnX Diagnostic)`,
          subtitle: `n=${largeDiag.valid_count} · IQR=${largeDiag.iqr_bps ?? "N/A"} · MAD=${largeDiag.mad_bps ?? "N/A"} · LOSO=[${largeDiag.loso_median_min_bps ?? "—"}, ${largeDiag.loso_median_max_bps ?? "—"}] bps`,
          values: largeDiag.per_sweep_values_bps,
          medianStr: largeDiag.median_bps,
          p25Str: largeDiag.p25_bps,
          p75Str: largeDiag.p75_bps,
          color: "#b45309",
          includeZero: false,
          statusTag: "HISTORICAL 2026-12-05 · NOT LIVE",
          tooltipPrefix: "HISTORICAL 02D",
        })}
      </div>
    `;

    el.historical02dView.innerHTML = `
      <div class="view-intro">
        <div>
          <p class="eyebrow">Audited Read-Only Empirical Research</p>
          <h1>Historical Research · Technical Spike 02D (JUP &amp; RAY)</h1>
          <p class="view-subtitle">
            Primary-source observations collected on 2026-12-05 UTC using independent, unchained brackets under
            unauthenticated Jupiter Swap V2 default meta-routing. Archived read-only — never current live market quotes.
          </p>
        </div>
        <div class="export-bar">
          <button type="button" id="copy-hist-summary-btn" class="btn btn-secondary">Copy Historical 02D Summary</button>
          <span id="copy-hist-feedback" class="copy-feedback" aria-live="polite"></span>
        </div>
      </div>

      <div class="archive-banner" role="note">
        <strong>${esc(archive.historical_banner)}</strong>
        <span>${esc(cf.scope_disclaimer)}</span>
      </div>

      <!-- 1 & 2: What Was Tested & What Was Observed -->
      <div class="panel">
        <div class="panel-header-row">
          <div>
            <div class="card-kicker kicker-blue">What Was Tested &amp; Observed</div>
            <h2>Core Empirical Finding Across JUP → USDC &amp; RAY → USDC</h2>
          </div>
          <div class="level-tabs" role="tablist" aria-label="Historical experiment arm">
            <button type="button" class="level-tab ${state.activeHistoricalArmIndex === 0 ? "active" : ""}" data-hist-arm="0">Arm 1 · JUP → USDC (90 quotes)</button>
            <button type="button" class="level-tab ${state.activeHistoricalArmIndex === 1 ? "active" : ""}" data-hist-arm="1">Arm 2 · RAY → USDC (90 quotes)</button>
          </div>
        </div>

        <div class="summary-takeaway">
          <strong>Supported Interpretation:</strong> ${esc(cf.supported_interpretation)}
        </div>

        <div class="kpi-grid">
          <div class="kpi-card kpi-primary">
            <div class="kpi-label"><span>Single-Maker RFQ Absorption ($10k–$53k)</span><span class="tag-sm tag-hist">HIST 02D</span></div>
            <div class="kpi-value neg">${esc(cf.non_null_targets_via_top_maker)} / ${esc(cf.non_null_target_quotes_total)}</div>
            <div class="kpi-sub">
              Routed via single private RFQ maker <code>${esc(shortAddr(cf.top_maker_identity))}</code><br/>
              Strict 3-leg non-RFQ at $10k–$53k: <strong>${esc(cf.non_null_strict_same_router_non_rfq_brackets)} / ${esc(cf.non_null_target_quotes_total)}</strong>
            </div>
          </div>

          <div class="kpi-card">
            <div class="kpi-label"><span>Selected Arm Provenance (${esc(arm.input_symbol)} → USDC)</span><span class="tag-sm tag-hist">ARCHIVE</span></div>
            <div class="kpi-sub">
              Run ID: <code>${esc(arm.provenance.run_id.slice(0, 13))}…</code> · Seed: <code>${esc(arm.provenance.prng_seed)}</code><br/>
              UTC: ${esc(arm.provenance.started_at_utc)} → ${esc(arm.provenance.finished_at_utc)}<br/>
              HTTP 200: <strong>${esc(arm.provenance.http_200_count)}/${esc(arm.provenance.total_http_attempts)}</strong> (${esc(cf.total_http_200_responses)}/${esc(cf.combined_http_attempts)} combined) · Zero reference reuse: VERIFIED
            </div>
          </div>

          <div class="kpi-card">
            <div class="kpi-label"><span>Neutral Accounting (${esc(arm.input_symbol)} Arm)</span><span class="tag-sm tag-hist">UNVERIFIED</span></div>
            <div class="kpi-sub">
              Metis floor diff: <strong>${esc(arm.accounting_summary.metis_discrepancy_quotes)}/${esc(arm.accounting_summary.metis_total_quotes)}</strong> · JupiterZ: <strong>${esc(arm.accounting_summary.jupiterz_discrepancy_quotes)}/${esc(arm.accounting_summary.jupiterz_total_quotes)}</strong><br/>
              ${esc(arm.accounting_summary.neutral_accounting_statement)}
            </div>
          </div>
        </div>
      </div>

      <!-- 3: Which Populations Were Included (Strictly Separated — Never Pooled) -->
      <div class="panel">
        <div class="panel-header-row">
          <div>
            <div class="card-kicker kicker-blue">Populations Included (Never Pooled)</div>
            <h3>${esc(arm.input_symbol)} → USDC Position-Size Sensitivity by Strict vs. Sub-Stratified Diagnostic Stratum</h3>
            <p class="muted-caption">Historical median reference rate: ${esc(arm.median_reference_rate_usdc)} USDC/${esc(arm.input_symbol)} · Each routing population is reported independently.</p>
          </div>
        </div>

        <div class="table-scroll" style="margin-bottom:16px;">
          <table>
            <thead>
              <tr>
                <th>Archive</th>
                <th>Position Tier &amp; Historical Notional</th>
                <th>Strict 3-Leg Public AMM (Non-RFQ)</th>
                <th>Diagnostic: Metis-Ref → RFQ Target</th>
                <th>Diagnostic: RFQ-Ref → Other Maker</th>
                <th>Quarantined / Excluded</th>
              </tr>
            </thead>
            <tbody>${tierRows}</tbody>
          </table>
        </div>
        ${histChartsHtml}
      </div>

      <!-- 4: RFQ Concentration Found -->
      ${renderRfqConcentrationSection(arm.non_null_rfq_intelligence, "HISTORICAL 02D · NOT LIVE")}

      <!-- 5 & 6: Supported Conclusions vs. Conclusions That Cannot Be Made -->
      <div class="panel">
        <div class="panel-header-row">
          <div>
            <div class="card-kicker kicker-blue">Epistemic Boundaries</div>
            <h3>What Spike 02D Supports — and What Cannot Be Concluded</h3>
          </div>
        </div>
        <div class="conclusions-grid">
          <div class="conclusion-card supported">
            <h4>Conclusions Supported by Historical Evidence</h4>
            <ul>
              <li>Under default unauthenticated Jupiter Swap V2 routing during the 2026-12-05 UTC window, 39 of 40 ~$10k–$53k JUP and RAY quotes were absorbed by a single private RFQ maker (<code>FkaLnX</code>).</li>
              <li>Small reference quotes routed predominantly through Metis (public AMM aggregator) or a separate RFQ maker (<code>5g1mPD</code>), resulting in zero maker overlap between references and large targets.</li>
              <li>Only 1 of 40 large brackets (250,000 JUP Sweep 5: -19.33 bps) stayed pure 3-leg non-RFQ AMM, falsifying the assumption that large exits can generally be treated as pure AMM depth.</li>
              <li>Sub-stratified Metis-ref → RFQ target diagnostic medians scaled coherently with size on RAY (-12.64 bps at 10k RAY, -40.75 bps at 50k RAY; n=9 each).</li>
            </ul>
          </div>
          <div class="conclusion-card unsupported">
            <h4>Conclusions That Cannot Be Made</h4>
            <ul>
              <li>These historical records do <strong>not</strong> reflect current live order books, present-day liquidity, or future maker behavior.</li>
              <li>They do <strong>not</strong> prove whether <code>FkaLnX</code> would honor quoted prices during sudden market stress or high on-chain congestion.</li>
              <li>They do <strong>not</strong> measure pure public AMM pool depth at $10k–$53k, nor do they generalize to untested Solana tokens (such as rejected <code>ORCA</code>).</li>
              <li>They do <strong>not</strong> establish realized on-chain fillability, MEV impact, or transaction landing probability.</li>
            </ul>
          </div>
        </div>
      </div>
    `;

    for (const btn of el.historical02dView.querySelectorAll("[data-hist-arm]")) {
      btn.addEventListener("click", () => {
        state.activeHistoricalArmIndex = Number(btn.dataset.histArm);
        renderHistorical02DView();
      });
    }

    const copyHistBtn = document.getElementById("copy-hist-summary-btn");
    const copyHistFeedback = document.getElementById("copy-hist-feedback");
    if (copyHistBtn) {
      copyHistBtn.addEventListener("click", async () => {
        const lines = [
          archive.historical_banner,
          `Arm: ${arm.input_symbol} -> USDC (${arm.arm_label})`,
          `Provenance: run_id=${arm.provenance.run_id} | seed=${arm.provenance.prng_seed} | UTC=${arm.provenance.started_at_utc} -> ${arm.provenance.finished_at_utc}`,
          `Combined Core Finding: ${cf.non_null_targets_via_top_maker}/${cf.non_null_target_quotes_total} non-null targets routed via ${cf.top_maker_identity} | strict non-RFQ: ${cf.non_null_strict_same_router_non_rfq_brackets}/${cf.non_null_target_quotes_total}`,
          `Supported Interpretation: ${cf.supported_interpretation}`,
          `Scope Disclaimer: ${cf.scope_disclaimer}`,
        ];
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(lines.join("\n"));
          }
          if (copyHistFeedback) {
            copyHistFeedback.textContent = "Historical 02D summary copied (NOT LIVE)";
            setTimeout(() => {
              copyHistFeedback.textContent = "";
            }, 3000);
          }
        } catch {
          if (copyHistFeedback) {
            copyHistFeedback.textContent = "Clipboard unavailable in this browser";
          }
        }
      });
    }
  }

  async function loadHistoricalArchive() {
    el.historical02dView.innerHTML = `<div class="panel"><p class="empty-inline">Loading read-only Historical Spike 02D archive…</p></div>`;
    try {
      const resp = await fetch("/api/research/spike02d");
      const data = await safeParseJson(resp);
      if (!resp.ok || !data) {
        const msg = formatApiError(
          resp,
          data,
          "Failed to load read-only Historical Spike 02D archive",
        );
        el.historical02dView.innerHTML = `
          <div class="panel">
            <div class="alert-banner alert-danger" role="alert">
              <div class="error-retry-row">
                <span>${esc(msg)}</span>
                <button type="button" id="retry-hist-02d-btn" class="btn btn-secondary">Retry Archive Load</button>
              </div>
            </div>
          </div>
        `;
        const retryBtn = document.getElementById("retry-hist-02d-btn");
        if (retryBtn) {
          retryBtn.addEventListener("click", () => void loadHistoricalArchive());
        }
        return;
      }
      state.historical02d = data;
      renderHistorical02DView();
    } catch (err) {
      const msg =
        err instanceof Error
          ? `Could not reach local archive endpoint: ${err.message}`
          : "Network error loading Historical Spike 02D archive";
      el.historical02dView.innerHTML = `
        <div class="panel">
          <div class="alert-banner alert-danger" role="alert">
            <div class="error-retry-row">
              <span>${esc(msg)}</span>
              <button type="button" id="retry-hist-02d-btn" class="btn btn-secondary">Retry Archive Load</button>
            </div>
          </div>
        </div>
      `;
      const retryBtn = document.getElementById("retry-hist-02d-btn");
      if (retryBtn) {
        retryBtn.addEventListener("click", () => void loadHistoricalArchive());
      }
    }
  }

  async function submitAssessment(payload) {
    el.formError.classList.add("hidden");
    el.runBtn.disabled = true;
    el.runBtn.textContent = "Running Simulated Assessment…";
    try {
      const resp = await fetch("/api/assessments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await safeParseJson(resp);
      if (!resp.ok || !data) {
        el.formError.textContent = formatApiError(
          resp,
          data,
          "Assessment request failed",
        );
        el.formError.classList.remove("hidden");
        return;
      }
      if (isBrowserStorageMode()) {
        saveBrowserSpotAssessment(data);
      }
      state.activeAssessmentId = data.assessment_id;
      state.activeAssessment = data;
      state.bracketFilter = "all";
      await switchView("assessment");
      renderAssessment(data);
      await loadHistory();
    } catch (err) {
      el.formError.textContent =
        err instanceof Error ? err.message : "Unexpected local error";
      el.formError.classList.remove("hidden");
    } finally {
      el.runBtn.disabled = false;
      el.runBtn.textContent = "Run Exit Assessment";
    }
  }

  // ========================================================================
  // LIVE PHOENIX PERPETUALS EXIT INTELLIGENCE (HACKATHON EXTENSION)
  // ========================================================================

  function fmtUsd(value, maxFrac = 2) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) {
      return "—";
    }
    const n = Number(value);
    const abs = Math.abs(n);
    const frac = abs >= 1000 ? 0 : maxFrac;
    return `${n < 0 ? "-" : ""}$${abs.toLocaleString(undefined, {
      minimumFractionDigits: frac,
      maximumFractionDigits: frac,
    })}`;
  }

  function fmtSignedUsd(value) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) {
      return "—";
    }
    const n = Number(value);
    const sign = n > 0 ? "+" : n < 0 ? "-" : "";
    const abs = Math.abs(n);
    const frac = abs >= 1000 ? 0 : 2;
    return `${sign}$${abs.toLocaleString(undefined, {
      minimumFractionDigits: frac,
      maximumFractionDigits: frac,
    })}`;
  }

  function fmtPrice(value) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) {
      return "—";
    }
    const n = Number(value);
    let decimals = 2;
    if (n > 0 && n < 0.01) decimals = 6;
    else if (n < 1) decimals = 4;
    else if (n < 500) decimals = 3;
    return `$${n.toLocaleString(undefined, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    })}`;
  }

  function fmtPerpsBps(value) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) {
      return "—";
    }
    const n = Number(value);
    const sign = n > 0 ? "+" : "";
    return `${sign}${n.toFixed(2)} bps`;
  }

  function freshnessBadgeHtml(status, ageSeconds) {
    if (status === "live") {
      return `<span class="badge badge-live-perps">LIVE · ${esc(String(ageSeconds ?? 0))}s ago</span>`;
    }
    if (status === "stale") {
      return `<span class="badge badge-sim">STALE CACHE · ${esc(String(ageSeconds ?? 0))}s ago</span>`;
    }
    return `<span class="badge badge-unavailable">UNAVAILABLE</span>`;
  }

  function perpsDimensionBadgeClass(status) {
    if (status === "FAVORABLE") return "badge-limited";
    if (status === "MODERATE") return "badge-exploratory";
    if (status === "ELEVATED_RISK" || status === "CRITICAL_RISK") {
      return "badge-insufficient";
    }
    return "badge-neutral";
  }

  function perpsVerdictMeta(verdict) {
    if (verdict === "SUFFICIENT_VISIBLE_BOOK_DEPTH") {
      return {
        label: "Sufficient Visible Book Depth",
        cls: "badge-limited",
      };
    }
    if (verdict === "PARTIAL_VISIBLE_BOOK_DEPTH") {
      return {
        label: "Partial Visible Book Depth",
        cls: "badge-insufficient",
      };
    }
    if (verdict === "UNVERIFIED_DEGRADED_BOOK") {
      return {
        label: "Unverified Degraded Order Book",
        cls: "badge-insufficient",
      };
    }
    if (verdict === "UNAVAILABLE_MEASUREMENT") {
      return {
        label: "Measurement Unavailable",
        cls: "badge-insufficient",
      };
    }
    return {
      label: "No Visible Closing Book Depth",
      cls: "badge-insufficient",
    };
  }

  function parseFiniteNumber(value) {
    if (value === null || value === undefined || value === "") return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function formatPerpsLeverageLabel(value) {
    const n = parseFiniteNumber(value);
    return n !== null ? `${n}x` : "Unavailable";
  }

  function formatPerpsSpreadBpsLabel(value, unavailableLabel = "—") {
    const n = parseFiniteNumber(value);
    return n !== null ? `${n.toFixed(2)} bps` : unavailableLabel;
  }

  function formatPerpsSpreadConditionLabel(value) {
    const n = parseFiniteNumber(value);
    if (n === null) return "Spread unavailable";
    if (n <= 5) return "Tight top-of-book spread";
    if (n <= 15) return "Moderate book spread";
    return "Wide book spread";
  }

  function formatPerpsTakerFeeInclusionText(value) {
    const n = parseFiniteNumber(value);
    return n !== null ? `incl. ${n} bps fee` : "fee unavailable";
  }

  function formatPerpsUnavailableReasonTag(status, reason) {
    if (reason === "INVALID_MARK_PRICE") {
      return "Invalid mark price";
    }
    if (
      status === "UNAVAILABLE_INVALID_TARGET" ||
      reason === "INVALID_TARGET_SIZE" ||
      reason === "TARGET_SIZE_OVERFLOW_OR_UNDERFLOW"
    ) {
      return "Invalid/overflowed target size";
    }
    if (reason === "STRESS_SCALING_OVERFLOW") {
      return "Stress scaling overflow";
    }
    if (reason === "STRESS_SCALING_INVALID_INPUT") {
      return "Invalid stress input";
    }
    if (
      status === "UNAVAILABLE_ARITHMETIC_OVERFLOW" ||
      reason === "WALK_ARITHMETIC_OVERFLOW"
    ) {
      return "Arithmetic overflow";
    }
    return "Unavailable";
  }

  function buildPerpsBookBalanceHtml(bidDepthRaw, askDepthRaw, options = {}) {
    const bidDepth = parseFiniteNumber(bidDepthRaw);
    const askDepth = parseFiniteNumber(askDepthRaw);
    const combined =
      bidDepth !== null &&
      askDepth !== null &&
      Number.isFinite(bidDepth + askDepth)
        ? bidDepth + askDepth
        : null;
    const showCompactUsd = Boolean(options.showCompactUsd);
    const trackStyle = options.trackStyle ? ` style="${options.trackStyle}"` : "";
    const labelsStyle = options.labelsStyle
      ? ` style="${options.labelsStyle}"`
      : "";

    if (combined === null) {
      const bidText = showCompactUsd
        ? `Bids <strong>—</strong> (${esc(fmtCompactUsd(bidDepth))})`
        : "Bids <strong>—</strong>";
      const askText = showCompactUsd
        ? `Asks <strong>—</strong> (${esc(fmtCompactUsd(askDepth))})`
        : "Asks <strong>—</strong>";
      return {
        available: false,
        empty: false,
        bidDepth,
        askDepth,
        bidPct: null,
        askPct: null,
        labelsHtml: `<div class="book-balance-labels"${labelsStyle}><span class="book-balance-bid-txt">${bidText}</span><span class="book-balance-ask-txt">${askText}</span></div>`,
        trackHtml: `<div class="book-balance-track book-balance-unavailable"${trackStyle} role="img" aria-label="Order-book depth balance unavailable (numeric overflow)"><span class="tag-sm tag-excl">Balance unavailable</span></div>`,
        compactTrackHtml: `<div class="book-balance-track book-balance-unavailable"${trackStyle} role="img" aria-label="Order-book depth balance unavailable (numeric overflow)"></div>`,
        summaryHtml:
          options.bidLevelsCount !== undefined &&
          options.askLevelsCount !== undefined
            ? `${esc(String(options.bidLevelsCount))} bids · ${esc(String(options.askLevelsCount))} asks · <span class="tag-sm tag-excl">Depth balance unavailable</span>`
            : `<span class="tag-sm tag-excl">Depth balance unavailable (numeric overflow)</span>`,
      };
    }

    if (combined <= 0) {
      const bidText = showCompactUsd
        ? `Bids <strong>0%</strong> (${esc(fmtCompactUsd(0))})`
        : "Bids <strong>0%</strong>";
      const askText = showCompactUsd
        ? `Asks <strong>0%</strong> (${esc(fmtCompactUsd(0))})`
        : "Asks <strong>0%</strong>";
      return {
        available: true,
        empty: true,
        bidDepth: 0,
        askDepth: 0,
        bidPct: 0,
        askPct: 0,
        labelsHtml: `<div class="book-balance-labels"${labelsStyle}><span class="book-balance-bid-txt">${bidText}</span><span class="book-balance-ask-txt">${askText}</span></div>`,
        trackHtml: `<div class="book-balance-track"${trackStyle} role="img" aria-label="No resting bid or ask depth (0% / 0%)"></div>`,
        compactTrackHtml: `<div class="book-balance-track"${trackStyle} role="img" aria-label="No resting bid or ask depth (0% / 0%)"></div>`,
        summaryHtml:
          options.bidLevelsCount !== undefined &&
          options.askLevelsCount !== undefined
            ? `${esc(String(options.bidLevelsCount))} bids (0%) · ${esc(String(options.askLevelsCount))} asks (0%)`
            : "0% bids · 0% asks (empty book)",
      };
    }

    const bidPct = (bidDepth / combined) * 100;
    const askPct = 100 - bidPct;
    const bidText = showCompactUsd
      ? `Bids <strong>${esc(bidPct.toFixed(0))}%</strong> (${esc(fmtCompactUsd(bidDepth))})`
      : `Bids <strong>${esc(bidPct.toFixed(0))}%</strong>`;
    const askText = showCompactUsd
      ? `Asks <strong>${esc(askPct.toFixed(0))}%</strong> (${esc(fmtCompactUsd(askDepth))})`
      : `Asks <strong>${esc(askPct.toFixed(0))}%</strong>`;
    const trackHtml = `<div class="book-balance-track"${trackStyle} role="img" aria-label="Bids ${esc(bidPct.toFixed(0))}% versus Asks ${esc(askPct.toFixed(0))}%"><div class="book-balance-bid" style="width:${bidPct.toFixed(1)}%"></div><div class="book-balance-ask" style="width:${askPct.toFixed(1)}%"></div></div>`;
    return {
      available: true,
      empty: false,
      bidDepth,
      askDepth,
      bidPct,
      askPct,
      labelsHtml: `<div class="book-balance-labels"${labelsStyle}><span class="book-balance-bid-txt">${bidText}</span><span class="book-balance-ask-txt">${askText}</span></div>`,
      trackHtml,
      compactTrackHtml: trackHtml,
      summaryHtml:
        options.bidLevelsCount !== undefined &&
        options.askLevelsCount !== undefined
          ? `${esc(String(options.bidLevelsCount))} bids (${esc(bidPct.toFixed(0))}%) · ${esc(String(options.askLevelsCount))} asks (${esc(askPct.toFixed(0))}%)`
          : `Bids ${esc(bidPct.toFixed(0))}% · Asks ${esc(askPct.toFixed(0))}%`,
    };
  }

  function formatPerpsCoverageStatusLabel(exec, ctx) {
    const covPct = parseFiniteNumber(exec && exec.coverage_pct);
    const covStatus = exec && exec.coverage_status;
    const reason = exec && exec.measurement_reason;
    const isSanitizedSubset =
      exec &&
      (exec.coverage_trust_status === "UNVERIFIED_SANITIZED_SUBSET" ||
        exec.coverage_status === "UNVERIFIED_SANITIZED_DEPTH" ||
        exec.cost_basis_scope === "SANITIZED_SUBSET_ONLY");
    if (
      covPct === null ||
      covStatus === "UNAVAILABLE_INVALID_TARGET" ||
      covStatus === "UNAVAILABLE_ARITHMETIC_OVERFLOW"
    ) {
      if (reason === "INVALID_MARK_PRICE") {
        return "Coverage unavailable (invalid or non-finite mark price)";
      }
      if (
        covStatus === "UNAVAILABLE_INVALID_TARGET" ||
        reason === "INVALID_TARGET_SIZE" ||
        reason === "TARGET_SIZE_OVERFLOW_OR_UNDERFLOW"
      ) {
        return "Coverage unavailable (invalid or overflowed target size)";
      }
      if (
        covStatus === "UNAVAILABLE_ARITHMETIC_OVERFLOW" ||
        reason === "WALK_ARITHMETIC_OVERFLOW"
      ) {
        return "Coverage unavailable (book-walk arithmetic overflow)";
      }
      if (isSanitizedSubset) {
        return "Coverage unavailable (unverified sanitized subset)";
      }
      if (ctx && ctx.opposite_side_corrupted) {
        return "Coverage unavailable · whole book degraded (opposite side corrupted)";
      }
      return "Coverage unavailable (numeric overflow or missing data)";
    }
    if (isSanitizedSubset) {
      if (covPct <= 0 || exec.coverage_status === "ZERO_DEPTH") {
        return "ZERO usable sanitized depth (unverified — closing-side levels discarded/overflowed)";
      }
      if (exec.sanitized_subset_covers_position || covPct >= 100) {
        return "100% of sanitized subset · unverified (not authoritative full-book coverage)";
      }
      return "Partial sanitized subset · unverified (not authoritative full-book coverage)";
    }
    if (ctx && ctx.opposite_side_corrupted) {
      if (exec && (exec.coverage_status === "ZERO_DEPTH" || covPct <= 0)) {
        return "No visible closing book depth · whole book degraded (opposite side corrupted)";
      }
      if (exec && exec.sufficient_visible_depth) {
        return "Closing side clean (100% covered) · whole book degraded (mid/spread suppressed)";
      }
      return "Partial closing-side depth · whole book degraded (mid/spread suppressed)";
    }
    if (exec && (exec.coverage_status === "ZERO_DEPTH" || covPct <= 0)) {
      return "No visible closing book depth (clean empty side)";
    }
    if (exec && exec.sufficient_visible_depth) {
      return "Sufficient visible book depth";
    }
    return "PARTIAL visible book depth";
  }

  function formatPerpsCoverageKpiSub(exec, conc, ctx) {
    const baseSummary = `${fmtCompactUsd(conc && conc.total_visible_closing_depth_usd)} across ${String(conc ? conc.visible_levels_count : 0)} lvls`;
    const covPct = parseFiniteNumber(exec && exec.coverage_pct);
    const covStatus = exec && exec.coverage_status;
    const reason = exec && exec.measurement_reason;
    const isSanitizedSubset =
      exec &&
      (exec.coverage_trust_status === "UNVERIFIED_SANITIZED_SUBSET" ||
        exec.coverage_status === "UNVERIFIED_SANITIZED_DEPTH" ||
        exec.cost_basis_scope === "SANITIZED_SUBSET_ONLY");
    if (
      covPct === null ||
      covStatus === "UNAVAILABLE_INVALID_TARGET" ||
      covStatus === "UNAVAILABLE_ARITHMETIC_OVERFLOW"
    ) {
      const reasonTag = formatPerpsUnavailableReasonTag(covStatus, reason);
      if (reasonTag !== "Unavailable") {
        return `Coverage unavailable · ${reasonTag} · ${baseSummary}`;
      }
      if (isSanitizedSubset) {
        return `Coverage unavailable · sanitized subset · unverified · ${baseSummary}`;
      }
      if (ctx && ctx.opposite_side_corrupted) {
        return `Coverage unavailable · whole book degraded · ${baseSummary}`;
      }
      return `Coverage unavailable · ${baseSummary}`;
    }
    if (isSanitizedSubset) {
      if (covPct <= 0 || exec.coverage_status === "ZERO_DEPTH") {
        return `0 usable sanitized depth after corruption · ${baseSummary}`;
      }
      if (exec.sanitized_subset_covers_position || covPct >= 100) {
        return `100% of sanitized subset · unverified · ${baseSummary}`;
      }
      return `Sanitized subset · unverified · ${baseSummary}`;
    }
    if (ctx && ctx.opposite_side_corrupted) {
      return `Closing side clean · whole book degraded · ${baseSummary}`;
    }
    return baseSummary;
  }

  function buildPerpsDepthLadderRowsHtml(depthLadder) {
    let firstFullCoverageMarked = false;
    return (depthLadder || [])
      .map((band) => {
        const rawPct = parseFiniteNumber(band && band.covers_position_pct);
        const hasCoverage = rawPct !== null;
        const pct = rawPct !== null ? Math.min(100, Math.max(0, rawPct)) : 0;
        const isSanitized = Boolean(band && band.is_sanitized_subset);
        const isFirstFullClean =
          hasCoverage &&
          !isSanitized &&
          !firstFullCoverageMarked &&
          rawPct >= 100;
        if (isFirstFullClean) firstFullCoverageMarked = true;
        const barCls = !hasCoverage
          ? "depth-bar-fill depth-bar-warn"
          : isSanitized
            ? pct >= 100
              ? "depth-bar-fill depth-bar-warn"
              : "depth-bar-fill depth-bar-risk"
            : pct >= 100
              ? "depth-bar-fill"
              : pct >= 50
                ? "depth-bar-fill depth-bar-warn"
                : "depth-bar-fill depth-bar-risk";
        const badgeHtml = !hasCoverage
          ? ' <span class="tag-sm tag-excl">Unavailable (numeric overflow)</span>'
          : isSanitized
            ? rawPct >= 100
              ? ' <span class="tag-sm tag-excl">100% of sanitized subset · unverified</span>'
              : rawPct <= 0
                ? ' <span class="tag-sm tag-excl">0% usable (corrupted book)</span>'
                : ' <span class="tag-sm tag-excl">Sanitized subset · unverified</span>'
            : isFirstFullClean
              ? ' <span class="tag-sm tag-clean">100% Covered</span>'
              : "";
        return `
          <tr${isFirstFullClean ? ' class="row-coverage-met"' : ""}>
            <td>
              <strong>${esc(band.band_label)}</strong>${badgeHtml}
            </td>
            <td class="mono num-col">${esc(fmtUsd(band.notional_usd, 0))}</td>
            <td class="mono num-col">${esc(String(band.levels_count))}</td>
            <td>
              <div class="depth-bar-cell">
                <div class="depth-bar-track"><div class="${barCls}" style="width:${pct.toFixed(1)}%"></div></div>
                <span class="mono num-col" style="min-width:52px;">${rawPct !== null ? `${esc(rawPct.toFixed(1))}%` : "—"}</span>
              </div>
            </td>
          </tr>
        `;
      })
      .join("");
  }

  function isPerpsSanitizedCoverageRecord(rec, ctx) {
    return Boolean(
      (ctx && ctx.closing_side_depth_integrity === "UNVERIFIED_SANITIZED_SUBSET") ||
        (rec &&
          (rec.coverage_trust_status === "UNVERIFIED_SANITIZED_SUBSET" ||
            rec.coverage_status === "UNVERIFIED_SANITIZED_DEPTH" ||
            rec.cost_basis_scope === "SANITIZED_SUBSET_ONLY")),
    );
  }

  function buildPerpsSizeSensitivityRowsHtml(sizeSensitivityCurve, ctx) {
    return (sizeSensitivityCurve || [])
      .map((pt) => {
        const isCurrent = Math.abs(pt.multiplier - 1) < 0.001;
        const rawPct = parseFiniteNumber(pt && pt.coverage_pct);
        const hasPct = rawPct !== null;
        const isSanitized = isPerpsSanitizedCoverageRecord(pt, ctx);
        const oppositeCorrupted = Boolean(
          ctx && ctx.opposite_side_corrupted && !isSanitized,
        );
        const coverageQualifier = !hasPct
          ? `<div class="muted-caption"><span class="tag-sm tag-excl">${esc(formatPerpsUnavailableReasonTag(pt && pt.coverage_status, pt && pt.measurement_reason))}</span></div>`
          : isSanitized
            ? rawPct <= 0 || pt.coverage_status === "ZERO_DEPTH"
              ? '<div class="muted-caption"><span class="tag-sm tag-excl">0% usable (corrupted book)</span></div>'
              : '<div class="muted-caption"><span class="tag-sm tag-excl">Sanitized subset · unverified</span></div>'
            : pt && pt.is_book_exhausted === true
              ? '<div class="muted-caption"><span class="tag-sm tag-excl">Book exhausted · filled slice only</span></div>'
              : oppositeCorrupted
                ? '<div class="muted-caption">Whole book degraded (mid suppressed)</div>'
                : "";
        return `
          <tr${isCurrent ? ' class="row-target-highlight"' : ""}>
            <td class="mono">${esc(pt.multiplier_label)}${isCurrent ? " (Target)" : ""}</td>
            <td class="mono num-col">${esc(fmtUsd(pt.notional_usd, 0))}</td>
            <td class="mono num-col">${rawPct !== null ? `${esc(rawPct.toFixed(1))}%` : "—"}${coverageQualifier}</td>
            <td class="mono num-col">${esc(fmtPrice(pt.vwap_close_price))}</td>
            <td class="mono num-col">${esc(fmtPerpsBps(pt.total_estimated_exit_friction_bps))}</td>
            <td class="mono num-col">${esc(fmtUsd(pt.total_estimated_exit_friction_usd, 2))}</td>
          </tr>
        `;
      })
      .join("");
  }

  function buildPerpsStressRowsHtml(stressScenarios, pos, ctx, exec) {
    const parentSanitized = isPerpsSanitizedCoverageRecord(exec, ctx);
    return (stressScenarios || [])
      .map((s) => {
        const mm = s.illustrative_maintenance_margin;
        const mmMeta = perpsMmBadgeMeta(mm.status);
        const moveSign = pos.side === "long" ? "-" : "+";
        const rawPct = parseFiniteNumber(s && s.stressed_coverage_pct);
        const hasPct = rawPct !== null;
        const isSanitized =
          s.stressed_coverage_trust_status === "UNVERIFIED_SANITIZED_SUBSET" ||
          (s.stressed_coverage_trust_status === undefined && parentSanitized);
        const oppositeCorrupted = Boolean(
          ctx && ctx.opposite_side_corrupted && !isSanitized,
        );
        const rowCls =
          mm.status === "BELOW_ILLUSTRATIVE_MM"
            ? "stress-row-below"
            : mm.status === "NEAR_ILLUSTRATIVE_MM"
              ? "stress-row-near"
              : "";
        const coverageQualifier = !hasPct
          ? `<div class="muted-caption"><span class="tag-sm tag-excl">${esc(formatPerpsUnavailableReasonTag(s && s.stressed_coverage_status, s && s.stressed_measurement_reason))}</span></div>`
          : isSanitized
            ? rawPct <= 0
              ? '<div class="muted-caption"><span class="tag-sm tag-excl">0% usable (corrupted book)</span></div>'
              : '<div class="muted-caption"><span class="tag-sm tag-excl">Sanitized subset · unverified</span></div>'
            : oppositeCorrupted
              ? '<div class="muted-caption">Whole book degraded (mid suppressed)</div>'
              : "";
        return `
          <tr${rowCls ? ` class="${rowCls}"` : ""}>
            <td>
              <strong>${esc(s.label)}</strong>
              <div class="muted-caption">${esc(moveSign + s.assumptions.adverse_price_move_pct + "% price · -" + s.assumptions.book_depth_haircut_pct + "% visible depth")}</div>
            </td>
            <td class="mono num-col">${esc(fmtPrice(s.stressed_mark_price))}</td>
            <td class="mono num-col">${rawPct !== null ? `${esc(rawPct.toFixed(1))}%` : "—"}${coverageQualifier}</td>
            <td class="mono num-col">${esc(fmtPerpsBps(s.stressed_close_cost_vs_mid_bps))}</td>
            <td class="mono num-col ${s.stressed_unrealized_pnl_usd !== null && s.stressed_unrealized_pnl_usd < 0 ? "neg" : s.stressed_unrealized_pnl_usd !== null ? "pos" : ""}">${esc(fmtSignedUsd(s.stressed_unrealized_pnl_usd))}</td>
            <td class="mono num-col ${s.stressed_estimated_equity_usd !== null && s.stressed_estimated_equity_usd <= 0 ? "neg" : ""}">${esc(fmtUsd(s.stressed_estimated_equity_usd, 0))}</td>
            <td>
              <span class="badge ${mmMeta.cls}">${esc(mmMeta.label)}</span>
              <div class="muted-caption mono">Buffer: ${esc(fmtSignedUsd(mm.estimated_buffer_above_maintenance_usd))}</div>
            </td>
          </tr>
        `;
      })
      .join("");
  }

  function formatPerpsTvStatusLineHtml(pt, ctx, pos) {
    if (!pt) return "";
    const isTarget = Math.abs(pt.multiplier - 1) < 0.001;
    const rawPct = parseFiniteNumber(pt.coverage_pct);
    const isSanitized = isPerpsSanitizedCoverageRecord(pt, ctx);
    const oppositeCorrupted = Boolean(
      ctx && ctx.opposite_side_corrupted && !isSanitized,
    );
    const coverageValHtml = rawPct !== null ? `${esc(rawPct.toFixed(1))}%` : "—";
    const coverageQualifier =
      rawPct === null
        ? ` <span class="tag-sm tag-excl">${esc(
            formatPerpsUnavailableReasonTag(
              pt.coverage_status,
              pt.measurement_reason,
            ) !== "Unavailable"
              ? formatPerpsUnavailableReasonTag(
                  pt.coverage_status,
                  pt.measurement_reason,
                )
              : isSanitized
                ? "Unavailable · sanitized subset"
                : "Unavailable",
          )}</span>`
        : isSanitized
          ? rawPct <= 0 || pt.coverage_status === "ZERO_DEPTH"
            ? ' <span class="tag-sm tag-excl">0% usable (corrupted book)</span>'
            : ' <span class="tag-sm tag-excl">Sanitized subset · unverified</span>'
          : oppositeCorrupted
            ? ' <span class="muted-caption">(whole book degraded · mid suppressed)</span>'
            : "";
    return `
      <span><strong>${esc(ctx.symbol)} ${esc(pos.side.toUpperCase())}</strong> · ${esc(pt.multiplier_label)}${isTarget ? " Target" : ""} (<strong>${esc(fmtUsd(pt.notional_usd, 0))}</strong>)</span>
      <span>Friction <strong>${esc(fmtPerpsBps(pt.total_estimated_exit_friction_bps))}</strong> · Cost <strong>${esc(fmtUsd(pt.total_estimated_exit_friction_usd, 2))}</strong> · Coverage <strong>${coverageValHtml}</strong>${coverageQualifier} · VWAP <strong>${esc(fmtPrice(pt.vwap_close_price))}</strong></span>
    `;
  }

  function perpsMmBadgeMeta(status) {
    if (status === "ABOVE_ILLUSTRATIVE_MM") {
      return { label: "Above Illustrative MM", cls: "badge-limited" };
    }
    if (status === "NEAR_ILLUSTRATIVE_MM") {
      return { label: "Near Illustrative MM", cls: "badge-exploratory" };
    }
    if (status === "UNAVAILABLE") {
      return { label: "Unavailable (Overflow)", cls: "badge-insufficient" };
    }
    return { label: "Below Illustrative MM", cls: "badge-insufficient" };
  }

  function updatePerpsBannerFromFreshness(freshnessStatus) {
    if (freshnessStatus === "live") {
      state.perpsBannerState = "perps-live";
    } else if (freshnessStatus === "stale") {
      state.perpsBannerState = "perps-stale";
    } else {
      state.perpsBannerState = "perps-unavailable";
    }
    if (state.activeView === "perps") {
      syncTopModeBanner(state.perpsBannerState);
    }
  }

  function setPerpsSide(side) {
    state.perpsSelectedSide = side === "short" ? "short" : "long";
    if (el.perpsSideLong) {
      const isLong = state.perpsSelectedSide === "long";
      el.perpsSideLong.classList.toggle("active", isLong);
      el.perpsSideLong.setAttribute("aria-checked", String(isLong));
    }
    if (el.perpsSideShort) {
      const isShort = state.perpsSelectedSide === "short";
      el.perpsSideShort.classList.toggle("active", isShort);
      el.perpsSideShort.setAttribute("aria-checked", String(isShort));
    }
    syncPerpsFormIndicators();
    renderLiveOrderbookPane();
  }

  function getPerpsPayloadSignature(payload) {
    return JSON.stringify({
      symbol: payload.symbol,
      side: payload.side,
      notional_usd: payload.notional_usd,
      entry_price: payload.entry_price ?? null,
      leverage: payload.leverage ?? null,
      collateral_usd: payload.collateral_usd ?? null,
    });
  }

  function syncPerpsFormIndicators() {
    const sym = (
      (el.perpsMarketSelect && el.perpsMarketSelect.value) ||
      state.perpsSelectedSymbol ||
      "SOL"
    ).trim();
    const notionalVal = (
      (el.perpsNotionalInput && el.perpsNotionalInput.value) ||
      ""
    ).trim();
    const collatVal = (
      (el.perpsCollateralInput && el.perpsCollateralInput.value) ||
      ""
    ).trim();
    const levVal = (
      (el.perpsLeverageInput && el.perpsLeverageInput.value) ||
      ""
    ).trim();

    for (const btn of document.querySelectorAll("[data-perp-sym]")) {
      btn.classList.toggle("active", btn.dataset.perpSym === sym);
    }
    for (const btn of document.querySelectorAll("[data-perp-notional]")) {
      btn.classList.toggle("active", btn.dataset.perpNotional === notionalVal);
    }
    for (const btn of document.querySelectorAll("[data-perp-lev]")) {
      btn.classList.toggle(
        "active",
        collatVal.length === 0 && btn.dataset.perpLev === levVal,
      );
    }

    updatePerpsPositionPreview();

    if (el.perpsStaleNotice) {
      if (!state.perpsAssessment || !state.perpsLastSubmittedSignature) {
        el.perpsStaleNotice.classList.add("hidden");
        el.perpsStaleNotice.innerHTML = "";
        return;
      }
      const currentPayload = buildPerpsPayloadFromForm();
      const currentSig = getPerpsPayloadSignature(currentPayload);
      if (currentSig !== state.perpsLastSubmittedSignature) {
        const shownPos = state.perpsAssessment.position;
        const shownSym = state.perpsAssessment.market_context.symbol;
        el.perpsStaleNotice.innerHTML = `
          <span>
            <strong>Inputs changed:</strong> Showing <strong>${esc(shownSym)} ${esc(shownPos.side.toUpperCase())} ${esc(fmtUsd(shownPos.notional_usd, 0))}</strong> — click to recalculate for <strong>${esc(currentPayload.symbol)} ${esc(currentPayload.side.toUpperCase())} ${esc(fmtUsd(currentPayload.notional_usd, 0))}</strong>.
          </span>
          <button type="button" id="perps-recalc-now-btn" class="btn btn-primary">
            Recalculate Now
          </button>
        `;
        el.perpsStaleNotice.classList.remove("hidden");
        const recalcBtn = document.getElementById("perps-recalc-now-btn");
        if (recalcBtn) {
          recalcBtn.addEventListener("click", async () => {
            const p = buildPerpsPayloadFromForm();
            state.perpsSelectedSymbol = p.symbol;
            await loadPerpsMarketTelemetry(p.symbol);
            await submitPerpsAssessment(p);
          });
        }
      } else {
        el.perpsStaleNotice.classList.add("hidden");
        el.perpsStaleNotice.innerHTML = "";
      }
    }
  }

  function renderPerpsMarketDropdown() {
    if (!el.perpsMarketSelect) return;
    if (!state.perpsMarkets || state.perpsMarkets.length === 0) {
      el.perpsMarketSelect.innerHTML = `<option value="SOL">SOL · Phoenix Perpetual</option>`;
      return;
    }
    const cryptoMarkets = state.perpsMarkets.filter(
      (m) => m.asset_class === "crypto",
    );
    const otherMarkets = state.perpsMarkets.filter(
      (m) => m.asset_class !== "crypto",
    );

    const optHtml = (m) =>
      `<option value="${esc(m.symbol)}"${m.symbol === state.perpsSelectedSymbol ? " selected" : ""}>${esc(m.symbol)} · ${esc(m.name)} (${esc(String(m.max_leverage))}x)</option>`;

    let html = "";
    if (cryptoMarkets.length > 0) {
      html += `<optgroup label="Active Crypto Perpetuals (${cryptoMarkets.length})">${cryptoMarkets.map(optHtml).join("")}</optgroup>`;
    }
    if (otherMarkets.length > 0) {
      html += `<optgroup label="Other Active Phoenix Markets (${otherMarkets.length})">${otherMarkets.map(optHtml).join("")}</optgroup>`;
    }
    el.perpsMarketSelect.innerHTML = html;
    el.perpsMarketSelect.value = state.perpsSelectedSymbol;
  }

  function fmtCompactUsd(value) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) {
      return "—";
    }
    const n = Number(value);
    const abs = Math.abs(n);
    const sign = n < 0 ? "-" : "";
    if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
    if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}k`;
    return `${sign}$${abs.toFixed(0)}`;
  }

  function fmtBaseSize(value) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) {
      return "—";
    }
    const n = Number(value);
    if (n >= 1000) return n.toLocaleString(undefined, { maximumFractionDigits: 1 });
    if (n >= 10) return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
    return n.toLocaleString(undefined, { maximumFractionDigits: 4 });
  }

  function fmtTimeUtcShort(isoStr) {
    if (!isoStr || typeof isoStr !== "string") return "—";
    const tIdx = isoStr.indexOf("T");
    if (tIdx === -1) return isoStr;
    return `${isoStr.slice(tIdx + 1, tIdx + 9)} UTC`;
  }

  function renderPerpsTelemetryBar(snapshot) {
    if (!el.perpsMarketBar) return;
    if (!snapshot) {
      el.perpsMarketBar.innerHTML = `<p class="empty-inline" style="padding:14px 20px;">Select a Phoenix perpetual market to inspect live order-book depth, mark price, and funding.</p>`;
      return;
    }
    const df = snapshot.data_freshness || {};
    const funding = snapshot.funding || {};
    const risk = snapshot.risk_parameters || {};
    const fundingText =
      funding.available && funding.latest_rate_pct_per_interval !== null
        ? `${funding.latest_rate_pct_per_interval}% / ${Math.round((funding.interval_seconds || 3600) / 3600)}h`
        : "Unavailable";
    const fundingSub =
      funding.available && funding.annualized_rate_pct_est !== null
        ? `Est. ${funding.annualized_rate_pct_est}% APR`
        : funding.warning || "Non-fatal funding feed notice";

    const marketBalance = buildPerpsBookBalanceHtml(
      snapshot.total_bid_depth_usd,
      snapshot.total_ask_depth_usd,
      {
        trackStyle: "margin-top:4px;height:5px;",
        bidLevelsCount: snapshot.bid_levels_count,
        askLevelsCount: snapshot.ask_levels_count,
      },
    );
    const bidDepth = marketBalance.bidDepth;
    const askDepth = marketBalance.askDepth;

    if (el.perpsMarketFreshnessMeta) {
      el.perpsMarketFreshnessMeta.innerHTML = `
        ${freshnessBadgeHtml(df.freshness_status, df.age_seconds)}
        <span><code>perp-api.phoenix.trade</code></span>
        <span>Slot <strong>#${esc(String(snapshot.orderbook_slot))}</strong></span>
        <span>${esc(fmtTimeUtcShort(df.fetched_at_utc))}</span>
      `;
    }

    el.perpsMarketBar.innerHTML = `
      ${
        df.upstream_warning
          ? `<div class="alert-banner alert-warn" style="margin:12px 20px 0;">${esc(df.upstream_warning)}</div>`
          : ""
      }
      <div class="v2-metrics-grid-5">
        <div class="v2-metric-col v2-metric-mark">
          <span class="v2-metric-label">Live Mark Price · ${esc(snapshot.symbol)}</span>
          <span class="v2-metric-val">${esc(fmtPrice(snapshot.mark_price))}</span>
          <span class="v2-metric-sub">${esc(snapshot.market?.name || snapshot.symbol)} Perpetual</span>
        </div>
        <div class="v2-metric-col">
          <span class="v2-metric-label">Top of Book &amp; Spread</span>
          <span class="v2-metric-val">${esc(fmtPrice(snapshot.best_bid))} / ${esc(fmtPrice(snapshot.best_ask))}</span>
          <span class="v2-metric-sub">Spread ${esc(formatPerpsSpreadBpsLabel(snapshot.spread_bps, "—"))}</span>
        </div>
        <div class="v2-metric-col">
          <span class="v2-metric-label">Visible Liquidity (Bids / Asks)</span>
          <span class="v2-metric-val">${esc(fmtCompactUsd(bidDepth))} / ${esc(fmtCompactUsd(askDepth))}</span>
          ${marketBalance.compactTrackHtml}
          <span class="v2-metric-sub">${marketBalance.summaryHtml}</span>
        </div>
        <div class="v2-metric-col">
          <span class="v2-metric-label">Latest Funding Rate</span>
          <span class="v2-metric-val">${esc(fundingText)}</span>
          <span class="v2-metric-sub">${esc(fundingSub)}</span>
        </div>
        <div class="v2-metric-col">
          <span class="v2-metric-label">Exit Conditions &amp; Params</span>
          <span class="v2-metric-val">Max ${esc(String(risk.max_leverage))}x · ${parseFiniteNumber(snapshot.market?.taker_fee_bps) !== null ? `${esc(String(parseFiniteNumber(snapshot.market?.taker_fee_bps)))} bps fee` : "Fee unavailable"}</span>
          <span class="v2-metric-sub">${esc(formatPerpsSpreadConditionLabel(snapshot.spread_bps))} · MMR ${parseFiniteNumber(risk.implied_single_position_mmr_pct) !== null ? `${esc(String(parseFiniteNumber(risk.implied_single_position_mmr_pct)))}%` : "Unavailable"}</span>
        </div>
      </div>
    `;
  }

  function buildLiveOrderbookLadderHtml(snap, matchingAssess, maxLevels = 8) {
    if (!snap) {
      return `<p class="empty-inline" style="padding:14px;">Select a Phoenix perpetual market to inspect resting CLOB levels.</p>`;
    }
    const ladderBalance = buildPerpsBookBalanceHtml(
      snap.total_bid_depth_usd,
      snap.total_ask_depth_usd,
      { showCompactUsd: true, labelsStyle: "margin-bottom:4px;" },
    );

    const activeSide = matchingAssess
      ? matchingAssess.position.side
      : state.perpsSelectedSide;
    const levelsConsumed = matchingAssess
      ? Number(matchingAssess.exit_execution_estimate?.levels_consumed) || 0
      : 0;

    const rawAsks = Array.isArray(snap.asks)
      ? [...snap.asks]
          .filter((lvl) => Array.isArray(lvl) && lvl[0] > 0 && lvl[1] > 0)
          .sort((a, b) => a[0] - b[0])
          .slice(0, maxLevels)
      : [];
    const rawBids = Array.isArray(snap.bids)
      ? [...snap.bids]
          .filter((lvl) => Array.isArray(lvl) && lvl[0] > 0 && lvl[1] > 0)
          .sort((a, b) => b[0] - a[0])
          .slice(0, maxLevels)
      : [];

    let askCum = 0;
    const askRowsData = rawAsks.map(([price, size], idx) => {
      askCum += price * size;
      return {
        price,
        size,
        cumUsd: askCum,
        consumed: activeSide === "short" && idx < levelsConsumed,
      };
    });
    const maxAskCum = Math.max(1, askCum);
    const asksDisplay = [...askRowsData].reverse();

    let bidCum = 0;
    const bidsDisplay = rawBids.map(([price, size], idx) => {
      bidCum += price * size;
      return {
        price,
        size,
        cumUsd: bidCum,
        consumed: activeSide === "long" && idx < levelsConsumed,
      };
    });
    const maxBidCum = Math.max(1, bidCum);

    const asksHtml =
      asksDisplay.length > 0
        ? asksDisplay
            .map((r) => {
              const barW = Math.min(100, (r.cumUsd / maxAskCum) * 100);
              const askTitle = `${r.consumed ? "Walked by hypothetical Short close · " : ""}Ask ${fmtPrice(r.price)} · Size ${fmtBaseSize(r.size)} ${snap.symbol} · Cum. ${fmtUsd(r.cumUsd, 0)}`;
              return `
                <div class="ob-row${r.consumed ? " ob-row-consumed-ask" : ""}" title="${esc(askTitle)}">
                  <div class="ob-depth-fill ob-ask-fill" style="width:${barW.toFixed(1)}%"></div>
                  <span class="ob-col-price ob-price-ask">${esc(fmtPrice(r.price))}</span>
                  <span class="ob-col-size">${esc(fmtBaseSize(r.size))}</span>
                  <span class="ob-col-cum">${esc(fmtCompactUsd(r.cumUsd))}</span>
                </div>
              `;
            })
            .join("")
        : `<p class="empty-inline" style="padding:10px;">No visible resting asks.</p>`;

    const bidsHtml =
      bidsDisplay.length > 0
        ? bidsDisplay
            .map((r) => {
              const barW = Math.min(100, (r.cumUsd / maxBidCum) * 100);
              const bidTitle = `${r.consumed ? "Walked by hypothetical Long close · " : ""}Bid ${fmtPrice(r.price)} · Size ${fmtBaseSize(r.size)} ${snap.symbol} · Cum. ${fmtUsd(r.cumUsd, 0)}`;
              return `
                <div class="ob-row${r.consumed ? " ob-row-consumed-bid" : ""}" title="${esc(bidTitle)}">
                  <div class="ob-depth-fill ob-bid-fill" style="width:${barW.toFixed(1)}%"></div>
                  <span class="ob-col-price ob-price-bid">${esc(fmtPrice(r.price))}</span>
                  <span class="ob-col-size">${esc(fmtBaseSize(r.size))}</span>
                  <span class="ob-col-cum">${esc(fmtCompactUsd(r.cumUsd))}</span>
                </div>
              `;
            })
            .join("")
        : `<p class="empty-inline" style="padding:10px;">No visible resting bids.</p>`;

    return `
      <div class="ob-col-heads">
        <span>Price (USD)</span>
        <span>Size (${esc(snap.symbol)})</span>
        <span>Cum. USD</span>
      </div>
      <div class="ob-levels-list" aria-label="Resting Phoenix ask levels">${asksHtml}</div>
      <div class="ob-spread-bar">
        <div>
          <span class="ob-spread-mark">${esc(fmtPrice(snap.mark_price))}</span>
          <span class="muted-caption" style="margin-left:6px;">Spread ${esc(formatPerpsSpreadBpsLabel(snap.spread_bps, "—"))}</span>
        </div>
        <span class="tag-sm ${activeSide === "long" ? "tag-clean" : "tag-excl"}">
          ${activeSide === "long" ? "SELLING BIDS" : "BUYING ASKS"}
        </span>
      </div>
      <div class="ob-levels-list" aria-label="Resting Phoenix bid levels">${bidsHtml}</div>
      <div class="ob-footer-strip">
        ${ladderBalance.labelsHtml}
        ${ladderBalance.trackHtml}
        <p class="ob-footer-note">
          Top ${maxLevels} resting levels per side · Highlighted bar = levels walked by hypothetical close · Not guaranteed fills.
        </p>
      </div>
    `;
  }

  function renderLiveOrderbookPane() {
    // Re-render current assessment tabs if open so closing-side highlights stay synced
    if (state.perpsAssessment && state.perpsSnapshot) {
      const obSlots = document.querySelectorAll("[data-v2-ob-levels]");
      for (const slot of obSlots) {
        const count = Number(slot.getAttribute("data-v2-ob-levels")) || 7;
        const matchingAssess =
          state.perpsAssessment.market_context?.symbol === state.perpsSnapshot.symbol
            ? state.perpsAssessment
            : null;
        slot.innerHTML = buildLiveOrderbookLadderHtml(
          state.perpsSnapshot,
          matchingAssess,
          count,
        );
      }
    }
  }

  function renderPerpsUnavailableState(message, onRetry) {
    updatePerpsBannerFromFreshness("unavailable");
    if (el.perpsMarketFreshnessMeta) {
      el.perpsMarketFreshnessMeta.innerHTML = `<span class="badge badge-unavailable">PHOENIX UNAVAILABLE</span>`;
    }
    if (el.perpsMarketBar) {
      el.perpsMarketBar.innerHTML = `
        <div class="error-retry-row" style="padding:14px 20px;width:100%;">
          <div>
            <span class="badge badge-unavailable" style="margin-right:8px;">PHOENIX UNAVAILABLE</span>
            <span>${esc(message)}</span>
          </div>
          <button type="button" id="perps-bar-retry-btn" class="btn btn-secondary btn-compact">Retry Fetch</button>
        </div>
      `;
      const btn = document.getElementById("perps-bar-retry-btn");
      if (btn && onRetry) btn.addEventListener("click", onRetry);
    }
  }

  function updatePerpsPositionPreview() {
    const sym = (
      (el.perpsMarketSelect && el.perpsMarketSelect.value) ||
      state.perpsSelectedSymbol ||
      "SOL"
    ).trim();
    const mktMeta = (state.perpsMarkets || []).find((m) => m.symbol === sym);
    const maxLev =
      (state.perpsSnapshot &&
        state.perpsSnapshot.symbol === sym &&
        state.perpsSnapshot.risk_parameters?.max_leverage) ||
      (mktMeta && mktMeta.max_leverage) ||
      25;
    if (el.perpsLeverageLabel) {
      el.perpsLeverageLabel.textContent = `Leverage (1x – ${maxLev}x Phoenix max)`;
    }

    const notional = Number(
      ((el.perpsNotionalInput && el.perpsNotionalInput.value) || "").trim(),
    );
    if (!Number.isFinite(notional) || notional <= 0) {
      if (el.perpsPreviewBase) el.perpsPreviewBase.textContent = "—";
      if (el.perpsPositionPreview) el.perpsPositionPreview.textContent = "Enter notional >= $10";
      return;
    }

    const collatRaw = (
      (el.perpsCollateralInput && el.perpsCollateralInput.value) ||
      ""
    ).trim();
    const levRaw = (
      (el.perpsLeverageInput && el.perpsLeverageInput.value) ||
      ""
    ).trim();
    let estCollateral = null;
    if (collatRaw.length > 0 && Number.isFinite(Number(collatRaw)) && Number(collatRaw) > 0) {
      estCollateral = Number(collatRaw);
    } else if (levRaw.length > 0 && Number.isFinite(Number(levRaw)) && Number(levRaw) >= 1) {
      estCollateral = notional / Number(levRaw);
    }

    const mark =
      state.perpsSnapshot && state.perpsSnapshot.symbol === sym
        ? Number(state.perpsSnapshot.mark_price)
        : null;

    if (el.perpsPreviewBase) {
      if (mark && Number.isFinite(mark) && mark > 0) {
        const baseUnits = notional / mark;
        el.perpsPreviewBase.textContent = `~${fmtBaseSize(baseUnits)} ${sym}`;
      } else {
        el.perpsPreviewBase.textContent = "—";
      }
    }
    if (el.perpsPositionPreview) {
      el.perpsPositionPreview.textContent =
        estCollateral !== null
          ? `${fmtUsd(estCollateral, 0)} USDC`
          : `${fmtUsd(notional, 0)} notional`;
    }
    if (el.perpsPreviewSide) {
      el.perpsPreviewSide.textContent =
        state.perpsSelectedSide === "short"
          ? "Resting Asks (Buy)"
          : "Resting Bids (Sell)";
    }
  }

  function renderPerpsSizeSensitivitySvg(curve, metricKey = state.perpsChartMetric) {
    if (!Array.isArray(curve) || curve.length === 0) {
      return `<p class="empty-inline">No size sensitivity points available.</p>`;
    }
    const isMobileChart =
      typeof window !== "undefined" && window.innerWidth <= 640;
    const width = isMobileChart ? 430 : 880;
    const height = isMobileChart ? 248 : 296;
    const padL = isMobileChart ? 10 : 22;
    const padR = isMobileChart ? 68 : 92; // TradingView-style right-aligned tabular Y-axis scale
    const padT = isMobileChart ? 28 : 34;
    const padB = isMobileChart ? 52 : 58;
    const innerW = width - padL - padR;
    const innerH = height - padT - padB;
    const chartFont =
      "'Segoe UI Variable Text', Inter, system-ui, -apple-system, 'Segoe UI', sans-serif";
    const axisFontSz = isMobileChart ? 10 : 10.5;
    const valFontSz = isMobileChart ? 11 : 11.5;
    const xLabelFontSz = isMobileChart ? 10.5 : 11.5;
    const xSubFontSz = isMobileChart ? 9.5 : 10.5;

    const getVal = (p) => {
      if (metricKey === "cost_usd") {
        return parseFiniteNumber(p.total_estimated_exit_friction_usd);
      }
      if (metricKey === "coverage_pct") {
        return parseFiniteNumber(p.coverage_pct);
      }
      return parseFiniteNumber(p.total_estimated_exit_friction_bps);
    };

    const formatAxisTick = (v) => {
      if (metricKey === "cost_usd") return fmtCompactUsd(v);
      if (metricKey === "coverage_pct") return `${v.toFixed(0)}%`;
      return `${v.toFixed(1)} bps`;
    };

    const formatPointVal = (p) => {
      const v = getVal(p);
      if (v === null) {
        return metricKey === "coverage_pct" ? "—" : "N/A";
      }
      if (metricKey === "cost_usd") {
        return fmtUsd(v, 0);
      }
      if (metricKey === "coverage_pct") {
        return `${v.toFixed(1)}%`;
      }
      return `${v.toFixed(1)} bps`;
    };

    const finiteVals = curve.map(getVal).filter((v) => v !== null);
    const maxVal =
      metricKey === "coverage_pct"
        ? 105
        : Math.max(metricKey === "cost_usd" ? 10 : 10, ...finiteVals) * 1.22;
    const barSlot = innerW / curve.length;
    const barW = isMobileChart
      ? Math.min(36, Math.max(24, barSlot * 0.48))
      : Math.min(58, Math.max(30, barSlot * 0.38));

    const targetPoint = curve.find((p) => Math.abs(p.multiplier - 1) < 0.001);
    const targetVal = targetPoint ? getVal(targetPoint) : null;

    const yTicks = [0, 0.25, 0.5, 0.75, 1];
    const gridLines = yTicks
      .map((t) => {
        const y = padT + innerH * (1 - t);
        const tickVal = metricKey === "coverage_pct" ? 100 * t : maxVal * t;
        return `
          <line x1="${padL}" y1="${y.toFixed(1)}" x2="${width - padR}" y2="${y.toFixed(1)}" stroke="${t === 0 ? "#cbd5e1" : "#eef2f6"}" stroke-width="${t === 0 ? "1.2" : "1"}" />
          <text x="${width - padR + (isMobileChart ? 7 : 10)}" y="${(y + 3.5).toFixed(1)}" text-anchor="start" fill="#64748b" font-size="${axisFontSz}" font-weight="500" font-family="${chartFont}" style="font-variant-numeric:tabular-nums">${esc(formatAxisTick(tickVal))}</text>
        `;
      })
      .join("");

    // Right-axis vertical border line (TradingView price-scale divider)
    const rightScaleAxis = `<line x1="${width - padR}" y1="${padT - 8}" x2="${width - padR}" y2="${padT + innerH}" stroke="#dbe2ea" stroke-width="1" />`;

    // TradingView-style pointed right-axis callout tag for 1x Target
    const targetRefMarkup =
      targetVal !== null
        ? (() => {
            const clamped = Math.min(maxVal, Math.max(0, targetVal));
            const ty = padT + innerH - (clamped / maxVal) * innerH;
            const badgeText = formatPointVal(targetPoint);
            const rx = width - padR + 6;
            const rw = padR - 8;
            return `
              <line x1="${padL}" y1="${ty.toFixed(1)}" x2="${width - padR}" y2="${ty.toFixed(1)}" stroke="#0f4c5c" stroke-width="1" stroke-dasharray="4 4" opacity="0.52" />
              <polygon points="${(width - padR + 1).toFixed(1)},${ty.toFixed(1)} ${rx.toFixed(1)},${(ty - 5.5).toFixed(1)} ${rx.toFixed(1)},${(ty + 5.5).toFixed(1)}" fill="#0f4c5c" />
              <rect x="${(rx - 0.5).toFixed(1)}" y="${(ty - 10.5).toFixed(1)}" width="${rw.toFixed(1)}" height="21" rx="4" fill="#0f4c5c" />
              <text x="${(rx + rw / 2).toFixed(1)}" y="${(ty + 3.5).toFixed(1)}" text-anchor="middle" fill="#ffffff" font-size="${axisFontSz}" font-weight="600" font-family="${chartFont}" style="font-variant-numeric:tabular-nums">${esc(badgeText)}</text>
            `;
          })()
        : "";

    const coords = curve.map((pt, idx) => {
      const cx = padL + barSlot * idx + barSlot / 2;
      const val = getVal(pt);
      const h =
        val !== null ? Math.max(4, (Math.min(maxVal, Math.max(0, val)) / maxVal) * innerH) : 0;
      const y = padT + innerH - h;
      return { pt, idx, cx, val, h, y };
    });

    const polylinePoints = coords
      .filter((c) => c.val !== null)
      .map((c) => `${c.cx.toFixed(1)},${c.y.toFixed(1)}`)
      .join(" ");

    const barsAndDots = coords
      .map(({ pt, idx, cx, val, h, y }) => {
        const x = cx - barW / 2;
        const isCurrent = Math.abs(pt.multiplier - 1) < 0.001;
        const covPct = parseFiniteNumber(pt.coverage_pct);
        const isSanitized =
          pt.coverage_trust_status === "UNVERIFIED_SANITIZED_SUBSET" ||
          pt.cost_basis_scope === "SANITIZED_SUBSET_ONLY";
        const isUnavailable = val === null || covPct === null;
        const isPartial = isUnavailable || !pt.sufficient_visible_depth || isSanitized;
        const gradId = isPartial
          ? "url(#v3BarPartial)"
          : isCurrent
            ? "url(#v3BarTarget)"
            : "url(#v3BarScaled)";
        const accent = isPartial
          ? "#b42318"
          : isCurrent
            ? "#0f4c5c"
            : "#64748b";
        const valLabel = formatPointVal(pt);
        const covQual = isSanitized ? " (sanitized subset · unverified)" : "";
        const covDisplay = covPct !== null ? `${covPct.toFixed(1)}%` : "Unavailable (—)";
        const tipText = `${pt.multiplier_label} (${fmtUsd(pt.notional_usd, 0)}): Friction ${fmtPerpsBps(pt.total_estimated_exit_friction_bps)} · Est. Cost ${fmtUsd(pt.total_estimated_exit_friction_usd, 2)} · Coverage ${covDisplay}${covQual} · VWAP ${fmtPrice(pt.vwap_close_price)}`;
        const partialTag =
          covPct === null
            ? `<text x="${cx.toFixed(1)}" y="${(height - 5).toFixed(1)}" text-anchor="middle" fill="#9f1b1b" font-size="9.5" font-weight="600" font-family="${chartFont}" style="font-variant-numeric:tabular-nums">Unavailable</text>`
            : isPartial
              ? `<text x="${cx.toFixed(1)}" y="${(height - 5).toFixed(1)}" text-anchor="middle" fill="#9f1b1b" font-size="9.5" font-weight="600" font-family="${chartFont}" style="font-variant-numeric:tabular-nums">${esc(covPct.toFixed(0))}% ${isSanitized ? "unverified" : "cov"}</text>`
              : "";
        const targetHalo =
          isCurrent && val !== null
            ? `<circle cx="${cx.toFixed(1)}" cy="${y.toFixed(1)}" r="8.5" fill="rgba(15, 76, 92, 0.14)" />`
            : "";
        const barAndDotMarkup =
          val !== null
            ? `
            <rect class="tv-bar-rect" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${gradId}" />
            <line x1="${(x + 1).toFixed(1)}" y1="${(y + 1).toFixed(1)}" x2="${(x + barW - 1).toFixed(1)}" y2="${(y + 1).toFixed(1)}" stroke="${accent}" stroke-width="${isCurrent ? "2.4" : "1.8"}" stroke-linecap="round" />
            ${targetHalo}
            <circle cx="${cx.toFixed(1)}" cy="${y.toFixed(1)}" r="${isCurrent ? "4.5" : "3.6"}" fill="#ffffff" stroke="${accent}" stroke-width="${isCurrent ? "2.2" : "1.9"}" />`
            : `<line x1="${x.toFixed(1)}" y1="${(padT + innerH - 4).toFixed(1)}" x2="${(x + barW).toFixed(1)}" y2="${(padT + innerH - 4).toFixed(1)}" stroke="#9f1b1b" stroke-width="1.5" stroke-dasharray="3 3" />`;

        return `
          <g class="tv-bar-hit" data-tv-idx="${idx}" tabindex="0" role="graphics-symbol" aria-label="${esc(tipText)}">
            <title>${esc(tipText)}</title>
            <line class="tv-hover-guide" x1="${cx.toFixed(1)}" y1="${padT}" x2="${cx.toFixed(1)}" y2="${padT + innerH}" stroke="#0f4c5c" stroke-width="1" stroke-dasharray="2 3" />
            ${barAndDotMarkup}
            <text x="${cx.toFixed(1)}" y="${Math.max(16, (val !== null ? y : padT + innerH - 10) - 10).toFixed(1)}" text-anchor="middle" fill="${isPartial ? "#9f1b1b" : isCurrent ? "#0f4c5c" : "#0f172a"}" font-size="${valFontSz}" font-weight="${isCurrent ? "700" : "600"}" font-family="${chartFont}" style="font-variant-numeric:tabular-nums">${esc(valLabel)}</text>
            <text x="${cx.toFixed(1)}" y="${(height - 32).toFixed(1)}" text-anchor="middle" fill="${isCurrent ? "#0f4c5c" : "#334155"}" font-size="${xLabelFontSz}" font-weight="${isCurrent ? "700" : "600"}" font-family="${chartFont}" style="font-variant-numeric:tabular-nums">${esc(isCurrent ? (isMobileChart ? "1x" : "1x Target") : pt.multiplier_label)}</text>
            <text x="${cx.toFixed(1)}" y="${(height - 17).toFixed(1)}" text-anchor="middle" fill="#64748b" font-size="${xSubFontSz}" font-weight="500" font-family="${chartFont}" style="font-variant-numeric:tabular-nums">${esc(fmtCompactUsd(pt.notional_usd))}</text>
            ${partialTag}
          </g>
        `;
      })
      .join("");

    return `
      <div class="tv-svg-wrap">
        <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Position-size sensitivity analytical chart from 0.25x to 4x">
          <defs>
            <linearGradient id="v3BarTarget" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#0f4c5c" stop-opacity="0.18" />
              <stop offset="100%" stop-color="#0f4c5c" stop-opacity="0.025" />
            </linearGradient>
            <linearGradient id="v3BarScaled" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#64748b" stop-opacity="0.14" />
              <stop offset="100%" stop-color="#64748b" stop-opacity="0.02" />
            </linearGradient>
            <linearGradient id="v3BarPartial" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#b42318" stop-opacity="0.18" />
              <stop offset="100%" stop-color="#b42318" stop-opacity="0.025" />
            </linearGradient>
          </defs>
          ${gridLines}
          ${rightScaleAxis}
          <polyline fill="none" stroke="#0f4c5c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity="0.82" points="${polylinePoints}" />
          ${targetRefMarkup}
          ${barsAndDots}
        </svg>
      </div>
    `;
  }

  function formatPerpsStrictBps(value, unavailableLabel = "Unavailable") {
    const n = readStrictFiniteNumber(value);
    if (n === null) return unavailableLabel;
    return `${(Object.is(n, -0) ? 0 : n).toFixed(2)} bps`;
  }

  function formatPerpsSignedBps(value, unavailableLabel = "Unavailable") {
    const n = readStrictFiniteNumber(value);
    if (n === null) return unavailableLabel;
    if (n === 0) return "0.00 bps";
    return `${n > 0 ? "+" : ""}${n.toFixed(2)} bps`;
  }

  function renderPerpsCostAttributionHtml(exec, ctx) {
    const e = isPlainBrowserRecord(exec) ? exec : {};
    const c = isPlainBrowserRecord(ctx) ? ctx : {};
    const halfSpread = readStrictFiniteNumber(e.half_spread_bps);
    const bookWalk = readStrictFiniteNumber(e.book_walk_impact_bps);
    const takerFeeBps = readStrictFiniteNumber(e.estimated_taker_fee_bps);
    const takerFeeUsd = readStrictFiniteNumber(e.estimated_taker_fee_usd);
    const markMidBasis = readStrictFiniteNumber(e.mark_vs_mid_basis_bps);
    const additiveTotalBps = readStrictFiniteNumber(
      e.total_estimated_exit_friction_bps,
    );
    const additiveTotalUsd = readStrictFiniteNumber(
      e.total_estimated_exit_friction_usd,
    );
    const effectiveTotalBps = readStrictFiniteNumber(
      e.effective_total_exit_friction_bps_vs_mid,
    );
    const isPartial =
      e.is_partial_fill === true || e.cost_basis_scope === "FILLED_SLICE_ONLY";
    const isSanitized =
      e.cost_basis_scope === "SANITIZED_SUBSET_ONLY" ||
      e.coverage_trust_status === "UNVERIFIED_SANITIZED_SUBSET";
    const integrity =
      typeof c.book_integrity_status === "string"
        ? c.book_integrity_status
        : "NORMAL";

    let scopeBadgeHtml = '<span class="tag-sm tag-clean">FULL POSITION ESTIMATE</span>';
    if (isPartial) {
      scopeBadgeHtml = '<span class="tag-sm tag-excl">FILLED SLICE ONLY</span>';
    } else if (isSanitized) {
      scopeBadgeHtml =
        '<span class="tag-sm tag-excl">SANITIZED SUBSET · UNVERIFIED</span>';
    } else if (
      e.cost_basis_scope === "NO_FILL" ||
      e.cost_basis_scope === "UNAVAILABLE" ||
      (halfSpread === null && bookWalk === null && additiveTotalBps === null)
    ) {
      scopeBadgeHtml = '<span class="tag-sm tag-excl">ATTRIBUTION UNAVAILABLE</span>';
    }

    const feeDisplay =
      takerFeeBps !== null
        ? takerFeeUsd !== null
          ? `${formatPerpsStrictBps(takerFeeBps)} (${fmtUsd(takerFeeUsd, 2)})`
          : formatPerpsStrictBps(takerFeeBps)
        : "Unavailable";

    const additiveTotalDisplay =
      additiveTotalBps !== null
        ? additiveTotalUsd !== null
          ? `${formatPerpsStrictBps(additiveTotalBps)} (${fmtUsd(additiveTotalUsd, 2)})`
          : formatPerpsStrictBps(additiveTotalBps)
        : "Unavailable";

    const partialNoticeHtml = isPartial
      ? `<div class="v4-model-distinction-bar" role="note" style="margin-top:10px;">
          <strong>Partial-Fill Scope:</strong> Visible closing depth covers only part of the requested size. All four cost components and total friction figures apply strictly to the <strong>filled slice only</strong>; the unfilled tail is excluded.
        </div>`
      : "";

    const integrityNoticeHtml =
      integrity !== "NORMAL"
        ? `<p class="muted-caption" style="margin-top:8px;">Midpoint-relative attribution components are unavailable because whole-book integrity is <code>${esc(integrity)}</code> (unavailable values are never substituted with zero).</p>`
        : "";

    return `
      <div class="v2-subcard" data-m3-section="cost-attribution">
        <div class="v2-subcard-head">
          <h4>Execution Cost Attribution (4 Components vs. Total Friction)</h4>
          ${scopeBadgeHtml}
        </div>
        <div class="v2-subcard-body">
          <div class="v2-provenance-grid">
            <div class="v2-prov-cell" data-m3-cost="half-spread">
              <span>1. Half-Spread vs. Mid</span>
              <strong>${esc(formatPerpsStrictBps(halfSpread))}</strong>
              <div class="muted-caption">Top-of-book half-spread relative to mid-price</div>
            </div>
            <div class="v2-prov-cell" data-m3-cost="book-walk">
              <span>2. Book-Walk Impact vs. Mid</span>
              <strong>${esc(formatPerpsStrictBps(bookWalk))}</strong>
              <div class="muted-caption">Depth walk beyond best level (0.00 bps if single-level)</div>
            </div>
            <div class="v2-prov-cell" data-m3-cost="taker-fee">
              <span>3. Verified Taker Fee</span>
              <strong>${esc(feeDisplay)}</strong>
              <div class="muted-caption">Market taker fee applied to filled execution notional</div>
            </div>
            <div class="v2-prov-cell" data-m3-cost="mark-mid-basis">
              <span>4. Mark-vs-Mid Basis (Signed)</span>
              <strong>${esc(formatPerpsSignedBps(markMidBasis))}</strong>
              <div class="muted-caption">Close cost vs. mark minus close cost vs. mid</div>
            </div>
            <div class="v2-prov-cell" data-m3-cost="total-additive">
              <span>Total Est. Friction (Additive)</span>
              <strong>${esc(additiveTotalDisplay)}</strong>
              <div class="muted-caption">Close cost vs. mid + verified taker fee rate</div>
            </div>
            <div class="v2-prov-cell" data-m3-cost="total-effective">
              <span>Effective Friction vs. Mid</span>
              <strong>${esc(formatPerpsStrictBps(effectiveTotalBps))}</strong>
              <div class="muted-caption">Total USD friction divided by filled mid-notional</div>
            </div>
          </div>
          ${partialNoticeHtml}
          ${integrityNoticeHtml}
          <p class="muted-caption" style="margin-top:8px;">
            Deterministic read-only estimates derived from the displayed Phoenix order book and requested close size — not order execution, routing, or a guaranteed fill.
          </p>
        </div>
      </div>
    `;
  }

  function renderUniformTickGridHtml(conc) {
    const c = isPlainBrowserRecord(conc) ? conc : {};
    const status =
      typeof c.uniform_tick_grid_status === "string"
        ? c.uniform_tick_grid_status
        : null;
    const detected =
      typeof c.uniform_tick_grid_detected === "boolean"
        ? c.uniform_tick_grid_detected
        : null;
    const sharePct = readStrictFiniteNumber(c.uniform_tick_grid_share_pct);
    const largestRun =
      typeof c.largest_uniform_run_levels === "number" &&
      Number.isSafeInteger(c.largest_uniform_run_levels) &&
      c.largest_uniform_run_levels >= 0
        ? c.largest_uniform_run_levels
        : null;

    let badgeCls = "badge-neutral";
    let badgeText = "NOT RECORDED (LEGACY SNAPSHOT)";
    let explanation =
      "This saved snapshot predates uniform one-tick grid analysis; spacing metrics are unavailable rather than zero.";

    if (status === "EVALUATED" && detected === true) {
      badgeCls = "badge-exploratory";
      badgeText = "UNIFORM 1-TICK GRID DETECTED";
      explanation =
        "Detector identified repeated uniform one-tick price spacing and qualifying visible depth across consecutive levels of uniform size. This structural observation is distinct from Top-1/3/5 concentration classification. Public REST order-book tuples cannot establish FIFO vs. spline attribution, independent maker count, individual trader identity, or manipulation.";
    } else if (status === "EVALUATED" && detected === false) {
      badgeCls = "badge-neutral";
      badgeText = "NO UNIFORM 1-TICK GRID DETECTED";
      explanation =
        "Evaluated visible closing levels for repeated uniform one-tick price spacing and qualifying uniform-size runs; qualifying depth is below the engine detection threshold. Distinct from Top-1/3/5 concentration classification. Public REST order-book data measures price-level dispersion and does not identify independent makers.";
    } else if (status === "UNAVAILABLE_MISSING_TICK_SIZE") {
      badgeCls = "badge-neutral";
      badgeText = "UNAVAILABLE (MISSING TICK SIZE)";
      explanation =
        "Uniform one-tick price spacing could not be evaluated because verified market tick-size metadata is missing or invalid (metrics are unavailable, not zero).";
    } else if (status === "UNAVAILABLE_PRECISION") {
      badgeCls = "badge-neutral";
      badgeText = "UNAVAILABLE (PRECISION LIMIT)";
      explanation =
        "Uniform one-tick price spacing could not be reliably resolved at this price scale within IEEE-754 floating-point precision (metrics are unavailable, not zero).";
    } else if (status === "UNAVAILABLE_NUMERIC_OVERFLOW") {
      badgeCls = "badge-neutral";
      badgeText = "UNAVAILABLE (NUMERIC OVERFLOW)";
      explanation =
        "Uniform one-tick grid share could not be computed because visible closing-book base accumulation overflowed finite numeric bounds (metrics are unavailable, not zero).";
    } else if (status !== null) {
      badgeCls = "badge-neutral";
      badgeText = `UNAVAILABLE (${status})`;
      explanation =
        "Uniform one-tick grid analysis is unavailable for this snapshot (metrics are unavailable, not zero).";
    }

    const isValidEvaluated = status === "EVALUATED" && detected !== null;
    const shareDisplay =
      isValidEvaluated && sharePct !== null
        ? `${sharePct.toFixed(1)}%`
        : "Unavailable";
    const runDisplay =
      isValidEvaluated && largestRun !== null
        ? `${largestRun} ${largestRun === 1 ? "level" : "levels"}`
        : "Unavailable";

    return `
      <div data-m3-section="uniform-tick-grid" style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border);">
        <div class="perps-conc-head">
          <strong>Uniform 1-Tick Grid Analysis (Observable Price-Level Structure)</strong>
          <span class="badge ${badgeCls}" data-m3-grid-badge>${esc(badgeText)}</span>
        </div>
        <div class="v2-meta-inline" style="margin-bottom:6px;">
          <span>Qualifying Uniform-Run Depth Share: <strong data-m3-grid-share>${esc(shareDisplay)}</strong></span>
          <span>Largest Qualifying 1-Tick Run: <strong data-m3-grid-run>${esc(runDisplay)}</strong></span>
          <span>Detector Status: <code data-m3-grid-status>${esc(status || "LEGACY_UNAVAILABLE")}</code></span>
        </div>
        <p class="conc-rationale">${esc(explanation)}</p>
      </div>
    `;
  }

  function renderPerpsIllustrativeLiquidationHtml(pos, ctx, options = {}) {
    const p = isPlainBrowserRecord(pos) ? pos : {};
    const liq = isPlainBrowserRecord(
      p.illustrative_single_position_liquidation_price,
    )
      ? p.illustrative_single_position_liquidation_price
      : null;
    const limits = isPlainBrowserRecord(p.market_limits)
      ? p.market_limits
      : null;
    const compact = Boolean(options.compact);

    const rawStatus =
      liq && typeof liq.status === "string" ? liq.status : "UNAVAILABLE";
    const rawPrice = liq ? readStrictFiniteNumber(liq.price) : null;
    const rawDist = liq
      ? readStrictFiniteNumber(liq.distance_from_mark_pct)
      : null;
    const hasValidEstimate =
      rawStatus === "ESTIMATED" && rawPrice !== null && rawPrice > 0;
    const status = hasValidEstimate
      ? "ESTIMATED"
      : rawStatus === "ESTIMATED"
        ? "UNAVAILABLE"
        : rawStatus;

    const modeKey =
      (liq && typeof liq.collateral_input_mode === "string"
        ? liq.collateral_input_mode
        : null) ||
      (typeof p.collateral_input_mode === "string"
        ? p.collateral_input_mode
        : null);
    const modeLabel =
      modeKey === "explicit_collateral"
        ? "Explicit Deposited USDC Collateral (entry-anchored; effective uPnL)"
        : modeKey === "leverage"
          ? "Current Effective Leverage (current-mark equity anchored)"
          : modeKey === "default_1x"
            ? "Default 1× Leverage Baseline (current-mark equity anchored)"
            : "Unspecified / Legacy";

    const activeMmrPct = readStrictFiniteNumber(
      liq && liq.active_tier_mmr_pct !== undefined
        ? liq.active_tier_mmr_pct
        : limits && limits.active_tier_mmr_pct,
    );
    const activeTierMaxLev = readStrictFiniteNumber(
      limits && limits.active_tier_max_leverage,
    );

    let badgeCls = "badge-neutral";
    let badgeLabel = "UNAVAILABLE";
    let priceDisplay = "Unavailable";
    let distDisplay = "Unavailable";
    let statusSummary =
      "Illustrative single-position liquidation price is unavailable for this snapshot (never fabricated).";

    if (hasValidEstimate) {
      badgeCls = "badge-exploratory";
      badgeLabel = "ILLUSTRATIVE ESTIMATE";
      priceDisplay = fmtPrice(rawPrice);
      const dirHint =
        p.side === "short" ? "above current mark" : "below current mark";
      distDisplay =
        rawDist !== null ? `${rawDist.toFixed(2)}% ${dirHint}` : "Unavailable";
      statusSummary =
        liq && isNonEmptyBrowserString(liq.methodology_note)
          ? liq.methodology_note
          : "Single-position isolated approximation based on active-tier maintenance margin.";
    } else if (status === "NO_POSITIVE_LIQUIDATION_PRICE") {
      badgeCls = "badge-limited";
      badgeLabel = "NO POSITIVE LIQUIDATION PRICE";
      priceDisplay = "None (≤ $0)";
      distDisplay = "Unavailable";
      statusSummary =
        liq && isNonEmptyBrowserString(liq.methodology_note)
          ? liq.methodology_note
          : "Under single-position isolated assumptions, current equity covers the full Long downside to $0 (no positive liquidation price).";
    } else if (status === "ALREADY_BELOW_ILLUSTRATIVE_MM") {
      badgeCls = "badge-insufficient";
      badgeLabel = "ALREADY AT / BELOW ILLUSTRATIVE MM";
      priceDisplay = "Unavailable (Breached at t=0)";
      distDisplay = "Unavailable";
      statusSummary =
        liq && isNonEmptyBrowserString(liq.methodology_note)
          ? liq.methodology_note
          : "Illustrative current equity at current mark (t=0) is already at or below the illustrative single-position maintenance margin.";
    } else if (liq && isNonEmptyBrowserString(liq.methodology_note)) {
      statusSummary = liq.methodology_note;
    }

    const limitTags = [];
    if (limits && limits.exceeds_market_oi_cap === true) {
      limitTags.push(
        '<span class="tag-sm tag-excl">Exceeds Market-Wide OI Cap</span>',
      );
    }
    if (limits && limits.leverage_exceeds_market_max === true) {
      limitTags.push(
        `<span class="tag-sm tag-excl">Exceeds Active Tier Max Leverage${activeTierMaxLev !== null ? ` (${esc(String(activeTierMaxLev))}x)` : ""}</span>`,
      );
    }
    if (limits && limits.tier_selection_status === "ABOVE_ALL_PUBLISHED_TIERS") {
      limitTags.push(
        '<span class="tag-sm tag-excl">Above All Published Tiers (MMR Not Extrapolated)</span>',
      );
    }

    const disclaimerText =
      "Illustrative single-position approximation only — NOT Phoenix's official liquidation price. Actual exchange liquidation depends on account-level collateral, unified cross-margin positions, resting risk-increasing orders, collateral haircuts, trading and forced-liquidation fees, unsettled funding, maintenance-margin rules, and exchange-specific liquidation mechanisms.";

    return `
      <div class="v2-subcard" data-m3-section="illustrative-liquidation"${compact ? ' style="margin-top:12px;"' : ' style="margin-bottom:14px;"'}>
        <div class="v2-subcard-head">
          <h4>Illustrative Single-Position Liquidation Price (Not Official)</h4>
          <span class="badge ${badgeCls}" data-m3-liq-badge>${esc(badgeLabel)}</span>
        </div>
        <div class="v2-subcard-body">
          <div class="v2-provenance-grid">
            <div class="v2-prov-cell">
              <span>Illustrative Liq. Price</span>
              <strong data-m3-liq-price>${esc(priceDisplay)}</strong>
            </div>
            <div class="v2-prov-cell">
              <span>Distance from Current Mark</span>
              <strong data-m3-liq-distance>${esc(distDisplay)}</strong>
            </div>
            <div class="v2-prov-cell">
              <span>Active-Tier MMR &amp; Max Leverage</span>
              <strong data-m3-liq-mmr>${esc(activeMmrPct !== null ? `${activeMmrPct.toFixed(2)}% MMR` : "Unavailable")}${activeTierMaxLev !== null ? ` · ${esc(String(activeTierMaxLev))}x max` : ""}</strong>
            </div>
          </div>
          <div class="v2-meta-inline" style="margin-top:8px;">
            <span>Accounting Mode: <strong data-m3-liq-mode>${esc(modeLabel)}</strong></span>
            <span>Status: <code data-m3-liq-status>${esc(status)}</code></span>
            ${limitTags.length > 0 ? limitTags.join(" ") : ""}
          </div>
          <p class="muted-caption" style="margin-top:8px;" data-m3-liq-note>${esc(statusSummary)}</p>
          <p class="muted-caption" style="margin-top:6px;" data-m3-liq-disclaimer><strong>Non-Official Liquidation Disclosure:</strong> ${esc(disclaimerText)}</p>
        </div>
      </div>
    `;
  }

  function renderOrderbookConcentrationHtml(conc) {
    if (!conc) return "";
    const tiers = [
      {
        label: "Top 1 Level",
        pct: parseFiniteNumber(conc.top_1_level_share_pct),
        usd: conc.top_1_level_usd,
      },
      {
        label: "Top 3 Levels",
        pct: parseFiniteNumber(conc.top_3_levels_share_pct),
        usd: conc.top_3_levels_usd,
      },
      {
        label: "Top 5 Levels",
        pct: parseFiniteNumber(conc.top_5_levels_share_pct),
        usd: conc.top_5_levels_usd,
      },
    ];

    const isConcUnavailable =
      conc.classification === "UNAVAILABLE_NUMERIC_OVERFLOW";
    const classBadge = conc.is_sanitized_subset
      ? "badge-insufficient"
      : isConcUnavailable
        ? "badge-exploratory"
        : conc.classification === "DISPERSED_BOOK"
          ? "badge-limited"
          : conc.classification === "MODERATE_CONCENTRATION"
            ? "badge-exploratory"
            : "badge-insufficient";
    const classLabel = isConcUnavailable
      ? "Unavailable (Numeric Overflow)"
      : conc.classification.replace(/_/g, " ");

    const barCards = tiers
      .map((t) => {
        const clamped = t.pct !== null ? Math.min(100, Math.max(0, t.pct)) : 0;
        const fillCls =
          t.pct === null
            ? "depth-bar-fill depth-bar-warn"
            : clamped >= 60
              ? "depth-bar-fill depth-bar-risk"
              : clamped >= 40
                ? "depth-bar-fill depth-bar-warn"
                : "depth-bar-fill";
        return `
          <div class="conc-tier">
            <div class="conc-tier-top">
              <span>${esc(t.label)}</span>
              <strong>${t.pct !== null ? `${esc(t.pct.toFixed(1))}%` : "—"}</strong>
            </div>
            <div class="depth-bar-track"><div class="${fillCls}" style="width:${clamped.toFixed(1)}%"></div></div>
            <span class="conc-tier-usd">${esc(fmtUsd(t.usd, 0))} of ${esc(fmtUsd(conc.total_visible_closing_depth_usd, 0))} visible</span>
          </div>
        `;
      })
      .join("");

    return `
      <div class="perps-conc-box">
        <div class="perps-conc-head">
          <strong>Closing-Book Price-Level Concentration (${esc(String(conc.visible_levels_count))} visible ${esc(conc.closing_side)})</strong>
          <span class="badge ${classBadge}">${esc(classLabel)}</span>
        </div>
        <div class="perps-conc-bars">${barCards}</div>
        <p class="conc-rationale">${esc(conc.rationale || "")}</p>
        ${renderUniformTickGridHtml(conc)}
      </div>
    `;
  }

  function buildPerpsPlainTextSummary(result) {
    const pos = result.position;
    const exec = result.exit_execution_estimate;
    const conc = result.orderbook_concentration;
    const execCovPct = parseFiniteNumber(exec && exec.coverage_pct);
    const top3Share = parseFiniteNumber(conc && conc.top_3_levels_share_pct);
    const plainSpreadBps = parseFiniteNumber(
      result.market_context && result.market_context.spread_bps,
    );
    const lines = [
      `EXITIQ — Live Phoenix Perpetual Exit Assessment (Read-Only)`,
      `Market: ${result.market_context.symbol} (${result.market.name}) | Side: ${pos.side.toUpperCase()} (${pos.closing_action})`,
      `Hypothetical Notional: ${fmtUsd(pos.notional_usd, 2)} (${pos.base_size !== null ? pos.base_size : "Unavailable"} ${result.market_context.symbol}) | Leverage: ${formatPerpsLeverageLabel(pos.implied_leverage)} | Collateral: ${fmtUsd(pos.collateral_usd, 2)}`,
      `Data Freshness: ${result.data_freshness.freshness_status.toUpperCase()} | Fetched: ${result.data_freshness.fetched_at_utc} | Book Slot: ${result.market_context.orderbook_slot}`,
      `Live Mark Price: ${fmtPrice(result.market_context.mark_price)} | Spread: ${plainSpreadBps !== null ? `${plainSpreadBps} bps` : "N/A"}${result.market_context.book_integrity_status && result.market_context.book_integrity_status !== "NORMAL" ? ` | Book Integrity: ${result.market_context.book_integrity_status}` : ""}`,
      `Visible Depth Coverage: ${execCovPct !== null ? `${execCovPct}%` : "Unavailable (—)"} (${formatPerpsCoverageStatusLabel(exec, result.market_context)})`,
      `Estimated VWAP Close: ${fmtPrice(exec.vwap_close_price)} | Total Est. Exit Friction: ${fmtPerpsBps(exec.total_estimated_exit_friction_bps)} (${fmtUsd(exec.total_estimated_exit_friction_usd, 2)})`,
      `Cost Attribution: Half-Spread ${formatPerpsStrictBps(exec.half_spread_bps)} | Book-Walk ${formatPerpsStrictBps(exec.book_walk_impact_bps)} | Taker Fee ${formatPerpsStrictBps(exec.estimated_taker_fee_bps)} | Mark-Mid Basis ${formatPerpsSignedBps(exec.mark_vs_mid_basis_bps)} | Effective vs. Mid ${formatPerpsStrictBps(exec.effective_total_exit_friction_bps_vs_mid)}${exec.is_partial_fill || exec.cost_basis_scope === "FILLED_SLICE_ONLY" ? " (Filled Slice Only)" : ""}`,
      `Book Concentration: Top 3 levels = ${top3Share !== null ? `${top3Share}%` : "Unavailable (numeric overflow)"} across ${conc.visible_levels_count} visible levels (${conc.classification})${conc && conc.uniform_tick_grid_status === "EVALUATED" ? ` | Uniform 1-Tick Grid: ${conc.uniform_tick_grid_detected === true ? `DETECTED (${readStrictFiniteNumber(conc.uniform_tick_grid_share_pct) !== null ? `${readStrictFiniteNumber(conc.uniform_tick_grid_share_pct).toFixed(1)}%` : "Unavailable"}, max run ${conc.largest_uniform_run_levels ?? "Unavailable"})` : "Not detected"}` : conc && conc.uniform_tick_grid_status ? ` | Uniform 1-Tick Grid: ${conc.uniform_tick_grid_status}` : ""}`,
      (() => {
        const liq = isPlainBrowserRecord(
          pos && pos.illustrative_single_position_liquidation_price,
        )
          ? pos.illustrative_single_position_liquidation_price
          : null;
        if (!liq) {
          return `Illustrative Single-Position Liq. Price: Unavailable (not official Phoenix liquidation price)`;
        }
        const lp = readStrictFiniteNumber(liq.price);
        const ld = readStrictFiniteNumber(liq.distance_from_mark_pct);
        if (liq.status === "ESTIMATED" && lp !== null && lp > 0) {
          return `Illustrative Single-Position Liq. Price: ${fmtPrice(lp)} (${ld !== null ? `${ld.toFixed(2)}% from mark` : "distance unavailable"} · NOT official Phoenix cross-margin liquidation price)`;
        }
        return `Illustrative Single-Position Liq. Price: ${liq.status} (no estimated price · NOT official Phoenix cross-margin liquidation price)`;
      })(),
      `Stress Scenarios:`,
      ...result.stress_scenarios.map((s) => {
        const parentSanitized = isPerpsSanitizedCoverageRecord(
          exec,
          result.market_context,
        );
        const isSanitized =
          s.stressed_coverage_trust_status === "UNVERIFIED_SANITIZED_SUBSET" ||
          (s.stressed_coverage_trust_status === undefined && parentSanitized);
        const oppositeCorrupted = Boolean(
          result.market_context &&
            result.market_context.opposite_side_corrupted &&
            !isSanitized,
        );
        const stressCovPct = parseFiniteNumber(s && s.stressed_coverage_pct);
        const covText =
          stressCovPct !== null ? `${stressCovPct}%` : "Unavailable (—)";
        const covSuffix =
          stressCovPct === null
            ? formatPerpsUnavailableReasonTag(
                s.stressed_coverage_status,
                s.stressed_measurement_reason,
              ) !== "Unavailable"
              ? ` (${formatPerpsUnavailableReasonTag(s.stressed_coverage_status, s.stressed_measurement_reason)})`
              : isSanitized
                ? " (sanitized subset · unverified)"
                : ""
            : isSanitized
              ? stressCovPct <= 0
                ? " (0% usable — corrupted book)"
                : " (sanitized subset · unverified)"
              : oppositeCorrupted
                ? " (whole book degraded · mid suppressed)"
                : "";
        return `  - ${s.label}: Stressed Mark ${fmtPrice(s.stressed_mark_price)} | Coverage ${covText}${covSuffix} | Cost ${fmtPerpsBps(s.stressed_close_cost_vs_mid_bps)} | Est. Equity ${fmtUsd(s.stressed_estimated_equity_usd, 2)} | Illustrative MM: ${s.illustrative_maintenance_margin.status}`;
      }),
      `Disclaimer: ${result.disclaimers.execution}`,
      `Margin Note: ${result.disclaimers.margin}`,
    ];
    return lines.join("\n");
  }

  function renderPerpsAssessment(result) {
    if (!el.perpsResultsView || !result) return;
    const pos = result.position;
    const ctx = result.market_context;
    const exec = result.exit_execution_estimate;
    const conc = result.orderbook_concentration;
    const df = result.data_freshness;
    const resAssess = result.resilience_assessment;
    const verdict = perpsVerdictMeta(resAssess.overall_liquidity_verdict);

    updatePerpsBannerFromFreshness(df.freshness_status);

    const depthRows = buildPerpsDepthLadderRowsHtml(result.depth_ladder);

    const sensRows = buildPerpsSizeSensitivityRowsHtml(
      result.size_sensitivity_curve,
      ctx,
    );

    const stressRows = buildPerpsStressRowsHtml(
      result.stress_scenarios,
      pos,
      ctx,
      exec,
    );

    const DIMENSION_LENSES = {
      book_coverage: {
        why: "Closing liquidity depends on position direction — if visible orders on your closing side fall short of your size, a full exit requires resting limit orders or waiting for replenishment.",
        limitation: "Point-in-time resting Phoenix book depth; quotes can cancel or reprice before an order lands.",
      },
      estimated_close_cost: {
        why: "Combines half-spread, order-book walk impact, and Phoenix's verified taker fee so you see realistic friction before scaling.",
        limitation: "Deterministic book-walk estimate — does not include latency, queue priority, MEV, or realized slippage.",
      },
      book_concentration: {
        why: "High concentration across a few price tiers means pulling just 1–3 resting levels can sharply widen your closing cost.",
        limitation: "Measures resting price-level concentration on Phoenix CLOB; does not identify individual market-maker accounts.",
      },
      size_and_stress: {
        why: "Shows how closing friction and illustrative margin equity degrade simultaneously when price moves against you and visible depth thins.",
        limitation: "Explicit hypothetical stress assumptions and illustrative single-position MM — not an official Phoenix cross-margin liquidation price.",
      },
      data_freshness: {
        why: "Order books move every Solana slot; stale snapshots cannot be treated as current executable liquidity.",
        limitation: "Read-only public REST snapshot from perp-api.phoenix.trade — not a continuous streaming feed or direct RPC subscription.",
      },
    };

    const dimCards = (resAssess.dimensions || [])
      .map((d) => {
        const cardTone =
          d.status === "FAVORABLE"
            ? "dim-card-favorable"
            : d.status === "MODERATE"
              ? "dim-card-moderate"
              : d.status === "ELEVATED_RISK" || d.status === "CRITICAL_RISK"
                ? "dim-card-risk"
                : "dim-card-info";
        const lens = DIMENSION_LENSES[d.key] || {
          why: "Helps evaluate position-specific exit resilience under current book structure.",
          limitation: "Point-in-time read-only estimate; not a guaranteed execution outcome.",
        };
        const evidenceStr = `Phoenix slot #${ctx.orderbook_slot} · ${conc.visible_levels_count} ${conc.closing_side} levels · ${String(df.freshness_status || "live").toUpperCase()} (${df.age_seconds ?? 0}s age)`;
        return `
        <article class="dim-card ${cardTone}">
          <div class="dim-head">
            <span class="dim-title">${esc(d.label)}</span>
            <span class="badge ${perpsDimensionBadgeClass(d.status)}">${esc(d.status.replace(/_/g, " "))}</span>
          </div>
          <div class="dim-metric">${esc(d.headline_value)}</div>
          <dl class="v4-dim-lenses">
            <div><dt>Observed</dt><dd>${esc(d.explanation)}</dd></div>
            <div><dt>Why it matters</dt><dd>${esc(lens.why)}</dd></div>
            <div><dt>Evidence</dt><dd>${esc(evidenceStr)}</dd></div>
            <div><dt>Limitation</dt><dd>${esc(lens.limitation)}</dd></div>
          </dl>
        </article>
      `;
      })
      .join("");

    const risksHtml =
      Array.isArray(resAssess.main_risks) && resAssess.main_risks.length > 0
        ? `<ul class="perps-risk-list">${resAssess.main_risks.map((r) => `<li class="perps-risk-card"><span class="tag-sm tag-diag">RISK</span><span class="risk-text">${esc(r)}</span></li>`).join("")}</ul>`
        : `<p class="muted-caption">No immediate visible-book risks flagged above baseline thresholds; live execution still carries non-guaranteed fill risk.</p>`;

    const defaultCurvePt =
      (result.size_sensitivity_curve || []).find(
        (p) => Math.abs(p.multiplier - 1) < 0.001,
      ) || (result.size_sensitivity_curve || [])[0];

    const formatTvStatusLine = (pt) => formatPerpsTvStatusLineHtml(pt, ctx, pos);

    // Compact 3-row Stress preview for Exit Overview tab
    const compactStressRows = (result.stress_scenarios || [])
      .map((s) => {
        const mm = s.illustrative_maintenance_margin;
        const mmMeta = perpsMmBadgeMeta(mm.status);
        const moveSign = pos.side === "long" ? "-" : "+";
        const rowCls =
          mm.status === "BELOW_ILLUSTRATIVE_MM"
            ? "stress-row-below"
            : mm.status === "NEAR_ILLUSTRATIVE_MM"
              ? "stress-row-near"
              : "";
        return `
          <tr${rowCls ? ` class="${rowCls}"` : ""}>
            <td>
              <strong>${esc(s.label)}</strong>
              <div class="muted-caption">${esc(moveSign + s.assumptions.adverse_price_move_pct + "% / -" + s.assumptions.book_depth_haircut_pct + "% depth")}</div>
            </td>
            <td class="mono num-col">${esc(fmtPerpsBps(s.stressed_close_cost_vs_mid_bps))}</td>
            <td class="mono num-col ${s.stressed_estimated_equity_usd !== null && s.stressed_estimated_equity_usd <= 0 ? "neg" : ""}">${esc(fmtUsd(s.stressed_estimated_equity_usd, 0))}</td>
            <td><span class="badge ${mmMeta.cls}">${esc(mmMeta.label)}</span></td>
          </tr>
        `;
      })
      .join("");

    const matchingSnap =
      state.perpsSnapshot && state.perpsSnapshot.symbol === ctx.symbol
        ? state.perpsSnapshot
        : null;

    const buildChartSectionHtml = (includeTable) => `
      <div>
        <div class="v2-section-head">
          <div>
            <h3>Position-Size Sensitivity (0.25x – 4x)</h3>
            <p class="muted-caption">How estimated closing friction scales across position sizes on the live Phoenix book.</p>
          </div>
          <div class="pane-seg-tabs" role="tablist" aria-label="Sensitivity chart metric">
            <button type="button" class="seg-tab${state.perpsChartMetric === "friction_bps" ? " active" : ""}" data-tv-metric="friction_bps" role="tab" aria-selected="${String(state.perpsChartMetric === "friction_bps")}">Friction (bps)</button>
            <button type="button" class="seg-tab${state.perpsChartMetric === "cost_usd" ? " active" : ""}" data-tv-metric="cost_usd" role="tab" aria-selected="${String(state.perpsChartMetric === "cost_usd")}">Est. Cost (USD)</button>
            <button type="button" class="seg-tab${state.perpsChartMetric === "coverage_pct" ? " active" : ""}" data-tv-metric="coverage_pct" role="tab" aria-selected="${String(state.perpsChartMetric === "coverage_pct")}">Coverage (%)</button>
          </div>
        </div>
        <div id="perps-tv-status-line" class="tv-status-line" aria-live="polite">
          ${formatTvStatusLine(defaultCurvePt)}
        </div>
        <div id="perps-tv-chart-slot">
          ${renderPerpsSizeSensitivitySvg(result.size_sensitivity_curve, state.perpsChartMetric)}
        </div>
        <div class="perps-chart-legend" aria-label="Chart color legend" style="margin-top:8px;">
          <span class="perps-legend-pill"><span class="perps-swatch swatch-target" aria-hidden="true"></span>1x Target Size (Right-Axis Badge)</span>
          <span class="perps-legend-pill"><span class="perps-swatch swatch-scaled" aria-hidden="true"></span>Scaled Sizes (100% Depth)</span>
          <span class="perps-legend-pill"><span class="perps-swatch swatch-partial" aria-hidden="true"></span>Partial Book Coverage (&lt;100%)</span>
        </div>
        ${
          includeTable
            ? `<div class="table-scroll" style="margin-top:14px;">
                <table>
                  <thead>
                    <tr>
                      <th>Scale</th>
                      <th class="num-col">Notional</th>
                      <th class="num-col">Coverage</th>
                      <th class="num-col">VWAP Close</th>
                      <th class="num-col">Total Friction</th>
                      <th class="num-col">Est. USD Cost</th>
                    </tr>
                  </thead>
                  <tbody>${sensRows}</tbody>
                </table>
              </div>`
            : ""
        }
      </div>
    `;

    const buildTabPanelHtml = (tabKey) => {
      if (tabKey === "liquidity") {
        return `
          <div class="v2-split-overview">
            <div class="v2-subcard">
              <div class="v2-subcard-head">
                <h4>Live Phoenix CLOB Order Book (12 Levels)</h4>
                <span class="tag-sm ${pos.side === "long" ? "tag-clean" : "tag-excl"}">
                  ${pos.side === "long" ? "SELLING BIDS" : "BUYING ASKS"}
                </span>
              </div>
              <div data-v2-ob-levels="12">
                ${buildLiveOrderbookLadderHtml(matchingSnap, result, 12)}
              </div>
            </div>

            <div style="display:flex;flex-direction:column;gap:16px;">
              <div>
                ${renderOrderbookConcentrationHtml(conc)}
              </div>

              <div>
                <div class="v2-section-head">
                  <h3>Cumulative Depth by Distance from Mid</h3>
                  <span class="tag-sm ${conc.closing_side === "bids" ? "tag-clean" : "tag-excl"}">
                    ${conc.closing_side === "bids" ? "BIDS · LONG CLOSE" : "ASKS · SHORT CLOSE"}
                  </span>
                </div>
                <div class="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Price Band</th>
                        <th class="num-col">Visible USD</th>
                        <th class="num-col">Levels</th>
                        <th>Position Coverage</th>
                      </tr>
                    </thead>
                    <tbody>${depthRows}</tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
          <div class="perps-disclaimer-box">
            <div><strong>Execution Boundary:</strong> ${esc(result.disclaimers.execution)}</div>
          </div>
        `;
      }

      if (tabKey === "sensitivity") {
        return `
          ${buildChartSectionHtml(true)}
          <div class="perps-disclaimer-box">
            <div><strong>Execution Boundary:</strong> ${esc(result.disclaimers.execution)}</div>
          </div>
        `;
      }

      if (tabKey === "stress") {
        return `
          <div>
            <div class="v2-section-head">
              <div>
                <h3>Adverse-Market Stress Scenarios</h3>
                <p class="muted-caption">Simultaneous adverse price move and visible order-book depth haircut applied to live Phoenix liquidity.</p>
              </div>
              <span class="badge badge-exploratory">HYPOTHETICAL MODELLED SCENARIOS</span>
            </div>
            <div class="v4-model-distinction-bar" role="note">
              <strong>Modeled Stress vs. Live Observations:</strong> Scenarios below apply explicit hypothetical price shocks and book-depth haircuts on top of slot <code>#${esc(String(ctx.orderbook_slot))}</code>. They are analytical stress tests — not market predictions or realized fills.
            </div>
            ${renderPerpsIllustrativeLiquidationHtml(pos, ctx)}
            <div class="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Stress Scenario</th>
                    <th class="num-col">Stressed Mark</th>
                    <th class="num-col">Coverage</th>
                    <th class="num-col">Close Cost vs Mid</th>
                    <th class="num-col">Stressed PnL</th>
                    <th class="num-col">Est. Equity</th>
                    <th>Illustrative Single-Pos. MM</th>
                  </tr>
                </thead>
                <tbody>${stressRows}</tbody>
              </table>
            </div>
          </div>
          <div class="perps-disclaimer-box">
            <div class="disclosure-head-row">
              <span class="badge badge-exploratory">ILLUSTRATIVE SINGLE-POSITION MM ONLY</span>
              <strong>Not an official Phoenix cross-margin liquidation price</strong>
            </div>
            <div><strong>Phoenix Cross-Margin Disclosure:</strong> ${esc(result.disclaimers.margin)}</div>
            <div><strong>Stress Assumption Note:</strong> ${esc(result.disclaimers.stress)}</div>
          </div>
        `;
      }

      if (tabKey === "resilience") {
        const endpointsList = Array.isArray(df.endpoints_queried)
          ? df.endpoints_queried.join(", ")
          : "/v1/view/exchange/markets, /v1/view/orderbook, /v1/market/mark-price, /v1/funding/rates";
        return `
          <div>
            <div class="v2-section-head">
              <div>
                <h3>Exit Resilience Dimensions</h3>
                <p class="muted-caption">${esc(resAssess.no_synthetic_score_statement)}</p>
              </div>
              <span class="badge badge-neutral">NO 0–100 SCORE</span>
            </div>
            <div class="perps-dim-grid">${dimCards}</div>
          </div>

          <div>
            <div class="v2-section-head">
              <h3>Main Identified Risks &amp; Structural Limitations</h3>
            </div>
            ${risksHtml}
          </div>

          <div>
            <div class="v2-section-head">
              <h3>Live Data Freshness &amp; Evidence Provenance</h3>
            </div>
            <div class="v2-provenance-grid">
              <div class="v2-prov-cell">
                <span>Upstream Source</span>
                <strong>perp-api.phoenix.trade (Read-Only)</strong>
              </div>
              <div class="v2-prov-cell">
                <span>Freshness Status</span>
                <strong>${esc(String(df.freshness_status || "live").toUpperCase())} (${esc(String(df.age_seconds ?? 0))}s age)</strong>
              </div>
              <div class="v2-prov-cell">
                <span>Snapshot Timestamp</span>
                <strong>${esc(df.fetched_at_utc || "—")}</strong>
              </div>
              <div class="v2-prov-cell">
                <span>Solana Order-Book Slot</span>
                <strong>#${esc(String(ctx.orderbook_slot))}</strong>
              </div>
              <div class="v2-prov-cell">
                <span>Solana Mark-Price Slot</span>
                <strong>#${esc(String(ctx.mark_price_slot))}</strong>
              </div>
              <div class="v2-prov-cell">
                <span>Endpoints Queried</span>
                <strong>${esc(endpointsList)}</strong>
              </div>
            </div>
          </div>

          <div class="perps-disclaimer-box">
            <div><strong>Execution Boundary:</strong> ${esc(result.disclaimers.execution)}</div>
            <div><strong>Phoenix Cross-Margin Disclosure:</strong> ${esc(result.disclaimers.margin)}</div>
            <div><strong>Stress Assumption Note:</strong> ${esc(result.disclaimers.stress)}</div>
          </div>
        `;
      }

      // Default: "overview" (Exit Overview — Complete Flagship View)
      return `
        ${renderPerpsCostAttributionHtml(exec, ctx)}

        ${buildChartSectionHtml(false)}

        <div class="v2-split-overview">
          <div class="v2-subcard">
            <div class="v2-subcard-head">
              <h4>Live Phoenix Order Book</h4>
              <button type="button" class="v2-link-btn" data-v2-jump="liquidity">Full Depth &amp; Concentration →</button>
            </div>
            <div data-v2-ob-levels="7">
              ${buildLiveOrderbookLadderHtml(matchingSnap, result, 7)}
            </div>
          </div>

          <div class="v2-subcard">
            <div class="v2-subcard-head">
              <h4>Adverse Stress Snapshot</h4>
              <button type="button" class="v2-link-btn" data-v2-jump="stress">Full Stress Analysis →</button>
            </div>
            <div class="v2-subcard-body">
              <div class="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Scenario</th>
                      <th class="num-col">Cost vs Mid</th>
                      <th class="num-col">Est. Equity</th>
                      <th>Illustrative MM</th>
                    </tr>
                  </thead>
                  <tbody>${compactStressRows}</tbody>
                </table>
              </div>
              <p class="muted-caption" style="margin-top:10px;">
                <strong>Illustrative Single-Position MM:</strong> Derived from Phoenix's verified <code>maxLeverage</code> &amp; <code>maintenanceBps</code> — not official Phoenix unified cross-margin Account Health or liquidation price.
              </p>
              ${renderPerpsIllustrativeLiquidationHtml(pos, ctx, { compact: true })}
            </div>
          </div>
        </div>

        <div>
          <div class="v2-section-head">
            <h3>Key Identified Risks</h3>
            <button type="button" class="v2-link-btn" data-v2-jump="resilience">All 5 Resilience Dimensions &amp; Provenance →</button>
          </div>
          ${risksHtml}
        </div>

        <div class="perps-disclaimer-box">
          <div><strong>Execution Boundary:</strong> ${esc(result.disclaimers.execution)}</div>
          <div><strong>Phoenix Cross-Margin Disclosure:</strong> ${esc(result.disclaimers.margin)}</div>
        </div>
      `;
    };

    const validTabs = ["overview", "liquidity", "sensitivity", "stress", "resilience"];
    if (!validTabs.includes(state.perpsWorkbenchTab)) {
      state.perpsWorkbenchTab = "overview";
    }

    const primaryRiskText =
      Array.isArray(resAssess.main_risks) && resAssess.main_risks.length > 0
        ? resAssess.main_risks[0]
        : "Displayed book depth is a point-in-time snapshot and does not guarantee realized execution.";

    const savedBannerHtml = state.perpsViewingSavedMeta
      ? `
        <div class="v4-saved-viewing-banner" role="status">
          <div>
            <span class="badge badge-historical">SAVED SNAPSHOT · NOT CURRENT LIVE BOOK</span>
            <span>Viewing saved local snapshot from <strong>${esc(fmtTimeUtcShort(state.perpsViewingSavedMeta.saved_at_utc))}</strong> (Slot <code>#${esc(String(ctx.orderbook_slot))}</code>).</span>
          </div>
          <button type="button" id="perps-saved-reassess-btn" class="btn btn-primary btn-compact">
            Reassess Live &amp; Compare →
          </button>
        </div>
      `
      : "";

    el.perpsResultsView.innerHTML = `
      ${savedBannerHtml}
      <!-- A. Decision-First EXIT SUMMARY Masthead (Always Visible) -->
      <section class="v2-surface v2-exec-card">
        <div class="v2-exec-head">
          <div class="v2-exec-title-group">
            <span class="v2-kicker">${esc(ctx.symbol)} Perpetual · ${esc(pos.side.toUpperCase())} (${esc(pos.closing_action.replace(/_/g, " "))})</span>
            <h2>${esc(fmtUsd(pos.notional_usd, 0))} Hypothetical ${esc(pos.side.toUpperCase())} Exit Report</h2>
          </div>
          <div class="summary-actions v4-report-actions">
            <span class="badge ${verdict.cls}">${esc(verdict.label)}</span>
            ${freshnessBadgeHtml(df.freshness_status, df.age_seconds)}
            <button type="button" id="perps-reassess-btn" class="btn btn-secondary btn-compact" title="Fetch a fresh live Phoenix snapshot for this exact position and compare what changed">
              Reassess &amp; Compare
            </button>
            <button type="button" id="perps-save-btn" class="btn btn-secondary btn-compact" title="${esc(
              isBrowserStorageMode()
                ? `Save this validated snapshot (${BROWSER_STORAGE_DISCLOSURE})`
                : isLocalSqliteMode()
                  ? "Save this validated snapshot to local SQLite history"
                  : "Save this validated point-in-time snapshot locally",
            )}">
              Save Snapshot
            </button>
            <button type="button" id="perps-copy-summary-btn" class="btn btn-secondary btn-compact">
              Copy Summary
            </button>
          </div>
        </div>

        <div class="v2-exec-kpi-row">
          <div class="v2-kpi v2-kpi-focal">
            <span class="v2-kpi-label">
              <span>Est. Cost to Close</span>
              <span class="term-tip" title="Estimated closing cost versus mid-price (half-spread + order-book walk impact) plus Phoenix's verified market taker fee, in basis points and USD." aria-label="About Est. Cost to Close">?</span>
            </span>
            <strong class="v2-kpi-val">${esc(fmtPerpsBps(exec.total_estimated_exit_friction_bps))}</strong>
            <span class="v2-kpi-sub">${esc(fmtUsd(exec.total_estimated_exit_friction_usd, 2))} (${esc(formatPerpsTakerFeeInclusionText(exec.estimated_taker_fee_bps))})</span>
          </div>
          <div class="v2-kpi">
            <span class="v2-kpi-label">
              <span>Est. VWAP Close</span>
              <span class="term-tip" title="Volume-weighted average price estimated by walking resting Bids (Long close) or Asks (Short close) down to your target position size." aria-label="About Est. VWAP Close">?</span>
            </span>
            <strong class="v2-kpi-val">${esc(fmtPrice(exec.vwap_close_price))}</strong>
            <span class="v2-kpi-sub">vs ${esc(fmtPrice(ctx.mark_price))} mark · ${esc(String(exec.levels_consumed))} lvls walked</span>
          </div>
          <div class="v2-kpi">
            <span class="v2-kpi-label">
              <span>Visible Depth Coverage</span>
              <span class="term-tip" title="Percentage of your hypothetical position size covered by visible resting orders on the closing side of Phoenix's order book at snapshot time (not a guaranteed fill)." aria-label="About Visible Depth Coverage">?</span>
            </span>
            <strong class="v2-kpi-val ${parseFiniteNumber(exec.coverage_pct) !== null && exec.sufficient_visible_depth && !ctx.opposite_side_corrupted ? "" : "neg"}">${parseFiniteNumber(exec.coverage_pct) !== null ? `${esc(parseFiniteNumber(exec.coverage_pct).toFixed(1))}%` : "—"}</strong>
            <span class="v2-kpi-sub">${esc(formatPerpsCoverageKpiSub(exec, conc, ctx))}</span>
          </div>
          <div class="v2-kpi">
            <span class="v2-kpi-label">
              <span>Top-3 Book Concentration</span>
              <span class="term-tip" title="Share of total visible closing-side book liquidity concentrated in the 3 largest resting price levels. Higher concentration increases vulnerability to quote pulls." aria-label="About Top-3 Book Concentration">?</span>
            </span>
            <strong class="v2-kpi-val">${parseFiniteNumber(conc.top_3_levels_share_pct) !== null ? `${esc(parseFiniteNumber(conc.top_3_levels_share_pct).toFixed(1))}%` : "—"}</strong>
            <span class="v2-kpi-sub">${esc(conc.classification === "UNAVAILABLE_NUMERIC_OVERFLOW" ? "Unavailable (Numeric Overflow)" : conc.classification.replace(/_/g, " "))}</span>
          </div>
        </div>

        <div class="v2-exec-summary-band">
          <div class="v4-primary-risk-strip">
            <span class="tag-sm tag-excl">PRIMARY RISK</span>
            <span>${esc(primaryRiskText)}</span>
          </div>
          <p class="v2-verdict-copy">${esc(resAssess.plain_language_summary)}</p>
          <div class="v2-meta-inline">
            <span>Size: <strong>${esc(fmtBaseSize(pos.base_size))} ${esc(ctx.symbol)}</strong></span>
            <span>Entry: <strong>${esc(fmtPrice(pos.entry_price))}</strong>${pos.entry_price_assumed_mark ? " (live mark)" : ""}</span>
            <span>Collateral: <strong>${esc(fmtUsd(pos.collateral_usd, 0))}</strong> (${esc(formatPerpsLeverageLabel(pos.implied_leverage))})</span>
            <span>Est. uPnL: <strong>${esc(fmtSignedUsd(pos.current_unrealized_pnl_usd))}</strong></span>
            <span>Position Share of Book: <strong>${parseFiniteNumber(conc.position_share_of_visible_book_pct) !== null ? `${parseFiniteNumber(conc.position_share_of_visible_book_pct).toFixed(1)}%` : "—"}</strong></span>
            <span>Book Slot: <code>#${esc(String(ctx.orderbook_slot))}</code></span>
          </div>
        </div>
      </section>

      <!-- B. 5-Tab Decision-Oriented Exit Intelligence Report -->
      <section class="v2-surface v2-tabs-shell">
        <div class="v2-tab-bar" role="tablist" aria-label="Perpetual exit analysis sections">
          <button type="button" class="v2-tab-btn${state.perpsWorkbenchTab === "overview" ? " active" : ""}" data-v2-tab="overview" role="tab" aria-selected="${String(state.perpsWorkbenchTab === "overview")}">Exit Summary</button>
          <button type="button" class="v2-tab-btn${state.perpsWorkbenchTab === "liquidity" ? " active" : ""}" data-v2-tab="liquidity" role="tab" aria-selected="${String(state.perpsWorkbenchTab === "liquidity")}">Order Book &amp; Depth</button>
          <button type="button" class="v2-tab-btn${state.perpsWorkbenchTab === "sensitivity" ? " active" : ""}" data-v2-tab="sensitivity" role="tab" aria-selected="${String(state.perpsWorkbenchTab === "sensitivity")}">Size Sensitivity</button>
          <button type="button" class="v2-tab-btn${state.perpsWorkbenchTab === "stress" ? " active" : ""}" data-v2-tab="stress" role="tab" aria-selected="${String(state.perpsWorkbenchTab === "stress")}">Stress Scenarios</button>
          <button type="button" class="v2-tab-btn${state.perpsWorkbenchTab === "resilience" ? " active" : ""}" data-v2-tab="resilience" role="tab" aria-selected="${String(state.perpsWorkbenchTab === "resilience")}">Exit Resilience</button>
        </div>
        <div id="perps-v2-tab-panel" class="v2-tab-panel">
          ${buildTabPanelHtml(state.perpsWorkbenchTab)}
        </div>
      </section>
    `;

    const bindActivePanelInteractions = () => {
      const statusEl = document.getElementById("perps-tv-status-line");
      if (statusEl) {
        for (const node of document.querySelectorAll("[data-tv-idx]")) {
          const idx = Number(node.getAttribute("data-tv-idx"));
          const pt = (result.size_sensitivity_curve || [])[idx];
          if (!pt) continue;
          const onHover = () => {
            statusEl.innerHTML = formatTvStatusLine(pt);
          };
          node.addEventListener("mouseenter", onHover);
          node.addEventListener("focus", onHover);
        }
      }

      for (const metricBtn of document.querySelectorAll("[data-tv-metric]")) {
        metricBtn.addEventListener("click", () => {
          const nextMetric = metricBtn.dataset.tvMetric || "friction_bps";
          state.perpsChartMetric = nextMetric;
          for (const b of document.querySelectorAll("[data-tv-metric]")) {
            const active = b.dataset.tvMetric === nextMetric;
            b.classList.toggle("active", active);
            b.setAttribute("aria-selected", String(active));
          }
          const slot = document.getElementById("perps-tv-chart-slot");
          if (slot) {
            slot.innerHTML = renderPerpsSizeSensitivitySvg(
              result.size_sensitivity_curve,
              nextMetric,
            );
            bindActivePanelInteractions();
          }
        });
      }

      for (const jumpBtn of document.querySelectorAll("[data-v2-jump]")) {
        jumpBtn.addEventListener("click", () => {
          const targetTab = jumpBtn.dataset.v2Jump || "overview";
          switchV2Tab(targetTab);
        });
      }
    };

    const switchV2Tab = (nextTab, tabOpts = {}) => {
      const safeTab = VALID_PERPS_TABS.has(nextTab) ? nextTab : "overview";
      state.perpsWorkbenchTab = safeTab;
      const historyMode = tabOpts.historyMode ?? "push";
      if (state.activeView === "perps") {
        syncBrowserHistory("perps", safeTab, historyMode);
      }
      for (const btn of el.perpsResultsView.querySelectorAll("[data-v2-tab]")) {
        const active = btn.dataset.v2Tab === safeTab;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-selected", String(active));
      }
      const panelEl = document.getElementById("perps-v2-tab-panel");
      if (panelEl) {
        panelEl.innerHTML = buildTabPanelHtml(safeTab);
        bindActivePanelInteractions();
      }
    };
    activePerpsTabSwitcher = switchV2Tab;

    for (const tabBtn of el.perpsResultsView.querySelectorAll("[data-v2-tab]")) {
      tabBtn.addEventListener("click", () => {
        switchV2Tab(tabBtn.dataset.v2Tab || "overview");
      });
    }

    bindActivePanelInteractions();

    const copyBtn = document.getElementById("perps-copy-summary-btn");
    if (copyBtn) {
      copyBtn.addEventListener("click", async () => {
        const summary = buildPerpsPlainTextSummary(result);
        try {
          await navigator.clipboard.writeText(summary);
          copyBtn.textContent = "Copied!";
          setTimeout(() => {
            copyBtn.textContent = "Copy Summary";
          }, 1800);
        } catch {
          copyBtn.textContent = "Clipboard Blocked";
        }
      });
    }

    const saveBtn = document.getElementById("perps-save-btn");
    if (saveBtn) {
      let saveResetTimer = null;
      saveBtn.addEventListener("click", async () => {
        if (state.perpsSaveInFlight) return;
        if (saveResetTimer) {
          clearTimeout(saveResetTimer);
          saveResetTimer = null;
        }
        saveBtn.disabled = true;
        saveBtn.textContent = "Saving…";
        if (el.perpsFormError) {
          el.perpsFormError.classList.add("hidden");
          el.perpsFormError.textContent = "";
        }
        const outcome = await saveCurrentPerpsSnapshot(result);
        if (outcome.skipped) {
          return;
        }
        if (outcome.ok) {
          saveBtn.textContent = "Saved ✓";
          saveResetTimer = setTimeout(() => {
            saveResetTimer = null;
            saveBtn.disabled = false;
            saveBtn.textContent = "Save Snapshot";
          }, 2200);
        } else {
          saveBtn.disabled = false;
          saveBtn.textContent = "Save Snapshot";
          if (el.perpsFormError) {
            el.perpsFormError.textContent =
              outcome.error || "Unable to save snapshot";
            el.perpsFormError.classList.remove("hidden");
          } else {
            showGlobalError(outcome.error || "Unable to save snapshot");
          }
        }
      });
    }

    const handleReassessClick = async (btnEl) => {
      const originalBtnLabel = btnEl ? btnEl.textContent : "";
      if (btnEl) {
        btnEl.disabled = true;
        btnEl.textContent = "Reassessing Live…";
      }
      const baseline = result;
      const baselineLabel = state.perpsViewingSavedMeta
        ? `Saved Snapshot (${fmtTimeUtcShort(state.perpsViewingSavedMeta.saved_at_utc)})`
        : `Previous Snapshot (Slot #${baseline.market_context.orderbook_slot})`;
      const payload = buildPayloadFromAssessment(baseline);
      if (!payload) {
        if (btnEl) {
          btnEl.disabled = false;
          btnEl.textContent = originalBtnLabel || "Reassess Live";
        }
        const errMsg =
          "Cannot reassess this snapshot because its collateral or entry-price metadata is missing or unsupported.";
        if (el.perpsFormError) {
          el.perpsFormError.textContent = errMsg;
          el.perpsFormError.classList.remove("hidden");
        } else {
          showGlobalError(errMsg);
        }
        return;
      }
      await loadPerpsMarketTelemetry(payload.symbol);
      const fresh = await submitPerpsAssessment(payload, { preserveComparison: true });
      if (fresh) {
        state.perpsViewingSavedMeta = null;
        state.perpsComparison = {
          baseline,
          fresh,
          baselineLabel,
          freshLabel: `Fresh Live Snapshot (Slot #${fresh.market_context.orderbook_slot})`,
        };
        renderPerpsComparisonPanel(el.perpsComparisonSlot, state.perpsComparison, () => {
          state.perpsComparison = null;
          renderPerpsComparisonPanel(el.perpsComparisonSlot, null);
        });
      } else if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = originalBtnLabel || "Reassess Live";
      }
    };

    const reassessBtn = document.getElementById("perps-reassess-btn");
    if (reassessBtn) {
      reassessBtn.addEventListener("click", () => void handleReassessClick(reassessBtn));
    }
    const savedReassessBtn = document.getElementById("perps-saved-reassess-btn");
    if (savedReassessBtn) {
      savedReassessBtn.addEventListener("click", () => void handleReassessClick(savedReassessBtn));
    }
  }

  function isValidBrowserPerpsMarketItem(item) {
    if (!isPlainBrowserRecord(item)) return false;
    if (!isNonEmptyBrowserString(item.symbol)) return false;
    if (item.market_status !== undefined) {
      if (!isNonEmptyBrowserString(item.market_status)) return false;
    }
    return true;
  }

  function formatActiveMarketsCountLabel(status, count) {
    if (status === "loading") {
      return "Loading markets…";
    }
    if (status === "ready" && Number.isSafeInteger(count) && count >= 0) {
      return count === 1 ? "1 Active Market" : `${count} Active Markets`;
    }
    return "Markets unavailable";
  }

  function syncActiveMarketsCountUi() {
    if (el.overviewActiveMarketsCount) {
      el.overviewActiveMarketsCount.textContent = formatActiveMarketsCountLabel(
        state.perpsMarketsStatus,
        state.perpsMarkets.length,
      );
    }
    if (el.marketsCountMeta) {
      if (state.perpsMarketsStatus === "loading") {
        el.marketsCountMeta.textContent = "Loading live Phoenix markets…";
      } else if (state.perpsMarketsStatus === "unavailable") {
        el.marketsCountMeta.textContent =
          "Active Phoenix markets unavailable (perp-api.phoenix.trade)";
      }
    }
  }

  function ensurePerpsMarketsLoaded(forceReload = false) {
    if (!forceReload && state.perpsMarketsLoaded && state.perpsMarketsStatus === "ready") {
      syncActiveMarketsCountUi();
      return Promise.resolve(true);
    }
    if (!forceReload && state.perpsMarketsInFlightPromise) {
      return state.perpsMarketsInFlightPromise;
    }
    return loadPerpsMarkets();
  }

  async function loadPerpsMarkets() {
    const reqSeq = ++state.perpsMarketsRequestSeq;
    state.perpsMarketsStatus = "loading";
    syncActiveMarketsCountUi();
    renderMarketsExplorerTable();

    const applyFailure = (msg) => {
      if (reqSeq !== state.perpsMarketsRequestSeq) return false;
      state.perpsMarkets = [];
      state.perpsMarketsLoaded = false;
      state.perpsMarketsStatus = "unavailable";
      syncActiveMarketsCountUi();
      renderPerpsMarketDropdown();
      renderMarketsExplorerTable();
      renderPerpsUnavailableState(msg, () => void ensurePerpsInitialized(true));
      return false;
    };

    const runPromise = (async () => {
      let resp;
      try {
        resp = await fetch("/api/perps/markets");
      } catch (err) {
        const msg =
          err instanceof Error
            ? `Live Phoenix perpetual markets are currently unavailable: ${err.message}`
            : "Live Phoenix perpetual markets are currently unavailable";
        return applyFailure(msg);
      }

      if (reqSeq !== state.perpsMarketsRequestSeq) return false;

      const data = await safeParseJson(resp);
      if (reqSeq !== state.perpsMarketsRequestSeq) return false;

      if (
        !resp.ok ||
        !isPlainBrowserRecord(data) ||
        !Array.isArray(data.markets) ||
        !data.markets.every(isValidBrowserPerpsMarketItem)
      ) {
        const msg = formatApiError(
          resp,
          data,
          "Live Phoenix perpetual markets are currently unavailable",
        );
        return applyFailure(msg);
      }

      const activeMarkets = data.markets.filter(
        (m) => m.market_status === undefined || m.market_status === "active",
      );

      state.perpsMarkets = activeMarkets;
      state.perpsMarketsLoaded = true;
      state.perpsMarketsStatus = "ready";
      if (
        !state.perpsMarkets.some((m) => m.symbol === state.perpsSelectedSymbol) &&
        state.perpsMarkets.length > 0
      ) {
        state.perpsSelectedSymbol = state.perpsMarkets[0].symbol;
      }
      updatePerpsBannerFromFreshness(
        data.data_freshness?.freshness_status || "live",
      );
      renderPerpsMarketDropdown();
      syncActiveMarketsCountUi();
      renderMarketsExplorerTable();
      return true;
    })();

    state.perpsMarketsInFlightPromise = runPromise;
    try {
      return await runPromise;
    } finally {
      if (reqSeq === state.perpsMarketsRequestSeq) {
        state.perpsMarketsInFlightPromise = null;
      }
    }
  }

  async function loadPerpsMarketTelemetry(symbol) {
    if (el.perpsMarketBar) {
      if (state.perpsSnapshot) {
        // Keep existing telemetry layout intact during refresh to prevent layout shift (CLS)
        el.perpsMarketBar.classList.add("is-loading");
      } else {
        el.perpsMarketBar.innerHTML = `<p class="empty-inline">Fetching live Phoenix order book, mark price, and funding for <strong>${esc(symbol)}</strong>…</p>`;
      }
    }
    if (el.perpsRefreshBtn) {
      el.perpsRefreshBtn.disabled = true;
      el.perpsRefreshBtn.textContent = "Refreshing Live Phoenix…";
    }
    try {
      const resp = await fetch(
        `/api/perps/market/${encodeURIComponent(symbol)}`,
      );
      const data = await safeParseJson(resp);
      if (!resp.ok || !data) {
        const msg = formatApiError(
          resp,
          data,
          `Phoenix live telemetry unavailable for ${symbol}`,
        );
        renderPerpsUnavailableState(
          msg,
          () => void loadPerpsMarketTelemetry(symbol),
        );
        return null;
      }
      state.perpsSnapshot = data;
      updatePerpsBannerFromFreshness(
        data.data_freshness?.freshness_status || "live",
      );
      renderPerpsTelemetryBar(data);
      syncPerpsFormIndicators();
      return data;
    } catch (err) {
      const msg =
        err instanceof Error
          ? `Unable to fetch Phoenix telemetry for ${symbol}: ${err.message}`
          : `Unable to fetch Phoenix telemetry for ${symbol}`;
      renderPerpsUnavailableState(
        msg,
        () => void loadPerpsMarketTelemetry(symbol),
      );
      return null;
    } finally {
      if (el.perpsMarketBar) {
        el.perpsMarketBar.classList.remove("is-loading");
      }
      if (el.perpsRefreshBtn) {
        el.perpsRefreshBtn.disabled = false;
        el.perpsRefreshBtn.textContent = "Refresh Live";
      }
    }
  }

  function readStrictFiniteNumber(value) {
    return isFiniteBrowserNumber(value) ? value : null;
  }

  /**
   * Resolves the canonical collateral accounting mode of a Perps assessment
   * position without conflating explicit deposited collateral (`explicit_collateral`),
   * current effective leverage (`leverage`), `default_1x`, genuine legacy v1.0
   * snapshots (`undefined`), and malformed/unsupported metadata (`invalid`).
   */
  function resolveAssessmentCollateralMode(pos) {
    if (!isPlainBrowserRecord(pos)) return "invalid";
    const rawMode = pos.collateral_input_mode;
    if (rawMode === undefined) {
      return "legacy_unspecified";
    }
    if (
      typeof rawMode === "string" &&
      VALID_BROWSER_COLLATERAL_INPUT_MODES.has(rawMode)
    ) {
      return rawMode;
    }
    return "invalid";
  }

  function resolveAssessmentEntryPriceMetadata(pos) {
    if (!isPlainBrowserRecord(pos)) {
      return { valid: false, explicitEntry: null };
    }
    const assumedMark = pos.entry_price_assumed_mark;
    if (assumedMark === undefined || assumedMark === true) {
      return { valid: true, explicitEntry: null };
    }
    if (assumedMark === false) {
      const entry = readStrictFiniteNumber(pos.entry_price);
      if (entry === null || entry <= 0) {
        return { valid: false, explicitEntry: null };
      }
      return { valid: true, explicitEntry: entry };
    }
    return { valid: false, explicitEntry: null };
  }

  function resolveAssessmentExplicitEntryPrice(pos) {
    const meta = resolveAssessmentEntryPriceMetadata(pos);
    return meta.valid ? meta.explicitEntry : null;
  }

  function buildPayloadFromAssessment(assess) {
    if (
      !isPlainBrowserRecord(assess) ||
      !isPlainBrowserRecord(assess.market_context) ||
      !isPlainBrowserRecord(assess.position)
    ) {
      return null;
    }
    const pos = assess.position;
    const sym = isNonEmptyBrowserString(assess.market_context.symbol)
      ? assess.market_context.symbol.trim()
      : "";
    const notional = readStrictFiniteNumber(pos.notional_usd);
    if (
      !sym ||
      (pos.side !== "long" && pos.side !== "short") ||
      notional === null ||
      notional <= 0
    ) {
      return null;
    }

    const payload = {
      symbol: sym,
      side: pos.side,
      notional_usd: notional,
    };

    const mode = resolveAssessmentCollateralMode(pos);
    const lev = readStrictFiniteNumber(pos.implied_leverage);
    const collat = readStrictFiniteNumber(pos.collateral_usd);

    if (mode === "explicit_collateral") {
      if (collat === null || collat <= 0) {
        return null;
      }
      payload.collateral_usd = collat;
    } else if (mode === "leverage") {
      if (lev === null || lev < 1 || lev > 100) {
        return null;
      }
      payload.leverage = lev;
    } else if (mode === "default_1x") {
      // Omit both collateral_usd and leverage so recalculation preserves default_1x.
    } else if (mode === "legacy_unspecified") {
      // Documented legacy v1.0 fallback (snapshots recorded before collateral_input_mode existed):
      // prefer in-range implied leverage [1..100], else preserve positive collateral_usd.
      if (lev !== null && lev >= 1 && lev <= 100) {
        payload.leverage = lev;
      } else if (collat !== null && collat > 0) {
        payload.collateral_usd = collat;
      }
    } else {
      // Malformed or unsupported collateral_input_mode: fail closed so invalid
      // metadata can never silently select a different accounting mode.
      return null;
    }

    const entryMeta = resolveAssessmentEntryPriceMetadata(pos);
    if (!entryMeta.valid) {
      return null;
    }
    if (entryMeta.explicitEntry !== null) {
      payload.entry_price = entryMeta.explicitEntry;
    }

    return payload;
  }

  function applyAssessmentInputsToForm(assess) {
    if (
      !isPlainBrowserRecord(assess) ||
      !isPlainBrowserRecord(assess.market_context) ||
      !isPlainBrowserRecord(assess.position)
    ) {
      return false;
    }
    const pos = assess.position;
    const sym = isNonEmptyBrowserString(assess.market_context.symbol)
      ? assess.market_context.symbol.trim()
      : state.perpsSelectedSymbol;
    state.perpsSelectedSymbol = sym;
    if (pos.side === "long" || pos.side === "short") {
      setPerpsSide(pos.side);
    }
    if (el.perpsMarketSelect) el.perpsMarketSelect.value = sym;
    const notional = readStrictFiniteNumber(pos.notional_usd);
    if (el.perpsNotionalInput) {
      el.perpsNotionalInput.value =
        notional !== null && notional > 0 ? String(notional) : "";
    }

    const restoredPayload = buildPayloadFromAssessment(assess);
    let nextLevValue = "";
    let nextCollatValue = "";
    let nextEntryValue = "";

    if (restoredPayload) {
      if (restoredPayload.collateral_usd !== undefined) {
        nextCollatValue = String(restoredPayload.collateral_usd);
      } else if (restoredPayload.leverage !== undefined) {
        nextLevValue = String(restoredPayload.leverage);
      }
      if (restoredPayload.entry_price !== undefined) {
        nextEntryValue = String(restoredPayload.entry_price);
      }
    }

    if (el.perpsLeverageInput) {
      el.perpsLeverageInput.value = nextLevValue;
    }
    if (el.perpsCollateralInput) {
      el.perpsCollateralInput.value = nextCollatValue;
    }
    if (el.perpsEntryInput) {
      el.perpsEntryInput.value = nextEntryValue;
    }

    syncPerpsFormIndicators();
    return restoredPayload !== null;
  }

  // ========================================================================
  // SCREEN 6: REASSESSMENT & CHANGE DETECTION DIFF ENGINE
  // ========================================================================
  function fmtDelta(val, suffix = "", decimals = 2) {
    if (val === null || val === undefined || !Number.isFinite(Number(val))) return "—";
    const n = Number(val);
    if (Math.abs(n) < 1e-6) return `0${suffix}`;
    const sign = n > 0 ? "+" : "";
    return `${sign}${n.toFixed(decimals)}${suffix}`;
  }

  function renderPerpsComparisonPanel(container, comp, onDismiss) {
    if (!container) return;
    if (!comp || !comp.baseline || !comp.fresh) {
      container.classList.add("hidden");
      container.innerHTML = "";
      return;
    }
    const a = comp.baseline;
    const b = comp.fresh;
    const aNotional = readStrictFiniteNumber(a.position.notional_usd);
    const bNotional = readStrictFiniteNumber(b.position.notional_usd);
    const aLev = readStrictFiniteNumber(a.position.implied_leverage);
    const bLev = readStrictFiniteNumber(b.position.implied_leverage);
    const aMode = resolveAssessmentCollateralMode(a.position);
    const bMode = resolveAssessmentCollateralMode(b.position);
    const aCollat = readStrictFiniteNumber(a.position.collateral_usd);
    const bCollat = readStrictFiniteNumber(b.position.collateral_usd);
    const aEntryMeta = resolveAssessmentEntryPriceMetadata(a.position);
    const bEntryMeta = resolveAssessmentEntryPriceMetadata(b.position);
    const sameCollateralInputs =
      aMode !== "invalid" &&
      bMode !== "invalid" &&
      aMode === bMode &&
      (aMode === "explicit_collateral"
        ? aCollat !== null &&
          bCollat !== null &&
          aCollat > 0 &&
          bCollat > 0 &&
          Math.abs(aCollat - bCollat) < 0.01
        : aMode === "default_1x"
          ? true
          : aMode === "leverage"
            ? aLev !== null &&
              bLev !== null &&
              aLev >= 1 &&
              aLev <= 100 &&
              bLev >= 1 &&
              bLev <= 100 &&
              Math.abs(aLev - bLev) < 0.01
            : (aLev === null && bLev === null) ||
              (aLev !== null && bLev !== null && Math.abs(aLev - bLev) < 0.01));
    const sameEntryInputs =
      aEntryMeta.valid &&
      bEntryMeta.valid &&
      ((aEntryMeta.explicitEntry === null &&
        bEntryMeta.explicitEntry === null) ||
        (aEntryMeta.explicitEntry !== null &&
          bEntryMeta.explicitEntry !== null &&
          Math.abs(aEntryMeta.explicitEntry - bEntryMeta.explicitEntry) <
            1e-9));
    const sameInputs =
      a.market_context.symbol === b.market_context.symbol &&
      a.position.side === b.position.side &&
      aNotional !== null &&
      bNotional !== null &&
      Math.abs(aNotional - bNotional) < 0.01 &&
      sameCollateralInputs &&
      sameEntryInputs;

    const aCost = parseFiniteNumber(
      a.exit_execution_estimate.total_estimated_exit_friction_bps,
    );
    const bCost = parseFiniteNumber(
      b.exit_execution_estimate.total_estimated_exit_friction_bps,
    );
    const costDeltaBps = aCost !== null && bCost !== null ? bCost - aCost : null;
    const aCostUsd = parseFiniteNumber(
      a.exit_execution_estimate.total_estimated_exit_friction_usd,
    );
    const bCostUsd = parseFiniteNumber(
      b.exit_execution_estimate.total_estimated_exit_friction_usd,
    );
    const costDeltaUsd =
      aCostUsd !== null && bCostUsd !== null ? bCostUsd - aCostUsd : null;

    const aCov = parseFiniteNumber(a.exit_execution_estimate.coverage_pct);
    const bCov = parseFiniteNumber(b.exit_execution_estimate.coverage_pct);
    const covDelta = aCov !== null && bCov !== null ? bCov - aCov : null;
    const eitherCovUnavailable = aCov === null || bCov === null;

    const aSpread = parseFiniteNumber(a.market_context.spread_bps);
    const bSpread = parseFiniteNumber(b.market_context.spread_bps);
    const spreadDelta =
      aSpread !== null && bSpread !== null ? bSpread - aSpread : null;

    const aDepthUsd = parseFiniteNumber(
      a.orderbook_concentration.total_visible_closing_depth_usd,
    );
    const bDepthUsd = parseFiniteNumber(
      b.orderbook_concentration.total_visible_closing_depth_usd,
    );
    const depthDelta =
      aDepthUsd !== null && bDepthUsd !== null ? bDepthUsd - aDepthUsd : null;

    const aTop3 = parseFiniteNumber(
      a.orderbook_concentration.top_3_levels_share_pct,
    );
    const bTop3 = parseFiniteNumber(
      b.orderbook_concentration.top_3_levels_share_pct,
    );
    const top3Delta = aTop3 !== null && bTop3 !== null ? bTop3 - aTop3 : null;
    const slotDelta =
      Number(b.market_context.orderbook_slot) - Number(a.market_context.orderbook_slot);

    const aSevere = (a.stress_scenarios || [])[a.stress_scenarios.length - 1];
    const bSevere = (b.stress_scenarios || [])[b.stress_scenarios.length - 1];
    const aMmStatus = aSevere?.illustrative_maintenance_margin?.status || "—";
    const bMmStatus = bSevere?.illustrative_maintenance_margin?.status || "—";
    const stressChanged = aMmStatus !== bMmStatus;

    const aIntegrity = a.market_context.book_integrity_status || "NORMAL";
    const bIntegrity = b.market_context.book_integrity_status || "NORMAL";
    const aSanitized = isPerpsSanitizedCoverageRecord(
      a.exit_execution_estimate,
      a.market_context,
    );
    const bSanitized = isPerpsSanitizedCoverageRecord(
      b.exit_execution_estimate,
      b.market_context,
    );
    const aOppCorrupt = Boolean(a.market_context.opposite_side_corrupted);
    const bOppCorrupt = Boolean(b.market_context.opposite_side_corrupted);
    const aTrustLabel =
      aCov === null
        ? aSanitized
          ? "Coverage unavailable · sanitized subset"
          : "Coverage unavailable"
        : aSanitized
          ? "Unverified sanitized subset"
          : aOppCorrupt
            ? "Closing side clean · whole book degraded"
            : "Verified visible book";
    const bTrustLabel =
      bCov === null
        ? bSanitized
          ? "Coverage unavailable · sanitized subset"
          : "Coverage unavailable"
        : bSanitized
          ? "Unverified sanitized subset"
          : bOppCorrupt
            ? "Closing side clean · whole book degraded"
            : "Verified visible book";
    const trustDiffers =
      aIntegrity !== bIntegrity ||
      aSanitized !== bSanitized ||
      aOppCorrupt !== bOppCorrupt ||
      (aCov === null) !== (bCov === null);
    const eitherSanitized = aSanitized || bSanitized;
    const eitherNonNormal =
      aIntegrity !== "NORMAL" ||
      bIntegrity !== "NORMAL" ||
      eitherSanitized ||
      eitherCovUnavailable ||
      aOppCorrupt ||
      bOppCorrupt;

    const formatCompCoverageCell = (covVal, sanitized, integrity, oppCorrupt) => {
      if (covVal === null) {
        const tag = sanitized
          ? "Unavailable · sanitized subset"
          : "Coverage unavailable";
        return `—<div class="muted-caption"><span class="tag-sm tag-excl">${esc(tag)}</span></div>`;
      }
      const pctStr = `${esc(covVal.toFixed(1))}%`;
      if (sanitized) {
        const tag =
          covVal <= 0
            ? "0% usable (corrupted book)"
            : "Sanitized subset · unverified";
        return `${pctStr}<div class="muted-caption"><span class="tag-sm tag-excl">${esc(tag)}</span></div>`;
      }
      if (oppCorrupt) {
        return `${pctStr}<div class="muted-caption">Closing side clean · whole book degraded</div>`;
      }
      if (integrity !== "NORMAL") {
        return `${pctStr}<div class="muted-caption">${esc(integrity)}</div>`;
      }
      return pctStr;
    };

    const covDeltaCls =
      eitherCovUnavailable ||
      covDelta === null ||
      aSanitized !== bSanitized ||
      eitherSanitized
        ? ""
        : covDelta < -0.1
          ? "neg"
          : covDelta > 0.1
            ? "pos"
            : "";
    const covDeltaQualifier = eitherCovUnavailable
      ? '<div class="muted-caption"><span class="tag-sm tag-excl">Not comparable · coverage unavailable</span></div>'
      : aSanitized !== bSanitized
        ? '<div class="muted-caption"><span class="tag-sm tag-excl">Not directly comparable · trust mismatch</span></div>'
        : eitherSanitized
          ? '<div class="muted-caption"><span class="tag-sm tag-excl">Sanitized subsets · unverified</span></div>'
          : trustDiffers
            ? '<div class="muted-caption">Integrity status changed</div>'
            : "";

    // Plain-language change narrative
    const notes = [];
    if (!sameInputs) {
      notes.push(
        `Position assumptions differ (${a.market_context.symbol} ${a.position.side.toUpperCase()} ${fmtUsd(a.position.notional_usd, 0)} ${formatPerpsLeverageLabel(a.position.implied_leverage)} vs. ${b.market_context.symbol} ${b.position.side.toUpperCase()} ${fmtUsd(b.position.notional_usd, 0)} ${formatPerpsLeverageLabel(b.position.implied_leverage)}), so differences reflect both position inputs and market state.`,
      );
    }
    if (eitherCovUnavailable) {
      notes.push(
        "Visible depth coverage is unavailable in one or both snapshots; coverage delta cannot be computed or treated as directly comparable.",
      );
    } else if (trustDiffers) {
      notes.push(
        `Book integrity / coverage trust changed between snapshots (${aIntegrity} · ${aTrustLabel} vs. ${bIntegrity} · ${bTrustLabel}); raw coverage percentages are not directly comparable as authoritative full-book coverage.`,
      );
    } else if (eitherSanitized) {
      notes.push(
        `Both snapshots reflect degraded sanitized-subset books (${aIntegrity}); coverage percentages are unverified and not authoritative full-book measurements.`,
      );
    }
    if (costDeltaBps !== null) {
      if (Math.abs(costDeltaBps) < 0.05) {
        notes.push("Estimated closing friction remained virtually unchanged.");
      } else {
        notes.push(
          `Estimated close friction ${costDeltaBps > 0 ? "increased" : "improved"} by ${fmtDelta(costDeltaBps, " bps")} (${fmtSignedUsd(costDeltaUsd)}).`,
        );
      }
    }
    if (covDelta !== null && Math.abs(covDelta) >= 0.1) {
      notes.push(
        eitherSanitized
          ? `Sanitized-subset coverage shifted ${fmtDelta(covDelta, "%", 1)} (unverified — not authoritative full-book coverage).`
          : `Visible depth coverage shifted ${fmtDelta(covDelta, "%", 1)}.`,
      );
    }
    if (depthDelta !== null && Math.abs(depthDelta) >= 1000) {
      notes.push(
        `Close-side visible liquidity ${depthDelta > 0 ? "expanded" : "contracted"} by ${fmtSignedUsd(depthDelta)}.`,
      );
    }
    if (stressChanged) {
      notes.push(
        `Severe-stress illustrative MM classification shifted from ${aMmStatus.replace(/_/g, " ")} to ${bMmStatus.replace(/_/g, " ")}.`,
      );
    } else {
      notes.push("Severe-stress illustrative MM status remained unchanged.");
    }

    const integrityComparisonRow = eitherNonNormal
      ? `
                <tr>
                  <td><strong>Book Integrity &amp; Coverage Trust</strong></td>
                  <td class="mono num-col">${esc(aIntegrity)}<div class="muted-caption">${esc(aTrustLabel)}</div></td>
                  <td class="mono num-col">${esc(bIntegrity)}<div class="muted-caption">${esc(bTrustLabel)}</div></td>
                  <td class="mono num-col">${trustDiffers ? '<span class="tag-sm tag-excl">Integrity / Trust Changed</span>' : '<span class="tag-sm tag-excl">Both Non-Normal</span>'}</td>
                </tr>`
      : "";

    container.classList.remove("hidden");
    container.innerHTML = `
      <section class="v2-surface v4-diff-card" aria-label="Reassessment and change detection comparison">
        <div class="v4-diff-head">
          <div>
            <span class="v2-kicker">Reassessment &amp; Change Detection</span>
            <h3>${esc(comp.baselineLabel)} → ${esc(comp.freshLabel)}</h3>
          </div>
          <div class="v4-diff-head-actions">
            <span class="badge ${sameInputs ? "badge-limited" : "badge-exploratory"}">
              ${sameInputs ? "IDENTICAL POSITION INPUTS · MARKET CHANGE ONLY" : "INPUTS DIFFER · MIXED ASSUMPTION & MARKET CHANGE"}
            </span>
            <button type="button" class="btn btn-ghost btn-compact v4-diff-dismiss">Dismiss</button>
          </div>
        </div>
        <div class="v4-diff-body">
          <p class="v4-diff-summary">${esc(notes.join(" "))}</p>
          <div class="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Exit Metric</th>
                  <th class="num-col">Baseline (Slot #${esc(String(a.market_context.orderbook_slot))})</th>
                  <th class="num-col">Comparison (Slot #${esc(String(b.market_context.orderbook_slot))})</th>
                  <th class="num-col">Observed Change</th>
                </tr>
              </thead>
              <tbody>
                ${integrityComparisonRow}
                <tr>
                  <td><strong>Estimated Close Cost</strong></td>
                  <td class="mono num-col">${esc(fmtPerpsBps(aCost))} (${esc(fmtUsd(a.exit_execution_estimate.total_estimated_exit_friction_usd, 2))})</td>
                  <td class="mono num-col">${esc(fmtPerpsBps(bCost))} (${esc(fmtUsd(b.exit_execution_estimate.total_estimated_exit_friction_usd, 2))})</td>
                  <td class="mono num-col ${costDeltaBps > 0.05 ? "neg" : costDeltaBps < -0.05 ? "pos" : ""}">${esc(fmtDelta(costDeltaBps, " bps"))}</td>
                </tr>
                <tr>
                  <td><strong>Visible Depth Coverage</strong></td>
                  <td class="mono num-col">${formatCompCoverageCell(aCov, aSanitized, aIntegrity, aOppCorrupt)}</td>
                  <td class="mono num-col">${formatCompCoverageCell(bCov, bSanitized, bIntegrity, bOppCorrupt)}</td>
                  <td class="mono num-col ${covDeltaCls}">${esc(fmtDelta(covDelta, "%", 1))}${covDeltaQualifier}</td>
                </tr>
                <tr>
                  <td><strong>Top-of-Book Spread</strong></td>
                  <td class="mono num-col">${aSpread !== null ? `${aSpread.toFixed(2)} bps` : "—"}</td>
                  <td class="mono num-col">${bSpread !== null ? `${bSpread.toFixed(2)} bps` : "—"}</td>
                  <td class="mono num-col ${spreadDelta !== null && spreadDelta > 0.05 ? "neg" : spreadDelta !== null && spreadDelta < -0.05 ? "pos" : ""}">${esc(fmtDelta(spreadDelta, " bps"))}</td>
                </tr>
                <tr>
                  <td><strong>Close-Side Visible Liquidity</strong></td>
                  <td class="mono num-col">${esc(fmtCompactUsd(aDepthUsd))}</td>
                  <td class="mono num-col">${esc(fmtCompactUsd(bDepthUsd))}</td>
                  <td class="mono num-col ${depthDelta !== null && depthDelta < -1000 ? "neg" : depthDelta !== null && depthDelta > 1000 ? "pos" : ""}">${esc(fmtSignedUsd(depthDelta))}</td>
                </tr>
                <tr>
                  <td><strong>Top-3 Level Concentration</strong></td>
                  <td class="mono num-col">${aTop3 !== null ? `${esc(aTop3.toFixed(1))}%` : "—"}</td>
                  <td class="mono num-col">${bTop3 !== null ? `${esc(bTop3.toFixed(1))}%` : "—"}</td>
                  <td class="mono num-col ${top3Delta !== null && top3Delta > 0.5 ? "neg" : top3Delta !== null && top3Delta < -0.5 ? "pos" : ""}">${esc(fmtDelta(top3Delta, "%", 1))}</td>
                </tr>
                <tr>
                  <td><strong>Data Freshness &amp; Solana Slot</strong></td>
                  <td class="mono num-col">${esc(String(a.data_freshness.freshness_status).toUpperCase())} · #${esc(String(a.market_context.orderbook_slot))}</td>
                  <td class="mono num-col">${esc(String(b.data_freshness.freshness_status).toUpperCase())} · #${esc(String(b.market_context.orderbook_slot))}</td>
                  <td class="mono num-col">${slotDelta >= 0 ? `+${slotDelta}` : String(slotDelta)} slots</td>
                </tr>
                <tr>
                  <td><strong>Severe Stress (Illustrative MM)</strong></td>
                  <td class="mono num-col">${esc(fmtUsd(aSevere?.stressed_estimated_equity_usd, 0))} · ${esc(aMmStatus.replace(/_/g, " "))}</td>
                  <td class="mono num-col">${esc(fmtUsd(bSevere?.stressed_estimated_equity_usd, 0))} · ${esc(bMmStatus.replace(/_/g, " "))}</td>
                  <td class="mono num-col">${stressChanged ? "Status Shifted" : "Unchanged"}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="muted-caption" style="margin-top:8px;">
            On-demand snapshot comparison only — EXITIQ does not continuously monitor positions or stream automated alerts.
          </p>
        </div>
      </section>
    `;

    const dismissBtn = container.querySelector(".v4-diff-dismiss");
    if (dismissBtn && onDismiss) {
      dismissBtn.addEventListener("click", onDismiss);
    }
  }

  // ========================================================================
  // SCREEN 2: MARKET EXPLORER (LIVE PHOENIX DIRECTORY)
  // ========================================================================
  const FEATURED_SOLANA_SYMBOLS = new Set([
    "SOL",
    "JUP",
    "RAY",
    "JTO",
    "PYTH",
    "WIF",
    "kBONK",
    "BONK",
    "BTC",
    "ETH",
  ]);

  function getFilteredExplorerMarkets() {
    const q = (state.marketsSearchQuery || "").trim().toLowerCase();
    const cat = state.marketsCategory || "all";
    return (state.perpsMarkets || []).filter((m) => {
      if (cat === "featured" && !FEATURED_SOLANA_SYMBOLS.has(m.symbol)) return false;
      if (cat === "crypto" && String(m.asset_class || "").toLowerCase() !== "crypto") return false;
      if (cat === "other" && String(m.asset_class || "").toLowerCase() === "crypto") return false;
      if (!q) return true;
      return (
        String(m.symbol || "").toLowerCase().includes(q) ||
        String(m.name || "").toLowerCase().includes(q)
      );
    });
  }

  function renderMarketsExplorerTable() {
    if (!el.marketsTableBody) return;
    if (state.perpsMarketsStatus === "loading") {
      if (el.marketsCountMeta) {
        el.marketsCountMeta.textContent = "Loading live Phoenix markets…";
      }
      el.marketsTableBody.innerHTML = `<tr><td colspan="6" class="empty-inline" style="padding:18px;">Loading active Phoenix perpetual markets…</td></tr>`;
      return;
    }
    if (state.perpsMarketsStatus === "unavailable") {
      if (el.marketsCountMeta) {
        el.marketsCountMeta.textContent =
          "Active Phoenix markets unavailable (perp-api.phoenix.trade)";
      }
      el.marketsTableBody.innerHTML = `<tr><td colspan="6" class="empty-inline" style="padding:18px;">Active Phoenix perpetual markets are currently unavailable.</td></tr>`;
      return;
    }
    const filtered = getFilteredExplorerMarkets();
    if (el.marketsCountMeta) {
      el.marketsCountMeta.textContent = `Showing ${filtered.length} of ${state.perpsMarkets.length} active live Phoenix perpetual markets (perp-api.phoenix.trade)`;
    }
    if (filtered.length === 0) {
      el.marketsTableBody.innerHTML = `<tr><td colspan="6" class="empty-inline" style="padding:18px;">No Phoenix perpetual markets match your filter.</td></tr>`;
      return;
    }

    el.marketsTableBody.innerHTML = filtered
      .map((m) => {
        const isSelected = m.symbol === state.marketsInspectedSymbol;
        const fundHours = Math.max(1, Math.round((m.funding_interval_seconds || 3600) / 3600));
        return `
          <tr class="v4-mkt-row${isSelected ? " active" : ""}" data-explore-sym="${esc(m.symbol)}">
            <td>
              <strong>${esc(m.symbol)}</strong>
              <div class="muted-caption">${esc(m.name || m.symbol)}</div>
            </td>
            <td><span class="tag-sm">${esc(m.asset_class || "Perp")}</span></td>
            <td class="mono num-col">${esc(String(m.max_leverage))}x</td>
            <td class="mono num-col">${parseFiniteNumber(m.taker_fee_bps) !== null ? `${esc(String(parseFiniteNumber(m.taker_fee_bps)))} bps` : "—"}</td>
            <td class="mono num-col">${esc(String(fundHours))}h</td>
            <td class="num-col">
              <button type="button" class="btn btn-secondary btn-compact" data-inspect-sym="${esc(m.symbol)}">
                ${isSelected ? "Inspecting" : "Inspect"}
              </button>
            </td>
          </tr>
        `;
      })
      .join("");

    for (const row of el.marketsTableBody.querySelectorAll("[data-explore-sym]")) {
      row.addEventListener("click", () => {
        const sym = row.getAttribute("data-explore-sym");
        if (sym) void inspectExplorerMarket(sym);
      });
    }
  }

  async function inspectExplorerMarket(symbol) {
    state.marketsInspectedSymbol = symbol;
    renderMarketsExplorerTable();
    if (!el.marketsInspectorBody) return;
    el.marketsInspectorBody.innerHTML = `<p class="empty-inline">Fetching live Phoenix order book, mark price, and funding for <strong>${esc(symbol)}</strong>…</p>`;

    try {
      const resp = await fetch(`/api/perps/market/${encodeURIComponent(symbol)}`);
      const snap = await safeParseJson(resp);
      if (!resp.ok || !snap) {
        const msg = formatApiError(resp, snap, `Unable to fetch live Phoenix snapshot for ${symbol}`);
        el.marketsInspectorBody.innerHTML = `
          <div class="alert-banner alert-danger" role="alert">
            <span class="badge badge-unavailable" style="margin-bottom:6px;">UNAVAILABLE</span>
            <div>${esc(msg)}</div>
          </div>
          <button type="button" id="inspector-retry-btn" class="btn btn-secondary btn-block">Retry Live Fetch</button>
        `;
        const retry = document.getElementById("inspector-retry-btn");
        if (retry) retry.addEventListener("click", () => void inspectExplorerMarket(symbol));
        return;
      }

      state.marketsInspectedSnapshot = snap;
      const df = snap.data_freshness || {};
      const inspectorBalance = buildPerpsBookBalanceHtml(
        snap.total_bid_depth_usd,
        snap.total_ask_depth_usd,
      );
      const bidDepth = inspectorBalance.bidDepth;
      const askDepth = inspectorBalance.askDepth;
      const funding = snap.funding || {};
      const fundText =
        funding.available && funding.latest_rate_pct_per_interval !== null
          ? `${funding.latest_rate_pct_per_interval}% / ${Math.round((funding.interval_seconds || 3600) / 3600)}h`
          : "Unavailable";
      const fundSub =
        funding.available && funding.annualized_rate_pct_est !== null
          ? `Est. ${funding.annualized_rate_pct_est}% APR`
          : funding.warning || "Non-fatal funding feed notice";

      el.marketsInspectorBody.innerHTML = `
        <div class="v4-inspector-head">
          <div>
            <span class="v2-kicker">${esc(snap.market?.name || snap.symbol)} Perpetual</span>
            <h3>${esc(snap.symbol)} · ${esc(fmtPrice(snap.mark_price))}</h3>
          </div>
          ${freshnessBadgeHtml(df.freshness_status, df.age_seconds)}
        </div>

        <div class="v4-inspector-grid">
          <div class="v4-inspector-cell">
            <span>Top of Book</span>
            <strong>${esc(fmtPrice(snap.best_bid))} / ${esc(fmtPrice(snap.best_ask))}</strong>
            <small>Spread ${esc(formatPerpsSpreadBpsLabel(snap.spread_bps, "—"))}</small>
          </div>
          <div class="v4-inspector-cell">
            <span>Latest Funding</span>
            <strong>${esc(fundText)}</strong>
            <small>${esc(fundSub)}</small>
          </div>
          <div class="v4-inspector-cell">
            <span>Visible Bids Depth</span>
            <strong class="pos">${esc(fmtCompactUsd(bidDepth))}</strong>
            <small>${esc(String(snap.bid_levels_count))} resting levels</small>
          </div>
          <div class="v4-inspector-cell">
            <span>Visible Asks Depth</span>
            <strong class="neg">${esc(fmtCompactUsd(askDepth))}</strong>
            <small>${esc(String(snap.ask_levels_count))} resting levels</small>
          </div>
        </div>

        <div class="v4-inspector-balance">
          ${inspectorBalance.labelsHtml}
          ${inspectorBalance.trackHtml}
        </div>

        <div class="v4-inspector-meta">
          <span>Max Leverage: <strong>${esc(String(snap.risk_parameters?.max_leverage))}x</strong></span>
          <span>Taker Fee: <strong>${parseFiniteNumber(snap.market?.taker_fee_bps) !== null ? `${esc(String(parseFiniteNumber(snap.market?.taker_fee_bps)))} bps` : "Unavailable"}</strong></span>
          <span>Slot: <code>#${esc(String(snap.orderbook_slot))}</code></span>
          <span>Fetched: <strong>${esc(fmtTimeUtcShort(df.fetched_at_utc))}</strong></span>
        </div>

        <button type="button" id="inspector-analyze-btn" class="btn btn-primary btn-block v2-assess-btn">
          Analyze an Exit on ${esc(snap.symbol)} →
        </button>
        <p class="submit-disclaimer">
          Live public REST data from <code>perp-api.phoenix.trade</code>. Volume &amp; open interest are not fabricated.
        </p>
      `;

      const analyzeBtn = document.getElementById("inspector-analyze-btn");
      if (analyzeBtn) {
        analyzeBtn.addEventListener("click", async () => {
          state.perpsSelectedSymbol = snap.symbol;
          state.perpsViewingSavedMeta = null;
          state.perpsComparison = null;
          renderPerpsComparisonPanel(el.perpsComparisonSlot, null);
          if (el.perpsMarketSelect) el.perpsMarketSelect.value = snap.symbol;
          if (el.perpsEntryInput) el.perpsEntryInput.value = "";
          await switchView("perps", { skipPerpsAutoInit: true, perpsTab: "overview" });
          const liveSnap = await loadPerpsMarketTelemetry(snap.symbol);
          if (liveSnap) {
            await submitPerpsAssessment(buildPerpsPayloadFromForm());
          }
        });
      }
    } catch (err) {
      el.marketsInspectorBody.innerHTML = `<div class="alert-banner alert-danger" role="alert">${esc(err instanceof Error ? err.message : "Failed to inspect market")}</div>`;
    }
  }

  async function ensureMarketsExplorerInitialized(forceReload = false) {
    if (forceReload || !state.perpsMarketsLoaded) {
      await ensurePerpsMarketsLoaded(forceReload);
    }
    renderMarketsExplorerTable();
    if (
      state.perpsMarkets.length > 0 &&
      (!state.marketsInspectedSnapshot ||
        state.marketsInspectedSnapshot.symbol !== state.marketsInspectedSymbol ||
        forceReload)
    ) {
      await inspectExplorerMarket(state.marketsInspectedSymbol || state.perpsSelectedSymbol || "SOL");
    }
  }

  // ========================================================================
  // SCREEN 5: SAVED LOCAL SQLITE ASSESSMENTS & COMPARISON
  // ========================================================================
  function updateSavedCountBadges(count) {
    const n = String(count ?? 0);
    if (el.navSavedCount) el.navSavedCount.textContent = n;
    if (el.perpsBarSavedCount) el.perpsBarSavedCount.textContent = n;
  }

  async function loadSavedPerpsAssessments(opts = {}) {
    const symbolFilter = el.savedSymbolFilter ? el.savedSymbolFilter.value : "";
    const query = symbolFilter ? `?symbol=${encodeURIComponent(symbolFilter)}&limit=100` : "?limit=100";
    try {
      let items = [];
      if (isBrowserStorageMode()) {
        const stored = readValidBrowserPerpsRecords();
        items = stored
          .map(buildBrowserPerpsSummary)
          .filter((item) => !symbolFilter || item.symbol === symbolFilter);
      } else {
        const resp = await fetch(`/api/perps/assessments${query}`);
        const data = await safeParseJson(resp);
        if (!resp.ok || !data) {
          if (!opts.quiet && el.savedAssessmentsContainer) {
            el.savedAssessmentsContainer.innerHTML = `<div class="alert-banner alert-danger" style="margin:16px;">${esc(formatApiError(resp, data, "Could not load saved local snapshots"))}</div>`;
          }
          return;
        }
        if (data.storage_mode === "BROWSER_LOCAL_STORAGE_DEMO") {
          state.storageMode = "BROWSER_LOCAL_STORAGE_DEMO";
          syncStorageDisclosures();
          const stored = readValidBrowserPerpsRecords();
          items = stored
            .map(buildBrowserPerpsSummary)
            .filter((item) => !symbolFilter || item.symbol === symbolFilter);
        } else {
          if (state.storageMode === "PENDING") {
            state.storageMode = "LOCAL_SQLITE_SNAPSHOTS";
            syncStorageDisclosures();
          }
          items = Array.isArray(data.assessments) ? data.assessments : [];
        }
      }

      state.savedPerpsList = items;
      if (!symbolFilter) {
        updateSavedCountBadges(items.length);
      }
      if (el.savedListCount) {
        el.savedListCount.textContent = `${items.length} saved snapshot${items.length === 1 ? "" : "s"}`;
      }

      // Populate market filter options cleanly without wiping current selection
      if (el.savedSymbolFilter && !symbolFilter) {
        const symbols = Array.from(new Set(items.map((i) => i.symbol))).sort();
        const cur = el.savedSymbolFilter.value;
        el.savedSymbolFilter.innerHTML = `<option value="">All Markets</option>${symbols
          .map((s) => `<option value="${esc(s)}">${esc(s)}</option>`)
          .join("")}`;
        el.savedSymbolFilter.value = cur;
      }

      if (opts.quiet || !el.savedAssessmentsContainer) return;

      if (items.length === 0) {
        const storageDesc = isBrowserStorageMode()
          ? `in this browser's localStorage (${BROWSER_STORAGE_DISCLOSURE})`
          : isLocalSqliteMode()
            ? "in local SQLite"
            : "locally on this device (not cloud storage)";
        el.savedAssessmentsContainer.innerHTML = `
          <div class="v4-empty-saved">
            <h3>No saved perpetual exit snapshots yet</h3>
            <p class="muted-caption">
              Run an assessment in <strong>Perps Exit (Live)</strong> and click <strong>Save Snapshot</strong> to persist a point-in-time record ${storageDesc} for later comparison and live reassessment.
            </p>
            <button type="button" id="empty-saved-go-perps" class="btn btn-primary btn-compact" style="margin-top:12px;">
              Go to Perps Exit Workspace →
            </button>
          </div>
        `;
        const btn = document.getElementById("empty-saved-go-perps");
        if (btn) btn.addEventListener("click", () => void switchView("perps"));
        return;
      }

      state.savedSelectedIds = state.savedSelectedIds.filter((id) =>
        items.some((i) => i.saved_id === id),
      );
      syncSavedCompareButton();

      el.savedAssessmentsContainer.innerHTML = `
        <div class="table-scroll" style="border:none;border-radius:0;">
          <table>
            <thead>
              <tr>
                <th style="width:36px;">Cmp</th>
                <th>Market &amp; Side</th>
                <th class="num-col">Position</th>
                <th>Saved (UTC) &amp; Slot</th>
                <th class="num-col">Est. Friction</th>
                <th class="num-col">Coverage</th>
                <th class="num-col">Top-3</th>
                <th class="num-col">Actions</th>
              </tr>
            </thead>
            <tbody id="saved-table-body">
              ${items
                .map((item) => {
                  const checked = state.savedSelectedIds.includes(item.saved_id);
                  const dt = item.saved_at_utc ? item.saved_at_utc.replace("T", " ").slice(0, 19) : "—";
                  const savedCov = parseFiniteNumber(item.coverage_pct);
                  const savedTop3 = parseFiniteNumber(item.top_3_share_pct);
                  return `
                    <tr>
                      <td>
                        <input type="checkbox" class="v4-saved-chk" data-saved-chk="${esc(item.saved_id)}" ${checked ? "checked" : ""} aria-label="Select ${esc(item.symbol)} snapshot for comparison" />
                      </td>
                      <td>
                        <strong>${esc(item.symbol)}</strong>
                        <span class="tag-sm ${item.side === "long" ? "tag-clean" : "tag-excl"}" style="margin-left:5px;">${esc(item.side.toUpperCase())}</span>
                      </td>
                      <td class="mono num-col">${esc(fmtUsd(item.notional_usd, 0))} · ${esc(formatPerpsLeverageLabel(item.leverage))}</td>
                      <td>
                        <div class="mono" style="font-size:0.76rem;">${esc(dt)} UTC</div>
                        <div class="muted-caption">Slot #${esc(String(item.orderbook_slot))} · ${esc(String(item.freshness_status).toUpperCase())}</div>
                      </td>
                      <td class="mono num-col">${esc(fmtPerpsBps(item.total_friction_bps))}</td>
                      <td class="mono num-col ${savedCov === null || savedCov < 100 || item.overall_verdict === "UNVERIFIED_DEGRADED_BOOK" ? "neg" : ""}">${savedCov !== null ? `${esc(savedCov.toFixed(1))}%` : "—"}${savedCov === null ? ' <span class="tag-sm tag-excl">UNAVAILABLE</span>' : item.overall_verdict === "UNVERIFIED_DEGRADED_BOOK" ? ' <span class="tag-sm tag-excl">DEGRADED</span>' : ""}</td>
                      <td class="mono num-col">${savedTop3 !== null ? `${esc(savedTop3.toFixed(1))}%` : "—"}</td>
                      <td class="num-col">
                        <div class="v4-saved-row-actions">
                          <button type="button" class="btn btn-secondary btn-compact" data-open-saved="${esc(item.saved_id)}">Open</button>
                          <button type="button" class="btn btn-primary btn-compact" data-reassess-saved="${esc(item.saved_id)}">Reassess &amp; Compare</button>
                        </div>
                      </td>
                    </tr>
                  `;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      `;

      for (const chk of el.savedAssessmentsContainer.querySelectorAll("[data-saved-chk]")) {
        chk.addEventListener("change", () => {
          const id = chk.getAttribute("data-saved-chk");
          if (!id) return;
          if (chk.checked) {
            if (!state.savedSelectedIds.includes(id)) {
              state.savedSelectedIds = [...state.savedSelectedIds.slice(-1), id];
            }
          } else {
            state.savedSelectedIds = state.savedSelectedIds.filter((x) => x !== id);
          }
          for (const other of el.savedAssessmentsContainer.querySelectorAll("[data-saved-chk]")) {
            other.checked = state.savedSelectedIds.includes(other.getAttribute("data-saved-chk"));
          }
          syncSavedCompareButton();
        });
      }

      for (const openBtn of el.savedAssessmentsContainer.querySelectorAll("[data-open-saved]")) {
        openBtn.addEventListener("click", () => {
          const id = openBtn.getAttribute("data-open-saved");
          if (id) void openSavedPerpsAssessment(id, false);
        });
      }

      for (const reassBtn of el.savedAssessmentsContainer.querySelectorAll("[data-reassess-saved]")) {
        reassBtn.addEventListener("click", () => {
          const id = reassBtn.getAttribute("data-reassess-saved");
          if (id) void openSavedPerpsAssessment(id, true, reassBtn);
        });
      }
    } catch (err) {
      if (!opts.quiet && el.savedAssessmentsContainer) {
        el.savedAssessmentsContainer.innerHTML = `<div class="alert-banner alert-danger" style="margin:16px;">${esc(err instanceof Error ? err.message : "Failed to load saved assessments")}</div>`;
      }
    }
  }

  function syncSavedCompareButton() {
    if (!el.savedCompareSelectedBtn) return;
    const count = state.savedSelectedIds.length;
    el.savedCompareSelectedBtn.textContent = `Compare Selected (${count}/2)`;
    el.savedCompareSelectedBtn.disabled = count !== 2;
  }

  async function fetchSavedPerpsRecord(savedId) {
    if (isBrowserStorageMode()) {
      return getBrowserPerpsRecordById(savedId);
    }
    const resp = await fetch(`/api/perps/assessments/${encodeURIComponent(savedId)}`);
    const rec = await safeParseJson(resp);
    if (!resp.ok || !rec || !rec.assessment) {
      showGlobalError(formatApiError(resp, rec, "Could not load saved snapshot"));
      return null;
    }
    return rec;
  }

  async function openSavedPerpsAssessment(savedId, runLiveReassessment = false, triggerBtn = null) {
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = "Reassessing…";
    }
    try {
      const rec = await fetchSavedPerpsRecord(savedId);
      if (!rec || !rec.assessment) {
        if (isBrowserStorageMode()) {
          showGlobalError("Saved snapshot was not found in this browser's localStorage.");
        }
        return;
      }

      const savedAssess = rec.assessment;
      const restoredPayload = buildPayloadFromAssessment(savedAssess);
      applyAssessmentInputsToForm(savedAssess);

      if (!runLiveReassessment) {
        state.perpsViewingSavedMeta = {
          saved_id: rec.saved_id,
          saved_at_utc: rec.saved_at_utc,
        };
        state.perpsComparison = null;
        renderPerpsComparisonPanel(el.perpsComparisonSlot, null);
        state.perpsAssessment = savedAssess;
        state.perpsLastSubmittedSignature = restoredPayload
          ? getPerpsPayloadSignature(restoredPayload)
          : null;
        syncPerpsFormIndicators();
        await switchView("perps", { skipPerpsAutoInit: true, perpsTab: "overview" });
        await loadPerpsMarketTelemetry(savedAssess.market_context.symbol);
        renderPerpsAssessment(savedAssess);
        return;
      }

      // Live reassessment against fresh Phoenix order book + Change Detection Diff!
      if (!restoredPayload) {
        showGlobalError(
          "Cannot reassess this saved snapshot because its collateral or entry-price metadata is missing or unsupported.",
        );
        return;
      }
      await switchView("perps", { skipPerpsAutoInit: true, perpsTab: "overview" });
      await loadPerpsMarketTelemetry(restoredPayload.symbol);
      const fresh = await submitPerpsAssessment(restoredPayload, { preserveComparison: true });
      if (fresh) {
        state.perpsViewingSavedMeta = null;
        state.perpsComparison = {
          baseline: savedAssess,
          fresh,
          baselineLabel: `Saved Snapshot (${fmtTimeUtcShort(rec.saved_at_utc)})`,
          freshLabel: `Fresh Live Snapshot (Slot #${fresh.market_context.orderbook_slot})`,
        };
        renderPerpsComparisonPanel(el.perpsComparisonSlot, state.perpsComparison, () => {
          state.perpsComparison = null;
          renderPerpsComparisonPanel(el.perpsComparisonSlot, null);
        });
      }
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = "Reassess & Compare";
      }
    }
  }

  async function persistPerpsSnapshotInBrowserStorage(targetAssessment, savedMeta) {
    const record = saveBrowserPerpsSnapshot(targetAssessment, savedMeta);
    if (!record) {
      return {
        ok: false,
        storage_mode: "BROWSER_LOCAL_STORAGE_DEMO",
        reason: "BROWSER_STORAGE_ERROR",
        error:
          "Unable to save snapshot to browser localStorage (storage unavailable or quota exceeded). Existing saved snapshots were left unchanged.",
      };
    }
    await loadSavedPerpsAssessments({ quiet: true });
    return {
      ok: true,
      storage_mode: "BROWSER_LOCAL_STORAGE_DEMO",
      assessment_id: isNonEmptyBrowserString(targetAssessment.assessment_id)
        ? targetAssessment.assessment_id.trim()
        : record.saved_id,
      saved_snapshot: {
        saved_id: record.saved_id,
        saved_at_utc: record.saved_at_utc,
        storage_mode: "BROWSER_LOCAL_STORAGE_DEMO",
      },
      record,
    };
  }

  /**
   * Exact-slot snapshot save workflow (M2-B / B-01):
   * - Never refetches Phoenix or recalculates the assessment during save.
   * - Stateless Vercel mode (`BROWSER_LOCAL_STORAGE_DEMO`): saves directly to
   *   validated browser `localStorage` with zero server requests.
   * - Local SQLite mode: persists the exact server-cached assessment via
   *   `POST /api/perps/assessments/:id/save` with strict empty JSON body `{}`.
   * - Handles HTTP 409 browser-storage fallback, HTTP 404 expired snapshot,
   *   HTTP 422/500 server failures, `localStorage` exceptions, and overlapping
   *   click protection without mutating the currently viewed assessment.
   */
  async function saveCurrentPerpsSnapshot(targetAssessment) {
    if (state.perpsSaveInFlight) {
      return {
        ok: false,
        skipped: true,
        reason: "SAVE_IN_PROGRESS",
      };
    }
    if (!isValidBrowserPerpsAssessment(targetAssessment)) {
      return {
        ok: false,
        reason: "INVALID_ASSESSMENT",
        error:
          "Current assessment payload is incomplete or invalid and cannot be saved.",
      };
    }

    state.perpsSaveInFlight = true;
    try {
      if (isBrowserStorageMode()) {
        return await persistPerpsSnapshotInBrowserStorage(targetAssessment);
      }

      const assessmentId = isNonEmptyBrowserString(
        targetAssessment.assessment_id,
      )
        ? targetAssessment.assessment_id.trim()
        : "";
      if (!assessmentId) {
        return {
          ok: false,
          reason: "MISSING_ASSESSMENT_ID",
          error: state.perpsViewingSavedMeta
            ? "This snapshot is already saved. Run a fresh assessment before saving a new snapshot."
            : "This assessment does not have an active server session ID. Click Analyze Exit to generate a saveable snapshot.",
        };
      }

      let resp;
      try {
        resp = await fetch(
          `/api/perps/assessments/${encodeURIComponent(assessmentId)}/save`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
          },
        );
      } catch (err) {
        return {
          ok: false,
          reason: "NETWORK_ERROR",
          error:
            err instanceof Error
              ? `Failed to save snapshot: ${err.message}`
              : "Failed to save snapshot due to a network error.",
        };
      }

      const data = await safeParseJson(resp);

      if (
        resp.status === 409 &&
        isPlainBrowserRecord(data) &&
        data.storage_mode === "BROWSER_LOCAL_STORAGE_DEMO"
      ) {
        applyStorageModeFromServer("BROWSER_LOCAL_STORAGE_DEMO");
        return await persistPerpsSnapshotInBrowserStorage(targetAssessment);
      }

      const savedSnap =
        isPlainBrowserRecord(data) && isPlainBrowserRecord(data.saved_snapshot)
          ? data.saved_snapshot
          : null;
      if (
        resp.ok &&
        savedSnap &&
        isNonEmptyBrowserString(savedSnap.saved_id) &&
        isNonEmptyBrowserString(savedSnap.saved_at_utc)
      ) {
        applyStorageModeFromServer("LOCAL_SQLITE_SNAPSHOTS");
        await loadSavedPerpsAssessments({ quiet: true });
        return {
          ok: true,
          status: resp.status,
          storage_mode: isNonEmptyBrowserString(savedSnap.storage_mode)
            ? savedSnap.storage_mode.trim()
            : "LOCAL_SQLITE_SNAPSHOTS",
          assessment_id: isNonEmptyBrowserString(data.assessment_id)
            ? data.assessment_id.trim()
            : assessmentId,
          saved_snapshot: savedSnap,
        };
      }

      if (resp.status === 404) {
        return {
          ok: false,
          status: 404,
          reason: "EXPIRED_OR_NOT_FOUND",
          error:
            (data && typeof data.error === "string" && data.error) ||
            "This assessment expired from the server session cache (10-minute limit) or was not found. Re-run Analyze Exit before saving.",
        };
      }

      if (resp.status === 422) {
        return {
          ok: false,
          status: 422,
          reason: "UNPERSISTABLE_SNAPSHOT",
          error:
            (data && typeof data.error === "string" && data.error) ||
            "This snapshot cannot be persisted due to unavailable mark price or slot metadata.",
        };
      }

      return {
        ok: false,
        status: resp.status,
        reason: "SERVER_ERROR",
        error: formatApiError(resp, data, "Failed to save snapshot on server"),
      };
    } finally {
      state.perpsSaveInFlight = false;
    }
  }

  async function submitPerpsAssessment(payload, opts = {}) {
    if (el.perpsFormError) {
      el.perpsFormError.classList.add("hidden");
      el.perpsFormError.textContent = "";
    }
    if (el.perpsRunBtn) {
      el.perpsRunBtn.disabled = true;
      el.perpsRunBtn.textContent = "Fetching Live Phoenix Book…";
    }
    try {
      const resp = await fetch("/api/perps/assessments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await safeParseJson(resp);
      if (!resp.ok || !data) {
        const msg = formatApiError(
          resp,
          data,
          "Live Phoenix perpetual exit assessment failed",
        );
        if (resp.status === 503) {
          updatePerpsBannerFromFreshness("unavailable");
        }
        if (el.perpsFormError) {
          el.perpsFormError.textContent = msg;
          el.perpsFormError.classList.remove("hidden");
        }
        return null;
      }
      state.perpsViewingSavedMeta = null;
      if (!opts.preserveComparison) {
        state.perpsComparison = null;
        renderPerpsComparisonPanel(el.perpsComparisonSlot, null);
      }
      state.perpsAssessment = data;
      state.perpsLastSubmittedSignature = getPerpsPayloadSignature(payload);
      renderPerpsAssessment(data);
      syncPerpsFormIndicators();
      return data;
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Unexpected error during perpetual exit assessment";
      if (el.perpsFormError) {
        el.perpsFormError.textContent = msg;
        el.perpsFormError.classList.remove("hidden");
      }
      return null;
    } finally {
      if (el.perpsRunBtn) {
        el.perpsRunBtn.disabled = false;
        el.perpsRunBtn.textContent = "Analyze Exit";
      }
    }
  }

  function buildPerpsPayloadFromForm() {
    const symbol = (
      (el.perpsMarketSelect && el.perpsMarketSelect.value) ||
      state.perpsSelectedSymbol ||
      "SOL"
    ).trim();
    const notional = Number(
      ((el.perpsNotionalInput && el.perpsNotionalInput.value) || "").trim(),
    );
    const payload = {
      symbol,
      side: state.perpsSelectedSide,
      notional_usd: notional,
    };
    const entryRaw = (
      (el.perpsEntryInput && el.perpsEntryInput.value) ||
      ""
    ).trim();
    if (entryRaw.length > 0) {
      payload.entry_price = Number(entryRaw);
    }
    const collatRaw = (
      (el.perpsCollateralInput && el.perpsCollateralInput.value) ||
      ""
    ).trim();
    const levRaw = (
      (el.perpsLeverageInput && el.perpsLeverageInput.value) ||
      ""
    ).trim();
    if (collatRaw.length > 0) {
      payload.collateral_usd = Number(collatRaw);
    } else if (levRaw.length > 0) {
      payload.leverage = Number(levRaw);
    }
    return payload;
  }

  async function ensurePerpsInitialized(forceReload = false) {
    if (forceReload || !state.perpsMarketsLoaded) {
      const ok = await ensurePerpsMarketsLoaded(forceReload);
      if (!ok) return;
    }
    if (forceReload || !state.perpsSnapshot) {
      const snap = await loadPerpsMarketTelemetry(state.perpsSelectedSymbol);
      if (snap && !state.perpsAssessment) {
        await submitPerpsAssessment(buildPerpsPayloadFromForm());
      }
    }
  }

  // Navigation event bindings (click + WAI-ARIA keyboard arrow support)
  for (let i = 0; i < el.navTabs.length; i++) {
    const tab = el.navTabs[i];
    tab.addEventListener("click", () => void switchView(tab.dataset.view));
    tab.addEventListener("keydown", (e) => {
      let nextIdx = null;
      if (e.key === "ArrowRight") nextIdx = (i + 1) % el.navTabs.length;
      else if (e.key === "ArrowLeft")
        nextIdx = (i - 1 + el.navTabs.length) % el.navTabs.length;
      else if (e.key === "Home") nextIdx = 0;
      else if (e.key === "End") nextIdx = el.navTabs.length - 1;
      if (nextIdx !== null) {
        e.preventDefault();
        const nextTab = el.navTabs[nextIdx];
        nextTab.focus();
        void switchView(nextTab.dataset.view);
      }
    });
  }
  if (el.brandHomeBtn) {
    el.brandHomeBtn.addEventListener("click", () =>
      void switchView("perps", { perpsTab: "overview" }),
    );
  }
  if (el.ctaOpenPerps) {
    el.ctaOpenPerps.addEventListener("click", () => void switchView("perps"));
  }
  if (el.ctaStartAssessment) {
    el.ctaStartAssessment.addEventListener("click", () => void switchView("assessment"));
  }
  if (el.ctaOpenHistorical) {
    el.ctaOpenHistorical.addEventListener("click", () => void switchView("historical"));
  }
  if (el.ctaOpenLearn) {
    el.ctaOpenLearn.addEventListener("click", () => void switchView("learn"));
  }
  if (el.overviewHistoricalLink) {
    el.overviewHistoricalLink.addEventListener("click", () => void switchView("historical"));
  }
  if (el.learnToAssessmentBtn) {
    el.learnToAssessmentBtn.addEventListener("click", () => void switchView("assessment"));
  }
  if (el.toggleHistoryBtn) {
    el.toggleHistoryBtn.addEventListener("click", () => {
      setHistoryDrawerOpen(!state.historyOpen);
    });
  }
  if (el.closeHistoryBtn) {
    el.closeHistoryBtn.addEventListener("click", () => setHistoryDrawerOpen(false));
  }

  // Live Phoenix Perps bindings
  if (el.perpsObTabLadder) {
    el.perpsObTabLadder.addEventListener("click", () => {
      state.perpsOrderbookMode = "ladder";
      renderLiveOrderbookPane();
    });
  }
  if (el.perpsObTabBands) {
    el.perpsObTabBands.addEventListener("click", () => {
      state.perpsOrderbookMode = "bands";
      renderLiveOrderbookPane();
    });
  }
  if (el.perpsRefreshBtn) {
    el.perpsRefreshBtn.addEventListener("click", async () => {
      await loadPerpsMarketTelemetry(state.perpsSelectedSymbol);
      if (state.perpsAssessment) {
        await submitPerpsAssessment(buildPerpsPayloadFromForm());
      }
    });
  }
  if (el.perpsMarketSelect) {
    el.perpsMarketSelect.addEventListener("change", async () => {
      state.perpsSelectedSymbol = el.perpsMarketSelect.value;
      if (el.perpsEntryInput) el.perpsEntryInput.value = "";
      syncPerpsFormIndicators();
      await loadPerpsMarketTelemetry(state.perpsSelectedSymbol);
    });
  }
  for (const btn of document.querySelectorAll("[data-perp-sym]")) {
    btn.addEventListener("click", async () => {
      const sym = btn.dataset.perpSym;
      if (!sym) return;
      state.perpsSelectedSymbol = sym;
      if (el.perpsMarketSelect) el.perpsMarketSelect.value = sym;
      if (el.perpsEntryInput) el.perpsEntryInput.value = "";
      syncPerpsFormIndicators();
      await loadPerpsMarketTelemetry(sym);
    });
  }
  if (el.perpsSideLong) {
    el.perpsSideLong.addEventListener("click", () => setPerpsSide("long"));
  }
  if (el.perpsSideShort) {
    el.perpsSideShort.addEventListener("click", () => setPerpsSide("short"));
  }
  for (const btn of document.querySelectorAll("[data-perp-notional]")) {
    btn.addEventListener("click", () => {
      if (el.perpsNotionalInput) {
        el.perpsNotionalInput.value = btn.dataset.perpNotional || "100000";
      }
      syncPerpsFormIndicators();
    });
  }
  for (const btn of document.querySelectorAll("[data-perp-lev]")) {
    btn.addEventListener("click", () => {
      if (el.perpsLeverageInput) {
        el.perpsLeverageInput.value = btn.dataset.perpLev || "5";
      }
      if (el.perpsCollateralInput) {
        el.perpsCollateralInput.value = "";
      }
      syncPerpsFormIndicators();
    });
  }
  for (const inputEl of [
    el.perpsNotionalInput,
    el.perpsEntryInput,
    el.perpsLeverageInput,
    el.perpsCollateralInput,
  ]) {
    if (inputEl) {
      inputEl.addEventListener("input", syncPerpsFormIndicators);
    }
  }
  if (el.perpsForm) {
    el.perpsForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (el.perpsRunBtn && el.perpsRunBtn.disabled) return;
      const payload = buildPerpsPayloadFromForm();
      state.perpsSelectedSymbol = payload.symbol;
      if (el.perpsRunBtn) {
        el.perpsRunBtn.disabled = true;
        el.perpsRunBtn.textContent = "Fetching Live Phoenix Book…";
      }
      try {
        await loadPerpsMarketTelemetry(payload.symbol);
        await submitPerpsAssessment(payload);
      } finally {
        if (el.perpsRunBtn) {
          el.perpsRunBtn.disabled = false;
          el.perpsRunBtn.textContent = "Analyze Exit";
        }
      }
    });
  }

  // Overview 1-click Live Phoenix Perps demo launchers
  for (const perpDemoBtn of document.querySelectorAll("[data-perp-demo-sym]")) {
    perpDemoBtn.addEventListener("click", async () => {
      const sym = perpDemoBtn.dataset.perpDemoSym || "SOL";
      const side = perpDemoBtn.dataset.perpDemoSide || "long";
      const notional = perpDemoBtn.dataset.perpDemoNotional || "100000";
      const lev = perpDemoBtn.dataset.perpDemoLev || "5";

      state.perpsSelectedSymbol = sym;
      setPerpsSide(side);
      if (el.perpsNotionalInput) el.perpsNotionalInput.value = notional;
      if (el.perpsLeverageInput) el.perpsLeverageInput.value = lev;
      if (el.perpsCollateralInput) el.perpsCollateralInput.value = "";
      if (el.perpsEntryInput) el.perpsEntryInput.value = "";

      await switchView("perps", { skipPerpsAutoInit: true });
      if (!state.perpsMarketsLoaded) {
        const ok = await ensurePerpsMarketsLoaded(false);
        if (!ok) return;
      }
      if (el.perpsMarketSelect) el.perpsMarketSelect.value = sym;
      syncPerpsFormIndicators();
      const snap = await loadPerpsMarketTelemetry(sym);
      if (snap) {
        await submitPerpsAssessment(buildPerpsPayloadFromForm());
      }
    });
  }

  // Form bindings
  el.positionSizeInput.addEventListener("input", updateNotionalPreview);
  el.historyPairFilter.addEventListener("change", () => void loadHistory());
  el.sweepsInput.addEventListener("input", () => {
    if (el.sweepsSummaryVal) {
      el.sweepsSummaryVal.textContent = el.sweepsInput.value || "8";
    }
  });

  el.form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const customMint = el.customMintInput.value.trim();
    const payload = {
      output_mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      position_size_human: el.positionSizeInput.value.trim(),
      sweeps: Number(el.sweepsInput.value),
      scenario_profile: state.selectedScenario,
    };
    if (customMint.length > 0) {
      payload.input_mint = customMint;
    } else {
      payload.pair_id = state.selectedPairId;
    }
    await submitAssessment(payload);
  });

  for (const demoBtn of document.querySelectorAll("[data-demo-pair]")) {
    demoBtn.addEventListener("click", async () => {
      state.selectedPairId = demoBtn.dataset.demoPair;
      state.selectedScenario = demoBtn.dataset.demoScenario;
      el.customMintInput.value = "";
      el.positionSizeInput.value = demoBtn.dataset.demoSize;
      el.sweepsInput.value = demoBtn.dataset.demoSweeps;
      if (el.sweepsSummaryVal) {
        el.sweepsSummaryVal.textContent = demoBtn.dataset.demoSweeps;
      }
      renderAssetControls();
      renderScenarios();
      await switchView("assessment");
      await submitAssessment({
        pair_id: state.selectedPairId,
        output_mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
        position_size_human: el.positionSizeInput.value.trim(),
        sweeps: Number(el.sweepsInput.value),
        scenario_profile: state.selectedScenario,
      });
    });
  }

  // Product workflow bar, Market Explorer & Saved Assessments bindings
  if (el.perpsOpenMarketsBtn) {
    el.perpsOpenMarketsBtn.addEventListener("click", () => void switchView("markets"));
  }
  if (el.perpsQuickSearchBtn) {
    el.perpsQuickSearchBtn.addEventListener("click", async () => {
      await switchView("markets");
      if (el.marketsSearchInput) el.marketsSearchInput.focus();
    });
  }
  if (el.perpsOpenSavedBtn) {
    el.perpsOpenSavedBtn.addEventListener("click", () => void switchView("saved"));
  }
  if (el.perpsFocusBuilderBtn) {
    el.perpsFocusBuilderBtn.addEventListener("click", () => {
      if (el.perpsForm) {
        el.perpsForm.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
      if (el.perpsNotionalInput) {
        el.perpsNotionalInput.focus();
        el.perpsNotionalInput.select();
      }
    });
  }
  if (el.marketsSearchInput) {
    el.marketsSearchInput.addEventListener("input", () => {
      state.marketsSearchQuery = el.marketsSearchInput.value || "";
      renderMarketsExplorerTable();
    });
  }
  if (el.marketsCategoryPills) {
    for (const pill of el.marketsCategoryPills.querySelectorAll("[data-mkt-cat]")) {
      pill.addEventListener("click", () => {
        state.marketsCategory = pill.getAttribute("data-mkt-cat") || "all";
        for (const p of el.marketsCategoryPills.querySelectorAll("[data-mkt-cat]")) {
          const active = p === pill;
          p.classList.toggle("active", active);
          p.setAttribute("aria-selected", String(active));
        }
        renderMarketsExplorerTable();
      });
    }
  }
  if (el.marketsRefreshBtn) {
    el.marketsRefreshBtn.addEventListener("click", () => void ensureMarketsExplorerInitialized(true));
  }
  if (el.savedSymbolFilter) {
    el.savedSymbolFilter.addEventListener("change", () => void loadSavedPerpsAssessments());
  }
  if (el.savedRefreshBtn) {
    el.savedRefreshBtn.addEventListener("click", () => void loadSavedPerpsAssessments());
  }
  if (el.savedNewAssessmentBtn) {
    el.savedNewAssessmentBtn.addEventListener("click", () => void switchView("perps"));
  }
  if (el.savedOpenHistoricalBtn) {
    el.savedOpenHistoricalBtn.addEventListener("click", () => void switchView("historical"));
  }
  if (el.savedOpenSpotBtn) {
    el.savedOpenSpotBtn.addEventListener("click", () => void switchView("assessment"));
  }
  if (el.savedCompareSelectedBtn) {
    el.savedCompareSelectedBtn.addEventListener("click", async () => {
      if (state.savedSelectedIds.length !== 2) return;
      el.savedCompareSelectedBtn.disabled = true;
      el.savedCompareSelectedBtn.textContent = "Comparing…";
      try {
        const [r1, r2] = await Promise.all(
          state.savedSelectedIds.map((id) => fetchSavedPerpsRecord(id)),
        );
        if (r1?.assessment && r2?.assessment) {
          // Order chronologically: older = baseline, newer = comparison
          const [older, newer] =
            new Date(r1.saved_at_utc).getTime() <= new Date(r2.saved_at_utc).getTime()
              ? [r1, r2]
              : [r2, r1];
          state.savedComparison = {
            baseline: older.assessment,
            fresh: newer.assessment,
            baselineLabel: `Saved Snapshot A (${fmtTimeUtcShort(older.saved_at_utc)})`,
            freshLabel: `Saved Snapshot B (${fmtTimeUtcShort(newer.saved_at_utc)})`,
          };
          renderPerpsComparisonPanel(el.savedComparisonSlot, state.savedComparison, () => {
            state.savedComparison = null;
            renderPerpsComparisonPanel(el.savedComparisonSlot, null);
          });
        }
      } finally {
        syncSavedCompareButton();
      }
    });
  }

  // Global "/" shortcut to jump directly into Market Explorer search (Phoenix convention)
  window.addEventListener("keydown", (e) => {
    if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = (document.activeElement?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    e.preventDefault();
    void (async () => {
      await switchView("markets");
      if (el.marketsSearchInput) {
        el.marketsSearchInput.focus();
        el.marketsSearchInput.select();
      }
    })();
  });

  let lastMobileChartMode =
    typeof window !== "undefined" ? window.innerWidth <= 640 : false;
  window.addEventListener("resize", () => {
    const nextMobileMode = window.innerWidth <= 640;
    if (nextMobileMode !== lastMobileChartMode) {
      lastMobileChartMode = nextMobileMode;
      const slot = document.getElementById("perps-tv-chart-slot");
      if (slot && state.perpsAssessment?.size_sensitivity_curve) {
        slot.innerHTML = renderPerpsSizeSensitivitySvg(
          state.perpsAssessment.size_sensitivity_curve,
          state.perpsChartMetric,
        );
      }
    }
  });

  window.addEventListener("popstate", (event) => {
    const fromState = event.state;
    const parsed = parseRouteFromUrl();
    const nextView =
      fromState && VALID_VIEWS.has(fromState.view)
        ? fromState.view
        : parsed.view;
    const nextTab =
      fromState && VALID_PERPS_TABS.has(fromState.tab)
        ? fromState.tab
        : parsed.tab;

    if (
      nextView === "perps" &&
      state.activeView === "perps" &&
      activePerpsTabSwitcher &&
      state.perpsAssessment
    ) {
      activePerpsTabSwitcher(nextTab, { historyMode: "none" });
      return;
    }

    void switchView(nextView, {
      perpsTab: nextTab,
      historyMode: "none",
    });
  });

  async function init() {
    clearGlobalError();
    const initialRoute = parseRouteFromUrl();
    state.perpsWorkbenchTab = initialRoute.tab;

    // Immediately align UI & browser history with the resolved route (defaults to Perps at /)
    const viewTask = switchView(initialRoute.view, {
      perpsTab: initialRoute.tab,
      historyMode: "replace",
      preserveScroll: true,
    });

    try {
      const [healthResp, resp] = await Promise.all([
        fetch("/api/health").catch(() => null),
        fetch("/api/assets"),
      ]);
      if (healthResp && healthResp.ok) {
        const healthData = await safeParseJson(healthResp);
        if (healthData && healthData.storage_mode) {
          applyStorageModeFromServer(healthData.storage_mode);
        }
      }
      syncStorageDisclosures();
      const data = await safeParseJson(resp);
      if (!resp.ok || !data) {
        showGlobalError(
          formatApiError(resp, data, "Failed to initialize EXITIQ asset registry"),
          () => void init(),
        );
        await viewTask;
        return;
      }
      state.assets = data.supported_assets || [];
      state.rejectedAssets = data.rejected_assets || [];
      state.scenarios = data.scenario_profiles || {};
      renderAssetControls();
      renderScenarios();
      renderRejectedAssets();
      await loadHistory();
      await loadSavedPerpsAssessments({ quiet: true });
      await viewTask;
    } catch (err) {
      showGlobalError(
        err instanceof Error
          ? `Unable to reach EXITIQ API server: ${err.message}`
          : "Unable to reach EXITIQ API server",
        () => void init(),
      );
    }
  }

  if (typeof window !== "undefined") {
    window.EXITIQ_PERPS_UI = Object.freeze({
      perpsVerdictMeta,
      formatPerpsCoverageStatusLabel,
      formatPerpsCoverageKpiSub,
      formatPerpsSpreadBpsLabel,
      formatPerpsSpreadConditionLabel,
      formatPerpsTakerFeeInclusionText,
      buildPerpsPlainTextSummary,
      buildPerpsDepthLadderRowsHtml,
      buildPerpsSizeSensitivityRowsHtml,
      buildPerpsStressRowsHtml,
      formatPerpsTvStatusLineHtml,
      buildPerpsBookBalanceHtml,
      buildLiveOrderbookLadderHtml,
      renderPerpsCostAttributionHtml,
      renderUniformTickGridHtml,
      renderPerpsIllustrativeLiquidationHtml,
      renderOrderbookConcentrationHtml,
      renderPerpsSizeSensitivitySvg,
      renderPerpsComparisonPanel,
      isValidBrowserPerpsAssessment,
      isValidBrowserPerpsRecord,
      readValidBrowserPerpsRecords,
      buildBrowserPerpsSummary,
      saveBrowserPerpsSnapshot,
      getBrowserPerpsRecordById,
      saveCurrentPerpsSnapshot,
      openSavedPerpsAssessment,
      renderPerpsAssessment,
      loadPerpsMarkets,
      renderMarketsExplorerTable,
      switchView,
      buildPayloadFromAssessment,
      applyAssessmentInputsToForm,
      buildPerpsPayloadFromForm,
      applyStorageModeFromServer,
      getStorageMode,
    });
  }

  if (typeof window === "undefined" || !window.__EXITIQ_SKIP_AUTO_INIT__) {
    void init();
  }
})();
