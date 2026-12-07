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
  SPIKE02B_DEFAULT_MAX_BRACKET_SPAN_MS,
  SPIKE02B_DEFAULT_MAX_REF_DRIFT_BPS_HUNDREDTHS,
  SPIKE02B_HARD_MAX_HTTP_ATTEMPTS,
  SPIKE02B_INTER_SWEEP_DELAY_MS,
  SPIKE02B_JUP_MINT,
  SPIKE02B_PLANNED_REQUESTS,
  SPIKE02B_REFERENCE_AMOUNT_BASE_UNITS,
  SPIKE02B_SWEEP_COUNT,
  SPIKE02B_TARGET_LADDER_BASE_UNITS,
  SPIKE02B_USDC_MINT,
  Spike02BBracketsArtifactSchema,
  Spike02BRawArtifactSchema,
  Spike02BRawObservationSchema,
  evaluateSpike02BBracket,
  summarizeSpike02BByPopulation,
  type AbortReason,
  type Spike02BBracket,
  type Spike02BBracketsArtifact,
  type Spike02BRawArtifact,
  type Spike02BRawObservation,
  type SweepSummary,
} from "../schemas/spike02b.schema.js";
import {
  DEFAULT_MAX_RETRIES,
  MIN_SEQUENTIAL_DELAY_MS,
  SequentialRateLimiter,
  defaultSleep,
} from "../utils/rate-limit.js";
import { escapeCsvCell } from "./quote-validation.js";
import {
  SPIKE02A_RAW_CSV_COLUMNS,
  buildChainedSweepSchedule,
  shuffleDeterministic,
} from "./spike02a-sensitivity.js";

export const DEFAULT_SPIKE02B_PRNG_SEED = 20260202;

export const SPIKE02B_RAW_CSV_COLUMNS = SPIKE02A_RAW_CSV_COLUMNS;

export const SPIKE02B_BRACKETS_CSV_COLUMNS = [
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
  "alpha_skew_flag",
  "ref_pre_router",
  "target_router",
  "ref_post_router",
  "ref_pre_maker_identity",
  "target_maker_identity",
  "ref_post_maker_identity",
  "ref_maker_identity",
  "ref_stability_class",
  "analysis_population",
  "target_venue_class",
  "target_swap_type",
  "target_primary_venue_label",
  "ref_pre_rate",
  "target_rate",
  "ref_post_rate",
  "interpolated_ref_rate",
  "ref_drift_bps",
  "bracketed_sensitivity_bps",
  "raw_target_vs_ref_pre_bps",
  "raw_target_vs_ref_post_bps",
  "provider_price_impact",
  "usd_ref_deviation_bps",
  "target_fee_bps",
  "target_accounting_discrepancy_count",
  "bracket_status",
  "bracket_quality",
  "exclusion_reason",
] as const;

const PROTECTED_PRIOR_FILES = new Set<string>([
  "quotes.json",
  "quotes.csv",
  "spike02a_quotes.json",
  "spike02a_quotes.csv",
  "spike02a_brackets.json",
  "spike02a_brackets.csv",
  "technical_spike_01.md",
  "technical_spike_01_1_audit.md",
  "technical_spike_02_design.md",
  "technical_spike_02a_implementation.md",
  "technical_spike_02a_preflight.md",
  "technical_spike_02a_live_results.md",
  "technical_spike_02b_investigation.md",
]);

/**
 * Ensures Spike 02B output files can never overwrite preserved Spike 01,
 * Spike 01.1, or Spike 02A datasets or prior reports.
 */
export function assertIsolatedSpike02BOutputPath(filePath: string): void {
  const lowerName = basename(filePath).toLowerCase();
  if (PROTECTED_PRIOR_FILES.has(lowerName)) {
    throw new SecurityGuardrailError(
      `Spike 02B output path "${filePath}" conflicts with a preserved prior dataset or report`,
    );
  }
}

