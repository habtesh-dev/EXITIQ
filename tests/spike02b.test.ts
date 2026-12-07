import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  SPIKE02B_BRACKETS_CSV_COLUMNS,
  SPIKE02B_RAW_CSV_COLUMNS,
  assertIsolatedSpike02BOutputPath,
  runSpike02BExperiment,
  serializeSpike02BBracketsToCsv,
  serializeSpike02BRawObservationsToCsv,
} from "../src/experiments/spike02b-sensitivity.js";
import { SecurityGuardrailError } from "../src/providers/jupiter.js";
import { computeImpliedRate } from "../src/schemas/jupiter.schema.js";
import {
  SPIKE02B_DEFAULT_MAX_BRACKET_SPAN_MS,
  SPIKE02B_HARD_MAX_HTTP_ATTEMPTS,
  SPIKE02B_INTER_SWEEP_DELAY_MS,
  SPIKE02B_JUP_DECIMALS,
  SPIKE02B_JUP_MINT,
  SPIKE02B_PLANNED_REQUESTS,
  SPIKE02B_REFERENCE_AMOUNT_BASE_UNITS,
  SPIKE02B_SWEEP_COUNT,
  SPIKE02B_TARGET_LADDER_BASE_UNITS,
  SPIKE02B_USDC_DECIMALS,
  SPIKE02B_USDC_MINT,
  evaluateSpike02BBracket,
  identifyQuoteVenue,
  type Spike02BRawObservation,
} from "../src/schemas/spike02b.schema.js";

const MAKER_A = "5g1mPDQMYUc7ic4DwaSGHkvgdykbFZsjiswR8eKfdn8E";
const MAKER_B = "Grr9WnZdcetQywtFXog81UhqmnJyvFhb4AT3ipw44mZP";
const SOL_MINT = "So11111111111111111111111111111111111111112";

function createFakeClock(startEpochMs = Date.parse("2026-12-05T18:00:00.000Z")) {
  let currentMs = startEpochMs;
  const sleepCalls: number[] = [];

  return {
    nowMs: () => currentMs,
    nowIso: () => new Date(currentMs).toISOString(),
    advance: (ms: number) => {
      currentMs += ms;
    },
    sleep: async (ms: number) => {
      sleepCalls.push(ms);
      currentMs += ms;
    },
    sleepCalls,
  };
}

function makeJupQuoteResponse(params: {
  inAmount: string;
  outAmount: string;
  router?: string;
  swapType?: string | null;
  maker?: string | null;
  feeBps?: number;
  feeMint?: string;
  priceImpact?: number;
  routePlan?: unknown[] | null;
  routePlanOutAmount?: string;
  inUsdValue?: number;
  outUsdValue?: number;
  status?: number;
}): Response {
  const router = params.router ?? "jupiterz";
  const swapType =
    params.swapType === undefined
      ? router === "metis"
        ? "aggregator"
        : "rfq"
      : params.swapType;
  const maker =
    params.maker === undefined
      ? router === "jupiterz"
        ? MAKER_A
        : null
      : params.maker;

  const routePlan =
    params.routePlan !== undefined
      ? params.routePlan
      : [
          {
            swapInfo: {
              ammKey:
                router === "metis"
                  ? "7DyH4hFA9KY2Uf3ZC2fUGP9ATsLqAEq3pUpyJPA2Mjft"
                  : MAKER_A,
              label: router === "metis" ? "ZeroFi" : "JupiterZ",
              inputMint: SPIKE02B_JUP_MINT,
              outputMint: SPIKE02B_USDC_MINT,
              inAmount: params.inAmount,
              outAmount: params.routePlanOutAmount ?? params.outAmount,
            },
            percent: 100,
            bps: 10_000,
          },
        ];

  const body: Record<string, unknown> = {
    inputMint: SPIKE02B_JUP_MINT,
    outputMint: SPIKE02B_USDC_MINT,
    inAmount: params.inAmount,
    outAmount: params.outAmount,
    router,
    feeBps: params.feeBps ?? 10,
    feeMint: params.feeMint ?? SPIKE02B_USDC_MINT,
    otherAmountThreshold: params.outAmount,
    priceImpact: params.priceImpact ?? -0.05,
    platformFee: {
      feeBps: params.feeBps ?? 10,
      feeMint: params.feeMint ?? SPIKE02B_USDC_MINT,
    },
    routePlan,
    transaction: null,
    taker: null,
  };

  if (swapType !== null) {
    body.swapType = swapType;
  }
  if (maker !== null) {
    body.maker = maker;
  }
  if (params.inUsdValue !== undefined) {
    body.inUsdValue = params.inUsdValue;
  }
  if (params.outUsdValue !== undefined) {
    body.outUsdValue = params.outUsdValue;
  }

  return new Response(JSON.stringify(body), {
    status: params.status ?? 200,
    headers: { "content-type": "application/json" },
  });
}

