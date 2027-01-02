import { z } from "zod";

/**
 * Verified read-only Zod schemas for Phoenix Perpetuals REST API
 * (`https://perp-api.phoenix.trade`), validated directly against live
 * responses and the official OpenAPI 3.1.0 specification for:
 *   - GET /v1/view/exchange/markets
 *   - GET /v1/view/orderbook/{symbol}
 *   - GET /v1/market/{symbol}/mark-price
 *   - GET /v1/funding/{symbol}/rates
 *   - GET /v1/market/{symbol}/stats/latest
 *   - GET /v1/trades/{symbol}/fills?limit=200
 *   - GET /v1/market/{symbol}/next-market-calendar-transition
 */

export const PHOENIX_PERPS_BASE_URL = "https://perp-api.phoenix.trade";
export const PHOENIX_PERPS_DOCS_URL =
  "https://www.phoenix.trade/learn/trade-perps-with-api";

/**
 * Contract version for EXITIQ Perps snapshot and exit-assessment payloads.
 * - "1.1": Explicit nullable contracts (`coverage_pct`, `implied_leverage`,
 *   fee/margin parameters, discarded-level counts) paired with typed
 *   unavailability/integrity reason codes.
 */
export const PERPS_ASSESSMENT_SCHEMA_VERSION = "1.1" as const;

/**
 * Maximum acceptable Solana slot delta between Phoenix orderbook and mark-price
 * feeds before flagging cross-slot feed skew (`~10s` at ~400ms/slot).
 */
export const SLOT_SKEW_WARNING_THRESHOLD = 25;

export interface SlotSkewDiagnostics {
  slot_skew: number | null;
  mixed_feed_freshness: boolean;
  slot_skew_warning: string | null;
}

function isValidSolanaSlot(slot: unknown): slot is number {
  return typeof slot === "number" && Number.isSafeInteger(slot) && slot >= 0;
}

function formatSlotForWarning(slot: unknown): string {
  return isValidSolanaSlot(slot) ? `#${slot}` : "unavailable/invalid";
}

/**
 * Computes deterministic cross-slot skew and mixed live/stale feed diagnostics
 * between Phoenix orderbook and mark-price feeds.
 *
 * - Never fabricates `0` or returns `NaN` when either slot is missing/invalid.
 * - Flags `slot_skew_warning` whenever `slot_skew > SLOT_SKEW_WARNING_THRESHOLD`
 *   (strictly `> 25`; `25` is within threshold), when either slot is invalid, or
 *   when `mixedFeedFreshness` is `true` (one feed live, one served from stale cache).
 */
export function computeSlotSkewDiagnostics(params: {
  orderbookSlot: unknown;
  markPriceSlot: unknown;
  mixedFeedFreshness?: boolean;
}): SlotSkewDiagnostics {
  const mixed = params.mixedFeedFreshness === true;
  const freshnessDetail = mixed
    ? "mixed live/stale feed freshness (one feed live, one served from stale cache)"
    : "consistent feed freshness";

  if (
    !isValidSolanaSlot(params.orderbookSlot) ||
    !isValidSolanaSlot(params.markPriceSlot)
  ) {
    return {
      slot_skew: null,
      mixed_feed_freshness: mixed,
      slot_skew_warning: `Cross-slot integrity unavailable: orderbook slot ${formatSlotForWarning(params.orderbookSlot)} vs mark-price slot ${formatSlotForWarning(params.markPriceSlot)} (slot skew: unavailable; ${freshnessDetail}).`,
    };
  }

  const orderbookSlot = params.orderbookSlot;
  const markPriceSlot = params.markPriceSlot;
  const diff = Math.abs(orderbookSlot - markPriceSlot);
  if (!Number.isSafeInteger(diff)) {
    return {
      slot_skew: null,
      mixed_feed_freshness: mixed,
      slot_skew_warning: `Cross-slot integrity unavailable: orderbook slot #${orderbookSlot} vs mark-price slot #${markPriceSlot} (slot skew: overflow/unavailable; ${freshnessDetail}).`,
    };
  }

  const exceedsThreshold = diff > SLOT_SKEW_WARNING_THRESHOLD;
  if (exceedsThreshold && mixed) {
    return {
      slot_skew: diff,
      mixed_feed_freshness: true,
      slot_skew_warning: `Cross-slot skew and mixed feed freshness detected: orderbook slot #${orderbookSlot} vs mark-price slot #${markPriceSlot} (skew: ${diff} slots > ${SLOT_SKEW_WARNING_THRESHOLD}-slot threshold; ${freshnessDetail}).`,
    };
  }
  if (exceedsThreshold) {
    return {
      slot_skew: diff,
      mixed_feed_freshness: false,
      slot_skew_warning: `Cross-slot skew detected: orderbook slot #${orderbookSlot} vs mark-price slot #${markPriceSlot} (skew: ${diff} slots > ${SLOT_SKEW_WARNING_THRESHOLD}-slot threshold; ${freshnessDetail}).`,
    };
  }
  if (mixed) {
    return {
      slot_skew: diff,
      mixed_feed_freshness: true,
      slot_skew_warning: `Mixed live/stale feed freshness detected: orderbook slot #${orderbookSlot} vs mark-price slot #${markPriceSlot} (skew: ${diff} slots; ${freshnessDetail}).`,
    };
  }

  return {
    slot_skew: diff,
    mixed_feed_freshness: false,
    slot_skew_warning: null,
  };
}

export const PhoenixMarketSymbolSchema = z
  .string()
  .trim()
  .regex(
    /^[A-Za-z0-9_-]{1,24}$/,
    "Invalid Phoenix perpetual market symbol format",
  );

export const PhoenixRiskFactorsSchema = z
  .object({
    maintenance: z.number(),
    maintenanceBps: z.number(),
    backstop: z.number(),
    backstopBps: z.number(),
    highRisk: z.number(),
    highRiskBps: z.number(),
    upnl: z.number().optional(),
    upnlBps: z.number().optional(),
    upnlForWithdrawals: z.number().optional(),
    upnlForWithdrawalsBps: z.number().optional(),
    cancelOrder: z.number().optional(),
    cancelOrderBps: z.number().optional(),
  })
  .passthrough();

export const PhoenixLeverageTierSchema = z
  .object({
    maxLeverage: z.number().positive(),
    maxSizeBaseLots: z.number().nonnegative(),
    limitOrderRiskFactor: z.number().optional(),
    limitOrderRiskFactorBps: z.number().optional(),
  })
  .passthrough();

export const PhoenixMarketCalendarMetadataSchema = z
  .object({
    id: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    calendarUri: z.string().nullable().optional(),
    contentSha256: z.string().nullable().optional(),
    nextMarketTransitionUtc: z.string().nullable().optional(),
  })
  .passthrough();

