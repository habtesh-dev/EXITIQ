import { randomUUID } from "node:crypto";
import {
  JupiterOrderResponseSchema,
  QuoteObservationSchema,
  QuoteRequestParamsSchema,
  classifyQuoteCompleteness,
  extractUnknownProviderFields,
  inspectQuoteAccounting,
  normalizePriceImpact,
  validateResponseMatchesRequest,
  type QuoteObservation,
  type QuoteRequestParams,
} from "../schemas/jupiter.schema.js";
import {
  DEFAULT_MAX_RETRIES,
  DEFAULT_RETRY_BASE_DELAY_MS,
  MAX_ALLOWED_RETRIES,
  MAX_RETRY_DELAY_MS,
  MIN_SEQUENTIAL_DELAY_MS,
  SequentialRateLimiter,
  computeRetryDelayMs,
  isTransientHttpStatus,
  parseRetryAfterMs,
} from "../utils/rate-limit.js";

export const JUPITER_SWAP_V2_ORDER_ENDPOINT =
  "https://api.jup.ag/swap/v2/order";

export const ALLOWED_JUPITER_HOSTNAMES = new Set<string>([
  "api.jup.ag",
  "lite-api.jup.ag",
]);

export const DEFAULT_TIMEOUT_MS = 10_000;
export const MAX_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 1_048_576; // 1 MiB
export const MAX_ERROR_MESSAGE_LENGTH = 500;

export class SecurityGuardrailError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecurityGuardrailError";
  }
}

export class BudgetExceededError extends Error {
  public readonly hardMaxAttempts: number;
  public readonly attemptsUsed: number;

  constructor(hardMaxAttempts: number, attemptsUsed: number) {
    super(
      `Atomic HTTP attempt budget exhausted (${attemptsUsed}/${hardMaxAttempts}); refusing further attempts`,
    );
    this.name = "BudgetExceededError";
    this.hardMaxAttempts = hardMaxAttempts;
    this.attemptsUsed = attemptsUsed;
  }
}

/**
 * Atomic, fail-closed HTTP attempt budget counter shared across initial quote
 * requests and transient retries. Increments before every fetch attempt and
 * never permits attemptsUsed > hardMaxAttempts.
 */
export class AtomicHttpAttemptBudget {
  private _used = 0;
  public readonly hardMaxAttempts: number;
  private readonly parentBudget: AtomicHttpAttemptBudget | undefined;

  constructor(
    hardMaxAttempts: number,
    parentBudget?: AtomicHttpAttemptBudget,
  ) {
    if (!Number.isInteger(hardMaxAttempts) || hardMaxAttempts < 1) {
      throw new RangeError("hardMaxAttempts must be a positive integer");
    }
    this.hardMaxAttempts = hardMaxAttempts;
    this.parentBudget = parentBudget;
  }

  public get used(): number {
    return this._used;
  }

  public get remaining(): number {
    const ownRemaining = Math.max(0, this.hardMaxAttempts - this._used);
    if (!this.parentBudget) {
      return ownRemaining;
    }
    return Math.min(ownRemaining, this.parentBudget.remaining);
  }

  public consumeAttemptOrThrow(): number {
    if (this._used >= this.hardMaxAttempts) {
      throw new BudgetExceededError(this.hardMaxAttempts, this._used);
    }
    if (this.parentBudget) {
      this.parentBudget.consumeAttemptOrThrow();
    }
    this._used += 1;
    return this._used;
  }
}

export class ResponseSizeLimitError extends Error {
  public readonly maxBytes: number;
  public readonly receivedBytes: number;

  constructor(maxBytes: number, receivedBytes: number) {
    super(
      `Provider response exceeded maximum allowed size of ${maxBytes} bytes (received >= ${receivedBytes} bytes)`,
    );
    this.name = "ResponseSizeLimitError";
    this.maxBytes = maxBytes;
    this.receivedBytes = receivedBytes;
  }
}

