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
  DEFAULT_MAX_REF_DRIFT_BPS,
  DEFAULT_MAX_REF_DRIFT_BPS_HUNDREDTHS,
  computeExactBracketSensitivity,
  computeExactPercentileBps,
  computeQuoteMidpointEpochMs,
  computeUsdRefDeviationBps,
  divideBigIntHalfUp,
  parseDecimalToScaledBigInt,
} from "./spike02a.schema.js";

/**
 * Approved Technical Spike 02D constants (Independent Bracket Validation &
 * Cross-Asset Robustness — Design & Offline Implementation).
 */
export const SPIKE02D_USDC_MINT =
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SPIKE02D_USDC_DECIMALS = 6;

export const SPIKE02D_JUP_MINT =
  "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
export const SPIKE02D_JUP_DECIMALS = 6;

export const SPIKE02D_RAY_MINT =
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R";
export const SPIKE02D_RAY_DECIMALS = 6;

export const SPIKE02D_JITOSOL_MINT =
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
export const SPIKE02D_JITOSOL_DECIMALS = 9;

/** Known Jupiter embedded RFQ program/router AMM key observed in Spike 02B hybrids. */
export const JUPITER_RFQ_V2_AMM_KEY =
  "6GRNTzKpE51xwaMp1YGEcMUQPJWLmvLsNVyrkauqjcyK";

export const SPIKE02D_SWEEP_COUNT = 10;
export const SPIKE02D_TIERS_PER_SWEEP = 3;
export const SPIKE02D_QUOTES_PER_BRACKET = 3;
export const SPIKE02D_REQUESTS_PER_SWEEP =
  SPIKE02D_TIERS_PER_SWEEP * SPIKE02D_QUOTES_PER_BRACKET; // 9
export const SPIKE02D_PLANNED_REQUESTS_PER_ARM =
  SPIKE02D_SWEEP_COUNT * SPIKE02D_REQUESTS_PER_SWEEP; // 90
export const SPIKE02D_HARD_MAX_HTTP_ATTEMPTS_PER_ARM = 100;
export const SPIKE02D_COMBINED_PLANNED_REQUESTS = 180;
export const SPIKE02D_COMBINED_HARD_MAX_HTTP_ATTEMPTS = 200;
export const SPIKE02D_DEFAULT_MAX_RETRIES = 1;
export const SPIKE02D_INTER_SWEEP_DELAY_MS = 180_000; // 3 minutes
export const SPIKE02D_MAX_ARM_RUNTIME_MS = 45 * 60 * 1_000; // 45 minutes
export const SPIKE02D_DEFAULT_MAX_BRACKET_SPAN_MS = 12_000;
export const SPIKE02D_DEFAULT_MAX_REF_DRIFT_BPS = DEFAULT_MAX_REF_DRIFT_BPS;
export const SPIKE02D_DEFAULT_MAX_REF_DRIFT_BPS_HUNDREDTHS =
  DEFAULT_MAX_REF_DRIFT_BPS_HUNDREDTHS;

/** Mandatory neutral accounting wording retained per Spike 02D decision. */
export const SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT =
  "Observed quote accounting difference. Settlement interpretation not independently verified.";

export const Spike02DPairIdSchema = z.enum([
  "jup_usdc",
  "ray_usdc",
  "jitosol_usdc",
]);
export type Spike02DPairId = z.infer<typeof Spike02DPairIdSchema>;

export const Spike02DTierNameSchema = z.enum([
  "null_control",
  "intermediate",
  "large",
]);
export type Spike02DTierName = z.infer<typeof Spike02DTierNameSchema>;

export interface Spike02DPositionTier {
  tier: Spike02DTierName;
  amountBaseUnits: string;
  amountHuman: string;
}

export interface Spike02DPairConfig {
  pairId: Spike02DPairId;
  armLabel: string;
  inputSymbol: string;
  outputSymbol: "USDC";
  inputMint: string;
  outputMint: string;
  inputDecimals: number;
  outputDecimals: number;
  referenceAmountBaseUnits: string;
  tiers: readonly [
    Spike02DPositionTier,
    Spike02DPositionTier,
    Spike02DPositionTier,
  ];
  defaultPrngSeed: number;
  approvalStatus: "approved_arm_1" | "approved_arm_2" | "approved_backup";
  verificationBasis: string;
}

/**
 * Approved Spike 02D asset pairs.
 * Note: ORCA (`orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE`) is intentionally
 * omitted and remains rejected until primary-source verification is available.
 */
export const SPIKE02D_APPROVED_PAIRS: Readonly<
  Record<Spike02DPairId, Spike02DPairConfig>
> = {
  jup_usdc: {
    pairId: "jup_usdc",
    armLabel: "ARM_1_JUP_USDC",
    inputSymbol: "JUP",
    outputSymbol: "USDC",
    inputMint: SPIKE02D_JUP_MINT,
    outputMint: SPIKE02D_USDC_MINT,
    inputDecimals: SPIKE02D_JUP_DECIMALS,
    outputDecimals: SPIKE02D_USDC_DECIMALS,
    referenceAmountBaseUnits: "50000000", // 50 JUP (50n * 10n ** 6n)
    tiers: [
      { tier: "null_control", amountBaseUnits: "50000000", amountHuman: "50" },
      {
        tier: "intermediate",
        amountBaseUnits: "50000000000",
        amountHuman: "50000",
      },
      {
        tier: "large",
        amountBaseUnits: "250000000000",
        amountHuman: "250000",
      },
    ],
    defaultPrngSeed: 20260204,
    approvalStatus: "approved_arm_1",
    verificationBasis:
      "Jupiter official documentation + Spike 02B live dataset (104/104 HTTP 200).",
  },
  ray_usdc: {
    pairId: "ray_usdc",
    armLabel: "ARM_2_RAY_USDC",
    inputSymbol: "RAY",
    outputSymbol: "USDC",
    inputMint: SPIKE02D_RAY_MINT,
    outputMint: SPIKE02D_USDC_MINT,
    inputDecimals: SPIKE02D_RAY_DECIMALS,
    outputDecimals: SPIKE02D_USDC_DECIMALS,
    referenceAmountBaseUnits: "10000000", // 10 RAY (10n * 10n ** 6n)
    tiers: [
      { tier: "null_control", amountBaseUnits: "10000000", amountHuman: "10" },
      {
        tier: "intermediate",
        amountBaseUnits: "10000000000",
        amountHuman: "10000",
      },
      {
        tier: "large",
        amountBaseUnits: "50000000000",
        amountHuman: "50000",
      },
    ],
    defaultPrngSeed: 20260205,
    approvalStatus: "approved_arm_2",
    verificationBasis:
      "Raydium official docs (docs.raydium.io, 2026-12-05) + 21 Spike 02B routePlan hops.",
  },
  jitosol_usdc: {
    pairId: "jitosol_usdc",
    armLabel: "BACKUP_JITOSOL_USDC",
    inputSymbol: "JitoSOL",
    outputSymbol: "USDC",
    inputMint: SPIKE02D_JITOSOL_MINT,
    outputMint: SPIKE02D_USDC_MINT,
    inputDecimals: SPIKE02D_JITOSOL_DECIMALS,
    outputDecimals: SPIKE02D_USDC_DECIMALS,
    referenceAmountBaseUnits: "150000000", // 0.15 JitoSOL (15n * 10n ** 7n)
    tiers: [
      {
        tier: "null_control",
        amountBaseUnits: "150000000",
        amountHuman: "0.15",
      },
      {
        tier: "intermediate",
        amountBaseUnits: "150000000000",
        amountHuman: "150",
      },
      {
        tier: "large",
        amountBaseUnits: "700000000000",
        amountHuman: "700",
      },
    ],
    defaultPrngSeed: 20260206,
    approvalStatus: "approved_backup",
    verificationBasis:
      "Jito official docs (docs.jito.network, 2026-12-05) + 2 Spike 02B routePlan hops.",
  },
};

