import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_TIMEOUT_MS,
  JUPITER_SWAP_V2_ORDER_ENDPOINT,
  JupiterQuoteClient,
} from "../providers/jupiter.js";
import {
  QuoteObservationSchema,
  computeImpliedRate,
  computeRateDeltaBps,
  formatBaseUnits,
  type QuoteObservation,
} from "../schemas/jupiter.schema.js";
import {
  DEFAULT_MAX_RETRIES,
  MIN_SEQUENTIAL_DELAY_MS,
  SequentialRateLimiter,
} from "../utils/rate-limit.js";

export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SOL_DECIMALS = 9;
export const USDC_DECIMALS = 6;

export const TEST_AMOUNTS_BASE_UNITS = [
  "100000000", // 0.1 SOL
  "1000000000", // 1 SOL
  "10000000000", // 10 SOL
] as const;

export const CSV_COLUMNS = [
  "observation_id",
  "timestamp_utc",
  "request_started_at_utc",
  "response_received_at_utc",
  "request_duration_ms",
  "cooldown_before_next_request_ms",
  "input_mint",
  "output_mint",
  "input_amount_base_units",
  "output_amount_base_units",
  "router",
  "fee_bps",
  "fee_mint",
  "other_amount_threshold",
  "price_impact",
  "route_plan",
  "accounting_observations",
  "http_status",
  "provider_error",
  "data_completeness",
  "unknown_fields",
] as const;

export interface QuoteExperimentArtifact {
  experiment: string;
  provider: string;
  endpoint: string;
  read_only: true;
  taker_supplied: false;
  api_key_configured: boolean;
  min_interval_ms: number;
  executed_at_utc: string;
  observations: QuoteObservation[];
}

/**
 * Safely parses a local `.env` file into a key-value map without modifying
 * or logging any secret values. Existing `process.env` entries take precedence.
 */
