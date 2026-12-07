import { describe, expect, it, vi } from "vitest";
import {
  SOL_DECIMALS,
  SOL_MINT,
  TEST_AMOUNTS_BASE_UNITS,
  USDC_DECIMALS,
  USDC_MINT,
  runQuoteValidationExperiment,
  serializeObservationsToCsv,
} from "../src/experiments/quote-validation.js";
import {
  JUPITER_SWAP_V2_ORDER_ENDPOINT,
  JupiterQuoteClient,
} from "../src/providers/jupiter.js";
import {
  JupiterOrderResponseSchema,
  computeImpliedRate,
  computeRateDeltaBps,
  formatBaseUnits,
} from "../src/schemas/jupiter.schema.js";
import {
  MIN_SEQUENTIAL_DELAY_MS,
  SequentialRateLimiter,
  parseRetryAfterMs,
} from "../src/utils/rate-limit.js";

function createJsonResponse(
  body: unknown,
  init?: { status?: number; headers?: Record<string, string> },
): Response {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  return new Response(payload, {
    status: init?.status ?? 200,
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
}

function createFastClient(
  fetchImpl: typeof fetch,
  overrides?: Partial<ConstructorParameters<typeof JupiterQuoteClient>[0]>,
): JupiterQuoteClient {
  let virtualTime = 0;
  return new JupiterQuoteClient({
    endpoint: JUPITER_SWAP_V2_ORDER_ENDPOINT,
    fetchImpl,
    maxRetries: 2,
    retryBaseDelayMs: 10,
    rateLimiter: new SequentialRateLimiter({
      minIntervalMs: MIN_SEQUENTIAL_DELAY_MS,
      now: () => virtualTime,
      sleep: async (ms) => {
        virtualTime += ms;
      },
    }),
    nowMs: () => virtualTime,
    nowIso: () => "2026-12-05T14:00:00.000Z",
    ...overrides,
  });
}

describe("Jupiter Swap API V2 Quote Validation", () => {
  it("validates a complete quote response and preserves unknown provider fields safely", async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      createJsonResponse({
        inputMint: SOL_MINT,
        outputMint: USDC_MINT,
        inAmount: "1000000000",
        outAmount: "145230000",
        router: "metis",
        feeBps: 4,
        priceImpact: -0.012,
        routePlan: [
          {
            percent: 100,
            bps: 10000,
            swapInfo: {
              ammKey: "58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2",
              label: "Raydium CLMM",
              inputMint: SOL_MINT,
              outputMint: USDC_MINT,
              inAmount: "1000000000",
              outAmount: "145230000",
            },
          },
        ],
        transaction: null,
        requestId: "req_abc123",
        slippageBps: 50,
        swapType: "aggregator",
      }),
    );

    const client = createFastClient(mockFetch);
    const obs = await client.getReadOnlyQuote({
      inputMint: SOL_MINT,
      outputMint: USDC_MINT,
      amount: "1000000000",
    });

    expect(obs.http_status).toBe(200);
    expect(obs.data_completeness).toBe("complete");
    expect(obs.provider_error).toBeNull();
    expect(obs.input_amount_base_units).toBe("1000000000");
    expect(obs.output_amount_base_units).toBe("145230000");
    expect(obs.router).toBe("metis");
    expect(obs.fee_bps).toBe(4);
    expect(obs.price_impact).toBe("-0.012");
    expect(obs.route_plan).toHaveLength(1);
    expect(obs.unknown_fields).toEqual({
      transaction: null,
      requestId: "req_abc123",
      slippageBps: 50,
      swapType: "aggregator",
    });
  });

  it("classifies responses missing optional fields as partial without inventing values", async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      createJsonResponse({
        inAmount: "100000000",
        outAmount: "14525000",
        router: "jupiterz",
        transaction: null,
      }),
    );

    const client = createFastClient(mockFetch);
    const obs = await client.getReadOnlyQuote({
      inputMint: SOL_MINT,
      outputMint: USDC_MINT,
      amount: "100000000",
    });

    expect(obs.http_status).toBe(200);
    expect(obs.data_completeness).toBe("partial");
    expect(obs.output_amount_base_units).toBe("14525000");
    expect(obs.router).toBe("jupiterz");
    expect(obs.fee_bps).toBeNull();
    expect(obs.price_impact).toBeNull();
    expect(obs.route_plan).toBeNull();
    expect(obs.provider_error).toBeNull();
  });

  describe("malformed and missing field rejection", () => {
    const invalidPayloads: Array<{ name: string; payload: unknown }> = [
      {
        name: "missing outAmount",
        payload: { inAmount: "100000000", router: "metis" },
      },
      {
        name: "missing inAmount",
        payload: { outAmount: "14500000", router: "metis" },
      },
      {
        name: "missing router",
        payload: { inAmount: "100000000", outAmount: "14500000" },
      },
      {
        name: "empty router",
        payload: { inAmount: "100000000", outAmount: "14500000", router: "   " },
      },
      {
        name: "non-integer decimal outAmount",
        payload: {
          inAmount: "100000000",
          outAmount: "14.5",
          router: "metis",
        },
      },
      {
        name: "negative outAmount",
        payload: {
          inAmount: "100000000",
          outAmount: "-14500000",
          router: "metis",
        },
      },
      {
        name: "zero outAmount",
        payload: {
          inAmount: "100000000",
          outAmount: "0",
          router: "metis",
        },
      },
      {
        name: "numeric (non-string) outAmount",
        payload: {
          inAmount: "100000000",
          outAmount: 14500000,
          router: "metis",
        },
      },
      {
        name: "invalid feeBps (negative)",
        payload: {
          inAmount: "100000000",
          outAmount: "14500000",
          router: "metis",
          feeBps: -5,
        },
      },
      {
        name: "invalid feeBps (float)",
        payload: {
          inAmount: "100000000",
          outAmount: "14500000",
          router: "metis",
          feeBps: 1.5,
        },
      },
      {
        name: "non-numeric priceImpact string",
        payload: {
          inAmount: "100000000",
          outAmount: "14500000",
          router: "metis",
          priceImpact: "not-a-number",
        },
      },
      {
        name: "non-empty transaction returned despite omitting taker",
        payload: {
          inAmount: "100000000",
          outAmount: "14500000",
          router: "metis",
          transaction: "Aaq+UnsignedBase64Payload==",
        },
      },
      {
        name: "non-object JSON array",
        payload: [{ inAmount: "100000000", outAmount: "14500000" }],
      },
    ];

    it.each(invalidPayloads)(
      "rejects $name without retrying or inventing values",
      async ({ payload }) => {
        const mockFetch = vi
          .fn<typeof fetch>()
          .mockResolvedValue(createJsonResponse(payload));

        const client = createFastClient(mockFetch);
        const obs = await client.getReadOnlyQuote({
          inputMint: SOL_MINT,
          outputMint: USDC_MINT,
          amount: "100000000",
        });

        // Must never retry validation failures.
        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(obs.http_status).toBe(200);
        expect(obs.data_completeness).toBe("invalid");
        expect(obs.output_amount_base_units).toBeNull();
        expect(obs.router).toBeNull();
        expect(obs.fee_bps).toBeNull();
        expect(obs.price_impact).toBeNull();
        expect(obs.route_plan).toBeNull();
        expect(obs.provider_error).toContain("Validation failed");
      },
    );

    it("rejects mismatched echoed inputMint, outputMint, or inAmount", async () => {
      const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse({
          inputMint: SOL_MINT,
          outputMint: USDC_MINT,
          inAmount: "999999999",
          outAmount: "14500000",
          router: "metis",
        }),
      );

      const client = createFastClient(mockFetch);
      const obs = await client.getReadOnlyQuote({
        inputMint: SOL_MINT,
        outputMint: USDC_MINT,
        amount: "100000000",
      });

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(obs.data_completeness).toBe("invalid");
      expect(obs.output_amount_base_units).toBeNull();
      expect(obs.provider_error).toContain("does not match requested amount");
    });

    it("rejects invalid non-JSON body without retrying", async () => {
      const mockFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response("<html>502?</html>", { status: 200 }));

      const client = createFastClient(mockFetch);
      const obs = await client.getReadOnlyQuote({
        inputMint: SOL_MINT,
        outputMint: USDC_MINT,
        amount: "100000000",
      });

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(obs.data_completeness).toBe("invalid");
      expect(obs.provider_error).toContain("Malformed JSON");
    });
  });

  describe("retry bounds, HTTP errors, timeouts, and size limits", () => {
    it("retries transient HTTP 429/503 responses up to maxRetries and succeeds", async () => {
      const mockFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          createJsonResponse(
            { error: "Rate limited" },
            { status: 429, headers: { "retry-after": "1" } },
          ),
        )
        .mockResolvedValueOnce(
          createJsonResponse({ error: "Upstream unavailable" }, { status: 503 }),
        )
        .mockResolvedValueOnce(
          createJsonResponse({
            inAmount: "100000000",
            outAmount: "14500000",
            router: "metis",
          }),
        );

      const client = createFastClient(mockFetch, { maxRetries: 2 });
      const obs = await client.getReadOnlyQuote({
        inputMint: SOL_MINT,
        outputMint: USDC_MINT,
        amount: "100000000",
      });

      expect(mockFetch).toHaveBeenCalledTimes(3);
      expect(obs.http_status).toBe(200);
      expect(obs.output_amount_base_units).toBe("14500000");
      expect(obs.data_completeness).toBe("partial");
    });

    it("does not retry non-transient HTTP 401 or 400 errors", async () => {
      const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse(
          { message: "Unauthorized: missing or invalid x-api-key" },
          { status: 401 },
        ),
      );

      const client = createFastClient(mockFetch, { maxRetries: 2 });
      const obs = await client.getReadOnlyQuote({
        inputMint: SOL_MINT,
        outputMint: USDC_MINT,
        amount: "100000000",
      });

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(obs.http_status).toBe(401);
      expect(obs.data_completeness).toBe("error");
      expect(obs.output_amount_base_units).toBeNull();
      expect(obs.provider_error).toContain("HTTP 401");
    });

    it("enforces bounded request timeout and records timeout error", async () => {
      const mockFetch = vi.fn<typeof fetch>().mockImplementation(
        (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              const err = new Error("The operation was aborted");
              err.name = "AbortError";
              reject(err);
            });
          }),
      );

      const client = createFastClient(mockFetch, {
        timeoutMs: 25,
        maxRetries: 0,
      });

      const obs = await client.getReadOnlyQuote({
        inputMint: SOL_MINT,
        outputMint: USDC_MINT,
        amount: "100000000",
      });

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(obs.http_status).toBeNull();
      expect(obs.data_completeness).toBe("error");
      expect(obs.provider_error).toContain("timed out");
    });

    it("rejects responses exceeding maxResponseBytes without retrying", async () => {
      const hugeBody = JSON.stringify({
        inAmount: "100000000",
        outAmount: "14500000",
        router: "metis",
        padding: "x".repeat(4_096),
      });
      const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
        new Response(hugeBody, {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

      const client = createFastClient(mockFetch, {
        maxResponseBytes: 512,
        maxRetries: 2,
      });

      const obs = await client.getReadOnlyQuote({
        inputMint: SOL_MINT,
        outputMint: USDC_MINT,
        amount: "100000000",
      });

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(obs.data_completeness).toBe("invalid");
      expect(obs.output_amount_base_units).toBeNull();
      expect(obs.provider_error).toContain("exceeded maximum allowed size");
    });
  });

  describe("sequential rate limiting and experiment orchestration", () => {
    it("enforces at least 2500 ms between sequential requests", async () => {
      let virtualClock = 1_000;
      const sleepDurations: number[] = [];
      const requestStartTimes: number[] = [];

      const limiter = new SequentialRateLimiter({
        minIntervalMs: 500, // Should be clamped up to 2500 ms floor.
        now: () => virtualClock,
        sleep: async (ms) => {
          sleepDurations.push(ms);
          virtualClock += ms;
        },
      });

      expect(limiter.getMinIntervalMs()).toBe(MIN_SEQUENTIAL_DELAY_MS);

      const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (url) => {
        requestStartTimes.push(virtualClock);
        virtualClock += 120; // Simulate 120 ms network roundtrip.
        const parsedUrl = new URL(String(url));
        const amount = parsedUrl.searchParams.get("amount") ?? "0";
        return createJsonResponse({
          inputMint: SOL_MINT,
          outputMint: USDC_MINT,
          inAmount: amount,
          outAmount: String((BigInt(amount) * 145n) / 1000n),
          router: "metis",
          feeBps: 4,
          priceImpact: -0.01,
          routePlan: [],
        });
      });

      const client = new JupiterQuoteClient({
        fetchImpl: mockFetch,
        rateLimiter: limiter,
        nowMs: () => virtualClock,
        nowIso: () => "2026-12-05T14:00:00.000Z",
      });

      const artifact = await runQuoteValidationExperiment({ client });

      expect(artifact.observations).toHaveLength(3);
      expect(
        artifact.observations.map((o) => o.input_amount_base_units),
      ).toEqual([...TEST_AMOUNTS_BASE_UNITS]);
      expect(sleepDurations).toEqual([2_500, 2_500]);
      expect(requestStartTimes[1]! - requestStartTimes[0]!).toBeGreaterThanOrEqual(
        2_500,
      );
      expect(requestStartTimes[2]! - requestStartTimes[1]!).toBeGreaterThanOrEqual(
        2_500,
      );
      // Verify request_duration_ms reflects actual HTTP roundtrip (120 ms),
      // excluding the 2500 ms local rate-limiter cooldown.
      expect(artifact.observations.map((o) => o.request_duration_ms)).toEqual([
        120, 120, 120,
      ]);
    });

    it("parses Retry-After header values safely with upper bound", () => {
      expect(parseRetryAfterMs("3", 15_000)).toBe(3_000);
      expect(parseRetryAfterMs("600", 15_000)).toBe(15_000);
      expect(parseRetryAfterMs("invalid", 15_000)).toBeNull();
      expect(parseRetryAfterMs(null, 15_000)).toBeNull();
    });
  });

  describe("decimal-safe integer arithmetic and CSV serialization", () => {
    it("formats base units and computes implied rates with exact BigInt math", () => {
      expect(formatBaseUnits("100000000", SOL_DECIMALS, true)).toBe("0.1");
      expect(formatBaseUnits("1000000000", SOL_DECIMALS, true)).toBe("1");
      expect(formatBaseUnits("10000000000", SOL_DECIMALS, true)).toBe("10");
      expect(formatBaseUnits("145230000", USDC_DECIMALS, false)).toBe(
        "145.230000",
      );

      // 1000000000 lamports (1 SOL) -> 145230000 micro-USDC (145.23 USDC)
      expect(
        computeImpliedRate({
          inputAmountBaseUnits: "1000000000",
          outputAmountBaseUnits: "145230000",
          inputDecimals: SOL_DECIMALS,
          outputDecimals: USDC_DECIMALS,
          precision: 6,
        }),
      ).toBe("145.230000");

      // Compare 0.1 SOL -> 14.50 USDC (145.00/SOL) vs 10 SOL -> 1448.55 USDC (144.855/SOL)
      // Delta = (144.855 - 145.00) / 145.00 * 10000 = -10.00 bps
      expect(
        computeRateDeltaBps({
          referenceIn: "100000000",
          referenceOut: "14500000",
          comparisonIn: "10000000000",
          comparisonOut: "1448550000",
          precision: 2,
        }),
      ).toBe("-10.00");
    });

    it("serializes observations to valid CSV without inventing values for nulls", () => {
      const csv = serializeObservationsToCsv([
        {
          observation_id: "11111111-1111-4111-8111-111111111111",
          timestamp_utc: "2026-12-05T14:00:00.142Z",
          request_started_at_utc: "2026-12-05T14:00:00.000Z",
          response_received_at_utc: "2026-12-05T14:00:00.142Z",
          request_duration_ms: 142,
          cooldown_before_next_request_ms: 2500,
          input_mint: SOL_MINT,
          output_mint: USDC_MINT,
          input_amount_base_units: "100000000",
          output_amount_base_units: null,
          router: null,
          fee_bps: null,
          fee_mint: null,
          other_amount_threshold: null,
          price_impact: null,
          route_plan: null,
          accounting_observations: [],
          http_status: 401,
          provider_error: 'HTTP 401: "Unauthorized", missing key',
          data_completeness: "error",
          unknown_fields: {},
        },
      ]);

      const lines = csv.trim().split("\n");
      expect(lines).toHaveLength(2);
      expect(lines[0]).toContain(
        "observation_id,timestamp_utc,request_started_at_utc,response_received_at_utc,request_duration_ms,cooldown_before_next_request_ms",
      );
      expect(lines[1]).toContain(
        '"HTTP 401: ""Unauthorized"", missing key",error,',
      );
      // Null output_amount, router, fee_bps, fee_mint, other_amount_threshold, price_impact, route_plan, accounting_observations stay empty.
      expect(lines[1]).toContain(",142,2500,");
      expect(lines[1]).toContain(",100000000,,,,,,,,,401,");
    });

    it("accepts Zod schema directly for valid Jupiter V2 order payload", () => {
      const result = JupiterOrderResponseSchema.safeParse({
        inAmount: "100000000",
        outAmount: "15000000",
        router: "metis",
      });
      expect(result.success).toBe(true);
    });
  });

  describe("quote and fee accounting audit (including observed 10 SOL discrepancy)", () => {
    it("preserves top-level outAmount as quoted output and records the observed 10 SOL routePlan discrepancy neutrally", async () => {
      // Exact payload structure observed in Technical Spike 01 Observation 3 (10 SOL, router=metis, ZeroFi).
      const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse({
          inputMint: SOL_MINT,
          outputMint: USDC_MINT,
          inAmount: "10000000000",
          outAmount: "553229429",
          router: "metis",
          feeBps: 2,
          feeMint: SOL_MINT,
          otherAmountThreshold: "553229429",
          priceImpact: -0.07103475909254978,
          platformFee: {
            feeBps: 2,
            feeMint: SOL_MINT,
          },
          routePlan: [
            {
              swapInfo: {
                ammKey: "7DyH4hFA9KY2Uf3ZC2fUGP9ATsLqAEq3pUpyJPA2Mjft",
                label: "ZeroFi",
                inputMint: SOL_MINT,
                outputMint: USDC_MINT,
                inAmount: "10000000000",
                outAmount: "553340097",
              },
              percent: 100,
              bps: 10000,
              usdValue: 552.9118852681472,
            },
          ],
          transaction: null,
          taker: null,
          inUsdValue: 553.3049240880204,
          outUsdValue: 552.9118852681472,
        }),
      );

      const client = createFastClient(mockFetch);
      const obs = await client.getReadOnlyQuote({
        inputMint: SOL_MINT,
        outputMint: USDC_MINT,
        amount: "10000000000",
      });

      // Top-level outAmount is preserved verbatim as the provider's quoted output (fee NEVER subtracted twice).
      expect(obs.output_amount_base_units).toBe("553229429");
      expect(obs.fee_bps).toBe(2);
      expect(obs.fee_mint).toBe(SOL_MINT);
      expect(obs.other_amount_threshold).toBe("553229429");
      expect(obs.price_impact).toBe("-0.07103475909254978");

      // Implied rate uses top-level outAmount directly, without re-applying feeBps.
      expect(
        computeImpliedRate({
          inputAmountBaseUnits: obs.input_amount_base_units,
          outputAmountBaseUnits: obs.output_amount_base_units!,
          inputDecimals: SOL_DECIMALS,
          outputDecimals: USDC_DECIMALS,
          precision: 6,
        }),
      ).toBe("55.322943");

      // Discrepancy between top-level outAmount (553229429) and routePlan[0].swapInfo.outAmount (553340097)
      // is preserved as a separate neutral observation without claiming gross/net or fee deduction currency.
      expect(obs.accounting_observations).toHaveLength(1);
      expect(obs.accounting_observations[0]).toMatchObject({
        kind: "route_plan_output_mismatch",
        top_level_out_amount_base_units: "553229429",
        compared_amount_base_units: "553340097",
        observed_difference_base_units: "110668",
        observed_difference_bps: "2.00",
      });
      expect(obs.accounting_observations[0]!.detail).toContain(
        "without assuming gross/net semantics or deduction currency",
      );
    });

    it("records zero routePlan discrepancy when routePlan outAmount equals top-level outAmount (observed 1 SOL jupiterz quote)", async () => {
      const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse({
          inputMint: SOL_MINT,
          outputMint: USDC_MINT,
          inAmount: "1000000000",
          outAmount: "55336590",
          router: "jupiterz",
          feeBps: 2,
          feeMint: SOL_MINT,
          otherAmountThreshold: "55336590",
          priceImpact: 0.17711946236883458,
          platformFee: {
            feeBps: 2,
            feeMint: SOL_MINT,
          },
          routePlan: [
            {
              swapInfo: {
                ammKey: "5g1mPDQMYUc7ic4DwaSGHkvgdykbFZsjiswR8eKfdn8E",
                label: "JupiterZ",
                inputMint: SOL_MINT,
                outputMint: USDC_MINT,
                inAmount: "1000000000",
                outAmount: "55336590",
              },
              percent: 100,
              bps: 10000,
              usdValue: 55.30482779362503,
            },
          ],
          transaction: null,
          taker: null,
        }),
      );

      const client = createFastClient(mockFetch);
      const obs = await client.getReadOnlyQuote({
        inputMint: SOL_MINT,
        outputMint: USDC_MINT,
        amount: "1000000000",
      });

      expect(obs.output_amount_base_units).toBe("55336590");
      expect(obs.price_impact).toBe("0.17711946236883458");
      expect(obs.accounting_observations).toEqual([]);
    });

    it("sums only terminal outputMint hops in multi-hop routes and records platformFee/otherAmountThreshold discrepancies separately", async () => {
      const intermediateMint = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
      const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
        createJsonResponse({
          inputMint: SOL_MINT,
          outputMint: USDC_MINT,
          inAmount: "1000000000",
          outAmount: "55000000",
          router: "metis",
          feeBps: 2,
          feeMint: SOL_MINT,
          platformFee: {
            feeBps: 5,
            feeMint: USDC_MINT,
          },
          otherAmountThreshold: "54725000",
          priceImpact: -0.05,
          routePlan: [
            {
              swapInfo: {
                label: "Raydium",
                inputMint: SOL_MINT,
                outputMint: intermediateMint,
                inAmount: "1000000000",
                outAmount: "55010000",
              },
              percent: 100,
            },
            {
              swapInfo: {
                label: "Whirlpool",
                inputMint: intermediateMint,
                outputMint: USDC_MINT,
                inAmount: "55010000",
                outAmount: "55000000",
              },
              percent: 100,
            },
          ],
          transaction: null,
        }),
      );

      const client = createFastClient(mockFetch);
      const obs = await client.getReadOnlyQuote({
        inputMint: SOL_MINT,
        outputMint: USDC_MINT,
        amount: "1000000000",
      });

      // Top-level outAmount matches terminal hop (55000000), so no route_plan_output_mismatch.
      expect(obs.output_amount_base_units).toBe("55000000");
      expect(
        obs.accounting_observations.map((entry) => entry.kind),
      ).toEqual(["fee_metadata_mismatch", "other_amount_threshold_mismatch"]);
      expect(obs.accounting_observations[1]).toMatchObject({
        observed_difference_base_units: "-275000",
        observed_difference_bps: "-50.00",
      });
    });
  });
});