export const PhoenixMarketMetadataSchema = z
  .object({
    name: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    assetClass: z.string().nullable().optional(),
    classifications: z.array(z.string()).optional(),
    displayColor: z.string().nullable().optional(),
    calendar: PhoenixMarketCalendarMetadataSchema.nullable().optional(),
  })
  .passthrough();

export const PhoenixStatsSnapshotSchema = z
  .object({
    slot: z.number().int().nonnegative(),
    slotIndex: z.number().int().nonnegative().optional(),
    openInterestBaseLots: z.union([z.string(), z.number()]).optional(),
    fundingStartIntervalTimestamp: z.union([z.string(), z.number()]).optional(),
    cumulativeFundingRate: z.union([z.string(), z.number()]).optional(),
  })
  .passthrough();

export const PhoenixMarketSchema = z
  .object({
    symbol: z.string().min(1),
    assetId: z.number().int().nonnegative(),
    marketStatus: z.string(),
    metadata: PhoenixMarketMetadataSchema.nullable().optional(),
    marketPubkey: z.string().optional(),
    splinePubkey: z.string().optional(),
    tickSize: z.number().nonnegative(),
    baseLotsDecimals: z.number().int(),
    takerFee: z.number().nonnegative(),
    makerFee: z.number(),
    leverageTiers: z.array(PhoenixLeverageTierSchema).min(1),
    riskFactors: PhoenixRiskFactorsSchema,
    fundingIntervalSeconds: z.number().int().positive(),
    fundingPeriodSeconds: z.number().int().positive(),
    maxFundingRatePerIntervalPercentage: z.number().optional(),
    openInterestCapBaseLots: z.union([z.string(), z.number()]).optional(),
    maxLiquidationSizeBaseLots: z.union([z.string(), z.number()]).optional(),
    isolatedOnly: z.boolean().optional(),
    statsSnapshot: PhoenixStatsSnapshotSchema.optional(),
  })
  .passthrough();

export type PhoenixMarket = z.infer<typeof PhoenixMarketSchema>;

export const PhoenixMarketsResponseSchema = z.array(PhoenixMarketSchema);

export const PhoenixOrderbookLevelSchema = z.tuple([
  z.number().positive(),
  z.number().nonnegative(),
]);

export type PhoenixOrderbookLevel = z.infer<typeof PhoenixOrderbookLevelSchema>;

export const PhoenixOrderbookResponseSchema = z
  .object({
    slot: z.number().int().nonnegative(),
    symbol: z.string().min(1),
    bids: z.array(PhoenixOrderbookLevelSchema),
    asks: z.array(PhoenixOrderbookLevelSchema),
    mid: z.number().nullable().optional(),
  })
  .passthrough();

export type PhoenixOrderbookResponse = z.infer<
  typeof PhoenixOrderbookResponseSchema
>;

export const PhoenixMarkPriceResponseSchema = z
  .object({
    slot: z.number().int().nonnegative(),
    slotIndex: z.number().int().nonnegative().optional(),
    symbol: z.string().min(1),
    markPrice: z.object({
      price: z.number().positive(),
      slot: z.number().int().nonnegative(),
    }),
  })
  .passthrough();

export type PhoenixMarkPriceResponse = z.infer<
  typeof PhoenixMarkPriceResponseSchema
>;

export const PhoenixFundingRatePointSchema = z.object({
  timestamp: z.number().int(),
  fundingRatePercentage: z.string(),
});

export const PhoenixFundingRatesResponseSchema = z
  .object({
    marketId: z.number().int().optional(),
    symbol: z.string().min(1),
    rates: z.array(PhoenixFundingRatePointSchema),
  })
  .passthrough();

export type PhoenixFundingRatesResponse = z.infer<
  typeof PhoenixFundingRatesResponseSchema
>;

/**
 * Unsigned 64-bit integer string (`JsSafeU64` in Phoenix OpenAPI 3.1.0),
 * up to 20 decimal digits (u64 max is `18446744073709551615`).
 */
export const PhoenixJsSafeU64StringSchema = z
  .string()
  .regex(/^\d{1,20}$/, "Expected unsigned integer string (JsSafeU64)");

/**
 * Official REST contract for `GET /v1/market/{symbol}/stats/latest`
 * (`LatestMarketStatsResponse` in Phoenix OpenAPI 3.1.0).
 *
 * - Flat object with required `snake_case` fields.
 * - `open_interest` and `day_volume_base` are `CompactJsonFloat` in human base units
 *   (NEVER scaled by `baseLotsDecimals`).
 * - `timestamp_ms` is a `JsSafeU64` string representing Unix epoch milliseconds.
 * - Neither `mid_price` nor `slot` is present on this REST response.
 */
export const PhoenixLatestMarketStatsResponseSchema = z
  .object({
    symbol: z.string().min(1),
    timestamp_ms: PhoenixJsSafeU64StringSchema,
    mark_price: z.number().finite().positive(),
    oracle_price: z.number().finite().positive(),
    prev_day_mark_price: z.number().finite().positive(),
    open_interest: z.number().finite().nonnegative(),
    day_volume_usd: z.number().finite().nonnegative(),
    day_volume_base: z.number().finite().nonnegative(),
    current_funding_rate: z.number().finite(),
    eight_hour_funding_rate: z.number().finite(),
    annualized_funding_rate: z.number().finite(),
    circulating_supply: z.number().finite().nullable().optional(),
    market_cap: z.number().finite().nullable().optional(),
  })
  .passthrough();

export type PhoenixLatestMarketStatsResponse = z.infer<
  typeof PhoenixLatestMarketStatsResponseSchema
>;

/**
 * Official REST contract for individual fill records inside
 * `GET /v1/trades/{symbol}/fills` (`FillRecord` in Phoenix OpenAPI 3.1.0).
 *
 * `instructionType` is intentionally kept open-ended (`string`) because
 * Phoenix's OpenAPI specification does not define a closed enum.
 */
export const PhoenixFillRecordSchema = z
  .object({
    marketSymbol: z.string().min(1),
    baseQty: z.string().min(1),
    quoteQty: z.string().min(1),
    price: z.string().min(1),
    timestamp: z.string().min(1),
    transactionSignature: z.string().min(1),
    instructionType: z.string().min(1),
  })
  .passthrough();

export type PhoenixFillRecord = z.infer<typeof PhoenixFillRecordSchema>;

/**
 * Official REST contract for `GET /v1/trades/{symbol}/fills`
 * (`FillsResponse` in Phoenix OpenAPI 3.1.0).
 */
export const PhoenixFillsResponseSchema = z
  .object({
    data: z.array(PhoenixFillRecordSchema),
    hasMore: z.boolean(),
    nextCursor: z.string().nullable().optional(),
    prevCursor: z.string().nullable().optional(),
  })
  .passthrough();

export type PhoenixFillsResponse = z.infer<typeof PhoenixFillsResponseSchema>;

