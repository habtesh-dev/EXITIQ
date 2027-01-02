import { z } from "zod";
import {
  PHOENIX_PERPS_BASE_URL,
  PhoenixMarketSymbolSchema,
  PhoenixOrderbookLevelSchema,
  parseStrictIso8601TimestampMs,
} from "../perps/phoenix.schema.js";

export const SPIKE02E_SCHEMA_VERSION = "1.0" as const;
export const SPIKE02E_EXPERIMENT_ID =
  "SPIKE_02E_PROSPECTIVE_PHOENIX_CALIBRATION" as const;
export const SPIKE02E_LIVE_AUTH_FLAG = "--authorize-live-spike02e" as const;

export const SPIKE02E_MIN_CLOCK_UNCERTAINTY_MS = 250;
export const SPIKE02E_DEFAULT_MAX_BRACKET_SPAN_MS = 2_500;
export const SPIKE02E_DEFAULT_MAX_MID_DRIFT_BPS = 15;
export const SPIKE02E_DEFAULT_MAX_CLOCK_PROBE_SPREAD_MS = 5_000;
export const SPIKE02E_MIN_SAMPLE_SUFFICIENCY_N = 30;

export const SPIKE02E_PERMITTED_JSON_FILENAME =
  "spike02e_phoenix_calibration.json" as const;
export const SPIKE02E_PERMITTED_CSV_FILENAME =
  "spike02e_phoenix_calibration.csv" as const;

export const SPIKE02E_NOTIONAL_BUCKETS = [
  "UNDER_1K",
  "1K_TO_10K",
  "10K_TO_50K",
  "GTE_50K",
] as const;

export type Spike02ENotionalBucket = (typeof SPIKE02E_NOTIONAL_BUCKETS)[number];

export const Spike02ENotionalBucketSchema = z.enum(SPIKE02E_NOTIONAL_BUCKETS);

export const SPIKE02E_EXCLUSION_REASON_CODES = [
  "EXCLUDED_CLOCK_OFFSET_UNAVAILABLE",
  "EXCLUDED_NO_BRACKETING_SNAPSHOTS",
  "EXCLUDED_SLOT_NOT_ADVANCING",
  "EXCLUDED_DEGRADED_OR_CROSSED_BOOK",
  "EXCLUDED_CAUSALLY_AMBIGUOUS_TIMING",
  "EXCLUDED_STALE_BRACKET_SPAN",
  "EXCLUDED_HIGH_MID_DRIFT",
  "EXCLUDED_UNVERIFIED_DIRECTION",
  "EXCLUDED_MIXED_DIRECTION_TX",
  "EXCLUDED_INVALID_FILL_RECORD",
  "EXCLUDED_WALK_UNAVAILABLE_OR_PARTIAL",
  "QUARANTINED_MULTI_FILL_COLLISION",
] as const;

export type Spike02EExclusionReasonCode =
  (typeof SPIKE02E_EXCLUSION_REASON_CODES)[number];

export const Spike02EExclusionReasonCodeSchema = z.enum(
  SPIKE02E_EXCLUSION_REASON_CODES,
);

export const SPIKE02E_UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const Spike02EUuidV4Schema = z
  .string()
  .regex(SPIKE02E_UUID_V4_REGEX, "Expected valid UUID v4");

export const Spike02EStrictIsoUtcSchema = z
  .string()
  .refine(
    (val) => parseStrictIso8601TimestampMs(val) !== null,
    "Expected valid strict ISO-8601 UTC timestamp",
  );

export const Spike02EFiniteNumberSchema = z.number().finite();
export const Spike02EPositiveFiniteNumberSchema = z
  .number()
  .finite()
  .positive();
export const Spike02ENonNegativeFiniteNumberSchema = z
  .number()
  .finite()
  .nonnegative();
export const Spike02ENonNegativeSafeIntSchema = z
  .number()
  .int()
  .nonnegative()
  .refine((v) => Number.isSafeInteger(v), "Expected safe non-negative integer");