export function loadLocalEnvFile(envPath: string): void {
  if (!existsSync(envPath)) {
    return;
  }

  const content = readFileSync(envPath, "utf-8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function parsePositiveIntEnv(
  rawValue: string | undefined,
  fallback: number,
): number {
  if (!rawValue || !/^\d+$/.test(rawValue.trim())) {
    return fallback;
  }
  const parsed = Number(rawValue.trim());
  return Number.isSafeInteger(parsed) ? parsed : fallback;
}

/**
 * Escapes a single CSV field according to RFC 4180.
 */
export function escapeCsvCell(value: string): string {
  if (
    value.includes(",") ||
    value.includes('"') ||
    value.includes("\n") ||
    value.includes("\r")
  ) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Serializes observations to RFC 4180 CSV without inventing missing values
 * (null values become empty CSV cells).
 */
export function serializeObservationsToCsv(
  observations: readonly QuoteObservation[],
): string {
  const header = CSV_COLUMNS.join(",");
  const rows = observations.map((obs) => {
    const cells: string[] = [
      obs.observation_id,
      obs.timestamp_utc,
      obs.request_started_at_utc,
      obs.response_received_at_utc ?? "",
      String(obs.request_duration_ms),
      obs.cooldown_before_next_request_ms !== null
        ? String(obs.cooldown_before_next_request_ms)
        : "",
      obs.input_mint,
      obs.output_mint,
      obs.input_amount_base_units,
      obs.output_amount_base_units ?? "",
      obs.router ?? "",
      obs.fee_bps !== null ? String(obs.fee_bps) : "",
      obs.fee_mint ?? "",
      obs.other_amount_threshold ?? "",
      obs.price_impact ?? "",
      obs.route_plan !== null ? JSON.stringify(obs.route_plan) : "",
      obs.accounting_observations.length > 0
        ? JSON.stringify(obs.accounting_observations)
        : "",
      obs.http_status !== null ? String(obs.http_status) : "",
      obs.provider_error ?? "",
      obs.data_completeness,
      Object.keys(obs.unknown_fields).length > 0
        ? JSON.stringify(obs.unknown_fields)
        : "",
    ];
    return cells.map(escapeCsvCell).join(",");
  });

  return `${[header, ...rows].join("\n")}\n`;
}

/**
 * Runs the sequential three-tier SOL->USDC quote validation experiment and
 * persists results to JSON and CSV.
 *
 * Records exact monotonic `cooldown_before_next_request_ms` on each
 * observation `i` once request `i + 1` starts; the final observation keeps
 * `cooldown_before_next_request_ms: null`.
 */
export async function runQuoteValidationExperiment(options?: {
  client?: JupiterQuoteClient;
  amounts?: readonly string[];
  jsonOutputPath?: string;
  csvOutputPath?: string;
  apiKeyConfigured?: boolean;
  minIntervalMs?: number;
  nowIso?: () => string;
}): Promise<QuoteExperimentArtifact> {
  const minIntervalMs = Math.max(
    options?.minIntervalMs ?? MIN_SEQUENTIAL_DELAY_MS,
    MIN_SEQUENTIAL_DELAY_MS,
  );

  const client =
    options?.client ??
    new JupiterQuoteClient({
      endpoint: JUPITER_SWAP_V2_ORDER_ENDPOINT,
      apiKey: process.env.JUPITER_API_KEY,
      timeoutMs: parsePositiveIntEnv(
        process.env.JUPITER_TIMEOUT_MS,
        DEFAULT_TIMEOUT_MS,
      ),
      maxRetries: parsePositiveIntEnv(
        process.env.JUPITER_MAX_RETRIES,
        DEFAULT_MAX_RETRIES,
      ),
      rateLimiter: new SequentialRateLimiter({ minIntervalMs }),
    });

  const amounts = options?.amounts ?? TEST_AMOUNTS_BASE_UNITS;
  const observations: QuoteObservation[] = [];
  let previousFinalAttemptFinishedAtMs: number | null = null;

  // Strictly sequential loop: each call is awaited before the next begins.
  for (const amount of amounts) {
    const timed = await client.getReadOnlyQuoteWithTiming({
      inputMint: SOL_MINT,
      outputMint: USDC_MINT,
      amount,
    });

    if (
      previousFinalAttemptFinishedAtMs !== null &&
      observations.length > 0
    ) {
      const measuredCooldownMs = Math.max(
        0,
        Math.round(
          timed.firstAttemptStartedAtMs - previousFinalAttemptFinishedAtMs,
        ),
      );
      const previousIndex = observations.length - 1;
      observations[previousIndex] = QuoteObservationSchema.parse({
        ...observations[previousIndex]!,
        cooldown_before_next_request_ms: measuredCooldownMs,
      });
    }

    observations.push(timed.observation);
    previousFinalAttemptFinishedAtMs = timed.finalAttemptFinishedAtMs;
  }

  const artifact: QuoteExperimentArtifact = {
    experiment: "EXITIQ Technical Spike 01 — Jupiter Read-Only Quote Validation",
    provider: "Jupiter Swap API V2",
    endpoint: JUPITER_SWAP_V2_ORDER_ENDPOINT,
    read_only: true,
    taker_supplied: false,
    api_key_configured:
      options?.apiKeyConfigured ??
      Boolean(process.env.JUPITER_API_KEY && process.env.JUPITER_API_KEY.trim()),
    min_interval_ms: minIntervalMs,
    executed_at_utc: (options?.nowIso ?? (() => new Date().toISOString()))(),
    observations,
  };

  if (options?.jsonOutputPath) {
    mkdirSync(dirname(options.jsonOutputPath), { recursive: true });
    writeFileSync(
      options.jsonOutputPath,
      `${JSON.stringify(artifact, null, 2)}\n`,
      "utf-8",
    );
  }

  if (options?.csvOutputPath) {
    mkdirSync(dirname(options.csvOutputPath), { recursive: true });
    writeFileSync(
      options.csvOutputPath,
      serializeObservationsToCsv(observations),
      "utf-8",
    );
  }

  return artifact;
}

function printSummary(artifact: QuoteExperimentArtifact): void {
  console.log("EXITIQ Technical Spike 01 — Quote Validation Summary");
  console.log(`Endpoint: ${artifact.endpoint} (read-only, taker omitted)`);
  console.log(`API Key Configured: ${artifact.api_key_configured ? "yes" : "no"}`);
  console.log(`Executed At (UTC): ${artifact.executed_at_utc}`);
  console.log("");

  const validQuotes = artifact.observations.filter(
    (o) =>
      o.output_amount_base_units !== null &&
      (o.data_completeness === "complete" || o.data_completeness === "partial"),
  );
  const reference = validQuotes[0];

  for (const obs of artifact.observations) {
    const solDisplay = formatBaseUnits(
      obs.input_amount_base_units,
      SOL_DECIMALS,
      true,
    );
    const usdcDisplay =
      obs.output_amount_base_units !== null
        ? formatBaseUnits(obs.output_amount_base_units, USDC_DECIMALS, false)
        : "N/A";
    const impliedRate =
      obs.output_amount_base_units !== null
        ? computeImpliedRate({
            inputAmountBaseUnits: obs.input_amount_base_units,
            outputAmountBaseUnits: obs.output_amount_base_units,
            inputDecimals: SOL_DECIMALS,
            outputDecimals: USDC_DECIMALS,
            precision: 6,
          })
        : "N/A";

    let deltaBpsDisplay = "";
    if (
      reference &&
      reference.output_amount_base_units !== null &&
      obs.output_amount_base_units !== null &&
      obs.observation_id !== reference.observation_id
    ) {
      const deltaBps = computeRateDeltaBps({
        referenceIn: reference.input_amount_base_units,
        referenceOut: reference.output_amount_base_units,
        comparisonIn: obs.input_amount_base_units,
        comparisonOut: obs.output_amount_base_units,
        precision: 2,
      });
      deltaBpsDisplay = ` | rate_diff_vs_ref=${deltaBps} bps`;
    }

    const cooldownDisplay =
      obs.cooldown_before_next_request_ms !== null
        ? ` | cooldown_next=${obs.cooldown_before_next_request_ms}ms`
        : "";
    const discrepancyDisplay =
      obs.accounting_observations.length > 0
        ? ` | accounting_notes=${obs.accounting_observations.length}`
        : "";

    console.log(
      `- ${solDisplay} SOL -> ${usdcDisplay} USDC | rate=${impliedRate} USDC/SOL${deltaBpsDisplay} | router=${obs.router ?? "N/A"} | status=${obs.http_status ?? "ERR"} | completeness=${obs.data_completeness} | duration=${obs.request_duration_ms}ms${cooldownDisplay}${discrepancyDisplay}${obs.provider_error ? ` | error=${obs.provider_error}` : ""}`,
    );
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  loadLocalEnvFile(resolve(projectRoot, ".env"));

  const configuredMinInterval = parsePositiveIntEnv(
    process.env.JUPITER_MIN_INTERVAL_MS,
    MIN_SEQUENTIAL_DELAY_MS,
  );

  runQuoteValidationExperiment({
    jsonOutputPath: resolve(projectRoot, "data/quotes.json"),
    csvOutputPath: resolve(projectRoot, "data/quotes.csv"),
    minIntervalMs: configuredMinInterval,
  })
    .then((artifact) => {
      printSummary(artifact);
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Experiment failed unexpectedly: ${message}`);
      process.exitCode = 1;
    });
}