function makeRawObs(overrides: {
  id: string;
  role: "ref_open" | "ref_shared" | "ref_close" | "target";
  seq: number;
  amount: string;
  outAmount: string | null;
  startEpochMs: number;
  recvEpochMs: number | null;
  router?: string | null;
  unknownFields?: Record<string, unknown>;
  routePlan?: Spike02BRawObservation["route_plan"];
  httpStatus?: number | null;
  completeness?: Spike02BRawObservation["data_completeness"];
}): Spike02BRawObservation {
  return {
    run_id: "11111111-1111-4111-8111-111111111111",
    sweep_index: 0,
    sequence_index: overrides.seq,
    quote_role: overrides.role,
    attempt_count: 1,
    observation_id: overrides.id,
    timestamp_utc: new Date(
      overrides.recvEpochMs ?? overrides.startEpochMs,
    ).toISOString(),
    request_started_at_utc: new Date(overrides.startEpochMs).toISOString(),
    response_received_at_utc:
      overrides.recvEpochMs !== null
        ? new Date(overrides.recvEpochMs).toISOString()
        : null,
    request_duration_ms:
      overrides.recvEpochMs !== null
        ? overrides.recvEpochMs - overrides.startEpochMs
        : 100,
    cooldown_before_next_request_ms: null,
    input_mint: SPIKE02B_JUP_MINT,
    output_mint: SPIKE02B_USDC_MINT,
    input_amount_base_units: overrides.amount,
    output_amount_base_units: overrides.outAmount,
    router: overrides.router === undefined ? "jupiterz" : overrides.router,
    fee_bps: 10,
    fee_mint: SPIKE02B_USDC_MINT,
    other_amount_threshold: overrides.outAmount,
    price_impact: "-0.05",
    route_plan:
      overrides.routePlan !== undefined
        ? overrides.routePlan
        : [
            {
              swapInfo: {
                label: overrides.router === "metis" ? "ZeroFi" : "JupiterZ",
                inputMint: SPIKE02B_JUP_MINT,
                outputMint: SPIKE02B_USDC_MINT,
                inAmount: overrides.amount,
                outAmount: overrides.outAmount ?? "0",
              },
              percent: 100,
              bps: 10_000,
            },
          ],
    accounting_observations: [],
    http_status: overrides.httpStatus === undefined ? 200 : overrides.httpStatus,
    provider_error: null,
    data_completeness: overrides.completeness ?? "complete",
    unknown_fields: overrides.unknownFields ?? {
      swapType: overrides.router === "metis" ? "aggregator" : "rfq",
      ...(overrides.router === "metis" ? {} : { maker: MAKER_A }),
    },
  };
}

