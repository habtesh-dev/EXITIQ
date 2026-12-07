import type { Server } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_MAX_STORED_ASSESSMENTS,
  DEFAULT_SQLITE_BUSY_TIMEOUT_MS,
} from "./database.js";
import {
  DEFAULT_MAX_TRACKED_IPS,
  DEFAULT_READ_RATE_LIMIT,
  DEFAULT_WRITE_RATE_LIMIT,
} from "./http-rate-limit.js";
import { createMvpServer } from "./server.js";

const HOST = "127.0.0.1";
const MIN_NODE_MAJOR = 22;
const MIN_NODE_MINOR = 5;

/**
 * Validates that the Node.js runtime meets the minimum version required by
 * Node's built-in `node:sqlite` module (>= 22.5.0).
 */
export function assertSupportedNodeVersion(
  version: string = process.versions.node,
): void {
  const parts = version.split(".");
  const major = Number(parts[0]);
  const minor = Number(parts[1]);
  if (
    !Number.isInteger(major) ||
    !Number.isInteger(minor) ||
    major < MIN_NODE_MAJOR ||
    (major === MIN_NODE_MAJOR && minor < MIN_NODE_MINOR)
  ) {
    throw new Error(
      `EXITIQ MVP v0.1 requires Node.js >= ${MIN_NODE_MAJOR}.${MIN_NODE_MINOR}.0 (for built-in node:sqlite); detected v${version}`,
    );
  }
}

/**
 * Parses and strictly range-validates an integer TCP port (1–65535).
 */
export function parsePort(
  raw: string | undefined,
  defaultPort = 3000,
): number {
  if (raw === undefined || raw.trim() === "") {
    return defaultPort;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new RangeError(
      `Invalid PORT "${raw}": must be an integer between 1 and 65535`,
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
    throw new RangeError(
      `Invalid PORT "${raw}": must be an integer between 1 and 65535`,
    );
  }
  return parsed;
}

/**
 * Parses an optional positive integer environment override with strict bounds.
 */
export function parsePositiveIntEnv(
  raw: string | undefined,
  fallback: number,
  name: string,
  min = 1,
): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new RangeError(`${name} must be an integer >= ${min} (got "${raw}")`);
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < min) {
    throw new RangeError(`${name} must be an integer >= ${min} (got "${raw}")`);
  }
  return parsed;
}

/**
 * Attaches a clean startup error listener so occupied-port (EADDRINUSE) and
 * unexpected bind failures emit an actionable diagnostic, close SQLite cleanly,
 * and exit with status 1 instead of crashing with an unhandled 'error' event.
 */
export function attachServerStartupErrorHandler(params: {
  server: Server;
  host: string;
  port: number;
  close: () => Promise<void>;
  onErrorLog?: (message: string) => void;
  onExit?: (code: number) => void;
}): void {
  const logError = params.onErrorLog ?? ((msg: string) => console.error(msg));
  const exit = params.onExit ?? ((code: number) => process.exit(code));

  params.server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      logError(
        `[EXITIQ v0.1] Startup failed: http://${params.host}:${params.port} is already in use (EADDRINUSE). Stop the existing process or set PORT=<available-port> and retry.`,
      );
    } else {
      logError(
        `[EXITIQ v0.1] Server startup failed (${err.code ?? "UNKNOWN"}): ${err.message}`,
      );
    }
    void params.close().finally(() => {
      exit(1);
    });
  });
}

export function startMvpServerFromEnv(): void {
  assertSupportedNodeVersion();

  const port = parsePort(process.env.PORT, 3000);
  const maxStoredAssessments = parsePositiveIntEnv(
    process.env.EXITIQ_MAX_STORED_ASSESSMENTS,
    DEFAULT_MAX_STORED_ASSESSMENTS,
    "EXITIQ_MAX_STORED_ASSESSMENTS",
  );
  const writePerIpMax = parsePositiveIntEnv(
    process.env.EXITIQ_RATE_LIMIT_WRITE_PER_IP,
    DEFAULT_WRITE_RATE_LIMIT.perIpMax,
    "EXITIQ_RATE_LIMIT_WRITE_PER_IP",
  );
  const writeGlobalMax = parsePositiveIntEnv(
    process.env.EXITIQ_RATE_LIMIT_WRITE_GLOBAL,
    DEFAULT_WRITE_RATE_LIMIT.globalMax,
    "EXITIQ_RATE_LIMIT_WRITE_GLOBAL",
  );
  const readPerIpMax = parsePositiveIntEnv(
    process.env.EXITIQ_RATE_LIMIT_READ_PER_IP,
    DEFAULT_READ_RATE_LIMIT.perIpMax,
    "EXITIQ_RATE_LIMIT_READ_PER_IP",
  );
  const readGlobalMax = parsePositiveIntEnv(
    process.env.EXITIQ_RATE_LIMIT_READ_GLOBAL,
    DEFAULT_READ_RATE_LIMIT.globalMax,
    "EXITIQ_RATE_LIMIT_READ_GLOBAL",
  );
  const maxTrackedIps = parsePositiveIntEnv(
    process.env.EXITIQ_RATE_LIMIT_MAX_TRACKED_IPS,
    DEFAULT_MAX_TRACKED_IPS,
    "EXITIQ_RATE_LIMIT_MAX_TRACKED_IPS",
  );

  const rawStorageMode = (process.env.EXITIQ_STORAGE_MODE ?? "sqlite")
    .trim()
    .toLowerCase();
  if (rawStorageMode !== "sqlite" && rawStorageMode !== "stateless") {
    throw new RangeError(
      `EXITIQ_STORAGE_MODE must be "sqlite" or "stateless" (got "${process.env.EXITIQ_STORAGE_MODE}")`,
    );
  }
  const storageMode = rawStorageMode;

  const { server, repository, close } = createMvpServer({
    storageMode,
    preloadHistoricalArchive: true,
    repositoryOptions: {
      maxStoredAssessments,
      busyTimeoutMs: DEFAULT_SQLITE_BUSY_TIMEOUT_MS,
    },
    rateLimit: {
      writeRule: {
        windowMs: DEFAULT_WRITE_RATE_LIMIT.windowMs,
        perIpMax: writePerIpMax,
        globalMax: writeGlobalMax,
      },
      readRule: {
        windowMs: DEFAULT_READ_RATE_LIMIT.windowMs,
        perIpMax: readPerIpMax,
        globalMax: readGlobalMax,
      },
      maxTrackedIps,
      trustProxy: false,
    },
  });

  attachServerStartupErrorHandler({
    server,
    host: HOST,
    port,
    close,
  });

  server.listen(port, HOST, () => {
    console.log(
      `[EXITIQ v0.1] Running in SIMULATED MOCK DATA mode at http://${HOST}:${port}`,
    );
    console.log(
      `[EXITIQ v0.1] Read-only | Localhost-only | No live Jupiter API | No RPC | No Wallet | No Execution`,
    );
    const storageDesc = repository
      ? `SQLite ${repository.getJournalMode().toUpperCase()} (cap ${maxStoredAssessments} rows)`
      : `Stateless (browser localStorage only; zero SQLite writes)`;
    console.log(
      `[EXITIQ v0.1] Hardening active | ${storageDesc} | Archive cached | Rate limits: ${writePerIpMax}/min write, ${readPerIpMax}/min read`,
    );
  });

  const shutdown = () => {
    void close().finally(() => {
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  startMvpServerFromEnv();
}