export const Spike02EBookIntegrityStatusSchema = z.enum([
  "NORMAL",
  "CROSSED_OR_LOCKED",
  "ONE_SIDED",
  "EMPTY",
  "DEGRADED_SANITIZED",
]);

export const Spike02EDirectionInferenceStatusSchema = z.enum([
  "EMPIRICAL_OPPOSITE_SIGN_INFERENCE",
  "UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION",
  "NONE",
]);

export const Spike02EMarketMetadataSchema = z
  .object({
    symbol: PhoenixMarketSymbolSchema,
    name: z.string().trim().min(1),
    asset_class: z.string().trim().min(1),
    taker_fee_rate: Spike02ENonNegativeFiniteNumberSchema,
    tick_size: Spike02EPositiveFiniteNumberSchema.nullable(),
    base_lots_decimals: z.number().int(),
  })
  .strict();

export type Spike02EMarketMetadata = z.infer<
  typeof Spike02EMarketMetadataSchema
>;

export const Spike02EClockOffsetProbeSchema = z
  .object({
    probe_id: z.string().trim().min(1),
    symbol: PhoenixMarketSymbolSchema,
    source_endpoint: z
      .string()
      .regex(/^\/v1\/market\/[A-Za-z0-9_-]{1,24}\/stats\/latest$/),
    request_started_at_utc: Spike02EStrictIsoUtcSchema,
    response_received_at_utc: Spike02EStrictIsoUtcSchema,
    request_started_ms: Spike02EFiniteNumberSchema,
    response_received_ms: Spike02EFiniteNumberSchema,
    local_midpoint_ms: Spike02EFiniteNumberSchema,
    rtt_ms: Spike02ENonNegativeFiniteNumberSchema,
    phoenix_server_timestamp_ms: Spike02ENonNegativeSafeIntSchema,
    phoenix_server_timestamp_utc: Spike02EStrictIsoUtcSchema,
    estimated_delta_clock_ms: Spike02EFiniteNumberSchema,
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.response_received_ms < val.request_started_ms) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["response_received_ms"],
        message: "response_received_ms cannot precede request_started_ms",
      });
    }
    const expectedMid = val.request_started_ms + val.rtt_ms / 2;
    if (Math.abs(val.local_midpoint_ms - expectedMid) > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["local_midpoint_ms"],
        message: "local_midpoint_ms must equal request_started_ms + rtt_ms / 2",
      });
    }
    const expectedDelta = val.phoenix_server_timestamp_ms - val.local_midpoint_ms;
    if (Math.abs(val.estimated_delta_clock_ms - expectedDelta) > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["estimated_delta_clock_ms"],
        message:
          "estimated_delta_clock_ms must equal phoenix_server_timestamp_ms - local_midpoint_ms",
      });
    }
  });

export type Spike02EClockOffsetProbe = z.infer<
  typeof Spike02EClockOffsetProbeSchema
>;