const STRICT_ISO_8601_DATETIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Strict ISO-8601 / RFC-3339 date-time validator and parser.
 * Requires an explicit timezone (`Z` or `±HH:MM`), rejects rolled-over calendar
 * dates (e.g. `2026-02-30T00:00:00Z`), and rejects malformed or out-of-range values.
 */
export function parseStrictIso8601TimestampMs(raw: unknown): number | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 64) {
    return null;
  }
  const match = STRICT_ISO_8601_DATETIME_PATTERN.exec(raw);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const tz = match[8];

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }

  const utcDateCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    utcDateCheck.getUTCFullYear() !== year ||
    utcDateCheck.getUTCMonth() !== month - 1 ||
    utcDateCheck.getUTCDate() !== day
  ) {
    return null;
  }

  if (tz && tz !== "Z") {
    const tzHours = Number(tz.slice(1, 3));
    const tzMins = Number(tz.slice(4, 6));
    if (tzHours > 23 || tzMins > 59) {
      return null;
    }
  }

  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

export const PhoenixStrictIso8601DateTimeSchema = z
  .string()
  .refine(
    (val) => parseStrictIso8601TimestampMs(val) !== null,
    "Expected valid ISO-8601 date-time string with timezone",
  );

/**
 * Official OpenAPI 3.1.0 `MarketCalendarStateView` enum.
 * Strictly `"open" | "afterHours"` — never invents `"closed"`.
 */
export const PhoenixMarketCalendarStateViewSchema = z.enum([
  "open",
  "afterHours",
]);

export type PhoenixMarketCalendarStateView = z.infer<
  typeof PhoenixMarketCalendarStateViewSchema
>;

/**
 * Official REST contract for `GET /v1/market/{symbol}/next-market-calendar-transition`
 * (`NextMarketCalendarTransition` in Phoenix OpenAPI 3.1.0).
 *
 * - Required: `market`, `marketCalendarId`, `calendarUri`, `loadedAt`, `currentState`.
 * - Optional and nullable: `nextMarketState`, `utcNextTransition`.
 * - `calendarUri` is validated on the wire only; EXITIQ never fetches, caches,
 *   exposes, or persists `calendarUri`.
 */
export const PhoenixNextMarketCalendarTransitionResponseSchema = z
  .object({
    market: z.string().trim().min(1),
    marketCalendarId: z.string().trim().min(1),
    calendarUri: z.string().trim().min(1),
    loadedAt: PhoenixStrictIso8601DateTimeSchema,
    currentState: PhoenixMarketCalendarStateViewSchema,
    nextMarketState: PhoenixMarketCalendarStateViewSchema.nullable().optional(),
    utcNextTransition: PhoenixStrictIso8601DateTimeSchema.nullable().optional(),
  })
  .passthrough();

export type PhoenixNextMarketCalendarTransitionResponse = z.infer<
  typeof PhoenixNextMarketCalendarTransitionResponseSchema
>;

const MAX_DATE_EPOCH_MS_BIGINT = 8_640_000_000_000_000n;
const MAX_UINT64_BIGINT = 18_446_744_073_709_551_615n;

/**
 * Safely parses a Phoenix `JsSafeU64` Unix millisecond timestamp string into
 * a validated JS safe integer and ISO-8601 UTC string.
 * Returns `null` when out of safe/Date bounds or malformed.
 */
export function parseJsSafeUint64TimestampMs(
  raw: unknown,
): { timestamp_ms: number; timestamp_utc: string } | null {
  if (typeof raw !== "string" || !/^\d{1,20}$/.test(raw)) {
    return null;
  }
  let parsed: bigint;
  try {
    parsed = BigInt(raw);
  } catch {
    return null;
  }
  if (
    parsed < 0n ||
    parsed > MAX_UINT64_BIGINT ||
    parsed > MAX_DATE_EPOCH_MS_BIGINT ||
    parsed > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    return null;
  }
  const ms = Number(parsed);
  if (!Number.isSafeInteger(ms)) {
    return null;
  }
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) {
    return null;
  }
  return {
    timestamp_ms: ms,
    timestamp_utc: date.toISOString(),
  };
}

/**
 * Strict request schema for POST /api/perps/assessments.
 * Explicitly `.strict()` so wallet, taker, privateKey, order, or signing fields
 * are rejected fail-closed.
 */
export const PerpsExitAssessmentRequestSchema = z
  .object({
    symbol: PhoenixMarketSymbolSchema,
    side: z.enum(["long", "short"]),
    notional_usd: z
      .number()
      .finite()
      .min(10, "Position notional must be at least $10 USD")
      .max(500_000_000, "Position notional exceeds $500,000,000 assessment cap"),
    entry_price: z.number().finite().positive().optional(),
    collateral_usd: z.number().finite().positive().max(500_000_000).optional(),
    leverage: z.number().finite().min(1).max(100).optional(),
  })
  .strict();

export type PerpsExitAssessmentRequest = z.infer<
  typeof PerpsExitAssessmentRequestSchema
>;

export type PerpsFreshnessStatus = "live" | "stale" | "unavailable";

export type PerpsCollateralInputMode =
  | "explicit_collateral"
  | "leverage"
  | "default_1x";

export type PerpsOpenInterestCapStatus =
  | "VALID"
  | "ZERO_CAP"
  | "MISSING"
  | "INVALID_OR_UNSAFE";

export type PerpsTierSelectionStatus =
  | "MATCHED_TIER"
  | "ABOVE_ALL_PUBLISHED_TIERS"
  | "LEGACY_SINGLE_TIER_FALLBACK"
  | "UNAVAILABLE_MISSING_METADATA"
  | "UNAVAILABLE_INVALID_METADATA";

export type PerpsUniformTickGridStatus =
  | "EVALUATED"
  | "UNAVAILABLE_MISSING_TICK_SIZE"
  | "UNAVAILABLE_PRECISION"
  | "UNAVAILABLE_NUMERIC_OVERFLOW";

export type PerpsIllustrativeLiquidationPriceStatus =
  | "ESTIMATED"
  | "ALREADY_BELOW_ILLUSTRATIVE_MM"
  | "NO_POSITIVE_LIQUIDATION_PRICE"
  | "UNAVAILABLE";

export interface PerpsLeverageTier {
  max_leverage: number;
  max_size_base_lots: number;
}

/** Max trimmed digits accepted before `BigInt` OI-cap parsing (u64 max is 20 digits; prevents oversized-string DoS). */
export const MAX_OI_CAP_STRING_LENGTH = 20;
/** Max `|baseLotsDecimals|` where `10^|d|` is an exact IEEE-754 integer (`<= 1e15 < Number.MAX_SAFE_INTEGER`). */
export const MAX_BASE_LOTS_DECIMALS_ABS = 15;
/** Max combined base-10 exponent magnitude for exact `BigInt` rational lot conversion (prevents `10n ** huge` DoS). */
export const MAX_RATIONAL_EXP10_ABS = 80;

