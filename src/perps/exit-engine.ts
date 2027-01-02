import {
  MAX_FILLS_SUMMARY_BYTES,
  truncateUtf8Safe,
} from "./fills-analyzer.js";
import {
  PERPS_ASSESSMENT_SCHEMA_VERSION,
  PERPS_EXECUTION_DISCLAIMER,
  PERPS_FILLS_SIGN_CONVENTION_NOTE,
  PERPS_MARGIN_DISCLAIMER,
  PERPS_MARKET_CALENDAR_DISCLOSURE,
  PERPS_OI_HEADROOM_SCOPE_NOTE,
  PERPS_RECENT_FILLS_DISCLOSURE,
  PERPS_STRESS_DISCLAIMER,
  MAX_BASE_LOTS_DECIMALS_ABS,
  PerpsExitAssessmentRequestSchema,
  computeExactBaseLotsFromNotional,
  computeSlotSkewDiagnostics,
  computeTopOfBookMetrics,
  convertLotsToBaseUnits,
  normalizeOrderbookLevelsWithDiagnostics,
  parseOpenInterestCapBaseLots,
  parseStrictIso8601TimestampMs,
  safeRoundFinite,
  type OrderbookSanitizationSummary,
  type PerpsBookIntegrityStatus,
  type PerpsCollateralInputMode,
  type PerpsCostBasisScope,
  type PerpsCoverageStatus,
  type PerpsCoverageTrustStatus,
  type PerpsDiscardedCountStatus,
  type PerpsExitAssessmentRequest,
  type PerpsFillsDirectionInferenceStatus,
  type PerpsFillsSignedConventionObservation,
  type PerpsFreshnessStatus,
  type PerpsIllustrativeLiquidationPriceStatus,
  type PerpsLeverageTier,
  type PerpsMarketCalendarStatus,
  type PerpsMarketCalendarSummary,
  type PerpsMarketSnapshot,
  type PerpsMarketStatsSummary,
  type PerpsMeasurementReasonCode,
  type PerpsOpenInterestCapStatus,
  type PerpsRecentFillSweep,
  type PerpsRecentFillsSummary,
  type PerpsTierSelectionStatus,
  type PerpsUniformTickGridStatus,
  type PhoenixMarketCalendarStateView,
  type PhoenixOrderbookLevel,
} from "./phoenix.schema.js";

function roundTo(val: number, decimals: number): number | null {
  return safeRoundFinite(val, decimals);
}

function fmtUsdOpt(val: number | null): string {
  return val !== null && Number.isFinite(val)
    ? `$${val.toLocaleString("en-US")}`
    : "unavailable (numeric overflow)";
}

function fmtBaseOpt(val: number | null): string {
  return val !== null && Number.isFinite(val)
    ? String(val)
    : "unavailable (numeric overflow)";
}

/**
 * Applies Phoenix's positive uPnL credit factor (`upnlBps / 10_000`) in
 * explicit deposited-collateral mode.
 *
 * - Positive uPnL is scaled by `factor` (`[0, 1]`).
 * - Zero or negative uPnL always counts at 100% (`1.0`).
 * - If `factor` is `null` (upstream `upnl_factor_bps` was explicitly present
 *   but invalid, non-finite, or outside `[0, 10_000]`), returns `null` so the
 *   effective uPnL calculation is explicitly marked unavailable rather than
 *   silently defaulting to 100%.
 */
function applyEffectiveUpnl(
  rawUpnl: number | null,
  factor: number | null,
): number | null {
  if (rawUpnl === null || !Number.isFinite(rawUpnl)) return null;
  if (factor === null || !Number.isFinite(factor)) return null;
  if (rawUpnl > 0) {
    const scaled = rawUpnl * factor;
    return Number.isFinite(scaled) ? scaled : null;
  }
  return rawUpnl;
}

/**
 * Purely relative floating-point tolerance (`1e-12 * targetBaseSize`), with
 * underflow/overflow guards so an empty book or tiny position can never be
 * swallowed by an oversized absolute floor.
 */
function baseCoverageEpsilon(targetBaseSize: number): number {
  if (!Number.isFinite(targetBaseSize) || targetBaseSize <= 0) return 0;
  const rel = targetBaseSize * 1e-12;
  return Number.isFinite(rel) && rel > 0 ? rel : Number.MIN_VALUE;
}

/**
 * Rounds base quantities to 6 decimals for normal sizes while preserving
 * genuine non-zero precision for tiny positions (`< 1e-4` base units), and
 * returning `null` for non-finite values without ever overflowing.
 */
function roundBaseMetric(val: number): number | null {
  if (!Number.isFinite(val)) return null;
  if (val === 0) return 0;
  if (Math.abs(val) >= 1e-4) return roundTo(val, 6);
  const p = Number(val.toPrecision(6));
  return Number.isFinite(p) ? p : null;
}

function roundDepthBase(val: number): number | null {
  if (!Number.isFinite(val)) return null;
  if (val === 0) return 0;
  if (Math.abs(val) >= 1e-4) return roundTo(val, 4);
  const p = Number(val.toPrecision(6));
  return Number.isFinite(p) ? p : null;
}

/**
 * Computes genuine partial-fill coverage percentage in `(0, 99.99]`:
 * - Never allows an unfilled partial fill to round up to `100%`.
 * - Preserves genuine micro partial percentages (e.g., `0.001%`) without
 *   truncating to `0` or fabricating a minimum floor.
 */
function computePartialCoveragePct(
  filledBase: number,
  targetBaseSize: number,
): number {
  if (
    !Number.isFinite(filledBase) ||
    !Number.isFinite(targetBaseSize) ||
    filledBase <= 0 ||
    targetBaseSize <= 0
  ) {
    return 0;
  }
  const rawPct = (filledBase / targetBaseSize) * 100;
  if (!Number.isFinite(rawPct) || rawPct <= 0) return 0;
  if (rawPct >= 99.995) return 99.99;
  if (rawPct >= 0.01) return roundTo(rawPct, 2) ?? 99.99;
  const rounded6 = roundTo(rawPct, 6);
  if (rounded6 !== null && rounded6 > 0) return rounded6;
  const p = Number(rawPct.toPrecision(3));
  return Number.isFinite(p) && p > 0 ? p : 0;
}

function computePartialUnfilledSharePct(coveragePct: number): number {
  const diff = Math.max(0, 100 - coveragePct);
  if (coveragePct >= 0.01) return roundTo(diff, 2) ?? diff;
  const rounded6 = roundTo(diff, 6);
  return rounded6 !== null && rounded6 < 100 ? rounded6 : diff;
}

/**
 * Private branded wrapper guaranteeing internal engine helpers only ever
 * consume defensively normalized, deduplicated, finite, sorted book levels.
 */
const NORMALIZED_BOOK_BRAND = Symbol("NormalizedSideBook");

interface NormalizedSideBook {
  readonly [NORMALIZED_BOOK_BRAND]: true;
  readonly side: "bids" | "asks";
  readonly levels: readonly PhoenixOrderbookLevel[];
  readonly discardedInvalidCount: number | null;
  readonly discardsDetected: boolean;
  readonly overflowDetected: boolean;
  readonly overflowPricesCount: number | null;
}

interface ScaledSideBookResult {
  readonly book: NormalizedSideBook;
  readonly scalingInvalidInput: boolean;
  readonly scalingOverflowDetected: boolean;
  readonly scalingOverflowLevelsCount: number;
}

export interface ResolvedDiscardedLevelsResult {
  discarded_invalid_levels_count: number | null;
  discarded_bid_levels_count: number | null;
  discarded_ask_levels_count: number | null;
  discarded_levels_detected: boolean;
  bid_discards_detected: boolean;
  ask_discards_detected: boolean;
  discarded_count_status: PerpsDiscardedCountStatus;
}

function parseSafeNonNegativeInt(val: unknown): number | null {
  return typeof val === "number" && Number.isSafeInteger(val) && val >= 0
    ? val
    : null;
}

function safeAddNonNegativeInts(
  ...values: Array<number | null>
): number | null {
  let sum = 0;
  for (const v of values) {
    if (v === null || !Number.isSafeInteger(v) || v < 0) return null;
    const next = sum + v;
    if (!Number.isSafeInteger(next)) return null;
    sum = next;
  }
  return sum;
}

function fmtCountOpt(val: number | null): string {
  return val !== null && Number.isSafeInteger(val) && val >= 0
    ? String(val)
    : "an unknown number of";
}

function fmtSideCountOpt(val: number | null): string {
  return val !== null && Number.isSafeInteger(val) && val >= 0
    ? String(val)
    : "unknown";
}

/**
 * Single conservative resolver for discarded order-book level counts across
 * prior upstream diagnostics (full, legacy aggregate-only, partial, invalid,
 * or safe-integer boundary) and current engine-discovered counts.
 *
 * Guarantees:
 * - Never infers `0` for bid/ask sides when only an aggregate count exists.
 * - Never silently drops prior counts when addition exceeds `Number.MAX_SAFE_INTEGER`.
 * - Rejects negative, fractional, non-finite, and unsafe integer counts.
 * - Preserves exact valid counts without double-counting.
 */
export function resolveOrderbookDiscardedLevels(
  prior: Partial<OrderbookSanitizationSummary> | undefined,
  engineBidDiscardsRaw: number,
  engineAskDiscardsRaw: number,
): ResolvedDiscardedLevelsResult {
  const eBid = parseSafeNonNegativeInt(engineBidDiscardsRaw);
  const eAsk = parseSafeNonNegativeInt(engineAskDiscardsRaw);
  if (eBid === null || eAsk === null) {
    return {
      discarded_invalid_levels_count: null,
      discarded_bid_levels_count: eBid,
      discarded_ask_levels_count: eAsk,
      discarded_levels_detected: true,
      bid_discards_detected: eBid === null || eBid > 0,
      ask_discards_detected: eAsk === null || eAsk > 0,
      discarded_count_status: "OVERFLOW_OR_INVALID",
    };
  }

  if (!prior) {
    const total = safeAddNonNegativeInts(eBid, eAsk);
    return {
      discarded_invalid_levels_count: total,
      discarded_bid_levels_count: eBid,
      discarded_ask_levels_count: eAsk,
      discarded_levels_detected: total === null || eBid > 0 || eAsk > 0,
      bid_discards_detected: eBid > 0,
      ask_discards_detected: eAsk > 0,
      discarded_count_status: total === null ? "OVERFLOW_OR_INVALID" : "EXACT",
    };
  }

  const hasTotalKey = prior.discarded_invalid_levels_count !== undefined;
  const hasBidKey = prior.discarded_bid_levels_count !== undefined;
  const hasAskKey = prior.discarded_ask_levels_count !== undefined;
  const priorFlagDetected = prior.discarded_levels_detected === true;
  const priorStatus = prior.discarded_count_status;

  // Partial prior containing only overflow metadata and zero discard fields
  if (
    !hasTotalKey &&
    !hasBidKey &&
    !hasAskKey &&
    !priorFlagDetected &&
    priorStatus === undefined
  ) {
    const total = safeAddNonNegativeInts(eBid, eAsk);
    return {
      discarded_invalid_levels_count: total,
      discarded_bid_levels_count: eBid,
      discarded_ask_levels_count: eAsk,
      discarded_levels_detected: total === null || eBid > 0 || eAsk > 0,
      bid_discards_detected: eBid > 0,
      ask_discards_detected: eAsk > 0,
      discarded_count_status: total === null ? "OVERFLOW_OR_INVALID" : "EXACT",
    };
  }

  const priorTotal = parseSafeNonNegativeInt(prior.discarded_invalid_levels_count);
  const priorBid = parseSafeNonNegativeInt(prior.discarded_bid_levels_count);
  const priorAsk = parseSafeNonNegativeInt(prior.discarded_ask_levels_count);

  const totalProvidedInvalid =
    hasTotalKey &&
    prior.discarded_invalid_levels_count !== null &&
    priorTotal === null;
  const bidProvidedInvalid =
    hasBidKey &&
    prior.discarded_bid_levels_count !== null &&
    priorBid === null;
  const askProvidedInvalid =
    hasAskKey &&
    prior.discarded_ask_levels_count !== null &&
    priorAsk === null;

  const totalExplicitNull = prior.discarded_invalid_levels_count === null;
  const bidExplicitNull = prior.discarded_bid_levels_count === null;
  const askExplicitNull = prior.discarded_ask_levels_count === null;

  // Case 1: Both per-side prior counts are valid safe non-negative integers
  if (priorBid !== null && priorAsk !== null) {
    const priorSum = safeAddNonNegativeInts(priorBid, priorAsk);
    const combinedBid = safeAddNonNegativeInts(priorBid, eBid);
    const combinedAsk = safeAddNonNegativeInts(priorAsk, eAsk);
    const combinedTotal =
      combinedBid !== null && combinedAsk !== null
        ? safeAddNonNegativeInts(combinedBid, combinedAsk)
        : null;

    const totalContradiction =
      totalProvidedInvalid ||
      totalExplicitNull ||
      priorSum === null ||
      (priorTotal !== null && priorTotal !== priorSum) ||
      priorStatus === "OVERFLOW_OR_INVALID" ||
      priorStatus === "AGGREGATE_ONLY_UNKNOWN_SIDES";

    if (totalContradiction) {
      // Explicit aggregate unknown, overflow, invalid, or contradictory evidence
      // must never be overridden by 0/0 side counts; treat both sides conservatively.
      return {
        discarded_invalid_levels_count: null,
        discarded_bid_levels_count: null,
        discarded_ask_levels_count: null,
        discarded_levels_detected: true,
        bid_discards_detected: true,
        ask_discards_detected: true,
        discarded_count_status: "OVERFLOW_OR_INVALID",
      };
    }

    if (combinedTotal === null) {
      // Safe-integer overflow during prior + engine addition: preserve exactness
      // only for an un-overflowed side while marking overflowed side & total null.
      const bidDet = combinedBid === null || combinedBid > 0;
      const askDet = combinedAsk === null || combinedAsk > 0;
      return {
        discarded_invalid_levels_count: null,
        discarded_bid_levels_count: combinedBid,
        discarded_ask_levels_count: combinedAsk,
        discarded_levels_detected: true,
        bid_discards_detected: bidDet,
        ask_discards_detected: askDet,
        discarded_count_status: "OVERFLOW_OR_INVALID",
      };
    }

    if (priorFlagDetected && combinedTotal === 0) {
      // Contradiction: caller explicitly asserted discards occurred yet supplied 0/0/0.
      return {
        discarded_invalid_levels_count: null,
        discarded_bid_levels_count: null,
        discarded_ask_levels_count: null,
        discarded_levels_detected: true,
        bid_discards_detected: true,
        ask_discards_detected: true,
        discarded_count_status: "OVERFLOW_OR_INVALID",
      };
    }

    const bidDet = combinedBid !== null && combinedBid > 0;
    const askDet = combinedAsk !== null && combinedAsk > 0;
    const anyDet = bidDet || askDet || priorFlagDetected;
    return {
      discarded_invalid_levels_count: combinedTotal,
      discarded_bid_levels_count: combinedBid,
      discarded_ask_levels_count: combinedAsk,
      discarded_levels_detected: anyDet,
      bid_discards_detected: bidDet,
      ask_discards_detected: askDet,
      discarded_count_status: "EXACT",
    };
  }

  // Case 2: Legacy aggregate-only prior (neither per-side count is a valid safe int)
  if (priorTotal !== null && priorBid === null && priorAsk === null) {
    if (
      priorTotal === 0 &&
      !bidProvidedInvalid &&
      !askProvidedInvalid &&
      !bidExplicitNull &&
      !askExplicitNull &&
      !priorFlagDetected &&
      priorStatus !== "OVERFLOW_OR_INVALID" &&
      priorStatus !== "AGGREGATE_ONLY_UNKNOWN_SIDES"
    ) {
      const total = safeAddNonNegativeInts(eBid, eAsk);
      return {
        discarded_invalid_levels_count: total,
        discarded_bid_levels_count: eBid,
        discarded_ask_levels_count: eAsk,
        discarded_levels_detected: total === null || eBid > 0 || eAsk > 0,
        bid_discards_detected: eBid > 0,
        ask_discards_detected: eAsk > 0,
        discarded_count_status:
          total === null ? "OVERFLOW_OR_INVALID" : "EXACT",
      };
    }

    const combinedTotal = safeAddNonNegativeInts(priorTotal, eBid, eAsk);
    const hasInvalidSide =
      bidProvidedInvalid ||
      askProvidedInvalid ||
      priorStatus === "OVERFLOW_OR_INVALID";
    return {
      discarded_invalid_levels_count: hasInvalidSide ? null : combinedTotal,
      discarded_bid_levels_count: null,
      discarded_ask_levels_count: null,
      discarded_levels_detected: true,
      bid_discards_detected: true,
      ask_discards_detected: true,
      discarded_count_status:
        hasInvalidSide || combinedTotal === null
          ? "OVERFLOW_OR_INVALID"
          : "AGGREGATE_ONLY_UNKNOWN_SIDES",
    };
  }

  // Case 3: Exactly one per-side count is valid AND aggregate is valid
  if (priorTotal !== null && (priorBid !== null || priorAsk !== null)) {
    if (
      priorStatus === "OVERFLOW_OR_INVALID" ||
      priorStatus === "AGGREGATE_ONLY_UNKNOWN_SIDES"
    ) {
      return {
        discarded_invalid_levels_count: null,
        discarded_bid_levels_count: null,
        discarded_ask_levels_count: null,
        discarded_levels_detected: true,
        bid_discards_detected: true,
        ask_discards_detected: true,
        discarded_count_status: "OVERFLOW_OR_INVALID",
      };
    }
    if (priorBid !== null) {
      if (!askProvidedInvalid && !askExplicitNull && priorTotal >= priorBid) {
        const inferredPriorAsk = priorTotal - priorBid;
        const combinedBid = safeAddNonNegativeInts(priorBid, eBid);
        const combinedAsk = safeAddNonNegativeInts(inferredPriorAsk, eAsk);
        const combinedTotal =
          combinedBid !== null && combinedAsk !== null
            ? safeAddNonNegativeInts(combinedBid, combinedAsk)
            : null;
        if (combinedBid === null || combinedAsk === null || combinedTotal === null) {
          return {
            discarded_invalid_levels_count: null,
            discarded_bid_levels_count: combinedBid,
            discarded_ask_levels_count: combinedAsk,
            discarded_levels_detected: true,
            bid_discards_detected: combinedBid === null || combinedBid > 0,
            ask_discards_detected: combinedAsk === null || combinedAsk > 0,
            discarded_count_status: "OVERFLOW_OR_INVALID",
          };
        }
        return {
          discarded_invalid_levels_count: combinedTotal,
          discarded_bid_levels_count: combinedBid,
          discarded_ask_levels_count: combinedAsk,
          discarded_levels_detected:
            combinedTotal > 0 || priorFlagDetected,
          bid_discards_detected: combinedBid > 0,
          ask_discards_detected: combinedAsk > 0,
          discarded_count_status: "EXACT",
        };
      }
      // Contradiction (priorTotal < priorBid) or invalid ask count
      return {
        discarded_invalid_levels_count: null,
        discarded_bid_levels_count: safeAddNonNegativeInts(priorBid, eBid),
        discarded_ask_levels_count: null,
        discarded_levels_detected: true,
        bid_discards_detected: true,
        ask_discards_detected: true,
        discarded_count_status: "OVERFLOW_OR_INVALID",
      };
    }

    // priorAsk !== null
    if (!bidProvidedInvalid && !bidExplicitNull && priorTotal >= priorAsk!) {
      const inferredPriorBid = priorTotal - priorAsk!;
      const combinedBid = safeAddNonNegativeInts(inferredPriorBid, eBid);
      const combinedAsk = safeAddNonNegativeInts(priorAsk!, eAsk);
      const combinedTotal =
        combinedBid !== null && combinedAsk !== null
          ? safeAddNonNegativeInts(combinedBid, combinedAsk)
          : null;
      if (combinedBid === null || combinedAsk === null || combinedTotal === null) {
        return {
          discarded_invalid_levels_count: null,
          discarded_bid_levels_count: combinedBid,
          discarded_ask_levels_count: combinedAsk,
          discarded_levels_detected: true,
          bid_discards_detected: combinedBid === null || combinedBid > 0,
          ask_discards_detected: combinedAsk === null || combinedAsk > 0,
          discarded_count_status: "OVERFLOW_OR_INVALID",
        };
      }
      return {
        discarded_invalid_levels_count: combinedTotal,
        discarded_bid_levels_count: combinedBid,
        discarded_ask_levels_count: combinedAsk,
        discarded_levels_detected: combinedTotal > 0 || priorFlagDetected,
        bid_discards_detected: combinedBid > 0,
        ask_discards_detected: combinedAsk > 0,
        discarded_count_status: "EXACT",
      };
    }
    return {
      discarded_invalid_levels_count: null,
      discarded_bid_levels_count: null,
      discarded_ask_levels_count: safeAddNonNegativeInts(priorAsk!, eAsk),
      discarded_levels_detected: true,
      bid_discards_detected: true,
      ask_discards_detected: true,
      discarded_count_status: "OVERFLOW_OR_INVALID",
    };
  }

  // Case 4: Aggregate missing/invalid/null, one per-side count known
  if (priorBid !== null) {
    const combinedBid = safeAddNonNegativeInts(priorBid, eBid);
    const hasInvalid =
      totalProvidedInvalid ||
      askProvidedInvalid ||
      combinedBid === null ||
      priorStatus === "OVERFLOW_OR_INVALID";
    return {
      discarded_invalid_levels_count: null,
      discarded_bid_levels_count: combinedBid,
      discarded_ask_levels_count: null,
      discarded_levels_detected: true,
      bid_discards_detected: combinedBid === null || combinedBid > 0,
      ask_discards_detected: true,
      discarded_count_status: hasInvalid
        ? "OVERFLOW_OR_INVALID"
        : "AGGREGATE_ONLY_UNKNOWN_SIDES",
    };
  }
  if (priorAsk !== null) {
    const combinedAsk = safeAddNonNegativeInts(priorAsk, eAsk);
    const hasInvalid =
      totalProvidedInvalid ||
      bidProvidedInvalid ||
      combinedAsk === null ||
      priorStatus === "OVERFLOW_OR_INVALID";
    return {
      discarded_invalid_levels_count: null,
      discarded_bid_levels_count: null,
      discarded_ask_levels_count: combinedAsk,
      discarded_levels_detected: true,
      bid_discards_detected: true,
      ask_discards_detected: combinedAsk === null || combinedAsk > 0,
      discarded_count_status: hasInvalid
        ? "OVERFLOW_OR_INVALID"
        : "AGGREGATE_ONLY_UNKNOWN_SIDES",
    };
  }

  // Case 5: All provided discard counts invalid / explicit null / overflowed
  return {
    discarded_invalid_levels_count: null,
    discarded_bid_levels_count: null,
    discarded_ask_levels_count: null,
    discarded_levels_detected: true,
    bid_discards_detected: true,
    ask_discards_detected: true,
    discarded_count_status: "OVERFLOW_OR_INVALID",
  };
}

function createNormalizedSideBook(
  levels: readonly PhoenixOrderbookLevel[],
  side: "bids" | "asks",
  priorSideDiagnostics?: {
    discardedInvalidCount: number | null;
    discardsDetected?: boolean;
    overflowDetected: boolean;
    overflowPricesCount: number | null;
  },
): NormalizedSideBook {
  const norm = normalizeOrderbookLevelsWithDiagnostics(levels, side);
  const priorDiscards = priorSideDiagnostics?.discardedInvalidCount;
  const combinedDiscards =
    priorDiscards === null
      ? null
      : safeAddNonNegativeInts(
          priorDiscards ?? 0,
          norm.discarded_invalid_levels_count,
        );
  const priorOverflowPrices = priorSideDiagnostics?.overflowPricesCount;
  const combinedOverflowPricesCount =
    priorOverflowPrices === null
      ? null
      : safeAddNonNegativeInts(
          priorOverflowPrices ?? 0,
          norm.overflow_prices_count,
        );
  return {
    [NORMALIZED_BOOK_BRAND]: true,
    side,
    levels: norm.levels,
    discardedInvalidCount: combinedDiscards,
    discardsDetected:
      Boolean(priorSideDiagnostics?.discardsDetected) ||
      combinedDiscards === null ||
      combinedDiscards > 0,
    overflowDetected:
      Boolean(priorSideDiagnostics?.overflowDetected) || norm.overflow_detected,
    overflowPricesCount: combinedOverflowPricesCount,
  };
}

/**
 * Scales an already-normalized strictly monotonic side book in O(N) without
 * re-sorting. Tracks invalid stress factors and level scaling overflow/underflow
 * explicitly rather than silently dropping levels and reporting reduced/zero depth.
 */