export const Spike02EClockCalibrationSummarySchema = z
  .object({
    available: z.boolean(),
    status: z.enum([
      "VALID",
      "UNAVAILABLE_NO_PROBES",
      "UNAVAILABLE_INSUFFICIENT_PROBES",
      "UNAVAILABLE_INCONSISTENT_PROBES",
    ]),
    probe_count: Spike02ENonNegativeSafeIntSchema,
    min_required_probes: Spike02ENonNegativeSafeIntSchema.refine(
      (v) => v >= 1,
      "min_required_probes must be >= 1",
    ),
    delta_clock_ms: Spike02EFiniteNumberSchema.nullable(),
    uncertainty_guard_ms: Spike02ENonNegativeFiniteNumberSchema.nullable(),
    max_deviation_from_median_ms:
      Spike02ENonNegativeFiniteNumberSchema.nullable(),
    probe_half_range_ms: Spike02ENonNegativeFiniteNumberSchema.nullable(),
    max_half_rtt_ms: Spike02ENonNegativeFiniteNumberSchema.nullable(),
    min_uncertainty_floor_ms: z.literal(SPIKE02E_MIN_CLOCK_UNCERTAINTY_MS),
    sign_convention: z.literal("phoenix_server_ms - local_utc_ms"),
    monotonic_note: z.string().min(1),
    reason: z.string().nullable(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.available) {
      if (val.status !== "VALID") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["status"],
          message: "status must be VALID when available is true",
        });
      }
      if (val.probe_count < val.min_required_probes) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["probe_count"],
          message: `probe_count (${val.probe_count}) must be >= min_required_probes (${val.min_required_probes}) when available is true`,
        });
      }
      if (val.delta_clock_ms === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["delta_clock_ms"],
          message: "delta_clock_ms cannot be null when available is true",
        });
      }
      if (val.max_deviation_from_median_ms === null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["max_deviation_from_median_ms"],
          message:
            "max_deviation_from_median_ms cannot be null when available is true",
        });
      }
      if (
        val.uncertainty_guard_ms === null ||
        val.uncertainty_guard_ms < SPIKE02E_MIN_CLOCK_UNCERTAINTY_MS
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["uncertainty_guard_ms"],
          message: `uncertainty_guard_ms must be >= ${SPIKE02E_MIN_CLOCK_UNCERTAINTY_MS} ms`,
        });
      }
    } else {
      if (val.status === "VALID") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["status"],
          message: "status cannot be VALID when available is false",
        });
      }
      if (val.delta_clock_ms !== null || val.uncertainty_guard_ms !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["delta_clock_ms"],
          message:
            "delta_clock_ms and uncertainty_guard_ms must be null when clock calibration is unavailable",
        });
      }
    }
  });

export type Spike02EClockCalibrationSummary = z.infer<
  typeof Spike02EClockCalibrationSummarySchema
>;

export const Spike02ERawL2SnapshotSchema = z
  .object({
    snapshot_id: z.string().trim().min(1),
    symbol: PhoenixMarketSymbolSchema,
    slot: Spike02ENonNegativeSafeIntSchema,
    request_started_at_utc: Spike02EStrictIsoUtcSchema,
    response_received_at_utc: Spike02EStrictIsoUtcSchema,
    request_started_ms: Spike02EFiniteNumberSchema,
    response_received_ms: Spike02EFiniteNumberSchema,
    request_duration_ms: Spike02ENonNegativeFiniteNumberSchema,
    book_integrity_status: Spike02EBookIntegrityStatusSchema,
    best_bid: Spike02EPositiveFiniteNumberSchema.nullable(),
    best_ask: Spike02EPositiveFiniteNumberSchema.nullable(),
    mid_price: Spike02EPositiveFiniteNumberSchema.nullable(),
    discarded_invalid_levels_count: Spike02ENonNegativeSafeIntSchema.nullable(),
    duplicate_overflow_detected: z.boolean(),
    bids: z.array(PhoenixOrderbookLevelSchema),
    asks: z.array(PhoenixOrderbookLevelSchema),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.response_received_ms < val.request_started_ms) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["response_received_ms"],
        message: "response_received_ms cannot precede request_started_ms",
      });
    }
    if (val.book_integrity_status === "NORMAL") {
      if (
        val.best_bid === null ||
        val.best_ask === null ||
        val.mid_price === null
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["book_integrity_status"],
          message:
            "NORMAL book_integrity_status requires non-null best_bid, best_ask, and mid_price",
        });
      } else {
        if (!(val.best_bid < val.best_ask)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["best_bid"],
            message:
              "NORMAL book_integrity_status requires best_bid strictly less than best_ask",
          });
        }
        const expectedMid = (val.best_bid + val.best_ask) / 2;
        const midTol = Math.max(1e-6, expectedMid * 1e-6);
        if (Math.abs(val.mid_price - expectedMid) > midTol) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["mid_price"],
            message:
              "NORMAL book_integrity_status requires mid_price consistent with (best_bid + best_ask) / 2",
          });
        }
      }
      if (val.duplicate_overflow_detected) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["duplicate_overflow_detected"],
          message:
            "NORMAL book_integrity_status requires duplicate_overflow_detected === false",
        });
      }
      if (val.discarded_invalid_levels_count !== 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["discarded_invalid_levels_count"],
          message:
            "NORMAL book_integrity_status requires discarded_invalid_levels_count === 0",
        });
      }
      if (val.bids.length === 0 || val.asks.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["bids"],
          message:
            "NORMAL book_integrity_status requires non-empty bids and asks",
        });
      } else if (val.best_bid !== null && val.best_ask !== null) {
        let maxBid = Number.NEGATIVE_INFINITY;
        for (const [price] of val.bids) {
          if (price > maxBid) maxBid = price;
        }
        let minAsk = Number.POSITIVE_INFINITY;
        for (const [price] of val.asks) {
          if (price < minAsk) minAsk = price;
        }
        const bidTol = Math.max(1e-9, val.best_bid * 1e-9);
        const askTol = Math.max(1e-9, val.best_ask * 1e-9);
        if (Math.abs(maxBid - val.best_bid) > bidTol) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["bids"],
            message:
              "NORMAL book_integrity_status requires top bid level to match best_bid",
          });
        }
        if (Math.abs(minAsk - val.best_ask) > askTol) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["asks"],
            message:
              "NORMAL book_integrity_status requires top ask level to match best_ask",
          });
        }
        if (!(maxBid < minAsk)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["bids"],
            message:
              "NORMAL book_integrity_status cannot contain crossed or locked bid/ask levels",
          });
        }
      }
    }
  });

