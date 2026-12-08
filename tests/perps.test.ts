import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { createMvpServer } from "../src/mvp/server.js";
import {
  evaluatePerpsExitResilience,
  walkOrderBookForClose,
} from "../src/perps/exit-engine.js";
import {
  PhoenixPerpsClient,
  PhoenixUpstreamError,
  assertReadOnlyPhoenixEndpoint,
  type PhoenixTransport,
} from "../src/perps/phoenix-client.js";
import {
  PERPS_EXECUTION_DISCLAIMER,
  PERPS_MARGIN_DISCLAIMER,
  PERPS_STRESS_DISCLAIMER,
  PerpsExitAssessmentRequestSchema,
} from "../src/perps/phoenix.schema.js";
import { SecurityGuardrailError } from "../src/providers/jupiter.js";

const MOCK_MARKETS_PAYLOAD = [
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
    statsSnapshot: { slot: 478289870 },
  },
  {
    symbol: "JUP",
    assetId: 2,
    marketStatus: "active",
    metadata: { name: "Jupiter", assetClass: "crypto" },
    marketPubkey: "PhxJUPPerp111111111111111111111111111111111",
    tickSize: 0.0001,
    baseLotsDecimals: -2,
    takerFee: 0.00035,
    makerFee: 0.00005,
    leverageTiers: [{ maxLeverage: 10, maxSizeBaseLots: 50000000 }],
    riskFactors: {
      maintenance: 50,
      maintenanceBps: 5000,
      backstop: 20,
      backstopBps: 2000,
      highRisk: 10,
      highRiskBps: 1000,
      cancelOrder: 75,
      cancelOrderBps: 7500,
    },
    fundingIntervalSeconds: 3600,
    fundingPeriodSeconds: 28800,
    isolatedOnly: false,
    statsSnapshot: { slot: 478289870 },
  },
  {
    symbol: "INACTIVE_MKT",
    assetId: 99,
    marketStatus: "paused",
    metadata: { name: "Paused Market", assetClass: "crypto" },
    tickSize: 0.01,
    baseLotsDecimals: 2,
    takerFee: 0.00035,
    makerFee: 0.00005,
    leverageTiers: [{ maxLeverage: 5, maxSizeBaseLots: 1000000 }],
    riskFactors: {
      maintenance: 50,
      maintenanceBps: 5000,
      backstop: 20,
      backstopBps: 2000,
      highRisk: 10,
      highRiskBps: 1000,
    },
    fundingIntervalSeconds: 3600,
    fundingPeriodSeconds: 28800,
    isolatedOnly: false,
  },
];

// SOL mark ~$100.00, bids total ~$480,000, asks total ~$480,000
const MOCK_SOL_ORDERBOOK = {
  slot: 478289875,
  symbol: "SOL",
  bids: [
    [99.95, 500], // $49,975
    [99.9, 1000], // $99,900
    [99.75, 1300], // $129,675
    [99.5, 1000], // $99,500
    [99.0, 1000], // $99,000
  ],
  asks: [
    [100.05, 500], // $50,025
    [100.1, 1000], // $100,100
    [100.25, 1300], // $130,325
    [100.5, 1000], // $100,500
    [101.0, 1000], // $101,000
  ],
};

const MOCK_SOL_MARK = {
  slot: 478289880,
  slotIndex: 342,
  symbol: "SOL",
  markPrice: { price: 100.0, slot: 478289876 },
};

const MOCK_SOL_FUNDING = {
  marketId: 1,
  symbol: "SOL",
  rates: [
    { timestamp: 1795975200, fundingRatePercentage: "0.001100" },
    { timestamp: 1795978800, fundingRatePercentage: "0.001250" },
  ],
};