function scaleNormalizedSideBook(
  book: NormalizedSideBook,
  priceFactor: number,
  depthFactor: number,
): ScaledSideBookResult {
  if (
    !Number.isFinite(priceFactor) ||
    !Number.isFinite(depthFactor) ||
    priceFactor <= 0 ||
    depthFactor <= 0
  ) {
    return {
      book: {
        [NORMALIZED_BOOK_BRAND]: true,
        side: book.side,
        levels: [],
        discardedInvalidCount: book.discardedInvalidCount,
        discardsDetected: book.discardsDetected,
        overflowDetected: book.overflowDetected,
        overflowPricesCount: book.overflowPricesCount,
      },
      scalingInvalidInput: true,
      scalingOverflowDetected: false,
      scalingOverflowLevelsCount: 0,
    };
  }
  const scaled: PhoenixOrderbookLevel[] = [];
  let scalingOverflowDetected = false;
  let scalingOverflowLevelsCount = 0;
  for (const [price, size] of book.levels) {
    const sp = price * priceFactor;
    const ss = size * depthFactor;
    if (
      !Number.isFinite(sp) ||
      !Number.isFinite(ss) ||
      !Number.isFinite(sp * ss) ||
      sp <= 0 ||
      ss <= 0
    ) {
      scalingOverflowDetected = true;
      scalingOverflowLevelsCount += 1;
      continue;
    }
    scaled.push([sp, ss]);
  }
  return {
    book: {
      [NORMALIZED_BOOK_BRAND]: true,
      side: book.side,
      levels: scaled,
      discardedInvalidCount: book.discardedInvalidCount,
      discardsDetected: book.discardsDetected,
      overflowDetected: book.overflowDetected,
      overflowPricesCount: book.overflowPricesCount,
    },
    scalingInvalidInput: false,
    scalingOverflowDetected,
    scalingOverflowLevelsCount,
  };
}

/**
 * Combines caller-supplied integrity status with independently discovered
 * closing-book integrity without ever letting a healthier caller status
 * (such as `"NORMAL"`) override worse discovered evidence, and without
 * producing contradictory states such as `EMPTY` when valid resting closing
 * levels exist (`hasUsableClosingLevels === true`).
 */
function mergeWalkIntegrityStatus(
  callerStatus: PerpsBookIntegrityStatus | undefined,
  discoveredStatus: PerpsBookIntegrityStatus,
  closingSideCorrupted: boolean,
  hasUsableClosingLevels: boolean,
): PerpsBookIntegrityStatus {
  if (callerStatus === undefined) return discoveredStatus;
  if (
    discoveredStatus === "CROSSED_OR_LOCKED" ||
    callerStatus === "CROSSED_OR_LOCKED"
  ) {
    return "CROSSED_OR_LOCKED";
  }
  if (
    closingSideCorrupted ||
    discoveredStatus === "DEGRADED_SANITIZED" ||
    callerStatus === "DEGRADED_SANITIZED"
  ) {
    return "DEGRADED_SANITIZED";
  }
  if (callerStatus === "ONE_SIDED" || discoveredStatus === "ONE_SIDED") {
    return "ONE_SIDED";
  }
  if (callerStatus === "EMPTY") {
    // Contradictory caller metadata: caller claimed EMPTY, yet valid normalized
    // closing-side levels exist. Never emit contradictory EMPTY + FULL/PARTIAL_DEPTH,
    // and never weaken conservative handling by promoting to NORMAL — resolve to
    // ONE_SIDED so mid-relative metrics remain strictly suppressed.
    return hasUsableClosingLevels ? "ONE_SIDED" : "EMPTY";
  }
  if (discoveredStatus === "EMPTY") {
    return "EMPTY";
  }
  return "NORMAL";
}

/**
 * Resolves prior upstream sanitization diagnostics (including partial or legacy
 * summaries) while strictly distinguishing explicit `true`, explicit `false`,
 * and omitted (`undefined`) side flags, validating all counts as non-negative
 * safe integers (`Number.isSafeInteger(v) && v >= 0`), and refusing to turn
 * contradictory or uncertain evidence into fabricated exact counts (`null`).
 */
function resolvePriorPerSideOverflow(
  prior: Partial<OrderbookSanitizationSummary> | undefined,
): {
  priorBidOverflowDetected: boolean;
  priorAskOverflowDetected: boolean;
  priorBidOverflowPrices: number | null;
  priorAskOverflowPrices: number | null;
  priorAggregateOverflowPrices: number | null;
} {
  if (!prior) {
    return {
      priorBidOverflowDetected: false,
      priorAskOverflowDetected: false,
      priorBidOverflowPrices: 0,
      priorAskOverflowPrices: 0,
      priorAggregateOverflowPrices: 0,
    };
  }

  const hasProvidedAgg =
    prior.overflow_prices_count !== undefined &&
    prior.overflow_prices_count !== null;
  const hasProvidedBid =
    prior.bid_overflow_prices_count !== undefined &&
    prior.bid_overflow_prices_count !== null;
  const hasProvidedAsk =
    prior.ask_overflow_prices_count !== undefined &&
    prior.ask_overflow_prices_count !== null;

  const rawAggCount = parseSafeNonNegativeInt(prior.overflow_prices_count);
  const knownBidCount = parseSafeNonNegativeInt(prior.bid_overflow_prices_count);
  const knownAskCount = parseSafeNonNegativeInt(prior.ask_overflow_prices_count);

  const aggCountInvalid = hasProvidedAgg && rawAggCount === null;
  const bidCountInvalid = hasProvidedBid && knownBidCount === null;
  const askCountInvalid = hasProvidedAsk && knownAskCount === null;

  const explicitBidFlag =
    typeof prior.bid_overflow_detected === "boolean"
      ? prior.bid_overflow_detected
      : undefined;
  const explicitAskFlag =
    typeof prior.ask_overflow_detected === "boolean"
      ? prior.ask_overflow_detected
      : undefined;

  const rawPositiveSignal = (v: unknown): boolean =>
    typeof v === "number" && (v > 0 || Number.isNaN(v));

  const anyOverflow =
    Boolean(prior.duplicate_overflow_detected) ||
    explicitBidFlag === true ||
    explicitAskFlag === true ||
    (rawAggCount !== null && rawAggCount > 0) ||
    (knownBidCount !== null && knownBidCount > 0) ||
    (knownAskCount !== null && knownAskCount > 0) ||
    rawPositiveSignal(prior.overflow_prices_count) ||
    rawPositiveSignal(prior.bid_overflow_prices_count) ||
    rawPositiveSignal(prior.ask_overflow_prices_count);

  if (!anyOverflow) {
    // Reject invalid negative/fractional/unsafe counts even when no positive overflow was flagged
    return {
      priorBidOverflowDetected: false,
      priorAskOverflowDetected: false,
      priorBidOverflowPrices: bidCountInvalid ? null : 0,
      priorAskOverflowPrices: askCountInvalid ? null : 0,
      priorAggregateOverflowPrices:
        aggCountInvalid || bidCountInvalid || askCountInvalid ? null : 0,
    };
  }

  const hasExplicitBidDiscards =
    parseSafeNonNegativeInt(prior.discarded_bid_levels_count) !== null;
  const hasExplicitAskDiscards =
    parseSafeNonNegativeInt(prior.discarded_ask_levels_count) !== null;
  const priorBidDiscards =
    parseSafeNonNegativeInt(prior.discarded_bid_levels_count) ?? 0;
  const priorAskDiscards =
    parseSafeNonNegativeInt(prior.discarded_ask_levels_count) ?? 0;

  // Detect direct contradictions between explicit flags and counts
  const bothExplicitFalseContradiction =
    explicitBidFlag === false && explicitAskFlag === false;
  const bidFlagCountContradiction =
    (explicitBidFlag === true && knownBidCount === 0) ||
    (explicitBidFlag === false &&
      ((knownBidCount !== null && knownBidCount > 0) ||
        rawPositiveSignal(prior.bid_overflow_prices_count)));
  const askFlagCountContradiction =
    (explicitAskFlag === true && knownAskCount === 0) ||
    (explicitAskFlag === false &&
      ((knownAskCount !== null && knownAskCount > 0) ||
        rawPositiveSignal(prior.ask_overflow_prices_count)));

  // Determine side-level overflow flags WITHOUT treating omitted (`undefined`) as explicit `false`
  let priorBidOverflowDetected: boolean;
  let priorAskOverflowDetected: boolean;
  let certainBidOverflow =
    explicitBidFlag === true ||
    (knownBidCount !== null && knownBidCount > 0) ||
    rawPositiveSignal(prior.bid_overflow_prices_count);
  let certainAskOverflow =
    explicitAskFlag === true ||
    (knownAskCount !== null && knownAskCount > 0) ||
    rawPositiveSignal(prior.ask_overflow_prices_count);

  if (bothExplicitFalseContradiction) {
    // Contradictory: both side flags explicitly false despite positive overflow evidence.
    // Conservatively treat both sides as potentially affected and return null counts.
    return {
      priorBidOverflowDetected: true,
      priorAskOverflowDetected: true,
      priorBidOverflowPrices: null,
      priorAskOverflowPrices: null,
      priorAggregateOverflowPrices: null,
    };
  }

  if (explicitBidFlag !== undefined && explicitAskFlag !== undefined) {
    priorBidOverflowDetected = explicitBidFlag || certainBidOverflow;
    priorAskOverflowDetected = explicitAskFlag || certainAskOverflow;
  } else if (explicitBidFlag === false && explicitAskFlag === undefined) {
    priorBidOverflowDetected = certainBidOverflow;
    priorAskOverflowDetected = true;
    certainAskOverflow = !certainBidOverflow || certainAskOverflow;
  } else if (explicitAskFlag === false && explicitBidFlag === undefined) {
    priorBidOverflowDetected = true;
    priorAskOverflowDetected = certainAskOverflow;
    certainBidOverflow = !certainAskOverflow || certainBidOverflow;
  } else if (explicitBidFlag === true && explicitAskFlag === undefined) {
    priorBidOverflowDetected = true;
    const askExcessFromAgg =
      knownBidCount !== null &&
      rawAggCount !== null &&
      rawAggCount > knownBidCount;
    const askProvenClean =
      !certainAskOverflow &&
      !askCountInvalid &&
      !askExcessFromAgg &&
      (knownAskCount === 0 ||
        (hasExplicitAskDiscards &&
          priorAskDiscards === 0 &&
          priorBidDiscards > 0));
    priorAskOverflowDetected = !askProvenClean;
    if (askExcessFromAgg) certainAskOverflow = true;
  } else if (explicitAskFlag === true && explicitBidFlag === undefined) {
    priorAskOverflowDetected = true;
    const bidExcessFromAgg =
      knownAskCount !== null &&
      rawAggCount !== null &&
      rawAggCount > knownAskCount;
    const bidProvenClean =
      !certainBidOverflow &&
      !bidCountInvalid &&
      !bidExcessFromAgg &&
      (knownBidCount === 0 ||
        (hasExplicitBidDiscards &&
          priorBidDiscards === 0 &&
          priorAskDiscards > 0));
    priorBidOverflowDetected = !bidProvenClean;
    if (bidExcessFromAgg) certainBidOverflow = true;
  } else if (certainBidOverflow || certainAskOverflow) {
    // Both side flags omitted, at least one side has positive count evidence
    const askExcessFromAgg =
      knownBidCount !== null &&
      rawAggCount !== null &&
      rawAggCount > knownBidCount;
    const bidExcessFromAgg =
      knownAskCount !== null &&
      rawAggCount !== null &&
      rawAggCount > knownAskCount;
    if (askExcessFromAgg) certainAskOverflow = true;
    if (bidExcessFromAgg) certainBidOverflow = true;

    const askProvenClean =
      !certainAskOverflow &&
      !askCountInvalid &&
      (knownAskCount === 0 ||
        (hasExplicitAskDiscards && priorAskDiscards === 0) ||
        (knownBidCount !== null &&
          rawAggCount !== null &&
          rawAggCount === knownBidCount));
    const bidProvenClean =
      !certainBidOverflow &&
      !bidCountInvalid &&
      (knownBidCount === 0 ||
        (hasExplicitBidDiscards && priorBidDiscards === 0) ||
        (knownAskCount !== null &&
          rawAggCount !== null &&
          rawAggCount === knownAskCount));

    priorBidOverflowDetected = certainBidOverflow || !bidProvenClean;
    priorAskOverflowDetected = certainAskOverflow || !askProvenClean;
  } else if (
    hasExplicitBidDiscards &&
    hasExplicitAskDiscards &&
    priorBidDiscards > 0 &&
    priorAskDiscards === 0
  ) {
    priorBidOverflowDetected = true;
    priorAskOverflowDetected = false;
    certainBidOverflow = true;
  } else if (
    hasExplicitBidDiscards &&
    hasExplicitAskDiscards &&
    priorAskDiscards > 0 &&
    priorBidDiscards === 0
  ) {
    priorBidOverflowDetected = false;
    priorAskOverflowDetected = true;
    certainAskOverflow = true;
  } else {
    // Ambiguous aggregate-only legacy summary -> conservatively mark both sides affected
    priorBidOverflowDetected = true;
    priorAskOverflowDetected = true;
  }

  // If either side has a direct flag-vs-count contradiction or invalid count,
  // refuse to fabricate reconciled precision on the contradicted side or aggregate.
  if (bidFlagCountContradiction || askFlagCountContradiction) {
    return {
      priorBidOverflowDetected,
      priorAskOverflowDetected,
      priorBidOverflowPrices:
        bidFlagCountContradiction || bidCountInvalid
          ? null
          : priorBidOverflowDetected
            ? knownBidCount
            : 0,
      priorAskOverflowPrices:
        askFlagCountContradiction || askCountInvalid
          ? null
          : priorAskOverflowDetected
            ? knownAskCount
            : 0,
      priorAggregateOverflowPrices: null,
    };
  }

  const validBidCount = bidCountInvalid ? null : knownBidCount;
  const validAskCount = askCountInvalid ? null : knownAskCount;

  // Minimum mathematically valid aggregate implied by CERTAIN overflow sides
  const bidCertainMin = certainBidOverflow
    ? Math.max(1, validBidCount ?? 0)
    : 0;
  const askCertainMin = certainAskOverflow
    ? Math.max(1, validAskCount ?? 0)
    : 0;
  const minImpliedTotal = safeAddNonNegativeInts(bidCertainMin, askCertainMin);
  const effectiveMinTotal =
    minImpliedTotal !== null ? Math.max(1, minImpliedTotal) : null;

  let priorBidOverflowPrices: number | null;
  let priorAskOverflowPrices: number | null;
  let priorAggregateOverflowPrices: number | null;

  if (validBidCount !== null && validAskCount !== null) {
    priorBidOverflowPrices = validBidCount;
    priorAskOverflowPrices = validAskCount;
    const exactSum = safeAddNonNegativeInts(validBidCount, validAskCount);
    if (aggCountInvalid || exactSum === null) {
      priorAggregateOverflowPrices = null;
    } else if (rawAggCount === null || rawAggCount === exactSum) {
      priorAggregateOverflowPrices = exactSum;
    } else {
      // Explicit aggregate disagrees with per-side sum -> aggregate unknown
      priorAggregateOverflowPrices = null;
    }
  } else if (validBidCount !== null && validAskCount === null) {
    priorBidOverflowPrices = validBidCount;
    if (!priorAskOverflowDetected) {
      priorAskOverflowPrices = 0;
      priorAggregateOverflowPrices = aggCountInvalid
        ? null
        : rawAggCount === null || rawAggCount === validBidCount
          ? validBidCount
          : null;
    } else if (
      !aggCountInvalid &&
      !askCountInvalid &&
      rawAggCount !== null &&
      effectiveMinTotal !== null &&
      rawAggCount >= effectiveMinTotal &&
      rawAggCount >= validBidCount
    ) {
      const rem = rawAggCount - validBidCount;
      // Only assign exact subtraction if ask is guaranteed to be the remainder
      // (either ask is certain with rem >= 1, or rem === 0 would mean ask had 0)
      if (certainAskOverflow && rem === 0) {
        priorAskOverflowPrices = null;
        priorAggregateOverflowPrices = null;
      } else {
        priorAskOverflowPrices = rem;
        priorAggregateOverflowPrices = rawAggCount;
      }
    } else {
      priorAskOverflowPrices = null;
      priorAggregateOverflowPrices = null;
    }
  } else if (validBidCount === null && validAskCount !== null) {
    priorAskOverflowPrices = validAskCount;
    if (!priorBidOverflowDetected) {
      priorBidOverflowPrices = 0;
      priorAggregateOverflowPrices = aggCountInvalid
        ? null
        : rawAggCount === null || rawAggCount === validAskCount
          ? validAskCount
          : null;
    } else if (
      !aggCountInvalid &&
      !bidCountInvalid &&
      rawAggCount !== null &&
      effectiveMinTotal !== null &&
      rawAggCount >= effectiveMinTotal &&
      rawAggCount >= validAskCount
    ) {
      const rem = rawAggCount - validAskCount;
      if (certainBidOverflow && rem === 0) {
        priorBidOverflowPrices = null;
        priorAggregateOverflowPrices = null;
      } else {
        priorBidOverflowPrices = rem;
        priorAggregateOverflowPrices = rawAggCount;
      }
    } else {
      priorBidOverflowPrices = null;
      priorAggregateOverflowPrices = null;
    }
  } else if (priorBidOverflowDetected && !priorAskOverflowDetected) {
    priorAskOverflowPrices = 0;
    if (
      !aggCountInvalid &&
      !bidCountInvalid &&
      rawAggCount !== null &&
      effectiveMinTotal !== null &&
      rawAggCount >= effectiveMinTotal
    ) {
      priorBidOverflowPrices = rawAggCount;
      priorAggregateOverflowPrices = rawAggCount;
    } else {
      priorBidOverflowPrices = null;
      priorAggregateOverflowPrices = null;
    }
  } else if (!priorBidOverflowDetected && priorAskOverflowDetected) {
    priorBidOverflowPrices = 0;
    if (
      !aggCountInvalid &&
      !askCountInvalid &&
      rawAggCount !== null &&
      effectiveMinTotal !== null &&
      rawAggCount >= effectiveMinTotal
    ) {
      priorAskOverflowPrices = rawAggCount;
      priorAggregateOverflowPrices = rawAggCount;
    } else {
      priorAskOverflowPrices = null;
      priorAggregateOverflowPrices = null;
    }
  } else {
    // Both sides potentially affected and per-side counts absent -> per-side
    // attribution is unknown (`null`); exact aggregate is known ONLY when a
    // valid consistent explicit aggregate (`>= effectiveMinTotal`) was supplied.
    priorBidOverflowPrices = null;
    priorAskOverflowPrices = null;
    priorAggregateOverflowPrices =
      !aggCountInvalid &&
      !bidCountInvalid &&
      !askCountInvalid &&
      rawAggCount !== null &&
      effectiveMinTotal !== null &&
      rawAggCount >= effectiveMinTotal
        ? rawAggCount
        : null;
  }

  return {
    priorBidOverflowDetected,
    priorAskOverflowDetected,
    priorBidOverflowPrices,
    priorAskOverflowPrices,
    priorAggregateOverflowPrices,
  };
}

export interface BookWalkResult {
  target_base_size: number | null;
  filled_base_size: number | null;
  unfilled_base_size: number | null;
  /** Visible closing-book coverage %, or `null` when target size is invalid/overflowed or mid-walk arithmetic overflows. */
  coverage_pct: number | null;
  /** Unfilled share %, or `null` when coverage is unavailable. */
  unfilled_share_pct: number | null;
  coverage_status: PerpsCoverageStatus;
  coverage_trust_status: PerpsCoverageTrustStatus;
  measurement_reason: PerpsMeasurementReasonCode;
  sanitized_subset_covers_position: boolean;
  is_partial_fill: boolean;
  cost_basis_scope: PerpsCostBasisScope;
  book_integrity_status: PerpsBookIntegrityStatus;
  discarded_invalid_levels_count: number | null;
  discarded_levels_detected: boolean;
  duplicate_overflow_detected: boolean;
  sufficient_visible_depth: boolean;
  vwap_close_price: number | null;
  best_level_price: number | null;
  worst_filled_price: number | null;
  levels_consumed: number;
  estimated_close_notional_usd: number | null;
  unfilled_notional_usd_at_mark: number | null;
  price_impact_vs_best_bps: number | null;
  /** Half-spread versus midpoint (`sigma * (mid - best) / mid * 10_000`), or `null` when unavailable/untrusted. */
  half_spread_bps: number | null;
  /** Book-walk price impact versus midpoint (`sigma * (best - vwap) / mid * 10_000`), or `null` when unavailable/untrusted. */
  book_walk_impact_bps: number | null;
  close_cost_vs_mid_bps: number | null;
  close_cost_vs_mid_usd: number | null;
  close_cost_vs_mark_bps: number | null;
  close_cost_vs_mark_usd: number | null;
  /** Signed mark-vs-mid basis (`rawCloseCostVsMarkBps - rawCloseCostVsMidBps`), or `null` when either input is unavailable/non-finite. */
  mark_vs_mid_basis_bps: number | null;
  estimated_taker_fee_bps: number | null;
  estimated_taker_fee_usd: number | null;
  total_estimated_exit_friction_bps: number | null;
  /** Exact mid-denominated effective total exit friction: `(total_estimated_exit_friction_usd / (filled_base * mid_price)) * 10_000`, or `null` when unavailable/untrusted. */
  effective_total_exit_friction_bps_vs_mid: number | null;
  total_estimated_exit_friction_usd: number | null;
}

export interface DepthBandMetric {
  band_label: string;
  max_bps_from_mid: number | null;
  base_size: number | null;
  notional_usd: number | null;
  levels_count: number;
  /** Percentage of requested base position covered by this band, or `null` when target size is invalid/overflowed or base accumulation overflowed finite arithmetic. */
  covers_position_pct: number | null;
  is_sanitized_subset: boolean;
}

export interface OrderbookConcentrationMetrics {
  closing_side: "bids" | "asks";
  visible_levels_count: number;
  total_visible_closing_base: number | null;
  total_visible_closing_depth_usd: number | null;
  top_1_level_usd: number | null;
  top_1_level_share_pct: number | null;
  top_3_levels_usd: number | null;
  top_3_levels_share_pct: number | null;
  top_5_levels_usd: number | null;
  top_5_levels_share_pct: number | null;
  position_share_of_visible_book_pct: number | null;
  is_sanitized_subset: boolean;
  /** Evaluation status for the observable uniform 1-tick price-level grid detector. */
  uniform_tick_grid_status: PerpsUniformTickGridStatus;
  /** `true` iff qualifying (>=5-level) consecutive 1-tick uniform-size runs cover >=25% of visible closing base depth; `false` when evaluated below threshold; `null` when unavailable. */
  uniform_tick_grid_detected: boolean | null;
  /** Percentage of visible closing base depth inside qualifying (>=5-level) consecutive 1-tick uniform-size runs, or `null` when unavailable. */
  uniform_tick_grid_share_pct: number | null;
  /** Maximum level count among qualifying (>=5-level) uniform 1-tick runs (`0` if none qualify), or `null` when unavailable. */
  largest_uniform_run_levels: number | null;
  classification:
    | "THIN_BOOK"
    | "HIGH_TOP_LEVEL_CONCENTRATION"
    | "MODERATE_CONCENTRATION"
    | "DISPERSED_BOOK"
    | "UNAVAILABLE_NUMERIC_OVERFLOW";
  rationale: string;
}

export interface SizeSensitivityPoint {
  multiplier_label: string;
  multiplier: number;
  notional_usd: number | null;
  base_size: number | null;
  coverage_pct: number | null;
  unfilled_share_pct: number | null;
  coverage_status: PerpsCoverageStatus;
  coverage_trust_status: PerpsCoverageTrustStatus;
  measurement_reason: PerpsMeasurementReasonCode;
  sanitized_subset_covers_position: boolean;
  is_book_exhausted: boolean;
  cost_basis_scope: PerpsCostBasisScope;
  sufficient_visible_depth: boolean;
  vwap_close_price: number | null;
  close_cost_vs_mid_bps: number | null;
  total_estimated_exit_friction_bps: number | null;
  effective_total_exit_friction_bps_vs_mid: number | null;
  total_estimated_exit_friction_usd: number | null;
  levels_consumed: number;
}

export interface BaselineIllustrativeMaintenanceMargin {
  single_position_illustrative_only: true;
  estimated_maintenance_margin_usd: number | null;
  current_estimated_equity_usd: number | null;
  estimated_buffer_above_maintenance_usd: number | null;
  estimated_buffer_pct_of_notional: number | null;
  status:
    | "ABOVE_ILLUSTRATIVE_MM"
    | "NEAR_ILLUSTRATIVE_MM"
    | "BELOW_ILLUSTRATIVE_MM"
    | "UNAVAILABLE";
}

export interface IllustrativeSinglePositionLiquidationPrice {
  single_position_illustrative_only: true;
  status: PerpsIllustrativeLiquidationPriceStatus;
  price: number | null;
  distance_from_mark_pct: number | null;
  collateral_input_mode: PerpsCollateralInputMode;
  active_tier_mmr_pct: number | null;
  methodology_note: string;
  disclaimer: string;
}

