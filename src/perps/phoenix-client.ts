import https from "node:https";
import { gunzipSync, inflateSync } from "node:zlib";
import {
  SecurityGuardrailError,
  redactSecrets,
} from "../providers/jupiter.js";
import {
  PERPS_ASSESSMENT_SCHEMA_VERSION,
  PHOENIX_PERPS_BASE_URL,
  SLOT_SKEW_WARNING_THRESHOLD,
  PhoenixFundingRatesResponseSchema,
  PhoenixMarkPriceResponseSchema,
  PhoenixMarketSymbolSchema,
  PhoenixMarketsResponseSchema,
  PhoenixOrderbookResponseSchema,
  computeAggregateDepthUsd,
  computeSlotSkewDiagnostics,
  computeTopOfBookMetrics,
  normalizeOrderbookLevelsWithDiagnostics,
  parseOpenInterestCapBaseLots,
  safeRoundFinite,
  type OrderbookSanitizationSummary,
  type PerpsFreshnessStatus,
  type PerpsFundingSummary,
  type PerpsLeverageTier,
  type PerpsMarketListItem,
  type PerpsMarketSnapshot,
  type PhoenixFundingRatesResponse,
  type PhoenixMarkPriceResponse,
  type PhoenixMarket,
  type PhoenixOrderbookResponse,
} from "./phoenix.schema.js";

export { SLOT_SKEW_WARNING_THRESHOLD };

export const ALLOWED_PHOENIX_HOSTNAMES = new Set<string>([
  "perp-api.phoenix.trade",
]);

const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB hard ceiling
const MARKETS_FRESH_TTL_MS = 60_000;
const FUNDING_FRESH_TTL_MS = 30_000;
const BOOK_FRESH_TTL_MS = 5_000;
const MAX_RETRIES = 1;

const PRIORITY_SYMBOLS = [
  "SOL",
  "BTC",
  "ETH",
  "JUP",
  "RAY",
  "kBONK",
  "LINK",
  "DOGE",
  "ADA",
  "TAO",
  "AVAX",
  "SUI",
  "HYPE",
  "WIF",
  "PYTH",
];

const ALLOWED_PATH_PATTERNS = [
  /^\/v1\/view\/exchange\/markets$/,
  /^\/v1\/view\/orderbook\/[A-Za-z0-9_-]{1,24}$/,
  /^\/v1\/market\/[A-Za-z0-9_-]{1,24}\/mark-price$/,
  /^\/v1\/funding\/[A-Za-z0-9_-]{1,24}\/rates$/,
];

const FORBIDDEN_PATH_TOKENS = [
  "/execute",
  "/trade",
  "/cancel",
  "/withdraw",
  "/deposit",
  "/sign",
  "/wallet",
  "/account",
  "..",
  "\0",
  "?",
  "#",
];

export class PhoenixUpstreamError extends Error {
  public readonly statusCode: number;
  public readonly endpoint: string;

  constructor(message: string, statusCode: number, endpoint: string) {
    super(redactSecrets(message));
    this.name = "PhoenixUpstreamError";
    this.statusCode = statusCode;
    this.endpoint = endpoint;
  }
}

/**
 * Enforces that every Phoenix request is strictly HTTPS GET to an allowlisted
 * read-only public endpoint on `perp-api.phoenix.trade`.
 */
export function assertReadOnlyPhoenixEndpoint(path: string): URL {
  const lower = path.toLowerCase();
  if (FORBIDDEN_PATH_TOKENS.some((tok) => lower.includes(tok))) {
    throw new SecurityGuardrailError(
      `Forbidden Phoenix endpoint path "${path}" in read-only mode`,
    );
  }
  if (!ALLOWED_PATH_PATTERNS.some((re) => re.test(path))) {
    throw new SecurityGuardrailError(
      `Phoenix path "${path}" is not in the read-only endpoint allowlist`,
    );
  }

  const url = new URL(path, PHOENIX_PERPS_BASE_URL);
  if (url.protocol !== "https:") {
    throw new SecurityGuardrailError("Phoenix client requires HTTPS");
  }
  if (!ALLOWED_PHOENIX_HOSTNAMES.has(url.hostname.toLowerCase())) {
    throw new SecurityGuardrailError(
      `Phoenix hostname "${url.hostname}" is not allowlisted`,
    );
  }
  return url;
}

