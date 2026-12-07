import { z } from "zod";
import {
  Base58MintSchema,
  DECIMAL_STRING_REGEX,
  PositiveBaseUnitAmountSchema,
  QuoteObservationSchema,
  computeImpliedRate,
  formatBaseUnits,
  type QuoteObservation,
} from "./jupiter.schema.js";

/**
 * Approved Technical Spike 02A constants.
 * Strictly SOL -> USDC, 6 chained alternating sweeps, 78 planned requests,
 * 5-minute inter-sweep pause, unauthenticated, hard 200-attempt ceiling.
 */
export const SPIKE02A_SOL_MINT =
  "So11111111111111111111111111111111111111112";
export const SPIKE02A_USDC_MINT =
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SPIKE02A_SOL_DECIMALS = 9;
export const SPIKE02A_USDC_DECIMALS = 6;

export const SPIKE02A_REFERENCE_AMOUNT_BASE_UNITS = "100000000"; // 0.1 SOL
export const SPIKE02A_TARGET_LADDER_BASE_UNITS = [
  "100000000", // 0.1 SOL (null calibration control)
  "1000000000", // 1 SOL
  "10000000000", // 10 SOL
  "100000000000", // 100 SOL
  "500000000000", // 500 SOL
  "1000000000000", // 1,000 SOL
] as const;

export const SPIKE02A_SWEEP_COUNT = 6;
export const SPIKE02A_REQUESTS_PER_SWEEP =
  SPIKE02A_TARGET_LADDER_BASE_UNITS.length * 2 + 1; // 13
export const SPIKE02A_PLANNED_REQUESTS =
  SPIKE02A_SWEEP_COUNT * SPIKE02A_REQUESTS_PER_SWEEP; // 78
export const SPIKE02A_INTER_SWEEP_DELAY_MS = 300_000; // 5 minutes
export const SPIKE02A_HARD_MAX_HTTP_ATTEMPTS = 200;

export const DEFAULT_MAX_BRACKET_SPAN_MS = 20_000;
/** 25.00 bps represented as integer hundredths of a bps (2500). */
export const DEFAULT_MAX_REF_DRIFT_BPS_HUNDREDTHS = 2_500n;
export const DEFAULT_MAX_REF_DRIFT_BPS = "25.00";

export const QuoteRoleSchema = z.enum([
  "ref_open",
  "ref_shared",
  "ref_close",
  "target",
]);
export type QuoteRole = z.infer<typeof QuoteRoleSchema>;

/**
 * Extended raw observation row for Spike 02A preserving every audited Spike 01.1
 * field plus sweep/sequence linkage and attempt count.
 */
export const Spike02ARawObservationSchema = QuoteObservationSchema.extend({
  run_id: z.string().uuid(),
  sweep_index: z.number().int().min(0),
  sequence_index: z.number().int().min(0),
  quote_role: QuoteRoleSchema,
  attempt_count: z.number().int().min(1),
});
export type Spike02ARawObservation = z.infer<
  typeof Spike02ARawObservationSchema
>;

export const RouterRegimeSchema = z.enum([
  "matched",
  "target_switched",
  "reference_switched",
]);
export type RouterRegime = z.infer<typeof RouterRegimeSchema>;

export const BracketStatusSchema = z.enum([
  "computed",
  "incomplete_quote",
  "unstable_reference",
  "invalid_timing",
]);
export type BracketStatus = z.infer<typeof BracketStatusSchema>;

export const BracketQualitySchema = z.enum([
  "clean",
  "high_drift",
  "degraded_span",
  "router_instability_ref",
  "excluded_incomplete",
  "excluded_invalid_timing",
]);
export type BracketQuality = z.infer<typeof BracketQualitySchema>;

export const Spike02ABracketSchema = z.object({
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
  ref_pre_router: z.string().min(1).nullable(),
  target_router: z.string().min(1).nullable(),
  ref_post_router: z.string().min(1).nullable(),
  router_regime: RouterRegimeSchema.nullable(),
  target_swap_type: z.string().min(1).nullable(),
  ref_pre_rate: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  target_rate: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  ref_post_rate: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  interpolated_ref_rate: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  ref_drift_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  bracketed_sensitivity_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  provider_price_impact: z.string().nullable(),
  usd_ref_deviation_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  target_fee_bps: z.number().int().min(0).max(10_000).nullable(),
  target_accounting_discrepancy_count: z.number().int().min(0),
  bracket_status: BracketStatusSchema,
  bracket_quality: BracketQualitySchema,
  exclusion_reason: z.string().min(1).nullable(),
});
export type Spike02ABracket = z.infer<typeof Spike02ABracketSchema>;