export const Spike02DQuoteRoleSchema = z.enum([
  "ref_pre",
  "target",
  "ref_post",
]);
export type Spike02DQuoteRole = z.infer<typeof Spike02DQuoteRoleSchema>;

export const Spike02DAbortReasonSchema = z.enum([
  "hard_attempt_ceiling_reached",
  "auth_error_401_or_403",
  "consecutive_transient_errors",
  "excessive_rate_limits",
  "schema_or_security_anomaly",
  "mint_mismatch_anomaly",
  "runtime_ceiling_reached",
  "early_stop_unusable_quality",
]);
export type Spike02DAbortReason = z.infer<typeof Spike02DAbortReasonSchema>;

export const Spike02DRawObservationSchema = QuoteObservationSchema.extend({
  run_id: z.string().uuid(),
  pair_id: Spike02DPairIdSchema,
  sweep_index: z.number().int().min(0),
  bracket_index: z.number().int().min(0),
  sequence_index: z.number().int().min(0),
  tier: Spike02DTierNameSchema,
  quote_role: Spike02DQuoteRoleSchema,
  attempt_count: z.number().int().min(1),
});
export type Spike02DRawObservation = z.infer<
  typeof Spike02DRawObservationSchema
>;

/**
 * Positive per-quote route-type classification (Gap 3 & 4).
 * Never infers stability or non-RFQ status from missing fields.
 */
export const Spike02DQuoteRouteTypeSchema = z.enum([
  "confirmed_non_rfq_aggregator",
  "confirmed_rfq_identifiable_maker",
  "hybrid_aggregator_rfq",
  "unknown_or_unidentifiable",
  "incomplete",
]);
export type Spike02DQuoteRouteType = z.infer<
  typeof Spike02DQuoteRouteTypeSchema
>;

/**
 * Strict 6-way bracket routing classification across ALL THREE legs
 * `(R_pre, T, R_post)` per Spike 02C/02D design.
 */
export const Spike02DRoutingClassSchema = z.enum([
  "rfq_maker_stable",
  "rfq_maker_changed",
  "same_router_non_rfq",
  "router_changed",
  "hybrid_or_unidentifiable",
  "unknown_or_incomplete",
]);
export type Spike02DRoutingClass = z.infer<typeof Spike02DRoutingClassSchema>;

/**
 * Granular sub-classification preserving exact transition semantics while
 * keeping strict 3-leg populations pure.
 */
export const Spike02DDiagnosticSubClassSchema = z.enum([
  "strict_matched_non_rfq",
  "strict_rfq_maker_stable",
  "ref_maker_stable__target_maker_changed",
  "ref_maker_changed",
  "ref_stable_non_rfq__target_router_changed",
  "ref_stable_rfq__target_router_changed",
  "ref_router_changed",
  "hybrid_in_reference",
  "hybrid_in_target",
  "unidentifiable_route_or_maker",
  "incomplete_quote",
  "non_monotonic_timestamps",
  "degraded_span",
  "high_drift",
]);
export type Spike02DDiagnosticSubClass = z.infer<
  typeof Spike02DDiagnosticSubClassSchema
>;

/**
 * Separate output populations. Strict matched populations are NEVER pooled
 * with each other or with target-switched diagnostics.
 */
export const Spike02DOutputPopulationSchema = z.enum([
  "matched_non_rfq",
  "maker_stable_rfq",
  "ref_stable_target_switched_diagnostic",
  "hybrid_or_unidentifiable",
  "router_or_maker_changed",
  "incomplete_or_gate_failed",
]);
export type Spike02DOutputPopulation = z.infer<
  typeof Spike02DOutputPopulationSchema
>;

