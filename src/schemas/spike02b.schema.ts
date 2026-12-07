import { z } from "zod";
import {
  BASE58_MINT_REGEX,
  Base58MintSchema,
  DECIMAL_STRING_REGEX,
  PositiveBaseUnitAmountSchema,
  QuoteObservationSchema,
  computeImpliedRate,
  computeRateDeltaBps,
  formatBaseUnits,
} from "./jupiter.schema.js";
import {
  AbortReasonSchema,
  DEFAULT_MAX_REF_DRIFT_BPS,
  DEFAULT_MAX_REF_DRIFT_BPS_HUNDREDTHS,
  QuoteRoleSchema,
  SizeSummaryStatsSchema,
  SweepSummarySchema,
  computeExactBracketSensitivity,
  computeExactPercentileBps,
  computeQuoteMidpointEpochMs,
  computeUsdRefDeviationBps,
  divideBigIntHalfUp,
  parseDecimalToScaledBigInt,
  type AbortReason,
  type QuoteRole,
  type SizeSummaryStats,
  type SweepSummary,
} from "./spike02a.schema.js";

/**
 * Approved Technical Spike 02B (Option B — Strictly Jupiter-Only) constants.
 * Pair: JUP -> USDC (6 decimals -> 6 decimals), 8 chained alternating sweeps,
 * 13 Jupiter requests per sweep = 104 planned requests, 3-minute inter-sweep
 * pause, unauthenticated, zero Pyth requests, hard 200-attempt ceiling.
 */
export const SPIKE02B_JUP_MINT =
  "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
export const SPIKE02B_USDC_MINT =
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SPIKE02B_JUP_DECIMALS = 6;
export const SPIKE02B_USDC_DECIMALS = 6;

export const SPIKE02B_REFERENCE_AMOUNT_BASE_UNITS = "50000000"; // 50 JUP
export const SPIKE02B_TARGET_LADDER_BASE_UNITS = [
  "50000000", // 50 JUP (null calibration reference)
  "500000000", // 500 JUP
  "5000000000", // 5,000 JUP
  "50000000000", // 50,000 JUP
  "125000000000", // 125,000 JUP
  "250000000000", // 250,000 JUP
] as const;

export const SPIKE02B_SWEEP_COUNT = 8;
export const SPIKE02B_REQUESTS_PER_SWEEP =
  SPIKE02B_TARGET_LADDER_BASE_UNITS.length * 2 + 1; // 13
export const SPIKE02B_PLANNED_REQUESTS =
  SPIKE02B_SWEEP_COUNT * SPIKE02B_REQUESTS_PER_SWEEP; // 104
export const SPIKE02B_INTER_SWEEP_DELAY_MS = 180_000; // 3 minutes
export const SPIKE02B_HARD_MAX_HTTP_ATTEMPTS = 200;

export const SPIKE02B_DEFAULT_MAX_BRACKET_SPAN_MS = 12_000;
export const SPIKE02B_DEFAULT_MAX_REF_DRIFT_BPS = DEFAULT_MAX_REF_DRIFT_BPS;
export const SPIKE02B_DEFAULT_MAX_REF_DRIFT_BPS_HUNDREDTHS =
  DEFAULT_MAX_REF_DRIFT_BPS_HUNDREDTHS;

export type { AbortReason, QuoteRole, SizeSummaryStats, SweepSummary };

export const Spike02BRawObservationSchema = QuoteObservationSchema.extend({
  run_id: z.string().uuid(),
  sweep_index: z.number().int().min(0),
  sequence_index: z.number().int().min(0),
  quote_role: QuoteRoleSchema,
  attempt_count: z.number().int().min(1),
});
export type Spike02BRawObservation = z.infer<
  typeof Spike02BRawObservationSchema
>;

/**
 * Positive per-quote route-type classification (never inferred from missing fields).
 */
export const QuoteRouteTypeSchema = z.enum([
  "rfq",
  "non_rfq_metis",
  "unidentifiable",
]);
export type QuoteRouteType = z.infer<typeof QuoteRouteTypeSchema>;

/**
 * 5-way reference stability classification for `(R_pre, R_post)`:
 * 1. `same_router_same_maker`: confirmed RFQ, same router, same identifiable maker
 * 2. `same_router_non_rfq`: confirmed non-RFQ Metis (`swapType === "aggregator"` + non-empty routePlan), `maker_identity = NOT_APPLICABLE`
 * 3. `same_router_different_maker`: confirmed RFQ, same router, different identifiable makers (no interpolation)
 * 4. `different_router`: different top-level routers (no interpolation)
 * 5. `unidentifiable_route_or_maker`: unidentifiable route type or missing/invalid RFQ maker (no interpolation)
 */