export const SizeSummaryStatsSchema = z.object({
  target_size_base_units: PositiveBaseUnitAmountSchema,
  target_size_human: z.string().min(1),
  is_null_control: z.boolean(),
  n_scheduled: z.number().int().min(0),
  n_valid_computed: z.number().int().min(0),
  n_clean: z.number().int().min(0),
  n_excluded: z.number().int().min(0),
  exclusion_breakdown: z.record(z.number().int().min(0)),
  router_breakdown_clean: z.record(z.number().int().min(0)),
  median_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  p25_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  p75_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  iqr_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  min_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  max_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
  mean_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
});
export type SizeSummaryStats = z.infer<typeof SizeSummaryStatsSchema>;

export const SweepSummarySchema = z.object({
  sweep_index: z.number().int().min(0),
  target_order_base_units: z.array(PositiveBaseUnitAmountSchema),
  requests_attempted: z.number().int().min(0),
  http_200_valid_count: z.number().int().min(0),
  brackets_clean_count: z.number().int().min(0),
  brackets_excluded_count: z.number().int().min(0),
  started_at_utc: z.string().datetime({ offset: true }).nullable(),
  finished_at_utc: z.string().datetime({ offset: true }).nullable(),
});
export type SweepSummary = z.infer<typeof SweepSummarySchema>;

export const AbortReasonSchema = z.enum([
  "consecutive_auth_errors",
  "consecutive_rate_limits",
  "schema_or_security_anomaly",
  "excessive_error_rate",
  "request_budget_reached",
]);
export type AbortReason = z.infer<typeof AbortReasonSchema>;

export const Spike02ARawArtifactSchema = z.object({
  experiment: z.string().min(1),
  spike_id: z.literal("TECHNICAL_SPIKE_02A"),
  methodology_note: z.string().min(1),
  provider: z.string().min(1),
  endpoint: z.string().url(),
  input_mint: Base58MintSchema,
  output_mint: Base58MintSchema,
  read_only: z.literal(true),
  taker_supplied: z.literal(false),
  api_key_configured: z.literal(false),
  routing_mode: z.literal("default_meta_routing_only"),
  run_id: z.string().uuid(),
  prng_seed: z.number().int().min(0),
  sweeps_planned: z.number().int().min(1),
  sweeps_completed: z.number().int().min(0),
  planned_requests: z.number().int().min(1),
  total_http_attempts: z.number().int().min(0),
  hard_max_http_attempts: z.number().int().min(1).max(200),
  min_interval_ms: z.number().int().min(2_500),
  inter_sweep_delay_ms: z.number().int().min(0),
  started_at_utc: z.string().datetime({ offset: true }),
  finished_at_utc: z.string().datetime({ offset: true }),
  abort_reason: AbortReasonSchema.nullable(),
  observations: z.array(Spike02ARawObservationSchema),
});
export type Spike02ARawArtifact = z.infer<typeof Spike02ARawArtifactSchema>;

export const Spike02ABracketsArtifactSchema = z.object({
  experiment: z.string().min(1),
  spike_id: z.literal("TECHNICAL_SPIKE_02A"),
  methodology_note: z.string().min(1),
  rounding_policy: z.string().min(1),
  run_id: z.string().uuid(),
  prng_seed: z.number().int().min(0),
  endpoint: z.string().url(),
  read_only: z.literal(true),
  taker_supplied: z.literal(false),
  api_key_configured: z.literal(false),
  routing_mode: z.literal("default_meta_routing_only"),
  max_bracket_span_ms: z.number().int().min(1),
  max_ref_drift_bps: z.string().regex(DECIMAL_STRING_REGEX),
  sweeps_planned: z.number().int().min(1),
  sweeps_completed: z.number().int().min(0),
  planned_requests: z.number().int().min(1),
  total_http_attempts: z.number().int().min(0),
  hard_max_http_attempts: z.number().int().min(1).max(200),
  started_at_utc: z.string().datetime({ offset: true }),
  finished_at_utc: z.string().datetime({ offset: true }),
  abort_reason: AbortReasonSchema.nullable(),
  summary_by_size: z.array(SizeSummaryStatsSchema),
  sweep_summaries: z.array(SweepSummarySchema),
  brackets: z.array(Spike02ABracketSchema),
});
export type Spike02ABracketsArtifact = z.infer<
  typeof Spike02ABracketsArtifactSchema
