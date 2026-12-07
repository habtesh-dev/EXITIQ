import { z } from "zod";

/**
 * Solana Base58 mint address pattern (32-44 Base58 characters).
 */
export const BASE58_MINT_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * Unsigned integer string pattern for exact base-unit token amounts.
 */
export const UNSIGNED_INTEGER_STRING_REGEX = /^\d+$/;

/**
 * Signed integer string pattern for exact base-unit deltas.
 */
export const SIGNED_INTEGER_STRING_REGEX = /^-?\d+$/;

/**
 * Decimal number string pattern (including scientific notation) for exact
 * decimal preservation without float coercion.
 */
export const DECIMAL_STRING_REGEX = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

export const Base58MintSchema = z
  .string()
  .regex(BASE58_MINT_REGEX, "Expected a valid Base58 Solana mint address");

export const PositiveBaseUnitAmountSchema = z
  .string()
  .regex(
    UNSIGNED_INTEGER_STRING_REGEX,
    "Expected an unsigned integer string in base units",
  )
  .refine((val) => {
    try {
      return BigInt(val) > 0n;
    } catch {
      return false;
    }
  }, "Base-unit amount must be strictly greater than zero");

export const NonNegativeBaseUnitAmountSchema = z
  .string()
  .regex(
    UNSIGNED_INTEGER_STRING_REGEX,
    "Expected an unsigned integer string in base units",
  );

export const SignedBaseUnitDeltaSchema = z
  .string()
  .regex(
    SIGNED_INTEGER_STRING_REGEX,
    "Expected a signed integer string in base units",
  );

/**
 * Strict request schema for read-only quote queries.
 * Intentionally rejects unknown keys including `taker`.
 */
export const QuoteRequestParamsSchema = z
  .object({
    inputMint: Base58MintSchema,
    outputMint: Base58MintSchema,
    amount: PositiveBaseUnitAmountSchema,
  })
  .strict()
  .refine((data) => data.inputMint !== data.outputMint, {
    message: "inputMint and outputMint must be distinct",
    path: ["outputMint"],
  });

export type QuoteRequestParams = z.infer<typeof QuoteRequestParamsSchema>;

/**
 * Individual DEX hop metadata inside `routePlan`, allowing extra provider
 * fields to pass through safely for research inspection.
 */
export const JupiterSwapInfoSchema = z
  .object({
    ammKey: z.string().min(1).optional(),
    label: z.string().min(1).optional(),
    inputMint: Base58MintSchema.optional(),
    outputMint: Base58MintSchema.optional(),
    inAmount: NonNegativeBaseUnitAmountSchema.optional(),
    outAmount: NonNegativeBaseUnitAmountSchema.optional(),
    feeAmount: NonNegativeBaseUnitAmountSchema.optional(),
    feeMint: Base58MintSchema.optional(),
  })
  .passthrough();

export const JupiterRoutePlanStepSchema = z
  .object({
    swapInfo: JupiterSwapInfoSchema.optional(),
    percent: z.number().finite().min(0).max(100).optional(),
    bps: z.number().int().min(0).max(10_000).optional(),
  })
  .passthrough();

export type JupiterRoutePlanStep = z.infer<typeof JupiterRoutePlanStepSchema>;

/**
 * Provider-reported `platformFee` metadata block. Recorded neutrally without
 * assuming which token a fee is deducted in unless independently verified.
 */
export const JupiterPlatformFeeSchema = z
  .object({
    feeBps: z.number().int().min(0).max(10_000).nullable().optional(),
    feeMint: Base58MintSchema.nullable().optional(),
  })
  .passthrough();

export type JupiterPlatformFee = z.infer<typeof JupiterPlatformFeeSchema>;

const PriceImpactValueSchema = z.union([
  z.number().finite(),
  z
    .string()
    .trim()
    .regex(DECIMAL_STRING_REGEX, "Expected a finite decimal string")
    .refine(
      (val) => Number.isFinite(Number(val)),
      "Expected a finite numeric price impact value",
    ),
]);