export const Spike02DBracketSchema = z.object({
  run_id: z.string().uuid(),
  pair_id: Spike02DPairIdSchema,
  sweep_index: z.number().int().min(0),
  bracket_index: z.number().int().min(0),
  bracket_id: z.string().uuid(),
  tier: Spike02DTierNameSchema,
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
  alpha_skew_flag: z.boolean().nullable(),
  ref_pre_router: z.string().min(1).nullable(),
  target_router: z.string().min(1).nullable(),
  ref_post_router: z.string().min(1).nullable(),
  ref_pre_route_type: Spike02DQuoteRouteTypeSchema,
  target_route_type: Spike02DQuoteRouteTypeSchema,
  ref_post_route_type: Spike02DQuoteRouteTypeSchema,
  ref_pre_maker_identity: z.string().min(1).nullable(),
  target_maker_identity: z.string().min(1).nullable(),
  ref_post_maker_identity: z.string().min(1).nullable(),
  strict_maker_identity: z.string().min(1).nullable(),
  routing_class: Spike02DRoutingClassSchema,
  diagnostic_sub_class: Spike02DDiagnosticSubClassSchema,
  output_population: Spike02DOutputPopulationSchema,
  target_swap_type: z.string().min(1).nullable(),
  target_primary_venue_label: z.string().min(1).nullable(),
  ref_pre_rate: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  target_rate: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  ref_post_rate: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  interpolated_ref_rate: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  ref_drift_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  /** Exact BigInt bracketed sensitivity (strict matched populations ONLY). */
  bracketed_sensitivity_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  /** Separate diagnostic sensitivity ONLY when (R_pre, R_post) is stable and T switched venue. */
  diagnostic_target_switched_sensitivity_bps: z
    .string()
    .regex(DECIMAL_STRING_REGEX)
    .nullable(),
  raw_target_vs_ref_pre_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  raw_target_vs_ref_post_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  provider_price_impact: z.string().nullable(),
  usd_ref_deviation_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  target_fee_bps: z.number().int().min(0).max(10_000).nullable(),
  target_accounting_discrepancy_count: z.number().int().min(0),
  exclusion_reason: z.string().min(1).nullable(),
});
export type Spike02DBracket = z.infer<typeof Spike02DBracketSchema>;

export const Spike02DTierStatsSchema = z.object({
  tier: Spike02DTierNameSchema,
  target_size_base_units: PositiveBaseUnitAmountSchema,
  target_size_human: z.string().min(1),
  maker_identity: z.string().min(1).nullable(),
  valid_count: z.number().int().min(0),
  median_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  p25_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  p75_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  iqr_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  mad_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  min_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  max_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  loso_median_min_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  loso_median_max_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  per_sweep_values_bps: z.array(
    z.object({
      sweep_index: z.number().int().min(0),
      sensitivity_bps: z.string().regex(DECIMAL_STRING_REGEX),
    }),
  ),
});
export type Spike02DTierStats = z.infer<typeof Spike02DTierStatsSchema>;

export const Spike02DSweepSummarySchema = z.object({
  sweep_index: z.number().int().min(0),
  scheduled_tiers: z.array(Spike02DTierNameSchema),
  requests_executed: z.number().int().min(0),
  matched_non_rfq_count: z.number().int().min(0),
  maker_stable_rfq_count: z.number().int().min(0),
  target_switched_diagnostic_count: z.number().int().min(0),
  hybrid_or_unidentifiable_count: z.number().int().min(0),
  router_or_maker_changed_ref_count: z.number().int().min(0),
  incomplete_or_gate_failed_count: z.number().int().min(0),
});
export type Spike02DSweepSummary = z.infer<typeof Spike02DSweepSummarySchema>;

export const Spike02DRawArtifactSchema = z.object({
  experiment: z.string().min(1),
  spike_id: z.literal("TECHNICAL_SPIKE_02D"),
  pair_id: Spike02DPairIdSchema,
  arm_label: z.string().min(1),
  methodology_note: z.string().min(1),
  accounting_note: z.literal(SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT),
  provider: z.literal("Jupiter Swap API V2"),
  endpoint: z.string().url(),
  input_mint: Base58MintSchema,
  output_mint: Base58MintSchema,
  input_decimals: z.number().int().min(0).max(18),
  output_decimals: z.number().int().min(0).max(18),
  read_only: z.literal(true),
  taker_supplied: z.literal(false),
  api_key_configured: z.literal(false),
  pyth_enabled: z.literal(false),
  rpc_enabled: z.literal(false),
  routing_mode: z.literal("default_meta_routing_only"),
  sampling_topology: z.literal("unchained_independent_brackets"),
  run_id: z.string().uuid(),
  prng_seed: z.number().int().min(0),
  sweeps_planned: z.number().int().min(1).max(SPIKE02D_SWEEP_COUNT),
  sweeps_completed: z.number().int().min(0),
  planned_requests: z.number().int().min(1).max(SPIKE02D_PLANNED_REQUESTS_PER_ARM),
  total_http_attempts: z.number().int().min(0),
  hard_max_http_attempts: z
    .number()
    .int()
    .min(1)
    .max(SPIKE02D_HARD_MAX_HTTP_ATTEMPTS_PER_ARM),
  min_interval_ms: z.number().int().min(2_500),
  inter_sweep_delay_ms: z.number().int().min(0),
  started_at_utc: z.string().datetime({ offset: true }),
  finished_at_utc: z.string().datetime({ offset: true }),
  abort_reason: Spike02DAbortReasonSchema.nullable(),
  observations: z.array(Spike02DRawObservationSchema),
});
export type Spike02DRawArtifact = z.infer<typeof Spike02DRawArtifactSchema>;

export const Spike02DBracketsArtifactSchema = z.object({
  experiment: z.string().min(1),
  spike_id: z.literal("TECHNICAL_SPIKE_02D"),
  pair_id: Spike02DPairIdSchema,
  arm_label: z.string().min(1),
  methodology_note: z.string().min(1),
  rounding_policy: z.string().min(1),
  accounting_note: z.literal(SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT),
  sampling_topology: z.literal("unchained_independent_brackets"),
  run_id: z.string().uuid(),
  prng_seed: z.number().int().min(0),
  endpoint: z.string().url(),
  input_mint: Base58MintSchema,
  output_mint: Base58MintSchema,
  input_decimals: z.number().int().min(0).max(18),
  output_decimals: z.number().int().min(0).max(18),
  read_only: z.literal(true),
  taker_supplied: z.literal(false),
  api_key_configured: z.literal(false),
  pyth_enabled: z.literal(false),
  rpc_enabled: z.literal(false),
  routing_mode: z.literal("default_meta_routing_only"),
  max_bracket_span_ms: z.number().int().min(1),
  max_ref_drift_bps: z.string().regex(DECIMAL_STRING_REGEX),
  sweeps_planned: z.number().int().min(1).max(SPIKE02D_SWEEP_COUNT),
  sweeps_completed: z.number().int().min(0),
  planned_requests: z.number().int().min(1).max(SPIKE02D_PLANNED_REQUESTS_PER_ARM),
  total_http_attempts: z.number().int().min(0),
  hard_max_http_attempts: z
    .number()
    .int()
    .min(1)
    .max(SPIKE02D_HARD_MAX_HTTP_ATTEMPTS_PER_ARM),
  started_at_utc: z.string().datetime({ offset: true }),
  finished_at_utc: z.string().datetime({ offset: true }),
  abort_reason: Spike02DAbortReasonSchema.nullable(),
  routing_class_counts: z.record(Spike02DRoutingClassSchema, z.number().int().min(0)),
  output_population_counts: z.record(
    Spike02DOutputPopulationSchema,
    z.number().int().min(0),
  ),
  /** Strict Population 1: 3-leg matched non-RFQ (`same_router_non_rfq`). */
  summary_matched_non_rfq: z.array(Spike02DTierStatsSchema),
  /** Strict Population 2: 3-leg maker-stable RFQ (`rfq_maker_stable`), stratified per maker (never pooled across makers). */
  summary_maker_stable_rfq_by_maker: z.array(Spike02DTierStatsSchema),
  /** Separate diagnostic-only bucket for reference-stable target venue switches (NEVER pooled with strict populations). */
  summary_ref_stable_target_switched_diagnostic: z.array(Spike02DTierStatsSchema),
  sweep_summaries: z.array(Spike02DSweepSummarySchema),
  brackets: z.array(Spike02DBracketSchema),
});
export type Spike02DBracketsArtifact = z.infer<
  typeof Spike02DBracketsArtifactSchema
