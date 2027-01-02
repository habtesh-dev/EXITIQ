import https from "node:https";
import { gunzipSync, inflateSync } from "node:zlib";
import {
  SecurityGuardrailError,
  redactSecrets,
} from "../providers/jupiter.js";
import {
  PERPS_ASSESSMENT_SCHEMA_VERSION,
  PERPS_MARKET_CALENDAR_DISCLOSURE,
  PHOENIX_PERPS_BASE_URL,
  SLOT_SKEW_WARNING_THRESHOLD,
  PhoenixFillsResponseSchema,
  PhoenixFundingRatesResponseSchema,
  PhoenixLatestMarketStatsResponseSchema,
  PhoenixMarkPriceResponseSchema,
  PhoenixMarketSymbolSchema,
  PhoenixMarketsResponseSchema,
  PhoenixNextMarketCalendarTransitionResponseSchema,
  PhoenixOrderbookResponseSchema,
  computeAggregateDepthUsd,
  computeSlotSkewDiagnostics,
  computeTopOfBookMetrics,
  normalizeOrderbookLevelsWithDiagnostics,
  parseJsSafeUint64TimestampMs,
  parseOpenInterestCapBaseLots,
  parseStrictIso8601TimestampMs,
  safeRoundFinite,
  type OrderbookSanitizationSummary,
  type PerpsFreshnessStatus,
  type PerpsFundingSummary,
  type PerpsLeverageTier,
  type PerpsMarketCalendarSummary,
  type PerpsMarketListItem,
  type PerpsMarketSnapshot,
  type PerpsMarketStatsSummary,
  type PerpsRecentFillsSummary,
  type PhoenixFillsResponse,
  type PhoenixFundingRatesResponse,
  type PhoenixLatestMarketStatsResponse,
  type PhoenixMarkPriceResponse,
  type PhoenixMarket,
  type PhoenixOrderbookResponse,
} from "./phoenix.schema.js";
import {
  MAX_FILLS_SUMMARY_BYTES,
  RECENT_FILLS_SAMPLE_LIMIT,
  buildUnavailableRecentFillsSummary,
  enforceRecentFillsSummaryByteBudget,
  summarizeRecentPhoenixFills,
} from "./fills-analyzer.js";

export { SLOT_SKEW_WARNING_THRESHOLD };

export const ALLOWED_PHOENIX_HOSTNAMES = new Set<string>([
  "perp-api.phoenix.trade",
]);

const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB hard ceiling
const MARKETS_FRESH_TTL_MS = 60_000;
const CALENDAR_FRESH_TTL_MS = 60_000;
const FUNDING_FRESH_TTL_MS = 30_000;
const STATS_FRESH_TTL_MS = 15_000;
const FILLS_FRESH_TTL_MS = 15_000;
const BOOK_FRESH_TTL_MS = 5_000;
const DEFAULT_MAX_SYMBOL_CACHE_ENTRIES = 128;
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

interface AllowedPhoenixRoute {
  readonly pattern: RegExp;
  readonly requiredQuery: string | null;
}

const ALLOWED_PHOENIX_ROUTES: readonly AllowedPhoenixRoute[] = [
  { pattern: /^\/v1\/view\/exchange\/markets$/, requiredQuery: null },
  {
    pattern: /^\/v1\/view\/orderbook\/[A-Za-z0-9_-]{1,24}$/,
    requiredQuery: null,
  },
  {
    pattern: /^\/v1\/market\/[A-Za-z0-9_-]{1,24}\/mark-price$/,
    requiredQuery: null,
  },
  {
    pattern: /^\/v1\/funding\/[A-Za-z0-9_-]{1,24}\/rates$/,
    requiredQuery: null,
  },
  {
    pattern: /^\/v1\/market\/[A-Za-z0-9_-]{1,24}\/stats\/latest$/,
    requiredQuery: null,
  },
  {
    pattern: /^\/v1\/trades\/[A-Za-z0-9_-]{1,24}\/fills$/,
    requiredQuery: `?limit=${RECENT_FILLS_SAMPLE_LIMIT}`,
  },
  {
    pattern:
      /^\/v1\/market\/[A-Za-z0-9_-]{1,24}\/next-market-calendar-transition$/,
    requiredQuery: null,
  },
];

const FORBIDDEN_SEGMENT_PATTERN =
  /\/(execute|trade|ix|order|orders|cancel|withdraw|deposit|sign|wallet|account|auth|users|traders)(\/|$)/i;

