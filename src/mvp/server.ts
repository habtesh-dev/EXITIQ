import { randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { extname, normalize, resolve, sep } from "node:path";
import { ZodError, z } from "zod";
import { redactSecrets } from "../providers/jupiter.js";
import {
  SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT,
  Spike02DPairIdSchema,
} from "../schemas/spike02d.schema.js";
import {
  refreshAssessmentFreshness,
  runSimulatedMvpAssessment,
} from "./assessment-service.js";
import {
  CorruptedPerpsSnapshotError,
  DEFAULT_MVP_DB_PATH,
  MvpAssessmentRepository,
  type MvpRepositoryOptions,
} from "./database.js";
import {
  loadHistoricalSpike02DArchive,
  type Historical02DArchivePayload,
} from "./historical-02d.js";
import {
  BoundedSlidingWindowRateLimiter,
  type HttpRateLimiterOptions,
  type RateLimitDecision,
} from "./http-rate-limit.js";
import {
  evaluatePerpsExitResilience,
  type PerpsExitAssessmentResult,
} from "../perps/exit-engine.js";
import {
  PhoenixPerpsClient,
  PhoenixUpstreamError,
} from "../perps/phoenix-client.js";
import {
  PERPS_ASSESSMENT_SCHEMA_VERSION,
  PerpsExitAssessmentRequestSchema,
  PhoenixMarketSymbolSchema,
} from "../perps/phoenix.schema.js";
import {
  MVP_EXECUTION_DISCLAIMER,
  MVP_REJECTED_ASSETS,
  MVP_SCENARIO_DESCRIPTIONS,
  MVP_SIMULATED_DISCLAIMER,
  MVP_SPEC_VERSION,
  MVP_SUPPORTED_ASSETS,
  MvpAssessmentRequestSchema,
} from "./schema.js";

const MAX_REQUEST_BODY_BYTES = 65_536; // 64 KiB
const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PERPS_SAVE_BY_ID_REGEX = /^\/api\/perps\/assessments\/([^/]*)\/save$/;
const EmptySavePerpsBodySchema = z.object({}).strict();

export const MAX_EPHEMERAL_PERPS_ASSESSMENTS = 100;
export const EPHEMERAL_PERPS_ASSESSMENT_TTL_MS = 10 * 60 * 1000;

export const DEFAULT_SERVER_REQUEST_TIMEOUT_MS = 10_000;
export const DEFAULT_SERVER_HEADERS_TIMEOUT_MS = 5_000;
export const DEFAULT_SERVER_KEEP_ALIVE_TIMEOUT_MS = 5_000;
export const DEFAULT_SERVER_MAX_HEADERS_COUNT = 100;

const FORBIDDEN_PATH_SEGMENTS = [
  "/execute",
  "/build",
  "/submit",
  "/sign",
  "/wallet",
];

const LOOPBACK_HOSTNAMES = new Set<string>(["127.0.0.1", "localhost", "[::1]"]);

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

class PayloadTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Request body exceeded maximum allowed size (${maxBytes} bytes)`);
    this.name = "PayloadTooLargeError";
  }
}

class ClientDisconnectedError extends Error {
  constructor() {
    super("Client disconnected before request body completed");
    this.name = "ClientDisconnectedError";
  }
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function applySecurityHeaders(res: ServerResponse): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  );
  res.setHeader("Cache-Control", "no-store");
}

function applyRateLimitHeaders(
  res: ServerResponse,
  decision: RateLimitDecision,
): void {
  res.setHeader("X-RateLimit-Limit", decision.limit);
  res.setHeader("X-RateLimit-Remaining", decision.remaining);
  if (!decision.allowed) {
    res.setHeader("Retry-After", decision.retryAfterSeconds);
  }
}

function safeSerializeJson(payload: unknown): string {
  return JSON.stringify(payload, (_key, value: unknown) =>
    typeof value === "number" && !Number.isFinite(value) ? null : value,
  );
}

function createPreSerializedJsonBuffer(payload: unknown): Buffer {
  return Buffer.from(safeSerializeJson(payload), "utf-8");
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
  headOnly = false,
): void {
  if (res.writableEnded || res.destroyed) {
    return;
  }
  applySecurityHeaders(res);
  const body = safeSerializeJson(payload);
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", Buffer.byteLength(body));
  res.end(headOnly ? undefined : body);
}

function sendPreSerializedJson(
  res: ServerResponse,
  statusCode: number,
  bodyBuffer: Buffer,
  headOnly = false,
): void {
  if (res.writableEnded || res.destroyed) {
    return;
  }
  applySecurityHeaders(res);
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", bodyBuffer.byteLength);
  res.end(headOnly ? undefined : bodyBuffer);
}

function isJsonContentType(headerValue: string | string[] | undefined): boolean {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (!raw) return false;
  const mediaType = raw.split(";", 1)[0]?.trim().toLowerCase();
  return mediaType === "application/json";
}

function isAllowedPostOrigin(
  req: IncomingMessage,
  allowedOrigins?: ReadonlySet<string>,
  trustVercelProxy = false,
): boolean {
  const rawOrigin = req.headers.origin;
  const origin = Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin;
  // Non-browser local callers (e.g. curl/tests) may omit Origin; browsers always send Origin on cross-origin POST.
  if (!origin || origin.trim().length === 0) {
    return true;
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return false;
  }

  if (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") {
    return false;
  }

  if (allowedOrigins && allowedOrigins.size > 0) {
    return allowedOrigins.has(parsedOrigin.origin.toLowerCase());
  }

  const rawHost = req.headers.host;
  const hostHeader = (Array.isArray(rawHost) ? rawHost[0] : rawHost)
    ?.trim()
    .toLowerCase();

  if (hostHeader && hostHeader.length > 0) {
    if (parsedOrigin.host.toLowerCase() === hostHeader) {
      return true;
    }
    if (trustVercelProxy) {
      const rawFwdHost = req.headers["x-forwarded-host"];
      const fwdHost = (
        Array.isArray(rawFwdHost) ? rawFwdHost[0] : rawFwdHost
      )
        ?.split(",")[0]
        ?.trim()
        .toLowerCase();
      if (fwdHost && parsedOrigin.host.toLowerCase() === fwdHost) {
        return true;
      }
    }
    return false;
  }

  return LOOPBACK_HOSTNAMES.has(parsedOrigin.hostname.toLowerCase());
}

async function readBoundedJsonBody(req: IncomingMessage): Promise<unknown> {
  // Fast-path rejection when Content-Length explicitly exceeds the 64 KiB cap:
  // avoids buffering any bytes while leaving the TCP socket open long enough
  // for the server to flush a clean HTTP 413 JSON response.
  const rawContentLength = req.headers["content-length"];
  const declaredLengthStr = Array.isArray(rawContentLength)
    ? rawContentLength[0]
    : rawContentLength;
  if (
    declaredLengthStr !== undefined &&
    /^\d+$/.test(declaredLengthStr.trim())
  ) {
    const declaredBytes = Number(declaredLengthStr.trim());
    if (
      Number.isFinite(declaredBytes) &&
      declaredBytes > MAX_REQUEST_BODY_BYTES
    ) {
      if (typeof req.pause === "function") {
        req.pause();
      }
      throw new PayloadTooLargeError(MAX_REQUEST_BODY_BYTES);
    }
  }

  // Serverless platforms (e.g. Vercel Node.js Functions) may pre-parse req.body
  // before invoking the handler. Enforce the exact same 64 KiB cap and syntax rules.
  const reqWithBody = req as IncomingMessage & { body?: unknown };
  if (req.readableEnded && reqWithBody.body !== undefined) {
    if (typeof reqWithBody.body === "string") {
      const raw = reqWithBody.body.trim();
      if (Buffer.byteLength(raw, "utf-8") > MAX_REQUEST_BODY_BYTES) {
        throw new PayloadTooLargeError(MAX_REQUEST_BODY_BYTES);
      }
      if (raw.length === 0) {
        throw new SyntaxError("Empty JSON request body");
      }
      try {
        return JSON.parse(raw);
      } catch {
        throw new SyntaxError("Malformed JSON request body");
      }
    }
    if (Buffer.isBuffer(reqWithBody.body)) {
      if (reqWithBody.body.byteLength > MAX_REQUEST_BODY_BYTES) {
        throw new PayloadTooLargeError(MAX_REQUEST_BODY_BYTES);
      }
      const raw = reqWithBody.body.toString("utf-8").trim();
      if (raw.length === 0) {
        throw new SyntaxError("Empty JSON request body");
      }
      try {
        return JSON.parse(raw);
      } catch {
        throw new SyntaxError("Malformed JSON request body");
      }
    }
    const serialized = JSON.stringify(reqWithBody.body);
    if (Buffer.byteLength(serialized, "utf-8") > MAX_REQUEST_BODY_BYTES) {
      throw new PayloadTooLargeError(MAX_REQUEST_BODY_BYTES);
    }
    return reqWithBody.body;
  }

  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const cleanup = (): void => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("aborted", onAborted);
      req.off("close", onClose);
    };

    const finishResolve = (value: unknown): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveBody(value);
    };

    const finishReject = (err: Error): void => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      cleanup();
      rejectBody(err);
    };

    const onData = (chunk: Buffer): void => {
      if (settled) return;
      totalBytes += chunk.byteLength;
      if (totalBytes > MAX_REQUEST_BODY_BYTES) {
        chunks.length = 0;
        if (typeof req.pause === "function") {
          req.pause();
        }
        finishReject(new PayloadTooLargeError(MAX_REQUEST_BODY_BYTES));
        return;
      }
      chunks.push(chunk);
    };

    const onEnd = (): void => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString("utf-8").trim();
      chunks.length = 0;
      if (raw.length === 0) {
        finishReject(new SyntaxError("Empty JSON request body"));
        return;
      }
      try {
        finishResolve(JSON.parse(raw));
      } catch {
        finishReject(new SyntaxError("Malformed JSON request body"));
      }
    };

    const onError = (err: Error): void => {
      finishReject(err);
    };

    const onAborted = (): void => {
      finishReject(new ClientDisconnectedError());
    };

    const onClose = (): void => {
      if (!req.complete) {
        finishReject(new ClientDisconnectedError());
      }
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("aborted", onAborted);
    req.on("close", onClose);
  });
}

function serveStaticAsset(
  publicDir: string,
  pathname: string,
  res: ServerResponse,
  headOnly = false,
): void {
  const safeRelative =
    pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  if (safeRelative.includes("\0") || safeRelative.includes("..")) {
    sendJson(res, 403, { error: "Forbidden path" }, headOnly);
    return;
  }

  const rootResolved = resolve(publicDir);
  const targetResolved = resolve(rootResolved, normalize(safeRelative));

  if (
    targetResolved !== rootResolved &&
    !targetResolved.startsWith(`${rootResolved}${sep}`)
  ) {
    sendJson(res, 403, { error: "Forbidden path traversal" }, headOnly);
    return;
  }

  try {
    const stats = statSync(targetResolved);
    if (!stats.isFile()) {
      sendJson(res, 404, { error: "Not found" }, headOnly);
      return;
    }
    const content = readFileSync(targetResolved);
    const ext = extname(targetResolved).toLowerCase();
    applySecurityHeaders(res);
    res.statusCode = 200;
    res.setHeader(
      "Content-Type",
      MIME_TYPES[ext] ?? "application/octet-stream",
    );
    res.setHeader("Content-Length", content.byteLength);
    res.end(headOnly ? undefined : content);
  } catch {
    sendJson(res, 404, { error: "Resource not found" }, headOnly);
  }
}

export type MvpStorageMode = "sqlite" | "stateless";

export const BROWSER_STORAGE_DISCLOSURE =
  "BROWSER LOCAL STORAGE · THIS DEVICE ONLY · NOT CLOUD STORAGE";

export interface CreateMvpServerOptions {
  /**
   * Storage mode:
   * - `"sqlite"` (default): Local persistent WAL SQLite at `data/mvp/exitiq_mvp.sqlite`.
   * - `"stateless"`: Zero disk writes for read-only serverless hosting (e.g. Vercel);
   *   browser clients store snapshots explicitly in `localStorage`.
   */
  storageMode?: MvpStorageMode;
  dbPath?: string;
  repositoryOptions?: MvpRepositoryOptions;
  publicDir?: string;
  repository?: MvpAssessmentRepository;
  rateLimit?: HttpRateLimiterOptions;
  rateLimiter?: BoundedSlidingWindowRateLimiter;
  /** Explicit allowlist of permitted Origin values on POST requests (optional). */
  allowedOrigins?: readonly string[];
  /**
   * Explicitly enable Vercel edge-proxy client IP and forwarded-host handling.
   * Defaults to FALSE for localhost deployments.
   */
  trustVercelProxy?: boolean;
  /** Custom Historical Spike 02D archive loader (for deterministic caching tests). */
  archiveLoader?: () => Historical02DArchivePayload;
  /** Preload and freeze the Historical Spike 02D archive during server construction. */
  preloadHistoricalArchive?: boolean;
  /** Optional server-side error logger (receives redacted diagnostics only). */
  onServerError?: (redactedMessage: string) => void;
  /** Optional injectable read-only Phoenix Perps client (for deterministic tests). */
  phoenixClient?: PhoenixPerpsClient;
  /** Optional clock provider for deterministic ephemeral cache TTL tests. */
  nowMs?: () => number;
  /** Optional bounded ephemeral Perps assessment cache overrides (for tests). */
  ephemeralPerpsCache?: {
    maxEntries?: number;
    ttlMs?: number;
  };
}

export interface MvpServerBundle<
  TRepo extends MvpAssessmentRepository | null = MvpAssessmentRepository,
> {
  server: Server;
  storageMode: MvpStorageMode;
  repository: TRepo;
  rateLimiter: BoundedSlidingWindowRateLimiter;
  phoenixClient: PhoenixPerpsClient;
  preloadHistoricalArchive: () => Historical02DArchivePayload;
  handleRequest: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  close: () => Promise<void>;
}

export function createMvpServer(
  options: CreateMvpServerOptions & { storageMode: "stateless" },
): MvpServerBundle<null>;
export function createMvpServer(
  options?: CreateMvpServerOptions & { storageMode?: "sqlite" },
): MvpServerBundle<MvpAssessmentRepository>;
export function createMvpServer(
  options: CreateMvpServerOptions,
): MvpServerBundle<MvpAssessmentRepository | null>;
/**
 * Creates the EXITIQ MVP v0.1 HTTP server serving both the JSON REST API and
 * the browser-accessible dashboard UI in strictly simulated, read-only mode
 * with Phase 2 offline hardening controls.
 */
export function createMvpServer(
  options: CreateMvpServerOptions = {},
): MvpServerBundle<MvpAssessmentRepository | null> {
  const storageMode: MvpStorageMode = options.storageMode ?? "sqlite";
  const trustVercelProxy = options.trustVercelProxy === true;
  const repository: MvpAssessmentRepository | null =
    storageMode === "stateless"
      ? null
      : (options.repository ??
        new MvpAssessmentRepository(
          options.dbPath ?? DEFAULT_MVP_DB_PATH,
          options.repositoryOptions,
        ));
  const publicDir = options.publicDir ?? resolve(process.cwd(), "public");
  const rateLimiter =
    options.rateLimiter ??
    new BoundedSlidingWindowRateLimiter({
      ...options.rateLimit,
      trustVercelProxy:
        options.rateLimit?.trustVercelProxy ?? trustVercelProxy,
    });
  const allowedOriginSet = options.allowedOrigins
    ? new Set(options.allowedOrigins.map((o) => o.trim().toLowerCase()))
    : undefined;
  const archiveLoader =
    options.archiveLoader ?? (() => loadHistoricalSpike02DArchive());
  const phoenixClient = options.phoenixClient ?? new PhoenixPerpsClient();
  const serverNowMs = options.nowMs ?? (() => Date.now());
  const ephemeralMaxEntries =
    options.ephemeralPerpsCache?.maxEntries ?? MAX_EPHEMERAL_PERPS_ASSESSMENTS;
  if (!Number.isInteger(ephemeralMaxEntries) || ephemeralMaxEntries < 1) {
    throw new RangeError(
      `ephemeralPerpsCache.maxEntries must be a positive integer (got ${String(ephemeralMaxEntries)})`,
    );
  }
  const ephemeralTtlMs =
    options.ephemeralPerpsCache?.ttlMs ?? EPHEMERAL_PERPS_ASSESSMENT_TTL_MS;
  if (!Number.isInteger(ephemeralTtlMs) || ephemeralTtlMs < 1) {
    throw new RangeError(
      `ephemeralPerpsCache.ttlMs must be a positive integer (got ${String(ephemeralTtlMs)})`,
    );
  }

  const ephemeralPerpsAssessments = new Map<
    string,
    { assessment: PerpsExitAssessmentResult; createdAtMs: number }
  >();

  const pruneExpiredEphemeralPerps = (now: number): void => {
    for (const [id, entry] of ephemeralPerpsAssessments.entries()) {
      if (now - entry.createdAtMs >= ephemeralTtlMs) {
        ephemeralPerpsAssessments.delete(id);
      }
    }
  };

  const storeEphemeralPerpsAssessment = (
    assessmentId: string,
    assessment: PerpsExitAssessmentResult,
  ): void => {
    const now = serverNowMs();
    pruneExpiredEphemeralPerps(now);
    ephemeralPerpsAssessments.set(assessmentId, {
      assessment: structuredClone(assessment),
      createdAtMs: now,
    });
    while (ephemeralPerpsAssessments.size > ephemeralMaxEntries) {
      const oldestKey = ephemeralPerpsAssessments.keys().next().value;
      if (oldestKey === undefined) break;
      ephemeralPerpsAssessments.delete(oldestKey);
    }
  };

  const getEphemeralPerpsAssessment = (
    assessmentId: string,
  ): PerpsExitAssessmentResult | null => {
    const now = serverNowMs();
    pruneExpiredEphemeralPerps(now);
    const entry = ephemeralPerpsAssessments.get(assessmentId);
    return entry ? structuredClone(entry.assessment) : null;
  };
  const onServerError =
    options.onServerError ??
    ((msg: string) => {
      console.error(`[EXITIQ v0.1] Internal error: ${msg}`);
    });

  let cachedArchivePayload: Historical02DArchivePayload | null = null;
  let cachedArchiveBuffer: Buffer | null = null;

  const getCachedHistoricalArchive = (): {
    payload: Historical02DArchivePayload;
    buffer: Buffer;
  } => {
    if (cachedArchivePayload === null || cachedArchiveBuffer === null) {
      const loaded = deepFreeze(archiveLoader());
      cachedArchivePayload = loaded;
      cachedArchiveBuffer = createPreSerializedJsonBuffer(loaded);
    }
    return {
      payload: cachedArchivePayload,
      buffer: cachedArchiveBuffer,
    };
  };

  if (options.preloadHistoricalArchive === true) {
    getCachedHistoricalArchive();
  }

  const handleRequest = async (
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> => {
    try {
      const method = (req.method ?? "GET").toUpperCase();
      const rawUrl = req.url ?? "/";
      const parsed = new URL(rawUrl, "http://127.0.0.1");
      const pathname = parsed.pathname;
      const lowerPath = pathname.toLowerCase();

      // Hard block on any execution/wallet/signing routes.
      if (FORBIDDEN_PATH_SEGMENTS.some((seg) => lowerPath.includes(seg))) {
        sendJson(res, 403, {
          error:
            "Execution, signing, and wallet endpoints are strictly disabled in EXITIQ MVP v0.1 (read-only simulated mode).",
        });
        return;
      }

      // Explicit OPTIONS handling without permissive wildcard CORS.
      if (method === "OPTIONS") {
        applySecurityHeaders(res);
        res.statusCode = 204;
        res.setHeader("Allow", "GET, HEAD, POST, OPTIONS");
        res.setHeader("Content-Length", 0);
        res.end();
        return;
      }

      // Apply bounded sliding-window rate limiting to all /api/* routes.
      if (pathname.startsWith("/api/")) {
        const bucket = method === "POST" ? "write" : "read";
        const decision = rateLimiter.consume(bucket, req);
        applyRateLimitHeaders(res, decision);
        if (!decision.allowed) {
          sendJson(
            res,
            429,
            {
              error: "Rate limit exceeded. Please retry later.",
              retry_after_seconds: decision.retryAfterSeconds,
              scope: decision.exceededScope,
            },
            method === "HEAD",
          );
          return;
        }
      }

      // 1. GET / HEAD /api/health
      if ((method === "GET" || method === "HEAD") && pathname === "/api/health") {
        const rlConfig = rateLimiter.getConfig();
        const isStateless = repository === null;
        sendJson(
          res,
          200,
          {
            status: "ok",
            product: "EXITIQ v0.1 — Solana Exit Intelligence",
            spec_version: MVP_SPEC_VERSION,
            data_source_mode: "SIMULATED_MOCK_DATA",
            is_simulated: true,
            live_api_enabled: false,
            perps_live_api_enabled: true,
            modules: {
              perps: "LIVE_PHOENIX_REST",
              spot: "SIMULATED_MOCK_DATA",
              historical: "IMMUTABLE_ARCHIVE_02D",
            },
            rpc_enabled: false,
            wallet_enabled: false,
            execution_enabled: false,
            storage_mode: isStateless
              ? "BROWSER_LOCAL_STORAGE_DEMO"
              : "LOCAL_SQLITE_SNAPSHOTS",
            assessments_stored: repository ? repository.countAssessments() : 0,
            storage: isStateless
              ? {
                  mode: "BROWSER_LOCAL_STORAGE_DEMO",
                  server_persistence_enabled: false,
                  journal_mode: "none",
                  max_stored_assessments: 0,
                  disclosure: BROWSER_STORAGE_DISCLOSURE,
                }
              : {
                  mode: "LOCAL_SQLITE_SNAPSHOTS",
                  server_persistence_enabled: true,
                  journal_mode: repository.getJournalMode(),
                  max_stored_assessments: repository.getMaxStoredAssessments(),
                },
            rate_limits: {
              write_per_ip_per_window: rlConfig.write.perIpMax,
              write_global_per_window: rlConfig.write.globalMax,
              read_per_ip_per_window: rlConfig.read.perIpMax,
              read_global_per_window: rlConfig.read.globalMax,
              window_ms: rlConfig.write.windowMs,
              trust_proxy: rlConfig.trustProxy,
            },
            disclaimers: {
              simulated: MVP_SIMULATED_DISCLAIMER,
              execution: MVP_EXECUTION_DISCLAIMER,
              accounting: SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT,
            },
          },
          method === "HEAD",
        );
        return;
      }

      // 2. GET /api/assets
      if ((method === "GET" || method === "HEAD") && pathname === "/api/assets") {
        sendJson(
          res,
          200,
          {
            data_source_mode: "SIMULATED_MOCK_DATA",
            is_simulated: true,
            supported_assets: MVP_SUPPORTED_ASSETS,
            rejected_assets: MVP_REJECTED_ASSETS,
            scenario_profiles: MVP_SCENARIO_DESCRIPTIONS,
          },
          method === "HEAD",
        );
        return;
      }

      // 2b. GET / HEAD /api/research/spike02d (Immutable cached read-only Historical Archive)
      if (
        (method === "GET" || method === "HEAD") &&
        pathname === "/api/research/spike02d"
      ) {
        const { buffer } = getCachedHistoricalArchive();
        sendPreSerializedJson(res, 200, buffer, method === "HEAD");
        return;
      }

      // 3. GET /api/assessments
      if (
        (method === "GET" || method === "HEAD") &&
        pathname === "/api/assessments"
      ) {
        const limitParam = parsed.searchParams.get("limit");
        const pairParam = parsed.searchParams.get("pair_id");
        const limit =
          limitParam && /^\d+$/.test(limitParam) ? Number(limitParam) : 50;

        let pairId = undefined;
        if (pairParam) {
          const parsedPair = Spike02DPairIdSchema.safeParse(pairParam);
          if (!parsedPair.success) {
            sendJson(
              res,
              400,
              {
                error: `Invalid pair_id filter "${pairParam}"`,
              },
              method === "HEAD",
            );
            return;
          }
          pairId = parsedPair.data;
        }

        if (!repository) {
          sendJson(
            res,
            200,
            {
              data_source_mode: "SIMULATED_MOCK_DATA",
              is_simulated: true,
              storage_mode: "BROWSER_LOCAL_STORAGE_DEMO",
              server_persistence_enabled: false,
              disclosure: BROWSER_STORAGE_DISCLOSURE,
              count: 0,
              max_stored_assessments: 0,
              assessments: [],
            },
            method === "HEAD",
          );
          return;
        }

        const items = repository.listAssessments({ limit, pairId });
        sendJson(
          res,
          200,
          {
            data_source_mode: "SIMULATED_MOCK_DATA",
            is_simulated: true,
            storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
            server_persistence_enabled: true,
            count: items.length,
            max_stored_assessments: repository.getMaxStoredAssessments(),
            assessments: items,
          },
          method === "HEAD",
        );
        return;
      }

      // 4. GET /api/assessments/:id
      if (
        (method === "GET" || method === "HEAD") &&
        pathname.startsWith("/api/assessments/")
      ) {
        const id = pathname.slice("/api/assessments/".length);
        if (!UUID_V4_REGEX.test(id)) {
          sendJson(
            res,
            400,
            { error: "Invalid assessment_id format" },
            method === "HEAD",
          );
          return;
        }
        if (!repository) {
          sendJson(
            res,
            404,
            {
              error:
                "Server-side assessment storage is disabled in stateless hosted mode; saved assessments live in browser localStorage.",
              storage_mode: "BROWSER_LOCAL_STORAGE_DEMO",
            },
            method === "HEAD",
          );
          return;
        }
        const stored = repository.getAssessmentById(id);
        if (!stored) {
          sendJson(res, 404, { error: "Assessment not found" }, method === "HEAD");
          return;
        }
        const refreshed = refreshAssessmentFreshness(stored);
        sendJson(res, 200, refreshed, method === "HEAD");
        return;
      }

      // 5. POST /api/assessments
      if (method === "POST" && pathname === "/api/assessments") {
        // CSRF / simple-POST defense: require application/json and same-origin Origin when present.
        if (!isJsonContentType(req.headers["content-type"])) {
          sendJson(res, 415, {
            error: "Content-Type must be application/json",
          });
          return;
        }

        if (!isAllowedPostOrigin(req, allowedOriginSet, trustVercelProxy)) {
          sendJson(res, 403, {
            error: "Cross-origin POST requests are forbidden",
          });
          return;
        }

        let rawBody: unknown;
        try {
          rawBody = await readBoundedJsonBody(req);
        } catch (bodyErr) {
          if (bodyErr instanceof ClientDisconnectedError) {
            return;
          }
          if (bodyErr instanceof PayloadTooLargeError) {
            // Set Connection: close and flush the HTTP 413 JSON body before
            // tearing down the connection so clients reliably receive HTTP 413
            // without premature TCP RST or keep-alive stream desynchronization.
            res.setHeader("Connection", "close");
            sendJson(res, 413, { error: bodyErr.message });
            return;
          }
          sendJson(res, 400, {
            error:
              bodyErr instanceof Error ? bodyErr.message : "Invalid request body",
          });
          return;
        }

        try {
          const parsedReq = MvpAssessmentRequestSchema.parse(rawBody);
          const assessment = await runSimulatedMvpAssessment(parsedReq);
          if (repository) {
            repository.saveAssessment(assessment);
          }
          sendJson(res, 201, assessment);
        } catch (err) {
          if (err instanceof ZodError) {
            sendJson(res, 400, {
              error: "Request validation failed",
              issues: err.issues.map((i) => ({
                path: i.path.join("."),
                message: i.message,
              })),
            });
            return;
          }
          if (err instanceof RangeError) {
            sendJson(res, 400, { error: err.message });
            return;
          }
          throw err;
        }
        return;
      }

      // 6a. GET / HEAD /api/perps/markets (Live Read-Only Phoenix Perps Markets)
      if (
        (method === "GET" || method === "HEAD") &&
        pathname === "/api/perps/markets"
      ) {
        try {
          const marketsPayload = await phoenixClient.listMarkets();
          sendJson(res, 200, marketsPayload, method === "HEAD");
        } catch (err) {
          if (err instanceof PhoenixUpstreamError) {
            sendJson(
              res,
              err.statusCode === 404 ? 404 : 503,
              {
                status: "unavailable",
                source: "PHOENIX_PERPS_PUBLIC_REST_API",
                error: err.message,
              },
              method === "HEAD",
            );
            return;
          }
          throw err;
        }
        return;
      }

      // 6b. GET / HEAD /api/perps/market/:symbol (Live Read-Only Phoenix Orderbook + Mark + Funding)
      if (
        (method === "GET" || method === "HEAD") &&
        pathname.startsWith("/api/perps/market/")
      ) {
        const rawSymbol = decodeURIComponent(
          pathname.slice("/api/perps/market/".length),
        );
        const parsedSym = PhoenixMarketSymbolSchema.safeParse(rawSymbol);
        if (!parsedSym.success) {
          sendJson(
            res,
            400,
            { error: "Invalid Phoenix perpetual market symbol" },
            method === "HEAD",
          );
          return;
        }
        try {
          const snapshot = await phoenixClient.getMarketSnapshot(parsedSym.data);
          sendJson(res, 200, snapshot, method === "HEAD");
        } catch (err) {
          if (err instanceof PhoenixUpstreamError) {
            sendJson(
              res,
              err.statusCode === 404 ? 404 : 503,
              {
                status: "unavailable",
                source: "PHOENIX_PERPS_PUBLIC_REST_API",
                symbol: parsedSym.data,
                error: err.message,
              },
              method === "HEAD",
            );
            return;
          }
          throw err;
        }
        return;
      }

      // 6c. GET / HEAD /api/perps/assessments (Local Saved Perps Assessment Snapshots)
      if (
        (method === "GET" || method === "HEAD") &&
        pathname === "/api/perps/assessments"
      ) {
        const limitParam = parsed.searchParams.get("limit");
        const symbolParam = parsed.searchParams.get("symbol");
        const limit =
          limitParam && /^\d+$/.test(limitParam) ? Number(limitParam) : 50;

        let symbol: string | undefined;
        if (symbolParam) {
          const parsedSym = PhoenixMarketSymbolSchema.safeParse(symbolParam);
          if (!parsedSym.success) {
            sendJson(
              res,
              400,
              { error: "Invalid Phoenix perpetual market symbol filter" },
              method === "HEAD",
            );
            return;
          }
          symbol = parsedSym.data;
        }

        if (!repository) {
          sendJson(
            res,
            200,
            {
              schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
              storage_mode: "BROWSER_LOCAL_STORAGE_DEMO",
              is_continuous_monitoring: false,
              server_persistence_enabled: false,
              disclosure: BROWSER_STORAGE_DISCLOSURE,
              count: 0,
              max_stored_assessments: 0,
              assessments: [],
            },
            method === "HEAD",
          );
          return;
        }

        const items = repository.listPerpsAssessments({ limit, symbol });
        sendJson(
          res,
          200,
          {
            schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
            storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
            is_continuous_monitoring: false,
            server_persistence_enabled: true,
            count: items.length,
            max_stored_assessments: repository.getMaxStoredAssessments(),
            assessments: items,
          },
          method === "HEAD",
        );
        return;
      }

      // 6d. GET / HEAD /api/perps/assessments/:id (Retrieve One Saved Local Perps Snapshot)
      if (
        (method === "GET" || method === "HEAD") &&
        pathname.startsWith("/api/perps/assessments/")
      ) {
        const savedId = pathname.slice("/api/perps/assessments/".length);
        if (!UUID_V4_REGEX.test(savedId)) {
          sendJson(
            res,
            400,
            { error: "Invalid saved_id format" },
            method === "HEAD",
          );
          return;
        }
        if (!repository) {
          sendJson(
            res,
            404,
            {
              error:
                "Server-side Perps snapshot storage is disabled in stateless hosted mode; saved snapshots live in browser localStorage.",
              storage_mode: "BROWSER_LOCAL_STORAGE_DEMO",
            },
            method === "HEAD",
          );
          return;
        }
        let record;
        try {
          record = repository.getPerpsAssessmentById(savedId);
        } catch (err) {
          if (err instanceof CorruptedPerpsSnapshotError) {
            sendJson(
              res,
              422,
              {
                error:
                  "Stored Perps snapshot payload is corrupted or unreadable",
              },
              method === "HEAD",
            );
            return;
          }
          throw err;
        }
        if (!record) {
          sendJson(
            res,
            404,
            { error: "Saved Perps assessment not found" },
            method === "HEAD",
          );
          return;
        }
        sendJson(res, 200, record, method === "HEAD");
        return;
      }

      // 6d-save. POST /api/perps/assessments/:id/save (Exact-Slot Server-Cached Save)
      const saveByIdMatch =
        method === "POST" ? PERPS_SAVE_BY_ID_REGEX.exec(pathname) : null;
      if (saveByIdMatch) {
        if (!isJsonContentType(req.headers["content-type"])) {
          sendJson(res, 415, {
            error: "Content-Type must be application/json",
          });
          return;
        }

        if (!isAllowedPostOrigin(req, allowedOriginSet, trustVercelProxy)) {
          sendJson(res, 403, {
            error: "Cross-origin POST requests are forbidden",
          });
          return;
        }

        const assessmentId = saveByIdMatch[1] ?? "";
        if (!UUID_V4_REGEX.test(assessmentId)) {
          sendJson(res, 400, { error: "Invalid assessment_id format" });
          return;
        }

        let rawBody: unknown;
        try {
          rawBody = await readBoundedJsonBody(req);
        } catch (bodyErr) {
          if (bodyErr instanceof ClientDisconnectedError) {
            return;
          }
          if (bodyErr instanceof PayloadTooLargeError) {
            res.setHeader("Connection", "close");
            sendJson(res, 413, { error: bodyErr.message });
            return;
          }
          sendJson(res, 400, {
            error:
              bodyErr instanceof Error ? bodyErr.message : "Invalid request body",
          });
          return;
        }

        try {
          EmptySavePerpsBodySchema.parse(rawBody);
        } catch (err) {
          if (err instanceof ZodError) {
            sendJson(res, 400, {
              error:
                "Save-by-ID request body must be an empty JSON object {}; client-supplied metrics are not accepted",
              issues: err.issues.map((i) => ({
                path: i.path.join("."),
                message: i.message,
              })),
            });
            return;
          }
          throw err;
        }

        if (!repository) {
          sendJson(res, 409, {
            error:
              "Server-side Perps snapshot storage is disabled in stateless hosted mode; save snapshots in browser localStorage.",
            storage_mode: "BROWSER_LOCAL_STORAGE_DEMO",
          });
          return;
        }

        const cachedAssessment = getEphemeralPerpsAssessment(assessmentId);
        if (!cachedAssessment) {
          sendJson(res, 404, {
            error:
              "Perps assessment not found or expired in server session cache; re-run assessment before saving.",
          });
          return;
        }

        try {
          const savedMeta = repository.savePerpsAssessment(cachedAssessment);
          sendJson(res, 201, {
            schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
            assessment_id: assessmentId,
            saved_snapshot: {
              saved_id: savedMeta.saved_id,
              saved_at_utc: savedMeta.saved_at_utc,
              storage_mode: savedMeta.storage_mode,
            },
          });
        } catch (err) {
          if (err instanceof RangeError) {
            sendJson(res, 422, {
              error: err.message,
            });
            return;
          }
          throw err;
        }
        return;
      }

      // 6e. POST /api/perps/assessments (Read-Only Hypothetical Perps Position Exit Assessment)
      if (method === "POST" && pathname === "/api/perps/assessments") {
        if (!isJsonContentType(req.headers["content-type"])) {
          sendJson(res, 415, {
            error: "Content-Type must be application/json",
          });
          return;
        }

        if (!isAllowedPostOrigin(req, allowedOriginSet, trustVercelProxy)) {
          sendJson(res, 403, {
            error: "Cross-origin POST requests are forbidden",
          });
          return;
        }

        let rawBody: unknown;
        try {
          rawBody = await readBoundedJsonBody(req);
        } catch (bodyErr) {
          if (bodyErr instanceof ClientDisconnectedError) {
            return;
          }
          if (bodyErr instanceof PayloadTooLargeError) {
            res.setHeader("Connection", "close");
            sendJson(res, 413, { error: bodyErr.message });
            return;
          }
          sendJson(res, 400, {
            error:
              bodyErr instanceof Error ? bodyErr.message : "Invalid request body",
          });
          return;
        }

        try {
          const parsedReq = PerpsExitAssessmentRequestSchema.parse(rawBody);
          const snapshot = await phoenixClient.getMarketSnapshot(
            parsedReq.symbol,
          );
          const result = evaluatePerpsExitResilience(parsedReq, snapshot);
          const assessmentId = randomUUID();
          if (repository) {
            storeEphemeralPerpsAssessment(assessmentId, result);
          }
          const saveFlag = parsed.searchParams.get("save");
          if (saveFlag === "1" || saveFlag === "true") {
            if (repository) {
              let savedMeta;
              try {
                savedMeta = repository.savePerpsAssessment(result);
              } catch (saveErr) {
                if (saveErr instanceof RangeError) {
                  sendJson(res, 422, {
                    error: saveErr.message,
                  });
                  return;
                }
                throw saveErr;
              }
              sendJson(res, 200, {
                ...result,
                assessment_id: assessmentId,
                saved_snapshot: {
                  saved_id: savedMeta.saved_id,
                  saved_at_utc: savedMeta.saved_at_utc,
                  storage_mode: savedMeta.storage_mode,
                },
              });
            } else {
              sendJson(res, 200, {
                ...result,
                assessment_id: assessmentId,
                saved_snapshot: {
                  saved_id: randomUUID(),
                  saved_at_utc: new Date().toISOString(),
                  storage_mode: "BROWSER_LOCAL_STORAGE_DEMO",
                },
              });
            }
          } else {
            sendJson(res, 200, {
              ...result,
              assessment_id: assessmentId,
            });
          }
        } catch (err) {
          if (err instanceof ZodError) {
            sendJson(res, 400, {
              error: "Perps assessment request validation failed",
              issues: err.issues.map((i) => ({
                path: i.path.join("."),
                message: i.message,
              })),
            });
            return;
          }
          if (err instanceof PhoenixUpstreamError) {
            sendJson(res, err.statusCode === 404 ? 404 : 503, {
              status: "unavailable",
              source: "PHOENIX_PERPS_PUBLIC_REST_API",
              error: err.message,
            });
            return;
          }
          throw err;
        }
        return;
      }

      // Unknown /api/* route
      if (pathname.startsWith("/api/")) {
        sendJson(res, 404, { error: "API route not found" }, method === "HEAD");
        return;
      }

      // Static frontend assets (GET / HEAD only)
      if (method === "GET" || method === "HEAD") {
        serveStaticAsset(publicDir, pathname, res, method === "HEAD");
        return;
      }

      res.setHeader("Allow", "GET, HEAD, POST, OPTIONS");
      sendJson(res, 405, { error: `Method ${method} not allowed` });
    } catch (unexpected) {
      const rawMessage =
        unexpected instanceof Error ? unexpected.message : String(unexpected);
      onServerError(redactSecrets(rawMessage));
      sendJson(res, 500, {
        error: "Internal server error",
      });
    }
  };

  const server = createServer((req, res) => {
    void handleRequest(req, res);
  });

  // Explicit HTTP server timeout hardening against slowloris / stalled sockets.
  server.requestTimeout = DEFAULT_SERVER_REQUEST_TIMEOUT_MS;
  server.headersTimeout = DEFAULT_SERVER_HEADERS_TIMEOUT_MS;
  server.keepAliveTimeout = DEFAULT_SERVER_KEEP_ALIVE_TIMEOUT_MS;
  server.maxHeadersCount = DEFAULT_SERVER_MAX_HEADERS_COUNT;

  const close = async (): Promise<void> => {
    if (server.listening) {
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      });
    }
    if (repository) {
      repository.close();
    }
  };

  return {
    server,
    storageMode,
    repository,
    rateLimiter,
    phoenixClient,
    preloadHistoricalArchive: () => getCachedHistoricalArchive().payload,
    handleRequest,
    close,
  };
}
