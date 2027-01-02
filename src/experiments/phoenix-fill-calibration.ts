import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { walkOrderBookForClose } from "../perps/exit-engine.js";
import {
  RECENT_FILLS_SAMPLE_LIMIT,
  parseStrictFillDecimal,
  parseStrictFillTimestampMs,
} from "../perps/fills-analyzer.js";
import {
  PhoenixUpstreamError,
  assertReadOnlyPhoenixEndpoint,
  createDefaultIPv4Transport,
  matchesCanonicalPhoenixSymbol,
  type PhoenixTransport,
} from "../perps/phoenix-client.js";
import {
  PERPS_FILLS_SIGN_CONVENTION_NOTE,
  PHOENIX_PERPS_BASE_URL,
  PhoenixFillsResponseSchema,
  PhoenixLatestMarketStatsResponseSchema,
  PhoenixMarketSymbolSchema,
  PhoenixMarketsResponseSchema,
  PhoenixOrderbookResponseSchema,
  computeTopOfBookMetrics,
  normalizeOrderbookLevelsWithDiagnostics,
  parseJsSafeUint64TimestampMs,
  safeRoundFinite,
  type PerpsFillsDirectionInferenceStatus,
  type PhoenixFillRecord,
  type PhoenixMarket,
} from "../perps/phoenix.schema.js";
import {
  AtomicHttpAttemptBudget,
  BudgetExceededError,
  SecurityGuardrailError,
  redactSecrets,
} from "../providers/jupiter.js";
import {
  SPIKE02E_CSV_COLUMNS,
  SPIKE02E_CSV_COLUMN_COUNT,
  SPIKE02E_DEFAULT_MAX_BRACKET_SPAN_MS,
  SPIKE02E_DEFAULT_MAX_CLOCK_PROBE_SPREAD_MS,
  SPIKE02E_DEFAULT_MAX_MID_DRIFT_BPS,
  SPIKE02E_EXPERIMENT_ID,
  SPIKE02E_LIVE_AUTH_FLAG,
  SPIKE02E_MIN_CLOCK_UNCERTAINTY_MS,
  SPIKE02E_MIN_SAMPLE_SUFFICIENCY_N,
  SPIKE02E_NOTIONAL_BUCKETS,
  SPIKE02E_PERMITTED_CSV_FILENAME,
  SPIKE02E_PERMITTED_JSON_FILENAME,
  SPIKE02E_SCHEMA_VERSION,
  Spike02ECalibrationArtifactSchema,
  Spike02EClockOffsetProbeSchema,
  Spike02EConfigSchema,
  Spike02EMarketMetadataSchema,
  Spike02ERawL2SnapshotSchema,
  validateSpike02ECsvArtifact,
  type Spike02EBucketStats,
  type Spike02ECalibrationArtifact,
  type Spike02EClockCalibrationSummary,
  type Spike02EClockOffsetProbe,
  type Spike02EConfig,
  type Spike02EDeduplicationSummary,
  type Spike02EExcludedOrQuarantinedRecord,
  type Spike02EGroupedFillTx,
  type Spike02EMarketMetadata,
  type Spike02ENotionalBucket,
  type Spike02EPairedObservation,
  type Spike02ERawL2Snapshot,
} from "../schemas/spike02e.schema.js";
import {
  SequentialRateLimiter,
  defaultSleep,
  isTransientHttpStatus,
} from "../utils/rate-limit.js";
import { escapeCsvCell } from "./quote-validation.js";

/**
 * Offline Prospective Paired Book-to-Fill Calibration Engine (Spike 02E / M5-C).
 *
 * Scientific & security boundaries:
 * - Strictly read-only HTTPS GET against already-allowlisted Phoenix REST routes
 *   on `https://perp-api.phoenix.trade` (zero WebSockets, zero Solana RPC, zero
 *   wallet/signing/execution paths, zero new dependencies).
 * - Strictly prospective pairing only: never compares past fills against
 *   unrelated later order books.
 * - Because Phoenix `OrderbookView` exposes Solana `slot` without a server
 *   timestamp while `FillRecord` exposes server `timestamp` without a Solana
 *   `slot`, causality relies on explicit `/stats/latest.timestamp_ms` clock
 *   offset calibration (`delta_clock = phoenix_server_ms - local_utc_ms`) with
 *   a conservative uncertainty guard (`>= 250 ms` minimum floor). When clock
 *   probes are absent or inconsistent, pairing fails closed and NEVER silently
 *   falls back to unadjusted local timestamps.
 * - Applies the exact `EMPIRICAL_OPPOSITE_SIGN_INFERENCE` direction rule from
 *   `src/perps/fills-analyzer.ts` and never assumes contractual Phoenix quantity
 *   sign semantics.
 * - Enforces explicit `--authorize-live-spike02e` CLI authorization, atomic
 *   non-resetting HTTP attempt budgets, and hard file-isolation guards protecting
 *   all 18 Spike 01–02D datasets and SQLite files.
 */

const PROTECTED_IMMUTABLE_FILENAMES = new Set<string>([
  "quotes.json",
  "quotes.csv",
  "spike02a_quotes.json",
  "spike02a_quotes.csv",
  "spike02a_brackets.json",
  "spike02a_brackets.csv",
  "spike02b_quotes.json",
  "spike02b_quotes.csv",
  "spike02b_brackets.json",
  "spike02b_brackets.csv",
  "spike02d_jup_quotes.json",
  "spike02d_jup_quotes.csv",
  "spike02d_jup_brackets.json",
  "spike02d_jup_brackets.csv",
  "spike02d_ray_quotes.json",
  "spike02d_ray_quotes.csv",
  "spike02d_ray_brackets.json",
  "spike02d_ray_brackets.csv",
  "exitiq_mvp.sqlite",
  "exitiq_mvp.sqlite-wal",
  "exitiq_mvp.sqlite-shm",
]);

const PERMITTED_SPIKE02E_OUTPUT_BASENAMES = new Set<string>([
  SPIKE02E_PERMITTED_JSON_FILENAME,
  SPIKE02E_PERMITTED_CSV_FILENAME,
]);

export const MAX_LIVE_HTTP_ATTEMPTS = 200 as const;
export const MAX_LIVE_POLLS = 150 as const;
export const MIN_LIVE_HTTP_ATTEMPTS = 4 as const;
export const DEFAULT_LIVE_POLLS = 10 as const;
export const DEFAULT_LIVE_HTTP_ATTEMPTS = 30 as const;

const CSV_FORMULA_TRIGGER_PATTERN = /^[\t\r]|^[\s\uFEFF\xA0]*[=+\-@]/;

/**
 * Neutralizes spreadsheet formula injection on untrusted string CSV cells
 * without altering legitimate numeric columns.
 * Prefixes cells starting with `=`, `+`, `-`, `@`, TAB, CR, or leading
 * whitespace followed by a formula trigger with a single quote (`'`).
 */
export function neutralizeCsvFormulaString(value: string): string {
  if (CSV_FORMULA_TRIGGER_PATTERN.test(value)) {
    return `'${value}`;
  }
  return value;
}

/**
 * Rounds strictly positive finite financial metrics (such as USD notionals and
 * VWAP prices) while preserving positive precision for sub-cent micro-fills or
 * micro-priced assets so display rounding never turns valid positive inputs into 0.
 * Do NOT use for signed error metrics.
 */
export function roundPositiveMetric(
  value: number,
  decimals: number,
): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  const rounded = safeRoundFinite(value, decimals);
  if (rounded !== null && rounded > 0) {
    return rounded;
  }
  const precise = Number(value.toPrecision(6));
  if (Number.isFinite(precise) && precise > 0) {
    return precise;
  }
  return value;
}

export function assertExplicitSpike02ELiveAuthFlag(
  argv: readonly string[],
): void {
  if (!argv.includes(SPIKE02E_LIVE_AUTH_FLAG)) {
    throw new SecurityGuardrailError(
      `Refusing live Spike 02E execution without explicit authorization flag "${SPIKE02E_LIVE_AUTH_FLAG}"`,
    );
  }
}

/**
 * Hard output-path isolation and traversal guard.
 * - Rejects null bytes, POSIX/Windows `..` traversal segments, and percent-encoded traversal.
 * - Blocks all 18 preserved Spike 01–02D filenames, any SQLite/DB path, and Phase 2 reports.
 * - Permits ONLY `spike02e_phoenix_calibration.json` and
 *   `spike02e_phoenix_calibration.csv` basenames.
 * - When `options.allowedDir` is provided (enforced in live CLI as `resolve(process.cwd(), "data")`),
 *   verifies resolved path containment as an exact direct child of `allowedDir`.
 */
export function assertIsolatedSpike02EOutputPath(
  outputPath: string,
  options?: { allowedDir?: string },
): void {
  if (typeof outputPath !== "string" || outputPath.trim().length === 0) {
    throw new SecurityGuardrailError(
      "Spike 02E output path must be a non-empty string",
    );
  }
  if (outputPath.includes("\0")) {
    throw new SecurityGuardrailError(
      "Spike 02E output path must not contain null bytes",
    );
  }
  if (
    /(?:^|[\\/])\.\.(?:$|[\\/])/.test(outputPath) ||
    /%2e%2e/i.test(outputPath) ||
    /%2f|%5c/i.test(outputPath)
  ) {
    throw new SecurityGuardrailError(
      `Spike 02E output path "${outputPath}" contains forbidden path-traversal sequences`,
    );
  }

  const lowerFull = outputPath.toLowerCase();
  const base = basename(outputPath).toLowerCase();
  if (
    PROTECTED_IMMUTABLE_FILENAMES.has(base) ||
    base.endsWith(".sqlite") ||
    base.endsWith(".sqlite-wal") ||
    base.endsWith(".sqlite-shm") ||
    base.endsWith(".db") ||
    lowerFull.includes("technical_spike_02e_calibration_results.md")
  ) {
    throw new SecurityGuardrailError(
      `Spike 02E output path "${outputPath}" conflicts with a protected dataset, SQLite database, or prohibited Phase 1 report`,
    );
  }
  if (!PERMITTED_SPIKE02E_OUTPUT_BASENAMES.has(base)) {
    throw new SecurityGuardrailError(
      `Spike 02E output basename "${base}" is not permitted; allowed basenames are strictly "${SPIKE02E_PERMITTED_JSON_FILENAME}" and "${SPIKE02E_PERMITTED_CSV_FILENAME}"`,
    );
  }

  if (options?.allowedDir !== undefined) {
    if (
      typeof options.allowedDir !== "string" ||
      options.allowedDir.trim().length === 0 ||
      options.allowedDir.includes("\0")
    ) {
      throw new SecurityGuardrailError(
        "Spike 02E allowedDir must be a valid non-empty directory path",
      );
    }
    const resolvedDir = resolve(options.allowedDir);
    const resolvedTarget = resolve(resolvedDir, outputPath);
    const rel = relative(resolvedDir, resolvedTarget);
    if (
      rel === "" ||
      rel.startsWith("..") ||
      isAbsolute(rel) ||
      rel.includes("/") ||
      rel.includes("\\") ||
      !PERMITTED_SPIKE02E_OUTPUT_BASENAMES.has(rel.toLowerCase())
    ) {
      throw new SecurityGuardrailError(
        `Spike 02E output path "${outputPath}" escapes authorized output directory "${resolvedDir}"`,
      );
    }
  }
}