const MAX_SAFE_INTEGER_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Parses any finite strictly positive JS number's canonical decimal
 * representation into exact `{ coeff, exp10 }` such that `val === coeff * 10^exp10`.
 * Supports standard decimals and scientific notation (e.g. `4e-7`, `1.25e+21`).
 */
function parsePositiveFiniteDecimal(
  val: number,
): { coeff: bigint; exp10: number } | null {
  if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) {
    return null;
  }
  const s = val.toString().toLowerCase();
  const parts = s.split("e");
  if (parts.length > 2) return null;
  const mantissa = parts[0];
  if (!mantissa) return null;
  const exp = parts[1] !== undefined ? Number(parts[1]) : 0;
  if (!Number.isInteger(exp)) return null;

  const mantissaParts = mantissa.split(".");
  if (mantissaParts.length > 2) return null;
  const intPart = mantissaParts[0] ?? "";
  const fracPart = mantissaParts[1] ?? "";
  if (!/^\d+$/.test(intPart) || (fracPart.length > 0 && !/^\d+$/.test(fracPart))) {
    return null;
  }
  const rawDigits = `${intPart}${fracPart}`.replace(/^0+/, "");
  if (rawDigits.length === 0) return null;
  return {
    coeff: BigInt(rawDigits),
    exp10: exp - fracPart.length,
  };
}

/**
 * Exact `BigInt` rational ceiling for `ceil((notionalUsd / markPrice) * 10^baseLotsDecimals)`.
 *
 * - Eliminates IEEE-754 binary64 division and negative-decimal (`10^-2 = 0.01`) drift.
 * - Uses zero ULP snapping heuristics, so genuine fractional base lots are NEVER undercounted.
 * - Returns `null` on invalid inputs, extreme exponents, or results exceeding `Number.MAX_SAFE_INTEGER`.
 */
export function computeExactBaseLotsFromNotional(
  notionalUsd: number,
  markPrice: number,
  baseLotsDecimals: number,
): number | null {
  if (
    typeof baseLotsDecimals !== "number" ||
    !Number.isInteger(baseLotsDecimals) ||
    Math.abs(baseLotsDecimals) > MAX_BASE_LOTS_DECIMALS_ABS
  ) {
    return null;
  }
  const n = parsePositiveFiniteDecimal(notionalUsd);
  const m = parsePositiveFiniteDecimal(markPrice);
  if (n === null || m === null) return null;

  const exp10 = n.exp10 - m.exp10 + baseLotsDecimals;
  if (!Number.isInteger(exp10) || Math.abs(exp10) > MAX_RATIONAL_EXP10_ABS) {
    return null;
  }

  const num = exp10 >= 0 ? n.coeff * 10n ** BigInt(exp10) : n.coeff;
  const den = exp10 < 0 ? m.coeff * 10n ** BigInt(-exp10) : m.coeff;
  if (den <= 0n) return null;

  const lots = (num + den - 1n) / den;
  if (lots <= 0n || lots > MAX_SAFE_INTEGER_BIGINT) {
    return null;
  }
  return Number(lots);
}

/**
 * Exact `BigInt` rational ceiling for `ceil(baseUnits * 10^baseLotsDecimals)`
 * with zero ULP snapping heuristics.
 */
export function convertBaseUnitsToLots(
  baseUnits: number,
  baseLotsDecimals: number,
): number | null {
  if (
    typeof baseLotsDecimals !== "number" ||
    !Number.isInteger(baseLotsDecimals) ||
    Math.abs(baseLotsDecimals) > MAX_BASE_LOTS_DECIMALS_ABS
  ) {
    return null;
  }
  const q = parsePositiveFiniteDecimal(baseUnits);
  if (q === null) return null;

  const exp10 = q.exp10 + baseLotsDecimals;
  if (!Number.isInteger(exp10) || Math.abs(exp10) > MAX_RATIONAL_EXP10_ABS) {
    return null;
  }

  const num = exp10 >= 0 ? q.coeff * 10n ** BigInt(exp10) : q.coeff;
  const den = exp10 < 0 ? 10n ** BigInt(-exp10) : 1n;
  const lots = (num + den - 1n) / den;
  if (lots <= 0n || lots > MAX_SAFE_INTEGER_BIGINT) {
    return null;
  }
  return Number(lots);
}

/**
 * Converts a validated non-negative safe-integer base-lot count into base units
 * using exact integer powers of 10 (`10^|d|` for `|d| <= 15`).
 */
export function convertLotsToBaseUnits(
  baseLots: number,
  baseLotsDecimals: number,
): number | null {
  if (
    typeof baseLots !== "number" ||
    !Number.isSafeInteger(baseLots) ||
    baseLots < 0
  ) {
    return null;
  }
  if (
    typeof baseLotsDecimals !== "number" ||
    !Number.isInteger(baseLotsDecimals) ||
    Math.abs(baseLotsDecimals) > MAX_BASE_LOTS_DECIMALS_ABS
  ) {
    return null;
  }
  if (baseLots === 0) return 0;
  if (baseLotsDecimals === 0) return baseLots;
  const scale = 10 ** Math.abs(baseLotsDecimals);
  const result = baseLotsDecimals > 0 ? baseLots / scale : baseLots * scale;
  return Number.isFinite(result) && result >= 0 ? result : null;
}

/**
 * Validates and parses Phoenix's `openInterestCapBaseLots` (`string | number | undefined`)
 * with an explicit pre-`BigInt` string length ceiling (`MAX_OI_CAP_STRING_LENGTH = 20`)
 * and `Number.MAX_SAFE_INTEGER` precision enforcement.
 */
export function parseOpenInterestCapBaseLots(raw: unknown): {
  cap: number | null;
  status: PerpsOpenInterestCapStatus;
} {
  if (raw === undefined || raw === null) {
    return { cap: null, status: "MISSING" };
  }
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw) || raw < 0) {
      return { cap: null, status: "INVALID_OR_UNSAFE" };
    }
    return { cap: raw, status: raw === 0 ? "ZERO_CAP" : "VALID" };
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (
      trimmed.length === 0 ||
      trimmed.length > MAX_OI_CAP_STRING_LENGTH ||
      !/^\d+$/.test(trimmed)
    ) {
      return { cap: null, status: "INVALID_OR_UNSAFE" };
    }
    const parsed = BigInt(trimmed);
    if (parsed > MAX_SAFE_INTEGER_BIGINT) {
      return { cap: null, status: "INVALID_OR_UNSAFE" };
    }
    const num = Number(parsed);
    return { cap: num, status: num === 0 ? "ZERO_CAP" : "VALID" };
  }
  return { cap: null, status: "INVALID_OR_UNSAFE" };
}

export type PerpsBookIntegrityStatus =
  | "NORMAL"
  | "DEGRADED_SANITIZED"
  | "CROSSED_OR_LOCKED"
  | "ONE_SIDED"
  | "EMPTY";

