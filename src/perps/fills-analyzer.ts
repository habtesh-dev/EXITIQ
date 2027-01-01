import {
  PERPS_FILLS_SIGN_CONVENTION_NOTE,
  PERPS_RECENT_FILLS_DISCLOSURE,
  safeRoundFinite,
  type PerpsFillsDirectionInferenceStatus,
  type PerpsFillsSignedConventionObservation,
  type PerpsFreshnessStatus,
  type PerpsRecentFillSweep,
  type PerpsRecentFillsSummary,
} from "./phoenix.schema.js";

/**
 * Pure, deterministic, read-only analyzer for recent Phoenix Perpetuals fills
 * returned by `GET /v1/trades/{symbol}/fills?limit=200`.
 *
 * Epistemic and security boundaries:
 * - Zero network I/O, zero filesystem access, zero signing/execution primitives.
 * - Never retains or returns raw fill rows; outputs a compact `< 3,072`-byte
 *   UTF-8 summary with at most 5 recent multi-level `PlaceMarketOrder` sweeps.
 * - Recent fills provide market-activity context ONLY — they never validate
 *   hypothetical book-walk estimates and never infer FIFO vs. Spline makers.
 * - Empirical direction-inference rule (M4A-01 / ACC-01): Phoenix's OpenAPI
 *   3.1.0 spec documents `baseQty` and `quoteQty` only as human-readable
 *   strings without guaranteeing a signed convention. Directional counts
 *   (`taker_sell_order_count`, `taker_buy_order_count`) and directional sweep
 *   fields (`taker_side`, `touch_price`, `intra_tx_sweep_bps`) are populated as
 *   an explicit empirical inference (`EMPIRICAL_OPPOSITE_SIGN_INFERENCE` —
 *   never as an authoritative contract) ONLY when:
 *     1. At least one valid `PlaceMarketOrder` row has negative `baseQty`
 *        (ruling out unsigned positive-only feeds), AND
 *     2. 100% of valid `PlaceMarketOrder` rows exhibit opposite-sign
 *        base/quote pairs (`baseQty * quoteQty < 0`).
 *   Otherwise `direction_inference_status` is
 *   `UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION` (or `NONE` when no usable market
 *   orders exist) and directional metrics remain `null` / `"unknown"` while
 *   direction-independent volume aggregates are preserved.
 */

export const RECENT_FILLS_SAMPLE_LIMIT = 200 as const;
export const MAX_TOP_RECENT_SWEEPS = 5;
export const MAX_FILLS_SUMMARY_BYTES = 3 * 1024; // 3,072 bytes strict ceiling

const MAX_FETCHED_AT_UTC_BYTES = 64;
const STRICT_DECIMAL_PATTERN =
  /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d{1,3})?$/;
const STRICT_ISO_DATETIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

export interface SummarizeRecentFillsOptions {
  hasMore?: boolean | null;
  freshnessStatus?: PerpsFreshnessStatus;
  fromCache?: boolean;
  fetchedAtUtc?: string | null;
  warning?: string | null;
}

/**
 * Strict decimal-string parser. Rejects non-strings, empty strings, whitespace,
 * booleans, nulls, `NaN`, `Infinity`, hex/binary literals, and malformed strings.
 */
export function parseStrictFillDecimal(raw: unknown): number | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 64) {
    return null;
  }
  if (!STRICT_DECIMAL_PATTERN.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/**
 * Strict ISO-8601 date-time parser that rejects non-ISO formats and invalid
 * rolled-over calendar dates (e.g. `2026-02-30T00:00:00Z`).
 */
export function parseStrictFillTimestampMs(raw: unknown): number | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 64) {
    return null;
  }
  const match = STRICT_ISO_DATETIME_PATTERN.exec(raw);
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

  // Validate exact Gregorian calendar date without rollover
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

  const parsedMs = Date.parse(raw);
  return Number.isFinite(parsedMs) ? parsedMs : null;
}

/**
 * Truncates a string to at most `maxUtf8Bytes` without ever splitting a UTF-16
 * surrogate pair or emitting malformed Unicode.
 */
