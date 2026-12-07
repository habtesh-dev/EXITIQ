import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SPIKE02A_PRNG_SEED,
  SPIKE02A_BRACKETS_CSV_COLUMNS,
  SPIKE02A_RAW_CSV_COLUMNS,
  assertIsolatedSpike02AOutputPath,
  buildChainedSweepSchedule,
  runSpike02AExperiment,
  serializeSpike02ABracketsToCsv,
  serializeSpike02ARawObservationsToCsv,
  shuffleDeterministic,
} from "../src/experiments/spike02a-sensitivity.js";
import { SecurityGuardrailError } from "../src/providers/jupiter.js";
import {
  SPIKE02A_HARD_MAX_HTTP_ATTEMPTS,
  SPIKE02A_INTER_SWEEP_DELAY_MS,
  SPIKE02A_PLANNED_REQUESTS,
  SPIKE02A_REFERENCE_AMOUNT_BASE_UNITS,
  SPIKE02A_SOL_MINT,
  SPIKE02A_SWEEP_COUNT,
  SPIKE02A_TARGET_LADDER_BASE_UNITS,
  SPIKE02A_USDC_MINT,
  computeExactBracketSensitivity,
  computeExactPercentileBps,
  computeUsdRefDeviationBps,
  divideBigIntHalfUp,
} from "../src/schemas/spike02a.schema.js";

