/**
 * Sequential rate-limiting and bounded transient-retry utilities.
 *
 * Enforces a minimum inter-request cooldown (default & floor: 2500 ms) between
 * the completion of request N and the start of request N+1, and strictly
 * serializes execution so overlapping requests cannot occur.
 */

export const MIN_SEQUENTIAL_DELAY_MS = 2_500;
export const DEFAULT_MAX_RETRIES = 2;
export const MAX_ALLOWED_RETRIES = 3;
export const DEFAULT_RETRY_BASE_DELAY_MS = 2_500;
export const MAX_RETRY_DELAY_MS = 15_000;

export const TRANSIENT_HTTP_STATUSES = new Set<number>([
  408, // Request Timeout
  429, // Too Many Requests
  500, // Internal Server Error
  502, // Bad Gateway
  503, // Service Unavailable
  504, // Gateway Timeout
]);

export interface RateLimiterOptions {
  /** Minimum cooldown in milliseconds between completion of task N and start of task N+1. */
  minIntervalMs?: number;
  /**
   * When true (default), enforces the 2500 ms safety floor even if a smaller
   * value is requested. Set to false only in unit tests with injected clocks.
   */
  enforceSafetyFloor?: boolean;
  /** Monotonic clock in milliseconds (injectable for deterministic testing). */
  now?: () => number;
  /** Sleep function in milliseconds (injectable for deterministic testing). */
  sleep?: (ms: number) => Promise<void>;
}

export interface ScheduleOptions {
  /**
   * Optional per-call minimum cooldown in milliseconds (e.g., retry backoff or
   * HTTP Retry-After). The limiter always enforces `Math.max(minIntervalMs, minDelayMs)`.
   */
  minDelayMs?: number;
}

export interface ScheduledExecutionResult<T> {
  /** Task return value. */
  value: T;
  /** Monotonic timestamp (ms) immediately before the task began executing. */
  startedAtMs: number;
  /** Monotonic timestamp (ms) immediately after the task settled. */
  finishedAtMs: number;
  /**
   * Exact monotonic elapsed time (ms) between the completion of the previous
   * scheduled task and the start of this task, or `null` for the first task.
   */
  cooldownSincePreviousMs: number | null;
  /** Total monotonic time (ms) spent sleeping inside the limiter for this task. */
  waitedMs: number;
}

export function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function isTransientHttpStatus(status: number): boolean {
  return TRANSIENT_HTTP_STATUSES.has(status);
}

/**
 * Parses an HTTP Retry-After header (delta-seconds or HTTP-date) into a
 * bounded delay in milliseconds. Returns null if absent or invalid.
 */
export function parseRetryAfterMs(
  headerValue: string | null,
  maxDelayMs: number = MAX_RETRY_DELAY_MS,
  nowEpochMs: number = Date.now(),
): number | null {
  if (!headerValue) {
    return null;
  }

  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) {
      return null;
    }
    return Math.min(seconds * 1_000, maxDelayMs);
  }

  const parsedDateMs = Date.parse(trimmed);
  if (Number.isNaN(parsedDateMs)) {
    return null;
  }

  const deltaMs = parsedDateMs - nowEpochMs;
  if (deltaMs <= 0) {
    return 0;
  }
  return Math.min(deltaMs, maxDelayMs);
}

/**
 * Computes bounded exponential backoff delay while respecting a minimum
 * interval floor and optional Retry-After header.
 */
export function computeRetryDelayMs(
  retryIndex: number,
  options?: {
    baseDelayMs?: number;
    minDelayMs?: number;
    maxDelayMs?: number;
    retryAfterMs?: number | null;
  },
): number {
  const minDelayMs = Math.max(options?.minDelayMs ?? 0, 0);
  const baseDelayMs = Math.max(
    options?.baseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS,
    minDelayMs,
  );
  const maxDelayMs = Math.max(
    options?.maxDelayMs ?? MAX_RETRY_DELAY_MS,
    baseDelayMs,
  );
  const exponential = baseDelayMs * 2 ** Math.max(0, retryIndex);
  const boundedExponential = Math.min(exponential, maxDelayMs);

  if (
    options?.retryAfterMs !== null &&
    options?.retryAfterMs !== undefined &&
    Number.isFinite(options.retryAfterMs) &&
    options.retryAfterMs > 0
  ) {
    return Math.min(
      Math.max(boundedExponential, options.retryAfterMs, minDelayMs),
      maxDelayMs,
    );
  }

  return Math.max(boundedExponential, minDelayMs);
}

