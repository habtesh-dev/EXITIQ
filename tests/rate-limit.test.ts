import { describe, expect, it, vi } from "vitest";
import {
  SOL_MINT,
  USDC_MINT,
  runQuoteValidationExperiment,
} from "../src/experiments/quote-validation.js";
import { JupiterQuoteClient } from "../src/providers/jupiter.js";
import {
  MIN_SEQUENTIAL_DELAY_MS,
  SequentialRateLimiter,
} from "../src/utils/rate-limit.js";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakeClock(startEpochMs = Date.parse("2026-12-05T14:00:00.000Z")) {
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

describe("SequentialRateLimiter — Measurement Integrity Audit", () => {
  it("enforces at least 2500 ms between completion of request N and start of request N+1", async () => {
    const clock = createFakeClock(10_000);
    const limiter = new SequentialRateLimiter({
      minIntervalMs: MIN_SEQUENTIAL_DELAY_MS,
      now: clock.nowMs,
      sleep: clock.sleep,
    });

    const events: Array<{ id: number; start: number; end: number }> = [];

    for (let i = 1; i <= 3; i++) {
      await limiter.schedule(async () => {
        const start = clock.nowMs();
        clock.advance(300); // Simulated HTTP work.
        const end = clock.nowMs();
        events.push({ id: i, start, end });
      });
    }

    expect(clock.sleepCalls).toEqual([2_500, 2_500]);
    expect(events[1]!.start - events[0]!.end).toBe(2_500);
    expect(events[2]!.start - events[1]!.end).toBe(2_500);
  });

  it("does not allow a slow request (> 2500 ms) to bypass the post-completion cooldown", async () => {
    const clock = createFakeClock(0);
    const limiter = new SequentialRateLimiter({
      minIntervalMs: MIN_SEQUENTIAL_DELAY_MS,
      now: clock.nowMs,
      sleep: clock.sleep,
    });

    const req1 = await limiter.scheduleWithTiming(async () => {
      clock.advance(4_200); // Slower than the 2500 ms cooldown.
      return "slow-first";
    });

    const req2 = await limiter.scheduleWithTiming(async () => {
      clock.advance(150);
      return "second";
    });

    expect(req1.startedAtMs).toBe(0);
    expect(req1.finishedAtMs).toBe(4_200);
    // Request 2 must start at 4200 + 2500 = 6700, NOT immediately at 4200.
    expect(req2.startedAtMs).toBe(6_700);
    expect(req2.cooldownSincePreviousMs).toBe(2_500);
    expect(req2.waitedMs).toBe(2_500);
    expect(clock.sleepCalls).toEqual([2_500]);
  });

  it("re-checks monotonic clock if sleep wakes up early so cooldown is never under-waited", async () => {
    let currentMs = 1_000;
    const sleepCalls: number[] = [];
    let wakeupCount = 0;

    const limiter = new SequentialRateLimiter({
      minIntervalMs: MIN_SEQUENTIAL_DELAY_MS,
      now: () => currentMs,
      sleep: async (ms) => {
        sleepCalls.push(ms);
        wakeupCount += 1;
        // Simulate OS timer tick firing 8 ms early on first sleep.
        if (wakeupCount === 1 && ms >= 2_500) {
          currentMs += ms - 8;
        } else {
          currentMs += ms;
        }
      },
    });

    const r1 = await limiter.scheduleWithTiming(async () => {
      currentMs += 100;
      return 1;
    });
    const r2 = await limiter.scheduleWithTiming(async () => {
      currentMs += 100;
      return 2;
    });

    expect(sleepCalls).toEqual([2_500, 8]);
    expect(r2.startedAtMs - r1.finishedAtMs).toBeGreaterThanOrEqual(2_500);
    expect(r2.cooldownSincePreviousMs).toBe(2_500);
  });

  it("guarantees zero overlapping requests even when scheduled concurrently", async () => {
    const clock = createFakeClock(0);
    const limiter = new SequentialRateLimiter({
      minIntervalMs: MIN_SEQUENTIAL_DELAY_MS,
      now: clock.nowMs,
      sleep: clock.sleep,
    });

    const gate1 = createDeferred<void>();
    const gate2 = createDeferred<void>();
    const gate3 = createDeferred<void>();

    let activeCount = 0;
    let maxActiveCount = 0;
    const timeline: Array<{ id: number; start: number; end: number }> = [];

    const makeTask = (id: number, gate: Deferred<void>, workMs: number) =>
      limiter.scheduleWithTiming(async () => {
        activeCount += 1;
        maxActiveCount = Math.max(maxActiveCount, activeCount);
        const start = clock.nowMs();
        await gate.promise;
        clock.advance(workMs);
        const end = clock.nowMs();
        activeCount -= 1;
        timeline.push({ id, start, end });
        return id;
      });

    // Fire all 3 concurrently before any resolves.
    const p1 = makeTask(1, gate1, 800);
    const p2 = makeTask(2, gate2, 3_100);
    const p3 = makeTask(3, gate3, 200);

    // Flush microtasks: only task 1 may be active.
    await Promise.resolve();
    expect(activeCount).toBe(1);

    gate1.resolve();
    const res1 = await p1;
    expect(res1.value).toBe(1);

    gate2.resolve();
    const res2 = await p2;
    expect(res2.value).toBe(2);

    gate3.resolve();
    const res3 = await p3;
    expect(res3.value).toBe(3);

    expect(maxActiveCount).toBe(1);
    expect(timeline.map((e) => e.id)).toEqual([1, 2, 3]);
    expect(timeline[1]!.start - timeline[0]!.end).toBeGreaterThanOrEqual(2_500);
    expect(timeline[2]!.start - timeline[1]!.end).toBeGreaterThanOrEqual(2_500);
  });

  it("still enforces post-completion cooldown after a rejecting task", async () => {
    const clock = createFakeClock(0);
    const limiter = new SequentialRateLimiter({
      minIntervalMs: MIN_SEQUENTIAL_DELAY_MS,
      now: clock.nowMs,
      sleep: clock.sleep,
    });

    await expect(
      limiter.schedule(async () => {
        clock.advance(500);
        throw new Error("simulated task failure");
      }),
    ).rejects.toThrow("simulated task failure");

    const next = await limiter.scheduleWithTiming(async () => {
      clock.advance(100);
      return "recovered";
    });

    expect(next.startedAtMs).toBe(3_000);
    expect(next.cooldownSincePreviousMs).toBe(2_500);
  });

  it("enforces >= 2500 ms cooldown across transient retries and honors larger Retry-After without double-sleeping", async () => {
    const clock = createFakeClock(Date.parse("2026-12-05T14:00:00.000Z"));
    const limiter = new SequentialRateLimiter({
      minIntervalMs: MIN_SEQUENTIAL_DELAY_MS,
      now: clock.nowMs,
      sleep: clock.sleep,
    });

    const attemptBounds: Array<{ start: number; end: number }> = [];
    let callNum = 0;

    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async () => {
      callNum += 1;
      const start = clock.nowMs();
      clock.advance(200);
      const end = clock.nowMs();
      attemptBounds.push({ start, end });

      if (callNum === 1) {
        // Retry-After = 4s (> 2.5s floor): must sleep exactly 4000 ms, not 4000 + 2500.
        return new Response(JSON.stringify({ error: "Too many requests" }), {
          status: 429,
          headers: { "retry-after": "4", "content-type": "application/json" },
        });
      }
      if (callNum === 2) {
        // 503 with no Retry-After and small retryBaseDelayMs: must still wait >= 2500 ms (exponential 5000 ms for retryIndex 1).
        return new Response(JSON.stringify({ error: "Unavailable" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          inputMint: SOL_MINT,
          outputMint: USDC_MINT,
          inAmount: "100000000",
          outAmount: "5525182",
          router: "jupiterz",
          feeBps: 2,
          priceImpact: -0.018,
          routePlan: [],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const client = new JupiterQuoteClient({
      fetchImpl: mockFetch,
      rateLimiter: limiter,
      maxRetries: 2,
      // Intentionally tiny base delay: limiter policy must still floor every retry >= 2500 ms.
      retryBaseDelayMs: 10,
      nowMs: clock.nowMs,
      nowIso: clock.nowIso,
    });

    const result = await client.getReadOnlyQuoteWithTiming({
      inputMint: SOL_MINT,
      outputMint: USDC_MINT,
      amount: "100000000",
    });

    expect(result.attemptCount).toBe(3);
    expect(result.observation.http_status).toBe(200);
    // Attempt 1 -> Attempt 2: Retry-After=4s (4000 ms), no double-sleep.
    expect(attemptBounds[1]!.start - attemptBounds[0]!.end).toBe(4_000);
    // Attempt 2 -> Attempt 3: exponential with minDelayMs=2500 -> 2500 * 2^1 = 5000 ms.
    expect(attemptBounds[2]!.start - attemptBounds[1]!.end).toBe(5_000);
    expect(clock.sleepCalls).toEqual([4_000, 5_000]);
  });

  it("records explicit request_started_at_utc, response_received_at_utc, request_duration_ms, and cooldown_before_next_request_ms", async () => {
    const startEpoch = Date.parse("2026-12-05T14:00:00.000Z");
    const clock = createFakeClock(startEpoch);
    const limiter = new SequentialRateLimiter({
      minIntervalMs: MIN_SEQUENTIAL_DELAY_MS,
      now: clock.nowMs,
      sleep: clock.sleep,
    });

    const durations = [400, 3_000, 250];
    let index = 0;

    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      const parsed = new URL(String(url));
      const amount = parsed.searchParams.get("amount") ?? "100000000";
      const d = durations[index++]!;
      clock.advance(d);
      return new Response(
        JSON.stringify({
          inputMint: SOL_MINT,
          outputMint: USDC_MINT,
          inAmount: amount,
          outAmount: String((BigInt(amount) * 55n) / 1000n),
          router: "jupiterz",
          feeBps: 2,
          priceImpact: -0.01,
          routePlan: [],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const client = new JupiterQuoteClient({
      fetchImpl: mockFetch,
      rateLimiter: limiter,
      nowMs: clock.nowMs,
      nowIso: clock.nowIso,
    });

    const artifact = await runQuoteValidationExperiment({
      client,
      nowIso: clock.nowIso,
    });

    const [obs1, obs2, obs3] = artifact.observations;

    // Obs 1: starts at 0 ms, ends at 400 ms, cooldown 2500 ms before Obs 2.
    expect(obs1!.request_started_at_utc).toBe("2026-12-05T14:00:00.000Z");
    expect(obs1!.response_received_at_utc).toBe("2026-12-05T14:00:00.400Z");
    expect(obs1!.request_duration_ms).toBe(400);
    expect(obs1!.cooldown_before_next_request_ms).toBe(2_500);

    // Obs 2: slow request (3000 ms), starts at 2900 ms, ends at 5900 ms, cooldown 2500 ms before Obs 3.
    expect(obs2!.request_started_at_utc).toBe("2026-12-05T14:00:02.900Z");
    expect(obs2!.response_received_at_utc).toBe("2026-12-05T14:00:05.900Z");
    expect(obs2!.request_duration_ms).toBe(3_000);
    expect(obs2!.cooldown_before_next_request_ms).toBe(2_500);

    // Obs 3: starts at 8400 ms, ends at 8650 ms, final observation has null cooldown.
    expect(obs3!.request_started_at_utc).toBe("2026-12-05T14:00:08.400Z");
    expect(obs3!.response_received_at_utc).toBe("2026-12-05T14:00:08.650Z");
    expect(obs3!.request_duration_ms).toBe(250);
    expect(obs3!.cooldown_before_next_request_ms).toBeNull();
  });

  it("sets response_received_at_utc to null on network failure without inventing a response timestamp", async () => {
    const clock = createFakeClock(Date.parse("2026-12-05T14:10:00.000Z"));
    const limiter = new SequentialRateLimiter({
      minIntervalMs: MIN_SEQUENTIAL_DELAY_MS,
      now: clock.nowMs,
      sleep: clock.sleep,
    });

    const mockFetch = vi.fn<typeof fetch>().mockImplementation(async () => {
      clock.advance(75);
      throw new TypeError("fetch failed");
    });

    const client = new JupiterQuoteClient({
      fetchImpl: mockFetch,
      rateLimiter: limiter,
      maxRetries: 0,
      nowMs: clock.nowMs,
      nowIso: clock.nowIso,
    });

    const obs = await client.getReadOnlyQuote({
      inputMint: SOL_MINT,
      outputMint: USDC_MINT,
      amount: "100000000",
    });

    expect(obs.request_started_at_utc).toBe("2026-12-05T14:10:00.000Z");
    expect(obs.response_received_at_utc).toBeNull();
    expect(obs.request_duration_ms).toBe(75);
    expect(obs.cooldown_before_next_request_ms).toBeNull();
    expect(obs.data_completeness).toBe("error");
  });
});
