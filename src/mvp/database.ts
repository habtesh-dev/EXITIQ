import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SecurityGuardrailError } from "../providers/jupiter.js";
import type { PerpsExitAssessmentResult } from "../perps/exit-engine.js";
import { PERPS_ASSESSMENT_SCHEMA_VERSION } from "../perps/phoenix.schema.js";
import {
  MvpAssessmentResultSchema,
  type MvpAssessmentHistorySummary,
  type MvpAssessmentResult,
  type MvpEvidenceLevel,
  type MvpScenarioProfile,
} from "./schema.js";
import type { Spike02DPairId } from "../schemas/spike02d.schema.js";

export const DEFAULT_MVP_DB_PATH = resolve(
  process.cwd(),
  "data/mvp/exitiq_mvp.sqlite",
);

export const DEFAULT_MAX_STORED_ASSESSMENTS = 250;
export const DEFAULT_SQLITE_BUSY_TIMEOUT_MS = 3_000;
export const CURRENT_SQLITE_SCHEMA_VERSION = 3;

const PROTECTED_SPIKE_DATA_NAMES = new Set<string>([
  "quotes.json",
  "quotes.csv",
  "spike02a_quotes.json",
  "spike02a_quotes.csv",
  "spike02a_brackets.json",
  "spike02a_brackets.csv",
  "spike02b_quotes.json",
  "spike02b_quotes.csv",
  "spike02b_brackets.json",
  "spike02b_brackets.csv",
  "spike02d_jup_quotes.json",
  "spike02d_jup_quotes.csv",
  "spike02d_jup_brackets.json",
  "spike02d_jup_brackets.csv",
  "spike02d_ray_quotes.json",
  "spike02d_ray_quotes.csv",
  "spike02d_ray_brackets.json",
  "spike02d_ray_brackets.csv",
]);

/**
 * Ensures the MVP SQLite database path can never collide with preserved Spike
 * 01 / 02A / 02B historical datasets.
 */
export function assertIsolatedMvpDbPath(dbPath: string): void {
  if (dbPath === ":memory:") {
    return;
  }
  const lowerName = basename(dbPath).toLowerCase();
  if (PROTECTED_SPIKE_DATA_NAMES.has(lowerName)) {
    throw new SecurityGuardrailError(
      `MVP database path "${dbPath}" conflicts with a preserved historical dataset`,
    );
  }
}

export interface MvpRepositoryOptions {
  /** Maximum retained simulated assessments (FIFO pruning keeps newest rows). */
  maxStoredAssessments?: number;
  /** SQLite busy_timeout in milliseconds. */
  busyTimeoutMs?: number;
}

export interface SavedPerpsAssessmentSummary {
  saved_id: string;
  saved_at_utc: string;
  storage_mode: "LOCAL_SQLITE_SNAPSHOTS";
  symbol: string;
  side: "long" | "short";
  notional_usd: number;
  leverage: number | null;
  mark_price: number;
  orderbook_slot: number;
  freshness_status: string;
  coverage_pct: number | null;
  total_friction_bps: number | null;
  total_friction_usd: number | null;
  spread_bps: number | null;
  top_3_share_pct: number | null;
  overall_verdict: string;
}

export interface SavedPerpsAssessmentRecord {
  schema_version: typeof PERPS_ASSESSMENT_SCHEMA_VERSION;
  saved_id: string;
  saved_at_utc: string;
  storage_mode: "LOCAL_SQLITE_SNAPSHOTS";
  is_saved_snapshot: true;
  assessment: PerpsExitAssessmentResult;
}

/**
 * Persistent SQLite assessment history store backed by Node's built-in
 * `node:sqlite` (`DatabaseSync`) using parameterized prepared statements only,
 * WAL journal mode (for file-backed DBs), busy_timeout, and deterministic FIFO
 * row retention bounding.
 */
export class MvpAssessmentRepository {
  private readonly db: DatabaseSync;
  private readonly dbPath: string;
  private readonly maxStoredAssessments: number;
  private readonly busyTimeoutMs: number;
  private journalMode = "memory";

  constructor(
    dbPath: string = DEFAULT_MVP_DB_PATH,
    options: MvpRepositoryOptions = {},
  ) {
    assertIsolatedMvpDbPath(dbPath);
    const maxStored =
      options.maxStoredAssessments ?? DEFAULT_MAX_STORED_ASSESSMENTS;
    if (!Number.isInteger(maxStored) || maxStored < 1) {
      throw new RangeError(
        `maxStoredAssessments must be a positive integer (got ${String(maxStored)})`,
      );
    }
    const busyTimeout =
      options.busyTimeoutMs ?? DEFAULT_SQLITE_BUSY_TIMEOUT_MS;
    if (!Number.isInteger(busyTimeout) || busyTimeout < 0) {
      throw new RangeError(
        `busyTimeoutMs must be a non-negative integer (got ${String(busyTimeout)})`,
      );
    }

    this.dbPath = dbPath;
    this.maxStoredAssessments = maxStored;
    this.busyTimeoutMs = busyTimeout;

    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.configurePragmas();
    this.initializeSchema();
  }