export function truncateUtf8Safe(input: string, maxUtf8Bytes: number): string {
  if (maxUtf8Bytes <= 0) return "";
  if (Buffer.byteLength(input, "utf-8") <= maxUtf8Bytes) {
    return input;
  }

  const ellipsis = "…";
  const ellipsisBytes = Buffer.byteLength(ellipsis, "utf-8"); // 3 bytes
  const targetBytes =
    maxUtf8Bytes > ellipsisBytes ? maxUtf8Bytes - ellipsisBytes : maxUtf8Bytes;

  let out = "";
  let usedBytes = 0;
  for (const cp of input) {
    const cpBytes = Buffer.byteLength(cp, "utf-8");
    if (usedBytes + cpBytes > targetBytes) {
      break;
    }
    out += cp;
    usedBytes += cpBytes;
  }

  if (maxUtf8Bytes > ellipsisBytes && out.length > 0) {
    const candidate = `${out}${ellipsis}`;
    if (Buffer.byteLength(candidate, "utf-8") <= maxUtf8Bytes) {
      return candidate;
    }
  }
  return out;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function safeAddUsd(current: number | null, delta: number): number | null {
  if (current === null || !Number.isFinite(delta) || delta < 0) {
    return null;
  }
  const next = current + delta;
  return Number.isFinite(next) ? next : null;
}

function roundPriceMetric(price: number): number | null {
  if (!Number.isFinite(price) || price <= 0) return null;
  if (Math.abs(price) >= 1e-4) {
    return safeRoundFinite(price, 6);
  }
  const precise = Number(price.toPrecision(6));
  return Number.isFinite(precise) && precise > 0 ? precise : null;
}

function roundBaseMetric(base: number): number | null {
  if (!Number.isFinite(base) || base < 0) return null;
  if (base === 0) return 0;
  if (Math.abs(base) >= 1e-4) {
    return safeRoundFinite(base, 6);
  }
  const precise = Number(base.toPrecision(6));
  return Number.isFinite(precise) && precise >= 0 ? precise : null;
}

function computeMedian(sortedAscending: readonly number[]): number | null {
  const n = sortedAscending.length;
  if (n === 0) return null;
  const mid = Math.floor(n / 2);
  if (n % 2 === 1) {
    const val = sortedAscending[mid];
    return val !== undefined && Number.isFinite(val) ? val : null;
  }
  const left = sortedAscending[mid - 1];
  const right = sortedAscending[mid];
  if (
    left === undefined ||
    right === undefined ||
    !Number.isFinite(left) ||
    !Number.isFinite(right)
  ) {
    return null;
  }
  const sum = left + right;
  const avg = Number.isFinite(sum) ? sum / 2 : left / 2 + right / 2;
  return Number.isFinite(avg) ? avg : null;
}

function normalizeFetchedAtUtc(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  if (Buffer.byteLength(raw, "utf-8") <= MAX_FETCHED_AT_UTC_BYTES) {
    return raw;
  }
  const parsedMs = parseStrictFillTimestampMs(raw);
  return parsedMs !== null ? new Date(parsedMs).toISOString() : null;
}

function serializedUtf8Bytes(obj: unknown): number {
  return Buffer.byteLength(JSON.stringify(obj), "utf-8");
}

function buildMinimalUnavailableSummary(
  rawFillsCount: number,
  discardedRowsCount: number,
  warning: string | null,
): PerpsRecentFillsSummary {
  const base: PerpsRecentFillsSummary = {
    available: false,
    status: "unavailable",
    freshness_status: "unavailable",
    from_cache: false,
    fetched_at_utc: null,
    sample_limit: RECENT_FILLS_SAMPLE_LIMIT,
    has_more: null,
    raw_fills_count: Math.max(0, Math.floor(rawFillsCount)),
    discarded_rows_count: Math.max(0, Math.floor(discardedRowsCount)),
    mixed_direction_tx_count: 0,
    direction_inference_status: "NONE",
    signed_direction_convention_observed: "NONE",
    sign_convention_note: PERPS_FILLS_SIGN_CONVENTION_NOTE,
    window_start_utc: null,
    window_end_utc: null,
    window_span_seconds: null,
    market_order_count: 0,
    taker_sell_order_count: null,
    taker_buy_order_count: null,
    median_market_order_usd: null,
    max_market_order_usd: null,
    total_market_order_volume_usd: null,
    multi_level_sweep_count: 0,
    max_observed_intra_tx_sweep_bps: null,
    uncross_crank_fills_count: 0,
    uncross_crank_volume_usd: null,
    liquidation_fills_count: 0,
    liquidation_volume_usd: null,
    other_instruction_fills_count: 0,
    top_recent_sweeps: [],
    disclosure: PERPS_RECENT_FILLS_DISCLOSURE,
    warning: null,
  };

  if (warning && warning.length > 0) {
    const baseBytes = serializedUtf8Bytes(base);
    // Account for replacing `null` (4 bytes) with `"..."` (2 quote bytes + JSON escaping overhead)
    const maxWarningBytes = Math.max(0, MAX_FILLS_SUMMARY_BYTES - 1 - baseBytes);
    if (maxWarningBytes >= 16) {
      let budget = maxWarningBytes;
      for (let i = 0; i < 6 && budget > 0; i++) {
        base.warning = truncateUtf8Safe(warning, budget);
        if (serializedUtf8Bytes(base) < MAX_FILLS_SUMMARY_BYTES) {
          break;
        }
        const over = serializedUtf8Bytes(base) - (MAX_FILLS_SUMMARY_BYTES - 1);
        budget = Math.max(0, budget - Math.max(over, 8));
      }
      if (serializedUtf8Bytes(base) >= MAX_FILLS_SUMMARY_BYTES) {
        base.warning = null;
      }
    }
  }
  return base;
}

/**
 * Deterministic bounded serialization guard guaranteeing that every returned
 * `PerpsRecentFillsSummary` serializes to strictly `< 3,072` UTF-8 bytes
 * without malformed Unicode or unbounded loops.
 */
export function enforceRecentFillsSummaryByteBudget(
  summary: PerpsRecentFillsSummary,
): PerpsRecentFillsSummary {
  const trimmed: PerpsRecentFillsSummary = {
    ...summary,
    fetched_at_utc: normalizeFetchedAtUtc(summary.fetched_at_utc),
    top_recent_sweeps: summary.top_recent_sweeps
      .slice(0, MAX_TOP_RECENT_SWEEPS)
      .map((s) => ({ ...s })),
  };

  if (serializedUtf8Bytes(trimmed) < MAX_FILLS_SUMMARY_BYTES) {
    return trimmed;
  }

  // Step 1: Drop optional recent sweeps from oldest/lowest-priority end (max 5 iterations)
  while (
    trimmed.top_recent_sweeps.length > 0 &&
    serializedUtf8Bytes(trimmed) >= MAX_FILLS_SUMMARY_BYTES
  ) {
    trimmed.top_recent_sweeps.pop();
  }

  if (serializedUtf8Bytes(trimmed) < MAX_FILLS_SUMMARY_BYTES) {
    return trimmed;
  }

  // Step 2: UTF-8-safe bounded warning truncation with exact re-verification
  if (trimmed.warning !== null && trimmed.warning.length > 0) {
    const originalWarning = trimmed.warning;
    const withoutWarningBytes = serializedUtf8Bytes({
      ...trimmed,
      warning: null,
    });
    let budget = Math.max(
      0,
      MAX_FILLS_SUMMARY_BYTES - 1 - withoutWarningBytes,
    );
    for (let iter = 0; iter < 8 && budget > 0; iter++) {
      trimmed.warning = truncateUtf8Safe(originalWarning, budget);
      const current = serializedUtf8Bytes(trimmed);
      if (current < MAX_FILLS_SUMMARY_BYTES) {
        return trimmed;
      }
      const excess = current - (MAX_FILLS_SUMMARY_BYTES - 1);
      budget = Math.max(0, budget - Math.max(excess, 8));
    }
    trimmed.warning = null;
  }

  if (serializedUtf8Bytes(trimmed) < MAX_FILLS_SUMMARY_BYTES) {
    return trimmed;
  }

  // Step 3: Strip fetched_at_utc if still oversized
  trimmed.fetched_at_utc = null;
  if (serializedUtf8Bytes(trimmed) < MAX_FILLS_SUMMARY_BYTES) {
    return trimmed;
  }

  // Step 4: Guaranteed minimal valid unavailable summary fallback
  return buildMinimalUnavailableSummary(
    trimmed.raw_fills_count,
    trimmed.discarded_rows_count,
    "Recent fills summary exceeded 3 KB byte budget.",
  );
}

/**
 * Builds a deterministic cold-unavailable summary when the upstream fills
 * endpoint cannot be reached or fails schema validation.
 */
export function buildUnavailableRecentFillsSummary(
  warning: string,
): PerpsRecentFillsSummary {
  return enforceRecentFillsSummaryByteBudget({
    available: false,
    status: "unavailable",
    freshness_status: "unavailable",
    from_cache: false,
    fetched_at_utc: null,
    sample_limit: RECENT_FILLS_SAMPLE_LIMIT,
    has_more: null,
    raw_fills_count: 0,
    discarded_rows_count: 0,
    mixed_direction_tx_count: 0,
    direction_inference_status: "NONE",
    signed_direction_convention_observed: "NONE",
    sign_convention_note: PERPS_FILLS_SIGN_CONVENTION_NOTE,
    window_start_utc: null,
    window_end_utc: null,
    window_span_seconds: null,
    market_order_count: 0,
    taker_sell_order_count: null,
    taker_buy_order_count: null,
    median_market_order_usd: null,
    max_market_order_usd: null,
    total_market_order_volume_usd: null,
    multi_level_sweep_count: 0,
    max_observed_intra_tx_sweep_bps: null,
    uncross_crank_fills_count: 0,
    uncross_crank_volume_usd: null,
    liquidation_fills_count: 0,
    liquidation_volume_usd: null,
    other_instruction_fills_count: 0,
    top_recent_sweeps: [],
    disclosure: PERPS_RECENT_FILLS_DISCLOSURE,
    warning,
  });
}

interface MarketOrderGroup {
  transactionSignature: string;
  rawDirection: "taker_sell" | "taker_buy";
  sumAbsBase: number;
  sumAbsQuote: number;
  overflowed: boolean;
  fillCount: number;
  distinctPrices: Set<number>;
  maxPrice: number;
  minPrice: number;
  earliestTimestampMs: number;
  latestTimestampMs: number;
}

/**
 * Pure deterministic summarizer for Phoenix recent fills.
 *
 * - Never throws on malformed rows; counts invalid rows in `discarded_rows_count`.
 * - Groups `PlaceMarketOrder` fills by `(transactionSignature, rawDirection)` so
 *   opposite-direction fills in a single transaction are never netted together
 *   and never silently corrupt aggregate VWAPs.
 * - Detects and reports anomalous mixed-direction transactions via
 *   `mixed_direction_tx_count`.
 * - Enforces explicit sign-convention verification (M4A-01): unknown or
 *   unverified direction stays `null` / `"unknown"`.
 * - Keeps `UncrossCrank`, `LiquidateViaMarketOrder`, and unknown instructions
 *   strictly segregated from `PlaceMarketOrder` statistics.
 * - Distinguishes parsed rows from usable aggregated rows (M4A-04): if every
 *   valid row overflows during aggregation, returns `available: false,
 *   status: "unavailable"` with null window timestamps rather than fabricating
 *   an available/zero-volume window.
 */
export function summarizeRecentPhoenixFills(
  rawFills: readonly unknown[],
  options: SummarizeRecentFillsOptions = {},
): PerpsRecentFillsSummary {
  const freshnessStatus: PerpsFreshnessStatus =
    options.freshnessStatus ?? "live";
  const fromCache = options.fromCache === true;
  const fetchedAtUtc = normalizeFetchedAtUtc(options.fetchedAtUtc);
  const hasMore = options.hasMore ?? null;
  const warning = options.warning ?? null;

  const rawCount = Array.isArray(rawFills) ? rawFills.length : 0;
  if (!Array.isArray(rawFills) || rawCount === 0) {
    return enforceRecentFillsSummaryByteBudget({
      available: true,
      status: "empty",
      freshness_status: freshnessStatus,
      from_cache: fromCache,
      fetched_at_utc: fetchedAtUtc,
      sample_limit: RECENT_FILLS_SAMPLE_LIMIT,
      has_more: hasMore,
      raw_fills_count: 0,
      discarded_rows_count: 0,
      mixed_direction_tx_count: 0,
      direction_inference_status: "NONE",
      signed_direction_convention_observed: "NONE",
      sign_convention_note: PERPS_FILLS_SIGN_CONVENTION_NOTE,
      window_start_utc: null,
      window_end_utc: null,
      window_span_seconds: null,
      market_order_count: 0,
      taker_sell_order_count: null,
      taker_buy_order_count: null,
      median_market_order_usd: null,
      max_market_order_usd: null,
      total_market_order_volume_usd: null,
      multi_level_sweep_count: 0,
      max_observed_intra_tx_sweep_bps: null,
      uncross_crank_fills_count: 0,
      uncross_crank_volume_usd: null,
      liquidation_fills_count: 0,
      liquidation_volume_usd: null,
      other_instruction_fills_count: 0,
      top_recent_sweeps: [],
      disclosure: PERPS_RECENT_FILLS_DISCLOSURE,
      warning,
    });
  }

  let discardedRowsCount = 0;
  let usableRowsCount = 0;
  let overflowedGroupFillsCount = 0;
  let usableMinTimestampMs = Number.POSITIVE_INFINITY;
  let usableMaxTimestampMs = Number.NEGATIVE_INFINITY;

  const recordUsableTimestamp = (tsMs: number): void => {
    if (tsMs < usableMinTimestampMs) usableMinTimestampMs = tsMs;
    if (tsMs > usableMaxTimestampMs) usableMaxTimestampMs = tsMs;
  };

  let uncrossCrankFillsCount = 0;
  let uncrossCrankVolumeUsd: number | null = 0;
  let liquidationFillsCount = 0;
  let liquidationVolumeUsd: number | null = 0;
  let otherInstructionFillsCount = 0;

  let sawNegativeBase = false;
  let sawPositiveBase = false;
  let allMarketOrderRowsOppositeSigned = true;
  let validMarketOrderRowsCount = 0;

  const marketOrderGroups = new Map<string, MarketOrderGroup>();
  const txObservedDirections = new Map<
    string,
    Set<"taker_sell" | "taker_buy">
  >();

  for (const row of rawFills) {
    if (!isPlainObject(row)) {
      discardedRowsCount += 1;
      continue;
    }

    const marketSymbol = row.marketSymbol;
    const transactionSignature = row.transactionSignature;
    const instructionType = row.instructionType;
    if (
      typeof marketSymbol !== "string" ||
      marketSymbol.trim().length === 0 ||
      typeof transactionSignature !== "string" ||
      transactionSignature.trim().length === 0 ||
      typeof instructionType !== "string" ||
      instructionType.trim().length === 0
    ) {
      discardedRowsCount += 1;
      continue;
    }

    const baseQty = parseStrictFillDecimal(row.baseQty);
    const quoteQty = parseStrictFillDecimal(row.quoteQty);
    const price = parseStrictFillDecimal(row.price);
    const timestampMs = parseStrictFillTimestampMs(row.timestamp);

    if (
      baseQty === null ||
      quoteQty === null ||
      price === null ||
      timestampMs === null ||
      baseQty === 0 ||
      quoteQty === 0 ||
      price <= 0
    ) {
      discardedRowsCount += 1;
      continue;
    }

    const absBase = Math.abs(baseQty);
    const absQuote = Math.abs(quoteQty);
    if (
      !Number.isFinite(absBase) ||
      !Number.isFinite(absQuote) ||
      absBase <= 0 ||
      absQuote <= 0
    ) {
      discardedRowsCount += 1;
      continue;
    }

    if (instructionType === "UncrossCrank") {
      usableRowsCount += 1;
      recordUsableTimestamp(timestampMs);
      uncrossCrankFillsCount += 1;
      uncrossCrankVolumeUsd = safeAddUsd(uncrossCrankVolumeUsd, absQuote);
      continue;
    }

    if (instructionType === "LiquidateViaMarketOrder") {
      usableRowsCount += 1;
      recordUsableTimestamp(timestampMs);
      liquidationFillsCount += 1;
      liquidationVolumeUsd = safeAddUsd(liquidationVolumeUsd, absQuote);
      continue;
    }

    if (instructionType !== "PlaceMarketOrder") {
      usableRowsCount += 1;
      recordUsableTimestamp(timestampMs);
      otherInstructionFillsCount += 1;
      continue;
    }

    validMarketOrderRowsCount += 1;
    const rawDirection: "taker_sell" | "taker_buy" =
      baseQty < 0 ? "taker_sell" : "taker_buy";
    if (baseQty < 0) sawNegativeBase = true;
    else sawPositiveBase = true;

    // Double-entry sign check: under Phoenix's signed convention, baseQty and
    // quoteQty have strictly opposite signs (sell: base<0, quote>0; buy: base>0, quote<0).
    const hasOppositeSigns =
      (baseQty < 0 && quoteQty > 0) || (baseQty > 0 && quoteQty < 0);
    if (!hasOppositeSigns) {
      allMarketOrderRowsOppositeSigned = false;
    }

    const sig = transactionSignature.trim();
    let dirSet = txObservedDirections.get(sig);
    if (!dirSet) {
      dirSet = new Set();
      txObservedDirections.set(sig, dirSet);
    }
    dirSet.add(rawDirection);

    const groupKey = `${sig}\0${rawDirection}`;
    const existing = marketOrderGroups.get(groupKey);
    if (!existing) {
      marketOrderGroups.set(groupKey, {
        transactionSignature: sig,
        rawDirection,
        sumAbsBase: absBase,
        sumAbsQuote: absQuote,
        overflowed: false,
        fillCount: 1,
        distinctPrices: new Set([price]),
        maxPrice: price,
        minPrice: price,
        earliestTimestampMs: timestampMs,
        latestTimestampMs: timestampMs,
      });
    } else {
      existing.fillCount += 1;
      existing.distinctPrices.add(price);
      if (timestampMs < existing.earliestTimestampMs) {
        existing.earliestTimestampMs = timestampMs;
      }
      if (timestampMs > existing.latestTimestampMs) {
        existing.latestTimestampMs = timestampMs;
      }
      if (price > existing.maxPrice) existing.maxPrice = price;
      if (price < existing.minPrice) existing.minPrice = price;

      const nextBase = existing.sumAbsBase + absBase;
      const nextQuote = existing.sumAbsQuote + absQuote;
      if (!Number.isFinite(nextBase) || !Number.isFinite(nextQuote)) {
        existing.overflowed = true;
      } else {
        existing.sumAbsBase = nextBase;
        existing.sumAbsQuote = nextQuote;
      }
    }
  }

  let mixedDirectionTxCount = 0;
  for (const dirs of txObservedDirections.values()) {
    if (dirs.size > 1) {
      mixedDirectionTxCount += 1;
    }
  }

  const signedConvention: PerpsFillsSignedConventionObservation =
    sawNegativeBase && sawPositiveBase
      ? "BOTH_SIGNS_OBSERVED"
      : sawNegativeBase
        ? "NEGATIVE_ONLY"
        : sawPositiveBase
          ? "POSITIVE_ONLY_UNVERIFIED_SIGN_CONVENTION"
          : "NONE";

  // Empirical direction-inference rule (M4A-01 / ACC-01):
  // Require observed negative baseQty AND 100% opposite-sign base/quote pairs
  // across valid PlaceMarketOrder rows before reporting empirical direction inference.
  const empiricalOppositeSignPattern =
    validMarketOrderRowsCount > 0 &&
    sawNegativeBase &&
    allMarketOrderRowsOppositeSigned;

  const orderNotionalsUsd: number[] = [];
  let totalMarketOrderVolumeUsd: number | null = 0;
  let inferredTakerSellOrderCount = 0;
  let inferredTakerBuyOrderCount = 0;
  let multiLevelSweepCount = 0;
  let maxObservedIntraTxSweepBps: number | null = null;

  interface CandidateSweep {
    timestampMs: number;
    rawNotionalUsd: number;
    sweep: PerpsRecentFillSweep;
  }
  const candidateSweeps: CandidateSweep[] = [];

  for (const group of marketOrderGroups.values()) {
    if (group.overflowed || group.sumAbsBase <= 0 || group.sumAbsQuote <= 0) {
      discardedRowsCount += group.fillCount;
      overflowedGroupFillsCount += group.fillCount;
      continue;
    }

    const rawVwap = group.sumAbsQuote / group.sumAbsBase;
    if (!Number.isFinite(rawVwap) || rawVwap <= 0) {
      discardedRowsCount += group.fillCount;
      overflowedGroupFillsCount += group.fillCount;
      continue;
    }

    const roundedNotional = safeRoundFinite(group.sumAbsQuote, 2);
    const roundedBase = roundBaseMetric(group.sumAbsBase);
    const roundedVwap = roundPriceMetric(rawVwap);

    if (
      roundedNotional === null ||
      roundedBase === null ||
      roundedVwap === null
    ) {
      discardedRowsCount += group.fillCount;
      overflowedGroupFillsCount += group.fillCount;
      continue;
    }

    let roundedTouch: number | null = null;
    let roundedSweepBps: number | null = null;

    if (empiricalOppositeSignPattern) {
      const touchPrice =
        group.rawDirection === "taker_sell" ? group.maxPrice : group.minPrice;
      const rawSweepNumerator =
        group.rawDirection === "taker_sell"
          ? touchPrice - rawVwap
          : rawVwap - touchPrice;
      const rawSweepBps =
        touchPrice > 0 && Number.isFinite(rawSweepNumerator)
          ? Math.max(0, (rawSweepNumerator / touchPrice) * 10_000)
          : Number.NaN;
      roundedTouch = roundPriceMetric(touchPrice);
      roundedSweepBps = Number.isFinite(rawSweepBps)
        ? safeRoundFinite(rawSweepBps, 2)
        : null;
      if (roundedTouch === null || roundedSweepBps === null) {
        discardedRowsCount += group.fillCount;
        overflowedGroupFillsCount += group.fillCount;
        continue;
      }
    }

    usableRowsCount += group.fillCount;
    recordUsableTimestamp(group.earliestTimestampMs);
    recordUsableTimestamp(group.latestTimestampMs);

    if (empiricalOppositeSignPattern) {
      if (group.rawDirection === "taker_sell") inferredTakerSellOrderCount += 1;
      else inferredTakerBuyOrderCount += 1;
    }

    orderNotionalsUsd.push(group.sumAbsQuote);
    totalMarketOrderVolumeUsd = safeAddUsd(
      totalMarketOrderVolumeUsd,
      group.sumAbsQuote,
    );

    if (
      roundedSweepBps !== null &&
      (maxObservedIntraTxSweepBps === null ||
        roundedSweepBps > maxObservedIntraTxSweepBps)
    ) {
      maxObservedIntraTxSweepBps = roundedSweepBps;
    }

    if (group.distinctPrices.size >= 2) {
      multiLevelSweepCount += 1;
      candidateSweeps.push({
        timestampMs: group.latestTimestampMs,
        rawNotionalUsd: group.sumAbsQuote,
        sweep: {
          transaction_signature: group.transactionSignature,
          taker_side: empiricalOppositeSignPattern
            ? group.rawDirection
            : "unknown",
          notional_usd: roundedNotional,
          base_size: roundedBase,
          vwap_price: roundedVwap,
          touch_price: roundedTouch,
          fill_count: group.fillCount,
          distinct_price_levels: group.distinctPrices.size,
          intra_tx_sweep_bps: roundedSweepBps,
          timestamp_utc: new Date(group.latestTimestampMs).toISOString(),
        },
      });
    }
  }

  // M4A-04: If all valid rows overflowed during group aggregation and zero
  // usable rows remain, report explicit unavailable status with null window.
  if (usableRowsCount === 0 && overflowedGroupFillsCount > 0) {
    const overflowWarning = warning
      ? `${warning} | All parsed PlaceMarketOrder fill groups overflowed finite numeric bounds (${overflowedGroupFillsCount} fill row(s) discarded).`
      : `Recent fills aggregation unavailable: all parsed PlaceMarketOrder fill groups overflowed finite numeric bounds (${overflowedGroupFillsCount} fill row(s) discarded).`;
    return enforceRecentFillsSummaryByteBudget({
      available: false,
      status: "unavailable",
      freshness_status: "unavailable",
      from_cache: fromCache,
      fetched_at_utc: fetchedAtUtc,
      sample_limit: RECENT_FILLS_SAMPLE_LIMIT,
      has_more: hasMore,
      raw_fills_count: rawCount,
      discarded_rows_count: discardedRowsCount,
      mixed_direction_tx_count: mixedDirectionTxCount,
      direction_inference_status: "NONE",
      signed_direction_convention_observed: "NONE",
      sign_convention_note: PERPS_FILLS_SIGN_CONVENTION_NOTE,
      window_start_utc: null,
      window_end_utc: null,
      window_span_seconds: null,
      market_order_count: 0,
      taker_sell_order_count: null,
      taker_buy_order_count: null,
      median_market_order_usd: null,
      max_market_order_usd: null,
      total_market_order_volume_usd: null,
      multi_level_sweep_count: 0,
      max_observed_intra_tx_sweep_bps: null,
      uncross_crank_fills_count: 0,
      uncross_crank_volume_usd: null,
      liquidation_fills_count: 0,
      liquidation_volume_usd: null,
      other_instruction_fills_count: 0,
      top_recent_sweeps: [],
      disclosure: PERPS_RECENT_FILLS_DISCLOSURE,
      warning: overflowWarning,
    });
  }

  candidateSweeps.sort((a, b) => {
    if (b.timestampMs !== a.timestampMs) return b.timestampMs - a.timestampMs;
    if (b.rawNotionalUsd !== a.rawNotionalUsd) {
      return b.rawNotionalUsd - a.rawNotionalUsd;
    }
    return a.sweep.transaction_signature.localeCompare(
      b.sweep.transaction_signature,
    );
  });

  const topRecentSweeps = candidateSweeps
    .slice(0, MAX_TOP_RECENT_SWEEPS)
    .map((c) => c.sweep);

  orderNotionalsUsd.sort((a, b) => a - b);
  const marketOrderCount = orderNotionalsUsd.length;
  const rawMedian = computeMedian(orderNotionalsUsd);
  const rawMax =
    marketOrderCount > 0 ? orderNotionalsUsd[marketOrderCount - 1] : undefined;

  const directionInferenceStatus: PerpsFillsDirectionInferenceStatus =
    marketOrderCount === 0
      ? "NONE"
      : empiricalOppositeSignPattern
        ? "EMPIRICAL_OPPOSITE_SIGN_INFERENCE"
        : "UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION";
  const hasEmpiricalDirectionInference =
    directionInferenceStatus === "EMPIRICAL_OPPOSITE_SIGN_INFERENCE";

  const hasValidWindow =
    usableRowsCount > 0 &&
    Number.isFinite(usableMinTimestampMs) &&
    Number.isFinite(usableMaxTimestampMs) &&
    usableMaxTimestampMs >= usableMinTimestampMs;

  const windowStartUtc = hasValidWindow
    ? new Date(usableMinTimestampMs).toISOString()
    : null;
  const windowEndUtc = hasValidWindow
    ? new Date(usableMaxTimestampMs).toISOString()
    : null;
  const windowSpanSeconds = hasValidWindow
    ? Math.max(
        0,
        Math.round((usableMaxTimestampMs - usableMinTimestampMs) / 1_000),
      )
    : null;

  const summaryStatus: "available" | "empty" =
    usableRowsCount > 0 ? "available" : "empty";

  const finalWarning =
    overflowedGroupFillsCount > 0
      ? warning
        ? `${warning} | Discarded ${overflowedGroupFillsCount} overflowed PlaceMarketOrder fill row(s).`
        : `Discarded ${overflowedGroupFillsCount} overflowed PlaceMarketOrder fill row(s); metrics reflect usable fills only.`
      : warning;

  return enforceRecentFillsSummaryByteBudget({
    available: true,
    status: summaryStatus,
    freshness_status: freshnessStatus,
    from_cache: fromCache,
    fetched_at_utc: fetchedAtUtc,
    sample_limit: RECENT_FILLS_SAMPLE_LIMIT,
    has_more: hasMore,
    raw_fills_count: rawCount,
    discarded_rows_count: discardedRowsCount,
    mixed_direction_tx_count: mixedDirectionTxCount,
    direction_inference_status: directionInferenceStatus,
    signed_direction_convention_observed:
      marketOrderCount > 0 ? signedConvention : "NONE",
    sign_convention_note: PERPS_FILLS_SIGN_CONVENTION_NOTE,
    window_start_utc: windowStartUtc,
    window_end_utc: windowEndUtc,
    window_span_seconds: windowSpanSeconds,
    market_order_count: marketOrderCount,
    taker_sell_order_count: hasEmpiricalDirectionInference
      ? inferredTakerSellOrderCount
      : null,
    taker_buy_order_count: hasEmpiricalDirectionInference
      ? inferredTakerBuyOrderCount
      : null,
    median_market_order_usd:
      rawMedian !== null ? safeRoundFinite(rawMedian, 2) : null,
    max_market_order_usd:
      rawMax !== undefined ? safeRoundFinite(rawMax, 2) : null,
    total_market_order_volume_usd:
      marketOrderCount > 0 && totalMarketOrderVolumeUsd !== null
        ? safeRoundFinite(totalMarketOrderVolumeUsd, 2)
        : null,
    multi_level_sweep_count: multiLevelSweepCount,
    max_observed_intra_tx_sweep_bps: maxObservedIntraTxSweepBps,
    uncross_crank_fills_count: uncrossCrankFillsCount,
    uncross_crank_volume_usd:
      uncrossCrankFillsCount > 0 && uncrossCrankVolumeUsd !== null
        ? safeRoundFinite(uncrossCrankVolumeUsd, 2)
        : null,
    liquidation_fills_count: liquidationFillsCount,
    liquidation_volume_usd:
      liquidationFillsCount > 0 && liquidationVolumeUsd !== null
        ? safeRoundFinite(liquidationVolumeUsd, 2)
        : null,
    other_instruction_fills_count: otherInstructionFillsCount,
    top_recent_sweeps: topRecentSweeps,
    disclosure: PERPS_RECENT_FILLS_DISCLOSURE,
    warning: finalWarning,
  });
}