function createMockTransport(options?: {
  failAll?: boolean;
  failOrderbook?: boolean;
  failFunding?: boolean;
  redirectMarkets?: boolean;
}): PhoenixTransport {
  return async (url) => {
    if (options?.failAll) {
      throw new PhoenixUpstreamError(
        "Simulated Phoenix network outage",
        503,
        url.pathname,
      );
    }
    if (url.pathname === "/v1/view/exchange/markets") {
      if (options?.redirectMarkets) {
        return {
          status: 302,
          bodyText: "",
        };
      }
      return {
        status: 200,
        bodyText: JSON.stringify(MOCK_MARKETS_PAYLOAD),
      };
    }
    if (url.pathname === "/v1/view/orderbook/SOL") {
      if (options?.failOrderbook) {
        throw new PhoenixUpstreamError(
          "Orderbook upstream timeout",
          504,
          url.pathname,
        );
      }
      return {
        status: 200,
        bodyText: JSON.stringify(MOCK_SOL_ORDERBOOK),
      };
    }
    if (url.pathname === "/v1/market/SOL/mark-price") {
      return {
        status: 200,
        bodyText: JSON.stringify(MOCK_SOL_MARK),
      };
    }
    if (url.pathname === "/v1/funding/SOL/rates") {
      if (options?.failFunding) {
        return {
          status: 503,
          bodyText: JSON.stringify({ error: "funding down" }),
        };
      }
      return {
        status: 200,
        bodyText: JSON.stringify(MOCK_SOL_FUNDING),
      };
    }
    return {
      status: 404,
      bodyText: JSON.stringify({ error: "not found" }),
    };
  };
}

describe("Phoenix Perps read-only security guardrails", () => {
  it("allows only verified HTTPS read-only perp-api.phoenix.trade endpoints", () => {
    expect(
      assertReadOnlyPhoenixEndpoint("/v1/view/exchange/markets").href,
    ).toBe("https://perp-api.phoenix.trade/v1/view/exchange/markets");
    expect(assertReadOnlyPhoenixEndpoint("/v1/view/orderbook/SOL").href).toBe(
      "https://perp-api.phoenix.trade/v1/view/orderbook/SOL",
    );
    expect(
      assertReadOnlyPhoenixEndpoint("/v1/market/SOL/mark-price").href,
    ).toBe("https://perp-api.phoenix.trade/v1/market/SOL/mark-price");
    expect(assertReadOnlyPhoenixEndpoint("/v1/funding/SOL/rates").href).toBe(
      "https://perp-api.phoenix.trade/v1/funding/SOL/rates",
    );

    const forbiddenPaths = [
      "/v1/trade/order",
      "/v1/execute",
      "/v1/cancel",
      "/v1/account/positions",
      "/v1/wallet/sign",
      "/v1/view/orderbook/../trade",
      "/v1/view/orderbook/SOL?key=secret",
      "https://evil.example/v1/view/exchange/markets",
      "/v1/funding/overview",
    ];

    for (const bad of forbiddenPaths) {
      expect(() => assertReadOnlyPhoenixEndpoint(bad)).toThrow(
        SecurityGuardrailError,
      );
    }
  });

  it("refuses HTTP 3xx redirects from upstream", async () => {
    const client = new PhoenixPerpsClient({
      transport: createMockTransport({ redirectMarkets: true }),
    });
    await expect(client.listMarkets()).rejects.toThrow(PhoenixUpstreamError);
  });

  it("strictly rejects unknown wallet/execution fields in PerpsExitAssessmentRequestSchema", () => {
    const parsed = PerpsExitAssessmentRequestSchema.safeParse({
      symbol: "SOL",
      side: "long",
      notional_usd: 100000,
      wallet: "FakePubkey111111111111111111111111111111111",
    });
    expect(parsed.success).toBe(false);
  });
});