export interface JupiterClientConfig {
  /** Must resolve strictly to the read-only `/swap/v2/order` endpoint. */
  endpoint?: string;
  /** Optional Jupiter API key (sent via `x-api-key`, never logged or persisted). */
  apiKey?: string;
  /** Per-attempt HTTP timeout in milliseconds (default: 10000, max: 30000). */
  timeoutMs?: number;
  /** Maximum response body size in bytes (default: 1 MiB). */
  maxResponseBytes?: number;
  /** Bounded retry count for transient errors only (default: 2, max: 3). */
  maxRetries?: number;
  /** Base retry backoff delay in milliseconds (default: 2500; floored by rate limiter). */
  retryBaseDelayMs?: number;
  /** Sequential rate limiter instance (defaults to >= 2500 ms spacing). */
  rateLimiter?: SequentialRateLimiter;
  /** Fetch implementation (defaults to Node native `fetch`). */
  fetchImpl?: typeof fetch;
  /** Injectable monotonic clock in milliseconds for duration measurement. */
  nowMs?: () => number;
  /** Injectable UTC timestamp generator for deterministic testing. */
  nowIso?: () => string;
  /** Injectable observation ID generator. */
  generateId?: () => string;
  /** Optional atomic HTTP attempt budget enforced before every initial and retry attempt. */
  attemptBudget?: AtomicHttpAttemptBudget;
}

export interface QuoteFetchTimingResult {
  observation: QuoteObservation;
  /** Monotonic ms when the first HTTP attempt of this quote request began. */
  firstAttemptStartedAtMs: number;
  /** Monotonic ms when the final HTTP attempt of this quote request finished. */
  finalAttemptFinishedAtMs: number;
  /** Monotonic ms elapsed between previous limiter completion and this quote's first attempt. */
  cooldownBeforeFirstAttemptMs: number | null;
  /** Total HTTP attempts made (1 = no retries). */
  attemptCount: number;
}

const ALLOWED_QUERY_PARAMS = new Set<string>([
  "inputMint",
  "outputMint",
  "amount",
]);

/**
 * Validates that the endpoint URL is strictly HTTPS and targets the read-only
 * Jupiter Swap V2 order endpoint without any execution path segment.
 */
export function assertReadOnlyOrderEndpoint(endpoint: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new SecurityGuardrailError(`Invalid endpoint URL: ${endpoint}`);
  }

  if (parsed.protocol !== "https:") {
    throw new SecurityGuardrailError(
      `Only HTTPS endpoints are permitted; received protocol "${parsed.protocol}"`,
    );
  }

  const normalizedHost = parsed.hostname.toLowerCase();
  if (!ALLOWED_JUPITER_HOSTNAMES.has(normalizedHost)) {
    throw new SecurityGuardrailError(
      `Destination host "${parsed.hostname}" is not in the Jupiter read-only allowlist`,
    );
  }

  const normalizedPath = parsed.pathname.toLowerCase();
  if (
    normalizedPath.includes("/execute") ||
    normalizedPath.includes("/build") ||
    normalizedPath.includes("/submit")
  ) {
    throw new SecurityGuardrailError(
      `Transaction endpoints (${parsed.pathname}) are strictly forbidden in EXITIQ read-only quote mode`,
    );
  }

  if (parsed.pathname !== "/swap/v2/order") {
    throw new SecurityGuardrailError(
      `Endpoint path must be strictly "/swap/v2/order"; received "${parsed.pathname}"`,
    );
  }

  if (parsed.search !== "" || parsed.hash !== "") {
    throw new SecurityGuardrailError(
      "Base endpoint must not contain pre-populated query parameters or fragments",
    );
  }

  return parsed;
}

/**
 * Builds and validates a read-only quote URL. Explicitly forbids `taker` and
 * any unexpected query parameters.
 */
export function buildReadOnlyQuoteUrl(
  endpoint: string,
  params: QuoteRequestParams,
): URL {
  // Explicitly reject raw input objects carrying `taker` before Zod strips/fails.
  if (
    typeof params === "object" &&
    params !== null &&
    Object.keys(params).some((k) => k.toLowerCase() === "taker")
  ) {
    throw new SecurityGuardrailError(
      'The "taker" parameter is strictly forbidden in read-only quote validation',
    );
  }

  const validated = QuoteRequestParamsSchema.parse(params);
  const url = assertReadOnlyOrderEndpoint(endpoint);

  url.searchParams.set("inputMint", validated.inputMint);
  url.searchParams.set("outputMint", validated.outputMint);
  url.searchParams.set("amount", validated.amount);

  for (const key of url.searchParams.keys()) {
    if (key.toLowerCase() === "taker") {
      throw new SecurityGuardrailError(
        'The "taker" parameter is strictly forbidden in read-only quote validation',
      );
    }
    if (!ALLOWED_QUERY_PARAMS.has(key)) {
      throw new SecurityGuardrailError(
        `Unexpected query parameter "${key}" is not allowed`,
      );
    }
  }

  return url;
}