export type Spike02ERawL2Snapshot = z.infer<typeof Spike02ERawL2SnapshotSchema>;

export const Spike02EGroupedFillTxSchema = z
  .object({
    transaction_signature: z.string().trim().min(1),
    symbol: PhoenixMarketSymbolSchema,
    instruction_type: z.string().trim().min(1),
    inferred_taker_side: z.enum(["taker_sell", "taker_buy", "unknown"]),
    direction_inference_status: Spike02EDirectionInferenceStatusSchema,
    fill_count: Spike02ENonNegativeSafeIntSchema.refine((v) => v >= 1),
    distinct_price_levels: Spike02ENonNegativeSafeIntSchema.refine(
      (v) => v >= 1,
    ),
    total_base_qty: Spike02EPositiveFiniteNumberSchema,
    total_quote_qty: Spike02EPositiveFiniteNumberSchema,
    realized_vwap_price: Spike02EPositiveFiniteNumberSchema,
    touch_price: Spike02EPositiveFiniteNumberSchema.nullable(),
    realized_intra_tx_sweep_bps:
      Spike02ENonNegativeFiniteNumberSchema.nullable(),
    earliest_fill_timestamp_utc: Spike02EStrictIsoUtcSchema,
    latest_fill_timestamp_utc: Spike02EStrictIsoUtcSchema,
    earliest_fill_ms: Spike02EFiniteNumberSchema,
    latest_fill_ms: Spike02EFiniteNumberSchema,
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.latest_fill_ms < val.earliest_fill_ms) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["latest_fill_ms"],
        message: "latest_fill_ms cannot precede earliest_fill_ms",
      });
    }
    if (
      val.direction_inference_status !== "EMPIRICAL_OPPOSITE_SIGN_INFERENCE" &&
      val.inferred_taker_side !== "unknown"
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["inferred_taker_side"],
        message:
          "inferred_taker_side must be unknown unless direction_inference_status is EMPIRICAL_OPPOSITE_SIGN_INFERENCE",
      });
    }
  });

export type Spike02EGroupedFillTx = z.infer<typeof Spike02EGroupedFillTxSchema>;

export const Spike02ESnapshotBracketSchema = z
  .object({
    bracket_id: z.string().trim().min(1),
    pre_snapshot_id: z.string().trim().min(1),
    post_snapshot_id: z.string().trim().min(1),
    pre_slot: Spike02ENonNegativeSafeIntSchema,
    post_slot: Spike02ENonNegativeSafeIntSchema,
    pre_response_received_ms: Spike02EFiniteNumberSchema,
    post_request_started_ms: Spike02EFiniteNumberSchema,
    inter_request_gap_ms: Spike02ENonNegativeFiniteNumberSchema,
    bracket_span_ms: Spike02ENonNegativeFiniteNumberSchema,
    pre_mid_price: Spike02EPositiveFiniteNumberSchema,
    post_mid_price: Spike02EPositiveFiniteNumberSchema,
    mid_drift_bps: Spike02ENonNegativeFiniteNumberSchema,
    causality_window_start_ms: Spike02EFiniteNumberSchema,
    causality_window_end_ms: Spike02EFiniteNumberSchema,
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.post_slot <= val.pre_slot) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["post_slot"],
        message: "post_slot must be strictly greater than pre_slot",
      });
    }
    if (val.causality_window_end_ms < val.causality_window_start_ms) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["causality_window_end_ms"],
        message:
          "causality_window_end_ms cannot precede causality_window_start_ms",
      });
    }
  });

