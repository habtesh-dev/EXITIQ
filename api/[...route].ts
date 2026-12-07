import type { IncomingMessage, ServerResponse } from "node:http";
import {
  createMvpServer,
  type CreateMvpServerOptions,
  type MvpServerBundle,
} from "../src/mvp/server.js";
import {
  DEFAULT_MAX_TRACKED_IPS,
  DEFAULT_READ_RATE_LIMIT,
  DEFAULT_WRITE_RATE_LIMIT,
} from "../src/mvp/http-rate-limit.js";

function parseOptionalPositiveInt(
  raw: string | undefined,
  fallback: number,
): number {
  if (!raw || !/^\d+$/.test(raw.trim())) {
    return fallback;
  }
  const n = Number(raw.trim());
  return Number.isInteger(n) && n >= 1 ? n : fallback;
}

/**
 * Creates a strictly stateless Vercel serverless request handler wrapping
 * EXITIQ's core hardened HTTP router (`createMvpServer().handleRequest`):
 *
 * - `storageMode: "stateless"`: Zero SQLite initialization, zero disk writes
 *   on Vercel's read-only deployment filesystem. Browser clients store saved
 *   snapshots explicitly in `window.localStorage` with clear disclosure.
 * - `trustVercelProxy: true`: Safely extracts client IP from Vercel edge
 *   headers (`x-vercel-forwarded-for` / `x-forwarded-for`) for rate limiting
 *   and validates same-origin POSTs against Vercel host headers.
 * - Preserves all live Phoenix Perps endpoints, offline Spot simulation,
 *   read-only Historical Spike 02D archive (`data/spike02d_*.json`), and
 *   hard `HTTP 403` blocks on `/execute`, `/build`, `/submit`, `/sign`, `/wallet`.
 */
export function createVercelHandler(
  options: Omit<CreateMvpServerOptions, "storageMode"> = {},
): {
  bundle: MvpServerBundle<null>;
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
} {
  const writePerIpMax = parseOptionalPositiveInt(
    process.env.EXITIQ_RATE_LIMIT_WRITE_PER_IP,
    DEFAULT_WRITE_RATE_LIMIT.perIpMax,
  );
  const writeGlobalMax = parseOptionalPositiveInt(
    process.env.EXITIQ_RATE_LIMIT_WRITE_GLOBAL,
    DEFAULT_WRITE_RATE_LIMIT.globalMax,
  );
  const readPerIpMax = parseOptionalPositiveInt(
    process.env.EXITIQ_RATE_LIMIT_READ_PER_IP,
    DEFAULT_READ_RATE_LIMIT.perIpMax,
  );
  const readGlobalMax = parseOptionalPositiveInt(
    process.env.EXITIQ_RATE_LIMIT_READ_GLOBAL,
    DEFAULT_READ_RATE_LIMIT.globalMax,
  );
  const maxTrackedIps = parseOptionalPositiveInt(
    process.env.EXITIQ_RATE_LIMIT_MAX_TRACKED_IPS,
    DEFAULT_MAX_TRACKED_IPS,
  );

  const bundle = createMvpServer({
    ...options,
    storageMode: "stateless",
    trustVercelProxy: options.trustVercelProxy ?? true,
    preloadHistoricalArchive: false,
    rateLimit: options.rateLimit ?? {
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
      trustVercelProxy: true,
    },
  });

  const handler = async (
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> => {
    await bundle.handleRequest(req, res);
  };

  return { bundle, handler };
}

let cachedHandler:
  | ((req: IncomingMessage, res: ServerResponse) => Promise<void>)
  | null = null;

export default async function vercelHandler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!cachedHandler) {
    cachedHandler = createVercelHandler().handler;
  }
  await cachedHandler(req, res);
}