describe("EXITIQ Technical Spike 02B — 6-Decimal JUP BigInt Math & Approved 8-Sweep / 104-Request Budget", () => {
  it("computes exact 6-decimal JUP->USDC rate and replays observed 10 bps live probe accounting", async () => {
    // Exact live probe observed on 2026-12-05T17:33:27Z: 10 JUP -> 1.855698 USDC (rate 0.185570)
    expect(
      computeImpliedRate({
        inputAmountBaseUnits: "10000000",
        outputAmountBaseUnits: "1855698",
        inputDecimals: SPIKE02B_JUP_DECIMALS,
        outputDecimals: SPIKE02B_USDC_DECIMALS,
        precision: 6,
      }),
    ).toBe("0.185570");

    const clock = createFakeClock();
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      clock.advance(200);
      const amount = new URL(String(input)).searchParams.get("amount")!;
      // Base rate 0.185570 USDC/JUP (6 dec -> 6 dec): out = amount * 185570 / 1000000.
      const out = (BigInt(amount) * 185_570n) / 1_000_000n;
      // Simulate 2-hop Metis Whirlpool (JUP->SOL) -> ZeroFi (SOL->USDC) with exact 10 bps terminal delta.
      const grossTerminal = (out * 10_000n) / 9_990n;
      return makeJupQuoteResponse({
        inAmount: amount,
        outAmount: out.toString(),
        router: "metis",
        swapType: "aggregator",
        maker: null,
        feeBps: 10,
        feeMint: SPIKE02B_USDC_MINT,
        priceImpact: 0.08156857734803871,
        routePlan: [
          {
            swapInfo: {
              label: "Whirlpool",
              inputMint: SPIKE02B_JUP_MINT,
              outputMint: SOL_MINT,
              inAmount: amount,
              outAmount: "32782709",
            },
            percent: 100,
          },
          {
            swapInfo: {
              label: "ZeroFi",
              inputMint: SOL_MINT,
              outputMint: SPIKE02B_USDC_MINT,
              inAmount: "32782709",
              outAmount: grossTerminal.toString(),
            },
            percent: 100,
          },
        ],
      });
    });

    const { rawArtifact, bracketsArtifact } = await runSpike02BExperiment({
      sweepsPlanned: 1,
      interSweepDelayMs: 0,
      fetchImpl: mockFetch,
      sleep: clock.sleep,
      nowMs: clock.nowMs,
      nowIso: clock.nowIso,
    });

    expect(rawArtifact.observations).toHaveLength(13);
    expect(rawArtifact.observations[0]!.fee_bps).toBe(10);
    expect(rawArtifact.observations[0]!.accounting_observations).toHaveLength(1);
    expect(
      rawArtifact.observations[0]!.accounting_observations[0]!.kind,
    ).toBe("route_plan_output_mismatch");

    // All 6 brackets should land strictly in Population B (non_rfq_metis), NOT Population A!
    for (const br of bracketsArtifact.brackets) {
      expect(br.ref_stability_class).toBe("same_router_non_rfq");
      expect(br.ref_maker_identity).toBe("NOT_APPLICABLE");
      expect(br.analysis_population).toBe("non_rfq_metis");
      expect(br.target_venue_class).toBe("matched_non_rfq_metis");
      expect(br.target_rate).toBe("0.185570");
      expect(br.target_accounting_discrepancy_count).toBe(1);
    }
    expect(
      bracketsArtifact.summary_by_size_rfq_maker_stable.every(
        (s) => s.n_clean === 0,
      ),
    ).toBe(true);
    expect(
      bracketsArtifact.summary_by_size_non_rfq_metis.every(
        (s) => s.n_clean === 1,
      ),
    ).toBe(true);
  });

  it("executes exact 8 sweeps = 104 planned Jupiter-only requests, 7x3-min pauses, >=2500ms cooldown, zero Pyth calls, and unauthenticated mode", async () => {
    const prevJupKey = process.env.JUPITER_API_KEY;
    const prevPythKey = process.env.PYTH_API_KEY;
    process.env.JUPITER_API_KEY = "must_never_be_sent";
    process.env.PYTH_API_KEY = "must_never_be_used";

    try {
      const clock = createFakeClock();
      const capturedUrls: URL[] = [];
      const capturedHeaders: Headers[] = [];
      const requestBounds: Array<{ start: number; end: number }> = [];

      const degradationBySize: Record<string, bigint> = {
        "50000000": 0n, // 50 JUP null control
        "500000000": -2n, // 500 JUP: -2 bps
        "5000000000": -12n, // 5,000 JUP: -12 bps
        "50000000000": -45n, // 50,000 JUP: -45 bps
        "125000000000": -110n, // 125,000 JUP: -110 bps
        "250000000000": -240n, // 250,000 JUP: -240 bps
      };

      const mockFetch = vi.fn<typeof fetch>().mockImplementation(
        async (input, init) => {
          const start = clock.nowMs();
          clock.advance(300);
          const end = clock.nowMs();
          requestBounds.push({ start, end });

          const url = new URL(String(input));
          capturedUrls.push(url);
          capturedHeaders.push(new Headers(init?.headers));

          const amount = url.searchParams.get("amount")!;
          const degBps = degradationBySize[amount] ?? 0n;
          const baseOut = (BigInt(amount) * 185_570n) / 1_000_000n;
          const adjustedOut = (baseOut * (10_000n + degBps)) / 10_000n;

          // Alternate sweeps: even sweeps use RFQ jupiterz (MAKER_A), odd sweeps use confirmed non-RFQ metis!
          const sweepNum = Math.floor((capturedUrls.length - 1) / 13);
          const isMetisSweep = sweepNum % 2 === 1;

          return makeJupQuoteResponse({
            inAmount: amount,
            outAmount: adjustedOut.toString(),
            router: isMetisSweep ? "metis" : "jupiterz",
            swapType: isMetisSweep ? "aggregator" : "rfq",
            maker: isMetisSweep ? null : MAKER_A,
            feeBps: 10,
            priceImpact: Number(degBps) / 100,
          });
        },
      );

      const { rawArtifact, bracketsArtifact } = await runSpike02BExperiment({
        fetchImpl: mockFetch,
        sleep: clock.sleep,
        nowMs: clock.nowMs,
        nowIso: clock.nowIso,
      });

      expect(rawArtifact.sweeps_planned).toBe(SPIKE02B_SWEEP_COUNT);
      expect(rawArtifact.sweeps_completed).toBe(8);
      expect(rawArtifact.planned_requests).toBe(SPIKE02B_PLANNED_REQUESTS);
      expect(rawArtifact.observations).toHaveLength(104);
      expect(rawArtifact.total_http_attempts).toBe(104);
      expect(rawArtifact.hard_max_http_attempts).toBe(
        SPIKE02B_HARD_MAX_HTTP_ATTEMPTS,
      );
      expect(rawArtifact.pyth_enabled).toBe(false);
      expect(rawArtifact.api_key_configured).toBe(false);
      expect(rawArtifact.abort_reason).toBeNull();
      expect(bracketsArtifact.brackets).toHaveLength(48);
      expect(bracketsArtifact.sweep_summaries).toHaveLength(8);

      // Verify 7 inter-sweep pauses of 180,000 ms (3 minutes).
      expect(
        clock.sleepCalls.filter((ms) => ms === SPIKE02B_INTER_SWEEP_DELAY_MS),
      ).toHaveLength(7);

      // Verify >= 2500 ms post-completion cooldown between EVERY pair of consecutive requests.
      for (let i = 1; i < requestBounds.length; i++) {
        const gap = requestBounds[i]!.start - requestBounds[i - 1]!.end;
        expect(gap).toBeGreaterThanOrEqual(2_500);
        expect(
          rawArtifact.observations[i - 1]!.cooldown_before_next_request_ms,
        ).toBe(gap);
      }
      expect(
        rawArtifact.observations[103]!.cooldown_before_next_request_ms,
      ).toBeNull();

      // Verify EVERY URL is Jupiter /swap/v2/order for JUP->USDC, zero Pyth calls, zero auth headers.
      for (let i = 0; i < capturedUrls.length; i++) {
        const u = capturedUrls[i]!;
        expect(u.origin).toBe("https://api.jup.ag");
        expect(u.pathname).toBe("/swap/v2/order");
        expect([...u.searchParams.keys()].sort()).toEqual([
          "amount",
          "inputMint",
          "outputMint",
        ]);
        expect(u.searchParams.get("inputMint")).toBe(SPIKE02B_JUP_MINT);
        expect(u.searchParams.get("outputMint")).toBe(SPIKE02B_USDC_MINT);
        expect(capturedHeaders[i]!.has("x-api-key")).toBe(false);
        expect(capturedHeaders[i]!.has("authorization")).toBe(false);
      }

      // Verify Population A (4 even sweeps) and Population B (4 odd sweeps) are STRICTLY separated!
      for (const size of SPIKE02B_TARGET_LADDER_BASE_UNITS) {
        const popA = bracketsArtifact.summary_by_size_rfq_maker_stable.find(
          (s) => s.target_size_base_units === size,
        )!;
        const popB = bracketsArtifact.summary_by_size_non_rfq_metis.find(
          (s) => s.target_size_base_units === size,
        )!;
        expect(popA.n_scheduled).toBe(8);
        expect(popA.n_clean).toBe(4);
        expect(popB.n_scheduled).toBe(8);
        expect(popB.n_clean).toBe(4);
      }

      // Verify 250,000 JUP median = -240.00 bps in BOTH populations.
      const maxPopA = bracketsArtifact.summary_by_size_rfq_maker_stable.find(
        (s) => s.target_size_base_units === "250000000000",
      )!;
      const maxPopB = bracketsArtifact.summary_by_size_non_rfq_metis.find(
        (s) => s.target_size_base_units === "250000000000",
      )!;
      expect(maxPopA.median_bps).toBe("-240.00");
      expect(maxPopB.median_bps).toBe("-240.00");
    } finally {
      if (prevJupKey === undefined) delete process.env.JUPITER_API_KEY;
      else process.env.JUPITER_API_KEY = prevJupKey;
      if (prevPythKey === undefined) delete process.env.PYTH_API_KEY;
      else process.env.PYTH_API_KEY = prevPythKey;
    }
  });

  it("rejects sweepsPlanned > 8 or hardMaxHttpAttempts > 200", async () => {
    await expect(runSpike02BExperiment({ sweepsPlanned: 9 })).rejects.toThrow(
      RangeError,
    );
    await expect(
      runSpike02BExperiment({ hardMaxHttpAttempts: 201 }),
    ).rejects.toThrow(RangeError);
  });
});