export const RefStabilityClassSchema = z.enum([
  "same_router_same_maker",
  "same_router_non_rfq",
  "same_router_different_maker",
  "different_router",
  "unidentifiable_route_or_maker",
]);
export type RefStabilityClass = z.infer<typeof RefStabilityClassSchema>;

/**
 * Separate analysis population assignment. Population A (`rfq_maker_stable`)
 * and Population B (`non_rfq_metis`) are NEVER silently pooled together.
 */
export const AnalysisPopulationSchema = z.enum([
  "rfq_maker_stable",
  "non_rfq_metis",
  "excluded",
]);
export type AnalysisPopulation = z.infer<typeof AnalysisPopulationSchema>;

export const TargetVenueClassSchema = z.enum([
  "matched_router_and_maker",
  "matched_router_different_maker",
  "matched_non_rfq_metis",
  "target_router_switched",
  "target_unidentifiable",
  "reference_unstable",
]);
export type TargetVenueClass = z.infer<typeof TargetVenueClassSchema>;

export const Spike02BBracketStatusSchema = z.enum([
  "computed",
  "incomplete_quote",
  "unstable_reference",
  "invalid_timing",
]);
export type Spike02BBracketStatus = z.infer<typeof Spike02BBracketStatusSchema>;

export const Spike02BBracketQualitySchema = z.enum([
  "clean",
  "high_drift",
  "degraded_span",
  "router_instability_ref",
  "maker_instability_ref",
  "unidentifiable_route_or_maker_ref",
  "excluded_incomplete",
  "excluded_invalid_timing",
]);
export type Spike02BBracketQuality = z.infer<
  typeof Spike02BBracketQualitySchema
>;

export const Spike02BBracketSchema = z.object({
  run_id: z.string().uuid(),
  sweep_index: z.number().int().min(0),
  bracket_id: z.string().uuid(),
  is_null_control: z.boolean(),
  target_size_base_units: PositiveBaseUnitAmountSchema,
  target_size_human: z.string().min(1),
  ref_size_base_units: PositiveBaseUnitAmountSchema,
  ref_pre_observation_id: z.string().uuid(),
  target_observation_id: z.string().uuid(),
  ref_post_observation_id: z.string().uuid(),
  ref_pre_midpoint_utc: z.string().datetime({ offset: true }).nullable(),
  target_midpoint_utc: z.string().datetime({ offset: true }).nullable(),
  ref_post_midpoint_utc: z.string().datetime({ offset: true }).nullable(),
  bracket_span_ms: z.number().int().min(0).nullable(),
  interpolation_alpha: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  /** Diagnostic-only flag: true when alpha < 0.35 or alpha > 0.65. Never adjusts quote values. */
  alpha_skew_flag: z.boolean().nullable(),
  ref_pre_router: z.string().min(1).nullable(),
  target_router: z.string().min(1).nullable(),
  ref_post_router: z.string().min(1).nullable(),
  ref_pre_maker_identity: z.string().min(1).nullable(),
  target_maker_identity: z.string().min(1).nullable(),
  ref_post_maker_identity: z.string().min(1).nullable(),
  ref_maker_identity: z.string().min(1).nullable(),
  ref_stability_class: RefStabilityClassSchema.nullable(),
  analysis_population: AnalysisPopulationSchema,
  target_venue_class: TargetVenueClassSchema.nullable(),
  target_swap_type: z.string().min(1).nullable(),
  target_primary_venue_label: z.string().min(1).nullable(),
  ref_pre_rate: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  target_rate: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  ref_post_rate: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  interpolated_ref_rate: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  ref_drift_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  bracketed_sensitivity_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  /** Non-interpolated adjacent-reference diagnostic: target vs R_pre (bps). */
  raw_target_vs_ref_pre_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  /** Non-interpolated adjacent-reference diagnostic: target vs R_post (bps). */
  raw_target_vs_ref_post_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  provider_price_impact: z.string().nullable(),
  usd_ref_deviation_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  target_fee_bps: z.number().int().min(0).max(10_000).nullable(),
  target_accounting_discrepancy_count: z.number().int().min(0),
  bracket_status: Spike02BBracketStatusSchema,
  bracket_quality: Spike02BBracketQualitySchema,
  exclusion_reason: z.string().min(1).nullable(),
});
export type Spike02BBracket = z.infer<typeof Spike02BBracketSchema>;