/**
 * Jupiter Swap API V2 `/swap/v2/order` read-only quote response schema.
 *
 * Enforces strict validation of core pricing and routing fields, ensures no
 * executable transaction payload is accepted when `taker` is omitted, and
 * preserves unknown fields safely via `.passthrough()`.
 */
export const JupiterOrderResponseSchema = z
  .object({
    inputMint: Base58MintSchema.optional(),
    outputMint: Base58MintSchema.optional(),
    inAmount: PositiveBaseUnitAmountSchema,
    outAmount: PositiveBaseUnitAmountSchema,
    router: z.string().trim().min(1, "router must be a non-empty string"),
    feeBps: z.number().int().min(0).max(10_000).nullable().optional(),
    feeMint: Base58MintSchema.nullable().optional(),
    platformFee: JupiterPlatformFeeSchema.nullable().optional(),
    otherAmountThreshold: NonNegativeBaseUnitAmountSchema.nullable().optional(),
    // Provider-reported priceImpact metric (kept as provider-supplied; NOT
    // renamed to AMM slippage or pure liquidity impact).
    priceImpact: PriceImpactValueSchema.nullable().optional(),
    priceImpactPct: PriceImpactValueSchema.nullable().optional(),
    routePlan: z.array(JupiterRoutePlanStepSchema).nullable().optional(),
    // When `taker` is omitted, transaction must be omitted, null, or empty.
    transaction: z.union([z.null(), z.literal("")]).optional(),
    requestId: z.string().nullable().optional(),
    expireAt: z.number().int().nullable().optional(),
    errorCode: z.union([z.number().int(), z.string()]).nullable().optional(),
    errorMessage: z.string().nullable().optional(),
  })
  .passthrough();

export type JupiterOrderResponse = z.infer<typeof JupiterOrderResponseSchema>;

/**
 * Keys that are explicitly modeled and normalized into top-level observation
 * columns rather than duplicated inside `unknown_fields`.
 */
export const KNOWN_JUPITER_RESPONSE_KEYS = new Set<string>([
  "inputMint",
  "outputMint",
  "inAmount",
  "outAmount",
  "router",
  "feeBps",
  "feeMint",
  "otherAmountThreshold",
  "priceImpact",
  "routePlan",
  "errorCode",
  "errorMessage",
]);

const FORBIDDEN_OBJECT_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

const SENSITIVE_KEY_PATTERN =
  /(api[_-]?key|authorization|bearer|secret|password|private[_-]?key|seed[_-]?phrase|mnemonic)/i;

/**
 * Recursively clones plain JSON data while stripping prototype-pollution keys
 * and redacting any key name that could represent credentials or secrets.
 */
export function sanitizeUnknownValue(value: unknown, depth = 0): unknown {
  if (depth > 8) {
    return "[TRUNCATED_DEPTH]";
  }
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeUnknownValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const clean: Record<string, unknown> = Object.create(null) as Record<
      string,
      unknown
    >;
    for (const [key, entry] of Object.entries(
      value as Record<string, unknown>,
    )) {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) {
        continue;
      }
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        clean[key] = "[REDACTED]";
        continue;
      }
      clean[key] = sanitizeUnknownValue(entry, depth + 1);
    }
    return { ...clean };
  }
  return String(value);
}

/**
 * Extracts and sanitizes unknown/unmodeled response fields from a validated
 * provider payload so research metadata is preserved safely.
 */
export function extractUnknownProviderFields(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const unknownFields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (KNOWN_JUPITER_RESPONSE_KEYS.has(key) || FORBIDDEN_OBJECT_KEYS.has(key)) {
      continue;
    }
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      unknownFields[key] = "[REDACTED]";
      continue;
    }
    unknownFields[key] = sanitizeUnknownValue(value, 1);
  }
  return unknownFields;
}

export const DataCompletenessSchema = z.enum([
  "complete",
  "partial",
  "invalid",
  "error",
]);

export type DataCompleteness = z.infer<typeof DataCompletenessSchema>;

/**
 * Neutral, separate accounting discrepancy observation comparing provider
 * fields without modifying top-level `outAmount` or asserting unproven fee
 * deduction mechanics.
 */