const RAW_FORBIDDEN_CHARS_PATTERN = /[\u0000-\u0020\u007f\\#@%:]/;
const RAW_DOT_SEGMENT_PATTERN = /(^|\/)\.\.?(\/|$|\?)/;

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
 * Enforces that every Phoenix request is strictly HTTPS GET to one of the seven
 * allowlisted read-only public endpoints on `perp-api.phoenix.trade`, with
 * pre-parse smuggling rejection, segment-boundary forbidden-route checks,
 * strict per-route query allowlisting (`?limit=200` on `/fills` only; `null` on
 * all other routes including `/next-market-calendar-transition`), and
 * post-parse exact round-trip verification.
 */
export function assertReadOnlyPhoenixEndpoint(path: string): URL {
  if (typeof path !== "string" || path.length === 0) {
    throw new SecurityGuardrailError(
      "Phoenix endpoint path must be a non-empty string",
    );
  }

  // Pre-parse raw input rejections
  if (!path.startsWith("/") || path.startsWith("//")) {
    throw new SecurityGuardrailError(
      `Phoenix endpoint path "${path}" must start with a single leading slash`,
    );
  }
  if (
    RAW_FORBIDDEN_CHARS_PATTERN.test(path) ||
    /\s/.test(path) ||
    path.includes("//") ||
    RAW_DOT_SEGMENT_PATTERN.test(path)
  ) {
    throw new SecurityGuardrailError(
      `Forbidden or non-canonical Phoenix endpoint path "${path}" in read-only mode`,
    );
  }

  const firstQueryIdx = path.indexOf("?");
  if (firstQueryIdx !== -1 && path.indexOf("?", firstQueryIdx + 1) !== -1) {
    throw new SecurityGuardrailError(
      `Malformed query string in Phoenix endpoint path "${path}"`,
    );
  }

  const rawPathname =
    firstQueryIdx === -1 ? path : path.slice(0, firstQueryIdx);
  const rawSearch = firstQueryIdx === -1 ? "" : path.slice(firstQueryIdx);

  if (FORBIDDEN_SEGMENT_PATTERN.test(rawPathname)) {
    throw new SecurityGuardrailError(
      `Forbidden Phoenix endpoint segment in path "${path}" in read-only mode`,
    );
  }

  const matchedRoute = ALLOWED_PHOENIX_ROUTES.find((route) =>
    route.pattern.test(rawPathname),
  );
  if (!matchedRoute) {
    throw new SecurityGuardrailError(
      `Phoenix path "${path}" is not in the read-only endpoint allowlist`,
    );
  }

  if (matchedRoute.requiredQuery === null) {
    if (rawSearch !== "") {
      throw new SecurityGuardrailError(
        `Query parameters are forbidden for Phoenix endpoint "${rawPathname}"`,
      );
    }
  } else if (rawSearch !== matchedRoute.requiredQuery) {
    throw new SecurityGuardrailError(
      `Phoenix endpoint "${rawPathname}" requires exact query "${matchedRoute.requiredQuery}"`,
    );
  }

  let url: URL;
  try {
    url = new URL(path, PHOENIX_PERPS_BASE_URL);
  } catch {
    throw new SecurityGuardrailError(
      `Invalid Phoenix endpoint URL constructed from "${path}"`,
    );
  }

  if (
    url.origin !== PHOENIX_PERPS_BASE_URL ||
    url.protocol !== "https:" ||
    !ALLOWED_PHOENIX_HOSTNAMES.has(url.hostname.toLowerCase()) ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== "" ||
    url.hash !== ""
  ) {
    throw new SecurityGuardrailError(
      `Phoenix URL "${url.href}" violated read-only origin/host guardrails`,
    );
  }

  const roundTripPath = `${url.pathname}${url.search}`;
  if (roundTripPath !== path) {
    throw new SecurityGuardrailError(
      `Phoenix endpoint path "${path}" failed canonical round-trip check`,
    );
  }

  const searchEntries = [...url.searchParams.entries()];
  if (matchedRoute.requiredQuery === null) {
    if (url.search !== "" || searchEntries.length !== 0) {
      throw new SecurityGuardrailError(
        `Unexpected query parameters on Phoenix endpoint "${url.pathname}"`,
      );
    }
  } else {
    if (
      url.search !== matchedRoute.requiredQuery ||
      searchEntries.length !== 1 ||
      searchEntries[0]?.[0] !== "limit" ||
      searchEntries[0]?.[1] !== String(RECENT_FILLS_SAMPLE_LIMIT)
    ) {
      throw new SecurityGuardrailError(
        `Phoenix endpoint "${url.pathname}" query failed strict allowlist verification`,
      );
    }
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
  seq?: number;
  sourceTimestampMs?: number | null;
}

interface InFlightFetch<T> {
  startedAtMs: number;
  seq: number;
  promise: Promise<{
    value: T;
    fetchedAtMs: number;
    fromCache: boolean;
    stale: boolean;
    warning: string | null;
  }>;
}

export interface PhoenixPerpsClientOptions {
  transport?: PhoenixTransport;
  nowMs?: () => number;
  timeoutMs?: number;
  marketsTtlMs?: number;
  bookTtlMs?: number;
  fundingTtlMs?: number;
  statsTtlMs?: number;
  fillsTtlMs?: number;
  calendarTtlMs?: number;
  maxSymbolCacheEntries?: number;
  maxRetries?: number;
}

export function createDefaultIPv4Transport(
  requestImpl: typeof https.request = https.request,
): PhoenixTransport {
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

      try {
        if (
          !(url instanceof URL) ||
          url.protocol !== "https:" ||
          url.username !== "" ||
          url.password !== "" ||
          url.port !== "" ||
          url.hash !== "" ||
          url.origin !== PHOENIX_PERPS_BASE_URL ||
          !ALLOWED_PHOENIX_HOSTNAMES.has(url.hostname.toLowerCase())
        ) {
          doneReject(
            new SecurityGuardrailError(
              `Phoenix transport rejected non-allowlisted URL "${String(url)}"`,
            ),
          );
          return;
        }
        const requestPath = `${url.pathname}${url.search}`;
        const validated = assertReadOnlyPhoenixEndpoint(requestPath);
        if (
          validated.href !== url.href ||
          url.origin !== validated.origin ||
          url.hostname.toLowerCase() !== validated.hostname.toLowerCase()
        ) {
          doneReject(
            new SecurityGuardrailError(
              `Phoenix transport rejected non-canonical URL "${url.href}"`,
            ),
          );
          return;
        }
      } catch (guardErr) {
        doneReject(
          guardErr instanceof Error ? guardErr : new Error(String(guardErr)),
        );
        return;
      }

      const requestPath = `${url.pathname}${url.search}`;

      const req = requestImpl(
        {
          hostname: url.hostname,
          port: 443,
          path: requestPath,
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
                  requestPath,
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
                  requestPath,
                ),
              );
            }
          });

          res.on("error", (err) => {
            doneReject(
              new PhoenixUpstreamError(
                `Phoenix response stream error: ${err.message}`,
                502,
                requestPath,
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
            requestPath,
          ),
        );
      });

      req.on("error", (err) => {
        doneReject(
          new PhoenixUpstreamError(
            `Phoenix network error: ${err.message}`,
            502,
            requestPath,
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
    has_market_calendar:
      typeof m.metadata?.calendar?.id === "string" &&
      m.metadata.calendar.id.trim().length > 0,
    market_pubkey: m.marketPubkey ?? null,
    slot: m.statsSnapshot?.slot ?? null,
  };
}

export type MarketCalendarQueryDecision =
  | {
      shouldQuery: true;
      reason: "configured_calendar" | "non_crypto_asset_class";
    }
  | {
      shouldQuery: false;
      reason: "crypto_without_calendar" | "missing_metadata_no_calendar";
    };

/**
 * Determines whether EXITIQ should query `GET /v1/market/{symbol}/next-market-calendar-transition`
 * using raw Phoenix market metadata (`metadata.calendar` and raw `metadata.assetClass`).
 *
 * - Queries when `metadata.calendar.id` is configured OR raw `metadata.assetClass`
 *   is explicitly non-crypto (`equities`, `commodities`, or `other`).
 * - Skips (0 requests) when `metadata.calendar.id` is absent AND raw `assetClass`
 *   is `"crypto"`, `null`, or missing — and NEVER infers market-session state
 *   (`open` / `24/7` / `afterHours`) when metadata is missing.
 */
export function getMarketCalendarQueryDecision(
  market: Pick<PhoenixMarket, "metadata">,
): MarketCalendarQueryDecision {
  const hasConfiguredCalendar =
    typeof market.metadata?.calendar?.id === "string" &&
    market.metadata.calendar.id.trim().length > 0;
  if (hasConfiguredCalendar) {
    return { shouldQuery: true, reason: "configured_calendar" };
  }
  const rawAssetClass =
    typeof market.metadata?.assetClass === "string"
      ? market.metadata.assetClass.trim().toLowerCase()
      : null;
  if (rawAssetClass === "crypto") {
    return { shouldQuery: false, reason: "crypto_without_calendar" };
  }
  if (
    rawAssetClass === "equities" ||
    rawAssetClass === "commodities" ||
    rawAssetClass === "other"
  ) {
    return { shouldQuery: true, reason: "non_crypto_asset_class" };
  }
  return { shouldQuery: false, reason: "missing_metadata_no_calendar" };
}

/**
 * Exact canonical symbol matcher for Phoenix REST stats and fill payloads.
 * Permits ONLY exact match (`"SOL"`) or the documented OpenAPI `"-PERP"` alias
 * (`"SOL-PERP"`), never permissive substring matching or broad suffix stripping.
 */
export function matchesCanonicalPhoenixSymbol(
  upstreamSymbol: string,
  canonicalSymbol: string,
): boolean {
  const normalizedUpstream = upstreamSymbol.trim().toUpperCase();
  const normalizedCanonical = canonicalSymbol.trim().toUpperCase();
  if (normalizedUpstream.length === 0 || normalizedCanonical.length === 0) {
    return false;
  }
  return (
    normalizedUpstream === normalizedCanonical ||
    normalizedUpstream === `${normalizedCanonical}-PERP`
  );
}

function cloneRecentFillsSummary(
  summary: PerpsRecentFillsSummary,
  overrides?: {
    fromCache?: boolean;
    freshnessStatus?: PerpsFreshnessStatus;
    warning?: string | null;
  },
): PerpsRecentFillsSummary {
  const cloned: PerpsRecentFillsSummary = {
    ...summary,
    from_cache: overrides?.fromCache ?? summary.from_cache,
    freshness_status: overrides?.freshnessStatus ?? summary.freshness_status,
    warning: overrides?.warning !== undefined ? overrides.warning : summary.warning,
    top_recent_sweeps: summary.top_recent_sweeps.map((s) => ({ ...s })),
  };
  return enforceRecentFillsSummaryByteBudget(cloned);
}

function buildUnavailableMarketStatsSummary(
  warning: string,
): PerpsMarketStatsSummary {
  return {
    available: false,
    status: "unavailable",
    freshness_status: "unavailable",
    from_cache: false,
    fetched_at_utc: null,
    stats_timestamp_ms: null,
    stats_timestamp_utc: null,
    upstream_symbol: null,
    mark_price: null,
    oracle_price: null,
    prev_day_mark_price: null,
    open_interest_base: null,
    open_interest_usd: null,
    day_volume_base: null,
    day_volume_usd: null,
    current_funding_rate: null,
    eight_hour_funding_rate: null,
    annualized_funding_rate: null,
    circulating_supply: null,
    market_cap: null,
    warning,
  };
}

function buildNotQueriedMarketCalendarSummary(): PerpsMarketCalendarSummary {
  return {
    available: false,
    status: "not_queried",
    freshness_status: "unavailable",
    from_cache: false,
    fetched_at_utc: null,
    market_calendar_id: null,
    loaded_at_utc: null,
    current_state: null,
    next_market_state: null,
    utc_next_transition: null,
    disclosure: PERPS_MARKET_CALENDAR_DISCLOSURE,
    warning: null,
  };
}

function buildNotFoundMarketCalendarSummary(
  fetchedAtUtc: string,
  fromCache = false,
): PerpsMarketCalendarSummary {
  return {
    available: false,
    status: "not_found",
    freshness_status: "unavailable",
    from_cache: fromCache,
    fetched_at_utc: fetchedAtUtc,
    market_calendar_id: null,
    loaded_at_utc: null,
    current_state: null,
    next_market_state: null,
    utc_next_transition: null,
    disclosure: PERPS_MARKET_CALENDAR_DISCLOSURE,
    warning:
      "Market calendar transition endpoint returned HTTP 404 (not found); session state is unavailable and not inferred.",
  };
}

function buildUnavailableMarketCalendarSummary(
  warning: string,
): PerpsMarketCalendarSummary {
  return {
    available: false,
    status: "unavailable",
    freshness_status: "unavailable",
    from_cache: false,
    fetched_at_utc: null,
    market_calendar_id: null,
    loaded_at_utc: null,
    current_state: null,
    next_market_state: null,
    utc_next_transition: null,
    disclosure: PERPS_MARKET_CALENDAR_DISCLOSURE,
    warning,
  };
}

function cloneMarketCalendarSummary(
  summary: PerpsMarketCalendarSummary,
  overrides?: {
    fromCache?: boolean;
    freshnessStatus?: PerpsFreshnessStatus;
    warning?: string | null;
  },
): PerpsMarketCalendarSummary {
  return {
    available: summary.available,
    status: summary.status,
    freshness_status: overrides?.freshnessStatus ?? summary.freshness_status,
    from_cache: overrides?.fromCache ?? summary.from_cache,
    fetched_at_utc: summary.fetched_at_utc,
    market_calendar_id: summary.market_calendar_id,
    loaded_at_utc: summary.loaded_at_utc,
    current_state: summary.current_state,
    next_market_state: summary.next_market_state,
    utc_next_transition: summary.utc_next_transition,
    disclosure: summary.disclosure,
    warning:
      overrides?.warning !== undefined ? overrides.warning : summary.warning,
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
  private readonly statsTtlMs: number;
  private readonly fillsTtlMs: number;
  private readonly calendarTtlMs: number;
  private readonly maxSymbolCacheEntries: number;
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
  private readonly statsCache = new Map<
    string,
    CacheEntry<PhoenixLatestMarketStatsResponse>
  >();
  /** Compact summary-only cache (never retains raw `FillRecord[]` or raw REST payloads). */
  private readonly fillsCache = new Map<
    string,
    CacheEntry<PerpsRecentFillsSummary>
  >();
  /** Sanitized summary-only 60s calendar cache (never retains `calendarUri` or raw upstream payloads). */
  private readonly calendarCache = new Map<
    string,
    CacheEntry<PerpsMarketCalendarSummary>
  >();
  private readonly statsInFlight = new Map<
    string,
    InFlightFetch<PhoenixLatestMarketStatsResponse>
  >();
  private readonly fillsInFlight = new Map<
    string,
    InFlightFetch<PerpsRecentFillsSummary>
  >();
  private readonly calendarInFlight = new Map<
    string,
    InFlightFetch<PerpsMarketCalendarSummary>
  >();
  private nextCacheWriteSeq = 0;

  constructor(options: PhoenixPerpsClientOptions = {}) {
    this.transport = options.transport ?? createDefaultIPv4Transport();
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.marketsTtlMs = options.marketsTtlMs ?? MARKETS_FRESH_TTL_MS;
    this.bookTtlMs = options.bookTtlMs ?? BOOK_FRESH_TTL_MS;
    this.fundingTtlMs = options.fundingTtlMs ?? FUNDING_FRESH_TTL_MS;
    this.statsTtlMs = options.statsTtlMs ?? STATS_FRESH_TTL_MS;
    this.fillsTtlMs = options.fillsTtlMs ?? FILLS_FRESH_TTL_MS;
    this.calendarTtlMs = options.calendarTtlMs ?? CALENDAR_FRESH_TTL_MS;
    this.maxSymbolCacheEntries = Math.max(
      1,
      Math.floor(
        options.maxSymbolCacheEntries ?? DEFAULT_MAX_SYMBOL_CACHE_ENTRIES,
      ),
    );
    this.maxRetries = options.maxRetries ?? MAX_RETRIES;
  }

  private setBoundedSymbolCache<T>(
    cache: Map<string, CacheEntry<T>>,
    canonicalSymbol: string,
    entry: CacheEntry<T>,
  ): void {
    const safeKey = PhoenixMarketSymbolSchema.parse(canonicalSymbol);
    if (!cache.has(safeKey) && cache.size >= this.maxSymbolCacheEntries) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) {
        cache.delete(oldestKey);
      }
    }
    cache.set(safeKey, entry);
  }

  /**
   * Read-only cache diagnostics for auditing canonical-symbol key isolation,
   * bounded cache cardinality, and zero raw fill-array retention.
   */
  public getCacheDiagnostics(): {
    statsKeys: string[];
    fillsKeys: string[];
    calendarKeys: string[];
    statsSize: number;
    fillsSize: number;
    calendarSize: number;
    maxSymbolCacheEntries: number;
    fillsCacheContainsRawArrays: boolean;
    fillsCacheMaxSerializedBytes: number;
    calendarCacheContainsCalendarUri: boolean;
    statsInFlightCount: number;
    fillsInFlightCount: number;
    calendarInFlightCount: number;
  } {
    let fillsCacheContainsRawArrays = false;
    let fillsCacheMaxSerializedBytes = 0;
    for (const entry of this.fillsCache.values()) {
      const val = entry.value as unknown as Record<string, unknown>;
      if (
        "data" in val ||
        "fills" in val ||
        "raw_fills" in val ||
        "rawFills" in val
      ) {
        fillsCacheContainsRawArrays = true;
      }
      const bytes = Buffer.byteLength(JSON.stringify(entry.value), "utf-8");
      if (bytes > fillsCacheMaxSerializedBytes) {
        fillsCacheMaxSerializedBytes = bytes;
      }
    }
    let calendarCacheContainsCalendarUri = false;
    for (const entry of this.calendarCache.values()) {
      const val = entry.value as unknown as Record<string, unknown>;
      if ("calendarUri" in val || "calendar_uri" in val || "rawJson" in val) {
        calendarCacheContainsCalendarUri = true;
      }
    }
    return {
      statsKeys: [...this.statsCache.keys()],
      fillsKeys: [...this.fillsCache.keys()],
      calendarKeys: [...this.calendarCache.keys()],
      statsSize: this.statsCache.size,
      fillsSize: this.fillsCache.size,
      calendarSize: this.calendarCache.size,
      maxSymbolCacheEntries: this.maxSymbolCacheEntries,
      fillsCacheContainsRawArrays,
      fillsCacheMaxSerializedBytes,
      calendarCacheContainsCalendarUri,
      statsInFlightCount: this.statsInFlight.size,
      fillsInFlightCount: this.fillsInFlight.size,
      calendarInFlightCount: this.calendarInFlight.size,
    };
  }

  private async fetchMarketCalendarWithRaceSafeCache(
    canonicalSymbol: string,
    calendarPath: string,
  ): Promise<PerpsMarketCalendarSummary> {
    const safeKey = PhoenixMarketSymbolSchema.parse(canonicalSymbol);
    const now = this.nowMs();
    const cached = this.calendarCache.get(safeKey);
    if (cached && now - cached.fetchedAtMs <= this.calendarTtlMs) {
      return cloneMarketCalendarSummary(cached.value, {
        fromCache: true,
        freshnessStatus:
          cached.value.available && cached.value.status === "available"
            ? "live"
            : "unavailable",
      });
    }

    const existingInFlight = this.calendarInFlight.get(safeKey);
    if (
      existingInFlight &&
      now - existingInFlight.startedAtMs <= this.calendarTtlMs
    ) {
      const shared = await existingInFlight.promise;
      return cloneMarketCalendarSummary(shared.value, {
        fromCache: shared.fromCache,
        freshnessStatus: shared.stale
          ? "stale"
          : shared.value.available && shared.value.status === "available"
            ? "live"
            : "unavailable",
        warning: shared.warning ?? shared.value.warning,
      });
    }

    const seq = ++this.nextCacheWriteSeq;
    const fetchPromise = (async () => {
      try {
        const rawValidated = await this.fetchJsonValidated(
          calendarPath,
          (raw) => raw,
        );
        const fetchedAtMs = this.nowMs();
        const parsed =
          PhoenixNextMarketCalendarTransitionResponseSchema.parse(rawValidated);
        if (!matchesCanonicalPhoenixSymbol(parsed.market, canonicalSymbol)) {
          throw new PhoenixUpstreamError(
            `Phoenix market calendar symbol mismatch: expected "${canonicalSymbol}" (or "${canonicalSymbol}-PERP"), received "${parsed.market}"`,
            502,
            calendarPath,
          );
        }
        const loadedAtMs = parseStrictIso8601TimestampMs(parsed.loadedAt);
        if (loadedAtMs === null) {
          throw new PhoenixUpstreamError(
            "Phoenix market calendar loadedAt timestamp is invalid",
            502,
            calendarPath,
          );
        }
        if (
          parsed.utcNextTransition !== undefined &&
          parsed.utcNextTransition !== null &&
          parseStrictIso8601TimestampMs(parsed.utcNextTransition) === null
        ) {
          throw new PhoenixUpstreamError(
            "Phoenix market calendar utcNextTransition timestamp is invalid",
            502,
            calendarPath,
          );
        }

        // Construct strictly sanitized summary — NEVER fetch, store, or expose `calendarUri`
        const summary: PerpsMarketCalendarSummary = {
          available: true,
          status: "available",
          freshness_status: "live",
          from_cache: false,
          fetched_at_utc: new Date(fetchedAtMs).toISOString(),
          market_calendar_id: parsed.marketCalendarId,
          loaded_at_utc: parsed.loadedAt,
          current_state: parsed.currentState,
          next_market_state: parsed.nextMarketState ?? null,
          utc_next_transition: parsed.utcNextTransition ?? null,
          disclosure: PERPS_MARKET_CALENDAR_DISCLOSURE,
          warning: null,
        };

        const latestCached = this.calendarCache.get(safeKey);
        const supersededByNewerSeq =
          latestCached?.seq !== undefined && latestCached.seq > seq;
        const supersededByNewerSourceTs =
          latestCached !== undefined &&
          latestCached.sourceTimestampMs !== null &&
          latestCached.sourceTimestampMs !== undefined &&
          latestCached.sourceTimestampMs > loadedAtMs;

        if (latestCached && (supersededByNewerSeq || supersededByNewerSourceTs)) {
          const isExpired =
            fetchedAtMs - latestCached.fetchedAtMs > this.calendarTtlMs;
          const isLatestAvailable =
            latestCached.value.available &&
            latestCached.value.status === "available";
          const staleWarning =
            isExpired && isLatestAvailable
              ? supersededByNewerSourceTs
                ? "Serving cached Phoenix market calendar data (stale): upstream returned an older loadedAt timestamp than the cached snapshot"
                : "Serving cached Phoenix market calendar data (stale): cached snapshot TTL expired during concurrent refresh"
              : latestCached.value.warning;
          return {
            value: latestCached.value,
            fetchedAtMs: latestCached.fetchedAtMs,
            fromCache: true,
            stale: isExpired && isLatestAvailable,
            warning: staleWarning,
          };
        }

        this.setBoundedSymbolCache(this.calendarCache, safeKey, {
          value: summary,
          fetchedAtMs,
          seq,
          sourceTimestampMs: loadedAtMs,
        });
        return {
          value: summary,
          fetchedAtMs,
          fromCache: false,
          stale: false,
          warning: null,
        };
      } catch (err) {
        if (err instanceof SecurityGuardrailError) {
          // M5A-01: C-1 guardrail failure (e.g. blocked 3xx redirect) must fail closed
          // to unavailable without retrying, without serving stale cached calendar data,
          // without exposing sensitive URL/redirect material, and without breaking core
          // order-book snapshots or assessments.
          const isRedirectBlock = /Redirects are disabled/i.test(err.message);
          const safeReason = isRedirectBlock
            ? "upstream redirect blocked by read-only transport guardrail"
            : "blocked by read-only transport guardrail";
          const unavailableSummary = buildUnavailableMarketCalendarSummary(
            `Market calendar feed unavailable: ${safeReason}`,
          );
          return {
            value: unavailableSummary,
            fetchedAtMs: this.nowMs(),
            fromCache: false,
            stale: false,
            warning: unavailableSummary.warning,
          };
        }
        if (err instanceof PhoenixUpstreamError && err.statusCode === 404) {
          const fetchedAtMs = this.nowMs();
          const latestCached = this.calendarCache.get(safeKey);
          const supersededByNewerSeq =
            latestCached?.seq !== undefined && latestCached.seq > seq;
          if (latestCached && supersededByNewerSeq) {
            // M5A-02: Superseded stale 404 must not override or displace a newer cached entry;
            // return the newer cached entry with consistent TTL-derived freshness.
            const isExpired =
              fetchedAtMs - latestCached.fetchedAtMs > this.calendarTtlMs;
            const isLatestAvailable =
              latestCached.value.available &&
              latestCached.value.status === "available";
            const staleWarning =
              isExpired && isLatestAvailable
                ? "Serving cached Phoenix market calendar data (stale): cached snapshot TTL expired during concurrent refresh"
                : latestCached.value.warning;
            return {
              value: latestCached.value,
              fetchedAtMs: latestCached.fetchedAtMs,
              fromCache: true,
              stale: isExpired && isLatestAvailable,
              warning: staleWarning,
            };
          }

          const notFoundSummary = buildNotFoundMarketCalendarSummary(
            new Date(fetchedAtMs).toISOString(),
            false,
          );
          this.setBoundedSymbolCache(this.calendarCache, safeKey, {
            value: notFoundSummary,
            fetchedAtMs,
            seq,
            sourceTimestampMs: null,
          });
          return {
            value: notFoundSummary,
            fetchedAtMs,
            fromCache: false,
            stale: false,
            warning: notFoundSummary.warning,
          };
        }

        const warmCached = this.calendarCache.get(safeKey);
        if (
          warmCached &&
          warmCached.value.available &&
          warmCached.value.status === "available"
        ) {
          const reason =
            err instanceof Error ? err.message : "Phoenix upstream unreachable";
          return {
            value: warmCached.value,
            fetchedAtMs: warmCached.fetchedAtMs,
            fromCache: true,
            stale: true,
            warning: `Serving cached Phoenix market calendar data (stale): ${redactSecrets(reason)}`,
          };
        }

        const reason =
          err instanceof Error ? err.message : String(err);
        const unavailableSummary = buildUnavailableMarketCalendarSummary(
          `Market calendar feed unavailable: ${redactSecrets(reason)}`,
        );
        return {
          value: unavailableSummary,
          fetchedAtMs: this.nowMs(),
          fromCache: false,
          stale: false,
          warning: unavailableSummary.warning,
        };
      }
    })();

    const inFlightEntry: InFlightFetch<PerpsMarketCalendarSummary> = {
      startedAtMs: now,
      seq,
      promise: fetchPromise,
    };
    this.calendarInFlight.set(safeKey, inFlightEntry);

    try {
      const res = await fetchPromise;
      return cloneMarketCalendarSummary(res.value, {
        fromCache: res.fromCache,
        freshnessStatus: res.stale
          ? "stale"
          : res.value.available && res.value.status === "available"
            ? "live"
            : "unavailable",
        warning: res.warning ?? res.value.warning,
      });
    } finally {
      if (this.calendarInFlight.get(safeKey) === inFlightEntry) {
        this.calendarInFlight.delete(safeKey);
      }
    }
  }

  private async fetchOptionalWithRaceSafeCache<T>(params: {
    cache: Map<string, CacheEntry<T>>;
    inFlightMap: Map<string, InFlightFetch<T>>;
    canonicalSymbol: string;
    ttlMs: number;
    path: string;
    parse: (raw: unknown, fetchedAtMs: number) => {
      value: T;
      sourceTimestampMs: number | null;
    };
  }): Promise<{
    value: T;
    fetchedAtMs: number;
    fromCache: boolean;
    stale: boolean;
    warning: string | null;
  }> {
    const safeKey = PhoenixMarketSymbolSchema.parse(params.canonicalSymbol);
    const now = this.nowMs();
    const cached = params.cache.get(safeKey);
    if (cached && now - cached.fetchedAtMs <= params.ttlMs) {
      return {
        value: cached.value,
        fetchedAtMs: cached.fetchedAtMs,
        fromCache: true,
        stale: false,
        warning: null,
      };
    }

    // Deduplicate concurrent refreshes started within the active TTL window
    const existingInFlight = params.inFlightMap.get(safeKey);
    if (existingInFlight && now - existingInFlight.startedAtMs <= params.ttlMs) {
      return existingInFlight.promise;
    }

    const seq = ++this.nextCacheWriteSeq;
    const fetchPromise = (async () => {
      try {
        const rawValidated = await this.fetchJsonValidated(
          params.path,
          (raw) => raw,
        );
        const fetchedAtMs = this.nowMs();
        const { value, sourceTimestampMs } = params.parse(
          rawValidated,
          fetchedAtMs,
        );

        // Monotonic generation & source-timestamp guard prevents out-of-order stale overwrites
        const latestCached = params.cache.get(safeKey);
        const supersededByNewerSeq =
          latestCached?.seq !== undefined && latestCached.seq > seq;
        const supersededByNewerSourceTs =
          latestCached !== undefined &&
          latestCached.sourceTimestampMs !== null &&
          latestCached.sourceTimestampMs !== undefined &&
          sourceTimestampMs !== null &&
          latestCached.sourceTimestampMs > sourceTimestampMs;

        if (latestCached && (supersededByNewerSeq || supersededByNewerSourceTs)) {
          // ACC-02: Compute staleness strictly from latestCached.fetchedAtMs vs TTL.
          // Never report freshness_status "live" when returning an expired cached entry.
          const isExpired =
            fetchedAtMs - latestCached.fetchedAtMs > params.ttlMs;
          const staleWarning = isExpired
            ? supersededByNewerSourceTs
              ? "Serving cached Phoenix data (stale): upstream returned an older timestamp than the cached snapshot"
              : "Serving cached Phoenix data (stale): cached snapshot TTL expired during concurrent refresh"
            : null;
          return {
            value: latestCached.value,
            fetchedAtMs: latestCached.fetchedAtMs,
            fromCache: true,
            stale: isExpired,
            warning: staleWarning,
          };
        }

        this.setBoundedSymbolCache(params.cache, safeKey, {
          value,
          fetchedAtMs,
          seq,
          sourceTimestampMs,
        });
        return {
          value,
          fetchedAtMs,
          fromCache: false,
          stale: false,
          warning: null,
        };
      } catch (err) {
        const warmCached = params.cache.get(safeKey);
        if (warmCached) {
          const reason =
            err instanceof Error ? err.message : "Phoenix upstream unreachable";
          return {
            value: warmCached.value,
            fetchedAtMs: warmCached.fetchedAtMs,
            fromCache: true,
            stale: true,
            warning: `Serving cached Phoenix data (stale): ${redactSecrets(reason)}`,
          };
        }
        throw err;
      }
    })();

    const inFlightEntry: InFlightFetch<T> = {
      startedAtMs: now,
      seq,
      promise: fetchPromise,
    };
    params.inFlightMap.set(safeKey, inFlightEntry);

    try {
      return await fetchPromise;
    } finally {
      if (params.inFlightMap.get(safeKey) === inFlightEntry) {
        params.inFlightMap.delete(safeKey);
      }
    }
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
    const statsPath = `/v1/market/${canonicalSymbol}/stats/latest`;
    const fillsPath = `/v1/trades/${canonicalSymbol}/fills?limit=${RECENT_FILLS_SAMPLE_LIMIT}`;
    const calendarPath = `/v1/market/${canonicalSymbol}/next-market-calendar-transition`;
    const calendarQueryDecision = getMarketCalendarQueryDecision(marketObj);

    // 2. Fetch per-symbol upstream resources concurrently via Promise.all.
    // Funding, market stats, recent fills, and market calendar are strictly non-fatal.
    const orderbookPromise = this.fetchWithCache({
      cached: this.orderbookCache.get(canonicalSymbol),
      setCached: (entry) =>
        this.setBoundedSymbolCache(this.orderbookCache, canonicalSymbol, entry),
      ttlMs: this.bookTtlMs,
      path: obPath,
      parse: (raw) => PhoenixOrderbookResponseSchema.parse(raw),
    });

    const markPricePromise = this.fetchWithCache({
      cached: this.markPriceCache.get(canonicalSymbol),
      setCached: (entry) =>
        this.setBoundedSymbolCache(this.markPriceCache, canonicalSymbol, entry),
      ttlMs: this.bookTtlMs,
      path: mpPath,
      parse: (raw) => PhoenixMarkPriceResponseSchema.parse(raw),
    });

    const fundingPromise: Promise<PerpsFundingSummary> = (async () => {
      try {
        const frRes = await this.fetchWithCache({
          cached: this.fundingCache.get(canonicalSymbol),
          setCached: (entry) =>
            this.setBoundedSymbolCache(
              this.fundingCache,
              canonicalSymbol,
              entry,
            ),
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

    const statsPromise: Promise<
      | {
          ok: true;
          value: PhoenixLatestMarketStatsResponse;
          fetchedAtMs: number;
          fromCache: boolean;
          stale: boolean;
          warning: string | null;
        }
      | { ok: false; warning: string }
    > = (async () => {
      try {
        const statsRes = await this.fetchOptionalWithRaceSafeCache({
          cache: this.statsCache,
          inFlightMap: this.statsInFlight,
          canonicalSymbol,
          ttlMs: this.statsTtlMs,
          path: statsPath,
          parse: (raw) => {
            const parsed = PhoenixLatestMarketStatsResponseSchema.parse(raw);
            if (!matchesCanonicalPhoenixSymbol(parsed.symbol, canonicalSymbol)) {
              throw new PhoenixUpstreamError(
                `Phoenix stats symbol mismatch: expected "${canonicalSymbol}" (or "${canonicalSymbol}-PERP"), received "${parsed.symbol}"`,
                502,
                statsPath,
              );
            }
            const parsedTs = parseJsSafeUint64TimestampMs(parsed.timestamp_ms);
            if (parsedTs === null) {
              throw new PhoenixUpstreamError(
                `Phoenix stats timestamp_ms out of safe UTC range`,
                502,
                statsPath,
              );
            }
            return {
              value: parsed,
              sourceTimestampMs: parsedTs.timestamp_ms,
            };
          },
        });
        return {
          ok: true,
          value: statsRes.value,
          fetchedAtMs: statsRes.fetchedAtMs,
          fromCache: statsRes.fromCache,
          stale: statsRes.stale,
          warning: statsRes.warning,
        };
      } catch (statsErr) {
        return {
          ok: false,
          warning: `Market stats feed unavailable: ${redactSecrets(statsErr instanceof Error ? statsErr.message : String(statsErr))}`,
        };
      }
    })();

    const fillsPromise: Promise<PerpsRecentFillsSummary> = (async () => {
      try {
        const fillsRes = await this.fetchOptionalWithRaceSafeCache({
          cache: this.fillsCache,
          inFlightMap: this.fillsInFlight,
          canonicalSymbol,
          ttlMs: this.fillsTtlMs,
          path: fillsPath,
          parse: (raw, fetchedAtMs) => {
            const parsed: PhoenixFillsResponse =
              PhoenixFillsResponseSchema.parse(raw);
            for (const fill of parsed.data) {
              if (
                !matchesCanonicalPhoenixSymbol(
                  fill.marketSymbol,
                  canonicalSymbol,
                )
              ) {
                throw new PhoenixUpstreamError(
                  `Phoenix fills cross-symbol mismatch: expected "${canonicalSymbol}" (or "${canonicalSymbol}-PERP"), received "${fill.marketSymbol}"`,
                  502,
                  fillsPath,
                );
              }
            }
            const summary = summarizeRecentPhoenixFills(parsed.data, {
              hasMore: parsed.hasMore,
              freshnessStatus: "live",
              fromCache: false,
              fetchedAtUtc: new Date(fetchedAtMs).toISOString(),
              warning: null,
            });
            if (
              Buffer.byteLength(JSON.stringify(summary), "utf-8") >=
              MAX_FILLS_SUMMARY_BYTES
            ) {
              throw new PhoenixUpstreamError(
                "Summarized Phoenix fills exceeded byte budget",
                502,
                fillsPath,
              );
            }
            const sourceTsMs =
              summary.window_end_utc !== null
                ? Date.parse(summary.window_end_utc)
                : null;
            return {
              value: summary,
              sourceTimestampMs:
                sourceTsMs !== null && Number.isFinite(sourceTsMs)
                  ? sourceTsMs
                  : null,
            };
          },
        });
        return cloneRecentFillsSummary(fillsRes.value, {
          fromCache: fillsRes.fromCache,
          freshnessStatus: fillsRes.stale
            ? "stale"
            : fillsRes.value.status === "unavailable"
              ? "unavailable"
              : "live",
          warning: fillsRes.warning ?? fillsRes.value.warning,
        });
      } catch (fillsErr) {
        return buildUnavailableRecentFillsSummary(
          `Recent fills feed unavailable: ${redactSecrets(fillsErr instanceof Error ? fillsErr.message : String(fillsErr))}`,
        );
      }
    })();

    const calendarPromise: Promise<PerpsMarketCalendarSummary> =
      calendarQueryDecision.shouldQuery
        ? this.fetchMarketCalendarWithRaceSafeCache(
            canonicalSymbol,
            calendarPath,
          )
        : Promise.resolve(buildNotQueriedMarketCalendarSummary());

    const [obRes, mpRes, funding, statsOutcome, recentFills, marketCalendar] =
      await Promise.all([
        orderbookPromise,
        markPricePromise,
        fundingPromise,
        statsPromise,
        fillsPromise,
        calendarPromise,
      ]);

    const marketStats: PerpsMarketStatsSummary = (() => {
      if (!statsOutcome.ok) {
        return buildUnavailableMarketStatsSummary(statsOutcome.warning);
      }
      const rawStats = statsOutcome.value;
      const parsedTs = parseJsSafeUint64TimestampMs(rawStats.timestamp_ms);
      // Reject non-positive reference prices defensively (M4A-06)
      if (
        !(Number.isFinite(rawStats.mark_price) && rawStats.mark_price > 0) ||
        !(Number.isFinite(rawStats.oracle_price) && rawStats.oracle_price > 0) ||
        !(
          Number.isFinite(rawStats.prev_day_mark_price) &&
          rawStats.prev_day_mark_price > 0
        )
      ) {
        return buildUnavailableMarketStatsSummary(
          "Market stats feed unavailable: upstream reference price is non-positive or non-finite",
        );
      }
      // open_interest is already in human base units (CompactJsonFloat); NEVER scale by baseLotsDecimals.
      const snapshotMarkPrice = mpRes.value.markPrice.price;
      const rawOiUsd =
        Number.isFinite(rawStats.open_interest) &&
        Number.isFinite(snapshotMarkPrice) &&
        snapshotMarkPrice > 0
          ? rawStats.open_interest * snapshotMarkPrice
          : Number.NaN;
      const openInterestUsd = safeRoundFinite(rawOiUsd, 2);

      return {
        available: true,
        status: "available",
        freshness_status: statsOutcome.stale ? "stale" : "live",
        from_cache: statsOutcome.fromCache,
        fetched_at_utc: new Date(statsOutcome.fetchedAtMs).toISOString(),
        stats_timestamp_ms: parsedTs ? parsedTs.timestamp_ms : null,
        stats_timestamp_utc: parsedTs ? parsedTs.timestamp_utc : null,
        upstream_symbol: rawStats.symbol,
        mark_price: rawStats.mark_price,
        oracle_price: rawStats.oracle_price,
        prev_day_mark_price: rawStats.prev_day_mark_price,
        open_interest_base: Number.isFinite(rawStats.open_interest)
          ? rawStats.open_interest
          : null,
        open_interest_usd: openInterestUsd,
        day_volume_base: Number.isFinite(rawStats.day_volume_base)
          ? rawStats.day_volume_base
          : null,
        day_volume_usd: Number.isFinite(rawStats.day_volume_usd)
          ? rawStats.day_volume_usd
          : null,
        current_funding_rate: Number.isFinite(rawStats.current_funding_rate)
          ? rawStats.current_funding_rate
          : null,
        eight_hour_funding_rate: Number.isFinite(
          rawStats.eight_hour_funding_rate,
        )
          ? rawStats.eight_hour_funding_rate
          : null,
        annualized_funding_rate: Number.isFinite(
          rawStats.annualized_funding_rate,
        )
          ? rawStats.annualized_funding_rate
          : null,
        circulating_supply:
          typeof rawStats.circulating_supply === "number" &&
          Number.isFinite(rawStats.circulating_supply)
            ? rawStats.circulating_supply
            : null,
        market_cap:
          typeof rawStats.market_cap === "number" &&
          Number.isFinite(rawStats.market_cap)
            ? rawStats.market_cap
            : null,
        warning: statsOutcome.warning,
      };
    })();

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
      market_stats: marketStats,
      recent_fills: recentFills,
      market_calendar: marketCalendar,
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
          statsPath,
          fillsPath,
          ...(calendarQueryDecision.shouldQuery ? [calendarPath] : []),
        ],
        slot_skew: slotSkewDiag.slot_skew,
        mixed_feed_freshness: slotSkewDiag.mixed_feed_freshness,
        slot_skew_warning: slotSkewDiag.slot_skew_warning,
      },
    };
  }
}
