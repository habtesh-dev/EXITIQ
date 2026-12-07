import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_TIMEOUT_MS,
  JUPITER_SWAP_V2_ORDER_ENDPOINT,
  JupiterQuoteClient,
  SecurityGuardrailError,
} from "../providers/jupiter.js";
import { formatBaseUnits } from "../schemas/jupiter.schema.js";
import {
  DEFAULT_MAX_BRACKET_SPAN_MS,
  DEFAULT_MAX_REF_DRIFT_BPS_HUNDREDTHS,
  SPIKE02A_HARD_MAX_HTTP_ATTEMPTS,
  SPIKE02A_INTER_SWEEP_DELAY_MS,
  SPIKE02A_PLANNED_REQUESTS,
  SPIKE02A_REFERENCE_AMOUNT_BASE_UNITS,
  SPIKE02A_SOL_MINT,
  SPIKE02A_SWEEP_COUNT,
  SPIKE02A_TARGET_LADDER_BASE_UNITS,
  SPIKE02A_USDC_MINT,
  Spike02ABracketsArtifactSchema,
  Spike02ARawArtifactSchema,
  Spike02ARawObservationSchema,
  evaluateBracket,
  summarizeBracketsBySize,
  type AbortReason,
  type QuoteRole,
  type Spike02ABracket,
  type Spike02ABracketsArtifact,
  type Spike02ARawArtifact,
  type Spike02ARawObservation,
  type SweepSummary,
} from "../schemas/spike02a.schema.js";
import {
  DEFAULT_MAX_RETRIES,
  MIN_SEQUENTIAL_DELAY_MS,
  SequentialRateLimiter,
  defaultSleep,
} from "../utils/rate-limit.js";
import { escapeCsvCell } from "./quote-validation.js";

export const DEFAULT_SPIKE02A_PRNG_SEED = 20260201;

export const SPIKE02A_RAW_CSV_COLUMNS = [
  "run_id",
  "sweep_index",
  "sequence_index",
  "quote_role",
  "attempt_count",
  "observation_id",
  "timestamp_utc",
  "request_started_at_utc",
  "response_received_at_utc",
  "request_duration_ms",
  "cooldown_before_next_request_ms",
  "input_mint",
  "output_mint",
  "input_amount_base_units",
  "output_amount_base_units",
  "router",
  "fee_bps",
  "fee_mint",
  "other_amount_threshold",
  "price_impact",
  "route_plan",
  "accounting_observations",
  "http_status",
  "provider_error",
  "data_completeness",
  "unknown_fields",
] as const;

export const SPIKE02A_BRACKETS_CSV_COLUMNS = [
  "run_id",
  "sweep_index",
  "bracket_id",
  "is_null_control",
  "target_size_base_units",
  "target_size_human",
  "ref_size_base_units",
  "ref_pre_observation_id",
  "target_observation_id",
  "ref_post_observation_id",
  "ref_pre_midpoint_utc",
  "target_midpoint_utc",
  "ref_post_midpoint_utc",
  "bracket_span_ms",
  "interpolation_alpha",
  "ref_pre_router",
  "target_router",
  "ref_post_router",
  "router_regime",
  "target_swap_type",
  "ref_pre_rate",
  "target_rate",
  "ref_post_rate",
  "interpolated_ref_rate",
  "ref_drift_bps",
  "bracketed_sensitivity_bps",
  "provider_price_impact",
  "usd_ref_deviation_bps",
  "target_fee_bps",
  "target_accounting_discrepancy_count",
  "bracket_status",
  "bracket_quality",
  "exclusion_reason",
] as const;

const PROTECTED_SPIKE01_FILES = new Set<string>([
  "quotes.json",
  "quotes.csv",
  "technical_spike_01.md",
  "technical_spike_01_1_audit.md",
  "technical_spike_02_design.md",
]);

/**
 * Ensures Spike 02A output files can never overwrite preserved Spike 01
 * observations or prior reports.
 */