export interface PerpsMarketLimitsAssessment {
  base_lots_decimals: number | null;
  requested_base_lots: number | null;
  requested_base_units_from_lots: number | null;
  open_interest_cap_base_lots: number | null;
  open_interest_cap_status: PerpsOpenInterestCapStatus;
  open_interest_cap_base_units: number | null;
  open_interest_cap_usd_at_mark: number | null;
  /** `true` iff `requested_base_lots > open_interest_cap_base_lots`; `false` iff `<= cap`; `null` when cap or base lots are unavailable/invalid. Never implies individual opening capacity. */
  exceeds_market_oi_cap: boolean | null;
  /** `(requested_base_lots / open_interest_cap_base_lots) * 100`, or `null` when cap is missing, zero, invalid, or overflows. */
  position_pct_of_market_oi_cap: number | null;
  leverage_tiers_count: number;
  tier_selection_status: PerpsTierSelectionStatus;
  exceeds_all_leverage_tiers: boolean | null;
  active_tier_index: number | null;
  active_tier_max_size_base_lots: number | null;
  active_tier_max_leverage: number | null;
  active_tier_mmr_pct: number | null;
  /** Reference-only highest published tier boundary; never confirmed applicable when `tier_selection_status === "ABOVE_ALL_PUBLISHED_TIERS"`. */
  highest_published_tier_max_size_base_lots: number | null;
  /** Reference-only highest published tier leverage; never inherited into active leverage/MMR above published boundaries. */
  highest_published_tier_max_leverage: number | null;
  /** `true` iff unrounded requested/implied leverage strictly exceeds `active_tier_max_leverage`; `null` when unavailable. Requested leverage is never silently clamped. */
  leverage_exceeds_market_max: boolean | null;
  tier_boundary_note: string;
  oi_cap_scope_note: string;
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
  stressed_mark_price: number | null;
  stressed_position_notional_usd: number | null;
  /** Incremental mark-to-stress PnL (`signed_base_size * (stressed_mark - current_mark)`). */
  stressed_incremental_pnl_usd: number | null;
  /** Cumulative entry-to-stress unrealized PnL (`signed_base_size * (stressed_mark - entry_price)`). */
  stressed_unrealized_pnl_usd: number | null;
  stressed_coverage_pct: number | null;
  stressed_coverage_status: PerpsCoverageStatus;
  stressed_coverage_trust_status: PerpsCoverageTrustStatus;
  stressed_measurement_reason: PerpsMeasurementReasonCode;
  stressed_cost_basis_scope: PerpsCostBasisScope;
  stressed_sufficient_visible_depth: boolean;
  stressed_vwap_close_price: number | null;
  stressed_close_cost_vs_mid_bps: number | null;
  stressed_total_exit_friction_usd: number | null;
  stressed_estimated_equity_usd: number | null;
  /** Stressed mark-to-market equity minus estimated stressed exit friction (`null` whenever either operand is unavailable or non-finite; excludes Phoenix's 10 bps forced-liquidation fee). */
  stressed_net_exit_equity_usd: number | null;
  /** Clarifies deduction scope (especially `FILLED_SLICE_ONLY` partial-fill deductions and non-guarantee boundaries). */
  stressed_net_exit_equity_note: string | null;
  /**
   * Illustrative single-position maintenance margin estimate computed ONLY from
   * Phoenix's verified market `maxLeverage` and `riskFactors.maintenanceBps`.
   * Explicitly NOT an official cross-margin liquidation guarantee.
   */
  illustrative_maintenance_margin: {
    single_position_illustrative_only: true;
    estimated_maintenance_margin_usd: number | null;
    estimated_buffer_above_maintenance_usd: number | null;
    estimated_buffer_pct_of_notional: number | null;
    status:
      | "ABOVE_ILLUSTRATIVE_MM"
      | "NEAR_ILLUSTRATIVE_MM"
      | "BELOW_ILLUSTRATIVE_MM"
      | "UNAVAILABLE";
  };
}

export interface ExitResilienceDimension {
  key: string;
  label: string;
  status: "FAVORABLE" | "MODERATE" | "ELEVATED_RISK" | "CRITICAL_RISK" | "INFO";
  headline_value: string;
  explanation: string;
}

export interface PerpsMarketStatsContext {
  available: boolean;
  status: "available" | "unavailable";
  freshness_status: PerpsFreshnessStatus;
  fetched_at_utc: string | null;
  stats_timestamp_utc: string | null;
  oracle_price: number | null;
  /** Open interest in human base units (never scaled by `baseLotsDecimals`). */
  open_interest_base: number | null;
  open_interest_usd: number | null;
  /** 24h volume in human base units (never scaled by `baseLotsDecimals`). */
  day_volume_base: number | null;
  day_volume_usd: number | null;
  /** `(position_base / open_interest_base) * 100`, or `null` when unavailable or denominator is zero. */
  position_pct_of_open_interest: number | null;
  /** `(notional_usd / day_volume_usd) * 100`, or `null` when unavailable or denominator is zero. */
  position_pct_of_day_volume: number | null;
  /** `(open_interest_base / open_interest_cap_base_units) * 100`, or `null` when unavailable or denominator is zero. */
  current_market_oi_utilization_pct: number | null;
  /** `max(0, open_interest_cap_base_units - open_interest_base)` in human base units, or `null` when unavailable. */
  remaining_market_oi_headroom_base: number | null;
  /** Remaining market-wide OI headroom valued in USD at snapshot mark price, or `null` when unavailable. */
  remaining_market_oi_headroom_usd: number | null;
  oi_headroom_scope_note: string;
  warning: string | null;
}

export interface PerpsRecentFillsContext {
  available: boolean;
  status: "available" | "empty" | "unavailable";
  freshness_status: PerpsFreshnessStatus;
  fetched_at_utc: string | null;
  sample_limit: 200;
  has_more: boolean | null;
  raw_fills_count: number;
  discarded_rows_count: number;
  mixed_direction_tx_count: number;
  /** Explicit empirical direction-inference status (never an authoritative OpenAPI contract claim); any non-`EMPIRICAL_OPPOSITE_SIGN_INFERENCE` state forces directional counts to `null` and sweep `taker_side` to `"unknown"`. */
  direction_inference_status: PerpsFillsDirectionInferenceStatus;
  signed_direction_convention_observed: PerpsFillsSignedConventionObservation;
  sign_convention_note: string;
  window_start_utc: string | null;
  window_end_utc: string | null;
  window_span_seconds: number | null;
  closing_direction_taker_side: "taker_sell" | "taker_buy";
  /** Empirically inferred closing-direction `PlaceMarketOrder` count, or `null` when direction inference is unavailable (never converted to `0`). */
  closing_direction_order_count: number | null;
  /** Empirically inferred opposite-direction `PlaceMarketOrder` count, or `null` when direction inference is unavailable (never converted to `0`). */
  opposite_direction_order_count: number | null;
  market_order_count: number;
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
  /** `notional_usd / max_market_order_usd`, or `null` when unavailable or zero. */
  position_vs_max_recent_fill_multiple: number | null;
  /** `notional_usd / median_market_order_usd`, or `null` when unavailable or zero. */
  position_vs_median_recent_fill_multiple: number | null;
  top_recent_sweeps: PerpsRecentFillSweep[];
  disclosure: string;
  warning: string | null;
}

export interface PerpsMarketCalendarContext {
  available: boolean;
  status: PerpsMarketCalendarStatus;
  freshness_status: PerpsFreshnessStatus;
  fetched_at_utc: string | null;
  market_calendar_id: string | null;
  loaded_at_utc: string | null;
  current_state: PhoenixMarketCalendarStateView | null;
  next_market_state: PhoenixMarketCalendarStateView | null;
  utc_next_transition: string | null;
  disclosure: string;
  warning: string | null;
}

export interface PerpsExitAssessmentResult {
  schema_version: typeof PERPS_ASSESSMENT_SCHEMA_VERSION;
  assessment_kind: "PERPS_EXIT_INTELLIGENCE";
  source: "PHOENIX_PERPS_PUBLIC_REST_API";
  read_only: true;
  execution_verified: false;
  market: PerpsMarketSnapshot["market"];
  market_context: {
    symbol: string;
    /** Snapshot mark price, or `null` when a direct caller supplied a non-finite or non-positive mark price. */
    mark_price: number | null;
    mark_price_reason: "OK" | "INVALID_MARK_PRICE";
    /** Snapshot mark-price slot, or `null` when missing/invalid/non-finite/unsafe. */
    mark_price_slot: number | null;
    /** Snapshot orderbook slot, or `null` when missing/invalid/non-finite/unsafe. */
    orderbook_slot: number | null;
    best_bid: number | null;
    best_ask: number | null;
    mid_price: number | null;
    spread_bps: number | null;
    book_integrity_status: PerpsBookIntegrityStatus;
    closing_side_depth_integrity:
      | "COMPLETE_VISIBLE_BOOK"
      | "UNVERIFIED_SANITIZED_SUBSET";
    opposite_side_corrupted: boolean;
    orderbook_sanitization: OrderbookSanitizationSummary;
    funding: PerpsMarketSnapshot["funding"];
    risk_parameters: PerpsMarketSnapshot["risk_parameters"];
  };
  data_freshness: PerpsMarketSnapshot["data_freshness"];
  position: {
    side: "long" | "short";
    closing_action: "SELL_INTO_BIDS" | "BUY_FROM_ASKS";
    notional_usd: number;
    base_size: number | null;
    base_size_reason:
      | "OK"
      | "TARGET_SIZE_OVERFLOW_OR_UNDERFLOW"
      | "INVALID_MARK_PRICE";
    /** User-provided entry price, or snapshot mark price when assumed — `null` if mark price was invalid/non-finite and no entry price was supplied. */
    entry_price: number | null;
    entry_price_assumed_mark: boolean;
    collateral_input_mode: PerpsCollateralInputMode;
    collateral_usd: number;
    /** Estimated current mark-to-market equity at `t=0` (`notional / leverage` in leverage mode, `notional` in `default_1x`, or `deposited_collateral + U_eff(U_0)` in `explicit_collateral`), or `null` when unavailable. */
    current_estimated_equity_usd: number | null;
    /** Implied leverage (`notional_usd / collateral_usd`), or `null` when division overflows finite bounds (never substituted with `0`). */
    implied_leverage: number | null;
    implied_leverage_reason: "OK" | "IMPLIED_LEVERAGE_OVERFLOW";
    collateral_assumption_note: string;
    current_unrealized_pnl_usd: number | null;
    /** Mandatory zero-shock (`t=0`) illustrative single-position maintenance-margin validation. */
    baseline_illustrative_mm: BaselineIllustrativeMaintenanceMargin;
    /** Illustrative single-position isolated liquidation price (M-1; NOT official Phoenix cross-margin liquidation price). */
    illustrative_single_position_liquidation_price: IllustrativeSinglePositionLiquidationPrice;
    /** Market-wide OI cap, dynamic multi-tier leverage lookup, and active-tier MMR evaluation (M-7b). */
    market_limits: PerpsMarketLimitsAssessment;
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
      | "NO_CLOSING_BOOK_DEPTH"
      | "UNVERIFIED_DEGRADED_BOOK"
      | "UNAVAILABLE_MEASUREMENT";
    plain_language_summary: string;
    dimensions: ExitResilienceDimension[];
    main_risks: string[];
  };
  disclaimers: {
    execution: string;
    margin: string;
    stress: string;
  };
  /** Optional additive M4 market-statistics context (`GET /v1/market/{symbol}/stats/latest`). Omitted on pre-M4 snapshots without `market_stats`. */
  market_stats_context?: PerpsMarketStatsContext;
  /** Optional additive M4 recent-fills market-activity context (`GET /v1/trades/{symbol}/fills?limit=200`). Omitted on pre-M4 snapshots without `recent_fills`. */
  recent_fills_context?: PerpsRecentFillsContext;
  /** Optional additive M5-A sanitized market-calendar transition context (`GET /v1/market/{symbol}/next-market-calendar-transition`). Omitted on legacy snapshots without `market_calendar`; never contains `calendarUri` or raw payloads. */
  market_calendar_context?: PerpsMarketCalendarContext;
}

/**
 * Walks an ordered price-level ladder (`bids` desc for closing a Long; `asks`
 * asc for closing a Short) to estimate VWAP closing price, price impact, and
 * visible book coverage for a hypothetical perpetual position.
 *
 * Direct-call book integrity behavior:
 * - Always normalizes and deduplicates `levels` at this public boundary.
 * - If `bookIntegrityStatus === "CROSSED_OR_LOCKED"`, or if `bookIntegrityStatus`
 *   is omitted and the best closing level crosses/locks `midPrice` (`bestBid >= mid`
 *   for Long, `bestAsk <= mid` for Short), mid-relative metrics (`close_cost_vs_mid_*`,
 *   `total_estimated_exit_friction_*`) are suppressed (`null`) so callers cannot
 *   obtain misleading negative mid-relative costs.
 * - `close_cost_vs_mark_bps` / `close_cost_vs_mark_usd` remain separately computed
 *   against the independent `markPrice` feed; they are NOT mid-relative costs and
 *   must not be conflated with suppressed mid-relative friction on crossed/one-sided books.
 */
export function walkOrderBookForClose(params: {
  side: "long" | "short";
  levels: readonly PhoenixOrderbookLevel[];
  targetBaseSize: number;
  midPrice: number | null;
  markPrice: number;
  takerFeeRate: number;
  bookIntegrityStatus?: PerpsBookIntegrityStatus;
}): BookWalkResult {
  const closingSide = params.side === "long" ? "bids" : "asks";
  const normalizedBook = createNormalizedSideBook(params.levels, closingSide);
  return walkNormalizedOrderBook({
    side: params.side,
    book: normalizedBook,
    targetBaseSize: params.targetBaseSize,
    midPrice: params.midPrice,
    markPrice: params.markPrice,
    takerFeeRate: params.takerFeeRate,
    bookIntegrityStatus: params.bookIntegrityStatus,
  });
}

function walkNormalizedOrderBook(params: {
  side: "long" | "short";
  book: NormalizedSideBook;
  targetBaseSize: number;
  midPrice: number | null;
  markPrice: number | null;
  takerFeeRate: number;
  bookIntegrityStatus?: PerpsBookIntegrityStatus;
  targetInvalidReason?:
    | "INVALID_TARGET_SIZE"
    | "TARGET_SIZE_OVERFLOW_OR_UNDERFLOW"
    | "INVALID_MARK_PRICE";
}): BookWalkResult {
  const { side, book, targetBaseSize, midPrice, markPrice, takerFeeRate } =
    params;
  const sorted = book.levels;
  const bestPrice = sorted[0]?.[0] ?? null;
  const validMidInput =
    midPrice !== null && Number.isFinite(midPrice) && midPrice > 0
      ? midPrice
      : null;
  const validMarkInput =
    markPrice !== null && Number.isFinite(markPrice) && markPrice > 0
      ? markPrice
      : null;

  const closingSideCorrupted = book.discardsDetected || book.overflowDetected;

  let discoveredIntegrity: PerpsBookIntegrityStatus;
  if (
    validMidInput !== null &&
    bestPrice !== null &&
    ((side === "long" && bestPrice >= validMidInput) ||
      (side === "short" && bestPrice <= validMidInput))
  ) {
    discoveredIntegrity = "CROSSED_OR_LOCKED";
  } else if (closingSideCorrupted) {
    discoveredIntegrity = "DEGRADED_SANITIZED";
  } else if (sorted.length === 0) {
    discoveredIntegrity = "EMPTY";
  } else if (validMidInput === null) {
    discoveredIntegrity = "ONE_SIDED";
  } else {
    discoveredIntegrity = "NORMAL";
  }

  const resolvedIntegrity = mergeWalkIntegrityStatus(
    params.bookIntegrityStatus,
    discoveredIntegrity,
    closingSideCorrupted,
    sorted.length > 0,
  );

  // Mid-relative metrics are valid ONLY when whole-book integrity is NORMAL
  const effectiveMid = resolvedIntegrity === "NORMAL" ? validMidInput : null;
  const validTakerFeeRate =
    Number.isFinite(takerFeeRate) && takerFeeRate >= 0 ? takerFeeRate : null;
  const takerFeeBps =
    validTakerFeeRate !== null ? roundTo(validTakerFeeRate * 10_000, 2) : null;
  const roundedBestLevel = bestPrice !== null ? roundBaseMetric(bestPrice) : null;

  // M1A-1: Require a finite, strictly positive target base size before walking.
  // Invalid or overflowed/underflowed targets must never become ZERO_DEPTH or 0%.
  const hasValidTarget =
    Number.isFinite(targetBaseSize) && targetBaseSize > 0;
  if (!hasValidTarget) {
    return {
      target_base_size: null,
      filled_base_size: null,
      unfilled_base_size: null,
      coverage_pct: null,
      unfilled_share_pct: null,
      coverage_status: "UNAVAILABLE_INVALID_TARGET",
      coverage_trust_status: "UNAVAILABLE",
      measurement_reason: params.targetInvalidReason ?? "INVALID_TARGET_SIZE",
      sanitized_subset_covers_position: false,
      is_partial_fill: false,
      cost_basis_scope: "UNAVAILABLE",
      book_integrity_status: resolvedIntegrity,
      discarded_invalid_levels_count: book.discardedInvalidCount,
      discarded_levels_detected: book.discardsDetected,
      duplicate_overflow_detected: book.overflowDetected,
      sufficient_visible_depth: false,
      vwap_close_price: null,
      best_level_price: roundedBestLevel,
      worst_filled_price: null,
      levels_consumed: 0,
      estimated_close_notional_usd: null,
      unfilled_notional_usd_at_mark: null,
      price_impact_vs_best_bps: null,
      half_spread_bps: null,
      book_walk_impact_bps: null,
      close_cost_vs_mid_bps: null,
      close_cost_vs_mid_usd: null,
      close_cost_vs_mark_bps: null,
      close_cost_vs_mark_usd: null,
      mark_vs_mid_basis_bps: null,
      estimated_taker_fee_bps: takerFeeBps,
      estimated_taker_fee_usd: null,
      total_estimated_exit_friction_bps: null,
      effective_total_exit_friction_bps_vs_mid: null,
      total_estimated_exit_friction_usd: null,
    };
  }

  const validTarget = targetBaseSize;
  const eps = baseCoverageEpsilon(validTarget);
  let remaining = validTarget;
  let filledBase = 0;
  let filledUsd = 0;
  let worstPrice: number | null = null;
  let levelsConsumed = 0;
  let walkOverflowed = false;

  for (const [price, size] of sorted) {
    if (remaining <= eps) break;
    const take = Math.min(remaining, size);
    const levelNotional = take * price;
    const nextFilledBase = filledBase + take;
    const nextFilledUsd = filledUsd + levelNotional;
    if (
      !Number.isFinite(levelNotional) ||
      !Number.isFinite(nextFilledBase) ||
      !Number.isFinite(nextFilledUsd)
    ) {
      walkOverflowed = true;
      break;
    }
    filledBase = nextFilledBase;
    filledUsd = nextFilledUsd;
    remaining = Math.max(0, validTarget - filledBase);
    worstPrice = price;
    levelsConsumed += 1;
  }

  // M1A-2: Mid-walk arithmetic overflow must never be represented as an ordinary
  // partial fill or zero-depth result.
  if (walkOverflowed) {
    return {
      target_base_size: roundBaseMetric(validTarget),
      filled_base_size: null,
      unfilled_base_size: null,
      coverage_pct: null,
      unfilled_share_pct: null,
      coverage_status: "UNAVAILABLE_ARITHMETIC_OVERFLOW",
      coverage_trust_status: "UNAVAILABLE",
      measurement_reason: "WALK_ARITHMETIC_OVERFLOW",
      sanitized_subset_covers_position: false,
      is_partial_fill: false,
      cost_basis_scope: "UNAVAILABLE",
      book_integrity_status: resolvedIntegrity,
      discarded_invalid_levels_count: book.discardedInvalidCount,
      discarded_levels_detected: book.discardsDetected,
      duplicate_overflow_detected: book.overflowDetected,
      sufficient_visible_depth: false,
      vwap_close_price: null,
      best_level_price: roundedBestLevel,
      worst_filled_price: null,
      levels_consumed: 0,
      estimated_close_notional_usd: null,
      unfilled_notional_usd_at_mark: null,
      price_impact_vs_best_bps: null,
      half_spread_bps: null,
      book_walk_impact_bps: null,
      close_cost_vs_mid_bps: null,
      close_cost_vs_mid_usd: null,
      close_cost_vs_mark_bps: null,
      close_cost_vs_mark_usd: null,
      mark_vs_mid_basis_bps: null,
      estimated_taker_fee_bps: takerFeeBps,
      estimated_taker_fee_usd: null,
      total_estimated_exit_friction_bps: null,
      effective_total_exit_friction_bps_vs_mid: null,
      total_estimated_exit_friction_usd: null,
    };
  }

  const rawUnfilledBase = Math.max(0, validTarget - filledBase);
  const sanitizedSubsetSufficient =
    validTarget > 0 && filledBase > 0 && rawUnfilledBase <= eps;
  // Never report authoritative sufficient_visible_depth when closing-side liquidity was discarded/overflowed
  const authoritativeSufficient =
    sanitizedSubsetSufficient && !closingSideCorrupted;
  const unfilledBase = sanitizedSubsetSufficient ? 0 : rawUnfilledBase;
  const reportedFilledBase = sanitizedSubsetSufficient ? validTarget : filledBase;
  const coveragePct =
    filledBase <= 0
      ? 0
      : sanitizedSubsetSufficient
        ? 100
        : computePartialCoveragePct(filledBase, validTarget);
  const unfilledSharePct = sanitizedSubsetSufficient
    ? 0
    : filledBase <= 0
      ? 100
      : computePartialUnfilledSharePct(coveragePct);
  const coverageTrustStatus: PerpsCoverageTrustStatus = closingSideCorrupted
    ? "UNVERIFIED_SANITIZED_SUBSET"
    : "AUTHORITATIVE_VISIBLE_BOOK";
  const coverageStatus: PerpsCoverageStatus =
    filledBase <= 0
      ? "ZERO_DEPTH"
      : closingSideCorrupted
        ? "UNVERIFIED_SANITIZED_DEPTH"
        : sanitizedSubsetSufficient
          ? "FULL_DEPTH"
          : "PARTIAL_DEPTH";
  const measurementReason: PerpsMeasurementReasonCode = closingSideCorrupted
    ? "SANITIZED_SUBSET_ONLY"
    : "OK";
  const isPartialFill = filledBase > 0 && !sanitizedSubsetSufficient;
  const costBasisScope: PerpsCostBasisScope =
    filledBase <= 0
      ? "NO_FILL"
      : closingSideCorrupted
        ? "SANITIZED_SUBSET_ONLY"
        : sanitizedSubsetSufficient
          ? "FULL_POSITION"
          : "FILLED_SLICE_ONLY";
  const rawVwap = filledBase > 0 ? filledUsd / filledBase : null;
  const vwap = rawVwap !== null && Number.isFinite(rawVwap) ? rawVwap : null;

  // Positive bps here always represents ADVERSE closing cost relative to benchmark.
  const rawAdverseBps = (
    execPrice: number | null,
    refPrice: number | null,
  ): number | null => {
    if (
      execPrice === null ||
      refPrice === null ||
      !Number.isFinite(execPrice) ||
      !Number.isFinite(refPrice) ||
      refPrice <= 0
    ) {
      return null;
    }
    const diff =
      side === "long" ? refPrice - execPrice : execPrice - refPrice;
    if (!Number.isFinite(diff)) return null;
    const ratio = diff / refPrice;
    if (!Number.isFinite(ratio)) return null;
    const bps = ratio * 10_000;
    return Number.isFinite(bps) ? bps : null;
  };

  const rawImpactVsBestBps = rawAdverseBps(vwap, bestPrice);
  const rawCostVsMidBps = rawAdverseBps(vwap, effectiveMid);
  const rawCostVsMarkBps = rawAdverseBps(vwap, validMarkInput);

  const impactVsBestBps =
    rawImpactVsBestBps !== null ? roundTo(rawImpactVsBestBps, 2) : null;
  const costVsMidBps =
    rawCostVsMidBps !== null ? roundTo(rawCostVsMidBps, 2) : null;
  const costVsMarkBps =
    rawCostVsMarkBps !== null ? roundTo(rawCostVsMarkBps, 2) : null;

  // M3: Four-component execution cost attribution (computed ONLY when book
  // state and required inputs are valid; never fabricates 0 when unavailable).
  const halfSpreadBps = (() => {
    if (
      resolvedIntegrity !== "NORMAL" ||
      filledBase <= 0 ||
      effectiveMid === null ||
      bestPrice === null ||
      vwap === null
    ) {
      return null;
    }
    const diff =
      side === "long" ? effectiveMid - bestPrice : bestPrice - effectiveMid;
    if (!Number.isFinite(diff) || diff < 0) return null;
    const ratio = diff / effectiveMid;
    if (!Number.isFinite(ratio)) return null;
    const bps = ratio * 10_000;
    return Number.isFinite(bps) ? roundTo(bps, 2) : null;
  })();

  const bookWalkImpactBps = (() => {
    if (
      resolvedIntegrity !== "NORMAL" ||
      filledBase <= 0 ||
      effectiveMid === null ||
      bestPrice === null ||
      vwap === null
    ) {
      return null;
    }
    if (levelsConsumed === 1) {
      return 0;
    }
    const diff = side === "long" ? bestPrice - vwap : vwap - bestPrice;
    if (!Number.isFinite(diff)) return null;
    const ratio = diff / effectiveMid;
    if (!Number.isFinite(ratio)) return null;
    const bps = ratio * 10_000;
    return Number.isFinite(bps) ? roundTo(bps, 2) : null;
  })();

  const markVsMidBasisBps = (() => {
    if (
      resolvedIntegrity !== "NORMAL" ||
      rawCostVsMarkBps === null ||
      rawCostVsMidBps === null ||
      costVsMarkBps === null ||
      costVsMidBps === null
    ) {
      return null;
    }
    const rawDiff = rawCostVsMarkBps - rawCostVsMidBps;
    return Number.isFinite(rawDiff) ? roundTo(rawDiff, 2) : null;
  })();

  const refMidNotional =
    effectiveMid !== null && filledBase > 0 ? filledBase * effectiveMid : null;
  const rawCostVsMidUsd =
    refMidNotional !== null && Number.isFinite(refMidNotional)
      ? side === "long"
        ? refMidNotional - filledUsd
        : filledUsd - refMidNotional
      : null;
  const validRawCostVsMidUsd =
    rawCostVsMidUsd !== null && Number.isFinite(rawCostVsMidUsd)
      ? rawCostVsMidUsd
      : null;
  const costVsMidUsd =
    validRawCostVsMidUsd !== null ? roundTo(validRawCostVsMidUsd, 2) : null;

  const refMarkNotional =
    validMarkInput !== null && filledBase > 0
      ? filledBase * validMarkInput
      : null;
  const costVsMarkUsd =
    refMarkNotional !== null && Number.isFinite(refMarkNotional)
      ? roundTo(
          side === "long"
            ? refMarkNotional - filledUsd
            : filledUsd - refMarkNotional,
          2,
        )
      : null;

  const rawTakerFeeUsd =
    validTakerFeeRate !== null ? filledUsd * validTakerFeeRate : null;
  const validRawTakerFeeUsd =
    rawTakerFeeUsd !== null && Number.isFinite(rawTakerFeeUsd)
      ? rawTakerFeeUsd
      : null;
  const takerFeeUsd =
    validRawTakerFeeUsd !== null ? roundTo(validRawTakerFeeUsd, 2) : null;
  const totalFrictionBps =
    costVsMidBps !== null && takerFeeBps !== null
      ? roundTo(costVsMidBps + takerFeeBps, 2)
      : null;
  const totalFrictionUsd =
    costVsMidUsd !== null && takerFeeUsd !== null
      ? roundTo(costVsMidUsd + takerFeeUsd, 2)
      : null;
  const rawTotalFrictionUsd =
    validRawCostVsMidUsd !== null && validRawTakerFeeUsd !== null
      ? validRawCostVsMidUsd + validRawTakerFeeUsd
      : null;

  // M-9: Exact mid-denominated effective total exit friction in bps computed
  // from unrounded USD friction so small notionals never suffer cent-rounding collapse.
  // Never substitute 0 when filledBase <= 0, midPrice is unavailable/invalid,
  // book integrity is not NORMAL, friction is unavailable, or arithmetic overflows.
  const effectiveTotalFrictionBpsVsMid = (() => {
    if (
      resolvedIntegrity !== "NORMAL" ||
      filledBase <= 0 ||
      effectiveMid === null ||
      refMidNotional === null ||
      !Number.isFinite(refMidNotional) ||
      refMidNotional <= 0 ||
      rawTotalFrictionUsd === null ||
      !Number.isFinite(rawTotalFrictionUsd)
    ) {
      return null;
    }
    const rawRatio = rawTotalFrictionUsd / refMidNotional;
    if (!Number.isFinite(rawRatio)) return null;
    return roundTo(rawRatio * 10_000, 2);
  })();

  const unfilledNotionalAtMark =
    unfilledBase === 0
      ? 0
      : validMarkInput !== null
        ? roundTo(unfilledBase * validMarkInput, 2)
        : null;

  return {
    target_base_size: roundBaseMetric(validTarget),
    filled_base_size: roundBaseMetric(reportedFilledBase),
    unfilled_base_size: roundBaseMetric(unfilledBase),
    coverage_pct: coveragePct,
    unfilled_share_pct: unfilledSharePct,
    coverage_status: coverageStatus,
    coverage_trust_status: coverageTrustStatus,
    measurement_reason: measurementReason,
    sanitized_subset_covers_position: sanitizedSubsetSufficient,
    is_partial_fill: isPartialFill,
    cost_basis_scope: costBasisScope,
    book_integrity_status: resolvedIntegrity,
    discarded_invalid_levels_count: book.discardedInvalidCount,
    discarded_levels_detected: book.discardsDetected,
    duplicate_overflow_detected: book.overflowDetected,
    sufficient_visible_depth: authoritativeSufficient,
    vwap_close_price: vwap !== null ? roundBaseMetric(vwap) : null,
    best_level_price: roundedBestLevel,
    worst_filled_price: worstPrice !== null ? roundBaseMetric(worstPrice) : null,
    levels_consumed: levelsConsumed,
    estimated_close_notional_usd: roundTo(filledUsd, 2),
    unfilled_notional_usd_at_mark: unfilledNotionalAtMark,
    price_impact_vs_best_bps: impactVsBestBps,
    half_spread_bps: halfSpreadBps,
    book_walk_impact_bps: bookWalkImpactBps,
    close_cost_vs_mid_bps: costVsMidBps,
    close_cost_vs_mid_usd: costVsMidUsd,
    close_cost_vs_mark_bps: costVsMarkBps,
    close_cost_vs_mark_usd: costVsMarkUsd,
    mark_vs_mid_basis_bps: markVsMidBasisBps,
    estimated_taker_fee_bps: takerFeeBps,
    estimated_taker_fee_usd: takerFeeUsd,
    total_estimated_exit_friction_bps: totalFrictionBps,
    effective_total_exit_friction_bps_vs_mid: effectiveTotalFrictionBpsVsMid,
    total_estimated_exit_friction_usd: totalFrictionUsd,
  };
}