export type Spike02ESnapshotBracket = z.infer<
  typeof Spike02ESnapshotBracketSchema
>;

export const Spike02EPairedObservationSchema = z
  .object({
    observation_id: z.string().trim().min(1),
    symbol: PhoenixMarketSymbolSchema,
    transaction_signature: z.string().trim().min(1),
    notional_bucket: Spike02ENotionalBucketSchema,
    inferred_taker_side: z.enum(["taker_sell", "taker_buy"]),
    mapped_close_side: z.enum(["long", "short"]),
    direction_inference_status: z.literal("EMPIRICAL_OPPOSITE_SIGN_INFERENCE"),
    bracket: Spike02ESnapshotBracketSchema,
    earliest_fill_timestamp_utc: Spike02EStrictIsoUtcSchema,
    latest_fill_timestamp_utc: Spike02EStrictIsoUtcSchema,
    fill_count: Spike02ENonNegativeSafeIntSchema.refine((v) => v >= 1),
    distinct_price_levels: Spike02ENonNegativeSafeIntSchema.refine(
      (v) => v >= 1,
    ),
    executed_base_qty: Spike02EPositiveFiniteNumberSchema,
    executed_notional_usd: Spike02EPositiveFiniteNumberSchema,
    realized_vwap_price: Spike02EPositiveFiniteNumberSchema,
    pre_mid_price: Spike02EPositiveFiniteNumberSchema,
    predicted_vwap_price: Spike02EPositiveFiniteNumberSchema,
    predicted_coverage_pct: z.number().finite().min(0).max(100),
    realized_mid_bps: Spike02EFiniteNumberSchema,
    predicted_mid_bps: Spike02EFiniteNumberSchema,
    epsilon_mid_bps: Spike02EFiniteNumberSchema,
    realized_intra_tx_sweep_bps:
      Spike02ENonNegativeFiniteNumberSchema.nullable(),
    predicted_impact_vs_best_bps: Spike02EFiniteNumberSchema.nullable(),
    epsilon_sweep_bps: Spike02EFiniteNumberSchema.nullable(),
    taker_fee_excluded_from_primary: z.literal(true),
  })
  .strict()
  .superRefine((val, ctx) => {
    const expectedSide =
      val.inferred_taker_side === "taker_sell" ? "long" : "short";
    if (val.mapped_close_side !== expectedSide) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["mapped_close_side"],
        message: `mapped_close_side must be ${expectedSide} for ${val.inferred_taker_side}`,
      });
    }
    const expectedEps = val.realized_mid_bps - val.predicted_mid_bps;
    if (Math.abs(val.epsilon_mid_bps - expectedEps) > 0.02) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["epsilon_mid_bps"],
        message: "epsilon_mid_bps must equal realized_mid_bps - predicted_mid_bps",
      });
    }
  });

export type Spike02EPairedObservation = z.infer<
  typeof Spike02EPairedObservationSchema
>;

export const Spike02EExcludedOrQuarantinedRecordSchema = z
  .object({
    record_id: z.string().trim().min(1),
    symbol: PhoenixMarketSymbolSchema,
    transaction_signature: z.string().trim().min(1).nullable(),
    instruction_type: z.string().trim().min(1).nullable(),
    category: z.enum(["QUARANTINED", "EXCLUDED"]),
    reason_code: Spike02EExclusionReasonCodeSchema,
    detail: z.string().min(1),
    fill_timestamp_utc: Spike02EStrictIsoUtcSchema.nullable(),
    executed_notional_usd: Spike02EPositiveFiniteNumberSchema.nullable(),
  })
  .strict();