export function assertIsolatedSpike02AOutputPath(filePath: string): void {
  const lowerName = basename(filePath).toLowerCase();
  if (PROTECTED_SPIKE01_FILES.has(lowerName)) {
    throw new SecurityGuardrailError(
      `Spike 02A output path "${filePath}" conflicts with a preserved Spike 01 / design file`,
    );
  }
}

/**
 * Deterministic 32-bit PRNG (Mulberry32) for reproducible per-sweep target
 * permutation without Math.random().
 */
export function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * Returns a deterministic Fisher-Yates permutation of `items` for a given seed.
 */
export function shuffleDeterministic<T>(items: readonly T[], seed: number): T[] {
  const result = [...items];
  const nextRand = createMulberry32(seed);
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(nextRand() * (i + 1));
    const tmp = result[i]!;
    result[i] = result[j]!;
    result[j] = tmp;
  }
  return result;
}

export interface PlannedSweepStep {
  sequenceIndex: number;
  role: QuoteRole;
  amountBaseUnits: string;
}

/**
 * Builds a chained alternating bracket sequence for `targetOrder`:
 *   R_0 -> T_1 -> R_1 -> T_2 -> R_2 -> ... -> T_m -> R_m
 * Total steps = 2 * targetOrder.length + 1 (13 steps for 6 targets).
 */
export function buildChainedSweepSchedule(
  targetOrder: readonly string[],
  refAmountBaseUnits: string = SPIKE02A_REFERENCE_AMOUNT_BASE_UNITS,
): PlannedSweepStep[] {
  const steps: PlannedSweepStep[] = [];
  let seq = 0;

  steps.push({
    sequenceIndex: seq++,
    role: "ref_open",
    amountBaseUnits: refAmountBaseUnits,
  });

  for (let i = 0; i < targetOrder.length; i++) {
    steps.push({
      sequenceIndex: seq++,
      role: "target",
      amountBaseUnits: targetOrder[i]!,
    });
    steps.push({
      sequenceIndex: seq++,
      role: i === targetOrder.length - 1 ? "ref_close" : "ref_shared",
      amountBaseUnits: refAmountBaseUnits,
    });
  }

  return steps;
}

export function serializeSpike02ARawObservationsToCsv(
  observations: readonly Spike02ARawObservation[],
): string {
  const header = SPIKE02A_RAW_CSV_COLUMNS.join(",");
  const rows = observations.map((obs) => {
    const cells: string[] = [
      obs.run_id,
      String(obs.sweep_index),
      String(obs.sequence_index),
      obs.quote_role,
      String(obs.attempt_count),
      obs.observation_id,
      obs.timestamp_utc,
      obs.request_started_at_utc,
      obs.response_received_at_utc ?? "",
      String(obs.request_duration_ms),
      obs.cooldown_before_next_request_ms !== null
        ? String(obs.cooldown_before_next_request_ms)
        : "",
      obs.input_mint,
      obs.output_mint,
      obs.input_amount_base_units,
      obs.output_amount_base_units ?? "",
      obs.router ?? "",
      obs.fee_bps !== null ? String(obs.fee_bps) : "",
      obs.fee_mint ?? "",
      obs.other_amount_threshold ?? "",
      obs.price_impact ?? "",
      obs.route_plan !== null ? JSON.stringify(obs.route_plan) : "",
      obs.accounting_observations.length > 0
        ? JSON.stringify(obs.accounting_observations)
        : "",
      obs.http_status !== null ? String(obs.http_status) : "",
      obs.provider_error ?? "",
      obs.data_completeness,
      Object.keys(obs.unknown_fields).length > 0
        ? JSON.stringify(obs.unknown_fields)
        : "",
    ];
    return cells.map(escapeCsvCell).join(",");
  });
  return `${[header, ...rows].join("\n")}\n`;
}