export interface PhoenixRawHttpResult {
  status: number;
  bodyText: string;
}

export type PhoenixTransport = (
  url: URL,
  timeoutMs: number,
) => Promise<PhoenixRawHttpResult>;

interface CacheEntry<T> {
  value: T;
  fetchedAtMs: number;
}

export interface PhoenixPerpsClientOptions {
  transport?: PhoenixTransport;
  nowMs?: () => number;
  timeoutMs?: number;
  marketsTtlMs?: number;
  bookTtlMs?: number;
  fundingTtlMs?: number;
  maxRetries?: number;
}

function createDefaultIPv4Transport(): PhoenixTransport {
  const agent = new https.Agent({
    keepAlive: true,
    maxSockets: 6,
  });

  return (url: URL, timeoutMs: number): Promise<PhoenixRawHttpResult> =>
    new Promise((resolveReq, rejectReq) => {
      let settled = false;
      const doneResolve = (val: PhoenixRawHttpResult) => {
        if (settled) return;
        settled = true;
        resolveReq(val);
      };
      const doneReject = (err: Error) => {
        if (settled) return;
        settled = true;
        rejectReq(err);
      };

      const req = https.request(
        {
          hostname: url.hostname,
          port: 443,
          path: url.pathname,
          method: "GET",
          family: 4,
          agent,
          timeout: timeoutMs,
          headers: {
            Accept: "application/json",
            "Accept-Encoding": "gzip, deflate",
            "User-Agent": "EXITIQ-Perps-ReadOnly/0.1",
          },
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400) {
            res.resume();
            doneReject(
              new SecurityGuardrailError(
                `Redirects are disabled for Phoenix read-only requests (HTTP ${status})`,
              ),
            );
            return;
          }

          const chunks: Buffer[] = [];
          let bytes = 0;
          res.on("data", (chunk: Buffer) => {
            bytes += chunk.byteLength;
            if (bytes > MAX_RESPONSE_BYTES) {
              res.destroy();
              doneReject(
                new PhoenixUpstreamError(
                  `Phoenix response exceeded ${MAX_RESPONSE_BYTES} byte limit`,
                  502,
                  url.pathname,
                ),
              );
              return;
            }
            chunks.push(chunk);
          });

          res.on("end", () => {
            try {
              const rawBuf = Buffer.concat(chunks);
              const enc = String(
                res.headers["content-encoding"] ?? "",
              ).toLowerCase();
              let decoded: Buffer = rawBuf;
              if (enc === "gzip") {
                decoded = gunzipSync(rawBuf, {
                  maxOutputLength: MAX_RESPONSE_BYTES * 2,
                });
              } else if (enc === "deflate") {
                decoded = inflateSync(rawBuf, {
                  maxOutputLength: MAX_RESPONSE_BYTES * 2,
                });
              }
              doneResolve({
                status,
                bodyText: decoded.toString("utf-8"),
              });
            } catch (decodeErr) {
              doneReject(
                new PhoenixUpstreamError(
                  `Failed to decode Phoenix response: ${decodeErr instanceof Error ? decodeErr.message : String(decodeErr)}`,
                  502,
                  url.pathname,
                ),
              );
            }
          });

          res.on("error", (err) => {
            doneReject(
              new PhoenixUpstreamError(
                `Phoenix response stream error: ${err.message}`,
                502,
                url.pathname,
              ),
            );
          });
        },
      );

      req.on("timeout", () => {
        req.destroy();
        doneReject(
          new PhoenixUpstreamError(
            `Phoenix request timed out after ${timeoutMs}ms`,
            504,
            url.pathname,
          ),
        );
      });

      req.on("error", (err) => {
        doneReject(
          new PhoenixUpstreamError(
            `Phoenix network error: ${err.message}`,
            502,
            url.pathname,
          ),
        );
      });

      req.end();
    });
}