/**
 * Redacts the configured API key and common credential patterns from any
 * diagnostic or error text before persisting or logging.
 */
export function redactSecrets(input: string, apiKey?: string): string {
  let sanitized = input;
  if (apiKey && apiKey.trim().length > 0) {
    sanitized = sanitized.split(apiKey.trim()).join("[REDACTED_API_KEY]");
  }
  sanitized = sanitized.replace(
    /Bearer\s+[A-Za-z0-9._~+/=-]+/gi,
    "Bearer [REDACTED]",
  );
  sanitized = sanitized.replace(
    /(x-api-key|authorization)\s*[:=]\s*(?:Bearer\s+)?[^\s,;]+/gi,
    "$1=[REDACTED]",
  );
  if (sanitized.length > MAX_ERROR_MESSAGE_LENGTH) {
    return `${sanitized.slice(0, MAX_ERROR_MESSAGE_LENGTH - 3)}...`;
  }
  return sanitized;
}

/**
 * Reads an HTTP response body while enforcing a hard byte size ceiling so
 * oversized payloads are rejected before exhausting memory.
 */
export async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader !== null && /^\d+$/.test(contentLengthHeader.trim())) {
    const declaredBytes = Number(contentLengthHeader.trim());
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      try {
        await response.body?.cancel();
      } catch {
        // Ignore stream cancellation error after rejecting oversized payload.
      }
      throw new ResponseSizeLimitError(maxBytes, declaredBytes);
    }
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel("Response exceeded size limit");
            throw new ResponseSizeLimitError(maxBytes, totalBytes);
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }

    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(merged);
  }

  // Fallback for synthetic Response objects without a readable stream.
  const buffer = new Uint8Array(await response.arrayBuffer());
  if (buffer.byteLength > maxBytes) {
    throw new ResponseSizeLimitError(maxBytes, buffer.byteLength);
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(buffer);
}

function extractHttpErrorSummary(
  status: number,
  bodyText: string,
  apiKey?: string,
): string {
  const trimmed = bodyText.trim();
  if (trimmed.length === 0) {
    return `HTTP ${status} (empty error body)`;
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      const parts: string[] = [];
      if (record.errorCode !== undefined && record.errorCode !== null) {
        parts.push(`code=${String(record.errorCode)}`);
      }
      if (typeof record.error === "string" && record.error.trim()) {
        parts.push(record.error.trim());
      }
      if (typeof record.errorMessage === "string" && record.errorMessage.trim()) {
        parts.push(record.errorMessage.trim());
      }
      if (typeof record.message === "string" && record.message.trim()) {
        parts.push(record.message.trim());
      }
      if (parts.length > 0) {
        return redactSecrets(`HTTP ${status}: ${parts.join(" | ")}`, apiKey);
      }
    }
  } catch {
    // Fall back to sanitized raw text snippet.
  }

  return redactSecrets(`HTTP ${status}: ${trimmed}`, apiKey);
}

function isAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return (
    error.name === "AbortError" ||
    error.name === "TimeoutError" ||
    error.message.toLowerCase().includes("aborted")
  );
}

export class JupiterQuoteClient {
  private readonly endpoint: string;
  private readonly apiKey: string | undefined;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly rateLimiter: SequentialRateLimiter;
  private readonly fetchImpl: typeof fetch;
  private readonly nowMs: () => number;
  private readonly nowIso: () => string;
  private readonly generateId: () => string;
  private readonly attemptBudget: AtomicHttpAttemptBudget | undefined;