>;

/**
 * Exact BigInt division rounded half-up away from zero to `precision` decimal
 * places: `(numerator / denominator)` formatted with `precision` fractional digits.
 *
 * Rounding rule:
 *   Let q = |scaledNumerator| / denominator and r = |scaledNumerator| % denominator.
 *   If 2 * r >= denominator, round magnitude up to q + 1; otherwise keep q.
 *   Re-apply original sign (zero is always unsigned "0.00...").
 */
export function divideBigIntHalfUp(
  numerator: bigint,
  denominator: bigint,
  precision: number,
): string {
  if (denominator <= 0n) {
    throw new RangeError("denominator must be strictly positive");
  }
  if (!Number.isInteger(precision) || precision < 0) {
    throw new RangeError("precision must be a non-negative integer");
  }

  const scale = 10n ** BigInt(precision);
  const scaled = numerator * scale;
  const isNegative = scaled < 0n;
  const absScaled = isNegative ? -scaled : scaled;

  const quotient = absScaled / denominator;
  const remainder = absScaled % denominator;
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient;
  const signed = isNegative && rounded !== 0n ? -rounded : rounded;

  return formatBaseUnits(signed, precision, false);
}

/**
 * Parses a decimal string with exact rational scaling into integer hundredths
 * of a basis point (precision = 2) for exact BigInt comparison and sorting.
 * Example: "-12.34" -> -1234n, "25.00" -> 2500n.
 */
export function parseDecimalToScaledBigInt(
  decimalStr: string,
  scaleDecimals: number,
): bigint {
  const trimmed = decimalStr.trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!match) {
    throw new RangeError(`Invalid fixed-point decimal string: ${decimalStr}`);
  }
  const sign = match[1] === "-" ? -1n : 1n;
  const wholePart = match[2]!;
  const fracPart = match[3] ?? "";

  const paddedFrac = fracPart.padEnd(scaleDecimals, "0");
  if (paddedFrac.length > scaleDecimals) {
    // Round half-up if extra digits exist.
    const keep = paddedFrac.slice(0, scaleDecimals);
    const nextDigit = Number(paddedFrac[scaleDecimals]);
    let base = BigInt(wholePart + keep);
    if (nextDigit >= 5) {
      base += 1n;
    }
    return base === 0n ? 0n : sign * base;
  }

  const base = BigInt(wholePart + paddedFrac);
  return base === 0n ? 0n : sign * base;
}

/**
 * Parses a finite JSON number (e.g., `inUsdValue` / `outUsdValue`) into an
 * exact rational `(numerator / denominator)` as BigInts without float division.
 */
export function parseDecimalNumberToRational(value: number): {
  numerator: bigint;
  denominator: bigint;
} | null {
  if (!Number.isFinite(value)) {
    return null;
  }
  const str = value.toString();
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(str);
  if (!match) {
    return null;
  }
  const sign = match[1] === "-" ? -1n : 1n;
  const intDigits = match[2]!;
  const fracDigits = match[3] ?? "";
  const exponent = match[4] ? Number(match[4]) : 0;

  const digits = BigInt(intDigits + fracDigits);
  const netExp = exponent - fracDigits.length;

  if (netExp >= 0) {
    return {
      numerator: sign * digits * 10n ** BigInt(netExp),
      denominator: 1n,
    };
  }
  return {
    numerator: sign * digits,
    denominator: 10n ** BigInt(-netExp),
  };
}

/**
 * Computes separate USD reference-price deviation in bps from provider-supplied
 * `inUsdValue` and `outUsdValue` using exact BigInt rational cross-multiplication:
 *   ((outUsdValue - inUsdValue) / inUsdValue) * 10,000
 *
 * Kept strictly separate from `bracketed_sensitivity_bps` and `provider_price_impact`.
 */
