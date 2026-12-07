import type { IncomingMessage } from "node:http";

export interface SlidingWindowRule {
  windowMs: number;
  perIpMax: number;
  globalMax: number;
}

export type RateLimitBucket = "read" | "write";

export interface HttpRateLimiterOptions {
  /** Sliding-window limits for state-changing API requests (POST /api/assessments). */
  writeRule?: Partial<SlidingWindowRule>;
  /** Sliding-window limits for read-only API requests (GET/HEAD /api/*). */
  readRule?: Partial<SlidingWindowRule>;
  /** Maximum distinct client IP entries tracked per bucket (prevents memory exhaustion). */
  maxTrackedIps?: number;
  /**
   * Explicitly enable trusted-proxy IP extraction from X-Forwarded-For.
   * Defaults to FALSE: all forwarded headers are ignored unless enabled AND
   * the direct socket peer is listed in `trustedProxyIps`.
   */
  trustProxy?: boolean;
  /**
   * Explicitly enable Vercel edge-proxy client IP extraction from
   * `x-vercel-forwarded-for` / `x-forwarded-for` / `x-real-ip`.
   * Defaults to FALSE and MUST ONLY be enabled inside the Vercel serverless
   * adapter where Vercel's edge proxy sets these headers.
   */
  trustVercelProxy?: boolean;
  /** Direct socket peer IPs allowed to supply X-Forwarded-For when `trustProxy` is true. */
  trustedProxyIps?: readonly string[];
  /** Injectable clock for deterministic unit tests (defaults to Date.now). */
  nowMs?: () => number;
}

export interface RateLimitDecision {
  allowed: boolean;
  bucket: RateLimitBucket;
  clientIp: string;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  exceededScope: "ip" | "global" | null;
}

export const DEFAULT_WRITE_RATE_LIMIT: Readonly<SlidingWindowRule> =
  Object.freeze({
    windowMs: 60_000,
    perIpMax: 10,
    globalMax: 60,
  });

export const DEFAULT_READ_RATE_LIMIT: Readonly<SlidingWindowRule> =
  Object.freeze({
    windowMs: 60_000,
    perIpMax: 60,
    globalMax: 300,
  });

export const DEFAULT_MAX_TRACKED_IPS = 1_000;
export const DEFAULT_TRUSTED_PROXY_IPS: readonly string[] = Object.freeze([
  "127.0.0.1",
  "::1",
]);

const SWEEP_INTERVAL_CALLS = 64;
const SAFE_IP_TOKEN_REGEX = /^[0-9a-fA-F:.]{2,64}$/;

function validateRule(
  base: Readonly<SlidingWindowRule>,
  override?: Partial<SlidingWindowRule>,
): SlidingWindowRule {
  const windowMs = override?.windowMs ?? base.windowMs;
  const perIpMax = override?.perIpMax ?? base.perIpMax;
  const globalMax = override?.globalMax ?? base.globalMax;

  if (!Number.isInteger(windowMs) || windowMs < 1_000) {
    throw new RangeError(
      `Rate limit windowMs must be an integer >= 1000 (got ${String(windowMs)})`,
    );
  }
  if (!Number.isInteger(perIpMax) || perIpMax < 1) {
    throw new RangeError(
      `Rate limit perIpMax must be an integer >= 1 (got ${String(perIpMax)})`,
    );
  }
  if (!Number.isInteger(globalMax) || globalMax < 1) {
    throw new RangeError(
      `Rate limit globalMax must be an integer >= 1 (got ${String(globalMax)})`,
    );
  }

  return { windowMs, perIpMax, globalMax };
}

export function normalizeIpAddress(raw: string | undefined | null): string {
  if (!raw) return "local-in-process";
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "local-in-process";
  if (trimmed.startsWith("::ffff:")) {
    return trimmed.slice("::ffff:".length);
  }
  return trimmed;
}

function pruneSortedTimestamps(timestamps: number[], cutoffMs: number): void {
  let dropCount = 0;
  while (dropCount < timestamps.length && timestamps[dropCount]! <= cutoffMs) {
    dropCount++;
  }
  if (dropCount > 0) {
    timestamps.splice(0, dropCount);
  }
}

interface BucketState {
  rule: SlidingWindowRule;
  globalTimestamps: number[];
  ipTimestamps: Map<string, number[]>;
  callsSinceSweep: number;
}

