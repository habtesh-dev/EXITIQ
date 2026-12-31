import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { runSimulatedMvpAssessment } from "../src/mvp/assessment-service.js";
import { evaluatePerpsExitResilience } from "../src/perps/exit-engine.js";
import {
  PERPS_ASSESSMENT_SCHEMA_VERSION,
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
});