export const Spike02BRawArtifactSchema = z.object({
  experiment: z.string().min(1),
  spike_id: z.literal("TECHNICAL_SPIKE_02B"),
  option: z.literal("OPTION_B_JUPITER_ONLY"),
  methodology_note: z.string().min(1),
  provider: z.literal("Jupiter Swap API V2"),
  endpoint: z.string().url(),
  input_mint: Base58MintSchema,
  output_mint: Base58MintSchema,
  input_decimals: z.literal(6),
  output_decimals: z.literal(6),
  read_only: z.literal(true),
  taker_supplied: z.literal(false),
  api_key_configured: z.literal(false),
  pyth_enabled: z.literal(false),
  routing_mode: z.literal("default_meta_routing_only"),
  run_id: z.string().uuid(),
  prng_seed: z.number().int().min(0),
  sweeps_planned: z.number().int().min(1).max(SPIKE02B_SWEEP_COUNT),
  sweeps_completed: z.number().int().min(0),
  planned_requests: z.number().int().min(1).max(SPIKE02B_PLANNED_REQUESTS),
  total_http_attempts: z.number().int().min(0),
  hard_max_http_attempts: z
    .number()
    .int()
    .min(1)
    .max(SPIKE02B_HARD_MAX_HTTP_ATTEMPTS),
  min_interval_ms: z.number().int().min(2_500),
  inter_sweep_delay_ms: z.number().int().min(0),
  started_at_utc: z.string().datetime({ offset: true }),
  finished_at_utc: z.string().datetime({ offset: true }),
  abort_reason: AbortReasonSchema.nullable(),
  observations: z.array(Spike02BRawObservationSchema),
});
export type Spike02BRawArtifact = z.infer<typeof Spike02BRawArtifactSchema>;

export const Spike02BBracketsArtifactSchema = z.object({
  experiment: z.string().min(1),
  spike_id: z.literal("TECHNICAL_SPIKE_02B"),
  option: z.literal("OPTION_B_JUPITER_ONLY"),
  methodology_note: z.string().min(1),
  rounding_policy: z.string().min(1),
  run_id: z.string().uuid(),
  prng_seed: z.number().int().min(0),
  endpoint: z.string().url(),
  input_mint: Base58MintSchema,
  output_mint: Base58MintSchema,
  input_decimals: z.literal(6),
  output_decimals: z.literal(6),
  read_only: z.literal(true),
  taker_supplied: z.literal(false),
  api_key_configured: z.literal(false),
  pyth_enabled: z.literal(false),
  routing_mode: z.literal("default_meta_routing_only"),
  max_bracket_span_ms: z.number().int().min(1),
  max_ref_drift_bps: z.string().regex(DECIMAL_STRING_REGEX),
  sweeps_planned: z.number().int().min(1).max(SPIKE02B_SWEEP_COUNT),
  sweeps_completed: z.number().int().min(0),
  planned_requests: z.number().int().min(1).max(SPIKE02B_PLANNED_REQUESTS),
  total_http_attempts: z.number().int().min(0),
  hard_max_http_attempts: z
    .number()
    .int()
    .min(1)
    .max(SPIKE02B_HARD_MAX_HTTP_ATTEMPTS),
  started_at_utc: z.string().datetime({ offset: true }),
  finished_at_utc: z.string().datetime({ offset: true }),
  abort_reason: AbortReasonSchema.nullable(),
  /** Population A: strictly RFQ maker-stable (`same_router_same_maker`). */
  summary_by_size_rfq_maker_stable: z.array(SizeSummaryStatsSchema),
  /** Population B: strictly confirmed non-RFQ Metis (`same_router_non_rfq`, `maker_identity = NOT_APPLICABLE`). */
  summary_by_size_non_rfq_metis: z.array(SizeSummaryStatsSchema),
  sweep_summaries: z.array(SweepSummarySchema),
  brackets: z.array(Spike02BBracketSchema),
});
export type Spike02BBracketsArtifact = z.infer<
  typeof Spike02BBracketsArtifactSchema
>;

export interface IdentifiedQuoteVenue {
  routeType: QuoteRouteType;
  /** Base58 maker address for confirmed RFQ, `"NOT_APPLICABLE"` for confirmed non-RFQ Metis, `"UNIDENTIFIABLE"` otherwise. */
  makerIdentity: string;
  swapType: string | null;
  primaryVenueLabel: string | null;
}

/**
 * Positively classifies a single usable quote's route type and maker identity.
 * NEVER infers maker stability or non-RFQ status from missing fields.
 */