export const QuoteAccountingObservationSchema = z.object({
  kind: z.enum([
    "route_plan_output_mismatch",
    "fee_metadata_mismatch",
    "other_amount_threshold_mismatch",
  ]),
  top_level_out_amount_base_units: PositiveBaseUnitAmountSchema,
  compared_amount_base_units: NonNegativeBaseUnitAmountSchema.nullable(),
  observed_difference_base_units: SignedBaseUnitDeltaSchema.nullable(),
  observed_difference_bps: z
    .string()
    .regex(DECIMAL_STRING_REGEX)
    .nullable(),
  detail: z.string().min(1),
});

export type QuoteAccountingObservation = z.infer<
  typeof QuoteAccountingObservationSchema
>;

export const QuoteObservationSchema = z.object({
  observation_id: z.string().uuid(),
  /**
   * UTC ISO-8601 timestamp when the observation record was finalized.
   * Retained for continuity with Technical Spike 01; prefer the explicit
   * `request_started_at_utc` and `response_received_at_utc` fields for timing analysis.
   */
  timestamp_utc: z.string().datetime({ offset: true }),
  /** UTC ISO-8601 timestamp recorded immediately before the HTTP request began. */
  request_started_at_utc: z.string().datetime({ offset: true }),
  /**
   * UTC ISO-8601 timestamp recorded immediately after the HTTP response body
   * finished reading, or `null` if no HTTP response was received (e.g., timeout
   * or network failure).
   */
  response_received_at_utc: z.string().datetime({ offset: true }).nullable(),
  /** Actual HTTP request roundtrip duration in milliseconds (excludes local cooldown). */
  request_duration_ms: z.number().int().min(0),
  /**
   * Monotonic cooldown in milliseconds measured between the completion of this
   * request and the start of the next sequential request, or `null` when no
   * subsequent request followed.
   */
  cooldown_before_next_request_ms: z.number().int().min(0).nullable(),
  input_mint: Base58MintSchema,
  output_mint: Base58MintSchema,
  input_amount_base_units: PositiveBaseUnitAmountSchema,
  /**
   * Provider's top-level quoted `outAmount` in base units. Never adjusted by
   * subtracting `fee_bps` again.
   */
  output_amount_base_units: PositiveBaseUnitAmountSchema.nullable(),
  router: z.string().min(1).nullable(),
  fee_bps: z.number().int().min(0).max(10_000).nullable(),
  /** Provider-reported `feeMint` metadata (not an assertion of deduction token). */
  fee_mint: Base58MintSchema.nullable(),
  /** Provider-reported `otherAmountThreshold` in base units, if supplied. */
  other_amount_threshold: NonNegativeBaseUnitAmountSchema.nullable(),
  /**
   * Provider-supplied `priceImpact` value as returned by Jupiter.
   * Kept distinct from USD reference-price deviation, position-size execution
   * sensitivity, and realized execution cost.
   */
  price_impact: z.string().nullable(),
  route_plan: z.array(JupiterRoutePlanStepSchema).nullable(),
  /**
   * Separate, neutral observations of discrepancies between top-level
   * `outAmount`, `routePlan` leg outputs, `platformFee`, and
   * `otherAmountThreshold`.
   */
  accounting_observations: z.array(QuoteAccountingObservationSchema),
  http_status: z.number().int().min(100).max(599).nullable(),
  provider_error: z.string().nullable(),
  data_completeness: DataCompletenessSchema,
  unknown_fields: z.record(z.unknown()),
});

export type QuoteObservation = z.infer<typeof QuoteObservationSchema>;

/**
 * Normalizes Jupiter's provider-reported price impact into an exact decimal
 * string without inventing values or renaming its semantics. Prefers Swap V2
 * `priceImpact`, falling back to legacy `priceImpactPct` only if `priceImpact`
 * is absent.
 */
