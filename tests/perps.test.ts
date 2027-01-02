import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type https from "node:https";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  CURRENT_SQLITE_SCHEMA_VERSION,
  CorruptedPerpsSnapshotError,
  MvpAssessmentRepository,
  isValidStoredPerpsAssessment,
} from "../src/mvp/database.js";
import {
  EPHEMERAL_PERPS_ASSESSMENT_TTL_MS,
  MAX_EPHEMERAL_PERPS_ASSESSMENTS,
  createMvpServer,
} from "../src/mvp/server.js";
import {
  evaluatePerpsExitResilience,
  resolveOrderbookDiscardedLevels,
  walkOrderBookForClose,
} from "../src/perps/exit-engine.js";
import {
  PhoenixPerpsClient,
  PhoenixUpstreamError,
  assertReadOnlyPhoenixEndpoint,
  createDefaultIPv4Transport,
  getMarketCalendarQueryDecision,
  mapPhoenixMarketToListItem,
  matchesCanonicalPhoenixSymbol,
  type PhoenixTransport,
} from "../src/perps/phoenix-client.js";
import {
  MAX_FILLS_SUMMARY_BYTES,
  MAX_TOP_RECENT_SWEEPS,
  enforceRecentFillsSummaryByteBudget,
  parseStrictFillDecimal,
  parseStrictFillTimestampMs,
  summarizeRecentPhoenixFills,
  truncateUtf8Safe,
} from "../src/perps/fills-analyzer.js";
import {
  MAX_OI_CAP_STRING_LENGTH,
  PERPS_ASSESSMENT_SCHEMA_VERSION,
  PERPS_EXECUTION_DISCLAIMER,
  PERPS_MARGIN_DISCLAIMER,
  PERPS_MARKET_CALENDAR_DISCLOSURE,
  PERPS_OI_HEADROOM_SCOPE_NOTE,
  PERPS_RECENT_FILLS_DISCLOSURE,
  PERPS_STRESS_DISCLAIMER,
  SLOT_SKEW_WARNING_THRESHOLD,
  PerpsExitAssessmentRequestSchema,
  PhoenixFillsResponseSchema,
  PhoenixLatestMarketStatsResponseSchema,
  PhoenixMarketsResponseSchema,
  PhoenixNextMarketCalendarTransitionResponseSchema,
  PhoenixOrderbookResponseSchema,
  computeAggregateDepthUsd,
  computeExactBaseLotsFromNotional,
  computeSlotSkewDiagnostics,
  computeTopOfBookMetrics,
  convertBaseUnitsToLots,
  convertLotsToBaseUnits,
  detectOrderbookIntegrity,
  normalizeOrderbookLevels,
  normalizeOrderbookLevelsWithDiagnostics,
  parseJsSafeUint64TimestampMs,
  parseOpenInterestCapBaseLots,
  parseStrictIso8601TimestampMs,
  roundSchemaMetric,
  safeRoundFinite,
  type PerpsMarketSnapshot,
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

describe("Milestone M1-A: Base-contract coverage parity, duplicate aggregation, crossed books, and partial-fill reporting", () => {
  async function makeSolSnapshot(
    bids: [number, number][],
    asks: [number, number][],
    markPrice = 100.0,
  ): Promise<PerpsMarketSnapshot> {
    const baseTransport = createMockTransport();
    const client = new PhoenixPerpsClient({
      nowMs: () => 1_796_000_000_000,
      transport: async (url, timeout) => {
        if (url.pathname === "/v1/view/orderbook/SOL") {
          return {
            status: 200,
            bodyText: JSON.stringify({
              slot: 478289900,
              symbol: "SOL",
              bids,
              asks,
            }),
          };
        }
        if (url.pathname === "/v1/market/SOL/mark-price") {
          return {
            status: 200,
            bodyText: JSON.stringify({
              slot: 478289900,
              slotIndex: 1,
              symbol: "SOL",
              markPrice: { price: markPrice, slot: 478289900 },
            }),
          };
        }
        return baseTransport(url, timeout);
      },
    });
    return client.getMarketSnapshot("SOL");
  }

  it("enforces base-contract coverage parity across walk, depth ladder, and concentration on deep Long and Short books (M-4)", async () => {
    // Spec Long fixture: mark=$100, notional=$100,000 (1,000 units)
    // Bids: 500 @ $99 + 500 @ $95 => totalBase=1,000 (100% base), totalUsd=$97,000 (< $100k mark notional)
    const longSnap = await makeSolSnapshot(
      [
        [99, 500],
        [95, 500],
      ],
      [[101, 500]],
      100,
    );
    const longRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      longSnap,
    );
    const longFullBand = longRes.depth_ladder.find(
      (b) => b.max_bps_from_mid === null,
    );

    expect(longRes.exit_execution_estimate.coverage_pct).toBe(100);
    expect(longRes.exit_execution_estimate.sufficient_visible_depth).toBe(true);
    expect(longRes.exit_execution_estimate.coverage_status).toBe("FULL_DEPTH");
    expect(longRes.exit_execution_estimate.is_partial_fill).toBe(false);
    expect(longRes.exit_execution_estimate.unfilled_share_pct).toBe(0);
    expect(longRes.exit_execution_estimate.cost_basis_scope).toBe(
      "FULL_POSITION",
    );
    expect(longRes.exit_execution_estimate.vwap_close_price).toBeCloseTo(97, 6);
    expect(longFullBand?.covers_position_pct).toBe(100);
    expect(longFullBand?.notional_usd).toBe(97_000);
    expect(longRes.orderbook_concentration.classification).not.toBe(
      "THIN_BOOK",
    );
    expect(longRes.orderbook_concentration.total_visible_closing_base).toBe(
      1000,
    );
    expect(
      longRes.orderbook_concentration.position_share_of_visible_book_pct,
    ).toBe(100);

    // Spec Short fixture: mark=$100, notional=$100,000 (1,000 units)
    // Asks: 490 @ $101 + 490 @ $105 => totalBase=980 (98% base), totalUsd=$100,940 (> $100k mark notional!)
    const shortSnap = await makeSolSnapshot(
      [[99, 500]],
      [
        [101, 490],
        [105, 490],
      ],
      100,
    );
    const shortRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "short", notional_usd: 100_000, leverage: 5 },
      shortSnap,
    );
    const shortFullBand = shortRes.depth_ladder.find(
      (b) => b.max_bps_from_mid === null,
    );

    expect(shortRes.exit_execution_estimate.coverage_pct).toBe(98);
    expect(shortRes.exit_execution_estimate.sufficient_visible_depth).toBe(
      false,
    );
    expect(shortRes.exit_execution_estimate.coverage_status).toBe(
      "PARTIAL_DEPTH",
    );
    expect(shortRes.exit_execution_estimate.is_partial_fill).toBe(true);
    expect(shortRes.exit_execution_estimate.unfilled_base_size).toBe(20);
    expect(shortRes.exit_execution_estimate.unfilled_share_pct).toBe(2);
    expect(shortRes.exit_execution_estimate.cost_basis_scope).toBe(
      "FILLED_SLICE_ONLY",
    );
    expect(shortRes.exit_execution_estimate.vwap_close_price).toBeCloseTo(
      103,
      6,
    );
    expect(shortFullBand?.covers_position_pct).toBe(98);
    expect(shortFullBand?.notional_usd).toBe(100_940);
    expect(shortRes.orderbook_concentration.classification).toBe("THIN_BOOK");
    expect(shortRes.orderbook_concentration.total_visible_closing_base).toBe(
      980,
    );
    expect(
      shortRes.orderbook_concentration.position_share_of_visible_book_pct,
    ).toBeCloseTo(102.04, 2);
  });

  it("reports near-100% partial fills without rounding up to 100% and handles zero depth cleanly", async () => {
    const nearFullWalk = walkOrderBookForClose({
      side: "long",
      levels: [[99.5, 999.99]],
      targetBaseSize: 1000,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
    });
    expect(nearFullWalk.sufficient_visible_depth).toBe(false);
    expect(nearFullWalk.coverage_status).toBe("PARTIAL_DEPTH");
    expect(nearFullWalk.is_partial_fill).toBe(true);
    expect(nearFullWalk.coverage_pct).toBe(99.99);
    expect(nearFullWalk.unfilled_share_pct).toBe(0.01);
    expect(nearFullWalk.cost_basis_scope).toBe("FILLED_SLICE_ONLY");

    const emptyBidsSnap = await makeSolSnapshot([], [[100.5, 500]], 100);
    expect(emptyBidsSnap.book_integrity_status).toBe("ONE_SIDED");
    const zeroDepthRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      emptyBidsSnap,
    );
    expect(zeroDepthRes.exit_execution_estimate.coverage_pct).toBe(0);
    expect(zeroDepthRes.exit_execution_estimate.unfilled_share_pct).toBe(100);
    expect(zeroDepthRes.exit_execution_estimate.coverage_status).toBe(
      "ZERO_DEPTH",
    );
    expect(zeroDepthRes.exit_execution_estimate.is_partial_fill).toBe(false);
    expect(zeroDepthRes.exit_execution_estimate.cost_basis_scope).toBe(
      "NO_FILL",
    );
    expect(zeroDepthRes.resilience_assessment.overall_liquidity_verdict).toBe(
      "NO_CLOSING_BOOK_DEPTH",
    );
    expect(zeroDepthRes.orderbook_concentration.classification).toBe(
      "THIN_BOOK",
    );
  });

  it("aggregates duplicate price tuples before walking, depth laddering, and concentration (M-3)", async () => {
    expect(
      normalizeOrderbookLevels(
        [
          [100, 10],
          [100, 15],
          [99, 5],
          [0, 50],
          [98, 0],
        ],
        "bids",
      ),
    ).toEqual([
      [100, 25],
      [99, 5],
    ]);

    const directWalk = walkOrderBookForClose({
      side: "long",
      levels: [
        [100, 10],
        [100, 15],
      ],
      targetBaseSize: 25,
      midPrice: 100.5,
      markPrice: 100.5,
      takerFeeRate: 0.00035,
    });
    expect(directWalk.levels_consumed).toBe(1);
    expect(directWalk.filled_base_size).toBe(25);
    expect(directWalk.sufficient_visible_depth).toBe(true);

    const dupSnap = await makeSolSnapshot(
      [
        [99.5, 100],
        [99.5, 200],
        [99.0, 200],
      ],
      [
        [100.5, 150],
        [100.5, 150],
      ],
      100,
    );
    expect(dupSnap.bid_levels_count).toBe(2);
    expect(dupSnap.ask_levels_count).toBe(1);
    expect(dupSnap.bids[0]).toEqual([99.5, 300]);

    const res = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 30_000, leverage: 5 },
      dupSnap,
    );
    expect(res.exit_execution_estimate.levels_consumed).toBe(1);
    expect(res.orderbook_concentration.visible_levels_count).toBe(2);
    expect(res.orderbook_concentration.top_1_level_usd).toBe(29_850);
  });

  it("detects crossed and locked order books and suppresses negative spread and mid-relative exit friction (M-3)", async () => {
    expect(detectOrderbookIntegrity(100.1, 100.0)).toBe("CROSSED_OR_LOCKED");
    expect(detectOrderbookIntegrity(100.0, 100.0)).toBe("CROSSED_OR_LOCKED");
    expect(detectOrderbookIntegrity(99.9, 100.1)).toBe("NORMAL");
    expect(detectOrderbookIntegrity(null, null)).toBe("EMPTY");

    for (const [bestBid, bestAsk] of [
      [100.2, 100.0], // crossed
      [100.0, 100.0], // locked
    ] as const) {
      const badSnap = await makeSolSnapshot(
        [
          [bestBid, 600],
          [99.5, 600],
        ],
        [
          [bestAsk, 600],
          [100.5, 600],
        ],
        100,
      );
      expect(badSnap.book_integrity_status).toBe("CROSSED_OR_LOCKED");
      expect(badSnap.mid_price).toBeNull();
      expect(badSnap.spread_bps).toBeNull();

      const res = evaluatePerpsExitResilience(
        { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
        badSnap,
      );
      expect(res.market_context.book_integrity_status).toBe("CROSSED_OR_LOCKED");
      expect(res.market_context.mid_price).toBeNull();
      expect(res.market_context.spread_bps).toBeNull();
      expect(res.exit_execution_estimate.book_integrity_status).toBe(
        "CROSSED_OR_LOCKED",
      );
      expect(res.exit_execution_estimate.close_cost_vs_mid_bps).toBeNull();
      expect(res.exit_execution_estimate.close_cost_vs_mid_usd).toBeNull();
      expect(
        res.exit_execution_estimate.total_estimated_exit_friction_bps,
      ).toBeNull();
      expect(
        res.exit_execution_estimate.total_estimated_exit_friction_usd,
      ).toBeNull();
      for (const s of res.stress_scenarios) {
        expect(s.stressed_close_cost_vs_mid_bps).toBeNull();
      }
      // Depth ladder retains only Full Visible Closing Book band when mid is invalid
      expect(res.depth_ladder).toHaveLength(1);
      expect(res.depth_ladder[0]?.max_bps_from_mid).toBeNull();
      expect(res.depth_ladder[0]?.covers_position_pct).toBe(100);
      expect(
        res.resilience_assessment.main_risks.some((r) =>
          r.toLowerCase().includes("crossed or locked"),
        ),
      ).toBe(true);
    }
  });

  it("flags exhausted sensitivity curve points and discloses filled-slice-only scope on partial fills (M-2)", async () => {
    const snap = await makeSolSnapshot(
      [
        [99.9, 500],
        [99.5, 500],
      ],
      [[100.1, 500]],
      100,
    );
    // 1x = 1,000 SOL (100% covered); 2x = 2,000 SOL (50% covered); 4x = 4,000 SOL (25% covered)
    const res = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      snap,
    );

    const pt05 = res.size_sensitivity_curve.find((p) => p.multiplier === 0.5)!;
    const pt1 = res.size_sensitivity_curve.find((p) => p.multiplier === 1.0)!;
    const pt2 = res.size_sensitivity_curve.find((p) => p.multiplier === 2.0)!;
    const pt4 = res.size_sensitivity_curve.find((p) => p.multiplier === 4.0)!;

    expect(pt05.is_book_exhausted).toBe(false);
    expect(pt05.unfilled_share_pct).toBe(0);
    expect(pt05.cost_basis_scope).toBe("FULL_POSITION");

    expect(pt1.is_book_exhausted).toBe(false);
    expect(pt1.coverage_pct).toBe(100);

    expect(pt2.is_book_exhausted).toBe(true);
    expect(pt2.coverage_pct).toBe(50);
    expect(pt2.unfilled_share_pct).toBe(50);
    expect(pt2.coverage_status).toBe("PARTIAL_DEPTH");
    expect(pt2.cost_basis_scope).toBe("FILLED_SLICE_ONLY");

    expect(pt4.is_book_exhausted).toBe(true);
    expect(pt4.coverage_pct).toBe(25);
    expect(pt4.unfilled_share_pct).toBe(75);
    expect(pt4.coverage_status).toBe("PARTIAL_DEPTH");
    expect(pt4.cost_basis_scope).toBe("FILLED_SLICE_ONLY");

    // Partial-fill base position explicitly discloses filled-slice-only scope
    const partialBase = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 200_000, leverage: 5 },
      snap,
    );
    expect(partialBase.exit_execution_estimate.is_partial_fill).toBe(true);
    expect(partialBase.exit_execution_estimate.cost_basis_scope).toBe(
      "FILLED_SLICE_ONLY",
    );
    expect(
      partialBase.resilience_assessment.plain_language_summary.toLowerCase(),
    ).toContain("filled slice only");
    expect(
      partialBase.resilience_assessment.main_risks.some((r) =>
        r.toLowerCase().includes("filled slice"),
      ),
    ).toBe(true);
  });

  it("enforces relative baseCoverageEpsilon across tiny and huge targetBaseSize values (ISSUE 3A)", async () => {
    const scales = [5e-13, 1e-11, 1e-9, 1e-6, 1, 1e6, 1e12];

    for (const target of scales) {
      // 1. Empty book must NEVER be sufficient
      const emptyWalk = walkOrderBookForClose({
        side: "long",
        levels: [],
        targetBaseSize: target,
        midPrice: 100,
        markPrice: 100,
        takerFeeRate: 0.00035,
      });
      expect(emptyWalk.sufficient_visible_depth).toBe(false);
      expect(emptyWalk.coverage_status).toBe("ZERO_DEPTH");
      expect(emptyWalk.coverage_pct).toBe(0);
      expect(emptyWalk.unfilled_share_pct).toBe(100);
      expect(emptyWalk.cost_basis_scope).toBe("NO_FILL");

      // 2. 90% partial fill must NEVER classify as FULL_DEPTH or 100%
      const partialWalk = walkOrderBookForClose({
        side: "long",
        levels: [[99.5, target * 0.9]],
        targetBaseSize: target,
        midPrice: 100,
        markPrice: 100,
        takerFeeRate: 0.00035,
      });
      expect(partialWalk.sufficient_visible_depth).toBe(false);
      expect(partialWalk.coverage_status).toBe("PARTIAL_DEPTH");
      expect(partialWalk.is_partial_fill).toBe(true);
      expect(partialWalk.coverage_pct).toBeCloseTo(90, 2);
      expect(partialWalk.unfilled_share_pct).toBeCloseTo(10, 2);

      // 3. Exact full fill -> FULL_DEPTH (100%)
      const fullWalk = walkOrderBookForClose({
        side: "long",
        levels: [[99.5, target]],
        targetBaseSize: target,
        midPrice: 100,
        markPrice: 100,
        takerFeeRate: 0.00035,
      });
      expect(fullWalk.sufficient_visible_depth).toBe(true);
      expect(fullWalk.coverage_status).toBe("FULL_DEPTH");
      expect(fullWalk.coverage_pct).toBe(100);
      expect(fullWalk.unfilled_base_size).toBe(0);
    }

    // 4. Floating-point summation (0.1 + 0.2 = 0.30000000000000004) satisfies target 0.3
    const fpFullWalk = walkOrderBookForClose({
      side: "long",
      levels: [
        [99.9, 0.1],
        [99.8, 0.2],
      ],
      targetBaseSize: 0.3,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
    });
    expect(fpFullWalk.sufficient_visible_depth).toBe(true);
    expect(fpFullWalk.coverage_status).toBe("FULL_DEPTH");
    expect(fpFullWalk.coverage_pct).toBe(100);

    // 5. Genuine tiny residual immediately above relative tolerance (1e-11 > 1e-12) stays PARTIAL_DEPTH
    const tinyResidualWalk = walkOrderBookForClose({
      side: "long",
      levels: [[99.9, 1 - 1e-11]],
      targetBaseSize: 1,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
    });
    expect(tinyResidualWalk.sufficient_visible_depth).toBe(false);
    expect(tinyResidualWalk.coverage_status).toBe("PARTIAL_DEPTH");
    expect(tinyResidualWalk.coverage_pct).toBe(99.99);
    expect(tinyResidualWalk.unfilled_share_pct).toBe(0.01);

    // 6. Consistency with computeDepthLadder and concentration on tiny base size (mark=$1e10, notional=$10 -> base=1e-9)
    const tinyLadderSnap = await makeSolSnapshot(
      [[9.99e9, 9e-10]],
      [[1.001e10, 9e-10]],
      1e10,
    );
    const tinyLadderRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10, leverage: 1 },
      tinyLadderSnap,
    );
    const fullBand = tinyLadderRes.depth_ladder.find(
      (b) => b.max_bps_from_mid === null,
    );
    expect(tinyLadderRes.exit_execution_estimate.coverage_pct).toBeCloseTo(
      90,
      2,
    );
    expect(fullBand?.covers_position_pct).toBeCloseTo(90, 2);
    expect(tinyLadderRes.orderbook_concentration.classification).toBe(
      "THIN_BOOK",
    );
  });

  it("discloses discarded invalid levels across all invalid categories and guards duplicate-sum overflow (ISSUES 1A & 1B)", async () => {
    const dirtyLevels: [number, number][] = [
      [100, 10],
      [-10, 5], // negative price
      [100, -5], // negative size
      [0, 5], // zero price
      [100, 0], // zero size
      [Number.NaN, 5], // NaN price
      [100, Number.NaN], // NaN size
      [Number.POSITIVE_INFINITY, 5], // +Infinity price
      [100, Number.POSITIVE_INFINITY], // +Infinity size
      [Number.NEGATIVE_INFINITY, 5], // -Infinity price
      [100, Number.NEGATIVE_INFINITY], // -Infinity size
      [99, 1e308], // duplicate overflow entry 1
      [99, 1e308], // duplicate overflow entry 2 -> Infinity
      [1e200, 1e200], // notional overflow -> Infinity
      [98, 25],
    ];

    const diag = normalizeOrderbookLevelsWithDiagnostics(dirtyLevels, "bids");
    expect(diag.levels).toEqual([
      [100, 10],
      [98, 25],
    ]);
    expect(diag.overflow_detected).toBe(true);
    expect(diag.overflow_prices_count).toBe(2);
    // 10 invalid primitives + 2 overflowed tuples at 99 + 1 notional-overflow tuple at 1e200 = 13
    expect(diag.discarded_invalid_levels_count).toBe(13);
    for (const [p, s] of diag.levels) {
      expect(Number.isFinite(p)).toBe(true);
      expect(Number.isFinite(s)).toBe(true);
      expect(Number.isFinite(p * s)).toBe(true);
    }

    // Very large valid quantity aggregation remains exact and finite
    const hugeValid = normalizeOrderbookLevelsWithDiagnostics(
      [
        [0.0018, 5e11],
        [0.0018, 5e11],
      ],
      "bids",
    );
    expect(hugeValid.overflow_detected).toBe(false);
    expect(hugeValid.discarded_invalid_levels_count).toBe(0);
    expect(hugeValid.levels).toEqual([[0.0018, 1e12]]);

    // Zero-size REST levels discarded via PhoenixPerpsClient are disclosed on snapshot & assessment
    const zeroSizeSnap = await makeSolSnapshot(
      [
        [99.5, 500],
        [99.0, 0],
        [98.5, 500],
      ],
      [
        [100.5, 500],
        [101.0, 0],
      ],
      100,
    );
    expect(zeroSizeSnap.orderbook_sanitization?.discarded_invalid_levels_count).toBe(
      2,
    );
    expect(zeroSizeSnap.orderbook_sanitization?.discarded_bid_levels_count).toBe(
      1,
    );
    expect(zeroSizeSnap.orderbook_sanitization?.discarded_ask_levels_count).toBe(
      1,
    );
    expect(zeroSizeSnap.data_freshness.upstream_warning).toContain(
      "discarded 2",
    );

    const sanitizedRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      zeroSizeSnap,
    );
    expect(
      sanitizedRes.market_context.orderbook_sanitization
        .discarded_invalid_levels_count,
    ).toBe(2);
    expect(
      sanitizedRes.resilience_assessment.main_risks.some((r) =>
        r.includes("2 invalid or zero-size"),
      ),
    ).toBe(true);
    const freshnessDim = sanitizedRes.resilience_assessment.dimensions.find(
      (d) => d.key === "data_freshness",
    );
    expect(freshnessDim?.status).toBe("ELEVATED_RISK");

    // Corrupted overflow snapshot passed directly to evaluatePerpsExitResilience downgrades to CRITICAL_RISK
    const corruptedRawSnap: PerpsMarketSnapshot = {
      ...zeroSizeSnap,
      orderbook_sanitization: undefined,
      data_freshness: {
        ...zeroSizeSnap.data_freshness,
        upstream_warning: null,
      },
      bids: [
        [99.5, 1e308],
        [99.5, 1e308],
        [99.0, 1000],
      ],
      asks: [[100.5, 1000]],
    };
    const overflowRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      corruptedRawSnap,
    );
    expect(
      overflowRes.market_context.orderbook_sanitization
        .duplicate_overflow_detected,
    ).toBe(true);
    expect(
      overflowRes.exit_execution_estimate.duplicate_overflow_detected,
    ).toBe(true);
    expect(
      overflowRes.resilience_assessment.dimensions.find(
        (d) => d.key === "data_freshness",
      )?.status,
    ).toBe("CRITICAL_RISK");
    expect(
      overflowRes.resilience_assessment.main_risks.some((r) =>
        r.toLowerCase().includes("overflow"),
      ),
    ).toBe(true);
  });

  it("keeps ONE_SIDED books strictly consistent with null mid_price across walk, ladder, sensitivity, and stress (ISSUE 2A)", async () => {
    const bidsOnlySnap = await makeSolSnapshot(
      [
        [99.5, 600],
        [99.0, 600],
      ],
      [],
      100,
    );
    expect(bidsOnlySnap.book_integrity_status).toBe("ONE_SIDED");
    expect(bidsOnlySnap.mid_price).toBeNull();
    expect(bidsOnlySnap.spread_bps).toBeNull();

    const res = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      bidsOnlySnap,
    );
    expect(res.market_context.book_integrity_status).toBe("ONE_SIDED");
    expect(res.market_context.mid_price).toBeNull();
    expect(res.exit_execution_estimate.close_cost_vs_mid_bps).toBeNull();
    expect(res.exit_execution_estimate.total_estimated_exit_friction_bps).toBeNull();
    // Mark-relative cost remains separately computed against independent mark_price
    expect(res.exit_execution_estimate.close_cost_vs_mark_bps).not.toBeNull();
    // Depth ladder must NOT fabricate "Within X bps of mid" bands from markPrice
    expect(res.depth_ladder).toHaveLength(1);
    expect(res.depth_ladder[0]?.max_bps_from_mid).toBeNull();
    expect(res.depth_ladder[0]?.covers_position_pct).toBe(100);
    // Sensitivity & stress must also keep mid-relative friction strictly null
    for (const pt of res.size_sensitivity_curve) {
      expect(pt.close_cost_vs_mid_bps).toBeNull();
      expect(pt.total_estimated_exit_friction_bps).toBeNull();
    }
    for (const s of res.stress_scenarios) {
      expect(s.stressed_close_cost_vs_mid_bps).toBeNull();
      expect(s.stressed_total_exit_friction_usd).toBeNull();
    }
  });

  it("computes spread_bps from unrounded midpoint identically in client and assessment on ultra-low-priced tokens (ISSUE 4A)", async () => {
    const bestBid = 0.0000123;
    const bestAsk = 0.0000124;
    const expectedSpreadBps =
      Math.round((((bestAsk - bestBid) / ((bestBid + bestAsk) / 2)) * 10_000) * 100) /
      100; // 80.97 bps (whereas 6-decimal rounded mid 0.000012 would distort to 83.33 bps)

    const lowSnap = await makeSolSnapshot(
      [[bestBid, 10_000_000]],
      [[bestAsk, 10_000_000]],
      0.00001235,
    );
    const lowRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100, leverage: 5 },
      lowSnap,
    );
    const top = computeTopOfBookMetrics(lowSnap.bids, lowSnap.asks);

    expect(expectedSpreadBps).toBe(80.97);
    expect(top.spread_bps).toBe(80.97);
    expect(lowSnap.spread_bps).toBe(80.97);
    expect(lowRes.market_context.spread_bps).toBe(80.97);
  });

  it("preserves genuine micro partial-fill percentages without truncating to 0 or fabricating a floor (ISSUE 3B)", () => {
    // 0.001% fill (1 of 100,000)
    const fill001 = walkOrderBookForClose({
      side: "long",
      levels: [[99, 1]],
      targetBaseSize: 100_000,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
    });
    expect(fill001.coverage_status).toBe("PARTIAL_DEPTH");
    expect(fill001.is_partial_fill).toBe(true);
    expect(fill001.coverage_pct).toBe(0.001);
    expect(fill001.unfilled_share_pct).toBe(99.999);

    // 0.0025% fill (2.5 of 100,000)
    const fill0025 = walkOrderBookForClose({
      side: "short",
      levels: [[101, 2.5]],
      targetBaseSize: 100_000,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
    });
    expect(fill0025.coverage_status).toBe("PARTIAL_DEPTH");
    expect(fill0025.coverage_pct).toBe(0.0025);
    expect(fill0025.unfilled_share_pct).toBe(99.9975);

    // 0.0001% fill (1 of 1,000,000)
    const fill0001 = walkOrderBookForClose({
      side: "long",
      levels: [[99, 1]],
      targetBaseSize: 1_000_000,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
    });
    expect(fill0001.coverage_status).toBe("PARTIAL_DEPTH");
    expect(fill0001.coverage_pct).toBe(0.0001);
    expect(fill0001.unfilled_share_pct).toBe(99.9999);
    expect(fill0001.coverage_pct).toBeGreaterThan(0);
    expect(fill0001.coverage_pct).toBeLessThan(0.01);
  });

  it("protects direct crossed-book calls, aggregates unsorted asks, and handles EMPTY books end-to-end (ISSUES 2B & 5B)", async () => {
    // 1. Direct walkOrderBookForClose without bookIntegrityStatus infers CROSSED_OR_LOCKED when best level crosses/locks mid
    const directCrossedLong = walkOrderBookForClose({
      side: "long",
      levels: [[101, 500]],
      targetBaseSize: 100,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
    });
    expect(directCrossedLong.book_integrity_status).toBe("CROSSED_OR_LOCKED");
    expect(directCrossedLong.close_cost_vs_mid_bps).toBeNull();
    expect(directCrossedLong.total_estimated_exit_friction_bps).toBeNull();
    // Separate mark-relative metric remains independently reported (not conflated with mid)
    expect(directCrossedLong.close_cost_vs_mark_bps).toBe(-100);

    const directLockedShort = walkOrderBookForClose({
      side: "short",
      levels: [[100, 500]],
      targetBaseSize: 100,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
    });
    expect(directLockedShort.book_integrity_status).toBe("CROSSED_OR_LOCKED");
    expect(directLockedShort.close_cost_vs_mid_bps).toBeNull();
    expect(directLockedShort.total_estimated_exit_friction_bps).toBeNull();

    // 2. Ask-side unsorted duplicate aggregation
    expect(
      normalizeOrderbookLevels(
        [
          [102, 50],
          [100.5, 20],
          [100.5, 30],
          [101, 40],
        ],
        "asks",
      ),
    ).toEqual([
      [100.5, 50],
      [101, 40],
      [102, 50],
    ]);

    // 3. Direct evaluatePerpsExitResilience with raw unnormalized crossed snapshot & forged mid_price
    const cleanSnap = await makeSolSnapshot([[99.5, 500]], [[100.5, 500]], 100);
    const rawCrossedSnap: PerpsMarketSnapshot = {
      ...cleanSnap,
      book_integrity_status: "NORMAL", // forged
      mid_price: 100, // forged
      spread_bps: 10, // forged
      bids: [
        [99.5, 100],
        [100.2, 200],
        [100.2, 300],
      ],
      asks: [
        [101.0, 100],
        [100.1, 250],
        [100.1, 250],
      ],
    };
    const rawCrossedRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "short", notional_usd: 50_000, leverage: 5 },
      rawCrossedSnap,
    );
    expect(rawCrossedRes.market_context.book_integrity_status).toBe(
      "CROSSED_OR_LOCKED",
    );
    expect(rawCrossedRes.market_context.mid_price).toBeNull();
    expect(rawCrossedRes.market_context.spread_bps).toBeNull();
    expect(rawCrossedRes.exit_execution_estimate.levels_consumed).toBe(1);
    expect(rawCrossedRes.exit_execution_estimate.close_cost_vs_mid_bps).toBeNull();
    expect(
      rawCrossedRes.exit_execution_estimate.total_estimated_exit_friction_bps,
    ).toBeNull();

    // 4. Completely EMPTY book through PhoenixPerpsClient + evaluatePerpsExitResilience
    const emptySnap = await makeSolSnapshot([], [], 100);
    expect(emptySnap.book_integrity_status).toBe("EMPTY");
    expect(emptySnap.mid_price).toBeNull();
    expect(emptySnap.spread_bps).toBeNull();
    const emptyRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "short", notional_usd: 25_000, leverage: 5 },
      emptySnap,
    );
    expect(emptyRes.market_context.book_integrity_status).toBe("EMPTY");
    expect(emptyRes.exit_execution_estimate.coverage_pct).toBe(0);
    expect(emptyRes.exit_execution_estimate.coverage_status).toBe("ZERO_DEPTH");
    expect(emptyRes.exit_execution_estimate.sufficient_visible_depth).toBe(false);
    expect(emptyRes.resilience_assessment.overall_liquidity_verdict).toBe(
      "NO_CLOSING_BOOK_DEPTH",
    );
  });

  it("enforces integrity-state precedence (CROSSED_OR_LOCKED > DEGRADED_SANITIZED > EMPTY > ONE_SIDED > NORMAL)", () => {
    const dirtyDiag = {
      discarded_invalid_levels_count: 1,
      duplicate_overflow_detected: false,
    };
    const overflowDiag = {
      discarded_invalid_levels_count: 2,
      duplicate_overflow_detected: true,
    };
    const cleanDiag = {
      discarded_invalid_levels_count: 0,
      duplicate_overflow_detected: false,
    };

    // Active price inversion always takes top precedence
    expect(detectOrderbookIntegrity(100.5, 100.5, dirtyDiag)).toBe(
      "CROSSED_OR_LOCKED",
    );
    expect(detectOrderbookIntegrity(101.0, 100.5, overflowDiag)).toBe(
      "CROSSED_OR_LOCKED",
    );
    // Corruption preserves DEGRADED_SANITIZED even when 0 surviving levels remain on one or both sides
    expect(detectOrderbookIntegrity(null, null, dirtyDiag)).toBe(
      "DEGRADED_SANITIZED",
    );
    expect(detectOrderbookIntegrity(99.5, null, dirtyDiag)).toBe(
      "DEGRADED_SANITIZED",
    );
    expect(detectOrderbookIntegrity(null, 100.5, overflowDiag)).toBe(
      "DEGRADED_SANITIZED",
    );
    expect(detectOrderbookIntegrity(99.5, 100.5, dirtyDiag)).toBe(
      "DEGRADED_SANITIZED",
    );
    expect(detectOrderbookIntegrity(99.5, 100.5, overflowDiag)).toBe(
      "DEGRADED_SANITIZED",
    );
    // Clean empty / one-sided / normal classifications preserved when zero corruption occurred
    expect(detectOrderbookIntegrity(null, null, cleanDiag)).toBe("EMPTY");
    expect(detectOrderbookIntegrity(99.5, null, cleanDiag)).toBe("ONE_SIDED");
    expect(detectOrderbookIntegrity(null, 100.5, cleanDiag)).toBe("ONE_SIDED");
    expect(detectOrderbookIntegrity(99.5, 100.5, cleanDiag)).toBe("NORMAL");
  });

  it("prevents false-confidence FULL_DEPTH / NORMAL / FAVORABLE after overflowed or NaN top bid is discarded", async () => {
    const cleanSnap = await makeSolSnapshot(
      [[99.0, 1000]],
      [[100.5, 1000]],
      100,
    );

    // 1. Overflowed duplicate best bid (99.5) with sufficient remaining bid (99.0) covering 100% of 500 SOL
    const overflowSnap: PerpsMarketSnapshot = {
      ...cleanSnap,
      orderbook_sanitization: undefined,
      bids: [
        [99.5, 1e308],
        [99.5, 1e308],
        [99.0, 1000],
      ],
      asks: [[100.5, 1000]],
    };
    const overflowRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      overflowSnap,
    );

    expect(overflowRes.market_context.book_integrity_status).toBe(
      "DEGRADED_SANITIZED",
    );
    expect(overflowRes.market_context.closing_side_depth_integrity).toBe(
      "UNVERIFIED_SANITIZED_SUBSET",
    );
    expect(overflowRes.market_context.opposite_side_corrupted).toBe(false);
    expect(overflowRes.market_context.mid_price).toBeNull();
    expect(overflowRes.market_context.spread_bps).toBeNull();
    expect(overflowRes.exit_execution_estimate.coverage_pct).toBe(100);
    expect(
      overflowRes.exit_execution_estimate.sanitized_subset_covers_position,
    ).toBe(true);
    expect(overflowRes.exit_execution_estimate.sufficient_visible_depth).toBe(
      false,
    );
    expect(overflowRes.exit_execution_estimate.coverage_status).toBe(
      "UNVERIFIED_SANITIZED_DEPTH",
    );
    expect(overflowRes.exit_execution_estimate.coverage_trust_status).toBe(
      "UNVERIFIED_SANITIZED_SUBSET",
    );
    expect(overflowRes.exit_execution_estimate.cost_basis_scope).toBe(
      "SANITIZED_SUBSET_ONLY",
    );
    expect(overflowRes.exit_execution_estimate.close_cost_vs_mid_bps).toBeNull();
    expect(
      overflowRes.exit_execution_estimate.total_estimated_exit_friction_bps,
    ).toBeNull();
    // Unaffected closing-side calculations over sanitized subset remain available
    expect(overflowRes.exit_execution_estimate.vwap_close_price).toBe(99);
    expect(overflowRes.exit_execution_estimate.close_cost_vs_mark_bps).toBe(100);
    expect(
      overflowRes.exit_execution_estimate.estimated_taker_fee_usd,
    ).toBeGreaterThan(0);
    expect(overflowRes.resilience_assessment.overall_liquidity_verdict).toBe(
      "UNVERIFIED_DEGRADED_BOOK",
    );
    expect(
      overflowRes.resilience_assessment.dimensions.find(
        (d) => d.key === "book_coverage",
      )?.status,
    ).toBe("CRITICAL_RISK");
    expect(
      overflowRes.resilience_assessment.dimensions.find(
        (d) => d.key === "data_freshness",
      )?.status,
    ).toBe("CRITICAL_RISK");
    expect(overflowRes.depth_ladder).toHaveLength(1);
    expect(overflowRes.depth_ladder[0]?.is_sanitized_subset).toBe(true);
    expect(overflowRes.orderbook_concentration.is_sanitized_subset).toBe(true);

    // 2. Invalid/NaN best bid (101.0) that would otherwise cross the 100.5 ask
    const hiddenCrossSnap: PerpsMarketSnapshot = {
      ...cleanSnap,
      orderbook_sanitization: undefined,
      bids: [
        [101.0, Number.NaN],
        [99.5, 1000],
      ],
      asks: [[100.5, 1000]],
    };
    const hiddenCrossRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      hiddenCrossSnap,
    );
    expect(hiddenCrossRes.market_context.book_integrity_status).toBe(
      "DEGRADED_SANITIZED",
    );
    expect(hiddenCrossRes.market_context.mid_price).toBeNull();
    expect(hiddenCrossRes.market_context.spread_bps).toBeNull();
    expect(hiddenCrossRes.exit_execution_estimate.coverage_status).toBe(
      "UNVERIFIED_SANITIZED_DEPTH",
    );
    expect(hiddenCrossRes.exit_execution_estimate.sufficient_visible_depth).toBe(
      false,
    );
    expect(hiddenCrossRes.resilience_assessment.overall_liquidity_verdict).toBe(
      "UNVERIFIED_DEGRADED_BOOK",
    );
    expect(
      hiddenCrossRes.resilience_assessment.dimensions.find(
        (d) => d.key === "book_coverage",
      )?.status,
    ).not.toBe("FAVORABLE");
  });

  it("propagates client-side discarded levels and overflow into exit_execution_estimate without double-counting", async () => {
    // 1. Client-side discarded zero-size bids
    const clientDiscardSnap = await makeSolSnapshot(
      [
        [99.5, 500],
        [99.0, 0],
        [98.5, 500],
        [98.0, 0],
      ],
      [[100.5, 1000]],
      100,
    );
    expect(clientDiscardSnap.book_integrity_status).toBe("DEGRADED_SANITIZED");
    expect(clientDiscardSnap.mid_price).toBeNull();
    expect(clientDiscardSnap.spread_bps).toBeNull();
    expect(
      clientDiscardSnap.orderbook_sanitization?.discarded_bid_levels_count,
    ).toBe(2);

    const discardRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      clientDiscardSnap,
    );
    expect(
      discardRes.market_context.orderbook_sanitization
        .discarded_bid_levels_count,
    ).toBe(2);
    expect(
      discardRes.market_context.orderbook_sanitization
        .discarded_invalid_levels_count,
    ).toBe(2);
    // Must propagate exact count (2, NOT 0 and NOT double-counted 4) into exit_execution_estimate
    expect(
      discardRes.exit_execution_estimate.discarded_invalid_levels_count,
    ).toBe(2);
    expect(discardRes.exit_execution_estimate.coverage_status).toBe(
      "UNVERIFIED_SANITIZED_DEPTH",
    );
    expect(discardRes.exit_execution_estimate.coverage_trust_status).toBe(
      "UNVERIFIED_SANITIZED_SUBSET",
    );
    expect(discardRes.exit_execution_estimate.sufficient_visible_depth).toBe(
      false,
    );
    expect(discardRes.resilience_assessment.overall_liquidity_verdict).toBe(
      "UNVERIFIED_DEGRADED_BOOK",
    );

    // 2. Client-side duplicate overflow propagation (1e308 + 1e308 serialized in JSON)
    const clientOverflowSnap = await makeSolSnapshot(
      [
        [99.5, 1e308],
        [99.5, 1e308],
        [99.0, 1000],
      ],
      [[100.5, 1000]],
      100,
    );
    expect(clientOverflowSnap.book_integrity_status).toBe("DEGRADED_SANITIZED");
    expect(
      clientOverflowSnap.orderbook_sanitization?.duplicate_overflow_detected,
    ).toBe(true);
    expect(
      clientOverflowSnap.orderbook_sanitization?.bid_overflow_detected,
    ).toBe(true);

    const overflowRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      clientOverflowSnap,
    );
    expect(
      overflowRes.market_context.orderbook_sanitization
        .duplicate_overflow_detected,
    ).toBe(true);
    expect(
      overflowRes.market_context.orderbook_sanitization
        .discarded_bid_levels_count,
    ).toBe(2);
    expect(
      overflowRes.exit_execution_estimate.duplicate_overflow_detected,
    ).toBe(true);
    expect(
      overflowRes.exit_execution_estimate.discarded_invalid_levels_count,
    ).toBe(2);
    expect(overflowRes.exit_execution_estimate.coverage_status).toBe(
      "UNVERIFIED_SANITIZED_DEPTH",
    );
    expect(overflowRes.resilience_assessment.overall_liquidity_verdict).toBe(
      "UNVERIFIED_DEGRADED_BOOK",
    );
  });

  it("handles opposite-side-only corruption for both Long and Short while preserving valid closing-side depth (P1)", async () => {
    const cleanSnap = await makeSolSnapshot(
      [[99.5, 1000]],
      [[100.5, 1000]],
      100,
    );

    // 1. Long close: clean bids, corrupted asks (NaN size)
    const longOppCorruptSnap: PerpsMarketSnapshot = {
      ...cleanSnap,
      orderbook_sanitization: undefined,
      bids: [
        [99.5, 600],
        [99.0, 600],
      ],
      asks: [
        [100.5, Number.NaN],
        [101.0, 500],
      ],
    };
    const longRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      longOppCorruptSnap,
    );
    // Whole-book integrity degraded & mid/spread suppressed
    expect(longRes.market_context.book_integrity_status).toBe(
      "DEGRADED_SANITIZED",
    );
    expect(longRes.market_context.opposite_side_corrupted).toBe(true);
    expect(longRes.market_context.mid_price).toBeNull();
    expect(longRes.market_context.spread_bps).toBeNull();
    expect(longRes.exit_execution_estimate.close_cost_vs_mid_bps).toBeNull();
    expect(
      longRes.exit_execution_estimate.total_estimated_exit_friction_bps,
    ).toBeNull();
    expect(longRes.resilience_assessment.overall_liquidity_verdict).toBe(
      "UNVERIFIED_DEGRADED_BOOK",
    );
    expect(
      longRes.resilience_assessment.dimensions.find(
        (d) => d.key === "book_coverage",
      )?.status,
    ).not.toBe("FAVORABLE");
    // Closing-side depth itself explicitly marked clean & valid
    expect(longRes.market_context.closing_side_depth_integrity).toBe(
      "COMPLETE_VISIBLE_BOOK",
    );
    expect(longRes.exit_execution_estimate.coverage_trust_status).toBe(
      "AUTHORITATIVE_VISIBLE_BOOK",
    );
    expect(longRes.exit_execution_estimate.coverage_status).toBe("FULL_DEPTH");
    expect(longRes.exit_execution_estimate.coverage_pct).toBe(100);
    expect(longRes.exit_execution_estimate.discarded_invalid_levels_count).toBe(
      0,
    );
    expect(longRes.exit_execution_estimate.vwap_close_price).toBe(99.5);
    expect(longRes.exit_execution_estimate.close_cost_vs_mark_bps).toBe(50);
    expect(longRes.depth_ladder[0]?.is_sanitized_subset).toBe(false);

    // 2. Short close: corrupted bids (overflow), clean asks
    const shortOppCorruptSnap: PerpsMarketSnapshot = {
      ...cleanSnap,
      orderbook_sanitization: undefined,
      bids: [
        [99.5, 1e308],
        [99.5, 1e308],
        [99.0, 500],
      ],
      asks: [
        [100.5, 600],
        [101.0, 600],
      ],
    };
    const shortRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "short", notional_usd: 50_000, leverage: 5 },
      shortOppCorruptSnap,
    );
    expect(shortRes.market_context.book_integrity_status).toBe(
      "DEGRADED_SANITIZED",
    );
    expect(shortRes.market_context.opposite_side_corrupted).toBe(true);
    expect(shortRes.market_context.closing_side_depth_integrity).toBe(
      "COMPLETE_VISIBLE_BOOK",
    );
    expect(shortRes.market_context.mid_price).toBeNull();
    expect(shortRes.market_context.spread_bps).toBeNull();
    expect(shortRes.exit_execution_estimate.close_cost_vs_mid_bps).toBeNull();
    expect(shortRes.exit_execution_estimate.coverage_trust_status).toBe(
      "AUTHORITATIVE_VISIBLE_BOOK",
    );
    expect(shortRes.exit_execution_estimate.coverage_status).toBe("FULL_DEPTH");
    expect(shortRes.exit_execution_estimate.duplicate_overflow_detected).toBe(
      false,
    );
    expect(shortRes.exit_execution_estimate.vwap_close_price).toBe(100.5);
    expect(shortRes.resilience_assessment.overall_liquidity_verdict).toBe(
      "UNVERIFIED_DEGRADED_BOOK",
    );
    expect(
      shortRes.resilience_assessment.dimensions.find(
        (d) => d.key === "data_freshness",
      )?.status,
    ).toBe("CRITICAL_RISK");

    // 3. Clean uncorrupted book retains authoritative NORMAL / FULL_DEPTH / FAVORABLE behavior
    const cleanRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      cleanSnap,
    );
    expect(cleanRes.market_context.book_integrity_status).toBe("NORMAL");
    expect(cleanRes.market_context.closing_side_depth_integrity).toBe(
      "COMPLETE_VISIBLE_BOOK",
    );
    expect(cleanRes.market_context.opposite_side_corrupted).toBe(false);
    expect(cleanRes.market_context.mid_price).toBe(100);
    expect(cleanRes.market_context.spread_bps).toBe(100);
    expect(cleanRes.exit_execution_estimate.coverage_status).toBe("FULL_DEPTH");
    expect(cleanRes.exit_execution_estimate.coverage_trust_status).toBe(
      "AUTHORITATIVE_VISIBLE_BOOK",
    );
    expect(cleanRes.exit_execution_estimate.cost_basis_scope).toBe(
      "FULL_POSITION",
    );
    expect(cleanRes.exit_execution_estimate.sufficient_visible_depth).toBe(
      true,
    );
    expect(cleanRes.resilience_assessment.overall_liquidity_verdict).toBe(
      "SUFFICIENT_VISIBLE_BOOK_DEPTH",
    );
    expect(
      cleanRes.resilience_assessment.dimensions.find(
        (d) => d.key === "book_coverage",
      )?.status,
    ).toBe("FAVORABLE");
  });

  it("blocks explicit bookIntegrityStatus: NORMAL bypass in direct walkOrderBookForClose calls (Defect 1)", () => {
    // 1. Explicit NORMAL with negative-size level
    const negWalk = walkOrderBookForClose({
      side: "long",
      levels: [
        [99.5, 1000],
        [99.0, -5],
      ],
      targetBaseSize: 500,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
      bookIntegrityStatus: "NORMAL",
    });
    expect(negWalk.book_integrity_status).toBe("DEGRADED_SANITIZED");
    expect(negWalk.discarded_invalid_levels_count).toBe(1);
    expect(negWalk.close_cost_vs_mid_bps).toBeNull();
    expect(negWalk.total_estimated_exit_friction_bps).toBeNull();
    expect(negWalk.coverage_status).toBe("UNVERIFIED_SANITIZED_DEPTH");
    expect(negWalk.coverage_trust_status).toBe("UNVERIFIED_SANITIZED_SUBSET");
    expect(negWalk.sufficient_visible_depth).toBe(false);
    expect(negWalk.sanitized_subset_covers_position).toBe(true);
    expect(negWalk.vwap_close_price).toBe(99.5);

    // 2. Explicit NORMAL with NaN and Infinity input
    const nanInfWalk = walkOrderBookForClose({
      side: "short",
      levels: [
        [100.5, 1000],
        [101.0, Number.NaN],
        [101.5, Number.POSITIVE_INFINITY],
      ],
      targetBaseSize: 500,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
      bookIntegrityStatus: "NORMAL",
    });
    expect(nanInfWalk.book_integrity_status).toBe("DEGRADED_SANITIZED");
    expect(nanInfWalk.discarded_invalid_levels_count).toBe(2);
    expect(nanInfWalk.close_cost_vs_mid_bps).toBeNull();
    expect(nanInfWalk.total_estimated_exit_friction_bps).toBeNull();
    expect(nanInfWalk.coverage_status).toBe("UNVERIFIED_SANITIZED_DEPTH");
    expect(nanInfWalk.sufficient_visible_depth).toBe(false);

    // 3. Explicit NORMAL with crossed/locked levels
    const crossedWalk = walkOrderBookForClose({
      side: "long",
      levels: [[101.0, 1000]],
      targetBaseSize: 500,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
      bookIntegrityStatus: "NORMAL",
    });
    expect(crossedWalk.book_integrity_status).toBe("CROSSED_OR_LOCKED");
    expect(crossedWalk.close_cost_vs_mid_bps).toBeNull();
    expect(crossedWalk.total_estimated_exit_friction_bps).toBeNull();

    const lockedWalk = walkOrderBookForClose({
      side: "short",
      levels: [[100.0, 1000]],
      targetBaseSize: 500,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
      bookIntegrityStatus: "NORMAL",
    });
    expect(lockedWalk.book_integrity_status).toBe("CROSSED_OR_LOCKED");
    expect(lockedWalk.close_cost_vs_mid_bps).toBeNull();
    expect(lockedWalk.total_estimated_exit_friction_bps).toBeNull();

    // 4. Explicit NORMAL with a clean book preserves prior behavior
    const cleanWalk = walkOrderBookForClose({
      side: "long",
      levels: [[99.5, 1000]],
      targetBaseSize: 500,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
      bookIntegrityStatus: "NORMAL",
    });
    expect(cleanWalk.book_integrity_status).toBe("NORMAL");
    expect(cleanWalk.close_cost_vs_mid_bps).toBe(50);
    expect(cleanWalk.total_estimated_exit_friction_bps).toBe(53.5);
    expect(cleanWalk.coverage_status).toBe("FULL_DEPTH");
    expect(cleanWalk.coverage_trust_status).toBe("AUTHORITATIVE_VISIBLE_BOOK");
    expect(cleanWalk.sufficient_visible_depth).toBe(true);

    // 5. Audit counterexample (Fix 1): contradictory callerStatus="EMPTY" with valid non-empty levels
    //    must never produce EMPTY + FULL_DEPTH and must keep mid-relative metrics strictly suppressed.
    const contradictoryEmptyWalk = walkOrderBookForClose({
      side: "long",
      levels: [[99.5, 500]],
      targetBaseSize: 100,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
      bookIntegrityStatus: "EMPTY",
    });
    expect(contradictoryEmptyWalk.book_integrity_status).toBe("ONE_SIDED");
    expect(contradictoryEmptyWalk.book_integrity_status).not.toBe("EMPTY");
    expect(contradictoryEmptyWalk.filled_base_size).toBe(100);
    expect(contradictoryEmptyWalk.coverage_status).toBe("FULL_DEPTH");
    expect(contradictoryEmptyWalk.coverage_trust_status).toBe(
      "AUTHORITATIVE_VISIBLE_BOOK",
    );
    expect(contradictoryEmptyWalk.close_cost_vs_mid_bps).toBeNull();
    expect(contradictoryEmptyWalk.close_cost_vs_mid_usd).toBeNull();
    expect(
      contradictoryEmptyWalk.total_estimated_exit_friction_bps,
    ).toBeNull();
    expect(
      contradictoryEmptyWalk.total_estimated_exit_friction_usd,
    ).toBeNull();

    // 6. Legitimate whole-book ONE_SIDED (both empty closing side and non-empty closing side)
    const oneSidedEmptyClosing = walkOrderBookForClose({
      side: "long",
      levels: [],
      targetBaseSize: 100,
      midPrice: null,
      markPrice: 100,
      takerFeeRate: 0.00035,
      bookIntegrityStatus: "ONE_SIDED",
    });
    expect(oneSidedEmptyClosing.book_integrity_status).toBe("ONE_SIDED");
    expect(oneSidedEmptyClosing.coverage_status).toBe("ZERO_DEPTH");
    expect(oneSidedEmptyClosing.close_cost_vs_mid_bps).toBeNull();

    const oneSidedFilledClosing = walkOrderBookForClose({
      side: "long",
      levels: [[99.5, 500]],
      targetBaseSize: 100,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
      bookIntegrityStatus: "ONE_SIDED",
    });
    expect(oneSidedFilledClosing.book_integrity_status).toBe("ONE_SIDED");
    expect(oneSidedFilledClosing.coverage_status).toBe("FULL_DEPTH");
    expect(oneSidedFilledClosing.close_cost_vs_mid_bps).toBeNull();

    // 7. Caller NORMAL on empty levels cannot override discovered EMPTY;
    //    caller EMPTY on genuinely empty levels stays EMPTY;
    //    caller EMPTY on overflowed or crossed levels yields DEGRADED_SANITIZED / CROSSED_OR_LOCKED.
    const normalOnEmpty = walkOrderBookForClose({
      side: "long",
      levels: [],
      targetBaseSize: 100,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
      bookIntegrityStatus: "NORMAL",
    });
    expect(normalOnEmpty.book_integrity_status).toBe("EMPTY");
    expect(normalOnEmpty.coverage_status).toBe("ZERO_DEPTH");
    expect(normalOnEmpty.close_cost_vs_mid_bps).toBeNull();

    const trueEmpty = walkOrderBookForClose({
      side: "long",
      levels: [],
      targetBaseSize: 100,
      midPrice: null,
      markPrice: 100,
      takerFeeRate: 0.00035,
      bookIntegrityStatus: "EMPTY",
    });
    expect(trueEmpty.book_integrity_status).toBe("EMPTY");
    expect(trueEmpty.coverage_status).toBe("ZERO_DEPTH");

    const emptyCallerAllOverflow = walkOrderBookForClose({
      side: "long",
      levels: [
        [99.5, 1e308],
        [99.5, 1e308],
      ],
      targetBaseSize: 100,
      midPrice: null,
      markPrice: 100,
      takerFeeRate: 0.00035,
      bookIntegrityStatus: "EMPTY",
    });
    expect(emptyCallerAllOverflow.book_integrity_status).toBe(
      "DEGRADED_SANITIZED",
    );
    expect(emptyCallerAllOverflow.coverage_status).toBe("ZERO_DEPTH");
    expect(emptyCallerAllOverflow.coverage_trust_status).toBe(
      "UNVERIFIED_SANITIZED_SUBSET",
    );

    const emptyCallerCrossed = walkOrderBookForClose({
      side: "long",
      levels: [[100.5, 500]],
      targetBaseSize: 100,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
      bookIntegrityStatus: "EMPTY",
    });
    expect(emptyCallerCrossed.book_integrity_status).toBe("CROSSED_OR_LOCKED");
    expect(emptyCallerCrossed.close_cost_vs_mid_bps).toBeNull();
  });

  it("aggregates partial/legacy and mixed client+engine overflow diagnostics without double-counting or fabricating counts (Defect 3)", async () => {
    const cleanSnap = await makeSolSnapshot(
      [[99.5, 1000]],
      [[100.5, 1000]],
      100,
    );

    // 1. Exact reported audit counterexample: partial legacy prior (overflow_prices_count=1, bid discards=2, ask discards=0, no per-side counts) + 1 new engine ask overflow
    const legacyCounterexampleSnap: PerpsMarketSnapshot = {
      ...cleanSnap,
      bids: [[99.5, 1000]],
      asks: [
        [100.5, 1000],
        [101.0, 1e308],
        [101.0, 1e308],
      ],
      orderbook_sanitization: {
        discarded_invalid_levels_count: 2,
        discarded_bid_levels_count: 2,
        discarded_ask_levels_count: 0,
        duplicate_overflow_detected: true,
        overflow_prices_count: 1,
      } as unknown as NonNullable<PerpsMarketSnapshot["orderbook_sanitization"]>,
    };
    const legacyRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      legacyCounterexampleSnap,
    );
    expect(
      legacyRes.market_context.orderbook_sanitization.overflow_prices_count,
    ).toBe(2);
    expect(
      legacyRes.market_context.orderbook_sanitization.bid_overflow_detected,
    ).toBe(true);
    expect(
      legacyRes.market_context.orderbook_sanitization.ask_overflow_detected,
    ).toBe(true);
    expect(
      legacyRes.market_context.orderbook_sanitization.bid_overflow_prices_count,
    ).toBe(1);
    expect(
      legacyRes.market_context.orderbook_sanitization.ask_overflow_prices_count,
    ).toBe(1);
    expect(
      legacyRes.market_context.orderbook_sanitization
        .discarded_invalid_levels_count,
    ).toBe(4);

    // 2. Ambiguous legacy prior (both sides had discards, aggregate overflow_prices_count=3, no per-side counts) + 1 new engine ask overflow -> per-side counts explicitly null (unknown), aggregate exact 4
    const ambiguousLegacySnap: PerpsMarketSnapshot = {
      ...cleanSnap,
      bids: [[99.5, 1000]],
      asks: [
        [100.5, 1000],
        [101.0, 1e308],
        [101.0, 1e308],
      ],
      orderbook_sanitization: {
        discarded_invalid_levels_count: 4,
        discarded_bid_levels_count: 2,
        discarded_ask_levels_count: 2,
        duplicate_overflow_detected: true,
        overflow_prices_count: 3,
      } as unknown as NonNullable<PerpsMarketSnapshot["orderbook_sanitization"]>,
    };
    const ambiguousRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      ambiguousLegacySnap,
    );
    expect(
      ambiguousRes.market_context.orderbook_sanitization.overflow_prices_count,
    ).toBe(4);
    expect(
      ambiguousRes.market_context.orderbook_sanitization.bid_overflow_detected,
    ).toBe(true);
    expect(
      ambiguousRes.market_context.orderbook_sanitization.ask_overflow_detected,
    ).toBe(true);
    expect(
      ambiguousRes.market_context.orderbook_sanitization
        .bid_overflow_prices_count,
    ).toBeNull();
    expect(
      ambiguousRes.market_context.orderbook_sanitization
        .ask_overflow_prices_count,
    ).toBeNull();

    // 3. Mixed client + engine discards and overflows with full prior per-side counts (zero double-counting)
    const mixedSnap: PerpsMarketSnapshot = {
      ...cleanSnap,
      bids: [
        [99.5, 1000],
        [99.0, -5],
      ],
      asks: [
        [100.5, 1000],
        [101.0, 1e308],
        [101.0, 1e308],
      ],
      orderbook_sanitization: {
        discarded_invalid_levels_count: 3,
        discarded_bid_levels_count: 2,
        discarded_ask_levels_count: 1,
        duplicate_overflow_detected: true,
        bid_overflow_detected: true,
        ask_overflow_detected: false,
        overflow_prices_count: 1,
        bid_overflow_prices_count: 1,
        ask_overflow_prices_count: 0,
      },
    };
    const mixedRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      mixedSnap,
    );
    expect(mixedRes.market_context.orderbook_sanitization).toEqual({
      discarded_invalid_levels_count: 6,
      discarded_bid_levels_count: 3,
      discarded_ask_levels_count: 3,
      discarded_levels_detected: true,
      discarded_count_status: "EXACT",
      duplicate_overflow_detected: true,
      bid_overflow_detected: true,
      ask_overflow_detected: true,
      overflow_prices_count: 2,
      bid_overflow_prices_count: 1,
      ask_overflow_prices_count: 1,
    });
    expect(
      mixedRes.exit_execution_estimate.discarded_invalid_levels_count,
    ).toBe(3);
    expect(mixedRes.exit_execution_estimate.duplicate_overflow_detected).toBe(
      true,
    );

    // 4. Fix 1 (Case 1) — Bid count 1, ask flagged, ask count & aggregate missing ->
    //    ask count AND exact aggregate MUST both be null (never 1 or 0)
    const askFlaggedOmittedAggSnap: PerpsMarketSnapshot = {
      ...cleanSnap,
      bids: [[99.5, 1000]],
      asks: [[100.5, 1000]],
      orderbook_sanitization: {
        discarded_invalid_levels_count: 4,
        discarded_bid_levels_count: 2,
        discarded_ask_levels_count: 2,
        duplicate_overflow_detected: true,
        bid_overflow_detected: true,
        ask_overflow_detected: true,
        bid_overflow_prices_count: 1,
      } as unknown as NonNullable<PerpsMarketSnapshot["orderbook_sanitization"]>,
    };
    const askFlaggedRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      askFlaggedOmittedAggSnap,
    );
    expect(
      askFlaggedRes.market_context.orderbook_sanitization.overflow_prices_count,
    ).toBeNull();
    expect(
      askFlaggedRes.market_context.orderbook_sanitization
        .bid_overflow_prices_count,
    ).toBe(1);
    expect(
      askFlaggedRes.market_context.orderbook_sanitization
        .ask_overflow_prices_count,
    ).toBeNull();
    expect(
      askFlaggedRes.market_context.orderbook_sanitization.ask_overflow_detected,
    ).toBe(true);
    // All 3 narrative outputs must report unknown aggregate rather than misleading "1" or "0"
    const askFlaggedFreshnessDim =
      askFlaggedRes.resilience_assessment.dimensions.find(
        (d) => d.key === "data_freshness",
      );
    const askFlaggedOverflowRisk =
      askFlaggedRes.resilience_assessment.main_risks.find((r) =>
        r.includes("duplicate-price aggregation overflow"),
      );
    expect(askFlaggedFreshnessDim?.explanation).toContain(
      "an unknown number of price level(s)",
    );
    expect(askFlaggedFreshnessDim?.explanation).not.toMatch(
      /across [01] (price )?level/,
    );
    expect(askFlaggedOverflowRisk).toContain(
      "an unknown number of price level(s)",
    );
    expect(askFlaggedOverflowRisk).not.toMatch(/at [01] (price )?level/);
    expect(askFlaggedRes.resilience_assessment.plain_language_summary).toContain(
      "an unknown number of price level(s)",
    );
    expect(
      askFlaggedRes.resilience_assessment.plain_language_summary,
    ).not.toMatch(/at [01] (price )?level/);

    // 4b. Same unknown-aggregate prior + 1 newly discovered engine ask overflow ->
    //     aggregate remains null (never fabricates exact total 2 from unknown prior)
    const askFlaggedPlusEngineRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      {
        ...askFlaggedOmittedAggSnap,
        asks: [
          [100.5, 1000],
          [101.0, 1e308],
          [101.0, 1e308],
        ],
      },
    );
    expect(
      askFlaggedPlusEngineRes.market_context.orderbook_sanitization
        .overflow_prices_count,
    ).toBeNull();
    expect(
      askFlaggedPlusEngineRes.market_context.orderbook_sanitization
        .bid_overflow_prices_count,
    ).toBe(1);
    expect(
      askFlaggedPlusEngineRes.market_context.orderbook_sanitization
        .ask_overflow_prices_count,
    ).toBeNull();

    // 4c. Fix 1 (Case 2) — Bid count=1, ask flagged, explicit aggregate=1 (contradicts bid=1 + ask>=1) ->
    //     both ask count AND aggregate MUST be null
    const askFlaggedZeroRemainderRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      {
        ...cleanSnap,
        orderbook_sanitization: {
          discarded_invalid_levels_count: 4,
          discarded_bid_levels_count: 2,
          discarded_ask_levels_count: 2,
          duplicate_overflow_detected: true,
          bid_overflow_detected: true,
          ask_overflow_detected: true,
          overflow_prices_count: 1,
          bid_overflow_prices_count: 1,
        } as unknown as NonNullable<
          PerpsMarketSnapshot["orderbook_sanitization"]
        >,
      },
    );
    expect(
      askFlaggedZeroRemainderRes.market_context.orderbook_sanitization
        .overflow_prices_count,
    ).toBeNull();
    expect(
      askFlaggedZeroRemainderRes.market_context.orderbook_sanitization
        .bid_overflow_prices_count,
    ).toBe(1);
    expect(
      askFlaggedZeroRemainderRes.market_context.orderbook_sanitization
        .ask_overflow_prices_count,
    ).toBeNull();

    // 4d. Fix 1 (Case 3) — Both sides flagged, no counts, no aggregate ->
    //     aggregate and per-side counts MUST all be null (NEVER 0) and narratives never print "0 level(s)"
    const bothFlaggedEmptyRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      {
        ...cleanSnap,
        orderbook_sanitization: {
          discarded_invalid_levels_count: 4,
          discarded_bid_levels_count: 2,
          discarded_ask_levels_count: 2,
          duplicate_overflow_detected: true,
          bid_overflow_detected: true,
          ask_overflow_detected: true,
        } as unknown as NonNullable<
          PerpsMarketSnapshot["orderbook_sanitization"]
        >,
      },
    );
    expect(
      bothFlaggedEmptyRes.market_context.orderbook_sanitization
        .overflow_prices_count,
    ).toBeNull();
    expect(
      bothFlaggedEmptyRes.market_context.orderbook_sanitization
        .bid_overflow_prices_count,
    ).toBeNull();
    expect(
      bothFlaggedEmptyRes.market_context.orderbook_sanitization
        .ask_overflow_prices_count,
    ).toBeNull();
    const bothFlaggedFreshness =
      bothFlaggedEmptyRes.resilience_assessment.dimensions.find(
        (d) => d.key === "data_freshness",
      );
    const bothFlaggedRisk =
      bothFlaggedEmptyRes.resilience_assessment.main_risks.find((r) =>
        r.includes("duplicate-price aggregation overflow"),
      );
    expect(bothFlaggedFreshness?.explanation).toContain(
      "an unknown number of price level(s)",
    );
    expect(bothFlaggedFreshness?.explanation).not.toContain("0 ");
    expect(bothFlaggedRisk).toContain("an unknown number of price level(s)");
    expect(bothFlaggedRisk).not.toMatch(/at 0 (price )?level/);
    expect(
      bothFlaggedEmptyRes.resilience_assessment.plain_language_summary,
    ).toContain("an unknown number of price level(s)");
    expect(
      bothFlaggedEmptyRes.resilience_assessment.plain_language_summary,
    ).not.toMatch(/at 0 (price )?level/);

    // 4e. Fix 1 (Case 4) — Both sides flagged, known bid count=2, insufficient aggregate=2 (and <2) ->
    //     ask count AND aggregate MUST both be null
    const insufficientAggRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      {
        ...cleanSnap,
        orderbook_sanitization: {
          discarded_invalid_levels_count: 6,
          discarded_bid_levels_count: 4,
          discarded_ask_levels_count: 2,
          duplicate_overflow_detected: true,
          bid_overflow_detected: true,
          ask_overflow_detected: true,
          overflow_prices_count: 2,
          bid_overflow_prices_count: 2,
        } as unknown as NonNullable<
          PerpsMarketSnapshot["orderbook_sanitization"]
        >,
      },
    );
    expect(
      insufficientAggRes.market_context.orderbook_sanitization
        .overflow_prices_count,
    ).toBeNull();
    expect(
      insufficientAggRes.market_context.orderbook_sanitization
        .bid_overflow_prices_count,
    ).toBe(2);
    expect(
      insufficientAggRes.market_context.orderbook_sanitization
        .ask_overflow_prices_count,
    ).toBeNull();

    // 4f. Fix 1 (Case 5) — Both sides flagged with consistent exact aggregate=3, bid count=1 -> exact subtraction gives ask=2, total=3
    const askFlaggedExactRemainderRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      {
        ...cleanSnap,
        orderbook_sanitization: {
          discarded_invalid_levels_count: 6,
          discarded_bid_levels_count: 2,
          discarded_ask_levels_count: 4,
          duplicate_overflow_detected: true,
          bid_overflow_detected: true,
          ask_overflow_detected: true,
          overflow_prices_count: 3,
          bid_overflow_prices_count: 1,
        } as unknown as NonNullable<
          PerpsMarketSnapshot["orderbook_sanitization"]
        >,
      },
    );
    expect(
      askFlaggedExactRemainderRes.market_context.orderbook_sanitization
        .overflow_prices_count,
    ).toBe(3);
    expect(
      askFlaggedExactRemainderRes.market_context.orderbook_sanitization
        .bid_overflow_prices_count,
    ).toBe(1);
    expect(
      askFlaggedExactRemainderRes.market_context.orderbook_sanitization
        .ask_overflow_prices_count,
    ).toBe(2);

    // 5. Fix 1 (Symmetric) — Bid flagged, bid count missing, ask count known, aggregate omitted ->
    //    bid count AND exact aggregate MUST both be null
    const bidFlaggedOmittedAggSnap: PerpsMarketSnapshot = {
      ...cleanSnap,
      bids: [[99.5, 1000]],
      asks: [[100.5, 1000]],
      orderbook_sanitization: {
        discarded_invalid_levels_count: 4,
        discarded_bid_levels_count: 2,
        discarded_ask_levels_count: 2,
        duplicate_overflow_detected: true,
        bid_overflow_detected: true,
        ask_overflow_detected: true,
        ask_overflow_prices_count: 1,
      } as unknown as NonNullable<PerpsMarketSnapshot["orderbook_sanitization"]>,
    };
    const bidFlaggedRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "short", notional_usd: 50_000, leverage: 5 },
      bidFlaggedOmittedAggSnap,
    );
    expect(
      bidFlaggedRes.market_context.orderbook_sanitization.overflow_prices_count,
    ).toBeNull();
    expect(
      bidFlaggedRes.market_context.orderbook_sanitization
        .bid_overflow_prices_count,
    ).toBeNull();
    expect(
      bidFlaggedRes.market_context.orderbook_sanitization
        .ask_overflow_prices_count,
    ).toBe(1);
    expect(
      bidFlaggedRes.market_context.orderbook_sanitization.bid_overflow_detected,
    ).toBe(true);

    // 5b. Symmetric exact subtraction: bid flagged, bid count missing, ask count=1, explicit aggregate=4 -> bid=3, total=4
    const bidFlaggedExactRemainderRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "short", notional_usd: 50_000, leverage: 5 },
      {
        ...cleanSnap,
        orderbook_sanitization: {
          discarded_invalid_levels_count: 8,
          discarded_bid_levels_count: 6,
          discarded_ask_levels_count: 2,
          duplicate_overflow_detected: true,
          bid_overflow_detected: true,
          ask_overflow_detected: true,
          overflow_prices_count: 4,
          ask_overflow_prices_count: 1,
        } as unknown as NonNullable<
          PerpsMarketSnapshot["orderbook_sanitization"]
        >,
      },
    );
    expect(
      bidFlaggedExactRemainderRes.market_context.orderbook_sanitization
        .overflow_prices_count,
    ).toBe(4);
    expect(
      bidFlaggedExactRemainderRes.market_context.orderbook_sanitization
        .bid_overflow_prices_count,
    ).toBe(3);
    expect(
      bidFlaggedExactRemainderRes.market_context.orderbook_sanitization
        .ask_overflow_prices_count,
    ).toBe(1);

    // 6. Fix 1 (Case 7) — Clean no-overflow snapshot remains exact 0 across aggregate and both sides
    const cleanNoOverflowRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      cleanSnap,
    );
    expect(
      cleanNoOverflowRes.market_context.orderbook_sanitization,
    ).toEqual({
      discarded_invalid_levels_count: 0,
      discarded_bid_levels_count: 0,
      discarded_ask_levels_count: 0,
      discarded_levels_detected: false,
      discarded_count_status: "EXACT",
      duplicate_overflow_detected: false,
      bid_overflow_detected: false,
      ask_overflow_detected: false,
      overflow_prices_count: 0,
      bid_overflow_prices_count: 0,
      ask_overflow_prices_count: 0,
    });
    expect(
      cleanNoOverflowRes.stress_scenarios.every(
        (s) => s.stressed_coverage_trust_status === "AUTHORITATIVE_VISIBLE_BOOK",
      ),
    ).toBe(true);

    // 7. Fix 1 & Fix 3 — JSON + SQLite round-trip preserves null overflow_prices_count,
    //    null per-side attribution, and per-scenario stressed_coverage_trust_status
    expect(
      askFlaggedRes.stress_scenarios.every(
        (s) => s.stressed_coverage_trust_status === "UNVERIFIED_SANITIZED_SUBSET",
      ),
    ).toBe(true);
    const jsonRoundTrip = JSON.parse(
      JSON.stringify(askFlaggedRes),
    ) as typeof askFlaggedRes;
    expect(
      jsonRoundTrip.market_context.orderbook_sanitization.overflow_prices_count,
    ).toBeNull();
    expect(
      jsonRoundTrip.market_context.orderbook_sanitization
        .ask_overflow_prices_count,
    ).toBeNull();
    expect(
      jsonRoundTrip.stress_scenarios.every(
        (s) => s.stressed_coverage_trust_status === "UNVERIFIED_SANITIZED_SUBSET",
      ),
    ).toBe(true);

    const repo = new MvpAssessmentRepository(":memory:");
    try {
      const saved = repo.savePerpsAssessment(askFlaggedRes);
      const loaded = repo.getPerpsAssessmentById(saved.saved_id);
      expect(loaded).not.toBeNull();
      expect(
        loaded?.assessment.market_context.orderbook_sanitization
          .overflow_prices_count,
      ).toBeNull();
      expect(
        loaded?.assessment.market_context.orderbook_sanitization
          .bid_overflow_prices_count,
      ).toBe(1);
      expect(
        loaded?.assessment.market_context.orderbook_sanitization
          .ask_overflow_prices_count,
      ).toBeNull();
      expect(
        loaded?.assessment.stress_scenarios.every(
          (s) =>
            s.stressed_coverage_trust_status === "UNVERIFIED_SANITIZED_SUBSET",
        ),
      ).toBe(true);
    } finally {
      repo.close();
    }
  });

  it("preserves DEGRADED_SANITIZED and UNVERIFIED_DEGRADED_BOOK when all closing-side levels are lost to corruption", async () => {
    // 1. All bids overflowed while asks remain
    const allBidsOverflowSnap = await makeSolSnapshot(
      [
        [99.5, 1e308],
        [99.5, 1e308],
      ],
      [[100.5, 1000]],
      100,
    );
    expect(allBidsOverflowSnap.book_integrity_status).toBe(
      "DEGRADED_SANITIZED",
    );
    const res = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      allBidsOverflowSnap,
    );
    expect(res.market_context.book_integrity_status).toBe("DEGRADED_SANITIZED");
    expect(res.market_context.closing_side_depth_integrity).toBe(
      "UNVERIFIED_SANITIZED_SUBSET",
    );
    expect(res.resilience_assessment.overall_liquidity_verdict).toBe(
      "UNVERIFIED_DEGRADED_BOOK",
    );
    expect(res.exit_execution_estimate.coverage_pct).toBe(0);
    expect(res.exit_execution_estimate.filled_base_size).toBe(0);
    expect(res.exit_execution_estimate.coverage_status).toBe("ZERO_DEPTH");
    expect(res.exit_execution_estimate.coverage_trust_status).toBe(
      "UNVERIFIED_SANITIZED_SUBSET",
    );
    expect(res.exit_execution_estimate.sufficient_visible_depth).toBe(false);
    expect(res.exit_execution_estimate.duplicate_overflow_detected).toBe(true);
    expect(
      res.resilience_assessment.dimensions.find(
        (d) => d.key === "book_coverage",
      )?.status,
    ).toBe("CRITICAL_RISK");

    // 2. Both sides completely wiped out by NaN -> still DEGRADED_SANITIZED, NOT clean EMPTY
    const allCorruptSnap: PerpsMarketSnapshot = {
      ...allBidsOverflowSnap,
      orderbook_sanitization: undefined,
      bids: [[99.5, Number.NaN]],
      asks: [[100.5, Number.NaN]],
    };
    const allCorruptRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      allCorruptSnap,
    );
    expect(allCorruptRes.market_context.book_integrity_status).toBe(
      "DEGRADED_SANITIZED",
    );
    expect(allCorruptRes.resilience_assessment.overall_liquidity_verdict).toBe(
      "UNVERIFIED_DEGRADED_BOOK",
    );
    expect(allCorruptRes.exit_execution_estimate.coverage_trust_status).toBe(
      "UNVERIFIED_SANITIZED_SUBSET",
    );
  });

  it("persists and retrieves UNVERIFIED_DEGRADED_BOOK with nullable spread_bps and total_friction_bps in SQLite", async () => {
    const baseTransport = createMockTransport();
    const degradedClient = new PhoenixPerpsClient({
      nowMs: () => 1_796_000_000_000,
      transport: async (url, timeout) => {
        if (url.pathname === "/v1/view/orderbook/SOL") {
          return {
            status: 200,
            bodyText: JSON.stringify({
              slot: 478289950,
              symbol: "SOL",
              bids: [
                [99.5, 500],
                [99.0, 0],
                [98.5, 500],
              ],
              asks: [[100.5, 1000]],
            }),
          };
        }
        return baseTransport(url, timeout);
      },
    });
    const app = createMvpServer({
      dbPath: ":memory:",
      phoenixClient: degradedClient,
    });
    await new Promise<void>((res) => app.server.listen(0, "127.0.0.1", res));
    const port = (app.server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      const saveResp = await fetch(`${base}/api/perps/assessments?save=1`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: "SOL",
          side: "long",
          notional_usd: 50_000,
          leverage: 5,
        }),
      });
      expect(saveResp.status).toBe(200);
      const savedBody = (await saveResp.json()) as {
        saved_snapshot: { saved_id: string };
        market_context: {
          book_integrity_status: string;
          spread_bps: number | null;
        };
        exit_execution_estimate: {
          total_estimated_exit_friction_bps: number | null;
          coverage_trust_status: string;
        };
        resilience_assessment: { overall_liquidity_verdict: string };
      };
      expect(savedBody.market_context.book_integrity_status).toBe(
        "DEGRADED_SANITIZED",
      );
      expect(savedBody.market_context.spread_bps).toBeNull();
      expect(
        savedBody.exit_execution_estimate.total_estimated_exit_friction_bps,
      ).toBeNull();
      expect(savedBody.exit_execution_estimate.coverage_trust_status).toBe(
        "UNVERIFIED_SANITIZED_SUBSET",
      );
      expect(savedBody.resilience_assessment.overall_liquidity_verdict).toBe(
        "UNVERIFIED_DEGRADED_BOOK",
      );

      // List summary row preserves UNVERIFIED_DEGRADED_BOOK and null spread/friction
      const listResp = await fetch(`${base}/api/perps/assessments?symbol=SOL`);
      expect(listResp.status).toBe(200);
      const listBody = (await listResp.json()) as {
        count: number;
        assessments: Array<{
          saved_id: string;
          overall_verdict: string;
          spread_bps: number | null;
          total_friction_bps: number | null;
        }>;
      };
      expect(listBody.count).toBe(1);
      expect(listBody.assessments[0]?.overall_verdict).toBe(
        "UNVERIFIED_DEGRADED_BOOK",
      );
      expect(listBody.assessments[0]?.spread_bps).toBeNull();
      expect(listBody.assessments[0]?.total_friction_bps).toBeNull();

      // Single-record retrieval round-trips full degraded assessment cleanly
      const getResp = await fetch(
        `${base}/api/perps/assessments/${savedBody.saved_snapshot.saved_id}`,
      );
      expect(getResp.status).toBe(200);
      const getBody = (await getResp.json()) as {
        assessment: {
          market_context: {
            book_integrity_status: string;
            spread_bps: number | null;
            orderbook_sanitization: { discarded_bid_levels_count: number };
          };
          exit_execution_estimate: {
            total_estimated_exit_friction_bps: number | null;
            discarded_invalid_levels_count: number;
          };
          resilience_assessment: { overall_liquidity_verdict: string };
        };
      };
      expect(getBody.assessment.market_context.book_integrity_status).toBe(
        "DEGRADED_SANITIZED",
      );
      expect(getBody.assessment.market_context.spread_bps).toBeNull();
      expect(
        getBody.assessment.market_context.orderbook_sanitization
          .discarded_bid_levels_count,
      ).toBe(1);
      expect(
        getBody.assessment.exit_execution_estimate
          .total_estimated_exit_friction_bps,
      ).toBeNull();
      expect(
        getBody.assessment.exit_execution_estimate
          .discarded_invalid_levels_count,
      ).toBe(1);
      expect(
        getBody.assessment.resilience_assessment.overall_liquidity_verdict,
      ).toBe("UNVERIFIED_DEGRADED_BOOK");
    } finally {
      await app.close();
    }
  });

  it("guards roundSchemaMetric, safeRoundFinite, and computeTopOfBookMetrics against overflow and downgrades integrity on arithmetic failure", () => {
    const assertAllFiniteNumbers = (value: unknown, path = "$"): void => {
      if (typeof value === "number") {
        expect(Number.isFinite(value), `Non-finite number at ${path}: ${value}`).toBe(true);
        return;
      }
      if (Array.isArray(value)) {
        value.forEach((item, idx) => assertAllFiniteNumbers(item, `${path}[${idx}]`));
        return;
      }
      if (value && typeof value === "object") {
        for (const [k, v] of Object.entries(value)) {
          assertAllFiniteNumbers(v, `${path}.${k}`);
        }
      }
    };

    // 1. roundSchemaMetric / safeRoundFinite never overflow on large finite magnitudes
    expect(roundSchemaMetric(1e305, 6)).toBe(1e305);
    expect(safeRoundFinite(Number.MAX_VALUE, 2)).toBe(Number.MAX_VALUE);
    expect(roundSchemaMetric(12.3456789, 6)).toBe(12.345679);
    expect(roundSchemaMetric(0, 6)).toBe(0);
    expect(roundSchemaMetric(Number.NaN, 2)).toBeNull();
    expect(roundSchemaMetric(Number.POSITIVE_INFINITY, 2)).toBeNull();
    expect(roundSchemaMetric(Number.NEGATIVE_INFINITY, 2)).toBeNull();

    // 2. computeTopOfBookMetrics uses overflow-safe midpoint when bestBid + bestAsk overflows
    const hugeNormal = computeTopOfBookMetrics(
      [[1e308, 1]],
      [[1.5e308, 1]],
    );
    assertAllFiniteNumbers(hugeNormal);
    expect(hugeNormal.book_integrity_status).toBe("NORMAL");
    expect(hugeNormal.raw_mid_price).toBe(1.25e308);
    expect(hugeNormal.display_mid_price).toBe(1.25e308);
    expect(hugeNormal.spread_bps).toBe(4000);

    // 3. Direct-call inputs whose required top-of-book arithmetic fails (e.g. non-positive or overflowed diff)
    //    MUST NOT report NORMAL quality and must suppress midpoint/spread
    const failedDiffOverflow = computeTopOfBookMetrics(
      [[-1e308, 1]],
      [[1e308, 1]],
    );
    assertAllFiniteNumbers(failedDiffOverflow);
    expect(failedDiffOverflow.book_integrity_status).toBe("DEGRADED_SANITIZED");
    expect(failedDiffOverflow.raw_mid_price).toBeNull();
    expect(failedDiffOverflow.display_mid_price).toBeNull();
    expect(failedDiffOverflow.spread_bps).toBeNull();

    const failedZeroBid = computeTopOfBookMetrics([[0, 1]], [[100, 1]]);
    assertAllFiniteNumbers(failedZeroBid);
    expect(failedZeroBid.book_integrity_status).toBe("DEGRADED_SANITIZED");
    expect(failedZeroBid.raw_mid_price).toBeNull();
    expect(failedZeroBid.display_mid_price).toBeNull();
    expect(failedZeroBid.spread_bps).toBeNull();

    const failedNanTop = computeTopOfBookMetrics(
      [[Number.NaN, 1]],
      [[100, 1]],
    );
    assertAllFiniteNumbers(failedNanTop);
    expect(failedNanTop.book_integrity_status).toBe("DEGRADED_SANITIZED");
    expect(failedNanTop.raw_mid_price).toBeNull();
    expect(failedNanTop.spread_bps).toBeNull();
  });

  it("guards Phoenix client and exit-engine USD depth, base totals, concentration, depth ladder, stress math, and HTTP API against overflow", async () => {
    const assertAllFiniteNumbers = (value: unknown, path = "$"): void => {
      if (typeof value === "number") {
        expect(Number.isFinite(value), `Non-finite number at ${path}: ${value}`).toBe(true);
        return;
      }
      if (Array.isArray(value)) {
        value.forEach((item, idx) => assertAllFiniteNumbers(item, `${path}[${idx}]`));
        return;
      }
      if (value && typeof value === "object") {
        for (const [k, v] of Object.entries(value)) {
          assertAllFiniteNumbers(v, `${path}.${k}`);
        }
      }
    };

    // 1. computeAggregateDepthUsd: product overflow, cumulative-sum overflow, empty, normal
    expect(computeAggregateDepthUsd([])).toEqual({
      total_usd: 0,
      overflow_detected: false,
    });
    expect(computeAggregateDepthUsd([[99.5, 100]])).toEqual({
      total_usd: 9950,
      overflow_detected: false,
    });
    expect(computeAggregateDepthUsd([[1e200, 1e200]])).toEqual({
      total_usd: null,
      overflow_detected: true,
    });
    expect(
      computeAggregateDepthUsd([
        [1e200, 1e108],
        [0.99e200, 1e108],
      ]),
    ).toEqual({
      total_usd: null,
      overflow_detected: true,
    });

    // 2. PhoenixPerpsClient + HTTP API: finite levels whose cumulative USD sum overflows
    //    must report total_bid_depth_usd = null (never Infinity, never 0) and zero non-finite JSON values
    const baseTransport = createMockTransport();
    const overflowClient = new PhoenixPerpsClient({
      nowMs: () => 1_796_000_000_000,
      transport: async (url, timeout) => {
        if (url.pathname === "/v1/view/orderbook/SOL") {
          return {
            status: 200,
            bodyText: JSON.stringify({
              slot: 478289960,
              symbol: "SOL",
              bids: [
                [1e200, 1e108],
                [0.99e200, 1e108],
                [0.98e200, 1e108],
              ],
              asks: [[1.01e200, 1e108]],
            }),
          };
        }
        if (url.pathname === "/v1/market/SOL/mark-price") {
          return {
            status: 200,
            bodyText: JSON.stringify({
              slot: 478289960,
              symbol: "SOL",
              markPrice: { price: 1e200, slot: 478289960 },
            }),
          };
        }
        return baseTransport(url, timeout);
      },
    });

    const snap = await overflowClient.getMarketSnapshot("SOL");
    assertAllFiniteNumbers(snap);
    expect(snap.total_bid_depth_usd).toBeNull();
    expect(snap.total_ask_depth_usd).toBe(1.01e200 * 1e108);
    expect(snap.data_freshness.upstream_warning).toContain(
      "aggregate USD depth overflow on bid side",
    );

    // 3. Exit-engine concentration + depth ladder on cumulative USD overflow:
    //    top_1 stays finite (1e308), total_usd / top_3 / top_5 / share_pcts are explicitly null (never NaN/Infinity/0)
    const assessUsdOverflow = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      snap,
    );
    assertAllFiniteNumbers(assessUsdOverflow);
    expect(
      assessUsdOverflow.orderbook_concentration.total_visible_closing_depth_usd,
    ).toBeNull();
    expect(assessUsdOverflow.orderbook_concentration.top_1_level_usd).toBe(
      1e308,
    );
    expect(
      assessUsdOverflow.orderbook_concentration.top_3_levels_usd,
    ).toBeNull();
    expect(
      assessUsdOverflow.orderbook_concentration.top_5_levels_usd,
    ).toBeNull();
    expect(
      assessUsdOverflow.orderbook_concentration.top_1_level_share_pct,
    ).toBeNull();
    expect(
      assessUsdOverflow.orderbook_concentration.top_3_levels_share_pct,
    ).toBeNull();
    expect(
      assessUsdOverflow.orderbook_concentration.top_5_levels_share_pct,
    ).toBeNull();
    expect(
      assessUsdOverflow.orderbook_concentration.classification,
    ).toBe("UNAVAILABLE_NUMERIC_OVERFLOW");
    expect(
      assessUsdOverflow.orderbook_concentration.classification,
    ).not.toBe("HIGH_TOP_LEVEL_CONCENTRATION");
    const usdFullBand = assessUsdOverflow.depth_ladder.find(
      (b) => b.max_bps_from_mid === null,
    );
    expect(usdFullBand?.notional_usd).toBeNull();
    // USD overflow and base overflow are handled independently: base did NOT overflow
    expect(usdFullBand?.base_size).toBe(1e108 + 1e108 + 1e108);
    expect(usdFullBand?.covers_position_pct).toBe(100);
    const usdConcDim = assessUsdOverflow.resilience_assessment.dimensions.find(
      (d) => d.key === "book_concentration",
    );
    expect(usdConcDim?.status).toBe("INFO");
    expect(usdConcDim?.headline_value).toBe("Unavailable (numeric overflow)");

    // 4. Cumulative total-base overflow (2 finite levels summing > MAX_VALUE):
    //    depth ladder MUST report covers_position_pct = null (never false 100% or 0%)
    const baseOverflowSnap: PerpsMarketSnapshot = {
      ...snap,
      mark_price: 1,
      best_bid: 1,
      best_ask: 1.01,
      mid_price: 1.005,
      spread_bps: 99.5,
      bids: [
        [1, 1e308],
        [0.99, 1e308],
      ],
      asks: [[1.01, 1000]],
      total_bid_depth_usd: null,
      total_ask_depth_usd: 1010,
    };
    const assessBaseOverflow = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      baseOverflowSnap,
    );
    assertAllFiniteNumbers(assessBaseOverflow);
    expect(
      assessBaseOverflow.orderbook_concentration.total_visible_closing_base,
    ).toBeNull();
    expect(
      assessBaseOverflow.orderbook_concentration.total_visible_closing_depth_usd,
    ).toBeNull();
    expect(
      assessBaseOverflow.orderbook_concentration.classification,
    ).toBe("UNAVAILABLE_NUMERIC_OVERFLOW");
    expect(
      assessBaseOverflow.orderbook_concentration
        .position_share_of_visible_book_pct,
    ).toBeNull();
    const baseFullBand = assessBaseOverflow.depth_ladder.find(
      (b) => b.max_bps_from_mid === null,
    );
    expect(baseFullBand?.base_size).toBeNull();
    expect(baseFullBand?.notional_usd).toBeNull();
    expect(baseFullBand?.covers_position_pct).toBeNull();

    // 5. Stress arithmetic overflow (Short position where +20% adverse shock overflows stressedMark > MAX_VALUE)
    const hugeMarkShortSnap: PerpsMarketSnapshot = {
      ...snap,
      mark_price: 1.6e308,
      best_bid: 1.5e308,
      best_ask: 1.6e308,
      mid_price: 1.55e308,
      spread_bps: 645.16,
      bids: [[1.5e308, 1]],
      asks: [[1.6e308, 1]],
      total_bid_depth_usd: 1.5e308,
      total_ask_depth_usd: 1.6e308,
    };
    const assessStressOverflow = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "short", notional_usd: 50_000, leverage: 5 },
      hugeMarkShortSnap,
    );
    assertAllFiniteNumbers(assessStressOverflow);
    const severeShort = assessStressOverflow.stress_scenarios.find(
      (s) => s.scenario_id === "severe_liquidity_crunch",
    );
    expect(severeShort?.stressed_mark_price).toBeNull();
    expect(severeShort?.stressed_position_notional_usd).toBeNull();
    expect(severeShort?.stressed_unrealized_pnl_usd).toBeNull();
    expect(severeShort?.stressed_estimated_equity_usd).toBeNull();
    expect(severeShort?.illustrative_maintenance_margin.status).toBe(
      "UNAVAILABLE",
    );
    expect(
      severeShort?.illustrative_maintenance_margin
        .estimated_maintenance_margin_usd,
    ).toBeNull();
    expect(
      severeShort?.illustrative_maintenance_margin
        .estimated_buffer_above_maintenance_usd,
    ).toBeNull();

    // 6. Live HTTP API + SQLite save round-trip: zero NaN/Infinity tokens and nullable top_3_share_pct preserved
    const app = createMvpServer({
      dbPath: ":memory:",
      phoenixClient: overflowClient,
    });
    await new Promise<void>((res) => app.server.listen(0, "127.0.0.1", res));
    const port = (app.server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;
    try {
      const mktResp = await fetch(`${base}/api/perps/market/SOL`);
      expect(mktResp.status).toBe(200);
      const mktText = await mktResp.text();
      expect(mktText).not.toMatch(/\b(NaN|Infinity|-Infinity)\b/);
      const mktJson = JSON.parse(mktText) as {
        total_bid_depth_usd: number | null;
        total_ask_depth_usd: number | null;
      };
      expect(mktJson.total_bid_depth_usd).toBeNull();
      expect(mktJson.total_ask_depth_usd).toBe(1.01e200 * 1e108);

      const postResp = await fetch(`${base}/api/perps/assessments?save=1`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: "SOL",
          side: "long",
          notional_usd: 100_000,
          leverage: 5,
        }),
      });
      expect(postResp.status).toBe(200);
      const postText = await postResp.text();
      expect(postText).not.toMatch(/\b(NaN|Infinity|-Infinity)\b/);
      const postJson = JSON.parse(postText) as {
        saved_snapshot: { saved_id: string };
        orderbook_concentration: {
          total_visible_closing_depth_usd: number | null;
          top_3_levels_share_pct: number | null;
        };
      };
      expect(
        postJson.orderbook_concentration.total_visible_closing_depth_usd,
      ).toBeNull();
      expect(postJson.orderbook_concentration.top_3_levels_share_pct).toBeNull();
      expect(postJson.saved_snapshot.saved_id).toMatch(/^[0-9a-f-]{36}$/i);

      const listResp = await fetch(`${base}/api/perps/assessments?symbol=SOL`);
      expect(listResp.status).toBe(200);
      const listJson = (await listResp.json()) as {
        assessments: Array<{ top_3_share_pct: number | null }>;
      };
      expect(listJson.assessments[0]?.top_3_share_pct).toBeNull();
    } finally {
      await app.close();
    }
  });

  it("does not silently coerce unavailable stress cost into zero or classify unavailable stress as MODERATE", async () => {
    // Opposite-side corruption (zero-size ask discarded) suppresses mid-relative stressed
    // close cost (null) while closing-side depth (bids) remains sufficient and above illustrative MM.
    const oppCorruptSnap = await makeSolSnapshot(
      [[99.5, 5000]],
      [
        [100.5, 1000],
        [101.0, 0],
      ],
      100,
    );
    const res = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 2 },
      oppCorruptSnap,
    );
    const sharpStress = res.stress_scenarios[1]!;
    expect(sharpStress.stressed_sufficient_visible_depth).toBe(true);
    expect(sharpStress.illustrative_maintenance_margin.status).toBe(
      "ABOVE_ILLUSTRATIVE_MM",
    );
    expect(sharpStress.stressed_close_cost_vs_mid_bps).toBeNull();

    const stressDim = res.resilience_assessment.dimensions.find(
      (d) => d.key === "size_and_stress",
    );
    expect(stressDim?.status).toBe("INFO");
    expect(stressDim?.status).not.toBe("MODERATE");
    expect(stressDim?.explanation).toContain(
      "mid-relative stressed close cost is unavailable",
    );
  });

  it("preserves missing vs explicit-false flags, rejects contradictions, and enforces safe-integer overflow counts", async () => {
    const cleanSnap = await makeSolSnapshot(
      [[99.5, 1000]],
      [[100.5, 1000]],
      100,
    );
    const evalSan = (
      san: Record<string, unknown>,
      extra: Partial<PerpsMarketSnapshot> = {},
    ) =>
      evaluatePerpsExitResilience(
        { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
        {
          ...cleanSnap,
          ...extra,
          orderbook_sanitization:
            san as unknown as PerpsMarketSnapshot["orderbook_sanitization"],
        },
      ).market_context.orderbook_sanitization;

    // 1. Bid true, ask omitted (no clean-ask proof) -> ask must NOT be silently declared clean
    const bidTrueAskOmitted = evalSan({
      discarded_invalid_levels_count: 2,
      duplicate_overflow_detected: true,
      bid_overflow_detected: true,
      bid_overflow_prices_count: 1,
    });
    expect(bidTrueAskOmitted.bid_overflow_detected).toBe(true);
    expect(bidTrueAskOmitted.ask_overflow_detected).toBe(true);
    expect(bidTrueAskOmitted.bid_overflow_prices_count).toBe(1);
    expect(bidTrueAskOmitted.ask_overflow_prices_count).toBeNull();
    expect(bidTrueAskOmitted.overflow_prices_count).toBeNull();

    // 2. Ask true, bid omitted (symmetric) -> bid must NOT be silently declared clean
    const askTrueBidOmitted = evalSan({
      discarded_invalid_levels_count: 2,
      duplicate_overflow_detected: true,
      ask_overflow_detected: true,
      ask_overflow_prices_count: 1,
    });
    expect(askTrueBidOmitted.bid_overflow_detected).toBe(true);
    expect(askTrueBidOmitted.ask_overflow_detected).toBe(true);
    expect(askTrueBidOmitted.bid_overflow_prices_count).toBeNull();
    expect(askTrueBidOmitted.ask_overflow_prices_count).toBe(1);
    expect(askTrueBidOmitted.overflow_prices_count).toBeNull();

    // 3. Bid explicit false, ask omitted, with aggregate overflow evidence -> ask inferred true (2), bid clean (0)
    const bidFalseAskOmittedAgg = evalSan({
      discarded_invalid_levels_count: 4,
      duplicate_overflow_detected: true,
      bid_overflow_detected: false,
      overflow_prices_count: 2,
    });
    expect(bidFalseAskOmittedAgg.bid_overflow_detected).toBe(false);
    expect(bidFalseAskOmittedAgg.ask_overflow_detected).toBe(true);
    expect(bidFalseAskOmittedAgg.bid_overflow_prices_count).toBe(0);
    expect(bidFalseAskOmittedAgg.ask_overflow_prices_count).toBe(2);
    expect(bidFalseAskOmittedAgg.overflow_prices_count).toBe(2);

    // 4. Both explicit false with contradictory positive aggregate count -> conservative flags + all counts null
    const bothFalseContradict = evalSan({
      discarded_invalid_levels_count: 4,
      duplicate_overflow_detected: true,
      bid_overflow_detected: false,
      ask_overflow_detected: false,
      overflow_prices_count: 2,
    });
    expect(bothFalseContradict.bid_overflow_detected).toBe(true);
    expect(bothFalseContradict.ask_overflow_detected).toBe(true);
    expect(bothFalseContradict.bid_overflow_prices_count).toBeNull();
    expect(bothFalseContradict.ask_overflow_prices_count).toBeNull();
    expect(bothFalseContradict.overflow_prices_count).toBeNull();

    // 5. Per-side count contradictions (explicit bid flag true with count 0; explicit flag false with positive count)
    const flagTrueZeroCount = evalSan({
      discarded_invalid_levels_count: 4,
      duplicate_overflow_detected: true,
      bid_overflow_detected: true,
      ask_overflow_detected: true,
      bid_overflow_prices_count: 0,
      ask_overflow_prices_count: 1,
      overflow_prices_count: 2,
    });
    expect(flagTrueZeroCount.bid_overflow_prices_count).toBeNull();
    expect(flagTrueZeroCount.overflow_prices_count).toBeNull();

    const flagFalsePosCount = evalSan({
      discarded_invalid_levels_count: 4,
      duplicate_overflow_detected: true,
      bid_overflow_detected: false,
      ask_overflow_detected: false,
      bid_overflow_prices_count: 2,
      overflow_prices_count: 2,
    });
    expect(flagFalsePosCount.bid_overflow_detected).toBe(true);
    expect(flagFalsePosCount.bid_overflow_prices_count).toBeNull();
    expect(flagFalsePosCount.overflow_prices_count).toBeNull();

    // 6. Legacy aggregate-only summaries (no side flags, no per-side counts)
    const legacyAggAmbiguous = evalSan({
      discarded_invalid_levels_count: 4,
      discarded_bid_levels_count: 2,
      discarded_ask_levels_count: 2,
      duplicate_overflow_detected: true,
      overflow_prices_count: 1,
    });
    expect(legacyAggAmbiguous.bid_overflow_detected).toBe(true);
    expect(legacyAggAmbiguous.ask_overflow_detected).toBe(true);
    expect(legacyAggAmbiguous.bid_overflow_prices_count).toBeNull();
    expect(legacyAggAmbiguous.ask_overflow_prices_count).toBeNull();
    expect(legacyAggAmbiguous.overflow_prices_count).toBe(1);

    // 7. Exact consistent per-side counts
    const exactConsistent = evalSan({
      discarded_invalid_levels_count: 6,
      discarded_bid_levels_count: 2,
      discarded_ask_levels_count: 4,
      duplicate_overflow_detected: true,
      bid_overflow_detected: true,
      ask_overflow_detected: true,
      bid_overflow_prices_count: 1,
      ask_overflow_prices_count: 2,
      overflow_prices_count: 3,
    });
    expect(exactConsistent.bid_overflow_prices_count).toBe(1);
    expect(exactConsistent.ask_overflow_prices_count).toBe(2);
    expect(exactConsistent.overflow_prices_count).toBe(3);

    // 8. Safe-integer validation: reject fractional, negative, infinite, unsafe integers, and unsafe addition
    const fractionalCount = evalSan({
      discarded_invalid_levels_count: 2,
      duplicate_overflow_detected: true,
      bid_overflow_detected: true,
      ask_overflow_detected: false,
      bid_overflow_prices_count: 1.5,
      ask_overflow_prices_count: 0,
      overflow_prices_count: 1.5,
    });
    expect(fractionalCount.bid_overflow_prices_count).toBeNull();
    expect(fractionalCount.overflow_prices_count).toBeNull();

    const unsafeIntCount = evalSan({
      discarded_invalid_levels_count: 2,
      duplicate_overflow_detected: true,
      bid_overflow_detected: true,
      ask_overflow_detected: false,
      bid_overflow_prices_count: Number.MAX_SAFE_INTEGER + 2,
      ask_overflow_prices_count: 0,
      overflow_prices_count: Number.MAX_SAFE_INTEGER + 2,
    });
    expect(unsafeIntCount.bid_overflow_prices_count).toBeNull();
    expect(unsafeIntCount.overflow_prices_count).toBeNull();

    const safeAddOverflow = evalSan(
      {
        discarded_invalid_levels_count: 2,
        discarded_bid_levels_count: 2,
        discarded_ask_levels_count: 0,
        duplicate_overflow_detected: true,
        bid_overflow_detected: true,
        ask_overflow_detected: false,
        bid_overflow_prices_count: Number.MAX_SAFE_INTEGER,
        ask_overflow_prices_count: 0,
        overflow_prices_count: Number.MAX_SAFE_INTEGER,
      },
      {
        asks: [
          [100.5, 1000],
          [101.0, 1e308],
          [101.0, 1e308],
        ],
      },
    );
    expect(safeAddOverflow.bid_overflow_prices_count).toBe(
      Number.MAX_SAFE_INTEGER,
    );
    expect(safeAddOverflow.ask_overflow_prices_count).toBe(1);
    expect(safeAddOverflow.overflow_prices_count).toBeNull();
  });

  it("migrates legacy main SQLite schema (top_3_share_pct NOT NULL) atomically while preserving records and indexes", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "exitiq-sqlite-mig-"));
    const dbPath = join(tmpDir, "legacy.sqlite");
    const cleanSnap = await makeSolSnapshot(
      [[99.5, 1000]],
      [[100.5, 1000]],
      100,
    );
    const historicalAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      cleanSnap,
    );
    const overflowAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      {
        ...cleanSnap,
        mark_price: 1,
        best_bid: 1,
        best_ask: 1.01,
        bids: [
          [1, 1e308],
          [0.99, 1e308],
        ],
        asks: [[1.01, 1000]],
        total_bid_depth_usd: null,
      },
    );
    expect(overflowAssess.orderbook_concentration.top_3_levels_share_pct).toBeNull();

    try {
      // 1. Seed a legacy `main`-schema database (`user_version = 0`, `top_3_share_pct REAL NOT NULL`)
      const legacyDb = new DatabaseSync(dbPath);
      try {
        legacyDb.exec(`
          CREATE TABLE perps_assessments (
            saved_id TEXT PRIMARY KEY,
            saved_at_utc TEXT NOT NULL,
            symbol TEXT NOT NULL,
            side TEXT NOT NULL,
            notional_usd REAL NOT NULL,
            leverage REAL NOT NULL,
            mark_price REAL NOT NULL,
            orderbook_slot INTEGER NOT NULL,
            freshness_status TEXT NOT NULL,
            coverage_pct REAL NOT NULL,
            total_friction_bps REAL,
            total_friction_usd REAL,
            spread_bps REAL,
            top_3_share_pct REAL NOT NULL,
            overall_verdict TEXT NOT NULL,
            full_payload_json TEXT NOT NULL
          );
          CREATE INDEX idx_perps_assessments_saved_at ON perps_assessments (saved_at_utc DESC);
          CREATE INDEX idx_perps_assessments_symbol ON perps_assessments (symbol, saved_at_utc DESC);
        `);
        legacyDb
          .prepare(
            `INSERT INTO perps_assessments VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            "11111111-1111-4111-8111-111111111111",
            "2026-12-01T00:00:00.000Z",
            "SOL",
            "long",
            50_000,
            5,
            100,
            478289900,
            "live",
            100,
            53.5,
            267.5,
            100,
            100,
            "SUFFICIENT_VISIBLE_BOOK_DEPTH",
            JSON.stringify(historicalAssess),
          );

        // Prove old schema rejects NULL in top_3_share_pct
        expect(() =>
          legacyDb
            .prepare(
              `INSERT INTO perps_assessments VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              "22222222-2222-4222-8222-222222222222",
              "2026-12-02T00:00:00.000Z",
              "SOL",
              "long",
              50_000,
              5,
              1,
              478289901,
              "live",
              100,
              null,
              null,
              null,
              null,
              "SUFFICIENT_VISIBLE_BOOK_DEPTH",
              JSON.stringify(overflowAssess),
            ),
        ).toThrow();
      } finally {
        legacyDb.close();
      }

      // 2. Initialize updated MvpAssessmentRepository -> runs versioned v2 migration
      const repo1 = new MvpAssessmentRepository(dbPath);
      let nullSavedId: string;
      try {
        expect(repo1.getSchemaVersion()).toBe(CURRENT_SQLITE_SCHEMA_VERSION);

        // Historical record preserved verbatim
        const histRecord = repo1.getPerpsAssessmentById(
          "11111111-1111-4111-8111-111111111111",
        );
        expect(histRecord).not.toBeNull();
        expect(histRecord?.saved_at_utc).toBe("2026-12-01T00:00:00.000Z");

        // Inserting NULL top_3_share_pct now succeeds and round-trips as null
        const savedNull = repo1.savePerpsAssessment(overflowAssess);
        nullSavedId = savedNull.saved_id;
        expect(savedNull.top_3_share_pct).toBeNull();

        const listed = repo1.listPerpsAssessments({ symbol: "SOL" });
        expect(listed.length).toBe(2);
        const histRow = listed.find(
          (r) => r.saved_id === "11111111-1111-4111-8111-111111111111",
        );
        const nullRow = listed.find((r) => r.saved_id === nullSavedId);
        expect(histRow?.top_3_share_pct).toBe(100);
        expect(nullRow?.top_3_share_pct).toBeNull();
      } finally {
        repo1.close();
      }

      // 3. Re-opening repository is idempotent and indexes remain intact
      const repo2 = new MvpAssessmentRepository(dbPath);
      try {
        expect(repo2.getSchemaVersion()).toBe(CURRENT_SQLITE_SCHEMA_VERSION);
        expect(repo2.listPerpsAssessments({ symbol: "SOL" }).length).toBe(2);
      } finally {
        repo2.close();
      }

      const verifyDb = new DatabaseSync(dbPath);
      try {
        const idxRows = verifyDb
          .prepare(
            `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'perps_assessments'`,
          )
          .all() as Array<{ name: string }>;
        const idxNames = idxRows.map((r) => r.name);
        expect(idxNames).toContain("idx_perps_assessments_saved_at");
        expect(idxNames).toContain("idx_perps_assessments_symbol");
      } finally {
        verifyDb.close();
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("Test 1 (M1A-1): rejects invalid direct walkOrderBookForClose targets (0, -1, NaN, Infinity, -Infinity) as unavailable while preserving genuine zero depth", () => {
    const healthyBids: [number, number][] = [
      [99.5, 1000],
      [99.0, 2000],
    ];
    const invalidTargets = [
      0,
      -1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];

    for (const badTarget of invalidTargets) {
      const res = walkOrderBookForClose({
        side: "long",
        levels: healthyBids,
        targetBaseSize: badTarget,
        midPrice: 100,
        markPrice: 100,
        takerFeeRate: 0.00035,
      });

      expect(res.coverage_pct).toBeNull();
      expect(res.unfilled_share_pct).toBeNull();
      expect(res.target_base_size).toBeNull();
      expect(res.filled_base_size).toBeNull();
      expect(res.unfilled_base_size).toBeNull();
      expect(res.coverage_status).toBe("UNAVAILABLE_INVALID_TARGET");
      expect(res.coverage_trust_status).toBe("UNAVAILABLE");
      expect(res.measurement_reason).toBe("INVALID_TARGET_SIZE");
      expect(res.cost_basis_scope).toBe("UNAVAILABLE");
      expect(res.sufficient_visible_depth).toBe(false);
      expect(res.is_partial_fill).toBe(false);
      expect(res.vwap_close_price).toBeNull();
      expect(res.estimated_close_notional_usd).toBeNull();
      // Independent unaffected metrics remain preserved
      expect(res.best_level_price).toBe(99.5);
      expect(res.book_integrity_status).toBe("NORMAL");
      expect(res.estimated_taker_fee_bps).toBe(3.5);
    }

    // Valid positive target against a genuinely empty book still reports measured zero depth
    const emptyBookRes = walkOrderBookForClose({
      side: "long",
      levels: [],
      targetBaseSize: 100,
      midPrice: null,
      markPrice: 100,
      takerFeeRate: 0.00035,
    });
    expect(emptyBookRes.coverage_pct).toBe(0);
    expect(emptyBookRes.unfilled_share_pct).toBe(100);
    expect(emptyBookRes.coverage_status).toBe("ZERO_DEPTH");
    expect(emptyBookRes.coverage_trust_status).toBe(
      "AUTHORITATIVE_VISIBLE_BOOK",
    );
    expect(emptyBookRes.measurement_reason).toBe("OK");
    expect(emptyBookRes.cost_basis_scope).toBe("NO_FILL");
    expect(emptyBookRes.sufficient_visible_depth).toBe(false);
  });

  it("Test 2 (M1A-1): handles notional_usd / markPrice overflow to Infinity, underflow to zero, and non-finite mark_price (NaN, Infinity, -Infinity) without emitting non-finite outputs or fabricating ZERO_DEPTH / THIN_BOOK", async () => {
    const cleanSnap = await makeSolSnapshot(
      [
        [99.5, 1000],
        [99.0, 1000],
        [98.5, 1000],
        [98.0, 1000],
        [97.5, 1000],
        [97.0, 1000],
        [96.5, 1000],
        [96.0, 1000],
      ],
      [[100.5, 1000]],
      100,
    );

    // Case A: Finite positive mark_price where notional_usd / markPrice overflows to Infinity
    const overflowTargetRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 500_000_000, leverage: 5 },
      { ...cleanSnap, mark_price: 1e-305 },
    );
    expect(overflowTargetRes.schema_version).toBe(
      PERPS_ASSESSMENT_SCHEMA_VERSION,
    );
    expect(overflowTargetRes.market_context.mark_price).toBe(1e-305);
    expect(overflowTargetRes.market_context.mark_price_reason).toBe("OK");
    expect(overflowTargetRes.position.base_size).toBeNull();
    expect(overflowTargetRes.position.base_size_reason).toBe(
      "TARGET_SIZE_OVERFLOW_OR_UNDERFLOW",
    );
    expect(overflowTargetRes.exit_execution_estimate.coverage_pct).toBeNull();
    expect(
      overflowTargetRes.exit_execution_estimate.unfilled_share_pct,
    ).toBeNull();
    expect(overflowTargetRes.exit_execution_estimate.coverage_status).toBe(
      "UNAVAILABLE_INVALID_TARGET",
    );
    expect(
      overflowTargetRes.exit_execution_estimate.coverage_trust_status,
    ).toBe("UNAVAILABLE");
    expect(overflowTargetRes.exit_execution_estimate.measurement_reason).toBe(
      "TARGET_SIZE_OVERFLOW_OR_UNDERFLOW",
    );
    expect(overflowTargetRes.exit_execution_estimate.cost_basis_scope).toBe(
      "UNAVAILABLE",
    );
    expect(overflowTargetRes.exit_execution_estimate.is_partial_fill).toBe(
      false,
    );
    expect(
      overflowTargetRes.exit_execution_estimate.sufficient_visible_depth,
    ).toBe(false);
    expect(
      overflowTargetRes.resilience_assessment.overall_liquidity_verdict,
    ).toBe("UNAVAILABLE_MEASUREMENT");
    expect(overflowTargetRes.orderbook_concentration.classification).toBe(
      "DISPERSED_BOOK",
    );
    expect(
      overflowTargetRes.orderbook_concentration
        .position_share_of_visible_book_pct,
    ).toBeNull();
    expect(
      overflowTargetRes.depth_ladder.every(
        (b) => b.covers_position_pct === null,
      ),
    ).toBe(true);
    expect(
      overflowTargetRes.depth_ladder[overflowTargetRes.depth_ladder.length - 1]!
        .base_size,
    ).toBe(8000);
    expect(
      overflowTargetRes.size_sensitivity_curve.every(
        (p) =>
          p.coverage_pct === null &&
          p.coverage_status === "UNAVAILABLE_INVALID_TARGET" &&
          p.is_book_exhausted === false,
      ),
    ).toBe(true);
    expect(
      overflowTargetRes.stress_scenarios.every(
        (s) =>
          s.stressed_coverage_pct === null &&
          s.stressed_coverage_status === "UNAVAILABLE_INVALID_TARGET" &&
          s.stressed_coverage_trust_status === "UNAVAILABLE" &&
          s.stressed_measurement_reason ===
            "TARGET_SIZE_OVERFLOW_OR_UNDERFLOW",
      ),
    ).toBe(true);
    expect(overflowTargetRes.market_context.spread_bps).toBe(100);
    expect(overflowTargetRes.market_context.mid_price).toBe(100);
    expect(JSON.stringify(overflowTargetRes)).not.toContain("Infinity");
    expect(JSON.stringify(overflowTargetRes)).not.toContain("NaN");

    // Case B (Gap 1): Direct evaluator calls with non-finite mark_price (NaN, Infinity, -Infinity)
    // and non-positive mark_price (0, -50) must never emit non-finite mark_price or entry_price.
    const invalidMarkPrices = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      0,
      -50,
    ];
    for (const badMark of invalidMarkPrices) {
      const res = evaluatePerpsExitResilience(
        { symbol: "SOL", side: "long", notional_usd: 10, leverage: 5 },
        { ...cleanSnap, mark_price: badMark },
      );

      expect(res.schema_version).toBe(PERPS_ASSESSMENT_SCHEMA_VERSION);
      expect(res.market_context.mark_price).toBeNull();
      expect(res.market_context.mark_price_reason).toBe("INVALID_MARK_PRICE");
      expect(res.position.entry_price).toBeNull();
      expect(res.position.base_size).toBeNull();
      expect(res.position.base_size_reason).toBe("INVALID_MARK_PRICE");
      expect(res.exit_execution_estimate.coverage_pct).toBeNull();
      expect(res.exit_execution_estimate.unfilled_share_pct).toBeNull();
      expect(res.exit_execution_estimate.coverage_status).toBe(
        "UNAVAILABLE_INVALID_TARGET",
      );
      expect(res.exit_execution_estimate.coverage_trust_status).toBe(
        "UNAVAILABLE",
      );
      expect(res.exit_execution_estimate.measurement_reason).toBe(
        "INVALID_MARK_PRICE",
      );
      expect(res.exit_execution_estimate.cost_basis_scope).toBe("UNAVAILABLE");
      expect(res.exit_execution_estimate.is_partial_fill).toBe(false);
      expect(res.exit_execution_estimate.sufficient_visible_depth).toBe(false);
      expect(res.resilience_assessment.overall_liquidity_verdict).toBe(
        "UNAVAILABLE_MEASUREMENT",
      );
      expect(res.orderbook_concentration.classification).toBe("DISPERSED_BOOK");
      expect(res.orderbook_concentration.classification).not.toBe("THIN_BOOK");
      expect(
        res.depth_ladder.every((b) => b.covers_position_pct === null),
      ).toBe(true);
      expect(
        res.size_sensitivity_curve.every(
          (p) =>
            p.coverage_pct === null &&
            p.coverage_status === "UNAVAILABLE_INVALID_TARGET" &&
            p.measurement_reason === "INVALID_MARK_PRICE" &&
            p.is_book_exhausted === false,
        ),
      ).toBe(true);
      expect(
        res.stress_scenarios.every(
          (s) =>
            s.stressed_coverage_pct === null &&
            s.stressed_coverage_status === "UNAVAILABLE_INVALID_TARGET" &&
            s.stressed_coverage_trust_status === "UNAVAILABLE" &&
            s.stressed_measurement_reason === "INVALID_MARK_PRICE" &&
            s.stressed_mark_price === null,
        ),
      ).toBe(true);
      // Independent valid top-of-book metrics remain preserved
      expect(res.market_context.spread_bps).toBe(100);
      expect(res.market_context.mid_price).toBe(100);
      // Strictly finite JS object & JSON serialization
      const rawJson = JSON.stringify(res);
      expect(rawJson).not.toContain("Infinity");
      expect(rawJson).not.toContain("NaN");

      // Explicit valid user entry_price is preserved even when snapshot mark_price is invalid
      const withExplicitEntry = evaluatePerpsExitResilience(
        {
          symbol: "SOL",
          side: "long",
          notional_usd: 100,
          entry_price: 95,
          leverage: 5,
        },
        { ...cleanSnap, mark_price: badMark },
      );
      expect(withExplicitEntry.market_context.mark_price).toBeNull();
      expect(withExplicitEntry.position.entry_price).toBe(95);
      expect(withExplicitEntry.position.entry_price_assumed_mark).toBe(false);
    }

    // Direct target underflow to zero (1e-300 / 1e30 === 0) on a healthy book
    const underflowDirect = walkOrderBookForClose({
      side: "long",
      levels: cleanSnap.bids,
      targetBaseSize: 1e-300 / 1e30,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
    });
    expect(underflowDirect.coverage_pct).toBeNull();
    expect(underflowDirect.coverage_status).toBe("UNAVAILABLE_INVALID_TARGET");
    expect(underflowDirect.measurement_reason).toBe("INVALID_TARGET_SIZE");
  });

  it("Test 3 (M1A-4): reports implied_leverage as null with IMPLIED_LEVERAGE_OVERFLOW when notional_usd / collateral_usd overflows to Infinity, and guards fee/margin overflows", async () => {
    const cleanSnap = await makeSolSnapshot(
      [[99.5, 10_000_000]],
      [[100.5, 10_000_000]],
      100,
    );

    const res = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 500_000_000,
        collateral_usd: 1e-305,
      },
      cleanSnap,
    );

    expect(res.position.implied_leverage).toBeNull();
    expect(res.position.implied_leverage_reason).toBe(
      "IMPLIED_LEVERAGE_OVERFLOW",
    );
    expect(res.position.collateral_assumption_note).toContain(
      "implied leverage unavailable due to arithmetic overflow",
    );
    expect(
      res.resilience_assessment.main_risks.some((r) =>
        r.includes("IMPLIED_LEVERAGE_OVERFLOW"),
      ),
    ).toBe(true);

    // JSON serialization must be strictly finite (no NaN/Infinity strings or tokens)
    const serialized = JSON.stringify(res);
    expect(serialized).not.toContain("Infinity");
    expect(serialized).not.toContain("NaN");

    // Verify Phoenix client never converts fee/margin overflow to 0 while preserving genuine 0 fee
    const zeroFeeItem = mapPhoenixMarketToListItem({
      ...MOCK_MARKETS_PAYLOAD[0]!,
      takerFee: 0,
      makerFee: 0,
    });
    expect(zeroFeeItem.taker_fee_bps).toBe(0);
    expect(zeroFeeItem.maker_fee_bps).toBe(0);

    const overflowFeeItem = mapPhoenixMarketToListItem({
      ...MOCK_MARKETS_PAYLOAD[0]!,
      takerFee: 1e305,
      makerFee: -1e305,
    });
    expect(overflowFeeItem.taker_fee_bps).toBeNull();
    expect(overflowFeeItem.maker_fee_bps).toBeNull();

    const overflowMarketClient = new PhoenixPerpsClient({
      transport: async (url) => {
        if (url.pathname === "/v1/view/exchange/markets") {
          return {
            status: 200,
            bodyText: JSON.stringify([
              {
                ...MOCK_MARKETS_PAYLOAD[0]!,
                takerFee: 1e305,
                leverageTiers: [{ maxLeverage: 1e-308, maxSizeBaseLots: 100 }],
              },
            ]),
          };
        }
        if (url.pathname === "/v1/view/orderbook/SOL") {
          return {
            status: 200,
            bodyText: JSON.stringify({
              slot: 478289900,
              symbol: "SOL",
              bids: [[99.5, 1000]],
              asks: [[100.5, 1000]],
            }),
          };
        }
        if (url.pathname === "/v1/market/SOL/mark-price") {
          return {
            status: 200,
            bodyText: JSON.stringify({
              slot: 478289901,
              symbol: "SOL",
              markPrice: { price: 100, slot: 478289901 },
            }),
          };
        }
        return {
          status: 200,
          bodyText: JSON.stringify({ symbol: "SOL", rates: [] }),
        };
      },
    });
    const overflowMarketSnap = await overflowMarketClient.getMarketSnapshot("SOL");
    expect(overflowMarketSnap.market.taker_fee_bps).toBeNull();
    expect(overflowMarketSnap.risk_parameters.initial_margin_rate_pct).toBeNull();
    expect(
      overflowMarketSnap.risk_parameters.implied_single_position_mmr_pct,
    ).toBeNull();
    expect(overflowMarketSnap.risk_parameters.risk_parameters_reason).toBe(
      "FEE_OR_MARGIN_ARITHMETIC_OVERFLOW",
    );
    expect(overflowMarketSnap.data_freshness.upstream_warning).toContain(
      "fee or margin-parameter conversion overflowed",
    );
  });

  it("Test 4 (M1A-2): detects cumulative mid-walk execution USD overflow as UNAVAILABLE_ARITHMETIC_OVERFLOW rather than ordinary partial fill", async () => {
    // Finite per-level prices and sizes whose individual products are finite
    // (1e200 * 1e108 = 1e308; 9e199 * 1e108 = 9e307), but cumulative sum overflows Infinity.
    const overflowBids: [number, number][] = [
      [1e200, 1e108],
      [9e199, 1e108],
    ];

    const directWalk = walkOrderBookForClose({
      side: "long",
      levels: overflowBids,
      targetBaseSize: 2e108,
      midPrice: 1.005e200,
      markPrice: 1.005e200,
      takerFeeRate: 0.00035,
    });

    expect(directWalk.coverage_pct).toBeNull();
    expect(directWalk.unfilled_share_pct).toBeNull();
    expect(directWalk.filled_base_size).toBeNull();
    expect(directWalk.unfilled_base_size).toBeNull();
    expect(directWalk.coverage_status).toBe("UNAVAILABLE_ARITHMETIC_OVERFLOW");
    expect(directWalk.coverage_trust_status).toBe("UNAVAILABLE");
    expect(directWalk.measurement_reason).toBe("WALK_ARITHMETIC_OVERFLOW");
    expect(directWalk.cost_basis_scope).toBe("UNAVAILABLE");
    expect(directWalk.is_partial_fill).toBe(false);
    expect(directWalk.sufficient_visible_depth).toBe(false);
    expect(directWalk.vwap_close_price).toBeNull();
    expect(directWalk.estimated_close_notional_usd).toBeNull();
    // Independent metrics remain available
    expect(directWalk.best_level_price).toBe(1e200);
    expect(directWalk.book_integrity_status).toBe("NORMAL");
    expect(directWalk.estimated_taker_fee_bps).toBe(3.5);

    // Full evaluator path: cumulative USD overflows on level 2 while spread stays valid
    const cleanSnap = await makeSolSnapshot(
      [[99.5, 1000]],
      [[100.5, 1000]],
      100,
    );
    // Use notional_usd = 500_000_000, mark_price = 500_000_000 / 2e108 (2.5e-100)
    // so targetBaseSize = 2e108 consumes level 1 (1e308) and overflows on level 2 (1e308 + 9e307 = Infinity)
    const fullOverflowRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 500_000_000, leverage: 5 },
      {
        ...cleanSnap,
        mark_price: 500_000_000 / 2e108,
        bids: overflowBids,
        asks: [[1.01e200, 100]],
        best_bid: 1e200,
        best_ask: 1.01e200,
        mid_price: 1.005e200,
        spread_bps: 99.5,
      },
    );
    expect(fullOverflowRes.exit_execution_estimate.coverage_pct).toBeNull();
    expect(fullOverflowRes.exit_execution_estimate.coverage_status).toBe(
      "UNAVAILABLE_ARITHMETIC_OVERFLOW",
    );
    expect(fullOverflowRes.exit_execution_estimate.measurement_reason).toBe(
      "WALK_ARITHMETIC_OVERFLOW",
    );
    expect(fullOverflowRes.exit_execution_estimate.is_partial_fill).toBe(false);
    expect(fullOverflowRes.resilience_assessment.overall_liquidity_verdict).toBe(
      "UNAVAILABLE_MEASUREMENT",
    );
    // Independent valid top-of-book spread remains preserved
    expect(fullOverflowRes.market_context.spread_bps).toBe(99.5);
    expect(fullOverflowRes.market_context.best_bid).toBe(1e200);
    expect(fullOverflowRes.market_context.best_ask).toBe(1.01e200);
    expect(JSON.stringify(fullOverflowRes)).not.toContain("Infinity");
    expect(JSON.stringify(fullOverflowRes)).not.toContain("NaN");
  });

  it("Test 5 (M1A-3): preserves legacy aggregate-only discarded_invalid_levels_count without fabricating zero bid/ask counts", async () => {
    const cleanSnap = await makeSolSnapshot(
      [[99.5, 1000]],
      [[100.5, 1000]],
      100,
    );

    const legacyAggregateSnap: PerpsMarketSnapshot = {
      ...cleanSnap,
      orderbook_sanitization: {
        discarded_invalid_levels_count: 4,
      } as unknown as NonNullable<PerpsMarketSnapshot["orderbook_sanitization"]>,
    };

    const res = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      legacyAggregateSnap,
    );

    const san = res.market_context.orderbook_sanitization;
    expect(san.discarded_invalid_levels_count).toBe(4);
    expect(san.discarded_bid_levels_count).toBeNull();
    expect(san.discarded_ask_levels_count).toBeNull();
    expect(san.discarded_levels_detected).toBe(true);
    expect(san.discarded_count_status).toBe("AGGREGATE_ONLY_UNKNOWN_SIDES");
    expect(res.market_context.book_integrity_status).toBe("DEGRADED_SANITIZED");
    expect(res.market_context.closing_side_depth_integrity).toBe(
      "UNVERIFIED_SANITIZED_SUBSET",
    );
    expect(res.resilience_assessment.overall_liquidity_verdict).toBe(
      "UNVERIFIED_DEGRADED_BOOK",
    );
    expect(res.exit_execution_estimate.coverage_trust_status).toBe(
      "UNVERIFIED_SANITIZED_SUBSET",
    );
    expect(res.exit_execution_estimate.sufficient_visible_depth).toBe(false);
    expect(res.exit_execution_estimate.discarded_invalid_levels_count).toBeNull();
    expect(res.exit_execution_estimate.discarded_levels_detected).toBe(true);
    expect(res.resilience_assessment.plain_language_summary).toContain(
      "per-side bid/ask attribution unavailable",
    );
    expect(res.resilience_assessment.plain_language_summary).not.toContain(
      "0 bid, 0 ask",
    );
  });

  it("Test 6 (M1A-3): handles safe-integer overflow (Number.MAX_SAFE_INTEGER + 1) in discarded-level aggregation conservatively without dropping prior counts", async () => {
    const cleanSnap = await makeSolSnapshot(
      [[99.5, 1000]],
      [[100.5, 1000]],
      100,
    );

    const overflowDiscardSnap: PerpsMarketSnapshot = {
      ...cleanSnap,
      bids: [
        [99.5, 1000],
        [99.0, -5],
      ],
      asks: [[100.5, 1000]],
      orderbook_sanitization: {
        discarded_invalid_levels_count: Number.MAX_SAFE_INTEGER,
        discarded_bid_levels_count: Number.MAX_SAFE_INTEGER,
        discarded_ask_levels_count: 0,
        duplicate_overflow_detected: false,
        bid_overflow_detected: false,
        ask_overflow_detected: false,
        overflow_prices_count: 0,
        bid_overflow_prices_count: 0,
        ask_overflow_prices_count: 0,
      },
    };

    const res = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      overflowDiscardSnap,
    );

    const san = res.market_context.orderbook_sanitization;
    expect(san.discarded_bid_levels_count).toBeNull();
    expect(san.discarded_invalid_levels_count).toBeNull();
    expect(san.discarded_ask_levels_count).toBe(0);
    expect(san.discarded_levels_detected).toBe(true);
    expect(san.discarded_count_status).toBe("OVERFLOW_OR_INVALID");
    expect(res.market_context.book_integrity_status).toBe("DEGRADED_SANITIZED");
    expect(res.resilience_assessment.overall_liquidity_verdict).toBe(
      "UNVERIFIED_DEGRADED_BOOK",
    );
    expect(res.exit_execution_estimate.sufficient_visible_depth).toBe(false);
    expect(res.exit_execution_estimate.discarded_invalid_levels_count).toBeNull();
    expect(res.exit_execution_estimate.discarded_levels_detected).toBe(true);

    // Direct helper unit tests for resolveOrderbookDiscardedLevels
    const directOverflow = resolveOrderbookDiscardedLevels(
      {
        discarded_invalid_levels_count: Number.MAX_SAFE_INTEGER,
        discarded_bid_levels_count: Number.MAX_SAFE_INTEGER,
        discarded_ask_levels_count: 0,
      },
      1,
      0,
    );
    expect(directOverflow.discarded_bid_levels_count).toBeNull();
    expect(directOverflow.discarded_invalid_levels_count).toBeNull();
    expect(directOverflow.discarded_levels_detected).toBe(true);
    expect(directOverflow.bid_discards_detected).toBe(true);
    expect(directOverflow.discarded_count_status).toBe("OVERFLOW_OR_INVALID");

    // Reject negative, fractional, NaN, Infinity, and unsafe prior counts
    for (const invalidCount of [
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 2,
    ]) {
      const r = resolveOrderbookDiscardedLevels(
        { discarded_invalid_levels_count: invalidCount },
        0,
        0,
      );
      expect(r.discarded_invalid_levels_count).toBeNull();
      expect(r.discarded_levels_detected).toBe(true);
      expect(r.discarded_count_status).toBe("OVERFLOW_OR_INVALID");
    }

    // Reject contradictory prior aggregate vs per-side sum
    const contradicted = resolveOrderbookDiscardedLevels(
      {
        discarded_invalid_levels_count: 10,
        discarded_bid_levels_count: 2,
        discarded_ask_levels_count: 1,
      },
      0,
      0,
    );
    expect(contradicted.discarded_invalid_levels_count).toBeNull();
    expect(contradicted.discarded_levels_detected).toBe(true);
    expect(contradicted.discarded_count_status).toBe("OVERFLOW_OR_INVALID");

    // Exact valid aggregation without double-counting
    const exact = resolveOrderbookDiscardedLevels(
      {
        discarded_invalid_levels_count: 3,
        discarded_bid_levels_count: 2,
        discarded_ask_levels_count: 1,
      },
      1,
      2,
    );
    expect(exact).toEqual({
      discarded_invalid_levels_count: 6,
      discarded_bid_levels_count: 3,
      discarded_ask_levels_count: 3,
      discarded_levels_detected: true,
      bid_discards_detected: true,
      ask_discards_detected: true,
      discarded_count_status: "EXACT",
    });
  });

  it("Test 7 (M1A-5): marks stress scenarios UNAVAILABLE_ARITHMETIC_OVERFLOW with STRESS_SCALING_OVERFLOW when Short price shock overflows near 1e308 while preserving valid baseline", async () => {
    const cleanSnap = await makeSolSnapshot(
      [[99.5, 1000]],
      [[100.5, 1000]],
      100,
    );

    // Valid finite baseline book near 1.6e308:
    // - Baseline Short walk into asks [1.61e308, 1] is finite and FULL_DEPTH (100%).
    // - Mild Short stress (+5% -> 1.6905e308) remains finite and valid.
    // - Sharp (+12% -> 1.8032e308 > MAX_VALUE) & Severe (+20% -> 1.932e308 > MAX_VALUE) overflow.
    const highPriceSnap: PerpsMarketSnapshot = {
      ...cleanSnap,
      mark_price: 1.6e308,
      best_bid: 1.59e308,
      best_ask: 1.61e308,
      mid_price: 1.6e308,
      spread_bps: 125,
      bids: [[1.59e308, 1]],
      asks: [[1.61e308, 1]],
    };

    const res = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "short", notional_usd: 50_000, leverage: 5 },
      highPriceSnap,
    );

    // Baseline measurement remains completely valid and authoritative
    expect(res.exit_execution_estimate.coverage_pct).toBe(100);
    expect(res.exit_execution_estimate.coverage_status).toBe("FULL_DEPTH");
    expect(res.exit_execution_estimate.coverage_trust_status).toBe(
      "AUTHORITATIVE_VISIBLE_BOOK",
    );
    expect(res.exit_execution_estimate.sufficient_visible_depth).toBe(true);
    expect(res.resilience_assessment.overall_liquidity_verdict).toBe(
      "SUFFICIENT_VISIBLE_BOOK_DEPTH",
    );

    // Mild (+5%) stays finite and valid
    const mild = res.stress_scenarios.find(
      (s) => s.scenario_id === "mild_adverse",
    )!;
    expect(mild.stressed_coverage_pct).toBe(100);
    expect(mild.stressed_coverage_status).toBe("FULL_DEPTH");
    expect(mild.stressed_measurement_reason).toBe("OK");

    // Sharp (+12%) and Severe (+20%) overflow -> unavailable, NEVER ZERO_DEPTH or 0%
    for (const id of ["sharp_volatility", "severe_liquidity_crunch"]) {
      const sc = res.stress_scenarios.find((s) => s.scenario_id === id)!;
      expect(sc.stressed_coverage_pct).toBeNull();
      expect(sc.stressed_coverage_status).toBe(
        "UNAVAILABLE_ARITHMETIC_OVERFLOW",
      );
      expect(sc.stressed_coverage_trust_status).toBe("UNAVAILABLE");
      expect(sc.stressed_measurement_reason).toBe("STRESS_SCALING_OVERFLOW");
      expect(sc.stressed_sufficient_visible_depth).toBe(false);
      expect(sc.stressed_vwap_close_price).toBeNull();
      expect(sc.stressed_close_cost_vs_mid_bps).toBeNull();
      expect(sc.stressed_total_exit_friction_usd).toBeNull();
    }

    expect(
      res.resilience_assessment.main_risks.some((r) =>
        r.includes("Stress arithmetic overflow"),
      ),
    ).toBe(true);
    expect(JSON.stringify(res)).not.toContain("Infinity");
    expect(JSON.stringify(res)).not.toContain("NaN");
  });

  it("SQLite v3 migration: preserves historical data and indexes across fresh, v1, v2, and already-migrated v3 databases while persisting null coverage_pct and null leverage", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "exitiq-sqlite-v3-mig-"));
    const cleanSnap = await makeSolSnapshot(
      [[99.5, 10_000_000]],
      [[100.5, 10_000_000]],
      100,
    );
    const validAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      cleanSnap,
    );
    const nullCovAndLevAssess = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 500_000_000,
        collateral_usd: 1e-305,
      },
      { ...cleanSnap, mark_price: 1e-305 },
    );
    expect(nullCovAndLevAssess.exit_execution_estimate.coverage_pct).toBeNull();
    expect(nullCovAndLevAssess.position.implied_leverage).toBeNull();

    try {
      // 1. Fresh DB initializes directly at v3 and accepts null coverage_pct & null leverage
      const freshPath = join(tmpDir, "fresh.sqlite");
      const freshRepo = new MvpAssessmentRepository(freshPath);
      try {
        expect(freshRepo.getSchemaVersion()).toBe(3);
        expect(CURRENT_SQLITE_SCHEMA_VERSION).toBe(3);
        const savedNull = freshRepo.savePerpsAssessment(nullCovAndLevAssess);
        expect(savedNull.coverage_pct).toBeNull();
        expect(savedNull.leverage).toBeNull();
        const listed = freshRepo.listPerpsAssessments({ symbol: "SOL" });
        expect(listed[0]?.coverage_pct).toBeNull();
        expect(listed[0]?.leverage).toBeNull();
      } finally {
        freshRepo.close();
      }

      // 2. Existing v2 DB (`user_version = 2`, `top_3_share_pct` nullable, `coverage_pct NOT NULL`, `leverage NOT NULL`)
      const v2Path = join(tmpDir, "v2.sqlite");
      const seedV2 = new DatabaseSync(v2Path);
      try {
        seedV2.exec(`
          CREATE TABLE assessments (
            assessment_id TEXT PRIMARY KEY,
            created_at_utc TEXT NOT NULL,
            data_source_mode TEXT NOT NULL,
            is_simulated INTEGER NOT NULL DEFAULT 1,
            pair_id TEXT NOT NULL,
            input_symbol TEXT NOT NULL,
            output_symbol TEXT NOT NULL,
            target_size_human TEXT NOT NULL,
            target_size_base_units TEXT NOT NULL,
            approx_target_notional_usdc TEXT NOT NULL,
            scenario_profile TEXT NOT NULL,
            evidence_level TEXT NOT NULL,
            primary_display_stratum TEXT NOT NULL,
            primary_display_median_bps TEXT,
            target_brackets_strict_valid INTEGER NOT NULL,
            target_brackets_diagnostic_switched INTEGER NOT NULL,
            target_brackets_excluded_or_quarantined INTEGER NOT NULL,
            full_payload_json TEXT NOT NULL
          );
          CREATE TABLE perps_assessments (
            saved_id TEXT PRIMARY KEY,
            saved_at_utc TEXT NOT NULL,
            symbol TEXT NOT NULL,
            side TEXT NOT NULL,
            notional_usd REAL NOT NULL,
            leverage REAL NOT NULL,
            mark_price REAL NOT NULL,
            orderbook_slot INTEGER NOT NULL,
            freshness_status TEXT NOT NULL,
            coverage_pct REAL NOT NULL,
            total_friction_bps REAL,
            total_friction_usd REAL,
            spread_bps REAL,
            top_3_share_pct REAL,
            overall_verdict TEXT NOT NULL,
            full_payload_json TEXT NOT NULL
          );
          CREATE INDEX idx_perps_assessments_saved_at ON perps_assessments (saved_at_utc DESC);
          CREATE INDEX idx_perps_assessments_symbol ON perps_assessments (symbol, saved_at_utc DESC);
          PRAGMA user_version = 2;
        `);
        seedV2
          .prepare(
            `INSERT INTO perps_assessments VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            "2026-12-05T00:00:00.000Z",
            "SOL",
            "long",
            50_000,
            5,
            100,
            478289900,
            "live",
            100,
            53.5,
            267.5,
            100,
            null,
            "SUFFICIENT_VISIBLE_BOOK_DEPTH",
            JSON.stringify(validAssess),
          );
        // Prove v2 rejects NULL coverage_pct before migration
        expect(() =>
          seedV2
            .prepare(
              `INSERT INTO perps_assessments VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
              "2026-12-06T00:00:00.000Z",
              "SOL",
              "long",
              500_000_000,
              null,
              1e-305,
              478289901,
              "live",
              null,
              null,
              null,
              100,
              100,
              "UNAVAILABLE_MEASUREMENT",
              JSON.stringify(nullCovAndLevAssess),
            ),
        ).toThrow();
      } finally {
        seedV2.close();
      }

      // Open with updated repository -> runs atomic v2 -> v3 migration
      const migratedRepo = new MvpAssessmentRepository(v2Path);
      let newNullId: string;
      try {
        expect(migratedRepo.getSchemaVersion()).toBe(3);
        const saved = migratedRepo.savePerpsAssessment(nullCovAndLevAssess);
        newNullId = saved.saved_id;
        expect(saved.coverage_pct).toBeNull();
        expect(saved.leverage).toBeNull();

        const rows = migratedRepo.listPerpsAssessments({ symbol: "SOL" });
        expect(rows.length).toBe(2);
        const hist = rows.find(
          (r) => r.saved_id === "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        );
        const newlyNull = rows.find((r) => r.saved_id === newNullId);
        expect(hist?.coverage_pct).toBe(100);
        expect(hist?.leverage).toBe(5);
        expect(hist?.top_3_share_pct).toBeNull();
        expect(hist?.saved_at_utc).toBe("2026-12-05T00:00:00.000Z");
        expect(newlyNull?.coverage_pct).toBeNull();
        expect(newlyNull?.leverage).toBeNull();
        expect(newlyNull?.overall_verdict).toBe("UNAVAILABLE_MEASUREMENT");
      } finally {
        migratedRepo.close();
      }

      // 3. Re-opening already-migrated v3 DB is idempotent and preserves indexes
      const reopenedRepo = new MvpAssessmentRepository(v2Path);
      try {
        expect(reopenedRepo.getSchemaVersion()).toBe(3);
        expect(reopenedRepo.listPerpsAssessments({ symbol: "SOL" }).length).toBe(
          2,
        );
      } finally {
        reopenedRepo.close();
      }

      const checkDb = new DatabaseSync(v2Path);
      try {
        const idxRows = checkDb
          .prepare(
            `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'perps_assessments'`,
          )
          .all() as Array<{ name: string }>;
        const idxNames = idxRows.map((r) => r.name);
        expect(idxNames).toContain("idx_perps_assessments_saved_at");
        expect(idxNames).toContain("idx_perps_assessments_symbol");
      } finally {
        checkDb.close();
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("Gap 2 (M1A-3): prevents DEGRADED_SANITIZED vs AUTHORITATIVE_VISIBLE_BOOK contradiction when aggregate discard count is explicitly null or OVERFLOW_OR_INVALID with 0/0 side counts", async () => {
    const cleanSnap = await makeSolSnapshot(
      [[99.5, 1000]],
      [[100.5, 1000]],
      100,
    );

    // 1. Aggregate explicitly null with 0/0 side counts
    const nullAggResolver = resolveOrderbookDiscardedLevels(
      {
        discarded_invalid_levels_count: null,
        discarded_bid_levels_count: 0,
        discarded_ask_levels_count: 0,
      },
      0,
      0,
    );
    expect(nullAggResolver).toEqual({
      discarded_invalid_levels_count: null,
      discarded_bid_levels_count: null,
      discarded_ask_levels_count: null,
      discarded_levels_detected: true,
      bid_discards_detected: true,
      ask_discards_detected: true,
      discarded_count_status: "OVERFLOW_OR_INVALID",
    });

    // 2. Prior OVERFLOW_OR_INVALID status with 0/0 side counts
    const overflowStatusResolver = resolveOrderbookDiscardedLevels(
      {
        discarded_invalid_levels_count: 0,
        discarded_bid_levels_count: 0,
        discarded_ask_levels_count: 0,
        discarded_count_status: "OVERFLOW_OR_INVALID",
      },
      0,
      0,
    );
    expect(overflowStatusResolver).toEqual({
      discarded_invalid_levels_count: null,
      discarded_bid_levels_count: null,
      discarded_ask_levels_count: null,
      discarded_levels_detected: true,
      bid_discards_detected: true,
      ask_discards_detected: true,
      discarded_count_status: "OVERFLOW_OR_INVALID",
    });

    // Downstream evaluator checks for both contradictory priors:
    // MUST NEVER simultaneously claim DEGRADED_SANITIZED and AUTHORITATIVE_VISIBLE_BOOK
    for (const prior of [
      {
        discarded_invalid_levels_count: null,
        discarded_bid_levels_count: 0,
        discarded_ask_levels_count: 0,
      },
      {
        discarded_invalid_levels_count: 0,
        discarded_bid_levels_count: 0,
        discarded_ask_levels_count: 0,
        discarded_count_status: "OVERFLOW_OR_INVALID" as const,
      },
    ]) {
      const res = evaluatePerpsExitResilience(
        { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
        {
          ...cleanSnap,
          orderbook_sanitization: {
            ...cleanSnap.orderbook_sanitization!,
            ...prior,
          },
        },
      );
      expect(res.market_context.book_integrity_status).toBe(
        "DEGRADED_SANITIZED",
      );
      expect(res.market_context.closing_side_depth_integrity).toBe(
        "UNVERIFIED_SANITIZED_SUBSET",
      );
      expect(res.resilience_assessment.overall_liquidity_verdict).toBe(
        "UNVERIFIED_DEGRADED_BOOK",
      );
      expect(res.exit_execution_estimate.coverage_trust_status).toBe(
        "UNVERIFIED_SANITIZED_SUBSET",
      );
      expect(res.exit_execution_estimate.sufficient_visible_depth).toBe(false);
      expect(
        res.market_context.orderbook_sanitization.discarded_bid_levels_count,
      ).toBeNull();
      expect(
        res.market_context.orderbook_sanitization.discarded_ask_levels_count,
      ).toBeNull();
      expect(
        res.market_context.orderbook_sanitization.discarded_count_status,
      ).toBe("OVERFLOW_OR_INVALID");
    }

    // 3. Exact 0/0/0 with EXACT status must remain genuinely clean
    const exactCleanResolver = resolveOrderbookDiscardedLevels(
      {
        discarded_invalid_levels_count: 0,
        discarded_bid_levels_count: 0,
        discarded_ask_levels_count: 0,
        discarded_count_status: "EXACT",
      },
      0,
      0,
    );
    expect(exactCleanResolver).toEqual({
      discarded_invalid_levels_count: 0,
      discarded_bid_levels_count: 0,
      discarded_ask_levels_count: 0,
      discarded_levels_detected: false,
      bid_discards_detected: false,
      ask_discards_detected: false,
      discarded_count_status: "EXACT",
    });

    const exactCleanRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 50_000, leverage: 5 },
      cleanSnap,
    );
    expect(exactCleanRes.market_context.book_integrity_status).toBe("NORMAL");
    expect(exactCleanRes.exit_execution_estimate.coverage_trust_status).toBe(
      "AUTHORITATIVE_VISIBLE_BOOK",
    );
    expect(exactCleanRes.exit_execution_estimate.sufficient_visible_depth).toBe(
      true,
    );
    expect(exactCleanRes.resilience_assessment.overall_liquidity_verdict).toBe(
      "SUFFICIENT_VISIBLE_BOOK_DEPTH",
    );

    // 4. Existing aggregate-only and safe-integer overflow behavior remains intact
    const aggOnly = resolveOrderbookDiscardedLevels(
      { discarded_invalid_levels_count: 4 },
      0,
      0,
    );
    expect(aggOnly.discarded_invalid_levels_count).toBe(4);
    expect(aggOnly.discarded_bid_levels_count).toBeNull();
    expect(aggOnly.discarded_ask_levels_count).toBeNull();
    expect(aggOnly.discarded_count_status).toBe("AGGREGATE_ONLY_UNKNOWN_SIDES");

    const safeOverflow = resolveOrderbookDiscardedLevels(
      {
        discarded_invalid_levels_count: Number.MAX_SAFE_INTEGER,
        discarded_bid_levels_count: Number.MAX_SAFE_INTEGER,
        discarded_ask_levels_count: 0,
      },
      1,
      0,
    );
    expect(safeOverflow.discarded_invalid_levels_count).toBeNull();
    expect(safeOverflow.discarded_bid_levels_count).toBeNull();
    expect(safeOverflow.discarded_ask_levels_count).toBe(0);
    expect(safeOverflow.discarded_count_status).toBe("OVERFLOW_OR_INVALID");
  });

  it("Gap 3 (M1-A): advertises schema_version 1.1 consistently across all five Perps HTTP endpoints while preserving nullable coverage and leverage", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "exitiq-schema-v11-"));
    const dbPath = join(tmpDir, "schema-v11.sqlite");
    const mockClient = new PhoenixPerpsClient({
      transport: async (url) => {
        if (url.pathname === "/v1/view/exchange/markets") {
          return {
            status: 200,
            bodyText: JSON.stringify(MOCK_MARKETS_PAYLOAD),
          };
        }
        if (url.pathname === "/v1/view/orderbook/SOL") {
          return {
            status: 200,
            bodyText: JSON.stringify({
              slot: 478289900,
              symbol: "SOL",
              bids: [[99.5, 10_000_000]],
              asks: [[100.5, 10_000_000]],
            }),
          };
        }
        if (url.pathname === "/v1/market/SOL/mark-price") {
          return {
            status: 200,
            bodyText: JSON.stringify({
              slot: 478289901,
              symbol: "SOL",
              markPrice: { price: 1e-305, slot: 478289901 },
            }),
          };
        }
        return {
          status: 200,
          bodyText: JSON.stringify({ symbol: "SOL", rates: [] }),
        };
      },
    });

    const bundle = createMvpServer({ dbPath, phoenixClient: mockClient });
    const statelessBundle = createMvpServer({
      storageMode: "stateless",
      phoenixClient: mockClient,
    });

    try {
      await new Promise<void>((resolveListen) =>
        bundle.server.listen(0, "127.0.0.1", resolveListen),
      );
      await new Promise<void>((resolveListen) =>
        statelessBundle.server.listen(0, "127.0.0.1", resolveListen),
      );
      const port = (bundle.server.address() as AddressInfo).port;
      const statelessPort = (statelessBundle.server.address() as AddressInfo)
        .port;
      const base = `http://127.0.0.1:${port}`;
      const statelessBase = `http://127.0.0.1:${statelessPort}`;

      // 1. GET /api/perps/markets
      const marketsResp = await fetch(`${base}/api/perps/markets`);
      expect(marketsResp.status).toBe(200);
      const marketsJson = (await marketsResp.json()) as {
        schema_version?: string;
      };
      expect(marketsJson.schema_version).toBe(PERPS_ASSESSMENT_SCHEMA_VERSION);

      // 2. GET /api/perps/market/:symbol
      const snapResp = await fetch(`${base}/api/perps/market/SOL`);
      expect(snapResp.status).toBe(200);
      const snapJson = (await snapResp.json()) as { schema_version?: string };
      expect(snapJson.schema_version).toBe(PERPS_ASSESSMENT_SCHEMA_VERSION);

      // 3. POST /api/perps/assessments?save=1 (produces null coverage_pct & null implied_leverage)
      const createResp = await fetch(`${base}/api/perps/assessments?save=1`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: "SOL",
          side: "long",
          notional_usd: 500_000_000,
          collateral_usd: 1e-305,
        }),
      });
      expect(createResp.status).toBe(200);
      const createJson = (await createResp.json()) as {
        schema_version?: string;
        position: { implied_leverage: number | null };
        exit_execution_estimate: { coverage_pct: number | null };
        saved_snapshot?: { saved_id: string };
      };
      expect(createJson.schema_version).toBe(PERPS_ASSESSMENT_SCHEMA_VERSION);
      expect(createJson.position.implied_leverage).toBeNull();
      expect(createJson.exit_execution_estimate.coverage_pct).toBeNull();
      const savedId = createJson.saved_snapshot?.saved_id;
      expect(savedId).toBeTruthy();

      // 4. GET /api/perps/assessments (SQLite + stateless modes)
      const listResp = await fetch(`${base}/api/perps/assessments`);
      expect(listResp.status).toBe(200);
      const listJson = (await listResp.json()) as {
        schema_version?: string;
        assessments: Array<{
          saved_id: string;
          coverage_pct: number | null;
          leverage: number | null;
        }>;
      };
      expect(listJson.schema_version).toBe(PERPS_ASSESSMENT_SCHEMA_VERSION);
      expect(listJson.assessments[0]?.saved_id).toBe(savedId);
      expect(listJson.assessments[0]?.coverage_pct).toBeNull();
      expect(listJson.assessments[0]?.leverage).toBeNull();

      const statelessListResp = await fetch(
        `${statelessBase}/api/perps/assessments`,
      );
      expect(statelessListResp.status).toBe(200);
      const statelessListJson = (await statelessListResp.json()) as {
        schema_version?: string;
      };
      expect(statelessListJson.schema_version).toBe(
        PERPS_ASSESSMENT_SCHEMA_VERSION,
      );

      // 5. GET /api/perps/assessments/:id
      const detailResp = await fetch(`${base}/api/perps/assessments/${savedId}`);
      expect(detailResp.status).toBe(200);
      const detailJson = (await detailResp.json()) as {
        schema_version?: string;
        assessment: {
          schema_version?: string;
          position: { implied_leverage: number | null };
          exit_execution_estimate: { coverage_pct: number | null };
        };
      };
      expect(detailJson.schema_version).toBe(PERPS_ASSESSMENT_SCHEMA_VERSION);
      expect(detailJson.assessment.schema_version).toBe(
        PERPS_ASSESSMENT_SCHEMA_VERSION,
      );
      expect(detailJson.assessment.position.implied_leverage).toBeNull();
      expect(
        detailJson.assessment.exit_execution_estimate.coverage_pct,
      ).toBeNull();

      // Error responses remain unchanged and do not advertise a success schema_version
      const badIdResp = await fetch(`${base}/api/perps/assessments/not-a-uuid`);
      expect(badIdResp.status).toBe(400);
      const badIdJson = (await badIdResp.json()) as { schema_version?: string };
      expect(badIdJson.schema_version).toBeUndefined();
    } finally {
      await bundle.close();
      await statelessBundle.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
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

describe("Milestone M1-B: Collateral modes, stress net equity, disclosures, and effective friction bps", () => {
  function makeM1BCleanSnapshot(
    overrides: Partial<PerpsMarketSnapshot> = {},
  ): PerpsMarketSnapshot {
    const base: PerpsMarketSnapshot = {
      schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
      source: "PHOENIX_PERPS_PUBLIC_REST_API",
      source_base_url: "https://perp-api.phoenix.trade",
      read_only: true,
      symbol: "SOL",
      market: {
        symbol: "SOL",
        name: "Solana",
        asset_class: "crypto",
        market_status: "active",
        max_leverage: 10,
        taker_fee_bps: 3.5,
        maker_fee_bps: 0.5,
        maintenance_bps_of_initial: 5000,
        funding_interval_seconds: 3600,
        isolated_only: false,
        market_pubkey: "PhxSOLPerp111111111111111111111111111111111",
        slot: 478289900,
      },
      mark_price: 100,
      mark_price_slot: 478289901,
      orderbook_slot: 478289901,
      best_bid: 99.95,
      best_ask: 100.05,
      mid_price: 100,
      spread_bps: 10,
      book_integrity_status: "NORMAL",
      bids: [
        [99.95, 2000],
        [99.9, 4000],
      ],
      asks: [
        [100.05, 2000],
        [100.1, 4000],
      ],
      total_bid_depth_usd: 599_500,
      total_ask_depth_usd: 600_500,
      bid_levels_count: 2,
      ask_levels_count: 2,
      funding: {
        available: true,
        latest_rate_pct_per_interval: "0.0010",
        annualized_rate_pct_est: "8.76",
        latest_timestamp_utc: "2026-12-06T00:00:00.000Z",
        interval_seconds: 3600,
        sample_count: 1,
        warning: null,
      },
      risk_parameters: {
        max_leverage: 10,
        initial_margin_rate_pct: 10,
        maintenance_factor_bps: 5000,
        implied_single_position_mmr_pct: 5,
        risk_parameters_reason: "OK",
        cancel_order_factor_bps: 7500,
        backstop_factor_bps: 2000,
        high_risk_factor_bps: 1000,
        upnl_factor_bps: 10000,
        taker_fee_rate: 0.00035,
        maker_fee_rate: 0.00005,
      },
      data_freshness: {
        fetched_at_utc: "2026-12-06T00:00:00.000Z",
        age_seconds: 0,
        freshness_status: "live",
        from_cache: false,
        upstream_warning: null,
        endpoints_queried: [
          "/v1/view/exchange/markets",
          "/v1/view/orderbook/SOL",
          "/v1/market/SOL/mark-price",
          "/v1/funding/SOL/rates",
        ],
      },
    };
    return {
      ...base,
      ...overrides,
      risk_parameters: {
        ...base.risk_parameters,
        ...(overrides.risk_parameters ?? {}),
      },
    };
  }

  it("M-5 & M-6 Fixture 1: leverage mode with entry != mark applies incremental stress PnL without double-counting", () => {
    const snap = makeM1BCleanSnapshot();
    const res = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 100_000,
        entry_price: 120,
        leverage: 5,
      },
      snap,
    );

    expect(res.position.collateral_input_mode).toBe("leverage");
    expect(res.position.collateral_usd).toBe(20_000);
    expect(res.position.current_estimated_equity_usd).toBe(20_000);
    expect(res.position.current_unrealized_pnl_usd).toBe(-20_000);
    expect(res.position.baseline_illustrative_mm).toEqual({
      single_position_illustrative_only: true,
      estimated_maintenance_margin_usd: 5_000,
      current_estimated_equity_usd: 20_000,
      estimated_buffer_above_maintenance_usd: 15_000,
      estimated_buffer_pct_of_notional: 15,
      status: "ABOVE_ILLUSTRATIVE_MM",
    });

    const mild = res.stress_scenarios[0]!;
    expect(mild.stressed_mark_price).toBe(95);
    expect(mild.stressed_incremental_pnl_usd).toBe(-5_000);
    expect(mild.stressed_unrealized_pnl_usd).toBe(-25_000);
    expect(mild.stressed_estimated_equity_usd).toBe(15_000);
    expect(mild.stressed_estimated_equity_usd).not.toBe(-5_000);
    expect(mild.stressed_total_exit_friction_usd).toBe(80.73);
    expect(mild.stressed_net_exit_equity_usd).toBe(14_919.27);
    expect(mild.stressed_net_exit_equity_usd!).toBeLessThan(
      mild.stressed_estimated_equity_usd!,
    );
    expect(mild.stressed_cost_basis_scope).toBe("FULL_POSITION");
    expect(mild.illustrative_maintenance_margin.estimated_maintenance_margin_usd).toBe(
      4_750,
    );
    expect(
      mild.illustrative_maintenance_margin.estimated_buffer_above_maintenance_usd,
    ).toBe(10_250);
    expect(mild.illustrative_maintenance_margin.status).toBe(
      "ABOVE_ILLUSTRATIVE_MM",
    );
  });

  it("M-5 Fixtures 2 & 3: explicit collateral with positive uPnL (100% and 80% uPnL credit) and negative uPnL", () => {
    // Positive uPnL with 100% uPnL credit (10,000 bps)
    const pos100 = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 100_000,
        entry_price: 80,
        collateral_usd: 20_000,
        leverage: 5, // collateral_usd must take precedence over leverage
      },
      makeM1BCleanSnapshot(),
    );
    expect(pos100.position.collateral_input_mode).toBe("explicit_collateral");
    expect(pos100.position.current_unrealized_pnl_usd).toBe(20_000);
    expect(pos100.position.current_estimated_equity_usd).toBe(40_000);
    expect(pos100.position.baseline_illustrative_mm.status).toBe(
      "ABOVE_ILLUSTRATIVE_MM",
    );
    expect(
      pos100.position.baseline_illustrative_mm
        .estimated_buffer_above_maintenance_usd,
    ).toBe(35_000);
    expect(pos100.stress_scenarios[0]!.stressed_unrealized_pnl_usd).toBe(15_000);
    expect(pos100.stress_scenarios[0]!.stressed_incremental_pnl_usd).toBe(-5_000);
    expect(pos100.stress_scenarios[0]!.stressed_estimated_equity_usd).toBe(35_000);
    expect(pos100.stress_scenarios[0]!.stressed_net_exit_equity_usd).toBe(
      34_919.27,
    );

    // Positive uPnL with 80% uPnL credit (8,000 bps)
    const pos80 = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 100_000,
        entry_price: 80,
        collateral_usd: 20_000,
      },
      makeM1BCleanSnapshot({
        risk_parameters: {
          ...makeM1BCleanSnapshot().risk_parameters,
          upnl_factor_bps: 8000,
        },
      }),
    );
    expect(pos80.position.current_estimated_equity_usd).toBe(36_000);
    expect(pos80.stress_scenarios[0]!.stressed_estimated_equity_usd).toBe(32_000);
    expect(pos80.stress_scenarios[0]!.stressed_net_exit_equity_usd).toBe(
      31_919.27,
    );

    // Negative uPnL still solvent at t=0 (100% negative uPnL even when upnl_factor_bps is 8,000)
    const negSolvent = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 100_000,
        entry_price: 110,
        collateral_usd: 20_000,
      },
      makeM1BCleanSnapshot({
        risk_parameters: {
          ...makeM1BCleanSnapshot().risk_parameters,
          upnl_factor_bps: 8000,
        },
      }),
    );
    expect(negSolvent.position.collateral_input_mode).toBe("explicit_collateral");
    expect(negSolvent.position.current_unrealized_pnl_usd).toBe(-10_000);
    expect(negSolvent.position.current_estimated_equity_usd).toBe(10_000);
    expect(negSolvent.position.baseline_illustrative_mm.status).toBe(
      "ABOVE_ILLUSTRATIVE_MM",
    );
    expect(negSolvent.stress_scenarios[0]!.stressed_unrealized_pnl_usd).toBe(
      -15_000,
    );
    expect(negSolvent.stress_scenarios[0]!.stressed_estimated_equity_usd).toBe(
      5_000,
    );
    expect(negSolvent.stress_scenarios[0]!.stressed_net_exit_equity_usd).toBe(
      4_919.27,
    );
    expect(
      negSolvent.stress_scenarios[0]!.illustrative_maintenance_margin.status,
    ).toBe("NEAR_ILLUSTRATIVE_MM");
    expect(negSolvent.stress_scenarios[1]!.stressed_estimated_equity_usd).toBe(
      -2_000,
    );
    expect(
      negSolvent.stress_scenarios[1]!.illustrative_maintenance_margin.status,
    ).toBe("BELOW_ILLUSTRATIVE_MM");
  });

  it("M-5 Fixture 4: explicit collateral already below MM at t=0 emits warning and CRITICAL_RISK", () => {
    const res = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 100_000,
        entry_price: 120,
        collateral_usd: 20_000,
      },
      makeM1BCleanSnapshot(),
    );

    expect(res.position.collateral_input_mode).toBe("explicit_collateral");
    expect(res.position.current_unrealized_pnl_usd).toBe(-20_000);
    expect(res.position.current_estimated_equity_usd).toBe(0);
    expect(res.position.baseline_illustrative_mm).toEqual({
      single_position_illustrative_only: true,
      estimated_maintenance_margin_usd: 5_000,
      current_estimated_equity_usd: 0,
      estimated_buffer_above_maintenance_usd: -5_000,
      estimated_buffer_pct_of_notional: -5,
      status: "BELOW_ILLUSTRATIVE_MM",
    });
    expect(
      res.resilience_assessment.main_risks.some((r) =>
        r.includes("Baseline margin breach at current mark (t=0)"),
      ),
    ).toBe(true);
    const stressDim = res.resilience_assessment.dimensions.find(
      (d) => d.key === "size_and_stress",
    );
    expect(stressDim?.status).toBe("CRITICAL_RISK");

    const mild = res.stress_scenarios[0]!;
    expect(mild.stressed_estimated_equity_usd).toBe(-5_000);
    expect(mild.stressed_net_exit_equity_usd).toBe(-5_080.73);

    // Boundary check: NEAR_ILLUSTRATIVE_MM when MM0 < E0 <= 1.5 * MM0
    const nearRes = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 100_000,
        entry_price: 112.5,
        collateral_usd: 20_000,
      },
      makeM1BCleanSnapshot(),
    );
    expect(nearRes.position.current_estimated_equity_usd).toBe(7_500);
    expect(nearRes.position.baseline_illustrative_mm.status).toBe(
      "NEAR_ILLUSTRATIVE_MM",
    );
  });

  it("M-5 Fixtures 5, 6 & 7: default_1x mode and Short positions across leverage and explicit collateral modes", () => {
    const snap = makeM1BCleanSnapshot();

    // Default 1x with entry != mark
    const def1x = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 100_000,
        entry_price: 120,
      },
      snap,
    );
    expect(def1x.position.collateral_input_mode).toBe("default_1x");
    expect(def1x.position.implied_leverage).toBe(1);
    expect(def1x.position.collateral_usd).toBe(100_000);
    expect(def1x.position.current_estimated_equity_usd).toBe(100_000);
    expect(def1x.position.current_unrealized_pnl_usd).toBe(-20_000);
    expect(def1x.position.baseline_illustrative_mm.status).toBe(
      "ABOVE_ILLUSTRATIVE_MM",
    );
    expect(def1x.stress_scenarios[0]!.stressed_estimated_equity_usd).toBe(95_000);
    expect(def1x.stress_scenarios[0]!.stressed_net_exit_equity_usd).toBe(
      94_919.27,
    );

    // Short in leverage mode (entry 80 vs mark 100 => underwater -$20k, +5% shock to $105)
    const shortLev = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "short",
        notional_usd: 100_000,
        entry_price: 80,
        leverage: 5,
      },
      snap,
    );
    expect(shortLev.position.collateral_input_mode).toBe("leverage");
    expect(shortLev.position.current_unrealized_pnl_usd).toBe(-20_000);
    expect(shortLev.position.current_estimated_equity_usd).toBe(20_000);
    expect(shortLev.stress_scenarios[0]!.stressed_mark_price).toBe(105);
    expect(shortLev.stress_scenarios[0]!.stressed_incremental_pnl_usd).toBe(
      -5_000,
    );
    expect(shortLev.stress_scenarios[0]!.stressed_unrealized_pnl_usd).toBe(
      -25_000,
    );
    expect(shortLev.stress_scenarios[0]!.stressed_estimated_equity_usd).toBe(
      15_000,
    );
    expect(shortLev.stress_scenarios[0]!.stressed_total_exit_friction_usd).toBe(
      89.27,
    );
    expect(shortLev.stress_scenarios[0]!.stressed_net_exit_equity_usd).toBe(
      14_910.73,
    );
    expect(
      shortLev.stress_scenarios[0]!.illustrative_maintenance_margin
        .estimated_maintenance_margin_usd,
    ).toBe(5_250);
    expect(
      shortLev.stress_scenarios[0]!.illustrative_maintenance_margin.status,
    ).toBe("ABOVE_ILLUSTRATIVE_MM");

    // Short in explicit collateral mode (entry 120 vs mark 100 => positive +$20k uPnL, +5% shock leaves +$15k)
    const shortExp = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "short",
        notional_usd: 100_000,
        entry_price: 120,
        collateral_usd: 20_000,
      },
      snap,
    );
    expect(shortExp.position.collateral_input_mode).toBe("explicit_collateral");
    expect(shortExp.position.current_unrealized_pnl_usd).toBe(20_000);
    expect(shortExp.position.current_estimated_equity_usd).toBe(40_000);
    expect(shortExp.stress_scenarios[0]!.stressed_unrealized_pnl_usd).toBe(
      15_000,
    );
    expect(shortExp.stress_scenarios[0]!.stressed_estimated_equity_usd).toBe(
      35_000,
    );
    expect(shortExp.stress_scenarios[0]!.stressed_net_exit_equity_usd).toBe(
      34_910.73,
    );
  });

  it("M-5 uPnL factor validation: distinguishes absent (defaults 10,000 bps), valid [0..10,000], and invalid/out-of-range", async () => {
    // 1. Phoenix client exposes upnl_factor_bps when present and null when genuinely absent
    const clientWithUpnl = new PhoenixPerpsClient({
      transport: createMockTransport(),
      nowMs: () => 1_796_000_000_000,
    });
    const liveSnap = await clientWithUpnl.getMarketSnapshot("SOL");
    expect(liveSnap.risk_parameters.upnl_factor_bps).toBe(10_000);

    const marketsWithoutUpnl = MOCK_MARKETS_PAYLOAD.map((m) => {
      const rf = { ...m.riskFactors } as Record<string, unknown>;
      delete rf.upnlBps;
      return { ...m, riskFactors: rf };
    });
    const clientWithoutUpnl = new PhoenixPerpsClient({
      nowMs: () => 1_796_000_000_000,
      transport: async (url) => {
        if (url.pathname === "/v1/view/exchange/markets") {
          return { status: 200, bodyText: JSON.stringify(marketsWithoutUpnl) };
        }
        return createMockTransport()(url, 5_000);
      },
    });
    const absentSnap = await clientWithoutUpnl.getMarketSnapshot("SOL");
    expect(absentSnap.risk_parameters.upnl_factor_bps).toBeNull();

    // Absent upnl_factor_bps defaults to 10,000 bps (100%)
    const absentRes = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 100_000,
        entry_price: 80,
        collateral_usd: 20_000,
      },
      makeM1BCleanSnapshot({
        risk_parameters: {
          ...makeM1BCleanSnapshot().risk_parameters,
          upnl_factor_bps: undefined,
        },
      }),
    );
    expect(absentRes.position.current_estimated_equity_usd).toBe(40_000);

    // Valid 0 bps gives 0% credit on positive uPnL
    const zeroUpnlRes = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 100_000,
        entry_price: 80,
        collateral_usd: 20_000,
      },
      makeM1BCleanSnapshot({
        risk_parameters: {
          ...makeM1BCleanSnapshot().risk_parameters,
          upnl_factor_bps: 0,
        },
      }),
    );
    expect(zeroUpnlRes.position.current_estimated_equity_usd).toBe(20_000);
    expect(zeroUpnlRes.stress_scenarios[0]!.stressed_estimated_equity_usd).toBe(
      20_000,
    );

    // Invalid / out-of-range / non-finite upnl_factor_bps must NEVER silently default to 100%
    for (const invalidUpnlBps of [-1, 10_001, Number.NaN, Number.POSITIVE_INFINITY]) {
      const invalidRes = evaluatePerpsExitResilience(
        {
          symbol: "SOL",
          side: "long",
          notional_usd: 100_000,
          entry_price: 80,
          collateral_usd: 20_000,
        },
        makeM1BCleanSnapshot({
          risk_parameters: {
            ...makeM1BCleanSnapshot().risk_parameters,
            upnl_factor_bps: invalidUpnlBps,
          },
        }),
      );
      expect(invalidRes.position.current_estimated_equity_usd).toBeNull();
      expect(invalidRes.position.baseline_illustrative_mm.status).toBe(
        "UNAVAILABLE",
      );
      expect(
        invalidRes.stress_scenarios[0]!.stressed_estimated_equity_usd,
      ).toBeNull();
      expect(
        invalidRes.stress_scenarios[0]!.stressed_net_exit_equity_usd,
      ).toBeNull();
      expect(
        invalidRes.resilience_assessment.main_risks.some((r) =>
          r.includes("Invalid market uPnL credit factor"),
        ),
      ).toBe(true);
      // Verify no NaN/Infinity leaks in direct return or JSON serialization
      const serialized = JSON.stringify(invalidRes);
      expect(serialized).not.toContain("NaN");
      expect(serialized).not.toContain("Infinity");
      if (!Number.isFinite(invalidUpnlBps)) {
        expect(invalidRes.market_context.risk_parameters.upnl_factor_bps).toBeNull();
      }
    }
  });

  it("M-9 Fixtures 9 & 10: exact effective_total_exit_friction_bps_vs_mid on deep Long, deep Short, partial fill, and empty book", () => {
    // Deep Long: 500 @ 99 + 500 @ 95 => VWAP 97, filledUsd 97,000, costVsMid 3,000, takerFee 33.95, total 3,033.95
    // Effective bps vs mid: (3033.95 / 100000) * 10000 = 303.395 -> 303.40 (vs additive 303.50)
    const deepLong = walkOrderBookForClose({
      side: "long",
      levels: [
        [99, 500],
        [95, 500],
      ],
      targetBaseSize: 1000,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
    });
    expect(deepLong.vwap_close_price).toBe(97);
    expect(deepLong.total_estimated_exit_friction_usd).toBe(3_033.95);
    expect(deepLong.total_estimated_exit_friction_bps).toBe(303.5);
    expect(deepLong.effective_total_exit_friction_bps_vs_mid).toBe(303.4);

    // Deep Short: 500 @ 101 + 500 @ 105 => VWAP 103, filledUsd 103,000, costVsMid 3,000, takerFee 36.05, total 3,036.05
    // Effective bps vs mid: (3036.05 / 100000) * 10000 = 303.605 -> 303.61 (vs additive 303.50)
    const deepShort = walkOrderBookForClose({
      side: "short",
      levels: [
        [101, 500],
        [105, 500],
      ],
      targetBaseSize: 1000,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
    });
    expect(deepShort.vwap_close_price).toBe(103);
    expect(deepShort.total_estimated_exit_friction_usd).toBe(3_036.05);
    expect(deepShort.total_estimated_exit_friction_bps).toBe(303.5);
    expect(deepShort.effective_total_exit_friction_bps_vs_mid).toBe(303.61);

    // Partial fill on NORMAL book: 500 of 1000 filled @ 99 => refMidNotional 50,000, costVsMid 500, takerFee 17.33, total 517.33
    // Effective bps vs mid: (517.33 / 50000) * 10000 = 103.466 -> 103.47
    const partialLong = walkOrderBookForClose({
      side: "long",
      levels: [[99, 500]],
      targetBaseSize: 1000,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
    });
    expect(partialLong.coverage_status).toBe("PARTIAL_DEPTH");
    expect(partialLong.cost_basis_scope).toBe("FILLED_SLICE_ONLY");
    expect(partialLong.total_estimated_exit_friction_usd).toBe(517.33);
    expect(partialLong.total_estimated_exit_friction_bps).toBe(103.5);
    expect(partialLong.effective_total_exit_friction_bps_vs_mid).toBe(103.47);

    // Empty book -> null (never 0)
    const emptyLong = walkOrderBookForClose({
      side: "long",
      levels: [],
      targetBaseSize: 1000,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
    });
    expect(emptyLong.effective_total_exit_friction_bps_vs_mid).toBeNull();

    // Propagates to SizeSensitivityPoint and discloses FILLED_SLICE_ONLY on stressed net exit equity
    const partialSnap = makeM1BCleanSnapshot({
      bids: [[99, 500]],
      asks: [[101, 500]],
      best_bid: 99,
      best_ask: 101,
      mid_price: 100,
      spread_bps: 200,
    });
    const partialEval = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      partialSnap,
    );
    const point1x = partialEval.size_sensitivity_curve.find(
      (p) => p.multiplier === 1.0,
    )!;
    expect(point1x.effective_total_exit_friction_bps_vs_mid).toBe(103.47);
    expect(point1x.is_book_exhausted).toBe(true);
    expect(point1x.cost_basis_scope).toBe("FILLED_SLICE_ONLY");

    const partialStress = partialEval.stress_scenarios[0]!;
    expect(partialStress.stressed_cost_basis_scope).toBe("FILLED_SLICE_ONLY");
    expect(partialStress.stressed_net_exit_equity_usd).not.toBeNull();
    expect(partialStress.stressed_net_exit_equity_note).toContain(
      "Filled-slice deduction only",
    );
    expect(partialStress.stressed_net_exit_equity_note).toContain(
      "unfilled tail",
    );
  });

  it("M-6, M-7a & M-9 Fixtures 8, 11 & 12: null net exit equity & effective friction on crossed/degraded/empty/overflow books, M-7a disclosure, and SQLite v3 round-trip", async () => {
    // M-7a stress disclaimer preserves original opening verbatim and includes uniform-scaling + 10 bps liquidation-fee disclosures
    expect(PERPS_STRESS_DISCLAIMER).toMatch(
      /^Stress scenarios apply explicit hypothetical adverse price shocks \(-5%\/-12%\/-20% for longs; \+5%\/\+12%\/\+20% for shorts\) and hypothetical visible order-book depth haircuts \(-25%\/-50%\/-75%\)\. They are analytical estimates, not market forecasts\./,
    );
    expect(PERPS_STRESS_DISCLAIMER).toContain("uniform scaling");
    expect(PERPS_STRESS_DISCLAIMER).toContain("depth haircut");
    expect(PERPS_STRESS_DISCLAIMER).toContain("10 bps forced-liquidation fee");
    expect(PERPS_STRESS_DISCLAIMER).toContain("guaranteed surviving equity");

    // Crossed book -> effective friction & stressed_net_exit_equity_usd are null (never 0 or equal to MTM equity)
    const crossedSnap = makeM1BCleanSnapshot({
      bids: [[100.1, 2000]],
      asks: [[100.05, 2000]],
      best_bid: 100.1,
      best_ask: 100.05,
      mid_price: null,
      spread_bps: null,
      book_integrity_status: "CROSSED_OR_LOCKED",
    });
    const crossedRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      crossedSnap,
    );
    expect(
      crossedRes.exit_execution_estimate.effective_total_exit_friction_bps_vs_mid,
    ).toBeNull();
    expect(crossedRes.stress_scenarios[0]!.stressed_total_exit_friction_usd).toBeNull();
    expect(crossedRes.stress_scenarios[0]!.stressed_net_exit_equity_usd).toBeNull();
    expect(crossedRes.stress_scenarios[0]!.stressed_estimated_equity_usd).toBe(
      15_000,
    );

    // Degraded/sanitized book -> effective friction & stressed_net_exit_equity_usd are null
    const degradedSnap = makeM1BCleanSnapshot({
      bids: [
        [-10, 100],
        [99.95, 2000],
      ] as unknown as [number, number][],
    });
    const degradedRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      degradedSnap,
    );
    expect(
      degradedRes.exit_execution_estimate.effective_total_exit_friction_bps_vs_mid,
    ).toBeNull();
    expect(degradedRes.stress_scenarios[0]!.stressed_net_exit_equity_usd).toBeNull();

    // Missing midpoint / invalid mark / overflow -> strictly null, no NaN/Infinity
    const noMidWalk = walkOrderBookForClose({
      side: "long",
      levels: [[99.95, 2000]],
      targetBaseSize: 1000,
      midPrice: null,
      markPrice: 100,
      takerFeeRate: 0.00035,
    });
    expect(noMidWalk.effective_total_exit_friction_bps_vs_mid).toBeNull();

    const invalidMarkRes = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 100_000,
        entry_price: 120,
        collateral_usd: 20_000,
      },
      makeM1BCleanSnapshot({ mark_price: Number.NaN }),
    );
    expect(invalidMarkRes.position.current_estimated_equity_usd).toBeNull();
    expect(invalidMarkRes.position.baseline_illustrative_mm.status).toBe(
      "UNAVAILABLE",
    );
    expect(
      invalidMarkRes.exit_execution_estimate
        .effective_total_exit_friction_bps_vs_mid,
    ).toBeNull();
    expect(
      invalidMarkRes.stress_scenarios[0]!.stressed_net_exit_equity_usd,
    ).toBeNull();
    expect(invalidMarkRes.stress_scenarios[0]!.stressed_cost_basis_scope).toBe(
      "UNAVAILABLE",
    );

    const overflowStressRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "short", notional_usd: 100_000, leverage: 5 },
      makeM1BCleanSnapshot({
        mark_price: 1.75e308,
        bids: [[1.7e308, 1]],
        asks: [[1.75e308, 1]],
      }),
    );
    expect(
      overflowStressRes.stress_scenarios[0]!.stressed_measurement_reason,
    ).toBe("STRESS_SCALING_OVERFLOW");
    expect(
      overflowStressRes.stress_scenarios[0]!.stressed_net_exit_equity_usd,
    ).toBeNull();
    expect(
      overflowStressRes.stress_scenarios[0]!.stressed_cost_basis_scope,
    ).toBe("UNAVAILABLE");
    expect(JSON.stringify(overflowStressRes)).not.toContain("NaN");
    expect(JSON.stringify(overflowStressRes)).not.toContain("Infinity");

    // SQLite v3 round-trip preserves M1-B fields & user_version remains 3 + legacy payload remains readable
    const tmpDir = mkdtempSync(join(tmpdir(), "exitiq-m1b-sqlite-"));
    const dbPath = join(tmpDir, "m1b.sqlite");
    const repo = new MvpAssessmentRepository(dbPath);
    try {
      expect(repo.getSchemaVersion()).toBe(3);
      const assessment = evaluatePerpsExitResilience(
        {
          symbol: "SOL",
          side: "long",
          notional_usd: 100_000,
          entry_price: 120,
          leverage: 5,
        },
        makeM1BCleanSnapshot(),
      );
      const saved = repo.savePerpsAssessment(assessment);
      const loaded = repo.getPerpsAssessmentById(saved.saved_id);
      expect(loaded).not.toBeNull();
      expect(loaded!.assessment.position.collateral_input_mode).toBe("leverage");
      expect(loaded!.assessment.position.current_estimated_equity_usd).toBe(
        20_000,
      );
      expect(loaded!.assessment.position.baseline_illustrative_mm.status).toBe(
        "ABOVE_ILLUSTRATIVE_MM",
      );
      expect(
        loaded!.assessment.stress_scenarios[0]!.stressed_net_exit_equity_usd,
      ).toBe(14_919.27);
      expect(
        loaded!.assessment.exit_execution_estimate
          .effective_total_exit_friction_bps_vs_mid,
      ).toBe(8.5);

      // Legacy pre-M1-B saved payload (lacking M1-B additive fields) remains readable from SQLite v3
      const legacyPayload = JSON.parse(JSON.stringify(assessment)) as Record<
        string,
        unknown
      >;
      const legacyPos = legacyPayload.position as Record<string, unknown>;
      delete legacyPos.collateral_input_mode;
      delete legacyPos.current_estimated_equity_usd;
      delete legacyPos.baseline_illustrative_mm;
      const legacyWalk = legacyPayload.exit_execution_estimate as Record<
        string,
        unknown
      >;
      delete legacyWalk.effective_total_exit_friction_bps_vs_mid;
      const legacyStress = (
        legacyPayload.stress_scenarios as Array<Record<string, unknown>>
      )[0]!;
      delete legacyStress.stressed_incremental_pnl_usd;
      delete legacyStress.stressed_cost_basis_scope;
      delete legacyStress.stressed_net_exit_equity_usd;
      delete legacyStress.stressed_net_exit_equity_note;

      const rawDb = new DatabaseSync(dbPath);
      try {
        rawDb
          .prepare(
            `INSERT INTO perps_assessments (
              saved_id, saved_at_utc, symbol, side, notional_usd, leverage,
              mark_price, orderbook_slot, freshness_status, coverage_pct,
              total_friction_bps, total_friction_usd, spread_bps,
              top_3_share_pct, overall_verdict, full_payload_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            "11111111-1111-4111-8111-111111111111",
            "2026-12-06T00:00:00.000Z",
            "SOL",
            "long",
            100_000,
            5,
            100,
            478289901,
            "live",
            100,
            8.5,
            84.98,
            10,
            100,
            "SUFFICIENT_VISIBLE_BOOK_DEPTH",
            JSON.stringify(legacyPayload),
          );
      } finally {
        rawDb.close();
      }

      const legacyLoaded = repo.getPerpsAssessmentById(
        "11111111-1111-4111-8111-111111111111",
      );
      expect(legacyLoaded).not.toBeNull();
      expect(legacyLoaded!.assessment.market_context.symbol).toBe("SOL");
      expect(legacyLoaded!.assessment.position.collateral_usd).toBe(20_000);
      expect(
        legacyLoaded!.assessment.stress_scenarios[0]!
          .stressed_estimated_equity_usd,
      ).toBe(15_000);
      expect(repo.getSchemaVersion()).toBe(CURRENT_SQLITE_SCHEMA_VERSION);
    } finally {
      repo.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("Defect 1 (M-9 small-notional precision): uses unrounded USD friction so $10 positions never collapse to 0 bps or distort", () => {
    // Case A: notional = $10, mark = 100, mid = 100, bids = [[99.98, 10]], taker = 0.00035
    // Unrounded: costVsMid = $0.002 + takerFee = $0.0034993 = $0.0054993 => 5.4993 bps -> 5.50 bps
    const caseA = walkOrderBookForClose({
      side: "long",
      levels: [[99.98, 10]],
      targetBaseSize: 0.1,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
    });
    expect(caseA.close_cost_vs_mid_bps).toBe(2);
    expect(caseA.estimated_taker_fee_bps).toBe(3.5);
    expect(caseA.total_estimated_exit_friction_bps).toBe(5.5);
    expect(caseA.total_estimated_exit_friction_usd).toBe(0); // public USD display stays cent-rounded
    expect(caseA.effective_total_exit_friction_bps_vs_mid).toBe(5.5);
    expect(caseA.effective_total_exit_friction_bps_vs_mid).not.toBe(0);

    // Case B: same inputs, bids = [[99.95, 10]]
    // Unrounded: costVsMid = $0.005 + takerFee = $0.00349825 = $0.00849825 => 8.49825 bps -> 8.50 bps
    const caseB = walkOrderBookForClose({
      side: "long",
      levels: [[99.95, 10]],
      targetBaseSize: 0.1,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
    });
    expect(caseB.close_cost_vs_mid_bps).toBe(5);
    expect(caseB.estimated_taker_fee_bps).toBe(3.5);
    expect(caseB.total_estimated_exit_friction_bps).toBe(8.5);
    // IEEE-754: 10 - (0.1 * 99.95) = 0.004999999999998998 -> cent-rounded USD is 0,
    // which previously caused effective_total_exit_friction_bps_vs_mid to collapse to 0 bps!
    expect(caseB.total_estimated_exit_friction_usd).toBe(0);
    expect(caseB.effective_total_exit_friction_bps_vs_mid).toBe(8.5);
    expect(caseB.effective_total_exit_friction_bps_vs_mid).not.toBe(0);
    expect(caseB.effective_total_exit_friction_bps_vs_mid).not.toBe(10);

    // Also verify through full evaluatePerpsExitResilience at $10 notional
    const evalA = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10, leverage: 5 },
      makeM1BCleanSnapshot({
        bids: [[99.98, 10]],
        asks: [[100.02, 10]],
        best_bid: 99.98,
        best_ask: 100.02,
        mid_price: 100,
        spread_bps: 4,
      }),
    );
    expect(
      evalA.exit_execution_estimate.effective_total_exit_friction_bps_vs_mid,
    ).toBe(5.5);
  });

  it("Defect 2 (M-5 ultra-low-price stress precision): computes stress PnL from unrounded stressed mark and formats display mark with roundBaseMetric", () => {
    // Case A: mark_price = 4e-7, notional = $100,000, leverage = 5, Long, -5% stress
    const caseASnap = makeM1BCleanSnapshot({
      mark_price: 4e-7,
      best_bid: 3.99e-7,
      best_ask: 4.01e-7,
      mid_price: 4e-7,
      spread_bps: 50,
      bids: [[3.99e-7, 1e12]],
      asks: [[4.01e-7, 1e12]],
    });
    const caseA = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      caseASnap,
    );
    const mildA = caseA.stress_scenarios[0]!;
    expect(mildA.stressed_mark_price).toBeCloseTo(3.8e-7, 12);
    expect(mildA.stressed_mark_price!).toBeGreaterThan(0);
    expect(mildA.stressed_incremental_pnl_usd).toBe(-5_000);
    expect(mildA.stressed_estimated_equity_usd).toBe(15_000);
    expect(mildA.stressed_position_notional_usd).toBe(95_000);

    // Case B: mark_price = 5e-6, same remaining inputs, -5% stress
    const caseBSnap = makeM1BCleanSnapshot({
      mark_price: 5e-6,
      best_bid: 4.99e-6,
      best_ask: 5.01e-6,
      mid_price: 5e-6,
      spread_bps: 40,
      bids: [[4.99e-6, 1e11]],
      asks: [[5.01e-6, 1e11]],
    });
    const caseB = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      caseBSnap,
    );
    const mildB = caseB.stress_scenarios[0]!;
    expect(mildB.stressed_mark_price).toBeCloseTo(4.75e-6, 12);
    expect(mildB.stressed_mark_price!).toBeGreaterThan(0);
    expect(mildB.stressed_incremental_pnl_usd).toBe(-5_000);
    expect(mildB.stressed_estimated_equity_usd).toBe(15_000);
    expect(mildB.stressed_position_notional_usd).toBe(95_000);
  });

  it("M1-B boundary tests: E0 === MM0, explicit collateral with omitted entry_price, and overflowing U0", () => {
    const snap = makeM1BCleanSnapshot();

    // 1. Exact boundary: E0 === MM0 ($5,000 === $5,000) => BELOW_ILLUSTRATIVE_MM
    const exactMm = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 100_000,
        entry_price: 115,
        collateral_usd: 20_000,
      },
      snap,
    );
    expect(exactMm.position.current_unrealized_pnl_usd).toBe(-15_000);
    expect(exactMm.position.current_estimated_equity_usd).toBe(5_000);
    expect(exactMm.position.baseline_illustrative_mm).toEqual({
      single_position_illustrative_only: true,
      estimated_maintenance_margin_usd: 5_000,
      current_estimated_equity_usd: 5_000,
      estimated_buffer_above_maintenance_usd: 0,
      estimated_buffer_pct_of_notional: 0,
      status: "BELOW_ILLUSTRATIVE_MM",
    });

    // 2. Explicit collateral with omitted entry_price => U0 = 0, E0 = deposited collateral
    const omittedEntry = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 100_000,
        collateral_usd: 20_000,
      },
      snap,
    );
    expect(omittedEntry.position.collateral_input_mode).toBe(
      "explicit_collateral",
    );
    expect(omittedEntry.position.entry_price_assumed_mark).toBe(true);
    expect(omittedEntry.position.current_unrealized_pnl_usd).toBe(0);
    expect(omittedEntry.position.current_estimated_equity_usd).toBe(20_000);
    expect(omittedEntry.position.baseline_illustrative_mm.status).toBe(
      "ABOVE_ILLUSTRATIVE_MM",
    );

    // 3. Explicit collateral with overflowing U0 => current equity = null, baseline MM = UNAVAILABLE, no NaN/Infinity in JSON
    const overflowU0 = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 500_000_000,
        entry_price: 1e305,
        collateral_usd: 20_000,
      },
      makeM1BCleanSnapshot({
        mark_price: 1,
        best_bid: 0.99,
        best_ask: 1.01,
        mid_price: 1,
        bids: [[0.99, 100]],
        asks: [[1.01, 100]],
      }),
    );
    expect(overflowU0.position.current_unrealized_pnl_usd).toBeNull();
    expect(overflowU0.position.current_estimated_equity_usd).toBeNull();
    expect(overflowU0.position.baseline_illustrative_mm.status).toBe(
      "UNAVAILABLE",
    );
    const serialized = JSON.stringify(overflowU0);
    expect(serialized).not.toContain("NaN");
    expect(serialized).not.toContain("Infinity");
  });
});

describe("Milestone M1-C (M-7b): Market-wide OI cap, maximum leverage, and dynamic multi-tier lookup", () => {
  function makeM1CSnapshot(params: {
    symbol: string;
    markPrice: number;
    baseLotsDecimals?: number | null;
    openInterestCapBaseLots?: number | null;
    openInterestCapStatus?: "VALID" | "ZERO_CAP" | "MISSING" | "INVALID_OR_UNSAFE";
    leverageTiers?: Array<{ max_leverage: number; max_size_base_lots: number }>;
    maxLeverage?: number;
    maintenanceBps?: number;
  }): PerpsMarketSnapshot {
    const maxLev =
      params.maxLeverage ?? params.leverageTiers?.[0]?.max_leverage ?? 10;
    const maintBps = params.maintenanceBps ?? 5000;
    const imr = (1 / maxLev) * 100;
    const mmr = imr * (maintBps / 10_000);
    const p = params.markPrice;
    const bid = Number.isFinite(p) && p > 0 ? p * 0.9995 : 99.95;
    const ask = Number.isFinite(p) && p > 0 ? p * 1.0005 : 100.05;
    return {
      schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
      source: "PHOENIX_PERPS_PUBLIC_REST_API",
      source_base_url: "https://perp-api.phoenix.trade",
      read_only: true,
      symbol: params.symbol,
      market: {
        symbol: params.symbol,
        name: params.symbol,
        asset_class: "crypto",
        market_status: "active",
        max_leverage: maxLev,
        taker_fee_bps: 3.5,
        maker_fee_bps: 0.5,
        maintenance_bps_of_initial: maintBps,
        funding_interval_seconds: 3600,
        isolated_only: false,
        market_pubkey: `Phx${params.symbol}Perp1111111111111111111111111111111`,
        slot: 482233200,
      },
      mark_price: p,
      mark_price_slot: 482233201,
      orderbook_slot: 482233201,
      best_bid: bid,
      best_ask: ask,
      mid_price: Number.isFinite(p) && p > 0 ? p : null,
      spread_bps: 10,
      book_integrity_status: "NORMAL",
      bids: [[bid, 1e12]],
      asks: [[ask, 1e12]],
      total_bid_depth_usd: 1e12,
      total_ask_depth_usd: 1e12,
      bid_levels_count: 1,
      ask_levels_count: 1,
      funding: {
        available: true,
        latest_rate_pct_per_interval: "0.0010",
        annualized_rate_pct_est: "8.76",
        latest_timestamp_utc: "2026-12-16T00:00:00.000Z",
        interval_seconds: 3600,
        sample_count: 1,
        warning: null,
      },
      risk_parameters: {
        max_leverage: maxLev,
        initial_margin_rate_pct: safeRoundFinite(imr, 4),
        maintenance_factor_bps: maintBps,
        implied_single_position_mmr_pct: safeRoundFinite(mmr, 4),
        risk_parameters_reason: "OK",
        cancel_order_factor_bps: 7500,
        backstop_factor_bps: 2000,
        high_risk_factor_bps: 1000,
        upnl_factor_bps: 10000,
        ...(params.baseLotsDecimals !== undefined
          ? { base_lots_decimals: params.baseLotsDecimals }
          : {}),
        ...(params.openInterestCapBaseLots !== undefined
          ? { open_interest_cap_base_lots: params.openInterestCapBaseLots }
          : {}),
        ...(params.openInterestCapStatus !== undefined
          ? { open_interest_cap_status: params.openInterestCapStatus }
          : {}),
        ...(params.leverageTiers !== undefined
          ? { leverage_tiers: params.leverageTiers }
          : {}),
        taker_fee_rate: 0.00035,
        maker_fee_rate: 0.00005,
      },
      data_freshness: {
        fetched_at_utc: "2026-12-16T00:00:00.000Z",
        age_seconds: 0,
        freshness_status: "live",
        from_cache: false,
        upstream_warning: null,
        endpoints_queried: [],
      },
    };
  }

  it("uses exact BigInt rational base-lot conversion with zero ULP snapping across decimals, fractions, scientific notation, and safe-int limits", () => {
    // Exact boundaries across positive (SOL d=2), zero (JUP d=0), positive (RAY d=1), negative (kBONK d=-2)
    expect(computeExactBaseLotsFromNotional(17_356_063.4864, 53.96, 2)).toBe(
      32_164_684,
    );
    expect(computeExactBaseLotsFromNotional(2_588_606.6844, 0.001804, -2)).toBe(
      14_349_261,
    );
    expect(
      computeExactBaseLotsFromNotional(2_588_606.686204, 0.001804, -2),
    ).toBe(14_349_262);
    expect(computeExactBaseLotsFromNotional(566_401.55, 1.0705, 1)).toBe(
      5_291_000,
    );
    expect(computeExactBaseLotsFromNotional(1_182_965.4, 0.18, 0)).toBe(
      6_572_030,
    );
    expect(computeExactBaseLotsFromNotional(1_182_965.58, 0.18, 0)).toBe(
      6_572_031,
    );

    // Zero ULP snapping: genuine fractional lots are NEVER silently undercounted
    expect(computeExactBaseLotsFromNotional(100, 1, 0)).toBe(100);
    expect(computeExactBaseLotsFromNotional(99.999999999999, 1, 0)).toBe(100);
    expect(computeExactBaseLotsFromNotional(100.000000000001, 1, 0)).toBe(101);
    expect(computeExactBaseLotsFromNotional(100_000_000_000_000.1, 1, 0)).toBe(
      100_000_000_000_001,
    );

    // Scientific notation & small mark prices
    expect(computeExactBaseLotsFromNotional(100_000, 4e-7, -2)).toBe(
      2_500_000_000,
    );
    expect(convertBaseUnitsToLots(1.25e6, -2)).toBe(12_500);
    expect(convertBaseUnitsToLots(1434926100, -2)).toBe(14_349_261);
    expect(convertBaseUnitsToLots(1434926101, -2)).toBe(14_349_262);
    expect(convertLotsToBaseUnits(14_349_261, -2)).toBe(1_434_926_100);
    expect(convertLotsToBaseUnits(32_164_684, 2)).toBe(321_646.84);
    expect(convertLotsToBaseUnits(0, -2)).toBe(0);

    // Number.MAX_SAFE_INTEGER boundary & exponent DoS / invalid guards
    expect(
      computeExactBaseLotsFromNotional(Number.MAX_SAFE_INTEGER, 1, 0),
    ).toBe(Number.MAX_SAFE_INTEGER);
    expect(
      computeExactBaseLotsFromNotional(Number.MAX_SAFE_INTEGER, 0.5, 0),
    ).toBeNull();
    expect(computeExactBaseLotsFromNotional(100_000, 1e-305, 2)).toBeNull();
    expect(computeExactBaseLotsFromNotional(100_000, 100, 16)).toBeNull();
    expect(computeExactBaseLotsFromNotional(100_000, 100, -16)).toBeNull();
    expect(computeExactBaseLotsFromNotional(100_000, 100, 1.5)).toBeNull();
    expect(computeExactBaseLotsFromNotional(Number.NaN, 100, 0)).toBeNull();
    expect(
      computeExactBaseLotsFromNotional(100, Number.POSITIVE_INFINITY, 0),
    ).toBeNull();
    expect(convertLotsToBaseUnits(Number.MAX_SAFE_INTEGER + 1, 0)).toBeNull();
    expect(convertLotsToBaseUnits(-1, 0)).toBeNull();
  });

  it("enforces JUP (d=0), SOL (d=2), RAY (d=1), and kBONK (d=-2) OI-cap boundaries and max-leverage warnings without clamping", () => {
    // 1. JUP (d = 0): exact cap 6,572,030 @ 10x vs +1 lot (6,572,031 matches Tier 1 @ 1x & exceeds OI cap) vs +4 lots (above all tiers)
    const jupSnap = makeM1CSnapshot({
      symbol: "JUP",
      markPrice: 0.18,
      baseLotsDecimals: 0,
      openInterestCapBaseLots: 6_572_030,
      openInterestCapStatus: "VALID",
      leverageTiers: [
        { max_leverage: 10, max_size_base_lots: 6_572_030 },
        { max_leverage: 1, max_size_base_lots: 6_572_031 },
        { max_leverage: 1, max_size_base_lots: 6_572_032 },
        { max_leverage: 1, max_size_base_lots: 6_572_033 },
      ],
    });
    const jupAtCap = evaluatePerpsExitResilience(
      { symbol: "JUP", side: "long", notional_usd: 1_182_965.4, leverage: 10 },
      jupSnap,
    );
    expect(jupAtCap.position.market_limits.requested_base_lots).toBe(6_572_030);
    expect(jupAtCap.position.market_limits.exceeds_market_oi_cap).toBe(false);
    expect(jupAtCap.position.market_limits.position_pct_of_market_oi_cap).toBe(
      100,
    );
    expect(jupAtCap.position.market_limits.tier_selection_status).toBe(
      "MATCHED_TIER",
    );
    expect(jupAtCap.position.market_limits.active_tier_max_leverage).toBe(10);
    expect(jupAtCap.position.market_limits.active_tier_mmr_pct).toBe(5);
    expect(jupAtCap.position.market_limits.leverage_exceeds_market_max).toBe(
      false,
    );
    expect(jupAtCap.position.market_limits.oi_cap_scope_note).toContain(
      "does not represent individual opening capacity",
    );

    const jupPlusOne = evaluatePerpsExitResilience(
      { symbol: "JUP", side: "long", notional_usd: 1_182_965.58, leverage: 10 },
      jupSnap,
    );
    expect(jupPlusOne.position.market_limits.requested_base_lots).toBe(
      6_572_031,
    );
    expect(jupPlusOne.position.market_limits.exceeds_market_oi_cap).toBe(true);
    expect(jupPlusOne.position.market_limits.tier_selection_status).toBe(
      "MATCHED_TIER",
    );
    expect(jupPlusOne.position.market_limits.active_tier_max_leverage).toBe(1);
    expect(jupPlusOne.position.market_limits.active_tier_mmr_pct).toBe(50);
    expect(jupPlusOne.position.market_limits.leverage_exceeds_market_max).toBe(
      true,
    );
    expect(jupPlusOne.position.implied_leverage).toBe(10); // never clamped

    // Above BOTH OI cap AND all 4 published tiers (6,572,034 > 6,572,033)
    const jupAboveAll = evaluatePerpsExitResilience(
      { symbol: "JUP", side: "long", notional_usd: 2_000_000, leverage: 10 },
      jupSnap,
    );
    expect(jupAboveAll.position.market_limits.exceeds_market_oi_cap).toBe(true);
    expect(jupAboveAll.position.market_limits.tier_selection_status).toBe(
      "ABOVE_ALL_PUBLISHED_TIERS",
    );
    expect(jupAboveAll.position.market_limits.exceeds_all_leverage_tiers).toBe(
      true,
    );
    expect(jupAboveAll.position.market_limits.active_tier_max_leverage).toBeNull();
    expect(jupAboveAll.position.market_limits.active_tier_mmr_pct).toBeNull();
    expect(
      jupAboveAll.position.market_limits.highest_published_tier_max_leverage,
    ).toBe(1);
    expect(jupAboveAll.position.baseline_illustrative_mm.status).toBe(
      "UNAVAILABLE",
    );
    for (const s of jupAboveAll.stress_scenarios) {
      expect(s.illustrative_maintenance_margin.status).toBe("UNAVAILABLE");
    }

    // 2. SOL (d = 2): exact cap vs +1 lot
    const solSnap = makeM1CSnapshot({
      symbol: "SOL",
      markPrice: 53.96,
      baseLotsDecimals: 2,
      openInterestCapBaseLots: 32_164_684,
      openInterestCapStatus: "VALID",
      leverageTiers: [{ max_leverage: 25, max_size_base_lots: 32_164_684 }],
    });
    const solAtCap = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 17_356_063.4864,
        leverage: 25,
      },
      solSnap,
    );
    expect(solAtCap.position.market_limits.requested_base_lots).toBe(32_164_684);
    expect(solAtCap.position.market_limits.exceeds_market_oi_cap).toBe(false);
    expect(solAtCap.position.market_limits.active_tier_mmr_pct).toBe(2);

    const solOverCap = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 17_356_064.026,
        leverage: 25,
      },
      solSnap,
    );
    expect(solOverCap.position.market_limits.requested_base_lots).toBe(
      32_164_685,
    );
    expect(solOverCap.position.market_limits.exceeds_market_oi_cap).toBe(true);

    // 3. RAY (d = 1): leverage at max (5x) vs above max (20x, un-clamped) + exact cap
    const raySnap = makeM1CSnapshot({
      symbol: "RAY",
      markPrice: 1.0705,
      baseLotsDecimals: 1,
      openInterestCapBaseLots: 5_291_000,
      openInterestCapStatus: "VALID",
      leverageTiers: [{ max_leverage: 5, max_size_base_lots: 5_291_000 }],
    });
    const rayAtMaxLev = evaluatePerpsExitResilience(
      { symbol: "RAY", side: "long", notional_usd: 566_401.55, leverage: 5 },
      raySnap,
    );
    expect(rayAtMaxLev.position.market_limits.requested_base_lots).toBe(
      5_291_000,
    );
    expect(rayAtMaxLev.position.market_limits.exceeds_market_oi_cap).toBe(false);
    expect(rayAtMaxLev.position.market_limits.leverage_exceeds_market_max).toBe(
      false,
    );

    const rayOverMaxLev = evaluatePerpsExitResilience(
      { symbol: "RAY", side: "long", notional_usd: 100_000, leverage: 20 },
      raySnap,
    );
    expect(rayOverMaxLev.position.market_limits.leverage_exceeds_market_max).toBe(
      true,
    );
    expect(rayOverMaxLev.position.implied_leverage).toBe(20); // never clamped to 5x
    expect(
      rayOverMaxLev.resilience_assessment.main_risks.some((r) =>
        r.includes("Requested leverage exceeds active tier maximum"),
      ),
    ).toBe(true);

    // 4. kBONK (d = -2): negative decimals exact cap & +1 base unit
    const bonkSnap = makeM1CSnapshot({
      symbol: "kBONK",
      markPrice: 0.001804,
      baseLotsDecimals: -2,
      openInterestCapBaseLots: 14_349_261,
      openInterestCapStatus: "VALID",
      leverageTiers: [{ max_leverage: 10, max_size_base_lots: 14_349_261 }],
    });
    const bonkAtCap = evaluatePerpsExitResilience(
      {
        symbol: "kBONK",
        side: "long",
        notional_usd: 2_588_606.6844,
        leverage: 5,
      },
      bonkSnap,
    );
    expect(bonkAtCap.position.market_limits.requested_base_lots).toBe(
      14_349_261,
    );
    expect(bonkAtCap.position.market_limits.requested_base_units_from_lots).toBe(
      1_434_926_100,
    );
    expect(bonkAtCap.position.market_limits.exceeds_market_oi_cap).toBe(false);
    expect(bonkAtCap.position.market_limits.position_pct_of_market_oi_cap).toBe(
      100,
    );

    const bonkPlusOneUnit = evaluatePerpsExitResilience(
      {
        symbol: "kBONK",
        side: "long",
        notional_usd: 2_588_606.686204,
        leverage: 5,
      },
      bonkSnap,
    );
    expect(bonkPlusOneUnit.position.market_limits.requested_base_lots).toBe(
      14_349_262,
    );
    expect(bonkPlusOneUnit.position.market_limits.exceeds_market_oi_cap).toBe(
      true,
    );
  });

  it("handles unsorted multi-tier lookup, whole-position MMR propagation across baseline & stress, and above-all-tiers without OI-cap breach", () => {
    // Unsorted tiers: 1,000 @ 25x (2% MMR), 5,000 @ 10x (5% MMR), 10,000 @ 5x (10% MMR); OI cap = 20,000
    const multiSnap = makeM1CSnapshot({
      symbol: "SYNTH",
      markPrice: 100,
      baseLotsDecimals: 0,
      openInterestCapBaseLots: 20_000,
      openInterestCapStatus: "VALID",
      maxLeverage: 25,
      maintenanceBps: 5000,
      leverageTiers: [
        { max_leverage: 5, max_size_base_lots: 10_000 },
        { max_leverage: 25, max_size_base_lots: 1_000 },
        { max_leverage: 10, max_size_base_lots: 5_000 },
      ],
    });

    // 2,500 lots ($250k) -> selects 10x tier (5% MMR) across whole position at t=0 and all stress scenarios
    const midTier = evaluatePerpsExitResilience(
      { symbol: "SYNTH", side: "long", notional_usd: 250_000, leverage: 15 },
      multiSnap,
    );
    expect(midTier.position.market_limits.tier_selection_status).toBe(
      "MATCHED_TIER",
    );
    expect(midTier.position.market_limits.active_tier_index).toBe(1);
    expect(midTier.position.market_limits.active_tier_max_leverage).toBe(10);
    expect(midTier.position.market_limits.active_tier_mmr_pct).toBe(5);
    expect(midTier.position.market_limits.leverage_exceeds_market_max).toBe(
      true,
    );
    expect(midTier.position.implied_leverage).toBe(15); // un-clamped
    // Baseline MM = $250,000 * 5% = $12,500 (NOT Tier-0 2% = $5,000!)
    expect(
      midTier.position.baseline_illustrative_mm
        .estimated_maintenance_margin_usd,
    ).toBe(12_500);
    // -5% stress notional = $237,500 * 5% = $11,875 (NOT 2% = $4,750!)
    expect(
      midTier.stress_scenarios[0]!.illustrative_maintenance_margin
        .estimated_maintenance_margin_usd,
    ).toBe(11_875);
    // -12% stress notional = $220,000 * 5% = $11,000
    expect(
      midTier.stress_scenarios[1]!.illustrative_maintenance_margin
        .estimated_maintenance_margin_usd,
    ).toBe(11_000);
    // -20% stress notional = $200,000 * 5% = $10,000
    expect(
      midTier.stress_scenarios[2]!.illustrative_maintenance_margin
        .estimated_maintenance_margin_usd,
    ).toBe(10_000);

    // Explicit collateral yielding 10.001x (> 10x active tier max) -> leverage_exceeds_market_max = true
    const expOverLev = evaluatePerpsExitResilience(
      {
        symbol: "SYNTH",
        side: "long",
        notional_usd: 250_000,
        collateral_usd: 24_997.5,
      },
      multiSnap,
    );
    expect(expOverLev.position.market_limits.active_tier_max_leverage).toBe(10);
    expect(expOverLev.position.market_limits.leverage_exceeds_market_max).toBe(
      true,
    );

    // Explicit collateral with overflowed implied leverage -> leverage_exceeds_market_max = null
    const expOverflowLev = evaluatePerpsExitResilience(
      {
        symbol: "SYNTH",
        side: "long",
        notional_usd: 250_000,
        collateral_usd: 1e-305,
      },
      multiSnap,
    );
    expect(expOverflowLev.position.implied_leverage).toBeNull();
    expect(
      expOverflowLev.position.market_limits.leverage_exceeds_market_max,
    ).toBeNull();

    // 12,000 lots ($1.2M): BELOW OI cap (20,000) but ABOVE every published tier boundary (10,000)
    // Must NOT inherit final tier 5x or fall back to Tier-0 25x!
    const aboveTiersUnderOi = evaluatePerpsExitResilience(
      { symbol: "SYNTH", side: "long", notional_usd: 1_200_000, leverage: 5 },
      multiSnap,
    );
    expect(aboveTiersUnderOi.position.market_limits.exceeds_market_oi_cap).toBe(
      false,
    );
    expect(
      aboveTiersUnderOi.position.market_limits.position_pct_of_market_oi_cap,
    ).toBe(60);
    expect(aboveTiersUnderOi.position.market_limits.tier_selection_status).toBe(
      "ABOVE_ALL_PUBLISHED_TIERS",
    );
    expect(
      aboveTiersUnderOi.position.market_limits.exceeds_all_leverage_tiers,
    ).toBe(true);
    expect(
      aboveTiersUnderOi.position.market_limits.active_tier_index,
    ).toBeNull();
    expect(
      aboveTiersUnderOi.position.market_limits.active_tier_max_leverage,
    ).toBeNull();
    expect(
      aboveTiersUnderOi.position.market_limits.active_tier_mmr_pct,
    ).toBeNull();
    expect(
      aboveTiersUnderOi.position.market_limits.leverage_exceeds_market_max,
    ).toBeNull();
    expect(
      aboveTiersUnderOi.position.market_limits
        .highest_published_tier_max_size_base_lots,
    ).toBe(10_000);
    expect(
      aboveTiersUnderOi.position.market_limits
        .highest_published_tier_max_leverage,
    ).toBe(5);
    expect(aboveTiersUnderOi.position.baseline_illustrative_mm.status).toBe(
      "UNAVAILABLE",
    );
    expect(
      aboveTiersUnderOi.position.baseline_illustrative_mm
        .estimated_maintenance_margin_usd,
    ).toBeNull();
    for (const s of aboveTiersUnderOi.stress_scenarios) {
      expect(s.illustrative_maintenance_margin.status).toBe("UNAVAILABLE");
      expect(
        s.illustrative_maintenance_margin.estimated_maintenance_margin_usd,
      ).toBeNull();
    }
    expect(
      aboveTiersUnderOi.resilience_assessment.main_risks.some((r) =>
        r.includes("Exceeds all published leverage-tier boundaries"),
      ),
    ).toBe(true);
  });

  it("fails closed on empty, invalid, conflicting-duplicate, zero-size tiers and missing/invalid decimals or OI caps", () => {
    // 1. Empty leverage_tiers [] -> UNAVAILABLE_MISSING_METADATA (never falls back to Tier-0 max_leverage)
    const emptyTiers = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_000, leverage: 5 },
      makeM1CSnapshot({
        symbol: "SOL",
        markPrice: 100,
        baseLotsDecimals: 2,
        openInterestCapBaseLots: 1_000_000,
        openInterestCapStatus: "VALID",
        leverageTiers: [],
      }),
    );
    expect(emptyTiers.position.market_limits.tier_selection_status).toBe(
      "UNAVAILABLE_MISSING_METADATA",
    );
    expect(emptyTiers.position.market_limits.active_tier_max_leverage).toBeNull();
    expect(emptyTiers.position.market_limits.active_tier_mmr_pct).toBeNull();
    expect(emptyTiers.position.baseline_illustrative_mm.status).toBe(
      "UNAVAILABLE",
    );
    // OI cap remains independently evaluated
    expect(emptyTiers.position.market_limits.exceeds_market_oi_cap).toBe(false);

    // 2. Partially invalid or all-invalid tier array -> UNAVAILABLE_INVALID_METADATA, zero NaN/Infinity in JSON
    const badTiers = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_000, leverage: 5 },
      makeM1CSnapshot({
        symbol: "SOL",
        markPrice: 100,
        baseLotsDecimals: 2,
        leverageTiers: [
          { max_leverage: 10, max_size_base_lots: 100_000 },
          { max_leverage: Number.NaN, max_size_base_lots: 500_000 },
        ],
      }),
    );
    expect(badTiers.position.market_limits.tier_selection_status).toBe(
      "UNAVAILABLE_INVALID_METADATA",
    );
    expect(badTiers.position.market_limits.active_tier_mmr_pct).toBeNull();
    expect(badTiers.position.baseline_illustrative_mm.status).toBe("UNAVAILABLE");
    expect(JSON.stringify(badTiers)).not.toContain("NaN");
    expect(JSON.stringify(badTiers)).not.toContain("Infinity");

    // 3. Duplicate max_size_base_lots: identical deduplicates; conflicting fails closed
    const identicalDup = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_000, leverage: 5 },
      makeM1CSnapshot({
        symbol: "SOL",
        markPrice: 100,
        baseLotsDecimals: 0,
        leverageTiers: [
          { max_leverage: 10, max_size_base_lots: 1_000 },
          { max_leverage: 10, max_size_base_lots: 1_000 },
        ],
      }),
    );
    expect(identicalDup.position.market_limits.tier_selection_status).toBe(
      "MATCHED_TIER",
    );
    expect(identicalDup.position.market_limits.leverage_tiers_count).toBe(1);
    expect(identicalDup.position.market_limits.active_tier_max_leverage).toBe(10);

    const conflictingDup = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_000, leverage: 5 },
      makeM1CSnapshot({
        symbol: "SOL",
        markPrice: 100,
        baseLotsDecimals: 0,
        leverageTiers: [
          { max_leverage: 25, max_size_base_lots: 1_000 },
          { max_leverage: 10, max_size_base_lots: 1_000 },
        ],
      }),
    );
    expect(conflictingDup.position.market_limits.tier_selection_status).toBe(
      "UNAVAILABLE_INVALID_METADATA",
    );
    expect(
      conflictingDup.position.market_limits.active_tier_max_leverage,
    ).toBeNull();
    expect(conflictingDup.position.baseline_illustrative_mm.status).toBe(
      "UNAVAILABLE",
    );

    // 4. Zero-size tier: positive position NEVER matches 0-size tier
    const zeroAndNext = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100, leverage: 5 },
      makeM1CSnapshot({
        symbol: "SOL",
        markPrice: 100,
        baseLotsDecimals: 0,
        leverageTiers: [
          { max_leverage: 50, max_size_base_lots: 0 },
          { max_leverage: 10, max_size_base_lots: 1_000 },
        ],
      }),
    );
    expect(zeroAndNext.position.market_limits.tier_selection_status).toBe(
      "MATCHED_TIER",
    );
    expect(zeroAndNext.position.market_limits.active_tier_max_leverage).toBe(10);

    const soleZeroTier = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100, leverage: 5 },
      makeM1CSnapshot({
        symbol: "SOL",
        markPrice: 100,
        baseLotsDecimals: 0,
        leverageTiers: [{ max_leverage: 50, max_size_base_lots: 0 }],
      }),
    );
    expect(soleZeroTier.position.market_limits.tier_selection_status).toBe(
      "ABOVE_ALL_PUBLISHED_TIERS",
    );
    expect(
      soleZeroTier.position.market_limits.active_tier_max_leverage,
    ).toBeNull();
    expect(soleZeroTier.position.baseline_illustrative_mm.status).toBe(
      "UNAVAILABLE",
    );

    // 5. Missing/invalid baseLotsDecimals -> requested_base_lots null, tier UNAVAILABLE_MISSING_METADATA
    const missingDecimals = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_000, leverage: 5 },
      makeM1CSnapshot({
        symbol: "SOL",
        markPrice: 100,
        baseLotsDecimals: null,
        openInterestCapBaseLots: 1_000_000,
        leverageTiers: [{ max_leverage: 10, max_size_base_lots: 1_000_000 }],
      }),
    );
    expect(missingDecimals.position.market_limits.requested_base_lots).toBeNull();
    expect(
      missingDecimals.position.market_limits.exceeds_market_oi_cap,
    ).toBeNull();
    expect(missingDecimals.position.market_limits.tier_selection_status).toBe(
      "UNAVAILABLE_MISSING_METADATA",
    );
    expect(missingDecimals.position.baseline_illustrative_mm.status).toBe(
      "UNAVAILABLE",
    );

    // 6. OI-cap parser DoS length guard, zero cap, malformed strings, and unsafe integers
    expect(parseOpenInterestCapBaseLots(undefined)).toEqual({
      cap: null,
      status: "MISSING",
    });
    expect(parseOpenInterestCapBaseLots("0")).toEqual({
      cap: 0,
      status: "ZERO_CAP",
    });
    expect(parseOpenInterestCapBaseLots(0)).toEqual({
      cap: 0,
      status: "ZERO_CAP",
    });
    expect(
      parseOpenInterestCapBaseLots("9".repeat(MAX_OI_CAP_STRING_LENGTH + 1)),
    ).toEqual({ cap: null, status: "INVALID_OR_UNSAFE" });
    expect(parseOpenInterestCapBaseLots("9".repeat(500))).toEqual({
      cap: null,
      status: "INVALID_OR_UNSAFE",
    });
    expect(parseOpenInterestCapBaseLots("99999999999999999999")).toEqual({
      cap: null,
      status: "INVALID_OR_UNSAFE",
    });
    expect(parseOpenInterestCapBaseLots("-5")).toEqual({
      cap: null,
      status: "INVALID_OR_UNSAFE",
    });
    expect(parseOpenInterestCapBaseLots("12.5")).toEqual({
      cap: null,
      status: "INVALID_OR_UNSAFE",
    });
    expect(parseOpenInterestCapBaseLots("1e6")).toEqual({
      cap: null,
      status: "INVALID_OR_UNSAFE",
    });
    expect(
      parseOpenInterestCapBaseLots(Number.MAX_SAFE_INTEGER + 1),
    ).toEqual({ cap: null, status: "INVALID_OR_UNSAFE" });

    const zeroCapRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100, leverage: 5 },
      makeM1CSnapshot({
        symbol: "SOL",
        markPrice: 100,
        baseLotsDecimals: 0,
        openInterestCapBaseLots: 0,
        openInterestCapStatus: "ZERO_CAP",
        leverageTiers: [{ max_leverage: 10, max_size_base_lots: 1_000 }],
      }),
    );
    expect(zeroCapRes.position.market_limits.open_interest_cap_status).toBe(
      "ZERO_CAP",
    );
    expect(zeroCapRes.position.market_limits.exceeds_market_oi_cap).toBe(true);
    expect(
      zeroCapRes.position.market_limits.position_pct_of_market_oi_cap,
    ).toBeNull();
    expect(
      zeroCapRes.resilience_assessment.main_risks.some((r) =>
        r.includes("Market-wide OI cap is zero"),
      ),
    ).toBe(true);
  });

  it("propagates base_lots_decimals, open_interest_cap_base_lots, and leverage_tiers through PhoenixPerpsClient and SQLite v3", async () => {
    const customMarkets = [
      {
        ...MOCK_MARKETS_PAYLOAD[0]!,
        symbol: "SOL",
        baseLotsDecimals: 2,
        openInterestCapBaseLots: "32164684",
        leverageTiers: [
          { maxLeverage: 25, maxSizeBaseLots: 32164684 },
          { maxLeverage: 1, maxSizeBaseLots: 32164685 },
        ],
      },
      {
        ...MOCK_MARKETS_PAYLOAD[1]!,
        symbol: "JUP",
        baseLotsDecimals: -2,
        openInterestCapBaseLots: "9".repeat(50), // oversized invalid OI cap string
        leverageTiers: [{ maxLeverage: 10, maxSizeBaseLots: 50000000 }],
      },
    ];

    const client = new PhoenixPerpsClient({
      nowMs: () => 1_796_000_000_000,
      transport: async (url) => {
        if (url.pathname === "/v1/view/exchange/markets") {
          return { status: 200, bodyText: JSON.stringify(customMarkets) };
        }
        if (url.pathname === "/v1/view/orderbook/JUP") {
          return {
            status: 200,
            bodyText: JSON.stringify({
              slot: 478289900,
              symbol: "JUP",
              bids: [[0.179, 1_000_000]],
              asks: [[0.181, 1_000_000]],
            }),
          };
        }
        if (url.pathname === "/v1/market/JUP/mark-price") {
          return {
            status: 200,
            bodyText: JSON.stringify({
              slot: 478289901,
              symbol: "JUP",
              markPrice: { price: 0.18, slot: 478289901 },
            }),
          };
        }
        if (url.pathname === "/v1/funding/JUP/rates") {
          return {
            status: 200,
            bodyText: JSON.stringify({ symbol: "JUP", rates: [] }),
          };
        }
        return createMockTransport()(url, 5_000);
      },
    });

    const solSnap = await client.getMarketSnapshot("SOL");
    expect(solSnap.risk_parameters.base_lots_decimals).toBe(2);
    expect(solSnap.risk_parameters.open_interest_cap_base_lots).toBe(32_164_684);
    expect(solSnap.risk_parameters.open_interest_cap_status).toBe("VALID");
    expect(solSnap.risk_parameters.leverage_tiers).toEqual([
      { max_leverage: 25, max_size_base_lots: 32_164_684 },
      { max_leverage: 1, max_size_base_lots: 32_164_685 },
    ]);

    const jupSnap = await client.getMarketSnapshot("JUP");
    expect(jupSnap.risk_parameters.base_lots_decimals).toBe(-2);
    expect(jupSnap.risk_parameters.open_interest_cap_base_lots).toBeNull();
    expect(jupSnap.risk_parameters.open_interest_cap_status).toBe(
      "INVALID_OR_UNSAFE",
    );
    expect(jupSnap.data_freshness.upstream_warning).toContain(
      "openInterestCapBaseLots",
    );

    // SQLite v3 round-trip preserves market_limits without schema migration
    const tmpDir = mkdtempSync(join(tmpdir(), "exitiq-m1c-sqlite-"));
    const dbPath = join(tmpDir, "m1c.sqlite");
    const repo = new MvpAssessmentRepository(dbPath);
    try {
      expect(repo.getSchemaVersion()).toBe(3);
      const assessment = evaluatePerpsExitResilience(
        { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
        solSnap,
      );
      const saved = repo.savePerpsAssessment(assessment);
      const loaded = repo.getPerpsAssessmentById(saved.saved_id);
      expect(loaded).not.toBeNull();
      expect(loaded!.assessment.position.market_limits.requested_base_lots).toBe(
        100_000,
      );
      expect(
        loaded!.assessment.position.market_limits.tier_selection_status,
      ).toBe("MATCHED_TIER");
      expect(
        loaded!.assessment.position.market_limits.active_tier_max_leverage,
      ).toBe(25);
      expect(loaded!.assessment.position.market_limits.exceeds_market_oi_cap).toBe(
        false,
      );
    } finally {
      repo.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Milestone M2-A: Parallel Phoenix fetches, cross-slot skew, ephemeral exact-slot save & defensive SQLite reads", () => {
  it("R-1: executes orderbook, mark-price, and funding fetches concurrently via Promise.all and isolates funding HTTP 503", async () => {
    let inFlight = 0;
    let maxConcurrent = 0;
    const startedPaths: string[] = [];
    const gates: Array<() => void> = [];

    const transport: PhoenixTransport = async (url) => {
      const p = url.pathname;
      if (p === "/v1/view/exchange/markets") {
        return { status: 200, bodyText: JSON.stringify(MOCK_MARKETS_PAYLOAD) };
      }

      startedPaths.push(p);
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);

      // Hold all 5 per-symbol requests until all 5 have started concurrently
      await new Promise<void>((resolveGate) => {
        gates.push(resolveGate);
        if (gates.length === 5) {
          for (const release of gates) release();
        }
      });

      inFlight -= 1;
      if (p === "/v1/view/orderbook/SOL") {
        return { status: 200, bodyText: JSON.stringify(MOCK_SOL_ORDERBOOK) };
      }
      if (p === "/v1/market/SOL/mark-price") {
        return { status: 200, bodyText: JSON.stringify(MOCK_SOL_MARK) };
      }
      if (p === "/v1/funding/SOL/rates") {
        return { status: 503, bodyText: JSON.stringify({ error: "funding down" }) };
      }
      return { status: 404, bodyText: JSON.stringify({ error: "not found" }) };
    };

    const client = new PhoenixPerpsClient({ transport, maxRetries: 0 });
    const snap = await client.getMarketSnapshot("SOL");

    expect(maxConcurrent).toBe(5);
    expect(startedPaths).toEqual(
      expect.arrayContaining([
        "/v1/view/orderbook/SOL",
        "/v1/market/SOL/mark-price",
        "/v1/funding/SOL/rates",
        "/v1/market/SOL/stats/latest",
        "/v1/trades/SOL/fills",
      ]),
    );
    expect(snap.symbol).toBe("SOL");
    expect(snap.funding.available).toBe(false);
    expect(snap.funding.warning).toContain("HTTP 503");
    expect(snap.data_freshness.freshness_status).toBe("live");
  });

  it("R-1: enforces 25 vs 26 slot-skew threshold, mixed live/stale freshness, invalid slots, and CRITICAL_RISK precedence", async () => {
    expect(SLOT_SKEW_WARNING_THRESHOLD).toBe(25);

    const buildClientForSlots = (obSlot: number, mpSlot: number) =>
      new PhoenixPerpsClient({
        maxRetries: 0,
        transport: async (url) => {
          const p = url.pathname;
          if (p === "/v1/view/exchange/markets") {
            return { status: 200, bodyText: JSON.stringify(MOCK_MARKETS_PAYLOAD) };
          }
          if (p === "/v1/view/orderbook/SOL") {
            return {
              status: 200,
              bodyText: JSON.stringify({ ...MOCK_SOL_ORDERBOOK, slot: obSlot }),
            };
          }
          if (p === "/v1/market/SOL/mark-price") {
            return {
              status: 200,
              bodyText: JSON.stringify({
                ...MOCK_SOL_MARK,
                slot: mpSlot,
                markPrice: { ...MOCK_SOL_MARK.markPrice, slot: mpSlot },
              }),
            };
          }
          if (p === "/v1/funding/SOL/rates") {
            return { status: 200, bodyText: JSON.stringify(MOCK_SOL_FUNDING) };
          }
          return { status: 404, bodyText: "{}" };
        },
      });

    // 1. Exactly 25 slots -> no skew warning, FAVORABLE freshness
    const snap25 = await buildClientForSlots(500_000, 500_025).getMarketSnapshot("SOL");
    expect(snap25.data_freshness.slot_skew).toBe(25);
    expect(snap25.data_freshness.mixed_feed_freshness).toBe(false);
    expect(snap25.data_freshness.slot_skew_warning).toBeNull();
    const res25 = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      snap25,
    );
    expect(
      res25.resilience_assessment.dimensions.find((d) => d.key === "data_freshness")
        ?.status,
    ).toBe("FAVORABLE");
    expect(res25.data_freshness.slot_skew).toBe(25);
    expect(res25.data_freshness.slot_skew_warning).toBeNull();

    // 2. 26 slots -> explicit skew warning referencing both slots + skew + freshness state, ELEVATED_RISK, main_risks
    const snap26 = await buildClientForSlots(500_000, 500_026).getMarketSnapshot("SOL");
    expect(snap26.data_freshness.slot_skew).toBe(26);
    expect(snap26.data_freshness.mixed_feed_freshness).toBe(false);
    expect(snap26.data_freshness.slot_skew_warning).toContain("#500000");
    expect(snap26.data_freshness.slot_skew_warning).toContain("#500026");
    expect(snap26.data_freshness.slot_skew_warning).toContain("26 slots");
    expect(snap26.data_freshness.upstream_warning).toContain(
      snap26.data_freshness.slot_skew_warning!,
    );
    const res26 = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      snap26,
    );
    expect(
      res26.resilience_assessment.dimensions.find((d) => d.key === "data_freshness")
        ?.status,
    ).toBe("ELEVATED_RISK");
    expect(res26.resilience_assessment.main_risks).toContain(
      snap26.data_freshness.slot_skew_warning,
    );
    // Deduplication check: warning appears once in upstream_warning
    expect(
      res26.data_freshness.upstream_warning!.split(
        snap26.data_freshness.slot_skew_warning!,
      ).length - 1,
    ).toBe(1);

    // 3. Mixed live/stale feeds (orderbook live, mark-price stale) even with skew = 2 (<= 25)
    let now = 1_750_000_000_000;
    let failMarkPrice = false;
    const mixedClient = new PhoenixPerpsClient({
      nowMs: () => now,
      bookTtlMs: 5_000,
      maxRetries: 0,
      transport: async (url) => {
        const p = url.pathname;
        if (p === "/v1/view/exchange/markets") {
          return { status: 200, bodyText: JSON.stringify(MOCK_MARKETS_PAYLOAD) };
        }
        if (p === "/v1/view/orderbook/SOL") {
          return {
            status: 200,
            bodyText: JSON.stringify({
              ...MOCK_SOL_ORDERBOOK,
              slot: failMarkPrice ? 500_002 : 500_000,
            }),
          };
        }
        if (p === "/v1/market/SOL/mark-price") {
          if (failMarkPrice) {
            return { status: 503, bodyText: JSON.stringify({ error: "mark outage" }) };
          }
          return {
            status: 200,
            bodyText: JSON.stringify({
              ...MOCK_SOL_MARK,
              slot: 500_000,
              markPrice: { ...MOCK_SOL_MARK.markPrice, slot: 500_000 },
            }),
          };
        }
        if (p === "/v1/funding/SOL/rates") {
          return { status: 200, bodyText: JSON.stringify(MOCK_SOL_FUNDING) };
        }
        return { status: 404, bodyText: "{}" };
      },
    });
    await mixedClient.getMarketSnapshot("SOL");
    now += 6_000; // Expire book/mark cache TTL
    failMarkPrice = true;
    const mixedSnap = await mixedClient.getMarketSnapshot("SOL");
    expect(mixedSnap.data_freshness.slot_skew).toBe(2);
    expect(mixedSnap.data_freshness.mixed_feed_freshness).toBe(true);
    expect(mixedSnap.data_freshness.slot_skew_warning).toContain("#500002");
    expect(mixedSnap.data_freshness.slot_skew_warning).toContain("#500000");
    expect(mixedSnap.data_freshness.slot_skew_warning).toContain("mixed live/stale");
    const mixedRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      mixedSnap,
    );
    expect(
      mixedRes.resilience_assessment.dimensions.find((d) => d.key === "data_freshness")
        ?.status,
    ).toBe("ELEVATED_RISK");
    expect(
      mixedRes.resilience_assessment.main_risks.some((r) =>
        r.includes("mixed live/stale"),
      ),
    ).toBe(true);

    // 4. Invalid slot variants (NaN, Infinity, -Infinity, negative, fractional, unsafe int, missing)
    const invalidSlotVariants: Array<{ label: string; value: unknown }> = [
      { label: "NaN", value: Number.NaN },
      { label: "Infinity", value: Number.POSITIVE_INFINITY },
      { label: "-Infinity", value: Number.NEGATIVE_INFINITY },
      { label: "negative", value: -1 },
      { label: "fractional", value: 500_000.5 },
      { label: "unsafe integer", value: Number.MAX_SAFE_INTEGER + 2 },
      { label: "missing/undefined", value: undefined },
    ];

    for (const variant of invalidSlotVariants) {
      const badDiag = computeSlotSkewDiagnostics({
        orderbookSlot: variant.value,
        markPriceSlot: 500_000,
      });
      expect(badDiag.slot_skew, `diag ${variant.label}`).toBeNull();
      expect(badDiag.slot_skew_warning, `warn ${variant.label}`).toContain(
        "unavailable",
      );

      const invalidObSnap = {
        ...snap25,
        orderbook_slot: variant.value as number,
        data_freshness: {
          ...snap25.data_freshness,
          slot_skew: variant.value as number,
          slot_skew_warning: null,
        },
      } as PerpsMarketSnapshot;
      const invalidObRes = evaluatePerpsExitResilience(
        { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
        invalidObSnap,
      );
      expect(
        invalidObRes.market_context.orderbook_slot,
        `orderbook_slot ${variant.label}`,
      ).toBeNull();
      expect(invalidObRes.market_context.mark_price_slot).toBe(500_025);
      expect(invalidObRes.data_freshness.slot_skew).toBeNull();
      expect(invalidObRes.data_freshness.slot_skew_warning).toContain(
        "unavailable",
      );
      const dfDim = invalidObRes.resilience_assessment.dimensions.find(
        (d) => d.key === "data_freshness",
      );
      expect(dfDim?.status).toBe("ELEVATED_RISK");
      expect(dfDim?.headline_value).toContain("Slot unavailable/invalid");
      for (const badToken of [
        "Slot NaN",
        "Slot Infinity",
        "Slot -Infinity",
        "Slot -1",
        "Slot undefined",
        "slot NaN",
        "slot Infinity",
        "slot -1",
        "slot undefined",
      ]) {
        expect(dfDim?.headline_value).not.toContain(badToken);
        expect(
          invalidObRes.resilience_assessment.plain_language_summary,
        ).not.toContain(badToken);
      }
      expect(
        invalidObRes.resilience_assessment.plain_language_summary,
      ).toContain("slot unavailable/invalid");

      // Also verify invalid mark_price_slot sanitizes to null while preserving valid orderbook_slot
      const invalidMpSnap = {
        ...snap25,
        mark_price_slot: variant.value as number,
        data_freshness: {
          ...snap25.data_freshness,
          slot_skew: null,
          slot_skew_warning: null,
        },
      } as PerpsMarketSnapshot;
      const invalidMpRes = evaluatePerpsExitResilience(
        { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
        invalidMpSnap,
      );
      expect(invalidMpRes.market_context.orderbook_slot).toBe(500_000);
      expect(
        invalidMpRes.market_context.mark_price_slot,
        `mark_price_slot ${variant.label}`,
      ).toBeNull();
      expect(invalidMpRes.data_freshness.slot_skew).toBeNull();
      expect(
        invalidMpRes.resilience_assessment.dimensions.find(
          (d) => d.key === "data_freshness",
        )?.status,
      ).toBe("ELEVATED_RISK");
    }

    // 5. Sanitization overflow CRITICAL_RISK precedence is preserved when slot_skew = 100
    const overflowSkewSnap: PerpsMarketSnapshot = {
      ...snap26,
      orderbook_slot: 500_000,
      mark_price_slot: 500_100,
      bids: [
        [60.0, 1e308],
        [60.0, 1e308],
        [59.5, 5_000],
      ],
      data_freshness: {
        ...snap26.data_freshness,
        slot_skew: 100,
        slot_skew_warning: null,
      },
    };
    const overflowSkewRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      overflowSkewSnap,
    );
    expect(
      overflowSkewRes.resilience_assessment.dimensions.find(
        (d) => d.key === "data_freshness",
      )?.status,
    ).toBe("CRITICAL_RISK");
    expect(overflowSkewRes.data_freshness.slot_skew).toBe(100);
    expect(overflowSkewRes.data_freshness.slot_skew_warning).toContain("100 slots");
  });

  it("F-1: saves exact server-computed assessment via POST /api/perps/assessments/:id/save with zero Phoenix re-fetches", async () => {
    let phase = 1;
    let upstreamCalls = 0;
    const dynamicTransport: PhoenixTransport = async (url) => {
      upstreamCalls += 1;
      const p = url.pathname;
      if (p === "/v1/view/exchange/markets") {
        return { status: 200, bodyText: JSON.stringify(MOCK_MARKETS_PAYLOAD) };
      }
      if (p === "/v1/view/orderbook/SOL") {
        return {
          status: 200,
          bodyText: JSON.stringify(
            phase === 1
              ? {
                  slot: 510_000,
                  symbol: "SOL",
                  bids: [
                    [100.0, 2000],
                    [99.5, 5000],
                  ],
                  asks: [
                    [100.2, 2000],
                    [100.8, 5000],
                  ],
                }
              : {
                  slot: 599_999,
                  symbol: "SOL",
                  bids: [[40.0, 100]],
                  asks: [[40.5, 100]],
                },
          ),
        };
      }
      if (p === "/v1/market/SOL/mark-price") {
        return {
          status: 200,
          bodyText: JSON.stringify(
            phase === 1
              ? { slot: 510_001, symbol: "SOL", markPrice: { price: 100, slot: 510_001 } }
              : { slot: 599_999, symbol: "SOL", markPrice: { price: 40.25, slot: 599_999 } },
          ),
        };
      }
      if (p === "/v1/funding/SOL/rates") {
        return {
          status: 200,
          bodyText: JSON.stringify(
            phase === 1
              ? {
                  marketId: 1,
                  symbol: "SOL",
                  rates: [{ timestamp: 1796670000, fundingRatePercentage: "0.0025" }],
                }
              : {
                  marketId: 1,
                  symbol: "SOL",
                  rates: [{ timestamp: 1796673600, fundingRatePercentage: "-0.0900" }],
                },
          ),
        };
      }
      return { status: 404, bodyText: "{}" };
    };

    const client = new PhoenixPerpsClient({
      transport: dynamicTransport,
      bookTtlMs: 0,
      fundingTtlMs: 0,
      marketsTtlMs: 60_000,
    });
    const bundle = createMvpServer({
      dbPath: ":memory:",
      phoenixClient: client,
    });
    await new Promise<void>((r) => bundle.server.listen(0, "127.0.0.1", () => r()));
    const addr = bundle.server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // 1. Run explicit-collateral assessment on slot #510000
      const assessResp = await fetch(`${baseUrl}/api/perps/assessments`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: baseUrl,
        },
        body: JSON.stringify({
          symbol: "SOL",
          side: "long",
          notional_usd: 100_000,
          entry_price: 120,
          collateral_usd: 20_000,
        }),
      });
      expect(assessResp.status).toBe(200);
      const assessEnvelope = (await assessResp.json()) as Record<string, unknown>;
      const assessmentId = String(assessEnvelope.assessment_id ?? "");
      expect(assessmentId).toMatch(/^[0-9a-f-]{36}$/i);
      const { assessment_id: _omitted, ...originalAssessment } = assessEnvelope;

      // 2. Advance mocked upstream to completely different slot, mark price, book, and funding
      phase = 2;
      const callsBeforeSave = upstreamCalls;

      // 3. Save by server-issued assessment_id with empty {} body
      const saveResp = await fetch(
        `${baseUrl}/api/perps/assessments/${assessmentId}/save`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: baseUrl,
          },
          body: JSON.stringify({}),
        },
      );
      expect(saveResp.status).toBe(201);
      // Zero upstream Phoenix fetches during save!
      expect(upstreamCalls).toBe(callsBeforeSave);

      const saveJson = (await saveResp.json()) as {
        schema_version: string;
        assessment_id: string;
        saved_snapshot: {
          saved_id: string;
          saved_at_utc: string;
          storage_mode: string;
        };
      };
      expect(saveJson.schema_version).toBe(PERPS_ASSESSMENT_SCHEMA_VERSION);
      expect(saveJson.assessment_id).toBe(assessmentId);
      expect(saveJson.saved_snapshot.storage_mode).toBe("LOCAL_SQLITE_SNAPSHOTS");
      expect(saveJson.saved_snapshot.saved_id).toMatch(/^[0-9a-f-]{36}$/i);

      // 4. Reload from SQLite and verify ENTIRE persisted assessment equals original server-computed object
      const getResp = await fetch(
        `${baseUrl}/api/perps/assessments/${saveJson.saved_snapshot.saved_id}`,
      );
      expect(getResp.status).toBe(200);
      const loaded = (await getResp.json()) as {
        assessment: Record<string, unknown>;
      };
      expect(loaded.assessment).toEqual(originalAssessment);

      // Explicit field-level verification of key M1-B / M2-A invariants
      const mc = loaded.assessment.market_context as Record<string, unknown>;
      const pos = loaded.assessment.position as Record<string, unknown>;
      const est = loaded.assessment.exit_execution_estimate as Record<string, unknown>;
      expect(mc.orderbook_slot).toBe(510_000);
      expect(mc.mark_price).toBe(100);
      expect(
        (mc.funding as Record<string, unknown>).latest_rate_pct_per_interval,
      ).toBe("0.0025");
      expect(pos.collateral_input_mode).toBe("explicit_collateral");
      expect(pos.collateral_usd).toBe(20_000);
      expect(pos.current_estimated_equity_usd).toBe(0);
      expect(est.coverage_pct).toBe(100);
    } finally {
      await bundle.close();
    }
  });

  it("F-1: enforces cache bounds (100 FIFO, 10m TTL), security checks (400/403/404/409/415/422), and legacy ?save=1/true compatibility", async () => {
    expect(MAX_EPHEMERAL_PERPS_ASSESSMENTS).toBe(100);
    expect(EPHEMERAL_PERPS_ASSESSMENT_TTL_MS).toBe(10 * 60 * 1000);

    let clockMs = 1_750_000_000_000;
    const client = new PhoenixPerpsClient({ transport: createMockTransport() });
    const bundle = createMvpServer({
      dbPath: ":memory:",
      phoenixClient: client,
      nowMs: () => clockMs,
      rateLimit: {
        writeRule: { windowMs: 60_000, perIpMax: 500, globalMax: 1000 },
        readRule: { windowMs: 60_000, perIpMax: 500, globalMax: 1000 },
      },
    });
    await new Promise<void>((r) => bundle.server.listen(0, "127.0.0.1", () => r()));
    const addr = bundle.server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const createAssess = async (query = "") => {
        const resp = await fetch(`${baseUrl}/api/perps/assessments${query}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: baseUrl },
          body: JSON.stringify({
            symbol: "SOL",
            side: "long",
            notional_usd: 100_000,
            leverage: 5,
          }),
        });
        return { resp, json: (await resp.json()) as Record<string, unknown> };
      };

      const { resp: initResp, json: initJson } = await createAssess();
      expect(initResp.status).toBe(200);
      const validId = String(initJson.assessment_id);

      // 1. Forged non-empty body -> 400
      const forgedResp = await fetch(
        `${baseUrl}/api/perps/assessments/${validId}/save`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: baseUrl },
          body: JSON.stringify({ orderbook_slot: 1, vwap_close_price: 999 }),
        },
      );
      expect(forgedResp.status).toBe(400);

      // 2. Invalid UUID and non-v4 UUID -> 400
      const badUuidResp = await fetch(
        `${baseUrl}/api/perps/assessments/not-a-valid-uuid/save`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: baseUrl },
          body: JSON.stringify({}),
        },
      );
      expect(badUuidResp.status).toBe(400);

      const nonV4UuidResp = await fetch(
        `${baseUrl}/api/perps/assessments/11111111-1111-1111-1111-111111111111/save`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: baseUrl },
          body: JSON.stringify({}),
        },
      );
      expect(nonV4UuidResp.status).toBe(400);

      // 3. Unknown valid UUID v4 -> 404
      const unknownResp = await fetch(
        `${baseUrl}/api/perps/assessments/11111111-1111-4111-8111-111111111111/save`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: baseUrl },
          body: JSON.stringify({}),
        },
      );
      expect(unknownResp.status).toBe(404);

      // 4. Cross-origin -> 403
      const csrfResp = await fetch(
        `${baseUrl}/api/perps/assessments/${validId}/save`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: "https://evil.example",
          },
          body: JSON.stringify({}),
        },
      );
      expect(csrfResp.status).toBe(403);

      // 5. Non-JSON Content-Type -> 415
      const nonJsonResp = await fetch(
        `${baseUrl}/api/perps/assessments/${validId}/save`,
        {
          method: "POST",
          headers: { "Content-Type": "text/plain", Origin: baseUrl },
          body: "{}",
        },
      );
      expect(nonJsonResp.status).toBe(415);

      // 5b. Oversized body (> 64 KiB) -> 413
      const oversizedResp = await fetch(
        `${baseUrl}/api/perps/assessments/${validId}/save`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: baseUrl },
          body: JSON.stringify({ pad: "x".repeat(70_000) }),
        },
      );
      expect(oversizedResp.status).toBe(413);

      // 6. Exact TTL boundary: TTL - 1 ms still succeeds (201), +1 ms expires (404)
      clockMs += EPHEMERAL_PERPS_ASSESSMENT_TTL_MS - 1;
      const beforeExpiryResp = await fetch(
        `${baseUrl}/api/perps/assessments/${validId}/save`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: baseUrl },
          body: JSON.stringify({}),
        },
      );
      expect(beforeExpiryResp.status).toBe(201);

      clockMs += 1; // Exact TTL expiration boundary
      const expiredResp = await fetch(
        `${baseUrl}/api/perps/assessments/${validId}/save`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: baseUrl },
          body: JSON.stringify({}),
        },
      );
      expect(expiredResp.status).toBe(404);

      // 7. FIFO eviction beyond 100 entries: oldest evicted (404), second-oldest & newest remain saveable (201)
      const ids: string[] = [];
      for (let i = 0; i < MAX_EPHEMERAL_PERPS_ASSESSMENTS + 1; i++) {
        const { resp, json } = await createAssess();
        expect(resp.status).toBe(200);
        ids.push(String(json.assessment_id));
      }
      const evictedResp = await fetch(
        `${baseUrl}/api/perps/assessments/${ids[0]}/save`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: baseUrl },
          body: JSON.stringify({}),
        },
      );
      expect(evictedResp.status).toBe(404);

      const secondOldestResp = await fetch(
        `${baseUrl}/api/perps/assessments/${ids[1]}/save`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: baseUrl },
          body: JSON.stringify({}),
        },
      );
      expect(secondOldestResp.status).toBe(201);

      const newestResp = await fetch(
        `${baseUrl}/api/perps/assessments/${ids[ids.length - 1]}/save`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: baseUrl },
          body: JSON.stringify({}),
        },
      );
      expect(newestResp.status).toBe(201);

      // 8. Legacy ?save=1 and ?save=true remain backward-compatible (HTTP 200)
      const save1 = await createAssess("?save=1");
      expect(save1.resp.status).toBe(200);
      expect(save1.json.saved_snapshot).toBeTruthy();
      expect(save1.json.assessment_id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );

      const saveTrue = await createAssess("?save=true");
      expect(saveTrue.resp.status).toBe(200);
      expect(saveTrue.json.saved_snapshot).toBeTruthy();
      expect(saveTrue.json.assessment_id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
    } finally {
      await bundle.close();
    }

    // 8b. Write rate limiting (429) on POST /api/perps/assessments/:id/save
    const rlBundle = createMvpServer({
      dbPath: ":memory:",
      phoenixClient: client,
      rateLimit: {
        writeRule: { windowMs: 60_000, perIpMax: 2, globalMax: 10 },
        readRule: { windowMs: 60_000, perIpMax: 50, globalMax: 100 },
      },
    });
    await new Promise<void>((r) =>
      rlBundle.server.listen(0, "127.0.0.1", () => r()),
    );
    const rlAddr = rlBundle.server.address() as AddressInfo;
    const rlUrl = `http://127.0.0.1:${rlAddr.port}`;
    try {
      const w1 = await fetch(`${rlUrl}/api/perps/assessments`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: rlUrl },
        body: JSON.stringify({ symbol: "SOL", side: "long", notional_usd: 50_000 }),
      });
      expect(w1.status).toBe(200);
      const w1Json = (await w1.json()) as { assessment_id: string };

      const w2 = await fetch(
        `${rlUrl}/api/perps/assessments/${w1Json.assessment_id}/save`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: rlUrl },
          body: JSON.stringify({}),
        },
      );
      expect(w2.status).toBe(201);

      const w3 = await fetch(
        `${rlUrl}/api/perps/assessments/${w1Json.assessment_id}/save`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: rlUrl },
          body: JSON.stringify({}),
        },
      );
      expect(w3.status).toBe(429);
    } finally {
      await rlBundle.close();
    }

    // 8c. Cache retrieval isolation: mutating a retrieved cached object cannot mutate the stored cache entry
    const isolationRepo = new MvpAssessmentRepository(":memory:");
    const origSave = isolationRepo.savePerpsAssessment.bind(isolationRepo);
    let saveCalls = 0;
    const observedNotionals: number[] = [];
    const observedSymbols: string[] = [];
    isolationRepo.savePerpsAssessment = (assessment) => {
      saveCalls += 1;
      observedNotionals.push(assessment.position.notional_usd);
      observedSymbols.push(assessment.market_context.symbol);
      const saved = origSave(assessment);
      // Adversarially mutate the retrieved cached object after first save
      if (saveCalls === 1) {
        (assessment.position as { notional_usd: number }).notional_usd =
          999_999_999;
        (assessment.market_context as { symbol: string }).symbol = "MUTATED";
      }
      return saved;
    };
    const isoBundle = createMvpServer({
      repository: isolationRepo,
      phoenixClient: client,
    });
    await new Promise<void>((r) =>
      isoBundle.server.listen(0, "127.0.0.1", () => r()),
    );
    const isoAddr = isoBundle.server.address() as AddressInfo;
    const isoUrl = `http://127.0.0.1:${isoAddr.port}`;
    try {
      const rEval = await fetch(`${isoUrl}/api/perps/assessments`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: isoUrl },
        body: JSON.stringify({
          symbol: "SOL",
          side: "long",
          notional_usd: 100_000,
          leverage: 5,
        }),
      });
      expect(rEval.status).toBe(200);
      const rEvalJson = (await rEval.json()) as { assessment_id: string };

      const s1 = await fetch(
        `${isoUrl}/api/perps/assessments/${rEvalJson.assessment_id}/save`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: isoUrl },
          body: JSON.stringify({}),
        },
      );
      expect(s1.status).toBe(201);

      const s2 = await fetch(
        `${isoUrl}/api/perps/assessments/${rEvalJson.assessment_id}/save`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: isoUrl },
          body: JSON.stringify({}),
        },
      );
      expect(s2.status).toBe(201);
      expect(observedNotionals).toEqual([100_000, 100_000]);
      expect(observedSymbols).toEqual(["SOL", "SOL"]);
    } finally {
      await isoBundle.close();
    }

    // 9. Relevant persistence RangeError -> 422 (both /:id/save and ?save=1),
    //    while unrelated RangeError during computation -> 500 (never misclassified as 422)
    const baseClient = new PhoenixPerpsClient({ transport: createMockTransport() });
    const realSnap = await baseClient.getMarketSnapshot("SOL");
    const invalidMarkClient = {
      getMarketSnapshot: async () => ({
        ...realSnap,
        mark_price: Number.NaN,
      }),
    } as unknown as PhoenixPerpsClient;
    const badMarkBundle = createMvpServer({
      dbPath: ":memory:",
      phoenixClient: invalidMarkClient,
    });
    await new Promise<void>((r) =>
      badMarkBundle.server.listen(0, "127.0.0.1", () => r()),
    );
    const badAddr = badMarkBundle.server.address() as AddressInfo;
    const badUrl = `http://127.0.0.1:${badAddr.port}`;
    try {
      const evalResp = await fetch(`${badUrl}/api/perps/assessments`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: badUrl },
        body: JSON.stringify({
          symbol: "SOL",
          side: "long",
          notional_usd: 100_000,
          leverage: 5,
        }),
      });
      expect(evalResp.status).toBe(200);
      const evalJson = (await evalResp.json()) as {
        assessment_id: string;
        market_context: { mark_price: number | null };
      };
      expect(evalJson.market_context.mark_price).toBeNull();

      const save422Resp = await fetch(
        `${badUrl}/api/perps/assessments/${evalJson.assessment_id}/save`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: badUrl },
          body: JSON.stringify({}),
        },
      );
      expect(save422Resp.status).toBe(422);
      const save422Json = (await save422Resp.json()) as { error: string };
      expect(save422Json.error).toContain("mark_price");

      const legacySave422 = await fetch(`${badUrl}/api/perps/assessments?save=1`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: badUrl },
        body: JSON.stringify({
          symbol: "SOL",
          side: "long",
          notional_usd: 100_000,
          leverage: 5,
        }),
      });
      expect(legacySave422.status).toBe(422);
    } finally {
      await badMarkBundle.close();
    }

    const unexpectedRangeErrClient = {
      getMarketSnapshot: async () => {
        throw new RangeError("Unexpected internal computation RangeError");
      },
    } as unknown as PhoenixPerpsClient;
    const range500Bundle = createMvpServer({
      dbPath: ":memory:",
      phoenixClient: unexpectedRangeErrClient,
      onServerError: () => {},
    });
    await new Promise<void>((r) =>
      range500Bundle.server.listen(0, "127.0.0.1", () => r()),
    );
    const r500Addr = range500Bundle.server.address() as AddressInfo;
    const r500Url = `http://127.0.0.1:${r500Addr.port}`;
    try {
      const resp500 = await fetch(`${r500Url}/api/perps/assessments?save=1`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: r500Url },
        body: JSON.stringify({
          symbol: "SOL",
          side: "long",
          notional_usd: 100_000,
          leverage: 5,
        }),
      });
      expect(resp500.status).toBe(500);
    } finally {
      await range500Bundle.close();
    }
  });

  it("R-2: rejects malformed and structurally invalid nested SQLite JSON with HTTP 422, maps unrelated DB errors to 500, and reads genuine v1.0 & v1.1 snapshots cleanly", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "exitiq-m2a-corrupt-"));
    const dbPath = join(tmpDir, "corrupt.sqlite");
    const client = new PhoenixPerpsClient({ transport: createMockTransport() });
    const snap = await client.getMarketSnapshot("SOL");
    const validV11 = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      snap,
    );

    // Construct genuine historical v1.0 snapshot (includes market, disclaimers, visible_levels_count,
    // populated depth_ladder/size_sensitivity_curve/stress_scenarios; omits newer v1.1/M1-B/M1-C/M2-A optional fields)
    const legacyV10: Record<string, unknown> = {
      assessment_kind: "PERPS_EXIT_INTELLIGENCE",
      source: "PHOENIX_PERPS_PUBLIC_REST_API",
      read_only: true,
      execution_verified: false,
      market: {
        symbol: "SOL",
        name: "Solana",
        asset_class: "crypto",
        market_status: "active",
        max_leverage: 25,
        taker_fee_bps: 3.5,
        maker_fee_bps: 0.5,
        maintenance_bps_of_initial: 5000,
        funding_interval_seconds: 3600,
        isolated_only: false,
        market_pubkey: "PhxSOLPerp111111111111111111111111111111111",
        slot: 478289900,
      },
      market_context: {
        symbol: "SOL",
        mark_price: 53.96,
        mark_price_slot: 478289901,
        orderbook_slot: 478289900,
        best_bid: 53.95,
        best_ask: 53.97,
        mid_price: 53.96,
        spread_bps: 3.71,
      },
      data_freshness: {
        fetched_at_utc: "2026-12-05T00:00:00.000Z",
        age_seconds: 1,
        freshness_status: "live",
        from_cache: false,
        upstream_warning: null,
        endpoints_queried: ["/v1/view/exchange/markets"],
      },
      position: {
        side: "long",
        closing_action: "SELL_INTO_BIDS",
        notional_usd: 100_000,
        base_size: 1853.224611,
        entry_price: 53.96,
        entry_price_assumed_mark: true,
        collateral_usd: 20_000,
        implied_leverage: 5,
        current_unrealized_pnl_usd: 0,
      },
      exit_execution_estimate: {
        coverage_pct: 100,
        sufficient_visible_depth: true,
        vwap_close_price: 53.92,
        total_estimated_exit_friction_bps: 10.91,
        total_estimated_exit_friction_usd: 109.1,
      },
      depth_ladder: [
        {
          band_bps: 25,
          band_label: "Within 25 bps",
          notional_usd: 120_000,
          base_size: 2223.87,
          levels_count: 5,
          covers_position_pct: 100,
        },
      ],
      orderbook_concentration: {
        closing_side: "bids",
        visible_levels_count: 15,
        total_visible_closing_depth_usd: 450_000,
        classification: "MODERATE_CONCENTRATION",
        top_1_level_share_pct: 20,
        top_3_levels_share_pct: 45,
        top_5_levels_share_pct: 70,
        rationale: "Legacy v1.0 concentration rationale.",
      },
      size_sensitivity_curve: [
        {
          multiplier: 1,
          multiplier_label: "1x",
          notional_usd: 100_000,
          coverage_pct: 100,
          vwap_close_price: 53.92,
          total_estimated_exit_friction_bps: 10.91,
          total_estimated_exit_friction_usd: 109.1,
          sufficient_visible_depth: true,
        },
      ],
      stress_scenarios: [
        {
          scenario_key: "mild_adverse",
          label: "Mild Adverse Move",
          assumptions: {
            adverse_price_move_pct: 5,
            book_depth_haircut_pct: 25,
          },
          stressed_mark_price: 51.262,
          stressed_coverage_pct: 100,
          stressed_close_cost_vs_mid_bps: 14.5,
          stressed_unrealized_pnl_usd: -5000,
          stressed_estimated_equity_usd: 15000,
          illustrative_maintenance_margin: {
            status: "ABOVE_ILLUSTRATIVE_MM",
            estimated_maintenance_margin_usd: 1900,
            estimated_buffer_above_maintenance_usd: 13100,
          },
        },
      ],
      resilience_assessment: {
        overall_liquidity_verdict: "SUFFICIENT_VISIBLE_BOOK_DEPTH",
        plain_language_summary: "Legacy v1.0 saved snapshot.",
        dimensions: [
          {
            key: "book_coverage",
            label: "Visible Closing Book Coverage",
            status: "FAVORABLE",
            headline_value: "100%",
            explanation: "Legacy summary",
          },
        ],
        main_risks: ["Displayed book depth is not a guaranteed fill."],
      },
      disclaimers: {
        execution: PERPS_EXECUTION_DISCLAIMER,
        margin: PERPS_MARGIN_DISCLAIMER,
        stress: PERPS_STRESS_DISCLAIMER,
      },
    };

    expect(isValidStoredPerpsAssessment(legacyV10)).toBe(true);
    expect(isValidStoredPerpsAssessment(validV11)).toBe(true);
    expect(isValidStoredPerpsAssessment({})).toBe(false);
    expect(isValidStoredPerpsAssessment(null)).toBe(false);

    // Direct helper tests for raw NaN / Infinity in nested numeric fields
    const nanMultiplier = structuredClone(legacyV10);
    (nanMultiplier.size_sensitivity_curve as Array<Record<string, unknown>>)[0]!.multiplier =
      Number.NaN;
    expect(isValidStoredPerpsAssessment(nanMultiplier)).toBe(false);

    const infStressMove = structuredClone(legacyV10);
    (
      (infStressMove.stress_scenarios as Array<Record<string, unknown>>)[0]!
        .assumptions as Record<string, unknown>
    ).adverse_price_move_pct = Number.POSITIVE_INFINITY;
    expect(isValidStoredPerpsAssessment(infStressMove)).toBe(false);

    const nanLadderPct = structuredClone(legacyV10);
    (nanLadderPct.depth_ladder as Array<Record<string, unknown>>)[0]!.covers_position_pct =
      Number.NaN;
    expect(isValidStoredPerpsAssessment(nanLadderPct)).toBe(false);

    // Direct helper checks for invalid position.closing_action types (empty, number, object, array)
    for (const badClosingAction of ["", 123, {}, []]) {
      const badActionClone = structuredClone(legacyV10);
      (badActionClone.position as Record<string, unknown>).closing_action =
        badClosingAction;
      expect(isValidStoredPerpsAssessment(badActionClone)).toBe(false);
    }

    const repo = new MvpAssessmentRepository(dbPath);
    const validV11Saved = repo.savePerpsAssessment(validV11);
    repo.close();

    const makeCorrupt = (mutate: (clone: Record<string, unknown>) => void) => {
      const clone = structuredClone(legacyV10);
      mutate(clone);
      return JSON.stringify(clone);
    };

    const adversarialCases: Array<{ id: string; label: string; rawJson: string }> = [
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        label: "malformed JSON syntax",
        rawJson: "{not-valid-json",
      },
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        label: "empty object {}",
        rawJson: "{}",
      },
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4",
        label: "disclaimers: null",
        rawJson: makeCorrupt((c) => {
          c.disclaimers = null;
        }),
      },
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5",
        label: "market: null",
        rawJson: makeCorrupt((c) => {
          c.market = null;
        }),
      },
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6",
        label: "visible_levels_count negative",
        rawJson: makeCorrupt((c) => {
          (c.orderbook_concentration as Record<string, unknown>).visible_levels_count =
            -1;
        }),
      },
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa7",
        label: "visible_levels_count wrong type",
        rawJson: makeCorrupt((c) => {
          (c.orderbook_concentration as Record<string, unknown>).visible_levels_count =
            "5";
        }),
      },
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa8",
        label: "dimension missing headline_value",
        rawJson: makeCorrupt((c) => {
          delete (
            (c.resilience_assessment as Record<string, unknown>)
              .dimensions as Array<Record<string, unknown>>
          )[0]!.headline_value;
        }),
      },
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9",
        label: "dimension missing explanation",
        rawJson: makeCorrupt((c) => {
          delete (
            (c.resilience_assessment as Record<string, unknown>)
              .dimensions as Array<Record<string, unknown>>
          )[0]!.explanation;
        }),
      },
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa10",
        label: "stress_scenarios: [null]",
        rawJson: makeCorrupt((c) => {
          c.stress_scenarios = [null];
        }),
      },
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11",
        label: "stress_scenarios: [{}]",
        rawJson: makeCorrupt((c) => {
          c.stress_scenarios = [{}];
        }),
      },
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa12",
        label: "size_sensitivity_curve: [null]",
        rawJson: makeCorrupt((c) => {
          c.size_sensitivity_curve = [null];
        }),
      },
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa13",
        label: "depth_ladder: [null]",
        rawJson: makeCorrupt((c) => {
          c.depth_ladder = [null];
        }),
      },
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa14",
        label: "nested invalid numeric value (string NaN)",
        rawJson: makeCorrupt((c) => {
          (
            (c.stress_scenarios as Array<Record<string, unknown>>)[0]!
              .assumptions as Record<string, unknown>
          ).adverse_price_move_pct = "NaN";
        }),
      },
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa15",
        label: "position.closing_action: null",
        rawJson: makeCorrupt((c) => {
          (c.position as Record<string, unknown>).closing_action = null;
        }),
      },
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa16",
        label: "position.closing_action missing",
        rawJson: makeCorrupt((c) => {
          delete (c.position as Record<string, unknown>).closing_action;
        }),
      },
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa17",
        label: "position.closing_action unsupported string",
        rawJson: makeCorrupt((c) => {
          (c.position as Record<string, unknown>).closing_action =
            "UNSUPPORTED_CLOSE_ACTION";
        }),
      },
    ];

    const legacyV10Id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
    const seedDb = new DatabaseSync(dbPath);
    try {
      const insert = seedDb.prepare(
        `INSERT INTO perps_assessments VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const tc of adversarialCases) {
        insert.run(
          tc.id,
          "2026-12-06T00:00:00.000Z",
          "SOL",
          "long",
          100_000,
          5,
          53.96,
          478289900,
          "live",
          100,
          10.91,
          109.1,
          3.71,
          45,
          "SUFFICIENT_VISIBLE_BOOK_DEPTH",
          tc.rawJson,
        );
      }
      insert.run(
        legacyV10Id,
        "2026-12-05T00:00:00.000Z",
        "SOL",
        "long",
        100_000,
        5,
        53.96,
        478289900,
        "live",
        100,
        10.91,
        109.1,
        3.71,
        45,
        "SUFFICIENT_VISIBLE_BOOK_DEPTH",
        JSON.stringify(legacyV10),
      );
    } finally {
      seedDb.close();
    }

    const bundle = createMvpServer({
      dbPath,
      phoenixClient: client,
      onServerError: () => {},
    });
    await new Promise<void>((r) => bundle.server.listen(0, "127.0.0.1", () => r()));
    const addr = bundle.server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      for (const tc of adversarialCases) {
        expect(
          () => bundle.repository.getPerpsAssessmentById(tc.id),
          `repo ${tc.label}`,
        ).toThrow(CorruptedPerpsSnapshotError);

        const resp = await fetch(`${baseUrl}/api/perps/assessments/${tc.id}`);
        expect(resp.status, `HTTP ${tc.label}`).toBe(422);
        const bodyText = await resp.text();
        expect(bodyText).not.toContain("{not-valid-json");
        expect(bodyText).not.toContain("UNSUPPORTED_CLOSE_ACTION");
        expect(bodyText).not.toContain("closing_action");
        expect(bodyText).not.toContain("at ");
      }

      // Valid legacy v1.0 and current v1.1 records load cleanly (HTTP 200)
      const v10Resp = await fetch(
        `${baseUrl}/api/perps/assessments/${legacyV10Id}`,
      );
      expect(v10Resp.status).toBe(200);
      const v10Json = (await v10Resp.json()) as {
        assessment: { market_context: { symbol: string }; market: { name: string } };
      };
      expect(v10Json.assessment.market_context.symbol).toBe("SOL");
      expect(v10Json.assessment.market.name).toBe("Solana");

      const v11Resp = await fetch(
        `${baseUrl}/api/perps/assessments/${validV11Saved.saved_id}`,
      );
      expect(v11Resp.status).toBe(200);

      // Unrelated SQLite read error must return HTTP 500 (never misclassified as 422)
      const origGet = bundle.repository.getPerpsAssessmentById.bind(
        bundle.repository,
      );
      bundle.repository.getPerpsAssessmentById = () => {
        throw new Error("SQLITE_IOERR: simulated disk I/O failure");
      };
      try {
        const ioErrResp = await fetch(
          `${baseUrl}/api/perps/assessments/${legacyV10Id}`,
        );
        expect(ioErrResp.status).toBe(500);
      } finally {
        bundle.repository.getPerpsAssessmentById = origGet;
      }
    } finally {
      await bundle.close();
      rmSync(tmpDir, { recursive: true, force: true });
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

describe("Milestone M3-A: Four-component cost attribution, uniform 1-tick grid detection, and illustrative liquidation price", () => {
  function buildM3Snapshot(
    overrides: Partial<PerpsMarketSnapshot> = {},
  ): PerpsMarketSnapshot {
    const base: PerpsMarketSnapshot = {
      schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
      source: "PHOENIX_PERPS_PUBLIC_REST_API",
      source_base_url: "https://perp-api.phoenix.trade",
      read_only: true,
      symbol: "SOL",
      market: {
        symbol: "SOL",
        name: "Solana",
        asset_class: "crypto",
        market_status: "active",
        max_leverage: 10,
        taker_fee_bps: 3.5,
        maker_fee_bps: 0.5,
        maintenance_bps_of_initial: 5000,
        funding_interval_seconds: 3600,
        isolated_only: false,
        tick_size: 0.01,
        market_pubkey: "PhxSOLPerp111111111111111111111111111111111",
        slot: 500_000_000,
      },
      mark_price: 100,
      mark_price_slot: 500_000_001,
      orderbook_slot: 500_000_001,
      best_bid: 99.95,
      best_ask: 100.05,
      mid_price: 100,
      spread_bps: 10,
      book_integrity_status: "NORMAL",
      bids: [
        [99.95, 500],
        [99.85, 1000],
        [99.7, 2000],
      ],
      asks: [
        [100.05, 500],
        [100.15, 1000],
        [100.3, 2000],
      ],
      total_bid_depth_usd: 349_225,
      total_ask_depth_usd: 350_775,
      bid_levels_count: 3,
      ask_levels_count: 3,
      funding: {
        available: true,
        latest_rate_pct_per_interval: "0.001",
        annualized_rate_pct_est: "8.76",
        latest_timestamp_utc: "2027-01-01T00:00:00.000Z",
        interval_seconds: 3600,
        sample_count: 1,
        warning: null,
      },
      risk_parameters: {
        max_leverage: 10,
        initial_margin_rate_pct: 10,
        maintenance_factor_bps: 5000,
        implied_single_position_mmr_pct: 5,
        risk_parameters_reason: "OK",
        cancel_order_factor_bps: 7500,
        backstop_factor_bps: 2000,
        high_risk_factor_bps: 1000,
        upnl_factor_bps: 10_000,
        base_lots_decimals: 2,
        open_interest_cap_base_lots: 10_000_000,
        open_interest_cap_status: "VALID",
        leverage_tiers: [
          { max_leverage: 10, max_size_base_lots: 10_000_000 },
        ],
        taker_fee_rate: 0.00035,
        maker_fee_rate: 0.00005,
      },
      data_freshness: {
        fetched_at_utc: "2027-01-01T00:00:00.000Z",
        age_seconds: 0,
        freshness_status: "live",
        from_cache: false,
        upstream_warning: null,
        endpoints_queried: [
          "/v1/view/exchange/markets",
          "/v1/view/orderbook/SOL",
          "/v1/market/SOL/mark-price",
          "/v1/funding/SOL/rates",
        ],
      },
    };
    return {
      ...base,
      ...overrides,
      market: {
        ...base.market,
        ...(overrides.market ?? {}),
      },
      risk_parameters: {
        ...base.risk_parameters,
        ...(overrides.risk_parameters ?? {}),
      },
      data_freshness: {
        ...base.data_freshness,
        ...(overrides.data_freshness ?? {}),
      },
    };
  }

  it("computes exact 4-component execution cost attribution for Long & Short across single-level, multi-level, signed mark-mid basis, fees, tiny notionals, and deep slippage", () => {
    // 1. Single-level fill: book_walk_impact_bps === 0, half_spread_bps exact
    const snap = buildM3Snapshot({ mark_price: 100.1 }); // mark above mid=100
    const singleLong = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_010, leverage: 5 },
      snap,
    );
    const sl = singleLong.exit_execution_estimate;
    expect(sl.levels_consumed).toBe(1);
    expect(sl.half_spread_bps).toBe(5);
    expect(sl.book_walk_impact_bps).toBe(0);
    expect(sl.close_cost_vs_mid_bps).toBe(5);
    expect(
      Math.abs(
        sl.half_spread_bps! + sl.book_walk_impact_bps! - sl.close_cost_vs_mid_bps!,
      ),
    ).toBeLessThanOrEqual(0.01);
    expect(sl.mark_vs_mid_basis_bps).toBeGreaterThan(0);
    expect(
      Math.abs(
        sl.mark_vs_mid_basis_bps! -
          (sl.close_cost_vs_mark_bps! - sl.close_cost_vs_mid_bps!),
      ),
    ).toBeLessThanOrEqual(0.01);

    const singleShort = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "short", notional_usd: 10_010, leverage: 5 },
      snap,
    );
    const ss = singleShort.exit_execution_estimate;
    expect(ss.levels_consumed).toBe(1);
    expect(ss.half_spread_bps).toBe(5);
    expect(ss.book_walk_impact_bps).toBe(0);
    expect(ss.close_cost_vs_mid_bps).toBe(5);
    expect(ss.mark_vs_mid_basis_bps).toBeLessThan(0);
    expect(
      Math.abs(
        ss.mark_vs_mid_basis_bps! -
          (ss.close_cost_vs_mark_bps! - ss.close_cost_vs_mid_bps!),
      ),
    ).toBeLessThanOrEqual(0.01);

    // 2. Multi-level walk Long & Short symmetry + exact identity
    const multiLong = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 150_000, leverage: 5 },
      buildM3Snapshot({ mark_price: 100 }),
    );
    const ml = multiLong.exit_execution_estimate;
    expect(ml.levels_consumed).toBe(2);
    expect(ml.half_spread_bps).toBe(5);
    expect(ml.book_walk_impact_bps).toBeCloseTo(6.67, 2);
    expect(ml.close_cost_vs_mid_bps).toBeCloseTo(11.67, 2);
    expect(
      Math.abs(
        ml.half_spread_bps! + ml.book_walk_impact_bps! - ml.close_cost_vs_mid_bps!,
      ),
    ).toBeLessThanOrEqual(0.01);
    expect(ml.mark_vs_mid_basis_bps).toBe(0);
    // Existing price_impact_vs_best_bps remains best-denominated and preserved
    expect(ml.price_impact_vs_best_bps).toBeGreaterThan(0);

    const multiShort = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "short", notional_usd: 150_000, leverage: 5 },
      buildM3Snapshot({ mark_price: 100 }),
    );
    const ms = multiShort.exit_execution_estimate;
    expect(ms.levels_consumed).toBe(2);
    expect(ms.half_spread_bps).toBe(5);
    expect(ms.book_walk_impact_bps).toBeCloseTo(6.67, 2);
    expect(ms.close_cost_vs_mid_bps).toBeCloseTo(11.67, 2);
    expect(
      Math.abs(
        ms.half_spread_bps! + ms.book_walk_impact_bps! - ms.close_cost_vs_mid_bps!,
      ),
    ).toBeLessThanOrEqual(0.01);
    expect(ms.mark_vs_mid_basis_bps).toBe(0);

    // 3. Unrounded mark_vs_mid_basis_bps verification at a rounding boundary
    // Choose mark=100.00124, mid=100, single bid at 99.95 ->
    // rawMidBps = 5.00, rawMarkBps = (100.00124 - 99.95) / 100.00124 * 10000 = 5.123936...
    // basis = 0.123936... -> 0.12
    const boundaryWalk = walkOrderBookForClose({
      side: "long",
      levels: [[99.95, 100]],
      targetBaseSize: 10,
      midPrice: 100,
      markPrice: 100.00124,
      takerFeeRate: 0.00035,
    });
    expect(boundaryWalk.half_spread_bps).toBe(5);
    expect(boundaryWalk.book_walk_impact_bps).toBe(0);
    expect(boundaryWalk.mark_vs_mid_basis_bps).toBe(0.12);
    expect(
      Math.abs(
        boundaryWalk.mark_vs_mid_basis_bps! -
          (boundaryWalk.close_cost_vs_mark_bps! -
            boundaryWalk.close_cost_vs_mid_bps!),
      ),
    ).toBeLessThanOrEqual(0.01);

    // 4. Market-specific taker fees: standard (3.5 bps), FX (0.35 bps), zero (0 bps)
    for (const [rate, expectedBps] of [
      [0.00035, 3.5],
      [0.000035, 0.35],
      [0, 0],
    ] as const) {
      const feeRes = evaluatePerpsExitResilience(
        { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
        buildM3Snapshot({
          risk_parameters: {
            ...buildM3Snapshot().risk_parameters,
            taker_fee_rate: rate,
          },
        }),
      );
      const ex = feeRes.exit_execution_estimate;
      expect(ex.estimated_taker_fee_bps).toBe(expectedBps);
      expect(ex.estimated_taker_fee_usd).toBe(
        Math.round(ex.estimated_close_notional_usd! * rate * 100) / 100,
      );
      expect(ex.total_estimated_exit_friction_bps).toBe(
        Math.round((ex.close_cost_vs_mid_bps! + expectedBps) * 100) / 100,
      );
    }

    // 5. Tiny notional ($10) preserves exact unrounded effective_total_exit_friction_bps_vs_mid
    const tinyRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10, leverage: 1 },
      buildM3Snapshot({
        bids: [[99.98, 10]],
        asks: [[100.02, 10]],
      }),
    );
    expect(tinyRes.exit_execution_estimate.half_spread_bps).toBe(2);
    expect(tinyRes.exit_execution_estimate.book_walk_impact_bps).toBe(0);
    expect(tinyRes.exit_execution_estimate.effective_total_exit_friction_bps_vs_mid).toBe(
      5.5,
    );

    // 6. Deep slippage denominator divergence preserves additive total vs exact mid-effective bps
    const deepRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      buildM3Snapshot({
        bids: [
          [99.95, 10],
          [80.0, 2000],
        ],
        asks: [[100.05, 1000]],
      }),
    );
    const dr = deepRes.exit_execution_estimate;
    expect(dr.half_spread_bps).toBe(5);
    expect(dr.book_walk_impact_bps).toBeGreaterThan(1900);
    expect(
      Math.abs(
        dr.half_spread_bps! + dr.book_walk_impact_bps! - dr.close_cost_vs_mid_bps!,
      ),
    ).toBeLessThanOrEqual(0.01);
    expect(dr.effective_total_exit_friction_bps_vs_mid).not.toBe(
      dr.total_estimated_exit_friction_bps,
    );

    // 7. Partial fill computes all 4 components strictly on filled slice
    const partialRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 500_000, leverage: 5 },
      buildM3Snapshot({
        bids: [
          [99.95, 1000],
          [99.5, 1000],
        ],
        asks: [[100.05, 1000]],
      }),
    );
    const pr = partialRes.exit_execution_estimate;
    expect(pr.is_partial_fill).toBe(true);
    expect(pr.cost_basis_scope).toBe("FILLED_SLICE_ONLY");
    expect(pr.coverage_pct).toBe(40);
    expect(pr.half_spread_bps).toBe(5);
    expect(pr.book_walk_impact_bps).toBe(22.5);
    expect(pr.close_cost_vs_mid_bps).toBe(27.5);
    expect(pr.mark_vs_mid_basis_bps).toBe(0);
  });

  it("suppresses 4-component cost attribution to null (never NaN/Infinity/0) across EMPTY, ONE_SIDED, CROSSED_OR_LOCKED, DEGRADED_SANITIZED, invalid mark/target, and overflow", () => {
    const emptyRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_000 },
      buildM3Snapshot({ bids: [], asks: [] }),
    );
    expect(emptyRes.exit_execution_estimate.half_spread_bps).toBeNull();
    expect(emptyRes.exit_execution_estimate.book_walk_impact_bps).toBeNull();
    expect(emptyRes.exit_execution_estimate.mark_vs_mid_basis_bps).toBeNull();

    const oneSidedRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_000 },
      buildM3Snapshot({ bids: [[99.95, 1000]], asks: [] }),
    );
    expect(oneSidedRes.exit_execution_estimate.half_spread_bps).toBeNull();
    expect(oneSidedRes.exit_execution_estimate.book_walk_impact_bps).toBeNull();
    expect(oneSidedRes.exit_execution_estimate.mark_vs_mid_basis_bps).toBeNull();

    const crossedRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_000 },
      buildM3Snapshot({ bids: [[100.1, 1000]], asks: [[100.0, 1000]] }),
    );
    expect(crossedRes.market_context.book_integrity_status).toBe(
      "CROSSED_OR_LOCKED",
    );
    expect(crossedRes.exit_execution_estimate.half_spread_bps).toBeNull();
    expect(crossedRes.exit_execution_estimate.book_walk_impact_bps).toBeNull();
    expect(crossedRes.exit_execution_estimate.mark_vs_mid_basis_bps).toBeNull();

    const degradedRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_000 },
      buildM3Snapshot({
        bids: [
          [99.95, 1000],
          [-1, 50],
        ],
        asks: [[100.05, 1000]],
      }),
    );
    expect(degradedRes.market_context.book_integrity_status).toBe(
      "DEGRADED_SANITIZED",
    );
    expect(degradedRes.exit_execution_estimate.half_spread_bps).toBeNull();
    expect(degradedRes.exit_execution_estimate.book_walk_impact_bps).toBeNull();
    expect(degradedRes.exit_execution_estimate.mark_vs_mid_basis_bps).toBeNull();

    const invalidMarkRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_000 },
      buildM3Snapshot({ mark_price: Number.NaN }),
    );
    expect(invalidMarkRes.exit_execution_estimate.half_spread_bps).toBeNull();
    expect(invalidMarkRes.exit_execution_estimate.book_walk_impact_bps).toBeNull();
    expect(invalidMarkRes.exit_execution_estimate.mark_vs_mid_basis_bps).toBeNull();

    const invalidTargetWalk = walkOrderBookForClose({
      side: "long",
      levels: [[99.95, 1000]],
      targetBaseSize: Number.NaN,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
    });
    expect(invalidTargetWalk.half_spread_bps).toBeNull();
    expect(invalidTargetWalk.book_walk_impact_bps).toBeNull();
    expect(invalidTargetWalk.mark_vs_mid_basis_bps).toBeNull();

    // Mid-walk cumulative-USD overflow (each level finite individually, sum > Number.MAX_VALUE)
    const overflowWalk = walkOrderBookForClose({
      side: "long",
      levels: [
        [1e300, 1e8],
        [9e299, 1e8],
      ],
      targetBaseSize: 2e8,
      midPrice: 1.0005e300,
      markPrice: 1.0005e300,
      takerFeeRate: 0.00035,
    });
    expect(overflowWalk.coverage_status).toBe("UNAVAILABLE_ARITHMETIC_OVERFLOW");
    expect(overflowWalk.half_spread_bps).toBeNull();
    expect(overflowWalk.book_walk_impact_bps).toBeNull();
    expect(overflowWalk.mark_vs_mid_basis_bps).toBeNull();
  });

  it("validates optional nullable mid in PhoenixOrderbookResponseSchema, propagates tick_size in PhoenixPerpsClient, and keeps outbound orderbook URLs bare", async () => {
    // Schema mid tests (finite number, null, missing, passthrough preserved, invalid rejected)
    const parsedNum = PhoenixOrderbookResponseSchema.parse({
      slot: 100,
      symbol: "SOL",
      bids: [[99.9, 10]],
      asks: [[100.1, 10]],
      mid: 100,
      extra_passthrough: "ok",
    });
    expect(parsedNum.mid).toBe(100);
    expect((parsedNum as Record<string, unknown>).extra_passthrough).toBe("ok");

    const parsedNull = PhoenixOrderbookResponseSchema.parse({
      slot: 100,
      symbol: "SOL",
      bids: [],
      asks: [],
      mid: null,
    });
    expect(parsedNull.mid).toBeNull();

    const parsedMissing = PhoenixOrderbookResponseSchema.parse({
      slot: 100,
      symbol: "SOL",
      bids: [[99.9, 10]],
      asks: [[100.1, 10]],
    });
    expect(parsedMissing.mid).toBeUndefined();

    expect(() =>
      PhoenixOrderbookResponseSchema.parse({
        slot: 100,
        symbol: "SOL",
        bids: [],
        asks: [],
        mid: "100",
      }),
    ).toThrow();
    expect(() =>
      PhoenixOrderbookResponseSchema.parse({
        slot: 100,
        symbol: "SOL",
        bids: [],
        asks: [],
        mid: Number.NaN,
      }),
    ).toThrow();

    // Direct mapPhoenixMarketToListItem invalid tickSize tests (0, negative, NaN, Infinity)
    const baseRawMarket = {
      symbol: "TEST",
      assetId: 7,
      marketStatus: "active",
      tickSize: 0.01,
      baseLotsDecimals: 2,
      takerFee: 0.00035,
      makerFee: 0.00005,
      leverageTiers: [{ maxLeverage: 10, maxSizeBaseLots: 1000 }],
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
    };
    expect(mapPhoenixMarketToListItem({ ...baseRawMarket, tickSize: 0.01 }).tick_size).toBe(0.01);
    expect(mapPhoenixMarketToListItem({ ...baseRawMarket, tickSize: 0.00001 }).tick_size).toBe(0.00001);
    expect(mapPhoenixMarketToListItem({ ...baseRawMarket, tickSize: 0 }).tick_size).toBeNull();
    expect(mapPhoenixMarketToListItem({ ...baseRawMarket, tickSize: -0.01 }).tick_size).toBeNull();
    expect(mapPhoenixMarketToListItem({ ...baseRawMarket, tickSize: Number.NaN }).tick_size).toBeNull();
    expect(mapPhoenixMarketToListItem({ ...baseRawMarket, tickSize: Number.POSITIVE_INFINITY }).tick_size).toBeNull();

    // PhoenixPerpsClient propagation & bare orderbook URL check (no ?include_splines)
    const seenUrls: string[] = [];
    const client = new PhoenixPerpsClient({
      transport: async (url) => {
        seenUrls.push(url.toString());
        if (url.pathname === "/v1/view/exchange/markets") {
          return {
            status: 200,
            headers: {},
            bodyText: JSON.stringify([
              { ...baseRawMarket, symbol: "SOL", tickSize: 0.01 },
              { ...baseRawMarket, symbol: "JUP", tickSize: 0.00001, baseLotsDecimals: 0 },
              { ...baseRawMarket, symbol: "ZERO_TICK", tickSize: 0 },
            ]),
          };
        }
        if (url.pathname === "/v1/view/orderbook/JUP") {
          return {
            status: 200,
            headers: {},
            bodyText: JSON.stringify({
              slot: 500_000_010,
              symbol: "JUP",
              bids: [[0.18, 1000]],
              asks: [[0.18001, 1000]],
              mid: 0.180005,
            }),
          };
        }
        if (url.pathname === "/v1/market/JUP/mark-price") {
          return {
            status: 200,
            headers: {},
            bodyText: JSON.stringify({
              slot: 500_000_010,
              symbol: "JUP",
              markPrice: { price: 0.180005, slot: 500_000_010 },
            }),
          };
        }
        return {
          status: 200,
          headers: {},
          bodyText: JSON.stringify({ symbol: "JUP", rates: [] }),
        };
      },
    });

    const listed = await client.listMarkets();
    expect(listed.markets.find((m) => m.symbol === "SOL")?.tick_size).toBe(0.01);
    expect(listed.markets.find((m) => m.symbol === "JUP")?.tick_size).toBe(0.00001);
    expect(listed.markets.find((m) => m.symbol === "ZERO_TICK")?.tick_size).toBeNull();

    const jupSnap = await client.getMarketSnapshot("JUP");
    expect(jupSnap.market.tick_size).toBe(0.00001);
    const obUrl = seenUrls.find((u) => u.includes("/v1/view/orderbook/JUP"));
    expect(obUrl).toBe("https://perp-api.phoenix.trade/v1/view/orderbook/JUP");
    expect(obUrl).not.toContain("include_splines");
  });

  it("detects uniform 1-tick price-level grids on a JUP-shaped 280-level book using full run-size SUM, avoids false positives, handles scale-safe BTC/meme tolerances, and never emits spline claims", () => {
    // 1. JUP-shaped 280-level fixture:
    // 8 irregular top levels (total 8,000 JUP) +
    // 136 consecutive 0.00001-tick levels @ 2,211 JUP (300,696 JUP) +
    // 136 consecutive 0.00001-tick levels @ 2,764 JUP (375,904 JUP)
    // Total base = 684,600 JUP; qualifying sum = 676,600 JUP (98.8% — NOT 4,975 / 684,600 = 0.7%!)
    const jupBids: [number, number][] = [
      [0.18000, 1200],
      [0.17998, 850],
      [0.17995, 950],
      [0.17991, 1100],
      [0.17988, 700],
      [0.17984, 1300],
      [0.17980, 900],
      [0.17975, 1000],
    ];
    for (let i = 0; i < 136; i += 1) {
      jupBids.push([Number((0.17854 - i * 0.00001).toFixed(5)), 2211]);
    }
    for (let i = 0; i < 136; i += 1) {
      jupBids.push([Number((0.17415 - i * 0.00001).toFixed(5)), 2764]);
    }
    expect(jupBids.length).toBe(280);

    const jupSnap = buildM3Snapshot({
      symbol: "JUP",
      mark_price: 0.18005,
      market: {
        ...buildM3Snapshot().market,
        symbol: "JUP",
        name: "Jupiter",
        tick_size: 0.00001,
      },
      bids: jupBids,
      asks: [[0.1801, 50_000]],
    });
    const jupRes = evaluatePerpsExitResilience(
      { symbol: "JUP", side: "long", notional_usd: 10_000, leverage: 5 },
      jupSnap,
    );
    const jupConc = jupRes.orderbook_concentration;
    expect(jupConc.visible_levels_count).toBe(280);
    expect(jupConc.uniform_tick_grid_status).toBe("EVALUATED");
    expect(jupConc.uniform_tick_grid_detected).toBe(true);
    expect(jupConc.uniform_tick_grid_share_pct).toBe(98.8);
    expect(jupConc.largest_uniform_run_levels).toBe(136);
    // Preserve enum compatibility & forbid SPLINE_CURVE_DOMINATED
    expect(jupConc.classification).toBe("DISPERSED_BOOK");
    expect(JSON.stringify(jupRes)).not.toContain("SPLINE_CURVE_DOMINATED");
    expect(jupConc.rationale).toContain("Uniform 1-tick price-level grid detected");
    expect(jupConc.rationale).toContain("independent maker");
    // Concentration resilience dimension must NOT stay FAVORABLE
    const concDim = jupRes.resilience_assessment.dimensions.find(
      (d) => d.key === "book_concentration",
    )!;
    expect(concDim.status).toBe("ELEVATED_RISK");
    expect(concDim.headline_value).toContain("Uniform 1-tick grid");
    expect(
      jupRes.resilience_assessment.main_risks.some((r) =>
        r.includes("Uniform 1-tick price-level grid detected"),
      ),
    ).toBe(true);

    // 2. False-positive controls
    // 2a. 4-level run does NOT qualify (< 5)
    const fourLevelRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 1_000 },
      buildM3Snapshot({
        bids: [
          [99.95, 100],
          [99.94, 100],
          [99.93, 100],
          [99.92, 100],
        ],
      }),
    );
    expect(fourLevelRes.orderbook_concentration.uniform_tick_grid_status).toBe("EVALUATED");
    expect(fourLevelRes.orderbook_concentration.uniform_tick_grid_detected).toBe(false);
    expect(fourLevelRes.orderbook_concentration.uniform_tick_grid_share_pct).toBe(0);
    expect(fourLevelRes.orderbook_concentration.largest_uniform_run_levels).toBe(0);

    // 2b. 2-tick spacing does NOT qualify
    const twoTickRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 1_000 },
      buildM3Snapshot({
        bids: [
          [99.96, 100],
          [99.94, 100],
          [99.92, 100],
          [99.90, 100],
          [99.88, 100],
          [99.86, 100],
        ],
      }),
    );
    expect(twoTickRes.orderbook_concentration.uniform_tick_grid_detected).toBe(false);
    expect(twoTickRes.orderbook_concentration.largest_uniform_run_levels).toBe(0);

    // 2c. Cumulative size drift (each adjacent step < 1e-6, but exceeds 1e-6 vs original anchor by level 4)
    const driftRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 1_000 },
      buildM3Snapshot({
        bids: [
          [99.95, 1000.0],
          [99.94, 1000.0005],
          [99.93, 1000.0010],
          [99.92, 1000.0015], // diff vs anchor 1000.0 = 0.0015 > 0.0010000015
          [99.91, 1000.0020],
          [99.90, 1000.0025],
        ],
      }),
    );
    expect(driftRes.orderbook_concentration.uniform_tick_grid_detected).toBe(false);
    expect(driftRes.orderbook_concentration.largest_uniform_run_levels).toBe(0);

    // 2d. 5 consecutive dust levels below 25% of total depth -> detected=false, largest_run=5
    const dustRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 1_000 },
      buildM3Snapshot({
        bids: [
          [99.95, 10_000],
          [99.90, 10],
          [99.89, 10],
          [99.88, 10],
          [99.87, 10],
          [99.86, 10],
        ],
      }),
    );
    expect(dustRes.orderbook_concentration.uniform_tick_grid_status).toBe("EVALUATED");
    expect(dustRes.orderbook_concentration.uniform_tick_grid_detected).toBe(false);
    expect(dustRes.orderbook_concentration.uniform_tick_grid_share_pct).toBe(0.5);
    expect(dustRes.orderbook_concentration.largest_uniform_run_levels).toBe(5);

    // 3. Scale-safe tolerances: BTC-scale ($100,000, tickSize 0.01) & meme-scale ($1e-7, tickSize 1e-9, 2-tick spacing)
    const btcRes = evaluatePerpsExitResilience(
      { symbol: "BTC", side: "long", notional_usd: 100_000 },
      buildM3Snapshot({
        symbol: "BTC",
        mark_price: 100_000.05,
        market: { ...buildM3Snapshot().market, symbol: "BTC", tick_size: 0.01 },
        bids: [
          [100_000.00, 10],
          [99_999.99, 10],
          [99_999.98, 10],
          [99_999.97, 10],
          [99_999.96, 10],
          [99_999.95, 10],
        ],
        asks: [[100_000.10, 10]],
      }),
    );
    expect(btcRes.orderbook_concentration.uniform_tick_grid_status).toBe("EVALUATED");
    expect(btcRes.orderbook_concentration.uniform_tick_grid_detected).toBe(true);
    expect(btcRes.orderbook_concentration.uniform_tick_grid_share_pct).toBe(100);
    expect(btcRes.orderbook_concentration.largest_uniform_run_levels).toBe(6);

    const memeTwoTickRes = evaluatePerpsExitResilience(
      { symbol: "MEME", side: "long", notional_usd: 100 },
      buildM3Snapshot({
        symbol: "MEME",
        mark_price: 1e-7,
        market: { ...buildM3Snapshot().market, symbol: "MEME", tick_size: 1e-9 },
        bids: [
          [9.8e-8, 1e9],
          [9.6e-8, 1e9],
          [9.4e-8, 1e9],
          [9.2e-8, 1e9],
          [9.0e-8, 1e9],
          [8.8e-8, 1e9],
        ],
        asks: [[1.02e-7, 1e9]],
      }),
    );
    expect(memeTwoTickRes.orderbook_concentration.uniform_tick_grid_status).toBe("EVALUATED");
    expect(memeTwoTickRes.orderbook_concentration.uniform_tick_grid_detected).toBe(false);
    expect(memeTwoTickRes.orderbook_concentration.largest_uniform_run_levels).toBe(0);

    // 4. Duplicate-price aggregation runs BEFORE uniform-grid detection
    const dupMergeRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 1_000 },
      buildM3Snapshot({
        bids: [
          [99.95, 100],
          [99.94, 40],
          [99.94, 60], // merges to [99.94, 100] -> completes 5-level uniform run!
          [99.93, 100],
          [99.92, 100],
          [99.91, 100],
        ],
      }),
    );
    expect(dupMergeRes.orderbook_concentration.visible_levels_count).toBe(5);
    expect(dupMergeRes.orderbook_concentration.uniform_tick_grid_detected).toBe(true);
    expect(dupMergeRes.orderbook_concentration.largest_uniform_run_levels).toBe(5);

    // 5. Unavailable states: missing/zero/negative tick_size, UNAVAILABLE_PRECISION, UNAVAILABLE_NUMERIC_OVERFLOW
    for (const badTick of [undefined, null, 0, -0.01, Number.NaN] as const) {
      const missingRes = evaluatePerpsExitResilience(
        { symbol: "SOL", side: "long", notional_usd: 1_000 },
        buildM3Snapshot({
          market: { ...buildM3Snapshot().market, tick_size: badTick },
        }),
      );
      expect(missingRes.orderbook_concentration.uniform_tick_grid_status).toBe(
        "UNAVAILABLE_MISSING_TICK_SIZE",
      );
      expect(missingRes.orderbook_concentration.uniform_tick_grid_detected).toBeNull();
      expect(missingRes.orderbook_concentration.uniform_tick_grid_share_pct).toBeNull();
      expect(missingRes.orderbook_concentration.largest_uniform_run_levels).toBeNull();
    }

    const precFailRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 1_000 },
      buildM3Snapshot({
        mark_price: 1e16,
        market: { ...buildM3Snapshot().market, tick_size: 0.01 },
        bids: [
          [1e16, 1],
          [1e16 - 10, 1],
        ],
        asks: [[1e16 + 10, 1]],
      }),
    );
    expect(precFailRes.orderbook_concentration.uniform_tick_grid_status).toBe(
      "UNAVAILABLE_PRECISION",
    );
    expect(precFailRes.orderbook_concentration.uniform_tick_grid_detected).toBeNull();
    expect(precFailRes.orderbook_concentration.uniform_tick_grid_share_pct).toBeNull();
    expect(precFailRes.orderbook_concentration.largest_uniform_run_levels).toBeNull();

    const baseOverflowRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 1_000 },
      buildM3Snapshot({
        mark_price: 1e-10,
        bids: [
          [1e-10, 1e308],
          [0.9e-10, 1e308],
        ],
        asks: [[1.1e-10, 1e308]],
      }),
    );
    expect(baseOverflowRes.orderbook_concentration.uniform_tick_grid_status).toBe(
      "UNAVAILABLE_NUMERIC_OVERFLOW",
    );
    expect(baseOverflowRes.orderbook_concentration.uniform_tick_grid_detected).toBeNull();
  });

  it("computes illustrative single-position liquidation price across Mode A, Mode B (standard & piecewise positive-uPnL), boundaries, and SQLite v3 round-trip", () => {
    const snap = buildM3Snapshot({ mark_price: 100 }); // MMR = 5% (10x, 5000 bps)

    // Mode A: Long 5x, mark 100, MMR 5% => 100 * 0.8 / 0.95 = 84.210526
    const modeALong = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      snap,
    ).position.illustrative_single_position_liquidation_price;
    expect(modeALong.single_position_illustrative_only).toBe(true);
    expect(modeALong.status).toBe("ESTIMATED");
    expect(modeALong.price).toBeCloseTo(84.210526, 5);
    expect(modeALong.distance_from_mark_pct).toBe(15.79);
    expect(modeALong.price!).toBeLessThan(100);
    expect(modeALong.disclaimer).toContain("NOT Phoenix's official cross-margin liquidation price");

    // Mode A: Short 5x, mark 100, MMR 5% => 100 * 1.2 / 1.05 = 114.285714
    const modeAShort = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "short", notional_usd: 100_000, leverage: 5 },
      snap,
    ).position.illustrative_single_position_liquidation_price;
    expect(modeAShort.status).toBe("ESTIMATED");
    expect(modeAShort.price).toBeCloseTo(114.285714, 5);
    expect(modeAShort.distance_from_mark_pct).toBe(14.29);
    expect(modeAShort.price!).toBeGreaterThan(100);

    // Mode A: default_1x Long => NO_POSITIVE_LIQUIDATION_PRICE; Short => 190.47619
    const def1xLong = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000 },
      snap,
    ).position.illustrative_single_position_liquidation_price;
    expect(def1xLong.status).toBe("NO_POSITIVE_LIQUIDATION_PRICE");
    expect(def1xLong.price).toBeNull();
    expect(def1xLong.distance_from_mark_pct).toBeNull();

    const def1xShort = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "short", notional_usd: 100_000 },
      snap,
    ).position.illustrative_single_position_liquidation_price;
    expect(def1xShort.status).toBe("ESTIMATED");
    expect(def1xShort.price).toBeCloseTo(190.47619, 5);
    expect(def1xShort.distance_from_mark_pct).toBe(90.48);

    // Mode B: Already below illustrative MM at t=0 (entry=120, mark=100, collateral=20k -> E0=0 <= 5000)
    const alreadyBelow = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 100_000,
        entry_price: 120,
        collateral_usd: 20_000,
      },
      snap,
    ).position.illustrative_single_position_liquidation_price;
    expect(alreadyBelow.status).toBe("ALREADY_BELOW_ILLUSTRATIVE_MM");
    expect(alreadyBelow.price).toBeNull();

    // Mode B: Over-collateralized Long => NO_POSITIVE_LIQUIDATION_PRICE
    const overCollat = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 100_000,
        entry_price: 100,
        collateral_usd: 150_000,
      },
      snap,
    ).position.illustrative_single_position_liquidation_price;
    expect(overCollat.status).toBe("NO_POSITIVE_LIQUIDATION_PRICE");
    expect(overCollat.price).toBeNull();

    // Mode B: Standard/loss-region branch Long & Short + f=1 equivalence
    const modeBStdLong = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 100_000,
        entry_price: 90,
        collateral_usd: 10_000, // E0 = 10k + 10k = 20k -> matches Mode A 5x (84.210526)!
      },
      snap,
    ).position.illustrative_single_position_liquidation_price;
    expect(modeBStdLong.status).toBe("ESTIMATED");
    expect(modeBStdLong.price).toBeCloseTo(84.210526, 5);

    const modeBStdShort = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "short",
        notional_usd: 100_000,
        entry_price: 110,
        collateral_usd: 10_000, // E0 = 10k + 10k = 20k -> matches Mode A 5x (114.285714)!
      },
      snap,
    ).position.illustrative_single_position_liquidation_price;
    expect(modeBStdShort.status).toBe("ESTIMATED");
    expect(modeBStdShort.price).toBeCloseTo(114.285714, 5);

    // Mode B: MANDATORY piecewise positive-uPnL Long (f=0.8, B_entry = 1000 - 2500 = -1500 < 0)
    const upnl80Snap = buildM3Snapshot({
      mark_price: 100,
      risk_parameters: {
        ...buildM3Snapshot().risk_parameters,
        upnl_factor_bps: 8000, // f = 0.8
      },
    });
    const posUpnlLong = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 100_000, // Q = 1000
        entry_price: 50,
        collateral_usd: 1_000,
      },
      upnl80Snap,
    ).position.illustrative_single_position_liquidation_price;
    expect(posUpnlLong.status).toBe("ESTIMATED");
    expect(posUpnlLong.price).toBe(52);
    expect(posUpnlLong.distance_from_mark_pct).toBe(48);
    // Independent residual check: E(52) === MM(52)
    const longEqAtLiq = 1_000 + 0.8 * 1_000 * (posUpnlLong.price! - 50);
    const longMmAtLiq = 0.05 * 1_000 * posUpnlLong.price!;
    expect(Math.abs(longEqAtLiq - longMmAtLiq)).toBeLessThan(1e-6);

    // Mode B: MANDATORY piecewise positive-uPnL Short (f=0.8, B_entry = 1000 - 5000 = -4000 < 0)
    const upnl80ShortSnap = buildM3Snapshot({
      mark_price: 50,
      bids: [[49.95, 2000]],
      asks: [[50.05, 2000]],
      risk_parameters: {
        ...buildM3Snapshot().risk_parameters,
        upnl_factor_bps: 8000, // f = 0.8
      },
    });
    const posUpnlShort = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "short",
        notional_usd: 50_000, // Q = 1000
        entry_price: 100,
        collateral_usd: 1_000,
      },
      upnl80ShortSnap,
    ).position.illustrative_single_position_liquidation_price;
    expect(posUpnlShort.status).toBe("ESTIMATED");
    expect(posUpnlShort.price).toBeCloseTo(95.294118, 5);
    expect(posUpnlShort.distance_from_mark_pct).toBe(90.59);
    const shortEqAtLiq = 1_000 + 0.8 * 1_000 * (100 - posUpnlShort.price!);
    const shortMmAtLiq = 0.05 * 1_000 * posUpnlShort.price!;
    expect(Math.abs(shortEqAtLiq - shortMmAtLiq)).toBeLessThan(0.01);

    // Mode B: Long positive-uPnL with f <= m (f = 0.05 <= m = 0.05, B_entry < 0) -> already below MM
    const fLeqMSnap = buildM3Snapshot({
      mark_price: 100,
      risk_parameters: {
        ...buildM3Snapshot().risk_parameters,
        upnl_factor_bps: 500, // f = 0.05 === m
      },
    });
    const fLeqMRes = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 100_000,
        entry_price: 50,
        collateral_usd: 1_000,
      },
      fLeqMSnap,
    ).position.illustrative_single_position_liquidation_price;
    expect(fLeqMRes.status).toBe("ALREADY_BELOW_ILLUSTRATIVE_MM");
    expect(fLeqMRes.price).toBeNull();

    // Unavailable fail-closed cases:
    // 1. Invalid mark price
    expect(
      evaluatePerpsExitResilience(
        { symbol: "SOL", side: "long", notional_usd: 10_000, leverage: 5 },
        buildM3Snapshot({ mark_price: Number.NaN }),
      ).position.illustrative_single_position_liquidation_price.status,
    ).toBe("UNAVAILABLE");

    // 2. Invalid upnl_factor_bps
    expect(
      evaluatePerpsExitResilience(
        {
          symbol: "SOL",
          side: "long",
          notional_usd: 10_000,
          collateral_usd: 2_000,
        },
        buildM3Snapshot({
          risk_parameters: {
            ...buildM3Snapshot().risk_parameters,
            upnl_factor_bps: 15_000,
          },
        }),
      ).position.illustrative_single_position_liquidation_price.status,
    ).toBe("UNAVAILABLE");

    // 3. ABOVE_ALL_PUBLISHED_TIERS (never extrapolate)
    expect(
      evaluatePerpsExitResilience(
        { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
        buildM3Snapshot({
          risk_parameters: {
            ...buildM3Snapshot().risk_parameters,
            leverage_tiers: [{ max_leverage: 10, max_size_base_lots: 100 }],
          },
        }),
      ).position.illustrative_single_position_liquidation_price.status,
    ).toBe("UNAVAILABLE");

    // 4. Empty / missing tier metadata
    expect(
      evaluatePerpsExitResilience(
        { symbol: "SOL", side: "long", notional_usd: 10_000, leverage: 5 },
        buildM3Snapshot({
          risk_parameters: {
            ...buildM3Snapshot().risk_parameters,
            leverage_tiers: [],
          },
        }),
      ).position.illustrative_single_position_liquidation_price.status,
    ).toBe("UNAVAILABLE");

    // 5. Long with active-tier MMR >= 100% (max_leverage=0.5, maintenance=10000 bps -> m=2.0)
    expect(
      evaluatePerpsExitResilience(
        { symbol: "SOL", side: "long", notional_usd: 10_000, leverage: 2 },
        buildM3Snapshot({
          risk_parameters: {
            ...buildM3Snapshot().risk_parameters,
            maintenance_factor_bps: 10_000,
            leverage_tiers: [{ max_leverage: 0.5, max_size_base_lots: 10_000_000 }],
          },
        }),
      ).position.illustrative_single_position_liquidation_price.status,
    ).toBe("UNAVAILABLE");

    // 6. OI-cap and max-leverage breach disclosure while valid active tier MMR exists
    const limitBreachRes = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 15 },
      buildM3Snapshot({
        risk_parameters: {
          ...buildM3Snapshot().risk_parameters,
          open_interest_cap_base_lots: 50_000, // 500 SOL < 1000 SOL
          leverage_tiers: [{ max_leverage: 10, max_size_base_lots: 200_000 }],
        },
      }),
    );
    const lbLiq = limitBreachRes.position.illustrative_single_position_liquidation_price;
    expect(limitBreachRes.position.market_limits.exceeds_market_oi_cap).toBe(true);
    expect(limitBreachRes.position.market_limits.leverage_exceeds_market_max).toBe(true);
    expect(lbLiq.status).toBe("ESTIMATED");
    expect(lbLiq.methodology_note).toContain("market-wide open-interest cap");
    expect(lbLiq.methodology_note).toContain("active tier maximum");

    // 7. SQLite v3 round-trip compatibility for M3-A assessment
    const tmpDir = mkdtempSync(join(tmpdir(), "exitiq-m3a-sqlite-"));
    const dbPath = join(tmpDir, "m3a.sqlite");
    const repo = new MvpAssessmentRepository(dbPath);
    try {
      const m3Full = evaluatePerpsExitResilience(
        { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
        snap,
      );
      const saved = repo.savePerpsAssessment(m3Full);
      const loaded = repo.getPerpsAssessmentById(saved.saved_id);
      expect(loaded).not.toBeNull();
      expect(loaded!.assessment.exit_execution_estimate.half_spread_bps).toBe(5);
      expect(loaded!.assessment.orderbook_concentration.uniform_tick_grid_status).toBe(
        "EVALUATED",
      );
      expect(
        loaded!.assessment.position.illustrative_single_position_liquidation_price.status,
      ).toBe("ESTIMATED");
      expect(
        loaded!.assessment.position.illustrative_single_position_liquidation_price.price,
      ).toBeCloseTo(84.210526, 5);
    } finally {
      repo.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Milestone M4-A: Query-Safe Transport, Live Market Stats & Recent Fills Analysis", () => {
  const MOCK_M4_MARKETS = [
    {
      symbol: "SOL",
      assetId: 1,
      marketStatus: "active",
      metadata: { name: "Solana", assetClass: "crypto" },
      tickSize: 0.01,
      baseLotsDecimals: 2,
      takerFee: 0.00035,
      makerFee: 0.0001,
      leverageTiers: [{ maxLeverage: 20, maxSizeBaseLots: 50_000_000 }],
      riskFactors: {
        maintenance: 0.5,
        maintenanceBps: 5000,
        backstop: 0.25,
        backstopBps: 2500,
        highRisk: 0.75,
        highRiskBps: 7500,
        upnlBps: 10000,
      },
      fundingIntervalSeconds: 3600,
      fundingPeriodSeconds: 28800,
      openInterestCapBaseLots: "5000000", // 50,000 SOL (5,000,000 / 10^2)
    },
    {
      symbol: "JUP",
      assetId: 2,
      marketStatus: "active",
      metadata: { name: "Jupiter", assetClass: "crypto" },
      tickSize: 0.0001,
      baseLotsDecimals: 0,
      takerFee: 0.00035,
      makerFee: 0.0001,
      leverageTiers: [{ maxLeverage: 10, maxSizeBaseLots: 6_572_030 }],
      riskFactors: {
        maintenance: 0.5,
        maintenanceBps: 5000,
        backstop: 0.25,
        backstopBps: 2500,
        highRisk: 0.75,
        highRiskBps: 7500,
        upnlBps: 10000,
      },
      fundingIntervalSeconds: 3600,
      fundingPeriodSeconds: 28800,
      openInterestCapBaseLots: "6572030", // 6,572,030 JUP (dec=0)
    },
    {
      symbol: "kBONK",
      assetId: 3,
      marketStatus: "active",
      metadata: { name: "1000BONK", assetClass: "crypto" },
      tickSize: 0.00001,
      baseLotsDecimals: -2,
      takerFee: 0.00035,
      makerFee: 0.0001,
      leverageTiers: [{ maxLeverage: 10, maxSizeBaseLots: 14_349_261 }],
      riskFactors: {
        maintenance: 0.5,
        maintenanceBps: 5000,
        backstop: 0.25,
        backstopBps: 2500,
        highRisk: 0.75,
        highRiskBps: 7500,
        upnlBps: 10000,
      },
      fundingIntervalSeconds: 3600,
      fundingPeriodSeconds: 28800,
      openInterestCapBaseLots: "14349261", // 1,434,926,100 kBONK (dec=-2)
    },
  ];

  const MOCK_SOL_STATS_PAYLOAD = {
    symbol: "SOL-PERP",
    timestamp_ms: "1735747200000",
    mark_price: 100.0,
    oracle_price: 99.95,
    prev_day_mark_price: 96.0,
    open_interest: 12500.5, // human SOL units (NOT scaled by baseLotsDecimals=2!)
    day_volume_usd: 25_000_000.0,
    day_volume_base: 250_000.0,
    current_funding_rate: 0.0000125,
    eight_hour_funding_rate: 0.0001,
    annualized_funding_rate: 0.1095,
    circulating_supply: 480_000_000,
    market_cap: null,
  };

  const MOCK_JUP_STATS_PAYLOAD = {
    symbol: "JUP",
    timestamp_ms: "1735747205000",
    mark_price: 0.5,
    oracle_price: 0.4998,
    prev_day_mark_price: 0.48,
    open_interest: 1_314_406, // 20% of 6,572,030 JUP cap
    day_volume_usd: 1_000_000,
    day_volume_base: 2_000_000,
    current_funding_rate: 0.00002,
    eight_hour_funding_rate: 0.00016,
    annualized_funding_rate: 0.1752,
  };

  const MOCK_SOL_FILLS_PAYLOAD = {
    data: [
      // Multi-fill taker sell (long close) across 2 prices in txSigSell1:
      // 100 SOL @ 100.00 ($10,000) + 100 SOL @ 99.80 ($9,980) -> total 200 SOL, $19,980, VWAP = 99.90
      // touch = max(100, 99.8) = 100.00 -> sweep = (100 - 99.9)/100 * 10000 = 10.00 bps
      {
        marketSymbol: "SOL-PERP",
        baseQty: "-100.0",
        quoteQty: "9980.0",
        price: "99.80",
        timestamp: "2026-12-31T12:05:00Z",
        transactionSignature: "txSigSell1",
        instructionType: "PlaceMarketOrder",
      },
      {
        marketSymbol: "SOL-PERP",
        baseQty: "-100.0",
        quoteQty: "10000.0",
        price: "100.00",
        timestamp: "2026-12-31T12:05:00Z",
        transactionSignature: "txSigSell1",
        instructionType: "PlaceMarketOrder",
      },
      // Multi-fill taker buy (short cover) across 2 prices in txSigBuy1:
      // 50 SOL @ 100.10 ($5,005) + 50 SOL @ 100.30 ($5,015) -> total 100 SOL, $10,020, VWAP = 100.20
      // touch = min(100.10, 100.30) = 100.10 -> sweep = (100.20 - 100.10)/100.10 * 10000 = 9.99 bps
      {
        marketSymbol: "SOL-PERP",
        baseQty: "50.0",
        quoteQty: "-5015.0",
        price: "100.30",
        timestamp: "2026-12-31T12:03:00Z",
        transactionSignature: "txSigBuy1",
        instructionType: "PlaceMarketOrder",
      },
      {
        marketSymbol: "SOL-PERP",
        baseQty: "50.0",
        quoteQty: "-5005.0",
        price: "100.10",
        timestamp: "2026-12-31T12:03:00Z",
        transactionSignature: "txSigBuy1",
        instructionType: "PlaceMarketOrder",
      },
      // Segregated non-PlaceMarketOrder instructions
      {
        marketSymbol: "SOL-PERP",
        baseQty: "-500.0",
        quoteQty: "50000.0",
        price: "100.00",
        timestamp: "2026-12-31T12:02:00Z",
        transactionSignature: "txSigCrank1",
        instructionType: "UncrossCrank",
      },
      {
        marketSymbol: "SOL-PERP",
        baseQty: "-1000.0",
        quoteQty: "99500.0",
        price: "99.50",
        timestamp: "2026-12-31T12:01:00Z",
        transactionSignature: "txSigLiq1",
        instructionType: "LiquidateViaMarketOrder",
      },
      {
        marketSymbol: "SOL-PERP",
        baseQty: "20.0",
        quoteQty: "-2000.0",
        price: "100.00",
        timestamp: "2026-12-31T12:00:00Z",
        transactionSignature: "txSigUnknown1",
        instructionType: "ExecuteConditionalOrders",
      },
    ],
    hasMore: true,
    nextCursor: "eyJzbG90IjozODI5MTA0NDV9",
    prevCursor: null,
  };

  it("validates official OpenAPI REST schemas for stats/latest and trades/fills + timestamp boundaries", () => {
    const parsedSol = PhoenixLatestMarketStatsResponseSchema.parse(
      MOCK_SOL_STATS_PAYLOAD,
    );
    expect(parsedSol.open_interest).toBe(12500.5);
    expect(parsedSol.circulating_supply).toBe(480_000_000);
    expect(parsedSol.market_cap).toBeNull();

    const parsedJup = PhoenixLatestMarketStatsResponseSchema.parse(
      MOCK_JUP_STATS_PAYLOAD,
    );
    expect(parsedJup.circulating_supply).toBeUndefined();
    expect(parsedJup.market_cap).toBeUndefined();

    // Reject camelCase or stringified numbers on stats/latest
    expect(() =>
      PhoenixLatestMarketStatsResponseSchema.parse({
        ...MOCK_SOL_STATS_PAYLOAD,
        open_interest: "12500.5",
      }),
    ).toThrow();
    expect(() =>
      PhoenixLatestMarketStatsResponseSchema.parse({
        ...MOCK_SOL_STATS_PAYLOAD,
        timestamp_ms: 1735747200000,
      }),
    ).toThrow();

    // JsSafeU64 timestamp boundaries
    expect(parseJsSafeUint64TimestampMs("0")).toEqual({
      timestamp_ms: 0,
      timestamp_utc: "1970-01-01T00:00:00.000Z",
    });
    expect(parseJsSafeUint64TimestampMs("1735747200000")).toEqual({
      timestamp_ms: 1735747200000,
      timestamp_utc: "2025-01-01T16:00:00.000Z",
    });
    expect(parseJsSafeUint64TimestampMs("18446744073709551615")).toBeNull(); // exceeds Date/MAX_SAFE_INTEGER
    expect(parseJsSafeUint64TimestampMs("8640000000000001")).toBeNull(); // exceeds JS Date max
    expect(parseJsSafeUint64TimestampMs("-100")).toBeNull();
    expect(parseJsSafeUint64TimestampMs("")).toBeNull();

    // FillsResponse exact envelope and open-ended instructionType
    const parsedFills = PhoenixFillsResponseSchema.parse(MOCK_SOL_FILLS_PAYLOAD);
    expect(parsedFills.data).toHaveLength(7);
    expect(parsedFills.hasMore).toBe(true);
    expect(parsedFills.nextCursor).toBe("eyJzbG90IjozODI5MTA0NDV9");
    expect(parsedFills.prevCursor).toBeNull();

    // Reject WebSocket-style { fills: [...] } envelope
    expect(() =>
      PhoenixFillsResponseSchema.parse({
        symbol: "SOL",
        fills: MOCK_SOL_FILLS_PAYLOAD.data,
      }),
    ).toThrow();
  });

  it("fills-analyzer: strict decimal/timestamp parsing, tx grouping, order-independence, mixed-sign safety, segregation, 5-sweep cap, and <3KB budget", () => {
    // 1. Strict decimal and timestamp parser rejections
    for (const badDec of [
      "",
      " ",
      " 10.5",
      "10.5 ",
      "NaN",
      "Infinity",
      "-Infinity",
      "0x10",
      "1_000",
      "abc",
      null,
      undefined,
      true,
      false,
      123,
      {},
      [],
    ]) {
      expect(parseStrictFillDecimal(badDec)).toBeNull();
    }
    expect(parseStrictFillDecimal("-12.345")).toBe(-12.345);
    expect(parseStrictFillDecimal("1.5e-6")).toBe(1.5e-6);

    expect(parseStrictFillTimestampMs("2026-12-31T12:05:00Z")).not.toBeNull();
    expect(parseStrictFillTimestampMs("2026-02-30T00:00:00Z")).toBeNull(); // invalid calendar date
    expect(parseStrictFillTimestampMs("2026-12-31 12:05:00")).toBeNull();
    expect(parseStrictFillTimestampMs("1735747200000")).toBeNull();
    expect(parseStrictFillTimestampMs("")).toBeNull();

    // 2. Order independence: newest-first vs oldest-first produce identical analytics
    const summaryDesc = summarizeRecentPhoenixFills(MOCK_SOL_FILLS_PAYLOAD.data, {
      hasMore: true,
    });
    const summaryAsc = summarizeRecentPhoenixFills(
      [...MOCK_SOL_FILLS_PAYLOAD.data].reverse(),
      { hasMore: true },
    );

    expect(summaryDesc).toEqual(summaryAsc);
    expect(summaryDesc.available).toBe(true);
    expect(summaryDesc.status).toBe("available");
    expect(summaryDesc.raw_fills_count).toBe(7);
    expect(summaryDesc.discarded_rows_count).toBe(0);
    expect(summaryDesc.mixed_direction_tx_count).toBe(0);
    expect(summaryDesc.signed_direction_convention_observed).toBe(
      "BOTH_SIGNS_OBSERVED",
    );
    expect(summaryDesc.window_start_utc).toBe("2026-12-31T12:00:00.000Z");
    expect(summaryDesc.window_end_utc).toBe("2026-12-31T12:05:00.000Z");
    expect(summaryDesc.window_span_seconds).toBe(300);

    // PlaceMarketOrder aggregates strictly exclude UncrossCrank ($50k) & Liquidation ($99.5k)
    expect(summaryDesc.market_order_count).toBe(2);
    expect(summaryDesc.taker_sell_order_count).toBe(1);
    expect(summaryDesc.taker_buy_order_count).toBe(1);
    expect(summaryDesc.max_market_order_usd).toBe(19980);
    expect(summaryDesc.median_market_order_usd).toBe(15000); // (10020 + 19980) / 2
    expect(summaryDesc.total_market_order_volume_usd).toBe(30000);
    expect(summaryDesc.multi_level_sweep_count).toBe(2);
    expect(summaryDesc.max_observed_intra_tx_sweep_bps).toBe(10);

    // Exact VWAP and touch price checks
    const sellSweep = summaryDesc.top_recent_sweeps[0]!;
    expect(sellSweep.transaction_signature).toBe("txSigSell1");
    expect(sellSweep.taker_side).toBe("taker_sell");
    expect(sellSweep.vwap_price).toBe(99.9);
    expect(sellSweep.touch_price).toBe(100);
    expect(sellSweep.intra_tx_sweep_bps).toBe(10);
    expect(sellSweep.fill_count).toBe(2);
    expect(sellSweep.distinct_price_levels).toBe(2);

    const buySweep = summaryDesc.top_recent_sweeps[1]!;
    expect(buySweep.transaction_signature).toBe("txSigBuy1");
    expect(buySweep.taker_side).toBe("taker_buy");
    expect(buySweep.vwap_price).toBe(100.2);
    expect(buySweep.touch_price).toBe(100.1);
    expect(buySweep.intra_tx_sweep_bps).toBe(9.99);

    // Segregated counts & volumes
    expect(summaryDesc.uncross_crank_fills_count).toBe(1);
    expect(summaryDesc.uncross_crank_volume_usd).toBe(50000);
    expect(summaryDesc.liquidation_fills_count).toBe(1);
    expect(summaryDesc.liquidation_volume_usd).toBe(99500);
    expect(summaryDesc.other_instruction_fills_count).toBe(1);
    expect(summaryDesc.disclosure).toBe(PERPS_RECENT_FILLS_DISCLOSURE);

    // 3. Opposite directions inside one transactionSignature are NEVER netted together
    const mixedSummary = summarizeRecentPhoenixFills([
      {
        marketSymbol: "SOL",
        baseQty: "-10",
        quoteQty: "1000",
        price: "100",
        timestamp: "2026-12-31T12:10:00Z",
        transactionSignature: "txMixed1",
        instructionType: "PlaceMarketOrder",
      },
      {
        marketSymbol: "SOL",
        baseQty: "10",
        quoteQty: "-1020",
        price: "102",
        timestamp: "2026-12-31T12:10:00Z",
        transactionSignature: "txMixed1",
        instructionType: "PlaceMarketOrder",
      },
    ]);
    expect(mixedSummary.mixed_direction_tx_count).toBe(1);
    expect(mixedSummary.market_order_count).toBe(2);
    expect(mixedSummary.taker_sell_order_count).toBe(1);
    expect(mixedSummary.taker_buy_order_count).toBe(1);
    expect(mixedSummary.total_market_order_volume_usd).toBe(2020);
    expect(mixedSummary.max_market_order_usd).toBe(1020);

    // 4. Positive-only (unsigned or buy-only) sample explicitly flags unverified sign convention
    const positiveOnly = summarizeRecentPhoenixFills([
      {
        marketSymbol: "SOL",
        baseQty: "10",
        quoteQty: "1000",
        price: "100",
        timestamp: "2026-12-31T12:10:00Z",
        transactionSignature: "txPos1",
        instructionType: "PlaceMarketOrder",
      },
    ]);
    expect(positiveOnly.signed_direction_convention_observed).toBe(
      "POSITIVE_ONLY_UNVERIFIED_SIGN_CONVENTION",
    );
    expect(positiveOnly.sign_convention_note).toContain("OpenAPI");

    // 5. Malformed rows are discarded cleanly
    const withMalformed = summarizeRecentPhoenixFills([
      {
        marketSymbol: "SOL",
        baseQty: "0",
        quoteQty: "100",
        price: "100",
        timestamp: "2026-12-31T12:10:00Z",
        transactionSignature: "badZeroBase",
        instructionType: "PlaceMarketOrder",
      },
      {
        marketSymbol: "SOL",
        baseQty: "10",
        quoteQty: "0",
        price: "100",
        timestamp: "2026-12-31T12:10:00Z",
        transactionSignature: "badZeroQuote",
        instructionType: "PlaceMarketOrder",
      },
      {
        marketSymbol: "SOL",
        baseQty: "10",
        quoteQty: "1000",
        price: "-5",
        timestamp: "2026-12-31T12:10:00Z",
        transactionSignature: "badNegPrice",
        instructionType: "PlaceMarketOrder",
      },
      {
        marketSymbol: "SOL",
        baseQty: "10",
        quoteQty: "1000",
        price: "100",
        timestamp: "2026-02-30T12:10:00Z",
        transactionSignature: "badDate",
        instructionType: "PlaceMarketOrder",
      },
      null,
    ]);
    expect(withMalformed.discarded_rows_count).toBe(5);
    expect(withMalformed.status).toBe("empty");
    expect(withMalformed.market_order_count).toBe(0);
    expect(withMalformed.median_market_order_usd).toBeNull();

    // 6. Empty feed returns available=true, status="empty"
    const emptySummary = summarizeRecentPhoenixFills([], { hasMore: false });
    expect(emptySummary.available).toBe(true);
    expect(emptySummary.status).toBe("empty");
    expect(emptySummary.market_order_count).toBe(0);
    expect(emptySummary.median_market_order_usd).toBeNull();
    expect(emptySummary.max_market_order_usd).toBeNull();
    expect(emptySummary.top_recent_sweeps).toEqual([]);

    // 7. 200 raw fills with 20 distinct multi-level sweeps -> capped at 5 sweeps and < 3 KB
    const bulkFills = [];
    for (let i = 0; i < 100; i++) {
      const sig = `${"5".repeat(60)}${String(i).padStart(4, "0")}`;
      const ts = new Date(Date.UTC(2026, 11, 31, 12, 0, i % 60)).toISOString();
      bulkFills.push(
        {
          marketSymbol: "SOL-PERP",
          baseQty: "-10",
          quoteQty: "1000",
          price: "100.00",
          timestamp: ts,
          transactionSignature: sig,
          instructionType: "PlaceMarketOrder",
        },
        {
          marketSymbol: "SOL-PERP",
          baseQty: "-10",
          quoteQty: "995",
          price: "99.50",
          timestamp: ts,
          transactionSignature: sig,
          instructionType: "PlaceMarketOrder",
        },
      );
    }
    const bulkSummary = summarizeRecentPhoenixFills(bulkFills, {
      hasMore: true,
    });
    expect(bulkSummary.raw_fills_count).toBe(200);
    expect(bulkSummary.multi_level_sweep_count).toBe(100);
    expect(bulkSummary.top_recent_sweeps.length).toBeLessThanOrEqual(
      MAX_TOP_RECENT_SWEEPS,
    );
    const serialized = JSON.stringify(bulkSummary);
    expect(Buffer.byteLength(serialized, "utf-8")).toBeLessThan(
      MAX_FILLS_SUMMARY_BYTES,
    );
    expect("data" in bulkSummary).toBe(false);
    expect("raw_fills" in bulkSummary).toBe(false);
  });

  it("integrates 5-way concurrent fetch, SOL/JUP/kBONK human base-unit OI math, non-fatal 404/503 degradation, warm stale fallback, and bounded symbol-only caches", async () => {
    let clock = 1_735_747_200_000;
    let statsBehavior: "ok" | "404" | "503" | "mismatch" | "overflow" | "zero" =
      "ok";
    let fillsBehavior: "ok" | "503" | "empty" = "ok";
    const capturedQueries: string[] = [];

    const transport: PhoenixTransport = async (url) => {
      capturedQueries.push(`${url.pathname}${url.search}`);
      const p = url.pathname;
      if (p === "/v1/view/exchange/markets") {
        return { status: 200, bodyText: JSON.stringify(MOCK_M4_MARKETS) };
      }
      if (p === "/v1/view/orderbook/SOL") {
        return {
          status: 200,
          bodyText: JSON.stringify({
            slot: 400_000_000,
            symbol: "SOL",
            bids: [[99.95, 500], [99.9, 1000]],
            asks: [[100.05, 500], [100.1, 1000]],
          }),
        };
      }
      if (p === "/v1/market/SOL/mark-price") {
        return {
          status: 200,
          bodyText: JSON.stringify({
            slot: 400_000_002,
            symbol: "SOL",
            markPrice: { price: 100.0, slot: 400_000_002 },
          }),
        };
      }
      if (p === "/v1/funding/SOL/rates") {
        return {
          status: 200,
          bodyText: JSON.stringify({
            symbol: "SOL",
            rates: [{ timestamp: 1735747000, fundingRatePercentage: "0.0012" }],
          }),
        };
      }
      if (p === "/v1/market/SOL/stats/latest") {
        if (statsBehavior === "404") {
          return { status: 404, bodyText: JSON.stringify({ error: "not ready" }) };
        }
        if (statsBehavior === "503") {
          return {
            status: 503,
            bodyText: JSON.stringify({ error: "stats unavailable" }),
          };
        }
        if (statsBehavior === "mismatch") {
          return {
            status: 200,
            bodyText: JSON.stringify({
              ...MOCK_SOL_STATS_PAYLOAD,
              symbol: "BTC-PERP",
            }),
          };
        }
        if (statsBehavior === "zero") {
          return {
            status: 200,
            bodyText: JSON.stringify({
              ...MOCK_SOL_STATS_PAYLOAD,
              open_interest: 0,
              day_volume_usd: 0,
            }),
          };
        }
        if (statsBehavior === "overflow") {
          return {
            status: 200,
            bodyText: JSON.stringify({
              ...MOCK_SOL_STATS_PAYLOAD,
              open_interest: 1e308,
            }),
          };
        }
        return { status: 200, bodyText: JSON.stringify(MOCK_SOL_STATS_PAYLOAD) };
      }
      if (p === "/v1/trades/SOL/fills") {
        expect(url.search).toBe("?limit=200");
        if (fillsBehavior === "503") {
          return { status: 503, bodyText: JSON.stringify({ error: "fills down" }) };
        }
        if (fillsBehavior === "empty") {
          return {
            status: 200,
            bodyText: JSON.stringify({ data: [], hasMore: false }),
          };
        }
        return { status: 200, bodyText: JSON.stringify(MOCK_SOL_FILLS_PAYLOAD) };
      }
      if (p === "/v1/view/orderbook/JUP") {
        return {
          status: 200,
          bodyText: JSON.stringify({
            slot: 400_000_010,
            symbol: "JUP",
            bids: [[0.4995, 200_000]],
            asks: [[0.5005, 200_000]],
          }),
        };
      }
      if (p === "/v1/market/JUP/mark-price") {
        return {
          status: 200,
          bodyText: JSON.stringify({
            slot: 400_000_010,
            symbol: "JUP",
            markPrice: { price: 0.5, slot: 400_000_010 },
          }),
        };
      }
      if (p === "/v1/funding/JUP/rates") {
        return { status: 200, bodyText: JSON.stringify({ symbol: "JUP", rates: [] }) };
      }
      if (p === "/v1/market/JUP/stats/latest") {
        return { status: 200, bodyText: JSON.stringify(MOCK_JUP_STATS_PAYLOAD) };
      }
      if (p === "/v1/trades/JUP/fills") {
        return {
          status: 200,
          bodyText: JSON.stringify({ data: [], hasMore: false }),
        };
      }
      if (p === "/v1/view/orderbook/kBONK") {
        return {
          status: 200,
          bodyText: JSON.stringify({
            slot: 400_000_020,
            symbol: "kBONK",
            bids: [[0.01, 50_000_000]],
            asks: [[0.0101, 50_000_000]],
          }),
        };
      }
      if (p === "/v1/market/kBONK/mark-price") {
        return {
          status: 200,
          bodyText: JSON.stringify({
            slot: 400_000_020,
            symbol: "kBONK",
            markPrice: { price: 0.01, slot: 400_000_020 },
          }),
        };
      }
      if (p === "/v1/funding/kBONK/rates") {
        return { status: 200, bodyText: JSON.stringify({ symbol: "kBONK", rates: [] }) };
      }
      if (p === "/v1/market/kBONK/stats/latest") {
        return {
          status: 200,
          bodyText: JSON.stringify({
            ...MOCK_JUP_STATS_PAYLOAD,
            symbol: "kBONK",
            mark_price: 0.01,
            oracle_price: 0.01,
            open_interest: 2_000_000_000, // exceeds 1,434,926,100 kBONK cap -> headroom clamps to 0
          }),
        };
      }
      if (p === "/v1/trades/kBONK/fills") {
        return {
          status: 200,
          bodyText: JSON.stringify({ data: [], hasMore: false }),
        };
      }
      return { status: 404, bodyText: JSON.stringify({ error: "not found" }) };
    };

    const client = new PhoenixPerpsClient({
      transport,
      nowMs: () => clock,
      maxRetries: 0,
      maxSymbolCacheEntries: 2, // test bounded FIFO eviction
    });

    // 1. SOL live stats ("SOL-PERP" matches "SOL") + fills + engine context
    const solSnap = await client.getMarketSnapshot("SOL");
    expect(solSnap.data_freshness.slot_skew).toBe(2); // strictly orderbook vs mark-price only
    expect(solSnap.data_freshness.endpoints_queried).toEqual([
      "/v1/view/exchange/markets",
      "/v1/view/orderbook/SOL",
      "/v1/market/SOL/mark-price",
      "/v1/funding/SOL/rates",
      "/v1/market/SOL/stats/latest",
      "/v1/trades/SOL/fills?limit=200",
    ]);
    expect(solSnap.market_stats?.available).toBe(true);
    expect(solSnap.market_stats?.open_interest_base).toBe(12500.5); // human SOL, NOT 125.005
    expect(solSnap.market_stats?.open_interest_usd).toBe(1_250_050);

    const solAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 100_000, leverage: 5 },
      solSnap,
    );
    const msc = solAssess.market_stats_context!;
    expect(msc.available).toBe(true);
    expect(msc.oracle_price).toBe(99.95);
    expect(msc.open_interest_base).toBe(12500.5);
    expect(msc.open_interest_usd).toBe(1_250_050);
    // Position is 1,000 SOL vs 12,500.5 SOL OI -> 8.00%
    expect(msc.position_pct_of_open_interest).toBe(8);
    // $100k vs $25M 24h volume -> 0.4%
    expect(msc.position_pct_of_day_volume).toBe(0.4);
    // Cap is 5,000,000 lots @ dec=2 = 50,000 SOL -> utilization = 12500.5 / 50000 = 25.00%
    expect(msc.current_market_oi_utilization_pct).toBe(25);
    // Remaining market-wide headroom = 50,000 - 12,500.5 = 37,499.5 SOL ($3,749,950)
    expect(msc.remaining_market_oi_headroom_base).toBe(37499.5);
    expect(msc.remaining_market_oi_headroom_usd).toBe(3_749_950);
    expect(msc.oi_headroom_scope_note).toBe(PERPS_OI_HEADROOM_SCOPE_NOTE);

    const rfc = solAssess.recent_fills_context!;
    expect(rfc.available).toBe(true);
    expect(rfc.status).toBe("available");
    expect(rfc.closing_direction_taker_side).toBe("taker_sell");
    expect(rfc.closing_direction_order_count).toBe(1);
    expect(rfc.opposite_direction_order_count).toBe(1);
    expect(rfc.position_vs_max_recent_fill_multiple).toBe(5.01); // 100000 / 19980
    expect(rfc.position_vs_median_recent_fill_multiple).toBe(6.67); // 100000 / 15000
    expect(rfc.disclosure).toBe(PERPS_RECENT_FILLS_DISCLOSURE);

    // 2. Warm stale-cache fallback when stats and fills fail after TTL expiry
    clock += 20_000; // past 15s stats/fills TTL
    statsBehavior = "503";
    fillsBehavior = "503";
    const staleSnap = await client.getMarketSnapshot("SOL");
    expect(staleSnap.market_stats?.available).toBe(true);
    expect(staleSnap.market_stats?.freshness_status).toBe("stale");
    expect(staleSnap.market_stats?.warning).toContain("stale");
    expect(staleSnap.recent_fills?.available).toBe(true);
    expect(staleSnap.recent_fills?.freshness_status).toBe("stale");
    expect(staleSnap.recent_fills?.warning).toContain("stale");
    // Core snapshot freshness & slot_skew remain unaffected by optional feed staleness
    expect(staleSnap.data_freshness.freshness_status).toBe("live");
    expect(staleSnap.data_freshness.slot_skew).toBe(2);

    // 3. JUP & kBONK verify human base units, negative decimals, clamped headroom, and bounded cache cardinality (max=2)
    const jupSnap = await client.getMarketSnapshot("JUP");
    const jupAssess = evaluatePerpsExitResilience(
      { symbol: "JUP", side: "short", notional_usd: 50_000, leverage: 5 },
      jupSnap,
    );
    expect(jupAssess.market_stats_context?.current_market_oi_utilization_pct).toBe(20);
    expect(jupAssess.market_stats_context?.remaining_market_oi_headroom_base).toBe(
      5_257_624,
    );
    expect(jupAssess.recent_fills_context?.status).toBe("empty");
    expect(jupAssess.recent_fills_context?.position_vs_max_recent_fill_multiple).toBeNull();

    const bonkSnap = await client.getMarketSnapshot("kBONK");
    const bonkAssess = evaluatePerpsExitResilience(
      { symbol: "kBONK", side: "long", notional_usd: 10_000, leverage: 2 },
      bonkSnap,
    );
    // open_interest (2B kBONK) > cap (1.4349261B kBONK) -> remaining headroom clamped to 0
    expect(bonkAssess.market_stats_context?.remaining_market_oi_headroom_base).toBe(0);
    expect(bonkAssess.market_stats_context?.remaining_market_oi_headroom_usd).toBe(0);

    const cacheDiag = client.getCacheDiagnostics();
    expect(cacheDiag.statsSize).toBe(2); // SOL evicted FIFO when kBONK entered
    expect(cacheDiag.fillsSize).toBe(2);
    expect(cacheDiag.statsKeys).toEqual(["JUP", "kBONK"]);
    expect(cacheDiag.fillsKeys).toEqual(["JUP", "kBONK"]);
    for (const k of [...cacheDiag.statsKeys, ...cacheDiag.fillsKeys]) {
      expect(k).not.toContain("?");
      expect(k).not.toContain("/");
    }

    // 4. Cold 404, symbol mismatch, zero denominators, and overflow safety
    const coldClient = new PhoenixPerpsClient({
      transport,
      nowMs: () => clock,
      maxRetries: 0,
    });
    statsBehavior = "404";
    fillsBehavior = "503";
    const coldFailSnap = await coldClient.getMarketSnapshot("SOL");
    expect(coldFailSnap.market_stats?.available).toBe(false);
    expect(coldFailSnap.market_stats?.status).toBe("unavailable");
    expect(coldFailSnap.recent_fills?.available).toBe(false);
    expect(coldFailSnap.recent_fills?.status).toBe("unavailable");

    const mismatchClient = new PhoenixPerpsClient({ transport, maxRetries: 0 });
    statsBehavior = "mismatch";
    fillsBehavior = "empty";
    const mismatchSnap = await mismatchClient.getMarketSnapshot("SOL");
    expect(mismatchSnap.market_stats?.available).toBe(false);
    expect(mismatchSnap.market_stats?.warning).toContain("mismatch");

    const zeroClient = new PhoenixPerpsClient({ transport, maxRetries: 0 });
    statsBehavior = "zero";
    const zeroSnap = await zeroClient.getMarketSnapshot("SOL");
    const zeroAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_000, leverage: 2 },
      zeroSnap,
    );
    expect(zeroAssess.market_stats_context?.open_interest_base).toBe(0);
    expect(zeroAssess.market_stats_context?.position_pct_of_open_interest).toBeNull();
    expect(zeroAssess.market_stats_context?.position_pct_of_day_volume).toBeNull();

    const overflowClient = new PhoenixPerpsClient({ transport, maxRetries: 0 });
    statsBehavior = "overflow";
    const overflowSnap = await overflowClient.getMarketSnapshot("SOL");
    expect(overflowSnap.market_stats?.open_interest_usd).toBeNull();
    const overflowAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_000, leverage: 2 },
      overflowSnap,
    );
    expect(overflowAssess.market_stats_context?.open_interest_usd).toBeNull();
    expect(
      overflowAssess.market_stats_context?.remaining_market_oi_headroom_base,
    ).toBe(0);
    expect(capturedQueries).toContain("/v1/trades/SOL/fills?limit=200");
  });

  it("preserves SQLite schema v3 backward compatibility and rejects malformed optional M4 assessment sub-objects", () => {
    expect(CURRENT_SQLITE_SCHEMA_VERSION).toBe(3);

    // Pre-M4 snapshot (no market_stats / recent_fills) must NOT fabricate M4 context fields
    const preM4Snap: PerpsMarketSnapshot = {
      schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
      source: "PHOENIX_PERPS_PUBLIC_REST_API",
      source_base_url: "https://perp-api.phoenix.trade",
      read_only: true,
      symbol: "SOL",
      market: {
        symbol: "SOL",
        name: "Solana",
        asset_class: "crypto",
        market_status: "active",
        max_leverage: 20,
        taker_fee_bps: 3.5,
        maker_fee_bps: 1,
        maintenance_bps_of_initial: 5000,
        funding_interval_seconds: 3600,
        isolated_only: false,
        tick_size: 0.01,
        market_pubkey: null,
        slot: 400_000_000,
      },
      mark_price: 100,
      mark_price_slot: 400_000_000,
      orderbook_slot: 400_000_000,
      best_bid: 99.95,
      best_ask: 100.05,
      mid_price: 100,
      spread_bps: 10,
      bids: [[99.95, 500]],
      asks: [[100.05, 500]],
      total_bid_depth_usd: 49975,
      total_ask_depth_usd: 50025,
      bid_levels_count: 1,
      ask_levels_count: 1,
      funding: {
        available: false,
        latest_rate_pct_per_interval: null,
        annualized_rate_pct_est: null,
        latest_timestamp_utc: null,
        interval_seconds: 3600,
        sample_count: 0,
        warning: null,
      },
      risk_parameters: {
        max_leverage: 20,
        initial_margin_rate_pct: 5,
        maintenance_factor_bps: 5000,
        implied_single_position_mmr_pct: 2.5,
        cancel_order_factor_bps: null,
        backstop_factor_bps: null,
        high_risk_factor_bps: null,
        taker_fee_rate: 0.00035,
        maker_fee_rate: 0.0001,
      },
      data_freshness: {
        fetched_at_utc: "2026-12-31T12:00:00.000Z",
        age_seconds: 0,
        freshness_status: "live",
        from_cache: false,
        upstream_warning: null,
        endpoints_queried: [],
      },
    };

    const preM4Assess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_000, leverage: 5 },
      preM4Snap,
    );
    expect(preM4Assess.market_stats_context).toBeUndefined();
    expect(preM4Assess.recent_fills_context).toBeUndefined();
    expect(isValidStoredPerpsAssessment(preM4Assess)).toBe(true);

    // M4 assessment round-trips cleanly through SQLite v3
    const m4Snap: PerpsMarketSnapshot = {
      ...preM4Snap,
      market_stats: {
        available: true,
        status: "available",
        freshness_status: "live",
        from_cache: false,
        fetched_at_utc: "2026-12-31T12:05:00.000Z",
        stats_timestamp_ms: 1735747200000,
        stats_timestamp_utc: "2025-01-01T16:00:00.000Z",
        upstream_symbol: "SOL-PERP",
        mark_price: 100,
        oracle_price: 99.95,
        prev_day_mark_price: 96,
        open_interest_base: 12500.5,
        open_interest_usd: 1250050,
        day_volume_base: 250000,
        day_volume_usd: 25000000,
        current_funding_rate: 0.0000125,
        eight_hour_funding_rate: 0.0001,
        annualized_funding_rate: 0.1095,
        circulating_supply: null,
        market_cap: null,
        warning: null,
      },
      recent_fills: summarizeRecentPhoenixFills(MOCK_SOL_FILLS_PAYLOAD.data, {
        hasMore: true,
        fetchedAtUtc: "2026-12-31T12:05:00.000Z",
      }),
    };
    const m4Assess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_000, leverage: 5 },
      m4Snap,
    );
    expect(isValidStoredPerpsAssessment(m4Assess)).toBe(true);

    // Reject malformed optional M4 sub-objects
    expect(
      isValidStoredPerpsAssessment({
        ...m4Assess,
        market_stats_context: {
          ...m4Assess.market_stats_context!,
          open_interest_base: Number.NaN,
        },
      }),
    ).toBe(false);
    expect(
      isValidStoredPerpsAssessment({
        ...m4Assess,
        market_stats_context: "corrupt",
      }),
    ).toBe(false);
    expect(
      isValidStoredPerpsAssessment({
        ...m4Assess,
        recent_fills_context: {
          ...m4Assess.recent_fills_context!,
          raw_fills: MOCK_SOL_FILLS_PAYLOAD.data,
        },
      }),
    ).toBe(false);
    expect(
      isValidStoredPerpsAssessment({
        ...m4Assess,
        recent_fills_context: {
          ...m4Assess.recent_fills_context!,
          top_recent_sweeps: new Array(6).fill(
            m4Assess.recent_fills_context!.top_recent_sweeps[0],
          ),
        },
      }),
    ).toBe(false);

    const tmpDir = mkdtempSync(join(tmpdir(), "exitiq-m4a-sqlite-"));
    const dbPath = join(tmpDir, "m4a.sqlite");
    const repo = new MvpAssessmentRepository(dbPath);
    try {
      const savedPre = repo.savePerpsAssessment(preM4Assess);
      const loadedPre = repo.getPerpsAssessmentById(savedPre.saved_id);
      expect(loadedPre?.assessment.market_stats_context).toBeUndefined();

      const savedM4 = repo.savePerpsAssessment(m4Assess);
      const loadedM4 = repo.getPerpsAssessmentById(savedM4.saved_id);
      expect(loadedM4?.assessment.market_stats_context?.open_interest_base).toBe(
        12500.5,
      );
      expect(loadedM4?.assessment.recent_fills_context?.market_order_count).toBe(
        2,
      );
    } finally {
      repo.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("M4A-01 / ACC-01: uses explicit non-overclaiming direction_inference_status and preserves null/unknown direction across engine and SQLite persistence", () => {
    // 1. Positive-only unsigned multi-level sweep feed
    const positiveOnlyFills = [
      {
        marketSymbol: "SOL",
        baseQty: "100",
        quoteQty: "10000",
        price: "100.00",
        timestamp: "2026-12-31T12:10:00Z",
        transactionSignature: "txPosSweep1",
        instructionType: "PlaceMarketOrder",
      },
      {
        marketSymbol: "SOL",
        baseQty: "100",
        quoteQty: "10040",
        price: "100.40",
        timestamp: "2026-12-31T12:10:00Z",
        transactionSignature: "txPosSweep1",
        instructionType: "PlaceMarketOrder",
      },
    ];
    const posSummary = summarizeRecentPhoenixFills(positiveOnlyFills);
    expect("direction_attribution_verified" in posSummary).toBe(false);
    expect(posSummary.signed_direction_convention_observed).toBe(
      "POSITIVE_ONLY_UNVERIFIED_SIGN_CONVENTION",
    );
    expect(posSummary.direction_inference_status).toBe(
      "UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION",
    );
    expect(posSummary.taker_sell_order_count).toBeNull();
    expect(posSummary.taker_buy_order_count).toBeNull();
    expect(posSummary.max_observed_intra_tx_sweep_bps).toBeNull();
    // Direction-independent aggregates remain exact
    expect(posSummary.market_order_count).toBe(1);
    expect(posSummary.total_market_order_volume_usd).toBe(20040);
    expect(posSummary.median_market_order_usd).toBe(20040);
    expect(posSummary.max_market_order_usd).toBe(20040);
    expect(posSummary.multi_level_sweep_count).toBe(1);
    expect(posSummary.top_recent_sweeps[0]?.taker_side).toBe("unknown");
    expect(posSummary.top_recent_sweeps[0]?.touch_price).toBeNull();
    expect(posSummary.top_recent_sweeps[0]?.intra_tx_sweep_bps).toBeNull();
    expect(posSummary.top_recent_sweeps[0]?.vwap_price).toBe(100.2);

    // 2. Both Long and Short positions must receive null directional counts (never 0 or N)
    const baseSnap: PerpsMarketSnapshot = {
      schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
      source: "PHOENIX_PERPS_PUBLIC_REST_API",
      source_base_url: "https://perp-api.phoenix.trade",
      read_only: true,
      symbol: "SOL",
      market: {
        symbol: "SOL",
        name: "Solana",
        asset_class: "crypto",
        market_status: "active",
        max_leverage: 20,
        taker_fee_bps: 3.5,
        maker_fee_bps: 1,
        maintenance_bps_of_initial: 5000,
        funding_interval_seconds: 3600,
        isolated_only: false,
        tick_size: 0.01,
        market_pubkey: null,
        slot: 400_000_000,
      },
      mark_price: 100,
      mark_price_slot: 400_000_000,
      orderbook_slot: 400_000_000,
      best_bid: 99.95,
      best_ask: 100.05,
      mid_price: 100,
      spread_bps: 10,
      bids: [[99.95, 500]],
      asks: [[100.05, 500]],
      total_bid_depth_usd: 49975,
      total_ask_depth_usd: 50025,
      bid_levels_count: 1,
      ask_levels_count: 1,
      funding: {
        available: false,
        latest_rate_pct_per_interval: null,
        annualized_rate_pct_est: null,
        latest_timestamp_utc: null,
        interval_seconds: 3600,
        sample_count: 0,
        warning: null,
      },
      recent_fills: posSummary,
      risk_parameters: {
        max_leverage: 20,
        initial_margin_rate_pct: 5,
        maintenance_factor_bps: 5000,
        implied_single_position_mmr_pct: 2.5,
        cancel_order_factor_bps: null,
        backstop_factor_bps: null,
        high_risk_factor_bps: null,
        taker_fee_rate: 0.00035,
        maker_fee_rate: 0.0001,
      },
      data_freshness: {
        fetched_at_utc: "2026-12-31T12:10:00.000Z",
        age_seconds: 0,
        freshness_status: "live",
        from_cache: false,
        upstream_warning: null,
        endpoints_queried: [],
      },
    };

    const longUnverified = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_000, leverage: 5 },
      baseSnap,
    );
    expect(
      "direction_attribution_verified" in longUnverified.recent_fills_context!,
    ).toBe(false);
    expect(
      longUnverified.recent_fills_context?.direction_inference_status,
    ).toBe("UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION");
    expect(longUnverified.recent_fills_context?.closing_direction_order_count).toBeNull();
    expect(longUnverified.recent_fills_context?.opposite_direction_order_count).toBeNull();
    expect(longUnverified.recent_fills_context?.top_recent_sweeps[0]?.taker_side).toBe("unknown");
    expect(isValidStoredPerpsAssessment(longUnverified)).toBe(true);

    const shortUnverified = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "short", notional_usd: 10_000, leverage: 5 },
      baseSnap,
    );
    expect(
      shortUnverified.recent_fills_context?.direction_inference_status,
    ).toBe("UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION");
    expect(shortUnverified.recent_fills_context?.closing_direction_order_count).toBeNull();
    expect(shortUnverified.recent_fills_context?.opposite_direction_order_count).toBeNull();
    expect(isValidStoredPerpsAssessment(shortUnverified)).toBe(true);

    // 3. Negative-only feed with opposite-sign quoteQty > 0 -> EMPIRICAL_OPPOSITE_SIGN_INFERENCE (not "verified")
    const negConsistent = summarizeRecentPhoenixFills([
      {
        marketSymbol: "SOL",
        baseQty: "-50",
        quoteQty: "5000",
        price: "100",
        timestamp: "2026-12-31T12:10:00Z",
        transactionSignature: "txNeg1",
        instructionType: "PlaceMarketOrder",
      },
    ]);
    expect(negConsistent.signed_direction_convention_observed).toBe("NEGATIVE_ONLY");
    expect(negConsistent.direction_inference_status).toBe(
      "EMPIRICAL_OPPOSITE_SIGN_INFERENCE",
    );
    expect(negConsistent.taker_sell_order_count).toBe(1);
    expect(negConsistent.taker_buy_order_count).toBe(0);

    // 4. Negative-only feed with contradictory quoteQty < 0 -> UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION
    const negContradictory = summarizeRecentPhoenixFills([
      {
        marketSymbol: "SOL",
        baseQty: "-50",
        quoteQty: "-5000",
        price: "100",
        timestamp: "2026-12-31T12:10:00Z",
        transactionSignature: "txNegBad1",
        instructionType: "PlaceMarketOrder",
      },
    ]);
    expect(negContradictory.direction_inference_status).toBe(
      "UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION",
    );
    expect(negContradictory.taker_sell_order_count).toBeNull();
    expect(negContradictory.taker_buy_order_count).toBeNull();

    // 5. Mixed-sign batch where one row violates opposite-sign base/quote consistency -> UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION
    const mixedInconsistent = summarizeRecentPhoenixFills([
      {
        marketSymbol: "SOL",
        baseQty: "-50",
        quoteQty: "5000",
        price: "100",
        timestamp: "2026-12-31T12:10:00Z",
        transactionSignature: "txMixA",
        instructionType: "PlaceMarketOrder",
      },
      {
        marketSymbol: "SOL",
        baseQty: "50",
        quoteQty: "5000", // same-sign positive -> contradicts opposite-sign pattern!
        price: "100",
        timestamp: "2026-12-31T12:11:00Z",
        transactionSignature: "txMixB",
        instructionType: "PlaceMarketOrder",
      },
    ]);
    expect(mixedInconsistent.signed_direction_convention_observed).toBe(
      "BOTH_SIGNS_OBSERVED",
    );
    expect(mixedInconsistent.direction_inference_status).toBe(
      "UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION",
    );
    expect(mixedInconsistent.taker_sell_order_count).toBeNull();
    expect(mixedInconsistent.taker_buy_order_count).toBeNull();
    expect(mixedInconsistent.market_order_count).toBe(2);
    expect(mixedInconsistent.total_market_order_volume_usd).toBe(10000);

    // 6. Empty feed -> direction_inference_status === "NONE"
    const emptyRes = summarizeRecentPhoenixFills([]);
    expect(emptyRes.direction_inference_status).toBe("NONE");
    expect(emptyRes.taker_sell_order_count).toBeNull();
    expect(emptyRes.taker_buy_order_count).toBeNull();

    // 7. Persistence rejects legacy direction_attribution_verified key and contradictory status/counts,
    //    and preserves exact direction_inference_status + null counts across SQLite round-trip
    expect(
      isValidStoredPerpsAssessment({
        ...longUnverified,
        recent_fills_context: {
          ...longUnverified.recent_fills_context!,
          direction_attribution_verified: true,
        },
      }),
    ).toBe(false);
    expect(
      isValidStoredPerpsAssessment({
        ...longUnverified,
        recent_fills_context: {
          ...longUnverified.recent_fills_context!,
          closing_direction_order_count: 0,
        },
      }),
    ).toBe(false);

    const empiricalSnap: PerpsMarketSnapshot = {
      ...baseSnap,
      recent_fills: summarizeRecentPhoenixFills(MOCK_SOL_FILLS_PAYLOAD.data),
    };
    const empiricalAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_000, leverage: 5 },
      empiricalSnap,
    );
    const noneSnap: PerpsMarketSnapshot = {
      ...baseSnap,
      recent_fills: emptyRes,
    };
    const noneAssess = evaluatePerpsExitResilience(
      { symbol: "SOL", side: "long", notional_usd: 10_000, leverage: 5 },
      noneSnap,
    );

    const tmpDir = mkdtempSync(join(tmpdir(), "exitiq-acc01-sqlite-"));
    const dbPath = join(tmpDir, "acc01.sqlite");
    const repo = new MvpAssessmentRepository(dbPath);
    try {
      const sUnv = repo.savePerpsAssessment(longUnverified);
      const lUnv = repo.getPerpsAssessmentById(sUnv.saved_id);
      expect(lUnv?.assessment.recent_fills_context?.direction_inference_status).toBe(
        "UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION",
      );
      expect(lUnv?.assessment.recent_fills_context?.closing_direction_order_count).toBeNull();
      expect(lUnv?.assessment.recent_fills_context?.opposite_direction_order_count).toBeNull();

      const sEmp = repo.savePerpsAssessment(empiricalAssess);
      const lEmp = repo.getPerpsAssessmentById(sEmp.saved_id);
      expect(lEmp?.assessment.recent_fills_context?.direction_inference_status).toBe(
        "EMPIRICAL_OPPOSITE_SIGN_INFERENCE",
      );
      expect(lEmp?.assessment.recent_fills_context?.closing_direction_order_count).toBe(1);

      const sNone = repo.savePerpsAssessment(noneAssess);
      const lNone = repo.getPerpsAssessmentById(sNone.saved_id);
      expect(lNone?.assessment.recent_fills_context?.direction_inference_status).toBe(
        "NONE",
      );
      expect(lNone?.assessment.recent_fills_context?.closing_direction_order_count).toBeNull();
    } finally {
      repo.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("M4A-02: enforces strict <3072 UTF-8 byte persistence limit, non-negative field checks, strict own-key allowlists, and dangerous-key rejection", () => {
    const baseSnap: PerpsMarketSnapshot = {
      schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
      source: "PHOENIX_PERPS_PUBLIC_REST_API",
      source_base_url: "https://perp-api.phoenix.trade",
      read_only: true,
      symbol: "SOL",
      market: {
        symbol: "SOL",
        name: "Solana",
        asset_class: "crypto",
        market_status: "active",
        max_leverage: 20,
        taker_fee_bps: 3.5,
        maker_fee_bps: 1,
        maintenance_bps_of_initial: 5000,
        funding_interval_seconds: 3600,
        isolated_only: false,
        tick_size: 0.01,
        market_pubkey: null,
        slot: 400_000_000,
      },
      mark_price: 100,
      mark_price_slot: 400_000_000,
      orderbook_slot: 400_000_000,
      best_bid: 99.95,
      best_ask: 100.05,
      mid_price: 100,
      spread_bps: 10,
      bids: [[99.95, 500]],
      asks: [[100.05, 500]],
      total_bid_depth_usd: 49975,
      total_ask_depth_usd: 50025,
      bid_levels_count: 1,
      ask_levels_count: 1,
      funding: {
        available: false,
        latest_rate_pct_per_interval: null,
        annualized_rate_pct_est: null,
        latest_timestamp_utc: null,
        interval_seconds: 3600,
        sample_count: 0,
        warning: null,
      },
      market_stats: {
        available: true,
        status: "available",
        freshness_status: "live",
        from_cache: false,
        fetched_at_utc: "2026-12-31T12:05:00.000Z",
        stats_timestamp_ms: 1735747200000,
        stats_timestamp_utc: "2025-01-01T16:00:00.000Z",
        upstream_symbol: "SOL-PERP",
        mark_price: 100,
        oracle_price: 99.95,
        prev_day_mark_price: 96,
        open_interest_base: 12500.5,
        open_interest_usd: 1250050,
        day_volume_base: 250000,
        day_volume_usd: 25000000,
        current_funding_rate: 0.0000125,
        eight_hour_funding_rate: 0.0001,
        annualized_funding_rate: 0.1095,
        circulating_supply: null,
        market_cap: null,
        warning: null,
      },
      recent_fills: summarizeRecentPhoenixFills(MOCK_SOL_FILLS_PAYLOAD.data, {
        hasMore: true,
        fetchedAtUtc: "2026-12-31T12:05:00.000Z",
      }),
      risk_parameters: {
        max_leverage: 20,
        initial_margin_rate_pct: 5,
        maintenance_factor_bps: 5000,
        implied_single_position_mmr_pct: 2.5,
        cancel_order_factor_bps: null,
        backstop_factor_bps: null,
        high_risk_factor_bps: null,
        base_lots_decimals: 2,
        open_interest_cap_base_lots: 5_000_000,
        open_interest_cap_status: "VALID",
        taker_fee_rate: 0.00035,
        maker_fee_rate: 0.0001,
      },
      data_freshness: {
        fetched_at_utc: "2026-12-31T12:05:00.000Z",
        age_seconds: 0,
        freshness_status: "live",
        from_cache: false,
        upstream_warning: null,
        endpoints_queried: [],
      },
    };

    // Valid M4 assessment with legitimate negative signed metrics (e.g. underwater entry_price)
    const validAssess = evaluatePerpsExitResilience(
      {
        symbol: "SOL",
        side: "long",
        notional_usd: 10_000,
        entry_price: 120,
        collateral_usd: 2_000,
      },
      baseSnap,
    );
    expect(validAssess.position.current_unrealized_pnl_usd).toBeLessThan(0);
    expect(isValidStoredPerpsAssessment(validAssess)).toBe(true);

    // A. Exact UTF-8 byte boundary: 3,071 accepted, 3,072 rejected (ASCII and multi-byte UTF-8)
    const baseRfc = { ...validAssess.recent_fills_context!, warning: "" };
    const baseBytes = Buffer.byteLength(JSON.stringify(baseRfc), "utf-8");
    const padTo3071 = MAX_FILLS_SUMMARY_BYTES - 1 - baseBytes;
    const rfc3071 = { ...baseRfc, warning: "a".repeat(padTo3071) };
    expect(Buffer.byteLength(JSON.stringify(rfc3071), "utf-8")).toBe(3071);
    expect(
      isValidStoredPerpsAssessment({
        ...validAssess,
        recent_fills_context: rfc3071,
      }),
    ).toBe(true);

    const rfc3072 = { ...baseRfc, warning: "a".repeat(padTo3071 + 1) };
    expect(Buffer.byteLength(JSON.stringify(rfc3072), "utf-8")).toBe(3072);
    expect(
      isValidStoredPerpsAssessment({
        ...validAssess,
        recent_fills_context: rfc3072,
      }),
    ).toBe(false);

    // Multi-byte UTF-8 (4-byte emoji) where JS string length < 3072 but UTF-8 bytes === 3072
    const emojiCount = Math.floor((padTo3071 + 1) / 4);
    const remAscii = padTo3071 + 1 - emojiCount * 4;
    const multiByte3072 = {
      ...baseRfc,
      warning: "🔥".repeat(emojiCount) + "x".repeat(remAscii),
    };
    expect(JSON.stringify(multiByte3072).length).toBeLessThan(3072);
    expect(Buffer.byteLength(JSON.stringify(multiByte3072), "utf-8")).toBe(3072);
    expect(
      isValidStoredPerpsAssessment({
        ...validAssess,
        recent_fills_context: multiByte3072,
      }),
    ).toBe(false);

    // B. Negative values rejected on every non-negative metric family
    const nonNegativeStatsKeys = [
      "oracle_price",
      "open_interest_base",
      "open_interest_usd",
      "day_volume_base",
      "day_volume_usd",
      "position_pct_of_open_interest",
      "position_pct_of_day_volume",
      "current_market_oi_utilization_pct",
      "remaining_market_oi_headroom_base",
      "remaining_market_oi_headroom_usd",
    ] as const;
    for (const k of nonNegativeStatsKeys) {
      expect(
        isValidStoredPerpsAssessment({
          ...validAssess,
          market_stats_context: { ...validAssess.market_stats_context!, [k]: -1 },
        }),
        `market_stats_context.${k} = -1`,
      ).toBe(false);
    }
    expect(
      isValidStoredPerpsAssessment({
        ...validAssess,
        market_stats_context: {
          ...validAssess.market_stats_context!,
          oracle_price: 0,
        },
      }),
    ).toBe(false);

    const nonNegativeFillsKeys = [
      "median_market_order_usd",
      "max_market_order_usd",
      "total_market_order_volume_usd",
      "max_observed_intra_tx_sweep_bps",
      "uncross_crank_volume_usd",
      "liquidation_volume_usd",
      "position_vs_max_recent_fill_multiple",
      "position_vs_median_recent_fill_multiple",
    ] as const;
    for (const k of nonNegativeFillsKeys) {
      expect(
        isValidStoredPerpsAssessment({
          ...validAssess,
          recent_fills_context: { ...validAssess.recent_fills_context!, [k]: -0.01 },
        }),
        `recent_fills_context.${k} = -0.01`,
      ).toBe(false);
    }

    const sweep = validAssess.recent_fills_context!.top_recent_sweeps[0]!;
    for (const sk of [
      "notional_usd",
      "base_size",
      "vwap_price",
      "touch_price",
      "intra_tx_sweep_bps",
    ] as const) {
      expect(
        isValidStoredPerpsAssessment({
          ...validAssess,
          recent_fills_context: {
            ...validAssess.recent_fills_context!,
            top_recent_sweeps: [{ ...sweep, [sk]: -1 }],
          },
        }),
        `sweep.${sk} = -1`,
      ).toBe(false);
    }

    // C. Strict own-key allowlist & dangerous keys (__proto__, constructor, prototype, rawFills)
    expect(
      isValidStoredPerpsAssessment({
        ...validAssess,
        market_stats_context: {
          ...validAssess.market_stats_context!,
          extraKey: 1,
        },
      }),
    ).toBe(false);
    expect(
      isValidStoredPerpsAssessment({
        ...validAssess,
        recent_fills_context: {
          ...validAssess.recent_fills_context!,
          rawFills: [],
        },
      }),
    ).toBe(false);
    expect(
      isValidStoredPerpsAssessment({
        ...validAssess,
        recent_fills_context: {
          ...validAssess.recent_fills_context!,
          top_recent_sweeps: [{ ...sweep, extraSweepKey: true }],
        },
      }),
    ).toBe(false);

    // JSON.parse creates own "__proto__" key
    const protoRfc = JSON.parse(
      JSON.stringify(validAssess.recent_fills_context!).replace(
        /\}$/,
        ',"__proto__":{"polluted":true}}',
      ),
    );
    expect(
      isValidStoredPerpsAssessment({
        ...validAssess,
        recent_fills_context: protoRfc,
      }),
    ).toBe(false);
    expect(
      isValidStoredPerpsAssessment({
        ...validAssess,
        market_stats_context: {
          ...validAssess.market_stats_context!,
          constructor: "bad",
        },
      }),
    ).toBe(false);
    expect(
      isValidStoredPerpsAssessment({
        ...validAssess,
        market_stats_context: {
          ...validAssess.market_stats_context!,
          prototype: {},
        },
      }),
    ).toBe(false);
    // Array/object confusion
    expect(
      isValidStoredPerpsAssessment({
        ...validAssess,
        market_stats_context: [],
      }),
    ).toBe(false);
    expect(
      isValidStoredPerpsAssessment({
        ...validAssess,
        recent_fills_context: [],
      }),
    ).toBe(false);
  });

  it("M4A-03 & M4A-06B: blocks cross-symbol fills, prevents out-of-order stale cache overwrites, eliminates raw fills from cache, and rejects non-positive stats prices", async () => {
    // Explicit canonical alias tests
    expect(matchesCanonicalPhoenixSymbol("SOL", "SOL")).toBe(true);
    expect(matchesCanonicalPhoenixSymbol("SOL-PERP", "SOL")).toBe(true);
    expect(matchesCanonicalPhoenixSymbol("sol-perp", "SOL")).toBe(true);
    expect(matchesCanonicalPhoenixSymbol("BTC-PERP", "SOL")).toBe(false);
    expect(matchesCanonicalPhoenixSymbol("SOL-PERP-PERP", "SOL")).toBe(false);
    expect(matchesCanonicalPhoenixSymbol("SOLUSD", "SOL")).toBe(false);

    // 1. Cross-symbol fills rejection (entire batch + single bad row in valid batch)
    let fillsMode: "btcOnly" | "oneBadRow" | "validAlias" = "btcOnly";
    let statsPriceMode: "ok" | "zeroMark" | "negOracle" | "zeroPrev" = "ok";

    const buildBaseTransport = (): PhoenixTransport => async (url) => {
      const p = url.pathname;
      if (p === "/v1/view/exchange/markets") {
        return { status: 200, bodyText: JSON.stringify(MOCK_M4_MARKETS) };
      }
      if (p === "/v1/view/orderbook/SOL") {
        return {
          status: 200,
          bodyText: JSON.stringify({
            slot: 400_000_000,
            symbol: "SOL",
            bids: [[99.95, 500]],
            asks: [[100.05, 500]],
          }),
        };
      }
      if (p === "/v1/market/SOL/mark-price") {
        return {
          status: 200,
          bodyText: JSON.stringify({
            slot: 400_000_000,
            symbol: "SOL",
            markPrice: { price: 100, slot: 400_000_000 },
          }),
        };
      }
      if (p === "/v1/funding/SOL/rates") {
        return { status: 200, bodyText: JSON.stringify({ symbol: "SOL", rates: [] }) };
      }
      if (p === "/v1/market/SOL/stats/latest") {
        const payload =
          statsPriceMode === "zeroMark"
            ? { ...MOCK_SOL_STATS_PAYLOAD, mark_price: 0 }
            : statsPriceMode === "negOracle"
              ? { ...MOCK_SOL_STATS_PAYLOAD, oracle_price: -1 }
              : statsPriceMode === "zeroPrev"
                ? { ...MOCK_SOL_STATS_PAYLOAD, prev_day_mark_price: 0 }
                : MOCK_SOL_STATS_PAYLOAD;
        return { status: 200, bodyText: JSON.stringify(payload) };
      }
      if (p === "/v1/trades/SOL/fills") {
        if (fillsMode === "btcOnly") {
          return {
            status: 200,
            bodyText: JSON.stringify({
              data: [{ ...MOCK_SOL_FILLS_PAYLOAD.data[0]!, marketSymbol: "BTC-PERP" }],
              hasMore: false,
            }),
          };
        }
        if (fillsMode === "oneBadRow") {
          return {
            status: 200,
            bodyText: JSON.stringify({
              data: [
                MOCK_SOL_FILLS_PAYLOAD.data[0]!,
                { ...MOCK_SOL_FILLS_PAYLOAD.data[1]!, marketSymbol: "ETH-PERP" },
              ],
              hasMore: false,
            }),
          };
        }
        return { status: 200, bodyText: JSON.stringify(MOCK_SOL_FILLS_PAYLOAD) };
      }
      return { status: 404, bodyText: JSON.stringify({ error: "not found" }) };
    };

    // BTC fills on SOL request -> unavailable, core snapshot succeeds
    const c1 = new PhoenixPerpsClient({ transport: buildBaseTransport(), maxRetries: 0 });
    const sBtc = await c1.getMarketSnapshot("SOL");
    expect(sBtc.symbol).toBe("SOL");
    expect(sBtc.recent_fills?.available).toBe(false);
    expect(sBtc.recent_fills?.warning).toContain("cross-symbol mismatch");

    // Single mismatched ETH-PERP row in SOL batch -> entire batch rejected (zero partial aggregation)
    fillsMode = "oneBadRow";
    const c2 = new PhoenixPerpsClient({ transport: buildBaseTransport(), maxRetries: 0 });
    const sOneBad = await c2.getMarketSnapshot("SOL");
    expect(sOneBad.recent_fills?.available).toBe(false);
    expect(sOneBad.recent_fills?.market_order_count).toBe(0);

    // Valid SOL-PERP alias accepted & raw fills NOT retained in cache
    fillsMode = "validAlias";
    const c3 = new PhoenixPerpsClient({ transport: buildBaseTransport(), maxRetries: 0 });
    const sValid = await c3.getMarketSnapshot("SOL");
    expect(sValid.recent_fills?.available).toBe(true);
    const diag3 = c3.getCacheDiagnostics();
    expect(diag3.fillsCacheContainsRawArrays).toBe(false);
    expect(diag3.fillsCacheMaxSerializedBytes).toBeLessThan(MAX_FILLS_SUMMARY_BYTES);
    expect(diag3.statsInFlightCount).toBe(0);
    expect(diag3.fillsInFlightCount).toBe(0);

    // Non-positive stats prices (zero mark, negative oracle, zero prev_day_mark) degrade stats non-fatally
    for (const mode of ["zeroMark", "negOracle", "zeroPrev"] as const) {
      statsPriceMode = mode;
      const cPrice = new PhoenixPerpsClient({ transport: buildBaseTransport(), maxRetries: 0 });
      const snapPrice = await cPrice.getMarketSnapshot("SOL");
      expect(snapPrice.symbol).toBe("SOL");
      expect(snapPrice.market_stats?.available).toBe(false);
      expect(snapPrice.market_stats?.status).toBe("unavailable");
    }
    statsPriceMode = "ok";

    // 2. Out-of-order concurrent refresh cannot overwrite fresher stats cache entry
    let clock = 1_735_747_200_000;
    let statsCallIdx = 0;
    let releaseSlowFirst!: () => void;
    const slowFirstPromise = new Promise<void>((r) => {
      releaseSlowFirst = r;
    });

    const raceTransport: PhoenixTransport = async (url) => {
      const p = url.pathname;
      if (p === "/v1/view/exchange/markets") {
        return { status: 200, bodyText: JSON.stringify(MOCK_M4_MARKETS) };
      }
      if (p === "/v1/view/orderbook/SOL") {
        return {
          status: 200,
          bodyText: JSON.stringify({
            slot: 400_000_000,
            symbol: "SOL",
            bids: [[99.95, 500]],
            asks: [[100.05, 500]],
          }),
        };
      }
      if (p === "/v1/market/SOL/mark-price") {
        return {
          status: 200,
          bodyText: JSON.stringify({
            slot: 400_000_000,
            symbol: "SOL",
            markPrice: { price: 100, slot: 400_000_000 },
          }),
        };
      }
      if (p === "/v1/funding/SOL/rates") {
        return { status: 200, bodyText: JSON.stringify({ symbol: "SOL", rates: [] }) };
      }
      if (p === "/v1/trades/SOL/fills") {
        return { status: 200, bodyText: JSON.stringify({ data: [], hasMore: false }) };
      }
      if (p === "/v1/market/SOL/stats/latest") {
        statsCallIdx += 1;
        if (statsCallIdx === 1) {
          // Slow older refresh: stalls until after refresh #2 commits
          await slowFirstPromise;
          return {
            status: 200,
            bodyText: JSON.stringify({
              ...MOCK_SOL_STATS_PAYLOAD,
              timestamp_ms: "1735747200000",
              open_interest: 1000,
            }),
          };
        }
        // Fast newer refresh commits open_interest = 9999 with newer timestamp
        return {
          status: 200,
          bodyText: JSON.stringify({
            ...MOCK_SOL_STATS_PAYLOAD,
            timestamp_ms: "1735747225000",
            open_interest: 9999,
          }),
        };
      }
      return { status: 404, bodyText: JSON.stringify({ error: "not found" }) };
    };

    const raceClient = new PhoenixPerpsClient({
      transport: raceTransport,
      nowMs: () => clock,
      maxRetries: 0,
    });
    const slowReq = raceClient.getMarketSnapshot("SOL");
    // Advance clock past 15s TTL so a second newer refresh starts while first is still stalled
    await new Promise((r) => setTimeout(r, 20));
    clock += 20_000;
    const fastSnap = await raceClient.getMarketSnapshot("SOL");
    expect(fastSnap.market_stats?.open_interest_base).toBe(9999);

    // Release slow older refresh; it must NOT overwrite fresher 9999 cache entry
    releaseSlowFirst();
    const slowSnap = await slowReq;
    expect(slowSnap.market_stats?.open_interest_base).toBe(9999);

    // Subsequent cache hit still returns fresher 9999
    const afterSnap = await raceClient.getMarketSnapshot("SOL");
    expect(afterSnap.market_stats?.open_interest_base).toBe(9999);
    expect(afterSnap.market_stats?.from_cache).toBe(true);
  });

  it("M4A-04: reports explicit unavailable status when all fill groups overflow and enforces deterministic UTF-8-safe <3072 byte budget", () => {
    // 1. All valid PlaceMarketOrder rows overflow during group aggregation
    const allOverflow = summarizeRecentPhoenixFills([
      {
        marketSymbol: "SOL",
        baseQty: "-1e308",
        quoteQty: "1e308",
        price: "100",
        timestamp: "2026-12-31T12:00:00Z",
        transactionSignature: "txOv1",
        instructionType: "PlaceMarketOrder",
      },
      {
        marketSymbol: "SOL",
        baseQty: "-1e308",
        quoteQty: "1e308",
        price: "100",
        timestamp: "2026-12-31T12:01:00Z",
        transactionSignature: "txOv1",
        instructionType: "PlaceMarketOrder",
      },
    ]);
    expect(allOverflow.available).toBe(false);
    expect(allOverflow.status).toBe("unavailable");
    expect(allOverflow.discarded_rows_count).toBe(2);
    expect(allOverflow.market_order_count).toBe(0);
    expect(allOverflow.total_market_order_volume_usd).toBeNull();
    expect(allOverflow.window_start_utc).toBeNull();
    expect(allOverflow.window_end_utc).toBeNull();
    expect(allOverflow.warning).toContain("overflowed");

    // 2. Partial overflow: usable group survives and window reflects ONLY usable group
    const partialOverflow = summarizeRecentPhoenixFills([
      {
        marketSymbol: "SOL",
        baseQty: "-1e308",
        quoteQty: "1e308",
        price: "100",
        timestamp: "2026-12-31T11:00:00Z", // excluded because group overflowed
        transactionSignature: "txOv2",
        instructionType: "PlaceMarketOrder",
      },
      {
        marketSymbol: "SOL",
        baseQty: "-1e308",
        quoteQty: "1e308",
        price: "100",
        timestamp: "2026-12-31T11:01:00Z",
        transactionSignature: "txOv2",
        instructionType: "PlaceMarketOrder",
      },
      {
        marketSymbol: "SOL",
        baseQty: "-10",
        quoteQty: "1000",
        price: "100",
        timestamp: "2026-12-31T12:30:00Z",
        transactionSignature: "txGood1",
        instructionType: "PlaceMarketOrder",
      },
    ]);
    expect(partialOverflow.available).toBe(true);
    expect(partialOverflow.status).toBe("available");
    expect(partialOverflow.market_order_count).toBe(1);
    expect(partialOverflow.discarded_rows_count).toBe(2);
    expect(partialOverflow.window_start_utc).toBe("2026-12-31T12:30:00.000Z");
    expect(partialOverflow.window_end_utc).toBe("2026-12-31T12:30:00.000Z");

    // 3. Multi-byte UTF-8 warning + oversized fetchedAtUtc stay strictly < 3072 UTF-8 bytes with valid Unicode & deterministic output
    const hugeWarning = "🔥⚠️".repeat(1200);
    const hugeFetchedAt = "x".repeat(5000);
    const bounded1 = summarizeRecentPhoenixFills(MOCK_SOL_FILLS_PAYLOAD.data, {
      hasMore: true,
      warning: hugeWarning,
      fetchedAtUtc: hugeFetchedAt,
    });
    const bounded2 = summarizeRecentPhoenixFills(MOCK_SOL_FILLS_PAYLOAD.data, {
      hasMore: true,
      warning: hugeWarning,
      fetchedAtUtc: hugeFetchedAt,
    });
    expect(bounded1).toEqual(bounded2); // deterministic
    const serialized = JSON.stringify(bounded1);
    expect(Buffer.byteLength(serialized, "utf-8")).toBeLessThan(
      MAX_FILLS_SUMMARY_BYTES,
    );
    expect(bounded1.fetched_at_utc).toBeNull();
    // Verify no broken UTF-16 surrogate pairs
    expect(Buffer.from(serialized, "utf-8").toString("utf-8")).toBe(serialized);
    expect(truncateUtf8Safe("🔥".repeat(10), 10)).toBe("🔥…");

    // 4. Exact 3072-byte input gets reduced strictly below 3072 by enforceRecentFillsSummaryByteBudget
    const baseSummary = summarizeRecentPhoenixFills(MOCK_SOL_FILLS_PAYLOAD.data, {
      warning: "",
    });
    const pad =
      MAX_FILLS_SUMMARY_BYTES -
      Buffer.byteLength(JSON.stringify(baseSummary), "utf-8");
    const exact3072Input = { ...baseSummary, warning: "w".repeat(pad) };
    expect(Buffer.byteLength(JSON.stringify(exact3072Input), "utf-8")).toBe(
      3072,
    );
    const enforced = enforceRecentFillsSummaryByteBudget(exact3072Input);
    expect(Buffer.byteLength(JSON.stringify(enforced), "utf-8")).toBeLessThan(
      3072,
    );
  });

  it("ACC-02: computes stale freshness strictly from cached fetchedAtMs vs TTL on supersededByNewerSourceTs, updates on newer timestamps, and isolates concurrent symbols", async () => {
    // 1. Expired cached entry + older upstream source timestamp -> MUST return stale: true with explicit warning (never "live")
    let clock = 1_735_747_200_000;
    let solStatsResponse = {
      ...MOCK_SOL_STATS_PAYLOAD,
      timestamp_ms: "1735747250000",
      open_interest: 5000,
    };
    let solStatsFail = false;

    const buildStatsTransport = (): PhoenixTransport => async (url) => {
      const p = url.pathname;
      if (p === "/v1/view/exchange/markets") {
        return { status: 200, bodyText: JSON.stringify(MOCK_M4_MARKETS) };
      }
      if (p === "/v1/view/orderbook/SOL") {
        return {
          status: 200,
          bodyText: JSON.stringify({
            slot: 400_000_000,
            symbol: "SOL",
            bids: [[99.95, 500]],
            asks: [[100.05, 500]],
          }),
        };
      }
      if (p === "/v1/market/SOL/mark-price") {
        return {
          status: 200,
          bodyText: JSON.stringify({
            slot: 400_000_000,
            symbol: "SOL",
            markPrice: { price: 100, slot: 400_000_000 },
          }),
        };
      }
      if (p === "/v1/funding/SOL/rates") {
        return { status: 200, bodyText: JSON.stringify({ symbol: "SOL", rates: [] }) };
      }
      if (p === "/v1/trades/SOL/fills") {
        return { status: 200, bodyText: JSON.stringify({ data: [], hasMore: false }) };
      }
      if (p === "/v1/market/SOL/stats/latest") {
        if (solStatsFail) {
          return { status: 503, bodyText: JSON.stringify({ error: "stats down" }) };
        }
        return { status: 200, bodyText: JSON.stringify(solStatsResponse) };
      }
      if (p === "/v1/view/orderbook/JUP") {
        return {
          status: 200,
          bodyText: JSON.stringify({
            slot: 400_000_010,
            symbol: "JUP",
            bids: [[0.4995, 200_000]],
            asks: [[0.5005, 200_000]],
          }),
        };
      }
      if (p === "/v1/market/JUP/mark-price") {
        return {
          status: 200,
          bodyText: JSON.stringify({
            slot: 400_000_010,
            symbol: "JUP",
            markPrice: { price: 0.5, slot: 400_000_010 },
          }),
        };
      }
      if (p === "/v1/funding/JUP/rates") {
        return { status: 200, bodyText: JSON.stringify({ symbol: "JUP", rates: [] }) };
      }
      if (p === "/v1/trades/JUP/fills") {
        return { status: 200, bodyText: JSON.stringify({ data: [], hasMore: false }) };
      }
      if (p === "/v1/market/JUP/stats/latest") {
        return { status: 200, bodyText: JSON.stringify(MOCK_JUP_STATS_PAYLOAD) };
      }
      return { status: 404, bodyText: JSON.stringify({ error: "not found" }) };
    };

    const client = new PhoenixPerpsClient({
      transport: buildStatsTransport(),
      nowMs: () => clock,
      maxRetries: 0,
    });

    // Seed cache at t=0 with OI=5000, ts=1735747250000
    const s1 = await client.getMarketSnapshot("SOL");
    expect(s1.market_stats?.open_interest_base).toBe(5000);
    expect(s1.market_stats?.freshness_status).toBe("live");
    expect(s1.market_stats?.from_cache).toBe(false);

    // Case 1: Advance past 15s TTL (30s) and return OLDER upstream timestamp (1735747240000)
    clock += 30_000;
    solStatsResponse = {
      ...MOCK_SOL_STATS_PAYLOAD,
      timestamp_ms: "1735747240000",
      open_interest: 4000,
    };
    const sExpiredOlder = await client.getMarketSnapshot("SOL");
    expect(sExpiredOlder.market_stats?.open_interest_base).toBe(5000); // NOT overwritten by older data
    expect(sExpiredOlder.market_stats?.from_cache).toBe(true);
    expect(sExpiredOlder.market_stats?.freshness_status).toBe("stale"); // NEVER "live"!
    expect(sExpiredOlder.market_stats?.warning).toContain("stale");
    expect(sExpiredOlder.market_stats?.warning).toContain("older timestamp");

    // Case 3: Expired cached entry + failed refresh (HTTP 503) -> preserves warm cache as stale
    solStatsFail = true;
    const sExpiredFailed = await client.getMarketSnapshot("SOL");
    expect(sExpiredFailed.market_stats?.open_interest_base).toBe(5000);
    expect(sExpiredFailed.market_stats?.from_cache).toBe(true);
    expect(sExpiredFailed.market_stats?.freshness_status).toBe("stale");
    expect(sExpiredFailed.market_stats?.warning).toContain("HTTP 503");

    // Case 4: Newer upstream source timestamp replaces older cached data cleanly as "live"
    solStatsFail = false;
    solStatsResponse = {
      ...MOCK_SOL_STATS_PAYLOAD,
      timestamp_ms: "1735747290000",
      open_interest: 7777,
    };
    const sNewer = await client.getMarketSnapshot("SOL");
    expect(sNewer.market_stats?.open_interest_base).toBe(7777);
    expect(sNewer.market_stats?.from_cache).toBe(false);
    expect(sNewer.market_stats?.freshness_status).toBe("live");
    expect(sNewer.market_stats?.warning).toBeNull();

    // Case 2: Fresh cached entry (within 15s TTL) + older out-of-order refresh preserves "live"
    let raceClock = 1_735_747_300_000;
    let raceCall = 0;
    let releaseOlder!: () => void;
    const olderGate = new Promise<void>((r) => {
      releaseOlder = r;
    });
    const baseT = buildStatsTransport();
    const freshRaceTransport: PhoenixTransport = async (url, timeout) => {
      if (url.pathname === "/v1/market/SOL/stats/latest") {
        raceCall += 1;
        if (raceCall === 1) {
          await olderGate;
          return {
            status: 200,
            bodyText: JSON.stringify({
              ...MOCK_SOL_STATS_PAYLOAD,
              timestamp_ms: "1735747300000",
              open_interest: 1111,
            }),
          };
        }
        return {
          status: 200,
          bodyText: JSON.stringify({
            ...MOCK_SOL_STATS_PAYLOAD,
            timestamp_ms: "1735747320000",
            open_interest: 8888,
          }),
        };
      }
      return baseT(url, timeout);
    };
    const raceClient = new PhoenixPerpsClient({
      transport: freshRaceTransport,
      nowMs: () => raceClock,
      maxRetries: 0,
    });
    const pOld = raceClient.getMarketSnapshot("SOL");
    await new Promise((r) => setTimeout(r, 20));
    raceClock += 16_000; // past 15s TTL so newer call launches
    const pFresh = await raceClient.getMarketSnapshot("SOL");
    expect(pFresh.market_stats?.open_interest_base).toBe(8888);
    expect(pFresh.market_stats?.freshness_status).toBe("live");
    // Advance only 5s (still within 15s TTL of pFresh!) and release older call
    raceClock += 5_000;
    releaseOlder();
    const resOld = await pOld;
    expect(resOld.market_stats?.open_interest_base).toBe(8888);
    expect(resOld.market_stats?.from_cache).toBe(true);
    expect(resOld.market_stats?.freshness_status).toBe("live");
    expect(resOld.market_stats?.warning).toBeNull();

    // Case 5: Two symbols (SOL and JUP) refreshing concurrently without cross-contamination
    clock += 20_000;
    const [concSol, concJup] = await Promise.all([
      client.getMarketSnapshot("SOL"),
      client.getMarketSnapshot("JUP"),
    ]);
    expect(concSol.symbol).toBe("SOL");
    expect(concSol.market_stats?.open_interest_base).toBe(7777);
    expect(concJup.symbol).toBe("JUP");
    expect(concJup.market_stats?.open_interest_base).toBe(1_314_406);
  });
});

describe("Milestone M5-A: RWA Market-Calendar Integration, Safe Gating & Strict Persistence Validation", () => {
  const CALENDAR_URI_SENTINEL =
    "https://external-calendar-host.invalid/calendars/us-equities-v1.json";

  function makeMarketFixture(params: {
    symbol: string;
    assetId: number;
    metadata?: Record<string, unknown> | null;
  }) {
    const base: Record<string, unknown> = {
      symbol: params.symbol,
      assetId: params.assetId,
      marketStatus: "active",
      marketPubkey: `Phx${params.symbol}Perp111111111111111111111111111`,
      tickSize: 0.01,
      baseLotsDecimals: 2,
      takerFee: 0.00035,
      makerFee: 0.00005,
      leverageTiers: [{ maxLeverage: 10, maxSizeBaseLots: 100_000_000 }],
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
      statsSnapshot: { slot: 480_000_000 },
    };
    if (params.metadata !== undefined) {
      base.metadata = params.metadata;
    }
    return base;
  }

  function buildM5MarketsFixture() {
    return [
      makeMarketFixture({
        symbol: "SOL",
        assetId: 1,
        metadata: { name: "Solana", assetClass: "crypto" },
      }),
      makeMarketFixture({
        symbol: "SPY",
        assetId: 2,
        metadata: {
          name: "SPDR S&P 500 ETF",
          assetClass: "equities",
          calendar: {
            id: "us-equities-nyse",
            description: "NYSE regular & after-hours schedule",
            calendarUri: CALENDAR_URI_SENTINEL,
            contentSha256: "abc123",
            nextMarketTransitionUtc: "2026-05-01T20:00:00Z",
          },
        },
      }),
      makeMarketFixture({
        symbol: "XAU",
        assetId: 3,
        metadata: { name: "Gold", assetClass: "commodities" },
      }),
      makeMarketFixture({
        symbol: "CALONLY",
        assetId: 4,
        metadata: {
          name: "Calendar Without AssetClass",
          assetClass: null,
          calendar: {
            id: "custom-session-cal",
            calendarUri: CALENDAR_URI_SENTINEL,
          },
        },
      }),
      makeMarketFixture({
        symbol: "UNCLASS",
        assetId: 5,
        metadata: { name: "Unclassified Market", assetClass: null },
      }),
      makeMarketFixture({
        symbol: "NOMETA",
        assetId: 6,
        metadata: null,
      }),
      makeMarketFixture({
        symbol: "NVDA",
        assetId: 7,
        metadata: { name: "NVIDIA", assetClass: "equities" },
      }),
      makeMarketFixture({
        symbol: "AAPL",
        assetId: 8,
        metadata: { name: "Apple", assetClass: "equities" },
      }),
    ];
  }

  function createM5MockTransport(opts?: {
    calendarResponder?: (
      symbol: string,
      url: URL,
    ) => Promise<{ status: number; bodyText: string }> | { status: number; bodyText: string };
    requestedUrls?: string[];
  }): PhoenixTransport {
    const markets = buildM5MarketsFixture();
    return async (url) => {
      opts?.requestedUrls?.push(url.href);
      if (url.pathname === "/v1/view/exchange/markets") {
        return { status: 200, bodyText: JSON.stringify(markets) };
      }
      const obMatch = /^\/v1\/view\/orderbook\/([A-Za-z0-9_-]+)$/.exec(
        url.pathname,
      );
      if (obMatch) {
        const sym = obMatch[1]!;
        return {
          status: 200,
          bodyText: JSON.stringify({
            slot: 480_000_010,
            symbol: sym,
            bids: [
              [99.95, 2000],
              [99.9, 4000],
            ],
            asks: [
              [100.05, 2000],
              [100.1, 4000],
            ],
          }),
        };
      }
      const mpMatch = /^\/v1\/market\/([A-Za-z0-9_-]+)\/mark-price$/.exec(
        url.pathname,
      );
      if (mpMatch) {
        const sym = mpMatch[1]!;
        return {
          status: 200,
          bodyText: JSON.stringify({
            slot: 480_000_010,
            symbol: sym,
            markPrice: { price: 100, slot: 480_000_010 },
          }),
        };
      }
      const frMatch = /^\/v1\/funding\/([A-Za-z0-9_-]+)\/rates$/.exec(
        url.pathname,
      );
      if (frMatch) {
        return {
          status: 200,
          bodyText: JSON.stringify({ symbol: frMatch[1], rates: [] }),
        };
      }
      const statsMatch = /^\/v1\/market\/([A-Za-z0-9_-]+)\/stats\/latest$/.exec(
        url.pathname,
      );
      if (statsMatch) {
        return {
          status: 200,
          bodyText: JSON.stringify({
            symbol: statsMatch[1],
            timestamp_ms: "1777640000000",
            mark_price: 100,
            oracle_price: 100,
            prev_day_mark_price: 99,
            open_interest: 1000,
            day_volume_usd: 5_000_000,
            day_volume_base: 50_000,
            current_funding_rate: 0.0001,
            eight_hour_funding_rate: 0.0008,
            annualized_funding_rate: 0.1,
          }),
        };
      }
      const fillsMatch = /^\/v1\/trades\/([A-Za-z0-9_-]+)\/fills$/.exec(
        url.pathname,
      );
      if (fillsMatch) {
        return {
          status: 200,
          bodyText: JSON.stringify({ data: [], hasMore: false }),
        };
      }
      const calMatch =
        /^\/v1\/market\/([A-Za-z0-9_-]+)\/next-market-calendar-transition$/.exec(
          url.pathname,
        );
      if (calMatch) {
        const sym = calMatch[1]!;
        if (opts?.calendarResponder) {
          return await opts.calendarResponder(sym, url);
        }
        return {
          status: 200,
          bodyText: JSON.stringify({
            market: sym,
            marketCalendarId: "us-equities-nyse",
            calendarUri: CALENDAR_URI_SENTINEL,
            loadedAt: "2026-05-01T14:00:00.000Z",
            currentState: "open",
            nextMarketState: "afterHours",
            utcNextTransition: "2026-05-01T20:00:00Z",
          }),
        };
      }
      return { status: 404, bodyText: JSON.stringify({ error: "not found" }) };
    };
  }

  it("enforces strict OpenAPI-derived wire schema, enum bounds (open | afterHours only), and strict ISO-8601 validation", () => {
    // Valid "open" with full transition fields
    const validOpen = PhoenixNextMarketCalendarTransitionResponseSchema.parse({
      market: "SPY",
      marketCalendarId: "us-equities-nyse",
      calendarUri: CALENDAR_URI_SENTINEL,
      loadedAt: "2026-05-01T14:00:00.123456789Z",
      currentState: "open",
      nextMarketState: "afterHours",
      utcNextTransition: "2026-05-01T20:00:00-04:00",
    });
    expect(validOpen.currentState).toBe("open");
    expect(validOpen.nextMarketState).toBe("afterHours");

    // Valid "afterHours" with omitted optional/nullable transition fields
    const validOmitted = PhoenixNextMarketCalendarTransitionResponseSchema.parse(
      {
        market: "SPY-PERP",
        marketCalendarId: "us-equities-nyse",
        calendarUri: CALENDAR_URI_SENTINEL,
        loadedAt: "2026-05-01T21:00:00Z",
        currentState: "afterHours",
      },
    );
    expect(validOmitted.nextMarketState).toBeUndefined();
    expect(validOmitted.utcNextTransition).toBeUndefined();

    // Valid with explicit null optional/nullable fields
    const validNulls = PhoenixNextMarketCalendarTransitionResponseSchema.parse({
      market: "SPY",
      marketCalendarId: "us-equities-nyse",
      calendarUri: CALENDAR_URI_SENTINEL,
      loadedAt: "2026-05-01T21:00:00+00:00",
      currentState: "afterHours",
      nextMarketState: null,
      utcNextTransition: null,
    });
    expect(validNulls.nextMarketState).toBeNull();
    expect(validNulls.utcNextTransition).toBeNull();

    // Reject invented "closed" or unknown states
    for (const badState of ["closed", "CLOSED", "halted", "preMarket", ""]) {
      expect(() =>
        PhoenixNextMarketCalendarTransitionResponseSchema.parse({
          market: "SPY",
          marketCalendarId: "us-equities-nyse",
          calendarUri: CALENDAR_URI_SENTINEL,
          loadedAt: "2026-05-01T14:00:00Z",
          currentState: badState,
        }),
      ).toThrow();
      expect(() =>
        PhoenixNextMarketCalendarTransitionResponseSchema.parse({
          market: "SPY",
          marketCalendarId: "us-equities-nyse",
          calendarUri: CALENDAR_URI_SENTINEL,
          loadedAt: "2026-05-01T14:00:00Z",
          currentState: "open",
          nextMarketState: badState,
        }),
      ).toThrow();
    }

    // Strict ISO-8601 validation rejects rolled-over dates, missing timezone, invalid offsets
    for (const badTs of [
      "2026-02-30T00:00:00Z",
      "2026-05-01T14:00:00",
      "2026-05-01T14:00:00+25:00",
      "2026-05-01",
      "not-a-timestamp",
      "1777640000000",
    ]) {
      expect(parseStrictIso8601TimestampMs(badTs)).toBeNull();
      expect(() =>
        PhoenixNextMarketCalendarTransitionResponseSchema.parse({
          market: "SPY",
          marketCalendarId: "us-equities-nyse",
          calendarUri: CALENDAR_URI_SENTINEL,
          loadedAt: badTs,
          currentState: "open",
        }),
      ).toThrow();
      expect(() =>
        PhoenixNextMarketCalendarTransitionResponseSchema.parse({
          market: "SPY",
          marketCalendarId: "us-equities-nyse",
          calendarUri: CALENDAR_URI_SENTINEL,
          loadedAt: "2026-05-01T14:00:00Z",
          currentState: "open",
          utcNextTransition: badTs,
        }),
      ).toThrow();
    }
  });

  it("gates calendar requests strictly via metadata.calendar and raw assetClass without inferring missing-metadata state", async () => {
    expect(
      getMarketCalendarQueryDecision({
        metadata: { assetClass: "crypto" },
      }),
    ).toEqual({ shouldQuery: false, reason: "crypto_without_calendar" });
    expect(
      getMarketCalendarQueryDecision({
        metadata: { assetClass: null },
      }),
    ).toEqual({ shouldQuery: false, reason: "missing_metadata_no_calendar" });
    expect(getMarketCalendarQueryDecision({ metadata: null })).toEqual({
      shouldQuery: false,
      reason: "missing_metadata_no_calendar",
    });
    expect(
      getMarketCalendarQueryDecision({
        metadata: {
          assetClass: null,
          calendar: { id: "custom-session-cal" },
        },
      }),
    ).toEqual({ shouldQuery: true, reason: "configured_calendar" });
    expect(
      getMarketCalendarQueryDecision({
        metadata: { assetClass: "equities" },
      }),
    ).toEqual({ shouldQuery: true, reason: "non_crypto_asset_class" });
    expect(
      getMarketCalendarQueryDecision({
        metadata: { assetClass: "commodities" },
      }),
    ).toEqual({ shouldQuery: true, reason: "non_crypto_asset_class" });

    const requestedUrls: string[] = [];
    const client = new PhoenixPerpsClient({
      transport: createM5MockTransport({ requestedUrls }),
      nowMs: () => 1_777_640_000_000,
    });

    // 1. Crypto market (SOL) -> ZERO calendar requests
    const solSnap = await client.getMarketSnapshot("SOL");
    expect(solSnap.market.has_market_calendar).toBe(false);
    expect(solSnap.market_calendar?.available).toBe(false);
    expect(solSnap.market_calendar?.status).toBe("not_queried");
    expect(solSnap.market_calendar?.current_state).toBeNull();
    expect(
      solSnap.data_freshness.endpoints_queried.some((e) =>
        e.includes("next-market-calendar-transition"),
      ),
    ).toBe(false);

    // 2. Unclassified (assetClass: null, no calendar) & null metadata -> ZERO calendar requests, NO inferred state
    const unclassSnap = await client.getMarketSnapshot("UNCLASS");
    const noMetaSnap = await client.getMarketSnapshot("NOMETA");
    for (const s of [unclassSnap, noMetaSnap]) {
      expect(s.market_calendar?.available).toBe(false);
      expect(s.market_calendar?.status).toBe("not_queried");
      expect(s.market_calendar?.current_state).toBeNull();
      expect(s.market_calendar?.freshness_status).toBe("unavailable");
      expect(
        s.data_freshness.endpoints_queried.some((e) =>
          e.includes("next-market-calendar-transition"),
        ),
      ).toBe(false);
    }
    expect(
      requestedUrls.filter((u) =>
        u.includes("next-market-calendar-transition"),
      ),
    ).toHaveLength(0);

    // 3. Configured metadata.calendar (even with assetClass: null) AND commodities/equities -> queries calendar
    const spySnap = await client.getMarketSnapshot("SPY");
    const xauSnap = await client.getMarketSnapshot("XAU");
    const calOnlySnap = await client.getMarketSnapshot("CALONLY");

    expect(spySnap.market.has_market_calendar).toBe(true);
    expect(spySnap.market_calendar?.available).toBe(true);
    expect(spySnap.market_calendar?.status).toBe("available");
    expect(spySnap.market_calendar?.current_state).toBe("open");
    expect(spySnap.market_calendar?.next_market_state).toBe("afterHours");
    expect(spySnap.market_calendar?.utc_next_transition).toBe(
      "2026-05-01T20:00:00Z",
    );
    expect(spySnap.data_freshness.endpoints_queried).toContain(
      "/v1/market/SPY/next-market-calendar-transition",
    );
    expect(xauSnap.market_calendar?.available).toBe(true);
    expect(calOnlySnap.market_calendar?.available).toBe(true);

    // 4. calendarUri is NEVER fetched, NEVER cached, and NEVER exposed
    expect(
      requestedUrls.some((u) => u.includes("external-calendar-host.invalid")),
    ).toBe(false);
    expect(JSON.stringify(spySnap)).not.toContain(CALENDAR_URI_SENTINEL);
    expect(JSON.stringify(spySnap)).not.toContain("calendarUri");
    expect(JSON.stringify(spySnap)).not.toContain("calendar_uri");
    const diag = client.getCacheDiagnostics();
    expect(diag.calendarCacheContainsCalendarUri).toBe(false);
    expect(diag.calendarKeys.sort()).toEqual(["CALONLY", "SPY", "XAU"]);
    expect(diag.maxSymbolCacheEntries).toBe(128);
  });

  it("handles HTTP 404 as neutral not_found without retries and never interprets 404 as crypto, 24/7, or open", async () => {
    let clock = 1_777_640_000_000;
    let calCalls = 0;
    let return404 = true;

    const client = new PhoenixPerpsClient({
      nowMs: () => clock,
      maxRetries: 1, // prove 404 is NOT retried even with maxRetries=1
      transport: createM5MockTransport({
        calendarResponder: (sym) => {
          calCalls += 1;
          if (return404) {
            return {
              status: 404,
              bodyText: JSON.stringify({ error: "calendar not found" }),
            };
          }
          return {
            status: 200,
            bodyText: JSON.stringify({
              market: sym,
              marketCalendarId: "us-equities-nyse",
              calendarUri: CALENDAR_URI_SENTINEL,
              loadedAt: "2026-05-01T14:00:00Z",
              currentState: "open",
              nextMarketState: "afterHours",
              utcNextTransition: "2026-05-01T20:00:00Z",
            }),
          };
        },
      }),
    });

    const snap404 = await client.getMarketSnapshot("SPY");
    expect(calCalls).toBe(1); // 0 retries on 404
    expect(snap404.mark_price).toBe(100);
    expect(snap404.data_freshness.freshness_status).toBe("live");
    expect(snap404.market_calendar).toMatchObject({
      available: false,
      status: "not_found",
      freshness_status: "unavailable",
      from_cache: false,
      market_calendar_id: null,
      loaded_at_utc: null,
      current_state: null,
      next_market_state: null,
      utc_next_transition: null,
    });
    expect(snap404.market_calendar?.warning).toContain("404");
    expect(snap404.market_calendar?.warning).not.toMatch(/24\/7|crypto/i);

    // Cached 404 within 60s avoids hammering upstream
    clock += 30_000;
    const snap404Cached = await client.getMarketSnapshot("SPY");
    expect(calCalls).toBe(1);
    expect(snap404Cached.market_calendar?.status).toBe("not_found");
    expect(snap404Cached.market_calendar?.from_cache).toBe(true);
    expect(snap404Cached.market_calendar?.current_state).toBeNull();

    // After 60s TTL, valid 200 succeeds; if later 404 occurs after TTL, never serves stale "open"
    clock += 35_000;
    return404 = false;
    const snapLive = await client.getMarketSnapshot("SPY");
    expect(calCalls).toBe(2);
    expect(snapLive.market_calendar?.status).toBe("available");
    expect(snapLive.market_calendar?.current_state).toBe("open");

    clock += 65_000;
    return404 = true;
    const snap404AfterLive = await client.getMarketSnapshot("SPY");
    expect(calCalls).toBe(3);
    expect(snap404AfterLive.market_calendar?.available).toBe(false);
    expect(snap404AfterLive.market_calendar?.status).toBe("not_found");
    expect(snap404AfterLive.market_calendar?.current_state).toBeNull();
  });

  it("enforces 60s calendar TTL, bounded 128-entry eviction, clone isolation, and non-fatal 503/timeout/invalid-payload handling", async () => {
    let clock = 1_777_640_000_000;
    let calMode: "open" | "afterHours" | "503" | "timeout" | "closed" | "bad_iso" | "mismatch" =
      "afterHours";
    let calCalls = 0;

    const client = new PhoenixPerpsClient({
      nowMs: () => clock,
      maxRetries: 0,
      maxSymbolCacheEntries: 2, // prove bounded FIFO eviction on calendarCache
      transport: createM5MockTransport({
        calendarResponder: (sym) => {
          calCalls += 1;
          if (calMode === "503") {
            return {
              status: 503,
              bodyText: JSON.stringify({ error: "calendar service unavailable" }),
            };
          }
          if (calMode === "timeout") {
            throw new PhoenixUpstreamError(
              "Phoenix request timed out after 8000ms",
              504,
              `/v1/market/${sym}/next-market-calendar-transition`,
            );
          }
          if (calMode === "closed") {
            return {
              status: 200,
              bodyText: JSON.stringify({
                market: sym,
                marketCalendarId: "us-equities-nyse",
                calendarUri: CALENDAR_URI_SENTINEL,
                loadedAt: "2026-05-01T21:00:00Z",
                currentState: "closed",
              }),
            };
          }
          if (calMode === "bad_iso") {
            return {
              status: 200,
              bodyText: JSON.stringify({
                market: sym,
                marketCalendarId: "us-equities-nyse",
                calendarUri: CALENDAR_URI_SENTINEL,
                loadedAt: "2026-02-30T21:00:00Z",
                currentState: "open",
              }),
            };
          }
          if (calMode === "mismatch") {
            return {
              status: 200,
              bodyText: JSON.stringify({
                market: "WRONG_SYM",
                marketCalendarId: "us-equities-nyse",
                calendarUri: CALENDAR_URI_SENTINEL,
                loadedAt: "2026-05-01T21:00:00Z",
                currentState: "open",
              }),
            };
          }
          return {
            status: 200,
            bodyText: JSON.stringify({
              market: sym,
              marketCalendarId: "us-equities-nyse",
              calendarUri: CALENDAR_URI_SENTINEL,
              loadedAt: "2026-05-01T21:00:00Z",
              currentState: calMode,
              nextMarketState: calMode === "afterHours" ? "open" : "afterHours",
              utcNextTransition: "2026-05-02T13:30:00Z",
            }),
          };
        },
      }),
    });

    // Cold-cache invalid payloads & 503 & timeout fail closed without breaking snapshot
    for (const mode of ["503", "timeout", "closed", "bad_iso", "mismatch"] as const) {
      calMode = mode;
      const failSnap = await client.getMarketSnapshot("SPY");
      expect(failSnap.mark_price).toBe(100);
      expect(failSnap.data_freshness.freshness_status).toBe("live");
      expect(failSnap.market_calendar?.available).toBe(false);
      expect(failSnap.market_calendar?.status).toBe("unavailable");
      expect(failSnap.market_calendar?.current_state).toBeNull();
      expect(failSnap.market_calendar?.warning).toBeTruthy();
    }

    // Valid afterHours response caches for 60s
    calMode = "afterHours";
    const beforeValidCalls = calCalls;
    const liveSnap = await client.getMarketSnapshot("SPY");
    expect(calCalls).toBe(beforeValidCalls + 1);
    expect(liveSnap.market_calendar?.available).toBe(true);
    expect(liveSnap.market_calendar?.current_state).toBe("afterHours");
    expect(liveSnap.market_calendar?.from_cache).toBe(false);

    // Caller mutation cannot poison calendarCache
    liveSnap.market_calendar!.current_state = "open";

    clock += 59_000;
    const cachedSnap = await client.getMarketSnapshot("SPY");
    expect(calCalls).toBe(beforeValidCalls + 1); // still within 60s TTL
    expect(cachedSnap.market_calendar?.from_cache).toBe(true);
    expect(cachedSnap.market_calendar?.freshness_status).toBe("live");
    expect(cachedSnap.market_calendar?.current_state).toBe("afterHours");

    // Past 60s TTL + 503 outage -> serves warm cached entry explicitly tagged STALE
    clock += 5_000;
    calMode = "503";
    const staleSnap = await client.getMarketSnapshot("SPY");
    expect(staleSnap.market_calendar?.available).toBe(true);
    expect(staleSnap.market_calendar?.from_cache).toBe(true);
    expect(staleSnap.market_calendar?.freshness_status).toBe("stale");
    expect(staleSnap.market_calendar?.current_state).toBe("afterHours");
    expect(staleSnap.market_calendar?.warning).toContain("stale");
    // Core orderbook snapshot remains live
    expect(staleSnap.data_freshness.freshness_status).toBe("live");

    // Bounded cache eviction (maxSymbolCacheEntries = 2): SPY, NVDA, then AAPL evicts SPY
    calMode = "open";
    await client.getMarketSnapshot("NVDA");
    await client.getMarketSnapshot("AAPL");
    const diag = client.getCacheDiagnostics();
    expect(diag.calendarSize).toBe(2);
    expect(diag.calendarKeys).toEqual(["NVDA", "AAPL"]);
    expect(diag.calendarCacheContainsCalendarUri).toBe(false);
  });

  it("preserves identical core exit-risk math across calendar states and persists/validates market_calendar_context in SQLite v3", async () => {
    const client = new PhoenixPerpsClient({
      nowMs: () => 1_777_640_000_000,
      transport: createM5MockTransport({
        calendarResponder: (sym) => ({
          status: 200,
          bodyText: JSON.stringify({
            market: sym,
            marketCalendarId: "us-equities-nyse",
            calendarUri: CALENDAR_URI_SENTINEL,
            loadedAt: "2026-05-01T21:00:00Z",
            currentState: "afterHours",
            nextMarketState: "open",
            utcNextTransition: "2026-05-04T13:30:00Z",
          }),
        }),
      }),
    });

    const spySnap = await client.getMarketSnapshot("SPY");
    const spySnapNoCalendar: PerpsMarketSnapshot = { ...spySnap };
    delete spySnapNoCalendar.market_calendar;

    const req = {
      symbol: "SPY",
      side: "long" as const,
      notional_usd: 100_000,
      leverage: 5,
    };
    const withCal = evaluatePerpsExitResilience(req, spySnap);
    const withoutCal = evaluatePerpsExitResilience(req, spySnapNoCalendar);

    // Core order-book, friction, margin, stress, and liquidation math MUST be byte-for-byte identical
    expect(withCal.exit_execution_estimate).toEqual(
      withoutCal.exit_execution_estimate,
    );
    expect(withCal.position).toEqual(withoutCal.position);
    expect(withCal.stress_scenarios).toEqual(withoutCal.stress_scenarios);
    expect(withCal.orderbook_concentration).toEqual(
      withoutCal.orderbook_concentration,
    );
    expect(withCal.depth_ladder).toEqual(withoutCal.depth_ladder);
    expect(withCal.size_sensitivity_curve).toEqual(
      withoutCal.size_sensitivity_curve,
    );
    expect(withCal.resilience_assessment.overall_liquidity_verdict).toBe(
      withoutCal.resilience_assessment.overall_liquidity_verdict,
    );

    // Legacy snapshot without market_calendar omits market_calendar_context
    expect(withoutCal.market_calendar_context).toBeUndefined();
    expect(isValidStoredPerpsAssessment(withoutCal)).toBe(true);

    // M5-A assessment includes sanitized market_calendar_context (no calendarUri)
    expect(withCal.market_calendar_context).toEqual({
      available: true,
      status: "available",
      freshness_status: "live",
      fetched_at_utc: "2026-05-01T12:53:20.000Z",
      market_calendar_id: "us-equities-nyse",
      loaded_at_utc: "2026-05-01T21:00:00Z",
      current_state: "afterHours",
      next_market_state: "open",
      utc_next_transition: "2026-05-04T13:30:00Z",
      disclosure: PERPS_MARKET_CALENDAR_DISCLOSURE,
      warning: null,
    });
    expect(JSON.stringify(withCal)).not.toContain(CALENDAR_URI_SENTINEL);
    expect(JSON.stringify(withCal)).not.toContain("calendarUri");
    expect(
      withCal.resilience_assessment.main_risks.some((r) =>
        r.includes("afterHours"),
      ),
    ).toBe(true);

    // SQLite schema version remains 3 and round-trips M5-A and legacy M4 snapshots cleanly
    expect(CURRENT_SQLITE_SCHEMA_VERSION).toBe(3);
    const repo = new MvpAssessmentRepository(":memory:");
    try {
      const savedM5 = repo.savePerpsAssessment(withCal);
      const loadedM5 = repo.getPerpsAssessmentById(savedM5.saved_id);
      expect(loadedM5?.assessment.market_calendar_context).toEqual(
        withCal.market_calendar_context,
      );

      const savedLegacy = repo.savePerpsAssessment(withoutCal);
      const loadedLegacy = repo.getPerpsAssessmentById(savedLegacy.saved_id);
      expect(loadedLegacy?.assessment.market_calendar_context).toBeUndefined();
    } finally {
      repo.close();
    }

    // Strict own-key & consistency validation in isValidStoredPerpsAssessment
    expect(isValidStoredPerpsAssessment(withCal)).toBe(true);

    // 1. Reject extra keys like calendarUri or rawJson
    expect(
      isValidStoredPerpsAssessment({
        ...withCal,
        market_calendar_context: {
          ...withCal.market_calendar_context!,
          calendarUri: CALENDAR_URI_SENTINEL,
        },
      }),
    ).toBe(false);
    expect(
      isValidStoredPerpsAssessment({
        ...withCal,
        market_calendar_context: {
          ...withCal.market_calendar_context!,
          rawJson: "{}",
        },
      }),
    ).toBe(false);

    // 2. Reject prototype-pollution own key (__proto__)
    const protoInjected = JSON.parse(JSON.stringify(withCal)) as Record<
      string,
      unknown
    >;
    protoInjected.market_calendar_context = JSON.parse(
      `{"__proto__":{},"available":false,"status":"not_queried","freshness_status":"unavailable","fetched_at_utc":null,"market_calendar_id":null,"loaded_at_utc":null,"current_state":null,"next_market_state":null,"utc_next_transition":null,"disclosure":"ok","warning":null}`,
    );
    expect(isValidStoredPerpsAssessment(protoInjected)).toBe(false);

    // 3. Reject invented "closed" state
    expect(
      isValidStoredPerpsAssessment({
        ...withCal,
        market_calendar_context: {
          ...withCal.market_calendar_context!,
          current_state: "closed",
        },
      }),
    ).toBe(false);

    // 4. Reject invalid ISO-8601 timestamps
    expect(
      isValidStoredPerpsAssessment({
        ...withCal,
        market_calendar_context: {
          ...withCal.market_calendar_context!,
          loaded_at_utc: "2026-02-30T00:00:00Z",
        },
      }),
    ).toBe(false);

    // 5. Reject contradictory available/status/current_state combinations
    expect(
      isValidStoredPerpsAssessment({
        ...withCal,
        market_calendar_context: {
          ...withCal.market_calendar_context!,
          available: true,
          current_state: null,
        },
      }),
    ).toBe(false);
    expect(
      isValidStoredPerpsAssessment({
        ...withCal,
        market_calendar_context: {
          ...withCal.market_calendar_context!,
          available: false,
          status: "not_found",
          freshness_status: "unavailable",
          current_state: "open",
        },
      }),
    ).toBe(false);

    // 6. Direct engine caller supplying malformed calendar fails closed
    const badDirect = evaluatePerpsExitResilience(req, {
      ...spySnap,
      market_calendar: {
        ...spySnap.market_calendar!,
        available: true,
        status: "available",
        current_state: "closed" as unknown as "open",
      },
    });
    expect(badDirect.market_calendar_context?.available).toBe(false);
    expect(badDirect.market_calendar_context?.status).toBe("unavailable");
    expect(badDirect.market_calendar_context?.current_state).toBeNull();
    expect(isValidStoredPerpsAssessment(badDirect)).toBe(true);
  });

  it("M5A-01: blocks HTTP 302 redirect on calendar endpoint via real IPv4 transport without retries, stale leakage, or breaking core snapshots/assessments", async () => {
    let clock = 1_777_640_000_000;
    let redirectCalendar = false;
    let calendarAttemptCount = 0;
    const requestedHosts: string[] = [];
    const requestedPaths: string[] = [];
    const markets = buildM5MarketsFixture();

    const mockHttpsRequest = ((
      options: { hostname?: string; path?: string },
      callback?: (res: EventEmitter) => void,
    ) => {
      const host = String(options.hostname ?? "");
      const path = String(options.path ?? "");
      requestedHosts.push(host);
      requestedPaths.push(path);

      const req = new EventEmitter() as EventEmitter & {
        end: () => void;
        destroy: () => void;
      };
      req.destroy = () => {};
      req.end = () => {
        const res = new EventEmitter() as EventEmitter & {
          statusCode?: number;
          headers: Record<string, string>;
          resume: () => void;
          destroy: () => void;
        };
        res.resume = () => {};
        res.destroy = () => {};

        let status = 200;
        let body = "";
        const headers: Record<string, string> = {
          "content-type": "application/json",
        };

        if (path === "/v1/view/exchange/markets") {
          body = JSON.stringify(markets);
        } else if (path === "/v1/view/orderbook/SPY") {
          body = JSON.stringify({
            slot: 480_000_010,
            symbol: "SPY",
            bids: [
              [99.95, 2000],
              [99.9, 4000],
            ],
            asks: [
              [100.05, 2000],
              [100.1, 4000],
            ],
          });
        } else if (path === "/v1/market/SPY/mark-price") {
          body = JSON.stringify({
            slot: 480_000_010,
            symbol: "SPY",
            markPrice: { price: 100, slot: 480_000_010 },
          });
        } else if (path === "/v1/funding/SPY/rates") {
          body = JSON.stringify({ symbol: "SPY", rates: [] });
        } else if (path === "/v1/market/SPY/stats/latest") {
          body = JSON.stringify({
            symbol: "SPY",
            timestamp_ms: "1777640000000",
            mark_price: 100,
            oracle_price: 100,
            prev_day_mark_price: 99,
            open_interest: 1000,
            day_volume_usd: 5_000_000,
            day_volume_base: 50_000,
            current_funding_rate: 0.0001,
            eight_hour_funding_rate: 0.0008,
            annualized_funding_rate: 0.1,
          });
        } else if (path === "/v1/trades/SPY/fills?limit=200") {
          body = JSON.stringify({ data: [], hasMore: false });
        } else if (path === "/v1/market/SPY/next-market-calendar-transition") {
          calendarAttemptCount += 1;
          if (redirectCalendar) {
            status = 302;
            headers.location =
              "https://attacker-redirect.invalid/calendar?api_key=supersecret123";
          } else {
            body = JSON.stringify({
              market: "SPY",
              marketCalendarId: "us-equities-nyse",
              calendarUri: CALENDAR_URI_SENTINEL,
              loadedAt: "2026-05-01T14:00:00Z",
              currentState: "open",
              nextMarketState: "afterHours",
              utcNextTransition: "2026-05-01T20:00:00Z",
            });
          }
        } else {
          status = 404;
          body = JSON.stringify({ error: "not found" });
        }

        res.statusCode = status;
        res.headers = headers;
        callback?.(res);
        if (status >= 200 && status < 300) {
          res.emit("data", Buffer.from(body, "utf-8"));
          res.emit("end");
        }
      };
      return req;
    }) as unknown as typeof https.request;

    const client = new PhoenixPerpsClient({
      transport: createDefaultIPv4Transport(mockHttpsRequest),
      nowMs: () => clock,
      maxRetries: 1, // prove redirect is NOT retried even with maxRetries=1
    });

    // 1. Seed warm valid "open" calendar cache first
    const warmSnap = await client.getMarketSnapshot("SPY");
    expect(calendarAttemptCount).toBe(1);
    expect(warmSnap.market_calendar?.available).toBe(true);
    expect(warmSnap.market_calendar?.current_state).toBe("open");

    // 2. Advance clock past 60s calendar TTL and return HTTP 302 redirect
    clock += 65_000;
    redirectCalendar = true;
    const redirectSnap = await client.getMarketSnapshot("SPY");

    // Redirect blocked with zero retries, zero contact with redirect destination,
    // no stale "open" calendar served, and no sensitive URL/secret leaked
    expect(calendarAttemptCount).toBe(2); // exactly 1 attempt on redirect (0 retries)
    expect(requestedHosts.every((h) => h === "perp-api.phoenix.trade")).toBe(
      true,
    );
    expect(
      requestedPaths.some((p) => p.includes("attacker-redirect.invalid")),
    ).toBe(false);
    expect(redirectSnap.market_calendar).toMatchObject({
      available: false,
      status: "unavailable",
      freshness_status: "unavailable",
      from_cache: false,
      market_calendar_id: null,
      loaded_at_utc: null,
      current_state: null,
      next_market_state: null,
      utc_next_transition: null,
    });
    expect(redirectSnap.market_calendar?.warning).toContain(
      "redirect blocked",
    );
    expect(redirectSnap.market_calendar?.warning).not.toContain(
      "attacker-redirect.invalid",
    );
    expect(redirectSnap.market_calendar?.warning).not.toContain(
      "supersecret123",
    );

    // Core snapshot and exit assessment still succeed cleanly
    expect(redirectSnap.mark_price).toBe(100);
    expect(redirectSnap.data_freshness.freshness_status).toBe("live");
    const assessment = evaluatePerpsExitResilience(
      { symbol: "SPY", side: "long", notional_usd: 100_000, leverage: 5 },
      redirectSnap,
    );
    expect(assessment.exit_execution_estimate.coverage_pct).toBe(100);
    expect(assessment.market_calendar_context?.available).toBe(false);
    expect(assessment.market_calendar_context?.status).toBe("unavailable");
    expect(assessment.market_calendar_context?.current_state).toBeNull();
    expect(isValidStoredPerpsAssessment(assessment)).toBe(true);
  });

  it("M5A-02: handles calendar in-flight deduplication, out-of-order 200, older loadedAt after TTL, and superseded stale 404 deterministically", async () => {
    type RawHttp = { status: number; bodyText: string };
    function createDeferred<T>() {
      let resolve!: (value: T) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    }

    // 1. In-flight deduplication: concurrent requests for SPY share 1 upstream call
    {
      let clock = 1_777_640_000_000;
      let calCalls = 0;
      const calEntered = createDeferred<void>();
      const calResponse = createDeferred<RawHttp>();
      const client = new PhoenixPerpsClient({
        nowMs: () => clock,
        maxRetries: 0,
        transport: createM5MockTransport({
          calendarResponder: async () => {
            calCalls += 1;
            calEntered.resolve();
            return await calResponse.promise;
          },
        }),
      });

      const p1 = client.getMarketSnapshot("SPY");
      await calEntered.promise;
      // Second concurrent request joins existing in-flight promise (within 60s TTL)
      const p2 = client.getMarketSnapshot("SPY");
      expect(calCalls).toBe(1);
      expect(client.getCacheDiagnostics().calendarInFlightCount).toBe(1);

      calResponse.resolve({
        status: 200,
        bodyText: JSON.stringify({
          market: "SPY",
          marketCalendarId: "us-equities-nyse",
          calendarUri: CALENDAR_URI_SENTINEL,
          loadedAt: "2026-05-01T14:00:00Z",
          currentState: "open",
          nextMarketState: "afterHours",
          utcNextTransition: "2026-05-01T20:00:00Z",
        }),
      });

      const [s1, s2] = await Promise.all([p1, p2]);
      expect(calCalls).toBe(1);
      expect(s1.market_calendar?.current_state).toBe("open");
      expect(s2.market_calendar?.current_state).toBe("open");
      expect(client.getCacheDiagnostics().calendarInFlightCount).toBe(0);
    }

    // 2. Out-of-order HTTP 200 completion: older request cannot overwrite newer cached entry
    {
      let clock = 1_777_640_000_000;
      let calCall = 0;
      const r1Entered = createDeferred<void>();
      const r1Deferred = createDeferred<RawHttp>();
      const client = new PhoenixPerpsClient({
        nowMs: () => clock,
        maxRetries: 0,
        transport: createM5MockTransport({
          calendarResponder: async () => {
            calCall += 1;
            if (calCall === 1) {
              r1Entered.resolve();
              return await r1Deferred.promise;
            }
            return {
              status: 200,
              bodyText: JSON.stringify({
                market: "SPY",
                marketCalendarId: "us-equities-nyse",
                calendarUri: CALENDAR_URI_SENTINEL,
                loadedAt: "2026-05-01T15:00:00Z",
                currentState: "open",
                nextMarketState: "afterHours",
                utcNextTransition: "2026-05-01T20:00:00Z",
              }),
            };
          },
        }),
      });

      const pOld = client.getMarketSnapshot("SPY");
      await r1Entered.promise;

      // Advance past 60s TTL so a newer refresh launches and completes first
      clock += 65_000;
      const sNew = await client.getMarketSnapshot("SPY");
      expect(sNew.market_calendar?.current_state).toBe("open");
      expect(sNew.market_calendar?.freshness_status).toBe("live");
      expect(sNew.market_calendar?.from_cache).toBe(false);

      // Advance only 5s (within sNew's 60s TTL) and resolve older R1 with afterHours
      clock += 5_000;
      r1Deferred.resolve({
        status: 200,
        bodyText: JSON.stringify({
          market: "SPY",
          marketCalendarId: "us-equities-nyse",
          calendarUri: CALENDAR_URI_SENTINEL,
          loadedAt: "2026-05-01T14:00:00Z",
          currentState: "afterHours",
          nextMarketState: "open",
          utcNextTransition: "2026-05-01T15:00:00Z",
        }),
      });
      const sOld = await pOld;
      expect(sOld.market_calendar?.current_state).toBe("open");
      expect(sOld.market_calendar?.from_cache).toBe(true);
      expect(sOld.market_calendar?.freshness_status).toBe("live");
      expect(sOld.market_calendar?.warning).toBeNull();

      // Verify cache was NOT overwritten by older R1
      const sCheck = await client.getMarketSnapshot("SPY");
      expect(sCheck.market_calendar?.current_state).toBe("open");
      expect(sCheck.market_calendar?.from_cache).toBe(true);
    }

    // 3. Older loadedAt response after TTL expiry preserves cached state tagged STALE (never "live")
    {
      let clock = 1_777_640_000_000;
      let loadedAt = "2026-05-01T15:00:00Z";
      let state: "open" | "afterHours" = "open";
      const client = new PhoenixPerpsClient({
        nowMs: () => clock,
        maxRetries: 0,
        transport: createM5MockTransport({
          calendarResponder: () => ({
            status: 200,
            bodyText: JSON.stringify({
              market: "SPY",
              marketCalendarId: "us-equities-nyse",
              calendarUri: CALENDAR_URI_SENTINEL,
              loadedAt,
              currentState: state,
              nextMarketState: state === "open" ? "afterHours" : "open",
              utcNextTransition: "2026-05-01T20:00:00Z",
            }),
          }),
        }),
      });

      const s1 = await client.getMarketSnapshot("SPY");
      expect(s1.market_calendar?.current_state).toBe("open");
      expect(s1.market_calendar?.freshness_status).toBe("live");

      // Advance past 60s TTL and return an older loadedAt timestamp
      clock += 65_000;
      loadedAt = "2026-05-01T14:00:00Z";
      state = "afterHours";
      const sOlder = await client.getMarketSnapshot("SPY");
      expect(sOlder.market_calendar?.current_state).toBe("open");
      expect(sOlder.market_calendar?.loaded_at_utc).toBe(
        "2026-05-01T15:00:00Z",
      );
      expect(sOlder.market_calendar?.from_cache).toBe(true);
      expect(sOlder.market_calendar?.freshness_status).toBe("stale");
      expect(sOlder.market_calendar?.warning).toContain("stale");
      expect(sOlder.market_calendar?.warning).toContain("older loadedAt");
    }

    // 4a. Superseded stale HTTP 404 while newer HTTP 200 cache is FRESH -> returns newer "live" state
    {
      let clock = 1_777_640_000_000;
      let calCall = 0;
      const r1Entered = createDeferred<void>();
      const r1Deferred = createDeferred<RawHttp>();
      const client = new PhoenixPerpsClient({
        nowMs: () => clock,
        maxRetries: 0,
        transport: createM5MockTransport({
          calendarResponder: async () => {
            calCall += 1;
            if (calCall === 1) {
              r1Entered.resolve();
              return await r1Deferred.promise;
            }
            return {
              status: 200,
              bodyText: JSON.stringify({
                market: "SPY",
                marketCalendarId: "us-equities-nyse",
                calendarUri: CALENDAR_URI_SENTINEL,
                loadedAt: "2026-05-01T15:00:00Z",
                currentState: "open",
                nextMarketState: "afterHours",
                utcNextTransition: "2026-05-01T20:00:00Z",
              }),
            };
          },
        }),
      });

      const pOld404 = client.getMarketSnapshot("SPY");
      await r1Entered.promise;

      // Advance past 60s TTL, newer R2 succeeds with HTTP 200 "open"
      clock += 65_000;
      const sNew = await client.getMarketSnapshot("SPY");
      expect(sNew.market_calendar?.available).toBe(true);
      expect(sNew.market_calendar?.current_state).toBe("open");

      // Resolve older R1 with HTTP 404 within R2's 60s TTL
      clock += 10_000;
      r1Deferred.resolve({
        status: 404,
        bodyText: JSON.stringify({ error: "calendar not found" }),
      });
      const sSuperseded = await pOld404;
      expect(sSuperseded.market_calendar?.available).toBe(true);
      expect(sSuperseded.market_calendar?.status).toBe("available");
      expect(sSuperseded.market_calendar?.current_state).toBe("open");
      expect(sSuperseded.market_calendar?.from_cache).toBe(true);
      expect(sSuperseded.market_calendar?.freshness_status).toBe("live");
      expect(sSuperseded.market_calendar?.warning).toBeNull();

      // Cache still preserves R2's valid "open" state (not overwritten by stale 404)
      const sFollowUp = await client.getMarketSnapshot("SPY");
      expect(sFollowUp.market_calendar?.available).toBe(true);
      expect(sFollowUp.market_calendar?.current_state).toBe("open");
    }

    // 4b. Superseded stale HTTP 404 after newer HTTP 200 cache TTL EXPIRED -> returns newer state tagged STALE (never "live")
    {
      let clock = 1_777_640_000_000;
      let calCall = 0;
      const r1Entered = createDeferred<void>();
      const r1Deferred = createDeferred<RawHttp>();
      const client = new PhoenixPerpsClient({
        nowMs: () => clock,
        maxRetries: 0,
        transport: createM5MockTransport({
          calendarResponder: async () => {
            calCall += 1;
            if (calCall === 1) {
              r1Entered.resolve();
              return await r1Deferred.promise;
            }
            return {
              status: 200,
              bodyText: JSON.stringify({
                market: "SPY",
                marketCalendarId: "us-equities-nyse",
                calendarUri: CALENDAR_URI_SENTINEL,
                loadedAt: "2026-05-01T15:00:00Z",
                currentState: "open",
                nextMarketState: "afterHours",
                utcNextTransition: "2026-05-01T20:00:00Z",
              }),
            };
          },
        }),
      });

      const pOld404 = client.getMarketSnapshot("SPY");
      await r1Entered.promise;

      clock += 65_000;
      const sNew = await client.getMarketSnapshot("SPY");
      expect(sNew.market_calendar?.current_state).toBe("open");

      // Advance ANOTHER 65s so R2's cached entry is now expired before R1's stale 404 resolves
      clock += 65_000;
      r1Deferred.resolve({
        status: 404,
        bodyText: JSON.stringify({ error: "calendar not found" }),
      });
      const sSupersededExpired = await pOld404;
      expect(sSupersededExpired.market_calendar?.available).toBe(true);
      expect(sSupersededExpired.market_calendar?.status).toBe("available");
      expect(sSupersededExpired.market_calendar?.current_state).toBe("open");
      expect(sSupersededExpired.market_calendar?.from_cache).toBe(true);
      expect(sSupersededExpired.market_calendar?.freshness_status).toBe(
        "stale",
      );
      expect(sSupersededExpired.market_calendar?.warning).toContain("stale");
    }
  });

  it("M5A-03: parses partial metadata.calendar objects in exchange/markets defensively while keeping transition marketCalendarId strict", async () => {
    const partialMarkets = [
      makeMarketFixture({
        symbol: "PARTIAL_EMPTY",
        assetId: 101,
        metadata: { name: "Empty Calendar Object", assetClass: "crypto", calendar: {} },
      }),
      makeMarketFixture({
        symbol: "PARTIAL_NULL",
        assetId: 102,
        metadata: { name: "Null Calendar ID", assetClass: null, calendar: { id: null } },
      }),
      makeMarketFixture({
        symbol: "PARTIAL_BLANK",
        assetId: 103,
        metadata: { name: "Blank Calendar ID", assetClass: "crypto", calendar: { id: "" } },
      }),
      makeMarketFixture({
        symbol: "PARTIAL_EQ",
        assetId: 104,
        metadata: { name: "Equities With Blank ID", assetClass: "equities", calendar: { id: "   " } },
      }),
    ];

    // 1. Exchange-markets array parses without rejecting any market
    const parsedMarkets = PhoenixMarketsResponseSchema.parse(partialMarkets);
    expect(parsedMarkets).toHaveLength(4);
    for (const m of parsedMarkets) {
      expect(mapPhoenixMarketToListItem(m).has_market_calendar).toBe(false);
    }

    // 2. Incomplete calendar metadata does NOT trigger calendar requests on crypto or null assetClass
    const requestedUrls: string[] = [];
    const client = new PhoenixPerpsClient({
      nowMs: () => 1_777_640_000_000,
      transport: async (url) => {
        requestedUrls.push(url.href);
        if (url.pathname === "/v1/view/exchange/markets") {
          return { status: 200, bodyText: JSON.stringify(partialMarkets) };
        }
        const obMatch = /^\/v1\/view\/orderbook\/([A-Za-z0-9_-]+)$/.exec(url.pathname);
        if (obMatch) {
          return {
            status: 200,
            bodyText: JSON.stringify({
              slot: 480_000_010,
              symbol: obMatch[1],
              bids: [[99.95, 2000]],
              asks: [[100.05, 2000]],
            }),
          };
        }
        const mpMatch = /^\/v1\/market\/([A-Za-z0-9_-]+)\/mark-price$/.exec(url.pathname);
        if (mpMatch) {
          return {
            status: 200,
            bodyText: JSON.stringify({
              slot: 480_000_010,
              symbol: mpMatch[1],
              markPrice: { price: 100, slot: 480_000_010 },
            }),
          };
        }
        const frMatch = /^\/v1\/funding\/([A-Za-z0-9_-]+)\/rates$/.exec(url.pathname);
        if (frMatch) {
          return { status: 200, bodyText: JSON.stringify({ symbol: frMatch[1], rates: [] }) };
        }
        const statsMatch = /^\/v1\/market\/([A-Za-z0-9_-]+)\/stats\/latest$/.exec(url.pathname);
        if (statsMatch) {
          return {
            status: 200,
            bodyText: JSON.stringify({
              symbol: statsMatch[1],
              timestamp_ms: "1777640000000",
              mark_price: 100,
              oracle_price: 100,
              prev_day_mark_price: 99,
              open_interest: 1000,
              day_volume_usd: 5_000_000,
              day_volume_base: 50_000,
              current_funding_rate: 0.0001,
              eight_hour_funding_rate: 0.0008,
              annualized_funding_rate: 0.1,
            }),
          };
        }
        const fillsMatch = /^\/v1\/trades\/([A-Za-z0-9_-]+)\/fills$/.exec(url.pathname);
        if (fillsMatch) {
          return { status: 200, bodyText: JSON.stringify({ data: [], hasMore: false }) };
        }
        const calMatch = /^\/v1\/market\/([A-Za-z0-9_-]+)\/next-market-calendar-transition$/.exec(url.pathname);
        if (calMatch) {
          return {
            status: 200,
            bodyText: JSON.stringify({
              market: calMatch[1],
              marketCalendarId: "us-equities-nyse",
              calendarUri: CALENDAR_URI_SENTINEL,
              loadedAt: "2026-05-01T14:00:00Z",
              currentState: "open",
            }),
          };
        }
        return { status: 404, bodyText: JSON.stringify({ error: "not found" }) };
      },
    });

    const list = await client.listMarkets();
    expect(list.total_markets).toBe(4);

    for (const sym of ["PARTIAL_EMPTY", "PARTIAL_NULL", "PARTIAL_BLANK"]) {
      const snap = await client.getMarketSnapshot(sym);
      expect(snap.market_calendar?.available).toBe(false);
      expect(snap.market_calendar?.status).toBe("not_queried");
      expect(snap.market_calendar?.current_state).toBeNull();
    }
    expect(
      requestedUrls.filter((u) => u.includes("next-market-calendar-transition")),
    ).toHaveLength(0);

    // Explicitly non-crypto assetClass ("equities") still independently qualifies
    const eqSnap = await client.getMarketSnapshot("PARTIAL_EQ");
    expect(eqSnap.market_calendar?.available).toBe(true);
    expect(eqSnap.market_calendar?.current_state).toBe("open");
    expect(
      requestedUrls.filter((u) =>
        u.includes("/PARTIAL_EQ/next-market-calendar-transition"),
      ),
    ).toHaveLength(1);

    // 3. Transition endpoint response STILL strictly rejects missing, null, or blank marketCalendarId
    for (const badId of [undefined, null, "", "   "]) {
      const payload: Record<string, unknown> = {
        market: "SPY",
        calendarUri: CALENDAR_URI_SENTINEL,
        loadedAt: "2026-05-01T14:00:00Z",
        currentState: "open",
      };
      if (badId !== undefined) {
        payload.marketCalendarId = badId;
      }
      expect(() =>
        PhoenixNextMarketCalendarTransitionResponseSchema.parse(payload),
      ).toThrow();
    }
  });
});