export function identifyQuoteVenue(
  obs: Pick<
    Spike02BRawObservation,
    "router" | "route_plan" | "unknown_fields"
  >,
): IdentifiedQuoteVenue {
  const rawSwapType = obs.unknown_fields.swapType;
  const swapType =
    typeof rawSwapType === "string" && rawSwapType.trim().length > 0
      ? rawSwapType.trim().toLowerCase()
      : null;

  const rawMaker = obs.unknown_fields.maker;
  const validMaker =
    typeof rawMaker === "string" && BASE58_MINT_REGEX.test(rawMaker.trim())
      ? rawMaker.trim()
      : null;

  const primaryVenueLabel =
    obs.route_plan &&
    obs.route_plan.length > 0 &&
    typeof obs.route_plan[0]?.swapInfo?.label === "string" &&
    obs.route_plan[0].swapInfo.label.trim().length > 0
      ? obs.route_plan[0].swapInfo.label.trim()
      : null;

  // 1. Confirmed non-RFQ Metis: requires positive router === "metis",
  //    positive swapType === "aggregator", AND non-empty route_plan.
  if (
    obs.router === "metis" &&
    swapType === "aggregator" &&
    Array.isArray(obs.route_plan) &&
    obs.route_plan.length > 0
  ) {
    return {
      routeType: "non_rfq_metis",
      makerIdentity: "NOT_APPLICABLE",
      swapType,
      primaryVenueLabel,
    };
  }

  // 2. Confirmed RFQ with identifiable maker: requires positive RFQ indicator
  //    (`swapType === "rfq"` or `router === "jupiterz"`) AND valid Base58 maker.
  if (
    (swapType === "rfq" || obs.router === "jupiterz") &&
    validMaker !== null
  ) {
    // Reject contradictory swapType if router === "jupiterz" but swapType is missing.
    if (swapType === "rfq") {
      return {
        routeType: "rfq",
        makerIdentity: validMaker,
        swapType,
        primaryVenueLabel,
      };
    }
  }

  // 3. Any missing swapType, missing RFQ maker, or unrecognized route type is UNIDENTIFIABLE.
  return {
    routeType: "unidentifiable",
    makerIdentity: "UNIDENTIFIABLE",
    swapType,
    primaryVenueLabel,
  };
}

function isUsableQuote(obs: Spike02BRawObservation): boolean {
  return (
    obs.http_status === 200 &&
    obs.output_amount_base_units !== null &&
    obs.router !== null &&
    (obs.data_completeness === "complete" || obs.data_completeness === "partial")
  );
}

function describeFailureReason(
  label: "ref_pre" | "target" | "ref_post",
  obs: Spike02BRawObservation,
): string {
  if (obs.data_completeness === "invalid") {
    return `${label}_validation_invalid`;
  }
  if (obs.http_status !== null && obs.http_status !== 200) {
    return `${label}_http_${obs.http_status}`;
  }
  return `${label}_network_error`;
}

/**
 * Evaluates a single Spike 02B (`JUP -> USDC`, 6 -> 6 decimals) bracket using
 * strict 5-way router & RFQ-maker stability rules, 12,000 ms span gate,
 * 25.00 bps drift gate, diagnostic-only `alpha_skew_flag`, and non-interpolated
 * adjacent-reference diagnostics.
 *
 * Strictly prohibits interpolation across missing quotes, different routers,
 * different RFQ makers, unidentifiable routes/makers, or non-monotonic timestamps.
 */