describe("EXITIQ Technical Spike 02B — 5-Way Router/Maker Stability, Boundaries & Diagnostics", () => {
  const baseEpoch = Date.parse("2026-12-05T18:00:00.000Z");

  it("classifies all 5 reference stability cases strictly and never interpolates across unstable router/maker/unidentifiable refs", () => {
    // Case 1: same_router_same_maker (Population A)
    const c1 = evaluateSpike02BBracket({
      runId: "11111111-1111-4111-8111-111111111111",
      sweepIndex: 0,
      bracketId: "22222222-2222-4222-8222-222222222221",
      refPre: makeRawObs({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        role: "ref_open",
        seq: 0,
        amount: "50000000",
        outAmount: "10000000",
        startEpochMs: baseEpoch,
        recvEpochMs: baseEpoch + 200,
      }),
      target: makeRawObs({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        role: "target",
        seq: 1,
        amount: "5000000000",
        outAmount: "995000000",
        startEpochMs: baseEpoch + 2700,
        recvEpochMs: baseEpoch + 2900,
      }),
      refPost: makeRawObs({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
        role: "ref_shared",
        seq: 2,
        amount: "50000000",
        outAmount: "10000000",
        startEpochMs: baseEpoch + 5400,
        recvEpochMs: baseEpoch + 5600,
      }),
    });
    expect(c1.ref_stability_class).toBe("same_router_same_maker");
    expect(c1.ref_maker_identity).toBe(MAKER_A);
    expect(c1.analysis_population).toBe("rfq_maker_stable");
    expect(c1.bracket_status).toBe("computed");
    expect(c1.bracket_quality).toBe("clean");
    expect(c1.bracketed_sensitivity_bps).toBe("-50.00");
    expect(c1.alpha_skew_flag).toBe(false);

    // Case 2: same_router_different_maker (both jupiterz, MAKER_A -> MAKER_B) -> NO interpolation!
    const c2 = evaluateSpike02BBracket({
      runId: "11111111-1111-4111-8111-111111111111",
      sweepIndex: 0,
      bracketId: "22222222-2222-4222-8222-222222222222",
      refPre: makeRawObs({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        role: "ref_open",
        seq: 0,
        amount: "50000000",
        outAmount: "10000000",
        startEpochMs: baseEpoch,
        recvEpochMs: baseEpoch + 200,
        unknownFields: { swapType: "rfq", maker: MAKER_A },
      }),
      target: makeRawObs({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        role: "target",
        seq: 1,
        amount: "5000000000",
        outAmount: "995000000",
        startEpochMs: baseEpoch + 2700,
        recvEpochMs: baseEpoch + 2900,
        unknownFields: { swapType: "rfq", maker: MAKER_A },
      }),
      refPost: makeRawObs({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
        role: "ref_shared",
        seq: 2,
        amount: "50000000",
        outAmount: "10010000",
        startEpochMs: baseEpoch + 5400,
        recvEpochMs: baseEpoch + 5600,
        unknownFields: { swapType: "rfq", maker: MAKER_B },
      }),
    });
    expect(c2.ref_stability_class).toBe("same_router_different_maker");
    expect(c2.analysis_population).toBe("excluded");
    expect(c2.bracket_status).toBe("unstable_reference");
    expect(c2.bracket_quality).toBe("maker_instability_ref");
    expect(c2.interpolated_ref_rate).toBeNull();
    expect(c2.bracketed_sensitivity_bps).toBeNull();
    expect(c2.alpha_skew_flag).toBeNull();
    // Adjacent-reference diagnostics STILL populated cleanly without interpolation!
    expect(c2.raw_target_vs_ref_pre_bps).toBe("-50.00");
    expect(c2.raw_target_vs_ref_post_bps).toBe("-59.94");

    // Case 3: different_router (jupiterz -> metis) -> NO interpolation!
    const c3 = evaluateSpike02BBracket({
      runId: "11111111-1111-4111-8111-111111111111",
      sweepIndex: 0,
      bracketId: "22222222-2222-4222-8222-222222222223",
      refPre: makeRawObs({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        role: "ref_open",
        seq: 0,
        amount: "50000000",
        outAmount: "10000000",
        startEpochMs: baseEpoch,
        recvEpochMs: baseEpoch + 200,
        router: "jupiterz",
      }),
      target: makeRawObs({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        role: "target",
        seq: 1,
        amount: "5000000000",
        outAmount: "995000000",
        startEpochMs: baseEpoch + 2700,
        recvEpochMs: baseEpoch + 2900,
        router: "metis",
      }),
      refPost: makeRawObs({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
        role: "ref_shared",
        seq: 2,
        amount: "50000000",
        outAmount: "10000000",
        startEpochMs: baseEpoch + 5400,
        recvEpochMs: baseEpoch + 5600,
        router: "metis",
      }),
    });
    expect(c3.ref_stability_class).toBe("different_router");
    expect(c3.bracket_quality).toBe("router_instability_ref");
    expect(c3.interpolated_ref_rate).toBeNull();
    expect(c3.bracketed_sensitivity_bps).toBeNull();

    // Case 4: unidentifiable_route_or_maker (jupiterz missing maker, OR metis missing swapType) -> NEVER infer stability!
    const missingMaker = evaluateSpike02BBracket({
      runId: "11111111-1111-4111-8111-111111111111",
      sweepIndex: 0,
      bracketId: "22222222-2222-4222-8222-222222222224",
      refPre: makeRawObs({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        role: "ref_open",
        seq: 0,
        amount: "50000000",
        outAmount: "10000000",
        startEpochMs: baseEpoch,
        recvEpochMs: baseEpoch + 200,
        unknownFields: { swapType: "rfq" }, // Missing maker!
      }),
      target: makeRawObs({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        role: "target",
        seq: 1,
        amount: "5000000000",
        outAmount: "995000000",
        startEpochMs: baseEpoch + 2700,
        recvEpochMs: baseEpoch + 2900,
      }),
      refPost: makeRawObs({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
        role: "ref_shared",
        seq: 2,
        amount: "50000000",
        outAmount: "10000000",
        startEpochMs: baseEpoch + 5400,
        recvEpochMs: baseEpoch + 5600,
        unknownFields: { swapType: "rfq" }, // Missing maker!
      }),
    });
    expect(missingMaker.ref_stability_class).toBe("unidentifiable_route_or_maker");
    expect(missingMaker.bracket_quality).toBe("unidentifiable_route_or_maker_ref");
    expect(missingMaker.interpolated_ref_rate).toBeNull();
    expect(missingMaker.bracketed_sensitivity_bps).toBeNull();

    const metisMissingSwapType = identifyQuoteVenue(
      makeRawObs({
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9",
        role: "ref_open",
        seq: 0,
        amount: "50000000",
        outAmount: "10000000",
        startEpochMs: baseEpoch,
        recvEpochMs: baseEpoch + 200,
        router: "metis",
        unknownFields: {}, // Missing swapType -> MUST NOT infer non_rfq_metis!
      }),
    );
    expect(metisMissingSwapType.routeType).toBe("unidentifiable");
    expect(metisMissingSwapType.makerIdentity).toBe("UNIDENTIFIABLE");
  });

  it("enforces exact 12,000 ms span boundary, 25.00 bps drift boundary, and diagnostic-only alpha_skew_flag without adjusting quotes", () => {
    // Exact 12,000 ms span -> clean; alpha = 3000 / 12000 = 0.25 (< 0.35) -> alpha_skew_flag = true, sensitivity untouched!
    const atBoundary = evaluateSpike02BBracket({
      runId: "11111111-1111-4111-8111-111111111111",
      sweepIndex: 0,
      bracketId: "33333333-3333-4333-8333-333333333331",
      refPre: makeRawObs({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
        role: "ref_open",
        seq: 0,
        amount: "50000000",
        outAmount: "10000000",
        startEpochMs: baseEpoch,
        recvEpochMs: baseEpoch,
      }),
      target: makeRawObs({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2",
        role: "target",
        seq: 1,
        amount: "50000000",
        outAmount: "10006250", // Exact linear interpolation at alpha=0.25 between 10,000,000 and 10,025,000 (+25.00 bps drift)
        startEpochMs: baseEpoch + 3_000,
        recvEpochMs: baseEpoch + 3_000,
      }),
      refPost: makeRawObs({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3",
        role: "ref_shared",
        seq: 2,
        amount: "50000000",
        outAmount: "10025000", // Exact +25.00 bps drift (boundary)
        startEpochMs: baseEpoch + SPIKE02B_DEFAULT_MAX_BRACKET_SPAN_MS,
        recvEpochMs: baseEpoch + SPIKE02B_DEFAULT_MAX_BRACKET_SPAN_MS,
      }),
    });

    expect(atBoundary.bracket_span_ms).toBe(12_000);
    expect(atBoundary.ref_drift_bps).toBe("25.00");
    expect(atBoundary.interpolation_alpha).toBe("0.250000");
    expect(atBoundary.alpha_skew_flag).toBe(true);
    expect(atBoundary.bracket_quality).toBe("clean");
    expect(atBoundary.bracketed_sensitivity_bps).toBe("0.00");

    // 12,001 ms span -> degraded_span
    const overSpan = evaluateSpike02BBracket({
      runId: "11111111-1111-4111-8111-111111111111",
      sweepIndex: 0,
      bracketId: "33333333-3333-4333-8333-333333333332",
      refPre: makeRawObs({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
        role: "ref_open",
        seq: 0,
        amount: "50000000",
        outAmount: "10000000",
        startEpochMs: baseEpoch,
        recvEpochMs: baseEpoch,
      }),
      target: makeRawObs({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2",
        role: "target",
        seq: 1,
        amount: "50000000",
        outAmount: "10000000",
        startEpochMs: baseEpoch + 6_000,
        recvEpochMs: baseEpoch + 6_000,
      }),
      refPost: makeRawObs({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3",
        role: "ref_shared",
        seq: 2,
        amount: "50000000",
        outAmount: "10000000",
        startEpochMs: baseEpoch + 12_001,
        recvEpochMs: baseEpoch + 12_001,
      }),
    });
    expect(overSpan.bracket_quality).toBe("degraded_span");
    expect(overSpan.exclusion_reason).toContain("12001ms>12000ms");

    // +25.01 bps drift -> high_drift
    const overDrift = evaluateSpike02BBracket({
      runId: "11111111-1111-4111-8111-111111111111",
      sweepIndex: 0,
      bracketId: "33333333-3333-4333-8333-333333333333",
      refPre: makeRawObs({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1",
        role: "ref_open",
        seq: 0,
        amount: "50000000",
        outAmount: "10000000",
        startEpochMs: baseEpoch,
        recvEpochMs: baseEpoch,
      }),
      target: makeRawObs({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2",
        role: "target",
        seq: 1,
        amount: "50000000",
        outAmount: "10012505",
        startEpochMs: baseEpoch + 3_000,
        recvEpochMs: baseEpoch + 3_000,
      }),
      refPost: makeRawObs({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3",
        role: "ref_shared",
        seq: 2,
        amount: "50000000",
        outAmount: "10025010", // +25.01 bps
        startEpochMs: baseEpoch + 6_000,
        recvEpochMs: baseEpoch + 6_000,
      }),
    });
    expect(overDrift.ref_drift_bps).toBe("25.01");
    expect(overDrift.bracket_quality).toBe("high_drift");
  });
});