function computeDepthLadderFromNormalized(params: {
  side: "long" | "short";
  book: NormalizedSideBook;
  midPrice: number | null;
  targetBaseSize: number;
}): DepthBandMetric[] {
  const { side, book, midPrice, targetBaseSize } = params;
  const normalized = book.levels;
  const hasValidTarget =
    Number.isFinite(targetBaseSize) && targetBaseSize > 0;
  const validTarget = hasValidTarget ? targetBaseSize : 0;
  const eps = baseCoverageEpsilon(validTarget);
  const validMid =
    midPrice !== null && Number.isFinite(midPrice) && midPrice > 0
      ? midPrice
      : null;

  const allBands: Array<{ label: string; maxBps: number | null }> = [
    { label: "Within 10 bps of mid", maxBps: 10 },
    { label: "Within 25 bps of mid", maxBps: 25 },
    { label: "Within 50 bps of mid", maxBps: 50 },
    { label: "Within 100 bps of mid", maxBps: 100 },
    { label: "Within 250 bps of mid", maxBps: 250 },
    { label: "Full Visible Closing Book", maxBps: null },
  ];
  const bands =
    validMid !== null ? allBands : allBands.filter((b) => b.maxBps === null);

  return bands.map(({ label, maxBps }) => {
    let base = 0;
    let usd = 0;
    let baseOverflowed = false;
    let usdOverflowed = false;
    let count = 0;
    for (const [price, size] of normalized) {
      let include = false;
      if (maxBps === null) {
        include = true;
      } else if (validMid !== null) {
        const diff = side === "long" ? validMid - price : price - validMid;
        const distBps = Number.isFinite(diff)
          ? (diff / validMid) * 10_000
          : Number.POSITIVE_INFINITY;
        if (Number.isFinite(distBps) && distBps <= maxBps) {
          include = true;
        }
      }
      if (!include) continue;

      if (!baseOverflowed) {
        const nextBase = base + size;
        if (!Number.isFinite(nextBase)) {
          baseOverflowed = true;
        } else {
          base = nextBase;
        }
      }
      if (!usdOverflowed) {
        const levelUsd = price * size;
        const nextUsd = usd + levelUsd;
        if (!Number.isFinite(levelUsd) || !Number.isFinite(nextUsd)) {
          usdOverflowed = true;
        } else {
          usd = nextUsd;
        }
      }
      count += 1;
    }
    // Invalid/overflowed target or base accumulation overflow -> unavailable (`null`),
    // never measured zero or 100%.
    const coversPct: number | null =
      !hasValidTarget || baseOverflowed
        ? null
        : base <= 0
          ? 0
          : base >= validTarget - eps
            ? 100
            : computePartialCoveragePct(base, validTarget);
    return {
      band_label: label,
      max_bps_from_mid: maxBps,
      base_size: baseOverflowed ? null : roundDepthBase(base),
      notional_usd: usdOverflowed ? null : roundTo(usd, 2),
      levels_count: count,
      covers_position_pct: coversPct,
      is_sanitized_subset: book.discardsDetected || book.overflowDetected,
    };
  });
}

interface UniformTickGridResult {
  status: PerpsUniformTickGridStatus;
  detected: boolean | null;
  share_pct: number | null;
  largest_run_levels: number | null;
}

/**
 * Detects observable contiguous runs of >= 5 consecutive 1-tick price levels
 * with uniform lot size (within 1e-6 relative tolerance of each run's original
 * anchor size) on already-normalized, deduplicated, strictly monotonic levels.
 *
 * - Sums ALL level sizes inside every qualifying run (`runLen >= 5`).
 * - Uses scale-safe relative + ULP tick tolerance (`max(1e-9 * tickSize, 64 * EPSILON * pMax)`),
 *   failing closed (`UNAVAILABLE_PRECISION`) when `tau >= 0.25 * tickSize`.
 * - Returns `null` metrics whenever `tickSize` is missing/invalid, precision is
 *   insufficient, or cumulative base arithmetic overflows.
 */
function detectUniformTickGrid(
  levels: readonly PhoenixOrderbookLevel[],
  tickSize: number | null | undefined,
  totalBaseAccum: number,
  totalBaseOverflowed: boolean,
): UniformTickGridResult {
  if (totalBaseOverflowed) {
    return {
      status: "UNAVAILABLE_NUMERIC_OVERFLOW",
      detected: null,
      share_pct: null,
      largest_run_levels: null,
    };
  }
  if (
    typeof tickSize !== "number" ||
    !Number.isFinite(tickSize) ||
    tickSize <= 0
  ) {
    return {
      status: "UNAVAILABLE_MISSING_TICK_SIZE",
      detected: null,
      share_pct: null,
      largest_run_levels: null,
    };
  }
  if (levels.length === 0 || !Number.isFinite(totalBaseAccum) || totalBaseAccum <= 0) {
    return {
      status: "EVALUATED",
      detected: false,
      share_pct: 0,
      largest_run_levels: 0,
    };
  }

  let anchorSize = levels[0]![1];
  let runLen = 1;
  let runBase = anchorSize;
  let qualifyingBase = 0;
  let largestRun = 0;

  const commitRun = (): boolean => {
    if (runLen >= 5) {
      const nextQualifying = qualifyingBase + runBase;
      if (!Number.isFinite(nextQualifying)) {
        return false;
      }
      qualifyingBase = nextQualifying;
      if (runLen > largestRun) {
        largestRun = runLen;
      }
    }
    return true;
  };

  for (let i = 1; i < levels.length; i += 1) {
    const pPrev = levels[i - 1]![0];
    const pCurr = levels[i]![0];
    const sCurr = levels[i]![1];

    const dp = Math.abs(pCurr - pPrev);
    const pMax = Math.max(pPrev, pCurr);
    const tau = Math.max(1e-9 * tickSize, 64 * Number.EPSILON * pMax);

    if (
      !Number.isFinite(dp) ||
      !Number.isFinite(tau) ||
      tau >= 0.25 * tickSize
    ) {
      return {
        status: "UNAVAILABLE_PRECISION",
        detected: null,
        share_pct: null,
        largest_run_levels: null,
      };
    }

    const isOneTick = Math.abs(dp - tickSize) <= tau;
    const sizeTol = 1e-6 * Math.max(sCurr, anchorSize);
    const isUniformSize =
      Number.isFinite(sizeTol) && Math.abs(sCurr - anchorSize) <= sizeTol;

    if (isOneTick && isUniformSize) {
      const nextRunBase = runBase + sCurr;
      if (!Number.isFinite(nextRunBase)) {
        return {
          status: "UNAVAILABLE_NUMERIC_OVERFLOW",
          detected: null,
          share_pct: null,
          largest_run_levels: null,
        };
      }
      runBase = nextRunBase;
      runLen += 1;
    } else {
      if (!commitRun()) {
        return {
          status: "UNAVAILABLE_NUMERIC_OVERFLOW",
          detected: null,
          share_pct: null,
          largest_run_levels: null,
        };
      }
      anchorSize = sCurr;
      runLen = 1;
      runBase = sCurr;
    }
  }

  if (!commitRun()) {
    return {
      status: "UNAVAILABLE_NUMERIC_OVERFLOW",
      detected: null,
      share_pct: null,
      largest_run_levels: null,
    };
  }

  const rawRatio = qualifyingBase / totalBaseAccum;
  if (!Number.isFinite(rawRatio)) {
    return {
      status: "UNAVAILABLE_NUMERIC_OVERFLOW",
      detected: null,
      share_pct: null,
      largest_run_levels: null,
    };
  }
  const sharePct = roundTo(rawRatio * 100, 1);
  if (sharePct === null) {
    return {
      status: "UNAVAILABLE_NUMERIC_OVERFLOW",
      detected: null,
      share_pct: null,
      largest_run_levels: null,
    };
  }

  return {
    status: "EVALUATED",
    detected: rawRatio >= 0.25,
    share_pct: sharePct,
    largest_run_levels: largestRun,
  };
}

function computeConcentrationFromNormalized(params: {
  side: "long" | "short";
  book: NormalizedSideBook;
  targetBaseSize: number;
  tickSize?: number | null;
}): OrderbookConcentrationMetrics {
  const { side, book, targetBaseSize, tickSize } = params;
  const closingSide = side === "long" ? "bids" : "asks";
  const normalized = book.levels;
  const hasValidTarget =
    Number.isFinite(targetBaseSize) && targetBaseSize > 0;
  const validTarget = hasValidTarget ? targetBaseSize : 0;

  let totalBaseAccum = 0;
  let totalBaseOverflowed = false;
  const levelUsd: number[] = [];
  let levelUsdOverflowed = false;
  let totalUsdAccum = 0;
  let totalUsdOverflowed = false;

  for (const [price, size] of normalized) {
    if (!totalBaseOverflowed) {
      const nextBase = totalBaseAccum + size;
      if (!Number.isFinite(nextBase)) {
        totalBaseOverflowed = true;
      } else {
        totalBaseAccum = nextBase;
      }
    }
    const prodUsd = price * size;
    if (!Number.isFinite(prodUsd)) {
      levelUsdOverflowed = true;
      totalUsdOverflowed = true;
    } else {
      levelUsd.push(prodUsd);
      if (!totalUsdOverflowed) {
        const nextUsd = totalUsdAccum + prodUsd;
        if (!Number.isFinite(nextUsd)) {
          totalUsdOverflowed = true;
        } else {
          totalUsdAccum = nextUsd;
        }
      }
    }
  }

  const totalBase: number | null = totalBaseOverflowed
    ? null
    : roundBaseMetric(totalBaseAccum);
  const totalUsd: number | null =
    levelUsdOverflowed || totalUsdOverflowed ? null : roundTo(totalUsdAccum, 2);

  const sortedByUsd = levelUsdOverflowed
    ? []
    : [...levelUsd].sort((a, b) => b - a);

  const sumTopK = (k: number): number | null => {
    if (levelUsdOverflowed) return null;
    if (sortedByUsd.length === 0) return 0;
    let sum = 0;
    const limit = Math.min(k, sortedByUsd.length);
    for (let i = 0; i < limit; i += 1) {
      const next = sum + sortedByUsd[i]!;
      if (!Number.isFinite(next)) return null;
      sum = next;
    }
    return roundTo(sum, 2);
  };

  const top1 = sumTopK(1);
  const top3 = sumTopK(3);
  const top5 = sumTopK(5);

  const computeSharePct = (topVal: number | null): number | null => {
    if (normalized.length === 0) return 0;
    if (totalUsd === null || totalUsd <= 0 || topVal === null) return null;
    const rawPct = (topVal / totalUsd) * 100;
    return Number.isFinite(rawPct) ? roundTo(rawPct, 1) : null;
  };

  const top1Pct = computeSharePct(top1);
  const top3Pct = computeSharePct(top3);
  const top5Pct = computeSharePct(top5);

  const eps = baseCoverageEpsilon(validTarget);
  // Only evaluate target-based insufficiency when targetBaseSize is valid; an
  // invalid/overflowed target must never misclassify a healthy book as THIN_BOOK.
  const insufficientDepth =
    hasValidTarget &&
    !totalBaseOverflowed &&
    (totalBaseAccum <= 0 || totalBaseAccum < validTarget - eps);

  const posShare =
    hasValidTarget && !totalBaseOverflowed && totalBaseAccum > 0
      ? roundTo((validTarget / totalBaseAccum) * 100, 2)
      : null;

  const closingSideCorrupted = book.discardsDetected || book.overflowDetected;
  const sanitizedSuffix = closingSideCorrupted
    ? ` (Computed over sanitized subset only — ${fmtCountOpt(book.discardedInvalidCount)} corrupted/invalid ${closingSide} level(s) were discarded.)`
    : "";
  const targetUnavailableSuffix = !hasValidTarget
    ? " (Position coverage comparison unavailable: requested target base size is invalid or overflowed.)"
    : "";

  const uniformGrid = detectUniformTickGrid(
    normalized,
    tickSize,
    totalBaseAccum,
    totalBaseOverflowed,
  );
  const uniformGridSuffix =
    uniformGrid.detected === true
      ? ` Uniform 1-tick price-level grid detected (${uniformGrid.share_pct}% of visible closing base depth across qualifying uniform-size runs; largest run: ${uniformGrid.largest_run_levels} consecutive 1-tick levels). Constant-density consecutive tick levels are consistent with automated grid or curve quoting where liquidity across many price levels can shift or withdraw simultaneously. Public REST L2 data cannot establish liquidity source attribution or independent maker identities; low Top-3 price-level share does not imply counterparty diversification.`
      : "";

  let classification: OrderbookConcentrationMetrics["classification"];
  let rationale: string;

  if (normalized.length === 0 || insufficientDepth) {
    classification = "THIN_BOOK";
    rationale =
      normalized.length === 0
        ? `Visible ${closingSide} book contains 0 aggregated level(s) (0 base units / $0).${sanitizedSuffix}${targetUnavailableSuffix}`
        : `Visible ${closingSide} book contains ${normalized.length} aggregated level(s) (${fmtBaseOpt(totalBase)} base units / ${fmtUsdOpt(totalUsd)}), which is insufficient to cover the requested ${fmtBaseOpt(roundBaseMetric(validTarget))} base-unit position.${sanitizedSuffix}${uniformGridSuffix}`;
  } else if (
    top1Pct === null ||
    top3Pct === null ||
    totalUsd === null ||
    totalBase === null
  ) {
    classification = "UNAVAILABLE_NUMERIC_OVERFLOW";
    rationale = `Concentration measurement unavailable: visible ${closingSide} book spans ${normalized.length} level(s), but cumulative base/USD depth or top-level share arithmetic overflowed finite numeric bounds (not a measured high-concentration breach).${sanitizedSuffix}${targetUnavailableSuffix}`;
  } else if (top1Pct >= 35 || top3Pct >= 65) {
    classification = "HIGH_TOP_LEVEL_CONCENTRATION";
    rationale = `Top 3 price levels account for ${top3Pct}% of total visible ${closingSide} depth (largest single level: ${top1Pct}%). If resting liquidity at these top price levels pulls or reprices, available exit depth could shrink sharply. Public REST L2 data measures price-level dispersion and does not identify independent makers.${sanitizedSuffix}${targetUnavailableSuffix}${uniformGridSuffix}`;
  } else if (top3Pct >= 40) {
    classification = "MODERATE_CONCENTRATION";
    rationale = `Top 3 price levels represent ${top3Pct}% of visible ${closingSide} depth across ${normalized.length} levels — moderate price-level concentration across key resting price tiers. Public REST L2 data does not identify independent makers.${sanitizedSuffix}${targetUnavailableSuffix}${uniformGridSuffix}`;
  } else {
    classification = "DISPERSED_BOOK";
    rationale = `Visible ${closingSide} liquidity is dispersed across ${normalized.length} price levels (top 3 levels hold ${top3Pct}% of visible depth). Public REST L2 data measures price-level dispersion and does not reveal the number of independent liquidity providers.${sanitizedSuffix}${targetUnavailableSuffix}${uniformGridSuffix}`;
  }

  return {
    closing_side: closingSide,
    visible_levels_count: normalized.length,
    total_visible_closing_base: totalBase,
    total_visible_closing_depth_usd: totalUsd,
    top_1_level_usd: top1,
    top_1_level_share_pct: top1Pct,
    top_3_levels_usd: top3,
    top_3_levels_share_pct: top3Pct,
    top_5_levels_usd: top5,
    top_5_levels_share_pct: top5Pct,
    position_share_of_visible_book_pct: posShare,
    is_sanitized_subset: closingSideCorrupted,
    uniform_tick_grid_status: uniformGrid.status,
    uniform_tick_grid_detected: uniformGrid.detected,
    uniform_tick_grid_share_pct: uniformGrid.share_pct,
    largest_uniform_run_levels: uniformGrid.largest_run_levels,
    classification,
    rationale,
  };
}

const OI_CAP_SCOPE_NOTE =
  "Phoenix's openInterestCapBaseLots is an exchange-wide open-interest ceiling shared across all traders in the market combined — being at or below this cap does not represent individual opening capacity or guarantee that a position can be opened.";

const TIER_BOUNDARY_NOTE =
  "Illustrative single-position leverage-tier selection using inclusive baseLots <= maxSizeBaseLots (exact on-chain < vs <= boundary behavior is undisclosed in public REST docs). Leverage tiers are market-specific and can change; public metadata cannot observe other traders' OI, resting risk-increasing orders, or cross-margin positions.";