export function computeUsdRefDeviationBps(
  unknownFields: Record<string, unknown>,
  precision = 2,
): string | null {
  const inUsd = unknownFields.inUsdValue;
  const outUsd = unknownFields.outUsdValue;
  if (typeof inUsd !== "number" || typeof outUsd !== "number") {
    return null;
  }
  if (!Number.isFinite(inUsd) || !Number.isFinite(outUsd) || inUsd <= 0) {
    return null;
  }

  const rIn = parseDecimalNumberToRational(inUsd);
  const rOut = parseDecimalNumberToRational(outUsd);
  if (!rIn || !rOut || rIn.numerator <= 0n) {
    return null;
  }

  // (rOut - rIn) / rIn = (rOut.num * rIn.den - rIn.num * rOut.den) / (rIn.num * rOut.den)
  const diffNum =
    rOut.numerator * rIn.denominator - rIn.numerator * rOut.denominator;
  const denom = rIn.numerator * rOut.denominator;
  return divideBigIntHalfUp(diffNum * 10_000n, denom, precision);
}

/**
 * Computes midpoint epoch timestamp in milliseconds:
 *   floor((startMs + recvMs) / 2)
 * Returns null if `response_received_at_utc` is null or timestamps are unparseable.
 */
export function computeQuoteMidpointEpochMs(
  obs: Pick<QuoteObservation, "request_started_at_utc" | "response_received_at_utc">,
): number | null {
  if (!obs.response_received_at_utc) {
    return null;
  }
  const startMs = Date.parse(obs.request_started_at_utc);
  const recvMs = Date.parse(obs.response_received_at_utc);
  if (Number.isNaN(startMs) || Number.isNaN(recvMs) || recvMs < startMs) {
    return null;
  }
  return Math.floor((startMs + recvMs) / 2);
}

/**
 * Exact BigInt linear time-interpolated reference rate and bracketed
 * position-size exit sensitivity (bps).
 *
 * Given strictly ordered midpoint timestamps `tPre < tTarget < tPost`:
 *   w1 = tPost - tTarget, w2 = tTarget - tPre, W = w1 + w2
 *   interpRefOutScaled = w1 * refPreOut + w2 * refPostOut   (divided by W)
 *   interpolatedRefRate = (interpRefOutScaled * 10^inDec) / (W * refSize * 10^outDec)
 *   sensitivityBps = ((targetOut * W * refSize - targetIn * interpRefOutScaled) * 10000)
 *                    / (targetIn * interpRefOutScaled)
 */