export function buildDefaultSpike02EConfig(
  overrides: Partial<Spike02EConfig> = {},
): Spike02EConfig {
  return Spike02EConfigSchema.parse({
    max_bracket_span_ms:
      overrides.max_bracket_span_ms ?? SPIKE02E_DEFAULT_MAX_BRACKET_SPAN_MS,
    max_mid_drift_bps:
      overrides.max_mid_drift_bps ?? SPIKE02E_DEFAULT_MAX_MID_DRIFT_BPS,
    min_clock_uncertainty_ms:
      overrides.min_clock_uncertainty_ms ?? SPIKE02E_MIN_CLOCK_UNCERTAINTY_MS,
    max_clock_probe_spread_ms:
      overrides.max_clock_probe_spread_ms ??
      SPIKE02E_DEFAULT_MAX_CLOCK_PROBE_SPREAD_MS,
    min_sample_sufficiency_n:
      overrides.min_sample_sufficiency_n ?? SPIKE02E_MIN_SAMPLE_SUFFICIENCY_N,
  });
}

/**
 * Deterministic R-7 linear-interpolation quantile (matching NumPy/R/Excel default).
 */
export function computeQuantileR7(
  sortedAscending: readonly number[],
  p: number,
): number | null {
  const n = sortedAscending.length;
  if (n === 0 || !Number.isFinite(p) || p < 0 || p > 1) return null;
  if (n === 1) {
    const only = sortedAscending[0]!;
    return Number.isFinite(only) ? only : null;
  }
  const h = (n - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  const vLo = sortedAscending[lo]!;
  const vHi = sortedAscending[hi]!;
  if (!Number.isFinite(vLo) || !Number.isFinite(vHi)) return null;
  const val = lo === hi ? vLo : vLo + (h - lo) * (vHi - vLo);
  return Number.isFinite(val) ? val : null;
}

/**
 * Estimates `delta_clock = phoenix_server_ms - local_utc_ms` and conservative
 * causality uncertainty around the rounded center `delta_clock_ms`:
 *   `maxDeviationFromMedian = max(|maxDelta - delta_clock_ms|, |delta_clock_ms - minDelta|)`
 *   `u_clock = max(minFloor, ceil(maxDeviationFromMedian + maxHalfRtt))`
 *
 * This guarantees `[delta_clock_ms - u_clock, delta_clock_ms + u_clock]`
 * conservatively covers `[minDelta - maxHalfRtt, maxDelta + maxHalfRtt]` for
 * arbitrary skewed multi-probe distributions as well as symmetric probe sets.
 *
 * Fails closed (`available: false`) whenever:
 * - Zero valid probes are provided (`UNAVAILABLE_NO_PROBES`),
 * - Valid probe count is below `minRequiredProbes` (`UNAVAILABLE_INSUFFICIENT_PROBES`), or
 * - Probe spread `max(delta) - min(delta)` exceeds `maxClockProbeSpreadMs`
 *   (`UNAVAILABLE_INCONSISTENT_PROBES`).
 *
 * NEVER silently falls back to unadjusted local timestamps (`delta_clock = 0`).
 */
export function estimateClockOffsetFromProbes(
  rawProbes: readonly Spike02EClockOffsetProbe[],
  options?: {
    minUncertaintyFloorMs?: number;
    maxProbeSpreadMs?: number;
    minRequiredProbes?: number;
  },
): Spike02EClockCalibrationSummary {
  const floorMs = Math.max(
    SPIKE02E_MIN_CLOCK_UNCERTAINTY_MS,
    options?.minUncertaintyFloorMs ?? SPIKE02E_MIN_CLOCK_UNCERTAINTY_MS,
  );
  const maxSpreadMs =
    options?.maxProbeSpreadMs ?? SPIKE02E_DEFAULT_MAX_CLOCK_PROBE_SPREAD_MS;
  const minRequiredProbes =
    options?.minRequiredProbes !== undefined &&
    Number.isInteger(options.minRequiredProbes) &&
    options.minRequiredProbes >= 1
      ? options.minRequiredProbes
      : 1;

  const validProbes: Spike02EClockOffsetProbe[] = [];
  for (const probe of rawProbes) {
    const parsed = Spike02EClockOffsetProbeSchema.safeParse(probe);
    if (parsed.success) {
      validProbes.push(parsed.data);
    }
  }

  const monotonicNote =
    "Probe RTT is measured using a monotonic clock when live-collected (preventing negative RTT on NTP steps) and anchored to UTC request_started_ms to compute local_midpoint_ms = request_started_ms + rtt_ms / 2.";

  if (validProbes.length === 0) {
    return {
      available: false,
      status: "UNAVAILABLE_NO_PROBES",
      probe_count: 0,
      min_required_probes: minRequiredProbes,
      delta_clock_ms: null,
      uncertainty_guard_ms: null,
      max_deviation_from_median_ms: null,
      probe_half_range_ms: null,
      max_half_rtt_ms: null,
      min_uncertainty_floor_ms: SPIKE02E_MIN_CLOCK_UNCERTAINTY_MS,
      sign_convention: "phoenix_server_ms - local_utc_ms",
      monotonic_note: monotonicNote,
      reason:
        "No valid Phoenix server clock-offset probes available; refusing to fall back to unadjusted local timestamps.",
    };
  }

  const deltas = validProbes
    .map((p) => p.estimated_delta_clock_ms)
    .sort((a, b) => a - b);
  const minDelta = deltas[0]!;
  const maxDelta = deltas[deltas.length - 1]!;
  const spreadMs = maxDelta - minDelta;
  const halfRangeMs = spreadMs / 2;
  const maxHalfRttMs = Math.max(...validProbes.map((p) => p.rtt_ms)) / 2;

  if (validProbes.length < minRequiredProbes) {
    return {
      available: false,
      status: "UNAVAILABLE_INSUFFICIENT_PROBES",
      probe_count: validProbes.length,
      min_required_probes: minRequiredProbes,
      delta_clock_ms: null,
      uncertainty_guard_ms: null,
      max_deviation_from_median_ms: null,
      probe_half_range_ms: safeRoundFinite(halfRangeMs, 2),
      max_half_rtt_ms: safeRoundFinite(maxHalfRttMs, 2),
      min_uncertainty_floor_ms: SPIKE02E_MIN_CLOCK_UNCERTAINTY_MS,
      sign_convention: "phoenix_server_ms - local_utc_ms",
      monotonic_note: monotonicNote,
      reason: `Captured only ${validProbes.length} valid clock-offset probe(s); at least ${minRequiredProbes} probes are required to verify clock-drift stability before strict pairing.`,
    };
  }

  if (!Number.isFinite(spreadMs) || spreadMs > maxSpreadMs) {
    return {
      available: false,
      status: "UNAVAILABLE_INCONSISTENT_PROBES",
      probe_count: validProbes.length,
      min_required_probes: minRequiredProbes,
      delta_clock_ms: null,
      uncertainty_guard_ms: null,
      max_deviation_from_median_ms: null,
      probe_half_range_ms: safeRoundFinite(halfRangeMs, 2),
      max_half_rtt_ms: safeRoundFinite(maxHalfRttMs, 2),
      min_uncertainty_floor_ms: SPIKE02E_MIN_CLOCK_UNCERTAINTY_MS,
      sign_convention: "phoenix_server_ms - local_utc_ms",
      monotonic_note: monotonicNote,
      reason: `Clock-offset probe spread (${Math.round(spreadMs)} ms) exceeds maximum consistency threshold (${maxSpreadMs} ms); refusing to pair with unreliable clock offset.`,
    };
  }

  const rawMedianDelta = computeQuantileR7(deltas, 0.5);
  if (rawMedianDelta === null || !Number.isFinite(rawMedianDelta)) {
    return {
      available: false,
      status: "UNAVAILABLE_INCONSISTENT_PROBES",
      probe_count: validProbes.length,
      min_required_probes: minRequiredProbes,
      delta_clock_ms: null,
      uncertainty_guard_ms: null,
      max_deviation_from_median_ms: null,
      probe_half_range_ms: null,
      max_half_rtt_ms: safeRoundFinite(maxHalfRttMs, 2),
      min_uncertainty_floor_ms: SPIKE02E_MIN_CLOCK_UNCERTAINTY_MS,
      sign_convention: "phoenix_server_ms - local_utc_ms",
      monotonic_note: monotonicNote,
      reason: "Median clock offset calculation yielded a non-finite value.",
    };
  }

  // Use the actual rounded delta_clock_ms as the center of the uncertainty interval
  // so rounding never shrinks conservative coverage of any observed probe offset.
  const roundedDeltaClockMs =
    safeRoundFinite(rawMedianDelta, 2) ?? rawMedianDelta;
  const maxDeviationFromMedianMs = Math.max(
    Math.abs(maxDelta - roundedDeltaClockMs),
    Math.abs(roundedDeltaClockMs - minDelta),
  );
  const conservativeUncertainty = Math.max(
    floorMs,
    Math.ceil(maxDeviationFromMedianMs + maxHalfRttMs),
  );

  return {
    available: true,
    status: "VALID",
    probe_count: validProbes.length,
    min_required_probes: minRequiredProbes,
    delta_clock_ms: roundedDeltaClockMs,
    uncertainty_guard_ms: conservativeUncertainty,
    max_deviation_from_median_ms: safeRoundFinite(maxDeviationFromMedianMs, 2),
    probe_half_range_ms: safeRoundFinite(halfRangeMs, 2),
    max_half_rtt_ms: safeRoundFinite(maxHalfRttMs, 2),
    min_uncertainty_floor_ms: SPIKE02E_MIN_CLOCK_UNCERTAINTY_MS,
    sign_convention: "phoenix_server_ms - local_utc_ms",
    monotonic_note: monotonicNote,
    reason: null,
  };
}

export function classifyNotionalBucket(
  notionalUsd: number,
): Spike02ENotionalBucket {
  if (
    typeof notionalUsd !== "number" ||
    !Number.isFinite(notionalUsd) ||
    notionalUsd <= 0
  ) {
    throw new RangeError(
      `Executed notional USD must be a finite positive number; received ${String(notionalUsd)}`,
    );
  }
  if (notionalUsd < 1_000) return "UNDER_1K";
  if (notionalUsd < 10_000) return "1K_TO_10K";
  if (notionalUsd < 50_000) return "10K_TO_50K";
  return "GTE_50K";
}

export function computeBucketStatistics(
  populationKey: "STRICT_OVERALL" | Spike02ENotionalBucket,
  observations: readonly Spike02EPairedObservation[],
): Spike02EBucketStats {
  const n = observations.length;
  const sufficiency =
    n >= SPIKE02E_MIN_SAMPLE_SUFFICIENCY_N
      ? ("SUFFICIENT" as const)
      : ("INSUFFICIENT_SAMPLE" as const);

  if (n === 0) {
    return {
      population_key: populationKey,
      sample_count: 0,
      sample_sufficiency_status: sufficiency,
      min_required_n: SPIKE02E_MIN_SAMPLE_SUFFICIENCY_N,
      signed_mean_error_bps: null,
      signed_median_error_bps: null,
      mae_bps: null,
      p25_bps: null,
      p75_bps: null,
      iqr_bps: null,
      p95_abs_error_bps: null,
      fraction_under_predicted: null,
      fraction_over_predicted: null,
    };
  }

  const errors: number[] = [];
  for (let i = 0; i < observations.length; i++) {
    const eps = observations[i]!.epsilon_mid_bps;
    if (typeof eps !== "number" || !Number.isFinite(eps)) {
      throw new RangeError(
        `Observation at index ${i} has non-finite epsilon_mid_bps (${String(eps)})`,
      );
    }
    errors.push(eps);
  }
  errors.sort((a, b) => a - b);
  const absErrors = errors.map((e) => Math.abs(e)).sort((a, b) => a - b);

  const sumSigned = errors.reduce((acc, v) => acc + v, 0);
  const sumAbs = absErrors.reduce((acc, v) => acc + v, 0);
  if (!Number.isFinite(sumSigned) || !Number.isFinite(sumAbs)) {
    throw new RangeError(
      "Statistical error summation overflowed finite numeric bounds",
    );
  }

  const p25 = computeQuantileR7(errors, 0.25);
  const median = computeQuantileR7(errors, 0.5);
  const p75 = computeQuantileR7(errors, 0.75);
  const p95Abs = computeQuantileR7(absErrors, 0.95);
  if (p25 === null || median === null || p75 === null || p95Abs === null) {
    throw new RangeError(
      "Statistical quantile calculation produced a non-finite result",
    );
  }
  const iqr = Math.max(0, p75 - p25);

  let underCount = 0;
  let overCount = 0;
  for (const e of errors) {
    if (e > 0) underCount += 1;
    else if (e < 0) overCount += 1;
  }

  return {
    population_key: populationKey,
    sample_count: n,
    sample_sufficiency_status: sufficiency,
    min_required_n: SPIKE02E_MIN_SAMPLE_SUFFICIENCY_N,
    signed_mean_error_bps: safeRoundFinite(sumSigned / n, 4),
    signed_median_error_bps: safeRoundFinite(median, 4),
    mae_bps: safeRoundFinite(sumAbs / n, 4),
    p25_bps: safeRoundFinite(p25, 4),
    p75_bps: safeRoundFinite(p75, 4),
    iqr_bps: safeRoundFinite(iqr, 4),
    p95_abs_error_bps: safeRoundFinite(p95Abs, 4),
    fraction_under_predicted: safeRoundFinite(underCount / n, 4),
    fraction_over_predicted: safeRoundFinite(overCount / n, 4),
  };
}

interface ContaminationEvent {
  transaction_signature: string | null;
  instruction_type: string;
  earliest_ms: number;
  latest_ms: number;
  timestamp_utc: string;
}

export interface DeduplicateAndGroupResult {
  groupedMarketOrders: Spike02EGroupedFillTx[];
  contaminationEvents: ContaminationEvent[];
  rejectedRecords: Spike02EExcludedOrQuarantinedRecord[];
  directionInferenceStatus: PerpsFillsDirectionInferenceStatus;
  deduplicationSummary: Spike02EDeduplicationSummary;
}

/**
 * Poll-aware deduplication and transaction grouping across one or more
 * `/v1/trades/{symbol}/fills` polling windows.
 *
 * - Within each individual poll, legitimate identical 6-tuple maker fills
 *   (e.g., two 10 SOL resting maker fills at the same price within one tx)
 *   receive distinct within-poll occurrence indices (`baseKey#0`, `baseKey#1`, ...)
 *   so multiplicity is preserved rather than silently deleted.
 * - Across overlapping polls, repeated observations matching `(6-tuple, occurrenceIdx)`
 *   are deduplicated without double counting while still capturing higher
 *   multiplicity introduced in later polls.
 * - Records EVERY valid-timestamp book-consuming or anomalous event on the same
 *   market (including non-`PlaceMarketOrder` fills such as `PlaceLimitOrder`,
 *   `UncrossCrank`, `LiquidateViaMarketOrder`, unknown instructions, and
 *   rejected mixed-direction/overflowed/invalid `PlaceMarketOrder` events) in
 *   `contaminationEvents` so overlapping brackets are quarantined. Never invents
 *   timestamps when a row's timestamp is invalid.
 */
export function deduplicateAndGroupPhoenixFillPolls(
  polls: readonly (readonly PhoenixFillRecord[])[],
  canonicalSymbol: string,
  options?: {
    anyPollHasMore?: boolean;
    hasPaginationMetadata?: boolean;
  },
): DeduplicateAndGroupResult {
  const seenKeys = new Set<string>();
  let rawFillRowsReceived = 0;
  let duplicateRowsRemoved = 0;
  let invalidRowsRejected = 0;
  let uniqueValidRows = 0;
  const rejectedRecords: Spike02EExcludedOrQuarantinedRecord[] = [];
  const contaminationEvents: ContaminationEvent[] = [];

  interface ValidMarketFillRow {
    txSig: string;
    baseQty: number;
    quoteQty: number;
    price: number;
    tsMs: number;
    tsUtc: string;
  }

  const validMarketRows: ValidMarketFillRow[] = [];

  for (let pollIdx = 0; pollIdx < polls.length; pollIdx++) {
    const pollRows = polls[pollIdx] ?? [];
    const pollOccurrenceCounts = new Map<string, number>();

    for (let i = 0; i < pollRows.length; i++) {
      rawFillRowsReceived += 1;
      const row = pollRows[i]!;
      const rowTag = `p${pollIdx}-r${i}`;

      if (
        typeof row !== "object" ||
        row === null ||
        typeof row.transactionSignature !== "string" ||
        row.transactionSignature.trim().length === 0 ||
        typeof row.instructionType !== "string" ||
        row.instructionType.trim().length === 0 ||
        typeof row.marketSymbol !== "string"
      ) {
        invalidRowsRejected += 1;
        rejectedRecords.push({
          record_id: `invalid-row-${rowTag}`,
          symbol: canonicalSymbol,
          transaction_signature: null,
          instruction_type: null,
          category: "EXCLUDED",
          reason_code: "EXCLUDED_INVALID_FILL_RECORD",
          detail: "Fill row missing required string fields",
          fill_timestamp_utc: null,
          executed_notional_usd: null,
        });
        continue;
      }

      const txSig = row.transactionSignature.trim();
      const instr = row.instructionType.trim();

      // Cross-symbol rejection
      if (!matchesCanonicalPhoenixSymbol(row.marketSymbol, canonicalSymbol)) {
        invalidRowsRejected += 1;
        rejectedRecords.push({
          record_id: `cross-symbol-${rowTag}`,
          symbol: canonicalSymbol,
          transaction_signature: txSig,
          instruction_type: instr,
          category: "EXCLUDED",
          reason_code: "EXCLUDED_INVALID_FILL_RECORD",
          detail: `Cross-symbol fill rejected: expected "${canonicalSymbol}", received "${row.marketSymbol}"`,
          fill_timestamp_utc: null,
          executed_notional_usd: null,
        });
        continue;
      }

      // Strict decimal and timestamp validation
      const baseQty = parseStrictFillDecimal(row.baseQty);
      const quoteQty = parseStrictFillDecimal(row.quoteQty);
      const price = parseStrictFillDecimal(row.price);
      const tsMs = parseStrictFillTimestampMs(row.timestamp);

      if (
        baseQty === null ||
        quoteQty === null ||
        price === null ||
        tsMs === null ||
        baseQty === 0 ||
        quoteQty === 0 ||
        price <= 0
      ) {
        invalidRowsRejected += 1;
        rejectedRecords.push({
          record_id: `invalid-values-${rowTag}`,
          symbol: canonicalSymbol,
          transaction_signature: txSig,
          instruction_type: instr,
          category: "EXCLUDED",
          reason_code: "EXCLUDED_INVALID_FILL_RECORD",
          detail:
            "Fill row failed strict decimal, non-zero quantity, positive price, or strict ISO-8601 timestamp validation",
          fill_timestamp_utc: tsMs !== null ? row.timestamp : null,
          executed_notional_usd: null,
        });
        // If market identity and timestamp are valid, conservatively treat this
        // same-market fill event as potentially contaminating its bracket.
        // Never invent a timestamp when tsMs === null.
        if (tsMs !== null) {
          contaminationEvents.push({
            transaction_signature: txSig,
            instruction_type: instr,
            earliest_ms: tsMs,
            latest_ms: tsMs,
            timestamp_utc: row.timestamp,
          });
        }
        continue;
      }

      // Poll-aware 6-tuple deduplication preserving within-poll multiplicity
      const baseKey = `${txSig}\0${row.baseQty}\0${row.quoteQty}\0${row.price}\0${row.timestamp}\0${instr}`;
      const occIdx = pollOccurrenceCounts.get(baseKey) ?? 0;
      pollOccurrenceCounts.set(baseKey, occIdx + 1);
      const dedupeKey = `${baseKey}\0#${occIdx}`;

      if (seenKeys.has(dedupeKey)) {
        duplicateRowsRemoved += 1;
        continue;
      }
      seenKeys.add(dedupeKey);
      uniqueValidRows += 1;

      if (instr === "PlaceMarketOrder") {
        validMarketRows.push({
          txSig,
          baseQty,
          quoteQty,
          price,
          tsMs,
          tsUtc: row.timestamp,
        });
      } else {
        // Conservatively treat EVERY non-PlaceMarketOrder fill instruction
        // (UncrossCrank, LiquidateViaMarketOrder, PlaceLimitOrder, unknown
        // taker/crossing instructions) as potentially book-consuming contamination.
        contaminationEvents.push({
          transaction_signature: txSig,
          instruction_type: instr,
          earliest_ms: tsMs,
          latest_ms: tsMs,
          timestamp_utc: row.timestamp,
        });
      }
    }
  }

  // Exact EMPIRICAL_OPPOSITE_SIGN_INFERENCE rule matching src/perps/fills-analyzer.ts:
  // 1) At least one valid PlaceMarketOrder row has baseQty < 0 (ruling out unsigned positive-only feeds)
  // 2) 100% of valid PlaceMarketOrder rows have opposite-sign baseQty & quoteQty
  let hasNegativeBase = false;
  let allOppositeSign = validMarketRows.length > 0;
  for (const r of validMarketRows) {
    if (r.baseQty < 0) hasNegativeBase = true;
    if ((r.baseQty < 0) === (r.quoteQty < 0)) {
      allOppositeSign = false;
    }
  }

  const directionInferenceStatus: PerpsFillsDirectionInferenceStatus =
    validMarketRows.length === 0
      ? "NONE"
      : hasNegativeBase && allOppositeSign
        ? "EMPIRICAL_OPPOSITE_SIGN_INFERENCE"
        : "UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION";

  const byTx = new Map<string, ValidMarketFillRow[]>();
  for (const r of validMarketRows) {
    const arr = byTx.get(r.txSig);
    if (arr) arr.push(r);
    else byTx.set(r.txSig, [r]);
  }

  const groupedMarketOrders: Spike02EGroupedFillTx[] = [];
  let mixedDirectionTxRejectedCount = 0;

  for (const [txSig, rows] of byTx.entries()) {
    let hasNeg = false;
    let hasPos = false;
    let sumAbsBase = 0;
    let sumAbsQuote = 0;
    let minPrice = Number.POSITIVE_INFINITY;
    let maxPrice = Number.NEGATIVE_INFINITY;
    let earliestMs = Number.POSITIVE_INFINITY;
    let latestMs = Number.NEGATIVE_INFINITY;
    let earliestUtc = rows[0]!.tsUtc;
    let latestUtc = rows[0]!.tsUtc;
    const distinctPrices = new Set<number>();

    for (const r of rows) {
      if (r.baseQty < 0) hasNeg = true;
      if (r.baseQty > 0) hasPos = true;
      sumAbsBase += Math.abs(r.baseQty);
      sumAbsQuote += Math.abs(r.quoteQty);
      distinctPrices.add(r.price);
      if (r.price < minPrice) minPrice = r.price;
      if (r.price > maxPrice) maxPrice = r.price;
      if (r.tsMs < earliestMs) {
        earliestMs = r.tsMs;
        earliestUtc = r.tsUtc;
      }
      if (r.tsMs > latestMs) {
        latestMs = r.tsMs;
        latestUtc = r.tsUtc;
      }
    }

    if (hasNeg && hasPos) {
      mixedDirectionTxRejectedCount += 1;
      rejectedRecords.push({
        record_id: `mixed-dir-${txSig}`,
        symbol: canonicalSymbol,
        transaction_signature: txSig,
        instruction_type: "PlaceMarketOrder",
        category: "EXCLUDED",
        reason_code: "EXCLUDED_MIXED_DIRECTION_TX",
        detail:
          "PlaceMarketOrder transaction contains both positive and negative baseQty fills",
        fill_timestamp_utc: earliestUtc,
        executed_notional_usd: roundPositiveMetric(sumAbsQuote, 2),
      });
      // Still consumed liquidity on the book — contaminate overlapping brackets!
      contaminationEvents.push({
        transaction_signature: txSig,
        instruction_type: "PlaceMarketOrder(MIXED_DIRECTION)",
        earliest_ms: earliestMs,
        latest_ms: latestMs,
        timestamp_utc: earliestUtc,
      });
      continue;
    }

    if (
      !Number.isFinite(sumAbsBase) ||
      sumAbsBase <= 0 ||
      !Number.isFinite(sumAbsQuote) ||
      sumAbsQuote <= 0
    ) {
      rejectedRecords.push({
        record_id: `overflow-tx-${txSig}`,
        symbol: canonicalSymbol,
        transaction_signature: txSig,
        instruction_type: "PlaceMarketOrder",
        category: "EXCLUDED",
        reason_code: "EXCLUDED_INVALID_FILL_RECORD",
        detail: "Aggregated base or quote quantity overflowed finite bounds",
        fill_timestamp_utc: earliestUtc,
        executed_notional_usd: null,
      });
      contaminationEvents.push({
        transaction_signature: txSig,
        instruction_type: "PlaceMarketOrder(OVERFLOW)",
        earliest_ms: earliestMs,
        latest_ms: latestMs,
        timestamp_utc: earliestUtc,
      });
      continue;
    }

    const vwap = sumAbsQuote / sumAbsBase;
    if (!Number.isFinite(vwap) || vwap <= 0) {
      rejectedRecords.push({
        record_id: `invalid-vwap-${txSig}`,
        symbol: canonicalSymbol,
        transaction_signature: txSig,
        instruction_type: "PlaceMarketOrder",
        category: "EXCLUDED",
        reason_code: "EXCLUDED_INVALID_FILL_RECORD",
        detail: "Aggregated transaction VWAP failed positive finite validation",
        fill_timestamp_utc: earliestUtc,
        executed_notional_usd: roundPositiveMetric(sumAbsQuote, 2),
      });
      contaminationEvents.push({
        transaction_signature: txSig,
        instruction_type: "PlaceMarketOrder(INVALID_VWAP)",
        earliest_ms: earliestMs,
        latest_ms: latestMs,
        timestamp_utc: earliestUtc,
      });
      continue;
    }

    const inferredSide: "taker_sell" | "taker_buy" | "unknown" =
      directionInferenceStatus === "EMPIRICAL_OPPOSITE_SIGN_INFERENCE"
        ? hasNeg
          ? "taker_sell"
          : "taker_buy"
        : "unknown";

    let touchPrice: number | null = null;
    let sweepBps: number | null = null;
    if (inferredSide === "taker_sell") {
      touchPrice = maxPrice;
      const rawSweep = ((touchPrice - vwap) / touchPrice) * 10_000;
      sweepBps =
        Number.isFinite(rawSweep) && rawSweep >= 0
          ? safeRoundFinite(rawSweep, 2)
          : 0;
    } else if (inferredSide === "taker_buy") {
      touchPrice = minPrice;
      const rawSweep = ((vwap - touchPrice) / touchPrice) * 10_000;
      sweepBps =
        Number.isFinite(rawSweep) && rawSweep >= 0
          ? safeRoundFinite(rawSweep, 2)
          : 0;
    }

    groupedMarketOrders.push({
      transaction_signature: txSig,
      symbol: canonicalSymbol,
      instruction_type: "PlaceMarketOrder",
      inferred_taker_side: inferredSide,
      direction_inference_status: directionInferenceStatus,
      fill_count: rows.length,
      distinct_price_levels: distinctPrices.size,
      total_base_qty: sumAbsBase,
      total_quote_qty: sumAbsQuote,
      realized_vwap_price: vwap,
      touch_price: touchPrice,
      realized_intra_tx_sweep_bps: sweepBps,
      earliest_fill_timestamp_utc: earliestUtc,
      latest_fill_timestamp_utc: latestUtc,
      earliest_fill_ms: earliestMs,
      latest_fill_ms: latestMs,
    });
  }

  // Deterministic ordering by (earliest_fill_ms, transaction_signature)
  groupedMarketOrders.sort(
    (a, b) =>
      a.earliest_fill_ms - b.earliest_fill_ms ||
      a.transaction_signature.localeCompare(b.transaction_signature),
  );

  const anyPollHasMore = options?.anyPollHasMore === true;
  const hasPaginationMetadata = options?.hasPaginationMetadata === true;
  const completenessStatus = anyPollHasMore
    ? ("TRUNCATED_HAS_MORE" as const)
    : hasPaginationMetadata
      ? ("COMPLETE_WITHIN_WINDOW" as const)
      : ("OFFLINE_INPUT_NO_PAGINATION_METADATA" as const);

  return {
    groupedMarketOrders,
    contaminationEvents,
    rejectedRecords,
    directionInferenceStatus,
    deduplicationSummary: {
      fill_polls_processed: polls.length,
      fills_truncated_has_more: anyPollHasMore,
      fills_completeness_status: completenessStatus,
      raw_fill_rows_received: rawFillRowsReceived,
      duplicate_rows_removed: duplicateRowsRemoved,
      invalid_rows_rejected: invalidRowsRejected,
      unique_valid_rows: uniqueValidRows,
      grouped_market_order_tx_count: groupedMarketOrders.length,
      mixed_direction_tx_rejected_count: mixedDirectionTxRejectedCount,
      contamination_event_count: contaminationEvents.length,
    },
  };
}

/**
 * Backward-compatible single-poll wrapper treating flat `rawRows` as one poll.
 */
export function deduplicateAndGroupPhoenixFills(
  rawRows: readonly PhoenixFillRecord[],
  canonicalSymbol: string,
): DeduplicateAndGroupResult {
  return deduplicateAndGroupPhoenixFillPolls([rawRows], canonicalSymbol);
}

export interface RunProspectiveCalibrationEngineParams {
  runId?: string;
  mode?: "OFFLINE_EVALUATION" | "AUTHORIZED_PROSPECTIVE_CAPTURE";
  startedAtUtc: string;
  finishedAtUtc: string;
  market: Spike02EMarketMetadata;
  snapshots: readonly Spike02ERawL2Snapshot[];
  rawFills?: readonly PhoenixFillRecord[];
  rawFillPolls?: readonly (readonly PhoenixFillRecord[])[];
  fillsTruncatedHasMore?: boolean;
  hasFillsPaginationMetadata?: boolean;
  minClockProbesRequired?: number;
  clockProbes: readonly Spike02EClockOffsetProbe[];
  httpBudgetSummary?: {
    hard_max_attempts: number;
    attempts_used: number;
    attempts_remaining: number;
    aborted_on_budget: boolean;
  };
  config?: Partial<Spike02EConfig>;
}

/**
 * Pure deterministic prospective calibration engine.
 * Evaluates all pairing rules, causality guards, collision quarantine,
 * production `walkOrderBookForClose()` predictions, signed error calculation,
 * and size-bucketed statistical aggregation without performing any network I/O.
 */
export function runProspectiveCalibrationEngine(
  params: RunProspectiveCalibrationEngineParams,
): Spike02ECalibrationArtifact {
  const runId = params.runId ?? randomUUID();
  const mode = params.mode ?? "OFFLINE_EVALUATION";
  const market = Spike02EMarketMetadataSchema.parse(params.market);
  const config = buildDefaultSpike02EConfig(params.config);
  const validProbes = params.clockProbes.map((p) =>
    Spike02EClockOffsetProbeSchema.parse(p),
  );
  const minRequiredProbes =
    params.minClockProbesRequired ??
    (mode === "AUTHORIZED_PROSPECTIVE_CAPTURE" ? 2 : 1);
  const clockCalibration = estimateClockOffsetFromProbes(validProbes, {
    minUncertaintyFloorMs: config.min_clock_uncertainty_ms,
    maxProbeSpreadMs: config.max_clock_probe_spread_ms,
    minRequiredProbes,
  });

  const validatedSnapshots = params.snapshots
    .map((s) => Spike02ERawL2SnapshotSchema.parse(s))
    .filter((s) => matchesCanonicalPhoenixSymbol(s.symbol, market.symbol))
    .sort(
      (a, b) =>
        a.request_started_ms - b.request_started_ms ||
        a.response_received_ms - b.response_received_ms ||
        a.slot - b.slot,
    );

  const fillPolls: readonly (readonly PhoenixFillRecord[])[] =
    params.rawFillPolls !== undefined
      ? params.rawFillPolls
      : [params.rawFills ?? []];
  const grouped = deduplicateAndGroupPhoenixFillPolls(
    fillPolls,
    market.symbol,
    {
      anyPollHasMore: params.fillsTruncatedHasMore === true,
      hasPaginationMetadata: params.hasFillsPaginationMetadata === true,
    },
  );
  const quarantinedAndExcluded: Spike02EExcludedOrQuarantinedRecord[] = [
    ...grouped.rejectedRecords,
  ];
  const strictPairedObservations: Spike02EPairedObservation[] = [];

  // Fail closed when clock offset is unavailable — NEVER fall back to unadjusted local time
  if (
    !clockCalibration.available ||
    clockCalibration.delta_clock_ms === null ||
    clockCalibration.uncertainty_guard_ms === null
  ) {
    for (const tx of grouped.groupedMarketOrders) {
      quarantinedAndExcluded.push({
        record_id: `no-clock-${tx.transaction_signature}`,
        symbol: market.symbol,
        transaction_signature: tx.transaction_signature,
        instruction_type: tx.instruction_type,
        category: "EXCLUDED",
        reason_code: "EXCLUDED_CLOCK_OFFSET_UNAVAILABLE",
        detail:
          clockCalibration.reason ??
          "Clock offset calibration unavailable; refusing unadjusted timestamp pairing.",
        fill_timestamp_utc: tx.earliest_fill_timestamp_utc,
        executed_notional_usd: roundPositiveMetric(tx.total_quote_qty, 2),
      });
    }
  } else {
    const deltaClock = clockCalibration.delta_clock_ms;
    const uClock = clockCalibration.uncertainty_guard_ms;

    interface CandidateBracket {
      index: number;
      pre: Spike02ERawL2Snapshot;
      post: Spike02ERawL2Snapshot;
      strictStartMs: number;
      strictEndMs: number;
      broadStartMs: number;
      broadEndMs: number;
      interRequestGapMs: number;
      spanMs: number;
    }

    const brackets: CandidateBracket[] = [];
    for (let i = 0; i + 1 < validatedSnapshots.length; i++) {
      const pre = validatedSnapshots[i]!;
      const post = validatedSnapshots[i + 1]!;
      brackets.push({
        index: i,
        pre,
        post,
        strictStartMs: pre.response_received_ms + deltaClock + uClock,
        strictEndMs: post.request_started_ms + deltaClock - uClock,
        broadStartMs: pre.request_started_ms + deltaClock - uClock,
        broadEndMs: post.response_received_ms + deltaClock + uClock,
        interRequestGapMs: Math.max(
          0,
          post.request_started_ms - pre.response_received_ms,
        ),
        // Full conservative wall-clock capture window including both snapshot RTTs
        spanMs: Math.max(0, post.response_received_ms - pre.request_started_ms),
      });
    }

    // Track every unique PlaceMarketOrder tx (each tx may enter at most one paired observation)
    const processedTxSigs = new Set<string>();

    // First identify bracket membership for collision detection across ALL market orders & contaminations
    const bracketMarketOrderTxs = new Map<number, Set<string>>();
    const bracketHasContamination = new Set<number>();

    for (const b of brackets) {
      for (const tx of grouped.groupedMarketOrders) {
        const overlapsBroad =
          tx.latest_fill_ms >= b.broadStartMs &&
          tx.earliest_fill_ms <= b.broadEndMs;
        if (overlapsBroad) {
          let set = bracketMarketOrderTxs.get(b.index);
          if (!set) {
            set = new Set<string>();
            bracketMarketOrderTxs.set(b.index, set);
          }
          set.add(tx.transaction_signature);
        }
      }
      for (const ev of grouped.contaminationEvents) {
        if (ev.latest_ms >= b.broadStartMs && ev.earliest_ms <= b.broadEndMs) {
          bracketHasContamination.add(b.index);
        }
      }
    }

    let obsSeq = 0;
    for (const tx of grouped.groupedMarketOrders) {
      if (processedTxSigs.has(tx.transaction_signature)) {
        continue;
      }
      processedTxSigs.add(tx.transaction_signature);

      const safeNotionalUsd =
        roundPositiveMetric(tx.total_quote_qty, 2) ?? tx.total_quote_qty;

      // Unverified sign convention -> quarantine immediately
      if (
        tx.direction_inference_status !== "EMPIRICAL_OPPOSITE_SIGN_INFERENCE" ||
        tx.inferred_taker_side === "unknown"
      ) {
        quarantinedAndExcluded.push({
          record_id: `unverified-dir-${tx.transaction_signature}`,
          symbol: market.symbol,
          transaction_signature: tx.transaction_signature,
          instruction_type: tx.instruction_type,
          category: "EXCLUDED",
          reason_code: "EXCLUDED_UNVERIFIED_DIRECTION",
          detail:
            "Opposite-sign empirical direction convention could not be verified across PlaceMarketOrder fills.",
          fill_timestamp_utc: tx.earliest_fill_timestamp_utc,
          executed_notional_usd: safeNotionalUsd,
        });
        continue;
      }

      if (brackets.length === 0) {
        quarantinedAndExcluded.push({
          record_id: `no-brackets-${tx.transaction_signature}`,
          symbol: market.symbol,
          transaction_signature: tx.transaction_signature,
          instruction_type: tx.instruction_type,
          category: "EXCLUDED",
          reason_code: "EXCLUDED_NO_BRACKETING_SNAPSHOTS",
          detail: "Fewer than 2 L2 snapshots available to form a prospective bracket.",
          fill_timestamp_utc: tx.earliest_fill_timestamp_utc,
          executed_notional_usd: safeNotionalUsd,
        });
        continue;
      }

      // Match strict causality window first, otherwise inspect broad overlap for exact exclusion cause
      const strictMatch = brackets.find(
        (b) =>
          b.strictStartMs <= b.strictEndMs &&
          tx.earliest_fill_ms >= b.strictStartMs &&
          tx.latest_fill_ms <= b.strictEndMs,
      );

      if (!strictMatch) {
        const broadMatch = brackets.find(
          (b) =>
            tx.latest_fill_ms >= b.broadStartMs &&
            tx.earliest_fill_ms <= b.broadEndMs,
        );
        quarantinedAndExcluded.push({
          record_id: `${broadMatch ? "ambiguous" : "unbracketed"}-${tx.transaction_signature}`,
          symbol: market.symbol,
          transaction_signature: tx.transaction_signature,
          instruction_type: tx.instruction_type,
          category: "EXCLUDED",
          reason_code: broadMatch
            ? "EXCLUDED_CAUSALLY_AMBIGUOUS_TIMING"
            : "EXCLUDED_NO_BRACKETING_SNAPSHOTS",
          detail: broadMatch
            ? `Fill timestamp fell inside clock-uncertainty guard band (${uClock} ms) around snapshot boundary; excluded to prevent look-ahead leakage.`
            : "Fill timestamp lies outside all prospectively captured snapshot brackets.",
          fill_timestamp_utc: tx.earliest_fill_timestamp_utc,
          executed_notional_usd: safeNotionalUsd,
        });
        continue;
      }

      const b = strictMatch;

      // Rule 1: Strict Solana slot advancement S_pre.slot < S_post.slot
      if (!(b.pre.slot < b.post.slot)) {
        quarantinedAndExcluded.push({
          record_id: `slot-not-advancing-${tx.transaction_signature}`,
          symbol: market.symbol,
          transaction_signature: tx.transaction_signature,
          instruction_type: tx.instruction_type,
          category: "EXCLUDED",
          reason_code: "EXCLUDED_SLOT_NOT_ADVANCING",
          detail: `Pre-snapshot slot (${b.pre.slot}) is not strictly less than post-snapshot slot (${b.post.slot}).`,
          fill_timestamp_utc: tx.earliest_fill_timestamp_utc,
          executed_notional_usd: safeNotionalUsd,
        });
        continue;
      }

      // Rule 2: Both snapshots must have NORMAL book integrity
      if (
        b.pre.book_integrity_status !== "NORMAL" ||
        b.post.book_integrity_status !== "NORMAL" ||
        b.pre.mid_price === null ||
        b.post.mid_price === null
      ) {
        quarantinedAndExcluded.push({
          record_id: `degraded-book-${tx.transaction_signature}`,
          symbol: market.symbol,
          transaction_signature: tx.transaction_signature,
          instruction_type: tx.instruction_type,
          category: "EXCLUDED",
          reason_code: "EXCLUDED_DEGRADED_OR_CROSSED_BOOK",
          detail: `Bracket snapshots failed NORMAL book integrity (pre=${b.pre.book_integrity_status}, post=${b.post.book_integrity_status}).`,
          fill_timestamp_utc: tx.earliest_fill_timestamp_utc,
          executed_notional_usd: safeNotionalUsd,
        });
        continue;
      }

      // Rule 5: Complete wall-clock bracket span <= max_bracket_span_ms
      if (b.spanMs > config.max_bracket_span_ms) {
        quarantinedAndExcluded.push({
          record_id: `stale-bracket-${tx.transaction_signature}`,
          symbol: market.symbol,
          transaction_signature: tx.transaction_signature,
          instruction_type: tx.instruction_type,
          category: "EXCLUDED",
          reason_code: "EXCLUDED_STALE_BRACKET_SPAN",
          detail: `Complete wall-clock bracket span (${Math.round(b.spanMs)} ms) exceeds max_bracket_span_ms (${config.max_bracket_span_ms} ms).`,
          fill_timestamp_utc: tx.earliest_fill_timestamp_utc,
          executed_notional_usd: safeNotionalUsd,
        });
        continue;
      }

      // Rule 6: Mid-price drift <= max_mid_drift_bps
      const midDriftBps =
        (Math.abs(b.post.mid_price - b.pre.mid_price) / b.pre.mid_price) *
        10_000;
      if (
        !Number.isFinite(midDriftBps) ||
        midDriftBps > config.max_mid_drift_bps
      ) {
        quarantinedAndExcluded.push({
          record_id: `high-drift-${tx.transaction_signature}`,
          symbol: market.symbol,
          transaction_signature: tx.transaction_signature,
          instruction_type: tx.instruction_type,
          category: "EXCLUDED",
          reason_code: "EXCLUDED_HIGH_MID_DRIFT",
          detail: `Bracket mid-price drift (${midDriftBps.toFixed(2)} bps) exceeds max_mid_drift_bps (${config.max_mid_drift_bps} bps).`,
          fill_timestamp_utc: tx.earliest_fill_timestamp_utc,
          executed_notional_usd: safeNotionalUsd,
        });
        continue;
      }

      // Multi-fill / non-PlaceMarketOrder / mixed-direction collision quarantine
      const overlappingTxs = bracketMarketOrderTxs.get(b.index);
      const hasMultipleMarketOrders =
        overlappingTxs !== undefined && overlappingTxs.size > 1;
      const hasContamination = bracketHasContamination.has(b.index);
      if (hasMultipleMarketOrders || hasContamination) {
        quarantinedAndExcluded.push({
          record_id: `collision-${tx.transaction_signature}`,
          symbol: market.symbol,
          transaction_signature: tx.transaction_signature,
          instruction_type: tx.instruction_type,
          category: "QUARANTINED",
          reason_code: "QUARANTINED_MULTI_FILL_COLLISION",
          detail: hasContamination
            ? "Bracket contaminated by co-occurring non-PlaceMarketOrder, mixed-direction, or anomalous fill event."
            : `Bracket contains ${overlappingTxs!.size} overlapping PlaceMarketOrder transactions.`,
          fill_timestamp_utc: tx.earliest_fill_timestamp_utc,
          executed_notional_usd: safeNotionalUsd,
        });
        continue;
      }

      // Execute actual production walkOrderBookForClose()
      const mappedSide: "long" | "short" =
        tx.inferred_taker_side === "taker_sell" ? "long" : "short";
      const closingLevels = mappedSide === "long" ? b.pre.bids : b.pre.asks;
      const walk = walkOrderBookForClose({
        side: mappedSide,
        levels: closingLevels,
        targetBaseSize: tx.total_base_qty,
        midPrice: b.pre.mid_price,
        markPrice: b.pre.mid_price,
        takerFeeRate: market.taker_fee_rate,
        bookIntegrityStatus: "NORMAL",
      });

      if (
        !walk.sufficient_visible_depth ||
        walk.close_cost_vs_mid_bps === null ||
        walk.vwap_close_price === null ||
        walk.coverage_pct === null
      ) {
        quarantinedAndExcluded.push({
          record_id: `walk-partial-${tx.transaction_signature}`,
          symbol: market.symbol,
          transaction_signature: tx.transaction_signature,
          instruction_type: tx.instruction_type,
          category: "EXCLUDED",
          reason_code: "EXCLUDED_WALK_UNAVAILABLE_OR_PARTIAL",
          detail: `Pre-trade L2 walk did not achieve full coverage (${walk.coverage_status} / ${walk.measurement_reason}).`,
          fill_timestamp_utc: tx.earliest_fill_timestamp_utc,
          executed_notional_usd: safeNotionalUsd,
        });
        continue;
      }

      // Primary comparison strictly excludes taker fees
      const rawRealizedMidBps =
        ((mappedSide === "long"
          ? b.pre.mid_price - tx.realized_vwap_price
          : tx.realized_vwap_price - b.pre.mid_price) /
          b.pre.mid_price) *
        10_000;
      const realizedMidBps = safeRoundFinite(rawRealizedMidBps, 2);
      const predictedMidBps = walk.close_cost_vs_mid_bps;
      const epsilonMidBps =
        realizedMidBps !== null
          ? safeRoundFinite(realizedMidBps - predictedMidBps, 2)
          : null;

      if (realizedMidBps === null || epsilonMidBps === null) {
        quarantinedAndExcluded.push({
          record_id: `non-finite-cost-${tx.transaction_signature}`,
          symbol: market.symbol,
          transaction_signature: tx.transaction_signature,
          instruction_type: tx.instruction_type,
          category: "EXCLUDED",
          reason_code: "EXCLUDED_WALK_UNAVAILABLE_OR_PARTIAL",
          detail: "Realized or predicted mid-relative bps overflowed finite bounds.",
          fill_timestamp_utc: tx.earliest_fill_timestamp_utc,
          executed_notional_usd: safeNotionalUsd,
        });
        continue;
      }

      const epsilonSweepBps =
        tx.realized_intra_tx_sweep_bps !== null &&
        walk.price_impact_vs_best_bps !== null
          ? safeRoundFinite(
              tx.realized_intra_tx_sweep_bps - walk.price_impact_vs_best_bps,
              2,
            )
          : null;

      obsSeq += 1;
      const realizedVwapRounded =
        roundPositiveMetric(tx.realized_vwap_price, 6) ??
        tx.realized_vwap_price;
      strictPairedObservations.push({
        observation_id: `obs-${String(obsSeq).padStart(4, "0")}`,
        symbol: market.symbol,
        transaction_signature: tx.transaction_signature,
        notional_bucket: classifyNotionalBucket(safeNotionalUsd),
        inferred_taker_side: tx.inferred_taker_side,
        mapped_close_side: mappedSide,
        direction_inference_status: "EMPIRICAL_OPPOSITE_SIGN_INFERENCE",
        bracket: {
          bracket_id: `brk-${b.index}`,
          pre_snapshot_id: b.pre.snapshot_id,
          post_snapshot_id: b.post.snapshot_id,
          pre_slot: b.pre.slot,
          post_slot: b.post.slot,
          pre_response_received_ms: b.pre.response_received_ms,
          post_request_started_ms: b.post.request_started_ms,
          inter_request_gap_ms:
            safeRoundFinite(b.interRequestGapMs, 2) ?? b.interRequestGapMs,
          bracket_span_ms: safeRoundFinite(b.spanMs, 2) ?? b.spanMs,
          pre_mid_price: b.pre.mid_price,
          post_mid_price: b.post.mid_price,
          mid_drift_bps: safeRoundFinite(midDriftBps, 2) ?? midDriftBps,
          causality_window_start_ms: b.strictStartMs,
          causality_window_end_ms: b.strictEndMs,
        },
        earliest_fill_timestamp_utc: tx.earliest_fill_timestamp_utc,
        latest_fill_timestamp_utc: tx.latest_fill_timestamp_utc,
        fill_count: tx.fill_count,
        distinct_price_levels: tx.distinct_price_levels,
        executed_base_qty: tx.total_base_qty,
        executed_notional_usd: safeNotionalUsd,
        realized_vwap_price: realizedVwapRounded,
        pre_mid_price: b.pre.mid_price,
        predicted_vwap_price: walk.vwap_close_price,
        predicted_coverage_pct: walk.coverage_pct,
        realized_mid_bps: realizedMidBps,
        predicted_mid_bps: predictedMidBps,
        epsilon_mid_bps: epsilonMidBps,
        realized_intra_tx_sweep_bps: tx.realized_intra_tx_sweep_bps,
        predicted_impact_vs_best_bps: walk.price_impact_vs_best_bps,
        epsilon_sweep_bps: epsilonSweepBps,
        taker_fee_excluded_from_primary: true,
      });
    }
  }

  const bucketed: Record<Spike02ENotionalBucket, Spike02EPairedObservation[]> = {
    UNDER_1K: [],
    "1K_TO_10K": [],
    "10K_TO_50K": [],
    GTE_50K: [],
  };
  for (const obs of strictPairedObservations) {
    bucketed[obs.notional_bucket].push(obs);
  }

  const httpBudgetSummary = params.httpBudgetSummary ?? {
    hard_max_attempts: 1,
    attempts_used: 0,
    attempts_remaining: 1,
    aborted_on_budget: false,
  };

  const artifact: Spike02ECalibrationArtifact = {
    schema_version: SPIKE02E_SCHEMA_VERSION,
    experiment_id: SPIKE02E_EXPERIMENT_ID,
    run_id: runId,
    mode,
    source_base_url: PHOENIX_PERPS_BASE_URL,
    read_only: true,
    prospective_only: true,
    started_at_utc: params.startedAtUtc,
    finished_at_utc: params.finishedAtUtc,
    market,
    config,
    http_budget_summary: httpBudgetSummary,
    clock_probes: validProbes,
    clock_calibration: clockCalibration,
    snapshots_captured_count: validatedSnapshots.length,
    deduplication_summary: grouped.deduplicationSummary,
    direction_inference_status: grouped.directionInferenceStatus,
    strict_paired_observations: strictPairedObservations,
    quarantined_and_excluded: quarantinedAndExcluded,
    statistics: {
      strict_overall: computeBucketStatistics(
        "STRICT_OVERALL",
        strictPairedObservations,
      ),
      buckets: {
        UNDER_1K: computeBucketStatistics("UNDER_1K", bucketed.UNDER_1K),
        "1K_TO_10K": computeBucketStatistics("1K_TO_10K", bucketed["1K_TO_10K"]),
        "10K_TO_50K": computeBucketStatistics(
          "10K_TO_50K",
          bucketed["10K_TO_50K"],
        ),
        GTE_50K: computeBucketStatistics("GTE_50K", bucketed.GTE_50K),
      },
    },
    disclosures: {
      prospective_boundary:
        "Strictly prospective paired calibration only. Past fills are never benchmarked against unrelated later L2 snapshots.",
      no_extrapolation_statement:
        "Calibration metrics apply solely to the observed notional size buckets with sufficient sample size (n >= 30). Small retail fills must never be extrapolated to institutional exit sizes, and calibration does not guarantee future execution.",
      direction_inference_note: PERPS_FILLS_SIGN_CONVENTION_NOTE,
      rest_polling_slot_gap_note:
        "Public Phoenix REST exposes slot on OrderbookView without a server timestamp and timestamp on FillRecord without a Solana slot. Bracketing uses clock-calibrated UTC windows with a >= 250 ms uncertainty guard and strict slot advancement, which cannot prove exact single-slot pre-trade book state without Solana RPC.",
    },
  };

  return Spike02ECalibrationArtifactSchema.parse(artifact);
}

/**
 * Deterministic JSON serializer validated against `Spike02ECalibrationArtifactSchema`.
 */
export function serializeSpike02EArtifactToJson(
  artifact: Spike02ECalibrationArtifact,
): string {
  const validated = Spike02ECalibrationArtifactSchema.parse(artifact);
  return `${JSON.stringify(validated, null, 2)}\n`;
}

/**
 * Deterministic RFC-4180 CSV serializer emitting all 31 canonical columns in
 * `SPIKE02E_CSV_COLUMNS`.
 * - Neutralizes spreadsheet formula triggers (`=`, `+`, `-`, `@`, TAB, CR, and
 *   whitespace-prefixed triggers) on ALL untrusted string columns prior to
 *   RFC-4180 quoting via `escapeCsvCell`.
 * - Preserves signed numeric columns (such as negative `epsilon_mid_bps`) as
 *   clean numeric text without formula prefixing.
 * - Validates output via `validateSpike02ECsvArtifact`.
 */
export function serializeSpike02EPairsToCsv(
  artifact: Spike02ECalibrationArtifact,
): string {
  const validated = Spike02ECalibrationArtifactSchema.parse(artifact);
  if (SPIKE02E_CSV_COLUMNS.length !== SPIKE02E_CSV_COLUMN_COUNT) {
    throw new Error(
      `SPIKE02E_CSV_COLUMNS cardinality mismatch: expected ${SPIKE02E_CSV_COLUMN_COUNT}`,
    );
  }
  const lines: string[] = [SPIKE02E_CSV_COLUMNS.join(",")];
  const strCell = (v: string | null): string =>
    v === null ? "" : escapeCsvCell(neutralizeCsvFormulaString(v));
  const numCell = (v: number | boolean | null): string =>
    v === null ? "" : escapeCsvCell(String(v));

  for (const obs of validated.strict_paired_observations) {
    const row = [
      strCell(validated.run_id),
      strCell(obs.observation_id),
      strCell(obs.symbol),
      strCell(obs.transaction_signature),
      strCell(obs.notional_bucket),
      strCell(obs.inferred_taker_side),
      strCell(obs.mapped_close_side),
      strCell(obs.direction_inference_status),
      strCell(obs.bracket.pre_snapshot_id),
      strCell(obs.bracket.post_snapshot_id),
      numCell(obs.bracket.pre_slot),
      numCell(obs.bracket.post_slot),
      numCell(obs.bracket.bracket_span_ms),
      numCell(obs.bracket.mid_drift_bps),
      strCell(obs.earliest_fill_timestamp_utc),
      strCell(obs.latest_fill_timestamp_utc),
      numCell(obs.fill_count),
      numCell(obs.distinct_price_levels),
      numCell(obs.executed_base_qty),
      numCell(obs.executed_notional_usd),
      numCell(obs.realized_vwap_price),
      numCell(obs.pre_mid_price),
      numCell(obs.predicted_vwap_price),
      numCell(obs.predicted_coverage_pct),
      numCell(obs.realized_mid_bps),
      numCell(obs.predicted_mid_bps),
      numCell(obs.epsilon_mid_bps),
      numCell(obs.realized_intra_tx_sweep_bps),
      numCell(obs.predicted_impact_vs_best_bps),
      numCell(obs.epsilon_sweep_bps),
      numCell(obs.taker_fee_excluded_from_primary),
    ];
    lines.push(row.join(","));
  }

  const csvText = `${lines.join("\r\n")}\r\n`;
  validateSpike02ECsvArtifact(csvText);
  return csvText;
}

export function writeSpike02EArtifacts(params: {
  artifact: Spike02ECalibrationArtifact;
  jsonOutputPath: string;
  csvOutputPath: string;
  allowedDir?: string;
}): { jsonText: string; csvText: string } {
  const pathOpts =
    params.allowedDir !== undefined
      ? { allowedDir: params.allowedDir }
      : undefined;
  assertIsolatedSpike02EOutputPath(params.jsonOutputPath, pathOpts);
  assertIsolatedSpike02EOutputPath(params.csvOutputPath, pathOpts);

  const jsonText = serializeSpike02EArtifactToJson(params.artifact);
  const csvText = serializeSpike02EPairsToCsv(params.artifact);

  mkdirSync(dirname(params.jsonOutputPath), { recursive: true });
  mkdirSync(dirname(params.csvOutputPath), { recursive: true });
  writeFileSync(params.jsonOutputPath, jsonText, "utf-8");
  writeFileSync(params.csvOutputPath, csvText, "utf-8");

  return { jsonText, csvText };
}

export interface CollectProspectiveCalibrationOptions {
  symbol: string;
  allowLiveExecution: boolean;
  snapshotPollCount: number;
  pollIntervalMs?: number;
  hardMaxHttpAttempts: number;
  maxRetriesPerRequest?: number;
  timeoutMs?: number;
  config?: Partial<Spike02EConfig>;
  transport?: PhoenixTransport;
  nowUtcMs?: () => number;
  nowMonotonicMs?: () => number;
  sleep?: (ms: number) => Promise<void>;
  enforceRateLimitSafetyFloor?: boolean;
  runId?: string;
}

/**
 * Guarded read-only prospective collector using ONLY allowlisted Phoenix REST
 * GET endpoints (`/v1/view/exchange/markets`, `/v1/market/{symbol}/stats/latest`,
 * `/v1/view/orderbook/{symbol}`, `/v1/trades/{symbol}/fills?limit=200`),
 * `AtomicHttpAttemptBudget`, and `SequentialRateLimiter`.
 *
 * Refuses all execution when `allowLiveExecution !== true`.
 */
export async function collectProspectivePhoenixCalibrationRun(
  options: CollectProspectiveCalibrationOptions,
): Promise<Spike02ECalibrationArtifact> {
  if (options.allowLiveExecution !== true) {
    throw new SecurityGuardrailError(
      `Refusing prospective Spike 02E network collection without allowLiveExecution=true (CLI requires ${SPIKE02E_LIVE_AUTH_FLAG})`,
    );
  }

  const symbol = PhoenixMarketSymbolSchema.parse(options.symbol);
  const transport = options.transport ?? createDefaultIPv4Transport();
  const nowUtcMs = options.nowUtcMs ?? (() => Date.now());
  const nowMonotonicMs =
    options.nowMonotonicMs ??
    (() =>
      typeof performance !== "undefined" ? performance.now() : Date.now());
  const sleep = options.sleep ?? defaultSleep;
  const timeoutMs = options.timeoutMs ?? 8_000;
  const maxRetries = Math.min(Math.max(0, options.maxRetriesPerRequest ?? 1), 2);

  const budget = new AtomicHttpAttemptBudget(options.hardMaxHttpAttempts);
  const limiter = new SequentialRateLimiter({
    minIntervalMs: options.pollIntervalMs ?? 1_500,
    enforceSafetyFloor: options.enforceRateLimitSafetyFloor ?? false,
    now: nowMonotonicMs,
    sleep,
  });

  let abortedOnBudget = false;
  const startedAtUtc = new Date(nowUtcMs()).toISOString();

  const fetchAllowlistedJson = async <T>(
    path: string,
    parse: (raw: unknown) => T,
  ): Promise<{
    data: T;
    requestStartedMs: number;
    responseReceivedMs: number;
    rttMs: number;
  }> => {
    const url = assertReadOnlyPhoenixEndpoint(path);
    let lastErr: unknown = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        budget.consumeAttemptOrThrow();
      } catch (budgetErr) {
        if (budgetErr instanceof BudgetExceededError) {
          abortedOnBudget = true;
        }
        throw budgetErr;
      }

      const scheduled = await limiter.scheduleWithTiming(async () => {
        const reqUtcStart = nowUtcMs();
        const monoStart = nowMonotonicMs();
        const res = await transport(url, timeoutMs);
        const monoEnd = nowMonotonicMs();
        const rttMs = Math.max(0, monoEnd - monoStart);
        const respUtcEnd = reqUtcStart + rttMs;
        return { res, reqUtcStart, respUtcEnd, rttMs };
      });

      const { res, reqUtcStart, respUtcEnd, rttMs } = scheduled.value;

      if (res.status >= 200 && res.status < 300) {
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(res.bodyText);
        } catch {
          throw new PhoenixUpstreamError(
            "Phoenix API returned malformed JSON",
            502,
            path,
          );
        }
        return {
          data: parse(parsedJson),
          requestStartedMs: reqUtcStart,
          responseReceivedMs: respUtcEnd,
          rttMs,
        };
      }

      lastErr = new PhoenixUpstreamError(
        `Phoenix API returned HTTP ${res.status}`,
        res.status,
        path,
      );
      if (!isTransientHttpStatus(res.status) || attempt >= maxRetries) {
        throw lastErr;
      }
    }

    throw lastErr instanceof Error
      ? lastErr
      : new PhoenixUpstreamError(redactSecrets(String(lastErr)), 502, path);
  };

  // 1. Fetch verified market metadata from /v1/view/exchange/markets
  const marketsRes = await fetchAllowlistedJson(
    "/v1/view/exchange/markets",
    (raw) => PhoenixMarketsResponseSchema.parse(raw),
  );
  const marketObj: PhoenixMarket | undefined = marketsRes.data.find(
    (m) => m.symbol.toUpperCase() === symbol.toUpperCase(),
  );
  if (!marketObj) {
    throw new PhoenixUpstreamError(
      `Phoenix perpetual market "${symbol}" not found`,
      404,
      "/v1/view/exchange/markets",
    );
  }
  const canonicalSymbol = marketObj.symbol;
  const marketMeta: Spike02EMarketMetadata = {
    symbol: canonicalSymbol,
    name: marketObj.metadata?.name?.trim() || canonicalSymbol,
    asset_class: marketObj.metadata?.assetClass?.trim() || "other",
    taker_fee_rate: marketObj.takerFee,
    tick_size:
      Number.isFinite(marketObj.tickSize) && marketObj.tickSize > 0
        ? marketObj.tickSize
        : null,
    base_lots_decimals: marketObj.baseLotsDecimals,
  };

  const statsPath = `/v1/market/${canonicalSymbol}/stats/latest`;
  const obPath = `/v1/view/orderbook/${canonicalSymbol}`;
  const fillsPath = `/v1/trades/${canonicalSymbol}/fills?limit=${RECENT_FILLS_SAMPLE_LIMIT}`;

  const clockProbes: Spike02EClockOffsetProbe[] = [];
  const snapshots: Spike02ERawL2Snapshot[] = [];
  const rawFillPolls: PhoenixFillRecord[][] = [];
  let anyPollHasMore = false;
  let hasFillsPaginationMetadata = false;

  const captureClockProbe = async (probeId: string): Promise<void> => {
    try {
      const res = await fetchAllowlistedJson(statsPath, (raw) =>
        PhoenixLatestMarketStatsResponseSchema.parse(raw),
      );
      if (!matchesCanonicalPhoenixSymbol(res.data.symbol, canonicalSymbol)) {
        return;
      }
      const parsedTs = parseJsSafeUint64TimestampMs(res.data.timestamp_ms);
      if (!parsedTs) return;
      const localMidMs = res.requestStartedMs + res.rttMs / 2;
      clockProbes.push({
        probe_id: probeId,
        symbol: canonicalSymbol,
        source_endpoint: statsPath,
        request_started_at_utc: new Date(res.requestStartedMs).toISOString(),
        response_received_at_utc: new Date(
          res.responseReceivedMs,
        ).toISOString(),
        request_started_ms: res.requestStartedMs,
        response_received_ms: res.responseReceivedMs,
        local_midpoint_ms: localMidMs,
        rtt_ms: res.rttMs,
        phoenix_server_timestamp_ms: parsedTs.timestamp_ms,
        phoenix_server_timestamp_utc: parsedTs.timestamp_utc,
        estimated_delta_clock_ms: parsedTs.timestamp_ms - localMidMs,
      });
    } catch (err) {
      if (err instanceof BudgetExceededError) {
        abortedOnBudget = true;
        throw err;
      }
    }
  };

  try {
    // 2. Pre-window clock probe
    await captureClockProbe("probe-pre");

    // 3. Prospective L2 snapshot sequence
    const pollCount = Math.max(0, Math.floor(options.snapshotPollCount));
    for (let i = 0; i < pollCount; i++) {
      const obRes = await fetchAllowlistedJson(obPath, (raw) =>
        PhoenixOrderbookResponseSchema.parse(raw),
      );
      if (!matchesCanonicalPhoenixSymbol(obRes.data.symbol, canonicalSymbol)) {
        continue;
      }
      const bidNorm = normalizeOrderbookLevelsWithDiagnostics(
        obRes.data.bids,
        "bids",
      );
      const askNorm = normalizeOrderbookLevelsWithDiagnostics(
        obRes.data.asks,
        "asks",
      );
      const totalDiscarded =
        bidNorm.discarded_invalid_levels_count +
        askNorm.discarded_invalid_levels_count;
      const sanitization = {
        discarded_bid_levels_count: bidNorm.discarded_invalid_levels_count,
        discarded_ask_levels_count: askNorm.discarded_invalid_levels_count,
        discarded_invalid_levels_count: Number.isSafeInteger(totalDiscarded)
          ? totalDiscarded
          : null,
        discarded_levels_detected:
          !Number.isSafeInteger(totalDiscarded) || totalDiscarded > 0,
        discarded_count_status: Number.isSafeInteger(totalDiscarded)
          ? ("EXACT" as const)
          : ("OVERFLOW_OR_INVALID" as const),
        duplicate_overflow_detected:
          bidNorm.overflow_detected || askNorm.overflow_detected,
        bid_overflow_detected: bidNorm.overflow_detected,
        ask_overflow_detected: askNorm.overflow_detected,
        overflow_prices_count:
          bidNorm.overflow_prices_count + askNorm.overflow_prices_count,
        bid_overflow_prices_count: bidNorm.overflow_prices_count,
        ask_overflow_prices_count: askNorm.overflow_prices_count,
      };
      const top = computeTopOfBookMetrics(
        bidNorm.levels,
        askNorm.levels,
        sanitization,
      );
      snapshots.push({
        snapshot_id: `snap-${String(i + 1).padStart(4, "0")}`,
        symbol: canonicalSymbol,
        slot: obRes.data.slot,
        request_started_at_utc: new Date(obRes.requestStartedMs).toISOString(),
        response_received_at_utc: new Date(
          obRes.responseReceivedMs,
        ).toISOString(),
        request_started_ms: obRes.requestStartedMs,
        response_received_ms: obRes.responseReceivedMs,
        request_duration_ms: obRes.rttMs,
        book_integrity_status: top.book_integrity_status,
        best_bid: top.best_bid,
        best_ask: top.best_ask,
        mid_price: top.display_mid_price,
        discarded_invalid_levels_count:
          sanitization.discarded_invalid_levels_count,
        duplicate_overflow_detected: sanitization.duplicate_overflow_detected,
        bids: bidNorm.levels,
        asks: askNorm.levels,
      });
    }

    // 4. Fetch fills covering the prospective window + post-window clock probe
    const fillsRes = await fetchAllowlistedJson(fillsPath, (raw) =>
      PhoenixFillsResponseSchema.parse(raw),
    );
    rawFillPolls.push(fillsRes.data.data);
    hasFillsPaginationMetadata = true;
    if (fillsRes.data.hasMore === true) {
      anyPollHasMore = true;
    }

    await captureClockProbe("probe-post");
  } catch (err) {
    if (!(err instanceof BudgetExceededError)) {
      throw err;
    }
    abortedOnBudget = true;
  }

  const finishedAtUtc = new Date(nowUtcMs()).toISOString();
  return runProspectiveCalibrationEngine({
    runId: options.runId,
    mode: "AUTHORIZED_PROSPECTIVE_CAPTURE",
    startedAtUtc,
    finishedAtUtc,
    market: marketMeta,
    snapshots,
    rawFillPolls,
    fillsTruncatedHasMore: anyPollHasMore,
    hasFillsPaginationMetadata,
    minClockProbesRequired: 2,
    clockProbes,
    config: options.config,
    httpBudgetSummary: {
      hard_max_attempts: budget.hardMaxAttempts,
      attempts_used: budget.used,
      attempts_remaining: budget.remaining,
      aborted_on_budget: abortedOnBudget,
    },
  });
}

