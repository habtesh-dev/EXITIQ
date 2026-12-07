import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AtomicHttpAttemptBudget,
  SecurityGuardrailError,
} from "../providers/jupiter.js";
import {
  SPIKE02D_COMBINED_HARD_MAX_HTTP_ATTEMPTS,
  SPIKE02D_HARD_MAX_HTTP_ATTEMPTS_PER_ARM,
  SPIKE02D_INTER_SWEEP_DELAY_MS,
  SPIKE02D_SWEEP_COUNT,
} from "../schemas/spike02d.schema.js";
import {
  MIN_SEQUENTIAL_DELAY_MS,
  defaultSleep,
} from "../utils/rate-limit.js";
import { runSpike02DArm } from "./spike02d-sensitivity.js";

export const SPIKE02D_LIVE_AUTH_FLAG = "--authorize-live-spike02d";

export function assertExplicitLiveAuthFlag(argv: readonly string[]): void {
  if (!argv.includes(SPIKE02D_LIVE_AUTH_FLAG)) {
    throw new SecurityGuardrailError(
      `Refusing live Spike 02D execution without explicit authorization flag "${SPIKE02D_LIVE_AUTH_FLAG}"`,
    );
  }
}

/**
 * Guarded CLI entry point for the authorized Technical Spike 02D live run:
 *   Arm 1: JUP -> USDC (90 planned, 100 arm cap)
 *   Arm 2: RAY -> USDC (90 planned, 100 arm cap)
 *   Shared atomic combined ceiling: 200 HTTP attempts (never reset).
 *
 * Strictly read-only, unauthenticated GET /swap/v2/order only.
 */
export async function executeAuthorizedSpike02DLiveRun(
  argv: readonly string[] = process.argv.slice(2),
): Promise<void> {
  assertExplicitLiveAuthFlag(argv);

  const dataDir = resolve(process.cwd(), "data");
  const combinedBudget = new AtomicHttpAttemptBudget(
    SPIKE02D_COMBINED_HARD_MAX_HTTP_ATTEMPTS,
  );

  console.log(
    `[SPIKE 02D LIVE] Starting authorized read-only run | Combined ceiling=${combinedBudget.hardMaxAttempts} | Sweeps/arm=${SPIKE02D_SWEEP_COUNT} | Cooldown>=${MIN_SEQUENTIAL_DELAY_MS}ms | Inter-sweep=${SPIKE02D_INTER_SWEEP_DELAY_MS}ms`,
  );

  // Arm 1: JUP -> USDC (first live request validates unauthenticated access)
  console.log("[SPIKE 02D LIVE] Launching Arm 1: JUP -> USDC...");
  const arm1 = await runSpike02DArm({
    pairId: "jup_usdc",
    sweepsPlanned: SPIKE02D_SWEEP_COUNT,
    hardMaxHttpAttempts: SPIKE02D_HARD_MAX_HTTP_ATTEMPTS_PER_ARM,
    sharedCombinedBudget: combinedBudget,
    minIntervalMs: MIN_SEQUENTIAL_DELAY_MS,
    interSweepDelayMs: SPIKE02D_INTER_SWEEP_DELAY_MS,
    allowLiveExecution: true,
    rawJsonOutputPath: resolve(dataDir, "spike02d_jup_quotes.json"),
    rawCsvOutputPath: resolve(dataDir, "spike02d_jup_quotes.csv"),
    bracketsJsonOutputPath: resolve(dataDir, "spike02d_jup_brackets.json"),
    bracketsCsvOutputPath: resolve(dataDir, "spike02d_jup_brackets.csv"),
  });

  console.log(
    `[SPIKE 02D LIVE] Arm 1 complete | run_id=${arm1.rawArtifact.run_id} | sweeps=${arm1.rawArtifact.sweeps_completed}/${arm1.rawArtifact.sweeps_planned} | attempts=${arm1.rawArtifact.total_http_attempts} | combined=${combinedBudget.used}/${combinedBudget.hardMaxAttempts} | abort=${arm1.rawArtifact.abort_reason ?? "none"}`,
  );
  console.log(
    `[SPIKE 02D LIVE] Arm 1 6-way counts: ${JSON.stringify(arm1.bracketsArtifact.routing_class_counts)}`,
  );

  if (
    arm1.rawArtifact.abort_reason === "auth_error_401_or_403" ||
    arm1.rawArtifact.abort_reason === "schema_or_security_anomaly" ||
    combinedBudget.remaining <= 0
  ) {
    console.error(
      `[SPIKE 02D LIVE] Stopping before Arm 2 due to Arm 1 halt condition: ${arm1.rawArtifact.abort_reason ?? "budget_exhausted"}`,
    );
    return;
  }

  // Enforce cooldown gap between Arm 1 completion and Arm 2 start.
  await defaultSleep(MIN_SEQUENTIAL_DELAY_MS);

  // Arm 2: RAY -> USDC
  console.log("[SPIKE 02D LIVE] Launching Arm 2: RAY -> USDC...");
  const arm2 = await runSpike02DArm({
    pairId: "ray_usdc",
    sweepsPlanned: SPIKE02D_SWEEP_COUNT,
    hardMaxHttpAttempts: SPIKE02D_HARD_MAX_HTTP_ATTEMPTS_PER_ARM,
    sharedCombinedBudget: combinedBudget,
    minIntervalMs: MIN_SEQUENTIAL_DELAY_MS,
    interSweepDelayMs: SPIKE02D_INTER_SWEEP_DELAY_MS,
    allowLiveExecution: true,
    rawJsonOutputPath: resolve(dataDir, "spike02d_ray_quotes.json"),
    rawCsvOutputPath: resolve(dataDir, "spike02d_ray_quotes.csv"),
    bracketsJsonOutputPath: resolve(dataDir, "spike02d_ray_brackets.json"),
    bracketsCsvOutputPath: resolve(dataDir, "spike02d_ray_brackets.csv"),
  });

  console.log(
    `[SPIKE 02D LIVE] Arm 2 complete | run_id=${arm2.rawArtifact.run_id} | sweeps=${arm2.rawArtifact.sweeps_completed}/${arm2.rawArtifact.sweeps_planned} | attempts=${arm2.rawArtifact.total_http_attempts} | combined=${combinedBudget.used}/${combinedBudget.hardMaxAttempts} | abort=${arm2.rawArtifact.abort_reason ?? "none"}`,
  );
  console.log(
    `[SPIKE 02D LIVE] Arm 2 6-way counts: ${JSON.stringify(arm2.bracketsArtifact.routing_class_counts)}`,
  );
  console.log(
    `[SPIKE 02D LIVE] Finished both arms cleanly | Total HTTP attempts=${combinedBudget.used}/${combinedBudget.hardMaxAttempts}`,
  );
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  executeAuthorizedSpike02DLiveRun().catch((err) => {
    console.error(
      `[SPIKE 02D LIVE] Fatal error: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  });
}