function createFakeClock(startEpochMs = Date.parse("2026-12-05T15:00:00.000Z")) {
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

function makeQuoteResponse(params: {
  inAmount: string;
  outAmount: string;
  router?: string;
  feeBps?: number;
  priceImpact?: number;
  swapType?: string;
  routePlanOutAmount?: string;
  inUsdValue?: number;
  outUsdValue?: number;
  status?: number;
}): Response {
  const router = params.router ?? "jupiterz";
  const routeOut = params.routePlanOutAmount ?? params.outAmount;
  return new Response(
    JSON.stringify({
      inputMint: SPIKE02A_SOL_MINT,
      outputMint: SPIKE02A_USDC_MINT,
      inAmount: params.inAmount,
      outAmount: params.outAmount,
      router,
      feeBps: params.feeBps ?? 2,
      feeMint: SPIKE02A_SOL_MINT,
      otherAmountThreshold: params.outAmount,
      priceImpact: params.priceImpact ?? -0.02,
      platformFee: { feeBps: params.feeBps ?? 2, feeMint: SPIKE02A_SOL_MINT },
      routePlan: [
        {
          swapInfo: {
            ammKey: "5g1mPDQMYUc7ic4DwaSGHkvgdykbFZsjiswR8eKfdn8E",
            label: router === "metis" ? "ZeroFi" : "JupiterZ",
            inputMint: SPIKE02A_SOL_MINT,
            outputMint: SPIKE02A_USDC_MINT,
            inAmount: params.inAmount,
            outAmount: routeOut,
          },
          percent: 100,
          bps: 10_000,
        },
      ],
      transaction: null,
      taker: null,
      swapType: params.swapType ?? (router === "metis" ? "aggregator" : "rfq"),
      ...(params.inUsdValue !== undefined
        ? { inUsdValue: params.inUsdValue }
        : {}),
      ...(params.outUsdValue !== undefined
        ? { outUsdValue: params.outUsdValue }
        : {}),
    }),
    {
      status: params.status ?? 200,
      headers: { "content-type": "application/json" },
    },
  );
}

describe("EXITIQ Technical Spike 02A — Exact BigInt Math & Rounding", () => {
  it("rounds half-up away from zero deterministically", () => {
    expect(divideBigIntHalfUp(1n, 200n, 2)).toBe("0.01"); // 0.005 -> 0.01
    expect(divideBigIntHalfUp(-1n, 200n, 2)).toBe("-0.01"); // -0.005 -> -0.01
    expect(divideBigIntHalfUp(49n, 10_000n, 2)).toBe("0.00"); // 0.0049 -> 0.00
    expect(divideBigIntHalfUp(-49n, 10_000n, 2)).toBe("0.00"); // -0.0049 -> 0.00 (unsigned zero)
  });

  it("cancels linear spot drift to exact 0.00 bps on symmetric and asymmetric midpoints", () => {
    // Spot moves linearly from 55.000000 USDC/SOL at t=0 to 55.040000 at t=8000.
    // At t=2000 (alpha=0.25), linear spot is 55.010000 USDC/SOL -> 100 SOL yields 5501.000000 USDC.
    const asymmetric = computeExactBracketSensitivity({
      refSizeBaseUnits: "100000000", // 0.1 SOL
      refPreOutBaseUnits: "5500000", // 5.500000 USDC (55.00/SOL)
      refPostOutBaseUnits: "5504000", // 5.504000 USDC (55.04/SOL)
      targetInBaseUnits: "100000000000", // 100 SOL
      targetOutBaseUnits: "5501000000", // 5501.000000 USDC (55.01/SOL)
      tPreMs: 1_000,
      tTargetMs: 3_000,
      tPostMs: 9_000,
    });

    expect(asymmetric.bracketSpanMs).toBe(8_000);
    expect(asymmetric.interpolationAlpha).toBe("0.250000");
    expect(asymmetric.interpolatedRefRate).toBe("55.010000");
    expect(asymmetric.bracketedSensitivityBps).toBe("0.00");
    // Drift = (5504000 - 5500000) / 5500000 * 10000 = 7.2727... -> 7.27 bps
    expect(asymmetric.refDriftBps).toBe("7.27");
  });

  it("computes exact negative exit degradation at 1,000 SOL with zero float error", () => {
    // Interpolated reference at t=4000 (alpha=0.5) is 55.000000 USDC/SOL.
    // 1000 SOL at -12.50 bps worse rate: 55,000 * (1 - 0.00125) = 54,931.250000 USDC = 54931250000 micro-USDC.
    const res = computeExactBracketSensitivity({
      refSizeBaseUnits: "100000000",
      refPreOutBaseUnits: "5495000",
      refPostOutBaseUnits: "5505000",
      targetInBaseUnits: "1000000000000", // 1,000 SOL
      targetOutBaseUnits: "54931250000",
      tPreMs: 0,
      tTargetMs: 4_000,
      tPostMs: 8_000,
    });

    expect(res.interpolationAlpha).toBe("0.500000");
    expect(res.interpolatedRefRate).toBe("55.000000");
    expect(res.bracketedSensitivityBps).toBe("-12.50");
  });

  it("computes exact BigInt R-7 percentiles and separate USD-ref deviation", () => {
    const sorted = [-2000n, -1500n, -1000n, -500n, 0n, 500n]; // -20, -15, -10, -5, 0, +5 bps
    expect(computeExactPercentileBps(sorted, 50)).toBe(-750n); // -7.50 bps
    expect(computeExactPercentileBps(sorted, 25)).toBe(-1375n); // -13.75 bps
    expect(computeExactPercentileBps(sorted, 75)).toBe(-125n); // -1.25 bps

    expect(
      computeUsdRefDeviationBps({ inUsdValue: 100, outUsdValue: 99.85 }),
    ).toBe("-15.00");
    expect(computeUsdRefDeviationBps({})).toBeNull();
  });
});

describe("EXITIQ Technical Spike 02A — Approved 6-Sweep / 78-Request Schedule & Controls", () => {
  it("builds a 13-step chained alternating sweep and deterministic seeded permutations", () => {
    const permA = shuffleDeterministic(
      SPIKE02A_TARGET_LADDER_BASE_UNITS,
      DEFAULT_SPIKE02A_PRNG_SEED,
    );
    const permB = shuffleDeterministic(
      SPIKE02A_TARGET_LADDER_BASE_UNITS,
      DEFAULT_SPIKE02A_PRNG_SEED,
    );
    expect(permA).toEqual(permB);
    expect([...permA].sort()).toEqual(
      [...SPIKE02A_TARGET_LADDER_BASE_UNITS].sort(),
    );

    const schedule = buildChainedSweepSchedule(permA);
    expect(schedule).toHaveLength(13);
    expect(schedule[0]!.role).toBe("ref_open");
    expect(schedule[12]!.role).toBe("ref_close");
    expect(schedule.filter((s) => s.role === "target")).toHaveLength(6);
    expect(schedule.filter((s) => s.role === "ref_shared")).toHaveLength(5);
  });

  it("enforces approved 6-sweep / 78-request budget, 5-min inter-sweep pause, >=2500ms cooldown, and unauthenticated SOL->USDC default routing", async () => {
    // Ensure even if JUPITER_API_KEY exists in process.env, Spike 02A remains strictly unauthenticated.
    const previousEnvKey = process.env.JUPITER_API_KEY;
    process.env.JUPITER_API_KEY = "should_never_be_sent_in_spike02a";

    try {
      const clock = createFakeClock();
      const capturedUrls: URL[] = [];
      const capturedHeaders: Array<Headers> = [];
      const requestBounds: Array<{ start: number; end: number }> = [];

      const degradationBpsByAmount: Record<string, bigint> = {
        "100000000": 0n, // 0.1 SOL null control
        "1000000000": -1n, // 1 SOL: -1 bps
        "10000000000": -3n, // 10 SOL: -3 bps
        "100000000000": -12n, // 100 SOL: -12 bps
        "500000000000": -35n, // 500 SOL: -35 bps
        "1000000000000": -68n, // 1,000 SOL: -68 bps
      };

      const mockFetch = vi.fn<typeof fetch>().mockImplementation(
        async (input, init) => {
          const start = clock.nowMs();
          clock.advance(400);
          const end = clock.nowMs();
          requestBounds.push({ start, end });

          const url = new URL(String(input));
          capturedUrls.push(url);
          capturedHeaders.push(new Headers(init?.headers));

          const amount = url.searchParams.get("amount")!;
          const degBps = degradationBpsByAmount[amount] ?? 0n;
          // Base rate = 55.000000 USDC/SOL -> outBase = (amount * 55) / 1000, adjusted by degBps.
          const baseOut = (BigInt(amount) * 55n) / 1_000n;
          const adjustedOut = (baseOut * (10_000n + degBps)) / 10_000n;
          const router = BigInt(amount) >= 10_000_000_000n ? "metis" : "jupiterz";

          return makeQuoteResponse({
            inAmount: amount,
            outAmount: adjustedOut.toString(),
            router,
            priceImpact: Number(degBps) / 100,
            inUsdValue: Number(amount) / 1e9 * 55,
            outUsdValue: Number(adjustedOut) / 1e6,
          });
        },
      );

      const { rawArtifact, bracketsArtifact } = await runSpike02AExperiment({
        fetchImpl: mockFetch,
        sleep: clock.sleep,
        nowMs: clock.nowMs,
        nowIso: clock.nowIso,
      });

      // Exact approved parameters verified.
      expect(rawArtifact.sweeps_planned).toBe(SPIKE02A_SWEEP_COUNT);
      expect(rawArtifact.sweeps_completed).toBe(6);
      expect(rawArtifact.planned_requests).toBe(SPIKE02A_PLANNED_REQUESTS);
      expect(rawArtifact.observations).toHaveLength(78);
      expect(rawArtifact.total_http_attempts).toBe(78);
      expect(rawArtifact.hard_max_http_attempts).toBe(
        SPIKE02A_HARD_MAX_HTTP_ATTEMPTS,
      );
      expect(rawArtifact.api_key_configured).toBe(false);
      expect(rawArtifact.routing_mode).toBe("default_meta_routing_only");
      expect(rawArtifact.abort_reason).toBeNull();
      expect(bracketsArtifact.brackets).toHaveLength(36);
      expect(bracketsArtifact.sweep_summaries).toHaveLength(6);

      // Verify 5 inter-sweep pauses of exactly 300,000 ms (5 minutes).
      const interSweepSleeps = clock.sleepCalls.filter(
        (ms) => ms === SPIKE02A_INTER_SWEEP_DELAY_MS,
      );
      expect(interSweepSleeps).toHaveLength(5);

      // Verify >= 2500 ms post-completion cooldown between EVERY pair of consecutive requests.
      for (let i = 1; i < requestBounds.length; i++) {
        const gap = requestBounds[i]!.start - requestBounds[i - 1]!.end;
        expect(gap).toBeGreaterThanOrEqual(2_500);
        expect(
          rawArtifact.observations[i - 1]!.cooldown_before_next_request_ms,
        ).toBe(gap);
      }
      expect(
        rawArtifact.observations[77]!.cooldown_before_next_request_ms,
      ).toBeNull();

      // Verify every single request is SOL->USDC only, unauthenticated, no taker, no router overrides.
      for (let i = 0; i < capturedUrls.length; i++) {
        const u = capturedUrls[i]!;
        expect(u.pathname).toBe("/swap/v2/order");
        expect([...u.searchParams.keys()].sort()).toEqual([
          "amount",
          "inputMint",
          "outputMint",
        ]);
        expect(u.searchParams.get("inputMint")).toBe(SPIKE02A_SOL_MINT);
        expect(u.searchParams.get("outputMint")).toBe(SPIKE02A_USDC_MINT);
        expect(capturedHeaders[i]!.has("x-api-key")).toBe(false);
        expect(capturedHeaders[i]!.has("authorization")).toBe(false);
      }

      // Verify summary stats match synthetic degradation ladder exactly.
      const ctrlSummary = bracketsArtifact.summary_by_size.find(
        (s) => s.target_size_base_units === SPIKE02A_REFERENCE_AMOUNT_BASE_UNITS,
      )!;
      expect(ctrlSummary.is_null_control).toBe(true);
      expect(ctrlSummary.n_clean).toBe(6);
      expect(ctrlSummary.median_bps).toBe("0.00");
      expect(ctrlSummary.iqr_bps).toBe("0.00");

      const maxSummary = bracketsArtifact.summary_by_size.find(
        (s) => s.target_size_base_units === "1000000000000",
      )!;
      expect(maxSummary.n_clean).toBe(6);
      expect(maxSummary.median_bps).toBe("-68.00");
      expect(maxSummary.router_breakdown_clean).toEqual({
        "metis:target_switched": 6,
      });
    } finally {
      if (previousEnvKey === undefined) {
        delete process.env.JUPITER_API_KEY;
      } else {
        process.env.JUPITER_API_KEY = previousEnvKey;
      }
    }
  });

  it("rejects sweep counts exceeding 6 (78 planned requests) or hard attempt ceiling > 200", async () => {
    await expect(runSpike02AExperiment({ sweepsPlanned: 7 })).rejects.toThrow(
      RangeError,
    );
    await expect(
      runSpike02AExperiment({ hardMaxHttpAttempts: 201 }),
    ).rejects.toThrow(RangeError);
  });
});

describe("EXITIQ Technical Spike 02A — Non-Interpolation, Quality Gates & Accounting", () => {
  it("never interpolates across missing quotes or unstable references (R_pre.router !== R_post.router), and preserves accounting discrepancies", async () => {
    const clock = createFakeClock();
    let callIdx = 0;

    // 1 sweep = 13 steps (indices 0..12):
    // - step 2 (ref_shared between bracket 0 and bracket 1): returns HTTP 400 -> invalidates brackets 0 & 1 ONLY.
    // - step 4 (ref_shared): router = "okx" -> differs from step 6 ("jupiterz") -> bracket 2 has unstable reference!
    // - step 7 (target): includes the observed 10 SOL metis routePlan discrepancy (outAmount vs routePlan outAmount).
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const idx = callIdx++;
      clock.advance(200);
      const url = new URL(String(input));
      const amount = url.searchParams.get("amount")!;

      if (idx === 2) {
        return new Response(JSON.stringify({ error: "No route" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }

      const baseOut = (BigInt(amount) * 55n) / 1_000n;
      if (idx === 4) {
        // Reference switched to "okx" -> bracket 2 (steps 4,5,6) has R_pre=okx vs R_post=jupiterz.
        return makeQuoteResponse({
          inAmount: amount,
          outAmount: baseOut.toString(),
          router: "okx",
        });
      }

      if (idx === 7) {
        // Inject 2 bps discrepancy in routePlan without changing top-level outAmount.
        const routeGross = (baseOut * 10_002n) / 10_000n;
        return makeQuoteResponse({
          inAmount: amount,
          outAmount: baseOut.toString(),
          routePlanOutAmount: routeGross.toString(),
          router: "metis",
          feeBps: 2,
          priceImpact: -0.071,
          inUsdValue: (Number(amount) / 1e9) * 55.02,
          outUsdValue: Number(baseOut) / 1e6,
        });
      }

      return makeQuoteResponse({
        inAmount: amount,
        outAmount: baseOut.toString(),
        router: "jupiterz",
      });
    });

    const { rawArtifact, bracketsArtifact } = await runSpike02AExperiment({
      sweepsPlanned: 1,
      interSweepDelayMs: 0,
      maxRetries: 0,
      fetchImpl: mockFetch,
      sleep: clock.sleep,
      nowMs: clock.nowMs,
      nowIso: clock.nowIso,
    });

    expect(rawArtifact.observations).toHaveLength(13);
    expect(bracketsArtifact.brackets).toHaveLength(6);

    // Brackets 0 & 1 touch failed step 2 -> incomplete_quote, ZERO interpolation.
    for (const idx of [0, 1]) {
      const b = bracketsArtifact.brackets[idx]!;
      expect(b.bracket_status).toBe("incomplete_quote");
      expect(b.bracket_quality).toBe("excluded_incomplete");
      expect(b.interpolated_ref_rate).toBeNull();
      expect(b.bracketed_sensitivity_bps).toBeNull();
    }

    // Bracket 2 (steps 4,5,6): R_pre="okx", R_post="jupiterz" -> unstable_reference, ZERO interpolation!
    const b2 = bracketsArtifact.brackets[2]!;
    expect(b2.router_regime).toBe("reference_switched");
    expect(b2.bracket_status).toBe("unstable_reference");
    expect(b2.bracket_quality).toBe("router_instability_ref");
    expect(b2.interpolated_ref_rate).toBeNull();
    expect(b2.bracketed_sensitivity_bps).toBeNull();
    expect(b2.exclusion_reason).toContain("reference_router_switched:okx->jupiterz");

    // Bracket 3 (steps 6,7,8): clean target_switched with accounting discrepancy preserved!
    const b3 = bracketsArtifact.brackets[3]!;
    expect(b3.bracket_status).toBe("computed");
    expect(b3.bracket_quality).toBe("clean");
    expect(b3.router_regime).toBe("target_switched");
    expect(b3.target_accounting_discrepancy_count).toBe(1);
    expect(b3.bracketed_sensitivity_bps).toBe("0.00");
    expect(b3.provider_price_impact).toBe("-0.071");
    expect(b3.usd_ref_deviation_bps).not.toBeNull();
  });

  it("flags high_drift (> 25 bps) and degraded_span (> 20000 ms) while preserving raw rows", async () => {
    const clock = createFakeClock();
    let callIdx = 0;

    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const idx = callIdx++;
      const url = new URL(String(input));
      const amount = url.searchParams.get("amount")!;
      const baseOut = (BigInt(amount) * 55n) / 1_000n;

      // Make step 1 extremely slow (18,000 ms) so bracket 0 span > 20,000 ms.
      if (idx === 1) {
        clock.advance(18_000);
      } else {
        clock.advance(200);
      }

      // Make step 4 jump +40 bps vs step 2 so bracket 1 triggers high_drift.
      if (idx >= 4) {
        const driftedOut = (baseOut * 10_040n) / 10_000n;
        return makeQuoteResponse({
          inAmount: amount,
          outAmount: driftedOut.toString(),
        });
      }

      return makeQuoteResponse({
        inAmount: amount,
        outAmount: baseOut.toString(),
      });
    });

    const { bracketsArtifact } = await runSpike02AExperiment({
      sweepsPlanned: 1,
      interSweepDelayMs: 0,
      fetchImpl: mockFetch,
      sleep: clock.sleep,
      nowMs: clock.nowMs,
      nowIso: clock.nowIso,
    });

    expect(bracketsArtifact.brackets[0]!.bracket_quality).toBe("degraded_span");
    expect(bracketsArtifact.brackets[0]!.bracket_status).toBe("computed");
    expect(bracketsArtifact.brackets[1]!.bracket_quality).toBe("high_drift");
    expect(bracketsArtifact.brackets[1]!.bracket_status).toBe("computed");
    expect(bracketsArtifact.brackets[2]!.bracket_quality).toBe("clean");
  });
});