export type Spike02EExcludedOrQuarantinedRecord = z.infer<
  typeof Spike02EExcludedOrQuarantinedRecordSchema
>;

export const Spike02EBucketStatsSchema = z
  .object({
    population_key: z.enum(["STRICT_OVERALL", ...SPIKE02E_NOTIONAL_BUCKETS]),
    sample_count: Spike02ENonNegativeSafeIntSchema,
    sample_sufficiency_status: z.enum(["SUFFICIENT", "INSUFFICIENT_SAMPLE"]),
    min_required_n: z.literal(SPIKE02E_MIN_SAMPLE_SUFFICIENCY_N),
    signed_mean_error_bps: Spike02EFiniteNumberSchema.nullable(),
    signed_median_error_bps: Spike02EFiniteNumberSchema.nullable(),
    mae_bps: Spike02ENonNegativeFiniteNumberSchema.nullable(),
    p25_bps: Spike02EFiniteNumberSchema.nullable(),
    p75_bps: Spike02EFiniteNumberSchema.nullable(),
    iqr_bps: Spike02ENonNegativeFiniteNumberSchema.nullable(),
    p95_abs_error_bps: Spike02ENonNegativeFiniteNumberSchema.nullable(),
    fraction_under_predicted: z.number().finite().min(0).max(1).nullable(),
    fraction_over_predicted: z.number().finite().min(0).max(1).nullable(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const expectedSufficiency =
      val.sample_count >= SPIKE02E_MIN_SAMPLE_SUFFICIENCY_N
        ? "SUFFICIENT"
        : "INSUFFICIENT_SAMPLE";
    if (val.sample_sufficiency_status !== expectedSufficiency) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["sample_sufficiency_status"],
        message: `Expected ${expectedSufficiency} for sample_count=${val.sample_count}`,
      });
    }
    const statFields = [
      val.signed_mean_error_bps,
      val.signed_median_error_bps,
      val.mae_bps,
      val.p25_bps,
      val.p75_bps,
      val.iqr_bps,
      val.p95_abs_error_bps,
      val.fraction_under_predicted,
      val.fraction_over_predicted,
    ];
    if (val.sample_count === 0 && statFields.some((f) => f !== null)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["sample_count"],
        message: "All statistical metrics must be null when sample_count is 0",
      });
    }
    if (val.sample_count > 0 && statFields.some((f) => f === null)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["sample_count"],
        message:
          "All statistical metrics must be non-null finite numbers when sample_count > 0",
      });
    }
  });

export type Spike02EBucketStats = z.infer<typeof Spike02EBucketStatsSchema>;

export const Spike02EConfigSchema = z
  .object({
    max_bracket_span_ms: Spike02EPositiveFiniteNumberSchema,
    max_mid_drift_bps: Spike02ENonNegativeFiniteNumberSchema,
    min_clock_uncertainty_ms: z
      .number()
      .finite()
      .min(SPIKE02E_MIN_CLOCK_UNCERTAINTY_MS),
    max_clock_probe_spread_ms: Spike02EPositiveFiniteNumberSchema,
    min_sample_sufficiency_n: z
      .number()
      .int()
      .min(SPIKE02E_MIN_SAMPLE_SUFFICIENCY_N),
  })
  .strict();

export type Spike02EConfig = z.infer<typeof Spike02EConfigSchema>;

export const Spike02EHttpBudgetSummarySchema = z
  .object({
    hard_max_attempts: Spike02ENonNegativeSafeIntSchema.refine((v) => v >= 1),
    attempts_used: Spike02ENonNegativeSafeIntSchema,
    attempts_remaining: Spike02ENonNegativeSafeIntSchema,
    aborted_on_budget: z.boolean(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.attempts_used > val.hard_max_attempts) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["attempts_used"],
        message: "attempts_used cannot exceed hard_max_attempts",
      });
    }
    if (val.attempts_remaining !== val.hard_max_attempts - val.attempts_used) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["attempts_remaining"],
        message: "attempts_remaining must equal hard_max_attempts - attempts_used",
      });
    }
  });

