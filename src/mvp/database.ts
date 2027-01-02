import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SecurityGuardrailError } from "../providers/jupiter.js";
import type { PerpsExitAssessmentResult } from "../perps/exit-engine.js";
import { MAX_FILLS_SUMMARY_BYTES } from "../perps/fills-analyzer.js";
import { parseStrictIso8601TimestampMs } from "../perps/phoenix.schema.js";
import { PERPS_ASSESSMENT_SCHEMA_VERSION } from "../perps/phoenix.schema.js";
import {
  MvpAssessmentResultSchema,
  type MvpAssessmentHistorySummary,
  type MvpAssessmentResult,
  type MvpEvidenceLevel,
  type MvpScenarioProfile,
} from "./schema.js";
import type { Spike02DPairId } from "../schemas/spike02d.schema.js";

export const DEFAULT_MVP_DB_PATH = resolve(
  process.cwd(),
  "data/mvp/exitiq_mvp.sqlite",
);

export const DEFAULT_MAX_STORED_ASSESSMENTS = 250;
export const DEFAULT_SQLITE_BUSY_TIMEOUT_MS = 3_000;
export const CURRENT_SQLITE_SCHEMA_VERSION = 3;

export class CorruptedPerpsSnapshotError extends Error {
  public readonly savedId: string;

