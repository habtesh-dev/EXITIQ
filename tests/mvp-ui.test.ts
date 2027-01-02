import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { runSimulatedMvpAssessment } from "../src/mvp/assessment-service.js";
import { evaluatePerpsExitResilience } from "../src/perps/exit-engine.js";
import {
  PERPS_ASSESSMENT_SCHEMA_VERSION,
  PerpsExitAssessmentRequestSchema,
  type PerpsMarketSnapshot,
} from "../src/perps/phoenix.schema.js";
import { SPIKE02D_USDC_MINT } from "../src/schemas/spike02d.schema.js";

const PROJECT_ROOT = resolve(process.cwd());

interface DashboardUtilsApi {
  computeIndependentDomain: (
    values: number[],
    includeZero: boolean,
  ) => { min: number; max: number; span: number };
  renderSingleDispersionPanelSvg: (params: {
    title: string;
    subtitle: string;
    values: Array<{ sweep_index: number; sensitivity_bps: string }>;
    medianStr: string | null;
    p25Str: string | null;
    p75Str: string | null;
    color: string;
    includeZero: boolean;
    emptyMessage?: string;
  }) => string;
  buildDualPanelSensitivityChart: (assessment: unknown) => string;
  buildPlainLanguageInterpretation: (assessment: unknown) => string;
  formatExportableSimulatedSummary: (assessment: unknown) => string;
}

const sandbox: Record<string, unknown> = {};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.runInNewContext(
  readFileSync(resolve(PROJECT_ROOT, "public/dashboard-utils.js"), "utf-8"),
  sandbox,
);
const dashboardUtils = sandbox.EXITIQ_UI as DashboardUtilsApi;