export function serializeSpike02BRawObservationsToCsv(
  observations: readonly Spike02BRawObservation[],
): string {
  const header = SPIKE02B_RAW_CSV_COLUMNS.join(",");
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

export function serializeSpike02BBracketsToCsv(
  brackets: readonly Spike02BBracket[],
): string {
  const header = SPIKE02B_BRACKETS_CSV_COLUMNS.join(",");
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
      b.alpha_skew_flag !== null ? String(b.alpha_skew_flag) : "",
      b.ref_pre_router ?? "",
      b.target_router ?? "",
      b.ref_post_router ?? "",
      b.ref_pre_maker_identity ?? "",
      b.target_maker_identity ?? "",
      b.ref_post_maker_identity ?? "",
      b.ref_maker_identity ?? "",
      b.ref_stability_class ?? "",
      b.analysis_population,
      b.target_venue_class ?? "",
      b.target_swap_type ?? "",
      b.target_primary_venue_label ?? "",
      b.ref_pre_rate ?? "",
      b.target_rate ?? "",
      b.ref_post_rate ?? "",
      b.interpolated_ref_rate ?? "",
      b.ref_drift_bps ?? "",
      b.bracketed_sensitivity_bps ?? "",
      b.raw_target_vs_ref_pre_bps ?? "",
      b.raw_target_vs_ref_post_bps ?? "",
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

export interface Spike02BRunOptions {
  /** Number of chained sweeps (approved default & cap: 8 -> 104 planned requests). */
  sweepsPlanned?: number;
  /** Deterministic PRNG seed for per-sweep target ordering. */
  prngSeed?: number;
  /** Minimum post-completion cooldown between requests (floor enforced: 2500 ms). */
  minIntervalMs?: number;
  /** Pause between sweeps in milliseconds (approved default: 180000 ms = 3 min). */
  interSweepDelayMs?: number;
  /** Hard total HTTP attempt ceiling including retries (default & cap: 200). */
  hardMaxHttpAttempts?: number;
  /** Per-attempt HTTP timeout in ms (default: 10000). */
  timeoutMs?: number;
  /** Bounded retries for transient errors only (default: 2). */
  maxRetries?: number;
  /** Maximum bracket span in ms before flagging `degraded_span` (approved default: 12000). */
  maxBracketSpanMs?: number;
  /** Maximum reference drift in hundredths of a bps before flagging `high_drift` (default: 2500 = 25.00 bps). */
  maxRefDriftBpsHundredths?: bigint;
  /** Injectable fetch implementation (defaults to native `fetch`). */
  fetchImpl?: typeof fetch;
  /** Injectable sleep function for rate limiter and inter-sweep pause in tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable monotonic clock (ms) for tests. */
  nowMs?: () => number;
  /** Injectable UTC ISO-8601 generator for tests. */
  nowIso?: () => string;
  /** Injectable UUID generator for deterministic tests. */
  generateId?: () => string;
  /** Isolated output paths (optional; omitted in unit tests unless provided). */
  rawJsonOutputPath?: string;
  rawCsvOutputPath?: string;
  bracketsJsonOutputPath?: string;
  bracketsCsvOutputPath?: string;
}

export interface Spike02BRunResult {
  rawArtifact: Spike02BRawArtifact;
  bracketsArtifact: Spike02BBracketsArtifact;
}

/**
 * Circuit-breaker state tracker enforcing Spike 02B stop conditions.
 */
class Spike02BCircuitBreaker {
  private consecutiveAuthErrors = 0;
  private consecutiveRateLimits = 0;
  private consecutiveInvalid = 0;
  private totalObservations = 0;
  private totalFailedOrInvalid = 0;

  public inspect(obs: Spike02BRawObservation): AbortReason | null {
    this.totalObservations += 1;

    if (obs.http_status === 401 || obs.http_status === 403) {
      this.consecutiveAuthErrors += 1;
    } else {
      this.consecutiveAuthErrors = 0;
    }

    if (obs.http_status === 429) {
      this.consecutiveRateLimits += 1;
    } else {
      this.consecutiveRateLimits = 0;
    }

    const unexpectedTransactionAnomaly =
      obs.data_completeness === "invalid" &&
      obs.provider_error !== null &&
      obs.provider_error.toLowerCase().includes("transaction");

    if (obs.data_completeness === "invalid") {
      this.consecutiveInvalid += 1;
    } else {
      this.consecutiveInvalid = 0;
    }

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
 * Executes Technical Spike 02B (Option B — Strictly Jupiter-Only):
 * Controlled Position-Size Exit Sensitivity Measurement on JUP -> USDC using
 * 8 chained alternating bracketed sweeps (104 planned requests, 3-minute
 * inter-sweep pause, >= 2,500 ms post-completion cooldown, unauthenticated
 * Jupiter Swap API V2 default meta-routing, zero Pyth calls, hard 200-attempt
 * ceiling, 5-way router/maker stability, and separate RFQ / non-RFQ Metis
 * analysis populations).
 */
export async function runSpike02BExperiment(
  options: Spike02BRunOptions = {},
): Promise<Spike02BRunResult> {
  const sweepsPlanned = options.sweepsPlanned ?? SPIKE02B_SWEEP_COUNT;
  if (!Number.isInteger(sweepsPlanned) || sweepsPlanned < 1) {
    throw new RangeError("sweepsPlanned must be a positive integer");
  }
  if (sweepsPlanned > SPIKE02B_SWEEP_COUNT) {
    throw new RangeError(
      `Spike 02B allows at most ${SPIKE02B_SWEEP_COUNT} sweeps (${SPIKE02B_PLANNED_REQUESTS} planned requests); received ${sweepsPlanned}`,
    );
  }

  const plannedRequests =
    sweepsPlanned * (SPIKE02B_TARGET_LADDER_BASE_UNITS.length * 2 + 1);
  if (plannedRequests > SPIKE02B_PLANNED_REQUESTS) {
    throw new RangeError(
      `Spike 02B planned request budget cannot exceed ${SPIKE02B_PLANNED_REQUESTS}`,
    );
  }

  const hardMaxHttpAttempts =
    options.hardMaxHttpAttempts ?? SPIKE02B_HARD_MAX_HTTP_ATTEMPTS;
  if (
    !Number.isInteger(hardMaxHttpAttempts) ||
    hardMaxHttpAttempts < 1 ||
    hardMaxHttpAttempts > SPIKE02B_HARD_MAX_HTTP_ATTEMPTS
  ) {
    throw new RangeError(
      `hardMaxHttpAttempts must be an integer between 1 and ${SPIKE02B_HARD_MAX_HTTP_ATTEMPTS}`,
    );
  }

  const minIntervalMs = Math.max(
    options.minIntervalMs ?? MIN_SEQUENTIAL_DELAY_MS,
    MIN_SEQUENTIAL_DELAY_MS,
  );
  const interSweepDelayMs =
    options.interSweepDelayMs ?? SPIKE02B_INTER_SWEEP_DELAY_MS;
  if (!Number.isFinite(interSweepDelayMs) || interSweepDelayMs < 0) {
    throw new RangeError(
      "interSweepDelayMs must be a finite non-negative number",
    );
  }

  if (options.rawJsonOutputPath) {
    assertIsolatedSpike02BOutputPath(options.rawJsonOutputPath);
  }
  if (options.rawCsvOutputPath) {
    assertIsolatedSpike02BOutputPath(options.rawCsvOutputPath);
  }
  if (options.bracketsJsonOutputPath) {
    assertIsolatedSpike02BOutputPath(options.bracketsJsonOutputPath);
  }
  if (options.bracketsCsvOutputPath) {
    assertIsolatedSpike02BOutputPath(options.bracketsCsvOutputPath);
  }

  const prngSeed = (options.prngSeed ?? DEFAULT_SPIKE02B_PRNG_SEED) >>> 0;
  const maxBracketSpanMs =
    options.maxBracketSpanMs ?? SPIKE02B_DEFAULT_MAX_BRACKET_SPAN_MS;
  const maxRefDriftBpsHundredths =
    options.maxRefDriftBpsHundredths ??
    SPIKE02B_DEFAULT_MAX_REF_DRIFT_BPS_HUNDREDTHS;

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

  // Atomic 200-attempt ceiling + unauthenticated Jupiter-only URL/header guard.
  const budgetedJupiterOnlyFetch: typeof fetch = async (input, init) => {
    if (totalHttpAttempts >= hardMaxHttpAttempts) {
      throw new SecurityGuardrailError(
        `Hard HTTP attempt ceiling (${hardMaxHttpAttempts}) reached`,
      );
    }

    const parsedUrl = new URL(String(input));
    if (
      parsedUrl.origin !== "https://api.jup.ag" ||
      parsedUrl.pathname !== "/swap/v2/order"
    ) {
      throw new SecurityGuardrailError(
        `Spike 02B Option B permits only https://api.jup.ag/swap/v2/order; blocked "${parsedUrl.origin}${parsedUrl.pathname}"`,
      );
    }

    const headers = new Headers(init?.headers);
    if (headers.has("x-api-key") || headers.has("authorization")) {
      throw new SecurityGuardrailError(
        "Spike 02B is strictly unauthenticated; credential headers are forbidden",
      );
    }

    totalHttpAttempts += 1;
    return baseFetch(input, init);
  };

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
      fetchImpl: budgetedJupiterOnlyFetch,
      nowMs,
      nowIso,
      generateId,
    });

  const rawObservations: Spike02BRawObservation[] = [];
  const brackets: Spike02BBracket[] = [];
  const sweepSummaries: SweepSummary[] = [];
  const circuitBreaker = new Spike02BCircuitBreaker();

  let sweepsCompleted = 0;
  let abortReason: AbortReason | null = null;
  let previousFinalAttemptFinishedAtMs: number | null = null;

  for (let sweepIndex = 0; sweepIndex < sweepsPlanned; sweepIndex++) {
    if (abortReason !== null) {
      break;
    }

    if (sweepIndex > 0 && interSweepDelayMs > 0) {
      await sleep(interSweepDelayMs);
    }

    const sweepSeed = (prngSeed + Math.imul(sweepIndex + 1, 2_654_435_761)) >>> 0;
    const targetOrder = shuffleDeterministic(
      SPIKE02B_TARGET_LADDER_BASE_UNITS,
      sweepSeed,
    );
    const schedule = buildChainedSweepSchedule(
      targetOrder,
      SPIKE02B_REFERENCE_AMOUNT_BASE_UNITS,
    );

    const sweepObservations: Spike02BRawObservation[] = [];
    let sweepFinishedCleanly = true;

    for (const step of schedule) {
      const remainingAttempts = hardMaxHttpAttempts - totalHttpAttempts;
      if (remainingAttempts <= 0) {
        abortReason = "request_budget_reached";
        sweepFinishedCleanly = false;
        break;
      }

      const client = createClientForBudget(remainingAttempts - 1);
      const timed = await client.getReadOnlyQuoteWithTiming({
        inputMint: SPIKE02B_JUP_MINT,
        outputMint: SPIKE02B_USDC_MINT,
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
        rawObservations[prevIdx] = Spike02BRawObservationSchema.parse({
          ...rawObservations[prevIdx]!,
          cooldown_before_next_request_ms: measuredCooldownMs,
        });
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

      const rawObs = Spike02BRawObservationSchema.parse({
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

    const sweepBrackets: Spike02BBracket[] = [];
    for (let k = 0; 2 * k + 2 < sweepObservations.length; k++) {
      const refPre = sweepObservations[2 * k]!;
      const target = sweepObservations[2 * k + 1]!;
      const refPost = sweepObservations[2 * k + 2]!;
      const bracket = evaluateSpike02BBracket({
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

  const summaryRfqMakerStable = summarizeSpike02BByPopulation(
    brackets,
    "rfq_maker_stable",
    SPIKE02B_TARGET_LADDER_BASE_UNITS,
    SPIKE02B_REFERENCE_AMOUNT_BASE_UNITS,
  );
  const summaryNonRfqMetis = summarizeSpike02BByPopulation(
    brackets,
    "non_rfq_metis",
    SPIKE02B_TARGET_LADDER_BASE_UNITS,
    SPIKE02B_REFERENCE_AMOUNT_BASE_UNITS,
  );

  const rawArtifact = Spike02BRawArtifactSchema.parse({
    experiment:
      "EXITIQ Technical Spike 02B (Option B — Jupiter-Only) — Controlled Position-Size Exit Sensitivity (JUP -> USDC)",
    spike_id: "TECHNICAL_SPIKE_02B",
    option: "OPTION_B_JUPITER_ONLY",
    methodology_note:
      "Exploratory measurement only (not statistical proof). Eight chained alternating bracketed sweeps on JUP -> USDC using unauthenticated Jupiter Swap API V2 default meta-routing. Zero Pyth requests.",
    provider: "Jupiter Swap API V2",
    endpoint: JUPITER_SWAP_V2_ORDER_ENDPOINT,
    input_mint: SPIKE02B_JUP_MINT,
    output_mint: SPIKE02B_USDC_MINT,
    input_decimals: 6,
    output_decimals: 6,
    read_only: true,
    taker_supplied: false,
    api_key_configured: false,
    pyth_enabled: false,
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

  const bracketsArtifact = Spike02BBracketsArtifactSchema.parse({
    experiment:
      "EXITIQ Technical Spike 02B (Option B — Jupiter-Only) — Bracketed Position-Size Exit Sensitivity Summary",
    spike_id: "TECHNICAL_SPIKE_02B",
    option: "OPTION_B_JUPITER_ONLY",
    methodology_note:
      "Exploratory measurement only (not statistical proof). Strictly separates Population A (same_router_same_maker RFQ) from Population B (confirmed same_router_non_rfq Metis, maker_identity = NOT_APPLICABLE). Never interpolates across missing quotes, router switches, maker switches, or unidentifiable routes/makers.",
    rounding_policy:
      "Exact BigInt rational arithmetic with half-up rounding away from zero: rates & interpolation alpha to 6 decimal places (6-decimal JUP -> 6-decimal USDC); bps metrics & R-7 percentiles to 2 decimal places (0.01 bps).",
    run_id: runId,
    prng_seed: prngSeed,
    endpoint: JUPITER_SWAP_V2_ORDER_ENDPOINT,
    input_mint: SPIKE02B_JUP_MINT,
    output_mint: SPIKE02B_USDC_MINT,
    input_decimals: 6,
    output_decimals: 6,
    read_only: true,
    taker_supplied: false,
    api_key_configured: false,
    pyth_enabled: false,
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
    summary_by_size_rfq_maker_stable: summaryRfqMakerStable,
    summary_by_size_non_rfq_metis: summaryNonRfqMetis,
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
      serializeSpike02BRawObservationsToCsv(rawObservations),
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
      serializeSpike02BBracketsToCsv(brackets),
      "utf-8",
    );
  }

  return { rawArtifact, bracketsArtifact };
}

function printSpike02BSummary(result: Spike02BRunResult): void {
  const { bracketsArtifact } = result;
  console.log(
    "EXITIQ Technical Spike 02B (Option B — Jupiter-Only) — Exploratory Summary (JUP -> USDC)",
  );
  console.log(
    `Run ID: ${bracketsArtifact.run_id} | Seed: ${bracketsArtifact.prng_seed}`,
  );
  console.log(
    `Sweeps: ${bracketsArtifact.sweeps_completed}/${bracketsArtifact.sweeps_planned} | HTTP Attempts: ${bracketsArtifact.total_http_attempts}/${bracketsArtifact.hard_max_http_attempts} (Planned: ${bracketsArtifact.planned_requests})`,
  );
  console.log(
    `Mode: read-only, unauthenticated, Jupiter-only (no Pyth), default meta-routing | Abort: ${bracketsArtifact.abort_reason ?? "none"}`,
  );

  const printPopulation = (
    title: string,
    rows: Spike02BBracketsArtifact["summary_by_size_rfq_maker_stable"],
  ) => {
    console.log("");
    console.log(`${title}:`);
    for (const row of rows) {
      const label = row.is_null_control
        ? `${row.target_size_human} JUP [NULL CTRL]`
        : `${row.target_size_human} JUP`;
      console.log(
        `- ${label}: clean=${row.n_clean}/${row.n_scheduled} | median=${row.median_bps ?? "N/A"} bps | IQR=${row.iqr_bps ?? "N/A"} bps (P25=${row.p25_bps ?? "N/A"}, P75=${row.p75_bps ?? "N/A"}, min=${row.min_bps ?? "N/A"}, max=${row.max_bps ?? "N/A"})`,
      );
    }
  };

  printPopulation(
    "Population A — RFQ Maker-Stable (same_router_same_maker)",
    bracketsArtifact.summary_by_size_rfq_maker_stable,
  );
  printPopulation(
    "Population B — Confirmed Non-RFQ Metis (same_router_non_rfq, maker_identity=NOT_APPLICABLE)",
    bracketsArtifact.summary_by_size_non_rfq_metis,
  );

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
  runSpike02BExperiment({
    rawJsonOutputPath: resolve(projectRoot, "data/spike02b_quotes.json"),
    rawCsvOutputPath: resolve(projectRoot, "data/spike02b_quotes.csv"),
    bracketsJsonOutputPath: resolve(projectRoot, "data/spike02b_brackets.json"),
    bracketsCsvOutputPath: resolve(projectRoot, "data/spike02b_brackets.csv"),
  })
    .then((result) => {
      printSpike02BSummary(result);
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Spike 02B failed unexpectedly: ${message}`);
      process.exitCode = 1;
    });
}
