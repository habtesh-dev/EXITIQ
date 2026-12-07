import { z } from "zod";

/**
 * Verified read-only Zod schemas for Phoenix Perpetuals REST API
 * (`https://perp-api.phoenix.trade`), validated directly against live
 * responses from:
 *   - GET /v1/view/exchange/markets
 *   - GET /v1/view/orderbook/{symbol}
 *   - GET /v1/market/{symbol}/mark-price
 *   - GET /v1/funding/{symbol}/rates
 */

export const PHOENIX_PERPS_BASE_URL = "https://perp-api.phoenix.trade";
export const PHOENIX_PERPS_DOCS_URL =
  "https://www.phoenix.trade/learn/trade-perps-with-api";

export const PhoenixMarketSymbolSchema = z
  .string()
  .trim()
  .regex(
    /^[A-Za-z0-9_-]{1,24}$/,
    "Invalid Phoenix perpetual market symbol format",
  );

export const PhoenixRiskFactorsSchema = z
  .object({
    maintenance: z.number(),
    maintenanceBps: z.number(),
    backstop: z.number(),
    backstopBps: z.number(),
    highRisk: z.number(),
    highRiskBps: z.number(),
    upnl: z.number().optional(),
    upnlBps: z.number().optional(),
    upnlForWithdrawals: z.number().optional(),
    upnlForWithdrawalsBps: z.number().optional(),
    cancelOrder: z.number().optional(),
    cancelOrderBps: z.number().optional(),
  })
  .passthrough();

export const PhoenixLeverageTierSchema = z
  .object({
    maxLeverage: z.number().positive(),
    maxSizeBaseLots: z.number().nonnegative(),
    limitOrderRiskFactor: z.number().optional(),
    limitOrderRiskFactorBps: z.number().optional(),
  })
  .passthrough();

export const PhoenixMarketMetadataSchema = z
  .object({
    name: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    assetClass: z.string().nullable().optional(),
    classifications: z.array(z.string()).optional(),
    displayColor: z.string().nullable().optional(),
  })
  .passthrough();

export const PhoenixStatsSnapshotSchema = z
  .object({
    slot: z.number().int().nonnegative(),
    slotIndex: z.number().int().nonnegative().optional(),
    openInterestBaseLots: z.union([z.string(), z.number()]).optional(),
    fundingStartIntervalTimestamp: z.union([z.string(), z.number()]).optional(),
    cumulativeFundingRate: z.union([z.string(), z.number()]).optional(),
  })
  .passthrough();

export const PhoenixMarketSchema = z
  .object({
    symbol: z.string().min(1),
    assetId: z.number().int().nonnegative(),
    marketStatus: z.string(),
    metadata: PhoenixMarketMetadataSchema.optional(),
    marketPubkey: z.string().optional(),
    splinePubkey: z.string().optional(),
    tickSize: z.number().nonnegative(),
    baseLotsDecimals: z.number().int(),
    takerFee: z.number().nonnegative(),
    makerFee: z.number(),
    leverageTiers: z.array(PhoenixLeverageTierSchema).min(1),
    riskFactors: PhoenixRiskFactorsSchema,
    fundingIntervalSeconds: z.number().int().positive(),
    fundingPeriodSeconds: z.number().int().positive(),
    maxFundingRatePerIntervalPercentage: z.number().optional(),
    openInterestCapBaseLots: z.union([z.string(), z.number()]).optional(),
    maxLiquidationSizeBaseLots: z.union([z.string(), z.number()]).optional(),
    isolatedOnly: z.boolean().optional(),
    statsSnapshot: PhoenixStatsSnapshotSchema.optional(),
  })
  .passthrough();

export type PhoenixMarket = z.infer<typeof PhoenixMarketSchema>;

export const PhoenixMarketsResponseSchema = z.array(PhoenixMarketSchema);

export const PhoenixOrderbookLevelSchema = z.tuple([
  z.number().positive(),
  z.number().nonnegative(),
]);

export type PhoenixOrderbookLevel = z.infer<typeof PhoenixOrderbookLevelSchema>;

export const PhoenixOrderbookResponseSchema = z
  .object({
    slot: z.number().int().nonnegative(),
    symbol: z.string().min(1),
    bids: z.array(PhoenixOrderbookLevelSchema),
    asks: z.array(PhoenixOrderbookLevelSchema),
  })
  .passthrough();

export type PhoenixOrderbookResponse = z.infer<
  typeof PhoenixOrderbookResponseSchema
>;

export const PhoenixMarkPriceResponseSchema = z
  .object({
    slot: z.number().int().nonnegative(),
    slotIndex: z.number().int().nonnegative().optional(),
    symbol: z.string().min(1),
    markPrice: z.object({
      price: z.number().positive(),
      slot: z.number().int().nonnegative(),
    }),
  })
  .passthrough();