export function mapPhoenixMarketToListItem(m: PhoenixMarket): PerpsMarketListItem {
  const maxLev = m.leverageTiers[0]?.maxLeverage ?? 1;
  return {
    symbol: m.symbol,
    name: m.metadata?.name?.trim() || m.symbol,
    asset_class: m.metadata?.assetClass?.trim() || "other",
    market_status: m.marketStatus,
    max_leverage: maxLev,
    taker_fee_bps: safeRoundFinite(m.takerFee * 10_000, 3),
    maker_fee_bps: safeRoundFinite(m.makerFee * 10_000, 3),
    maintenance_bps_of_initial: m.riskFactors.maintenanceBps,
    funding_interval_seconds: m.fundingIntervalSeconds,
    isolated_only: m.isolatedOnly === true,
    tick_size:
      Number.isFinite(m.tickSize) && m.tickSize > 0 ? m.tickSize : null,
    market_pubkey: m.marketPubkey ?? null,
    slot: m.statsSnapshot?.slot ?? null,
  };
}

/**
 * Strictly read-only, TTL-cached Phoenix Perpetuals REST API client with
 * explicit freshness metadata and graceful stale-while-error disclosure.
 */
export class PhoenixPerpsClient {
  private readonly transport: PhoenixTransport;
  private readonly nowMs: () => number;
  private readonly timeoutMs: number;
  private readonly marketsTtlMs: number;
  private readonly bookTtlMs: number;
  private readonly fundingTtlMs: number;
  private readonly maxRetries: number;

  private marketsCache: CacheEntry<PhoenixMarket[]> | null = null;
  private readonly orderbookCache = new Map<
    string,
    CacheEntry<PhoenixOrderbookResponse>
  >();
  private readonly markPriceCache = new Map<
    string,
    CacheEntry<PhoenixMarkPriceResponse>
  >();
  private readonly fundingCache = new Map<
    string,
    CacheEntry<PhoenixFundingRatesResponse>
  >();

  constructor(options: PhoenixPerpsClientOptions = {}) {
    this.transport = options.transport ?? createDefaultIPv4Transport();
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.marketsTtlMs = options.marketsTtlMs ?? MARKETS_FRESH_TTL_MS;
    this.bookTtlMs = options.bookTtlMs ?? BOOK_FRESH_TTL_MS;
    this.fundingTtlMs = options.fundingTtlMs ?? FUNDING_FRESH_TTL_MS;
    this.maxRetries = options.maxRetries ?? MAX_RETRIES;
  }