  private configurePragmas(): void {
    this.db.exec(`PRAGMA busy_timeout = ${this.busyTimeoutMs};`);
    if (this.dbPath !== ":memory:") {
      const row = this.db
        .prepare("PRAGMA journal_mode = WAL;")
        .get() as { journal_mode?: string } | undefined;
      this.journalMode = String(row?.journal_mode ?? "wal").toLowerCase();
      this.db.exec("PRAGMA synchronous = NORMAL;");
    } else {
      const row = this.db
        .prepare("PRAGMA journal_mode;")
        .get() as { journal_mode?: string } | undefined;
      this.journalMode = String(row?.journal_mode ?? "memory").toLowerCase();
    }
  }

  private initializeSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS assessments (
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

      CREATE INDEX IF NOT EXISTS idx_assessments_created_at
        ON assessments (created_at_utc DESC);

      CREATE INDEX IF NOT EXISTS idx_assessments_pair_id
        ON assessments (pair_id, created_at_utc DESC);

      CREATE TABLE IF NOT EXISTS perps_assessments (
        saved_id TEXT PRIMARY KEY,
        saved_at_utc TEXT NOT NULL,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL,
        notional_usd REAL NOT NULL,
        leverage REAL,
        mark_price REAL NOT NULL,
        orderbook_slot INTEGER NOT NULL,
        freshness_status TEXT NOT NULL,
        coverage_pct REAL,
        total_friction_bps REAL,
        total_friction_usd REAL,
        spread_bps REAL,
        top_3_share_pct REAL,
        overall_verdict TEXT NOT NULL,
        full_payload_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_perps_assessments_saved_at
        ON perps_assessments (saved_at_utc DESC);

      CREATE INDEX IF NOT EXISTS idx_perps_assessments_symbol
        ON perps_assessments (symbol, saved_at_utc DESC);
    `);
    this.runMigrations();
  }

  /**
   * Executes idempotent, atomic versioned SQLite migrations using `PRAGMA user_version`.
   *
   * - v1 -> v2: Removed legacy `NOT NULL` on `perps_assessments.top_3_share_pct`.
   * - v2 -> v3: Removes legacy `NOT NULL` constraints on `perps_assessments.coverage_pct`
   *   and `perps_assessments.leverage` (as well as `top_3_share_pct` when upgrading
   *   directly from v1/v0) via a single transactional create-copy-drop-rename rebuild,
   *   preserving all existing rows, IDs, timestamps, numeric values, and indexes.
   */
  private runMigrations(): void {
    const version = this.getSchemaVersion();
    const needsPerpsNullableRebuild = this.hasLegacyPerpsNotNullColumns();
    if (
      version >= CURRENT_SQLITE_SCHEMA_VERSION &&
      !needsPerpsNullableRebuild
    ) {
      return;
    }

    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (this.hasLegacyPerpsNotNullColumns()) {
        this.db.exec(`
          CREATE TABLE perps_assessments__migrated_v3 (
            saved_id TEXT PRIMARY KEY,
            saved_at_utc TEXT NOT NULL,
            symbol TEXT NOT NULL,
            side TEXT NOT NULL,
            notional_usd REAL NOT NULL,
            leverage REAL,
            mark_price REAL NOT NULL,
            orderbook_slot INTEGER NOT NULL,
            freshness_status TEXT NOT NULL,
            coverage_pct REAL,
            total_friction_bps REAL,
            total_friction_usd REAL,
            spread_bps REAL,
            top_3_share_pct REAL,
            overall_verdict TEXT NOT NULL,
            full_payload_json TEXT NOT NULL
          );

          INSERT INTO perps_assessments__migrated_v3 (
            saved_id,
            saved_at_utc,
            symbol,
            side,
            notional_usd,
            leverage,
            mark_price,
            orderbook_slot,
            freshness_status,
            coverage_pct,
            total_friction_bps,
            total_friction_usd,
            spread_bps,
            top_3_share_pct,
            overall_verdict,
            full_payload_json
          )
          SELECT
            saved_id,
            saved_at_utc,
            symbol,
            side,
            notional_usd,
            leverage,
            mark_price,
            orderbook_slot,
            freshness_status,
            coverage_pct,
            total_friction_bps,
            total_friction_usd,
            spread_bps,
            top_3_share_pct,
            overall_verdict,
            full_payload_json
          FROM perps_assessments;

          DROP TABLE perps_assessments;

          ALTER TABLE perps_assessments__migrated_v3
            RENAME TO perps_assessments;

          CREATE INDEX IF NOT EXISTS idx_perps_assessments_saved_at
            ON perps_assessments (saved_at_utc DESC);

          CREATE INDEX IF NOT EXISTS idx_perps_assessments_symbol
            ON perps_assessments (symbol, saved_at_utc DESC);
        `);
      }

      this.db.exec(`PRAGMA user_version = ${CURRENT_SQLITE_SCHEMA_VERSION};`);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private hasLegacyPerpsNotNullColumns(): boolean {
    const columns = this.db
      .prepare("PRAGMA table_info(perps_assessments);")
      .all() as Array<{ name?: string; notnull?: number }>;
    const nullableTargets = new Set([
      "top_3_share_pct",
      "coverage_pct",
      "leverage",
    ]);
    return columns.some(
      (col) =>
        col.name !== undefined &&
        nullableTargets.has(col.name) &&
        Number(col.notnull ?? 0) === 1,
    );
  }

  public getSchemaVersion(): number {
    const row = this.db.prepare("PRAGMA user_version;").get() as
      | { user_version?: number }
      | undefined;
    return Number(row?.user_version ?? 0);
  }

  public saveAssessment(assessment: MvpAssessmentResult): void {
    const validated = MvpAssessmentResultSchema.parse(assessment);
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO assessments (
        assessment_id,
        created_at_utc,
        data_source_mode,
        is_simulated,
        pair_id,
        input_symbol,
        output_symbol,
        target_size_human,
        target_size_base_units,
        approx_target_notional_usdc,
        scenario_profile,
        evidence_level,
        primary_display_stratum,
        primary_display_median_bps,
        target_brackets_strict_valid,
        target_brackets_diagnostic_switched,
        target_brackets_excluded_or_quarantined,
        full_payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.db.exec("BEGIN IMMEDIATE");
    try {
      stmt.run(
        validated.assessment_id,
        validated.assessment_timestamp_utc,
        validated.data_source_mode,
        1,
        validated.pair.pair_id,
        validated.pair.input_symbol,
        validated.pair.output_symbol,
        validated.position.target_size_human,
        validated.position.target_size_base_units,
        validated.position.approx_target_notional_usdc,
        validated.scenario_profile,
        validated.evidence_quality.evidence_level,
        validated.sensitivity_measurement.primary_display_stratum,
        validated.sensitivity_measurement.primary_display_median_bps,
        validated.counts_and_exclusions.target_brackets_strict_valid,
        validated.counts_and_exclusions.target_brackets_diagnostic_switched,
        validated.counts_and_exclusions.target_brackets_excluded_or_quarantined,
        JSON.stringify(validated),
      );
      this.pruneOverflowLocked();
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private pruneOverflowLocked(): void {
    this.db
      .prepare(
        `DELETE FROM assessments
         WHERE assessment_id NOT IN (
           SELECT assessment_id
           FROM assessments
           ORDER BY created_at_utc DESC, rowid DESC
           LIMIT ?
         )`,
      )
      .run(this.maxStoredAssessments);
  }

  public getMaxStoredAssessments(): number {
    return this.maxStoredAssessments;
  }

  public getJournalMode(): string {
    return this.journalMode;
  }

  public getBusyTimeoutMs(): number {
    return this.busyTimeoutMs;
  }

  public listAssessments(options?: {
    limit?: number;
    pairId?: Spike02DPairId;
  }): MvpAssessmentHistorySummary[] {
    const limit = Math.min(Math.max(1, options?.limit ?? 50), 200);
    const rows = options?.pairId
      ? (this.db
          .prepare(
            `SELECT
              assessment_id,
              created_at_utc,
              data_source_mode,
              pair_id,
              input_symbol,
              output_symbol,
              target_size_human,
              target_size_base_units,
              approx_target_notional_usdc,
              scenario_profile,
              evidence_level,
              primary_display_stratum,
              primary_display_median_bps,
              target_brackets_strict_valid,
              target_brackets_diagnostic_switched,
              target_brackets_excluded_or_quarantined
            FROM assessments
            WHERE pair_id = ?
            ORDER BY created_at_utc DESC, rowid DESC
            LIMIT ?`,
          )
          .all(options.pairId, limit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            `SELECT
              assessment_id,
              created_at_utc,
              data_source_mode,
              pair_id,
              input_symbol,
              output_symbol,
              target_size_human,
              target_size_base_units,
              approx_target_notional_usdc,
              scenario_profile,
              evidence_level,
              primary_display_stratum,
              primary_display_median_bps,
              target_brackets_strict_valid,
              target_brackets_diagnostic_switched,
              target_brackets_excluded_or_quarantined
            FROM assessments
            ORDER BY created_at_utc DESC, rowid DESC
            LIMIT ?`,
          )
          .all(limit) as Array<Record<string, unknown>>);

    return rows.map((row) => ({
      assessment_id: String(row.assessment_id),
      created_at_utc: String(row.created_at_utc),
      data_source_mode: "SIMULATED_MOCK_DATA" as const,
      is_simulated: true as const,
      pair_id: String(row.pair_id) as Spike02DPairId,
      input_symbol: String(row.input_symbol),
      output_symbol: "USDC" as const,
      target_size_human: String(row.target_size_human),
      target_size_base_units: String(row.target_size_base_units),
      approx_target_notional_usdc: String(row.approx_target_notional_usdc),
      scenario_profile: String(row.scenario_profile) as MvpScenarioProfile,
      evidence_level: String(row.evidence_level) as MvpEvidenceLevel,
      primary_display_stratum: String(row.primary_display_stratum),
      primary_display_median_bps:
        row.primary_display_median_bps !== null &&
        row.primary_display_median_bps !== undefined
          ? String(row.primary_display_median_bps)
          : null,
      target_brackets_strict_valid: Number(row.target_brackets_strict_valid),
      target_brackets_diagnostic_switched: Number(
        row.target_brackets_diagnostic_switched,
      ),
      target_brackets_excluded_or_quarantined: Number(
        row.target_brackets_excluded_or_quarantined,
      ),
    }));
  }

  public getAssessmentById(assessmentId: string): MvpAssessmentResult | null {
    const row = this.db
      .prepare(
        `SELECT full_payload_json FROM assessments WHERE assessment_id = ?`,
      )
      .get(assessmentId) as { full_payload_json?: string } | undefined;

    if (!row?.full_payload_json) {
      return null;
    }

    const parsed: unknown = JSON.parse(row.full_payload_json);
    return MvpAssessmentResultSchema.parse(parsed);
  }

  public countAssessments(): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM assessments`)
      .get() as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  public savePerpsAssessment(
    assessment: PerpsExitAssessmentResult,
  ): SavedPerpsAssessmentSummary {
    const rawMarkPrice = assessment.market_context.mark_price;
    if (
      rawMarkPrice === null ||
      !Number.isFinite(rawMarkPrice) ||
      rawMarkPrice <= 0
    ) {
      throw new RangeError(
        "Cannot persist Perps assessment with unavailable or non-finite mark_price",
      );
    }
    const savedId = randomUUID();
    const savedAtUtc = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO perps_assessments (
        saved_id,
        saved_at_utc,
        symbol,
        side,
        notional_usd,
        leverage,
        mark_price,
        orderbook_slot,
        freshness_status,
        coverage_pct,
        total_friction_bps,
        total_friction_usd,
        spread_bps,
        top_3_share_pct,
        overall_verdict,
        full_payload_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.db.exec("BEGIN IMMEDIATE");
    try {
      stmt.run(
        savedId,
        savedAtUtc,
        assessment.market_context.symbol,
        assessment.position.side,
        assessment.position.notional_usd,
        assessment.position.implied_leverage,
        rawMarkPrice,
        assessment.market_context.orderbook_slot,
        assessment.data_freshness.freshness_status,
        assessment.exit_execution_estimate.coverage_pct,
        assessment.exit_execution_estimate.total_estimated_exit_friction_bps,
        assessment.exit_execution_estimate.total_estimated_exit_friction_usd,
        assessment.market_context.spread_bps,
        assessment.orderbook_concentration.top_3_levels_share_pct,
        assessment.resilience_assessment.overall_liquidity_verdict,
        JSON.stringify(assessment, (_key, value: unknown) =>
          typeof value === "number" && !Number.isFinite(value) ? null : value,
        ),
      );
      this.db
        .prepare(
          `DELETE FROM perps_assessments
           WHERE saved_id NOT IN (
             SELECT saved_id
             FROM perps_assessments
             ORDER BY saved_at_utc DESC, rowid DESC
             LIMIT ?
           )`,
        )
        .run(this.maxStoredAssessments);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    return {
      saved_id: savedId,
      saved_at_utc: savedAtUtc,
      storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
      symbol: assessment.market_context.symbol,
      side: assessment.position.side,
      notional_usd: assessment.position.notional_usd,
      leverage: assessment.position.implied_leverage,
      mark_price: rawMarkPrice,
      orderbook_slot: assessment.market_context.orderbook_slot,
      freshness_status: assessment.data_freshness.freshness_status,
      coverage_pct: assessment.exit_execution_estimate.coverage_pct,
      total_friction_bps:
        assessment.exit_execution_estimate.total_estimated_exit_friction_bps,
      total_friction_usd:
        assessment.exit_execution_estimate.total_estimated_exit_friction_usd,
      spread_bps: assessment.market_context.spread_bps,
      top_3_share_pct: assessment.orderbook_concentration.top_3_levels_share_pct,
      overall_verdict: assessment.resilience_assessment.overall_liquidity_verdict,
    };
  }

  public listPerpsAssessments(options?: {
    limit?: number;
    symbol?: string;
  }): SavedPerpsAssessmentSummary[] {
    const limit = Math.min(Math.max(1, options?.limit ?? 50), 200);
    const rows = options?.symbol
      ? (this.db
          .prepare(
            `SELECT
              saved_id,
              saved_at_utc,
              symbol,
              side,
              notional_usd,
              leverage,
              mark_price,
              orderbook_slot,
              freshness_status,
              coverage_pct,
              total_friction_bps,
              total_friction_usd,
              spread_bps,
              top_3_share_pct,
              overall_verdict
            FROM perps_assessments
            WHERE symbol = ?
            ORDER BY saved_at_utc DESC, rowid DESC
            LIMIT ?`,
          )
          .all(options.symbol, limit) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            `SELECT
              saved_id,
              saved_at_utc,
              symbol,
              side,
              notional_usd,
              leverage,
              mark_price,
              orderbook_slot,
              freshness_status,
              coverage_pct,
              total_friction_bps,
              total_friction_usd,
              spread_bps,
              top_3_share_pct,
              overall_verdict
            FROM perps_assessments
            ORDER BY saved_at_utc DESC, rowid DESC
            LIMIT ?`,
          )
          .all(limit) as Array<Record<string, unknown>>);

    return rows.map((row) => ({
      saved_id: String(row.saved_id),
      saved_at_utc: String(row.saved_at_utc),
      storage_mode: "LOCAL_SQLITE_SNAPSHOTS" as const,
      symbol: String(row.symbol),
      side: row.side === "short" ? ("short" as const) : ("long" as const),
      notional_usd: Number(row.notional_usd),
      leverage:
        row.leverage !== null && row.leverage !== undefined
          ? Number(row.leverage)
          : null,
      mark_price: Number(row.mark_price),
      orderbook_slot: Number(row.orderbook_slot),
      freshness_status: String(row.freshness_status),
      coverage_pct:
        row.coverage_pct !== null && row.coverage_pct !== undefined
          ? Number(row.coverage_pct)
          : null,
      total_friction_bps:
        row.total_friction_bps !== null && row.total_friction_bps !== undefined
          ? Number(row.total_friction_bps)
          : null,
      total_friction_usd:
        row.total_friction_usd !== null && row.total_friction_usd !== undefined
          ? Number(row.total_friction_usd)
          : null,
      spread_bps:
        row.spread_bps !== null && row.spread_bps !== undefined
          ? Number(row.spread_bps)
          : null,
      top_3_share_pct:
        row.top_3_share_pct !== null && row.top_3_share_pct !== undefined
          ? Number(row.top_3_share_pct)
          : null,
      overall_verdict: String(row.overall_verdict),
    }));
  }

  public getPerpsAssessmentById(
    savedId: string,
  ): SavedPerpsAssessmentRecord | null {
    const row = this.db
      .prepare(
        `SELECT saved_id, saved_at_utc, full_payload_json FROM perps_assessments WHERE saved_id = ?`,
      )
      .get(savedId) as
      | { saved_id?: string; saved_at_utc?: string; full_payload_json?: string }
      | undefined;

    if (!row?.full_payload_json || !row.saved_id || !row.saved_at_utc) {
      return null;
    }

    const parsed = JSON.parse(row.full_payload_json) as PerpsExitAssessmentResult;
    return {
      schema_version: PERPS_ASSESSMENT_SCHEMA_VERSION,
      saved_id: String(row.saved_id),
      saved_at_utc: String(row.saved_at_utc),
      storage_mode: "LOCAL_SQLITE_SNAPSHOTS",
      is_saved_snapshot: true,
      assessment: parsed,
    };
  }

  public close(): void {
    this.db.close();
  }
}
