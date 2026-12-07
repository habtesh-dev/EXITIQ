/* global window, module */
/**
 * EXITIQ v0.1 — Pure UI Charting, Plain-Language Interpretation & Export Helpers
 *
 * Shared cleanly between the browser dashboard (`window.EXITIQ_UI`) and Node
 * offline unit tests (`module.exports`) so extreme-value chart rendering,
 * simulated-data labeling, and export formatting are deterministically tested
 * with zero duplicate logic.
 */
(function (root) {
  function esc(val) {
    return String(val ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtBps(v) {
    if (v === null || v === undefined) return "N/A";
    const num = Number(v);
    if (!Number.isFinite(num)) return String(v);
    return `${num > 0 ? "+" : ""}${v} bps`;
  }

  function shortAddr(addr) {
    if (
      !addr ||
      addr === "NOT_APPLICABLE" ||
      addr === "UNIDENTIFIABLE" ||
      addr === "UNIDENTIFIABLE_HYBRID"
    ) {
      return addr ?? "—";
    }
    return addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr;
  }

  /**
   * Computes a clean independent axis domain [min, max] for a single series
   * without distorting underlying values. Guarantees finite non-zero span even
   * for single-point or constant series.
   */
  function computeIndependentDomain(values, includeZero) {
    const finite = values.filter((v) => Number.isFinite(v));
    if (finite.length === 0) {
      return { min: -5, max: 5, span: 10 };
    }
    let min = Math.min(...finite);
    let max = Math.max(...finite);
    if (includeZero) {
      min = Math.min(min, 0);
      max = Math.max(max, 0);
    }
    const rawSpan = max - min;
    const pad =
      rawSpan > 0
        ? Math.max(0.5, rawSpan * 0.18)
        : Math.max(1.5, Math.abs(min) * 0.1 || 2);
    const domainMin = min - pad;
    const domainMax = max + pad;
    return {
      min: domainMin,
      max: domainMax,
      span: Math.max(0.1, domainMax - domainMin),
    };
  }

  /**
   * Renders a single independently scaled horizontal dispersion panel (SVG)
   * styled for EXITIQ's institutional light canvas — displaying individual
   * sweep observations, min-max range, optional IQR box, median bar, exact bps
   * axis ticks, and explicit SIMULATED / HISTORICAL status tag.
   */
  function renderSingleDispersionPanelSvg(params) {
    const {
      title,
      subtitle,
      values,
      medianStr,
      p25Str,
      p75Str,
      color,
      includeZero,
      emptyMessage,
      statusTag,
      tooltipPrefix,
    } = params;
    const panelTag = statusTag || "SIMULATED · INDEPENDENT AXIS";
    const tipPrefix = tooltipPrefix || "SIMULATED";
    const isHistTag = panelTag.indexOf("HISTORICAL") !== -1;

    const finiteEntries = (values || [])
      .map((entry, idx) => ({
        sweep: entry.sweep_index ?? idx,
        val: Number(entry.sensitivity_bps),
        raw: String(entry.sensitivity_bps),
      }))
      .filter((e) => Number.isFinite(e.val));

    if (finiteEntries.length === 0) {
      return `
        <div class="chart-panel">
          <div class="chart-panel-head">
            <div>
              <div class="chart-panel-title">${esc(title)}</div>
              <div class="chart-panel-sub">${esc(subtitle)}</div>
            </div>
            <span class="tag-sm ${isHistTag ? "tag-hist" : "tag-sim"}">${esc(panelTag)}</span>
          </div>
          <p class="empty-inline">${esc(emptyMessage || "No valid simulated observations in this stratum.")}</p>
        </div>
      `;
    }

    const nums = finiteEntries.map((e) => e.val);
    const domain = computeIndependentDomain(nums, includeZero);
    const W = 680;
    const H = 136;
    const padL = 32;
    const padR = 32;
    const plotW = W - padL - padR;
    const xOf = (v) => padL + ((v - domain.min) / domain.span) * plotW;

    const yAxis = 90;
    const yRow = 54;
    const minVal = Math.min(...nums);
    const maxVal = Math.max(...nums);
    const medNum =
      medianStr !== null &&
      medianStr !== undefined &&
      Number.isFinite(Number(medianStr))
        ? Number(medianStr)
        : null;
    const p25Num =
      p25Str !== null &&
      p25Str !== undefined &&
      Number.isFinite(Number(p25Str))
        ? Number(p25Str)
        : null;
    const p75Num =
      p75Str !== null &&
      p75Str !== undefined &&
      Number.isFinite(Number(p75Str))
        ? Number(p75Str)
        : null;

    // 5 evenly spaced axis ticks in basis points
    const tickCount = 5;
    const ticks = [];
    for (let i = 0; i < tickCount; i++) {
      ticks.push(domain.min + (domain.span * i) / (tickCount - 1));
    }

    const gridLines = ticks
      .map(
        (t) => `
      <line x1="${xOf(t).toFixed(1)}" y1="22" x2="${xOf(t).toFixed(1)}" y2="${yAxis}" stroke="#e2e8f0" stroke-width="1" />
      <line x1="${xOf(t).toFixed(1)}" y1="${yAxis}" x2="${xOf(t).toFixed(1)}" y2="${yAxis + 5}" stroke="#94a3b8" stroke-width="1" />
      <text x="${xOf(t).toFixed(1)}" y="${yAxis + 19}" text-anchor="middle" fill="#475569" font-size="10.5" font-family="ui-monospace, monospace">${t.toFixed(1)} bps</text>
    `,
      )
      .join("");

    const zeroMarker =
      domain.min <= 0 && domain.max >= 0
        ? `<line x1="${xOf(0).toFixed(1)}" y1="18" x2="${xOf(0).toFixed(1)}" y2="${yAxis}" stroke="#64748b" stroke-dasharray="4 3" stroke-width="1.2" />
           <text x="${xOf(0).toFixed(1)}" y="14" text-anchor="middle" fill="#475569" font-size="9.5" font-family="ui-monospace, monospace">0.0 bps</text>`
        : "";

    const whisker =
      finiteEntries.length >= 2
        ? `<line x1="${xOf(minVal).toFixed(1)}" y1="${yRow}" x2="${xOf(maxVal).toFixed(1)}" y2="${yRow}" stroke="${color}" stroke-width="2" opacity="0.6" />
           <line x1="${xOf(minVal).toFixed(1)}" y1="${yRow - 7}" x2="${xOf(minVal).toFixed(1)}" y2="${yRow + 7}" stroke="${color}" stroke-width="1.5" opacity="0.75" />
           <line x1="${xOf(maxVal).toFixed(1)}" y1="${yRow - 7}" x2="${xOf(maxVal).toFixed(1)}" y2="${yRow + 7}" stroke="${color}" stroke-width="1.5" opacity="0.75" />`
        : "";

    const iqrBox =
      p25Num !== null && p75Num !== null && p75Num >= p25Num
        ? `<rect x="${xOf(p25Num).toFixed(1)}" y="${yRow - 12}" width="${Math.max(3, xOf(p75Num) - xOf(p25Num)).toFixed(1)}" height="24" rx="3" fill="${color}" fill-opacity="0.16" stroke="${color}" stroke-opacity="0.65" stroke-width="1" />`
        : "";

    const dots = finiteEntries
      .map((entry, idx) => {
        const yOffset = ((idx % 3) - 1) * 5;
        return `<circle cx="${xOf(entry.val).toFixed(1)}" cy="${yRow + yOffset}" r="4.5" fill="${color}" stroke="#ffffff" stroke-width="1.2"><title>${esc(tipPrefix)} Sweep S${esc(entry.sweep)}: ${esc(entry.raw)} bps</title></circle>`;
      })
      .join("");

    const medLine =
      medNum !== null
        ? `<line x1="${xOf(medNum).toFixed(1)}" y1="${yRow - 17}" x2="${xOf(medNum).toFixed(1)}" y2="${yRow + 17}" stroke="#0f172a" stroke-width="2.5" />
           <text x="${xOf(medNum).toFixed(1)}" y="${yRow - 22}" text-anchor="middle" fill="#0f172a" font-size="10.5" font-weight="700" font-family="ui-monospace, monospace">Median ${esc(fmtBps(medianStr))}</text>`
        : "";

    return `
      <div class="chart-panel">
        <div class="chart-panel-head">
          <div>
            <div class="chart-panel-title">${esc(title)}</div>
            <div class="chart-panel-sub">${esc(subtitle)}</div>
          </div>
          <span class="tag-sm ${isHistTag ? "tag-hist" : "tag-sim"}">${esc(panelTag)}</span>
        </div>
        <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)} (${esc(panelTag)} values in basis points)">
          ${gridLines}
          ${zeroMarker}
          <line x1="${padL}" y1="${yAxis}" x2="${W - padR}" y2="${yAxis}" stroke="#94a3b8" stroke-width="1.2" />
          ${whisker}
          ${iqrBox}
          ${dots}
          ${medLine}
          <text x="${W - padR}" y="${H - 4}" text-anchor="end" fill="#64748b" font-size="9.5" font-family="ui-monospace, monospace">Units: basis points (bps) · Dots = individual sweeps · Box = IQR · Dark bar = Median</text>
        </svg>
      </div>
    `;
  }

  /**
   * Builds the two-panel independently scaled sensitivity visualization plus a
   * compact relative-offset summary strip so extreme negative target values
   * never compress the null-control baseline or target dispersion.
   */
  function buildDualPanelSensitivityChart(assessment) {
    const sm = assessment.sensitivity_measurement;
    const nullStats =
      sm.null_control_baseline.matched_non_rfq.valid_count > 0
        ? sm.null_control_baseline.matched_non_rfq
        : sm.null_control_baseline.maker_stable_rfq_by_maker[0] ||
          sm.null_control_baseline.matched_non_rfq;

    let targetStats = sm.matched_non_rfq;
    let targetTitle = "Target Simulated Sensitivity — Public AMM (Non-RFQ)";
    let targetColor = "#b91c1c";
    if (
      sm.primary_display_stratum === "maker_stable_rfq" &&
      sm.maker_stable_rfq_by_maker[0]
    ) {
      targetStats = sm.maker_stable_rfq_by_maker[0];
      targetTitle = `Target Simulated Sensitivity — Single RFQ Maker (${shortAddr(targetStats.maker_identity)})`;
      targetColor = "#1d4ed8";
    } else if (
      sm.primary_display_stratum === "ref_stable_target_switched_diagnostic"
    ) {
      targetStats = sm.ref_stable_target_switched_diagnostic;
      targetTitle =
        "Target Simulated Sensitivity — Cross-Venue Switched (Diagnostic)";
      targetColor = "#b45309";
    }

    const nullMedNum =
      nullStats.median_bps !== null ? Number(nullStats.median_bps) : null;
    const targetMedNum =
      targetStats.median_bps !== null ? Number(targetStats.median_bps) : null;

    let gapBanner = "";
    if (
      nullMedNum !== null &&
      targetMedNum !== null &&
      Number.isFinite(nullMedNum) &&
      Number.isFinite(targetMedNum)
    ) {
      const diff = targetMedNum - nullMedNum;
      const sign = diff > 0 ? "+" : "";
      const wideScaleNote =
        Math.abs(diff) > 15
          ? " Panels use independent x-axes below so neither distribution is compressed; underlying values are unaltered."
          : "";
      gapBanner = `
        <div class="chart-gap-strip">
          <span><strong>Simulated Target vs. Null-Control Offset:</strong> <code>${sign}${diff.toFixed(2)} bps</code> (Target median <code>${esc(fmtBps(targetStats.median_bps))}</code> vs. Null median <code>${esc(fmtBps(nullStats.median_bps))}</code>).${esc(wideScaleNote)}</span>
        </div>
      `;
    }

    const nullPanel = renderSingleDispersionPanelSvg({
      title: `Null-Control Baseline (${assessment.position.reference_size_human} ${assessment.pair.input_symbol} Small → Small)`,
      subtitle: `Baseline noise scale · n=${nullStats.valid_count} · IQR=${nullStats.iqr_bps ?? "N/A"} · MAD=${nullStats.mad_bps ?? "N/A"} bps`,
      values: nullStats.per_sweep_values_bps || [],
      medianStr: nullStats.median_bps,
      p25Str: nullStats.p25_bps,
      p75Str: nullStats.p75_bps,
      color: "#0d9488",
      includeZero: true,
      emptyMessage: "No strict valid simulated null-control brackets.",
    });

    const targetPanel = renderSingleDispersionPanelSvg({
      title: `${targetTitle} (${assessment.position.target_size_human} ${assessment.pair.input_symbol})`,
      subtitle: `Target position scale · n=${targetStats.valid_count} · IQR=${targetStats.iqr_bps ?? "N/A"} · MAD=${targetStats.mad_bps ?? "N/A"} · LOSO=[${targetStats.loso_median_min_bps ?? "—"}, ${targetStats.loso_median_max_bps ?? "—"}] bps`,
      values: targetStats.per_sweep_values_bps || [],
      medianStr: targetStats.median_bps,
      p25Str: targetStats.p25_bps,
      p75Str: targetStats.p75_bps,
      color: targetColor,
      includeZero: false,
      emptyMessage:
        "No valid simulated target brackets survived strict 6-way filtering (see Level 2 quarantines).",
    });

    return `${gapBanner}<div class="dual-chart-grid">${nullPanel}${targetPanel}</div>`;
  }

  /**
   * Produces a concise, plain-language, strictly non-predictive interpretation
   * sentence for the Overall Assessment Summary.
   */
  function buildPlainLanguageInterpretation(assessment) {
    const sm = assessment.sensitivity_measurement;
    const eq = assessment.evidence_quality;
    const sym = assessment.pair.input_symbol;
    const sizeStr = assessment.position.target_size_human;
    const refStr = assessment.position.reference_size_human;
    const med = sm.primary_display_median_bps;

    if (med === null || sm.primary_display_stratum === "none") {
      return `In this simulated run for ${sizeStr} ${sym} → USDC, too few brackets passed strict 6-way routing and hybrid-quarantine checks to report a median sensitivity (Simulated evidence level: ${eq.evidence_level}). Review the Routing & Evidence sections below to see why brackets were excluded.`;
    }

    const medNum = Number(med);
    const pctAbs = (Math.abs(medNum) / 100)
      .toFixed(4)
      .replace(/0+$/, "")
      .replace(/\.$/, "");
    const directionPhrase =
      medNum < 0
        ? `${med} bps (${pctAbs}% lower quoted USDC per ${sym} than the ${refStr} ${sym} reference)`
        : medNum > 0
          ? `+${med} bps (${pctAbs}% higher quoted USDC per ${sym} than the ${refStr} ${sym} reference)`
          : `0.00 bps (matching the ${refStr} ${sym} reference rate)`;

    const stratumPhrase =
      sm.primary_display_stratum === "matched_non_rfq"
        ? "across simulated strict non-RFQ aggregator matches"
        : sm.primary_display_stratum === "maker_stable_rfq"
          ? "across simulated single-maker RFQ matches"
          : "across cross-venue target-switched diagnostic brackets (NOT pure AMM depth)";

    return `Simulated median sensitivity for ${sizeStr} ${sym} → USDC is ${directionPhrase} ${stratumPhrase}, classified as ${eq.evidence_level}. These simulated observations illustrate quote-rate behavior only and do not establish real market liquidity or guarantee on-chain execution.`;
  }

  /**
   * Formats a clipboard-safe / exportable plain-text summary clearly stamped
   * with simulated-data disclosures so copied details can never be mistaken
   * for live market data.
   */
  function formatExportableSimulatedSummary(assessment) {
    const sm = assessment.sensitivity_measurement;
    const eq = assessment.evidence_quality;
    return [
      "=== EXITIQ v0.1 — SIMULATED MOCK ASSESSMENT SUMMARY ===",
      "DATA SOURCE: SIMULATED MOCK DATA ONLY (NOT LIVE JUPITER DATA)",
      "EXECUTION STATUS: UNVERIFIED_QUOTE_ONLY (NO WALLET / NO EXECUTION)",
      `Assessment ID: ${assessment.assessment_id}`,
      `Timestamp (UTC): ${assessment.assessment_timestamp_utc}`,
      `Pair: ${assessment.pair.input_symbol} -> ${assessment.pair.output_symbol}`,
      `Target Size: ${assessment.position.target_size_human} ${assessment.pair.input_symbol} (${assessment.position.target_size_base_units} base units; ~$${assessment.position.approx_target_notional_usdc} simulated)`,
      `Reference Size: ${assessment.position.reference_size_human} ${assessment.pair.input_symbol} (${assessment.position.reference_size_base_units} base units)`,
      `Scenario Regime: ${assessment.scenario_profile} (seed ${assessment.prng_seed})`,
      `Simulated Evidence Level: ${eq.evidence_level}`,
      `Simulated Sensitivity Results (${sm.primary_display_stratum}): ${fmtBps(sm.primary_display_median_bps)}`,
      `Simulated Strict Matches (Target): ${assessment.counts_and_exclusions.target_brackets_strict_valid} / ${assessment.counts_and_exclusions.target_brackets_total}`,
      `Accounting Disclosure: ${assessment.disclaimers.accounting_disclaimer}`,
      `Disclaimer: ${assessment.disclaimers.simulated_data_disclaimer}`,
    ].join("\n");
  }

  const api = {
    esc,
    fmtBps,
    shortAddr,
    computeIndependentDomain,
    renderSingleDispersionPanelSvg,
    buildDualPanelSensitivityChart,
    buildPlainLanguageInterpretation,
    formatExportableSimulatedSummary,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.EXITIQ_UI = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