  constructor(savedId: string, reason = "Stored Perps snapshot payload is corrupted or structurally invalid") {
    super(reason);
    this.name = "CorruptedPerpsSnapshotError";
    this.savedId = savedId;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNullableFiniteNumber(value: unknown): value is number | null {
  return value === null || isFiniteNumber(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

const VALID_COLLATERAL_INPUT_MODES = new Set<string>([
  "explicit_collateral",
  "leverage",
  "default_1x",
]);

const VALID_FRESHNESS_STATUSES = new Set<string>([
  "live",
  "stale",
  "unavailable",
]);

function isNullableNonNegativeFiniteNumber(value: unknown): value is number | null {
  return value === null || (isFiniteNumber(value) && value >= 0);
}

function isNullablePositiveFiniteNumber(value: unknown): value is number | null {
  return value === null || (isFiniteNumber(value) && value > 0);
}

function isNullableNonNegativeSafeInteger(value: unknown): value is number | null {
  return value === null || isNonNegativeSafeInteger(value);
}

const DANGEROUS_OBJECT_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

const ALLOWED_MARKET_STATS_CONTEXT_KEYS = new Set<string>([
  "available",
  "status",
  "freshness_status",
  "fetched_at_utc",
  "stats_timestamp_utc",
  "oracle_price",
  "open_interest_base",
  "open_interest_usd",
  "day_volume_base",
  "day_volume_usd",
  "position_pct_of_open_interest",
  "position_pct_of_day_volume",
  "current_market_oi_utilization_pct",
  "remaining_market_oi_headroom_base",
  "remaining_market_oi_headroom_usd",
  "oi_headroom_scope_note",
  "warning",
]);

const VALID_DIRECTION_INFERENCE_STATUSES = new Set<string>([
  "EMPIRICAL_OPPOSITE_SIGN_INFERENCE",
  "UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION",
  "NONE",
]);

const ALLOWED_RECENT_FILLS_CONTEXT_KEYS = new Set<string>([
  "available",
  "status",
  "freshness_status",
  "fetched_at_utc",
  "sample_limit",
  "has_more",
  "raw_fills_count",
  "discarded_rows_count",
  "mixed_direction_tx_count",
  "direction_inference_status",
  "signed_direction_convention_observed",
  "sign_convention_note",
  "window_start_utc",
  "window_end_utc",
  "window_span_seconds",
  "closing_direction_taker_side",
  "closing_direction_order_count",
  "opposite_direction_order_count",
  "market_order_count",
  "median_market_order_usd",
  "max_market_order_usd",
  "total_market_order_volume_usd",
  "multi_level_sweep_count",
  "max_observed_intra_tx_sweep_bps",
  "uncross_crank_fills_count",
  "uncross_crank_volume_usd",
  "liquidation_fills_count",
  "liquidation_volume_usd",
  "other_instruction_fills_count",
  "position_vs_max_recent_fill_multiple",
  "position_vs_median_recent_fill_multiple",
  "top_recent_sweeps",
  "disclosure",
  "warning",
]);

const ALLOWED_RECENT_FILL_SWEEP_KEYS = new Set<string>([
  "transaction_signature",
  "taker_side",
  "notional_usd",
  "base_size",
  "vwap_price",
  "touch_price",
  "fill_count",
  "distinct_price_levels",
  "intra_tx_sweep_bps",
  "timestamp_utc",
]);

const VALID_MARKET_CALENDAR_STATUSES = new Set<string>([
  "available",
  "not_found",
  "unavailable",
  "not_queried",
]);

const VALID_MARKET_CALENDAR_STATES = new Set<string>(["open", "afterHours"]);

const ALLOWED_MARKET_CALENDAR_CONTEXT_KEYS = new Set<string>([
  "available",
  "status",
  "freshness_status",
  "fetched_at_utc",
  "market_calendar_id",
  "loaded_at_utc",
  "current_state",
  "next_market_state",
  "utc_next_transition",
  "disclosure",
  "warning",
]);

function hasOnlyAllowedOwnKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): boolean {
  const proto = Object.getPrototypeOf(obj);
  if (proto !== Object.prototype) {
    return false;
  }
  for (const dangerous of DANGEROUS_OBJECT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(obj, dangerous)) {
      return false;
    }
  }
  for (const key of Reflect.ownKeys(obj)) {
    if (
      typeof key !== "string" ||
      DANGEROUS_OBJECT_KEYS.has(key) ||
      !allowed.has(key)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Runtime structural validator for stored `PerpsExitAssessmentResult` JSON rows
 * read from SQLite. Accepts both valid legacy v1.0 snapshots (which omit newer
 * additive fields like `schema_version`, `collateral_input_mode`, `market_limits`,
 * and `slot_skew`) and current v1.1 snapshots while rejecting truncated, malformed,
 * or type-corrupted payloads before they can reach API callers or UI renderers.
 */
export function isValidStoredPerpsAssessment(
  value: unknown,
): value is PerpsExitAssessmentResult {
  if (!isPlainRecord(value)) return false;
  if (value.assessment_kind !== "PERPS_EXIT_INTELLIGENCE") return false;
  if (value.source !== "PHOENIX_PERPS_PUBLIC_REST_API") return false;
  if (value.read_only !== true) return false;
  if (
    value.schema_version !== undefined &&
    !isNonEmptyString(value.schema_version)
  ) {
    return false;
  }

  const mc = value.market_context;
  if (!isPlainRecord(mc)) return false;
  if (!isNonEmptyString(mc.symbol)) return false;
  if (
    mc.mark_price !== null &&
    !(isFiniteNumber(mc.mark_price) && mc.mark_price > 0)
  ) {
    return false;
  }
  if (!isNonNegativeSafeInteger(mc.orderbook_slot)) return false;
  if (
    mc.mark_price_slot !== null &&
    !isNonNegativeSafeInteger(mc.mark_price_slot)
  ) {
    return false;
  }
  if (!isNullableFiniteNumber(mc.best_bid)) return false;
  if (!isNullableFiniteNumber(mc.best_ask)) return false;
  if (!isNullableFiniteNumber(mc.mid_price)) return false;
  if (!isNullableFiniteNumber(mc.spread_bps)) return false;

  const mkt = value.market;
  if (!isPlainRecord(mkt)) return false;
  if (!isNonEmptyString(mkt.symbol)) return false;
  if (typeof mkt.name !== "string") return false;

  const disc = value.disclaimers;
  if (!isPlainRecord(disc)) return false;
  if (typeof disc.execution !== "string") return false;
  if (typeof disc.margin !== "string") return false;
  if (typeof disc.stress !== "string") return false;

  const pos = value.position;
  if (!isPlainRecord(pos)) return false;
  if (pos.side !== "long" && pos.side !== "short") return false;
  if (
    pos.closing_action !== "SELL_INTO_BIDS" &&
    pos.closing_action !== "BUY_FROM_ASKS"
  ) {
    return false;
  }
  if (!(isFiniteNumber(pos.notional_usd) && pos.notional_usd > 0)) return false;
  if (
    pos.base_size !== null &&
    !(isFiniteNumber(pos.base_size) && pos.base_size >= 0)
  ) {
    return false;
  }
  if (!(isFiniteNumber(pos.collateral_usd) && pos.collateral_usd >= 0)) {
    return false;
  }
  if (
    pos.implied_leverage !== null &&
    !(isFiniteNumber(pos.implied_leverage) && pos.implied_leverage > 0)
  ) {
    return false;
  }
  if (
    pos.collateral_input_mode !== undefined &&
    (typeof pos.collateral_input_mode !== "string" ||
      !VALID_COLLATERAL_INPUT_MODES.has(pos.collateral_input_mode))
  ) {
    return false;
  }

  const est = value.exit_execution_estimate;
  if (!isPlainRecord(est)) return false;
  if (!isNullableFiniteNumber(est.coverage_pct)) return false;
  if (typeof est.sufficient_visible_depth !== "boolean") return false;
  if (!isNullableFiniteNumber(est.vwap_close_price)) return false;
  if (!isNullableFiniteNumber(est.total_estimated_exit_friction_bps)) {
    return false;
  }
  if (!isNullableFiniteNumber(est.total_estimated_exit_friction_usd)) {
    return false;
  }

  const conc = value.orderbook_concentration;
  if (!isPlainRecord(conc)) return false;
  if (conc.closing_side !== "bids" && conc.closing_side !== "asks") {
    return false;
  }
  if (!isNonEmptyString(conc.classification)) return false;
  if (!isNonNegativeSafeInteger(conc.visible_levels_count)) return false;
  if (!isNullableFiniteNumber(conc.top_1_level_share_pct)) return false;
  if (!isNullableFiniteNumber(conc.top_3_levels_share_pct)) return false;
  if (!isNullableFiniteNumber(conc.top_5_levels_share_pct)) return false;
  if (
    conc.total_visible_closing_depth_usd !== undefined &&
    !isNullableFiniteNumber(conc.total_visible_closing_depth_usd)
  ) {
    return false;
  }

  const ra = value.resilience_assessment;
  if (!isPlainRecord(ra)) return false;
  if (!isNonEmptyString(ra.overall_liquidity_verdict)) return false;
  if (typeof ra.plain_language_summary !== "string") return false;
  if (!Array.isArray(ra.dimensions)) return false;
  for (const dim of ra.dimensions) {
    if (
      !isPlainRecord(dim) ||
      !isNonEmptyString(dim.key) ||
      !isNonEmptyString(dim.label) ||
      !isNonEmptyString(dim.status) ||
      typeof dim.headline_value !== "string" ||
      typeof dim.explanation !== "string"
    ) {
      return false;
    }
  }
  if (!Array.isArray(ra.main_risks)) return false;
  for (const risk of ra.main_risks) {
    if (typeof risk !== "string") return false;
  }

  const df = value.data_freshness;
  if (!isPlainRecord(df)) return false;
  if (!isNonEmptyString(df.fetched_at_utc)) return false;
  if (!(isFiniteNumber(df.age_seconds) && df.age_seconds >= 0)) return false;
  if (
    typeof df.freshness_status !== "string" ||
    !VALID_FRESHNESS_STATUSES.has(df.freshness_status)
  ) {
    return false;
  }
  if (typeof df.from_cache !== "boolean") return false;
  if (
    df.slot_skew !== undefined &&
    df.slot_skew !== null &&
    !isNonNegativeSafeInteger(df.slot_skew)
  ) {
    return false;
  }
  if (
    df.mixed_feed_freshness !== undefined &&
    typeof df.mixed_feed_freshness !== "boolean"
  ) {
    return false;
  }
  if (
    df.slot_skew_warning !== undefined &&
    df.slot_skew_warning !== null &&
    typeof df.slot_skew_warning !== "string"
  ) {
    return false;
  }

  if (!Array.isArray(value.depth_ladder)) return false;
  for (const band of value.depth_ladder) {
    if (
      !isPlainRecord(band) ||
      typeof band.band_label !== "string" ||
      !isNullableFiniteNumber(band.covers_position_pct) ||
      !isNullableFiniteNumber(band.notional_usd) ||
      !isNonNegativeSafeInteger(band.levels_count)
    ) {
      return false;
    }
  }

  if (!Array.isArray(value.size_sensitivity_curve)) return false;
  for (const pt of value.size_sensitivity_curve) {
    if (
      !isPlainRecord(pt) ||
      !isFiniteNumber(pt.multiplier) ||
      typeof pt.multiplier_label !== "string" ||
      !isFiniteNumber(pt.notional_usd) ||
      !isNullableFiniteNumber(pt.coverage_pct) ||
      !isNullableFiniteNumber(pt.vwap_close_price) ||
      !isNullableFiniteNumber(pt.total_estimated_exit_friction_bps) ||
      !isNullableFiniteNumber(pt.total_estimated_exit_friction_usd) ||
      typeof pt.sufficient_visible_depth !== "boolean"
    ) {
      return false;
    }
  }

  if (!Array.isArray(value.stress_scenarios)) return false;
  for (const scenario of value.stress_scenarios) {
    if (!isPlainRecord(scenario)) return false;
    if (typeof scenario.label !== "string") return false;
    const assumptions = scenario.assumptions;
    if (
      !isPlainRecord(assumptions) ||
      !isFiniteNumber(assumptions.adverse_price_move_pct) ||
      !isFiniteNumber(assumptions.book_depth_haircut_pct)
    ) {
      return false;
    }
    const mm = scenario.illustrative_maintenance_margin;
    if (
      !isPlainRecord(mm) ||
      typeof mm.status !== "string" ||
      !isNullableFiniteNumber(mm.estimated_buffer_above_maintenance_usd)
    ) {
      return false;
    }
  }

  // Optional additive M4 market_stats_context (omitted on v1.0/v1.1/M3 snapshots)
  if (value.market_stats_context !== undefined) {
    const msc = value.market_stats_context;
    if (!isPlainRecord(msc)) return false;
    if (!hasOnlyAllowedOwnKeys(msc, ALLOWED_MARKET_STATS_CONTEXT_KEYS)) {
      return false;
    }
    if (typeof msc.available !== "boolean") return false;
    if (msc.status !== "available" && msc.status !== "unavailable") {
      return false;
    }
    if (
      typeof msc.freshness_status !== "string" ||
      !VALID_FRESHNESS_STATUSES.has(msc.freshness_status)
    ) {
      return false;
    }
    if (msc.fetched_at_utc !== null && typeof msc.fetched_at_utc !== "string") {
      return false;
    }
    if (
      msc.stats_timestamp_utc !== null &&
      typeof msc.stats_timestamp_utc !== "string"
    ) {
      return false;
    }
    // Field-specific non-negative / positive numeric validation (M4A-02)
    if (
      !isNullablePositiveFiniteNumber(msc.oracle_price) ||
      !isNullableNonNegativeFiniteNumber(msc.open_interest_base) ||
      !isNullableNonNegativeFiniteNumber(msc.open_interest_usd) ||
      !isNullableNonNegativeFiniteNumber(msc.day_volume_base) ||
      !isNullableNonNegativeFiniteNumber(msc.day_volume_usd) ||
      !isNullableNonNegativeFiniteNumber(msc.position_pct_of_open_interest) ||
      !isNullableNonNegativeFiniteNumber(msc.position_pct_of_day_volume) ||
      !isNullableNonNegativeFiniteNumber(msc.current_market_oi_utilization_pct) ||
      !isNullableNonNegativeFiniteNumber(msc.remaining_market_oi_headroom_base) ||
      !isNullableNonNegativeFiniteNumber(msc.remaining_market_oi_headroom_usd)
    ) {
      return false;
    }
    if (typeof msc.oi_headroom_scope_note !== "string") return false;
    if (msc.warning !== null && typeof msc.warning !== "string") return false;
  }

  // Optional additive M4 recent_fills_context (omitted on v1.0/v1.1/M3 snapshots)
  if (value.recent_fills_context !== undefined) {
    const rfc = value.recent_fills_context;
    if (!isPlainRecord(rfc)) return false;
    // Strict own-key allowlist rejects raw_fills, rawFills, fills, data, __proto__, constructor, prototype, and any unexpected keys
    if (!hasOnlyAllowedOwnKeys(rfc, ALLOWED_RECENT_FILLS_CONTEXT_KEYS)) {
      return false;
    }
    if (typeof rfc.available !== "boolean") return false;
    if (
      rfc.status !== "available" &&
      rfc.status !== "empty" &&
      rfc.status !== "unavailable"
    ) {
      return false;
    }
    if (
      typeof rfc.freshness_status !== "string" ||
      !VALID_FRESHNESS_STATUSES.has(rfc.freshness_status)
    ) {
      return false;
    }
    if (rfc.fetched_at_utc !== null && typeof rfc.fetched_at_utc !== "string") {
      return false;
    }
    if (rfc.sample_limit !== 200) return false;
    if (rfc.has_more !== null && typeof rfc.has_more !== "boolean") {
      return false;
    }
    if (
      typeof rfc.direction_inference_status !== "string" ||
      !VALID_DIRECTION_INFERENCE_STATUSES.has(rfc.direction_inference_status)
    ) {
      return false;
    }
    const isEmpiricalDirectionInference =
      rfc.direction_inference_status === "EMPIRICAL_OPPOSITE_SIGN_INFERENCE";
    if (
      !isNonNegativeSafeInteger(rfc.raw_fills_count) ||
      !isNonNegativeSafeInteger(rfc.discarded_rows_count) ||
      !isNonNegativeSafeInteger(rfc.mixed_direction_tx_count) ||
      !isNullableNonNegativeSafeInteger(rfc.closing_direction_order_count) ||
      !isNullableNonNegativeSafeInteger(rfc.opposite_direction_order_count) ||
      !isNonNegativeSafeInteger(rfc.market_order_count) ||
      !isNonNegativeSafeInteger(rfc.multi_level_sweep_count) ||
      !isNonNegativeSafeInteger(rfc.uncross_crank_fills_count) ||
      !isNonNegativeSafeInteger(rfc.liquidation_fills_count) ||
      !isNonNegativeSafeInteger(rfc.other_instruction_fills_count)
    ) {
      return false;
    }
    // Enforce consistency: when direction inference is unavailable/none, directional counts & max sweep bps MUST be null
    if (
      !isEmpiricalDirectionInference &&
      (rfc.closing_direction_order_count !== null ||
        rfc.opposite_direction_order_count !== null ||
        rfc.max_observed_intra_tx_sweep_bps !== null)
    ) {
      return false;
    }
    if (
      rfc.closing_direction_taker_side !== "taker_sell" &&
      rfc.closing_direction_taker_side !== "taker_buy"
    ) {
      return false;
    }
    if (
      rfc.signed_direction_convention_observed !== "BOTH_SIGNS_OBSERVED" &&
      rfc.signed_direction_convention_observed !== "NEGATIVE_ONLY" &&
      rfc.signed_direction_convention_observed !==
        "POSITIVE_ONLY_UNVERIFIED_SIGN_CONVENTION" &&
      rfc.signed_direction_convention_observed !== "NONE"
    ) {
      return false;
    }
    if (typeof rfc.sign_convention_note !== "string") return false;
    if (
      (rfc.window_start_utc !== null &&
        typeof rfc.window_start_utc !== "string") ||
      (rfc.window_end_utc !== null && typeof rfc.window_end_utc !== "string")
    ) {
      return false;
    }
    if (
      rfc.window_span_seconds !== null &&
      !isNonNegativeSafeInteger(rfc.window_span_seconds)
    ) {
      return false;
    }
    // Field-specific non-negative validation for volume/sweep/multiple metrics
    if (
      !isNullableNonNegativeFiniteNumber(rfc.median_market_order_usd) ||
      !isNullableNonNegativeFiniteNumber(rfc.max_market_order_usd) ||
      !isNullableNonNegativeFiniteNumber(rfc.total_market_order_volume_usd) ||
      !isNullableNonNegativeFiniteNumber(rfc.max_observed_intra_tx_sweep_bps) ||
      !isNullableNonNegativeFiniteNumber(rfc.uncross_crank_volume_usd) ||
      !isNullableNonNegativeFiniteNumber(rfc.liquidation_volume_usd) ||
      !isNullableNonNegativeFiniteNumber(
        rfc.position_vs_max_recent_fill_multiple,
      ) ||
      !isNullableNonNegativeFiniteNumber(
        rfc.position_vs_median_recent_fill_multiple,
      )
    ) {
      return false;
    }
    if (!Array.isArray(rfc.top_recent_sweeps) || rfc.top_recent_sweeps.length > 5) {
      return false;
    }
    for (const sweep of rfc.top_recent_sweeps) {
      if (
        !isPlainRecord(sweep) ||
        !hasOnlyAllowedOwnKeys(sweep, ALLOWED_RECENT_FILL_SWEEP_KEYS) ||
        !isNonEmptyString(sweep.transaction_signature) ||
        (sweep.taker_side !== "taker_sell" &&
          sweep.taker_side !== "taker_buy" &&
          sweep.taker_side !== "unknown") ||
        !(isFiniteNumber(sweep.notional_usd) && sweep.notional_usd > 0) ||
        !(isFiniteNumber(sweep.base_size) && sweep.base_size > 0) ||
        !(isFiniteNumber(sweep.vwap_price) && sweep.vwap_price > 0) ||
        !isNullablePositiveFiniteNumber(sweep.touch_price) ||
        !(isNonNegativeSafeInteger(sweep.fill_count) && sweep.fill_count >= 1) ||
        !(
          isNonNegativeSafeInteger(sweep.distinct_price_levels) &&
          sweep.distinct_price_levels >= 1
        ) ||
        !isNullableNonNegativeFiniteNumber(sweep.intra_tx_sweep_bps) ||
        !isNonEmptyString(sweep.timestamp_utc)
      ) {
        return false;
      }
      if (
        !isEmpiricalDirectionInference &&
        (sweep.taker_side !== "unknown" ||
          sweep.touch_price !== null ||
          sweep.intra_tx_sweep_bps !== null)
      ) {
        return false;
      }
    }
    if (typeof rfc.disclosure !== "string") return false;
    if (rfc.warning !== null && typeof rfc.warning !== "string") return false;

    // Enforce strict < 3,072 UTF-8 byte persistence ceiling (M4A-02A)
    let serializedRfc: string;
    try {
      serializedRfc = JSON.stringify(rfc);
    } catch {
      return false;
    }
    if (
      typeof serializedRfc !== "string" ||
      Buffer.byteLength(serializedRfc, "utf-8") >= MAX_FILLS_SUMMARY_BYTES
    ) {
      return false;
    }
  }

  // Optional M5-A market_calendar_context (strict own-key validation; never permits calendarUri or raw payloads)
  if (value.market_calendar_context !== undefined) {
    const mcc = value.market_calendar_context;
    if (!isPlainRecord(mcc)) return false;
    if (!hasOnlyAllowedOwnKeys(mcc, ALLOWED_MARKET_CALENDAR_CONTEXT_KEYS)) {
      return false;
    }
    if (typeof mcc.available !== "boolean") return false;
    if (
      typeof mcc.status !== "string" ||
      !VALID_MARKET_CALENDAR_STATUSES.has(mcc.status)
    ) {
      return false;
    }
    if (
      mcc.freshness_status !== "live" &&
      mcc.freshness_status !== "stale" &&
      mcc.freshness_status !== "unavailable"
    ) {
      return false;
    }
    if (
      mcc.fetched_at_utc !== null &&
      !(
        isNonEmptyString(mcc.fetched_at_utc) &&
        parseStrictIso8601TimestampMs(mcc.fetched_at_utc) !== null
      )
    ) {
      return false;
    }
    if (
      mcc.market_calendar_id !== null &&
      !isNonEmptyString(mcc.market_calendar_id)
    ) {
      return false;
    }
    if (
      mcc.loaded_at_utc !== null &&
      !(
        isNonEmptyString(mcc.loaded_at_utc) &&
        parseStrictIso8601TimestampMs(mcc.loaded_at_utc) !== null
      )
    ) {
      return false;
    }
    if (
      mcc.current_state !== null &&
      !(
        typeof mcc.current_state === "string" &&
        VALID_MARKET_CALENDAR_STATES.has(mcc.current_state)
      )
    ) {
      return false;
    }
    if (
      mcc.next_market_state !== null &&
      !(
        typeof mcc.next_market_state === "string" &&
        VALID_MARKET_CALENDAR_STATES.has(mcc.next_market_state)
      )
    ) {
      return false;
    }
    if (
      mcc.utc_next_transition !== null &&
      !(
        isNonEmptyString(mcc.utc_next_transition) &&
        parseStrictIso8601TimestampMs(mcc.utc_next_transition) !== null
      )
    ) {
      return false;
    }
    if (!isNonEmptyString(mcc.disclosure)) return false;
    if (mcc.warning !== null && typeof mcc.warning !== "string") return false;

    // Cross-field consistency: available vs unavailable/not_found/not_queried
    if (mcc.available === true) {
      if (
        mcc.status !== "available" ||
        mcc.freshness_status === "unavailable" ||
        mcc.current_state === null ||
        mcc.market_calendar_id === null ||
        mcc.loaded_at_utc === null ||
        mcc.fetched_at_utc === null
      ) {
        return false;
      }
    } else {
      if (
        mcc.status === "available" ||
        mcc.freshness_status !== "unavailable" ||
        mcc.current_state !== null ||
        mcc.next_market_state !== null ||
        mcc.utc_next_transition !== null ||
        mcc.market_calendar_id !== null ||
        mcc.loaded_at_utc !== null
      ) {
        return false;
      }
    }
  }

  return true;
}

const PROTECTED_SPIKE_DATA_NAMES = new Set<string>([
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
]);

/**
 * Ensures the MVP SQLite database path can never collide with preserved Spike
 * 01 / 02A / 02B historical datasets.
 */
export function assertIsolatedMvpDbPath(dbPath: string): void {
  if (dbPath === ":memory:") {
    return;
  }
  const lowerName = basename(dbPath).toLowerCase();
  if (PROTECTED_SPIKE_DATA_NAMES.has(lowerName)) {
    throw new SecurityGuardrailError(
      `MVP database path "${dbPath}" conflicts with a preserved historical dataset`,
    );
  }
}

export interface MvpRepositoryOptions {
  /** Maximum retained simulated assessments (FIFO pruning keeps newest rows). */
  maxStoredAssessments?: number;
  /** SQLite busy_timeout in milliseconds. */
  busyTimeoutMs?: number;
}

export interface SavedPerpsAssessmentSummary {
  saved_id: string;
  saved_at_utc: string;
  storage_mode: "LOCAL_SQLITE_SNAPSHOTS";
  symbol: string;
  side: "long" | "short";
  notional_usd: number;
  leverage: number | null;
  mark_price: number;
  orderbook_slot: number;
  freshness_status: string;
  coverage_pct: number | null;
  total_friction_bps: number | null;
  total_friction_usd: number | null;
  spread_bps: number | null;
  top_3_share_pct: number | null;
  overall_verdict: string;
}

export interface SavedPerpsAssessmentRecord {
  schema_version: typeof PERPS_ASSESSMENT_SCHEMA_VERSION;
  saved_id: string;
  saved_at_utc: string;
  storage_mode: "LOCAL_SQLITE_SNAPSHOTS";
  is_saved_snapshot: true;
  assessment: PerpsExitAssessmentResult;
}

/**
 * Persistent SQLite assessment history store backed by Node's built-in
 * `node:sqlite` (`DatabaseSync`) using parameterized prepared statements only,
 * WAL journal mode (for file-backed DBs), busy_timeout, and deterministic FIFO
 * row retention bounding.
 */
export class MvpAssessmentRepository {
  private readonly db: DatabaseSync;
  private readonly dbPath: string;
  private readonly maxStoredAssessments: number;
  private readonly busyTimeoutMs: number;
  private journalMode = "memory";

  constructor(
    dbPath: string = DEFAULT_MVP_DB_PATH,
    options: MvpRepositoryOptions = {},
  ) {
    assertIsolatedMvpDbPath(dbPath);
    const maxStored =
      options.maxStoredAssessments ?? DEFAULT_MAX_STORED_ASSESSMENTS;
    if (!Number.isInteger(maxStored) || maxStored < 1) {
      throw new RangeError(
        `maxStoredAssessments must be a positive integer (got ${String(maxStored)})`,
      );
    }
    const busyTimeout =
      options.busyTimeoutMs ?? DEFAULT_SQLITE_BUSY_TIMEOUT_MS;
    if (!Number.isInteger(busyTimeout) || busyTimeout < 0) {
      throw new RangeError(
        `busyTimeoutMs must be a non-negative integer (got ${String(busyTimeout)})`,
      );
    }

    this.dbPath = dbPath;
    this.maxStoredAssessments = maxStored;
    this.busyTimeoutMs = busyTimeout;

    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.configurePragmas();
    this.initializeSchema();
  }

  private configurePragmas(): void {
    this.db.exec(`PRAGMA busy_timeout = ${this.busyTimeoutMs};`);
    if (this.dbPath !== ":memory:") {
      const row = this.db
        .prepare("PRAGMA journal_mode = WAL;")
        .get() as { journal_mode?: string } | undefined;
      this.journalMode = String(row?.journal_mode ?? "wal").toLowerCase();
      this.db.exec("PRAGMA synchronous = NORMAL;");
    } else {
      const row = this.db
        .prepare("PRAGMA journal_mode;")
        .get() as { journal_mode?: string } | undefined;
      this.journalMode = String(row?.journal_mode ?? "memory").toLowerCase();
    }
  }

  private initializeSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS assessments (
        assessment_id TEXT PRIMARY KEY,
        created_at_utc TEXT NOT NULL,
        data_source_mode TEXT NOT NULL,
        is_simulated INTEGER NOT NULL DEFAULT 1,
        pair_id TEXT NOT NULL,
        input_symbol TEXT NOT NULL,
        output_symbol TEXT NOT NULL,
        target_size_human TEXT NOT NULL,
        target_size_base_units TEXT NOT NULL,
        approx_target_notional_usdc TEXT NOT NULL,
        scenario_profile TEXT NOT NULL,
        evidence_level TEXT NOT NULL,
        primary_display_stratum TEXT NOT NULL,
        primary_display_median_bps TEXT,
        target_brackets_strict_valid INTEGER NOT NULL,
        target_brackets_diagnostic_switched INTEGER NOT NULL,
        target_brackets_excluded_or_quarantined INTEGER NOT NULL,
        full_payload_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_assessments_created_at
        ON assessments (created_at_utc DESC);

      CREATE INDEX IF NOT EXISTS idx_assessments_pair_id
        ON assessments (pair_id, created_at_utc DESC);

      CREATE TABLE IF NOT EXISTS perps_assessments (
        saved_id TEXT PRIMARY KEY,
        saved_at_utc TEXT NOT NULL,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        notional_usd REAL NOT NULL,
        leverage REAL,
        mark_price REAL NOT NULL,
        orderbook_slot INTEGER NOT NULL,
        freshness_status TEXT NOT NULL,
        coverage_pct REAL,
        total_friction_bps REAL,
        total_friction_usd REAL,
        spread_bps REAL,
        top_3_share_pct REAL,
        overall_verdict TEXT NOT NULL,
        full_payload_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_perps_assessments_saved_at
        ON perps_assessments (saved_at_utc DESC);

      CREATE INDEX IF NOT EXISTS idx_perps_assessments_symbol
        ON perps_assessments (symbol, saved_at_utc DESC);
    `);
    this.runMigrations();
  }

  /**
   * Executes idempotent, atomic versioned SQLite migrations using `PRAGMA user_version`.
   *
   * - v1 -> v2: Removed legacy `NOT NULL` on `perps_assessments.top_3_share_pct`.
   * - v2 -> v3: Removes legacy `NOT NULL` constraints on `perps_assessments.coverage_pct`
   *   and `perps_assessments.leverage` (as well as `top_3_share_pct` when upgrading
   *   directly from v1/v0) via a single transactional create-copy-drop-rename rebuild,
   *   preserving all existing rows, IDs, timestamps, numeric values, and indexes.
   */
  private runMigrations(): void {
    const version = this.getSchemaVersion();
    const needsPerpsNullableRebuild = this.hasLegacyPerpsNotNullColumns();
    if (
      version >= CURRENT_SQLITE_SCHEMA_VERSION &&
      !needsPerpsNullableRebuild
    ) {
      return;
    }

    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (this.hasLegacyPerpsNotNullColumns()) {
        this.db.exec(`
          CREATE TABLE perps_assessments__migrated_v3 (
            saved_id TEXT PRIMARY KEY,
            saved_at_utc TEXT NOT NULL,
            symbol TEXT NOT NULL,
            side TEXT NOT NULL,
            notional_usd REAL NOT NULL,
            leverage REAL,
            mark_price REAL NOT NULL,
            orderbook_slot INTEGER NOT NULL,
            freshness_status TEXT NOT NULL,
            coverage_pct REAL,
            total_friction_bps REAL,
            total_friction_usd REAL,
            spread_bps REAL,
            top_3_share_pct REAL,
            overall_verdict TEXT NOT NULL,
            full_payload_json TEXT NOT NULL
          );

          INSERT INTO perps_assessments__migrated_v3 (
            saved_id,
            saved_at_utc,
            symbol,
            side,
            notional_usd,
            leverage,
            mark_price,
            orderbook_slot,
            freshness_status,
            coverage_pct,
            total_friction_bps,
            total_friction_usd,
            spread_bps,
            top_3_share_pct,
            overall_verdict,
            full_payload_json
          )
          SELECT
            saved_id,
            saved_at_utc,
            symbol,
            side,
            notional_usd,
            leverage,
            mark_price,
            orderbook_slot,
            freshness_status,
            coverage_pct,
            total_friction_bps,
            total_friction_usd,
            spread_bps,
            top_3_share_pct,
            overall_verdict,
            full_payload_json
          FROM perps_assessments;

          DROP TABLE perps_assessments;

          ALTER TABLE perps_assessments__migrated_v3
            RENAME TO perps_assessments;

          CREATE INDEX IF NOT EXISTS idx_perps_assessments_saved_at
            ON perps_assessments (saved_at_utc DESC);

          CREATE INDEX IF NOT EXISTS idx_perps_assessments_symbol
            ON perps_assessments (symbol, saved_at_utc DESC);
        `);
      }

      this.db.exec(`PRAGMA user_version = ${CURRENT_SQLITE_SCHEMA_VERSION};`);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private hasLegacyPerpsNotNullColumns(): boolean {
    const columns = this.db
      .prepare("PRAGMA table_info(perps_assessments);")
      .all() as Array<{ name?: string; notnull?: number }>;
    const nullableTargets = new Set([
      "top_3_share_pct",
      "coverage_pct",
      "leverage",
    ]);
    return columns.some(
      (col) =>
        col.name !== undefined &&
        nullableTargets.has(col.name) &&
        Number(col.notnull ?? 0) === 1,
    );
  }

  public getSchemaVersion(): number {
    const row = this.db.prepare("PRAGMA user_version;").get() as
      | { user_version?: number }
      | undefined;
    return Number(row?.user_version ?? 0);
  }

  public saveAssessment(assessment: MvpAssessmentResult): void {
    const validated = MvpAssessmentResultSchema.parse(assessment);
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO assessments (
        assessment_id,
        created_at_utc,
        data_source_mode,
        is_simulated,
        pair_id,
        input_symbol,
        output_symbol,
        target_size_human,
        target_size_base_units,
        approx_target_notional_usdc,
        scenario_profile,
        evidence_level,
        primary_display_stratum,
        primary_display_median_bps,
        target_brackets_strict_valid,
        target_brackets_diagnostic_switched,
        target_brackets_excluded_or_quarantined,
        full_payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.db.exec("BEGIN IMMEDIATE");
    try {
      stmt.run(
        validated.assessment_id,
        validated.assessment_timestamp_utc,
        validated.data_source_mode,
        1,
        validated.pair.pair_id,
        validated.pair.input_symbol,
        validated.pair.output_symbol,
        validated.position.target_size_human,
        validated.position.target_size_base_units,
        validated.position.approx_target_notional_usdc,
        validated.scenario_profile,
        validated.evidence_quality.evidence_level,
        validated.sensitivity_measurement.primary_display_stratum,
        validated.sensitivity_measurement.primary_display_median_bps,
        validated.counts_and_exclusions.target_brackets_strict_valid,
        validated.counts_and_exclusions.target_brackets_diagnostic_switched,
        validated.counts_and_exclusions.target_brackets_excluded_or_quarantined,
        JSON.stringify(validated),
      );
      this.pruneOverflowLocked();
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private pruneOverflowLocked(): void {
    this.db
      .prepare(
        `DELETE FROM assessments
         WHERE assessment_id NOT IN (
           SELECT assessment_id
           FROM assessments
           ORDER BY created_at_utc DESC, rowid DESC
           LIMIT ?
         )`,
      )
      .run(this.maxStoredAssessments);
  }

  public getMaxStoredAssessments(): number {
    return this.maxStoredAssessments;
  }

  public getJournalMode(): string {
    return this.journalMode;
  }

  public getBusyTimeoutMs(): number {
    return this.busyTimeoutMs;
  }

  public listAssessments(options?: {
    limit?: number;
    pairId?: Spike02DPairId;
  }): MvpAssessmentHistorySummary[] {
    const limit = Math.min(Math.max(1, options?.limit ?? 50), 200);
    const rows = options?.pairId
      ? (this.db
          .prepare(
            `SELECT
              assessment_id,
              created_at_utc,
              data_source_mode,
              pair_id,
              input_symbol,
              output_symbol,
              target_size_human,
              target_size_base_units,
              approx_target_notional_usdc,
              scenario_profile,
              evidence_level,
              primary_display_stratum,
              primary_display_median_bps,
              target_brackets_strict_valid,
              target_brackets_diagnostic_switched,
              target_brackets_excluded_or_quarantined
            FROM assessments
            WHERE pair_id = ?
            ORDER BY created_at_utc DESC, rowid DESC
            LIMIT ?`,
          )
          .all(options.pairId, limit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            `SELECT
              assessment_id,
              created_at_utc,
              data_source_mode,
              pair_id,
              input_symbol,
              output_symbol,
              target_size_human,
              target_size_base_units,
              approx_target_notional_usdc,
              scenario_profile,
              evidence_level,
              primary_display_stratum,
              primary_display_median_bps,
              target_brackets_strict_valid,
              target_brackets_diagnostic_switched,
              target_brackets_excluded_or_quarantined
            FROM assessments
            ORDER BY created_at_utc DESC, rowid DESC
            LIMIT ?`,
          )
          .all(limit) as Array<Record<string, unknown>>);

    return rows.map((row) => ({
      assessment_id: String(row.assessment_id),
      created_at_utc: String(row.created_at_utc),
      data_source_mode: "SIMULATED_MOCK_DATA" as const,
      is_simulated: true as const,
      pair_id: String(row.pair_id) as Spike02DPairId,
      input_symbol: String(row.input_symbol),
      output_symbol: "USDC" as const,
      target_size_human: String(row.target_size_human),
      target_size_base_units: String(row.target_size_base_units),
      approx_target_notional_usdc: String(row.approx_target_notional_usdc),
      scenario_profile: String(row.scenario_profile) as MvpScenarioProfile,
      evidence_level: String(row.evidence_level) as MvpEvidenceLevel,
      primary_display_stratum: String(row.primary_display_stratum),
      primary_display_median_bps:
        row.primary_display_median_bps !== null &&
        row.primary_display_median_bps !== undefined
          ? String(row.primary_display_median_bps)
          : null,
      target_brackets_strict_valid: Number(row.target_brackets_strict_valid),
      target_brackets_diagnostic_switched: Number(
        row.target_brackets_diagnostic_switched,
      ),
      target_brackets_excluded_or_quarantined: Number(
        row.target_brackets_excluded_or_quarantined,
      ),
    }));
  }

  public getAssessmentById(assessmentId: string): MvpAssessmentResult | null {
    const row = this.db
      .prepare(
        `SELECT full_payload_json FROM assessments WHERE assessment_id = ?`,
      )
      .get(assessmentId) as { full_payload_json?: string } | undefined;

    if (!row?.full_payload_json) {
      return null;
    }

    const parsed: unknown = JSON.parse(row.full_payload_json);
    return MvpAssessmentResultSchema.parse(parsed);
  }

  public countAssessments(): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM assessments`)
      .get() as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  public savePerpsAssessment(
    assessment: PerpsExitAssessmentResult,
  ): SavedPerpsAssessmentSummary {
    const rawMarkPrice = assessment.market_context.mark_price;
    if (
      rawMarkPrice === null ||
      !Number.isFinite(rawMarkPrice) ||
      rawMarkPrice <= 0
    ) {
      throw new RangeError(
        "Cannot persist Perps assessment with unavailable or non-finite mark_price",
      );
    }
    const rawOrderbookSlot = assessment.market_context.orderbook_slot;
    if (
      rawOrderbookSlot === null ||
      !Number.isSafeInteger(rawOrderbookSlot) ||
      rawOrderbookSlot < 0
    ) {
      throw new RangeError(
        "Cannot persist Perps assessment with unavailable or invalid orderbook_slot",
      );
    }
    const savedId = randomUUID();
    const savedAtUtc = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO perps_assessments (
        saved_id,
        saved_at_utc,
        symbol,
        side,
        notional_usd,
        leverage,
        mark_price,
        orderbook_slot,
        freshness_status,
        coverage_pct,
        total_friction_bps,
        total_friction_usd,
        spread_bps,
        top_3_share_pct,
        overall_verdict,
        full_payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.db.exec("BEGIN IMMEDIATE");
    try {
      stmt.run(
        savedId,
        savedAtUtc,
        assessment.market_context.symbol,
        assessment.position.side,
        assessment.position.notional_usd,
        assessment.position.implied_leverage,
        rawMarkPrice,
        rawOrderbookSlot,
        assessment.data_freshness.freshness_status,
        assessment.exit_execution_estimate.coverage_pct,
        assessment.exit_execution_estimate.total_estimated_exit_friction_bps,
        assessment.exit_execution_estimate.total_estimated_exit_friction_usd,
        assessment.market_context.spread_bps,
        assessment.orderbook_concentration.top_3_levels_share_pct,
        assessment.resilience_assessment.overall_liquidity_verdict,
        JSON.stringify(assessment, (_key, value: unknown) =>
          typeof value === "number" && !Number.isFinite(value) ? null : value,
        ),
      );
      this.db
        .prepare(
          `DELETE FROM perps_assessments
           WHERE saved_id NOT IN (
             SELECT saved_id
             FROM perps_assessments
             ORDER BY saved_at_utc DESC, rowid DESC
             LIMIT ?
           )`,
        )
        .run(this.maxStoredAssessments);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    return {
      saved_id: savedId,
      saved_at_utc: savedAtUtc,
      storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
      symbol: assessment.market_context.symbol,
      side: assessment.position.side,
      notional_usd: assessment.position.notional_usd,
      leverage: assessment.position.implied_leverage,
      mark_price: rawMarkPrice,
      orderbook_slot: rawOrderbookSlot,
      freshness_status: assessment.data_freshness.freshness_status,
      coverage_pct: assessment.exit_execution_estimate.coverage_pct,
      total_friction_bps:
        assessment.exit_execution_estimate.total_estimated_exit_friction_bps,
      total_friction_usd:
        assessment.exit_execution_estimate.total_estimated_exit_friction_usd,
      spread_bps: assessment.market_context.spread_bps,
      top_3_share_pct: assessment.orderbook_concentration.top_3_levels_share_pct,
      overall_verdict: assessment.resilience_assessment.overall_liquidity_verdict,
    };
  }

  public listPerpsAssessments(options?: {
    limit?: number;
    symbol?: string;
  }): SavedPerpsAssessmentSummary[] {
    const limit = Math.min(Math.max(1, options?.limit ?? 50), 200);
    const rows = options?.symbol
      ? (this.db
          .prepare(
            `SELECT
              saved_id,
              saved_at_utc,
              symbol,
              side,
              notional_usd,
              leverage,
              mark_price,
              orderbook_slot,
              freshness_status,
              coverage_pct,
              total_friction_bps,
              total_friction_usd,
              spread_bps,
              top_3_share_pct,
              overall_verdict
            FROM perps_assessments
            WHERE symbol = ?
            ORDER BY saved_at_utc DESC, rowid DESC
            LIMIT ?`,
          )
          .all(options.symbol, limit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            `SELECT
              saved_id,
              saved_at_utc,
              symbol,
              side,
              notional_usd,
              leverage,
              mark_price,
              orderbook_slot,
              freshness_status,
              coverage_pct,
              total_friction_bps,
              total_friction_usd,
              spread_bps,
              top_3_share_pct,
              overall_verdict
            FROM perps_assessments
            ORDER BY saved_at_utc DESC, rowid DESC
            LIMIT ?`,
          )
          .all(limit) as Array<Record<string, unknown>>);

    return rows.map((row) => ({
      saved_id: String(row.saved_id),
      saved_at_utc: String(row.saved_at_utc),
      storage_mode: "LOCAL_SQLITE_SNAPSHOTS" as const,
      symbol: String(row.symbol),
      side: row.side === "short" ? ("short" as const) : ("long" as const),
      notional_usd: Number(row.notional_usd),
      leverage:
        row.leverage !== null && row.leverage !== undefined
          ? Number(row.leverage)
          : null,
      mark_price: Number(row.mark_price),
      orderbook_slot: Number(row.orderbook_slot),
      freshness_status: String(row.freshness_status),
      coverage_pct:
        row.coverage_pct !== null && row.coverage_pct !== undefined
          ? Number(row.coverage_pct)
          : null,
      total_friction_bps:
        row.total_friction_bps !== null && row.total_friction_bps !== undefined
          ? Number(row.total_friction_bps)
          : null,
      total_friction_usd:
        row.total_friction_usd !== null && row.total_friction_usd !== undefined
          ? Number(row.total_friction_usd)
          : null,
      spread_bps:
        row.spread_bps !== null && row.spread_bps !== undefined
          ? Number(row.spread_bps)
          : null,
      top_3_share_pct:
        row.top_3_share_pct !== null && row.top_3_share_pct !== undefined
          ? Number(row.top_3_share_pct)
          : null,
      overall_verdict: String(row.overall_verdict),
    }));
  }

  public getPerpsAssessmentById(
    savedId: string,
  ): SavedPerpsAssessmentRecord | null {
    const row = this.db
      .prepare(
        `SELECT saved_id, saved_at_utc, full_payload_json FROM perps_assessments WHERE saved_id = ?`,
      )
      .get(savedId) as
      | { saved_id?: string; saved_at_utc?: string; full_payload_json?: string }
      | undefined;

    if (!row?.full_payload_json || !row.saved_id || !row.saved_at_utc) {
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(row.full_payload_json);
    } catch {
      throw new CorruptedPerpsSnapshotError(
        String(row.saved_id),
        "Stored Perps snapshot contains malformed JSON",
      );
    }
    if (!isValidStoredPerpsAssessment(parsed)) {
      throw new CorruptedPerpsSnapshotError(
        String(row.saved_id),
        "Stored Perps snapshot failed structural validation",
      );
    }
    return {
      schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
      saved_id: String(row.saved_id),
      saved_at_utc: String(row.saved_at_utc),
      storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
      is_saved_snapshot: true,
      assessment: parsed,
    };
  }

  public close(): void {
    this.db.close();
  }
}