export function evaluateSpike02BBracket(params: {
  runId: string;
  sweepIndex: number;
  bracketId: string;
  refPre: Spike02BRawObservation;
  target: Spike02BRawObservation;
  refPost: Spike02BRawObservation;
  maxBracketSpanMs?: number;
  maxRefDriftBpsHundredths?: bigint;
}): Spike02BBracket {
  const maxBracketSpanMs =
    params.maxBracketSpanMs ?? SPIKE02B_DEFAULT_MAX_BRACKET_SPAN_MS;
  const maxRefDriftBpsHundredths =
    params.maxRefDriftBpsHundredths ??
    SPIKE02B_DEFAULT_MAX_REF_DRIFT_BPS_HUNDREDTHS;

  const { refPre, target, refPost } = params;
  const isNullControl =
    target.input_amount_base_units === refPre.input_amount_base_units;

  const tPreMs = computeQuoteMidpointEpochMs(refPre);
  const tTargetMs = computeQuoteMidpointEpochMs(target);
  const tPostMs = computeQuoteMidpointEpochMs(refPost);

  const refPreRate =
    refPre.output_amount_base_units !== null
      ? computeImpliedRate({
          inputAmountBaseUnits: refPre.input_amount_base_units,
          outputAmountBaseUnits: refPre.output_amount_base_units,
          inputDecimals: SPIKE02B_JUP_DECIMALS,
          outputDecimals: SPIKE02B_USDC_DECIMALS,
          precision: 6,
        })
      : null;

  const targetRate =
    target.output_amount_base_units !== null
      ? computeImpliedRate({
          inputAmountBaseUnits: target.input_amount_base_units,
          outputAmountBaseUnits: target.output_amount_base_units,
          inputDecimals: SPIKE02B_JUP_DECIMALS,
          outputDecimals: SPIKE02B_USDC_DECIMALS,
          precision: 6,
        })
      : null;

  const refPostRate =
    refPost.output_amount_base_units !== null
      ? computeImpliedRate({
          inputAmountBaseUnits: refPost.input_amount_base_units,
          outputAmountBaseUnits: refPost.output_amount_base_units,
          inputDecimals: SPIKE02B_JUP_DECIMALS,
          outputDecimals: SPIKE02B_USDC_DECIMALS,
          precision: 6,
        })
      : null;

  // Non-interpolated adjacent-reference diagnostics computed whenever both legs are valid quotes.
  const rawTargetVsRefPreBps =
    isUsableQuote(refPre) && isUsableQuote(target)
      ? computeRateDeltaBps({
          referenceIn: refPre.input_amount_base_units,
          referenceOut: refPre.output_amount_base_units!,
          comparisonIn: target.input_amount_base_units,
          comparisonOut: target.output_amount_base_units!,
          precision: 2,
        })
      : null;

  const rawTargetVsRefPostBps =
    isUsableQuote(refPost) && isUsableQuote(target)
      ? computeRateDeltaBps({
          referenceIn: refPost.input_amount_base_units,
          referenceOut: refPost.output_amount_base_units!,
          comparisonIn: target.input_amount_base_units,
          comparisonOut: target.output_amount_base_units!,
          precision: 2,
        })
      : null;

  const refPreVenue = isUsableQuote(refPre) ? identifyQuoteVenue(refPre) : null;
  const targetVenue = isUsableQuote(target) ? identifyQuoteVenue(target) : null;
  const refPostVenue = isUsableQuote(refPost)
    ? identifyQuoteVenue(refPost)
    : null;

  const usdRefDeviationBps = computeUsdRefDeviationBps(target.unknown_fields, 2);

  const baseFields = {
    run_id: params.runId,
    sweep_index: params.sweepIndex,
    bracket_id: params.bracketId,
    is_null_control: isNullControl,
    target_size_base_units: target.input_amount_base_units,
    target_size_human: formatBaseUnits(
      target.input_amount_base_units,
      SPIKE02B_JUP_DECIMALS,
      true,
    ),
    ref_size_base_units: refPre.input_amount_base_units,
    ref_pre_observation_id: refPre.observation_id,
    target_observation_id: target.observation_id,
    ref_post_observation_id: refPost.observation_id,
    ref_pre_midpoint_utc:
      tPreMs !== null ? new Date(tPreMs).toISOString() : null,
    target_midpoint_utc:
      tTargetMs !== null ? new Date(tTargetMs).toISOString() : null,
    ref_post_midpoint_utc:
      tPostMs !== null ? new Date(tPostMs).toISOString() : null,
    bracket_span_ms:
      tPreMs !== null && tPostMs !== null && tPostMs >= tPreMs
        ? tPostMs - tPreMs
        : null,
    ref_pre_router: refPre.router,
    target_router: target.router,
    ref_post_router: refPost.router,
    ref_pre_maker_identity: refPreVenue ? refPreVenue.makerIdentity : null,
    target_maker_identity: targetVenue ? targetVenue.makerIdentity : null,
    ref_post_maker_identity: refPostVenue ? refPostVenue.makerIdentity : null,
    target_swap_type: targetVenue ? targetVenue.swapType : null,
    target_primary_venue_label: targetVenue
      ? targetVenue.primaryVenueLabel
      : null,
    ref_pre_rate: refPreRate,
    target_rate: targetRate,
    ref_post_rate: refPostRate,
    raw_target_vs_ref_pre_bps: rawTargetVsRefPreBps,
    raw_target_vs_ref_post_bps: rawTargetVsRefPostBps,
    provider_price_impact: target.price_impact,
    usd_ref_deviation_bps: usdRefDeviationBps,
    target_fee_bps: target.fee_bps,
    target_accounting_discrepancy_count: target.accounting_observations.length,
  };

  // Gate 1: All three quotes must be usable (never interpolate across missing/failed quotes).
  const missingReasons: string[] = [];
  if (!isUsableQuote(refPre)) {
    missingReasons.push(describeFailureReason("ref_pre", refPre));
  }
  if (!isUsableQuote(target)) {
    missingReasons.push(describeFailureReason("target", target));
  }
  if (!isUsableQuote(refPost)) {
    missingReasons.push(describeFailureReason("ref_post", refPost));
  }
  if (missingReasons.length > 0) {
    return Spike02BBracketSchema.parse({
      ...baseFields,
      interpolation_alpha: null,
      alpha_skew_flag: null,
      ref_maker_identity: null,
      ref_stability_class: null,
      analysis_population: "excluded",
      target_venue_class: null,
      interpolated_ref_rate: null,
      ref_drift_bps: null,
      bracketed_sensitivity_bps: null,
      bracket_status: "incomplete_quote",
      bracket_quality: "excluded_incomplete",
      exclusion_reason: missingReasons.join(";"),
    });
  }

  // Raw reference drift between R_pre and R_post.
  const refDriftBps = divideBigIntHalfUp(
    (BigInt(refPost.output_amount_base_units!) -
      BigInt(refPre.output_amount_base_units!)) *
      10_000n,
    BigInt(refPre.output_amount_base_units!),
    2,
  );

  // Gate 2: 5-way reference router & maker stability classification.
  let refStabilityClass: RefStabilityClass;
  let refMakerIdentity: string;
  let analysisPopulation: AnalysisPopulation = "excluded";

  if (refPre.router !== refPost.router) {
    refStabilityClass = "different_router";
    refMakerIdentity = "MISMATCH";
  } else if (
    refPreVenue!.routeType === "unidentifiable" ||
    refPostVenue!.routeType === "unidentifiable"
  ) {
    refStabilityClass = "unidentifiable_route_or_maker";
    refMakerIdentity = "UNIDENTIFIABLE";
  } else if (
    refPreVenue!.routeType === "non_rfq_metis" &&
    refPostVenue!.routeType === "non_rfq_metis"
  ) {
    refStabilityClass = "same_router_non_rfq";
    refMakerIdentity = "NOT_APPLICABLE";
    analysisPopulation = "non_rfq_metis";
  } else if (
    refPreVenue!.routeType === "rfq" &&
    refPostVenue!.routeType === "rfq"
  ) {
    if (refPreVenue!.makerIdentity === refPostVenue!.makerIdentity) {
      refStabilityClass = "same_router_same_maker";
      refMakerIdentity = refPreVenue!.makerIdentity;
      analysisPopulation = "rfq_maker_stable";
    } else {
      refStabilityClass = "same_router_different_maker";
      refMakerIdentity = "MISMATCH";
    }
  } else {
    refStabilityClass = "unidentifiable_route_or_maker";
    refMakerIdentity = "UNIDENTIFIABLE";
  }

  // Never interpolate across router changes, maker changes, or unidentifiable routes/makers.
  if (refStabilityClass === "different_router") {
    return Spike02BBracketSchema.parse({
      ...baseFields,
      interpolation_alpha: null,
      alpha_skew_flag: null,
      ref_maker_identity: refMakerIdentity,
      ref_stability_class: refStabilityClass,
      analysis_population: "excluded",
      target_venue_class: "reference_unstable",
      interpolated_ref_rate: null,
      ref_drift_bps: refDriftBps,
      bracketed_sensitivity_bps: null,
      bracket_status: "unstable_reference",
      bracket_quality: "router_instability_ref",
      exclusion_reason: `reference_router_switched:${refPre.router}->${refPost.router}`,
    });
  }

  if (refStabilityClass === "same_router_different_maker") {
    return Spike02BBracketSchema.parse({
      ...baseFields,
      interpolation_alpha: null,
      alpha_skew_flag: null,
      ref_maker_identity: refMakerIdentity,
      ref_stability_class: refStabilityClass,
      analysis_population: "excluded",
      target_venue_class: "reference_unstable",
      interpolated_ref_rate: null,
      ref_drift_bps: refDriftBps,
      bracketed_sensitivity_bps: null,
      bracket_status: "unstable_reference",
      bracket_quality: "maker_instability_ref",
      exclusion_reason: `reference_maker_switched:${refPreVenue!.makerIdentity}->${refPostVenue!.makerIdentity}`,
    });
  }

  if (refStabilityClass === "unidentifiable_route_or_maker") {
    return Spike02BBracketSchema.parse({
      ...baseFields,
      interpolation_alpha: null,
      alpha_skew_flag: null,
      ref_maker_identity: refMakerIdentity,
      ref_stability_class: refStabilityClass,
      analysis_population: "excluded",
      target_venue_class: "reference_unstable",
      interpolated_ref_rate: null,
      ref_drift_bps: refDriftBps,
      bracketed_sensitivity_bps: null,
      bracket_status: "unstable_reference",
      bracket_quality: "unidentifiable_route_or_maker_ref",
      exclusion_reason: `reference_route_or_maker_unidentifiable:${refPre.router}`,
    });
  }

  // Target venue attribution relative to stable reference population.
  let targetVenueClass: TargetVenueClass;
  if (targetVenue!.routeType === "unidentifiable") {
    targetVenueClass = "target_unidentifiable";
  } else if (target.router !== refPre.router) {
    targetVenueClass = "target_router_switched";
  } else if (refStabilityClass === "same_router_non_rfq") {
    targetVenueClass = "matched_non_rfq_metis";
  } else if (targetVenue!.makerIdentity === refPreVenue!.makerIdentity) {
    targetVenueClass = "matched_router_and_maker";
  } else {
    targetVenueClass = "matched_router_different_maker";
  }

  // Gate 3: Strict monotonic midpoint timestamp ordering required for interpolation.
  if (
    tPreMs === null ||
    tTargetMs === null ||
    tPostMs === null ||
    !(tPreMs < tTargetMs && tTargetMs < tPostMs)
  ) {
    return Spike02BBracketSchema.parse({
      ...baseFields,
      interpolation_alpha: null,
      alpha_skew_flag: null,
      ref_maker_identity: refMakerIdentity,
      ref_stability_class: refStabilityClass,
      analysis_population: "excluded",
      target_venue_class: targetVenueClass,
      interpolated_ref_rate: null,
      ref_drift_bps: refDriftBps,
      bracketed_sensitivity_bps: null,
      bracket_status: "invalid_timing",
      bracket_quality: "excluded_invalid_timing",
      exclusion_reason: "non_monotonic_midpoint_timestamps",
    });
  }

  // Exact BigInt interpolation and sensitivity using explicit 6-decimal JUP and 6-decimal USDC.
  const computed = computeExactBracketSensitivity({
    refSizeBaseUnits: refPre.input_amount_base_units,
    refPreOutBaseUnits: refPre.output_amount_base_units!,
    refPostOutBaseUnits: refPost.output_amount_base_units!,
    targetInBaseUnits: target.input_amount_base_units,
    targetOutBaseUnits: target.output_amount_base_units!,
    tPreMs,
    tTargetMs,
    tPostMs,
    inputDecimals: SPIKE02B_JUP_DECIMALS,
    outputDecimals: SPIKE02B_USDC_DECIMALS,
  });

  // Exact BigInt diagnostic-only alpha_skew_flag (alpha < 0.35 || alpha > 0.65).
  // Never adjusts or auto-corrects quote values or sensitivity.
  const w2 = BigInt(tTargetMs - tPreMs);
  const W = BigInt(tPostMs - tPreMs);
  const alphaSkewFlag = w2 * 100n < W * 35n || w2 * 100n > W * 65n;

  // Gate 4: 12,000 ms bracket span & 25.00 bps reference drift gates.
  const absDriftHundredths = (() => {
    const scaled = parseDecimalToScaledBigInt(computed.refDriftBps, 2);
    return scaled < 0n ? -scaled : scaled;
  })();

  let bracketQuality: Spike02BBracketQuality = "clean";
  let exclusionReason: string | null = null;

  if (computed.bracketSpanMs > maxBracketSpanMs) {
    bracketQuality = "degraded_span";
    exclusionReason = `bracket_span_exceeded:${computed.bracketSpanMs}ms>${maxBracketSpanMs}ms`;
  } else if (absDriftHundredths > maxRefDriftBpsHundredths) {
    bracketQuality = "high_drift";
    exclusionReason = `ref_drift_exceeded:${computed.refDriftBps}bps`;
  }

  return Spike02BBracketSchema.parse({
    ...baseFields,
    bracket_span_ms: computed.bracketSpanMs,
    interpolation_alpha: computed.interpolationAlpha,
    alpha_skew_flag: alphaSkewFlag,
    ref_maker_identity: refMakerIdentity,
    ref_stability_class: refStabilityClass,
    analysis_population: analysisPopulation,
    target_venue_class: targetVenueClass,
    interpolated_ref_rate: computed.interpolatedRefRate,
    ref_drift_bps: computed.refDriftBps,
    bracketed_sensitivity_bps: computed.bracketedSensitivityBps,
    bracket_status: "computed",
    bracket_quality: bracketQuality,
    exclusion_reason: exclusionReason,
  });
}