export interface ParsedSpike02ECliArgs {
  symbol: string;
  snapshotPollCount: number;
  hardMaxHttpAttempts: number;
}

/**
 * Strictly parses and bounds CLI arguments for authorized Spike 02E live runs.
 * - Requires `--authorize-live-spike02e`.
 * - Applies hard upper bounds: `MAX_LIVE_POLLS = 150` and
 *   `MAX_LIVE_HTTP_ATTEMPTS = 200`.
 * - Rejects malformed, empty, unknown, duplicate, fractional, zero, negative,
 *   or out-of-range explicit option values instead of silently defaulting.
 * - Uses documented safe defaults ONLY when an option is genuinely omitted.
 */
export function parseAuthorizedSpike02ECliArgs(
  argv: readonly string[],
): ParsedSpike02ECliArgs {
  assertExplicitSpike02ELiveAuthFlag(argv);

  let symbol: string | undefined;
  let polls: number | undefined;
  let maxAttempts: number | undefined;

  const parseStrictPositiveIntFlag = (
    flagName: string,
    rawValue: string,
    minVal: number,
    maxVal: number,
  ): number => {
    if (!/^\d+$/.test(rawValue)) {
      throw new RangeError(
        `CLI flag "${flagName}" requires a positive integer; received "${rawValue}"`,
      );
    }
    const parsed = Number(rawValue);
    if (!Number.isSafeInteger(parsed) || parsed < minVal) {
      throw new RangeError(
        `CLI flag "${flagName}" must be an integer >= ${minVal}; received ${rawValue}`,
      );
    }
    if (parsed > maxVal) {
      throw new SecurityGuardrailError(
        `CLI flag "${flagName}" (${parsed}) exceeds hard safety ceiling (${maxVal})`,
      );
    }
    return parsed;
  };

  for (const arg of argv) {
    if (arg === SPIKE02E_LIVE_AUTH_FLAG) {
      continue;
    }
    if (arg.startsWith("--symbol=")) {
      if (symbol !== undefined) {
        throw new RangeError('Duplicate CLI flag "--symbol"');
      }
      const raw = arg.slice("--symbol=".length);
      if (raw.length === 0) {
        throw new RangeError('CLI flag "--symbol" requires a non-empty value');
      }
      symbol = PhoenixMarketSymbolSchema.parse(raw);
    } else if (arg.startsWith("--polls=")) {
      if (polls !== undefined) {
        throw new RangeError('Duplicate CLI flag "--polls"');
      }
      polls = parseStrictPositiveIntFlag(
        "--polls",
        arg.slice("--polls=".length),
        1,
        MAX_LIVE_POLLS,
      );
    } else if (arg.startsWith("--max-attempts=")) {
      if (maxAttempts !== undefined) {
        throw new RangeError('Duplicate CLI flag "--max-attempts"');
      }
      maxAttempts = parseStrictPositiveIntFlag(
        "--max-attempts",
        arg.slice("--max-attempts=".length),
        MIN_LIVE_HTTP_ATTEMPTS,
        MAX_LIVE_HTTP_ATTEMPTS,
      );
    } else {
      throw new RangeError(`Unrecognized or malformed CLI argument "${arg}"`);
    }
  }

  return {
    symbol: symbol ?? "SOL",
    snapshotPollCount: polls ?? DEFAULT_LIVE_POLLS,
    hardMaxHttpAttempts: maxAttempts ?? DEFAULT_LIVE_HTTP_ATTEMPTS,
  };
}

export async function executeAuthorizedSpike02ELiveCli(
  argv: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const parsed = parseAuthorizedSpike02ECliArgs(argv);

  const artifact = await collectProspectivePhoenixCalibrationRun({
    symbol: parsed.symbol,
    allowLiveExecution: true,
    snapshotPollCount: parsed.snapshotPollCount,
    hardMaxHttpAttempts: parsed.hardMaxHttpAttempts,
    enforceRateLimitSafetyFloor: true,
  });

  const dataDir = resolve(process.cwd(), "data");
  writeSpike02EArtifacts({
    artifact,
    jsonOutputPath: resolve(dataDir, SPIKE02E_PERMITTED_JSON_FILENAME),
    csvOutputPath: resolve(dataDir, SPIKE02E_PERMITTED_CSV_FILENAME),
    allowedDir: dataDir,
  });
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  executeAuthorizedSpike02ELiveCli().catch((err) => {
    console.error(
      `[SPIKE 02E] Fatal error: ${redactSecrets(err instanceof Error ? err.message : String(err))}`,
    );
    process.exit(1);
  });
}
