import { randomUUID } from "node:crypto";
import {
  AtomicHttpAttemptBudget,
  JUPITER_SWAP_V2_ORDER_ENDPOINT,
  JupiterQuoteClient,
} from "../providers/jupiter.js";
import { formatBaseUnits } from "../schemas/jupiter.schema.js";
import {
  computeExactPercentileBps,
  divideBigIntHalfUp,
  parseDecimalToScaledBigInt,
} from "../schemas/spike02a.schema.js";
import {
  SPIKE02D_APPROVED_PAIRS,
  SPIKE02D_DEFAULT_MAX_BRACKET_SPAN_MS,
  SPIKE02D_DEFAULT_MAX_REF_DRIFT_BPS_HUNDREDTHS,
  SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT,
  Spike02DRawObservationSchema,
  assertZeroReferenceReuse,
  computeExactTierStats,
  evaluateSpike02DBracket,
  type Spike02DBracket,
  type Spike02DOutputPopulation,
  type Spike02DRawObservation,
  type Spike02DRoutingClass,
  type Spike02DTierStats,
} from "../schemas/spike02d.schema.js";
import {
  MIN_SEQUENTIAL_DELAY_MS,
  SequentialRateLimiter,
} from "../utils/rate-limit.js";
import {
  MVP_EXECUTION_DISCLAIMER,
  MVP_PROVIDER_ESTIMATE_DISCLAIMER,
  MVP_SIMULATED_DISCLAIMER,
  MVP_SINGLE_MAKER_WARNING_TEXT,
  MVP_SPEC_VERSION,
  MvpAssessmentRequestSchema,
  MvpAssessmentResultSchema,
  parseHumanAmountToBaseUnits,
  resolveSupportedAsset,
  type MvpAssessmentRequest,
  type MvpAssessmentResult,
  type MvpEvidenceLevel,
  type MvpFreshnessStatus,
} from "./schema.js";
import { analyzeRfqConcentrationAndRouting } from "./rfq-intelligence.js";
import { createSimulatedJupiterFetch } from "./simulator.js";

function computeFreshnessStatus(ageSeconds: number): MvpFreshnessStatus {
  if (ageSeconds < 60) return "live_snapshot";
  if (ageSeconds < 300) return "recent";
  if (ageSeconds < 1_800) return "stale";
  return "historical";
}

export function refreshAssessmentFreshness(
  assessment: MvpAssessmentResult,
  nowEpochMs: number = Date.now(),
): MvpAssessmentResult {
  const endMs = Date.parse(assessment.data_freshness.window_end_utc);
  const ageSeconds = Number.isNaN(endMs)
    ? 0
    : Math.max(0, Math.floor((nowEpochMs - endMs) / 1_000));
  const status = computeFreshnessStatus(ageSeconds);
  return {
    ...assessment,
    data_freshness: {
      ...assessment.data_freshness,
      age_seconds_at_read: ageSeconds,
      freshness_status: status,
    },
    evidence_quality: {
      ...assessment.evidence_quality,
      dimensions: {
        ...assessment.evidence_quality.dimensions,
        data_freshness: {
          status,
          is_simulated: true,
        },
      },
    },
  };
}

function medianOfDecimals(values: string[], scale: number): string | null {
  if (values.length === 0) return null;
  const scaled = values
    .map((v) => parseDecimalToScaledBigInt(v, scale))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const n = scaled.length;
  const divisor = 10n ** BigInt(scale);
  if (n % 2 === 1) {
    return divideBigIntHalfUp(scaled[(n - 1) / 2]!, divisor, scale);
  }
  const mid = scaled[n / 2 - 1]! + scaled[n / 2]!;
  return divideBigIntHalfUp(mid, divisor * 2n, scale);
}

/**
 * Runs a complete EXITIQ MVP v0.1 simulated exit-sensitivity assessment using
 * strictly offline mock quotes piped through the validated JupiterQuoteClient,
 * Spike 02D 3-leg 6-way classifier, exact BigInt arithmetic, and 8-dimension
 * evidence quality model.
 */
