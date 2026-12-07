import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import {
  ALLOWED_JUPITER_HOSTNAMES,
  AtomicHttpAttemptBudget,
  BudgetExceededError,
  DEFAULT_TIMEOUT_MS,
  JUPITER_SWAP_V2_ORDER_ENDPOINT,
  JupiterQuoteClient,
  SecurityGuardrailError,
} from "../providers/jupiter.js";
import {
  SPIKE02D_APPROVED_PAIRS,
  SPIKE02D_COMBINED_HARD_MAX_HTTP_ATTEMPTS,
  SPIKE02D_DEFAULT_MAX_BRACKET_SPAN_MS,
  SPIKE02D_DEFAULT_MAX_REF_DRIFT_BPS,
  SPIKE02D_DEFAULT_MAX_REF_DRIFT_BPS_HUNDREDTHS,
  SPIKE02D_DEFAULT_MAX_RETRIES,
  SPIKE02D_HARD_MAX_HTTP_ATTEMPTS_PER_ARM,
  SPIKE02D_INTER_SWEEP_DELAY_MS,
  SPIKE02D_MAX_ARM_RUNTIME_MS,
  SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT,
  SPIKE02D_PLANNED_REQUESTS_PER_ARM,
  SPIKE02D_REQUESTS_PER_SWEEP,
  SPIKE02D_SWEEP_COUNT,
  Spike02DBracketsArtifactSchema,
  Spike02DPairIdSchema,
  Spike02DRawArtifactSchema,
  Spike02DRawObservationSchema,
  assertZeroReferenceReuse,
  evaluateSpike02DBracket,
  summarizeSpike02DByPopulation,
  type Spike02DAbortReason,
  type Spike02DBracket,
  type Spike02DBracketsArtifact,
  type Spike02DPairConfig,
  type Spike02DPairId,
  type Spike02DQuoteRole,
  type Spike02DRawArtifact,
  type Spike02DRawObservation,
  type Spike02DSweepSummary,
  type Spike02DTierName,
} from "../schemas/spike02d.schema.js";
import {
  MIN_SEQUENTIAL_DELAY_MS,
  SequentialRateLimiter,
  defaultSleep,
} from "../utils/rate-limit.js";
import { escapeCsvCell } from "./quote-validation.js";
import { shuffleDeterministic } from "./spike02a-sensitivity.js";