export type PerpsCoverageStatus =
  | "FULL_DEPTH"
  | "PARTIAL_DEPTH"
  | "ZERO_DEPTH"
  | "UNVERIFIED_SANITIZED_DEPTH"
  | "UNAVAILABLE_INVALID_TARGET"
  | "UNAVAILABLE_ARITHMETIC_OVERFLOW";

export type PerpsCoverageTrustStatus =
  | "AUTHORITATIVE_VISIBLE_BOOK"
  | "UNVERIFIED_SANITIZED_SUBSET"
  | "UNAVAILABLE";

export type PerpsCostBasisScope =
  | "FULL_POSITION"
  | "FILLED_SLICE_ONLY"
  | "SANITIZED_SUBSET_ONLY"
  | "NO_FILL"
  | "UNAVAILABLE";

export type PerpsMeasurementReasonCode =
  | "OK"
  | "INVALID_TARGET_SIZE"
  | "TARGET_SIZE_OVERFLOW_OR_UNDERFLOW"
  | "INVALID_MARK_PRICE"
  | "WALK_ARITHMETIC_OVERFLOW"
  | "STRESS_SCALING_OVERFLOW"
  | "STRESS_SCALING_INVALID_INPUT"
  | "IMPLIED_LEVERAGE_OVERFLOW"
  | "FEE_OR_MARGIN_ARITHMETIC_OVERFLOW"
  | "DISCARDED_COUNT_OVERFLOW"
  | "SANITIZED_SUBSET_ONLY";

export type PerpsDiscardedCountStatus =
  | "EXACT"
  | "AGGREGATE_ONLY_UNKNOWN_SIDES"
  | "OVERFLOW_OR_INVALID";

export interface NormalizedOrderbookSideResult {
  levels: PhoenixOrderbookLevel[];
  discarded_invalid_levels_count: number;
  overflow_detected: boolean;
  overflow_prices_count: number;
}

export interface OrderbookSanitizationSummary {
  /** Exact total discarded invalid/overflow levels, or `null` when count arithmetic overflowed safe integer bounds or prior diagnostics were invalid/contradictory. */
  discarded_invalid_levels_count: number | null;
  /** Exact bid-side discarded count, or `null` when only an aggregate legacy count was provided or count arithmetic overflowed/was invalid. */
  discarded_bid_levels_count: number | null;
  /** Exact ask-side discarded count, or `null` when only an aggregate legacy count was provided or count arithmetic overflowed/was invalid. */
  discarded_ask_levels_count: number | null;
  /** Conservative indicator that at least one invalid/overflow level discard occurred (or could not be ruled out due to invalid/overflowed diagnostics). */
  discarded_levels_detected?: boolean;
  /** Provenance/exactness status for discarded-level counts. */
  discarded_count_status?: PerpsDiscardedCountStatus;
  duplicate_overflow_detected: boolean;
  bid_overflow_detected: boolean;
  ask_overflow_detected: boolean;
  /** Exact total count of price levels affected by duplicate-sum/notional overflow, or `null` when overflow occurred and the exact aggregate cannot be established from upstream diagnostics. */
  overflow_prices_count: number | null;
  /** `null` when upstream provided only an aggregate overflow count without unambiguous per-side attribution. */
  bid_overflow_prices_count: number | null;
  /** `null` when upstream provided only an aggregate overflow count without unambiguous per-side attribution. */
  ask_overflow_prices_count: number | null;
}

export interface TopOfBookMetrics {
  best_bid: number | null;
  best_ask: number | null;
  book_integrity_status: PerpsBookIntegrityStatus;
  raw_mid_price: number | null;
  display_mid_price: number | null;
  spread_bps: number | null;
}

/**
 * Overflow-safe finite rounding helper.
 *
 * - Rejects non-finite inputs (`NaN`, `±Infinity`) by returning `null`.
 * - Avoids `val * 10^decimals` overflow for large finite magnitudes (beyond
 *   `2^52`, IEEE 754 doubles already have no fractional digits).
 * - Guarantees the returned value is always a finite `number` or `null`.
 */
export function safeRoundFinite(val: number, decimals: number): number | null {
  if (!Number.isFinite(val)) return null;
  if (val === 0) return 0;
  if (!Number.isInteger(decimals) || decimals < 0) return null;
  // Beyond 2^52 (~4.5e15), IEEE 754 binary64 has zero fractional precision;
  // multiplying by 10^decimals only risks overflow without changing the value.
  if (decimals === 0 || Math.abs(val) >= 4_503_599_627_370_496) {
    const roundedInt = Math.round(val);
    return Number.isFinite(roundedInt) ? roundedInt : null;
  }
  const factor = 10 ** decimals;
  if (!Number.isFinite(factor) || factor <= 0) return null;
  const scaled = val * factor;
  if (!Number.isFinite(scaled)) return null;
  const rounded = Math.round(scaled) / factor;
  return Number.isFinite(rounded) ? rounded : null;
}

export function roundSchemaMetric(val: number, decimals: number): number | null {
  return safeRoundFinite(val, decimals);
}

/**
 * Computes cumulative USD depth (`sum(price * size)`) across order-book levels
 * with strict product, cumulative-sum, and rounding overflow protection.
 *
 * - Empty book (`[]`) returns `{ total_usd: 0, overflow_detected: false }`.
 * - If any level has invalid/non-finite fields, product overflow (`p * s`),
 *   cumulative-sum overflow, or non-finite rounded result, returns
 *   `{ total_usd: null, overflow_detected: true }` — never `Infinity` and
 *   never substituting `0` for an unavailable aggregate.
 */
export function computeAggregateDepthUsd(
  levels: readonly PhoenixOrderbookLevel[],
): { total_usd: number | null; overflow_detected: boolean } {
  let total = 0;
  for (const [price, size] of levels) {
    if (
      !Number.isFinite(price) ||
      !Number.isFinite(size) ||
      price <= 0 ||
      size <= 0
    ) {
      return { total_usd: null, overflow_detected: true };
    }
    const levelUsd = price * size;
    if (!Number.isFinite(levelUsd)) {
      return { total_usd: null, overflow_detected: true };
    }
    const nextTotal = total + levelUsd;
    if (!Number.isFinite(nextTotal)) {
      return { total_usd: null, overflow_detected: true };
    }
    total = nextTotal;
  }
  const rounded = safeRoundFinite(total, 2);
  if (rounded === null) {
    return { total_usd: null, overflow_detected: true };
  }
  return { total_usd: rounded, overflow_detected: false };
}

/**
 * Filters non-positive/non-finite tuples, aggregates duplicate exact price
 * levels (`[p, s1], [p, s2] -> [p, s1 + s2]`), detects duplicate-sum or
 * notional overflow (never emitting `Infinity` or `NaN`), sorts canonically
 * (`bids` descending; `asks` ascending), and returns full sanitization diagnostics.
 */