/**
 * Bounded in-memory sliding-window HTTP rate limiter supporting per-IP and
 * global limits, deterministic expiry cleanup, bounded client-IP storage, and
 * strict socket-peer IP extraction (ignoring forwarded headers by default).
 */
export class BoundedSlidingWindowRateLimiter {
  private readonly buckets: Record<RateLimitBucket, BucketState>;
  private readonly maxTrackedIps: number;
  private readonly trustProxy: boolean;
  private readonly trustVercelProxy: boolean;
  private readonly trustedProxySet: Set<string>;
  private readonly nowMs: () => number;

  constructor(options: HttpRateLimiterOptions = {}) {
    const maxTrackedIps = options.maxTrackedIps ?? DEFAULT_MAX_TRACKED_IPS;
    if (!Number.isInteger(maxTrackedIps) || maxTrackedIps < 1) {
      throw new RangeError(
        `maxTrackedIps must be an integer >= 1 (got ${String(maxTrackedIps)})`,
      );
    }

    this.maxTrackedIps = maxTrackedIps;
    this.trustProxy = options.trustProxy === true;
    this.trustVercelProxy = options.trustVercelProxy === true;
    this.trustedProxySet = new Set(
      (options.trustedProxyIps ?? DEFAULT_TRUSTED_PROXY_IPS).map((ip) =>
        normalizeIpAddress(ip),
      ),
    );
    this.nowMs = options.nowMs ?? (() => Date.now());

    this.buckets = {
      write: {
        rule: validateRule(DEFAULT_WRITE_RATE_LIMIT, options.writeRule),
        globalTimestamps: [],
        ipTimestamps: new Map<string, number[]>(),
        callsSinceSweep: 0,
      },
      read: {
        rule: validateRule(DEFAULT_READ_RATE_LIMIT, options.readRule),
        globalTimestamps: [],
        ipTimestamps: new Map<string, number[]>(),
        callsSinceSweep: 0,
      },
    };
  }

  /**
   * Resolves the client IP strictly from the TCP socket peer unless
   * `trustProxy: true` is explicitly configured AND the direct socket peer
   * is in `trustedProxyIps`. Arbitrary client-supplied headers can never be
   * used to spoof or bypass rate limits.
   */
  public resolveClientIp(req: IncomingMessage): string {
    if (this.trustVercelProxy) {
      const vercelHeader = req.headers["x-vercel-forwarded-for"];
      const xffHeader = req.headers["x-forwarded-for"];
      const realIpHeader = req.headers["x-real-ip"];
      const candidateRaw =
        (Array.isArray(vercelHeader) ? vercelHeader[0] : vercelHeader) ||
        (Array.isArray(xffHeader) ? xffHeader[0] : xffHeader) ||
        (Array.isArray(realIpHeader) ? realIpHeader[0] : realIpHeader);
      if (candidateRaw && candidateRaw.trim().length > 0) {
        const firstHop = candidateRaw
          .split(",")
          .map((part) => normalizeIpAddress(part))
          .find((part) => part.length > 0 && SAFE_IP_TOKEN_REGEX.test(part));
        if (firstHop) {
          return firstHop;
        }
      }
    }

    const peerIp = normalizeIpAddress(req.socket?.remoteAddress);
    if (!this.trustProxy || !this.trustedProxySet.has(peerIp)) {
      return peerIp;
    }

    const rawXff = req.headers["x-forwarded-for"];
    const xffHeader = Array.isArray(rawXff) ? rawXff.join(",") : rawXff;
    if (!xffHeader || xffHeader.trim().length === 0) {
      return peerIp;
    }

    // Walk right-to-left to select the rightmost hop not belonging to a trusted proxy,
    // preventing clients from spoofing the leftmost X-Forwarded-For entry.
    const hops = xffHeader
      .split(",")
      .map((part) => normalizeIpAddress(part))
      .filter((part) => part.length > 0 && SAFE_IP_TOKEN_REGEX.test(part));

    for (let i = hops.length - 1; i >= 0; i--) {
      const candidate = hops[i]!;
      if (!this.trustedProxySet.has(candidate)) {
        return candidate;
      }
    }

    return hops[0] ?? peerIp;
  }