export const SPIKE02D_RAW_CSV_COLUMNS = [
  "run_id",
  "pair_id",
  "sweep_index",
  "bracket_index",
  "sequence_index",
  "tier",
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

export const SPIKE02D_BRACKETS_CSV_COLUMNS = [
  "run_id",
  "pair_id",
  "sweep_index",
  "bracket_index",
  "bracket_id",
  "tier",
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
  "ref_pre_route_type",
  "target_route_type",
  "ref_post_route_type",
  "ref_pre_maker_identity",
  "target_maker_identity",
  "ref_post_maker_identity",
  "strict_maker_identity",
  "routing_class",
  "diagnostic_sub_class",
  "output_population",
  "target_swap_type",
  "target_primary_venue_label",
  "ref_pre_rate",
  "target_rate",
  "ref_post_rate",
  "interpolated_ref_rate",
  "ref_drift_bps",
  "bracketed_sensitivity_bps",
  "diagnostic_target_switched_sensitivity_bps",
  "raw_target_vs_ref_pre_bps",
  "raw_target_vs_ref_post_bps",
  "provider_price_impact",
  "usd_ref_deviation_bps",
  "target_fee_bps",
  "target_accounting_discrepancy_count",
  "exclusion_reason",
] as const;

/**
 * Expanded protected historical file list (Gap 7): forbids overwriting ANY
 * Spike 01, 01.1, 02A, 02B, or 02C dataset or report.
 */
const PROTECTED_HISTORICAL_FILES = new Set<string>([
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
  "technical_spike_01.md",
  "technical_spike_01_1_audit.md",
  "technical_spike_02_design.md",
  "technical_spike_02a_implementation.md",
  "technical_spike_02a_preflight.md",
  "technical_spike_02a_live_results.md",
  "technical_spike_02b_investigation.md",
  "technical_spike_02b_design.md",
  "technical_spike_02b_preflight.md",
  "technical_spike_02b_implementation.md",
  "technical_spike_02b_live_results.md",
  "technical_spike_02c_investigation.md",
  "technical_spike_02c_decision_record.md",
  "exitiq_mvp_v0_1_evidence_spec.md",
]);

/**
 * Enforces fail-closed storage isolation for Spike 02D outputs: rejects all
 * historical files AND requires the output basename to start with `spike02d_`.
 */
export function assertIsolatedSpike02DOutputPath(filePath: string): void {
  const lowerName = basename(filePath).toLowerCase();
  if (PROTECTED_HISTORICAL_FILES.has(lowerName)) {
    throw new SecurityGuardrailError(
      `Spike 02D output path "${filePath}" conflicts with a preserved historical dataset or report`,
    );
  }
  if (!lowerName.startsWith("spike02d_")) {
    throw new SecurityGuardrailError(
      `Spike 02D output filename "${lowerName}" must start with "spike02d_" for strict artifact isolation`,
    );
  }
}

export interface IndependentBracketStep {
  sweepIndex: number;
  bracketIndex: number;
  sequenceIndex: number;
  tier: Spike02DTierName;
  quoteRole: Spike02DQuoteRole;
  amountBaseUnits: string;
}

export interface IndependentSweepSchedule {
  sweepIndex: number;
  scheduledTiers: Spike02DTierName[];
  steps: IndependentBracketStep[];
}

/**
 * Builds the Spike 02D independent, unchained bracket schedule (Gap 6).
 *
 * Each sweep shuffles the 3 position tiers deterministically via Mulberry32
 * (`seed = (baseSeed + sweepIndex * 1009) >>> 0`) and allocates 3 dedicated
 * sequential quotes `[ref_pre, target, ref_post]` per bracket (9 quotes/sweep,
 * zero shared references between brackets or tiers).
 */
export function buildIndependentBracketSchedule(params: {
  pair: Spike02DPairConfig;
  sweepsPlanned: number;
  basePrngSeed?: number;
}): IndependentSweepSchedule[] {
  const { pair, sweepsPlanned } = params;
  if (
    !Number.isInteger(sweepsPlanned) ||
    sweepsPlanned < 1 ||
    sweepsPlanned > SPIKE02D_SWEEP_COUNT
  ) {
    throw new RangeError(
      `sweepsPlanned must be an integer between 1 and ${SPIKE02D_SWEEP_COUNT}`,
    );
  }
  const baseSeed = (params.basePrngSeed ?? pair.defaultPrngSeed) >>> 0;
  const schedules: IndependentSweepSchedule[] = [];

  for (let sweepIndex = 0; sweepIndex < sweepsPlanned; sweepIndex++) {
    const sweepSeed = (baseSeed + sweepIndex * 1_009) >>> 0;
    const permutedTiers = shuffleDeterministic(pair.tiers, sweepSeed);
    const steps: IndependentBracketStep[] = [];
    let sequenceIndex = 0;

    for (
      let bracketIndex = 0;
      bracketIndex < permutedTiers.length;
      bracketIndex++
    ) {
      const tierSpec = permutedTiers[bracketIndex]!;
      steps.push(
        {
          sweepIndex,
          bracketIndex,
          sequenceIndex: sequenceIndex++,
          tier: tierSpec.tier,
          quoteRole: "ref_pre",
          amountBaseUnits: pair.referenceAmountBaseUnits,
        },
        {
          sweepIndex,
          bracketIndex,
          sequenceIndex: sequenceIndex++,
          tier: tierSpec.tier,
          quoteRole: "target",
          amountBaseUnits: tierSpec.amountBaseUnits,
        },
        {
          sweepIndex,
          bracketIndex,
          sequenceIndex: sequenceIndex++,
          tier: tierSpec.tier,
          quoteRole: "ref_post",
          amountBaseUnits: pair.referenceAmountBaseUnits,
        },
      );
    }

    schedules.push({
      sweepIndex,
      scheduledTiers: permutedTiers.map((t) => t.tier),
      steps,
    });
  }

  return schedules;
}

export function serializeSpike02DRawObservationsToCsv(
  observations: readonly Spike02DRawObservation[],
): string {
  const header = SPIKE02D_RAW_CSV_COLUMNS.join(",");
  const rows = observations.map((obs) => {
    const cells: string[] = [
      obs.run_id,
      obs.pair_id,
      String(obs.sweep_index),
      String(obs.bracket_index),
      String(obs.sequence_index),
      obs.tier,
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

export function serializeSpike02DBracketsToCsv(
  brackets: readonly Spike02DBracket[],
): string {
  const header = SPIKE02D_BRACKETS_CSV_COLUMNS.join(",");
  const rows = brackets.map((b) => {
    const cells: string[] = [
      b.run_id,
      b.pair_id,
      String(b.sweep_index),
      String(b.bracket_index),
      b.bracket_id,
      b.tier,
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
      b.ref_pre_route_type,
      b.target_route_type,
      b.ref_post_route_type,
      b.ref_pre_maker_identity ?? "",
      b.target_maker_identity ?? "",
      b.ref_post_maker_identity ?? "",
      b.strict_maker_identity ?? "",
      b.routing_class,
      b.diagnostic_sub_class,
      b.output_population,
      b.target_swap_type ?? "",
      b.target_primary_venue_label ?? "",
      b.ref_pre_rate ?? "",
      b.target_rate ?? "",
      b.ref_post_rate ?? "",
      b.interpolated_ref_rate ?? "",
      b.ref_drift_bps ?? "",
      b.bracketed_sensitivity_bps ?? "",
      b.diagnostic_target_switched_sensitivity_bps ?? "",
      b.raw_target_vs_ref_pre_bps ?? "",
      b.raw_target_vs_ref_post_bps ?? "",
      b.provider_price_impact ?? "",
      b.usd_ref_deviation_bps ?? "",
      b.target_fee_bps !== null ? String(b.target_fee_bps) : "",
      String(b.target_accounting_discrepancy_count),
      b.exclusion_reason ?? "",
    ];
    return cells.map(escapeCsvCell).join(",");
  });
  return `${[header, ...rows].join("\n")}\n`;
}

export interface Spike02DArmOptions {
  /** Approved pair ID (`jup_usdc`, `ray_usdc`, or backup `jitosol_usdc`). */
  pairId: Spike02DPairId;
  /** Number of independent sweeps (default & cap: 10 -> 90 planned requests). */
  sweepsPlanned?: number;
  /** Deterministic PRNG seed override. */
  prngSeed?: number;
  /** Minimum post-completion cooldown in ms (floor enforced: 2500 ms). */
  minIntervalMs?: number;
  /** Inter-sweep pause in ms (default: 180000 ms = 3 min). */
  interSweepDelayMs?: number;
  /** Per-arm hard HTTP attempt ceiling including retries (default & cap: 100). */
  hardMaxHttpAttempts?: number;
  /** Optional shared combined budget across multiple arms (capped <= 200). */
  sharedCombinedBudget?: AtomicHttpAttemptBudget;
  /** Bounded retries for transient errors only (default: 1, max: 1). */
  maxRetries?: number;
  /** Per-attempt HTTP timeout in ms (default: 10000). */
  timeoutMs?: number;
  /** Maximum arm wall-clock runtime in ms (default: 45 min). */
  maxArmRuntimeMs?: number;
  /** Maximum clean bracket span in ms (default: 12000). */
  maxBracketSpanMs?: number;
  /** Maximum reference drift in hundredths of a bps (default: 2500n = 25.00 bps). */
  maxRefDriftBpsHundredths?: bigint;
  /** Injectable fetch implementation (REQUIRED for offline testing). */
  fetchImpl?: typeof fetch;
  /**
   * Fail-closed safety lock: live network execution (`fetchImpl === undefined`)
   * is strictly blocked unless `allowLiveExecution: true` is explicitly set by
   * a future separately authorized invocation.
   */
  allowLiveExecution?: boolean;
  /** Injectable sleep function for deterministic fake-clock tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable monotonic clock in ms for deterministic tests. */
  nowMs?: () => number;
  /** Injectable UTC ISO-8601 generator for deterministic tests. */
  nowIso?: () => string;
  /** Injectable UUID generator for deterministic tests. */
  generateId?: () => string;
  /** Optional isolated output paths (must start with `spike02d_`). */
  rawJsonOutputPath?: string;
  rawCsvOutputPath?: string;
  bracketsJsonOutputPath?: string;
  bracketsCsvOutputPath?: string;
}

export interface Spike02DArmResult {
  rawArtifact: Spike02DRawArtifact;
  bracketsArtifact: Spike02DBracketsArtifact;
}

class Spike02DCircuitBreaker {
  private consecutiveTransient = 0;
  private totalRateLimits = 0;
  private consecutiveInvalid = 0;

  public inspect(
    obs: Spike02DRawObservation,
    expectedPair: Spike02DPairConfig,
  ): Spike02DAbortReason | null {
    // 1. Immediate stop on 401 / 403 auth errors.
    if (obs.http_status === 401 || obs.http_status === 403) {
      return "auth_error_401_or_403";
    }

    // 2. Immediate stop on unexpected transaction field or security violation.
    const unexpectedTransactionAnomaly =
      obs.data_completeness === "invalid" &&
      obs.provider_error !== null &&
      obs.provider_error.toLowerCase().includes("transaction");
    if (unexpectedTransactionAnomaly) {
      return "schema_or_security_anomaly";
    }

    // 3. Immediate stop on inputMint / outputMint mismatch on HTTP 200.
    const mintMismatchInError =
      obs.data_completeness === "invalid" &&
      obs.provider_error !== null &&
      (obs.provider_error.includes("inputMint") ||
        obs.provider_error.includes("outputMint"));
    const mintMismatchOnRecord =
      obs.http_status === 200 &&
      (obs.input_mint !== expectedPair.inputMint ||
        obs.output_mint !== expectedPair.outputMint);
    if (mintMismatchInError || mintMismatchOnRecord) {
      return "mint_mismatch_anomaly";
    }

    // 4. Track invalid schema streak.
    if (obs.data_completeness === "invalid") {
      this.consecutiveInvalid += 1;
      if (this.consecutiveInvalid >= 3) {
        return "schema_or_security_anomaly";
      }
    } else {
      this.consecutiveInvalid = 0;
    }

    // 5. Track rate limits (429) and transient 5xx/network streaks.
    if (obs.http_status === 429) {
      this.totalRateLimits += 1;
      if (this.totalRateLimits >= 5) {
        return "excessive_rate_limits";
      }
    }

    const isTransientFailure =
      obs.http_status === 429 ||
      obs.http_status === 408 ||
      (obs.http_status !== null && obs.http_status >= 500) ||
      obs.http_status === null;

    if (isTransientFailure) {
      this.consecutiveTransient += 1;
      if (this.consecutiveTransient >= 3) {
        return "consecutive_transient_errors";
      }
    } else {
      this.consecutiveTransient = 0;
    }

    return null;
  }
}

/**
 * Executes a single Spike 02D arm using strictly independent unchained brackets,
 * strict 3-leg 6-way routing classification, atomic retry-inclusive attempt
 * budgeting, and fail-closed safety invariants.
 *
 * Fails closed if invoked without an injected `fetchImpl` unless
 * `allowLiveExecution: true` is explicitly supplied under future authorization.
 */
export async function runSpike02DArm(
  options: Spike02DArmOptions,
): Promise<Spike02DArmResult> {
  const validatedPairId = Spike02DPairIdSchema.parse(options.pairId);
  const pair = SPIKE02D_APPROVED_PAIRS[validatedPairId];

  // Fail-closed live execution guard: no accidental network requests!
  if (!options.fetchImpl && options.allowLiveExecution !== true) {
    throw new SecurityGuardrailError(
      "Live HTTP execution is strictly prohibited in Spike 02D offline mode; provide a deterministic mock fetchImpl for offline validation or separate explicit authorization",
    );
  }

  const sweepsPlanned = options.sweepsPlanned ?? SPIKE02D_SWEEP_COUNT;
  if (
    !Number.isInteger(sweepsPlanned) ||
    sweepsPlanned < 1 ||
    sweepsPlanned > SPIKE02D_SWEEP_COUNT
  ) {
    throw new RangeError(
      `sweepsPlanned must be an integer between 1 and ${SPIKE02D_SWEEP_COUNT}`,
    );
  }

  const plannedRequests = sweepsPlanned * SPIKE02D_REQUESTS_PER_SWEEP;
  if (plannedRequests > SPIKE02D_PLANNED_REQUESTS_PER_ARM) {
    throw new RangeError(
      `Planned requests per arm cannot exceed ${SPIKE02D_PLANNED_REQUESTS_PER_ARM}`,
    );
  }

  const hardMaxHttpAttempts =
    options.hardMaxHttpAttempts ?? SPIKE02D_HARD_MAX_HTTP_ATTEMPTS_PER_ARM;
  if (
    !Number.isInteger(hardMaxHttpAttempts) ||
    hardMaxHttpAttempts < 1 ||
    hardMaxHttpAttempts > SPIKE02D_HARD_MAX_HTTP_ATTEMPTS_PER_ARM
  ) {
    throw new RangeError(
      `hardMaxHttpAttempts per arm must be an integer between 1 and ${SPIKE02D_HARD_MAX_HTTP_ATTEMPTS_PER_ARM}`,
    );
  }

  if (
    options.sharedCombinedBudget &&
    options.sharedCombinedBudget.hardMaxAttempts >
      SPIKE02D_COMBINED_HARD_MAX_HTTP_ATTEMPTS
  ) {
    throw new RangeError(
      `Combined hardMaxAttempts cannot exceed ${SPIKE02D_COMBINED_HARD_MAX_HTTP_ATTEMPTS}`,
    );
  }

  const maxRetries = options.maxRetries ?? SPIKE02D_DEFAULT_MAX_RETRIES;
  if (
    !Number.isInteger(maxRetries) ||
    maxRetries < 0 ||
    maxRetries > SPIKE02D_DEFAULT_MAX_RETRIES
  ) {
    throw new RangeError(
      `Spike 02D allows maxRetries of 0 or ${SPIKE02D_DEFAULT_MAX_RETRIES}; received ${maxRetries}`,
    );
  }

  const minIntervalMs = Math.max(
    options.minIntervalMs ?? MIN_SEQUENTIAL_DELAY_MS,
    MIN_SEQUENTIAL_DELAY_MS,
  );
  const interSweepDelayMs =
    options.interSweepDelayMs ?? SPIKE02D_INTER_SWEEP_DELAY_MS;
  if (!Number.isFinite(interSweepDelayMs) || interSweepDelayMs < 0) {
    throw new RangeError("interSweepDelayMs must be a non-negative finite number");
  }

  const maxArmRuntimeMs =
    options.maxArmRuntimeMs ?? SPIKE02D_MAX_ARM_RUNTIME_MS;
  if (!Number.isFinite(maxArmRuntimeMs) || maxArmRuntimeMs <= 0) {
    throw new RangeError("maxArmRuntimeMs must be a positive finite number");
  }

  for (const outPath of [
    options.rawJsonOutputPath,
    options.rawCsvOutputPath,
    options.bracketsJsonOutputPath,
    options.bracketsCsvOutputPath,
  ]) {
    if (outPath) {
      assertIsolatedSpike02DOutputPath(outPath);
    }
  }

  const prngSeed = (options.prngSeed ?? pair.defaultPrngSeed) >>> 0;
  const maxBracketSpanMs =
    options.maxBracketSpanMs ?? SPIKE02D_DEFAULT_MAX_BRACKET_SPAN_MS;
  const maxRefDriftBpsHundredths =
    options.maxRefDriftBpsHundredths ??
    SPIKE02D_DEFAULT_MAX_REF_DRIFT_BPS_HUNDREDTHS;

  const sleep = options.sleep ?? defaultSleep;
  const nowMs = options.nowMs ?? (() => performance.now());
  const nowIso = options.nowIso ?? (() => new Date().toISOString());
  const generateId = options.generateId ?? (() => randomUUID());

  const runId = generateId();
  const runStartMonotonicMs = nowMs();
  const startedAtUtc = nowIso();

  const combinedBudget = options.sharedCombinedBudget;
  const armBudget = new AtomicHttpAttemptBudget(
    hardMaxHttpAttempts,
    combinedBudget,
  );

  const rateLimiter = new SequentialRateLimiter({
    minIntervalMs,
    now: nowMs,
    sleep,
  });

  const baseFetch = options.fetchImpl ?? globalThis.fetch;

  // Fail-closed transport guard enforcing allowlist, GET-only, zero credentials,
  // and combined budget enforcement immediately before every fetch().
  const guardedFetch: typeof fetch = async (input, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (method !== "GET") {
      throw new SecurityGuardrailError(
        `Spike 02D permits GET requests only; blocked method "${method}"`,
      );
    }

    const parsedUrl = new URL(String(input));
    if (
      parsedUrl.protocol !== "https:" ||
      !ALLOWED_JUPITER_HOSTNAMES.has(parsedUrl.hostname.toLowerCase()) ||
      parsedUrl.pathname !== "/swap/v2/order"
    ) {
      throw new SecurityGuardrailError(
        `Spike 02D destination allowlist blocked "${parsedUrl.origin}${parsedUrl.pathname}"`,
      );
    }

    const headers = new Headers(init?.headers);
    if (headers.has("x-api-key") || headers.has("authorization")) {
      throw new SecurityGuardrailError(
        "Spike 02D is strictly unauthenticated; credential headers are forbidden",
      );
    }

    return baseFetch(input, init);
  };

  const client = new JupiterQuoteClient({
    endpoint: JUPITER_SWAP_V2_ORDER_ENDPOINT,
    apiKey: undefined,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxRetries,
    rateLimiter,
    fetchImpl: guardedFetch,
    nowMs,
    nowIso,
    generateId,
    attemptBudget: armBudget,
  });

  const schedules = buildIndependentBracketSchedule({
    pair,
    sweepsPlanned,
    basePrngSeed: prngSeed,
  });

  const rawObservations: Spike02DRawObservation[] = [];
  const brackets: Spike02DBracket[] = [];
  const sweepSummaries: Spike02DSweepSummary[] = [];
  const circuitBreaker = new Spike02DCircuitBreaker();

  let sweepsCompleted = 0;
  let abortReason: Spike02DAbortReason | null = null;
  let previousFinalAttemptFinishedAtMs: number | null = null;

  for (const schedule of schedules) {
    if (abortReason !== null) {
      break;
    }

    // Inter-sweep pause before sweep >= 1.
    if (schedule.sweepIndex > 0 && interSweepDelayMs > 0) {
      if (nowMs() - runStartMonotonicMs + interSweepDelayMs > maxArmRuntimeMs) {
        abortReason = "runtime_ceiling_reached";
        break;
      }
      await sleep(interSweepDelayMs);
    }

    const sweepObs: Spike02DRawObservation[] = [];

    for (const step of schedule.steps) {
      if (nowMs() - runStartMonotonicMs > maxArmRuntimeMs) {
        abortReason = "runtime_ceiling_reached";
        break;
      }

      if (
        armBudget.remaining <= 0 ||
        (combinedBudget !== undefined && combinedBudget.remaining <= 0)
      ) {
        abortReason = "hard_attempt_ceiling_reached";
        break;
      }

      let result;
      try {
        result = await client.getReadOnlyQuoteWithTiming({
          inputMint: pair.inputMint,
          outputMint: pair.outputMint,
          amount: step.amountBaseUnits,
        });
      } catch (err) {
        if (err instanceof BudgetExceededError) {
          abortReason = "hard_attempt_ceiling_reached";
          break;
        }
        if (err instanceof SecurityGuardrailError) {
          abortReason = "schema_or_security_anomaly";
          break;
        }
        throw err;
      }

      if (
        rawObservations.length > 0 &&
        previousFinalAttemptFinishedAtMs !== null
      ) {
        const elapsedSincePrev = Math.max(
          0,
          Math.round(
            result.firstAttemptStartedAtMs - previousFinalAttemptFinishedAtMs,
          ),
        );
        const prevObs = rawObservations[rawObservations.length - 1]!;
        prevObs.cooldown_before_next_request_ms = elapsedSincePrev;
      }
      previousFinalAttemptFinishedAtMs = result.finalAttemptFinishedAtMs;

      const taggedObs = Spike02DRawObservationSchema.parse({
        ...result.observation,
        run_id: runId,
        pair_id: pair.pairId,
        sweep_index: step.sweepIndex,
        bracket_index: step.bracketIndex,
        sequence_index: step.sequenceIndex,
        tier: step.tier,
        quote_role: step.quoteRole,
        attempt_count: result.attemptCount,
      });

      rawObservations.push(taggedObs);
      sweepObs.push(taggedObs);

      const triggeredAbort = circuitBreaker.inspect(taggedObs, pair);
      if (triggeredAbort !== null) {
        abortReason = triggeredAbort;
        break;
      }
    }

    // Assemble independent 3-quote brackets for every complete triplet in this sweep.
    const sweepBrackets: Spike02DBracket[] = [];
    for (
      let bracketIndex = 0;
      bracketIndex < schedule.scheduledTiers.length;
      bracketIndex++
    ) {
      const baseSeq = bracketIndex * 3;
      const refPre = sweepObs[baseSeq];
      const target = sweepObs[baseSeq + 1];
      const refPost = sweepObs[baseSeq + 2];
      if (!refPre || !target || !refPost) {
        break;
      }

      const evaluated = evaluateSpike02DBracket({
        runId,
        pair,
        sweepIndex: schedule.sweepIndex,
        bracketIndex,
        bracketId: generateId(),
        tier: schedule.scheduledTiers[bracketIndex]!,
        refPre,
        target,
        refPost,
        maxBracketSpanMs,
        maxRefDriftBpsHundredths,
      });
      sweepBrackets.push(evaluated);
      brackets.push(evaluated);
    }

    const sweepSummary: Spike02DSweepSummary = {
      sweep_index: schedule.sweepIndex,
      scheduled_tiers: schedule.scheduledTiers,
      requests_executed: sweepObs.length,
      matched_non_rfq_count: sweepBrackets.filter(
        (b) => b.output_population === "matched_non_rfq",
      ).length,
      maker_stable_rfq_count: sweepBrackets.filter(
        (b) => b.output_population === "maker_stable_rfq",
      ).length,
      target_switched_diagnostic_count: sweepBrackets.filter(
        (b) => b.output_population === "ref_stable_target_switched_diagnostic",
      ).length,
      hybrid_or_unidentifiable_count: sweepBrackets.filter(
        (b) => b.output_population === "hybrid_or_unidentifiable",
      ).length,
      router_or_maker_changed_ref_count: sweepBrackets.filter(
        (b) => b.output_population === "router_or_maker_changed",
      ).length,
      incomplete_or_gate_failed_count: sweepBrackets.filter(
        (b) => b.output_population === "incomplete_or_gate_failed",
      ).length,
    };
    sweepSummaries.push(sweepSummary);

    if (sweepObs.length === schedule.steps.length) {
      sweepsCompleted += 1;
    }

    // Early-stop quality gate after 5 completed sweeps (15 brackets):
    // abort if > 80% (>= 13/15) are `unknown_or_incomplete` or `hybrid_or_unidentifiable`.
    if (abortReason === null && sweepsCompleted === 5 && brackets.length >= 15) {
      const unusableCount = brackets.filter(
        (b) =>
          b.routing_class === "unknown_or_incomplete" ||
          b.routing_class === "hybrid_or_unidentifiable",
      ).length;
      if (unusableCount * 5 > brackets.length * 4) {
        abortReason = "early_stop_unusable_quality";
        break;
      }
    }
  }

  // Enforce the Spike 02D zero-reference-reuse invariant across the entire arm!
  assertZeroReferenceReuse(brackets);

  const finishedAtUtc = nowIso();
  const summary = summarizeSpike02DByPopulation({ pair, brackets });

  const rawArtifact = Spike02DRawArtifactSchema.parse({
    experiment: `EXITIQ Technical Spike 02D (${pair.inputSymbol} -> ${pair.outputSymbol}) Raw Quote Observations`,
    spike_id: "TECHNICAL_SPIKE_02D",
    pair_id: pair.pairId,
    arm_label: pair.armLabel,
    methodology_note:
      "Independent unchained R_pre -> T -> R_post brackets (zero reference reuse), strict 3-leg 6-way routing classification, unauthenticated read-only Jupiter Swap API V2 /order only.",
    accounting_note: SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT,
    provider: "Jupiter Swap API V2",
    endpoint: JUPITER_SWAP_V2_ORDER_ENDPOINT,
    input_mint: pair.inputMint,
    output_mint: pair.outputMint,
    input_decimals: pair.inputDecimals,
    output_decimals: pair.outputDecimals,
    read_only: true,
    taker_supplied: false,
    api_key_configured: false,
    pyth_enabled: false,
    rpc_enabled: false,
    routing_mode: "default_meta_routing_only",
    sampling_topology: "unchained_independent_brackets",
    run_id: runId,
    prng_seed: prngSeed,
    sweeps_planned: sweepsPlanned,
    sweeps_completed: sweepsCompleted,
    planned_requests: plannedRequests,
    total_http_attempts: armBudget.used,
    hard_max_http_attempts: hardMaxHttpAttempts,
    min_interval_ms: minIntervalMs,
    inter_sweep_delay_ms: interSweepDelayMs,
    started_at_utc: startedAtUtc,
    finished_at_utc: finishedAtUtc,
    abort_reason: abortReason,
    observations: rawObservations,
  });

  const bracketsArtifact = Spike02DBracketsArtifactSchema.parse({
    experiment: `EXITIQ Technical Spike 02D (${pair.inputSymbol} -> ${pair.outputSymbol}) Independent Bracket Sensitivity Analysis`,
    spike_id: "TECHNICAL_SPIKE_02D",
    pair_id: pair.pairId,
    arm_label: pair.armLabel,
    methodology_note:
      "Strict 3-leg 6-way routing classification across independent unchained brackets. Matched non-RFQ, per-maker RFQ, and reference-stable target-switched diagnostic strata are strictly separated and never pooled.",
    rounding_policy:
      "Exact BigInt rational arithmetic rounded half-up away from zero to 2 decimal places (0.01 bps) for bps metrics and 6 decimal places for rates/alpha.",
    accounting_note: SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT,
    sampling_topology: "unchained_independent_brackets",
    run_id: runId,
    prng_seed: prngSeed,
    endpoint: JUPITER_SWAP_V2_ORDER_ENDPOINT,
    input_mint: pair.inputMint,
    output_mint: pair.outputMint,
    input_decimals: pair.inputDecimals,
    output_decimals: pair.outputDecimals,
    read_only: true,
    taker_supplied: false,
    api_key_configured: false,
    pyth_enabled: false,
    rpc_enabled: false,
    routing_mode: "default_meta_routing_only",
    max_bracket_span_ms: maxBracketSpanMs,
    max_ref_drift_bps: SPIKE02D_DEFAULT_MAX_REF_DRIFT_BPS,
    sweeps_planned: sweepsPlanned,
    sweeps_completed: sweepsCompleted,
    planned_requests: plannedRequests,
    total_http_attempts: armBudget.used,
    hard_max_http_attempts: hardMaxHttpAttempts,
    started_at_utc: startedAtUtc,
    finished_at_utc: finishedAtUtc,
    abort_reason: abortReason,
    routing_class_counts: summary.routingClassCounts,
    output_population_counts: summary.outputPopulationCounts,
    summary_matched_non_rfq: summary.summaryMatchedNonRfq,
    summary_maker_stable_rfq_by_maker: summary.summaryMakerStableRfqByMaker,
    summary_ref_stable_target_switched_diagnostic:
      summary.summaryRefStableTargetSwitchedDiagnostic,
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
      serializeSpike02DRawObservationsToCsv(rawObservations),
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
      serializeSpike02DBracketsToCsv(brackets),
      "utf-8",
    );
  }

  return { rawArtifact, bracketsArtifact };
}

/**
 * Coordinates Arm 1 (`jup_usdc`) and Arm 2 (`ray_usdc` or approved backup)
 * under a single atomic 200-attempt combined ceiling.
 */
export async function runSpike02DCombinedArms(params: {
  arm1Options?: Omit<Spike02DArmOptions, "pairId" | "sharedCombinedBudget">;
  arm2PairId?: "ray_usdc" | "jitosol_usdc";
  arm2Options?: Omit<Spike02DArmOptions, "pairId" | "sharedCombinedBudget">;
  combinedHardMaxHttpAttempts?: number;
}): Promise<{
  arm1: Spike02DArmResult;
  arm2: Spike02DArmResult;
  combinedAttemptsUsed: number;
  combinedHardMaxHttpAttempts: number;
}> {
  const combinedMax =
    params.combinedHardMaxHttpAttempts ??
    SPIKE02D_COMBINED_HARD_MAX_HTTP_ATTEMPTS;
  if (
    !Number.isInteger(combinedMax) ||
    combinedMax < 1 ||
    combinedMax > SPIKE02D_COMBINED_HARD_MAX_HTTP_ATTEMPTS
  ) {
    throw new RangeError(
      `combinedHardMaxHttpAttempts must be between 1 and ${SPIKE02D_COMBINED_HARD_MAX_HTTP_ATTEMPTS}`,
    );
  }
  const combinedBudget = new AtomicHttpAttemptBudget(combinedMax);

  const arm1 = await runSpike02DArm({
    ...(params.arm1Options ?? {}),
    pairId: "jup_usdc",
    sharedCombinedBudget: combinedBudget,
  });

  const arm2 = await runSpike02DArm({
    ...(params.arm2Options ?? {}),
    pairId: params.arm2PairId ?? "ray_usdc",
    sharedCombinedBudget: combinedBudget,
  });

  return {
    arm1,
    arm2,
    combinedAttemptsUsed: combinedBudget.used,
    combinedHardMaxHttpAttempts: combinedBudget.hardMaxAttempts,
  };
}