  constructor(config: JupiterClientConfig = {}) {
    const endpoint = config.endpoint ?? JUPITER_SWAP_V2_ORDER_ENDPOINT;
    // Validate endpoint immediately at construction time.
    assertReadOnlyOrderEndpoint(endpoint);
    this.endpoint = endpoint;

    const trimmedKey = config.apiKey?.trim();
    this.apiKey = trimmedKey && trimmedKey.length > 0 ? trimmedKey : undefined;

    const requestedTimeout = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(requestedTimeout) || requestedTimeout <= 0) {
      throw new RangeError("timeoutMs must be a positive finite number");
    }
    this.timeoutMs = Math.min(Math.floor(requestedTimeout), MAX_TIMEOUT_MS);

    const requestedMaxBytes =
      config.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    if (!Number.isFinite(requestedMaxBytes) || requestedMaxBytes <= 0) {
      throw new RangeError("maxResponseBytes must be a positive finite number");
    }
    this.maxResponseBytes = Math.floor(requestedMaxBytes);

    const requestedRetries = config.maxRetries ?? DEFAULT_MAX_RETRIES;
    if (!Number.isInteger(requestedRetries) || requestedRetries < 0) {
      throw new RangeError("maxRetries must be a non-negative integer");
    }
    this.maxRetries = Math.min(requestedRetries, MAX_ALLOWED_RETRIES);

    this.retryBaseDelayMs = Math.max(
      0,
      config.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS,
    );

