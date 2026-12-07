import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  SPIKE02D_LIVE_AUTH_FLAG,
  assertExplicitLiveAuthFlag,
} from "../src/experiments/spike02d-live-runner.js";
import {
  assertIsolatedSpike02DOutputPath,
  buildIndependentBracketSchedule,
  runSpike02DArm,
  runSpike02DCombinedArms,
  serializeSpike02DBracketsToCsv,
  serializeSpike02DRawObservationsToCsv,
} from "../src/experiments/spike02d-sensitivity.js";
import {
  AtomicHttpAttemptBudget,
  BudgetExceededError,
  JUPITER_SWAP_V2_ORDER_ENDPOINT,
  JupiterQuoteClient,
  SecurityGuardrailError,
  assertReadOnlyOrderEndpoint,
  buildReadOnlyQuoteUrl,
} from "../src/providers/jupiter.js";
import { formatBaseUnits } from "../src/schemas/jupiter.schema.js";
import {
  JUPITER_RFQ_V2_AMM_KEY,
  SPIKE02D_APPROVED_PAIRS,
  SPIKE02D_COMBINED_HARD_MAX_HTTP_ATTEMPTS,
  SPIKE02D_HARD_MAX_HTTP_ATTEMPTS_PER_ARM,
  SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT,
  SPIKE02D_PLANNED_REQUESTS_PER_ARM,
  Spike02DPairIdSchema,
  assertZeroReferenceReuse,
  computeExactTierStats,
  evaluateSpike02DBracket,
  identifySpike02DQuoteVenue,
  type Spike02DPairConfig,
  type Spike02DRawObservation,
} from "../src/schemas/spike02d.schema.js";
import {
  MIN_SEQUENTIAL_DELAY_MS,
  SequentialRateLimiter,
} from "../src/utils/rate-limit.js";

const PROJECT_ROOT = resolve(process.cwd());
const MAKER_A = "5g1mPDRy4h2v2Q1e2g3h4j5k6m7n8p9q1r2s3t4u5v6w";
const MAKER_B = "FkaLnX8y4h2v2Q1e2g3h4j5k6m7n8p9q1r2s3t4u5v6w";

function makeDeterministicUuid(counter: number): string {
  const hex = counter.toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
}