export function normalizeOrderbookLevelsWithDiagnostics(
  levels: readonly PhoenixOrderbookLevel[],
  side: "bids" | "asks",
): NormalizedOrderbookSideResult {
  const aggregated = new Map<number, number>();
  const levelCountsByPrice = new Map<number, number>();
  const overflowPrices = new Set<number>();
  let discardedInvalid = 0;

  for (const tuple of levels) {
    const price = tuple?.[0];
    const size = tuple?.[1];
    if (
      !Number.isFinite(price) ||
      !Number.isFinite(size) ||
      price <= 0 ||
      size <= 0
    ) {
      discardedInvalid += 1;
      continue;
    }

    if (overflowPrices.has(price)) {
      discardedInvalid += 1;
      continue;
    }

    const prev = aggregated.get(price) ?? 0;
    const nextSum = prev + size;
    const notionalCheck = price * nextSum;
    if (!Number.isFinite(nextSum) || !Number.isFinite(notionalCheck)) {
      const priorCount = levelCountsByPrice.get(price) ?? 0;
      discardedInvalid += priorCount + 1;
      aggregated.delete(price);
      levelCountsByPrice.delete(price);
      overflowPrices.add(price);
      continue;
    }

    aggregated.set(price, nextSum);
    levelCountsByPrice.set(price, (levelCountsByPrice.get(price) ?? 0) + 1);
  }

  const normalized: PhoenixOrderbookLevel[] = Array.from(aggregated.entries());
  normalized.sort((a, b) => (side === "bids" ? b[0] - a[0] : a[0] - b[0]));

  return {
    levels: normalized,
    discarded_invalid_levels_count: discardedInvalid,
    overflow_detected: overflowPrices.size > 0,
    overflow_prices_count: overflowPrices.size,
  };
}

/**
 * Filters non-positive/non-finite tuples, aggregates duplicate exact price
 * levels (`[p, s1], [p, s2] -> [p, s1 + s2]`), drops overflowed prices safely,
 * and sorts canonically (`bids` descending; `asks` ascending).
 */
export function normalizeOrderbookLevels(
  levels: readonly PhoenixOrderbookLevel[],
  side: "bids" | "asks",
): PhoenixOrderbookLevel[] {
  return normalizeOrderbookLevelsWithDiagnostics(levels, side).levels;
}

/**
 * Evaluates top-of-book integrity from canonical best bid, best ask, and
 * optional whole-book sanitization diagnostics.
 *
 * Precedence:
 * 1. `CROSSED_OR_LOCKED`: surviving `bestBid >= bestAsk` (active price inversion).
 * 2. `DEGRADED_SANITIZED`: at least one invalid or overflowed level was discarded
 *    on either side (even if all levels on one or both sides were discarded —
 *    never misclassifies corruption-induced emptiness as a clean `EMPTY` or `ONE_SIDED` book).
 * 3. `EMPTY`: clean book with zero resting bids and zero resting asks.
 * 4. `ONE_SIDED`: clean book with resting levels on only one side.
 * 5. `NORMAL`: clean two-sided uncrossed book (`bestBid < bestAsk`, zero discards/overflows).
 */
export function detectOrderbookIntegrity(
  bestBid: number | null,
  bestAsk: number | null,
  sanitization?: Pick<
    OrderbookSanitizationSummary,
    | "discarded_invalid_levels_count"
    | "duplicate_overflow_detected"
    | "discarded_levels_detected"
    | "discarded_count_status"
  >,
): PerpsBookIntegrityStatus {
  if (bestBid !== null && bestAsk !== null && bestBid >= bestAsk) {
    return "CROSSED_OR_LOCKED";
  }
  if (
    sanitization &&
    (sanitization.discarded_levels_detected === true ||
      sanitization.discarded_invalid_levels_count === null ||
      sanitization.discarded_invalid_levels_count > 0 ||
      sanitization.discarded_count_status === "AGGREGATE_ONLY_UNKNOWN_SIDES" ||
      sanitization.discarded_count_status === "OVERFLOW_OR_INVALID" ||
      sanitization.duplicate_overflow_detected)
  ) {
    return "DEGRADED_SANITIZED";
  }
  if (bestBid === null && bestAsk === null) return "EMPTY";
  if (bestBid === null || bestAsk === null) return "ONE_SIDED";
  return "NORMAL";
}

/**
 * Computes top-of-book integrity, overflow-safe unrounded midpoint, display
 * midpoint, and unrounded-midpoint `spread_bps` identically across client and
 * exit-engine.
 *
 * - Midpoint uses `(bestBid + bestAsk) / 2` when `bestBid + bestAsk` is finite
 *   and falls back to `bestBid / 2 + bestAsk / 2` to prevent sum overflow on
 *   large finite prices.
 * - Midpoint, display midpoint, and spread are all validated for finiteness.
 * - If a book would otherwise be classified `"NORMAL"` but any required
 *   top-of-book calculation (midpoint, display midpoint, or spread) fails or
 *   produces a non-finite result, `book_integrity_status` is downgraded to
 *   `"DEGRADED_SANITIZED"` and midpoint/spread outputs are suppressed (`null`).
 */
export function computeTopOfBookMetrics(
  normalizedBids: readonly PhoenixOrderbookLevel[],
  normalizedAsks: readonly PhoenixOrderbookLevel[],
  sanitization?: Pick<
    OrderbookSanitizationSummary,
    | "discarded_invalid_levels_count"
    | "duplicate_overflow_detected"
    | "discarded_levels_detected"
    | "discarded_count_status"
  >,
): TopOfBookMetrics {
  const rawBestBid = normalizedBids[0]?.[0] ?? null;
  const rawBestAsk = normalizedAsks[0]?.[0] ?? null;
  const bestBid =
    rawBestBid !== null && Number.isFinite(rawBestBid) ? rawBestBid : null;
  const bestAsk =
    rawBestAsk !== null && Number.isFinite(rawBestAsk) ? rawBestAsk : null;
  const hasInvalidTopPrice =
    (rawBestBid !== null && (bestBid === null || bestBid <= 0)) ||
    (rawBestAsk !== null && (bestAsk === null || bestAsk <= 0));

  let status = detectOrderbookIntegrity(bestBid, bestAsk, sanitization);
  if (hasInvalidTopPrice && status !== "CROSSED_OR_LOCKED") {
    status = "DEGRADED_SANITIZED";
  }

  let rawMid: number | null = null;
  let displayMid: number | null = null;
  let spreadBps: number | null = null;

  if (status === "NORMAL" && bestBid !== null && bestAsk !== null) {
    if (bestBid > 0 && bestAsk > 0) {
      const directSum = bestBid + bestAsk;
      const candidateMid = Number.isFinite(directSum)
        ? directSum / 2
        : bestBid / 2 + bestAsk / 2;

      if (Number.isFinite(candidateMid) && candidateMid > 0) {
        const diff = bestAsk - bestBid;
        const ratio =
          Number.isFinite(diff) && diff > 0 ? diff / candidateMid : Number.NaN;
        const candidateSpread =
          Number.isFinite(ratio) && ratio >= 0
            ? roundSchemaMetric(ratio * 10_000, 2)
            : null;
        const candidateDisplayMid =
          Math.abs(candidateMid) >= 1e-4
            ? roundSchemaMetric(candidateMid, 6)
            : (() => {
                const p = Number(candidateMid.toPrecision(6));
                return Number.isFinite(p) && p > 0 ? p : null;
              })();

        if (
          candidateDisplayMid !== null &&
          Number.isFinite(candidateDisplayMid) &&
          candidateDisplayMid > 0 &&
          candidateSpread !== null &&
          Number.isFinite(candidateSpread) &&
          candidateSpread >= 0
        ) {
          rawMid = candidateMid;
          displayMid = candidateDisplayMid;
          spreadBps = candidateSpread;
        } else {
          // Required top-of-book arithmetic failed -> never report NORMAL quality
          status = "DEGRADED_SANITIZED";
        }
      } else {
        status = "DEGRADED_SANITIZED";
      }
    } else {
      status = "DEGRADED_SANITIZED";
    }
  }

  return {
    best_bid: bestBid,
    best_ask: bestAsk,
    book_integrity_status: status,
    raw_mid_price: rawMid,
    display_mid_price: displayMid,
    spread_bps: spreadBps,
  };
}