describe("Phoenix Perps exit calculation engine (Long, Short, multi-size, stress)", () => {
  it("walks Bids descending for Long and Asks ascending for Short with exact VWAP math", () => {
    // Closing 1,000 SOL Long: 500 @ 99.95 + 500 @ 99.90 => VWAP = 99.925
    const longWalk = walkOrderBookForClose({
      side: "long",
      levels: MOCK_SOL_ORDERBOOK.bids as [number, number][],
      targetBaseSize: 1000,
      midPrice: 100.0,
      markPrice: 100.0,
      takerFeeRate: 0.00035,
    });
    expect(longWalk.sufficient_visible_depth).toBe(true);
    expect(longWalk.coverage_pct).toBe(100);
    expect(longWalk.levels_consumed).toBe(2);
    expect(longWalk.vwap_close_price).toBeCloseTo(99.925, 4);
    expect(longWalk.close_cost_vs_mid_bps).toBeCloseTo(7.5, 2);
    expect(longWalk.estimated_taker_fee_bps).toBeCloseTo(3.5, 2);
    expect(longWalk.total_estimated_exit_friction_bps).toBeCloseTo(11.0, 2);

    // Closing 1,000 SOL Short: 500 @ 100.05 + 500 @ 100.10 => VWAP = 100.075
    const shortWalk = walkOrderBookForClose({
      side: "short",
      levels: MOCK_SOL_ORDERBOOK.asks as [number, number][],
      targetBaseSize: 1000,
      midPrice: 100.0,
      markPrice: 100.0,
      takerFeeRate: 0.00035,
    });
    expect(shortWalk.sufficient_visible_depth).toBe(true);
    expect(shortWalk.coverage_pct).toBe(100);
    expect(shortWalk.levels_consumed).toBe(2);
    expect(shortWalk.vwap_close_price).toBeCloseTo(100.075, 4);
    expect(shortWalk.close_cost_vs_mid_bps).toBeCloseTo(7.5, 2);
    expect(shortWalk.total_estimated_exit_friction_bps).toBeCloseTo(11.0, 2);
  });

  it("evaluates Long and Short across multiple sizes with stress tests, illustrative MM, and no 0-100 score", async () => {
    const client = new PhoenixPerpsClient({
      transport: createMockTransport(),
      nowMs: () => 1_796_000_000_000,
    });
    const snapshot = await client.getMarketSnapshot("SOL");

    const smallLong = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 25_000, leverage: 5 },
      snapshot,
    );
    const mediumLong = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 150_000, leverage: 5 },
      snapshot,
    );
    const hugeLong = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 1_000_000, leverage: 5 },
      snapshot,
    );
    const mediumShort = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "short", notional_usd: 150_000, leverage: 5 },
      snapshot,
    );

    expect(smallLong.exit_execution_estimate.sufficient_visible_depth).toBe(true);
    expect(mediumLong.exit_execution_estimate.sufficient_visible_depth).toBe(true);
    expect(
      mediumLong.exit_execution_estimate.total_estimated_exit_friction_bps!,
    ).toBeGreaterThan(
      smallLong.exit_execution_estimate.total_estimated_exit_friction_bps!,
    );

    // Oversized $1M position exceeds $478k visible bids -> partial coverage
    expect(hugeLong.exit_execution_estimate.sufficient_visible_depth).toBe(false);
    expect(hugeLong.exit_execution_estimate.coverage_pct).toBeLessThan(55);
    expect(hugeLong.resilience_assessment.overall_liquidity_verdict).toBe(
      "PARTIAL_VISIBLE_BOOK_DEPTH",
    );

    // Short closes against asks and stresses upward (+5%, +12%, +20%)
    expect(mediumShort.position.closing_action).toBe("BUY_FROM_ASKS");
    expect(mediumShort.orderbook_concentration.closing_side).toBe("asks");
    expect(mediumShort.stress_scenarios).toHaveLength(3);
    expect(mediumShort.stress_scenarios[0]!.stressed_mark_price).toBeCloseTo(105, 2);
    expect(mediumShort.stress_scenarios[2]!.stressed_mark_price).toBeCloseTo(120, 2);
    expect(mediumShort.stress_scenarios[2]!.stressed_unrealized_pnl_usd).toBeLessThan(0);

    // Long stresses downward (-5%, -12%, -20%) and checks illustrative single-position MM
    expect(mediumLong.stress_scenarios).toHaveLength(3);
    expect(mediumLong.stress_scenarios[0]!.stressed_mark_price).toBeCloseTo(95, 2);
    expect(mediumLong.stress_scenarios[2]!.stressed_mark_price).toBeCloseTo(80, 2);
    // At 5x leverage ($30k collateral on $150k notional), -20% drops equity to $0 -> BELOW_ILLUSTRATIVE_MM
    expect(
      mediumLong.stress_scenarios[2]!.illustrative_maintenance_margin
        .single_position_illustrative_only,
    ).toBe(true);
    expect(
      mediumLong.stress_scenarios[2]!.illustrative_maintenance_margin.status,
    ).toBe("BELOW_ILLUSTRATIVE_MM");

    // Mandatory disclaimers & zero synthetic 0-100 risk score
    expect(mediumLong.disclaimers.execution).toBe(PERPS_EXECUTION_DISCLAIMER);
    expect(mediumLong.disclaimers.margin).toBe(PERPS_MARGIN_DISCLAIMER);
    expect(mediumLong.disclaimers.stress).toBe(PERPS_STRESS_DISCLAIMER);
    expect(mediumLong.resilience_assessment.dimensions.length).toBeGreaterThanOrEqual(4);
    expect("risk_score" in mediumLong).toBe(false);
    expect("overall_score" in mediumLong.resilience_assessment).toBe(false);
  });

  it("uses direction-accurate -12% (Long) and +12% (Short) labels in the size_and_stress resilience dimension explanation", async () => {
    const client = new PhoenixPerpsClient({
      transport: createMockTransport(),
      nowMs: () => 1_796_000_000_000,
    });
    const snapshot = await client.getMarketSnapshot("SOL");

    const longRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 150_000, leverage: 5 },
      snapshot,
    );
    const shortRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "short", notional_usd: 150_000, leverage: 5 },
      snapshot,
    );

    const longDim = longRes.resilience_assessment.dimensions.find(
      (d) => d.key === "size_and_stress",
    );
    const shortDim = shortRes.resilience_assessment.dimensions.find(
      (d) => d.key === "size_and_stress",
    );

    expect(longRes.stress_scenarios[1]!.stressed_mark_price).toBeCloseTo(88, 2);
    expect(shortRes.stress_scenarios[1]!.stressed_mark_price).toBeCloseTo(112, 2);
    expect(longDim?.explanation).toContain("-12% adverse shock");
    expect(longDim?.explanation).not.toContain("+12% adverse shock");
    expect(shortDim?.explanation).toContain("+12% adverse shock");
    expect(shortDim?.explanation).not.toContain("-12% adverse shock");
  });
});