function evaluateMarketLimitsAndTier(params: {
  notionalUsd: number;
  validMarkPrice: number | null;
  rawRequestedLeverage: number | null;
  riskParameters: PerpsMarketSnapshot["risk_parameters"];
}): PerpsMarketLimitsAssessment {
  const { notionalUsd, validMarkPrice, rawRequestedLeverage, riskParameters } =
    params;

  const rawDecimals = riskParameters.base_lots_decimals;
  const validBaseLotsDecimals =
    typeof rawDecimals === "number" &&
    Number.isInteger(rawDecimals) &&
    Math.abs(rawDecimals) <= MAX_BASE_LOTS_DECIMALS_ABS
      ? rawDecimals
      : null;

  // Exact BigInt rational ceiling with zero ULP snapping heuristics
  const requestedBaseLots =
    validMarkPrice !== null && validBaseLotsDecimals !== null
      ? computeExactBaseLotsFromNotional(
          notionalUsd,
          validMarkPrice,
          validBaseLotsDecimals,
        )
      : null;
  const requestedBaseUnitsFromLots =
    requestedBaseLots !== null && validBaseLotsDecimals !== null
      ? convertLotsToBaseUnits(requestedBaseLots, validBaseLotsDecimals)
      : null;

  // Independent market-wide OI cap validation & comparison
  const rawOiCap = riskParameters.open_interest_cap_base_lots;
  const upstreamCapStatus = riskParameters.open_interest_cap_status;
  const parsedOiCap =
    rawOiCap === null && upstreamCapStatus === "INVALID_OR_UNSAFE"
      ? { cap: null, status: "INVALID_OR_UNSAFE" as PerpsOpenInterestCapStatus }
      : parseOpenInterestCapBaseLots(rawOiCap);

  const oiCapBaseUnits =
    parsedOiCap.cap !== null && validBaseLotsDecimals !== null
      ? convertLotsToBaseUnits(parsedOiCap.cap, validBaseLotsDecimals)
      : null;
  const oiCapUsdAtMark =
    oiCapBaseUnits !== null && validMarkPrice !== null
      ? roundTo(oiCapBaseUnits * validMarkPrice, 2)
      : null;

  let exceedsMarketOiCap: boolean | null;
  let positionPctOfMarketOiCap: number | null;
  if (requestedBaseLots === null || parsedOiCap.cap === null) {
    exceedsMarketOiCap = null;
    positionPctOfMarketOiCap = null;
  } else if (parsedOiCap.cap === 0) {
    exceedsMarketOiCap = requestedBaseLots > 0;
    positionPctOfMarketOiCap = null;
  } else {
    exceedsMarketOiCap = requestedBaseLots > parsedOiCap.cap;
    positionPctOfMarketOiCap = roundTo(
      (requestedBaseLots / parsedOiCap.cap) * 100,
      2,
    );
  }

  // Maintenance factor validation for active-tier MMR calculation
  const rawMaintBps = riskParameters.maintenance_factor_bps;
  const validMaintBps =
    typeof rawMaintBps === "number" &&
    Number.isFinite(rawMaintBps) &&
    rawMaintBps >= 0 &&
    rawMaintBps <= 10_000
      ? rawMaintBps
      : null;

  const computeTierMmrPct = (maxLev: number): number | null => {
    if (!Number.isFinite(maxLev) || maxLev <= 0 || validMaintBps === null) {
      return null;
    }
    const rawImrPct = (1 / maxLev) * 100;
    if (!Number.isFinite(rawImrPct)) return null;
    return safeRoundFinite(rawImrPct * (validMaintBps / 10_000), 4);
  };

  let tierSelectionStatus: PerpsTierSelectionStatus;
  let exceedsAllLeverageTiers: boolean | null = null;
  let activeTierIndex: number | null = null;
  let activeTierMaxSizeBaseLots: number | null = null;
  let activeTierMaxLeverage: number | null = null;
  let activeTierMmrPct: number | null = null;
  let highestPublishedTierMaxSizeBaseLots: number | null = null;
  let highestPublishedTierMaxLeverage: number | null = null;
  let leverageTiersCount = 0;

  const rawTiers = riskParameters.leverage_tiers;
  if (rawTiers === undefined) {
    // Legacy/minimal pre-M1-C snapshot without leverage_tiers: preserve M1-A/M1-B fallback
    tierSelectionStatus = "LEGACY_SINGLE_TIER_FALLBACK";
    activeTierMaxLeverage =
      typeof riskParameters.max_leverage === "number" &&
      Number.isFinite(riskParameters.max_leverage) &&
      riskParameters.max_leverage > 0
        ? riskParameters.max_leverage
        : null;
    activeTierMmrPct =
      riskParameters.implied_single_position_mmr_pct !== null &&
      Number.isFinite(riskParameters.implied_single_position_mmr_pct) &&
      riskParameters.implied_single_position_mmr_pct >= 0
        ? riskParameters.implied_single_position_mmr_pct
        : null;
  } else if (!Array.isArray(rawTiers)) {
    tierSelectionStatus = "UNAVAILABLE_INVALID_METADATA";
  } else if (rawTiers.length === 0) {
    // Explicitly empty tier array must fail closed (never fall back to Tier-0 max_leverage)
    tierSelectionStatus = "UNAVAILABLE_MISSING_METADATA";
  } else {
    leverageTiersCount = rawTiers.length;
    let hasInvalidTier = false;
    const validTiers: PerpsLeverageTier[] = [];
    for (const tier of rawTiers) {
      if (
        !tier ||
        typeof tier.max_leverage !== "number" ||
        !Number.isFinite(tier.max_leverage) ||
        tier.max_leverage <= 0 ||
        typeof tier.max_size_base_lots !== "number" ||
        !Number.isSafeInteger(tier.max_size_base_lots) ||
        tier.max_size_base_lots < 0
      ) {
        hasInvalidTier = true;
        break;
      }
      validTiers.push({
        max_leverage: tier.max_leverage,
        max_size_base_lots: tier.max_size_base_lots,
      });
    }

    if (hasInvalidTier) {
      tierSelectionStatus = "UNAVAILABLE_INVALID_METADATA";
    } else {
      // Sort ascending by max_size_base_lots and check for duplicate boundaries
      validTiers.sort((a, b) => a.max_size_base_lots - b.max_size_base_lots);
      const dedupedTiers: PerpsLeverageTier[] = [];
      let hasConflictingDuplicate = false;
      for (const tier of validTiers) {
        const prev = dedupedTiers[dedupedTiers.length - 1];
        if (prev && prev.max_size_base_lots === tier.max_size_base_lots) {
          if (prev.max_leverage !== tier.max_leverage) {
            hasConflictingDuplicate = true;
            break;
          }
          // Identical duplicate boundary -> deduplicate cleanly
          continue;
        }
        dedupedTiers.push(tier);
      }

      if (hasConflictingDuplicate || dedupedTiers.length === 0) {
        tierSelectionStatus = "UNAVAILABLE_INVALID_METADATA";
      } else {
        leverageTiersCount = dedupedTiers.length;
        const highestTier = dedupedTiers[dedupedTiers.length - 1]!;
        highestPublishedTierMaxSizeBaseLots = highestTier.max_size_base_lots;
        highestPublishedTierMaxLeverage = highestTier.max_leverage;

        if (requestedBaseLots === null) {
          // Cannot verify applicable tier without exact base lots (never guess Tier 0)
          tierSelectionStatus = "UNAVAILABLE_MISSING_METADATA";
        } else {
          // Safeguard: positive position can NEVER match a zero-size tier (`max_size_base_lots > 0`)
          const matchedIdx = dedupedTiers.findIndex(
            (t) =>
              requestedBaseLots > 0 &&
              t.max_size_base_lots > 0 &&
              requestedBaseLots <= t.max_size_base_lots,
          );
          if (matchedIdx >= 0) {
            const matched = dedupedTiers[matchedIdx]!;
            tierSelectionStatus = "MATCHED_TIER";
            exceedsAllLeverageTiers = false;
            activeTierIndex = matchedIdx;
            activeTierMaxSizeBaseLots = matched.max_size_base_lots;
            activeTierMaxLeverage = matched.max_leverage;
            activeTierMmrPct = computeTierMmrPct(matched.max_leverage);
          } else {
            // Position exceeds EVERY published tier boundary: fail closed, do NOT inherit final tier leverage/MMR
            tierSelectionStatus = "ABOVE_ALL_PUBLISHED_TIERS";
            exceedsAllLeverageTiers = true;
          }
        }
      }
    }
  }

  const leverageExceedsMarketMax =
    activeTierMaxLeverage !== null &&
    rawRequestedLeverage !== null &&
    Number.isFinite(rawRequestedLeverage) &&
    rawRequestedLeverage > 0
      ? rawRequestedLeverage > activeTierMaxLeverage
      : null;

  return {
    base_lots_decimals: validBaseLotsDecimals,
    requested_base_lots: requestedBaseLots,
    requested_base_units_from_lots: requestedBaseUnitsFromLots,
    open_interest_cap_base_lots: parsedOiCap.cap,
    open_interest_cap_status: parsedOiCap.status,
    open_interest_cap_base_units: oiCapBaseUnits,
    open_interest_cap_usd_at_mark: oiCapUsdAtMark,
    exceeds_market_oi_cap: exceedsMarketOiCap,
    position_pct_of_market_oi_cap: positionPctOfMarketOiCap,
    leverage_tiers_count: leverageTiersCount,
    tier_selection_status: tierSelectionStatus,
    exceeds_all_leverage_tiers: exceedsAllLeverageTiers,
    active_tier_index: activeTierIndex,
    active_tier_max_size_base_lots: activeTierMaxSizeBaseLots,
    active_tier_max_leverage: activeTierMaxLeverage,
    active_tier_mmr_pct: activeTierMmrPct,
    highest_published_tier_max_size_base_lots:
      highestPublishedTierMaxSizeBaseLots,
    highest_published_tier_max_leverage: highestPublishedTierMaxLeverage,
    leverage_exceeds_market_max: leverageExceedsMarketMax,
    tier_boundary_note: TIER_BOUNDARY_NOTE,
    oi_cap_scope_note: OI_CAP_SCOPE_NOTE,
  };
}

const ILLUSTRATIVE_LIQUIDATION_DISCLAIMER =
  "Illustrative single-position isolated approximation only — NOT Phoenix's official cross-margin liquidation price. Assumes zero other positions, zero other maintenance margin, zero risk-increasing resting orders, 100% USDC collateral with no spot-collateral haircuts, zero unsettled funding, and zero closing or forced-liquidation fees (excludes Phoenix's 10 bps liquidation fee). Official Phoenix liquidations depend on unified cross-margin Account Health.";

/**
 * Computes the closed-form illustrative single-position liquidation price (M-1)
 * matching M1-B's locked collateral accounting modes and M1-C's active-tier MMR,
 * including the exact piecewise positive-uPnL branch when `upnl_factor_bps < 10_000`
 * in `explicit_collateral` mode.
 */