>;

export interface IdentifiedSpike02DQuoteVenue {
  routeType: Spike02DQuoteRouteType;
  makerIdentity: string;
  swapType: string | null;
  primaryVenueLabel: string | null;
  hasEmbeddedRfqLeg: boolean;
}

function isUsableSpike02DQuote(obs: Spike02DRawObservation): boolean {
  return (
    obs.http_status === 200 &&
    obs.output_amount_base_units !== null &&
    obs.router !== null &&
    (obs.data_completeness === "complete" || obs.data_completeness === "partial")
  );
}

/**
 * Detects embedded RFQ legs inside a `routePlan` even if top-level `swapType`
 * reports `"aggregator"` (defense-in-depth Gap 3 fix).
 */
export function hasEmbeddedRfqRouteLeg(
  routePlan: Spike02DRawObservation["route_plan"],
): boolean {
  if (!Array.isArray(routePlan)) {
    return false;
  }
  return routePlan.some((step) => {
    const label = step.swapInfo?.label?.trim().toLowerCase() ?? "";
    const ammKey = step.swapInfo?.ammKey?.trim() ?? "";
    return label.includes("rfq") || ammKey === JUPITER_RFQ_V2_AMM_KEY;
  });
}

/**
 * Positively classifies a single Spike 02D observation into one of 5 exact
 * per-quote route types. Never infers stability or non-RFQ status from
 * missing fields, and actively scans `routePlan` for embedded RFQ legs.
 */
export function identifySpike02DQuoteVenue(
  obs: Spike02DRawObservation,
): IdentifiedSpike02DQuoteVenue {
  if (!isUsableSpike02DQuote(obs)) {
    return {
      routeType: "incomplete",
      makerIdentity: "INCOMPLETE",
      swapType: null,
      primaryVenueLabel: null,
      hasEmbeddedRfqLeg: false,
    };
  }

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

  const embeddedRfq = hasEmbeddedRfqRouteLeg(obs.route_plan);

  // 1. Explicit hybrid (`aggregator+rfq`) OR aggregator route containing an embedded RFQ leg.
  if (
    swapType === "aggregator+rfq" ||
    (swapType === "aggregator" && embeddedRfq)
  ) {
    return {
      routeType: "hybrid_aggregator_rfq",
      makerIdentity: "UNIDENTIFIABLE_HYBRID",
      swapType,
      primaryVenueLabel,
      hasEmbeddedRfqLeg: true,
    };
  }

  // 2. Confirmed non-RFQ aggregator: positive `swapType === "aggregator"`,
  //    non-empty `route_plan`, AND zero embedded RFQ legs.
  if (
    swapType === "aggregator" &&
    Array.isArray(obs.route_plan) &&
    obs.route_plan.length > 0 &&
    !embeddedRfq
  ) {
    return {
      routeType: "confirmed_non_rfq_aggregator",
      makerIdentity: "NOT_APPLICABLE",
      swapType,
      primaryVenueLabel,
      hasEmbeddedRfqLeg: false,
    };
  }

  // 3. Confirmed RFQ with identifiable Base58 maker.
  if (swapType === "rfq" && validMaker !== null) {
    return {
      routeType: "confirmed_rfq_identifiable_maker",
      makerIdentity: validMaker,
      swapType,
      primaryVenueLabel,
      hasEmbeddedRfqLeg: embeddedRfq,
    };
  }

  // 4. Anything else (missing swapType, empty aggregator routePlan, RFQ without valid maker).
  return {
    routeType: "unknown_or_unidentifiable",
    makerIdentity: "UNIDENTIFIABLE",
    swapType,
    primaryVenueLabel,
    hasEmbeddedRfqLeg: embeddedRfq,
  };
}