export function normalizePriceImpact(
  parsed: JupiterOrderResponse,
): string | null {
  if (parsed.priceImpact !== undefined && parsed.priceImpact !== null) {
    return typeof parsed.priceImpact === "number"
      ? String(parsed.priceImpact)
      : parsed.priceImpact.trim();
  }
  if (parsed.priceImpactPct !== undefined && parsed.priceImpactPct !== null) {
    return typeof parsed.priceImpactPct === "number"
      ? String(parsed.priceImpactPct)
      : parsed.priceImpactPct.trim();
  }
  return null;
}

/**
 * Classifies data completeness for a validated quote response:
 * - "complete": core quote fields AND supplementary pricing/route fields
 *   (`fee_bps`, `price_impact`, `route_plan`) are all supplied.
 * - "partial": core quote fields (`inAmount`, `outAmount`, `router`) are
 *   present and valid, while one or more optional fields were omitted.
 */
export function classifyQuoteCompleteness(observation: {
  output_amount_base_units: string | null;
  router: string | null;
  fee_bps: number | null;
  price_impact: string | null;
  route_plan: JupiterRoutePlanStep[] | null;
}): DataCompleteness {
  if (!observation.output_amount_base_units || !observation.router) {
    return "invalid";
  }

  const hasAllOptionalFields =
    observation.fee_bps !== null &&
    observation.price_impact !== null &&
    observation.route_plan !== null;

  return hasAllOptionalFields ? "complete" : "partial";
}

/**
 * Validates that a parsed Jupiter quote payload matches the requested mints
 * and input amount (whenever those fields are echoed by the provider).
 */
export function validateResponseMatchesRequest(
  request: QuoteRequestParams,
  parsed: JupiterOrderResponse,
): string | null {
  if (parsed.inputMint !== undefined && parsed.inputMint !== request.inputMint) {
    return `Response inputMint (${parsed.inputMint}) does not match requested inputMint (${request.inputMint})`;
  }
  if (
    parsed.outputMint !== undefined &&
    parsed.outputMint !== request.outputMint
  ) {
    return `Response outputMint (${parsed.outputMint}) does not match requested outputMint (${request.outputMint})`;
  }
  if (BigInt(parsed.inAmount) !== BigInt(request.amount)) {
    return `Response inAmount (${parsed.inAmount}) does not match requested amount (${request.amount})`;
  }
  return null;
}

/**
 * Computes exact signed basis-points ratio `(numerator / denominator) * 10000`
 * using BigInt scaled half-up rounding.
 */
function computeRatioBps(
  numerator: bigint,
  denominator: bigint,
  precision = 2,
): string | null {
  if (denominator <= 0n) {
    return null;
  }
  const scale = 10_000n * 10n ** BigInt(precision);
  const scaledNumerator = numerator * scale;
  const isNegative = scaledNumerator < 0n;
  const absNumerator = isNegative ? -scaledNumerator : scaledNumerator;
  const quotient = absNumerator / denominator;
  const remainder = absNumerator % denominator;
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient;
  const signed = isNegative && rounded !== 0n ? -rounded : rounded;
  return formatBaseUnits(signed, precision, false);
}

/**
 * Inspects top-level `outAmount`, `routePlan[].swapInfo.outAmount`, `feeBps`,
 * `feeMint`, `platformFee`, and `otherAmountThreshold` to record any accounting
 * discrepancies as separate, neutral observations.
 *
 * Rules enforced:
 * - Never mutates top-level `outAmount` or subtracts any reported fee.
 * - Never assumes `routePlan` outputs are gross or net without evidence.
 * - Never claims a fee is deducted in a specific token unless independently proven.
 */
