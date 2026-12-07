import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { runSimulatedMvpAssessment } from "../src/mvp/assessment-service.js";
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
});