/**
 * Serializes asynchronous operations and guarantees at least `minIntervalMs`
 * elapses between the completion of one operation and the start of the next.
 *
 * Uses a re-checking wait loop so early timer wakeups (e.g., OS timer tick
 * quantization) cannot violate the cooldown invariant.
 */
export class SequentialRateLimiter {
  private readonly minIntervalMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private queue: Promise<void> = Promise.resolve();
  private lastFinishedAtMs: number | null = null;

  constructor(options: RateLimiterOptions = {}) {
    const enforceSafetyFloor = options.enforceSafetyFloor ?? true;
    const requested = options.minIntervalMs ?? MIN_SEQUENTIAL_DELAY_MS;
    if (!Number.isFinite(requested) || requested < 0) {
      throw new RangeError("minIntervalMs must be a finite non-negative number");
    }
    this.minIntervalMs = enforceSafetyFloor
      ? Math.max(requested, MIN_SEQUENTIAL_DELAY_MS)
      : requested;
    this.now = options.now ?? (() => performance.now());
    this.sleep = options.sleep ?? defaultSleep;
  }

  public getMinIntervalMs(): number {
    return this.minIntervalMs;
  }

  public getLastFinishedAtMs(): number | null {
    return this.lastFinishedAtMs;
  }

  /**
   * Queues `task` to execute strictly sequentially after any prior scheduled
   * task and after the required post-completion cooldown has elapsed,
   * returning both the result and exact monotonic timing metadata.
   */
  public scheduleWithTiming<T>(
    task: () => Promise<T>,
    options?: ScheduleOptions,
  ): Promise<ScheduledExecutionResult<T>> {
    const requestedMinDelay = options?.minDelayMs ?? 0;
    if (!Number.isFinite(requestedMinDelay) || requestedMinDelay < 0) {
      return Promise.reject(
        new RangeError("minDelayMs must be a finite non-negative number"),
      );
    }

    const requiredCooldownMs = Math.max(this.minIntervalMs, requestedMinDelay);

    const run = async (): Promise<ScheduledExecutionResult<T>> => {
      let waitedMs = 0;

      if (this.lastFinishedAtMs !== null) {
        const waitStartMs = this.now();
        // Loop until monotonic clock proves the full cooldown has elapsed,
        // protecting against early setTimeout wakeups.
        while (true) {
          const beforeSleepMs = this.now();
          const elapsed = beforeSleepMs - this.lastFinishedAtMs;
          const remaining = requiredCooldownMs - elapsed;
          if (remaining <= 0) {
            break;
          }
          await this.sleep(remaining);
          const afterSleepMs = this.now();
          // Guard against synthetic tests with a non-advancing mock clock.
          if (afterSleepMs <= beforeSleepMs) {
            break;
          }
        }
        waitedMs = Math.max(0, this.now() - waitStartMs);
      }

      const startedAtMs = this.now();
      const cooldownSincePreviousMs =
        this.lastFinishedAtMs !== null
          ? Math.max(0, startedAtMs - this.lastFinishedAtMs)
          : null;

      try {
        const value = await task();
        const finishedAtMs = this.now();
        this.lastFinishedAtMs = finishedAtMs;
        return {
          value,
          startedAtMs,
          finishedAtMs,
          cooldownSincePreviousMs,
          waitedMs,
        };
      } catch (error) {
        this.lastFinishedAtMs = this.now();
        throw error;
      }
    };

    const resultPromise = this.queue.then(run, run);
    // Keep the internal chain settled even if a scheduled task rejects.
    this.queue = resultPromise.then(
      () => undefined,
      () => undefined,
    );
    return resultPromise;
  }

  /**
   * Queues `task` to execute strictly sequentially after any prior scheduled
   * task and after the minimum inter-request cooldown has elapsed.
   */
  public async schedule<T>(
    task: () => Promise<T>,
    options?: ScheduleOptions,
  ): Promise<T> {
    const result = await this.scheduleWithTiming(task, options);
    return result.value;
  }
}