export function serializeSpike02ABracketsToCsv(
  brackets: readonly Spike02ABracket[],
): string {
  const header = SPIKE02A_BRACKETS_CSV_COLUMNS.join(",");
  const rows = brackets.map((b) => {
    const cells: string[] = [
      b.run_id,
      String(b.sweep_index),
      b.bracket_id,
      String(b.is_null_control),
      b.target_size_base_units,
      b.target_size_human,
      b.ref_size_base_units,
      b.ref_pre_observation_id,
      b.target_observation_id,
      b.ref_post_observation_id,
      b.ref_pre_midpoint_utc ?? "",
      b.target_midpoint_utc ?? "",
      b.ref_post_midpoint_utc ?? "",
      b.bracket_span_ms !== null ? String(b.bracket_span_ms) : "",
      b.interpolation_alpha ?? "",
      b.ref_pre_router ?? "",
      b.target_router ?? "",
      b.ref_post_router ?? "",
      b.router_regime ?? "",
      b.target_swap_type ?? "",
      b.ref_pre_rate ?? "",
      b.target_rate ?? "",
      b.ref_post_rate ?? "",
      b.interpolated_ref_rate ?? "",
      b.ref_drift_bps ?? "",
      b.bracketed_sensitivity_bps ?? "",
      b.provider_price_impact ?? "",
      b.usd_ref_deviation_bps ?? "",
      b.target_fee_bps !== null ? String(b.target_fee_bps) : "",
      String(b.target_accounting_discrepancy_count),
      b.bracket_status,
      b.bracket_quality,
      b.exclusion_reason ?? "",
    ];
    return cells.map(escapeCsvCell).join(",");
  });
  return `${[header, ...rows].join("\n")}\n`;
}

export interface Spike02ARunOptions {
  /** Number of chained sweeps (approved default & cap: 6 -> 78 planned requests). */
  sweepsPlanned?: number;
  /** Deterministic PRNG seed for per-sweep target ordering. */
  prngSeed?: number;
  /** Minimum post-completion cooldown between requests (floor enforced: 2500 ms). */
  minIntervalMs?: number;
  /** Pause between sweeps in milliseconds (approved default: 300000 ms = 5 min). */
  interSweepDelayMs?: number;
  /** Hard HTTP attempt ceiling including retries (default & cap: 200). */
  hardMaxHttpAttempts?: number;
  /** Per-attempt HTTP timeout in ms (default: 10000). */
  timeoutMs?: number;
  /** Bounded retries for transient errors only (default: 2). */
  maxRetries?: number;
  /** Maximum bracket span in ms before flagging `degraded_span` (default: 20000). */
  maxBracketSpanMs?: number;
  /** Maximum reference drift in hundredths of a bps before flagging `high_drift` (default: 2500 = 25.00 bps). */
  maxRefDriftBpsHundredths?: bigint;
  /** Injectable fetch implementation (defaults to native `fetch`). */
  fetchImpl?: typeof fetch;
  /** Injectable sleep function for both rate limiter and inter-sweep pause in tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable monotonic clock (ms) for tests. */
  nowMs?: () => number;
  /** Injectable UTC ISO-8601 generator for tests. */
  nowIso?: () => string;
  /** Injectable UUID generator for deterministic tests. */
  generateId?: () => string;
  /** Isolated output paths (optional; omitted in unit tests unless explicitly provided). */
  rawJsonOutputPath?: string;
  rawCsvOutputPath?: string;
  bracketsJsonOutputPath?: string;
  bracketsCsvOutputPath?: string;
}

export interface Spike02ARunResult {
  rawArtifact: Spike02ARawArtifact;
  bracketsArtifact: Spike02ABracketsArtifact;
}

/**
 * Circuit-breaker state tracker enforcing Spike 02A stop conditions.
 */
class Spike02ACircuitBreaker {
  private consecutiveAuthErrors = 0;
  private consecutiveRateLimits = 0;
  private consecutiveInvalid = 0;
  private totalObservations = 0;
  private totalFailedOrInvalid = 0;