export async function runSimulatedMvpAssessment(
  rawRequest: MvpAssessmentRequest,
  options?: {
    nowEpochMs?: number;
    generateId?: () => string;
  },
): Promise<MvpAssessmentResult> {
  const req = MvpAssessmentRequestSchema.parse(rawRequest);
  const asset = resolveSupportedAsset({
    pairId: req.pair_id,
    inputMint: req.input_mint,
  });
  const pairConfig = SPIKE02D_APPROVED_PAIRS[asset.pairId];

  const targetSizeBaseUnits = parseHumanAmountToBaseUnits(
    req.position_size_human,
    asset.inputDecimals,
  );
  const targetSizeHumanNormalized = formatBaseUnits(
    targetSizeBaseUnits,
    asset.inputDecimals,
    true,
  );
  const refSizeBaseUnits = asset.referenceAmountBaseUnits;

  const generateId = options?.generateId ?? (() => randomUUID());
  const assessmentId = generateId();
  const baseEpochMs = options?.nowEpochMs ?? Date.now();
  const prngSeed =
    (req.prng_seed ??
      (pairConfig.defaultPrngSeed +
        Number(BigInt(targetSizeBaseUnits) % 99_991n) +
        req.sweeps * 31)) >>>
    0;

  // Deterministic fake monotonic clock for offline simulated sweep timing.
  // Quotes are collected with relative offsets from `baseEpochMs` and then
  // anchored backward by `totalSimulatedSpanMs` once the sweep completes so
  // `window_end_utc === baseEpochMs` (never projected into the future) while
  // preserving exact relative bracket spans and deterministic interpolation.
  let simElapsedMs = 0;
  const nowMs = () => simElapsedMs;
  const nowIso = () => new Date(baseEpochMs + simElapsedMs).toISOString();
  const sleep = async (ms: number) => {
    simElapsedMs += ms;
  };
  const advanceClockMs = (ms: number) => {
    simElapsedMs += ms;
  };

  const plannedQuotes = req.sweeps * 6; // 2 unchained brackets/sweep (null + target) * 3 quotes
  const budget = new AtomicHttpAttemptBudget(plannedQuotes);
  const rateLimiter = new SequentialRateLimiter({
    minIntervalMs: MIN_SEQUENTIAL_DELAY_MS,
    now: nowMs,
    sleep,
  });

  const simFetch = createSimulatedJupiterFetch({
    asset,
    scenario: req.scenario_profile,
    prngSeed,
    advanceClockMs,
  });

  const client = new JupiterQuoteClient({
    endpoint: JUPITER_SWAP_V2_ORDER_ENDPOINT,
    apiKey: undefined,
    maxRetries: 0,
    rateLimiter,
    fetchImpl: simFetch,
    nowMs,
    nowIso,
    generateId,
    attemptBudget: budget,
  });

  const collectedTriplets: Array<{
    sweepIndex: number;
    bracketIndex: number;
    bracketId: string;
    tier: "null_control" | "large";
    triplet: Spike02DRawObservation[];
  }> = [];

  for (let sweepIndex = 0; sweepIndex < req.sweeps; sweepIndex++) {
    if (sweepIndex > 0) {
      // Simulate brief 10 s inter-sweep spacing inside the simulated window.
      advanceClockMs(10_000);
    }

    // Two strictly independent unchained brackets per sweep:
    // Bracket 0: Null Control (`R_pre -> R_null -> R_post`)
    // Bracket 1: User Target Position (`R_pre -> T_user -> R_post`)
    const bracketSpecs = [
      {
        bracketIndex: 0,
        tier: "null_control" as const,
        targetAmount: refSizeBaseUnits,
      },
      {
        bracketIndex: 1,
        tier: "large" as const,
        targetAmount: targetSizeBaseUnits,
      },
    ];

    let seq = 0;
    for (const bSpec of bracketSpecs) {
      const roles = [
        { role: "ref_pre" as const, amount: refSizeBaseUnits },
        { role: "target" as const, amount: bSpec.targetAmount },
        { role: "ref_post" as const, amount: refSizeBaseUnits },
      ];

      const triplet: Spike02DRawObservation[] = [];
      for (const rSpec of roles) {
        const res = await client.getReadOnlyQuoteWithTiming({
          inputMint: asset.inputMint,
          outputMint: asset.outputMint,
          amount: rSpec.amount,
        });
        const tagged = Spike02DRawObservationSchema.parse({
          ...res.observation,
          run_id: assessmentId,
          pair_id: asset.pairId,
          sweep_index: sweepIndex,
          bracket_index: bSpec.bracketIndex,
          sequence_index: seq++,
          tier: bSpec.tier,
          quote_role: rSpec.role,
          attempt_count: res.attemptCount,
        });
        triplet.push(tagged);
      }

      collectedTriplets.push({
        sweepIndex,
        bracketIndex: bSpec.bracketIndex,
        bracketId: generateId(),
        tier: bSpec.tier,
        triplet,
      });
    }
  }

  // Anchor the simulated window backward so it ends at `baseEpochMs`
  // (never in the future) while keeping every relative timestamp delta exact.
  const totalSimulatedSpanMs = simElapsedMs;
  const windowStartUtc = new Date(
    baseEpochMs - totalSimulatedSpanMs,
  ).toISOString();
  const windowEndUtc = new Date(baseEpochMs).toISOString();

  const shiftObservationTimestamp = (
    obs: Spike02DRawObservation,
  ): Spike02DRawObservation => ({
    ...obs,
    timestamp_utc: new Date(
      Date.parse(obs.timestamp_utc) - totalSimulatedSpanMs,
    ).toISOString(),
  });

  const allObservations: Array<Spike02DRawObservation & { is_simulated: true }> =
    [];
  const allBrackets: Array<Spike02DBracket & { is_simulated: true }> = [];

  for (const item of collectedTriplets) {
    const shiftedTriplet = item.triplet.map(shiftObservationTimestamp);
    for (const obs of shiftedTriplet) {
      allObservations.push({ ...obs, is_simulated: true });
    }
    const evaluated = evaluateSpike02DBracket({
      runId: assessmentId,
      pair: pairConfig,
      sweepIndex: item.sweepIndex,
      bracketIndex: item.bracketIndex,
      bracketId: item.bracketId,
      tier: item.tier,
      refPre: shiftedTriplet[0]!,
      target: shiftedTriplet[1]!,
      refPost: shiftedTriplet[2]!,
      maxBracketSpanMs: SPIKE02D_DEFAULT_MAX_BRACKET_SPAN_MS,
      maxRefDriftBpsHundredths: SPIKE02D_DEFAULT_MAX_REF_DRIFT_BPS_HUNDREDTHS,
    });
    allBrackets.push({ ...evaluated, is_simulated: true });
  }

  // Enforce zero reference reuse across ALL brackets (null + target).
  assertZeroReferenceReuse(allBrackets);
  const targetBrackets = allBrackets.filter((b) => b.bracket_index === 1);
  const nullBrackets = allBrackets.filter((b) => b.bracket_index === 0);

  // Tally 6-way routing classes & output populations on target brackets.
  const routingClassCounts: Record<Spike02DRoutingClass, number> = {
    rfq_maker_stable: 0,
    rfq_maker_changed: 0,
    same_router_non_rfq: 0,
    router_changed: 0,
    hybrid_or_unidentifiable: 0,
    unknown_or_incomplete: 0,
  };
  const outputPopulationCounts: Record<Spike02DOutputPopulation, number> = {
    matched_non_rfq: 0,
    maker_stable_rfq: 0,
    ref_stable_target_switched_diagnostic: 0,
    hybrid_or_unidentifiable: 0,
    router_or_maker_changed: 0,
    incomplete_or_gate_failed: 0,
  };
  for (const b of targetBrackets) {
    routingClassCounts[b.routing_class] += 1;
    outputPopulationCounts[b.output_population] += 1;
  }

  // Strict stratified statistics for user target position (NEVER pooled!).
  const matchedNonRfqStats = computeExactTierStats({
    tier: "large",
    targetSizeBaseUnits,
    targetSizeHuman: targetSizeHumanNormalized,
    makerIdentity: "NOT_APPLICABLE",
    entries: targetBrackets
      .filter(
        (b) =>
          b.output_population === "matched_non_rfq" &&
          b.bracketed_sensitivity_bps !== null,
      )
      .map((b) => ({
        sweepIndex: b.sweep_index,
        sensitivityBps: b.bracketed_sensitivity_bps!,
      })),
  });

  const distinctTargetStrictMakers = [
    ...new Set(
      targetBrackets
        .filter(
          (b) =>
            b.output_population === "maker_stable_rfq" &&
            b.strict_maker_identity !== null,
        )
        .map((b) => b.strict_maker_identity!),
    ),
  ].sort();

  const makerStableRfqByMaker: Spike02DTierStats[] =
    distinctTargetStrictMakers.map((maker) =>
      computeExactTierStats({
        tier: "large",
        targetSizeBaseUnits,
        targetSizeHuman: targetSizeHumanNormalized,
        makerIdentity: maker,
        entries: targetBrackets
          .filter(
            (b) =>
              b.output_population === "maker_stable_rfq" &&
              b.strict_maker_identity === maker &&
              b.bracketed_sensitivity_bps !== null,
          )
          .map((b) => ({
            sweepIndex: b.sweep_index,
            sensitivityBps: b.bracketed_sensitivity_bps!,
          })),
      }),
    );

  const targetSwitchedDiagnosticStats = computeExactTierStats({
    tier: "large",
    targetSizeBaseUnits,
    targetSizeHuman: targetSizeHumanNormalized,
    makerIdentity: null,
    entries: targetBrackets
      .filter(
        (b) =>
          b.output_population === "ref_stable_target_switched_diagnostic" &&
          b.diagnostic_target_switched_sensitivity_bps !== null,
      )
      .map((b) => ({
        sweepIndex: b.sweep_index,
        sensitivityBps: b.diagnostic_target_switched_sensitivity_bps!,
      })),
  });

  // Null-control baseline stats (strictly separated).
  const nullMatchedNonRfq = computeExactTierStats({
    tier: "null_control",
    targetSizeBaseUnits: refSizeBaseUnits,
    targetSizeHuman: asset.referenceAmountHuman,
    makerIdentity: "NOT_APPLICABLE",
    entries: nullBrackets
      .filter(
        (b) =>
          b.output_population === "matched_non_rfq" &&
          b.bracketed_sensitivity_bps !== null,
      )
      .map((b) => ({
        sweepIndex: b.sweep_index,
        sensitivityBps: b.bracketed_sensitivity_bps!,
      })),
  });

  const distinctNullMakers = [
    ...new Set(
      nullBrackets
        .filter(
          (b) =>
            b.output_population === "maker_stable_rfq" &&
            b.strict_maker_identity !== null,
        )
        .map((b) => b.strict_maker_identity!),
    ),
  ].sort();

  const nullMakerStableRfqByMaker = distinctNullMakers.map((maker) =>
    computeExactTierStats({
      tier: "null_control",
      targetSizeBaseUnits: refSizeBaseUnits,
      targetSizeHuman: asset.referenceAmountHuman,
      makerIdentity: maker,
      entries: nullBrackets
        .filter(
          (b) =>
            b.output_population === "maker_stable_rfq" &&
            b.strict_maker_identity === maker &&
            b.bracketed_sensitivity_bps !== null,
        )
        .map((b) => ({
          sweepIndex: b.sweep_index,
          sensitivityBps: b.bracketed_sensitivity_bps!,
        })),
    }),
  );

  // RFQ maker concentration across ALL target observations of the user position.
  const rfqTargetBrackets = targetBrackets.filter(
    (b) => b.target_route_type === "confirmed_rfq_identifiable_maker",
  );
  const makerCounts = new Map<string, number>();
  for (const b of rfqTargetBrackets) {
    if (b.target_maker_identity) {
      makerCounts.set(
        b.target_maker_identity,
        (makerCounts.get(b.target_maker_identity) ?? 0) + 1,
      );
    }
  }
  const sortedMakers = [...makerCounts.entries()].sort((a, b) => b[1] - a[1]);
  const topMakerEntry = sortedMakers[0] ?? null;
  const topMakerSharePct =
    topMakerEntry && targetBrackets.length > 0
      ? divideBigIntHalfUp(
          BigInt(topMakerEntry[1]) * 100n,
          BigInt(targetBrackets.length),
          2,
        )
      : null;
  const singleMakerWarning =
    topMakerEntry !== null &&
    targetBrackets.length > 0 &&
    topMakerEntry[1] * 100 >= targetBrackets.length * 70;

  // Dominant routing class & router on target brackets.
  const dominantRoutingClass = (
    Object.entries(routingClassCounts) as Array<[Spike02DRoutingClass, number]>
  ).sort((a, b) => b[1] - a[1])[0]![0];

  const routerCounts = new Map<string, number>();
  for (const b of targetBrackets) {
    if (b.target_router) {
      routerCounts.set(
        b.target_router,
        (routerCounts.get(b.target_router) ?? 0) + 1,
      );
    }
  }
  const dominantTargetRouter =
    [...routerCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  // Choose primary display stratum (preferring largest strict matched stratum;
  // falling back to diagnostic switched stratum ONLY clearly labeled diagnostic).
  const topRfqStratum = [...makerStableRfqByMaker].sort(
    (a, b) => b.valid_count - a.valid_count,
  )[0];
  let primaryStratum:
    | "matched_non_rfq"
    | "maker_stable_rfq"
    | "ref_stable_target_switched_diagnostic"
    | "none" = "none";
  let primaryStats: Spike02DTierStats | null = null;

  if (
    matchedNonRfqStats.valid_count >= (topRfqStratum?.valid_count ?? 0) &&
    matchedNonRfqStats.valid_count > 0
  ) {
    primaryStratum = "matched_non_rfq";
    primaryStats = matchedNonRfqStats;
  } else if (topRfqStratum && topRfqStratum.valid_count > 0) {
    primaryStratum = "maker_stable_rfq";
    primaryStats = topRfqStratum;
  } else if (targetSwitchedDiagnosticStats.valid_count > 0) {
    primaryStratum = "ref_stable_target_switched_diagnostic";
    primaryStats = targetSwitchedDiagnosticStats;
  }

  // Compute deterministic Evidence Level (strictly per EXITIQ_MVP_V0_1_EVIDENCE_SPEC §7).
  const strictValidTargetCount =
    matchedNonRfqStats.valid_count +
    makerStableRfqByMaker.reduce((s, r) => s + r.valid_count, 0);
  const strictValidNullCount =
    nullMatchedNonRfq.valid_count +
    nullMakerStableRfqByMaker.reduce((s, r) => s + r.valid_count, 0);
  const diagnosticSwitchedCount = targetSwitchedDiagnosticStats.valid_count;
  const completedHttp200 = allObservations.filter(
    (o) => o.http_status === 200,
  ).length;
  const hybridTargetCount = targetBrackets.filter(
    (b) => b.target_route_type === "hybrid_aggregator_rfq",
  ).length;
  const hybridRefCount = targetBrackets.filter(
    (b) =>
      b.ref_pre_route_type === "hybrid_aggregator_rfq" ||
      b.ref_post_route_type === "hybrid_aggregator_rfq",
  ).length;

  let evidenceLevel: MvpEvidenceLevel;
  let evidenceLevelRationale: string;

  const homogeneousStrictCount =
    primaryStratum === "matched_non_rfq" || primaryStratum === "maker_stable_rfq"
      ? (primaryStats?.valid_count ?? 0)
      : 0;

  if (
    homogeneousStrictCount >= 8 &&
    strictValidNullCount >= 6 &&
    completedHttp200 === plannedQuotes &&
    hybridTargetCount === 0
  ) {
    evidenceLevel = "Limited evidence";
    evidenceLevelRationale = `Achieved ${homogeneousStrictCount} unchained, strictly venue-matched target brackets and ${strictValidNullCount} strict null-control brackets across ${req.sweeps} independent sweeps with 0 hybrid target leaks (still simulated & UNVERIFIED_QUOTE_ONLY).`;
  } else if (
    (homogeneousStrictCount >= 3 || diagnosticSwitchedCount >= 3) &&
    strictValidNullCount >= 2 &&
    completedHttp200 * 10 >= plannedQuotes * 7
  ) {
    evidenceLevel = "Exploratory evidence";
    evidenceLevelRationale =
      homogeneousStrictCount >= 3
        ? `Achieved ${homogeneousStrictCount} strictly matched target brackets (< 8 threshold for Limited evidence) with ${strictValidNullCount} null-control brackets.`
        : `Strict 3-leg matched yield was ${homogeneousStrictCount} (< 3), while ${diagnosticSwitchedCount} reference-stable target-switched diagnostic brackets were observed; interpreted as Exploratory cross-venue evidence only.`;
  } else {
    evidenceLevel = "Insufficient evidence";
    evidenceLevelRationale = `Insufficient clean observations after strict 6-way routing & hybrid quarantine (${homogeneousStrictCount} strict matched, ${diagnosticSwitchedCount} diagnostic target-switched, ${strictValidNullCount} null controls; ${outputPopulationCounts.hybrid_or_unidentifiable} hybrid/unidentifiable quarantined).`;
  }

  // Compute remaining 8-dimension metrics.
  const driftValues = targetBrackets
    .map((b) => b.ref_drift_bps)
    .filter((v): v is string => v !== null)
    .map((v) => {
      const s = parseDecimalToScaledBigInt(v, 2);
      return s < 0n ? -s : s;
    });
  const maxAbsDriftBps =
    driftValues.length > 0
      ? divideBigIntHalfUp(
          driftValues.reduce((m, x) => (x > m ? x : m), 0n),
          100n,
          2,
        )
      : null;

  const spanValues = targetBrackets
    .map((b) => b.bracket_span_ms)
    .filter((v): v is number => v !== null);
  const maxSpanMs = spanValues.length > 0 ? Math.max(...spanValues) : null;

  const nullRangeSource =
    nullMatchedNonRfq.valid_count >= 2
      ? nullMatchedNonRfq
      : nullMakerStableRfqByMaker.find((m) => m.valid_count >= 2) ?? null;
  const nullControlRangeBps =
    nullRangeSource &&
    nullRangeSource.min_bps !== null &&
    nullRangeSource.max_bps !== null
      ? divideBigIntHalfUp(
          parseDecimalToScaledBigInt(nullRangeSource.max_bps, 2) -
            parseDecimalToScaledBigInt(nullRangeSource.min_bps, 2),
          100n,
          2,
        )
      : null;

  const primaryMinMaxSpanBps =
    primaryStats &&
    primaryStats.min_bps !== null &&
    primaryStats.max_bps !== null
      ? divideBigIntHalfUp(
          parseDecimalToScaledBigInt(primaryStats.max_bps, 2) -
            parseDecimalToScaledBigInt(primaryStats.min_bps, 2),
          100n,
          2,
        )
      : null;

  // Accounting & provider estimates summary.
  const discrepancyQuotes = allObservations.filter(
    (o) => o.accounting_observations.length > 0,
  );
  const metisDiscrepancyQuotes = discrepancyQuotes.filter(
    (o) => o.router === "metis",
  ).length;

  const refRates = targetBrackets
    .map((b) => b.ref_pre_rate)
    .filter((v): v is string => v !== null);
  const targetRates = targetBrackets
    .map((b) => b.target_rate)
    .filter((v): v is string => v !== null);
  const providerImpactValues = targetBrackets
    .map((b) => b.provider_price_impact)
    .filter((v): v is string => v !== null);
  const usdDevValues = targetBrackets
    .map((b) => b.usd_ref_deviation_bps)
    .filter((v): v is string => v !== null);

  // Approx notional USD (exact BigInt).
  const spotScaled1e6 = parseDecimalToScaledBigInt(
    asset.simulatedSpotReferenceUsdc,
    6,
  );
  const approxTargetNotionalUsdc = divideBigIntHalfUp(
    BigInt(targetSizeBaseUnits) * spotScaled1e6,
    10n ** BigInt(asset.inputDecimals) * 1_000_000n,
    2,
  );
  const approxRefNotionalUsdc = divideBigIntHalfUp(
    BigInt(refSizeBaseUnits) * spotScaled1e6,
    10n ** BigInt(asset.inputDecimals) * 1_000_000n,
    2,
  );

  // Assemble explicit confidence limitations & known unknowns.
  const confidenceLimitations: string[] = [
    "All observations in this assessment are locally simulated mock quotes (zero live Jupiter API or Solana RPC requests).",
    `Single simulated session (${req.sweeps} independent sweeps); does not capture multi-day or stress-volatility regime shifts.`,
  ];
  if (primaryStratum === "ref_stable_target_switched_diagnostic") {
    confidenceLimitations.push(
      "Target quotes switched away from the reference venue (e.g., non-RFQ Metis references vs. JupiterZ RFQ targets); sensitivity reflects cross-venue meta-routed output, NOT pure on-chain AMM depth.",
    );
  }
  if (singleMakerWarning && topMakerEntry) {
    confidenceLimitations.push(
      `High RFQ maker concentration: ${topMakerEntry[0].slice(0, 6)}... supplied ${topMakerSharePct}% of target quotes.`,
    );
  }
  if (hybridTargetCount > 0 || hybridRefCount > 0) {
    confidenceLimitations.push(
      `Quarantined ${hybridTargetCount} hybrid target bracket(s) and ${hybridRefCount} hybrid reference bracket(s) (swapType: aggregator+rfq / unidentifiable RFQ maker).`,
    );
  }

  const knownUnknowns: string[] = [
    "Actual on-chain fillability, realized slippage, MEV/sandwich impact, and transaction landing probability are unverified (UNVERIFIED_QUOTE_ONLY).",
    "Independent on-chain AMM pool reserves and external price oracles (e.g., Pyth) are not integrated in MVP v0.1.",
    SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT,
  ];

  // Unused import check helper to keep exact percentile import clean
  void computeExactPercentileBps;

  const rfqConcentrationIntelligence = analyzeRfqConcentrationAndRouting({
    brackets: targetBrackets,
    referenceQuotes: allObservations.filter(
      (o) => o.bracket_index === 1 && o.quote_role !== "target",
    ),
    targetQuotes: allObservations.filter(
      (o) => o.bracket_index === 1 && o.quote_role === "target",
    ),
    contextLabel: `Simulated ${targetSizeHumanNormalized} ${asset.inputSymbol} -> USDC assessment (${req.scenario_profile}, ${req.sweeps} sweeps)`,
  });

  const result = MvpAssessmentResultSchema.parse({
    spec_version: MVP_SPEC_VERSION,
    assessment_id: assessmentId,
    assessment_timestamp_utc: windowEndUtc,
    is_simulated: true,
    data_source_mode: "SIMULATED_MOCK_DATA",
    scenario_profile: req.scenario_profile,
    prng_seed: prngSeed,
    read_only: true,
    taker_supplied: false,
    execution_verification_status: "UNVERIFIED_QUOTE_ONLY",
    pair: {
      pair_id: asset.pairId,
      input_mint: asset.inputMint,
      input_symbol: asset.inputSymbol,
      input_name: asset.inputName,
      input_decimals: asset.inputDecimals,
      output_mint: asset.outputMint,
      output_symbol: "USDC",
      output_decimals: asset.outputDecimals,
      verification_basis: asset.verificationBasis,
    },
    position: {
      target_size_base_units: targetSizeBaseUnits,
      target_size_human: targetSizeHumanNormalized,
      reference_size_base_units: refSizeBaseUnits,
      reference_size_human: asset.referenceAmountHuman,
      approx_target_notional_usdc: approxTargetNotionalUsdc,
      approx_reference_notional_usdc: approxRefNotionalUsdc,
    },
    provider_and_routing: {
      quote_provider: "SIMULATED_JUPITER_SWAP_V2_MOCK",
      routing_mode: "default_meta_routing_only",
      authenticated: false,
      dominant_target_routing_class: dominantRoutingClass,
      dominant_target_router: dominantTargetRouter,
      rfq_maker_concentration: {
        rfq_target_quotes: rfqTargetBrackets.length,
        distinct_target_makers: makerCounts.size,
        top_maker_identity: topMakerEntry?.[0] ?? null,
        top_maker_share_pct: topMakerSharePct,
        single_maker_warning: singleMakerWarning,
      },
      hybrid_target_quotes_observed: hybridTargetCount,
      hybrid_reference_quotes_observed: hybridRefCount,
      routing_class_counts: routingClassCounts,
      output_population_counts: outputPopulationCounts,
    },
    reference_and_target_observations: {
      reference_median_implied_rate: medianOfDecimals(refRates, 6),
      target_median_implied_rate: medianOfDecimals(targetRates, 6),
      provider_estimates_isolated: {
        label: "PROVIDER_USD_REFERENCE_DEVIATION_NOT_MEASURED_SENSITIVITY",
        provider_price_impact_pct_median: medianOfDecimals(
          providerImpactValues,
          4,
        ),
        usd_ref_deviation_bps_median: medianOfDecimals(usdDevValues, 2),
      },
      accounting_observations: {
        total_discrepancy_quotes: discrepancyQuotes.length,
        metis_discrepancy_quotes: metisDiscrepancyQuotes,
        neutral_accounting_statement: SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT,
      },
    },
    sensitivity_measurement: {
      formula_id: "exact_bigint_linear_time_bracket_v1",
      rounding_policy: "exact_bigint_half_away_from_zero_2dp",
      sign_convention:
        "negative_bps_means_target_receives_less_output_per_input_than_interpolated_reference",
      sampling_topology: "unchained_independent_brackets",
      primary_display_stratum: primaryStratum,
      primary_display_median_bps: primaryStats?.median_bps ?? null,
      matched_non_rfq: matchedNonRfqStats,
      maker_stable_rfq_by_maker: makerStableRfqByMaker,
      ref_stable_target_switched_diagnostic: targetSwitchedDiagnosticStats,
      null_control_baseline: {
        matched_non_rfq: nullMatchedNonRfq,
        maker_stable_rfq_by_maker: nullMakerStableRfqByMaker,
      },
    },
    counts_and_exclusions: {
      sweeps_completed: req.sweeps,
      planned_quotes: plannedQuotes,
      completed_http_200: completedHttp200,
      target_brackets_total: targetBrackets.length,
      target_brackets_strict_valid: strictValidTargetCount,
      target_brackets_diagnostic_switched: diagnosticSwitchedCount,
      target_brackets_excluded_or_quarantined:
        targetBrackets.length -
        strictValidTargetCount -
        diagnosticSwitchedCount,
      null_brackets_total: nullBrackets.length,
      null_brackets_strict_valid: strictValidNullCount,
      zero_reference_reuse_verified: true,
    },
    data_freshness: {
      window_start_utc: windowStartUtc,
      window_end_utc: windowEndUtc,
      age_seconds_at_read: 0,
      freshness_status: "live_snapshot",
    },
    evidence_quality: {
      evidence_level: evidenceLevel,
      evidence_level_rationale: evidenceLevelRationale,
      dimensions: {
        observation_completeness: {
          http_200_pct: divideBigIntHalfUp(
            BigInt(completedHttp200) * 100n,
            BigInt(plannedQuotes),
            2,
          ),
          schema_valid_pct: "100.00",
        },
        sample_sufficiency: {
          strict_valid_target_brackets: strictValidTargetCount,
          diagnostic_switched_target_brackets: diagnosticSwitchedCount,
          strict_valid_null_brackets: strictValidNullCount,
          distinct_sweeps: req.sweeps,
          sampling_topology: "unchained_independent_brackets",
        },
        routing_stability: {
          strict_match_rate_pct: divideBigIntHalfUp(
            BigInt(strictValidTargetCount) * 100n,
            BigInt(targetBrackets.length),
            2,
          ),
          target_router_switch_count:
            routingClassCounts.router_changed +
            routingClassCounts.rfq_maker_changed,
          ref_instability_count: outputPopulationCounts.router_or_maker_changed,
        },
        maker_identifiability: {
          identifiable_target_pct: divideBigIntHalfUp(
            BigInt(
              targetBrackets.filter(
                (b) =>
                  b.target_route_type === "confirmed_non_rfq_aggregator" ||
                  b.target_route_type === "confirmed_rfq_identifiable_maker",
              ).length,
            ) * 100n,
            BigInt(targetBrackets.length),
            2,
          ),
          hybrid_or_unidentifiable_target_count:
            routingClassCounts.hybrid_or_unidentifiable,
          top_maker_share_pct: topMakerSharePct,
        },
        reference_stability: {
          max_abs_ref_drift_bps: maxAbsDriftBps,
          max_bracket_span_ms: maxSpanMs,
          null_control_range_bps: nullControlRangeBps,
        },
        data_freshness: {
          status: "live_snapshot",
          is_simulated: true,
        },
        measurement_uncertainty: {
          primary_iqr_bps: primaryStats?.iqr_bps ?? null,
          primary_mad_bps: primaryStats?.mad_bps ?? null,
          primary_min_max_span_bps: primaryMinMaxSpanBps,
        },
        execution_verification: {
          status: "UNVERIFIED_QUOTE_ONLY",
        },
      },
    },
    confidence_limitations: confidenceLimitations,
    known_unknowns: knownUnknowns,
    disclaimers: {
      simulated_data_disclaimer: MVP_SIMULATED_DISCLAIMER,
      execution_disclaimer: MVP_EXECUTION_DISCLAIMER,
      provider_estimate_disclaimer: MVP_PROVIDER_ESTIMATE_DISCLAIMER,
      accounting_disclaimer: SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT,
      single_maker_rfq_warning: singleMakerWarning
        ? MVP_SINGLE_MAKER_WARNING_TEXT
        : null,
    },
    rfq_concentration_intelligence: rfqConcentrationIntelligence,
    brackets: allBrackets,
    observations: allObservations,
  });

  return result;
}