export function computeExactBracketSensitivity(params: {
  refSizeBaseUnits: string | bigint;
  refPreOutBaseUnits: string | bigint;
  refPostOutBaseUnits: string | bigint;
  targetInBaseUnits: string | bigint;
  targetOutBaseUnits: string | bigint;
  tPreMs: number;
  tTargetMs: number;
  tPostMs: number;
  inputDecimals?: number;
  outputDecimals?: number;
}): {
  bracketSpanMs: number;
  interpolationAlpha: string;
  interpolatedRefRate: string;
  refDriftBps: string;
  bracketedSensitivityBps: string;
} {
  const inputDecimals = params.inputDecimals ?? SPIKE02A_SOL_DECIMALS;
  const outputDecimals = params.outputDecimals ?? SPIKE02A_USDC_DECIMALS;

  if (
    !Number.isInteger(params.tPreMs) ||
    !Number.isInteger(params.tTargetMs) ||
    !Number.isInteger(params.tPostMs)
  ) {
    throw new RangeError("Midpoint timestamps must be integer milliseconds");
  }
  if (!(params.tPreMs < params.tTargetMs && params.tTargetMs < params.tPostMs)) {
    throw new RangeError(
      `Strict monotonic midpoint order required (tPre=${params.tPreMs}, tTarget=${params.tTargetMs}, tPost=${params.tPostMs})`,
    );
  }

  const refSize = BigInt(params.refSizeBaseUnits);
  const refPreOut = BigInt(params.refPreOutBaseUnits);
  const refPostOut = BigInt(params.refPostOutBaseUnits);
  const targetIn = BigInt(params.targetInBaseUnits);
  const targetOut = BigInt(params.targetOutBaseUnits);

  if (
    refSize <= 0n ||
    refPreOut <= 0n ||
    refPostOut <= 0n ||
    targetIn <= 0n ||
    targetOut <= 0n
  ) {
    throw new RangeError("All base-unit amounts must be strictly positive");
  }

  const w1 = BigInt(params.tPostMs - params.tTargetMs);
  const w2 = BigInt(params.tTargetMs - params.tPreMs);
  const W = w1 + w2;

  const interpRefOutTimesW = w1 * refPreOut + w2 * refPostOut;

  const interpolationAlpha = divideBigIntHalfUp(w2, W, 6);
  const interpolatedRefRate = divideBigIntHalfUp(
    interpRefOutTimesW * 10n ** BigInt(inputDecimals),
    W * refSize * 10n ** BigInt(outputDecimals),
    6,
  );

  const refDriftBps = divideBigIntHalfUp(
    (refPostOut - refPreOut) * 10_000n,
    refPreOut,
    2,
  );

  const sensitivityNumerator =
    (targetOut * W * refSize - targetIn * interpRefOutTimesW) * 10_000n;
  const sensitivityDenominator = targetIn * interpRefOutTimesW;
  const bracketedSensitivityBps = divideBigIntHalfUp(
    sensitivityNumerator,
    sensitivityDenominator,
    2,
  );

  return {
    bracketSpanMs: params.tPostMs - params.tPreMs,
    interpolationAlpha,
    interpolatedRefRate,
    refDriftBps,
    bracketedSensitivityBps,
  };
}

function isUsableQuote(obs: Spike02ARawObservation): boolean {
  return (
    obs.http_status === 200 &&
    obs.output_amount_base_units !== null &&
    obs.router !== null &&
    (obs.data_completeness === "complete" || obs.data_completeness === "partial")
  );
}