  private async fetchJsonValidated<T>(
    path: string,
    parse: (raw: unknown) => T,
  ): Promise<T> {
    const url = assertReadOnlyPhoenixEndpoint(path);
    let lastErr: unknown = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const res = await this.transport(url, this.timeoutMs);
        if (res.status < 200 || res.status >= 300) {
          throw new PhoenixUpstreamError(
            `Phoenix API returned HTTP ${res.status}`,
            res.status === 404 ? 404 : 502,
            path,
          );
        }
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(res.bodyText);
        } catch {
          throw new PhoenixUpstreamError(
            "Phoenix API returned malformed JSON",
            502,
            path,
          );
        }
        return parse(parsedJson);
      } catch (err) {
        lastErr = err;
        if (
          err instanceof SecurityGuardrailError ||
          (err instanceof PhoenixUpstreamError && err.statusCode === 404)
        ) {
          throw err;
        }
        if (attempt < this.maxRetries) {
          await new Promise((r) => setTimeout(r, 300));
        }
      }
    }

    if (lastErr instanceof PhoenixUpstreamError) {
      throw lastErr;
    }
    throw new PhoenixUpstreamError(
      lastErr instanceof Error ? lastErr.message : String(lastErr),
      502,
      path,
    );
  }

  private async fetchWithCache<T>(params: {
    cached: CacheEntry<T> | null | undefined;
    setCached: (entry: CacheEntry<T>) => void;
    ttlMs: number;
    path: string;
    parse: (raw: unknown) => T;
  }): Promise<{
    value: T;
    fetchedAtMs: number;
    fromCache: boolean;
    stale: boolean;
    warning: string | null;
  }> {
    const now = this.nowMs();
    if (params.cached && now - params.cached.fetchedAtMs <= params.ttlMs) {
      return {
        value: params.cached.value,
        fetchedAtMs: params.cached.fetchedAtMs,
        fromCache: true,
        stale: false,
        warning: null,
      };
    }

    try {
      const fresh = await this.fetchJsonValidated(params.path, params.parse);
      const fetchedAtMs = this.nowMs();
      params.setCached({ value: fresh, fetchedAtMs });
      return {
        value: fresh,
        fetchedAtMs,
        fromCache: false,
        stale: false,
        warning: null,
      };
    } catch (err) {
      // If a previously validated snapshot exists, return it explicitly tagged STALE.
      if (params.cached) {
        const reason =
          err instanceof Error ? err.message : "Phoenix upstream unreachable";
        return {
          value: params.cached.value,
          fetchedAtMs: params.cached.fetchedAtMs,
          fromCache: true,
          stale: true,
          warning: `Serving cached Phoenix data (stale): ${redactSecrets(reason)}`,
        };
      }
      throw err;
    }
  }

  public async listMarkets(options?: {
    activeOnly?: boolean;
  }): Promise<{
    schema_version: typeof PERPS_ASSESSMENT_SCHEMA_VERSION;
    source: "PHOENIX_PERPS_PUBLIC_REST_API";
    source_endpoint: string;
    read_only: true;
    total_markets: number;
    active_crypto_count: number;
    markets: PerpsMarketListItem[];
    data_freshness: {
      fetched_at_utc: string;
      age_seconds: number;
      freshness_status: PerpsFreshnessStatus;
      from_cache: boolean;
      upstream_warning: string | null;
    };
  }> {
    const res = await this.fetchWithCache({
      cached: this.marketsCache,
      setCached: (entry) => {
        this.marketsCache = entry;
      },
      ttlMs: this.marketsTtlMs,
      path: "/v1/view/exchange/markets",
      parse: (raw) => PhoenixMarketsResponseSchema.parse(raw),
    });

    const filtered =
      options?.activeOnly === false
        ? res.value
        : res.value.filter((m) => m.marketStatus === "active");

    const mapped = filtered.map(mapPhoenixMarketToListItem).sort((a, b) => {
      const ia = PRIORITY_SYMBOLS.indexOf(a.symbol);
      const ib = PRIORITY_SYMBOLS.indexOf(b.symbol);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      if (a.asset_class === "crypto" && b.asset_class !== "crypto") return -1;
      if (a.asset_class !== "crypto" && b.asset_class === "crypto") return 1;
      return a.symbol.localeCompare(b.symbol);
    });

    const now = this.nowMs();
    const ageSeconds = Math.max(0, Math.floor((now - res.fetchedAtMs) / 1_000));

    return {
      schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
      source: "PHOENIX_PERPS_PUBLIC_REST_API",
      source_endpoint: `${PHOENIX_PERPS_BASE_URL}/v1/view/exchange/markets`,
      read_only: true,
      total_markets: mapped.length,
      active_crypto_count: mapped.filter((m) => m.asset_class === "crypto")
        .length,
      markets: mapped,
      data_freshness: {
        fetched_at_utc: new Date(res.fetchedAtMs).toISOString(),
        age_seconds: ageSeconds,
        freshness_status: res.stale ? "stale" : "live",
        from_cache: res.fromCache,
        upstream_warning: res.warning,
      },
    };
  }

  public async getMarketSnapshot(rawSymbol: string): Promise<PerpsMarketSnapshot> {
    const symbol = PhoenixMarketSymbolSchema.parse(rawSymbol);

    // 1. Resolve verified market metadata
    const marketsRes = await this.fetchWithCache({
      cached: this.marketsCache,
      setCached: (entry) => {
        this.marketsCache = entry;
      },
      ttlMs: this.marketsTtlMs,
      path: "/v1/view/exchange/markets",
      parse: (raw) => PhoenixMarketsResponseSchema.parse(raw),
    });

    const marketObj = marketsRes.value.find(
      (m) => m.symbol.toUpperCase() === symbol.toUpperCase(),
    );
    if (!marketObj) {
      throw new PhoenixUpstreamError(
        `Phoenix perpetual market "${symbol}" not found`,
        404,
        `/v1/view/orderbook/${symbol}`,
      );
    }

    const canonicalSymbol = marketObj.symbol;
    const obPath = `/v1/view/orderbook/${canonicalSymbol}`;
    const mpPath = `/v1/market/${canonicalSymbol}/mark-price`;
    const frPath = `/v1/funding/${canonicalSymbol}/rates`;

    // 2. Fetch orderbook, mark price, and non-fatal funding concurrently (R-1)
    const orderbookPromise = this.fetchWithCache({
      cached: this.orderbookCache.get(canonicalSymbol),
      setCached: (entry) => this.orderbookCache.set(canonicalSymbol, entry),
      ttlMs: this.bookTtlMs,
      path: obPath,
      parse: (raw) => PhoenixOrderbookResponseSchema.parse(raw),
    });

    const markPricePromise = this.fetchWithCache({
      cached: this.markPriceCache.get(canonicalSymbol),
      setCached: (entry) => this.markPriceCache.set(canonicalSymbol, entry),
      ttlMs: this.bookTtlMs,
      path: mpPath,
      parse: (raw) => PhoenixMarkPriceResponseSchema.parse(raw),
    });

    const fundingPromise: Promise<PerpsFundingSummary> = (async () => {
      try {
        const frRes = await this.fetchWithCache({
          cached: this.fundingCache.get(canonicalSymbol),
          setCached: (entry) => this.fundingCache.set(canonicalSymbol, entry),
          ttlMs: this.fundingTtlMs,
          path: frPath,
          parse: (raw) => PhoenixFundingRatesResponseSchema.parse(raw),
        });
        const sortedRates = [...frRes.value.rates].sort(
          (a, b) => a.timestamp - b.timestamp,
        );
        const latest = sortedRates[sortedRates.length - 1];
        const latestPctNum = latest
          ? Number(latest.fundingRatePercentage)
          : NaN;
        const intervalsPerYear =
          (365 * 24 * 3600) / Math.max(1, marketObj.fundingIntervalSeconds);
        const annualizedRate = latestPctNum * intervalsPerYear;
        return {
          available: Boolean(latest),
          latest_rate_pct_per_interval: latest
            ? latest.fundingRatePercentage
            : null,
          annualized_rate_pct_est: Number.isFinite(annualizedRate)
            ? annualizedRate.toFixed(2)
            : null,
          latest_timestamp_utc: latest
            ? new Date(latest.timestamp * 1_000).toISOString()
            : null,
          interval_seconds: marketObj.fundingIntervalSeconds,
          sample_count: sortedRates.length,
          warning: frRes.warning,
        };
      } catch (frErr) {
        return {
          available: false,
          latest_rate_pct_per_interval: null,
          annualized_rate_pct_est: null,
          latest_timestamp_utc: null,
          interval_seconds: marketObj.fundingIntervalSeconds,
          sample_count: 0,
          warning: `Funding rate feed unavailable: ${redactSecrets(frErr instanceof Error ? frErr.message : String(frErr))}`,
        };
      }
    })();

    const [obRes, mpRes, funding] = await Promise.all([
      orderbookPromise,
      markPricePromise,
      fundingPromise,
    ]);

    // Aggregate duplicate price tuples, drop invalid/overflow entries, and sort canonically
    const bidNorm = normalizeOrderbookLevelsWithDiagnostics(
      obRes.value.bids,
      "bids",
    );
    const askNorm = normalizeOrderbookLevelsWithDiagnostics(
      obRes.value.asks,
      "asks",
    );
    const bids = bidNorm.levels;
    const asks = askNorm.levels;

    const totalDiscarded =
      bidNorm.discarded_invalid_levels_count +
      askNorm.discarded_invalid_levels_count;
    const totalOverflowPrices =
      bidNorm.overflow_prices_count + askNorm.overflow_prices_count;
    const discardedSafe = Number.isSafeInteger(totalDiscarded);
    const overflowPricesSafe = Number.isSafeInteger(totalOverflowPrices);
    const orderbookSanitization: OrderbookSanitizationSummary = {
      discarded_bid_levels_count: bidNorm.discarded_invalid_levels_count,
      discarded_ask_levels_count: askNorm.discarded_invalid_levels_count,
      discarded_invalid_levels_count: discardedSafe ? totalDiscarded : null,
      discarded_levels_detected:
        !discardedSafe ||
        bidNorm.discarded_invalid_levels_count > 0 ||
        askNorm.discarded_invalid_levels_count > 0,
      discarded_count_status: discardedSafe ? "EXACT" : "OVERFLOW_OR_INVALID",
      duplicate_overflow_detected:
        bidNorm.overflow_detected || askNorm.overflow_detected,
      bid_overflow_detected: bidNorm.overflow_detected,
      ask_overflow_detected: askNorm.overflow_detected,
      overflow_prices_count: overflowPricesSafe ? totalOverflowPrices : null,
      bid_overflow_prices_count: bidNorm.overflow_prices_count,
      ask_overflow_prices_count: askNorm.overflow_prices_count,
    };

    const topOfBook = computeTopOfBookMetrics(
      bids,
      asks,
      orderbookSanitization,
    );
    const bestBid = topOfBook.best_bid;
    const bestAsk = topOfBook.best_ask;
    const bookIntegrityStatus = topOfBook.book_integrity_status;
    const midPrice = topOfBook.display_mid_price;
    const spreadBps = topOfBook.spread_bps;

    const bidDepthRes = computeAggregateDepthUsd(bids);
    const askDepthRes = computeAggregateDepthUsd(asks);
    const totalBidDepthUsd = bidDepthRes.total_usd;
    const totalAskDepthUsd = askDepthRes.total_usd;

    const mappedMarket = mapPhoenixMarketToListItem(marketObj);
    const maxLev = marketObj.leverageTiers[0]?.maxLeverage ?? 1;
    const rawInitialMarginRatePct = (1 / maxLev) * 100;
    const initialMarginRatePct = safeRoundFinite(rawInitialMarginRatePct, 4);
    const maintenanceFactorBps = marketObj.riskFactors.maintenanceBps;
    const rawImpliedMmrPct =
      initialMarginRatePct !== null
        ? initialMarginRatePct * (maintenanceFactorBps / 10_000)
        : Number.NaN;
    const impliedMmrPct = safeRoundFinite(rawImpliedMmrPct, 4);
    const feeOrMarginOverflowed =
      mappedMarket.taker_fee_bps === null ||
      mappedMarket.maker_fee_bps === null ||
      initialMarginRatePct === null ||
      impliedMmrPct === null;
    const riskParametersReason: "OK" | "FEE_OR_MARGIN_ARITHMETIC_OVERFLOW" =
      feeOrMarginOverflowed ? "FEE_OR_MARGIN_ARITHMETIC_OVERFLOW" : "OK";

    const oldestFetchedMs = Math.min(obRes.fetchedAtMs, mpRes.fetchedAtMs);
    const now = this.nowMs();
    const ageSeconds = Math.max(0, Math.floor((now - oldestFetchedMs) / 1_000));
    const anyStale = obRes.stale || mpRes.stale || marketsRes.stale;
    const slotSkewDiag = computeSlotSkewDiagnostics({
      orderbookSlot: obRes.value.slot,
      markPriceSlot: mpRes.value.markPrice.slot,
      mixedFeedFreshness: obRes.stale !== mpRes.stale,
    });
    const sanitizationWarning =
      orderbookSanitization.duplicate_overflow_detected
        ? `Order-book data warning: duplicate-price aggregation overflow detected across ${orderbookSanitization.overflow_prices_count ?? "an unknown number of"} price level(s); discarded ${orderbookSanitization.discarded_invalid_levels_count ?? "an unknown number of"} invalid/overflow level(s).`
        : orderbookSanitization.discarded_levels_detected
          ? `Order-book sanitization: discarded ${orderbookSanitization.discarded_invalid_levels_count ?? "an unknown number of"} invalid or zero-size level(s) (${orderbookSanitization.discarded_bid_levels_count ?? "unknown"} bid, ${orderbookSanitization.discarded_ask_levels_count ?? "unknown"} ask).`
          : null;
    const depthOverflowSides = [
      bidDepthRes.overflow_detected ? "bid" : null,
      askDepthRes.overflow_detected ? "ask" : null,
    ].filter((s): s is string => s !== null);
    const depthOverflowWarning =
      depthOverflowSides.length > 0
        ? `Order-book aggregate USD depth overflow on ${depthOverflowSides.join(" and ")} side(s); unavailable aggregate depth is reported as null.`
        : null;
    const feeOrMarginOverflowWarning = feeOrMarginOverflowed
      ? "Market fee or margin-parameter conversion overflowed finite bounds; affected values are reported as null rather than zero."
      : null;
    const parsedOiCap = parseOpenInterestCapBaseLots(
      marketObj.openInterestCapBaseLots,
    );
    const oiCapInvalidWarning =
      parsedOiCap.status === "INVALID_OR_UNSAFE"
        ? "Market openInterestCapBaseLots metadata is malformed or exceeds safe integer precision; market OI cap is reported as null."
        : null;
    const mappedLeverageTiers: PerpsLeverageTier[] = marketObj.leverageTiers.map(
      (tier) => ({
        max_leverage: tier.maxLeverage,
        max_size_base_lots: tier.maxSizeBaseLots,
      }),
    );
    const warnings = Array.from(
      new Set(
        [
          marketsRes.warning,
          obRes.warning,
          mpRes.warning,
          slotSkewDiag.slot_skew_warning,
          sanitizationWarning,
          depthOverflowWarning,
          feeOrMarginOverflowWarning,
          oiCapInvalidWarning,
        ].filter((w): w is string => Boolean(w)),
      ),
    );

    return {
      schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
      source: "PHOENIX_PERPS_PUBLIC_REST_API",
      source_base_url: PHOENIX_PERPS_BASE_URL,
      read_only: true,
      symbol: canonicalSymbol,
      market: mappedMarket,
      mark_price: mpRes.value.markPrice.price,
      mark_price_slot: mpRes.value.markPrice.slot,
      orderbook_slot: obRes.value.slot,
      best_bid: bestBid,
      best_ask: bestAsk,
      mid_price: midPrice,
      spread_bps: spreadBps,
      book_integrity_status: bookIntegrityStatus,
      orderbook_sanitization: orderbookSanitization,
      bids,
      asks,
      total_bid_depth_usd: totalBidDepthUsd,
      total_ask_depth_usd: totalAskDepthUsd,
      bid_levels_count: bids.length,
      ask_levels_count: asks.length,
      funding,
      risk_parameters: {
        max_leverage: maxLev,
        initial_margin_rate_pct: initialMarginRatePct,
        maintenance_factor_bps: maintenanceFactorBps,
        implied_single_position_mmr_pct: impliedMmrPct,
        risk_parameters_reason: riskParametersReason,
        cancel_order_factor_bps: marketObj.riskFactors.cancelOrderBps ?? null,
        backstop_factor_bps: marketObj.riskFactors.backstopBps ?? null,
        high_risk_factor_bps: marketObj.riskFactors.highRiskBps ?? null,
        upnl_factor_bps:
          marketObj.riskFactors.upnlBps !== undefined
            ? marketObj.riskFactors.upnlBps
            : null,
        base_lots_decimals: marketObj.baseLotsDecimals,
        open_interest_cap_base_lots: parsedOiCap.cap,
        open_interest_cap_status: parsedOiCap.status,
        leverage_tiers: mappedLeverageTiers,
        taker_fee_rate: marketObj.takerFee,
        maker_fee_rate: marketObj.makerFee,
      },
      data_freshness: {
        fetched_at_utc: new Date(oldestFetchedMs).toISOString(),
        age_seconds: ageSeconds,
        freshness_status: anyStale ? "stale" : "live",
        from_cache: obRes.fromCache && mpRes.fromCache,
        upstream_warning: warnings.length > 0 ? warnings.join(" | ") : null,
        endpoints_queried: [
          "/v1/view/exchange/markets",
          obPath,
          mpPath,
          frPath,
        ],
        slot_skew: slotSkewDiag.slot_skew,
        mixed_feed_freshness: slotSkewDiag.mixed_feed_freshness,
        slot_skew_warning: slotSkewDiag.slot_skew_warning,
      },
    };
  }
}