function makeFakeClock(startEpochMs = Date.parse("2026-12-06T00:00:00.000Z")) {
  let elapsedMs = 0;
  return {
    nowMs: () => elapsedMs,
    nowIso: () => new Date(startEpochMs + elapsedMs).toISOString(),
    sleep: async (ms: number) => {
      elapsedMs += ms;
    },
    advance: (ms: number) => {
      elapsedMs += ms;
    },
  };
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makePureMetisPayload(params: {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  feeBps?: number;
  withTenBpsRouteGap?: boolean;
}) {
  const outBig = BigInt(params.outAmount);
  const routeOut = params.withTenBpsRouteGap
    ? ((outBig * 10_000n) / 9_990n + 1n).toString()
    : params.outAmount;
  return {
    inputMint: params.inputMint,
    outputMint: params.outputMint,
    inAmount: params.inAmount,
    outAmount: params.outAmount,
    router: "metis",
    swapType: "aggregator",
    maker: null,
    feeBps: params.feeBps ?? 10,
    feeMint: params.outputMint,
    platformFee: { feeBps: params.feeBps ?? 10, feeMint: params.outputMint },
    otherAmountThreshold: params.outAmount,
    priceImpact: -0.1,
    inUsdValue: 10,
    outUsdValue: 9.99,
    transaction: null,
    routePlan: [
      {
        percent: 100,
        bps: 10_000,
        swapInfo: {
          ammKey: "9ZpFyuMaHjSbM8feuarrWf4VZN2gmLxtwEc3e471n1KN",
          label: "Raydium CLMM",
          inputMint: params.inputMint,
          outputMint: params.outputMint,
          inAmount: params.inAmount,
          outAmount: routeOut,
        },
      },
    ],
  };
}

function makeRfqPayload(params: {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  maker: string;
}) {
  return {
    inputMint: params.inputMint,
    outputMint: params.outputMint,
    inAmount: params.inAmount,
    outAmount: params.outAmount,
    router: "jupiterz",
    swapType: "rfq",
    maker: params.maker,
    feeBps: 10,
    feeMint: params.outputMint,
    platformFee: { feeBps: 10, feeMint: params.outputMint },
    otherAmountThreshold: params.outAmount,
    priceImpact: -0.15,
    inUsdValue: 10,
    outUsdValue: 9.985,
    transaction: null,
    routePlan: [
      {
        percent: 100,
        bps: 10_000,
        swapInfo: {
          ammKey: "2wT8Yq49kHgDzXuPxZSaeLaH1qbmGXtEyPy64bL7aD3c",
          label: "JupiterZ",
          inputMint: params.inputMint,
          outputMint: params.outputMint,
          inAmount: params.inAmount,
          outAmount: params.outAmount,
        },
      },
    ],
  };
}

function makeRawObs(overrides: Partial<Spike02DRawObservation> & {
  idNum: number;
  startIso: string;
  recvIso: string | null;
  pair?: Spike02DPairConfig;
}): Spike02DRawObservation {
  const pair = overrides.pair ?? SPIKE02D_APPROVED_PAIRS.ray_usdc;
  return {
    run_id: makeDeterministicUuid(999),
    pair_id: pair.pairId,
    sweep_index: overrides.sweep_index ?? 0,
    bracket_index: overrides.bracket_index ?? 0,
    sequence_index: overrides.sequence_index ?? 0,
    tier: overrides.tier ?? "intermediate",
    quote_role: overrides.quote_role ?? "ref_pre",
    attempt_count: overrides.attempt_count ?? 1,
    observation_id: makeDeterministicUuid(overrides.idNum),
    timestamp_utc: overrides.recvIso ?? overrides.startIso,
    request_started_at_utc: overrides.startIso,
    response_received_at_utc: overrides.recvIso,
    request_duration_ms: overrides.request_duration_ms ?? 300,
    cooldown_before_next_request_ms:
      overrides.cooldown_before_next_request_ms ?? null,
    input_mint: overrides.input_mint ?? pair.inputMint,
    output_mint: overrides.output_mint ?? pair.outputMint,
    input_amount_base_units:
      overrides.input_amount_base_units ?? pair.referenceAmountBaseUnits,
    output_amount_base_units:
      overrides.output_amount_base_units !== undefined
        ? overrides.output_amount_base_units
        : "10472000",
    router: overrides.router !== undefined ? overrides.router : "metis",
    fee_bps: overrides.fee_bps !== undefined ? overrides.fee_bps : 10,
    fee_mint:
      overrides.fee_mint !== undefined ? overrides.fee_mint : pair.outputMint,
    other_amount_threshold:
      overrides.other_amount_threshold !== undefined
        ? overrides.other_amount_threshold
        : "10472000",
    price_impact:
      overrides.price_impact !== undefined ? overrides.price_impact : "-0.1",
    route_plan:
      overrides.route_plan !== undefined
        ? overrides.route_plan
        : [
            {
              percent: 100,
              bps: 10_000,
              swapInfo: {
                ammKey: "9ZpFyuMaHjSbM8feuarrWf4VZN2gmLxtwEc3e471n1KN",
                label: "Raydium CLMM",
                inputMint: pair.inputMint,
                outputMint: pair.outputMint,
                inAmount:
                  overrides.input_amount_base_units ??
                  pair.referenceAmountBaseUnits,
                outAmount:
                  overrides.output_amount_base_units ?? "10472000",
              },
            },
          ],
    accounting_observations: overrides.accounting_observations ?? [],
    http_status: overrides.http_status !== undefined ? overrides.http_status : 200,
    provider_error:
      overrides.provider_error !== undefined ? overrides.provider_error : null,
    data_completeness: overrides.data_completeness ?? "complete",
    unknown_fields: overrides.unknown_fields ?? {
      swapType: "aggregator",
      maker: null,
      inUsdValue: 10.47,
      outUsdValue: 10.46,
    },
  };
}

describe("EXITIQ Technical Spike 02D — 10-Vector Deterministic Offline Validation Suite", () => {
  // VECTOR 1: Request-budget arithmetic & fail-closed ceiling (including retries)
  it("Vector 1: enforces atomic HTTP attempt budget across initial requests, retries, and combined arms", async () => {
    const parent = new AtomicHttpAttemptBudget(3);
    const child = new AtomicHttpAttemptBudget(2, parent);
    expect(child.consumeAttemptOrThrow()).toBe(1);
    expect(child.consumeAttemptOrThrow()).toBe(2);
    expect(parent.used).toBe(2);
    expect(() => child.consumeAttemptOrThrow()).toThrow(BudgetExceededError);
    expect(parent.used).toBe(2); // Failed consume must not mutate parent!

    // End-to-end arm retry ceiling test: 5-attempt cap with transient 503 retries must never exceed 5 fetches.
    const clock = makeFakeClock();
    let fetchCalls = 0;
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      fetchCalls += 1;
      clock.advance(200);
      if (fetchCalls % 2 === 1) {
        return makeJsonResponse({ error: "temporary outage" }, 503);
      }
      const u = new URL(String(url));
      const amt = u.searchParams.get("amount")!;
      return makeJsonResponse(
        makePureMetisPayload({
          inputMint: SPIKE02D_APPROVED_PAIRS.ray_usdc.inputMint,
          outputMint: SPIKE02D_APPROVED_PAIRS.ray_usdc.outputMint,
          inAmount: amt,
          outAmount: amt,
        }),
      );
    });

    let idSeq = 1;
    const res = await runSpike02DArm({
      pairId: "ray_usdc",
      sweepsPlanned: 2,
      hardMaxHttpAttempts: 5,
      maxRetries: 1,
      interSweepDelayMs: 0,
      fetchImpl: mockFetch,
      sleep: clock.sleep,
      nowMs: clock.nowMs,
      nowIso: clock.nowIso,
      generateId: () => makeDeterministicUuid(idSeq++),
    });

    expect(fetchCalls).toBe(5);
    expect(res.rawArtifact.total_http_attempts).toBe(5);
    expect(res.rawArtifact.abort_reason).toBe("hard_attempt_ceiling_reached");

    // Combined 2-arm 180-planned / 200-ceiling test.
    const clock2 = makeFakeClock();
    let combinedFetches = 0;
    const combinedMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async (url) => {
        combinedFetches += 1;
        clock2.advance(250);
        const u = new URL(String(url));
        const inMint = u.searchParams.get("inputMint")!;
        const outMint = u.searchParams.get("outputMint")!;
        const amt = u.searchParams.get("amount")!;
        return makeJsonResponse(
          makePureMetisPayload({
            inputMint: inMint,
            outputMint: outMint,
            inAmount: amt,
            outAmount: amt,
          }),
        );
      });

    let idSeq2 = 1000;
    const combined = await runSpike02DCombinedArms({
      arm1Options: {
        sweepsPlanned: 10,
        fetchImpl: combinedMock,
        sleep: clock2.sleep,
        nowMs: clock2.nowMs,
        nowIso: clock2.nowIso,
        generateId: () => makeDeterministicUuid(idSeq2++),
      },
      arm2PairId: "ray_usdc",
      arm2Options: {
        sweepsPlanned: 10,
        fetchImpl: combinedMock,
        sleep: clock2.sleep,
        nowMs: clock2.nowMs,
        nowIso: clock2.nowIso,
        generateId: () => makeDeterministicUuid(idSeq2++),
      },
    });

    expect(combinedFetches).toBe(180);
    expect(combined.combinedAttemptsUsed).toBe(180);
    expect(combined.combinedHardMaxHttpAttempts).toBe(
      SPIKE02D_COMBINED_HARD_MAX_HTTP_ATTEMPTS,
    );
    expect(combined.arm1.rawArtifact.observations).toHaveLength(90);
    expect(combined.arm2.rawArtifact.observations).toHaveLength(90);
    expect(combined.arm1.bracketsArtifact.brackets).toHaveLength(30);
    expect(combined.arm2.bracketsArtifact.brackets).toHaveLength(30);
  });

  // VECTOR 2: Independent bracket schedule & deterministic randomization
  it("Vector 2: builds deterministic unchained 10-sweep x 3-tier x 3-quote schedules", () => {
    const s1 = buildIndependentBracketSchedule({
      pair: SPIKE02D_APPROVED_PAIRS.jup_usdc,
      sweepsPlanned: 10,
    });
    const s2 = buildIndependentBracketSchedule({
      pair: SPIKE02D_APPROVED_PAIRS.jup_usdc,
      sweepsPlanned: 10,
    });
    expect(s1).toEqual(s2);
    expect(s1).toHaveLength(10);

    const totalSteps = s1.reduce((acc, s) => acc + s.steps.length, 0);
    expect(totalSteps).toBe(SPIKE02D_PLANNED_REQUESTS_PER_ARM);

    for (const sweep of s1) {
      expect(sweep.scheduledTiers).toHaveLength(3);
      expect(new Set(sweep.scheduledTiers).size).toBe(3);
      expect(sweep.steps.map((st) => st.quoteRole)).toEqual([
        "ref_pre",
        "target",
        "ref_post",
        "ref_pre",
        "target",
        "ref_post",
        "ref_pre",
        "target",
        "ref_post",
      ]);
    }
  });

  // VECTOR 3: Zero reference reuse across brackets
  it("Vector 3: enforces zero reference/observation reuse across all brackets and roles", () => {
    const pair = SPIKE02D_APPROVED_PAIRS.ray_usdc;
    const b1 = evaluateSpike02DBracket({
      runId: makeDeterministicUuid(1),
      pair,
      sweepIndex: 0,
      bracketIndex: 0,
      bracketId: makeDeterministicUuid(10),
      tier: "null_control",
      refPre: makeRawObs({
        idNum: 101,
        startIso: "2026-12-06T00:00:00.000Z",
        recvIso: "2026-12-06T00:00:00.300Z",
      }),
      target: makeRawObs({
        idNum: 102,
        startIso: "2026-12-06T00:00:03.000Z",
        recvIso: "2026-12-06T00:00:03.300Z",
        quote_role: "target",
      }),
      refPost: makeRawObs({
        idNum: 103,
        startIso: "2026-12-06T00:00:06.000Z",
        recvIso: "2026-12-06T00:00:06.300Z",
        quote_role: "ref_post",
      }),
    });

    // Deliberately reuse observation 103 as ref_pre of bracket 2 (chained style — MUST FAIL!).
    const b2Chained = evaluateSpike02DBracket({
      runId: makeDeterministicUuid(1),
      pair,
      sweepIndex: 0,
      bracketIndex: 1,
      bracketId: makeDeterministicUuid(11),
      tier: "intermediate",
      refPre: makeRawObs({
        idNum: 103,
        startIso: "2026-12-06T00:00:06.000Z",
        recvIso: "2026-12-06T00:00:06.300Z",
      }),
      target: makeRawObs({
        idNum: 104,
        startIso: "2026-12-06T00:00:09.000Z",
        recvIso: "2026-12-06T00:00:09.300Z",
        quote_role: "target",
      }),
      refPost: makeRawObs({
        idNum: 105,
        startIso: "2026-12-06T00:00:12.000Z",
        recvIso: "2026-12-06T00:00:12.300Z",
        quote_role: "ref_post",
      }),
    });

    expect(() => assertZeroReferenceReuse([b1])).not.toThrow();
    expect(() => assertZeroReferenceReuse([b1, b2Chained])).toThrow(
      /reuse violation/i,
    );
  });

  // VECTOR 4: Strict hybrid exclusion (target + ref + embedded RFQ leg + Spike 02B historical replay)
  it("Vector 4: quarantines hybrid targets (including exact Spike 02B Sweep 4 seq 3 replay) and embedded RFQ legs", () => {
    const jupPair = SPIKE02D_APPROVED_PAIRS.jup_usdc;

    // 4a. Replay the exact historical Spike 02B Sweep 4 seq 3 hybrid target payload!
    const raw2b = JSON.parse(
      readFileSync(resolve(PROJECT_ROOT, "data/spike02b_quotes.json"), "utf-8"),
    ) as { observations: Array<Record<string, unknown>> };
    const brackets2b = JSON.parse(
      readFileSync(resolve(PROJECT_ROOT, "data/spike02b_brackets.json"), "utf-8"),
    ) as { brackets: Array<Record<string, unknown>> };

    const s4Seq3 = raw2b.observations.find(
      (o) => o.sweep_index === 4 && o.sequence_index === 3,
    )!;
    const obsById = new Map(
      raw2b.observations.map((o) => [String(o.observation_id), o]),
    );
    const s4Bracket = brackets2b.brackets.find(
      (b) => b.target_observation_id === s4Seq3.observation_id,
    )!;

    const to02dObs = (
      o: Record<string, unknown>,
      role: "ref_pre" | "target" | "ref_post",
      idNum: number,
    ): Spike02DRawObservation => ({
      ...(o as unknown as Spike02DRawObservation),
      observation_id: makeDeterministicUuid(idNum),
      pair_id: "jup_usdc",
      bracket_index: 0,
      tier: "intermediate",
      quote_role: role,
    });

    const replayedHybridTarget = evaluateSpike02DBracket({
      runId: makeDeterministicUuid(40),
      pair: jupPair,
      sweepIndex: 4,
      bracketIndex: 0,
      bracketId: makeDeterministicUuid(41),
      tier: "intermediate",
      refPre: to02dObs(
        obsById.get(String(s4Bracket.ref_pre_observation_id))!,
        "ref_pre",
        401,
      ),
      target: to02dObs(s4Seq3, "target", 402),
      refPost: to02dObs(
        obsById.get(String(s4Bracket.ref_post_observation_id))!,
        "ref_post",
        403,
      ),
    });

    expect(replayedHybridTarget.target_route_type).toBe(
      "hybrid_aggregator_rfq",
    );
    expect(replayedHybridTarget.routing_class).toBe("hybrid_or_unidentifiable");
    expect(replayedHybridTarget.diagnostic_sub_class).toBe("hybrid_in_target");
    expect(replayedHybridTarget.output_population).toBe(
      "hybrid_or_unidentifiable",
    );
    expect(replayedHybridTarget.bracketed_sensitivity_bps).toBeNull();
    expect(
      replayedHybridTarget.diagnostic_target_switched_sensitivity_bps,
    ).toBeNull();

    // 4b. Defense-in-depth: `swapType: "aggregator"` sneaking in a `JupiterRfqV2` leg MUST be quarantined.
    const sneakyEmbeddedRfq = makeRawObs({
      idNum: 410,
      startIso: "2026-12-06T00:00:03.000Z",
      recvIso: "2026-12-06T00:00:03.300Z",
      unknown_fields: { swapType: "aggregator", maker: null },
      route_plan: [
        {
          percent: 100,
          bps: 10_000,
          swapInfo: {
            ammKey: JUPITER_RFQ_V2_AMM_KEY,
            label: "JupiterRfqV2",
            inputMint: SPIKE02D_APPROVED_PAIRS.ray_usdc.inputMint,
            outputMint: SPIKE02D_APPROVED_PAIRS.ray_usdc.outputMint,
            inAmount: "10000000",
            outAmount: "10472000",
          },
        },
      ],
    });
    expect(identifySpike02DQuoteVenue(sneakyEmbeddedRfq).routeType).toBe(
      "hybrid_aggregator_rfq",
    );

    // 4c. Historical 48-bracket Spike 02B retrofit check against strict 3-leg 6-way classifier.
    const counts: Record<string, number> = {};
    let idx = 5000;
    for (const b of brackets2b.brackets) {
      const ev = evaluateSpike02DBracket({
        runId: makeDeterministicUuid(42),
        pair: jupPair,
        sweepIndex: Number(b.sweep_index),
        bracketIndex: 0,
        bracketId: makeDeterministicUuid(idx++),
        tier: "intermediate",
        refPre: to02dObs(
          obsById.get(String(b.ref_pre_observation_id))!,
          "ref_pre",
          idx++,
        ),
        target: to02dObs(
          obsById.get(String(b.target_observation_id))!,
          "target",
          idx++,
        ),
        refPost: to02dObs(
          obsById.get(String(b.ref_post_observation_id))!,
          "ref_post",
          idx++,
        ),
      });
      counts[ev.routing_class] = (counts[ev.routing_class] ?? 0) + 1;
    }
    expect(counts).toEqual({
      same_router_non_rfq: 6,
      rfq_maker_stable: 3,
      rfq_maker_changed: 2,
      router_changed: 28,
      hybrid_or_unidentifiable: 9,
    });
  });

  // VECTOR 5: Maker stability & strict per-maker stratification
  it("Vector 5: classifies rfq_maker_stable vs rfq_maker_changed and never pools distinct makers", async () => {
    const pair = SPIKE02D_APPROVED_PAIRS.jup_usdc;
    const makeRfqObs = (
      idNum: number,
      sec: number,
      maker: string,
      inAmt: string,
      outAmt: string,
      role: "ref_pre" | "target" | "ref_post",
    ) =>
      makeRawObs({
        idNum,
        pair,
        quote_role: role,
        input_amount_base_units: inAmt,
        output_amount_base_units: outAmt,
        router: "jupiterz",
        startIso: `2026-12-06T00:00:0${sec}.000Z`,
        recvIso: `2026-12-06T00:00:0${sec}.300Z`,
        unknown_fields: { swapType: "rfq", maker },
      });

    // 5a. Same maker across all 3 legs -> strict rfq_maker_stable
    const stable = evaluateSpike02DBracket({
      runId: makeDeterministicUuid(5),
      pair,
      sweepIndex: 0,
      bracketIndex: 0,
      bracketId: makeDeterministicUuid(51),
      tier: "intermediate",
      refPre: makeRfqObs(501, 0, MAKER_A, "50000000", "9134000", "ref_pre"),
      target: makeRfqObs(
        502,
        3,
        MAKER_A,
        "50000000000",
        "9124866000",
        "target",
      ),
      refPost: makeRfqObs(503, 6, MAKER_A, "50000000", "9134000", "ref_post"),
    });
    expect(stable.routing_class).toBe("rfq_maker_stable");
    expect(stable.output_population).toBe("maker_stable_rfq");
    expect(stable.strict_maker_identity).toBe(MAKER_A);
    expect(stable.bracketed_sensitivity_bps).toBe("-10.00");

    // 5b. Target switches maker -> rfq_maker_changed (diagnostic only, NOT strict)
    const targetSwitched = evaluateSpike02DBracket({
      runId: makeDeterministicUuid(5),
      pair,
      sweepIndex: 0,
      bracketIndex: 1,
      bracketId: makeDeterministicUuid(52),
      tier: "intermediate",
      refPre: makeRfqObs(504, 0, MAKER_A, "50000000", "9134000", "ref_pre"),
      target: makeRfqObs(
        505,
        3,
        MAKER_B,
        "50000000000",
        "9124866000",
        "target",
      ),
      refPost: makeRfqObs(506, 6, MAKER_A, "50000000", "9134000", "ref_post"),
    });
    expect(targetSwitched.routing_class).toBe("rfq_maker_changed");
    expect(targetSwitched.diagnostic_sub_class).toBe(
      "ref_maker_stable__target_maker_changed",
    );
    expect(targetSwitched.output_population).toBe(
      "ref_stable_target_switched_diagnostic",
    );
    expect(targetSwitched.bracketed_sensitivity_bps).toBeNull();
    expect(targetSwitched.diagnostic_target_switched_sensitivity_bps).toBe(
      "-10.00",
    );

    // 5c. Reference switches maker -> rfq_maker_changed, ZERO interpolation
    const refSwitched = evaluateSpike02DBracket({
      runId: makeDeterministicUuid(5),
      pair,
      sweepIndex: 0,
      bracketIndex: 2,
      bracketId: makeDeterministicUuid(53),
      tier: "intermediate",
      refPre: makeRfqObs(507, 0, MAKER_A, "50000000", "9134000", "ref_pre"),
      target: makeRfqObs(
        508,
        3,
        MAKER_A,
        "50000000000",
        "9124866000",
        "target",
      ),
      refPost: makeRfqObs(509, 6, MAKER_B, "50000000", "9134000", "ref_post"),
    });
    expect(refSwitched.routing_class).toBe("rfq_maker_changed");
    expect(refSwitched.diagnostic_sub_class).toBe("ref_maker_changed");
    expect(refSwitched.bracketed_sensitivity_bps).toBeNull();
    expect(refSwitched.diagnostic_target_switched_sensitivity_bps).toBeNull();

    // 5d. End-to-end 2-sweep run where sweep 0 uses MAKER_A and sweep 1 uses MAKER_B:
    //     summary_maker_stable_rfq_by_maker MUST keep makers strictly unpooled.
    const clock = makeFakeClock();
    let callIdx = 0;
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      const currentCall = callIdx++;
      clock.advance(200);
      const u = new URL(String(url));
      const amt = u.searchParams.get("amount")!;
      const maker = currentCall < 9 ? MAKER_A : MAKER_B;
      return makeJsonResponse(
        makeRfqPayload({
          inputMint: pair.inputMint,
          outputMint: pair.outputMint,
          inAmount: amt,
          outAmount: amt,
          maker,
        }),
      );
    });

    let idGen = 600;
    const arm = await runSpike02DArm({
      pairId: "jup_usdc",
      sweepsPlanned: 2,
      interSweepDelayMs: 0,
      fetchImpl: mockFetch,
      sleep: clock.sleep,
      nowMs: clock.nowMs,
      nowIso: clock.nowIso,
      generateId: () => makeDeterministicUuid(idGen++),
    });

    const makersInSummary = new Set(
      arm.bracketsArtifact.summary_maker_stable_rfq_by_maker.map(
        (s) => s.maker_identity,
      ),
    );
    expect(makersInSummary).toEqual(new Set([MAKER_A, MAKER_B]));
    for (const row of arm.bracketsArtifact.summary_maker_stable_rfq_by_maker) {
      expect(row.valid_count).toBe(1); // 1 per maker per tier, NEVER pooled to 2!
    }
  });

  // VECTOR 6: Router stability (same_router_non_rfq vs router_changed)
  it("Vector 6: separates same_router_non_rfq from router_changed (both ref-switched and target-switched)", () => {
    const pair = SPIKE02D_APPROVED_PAIRS.ray_usdc;

    const matched = evaluateSpike02DBracket({
      runId: makeDeterministicUuid(6),
      pair,
      sweepIndex: 0,
      bracketIndex: 0,
      bracketId: makeDeterministicUuid(61),
      tier: "large",
      refPre: makeRawObs({
        idNum: 601,
        startIso: "2026-12-06T00:00:00.000Z",
        recvIso: "2026-12-06T00:00:00.300Z",
        input_amount_base_units: "10000000",
        output_amount_base_units: "10472000",
      }),
      target: makeRawObs({
        idNum: 602,
        startIso: "2026-12-06T00:00:03.000Z",
        recvIso: "2026-12-06T00:00:03.300Z",
        quote_role: "target",
        input_amount_base_units: "50000000000",
        output_amount_base_units: "52202920000", // -30.00 bps vs 52360000000
      }),
      refPost: makeRawObs({
        idNum: 603,
        startIso: "2026-12-06T00:00:06.000Z",
        recvIso: "2026-12-06T00:00:06.300Z",
        quote_role: "ref_post",
        input_amount_base_units: "10000000",
        output_amount_base_units: "10472000",
      }),
    });
    expect(matched.routing_class).toBe("same_router_non_rfq");
    expect(matched.output_population).toBe("matched_non_rfq");
    expect(matched.bracketed_sensitivity_bps).toBe("-30.00");

    // Target switches metis -> jupiterz (ref-stable diagnostic only!)
    const targetRouterSwitched = evaluateSpike02DBracket({
      runId: makeDeterministicUuid(6),
      pair,
      sweepIndex: 0,
      bracketIndex: 1,
      bracketId: makeDeterministicUuid(62),
      tier: "large",
      refPre: makeRawObs({
        idNum: 604,
        startIso: "2026-12-06T00:00:00.000Z",
        recvIso: "2026-12-06T00:00:00.300Z",
      }),
      target: makeRawObs({
        idNum: 605,
        startIso: "2026-12-06T00:00:03.000Z",
        recvIso: "2026-12-06T00:00:03.300Z",
        quote_role: "target",
        router: "jupiterz",
        input_amount_base_units: "50000000000",
        output_amount_base_units: "52202920000",
        unknown_fields: { swapType: "rfq", maker: MAKER_B },
      }),
      refPost: makeRawObs({
        idNum: 606,
        startIso: "2026-12-06T00:00:06.000Z",
        recvIso: "2026-12-06T00:00:06.300Z",
        quote_role: "ref_post",
      }),
    });
    expect(targetRouterSwitched.routing_class).toBe("router_changed");
    expect(targetRouterSwitched.output_population).toBe(
      "ref_stable_target_switched_diagnostic",
    );
    expect(targetRouterSwitched.bracketed_sensitivity_bps).toBeNull();
    expect(
      targetRouterSwitched.diagnostic_target_switched_sensitivity_bps,
    ).toBe("-30.00");

    // Reference switches metis -> okx (zero interpolation!)
    const refRouterSwitched = evaluateSpike02DBracket({
      runId: makeDeterministicUuid(6),
      pair,
      sweepIndex: 0,
      bracketIndex: 2,
      bracketId: makeDeterministicUuid(63),
      tier: "large",
      refPre: makeRawObs({
        idNum: 607,
        startIso: "2026-12-06T00:00:00.000Z",
        recvIso: "2026-12-06T00:00:00.300Z",
      }),
      target: makeRawObs({
        idNum: 608,
        startIso: "2026-12-06T00:00:03.000Z",
        recvIso: "2026-12-06T00:00:03.300Z",
        quote_role: "target",
      }),
      refPost: makeRawObs({
        idNum: 609,
        startIso: "2026-12-06T00:00:06.000Z",
        recvIso: "2026-12-06T00:00:06.300Z",
        quote_role: "ref_post",
        router: "okx",
      }),
    });
    expect(refRouterSwitched.routing_class).toBe("router_changed");
    expect(refRouterSwitched.diagnostic_sub_class).toBe("ref_router_changed");
    expect(refRouterSwitched.bracketed_sensitivity_bps).toBeNull();
    expect(
      refRouterSwitched.diagnostic_target_switched_sensitivity_bps,
    ).toBeNull();
  });

  // VECTOR 7: Incomplete, non-monotonic, degraded_span, and high_drift gates
  it("Vector 7: rejects incomplete, non-monotonic, >12000ms span, and >25bps drift brackets without interpolation", () => {
    const pair = SPIKE02D_APPROVED_PAIRS.ray_usdc;

    // 7a. HTTP 500 target
    const incomplete = evaluateSpike02DBracket({
      runId: makeDeterministicUuid(7),
      pair,
      sweepIndex: 0,
      bracketIndex: 0,
      bracketId: makeDeterministicUuid(71),
      tier: "intermediate",
      refPre: makeRawObs({
        idNum: 701,
        startIso: "2026-12-06T00:00:00.000Z",
        recvIso: "2026-12-06T00:00:00.300Z",
      }),
      target: makeRawObs({
        idNum: 702,
        startIso: "2026-12-06T00:00:03.000Z",
        recvIso: null,
        http_status: 500,
        output_amount_base_units: null,
        router: null,
        data_completeness: "error",
      }),
      refPost: makeRawObs({
        idNum: 703,
        startIso: "2026-12-06T00:00:06.000Z",
        recvIso: "2026-12-06T00:00:06.300Z",
      }),
    });
    expect(incomplete.routing_class).toBe("unknown_or_incomplete");
    expect(incomplete.diagnostic_sub_class).toBe("incomplete_quote");
    expect(incomplete.bracketed_sensitivity_bps).toBeNull();

    // 7b. Span 12,001 ms -> degraded_span
    const degradedSpan = evaluateSpike02DBracket({
      runId: makeDeterministicUuid(7),
      pair,
      sweepIndex: 0,
      bracketIndex: 1,
      bracketId: makeDeterministicUuid(72),
      tier: "intermediate",
      refPre: makeRawObs({
        idNum: 704,
        startIso: "2026-12-06T00:00:00.000Z",
        recvIso: "2026-12-06T00:00:00.000Z",
      }),
      target: makeRawObs({
        idNum: 705,
        startIso: "2026-12-06T00:00:06.000Z",
        recvIso: "2026-12-06T00:00:06.000Z",
      }),
      refPost: makeRawObs({
        idNum: 706,
        startIso: "2026-12-06T00:00:12.001Z",
        recvIso: "2026-12-06T00:00:12.001Z",
      }),
    });
    expect(degradedSpan.routing_class).toBe("unknown_or_incomplete");
    expect(degradedSpan.diagnostic_sub_class).toBe("degraded_span");
    expect(degradedSpan.bracketed_sensitivity_bps).toBeNull();

    // 7c. Drift +25.01 bps -> high_drift
    const highDrift = evaluateSpike02DBracket({
      runId: makeDeterministicUuid(7),
      pair,
      sweepIndex: 0,
      bracketIndex: 2,
      bracketId: makeDeterministicUuid(73),
      tier: "intermediate",
      refPre: makeRawObs({
        idNum: 707,
        startIso: "2026-12-06T00:00:00.000Z",
        recvIso: "2026-12-06T00:00:00.200Z",
        output_amount_base_units: "10000000",
      }),
      target: makeRawObs({
        idNum: 708,
        startIso: "2026-12-06T00:00:03.000Z",
        recvIso: "2026-12-06T00:00:03.200Z",
        output_amount_base_units: "10012500",
      }),
      refPost: makeRawObs({
        idNum: 709,
        startIso: "2026-12-06T00:00:06.000Z",
        recvIso: "2026-12-06T00:00:06.200Z",
        output_amount_base_units: "10025010", // +25.01 bps
      }),
    });
    expect(highDrift.routing_class).toBe("unknown_or_incomplete");
    expect(highDrift.diagnostic_sub_class).toBe("high_drift");
    expect(highDrift.bracketed_sensitivity_bps).toBeNull();
  });

  // VECTOR 8: Exact BigInt conversion (6->6 and 9->6 JitoSOL), MAD, LOSO, and neutral accounting
  it("Vector 8: verifies exact BigInt 6->6 and 9->6 conversions, half-away-from-zero MAD/LOSO, and neutral Metis accounting", async () => {
    expect(formatBaseUnits("50000000", 6, true)).toBe("50");
    expect(formatBaseUnits("50000000000", 6, true)).toBe("50000");
    expect(formatBaseUnits("250000000000", 6, true)).toBe("250000");
    expect(formatBaseUnits("10000000", 6, true)).toBe("10");
    expect(formatBaseUnits("10000000000", 6, true)).toBe("10000");
    expect(formatBaseUnits("50000000000", 6, true)).toBe("50000");
    expect(formatBaseUnits("150000000", 9, true)).toBe("0.15");
    expect(formatBaseUnits("150000000000", 9, true)).toBe("150");
    expect(formatBaseUnits("700000000000", 9, true)).toBe("700");

    // 9 -> 6 decimal implied rate check on backup JitoSOL -> USDC
    const jitoPair = SPIKE02D_APPROVED_PAIRS.jitosol_usdc;
    const jitoBracket = evaluateSpike02DBracket({
      runId: makeDeterministicUuid(8),
      pair: jitoPair,
      sweepIndex: 0,
      bracketIndex: 0,
      bracketId: makeDeterministicUuid(81),
      tier: "intermediate",
      refPre: makeRawObs({
        idNum: 801,
        pair: jitoPair,
        input_amount_base_units: "150000000", // 0.15 JitoSOL
        output_amount_base_units: "10657500", // 10.6575 USDC -> 71.05 USDC/JitoSOL
        startIso: "2026-12-06T00:00:00.000Z",
        recvIso: "2026-12-06T00:00:00.200Z",
      }),
      target: makeRawObs({
        idNum: 802,
        pair: jitoPair,
        quote_role: "target",
        input_amount_base_units: "150000000000", // 150 JitoSOL
        output_amount_base_units: "10646842500", // -10.00 bps
        startIso: "2026-12-06T00:00:03.000Z",
        recvIso: "2026-12-06T00:00:03.200Z",
      }),
      refPost: makeRawObs({
        idNum: 803,
        pair: jitoPair,
        quote_role: "ref_post",
        input_amount_base_units: "150000000",
        output_amount_base_units: "10657500",
        startIso: "2026-12-06T00:00:06.000Z",
        recvIso: "2026-12-06T00:00:06.200Z",
      }),
    });
    expect(jitoBracket.ref_pre_rate).toBe("71.050000");
    expect(jitoBracket.bracketed_sensitivity_bps).toBe("-10.00");

    // Exact BigInt MAD & LOSO verification (using Spike 02B 50 JUP values: -2.49, -2.48, -0.59, +1.27)
    const stats = computeExactTierStats({
      tier: "null_control",
      targetSizeBaseUnits: "50000000",
      targetSizeHuman: "50",
      makerIdentity: "NOT_APPLICABLE",
      entries: [
        { sweepIndex: 0, sensitivityBps: "1.27" },
        { sweepIndex: 4, sensitivityBps: "-0.59" },
        { sweepIndex: 5, sensitivityBps: "-2.49" },
        { sweepIndex: 7, sensitivityBps: "-2.48" },
      ],
    });
    expect(stats.median_bps).toBe("-1.54"); // Exact half-away-from-zero of -1.535
    expect(stats.iqr_bps).toBe("2.35");
    expect(stats.mad_bps).toBe("0.95");
    expect(stats.loso_median_min_bps).toBe("-2.48");
    expect(stats.loso_median_max_bps).toBe("-0.59");

    // Neutral Metis 10 bps accounting preservation check
    const clock = makeFakeClock();
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      clock.advance(200);
      const u = new URL(String(url));
      const amt = u.searchParams.get("amount")!;
      return makeJsonResponse(
        makePureMetisPayload({
          inputMint: SPIKE02D_APPROVED_PAIRS.ray_usdc.inputMint,
          outputMint: SPIKE02D_APPROVED_PAIRS.ray_usdc.outputMint,
          inAmount: amt,
          outAmount: amt,
          withTenBpsRouteGap: true,
        }),
      );
    });
    let idGen = 850;
    const arm = await runSpike02DArm({
      pairId: "ray_usdc",
      sweepsPlanned: 1,
      interSweepDelayMs: 0,
      fetchImpl: mockFetch,
      sleep: clock.sleep,
      nowMs: clock.nowMs,
      nowIso: clock.nowIso,
      generateId: () => makeDeterministicUuid(idGen++),
    });
    expect(arm.rawArtifact.accounting_note).toBe(
      SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT,
    );
    expect(arm.bracketsArtifact.accounting_note).toBe(
      SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT,
    );
    expect(arm.rawArtifact.observations[0]!.accounting_observations).toHaveLength(
      1,
    );
    // Top-level outAmount is NEVER mutated!
    expect(arm.rawArtifact.observations[0]!.output_amount_base_units).toBe(
      arm.rawArtifact.observations[0]!.input_amount_base_units,
    );
    expect(
      serializeSpike02DRawObservationsToCsv(arm.rawArtifact.observations),
    ).toContain("route_plan_output_mismatch");
    expect(
      serializeSpike02DBracketsToCsv(arm.bracketsArtifact.brackets),
    ).toContain("same_router_non_rfq");
  });

  // VECTOR 9: Fake-clock >= 2500 ms cooldown & all abort conditions
  it("Vector 9: enforces >= 2500 ms monotonic cooldown and deterministic abort triggers (401, unexpected transaction, early-stop)", async () => {
    // 9a. Cooldown check on clean 2-sweep run
    const clock = makeFakeClock();
    const mockOk = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      clock.advance(300);
      const u = new URL(String(url));
      const amt = u.searchParams.get("amount")!;
      return makeJsonResponse(
        makePureMetisPayload({
          inputMint: SPIKE02D_APPROVED_PAIRS.ray_usdc.inputMint,
          outputMint: SPIKE02D_APPROVED_PAIRS.ray_usdc.outputMint,
          inAmount: amt,
          outAmount: amt,
        }),
      );
    });
    let idGen = 900;
    const cleanRun = await runSpike02DArm({
      pairId: "ray_usdc",
      sweepsPlanned: 2,
      interSweepDelayMs: 180_000,
      fetchImpl: mockOk,
      sleep: clock.sleep,
      nowMs: clock.nowMs,
      nowIso: clock.nowIso,
      generateId: () => makeDeterministicUuid(idGen++),
    });
    expect(cleanRun.rawArtifact.observations).toHaveLength(18);
    for (let i = 0; i < cleanRun.rawArtifact.observations.length - 1; i++) {
      expect(
        cleanRun.rawArtifact.observations[i]!.cooldown_before_next_request_ms,
      ).toBeGreaterThanOrEqual(MIN_SEQUENTIAL_DELAY_MS);
    }

    // 9b. Immediate abort on HTTP 401
    const clock401 = makeFakeClock();
    const mock401 = vi.fn<typeof fetch>().mockResolvedValue(
      makeJsonResponse({ error: "unauthorized" }, 401),
    );
    const res401 = await runSpike02DArm({
      pairId: "jup_usdc",
      sweepsPlanned: 2,
      fetchImpl: mock401,
      sleep: clock401.sleep,
      nowMs: clock401.nowMs,
      nowIso: clock401.nowIso,
      generateId: () => makeDeterministicUuid(idGen++),
    });
    expect(mock401).toHaveBeenCalledTimes(1);
    expect(res401.rawArtifact.abort_reason).toBe("auth_error_401_or_403");

    // 9c. Immediate abort on non-empty `transaction` payload
    const clockTx = makeFakeClock();
    const mockTx = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      const u = new URL(String(url));
      const amt = u.searchParams.get("amount")!;
      return makeJsonResponse({
        ...makePureMetisPayload({
          inputMint: SPIKE02D_APPROVED_PAIRS.jup_usdc.inputMint,
          outputMint: SPIKE02D_APPROVED_PAIRS.jup_usdc.outputMint,
          inAmount: amt,
          outAmount: amt,
        }),
        transaction: "AQAAAA_FORBIDDEN_TX_PAYLOAD",
      });
    });
    const resTx = await runSpike02DArm({
      pairId: "jup_usdc",
      sweepsPlanned: 2,
      fetchImpl: mockTx,
      sleep: clockTx.sleep,
      nowMs: clockTx.nowMs,
      nowIso: clockTx.nowIso,
      generateId: () => makeDeterministicUuid(idGen++),
    });
    expect(mockTx).toHaveBeenCalledTimes(1);
    expect(resTx.rawArtifact.abort_reason).toBe("schema_or_security_anomaly");

    // 9d. Early-stop after 5 sweeps when > 80% brackets are hybrid_or_unidentifiable
    const clockHybrid = makeFakeClock();
    const mockHybrid = vi
      .fn<typeof fetch>()
      .mockImplementation(async (url) => {
        clockHybrid.advance(200);
        const u = new URL(String(url));
        const amt = u.searchParams.get("amount")!;
        return makeJsonResponse({
          ...makePureMetisPayload({
            inputMint: SPIKE02D_APPROVED_PAIRS.jup_usdc.inputMint,
            outputMint: SPIKE02D_APPROVED_PAIRS.jup_usdc.outputMint,
            inAmount: amt,
            outAmount: amt,
          }),
          swapType: "aggregator+rfq",
        });
      });
    const resHybrid = await runSpike02DArm({
      pairId: "jup_usdc",
      sweepsPlanned: 10,
      interSweepDelayMs: 0,
      fetchImpl: mockHybrid,
      sleep: clockHybrid.sleep,
      nowMs: clockHybrid.nowMs,
      nowIso: clockHybrid.nowIso,
      generateId: () => makeDeterministicUuid(idGen++),
    });
    expect(resHybrid.rawArtifact.sweeps_completed).toBe(5);
    expect(resHybrid.rawArtifact.total_http_attempts).toBe(45);
    expect(resHybrid.rawArtifact.abort_reason).toBe(
      "early_stop_unusable_quality",
    );
  });

  // VECTOR 10: Zero live-execution path invoked & fail-closed security guardrails
  it("Vector 10: blocks live execution by default, enforces hostname/path allowlist, rejects ORCA, and protects historical files", async () => {
    // 10a. Fail-closed live execution guard when fetchImpl is omitted or CLI auth flag missing
    await expect(
      runSpike02DArm({ pairId: "jup_usdc" }),
    ).rejects.toThrow(SecurityGuardrailError);
    expect(() => assertExplicitLiveAuthFlag([])).toThrow(
      SecurityGuardrailError,
    );
    expect(() =>
      assertExplicitLiveAuthFlag([SPIKE02D_LIVE_AUTH_FLAG]),
    ).not.toThrow();

    // 10b. Destination hostname & path allowlist (Gap 1)
    expect(() =>
      assertReadOnlyOrderEndpoint("https://evil.example.com/swap/v2/order"),
    ).toThrow(SecurityGuardrailError);
    expect(() =>
      assertReadOnlyOrderEndpoint("https://api.jup.ag/swap/v2/build"),
    ).toThrow(SecurityGuardrailError);
    expect(() =>
      assertReadOnlyOrderEndpoint("https://api.jup.ag/swap/v2/submit"),
    ).toThrow(SecurityGuardrailError);
    expect(() =>
      assertReadOnlyOrderEndpoint("https://api.jup.ag/swap/v2/execute"),
    ).toThrow(SecurityGuardrailError);
    expect(() =>
      assertReadOnlyOrderEndpoint("https://api.jup.ag/swap/v2/order"),
    ).not.toThrow();
    expect(() =>
      assertReadOnlyOrderEndpoint("https://lite-api.jup.ag/swap/v2/order"),
    ).not.toThrow();

    // 10c. `taker` still rejected
    expect(() =>
      buildReadOnlyQuoteUrl(JUPITER_SWAP_V2_ORDER_ENDPOINT, {
        inputMint: SPIKE02D_APPROVED_PAIRS.ray_usdc.inputMint,
        outputMint: SPIKE02D_APPROVED_PAIRS.ray_usdc.outputMint,
        amount: "10000000",
        // @ts-expect-error runtime guard check
        taker: "11111111111111111111111111111111",
      }),
    ).toThrow(SecurityGuardrailError);

    // 10d. ORCA rejected by pair schema
    expect(Spike02DPairIdSchema.safeParse("orca_usdc").success).toBe(false);

    // 10e. Protected historical files & spike02d_ prefix enforcement (Gap 7)
    for (const forbidden of [
      "data/quotes.json",
      "data/spike02a_quotes.json",
      "data/spike02b_quotes.json",
      "data/spike02b_brackets.json",
      "reports/TECHNICAL_SPIKE_02C_INVESTIGATION.md",
      "reports/EXITIQ_MVP_V0_1_EVIDENCE_SPEC.md",
      "data/arbitrary_output.json",
    ]) {
      expect(() => assertIsolatedSpike02DOutputPath(forbidden)).toThrow(
        SecurityGuardrailError,
      );
    }
    expect(() =>
      assertIsolatedSpike02DOutputPath("data/spike02d_ray_quotes.json"),
    ).not.toThrow();

    // 10f. Source-code static security audit on Spike 02D modules
    for (const relPath of [
      "src/schemas/spike02d.schema.ts",
      "src/experiments/spike02d-sensitivity.ts",
    ]) {
      const content = readFileSync(resolve(PROJECT_ROOT, relPath), "utf-8");
      expect(content).not.toContain("JUPITER_API_KEY");
      expect(content).not.toContain("PYTH_API_KEY");
      expect(content).not.toContain("hermes.pyth.network");
      expect(content).not.toContain("/execute");
      expect(content).not.toContain("/build");
      expect(content).not.toContain("/submit");
      expect(content).not.toContain("sendTransaction");
      expect(content).not.toContain("signTransaction");
      expect(content).not.toContain("excludeRouters");
      expect(content).not.toContain("onlyDirectRoutes");
    }

    // 10g. Verify client honors hard attempt budget on direct usage
    const budget = new AtomicHttpAttemptBudget(1);
    const clock = makeFakeClock();
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(
      makeJsonResponse({ error: "retryable" }, 503),
    );
    const client = new JupiterQuoteClient({
      fetchImpl: fetchSpy,
      maxRetries: 2,
      attemptBudget: budget,
      rateLimiter: new SequentialRateLimiter({
        now: clock.nowMs,
        sleep: clock.sleep,
      }),
      nowMs: clock.nowMs,
      nowIso: clock.nowIso,
    });
    const res = await client.getReadOnlyQuoteWithTiming({
      inputMint: SPIKE02D_APPROVED_PAIRS.ray_usdc.inputMint,
      outputMint: SPIKE02D_APPROVED_PAIRS.ray_usdc.outputMint,
      amount: "10000000",
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1); // Budget stopped retries at 1!
    expect(res.attemptCount).toBe(1);
    expect(budget.used).toBe(1);
  });
});