export function inspectQuoteAccounting(
  request: QuoteRequestParams,
  parsed: JupiterOrderResponse,
): QuoteAccountingObservation[] {
  const observations: QuoteAccountingObservation[] = [];
  const topLevelOut = BigInt(parsed.outAmount);

  // 1. Compare top-level outAmount against terminal routePlan legs delivering outputMint.
  if (Array.isArray(parsed.routePlan) && parsed.routePlan.length > 0) {
    const hasOutputMintAsHopInput = parsed.routePlan.some(
      (step) => step.swapInfo?.inputMint === request.outputMint,
    );

    if (!hasOutputMintAsHopInput) {
      const terminalOutputSteps = parsed.routePlan.filter(
        (step) => step.swapInfo?.outputMint === request.outputMint,
      );

      if (
        terminalOutputSteps.length > 0 &&
        terminalOutputSteps.every(
          (step) => typeof step.swapInfo?.outAmount === "string",
        )
      ) {
        let routePlanOutSum = 0n;
        for (const step of terminalOutputSteps) {
          routePlanOutSum += BigInt(step.swapInfo!.outAmount!);
        }

        if (routePlanOutSum !== topLevelOut) {
          const diff = routePlanOutSum - topLevelOut;
          const denominator = routePlanOutSum > 0n ? routePlanOutSum : topLevelOut;
          const signedBps = computeRatioBps(diff, denominator, 2);
          observations.push({
            kind: "route_plan_output_mismatch",
            top_level_out_amount_base_units: parsed.outAmount,
            compared_amount_base_units: routePlanOutSum.toString(),
            observed_difference_base_units: diff.toString(),
            observed_difference_bps: signedBps,
            detail:
              `Terminal routePlan output sum (${routePlanOutSum.toString()}) differs from top-level outAmount (${parsed.outAmount}) by ${diff.toString()} base units (${signedBps ?? "N/A"} bps of routePlan output); top-level outAmount is preserved as quoted output without assuming gross/net semantics or deduction currency.`,
          });
        }
      }
    }
  }

  // 2. Compare top-level feeBps/feeMint against platformFee block when both are present.
  if (parsed.platformFee) {
    const feeBpsDisagrees =
      parsed.feeBps !== undefined &&
      parsed.feeBps !== null &&
      parsed.platformFee.feeBps !== undefined &&
      parsed.platformFee.feeBps !== null &&
      parsed.feeBps !== parsed.platformFee.feeBps;

    const feeMintDisagrees =
      parsed.feeMint !== undefined &&
      parsed.feeMint !== null &&
      parsed.platformFee.feeMint !== undefined &&
      parsed.platformFee.feeMint !== null &&
      parsed.feeMint !== parsed.platformFee.feeMint;

    if (feeBpsDisagrees || feeMintDisagrees) {
      observations.push({
        kind: "fee_metadata_mismatch",
        top_level_out_amount_base_units: parsed.outAmount,
        compared_amount_base_units: null,
        observed_difference_base_units: null,
        observed_difference_bps: null,
        detail: `Top-level fee metadata (feeBps=${String(parsed.feeBps ?? null)}, feeMint=${String(parsed.feeMint ?? null)}) differs from platformFee (feeBps=${String(parsed.platformFee.feeBps ?? null)}, feeMint=${String(parsed.platformFee.feeMint ?? null)}).`,
      });
    }
  }

  // 3. Compare otherAmountThreshold against top-level outAmount when supplied.
  if (
    parsed.otherAmountThreshold !== undefined &&
    parsed.otherAmountThreshold !== null
  ) {
    const threshold = BigInt(parsed.otherAmountThreshold);
    if (threshold !== topLevelOut) {
      const diff = threshold - topLevelOut;
      const bps = computeRatioBps(diff, topLevelOut, 2);
      observations.push({
        kind: "other_amount_threshold_mismatch",
        top_level_out_amount_base_units: parsed.outAmount,
        compared_amount_base_units: parsed.otherAmountThreshold,
        observed_difference_base_units: diff.toString(),
        observed_difference_bps: bps,
        detail: `Provider otherAmountThreshold (${parsed.otherAmountThreshold}) differs from top-level outAmount (${parsed.outAmount}) by ${diff.toString()} base units (${bps ?? "N/A"} bps).`,
      });
    }
  }

  return observations;
}

/**
 * Decimal-safe BigInt formatter: converts integer base units to a fixed-point
 * decimal string with exact precision (no IEEE-754 floating-point math).
 */
