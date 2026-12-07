import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runSimulatedMvpAssessment } from "../src/mvp/assessment-service.js";
import {
  MvpAssessmentRepository,
  assertIsolatedMvpDbPath,
} from "../src/mvp/database.js";
import { loadHistoricalSpike02DArchive } from "../src/mvp/historical-02d.js";
import { BoundedSlidingWindowRateLimiter } from "../src/mvp/http-rate-limit.js";
import {
  DEFAULT_SERVER_HEADERS_TIMEOUT_MS,
  DEFAULT_SERVER_KEEP_ALIVE_TIMEOUT_MS,
  DEFAULT_SERVER_MAX_HEADERS_COUNT,
  DEFAULT_SERVER_REQUEST_TIMEOUT_MS,
  createMvpServer,
  type MvpServerBundle,
} from "../src/mvp/server.js";
import {
  assertSupportedNodeVersion,
  parsePort,
  parsePositiveIntEnv,
} from "../src/mvp/start-server.js";
import { SecurityGuardrailError } from "../src/providers/jupiter.js";
import { SPIKE02D_USDC_MINT } from "../src/schemas/spike02d.schema.js";

const PROJECT_ROOT = resolve(process.cwd());

async function invokeRequest(
  bundle: MvpServerBundle,
  params: {
    method?: string;
    url: string;
    headers?: Record<string, string>;
    remoteAddress?: string;
    body?: unknown;
  },
): Promise<{
  status: number;
  headers: Record<string, string>;
  text: string;
  json: () => unknown;
}> {
  const req = new EventEmitter() as IncomingMessage;
  req.method = params.method ?? "GET";
  req.url = params.url;
  req.headers = {};
  for (const [k, v] of Object.entries(params.headers ?? {})) {
    req.headers[k.toLowerCase()] = v;
  }
  if (params.body !== undefined && req.headers["content-type"] === undefined) {
    req.headers["content-type"] = "application/json";
  }
  Object.defineProperty(req, "socket", {
    value: { remoteAddress: params.remoteAddress ?? "127.0.0.1" },
    configurable: true,
  });
  req.destroy = () => req;

  const resHeaders: Record<string, string> = {};
  const chunks: Buffer[] = [];
  let statusCode = 200;

  const res = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(val: number) {
      statusCode = val;
    },
    setHeader(key: string, value: string | number) {
      resHeaders[key.toLowerCase()] = String(value);
    },
    end(data?: string | Buffer) {
      if (data !== undefined) {
        chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
      }
    },
  } as unknown as ServerResponse;

  const handlePromise = bundle.handleRequest(req, res);
  if (params.body !== undefined) {
    const raw =
      typeof params.body === "string"
        ? params.body
        : JSON.stringify(params.body);
    queueMicrotask(() => {
      req.emit("data", Buffer.from(raw, "utf-8"));
      req.emit("end");
    });
  }
  await handlePromise;

  const text = Buffer.concat(chunks).toString("utf-8");
  return {
    status: statusCode,
    headers: resHeaders,
    text,
    json: () => JSON.parse(text),
  };
}