describe("EXITIQ MVP v0.1 — Dashboard Refinement, Dual-Panel Charts & UX Tests", () => {
  it("renders independently scaled dual-panel SVG charts cleanly for extreme sensitivity values without distorting underlying values", () => {
    const nullDomain = dashboardUtils.computeIndependentDomain(
      [-2.1, -0.4, 0.8, 1.4],
      true,
    );
    const extremeTargetDomain = dashboardUtils.computeIndependentDomain(
      [-1250.0, -1180.5, -1210.25, -1195.75],
      false,
    );

    // Null panel stays zoomed tightly around ~[-3, +2], never stretched to -1250!
    expect(nullDomain.min).toBeGreaterThan(-5);
    expect(nullDomain.max).toBeLessThan(5);

    // Extreme target panel stays zoomed tightly around [-1270, -1160], preserving dispersion!
    expect(extremeTargetDomain.min).toBeLessThan(-1250);
    expect(extremeTargetDomain.max).toBeGreaterThan(-1180.5);
    expect(extremeTargetDomain.span).toBeLessThan(150);

    const extremeAssessment = {
      pair: { input_symbol: "RAY", output_symbol: "USDC" },
      position: { target_size_human: "500000", reference_size_human: "10" },
      sensitivity_measurement: {
        primary_display_stratum: "matched_non_rfq",
        primary_display_median_bps: "-1203.00",
        matched_non_rfq: {
          valid_count: 4,
          median_bps: "-1203.00",
          p25_bps: "-1220.19",
          p75_bps: "-1191.94",
          iqr_bps: "28.25",
          mad_bps: "10.00",
          min_bps: "-1250.00",
          max_bps: "-1180.50",
          loso_median_min_bps: "-1210.25",
          loso_median_max_bps: "-1195.75",
          per_sweep_values_bps: [
            { sweep_index: 0, sensitivity_bps: "-1250.00" },
            { sweep_index: 1, sensitivity_bps: "-1180.50" },
            { sweep_index: 2, sensitivity_bps: "-1210.25" },
            { sweep_index: 3, sensitivity_bps: "-1195.75" },
          ],
        },
        maker_stable_rfq_by_maker: [],
        ref_stable_target_switched_diagnostic: {
          valid_count: 0,
          median_bps: null,
          p25_bps: null,
          p75_bps: null,
          iqr_bps: null,
          mad_bps: null,
          min_bps: null,
          max_bps: null,
          loso_median_min_bps: null,
          loso_median_max_bps: null,
          per_sweep_values_bps: [],
        },
        null_control_baseline: {
          matched_non_rfq: {
            valid_count: 4,
            median_bps: "0.20",
            p25_bps: "-0.83",
            p75_bps: "0.95",
            iqr_bps: "1.78",
            mad_bps: "0.90",
            min_bps: "-2.10",
            max_bps: "1.40",
            loso_median_min_bps: "-0.40",
            loso_median_max_bps: "0.80",
            per_sweep_values_bps: [
              { sweep_index: 0, sensitivity_bps: "-2.10" },
              { sweep_index: 1, sensitivity_bps: "-0.40" },
              { sweep_index: 2, sensitivity_bps: "0.80" },
              { sweep_index: 3, sensitivity_bps: "1.40" },
            ],
          },
          maker_stable_rfq_by_maker: [],
        },
      },
    };

    const html =
      dashboardUtils.buildDualPanelSensitivityChart(extremeAssessment);
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("Infinity");
    expect(html).toContain("SIMULATED");
    expect(html).toContain("basis points (bps)");
    expect(html).toContain("Median -1203.00 bps");
    expect(html).toContain("Median +0.20 bps");
    expect(html).toContain("-1203.20 bps"); // Exact target-vs-null offset
    expect(html).toContain("independent x-axes");
    expect(html).toContain("SIMULATED Sweep S0: -1250.00 bps");
    expect(html).toContain("SIMULATED Sweep S0: -2.10 bps");
  });

  it("handles empty (n=0) and single-point (n=1) chart panels safely without NaN", () => {
    const emptyHtml = dashboardUtils.renderSingleDispersionPanelSvg({
      title: "Empty Target Panel",
      subtitle: "n=0",
      values: [],
      medianStr: null,
      p25Str: null,
      p75Str: null,
      color: "#fb7185",
      includeZero: false,
    });
    expect(emptyHtml).toContain("SIMULATED");
    expect(emptyHtml).toContain("No valid simulated observations");

    const singleHtml = dashboardUtils.renderSingleDispersionPanelSvg({
      title: "Single Point Panel",
      subtitle: "n=1",
      values: [{ sweep_index: 0, sensitivity_bps: "-42.50" }],
      medianStr: "-42.50",
      p25Str: null,
      p75Str: null,
      color: "#fb7185",
      includeZero: false,
    });
    expect(singleHtml).not.toContain("NaN");
    expect(singleHtml).toContain("Median -42.50 bps");
    expect(singleHtml).toContain("SIMULATED");
  });

  it("produces non-predictive plain-language summaries and simulated-stamped export text", async () => {
    const assessment = await runSimulatedMvpAssessment(
      {
        pair_id: "ray_usdc",
        output_mint: SPIKE02D_USDC_MINT,
        position_size_human: "50000",
        sweeps: 8,
        scenario_profile: "pure_non_rfq_amm",
        prng_seed: 20260205,
      },
      { nowEpochMs: Date.parse("2026-12-06T00:00:00.000Z") },
    );

    const summary = dashboardUtils.buildPlainLanguageInterpretation(assessment);
    expect(summary).toContain("Simulated median sensitivity");
    expect(summary).toContain("do not establish real market liquidity");
    expect(summary).not.toMatch(/guaranteed|will lose|predicted loss/i);

    const exported = dashboardUtils.formatExportableSimulatedSummary(assessment);
    expect(exported).toContain("SIMULATED MOCK DATA ONLY");
    expect(exported).toContain("NOT LIVE JUPITER DATA");
    expect(exported).toContain("Simulated Evidence Level:");
    expect(exported).toContain("Simulated Sensitivity Results");
    expect(exported).toContain("Simulated Strict Matches");
    expect(exported).toContain(
      "Observed quote accounting difference. Settlement interpretation not independently verified.",
    );
  });

  it("verifies required simulated terminology, 3-level hierarchy, interpretation guide, and responsive CSS in public assets", () => {
    const html = readFileSync(
      resolve(PROJECT_ROOT, "public/index.html"),
      "utf-8",
    );
    const js = readFileSync(resolve(PROJECT_ROOT, "public/app.js"), "utf-8");
    const css = readFileSync(
      resolve(PROJECT_ROOT, "public/styles.css"),
      "utf-8",
    );

    // Permanent simulation banner & dashboard-utils script inclusion
    expect(html).toContain("SIMULATED MOCK DATA ONLY");
    expect(html).toContain("/dashboard-utils.js");

    // Required simulated terminology across app.js / index.html
    const combinedUi = `${html}\n${js}`;
    expect(combinedUi).toMatch(/simulated strict matches/i);
    expect(combinedUi).toMatch(/simulated routing observations/i);
    expect(combinedUi).toMatch(/simulated sensitivity results/i);
    expect(combinedUi).toMatch(/simulated evidence level/i);

    // Three-level hierarchy markers
    expect(js).toContain("Level 1 · Overview");
    expect(js).toContain("Level 2 · Evidence");
    expect(js).toContain("Level 3 · Technical Details");
    expect(js).toContain("Individual Simulated Quote Observations");

    // Expandable "How to interpret this assessment" guide covering all 9 required topics + example
    expect(js).toContain("How to interpret this assessment");
    expect(js).toContain("Reference Quote");
    expect(js).toContain("Target Quote");
    expect(js).toContain("Basis Points (bps)");
    expect(js).toContain("Why Negative Sensitivity Is Worse");
    expect(js).toContain("Null-Control Results");
    expect(js).toContain("Routing Changes");
    expect(js).toContain("Why RFQ Maker Stability Matters");
    expect(js).toContain("MAD, IQR");
    expect(js).toContain("LOSO");
    expect(js).toContain("Quotes Do Not Guarantee Execution");
    expect(js).toContain(
      "does not predict actual realized trading loss or guarantee an executable fill price",
    );

    // Responsive CSS breakpoints present for tablet & mobile
    expect(css).toContain("@media (max-width: 1180px)");
    expect(css).toContain("@media (max-width: 640px)");
    expect(css).toContain(".dual-chart-grid");
  });

  it("renders UNVERIFIED_DEGRADED_BOOK and sanitized-subset coverage truthfully without false-confidence badges (Defect 2)", () => {
    const makeDummyEl = () => ({
      addEventListener: () => {},
      removeEventListener: () => {},
      setAttribute: () => {},
      getAttribute: () => null,
      classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
      querySelector: () => null,
      querySelectorAll: () => [],
      style: {},
      value: "",
      textContent: "",
      innerHTML: "",
      disabled: false,
      checked: false,
    });
    const appSandbox: Record<string, unknown> = {
      EXITIQ_UI: dashboardUtils,
      __EXITIQ_SKIP_AUTO_INIT__: true,
      addEventListener: () => {},
      document: {
        getElementById: () => makeDummyEl(),
        querySelector: () => makeDummyEl(),
        querySelectorAll: () => [],
        addEventListener: () => {},
      },
      location: { origin: "http://127.0.0.1:3000", search: "", hash: "" },
      localStorage: {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      },
      URLSearchParams,
      console,
      setTimeout,
      clearTimeout,
      Intl,
      Math,
      Number,
      String,
      Array,
      Object,
      Date,
      JSON,
      Boolean,
      RegExp,
      Error,
      Promise,
      Set,
      Map,
    };
    appSandbox.window = appSandbox;
    appSandbox.globalThis = appSandbox;
    vm.runInNewContext(
      readFileSync(resolve(PROJECT_ROOT, "public/app.js"), "utf-8"),
      appSandbox,
    );

    const perpsUi = appSandbox.EXITIQ_PERPS_UI as {
      perpsVerdictMeta: (v: string) => { label: string; cls: string };
      formatPerpsCoverageStatusLabel: (exec: unknown, ctx: unknown) => string;
      formatPerpsCoverageKpiSub: (
        exec: unknown,
        conc: unknown,
        ctx: unknown,
      ) => string;
      formatPerpsSpreadBpsLabel: (
        v: unknown,
        unavailableLabel?: string,
      ) => string;
      formatPerpsSpreadConditionLabel: (v: unknown) => string;
      formatPerpsTakerFeeInclusionText: (v: unknown) => string;
      buildPerpsPlainTextSummary: (result: unknown) => string;
      buildPerpsDepthLadderRowsHtml: (ladder: unknown[]) => string;
      buildPerpsSizeSensitivityRowsHtml: (
        curve: unknown[],
        ctx?: unknown,
      ) => string;
      buildPerpsStressRowsHtml: (
        scenarios: unknown[],
        pos: unknown,
        ctx?: unknown,
        exec?: unknown,
      ) => string;
      formatPerpsTvStatusLineHtml: (
        pt: unknown,
        ctx: unknown,
        pos: unknown,
      ) => string;
      buildPerpsBookBalanceHtml: (
        bidDepthRaw: unknown,
        askDepthRaw: unknown,
        options?: Record<string, unknown>,
      ) => {
        available: boolean;
        empty: boolean;
        bidDepth: number | null;
        askDepth: number | null;
        bidPct: number | null;
        askPct: number | null;
        labelsHtml: string;
        trackHtml: string;
        compactTrackHtml: string;
        summaryHtml: string;
      };
      buildLiveOrderbookLadderHtml: (
        snap: unknown,
        matchingAssess?: unknown,
        maxLevels?: number,
      ) => string;
      renderOrderbookConcentrationHtml: (conc: unknown) => string;
      renderPerpsSizeSensitivitySvg: (
        curve: unknown[],
        metricKey?: string,
      ) => string;
      renderPerpsComparisonPanel: (
        container: ReturnType<typeof makeDummyEl>,
        comp: {
          baseline: unknown;
          fresh: unknown;
          baselineLabel: string;
          freshLabel: string;
        },
        onDismiss?: () => void,
      ) => void;
    };

    // 1. perpsVerdictMeta explicitly maps UNVERIFIED_DEGRADED_BOOK (never falls through to "No Visible Closing Book Depth")
    expect(perpsUi.perpsVerdictMeta("UNVERIFIED_DEGRADED_BOOK")).toEqual({
      label: "Unverified Degraded Order Book",
      cls: "badge-insufficient",
    });
    expect(perpsUi.perpsVerdictMeta("SUFFICIENT_VISIBLE_BOOK_DEPTH").label).toBe(
      "Sufficient Visible Book Depth",
    );
    expect(perpsUi.perpsVerdictMeta("PARTIAL_VISIBLE_BOOK_DEPTH").label).toBe(
      "Partial Visible Book Depth",
    );
    expect(perpsUi.perpsVerdictMeta("NO_CLOSING_BOOK_DEPTH").label).toBe(
      "No Visible Closing Book Depth",
    );

    const baseSnapshot: PerpsMarketSnapshot = {
      schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
      source: "PHOENIX_PERPS_PUBLIC_REST_API",
      source_base_url: "https://perp-api.phoenix.trade",
      read_only: true,
      symbol: "SOL",
      market: {
        symbol: "SOL",
        name: "Solana",
        asset_class: "crypto",
        market_status: "active",
        max_leverage: 25,
        taker_fee_bps: 3.5,
        maker_fee_bps: 0.5,
        maintenance_bps_of_initial: 5000,
        funding_interval_seconds: 3600,
        isolated_only: false,
        market_pubkey: null,
        slot: 1,
      },
      mark_price: 100,
      mark_price_slot: 1,
      orderbook_slot: 1,
      best_bid: 99.5,
      best_ask: 100.5,
      mid_price: 100,
      spread_bps: 100,
      bids: [[99.5, 1000]],
      asks: [[100.5, 1000]],
      total_bid_depth_usd: 99_500,
      total_ask_depth_usd: 100_500,
      bid_levels_count: 1,
      ask_levels_count: 1,
      funding: {
        available: false,
        latest_rate_pct_per_interval: null,
        annualized_rate_pct_est: null,
        latest_timestamp_utc: null,
        interval_seconds: 3600,
        sample_count: 0,
        warning: null,
      },
      risk_parameters: {
        max_leverage: 25,
        initial_margin_rate_pct: 4,
        maintenance_factor_bps: 5000,
        implied_single_position_mmr_pct: 2,
        cancel_order_factor_bps: 7500,
        backstop_factor_bps: 2000,
        high_risk_factor_bps: 1000,
        taker_fee_rate: 0.00035,
        maker_fee_rate: 0.00005,
      },
      data_freshness: {
        fetched_at_utc: "2026-12-16T00:00:00.000Z",
        age_seconds: 0,
        freshness_status: "live",
        from_cache: false,
        upstream_warning: null,
        endpoints_queried: [],
      },
    };

    // 2. Sanitized 100% closing subset (overflowed top bid): never renders green "100% Covered" or "PARTIAL visible book depth"
    const sanitizedFullRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      {
        ...baseSnapshot,
        bids: [
          [99.5, 1e308],
          [99.5, 1e308],
          [99.0, 1000],
        ],
      },
    );
    const sanitizedLadderHtml = perpsUi.buildPerpsDepthLadderRowsHtml(
      sanitizedFullRes.depth_ladder,
    );
    expect(sanitizedLadderHtml).toContain(
      "100% of sanitized subset · unverified",
    );
    expect(sanitizedLadderHtml).not.toContain("100% Covered");
    expect(sanitizedLadderHtml).not.toContain("tag-clean");

    const sanitizedSummary =
      perpsUi.buildPerpsPlainTextSummary(sanitizedFullRes);
    expect(sanitizedSummary).toContain("Book Integrity: DEGRADED_SANITIZED");
    expect(sanitizedSummary).toContain(
      "100% of sanitized subset · unverified",
    );
    expect(sanitizedSummary).not.toContain("PARTIAL visible book depth");
    expect(sanitizedSummary).not.toContain("Sufficient visible book depth");

    const sanitizedKpiSub = perpsUi.formatPerpsCoverageKpiSub(
      sanitizedFullRes.exit_execution_estimate,
      sanitizedFullRes.orderbook_concentration,
      sanitizedFullRes.market_context,
    );
    expect(sanitizedKpiSub).toContain("100% of sanitized subset · unverified");

    const sanitizedSvg = perpsUi.renderPerpsSizeSensitivitySvg(
      sanitizedFullRes.size_sensitivity_curve,
      "coverage_pct",
    );
    expect(sanitizedSvg).toContain("unverified");

    // 3. Zero remaining depth due to corruption vs clean empty book are clearly distinguished
    const corruptedZeroRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      {
        ...baseSnapshot,
        bids: [
          [99.5, 1e308],
          [99.5, 1e308],
        ],
      },
    );
    const cleanEmptyRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      {
        ...baseSnapshot,
        bids: [],
      },
    );
    const corruptedZeroSummary =
      perpsUi.buildPerpsPlainTextSummary(corruptedZeroRes);
    const cleanEmptySummary =
      perpsUi.buildPerpsPlainTextSummary(cleanEmptyRes);
    expect(corruptedZeroSummary).toContain("ZERO usable sanitized depth");
    expect(corruptedZeroSummary).toContain("DEGRADED_SANITIZED");
    expect(cleanEmptySummary).toContain("clean empty side");
    expect(
      perpsUi.buildPerpsDepthLadderRowsHtml(corruptedZeroRes.depth_ladder),
    ).toContain("0% usable (corrupted book)");

    // 4. Clean 100% book still renders authoritative "100% Covered" badge & summary
    const cleanRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      baseSnapshot,
    );
    const cleanLadderHtml = perpsUi.buildPerpsDepthLadderRowsHtml(
      cleanRes.depth_ladder,
    );
    expect(cleanLadderHtml).toContain("100% Covered");
    expect(cleanLadderHtml).toContain("tag-clean");
    expect(perpsUi.buildPerpsPlainTextSummary(cleanRes)).toContain(
      "Sufficient visible book depth",
    );

    // 5. Fix 2a — Size Sensitivity Table (sensRows) qualifies sanitized subsets and corrupted zero-depth while keeping clean books unchanged
    const sanitizedSensHtml = perpsUi.buildPerpsSizeSensitivityRowsHtml(
      sanitizedFullRes.size_sensitivity_curve,
      sanitizedFullRes.market_context,
    );
    expect(sanitizedSensHtml).toContain("Sanitized subset · unverified");
    expect(sanitizedSensHtml).not.toContain("100.0%</td>");

    const corruptedZeroSensHtml = perpsUi.buildPerpsSizeSensitivityRowsHtml(
      corruptedZeroRes.size_sensitivity_curve,
      corruptedZeroRes.market_context,
    );
    expect(corruptedZeroSensHtml).toContain("0% usable (corrupted book)");
    expect(corruptedZeroSensHtml).not.toContain("0.0%</td>");

    const cleanSensHtml = perpsUi.buildPerpsSizeSensitivityRowsHtml(
      cleanRes.size_sensitivity_curve,
      cleanRes.market_context,
    );
    expect(cleanSensHtml).toContain("100.0%</td>");
    expect(cleanSensHtml).not.toContain("unverified");
    expect(cleanSensHtml).not.toContain("corrupted book");

    // 6. Fix 2b — Stress Scenarios Table (stressRows) qualifies sanitized subsets and corrupted zero-depth while keeping clean books unchanged
    const sanitizedStressHtml = perpsUi.buildPerpsStressRowsHtml(
      sanitizedFullRes.stress_scenarios,
      sanitizedFullRes.position,
      sanitizedFullRes.market_context,
      sanitizedFullRes.exit_execution_estimate,
    );
    expect(sanitizedStressHtml).toContain("Sanitized subset · unverified");
    expect(sanitizedStressHtml).not.toContain("100.0%</td>");

    const corruptedZeroStressHtml = perpsUi.buildPerpsStressRowsHtml(
      corruptedZeroRes.stress_scenarios,
      corruptedZeroRes.position,
      corruptedZeroRes.market_context,
      corruptedZeroRes.exit_execution_estimate,
    );
    expect(corruptedZeroStressHtml).toContain("0% usable (corrupted book)");

    const cleanStressHtml = perpsUi.buildPerpsStressRowsHtml(
      cleanRes.stress_scenarios,
      cleanRes.position,
      cleanRes.market_context,
      cleanRes.exit_execution_estimate,
    );
    expect(cleanStressHtml).toContain("100.0%</td>");
    expect(cleanStressHtml).not.toContain("unverified");
    expect(cleanStressHtml).not.toContain("corrupted book");

    // 7. Fix 2c — Reassessment Comparison Panel discloses trust/integrity mismatch between clean & degraded snapshots,
    //    qualifies degraded-vs-degraded comparisons, and preserves clean-vs-clean presentation.
    const mixedCompContainer = makeDummyEl();
    perpsUi.renderPerpsComparisonPanel(mixedCompContainer, {
      baseline: cleanRes,
      fresh: sanitizedFullRes,
      baselineLabel: "Clean Baseline",
      freshLabel: "Degraded Snapshot",
    });
    expect(mixedCompContainer.innerHTML).toContain(
      "Book Integrity &amp; Coverage Trust",
    );
    expect(mixedCompContainer.innerHTML).toContain("Integrity / Trust Changed");
    expect(mixedCompContainer.innerHTML).toContain(
      "Not directly comparable · trust mismatch",
    );
    expect(mixedCompContainer.innerHTML).toContain(
      "Sanitized subset · unverified",
    );
    expect(mixedCompContainer.innerHTML).toContain(
      "raw coverage percentages are not directly comparable as authoritative full-book coverage",
    );
    expect(mixedCompContainer.innerHTML).toContain("DEGRADED_SANITIZED");

    const bothDegradedContainer = makeDummyEl();
    perpsUi.renderPerpsComparisonPanel(bothDegradedContainer, {
      baseline: sanitizedFullRes,
      fresh: corruptedZeroRes,
      baselineLabel: "Degraded Baseline",
      freshLabel: "Degraded Zero",
    });
    expect(bothDegradedContainer.innerHTML).toContain("Both Non-Normal");
    expect(bothDegradedContainer.innerHTML).toContain(
      "Sanitized subsets · unverified",
    );
    expect(bothDegradedContainer.innerHTML).toContain(
      "0% usable (corrupted book)",
    );

    const cleanCompContainer = makeDummyEl();
    perpsUi.renderPerpsComparisonPanel(cleanCompContainer, {
      baseline: cleanRes,
      fresh: cleanRes,
      baselineLabel: "Clean A",
      freshLabel: "Clean B",
    });
    expect(cleanCompContainer.innerHTML).toContain("100.0%</td>");
    expect(cleanCompContainer.innerHTML).not.toContain(
      "Book Integrity &amp; Coverage Trust",
    );
    expect(cleanCompContainer.innerHTML).not.toContain("unverified");
    expect(cleanCompContainer.innerHTML).not.toContain("trust mismatch");

    // 8. Fix 2 — formatPerpsTvStatusLineHtml() and plain-text stress lines disclose
    //    sanitized subset, corrupted zero-depth, and opposite-side corruption while keeping clean books unchanged.
    const oppositeCorruptRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      {
        ...baseSnapshot,
        bids: [[99.5, 1000]],
        asks: [
          [100.5, 1000],
          [101.0, -5],
        ],
      },
    );

    const sanitizedTvHtml = perpsUi.formatPerpsTvStatusLineHtml(
      sanitizedFullRes.size_sensitivity_curve.find((p) => p.multiplier === 1),
      sanitizedFullRes.market_context,
      sanitizedFullRes.position,
    );
    expect(sanitizedTvHtml).toContain("Sanitized subset · unverified");
    expect(sanitizedTvHtml).not.toContain("Coverage <strong>100.0%</strong> ·");

    const corruptedZeroTvHtml = perpsUi.formatPerpsTvStatusLineHtml(
      corruptedZeroRes.size_sensitivity_curve.find((p) => p.multiplier === 1),
      corruptedZeroRes.market_context,
      corruptedZeroRes.position,
    );
    expect(corruptedZeroTvHtml).toContain("0% usable (corrupted book)");
    expect(corruptedZeroTvHtml).not.toContain(
      "Coverage <strong>0.0%</strong> ·",
    );

    const oppCorruptTvHtml = perpsUi.formatPerpsTvStatusLineHtml(
      oppositeCorruptRes.size_sensitivity_curve.find((p) => p.multiplier === 1),
      oppositeCorruptRes.market_context,
      oppositeCorruptRes.position,
    );
    expect(oppCorruptTvHtml).toContain(
      "(whole book degraded · mid suppressed)",
    );
    expect(oppCorruptTvHtml).not.toContain("Sanitized subset · unverified");

    const cleanTvHtml = perpsUi.formatPerpsTvStatusLineHtml(
      cleanRes.size_sensitivity_curve.find((p) => p.multiplier === 1),
      cleanRes.market_context,
      cleanRes.position,
    );
    expect(cleanTvHtml).toContain("Coverage <strong>100.0%</strong> ·");
    expect(cleanTvHtml).not.toContain("unverified");
    expect(cleanTvHtml).not.toContain("corrupted");
    expect(cleanTvHtml).not.toContain("degraded");

    // Plain-text summary stress scenario lines
    expect(sanitizedSummary).toContain("(sanitized subset · unverified)");
    expect(sanitizedSummary).not.toMatch(/Coverage 100% \|/);

    expect(corruptedZeroSummary).toContain("(0% usable — corrupted book)");
    expect(corruptedZeroSummary).not.toMatch(/Coverage 0% \|/);

    const oppCorruptSummary =
      perpsUi.buildPerpsPlainTextSummary(oppositeCorruptRes);
    expect(oppCorruptSummary).toContain(
      "(whole book degraded · mid suppressed)",
    );

    const cleanSummary = perpsUi.buildPerpsPlainTextSummary(cleanRes);
    expect(cleanSummary).toMatch(/Coverage 100% \|/);
    expect(cleanSummary).not.toContain("unverified");
    expect(cleanSummary).not.toContain("corrupted");
    expect(cleanSummary).not.toContain("degraded");

    // Fix 3 — buildPerpsStressRowsHtml respects per-scenario stressed_coverage_trust_status independently of parent ctx/exec
    const standaloneStressHtml = perpsUi.buildPerpsStressRowsHtml(
      sanitizedFullRes.stress_scenarios,
      sanitizedFullRes.position,
    );
    expect(standaloneStressHtml).toContain("Sanitized subset · unverified");
    expect(standaloneStressHtml).not.toContain("100.0%</td>");

    // 9. Numeric overflow unavailable-state UI rendering (depth ladder null coverage & concentration UNAVAILABLE_NUMERIC_OVERFLOW)
    const baseOverflowRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      {
        ...baseSnapshot,
        mark_price: 1,
        best_bid: 1,
        best_ask: 1.01,
        bids: [
          [1, 1e308],
          [0.99, 1e308],
        ],
        asks: [[1.01, 1000]],
        total_bid_depth_usd: null,
        total_ask_depth_usd: 1010,
      },
    );
    const overflowFullBand = baseOverflowRes.depth_ladder.find(
      (b) => b.max_bps_from_mid === null,
    );
    expect(overflowFullBand?.covers_position_pct).toBeNull();
    const overflowLadderHtml = perpsUi.buildPerpsDepthLadderRowsHtml(
      overflowFullBand ? [overflowFullBand] : [],
    );
    expect(overflowLadderHtml).toContain("Unavailable (numeric overflow)");
    expect(overflowLadderHtml).toContain(">—</span>");
    expect(overflowLadderHtml).not.toContain("100% Covered");
    expect(overflowLadderHtml).not.toContain("0.0%</span>");

    const overflowConcHtml = perpsUi.renderOrderbookConcentrationHtml(
      baseOverflowRes.orderbook_concentration,
    );
    expect(overflowConcHtml).toContain("Unavailable (Numeric Overflow)");
    expect(overflowConcHtml).toContain("badge-exploratory");
    expect(overflowConcHtml).toContain("<strong>—</strong>");
    expect(overflowConcHtml).not.toContain("HIGH TOP LEVEL CONCENTRATION");
    expect(overflowConcHtml).not.toContain(">0.0%<");

    // 10. Exhaustive non-finite coverage guards (null, undefined, NaN, +Infinity, -Infinity) vs measured 0%, partial, 100%, and sanitized
    const nonFiniteValues: unknown[] = [
      null,
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (const badVal of nonFiniteValues) {
      const badExecClean = {
        ...cleanRes.exit_execution_estimate,
        coverage_pct: badVal,
        sufficient_visible_depth: false,
      };
      const badExecSanitized = {
        ...sanitizedFullRes.exit_execution_estimate,
        coverage_pct: badVal,
      };

      const labelClean = perpsUi.formatPerpsCoverageStatusLabel(
        badExecClean,
        cleanRes.market_context,
      );
      expect(labelClean).toContain("Coverage unavailable");
      expect(labelClean).not.toMatch(/ZERO|0%|100%|Sufficient|PARTIAL/);

      const labelSan = perpsUi.formatPerpsCoverageStatusLabel(
        badExecSanitized,
        sanitizedFullRes.market_context,
      );
      expect(labelSan).toContain("Coverage unavailable");
      expect(labelSan).toContain("sanitized subset");
      expect(labelSan).not.toMatch(/ZERO usable|100% of sanitized/);

      const kpiSubClean = perpsUi.formatPerpsCoverageKpiSub(
        badExecClean,
        cleanRes.orderbook_concentration,
        cleanRes.market_context,
      );
      expect(kpiSubClean).toContain("Coverage unavailable");
      expect(kpiSubClean).not.toContain("0 usable");

      const kpiSubSan = perpsUi.formatPerpsCoverageKpiSub(
        badExecSanitized,
        sanitizedFullRes.orderbook_concentration,
        sanitizedFullRes.market_context,
      );
      expect(kpiSubSan).toContain("Coverage unavailable");
      expect(kpiSubSan).not.toContain("0 usable");
      expect(kpiSubSan).not.toContain("100% of sanitized");

      const badPt = {
        ...cleanRes.size_sensitivity_curve[2],
        coverage_pct: badVal,
        sufficient_visible_depth: false,
      };
      const tvHtml = perpsUi.formatPerpsTvStatusLineHtml(
        badPt,
        cleanRes.market_context,
        cleanRes.position,
      );
      expect(tvHtml).toContain("Coverage <strong>—</strong>");
      expect(tvHtml).toContain("Unavailable");
      expect(tvHtml).not.toContain("0.0%");
      expect(tvHtml).not.toContain("NaN");
      expect(tvHtml).not.toContain("Infinity");

      const svgCov = perpsUi.renderPerpsSizeSensitivitySvg(
        [badPt],
        "coverage_pct",
      );
      expect(svgCov).toContain("Coverage Unavailable (—)");
      expect(svgCov).toContain(">Unavailable<");
      expect(svgCov).toContain(">—<");
      expect(svgCov).not.toContain("tv-bar-rect");
      expect(svgCov).not.toContain("0.0%");
      expect(svgCov).not.toContain("NaN");
      expect(svgCov).not.toContain("Infinity");

      const sensRowHtml = perpsUi.buildPerpsSizeSensitivityRowsHtml(
        [badPt],
        cleanRes.market_context,
      );
      expect(sensRowHtml).toContain("—");
      expect(sensRowHtml).toContain("Unavailable");
      expect(sensRowHtml).not.toContain("0.0%");

      const badStress = {
        ...cleanRes.stress_scenarios[0],
        stressed_coverage_pct: badVal,
      };
      const stressRowHtml = perpsUi.buildPerpsStressRowsHtml(
        [badStress],
        cleanRes.position,
        cleanRes.market_context,
        cleanRes.exit_execution_estimate,
      );
      expect(stressRowHtml).toContain("—");
      expect(stressRowHtml).toContain("Unavailable");
      expect(stressRowHtml).not.toContain("0.0%");

      const badSummary = perpsUi.buildPerpsPlainTextSummary({
        ...cleanRes,
        exit_execution_estimate: badExecClean,
        stress_scenarios: [badStress],
      });
      expect(badSummary).toContain("Visible Depth Coverage: Unavailable (—)");
      expect(badSummary).toContain("Coverage Unavailable (—)");
      expect(badSummary).not.toContain("null%");
      expect(badSummary).not.toContain("undefined%");
      expect(badSummary).not.toContain("NaN%");
      expect(badSummary).not.toContain("Infinity%");
    }

    // Measured partial coverage (42.5%) vs actual measured 0% vs 100% authoritative clean
    const partialRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      { ...baseSnapshot, bids: [[99.5, 425]] },
    );
    expect(partialRes.exit_execution_estimate.coverage_pct).toBe(42.5);
    expect(
      perpsUi.formatPerpsCoverageStatusLabel(
        partialRes.exit_execution_estimate,
        partialRes.market_context,
      ),
    ).toBe("PARTIAL visible book depth");
    expect(
      perpsUi.formatPerpsTvStatusLineHtml(
        partialRes.size_sensitivity_curve.find((p) => p.multiplier === 1),
        partialRes.market_context,
        partialRes.position,
      ),
    ).toContain("Coverage <strong>42.5%</strong>");
    expect(
      perpsUi.formatPerpsTvStatusLineHtml(
        cleanEmptyRes.size_sensitivity_curve.find((p) => p.multiplier === 1),
        cleanEmptyRes.market_context,
        cleanEmptyRes.position,
      ),
    ).toContain("Coverage <strong>0.0%</strong>");

    // 11. Order-book balance renderers: never render fake 50/50 bar when depth is unavailable or empty
    const unavailBalOneSide = perpsUi.buildPerpsBookBalanceHtml(null, 50_000, {
      showCompactUsd: true,
    });
    expect(unavailBalOneSide.available).toBe(false);
    expect(unavailBalOneSide.bidPct).toBeNull();
    expect(unavailBalOneSide.askPct).toBeNull();
    expect(unavailBalOneSide.labelsHtml).toContain("Bids <strong>—</strong>");
    expect(unavailBalOneSide.trackHtml).toContain("Balance unavailable");
    expect(unavailBalOneSide.trackHtml).not.toContain("50.0%");
    expect(unavailBalOneSide.trackHtml).not.toContain("book-balance-bid");

    const unavailBalSumOverflow = perpsUi.buildPerpsBookBalanceHtml(
      1e308,
      1e308,
    );
    expect(unavailBalSumOverflow.available).toBe(false);
    expect(unavailBalSumOverflow.trackHtml).not.toContain("50.0%");
    expect(unavailBalSumOverflow.trackHtml).not.toContain("book-balance-bid");

    const emptyBal = perpsUi.buildPerpsBookBalanceHtml(0, 0, {
      showCompactUsd: true,
    });
    expect(emptyBal.empty).toBe(true);
    expect(emptyBal.labelsHtml).toContain("0%");
    expect(emptyBal.trackHtml).not.toContain("50.0%");
    expect(emptyBal.trackHtml).not.toContain("book-balance-bid");

    const measuredBal = perpsUi.buildPerpsBookBalanceHtml(75_000, 25_000, {
      showCompactUsd: true,
    });
    expect(measuredBal.available).toBe(true);
    expect(measuredBal.bidPct).toBe(75);
    expect(measuredBal.askPct).toBe(25);
    expect(measuredBal.trackHtml).toContain("width:75.0%");
    expect(measuredBal.trackHtml).toContain("width:25.0%");

    const ladderUnavailHtml = perpsUi.buildLiveOrderbookLadderHtml({
      ...baseSnapshot,
      total_bid_depth_usd: null,
      total_ask_depth_usd: 100_500,
    });
    expect(ladderUnavailHtml).toContain("Balance unavailable");
    expect(ladderUnavailHtml).not.toContain("50.0%");
    expect(ladderUnavailHtml).not.toContain("Bids <strong>50%</strong>");

    // 12. Comparison panel with one or both snapshots having unavailable coverage
    const unavailCovSnapshot = {
      ...cleanRes,
      exit_execution_estimate: {
        ...cleanRes.exit_execution_estimate,
        coverage_pct: null,
        sufficient_visible_depth: false,
      },
    };

    const oneUnavailComp = makeDummyEl();
    perpsUi.renderPerpsComparisonPanel(oneUnavailComp, {
      baseline: cleanRes,
      fresh: unavailCovSnapshot,
      baselineLabel: "Clean Baseline",
      freshLabel: "Unavailable Coverage",
    });
    expect(oneUnavailComp.innerHTML).toContain(
      "Not comparable · coverage unavailable",
    );
    expect(oneUnavailComp.innerHTML).toContain(
      "Visible depth coverage is unavailable in one or both snapshots; coverage delta cannot be computed or treated as directly comparable.",
    );
    expect(oneUnavailComp.innerHTML).toContain("Coverage unavailable");
    expect(oneUnavailComp.innerHTML).not.toContain("-100.0%");
    expect(oneUnavailComp.innerHTML).not.toContain("NaN");

    const bothUnavailComp = makeDummyEl();
    perpsUi.renderPerpsComparisonPanel(bothUnavailComp, {
      baseline: unavailCovSnapshot,
      fresh: {
        ...cleanRes,
        exit_execution_estimate: {
          ...cleanRes.exit_execution_estimate,
          coverage_pct: Number.NaN,
          sufficient_visible_depth: false,
        },
      },
      baselineLabel: "Unavailable A",
      freshLabel: "Unavailable B",
    });
    expect(bothUnavailComp.innerHTML).toContain(
      "Not comparable · coverage unavailable",
    );
    expect(bothUnavailComp.innerHTML).toContain(
      "Visible depth coverage is unavailable in one or both snapshots; coverage delta cannot be computed or treated as directly comparable.",
    );
    const bothCovRow = bothUnavailComp.innerHTML.match(
      /<tr>[\s\S]*?Visible Depth Coverage[\s\S]*?<\/tr>/,
    );
    expect(bothCovRow).not.toBeNull();
    expect(bothCovRow![0]).not.toContain("0.0%");
    expect(bothCovRow![0]).not.toContain("0%");
    expect(bothCovRow![0]).not.toContain("100");
    expect(bothCovRow![0]).toContain("Coverage unavailable");
    expect(bothUnavailComp.innerHTML).not.toContain("NaN");
    expect(bothUnavailComp.innerHTML).not.toContain("Infinity");

    // 13. M1-A reason-code & nullable implied_leverage UI disclosures
    const invalidTargetAssess = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 500_000_000,
        collateral_usd: 1e-305,
      },
      { ...baseSnapshot, mark_price: 1e-305 },
    );
    expect(
      perpsUi.perpsVerdictMeta(
        invalidTargetAssess.resilience_assessment.overall_liquidity_verdict,
      ),
    ).toEqual({
      label: "Measurement Unavailable",
      cls: "badge-insufficient",
    });
    expect(
      perpsUi.formatPerpsCoverageStatusLabel(
        invalidTargetAssess.exit_execution_estimate,
        invalidTargetAssess.market_context,
      ),
    ).toContain("invalid or overflowed target size");
    expect(
      perpsUi.formatPerpsCoverageKpiSub(
        invalidTargetAssess.exit_execution_estimate,
        invalidTargetAssess.orderbook_concentration,
        invalidTargetAssess.market_context,
      ),
    ).toContain("Invalid/overflowed target size");
    const invalidTargetPlain = perpsUi.buildPerpsPlainTextSummary(
      invalidTargetAssess,
    );
    expect(invalidTargetPlain).toContain("Leverage: Unavailable");
    expect(invalidTargetPlain).not.toContain("nullx");
    expect(invalidTargetPlain).not.toContain("0x");
    expect(invalidTargetPlain).toContain("Coverage Unavailable (—)");

    // Stress scaling overflow reason disclosure in stress table & plain text
    const highPriceAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "short", notional_usd: 50_000, leverage: 5 },
      {
        ...baseSnapshot,
        mark_price: 1.6e308,
        best_bid: 1.59e308,
        best_ask: 1.61e308,
        mid_price: 1.6e308,
        spread_bps: 125,
        bids: [[1.59e308, 1]],
        asks: [[1.61e308, 1]],
      },
    );
    const overflowStressRows = perpsUi.buildPerpsStressRowsHtml(
      highPriceAssess.stress_scenarios,
      highPriceAssess.position,
      highPriceAssess.market_context,
      highPriceAssess.exit_execution_estimate,
    );
    expect(overflowStressRows).toContain("Stress scaling overflow");
    expect(overflowStressRows).not.toContain(">0.0%<");
    const overflowStressPlain = perpsUi.buildPerpsPlainTextSummary(
      highPriceAssess,
    );
    expect(overflowStressPlain).toContain(
      "Coverage Unavailable (—) (Stress scaling overflow)",
    );

    // 14. Gap 4: Nullable taker fee and spread formatting (never render null/undefined/NaN/Infinity bps)
    expect(perpsUi.formatPerpsTakerFeeInclusionText(null)).toBe(
      "fee unavailable",
    );
    expect(perpsUi.formatPerpsTakerFeeInclusionText(undefined)).toBe(
      "fee unavailable",
    );
    expect(perpsUi.formatPerpsTakerFeeInclusionText(Number.NaN)).toBe(
      "fee unavailable",
    );
    expect(
      perpsUi.formatPerpsTakerFeeInclusionText(Number.POSITIVE_INFINITY),
    ).toBe("fee unavailable");
    expect(perpsUi.formatPerpsTakerFeeInclusionText(0)).toBe("incl. 0 bps fee");
    expect(perpsUi.formatPerpsTakerFeeInclusionText(3.5)).toBe(
      "incl. 3.5 bps fee",
    );

    for (const badSpread of [
      null,
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      const lbl = perpsUi.formatPerpsSpreadBpsLabel(badSpread, "—");
      expect(lbl).toBe("—");
      expect(lbl).not.toContain("null");
      expect(lbl).not.toContain("undefined");
      expect(lbl).not.toContain("NaN");
      expect(lbl).not.toContain("Infinity");
      expect(perpsUi.formatPerpsSpreadConditionLabel(badSpread)).toBe(
        "Spread unavailable",
      );

      const plainWithBadSpread = perpsUi.buildPerpsPlainTextSummary({
        ...cleanRes,
        market_context: {
          ...cleanRes.market_context,
          spread_bps: badSpread,
        },
      });
      expect(plainWithBadSpread).toContain("Spread: N/A");
      expect(plainWithBadSpread).not.toContain("null bps");
      expect(plainWithBadSpread).not.toContain("undefined bps");
      expect(plainWithBadSpread).not.toContain("NaN bps");
      expect(plainWithBadSpread).not.toContain("Infinity bps");

      const ladderWithBadSpread = perpsUi.buildLiveOrderbookLadderHtml({
        ...baseSnapshot,
        spread_bps: badSpread,
      });
      expect(ladderWithBadSpread).toContain("Spread —");
      expect(ladderWithBadSpread).not.toContain("null bps");
      expect(ladderWithBadSpread).not.toContain("undefined bps");
      expect(ladderWithBadSpread).not.toContain("NaN bps");
      expect(ladderWithBadSpread).not.toContain("Infinity bps");
    }

    // Valid zero and positive finite spreads preserve exact numeric formatting
    expect(perpsUi.formatPerpsSpreadBpsLabel(0, "—")).toBe("0.00 bps");
    expect(perpsUi.formatPerpsSpreadConditionLabel(0)).toBe(
      "Tight top-of-book spread",
    );
    expect(perpsUi.formatPerpsSpreadBpsLabel(12.5, "—")).toBe("12.50 bps");
    expect(perpsUi.formatPerpsSpreadConditionLabel(12.5)).toBe(
      "Moderate book spread",
    );
    expect(perpsUi.formatPerpsSpreadBpsLabel(25, "—")).toBe("25.00 bps");
    expect(perpsUi.formatPerpsSpreadConditionLabel(25)).toBe(
      "Wide book spread",
    );
    const ladderWithZeroSpread = perpsUi.buildLiveOrderbookLadderHtml({
      ...baseSnapshot,
      spread_bps: 0,
    });
    expect(ladderWithZeroSpread).toContain("Spread 0.00 bps");
    const ladderWithPosSpread = perpsUi.buildLiveOrderbookLadderHtml({
      ...baseSnapshot,
      spread_bps: 12.5,
    });
    expect(ladderWithPosSpread).toContain("Spread 12.50 bps");
    const plainWithZeroSpread = perpsUi.buildPerpsPlainTextSummary({
      ...cleanRes,
      market_context: {
        ...cleanRes.market_context,
        spread_bps: 0,
      },
    });
    expect(plainWithZeroSpread).toContain("Spread: 0 bps");
    const plainWithPosSpread = perpsUi.buildPerpsPlainTextSummary({
      ...cleanRes,
      market_context: {
        ...cleanRes.market_context,
        spread_bps: 12.5,
      },
    });
    expect(plainWithPosSpread).toContain("Spread: 12.5 bps");
  });

  it("B-03: defensively validates browser localStorage Perps snapshots, skips corrupted entries, and preserves genuine v1.0 and v1.1 records", () => {
    const STORAGE_KEY = "exitiq_browser_perps_snapshots_v1";
    const storageBacking = new Map<string, string>();
    const makeDummyEl = () => ({
      addEventListener: () => {},
      removeEventListener: () => {},
      setAttribute: () => {},
      getAttribute: () => null,
      classList: {
        add: () => {},
        remove: () => {},
        toggle: () => {},
        contains: () => false,
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      style: {},
      value: "",
      textContent: "",
      innerHTML: "",
      disabled: false,
      checked: false,
    });

    const appSandbox: Record<string, unknown> = {
      EXITIQ_UI: dashboardUtils,
      __EXITIQ_SKIP_AUTO_INIT__: true,
      addEventListener: () => {},
      document: {
        getElementById: () => makeDummyEl(),
        querySelector: () => makeDummyEl(),
        querySelectorAll: () => [],
        addEventListener: () => {},
      },
      location: { origin: "http://127.0.0.1:3000", search: "", hash: "" },
      localStorage: {
        getItem: (key: string) =>
          storageBacking.has(key) ? storageBacking.get(key)! : null,
        setItem: (key: string, val: string) => {
          storageBacking.set(key, String(val));
        },
        removeItem: (key: string) => {
          storageBacking.delete(key);
        },
      },
      URLSearchParams,
      console,
      setTimeout,
      clearTimeout,
      Intl,
      Math,
      Number,
      String,
      Array,
      Object,
      Date,
      JSON,
      Boolean,
      RegExp,
      Error,
      Promise,
      Set,
      Map,
    };
    appSandbox.window = appSandbox;
    appSandbox.globalThis = appSandbox;
    vm.runInNewContext(
      readFileSync(resolve(PROJECT_ROOT, "public/app.js"), "utf-8"),
      appSandbox,
    );

    const perpsUi = appSandbox.EXITIQ_PERPS_UI as {
      isValidBrowserPerpsAssessment: (value: unknown) => boolean;
      isValidBrowserPerpsRecord: (record: unknown) => boolean;
      readValidBrowserPerpsRecords: () => Array<{
        saved_id: string;
        saved_at_utc: string;
        assessment: Record<string, unknown>;
      }>;
      buildBrowserPerpsSummary: (rec: unknown) => {
        saved_id: string;
        symbol: string;
        side: string;
        coverage_pct: number | null;
        overall_verdict: string;
      };
      saveBrowserPerpsSnapshot: (
        assessment: unknown,
        savedMeta?: { saved_id?: string; saved_at_utc?: string },
      ) => {
        saved_id: string;
        saved_at_utc: string;
        assessment: unknown;
      } | null;
      getBrowserPerpsRecordById: (savedId: string) => {
        saved_id: string;
        saved_at_utc: string;
        assessment: Record<string, unknown>;
      } | null;
    };

    const validV11Snapshot: PerpsMarketSnapshot = {
      schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
      source: "PHOENIX_PERPS_PUBLIC_REST_API",
      source_base_url: "https://perp-api.phoenix.trade",
      read_only: true,
      symbol: "SOL",
      market: {
        symbol: "SOL",
        name: "Solana",
        asset_class: "crypto",
        market_status: "active",
        max_leverage: 25,
        taker_fee_bps: 3.5,
        maker_fee_bps: 0.5,
        maintenance_bps_of_initial: 5000,
        funding_interval_seconds: 3600,
        isolated_only: false,
        market_pubkey: "PhxSOLPerp111111111111111111111111111111111",
        slot: 510_000,
      },
      mark_price: 100,
      mark_price_slot: 510_001,
      orderbook_slot: 510_000,
      best_bid: 99.9,
      best_ask: 100.1,
      mid_price: 100,
      spread_bps: 20,
      bids: [
        [99.9, 1000],
        [99.5, 2000],
      ],
      asks: [
        [100.1, 1000],
        [100.5, 2000],
      ],
      total_bid_depth_usd: 298_900,
      total_ask_depth_usd: 301_100,
      bid_levels_count: 2,
      ask_levels_count: 2,
      funding: {
        available: true,
        latest_rate_pct_per_interval: "0.0012",
        annualized_rate_pct_est: "10.51",
        latest_timestamp_utc: "2026-12-16T00:00:00.000Z",
        interval_seconds: 3600,
        sample_count: 1,
        warning: null,
      },
      risk_parameters: {
        max_leverage: 25,
        initial_margin_rate_pct: 4,
        maintenance_factor_bps: 5000,
        implied_single_position_mmr_pct: 2,
        cancel_order_factor_bps: 7500,
        backstop_factor_bps: 2000,
        high_risk_factor_bps: 1000,
        taker_fee_rate: 0.00035,
        maker_fee_rate: 0.00005,
      },
      data_freshness: {
        fetched_at_utc: "2026-12-16T00:00:00.000Z",
        age_seconds: 1,
        freshness_status: "live",
        from_cache: false,
        upstream_warning: null,
        endpoints_queried: [
          "/v1/view/exchange/markets",
          "/v1/view/orderbook/SOL",
        ],
        slot_skew: 1,
        mixed_feed_freshness: false,
        slot_skew_warning: null,
      },
    };
    const validV11Assessment = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      validV11Snapshot,
    );

    // Genuine historical v1.0 assessment (omits schema_version, collateral_input_mode, market_limits, slot_skew)
    const legacyV10Assessment: Record<string, unknown> = {
      assessment_kind: "PERPS_EXIT_INTELLIGENCE",
      source: "PHOENIX_PERPS_PUBLIC_REST_API",
      read_only: true,
      execution_verified: false,
      market: {
        symbol: "JUP",
        name: "Jupiter",
        asset_class: "crypto",
        market_status: "active",
        max_leverage: 10,
        taker_fee_bps: 3.5,
        maker_fee_bps: 0.5,
        maintenance_bps_of_initial: 5000,
        funding_interval_seconds: 3600,
        isolated_only: false,
        market_pubkey: null,
        slot: 478_289_900,
      },
      market_context: {
        symbol: "JUP",
        mark_price: 0.2,
        mark_price_slot: 478_289_901,
        orderbook_slot: 478_289_900,
        best_bid: 0.199,
        best_ask: 0.201,
        mid_price: 0.2,
        spread_bps: 100,
      },
      data_freshness: {
        fetched_at_utc: "2026-12-05T00:00:00.000Z",
        age_seconds: 2,
        freshness_status: "live",
        from_cache: false,
        upstream_warning: null,
        endpoints_queried: ["/v1/view/exchange/markets"],
      },
      position: {
        side: "short",
        closing_action: "BUY_FROM_ASKS",
        notional_usd: 25_000,
        base_size: 125_000,
        entry_price: 0.2,
        entry_price_assumed_mark: true,
        collateral_usd: 5_000,
        implied_leverage: 5,
        current_unrealized_pnl_usd: 0,
      },
      exit_execution_estimate: {
        coverage_pct: 100,
        sufficient_visible_depth: true,
        vwap_close_price: 0.2015,
        total_estimated_exit_friction_bps: 78.5,
        total_estimated_exit_friction_usd: 196.25,
      },
      depth_ladder: [
        {
          band_bps: 50,
          band_label: "Within 50 bps",
          notional_usd: 30_000,
          levels_count: 8,
          covers_position_pct: 100,
        },
      ],
      orderbook_concentration: {
        closing_side: "asks",
        visible_levels_count: 20,
        total_visible_closing_depth_usd: 120_000,
        classification: "MODERATE_CONCENTRATION",
        top_1_level_share_pct: 18,
        top_3_levels_share_pct: 42,
        top_5_levels_share_pct: 61,
      },
      size_sensitivity_curve: [
        {
          multiplier: 1,
          multiplier_label: "1x",
          notional_usd: 25_000,
          coverage_pct: 100,
          vwap_close_price: 0.2015,
          total_estimated_exit_friction_bps: 78.5,
          total_estimated_exit_friction_usd: 196.25,
          sufficient_visible_depth: true,
        },
      ],
      stress_scenarios: [
        {
          label: "Mild Adverse Move",
          assumptions: {
            adverse_price_move_pct: 5,
            book_depth_haircut_pct: 25,
          },
          illustrative_maintenance_margin: {
            status: "ABOVE_ILLUSTRATIVE_MM",
            estimated_buffer_above_maintenance_usd: 2_400,
          },
        },
      ],
      resilience_assessment: {
        overall_liquidity_verdict: "SUFFICIENT_VISIBLE_BOOK_DEPTH",
        plain_language_summary: "Historical v1.0 JUP short assessment.",
        dimensions: [
          {
            key: "book_coverage",
            label: "Visible Closing Book Coverage",
            status: "FAVORABLE",
            headline_value: "100%",
            explanation: "Historical v1.0 coverage.",
          },
        ],
        main_risks: ["Displayed book depth is not a guaranteed fill."],
      },
      disclaimers: {
        execution: "Execution disclaimer.",
        margin: "Margin disclaimer.",
        stress: "Stress disclaimer.",
      },
    };

    // 1. Malformed JSON & non-array top-level values return [] safely
    for (const badRaw of ["{corrupted-json", "{}", "null", "123", '"string"']) {
      storageBacking.set(STORAGE_KEY, badRaw);
      expect(perpsUi.readValidBrowserPerpsRecords()).toEqual([]);
    }

    // 2. Direct validator checks on valid v1.0, valid v1.1, and invalid shapes/values
    expect(perpsUi.isValidBrowserPerpsAssessment(validV11Assessment)).toBe(true);
    expect(perpsUi.isValidBrowserPerpsAssessment(legacyV10Assessment)).toBe(true);
    for (const badTop of [null, undefined, 42, "str", [], {}]) {
      expect(perpsUi.isValidBrowserPerpsAssessment(badTop)).toBe(false);
      expect(perpsUi.isValidBrowserPerpsRecord(badTop)).toBe(false);
    }

    // Direct NaN / Infinity / invalid closing_action checks
    for (const badAction of [null, undefined, "", "MARKET_CLOSE", 123, {}, []]) {
      const clone = structuredClone(legacyV10Assessment);
      (clone.position as Record<string, unknown>).closing_action = badAction;
      expect(perpsUi.isValidBrowserPerpsAssessment(clone)).toBe(false);
    }
    for (const badNum of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      const badMult = structuredClone(legacyV10Assessment);
      (badMult.size_sensitivity_curve as Array<Record<string, unknown>>)[0]!.multiplier =
        badNum;
      expect(perpsUi.isValidBrowserPerpsAssessment(badMult)).toBe(false);

      const badMove = structuredClone(legacyV10Assessment);
      (
        (badMove.stress_scenarios as Array<Record<string, unknown>>)[0]!
          .assumptions as Record<string, unknown>
      ).adverse_price_move_pct = badNum;
      expect(perpsUi.isValidBrowserPerpsAssessment(badMove)).toBe(false);

      const badSlot = structuredClone(legacyV10Assessment);
      (badSlot.market_context as Record<string, unknown>).orderbook_slot = badNum;
      expect(perpsUi.isValidBrowserPerpsAssessment(badSlot)).toBe(false);
    }

    // 3. Mixed localStorage array: corrupted entries skipped, valid v1.1 & v1.0 preserved and summarizable
    const makeCorruptRec = (
      id: string,
      mutate: (a: Record<string, unknown>) => void,
    ) => {
      const clone = structuredClone(legacyV10Assessment);
      mutate(clone);
      return {
        saved_id: id,
        saved_at_utc: "2026-12-06T00:00:00.000Z",
        storage_mode: "BROWSER_LOCAL_STORAGE_DEMO",
        is_saved_snapshot: true,
        assessment: clone,
      };
    };

    const validV11Rec = {
      saved_id: "11111111-1111-4111-8111-111111111111",
      saved_at_utc: "2026-12-16T01:00:00.000Z",
      storage_mode: "BROWSER_LOCAL_STORAGE_DEMO",
      is_saved_snapshot: true,
      assessment: validV11Assessment,
    };
    const validV10Rec = {
      saved_id: "22222222-2222-4222-8222-222222222222",
      saved_at_utc: "2026-12-05T00:00:00.000Z",
      storage_mode: "BROWSER_LOCAL_STORAGE_DEMO",
      is_saved_snapshot: true,
      assessment: legacyV10Assessment,
    };

    const mixedStoredPayload = [
      null,
      [],
      {},
      { saved_id: "missing-timestamp", assessment: legacyV10Assessment },
      { saved_id: "", saved_at_utc: "2026-12-06T00:00:00.000Z", assessment: legacyV10Assessment },
      validV11Rec,
      makeCorruptRec("corrupt-disclaimers", (a) => {
        a.disclaimers = null;
      }),
      makeCorruptRec("corrupt-market", (a) => {
        a.market = null;
      }),
      makeCorruptRec("corrupt-closing-action", (a) => {
        (a.position as Record<string, unknown>).closing_action = null;
      }),
      makeCorruptRec("corrupt-closing-action-str", (a) => {
        (a.position as Record<string, unknown>).closing_action = "INVALID";
      }),
      makeCorruptRec("corrupt-levels-count", (a) => {
        (a.orderbook_concentration as Record<string, unknown>).visible_levels_count = -2;
      }),
      makeCorruptRec("corrupt-dimension-headline", (a) => {
        delete (
          (a.resilience_assessment as Record<string, unknown>)
            .dimensions as Array<Record<string, unknown>>
        )[0]!.headline_value;
      }),
      makeCorruptRec("corrupt-stress-null", (a) => {
        a.stress_scenarios = [null];
      }),
      makeCorruptRec("corrupt-stress-empty", (a) => {
        a.stress_scenarios = [{}];
      }),
      makeCorruptRec("corrupt-sensitivity-null", (a) => {
        a.size_sensitivity_curve = [null];
      }),
      makeCorruptRec("corrupt-ladder-null", (a) => {
        a.depth_ladder = [null];
      }),
      makeCorruptRec("corrupt-numeric-str", (a) => {
        (
          (a.stress_scenarios as Array<Record<string, unknown>>)[0]!
            .assumptions as Record<string, unknown>
        ).adverse_price_move_pct = "NaN";
      }),
      validV10Rec,
    ];

    storageBacking.set(STORAGE_KEY, JSON.stringify(mixedStoredPayload));

    const validRecords = perpsUi.readValidBrowserPerpsRecords();
    expect(validRecords.map((r) => r.saved_id)).toEqual([
      validV11Rec.saved_id,
      validV10Rec.saved_id,
    ]);

    const summaries = validRecords.map((r) =>
      perpsUi.buildBrowserPerpsSummary(r),
    );
    expect(summaries).toHaveLength(2);
    expect(summaries[0]).toMatchObject({
      saved_id: validV11Rec.saved_id,
      symbol: "SOL",
      side: "long",
      coverage_pct: 100,
    });
    expect(summaries[1]).toMatchObject({
      saved_id: validV10Rec.saved_id,
      symbol: "JUP",
      side: "short",
      coverage_pct: 100,
    });

    // getBrowserPerpsRecordById returns valid records and null for corrupted IDs
    expect(perpsUi.getBrowserPerpsRecordById(validV11Rec.saved_id)?.saved_id).toBe(
      validV11Rec.saved_id,
    );
    expect(perpsUi.getBrowserPerpsRecordById(validV10Rec.saved_id)?.saved_id).toBe(
      validV10Rec.saved_id,
    );
    expect(perpsUi.getBrowserPerpsRecordById("corrupt-stress-empty")).toBeNull();
    expect(perpsUi.getBrowserPerpsRecordById("corrupt-closing-action")).toBeNull();

    // 4. saveBrowserPerpsSnapshot rejects invalid assessments, cleans corrupt entries, and enforces 50-item FIFO cap
    expect(perpsUi.saveBrowserPerpsSnapshot({ bad: true })).toBeNull();

    const savedNew = perpsUi.saveBrowserPerpsSnapshot(validV11Assessment, {
      saved_id: "33333333-3333-4333-8333-333333333333",
      saved_at_utc: "2026-12-16T02:00:00.000Z",
    });
    expect(savedNew).not.toBeNull();
    expect(savedNew!.saved_id).toBe("33333333-3333-4333-8333-333333333333");

    const afterSaveRaw = JSON.parse(storageBacking.get(STORAGE_KEY)!) as Array<{
      saved_id: string;
    }>;
    expect(afterSaveRaw.map((r) => r.saved_id)).toEqual([
      "33333333-3333-4333-8333-333333333333",
      validV11Rec.saved_id,
      validV10Rec.saved_id,
    ]);

    // Verify 50-item FIFO cap preserves newest 50 valid records
    for (let i = 0; i < 52; i++) {
      perpsUi.saveBrowserPerpsSnapshot(validV11Assessment, {
        saved_id: `fifo-id-${i}`,
        saved_at_utc: "2026-12-16T03:00:00.000Z",
      });
    }
    const afterFifo = perpsUi.readValidBrowserPerpsRecords();
    expect(afterFifo).toHaveLength(50);
    expect(afterFifo[0]!.saved_id).toBe("fifo-id-51");
    expect(afterFifo[49]!.saved_id).toBe("fifo-id-2");
    expect(perpsUi.getBrowserPerpsRecordById("fifo-id-0")).toBeNull();
  });

  it("B-01: saves exact-slot snapshots via POST /:id/save in SQLite mode, uses localStorage directly in stateless mode, handles 409/404/422/500/storage errors, and guards overlapping clicks", async () => {
    const STORAGE_KEY = "exitiq_browser_perps_snapshots_v1";
    const appSource = readFileSync(
      resolve(PROJECT_ROOT, "public/app.js"),
      "utf-8",
    );
    // Ensure frontend never falls back to legacy live-refetching ?save=1 endpoint
    expect(appSource).not.toContain("/api/perps/assessments?save=1");

    const storageBacking = new Map<string, string>();
    let throwOnGetItem: Error | null = null;
    let throwOnSetItem: Error | null = null;
    let setItemCalls = 0;

    type MockFetchCall = {
      url: string;
      init?: {
        method?: string;
        headers?: Record<string, string>;
        body?: string;
      };
    };
    type MockFetchResp = {
      ok: boolean;
      status: number;
      headers: { get: (k: string) => string | null };
      json: () => Promise<unknown>;
    };

    const fetchCalls: MockFetchCall[] = [];
    let fetchHandler: (
      url: string,
      init?: MockFetchCall["init"],
    ) => Promise<MockFetchResp> = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({
        storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
        assessments: [],
      }),
    });

    const makeJsonResp = (status: number, body: unknown): MockFetchResp => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => null },
      json: async () => body,
    });

    const makeDummyEl = () => {
      const classes = new Set<string>();
      const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>();
      return {
        addEventListener: (event: string, fn: (...args: unknown[]) => unknown) => {
          const list = listeners.get(event) || [];
          list.push(fn);
          listeners.set(event, list);
        },
        removeEventListener: (
          event: string,
          fn: (...args: unknown[]) => unknown,
        ) => {
          const list = listeners.get(event) || [];
          listeners.set(
            event,
            list.filter((item) => item !== fn),
          );
        },
        triggerEvent: async (event: string) => {
          const list = listeners.get(event) || [];
          for (const fn of list) {
            await fn();
          }
        },
        clearListeners: () => {
          listeners.clear();
        },
        setAttribute: () => {},
        getAttribute: () => null,
        classList: {
          add: (c: string) => {
            classes.add(c);
          },
          remove: (c: string) => {
            classes.delete(c);
          },
          toggle: (c: string, force?: boolean) => {
            if (force === undefined) {
              if (classes.has(c)) classes.delete(c);
              else classes.add(c);
            } else if (force) {
              classes.add(c);
            } else {
              classes.delete(c);
            }
          },
          contains: (c: string) => classes.has(c),
        },
        querySelector: () => null,
        querySelectorAll: () => [],
        style: {},
        value: "",
        textContent: "",
        innerHTML: "",
        disabled: false,
        checked: false,
      };
    };

    const trackedElements: Record<string, ReturnType<typeof makeDummyEl>> = {
      "nav-saved-count": makeDummyEl(),
      "perps-bar-saved-count": makeDummyEl(),
      "saved-list-count": makeDummyEl(),
      "saved-storage-notice": makeDummyEl(),
      "perps-save-btn": makeDummyEl(),
      "perps-form-error": makeDummyEl(),
      "perps-results-view": makeDummyEl(),
    };
    const scheduledTimers: Array<{ id: number; fn: () => void; ms: number }> =
      [];
    let nextTimerId = 1;

    const appSandbox: Record<string, unknown> = {
      EXITIQ_UI: dashboardUtils,
      __EXITIQ_SKIP_AUTO_INIT__: true,
      addEventListener: () => {},
      document: {
        getElementById: (id: string) => trackedElements[id] || makeDummyEl(),
        querySelector: () => makeDummyEl(),
        querySelectorAll: () => [],
        addEventListener: () => {},
      },
      location: { origin: "http://127.0.0.1:3000", search: "", hash: "" },
      localStorage: {
        getItem: (key: string) => {
          if (throwOnGetItem) throw throwOnGetItem;
          return storageBacking.has(key) ? storageBacking.get(key)! : null;
        },
        setItem: (key: string, val: string) => {
          setItemCalls += 1;
          if (throwOnSetItem) throw throwOnSetItem;
          storageBacking.set(key, String(val));
        },
        removeItem: (key: string) => {
          storageBacking.delete(key);
        },
      },
      fetch: async (url: string, init?: MockFetchCall["init"]) => {
        fetchCalls.push({ url, init });
        return fetchHandler(url, init);
      },
      structuredClone,
      URLSearchParams,
      encodeURIComponent,
      console,
      setTimeout: (fn: () => void, ms?: number) => {
        const id = nextTimerId++;
        scheduledTimers.push({ id, fn, ms: ms ?? 0 });
        return id;
      },
      clearTimeout: (id: number) => {
        const idx = scheduledTimers.findIndex((t) => t.id === id);
        if (idx !== -1) scheduledTimers.splice(idx, 1);
      },
      Intl,
      Math,
      Number,
      String,
      Array,
      Object,
      Date,
      JSON,
      Boolean,
      RegExp,
      Error,
      Promise,
      Set,
      Map,
    };
    appSandbox.window = appSandbox;
    appSandbox.globalThis = appSandbox;
    vm.runInNewContext(appSource, appSandbox);

    const perpsUi = appSandbox.EXITIQ_PERPS_UI as {
      applyStorageModeFromServer: (mode: string) => void;
      getStorageMode: () => string;
      renderPerpsAssessment: (result: unknown) => void;
      saveCurrentPerpsSnapshot: (assessment: unknown) => Promise<{
        ok: boolean;
        skipped?: boolean;
        status?: number;
        reason?: string;
        error?: string;
        storage_mode?: string;
        assessment_id?: string;
        saved_snapshot?: {
          saved_id: string;
          saved_at_utc: string;
          storage_mode: string;
        };
        record?: {
          saved_id: string;
          saved_at_utc: string;
          assessment: Record<string, unknown>;
        };
      }>;
      isValidBrowserPerpsRecord: (record: unknown) => boolean;
      readValidBrowserPerpsRecords: () => Array<{
        saved_id: string;
        saved_at_utc: string;
        assessment: Record<string, unknown>;
      }>;
      getBrowserPerpsRecordById: (savedId: string) => {
        saved_id: string;
        saved_at_utc: string;
        assessment: Record<string, unknown>;
      } | null;
      buildBrowserPerpsSummary: (rec: unknown) => {
        saved_id: string;
        symbol: string;
        orderbook_slot: number;
      };
    };

    const snapshot: PerpsMarketSnapshot = {
      schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
      source: "PHOENIX_PERPS_PUBLIC_REST_API",
      source_base_url: "https://perp-api.phoenix.trade",
      read_only: true,
      symbol: "SOL",
      market: {
        symbol: "SOL",
        name: "Solana",
        asset_class: "crypto",
        market_status: "active",
        max_leverage: 25,
        taker_fee_bps: 3.5,
        maker_fee_bps: 0.5,
        maintenance_bps_of_initial: 5000,
        funding_interval_seconds: 3600,
        isolated_only: false,
        market_pubkey: "PhxSOLPerp111111111111111111111111111111111",
        slot: 520_100,
      },
      mark_price: 100,
      mark_price_slot: 520_104,
      orderbook_slot: 520_100,
      best_bid: 99.9,
      best_ask: 100.1,
      mid_price: 100,
      spread_bps: 20,
      bids: [
        [99.9, 1000],
        [99.5, 2000],
      ],
      asks: [
        [100.1, 1000],
        [100.5, 2000],
      ],
      total_bid_depth_usd: 298_900,
      total_ask_depth_usd: 301_100,
      bid_levels_count: 2,
      ask_levels_count: 2,
      funding: {
        available: true,
        latest_rate_pct_per_interval: "0.0012",
        annualized_rate_pct_est: "10.51",
        latest_timestamp_utc: "2026-12-16T00:00:00.000Z",
        interval_seconds: 3600,
        sample_count: 1,
        warning: null,
      },
      risk_parameters: {
        max_leverage: 25,
        initial_margin_rate_pct: 4,
        maintenance_factor_bps: 5000,
        implied_single_position_mmr_pct: 2,
        cancel_order_factor_bps: 7500,
        backstop_factor_bps: 2000,
        high_risk_factor_bps: 1000,
        taker_fee_rate: 0.00035,
        maker_fee_rate: 0.00005,
      },
      data_freshness: {
        fetched_at_utc: "2026-12-16T00:00:00.000Z",
        age_seconds: 1,
        freshness_status: "live",
        from_cache: false,
        upstream_warning: null,
        endpoints_queried: [
          "/v1/view/exchange/markets",
          "/v1/view/orderbook/SOL",
        ],
        slot_skew: 4,
        mixed_feed_freshness: false,
        slot_skew_warning: null,
      },
    };

    const baseAssessment = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      snapshot,
    );
    const ASSESSMENT_ID = "11111111-2222-4333-8444-555555555555";
    const assessmentWithId = {
      ...structuredClone(baseAssessment),
      assessment_id: ASSESSMENT_ID,
    };
    const assessmentBeforeSave = structuredClone(assessmentWithId);

    // 1. Local SQLite mode: exact-slot POST /:id/save with strict empty {} body and zero Phoenix refetches
    perpsUi.applyStorageModeFromServer("LOCAL_SQLITE_SNAPSHOTS");
    fetchCalls.length = 0;
    fetchHandler = async (url, init) => {
      if (url === `/api/perps/assessments/${ASSESSMENT_ID}/save`) {
        return makeJsonResp(201, {
          schema_version: "1.1",
          assessment_id: ASSESSMENT_ID,
          saved_snapshot: {
            saved_id: ASSESSMENT_ID,
            saved_at_utc: "2027-01-01T12:00:00.000Z",
            storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
          },
        });
      }
      if (url === "/api/perps/assessments?limit=100" && !init) {
        return makeJsonResp(200, {
          schema_version: "1.1",
          storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
          assessments: [
            {
              saved_id: ASSESSMENT_ID,
              saved_at_utc: "2027-01-01T12:00:00.000Z",
              symbol: "SOL",
              side: "long",
              notional_usd: 50_000,
              leverage: 5,
              orderbook_slot: 520_100,
              freshness_status: "live",
              coverage_pct: 100,
              total_friction_bps: 13.5,
              top_3_share_pct: 100,
              overall_verdict: "SUFFICIENT_VISIBLE_BOOK_DEPTH",
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const sqliteOutcome =
      await perpsUi.saveCurrentPerpsSnapshot(assessmentWithId);
    expect(sqliteOutcome).toMatchObject({
      ok: true,
      status: 201,
      storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
      assessment_id: ASSESSMENT_ID,
      saved_snapshot: {
        saved_id: ASSESSMENT_ID,
        saved_at_utc: "2027-01-01T12:00:00.000Z",
        storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
      },
    });
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[0]).toEqual({
      url: `/api/perps/assessments/${ASSESSMENT_ID}/save`,
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      },
    });
    expect(fetchCalls[1]?.url).toBe("/api/perps/assessments?limit=100");
    // Zero Phoenix refetches or legacy ?save=1 reassessment calls
    expect(
      fetchCalls.some(
        (c) =>
          c.url.includes("?save=1") ||
          c.url.includes("/api/perps/market") ||
          (c.url === "/api/perps/assessments" && c.init?.method === "POST"),
      ),
    ).toBe(false);
    // Displayed assessment remains completely unmutated with original slots
    expect(assessmentWithId).toEqual(assessmentBeforeSave);
    expect(trackedElements["nav-saved-count"]!.textContent).toBe("1");
    expect(trackedElements["perps-bar-saved-count"]!.textContent).toBe("1");

    // 2. Stateless Vercel mode: saves directly to localStorage with ZERO network requests
    perpsUi.applyStorageModeFromServer("BROWSER_LOCAL_STORAGE_DEMO");
    fetchCalls.length = 0;
    storageBacking.clear();

    const statelessAssessment = structuredClone(assessmentWithId);
    const statelessOutcome =
      await perpsUi.saveCurrentPerpsSnapshot(statelessAssessment);
    expect(fetchCalls).toHaveLength(0);
    expect(statelessOutcome.ok).toBe(true);
    expect(statelessOutcome.storage_mode).toBe("BROWSER_LOCAL_STORAGE_DEMO");
    expect(statelessOutcome.saved_snapshot?.saved_id).toBe(ASSESSMENT_ID);

    // Mutating caller object after save must not mutate persisted browser record
    statelessAssessment.market_context.orderbook_slot = 999_999;
    const reopenedStateless = perpsUi.getBrowserPerpsRecordById(ASSESSMENT_ID);
    expect(reopenedStateless).not.toBeNull();
    expect(perpsUi.isValidBrowserPerpsRecord(reopenedStateless)).toBe(true);
    expect(
      (reopenedStateless!.assessment.market_context as Record<string, unknown>)
        .orderbook_slot,
    ).toBe(520_100);
    expect(
      (reopenedStateless!.assessment.market_context as Record<string, unknown>)
        .mark_price_slot,
    ).toBe(520_104);
    expect(reopenedStateless!.assessment.assessment_id).toBe(ASSESSMENT_ID);
    expect(perpsUi.buildBrowserPerpsSummary(reopenedStateless)).toMatchObject({
      saved_id: ASSESSMENT_ID,
      symbol: "SOL",
      orderbook_slot: 520_100,
    });

    // 3. HTTP 409 fallback: switches storage mode to BROWSER_LOCAL_STORAGE_DEMO and persists exact snapshot locally
    perpsUi.applyStorageModeFromServer("LOCAL_SQLITE_SNAPSHOTS");
    fetchCalls.length = 0;
    storageBacking.clear();
    const FALLBACK_ID = "22222222-3333-4444-8555-666666666666";
    const fallbackAssessment = {
      ...structuredClone(baseAssessment),
      assessment_id: FALLBACK_ID,
    };
    fetchHandler = async (url) => {
      if (url === `/api/perps/assessments/${FALLBACK_ID}/save`) {
        return makeJsonResp(409, {
          error:
            "Server SQLite persistence is disabled in stateless Vercel demo mode.",
          storage_mode: "BROWSER_LOCAL_STORAGE_DEMO",
        });
      }
      throw new Error(`Unexpected fetch URL during 409 fallback: ${url}`);
    };

    const fallbackOutcome =
      await perpsUi.saveCurrentPerpsSnapshot(fallbackAssessment);
    expect(fallbackOutcome.ok).toBe(true);
    expect(fallbackOutcome.storage_mode).toBe("BROWSER_LOCAL_STORAGE_DEMO");
    expect(perpsUi.getStorageMode()).toBe("BROWSER_LOCAL_STORAGE_DEMO");
    // Only the initial POST /:id/save occurred — zero Phoenix refetch or extra server requests
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]?.url).toBe(
      `/api/perps/assessments/${FALLBACK_ID}/save`,
    );
    const reopenedFallback = perpsUi.getBrowserPerpsRecordById(FALLBACK_ID);
    expect(reopenedFallback).not.toBeNull();
    expect(perpsUi.isValidBrowserPerpsRecord(reopenedFallback)).toBe(true);
    expect(
      (reopenedFallback!.assessment.market_context as Record<string, unknown>)
        .orderbook_slot,
    ).toBe(520_100);
    expect(
      (reopenedFallback!.assessment.market_context as Record<string, unknown>)
        .mark_price_slot,
    ).toBe(520_104);

    // 4. HTTP 404 expired/missing server cache entry: explicit error, no silent fallback, no ?save=1 retry
    perpsUi.applyStorageModeFromServer("LOCAL_SQLITE_SNAPSHOTS");
    fetchCalls.length = 0;
    storageBacking.clear();
    fetchHandler = async () =>
      makeJsonResp(404, {
        error: "Perps assessment not found or expired in server session cache.",
      });

    const expiredOutcome =
      await perpsUi.saveCurrentPerpsSnapshot(assessmentWithId);
    expect(expiredOutcome).toMatchObject({
      ok: false,
      status: 404,
      reason: "EXPIRED_OR_NOT_FOUND",
    });
    expect(expiredOutcome.error).toContain("expired");
    expect(fetchCalls).toHaveLength(1);
    expect(perpsUi.readValidBrowserPerpsRecords()).toEqual([]);

    // 5. HTTP 422, HTTP 500, network failure, missing assessment_id, and invalid assessment
    fetchHandler = async () =>
      makeJsonResp(422, {
        error: "Cannot persist snapshot with unavailable mark price.",
      });
    const unpersistableOutcome =
      await perpsUi.saveCurrentPerpsSnapshot(assessmentWithId);
    expect(unpersistableOutcome).toMatchObject({
      ok: false,
      status: 422,
      reason: "UNPERSISTABLE_SNAPSHOT",
    });
    expect(unpersistableOutcome.error).toContain("unavailable mark price");

    fetchHandler = async () =>
      makeJsonResp(500, { error: "Internal SQLite write failure" });
    const serverErrOutcome =
      await perpsUi.saveCurrentPerpsSnapshot(assessmentWithId);
    expect(serverErrOutcome).toMatchObject({
      ok: false,
      status: 500,
      reason: "SERVER_ERROR",
    });
    expect(serverErrOutcome.error).toContain("Internal SQLite write failure");

    fetchHandler = async () => {
      throw new Error("ECONNREFUSED");
    };
    const netErrOutcome =
      await perpsUi.saveCurrentPerpsSnapshot(assessmentWithId);
    expect(netErrOutcome).toMatchObject({
      ok: false,
      reason: "NETWORK_ERROR",
    });
    expect(netErrOutcome.error).toContain("ECONNREFUSED");

    fetchCalls.length = 0;
    const missingIdOutcome =
      await perpsUi.saveCurrentPerpsSnapshot(baseAssessment);
    expect(missingIdOutcome).toMatchObject({
      ok: false,
      reason: "MISSING_ASSESSMENT_ID",
    });
    expect(fetchCalls).toHaveLength(0);

    const invalidAssessOutcome = await perpsUi.saveCurrentPerpsSnapshot({
      bad: true,
    });
    expect(invalidAssessOutcome).toMatchObject({
      ok: false,
      reason: "INVALID_ASSESSMENT",
    });
    expect(fetchCalls).toHaveLength(0);

    // 6. localStorage exceptions (getItem throws, setItem/quota throws) preserve existing records; corrupted JSON recovers
    perpsUi.applyStorageModeFromServer("BROWSER_LOCAL_STORAGE_DEMO");
    storageBacking.clear();
    const seedOutcome =
      await perpsUi.saveCurrentPerpsSnapshot(assessmentWithId);
    expect(seedOutcome.ok).toBe(true);

    // 6a. getItem throws -> refuses to call setItem and never wipes valid records
    setItemCalls = 0;
    throwOnGetItem = new Error("SecurityError: localStorage disabled");
    const getItemErrOutcome =
      await perpsUi.saveCurrentPerpsSnapshot(fallbackAssessment);
    throwOnGetItem = null;
    expect(getItemErrOutcome).toMatchObject({
      ok: false,
      reason: "BROWSER_STORAGE_ERROR",
    });
    expect(setItemCalls).toBe(0);
    expect(perpsUi.getBrowserPerpsRecordById(ASSESSMENT_ID)).not.toBeNull();

    // 6b. setItem throws (QuotaExceededError) -> returns explicit error and keeps existing records intact
    throwOnSetItem = new Error("QuotaExceededError: storage full");
    const quotaErrOutcome =
      await perpsUi.saveCurrentPerpsSnapshot(fallbackAssessment);
    throwOnSetItem = null;
    expect(quotaErrOutcome).toMatchObject({
      ok: false,
      reason: "BROWSER_STORAGE_ERROR",
    });
    expect(quotaErrOutcome.error).toContain("localStorage");
    expect(perpsUi.readValidBrowserPerpsRecords().map((r) => r.saved_id)).toEqual([
      ASSESSMENT_ID,
    ]);

    // 6c. Corrupted JSON string in localStorage (readable, non-throwing storage) recovers cleanly on save
    storageBacking.set(STORAGE_KEY, "{corrupted-json");
    const recoveryOutcome =
      await perpsUi.saveCurrentPerpsSnapshot(fallbackAssessment);
    expect(recoveryOutcome.ok).toBe(true);
    expect(perpsUi.readValidBrowserPerpsRecords().map((r) => r.saved_id)).toEqual([
      FALLBACK_ID,
    ]);

    // 7. Overlapping save / duplicate-click protection
    perpsUi.applyStorageModeFromServer("LOCAL_SQLITE_SNAPSHOTS");
    fetchCalls.length = 0;
    let releaseFirstSave!: () => void;
    const firstSaveGate = new Promise<void>((res) => {
      releaseFirstSave = res;
    });
    fetchHandler = async (url, init) => {
      if (url === `/api/perps/assessments/${ASSESSMENT_ID}/save`) {
        await firstSaveGate;
        return makeJsonResp(201, {
          schema_version: "1.1",
          assessment_id: ASSESSMENT_ID,
          saved_snapshot: {
            saved_id: ASSESSMENT_ID,
            saved_at_utc: "2027-01-01T12:05:00.000Z",
            storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
          },
        });
      }
      if (url === "/api/perps/assessments?limit=100" && !init) {
        return makeJsonResp(200, {
          schema_version: "1.1",
          storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
          assessments: [],
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const firstPromise = perpsUi.saveCurrentPerpsSnapshot(assessmentWithId);
    const overlappingOutcome =
      await perpsUi.saveCurrentPerpsSnapshot(assessmentWithId);
    expect(overlappingOutcome).toEqual({
      ok: false,
      skipped: true,
      reason: "SAVE_IN_PROGRESS",
    });
    // Only one POST /:id/save in flight
    expect(
      fetchCalls.filter(
        (c) => c.url === `/api/perps/assessments/${ASSESSMENT_ID}/save`,
      ),
    ).toHaveLength(1);

    releaseFirstSave();
    const firstResolved = await firstPromise;
    expect(firstResolved.ok).toBe(true);

    // Lock is released once the first save completes
    const secondResolved =
      await perpsUi.saveCurrentPerpsSnapshot(assessmentWithId);
    expect(secondResolved.ok).toBe(true);
    expect(
      fetchCalls.filter(
        (c) => c.url === `/api/perps/assessments/${ASSESSMENT_ID}/save`,
      ),
    ).toHaveLength(2);

    // 8. B1-A1: Malformed or incomplete HTTP 201 responses must fail closed with SERVER_ERROR
    //    (never falsely returning ok: true, never fabricating saved metadata, never falling back to browser storage)
    perpsUi.applyStorageModeFromServer("LOCAL_SQLITE_SNAPSHOTS");
    storageBacking.clear();

    const malformed201Cases: Array<{
      name: string;
      responder: () => MockFetchResp;
    }> = [
      {
        name: "invalid JSON (resp.json() rejects)",
        responder: () => ({
          ok: true,
          status: 201,
          headers: { get: () => null },
          json: async () => {
            throw new SyntaxError("Unexpected token < in JSON at position 0");
          },
        }),
      },
      {
        name: "empty response object {}",
        responder: () => makeJsonResp(201, {}),
      },
      {
        name: "saved_snapshot: {}",
        responder: () => makeJsonResp(201, { saved_snapshot: {} }),
      },
      {
        name: "saved_snapshot: []",
        responder: () => makeJsonResp(201, { saved_snapshot: [] }),
      },
      {
        name: 'saved_snapshot: "bad"',
        responder: () => makeJsonResp(201, { saved_snapshot: "bad" }),
      },
      {
        name: "missing saved_id",
        responder: () =>
          makeJsonResp(201, {
            saved_snapshot: {
              saved_at_utc: "2027-01-01T12:10:00.000Z",
              storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
            },
          }),
      },
      {
        name: "empty saved_id",
        responder: () =>
          makeJsonResp(201, {
            saved_snapshot: {
              saved_id: "   ",
              saved_at_utc: "2027-01-01T12:10:00.000Z",
              storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
            },
          }),
      },
      {
        name: "missing saved_at_utc",
        responder: () =>
          makeJsonResp(201, {
            saved_snapshot: {
              saved_id: ASSESSMENT_ID,
              storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
            },
          }),
      },
      {
        name: "empty saved_at_utc",
        responder: () =>
          makeJsonResp(201, {
            saved_snapshot: {
              saved_id: ASSESSMENT_ID,
              saved_at_utc: "",
              storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
            },
          }),
      },
    ];

    for (const tc of malformed201Cases) {
      fetchCalls.length = 0;
      fetchHandler = async (url) => {
        if (url === `/api/perps/assessments/${ASSESSMENT_ID}/save`) {
          return tc.responder();
        }
        throw new Error(
          `Unexpected follow-up fetch on malformed 201 (${tc.name}): ${url}`,
        );
      };

      const res = await perpsUi.saveCurrentPerpsSnapshot(assessmentWithId);
      expect(res.ok, tc.name).toBe(false);
      expect(res.status, tc.name).toBe(201);
      expect(res.reason, tc.name).toBe("SERVER_ERROR");
      expect(res.saved_snapshot, tc.name).toBeUndefined();
      expect(perpsUi.getStorageMode(), tc.name).toBe("LOCAL_SQLITE_SNAPSHOTS");
      expect(perpsUi.readValidBrowserPerpsRecords(), tc.name).toEqual([]);
      expect(fetchCalls, tc.name).toHaveLength(1);
    }

    // Positive check: valid 201 response still succeeds after malformed attempts
    fetchCalls.length = 0;
    fetchHandler = async (url, init) => {
      if (url === `/api/perps/assessments/${ASSESSMENT_ID}/save`) {
        return makeJsonResp(201, {
          schema_version: "1.1",
          assessment_id: ASSESSMENT_ID,
          saved_snapshot: {
            saved_id: ASSESSMENT_ID,
            saved_at_utc: "2027-01-01T12:15:00.000Z",
            storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
          },
        });
      }
      if (url === "/api/perps/assessments?limit=100" && !init) {
        return makeJsonResp(200, {
          schema_version: "1.1",
          storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
          assessments: [],
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };
    const validAfterMalformed =
      await perpsUi.saveCurrentPerpsSnapshot(assessmentWithId);
    expect(validAfterMalformed).toMatchObject({
      ok: true,
      status: 201,
      storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
      assessment_id: ASSESSMENT_ID,
      saved_snapshot: {
        saved_id: ASSESSMENT_ID,
        saved_at_utc: "2027-01-01T12:15:00.000Z",
        storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
      },
    });

    // 9. B1-A2: Real #perps-save-btn DOM click-handler verification
    const saveBtnEl = trackedElements["perps-save-btn"]!;
    const formErrEl = trackedElements["perps-form-error"]!;
    saveBtnEl.clearListeners();
    saveBtnEl.disabled = false;
    saveBtnEl.textContent = "Save Snapshot";
    formErrEl.textContent = "";
    formErrEl.innerHTML = "";
    formErrEl.classList.add("hidden");
    scheduledTimers.length = 0;

    const domAssessment = structuredClone(assessmentWithId);
    const domAssessmentSnapshot = structuredClone(domAssessment);
    perpsUi.renderPerpsAssessment(domAssessment);

    // 9a. Pending state, duplicate-click suppression, confirmed "Saved ✓", and 2200ms reset
    perpsUi.applyStorageModeFromServer("LOCAL_SQLITE_SNAPSHOTS");
    fetchCalls.length = 0;
    let releaseDomSave!: () => void;
    const domSaveGate = new Promise<void>((res) => {
      releaseDomSave = res;
    });
    fetchHandler = async (url, init) => {
      if (url === `/api/perps/assessments/${ASSESSMENT_ID}/save`) {
        await domSaveGate;
        return makeJsonResp(201, {
          schema_version: "1.1",
          assessment_id: ASSESSMENT_ID,
          saved_snapshot: {
            saved_id: ASSESSMENT_ID,
            saved_at_utc: "2027-01-01T12:20:00.000Z",
            storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
          },
        });
      }
      if (url === "/api/perps/assessments?limit=100" && !init) {
        return makeJsonResp(200, {
          schema_version: "1.1",
          storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
          assessments: [],
        });
      }
      throw new Error(`Unexpected fetch URL in DOM test: ${url}`);
    };

    const firstClickPromise = saveBtnEl.triggerEvent("click");
    // Immediately while pending: disabled + "Saving…"
    expect(saveBtnEl.disabled).toBe(true);
    expect(saveBtnEl.textContent).toBe("Saving…");
    expect(formErrEl.classList.contains("hidden")).toBe(true);

    // Second click while pending must NOT trigger another POST /:id/save
    await saveBtnEl.triggerEvent("click");
    expect(
      fetchCalls.filter(
        (c) => c.url === `/api/perps/assessments/${ASSESSMENT_ID}/save`,
      ),
    ).toHaveLength(1);

    releaseDomSave();
    await firstClickPromise;

    expect(saveBtnEl.textContent).toBe("Saved ✓");
    expect(formErrEl.classList.contains("hidden")).toBe(true);
    expect(domAssessment).toEqual(domAssessmentSnapshot);

    // Fire the 2200ms UI reset timer -> returns cleanly to enabled "Save Snapshot"
    const resetTimer = scheduledTimers.find((t) => t.ms === 2200);
    expect(resetTimer).toBeDefined();
    resetTimer!.fn();
    expect(saveBtnEl.disabled).toBe(false);
    expect(saveBtnEl.textContent).toBe("Save Snapshot");

    // 9b. Failure via malformed 201 -> button re-enabled as "Save Snapshot", never "Saved ✓", error via safe textContent sink
    fetchCalls.length = 0;
    fetchHandler = async () => makeJsonResp(201, { saved_snapshot: {} });
    await saveBtnEl.triggerEvent("click");
    expect(saveBtnEl.disabled).toBe(false);
    expect(saveBtnEl.textContent).toBe("Save Snapshot");
    expect(formErrEl.classList.contains("hidden")).toBe(false);
    expect(formErrEl.textContent).toContain("Failed to save snapshot on server");
    expect(formErrEl.innerHTML).toBe("");
    expect(domAssessment).toEqual(domAssessmentSnapshot);

    // 9c. Failure via HTTP 404 with HTML-like error string -> displayed safely via textContent only, identity & slots unchanged
    fetchHandler = async () =>
      makeJsonResp(404, {
        error: "Expired <img src=x onerror=alert(1)> snapshot",
      });
    await saveBtnEl.triggerEvent("click");
    expect(saveBtnEl.disabled).toBe(false);
    expect(saveBtnEl.textContent).toBe("Save Snapshot");
    expect(formErrEl.classList.contains("hidden")).toBe(false);
    expect(formErrEl.textContent).toBe(
      "Expired <img src=x onerror=alert(1)> snapshot",
    );
    expect(formErrEl.innerHTML).toBe("");
    expect(domAssessment).toEqual(domAssessmentSnapshot);
  });

  it("B-02: preserves collateral_input_mode, explicit collateral, leverage, default_1x, entry_price, and legacy v1.0 fallback across save, reopen, and recalculation without silent mode switching", async () => {
    const appSource = readFileSync(
      resolve(PROJECT_ROOT, "public/app.js"),
      "utf-8",
    );
    const storageBacking = new Map<string, string>();
    const postedPayloads: Array<Record<string, unknown>> = [];

    const makeDummyEl = () => {
      const classes = new Set<string>();
      const listeners = new Map<
        string,
        Array<(...args: unknown[]) => unknown>
      >();
      return {
        addEventListener: (
          event: string,
          fn: (...args: unknown[]) => unknown,
        ) => {
          const list = listeners.get(event) || [];
          list.push(fn);
          listeners.set(event, list);
        },
        removeEventListener: (
          event: string,
          fn: (...args: unknown[]) => unknown,
        ) => {
          const list = listeners.get(event) || [];
          listeners.set(
            event,
            list.filter((item) => item !== fn),
          );
        },
        triggerEvent: async (event: string, evArg?: unknown) => {
          const list = listeners.get(event) || [];
          for (const fn of list) {
            await fn(evArg);
          }
        },
        clearListeners: () => {
          listeners.clear();
        },
        setAttribute: () => {},
        getAttribute: () => null,
        classList: {
          add: (c: string) => {
            classes.add(c);
          },
          remove: (c: string) => {
            classes.delete(c);
          },
          toggle: (c: string, force?: boolean) => {
            if (force === undefined) {
              if (classes.has(c)) classes.delete(c);
              else classes.add(c);
            } else if (force) {
              classes.add(c);
            } else {
              classes.delete(c);
            }
          },
          contains: (c: string) => classes.has(c),
        },
        querySelector: () => null,
        querySelectorAll: () => [],
        style: {},
        value: "",
        textContent: "",
        innerHTML: "",
        disabled: false,
        checked: false,
      };
    };

    const trackedElements: Record<string, ReturnType<typeof makeDummyEl>> = {
      "perps-market-select": makeDummyEl(),
      "perps-side-long": makeDummyEl(),
      "perps-side-short": makeDummyEl(),
      "perps-notional-input": makeDummyEl(),
      "perps-entry-input": makeDummyEl(),
      "perps-leverage-input": makeDummyEl(),
      "perps-collateral-input": makeDummyEl(),
      "perps-form-error": makeDummyEl(),
      "perps-stale-notice": makeDummyEl(),
      "global-error-banner": makeDummyEl(),
      "perps-results-view": makeDummyEl(),
      "perps-reassess-btn": makeDummyEl(),
      "perps-comparison-slot": makeDummyEl(),
      "nav-saved-count": makeDummyEl(),
      "perps-bar-saved-count": makeDummyEl(),
      "saved-list-count": makeDummyEl(),
    };
    const mockServerSavedRecords = new Map<string, Record<string, unknown>>();

    const snapshot: PerpsMarketSnapshot = {
      schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
      source: "PHOENIX_PERPS_PUBLIC_REST_API",
      source_base_url: "https://perp-api.phoenix.trade",
      read_only: true,
      symbol: "SOL",
      market: {
        symbol: "SOL",
        name: "Solana",
        asset_class: "crypto",
        market_status: "active",
        max_leverage: 25,
        taker_fee_bps: 3.5,
        maker_fee_bps: 0.5,
        maintenance_bps_of_initial: 5000,
        funding_interval_seconds: 3600,
        isolated_only: false,
        market_pubkey: "PhxSOLPerp111111111111111111111111111111111",
        slot: 530_100,
      },
      mark_price: 100,
      mark_price_slot: 530_103,
      orderbook_slot: 530_100,
      best_bid: 99.9,
      best_ask: 100.1,
      mid_price: 100,
      spread_bps: 20,
      bids: [
        [99.9, 2000],
        [99.5, 4000],
      ],
      asks: [
        [100.1, 2000],
        [100.5, 4000],
      ],
      total_bid_depth_usd: 597_800,
      total_ask_depth_usd: 602_200,
      bid_levels_count: 2,
      ask_levels_count: 2,
      funding: {
        available: true,
        latest_rate_pct_per_interval: "0.0012",
        annualized_rate_pct_est: "10.51",
        latest_timestamp_utc: "2026-12-16T00:00:00.000Z",
        interval_seconds: 3600,
        sample_count: 1,
        warning: null,
      },
      risk_parameters: {
        max_leverage: 25,
        initial_margin_rate_pct: 4,
        maintenance_factor_bps: 5000,
        implied_single_position_mmr_pct: 2,
        cancel_order_factor_bps: 7500,
        backstop_factor_bps: 2000,
        high_risk_factor_bps: 1000,
        taker_fee_rate: 0.00035,
        maker_fee_rate: 0.00005,
        upnl_factor_bps: 10000,
      },
      data_freshness: {
        fetched_at_utc: "2026-12-16T00:00:00.000Z",
        age_seconds: 1,
        freshness_status: "live",
        from_cache: false,
        upstream_warning: null,
        endpoints_queried: [
          "/v1/view/exchange/markets",
          "/v1/view/orderbook/SOL",
        ],
        slot_skew: 3,
        mixed_feed_freshness: false,
        slot_skew_warning: null,
      },
    };

    const appSandbox: Record<string, unknown> = {
      EXITIQ_UI: dashboardUtils,
      __EXITIQ_SKIP_AUTO_INIT__: true,
      addEventListener: () => {},
      scrollTo: () => {},
      document: {
        getElementById: (id: string) => trackedElements[id] || makeDummyEl(),
        querySelector: () => makeDummyEl(),
        querySelectorAll: () => [],
        addEventListener: () => {},
      },
      location: { origin: "http://127.0.0.1:3000", search: "", hash: "" },
      localStorage: {
        getItem: (key: string) =>
          storageBacking.has(key) ? storageBacking.get(key)! : null,
        setItem: (key: string, val: string) => {
          storageBacking.set(key, String(val));
        },
        removeItem: (key: string) => {
          storageBacking.delete(key);
        },
      },
      fetch: async (
        url: string,
        init?: { method?: string; body?: string },
      ) => {
        if (url.startsWith("/api/perps/market/")) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => null },
            json: async () => snapshot,
          };
        }
        if (
          url.startsWith("/api/perps/assessments/") &&
          (!init || init.method === "GET")
        ) {
          const savedId = decodeURIComponent(
            url.slice("/api/perps/assessments/".length),
          );
          const rec = mockServerSavedRecords.get(savedId);
          return {
            ok: Boolean(rec),
            status: rec ? 200 : 404,
            headers: { get: () => null },
            json: async () => rec || { error: "Not found" },
          };
        }
        if (url === "/api/perps/assessments" && init?.method === "POST") {
          const parsedBody = JSON.parse(init.body || "{}") as Record<
            string,
            unknown
          >;
          postedPayloads.push(parsedBody);
          const validatedReq =
            PerpsExitAssessmentRequestSchema.parse(parsedBody);
          const evaluated = evaluatePerpsExitResilience(validatedReq, snapshot);
          return {
            ok: true,
            status: 200,
            headers: { get: () => null },
            json: async () => ({
              ...evaluated,
              assessment_id: "99999999-1111-4222-8333-444444444444",
            }),
          };
        }
        throw new Error(`Unexpected fetch URL in B-02 test: ${url}`);
      },
      structuredClone,
      URLSearchParams,
      encodeURIComponent,
      console,
      setTimeout,
      clearTimeout,
      Intl,
      Math,
      Number,
      String,
      Array,
      Object,
      Date,
      JSON,
      Boolean,
      RegExp,
      Error,
      Promise,
      Set,
      Map,
    };
    appSandbox.window = appSandbox;
    appSandbox.globalThis = appSandbox;
    vm.runInNewContext(appSource, appSandbox);

    const perpsUi = appSandbox.EXITIQ_PERPS_UI as {
      applyStorageModeFromServer: (mode: string) => void;
      saveCurrentPerpsSnapshot: (
        assessment: unknown,
      ) => Promise<{ ok: boolean; saved_snapshot?: { saved_id: string } }>;
      openSavedPerpsAssessment: (
        savedId: string,
        runLiveReassessment?: boolean,
      ) => Promise<void>;
      getBrowserPerpsRecordById: (savedId: string) => {
        saved_id: string;
        saved_at_utc: string;
        assessment: Record<string, unknown>;
      } | null;
      isValidBrowserPerpsRecord: (record: unknown) => boolean;
      buildPayloadFromAssessment: (
        assess: unknown,
      ) => Record<string, unknown> | null;
      applyAssessmentInputsToForm: (assess: unknown) => boolean;
      buildPerpsPayloadFromForm: () => Record<string, unknown>;
      renderPerpsAssessment: (result: unknown) => void;
      renderPerpsComparisonPanel: (
        container: unknown,
        comp: unknown,
      ) => void;
    };

    perpsUi.applyStorageModeFromServer("BROWSER_LOCAL_STORAGE_DEMO");

    // 1. Mode B (explicit_collateral) with entry_price=$120 at 5x implied leverage (same implied leverage as Mode A!)
    //    Must NOT convert to leverage: 5; must preserve explicit_collateral + entry_price + t=0 equity=$0 + -5% equity=-$5,000
    const modeBId = "10101010-1111-4222-8333-000000000001";
    const modeBOriginal = {
      ...evaluatePerpsExitResilience(
        {
          symbol: "SOL",
          side: "long",
          notional_usd: 100_000,
          collateral_usd: 20_000,
          entry_price: 120,
        },
        snapshot,
      ),
      assessment_id: modeBId,
    };
    const modeBSnapshotBefore = structuredClone(modeBOriginal);

    expect(modeBOriginal.position.collateral_input_mode).toBe(
      "explicit_collateral",
    );
    expect(modeBOriginal.position.current_estimated_equity_usd).toBe(0);
    expect(modeBOriginal.stress_scenarios[0]!.stressed_estimated_equity_usd).toBe(
      -5_000,
    );

    const modeBSave = await perpsUi.saveCurrentPerpsSnapshot(modeBOriginal);
    expect(modeBSave.ok).toBe(true);
    const modeBReopened = perpsUi.getBrowserPerpsRecordById(modeBId);
    expect(modeBReopened).not.toBeNull();
    expect(perpsUi.isValidBrowserPerpsRecord(modeBReopened)).toBe(true);

    const modeBPayload = perpsUi.buildPayloadFromAssessment(
      modeBReopened!.assessment,
    );
    expect(modeBPayload).toEqual({
      symbol: "SOL",
      side: "long",
      notional_usd: 100_000,
      collateral_usd: 20_000,
      entry_price: 120,
    });
    expect(modeBPayload).not.toHaveProperty("leverage");

    // Reopen into form -> form inputs restore collateral + entry and clear leverage -> form payload matches verbatim
    expect(
      perpsUi.applyAssessmentInputsToForm(modeBReopened!.assessment),
    ).toBe(true);
    expect(trackedElements["perps-collateral-input"]!.value).toBe("20000");
    expect(trackedElements["perps-leverage-input"]!.value).toBe("");
    expect(trackedElements["perps-entry-input"]!.value).toBe("120");
    expect(perpsUi.buildPerpsPayloadFromForm()).toEqual(modeBPayload);

    // Recalculate against real backend schema + engine -> identical Mode B accounting
    const modeBValidated = PerpsExitAssessmentRequestSchema.parse(modeBPayload);
    const modeBRecalc = evaluatePerpsExitResilience(modeBValidated, snapshot);
    expect(modeBRecalc.position.collateral_input_mode).toBe(
      "explicit_collateral",
    );
    expect(modeBRecalc.position.collateral_usd).toBe(20_000);
    expect(modeBRecalc.position.entry_price).toBe(120);
    expect(modeBRecalc.position.current_estimated_equity_usd).toBe(0);
    expect(modeBRecalc.stress_scenarios[0]!.stressed_estimated_equity_usd).toBe(
      -5_000,
    );
    expect(modeBRecalc).toEqual({
      ...modeBSnapshotBefore,
      assessment_id: undefined,
    });
    // Original assessment, identity, and slots completely unmutated
    expect(modeBOriginal).toEqual(modeBSnapshotBefore);
    expect(
      (modeBReopened!.assessment.market_context as Record<string, unknown>)
        .orderbook_slot,
    ).toBe(530_100);
    expect(
      (modeBReopened!.assessment.market_context as Record<string, unknown>)
        .mark_price_slot,
    ).toBe(530_103);

    // 2. Mode B boundary cases from canonical Spec §8: 0.5x over-collateralized ($200k) and 200x ($500)
    //    Must pass PerpsExitAssessmentRequestSchema with HTTP 200 (never converting to leverage 0.5 or 200 -> HTTP 400!)
    for (const [id, req] of [
      [
        "10101010-1111-4222-8333-000000000002",
        {
          symbol: "SOL" as const,
          side: "short" as const,
          notional_usd: 100_000,
          collateral_usd: 200_000,
        },
      ],
      [
        "10101010-1111-4222-8333-000000000003",
        {
          symbol: "SOL" as const,
          side: "long" as const,
          notional_usd: 100_000,
          collateral_usd: 500,
        },
      ],
    ] as const) {
      const assess = {
        ...evaluatePerpsExitResilience(req, snapshot),
        assessment_id: id,
      };
      expect((await perpsUi.saveCurrentPerpsSnapshot(assess)).ok).toBe(true);
      const reopened = perpsUi.getBrowserPerpsRecordById(id)!;
      const p = perpsUi.buildPayloadFromAssessment(reopened.assessment);
      expect(p).toEqual({
        symbol: req.symbol,
        side: req.side,
        notional_usd: req.notional_usd,
        collateral_usd: req.collateral_usd,
      });
      expect(p).not.toHaveProperty("leverage");
      expect(p).not.toHaveProperty("entry_price");
      expect(perpsUi.applyAssessmentInputsToForm(reopened.assessment)).toBe(
        true,
      );
      expect(trackedElements["perps-collateral-input"]!.value).toBe(
        String(req.collateral_usd),
      );
      expect(trackedElements["perps-leverage-input"]!.value).toBe("");
      expect(trackedElements["perps-entry-input"]!.value).toBe("");
      expect(perpsUi.buildPerpsPayloadFromForm()).toEqual(p);
      const recalc = evaluatePerpsExitResilience(
        PerpsExitAssessmentRequestSchema.parse(p),
        snapshot,
      );
      expect(recalc.position.collateral_input_mode).toBe("explicit_collateral");
      expect(recalc.position.collateral_usd).toBe(req.collateral_usd);
    }

    // 3. Mode A (leverage) with entry_price=$120 at 5x leverage
    //    Must preserve leverage: 5 + entry_price: 120, clear collateral input, and keep current equity=$20,000 / -5% equity=$15,000
    const modeAId = "10101010-1111-4222-8333-000000000004";
    const modeAOriginal = {
      ...evaluatePerpsExitResilience(
        {
          symbol: "SOL",
          side: "long",
          notional_usd: 100_000,
          leverage: 5,
          entry_price: 120,
        },
        snapshot,
      ),
      assessment_id: modeAId,
    };
    expect(modeAOriginal.position.collateral_input_mode).toBe("leverage");
    expect(modeAOriginal.position.current_estimated_equity_usd).toBe(20_000);
    expect(modeAOriginal.stress_scenarios[0]!.stressed_estimated_equity_usd).toBe(
      15_000,
    );

    expect((await perpsUi.saveCurrentPerpsSnapshot(modeAOriginal)).ok).toBe(
      true,
    );
    const modeAReopened = perpsUi.getBrowserPerpsRecordById(modeAId)!;
    const modeAPayload = perpsUi.buildPayloadFromAssessment(
      modeAReopened.assessment,
    );
    expect(modeAPayload).toEqual({
      symbol: "SOL",
      side: "long",
      notional_usd: 100_000,
      leverage: 5,
      entry_price: 120,
    });
    expect(modeAPayload).not.toHaveProperty("collateral_usd");
    expect(perpsUi.applyAssessmentInputsToForm(modeAReopened.assessment)).toBe(
      true,
    );
    expect(trackedElements["perps-leverage-input"]!.value).toBe("5");
    expect(trackedElements["perps-collateral-input"]!.value).toBe("");
    expect(trackedElements["perps-entry-input"]!.value).toBe("120");
    expect(perpsUi.buildPerpsPayloadFromForm()).toEqual(modeAPayload);
    const modeARecalc = evaluatePerpsExitResilience(
      PerpsExitAssessmentRequestSchema.parse(modeAPayload),
      snapshot,
    );
    expect(modeARecalc.position.collateral_input_mode).toBe("leverage");
    expect(modeARecalc.position.current_estimated_equity_usd).toBe(20_000);
    expect(modeARecalc.stress_scenarios[0]!.stressed_estimated_equity_usd).toBe(
      15_000,
    );

    // Comparison panel must distinguish Mode B ($20k explicit collateral) from Mode A (5x leverage)
    const compSlot = trackedElements["perps-comparison-slot"]!;
    perpsUi.renderPerpsComparisonPanel(compSlot, {
      baseline: modeBOriginal,
      fresh: modeAOriginal,
      baselineLabel: "Mode B",
      freshLabel: "Mode A",
    });
    expect(compSlot.innerHTML).toContain("INPUTS DIFFER");
    perpsUi.renderPerpsComparisonPanel(compSlot, {
      baseline: modeBOriginal,
      fresh: modeBRecalc,
      baselineLabel: "Mode B Saved",
      freshLabel: "Mode B Recalc",
    });
    expect(compSlot.innerHTML).toContain("IDENTICAL POSITION INPUTS");

    // 4. default_1x round-trip: omits both leverage and collateral_usd so recalculation stays default_1x (not leverage: 1)
    const default1xId = "10101010-1111-4222-8333-000000000005";
    const default1xOriginal = {
      ...evaluatePerpsExitResilience(
        { symbol: "SOL", side: "long", notional_usd: 100_000 },
        snapshot,
      ),
      assessment_id: default1xId,
    };
    expect(default1xOriginal.position.collateral_input_mode).toBe("default_1x");

    expect((await perpsUi.saveCurrentPerpsSnapshot(default1xOriginal)).ok).toBe(
      true,
    );
    const default1xReopened = perpsUi.getBrowserPerpsRecordById(default1xId)!;
    const default1xPayload = perpsUi.buildPayloadFromAssessment(
      default1xReopened.assessment,
    );
    expect(default1xPayload).toEqual({
      symbol: "SOL",
      side: "long",
      notional_usd: 100_000,
    });
    expect(default1xPayload).not.toHaveProperty("leverage");
    expect(default1xPayload).not.toHaveProperty("collateral_usd");
    expect(default1xPayload).not.toHaveProperty("entry_price");

    expect(
      perpsUi.applyAssessmentInputsToForm(default1xReopened.assessment),
    ).toBe(true);
    expect(trackedElements["perps-leverage-input"]!.value).toBe("");
    expect(trackedElements["perps-collateral-input"]!.value).toBe("");
    expect(trackedElements["perps-entry-input"]!.value).toBe("");
    expect(perpsUi.buildPerpsPayloadFromForm()).toEqual(default1xPayload);

    const default1xRecalc = evaluatePerpsExitResilience(
      PerpsExitAssessmentRequestSchema.parse(default1xPayload),
      snapshot,
    );
    expect(default1xRecalc.position.collateral_input_mode).toBe("default_1x");
    expect(default1xRecalc.position.collateral_usd).toBe(100_000);
    expect(default1xRecalc.position.implied_leverage).toBe(1);

    // 5. Real DOM reassessment dispatch via #perps-reassess-btn preserves Mode B over HTTP POST /api/perps/assessments
    const reassessBtn = trackedElements["perps-reassess-btn"]!;
    reassessBtn.clearListeners();
    postedPayloads.length = 0;
    perpsUi.renderPerpsAssessment(modeBReopened!.assessment);
    await reassessBtn.triggerEvent("click");
    await new Promise((resolveTick) => setTimeout(resolveTick, 0));
    expect(postedPayloads).toHaveLength(1);
    expect(postedPayloads[0]).toEqual({
      symbol: "SOL",
      side: "long",
      notional_usd: 100_000,
      collateral_usd: 20_000,
      entry_price: 120,
    });

    // 6. Legacy v1.0 snapshots (missing collateral_input_mode and optional historical fields)
    //    6a. Standard v1.0 with in-range implied_leverage=5 and missing entry_price_assumed_mark -> legacy leverage fallback, no fabricated entry_price
    const legacyV10Standard = {
      assessment_kind: "PERPS_EXIT_INTELLIGENCE",
      source: "PHOENIX_PERPS_PUBLIC_REST_API",
      read_only: true,
      market: { symbol: "JUP", name: "Jupiter" },
      market_context: {
        symbol: "JUP",
        mark_price: 0.2,
        mark_price_slot: 478_289_901,
        orderbook_slot: 478_289_900,
        best_bid: 0.199,
        best_ask: 0.201,
        mid_price: 0.2,
        spread_bps: 100,
      },
      data_freshness: {
        fetched_at_utc: "2026-12-05T00:00:00.000Z",
        age_seconds: 2,
        freshness_status: "live",
        from_cache: false,
      },
      position: {
        side: "short",
        closing_action: "BUY_FROM_ASKS",
        notional_usd: 25_000,
        base_size: 125_000,
        collateral_usd: 5_000,
        implied_leverage: 5,
      },
      exit_execution_estimate: {
        coverage_pct: 100,
        sufficient_visible_depth: true,
        vwap_close_price: 0.2015,
        total_estimated_exit_friction_bps: 78.5,
        total_estimated_exit_friction_usd: 196.25,
      },
      depth_ladder: [],
      orderbook_concentration: {
        closing_side: "asks",
        visible_levels_count: 10,
        classification: "MODERATE_CONCENTRATION",
        top_1_level_share_pct: 20,
        top_3_levels_share_pct: 50,
        top_5_levels_share_pct: 70,
      },
      size_sensitivity_curve: [],
      stress_scenarios: [],
      resilience_assessment: {
        overall_liquidity_verdict: "SUFFICIENT_VISIBLE_BOOK_DEPTH",
        plain_language_summary: "Legacy v1.0",
        dimensions: [],
        main_risks: [],
      },
      disclaimers: { execution: "e", margin: "m", stress: "s" },
    };
    const legacyV10Save = await perpsUi.saveCurrentPerpsSnapshot(
      legacyV10Standard,
    );
    expect(legacyV10Save.ok).toBe(true);
    const legacyPayload = perpsUi.buildPayloadFromAssessment(legacyV10Standard);
    expect(legacyPayload).toEqual({
      symbol: "JUP",
      side: "short",
      notional_usd: 25_000,
      leverage: 5,
    });
    expect(legacyPayload).not.toHaveProperty("collateral_usd");
    expect(legacyPayload).not.toHaveProperty("entry_price");
    expect(perpsUi.applyAssessmentInputsToForm(legacyV10Standard)).toBe(true);
    expect(trackedElements["perps-leverage-input"]!.value).toBe("5");
    expect(trackedElements["perps-collateral-input"]!.value).toBe("");
    expect(trackedElements["perps-entry-input"]!.value).toBe("");

    //    6b. Legacy v1.0 over-collateralized snapshot (implied_leverage=0.5 < 1, collateral_usd=200000) -> falls back to collateral_usd
    const legacyV10OverCollat = structuredClone(legacyV10Standard);
    legacyV10OverCollat.position.notional_usd = 100_000;
    legacyV10OverCollat.position.collateral_usd = 200_000;
    legacyV10OverCollat.position.implied_leverage = 0.5;
    expect(perpsUi.buildPayloadFromAssessment(legacyV10OverCollat)).toEqual({
      symbol: "JUP",
      side: "short",
      notional_usd: 100_000,
      collateral_usd: 200_000,
    });
    expect(perpsUi.applyAssessmentInputsToForm(legacyV10OverCollat)).toBe(true);
    expect(trackedElements["perps-collateral-input"]!.value).toBe("200000");
    expect(trackedElements["perps-leverage-input"]!.value).toBe("");

    // 7. B2-A1 / B2-A2: Strict numeric rejection, numeric boundaries, entry_price_assumed_mark validation,
    //    applyAssessmentInputsToForm return accuracy, and malformed/unsupported metadata fail-closed behavior
    const malformedCases: Array<{
      label: string;
      mutate: (a: Record<string, unknown>) => void;
    }> = [
      // Unsupported/malformed collateral_input_mode
      {
        label: "unsupported mode string",
        mutate: (a) => {
          (a.position as Record<string, unknown>).collateral_input_mode =
            "cross_margin";
        },
      },
      {
        label: "null collateral_input_mode",
        mutate: (a) => {
          (a.position as Record<string, unknown>).collateral_input_mode = null;
        },
      },
      {
        label: "empty string collateral_input_mode",
        mutate: (a) => {
          (a.position as Record<string, unknown>).collateral_input_mode = "";
        },
      },
      // B2-A1 strict numeric coercion rejection (boolean, numeric string, single-element array)
      {
        label: "explicit_collateral with boolean collateral_usd: true",
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.collateral_input_mode = "explicit_collateral";
          pos.collateral_usd = true;
        },
      },
      {
        label: 'explicit_collateral with string collateral_usd: "5"',
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.collateral_input_mode = "explicit_collateral";
          pos.collateral_usd = "5";
        },
      },
      {
        label: "explicit_collateral with array collateral_usd: [5]",
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.collateral_input_mode = "explicit_collateral";
          pos.collateral_usd = [5];
        },
      },
      {
        label: "leverage mode with boolean implied_leverage: true",
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.collateral_input_mode = "leverage";
          pos.implied_leverage = true;
        },
      },
      {
        label: 'leverage mode with string implied_leverage: "5"',
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.collateral_input_mode = "leverage";
          pos.implied_leverage = "5";
        },
      },
      {
        label: "leverage mode with array implied_leverage: [5]",
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.collateral_input_mode = "leverage";
          pos.implied_leverage = [5];
        },
      },
      {
        label: "explicit entry with boolean entry_price: true",
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.entry_price_assumed_mark = false;
          pos.entry_price = true;
        },
      },
      {
        label: 'explicit entry with string entry_price: "120"',
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.entry_price_assumed_mark = false;
          pos.entry_price = "120";
        },
      },
      {
        label: "explicit entry with array entry_price: [120]",
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.entry_price_assumed_mark = false;
          pos.entry_price = [120];
        },
      },
      {
        label: "malformed notional_usd: true",
        mutate: (a) => {
          (a.position as Record<string, unknown>).notional_usd = true;
        },
      },
      {
        label: 'malformed notional_usd: "100000"',
        mutate: (a) => {
          (a.position as Record<string, unknown>).notional_usd = "100000";
        },
      },
      {
        label: "malformed notional_usd: [100000]",
        mutate: (a) => {
          (a.position as Record<string, unknown>).notional_usd = [100000];
        },
      },
      // Numeric boundary rejections
      {
        label: "explicit_collateral with zero collateral_usd",
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.collateral_input_mode = "explicit_collateral";
          pos.collateral_usd = 0;
          pos.implied_leverage = 5;
        },
      },
      {
        label: "explicit_collateral with negative collateral_usd",
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.collateral_input_mode = "explicit_collateral";
          pos.collateral_usd = -500;
          pos.implied_leverage = 5;
        },
      },
      {
        label: "explicit_collateral with NaN collateral_usd",
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.collateral_input_mode = "explicit_collateral";
          pos.collateral_usd = Number.NaN;
          pos.implied_leverage = 5;
        },
      },
      {
        label: "explicit_collateral with +Infinity collateral_usd",
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.collateral_input_mode = "explicit_collateral";
          pos.collateral_usd = Number.POSITIVE_INFINITY;
        },
      },
      {
        label: "explicit_collateral with -Infinity collateral_usd",
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.collateral_input_mode = "explicit_collateral";
          pos.collateral_usd = Number.NEGATIVE_INFINITY;
        },
      },
      {
        label: "leverage mode with negative implied_leverage",
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.collateral_input_mode = "leverage";
          pos.implied_leverage = -5;
          pos.collateral_usd = 20_000;
        },
      },
      {
        label: "leverage mode with below-1 implied_leverage (0.5x)",
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.collateral_input_mode = "leverage";
          pos.implied_leverage = 0.5;
          pos.collateral_usd = 200_000;
        },
      },
      {
        label: "leverage mode with above-100 implied_leverage (250x)",
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.collateral_input_mode = "leverage";
          pos.implied_leverage = 250;
          pos.collateral_usd = 400;
        },
      },
      {
        label: "leverage mode with +Infinity implied_leverage",
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.collateral_input_mode = "leverage";
          pos.implied_leverage = Number.POSITIVE_INFINITY;
          pos.collateral_usd = 20_000;
        },
      },
      {
        label: "leverage mode with -Infinity implied_leverage",
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.collateral_input_mode = "leverage";
          pos.implied_leverage = Number.NEGATIVE_INFINITY;
          pos.collateral_usd = 20_000;
        },
      },
      {
        label: "leverage mode with null implied_leverage",
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.collateral_input_mode = "leverage";
          pos.implied_leverage = null;
          pos.collateral_usd = 20_000;
        },
      },
      // B2-A2 entry_price_assumed_mark validation
      {
        label: "explicit entry flag with non-positive entry_price",
        mutate: (a) => {
          const pos = a.position as Record<string, unknown>;
          pos.entry_price_assumed_mark = false;
          pos.entry_price = 0;
        },
      },
      {
        label: "entry_price_assumed_mark: null",
        mutate: (a) => {
          (a.position as Record<string, unknown>).entry_price_assumed_mark =
            null;
        },
      },
      {
        label: 'entry_price_assumed_mark: "false"',
        mutate: (a) => {
          (a.position as Record<string, unknown>).entry_price_assumed_mark =
            "false";
        },
      },
      {
        label: "entry_price_assumed_mark: 0 (numeric)",
        mutate: (a) => {
          (a.position as Record<string, unknown>).entry_price_assumed_mark = 0;
        },
      },
      {
        label: "entry_price_assumed_mark: [] (array)",
        mutate: (a) => {
          (a.position as Record<string, unknown>).entry_price_assumed_mark = [];
        },
      },
      {
        label: "entry_price_assumed_mark: {} (object)",
        mutate: (a) => {
          (a.position as Record<string, unknown>).entry_price_assumed_mark = {};
        },
      },
    ];

    for (const mc of malformedCases) {
      const bad = structuredClone(modeBOriginal) as Record<string, unknown>;
      mc.mutate(bad);
      expect(perpsUi.buildPayloadFromAssessment(bad), mc.label).toBeNull();
      // Pre-seed stale form values to prove invalid restoration neutralizes controls and returns false
      trackedElements["perps-collateral-input"]!.value = "99999";
      trackedElements["perps-leverage-input"]!.value = "10";
      trackedElements["perps-entry-input"]!.value = "111";
      expect(perpsUi.applyAssessmentInputsToForm(bad), mc.label).toBe(false);
      expect(trackedElements["perps-collateral-input"]!.value, mc.label).toBe(
        "",
      );
      expect(trackedElements["perps-leverage-input"]!.value, mc.label).toBe("");
      expect(trackedElements["perps-entry-input"]!.value, mc.label).toBe("");
    }

    // B2-A2.C: Comparison panel must NEVER treat invalid vs invalid modes (or invalid entry flags) as IDENTICAL POSITION INPUTS
    const badModeForForm = structuredClone(modeBOriginal) as Record<
      string,
      unknown
    >;
    (badModeForForm.position as Record<string, unknown>).collateral_input_mode =
      "unsupported_mode";
    perpsUi.renderPerpsComparisonPanel(compSlot, {
      baseline: badModeForForm,
      fresh: structuredClone(badModeForForm),
      baselineLabel: "Invalid A",
      freshLabel: "Invalid B",
    });
    expect(compSlot.innerHTML).toContain("INPUTS DIFFER");
    expect(compSlot.innerHTML).not.toContain("IDENTICAL POSITION INPUTS");

    // Clicking Reassess Live on a snapshot with unsupported collateral metadata fails closed (0 POST calls, safe error shown)
    reassessBtn.clearListeners();
    postedPayloads.length = 0;
    const formErr = trackedElements["perps-form-error"]!;
    formErr.textContent = "";
    formErr.innerHTML = "";
    formErr.classList.add("hidden");
    perpsUi.renderPerpsAssessment(badModeForForm);
    await reassessBtn.triggerEvent("click");
    expect(postedPayloads).toHaveLength(0);
    expect(formErr.classList.contains("hidden")).toBe(false);
    expect(formErr.textContent).toContain("collateral");
    expect(formErr.innerHTML).toBe("");

    // 8. B2-A3.6: Actual openSavedPerpsAssessment() flow — reopening a saved Mode B snapshot
    //    after a different Mode A submission must NOT display a false #perps-stale-notice ("Inputs changed"),
    //    and invalid metadata during Saved-tab live reassessment must fail closed with 0 POST calls.
    const staleNoticeEl = trackedElements["perps-stale-notice"]!;
    staleNoticeEl.classList.add("hidden");
    staleNoticeEl.innerHTML = "";

    // First submit a Mode A reassessment so state.perpsLastSubmittedSignature holds Mode A (5x leverage)
    reassessBtn.clearListeners();
    postedPayloads.length = 0;
    perpsUi.renderPerpsAssessment(modeAOriginal);
    await reassessBtn.triggerEvent("click");
    await new Promise((resolveTick) => setTimeout(resolveTick, 0));
    expect(postedPayloads).toHaveLength(1);
    expect(postedPayloads[0]).toMatchObject({ leverage: 5 });

    // Now reopen the saved Mode B snapshot (explicit_collateral $20k, entry $120) via openSavedPerpsAssessment(modeBId, false)
    await perpsUi.openSavedPerpsAssessment(modeBId, false);
    expect(staleNoticeEl.classList.contains("hidden")).toBe(true);
    expect(staleNoticeEl.innerHTML).toBe("");
    expect(trackedElements["perps-collateral-input"]!.value).toBe("20000");
    expect(trackedElements["perps-leverage-input"]!.value).toBe("");
    expect(trackedElements["perps-entry-input"]!.value).toBe("120");
    expect(perpsUi.buildPerpsPayloadFromForm()).toEqual({
      symbol: "SOL",
      side: "long",
      notional_usd: 100_000,
      collateral_usd: 20_000,
      entry_price: 120,
    });

    // Saved-tab live reassessment on a record with malformed metadata fails closed (0 POST calls, global error banner shown)
    perpsUi.applyStorageModeFromServer("LOCAL_SQLITE_SNAPSHOTS");
    const badSavedId = "88888888-1111-4222-8333-444444444444";
    mockServerSavedRecords.set(badSavedId, {
      saved_id: badSavedId,
      saved_at_utc: "2027-01-01T12:30:00.000Z",
      storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
      is_saved_snapshot: true,
      assessment: badModeForForm,
    });
    const globalErrEl = trackedElements["global-error-banner"]!;
    globalErrEl.classList.add("hidden");
    globalErrEl.innerHTML = "";
    postedPayloads.length = 0;

    await perpsUi.openSavedPerpsAssessment(badSavedId, true);
    expect(postedPayloads).toHaveLength(0);
    expect(globalErrEl.classList.contains("hidden")).toBe(false);
    expect(globalErrEl.innerHTML).toContain("collateral");
  });

  it("B-04: escapes Ask and Bid title attributes in buildLiveOrderbookLadderHtml and full renderPerpsAssessment without breaking valid symbols", async () => {
    const appSource = readFileSync(
      resolve(PROJECT_ROOT, "public/app.js"),
      "utf-8",
    );
    const storageBacking = new Map<string, string>();
    let mockMarketSnapshot: Record<string, unknown> | null = null;

    const makeDummyEl = () => {
      const classes = new Set<string>();
      return {
        addEventListener: () => {},
        removeEventListener: () => {},
        setAttribute: () => {},
        getAttribute: () => null,
        classList: {
          add: (c: string) => {
            classes.add(c);
          },
          remove: (c: string) => {
            classes.delete(c);
          },
          toggle: (c: string, force?: boolean) => {
            if (force === undefined) {
              if (classes.has(c)) classes.delete(c);
              else classes.add(c);
            } else if (force) {
              classes.add(c);
            } else {
              classes.delete(c);
            }
          },
          contains: (c: string) => classes.has(c),
        },
        querySelector: () => null,
        querySelectorAll: () => [],
        style: {},
        value: "",
        textContent: "",
        innerHTML: "",
        disabled: false,
        checked: false,
      };
    };

    const trackedElements: Record<string, ReturnType<typeof makeDummyEl>> = {
      "perps-results-view": makeDummyEl(),
      "perps-market-bar": makeDummyEl(),
      "perps-market-freshness-meta": makeDummyEl(),
      "perps-comparison-slot": makeDummyEl(),
      "perps-stale-notice": makeDummyEl(),
      "nav-saved-count": makeDummyEl(),
      "perps-bar-saved-count": makeDummyEl(),
      "saved-list-count": makeDummyEl(),
    };

    const appSandbox: Record<string, unknown> = {
      EXITIQ_UI: dashboardUtils,
      __EXITIQ_SKIP_AUTO_INIT__: true,
      addEventListener: () => {},
      scrollTo: () => {},
      document: {
        getElementById: (id: string) => trackedElements[id] || makeDummyEl(),
        querySelector: () => makeDummyEl(),
        querySelectorAll: () => [],
        addEventListener: () => {},
      },
      location: { origin: "http://127.0.0.1:3000", search: "", hash: "" },
      localStorage: {
        getItem: (key: string) =>
          storageBacking.has(key) ? storageBacking.get(key)! : null,
        setItem: (key: string, val: string) => {
          storageBacking.set(key, String(val));
        },
        removeItem: (key: string) => {
          storageBacking.delete(key);
        },
      },
      fetch: async (url: string) => {
        if (url.startsWith("/api/perps/market/") && mockMarketSnapshot) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => null },
            json: async () => mockMarketSnapshot,
          };
        }
        throw new Error(`Unexpected fetch URL in B-04 test: ${url}`);
      },
      structuredClone,
      URLSearchParams,
      encodeURIComponent,
      console,
      setTimeout,
      clearTimeout,
      Intl,
      Math,
      Number,
      String,
      Array,
      Object,
      Date,
      JSON,
      Boolean,
      RegExp,
      Error,
      Promise,
      Set,
      Map,
    };
    appSandbox.window = appSandbox;
    appSandbox.globalThis = appSandbox;
    vm.runInNewContext(appSource, appSandbox);

    const perpsUi = appSandbox.EXITIQ_PERPS_UI as {
      applyStorageModeFromServer: (mode: string) => void;
      buildLiveOrderbookLadderHtml: (
        snap: unknown,
        matchingAssess?: unknown,
        maxLevels?: number,
      ) => string;
      saveCurrentPerpsSnapshot: (
        assessment: unknown,
      ) => Promise<{ ok: boolean }>;
      openSavedPerpsAssessment: (
        savedId: string,
        runLiveReassessment?: boolean,
      ) => Promise<void>;
    };

    const makeSnap = (symbol: string): PerpsMarketSnapshot => ({
      schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
      source: "PHOENIX_PERPS_PUBLIC_REST_API",
      source_base_url: "https://perp-api.phoenix.trade",
      read_only: true,
      symbol,
      market: {
        symbol,
        name: `${symbol} Perp`,
        asset_class: "crypto",
        market_status: "active",
        max_leverage: 25,
        taker_fee_bps: 3.5,
        maker_fee_bps: 0.5,
        maintenance_bps_of_initial: 5000,
        funding_interval_seconds: 3600,
        isolated_only: false,
        market_pubkey: "PhxSOLPerp111111111111111111111111111111111",
        slot: 540_000,
      },
      mark_price: 100,
      mark_price_slot: 540_001,
      orderbook_slot: 540_000,
      best_bid: 99.9,
      best_ask: 100.1,
      mid_price: 100,
      spread_bps: 20,
      bids: [
        [99.9, 1000],
        [99.5, 2000],
      ],
      asks: [
        [100.1, 1000],
        [100.5, 2000],
      ],
      total_bid_depth_usd: 298_900,
      total_ask_depth_usd: 301_100,
      bid_levels_count: 2,
      ask_levels_count: 2,
      funding: {
        available: true,
        latest_rate_pct_per_interval: "0.0012",
        annualized_rate_pct_est: "10.51",
        latest_timestamp_utc: "2026-12-16T00:00:00.000Z",
        interval_seconds: 3600,
        sample_count: 1,
        warning: null,
      },
      risk_parameters: {
        max_leverage: 25,
        initial_margin_rate_pct: 4,
        maintenance_factor_bps: 5000,
        implied_single_position_mmr_pct: 2,
        cancel_order_factor_bps: 7500,
        backstop_factor_bps: 2000,
        high_risk_factor_bps: 1000,
        taker_fee_rate: 0.00035,
        maker_fee_rate: 0.00005,
      },
      data_freshness: {
        fetched_at_utc: "2026-12-16T00:00:00.000Z",
        age_seconds: 1,
        freshness_status: "live",
        from_cache: false,
        upstream_warning: null,
        endpoints_queried: [
          "/v1/view/exchange/markets",
          "/v1/view/orderbook/SOL",
        ],
        slot_skew: 1,
        mixed_feed_freshness: false,
        slot_skew_warning: null,
      },
    });

    const extractObRowOpeningTags = (html: string): string[] =>
      html.match(/<div class="ob-row[^"]*"[^>]*>/g) || [];

    // A. Quote-breaking attribute injection payload
    const quotePayload = 'SOL" data-injected="1';
    const quoteHtml = perpsUi.buildLiveOrderbookLadderHtml(
      makeSnap(quotePayload),
      { position: { side: "long" }, exit_execution_estimate: { levels_consumed: 1 } },
      8,
    );
    const quoteRows = extractObRowOpeningTags(quoteHtml);
    expect(quoteRows).toHaveLength(4); // 2 asks + 2 bids
    for (const tag of quoteRows) {
      // Exact opening tag: class + single well-formed double-quoted title attribute, zero extra attributes
      expect(tag).toMatch(/^<div class="ob-row[^"]*" title="[^"]+">$/);
      expect(tag).toContain("SOL&quot; data-injected=&quot;1");
      expect(tag).not.toContain('data-injected="1"');
    }
    expect(quoteHtml).not.toContain(' data-injected="1"');
    expect(quoteHtml).toContain("<span>Size (SOL&quot; data-injected=&quot;1)</span>");

    // B. HTML / script-like payload
    const xssPayload =
      'SOL"><img src=x onerror=alert(1)><script>alert(1)</script>';
    const xssHtml = perpsUi.buildLiveOrderbookLadderHtml(
      makeSnap(xssPayload),
      { position: { side: "short" }, exit_execution_estimate: { levels_consumed: 1 } },
      8,
    );
    const xssRows = extractObRowOpeningTags(xssHtml);
    expect(xssRows).toHaveLength(4);
    for (const tag of xssRows) {
      expect(tag).toMatch(/^<div class="ob-row[^"]*" title="[^"]+">$/);
      expect(tag).toContain(
        "SOL&quot;&gt;&lt;img src=x onerror=alert(1)&gt;&lt;script&gt;alert(1)&lt;/script&gt;",
      );
    }
    const extractAllOpeningTags = (html: string): string[] =>
      html.match(/<[a-zA-Z][^>]*>/g) || [];
    const hasInjectedTagAttr = (html: string, attrRe: RegExp): boolean =>
      extractAllOpeningTags(html).some((tag) =>
        attrRe.test(tag.replace(/"[^"]*"/g, '""')),
      );

    expect(xssHtml).not.toContain("<img");
    expect(xssHtml).not.toContain("<script");
    expect(hasInjectedTagAttr(xssHtml, /\sonerror=/i)).toBe(false);

    // C. Special-character payload (&, ', <, >)
    const specialPayload = "A&B'C<D>";
    const specialHtml = perpsUi.buildLiveOrderbookLadderHtml(
      makeSnap(specialPayload),
      null,
      8,
    );
    const specialRows = extractObRowOpeningTags(specialHtml);
    expect(specialRows).toHaveLength(4);
    for (const tag of specialRows) {
      expect(tag).toMatch(/^<div class="ob-row[^"]*" title="[^"]+">$/);
      expect(tag).toContain("A&amp;B&#39;C&lt;D&gt;");
    }
    expect(specialHtml).toContain("<span>Size (A&amp;B&#39;C&lt;D&gt;)</span>");

    // D. Valid Phoenix market symbols regression (SOL, kBONK, BTC_PERP)
    for (const validSym of ["SOL", "kBONK", "BTC_PERP"]) {
      const validHtml = perpsUi.buildLiveOrderbookLadderHtml(
        makeSnap(validSym),
        { position: { side: "long" }, exit_execution_estimate: { levels_consumed: 1 } },
        8,
      );
      const validRows = extractObRowOpeningTags(validHtml);
      expect(validRows, validSym).toHaveLength(4);
      expect(validRows.some((t) => t.includes(`Ask `) && t.includes(` ${validSym} · Cum.`)), validSym).toBe(true);
      expect(
        validRows.some(
          (t) =>
            t.includes("Walked by hypothetical Long close · Bid ") &&
            t.includes(` ${validSym} · Cum.`),
        ),
        validSym,
      ).toBe(true);
      expect(validHtml, validSym).toContain(`<span>Size (${validSym})</span>`);
    }

    // E. Production integration: save -> reopen -> loadPerpsMarketTelemetry -> renderPerpsAssessment -> #perps-results-view
    perpsUi.applyStorageModeFromServer("BROWSER_LOCAL_STORAGE_DEMO");
    const hostileSnap = makeSnap(xssPayload);
    const hostileAssessment = {
      ...evaluatePerpsExitResilience(
        { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
        hostileSnap,
      ),
      assessment_id: "b4b4b4b4-1111-4222-8333-444444444444",
    };
    mockMarketSnapshot = hostileSnap as unknown as Record<string, unknown>;
    expect((await perpsUi.saveCurrentPerpsSnapshot(hostileAssessment)).ok).toBe(
      true,
    );
    await perpsUi.openSavedPerpsAssessment(
      "b4b4b4b4-1111-4222-8333-444444444444",
      false,
    );

    const renderedResultsHtml = trackedElements["perps-results-view"]!.innerHTML;
    const renderedMarketBarHtml = trackedElements["perps-market-bar"]!.innerHTML;
    expect(renderedResultsHtml).toContain("ob-row");
    expect(renderedResultsHtml).not.toContain("<img");
    expect(renderedResultsHtml).not.toContain("<script");
    expect(hasInjectedTagAttr(renderedResultsHtml, /\sonerror=/i)).toBe(false);
    expect(renderedResultsHtml).toContain(
      "SOL&quot;&gt;&lt;img src=x onerror=alert(1)&gt;&lt;script&gt;alert(1)&lt;/script&gt;",
    );
    expect(renderedMarketBarHtml).not.toContain("<img");
    expect(renderedMarketBarHtml).not.toContain("<script");
  });

  it("B-05: dynamically renders active Phoenix market count across loading, success, zero, failure, malformed, refresh, race, and direct overview navigation", async () => {
    const indexHtml = readFileSync(
      resolve(PROJECT_ROOT, "public/index.html"),
      "utf-8",
    );
    const appSource = readFileSync(
      resolve(PROJECT_ROOT, "public/app.js"),
      "utf-8",
    );

    // A. Static HTML checks: no hardcoded "115 Markets", truthful loading label
    expect(indexHtml).not.toContain("115 Markets");
    expect(indexHtml).toMatch(
      /<strong\s+id="overview-active-markets-count"\s+class="v2-ov-proof-val">Loading markets…<\/strong>/,
    );

    type MockFetchResp = {
      ok: boolean;
      status: number;
      headers: { get: (k: string) => string | null };
      json: () => Promise<unknown>;
    };
    const makeJsonResp = (status: number, body: unknown): MockFetchResp => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => null },
      json: async () => body,
    });

    let marketsFetchCount = 0;
    let fetchHandler: (url: string) => Promise<MockFetchResp> = async () =>
      makeJsonResp(200, { markets: [] });

    const makeDummyEl = () => {
      const classes = new Set<string>();
      return {
        addEventListener: () => {},
        removeEventListener: () => {},
        setAttribute: () => {},
        getAttribute: () => null,
        classList: {
          add: (c: string) => {
            classes.add(c);
          },
          remove: (c: string) => {
            classes.delete(c);
          },
          toggle: (c: string, force?: boolean) => {
            if (force === undefined) {
              if (classes.has(c)) classes.delete(c);
              else classes.add(c);
            } else if (force) {
              classes.add(c);
            } else {
              classes.delete(c);
            }
          },
          contains: (c: string) => classes.has(c),
        },
        querySelector: () => null,
        querySelectorAll: () => [],
        style: {},
        value: "",
        textContent: "",
        innerHTML: "",
        disabled: false,
        checked: false,
      };
    };

    const trackedElements: Record<string, ReturnType<typeof makeDummyEl>> = {
      "overview-active-markets-count": makeDummyEl(),
      "markets-count-meta": makeDummyEl(),
      "markets-table-body": makeDummyEl(),
      "perps-market-select": makeDummyEl(),
      "perps-market-bar": makeDummyEl(),
      "perps-market-freshness-meta": makeDummyEl(),
      "view-overview": makeDummyEl(),
      "view-perps": makeDummyEl(),
      "view-markets": makeDummyEl(),
    };
    trackedElements["overview-active-markets-count"]!.textContent =
      "Loading markets…";
    trackedElements["markets-count-meta"]!.textContent =
      "Loading live Phoenix markets…";

    const appSandbox: Record<string, unknown> = {
      EXITIQ_UI: dashboardUtils,
      __EXITIQ_SKIP_AUTO_INIT__: true,
      addEventListener: () => {},
      scrollTo: () => {},
      document: {
        getElementById: (id: string) => trackedElements[id] || makeDummyEl(),
        querySelector: () => makeDummyEl(),
        querySelectorAll: () => [],
        addEventListener: () => {},
      },
      location: { origin: "http://127.0.0.1:3000", search: "?view=overview", hash: "" },
      localStorage: {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      },
      fetch: async (url: string) => {
        if (url === "/api/perps/markets") {
          marketsFetchCount += 1;
        }
        return fetchHandler(url);
      },
      structuredClone,
      URLSearchParams,
      encodeURIComponent,
      console,
      setTimeout,
      clearTimeout,
      Intl,
      Math,
      Number,
      String,
      Array,
      Object,
      Date,
      JSON,
      Boolean,
      RegExp,
      Error,
      Promise,
      Set,
      Map,
    };
    appSandbox.window = appSandbox;
    appSandbox.globalThis = appSandbox;
    vm.runInNewContext(appSource, appSandbox);

    const perpsUi = appSandbox.EXITIQ_PERPS_UI as {
      loadPerpsMarkets: () => Promise<boolean>;
      renderMarketsExplorerTable: () => void;
      switchView: (viewName: string, opts?: Record<string, unknown>) => Promise<void>;
    };

    const makeMarket = (
      symbol: string,
      opts?: { assetClass?: string; status?: unknown },
    ) => ({
      symbol,
      name: `${symbol} Perp`,
      asset_class: opts?.assetClass ?? "crypto",
      ...(opts && "status" in opts
        ? { market_status: opts.status }
        : { market_status: "active" }),
      max_leverage: 25,
      taker_fee_bps: 3.5,
      funding_interval_seconds: 3600,
    });

    const overviewCountEl = trackedElements["overview-active-markets-count"]!;
    const explorerCountEl = trackedElements["markets-count-meta"]!;
    const marketSelectEl = trackedElements["perps-market-select"]!;
    const explorerBodyEl = trackedElements["markets-table-body"]!;

    // B & J. Direct Overview navigation starts loading, shows truthful loading text while pending,
    //        and repeated Overview navigation does NOT duplicate an in-flight request
    let releaseOverviewFetch!: () => void;
    const overviewFetchGate = new Promise<void>((res) => {
      releaseOverviewFetch = res;
    });
    marketsFetchCount = 0;
    fetchHandler = async (url) => {
      if (url === "/api/perps/markets") {
        await overviewFetchGate;
        return makeJsonResp(200, {
          total_markets: 999, // intentionally mismatched to prove count derives from validated active array
          markets: [makeMarket("SOL")],
          data_freshness: { freshness_status: "live" },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const nav1 = perpsUi.switchView("overview");
    // While in flight: truthful loading state
    expect(overviewCountEl.textContent).toBe("Loading markets…");
    expect(explorerCountEl.textContent).toBe("Loading live Phoenix markets…");

    // Repeated overview navigation while in-flight reuses promise (no duplicate fetch)
    const nav2 = perpsUi.switchView("overview");
    expect(marketsFetchCount).toBe(1);

    releaseOverviewFetch();
    await Promise.all([nav1, nav2]);

    // C (1 active market): ignores mismatched total_markets: 999, displays "1 Active Market"
    expect(overviewCountEl.textContent).toBe("1 Active Market");
    expect(explorerCountEl.textContent).toBe(
      "Showing 1 of 1 active live Phoenix perpetual markets (perp-api.phoenix.trade)",
    );
    expect(marketSelectEl.innerHTML).toContain('value="SOL"');

    // Navigating to overview again after load reuses cached state (0 additional fetches)
    await perpsUi.switchView("overview");
    expect(marketsFetchCount).toBe(1);

    // C (3 active markets + mixed inactive entry): counts only validated active markets
    fetchHandler = async () =>
      makeJsonResp(200, {
        total_markets: 4,
        markets: [
          makeMarket("SOL"),
          makeMarket("JUP"),
          makeMarket("NVDA", { assetClass: "equities" }),
          makeMarket("OLD_PAUSED", { status: "paused" }),
        ],
        data_freshness: { freshness_status: "live" },
      });
    expect(await perpsUi.loadPerpsMarkets()).toBe(true);
    expect(overviewCountEl.textContent).toBe("3 Active Markets");
    expect(explorerCountEl.textContent).toBe(
      "Showing 3 of 3 active live Phoenix perpetual markets (perp-api.phoenix.trade)",
    );
    expect(marketSelectEl.innerHTML).toContain('value="SOL"');
    expect(marketSelectEl.innerHTML).toContain('value="JUP"');
    expect(marketSelectEl.innerHTML).toContain('value="NVDA"');
    expect(marketSelectEl.innerHTML).not.toContain("OLD_PAUSED");
    expect(explorerBodyEl.innerHTML).toContain("NVDA");
    expect(explorerBodyEl.innerHTML).not.toContain("OLD_PAUSED");

    // D. Successful empty response (markets: []) -> "0 Active Markets" (not unavailable)
    fetchHandler = async () =>
      makeJsonResp(200, {
        total_markets: 0,
        markets: [],
        data_freshness: { freshness_status: "live" },
      });
    expect(await perpsUi.loadPerpsMarkets()).toBe(true);
    expect(overviewCountEl.textContent).toBe("0 Active Markets");
    expect(overviewCountEl.textContent).not.toContain("unavailable");
    expect(explorerCountEl.textContent).toBe(
      "Showing 0 of 0 active live Phoenix perpetual markets (perp-api.phoenix.trade)",
    );

    // E. HTTP 503 failure -> unavailable state (never false 0)
    fetchHandler = async () =>
      makeJsonResp(503, { error: "Phoenix upstream unavailable" });
    expect(await perpsUi.loadPerpsMarkets()).toBe(false);
    expect(overviewCountEl.textContent).toBe("Markets unavailable");
    expect(overviewCountEl.textContent).not.toContain("0");
    expect(explorerCountEl.textContent).toBe(
      "Active Phoenix markets unavailable (perp-api.phoenix.trade)",
    );

    // F. Network failure (fetch rejects) -> no unhandled rejection, unavailable state
    fetchHandler = async () => {
      throw new Error("ECONNREFUSED");
    };
    expect(await perpsUi.loadPerpsMarkets()).toBe(false);
    expect(overviewCountEl.textContent).toBe("Markets unavailable");
    expect(explorerCountEl.textContent).toBe(
      "Active Phoenix markets unavailable (perp-api.phoenix.trade)",
    );

    // G. Malformed responses: invalid JSON, missing markets, null markets, null/primitive/empty-symbol/invalid-status entries
    const malformedCases: Array<{
      name: string;
      responder: () => MockFetchResp;
    }> = [
      {
        name: "JSON parsing failure",
        responder: () => ({
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => {
            throw new SyntaxError("Unexpected token <");
          },
        }),
      },
      {
        name: "missing markets property",
        responder: () => makeJsonResp(200, { total_markets: 5 }),
      },
      {
        name: "null markets",
        responder: () => makeJsonResp(200, { markets: null }),
      },
      {
        name: "null entry in markets",
        responder: () => makeJsonResp(200, { markets: [makeMarket("SOL"), null] }),
      },
      {
        name: "primitive entry in markets",
        responder: () => makeJsonResp(200, { markets: ["SOL"] }),
      },
      {
        name: "empty symbol",
        responder: () => makeJsonResp(200, { markets: [makeMarket("   ")] }),
      },
      {
        name: "null market_status",
        responder: () =>
          makeJsonResp(200, {
            markets: [makeMarket("SOL", { status: null })],
          }),
      },
      {
        name: "empty string market_status",
        responder: () =>
          makeJsonResp(200, {
            markets: [makeMarket("SOL", { status: "   " })],
          }),
      },
      {
        name: "numeric market_status",
        responder: () =>
          makeJsonResp(200, {
            markets: [makeMarket("SOL", { status: 1 })],
          }),
      },
    ];

    for (const tc of malformedCases) {
      fetchHandler = async () => tc.responder();
      expect(await perpsUi.loadPerpsMarkets(), tc.name).toBe(false);
      expect(overviewCountEl.textContent, tc.name).toBe("Markets unavailable");
      expect(explorerCountEl.textContent, tc.name).toBe(
        "Active Phoenix markets unavailable (perp-api.phoenix.trade)",
      );
    }

    // H. Refresh after prior success: load 3 markets -> failing refresh clears stale count & data
    fetchHandler = async () =>
      makeJsonResp(200, {
        markets: [makeMarket("SOL"), makeMarket("JUP"), makeMarket("RAY")],
        data_freshness: { freshness_status: "live" },
      });
    expect(await perpsUi.loadPerpsMarkets()).toBe(true);
    expect(overviewCountEl.textContent).toBe("3 Active Markets");

    let releaseFailedRefresh!: () => void;
    const failedRefreshGate = new Promise<void>((res) => {
      releaseFailedRefresh = res;
    });
    fetchHandler = async () => {
      await failedRefreshGate;
      return makeJsonResp(503, { error: "Upstream refresh timeout" });
    };
    const refreshPromise = perpsUi.loadPerpsMarkets();
    // Immediately enters loading state on refresh (does not show stale "3 Active Markets")
    expect(overviewCountEl.textContent).toBe("Loading markets…");
    expect(explorerCountEl.textContent).toBe("Loading live Phoenix markets…");
    releaseFailedRefresh();
    expect(await refreshPromise).toBe(false);
    expect(overviewCountEl.textContent).toBe("Markets unavailable");
    expect(explorerCountEl.textContent).toBe(
      "Active Phoenix markets unavailable (perp-api.phoenix.trade)",
    );
    expect(explorerBodyEl.innerHTML).not.toContain("RAY");

    // I. Out-of-order requests: req 1 delayed (10 markets), req 2 faster (2 markets)
    //    Resolve req 2 first, then req 1 -> stale req 1 must NOT overwrite newer req 2 state
    let releaseReq1!: () => void;
    let releaseReq2!: () => void;
    const req1Gate = new Promise<void>((res) => {
      releaseReq1 = res;
    });
    const req2Gate = new Promise<void>((res) => {
      releaseReq2 = res;
    });
    let seqCall = 0;
    fetchHandler = async () => {
      seqCall += 1;
      if (seqCall === 1) {
        await req1Gate;
        return makeJsonResp(200, {
          markets: Array.from({ length: 10 }, (_, idx) =>
            makeMarket(`MKT${idx}`),
          ),
          data_freshness: { freshness_status: "live" },
        });
      }
      await req2Gate;
      return makeJsonResp(200, {
        markets: [makeMarket("SOL"), makeMarket("BTC")],
        data_freshness: { freshness_status: "live" },
      });
    };

    const pReq1 = perpsUi.loadPerpsMarkets();
    const pReq2 = perpsUi.loadPerpsMarkets();
    releaseReq2();
    expect(await pReq2).toBe(true);
    expect(overviewCountEl.textContent).toBe("2 Active Markets");

    releaseReq1();
    expect(await pReq1).toBe(false);
    expect(overviewCountEl.textContent).toBe("2 Active Markets");
    expect(explorerCountEl.textContent).toBe(
      "Showing 2 of 2 active live Phoenix perpetual markets (perp-api.phoenix.trade)",
    );
    expect(explorerBodyEl.innerHTML).not.toContain("MKT0");

    // Also verify obsolete req 3 (delayed success) cannot overwrite newer req 4 (fast failure)
    let releaseReq3!: () => void;
    let releaseReq4!: () => void;
    const req3Gate = new Promise<void>((res) => {
      releaseReq3 = res;
    });
    const req4Gate = new Promise<void>((res) => {
      releaseReq4 = res;
    });
    let seqCall2 = 0;
    fetchHandler = async () => {
      seqCall2 += 1;
      if (seqCall2 === 1) {
        await req3Gate;
        return makeJsonResp(200, {
          markets: [makeMarket("SOL"), makeMarket("ETH"), makeMarket("JUP")],
          data_freshness: { freshness_status: "live" },
        });
      }
      await req4Gate;
      return makeJsonResp(503, { error: "Outage" });
    };
    const pReq3 = perpsUi.loadPerpsMarkets();
    const pReq4 = perpsUi.loadPerpsMarkets();
    releaseReq4();
    expect(await pReq4).toBe(false);
    expect(overviewCountEl.textContent).toBe("Markets unavailable");

    releaseReq3();
    expect(await pReq3).toBe(false);
    expect(overviewCountEl.textContent).toBe("Markets unavailable");
  });

  it("M3-B: renders 4-component cost attribution, spline-neutral uniform 1-tick grid analysis, and illustrative single-position liquidation price truthfully across all engine states", () => {
    const indexHtml = readFileSync(
      resolve(PROJECT_ROOT, "public/index.html"),
      "utf-8",
    );
    const appSource = readFileSync(
      resolve(PROJECT_ROOT, "public/app.js"),
      "utf-8",
    );

    // Static HTML boundary & non-claim checks
    expect(indexHtml).toContain("four-component closing-cost attribution");
    expect(indexHtml).toContain("illustrative single-position liquidation price approximation");
    expect(indexHtml).not.toContain("SPLINE_CURVE_DOMINATED");
    expect(indexHtml).not.toContain("include_splines");
    expect(indexHtml).not.toContain("PhoenixSplineSchema");
    expect(indexHtml).not.toContain("115 Markets");
    expect(appSource).not.toContain("SPLINE_CURVE_DOMINATED");
    expect(appSource).not.toContain("include_splines");
    expect(appSource).not.toContain("PhoenixSplineSchema");

    // Boot real production public/app.js in an isolated VM sandbox
    const resultsViewEl = {
      innerHTML: "",
      querySelectorAll: () => [],
      querySelector: () => null,
      addEventListener: () => {},
    };
    const makeEl = () => ({
      addEventListener: () => {},
      removeEventListener: () => {},
      setAttribute: () => {},
      getAttribute: () => null,
      classList: {
        add: () => {},
        remove: () => {},
        toggle: () => {},
        contains: () => false,
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      style: {},
      value: "",
      textContent: "",
      innerHTML: "",
      disabled: false,
      dataset: {},
    });
    const elMap = new Map<string, ReturnType<typeof makeEl>>([
      ["perps-results-view", resultsViewEl as unknown as ReturnType<typeof makeEl>],
    ]);
    const uiSandbox: Record<string, unknown> = {
      __EXITIQ_SKIP_AUTO_INIT__: true,
      EXITIQ_UI: dashboardUtils,
      URLSearchParams,
      URL,
      console,
      setTimeout,
      clearTimeout,
      localStorage: {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      },
      navigator: { clipboard: { writeText: async () => {} } },
      location: {
        search: "",
        pathname: "/",
        href: "http://127.0.0.1:3000/",
        origin: "http://127.0.0.1:3000",
      },
      history: { pushState: () => {}, replaceState: () => {} },
      scrollTo: () => {},
      addEventListener: () => {},
      innerWidth: 1280,
      fetch: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({}),
      }),
      document: {
        getElementById: (id: string) => {
          let node = elMap.get(id);
          if (!node) {
            node = makeEl();
            elMap.set(id, node);
          }
          return node;
        },
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {},
        activeElement: null,
      },
    };
    uiSandbox.window = uiSandbox;
    uiSandbox.globalThis = uiSandbox;
    vm.runInNewContext(appSource, uiSandbox);

    const perpsUi = uiSandbox.EXITIQ_PERPS_UI as Record<string, unknown>;
    // Verify all existing + new M3-B exports exist on window.EXITIQ_PERPS_UI
    for (const key of [
      "perpsVerdictMeta",
      "formatPerpsCoverageStatusLabel",
      "formatPerpsCoverageKpiSub",
      "formatPerpsSpreadBpsLabel",
      "formatPerpsSpreadConditionLabel",
      "formatPerpsTakerFeeInclusionText",
      "buildPerpsPlainTextSummary",
      "buildPerpsDepthLadderRowsHtml",
      "buildPerpsSizeSensitivityRowsHtml",
      "buildPerpsStressRowsHtml",
      "formatPerpsTvStatusLineHtml",
      "buildPerpsBookBalanceHtml",
      "buildLiveOrderbookLadderHtml",
      "renderPerpsCostAttributionHtml",
      "renderUniformTickGridHtml",
      "renderPerpsIllustrativeLiquidationHtml",
      "renderOrderbookConcentrationHtml",
      "renderPerpsSizeSensitivitySvg",
      "renderPerpsComparisonPanel",
      "isValidBrowserPerpsAssessment",
      "isValidBrowserPerpsRecord",
      "readValidBrowserPerpsRecords",
      "saveCurrentPerpsSnapshot",
      "openSavedPerpsAssessment",
      "renderPerpsAssessment",
      "loadPerpsMarkets",
      "renderMarketsExplorerTable",
      "switchView",
      "buildPayloadFromAssessment",
      "applyAssessmentInputsToForm",
      "buildPerpsPayloadFromForm",
      "applyStorageModeFromServer",
      "getStorageMode",
    ]) {
      expect(typeof perpsUi[key]).toBe("function");
    }

    const renderCost = perpsUi.renderPerpsCostAttributionHtml as (
      exec: unknown,
      ctx: unknown,
    ) => string;
    const renderGrid = perpsUi.renderUniformTickGridHtml as (
      conc: unknown,
    ) => string;
    const renderConc = perpsUi.renderOrderbookConcentrationHtml as (
      conc: unknown,
    ) => string;
    const renderLiq = perpsUi.renderPerpsIllustrativeLiquidationHtml as (
      pos: unknown,
      ctx: unknown,
      opts?: unknown,
    ) => string;
    const renderFull = perpsUi.renderPerpsAssessment as (res: unknown) => void;
    const buildPlain = perpsUi.buildPerpsPlainTextSummary as (
      res: unknown,
    ) => string;
    const buildSensRows = perpsUi.buildPerpsSizeSensitivityRowsHtml as (
      curve: unknown,
      ctx: unknown,
    ) => string;

    const makeSnapshot = (
      overrides: Partial<PerpsMarketSnapshot> = {},
    ): PerpsMarketSnapshot => {
      const base: PerpsMarketSnapshot = {
        schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
        source: "PHOENIX_PERPS_PUBLIC_REST_API",
        source_base_url: "https://perp-api.phoenix.trade",
        read_only: true,
        symbol: "SOL",
        market: {
          symbol: "SOL",
          name: "Solana",
          asset_class: "crypto",
          market_status: "active",
          max_leverage: 10,
          taker_fee_bps: 3.5,
          maker_fee_bps: 0.5,
          maintenance_bps_of_initial: 5000,
          funding_interval_seconds: 3600,
          isolated_only: false,
          tick_size: 0.01,
          market_pubkey: "PhxSOLPerp111111111111111111111111111111111",
          slot: 500_000_000,
        },
        mark_price: 100,
        mark_price_slot: 500_000_001,
        orderbook_slot: 500_000_001,
        best_bid: 99.95,
        best_ask: 100.05,
        mid_price: 100,
        spread_bps: 10,
        book_integrity_status: "NORMAL",
        bids: [
          [99.95, 500],
          [99.85, 1000],
          [99.7, 2000],
        ],
        asks: [
          [100.05, 500],
          [100.15, 1000],
          [100.3, 2000],
        ],
        total_bid_depth_usd: 349_225,
        total_ask_depth_usd: 350_775,
        bid_levels_count: 3,
        ask_levels_count: 3,
        funding: {
          available: true,
          latest_rate_pct_per_interval: "0.001",
          annualized_rate_pct_est: "8.76",
          latest_timestamp_utc: "2027-01-01T00:00:00.000Z",
          interval_seconds: 3600,
          sample_count: 1,
          warning: null,
        },
        risk_parameters: {
          max_leverage: 10,
          initial_margin_rate_pct: 10,
          maintenance_factor_bps: 5000,
          implied_single_position_mmr_pct: 5,
          risk_parameters_reason: "OK",
          cancel_order_factor_bps: 7500,
          backstop_factor_bps: 2000,
          high_risk_factor_bps: 1000,
          upnl_factor_bps: 10_000,
          base_lots_decimals: 2,
          open_interest_cap_base_lots: 10_000_000,
          open_interest_cap_status: "VALID",
          leverage_tiers: [
            { max_leverage: 10, max_size_base_lots: 10_000_000 },
          ],
          taker_fee_rate: 0.00035,
          maker_fee_rate: 0.00005,
        },
        data_freshness: {
          fetched_at_utc: "2027-01-01T00:00:00.000Z",
          age_seconds: 0,
          freshness_status: "live",
          from_cache: false,
          upstream_warning: null,
          endpoints_queried: [
            "/v1/view/exchange/markets",
            "/v1/view/orderbook/SOL",
            "/v1/market/SOL/mark-price",
            "/v1/funding/SOL/rates",
          ],
        },
      };
      return {
        ...base,
        ...overrides,
        market: { ...base.market, ...(overrides.market ?? {}) },
        risk_parameters: {
          ...base.risk_parameters,
          ...(overrides.risk_parameters ?? {}),
        },
      };
    };

    // ------------------------------------------------------------------
    // 1. EXECUTION COST ATTRIBUTION UI
    // ------------------------------------------------------------------
    // 1a. Multi-level available (all 4 components + additive & effective totals)
    const multiAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 150_000, leverage: 5 },
      makeSnapshot({ mark_price: 100.1 }),
    );
    const multiCostHtml = renderCost(
      multiAssess.exit_execution_estimate,
      multiAssess.market_context,
    );
    expect(multiCostHtml).toContain('data-m3-section="cost-attribution"');
    expect(multiCostHtml).toContain("FULL POSITION ESTIMATE");
    expect(multiCostHtml).toContain("5.00 bps"); // half_spread_bps
    expect(multiCostHtml).toContain(
      `${multiAssess.exit_execution_estimate.book_walk_impact_bps!.toFixed(2)} bps`,
    ); // book_walk_impact_bps (6.66 bps for 150k / 100.1 mark)
    expect(multiCostHtml).toContain("3.50 bps"); // taker fee
    expect(multiCostHtml).toContain("+9.98 bps"); // positive mark-vs-mid basis
    expect(multiCostHtml).toContain("not order execution, routing, or a guaranteed fill");

    // 1b. Genuine zero rendering (single-level fill: book_walk = 0.00 bps, mark==mid basis = 0.00 bps)
    const singleZeroAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_000, leverage: 5 },
      makeSnapshot({ mark_price: 100 }),
    );
    expect(singleZeroAssess.exit_execution_estimate.book_walk_impact_bps).toBe(0);
    expect(singleZeroAssess.exit_execution_estimate.mark_vs_mid_basis_bps).toBe(0);
    const singleZeroHtml = renderCost(
      singleZeroAssess.exit_execution_estimate,
      singleZeroAssess.market_context,
    );
    expect(singleZeroHtml).toMatch(/data-m3-cost="book-walk"[\s\S]*?<strong>0\.00 bps<\/strong>/);
    expect(singleZeroHtml).toMatch(/data-m3-cost="mark-mid-basis"[\s\S]*?<strong>0\.00 bps<\/strong>/);

    // 1c. Unavailable / null components (crossed book) -> NEVER fabricated 0.00 bps
    const crossedAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_000, leverage: 5 },
      makeSnapshot({ bids: [[100.1, 1000]], asks: [[100.0, 1000]] }),
    );
    const crossedCostHtml = renderCost(
      crossedAssess.exit_execution_estimate,
      crossedAssess.market_context,
    );
    expect(crossedCostHtml).toMatch(/data-m3-cost="half-spread"[\s\S]*?<strong>Unavailable<\/strong>/);
    expect(crossedCostHtml).toMatch(/data-m3-cost="book-walk"[\s\S]*?<strong>Unavailable<\/strong>/);
    expect(crossedCostHtml).toMatch(/data-m3-cost="mark-mid-basis"[\s\S]*?<strong>Unavailable<\/strong>/);
    expect(crossedCostHtml).toMatch(/data-m3-cost="total-additive"[\s\S]*?<strong>Unavailable<\/strong>/);
    expect(crossedCostHtml).toMatch(/data-m3-cost="total-effective"[\s\S]*?<strong>Unavailable<\/strong>/);
    expect(crossedCostHtml).toContain("CROSSED_OR_LOCKED");

    // 1d. Partial fill disclosure + exhausted sensitivity badge
    const partialAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 500_000, leverage: 5 },
      makeSnapshot({
        bids: [
          [99.95, 1000],
          [99.5, 1000],
        ],
        asks: [[100.05, 1000]],
      }),
    );
    const partialCostHtml = renderCost(
      partialAssess.exit_execution_estimate,
      partialAssess.market_context,
    );
    expect(partialCostHtml).toContain("FILLED SLICE ONLY");
    expect(partialCostHtml).toContain("filled slice only");
    expect(partialCostHtml).toContain("unfilled tail is excluded");
    const sensRowsHtml = buildSensRows(
      partialAssess.size_sensitivity_curve,
      partialAssess.market_context,
    );
    expect(sensRowsHtml).toContain("Book exhausted · filled slice only");

    // ------------------------------------------------------------------
    // 2. LIQUIDITY-STRUCTURE (UNIFORM 1-TICK GRID) UI
    // ------------------------------------------------------------------
    // 2a. Detected (JUP-shaped 280-level fixture through real engine)
    const jupBids: [number, number][] = [
      [0.18, 1200],
      [0.17998, 850],
      [0.17995, 950],
      [0.17991, 1100],
      [0.17988, 700],
      [0.17984, 1300],
      [0.1798, 900],
      [0.17975, 1000],
    ];
    for (let i = 0; i < 136; i += 1) {
      jupBids.push([Number((0.17854 - i * 0.00001).toFixed(5)), 2211]);
    }
    for (let i = 0; i < 136; i += 1) {
      jupBids.push([Number((0.17415 - i * 0.00001).toFixed(5)), 2764]);
    }
    const jupAssess = evaluatePerpsExitResilience(
      { symbol: "JUP", side: "long", notional_usd: 10_000, leverage: 5 },
      makeSnapshot({
        symbol: "JUP",
        mark_price: 0.18005,
        market: {
          ...makeSnapshot().market,
          symbol: "JUP",
          name: "Jupiter",
          tick_size: 0.00001,
        },
        bids: jupBids,
        asks: [[0.1801, 50_000]],
      }),
    );
    const jupConcHtml = renderConc(jupAssess.orderbook_concentration);
    expect(jupConcHtml).toContain("UNIFORM 1-TICK GRID DETECTED");
    expect(jupConcHtml).toContain("98.8%");
    expect(jupConcHtml).toContain("136 levels");
    expect(jupConcHtml).toContain("cannot establish FIFO vs. spline attribution");
    expect(jupConcHtml).not.toContain("SPLINE_CURVE_DOMINATED");

    // 2b. Not detected + engine boolean governs threshold even when display rounds to 25.0%
    const borderlineAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 1_000 },
      makeSnapshot({
        bids: [
          [99.95, 1000],
          [99.9, 66.65],
          [99.89, 66.65],
          [99.88, 66.65],
          [99.87, 66.65],
          [99.86, 66.65],
        ],
      }),
    );
    expect(borderlineAssess.orderbook_concentration.uniform_tick_grid_share_pct).toBe(25);
    expect(borderlineAssess.orderbook_concentration.uniform_tick_grid_detected).toBe(false);
    const borderlineHtml = renderGrid(borderlineAssess.orderbook_concentration);
    expect(borderlineHtml).toContain("NO UNIFORM 1-TICK GRID DETECTED");
    expect(borderlineHtml).toContain("25.0%");
    expect(borderlineHtml).toContain("5 levels");

    // 2c. Missing tick size -> Unavailable (never 0% or 0 levels)
    const missingTickAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 1_000 },
      makeSnapshot({
        market: { ...makeSnapshot().market, tick_size: null },
      }),
    );
    const missingTickHtml = renderGrid(missingTickAssess.orderbook_concentration);
    expect(missingTickHtml).toContain("UNAVAILABLE (MISSING TICK SIZE)");
    expect(missingTickHtml).toMatch(/data-m3-grid-share>Unavailable</);
    expect(missingTickHtml).toMatch(/data-m3-grid-run>Unavailable</);

    // 2d. Precision unavailable -> Unavailable
    const precAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 1_000 },
      makeSnapshot({
        mark_price: 1e16,
        market: { ...makeSnapshot().market, tick_size: 0.01 },
        bids: [
          [1e16, 1],
          [1e16 - 10, 1],
        ],
        asks: [[1e16 + 10, 1]],
      }),
    );
    const precHtml = renderGrid(precAssess.orderbook_concentration);
    expect(precHtml).toContain("UNAVAILABLE (PRECISION LIMIT)");
    expect(precHtml).toMatch(/data-m3-grid-share>Unavailable</);
    expect(precHtml).toMatch(/data-m3-grid-run>Unavailable</);

    // 2e. Numeric overflow & legacy missing fields -> Unavailable (never 0)
    const overflowConcHtml = renderGrid({
      uniform_tick_grid_status: "UNAVAILABLE_NUMERIC_OVERFLOW",
      uniform_tick_grid_detected: null,
      uniform_tick_grid_share_pct: null,
      largest_uniform_run_levels: null,
    });
    expect(overflowConcHtml).toContain("UNAVAILABLE (NUMERIC OVERFLOW)");
    expect(overflowConcHtml).toMatch(/data-m3-grid-share>Unavailable</);
    expect(overflowConcHtml).toMatch(/data-m3-grid-run>Unavailable</);

    const legacyGridHtml = renderGrid({});
    expect(legacyGridHtml).toContain("NOT RECORDED (LEGACY SNAPSHOT)");
    expect(legacyGridHtml).toMatch(/data-m3-grid-share>Unavailable</);

    // ------------------------------------------------------------------
    // 3. ILLUSTRATIVE SINGLE-POSITION LIQUIDATION UI
    // ------------------------------------------------------------------
    // 3a. Mode A valid estimate (Long 5x => $84.2105 / 15.79% below current mark)
    const modeALiqHtml = renderLiq(
      singleZeroAssess.position,
      singleZeroAssess.market_context,
    );
    expect(modeALiqHtml).toContain("ILLUSTRATIVE ESTIMATE");
    expect(modeALiqHtml).toContain("$84.21");
    expect(modeALiqHtml).toContain("15.79% below current mark");
    expect(modeALiqHtml).toContain("Current Effective Leverage");
    expect(modeALiqHtml).toContain("5.00% MMR");
    expect(modeALiqHtml).toContain("NOT Phoenix&#39;s official liquidation price");
    expect(modeALiqHtml).toContain("unified cross-margin positions");

    // 3b. Mode B explicit collateral standard estimate
    const modeBStdAssess = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "short",
        notional_usd: 100_000,
        entry_price: 110,
        collateral_usd: 10_000,
      },
      makeSnapshot({ mark_price: 100 }),
    );
    const modeBStdHtml = renderLiq(
      modeBStdAssess.position,
      modeBStdAssess.market_context,
    );
    expect(modeBStdHtml).toContain("ILLUSTRATIVE ESTIMATE");
    expect(modeBStdHtml).toContain("$114.286");
    expect(modeBStdHtml).toContain("14.29% above current mark");
    expect(modeBStdHtml).toContain("Explicit Deposited USDC Collateral");

    // 3c. Mode B piecewise positive-uPnL estimate (f = 0.8 -> exact $52.00)
    const posUpnlAssess = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 100_000,
        entry_price: 50,
        collateral_usd: 1_000,
      },
      makeSnapshot({
        mark_price: 100,
        risk_parameters: {
          ...makeSnapshot().risk_parameters,
          upnl_factor_bps: 8000,
        },
      }),
    );
    const posUpnlHtml = renderLiq(
      posUpnlAssess.position,
      posUpnlAssess.market_context,
    );
    expect(posUpnlHtml).toContain("ILLUSTRATIVE ESTIMATE");
    expect(posUpnlHtml).toContain("$52.00");
    expect(posUpnlHtml).toContain("48.00% below current mark");
    expect(posUpnlHtml).toContain("positive-uPnL discounted branch");

    // 3d. NO_POSITIVE_LIQUIDATION_PRICE (default_1x Long) -> no fabricated price
    const noPosAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000 },
      makeSnapshot({ mark_price: 100 }),
    );
    const noPosHtml = renderLiq(noPosAssess.position, noPosAssess.market_context);
    expect(noPosHtml).toContain("NO POSITIVE LIQUIDATION PRICE");
    expect(noPosHtml).toContain("None (≤ $0)");
    expect(noPosHtml).toMatch(/data-m3-liq-distance>Unavailable</);

    // 3e. ALREADY_BELOW_ILLUSTRATIVE_MM -> no fabricated price
    const belowMmAssess = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 100_000,
        entry_price: 120,
        collateral_usd: 20_000,
      },
      makeSnapshot({ mark_price: 100 }),
    );
    const belowMmHtml = renderLiq(
      belowMmAssess.position,
      belowMmAssess.market_context,
    );
    expect(belowMmHtml).toContain("ALREADY AT / BELOW ILLUSTRATIVE MM");
    expect(belowMmHtml).toContain("Unavailable (Breached at t=0)");
    expect(belowMmHtml).toMatch(/data-m3-liq-distance>Unavailable</);

    // 3f. UNAVAILABLE (ABOVE_ALL_PUBLISHED_TIERS) + limit tags + malformed ESTIMATED with null price fails closed
    const aboveTiersAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      makeSnapshot({
        risk_parameters: {
          ...makeSnapshot().risk_parameters,
          open_interest_cap_base_lots: 100,
          leverage_tiers: [{ max_leverage: 10, max_size_base_lots: 100 }],
        },
      }),
    );
    const aboveTiersHtml = renderLiq(
      aboveTiersAssess.position,
      aboveTiersAssess.market_context,
    );
    expect(aboveTiersHtml).toContain("Above All Published Tiers");
    expect(aboveTiersHtml).toContain("Exceeds Market-Wide OI Cap");
    expect(aboveTiersHtml).toMatch(/data-m3-liq-price>Unavailable</);
    expect(aboveTiersHtml).toMatch(/data-m3-liq-status>UNAVAILABLE</);

    const malformedLiqHtml = renderLiq(
      {
        side: "long",
        collateral_input_mode: "leverage",
        illustrative_single_position_liquidation_price: {
          single_position_illustrative_only: true,
          status: "ESTIMATED",
          price: null,
          distance_from_mark_pct: null,
          methodology_note: '<img src=x onerror=alert(1)>',
        },
      },
      {},
    );
    expect(malformedLiqHtml).toMatch(/data-m3-liq-price>Unavailable</);
    expect(malformedLiqHtml).toMatch(/data-m3-liq-status>UNAVAILABLE</);
    expect(malformedLiqHtml).not.toContain("<img");
    expect(malformedLiqHtml).toContain("&lt;img src=x onerror=alert(1)&gt;");

    // ------------------------------------------------------------------
    // 4. FULL PRODUCTION RENDERING & PLAIN-TEXT SUMMARY INTEGRATION
    // ------------------------------------------------------------------
    renderFull(multiAssess);
    expect(resultsViewEl.innerHTML).toContain('data-m3-section="cost-attribution"');
    expect(resultsViewEl.innerHTML).toContain('data-m3-section="illustrative-liquidation"');
    // Existing M1-B headline KPI remains intact
    expect(resultsViewEl.innerHTML).toContain("Est. Cost to Close");
    expect(resultsViewEl.innerHTML).toContain(
      `${multiAssess.exit_execution_estimate.total_estimated_exit_friction_bps!.toFixed(2)} bps`,
    );

    const plainText = buildPlain(jupAssess);
    expect(plainText).toContain("Cost Attribution: Half-Spread");
    expect(plainText).toContain("Uniform 1-Tick Grid: DETECTED (98.8%, max run 136)");
    expect(plainText).toContain("Illustrative Single-Position Liq. Price:");
    expect(plainText).toContain("NOT official Phoenix cross-margin liquidation price");
  });

  // =========================================================================
  // M4-B: MARKET STATISTICS, RECENT FILLS, FRESHNESS, XSS, ASYNC & COMPAT
  // =========================================================================

  function createM4UiHarness(
    fetchImpl?: (url: string, init?: RequestInit) => Promise<unknown>,
  ) {
    const appSource = readFileSync(
      resolve(PROJECT_ROOT, "public/app.js"),
      "utf-8",
    );
    const utilsSource = readFileSync(
      resolve(PROJECT_ROOT, "public/dashboard-utils.js"),
      "utf-8",
    );
    const utilsSandbox: Record<string, unknown> = {};
    utilsSandbox.window = utilsSandbox;
    utilsSandbox.globalThis = utilsSandbox;
    vm.runInNewContext(utilsSource, utilsSandbox);

    const elMap = new Map<string, Record<string, unknown>>();
    const makeEl = (id = "") => {
      const listeners = new Map<string, Array<(ev?: unknown) => void>>();
      const classes = new Set<string>();
      const attrs = new Map<string, string>();
      const node: Record<string, unknown> = {
        id,
        value: "",
        innerHTML: "",
        textContent: "",
        disabled: false,
        title: "",
        dataset: {} as Record<string, string>,
        style: {},
        classList: {
          add: (...c: string[]) => c.forEach((x) => classes.add(x)),
          remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
          toggle: (c: string, force?: boolean) => {
            if (force === undefined) {
              if (classes.has(c)) classes.delete(c);
              else classes.add(c);
            } else if (force) {
              classes.add(c);
            } else {
              classes.delete(c);
            }
          },
          contains: (c: string) => classes.has(c),
        },
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        addEventListener: (ev: string, fn: (e?: unknown) => void) => {
          const list = listeners.get(ev) || [];
          list.push(fn);
          listeners.set(ev, list);
        },
        dispatch: async (ev: string, payload?: unknown) => {
          for (const fn of listeners.get(ev) || []) {
            await fn(payload);
          }
        },
        querySelector: () => null,
        querySelectorAll: () => [],
        scrollIntoView: () => {},
        focus: () => {},
        select: () => {},
      };
      return node;
    };

    const quickPillSol = makeEl("pill-sol");
    (quickPillSol.dataset as Record<string, string>).perpSym = "SOL";
    const quickPillJup = makeEl("pill-jup");
    (quickPillJup.dataset as Record<string, string>).perpSym = "JUP";

    const storage = new Map<string, string>();
    const uiSandbox: Record<string, unknown> = {
      EXITIQ_UI: utilsSandbox.EXITIQ_UI,
      __EXITIQ_SKIP_AUTO_INIT__: true,
      console,
      URLSearchParams,
      TextEncoder,
      structuredClone,
      setTimeout,
      clearTimeout,
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storage.set(k, String(v));
        },
        removeItem: (k: string) => {
          storage.delete(k);
        },
      },
      navigator: { clipboard: { writeText: async () => {} } },
      location: {
        search: "",
        pathname: "/",
        href: "http://127.0.0.1:3000/",
        origin: "http://127.0.0.1:3000",
      },
      history: { pushState: () => {}, replaceState: () => {} },
      scrollTo: () => {},
      addEventListener: () => {},
      innerWidth: 1280,
      fetch:
        fetchImpl ??
        (async () => ({
          ok: true,
          status: 200,
          headers: { get: () => "application/json" },
          json: async () => ({}),
        })),
      document: {
        getElementById: (id: string) => {
          let node = elMap.get(id);
          if (!node) {
            node = makeEl(id);
            if (id === "perps-results-view" || id === "perps-stale-notice") {
              let htmlBuf = "";
              Object.defineProperty(node, "innerHTML", {
                get: () => htmlBuf,
                set: (v: string) => {
                  htmlBuf = String(v);
                  // Mirror real browser innerHTML replacement: recreate dynamic child buttons
                  const dynIds =
                    id === "perps-results-view"
                      ? [
                          "perps-reassess-btn",
                          "perps-saved-reassess-btn",
                          "perps-save-btn",
                          "perps-copy-summary-btn",
                        ]
                      : ["perps-recalc-now-btn"];
                  for (const dynId of dynIds) {
                    elMap.delete(dynId);
                  }
                },
                enumerable: true,
                configurable: true,
              });
            }
            elMap.set(id, node);
          }
          return node;
        },
        querySelector: () => null,
        querySelectorAll: (sel: string) => {
          if (sel === "[data-perp-sym]") {
            return [quickPillSol, quickPillJup];
          }
          return [];
        },
        addEventListener: () => {},
        activeElement: null,
      },
    };
    uiSandbox.window = uiSandbox;
    uiSandbox.globalThis = uiSandbox;
    vm.runInNewContext(appSource, uiSandbox);

    return {
      perpsUi: uiSandbox.EXITIQ_PERPS_UI as Record<string, unknown>,
      elMap,
      storage,
      quickPillSol,
      quickPillJup,
      getEl: (id: string) => elMap.get(id)!,
    };
  }

  function makeM4Snapshot(
    overrides: Partial<PerpsMarketSnapshot> = {},
  ): PerpsMarketSnapshot {
    const base: PerpsMarketSnapshot = {
      schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
      source: "PHOENIX_PERPS_PUBLIC_REST_API",
      source_base_url: "https://perp-api.phoenix.trade",
      read_only: true,
      symbol: "SOL",
      market: {
        symbol: "SOL",
        name: "Solana",
        asset_class: "crypto",
        market_status: "active",
        max_leverage: 10,
        taker_fee_bps: 3.5,
        maker_fee_bps: 0.5,
        maintenance_bps_of_initial: 5000,
        funding_interval_seconds: 3600,
        isolated_only: false,
        tick_size: 0.01,
        market_pubkey: "PhxSOLPerp111111111111111111111111111111111",
        slot: 500_000_000,
      },
      mark_price: 100,
      mark_price_slot: 500_000_001,
      orderbook_slot: 500_000_001,
      best_bid: 99.95,
      best_ask: 100.05,
      mid_price: 100,
      spread_bps: 10,
      book_integrity_status: "NORMAL",
      bids: [
        [99.95, 500],
        [99.85, 1000],
        [99.7, 2000],
      ],
      asks: [
        [100.05, 500],
        [100.15, 1000],
        [100.3, 2000],
      ],
      total_bid_depth_usd: 349_225,
      total_ask_depth_usd: 350_775,
      bid_levels_count: 3,
      ask_levels_count: 3,
      funding: {
        available: true,
        latest_rate_pct_per_interval: "0.001",
        annualized_rate_pct_est: "8.76",
        latest_timestamp_utc: "2027-01-01T00:00:00.000Z",
        interval_seconds: 3600,
        sample_count: 1,
        warning: null,
      },
      market_stats: {
        available: true,
        status: "available",
        freshness_status: "live",
        from_cache: false,
        fetched_at_utc: "2027-01-01T00:00:00.000Z",
        stats_timestamp_ms: 1798761600000,
        stats_timestamp_utc: "2027-01-01T00:00:00.000Z",
        upstream_symbol: "SOL",
        mark_price: 100.25,
        oracle_price: 100.12,
        prev_day_mark_price: 97.5,
        open_interest_base: 12_500,
        open_interest_usd: 1_250_000,
        day_volume_base: 85_000,
        day_volume_usd: 8_500_000,
        current_funding_rate: 0.0000125,
        eight_hour_funding_rate: 0.0001,
        annualized_funding_rate: 0.1095,
        circulating_supply: null,
        market_cap: null,
        warning: null,
      },
      recent_fills: {
        available: true,
        status: "available",
        freshness_status: "live",
        from_cache: false,
        fetched_at_utc: "2027-01-01T00:00:00.000Z",
        sample_limit: 200,
        has_more: true,
        raw_fills_count: 42,
        discarded_rows_count: 1,
        mixed_direction_tx_count: 0,
        direction_inference_status: "EMPIRICAL_OPPOSITE_SIGN_INFERENCE",
        signed_direction_convention_observed: "BOTH_SIGNS_OBSERVED",
        sign_convention_note:
          "Empirical opposite-sign inference observed in sample; Phoenix OpenAPI does not formally guarantee baseQty/quoteQty sign conventions.",
        window_start_utc: "2026-12-31T23:40:00.000Z",
        window_end_utc: "2027-01-01T00:00:00.000Z",
        window_span_seconds: 1200,
        market_order_count: 14,
        taker_sell_order_count: 8,
        taker_buy_order_count: 6,
        median_market_order_usd: 4_500,
        max_market_order_usd: 25_000,
        total_market_order_volume_usd: 120_000,
        multi_level_sweep_count: 3,
        max_observed_intra_tx_sweep_bps: 14.25,
        uncross_crank_fills_count: 5,
        uncross_crank_volume_usd: 18_500,
        liquidation_fills_count: 2,
        liquidation_volume_usd: 9_200,
        other_instruction_fills_count: 1,
        top_recent_sweeps: [
          {
            transaction_signature:
              "5xAbCdEfGhIjKlMnOpQrStUvWxYz1234567890abcdEFGH",
            taker_side: "taker_sell",
            notional_usd: 25_000,
            base_size: 250,
            vwap_price: 99.86,
            touch_price: 99.95,
            fill_count: 4,
            distinct_price_levels: 3,
            intra_tx_sweep_bps: 9.01,
            timestamp_utc: "2027-01-01T00:00:00.000Z",
          },
        ],
        disclosure:
          "Observed historical fills from a bounded latest-200 Phoenix REST sample — not complete trading history and not a liquidity prediction.",
        warning: null,
      },
      risk_parameters: {
        max_leverage: 10,
        initial_margin_rate_pct: 10,
        maintenance_factor_bps: 5000,
        implied_single_position_mmr_pct: 5,
        risk_parameters_reason: "OK",
        cancel_order_factor_bps: 7500,
        backstop_factor_bps: 2000,
        high_risk_factor_bps: 1000,
        upnl_factor_bps: 10_000,
        base_lots_decimals: 2,
        open_interest_cap_base_lots: 10_000_000,
        open_interest_cap_status: "VALID",
        leverage_tiers: [
          { max_leverage: 10, max_size_base_lots: 5_000_000 },
          { max_leverage: 5, max_size_base_lots: 10_000_000 },
        ],
        taker_fee_rate: 0.00035,
        maker_fee_rate: 0.00005,
      },
      data_freshness: {
        fetched_at_utc: "2027-01-01T00:00:00.000Z",
        age_seconds: 2,
        freshness_status: "live",
        from_cache: false,
        endpoints_queried: [
          "GET /v1/view/exchange/markets",
          "GET /v1/view/orderbook/SOL",
          "GET /v1/market/SOL/mark-price",
          "GET /v1/funding/SOL/rates",
          "GET /v1/market/SOL/stats/latest",
          "GET /v1/trades/SOL/fills?limit=200",
        ],
        upstream_warning: null,
        slot_skew: 0,
        mixed_feed_freshness: false,
        slot_skew_warning: null,
      },
    };
    return { ...base, ...overrides };
  }

  it("M4-B: renders complete market statistics, missing/null values, and invalid numerics safely without fabricated zeros or lot scaling", async () => {
    const snap = makeM4Snapshot();
    const assessment = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      snap,
    );

    const { perpsUi, getEl } = createM4UiHarness(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => snap,
    }));

    // Load matching snapshot into live state, then render full assessment DOM
    const loadTelemetry = perpsUi.loadPerpsMarketTelemetry as (
      symbol: string,
    ) => Promise<unknown>;
    const renderFull = perpsUi.renderPerpsAssessment as (res: unknown) => void;
    const renderStats = perpsUi.renderPerpsMarketStatsHtml as (
      msc: unknown,
      sms?: unknown,
      ctx?: unknown,
    ) => string;

    await loadTelemetry("SOL");
    renderFull(assessment);

    const resultsHtml = String(getEl("perps-results-view").innerHTML);
    const barHtml = String(getEl("perps-market-bar").innerHTML);

    // Telemetry strip shows optional stats cleanly
    expect(barHtml).toContain("data-m4-telemetry-stats");
    expect(barHtml).toContain("$100.120");
    expect(barHtml).toContain("12,500 SOL");
    expect(barHtml).toContain("$8.50M");

    // Full assessment DOM displays all 9 required Market Statistics fields + human-unit OI (NOT scaled by base_lots_decimals=2!)
    expect(resultsHtml).toContain('data-m4-section="market-stats"');
    expect(resultsHtml).toContain("Optional Phoenix Market Statistics");
    expect(resultsHtml).toContain("Separate from core order-book exit calculations");
    expect(resultsHtml).toMatch(/data-m4-stat="mark-price"[^>]*>\$100\.250</);
    expect(resultsHtml).toMatch(/data-m4-stat="oracle-price"[^>]*>\$100\.120</);
    expect(resultsHtml).toMatch(/data-m4-stat="prev-day-mark-price"[^>]*>\$97\.500</);
    expect(resultsHtml).toMatch(/data-m4-stat="open-interest-base"[^>]*>12,500 SOL</);
    expect(resultsHtml).not.toContain("125 SOL");
    expect(resultsHtml).toMatch(/data-m4-stat="day-volume-usd"[^>]*>\$8\.50M</);
    expect(resultsHtml).toMatch(/data-m4-stat="day-volume-base"[^>]*>85,000 SOL</);
    expect(resultsHtml).toMatch(/data-m4-stat="current-funding-rate"[^>]*>\+0\.0013%</);
    expect(resultsHtml).toMatch(/data-m4-stat="eight-hour-funding-rate"[^>]*>\+0\.0100%</);
    expect(resultsHtml).toMatch(/data-m4-stat="annualized-funding-rate"[^>]*>\+10\.95%</);
    // Position-relative ratios and market-wide OI scope note
    expect(resultsHtml).toContain("data-m4-stats-context");
    expect(resultsHtml).toContain("data-m4-oi-scope-note");
    expect(resultsHtml).toContain("market-wide");

    // Missing & null statistics render "Unavailable" (NEVER fabricated zeros)
    const nullStatsHtml = renderStats(
      {
        available: true,
        status: "available",
        freshness_status: "live",
        fetched_at_utc: "2027-01-01T00:00:00.000Z",
        stats_timestamp_utc: null,
        oracle_price: null,
        open_interest_base: null,
        open_interest_usd: null,
        day_volume_base: null,
        day_volume_usd: null,
        position_pct_of_open_interest: null,
        position_pct_of_day_volume: null,
        current_market_oi_utilization_pct: null,
        remaining_market_oi_headroom_base: null,
        remaining_market_oi_headroom_usd: null,
        oi_headroom_scope_note: "Market-wide OI cap note.",
        warning: null,
      },
      {
        available: true,
        status: "available",
        freshness_status: "live",
        from_cache: false,
        mark_price: null,
        oracle_price: null,
        prev_day_mark_price: null,
        open_interest_base: null,
        open_interest_usd: null,
        day_volume_base: null,
        day_volume_usd: null,
        current_funding_rate: null,
        eight_hour_funding_rate: null,
        annualized_funding_rate: null,
        warning: null,
      },
      { symbol: "SOL", mark_price: null },
    );
    for (const key of [
      "mark-price",
      "oracle-price",
      "prev-day-mark-price",
      "open-interest-base",
      "day-volume-usd",
      "day-volume-base",
      "current-funding-rate",
      "eight-hour-funding-rate",
      "annualized-funding-rate",
      "position-pct-oi",
      "position-pct-day-volume",
      "market-oi-headroom",
    ]) {
      expect(nullStatsHtml).toMatch(
        new RegExp(`data-m4-stat="${key}"[^>]*>Unavailable<`),
      );
    }

    // Invalid numeric values (NaN, Infinity, -Infinity, negative, string coercion, boolean coercion) -> Unavailable
    const invalidNumericHtml = renderStats(
      {
        available: true,
        status: "available",
        freshness_status: "live",
        fetched_at_utc: "2027-01-01T00:00:00.000Z",
        stats_timestamp_utc: null,
        oracle_price: Number.NaN,
        open_interest_base: -500,
        open_interest_usd: Number.POSITIVE_INFINITY,
        day_volume_base: "85000",
        day_volume_usd: true,
        position_pct_of_open_interest: Number.NEGATIVE_INFINITY,
        position_pct_of_day_volume: [12],
        current_market_oi_utilization_pct: -1,
        remaining_market_oi_headroom_base: Number.NaN,
        remaining_market_oi_headroom_usd: null,
        oi_headroom_scope_note: "",
        warning: null,
      },
      {
        available: true,
        status: "available",
        freshness_status: "live",
        from_cache: false,
        mark_price: 0,
        prev_day_mark_price: -10,
        current_funding_rate: Number.NaN,
        eight_hour_funding_rate: Number.POSITIVE_INFINITY,
        annualized_funding_rate: "0.10",
        warning: null,
      },
      { symbol: "SOL", mark_price: 0 },
    );
    for (const key of [
      "mark-price",
      "oracle-price",
      "prev-day-mark-price",
      "open-interest-base",
      "day-volume-usd",
      "day-volume-base",
      "current-funding-rate",
      "eight-hour-funding-rate",
      "annualized-funding-rate",
    ]) {
      expect(invalidNumericHtml).toMatch(
        new RegExp(`data-m4-stat="${key}"[^>]*>Unavailable<`),
      );
    }
    expect(invalidNumericHtml).not.toContain("NaN");
    expect(invalidNumericHtml).not.toContain("Infinity");
  });

  it("M4-B: renders recent-fills summary, instruction segregation, empirical disclosure, bounded sweeps, and unavailable/unknown direction inference", () => {
    const snap = makeM4Snapshot();
    const assessment = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      snap,
    );

    const { perpsUi, getEl } = createM4UiHarness();
    const renderFull = perpsUi.renderPerpsAssessment as (res: unknown) => void;
    const renderFills = perpsUi.renderPerpsRecentFillsHtml as (
      rfc: unknown,
      srf?: unknown,
      ctx?: unknown,
    ) => string;

    renderFull(assessment);
    const html = String(getEl("perps-results-view").innerHTML);

    // Observed vs prediction framing, instruction segregation & empirical disclosure
    expect(html).toContain('data-m4-section="recent-fills"');
    expect(html).toContain("OBSERVED ACTIVITY · NOT A PREDICTION");
    expect(html).toContain("EMPIRICAL DIRECTION INFERENCE (UNVERIFIED)");
    expect(html).toContain("Phoenix OpenAPI does not formally guarantee");
    expect(html).toContain("data-m4-instruction-segregation");
    expect(html).toMatch(/data-m4-fill="seg-market-order"[^>]*>14</);
    expect(html).toMatch(/data-m4-fill="seg-uncross-crank"[^>]*>5</);
    expect(html).toMatch(/data-m4-fill="seg-liquidation"[^>]*>2</);
    expect(html).toMatch(/data-m4-fill="seg-other-instruction"[^>]*>1</);
    expect(html).toMatch(/data-m4-fill="closing-direction-orders"[^>]*>8</);
    expect(html).toMatch(/data-m4-fill="opposite-direction-orders"[^>]*>6</);
    expect(html).toMatch(/data-m4-fill="max-sweep-bps"[^>]*>14\.25 bps</);
    expect(html).toContain("Taker Sell (Empirical)");
    expect(html).toContain("Bounded latest 200 fills sample (more older fills exist");
    expect(html).toContain("Raw fill arrays are intentionally excluded");

    // Bounded top-5 sweeps cap & raw_fills never rendered
    const sevenSweeps = Array.from({ length: 7 }, (_, idx) => ({
      transaction_signature: `Sig${idx}111111111111111111111111111111111111`,
      taker_side: "taker_sell",
      notional_usd: 10_000 + idx * 1000,
      base_size: 100 + idx,
      vwap_price: 99.9,
      touch_price: 99.95,
      fill_count: 2,
      distinct_price_levels: 2,
      intra_tx_sweep_bps: 5.0,
      timestamp_utc: "2027-01-01T00:00:00.000Z",
    }));
    const cappedHtml = renderFills(
      {
        ...assessment.recent_fills_context,
        top_recent_sweeps: sevenSweeps,
        raw_fills: [{ secret_raw_fill_marker: "MUST_NEVER_RENDER" }],
      },
      null,
      assessment.market_context,
    );
    const sweepRowMatches = cappedHtml.match(/data-m4-sweep-row/g) || [];
    expect(sweepRowMatches.length).toBe(5);
    expect(cappedHtml).not.toContain("MUST_NEVER_RENDER");

    // Unknown / unavailable direction inference -> Unavailable (Unknown), NEVER 0 or fabricated direction
    const unverifiedSnap = makeM4Snapshot({
      recent_fills: {
        ...snap.recent_fills!,
        direction_inference_status: "UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION",
        signed_direction_convention_observed:
          "POSITIVE_ONLY_UNVERIFIED_SIGN_CONVENTION",
        sign_convention_note:
          "Only positive baseQty values observed; taker direction cannot be inferred.",
        taker_sell_order_count: null,
        taker_buy_order_count: null,
        max_observed_intra_tx_sweep_bps: null,
        top_recent_sweeps: [
          {
            ...snap.recent_fills!.top_recent_sweeps[0]!,
            taker_side: "unknown",
            touch_price: null,
            intra_tx_sweep_bps: null,
          },
        ],
      },
    });
    const unverifiedAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      unverifiedSnap,
    );
    renderFull(unverifiedAssess);
    const unverifiedHtml = String(getEl("perps-results-view").innerHTML);
    expect(unverifiedHtml).toContain(
      "DIRECTION UNAVAILABLE (UNVERIFIED SIGN CONVENTION)",
    );
    expect(unverifiedHtml).toMatch(
      /data-m4-fill="closing-direction-orders"[^>]*>Unavailable \(Unknown\)</,
    );
    expect(unverifiedHtml).toMatch(
      /data-m4-fill="opposite-direction-orders"[^>]*>Unavailable \(Unknown\)</,
    );
    expect(unverifiedHtml).toMatch(
      /data-m4-fill="max-sweep-bps"[^>]*>Unavailable</,
    );
    expect(unverifiedHtml).not.toContain("Taker Sell (Empirical)");
    expect(unverifiedHtml).not.toContain("Taker Buy (Empirical)");

    // Empty fills state renders explicit empty notice (never claims zero all-time activity)
    const emptyHtml = renderFills(
      {
        ...assessment.recent_fills_context,
        available: true,
        status: "empty",
        raw_fills_count: 0,
        discarded_rows_count: 0,
        market_order_count: 0,
        direction_inference_status: "NONE",
        signed_direction_convention_observed: "NONE",
        closing_direction_order_count: null,
        opposite_direction_order_count: null,
        max_observed_intra_tx_sweep_bps: null,
        top_recent_sweeps: [],
      },
      null,
      assessment.market_context,
    );
    expect(emptyHtml).toContain("data-m4-fills-empty");
    expect(emptyHtml).toContain("does not imply zero all-time market activity");
    expect(emptyHtml).toContain("NO DIRECTIONAL MARKET ORDERS");
  });

  it("M4-B: distinguishes live, cached, stale, and unavailable freshness states, shows stale warnings, and isolates optional-feed failures from core assessment", () => {
    const { perpsUi, getEl } = createM4UiHarness();
    const renderFull = perpsUi.renderPerpsAssessment as (res: unknown) => void;
    const renderTelemetry = perpsUi.renderPerpsTelemetryBar as (
      snap: unknown,
    ) => void;
    const feedBadge = perpsUi.formatPerpsFeedFreshnessBadgeHtml as (
      feed: unknown,
      fallbackFromCache?: boolean | null,
    ) => string;

    // 1. Direct live vs cached vs stale vs unavailable badge differentiation
    expect(
      feedBadge({
        available: true,
        status: "available",
        freshness_status: "live",
        from_cache: false,
      }),
    ).toContain('data-freshness-state="live">LIVE<');
    expect(
      feedBadge({
        available: true,
        status: "available",
        freshness_status: "live",
        from_cache: true,
      }),
    ).toContain('data-freshness-state="cached">CACHED<');
    const staleBadge = feedBadge({
      available: true,
      status: "available",
      freshness_status: "stale",
      from_cache: true,
    });
    expect(staleBadge).toContain('data-freshness-state="stale">STALE CACHE<');
    expect(staleBadge).not.toContain(">LIVE<");
    expect(
      feedBadge({
        available: false,
        status: "unavailable",
        freshness_status: "unavailable",
        from_cache: false,
      }),
    ).toContain('data-freshness-state="unavailable">UNAVAILABLE<');

    // 2. Stale snapshot + stale optional feeds -> explicit warnings, NEVER labeled LIVE
    const staleSnap = makeM4Snapshot({
      market_stats: {
        ...makeM4Snapshot().market_stats!,
        freshness_status: "stale",
        from_cache: true,
        warning: "Serving stale cached Phoenix market stats (upstream 504).",
      },
      recent_fills: {
        ...makeM4Snapshot().recent_fills!,
        freshness_status: "stale",
        from_cache: true,
        warning: "Serving stale cached Phoenix recent fills (upstream timeout).",
      },
      data_freshness: {
        ...makeM4Snapshot().data_freshness,
        freshness_status: "stale",
        from_cache: true,
        upstream_warning: "Core book refresh timed out; serving stale cache.",
        slot_skew: 12,
        slot_skew_warning: "Orderbook and mark-price slots differ by 12 slots.",
      },
    });
    renderTelemetry(staleSnap);
    const staleMetaHtml = String(getEl("perps-market-freshness-meta").innerHTML);
    expect(staleMetaHtml).toContain('data-freshness-state="stale"');
    expect(staleMetaHtml).toContain("STALE CACHE");
    expect(staleMetaHtml).not.toContain(">LIVE");

    const staleAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      staleSnap,
    );
    renderFull(staleAssess);
    const staleResHtml = String(getEl("perps-results-view").innerHTML);
    expect(staleResHtml).toContain("data-m4-assessment-warning");
    expect(staleResHtml).toContain("Core book refresh timed out");
    expect(staleResHtml).toContain("Orderbook and mark-price slots differ by 12 slots.");
    expect(staleResHtml).toContain("data-m4-stats-warning");
    expect(staleResHtml).toContain("Serving stale cached Phoenix market stats");
    expect(staleResHtml).toContain("data-m4-fills-warning");
    expect(staleResHtml).toContain("Serving stale cached Phoenix recent fills");
    expect(staleResHtml).not.toContain('data-freshness-state="live"');

    // 3. Cached live (from_cache: true, freshness_status: "live") shows CACHED badge
    const cachedSnap = makeM4Snapshot({
      data_freshness: {
        ...makeM4Snapshot().data_freshness,
        freshness_status: "live",
        from_cache: true,
        age_seconds: 3,
      },
    });
    renderTelemetry(cachedSnap);
    expect(String(getEl("perps-market-freshness-meta").innerHTML)).toContain(
      'data-freshness-state="cached">CACHED · 3s ago<',
    );

    // 4. Optional-feed failure without core assessment failure
    const degradedOptSnap = makeM4Snapshot({
      market_stats: {
        ...makeM4Snapshot().market_stats!,
        available: false,
        status: "unavailable",
        freshness_status: "unavailable",
        oracle_price: null,
        open_interest_base: null,
        open_interest_usd: null,
        day_volume_base: null,
        day_volume_usd: null,
        warning: "Phoenix stats endpoint returned HTTP 503.",
      },
      recent_fills: {
        ...makeM4Snapshot().recent_fills!,
        available: false,
        status: "unavailable",
        freshness_status: "unavailable",
        raw_fills_count: 0,
        market_order_count: 0,
        taker_sell_order_count: null,
        taker_buy_order_count: null,
        median_market_order_usd: null,
        max_market_order_usd: null,
        total_market_order_volume_usd: null,
        max_observed_intra_tx_sweep_bps: null,
        top_recent_sweeps: [],
        warning: "Phoenix fills endpoint timed out after 5000ms.",
      },
    });
    const degradedAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      degradedOptSnap,
    );
    renderFull(degradedAssess);
    const degradedHtml = String(getEl("perps-results-view").innerHTML);
    // Core assessment remains healthy and complete
    expect(degradedHtml).toContain("Est. Cost to Close");
    expect(degradedHtml).toContain('data-m3-section="cost-attribution"');
    expect(degradedHtml).toContain(
      `${degradedAssess.exit_execution_estimate.total_estimated_exit_friction_bps!.toFixed(2)} bps`,
    );
    // Optional panels explicitly show UNAVAILABLE with zero misleading LIVE badges
    expect(degradedHtml).toContain("data-m4-stats-unavailable");
    expect(degradedHtml).toContain("Phoenix stats endpoint returned HTTP 503.");
    expect(degradedHtml).toContain("data-m4-fills-unavailable");
    expect(degradedHtml).toContain("Phoenix fills endpoint timed out after 5000ms.");
    expect(degradedHtml).toContain(
      'data-m4-stats-freshness><span class="badge badge-unavailable" data-freshness-state="unavailable">UNAVAILABLE</span>',
    );
    expect(degradedHtml).toContain(
      'data-m4-fills-freshness><span class="badge badge-unavailable" data-freshness-state="unavailable">UNAVAILABLE</span>',
    );
  });

  it("M4-B: escapes hostile backend-derived strings across all M4 assessment, telemetry, and Market Explorer DOM sinks", async () => {
    const xssImg = `<img src=x onerror=alert(1)>`;
    const xssAttr = `" onclick="alert(2)`;
    const xssScript = `<script>alert(3)</script>`;

    const hostileSnap = makeM4Snapshot({
      market_stats: {
        ...makeM4Snapshot().market_stats!,
        freshness_status: "stale",
        from_cache: true,
        stats_timestamp_utc: `2027-01-01 ${xssScript}`,
        upstream_symbol: `SOL${xssAttr}`,
        warning: `Stats warning ${xssImg}`,
      },
      recent_fills: {
        ...makeM4Snapshot().recent_fills!,
        freshness_status: "stale",
        from_cache: true,
        sign_convention_note: `Sign note ${xssImg}`,
        disclosure: `Disclosure ${xssScript}`,
        warning: `Fills warning ${xssAttr}`,
        top_recent_sweeps: [
          {
            ...makeM4Snapshot().recent_fills!.top_recent_sweeps[0]!,
            transaction_signature: `tx${xssAttr}${xssImg}`,
          },
        ],
      },
      data_freshness: {
        ...makeM4Snapshot().data_freshness,
        upstream_warning: `Core warning ${xssImg}`,
        slot_skew_warning: `Skew warning ${xssScript}`,
      },
    });
    const hostileAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      hostileSnap,
    );
    if (hostileAssess.market_stats_context) {
      hostileAssess.market_stats_context.oi_headroom_scope_note = `Scope ${xssImg} ${xssAttr}`;
    }

    const { perpsUi, getEl } = createM4UiHarness(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => hostileSnap,
    }));
    const renderTelemetry = perpsUi.renderPerpsTelemetryBar as (
      snap: unknown,
    ) => void;
    const renderFull = perpsUi.renderPerpsAssessment as (res: unknown) => void;
    const inspectMarket = perpsUi.inspectExplorerMarket as (
      sym: string,
    ) => Promise<void>;

    renderTelemetry(hostileSnap);
    renderFull(hostileAssess);
    await inspectMarket("SOL");

    for (const id of [
      "perps-market-bar",
      "perps-results-view",
      "markets-inspector-body",
    ]) {
      const rendered = String(getEl(id).innerHTML);
      expect(rendered).not.toContain("<img ");
      expect(rendered).not.toContain("<script>");
      // Inspect every rendered HTML tag after stripping safely double-quoted
      // attribute values (whose internal quotes are &quot;-escaped) and verify
      // zero unescaped inline event-handler attributes exist on any tag.
      const tags = rendered.match(/<[^>]+>/g) || [];
      for (const tag of tags) {
        const tagWithoutQuotedValues = tag.replace(/"[^"]*"/g, '""');
        expect(tagWithoutQuotedValues).not.toMatch(/\son[a-z]+\s*=/i);
      }
    }
    const resultsHtml = String(getEl("perps-results-view").innerHTML);
    expect(resultsHtml).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(resultsHtml).toContain("&lt;script&gt;alert(3)&lt;/script&gt;");
    expect(resultsHtml).toContain("&quot; onclick=&quot;alert(2)");
  });

  it("M4-B: prevents older out-of-order async responses from overwriting newer UI state on symbol changes and avoids duplicate pill requests", async () => {
    const solSnap = makeM4Snapshot({ symbol: "SOL", mark_price: 100 });
    const jupSnap = makeM4Snapshot({
      symbol: "JUP",
      mark_price: 0.75,
      market: {
        ...makeM4Snapshot().market,
        symbol: "JUP",
        name: "Jupiter",
      },
      market_stats: {
        ...makeM4Snapshot().market_stats!,
        upstream_symbol: "JUP",
        oracle_price: 0.752,
        open_interest_base: 5_000_000,
      },
    });
    const solAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      solSnap,
    );
    const jupAssess = evaluatePerpsExitResilience(
      { symbol: "JUP", side: "long", notional_usd: 100_000, leverage: 5 },
      jupSnap,
    );

    const deferreds: Record<string, Array<(val: unknown) => void>> = {};
    const fetchedUrls: string[] = [];
    const { perpsUi, getEl, quickPillSol } = createM4UiHarness(
      (url: string, init?: RequestInit) => {
        fetchedUrls.push(url);
        let key = url;
        if (url === "/api/perps/assessments" && init?.body) {
          const parsed = JSON.parse(String(init.body)) as { symbol: string };
          key = `POST:${parsed.symbol}`;
        }
        return new Promise((resolveFn) => {
          const arr = deferreds[key] || [];
          arr.push(resolveFn);
          deferreds[key] = arr;
        });
      },
    );

    const jsonResp = (body: unknown) => ({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => body,
    });

    const loadTelemetry = perpsUi.loadPerpsMarketTelemetry as (
      sym: string,
    ) => Promise<unknown>;
    const submitAssessment = perpsUi.submitPerpsAssessment as (
      payload: unknown,
    ) => Promise<unknown>;
    const inspectMarket = perpsUi.inspectExplorerMarket as (
      sym: string,
    ) => Promise<void>;

    // 1. Out-of-order telemetry fetch: SOL started first (slow), JUP started second (fast)
    const pSolTel = loadTelemetry("SOL");
    const pJupTel = loadTelemetry("JUP");
    // Resolve JUP first, then stale SOL second
    deferreds["/api/perps/market/JUP"]!.shift()!(jsonResp(jupSnap));
    const jupTelRes = await pJupTel;
    expect(jupTelRes).not.toBeNull();
    expect(String(getEl("perps-market-bar").innerHTML)).toContain(
      "Live Mark Price · JUP",
    );

    deferreds["/api/perps/market/SOL"]!.shift()!(jsonResp(solSnap));
    const solTelRes = await pSolTel;
    expect(solTelRes).toBeNull();
    expect(String(getEl("perps-market-bar").innerHTML)).toContain(
      "Live Mark Price · JUP",
    );
    expect(String(getEl("perps-market-bar").innerHTML)).not.toContain(
      "Live Mark Price · SOL",
    );

    // 2. Out-of-order assessment POST: SOL started first (slow), JUP started second (fast)
    const pSolAssess = submitAssessment({
      symbol: "SOL",
      side: "long",
      notional_usd: 100_000,
      leverage: 5,
    });
    const pJupAssess = submitAssessment({
      symbol: "JUP",
      side: "long",
      notional_usd: 100_000,
      leverage: 5,
    });
    deferreds["POST:JUP"]!.shift()!(jsonResp(jupAssess));
    const jupAssessRes = await pJupAssess;
    expect(jupAssessRes).not.toBeNull();
    expect(String(getEl("perps-results-view").innerHTML)).toContain(
      "JUP Perpetual",
    );

    deferreds["POST:SOL"]!.shift()!(jsonResp(solAssess));
    const solAssessRes = await pSolAssess;
    expect(solAssessRes).toBeNull();
    expect(String(getEl("perps-results-view").innerHTML)).toContain(
      "JUP Perpetual",
    );
    expect(String(getEl("perps-results-view").innerHTML)).not.toContain(
      "SOL Perpetual",
    );

    // 3. Out-of-order Market Explorer inspection: SOL slow, JUP fast
    const pSolInsp = inspectMarket("SOL");
    const pJupInsp = inspectMarket("JUP");
    deferreds["/api/perps/market/JUP"]!.shift()!(jsonResp(jupSnap));
    await pJupInsp;
    expect(String(getEl("markets-inspector-body").innerHTML)).toContain(
      "JUP · $0.7500",
    );
    deferreds["/api/perps/market/SOL"]!.shift()!(jsonResp(solSnap));
    await pSolInsp;
    expect(String(getEl("markets-inspector-body").innerHTML)).toContain(
      "JUP · $0.7500",
    );
    expect(String(getEl("markets-inspector-body").innerHTML)).not.toContain(
      "SOL · $100.000",
    );

    // 4. Clicking already-selected quick-market pill (default SOL) does not trigger a duplicate fetch
    const beforeCount = fetchedUrls.length;
    await (quickPillSol.dispatch as (ev: string) => Promise<void>)("click");
    expect(fetchedUrls.length).toBe(beforeCount);
  });

  it("M4-B: preserves historical v1.0/v1.1/M3 snapshot compatibility while enforcing strict M4 browser storage validation", () => {
    const { perpsUi, getEl } = createM4UiHarness();
    const isValid = perpsUi.isValidBrowserPerpsAssessment as (
      val: unknown,
    ) => boolean;
    const renderFull = perpsUi.renderPerpsAssessment as (res: unknown) => void;

    const m4Assess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      makeM4Snapshot(),
    );
    expect(isValid(m4Assess)).toBe(true);

    // Legacy v1.0 / M3 snapshot omitting both M4 optional contexts remains valid and renders cleanly
    const legacyAssess = structuredClone(m4Assess) as unknown as Record<
      string,
      unknown
    >;
    delete legacyAssess.market_stats_context;
    delete legacyAssess.recent_fills_context;
    expect(isValid(legacyAssess)).toBe(true);

    renderFull(legacyAssess);
    const legacyHtml = String(getEl("perps-results-view").innerHTML);
    expect(legacyHtml).toContain("data-m4-stats-legacy");
    expect(legacyHtml).toContain("data-m4-fills-legacy");
    expect(legacyHtml).toContain("NOT RECORDED");
    expect(legacyHtml).toContain("Est. Cost to Close");

    // Corrupted M4 records must be rejected by browser validator
    const withRawFills = structuredClone(m4Assess) as unknown as {
      recent_fills_context: Record<string, unknown>;
    };
    withRawFills.recent_fills_context.raw_fills = [];
    expect(isValid(withRawFills)).toBe(false);

    const withRemovedVerifiedFlag = structuredClone(m4Assess) as unknown as {
      recent_fills_context: Record<string, unknown>;
    };
    withRemovedVerifiedFlag.recent_fills_context.direction_attribution_verified = true;
    expect(isValid(withRemovedVerifiedFlag)).toBe(false);

    const withInconsistentUnverified = structuredClone(m4Assess) as unknown as {
      recent_fills_context: Record<string, unknown>;
    };
    withInconsistentUnverified.recent_fills_context.direction_inference_status =
      "UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION";
    withInconsistentUnverified.recent_fills_context.closing_direction_order_count = 0;
    expect(isValid(withInconsistentUnverified)).toBe(false);

    const oversizedFills = structuredClone(m4Assess) as unknown as {
      recent_fills_context: Record<string, unknown>;
    };
    oversizedFills.recent_fills_context.disclosure = "x".repeat(3100);
    expect(isValid(oversizedFills)).toBe(false);

    const negativeOi = structuredClone(m4Assess) as unknown as {
      market_stats_context: Record<string, unknown>;
    };
    negativeOi.market_stats_context.open_interest_base = -5;
    expect(isValid(negativeOi)).toBe(false);

    const protoPolluted = JSON.parse(
      JSON.stringify(m4Assess).replace(
        '"oi_headroom_scope_note":',
        '"__proto__":{"polluted":true},"oi_headroom_scope_note":',
      ),
    );
    expect(isValid(protoPolluted)).toBe(false);
  });

  // =========================================================================
  // M4-B AUDIT REMEDIATION REGRESSION TESTS (M4B-A1 THROUGH M4B-A4)
  // =========================================================================

  it("M4B-A1: prevents cross-slot, missing-slot, cross-symbol, legacy, and saved-snapshot live data mixing for stats and recent fills", async () => {
    const liveSlot600Snap = makeM4Snapshot({
      symbol: "SOL",
      mark_price: 200,
      orderbook_slot: 600,
      mark_price_slot: 600,
      market_stats: {
        ...makeM4Snapshot().market_stats!,
        mark_price: 200,
        oracle_price: 200.5,
        prev_day_mark_price: 195,
        open_interest_base: 99_999,
        open_interest_usd: 19_999_800,
        current_funding_rate: 0.0005,
        eight_hour_funding_rate: 0.004,
        annualized_funding_rate: 0.5,
        stats_timestamp_utc: "2027-01-01T01:00:00.000Z",
      },
      recent_fills: {
        ...makeM4Snapshot().recent_fills!,
        sign_convention_note: "LIVE_SLOT_600_FILLS_SENTINEL",
        disclosure: "LIVE_SLOT_600_DISCLOSURE_SENTINEL",
        window_end_utc: "2027-01-01T01:00:00.000Z",
      },
    });

    const slot500Snap = makeM4Snapshot({
      symbol: "SOL",
      mark_price: 100,
      orderbook_slot: 500,
      mark_price_slot: 500,
      market_stats: {
        ...makeM4Snapshot().market_stats!,
        freshness_status: "stale",
        from_cache: true,
        mark_price: 100,
        oracle_price: 100.1,
        prev_day_mark_price: 98.0,
        open_interest_base: 12_000,
        open_interest_usd: 1_200_000,
        stats_timestamp_utc: "2027-01-01T00:00:00.000Z",
        warning: "Slot 500 stale stats.",
      },
      recent_fills: {
        ...makeM4Snapshot().recent_fills!,
        sign_convention_note: "SLOT_500_FILLS_NOTE",
        window_end_utc: "2027-01-01T00:00:00.000Z",
      },
    });
    const slot500Assess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      slot500Snap,
    );
    const slot600Assess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      liveSlot600Snap,
    );

    const savedStore: Record<string, string> = {
      exitiq_browser_perps_snapshots_v1: JSON.stringify([
        {
          saved_id: "saved-sol-600",
          saved_at_utc: "2027-01-01T00:30:00.000Z",
          storage_mode: "BROWSER_LOCAL_STORAGE_DEMO",
          assessment: slot600Assess,
        },
      ]),
    };

    const appSource = readFileSync(
      resolve(PROJECT_ROOT, "public/app.js"),
      "utf-8",
    );
    const utilsSource = readFileSync(
      resolve(PROJECT_ROOT, "public/dashboard-utils.js"),
      "utf-8",
    );
    const utilsSb: Record<string, unknown> = {};
    utilsSb.window = utilsSb;
    utilsSb.globalThis = utilsSb;
    vm.runInNewContext(utilsSource, utilsSb);

    const elMap = new Map<string, Record<string, unknown>>();
    const makeEl = (id = "") => {
      const classes = new Set<string>();
      return {
        id,
        value: "",
        innerHTML: "",
        textContent: "",
        disabled: false,
        title: "",
        dataset: {} as Record<string, string>,
        style: {},
        classList: {
          add: (...c: string[]) => c.forEach((x) => classes.add(x)),
          remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
          toggle: (c: string, f?: boolean) =>
            f ? classes.add(c) : classes.delete(c),
          contains: (c: string) => classes.has(c),
        },
        setAttribute: () => {},
        getAttribute: () => null,
        addEventListener: () => {},
        querySelector: () => null,
        querySelectorAll: () => [],
        scrollIntoView: () => {},
        focus: () => {},
        select: () => {},
      };
    };
    const sb: Record<string, unknown> = {
      EXITIQ_UI: utilsSb.EXITIQ_UI,
      __EXITIQ_SKIP_AUTO_INIT__: true,
      console,
      URLSearchParams,
      TextEncoder,
      structuredClone,
      setTimeout,
      clearTimeout,
      localStorage: {
        getItem: (k: string) => savedStore[k] ?? null,
        setItem: (k: string, v: string) => {
          savedStore[k] = v;
        },
        removeItem: () => {},
      },
      navigator: { clipboard: { writeText: async () => {} } },
      location: {
        search: "",
        pathname: "/",
        href: "http://127.0.0.1:3000/",
        origin: "http://127.0.0.1:3000",
      },
      history: { pushState: () => {}, replaceState: () => {} },
      scrollTo: () => {},
      addEventListener: () => {},
      innerWidth: 1280,
      fetch: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        json: async () => liveSlot600Snap,
      }),
      document: {
        getElementById: (id: string) => {
          if (!elMap.has(id)) elMap.set(id, makeEl(id));
          return elMap.get(id)!;
        },
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {},
        activeElement: null,
      },
    };
    sb.window = sb;
    sb.globalThis = sb;
    vm.runInNewContext(appSource, sb);

    const perpsUi = sb.EXITIQ_PERPS_UI as Record<string, unknown>;
    const loadTelemetry = perpsUi.loadPerpsMarketTelemetry as (
      sym: string,
    ) => Promise<unknown>;
    const renderFull = perpsUi.renderPerpsAssessment as (res: unknown) => void;
    const openSaved = perpsUi.openSavedPerpsAssessment as (
      id: string,
      reassess?: boolean,
    ) => Promise<void>;
    const applyStorageMode = perpsUi.applyStorageModeFromServer as (
      m: string,
    ) => void;
    applyStorageMode("BROWSER_LOCAL_STORAGE_DEMO");

    // Load live SOL slot 600 into state.perpsSnapshot
    await loadTelemetry("SOL");

    // 1. Live SOL slot 600 + assessment SOL slot 500 -> zero slot-600 leak into M4 panels
    renderFull(slot500Assess);
    const html1 = String(elMap.get("perps-results-view")!.innerHTML);
    const m4StartIdx = html1.indexOf('data-m4-section="market-stats"');
    expect(m4StartIdx).toBeGreaterThan(-1);
    const m4PanelsHtml1 = html1.slice(m4StartIdx);
    expect(m4PanelsHtml1).toMatch(/data-m4-stat="mark-price"[^>]*>\$100\.000</);
    expect(m4PanelsHtml1).toMatch(/data-m4-stat="open-interest-base"[^>]*>12,000 SOL</);
    expect(m4PanelsHtml1).toMatch(/data-m4-stat="prev-day-mark-price"[^>]*>Unavailable</);
    expect(m4PanelsHtml1).toMatch(/data-m4-stat="current-funding-rate"[^>]*>Unavailable</);
    expect(m4PanelsHtml1).not.toContain("$200.000");
    expect(m4PanelsHtml1).not.toContain("$195.000");
    expect(m4PanelsHtml1).not.toContain("99,999 SOL");
    expect(m4PanelsHtml1).not.toContain("LIVE_SLOT_600_FILLS_SENTINEL");

    // 2. Live SOL slot 600 + legacy SOL assessment (no M4 contexts) -> NOT RECORDED, zero leak
    const legacySlot600 = structuredClone(slot600Assess) as unknown as Record<
      string,
      unknown
    >;
    delete legacySlot600.market_stats_context;
    delete legacySlot600.recent_fills_context;
    renderFull(legacySlot600);
    const html2 = String(elMap.get("perps-results-view")!.innerHTML);
    expect(html2).toContain("data-m4-stats-legacy");
    expect(html2).toContain("data-m4-fills-legacy");
    expect(html2).not.toContain("99,999 SOL");
    expect(html2).not.toContain("LIVE_SLOT_600_FILLS_SENTINEL");

    // 3. Saved historical SOL assessment (even at matching slot 600) while live SOL slot 600 exists -> no live merge
    await openSaved("saved-sol-600", false);
    const html3 = String(elMap.get("perps-results-view")!.innerHTML);
    expect(html3).toContain("SAVED SNAPSHOT · NOT CURRENT LIVE BOOK");
    // Persisted assessment fields render normally; snapshot-only fields render Unavailable
    expect(html3).toMatch(/data-m4-stat="open-interest-base"[^>]*>99,999 SOL</);
    expect(html3).toMatch(/data-m4-stat="prev-day-mark-price"[^>]*>Unavailable</);
    expect(html3).toMatch(/data-m4-stat="current-funding-rate"[^>]*>Unavailable</);

    // Clear saved viewing state via a fresh live render path (reset state by submitting live slot 600)
    // 4. Exact matching SOL slot 600 and valid assessment context (non-saved) -> valid enrichment allowed
    const hExact = createM4UiHarness(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => liveSlot600Snap,
    }));
    await (
      hExact.perpsUi.loadPerpsMarketTelemetry as (s: string) => Promise<unknown>
    )("SOL");
    (hExact.perpsUi.renderPerpsAssessment as (r: unknown) => void)(
      slot600Assess,
    );
    const html4 = String(hExact.getEl("perps-results-view").innerHTML);
    expect(html4).toMatch(/data-m4-stat="prev-day-mark-price"[^>]*>\$195\.000</);
    expect(html4).toMatch(/data-m4-stat="current-funding-rate"[^>]*>\+0\.0500%</);

    // 5. Matching symbol ("SOL") but missing/malformed orderbook_slot -> zero live enrichment
    const missingSlotAssess = structuredClone(slot600Assess) as unknown as {
      market_context: Record<string, unknown>;
    };
    missingSlotAssess.market_context.orderbook_slot = null;
    (hExact.perpsUi.renderPerpsAssessment as (r: unknown) => void)(
      missingSlotAssess,
    );
    const html5 = String(hExact.getEl("perps-results-view").innerHTML);
    expect(html5).toMatch(/data-m4-stat="prev-day-mark-price"[^>]*>Unavailable</);
    expect(html5).toMatch(/data-m4-stat="current-funding-rate"[^>]*>Unavailable</);

    // 6. Different symbol ("JUP") with identical orderbook_slot (600) -> zero live SOL enrichment
    const jupSlot600Snap = makeM4Snapshot({
      symbol: "JUP",
      mark_price: 0.75,
      orderbook_slot: 600,
      mark_price_slot: 600,
      market: { ...makeM4Snapshot().market, symbol: "JUP", name: "Jupiter" },
      market_stats: {
        ...makeM4Snapshot().market_stats!,
        upstream_symbol: "JUP",
        mark_price: 0.75,
        oracle_price: 0.751,
        prev_day_mark_price: 0.71,
        open_interest_base: 500_000,
        open_interest_usd: 375_000,
        stats_timestamp_utc: "2027-01-01T01:00:00.000Z",
      },
    });
    const jupSlot600Assess = evaluatePerpsExitResilience(
      { symbol: "JUP", side: "long", notional_usd: 50_000, leverage: 5 },
      jupSlot600Snap,
    );
    (hExact.perpsUi.renderPerpsAssessment as (r: unknown) => void)(
      jupSlot600Assess,
    );
    const html6 = String(hExact.getEl("perps-results-view").innerHTML);
    expect(html6).toMatch(/data-m4-stat="mark-price"[^>]*>\$0\.7500</);
    expect(html6).toMatch(/data-m4-stat="prev-day-mark-price"[^>]*>Unavailable</);
    expect(html6).not.toContain("$195.000");
    expect(html6).not.toContain("99,999 SOL");
  });

  it("M4B-A2: prevents superseded form POSTs, premature button unlocks, saved-open overwrites, superseded reassessments, and duplicate POSTs", async () => {
    const solSnap = makeM4Snapshot({ symbol: "SOL", mark_price: 100 });
    const jupSnap = makeM4Snapshot({
      symbol: "JUP",
      mark_price: 0.75,
      market: { ...makeM4Snapshot().market, symbol: "JUP", name: "Jupiter" },
    });
    const solAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      solSnap,
    );
    const jupAssess = evaluatePerpsExitResilience(
      { symbol: "JUP", side: "long", notional_usd: 100_000, leverage: 5 },
      jupSnap,
    );

    const jsonResp = (body: unknown) => ({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => body,
    });

    // --- Cases 1, 2, 6, 7, 8: Form submit races, button lock ownership, duplicate suppression & normal single submit ---
    const reqQueues: Record<string, Array<(val: unknown) => void>> = {};
    const postPayloads: Array<{ symbol: string }> = [];
    const { perpsUi, getEl } = createM4UiHarness(
      (url: string, init?: RequestInit) => {
        let key = url;
        if (url === "/api/perps/assessments" && init?.body) {
          const body = JSON.parse(String(init.body)) as { symbol: string };
          postPayloads.push(body);
          key = `POST:${body.symbol}`;
        }
        return new Promise((resolveFn) => {
          const q = reqQueues[key] || [];
          q.push(resolveFn);
          reqQueues[key] = q;
        });
      },
    );

    const formEl = getEl("perps-form");
    const runBtn = getEl("perps-run-btn");
    const selectEl = getEl("perps-market-select");
    const notionalEl = getEl("perps-notional-input");
    const levEl = getEl("perps-leverage-input");
    selectEl.value = "SOL";
    notionalEl.value = "100000";
    levEl.value = "5";

    const dispatchSubmit = () =>
      (formEl.dispatch as (ev: string, p: unknown) => Promise<void>)(
        "submit",
        { preventDefault: () => {} },
      );

    // Case 1: Superseded same-symbol telemetry returning null -> ZERO POST submissions
    const pForm1 = dispatchSubmit();
    const pConcurrentTel = (
      perpsUi.loadPerpsMarketTelemetry as (s: string) => Promise<unknown>
    )("SOL");
    // Resolve concurrent telemetry #2 first, then superseded telemetry #1
    reqQueues["/api/perps/market/SOL"]![1]!(jsonResp(solSnap));
    await pConcurrentTel;
    reqQueues["/api/perps/market/SOL"]![0]!(jsonResp(solSnap));
    reqQueues["/api/perps/market/SOL"] = [];
    await pForm1;
    expect(postPayloads.length).toBe(0);

    // Case 2: Older form finally block cannot unlock a newer submission's button
    const pOldSolForm = dispatchSubmit();
    expect(runBtn.disabled).toBe(true);
    // Switch symbol to JUP via select change (supersedes SOL submit and unlocks for JUP)
    selectEl.value = "JUP";
    const pJupChangeTel = (
      selectEl.dispatch as (ev: string) => Promise<void>
    )("change");
    // Resolve JUP change telemetry
    reqQueues["/api/perps/market/JUP"]!.shift()!(jsonResp(jupSnap));
    await pJupChangeTel;
    expect(runBtn.disabled).toBe(false);
    // Start newer JUP form submit (locks runBtn for JUP)
    const pNewJupForm = dispatchSubmit();
    expect(runBtn.disabled).toBe(true);
    // Now resolve the older superseded SOL telemetry -> its finally MUST NOT unlock JUP's button!
    reqQueues["/api/perps/market/SOL"]!.shift()!(jsonResp(solSnap));
    await pOldSolForm;
    expect(runBtn.disabled).toBe(true);
    expect(postPayloads.length).toBe(0);

    // Case 6: Duplicate form submission while JUP submit is in flight -> ignored, zero duplicate POSTs
    const pDupJupForm = dispatchSubmit();
    await pDupJupForm;
    // Complete JUP telemetry + JUP POST
    reqQueues["/api/perps/market/JUP"]!.shift()!(jsonResp(jupSnap));
    await new Promise((r) => setTimeout(r, 5));
    expect(postPayloads.length).toBe(1);
    expect(postPayloads[0]!.symbol).toBe("JUP");
    reqQueues["POST:JUP"]!.shift()!(jsonResp(jupAssess));
    await pNewJupForm;
    expect(runBtn.disabled).toBe(false);
    expect(String(getEl("perps-results-view").innerHTML)).toContain(
      "JUP Perpetual",
    );

    // Case 7: Normal single submission succeeds cleanly
    selectEl.value = "SOL";
    const pSolSelect = (selectEl.dispatch as (ev: string) => Promise<void>)(
      "change",
    );
    reqQueues["/api/perps/market/SOL"]!.shift()!(jsonResp(solSnap));
    await pSolSelect;
    const beforeSingleCount = postPayloads.length;
    const pSingle = dispatchSubmit();
    reqQueues["/api/perps/market/SOL"]!.shift()!(jsonResp(solSnap));
    await new Promise((r) => setTimeout(r, 5));
    expect(postPayloads.length).toBe(beforeSingleCount + 1);
    reqQueues["POST:SOL"]!.shift()!(jsonResp(solAssess));
    await pSingle;
    expect(runBtn.disabled).toBe(false);
    expect(String(getEl("perps-results-view").innerHTML)).toContain(
      "SOL Perpetual",
    );

    // Case 4 & Case 5: Superseded reassessment cannot submit; newest reassessment succeeds
    const reassessBtn = getEl("perps-reassess-btn");
    const countBeforeSupersededReassess = postPayloads.length;
    const pSupersededReassess = (
      reassessBtn.dispatch as (ev: string) => Promise<void>
    )("click");
    // Switch symbol to JUP while SOL reassessment telemetry is in flight
    selectEl.value = "JUP";
    const pSwitchToJup = (selectEl.dispatch as (ev: string) => Promise<void>)(
      "change",
    );
    reqQueues["/api/perps/market/JUP"]!.shift()!(jsonResp(jupSnap));
    await pSwitchToJup;
    // Resolve stale SOL reassessment telemetry -> MUST NOT POST!
    reqQueues["/api/perps/market/SOL"]!.shift()!(jsonResp(solSnap));
    await pSupersededReassess;
    await new Promise((r) => setTimeout(r, 10));
    expect(postPayloads.length).toBe(countBeforeSupersededReassess);

    // Now render JUP and run an unsuperseded (newest) reassessment -> succeeds cleanly!
    (perpsUi.renderPerpsAssessment as (r: unknown) => void)(jupAssess);
    const freshReassessBtn = getEl("perps-reassess-btn");
    const countBeforeValidReassess = postPayloads.length;
    const pValidReassess = (
      freshReassessBtn.dispatch as (ev: string) => Promise<void>
    )("click");
    reqQueues["/api/perps/market/JUP"]!.shift()!(jsonResp(jupSnap));
    await new Promise((r) => setTimeout(r, 10));
    expect(postPayloads.length).toBe(countBeforeValidReassess + 1);
    expect(postPayloads[postPayloads.length - 1]!.symbol).toBe("JUP");
    reqQueues["POST:JUP"]!.shift()!(jsonResp(jupAssess));
    await pValidReassess;
    await new Promise((r) => setTimeout(r, 10));
    expect(String(getEl("perps-comparison-slot").innerHTML)).toContain(
      "Fresh Live Snapshot",
    );

    // Case 8: Overlapping refresh button clicks do not issue duplicate telemetry/POST calls
    const refreshBtn = getEl("perps-refresh-btn");
    const countBeforeRefresh = postPayloads.length;
    const pRef1 = (refreshBtn.dispatch as (ev: string) => Promise<void>)(
      "click",
    );
    const pRef2 = (refreshBtn.dispatch as (ev: string) => Promise<void>)(
      "click",
    );
    expect(reqQueues["/api/perps/market/JUP"]!.length).toBe(1);
    reqQueues["/api/perps/market/JUP"]!.shift()!(jsonResp(jupSnap));
    await new Promise((r) => setTimeout(r, 5));
    expect(postPayloads.length).toBe(countBeforeRefresh + 1);
    reqQueues["POST:JUP"]!.shift()!(jsonResp(jupAssess));
    await Promise.all([pRef1, pRef2]);

    // Case 3: Slow saved SOL open followed by fast saved JUP open -> JUP remains rendered
    const savedStorage: Record<string, string> = {
      exitiq_browser_perps_snapshots_v1: JSON.stringify([
        {
          saved_id: "saved-SOL",
          saved_at_utc: "2027-01-01T00:00:00.000Z",
          storage_mode: "BROWSER_LOCAL_STORAGE_DEMO",
          assessment: solAssess,
        },
        {
          saved_id: "saved-JUP",
          saved_at_utc: "2027-01-01T00:01:00.000Z",
          storage_mode: "BROWSER_LOCAL_STORAGE_DEMO",
          assessment: jupAssess,
        },
      ]),
    };
    const savedDefs: Record<string, Array<(v: unknown) => void>> = {};
    const appSrc = readFileSync(
      resolve(PROJECT_ROOT, "public/app.js"),
      "utf-8",
    );
    const utilsSrc = readFileSync(
      resolve(PROJECT_ROOT, "public/dashboard-utils.js"),
      "utf-8",
    );
    const uSb: Record<string, unknown> = {};
    uSb.window = uSb;
    uSb.globalThis = uSb;
    vm.runInNewContext(utilsSrc, uSb);
    const sElMap = new Map<string, Record<string, unknown>>();
    const makeSavedEl = (id = "") => {
      const classes = new Set<string>();
      return {
        id,
        value: "",
        innerHTML: "",
        textContent: "",
        disabled: false,
        title: "",
        dataset: {} as Record<string, string>,
        style: {},
        classList: {
          add: (...c: string[]) => c.forEach((x) => classes.add(x)),
          remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
          toggle: (c: string, f?: boolean) =>
            f ? classes.add(c) : classes.delete(c),
          contains: (c: string) => classes.has(c),
        },
        setAttribute: () => {},
        getAttribute: () => null,
        addEventListener: () => {},
        querySelector: () => null,
        querySelectorAll: () => [],
        scrollIntoView: () => {},
        focus: () => {},
        select: () => {},
      };
    };
    const sSb: Record<string, unknown> = {
      EXITIQ_UI: uSb.EXITIQ_UI,
      __EXITIQ_SKIP_AUTO_INIT__: true,
      console,
      URLSearchParams,
      TextEncoder,
      structuredClone,
      setTimeout,
      clearTimeout,
      localStorage: {
        getItem: (k: string) => savedStorage[k] ?? null,
        setItem: () => {},
        removeItem: () => {},
      },
      navigator: { clipboard: { writeText: async () => {} } },
      location: {
        search: "",
        pathname: "/",
        href: "http://127.0.0.1:3000/",
        origin: "http://127.0.0.1:3000",
      },
      history: { pushState: () => {}, replaceState: () => {} },
      scrollTo: () => {},
      addEventListener: () => {},
      innerWidth: 1280,
      fetch: (url: string) =>
        new Promise((res) => {
          const q = savedDefs[url] || [];
          q.push(res);
          savedDefs[url] = q;
        }),
      document: {
        getElementById: (id: string) => {
          if (!sElMap.has(id)) sElMap.set(id, makeSavedEl(id));
          return sElMap.get(id)!;
        },
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {},
        activeElement: null,
      },
    };
    sSb.window = sSb;
    sSb.globalThis = sSb;
    vm.runInNewContext(appSrc, sSb);
    const savedUi = sSb.EXITIQ_PERPS_UI as Record<string, unknown>;
    (savedUi.applyStorageModeFromServer as (m: string) => void)(
      "BROWSER_LOCAL_STORAGE_DEMO",
    );
    const openSaved = savedUi.openSavedPerpsAssessment as (
      id: string,
      reassess?: boolean,
    ) => Promise<void>;
    const pOpenSol = openSaved("saved-SOL", false);
    // Allow saved-SOL to enter its in-flight telemetry fetch before saved-JUP starts
    await new Promise((r) => setTimeout(r, 10));
    expect(savedDefs["/api/perps/market/SOL"]?.length).toBe(1);
    const pOpenJup = openSaved("saved-JUP", false);
    await new Promise((r) => setTimeout(r, 10));
    savedDefs["/api/perps/market/JUP"]!.shift()!(jsonResp(jupSnap));
    await pOpenJup;
    expect(String(sElMap.get("perps-results-view")!.innerHTML)).toContain(
      "JUP Perpetual",
    );
    // Resolve stale slow SOL telemetry -> MUST NOT overwrite JUP!
    savedDefs["/api/perps/market/SOL"]!.shift()!(jsonResp(solSnap));
    await pOpenSol;
    const finalSavedHtml = String(sElMap.get("perps-results-view")!.innerHTML);
    expect(finalSavedHtml).toContain("JUP Perpetual");
    expect(finalSavedHtml).not.toContain("SOL Perpetual");
  });

  it("M4B-A3: renders stale stats, stale fills, upstream, slot-skew, deduplicated, and escaped hostile warnings in Market Explorer inspector", async () => {
    const xss = `<img src=x onerror=alert(1)>`;
    const dupWarn = `Duplicate upstream notice ${xss}`;
    const snap = makeM4Snapshot({
      market_stats: {
        ...makeM4Snapshot().market_stats!,
        available: true,
        status: "available",
        freshness_status: "stale",
        from_cache: true,
        warning: `Stale stats warning ${xss}`,
      },
      recent_fills: {
        ...makeM4Snapshot().recent_fills!,
        available: true,
        status: "available",
        freshness_status: "stale",
        from_cache: true,
        warning: dupWarn,
      },
      data_freshness: {
        ...makeM4Snapshot().data_freshness,
        freshness_status: "stale",
        from_cache: true,
        upstream_warning: dupWarn,
        slot_skew: 9,
        slot_skew_warning: `Slot skew warning " onclick="alert(2)`,
      },
    });

    const { perpsUi, getEl } = createM4UiHarness(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => snap,
    }));

    await (
      perpsUi.inspectExplorerMarket as (sym: string) => Promise<void>
    )("SOL");
    const html = String(getEl("markets-inspector-body").innerHTML);

    expect(html).toContain("data-m4-inspector-warning");
    expect(html).toContain("data-m4-inspector-stats-warning");
    expect(html).toContain("Stale stats warning &lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("Slot skew warning &quot; onclick=&quot;alert(2)");
    // Duplicate warning shared between df.upstream_warning and rf.warning is rendered once, not duplicated
    const dupCount = html.split("Duplicate upstream notice").length - 1;
    expect(dupCount).toBe(1);
    expect(html).not.toContain("<img ");
    const tags = html.match(/<[^>]+>/g) || [];
    for (const tag of tags) {
      expect(tag.replace(/"[^"]*"/g, '""')).not.toMatch(/\son[a-z]+\s*=/i);
    }

    // Distinct stale fills warning renders under data-m4-inspector-fills-warning
    const snapDistinctFillsWarn = makeM4Snapshot({
      recent_fills: {
        ...makeM4Snapshot().recent_fills!,
        available: true,
        status: "available",
        freshness_status: "stale",
        from_cache: true,
        warning: "Distinct stale fills warning",
      },
    });
    const h2 = createM4UiHarness(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => snapDistinctFillsWarn,
    }));
    await (
      h2.perpsUi.inspectExplorerMarket as (sym: string) => Promise<void>
    )("SOL");
    const html2 = String(h2.getEl("markets-inspector-body").innerHTML);
    expect(html2).toContain("data-m4-inspector-fills-warning");
    expect(html2).toContain("Distinct stale fills warning");
  });

  it("M4B-A4: accepts ordinary and cross-realm plain objects while rejecting null-prototype, nested null-prototype chains, class instances, arrays, and unexpected own keys", () => {
    const { perpsUi } = createM4UiHarness();
    const hasOnlyAllowed = perpsUi.hasOnlyAllowedBrowserOwnKeys as (
      obj: unknown,
      allowed: Set<string>,
    ) => boolean;
    const isValid = perpsUi.isValidBrowserPerpsAssessment as (
      val: unknown,
    ) => boolean;
    const allowed = new Set(["a", "b"]);

    // 1. Ordinary object
    expect(hasOnlyAllowed({ a: 1 }, allowed)).toBe(true);
    // 2. JSON.parse localStorage-style object
    expect(hasOnlyAllowed(JSON.parse('{"a":1,"b":2}'), allowed)).toBe(true);
    // 3. Cross-realm ordinary object
    const crossRealmPlain = vm.runInNewContext("({ a: 1 })", {});
    expect(hasOnlyAllowed(crossRealmPlain, allowed)).toBe(true);
    // 4. Object.create(null)
    const nullProto = Object.create(null) as Record<string, unknown>;
    nullProto.a = 1;
    expect(hasOnlyAllowed(nullProto, allowed)).toBe(false);
    // 5. Object.create(Object.create(null)) nested null-prototype chain
    const nestedNullProto = Object.create(Object.create(null)) as Record<
      string,
      unknown
    >;
    nestedNullProto.a = 1;
    expect(hasOnlyAllowed(nestedNullProto, allowed)).toBe(false);
    // 5b. Spoofed non-native constructor on null-prototype chain
    const spoofedProto = Object.create(null) as Record<string, unknown>;
    function ObjectCtor() {}
    Object.defineProperty(ObjectCtor, "name", { value: "Object" });
    ObjectCtor.prototype = spoofedProto;
    spoofedProto.constructor = ObjectCtor;
    spoofedProto.hasOwnProperty = Object.prototype.hasOwnProperty;
    spoofedProto.toString = Object.prototype.toString;
    const spoofedObj = Object.create(spoofedProto) as Record<string, unknown>;
    spoofedObj.a = 1;
    expect(hasOnlyAllowed(spoofedObj, allowed)).toBe(false);
    // 6. Class instance
    class CustomRecord {
      a = 1;
    }
    expect(hasOnlyAllowed(new CustomRecord(), allowed)).toBe(false);
    // 7. Array
    expect(hasOnlyAllowed([], allowed)).toBe(false);
    // 8. Unexpected own key
    expect(hasOnlyAllowed({ a: 1, extra: 2 }, allowed)).toBe(false);

    // End-to-end via isValidBrowserPerpsAssessment: nested null-proto market_stats_context rejected
    const baseAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      makeM4Snapshot(),
    );
    expect(isValid(baseAssess)).toBe(true);
    const badAssess = structuredClone(baseAssess) as unknown as Record<
      string,
      unknown
    >;
    const badStats = Object.create(Object.create(null)) as Record<
      string,
      unknown
    >;
    Object.assign(badStats, baseAssess.market_stats_context);
    badAssess.market_stats_context = badStats;
    expect(isValid(badAssess)).toBe(false);
  });

  it("M4B-R1: prevents stale #perps-recalc-now-btn telemetry from posting after symbol switch while preserving valid recalculation", async () => {
    const solSnap = makeM4Snapshot({ symbol: "SOL", mark_price: 100 });
    const jupSnap = makeM4Snapshot({
      symbol: "JUP",
      mark_price: 0.75,
      market: { ...makeM4Snapshot().market, symbol: "JUP", name: "Jupiter" },
    });
    const solAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      solSnap,
    );
    const jupAssess = evaluatePerpsExitResilience(
      { symbol: "JUP", side: "long", notional_usd: 250_000, leverage: 5 },
      jupSnap,
    );

    const jsonResp = (body: unknown) => ({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => body,
    });

    const reqQueues: Record<string, Array<(val: unknown) => void>> = {};
    const postPayloads: Array<{ symbol: string; notional_usd: number }> = [];
    const { perpsUi, getEl } = createM4UiHarness(
      (url: string, init?: RequestInit) => {
        let key = url;
        if (url === "/api/perps/assessments" && init?.body) {
          const body = JSON.parse(String(init.body)) as {
            symbol: string;
            notional_usd: number;
          };
          postPayloads.push(body);
          key = `POST:${body.symbol}`;
        }
        return new Promise((resolveFn) => {
          const q = reqQueues[key] || [];
          q.push(resolveFn);
          reqQueues[key] = q;
        });
      },
    );

    const selectEl = getEl("perps-market-select");
    const notionalEl = getEl("perps-notional-input");
    const levEl = getEl("perps-leverage-input");
    selectEl.value = "SOL";
    notionalEl.value = "100000";
    levEl.value = "5";

    // Establish initial SOL assessment so editing inputs triggers #perps-recalc-now-btn
    const pInit = (
      perpsUi.submitPerpsAssessment as (p: unknown) => Promise<unknown>
    )({
      symbol: "SOL",
      side: "long",
      notional_usd: 100_000,
      leverage: 5,
    });
    reqQueues["POST:SOL"]!.shift()!(jsonResp(solAssess));
    await pInit;
    expect(postPayloads.length).toBe(1);

    // Change notional on SOL -> syncPerpsFormIndicators renders #perps-recalc-now-btn
    notionalEl.value = "250000";
    await (notionalEl.dispatch as (ev: string) => Promise<void>)("input");
    const recalcBtnSol = getEl("perps-recalc-now-btn");
    expect(String(getEl("perps-stale-notice").innerHTML)).toContain(
      "perps-recalc-now-btn",
    );

    // 1. Start recalculation for SOL, keep SOL telemetry unresolved, switch market to JUP
    const pStaleRecalc = (
      recalcBtnSol.dispatch as (ev: string) => Promise<void>
    )("click");
    expect(reqQueues["/api/perps/market/SOL"]?.length).toBe(1);

    selectEl.value = "JUP";
    const pSwitchJup = (selectEl.dispatch as (ev: string) => Promise<void>)(
      "change",
    );
    reqQueues["/api/perps/market/JUP"]!.shift()!(jsonResp(jupSnap));
    await pSwitchJup;

    // Resolve old SOL telemetry -> MUST NOT issue any POST request
    reqQueues["/api/perps/market/SOL"]!.shift()!(jsonResp(solSnap));
    await pStaleRecalc;
    await new Promise((r) => setTimeout(r, 10));
    expect(postPayloads.length).toBe(1);

    // 2. Valid current-market recalculation for JUP still works cleanly
    const recalcBtnJup = getEl("perps-recalc-now-btn");
    expect(String(getEl("perps-stale-notice").innerHTML)).toContain("JUP");
    const pValidRecalc = (
      recalcBtnJup.dispatch as (ev: string) => Promise<void>
    )("click");
    reqQueues["/api/perps/market/JUP"]!.shift()!(jsonResp(jupSnap));
    await new Promise((r) => setTimeout(r, 10));
    expect(postPayloads.length).toBe(2);
    expect(postPayloads[1]!.symbol).toBe("JUP");
    expect(postPayloads[1]!.notional_usd).toBe(250_000);
    reqQueues["POST:JUP"]!.shift()!(jsonResp(jupAssess));
    await pValidRecalc;
    expect(String(getEl("perps-results-view").innerHTML)).toContain(
      "JUP Perpetual",
    );
  });

  // =========================================================================
  // M5-B: RWA MARKET-SESSION DISCLOSURE, BROWSER VALIDATION & ISOLATION
  // =========================================================================

  it("M5-B: renders OPEN, AFTER-HOURS, UNAVAILABLE, STALE, UTC transitions, and omits legacy/not_queried without 24/7 claims", () => {
    const { perpsUi, getEl } = createM4UiHarness();
    const renderCalendar = perpsUi.renderPerpsMarketCalendarHtml as (
      ctx: unknown,
    ) => string;
    const renderTelemetryStrip =
      perpsUi.renderPerpsTelemetryCalendarStripHtml as (cal: unknown) => string;
    const renderFull = perpsUi.renderPerpsAssessment as (res: unknown) => void;
    const buildPlain = perpsUi.buildPerpsPlainTextSummary as (
      res: unknown,
    ) => string;

    const baseCal = {
      available: true,
      status: "available" as const,
      freshness_status: "live" as const,
      fetched_at_utc: "2026-05-01T14:05:00.000Z",
      market_calendar_id: "us-equities-nyse",
      loaded_at_utc: "2026-05-01T14:00:00Z",
      current_state: "open" as const,
      next_market_state: "afterHours" as const,
      utc_next_transition: "2026-05-01T20:00:00Z",
      disclosure: "Informational calendar context.",
      warning: null,
    };

    // 1. OPEN rendering + valid UTC transition
    const openHtml = renderCalendar(baseCal);
    expect(openHtml).toContain('data-m5-section="market-calendar"');
    expect(openHtml).toContain('data-m5-calendar-state="open"');
    expect(openHtml).toContain('data-m5-calendar-stale="false"');
    expect(openHtml).toContain("SESSION: OPEN");
    expect(openHtml).toContain("2026-05-01 20:00 UTC");
    expect(openHtml).toContain("Next state: After-Hours");
    expect(openHtml).toContain("us-equities-nyse");
    expect(openHtml).toContain("LIVE");

    // 2. AFTER-HOURS rendering + null transition (no invented time)
    const afterHoursCal = {
      ...baseCal,
      current_state: "afterHours" as const,
      next_market_state: null,
      utc_next_transition: null,
    };
    const ahHtml = renderCalendar(afterHoursCal);
    expect(ahHtml).toContain('data-m5-calendar-state="afterHours"');
    expect(ahHtml).toContain("SESSION: AFTER-HOURS");
    expect(ahHtml).toContain("After-Hours");
    expect(ahHtml).toContain("Not scheduled / unavailable");
    expect(ahHtml).toContain("after-hours/internal-pricing");

    // 3. UNAVAILABLE rendering (404 not_found and unavailable timeout/redirect)
    const notFoundCal = {
      available: false,
      status: "not_found" as const,
      freshness_status: "unavailable" as const,
      fetched_at_utc: "2026-05-01T14:05:00.000Z",
      market_calendar_id: null,
      loaded_at_utc: null,
      current_state: null,
      next_market_state: null,
      utc_next_transition: null,
      disclosure: "Informational calendar context.",
      warning: "HTTP 404",
    };
    const nfHtml = renderCalendar(notFoundCal);
    expect(nfHtml).toContain('data-m5-calendar-state="unavailable"');
    expect(nfHtml).toContain("SESSION: UNAVAILABLE");
    expect(nfHtml).toContain("HTTP 404");
    expect(nfHtml).toContain("not inferred as open or 24/7");
    expect(nfHtml).not.toContain("SESSION: OPEN");

    const unavailCal = {
      ...notFoundCal,
      status: "unavailable" as const,
      fetched_at_utc: null,
      warning: "timeout",
    };
    const unavailHtml = renderCalendar(unavailCal);
    expect(unavailHtml).toContain('data-m5-calendar-state="unavailable"');
    expect(unavailHtml).toContain("SESSION: UNAVAILABLE");
    expect(unavailHtml).toContain("timeout, upstream error, or blocked redirect");

    // 4. STALE available state disclosure — MUST NEVER be labeled LIVE
    const staleOpenCal = {
      ...baseCal,
      freshness_status: "stale" as const,
      warning: "Serving cached Phoenix market calendar data (stale)",
    };
    const staleHtml = renderCalendar(staleOpenCal);
    expect(staleHtml).toContain('data-m5-calendar-stale="true"');
    expect(staleHtml).toContain("STALE · OPEN");
    expect(staleHtml).toContain("STALE CACHE");
    expect(staleHtml).toContain("data-m5-calendar-stale-warning");
    expect(staleHtml).not.toContain('data-m5-calendar-freshness>LIVE<');

    const staleStrip = renderTelemetryStrip({
      ...staleOpenCal,
      from_cache: true,
    });
    expect(staleStrip).toContain("STALE · OPEN");
    expect(staleStrip).toContain("STALE CACHE");
    expect(staleStrip).not.toContain(">LIVE<");

    // 5. Missing (undefined) and not_queried (crypto / missing metadata) -> omitted cleanly, zero 24/7 claims
    expect(renderCalendar(undefined)).toBe("");
    expect(
      renderCalendar({
        ...notFoundCal,
        status: "not_queried",
        fetched_at_utc: null,
        warning: null,
      }),
    ).toBe("");
    expect(renderTelemetryStrip(undefined)).toBe("");
    expect(
      renderTelemetryStrip({
        ...notFoundCal,
        status: "not_queried",
        from_cache: false,
        fetched_at_utc: null,
        warning: null,
      }),
    ).toBe("");

    // 6. Plain-text summary reflects session state safely without raw URIs
    const spySnap = makeM4Snapshot({
      symbol: "SPY",
      market: { ...makeM4Snapshot().market, symbol: "SPY", name: "SPDR S&P 500" },
      market_calendar: { ...baseCal, from_cache: false },
    });
    const spyAssess = evaluatePerpsExitResilience(
      { symbol: "SPY", side: "long", notional_usd: 100_000, leverage: 5 },
      spySnap,
    );
    renderFull(spyAssess);
    const rendered = String(getEl("perps-results-view").innerHTML);
    expect(rendered).toContain('data-m5-section="market-calendar"');
    expect(rendered).toContain("SESSION: OPEN");
    expect(rendered).toContain("2026-05-01 20:00 UTC");
    expect(rendered).toContain("Est. Cost to Close");

    const plain = buildPlain(spyAssess);
    expect(plain).toContain("Market Session (LIVE): SESSION: OPEN");
    expect(plain).toContain("2026-05-01 20:00 UTC");
    expect(plain).not.toContain("calendarUri");
  });

  it("M5-B: rejects invalid timestamps, 'closed' enum, contradictory states, XSS/calendarUri, and fails closed without corrupting valid assessments", () => {
    const { perpsUi, getEl } = createM4UiHarness();
    const parseIso = perpsUi.parseStrictBrowserIso8601Ms as (
      v: unknown,
    ) => number | null;
    const isValidCal = perpsUi.isValidBrowserMarketCalendarContext as (
      v: unknown,
    ) => boolean;
    const isValidAssess = perpsUi.isValidBrowserPerpsAssessment as (
      v: unknown,
    ) => boolean;
    const renderCalendar = perpsUi.renderPerpsMarketCalendarHtml as (
      v: unknown,
    ) => string;
    const renderFull = perpsUi.renderPerpsAssessment as (res: unknown) => void;

    // Strict ISO-8601 validation
    expect(parseIso("2026-05-01T20:00:00Z")).not.toBeNull();
    expect(parseIso("2024-02-29T12:00:00+00:00")).not.toBeNull();
    for (const badTs of [
      "2026-02-30T00:00:00Z",
      "2026-02-29T00:00:00Z",
      "2026-05-01T20:00:00",
      "2026-05-01T20:00:00+25:00",
      "not-a-timestamp",
      "",
      null,
      1777640000000,
    ]) {
      expect(parseIso(badTs)).toBeNull();
    }

    const validCal = {
      available: true,
      status: "available",
      freshness_status: "live",
      fetched_at_utc: "2026-05-01T14:05:00.000Z",
      market_calendar_id: "us-equities-nyse",
      loaded_at_utc: "2026-05-01T14:00:00Z",
      current_state: "open",
      next_market_state: "afterHours",
      utc_next_transition: "2026-05-01T20:00:00Z",
      disclosure: "Informational calendar context.",
      warning: null,
    };
    expect(isValidCal(validCal)).toBe(true);

    // Invalid enum ("closed"), invalid timestamps, contradictory fields, extra keys, __proto__
    const invalidCalendars: unknown[] = [
      null,
      [],
      "open",
      { ...validCal, current_state: "closed" },
      { ...validCal, next_market_state: "closed" },
      { ...validCal, current_state: "halted" },
      { ...validCal, utc_next_transition: "2026-02-30T00:00:00Z" },
      { ...validCal, loaded_at_utc: "2026-05-01T14:00:00" },
      { ...validCal, fetched_at_utc: "bad-ts" },
      { ...validCal, available: true, current_state: null },
      { ...validCal, available: true, status: "not_found" },
      { ...validCal, available: true, freshness_status: "unavailable" },
      { ...validCal, available: false, status: "not_found", freshness_status: "unavailable", current_state: "open" },
      { ...validCal, available: false, status: "available", freshness_status: "unavailable", current_state: null },
      { ...validCal, calendarUri: "https://evil.example/cal.json" },
      { ...validCal, rawJson: "{}" },
      JSON.parse(
        `{"__proto__":{},"available":false,"status":"not_found","freshness_status":"unavailable","fetched_at_utc":null,"market_calendar_id":null,"loaded_at_utc":null,"current_state":null,"next_market_state":null,"utc_next_transition":null,"disclosure":"ok","warning":null}`,
      ),
    ];

    for (const badCal of invalidCalendars) {
      expect(isValidCal(badCal)).toBe(false);
      const html = renderCalendar(badCal);
      expect(html).toContain('data-m5-calendar-state="unavailable"');
      expect(html).toContain('data-m5-calendar-fail-closed="true"');
      expect(html).toContain("SESSION: UNAVAILABLE");
      expect(html).not.toContain("https://evil.example/cal.json");
      expect(html).not.toContain("calendarUri");
    }

    // XSS / untrusted upstream text injection attempts NEVER render unescaped HTML or raw provider text
    const xssCal = {
      ...validCal,
      market_calendar_id: '<img src=x onerror="alert(1)">',
      disclosure: '<script>alert("xss")</script> https://evil.example/secret',
      warning: '<svg onload=alert(1)> raw upstream leak',
    };
    const xssHtml = renderCalendar(xssCal);
    expect(xssHtml).not.toContain("<img");
    expect(xssHtml).not.toContain("<script");
    expect(xssHtml).not.toContain("<svg");
    expect(xssHtml).not.toContain("https://evil.example/secret");
    expect(xssHtml).not.toContain("raw upstream leak");

    // Existing valid assessment rendering remains intact even when market_calendar_context is malformed
    const baseAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      makeM4Snapshot(),
    );
    const corruptedCalAssess = {
      ...structuredClone(baseAssess),
      market_calendar_context: { ...validCal, current_state: "closed" },
    };
    expect(isValidAssess(corruptedCalAssess)).toBe(false);
    renderFull(corruptedCalAssess);
    const fullHtml = String(getEl("perps-results-view").innerHTML);
    expect(fullHtml).toContain("SOL Perpetual");
    expect(fullHtml).toContain("Est. Cost to Close");
    expect(fullHtml).toContain("Visible Depth Coverage");
    expect(fullHtml).toContain('data-m5-calendar-fail-closed="true"');
    expect(fullHtml).toContain("SESSION: UNAVAILABLE");

    // Legacy assessment without market_calendar_context + unknown additive top-level field remain valid
    const legacyWithAdditiveTopLevel = {
      ...structuredClone(baseAssess),
      future_optional_note: "preserved-for-forward-compat",
    };
    delete (legacyWithAdditiveTopLevel as Record<string, unknown>)
      .market_calendar_context;
    expect(isValidAssess(legacyWithAdditiveTopLevel)).toBe(true);
  });

  it("M5-B: isolates calendar context across market switches, historical snapshots, and browser localStorage round-trips", async () => {
    const spySnapAfterHours = makeM4Snapshot({
      symbol: "SPY",
      orderbook_slot: 480_000_100,
      market: { ...makeM4Snapshot().market, symbol: "SPY", name: "SPDR S&P 500" },
      market_calendar: {
        available: true,
        status: "available",
        freshness_status: "live",
        from_cache: false,
        fetched_at_utc: "2026-05-01T21:00:00.000Z",
        market_calendar_id: "us-equities-nyse",
        loaded_at_utc: "2026-05-01T20:30:00Z",
        current_state: "afterHours",
        next_market_state: "open",
        utc_next_transition: "2026-05-04T13:30:00Z",
        disclosure: "Informational calendar context.",
        warning: null,
      },
    });
    const spySnapLiveOpen = makeM4Snapshot({
      symbol: "SPY",
      orderbook_slot: 480_000_200,
      market: { ...makeM4Snapshot().market, symbol: "SPY", name: "SPDR S&P 500" },
      market_calendar: {
        available: true,
        status: "available",
        freshness_status: "live",
        from_cache: false,
        fetched_at_utc: "2026-05-04T14:00:00.000Z",
        market_calendar_id: "us-equities-nyse",
        loaded_at_utc: "2026-05-04T13:30:00Z",
        current_state: "open",
        next_market_state: "afterHours",
        utc_next_transition: "2026-05-04T20:00:00Z",
        disclosure: "Informational calendar context.",
        warning: null,
      },
    });
    const solSnapCrypto = makeM4Snapshot({
      symbol: "SOL",
      orderbook_slot: 480_000_300,
      market_calendar: {
        available: false,
        status: "not_queried",
        freshness_status: "unavailable",
        from_cache: false,
        fetched_at_utc: null,
        market_calendar_id: null,
        loaded_at_utc: null,
        current_state: null,
        next_market_state: null,
        utc_next_transition: null,
        disclosure: "Informational calendar context.",
        warning: null,
      },
    });

    const spySavedAssess = evaluatePerpsExitResilience(
      { symbol: "SPY", side: "long", notional_usd: 100_000, leverage: 5 },
      spySnapAfterHours,
    );
    const spyLegacyAssess = structuredClone(spySavedAssess) as unknown as Record<
      string,
      unknown
    >;
    delete spyLegacyAssess.market_calendar_context;

    const jsonResp = (body: unknown) => ({
      ok: true,
      status: 200,
      headers: { get: () => "application/json" },
      json: async () => body,
    });

    let resolveDelayedSpy!: (v: unknown) => void;
    let spyCallNum = 0;
    const { perpsUi, getEl, storage } = createM4UiHarness(
      async (url: string) => {
        if (url === "/api/perps/market/SPY") {
          spyCallNum += 1;
          if (spyCallNum === 1) {
            return await new Promise((r) => {
              resolveDelayedSpy = r;
            });
          }
          return jsonResp(spySnapLiveOpen);
        }
        if (url === "/api/perps/market/SOL") {
          return jsonResp(solSnapCrypto);
        }
        return {
          ok: false,
          status: 404,
          headers: { get: () => "application/json" },
          json: async () => ({ error: "not found" }),
        };
      },
    );

    const applyStorageMode = perpsUi.applyStorageModeFromServer as (
      mode: string,
    ) => void;
    applyStorageMode("BROWSER_LOCAL_STORAGE_DEMO");

    // 1. Market switching without state leakage (including delayed out-of-order response)
    const loadTelemetry = perpsUi.loadPerpsMarketTelemetry as (
      sym: string,
    ) => Promise<unknown>;
    const pSlowSpy = loadTelemetry("SPY");
    // Switch immediately to SOL before SPY resolves
    await loadTelemetry("SOL");
    expect(String(getEl("perps-market-bar").innerHTML)).toContain("SOL");
    expect(String(getEl("perps-market-bar").innerHTML)).not.toContain(
      "data-m5-telemetry-calendar",
    );
    // Delayed SPY AFTER-HOURS response arrives -> MUST NOT overwrite SOL telemetry bar
    resolveDelayedSpy(jsonResp(spySnapAfterHours));
    await pSlowSpy;
    expect(String(getEl("perps-market-bar").innerHTML)).toContain("SOL");
    expect(String(getEl("perps-market-bar").innerHTML)).not.toContain(
      "AFTER-HOURS",
    );

    // Switch to SPY (live OPEN) -> shows OPEN; switch back to SOL -> clears SPY session strip
    await loadTelemetry("SPY");
    expect(String(getEl("perps-market-bar").innerHTML)).toContain(
      "SESSION: OPEN",
    );
    await loadTelemetry("SOL");
    expect(String(getEl("perps-market-bar").innerHTML)).not.toContain(
      "SESSION: OPEN",
    );
    expect(String(getEl("perps-market-bar").innerHTML)).not.toContain(
      "data-m5-telemetry-calendar",
    );

    // 2. Browser-storage round-trip preserves valid calendar context and filters corrupted records
    const saveBrowser = perpsUi.saveBrowserPerpsSnapshot as (
      a: unknown,
      meta: unknown,
    ) => { saved_id: string } | null;
    const readRecords = perpsUi.readValidBrowserPerpsRecords as () => Array<{
      saved_id: string;
      assessment: { market_calendar_context?: { current_state: string | null } };
    }>;
    const openSaved = perpsUi.openSavedPerpsAssessment as (
      id: string,
      reassess?: boolean,
    ) => Promise<void>;

    const savedAfterHours = saveBrowser(spySavedAssess, {
      saved_id: "11111111-1111-4111-8111-111111111111",
      saved_at_utc: "2026-05-01T21:01:00.000Z",
    });
    const savedLegacy = saveBrowser(spyLegacyAssess, {
      saved_id: "22222222-2222-4222-8222-222222222222",
      saved_at_utc: "2026-05-01T20:00:00.000Z",
    });
    expect(savedAfterHours?.saved_id).toBe(
      "11111111-1111-4111-8111-111111111111",
    );
    expect(savedLegacy?.saved_id).toBe("22222222-2222-4222-8222-222222222222");

    // Inject a corrupted record directly into browser localStorage
    const rawKey = "exitiq_browser_perps_snapshots_v1";
    const existingRaw = JSON.parse(storage.get(rawKey) || "[]") as unknown[];
    existingRaw.push({
      saved_id: "33333333-3333-4333-8333-333333333333",
      saved_at_utc: "2026-05-01T21:05:00.000Z",
      assessment: {
        ...structuredClone(spySavedAssess),
        market_calendar_context: {
          ...spySavedAssess.market_calendar_context!,
          current_state: "closed",
          calendarUri: "https://evil.example/cal.json",
        },
      },
    });
    storage.set(rawKey, JSON.stringify(existingRaw));

    const validRecs = readRecords();
    expect(validRecs.map((r) => r.saved_id).sort()).toEqual([
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
    ]);
    const loadedAh = validRecs.find(
      (r) => r.saved_id === "11111111-1111-4111-8111-111111111111",
    );
    expect(loadedAh?.assessment.market_calendar_context?.current_state).toBe(
      "afterHours",
    );

    // 3. Historical assessment isolation: opening saved AFTER-HOURS SPY while live SPY is OPEN
    // MUST display stored AFTER-HOURS in the assessment report (never overwritten by live OPEN!)
    await openSaved("11111111-1111-4111-8111-111111111111", false);
    const savedAhHtml = String(getEl("perps-results-view").innerHTML);
    expect(savedAhHtml).toContain("SAVED SNAPSHOT");
    expect(savedAhHtml).toContain("SESSION: AFTER-HOURS");
    expect(savedAhHtml).toContain("2026-05-04 13:30 UTC");
    expect(savedAhHtml).not.toContain("SESSION: OPEN");

    // 4. Opening legacy saved SPY (no calendar context) while live SPY is OPEN
    // MUST NOT inject live OPEN into the historical assessment!
    await openSaved("22222222-2222-4222-8222-222222222222", false);
    const savedLegacyHtml = String(getEl("perps-results-view").innerHTML);
    expect(savedLegacyHtml).toContain("SAVED SNAPSHOT");
    expect(savedLegacyHtml).not.toContain('data-m5-section="market-calendar"');
    expect(savedLegacyHtml).not.toContain("SESSION: OPEN");

    // Verify M5-B CSS classes & responsive rules exist in public/styles.css
    const stylesCss = readFileSync(
      resolve(PROJECT_ROOT, "public/styles.css"),
      "utf-8",
    );
    expect(stylesCss).toContain(".badge-calendar-open");
    expect(stylesCss).toContain(".badge-calendar-afterhours");
    expect(stylesCss).toContain(".badge-calendar-stale");
    expect(stylesCss).toContain(".m5-session-grid");
    expect(stylesCss).toContain(".m5-telemetry-calendar-strip");
  });

  it("M5B-01: inspectExplorerMarket() renders OPEN, AFTER-HOURS, and STALE calendar states on HTTP 200 and handles HTTP 503/null body and rejected fetch cleanly", async () => {
    const baseSpyCal = {
      available: true,
      status: "available" as const,
      freshness_status: "live" as const,
      from_cache: false,
      fetched_at_utc: "2026-05-01T14:05:00.000Z",
      market_calendar_id: "us-equities-nyse",
      loaded_at_utc: "2026-05-01T14:00:00Z",
      current_state: "open" as const,
      next_market_state: "afterHours" as const,
      utc_next_transition: "2026-05-01T20:00:00Z",
      disclosure: "Informational calendar context.",
      warning: null,
    };

    const makeSpySnap = (calOverrides: Record<string, unknown>) =>
      makeM4Snapshot({
        symbol: "SPY",
        market: {
          ...makeM4Snapshot().market,
          symbol: "SPY",
          name: "SPDR S&P 500",
        },
        market_calendar: {
          ...baseSpyCal,
          ...calOverrides,
        } as PerpsMarketSnapshot["market_calendar"],
      });

    let mode: "open" | "afterHours" | "stale" | "503_null" | "reject" = "open";
    const { perpsUi, getEl } = createM4UiHarness(async (url: string) => {
      if (url === "/api/perps/market/SPY") {
        if (mode === "reject") {
          throw new Error("ECONNREFUSED upstream");
        }
        if (mode === "503_null") {
          return {
            ok: false,
            status: 503,
            headers: { get: () => "text/plain" },
            json: async () => {
              throw new SyntaxError("Unexpected token");
            },
          };
        }
        const snap =
          mode === "open"
            ? makeSpySnap({ current_state: "open", freshness_status: "live" })
            : mode === "afterHours"
              ? makeSpySnap({
                  current_state: "afterHours",
                  next_market_state: "open",
                  utc_next_transition: "2026-05-04T13:30:00Z",
                })
              : makeSpySnap({
                  current_state: "open",
                  freshness_status: "stale",
                  from_cache: true,
                  warning: "Serving cached Phoenix market calendar data (stale)",
                });
        return {
          ok: true,
          status: 200,
          headers: { get: () => "application/json" },
          json: async () => snap,
        };
      }
      return {
        ok: false,
        status: 404,
        headers: { get: () => "application/json" },
        json: async () => ({ error: "not found" }),
      };
    });

    const inspectMarket = perpsUi.inspectExplorerMarket as (
      sym: string,
    ) => Promise<void>;

    // 1. HTTP 200 OPEN
    mode = "open";
    await inspectMarket("SPY");
    const openHtml = String(getEl("markets-inspector-body").innerHTML);
    expect(openHtml).not.toContain("Fetching live Phoenix order book");
    expect(openHtml).toContain("data-m5-inspector-calendar");
    expect(openHtml).toContain('data-m5-calendar-state="open"');
    expect(openHtml).toContain('data-m5-calendar-stale="false"');
    expect(openHtml).toContain("SESSION: OPEN");
    expect(openHtml).toContain("2026-05-01 20:00 UTC");

    // 2. HTTP 200 AFTER-HOURS
    mode = "afterHours";
    await inspectMarket("SPY");
    const ahHtml = String(getEl("markets-inspector-body").innerHTML);
    expect(ahHtml).not.toContain("Fetching live Phoenix order book");
    expect(ahHtml).toContain('data-m5-calendar-state="afterHours"');
    expect(ahHtml).toContain("SESSION: AFTER-HOURS");
    expect(ahHtml).toContain("2026-05-04 13:30 UTC");

    // 3. HTTP 200 STALE
    mode = "stale";
    await inspectMarket("SPY");
    const staleHtml = String(getEl("markets-inspector-body").innerHTML);
    expect(staleHtml).not.toContain("Fetching live Phoenix order book");
    expect(staleHtml).toContain('data-m5-calendar-stale="true"');
    expect(staleHtml).toContain("STALE · OPEN");
    expect(staleHtml).toContain("stale and may not reflect the current session");

    // 4. HTTP 503 with null/unusable response body -> clean error alert + retry, no null dereference or ReferenceError
    mode = "503_null";
    await expect(inspectMarket("SPY")).resolves.toBeUndefined();
    const err503Html = String(getEl("markets-inspector-body").innerHTML);
    expect(err503Html).not.toContain("Fetching live Phoenix order book");
    expect(err503Html).not.toContain("snap is not defined");
    expect(err503Html).not.toContain("market_calendar");
    expect(err503Html).toContain("alert-danger");
    expect(err503Html).toContain("UNAVAILABLE");
    expect(err503Html).toContain("inspector-retry-btn");

    // 5. Rejected fetch() network error -> clean error alert, no unhandled rejection or ReferenceError
    mode = "reject";
    await expect(inspectMarket("SPY")).resolves.toBeUndefined();
    const errRejectHtml = String(getEl("markets-inspector-body").innerHTML);
    expect(errRejectHtml).not.toContain("Fetching live Phoenix order book");
    expect(errRejectHtml).not.toContain("snap is not defined");
    expect(errRejectHtml).not.toContain("market_calendar");
    expect(errRejectHtml).toContain("alert-danger");
    expect(errRejectHtml).toContain('role="alert"');
    expect(errRejectHtml).toContain("Failed to inspect market");
  });
});