function describeFailureReason(
  label: "ref_pre" | "target" | "ref_post",
  obs: Spike02ARawObservation,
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
 * Evaluates a single bracket (`refPre`, `target`, `refPost`) into a validated
 * `Spike02ABracket` record.
 *
 * Strict integrity rules:
 * - Never interpolates across missing/failed/invalid quotes.
 * - Never interpolates across unstable references (`refPre.router !== refPost.router`).
 * - Never interpolates when midpoint timestamps are not strictly ordered.
 * - Always preserves raw rates, routers, provider `price_impact`, and
 *   `accounting_observations` count without modifying `outAmount`.
 */
export function evaluateBracket(params: {
  runId: string;
  sweepIndex: number;
  bracketId: string;
  refPre: Spike02ARawObservation;
  target: Spike02ARawObservation;
  refPost: Spike02ARawObservation;
  maxBracketSpanMs?: number;
  maxRefDriftBpsHundredths?: bigint;
}): Spike02ABracket {
  const maxBracketSpanMs = params.maxBracketSpanMs ?? DEFAULT_MAX_BRACKET_SPAN_MS;
  const maxRefDriftBpsHundredths =
    params.maxRefDriftBpsHundredths ?? DEFAULT_MAX_REF_DRIFT_BPS_HUNDREDTHS;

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
          inputDecimals: SPIKE02A_SOL_DECIMALS,
          outputDecimals: SPIKE02A_USDC_DECIMALS,
          precision: 6,
        })
      : null;

  const targetRate =
    target.output_amount_base_units !== null
      ? computeImpliedRate({
          inputAmountBaseUnits: target.input_amount_base_units,
          outputAmountBaseUnits: target.output_amount_base_units,
          inputDecimals: SPIKE02A_SOL_DECIMALS,
          outputDecimals: SPIKE02A_USDC_DECIMALS,
          precision: 6,
        })
      : null;

  const refPostRate =
    refPost.output_amount_base_units !== null
      ? computeImpliedRate({
          inputAmountBaseUnits: refPost.input_amount_base_units,
          outputAmountBaseUnits: refPost.output_amount_base_units,
          inputDecimals: SPIKE02A_SOL_DECIMALS,
          outputDecimals: SPIKE02A_USDC_DECIMALS,
          precision: 6,
        })
      : null;

  const rawSwapType = target.unknown_fields.swapType;
  const targetSwapType =
    typeof rawSwapType === "string" && rawSwapType.trim().length > 0
      ? rawSwapType.trim()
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
      SPIKE02A_SOL_DECIMALS,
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
    target_swap_type: targetSwapType,
    ref_pre_rate: refPreRate,
    target_rate: targetRate,
    ref_post_rate: refPostRate,
    provider_price_impact: target.price_impact,
    usd_ref_deviation_bps: usdRefDeviationBps,
    target_fee_bps: target.fee_bps,
    target_accounting_discrepancy_count: target.accounting_observations.length,
  };

  // Gate 1: All three quotes must be usable (never interpolate across missing quotes).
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
    return Spike02ABracketSchema.parse({
      ...baseFields,
      interpolation_alpha: null,
      router_regime: null,
      interpolated_ref_rate: null,
      ref_drift_bps: null,
      bracketed_sensitivity_bps: null,
      bracket_status: "incomplete_quote",
      bracket_quality: "excluded_incomplete",
      exclusion_reason: missingReasons.join(";"),
    });
  }

  // All 3 quotes are usable — compute router regime and raw ref drift.
  let routerRegime: RouterRegime;
  if (refPre.router !== refPost.router) {
    routerRegime = "reference_switched";
  } else if (target.router !== refPre.router) {
    routerRegime = "target_switched";
  } else {
    routerRegime = "matched";
  }

  const refDriftBps = divideBigIntHalfUp(
    (BigInt(refPost.output_amount_base_units!) -
      BigInt(refPre.output_amount_base_units!)) *
      10_000n,
    BigInt(refPre.output_amount_base_units!),
    2,
  );

  // Gate 2: Never interpolate across unstable references (R_pre.router !== R_post.router).
  if (routerRegime === "reference_switched") {
    return Spike02ABracketSchema.parse({
      ...baseFields,
      interpolation_alpha: null,
      router_regime: routerRegime,
      interpolated_ref_rate: null,
      ref_drift_bps: refDriftBps,
      bracketed_sensitivity_bps: null,
      bracket_status: "unstable_reference",
      bracket_quality: "router_instability_ref",
      exclusion_reason: `reference_router_switched:${refPre.router}->${refPost.router}`,
    });
  }

  // Gate 3: Strict monotonic midpoint timestamp ordering required for interpolation.
  if (
    tPreMs === null ||
    tTargetMs === null ||
    tPostMs === null ||
    !(tPreMs < tTargetMs && tTargetMs < tPostMs)
  ) {
    return Spike02ABracketSchema.parse({
      ...baseFields,
      interpolation_alpha: null,
      router_regime: routerRegime,
      interpolated_ref_rate: null,
      ref_drift_bps: refDriftBps,
      bracketed_sensitivity_bps: null,
      bracket_status: "invalid_timing",
      bracket_quality: "excluded_invalid_timing",
      exclusion_reason: "non_monotonic_midpoint_timestamps",
    });
  }

  // Compute exact BigInt interpolation and sensitivity.
  const computed = computeExactBracketSensitivity({
    refSizeBaseUnits: refPre.input_amount_base_units,
    refPreOutBaseUnits: refPre.output_amount_base_units!,
    refPostOutBaseUnits: refPost.output_amount_base_units!,
    targetInBaseUnits: target.input_amount_base_units,
    targetOutBaseUnits: target.output_amount_base_units!,
    tPreMs,
    tTargetMs,
    tPostMs,
  });

  // Gate 4: Temporal span and drift quality flags (bracket is computed & preserved,
  // but excluded from clean summaries if gates trip).
  const absDriftHundredths = (() => {
    const scaled = parseDecimalToScaledBigInt(computed.refDriftBps, 2);
    return scaled < 0n ? -scaled : scaled;
  })();

  let bracketQuality: BracketQuality = "clean";
  let exclusionReason: string | null = null;

  if (computed.bracketSpanMs > maxBracketSpanMs) {
    bracketQuality = "degraded_span";
    exclusionReason = `bracket_span_exceeded:${computed.bracketSpanMs}ms>${maxBracketSpanMs}ms`;
  } else if (absDriftHundredths > maxRefDriftBpsHundredths) {
    bracketQuality = "high_drift";
    exclusionReason = `ref_drift_exceeded:${computed.refDriftBps}bps`;
  }

  return Spike02ABracketSchema.parse({
    ...baseFields,
    bracket_span_ms: computed.bracketSpanMs,
    interpolation_alpha: computed.interpolationAlpha,
    router_regime: routerRegime,
    interpolated_ref_rate: computed.interpolatedRefRate,
    ref_drift_bps: computed.refDriftBps,
    bracketed_sensitivity_bps: computed.bracketedSensitivityBps,
    bracket_status: "computed",
    bracket_quality: bracketQuality,
    exclusion_reason: exclusionReason,
  });
}

