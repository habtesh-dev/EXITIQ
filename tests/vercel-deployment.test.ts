import { EventEmitter } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createVercelHandler } from "../api/[...route].js";
import {
  BROWSER_STORAGE_DISCLOSURE,
  createMvpServer,
} from "../src/mvp/server.js";
import {
  PhoenixPerpsClient,
  type PhoenixTransport,
} from "../src/perps/phoenix-client.js";
import { SPIKE02D_USDC_MINT } from "../src/schemas/spike02d.schema.js";

const FIXTURE_MARKETS = [
  {
    symbol: "SOL",
    assetId: 1,
    marketStatus: "active",
    metadata: { name: "Solana", assetClass: "crypto" },
    marketPubkey: "PhxSOLPerp111111111111111111111111111111111",
    tickSize: 0.01,
    baseLotsDecimals: 2,
    takerFee: 0.00035,
    makerFee: 0.00005,
    leverageTiers: [{ maxLeverage: 25, maxSizeBaseLots: 100000000 }],
    riskFactors: {
      maintenance: 50,
      maintenanceBps: 5000,
      backstop: 20,
      backstopBps: 2000,
      highRisk: 10,
      highRiskBps: 1000,
      upnl: 100,
      upnlBps: 10000,
      cancelOrder: 75,
      cancelOrderBps: 7500,
    },
    fundingIntervalSeconds: 3600,
    fundingPeriodSeconds: 28800,
    isolatedOnly: false,
    statsSnapshot: { slot: 478700001 },
  },
];

const FIXTURE_BOOK = {
  slot: 478700010,
  symbol: "SOL",
  bids: [
    [60.0, 1000],
    [59.98, 2500],
    [59.95, 5000],
  ],
  asks: [
    [60.02, 1000],
    [60.04, 2500],
    [60.07, 5000],
  ],
};

const FIXTURE_MARK = {
  slot: 478700011,
  symbol: "SOL",
  markPrice: { price: 60.01, slot: 478700011 },
};

const FIXTURE_FUNDING = {
  marketId: "SOL",
  symbol: "SOL",
  rates: [{ timestamp: 1796670000, fundingRatePercentage: "0.0012" }],
};

function createFixturePhoenixClient(): PhoenixPerpsClient {
  const transport: PhoenixTransport = async (url: URL) => {
    const p = url.pathname;
    if (p === "/v1/view/exchange/markets") {
      return { status: 200, bodyText: JSON.stringify(FIXTURE_MARKETS) };
    }
    if (p === "/v1/view/orderbook/SOL") {
      return { status: 200, bodyText: JSON.stringify(FIXTURE_BOOK) };
    }
    if (p === "/v1/market/SOL/mark-price") {
      return { status: 200, bodyText: JSON.stringify(FIXTURE_MARK) };
    }
    if (p === "/v1/funding/SOL/rates") {
      return { status: 200, bodyText: JSON.stringify(FIXTURE_FUNDING) };
    }
    return { status: 404, bodyText: JSON.stringify({ error: "Not found" }) };
  };
  return new PhoenixPerpsClient({ transport });
}

interface InvokeResponse {
  status: number;
  headers: Record<string, string>;
  bodyText: string;
}

async function invokeHandler(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
  params: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    body?: string;
    preParsedBody?: unknown;
    remoteAddress?: string;
  },
): Promise<InvokeResponse> {
  const reqEmitter = new EventEmitter() as EventEmitter &
    Partial<IncomingMessage> & { body?: unknown };
  reqEmitter.method = params.method;
  reqEmitter.url = params.url;
  reqEmitter.headers = Object.fromEntries(
    Object.entries(params.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
  );
  reqEmitter.socket = {
    remoteAddress: params.remoteAddress ?? "10.0.0.1",
  } as IncomingMessage["socket"];
  reqEmitter.complete = true;
  if (params.preParsedBody !== undefined) {
    Object.defineProperty(reqEmitter, "readableEnded", {
      value: true,
      configurable: true,
    });
    reqEmitter.body = params.preParsedBody;
  } else {
    Object.defineProperty(reqEmitter, "readableEnded", {
      value: false,
      configurable: true,
    });
  }

  let statusCode = 200;
  const responseHeaders: Record<string, string> = {};
  const chunks: Buffer[] = [];
  let ended = false;

  const res = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(code: number) {
      statusCode = code;
    },
    get writableEnded() {
      return ended;
    },
    destroyed: false,
    setHeader(name: string, value: string | number | readonly string[]) {
      responseHeaders[name.toLowerCase()] = Array.isArray(value)
        ? value.join(", ")
        : String(value);
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      ended = true;
    },
  } as unknown as ServerResponse;

  const task = handler(reqEmitter as unknown as IncomingMessage, res);

  if (params.preParsedBody === undefined) {
    queueMicrotask(() => {
      if (params.body !== undefined) {
        reqEmitter.emit("data", Buffer.from(params.body, "utf-8"));
      }
      reqEmitter.emit("end");
    });
  }

  await task;

  return {
    status: statusCode,
    headers: responseHeaders,
    bodyText: Buffer.concat(chunks).toString("utf-8"),
  };
}