describe("EXITIQ Phase 2 — Offline Public-Demo Hardening & Polish", () => {
  it("enforces bounded sliding-window per-IP and global rate limits with Retry-After and expiry cleanup", async () => {
    let now = 1_700_000_000_000;
    const bundle = createMvpServer({
      dbPath: ":memory:",
      rateLimit: {
        nowMs: () => now,
        readRule: { windowMs: 10_000, perIpMax: 2, globalMax: 3 },
        writeRule: { windowMs: 10_000, perIpMax: 1, globalMax: 2 },
        maxTrackedIps: 3,
      },
    });

    try {
      // Client A: 2 reads allowed, 3rd returns 429 with Retry-After
      const r1 = await invokeRequest(bundle, {
        url: "/api/health",
        remoteAddress: "198.51.100.1",
      });
      expect(r1.status).toBe(200);
      expect(r1.headers["x-ratelimit-limit"]).toBe("2");
      expect(r1.headers["x-ratelimit-remaining"]).toBe("1");

      now += 2_000;
      const r2 = await invokeRequest(bundle, {
        url: "/api/health",
        remoteAddress: "198.51.100.1",
      });
      expect(r2.status).toBe(200);
      expect(r2.headers["x-ratelimit-remaining"]).toBe("0");

      const r3 = await invokeRequest(bundle, {
        url: "/api/health",
        remoteAddress: "198.51.100.1",
      });
      expect(r3.status).toBe(429);
      expect(Number(r3.headers["retry-after"])).toBe(8); // 10s - 2s elapsed
      expect((r3.json() as { scope: string }).scope).toBe("ip");

      // Client B uses the 3rd global read slot; Client C hits the global limit
      const b1 = await invokeRequest(bundle, {
        url: "/api/health",
        remoteAddress: "198.51.100.2",
      });
      expect(b1.status).toBe(200);

      const c1 = await invokeRequest(bundle, {
        url: "/api/health",
        remoteAddress: "198.51.100.3",
      });
      expect(c1.status).toBe(429);
      expect((c1.json() as { scope: string }).scope).toBe("global");
      expect(Number(c1.headers["retry-after"])).toBeGreaterThanOrEqual(1);

      // Advance clock past window -> expired entries clean up and requests succeed again
      now += 10_001;
      bundle.rateLimiter.pruneExpired("read", now);
      expect(bundle.rateLimiter.getTrackedIpCount("read")).toBe(0);

      // Verify bounded IP map never exceeds maxTrackedIps (3)
      const limiter = new BoundedSlidingWindowRateLimiter({
        nowMs: () => now,
        readRule: { windowMs: 60_000, perIpMax: 10, globalMax: 100 },
        maxTrackedIps: 3,
      });
      for (let i = 1; i <= 10; i++) {
        limiter.consumeForIp("read", `203.0.113.${i}`);
      }
      expect(limiter.getTrackedIpCount("read")).toBe(3);
    } finally {
      await bundle.close();
    }
  });

  it("never trusts X-Forwarded-For or client headers by default and resists leftmost XFF spoofing when trustProxy is enabled", async () => {
    const now = 1_700_000_000_000;

    // 1. Default mode (trustProxy: false): arbitrary forwarded headers CANNOT bypass per-IP limit
    const untrustedBundle = createMvpServer({
      dbPath: ":memory:",
      rateLimit: {
        nowMs: () => now,
        readRule: { windowMs: 60_000, perIpMax: 1, globalMax: 50 },
        trustProxy: false,
      },
    });
    try {
      const ok = await invokeRequest(untrustedBundle, {
        url: "/api/health",
        remoteAddress: "203.0.113.10",
        headers: {
          "x-forwarded-for": "1.1.1.1",
          "x-real-ip": "2.2.2.2",
          forwarded: "for=3.3.3.3",
        },
      });
      expect(ok.status).toBe(200);

      // Same peer changes all spoofed headers -> STILL blocked!
      const blocked = await invokeRequest(untrustedBundle, {
        url: "/api/health",
        remoteAddress: "203.0.113.10",
        headers: {
          "x-forwarded-for": "4.4.4.4",
          "x-real-ip": "5.5.5.5",
          forwarded: "for=6.6.6.6",
        },
      });
      expect(blocked.status).toBe(429);
    } finally {
      await untrustedBundle.close();
    }

    // 2. Explicit trusted-proxy mode: selects rightmost untrusted hop only when peer is trusted
    const trustedLimiter = new BoundedSlidingWindowRateLimiter({
      nowMs: () => now,
      readRule: { windowMs: 60_000, perIpMax: 1, globalMax: 50 },
      trustProxy: true,
      trustedProxyIps: ["127.0.0.1"],
    });

    const mkReq = (peer: string, xff?: string): IncomingMessage =>
      ({
        headers: xff ? { "x-forwarded-for": xff } : {},
        socket: { remoteAddress: peer },
      }) as unknown as IncomingMessage;

    // Untrusted peer sending XFF -> XFF ignored, peer IP used
    expect(
      trustedLimiter.resolveClientIp(mkReq("203.0.113.99", "198.51.100.7")),
    ).toBe("203.0.113.99");

    // Trusted proxy forwarding client that prepended spoofed leftmost IP -> rightmost real client IP selected
    expect(
      trustedLimiter.resolveClientIp(
        mkReq("127.0.0.1", "9.9.9.9, 198.51.100.42"),
      ),
    ).toBe("198.51.100.42");
    const first = trustedLimiter.consume(
      "read",
      mkReq("127.0.0.1", "9.9.9.9, 198.51.100.42"),
    );
    expect(first.allowed).toBe(true);

    // Changing spoofed leftmost IP cannot bypass rate limit for 198.51.100.42
    const spoofAttempt = trustedLimiter.consume(
      "read",
      mkReq("127.0.0.1", "8.8.8.8, 198.51.100.42"),
    );
    expect(spoofAttempt.allowed).toBe(false);
  });

  it("caches and freezes GET /api/research/spike02d once per server instance and supports HEAD", async () => {
    let loadCount = 0;
    const bundle = createMvpServer({
      dbPath: ":memory:",
      archiveLoader: () => {
        loadCount += 1;
        return loadHistoricalSpike02DArchive();
      },
    });

    try {
      for (let i = 0; i < 6; i++) {
        const res = await invokeRequest(bundle, {
          url: "/api/research/spike02d",
        });
        expect(res.status).toBe(200);
        const parsed = res.json() as {
          core_finding: { non_null_targets_via_top_maker: number };
        };
        expect(parsed.core_finding.non_null_targets_via_top_maker).toBe(39);
      }

      const headRes = await invokeRequest(bundle, {
        method: "HEAD",
        url: "/api/research/spike02d",
      });
      expect(headRes.status).toBe(200);
      expect(headRes.text).toBe("");
      expect(Number(headRes.headers["content-length"])).toBeGreaterThan(1_000);

      expect(loadCount).toBe(1);
      expect(Object.isFrozen(bundle.preloadHistoricalArchive())).toBe(true);
    } finally {
      await bundle.close();
    }
  });

  it("masks unexpected HTTP 500 internal errors with redacted server logs and enforces 413, 415, 403 Origin, HEAD, and OPTIONS", async () => {
    const loggedErrors: string[] = [];
    const failingBundle = createMvpServer({
      dbPath: ":memory:",
      archiveLoader: () => {
        throw new Error(
          "ENOENT C:\\private\\host\\path Authorization: Bearer supersecret999 token Bearer othersecret456",
        );
      },
      onServerError: (msg) => loggedErrors.push(msg),
    });

    try {
      const errRes = await invokeRequest(failingBundle, {
        url: "/api/research/spike02d",
      });
      expect(errRes.status).toBe(500);
      expect(errRes.json()).toEqual({ error: "Internal server error" });
      expect(errRes.text).not.toContain("private");
      expect(errRes.text).not.toContain("supersecret999");

      expect(loggedErrors).toHaveLength(1);
      expect(loggedErrors[0]).toContain("Authorization=[REDACTED]");
      expect(loggedErrors[0]).toContain("Bearer [REDACTED]");
      expect(loggedErrors[0]).not.toContain("supersecret999");
      expect(loggedErrors[0]).not.toContain("othersecret456");

      // 415 on non-JSON Content-Type (blocks text/plain cross-origin simple POSTs)
      const textPost = await invokeRequest(failingBundle, {
        method: "POST",
        url: "/api/assessments",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify({
          pair_id: "jup_usdc",
          output_mint: SPIKE02D_USDC_MINT,
          position_size_human: "50000",
        }),
      });
      expect(textPost.status).toBe(415);

      // 403 on foreign cross-origin POST
      const evilOriginPost = await invokeRequest(failingBundle, {
        method: "POST",
        url: "/api/assessments",
        headers: {
          host: "127.0.0.1:3000",
          origin: "https://evil.example",
          "content-type": "application/json",
        },
        body: {
          pair_id: "jup_usdc",
          output_mint: SPIKE02D_USDC_MINT,
          position_size_human: "50000",
        },
      });
      expect(evilOriginPost.status).toBe(403);

      // 201 on matching same-origin POST
      const sameOriginPost = await invokeRequest(failingBundle, {
        method: "POST",
        url: "/api/assessments",
        headers: {
          host: "127.0.0.1:3000",
          origin: "http://127.0.0.1:3000",
          "content-type": "application/json; charset=utf-8",
        },
        body: {
          pair_id: "jup_usdc",
          output_mint: SPIKE02D_USDC_MINT,
          position_size_human: "50000",
          sweeps: 3,
        },
      });
      expect(sameOriginPost.status).toBe(201);

      // 413 on > 64 KiB body
      const oversized = await invokeRequest(failingBundle, {
        method: "POST",
        url: "/api/assessments",
        headers: { "content-type": "application/json" },
        body: `{"pad":"${"A".repeat(70_000)}"}`,
      });
      expect(oversized.status).toBe(413);

      // HEAD /api/health and HEAD / return 200 with empty body
      const headHealth = await invokeRequest(failingBundle, {
        method: "HEAD",
        url: "/api/health",
      });
      expect(headHealth.status).toBe(200);
      expect(headHealth.text).toBe("");

      const headRoot = await invokeRequest(failingBundle, {
        method: "HEAD",
        url: "/",
      });
      expect(headRoot.status).toBe(200);
      expect(headRoot.text).toBe("");

      // OPTIONS returns 204 with Allow header and no wildcard CORS
      const optRes = await invokeRequest(failingBundle, {
        method: "OPTIONS",
        url: "/api/assessments",
      });
      expect(optRes.status).toBe(204);
      expect(optRes.headers["allow"]).toContain("POST");
      expect(optRes.headers["access-control-allow-origin"]).toBeUndefined();

      // Explicit HTTP server timeout hardening verified
      expect(failingBundle.server.requestTimeout).toBe(
        DEFAULT_SERVER_REQUEST_TIMEOUT_MS,
      );
      expect(failingBundle.server.headersTimeout).toBe(
        DEFAULT_SERVER_HEADERS_TIMEOUT_MS,
      );
      expect(failingBundle.server.keepAliveTimeout).toBe(
        DEFAULT_SERVER_KEEP_ALIVE_TIMEOUT_MS,
      );
      expect(failingBundle.server.maxHeadersCount).toBe(
        DEFAULT_SERVER_MAX_HEADERS_COUNT,
      );
    } finally {
      await failingBundle.close();
    }
  });

  it("hardens SQLite with WAL mode, busy_timeout, deterministic FIFO retention cap, and Spike 02D file protection", async () => {
    expect(() => assertIsolatedMvpDbPath("data/spike02d_jup_quotes.json")).toThrow(
      SecurityGuardrailError,
    );
    expect(() =>
      assertIsolatedMvpDbPath("data/spike02d_ray_brackets.json"),
    ).toThrow(SecurityGuardrailError);

    const tempDir = mkdtempSync(join(tmpdir(), "exitiq-phase2-db-"));
    const tempDb = join(tempDir, "test_wal.sqlite");
    const repo = new MvpAssessmentRepository(tempDb, {
      maxStoredAssessments: 3,
      busyTimeoutMs: 3_000,
    });

    try {
      expect(repo.getJournalMode()).toBe("wal");
      expect(repo.getBusyTimeoutMs()).toBe(3_000);
      expect(repo.getMaxStoredAssessments()).toBe(3);

      const savedIds: string[] = [];
      for (let i = 0; i < 5; i++) {
        const assessment = await runSimulatedMvpAssessment(
          {
            pair_id: "jup_usdc",
            output_mint: SPIKE02D_USDC_MINT,
            position_size_human: "50000",
            sweeps: 3,
            scenario_profile: "pure_non_rfq_amm",
            prng_seed: 100 + i,
          },
          { nowEpochMs: Date.parse("2026-12-06T02:00:00.000Z") + i * 60_000 },
        );
        repo.saveAssessment(assessment);
        savedIds.push(assessment.assessment_id);
      }

      // FIFO pruning keeps strictly the 3 newest assessments
      expect(repo.countAssessments()).toBe(3);
      const listed = repo.listAssessments();
      expect(listed.map((r) => r.assessment_id)).toEqual([
        savedIds[4],
        savedIds[3],
        savedIds[2],
      ]);
      expect(repo.getAssessmentById(savedIds[0]!)).toBeNull();
      expect(repo.getAssessmentById(savedIds[1]!)).toBeNull();
    } finally {
      repo.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("validates startup PORT, Node >= 22.5 version, env bounds, and frontend 3-state banner / error recovery hooks", () => {
    expect(parsePort(undefined)).toBe(3000);
    expect(parsePort("8080")).toBe(8080);
    expect(parsePort("65535")).toBe(65535);
    expect(() => parsePort("0")).toThrow(RangeError);
    expect(() => parsePort("65536")).toThrow(RangeError);
    expect(() => parsePort("abc")).toThrow(RangeError);
    expect(() => parsePort("3000.5")).toThrow(RangeError);

    expect(() => assertSupportedNodeVersion("22.5.0")).not.toThrow();
    expect(() => assertSupportedNodeVersion("25.9.0")).not.toThrow();
    expect(() => assertSupportedNodeVersion("20.18.0")).toThrow(/Node\.js >= 22\.5\.0/);
    expect(() => assertSupportedNodeVersion("22.4.9")).toThrow(/Node\.js >= 22\.5\.0/);

    expect(parsePositiveIntEnv(undefined, 10, "TEST_VAR")).toBe(10);
    expect(parsePositiveIntEnv("25", 10, "TEST_VAR")).toBe(25);
    expect(() => parsePositiveIntEnv("0", 10, "TEST_VAR")).toThrow(RangeError);

    const html = readFileSync(
      resolve(PROJECT_ROOT, "public/index.html"),
      "utf-8",
    );
    const js = readFileSync(resolve(PROJECT_ROOT, "public/app.js"), "utf-8");
    const pkg = JSON.parse(
      readFileSync(resolve(PROJECT_ROOT, "package.json"), "utf-8"),
    ) as { engines: { node: string } };

    expect(pkg.engines.node).toBe(">=22.5.0");
    expect(html).toContain('id="top-mode-banner"');
    expect(html).toContain('id="top-mode-badge"');
    expect(html).toContain("LIVE MARKET DATA: DISABLED (v0.1)");
    expect(html).toContain('id="global-error-banner"');
    expect(js).toContain("syncTopModeBanner");
    expect(js).toContain("loadHistoricalArchive");
    expect(js).toContain("Retry Archive Load");
    expect(js).toContain("Rate limit reached (HTTP 429)");
    expect(js).toContain("Copy Historical 02D Summary");
  });
});