describe("Phoenix Perps freshness, stale fallback, non-fatal funding, and failure modes", () => {
  it("falls back to explicitly labeled STALE cache when Phoenix fails after initial load", async () => {
    let clock = 1_796_000_000_000;
    let shouldFail = false;
    const baseTransport = createMockTransport();
    const client = new PhoenixPerpsClient({
      nowMs: () => clock,
      bookTtlMs: 5_000,
      marketsTtlMs: 60_000,
      transport: async (url, timeout) => {
        if (shouldFail) {
          throw new PhoenixUpstreamError(
            "Phoenix upstream unreachable",
            503,
            url.pathname,
          );
        }
        return baseTransport(url, timeout);
      },
    });

    const liveSnap = await client.getMarketSnapshot("SOL");
    expect(liveSnap.data_freshness.freshness_status).toBe("live");
    expect(liveSnap.data_freshness.upstream_warning).toBeNull();

    // Advance past 5s book TTL and trigger upstream outage
    clock += 12_000;
    shouldFail = true;

    const staleSnap = await client.getMarketSnapshot("SOL");
    expect(staleSnap.data_freshness.freshness_status).toBe("stale");
    expect(staleSnap.data_freshness.from_cache).toBe(true);
    expect(staleSnap.data_freshness.age_seconds).toBe(12);
    expect(staleSnap.data_freshness.upstream_warning).toContain("stale");
  });

  it("handles funding endpoint outage gracefully without failing the order-book snapshot", async () => {
    const client = new PhoenixPerpsClient({
      transport: createMockTransport({ failFunding: true }),
    });
    const snap = await client.getMarketSnapshot("SOL");
    expect(snap.mark_price).toBe(100);
    expect(snap.funding.available).toBe(false);
    expect(snap.funding.warning).toBeTruthy();
  });

  it("returns HTTP 503 unavailable on cold-cache Phoenix outage and protects POST routes", async () => {
    const failingClient = new PhoenixPerpsClient({
      transport: createMockTransport({ failAll: true }),
    });
    const appFail = createMvpServer({
      dbPath: ":memory:",
      phoenixClient: failingClient,
    });
    await new Promise<void>((res) => appFail.server.listen(0, "127.0.0.1", res));
    const failPort = (appFail.server.address() as AddressInfo).port;
    try {
      const mktResp = await fetch(`http://127.0.0.1:${failPort}/api/perps/markets`);
      expect(mktResp.status).toBe(503);
      const mktBody = (await mktResp.json()) as { status: string };
      expect(mktBody.status).toBe("unavailable");

      const postResp = await fetch(
        `http://127.0.0.1:${failPort}/api/perps/assessments`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ symbol: "SOL", side: "long", notional_usd: 50000 }),
        },
      );
      expect(postResp.status).toBe(503);
      const postBody = (await postResp.json()) as { status: string };
      expect(postBody.status).toBe("unavailable");
    } finally {
      await appFail.close();
    }
  });

  it("serves live-shaped Perps API routes and enforces CSRF, Content-Type, body cap, and Spot preservation", async () => {
    const mockClient = new PhoenixPerpsClient({
      transport: createMockTransport(),
      nowMs: () => 1_796_000_000_000,
    });
    const app = createMvpServer({
      dbPath: ":memory:",
      phoenixClient: mockClient,
    });
    await new Promise<void>((res) => app.server.listen(0, "127.0.0.1", res));
    const port = (app.server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 1. Markets list excludes paused markets by default
      const mktsResp = await fetch(`${base}/api/perps/markets`);
      expect(mktsResp.status).toBe(200);
      const mkts = (await mktsResp.json()) as {
        total_markets: number;
        markets: Array<{ symbol: string }>;
      };
      expect(mkts.total_markets).toBe(2);
      expect(mkts.markets.map((m) => m.symbol)).toEqual(["SOL", "JUP"]);

      // 2. Single market snapshot
      const solResp = await fetch(`${base}/api/perps/market/SOL`);
      expect(solResp.status).toBe(200);
      const solSnap = (await solResp.json()) as {
        symbol: string;
        mark_price: number;
        read_only: boolean;
      };
      expect(solSnap.symbol).toBe("SOL");
      expect(solSnap.mark_price).toBe(100);
      expect(solSnap.read_only).toBe(true);

      // 3. Invalid symbol rejected cleanly
      const badSymResp = await fetch(`${base}/api/perps/market/SOL%24BAD`);
      expect(badSymResp.status).toBe(400);

      // 4. POST /api/perps/assessments succeeds for Long & Short
      const assessResp = await fetch(`${base}/api/perps/assessments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: "SOL",
          side: "short",
          notional_usd: 100_000,
          leverage: 5,
        }),
      });
      expect(assessResp.status).toBe(200);
      const assessBody = (await assessResp.json()) as {
        assessment_kind: string;
        execution_verified: boolean;
        position: { side: string };
      };
      expect(assessBody.assessment_kind).toBe("PERPS_EXIT_INTELLIGENCE");
      expect(assessBody.execution_verified).toBe(false);
      expect(assessBody.position.side).toBe("short");

      // 5. Security controls: 415 non-JSON, 403 cross-origin, 400 strict unknown field, 413 >64 KiB
      const badCt = await fetch(`${base}/api/perps/assessments`, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: JSON.stringify({ symbol: "SOL", side: "long", notional_usd: 50000 }),
      });
      expect(badCt.status).toBe(415);

      const badOrigin = await fetch(`${base}/api/perps/assessments`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://attacker.example",
        },
        body: JSON.stringify({ symbol: "SOL", side: "long", notional_usd: 50000 }),
      });
      expect(badOrigin.status).toBe(403);

      const badUnknown = await fetch(`${base}/api/perps/assessments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: "SOL",
          side: "long",
          notional_usd: 50000,
          signTransaction: true,
        }),
      });
      expect(badUnknown.status).toBe(400);

      const oversized = await fetch(`${base}/api/perps/assessments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: "SOL",
          side: "long",
          notional_usd: 50000,
          pad: "x".repeat(70_000),
        }),
      });
      expect(oversized.status).toBe(413);

      // 6. Local SQLite Perps snapshot save, list, filter & retrieve
      const savedPost = await fetch(`${base}/api/perps/assessments?save=1`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: "SOL",
          side: "long",
          notional_usd: 50000,
          leverage: 5,
        }),
      });
      expect(savedPost.status).toBe(200);
      const savedPostBody = (await savedPost.json()) as {
        saved_snapshot?: { saved_id: string; storage_mode: string };
      };
      expect(savedPostBody.saved_snapshot?.saved_id).toMatch(
        /^[0-9a-f-]{36}$/i,
      );
      expect(savedPostBody.saved_snapshot?.storage_mode).toBe(
        "LOCAL_SQLITE_SNAPSHOTS",
      );

      const listResp = await fetch(`${base}/api/perps/assessments?symbol=SOL`);
      expect(listResp.status).toBe(200);
      const listBody = (await listResp.json()) as {
        count: number;
        is_continuous_monitoring: boolean;
        assessments: Array<{ saved_id: string; symbol: string }>;
      };
      expect(listBody.count).toBe(1);
      expect(listBody.is_continuous_monitoring).toBe(false);
      expect(listBody.assessments[0]?.symbol).toBe("SOL");

      const getOneResp = await fetch(
        `${base}/api/perps/assessments/${savedPostBody.saved_snapshot?.saved_id}`,
      );
      expect(getOneResp.status).toBe(200);
      const oneBody = (await getOneResp.json()) as {
        is_saved_snapshot: boolean;
        assessment: { market_context: { symbol: string } };
      };
      expect(oneBody.is_saved_snapshot).toBe(true);
      expect(oneBody.assessment.market_context.symbol).toBe("SOL");

      const badUuidResp = await fetch(`${base}/api/perps/assessments/not-a-uuid`);
      expect(badUuidResp.status).toBe(400);
    } finally {
      await app.close();
    }
  });
});

describe("Perps frontend integration and read-only boundary checks", () => {
  it("contains Perps Exit UI hooks while preserving Spot v0.1 boundaries and zero execution code", () => {
    const html = readFileSync(resolve("public/index.html"), "utf-8");
    const css = readFileSync(resolve("public/styles.css"), "utf-8");
    const js = readFileSync(resolve("public/app.js"), "utf-8");

    expect(html).toContain("LIVE MARKET DATA: DISABLED (v0.1)");
    expect(html).toContain('id="view-perps"');
    expect(html).toContain('id="perps-form"');
    expect(html).toContain('id="perps-results-view"');
    expect(html).toContain("Perps Exit (Live)");

    expect(css).toContain(".mode-live-perps");
    expect(css).toContain(".perps-telemetry-grid");

    expect(js).toContain("/api/perps/markets");
    expect(js).toContain("/api/perps/market/");
    expect(js).toContain("/api/perps/assessments");

    for (const forbidden of [
      "sendTransaction",
      "signTransaction",
      "Keypair",
      "phantom",
      "solflare",
    ]) {
      expect(js).not.toContain(forbidden);
      expect(html).not.toContain(forbidden);
    }
  });
});