export interface PerpsMarketListItem {
  symbol: string;
  name: string;
  asset_class: string;
  market_status: string;
  max_leverage: number;
  /** Taker fee in bps, or `null` when upstream fee conversion overflows finite bounds (never substituted with `0`). */
  taker_fee_bps: number | null;
  /** Maker fee in bps, or `null` when upstream fee conversion overflows finite bounds (never substituted with `0`). */
  maker_fee_bps: number | null;
  maintenance_bps_of_initial: number;
  funding_interval_seconds: number;
  isolated_only: boolean;
  /** Verified market tick size in quote units per base unit, or `null` when missing/non-positive/non-finite. */
  tick_size?: number | null;
  /** True when Phoenix market metadata declares a configured `metadata.calendar.id` (never exposes `calendarUri`). */
  has_market_calendar?: boolean;
  market_pubkey: string | null;
  slot: number | null;
}

export interface PerpsFundingSummary {
  available: boolean;
  latest_rate_pct_per_interval: string | null;
  annualized_rate_pct_est: string | null;
  latest_timestamp_utc: string | null;
  interval_seconds: number;
  sample_count: number;
  warning: string | null;
}

export const PERPS_OI_HEADROOM_SCOPE_NOTE =
  "The published OI cap and remaining headroom are market-wide shared limits across all traders, not individual trader opening capacity.";

export const PERPS_RECENT_FILLS_DISCLOSURE =
  "Recent historical fills provide market-activity context only — they do not validate hypothetical book-walk estimates because pre-trade order books at past fill timestamps are not exposed by Phoenix REST, and public fills do not identify FIFO vs. Spline liquidity or counterparty counts.";

export const PERPS_FILLS_SIGN_CONVENTION_NOTE =
  "Taker sell/buy direction is an unverified empirical inference (not formally guaranteed by Phoenix OpenAPI, which documents baseQty and quoteQty only as human-readable strings). Directional counts and sweep sides are inferred only when negative baseQty values and 100% opposite-sign baseQty/quoteQty pairs are observed (<0 inferred sell, >0 inferred buy); otherwise directional fields remain null/unknown.";

export const PERPS_MARKET_CALENDAR_DISCLOSURE =
  "Market calendar session status reflects Phoenix's public calendar transition endpoint (open or afterHours). During afterHours periods, Phoenix documents that mark-price movement bounds may tighten relative to internal pricing; EXITIQ never infers session state when calendar data is not queried, not found (HTTP 404), or unavailable.";

export type PerpsMarketCalendarStatus =
  | "available"
  | "not_found"
  | "unavailable"
  | "not_queried";

export interface PerpsMarketCalendarSummary {
  available: boolean;
  status: PerpsMarketCalendarStatus;
  freshness_status: PerpsFreshnessStatus;
  from_cache: boolean;
  fetched_at_utc: string | null;
  market_calendar_id: string | null;
  loaded_at_utc: string | null;
  current_state: PhoenixMarketCalendarStateView | null;
  next_market_state: PhoenixMarketCalendarStateView | null;
  utc_next_transition: string | null;
  disclosure: string;
  warning: string | null;
}

export type PerpsFillsSignedConventionObservation =
  | "BOTH_SIGNS_OBSERVED"
  | "NEGATIVE_ONLY"
  | "POSITIVE_ONLY_UNVERIFIED_SIGN_CONVENTION"
  | "NONE";

export type PerpsFillsDirectionInferenceStatus =
  | "EMPIRICAL_OPPOSITE_SIGN_INFERENCE"
  | "UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION"
  | "NONE";

export interface PerpsMarketStatsSummary {
  available: boolean;
  status: "available" | "unavailable";
  freshness_status: PerpsFreshnessStatus;
  from_cache: boolean;
  fetched_at_utc: string | null;
  stats_timestamp_ms: number | null;
  stats_timestamp_utc: string | null;
  upstream_symbol: string | null;
  mark_price: number | null;
  oracle_price: number | null;
  prev_day_mark_price: number | null;
  /** Open interest in human base units (NEVER scaled by `baseLotsDecimals`). */
  open_interest_base: number | null;
  /** Open interest valued in USD at snapshot mark price (`null` on overflow/unavailable). */
  open_interest_usd: number | null;
  /** 24-hour trading volume in human base units (NEVER scaled by `baseLotsDecimals`). */
  day_volume_base: number | null;
  /** 24-hour trading volume in USD. */
  day_volume_usd: number | null;
  current_funding_rate: number | null;
  eight_hour_funding_rate: number | null;
  annualized_funding_rate: number | null;
  circulating_supply: number | null;
  market_cap: number | null;
  warning: string | null;
}

export interface PerpsRecentFillSweep {
  transaction_signature: string;
  taker_side: "taker_sell" | "taker_buy" | "unknown";
  notional_usd: number;
  base_size: number;
  vwap_price: number;
  touch_price: number | null;
  fill_count: number;
  distinct_price_levels: number;
  intra_tx_sweep_bps: number | null;
  timestamp_utc: string;
}