function computeIllustrativeSinglePositionLiquidationPrice(params: {
  side: "long" | "short";
  notionalUsd: number;
  validMarkPrice: number | null;
  baseSize: number;
  baseSizeOverflowed: boolean;
  validEntryPrice: number | null;
  collateralInputMode: PerpsCollateralInputMode;
  collateralUsd: number;
  rawCurrentEquity: number | null;
  upnlFactor: number | null;
  upnlFactorInvalid: boolean;
  mmrFraction: number | null;
  baselineMmStatus: BaselineIllustrativeMaintenanceMargin["status"];
  marketLimits: PerpsMarketLimitsAssessment;
}): IllustrativeSinglePositionLiquidationPrice {
  const {
    side,
    notionalUsd,
    validMarkPrice,
    baseSize,
    baseSizeOverflowed,
    validEntryPrice,
    collateralInputMode,
    collateralUsd,
    rawCurrentEquity,
    upnlFactor,
    upnlFactorInvalid,
    mmrFraction,
    baselineMmStatus,
    marketLimits,
  } = params;

  const limitNotes: string[] = [];
  if (marketLimits.exceeds_market_oi_cap === true) {
    limitNotes.push(
      "Note: hypothetical position exceeds Phoenix's market-wide open-interest cap and cannot be opened as a single position.",
    );
  }
  if (marketLimits.leverage_exceeds_market_max === true) {
    limitNotes.push(
      `Note: requested/implied leverage exceeds Phoenix's active tier maximum (${marketLimits.active_tier_max_leverage}x).`,
    );
  }
  const limitSuffix = limitNotes.length > 0 ? ` ${limitNotes.join(" ")}` : "";

  const makeResult = (
    status: PerpsIllustrativeLiquidationPriceStatus,
    price: number | null,
    distancePct: number | null,
    methodologyNote: string,
  ): IllustrativeSinglePositionLiquidationPrice => ({
    single_position_illustrative_only: true,
    status,
    price,
    distance_from_mark_pct: distancePct,
    collateral_input_mode: collateralInputMode,
    active_tier_mmr_pct: marketLimits.active_tier_mmr_pct,
    methodology_note: methodologyNote,
    disclaimer: ILLUSTRATIVE_LIQUIDATION_DISCLAIMER,
  });

  if (
    validMarkPrice === null ||
    baseSizeOverflowed ||
    !Number.isFinite(baseSize) ||
    baseSize <= 0
  ) {
    return makeResult(
      "UNAVAILABLE",
      null,
      null,
      "Illustrative liquidation price unavailable: valid positive mark price and requested base position size are required.",
    );
  }

  if (
    collateralInputMode === "explicit_collateral" &&
    (validEntryPrice === null ||
      !Number.isFinite(validEntryPrice) ||
      validEntryPrice <= 0 ||
      upnlFactorInvalid ||
      upnlFactor === null ||
      !Number.isFinite(upnlFactor))
  ) {
    return makeResult(
      "UNAVAILABLE",
      null,
      null,
      "Illustrative liquidation price unavailable: explicit collateral mode requires a valid positive entry price and valid market upnl_factor_bps in [0, 10000].",
    );
  }

  if (rawCurrentEquity === null || !Number.isFinite(rawCurrentEquity)) {
    return makeResult(
      "UNAVAILABLE",
      null,
      null,
      "Illustrative liquidation price unavailable: current estimated equity is unavailable or non-finite.",
    );
  }

  if (
    marketLimits.tier_selection_status === "ABOVE_ALL_PUBLISHED_TIERS" ||
    mmrFraction === null ||
    !Number.isFinite(mmrFraction) ||
    mmrFraction < 0
  ) {
    return makeResult(
      "UNAVAILABLE",
      null,
      null,
      marketLimits.tier_selection_status === "ABOVE_ALL_PUBLISHED_TIERS"
        ? "Illustrative liquidation price unavailable: position exceeds all published Phoenix leverage-tier boundaries; active-tier maintenance margin is not extrapolated."
        : "Illustrative liquidation price unavailable: active-tier maintenance margin rate is unavailable or invalid.",
    );
  }

  if (side === "long" && mmrFraction >= 1) {
    return makeResult(
      "UNAVAILABLE",
      null,
      null,
      "Illustrative liquidation price unavailable: Long liquidation equation requires active-tier MMR strictly below 100%.",
    );
  }

  const rawBaselineMm = notionalUsd * mmrFraction;
  if (!Number.isFinite(rawBaselineMm)) {
    return makeResult(
      "UNAVAILABLE",
      null,
      null,
      "Illustrative liquidation price unavailable: baseline maintenance-margin arithmetic overflowed finite bounds.",
    );
  }

  if (
    baselineMmStatus === "BELOW_ILLUSTRATIVE_MM" ||
    rawCurrentEquity <= rawBaselineMm
  ) {
    return makeResult(
      "ALREADY_BELOW_ILLUSTRATIVE_MM",
      null,
      null,
      `Illustrative current equity at current mark (t=0) is already at or below the illustrative single-position maintenance margin (${marketLimits.active_tier_mmr_pct}% active-tier MMR).${limitSuffix}`,
    );
  }

  let rawLiqPrice: number;
  let branchNote: string;

  if (
    collateralInputMode === "leverage" ||
    collateralInputMode === "default_1x"
  ) {
    const equityPerBase = rawCurrentEquity / baseSize;
    if (!Number.isFinite(equityPerBase)) {
      return makeResult(
        "UNAVAILABLE",
        null,
        null,
        "Illustrative liquidation price unavailable: equity-per-unit arithmetic overflowed finite bounds.",
      );
    }
    if (side === "long") {
      const denom = 1 - mmrFraction;
      const numer = validMarkPrice - equityPerBase;
      if (!Number.isFinite(numer) || !Number.isFinite(denom) || denom <= 0) {
        return makeResult(
          "UNAVAILABLE",
          null,
          null,
          "Illustrative liquidation price unavailable: arithmetic overflow in Long leverage-mode equation.",
        );
      }
      if (numer <= 0) {
        return makeResult(
          "NO_POSITIVE_LIQUIDATION_PRICE",
          null,
          null,
          `No positive single-position liquidation price: current inferred equity covers the full Long downside to $0 under the ${collateralInputMode} baseline (${marketLimits.active_tier_mmr_pct}% active-tier MMR).${limitSuffix}`,
        );
      }
      rawLiqPrice = numer / denom;
    } else {
      const denom = 1 + mmrFraction;
      const numer = validMarkPrice + equityPerBase;
      if (!Number.isFinite(numer) || !Number.isFinite(denom) || denom <= 0) {
        return makeResult(
          "UNAVAILABLE",
          null,
          null,
          "Illustrative liquidation price unavailable: arithmetic overflow in Short leverage-mode equation.",
        );
      }
      rawLiqPrice = numer / denom;
    }
    branchNote = `Derived under ${collateralInputMode} mode anchored to current mark-to-market equity (${marketLimits.active_tier_mmr_pct}% active-tier MMR).${limitSuffix}`;
  } else {
    // Mode B: explicit_collateral with piecewise positive-uPnL credit factor `f = upnlFactor`
    const entryPrice = validEntryPrice!;
    const f = upnlFactor!;
    const cPerBase = collateralUsd / baseSize;
    const entryMm = mmrFraction * baseSize * entryPrice;
    const bEntry = collateralUsd - entryMm;
    if (
      !Number.isFinite(cPerBase) ||
      !Number.isFinite(entryMm) ||
      !Number.isFinite(bEntry)
    ) {
      return makeResult(
        "UNAVAILABLE",
        null,
        null,
        "Illustrative liquidation price unavailable: explicit-collateral arithmetic overflowed finite bounds.",
      );
    }

    if (bEntry >= 0 || f === 1) {
      // Standard / loss-region branch
      if (side === "long") {
        const denom = 1 - mmrFraction;
        const numer = entryPrice - cPerBase;
        if (!Number.isFinite(numer) || !Number.isFinite(denom) || denom <= 0) {
          return makeResult(
            "UNAVAILABLE",
            null,
            null,
            "Illustrative liquidation price unavailable: arithmetic overflow in Long explicit-collateral equation.",
          );
        }
        if (numer <= 0) {
          return makeResult(
            "NO_POSITIVE_LIQUIDATION_PRICE",
            null,
            null,
            `No positive single-position liquidation price: deposited USDC collateral covers the full Long downside to $0 (${marketLimits.active_tier_mmr_pct}% active-tier MMR).${limitSuffix}`,
          );
        }
        rawLiqPrice = numer / denom;
      } else {
        const denom = 1 + mmrFraction;
        const numer = entryPrice + cPerBase;
        if (!Number.isFinite(numer) || !Number.isFinite(denom) || denom <= 0) {
          return makeResult(
            "UNAVAILABLE",
            null,
            null,
            "Illustrative liquidation price unavailable: arithmetic overflow in Short explicit-collateral equation.",
          );
        }
        rawLiqPrice = numer / denom;
      }
      branchNote = `Derived under explicit_collateral mode (standard/loss-region branch; ${marketLimits.active_tier_mmr_pct}% active-tier MMR).${limitSuffix}`;
    } else {
      // Mandatory piecewise positive-uPnL branch (bEntry < 0 && f < 1 && solvent at t=0)
      if (side === "long") {
        if (f <= mmrFraction) {
          return makeResult(
            "UNAVAILABLE",
            null,
            null,
            "Illustrative liquidation price unavailable: Long positive-uPnL liquidation branch requires positive uPnL credit factor strictly greater than active-tier MMR.",
          );
        }
        const denom = f - mmrFraction;
        const numer = f * entryPrice - cPerBase;
        if (!Number.isFinite(numer) || !Number.isFinite(denom) || denom <= 0) {
          return makeResult(
            "UNAVAILABLE",
            null,
            null,
            "Illustrative liquidation price unavailable: arithmetic overflow in Long positive-uPnL branch.",
          );
        }
        if (numer <= 0) {
          return makeResult(
            "NO_POSITIVE_LIQUIDATION_PRICE",
            null,
            null,
            `No positive single-position liquidation price under explicit_collateral positive-uPnL branch (${marketLimits.active_tier_mmr_pct}% active-tier MMR).${limitSuffix}`,
          );
        }
        rawLiqPrice = numer / denom;
      } else {
        const denom = f + mmrFraction;
        const numer = f * entryPrice + cPerBase;
        if (!Number.isFinite(numer) || !Number.isFinite(denom) || denom <= 0) {
          return makeResult(
            "UNAVAILABLE",
            null,
            null,
            "Illustrative liquidation price unavailable: arithmetic overflow in Short positive-uPnL branch.",
          );
        }
        rawLiqPrice = numer / denom;
      }
      branchNote = `Derived under explicit_collateral mode (positive-uPnL discounted branch with upnl credit factor ${(f * 100).toFixed(2)}%; ${marketLimits.active_tier_mmr_pct}% active-tier MMR).${limitSuffix}`;
    }
  }

  if (!Number.isFinite(rawLiqPrice)) {
    return makeResult(
      "UNAVAILABLE",
      null,
      null,
      "Illustrative liquidation price unavailable: solved price overflowed finite numeric bounds.",
    );
  }
  if (side === "long" && rawLiqPrice <= 0) {
    return makeResult(
      "NO_POSITIVE_LIQUIDATION_PRICE",
      null,
      null,
      `No positive single-position liquidation price: equity covers the full Long downside to $0 (${marketLimits.active_tier_mmr_pct}% active-tier MMR).${limitSuffix}`,
    );
  }
  if (rawLiqPrice <= 0) {
    return makeResult(
      "UNAVAILABLE",
      null,
      null,
      "Illustrative liquidation price unavailable: equation did not yield a valid positive price.",
    );
  }

  // Output-side-of-mark invariant: Long strictly below mark, Short strictly above mark
  const onValidSideOfMark =
    side === "long"
      ? rawLiqPrice < validMarkPrice
      : rawLiqPrice > validMarkPrice;
  if (!onValidSideOfMark) {
    return makeResult(
      "UNAVAILABLE",
      null,
      null,
      "Illustrative liquidation price unavailable: solved price failed strict side-of-mark boundary check.",
    );
  }

  const roundedPrice = roundBaseMetric(rawLiqPrice);
  const rawDistanceRatio =
    Math.abs(rawLiqPrice - validMarkPrice) / validMarkPrice;
  const distancePct = Number.isFinite(rawDistanceRatio)
    ? roundTo(rawDistanceRatio * 100, 2)
    : null;

  const roundedOnValidSide =
    roundedPrice !== null &&
    (side === "long"
      ? roundedPrice < validMarkPrice
      : roundedPrice > validMarkPrice);

  if (
    roundedPrice === null ||
    !Number.isFinite(roundedPrice) ||
    roundedPrice <= 0 ||
    !roundedOnValidSide ||
    distancePct === null ||
    !Number.isFinite(distancePct) ||
    distancePct < 0
  ) {
    return makeResult(
      "UNAVAILABLE",
      null,
      null,
      "Illustrative liquidation price unavailable: rounded price or distance overflowed finite numeric bounds.",
    );
  }

  return makeResult("ESTIMATED", roundedPrice, distancePct, branchNote);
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
  const rawMarkPrice = snapshot.mark_price;
  const markPriceValid = Number.isFinite(rawMarkPrice) && rawMarkPrice > 0;
  const validMarkPrice = markPriceValid ? rawMarkPrice : null;
  const markPriceReason: "OK" | "INVALID_MARK_PRICE" = markPriceValid
    ? "OK"
    : "INVALID_MARK_PRICE";
  const entryAssumedMark = req.entry_price === undefined;
  const validEntryPrice =
    req.entry_price !== undefined ? req.entry_price : validMarkPrice;
  const roundedEntryPrice =
    validEntryPrice !== null ? roundTo(validEntryPrice, 6) : null;
  const rawBaseSize =
    validMarkPrice !== null ? req.notional_usd / validMarkPrice : Number.NaN;
  const baseSizeOverflowed =
    !markPriceValid || !Number.isFinite(rawBaseSize) || rawBaseSize <= 0;
  const baseSize = baseSizeOverflowed ? Number.NaN : rawBaseSize;
  const baseSizeReason:
    | "OK"
    | "TARGET_SIZE_OVERFLOW_OR_UNDERFLOW"
    | "INVALID_MARK_PRICE" = !markPriceValid
    ? "INVALID_MARK_PRICE"
    : baseSizeOverflowed
      ? "TARGET_SIZE_OVERFLOW_OR_UNDERFLOW"
      : "OK";

  // M-5: Validate positive uPnL credit factor (`upnl_factor_bps`) preserving
  // strict distinction between genuinely absent (`undefined`/`null` -> 10,000 bps),
  // valid in `[0, 10_000]`, and present-but-invalid (`null` -> unavailable).
  const rawUpnlBps = snapshot.risk_parameters.upnl_factor_bps;
  let upnlFactor: number | null;
  let upnlFactorInvalid = false;
  if (rawUpnlBps === undefined || rawUpnlBps === null) {
    upnlFactor = 1.0;
  } else if (
    typeof rawUpnlBps === "number" &&
    Number.isFinite(rawUpnlBps) &&
    rawUpnlBps >= 0 &&
    rawUpnlBps <= 10_000
  ) {
    upnlFactor = rawUpnlBps / 10_000;
  } else {
    upnlFactor = null;
    upnlFactorInvalid = true;
  }

  const sanitizedTiers = Array.isArray(snapshot.risk_parameters.leverage_tiers)
    ? snapshot.risk_parameters.leverage_tiers.map((tier) => ({
        max_leverage:
          tier &&
          typeof tier.max_leverage === "number" &&
          Number.isFinite(tier.max_leverage)
            ? tier.max_leverage
            : Number.NaN,
        max_size_base_lots:
          tier &&
          typeof tier.max_size_base_lots === "number" &&
          Number.isFinite(tier.max_size_base_lots)
            ? tier.max_size_base_lots
            : Number.NaN,
      }))
    : undefined;
  const hasNonFiniteTierValue =
    sanitizedTiers !== undefined &&
    sanitizedTiers.some(
      (t) =>
        !Number.isFinite(t.max_leverage) ||
        !Number.isFinite(t.max_size_base_lots),
    );
  const rawBaseLotsDec = snapshot.risk_parameters.base_lots_decimals;
  const hasNonFiniteBaseLotsDec =
    rawBaseLotsDec !== undefined &&
    rawBaseLotsDec !== null &&
    (typeof rawBaseLotsDec !== "number" || !Number.isFinite(rawBaseLotsDec));
  const rawOiCapVal = snapshot.risk_parameters.open_interest_cap_base_lots;
  const hasNonFiniteOiCap =
    rawOiCapVal !== undefined &&
    rawOiCapVal !== null &&
    (typeof rawOiCapVal !== "number" || !Number.isFinite(rawOiCapVal));
  const hasNonFiniteUpnl =
    rawUpnlBps !== undefined &&
    rawUpnlBps !== null &&
    (typeof rawUpnlBps !== "number" || !Number.isFinite(rawUpnlBps));

  const sanitizedRiskParameters: PerpsMarketSnapshot["risk_parameters"] =
    hasNonFiniteUpnl ||
    hasNonFiniteBaseLotsDec ||
    hasNonFiniteOiCap ||
    hasNonFiniteTierValue
      ? {
          ...snapshot.risk_parameters,
          ...(hasNonFiniteUpnl ? { upnl_factor_bps: null } : {}),
          ...(hasNonFiniteBaseLotsDec ? { base_lots_decimals: null } : {}),
          ...(hasNonFiniteOiCap ? { open_interest_cap_base_lots: null } : {}),
          ...(hasNonFiniteTierValue
            ? {
                leverage_tiers: snapshot.risk_parameters.leverage_tiers?.filter(
                  (t) =>
                    t &&
                    typeof t.max_leverage === "number" &&
                    Number.isFinite(t.max_leverage) &&
                    typeof t.max_size_base_lots === "number" &&
                    Number.isFinite(t.max_size_base_lots),
                ),
              }
            : {}),
        }
      : snapshot.risk_parameters;

  const rawPriceDiff =
    validMarkPrice !== null && validEntryPrice !== null
      ? req.side === "long"
        ? validMarkPrice - validEntryPrice
        : validEntryPrice - validMarkPrice
      : Number.NaN;
  const rawCurrentUnrealizedPnl =
    !baseSizeOverflowed && Number.isFinite(rawPriceDiff)
      ? rawPriceDiff * baseSize
      : Number.NaN;
  const validRawCurrentUnrealizedPnl = Number.isFinite(rawCurrentUnrealizedPnl)
    ? rawCurrentUnrealizedPnl
    : null;
  const currentUnrealizedPnl =
    validRawCurrentUnrealizedPnl !== null
      ? roundTo(validRawCurrentUnrealizedPnl, 2)
      : null;

  // M-5: Resolve collateral input mode (`explicit_collateral` > `leverage` > `default_1x`),
  // current mark-to-market equity (`E0`), and explicit assumption disclosure.
  let collateralInputMode: PerpsCollateralInputMode;
  let collateralUsd: number;
  let rawCurrentEquity: number | null;
  let rawRequestedLeverageForLimits: number | null;
  let impliedLeverage: number | null;
  let impliedLeverageReason: "OK" | "IMPLIED_LEVERAGE_OVERFLOW" = "OK";
  let collateralNote: string;

  if (req.collateral_usd !== undefined) {
    collateralInputMode = "explicit_collateral";
    collateralUsd = req.collateral_usd;
    const rawImpliedLev = req.notional_usd / collateralUsd;
    rawRequestedLeverageForLimits =
      Number.isFinite(rawImpliedLev) && rawImpliedLev > 0
        ? rawImpliedLev
        : null;
    const roundedLev =
      rawRequestedLeverageForLimits !== null
        ? roundTo(rawRequestedLeverageForLimits, 2)
        : null;
    if (roundedLev === null || roundedLev <= 0) {
      impliedLeverage = null;
      impliedLeverageReason = "IMPLIED_LEVERAGE_OVERFLOW";
    } else {
      impliedLeverage = roundedLev;
    }

    const effU0 = applyEffectiveUpnl(validRawCurrentUnrealizedPnl, upnlFactor);
    const candidateE0 = effU0 !== null ? collateralUsd + effU0 : Number.NaN;
    rawCurrentEquity = Number.isFinite(candidateE0) ? candidateE0 : null;

    if (upnlFactorInvalid) {
      collateralNote = `User-specified deposited USDC collateral (${fmtUsdOpt(roundTo(collateralUsd, 2))} USDC, excluding uPnL); current and stressed effective uPnL equity unavailable because market upnl_factor_bps is invalid or out of [0, 10000].`;
    } else if (impliedLeverage === null) {
      collateralNote = `User-specified deposited USDC collateral (${fmtUsdOpt(roundTo(collateralUsd, 2))} USDC, excluding uPnL; implied leverage unavailable due to arithmetic overflow). Current equity reflects deposited collateral plus effective unrealized PnL.`;
    } else {
      collateralNote = `User-specified deposited USDC collateral (${fmtUsdOpt(roundTo(collateralUsd, 2))} USDC, excluding uPnL; implied ${impliedLeverage}x leverage). Current equity reflects deposited collateral plus effective unrealized PnL.`;
    }
  } else if (req.leverage !== undefined) {
    collateralInputMode = "leverage";
    rawRequestedLeverageForLimits = req.leverage;
    impliedLeverage = roundTo(req.leverage, 2) ?? req.leverage;
    const rawEq = req.notional_usd / req.leverage;
    rawCurrentEquity = Number.isFinite(rawEq) ? rawEq : null;
    collateralUsd =
      rawCurrentEquity !== null
        ? (roundTo(rawCurrentEquity, 2) ?? req.notional_usd)
        : req.notional_usd;
    collateralNote = `Derived from user-specified ${impliedLeverage}x current effective leverage ($${collateralUsd.toLocaleString("en-US")} inferred current mark-to-market equity at current mark; stress shocks apply incrementally from current mark).`;
  } else {
    collateralInputMode = "default_1x";
    rawRequestedLeverageForLimits = 1;
    impliedLeverage = 1;
    rawCurrentEquity = Number.isFinite(req.notional_usd) ? req.notional_usd : null;
    collateralUsd = roundTo(req.notional_usd, 2) ?? req.notional_usd;
    collateralNote =
      "No collateral or leverage supplied; defaulted to 1.0x current effective leverage baseline (stress shocks apply incrementally from current mark).";
  }

  const currentEstimatedEquityUsd =
    rawCurrentEquity !== null ? roundTo(rawCurrentEquity, 2) : null;

  // M-7b: Evaluate market-wide OI cap, dynamic multi-tier leverage lookup, and active-tier MMR
  const marketLimits = evaluateMarketLimitsAndTier({
    notionalUsd: req.notional_usd,
    validMarkPrice,
    rawRequestedLeverage: rawRequestedLeverageForLimits,
    riskParameters: snapshot.risk_parameters,
  });

  // Mandatory zero-shock (t=0) illustrative single-position maintenance-margin validation.
  // Propagates active-tier MMR (whole-position recalculation) and strictly stays UNAVAILABLE
  // whenever tier MMR is unavailable (never falls back to 0 or Tier-0 MMR).
  const rawMmrPct = marketLimits.active_tier_mmr_pct;
  const mmrFraction =
    rawMmrPct !== null && Number.isFinite(rawMmrPct) && rawMmrPct >= 0
      ? rawMmrPct / 100
      : null;
  const baselineMmUsd =
    mmrFraction !== null ? roundTo(req.notional_usd * mmrFraction, 2) : null;
  const baselineBufferUsd =
    currentEstimatedEquityUsd !== null && baselineMmUsd !== null
      ? roundTo(currentEstimatedEquityUsd - baselineMmUsd, 2)
      : null;
  const baselineBufferPct =
    baselineBufferUsd !== null && req.notional_usd > 0
      ? roundTo((baselineBufferUsd / req.notional_usd) * 100, 2)
      : null;
  const baselineNearThreshold =
    baselineMmUsd !== null ? baselineMmUsd * 1.5 : null;
  const baselineMmStatus: BaselineIllustrativeMaintenanceMargin["status"] =
    currentEstimatedEquityUsd === null ||
    baselineMmUsd === null ||
    baselineBufferUsd === null ||
    baselineNearThreshold === null ||
    !Number.isFinite(baselineNearThreshold)
      ? "UNAVAILABLE"
      : currentEstimatedEquityUsd <= baselineMmUsd
        ? "BELOW_ILLUSTRATIVE_MM"
        : currentEstimatedEquityUsd <= baselineNearThreshold
          ? "NEAR_ILLUSTRATIVE_MM"
          : "ABOVE_ILLUSTRATIVE_MM";

  const baselineIllustrativeMm: BaselineIllustrativeMaintenanceMargin = {
    single_position_illustrative_only: true,
    estimated_maintenance_margin_usd: baselineMmUsd,
    current_estimated_equity_usd: currentEstimatedEquityUsd,
    estimated_buffer_above_maintenance_usd: baselineBufferUsd,
    estimated_buffer_pct_of_notional: baselineBufferPct,
    status: baselineMmStatus,
  };

  // M-1: Illustrative single-position liquidation price (additive, strictly isolated approximation)
  const illustrativeLiquidationPrice =
    computeIllustrativeSinglePositionLiquidationPrice({
      side: req.side,
      notionalUsd: req.notional_usd,
      validMarkPrice,
      baseSize,
      baseSizeOverflowed,
      validEntryPrice,
      collateralInputMode,
      collateralUsd,
      rawCurrentEquity,
      upnlFactor,
      upnlFactorInvalid,
      mmrFraction,
      baselineMmStatus,
      marketLimits,
    });

  // Defensive public-boundary normalization (performed ONCE per side),
  // propagating client-side sanitization diagnostics conservatively without
  // double-counting, without fabricating zero side counts for aggregate-only
  // legacy diagnostics, and without dropping prior counts on safe-int overflow.
  const priorSanitization = snapshot.orderbook_sanitization;
  const resolvedPrior = resolvePriorPerSideOverflow(priorSanitization);

  const engineBidNorm = normalizeOrderbookLevelsWithDiagnostics(
    snapshot.bids,
    "bids",
  );
  const engineAskNorm = normalizeOrderbookLevelsWithDiagnostics(
    snapshot.asks,
    "asks",
  );

  const resolvedDiscards = resolveOrderbookDiscardedLevels(
    priorSanitization,
    engineBidNorm.discarded_invalid_levels_count,
    engineAskNorm.discarded_invalid_levels_count,
  );

  const bidsBook: NormalizedSideBook = {
    [NORMALIZED_BOOK_BRAND]: true,
    side: "bids",
    levels: engineBidNorm.levels,
    discardedInvalidCount: resolvedDiscards.discarded_bid_levels_count,
    discardsDetected: resolvedDiscards.bid_discards_detected,
    overflowDetected:
      resolvedPrior.priorBidOverflowDetected || engineBidNorm.overflow_detected,
    overflowPricesCount:
      resolvedPrior.priorBidOverflowPrices === null
        ? null
        : safeAddNonNegativeInts(
            resolvedPrior.priorBidOverflowPrices,
            engineBidNorm.overflow_prices_count,
          ),
  };
  const asksBook: NormalizedSideBook = {
    [NORMALIZED_BOOK_BRAND]: true,
    side: "asks",
    levels: engineAskNorm.levels,
    discardedInvalidCount: resolvedDiscards.discarded_ask_levels_count,
    discardsDetected: resolvedDiscards.ask_discards_detected,
    overflowDetected:
      resolvedPrior.priorAskOverflowDetected || engineAskNorm.overflow_detected,
    overflowPricesCount:
      resolvedPrior.priorAskOverflowPrices === null
        ? null
        : safeAddNonNegativeInts(
            resolvedPrior.priorAskOverflowPrices,
            engineAskNorm.overflow_prices_count,
          ),
  };

  const totalOverflowPricesCount =
    resolvedPrior.priorAggregateOverflowPrices === null
      ? null
      : safeAddNonNegativeInts(
          resolvedPrior.priorAggregateOverflowPrices,
          engineBidNorm.overflow_prices_count,
          engineAskNorm.overflow_prices_count,
        );

  const orderbookSanitization: OrderbookSanitizationSummary = {
    discarded_bid_levels_count: resolvedDiscards.discarded_bid_levels_count,
    discarded_ask_levels_count: resolvedDiscards.discarded_ask_levels_count,
    discarded_invalid_levels_count:
      resolvedDiscards.discarded_invalid_levels_count,
    discarded_levels_detected: resolvedDiscards.discarded_levels_detected,
    discarded_count_status: resolvedDiscards.discarded_count_status,
    duplicate_overflow_detected:
      Boolean(priorSanitization?.duplicate_overflow_detected) ||
      bidsBook.overflowDetected ||
      asksBook.overflowDetected,
    bid_overflow_detected: bidsBook.overflowDetected,
    ask_overflow_detected: asksBook.overflowDetected,
    overflow_prices_count: totalOverflowPricesCount,
    bid_overflow_prices_count: bidsBook.overflowPricesCount,
    ask_overflow_prices_count: asksBook.overflowPricesCount,
  };
  const hasSanitizationIssues =
    orderbookSanitization.discarded_levels_detected === true ||
    orderbookSanitization.discarded_invalid_levels_count === null ||
    orderbookSanitization.discarded_invalid_levels_count > 0 ||
    orderbookSanitization.duplicate_overflow_detected;

  const topOfBook = computeTopOfBookMetrics(
    bidsBook.levels,
    asksBook.levels,
    orderbookSanitization,
  );
  const bestBid = topOfBook.best_bid;
  const bestAsk = topOfBook.best_ask;
  const bookIntegrityStatus = topOfBook.book_integrity_status;
  const isCrossedOrLocked = bookIntegrityStatus === "CROSSED_OR_LOCKED";
  const isDegradedSanitized = bookIntegrityStatus === "DEGRADED_SANITIZED";
  const rawMidPrice = topOfBook.raw_mid_price;
  const guardedMidPrice = topOfBook.display_mid_price;
  const guardedSpreadBps = topOfBook.spread_bps;

  const closingBook = req.side === "long" ? bidsBook : asksBook;
  const oppositeBook = req.side === "long" ? asksBook : bidsBook;
  const closingLevels = closingBook.levels;
  const closingSideCorrupted =
    closingBook.discardsDetected || closingBook.overflowDetected;
  const oppositeSideCorrupted =
    oppositeBook.discardsDetected || oppositeBook.overflowDetected;
  const closingSideDepthIntegrity: PerpsExitAssessmentResult["market_context"]["closing_side_depth_integrity"] =
    closingSideCorrupted
      ? "UNVERIFIED_SANITIZED_SUBSET"
      : "COMPLETE_VISIBLE_BOOK";

  const targetInvalidReasonForEval:
    | "TARGET_SIZE_OVERFLOW_OR_UNDERFLOW"
    | "INVALID_MARK_PRICE"
    | undefined = !markPriceValid
    ? "INVALID_MARK_PRICE"
    : baseSizeOverflowed
      ? "TARGET_SIZE_OVERFLOW_OR_UNDERFLOW"
      : undefined;

  // Keep mid-relative calculations strictly null whenever no valid two-sided mid exists
  // (CROSSED_OR_LOCKED, ONE_SIDED, or EMPTY) — never silently substitute markPrice as mid.
  const baseWalk = walkNormalizedOrderBook({
    side: req.side,
    book: closingBook,
    targetBaseSize: baseSize,
    midPrice: rawMidPrice,
    markPrice: validMarkPrice,
    takerFeeRate: snapshot.risk_parameters.taker_fee_rate,
    bookIntegrityStatus,
    targetInvalidReason: targetInvalidReasonForEval,
  });

  const depthLadder = computeDepthLadderFromNormalized({
    side: req.side,
    book: closingBook,
    midPrice: rawMidPrice,
    targetBaseSize: baseSize,
  });

  const concentration = computeConcentrationFromNormalized({
    side: req.side,
    book: closingBook,
    targetBaseSize: baseSize,
    tickSize: snapshot.market.tick_size,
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
      const rawScaledBase = !baseSizeOverflowed ? baseSize * mult : Number.NaN;
      const scaledBaseInvalid =
        baseSizeOverflowed || !Number.isFinite(rawScaledBase) || rawScaledBase <= 0;
      const w = walkNormalizedOrderBook({
        side: req.side,
        book: closingBook,
        targetBaseSize: scaledBaseInvalid ? Number.NaN : rawScaledBase,
        midPrice: rawMidPrice,
        markPrice: validMarkPrice,
        takerFeeRate: snapshot.risk_parameters.taker_fee_rate,
        bookIntegrityStatus,
        targetInvalidReason: scaledBaseInvalid
          ? (targetInvalidReasonForEval ?? "TARGET_SIZE_OVERFLOW_OR_UNDERFLOW")
          : undefined,
      });
      const isMeasurementUnavailable =
        w.coverage_status === "UNAVAILABLE_INVALID_TARGET" ||
        w.coverage_status === "UNAVAILABLE_ARITHMETIC_OVERFLOW";
      return {
        multiplier_label: label,
        multiplier: mult,
        notional_usd: scaledNotional,
        base_size: !scaledBaseInvalid ? roundDepthBase(rawScaledBase) : null,
        coverage_pct: w.coverage_pct,
        unfilled_share_pct: w.unfilled_share_pct,
        coverage_status: w.coverage_status,
        coverage_trust_status: w.coverage_trust_status,
        measurement_reason: w.measurement_reason,
        sanitized_subset_covers_position: w.sanitized_subset_covers_position,
        is_book_exhausted:
          !isMeasurementUnavailable && !w.sanitized_subset_covers_position,
        cost_basis_scope: w.cost_basis_scope,
        sufficient_visible_depth: w.sufficient_visible_depth,
        vwap_close_price: w.vwap_close_price,
        close_cost_vs_mid_bps: w.close_cost_vs_mid_bps,
        total_estimated_exit_friction_bps: w.total_estimated_exit_friction_bps,
        effective_total_exit_friction_bps_vs_mid:
          w.effective_total_exit_friction_bps_vs_mid,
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

  const stressScenarios: StressScenarioResult[] = stressSpecs.map((spec) => {
    const priceFactor =
      req.side === "long"
        ? 1 - spec.priceShockPct / 100
        : 1 + spec.priceShockPct / 100;
    const depthFactor = 1 - spec.depthHaircutPct / 100;

    const rawStressedMark =
      validMarkPrice !== null ? validMarkPrice * priceFactor : Number.NaN;
    const stressedMarkValid =
      Number.isFinite(rawStressedMark) && rawStressedMark > 0;
    const validRawStressedMark = stressedMarkValid ? rawStressedMark : null;
    const displayStressedMark =
      validRawStressedMark !== null
        ? roundBaseMetric(validRawStressedMark)
        : null;
    const rawStressedMid =
      rawMidPrice !== null ? rawMidPrice * priceFactor : null;
    const stressedMid =
      rawStressedMid !== null &&
      Number.isFinite(rawStressedMid) &&
      rawStressedMid > 0
        ? rawStressedMid
        : null;
    const scaledResult = scaleNormalizedSideBook(
      closingBook,
      priceFactor,
      depthFactor,
    );

    let stressedCoveragePct: number | null;
    let stressedCoverageStatus: PerpsCoverageStatus;
    let stressedCoverageTrustStatus: PerpsCoverageTrustStatus;
    let stressedMeasurementReason: PerpsMeasurementReasonCode;
    let stressedCostBasisScope: PerpsCostBasisScope;
    let stressedSufficient: boolean;
    let stressedVwap: number | null;
    let stressedCloseCostVsMidBps: number | null;
    let stressedTotalFrictionUsd: number | null;

    if (!markPriceValid || baseSizeOverflowed) {
      stressedCoveragePct = null;
      stressedCoverageStatus = "UNAVAILABLE_INVALID_TARGET";
      stressedCoverageTrustStatus = "UNAVAILABLE";
      stressedMeasurementReason = !markPriceValid
        ? "INVALID_MARK_PRICE"
        : "TARGET_SIZE_OVERFLOW_OR_UNDERFLOW";
      stressedCostBasisScope = "UNAVAILABLE";
      stressedSufficient = false;
      stressedVwap = null;
      stressedCloseCostVsMidBps = null;
      stressedTotalFrictionUsd = null;
    } else if (scaledResult.scalingInvalidInput) {
      stressedCoveragePct = null;
      stressedCoverageStatus = "UNAVAILABLE_ARITHMETIC_OVERFLOW";
      stressedCoverageTrustStatus = "UNAVAILABLE";
      stressedMeasurementReason = "STRESS_SCALING_INVALID_INPUT";
      stressedCostBasisScope = "UNAVAILABLE";
      stressedSufficient = false;
      stressedVwap = null;
      stressedCloseCostVsMidBps = null;
      stressedTotalFrictionUsd = null;
    } else if (
      scaledResult.scalingOverflowDetected ||
      validRawStressedMark === null ||
      displayStressedMark === null
    ) {
      // M1A-5: Stress price/size scaling overflow invalidates an authoritative
      // stressed walk — never drop overflowed levels and report genuine zero depth.
      stressedCoveragePct = null;
      stressedCoverageStatus = "UNAVAILABLE_ARITHMETIC_OVERFLOW";
      stressedCoverageTrustStatus = "UNAVAILABLE";
      stressedMeasurementReason = "STRESS_SCALING_OVERFLOW";
      stressedCostBasisScope = "UNAVAILABLE";
      stressedSufficient = false;
      stressedVwap = null;
      stressedCloseCostVsMidBps = null;
      stressedTotalFrictionUsd = null;
    } else {
      const walk = walkNormalizedOrderBook({
        side: req.side,
        book: scaledResult.book,
        targetBaseSize: baseSize,
        midPrice: stressedMid,
        markPrice: validRawStressedMark,
        takerFeeRate: snapshot.risk_parameters.taker_fee_rate,
        bookIntegrityStatus,
      });
      stressedCoveragePct = walk.coverage_pct;
      stressedCoverageStatus = walk.coverage_status;
      stressedCoverageTrustStatus = walk.coverage_trust_status;
      stressedMeasurementReason = walk.measurement_reason;
      stressedCostBasisScope = walk.cost_basis_scope;
      stressedSufficient = walk.sufficient_visible_depth;
      stressedVwap = walk.vwap_close_price;
      stressedCloseCostVsMidBps = walk.close_cost_vs_mid_bps;
      stressedTotalFrictionUsd = walk.total_estimated_exit_friction_usd;
    }

    const stressedNotional =
      !baseSizeOverflowed && validRawStressedMark !== null
        ? roundTo(baseSize * validRawStressedMark, 2)
        : null;

    // Incremental stress PnL measured from current mark (`deltaU_stress`) using unrounded stressed mark
    const rawIncrementalDiff =
      validRawStressedMark !== null && validMarkPrice !== null
        ? req.side === "long"
          ? validRawStressedMark - validMarkPrice
          : validMarkPrice - validRawStressedMark
        : null;
    const rawIncrementalPnl =
      !baseSizeOverflowed &&
      rawIncrementalDiff !== null &&
      Number.isFinite(rawIncrementalDiff)
        ? rawIncrementalDiff * baseSize
        : Number.NaN;
    const validRawIncrementalPnl = Number.isFinite(rawIncrementalPnl)
      ? rawIncrementalPnl
      : null;
    const stressedIncrementalPnl =
      validRawIncrementalPnl !== null ? roundTo(validRawIncrementalPnl, 2) : null;

    // Cumulative stress unrealized PnL measured from entry price (`U_stress`) using unrounded stressed mark
    const rawStressedDiff =
      validRawStressedMark !== null && validEntryPrice !== null
        ? req.side === "long"
          ? validRawStressedMark - validEntryPrice
          : validEntryPrice - validRawStressedMark
        : null;
    const rawStressedPnl =
      !baseSizeOverflowed &&
      rawStressedDiff !== null &&
      Number.isFinite(rawStressedDiff)
        ? rawStressedDiff * baseSize
        : Number.NaN;
    const validRawStressedPnl = Number.isFinite(rawStressedPnl)
      ? rawStressedPnl
      : null;
    const stressedPnl =
      validRawStressedPnl !== null ? roundTo(validRawStressedPnl, 2) : null;

    // M-5: Mode-consistent stressed mark-to-market equity
    // - explicit_collateral: deposited USDC + U_eff(U_stress)
    // - leverage / default_1x: E0 + incremental_stress_PnL (never double-count historical uPnL)
    let stressedEquity: number | null;
    if (collateralInputMode === "explicit_collateral") {
      const effUStress = applyEffectiveUpnl(validRawStressedPnl, upnlFactor);
      stressedEquity =
        effUStress !== null ? roundTo(collateralUsd + effUStress, 2) : null;
    } else {
      stressedEquity =
        rawCurrentEquity !== null && validRawIncrementalPnl !== null
          ? roundTo(rawCurrentEquity + validRawIncrementalPnl, 2)
          : null;
    }

    // M-6: Post-exit stressed net equity (deducting stressed exit friction; never substituting 0 for unavailable friction)
    const stressedNetExitEquity =
      stressedEquity !== null &&
      stressedTotalFrictionUsd !== null &&
      Number.isFinite(stressedEquity) &&
      Number.isFinite(stressedTotalFrictionUsd)
        ? roundTo(stressedEquity - stressedTotalFrictionUsd, 2)
        : null;

    const stressedNetExitEquityNote =
      stressedNetExitEquity === null
        ? "Stressed net exit equity is unavailable because stressed mark-to-market equity or estimated stressed exit friction is unavailable (unavailable friction is never substituted with zero)."
        : stressedCostBasisScope === "FILLED_SLICE_ONLY"
          ? "Filled-slice deduction only: only estimated exit friction for the filled order-book slice was deducted from stressed mark-to-market equity; the unfilled tail's exit cost is excluded and this figure does not imply a fully closed position or guaranteed surviving account equity."
          : "Analytical estimate deducting estimated stressed exit friction from stressed mark-to-market equity (excludes Phoenix's 10 bps forced-liquidation fee; not guaranteed surviving account equity).";

    const estMmUsd =
      stressedNotional !== null && mmrFraction !== null
        ? roundTo(stressedNotional * mmrFraction, 2)
        : null;
    const bufferUsd =
      stressedEquity !== null && estMmUsd !== null
        ? roundTo(stressedEquity - estMmUsd, 2)
        : null;
    const bufferPctNotional =
      bufferUsd === null || stressedNotional === null || stressedNotional <= 0
        ? null
        : roundTo((bufferUsd / stressedNotional) * 100, 2);

    const mmStatus: StressScenarioResult["illustrative_maintenance_margin"]["status"] =
      bufferUsd === null || bufferPctNotional === null
        ? "UNAVAILABLE"
        : bufferUsd <= 0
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
      stressed_mark_price: displayStressedMark,
      stressed_position_notional_usd: stressedNotional,
      stressed_incremental_pnl_usd: stressedIncrementalPnl,
      stressed_unrealized_pnl_usd: stressedPnl,
      stressed_coverage_pct: stressedCoveragePct,
      stressed_coverage_status: stressedCoverageStatus,
      stressed_coverage_trust_status: stressedCoverageTrustStatus,
      stressed_measurement_reason: stressedMeasurementReason,
      stressed_cost_basis_scope: stressedCostBasisScope,
      stressed_sufficient_visible_depth: stressedSufficient,
      stressed_vwap_close_price: stressedVwap,
      stressed_close_cost_vs_mid_bps: stressedCloseCostVsMidBps,
      stressed_total_exit_friction_usd: stressedTotalFrictionUsd,
      stressed_estimated_equity_usd: stressedEquity,
      stressed_net_exit_equity_usd: stressedNetExitEquity,
      stressed_net_exit_equity_note: stressedNetExitEquityNote,
      illustrative_maintenance_margin: {
        single_position_illustrative_only: true,
        estimated_maintenance_margin_usd: estMmUsd,
        estimated_buffer_above_maintenance_usd: bufferUsd,
        estimated_buffer_pct_of_notional: bufferPctNotional,
        status: mmStatus,
      },
    };
  });

  const baseWalkUnavailable =
    baseWalk.coverage_status === "UNAVAILABLE_INVALID_TARGET" ||
    baseWalk.coverage_status === "UNAVAILABLE_ARITHMETIC_OVERFLOW";

  // Traceable qualitative resilience dimensions (ZERO synthetic 0-100 risk score)
  const overallVerdict: PerpsExitAssessmentResult["resilience_assessment"]["overall_liquidity_verdict"] =
    baseWalkUnavailable
      ? "UNAVAILABLE_MEASUREMENT"
      : hasSanitizationIssues || isDegradedSanitized
        ? "UNVERIFIED_DEGRADED_BOOK"
        : closingLevels.length === 0
          ? "NO_CLOSING_BOOK_DEPTH"
          : baseWalk.sufficient_visible_depth
            ? "SUFFICIENT_VISIBLE_BOOK_DEPTH"
            : "PARTIAL_VISIBLE_BOOK_DEPTH";

  const costBps = baseWalk.total_estimated_exit_friction_bps;
  const costStatus: ExitResilienceDimension["status"] =
    isCrossedOrLocked || orderbookSanitization.duplicate_overflow_detected
      ? "CRITICAL_RISK"
      : baseWalkUnavailable
        ? "INFO"
        : !baseWalk.sanitized_subset_covers_position
          ? "CRITICAL_RISK"
          : isDegradedSanitized || hasSanitizationIssues
            ? "ELEVATED_RISK"
            : costBps === null
              ? "INFO"
              : costBps <= 15
                ? "FAVORABLE"
                : costBps <= 50
                  ? "MODERATE"
                  : "ELEVATED_RISK";

  const concOverflowed =
    concentration.classification === "UNAVAILABLE_NUMERIC_OVERFLOW" ||
    concentration.total_visible_closing_depth_usd === null ||
    concentration.total_visible_closing_base === null ||
    concentration.top_3_levels_share_pct === null;
  const concStatus: ExitResilienceDimension["status"] =
    concentration.classification === "THIN_BOOK"
      ? "CRITICAL_RISK"
      : concentration.classification === "HIGH_TOP_LEVEL_CONCENTRATION" ||
          closingSideCorrupted ||
          (concentration.uniform_tick_grid_detected === true &&
            (concentration.uniform_tick_grid_share_pct ?? 0) >= 50)
        ? "ELEVATED_RISK"
        : concOverflowed
          ? "INFO"
          : concentration.classification === "MODERATE_CONCENTRATION" ||
              concentration.uniform_tick_grid_detected === true
            ? "MODERATE"
            : "FAVORABLE";

  const size2x = sizeCurve.find((s) => s.multiplier === 2.0);
  const sharpStress = stressScenarios[1]!;
  const sharpStressCostBps = sharpStress.stressed_close_cost_vs_mid_bps;
  const sharpStressMmStatus = sharpStress.illustrative_maintenance_margin.status;
  const sharpStressCostAvailable =
    sharpStressCostBps !== null && Number.isFinite(sharpStressCostBps);
  const sharpStressMeasurementUnavailable =
    sharpStress.stressed_coverage_status === "UNAVAILABLE_INVALID_TARGET" ||
    sharpStress.stressed_coverage_status === "UNAVAILABLE_ARITHMETIC_OVERFLOW";
  const stressStatus: ExitResilienceDimension["status"] =
    baselineMmStatus === "BELOW_ILLUSTRATIVE_MM" ||
    sharpStressMmStatus === "BELOW_ILLUSTRATIVE_MM" ||
    marketLimits.exceeds_market_oi_cap === true ||
    (!sharpStressMeasurementUnavailable &&
      !sharpStress.stressed_sufficient_visible_depth)
      ? "CRITICAL_RISK"
      : baselineMmStatus === "NEAR_ILLUSTRATIVE_MM" ||
          baselineMmStatus === "UNAVAILABLE" ||
          marketLimits.leverage_exceeds_market_max === true ||
          marketLimits.tier_selection_status === "ABOVE_ALL_PUBLISHED_TIERS" ||
          marketLimits.tier_selection_status ===
            "UNAVAILABLE_INVALID_METADATA" ||
          sharpStressMmStatus === "NEAR_ILLUSTRATIVE_MM" ||
          sharpStressMmStatus === "UNAVAILABLE" ||
          (sharpStressCostAvailable && sharpStressCostBps > 50)
        ? "ELEVATED_RISK"
        : sharpStressMeasurementUnavailable || !sharpStressCostAvailable
          ? "INFO"
          : "MODERATE";

  const bookCoverageStatus: ExitResilienceDimension["status"] =
    baseWalkUnavailable
      ? "INFO"
      : closingSideCorrupted
        ? closingBook.overflowDetected ||
          !baseWalk.sanitized_subset_covers_position
          ? "CRITICAL_RISK"
          : "ELEVATED_RISK"
        : !baseWalk.sanitized_subset_covers_position
          ? "CRITICAL_RISK"
          : oppositeSideCorrupted
            ? "MODERATE"
            : "FAVORABLE";

  const overflowCountPhrase =
    orderbookSanitization.overflow_prices_count !== null
      ? `${orderbookSanitization.overflow_prices_count} price level(s)`
      : "an unknown number of price level(s) (exact aggregate unavailable from upstream diagnostics)";

  const discardedCountPhrase =
    orderbookSanitization.discarded_invalid_levels_count !== null
      ? `${orderbookSanitization.discarded_invalid_levels_count}`
      : "an unknown number of";

  const discardedSideBreakdownPhrase =
    orderbookSanitization.discarded_bid_levels_count !== null &&
    orderbookSanitization.discarded_ask_levels_count !== null
      ? ` (${orderbookSanitization.discarded_bid_levels_count} bid, ${orderbookSanitization.discarded_ask_levels_count} ask)`
      : " (per-side bid/ask attribution unavailable)";

  const walkUnavailableReasonPhrase =
    baseWalk.measurement_reason === "INVALID_MARK_PRICE"
      ? "snapshot mark price is invalid or non-finite"
      : baseWalk.measurement_reason === "TARGET_SIZE_OVERFLOW_OR_UNDERFLOW"
        ? "requested base position size overflowed or underflowed finite numeric bounds"
        : baseWalk.measurement_reason === "INVALID_TARGET_SIZE"
          ? "requested target base size is invalid"
          : "cumulative book-walk arithmetic overflowed finite numeric bounds";

  const size2xHeadline =
    size2x?.total_estimated_exit_friction_bps !== null &&
    size2x?.total_estimated_exit_friction_bps !== undefined
      ? `2× size: ${size2x.total_estimated_exit_friction_bps} bps`
      : size2x?.coverage_pct !== null && size2x?.coverage_pct !== undefined
        ? `2× cov: ${size2x.coverage_pct}%`
        : "2× cov: Unavailable";

  const sharpStressCoveragePhrase =
    sharpStress.stressed_coverage_pct === null
      ? `stressed coverage is unavailable (${sharpStress.stressed_measurement_reason})`
      : sharpStress.stressed_coverage_trust_status ===
          "UNVERIFIED_SANITIZED_SUBSET"
        ? `sanitized-subset coverage is ${sharpStress.stressed_coverage_pct}% (unverified)`
        : `visible coverage is ${sharpStress.stressed_coverage_pct}%`;

  const sanitizeSlot = (slot: unknown): number | null =>
    typeof slot === "number" && Number.isSafeInteger(slot) && slot >= 0
      ? slot
      : null;
  const validOrderbookSlot = sanitizeSlot(snapshot.orderbook_slot);
  const validMarkPriceSlot = sanitizeSlot(snapshot.mark_price_slot);
  const slotHeadlineLabel =
    validOrderbookSlot !== null
      ? `Slot ${validOrderbookSlot}`
      : "Slot unavailable/invalid";
  const slotSummaryPrefix =
    validOrderbookSlot !== null
      ? `At live Phoenix slot ${validOrderbookSlot}`
      : "At Phoenix snapshot (slot unavailable/invalid)";

  const slotSkewDiag = computeSlotSkewDiagnostics({
    orderbookSlot: snapshot.orderbook_slot,
    markPriceSlot: snapshot.mark_price_slot,
    mixedFeedFreshness: snapshot.data_freshness.mixed_feed_freshness === true,
  });
  const effectiveSlotSkew = slotSkewDiag.slot_skew;
  const effectiveMixedFeedFreshness = slotSkewDiag.mixed_feed_freshness;
  const rawUpstreamSkewWarning =
    typeof snapshot.data_freshness.slot_skew_warning === "string" &&
    snapshot.data_freshness.slot_skew_warning.trim().length > 0
      ? snapshot.data_freshness.slot_skew_warning.trim()
      : null;
  const effectiveSlotSkewWarning =
    slotSkewDiag.slot_skew_warning ?? rawUpstreamSkewWarning;
  const hasSlotSkewIssue = effectiveSlotSkewWarning !== null;
  const mergedUpstreamWarning = (() => {
    const existing = snapshot.data_freshness.upstream_warning;
    if (!effectiveSlotSkewWarning) return existing;
    if (!existing || existing.trim().length === 0) {
      return effectiveSlotSkewWarning;
    }
    if (existing.includes(effectiveSlotSkewWarning)) {
      return existing;
    }
    return `${existing} | ${effectiveSlotSkewWarning}`;
  })();
  const outputDataFreshness: PerpsMarketSnapshot["data_freshness"] = {
    ...snapshot.data_freshness,
    upstream_warning: mergedUpstreamWarning,
    slot_skew: effectiveSlotSkew,
    mixed_feed_freshness: effectiveMixedFeedFreshness,
    slot_skew_warning: effectiveSlotSkewWarning,
  };

  const dimensions: ExitResilienceDimension[] = [
    {
      key: "book_coverage",
      label: "Visible Closing Book Coverage",
      status: bookCoverageStatus,
      headline_value: baseWalkUnavailable
        ? baseWalk.coverage_status === "UNAVAILABLE_INVALID_TARGET"
          ? "Unavailable (Invalid/Overflowed Target)"
          : "Unavailable (Walk Arithmetic Overflow)"
        : closingSideCorrupted
          ? `${baseWalk.coverage_pct}% (Sanitized Subset · Unverified)`
          : oppositeSideCorrupted
            ? `${baseWalk.coverage_pct}% (Closing Side Clean · Whole Book Degraded)`
            : `${baseWalk.coverage_pct}% (${fmtUsdOpt(baseWalk.estimated_close_notional_usd)})`,
      explanation: baseWalkUnavailable
        ? `Coverage measurement unavailable (${baseWalk.measurement_reason}): ${walkUnavailableReasonPhrase}. Visible ${concentration.closing_side} book contains ${closingLevels.length} aggregated level(s), so this is not a measured zero-depth or partial-fill result.`
        : closingSideCorrupted
          ? `Unverified sanitized subset: ${fmtCountOpt(closingBook.discardedInvalidCount)} invalid/overflow ${concentration.closing_side} level(s) were discarded. Remaining sanitized levels cover ${baseWalk.coverage_pct}% (${fmtBaseOpt(baseWalk.filled_base_size)} of ${fmtBaseOpt(baseWalk.target_base_size)} ${snapshot.symbol}), which cannot be treated as authoritative complete-book coverage.`
          : !baseWalk.sanitized_subset_covers_position
            ? baseWalk.coverage_status === "ZERO_DEPTH"
              ? `Visible ${concentration.closing_side} book has zero resting liquidity; 100% (${fmtBaseOpt(baseWalk.target_base_size)} ${snapshot.symbol} / ~${fmtUsdOpt(baseWalk.unfilled_notional_usd_at_mark)}) remains unfilled.`
              : `Partial depth only: visible ${concentration.closing_side} book covers ${baseWalk.coverage_pct}% (${fmtBaseOpt(baseWalk.filled_base_size)} of ${fmtBaseOpt(baseWalk.target_base_size)} ${snapshot.symbol}), leaving ${baseWalk.unfilled_share_pct}% (${fmtBaseOpt(baseWalk.unfilled_base_size)} ${snapshot.symbol} / ~${fmtUsdOpt(baseWalk.unfilled_notional_usd_at_mark)} at mark) unfilled across all ${closingLevels.length} visible level(s).`
            : oppositeSideCorrupted
              ? `Closing-side ${concentration.closing_side} book is uncorrupted and covers 100% of the requested ${fmtBaseOpt(baseWalk.target_base_size)} ${snapshot.symbol} close across ${baseWalk.levels_consumed} level(s), but opposite-side ${oppositeBook.side} had ${fmtCountOpt(oppositeBook.discardedInvalidCount)} discarded/overflow level(s) — whole-book integrity is ${bookIntegrityStatus} and midpoint/spread metrics are suppressed.`
              : `Current visible ${concentration.closing_side} book covers 100% of the requested ${fmtBaseOpt(baseWalk.target_base_size)} ${snapshot.symbol} close ($${req.notional_usd.toLocaleString("en-US")} at mark) across ${baseWalk.levels_consumed} aggregated price level(s).`,
    },
    {
      key: "estimated_close_cost",
      label: "Estimated Close Cost (Spread + Book Walk + Taker Fee)",
      status: costStatus,
      headline_value: isCrossedOrLocked
        ? "SUPPRESSED (Crossed/Locked Book)"
        : isDegradedSanitized
          ? "SUPPRESSED (Degraded/Sanitized Book)"
          : baseWalkUnavailable
            ? `UNAVAILABLE (${baseWalk.measurement_reason})`
            : costBps !== null
              ? `${costBps} bps (${fmtUsdOpt(baseWalk.total_estimated_exit_friction_usd)})${baseWalk.is_partial_fill ? " · Filled Slice Only" : ""}`
              : "N/A",
      explanation: isCrossedOrLocked
        ? `Order-book integrity warning: snapshot is crossed or locked (best bid $${bestBid} >= best ask $${bestAsk}); mid-relative spread and exit-friction metrics are suppressed.`
        : isDegradedSanitized
          ? `Order-book integrity degraded (${discardedCountPhrase} discarded level(s)${orderbookSanitization.duplicate_overflow_detected ? ", overflow detected" : ""}): midpoint and spread-dependent close-cost metrics are suppressed because discarded levels could affect top-of-book. Unaffected closing-side VWAP ($${baseWalk.vwap_close_price ?? "N/A"}) and mark-relative deviation remain separately reported.`
          : baseWalkUnavailable
            ? `Estimated close cost unavailable (${baseWalk.measurement_reason}): ${walkUnavailableReasonPhrase}.`
            : baseWalk.is_partial_fill
              ? `Filled-slice estimate only (${baseWalk.coverage_pct}% filled; ${baseWalk.unfilled_share_pct}% unfilled tail excluded): includes ${baseWalk.close_cost_vs_mid_bps ?? "N/A"} bps book-walk & half-spread vs. mid plus Phoenix's verified ${baseWalk.estimated_taker_fee_bps ?? "N/A"} bps taker fee.`
              : `Includes ${baseWalk.close_cost_vs_mid_bps ?? "N/A"} bps estimated book-walk & half-spread vs. mid plus Phoenix's verified ${baseWalk.estimated_taker_fee_bps ?? "N/A"} bps taker fee.`,
    },
    {
      key: "book_concentration",
      label: "Order-Book Level Concentration",
      status: concStatus,
      headline_value:
        concentration.classification === "UNAVAILABLE_NUMERIC_OVERFLOW" ||
        concentration.top_3_levels_share_pct === null
          ? "Unavailable (numeric overflow)"
          : concentration.uniform_tick_grid_detected === true
            ? `Top 3 levels: ${concentration.top_3_levels_share_pct}% · Uniform 1-tick grid (${concentration.uniform_tick_grid_share_pct}%)`
            : `Top 3 levels: ${concentration.top_3_levels_share_pct}%`,
      explanation: concentration.rationale,
    },
    {
      key: "size_and_stress",
      label: "Size Sensitivity & Stress Fragility",
      status: stressStatus,
      headline_value: size2xHeadline,
      explanation: `Under a hypothetical ${req.side === "long" ? "-12%" : "+12%"} adverse shock with 50% thinner depth, ${sharpStressCoveragePhrase}${!sharpStressCostAvailable ? ", mid-relative stressed close cost is unavailable" : ` (est. close cost vs. mid: ${sharpStressCostBps} bps)`}, and illustrative single-position equity is ${fmtUsdOpt(sharpStress.stressed_estimated_equity_usd)}.`,
    },
    {
      key: "data_freshness",
      label: "Data Freshness & Provenance",
      status:
        orderbookSanitization.duplicate_overflow_detected ||
        orderbookSanitization.discarded_count_status === "OVERFLOW_OR_INVALID"
          ? "CRITICAL_RISK"
          : snapshot.data_freshness.freshness_status === "live" &&
              !hasSanitizationIssues &&
              !hasSlotSkewIssue
            ? "FAVORABLE"
            : "ELEVATED_RISK",
      headline_value: `${snapshot.data_freshness.freshness_status.toUpperCase()} · ${slotHeadlineLabel}${hasSlotSkewIssue ? ` · ${effectiveSlotSkew !== null ? `Skew ${effectiveSlotSkew} slots` : "Slot Skew Unavailable"}` : ""}${hasSanitizationIssues ? ` · ${orderbookSanitization.discarded_invalid_levels_count !== null ? `${orderbookSanitization.discarded_invalid_levels_count} Discarded` : "Discards Overflow/Unknown"}` : ""}`,
      explanation: `Read-only Phoenix snapshot fetched ${snapshot.data_freshness.fetched_at_utc} (${snapshot.data_freshness.age_seconds}s ago).${outputDataFreshness.upstream_warning ? ` ${outputDataFreshness.upstream_warning}` : ""}${orderbookSanitization.duplicate_overflow_detected ? ` Duplicate-price aggregation overflow detected across ${overflowCountPhrase}; discarded ${discardedCountPhrase} corrupted/invalid level(s).` : hasSanitizationIssues && !outputDataFreshness.upstream_warning?.includes("sanitization") ? ` Discarded ${discardedCountPhrase} invalid/zero-size order-book level(s)${discardedSideBreakdownPhrase}.` : ""}`,
    },
  ];

  const mainRisks: string[] = [];
  if (!markPriceValid) {
    mainRisks.push(
      "Invalid mark price (INVALID_MARK_PRICE): snapshot mark_price is non-finite or non-positive and is reported as null; target base size, coverage, and mark-dependent estimates are unavailable.",
    );
  }
  if (baseWalkUnavailable) {
    mainRisks.push(
      `Exit measurement unavailable (${baseWalk.measurement_reason}): ${walkUnavailableReasonPhrase}. Coverage and execution-cost estimates are reported as null rather than fabricated zero or partial depth.`,
    );
  }
  if (impliedLeverageReason === "IMPLIED_LEVERAGE_OVERFLOW") {
    mainRisks.push(
      "Implied leverage unavailable (IMPLIED_LEVERAGE_OVERFLOW): notional_usd / collateral_usd overflowed finite bounds and is reported as null rather than 0x.",
    );
  }
  if (collateralInputMode === "explicit_collateral" && upnlFactorInvalid) {
    mainRisks.push(
      "Invalid market uPnL credit factor: upnl_factor_bps is non-finite or outside [0, 10000]; effective unrealized PnL equity and baseline/stressed margin status are reported as unavailable (null) rather than silently defaulting to 100%.",
    );
  }
  if (baselineMmStatus === "BELOW_ILLUSTRATIVE_MM") {
    mainRisks.push(
      `Baseline margin breach at current mark (t=0): illustrative current equity (${fmtUsdOpt(currentEstimatedEquityUsd)}) is at or below illustrative single-position maintenance margin (${fmtUsdOpt(baselineMmUsd)}) before any stress shock (illustrative only; not a guaranteed Phoenix cross-margin liquidation check).`,
    );
  }
  if (marketLimits.exceeds_market_oi_cap === true) {
    if (marketLimits.open_interest_cap_status === "ZERO_CAP") {
      mainRisks.push(
        `Market-wide OI cap is zero: Phoenix's market-wide open-interest cap is 0 base lots, so this hypothetical position (${marketLimits.requested_base_lots} base lots) cannot be opened on Phoenix.`,
      );
    } else {
      mainRisks.push(
        `Exceeds Phoenix market-wide OI cap: hypothetical position (${marketLimits.requested_base_lots} base lots / ${fmtBaseOpt(marketLimits.requested_base_units_from_lots)} ${snapshot.symbol}) exceeds Phoenix's entire market-wide open-interest cap (${marketLimits.open_interest_cap_base_lots} base lots / ${fmtBaseOpt(marketLimits.open_interest_cap_base_units)} ${snapshot.symbol}, ~${fmtUsdOpt(marketLimits.open_interest_cap_usd_at_mark)} at current mark) shared across all traders and cannot be opened as a single position on Phoenix.`,
      );
    }
  } else if (marketLimits.open_interest_cap_status === "INVALID_OR_UNSAFE") {
    mainRisks.push(
      "Market OI-cap metadata unavailable: upstream openInterestCapBaseLots is malformed or exceeds safe integer precision; OI-cap comparison is reported as null.",
    );
  }
  if (marketLimits.tier_selection_status === "ABOVE_ALL_PUBLISHED_TIERS") {
    mainRisks.push(
      `Exceeds all published leverage-tier boundaries: hypothetical position (${marketLimits.requested_base_lots} base lots) exceeds the highest published maxSizeBaseLots tier boundary (${marketLimits.highest_published_tier_max_size_base_lots} base lots; reference leverage ${marketLimits.highest_published_tier_max_leverage}x). Active tier leverage and illustrative maintenance margin are reported as unavailable (null) rather than extrapolated.`,
    );
  } else if (
    marketLimits.tier_selection_status === "UNAVAILABLE_INVALID_METADATA"
  ) {
    mainRisks.push(
      "Invalid or ambiguous leverage-tier metadata: published leverage_tiers contain invalid entries or conflicting duplicate maxSizeBaseLots boundaries; active tier leverage and illustrative maintenance margin are reported as unavailable (null).",
    );
  } else if (
    marketLimits.tier_selection_status === "UNAVAILABLE_MISSING_METADATA"
  ) {
    mainRisks.push(
      "Leverage-tier metadata incomplete: cannot resolve an applicable leverage tier (empty leverage_tiers, missing/invalid baseLotsDecimals, or unavailable base lots); active tier leverage and illustrative maintenance margin are reported as unavailable (null).",
    );
  }
  if (marketLimits.leverage_exceeds_market_max === true) {
    mainRisks.push(
      `Requested leverage exceeds active tier maximum: requested/implied ${impliedLeverage}x leverage exceeds Phoenix's active tier maximum of ${marketLimits.active_tier_max_leverage}x for this position size (illustrative active-tier MMR ${marketLimits.active_tier_mmr_pct ?? "N/A"}%). Requested leverage is preserved un-clamped for analytical comparison.`,
    );
  }
  if (isCrossedOrLocked) {
    mainRisks.push(
      `Order-book integrity warning: snapshot is crossed or locked (best bid $${bestBid} >= best ask $${bestAsk}); mid-relative spread and exit-friction bps/USD are suppressed (mark-relative deviation reflects the independent mark feed only).`,
    );
  }
  if (orderbookSanitization.duplicate_overflow_detected) {
    mainRisks.push(
      `Order-book data corruption warning: duplicate-price aggregation overflow detected at ${overflowCountPhrase}; ${discardedCountPhrase} invalid/overflow level(s) were discarded before walking the book.`,
    );
  } else if (hasSanitizationIssues) {
    mainRisks.push(
      `Order-book sanitization notice: ${discardedCountPhrase} invalid or zero-size level(s)${discardedSideBreakdownPhrase} were discarded; displayed book depth excludes those entries.`,
    );
  }
  if (!baseWalkUnavailable && !baseWalk.sanitized_subset_covers_position) {
    mainRisks.push(
      baseWalk.coverage_status === "ZERO_DEPTH"
        ? `No closing book depth: current Phoenix ${concentration.closing_side} book has 0 visible resting liquidity (${fmtBaseOpt(baseWalk.target_base_size)} ${snapshot.symbol} / ~${fmtUsdOpt(baseWalk.unfilled_notional_usd_at_mark)} unfilled).`
        : `Insufficient visible order-book depth (partial fill only): current Phoenix ${concentration.closing_side} book covers ${baseWalk.coverage_pct}% (${fmtBaseOpt(baseWalk.filled_base_size)} ${snapshot.symbol}) and leaves ${baseWalk.unfilled_share_pct}% (${fmtBaseOpt(baseWalk.unfilled_base_size)} ${snapshot.symbol} / ~${fmtUsdOpt(baseWalk.unfilled_notional_usd_at_mark)} at mark) unfilled. Reported VWAP and friction apply only to the filled slice.`,
    );
  } else if (!baseWalkUnavailable && closingSideCorrupted) {
    mainRisks.push(
      `Unverified closing-side coverage: remaining sanitized ${concentration.closing_side} levels cover ${baseWalk.coverage_pct}%, but ${fmtCountOpt(closingBook.discardedInvalidCount)} invalid/overflow level(s) were discarded so complete-book coverage and midpoint/spread cannot be verified.`,
    );
  } else if (!baseWalkUnavailable && oppositeSideCorrupted) {
    mainRisks.push(
      `Opposite-side order-book corruption: ${fmtCountOpt(oppositeBook.discardedInvalidCount)} invalid/overflow ${oppositeBook.side} level(s) were discarded; closing-side ${concentration.closing_side} depth remains intact, but whole-book integrity is ${bookIntegrityStatus} and midpoint/spread metrics are suppressed.`,
    );
  }
  if (concOverflowed) {
    mainRisks.push(
      `Order-book aggregate numeric overflow: total visible ${concentration.closing_side} USD depth or concentration percentages exceeded finite numeric bounds and are reported as unavailable (null).`,
    );
  } else if (
    concentration.classification === "HIGH_TOP_LEVEL_CONCENTRATION" ||
    concentration.classification === "THIN_BOOK"
  ) {
    mainRisks.push(
      `Order-book concentration risk: top 3 ${concentration.closing_side} levels hold ${concentration.top_3_levels_share_pct}% of visible liquidity (${fmtUsdOpt(concentration.top_3_levels_usd)}).`,
    );
  }
  if (concentration.uniform_tick_grid_detected === true) {
    mainRisks.push(
      `Uniform 1-tick price-level grid detected: ${concentration.uniform_tick_grid_share_pct}% of visible closing ${concentration.closing_side} base depth sits in consecutive 1-tick uniform-size runs (largest run: ${concentration.largest_uniform_run_levels} levels). Public REST L2 data cannot identify independent makers or liquidity source; low Top-3 price-level share does not imply counterparty diversification.`,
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
  const stressScalingOverflowScenario = stressScenarios.find(
    (s) => s.stressed_measurement_reason === "STRESS_SCALING_OVERFLOW",
  );
  if (stressScalingOverflowScenario) {
    mainRisks.push(
      `Stress arithmetic overflow (${stressScalingOverflowScenario.label}): stressed price or depth scaling exceeded finite numeric bounds; stressed coverage and execution cost are reported as unavailable (null) rather than zero depth.`,
    );
  }
  const breachedStress = stressScenarios.find(
    (s) => s.illustrative_maintenance_margin.status === "BELOW_ILLUSTRATIVE_MM",
  );
  if (breachedStress) {
    mainRisks.push(
      `Margin fragility under stress: under the hypothetical ${breachedStress.label} (${breachedStress.assumptions.adverse_price_move_pct}% adverse move), illustrative single-position equity (${fmtUsdOpt(breachedStress.stressed_estimated_equity_usd)}) falls below the illustrative maintenance margin (${fmtUsdOpt(breachedStress.illustrative_maintenance_margin.estimated_maintenance_margin_usd)}).`,
    );
  }
  if (snapshot.data_freshness.freshness_status !== "live") {
    mainRisks.push(
      `Stale snapshot warning: data is served from cache (${snapshot.data_freshness.age_seconds}s old) due to upstream connectivity issues.`,
    );
  }
  if (effectiveSlotSkewWarning !== null) {
    mainRisks.push(effectiveSlotSkewWarning);
  }
  mainRisks.push(
    "Displayed book depth is not a guaranteed fill: resting Phoenix limit orders can cancel or reprice before execution.",
  );

  const sanitizationNote = orderbookSanitization.duplicate_overflow_detected
    ? ` Warning: duplicate-price overflow detected at ${overflowCountPhrase} (${discardedCountPhrase} invalid/overflow level(s) discarded).`
    : hasSanitizationIssues
      ? ` Note: ${discardedCountPhrase} invalid/zero-size order-book level(s) were discarded${discardedSideBreakdownPhrase}.`
      : "";

  const depthSummaryPhrase = `${fmtBaseOpt(concentration.total_visible_closing_base)} ${snapshot.symbol} / ${fmtUsdOpt(concentration.total_visible_closing_depth_usd)}`;

  const summary =
    (baseWalkUnavailable
      ? `${slotSummaryPrefix}, exit coverage and execution-cost estimates are unavailable (${baseWalk.measurement_reason}) because ${walkUnavailableReasonPhrase}. Visible ${concentration.closing_side} book depth (${depthSummaryPhrase} across ${closingLevels.length} level(s)) is not reported as zero depth or a partial fill.`
      : isCrossedOrLocked
        ? `${slotSummaryPrefix}, the order book is crossed or locked (best bid $${bestBid} >= best ask $${bestAsk}); mid-relative spread and exit-friction metrics are suppressed. Visible ${concentration.closing_side} depth (${depthSummaryPhrase}) covers ${baseWalk.coverage_pct}% of the requested ${fmtBaseOpt(baseWalk.target_base_size)} ${snapshot.symbol} ${req.side.toUpperCase()} close.`
        : closingSideCorrupted
          ? `${slotSummaryPrefix}, order-book integrity is ${bookIntegrityStatus} because ${fmtCountOpt(closingBook.discardedInvalidCount)} invalid/overflow ${concentration.closing_side} level(s) were discarded; midpoint and spread-dependent costs are suppressed. Remaining sanitized ${concentration.closing_side} levels (${depthSummaryPhrase}) cover ${baseWalk.coverage_pct}% of the requested ${fmtBaseOpt(baseWalk.target_base_size)} ${snapshot.symbol} ${req.side.toUpperCase()} close (unverified sanitized subset only, not authoritative full-book coverage).`
          : oppositeSideCorrupted
            ? `${slotSummaryPrefix}, closing-side ${concentration.closing_side} depth (${depthSummaryPhrase}) is uncorrupted and covers ${baseWalk.coverage_pct}% of the requested ${fmtBaseOpt(baseWalk.target_base_size)} ${snapshot.symbol} ${req.side.toUpperCase()} close (est. VWAP $${baseWalk.vwap_close_price ?? "N/A"}), but opposite-side ${oppositeBook.side} had ${fmtCountOpt(oppositeBook.discardedInvalidCount)} discarded/overflow level(s); whole-book integrity is ${bookIntegrityStatus} and midpoint/spread metrics are suppressed.`
            : baseWalk.sufficient_visible_depth
              ? `${slotSummaryPrefix}, visible ${concentration.closing_side} depth (${depthSummaryPhrase}) covers 100% of a hypothetical $${req.notional_usd.toLocaleString("en-US")} (${fmtBaseOpt(baseWalk.target_base_size)} ${snapshot.symbol}) ${req.side.toUpperCase()} close across ${baseWalk.levels_consumed} aggregated level(s), with an estimated VWAP close of $${baseWalk.vwap_close_price} and total estimated exit friction of ${baseWalk.total_estimated_exit_friction_bps ?? "N/A"} bps (${fmtUsdOpt(baseWalk.total_estimated_exit_friction_usd)}, including ${baseWalk.estimated_taker_fee_bps ?? "N/A"} bps taker fee). Displayed order-book depth does not guarantee realized fills.`
              : baseWalk.coverage_status === "ZERO_DEPTH"
                ? `${slotSummaryPrefix}, visible ${concentration.closing_side} depth is empty (0% coverage) — 100% of the hypothetical $${req.notional_usd.toLocaleString("en-US")} (${fmtBaseOpt(baseWalk.target_base_size)} ${snapshot.symbol}) ${req.side.toUpperCase()} close cannot be filled against resting levels.`
                : `${slotSummaryPrefix}, visible ${concentration.closing_side} depth (${depthSummaryPhrase}) covers only ${baseWalk.coverage_pct}% (${fmtBaseOpt(baseWalk.filled_base_size)} of ${fmtBaseOpt(baseWalk.target_base_size)} ${snapshot.symbol}) of a hypothetical $${req.notional_usd.toLocaleString("en-US")} ${req.side.toUpperCase()} close — leaving ${baseWalk.unfilled_share_pct}% (~${fmtUsdOpt(baseWalk.unfilled_notional_usd_at_mark)} at mark) unfilled across all ${closingLevels.length} visible level(s). Reported VWAP ($${baseWalk.vwap_close_price}) and friction reflect the filled slice only.`) +
    sanitizationNote;

  const buildMarketStatsContext = (
    stats: PerpsMarketStatsSummary,
  ): PerpsMarketStatsContext => {
    const isAvail = stats.available && stats.status === "available";
    const oraclePrice =
      isAvail &&
      typeof stats.oracle_price === "number" &&
      Number.isFinite(stats.oracle_price) &&
      stats.oracle_price > 0
        ? stats.oracle_price
        : null;
    const openInterestBase =
      isAvail &&
      typeof stats.open_interest_base === "number" &&
      Number.isFinite(stats.open_interest_base) &&
      stats.open_interest_base >= 0
        ? stats.open_interest_base
        : null;
    const dayVolumeBase =
      isAvail &&
      typeof stats.day_volume_base === "number" &&
      Number.isFinite(stats.day_volume_base) &&
      stats.day_volume_base >= 0
        ? stats.day_volume_base
        : null;
    const dayVolumeUsd =
      isAvail &&
      typeof stats.day_volume_usd === "number" &&
      Number.isFinite(stats.day_volume_usd) &&
      stats.day_volume_usd >= 0
        ? roundTo(stats.day_volume_usd, 2)
        : null;

    // Value open interest in USD at validated snapshot mark price (overflow-guarded, zero baseLotsDecimals scaling)
    const openInterestUsd =
      openInterestBase !== null && validMarkPrice !== null
        ? roundTo(openInterestBase * validMarkPrice, 2)
        : null;

    const validPositionBase =
      !baseSizeOverflowed && Number.isFinite(baseSize) && baseSize > 0
        ? baseSize
        : null;

    const positionPctOfOi =
      validPositionBase !== null &&
      openInterestBase !== null &&
      openInterestBase > 0
        ? roundTo((validPositionBase / openInterestBase) * 100, 2)
        : null;

    const positionPctOfDayVolume =
      isAvail &&
      typeof stats.day_volume_usd === "number" &&
      Number.isFinite(stats.day_volume_usd) &&
      stats.day_volume_usd > 0
        ? roundTo((req.notional_usd / stats.day_volume_usd) * 100, 2)
        : null;

    const capBaseUnits =
      marketLimits.open_interest_cap_status === "VALID" ||
      marketLimits.open_interest_cap_status === "ZERO_CAP"
        ? marketLimits.open_interest_cap_base_units
        : null;

    const currentMarketOiUtilizationPct =
      openInterestBase !== null && capBaseUnits !== null && capBaseUnits > 0
        ? roundTo((openInterestBase / capBaseUnits) * 100, 2)
        : null;

    const rawRemainingHeadroomBase =
      openInterestBase !== null && capBaseUnits !== null
        ? capBaseUnits - openInterestBase
        : Number.NaN;
    const remainingMarketOiHeadroomBase = Number.isFinite(
      rawRemainingHeadroomBase,
    )
      ? roundBaseMetric(Math.max(0, rawRemainingHeadroomBase))
      : null;

    const remainingMarketOiHeadroomUsd =
      remainingMarketOiHeadroomBase !== null && validMarkPrice !== null
        ? roundTo(remainingMarketOiHeadroomBase * validMarkPrice, 2)
        : null;

    return {
      available: isAvail,
      status: isAvail ? "available" : "unavailable",
      freshness_status: stats.freshness_status,
      fetched_at_utc: stats.fetched_at_utc,
      stats_timestamp_utc: stats.stats_timestamp_utc,
      oracle_price: oraclePrice,
      open_interest_base: openInterestBase,
      open_interest_usd: openInterestUsd,
      day_volume_base: dayVolumeBase,
      day_volume_usd: dayVolumeUsd,
      position_pct_of_open_interest: positionPctOfOi,
      position_pct_of_day_volume: positionPctOfDayVolume,
      current_market_oi_utilization_pct: currentMarketOiUtilizationPct,
      remaining_market_oi_headroom_base: remainingMarketOiHeadroomBase,
      remaining_market_oi_headroom_usd: remainingMarketOiHeadroomUsd,
      oi_headroom_scope_note: PERPS_OI_HEADROOM_SCOPE_NOTE,
      warning: stats.warning,
    };
  };

  const buildRecentFillsContext = (
    fills: PerpsRecentFillsSummary,
  ): PerpsRecentFillsContext => {
    const closingDirectionSide: "taker_sell" | "taker_buy" =
      req.side === "long" ? "taker_sell" : "taker_buy";

    // M4A-01 / ACC-01: Unknown/unverified direction must remain null (never converted to 0)
    // and empirical opposite-sign inference is never labeled as verified.
    const hasEmpiricalInference =
      fills.direction_inference_status === "EMPIRICAL_OPPOSITE_SIGN_INFERENCE" &&
      fills.market_order_count > 0 &&
      typeof fills.taker_sell_order_count === "number" &&
      Number.isSafeInteger(fills.taker_sell_order_count) &&
      fills.taker_sell_order_count >= 0 &&
      typeof fills.taker_buy_order_count === "number" &&
      Number.isSafeInteger(fills.taker_buy_order_count) &&
      fills.taker_buy_order_count >= 0;

    const effectiveDirectionInferenceStatus: PerpsFillsDirectionInferenceStatus =
      hasEmpiricalInference
        ? "EMPIRICAL_OPPOSITE_SIGN_INFERENCE"
        : fills.market_order_count === 0
          ? "NONE"
          : "UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION";

    const closingDirectionOrderCount: number | null = hasEmpiricalInference
      ? closingDirectionSide === "taker_sell"
        ? fills.taker_sell_order_count
        : fills.taker_buy_order_count
      : null;
    const oppositeDirectionOrderCount: number | null = hasEmpiricalInference
      ? closingDirectionSide === "taker_sell"
        ? fills.taker_buy_order_count
        : fills.taker_sell_order_count
      : null;

    const positionVsMaxRecentFillMultiple =
      fills.available &&
      fills.status === "available" &&
      typeof fills.max_market_order_usd === "number" &&
      Number.isFinite(fills.max_market_order_usd) &&
      fills.max_market_order_usd > 0
        ? roundTo(req.notional_usd / fills.max_market_order_usd, 2)
        : null;

    const positionVsMedianRecentFillMultiple =
      fills.available &&
      fills.status === "available" &&
      typeof fills.median_market_order_usd === "number" &&
      Number.isFinite(fills.median_market_order_usd) &&
      fills.median_market_order_usd > 0
        ? roundTo(req.notional_usd / fills.median_market_order_usd, 2)
        : null;

    const ctx: PerpsRecentFillsContext = {
      available: fills.available,
      status: fills.status,
      freshness_status: fills.freshness_status,
      fetched_at_utc: fills.fetched_at_utc,
      sample_limit: fills.sample_limit,
      has_more: fills.has_more,
      raw_fills_count: fills.raw_fills_count,
      discarded_rows_count: fills.discarded_rows_count,
      mixed_direction_tx_count: fills.mixed_direction_tx_count,
      direction_inference_status: effectiveDirectionInferenceStatus,
      signed_direction_convention_observed:
        fills.signed_direction_convention_observed,
      sign_convention_note:
        fills.sign_convention_note || PERPS_FILLS_SIGN_CONVENTION_NOTE,
      window_start_utc: fills.window_start_utc,
      window_end_utc: fills.window_end_utc,
      window_span_seconds: fills.window_span_seconds,
      closing_direction_taker_side: closingDirectionSide,
      closing_direction_order_count: closingDirectionOrderCount,
      opposite_direction_order_count: oppositeDirectionOrderCount,
      market_order_count: fills.market_order_count,
      median_market_order_usd: fills.median_market_order_usd,
      max_market_order_usd: fills.max_market_order_usd,
      total_market_order_volume_usd: fills.total_market_order_volume_usd,
      multi_level_sweep_count: fills.multi_level_sweep_count,
      max_observed_intra_tx_sweep_bps: hasEmpiricalInference
        ? fills.max_observed_intra_tx_sweep_bps
        : null,
      uncross_crank_fills_count: fills.uncross_crank_fills_count,
      uncross_crank_volume_usd: fills.uncross_crank_volume_usd,
      liquidation_fills_count: fills.liquidation_fills_count,
      liquidation_volume_usd: fills.liquidation_volume_usd,
      other_instruction_fills_count: fills.other_instruction_fills_count,
      position_vs_max_recent_fill_multiple: positionVsMaxRecentFillMultiple,
      position_vs_median_recent_fill_multiple:
        positionVsMedianRecentFillMultiple,
      top_recent_sweeps: fills.top_recent_sweeps.slice(0, 5).map((sweep) =>
        hasEmpiricalInference
          ? { ...sweep }
          : {
              ...sweep,
              taker_side: "unknown",
              touch_price: null,
              intra_tx_sweep_bps: null,
            },
      ),
      disclosure: PERPS_RECENT_FILLS_DISCLOSURE,
      warning: fills.warning,
    };

    // Enforce the strict < 3,072 UTF-8 byte ceiling on the engine context too
    const byteLen = () => Buffer.byteLength(JSON.stringify(ctx), "utf-8");
    while (ctx.top_recent_sweeps.length > 0 && byteLen() >= MAX_FILLS_SUMMARY_BYTES) {
      ctx.top_recent_sweeps.pop();
    }
    if (ctx.warning !== null && byteLen() >= MAX_FILLS_SUMMARY_BYTES) {
      const originalWarning = ctx.warning;
      const baseBytes = Buffer.byteLength(
        JSON.stringify({ ...ctx, warning: null }),
        "utf-8",
      );
      let budget = Math.max(0, MAX_FILLS_SUMMARY_BYTES - 1 - baseBytes);
      for (let i = 0; i < 8 && budget > 0; i++) {
        ctx.warning = truncateUtf8Safe(originalWarning, budget);
        if (byteLen() < MAX_FILLS_SUMMARY_BYTES) break;
        const over = byteLen() - (MAX_FILLS_SUMMARY_BYTES - 1);
        budget = Math.max(0, budget - Math.max(over, 8));
      }
      if (byteLen() >= MAX_FILLS_SUMMARY_BYTES) {
        ctx.warning = null;
      }
    }
    if (byteLen() >= MAX_FILLS_SUMMARY_BYTES) {
      ctx.fetched_at_utc = null;
    }

    return ctx;
  };

  const buildMarketCalendarContext = (
    calendar: PerpsMarketCalendarSummary,
  ): PerpsMarketCalendarContext => {
    const validState = (
      val: unknown,
    ): val is PhoenixMarketCalendarStateView =>
      val === "open" || val === "afterHours";
    const disclosure =
      typeof calendar.disclosure === "string" &&
      calendar.disclosure.trim().length > 0
        ? calendar.disclosure
        : PERPS_MARKET_CALENDAR_DISCLOSURE;
    const validFetchedAt =
      typeof calendar.fetched_at_utc === "string" &&
      parseStrictIso8601TimestampMs(calendar.fetched_at_utc) !== null
        ? calendar.fetched_at_utc
        : null;

    if (calendar.available === true && calendar.status === "available") {
      const validCurrentState = validState(calendar.current_state)
        ? calendar.current_state
        : null;
      const validCalendarId =
        typeof calendar.market_calendar_id === "string" &&
        calendar.market_calendar_id.trim().length > 0
          ? calendar.market_calendar_id.trim()
          : null;
      const validLoadedAt =
        typeof calendar.loaded_at_utc === "string" &&
        parseStrictIso8601TimestampMs(calendar.loaded_at_utc) !== null
          ? calendar.loaded_at_utc
          : null;
      const nextStateOk =
        calendar.next_market_state === null ||
        validState(calendar.next_market_state);
      const nextTransitionOk =
        calendar.utc_next_transition === null ||
        (typeof calendar.utc_next_transition === "string" &&
          parseStrictIso8601TimestampMs(calendar.utc_next_transition) !== null);
      const validFreshness: PerpsFreshnessStatus =
        calendar.freshness_status === "live" ||
        calendar.freshness_status === "stale"
          ? calendar.freshness_status
          : "unavailable";

      if (
        validCurrentState !== null &&
        validCalendarId !== null &&
        validLoadedAt !== null &&
        validFetchedAt !== null &&
        nextStateOk &&
        nextTransitionOk &&
        validFreshness !== "unavailable"
      ) {
        return {
          available: true,
          status: "available",
          freshness_status: validFreshness,
          fetched_at_utc: validFetchedAt,
          market_calendar_id: validCalendarId,
          loaded_at_utc: validLoadedAt,
          current_state: validCurrentState,
          next_market_state:
            calendar.next_market_state === null
              ? null
              : calendar.next_market_state,
          utc_next_transition:
            calendar.utc_next_transition === null
              ? null
              : calendar.utc_next_transition,
          disclosure,
          warning:
            typeof calendar.warning === "string" ? calendar.warning : null,
        };
      }

      // Fail closed if a direct caller supplied malformed calendar data marked available
      return {
        available: false,
        status: "unavailable",
        freshness_status: "unavailable",
        fetched_at_utc: null,
        market_calendar_id: null,
        loaded_at_utc: null,
        current_state: null,
        next_market_state: null,
        utc_next_transition: null,
        disclosure,
        warning:
          "Market calendar data failed structural validation and is reported as unavailable.",
      };
    }

    const neutralStatus: Exclude<PerpsMarketCalendarStatus, "available"> =
      calendar.status === "not_found" || calendar.status === "not_queried"
        ? calendar.status
        : "unavailable";

    return {
      available: false,
      status: neutralStatus,
      freshness_status: "unavailable",
      fetched_at_utc: neutralStatus === "not_found" ? validFetchedAt : null,
      market_calendar_id: null,
      loaded_at_utc: null,
      current_state: null,
      next_market_state: null,
      utc_next_transition: null,
      disclosure,
      warning: typeof calendar.warning === "string" ? calendar.warning : null,
    };
  };

  const marketCalendarContext =
    snapshot.market_calendar !== undefined
      ? buildMarketCalendarContext(snapshot.market_calendar)
      : undefined;

  if (
    marketCalendarContext !== undefined &&
    marketCalendarContext.available &&
    marketCalendarContext.current_state === "afterHours"
  ) {
    mainRisks.push(
      `Market calendar session is afterHours (${marketCalendarContext.market_calendar_id ?? "calendar"}): Phoenix documents tightened mark-price movement bounds during afterHours/internal-pricing periods relative to regular session hours.${marketCalendarContext.utc_next_transition ? ` Next scheduled transition: ${marketCalendarContext.utc_next_transition}.` : ""}`,
    );
  }

  const result: PerpsExitAssessmentResult = {
    schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
    assessment_kind: "PERPS_EXIT_INTELLIGENCE",
    source: "PHOENIX_PERPS_PUBLIC_REST_API",
    read_only: true,
    execution_verified: false,
    market: snapshot.market,
    market_context: {
      symbol: snapshot.symbol,
      mark_price: validMarkPrice,
      mark_price_reason: markPriceReason,
      mark_price_slot: validMarkPriceSlot,
      orderbook_slot: validOrderbookSlot,
      best_bid: bestBid,
      best_ask: bestAsk,
      mid_price: guardedMidPrice,
      spread_bps: guardedSpreadBps,
      book_integrity_status: bookIntegrityStatus,
      closing_side_depth_integrity: closingSideDepthIntegrity,
      opposite_side_corrupted: oppositeSideCorrupted,
      orderbook_sanitization: orderbookSanitization,
      funding: snapshot.funding,
      risk_parameters: sanitizedRiskParameters,
    },
    data_freshness: outputDataFreshness,
    position: {
      side: req.side,
      closing_action: req.side === "long" ? "SELL_INTO_BIDS" : "BUY_FROM_ASKS",
      notional_usd: roundTo(req.notional_usd, 2) ?? req.notional_usd,
      base_size: baseSizeOverflowed ? null : roundBaseMetric(baseSize),
      base_size_reason: baseSizeReason,
      entry_price: roundedEntryPrice,
      entry_price_assumed_mark: entryAssumedMark,
      collateral_input_mode: collateralInputMode,
      collateral_usd: roundTo(collateralUsd, 2) ?? collateralUsd,
      current_estimated_equity_usd: currentEstimatedEquityUsd,
      implied_leverage: impliedLeverage,
      implied_leverage_reason: impliedLeverageReason,
      collateral_assumption_note: collateralNote,
      current_unrealized_pnl_usd: currentUnrealizedPnl,
      baseline_illustrative_mm: baselineIllustrativeMm,
      illustrative_single_position_liquidation_price:
        illustrativeLiquidationPrice,
      market_limits: marketLimits,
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

  if (snapshot.market_stats !== undefined) {
    result.market_stats_context = buildMarketStatsContext(
      snapshot.market_stats,
    );
  }
  if (snapshot.recent_fills !== undefined) {
    result.recent_fills_context = buildRecentFillsContext(
      snapshot.recent_fills,
    );
  }
  if (marketCalendarContext !== undefined) {
    result.market_calendar_context = marketCalendarContext;
  }

  return result;
}