describe("EXITIQ Technical Spike 02B — Circuit Breakers, 200-Attempt Hard Ceiling & Isolated Outputs", () => {
  it("enforces the full 200-attempt hard ceiling under repeated transient 503 retries (never dispatches attempt 201)", async () => {
    const clock = createFakeClock();
    let httpCalls = 0;

    // Every quote fails 503 twice then succeeds on 3rd attempt (3 HTTP attempts/quote).
    // Across 8 sweeps (104 planned quotes = 312 needed attempts), the hard ceiling MUST stop at exact 200!
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      httpCalls += 1;
      clock.advance(50);
      if (httpCalls % 3 !== 0) {
        return new Response(JSON.stringify({ error: "Transient 503" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }
      const amount = new URL(String(input)).searchParams.get("amount")!;
      return makeJupQuoteResponse({
        inAmount: amount,
        outAmount: ((BigInt(amount) * 185_570n) / 1_000_000n).toString(),
      });
    });

    const { rawArtifact, bracketsArtifact } = await runSpike02BExperiment({
      sweepsPlanned: 8,
      maxRetries: 2,
      hardMaxHttpAttempts: SPIKE02B_HARD_MAX_HTTP_ATTEMPTS,
      fetchImpl: mockFetch,
      sleep: clock.sleep,
      nowMs: clock.nowMs,
      nowIso: clock.nowIso,
    });

    expect(rawArtifact.abort_reason).toBe("request_budget_reached");
    expect(bracketsArtifact.abort_reason).toBe("request_budget_reached");
    expect(rawArtifact.total_http_attempts).toBe(200);
    expect(httpCalls).toBe(200);
    // All captured raw observations (including final partial attempt) are preserved.
    expect(rawArtifact.observations.length).toBeGreaterThan(60);
  });

  it("aborts cleanly on consecutive 401/429/invalid/unexpected-tx and excessive >25% error rate", async () => {
    // 1. Consecutive 401
    {
      const clock = createFakeClock();
      const mockFetch = vi.fn<typeof fetch>().mockImplementation(async () => {
        clock.advance(20);
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      });
      const res = await runSpike02BExperiment({
        fetchImpl: mockFetch,
        sleep: clock.sleep,
        nowMs: clock.nowMs,
        nowIso: clock.nowIso,
      });
      expect(res.rawArtifact.abort_reason).toBe("consecutive_auth_errors");
      expect(res.rawArtifact.observations).toHaveLength(3);
    }

    // 2. Consecutive 429
    {
      const clock = createFakeClock();
      const mockFetch = vi.fn<typeof fetch>().mockImplementation(async () => {
        clock.advance(20);
        return new Response(JSON.stringify({ error: "Rate limited" }), {
          status: 429,
          headers: { "content-type": "application/json" },
        });
      });
      const res = await runSpike02BExperiment({
        maxRetries: 1,
        fetchImpl: mockFetch,
        sleep: clock.sleep,
        nowMs: clock.nowMs,
        nowIso: clock.nowIso,
      });
      expect(res.rawArtifact.abort_reason).toBe("consecutive_rate_limits");
      expect(res.rawArtifact.total_http_attempts).toBe(6);
      expect(clock.sleepCalls.every((ms) => ms >= 2_500)).toBe(true);
    }

    // 3. Unexpected non-empty transaction
    {
      const clock = createFakeClock();
      const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            inAmount: "50000000",
            outAmount: "9278490",
            router: "jupiterz",
            transaction: "Aaq+ForbiddenTx==",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
      const res = await runSpike02BExperiment({
        fetchImpl: mockFetch,
        sleep: clock.sleep,
        nowMs: clock.nowMs,
        nowIso: clock.nowIso,
      });
      expect(res.rawArtifact.abort_reason).toBe("schema_or_security_anomaly");
      expect(res.rawArtifact.observations).toHaveLength(1);
    }

    // 4. Excessive error rate (> 25% after >= 10 observations)
    {
      const clock = createFakeClock();
      let i = 0;
      const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
        const idx = i++;
        clock.advance(20);
        if (idx === 0 || idx === 3 || idx === 6) {
          return new Response(JSON.stringify({ error: "Bad request" }), {
            status: 400,
            headers: { "content-type": "application/json" },
          });
        }
        const amount = new URL(String(input)).searchParams.get("amount")!;
        return makeJupQuoteResponse({
          inAmount: amount,
          outAmount: ((BigInt(amount) * 185_570n) / 1_000_000n).toString(),
        });
      });
      const res = await runSpike02BExperiment({
        maxRetries: 0,
        fetchImpl: mockFetch,
        sleep: clock.sleep,
        nowMs: clock.nowMs,
        nowIso: clock.nowIso,
      });
      expect(res.rawArtifact.abort_reason).toBe("excessive_error_rate");
      expect(res.rawArtifact.observations).toHaveLength(10);
    }
  });

  it("blocks writes to all Spike 01 and Spike 02A protected paths and serializes isolated JSON/CSV cleanly", async () => {
    for (const protectedPath of [
      "data/quotes.json",
      "data/quotes.csv",
      "data/spike02a_quotes.json",
      "data/spike02a_quotes.csv",
      "data/spike02a_brackets.json",
      "data/spike02a_brackets.csv",
      "reports/TECHNICAL_SPIKE_01.md",
      "reports/TECHNICAL_SPIKE_02A_LIVE_RESULTS.md",
    ]) {
      expect(() => assertIsolatedSpike02BOutputPath(protectedPath)).toThrow(
        SecurityGuardrailError,
      );
    }

    const tempDir = mkdtempSync(join(tmpdir(), "exitiq-spike02b-"));
    try {
      const clock = createFakeClock();
      const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
        clock.advance(100);
        const amount = new URL(String(input)).searchParams.get("amount")!;
        return makeJupQuoteResponse({
          inAmount: amount,
          outAmount: ((BigInt(amount) * 185_570n) / 1_000_000n).toString(),
        });
      });

      const rawJsonPath = join(tempDir, "spike02b_quotes.json");
      const rawCsvPath = join(tempDir, "spike02b_quotes.csv");
      const bracketsJsonPath = join(tempDir, "spike02b_brackets.json");
      const bracketsCsvPath = join(tempDir, "spike02b_brackets.csv");

      const result = await runSpike02BExperiment({
        sweepsPlanned: 1,
        interSweepDelayMs: 0,
        fetchImpl: mockFetch,
        sleep: clock.sleep,
        nowMs: clock.nowMs,
        nowIso: clock.nowIso,
        rawJsonOutputPath: rawJsonPath,
        rawCsvOutputPath: rawCsvPath,
        bracketsJsonOutputPath: bracketsJsonPath,
        bracketsCsvOutputPath: bracketsCsvPath,
      });

      const rawCsv = readFileSync(rawCsvPath, "utf-8");
      const bracketsCsv = readFileSync(bracketsCsvPath, "utf-8");

      expect(rawCsv.split("\n")[0]).toBe(SPIKE02B_RAW_CSV_COLUMNS.join(","));
      expect(bracketsCsv.split("\n")[0]).toBe(
        SPIKE02B_BRACKETS_CSV_COLUMNS.join(","),
      );
      expect(
        serializeSpike02BRawObservationsToCsv(result.rawArtifact.observations),
      ).toBe(rawCsv);
      expect(
        serializeSpike02BBracketsToCsv(result.bracketsArtifact.brackets),
      ).toBe(bracketsCsv);
      expect(
        JSON.parse(readFileSync(rawJsonPath, "utf-8")).observations,
      ).toHaveLength(13);
      expect(
        JSON.parse(readFileSync(bracketsJsonPath, "utf-8")).brackets,
      ).toHaveLength(6);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