describe("EXITIQ Technical Spike 02A — Circuit Breakers, Hard 200-Attempt Ceiling & Isolated Outputs", () => {
  it("aborts after 3 consecutive HTTP 401/403 auth errors", async () => {
    const clock = createFakeClock();
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async () => {
      clock.advance(50);
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    });

    const { rawArtifact, bracketsArtifact } = await runSpike02AExperiment({
      sweepsPlanned: 6,
      fetchImpl: mockFetch,
      sleep: clock.sleep,
      nowMs: clock.nowMs,
      nowIso: clock.nowIso,
    });

    expect(rawArtifact.abort_reason).toBe("consecutive_auth_errors");
    expect(rawArtifact.observations).toHaveLength(3);
    expect(bracketsArtifact.abort_reason).toBe("consecutive_auth_errors");
  });

  it("aborts after 3 consecutive exhausted HTTP 429 rate-limit responses while respecting >=2500ms cooldown", async () => {
    const clock = createFakeClock();
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async () => {
      clock.advance(50);
      return new Response(JSON.stringify({ error: "Rate limited" }), {
        status: 429,
        headers: { "content-type": "application/json" },
      });
    });

    const { rawArtifact } = await runSpike02AExperiment({
      sweepsPlanned: 6,
      maxRetries: 1,
      fetchImpl: mockFetch,
      sleep: clock.sleep,
      nowMs: clock.nowMs,
      nowIso: clock.nowIso,
    });

    expect(rawArtifact.abort_reason).toBe("consecutive_rate_limits");
    expect(rawArtifact.observations).toHaveLength(3);
    // 3 observations * (1 initial + 1 retry) = 6 HTTP attempts.
    expect(rawArtifact.total_http_attempts).toBe(6);
    expect(clock.sleepCalls.every((ms) => ms >= 2_500)).toBe(true);
  });

  it("aborts immediately on unexpected non-empty transaction payload (schema_or_security_anomaly)", async () => {
    const clock = createFakeClock();
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          inAmount: "100000000",
          outAmount: "5500000",
          router: "jupiterz",
          transaction: "Aaq+UnexpectedUnsignedTx==",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const { rawArtifact } = await runSpike02AExperiment({
      sweepsPlanned: 6,
      fetchImpl: mockFetch,
      sleep: clock.sleep,
      nowMs: clock.nowMs,
      nowIso: clock.nowIso,
    });

    expect(rawArtifact.abort_reason).toBe("schema_or_security_anomaly");
    expect(rawArtifact.observations).toHaveLength(1);
    expect(rawArtifact.observations[0]!.data_completeness).toBe("invalid");
  });

  it("aborts when overall error rate exceeds 25% after >= 10 observations", async () => {
    const clock = createFakeClock();
    let idx = 0;

    // 10 observations: indices 0, 3, 6 fail (HTTP 400 -> 3/10 = 30% > 25%, never 3 consecutive).
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const current = idx++;
      clock.advance(50);
      if (current === 0 || current === 3 || current === 6) {
        return new Response(JSON.stringify({ error: "Bad request" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      const amount = new URL(String(input)).searchParams.get("amount")!;
      return makeQuoteResponse({
        inAmount: amount,
        outAmount: ((BigInt(amount) * 55n) / 1_000n).toString(),
      });
    });

    const { rawArtifact } = await runSpike02AExperiment({
      sweepsPlanned: 6,
      maxRetries: 0,
      fetchImpl: mockFetch,
      sleep: clock.sleep,
      nowMs: clock.nowMs,
      nowIso: clock.nowIso,
    });

    expect(rawArtifact.abort_reason).toBe("excessive_error_rate");
    expect(rawArtifact.observations).toHaveLength(10);
  });

  it("enforces the hard HTTP attempt ceiling (never exceeding hardMaxHttpAttempts even with retries)", async () => {
    const clock = createFakeClock();
    let httpCallCount = 0;

    // Every quote fails 503 twice then succeeds on 3rd attempt (3 attempts per quote).
    // With hardMaxHttpAttempts = 10, at most 10 total HTTP calls can ever be made.
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      httpCallCount += 1;
      clock.advance(50);
      if (httpCallCount % 3 !== 0) {
        return new Response(JSON.stringify({ error: "Transient 503" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }
      const amount = new URL(String(input)).searchParams.get("amount")!;
      return makeQuoteResponse({
        inAmount: amount,
        outAmount: ((BigInt(amount) * 55n) / 1_000n).toString(),
      });
    });

    const { rawArtifact } = await runSpike02AExperiment({
      sweepsPlanned: 6,
      maxRetries: 2,
      hardMaxHttpAttempts: 10,
      fetchImpl: mockFetch,
      sleep: clock.sleep,
      nowMs: clock.nowMs,
      nowIso: clock.nowIso,
    });

    expect(rawArtifact.abort_reason).toBe("request_budget_reached");
    expect(rawArtifact.total_http_attempts).toBe(10);
    expect(httpCallCount).toBe(10);
  });

  it("blocks writes to preserved Spike 01 paths and writes isolated JSON/CSV artifacts cleanly", async () => {
    expect(() =>
      assertIsolatedSpike02AOutputPath("data/quotes.json"),
    ).toThrow(SecurityGuardrailError);
    expect(() =>
      assertIsolatedSpike02AOutputPath("data/quotes.csv"),
    ).toThrow(SecurityGuardrailError);
    expect(() =>
      assertIsolatedSpike02AOutputPath("reports/TECHNICAL_SPIKE_01.md"),
    ).toThrow(SecurityGuardrailError);

    const tempDir = mkdtempSync(join(tmpdir(), "exitiq-spike02a-"));
    try {
      const clock = createFakeClock();
      const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
        clock.advance(100);
        const amount = new URL(String(input)).searchParams.get("amount")!;
        return makeQuoteResponse({
          inAmount: amount,
          outAmount: ((BigInt(amount) * 55n) / 1_000n).toString(),
        });
      });

      const rawJsonPath = join(tempDir, "spike02a_quotes.json");
      const rawCsvPath = join(tempDir, "spike02a_quotes.csv");
      const bracketsJsonPath = join(tempDir, "spike02a_brackets.json");
      const bracketsCsvPath = join(tempDir, "spike02a_brackets.csv");

      const result = await runSpike02AExperiment({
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

      expect(rawCsv.split("\n")[0]).toBe(SPIKE02A_RAW_CSV_COLUMNS.join(","));
      expect(bracketsCsv.split("\n")[0]).toBe(
        SPIKE02A_BRACKETS_CSV_COLUMNS.join(","),
      );
      expect(
        serializeSpike02ARawObservationsToCsv(result.rawArtifact.observations),
      ).toBe(rawCsv);
      expect(
        serializeSpike02ABracketsToCsv(result.bracketsArtifact.brackets),
      ).toBe(bracketsCsv);
      expect(JSON.parse(readFileSync(rawJsonPath, "utf-8")).observations).toHaveLength(
        13,
      );
      expect(
        JSON.parse(readFileSync(bracketsJsonPath, "utf-8")).brackets,
      ).toHaveLength(6);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