export type Spike02EHttpBudgetSummary = z.infer<
  typeof Spike02EHttpBudgetSummarySchema
>;

export const Spike02EDeduplicationSummarySchema = z
  .object({
    fill_polls_processed: Spike02ENonNegativeSafeIntSchema,
    fills_truncated_has_more: z.boolean(),
    fills_completeness_status: z.enum([
      "COMPLETE_WITHIN_WINDOW",
      "TRUNCATED_HAS_MORE",
      "OFFLINE_INPUT_NO_PAGINATION_METADATA",
    ]),
    raw_fill_rows_received: Spike02ENonNegativeSafeIntSchema,
    duplicate_rows_removed: Spike02ENonNegativeSafeIntSchema,
    invalid_rows_rejected: Spike02ENonNegativeSafeIntSchema,
    unique_valid_rows: Spike02ENonNegativeSafeIntSchema,
    grouped_market_order_tx_count: Spike02ENonNegativeSafeIntSchema,
    mixed_direction_tx_rejected_count: Spike02ENonNegativeSafeIntSchema,
    contamination_event_count: Spike02ENonNegativeSafeIntSchema,
  })
  .strict();

export type Spike02EDeduplicationSummary = z.infer<
  typeof Spike02EDeduplicationSummarySchema
>;

export const Spike02ECalibrationArtifactSchema = z
  .object({
    schema_version: z.literal(SPIKE02E_SCHEMA_VERSION),
    experiment_id: z.literal(SPIKE02E_EXPERIMENT_ID),
    run_id: Spike02EUuidV4Schema,
    mode: z.enum(["OFFLINE_EVALUATION", "AUTHORIZED_PROSPECTIVE_CAPTURE"]),
    source_base_url: z.literal(PHOENIX_PERPS_BASE_URL),
    read_only: z.literal(true),
    prospective_only: z.literal(true),
    started_at_utc: Spike02EStrictIsoUtcSchema,
    finished_at_utc: Spike02EStrictIsoUtcSchema,
    market: Spike02EMarketMetadataSchema,
    config: Spike02EConfigSchema,
    http_budget_summary: Spike02EHttpBudgetSummarySchema,
    clock_probes: z.array(Spike02EClockOffsetProbeSchema),
    clock_calibration: Spike02EClockCalibrationSummarySchema,
    snapshots_captured_count: Spike02ENonNegativeSafeIntSchema,
    deduplication_summary: Spike02EDeduplicationSummarySchema,
    direction_inference_status: Spike02EDirectionInferenceStatusSchema,
    strict_paired_observations: z.array(Spike02EPairedObservationSchema),
    quarantined_and_excluded: z.array(Spike02EExcludedOrQuarantinedRecordSchema),
    statistics: z
      .object({
        strict_overall: Spike02EBucketStatsSchema,
        buckets: z
          .object({
            UNDER_1K: Spike02EBucketStatsSchema,
            "1K_TO_10K": Spike02EBucketStatsSchema,
            "10K_TO_50K": Spike02EBucketStatsSchema,
            GTE_50K: Spike02EBucketStatsSchema,
          })
          .strict(),
      })
      .strict(),
    disclosures: z
      .object({
        prospective_boundary: z.string().min(1),
        no_extrapolation_statement: z.string().min(1),
        direction_inference_note: z.string().min(1),
        rest_polling_slot_gap_note: z.string().min(1),
      })
      .strict(),
  })
  .strict();

export type Spike02ECalibrationArtifact = z.infer<
  typeof Spike02ECalibrationArtifactSchema
>;

