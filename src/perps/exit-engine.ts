import {
  PERPS_EXECUTION_DISCLAIMER,
  PERPS_MARGIN_DISCLAIMER,
  PERPS_STRESS_DISCLAIMER,
  PerpsExitAssessmentRequestSchema,
  type PerpsExitAssessmentRequest,
  type PerpsMarketSnapshot,
  type PhoenixOrderbookLevel,
} from "./phoenix.schema.js";

function roundTo(val: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

export interface BookWalkResult {
  target_base_size: number;
  filled_base_size: number;
  unfilled_base_size: number;
  coverage_pct: number;
  sufficient_visible_depth: boolean;
  vwap_close_price: number | null;
  best_level_price: number | null;
  worst_filled_price: number | null;
  levels_consumed: number;
  estimated_close_notional_usd: number;
  unfilled_notional_usd_at_mark: number;
  price_impact_vs_best_bps: number | null;
  close_cost_vs_mid_bps: number | null;
  close_cost_vs_mid_usd: number | null;
  close_cost_vs_mark_bps: number | null;
  close_cost_vs_mark_usd: number | null;
  estimated_taker_fee_bps: number;
  estimated_taker_fee_usd: number;
  total_estimated_exit_friction_bps: number | null;
  total_estimated_exit_friction_usd: number | null;
}

export interface DepthBandMetric {
  band_label: string;
  max_bps_from_mid: number | null;
  base_size: number;
  notional_usd: number;
  levels_count: number;
  covers_position_pct: number;
}

export interface OrderbookConcentrationMetrics {
  closing_side: "bids" | "asks";
  visible_levels_count: number;
  total_visible_closing_depth_usd: number;
  top_1_level_usd: number;
  top_1_level_share_pct: number;
  top_3_levels_usd: number;
  top_3_levels_share_pct: number;
  top_5_levels_usd: number;
  top_5_levels_share_pct: number;
  position_share_of_visible_book_pct: number | null;
  classification:
    | "THIN_BOOK"
    | "HIGH_TOP_LEVEL_CONCENTRATION"
    | "MODERATE_CONCENTRATION"
    | "DISPERSED_BOOK";
  rationale: string;
}

export interface SizeSensitivityPoint {
  multiplier_label: string;
  multiplier: number;
  notional_usd: number;
  base_size: number;
  coverage_pct: number;
  sufficient_visible_depth: boolean;
  vwap_close_price: number | null;
  close_cost_vs_mid_bps: number | null;
  total_estimated_exit_friction_bps: number | null;
  total_estimated_exit_friction_usd: number | null;
  levels_consumed: number;
}

export interface StressScenarioResult {
  scenario_id: string;
  label: string;
  description: string;
  is_hypothetical_estimate: true;
  assumptions: {
    adverse_price_move_pct: number;
    book_depth_haircut_pct: number;
  };
  stressed_mark_price: number;
  stressed_position_notional_usd: number;
  stressed_unrealized_pnl_usd: number;
  stressed_coverage_pct: number;
  stressed_sufficient_visible_depth: boolean;
  stressed_vwap_close_price: number | null;
  stressed_close_cost_vs_mid_bps: number | null;
  stressed_total_exit_friction_usd: number | null;
  stressed_estimated_equity_usd: number;
  /**
   * Illustrative single-position maintenance margin estimate computed ONLY from
   * Phoenix's verified market `maxLeverage` and `riskFactors.maintenanceBps`.
   * Explicitly NOT an official cross-margin liquidation guarantee.
   */
  illustrative_maintenance_margin: {
    single_position_illustrative_only: true;
    estimated_maintenance_margin_usd: number;
    estimated_buffer_above_maintenance_usd: number;
    estimated_buffer_pct_of_notional: number;
    status: "ABOVE_ILLUSTRATIVE_MM" | "NEAR_ILLUSTRATIVE_MM" | "BELOW_ILLUSTRATIVE_MM";
  };
}

export interface ExitResilienceDimension {
  key: string;
  label: string;
  status: "FAVORABLE" | "MODERATE" | "ELEVATED_RISK" | "CRITICAL_RISK" | "INFO";
  headline_value: string;
  explanation: string;
}

export interface PerpsExitAssessmentResult {
  assessment_kind: "PERPS_EXIT_INTELLIGENCE";
  source: "PHOENIX_PERPS_PUBLIC_REST_API";
  read_only: true;
  execution_verified: false;
  market: PerpsMarketSnapshot["market"];
  market_context: {
    symbol: string;
    mark_price: number;
    mark_price_slot: number;
    orderbook_slot: number;
    best_bid: number | null;
    best_ask: number | null;
    mid_price: number | null;
    spread_bps: number | null;
    funding: PerpsMarketSnapshot["funding"];
    risk_parameters: PerpsMarketSnapshot["risk_parameters"];
  };
  data_freshness: PerpsMarketSnapshot["data_freshness"];
  position: {
    side: "long" | "short";
    closing_action: "SELL_INTO_BIDS" | "BUY_FROM_ASKS";
    notional_usd: number;
    base_size: number;
    entry_price: number;
    entry_price_assumed_mark: boolean;
    collateral_usd: number;
    implied_leverage: number;
    collateral_assumption_note: string;
    current_unrealized_pnl_usd: number;
  };
  exit_execution_estimate: BookWalkResult;
  depth_ladder: DepthBandMetric[];
  orderbook_concentration: OrderbookConcentrationMetrics;
  size_sensitivity_curve: SizeSensitivityPoint[];
  stress_scenarios: StressScenarioResult[];
  resilience_assessment: {
    no_synthetic_score_statement: string;
    overall_liquidity_verdict:
      | "SUFFICIENT_VISIBLE_BOOK_DEPTH"
      | "PARTIAL_VISIBLE_BOOK_DEPTH"
      | "NO_CLOSING_BOOK_DEPTH";
    plain_language_summary: string;
    dimensions: ExitResilienceDimension[];
    main_risks: string[];
  };
  disclaimers: {
    execution: string;
    margin: string;
    stress: string;
  };
}

/**
 * Walks an ordered price-level ladder (`bids` desc for closing a Long; `asks`
 * asc for closing a Short) to estimate VWAP closing price, price impact, and
 * visible book coverage for a hypothetical perpetual position.
 */
export function walkOrderBookForClose(params: {
  side: "long" | "short";
  levels: readonly PhoenixOrderbookLevel[];
  targetBaseSize: number;
  midPrice: number | null;
  markPrice: number;
  takerFeeRate: number;
}): BookWalkResult {
  const { side, levels, targetBaseSize, midPrice, markPrice, takerFeeRate } =
    params;
  const sorted = [...levels]
    .filter(([p, s]) => p > 0 && s > 0)
    .sort((a, b) => (side === "long" ? b[0] - a[0] : a[0] - b[0]));

  let remaining = targetBaseSize;
  let filledBase = 0;
  let filledUsd = 0;
  let worstPrice: number | null = null;
  let levelsConsumed = 0;

  for (const [price, size] of sorted) {
    if (remaining <= 1e-12) break;
    const take = Math.min(remaining, size);
    filledBase += take;
    filledUsd += take * price;
    remaining -= take;
    worstPrice = price;
    levelsConsumed += 1;
  }

  const unfilledBase = Math.max(0, targetBaseSize - filledBase);
  const coveragePct =
    targetBaseSize > 0
      ? roundTo(Math.min(100, (filledBase / targetBaseSize) * 100), 2)
      : 0;
  const sufficient = unfilledBase <= Math.max(1e-9, targetBaseSize * 1e-7);
  const bestPrice = sorted[0]?.[0] ?? null;
  const vwap = filledBase > 0 ? filledUsd / filledBase : null;

  // Positive bps here always represents ADVERSE closing cost relative to benchmark.
  const adverseBps = (
    execPrice: number | null,
    refPrice: number | null,
  ): number | null => {
    if (execPrice === null || refPrice === null || refPrice <= 0) return null;
    const raw =
      side === "long"
        ? ((refPrice - execPrice) / refPrice) * 10_000
        : ((execPrice - refPrice) / refPrice) * 10_000;
    return roundTo(raw, 2);
  };

  const impactVsBestBps = adverseBps(vwap, bestPrice);
  const costVsMidBps = adverseBps(vwap, midPrice);
  const costVsMarkBps = adverseBps(vwap, markPrice);

  const refMidNotional =
    midPrice !== null && filledBase > 0 ? filledBase * midPrice : null;
  const costVsMidUsd =
    refMidNotional !== null
      ? roundTo(
          side === "long"
            ? refMidNotional - filledUsd
            : filledUsd - refMidNotional,
          2,
        )
      : null;

  const refMarkNotional = filledBase > 0 ? filledBase * markPrice : null;
  const costVsMarkUsd =
    refMarkNotional !== null
      ? roundTo(
          side === "long"
            ? refMarkNotional - filledUsd
            : filledUsd - refMarkNotional,
          2,
        )
      : null;

  const takerFeeBps = roundTo(takerFeeRate * 10_000, 2);
  const takerFeeUsd = roundTo(filledUsd * takerFeeRate, 2);
  const totalFrictionBps =
    costVsMidBps !== null ? roundTo(costVsMidBps + takerFeeBps, 2) : null;
  const totalFrictionUsd =
    costVsMidUsd !== null ? roundTo(costVsMidUsd + takerFeeUsd, 2) : null;

  return {
    target_base_size: roundTo(targetBaseSize, 6),
    filled_base_size: roundTo(filledBase, 6),
    unfilled_base_size: roundTo(unfilledBase, 6),
    coverage_pct: coveragePct,
    sufficient_visible_depth: sufficient,
    vwap_close_price: vwap !== null ? roundTo(vwap, 6) : null,
    best_level_price: bestPrice !== null ? roundTo(bestPrice, 6) : null,
    worst_filled_price: worstPrice !== null ? roundTo(worstPrice, 6) : null,
    levels_consumed: levelsConsumed,
    estimated_close_notional_usd: roundTo(filledUsd, 2),
    unfilled_notional_usd_at_mark: roundTo(unfilledBase * markPrice, 2),
    price_impact_vs_best_bps: impactVsBestBps,
    close_cost_vs_mid_bps: costVsMidBps,
    close_cost_vs_mid_usd: costVsMidUsd,
    close_cost_vs_mark_bps: costVsMarkBps,
    close_cost_vs_mark_usd: costVsMarkUsd,
    estimated_taker_fee_bps: takerFeeBps,
    estimated_taker_fee_usd: takerFeeUsd,
    total_estimated_exit_friction_bps: totalFrictionBps,
    total_estimated_exit_friction_usd: totalFrictionUsd,
  };
}

function computeDepthLadder(params: {
  side: "long" | "short";
  levels: readonly PhoenixOrderbookLevel[];
  midPrice: number;
  targetNotionalUsd: number;
}): DepthBandMetric[] {
  const { side, levels, midPrice, targetNotionalUsd } = params;
  const bands: Array<{ label: string; maxBps: number | null }> = [
    { label: "Within 10 bps of mid", maxBps: 10 },
    { label: "Within 25 bps of mid", maxBps: 25 },
    { label: "Within 50 bps of mid", maxBps: 50 },
    { label: "Within 100 bps of mid", maxBps: 100 },
    { label: "Within 250 bps of mid", maxBps: 250 },
    { label: "Full Visible Closing Book", maxBps: null },
  ];

  return bands.map(({ label, maxBps }) => {
    let base = 0;
    let usd = 0;
    let count = 0;
    for (const [price, size] of levels) {
      if (price <= 0 || size <= 0) continue;
      const distBps =
        side === "long"
          ? ((midPrice - price) / midPrice) * 10_000
          : ((price - midPrice) / midPrice) * 10_000;
      if (maxBps === null || distBps <= maxBps) {
        base += size;
        usd += price * size;
        count += 1;
      }
    }
    return {
      band_label: label,
      max_bps_from_mid: maxBps,
      base_size: roundTo(base, 4),
      notional_usd: roundTo(usd, 2),
      levels_count: count,
      covers_position_pct:
        targetNotionalUsd > 0
          ? roundTo(Math.min(9999, (usd / targetNotionalUsd) * 100), 1)
          : 0,
    };
  });
}

function computeOrderbookConcentration(params: {
  side: "long" | "short";
  levels: readonly PhoenixOrderbookLevel[];
  targetNotionalUsd: number;
}): OrderbookConcentrationMetrics {
  const { side, levels, targetNotionalUsd } = params;
  const closingSide = side === "long" ? "bids" : "asks";
  const levelUsd = levels
    .filter(([p, s]) => p > 0 && s > 0)
    .map(([p, s]) => p * s);
  const totalUsd = levelUsd.reduce((a, b) => a + b, 0);
  const sortedByUsd = [...levelUsd].sort((a, b) => b - a);

  const top1 = sortedByUsd[0] ?? 0;
  const top3 = sortedByUsd.slice(0, 3).reduce((a, b) => a + b, 0);
  const top5 = sortedByUsd.slice(0, 5).reduce((a, b) => a + b, 0);

  const top1Pct = totalUsd > 0 ? roundTo((top1 / totalUsd) * 100, 1) : 0;
  const top3Pct = totalUsd > 0 ? roundTo((top3 / totalUsd) * 100, 1) : 0;
  const top5Pct = totalUsd > 0 ? roundTo((top5 / totalUsd) * 100, 1) : 0;
  const posShare =
    totalUsd > 0 ? roundTo((targetNotionalUsd / totalUsd) * 100, 2) : null;

  let classification: OrderbookConcentrationMetrics["classification"];
  let rationale: string;

  if (levels.length < 5 || totalUsd < targetNotionalUsd) {
    classification = "THIN_BOOK";
    rationale = `Visible ${closingSide} book contains ${levels.length} active levels ($${roundTo(totalUsd, 2).toLocaleString("en-US")}), which is thin relative to the requested position size.`;
  } else if (top1Pct >= 35 || top3Pct >= 65) {
    classification = "HIGH_TOP_LEVEL_CONCENTRATION";
    rationale = `Top 3 price levels account for ${top3Pct}% of total visible ${closingSide} depth (largest single level: ${top1Pct}%). If a single resting liquidity provider cancels, available exit depth could shrink sharply.`;
  } else if (top3Pct >= 40) {
    classification = "MODERATE_CONCENTRATION";
    rationale = `Top 3 price levels represent ${top3Pct}% of visible ${closingSide} depth across ${levels.length} levels — moderate concentration among key resting price tiers.`;
  } else {
    classification = "DISPERSED_BOOK";
    rationale = `Visible ${closingSide} liquidity is distributed across ${levels.length} price levels (top 3 levels hold ${top3Pct}% of visible depth).`;
  }

  return {
    closing_side: closingSide,
    visible_levels_count: levels.length,
    total_visible_closing_depth_usd: roundTo(totalUsd, 2),
    top_1_level_usd: roundTo(top1, 2),
    top_1_level_share_pct: top1Pct,
    top_3_levels_usd: roundTo(top3, 2),
    top_3_levels_share_pct: top3Pct,
    top_5_levels_usd: roundTo(top5, 2),
    top_5_levels_share_pct: top5Pct,
    position_share_of_visible_book_pct: posShare,
    classification,
    rationale,
  };
}

/**
 * Evaluates a hypothetical perpetual position exit on Phoenix using a live
 * validated Phoenix market snapshot. Strictly read-only, transparent, and
 * avoids synthetic 0-100 risk scores.
 */
export function evaluatePerpsExitResilience(
  rawReq: PerpsExitAssessmentRequest,
  snapshot: PerpsMarketSnapshot,
): PerpsExitAssessmentResult {
  const req = PerpsExitAssessmentRequestSchema.parse(rawReq);
  const markPrice = snapshot.mark_price;
  const entryPrice = req.entry_price ?? markPrice;
  const entryAssumedMark = req.entry_price === undefined;
  const baseSize = req.notional_usd / markPrice;

  // Resolve collateral & leverage cleanly with explicit assumption disclosure
  let collateralUsd: number;
  let impliedLeverage: number;
  let collateralNote: string;

  if (req.collateral_usd !== undefined) {
    collateralUsd = req.collateral_usd;
    impliedLeverage = roundTo(req.notional_usd / collateralUsd, 2);
    collateralNote = `User-specified collateral ($${roundTo(collateralUsd, 2).toLocaleString("en-US")} USDC; implied ${impliedLeverage}x leverage).`;
  } else if (req.leverage !== undefined) {
    impliedLeverage = roundTo(req.leverage, 2);
    collateralUsd = roundTo(req.notional_usd / req.leverage, 2);
    collateralNote = `Derived from user-specified ${impliedLeverage}x leverage ($${collateralUsd.toLocaleString("en-US")} illustrative USDC collateral).`;
  } else {
    impliedLeverage = 1;
    collateralUsd = roundTo(req.notional_usd, 2);
    collateralNote =
      "No collateral or leverage supplied; defaulted to 1.0x fully collateralized hypothetical baseline.";
  }

  const currentUnrealizedPnl = roundTo(
    req.side === "long"
      ? (markPrice - entryPrice) * baseSize
      : (entryPrice - markPrice) * baseSize,
    2,
  );

  const closingLevels = req.side === "long" ? snapshot.bids : snapshot.asks;
  const effectiveMid = snapshot.mid_price ?? markPrice;

  const baseWalk = walkOrderBookForClose({
    side: req.side,
    levels: closingLevels,
    targetBaseSize: baseSize,
    midPrice: snapshot.mid_price,
    markPrice,
    takerFeeRate: snapshot.risk_parameters.taker_fee_rate,
  });

  const depthLadder = computeDepthLadder({
    side: req.side,
    levels: closingLevels,
    midPrice: effectiveMid,
    targetNotionalUsd: req.notional_usd,
  });

  const concentration = computeOrderbookConcentration({
    side: req.side,
    levels: closingLevels,
    targetNotionalUsd: req.notional_usd,
  });

  // Position-size sensitivity curve across 0.25x .. 4x hypothetical sizes
  const multipliers = [
    { label: "0.25×", mult: 0.25 },
    { label: "0.5×", mult: 0.5 },
    { label: "1× (Your Size)", mult: 1.0 },
    { label: "2×", mult: 2.0 },
    { label: "4×", mult: 4.0 },
  ];
  const sizeCurve: SizeSensitivityPoint[] = multipliers.map(
    ({ label, mult }) => {
      const scaledNotional = roundTo(req.notional_usd * mult, 2);
      const scaledBase = baseSize * mult;
      const w = walkOrderBookForClose({
        side: req.side,
        levels: closingLevels,
        targetBaseSize: scaledBase,
        midPrice: snapshot.mid_price,
        markPrice,
        takerFeeRate: snapshot.risk_parameters.taker_fee_rate,
      });
      return {
        multiplier_label: label,
        multiplier: mult,
        notional_usd: scaledNotional,
        base_size: roundTo(scaledBase, 4),
        coverage_pct: w.coverage_pct,
        sufficient_visible_depth: w.sufficient_visible_depth,
        vwap_close_price: w.vwap_close_price,
        close_cost_vs_mid_bps: w.close_cost_vs_mid_bps,
        total_estimated_exit_friction_bps: w.total_estimated_exit_friction_bps,
        total_estimated_exit_friction_usd: w.total_estimated_exit_friction_usd,
        levels_consumed: w.levels_consumed,
      };
    },
  );

  // Adverse-market stress testing (3 explicit hypothetical scenarios)
  const stressSpecs = [
    {
      id: "mild_adverse",
      label: "Mild Adverse Move",
      description:
        "5% adverse mark-price move paired with a 25% reduction in resting order-book depth.",
      priceShockPct: 5,
      depthHaircutPct: 25,
    },
    {
      id: "sharp_volatility",
      label: "Sharp Volatility Shock",
      description:
        "12% adverse mark-price move paired with 50% of visible resting liquidity pulling back.",
      priceShockPct: 12,
      depthHaircutPct: 50,
    },
    {
      id: "severe_liquidity_crunch",
      label: "Severe Liquidity Crunch",
      description:
        "20% adverse mark-price shock paired with 75% visible order-book thinning.",
      priceShockPct: 20,
      depthHaircutPct: 75,
    },
  ];

  const mmrFraction =
    snapshot.risk_parameters.implied_single_position_mmr_pct / 100;

  const stressScenarios: StressScenarioResult[] = stressSpecs.map((spec) => {
    const priceFactor =
      req.side === "long"
        ? 1 - spec.priceShockPct / 100
        : 1 + spec.priceShockPct / 100;
    const depthFactor = 1 - spec.depthHaircutPct / 100;

    const stressedMark = roundTo(markPrice * priceFactor, 6);
    const stressedMid = roundTo(effectiveMid * priceFactor, 6);
    const stressedLevels: PhoenixOrderbookLevel[] = closingLevels.map(
      ([p, s]) => [p * priceFactor, s * depthFactor],
    );

    const walk = walkOrderBookForClose({
      side: req.side,
      levels: stressedLevels,
      targetBaseSize: baseSize,
      midPrice: stressedMid,
      markPrice: stressedMark,
      takerFeeRate: snapshot.risk_parameters.taker_fee_rate,
    });

    const stressedNotional = roundTo(baseSize * stressedMark, 2);
    const stressedPnl = roundTo(
      req.side === "long"
        ? (stressedMark - entryPrice) * baseSize
        : (entryPrice - stressedMark) * baseSize,
      2,
    );
    const stressedEquity = roundTo(collateralUsd + stressedPnl, 2);
    const estMmUsd = roundTo(stressedNotional * mmrFraction, 2);
    const bufferUsd = roundTo(stressedEquity - estMmUsd, 2);
    const bufferPctNotional =
      stressedNotional > 0
        ? roundTo((bufferUsd / stressedNotional) * 100, 2)
        : 0;

    const mmStatus: StressScenarioResult["illustrative_maintenance_margin"]["status"] =
      bufferUsd <= 0
        ? "BELOW_ILLUSTRATIVE_MM"
        : bufferPctNotional < 3
          ? "NEAR_ILLUSTRATIVE_MM"
          : "ABOVE_ILLUSTRATIVE_MM";

    return {
      scenario_id: spec.id,
      label: spec.label,
      description: spec.description,
      is_hypothetical_estimate: true,
      assumptions: {
        adverse_price_move_pct: spec.priceShockPct,
        book_depth_haircut_pct: spec.depthHaircutPct,
      },
      stressed_mark_price: stressedMark,
      stressed_position_notional_usd: stressedNotional,
      stressed_unrealized_pnl_usd: stressedPnl,
      stressed_coverage_pct: walk.coverage_pct,
      stressed_sufficient_visible_depth: walk.sufficient_visible_depth,
      stressed_vwap_close_price: walk.vwap_close_price,
      stressed_close_cost_vs_mid_bps: walk.close_cost_vs_mid_bps,
      stressed_total_exit_friction_usd: walk.total_estimated_exit_friction_usd,
      stressed_estimated_equity_usd: stressedEquity,
      illustrative_maintenance_margin: {
        single_position_illustrative_only: true,
        estimated_maintenance_margin_usd: estMmUsd,
        estimated_buffer_above_maintenance_usd: bufferUsd,
        estimated_buffer_pct_of_notional: bufferPctNotional,
        status: mmStatus,
      },
    };
  });

  // Traceable qualitative resilience dimensions (ZERO synthetic 0-100 risk score)
  const overallVerdict: PerpsExitAssessmentResult["resilience_assessment"]["overall_liquidity_verdict"] =
    closingLevels.length === 0
      ? "NO_CLOSING_BOOK_DEPTH"
      : baseWalk.sufficient_visible_depth
        ? "SUFFICIENT_VISIBLE_BOOK_DEPTH"
        : "PARTIAL_VISIBLE_BOOK_DEPTH";

  const costBps = baseWalk.total_estimated_exit_friction_bps;
  const costStatus: ExitResilienceDimension["status"] =
    !baseWalk.sufficient_visible_depth
      ? "CRITICAL_RISK"
      : costBps === null
        ? "INFO"
        : costBps <= 15
          ? "FAVORABLE"
          : costBps <= 50
            ? "MODERATE"
            : "ELEVATED_RISK";

  const concStatus: ExitResilienceDimension["status"] =
    concentration.classification === "THIN_BOOK"
      ? "CRITICAL_RISK"
      : concentration.classification === "HIGH_TOP_LEVEL_CONCENTRATION"
        ? "ELEVATED_RISK"
        : concentration.classification === "MODERATE_CONCENTRATION"
          ? "MODERATE"
          : "FAVORABLE";

  const size2x = sizeCurve.find((s) => s.multiplier === 2.0);
  const sharpStress = stressScenarios[1]!;
  const stressStatus: ExitResilienceDimension["status"] =
    !sharpStress.stressed_sufficient_visible_depth ||
    sharpStress.illustrative_maintenance_margin.status ===
      "BELOW_ILLUSTRATIVE_MM"
      ? "CRITICAL_RISK"
      : sharpStress.illustrative_maintenance_margin.status ===
            "NEAR_ILLUSTRATIVE_MM" ||
          (sharpStress.stressed_close_cost_vs_mid_bps ?? 0) > 50
        ? "ELEVATED_RISK"
        : "MODERATE";

  const dimensions: ExitResilienceDimension[] = [
    {
      key: "book_coverage",
      label: "Visible Closing Book Coverage",
      status: baseWalk.sufficient_visible_depth ? "FAVORABLE" : "CRITICAL_RISK",
      headline_value: `${baseWalk.coverage_pct}% ($${baseWalk.estimated_close_notional_usd.toLocaleString("en-US")})`,
      explanation: baseWalk.sufficient_visible_depth
        ? `Current visible ${concentration.closing_side} book covers 100% of the hypothetical $${req.notional_usd.toLocaleString("en-US")} close across ${baseWalk.levels_consumed} price level(s).`
        : `Visible ${concentration.closing_side} book only covers ${baseWalk.coverage_pct}% of the hypothetical position ($${baseWalk.unfilled_notional_usd_at_mark.toLocaleString("en-US")} unfilled across all ${closingLevels.length} visible levels).`,
    },
    {
      key: "estimated_close_cost",
      label: "Estimated Close Cost (Spread + Book Walk + Taker Fee)",
      status: costStatus,
      headline_value:
        costBps !== null
          ? `${costBps} bps ($${(baseWalk.total_estimated_exit_friction_usd ?? 0).toLocaleString("en-US")})`
          : "N/A",
      explanation: `Includes ${baseWalk.close_cost_vs_mid_bps ?? "N/A"} bps estimated book-walk & half-spread vs. mid plus Phoenix's verified ${baseWalk.estimated_taker_fee_bps} bps taker fee.`,
    },
    {
      key: "book_concentration",
      label: "Order-Book Level Concentration",
      status: concStatus,
      headline_value: `Top 3 levels: ${concentration.top_3_levels_share_pct}%`,
      explanation: concentration.rationale,
    },
    {
      key: "size_and_stress",
      label: "Size Sensitivity & Stress Fragility",
      status: stressStatus,
      headline_value:
        size2x?.total_estimated_exit_friction_bps !== null &&
        size2x?.total_estimated_exit_friction_bps !== undefined
          ? `2× size: ${size2x.total_estimated_exit_friction_bps} bps`
          : `2× cov: ${size2x?.coverage_pct ?? 0}%`,
      explanation: `Under a hypothetical ${req.side === "long" ? "-12%" : "+12%"} adverse shock with 50% thinner depth, visible coverage is ${sharpStress.stressed_coverage_pct}% and illustrative single-position equity is $${sharpStress.stressed_estimated_equity_usd.toLocaleString("en-US")}.`,
    },
    {
      key: "data_freshness",
      label: "Data Freshness & Provenance",
      status:
        snapshot.data_freshness.freshness_status === "live"
          ? "FAVORABLE"
          : "ELEVATED_RISK",
      headline_value: `${snapshot.data_freshness.freshness_status.toUpperCase()} · Slot ${snapshot.orderbook_slot}`,
      explanation: `Read-only Phoenix snapshot fetched ${snapshot.data_freshness.fetched_at_utc} (${snapshot.data_freshness.age_seconds}s ago).${snapshot.data_freshness.upstream_warning ? ` ${snapshot.data_freshness.upstream_warning}` : ""}`,
    },
  ];

  const mainRisks: string[] = [];
  if (!baseWalk.sufficient_visible_depth) {
    mainRisks.push(
      `Insufficient visible order-book depth: current Phoenix ${concentration.closing_side} book leaves ~$${baseWalk.unfilled_notional_usd_at_mark.toLocaleString("en-US")} (${roundTo(100 - baseWalk.coverage_pct, 2)}%) unfilled.`,
    );
  }
  if (
    concentration.classification === "HIGH_TOP_LEVEL_CONCENTRATION" ||
    concentration.classification === "THIN_BOOK"
  ) {
    mainRisks.push(
      `Order-book concentration risk: top 3 ${concentration.closing_side} levels hold ${concentration.top_3_levels_share_pct}% of visible liquidity ($${concentration.top_3_levels_usd.toLocaleString("en-US")}).`,
    );
  }
  if (
    concentration.position_share_of_visible_book_pct !== null &&
    concentration.position_share_of_visible_book_pct >= 20
  ) {
    mainRisks.push(
      `Large footprint: this position equals ${concentration.position_share_of_visible_book_pct}% of the entire visible Phoenix ${concentration.closing_side} book.`,
    );
  }
  const breachedStress = stressScenarios.find(
    (s) => s.illustrative_maintenance_margin.status === "BELOW_ILLUSTRATIVE_MM",
  );
  if (breachedStress) {
    mainRisks.push(
      `Margin fragility under stress: under the hypothetical ${breachedStress.label} (${breachedStress.assumptions.adverse_price_move_pct}% adverse move), illustrative single-position equity ($${breachedStress.stressed_estimated_equity_usd.toLocaleString("en-US")}) falls below the illustrative maintenance margin ($${breachedStress.illustrative_maintenance_margin.estimated_maintenance_margin_usd.toLocaleString("en-US")}).`,
    );
  }
  if (snapshot.data_freshness.freshness_status !== "live") {
    mainRisks.push(
      `Stale snapshot warning: data is served from cache (${snapshot.data_freshness.age_seconds}s old) due to upstream connectivity issues.`,
    );
  }
  mainRisks.push(
    "Displayed book depth is not a guaranteed fill: resting Phoenix limit orders can cancel or reprice before execution.",
  );

  const summary = baseWalk.sufficient_visible_depth
    ? `At live Phoenix slot ${snapshot.orderbook_slot}, visible ${concentration.closing_side} depth ($${concentration.total_visible_closing_depth_usd.toLocaleString("en-US")}) covers 100% of a hypothetical $${req.notional_usd.toLocaleString("en-US")} ${req.side.toUpperCase()} ${snapshot.symbol} close across ${baseWalk.levels_consumed} level(s), with an estimated VWAP close of $${baseWalk.vwap_close_price} and total estimated exit friction of ${baseWalk.total_estimated_exit_friction_bps ?? "N/A"} bps ($${(baseWalk.total_estimated_exit_friction_usd ?? 0).toLocaleString("en-US")}, including ${baseWalk.estimated_taker_fee_bps} bps taker fee). Displayed order-book depth does not guarantee realized fills.`
    : `At live Phoenix slot ${snapshot.orderbook_slot}, visible ${concentration.closing_side} depth ($${concentration.total_visible_closing_depth_usd.toLocaleString("en-US")}) covers only ${baseWalk.coverage_pct}% of a hypothetical $${req.notional_usd.toLocaleString("en-US")} ${req.side.toUpperCase()} ${snapshot.symbol} close — leaving ~$${baseWalk.unfilled_notional_usd_at_mark.toLocaleString("en-US")} unfilled across all ${closingLevels.length} visible levels.`;

  return {
    assessment_kind: "PERPS_EXIT_INTELLIGENCE",
    source: "PHOENIX_PERPS_PUBLIC_REST_API",
    read_only: true,
    execution_verified: false,
    market: snapshot.market,
    market_context: {
      symbol: snapshot.symbol,
      mark_price: snapshot.mark_price,
      mark_price_slot: snapshot.mark_price_slot,
      orderbook_slot: snapshot.orderbook_slot,
      best_bid: snapshot.best_bid,
      best_ask: snapshot.best_ask,
      mid_price: snapshot.mid_price,
      spread_bps: snapshot.spread_bps,
      funding: snapshot.funding,
      risk_parameters: snapshot.risk_parameters,
    },
    data_freshness: snapshot.data_freshness,
    position: {
      side: req.side,
      closing_action: req.side === "long" ? "SELL_INTO_BIDS" : "BUY_FROM_ASKS",
      notional_usd: roundTo(req.notional_usd, 2),
      base_size: roundTo(baseSize, 6),
      entry_price: roundTo(entryPrice, 6),
      entry_price_assumed_mark: entryAssumedMark,
      collateral_usd: roundTo(collateralUsd, 2),
      implied_leverage: impliedLeverage,
      collateral_assumption_note: collateralNote,
      current_unrealized_pnl_usd: currentUnrealizedPnl,
    },
    exit_execution_estimate: baseWalk,
    depth_ladder: depthLadder,
    orderbook_concentration: concentration,
    size_sensitivity_curve: sizeCurve,
    stress_scenarios: stressScenarios,
    resilience_assessment: {
      no_synthetic_score_statement:
        "EXITIQ deliberately reports traceable liquidity, cost, concentration, stress, and freshness dimensions rather than a synthetic 0–100 risk score.",
      overall_liquidity_verdict: overallVerdict,
      plain_language_summary: summary,
      dimensions,
      main_risks: mainRisks,
    },
    disclaimers: {
      execution: PERPS_EXECUTION_DISCLAIMER,
      margin: PERPS_MARGIN_DISCLAIMER,
      stress: PERPS_STRESS_DISCLAIMER,
    },
  };
}