    this.rateLimiter =
      config.rateLimiter ??
      new SequentialRateLimiter({ minIntervalMs: MIN_SEQUENTIAL_DELAY_MS });
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch;
    this.nowMs = config.nowMs ?? (() => performance.now());
    this.nowIso = config.nowIso ?? (() => new Date().toISOString());
    this.generateId = config.generateId ?? (() => randomUUID());
    this.attemptBudget = config.attemptBudget;
  }

  /**
   * Retrieves a read-only quote observation along with exact monotonic timing
   * metadata for sequential batch cooldown measurement.
   *
   * All HTTP attempts (including retries) are routed through `SequentialRateLimiter`
   * so the post-completion cooldown policy is never bypassed or double-slept.
   */
  public async getReadOnlyQuoteWithTiming(
    params: QuoteRequestParams,
  ): Promise<QuoteFetchTimingResult> {
    const url = buildReadOnlyQuoteUrl(this.endpoint, params);
    const observationId = this.generateId();

    let firstAttemptStartedAtMs: number | null = null;
    let cooldownBeforeFirstAttemptMs: number | null = null;
    let finalAttemptFinishedAtMs = this.nowMs();
    let pendingRetryDelayMs = 0;
    let attemptCount = 0;

    let lastHttpStatus: number | null = null;
    let lastErrorMessage: string | null = null;
    let lastRequestStartedAtUtc = this.nowIso();
    let lastDurationMs = 0;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (this.attemptBudget) {
        if (this.attemptBudget.remaining <= 0) {
          if (attempt === 0) {
            this.attemptBudget.consumeAttemptOrThrow();
          }
          break;
        }
        this.attemptBudget.consumeAttemptOrThrow();
      }
      attemptCount += 1;

      const scheduled = await this.rateLimiter.scheduleWithTiming(
        async () => {
          const requestStartedAtUtc = this.nowIso();
          const attemptStartMs = this.nowMs();
          const headers: Record<string, string> = {
            Accept: "application/json",
          };
          if (this.apiKey) {
            headers["x-api-key"] = this.apiKey;
          }

          const controller = new AbortController();
          const timeoutHandle = setTimeout(() => {
            controller.abort();
          }, this.timeoutMs);

          try {
            const response = await this.fetchImpl(url.toString(), {
              method: "GET",
              headers,
              signal: controller.signal,
              redirect: "error",
            });

            const status = response.status;
            const retryAfterMs = parseRetryAfterMs(
              response.headers.get("retry-after"),
              MAX_RETRY_DELAY_MS,
            );
            const bodyText = await readBoundedResponseText(
              response,
              this.maxResponseBytes,
            );
            const responseReceivedAtUtc = this.nowIso();
            const durationMs = Math.max(0, this.nowMs() - attemptStartMs);

            return {
              kind: "response" as const,
              status,
              retryAfterMs,
              bodyText,
              requestStartedAtUtc,
              responseReceivedAtUtc,
              durationMs,
            };
          } catch (error) {
            if (
              error instanceof SecurityGuardrailError ||
              error instanceof BudgetExceededError
            ) {
              throw error;
            }
            const durationMs = Math.max(0, this.nowMs() - attemptStartMs);
            if (error instanceof ResponseSizeLimitError) {
              return {
                kind: "oversized" as const,
                error,
                requestStartedAtUtc,
                responseReceivedAtUtc: null as string | null,
                durationMs,
              };
            }
            return {
              kind: "network_error" as const,
              error,
              requestStartedAtUtc,
              responseReceivedAtUtc: null as string | null,
              durationMs,
            };
          } finally {
            clearTimeout(timeoutHandle);
          }
        },
        pendingRetryDelayMs > 0 ? { minDelayMs: pendingRetryDelayMs } : undefined,
      );

      pendingRetryDelayMs = 0;
      if (firstAttemptStartedAtMs === null) {
        firstAttemptStartedAtMs = scheduled.startedAtMs;
        cooldownBeforeFirstAttemptMs = scheduled.cooldownSincePreviousMs;
      }
      finalAttemptFinishedAtMs = scheduled.finishedAtMs;

      const attemptResult = scheduled.value;
      lastRequestStartedAtUtc = attemptResult.requestStartedAtUtc;
      lastDurationMs = Math.round(attemptResult.durationMs);

      const finalize = (observation: QuoteObservation): QuoteFetchTimingResult => ({
        observation: this.buildObservation(observation),
        firstAttemptStartedAtMs: firstAttemptStartedAtMs!,
        finalAttemptFinishedAtMs,
        cooldownBeforeFirstAttemptMs,
        attemptCount,
      });

      // Oversized payload is a hard validation/security failure — NEVER retry.
      if (attemptResult.kind === "oversized") {
        return finalize({
          observation_id: observationId,
          timestamp_utc: this.nowIso(),
          request_started_at_utc: attemptResult.requestStartedAtUtc,
          response_received_at_utc: null,
          request_duration_ms: lastDurationMs,
          cooldown_before_next_request_ms: null,
          input_mint: params.inputMint,
          output_mint: params.outputMint,
          input_amount_base_units: params.amount,
          output_amount_base_units: null,
          router: null,
          fee_bps: null,
          fee_mint: null,
          other_amount_threshold: null,
          price_impact: null,
          route_plan: null,
          accounting_observations: [],
          http_status: null,
          provider_error: redactSecrets(
            attemptResult.error.message,
            this.apiKey,
          ),
          data_completeness: "invalid",
          unknown_fields: {},
        });
      }

      // Transient network error or timeout: retry up to maxRetries via rate limiter.
      if (attemptResult.kind === "network_error") {
        lastHttpStatus = null;
        lastErrorMessage = isAbortError(attemptResult.error)
          ? `Request timed out after ${this.timeoutMs} ms`
          : redactSecrets(
              `Network error: ${
                attemptResult.error instanceof Error
                  ? attemptResult.error.message
                  : String(attemptResult.error)
              }`,
              this.apiKey,
            );

        if (attempt < this.maxRetries) {
          pendingRetryDelayMs = computeRetryDelayMs(attempt, {
            baseDelayMs: this.retryBaseDelayMs,
            minDelayMs: this.rateLimiter.getMinIntervalMs(),
            maxDelayMs: MAX_RETRY_DELAY_MS,
          });
          continue;
        }

        return finalize({
          observation_id: observationId,
          timestamp_utc: this.nowIso(),
          request_started_at_utc: attemptResult.requestStartedAtUtc,
          response_received_at_utc: null,
          request_duration_ms: lastDurationMs,
          cooldown_before_next_request_ms: null,
          input_mint: params.inputMint,
          output_mint: params.outputMint,
          input_amount_base_units: params.amount,
          output_amount_base_units: null,
          router: null,
          fee_bps: null,
          fee_mint: null,
          other_amount_threshold: null,
          price_impact: null,
          route_plan: null,
          accounting_observations: [],
          http_status: null,
          provider_error: lastErrorMessage,
          data_completeness: "error",
          unknown_fields: {},
        });
      }

      const {
        status,
        retryAfterMs,
        bodyText,
        requestStartedAtUtc,
        responseReceivedAtUtc,
      } = attemptResult;
      lastHttpStatus = status;

      // Non-2xx HTTP response.
      if (status < 200 || status >= 300) {
        lastErrorMessage = extractHttpErrorSummary(
          status,
          bodyText,
          this.apiKey,
        );

        // Retry ONLY for transient HTTP statuses, never for 400/401/403/404/422.
        if (isTransientHttpStatus(status) && attempt < this.maxRetries) {
          pendingRetryDelayMs = computeRetryDelayMs(attempt, {
            baseDelayMs: this.retryBaseDelayMs,
            minDelayMs: this.rateLimiter.getMinIntervalMs(),
            maxDelayMs: MAX_RETRY_DELAY_MS,
            retryAfterMs,
          });
          continue;
        }

        return finalize({
          observation_id: observationId,
          timestamp_utc: this.nowIso(),
          request_started_at_utc: requestStartedAtUtc,
          response_received_at_utc: responseReceivedAtUtc,
          request_duration_ms: lastDurationMs,
          cooldown_before_next_request_ms: null,
          input_mint: params.inputMint,
          output_mint: params.outputMint,
          input_amount_base_units: params.amount,
          output_amount_base_units: null,
          router: null,
          fee_bps: null,
          fee_mint: null,
          other_amount_threshold: null,
          price_impact: null,
          route_plan: null,
          accounting_observations: [],
          http_status: status,
          provider_error: lastErrorMessage,
          data_completeness: "error",
          unknown_fields: {},
        });
      }

      // HTTP 2xx: parse JSON and validate strictly with Zod. NEVER retry validation errors.
      let rawJson: unknown;
      try {
        rawJson = JSON.parse(bodyText);
      } catch (parseError) {
        return finalize({
          observation_id: observationId,
          timestamp_utc: this.nowIso(),
          request_started_at_utc: requestStartedAtUtc,
          response_received_at_utc: responseReceivedAtUtc,
          request_duration_ms: lastDurationMs,
          cooldown_before_next_request_ms: null,
          input_mint: params.inputMint,
          output_mint: params.outputMint,
          input_amount_base_units: params.amount,
          output_amount_base_units: null,
          router: null,
          fee_bps: null,
          fee_mint: null,
          other_amount_threshold: null,
          price_impact: null,
          route_plan: null,
          accounting_observations: [],
          http_status: status,
          provider_error: redactSecrets(
            `Malformed JSON response: ${
              parseError instanceof Error
                ? parseError.message
                : String(parseError)
            }`,
            this.apiKey,
          ),
          data_completeness: "invalid",
          unknown_fields: {},
        });
      }

      const parsedResult = JupiterOrderResponseSchema.safeParse(rawJson);
      if (!parsedResult.success) {
        const issueSummary = parsedResult.error.issues
          .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
          .join("; ");
        return finalize({
          observation_id: observationId,
          timestamp_utc: this.nowIso(),
          request_started_at_utc: requestStartedAtUtc,
          response_received_at_utc: responseReceivedAtUtc,
          request_duration_ms: lastDurationMs,
          cooldown_before_next_request_ms: null,
          input_mint: params.inputMint,
          output_mint: params.outputMint,
          input_amount_base_units: params.amount,
          output_amount_base_units: null,
          router: null,
          fee_bps: null,
          fee_mint: null,
          other_amount_threshold: null,
          price_impact: null,
          route_plan: null,
          accounting_observations: [],
          http_status: status,
          provider_error: redactSecrets(
            `Validation failed: ${issueSummary}`,
            this.apiKey,
          ),
          data_completeness: "invalid",
          unknown_fields: {},
        });
      }

      const parsed = parsedResult.data;
      const mismatchError = validateResponseMatchesRequest(params, parsed);
      if (mismatchError) {
        return finalize({
          observation_id: observationId,
          timestamp_utc: this.nowIso(),
          request_started_at_utc: requestStartedAtUtc,
          response_received_at_utc: responseReceivedAtUtc,
          request_duration_ms: lastDurationMs,
          cooldown_before_next_request_ms: null,
          input_mint: params.inputMint,
          output_mint: params.outputMint,
          input_amount_base_units: params.amount,
          output_amount_base_units: null,
          router: null,
          fee_bps: null,
          fee_mint: null,
          other_amount_threshold: null,
          price_impact: null,
          route_plan: null,
          accounting_observations: [],
          http_status: status,
          provider_error: redactSecrets(
            `Validation failed: ${mismatchError}`,
            this.apiKey,
          ),
          data_completeness: "invalid",
          unknown_fields: {},
        });
      }

      const feeBps = parsed.feeBps ?? null;
      const feeMint = parsed.feeMint ?? null;
      const otherAmountThreshold = parsed.otherAmountThreshold ?? null;
      const priceImpact = normalizePriceImpact(parsed);
      const routePlan = parsed.routePlan ?? null;
      const accountingObservations = inspectQuoteAccounting(params, parsed);
      const unknownFields = extractUnknownProviderFields(
        parsed as Record<string, unknown>,
      );

      let providerError: string | null = null;
      if (parsed.errorCode !== undefined && parsed.errorCode !== null) {
        providerError = redactSecrets(
          parsed.errorMessage
            ? `code=${String(parsed.errorCode)}: ${parsed.errorMessage}`
            : `code=${String(parsed.errorCode)}`,
          this.apiKey,
        );
      } else if (
        parsed.errorMessage !== undefined &&
        parsed.errorMessage !== null &&
        parsed.errorMessage.trim().length > 0
      ) {
        providerError = redactSecrets(parsed.errorMessage.trim(), this.apiKey);
      }

      const completeness = classifyQuoteCompleteness({
        output_amount_base_units: parsed.outAmount,
        router: parsed.router,
        fee_bps: feeBps,
        price_impact: priceImpact,
        route_plan: routePlan,
      });

      return finalize({
        observation_id: observationId,
        timestamp_utc: this.nowIso(),
        request_started_at_utc: requestStartedAtUtc,
        response_received_at_utc: responseReceivedAtUtc,
        request_duration_ms: lastDurationMs,
        cooldown_before_next_request_ms: null,
        input_mint: params.inputMint,
        output_mint: params.outputMint,
        input_amount_base_units: parsed.inAmount,
        output_amount_base_units: parsed.outAmount,
        router: parsed.router,
        fee_bps: feeBps,
        fee_mint: feeMint,
        other_amount_threshold: otherAmountThreshold,
        price_impact: priceImpact,
        route_plan: routePlan,
        accounting_observations: accountingObservations,
        http_status: status,
        provider_error: providerError,
        data_completeness: completeness,
        unknown_fields: unknownFields,
      });
    }

    // Defensive fallback (should be unreachable because loop returns on final attempt).
    return {
      observation: this.buildObservation({
        observation_id: observationId,
        timestamp_utc: this.nowIso(),
        request_started_at_utc: lastRequestStartedAtUtc,
        response_received_at_utc: null,
        request_duration_ms: lastDurationMs,
        cooldown_before_next_request_ms: null,
        input_mint: params.inputMint,
        output_mint: params.outputMint,
        input_amount_base_units: params.amount,
        output_amount_base_units: null,
        router: null,
        fee_bps: null,
        fee_mint: null,
        other_amount_threshold: null,
        price_impact: null,
        route_plan: null,
        accounting_observations: [],
        http_status: lastHttpStatus,
        provider_error: lastErrorMessage ?? "Unknown provider failure",
        data_completeness: "error",
        unknown_fields: {},
      }),
      firstAttemptStartedAtMs: firstAttemptStartedAtMs ?? finalAttemptFinishedAtMs,
      finalAttemptFinishedAtMs,
      cooldownBeforeFirstAttemptMs,
      attemptCount,
    };
  }

  /**
   * Retrieves a read-only quote observation from Jupiter Swap API V2.
   *
   * Never sends `taker`, never calls `/execute`, never signs or submits
   * transactions, and never invents missing values on error or validation failure.
   */
  public async getReadOnlyQuote(
    params: QuoteRequestParams,
  ): Promise<QuoteObservation> {
    const result = await this.getReadOnlyQuoteWithTiming(params);
    return result.observation;
  }

  private buildObservation(observation: QuoteObservation): QuoteObservation {
    return QuoteObservationSchema.parse(observation);
  }
}