  public inspect(obs: Spike02ARawObservation): AbortReason | null {
    this.totalObservations += 1;

    // 1. Auth errors (401/403)
    if (obs.http_status === 401 || obs.http_status === 403) {
      this.consecutiveAuthErrors += 1;
    } else {
      this.consecutiveAuthErrors = 0;
    }

    // 2. Rate-limit exhaustion (429 persisting after bounded retries)
    if (obs.http_status === 429) {
      this.consecutiveRateLimits += 1;
    } else {
      this.consecutiveRateLimits = 0;
    }

    // 3. Schema / security anomaly (consecutive invalid or unexpected transaction payload)
    const unexpectedTransactionAnomaly =
      obs.data_completeness === "invalid" &&
      obs.provider_error !== null &&
      obs.provider_error.toLowerCase().includes("transaction");

    if (obs.data_completeness === "invalid") {
      this.consecutiveInvalid += 1;
    } else {
      this.consecutiveInvalid = 0;
    }

    // 4. Overall non-200 / invalid error share
    if (
      obs.http_status !== 200 ||
      obs.data_completeness === "invalid" ||
      obs.data_completeness === "error"
    ) {
      this.totalFailedOrInvalid += 1;
    }

    if (unexpectedTransactionAnomaly || this.consecutiveInvalid >= 3) {
      return "schema_or_security_anomaly";
    }
    if (this.consecutiveAuthErrors >= 3) {
      return "consecutive_auth_errors";
    }
    if (this.consecutiveRateLimits >= 3) {
      return "consecutive_rate_limits";
    }
    // Strictly > 25% once >= 10 observations attempted (exact integer check).
    if (
      this.totalObservations >= 10 &&
      this.totalFailedOrInvalid * 4 > this.totalObservations
    ) {
      return "excessive_error_rate";
    }

    return null;
  }
}

/**
 * Executes Technical Spike 02A: Controlled Position-Size Exit Sensitivity
 * Measurement on SOL -> USDC using 6 chained alternating bracketed sweeps
 * (maximum 78 planned requests), unauthenticated Jupiter Swap V2 default
 * meta-routing, >= 2,500 ms post-completion cooldown, 5-minute inter-sweep
 * spacing, and a hard 200-attempt ceiling.
 */