  public pruneExpired(bucketName: RateLimitBucket, now: number = this.nowMs()): void {
    const bucket = this.buckets[bucketName];
    const cutoff = now - bucket.rule.windowMs;
    pruneSortedTimestamps(bucket.globalTimestamps, cutoff);

    for (const [ip, timestamps] of bucket.ipTimestamps.entries()) {
      pruneSortedTimestamps(timestamps, cutoff);
      if (timestamps.length === 0) {
        bucket.ipTimestamps.delete(ip);
      }
    }
    bucket.callsSinceSweep = 0;
  }

  public consume(
    bucketName: RateLimitBucket,
    req: IncomingMessage,
  ): RateLimitDecision {
    const clientIp = this.resolveClientIp(req);
    return this.consumeForIp(bucketName, clientIp);
  }

  public consumeForIp(
    bucketName: RateLimitBucket,
    clientIp: string,
  ): RateLimitDecision {
    const now = this.nowMs();
    const bucket = this.buckets[bucketName];
    const { windowMs, perIpMax, globalMax } = bucket.rule;
    const cutoff = now - windowMs;

    bucket.callsSinceSweep += 1;
    pruneSortedTimestamps(bucket.globalTimestamps, cutoff);

    const existing = bucket.ipTimestamps.get(clientIp);
    if (existing) {
      pruneSortedTimestamps(existing, cutoff);
      if (existing.length === 0) {
        bucket.ipTimestamps.delete(clientIp);
      }
    }

    // Deterministic periodic cleanup & pre-eviction sweep when approaching capacity.
    if (
      bucket.callsSinceSweep >= SWEEP_INTERVAL_CALLS ||
      (!bucket.ipTimestamps.has(clientIp) &&
        bucket.ipTimestamps.size >= this.maxTrackedIps)
    ) {
      this.pruneExpired(bucketName, now);
    }

    const activeIpTimestamps = bucket.ipTimestamps.get(clientIp) ?? [];
    const globalExceeded = bucket.globalTimestamps.length >= globalMax;
    const ipExceeded = activeIpTimestamps.length >= perIpMax;

    if (globalExceeded || ipExceeded) {
      let waitMs = 1_000;
      if (globalExceeded && bucket.globalTimestamps.length > 0) {
        waitMs = Math.max(waitMs, bucket.globalTimestamps[0]! + windowMs - now);
      }
      if (ipExceeded && activeIpTimestamps.length > 0) {
        waitMs = Math.max(waitMs, activeIpTimestamps[0]! + windowMs - now);
      }
      const retryAfterSeconds = Math.max(1, Math.ceil(waitMs / 1_000));
      return {
        allowed: false,
        bucket: bucketName,
        clientIp,
        limit: ipExceeded ? perIpMax : globalMax,
        remaining: 0,
        retryAfterSeconds,
        exceededScope: ipExceeded ? "ip" : "global",
      };
    }

    // Enforce strict upper bound on tracked client IPs by evicting oldest-idle key.
    if (
      !bucket.ipTimestamps.has(clientIp) &&
      bucket.ipTimestamps.size >= this.maxTrackedIps
    ) {
      const oldestKey = bucket.ipTimestamps.keys().next().value;
      if (oldestKey !== undefined) {
        bucket.ipTimestamps.delete(oldestKey);
      }
    }

    // Refresh Map insertion order (LRU) for active client IP.
    bucket.ipTimestamps.delete(clientIp);
    activeIpTimestamps.push(now);
    bucket.ipTimestamps.set(clientIp, activeIpTimestamps);
    bucket.globalTimestamps.push(now);

    const remaining = Math.max(
      0,
      Math.min(
        perIpMax - activeIpTimestamps.length,
        globalMax - bucket.globalTimestamps.length,
      ),
    );

    return {
      allowed: true,
      bucket: bucketName,
      clientIp,
      limit: perIpMax,
      remaining,
      retryAfterSeconds: 0,
      exceededScope: null,
    };
  }

  public getTrackedIpCount(bucketName: RateLimitBucket): number {
    return this.buckets[bucketName].ipTimestamps.size;
  }

  public getConfig(): {
    write: Readonly<SlidingWindowRule>;
    read: Readonly<SlidingWindowRule>;
    maxTrackedIps: number;
    trustProxy: boolean;
  } {
    return {
      write: { ...this.buckets.write.rule },
      read: { ...this.buckets.read.rule },
      maxTrackedIps: this.maxTrackedIps,
      trustProxy: this.trustProxy,
    };
  }
}