export interface PerpsRecentFillsSummary {
  available: boolean;
  status: "available" | "empty" | "unavailable";
  freshness_status: PerpsFreshnessStatus;
  from_cache: boolean;
  fetched_at_utc: string | null;
  sample_limit: 200;
  has_more: boolean | null;
  raw_fills_count: number;
  discarded_rows_count: number;
  mixed_direction_tx_count: number;
  /** Explicit empirical direction-inference status (never a contractually verified claim; Phoenix OpenAPI does not formally guarantee baseQty/quoteQty sign conventions). */
  direction_inference_status: PerpsFillsDirectionInferenceStatus;
  signed_direction_convention_observed: PerpsFillsSignedConventionObservation;
  sign_convention_note: string;
  window_start_utc: string | null;
  window_end_utc: string | null;
  window_span_seconds: number | null;
  market_order_count: number;
  /** Empirically inferred taker sell `PlaceMarketOrder` count, or `null` when direction inference is unavailable. */
  taker_sell_order_count: number | null;
  /** Empirically inferred taker buy `PlaceMarketOrder` count, or `null` when direction inference is unavailable. */
  taker_buy_order_count: number | null;
  median_market_order_usd: number | null;
  max_market_order_usd: number | null;
  total_market_order_volume_usd: number | null;
  multi_level_sweep_count: number;
  max_observed_intra_tx_sweep_bps: number | null;
  uncross_crank_fills_count: number;
  uncross_crank_volume_usd: number | null;
  liquidation_fills_count: number;
  liquidation_volume_usd: number | null;
  other_instruction_fills_count: number;
  top_recent_sweeps: PerpsRecentFillSweep[];
  disclosure: string;
  warning: string | null;
}

export interface PerpsMarketSnapshot {
  schema_version: typeof PERPS_ASSESSMENT_SCHEMA_VERSION;
  source: "PHOENIX_PERPS_PUBLIC_REST_API";
  source_base_url: string;
  read_only: true;
  symbol: string;
  market: PerpsMarketListItem;
  mark_price: number;
  mark_price_slot: number;
  orderbook_slot: number;
  best_bid: number | null;
  best_ask: number | null;
  mid_price: number | null;
  spread_bps: number | null;
  book_integrity_status?: PerpsBookIntegrityStatus;
  orderbook_sanitization?: OrderbookSanitizationSummary;
  bids: PhoenixOrderbookLevel[];
  asks: PhoenixOrderbookLevel[];
  /** Cumulative resting bid depth in USD, or `null` when product/sum arithmetic overflows (never substitutes `0` for unavailable). */
  total_bid_depth_usd: number | null;
  /** Cumulative resting ask depth in USD, or `null` when product/sum arithmetic overflows (never substitutes `0` for unavailable). */
  total_ask_depth_usd: number | null;
  bid_levels_count: number;
  ask_levels_count: number;
  funding: PerpsFundingSummary;
  /** Optional live market statistics summary from `GET /v1/market/{symbol}/stats/latest` (non-fatal). */
  market_stats?: PerpsMarketStatsSummary;
  /** Optional compact `< 3 KB` recent fills summary from `GET /v1/trades/{symbol}/fills?limit=200` (non-fatal; never contains raw fill rows). */
  recent_fills?: PerpsRecentFillsSummary;
  /** Optional sanitized market-calendar transition summary from `GET /v1/market/{symbol}/next-market-calendar-transition` (non-fatal; never fetches or exposes `calendarUri`). */
  market_calendar?: PerpsMarketCalendarSummary;
  risk_parameters: {
    max_leverage: number;
    /** Initial margin rate (`(1 / max_leverage) * 100`), or `null` if arithmetic overflows. */
    initial_margin_rate_pct: number | null;
    maintenance_factor_bps: number;
    /** Illustrative single-position MMR %, or `null` if arithmetic overflows. */
    implied_single_position_mmr_pct: number | null;
    risk_parameters_reason?: "OK" | "FEE_OR_MARGIN_ARITHMETIC_OVERFLOW";
    cancel_order_factor_bps: number | null;
    backstop_factor_bps: number | null;
    high_risk_factor_bps: number | null;
    /** Positive uPnL credit factor in bps (`[0, 10_000]`); `null` / omitted when absent from upstream (defaults to `10_000` bps in explicit collateral mode). */
    upnl_factor_bps?: number | null;
    /** Market base-lot decimal exponent (`10^base_lots_decimals` lots per base unit; may be negative, e.g. `-2` on kBONK). */
    base_lots_decimals?: number | null;
    /** Market-wide Phoenix OI cap in base lots (shared across ALL traders; never individual opening capacity), or `null` if missing/invalid/unsafe. */
    open_interest_cap_base_lots?: number | null;
    /** Validation/presence status for `open_interest_cap_base_lots`. */
    open_interest_cap_status?: PerpsOpenInterestCapStatus;
    /** Published Phoenix leverage tiers (`max_leverage`, `max_size_base_lots`). Omitted only on legacy/minimal pre-M1-C snapshots. */
    leverage_tiers?: PerpsLeverageTier[];
    taker_fee_rate: number;
    maker_fee_rate: number;
  };
  data_freshness: {
    fetched_at_utc: string;
    age_seconds: number;
    freshness_status: PerpsFreshnessStatus;
    from_cache: boolean;
    upstream_warning: string | null;
    endpoints_queried: string[];
    /** Absolute Solana slot delta `|orderbook_slot - mark_price_slot|`, or `null` when either slot is unavailable/invalid. */
    slot_skew?: number | null;
    /** True when orderbook and mark-price feeds mixed live and stale cached entries. */
    mixed_feed_freshness?: boolean;
    /** Explicit warning when `slot_skew > 25`, slot metadata is invalid, or feeds mixed live/stale caches. */
    slot_skew_warning?: string | null;
  };
}

export const PERPS_EXECUTION_DISCLAIMER =
  "Displayed Phoenix order-book depth is a point-in-time read-only snapshot — NOT a guaranteed executable fill. Real execution faces queue priority, order cancellations, latency, MEV, and rapid liquidity shifts.";

export const PERPS_MARGIN_DISCLAIMER =
  "Illustrative single-position maintenance margin estimate derived from Phoenix's verified market maxLeverage and riskFactors.maintenanceBps assuming 100% USDC collateral, zero other positions, zero pending risk-increasing orders, and zero unsettled funding. Official Phoenix liquidations depend on unified cross-margin Account Health — do not treat this as an official liquidation price.";

export const PERPS_STRESS_DISCLAIMER =
  "Stress scenarios apply explicit hypothetical adverse price shocks (-5%/-12%/-20% for longs; +5%/+12%/+20% for shorts) and hypothetical visible order-book depth haircuts (-25%/-50%/-75%). They are analytical estimates, not market forecasts. Because uniform scaling of mark, midpoint, and resting book prices leaves mid-relative slippage unchanged, changes in stressed mid-relative slippage are driven by the hypothetical depth haircut rather than the price-level shock alone. Stressed equity and exit-friction estimates exclude Phoenix's 10 bps forced-liquidation fee and do not represent a guaranteed liquidation price or guaranteed surviving equity.";