export async function runSpike02AExperiment(
  options: Spike02ARunOptions = {},
): Promise<Spike02ARunResult> {
  const sweepsPlanned = options.sweepsPlanned ?? SPIKE02A_SWEEP_COUNT;
  if (!Number.isInteger(sweepsPlanned) || sweepsPlanned < 1) {
    throw new RangeError("sweepsPlanned must be a positive integer");
  }
  if (sweepsPlanned > SPIKE02A_SWEEP_COUNT) {
    throw new RangeError(
      `Spike 02A allows at most ${SPIKE02A_SWEEP_COUNT} sweeps (${SPIKE02A_PLANNED_REQUESTS} planned requests); received ${sweepsPlanned}`,
    );
  }

  const plannedRequests =
    sweepsPlanned * (SPIKE02A_TARGET_LADDER_BASE_UNITS.length * 2 + 1);
  if (plannedRequests > SPIKE02A_PLANNED_REQUESTS) {
    throw new RangeError(
      `Spike 02A planned request budget cannot exceed ${SPIKE02A_PLANNED_REQUESTS}`,
    );
  }

  const hardMaxHttpAttempts =
    options.hardMaxHttpAttempts ?? SPIKE02A_HARD_MAX_HTTP_ATTEMPTS;
  if (
    !Number.isInteger(hardMaxHttpAttempts) ||
    hardMaxHttpAttempts < 1 ||
    hardMaxHttpAttempts > SPIKE02A_HARD_MAX_HTTP_ATTEMPTS
  ) {
    throw new RangeError(
      `hardMaxHttpAttempts must be an integer between 1 and ${SPIKE02A_HARD_MAX_HTTP_ATTEMPTS}`,
    );
  }

  const minIntervalMs = Math.max(
    options.minIntervalMs ?? MIN_SEQUENTIAL_DELAY_MS,
    MIN_SEQUENTIAL_DELAY_MS,
  );
  const interSweepDelayMs =
    options.interSweepDelayMs ?? SPIKE02A_INTER_SWEEP_DELAY_MS;
  if (!Number.isFinite(interSweepDelayMs) || interSweepDelayMs < 0) {
    throw new RangeError(
      "interSweepDelayMs must be a finite non-negative number",
    );
  }

  if (options.rawJsonOutputPath) {
    assertIsolatedSpike02AOutputPath(options.rawJsonOutputPath);
  }
  if (options.rawCsvOutputPath) {
    assertIsolatedSpike02AOutputPath(options.rawCsvOutputPath);
  }
  if (options.bracketsJsonOutputPath) {
    assertIsolatedSpike02AOutputPath(options.bracketsJsonOutputPath);
  }
  if (options.bracketsCsvOutputPath) {
    assertIsolatedSpike02AOutputPath(options.bracketsCsvOutputPath);
  }

  const prngSeed = (options.prngSeed ?? DEFAULT_SPIKE02A_PRNG_SEED) >>> 0;
  const maxBracketSpanMs =
    options.maxBracketSpanMs ?? DEFAULT_MAX_BRACKET_SPAN_MS;
  const maxRefDriftBpsHundredths =
    options.maxRefDriftBpsHundredths ?? DEFAULT_MAX_REF_DRIFT_BPS_HUNDREDTHS;

  const sleep = options.sleep ?? defaultSleep;
  const nowMs = options.nowMs ?? (() => performance.now());
  const nowIso = options.nowIso ?? (() => new Date().toISOString());
  const generateId = options.generateId ?? (() => randomUUID());

  const runId = generateId();
  const startedAtUtc = nowIso();

  const rateLimiter = new SequentialRateLimiter({
    minIntervalMs,
    now: nowMs,
    sleep,
  });

  const baseFetch = options.fetchImpl ?? globalThis.fetch;
  let totalHttpAttempts = 0;

  // Hard, unbreakable HTTP attempt ceiling wrapper + unauthenticated header guard.
  const budgetedUnauthenticatedFetch: typeof fetch = async (input, init) => {
    if (totalHttpAttempts >= hardMaxHttpAttempts) {
      throw new SecurityGuardrailError(
        `Hard HTTP attempt ceiling (${hardMaxHttpAttempts}) reached`,
      );
    }

    // Explicitly assert unauthenticated Spike 02A mode: never send x-api-key.
    const headers = new Headers(init?.headers);
    if (headers.has("x-api-key") || headers.has("authorization")) {
      throw new SecurityGuardrailError(
        "Spike 02A is strictly unauthenticated; credential headers are forbidden",
      );
    }

    totalHttpAttempts += 1;
    return baseFetch(input, init);
  };

  // Construct JupiterQuoteClient with apiKey explicitly omitted (unauthenticated).
  const createClientForBudget = (remainingRetriesAllowed: number) =>
    new JupiterQuoteClient({
      endpoint: JUPITER_SWAP_V2_ORDER_ENDPOINT,
      apiKey: undefined,
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxRetries: Math.min(
        options.maxRetries ?? DEFAULT_MAX_RETRIES,
        Math.max(0, remainingRetriesAllowed),
      ),
      rateLimiter,
      fetchImpl: budgetedUnauthenticatedFetch,
      nowMs,
      nowIso,
      generateId,
    });

  const rawObservations: Spike02ARawObservation[] = [];
  const brackets: Spike02ABracket[] = [];
  const sweepSummaries: SweepSummary[] = [];
  const circuitBreaker = new Spike02ACircuitBreaker();

  let sweepsCompleted = 0;
  let abortReason: AbortReason | null = null;
  let previousFinalAttemptFinishedAtMs: number | null = null;

  for (let sweepIndex = 0; sweepIndex < sweepsPlanned; sweepIndex++) {
    if (abortReason !== null) {
      break;
    }

    // Enforce inter-sweep delay (5 minutes in approved live configuration) before sweeps > 0.
    if (sweepIndex > 0 && interSweepDelayMs > 0) {
      await sleep(interSweepDelayMs);
    }

    const sweepSeed = (prngSeed + Math.imul(sweepIndex + 1, 2_654_435_761)) >>> 0;
    const targetOrder = shuffleDeterministic(
      SPIKE02A_TARGET_LADDER_BASE_UNITS,
      sweepSeed,
    );
    const schedule = buildChainedSweepSchedule(
      targetOrder,
      SPIKE02A_REFERENCE_AMOUNT_BASE_UNITS,
    );

    const sweepObservations: Spike02ARawObservation[] = [];
    let sweepFinishedCleanly = true;

    for (const step of schedule) {
      const remainingAttempts = hardMaxHttpAttempts - totalHttpAttempts;
      if (remainingAttempts <= 0) {
        abortReason = "request_budget_reached";
        sweepFinishedCleanly = false;
        break;
      }

      // Cap retries for this quote so total HTTP attempts cannot exceed hardMaxHttpAttempts.
      const client = createClientForBudget(remainingAttempts - 1);
      const timed = await client.getReadOnlyQuoteWithTiming({
        inputMint: SPIKE02A_SOL_MINT,
        outputMint: SPIKE02A_USDC_MINT,
        amount: step.amountBaseUnits,
      });

      if (
        previousFinalAttemptFinishedAtMs !== null &&
        rawObservations.length > 0
      ) {
        const measuredCooldownMs = Math.max(
          0,
          Math.round(
            timed.firstAttemptStartedAtMs - previousFinalAttemptFinishedAtMs,
          ),
        );
        const prevIdx = rawObservations.length - 1;
        rawObservations[prevIdx] = Spike02ARawObservationSchema.parse({
          ...rawObservations[prevIdx]!,
          cooldown_before_next_request_ms: measuredCooldownMs,
        });
        // Mirror cooldown update inside current sweep slice if prior obs belongs to this sweep.
        if (sweepObservations.length > 0) {
          const prevSweepIdx = sweepObservations.length - 1;
          if (
            sweepObservations[prevSweepIdx]!.observation_id ===
            rawObservations[prevIdx]!.observation_id
          ) {
            sweepObservations[prevSweepIdx] = rawObservations[prevIdx]!;
          }
        }
      }

      const rawObs = Spike02ARawObservationSchema.parse({
        ...timed.observation,
        run_id: runId,
        sweep_index: sweepIndex,
        sequence_index: step.sequenceIndex,
        quote_role: step.role,
        attempt_count: timed.attemptCount,
      });

      rawObservations.push(rawObs);
      sweepObservations.push(rawObs);
      previousFinalAttemptFinishedAtMs = timed.finalAttemptFinishedAtMs;

      // Check hard budget ceiling and circuit breakers after persisting the observation.
      const breakerTrigger = circuitBreaker.inspect(rawObs);
      if (breakerTrigger !== null) {
        abortReason = breakerTrigger;
        sweepFinishedCleanly = false;
        break;
      }

      if (
        totalHttpAttempts >= hardMaxHttpAttempts &&
        step.sequenceIndex < schedule.length - 1
      ) {
        abortReason = "request_budget_reached";
        sweepFinishedCleanly = false;
        break;
      }
    }

    // Assemble all complete triplets [2k, 2k+1, 2k+2] captured in this sweep.
    const sweepBrackets: Spike02ABracket[] = [];
    for (let k = 0; 2 * k + 2 < sweepObservations.length; k++) {
      const refPre = sweepObservations[2 * k]!;
      const target = sweepObservations[2 * k + 1]!;
      const refPost = sweepObservations[2 * k + 2]!;
      const bracket = evaluateBracket({
        runId,
        sweepIndex,
        bracketId: generateId(),
        refPre,
        target,
        refPost,
        maxBracketSpanMs,
        maxRefDriftBpsHundredths,
      });
      brackets.push(bracket);
      sweepBrackets.push(bracket);
    }

    if (sweepFinishedCleanly) {
      sweepsCompleted += 1;
    }

    const firstSweepObs = sweepObservations[0];
    const lastSweepObs = sweepObservations[sweepObservations.length - 1];

    sweepSummaries.push({
      sweep_index: sweepIndex,
      target_order_base_units: targetOrder,
      requests_attempted: sweepObservations.length,
      http_200_valid_count: sweepObservations.filter(
        (o) =>
          o.http_status === 200 &&
          (o.data_completeness === "complete" ||
            o.data_completeness === "partial"),
      ).length,
      brackets_clean_count: sweepBrackets.filter(
        (b) => b.bracket_quality === "clean",
      ).length,
      brackets_excluded_count: sweepBrackets.filter(
        (b) => b.bracket_quality !== "clean",
      ).length,
      started_at_utc: firstSweepObs ? firstSweepObs.request_started_at_utc : null,
      finished_at_utc: lastSweepObs
        ? (lastSweepObs.response_received_at_utc ?? lastSweepObs.timestamp_utc)
        : null,
    });
  }

  const finishedAtUtc = nowIso();

  const summaryBySize = summarizeBracketsBySize(
    brackets,
    SPIKE02A_TARGET_LADDER_BASE_UNITS,
    SPIKE02A_REFERENCE_AMOUNT_BASE_UNITS,
  );

  const rawArtifact = Spike02ARawArtifactSchema.parse({
    experiment:
      "EXITIQ Technical Spike 02A — Controlled Position-Size Exit Sensitivity (SOL -> USDC)",
    spike_id: "TECHNICAL_SPIKE_02A",
    methodology_note:
      "Exploratory measurement only (not statistical proof). Six chained alternating bracketed sweeps on SOL -> USDC using unauthenticated Jupiter Swap API V2 default meta-routing.",
    provider: "Jupiter Swap API V2",
    endpoint: JUPITER_SWAP_V2_ORDER_ENDPOINT,
    input_mint: SPIKE02A_SOL_MINT,
    output_mint: SPIKE02A_USDC_MINT,
    read_only: true,
    taker_supplied: false,
    api_key_configured: false,
    routing_mode: "default_meta_routing_only",
    run_id: runId,
    prng_seed: prngSeed,
    sweeps_planned: sweepsPlanned,
    sweeps_completed: sweepsCompleted,
    planned_requests: plannedRequests,
    total_http_attempts: totalHttpAttempts,
    hard_max_http_attempts: hardMaxHttpAttempts,
    min_interval_ms: minIntervalMs,
    inter_sweep_delay_ms: interSweepDelayMs,
    started_at_utc: startedAtUtc,
    finished_at_utc: finishedAtUtc,
    abort_reason: abortReason,
    observations: rawObservations,
  });

  const bracketsArtifact = Spike02ABracketsArtifactSchema.parse({
    experiment:
      "EXITIQ Technical Spike 02A — Bracketed Position-Size Exit Sensitivity Summary",
    spike_id: "TECHNICAL_SPIKE_02A",
    methodology_note:
      "Exploratory measurement only (not statistical proof). Never interpolates across missing quotes or unstable references (R_pre.router !== R_post.router).",
    rounding_policy:
      "Exact BigInt rational arithmetic with half-up rounding away from zero: rates & interpolation alpha to 6 decimal places; bps metrics & R-7 percentiles to 2 decimal places (0.01 bps).",
    run_id: runId,
    prng_seed: prngSeed,
    endpoint: JUPITER_SWAP_V2_ORDER_ENDPOINT,
    read_only: true,
    taker_supplied: false,
    api_key_configured: false,
    routing_mode: "default_meta_routing_only",
    max_bracket_span_ms: maxBracketSpanMs,
    max_ref_drift_bps: formatBaseUnits(maxRefDriftBpsHundredths, 2, false),
    sweeps_planned: sweepsPlanned,
    sweeps_completed: sweepsCompleted,
    planned_requests: plannedRequests,
    total_http_attempts: totalHttpAttempts,
    hard_max_http_attempts: hardMaxHttpAttempts,
    started_at_utc: startedAtUtc,
    finished_at_utc: finishedAtUtc,
    abort_reason: abortReason,
    summary_by_size: summaryBySize,
    sweep_summaries: sweepSummaries,
    brackets,
  });

  if (options.rawJsonOutputPath) {
    mkdirSync(dirname(options.rawJsonOutputPath), { recursive: true });
    writeFileSync(
      options.rawJsonOutputPath,
      `${JSON.stringify(rawArtifact, null, 2)}\n`,
      "utf-8",
    );
  }

  if (options.rawCsvOutputPath) {
    mkdirSync(dirname(options.rawCsvOutputPath), { recursive: true });
    writeFileSync(
      options.rawCsvOutputPath,
      serializeSpike02ARawObservationsToCsv(rawObservations),
      "utf-8",
    );
  }

  if (options.bracketsJsonOutputPath) {
    mkdirSync(dirname(options.bracketsJsonOutputPath), { recursive: true });
    writeFileSync(
      options.bracketsJsonOutputPath,
      `${JSON.stringify(bracketsArtifact, null, 2)}\n`,
      "utf-8",
    );
  }

  if (options.bracketsCsvOutputPath) {
    mkdirSync(dirname(options.bracketsCsvOutputPath), { recursive: true });
    writeFileSync(
      options.bracketsCsvOutputPath,
      serializeSpike02ABracketsToCsv(brackets),
      "utf-8",
    );
  }

  return { rawArtifact, bracketsArtifact };
}