/**
 * Computes exploratory summary statistics strictly for a single isolated
 * analysis population (`"rfq_maker_stable"` OR `"non_rfq_metis"`), never
 * silently pooling RFQ and non-RFQ Metis populations together.
 */
export function summarizeSpike02BByPopulation(
  brackets: readonly Spike02BBracket[],
  population: "rfq_maker_stable" | "non_rfq_metis",
  ladderBaseUnits: readonly string[] = SPIKE02B_TARGET_LADDER_BASE_UNITS,
  refAmountBaseUnits: string = SPIKE02B_REFERENCE_AMOUNT_BASE_UNITS,
): SizeSummaryStats[] {
  return ladderBaseUnits.map((sizeBaseUnits) => {
    const allSizeGroup = brackets.filter(
      (b) => b.target_size_base_units === sizeBaseUnits,
    );
    const populationGroup = allSizeGroup.filter(
      (b) => b.analysis_population === population,
    );
    const computedInPopulation = populationGroup.filter(
      (b) =>
        b.bracket_status === "computed" && b.bracketed_sensitivity_bps !== null,
    );
    const cleanInPopulation = populationGroup.filter(
      (b) =>
        b.bracket_quality === "clean" && b.bracketed_sensitivity_bps !== null,
    );
    const excludedFromPopulationClean = allSizeGroup.filter(
      (b) =>
        b.analysis_population !== population || b.bracket_quality !== "clean",
    );

    const exclusionBreakdown: Record<string, number> = {};
    for (const b of excludedFromPopulationClean) {
      const reasonKey =
        b.analysis_population !== population && b.bracket_quality === "clean"
          ? `other_population:${b.analysis_population}`
          : b.bracket_quality;
      exclusionBreakdown[reasonKey] = (exclusionBreakdown[reasonKey] ?? 0) + 1;
    }

    const routerBreakdownClean: Record<string, number> = {};
    for (const b of cleanInPopulation) {
      const key = `${b.target_router ?? "unknown"}:${b.target_venue_class ?? "unknown"}`;
      routerBreakdownClean[key] = (routerBreakdownClean[key] ?? 0) + 1;
    }

    const sortedCleanHundredths = cleanInPopulation
      .map((b) => parseDecimalToScaledBigInt(b.bracketed_sensitivity_bps!, 2))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    const medianH = computeExactPercentileBps(sortedCleanHundredths, 50);
    const p25H = computeExactPercentileBps(sortedCleanHundredths, 25);
    const p75H = computeExactPercentileBps(sortedCleanHundredths, 75);
    const iqrH = p25H !== null && p75H !== null ? p75H - p25H : null;
    const minH =
      sortedCleanHundredths.length > 0 ? sortedCleanHundredths[0]! : null;
    const maxH =
      sortedCleanHundredths.length > 0
        ? sortedCleanHundredths[sortedCleanHundredths.length - 1]!
        : null;

    let meanStr: string | null = null;
    if (sortedCleanHundredths.length > 0) {
      let sum = 0n;
      for (const v of sortedCleanHundredths) {
        sum += v;
      }
      meanStr = divideBigIntHalfUp(
        sum,
        BigInt(sortedCleanHundredths.length) * 100n,
        2,
      );
    }

    return SizeSummaryStatsSchema.parse({
      target_size_base_units: sizeBaseUnits,
      target_size_human: formatBaseUnits(
        sizeBaseUnits,
        SPIKE02B_JUP_DECIMALS,
        true,
      ),
      is_null_control: sizeBaseUnits === refAmountBaseUnits,
      n_scheduled: allSizeGroup.length,
      n_valid_computed: computedInPopulation.length,
      n_clean: cleanInPopulation.length,
      n_excluded: excludedFromPopulationClean.length,
      exclusion_breakdown: exclusionBreakdown,
      router_breakdown_clean: routerBreakdownClean,
      median_bps: medianH !== null ? formatBaseUnits(medianH, 2, false) : null,
      p25_bps: p25H !== null ? formatBaseUnits(p25H, 2, false) : null,
      p75_bps: p75H !== null ? formatBaseUnits(p75H, 2, false) : null,
      iqr_bps: iqrH !== null ? formatBaseUnits(iqrH, 2, false) : null,
      min_bps: minH !== null ? formatBaseUnits(minH, 2, false) : null,
      max_bps: maxH !== null ? formatBaseUnits(maxH, 2, false) : null,
      mean_bps: meanStr,
    });
  });
}