function describeLegFailure(
  label: "ref_pre" | "target" | "ref_post",
  obs: Spike02DRawObservation,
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
 * Evaluates a single independent Spike 02D bracket `(R_pre, T, R_post)` under
 * strict 3-leg 6-way routing classification, parameterized pair decimals,
 * hybrid quarantine on BOTH references and targets, 12,000 ms span gate, and
 * 25.00 bps drift gate.
 */
export function evaluateSpike02DBracket(params: {
  runId: string;
  pair: Spike02DPairConfig;
  sweepIndex: number;
  bracketIndex: number;
  bracketId: string;
  tier: Spike02DTierName;
  refPre: Spike02DRawObservation;
  target: Spike02DRawObservation;
  refPost: Spike02DRawObservation;
  maxBracketSpanMs?: number;
  maxRefDriftBpsHundredths?: bigint;
}): Spike02DBracket {
  const maxBracketSpanMs =
    params.maxBracketSpanMs ?? SPIKE02D_DEFAULT_MAX_BRACKET_SPAN_MS;
  const maxRefDriftBpsHundredths =
    params.maxRefDriftBpsHundredths ??
    SPIKE02D_DEFAULT_MAX_REF_DRIFT_BPS_HUNDREDTHS;

  const { pair, refPre, target, refPost } = params;

  // Enforce zero reuse within a single bracket as a fail-closed sanity check.
  if (
    refPre.observation_id === target.observation_id ||
    refPre.observation_id === refPost.observation_id ||
    target.observation_id === refPost.observation_id
  ) {
    throw new RangeError(
      "Independent bracket legs must have three distinct observation_ids",
    );
  }

  // Enforce consistent reference size & mints across legs.
  if (refPre.input_amount_base_units !== refPost.input_amount_base_units) {
    throw new RangeError(
      `Reference legs must use identical input_amount_base_units (${refPre.input_amount_base_units} vs ${refPost.input_amount_base_units})`,
    );
  }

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
          inputDecimals: pair.inputDecimals,
          outputDecimals: pair.outputDecimals,
          precision: 6,
        })
      : null;

  const targetRate =
    target.output_amount_base_units !== null
      ? computeImpliedRate({
          inputAmountBaseUnits: target.input_amount_base_units,
          outputAmountBaseUnits: target.output_amount_base_units,
          inputDecimals: pair.inputDecimals,
          outputDecimals: pair.outputDecimals,
          precision: 6,
        })
      : null;

  const refPostRate =
    refPost.output_amount_base_units !== null
      ? computeImpliedRate({
          inputAmountBaseUnits: refPost.input_amount_base_units,
          outputAmountBaseUnits: refPost.output_amount_base_units,
          inputDecimals: pair.inputDecimals,
          outputDecimals: pair.outputDecimals,
          precision: 6,
        })
      : null;

  const rawTargetVsRefPreBps =
    isUsableSpike02DQuote(refPre) && isUsableSpike02DQuote(target)
      ? computeRateDeltaBps({
          referenceIn: refPre.input_amount_base_units,
          referenceOut: refPre.output_amount_base_units!,
          comparisonIn: target.input_amount_base_units,
          comparisonOut: target.output_amount_base_units!,
          precision: 2,
        })
      : null;

  const rawTargetVsRefPostBps =
    isUsableSpike02DQuote(refPost) && isUsableSpike02DQuote(target)
      ? computeRateDeltaBps({
          referenceIn: refPost.input_amount_base_units,
          referenceOut: refPost.output_amount_base_units!,
          comparisonIn: target.input_amount_base_units,
          comparisonOut: target.output_amount_base_units!,
          precision: 2,
        })
      : null;

  const refPreVenue = identifySpike02DQuoteVenue(refPre);
  const targetVenue = identifySpike02DQuoteVenue(target);
  const refPostVenue = identifySpike02DQuoteVenue(refPost);
  const usdRefDeviationBps = computeUsdRefDeviationBps(
    target.unknown_fields,
    2,
  );

  const baseFields = {
    run_id: params.runId,
    pair_id: pair.pairId,
    sweep_index: params.sweepIndex,
    bracket_index: params.bracketIndex,
    bracket_id: params.bracketId,
    tier: params.tier,
    is_null_control: isNullControl,
    target_size_base_units: target.input_amount_base_units,
    target_size_human: formatBaseUnits(
      target.input_amount_base_units,
      pair.inputDecimals,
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
    ref_pre_route_type: refPreVenue.routeType,
    target_route_type: targetVenue.routeType,
    ref_post_route_type: refPostVenue.routeType,
    ref_pre_maker_identity: refPreVenue.makerIdentity,
    target_maker_identity: targetVenue.makerIdentity,
    ref_post_maker_identity: refPostVenue.makerIdentity,
    target_swap_type: targetVenue.swapType,
    target_primary_venue_label: targetVenue.primaryVenueLabel,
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

  // Gate 1: Incomplete or invalid observations on ANY leg -> `unknown_or_incomplete`.
  const missingReasons: string[] = [];
  if (refPreVenue.routeType === "incomplete") {
    missingReasons.push(describeLegFailure("ref_pre", refPre));
  }
  if (targetVenue.routeType === "incomplete") {
    missingReasons.push(describeLegFailure("target", target));
  }
  if (refPostVenue.routeType === "incomplete") {
    missingReasons.push(describeLegFailure("ref_post", refPost));
  }
  if (missingReasons.length > 0) {
    return Spike02DBracketSchema.parse({
      ...baseFields,
      interpolation_alpha: null,
      alpha_skew_flag: null,
      strict_maker_identity: null,
      routing_class: "unknown_or_incomplete",
      diagnostic_sub_class: "incomplete_quote",
      output_population: "incomplete_or_gate_failed",
      interpolated_ref_rate: null,
      ref_drift_bps: null,
      bracketed_sensitivity_bps: null,
      diagnostic_target_switched_sensitivity_bps: null,
      exclusion_reason: missingReasons.join(";"),
    });
  }

  // Raw reference drift between R_pre and R_post (exact BigInt).
  const refDriftBps = divideBigIntHalfUp(
    (BigInt(refPost.output_amount_base_units!) -
      BigInt(refPre.output_amount_base_units!)) *
      10_000n,
    BigInt(refPre.output_amount_base_units!),
    2,
  );

  // Gate 2: Quarantine hybrid or unidentifiable routes on ANY of the 3 legs
  // (ref_pre, target, OR ref_post) — closes the Spike 02B Sweep 4 hybrid-target leak!
  const refHasHybrid =
    refPreVenue.routeType === "hybrid_aggregator_rfq" ||
    refPostVenue.routeType === "hybrid_aggregator_rfq";
  const targetHasHybrid = targetVenue.routeType === "hybrid_aggregator_rfq";
  const anyUnidentifiable =
    refPreVenue.routeType === "unknown_or_unidentifiable" ||
    targetVenue.routeType === "unknown_or_unidentifiable" ||
    refPostVenue.routeType === "unknown_or_unidentifiable";

  if (refHasHybrid || targetHasHybrid || anyUnidentifiable) {
    const subClass: Spike02DDiagnosticSubClass = refHasHybrid
      ? "hybrid_in_reference"
      : targetHasHybrid
        ? "hybrid_in_target"
        : "unidentifiable_route_or_maker";
    return Spike02DBracketSchema.parse({
      ...baseFields,
      interpolation_alpha: null,
      alpha_skew_flag: null,
      strict_maker_identity: null,
      routing_class: "hybrid_or_unidentifiable",
      diagnostic_sub_class: subClass,
      output_population: "hybrid_or_unidentifiable",
      interpolated_ref_rate: null,
      ref_drift_bps: refDriftBps,
      bracketed_sensitivity_bps: null,
      diagnostic_target_switched_sensitivity_bps: null,
      exclusion_reason: `${subClass}:${refPreVenue.routeType}|${targetVenue.routeType}|${refPostVenue.routeType}`,
    });
  }

  // Gate 3: Reference-pair stability check (never interpolate across unstable references).
  if (refPre.router !== refPost.router) {
    return Spike02DBracketSchema.parse({
      ...baseFields,
      interpolation_alpha: null,
      alpha_skew_flag: null,
      strict_maker_identity: null,
      routing_class: "router_changed",
      diagnostic_sub_class: "ref_router_changed",
      output_population: "router_or_maker_changed",
      interpolated_ref_rate: null,
      ref_drift_bps: refDriftBps,
      bracketed_sensitivity_bps: null,
      diagnostic_target_switched_sensitivity_bps: null,
      exclusion_reason: `reference_router_switched:${refPre.router}->${refPost.router}`,
    });
  }

  // Mixed route types on same top-level router (defensive guard).
  if (refPreVenue.routeType !== refPostVenue.routeType) {
    return Spike02DBracketSchema.parse({
      ...baseFields,
      interpolation_alpha: null,
      alpha_skew_flag: null,
      strict_maker_identity: null,
      routing_class: "hybrid_or_unidentifiable",
      diagnostic_sub_class: "unidentifiable_route_or_maker",
      output_population: "hybrid_or_unidentifiable",
      interpolated_ref_rate: null,
      ref_drift_bps: refDriftBps,
      bracketed_sensitivity_bps: null,
      diagnostic_target_switched_sensitivity_bps: null,
      exclusion_reason: `reference_route_type_mismatch:${refPreVenue.routeType}->${refPostVenue.routeType}`,
    });
  }

  const refsAreRfq =
    refPreVenue.routeType === "confirmed_rfq_identifiable_maker" &&
    refPostVenue.routeType === "confirmed_rfq_identifiable_maker";

  if (refsAreRfq && refPreVenue.makerIdentity !== refPostVenue.makerIdentity) {
    return Spike02DBracketSchema.parse({
      ...baseFields,
      interpolation_alpha: null,
      alpha_skew_flag: null,
      strict_maker_identity: null,
      routing_class: "rfq_maker_changed",
      diagnostic_sub_class: "ref_maker_changed",
      output_population: "router_or_maker_changed",
      interpolated_ref_rate: null,
      ref_drift_bps: refDriftBps,
      bracketed_sensitivity_bps: null,
      diagnostic_target_switched_sensitivity_bps: null,
      exclusion_reason: `reference_maker_switched:${refPreVenue.makerIdentity}->${refPostVenue.makerIdentity}`,
    });
  }

  // Gate 4: Strict monotonic midpoint timestamp ordering.
  if (
    tPreMs === null ||
    tTargetMs === null ||
    tPostMs === null ||
    !(tPreMs < tTargetMs && tTargetMs < tPostMs)
  ) {
    return Spike02DBracketSchema.parse({
      ...baseFields,
      interpolation_alpha: null,
      alpha_skew_flag: null,
      strict_maker_identity: null,
      routing_class: "unknown_or_incomplete",
      diagnostic_sub_class: "non_monotonic_timestamps",
      output_population: "incomplete_or_gate_failed",
      interpolated_ref_rate: null,
      ref_drift_bps: refDriftBps,
      bracketed_sensitivity_bps: null,
      diagnostic_target_switched_sensitivity_bps: null,
      exclusion_reason: "non_monotonic_midpoint_timestamps",
    });
  }

  // Compute exact BigInt time-interpolated reference and sensitivity.
  const computed = computeExactBracketSensitivity({
    refSizeBaseUnits: refPre.input_amount_base_units,
    refPreOutBaseUnits: refPre.output_amount_base_units!,
    refPostOutBaseUnits: refPost.output_amount_base_units!,
    targetInBaseUnits: target.input_amount_base_units,
    targetOutBaseUnits: target.output_amount_base_units!,
    tPreMs,
    tTargetMs,
    tPostMs,
    inputDecimals: pair.inputDecimals,
    outputDecimals: pair.outputDecimals,
  });

  const alphaScaled = parseDecimalToScaledBigInt(computed.interpolationAlpha, 6);
  const alphaSkewFlag = alphaScaled < 350_000n || alphaScaled > 650_000n;

  // Gate 5: Span & Drift quality gates.
  if (computed.bracketSpanMs > maxBracketSpanMs) {
    return Spike02DBracketSchema.parse({
      ...baseFields,
      interpolation_alpha: computed.interpolationAlpha,
      alpha_skew_flag: alphaSkewFlag,
      strict_maker_identity: null,
      routing_class: "unknown_or_incomplete",
      diagnostic_sub_class: "degraded_span",
      output_population: "incomplete_or_gate_failed",
      interpolated_ref_rate: computed.interpolatedRefRate,
      ref_drift_bps: computed.refDriftBps,
      bracketed_sensitivity_bps: null,
      diagnostic_target_switched_sensitivity_bps: null,
      exclusion_reason: `bracket_span_exceeded:${computed.bracketSpanMs}ms>${maxBracketSpanMs}ms`,
    });
  }

  const refDriftScaled = parseDecimalToScaledBigInt(computed.refDriftBps, 2);
  const absRefDriftScaled =
    refDriftScaled < 0n ? -refDriftScaled : refDriftScaled;
  if (absRefDriftScaled > maxRefDriftBpsHundredths) {
    return Spike02DBracketSchema.parse({
      ...baseFields,
      interpolation_alpha: computed.interpolationAlpha,
      alpha_skew_flag: alphaSkewFlag,
      strict_maker_identity: null,
      routing_class: "unknown_or_incomplete",
      diagnostic_sub_class: "high_drift",
      output_population: "incomplete_or_gate_failed",
      interpolated_ref_rate: computed.interpolatedRefRate,
      ref_drift_bps: computed.refDriftBps,
      bracketed_sensitivity_bps: null,
      diagnostic_target_switched_sensitivity_bps: null,
      exclusion_reason: `reference_drift_exceeded:${computed.refDriftBps}bps`,
    });
  }

  // Gate 6: Strict 3-leg routing & maker match vs. reference-stable target-switched diagnostic.
  if (target.router !== refPre.router) {
    return Spike02DBracketSchema.parse({
      ...baseFields,
      interpolation_alpha: computed.interpolationAlpha,
      alpha_skew_flag: alphaSkewFlag,
      strict_maker_identity: null,
      routing_class: "router_changed",
      diagnostic_sub_class: refsAreRfq
        ? "ref_stable_rfq__target_router_changed"
        : "ref_stable_non_rfq__target_router_changed",
      output_population: "ref_stable_target_switched_diagnostic",
      interpolated_ref_rate: computed.interpolatedRefRate,
      ref_drift_bps: computed.refDriftBps,
      bracketed_sensitivity_bps: null,
      diagnostic_target_switched_sensitivity_bps:
        computed.bracketedSensitivityBps,
      exclusion_reason: `target_router_switched:${refPre.router}->${target.router}`,
    });
  }

  if (!refsAreRfq) {
    // All 3 legs are confirmed non-RFQ on the exact same router!
    return Spike02DBracketSchema.parse({
      ...baseFields,
      interpolation_alpha: computed.interpolationAlpha,
      alpha_skew_flag: alphaSkewFlag,
      strict_maker_identity: "NOT_APPLICABLE",
      routing_class: "same_router_non_rfq",
      diagnostic_sub_class: "strict_matched_non_rfq",
      output_population: "matched_non_rfq",
      interpolated_ref_rate: computed.interpolatedRefRate,
      ref_drift_bps: computed.refDriftBps,
      bracketed_sensitivity_bps: computed.bracketedSensitivityBps,
      diagnostic_target_switched_sensitivity_bps: null,
      exclusion_reason: null,
    });
  }

  // Refs are confirmed RFQ with identical maker on same router; verify target maker matches!
  if (targetVenue.makerIdentity !== refPreVenue.makerIdentity) {
    return Spike02DBracketSchema.parse({
      ...baseFields,
      interpolation_alpha: computed.interpolationAlpha,
      alpha_skew_flag: alphaSkewFlag,
      strict_maker_identity: null,
      routing_class: "rfq_maker_changed",
      diagnostic_sub_class: "ref_maker_stable__target_maker_changed",
      output_population: "ref_stable_target_switched_diagnostic",
      interpolated_ref_rate: computed.interpolatedRefRate,
      ref_drift_bps: computed.refDriftBps,
      bracketed_sensitivity_bps: null,
      diagnostic_target_switched_sensitivity_bps:
        computed.bracketedSensitivityBps,
      exclusion_reason: `target_maker_switched:${refPreVenue.makerIdentity}->${targetVenue.makerIdentity}`,
    });
  }

  // All 3 legs are confirmed RFQ on identical router AND identical Base58 maker!
  return Spike02DBracketSchema.parse({
    ...baseFields,
    interpolation_alpha: computed.interpolationAlpha,
    alpha_skew_flag: alphaSkewFlag,
    strict_maker_identity: refPreVenue.makerIdentity,
    routing_class: "rfq_maker_stable",
    diagnostic_sub_class: "strict_rfq_maker_stable",
    output_population: "maker_stable_rfq",
    interpolated_ref_rate: computed.interpolatedRefRate,
    ref_drift_bps: computed.refDriftBps,
    bracketed_sensitivity_bps: computed.bracketedSensitivityBps,
    diagnostic_target_switched_sensitivity_bps: null,
    exclusion_reason: null,
  });
}

/**
 * Verifies the Spike 02D zero-reference-reuse invariant across an entire run:
 * no `observation_id` may appear in more than one bracket or more than one role.
 */
export function assertZeroReferenceReuse(
  brackets: readonly Spike02DBracket[],
): void {
  const seen = new Set<string>();
  for (const b of brackets) {
    for (const id of [
      b.ref_pre_observation_id,
      b.target_observation_id,
      b.ref_post_observation_id,
    ]) {
      if (seen.has(id)) {
        throw new RangeError(
          `Reference/observation reuse violation: observation_id "${id}" appeared in multiple brackets or roles`,
        );
      }
      seen.add(id);
    }
  }
}

function formatScaledBps2(scaledHundredths: bigint): string {
  return divideBigIntHalfUp(scaledHundredths, 100n, 2);
}

/**
 * Exact BigInt median, IQR, MAD, min, max, and leave-one-sweep-out (LOSO)
 * median range for a single homogeneous tier/population slice.
 */
export function computeExactTierStats(params: {
  tier: Spike02DTierName;
  targetSizeBaseUnits: string;
  targetSizeHuman: string;
  makerIdentity: string | null;
  entries: readonly Array<{ sweepIndex: number; sensitivityBps: string }>[number][];
}): Spike02DTierStats {
  const validCount = params.entries.length;
  if (validCount === 0) {
    return Spike02DTierStatsSchema.parse({
      tier: params.tier,
      target_size_base_units: params.targetSizeBaseUnits,
      target_size_human: params.targetSizeHuman,
      maker_identity: params.makerIdentity,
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
    });
  }

  const scaled = params.entries
    .map((e) => parseDecimalToScaledBigInt(e.sensitivityBps, 2))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const medianScaled = computeExactPercentileBps(scaled, 50);
  const p25Scaled = computeExactPercentileBps(scaled, 25);
  const p75Scaled = computeExactPercentileBps(scaled, 75);

  const iqrBps =
    validCount >= 2 && p25Scaled !== null && p75Scaled !== null
      ? formatScaledBps2(p75Scaled - p25Scaled)
      : null;

  // Exact BigInt MAD = median(|x_i - median(x)|)
  let madBps: string | null = null;
  if (validCount >= 2 && medianScaled !== null) {
    const absDevs = scaled
      .map((x) => {
        const d = x - medianScaled;
        return d < 0n ? -d : d;
      })
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const madScaled = computeExactPercentileBps(absDevs, 50);
    madBps = madScaled !== null ? formatScaledBps2(madScaled) : null;
  }

  // Leave-one-sweep-out (LOSO) median range (defined when >= 2 distinct sweeps).
  const distinctSweeps = [...new Set(params.entries.map((e) => e.sweepIndex))];
  let losoMinBps: string | null = null;
  let losoMaxBps: string | null = null;
  if (distinctSweeps.length >= 2) {
    const losoScaled: bigint[] = [];
    for (const droppedSweep of distinctSweeps) {
      const rem = params.entries
        .filter((e) => e.sweepIndex !== droppedSweep)
        .map((e) => parseDecimalToScaledBigInt(e.sensitivityBps, 2))
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const remMedScaled = computeExactPercentileBps(rem, 50);
      if (remMedScaled !== null) {
        losoScaled.push(remMedScaled);
      }
    }
    if (losoScaled.length > 0) {
      losoScaled.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      losoMinBps = formatScaledBps2(losoScaled[0]!);
      losoMaxBps = formatScaledBps2(losoScaled[losoScaled.length - 1]!);
    }
  }

  return Spike02DTierStatsSchema.parse({
    tier: params.tier,
    target_size_base_units: params.targetSizeBaseUnits,
    target_size_human: params.targetSizeHuman,
    maker_identity: params.makerIdentity,
    valid_count: validCount,
    median_bps: medianScaled !== null ? formatScaledBps2(medianScaled) : null,
    p25_bps:
      validCount >= 2 && p25Scaled !== null
        ? formatScaledBps2(p25Scaled)
        : null,
    p75_bps:
      validCount >= 2 && p75Scaled !== null
        ? formatScaledBps2(p75Scaled)
        : null,
    iqr_bps: iqrBps,
    mad_bps: madBps,
    min_bps: formatScaledBps2(scaled[0]!),
    max_bps: formatScaledBps2(scaled[scaled.length - 1]!),
    loso_median_min_bps: losoMinBps,
    loso_median_max_bps: losoMaxBps,
    per_sweep_values_bps: [...params.entries]
      .sort((a, b) => a.sweepIndex - b.sweepIndex)
      .map((e) => ({
        sweep_index: e.sweepIndex,
        sensitivity_bps: e.sensitivityBps,
      })),
  });
}

/**
 * Produces strictly separated summary tables for Spike 02D without EVER pooling
 * non-RFQ, per-maker RFQ, or target-switched diagnostic brackets together.
 */
export function summarizeSpike02DByPopulation(params: {
  pair: Spike02DPairConfig;
  brackets: readonly Spike02DBracket[];
}): {
  routingClassCounts: Record<Spike02DRoutingClass, number>;
  outputPopulationCounts: Record<Spike02DOutputPopulation, number>;
  summaryMatchedNonRfq: Spike02DTierStats[];
  summaryMakerStableRfqByMaker: Spike02DTierStats[];
  summaryRefStableTargetSwitchedDiagnostic: Spike02DTierStats[];
} {
  const routingClassCounts: Record<Spike02DRoutingClass, number> = {
    rfq_maker_stable: 0,
    rfq_maker_changed: 0,
    same_router_non_rfq: 0,
    router_changed: 0,
    hybrid_or_unidentifiable: 0,
    unknown_or_incomplete: 0,
  };
  const outputPopulationCounts: Record<Spike02DOutputPopulation, number> = {
    matched_non_rfq: 0,
    maker_stable_rfq: 0,
    ref_stable_target_switched_diagnostic: 0,
    hybrid_or_unidentifiable: 0,
    router_or_maker_changed: 0,
    incomplete_or_gate_failed: 0,
  };

  for (const b of params.brackets) {
    routingClassCounts[b.routing_class] += 1;
    outputPopulationCounts[b.output_population] += 1;
  }

  // 1. Strict matched non-RFQ (`same_router_non_rfq`)
  const summaryMatchedNonRfq = params.pair.tiers.map((tierSpec) =>
    computeExactTierStats({
      tier: tierSpec.tier,
      targetSizeBaseUnits: tierSpec.amountBaseUnits,
      targetSizeHuman: tierSpec.amountHuman,
      makerIdentity: "NOT_APPLICABLE",
      entries: params.brackets
        .filter(
          (b) =>
            b.output_population === "matched_non_rfq" &&
            b.tier === tierSpec.tier &&
            b.bracketed_sensitivity_bps !== null,
        )
        .map((b) => ({
          sweepIndex: b.sweep_index,
          sensitivityBps: b.bracketed_sensitivity_bps!,
        })),
    }),
  );

  // 2. Strict maker-stable RFQ (`rfq_maker_stable`), strictly stratified per maker!
  const distinctMakers = [
    ...new Set(
      params.brackets
        .filter(
          (b) =>
            b.output_population === "maker_stable_rfq" &&
            b.strict_maker_identity !== null,
        )
        .map((b) => b.strict_maker_identity!),
    ),
  ].sort();

  const summaryMakerStableRfqByMaker: Spike02DTierStats[] = [];
  for (const maker of distinctMakers) {
    for (const tierSpec of params.pair.tiers) {
      summaryMakerStableRfqByMaker.push(
        computeExactTierStats({
          tier: tierSpec.tier,
          targetSizeBaseUnits: tierSpec.amountBaseUnits,
          targetSizeHuman: tierSpec.amountHuman,
          makerIdentity: maker,
          entries: params.brackets
            .filter(
              (b) =>
                b.output_population === "maker_stable_rfq" &&
                b.strict_maker_identity === maker &&
                b.tier === tierSpec.tier &&
                b.bracketed_sensitivity_bps !== null,
            )
            .map((b) => ({
              sweepIndex: b.sweep_index,
              sensitivityBps: b.bracketed_sensitivity_bps!,
            })),
        }),
      );
    }
  }

  // 3. Separate diagnostic-only bucket for reference-stable target-switched brackets.
  const summaryRefStableTargetSwitchedDiagnostic = params.pair.tiers.map(
    (tierSpec) =>
      computeExactTierStats({
        tier: tierSpec.tier,
        targetSizeBaseUnits: tierSpec.amountBaseUnits,
        targetSizeHuman: tierSpec.amountHuman,
        makerIdentity: null,
        entries: params.brackets
          .filter(
            (b) =>
              b.output_population === "ref_stable_target_switched_diagnostic" &&
              b.tier === tierSpec.tier &&
              b.diagnostic_target_switched_sensitivity_bps !== null,
          )
          .map((b) => ({
            sweepIndex: b.sweep_index,
            sensitivityBps: b.diagnostic_target_switched_sensitivity_bps!,
          })),
      }),
  );

  return {
    routingClassCounts,
    outputPopulationCounts,
    summaryMatchedNonRfq,
    summaryMakerStableRfqByMaker,
    summaryRefStableTargetSwitchedDiagnostic,
  };
}