describe("EXITIQ — Vercel Serverless Adapter, Stateless Storage & Security Regression Suite", () => {
  it("runs strictly stateless without creating or writing any SQLite files on disk", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "exitiq-vercel-stateless-"));
    try {
      const { bundle, handler } = createVercelHandler({
        dbPath: join(tempDir, "should_never_be_created.sqlite"),
        phoenixClient: createFixturePhoenixClient(),
      });

      expect(bundle.storageMode).toBe("stateless");
      expect(bundle.repository).toBeNull();

      // 1. /api/health explicitly discloses browser localStorage mode
      const health = await invokeHandler(handler, {
        method: "GET",
        url: "/api/health",
        headers: { "x-vercel-forwarded-for": "198.51.100.1" },
      });
      expect(health.status).toBe(200);
      const healthJson = JSON.parse(health.bodyText);
      expect(healthJson.storage_mode).toBe("BROWSER_LOCAL_STORAGE_DEMO");
      expect(healthJson.storage.server_persistence_enabled).toBe(false);
      expect(healthJson.storage.disclosure).toBe(BROWSER_STORAGE_DISCLOSURE);

      // 2. Live-shaped Perps assessment with ?save=1 succeeds with zero disk writes
      const perpsPost = await invokeHandler(handler, {
        method: "POST",
        url: "/api/perps/assessments?save=1",
        headers: {
          "content-type": "application/json",
          host: "exitiq-demo.vercel.app",
          origin: "https://exitiq-demo.vercel.app",
          "x-vercel-forwarded-for": "198.51.100.1",
        },
        body: JSON.stringify({
          symbol: "SOL",
          side: "long",
          notional_usd: 100000,
          leverage: 5,
        }),
      });
      expect(perpsPost.status).toBe(200);
      const perpsJson = JSON.parse(perpsPost.bodyText);
      expect(perpsJson.saved_snapshot.storage_mode).toBe(
        "BROWSER_LOCAL_STORAGE_DEMO",
      );
      expect(perpsJson.saved_snapshot.saved_id).toMatch(
        /^[0-9a-f-]{36}$/i,
      );

      // 3. GET /api/perps/assessments returns explicit stateless metadata
      const perpsList = await invokeHandler(handler, {
        method: "GET",
        url: "/api/perps/assessments",
        headers: { "x-vercel-forwarded-for": "198.51.100.1" },
      });
      expect(perpsList.status).toBe(200);
      const perpsListJson = JSON.parse(perpsList.bodyText);
      expect(perpsListJson.storage_mode).toBe("BROWSER_LOCAL_STORAGE_DEMO");
      expect(perpsListJson.server_persistence_enabled).toBe(false);
      expect(perpsListJson.assessments).toEqual([]);

      // 4. Simulated Spot POST /api/assessments succeeds without disk writes
      const spotPost = await invokeHandler(handler, {
        method: "POST",
        url: "/api/assessments",
        headers: {
          "content-type": "application/json",
          host: "exitiq-demo.vercel.app",
          origin: "https://exitiq-demo.vercel.app",
          "x-vercel-forwarded-for": "198.51.100.1",
        },
        body: JSON.stringify({
          pair_id: "jup_usdc",
          output_mint: SPIKE02D_USDC_MINT,
          position_size_human: "50000",
          sweeps: 5,
          scenario_profile: "calm_mixed_meta_routing",
        }),
      });
      expect(spotPost.status).toBe(201);
      const spotJson = JSON.parse(spotPost.bodyText);
      expect(spotJson.is_simulated).toBe(true);

      // 5. Historical Spike 02D archive loads cleanly in stateless mode
      const hist = await invokeHandler(handler, {
        method: "GET",
        url: "/api/research/spike02d",
        headers: { "x-vercel-forwarded-for": "198.51.100.1" },
      });
      expect(hist.status).toBe(200);
      const histJson = JSON.parse(hist.bodyText);
      expect(histJson.core_finding.total_http_200_responses).toBe(180);
      expect(histJson.core_finding.non_null_targets_via_top_maker).toBe(39);

      // 6. Verify ZERO files were created in tempDir
      expect(readdirSync(tempDir)).toEqual([]);

      await bundle.close();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("handles Vercel pre-parsed req.body and enforces 64 KiB body cap, same-origin checks, and forbidden execution blocks", async () => {
    const { bundle, handler } = createVercelHandler({
      phoenixClient: createFixturePhoenixClient(),
    });

    // Pre-parsed valid JSON object (Vercel Node runtime behavior)
    const okPreParsed = await invokeHandler(handler, {
      method: "POST",
      url: "/api/perps/assessments",
      headers: {
        "content-type": "application/json",
        host: "internal.vercel.local",
        "x-forwarded-host": "exitiq-preview.vercel.app",
        origin: "https://exitiq-preview.vercel.app",
        "x-vercel-forwarded-for": "203.0.113.5",
      },
      preParsedBody: {
        symbol: "SOL",
        side: "short",
        notional_usd: 50000,
        leverage: 5,
      },
    });
    expect(okPreParsed.status).toBe(200);
    expect(JSON.parse(okPreParsed.bodyText).position.side).toBe("short");

    // Pre-parsed oversized body (> 64 KiB) returns HTTP 413
    const hugePreParsed = await invokeHandler(handler, {
      method: "POST",
      url: "/api/perps/assessments",
      headers: {
        "content-type": "application/json",
        host: "exitiq-demo.vercel.app",
        origin: "https://exitiq-demo.vercel.app",
        "x-vercel-forwarded-for": "203.0.113.6",
      },
      preParsedBody: { symbol: "SOL", padding: "x".repeat(70_000) },
    });
    expect(hugePreParsed.status).toBe(413);

    // Cross-origin POST blocked with HTTP 403
    const crossOrigin = await invokeHandler(handler, {
      method: "POST",
      url: "/api/perps/assessments",
      headers: {
        "content-type": "application/json",
        host: "exitiq-demo.vercel.app",
        origin: "https://malicious.example",
        "x-vercel-forwarded-for": "203.0.113.7",
      },
      body: JSON.stringify({ symbol: "SOL", side: "long", notional_usd: 10000 }),
    });
    expect(crossOrigin.status).toBe(403);

    // Forbidden execution & wallet routes remain hard-blocked with HTTP 403
    for (const forbidden of ["/execute", "/wallet", "/sign", "/build", "/submit"]) {
      const blocked = await invokeHandler(handler, {
        method: "POST",
        url: forbidden,
        headers: { "x-vercel-forwarded-for": "203.0.113.8" },
      });
      expect(blocked.status).toBe(403);
    }

    await bundle.close();
  });

  it("isolates rate limits per x-vercel-forwarded-for client in Vercel mode while ignoring spoofed headers in local mode", async () => {
    const { bundle: vercelBundle, handler: vercelHandler } = createVercelHandler({
      phoenixClient: createFixturePhoenixClient(),
      rateLimit: {
        writeRule: { windowMs: 60_000, perIpMax: 1, globalMax: 10 },
        readRule: { windowMs: 60_000, perIpMax: 10, globalMax: 50 },
        trustProxy: false,
        trustVercelProxy: true,
      },
    });

    const reqBody = JSON.stringify({
      symbol: "SOL",
      side: "long",
      notional_usd: 50000,
    });

    // Client A first write succeeds, second write hits 429
    const a1 = await invokeHandler(vercelHandler, {
      method: "POST",
      url: "/api/perps/assessments",
      headers: {
        "content-type": "application/json",
        "x-vercel-forwarded-for": "198.51.100.10",
      },
      body: reqBody,
    });
    expect(a1.status).toBe(200);

    const a2 = await invokeHandler(vercelHandler, {
      method: "POST",
      url: "/api/perps/assessments",
      headers: {
        "content-type": "application/json",
        "x-vercel-forwarded-for": "198.51.100.10",
      },
      body: reqBody,
    });
    expect(a2.status).toBe(429);

    // Client B behind same proxy socket is NOT blocked by Client A
    const b1 = await invokeHandler(vercelHandler, {
      method: "POST",
      url: "/api/perps/assessments",
      headers: {
        "content-type": "application/json",
        "x-vercel-forwarded-for": "203.0.113.20",
      },
      body: reqBody,
    });
    expect(b1.status).toBe(200);

    // Local mode (default trustVercelProxy: false) MUST ignore spoofed x-vercel-forwarded-for
    const localBundle = createMvpServer({
      dbPath: ":memory:",
      phoenixClient: createFixturePhoenixClient(),
      rateLimit: {
        writeRule: { windowMs: 60_000, perIpMax: 1, globalMax: 10 },
      },
    });
    const l1 = await invokeHandler(localBundle.handleRequest, {
      method: "POST",
      url: "/api/perps/assessments",
      remoteAddress: "127.0.0.1",
      headers: {
        "content-type": "application/json",
        "x-vercel-forwarded-for": "198.51.100.10",
      },
      body: reqBody,
    });
    expect(l1.status).toBe(200);

    const l2 = await invokeHandler(localBundle.handleRequest, {
      method: "POST",
      url: "/api/perps/assessments",
      remoteAddress: "127.0.0.1",
      headers: {
        "content-type": "application/json",
        "x-vercel-forwarded-for": "203.0.113.99",
      },
      body: reqBody,
    });
    expect(l2.status).toBe(429);

    await vercelBundle.close();
    await localBundle.close();
  });

  it("validates vercel.json routing, historical data inclusion, timeout, security headers, and frontend disclosure string", () => {
    const projectRoot = resolve(process.cwd());
    const vercelConfig = JSON.parse(
      readFileSync(resolve(projectRoot, "vercel.json"), "utf-8"),
    );
    expect(vercelConfig.outputDirectory).toBe("public");
    expect(vercelConfig.functions["api/[...route].ts"].maxDuration).toBeGreaterThanOrEqual(30);
    expect(vercelConfig.functions["api/[...route].ts"].includeFiles).toBe(
      "data/spike02d_*.json",
    );

    const rewriteSources = vercelConfig.rewrites.map(
      (r: { source: string }) => r.source,
    );
    expect(rewriteSources).toContain("/api/:path*");
    expect(rewriteSources).toContain("/execute");
    expect(rewriteSources).toContain("/wallet");

    const allHeaders: Array<{ key: string; value: string }> =
      vercelConfig.headers[0].headers;
    const headerMap = new Map(allHeaders.map((h) => [h.key, h.value]));
    expect(headerMap.get("X-Frame-Options")).toBe("DENY");
    expect(headerMap.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headerMap.get("Content-Security-Policy")).toContain("default-src 'self'");

    const appJs = readFileSync(resolve(projectRoot, "public/app.js"), "utf-8");
    expect(appJs).toContain(BROWSER_STORAGE_DISCLOSURE);
    expect(appJs).toContain("exitiq_browser_perps_snapshots_v1");
    expect(appJs).toContain("exitiq_browser_spot_assessments_v1");
  });

  it("reports perps_live_api_enabled: true on GET /api/health while preserving all legacy Spot v0.1 fields in both stateless and local modes", async () => {
    const { bundle: statelessBundle, handler: statelessHandler } =
      createVercelHandler({
        phoenixClient: createFixturePhoenixClient(),
      });
    const localBundle = createMvpServer({
      dbPath: ":memory:",
      phoenixClient: createFixturePhoenixClient(),
    });

    try {
      const statelessHealth = await invokeHandler(statelessHandler, {
        method: "GET",
        url: "/api/health",
        headers: { "x-vercel-forwarded-for": "198.51.100.77" },
      });
      expect(statelessHealth.status).toBe(200);
      const sJson = JSON.parse(statelessHealth.bodyText);
      expect(sJson.status).toBe("ok");
      expect(sJson.perps_live_api_enabled).toBe(true);
      expect(sJson.modules).toEqual({
        perps: "LIVE_PHOENIX_REST",
        spot: "SIMULATED_MOCK_DATA",
        historical: "IMMUTABLE_ARCHIVE_02D",
      });
      expect(sJson.live_api_enabled).toBe(false);
      expect(sJson.data_source_mode).toBe("SIMULATED_MOCK_DATA");
      expect(sJson.is_simulated).toBe(true);
      expect(sJson.rpc_enabled).toBe(false);
      expect(sJson.wallet_enabled).toBe(false);
      expect(sJson.execution_enabled).toBe(false);
      expect(sJson.storage_mode).toBe("BROWSER_LOCAL_STORAGE_DEMO");
      expect(sJson.storage.disclosure).toBe(BROWSER_STORAGE_DISCLOSURE);

      const statelessHead = await invokeHandler(statelessHandler, {
        method: "HEAD",
        url: "/api/health",
        headers: { "x-vercel-forwarded-for": "198.51.100.77" },
      });
      expect(statelessHead.status).toBe(200);
      expect(statelessHead.bodyText).toBe("");
      expect(Number(statelessHead.headers["content-length"])).toBe(
        Buffer.byteLength(statelessHealth.bodyText),
      );

      const localHealth = await invokeHandler(localBundle.handleRequest, {
        method: "GET",
        url: "/api/health",
        remoteAddress: "127.0.0.1",
      });
      expect(localHealth.status).toBe(200);
      const lJson = JSON.parse(localHealth.bodyText);
      expect(lJson.status).toBe("ok");
      expect(lJson.perps_live_api_enabled).toBe(true);
      expect(lJson.modules).toEqual({
        perps: "LIVE_PHOENIX_REST",
        spot: "SIMULATED_MOCK_DATA",
        historical: "IMMUTABLE_ARCHIVE_02D",
      });
      expect(lJson.live_api_enabled).toBe(false);
      expect(lJson.data_source_mode).toBe("SIMULATED_MOCK_DATA");
      expect(lJson.is_simulated).toBe(true);
      expect(lJson.storage_mode).toBe("LOCAL_SQLITE_SNAPSHOTS");
      expect(lJson.storage.server_persistence_enabled).toBe(true);

      const localHead = await invokeHandler(localBundle.handleRequest, {
        method: "HEAD",
        url: "/api/health",
        remoteAddress: "127.0.0.1",
      });
      expect(localHead.status).toBe(200);
      expect(localHead.bodyText).toBe("");
      expect(Number(localHead.headers["content-length"])).toBe(
        Buffer.byteLength(localHealth.bodyText),
      );

      // Stateless mode rejects POST /api/perps/assessments/:id/save with HTTP 409
      const statelessEval = await invokeHandler(statelessHandler, {
        method: "POST",
        url: "/api/perps/assessments",
        headers: {
          "content-type": "application/json",
          host: "exitiq-demo.vercel.app",
          origin: "https://exitiq-demo.vercel.app",
          "x-vercel-forwarded-for": "198.51.100.78",
        },
        body: JSON.stringify({
          symbol: "SOL",
          side: "long",
          notional_usd: 50000,
          leverage: 5,
        }),
      });
      expect(statelessEval.status).toBe(200);
      const evalJson = JSON.parse(statelessEval.bodyText);
      expect(evalJson.assessment_id).toMatch(/^[0-9a-f-]{36}$/i);

      const statelessSaveById = await invokeHandler(statelessHandler, {
        method: "POST",
        url: `/api/perps/assessments/${evalJson.assessment_id}/save`,
        headers: {
          "content-type": "application/json",
          host: "exitiq-demo.vercel.app",
          origin: "https://exitiq-demo.vercel.app",
          "x-vercel-forwarded-for": "198.51.100.78",
        },
        body: JSON.stringify({}),
      });
      expect(statelessSaveById.status).toBe(409);
      const statelessSaveJson = JSON.parse(statelessSaveById.bodyText);
      expect(statelessSaveJson.storage_mode).toBe("BROWSER_LOCAL_STORAGE_DEMO");
    } finally {
      await statelessBundle.close();
      await localBundle.close();
    }
  });
});