export const SPIKE02E_CSV_COLUMNS = [
  "run_id",
  "observation_id",
  "symbol",
  "transaction_signature",
  "notional_bucket",
  "inferred_taker_side",
  "mapped_close_side",
  "direction_inference_status",
  "pre_snapshot_id",
  "post_snapshot_id",
  "pre_slot",
  "post_slot",
  "bracket_span_ms",
  "mid_drift_bps",
  "earliest_fill_timestamp_utc",
  "latest_fill_timestamp_utc",
  "fill_count",
  "distinct_price_levels",
  "executed_base_qty",
  "executed_notional_usd",
  "realized_vwap_price",
  "pre_mid_price",
  "predicted_vwap_price",
  "predicted_coverage_pct",
  "realized_mid_bps",
  "predicted_mid_bps",
  "epsilon_mid_bps",
  "realized_intra_tx_sweep_bps",
  "predicted_impact_vs_best_bps",
  "epsilon_sweep_bps",
  "taker_fee_excluded_from_primary",
] as const;

export const SPIKE02E_CSV_COLUMN_COUNT = 31 as const;

/**
 * Strict RFC-4180 CSV parser returning rows of string cells.
 * - Enforces closing-quote state: after a closing quote, only `,`, LF, CRLF, or
 *   EOF is permitted (rejects trailing characters such as `"abc"def,1`).
 * - Rejects bare CR (`\r` not followed by `\n`) outside quoted fields.
 * - Rejects unterminated quoted fields and unexpected quotes inside unquoted fields.
 */
export function parseRfc4180Csv(csvText: string): string[][] {
  if (typeof csvText !== "string" || csvText.length === 0) {
    throw new Error("CSV artifact must be a non-empty string");
  }
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let justClosedQuote = false;
  let rowHasContent = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
          justClosedQuote = true;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (justClosedQuote) {
      if (ch === ",") {
        row.push(cell);
        cell = "";
        justClosedQuote = false;
        rowHasContent = true;
      } else if (ch === "\r") {
        if (csvText[i + 1] !== "\n") {
          throw new Error(
            "Invalid bare carriage return line ending in CSV artifact",
          );
        }
        i += 1;
        row.push(cell);
        rows.push(row);
        row = [];
        cell = "";
        justClosedQuote = false;
        rowHasContent = false;
      } else if (ch === "\n") {
        row.push(cell);
        rows.push(row);
        row = [];
        cell = "";
        justClosedQuote = false;
        rowHasContent = false;
      } else {
        throw new Error(
          `Unexpected character "${ch}" after closing quote in CSV field`,
        );
      }
      continue;
    }

    if (ch === '"') {
      if (cell.length > 0) {
        throw new Error("Unexpected quote inside unquoted CSV field");
      }
      inQuotes = true;
      rowHasContent = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
      rowHasContent = true;
    } else if (ch === "\r") {
      if (csvText[i + 1] !== "\n") {
        throw new Error(
          "Invalid bare carriage return line ending in CSV artifact",
        );
      }
      i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      rowHasContent = false;
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      rowHasContent = false;
    } else {
      cell += ch;
      rowHasContent = true;
    }
  }

  if (inQuotes) {
    throw new Error("Unterminated quoted field in CSV artifact");
  }
  if (rowHasContent || row.length > 0 || cell.length > 0 || justClosedQuote) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/**
 * Validates that a serialized Spike 02E CSV artifact conforms strictly to
 * `SPIKE02E_CSV_COLUMNS` and contains valid per-row column cardinality.
 */
export function validateSpike02ECsvArtifact(csvText: string): {
  header: string[];
  dataRowCount: number;
} {
  const rows = parseRfc4180Csv(csvText);
  if (rows.length === 0) {
    throw new Error("Spike 02E CSV artifact has no header row");
  }
  const header = rows[0]!;
  if (
    header.length !== SPIKE02E_CSV_COLUMNS.length ||
    header.some((col, idx) => col !== SPIKE02E_CSV_COLUMNS[idx])
  ) {
    throw new Error("Spike 02E CSV header does not match canonical schema");
  }
  for (let i = 1; i < rows.length; i++) {
    const dataRow = rows[i]!;
    if (dataRow.length !== SPIKE02E_CSV_COLUMNS.length) {
      throw new Error(
        `Spike 02E CSV row ${i} has ${dataRow.length} columns; expected ${SPIKE02E_CSV_COLUMNS.length}`,
      );
    }
  }
  return {
    header,
    dataRowCount: rows.length - 1,
  };
}