export type PhoenixMarkPriceResponse = z.infer<
  typeof PhoenixMarkPriceResponseSchema
>;

export const PhoenixFundingRatePointSchema = z.object({
  timestamp: z.number().int(),
  fundingRatePercentage: z.string(),
});

export const PhoenixFundingRatesResponseSchema = z
  .object({
    marketId: z.number().int().optional(),
    symbol: z.string().min(1),
    rates: z.array(PhoenixFundingRatePointSchema),
  })
  .passthrough();

export type PhoenixFundingRatesResponse = z.infer<
  typeof PhoenixFundingRatesResponseSchema
>;

/**
 * Strict request schema for POST /api/perps/assessments.
 * Explicitly `.strict()` so wallet, taker, privateKey, order, or signing fields
 * are rejected fail-closed.
 */
export const PerpsExitAssessmentRequestSchema = z
  .object({
    symbol: PhoenixMarketSymbolSchema,
    side: z.enum(["long", "short"]),
    notional_usd: z
      .number()
      .finite()
      .min(10, "Position notional must be at least $10 USD")
      .max(500_000_000, "Position notional exceeds $500,000,000 assessment cap"),
    entry_price: z.number().finite().positive().optional(),
    collateral_usd: z.number().finite().positive().max(500_000_000).optional(),
    leverage: z.number().finite().min(1).max(100).optional(),
  })
  .strict();

export type PerpsExitAssessmentRequest = z.infer<
  typeof PerpsExitAssessmentRequestSchema
>;

export type PerpsFreshnessStatus = "live" | "stale" | "unavailable";

export interface PerpsMarketListItem {
  symbol: string;
  name: string;
  asset_class: string;
  market_status: string;
  max_leverage: number;
  taker_fee_bps: number;
  maker_fee_bps: number;
  maintenance_bps_of_initial: number;
  funding_interval_seconds: number;
  isolated_only: boolean;
  market_pubkey: string | null;
  slot: number | null;
}

export interface PerpsFundingSummary {
  available: boolean;
  latest_rate_pct_per_interval: string | null;
  annualized_rate_pct_est: string | null;
  latest_timestamp_utc: string | null;
  interval_seconds: number;
  sample_count: number;
  warning: string | null;
}

export interface PerpsMarketSnapshot {
  source: "PHOENIX_PERPS_PUBLIC_REST_API";
  source_base_url: string;
  read_only: true;
  symbol: string;
  market: PerpsMarketListItem;
  mark_price: number;
  mark_price_slot: number;
  orderbook_slot: number;
  best_bid: number | null;
  best_ask: number | null;
  mid_price: number | null;
  spread_bps: number | null;
  bids: PhoenixOrderbookLevel[];
  asks: PhoenixOrderbookLevel[];
  total_bid_depth_usd: number;
  total_ask_depth_usd: number;
  bid_levels_count: number;
  ask_levels_count: number;
  funding: PerpsFundingSummary;
  risk_parameters: {
    max_leverage: number;
    initial_margin_rate_pct: number;
    maintenance_factor_bps: number;
    implied_single_position_mmr_pct: number;
    cancel_order_factor_bps: number | null;
    backstop_factor_bps: number | null;
    high_risk_factor_bps: number | null;
    taker_fee_rate: number;
    maker_fee_rate: number;
  };
  data_freshness: {
    fetched_at_utc: string;
    age_seconds: number;
    freshness_status: PerpsFreshnessStatus;
    from_cache: boolean;
    upstream_warning: string | null;
    endpoints_queried: string[];
  };
}

export const PERPS_EXECUTION_DISCLAIMER =
  "Displayed Phoenix order-book depth is a point-in-time read-only snapshot — NOT a guaranteed executable fill. Real execution faces queue priority, order cancellations, latency, MEV, and rapid liquidity shifts.";

export const PERPS_MARGIN_DISCLAIMER =
  "Illustrative single-position maintenance margin estimate derived from Phoenix's verified market maxLeverage and riskFactors.maintenanceBps assuming 100% USDC collateral, zero other positions, zero pending risk-increasing orders, and zero unsettled funding. Official Phoenix liquidations depend on unified cross-margin Account Health — do not treat this as an official liquidation price.";

export const PERPS_STRESS_DISCLAIMER =
  "Stress scenarios apply explicit hypothetical adverse price shocks (-5%/-12%/-20% for longs; +5%/+12%/+20% for shorts) and hypothetical visible order-book depth haircuts (-25%/-50%/-75%). They are analytical estimates, not market forecasts.";