export function formatBaseUnits(
  amountBaseUnits: string | bigint,
  decimals: number,
  trimTrailingZeros = false,
): string {
  if (!Number.isInteger(decimals) || decimals < 0) {
    throw new RangeError("decimals must be a non-negative integer");
  }
  const value =
    typeof amountBaseUnits === "bigint"
      ? amountBaseUnits
      : BigInt(amountBaseUnits);
  const isNegative = value < 0n;
  const abs = isNegative ? -value : value;

  if (decimals === 0) {
    return `${isNegative ? "-" : ""}${abs.toString()}`;
  }

  const scale = 10n ** BigInt(decimals);
  const whole = abs / scale;
  const remainder = abs % scale;
  let frac = remainder.toString().padStart(decimals, "0");

  if (trimTrailingZeros) {
    frac = frac.replace(/0+$/, "");
  }

  const sign = isNegative ? "-" : "";
  return frac.length > 0 ? `${sign}${whole.toString()}.${frac}` : `${sign}${whole.toString()}`;
}

/**
 * Decimal-safe implied execution rate: computes output token units per 1 input
 * token using exact BigInt scaled division (rounded half-up to `precision`
 * decimal places).
 */
export function computeImpliedRate(params: {
  inputAmountBaseUnits: string | bigint;
  outputAmountBaseUnits: string | bigint;
  inputDecimals: number;
  outputDecimals: number;
  precision?: number;
}): string {
  const precision = params.precision ?? 6;
  if (!Number.isInteger(precision) || precision < 0) {
    throw new RangeError("precision must be a non-negative integer");
  }
  const inAmt =
    typeof params.inputAmountBaseUnits === "bigint"
      ? params.inputAmountBaseUnits
      : BigInt(params.inputAmountBaseUnits);
  const outAmt =
    typeof params.outputAmountBaseUnits === "bigint"
      ? params.outputAmountBaseUnits
      : BigInt(params.outputAmountBaseUnits);

  if (inAmt <= 0n) {
    throw new RangeError("inputAmountBaseUnits must be positive");
  }

  // rate = (outAmt / 10^outDec) / (inAmt / 10^inDec)
  // scaled = outAmt * 10^(inDec + precision) / (inAmt * 10^outDec)
  const numerator =
    outAmt * 10n ** BigInt(params.inputDecimals + precision);
  const denominator = inAmt * 10n ** BigInt(params.outputDecimals);

  // Round half-up using pure BigInt arithmetic.
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient;

  return formatBaseUnits(rounded, precision, false);
}

/**
 * Decimal-safe basis-points difference between two quoted implied rates:
 *   bps = ((comparisonRate - referenceRate) / referenceRate) * 10000
 *
 * NOTE: When quotes are collected sequentially rather than atomically, this
 * cross-quote rate difference reflects a combination of position-size
 * execution sensitivity, market spot drift between timestamps, and any router
 * switch. It must NOT be conflated with provider-reported `priceImpact` or
 * pure AMM liquidity slippage.
 */
export function computeRateDeltaBps(params: {
  referenceIn: string | bigint;
  referenceOut: string | bigint;
  comparisonIn: string | bigint;
  comparisonOut: string | bigint;
  precision?: number;
}): string {
  const precision = params.precision ?? 2;
  const refIn = BigInt(params.referenceIn);
  const refOut = BigInt(params.referenceOut);
  const cmpIn = BigInt(params.comparisonIn);
  const cmpOut = BigInt(params.comparisonOut);

  if (refIn <= 0n || refOut <= 0n || cmpIn <= 0n) {
    throw new RangeError("Reference amounts and comparisonIn must be positive");
  }

  // delta / ref = (cmpOut/cmpIn - refOut/refIn) / (refOut/refIn)
  //             = (cmpOut * refIn - refOut * cmpIn) / (refOut * cmpIn)
  const diffNumerator = cmpOut * refIn - refOut * cmpIn;
  const denominator = refOut * cmpIn;
  const scale = 10_000n * 10n ** BigInt(precision);
  const scaledNumerator = diffNumerator * scale;

  const isNegative = scaledNumerator < 0n;
  const absNumerator = isNegative ? -scaledNumerator : scaledNumerator;
  const quotient = absNumerator / denominator;
  const remainder = absNumerator % denominator;
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient;
  const signed = isNegative && rounded !== 0n ? -rounded : rounded;

  return formatBaseUnits(signed, precision, false);
}