/**
 * Exact BigInt linear-interpolated percentile (R-7 / standard spreadsheet
 * inclusive percentile) over sorted hundredths-of-a-bps BigInt values:
 *   pos = p * (n - 1) / 100
 * Rounded half-up to 2 decimal places (`0.01 bps`).
 */
export function computeExactPercentileBps(
  sortedHundredths: readonly bigint[],
  percentile: 25 | 50 | 75,
): bigint | null {
  const n = sortedHundredths.length;
  if (n === 0) {
    return null;
  }
  if (n === 1) {
    return sortedHundredths[0]!;
  }

  const p = BigInt(percentile);
  const scaledIndex = p * BigInt(n - 1); // out of 100
  const lowerIdx = Number(scaledIndex / 100n);
  const fracNum = scaledIndex % 100n;
  const upperIdx = Math.min(lowerIdx + 1, n - 1);

  const lowerVal = sortedHundredths[lowerIdx]!;
  const upperVal = sortedHundredths[upperIdx]!;

  if (fracNum === 0n) {
    return lowerVal;
  }

  // Exact value = lowerVal + (upperVal - lowerVal) * fracNum / 100
  const combinedNum = lowerVal * 100n + (upperVal - lowerVal) * fracNum;
  const isNeg = combinedNum < 0n;
  const absNum = isNeg ? -combinedNum : combinedNum;
  const q = absNum / 100n;
  const r = absNum % 100n;
  const rounded = r * 2n >= 100n ? q + 1n : q;
  return isNeg && rounded !== 0n ? -rounded : rounded;
}

/**
 * Computes exploratory summary statistics per size tier using exact BigInt
 * arithmetic over hundredths of a bps.
 */
export function summarizeBracketsBySize(
  brackets: readonly Spike02ABracket[],
  ladderBaseUnits: readonly string[] = SPIKE02A_TARGET_LADDER_BASE_UNITS,
  refAmountBaseUnits: string = SPIKE02A_REFERENCE_AMOUNT_BASE_UNITS,
): SizeSummaryStats[] {
  return ladderBaseUnits.map((sizeBaseUnits) => {
    const group = brackets.filter(
      (b) => b.target_size_base_units === sizeBaseUnits,
    );
    const computed = group.filter(
      (b) =>
        b.bracket_status === "computed" && b.bracketed_sensitivity_bps !== null,
    );
    const clean = group.filter(
      (b) =>
        b.bracket_quality === "clean" && b.bracketed_sensitivity_bps !== null,
    );
    const excluded = group.filter((b) => b.bracket_quality !== "clean");

    const exclusionBreakdown: Record<string, number> = {};
    for (const b of excluded) {
      exclusionBreakdown[b.bracket_quality] =
        (exclusionBreakdown[b.bracket_quality] ?? 0) + 1;
    }

    const routerBreakdownClean: Record<string, number> = {};
    for (const b of clean) {
      const key = `${b.target_router ?? "unknown"}:${b.router_regime ?? "unknown"}`;
      routerBreakdownClean[key] = (routerBreakdownClean[key] ?? 0) + 1;
    }

    const sortedCleanHundredths = clean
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
        SPIKE02A_SOL_DECIMALS,
        true,
      ),
      is_null_control: sizeBaseUnits === refAmountBaseUnits,
      n_scheduled: group.length,
      n_valid_computed: computed.length,
      n_clean: clean.length,
      n_excluded: excluded.length,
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