function printSpike02ASummary(result: Spike02ARunResult): void {
  const { bracketsArtifact } = result;
  console.log(
    "EXITIQ Technical Spike 02A — Exploratory Exit Sensitivity Summary (SOL -> USDC)",
  );
  console.log(
    `Run ID: ${bracketsArtifact.run_id} | Seed: ${bracketsArtifact.prng_seed}`,
  );
  console.log(
    `Sweeps: ${bracketsArtifact.sweeps_completed}/${bracketsArtifact.sweeps_planned} | HTTP Attempts: ${bracketsArtifact.total_http_attempts}/${bracketsArtifact.hard_max_http_attempts} (Planned: ${bracketsArtifact.planned_requests})`,
  );
  console.log(
    `Mode: read-only, unauthenticated, default meta-routing | Abort: ${bracketsArtifact.abort_reason ?? "none"}`,
  );
  console.log("");
  console.log("Summary by Size (Exploratory — Not Statistical Proof):");
  for (const row of bracketsArtifact.summary_by_size) {
    const label = row.is_null_control
      ? `${row.target_size_human} SOL [NULL CTRL]`
      : `${row.target_size_human} SOL`;
    console.log(
      `- ${label}: clean=${row.n_clean}/${row.n_scheduled} | median=${row.median_bps ?? "N/A"} bps | IQR=${row.iqr_bps ?? "N/A"} bps (P25=${row.p25_bps ?? "N/A"}, P75=${row.p75_bps ?? "N/A"}, min=${row.min_bps ?? "N/A"}, max=${row.max_bps ?? "N/A"})`,
    );
  }
  console.log("");
  console.log("Individual Sweep Results:");
  for (const sweep of bracketsArtifact.sweep_summaries) {
    console.log(
      `- Sweep ${sweep.sweep_index}: requests=${sweep.requests_attempted} | valid200=${sweep.http_200_valid_count} | clean_brackets=${sweep.brackets_clean_count} | excluded=${sweep.brackets_excluded_count}`,
    );
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  runSpike02AExperiment({
    rawJsonOutputPath: resolve(projectRoot, "data/spike02a_quotes.json"),
    rawCsvOutputPath: resolve(projectRoot, "data/spike02a_quotes.csv"),
    bracketsJsonOutputPath: resolve(projectRoot, "data/spike02a_brackets.json"),
    bracketsCsvOutputPath: resolve(projectRoot, "data/spike02a_brackets.csv"),
  })
    .then((result) => {
      printSpike02ASummary(result);
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Spike 02A failed unexpectedly: ${message}`);
      process.exitCode = 1;
    });
}
