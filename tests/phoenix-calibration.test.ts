import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_LIVE_HTTP_ATTEMPTS,
  DEFAULT_LIVE_POLLS,
  MAX_LIVE_HTTP_ATTEMPTS,
  MAX_LIVE_POLLS,
  assertExplicitSpike02ELiveAuthFlag,
  assertIsolatedSpike02EOutputPath,
  classifyNotionalBucket,
  collectProspectivePhoenixCalibrationRun,
  computeBucketStatistics,
  deduplicateAndGroupPhoenixFillPolls,
  deduplicateAndGroupPhoenixFills,
  estimateClockOffsetFromProbes,
  neutralizeCsvFormulaString,
  parseAuthorizedSpike02ECliArgs,
  roundPositiveMetric,
  runProspectiveCalibrationEngine,
  serializeSpike02EArtifactToJson,
  serializeSpike02EPairsToCsv,
} from "../src/experiments/phoenix-fill-calibration.js";
import { walkOrderBookForClose } from "../src/perps/exit-engine.js";
import type { PhoenixTransport } from "../src/perps/phoenix-client.js";
import type { PhoenixFillRecord } from "../src/perps/phoenix.schema.js";
import { SecurityGuardrailError } from "../src/providers/jupiter.js";
import {
  SPIKE02E_CSV_COLUMNS,
  SPIKE02E_CSV_COLUMN_COUNT,
  SPIKE02E_LIVE_AUTH_FLAG,
  SPIKE02E_MIN_CLOCK_UNCERTAINTY_MS,
  SPIKE02E_MIN_SAMPLE_SUFFICIENCY_N,
  SPIKE02E_PERMITTED_CSV_FILENAME,
  SPIKE02E_PERMITTED_JSON_FILENAME,
  Spike02ECalibrationArtifactSchema,
  Spike02ERawL2SnapshotSchema,
  parseRfc4180Csv,
  validateSpike02ECsvArtifact,
  type Spike02EClockOffsetProbe,
  type Spike02EMarketMetadata,
  type Spike02ERawL2Snapshot,
} from "../src/schemas/spike02e.schema.js";

const PROJECT_ROOT = resolve(process.cwd());
const DATA_DIR = resolve(PROJECT_ROOT, "data");

const BASE_RUN_ID = "11111111-2222-4333-8444-555555555555";
const T0_MS = Date.parse("2026-06-01T12:00:00.000Z");

const SOL_MARKET: Spike02EMarketMetadata = {
  symbol: "SOL",
  name: "Solana",
  asset_class: "crypto",
  taker_fee_rate: 0.00035,
  tick_size: 0.01,
  base_lots_decimals: 2,
};

function makeProbe(params: {
  id?: string;
  reqStartMs: number;
  rttMs: number;
  deltaClockMs: number;
}): Spike02EClockOffsetProbe {
  const respMs = params.reqStartMs + params.rttMs;
  const localMidMs = params.reqStartMs + params.rttMs / 2;
  const serverMs = Math.round(localMidMs + params.deltaClockMs);
  return {
    probe_id: params.id ?? "probe-1",
    symbol: "SOL",
    source_endpoint: "/v1/market/SOL/stats/latest",
    request_started_at_utc: new Date(params.reqStartMs).toISOString(),
    response_received_at_utc: new Date(respMs).toISOString(),
    request_started_ms: params.reqStartMs,
    response_received_ms: respMs,
    local_midpoint_ms: localMidMs,
    rtt_ms: params.rttMs,
    phoenix_server_timestamp_ms: serverMs,
    phoenix_server_timestamp_utc: new Date(serverMs).toISOString(),
    estimated_delta_clock_ms: serverMs - localMidMs,
  };
}

function makeSnapshot(params: {
  id: string;
  slot: number;
  reqStartMs: number;
  rttMs?: number;
  mid?: number;
  bids?: Array<[number, number]>;
  asks?: Array<[number, number]>;
  integrity?: Spike02ERawL2Snapshot["book_integrity_status"];
}): Spike02ERawL2Snapshot {
  const rtt = params.rttMs ?? 40;
  const respMs = params.reqStartMs + rtt;
  const mid = params.mid ?? 100;
  const bids: Array<[number, number]> = params.bids ?? [
    [Number((mid - 0.05).toFixed(4)), 100],
    [Number((mid - 0.15).toFixed(4)), 500],
    [Number((mid - 0.5).toFixed(4)), 2000],
  ];
  const asks: Array<[number, number]> = params.asks ?? [
    [Number((mid + 0.05).toFixed(4)), 100],
    [Number((mid + 0.15).toFixed(4)), 500],
    [Number((mid + 0.5).toFixed(4)), 2000],
  ];
  const integrity = params.integrity ?? "NORMAL";
  return {
    snapshot_id: params.id,
    symbol: "SOL",
    slot: params.slot,
    request_started_at_utc: new Date(params.reqStartMs).toISOString(),
    response_received_at_utc: new Date(respMs).toISOString(),
    request_started_ms: params.reqStartMs,
    response_received_ms: respMs,
    request_duration_ms: rtt,
    book_integrity_status: integrity,
    best_bid: integrity === "EMPTY" ? null : bids[0]![0],
    best_ask: integrity === "EMPTY" ? null : asks[0]![0],
    mid_price:
      integrity === "NORMAL" ? mid : null,
    discarded_invalid_levels_count: integrity === "DEGRADED_SANITIZED" ? 1 : 0,
    duplicate_overflow_detected: false,
    bids,
    asks,
  };
}

function makeFill(params: {
  txSig: string;
  baseQty: string;
  quoteQty: string;
  price: string;
  tsMs: number;
  instructionType?: string;
  symbol?: string;
}): PhoenixFillRecord {
  return {
    marketSymbol: params.symbol ?? "SOL",
    baseQty: params.baseQty,
    quoteQty: params.quoteQty,
    price: params.price,
    timestamp: new Date(params.tsMs).toISOString(),
    transactionSignature: params.txSig,
    instructionType: params.instructionType ?? "PlaceMarketOrder",
  };
}

function hashDataDirectory(): Record<string, string> {
  const files = readdirSync(DATA_DIR).sort();
  const hashes: Record<string, string> = {};
  for (const name of files) {
    const full = join(DATA_DIR, name);
    try {
      const buf = readFileSync(full);
      hashes[name] = createHash("sha256").update(buf).digest("hex");
    } catch {
      // Skip subdirectories like data/mvp if present
    }
  }
  return hashes;
}

describe("EXITIQ M5-C (Spike 02E) — Offline Prospective Paired Book-to-Fill Calibration Engine", () => {
  it("enforces explicit CLI authorization, output-path isolation, and preserves all 18 protected datasets byte-for-byte", async () => {
    const beforeHashes = hashDataDirectory();
    expect(Object.keys(beforeHashes).length).toBeGreaterThanOrEqual(18);

    // 1. CLI auth flag strictly required
    expect(() => assertExplicitSpike02ELiveAuthFlag([])).toThrow(
      SecurityGuardrailError,
    );
    expect(() =>
      assertExplicitSpike02ELiveAuthFlag(["--symbol=SOL"]),
    ).toThrow(SecurityGuardrailError);
    expect(() =>
      assertExplicitSpike02ELiveAuthFlag([SPIKE02E_LIVE_AUTH_FLAG]),
    ).not.toThrow();

    // 2. Collector refuses execution without allowLiveExecution=true (0 network calls)
    let transportCalls = 0;
    const spyTransport: PhoenixTransport = async () => {
      transportCalls += 1;
      throw new Error("Transport must never be called when unauthorized");
    };
    await expect(
      collectProspectivePhoenixCalibrationRun({
        symbol: "SOL",
        allowLiveExecution: false,
        snapshotPollCount: 2,
        hardMaxHttpAttempts: 10,
        transport: spyTransport,
      }),
    ).rejects.toThrow(SecurityGuardrailError);
    expect(transportCalls).toBe(0);

    // 3. Output-path isolation blocks every protected Spike 01–02D filename, SQLite DB, and Phase 2 report
    const forbiddenPaths = [
      "data/quotes.json",
      "data/quotes.csv",
      "data/spike02a_quotes.json",
      "data/spike02a_quotes.csv",
      "data/spike02a_brackets.json",
      "data/spike02a_brackets.csv",
      "data/spike02b_quotes.json",
      "data/spike02b_quotes.csv",
      "data/spike02b_brackets.json",
      "data/spike02b_brackets.csv",
      "data/spike02d_jup_quotes.json",
      "data/spike02d_jup_quotes.csv",
      "data/spike02d_jup_brackets.json",
      "data/spike02d_jup_brackets.csv",
      "data/spike02d_ray_quotes.json",
      "data/spike02d_ray_quotes.csv",
      "data/spike02d_ray_brackets.json",
      "data/spike02d_ray_brackets.csv",
      "data/mvp/exitiq_mvp.sqlite",
      "data/mvp/exitiq_mvp.sqlite-wal",
      "data/mvp/exitiq_mvp.sqlite-shm",
      "data/custom.db",
      "reports/TECHNICAL_SPIKE_02E_CALIBRATION_RESULTS.md",
      "data/arbitrary_other.json",
      "",
    ];
    for (const p of forbiddenPaths) {
      expect(() => assertIsolatedSpike02EOutputPath(p), p).toThrow(
        SecurityGuardrailError,
      );
    }

    // Only the exact permitted basenames pass
    expect(() =>
      assertIsolatedSpike02EOutputPath(
        resolve(DATA_DIR, SPIKE02E_PERMITTED_JSON_FILENAME),
      ),
    ).not.toThrow();
    expect(() =>
      assertIsolatedSpike02EOutputPath(
        resolve(DATA_DIR, SPIKE02E_PERMITTED_CSV_FILENAME),
      ),
    ).not.toThrow();

    // Confirm zero mutations to protected data/ files
    const afterHashes = hashDataDirectory();
    expect(afterHashes).toEqual(beforeHashes);
  });

  it("estimates clock offset accurately, enforces >= 250 ms uncertainty guard, and fails closed on missing or inconsistent probes", () => {
    // 1. Missing probes -> fails closed (never falls back to delta_clock = 0)
    const noProbes = estimateClockOffsetFromProbes([]);
    expect(noProbes.available).toBe(false);
    expect(noProbes.status).toBe("UNAVAILABLE_NO_PROBES");
    expect(noProbes.delta_clock_ms).toBeNull();
    expect(noProbes.uncertainty_guard_ms).toBeNull();

    // 2. Consistent probes with small RTT -> applies minimum 250 ms uncertainty floor
    const tightProbes = [
      makeProbe({ id: "p1", reqStartMs: T0_MS, rttMs: 40, deltaClockMs: 1_000 }),
      makeProbe({
        id: "p2",
        reqStartMs: T0_MS + 10_000,
        rttMs: 60,
        deltaClockMs: 1_020,
      }),
    ];
    const tightCal = estimateClockOffsetFromProbes(tightProbes);
    expect(tightCal.available).toBe(true);
    expect(tightCal.status).toBe("VALID");
    expect(tightCal.delta_clock_ms).toBe(1_010);
    expect(tightCal.probe_half_range_ms).toBe(10);
    expect(tightCal.max_half_rtt_ms).toBe(30);
    expect(tightCal.uncertainty_guard_ms).toBe(
      SPIKE02E_MIN_CLOCK_UNCERTAINTY_MS,
    );

    // 3. Larger RTT + half-range exceeds 250 ms floor -> uses exact ceil(halfRange + maxHalfRtt)
    const wideProbes = [
      makeProbe({ id: "p1", reqStartMs: T0_MS, rttMs: 400, deltaClockMs: -500 }),
      makeProbe({
        id: "p2",
        reqStartMs: T0_MS + 10_000,
        rttMs: 200,
        deltaClockMs: -200,
      }),
    ];
    const wideCal = estimateClockOffsetFromProbes(wideProbes);
    expect(wideCal.available).toBe(true);
    expect(wideCal.delta_clock_ms).toBe(-350);
    expect(wideCal.probe_half_range_ms).toBe(150);
    expect(wideCal.max_half_rtt_ms).toBe(200);
    expect(wideCal.uncertainty_guard_ms).toBe(350); // 150 + 200

    // 4. Inconsistent probes (spread > 5,000 ms) -> fails closed
    const badProbes = [
      makeProbe({ id: "p1", reqStartMs: T0_MS, rttMs: 40, deltaClockMs: 0 }),
      makeProbe({
        id: "p2",
        reqStartMs: T0_MS + 10_000,
        rttMs: 40,
        deltaClockMs: 6_500,
      }),
    ];
    const inconsistent = estimateClockOffsetFromProbes(badProbes);
    expect(inconsistent.available).toBe(false);
    expect(inconsistent.status).toBe("UNAVAILABLE_INCONSISTENT_PROBES");
    expect(inconsistent.delta_clock_ms).toBeNull();

    // Engine refuses to pair any fill when clock probes are missing
    const noClockArtifact = runProspectiveCalibrationEngine({
      runId: BASE_RUN_ID,
      startedAtUtc: new Date(T0_MS).toISOString(),
      finishedAtUtc: new Date(T0_MS + 5_000).toISOString(),
      market: SOL_MARKET,
      clockProbes: [],
      snapshots: [
        makeSnapshot({ id: "s1", slot: 100, reqStartMs: T0_MS }),
        makeSnapshot({ id: "s2", slot: 104, reqStartMs: T0_MS + 1_500 }),
      ],
      rawFills: [
        makeFill({
          txSig: "tx-noclock",
          baseQty: "-10",
          quoteQty: "999.5",
          price: "99.95",
          tsMs: T0_MS + 800,
        }),
      ],
    });
    expect(noClockArtifact.strict_paired_observations).toHaveLength(0);
    expect(noClockArtifact.quarantined_and_excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          transaction_signature: "tx-noclock",
          reason_code: "EXCLUDED_CLOCK_OFFSET_UNAVAILABLE",
        }),
      ]),
    );
  });

  it("enforces strict slot advancement, look-ahead guard boundaries, bracket span, mid drift, and NORMAL book integrity", () => {
    const deltaClockMs = 1_000; // Phoenix clock is +1,000 ms ahead of local UTC
    const probes = [
      makeProbe({ id: "p1", reqStartMs: T0_MS - 1_000, rttMs: 40, deltaClockMs }),
      makeProbe({ id: "p2", reqStartMs: T0_MS + 30_000, rttMs: 40, deltaClockMs }),
    ];
    // u_clock = 250 ms

    // Bracket 0 (VALID): s1 recv=T0+40 -> lowerBound = T0+1040+250 = T0+1290
    //                    s2 start=T0+1540 -> upperBound = T0+2540-250 = T0+2290 (span=1500ms)
    // Bracket 1 (LOOK-AHEAD / AMBIGUOUS): s2->s3 where fill sits 1ms inside guard band
    // Bracket 2 (SLOT NOT ADVANCING): s3(slot 200) -> s4(slot 200)
    // Bracket 3 (CROSSED BOOK): s4 -> s5 (crossed)
    // Bracket 4 (HIGH MID DRIFT > 15 bps): s6 (mid 100) -> s7 (mid 100.30 = 30 bps)
    // Bracket 5 (STALE SPAN > 2500 ms): s7 recv=T0+12040 -> s8 start=T0+15500 (span=3460ms)
    const snapshots: Spike02ERawL2Snapshot[] = [
      makeSnapshot({ id: "s1", slot: 100, reqStartMs: T0_MS, rttMs: 40, mid: 100 }),
      makeSnapshot({ id: "s2", slot: 104, reqStartMs: T0_MS + 1_540, rttMs: 40, mid: 100.05 }), // 5 bps drift
      makeSnapshot({ id: "s3", slot: 200, reqStartMs: T0_MS + 3_100, rttMs: 40, mid: 100.05 }),
      makeSnapshot({ id: "s4", slot: 200, reqStartMs: T0_MS + 4_600, rttMs: 40, mid: 100.05 }),
      makeSnapshot({
        id: "s5",
        slot: 205,
        reqStartMs: T0_MS + 6_100,
        rttMs: 40,
        mid: 100.05,
        integrity: "CROSSED_OR_LOCKED",
      }),
      makeSnapshot({ id: "s6", slot: 210, reqStartMs: T0_MS + 9_000, rttMs: 40, mid: 100 }),
      makeSnapshot({ id: "s7", slot: 215, reqStartMs: T0_MS + 10_500, rttMs: 40, mid: 100.3 }), // 30 bps drift
      makeSnapshot({ id: "s8", slot: 225, reqStartMs: T0_MS + 14_000, rttMs: 40, mid: 100.3 }), // 3460 ms span
    ];

    const fills: PhoenixFillRecord[] = [
      // Exact boundary valid fill in Bracket 0 (t = lowerBound = T0 + 1290)
      makeFill({
        txSig: "tx-valid-boundary",
        baseQty: "-50",
        quoteQty: "4997.5",
        price: "99.95",
        tsMs: T0_MS + 1_290,
      }),
      // 1ms AFTER upperBound of Bracket 1 (s3 start=T0+3100 => strictEnd=T0+3850; fill at T0+3851 -> ambiguous!)
      // Outside Bracket 0 broadEnd (T0+2830), so it does not contaminate Bracket 0.
      makeFill({
        txSig: "tx-ambiguous-guard",
        baseQty: "-10",
        quoteQty: "999.5",
        price: "99.95",
        tsMs: T0_MS + 3_851,
      }),
      // Inside Bracket 2 (slot 200 -> 200, non-advancing)
      makeFill({
        txSig: "tx-same-slot",
        baseQty: "-10",
        quoteQty: "999.5",
        price: "99.95",
        tsMs: T0_MS + 4_900,
      }),
      // Inside Bracket 3 (post snapshot crossed)
      makeFill({
        txSig: "tx-crossed-book",
        baseQty: "-10",
        quoteQty: "999.5",
        price: "99.95",
        tsMs: T0_MS + 6_400,
      }),
      // Inside Bracket 4 (30 bps mid drift > 15 bps)
      makeFill({
        txSig: "tx-high-drift",
        baseQty: "-10",
        quoteQty: "999.5",
        price: "99.95",
        tsMs: T0_MS + 10_800,
      }),
      // Inside Bracket 5 (3460 ms span > 2500 ms)
      makeFill({
        txSig: "tx-stale-span",
        baseQty: "-10",
        quoteQty: "999.5",
        price: "99.95",
        tsMs: T0_MS + 12_500,
      }),
      // Outside all snapshots (retrospective past fill -> never paired!)
      makeFill({
        txSig: "tx-retrospective-past",
        baseQty: "-10",
        quoteQty: "999.5",
        price: "99.95",
        tsMs: T0_MS - 60_000,
      }),
    ];

    const artifact = runProspectiveCalibrationEngine({
      runId: BASE_RUN_ID,
      startedAtUtc: new Date(T0_MS).toISOString(),
      finishedAtUtc: new Date(T0_MS + 20_000).toISOString(),
      market: SOL_MARKET,
      clockProbes: probes,
      snapshots,
      rawFills: fills,
    });

    expect(artifact.strict_paired_observations).toHaveLength(1);
    expect(artifact.strict_paired_observations[0]!.transaction_signature).toBe(
      "tx-valid-boundary",
    );

    const reasonsByTx = new Map(
      artifact.quarantined_and_excluded.map((r) => [
        r.transaction_signature,
        r.reason_code,
      ]),
    );
    expect(reasonsByTx.get("tx-ambiguous-guard")).toBe(
      "EXCLUDED_CAUSALLY_AMBIGUOUS_TIMING",
    );
    expect(reasonsByTx.get("tx-same-slot")).toBe("EXCLUDED_SLOT_NOT_ADVANCING");
    expect(reasonsByTx.get("tx-crossed-book")).toBe(
      "EXCLUDED_DEGRADED_OR_CROSSED_BOOK",
    );
    expect(reasonsByTx.get("tx-high-drift")).toBe("EXCLUDED_HIGH_MID_DRIFT");
    expect(reasonsByTx.get("tx-stale-span")).toBe("EXCLUDED_STALE_BRACKET_SPAN");
    expect(reasonsByTx.get("tx-retrospective-past")).toBe(
      "EXCLUDED_NO_BRACKETING_SNAPSHOTS",
    );
  });

  it("deduplicates 6-tuples, aggregates multi-fill tx VWAP, enforces empirical direction, rejects mixed/invalid rows, and quarantines collisions", () => {
    const probes = [
      makeProbe({ id: "p1", reqStartMs: T0_MS, rttMs: 40, deltaClockMs: 0 }),
    ];

    // 1. Overlapping-poll deduplication + multi-fill aggregation + invalid row rejection
    const dupRow = makeFill({
      txSig: "tx-multi-sell",
      baseQty: "-100",
      quoteQty: "9995",
      price: "99.95",
      tsMs: T0_MS + 800,
    });
    const grouped = deduplicateAndGroupPhoenixFillPolls(
      [
        [
          dupRow,
          makeFill({
            txSig: "tx-multi-sell",
            baseQty: "-100",
            quoteQty: "9985",
            price: "99.85",
            tsMs: T0_MS + 800,
          }),
          // Mixed-direction tx -> rejected
          makeFill({
            txSig: "tx-mixed",
            baseQty: "-5",
            quoteQty: "500",
            price: "100",
            tsMs: T0_MS + 900,
          }),
          makeFill({
            txSig: "tx-mixed",
            baseQty: "5",
            quoteQty: "-500",
            price: "100",
            tsMs: T0_MS + 900,
          }),
          // Zero baseQty -> invalid
          makeFill({
            txSig: "tx-zero",
            baseQty: "0",
            quoteQty: "100",
            price: "100",
            tsMs: T0_MS + 900,
          }),
          // Invalid decimal -> invalid
          makeFill({
            txSig: "tx-bad-dec",
            baseQty: "NaN",
            quoteQty: "100",
            price: "100",
            tsMs: T0_MS + 900,
          }),
          // Rolled-over timestamp -> invalid
          {
            marketSymbol: "SOL",
            baseQty: "-10",
            quoteQty: "999.5",
            price: "99.95",
            timestamp: "2026-02-30T00:00:00Z",
            transactionSignature: "tx-bad-ts",
            instructionType: "PlaceMarketOrder",
          },
          // Cross-symbol -> invalid
          makeFill({
            txSig: "tx-wrong-sym",
            symbol: "JUP",
            baseQty: "-10",
            quoteQty: "5",
            price: "0.5",
            tsMs: T0_MS + 900,
          }),
        ],
        // Overlapping second poll repeating dupRow -> deduplicated
        [{ ...dupRow }],
      ],
      "SOL",
    );

    expect(grouped.directionInferenceStatus).toBe(
      "EMPIRICAL_OPPOSITE_SIGN_INFERENCE",
    );
    expect(grouped.deduplicationSummary.duplicate_rows_removed).toBe(1);
    expect(grouped.deduplicationSummary.invalid_rows_rejected).toBe(4);
    expect(grouped.deduplicationSummary.mixed_direction_tx_rejected_count).toBe(
      1,
    );
    expect(grouped.groupedMarketOrders).toHaveLength(1);
    const tx = grouped.groupedMarketOrders[0]!;
    expect(tx.total_base_qty).toBe(200);
    expect(tx.total_quote_qty).toBe(19_980);
    expect(tx.realized_vwap_price).toBeCloseTo(99.9, 6); // (9995 + 9985) / 200
    expect(tx.distinct_price_levels).toBe(2);
    expect(tx.fill_count).toBe(2);
    expect(tx.inferred_taker_side).toBe("taker_sell");

    // 2. Positive-only unsigned feed -> UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION (quarantines fills)
    const unsignedArtifact = runProspectiveCalibrationEngine({
      runId: BASE_RUN_ID,
      startedAtUtc: new Date(T0_MS).toISOString(),
      finishedAtUtc: new Date(T0_MS + 5_000).toISOString(),
      market: SOL_MARKET,
      clockProbes: probes,
      snapshots: [
        makeSnapshot({ id: "s1", slot: 100, reqStartMs: T0_MS }),
        makeSnapshot({ id: "s2", slot: 104, reqStartMs: T0_MS + 1_500 }),
      ],
      rawFills: [
        makeFill({
          txSig: "tx-unsigned-1",
          baseQty: "10",
          quoteQty: "1000",
          price: "100",
          tsMs: T0_MS + 800,
        }),
      ],
    });
    expect(unsignedArtifact.direction_inference_status).toBe(
      "UNAVAILABLE_UNVERIFIED_SIGN_CONVENTION",
    );
    expect(unsignedArtifact.strict_paired_observations).toHaveLength(0);
    expect(unsignedArtifact.quarantined_and_excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          transaction_signature: "tx-unsigned-1",
          reason_code: "EXCLUDED_UNVERIFIED_DIRECTION",
        }),
      ]),
    );

    // 3. Multi-fill collision quarantine: (a) 2 PlaceMarketOrders in same bracket, (b) UncrossCrank, (c) LiquidateViaMarketOrder
    const collisionArtifact = runProspectiveCalibrationEngine({
      runId: BASE_RUN_ID,
      startedAtUtc: new Date(T0_MS).toISOString(),
      finishedAtUtc: new Date(T0_MS + 10_000).toISOString(),
      market: SOL_MARKET,
      clockProbes: probes,
      snapshots: [
        makeSnapshot({ id: "s1", slot: 100, reqStartMs: T0_MS }),
        makeSnapshot({ id: "s2", slot: 104, reqStartMs: T0_MS + 1_500 }),
        makeSnapshot({ id: "s3", slot: 108, reqStartMs: T0_MS + 3_000 }),
        makeSnapshot({ id: "s4", slot: 112, reqStartMs: T0_MS + 4_500 }),
      ],
      rawFills: [
        // Bracket 0: two PlaceMarketOrder txs collide
        makeFill({
          txSig: "tx-col-a",
          baseQty: "-10",
          quoteQty: "999.5",
          price: "99.95",
          tsMs: T0_MS + 700,
        }),
        makeFill({
          txSig: "tx-col-b",
          baseQty: "-10",
          quoteQty: "999.5",
          price: "99.95",
          tsMs: T0_MS + 900,
        }),
        // Bracket 1: PlaceMarketOrder + UncrossCrank
        makeFill({
          txSig: "tx-col-uncross",
          baseQty: "-10",
          quoteQty: "999.5",
          price: "99.95",
          tsMs: T0_MS + 2_200,
        }),
        makeFill({
          txSig: "tx-crank-1",
          baseQty: "5",
          quoteQty: "-500",
          price: "100",
          tsMs: T0_MS + 2_300,
          instructionType: "UncrossCrank",
        }),
        // Bracket 2: PlaceMarketOrder + LiquidateViaMarketOrder
        makeFill({
          txSig: "tx-col-liq",
          baseQty: "10",
          quoteQty: "-1000.5",
          price: "100.05",
          tsMs: T0_MS + 3_700,
        }),
        makeFill({
          txSig: "tx-liq-1",
          baseQty: "-50",
          quoteQty: "4995",
          price: "99.9",
          tsMs: T0_MS + 3_800,
          instructionType: "LiquidateViaMarketOrder",
        }),
      ],
    });

    expect(collisionArtifact.strict_paired_observations).toHaveLength(0);
    for (const sig of [
      "tx-col-a",
      "tx-col-b",
      "tx-col-uncross",
      "tx-col-liq",
    ]) {
      expect(collisionArtifact.quarantined_and_excluded).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            transaction_signature: sig,
            category: "QUARANTINED",
            reason_code: "QUARANTINED_MULTI_FILL_COLLISION",
          }),
        ]),
      );
    }
  });

  it("matches production walkOrderBookForClose(), excludes taker fees from primary error, and computes exact bucketed statistics & n=30 sufficiency", () => {
    const probes = [
      makeProbe({ id: "p1", reqStartMs: T0_MS, rttMs: 40, deltaClockMs: 0 }),
    ];

    // Pre-trade book: bids [[99.95, 100], [99.85, 500]], asks [[100.05, 100], [100.15, 500]], mid = 100
    // For taker_sell of 200 SOL (long close into bids):
    //   walkOrderBookForClose: 100 @ 99.95 + 100 @ 99.85 => VWAP = 99.90 => predicted_mid_bps = 10.00 bps
    //   If realized fills execute at 100 @ 99.95 + 100 @ 99.75 => realized VWAP = 99.85 => realized_mid_bps = 15.00 bps
    //   Signed error epsilon_mid_bps = 15.00 - 10.00 = +5.00 bps (realized worse than static L2)
    //   Realized sweep vs touch (99.95): (99.95 - 99.85) / 99.95 * 10000 = 10.01 bps
    //   Predicted impact vs best (99.95): (99.95 - 99.90) / 99.95 * 10000 = 5.00 bps
    const s1 = makeSnapshot({ id: "s1", slot: 100, reqStartMs: T0_MS });
    const s2 = makeSnapshot({ id: "s2", slot: 104, reqStartMs: T0_MS + 1_500 });

    const directWalk = walkOrderBookForClose({
      side: "long",
      levels: s1.bids,
      targetBaseSize: 200,
      midPrice: 100,
      markPrice: 100,
      takerFeeRate: 0.00035,
      bookIntegrityStatus: "NORMAL",
    });
    expect(directWalk.close_cost_vs_mid_bps).toBe(10);

    const baseRun = runProspectiveCalibrationEngine({
      runId: BASE_RUN_ID,
      startedAtUtc: new Date(T0_MS).toISOString(),
      finishedAtUtc: new Date(T0_MS + 2_000).toISOString(),
      market: { ...SOL_MARKET, taker_fee_rate: 0.00035 },
      clockProbes: probes,
      snapshots: [s1, s2],
      rawFills: [
        makeFill({
          txSig: "tx-sell-200",
          baseQty: "-100",
          quoteQty: "9995",
          price: "99.95",
          tsMs: T0_MS + 800,
        }),
        makeFill({
          txSig: "tx-sell-200",
          baseQty: "-100",
          quoteQty: "9975",
          price: "99.75",
          tsMs: T0_MS + 800,
        }),
      ],
    });

    // Changing taker_fee_rate must NOT alter primary predicted_mid_bps or epsilon_mid_bps
    const highFeeRun = runProspectiveCalibrationEngine({
      runId: BASE_RUN_ID,
      startedAtUtc: new Date(T0_MS).toISOString(),
      finishedAtUtc: new Date(T0_MS + 2_000).toISOString(),
      market: { ...SOL_MARKET, taker_fee_rate: 0.01 },
      clockProbes: probes,
      snapshots: [s1, s2],
      rawFills: [
        makeFill({
          txSig: "tx-sell-200",
          baseQty: "-100",
          quoteQty: "9995",
          price: "99.95",
          tsMs: T0_MS + 800,
        }),
        makeFill({
          txSig: "tx-sell-200",
          baseQty: "-100",
          quoteQty: "9975",
          price: "99.75",
          tsMs: T0_MS + 800,
        }),
      ],
    });

    const obs = baseRun.strict_paired_observations[0]!;
    expect(obs.mapped_close_side).toBe("long");
    expect(obs.notional_bucket).toBe("10K_TO_50K");
    expect(obs.predicted_mid_bps).toBe(10);
    expect(obs.realized_mid_bps).toBe(15);
    expect(obs.epsilon_mid_bps).toBe(5);
    expect(obs.taker_fee_excluded_from_primary).toBe(true);
    expect(obs.realized_intra_tx_sweep_bps).toBe(10.01);
    expect(obs.predicted_impact_vs_best_bps).toBe(5);
    expect(obs.epsilon_sweep_bps).toBe(5.01);
    expect(highFeeRun.strict_paired_observations[0]!.predicted_mid_bps).toBe(10);
    expect(highFeeRun.strict_paired_observations[0]!.epsilon_mid_bps).toBe(5);

    // Symmetry check: taker_buy (baseQty > 0, quoteQty < 0) maps to short close walking asks
    // (Requires at least one negative-baseQty PlaceMarketOrder in the run to satisfy M4A-01 / ACC-01.)
    // Pre-trade asks: [[100.05, 100], [100.15, 500]], mid = 100
    // 200 SOL buy: predicted VWAP = 100.10 => predicted_mid_bps = 10.00 bps
    // Realized: 100 @ 100.05 + 100 @ 100.25 => realized VWAP = 100.15 => realized_mid_bps = 15.00 bps
    // Signed error epsilon_mid_bps = +5.00 bps
    const s3 = makeSnapshot({ id: "s3", slot: 108, reqStartMs: T0_MS + 3_000 });
    const buyRun = runProspectiveCalibrationEngine({
      runId: BASE_RUN_ID,
      startedAtUtc: new Date(T0_MS).toISOString(),
      finishedAtUtc: new Date(T0_MS + 4_000).toISOString(),
      market: { ...SOL_MARKET, taker_fee_rate: 0.00035 },
      clockProbes: probes,
      snapshots: [s1, s2, s3],
      rawFills: [
        // Bracket 0: taker_sell establishes observed negative baseQty + opposite-sign pattern
        makeFill({
          txSig: "tx-sell-ref",
          baseQty: "-10",
          quoteQty: "999.5",
          price: "99.95",
          tsMs: T0_MS + 800,
        }),
        // Bracket 1: taker_buy (200 SOL) walks asks
        makeFill({
          txSig: "tx-buy-200",
          baseQty: "100",
          quoteQty: "-10005",
          price: "100.05",
          tsMs: T0_MS + 2_300,
        }),
        makeFill({
          txSig: "tx-buy-200",
          baseQty: "100",
          quoteQty: "-10025",
          price: "100.25",
          tsMs: T0_MS + 2_300,
        }),
      ],
    });
    expect(buyRun.strict_paired_observations).toHaveLength(2);
    const buyObs = buyRun.strict_paired_observations.find(
      (o) => o.transaction_signature === "tx-buy-200",
    )!;
    expect(buyObs).toBeDefined();
    expect(buyObs.inferred_taker_side).toBe("taker_buy");
    expect(buyObs.mapped_close_side).toBe("short");
    expect(buyObs.predicted_mid_bps).toBe(10);
    expect(buyObs.realized_mid_bps).toBe(15);
    expect(buyObs.epsilon_mid_bps).toBe(5);
    expect(buyObs.taker_fee_excluded_from_primary).toBe(true);

    // Notional bucket boundary classification
    expect(classifyNotionalBucket(999.99)).toBe("UNDER_1K");
    expect(classifyNotionalBucket(1_000)).toBe("1K_TO_10K");
    expect(classifyNotionalBucket(9_999.99)).toBe("1K_TO_10K");
    expect(classifyNotionalBucket(10_000)).toBe("10K_TO_50K");
    expect(classifyNotionalBucket(49_999.99)).toBe("10K_TO_50K");
    expect(classifyNotionalBucket(50_000)).toBe("GTE_50K");

    // Exact statistical calculation + n = 29 (INSUFFICIENT_SAMPLE) vs n = 30 (SUFFICIENT)
    const makeSyntheticObs = (
      idx: number,
      eps: number,
      notional = 500,
    ) => ({
      ...obs,
      observation_id: `obs-${idx}`,
      transaction_signature: `tx-${idx}`,
      notional_bucket: classifyNotionalBucket(notional),
      executed_notional_usd: notional,
      realized_mid_bps: Number((10 + eps).toFixed(2)),
      predicted_mid_bps: 10,
      epsilon_mid_bps: eps,
    });

    // Known 5-point dataset: [-4, -1, 0, 2, 8]
    // mean = 1.0, median = 0, abs = [0, 1, 2, 4, 8] -> mae = 3.0
    // R-7 quartiles: P25 = -1, P75 = 2, IQR = 3; P95 abs = 4 + 0.8*(8-4) = 7.2
    // under (>0): 2/5 = 0.4, over (<0): 2/5 = 0.4
    const smallStats = computeBucketStatistics("UNDER_1K", [
      makeSyntheticObs(1, -4),
      makeSyntheticObs(2, -1),
      makeSyntheticObs(3, 0),
      makeSyntheticObs(4, 2),
      makeSyntheticObs(5, 8),
    ]);
    expect(smallStats.sample_count).toBe(5);
    expect(smallStats.sample_sufficiency_status).toBe("INSUFFICIENT_SAMPLE");
    expect(smallStats.signed_mean_error_bps).toBe(1);
    expect(smallStats.signed_median_error_bps).toBe(0);
    expect(smallStats.mae_bps).toBe(3);
    expect(smallStats.p25_bps).toBe(-1);
    expect(smallStats.p75_bps).toBe(2);
    expect(smallStats.iqr_bps).toBe(3);
    expect(smallStats.p95_abs_error_bps).toBe(7.2);
    expect(smallStats.fraction_under_predicted).toBe(0.4);
    expect(smallStats.fraction_over_predicted).toBe(0.4);

    // Sufficiency threshold boundary: 29 -> INSUFFICIENT_SAMPLE, 30 -> SUFFICIENT
    const n29 = Array.from({ length: 29 }, (_, i) => makeSyntheticObs(i, 1));
    const n30 = Array.from({ length: SPIKE02E_MIN_SAMPLE_SUFFICIENCY_N }, (_, i) =>
      makeSyntheticObs(i, 1),
    );
    expect(
      computeBucketStatistics("UNDER_1K", n29).sample_sufficiency_status,
    ).toBe("INSUFFICIENT_SAMPLE");
    expect(
      computeBucketStatistics("UNDER_1K", n30).sample_sufficiency_status,
    ).toBe("SUFFICIENT");
    // Ensure small UNDER_1K fills never populate GTE_50K bucket
    expect(baseRun.statistics.buckets.GTE_50K.sample_count).toBe(0);
    expect(baseRun.statistics.buckets.GTE_50K.sample_sufficiency_status).toBe(
      "INSUFFICIENT_SAMPLE",
    );
    expect(baseRun.statistics.buckets.GTE_50K.mae_bps).toBeNull();
  });

  it("enforces atomic HTTP attempt budget across retries via mock transport and serializes deterministic JSON & RFC-4180 CSV", async () => {
    let utcClock = T0_MS;
    let monoClock = 10_000;
    let obCalls = 0;
    const seenUrls: string[] = [];

    const mockTransport: PhoenixTransport = async (url) => {
      seenUrls.push(url.href);
      monoClock += 40;
      utcClock += 40;

      if (url.pathname === "/v1/view/exchange/markets") {
        return {
          status: 200,
          bodyText: JSON.stringify([
            {
              symbol: "SOL",
              assetId: 1,
              marketStatus: "active",
              metadata: { name: "Solana", assetClass: "crypto" },
              tickSize: 0.01,
              baseLotsDecimals: 2,
              takerFee: 0.00035,
              makerFee: 0.00005,
              leverageTiers: [{ maxLeverage: 25, maxSizeBaseLots: 100_000_000 }],
              riskFactors: {
                maintenance: 50,
                maintenanceBps: 5000,
                backstop: 20,
                backstopBps: 2000,
                highRisk: 10,
                highRiskBps: 1000,
              },
              fundingIntervalSeconds: 3600,
              fundingPeriodSeconds: 28800,
            },
          ]),
        };
      }
      if (url.pathname === "/v1/market/SOL/stats/latest") {
        return {
          status: 200,
          bodyText: JSON.stringify({
            symbol: "SOL",
            timestamp_ms: String(utcClock - 20), // delta_clock = 0
            mark_price: 100,
            oracle_price: 100,
            prev_day_mark_price: 99,
            open_interest: 10_000,
            day_volume_usd: 10_000_000,
            day_volume_base: 100_000,
            current_funding_rate: 0.0001,
            eight_hour_funding_rate: 0.0008,
            annualized_funding_rate: 0.1,
          }),
        };
      }
      if (url.pathname === "/v1/view/orderbook/SOL") {
        obCalls += 1;
        return {
          status: 200,
          bodyText: JSON.stringify({
            slot: 500_000 + obCalls * 4,
            symbol: "SOL",
            bids: [
              [99.95, 100],
              [99.85, 500],
            ],
            asks: [
              [100.05, 100],
              [100.15, 500],
            ],
          }),
        };
      }
      if (url.pathname === "/v1/trades/SOL/fills") {
        // Place a valid fill right inside bracket (snap 1 -> snap 2)
        // snap 1 ends around T0 + 2*1500 + 3*40 = T0 + 3120; snap 2 starts around T0 + 4620
        return {
          status: 200,
          bodyText: JSON.stringify({
            hasMore: false,
            data: [
              {
                marketSymbol: "SOL",
                baseQty: "-20",
                quoteQty: "1999",
                price: "99.95",
                timestamp: new Date(T0_MS + 3_900).toISOString(),
                transactionSignature: 'tx,with"comma',
                instructionType: "PlaceMarketOrder",
              },
            ],
          }),
        };
      }
      return { status: 404, bodyText: JSON.stringify({ error: "not found" }) };
    };

    const artifact = await collectProspectivePhoenixCalibrationRun({
      runId: BASE_RUN_ID,
      symbol: "SOL",
      allowLiveExecution: true,
      snapshotPollCount: 2,
      pollIntervalMs: 1_500,
      hardMaxHttpAttempts: 10,
      transport: mockTransport,
      nowUtcMs: () => utcClock,
      nowMonotonicMs: () => monoClock,
      sleep: async (ms) => {
        utcClock += ms;
        monoClock += ms;
      },
    });

    // Every requested URL was strictly read-only HTTPS GET on perp-api.phoenix.trade
    expect(seenUrls.every((u) => u.startsWith("https://perp-api.phoenix.trade/"))).toBe(
      true,
    );
    expect(artifact.http_budget_summary.attempts_used).toBe(6); // markets + pre-probe + 2 ob + fills + post-probe
    expect(artifact.http_budget_summary.aborted_on_budget).toBe(false);
    expect(artifact.strict_paired_observations).toHaveLength(1);
    expect(artifact.strict_paired_observations[0]!.epsilon_mid_bps).toBe(0);

    // Deterministic JSON + RFC-4180 CSV serialization + CSV escaping of comma & quote
    const json1 = serializeSpike02EArtifactToJson(artifact);
    const json2 = serializeSpike02EArtifactToJson(artifact);
    expect(json1).toBe(json2);
    expect(() =>
      Spike02ECalibrationArtifactSchema.parse(JSON.parse(json1)),
    ).not.toThrow();

    const csv1 = serializeSpike02EPairsToCsv(artifact);
    const csv2 = serializeSpike02EPairsToCsv(artifact);
    expect(csv1).toBe(csv2);
    expect(csv1).toContain('"tx,with""comma"');
    const csvValidation = validateSpike02ECsvArtifact(csv1);
    expect(csvValidation.dataRowCount).toBe(1);
    expect(csvValidation.header).toHaveLength(SPIKE02E_CSV_COLUMN_COUNT);

    // Atomic budget hard ceiling never exceeded even under repeated HTTP 503 retries
    let retryAttempts = 0;
    const failingBudgetArtifact = await collectProspectivePhoenixCalibrationRun({
      runId: BASE_RUN_ID,
      symbol: "SOL",
      allowLiveExecution: true,
      snapshotPollCount: 5,
      pollIntervalMs: 100,
      hardMaxHttpAttempts: 4,
      maxRetriesPerRequest: 2,
      nowUtcMs: () => utcClock,
      nowMonotonicMs: () => monoClock,
      sleep: async (ms) => {
        utcClock += ms;
        monoClock += ms;
      },
      transport: async (url) => {
        retryAttempts += 1;
        if (url.pathname === "/v1/view/exchange/markets") {
          return mockTransport(url, 8_000);
        }
        return { status: 503, bodyText: JSON.stringify({ error: "transient" }) };
      },
    });
    expect(retryAttempts).toBe(4); // hard ceiling strictly honored (never 5!)
    expect(failingBudgetArtifact.http_budget_summary.attempts_used).toBe(4);
    expect(failingBudgetArtifact.http_budget_summary.attempts_remaining).toBe(0);
    expect(failingBudgetArtifact.http_budget_summary.aborted_on_budget).toBe(
      true,
    );
  });

  // =========================================================================
  // M5-C REMEDIATION REGRESSION SUITE (M5C-01 through M5C-10)
  // =========================================================================

  it("M5C-01: bounds skewed multi-probe clock uncertainty around rounded median and eliminates look-ahead leakage", () => {
    // 1. Reproduce previously reported look-ahead scenario: [0, 0, 1200] with 40 ms RTT
    const skewedProbes = [
      makeProbe({ id: "p1", reqStartMs: T0_MS, rttMs: 40, deltaClockMs: 0 }),
      makeProbe({
        id: "p2",
        reqStartMs: T0_MS + 1_000,
        rttMs: 40,
        deltaClockMs: 0,
      }),
      makeProbe({
        id: "p3",
        reqStartMs: T0_MS + 2_000,
        rttMs: 40,
        deltaClockMs: 1_200,
      }),
    ];
    const skewedCal = estimateClockOffsetFromProbes(skewedProbes);
    expect(skewedCal.available).toBe(true);
    expect(skewedCal.delta_clock_ms).toBe(0);
    expect(skewedCal.max_deviation_from_median_ms).toBe(1_200);
    expect(skewedCal.uncertainty_guard_ms).toBe(1_220); // ceil(1200 + 20)
    expect(skewedCal.delta_clock_ms! + skewedCal.uncertainty_guard_ms!).toBeGreaterThanOrEqual(
      1_200 + 20,
    );

    // Fill at T0+1000 occurred before S_pre under observed +1200ms offset -> MUST NOT PAIR!
    const lookAheadArt = runProspectiveCalibrationEngine({
      runId: BASE_RUN_ID,
      startedAtUtc: new Date(T0_MS).toISOString(),
      finishedAtUtc: new Date(T0_MS + 5_000).toISOString(),
      market: SOL_MARKET,
      clockProbes: skewedProbes,
      snapshots: [
        makeSnapshot({ id: "s1", slot: 100, reqStartMs: T0_MS, rttMs: 40 }),
        makeSnapshot({
          id: "s2",
          slot: 104,
          reqStartMs: T0_MS + 2_000,
          rttMs: 40,
        }),
      ],
      rawFills: [
        makeFill({
          txSig: "tx-lookahead-1000",
          baseQty: "-10",
          quoteQty: "999.5",
          price: "99.95",
          tsMs: T0_MS + 1_000,
        }),
      ],
    });
    expect(lookAheadArt.strict_paired_observations).toHaveLength(0);
    expect(lookAheadArt.quarantined_and_excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          transaction_signature: "tx-lookahead-1000",
          reason_code: "EXCLUDED_CAUSALLY_AMBIGUOUS_TIMING",
        }),
      ]),
    );

    // 2. Asymmetric negative clock offsets: [-900, -100, -100] with 60 ms RTT
    const negAsymProbes = [
      makeProbe({ id: "n1", reqStartMs: T0_MS, rttMs: 60, deltaClockMs: -900 }),
      makeProbe({
        id: "n2",
        reqStartMs: T0_MS + 1_000,
        rttMs: 60,
        deltaClockMs: -100,
      }),
      makeProbe({
        id: "n3",
        reqStartMs: T0_MS + 2_000,
        rttMs: 60,
        deltaClockMs: -100,
      }),
    ];
    const negCal = estimateClockOffsetFromProbes(negAsymProbes);
    expect(negCal.available).toBe(true);
    expect(negCal.delta_clock_ms).toBe(-100);
    expect(negCal.max_deviation_from_median_ms).toBe(800);
    expect(negCal.uncertainty_guard_ms).toBe(830); // ceil(800 + 30)
    expect(negCal.delta_clock_ms! - negCal.uncertainty_guard_ms!).toBeLessThanOrEqual(
      -900 - 30,
    );

    // 3. Exact strictStartMs AND strictEndMs boundaries under negative clock offset (-500 ms, u_clock=250 ms)
    // s1 recv = T0+40 -> strictStart = T0+40 - 500 + 250 = T0 - 210
    // s2 start = T0+1500 -> strictEnd = T0+1500 - 500 - 250 = T0 + 750
    const negTightProbes = [
      makeProbe({ id: "nt1", reqStartMs: T0_MS, rttMs: 40, deltaClockMs: -500 }),
      makeProbe({
        id: "nt2",
        reqStartMs: T0_MS + 5_000,
        rttMs: 40,
        deltaClockMs: -500,
      }),
    ];
    const s1 = makeSnapshot({ id: "s1", slot: 100, reqStartMs: T0_MS, rttMs: 40 });
    const s2 = makeSnapshot({
      id: "s2",
      slot: 104,
      reqStartMs: T0_MS + 1_500,
      rttMs: 40,
    });
    const exactStartArt = runProspectiveCalibrationEngine({
      runId: BASE_RUN_ID,
      startedAtUtc: new Date(T0_MS).toISOString(),
      finishedAtUtc: new Date(T0_MS + 3_000).toISOString(),
      market: SOL_MARKET,
      clockProbes: negTightProbes,
      snapshots: [s1, s2],
      rawFills: [
        makeFill({
          txSig: "tx-exact-start",
          baseQty: "-10",
          quoteQty: "999.5",
          price: "99.95",
          tsMs: T0_MS - 210,
        }),
      ],
    });
    expect(exactStartArt.strict_paired_observations).toHaveLength(1);

    const exactEndArt = runProspectiveCalibrationEngine({
      runId: BASE_RUN_ID,
      startedAtUtc: new Date(T0_MS).toISOString(),
      finishedAtUtc: new Date(T0_MS + 3_000).toISOString(),
      market: SOL_MARKET,
      clockProbes: negTightProbes,
      snapshots: [s1, s2],
      rawFills: [
        makeFill({
          txSig: "tx-exact-end",
          baseQty: "-10",
          quoteQty: "999.5",
          price: "99.95",
          tsMs: T0_MS + 750,
        }),
      ],
    });
    expect(exactEndArt.strict_paired_observations).toHaveLength(1);

    // 1ms outside exact boundaries -> excluded
    const outsideStartArt = runProspectiveCalibrationEngine({
      runId: BASE_RUN_ID,
      startedAtUtc: new Date(T0_MS).toISOString(),
      finishedAtUtc: new Date(T0_MS + 3_000).toISOString(),
      market: SOL_MARKET,
      clockProbes: negTightProbes,
      snapshots: [s1, s2],
      rawFills: [
        makeFill({
          txSig: "tx-1ms-before-start",
          baseQty: "-10",
          quoteQty: "999.5",
          price: "99.95",
          tsMs: T0_MS - 211,
        }),
      ],
    });
    expect(outsideStartArt.strict_paired_observations).toHaveLength(0);

    // 4. Rounding boundary case: fractional median rounded center still covers all probes + RTT
    const fractionalProbes = [
      makeProbe({ id: "f1", reqStartMs: T0_MS, rttMs: 501, deltaClockMs: 0 }),
      makeProbe({
        id: "f2",
        reqStartMs: T0_MS + 1_000,
        rttMs: 501,
        deltaClockMs: 1,
      }),
      makeProbe({
        id: "f3",
        reqStartMs: T0_MS + 2_000,
        rttMs: 501,
        deltaClockMs: 1,
      }),
    ];
    const fracCal = estimateClockOffsetFromProbes(fractionalProbes);
    expect(fracCal.available).toBe(true);
    expect(
      fracCal.delta_clock_ms! - fracCal.uncertainty_guard_ms!,
    ).toBeLessThanOrEqual(
      Math.min(...fractionalProbes.map((p) => p.estimated_delta_clock_ms)) -
        501 / 2,
    );
    expect(
      fracCal.delta_clock_ms! + fracCal.uncertainty_guard_ms!,
    ).toBeGreaterThanOrEqual(
      Math.max(...fractionalProbes.map((p) => p.estimated_delta_clock_ms)) +
        501 / 2,
    );

    // 5. Invalid probes filtered out -> fails closed when none valid
    const invalidOnly = estimateClockOffsetFromProbes([
      {
        ...skewedProbes[0]!,
        estimated_delta_clock_ms: 999_999, // fails probe consistency superRefine
      },
    ]);
    expect(invalidOnly.available).toBe(false);
    expect(invalidOnly.status).toBe("UNAVAILABLE_NO_PROBES");
  });

  it("M5C-02: neutralizes CSV spreadsheet formula injection on string cells while preserving negative numeric fields", () => {
    // Direct helper verification across every formula trigger & whitespace-prefixed payload
    const dangerousStrings = [
      "=CMD|' /C calc'!A0",
      "+HYPERLINK(\"http://evil\",\"click\")",
      "-1+1",
      "@SUM(A1:A10)",
      "\t=1+1",
      "\r=1+1",
      "   =1+1",
      "  +2+2",
      " \t -3",
      "   @SUM(1,2)",
    ];
    for (const s of dangerousStrings) {
      expect(neutralizeCsvFormulaString(s)).toBe(`'${s}`);
    }
    expect(neutralizeCsvFormulaString("normal-tx-sig-123")).toBe(
      "normal-tx-sig-123",
    );

    // End-to-end CSV serialization with formula payloads, quotes, commas, newlines, AND negative epsilon_mid_bps!
    // Pre-trade book: bids [[99.95, 100], [99.85, 500]], mid = 100
    // 200 SOL sell -> predicted_mid_bps = +10.00 bps
    // Realized: 200 @ 99.9525 => realized_mid_bps = +4.75 bps => epsilon_mid_bps = -5.25 bps (negative numeric!)
    const probes = [
      makeProbe({ id: "p1", reqStartMs: T0_MS, rttMs: 40, deltaClockMs: 0 }),
      makeProbe({
        id: "p2",
        reqStartMs: T0_MS + 5_000,
        rttMs: 40,
        deltaClockMs: 0,
      }),
    ];
    const payloads = [
      "=CMD|' /C calc'!A0",
      '+SUM(A1,B2),"quoted"',
      "-2+3\nnewline",
      "@IMPORTXML()",
      "\t=1+1-tab",
      "\r=1+1-cr",
      "  =1+1-ws",
    ];
    const snapshots: Spike02ERawL2Snapshot[] = [];
    const fills: PhoenixFillRecord[] = [];
    for (let i = 0; i < payloads.length; i++) {
      const baseMs = T0_MS + i * 5_000;
      snapshots.push(
        makeSnapshot({
          id: i === 0 ? "=preSnap" : `s-pre-${i}`,
          slot: 100 + i * 10,
          reqStartMs: baseMs,
        }),
        makeSnapshot({
          id: i === 0 ? "+postSnap" : `s-post-${i}`,
          slot: 104 + i * 10,
          reqStartMs: baseMs + 1_500,
        }),
      );
      fills.push(
        makeFill({
          txSig: payloads[i]!,
          baseQty: "-200",
          quoteQty: "19990.5", // VWAP = 99.9525 => realized = 4.75 bps => epsilon = -5.25 bps
          price: "99.9525",
          tsMs: baseMs + 800,
        }),
      );
    }

    const art = runProspectiveCalibrationEngine({
      runId: BASE_RUN_ID,
      startedAtUtc: new Date(T0_MS).toISOString(),
      finishedAtUtc: new Date(T0_MS + 60_000).toISOString(),
      market: SOL_MARKET,
      clockProbes: probes,
      snapshots,
      rawFills: fills,
    });
    expect(art.strict_paired_observations).toHaveLength(payloads.length);

    const csv = serializeSpike02EPairsToCsv(art);
    const parsedRows = parseRfc4180Csv(csv);
    expect(parsedRows).toHaveLength(payloads.length + 1);

    const txIdx = SPIKE02E_CSV_COLUMNS.indexOf("transaction_signature");
    const preSnapIdx = SPIKE02E_CSV_COLUMNS.indexOf("pre_snapshot_id");
    const postSnapIdx = SPIKE02E_CSV_COLUMNS.indexOf("post_snapshot_id");
    const epsIdx = SPIKE02E_CSV_COLUMNS.indexOf("epsilon_mid_bps");

    for (let i = 0; i < payloads.length; i++) {
      const row = parsedRows[i + 1]!;
      expect(row[txIdx]).toBe(`'${payloads[i]!.trim()}`);
      // Negative numeric epsilon_mid_bps MUST remain numeric "-5.25", NEVER prefixed with "'"!
      expect(row[epsIdx]).toBe("-5.25");
    }
    expect(parsedRows[1]![preSnapIdx]).toBe("'=preSnap");
    expect(parsedRows[1]![postSnapIdx]).toBe("'+postSnap");
  });

  it("M5C-03: rejects output path traversal, null bytes, absolute escape, and prefix-confusion paths without disk writes", () => {
    const allowedDir = DATA_DIR;
    const traversalAndEscapePaths = [
      "../../etc/spike02e_phoenix_calibration.json",
      "data/../../spike02e_phoenix_calibration.csv",
      "..\\..\\Windows\\spike02e_phoenix_calibration.json",
      "data\\..\\..\\spike02e_phoenix_calibration.csv",
      "%2e%2e/spike02e_phoenix_calibration.json",
      "data/%2e%2e%2fspike02e_phoenix_calibration.csv",
      "data/spike02e_phoenix_calibration.json\0.txt",
      "/etc/spike02e_phoenix_calibration.json",
      "C:\\Windows\\Temp\\spike02e_phoenix_calibration.json",
      resolve(PROJECT_ROOT, "data-evil", SPIKE02E_PERMITTED_JSON_FILENAME),
      resolve(DATA_DIR, "nested", SPIKE02E_PERMITTED_JSON_FILENAME),
    ];

    for (const badPath of traversalAndEscapePaths) {
      expect(
        () => assertIsolatedSpike02EOutputPath(badPath, { allowedDir }),
        badPath,
      ).toThrow(SecurityGuardrailError);
    }

    // Raw traversal & null bytes rejected even without allowedDir
    for (const rawBad of [
      "../../etc/spike02e_phoenix_calibration.json",
      "..\\spike02e_phoenix_calibration.csv",
      "spike02e_phoenix_calibration.json\0",
    ]) {
      expect(() => assertIsolatedSpike02EOutputPath(rawBad), rawBad).toThrow(
        SecurityGuardrailError,
      );
    }

    // Valid authorized paths inside DATA_DIR pass
    expect(() =>
      assertIsolatedSpike02EOutputPath(
        resolve(DATA_DIR, SPIKE02E_PERMITTED_JSON_FILENAME),
        { allowedDir },
      ),
    ).not.toThrow();
    expect(() =>
      assertIsolatedSpike02EOutputPath(
        resolve(DATA_DIR, SPIKE02E_PERMITTED_CSV_FILENAME),
        { allowedDir },
      ),
    ).not.toThrow();
  });

  it("M5C-04: quarantines brackets contaminated by mixed-direction, PlaceLimitOrder, unknown instruction, UncrossCrank, or LiquidateViaMarketOrder without inventing invalid timestamps", () => {
    const probes = [
      makeProbe({ id: "p1", reqStartMs: T0_MS, rttMs: 40, deltaClockMs: 0 }),
      makeProbe({
        id: "p2",
        reqStartMs: T0_MS + 30_000,
        rttMs: 40,
        deltaClockMs: 0,
      }),
    ];

    const snapshots: Spike02ERawL2Snapshot[] = [];
    for (let i = 0; i < 6; i++) {
      const baseMs = T0_MS + i * 5_000;
      snapshots.push(
        makeSnapshot({ id: `s-pre-${i}`, slot: 100 + i * 10, reqStartMs: baseMs }),
        makeSnapshot({
          id: `s-post-${i}`,
          slot: 104 + i * 10,
          reqStartMs: baseMs + 1_500,
        }),
      );
    }

    const art = runProspectiveCalibrationEngine({
      runId: BASE_RUN_ID,
      startedAtUtc: new Date(T0_MS).toISOString(),
      finishedAtUtc: new Date(T0_MS + 40_000).toISOString(),
      market: SOL_MARKET,
      clockProbes: probes,
      snapshots,
      rawFills: [
        // Bracket 0 (A): clean PlaceMarketOrder + mixed-direction PlaceMarketOrder
        makeFill({
          txSig: "tx-clean-A",
          baseQty: "-10",
          quoteQty: "999.5",
          price: "99.95",
          tsMs: T0_MS + 800,
        }),
        makeFill({
          txSig: "tx-mixed-A",
          baseQty: "-50",
          quoteQty: "4995",
          price: "99.9",
          tsMs: T0_MS + 750,
        }),
        makeFill({
          txSig: "tx-mixed-A",
          baseQty: "50",
          quoteQty: "-5005",
          price: "100.1",
          tsMs: T0_MS + 750,
        }),
        // Bracket 1 (B): clean PlaceMarketOrder + PlaceLimitOrder
        makeFill({
          txSig: "tx-clean-B",
          baseQty: "-10",
          quoteQty: "999.5",
          price: "99.95",
          tsMs: T0_MS + 5_800,
        }),
        makeFill({
          txSig: "tx-limit-B",
          baseQty: "-80",
          quoteQty: "7990",
          price: "99.875",
          tsMs: T0_MS + 5_750,
          instructionType: "PlaceLimitOrder",
        }),
        // Bracket 2 (C): clean PlaceMarketOrder + unknown instruction type
        makeFill({
          txSig: "tx-clean-C",
          baseQty: "-10",
          quoteQty: "999.5",
          price: "99.95",
          tsMs: T0_MS + 10_800,
        }),
        makeFill({
          txSig: "tx-unknown-C",
          baseQty: "-25",
          quoteQty: "2497.5",
          price: "99.9",
          tsMs: T0_MS + 10_750,
          instructionType: "CustomTakerMatchInstruction",
        }),
        // Bracket 3 (D): clean PlaceMarketOrder + UncrossCrank
        makeFill({
          txSig: "tx-clean-D",
          baseQty: "-10",
          quoteQty: "999.5",
          price: "99.95",
          tsMs: T0_MS + 15_800,
        }),
        makeFill({
          txSig: "tx-crank-D",
          baseQty: "10",
          quoteQty: "-1000",
          price: "100",
          tsMs: T0_MS + 15_750,
          instructionType: "UncrossCrank",
        }),
        // Bracket 4 (E): clean PlaceMarketOrder + LiquidateViaMarketOrder
        makeFill({
          txSig: "tx-clean-E",
          baseQty: "-10",
          quoteQty: "999.5",
          price: "99.95",
          tsMs: T0_MS + 20_800,
        }),
        makeFill({
          txSig: "tx-liq-E",
          baseQty: "-100",
          quoteQty: "9990",
          price: "99.9",
          tsMs: T0_MS + 20_750,
          instructionType: "LiquidateViaMarketOrder",
        }),
        // Bracket 5 (F): clean PlaceMarketOrder + invalid-timestamp fill (must NOT invent a timestamp or taint Bracket 5!)
        makeFill({
          txSig: "tx-clean-F",
          baseQty: "-10",
          quoteQty: "999.5",
          price: "99.95",
          tsMs: T0_MS + 25_800,
        }),
        {
          marketSymbol: "SOL",
          baseQty: "-50",
          quoteQty: "4995",
          price: "99.9",
          timestamp: "2026-02-30T99:99:99Z",
          transactionSignature: "tx-invalid-ts-F",
          instructionType: "PlaceLimitOrder",
        },
      ],
    });

    // Only Bracket 5 (tx-clean-F) is uncontaminated; A-E MUST all be quarantined
    expect(art.strict_paired_observations).toHaveLength(1);
    expect(art.strict_paired_observations[0]!.transaction_signature).toBe(
      "tx-clean-F",
    );

    for (const sig of [
      "tx-clean-A",
      "tx-clean-B",
      "tx-clean-C",
      "tx-clean-D",
      "tx-clean-E",
    ]) {
      expect(art.quarantined_and_excluded).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            transaction_signature: sig,
            category: "QUARANTINED",
            reason_code: "QUARANTINED_MULTI_FILL_COLLISION",
          }),
        ]),
      );
    }

    // Invalid timestamp record preserved as EXCLUDED with null fill_timestamp_utc (never invented)
    expect(art.quarantined_and_excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          transaction_signature: "tx-invalid-ts-F",
          reason_code: "EXCLUDED_INVALID_FILL_RECORD",
          fill_timestamp_utc: null,
        }),
      ]),
    );
  });

  it("M5C-05: preserves positive precision on sub-cent micro-fills and tiny VWAP values without schema crashes", () => {
    expect(roundPositiveMetric(0.004, 2)).toBe(0.004);
    expect(roundPositiveMetric(0.00000025, 6)).toBe(0.00000025);
    expect(roundPositiveMetric(12.345, 2)).toBe(12.35);
    expect(roundPositiveMetric(0, 2)).toBeNull();
    expect(roundPositiveMetric(-5, 2)).toBeNull();
    expect(roundPositiveMetric(Number.NaN, 2)).toBeNull();
    expect(roundPositiveMetric(Number.POSITIVE_INFINITY, 2)).toBeNull();

    const probes = [
      makeProbe({ id: "p1", reqStartMs: T0_MS, rttMs: 40, deltaClockMs: 0 }),
      makeProbe({
        id: "p2",
        reqStartMs: T0_MS + 5_000,
        rttMs: 40,
        deltaClockMs: 0,
      }),
    ];

    // 1. $0.004 micro-fill on SOL + excluded $0.003 micro-fill (outside bracket)
    const microArt = runProspectiveCalibrationEngine({
      runId: BASE_RUN_ID,
      startedAtUtc: new Date(T0_MS).toISOString(),
      finishedAtUtc: new Date(T0_MS + 5_000).toISOString(),
      market: SOL_MARKET,
      clockProbes: probes,
      snapshots: [
        makeSnapshot({ id: "s1", slot: 100, reqStartMs: T0_MS }),
        makeSnapshot({ id: "s2", slot: 104, reqStartMs: T0_MS + 1_500 }),
      ],
      rawFills: [
        makeFill({
          txSig: "tx-micro-paired",
          baseQty: "-0.00004",
          quoteQty: "0.004",
          price: "100",
          tsMs: T0_MS + 800,
        }),
        makeFill({
          txSig: "tx-micro-excluded",
          baseQty: "-0.00003",
          quoteQty: "0.003",
          price: "100",
          tsMs: T0_MS - 30_000,
        }),
      ],
    });
    expect(microArt.strict_paired_observations).toHaveLength(1);
    expect(microArt.strict_paired_observations[0]!.executed_notional_usd).toBe(
      0.004,
    );
    expect(microArt.quarantined_and_excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          transaction_signature: "tx-micro-excluded",
          executed_notional_usd: 0.003,
        }),
      ]),
    );

    // 2. Micro-priced token (VWAP = 0.00000025) preserves positive VWAP precision
    const microPriceMarket: Spike02EMarketMetadata = {
      symbol: "MICRO",
      name: "Micro Token",
      asset_class: "crypto",
      taker_fee_rate: 0.00035,
      tick_size: 0.00000001,
      base_lots_decimals: 0,
    };
    const microSnapPre = {
      ...makeSnapshot({
        id: "m1",
        slot: 100,
        reqStartMs: T0_MS,
        mid: 0.00000025,
        bids: [[0.00000024, 1_000_000]],
        asks: [[0.00000026, 1_000_000]],
      }),
      symbol: "MICRO",
      best_bid: 0.00000024,
      best_ask: 0.00000026,
    };
    const microSnapPost = {
      ...microSnapPre,
      snapshot_id: "m2",
      slot: 104,
      request_started_at_utc: new Date(T0_MS + 1_500).toISOString(),
      response_received_at_utc: new Date(T0_MS + 1_540).toISOString(),
      request_started_ms: T0_MS + 1_500,
      response_received_ms: T0_MS + 1_540,
    };
    const microPriceArt = runProspectiveCalibrationEngine({
      runId: BASE_RUN_ID,
      startedAtUtc: new Date(T0_MS).toISOString(),
      finishedAtUtc: new Date(T0_MS + 5_000).toISOString(),
      market: microPriceMarket,
      clockProbes: probes.map((p) => ({
        ...p,
        symbol: "MICRO",
        source_endpoint: "/v1/market/MICRO/stats/latest",
      })),
      snapshots: [microSnapPre, microSnapPost],
      rawFills: [
        makeFill({
          txSig: "tx-micro-px",
          symbol: "MICRO",
          baseQty: "-10000",
          quoteQty: "0.0024",
          price: "0.00000024",
          tsMs: T0_MS + 800,
        }),
      ],
    });
    expect(microPriceArt.strict_paired_observations).toHaveLength(1);
    expect(microPriceArt.strict_paired_observations[0]!.realized_vwap_price).toBe(
      0.00000024,
    );
    expect(
      microPriceArt.strict_paired_observations[0]!.executed_notional_usd,
    ).toBe(0.0024);
  });

  it("M5C-06: preserves within-poll maker-fill multiplicity, deduplicates overlapping polls, and exposes hasMore truncation status", async () => {
    const makerFillA = makeFill({
      txSig: "tx-twin-makers",
      baseQty: "-10",
      quoteQty: "999.5",
      price: "99.95",
      tsMs: T0_MS + 800,
    });

    // A. Two identical 10 SOL maker fills in ONE poll -> 20 SOL preserved!
    const singlePoll = deduplicateAndGroupPhoenixFills(
      [makerFillA, { ...makerFillA }],
      "SOL",
    );
    expect(singlePoll.deduplicationSummary.duplicate_rows_removed).toBe(0);
    expect(singlePoll.groupedMarketOrders).toHaveLength(1);
    expect(singlePoll.groupedMarketOrders[0]!.total_base_qty).toBe(20);
    expect(singlePoll.groupedMarketOrders[0]!.fill_count).toBe(2);

    // B. Same poll repeated in a later overlapping poll -> still 20 SOL (2 duplicates removed)
    const repeatedPolls = deduplicateAndGroupPhoenixFillPolls(
      [
        [makerFillA, { ...makerFillA }],
        [{ ...makerFillA }, { ...makerFillA }],
      ],
      "SOL",
    );
    expect(repeatedPolls.deduplicationSummary.fill_polls_processed).toBe(2);
    expect(repeatedPolls.deduplicationSummary.duplicate_rows_removed).toBe(2);
    expect(repeatedPolls.groupedMarketOrders[0]!.total_base_qty).toBe(20);

    // C. 1 fill in Poll 1 and 2 identical fills in Poll 2 -> cumulative multiplicity = 20 SOL (1 duplicate removed)
    const growingMultiplicity = deduplicateAndGroupPhoenixFillPolls(
      [[makerFillA], [{ ...makerFillA }, { ...makerFillA }]],
      "SOL",
    );
    expect(growingMultiplicity.deduplicationSummary.duplicate_rows_removed).toBe(
      1,
    );
    expect(growingMultiplicity.groupedMarketOrders[0]!.total_base_qty).toBe(20);

    // D. Different timestamps or tx signatures preserved as distinct records
    const distinctPolls = deduplicateAndGroupPhoenixFillPolls(
      [
        [
          makerFillA,
          makeFill({
            txSig: "tx-twin-makers",
            baseQty: "-10",
            quoteQty: "999.5",
            price: "99.95",
            tsMs: T0_MS + 801,
          }),
          makeFill({
            txSig: "tx-other-sig",
            baseQty: "-10",
            quoteQty: "999.5",
            price: "99.95",
            tsMs: T0_MS + 800,
          }),
        ],
      ],
      "SOL",
    );
    expect(distinctPolls.groupedMarketOrders).toHaveLength(2);
    expect(
      distinctPolls.groupedMarketOrders.find(
        (g) => g.transaction_signature === "tx-twin-makers",
      )!.total_base_qty,
    ).toBe(20);

    // E. Collector surfaces hasMore: true explicitly as TRUNCATED_HAS_MORE
    let utcClock = T0_MS;
    let monoClock = 1_000;
    let obCalls = 0;
    const truncatedArt = await collectProspectivePhoenixCalibrationRun({
      runId: BASE_RUN_ID,
      symbol: "SOL",
      allowLiveExecution: true,
      snapshotPollCount: 2,
      pollIntervalMs: 1_500,
      hardMaxHttpAttempts: 10,
      nowUtcMs: () => utcClock,
      nowMonotonicMs: () => monoClock,
      sleep: async (ms) => {
        utcClock += ms;
        monoClock += ms;
      },
      transport: async (url) => {
        utcClock += 40;
        monoClock += 40;
        if (url.pathname === "/v1/view/exchange/markets") {
          return {
            status: 200,
            bodyText: JSON.stringify([
              {
                symbol: "SOL",
                assetId: 1,
                marketStatus: "active",
                metadata: { name: "Solana", assetClass: "crypto" },
                tickSize: 0.01,
                baseLotsDecimals: 2,
                takerFee: 0.00035,
                makerFee: 0.00005,
                leverageTiers: [
                  { maxLeverage: 25, maxSizeBaseLots: 100_000_000 },
                ],
                riskFactors: {
                  maintenance: 50,
                  maintenanceBps: 5000,
                  backstop: 20,
                  backstopBps: 2000,
                  highRisk: 10,
                  highRiskBps: 1000,
                },
                fundingIntervalSeconds: 3600,
                fundingPeriodSeconds: 28800,
              },
            ]),
          };
        }
        if (url.pathname === "/v1/market/SOL/stats/latest") {
          return {
            status: 200,
            bodyText: JSON.stringify({
              symbol: "SOL",
              timestamp_ms: String(utcClock - 20),
              mark_price: 100,
              oracle_price: 100,
              prev_day_mark_price: 99,
              open_interest: 10_000,
              day_volume_usd: 10_000_000,
              day_volume_base: 100_000,
              current_funding_rate: 0.0001,
              eight_hour_funding_rate: 0.0008,
              annualized_funding_rate: 0.1,
            }),
          };
        }
        if (url.pathname === "/v1/view/orderbook/SOL") {
          obCalls += 1;
          return {
            status: 200,
            bodyText: JSON.stringify({
              slot: 700_000 + obCalls * 4,
              symbol: "SOL",
              bids: [[99.95, 100]],
              asks: [[100.05, 100]],
            }),
          };
        }
        return {
          status: 200,
          bodyText: JSON.stringify({
            hasMore: true,
            data: [],
          }),
        };
      },
    });
    expect(truncatedArt.deduplication_summary.fills_truncated_has_more).toBe(
      true,
    );
    expect(truncatedArt.deduplication_summary.fills_completeness_status).toBe(
      "TRUNCATED_HAS_MORE",
    );
  });

  it("M5C-07: rejects inconsistent NORMAL snapshots, enforces full wall-clock bracket span, and requires >= 2 clock probes in authorized capture mode", async () => {
    // A. Snapshot schema rejects crossed/overflowed/discarded/inconsistent NORMAL snapshots
    const validSnap = makeSnapshot({ id: "ok", slot: 100, reqStartMs: T0_MS });
    expect(() => Spike02ERawL2SnapshotSchema.parse(validSnap)).not.toThrow();

    // Crossed best_bid >= best_ask labeled NORMAL
    expect(() =>
      Spike02ERawL2SnapshotSchema.parse({
        ...validSnap,
        best_bid: 101,
        best_ask: 99,
        bids: [[101, 100]],
        asks: [[99, 100]],
      }),
    ).toThrow();

    // Duplicate overflow labeled NORMAL
    expect(() =>
      Spike02ERawL2SnapshotSchema.parse({
        ...validSnap,
        duplicate_overflow_detected: true,
      }),
    ).toThrow();

    // Invalid discarded levels > 0 labeled NORMAL
    expect(() =>
      Spike02ERawL2SnapshotSchema.parse({
        ...validSnap,
        discarded_invalid_levels_count: 1,
      }),
    ).toThrow();

    // Level mismatch against best_bid labeled NORMAL
    expect(() =>
      Spike02ERawL2SnapshotSchema.parse({
        ...validSnap,
        bids: [[99.5, 100]], // mismatches best_bid 99.95
      }),
    ).toThrow();

    // B. High-RTT bracket span uses full wall-clock window (post.recv - pre.start)
    // pre: req=T0, rtt=1200 -> recv=T0+1200
    // post: req=T0+2200, rtt=1200 -> recv=T0+3400
    // inter-request gap = 1000ms (<=2500), BUT complete wall-clock span = 3400ms (>2500) -> EXCLUDED!
    const probes = [
      makeProbe({ id: "p1", reqStartMs: T0_MS, rttMs: 40, deltaClockMs: 0 }),
      makeProbe({
        id: "p2",
        reqStartMs: T0_MS + 5_000,
        rttMs: 40,
        deltaClockMs: 0,
      }),
    ];
    const highRttArt = runProspectiveCalibrationEngine({
      runId: BASE_RUN_ID,
      startedAtUtc: new Date(T0_MS).toISOString(),
      finishedAtUtc: new Date(T0_MS + 5_000).toISOString(),
      market: SOL_MARKET,
      clockProbes: probes,
      snapshots: [
        makeSnapshot({ id: "hr1", slot: 100, reqStartMs: T0_MS, rttMs: 1_200 }),
        makeSnapshot({
          id: "hr2",
          slot: 104,
          reqStartMs: T0_MS + 2_200,
          rttMs: 1_200,
        }),
      ],
      rawFills: [
        makeFill({
          txSig: "tx-high-rtt",
          baseQty: "-10",
          quoteQty: "999.5",
          price: "99.95",
          tsMs: T0_MS + 1_700,
        }),
      ],
    });
    expect(highRttArt.strict_paired_observations).toHaveLength(0);
    expect(highRttArt.quarantined_and_excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          transaction_signature: "tx-high-rtt",
          reason_code: "EXCLUDED_STALE_BRACKET_SPAN",
        }),
      ]),
    );

    // C. Clock probe sufficiency: 1 successful probe (missing probe-post) fails closed in AUTHORIZED_PROSPECTIVE_CAPTURE
    const oneProbeOnly = estimateClockOffsetFromProbes([probes[0]!], {
      minRequiredProbes: 2,
    });
    expect(oneProbeOnly.available).toBe(false);
    expect(oneProbeOnly.status).toBe("UNAVAILABLE_INSUFFICIENT_PROBES");
    expect(oneProbeOnly.delta_clock_ms).toBeNull();

    // Two valid probes pass with minRequiredProbes = 2 and detect clock drift
    const twoProbesDrift = estimateClockOffsetFromProbes(
      [
        makeProbe({ id: "d1", reqStartMs: T0_MS, rttMs: 40, deltaClockMs: 0 }),
        makeProbe({
          id: "d2",
          reqStartMs: T0_MS + 5_000,
          rttMs: 40,
          deltaClockMs: 600,
        }),
      ],
      { minRequiredProbes: 2 },
    );
    expect(twoProbesDrift.available).toBe(true);
    expect(twoProbesDrift.delta_clock_ms).toBe(300);
    expect(twoProbesDrift.uncertainty_guard_ms).toBe(320);

    // End-to-end live collector where probe-post fails (HTTP 503) -> fails closed with UNAVAILABLE_INSUFFICIENT_PROBES!
    let utcClock = T0_MS;
    let monoClock = 2_000;
    let statsCalls = 0;
    let obCalls = 0;
    const missingPostProbeArt = await collectProspectivePhoenixCalibrationRun({
      runId: BASE_RUN_ID,
      symbol: "SOL",
      allowLiveExecution: true,
      snapshotPollCount: 2,
      pollIntervalMs: 1_500,
      hardMaxHttpAttempts: 10,
      maxRetriesPerRequest: 0,
      nowUtcMs: () => utcClock,
      nowMonotonicMs: () => monoClock,
      sleep: async (ms) => {
        utcClock += ms;
        monoClock += ms;
      },
      transport: async (url) => {
        utcClock += 40;
        monoClock += 40;
        if (url.pathname === "/v1/view/exchange/markets") {
          return {
            status: 200,
            bodyText: JSON.stringify([
              {
                symbol: "SOL",
                assetId: 1,
                marketStatus: "active",
                metadata: { name: "Solana", assetClass: "crypto" },
                tickSize: 0.01,
                baseLotsDecimals: 2,
                takerFee: 0.00035,
                makerFee: 0.00005,
                leverageTiers: [
                  { maxLeverage: 25, maxSizeBaseLots: 100_000_000 },
                ],
                riskFactors: {
                  maintenance: 50,
                  maintenanceBps: 5000,
                  backstop: 20,
                  backstopBps: 2000,
                  highRisk: 10,
                  highRiskBps: 1000,
                },
                fundingIntervalSeconds: 3600,
                fundingPeriodSeconds: 28800,
              },
            ]),
          };
        }
        if (url.pathname === "/v1/market/SOL/stats/latest") {
          statsCalls += 1;
          if (statsCalls === 2) {
            return { status: 503, bodyText: JSON.stringify({ error: "down" }) };
          }
          return {
            status: 200,
            bodyText: JSON.stringify({
              symbol: "SOL",
              timestamp_ms: String(utcClock - 20),
              mark_price: 100,
              oracle_price: 100,
              prev_day_mark_price: 99,
              open_interest: 10_000,
              day_volume_usd: 10_000_000,
              day_volume_base: 100_000,
              current_funding_rate: 0.0001,
              eight_hour_funding_rate: 0.0008,
              annualized_funding_rate: 0.1,
            }),
          };
        }
        if (url.pathname === "/v1/view/orderbook/SOL") {
          obCalls += 1;
          return {
            status: 200,
            bodyText: JSON.stringify({
              slot: 800_000 + obCalls * 4,
              symbol: "SOL",
              bids: [[99.95, 100]],
              asks: [[100.05, 100]],
            }),
          };
        }
        return {
          status: 200,
          bodyText: JSON.stringify({
            hasMore: false,
            data: [
              makeFill({
                txSig: "tx-one-probe-blocked",
                baseQty: "-10",
                quoteQty: "999.5",
                price: "99.95",
                tsMs: T0_MS + 3_900,
              }),
            ],
          }),
        };
      },
    });
    expect(missingPostProbeArt.clock_calibration.available).toBe(false);
    expect(missingPostProbeArt.clock_calibration.status).toBe(
      "UNAVAILABLE_INSUFFICIENT_PROBES",
    );
    expect(missingPostProbeArt.strict_paired_observations).toHaveLength(0);
    expect(missingPostProbeArt.quarantined_and_excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          transaction_signature: "tx-one-probe-blocked",
          reason_code: "EXCLUDED_CLOCK_OFFSET_UNAVAILABLE",
        }),
      ]),
    );

    // D. Partial / insufficient L2 depth excluded cleanly as EXCLUDED_WALK_UNAVAILABLE_OR_PARTIAL
    const partialWalkArt = runProspectiveCalibrationEngine({
      runId: BASE_RUN_ID,
      startedAtUtc: new Date(T0_MS).toISOString(),
      finishedAtUtc: new Date(T0_MS + 5_000).toISOString(),
      market: SOL_MARKET,
      clockProbes: probes,
      snapshots: [
        makeSnapshot({
          id: "pw1",
          slot: 100,
          reqStartMs: T0_MS,
          bids: [[99.95, 10]], // only 10 SOL visible depth
        }),
        makeSnapshot({ id: "pw2", slot: 104, reqStartMs: T0_MS + 1_500 }),
      ],
      rawFills: [
        makeFill({
          txSig: "tx-exceeds-book",
          baseQty: "-500",
          quoteQty: "49900",
          price: "99.8",
          tsMs: T0_MS + 800,
        }),
      ],
    });
    expect(partialWalkArt.strict_paired_observations).toHaveLength(0);
    expect(partialWalkArt.quarantined_and_excluded).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          transaction_signature: "tx-exceeds-book",
          reason_code: "EXCLUDED_WALK_UNAVAILABLE_OR_PARTIAL",
        }),
      ]),
    );
  });

  it("M5C-08: rejects non-finite, zero, and negative inputs in classifyNotionalBucket() and computeBucketStatistics()", () => {
    for (const bad of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      0,
      -1,
      -0.01,
    ]) {
      expect(() => classifyNotionalBucket(bad), String(bad)).toThrow(
        RangeError,
      );
    }

    const empty = computeBucketStatistics("UNDER_1K", []);
    expect(empty.sample_count).toBe(0);
    expect(empty.signed_mean_error_bps).toBeNull();
    expect(empty.sample_sufficiency_status).toBe("INSUFFICIENT_SAMPLE");

    const probes = [
      makeProbe({ id: "p1", reqStartMs: T0_MS, rttMs: 40, deltaClockMs: 0 }),
    ];
    const base = runProspectiveCalibrationEngine({
      runId: BASE_RUN_ID,
      startedAtUtc: new Date(T0_MS).toISOString(),
      finishedAtUtc: new Date(T0_MS + 3_000).toISOString(),
      market: SOL_MARKET,
      clockProbes: probes,
      snapshots: [
        makeSnapshot({ id: "s1", slot: 100, reqStartMs: T0_MS }),
        makeSnapshot({ id: "s2", slot: 104, reqStartMs: T0_MS + 1_500 }),
      ],
      rawFills: [
        makeFill({
          txSig: "tx-stat-base",
          baseQty: "-10",
          quoteQty: "999.5",
          price: "99.95",
          tsMs: T0_MS + 800,
        }),
      ],
    });
    const obs = base.strict_paired_observations[0]!;

    expect(() =>
      computeBucketStatistics("UNDER_1K", [
        { ...obs, epsilon_mid_bps: Number.NaN },
      ]),
    ).toThrow(RangeError);
    expect(() =>
      computeBucketStatistics("UNDER_1K", [
        { ...obs, epsilon_mid_bps: Number.POSITIVE_INFINITY },
      ]),
    ).toThrow(RangeError);
    expect(() =>
      computeBucketStatistics("UNDER_1K", [
        { ...obs, epsilon_mid_bps: Number.NEGATIVE_INFINITY },
      ]),
    ).toThrow(RangeError);
  });

  it("M5C-09: strictly enforces RFC-4180 CSV closing-quote and line-ending rules", () => {
    // Valid cases
    expect(parseRfc4180Csv('"a""b","c,d",e\r\n1,2,\r\n')).toEqual([
      ['a"b', "c,d", "e"],
      ["1", "2", ""],
    ]);
    expect(parseRfc4180Csv('"",x\n"line1\nline2",y')).toEqual([
      ["", "x"],
      ["line1\nline2", "y"],
    ]);
    expect(parseRfc4180Csv("a,b,")).toEqual([["a", "b", ""]]);

    // Invalid cases MUST throw
    expect(() => parseRfc4180Csv('"abc"def,1\n')).toThrow();
    expect(() => parseRfc4180Csv('"abc" ,1\n')).toThrow();
    expect(() => parseRfc4180Csv('""foo,1\n')).toThrow();
    expect(() => parseRfc4180Csv('"unterminated,1\n')).toThrow();
    expect(() => parseRfc4180Csv('ab"cd,1\n')).toThrow();
    expect(() => parseRfc4180Csv("a,b\rc,d\n")).toThrow(); // bare CR invalid line ending
    expect(() => parseRfc4180Csv("")).toThrow();
  });

  it("M5C-10: verifies exact 31-column CSV schema cardinality/order and strict bounded CLI argument parsing", () => {
    // A. Exact 31-column schema cardinality and ordering
    expect(SPIKE02E_CSV_COLUMNS).toHaveLength(31);
    expect(SPIKE02E_CSV_COLUMN_COUNT).toBe(31);

    // B. Omitted optional flags use documented defaults
    expect(parseAuthorizedSpike02ECliArgs([SPIKE02E_LIVE_AUTH_FLAG])).toEqual({
      symbol: "SOL",
      snapshotPollCount: DEFAULT_LIVE_POLLS,
      hardMaxHttpAttempts: DEFAULT_LIVE_HTTP_ATTEMPTS,
    });

    // Valid explicit flags at exact ceilings pass
    expect(
      parseAuthorizedSpike02ECliArgs([
        SPIKE02E_LIVE_AUTH_FLAG,
        "--symbol=JUP",
        `--polls=${MAX_LIVE_POLLS}`,
        `--max-attempts=${MAX_LIVE_HTTP_ATTEMPTS}`,
      ]),
    ).toEqual({
      symbol: "JUP",
      snapshotPollCount: MAX_LIVE_POLLS,
      hardMaxHttpAttempts: MAX_LIVE_HTTP_ATTEMPTS,
    });

    // Missing auth flag -> SecurityGuardrailError
    expect(() =>
      parseAuthorizedSpike02ECliArgs(["--symbol=SOL", "--polls=5"]),
    ).toThrow(SecurityGuardrailError);

    // Over-limit values -> SecurityGuardrailError
    expect(() =>
      parseAuthorizedSpike02ECliArgs([
        SPIKE02E_LIVE_AUTH_FLAG,
        `--polls=${MAX_LIVE_POLLS + 1}`,
      ]),
    ).toThrow(SecurityGuardrailError);
    expect(() =>
      parseAuthorizedSpike02ECliArgs([
        SPIKE02E_LIVE_AUTH_FLAG,
        `--max-attempts=${MAX_LIVE_HTTP_ATTEMPTS + 1}`,
      ]),
    ).toThrow(SecurityGuardrailError);

    // Malformed, empty, fractional, zero, negative, below-min, duplicate, unknown flags -> MUST reject (no silent defaults!)
    const badCliCases: string[][] = [
      [SPIKE02E_LIVE_AUTH_FLAG, "--polls=abc"],
      [SPIKE02E_LIVE_AUTH_FLAG, "--polls=1.5"],
      [SPIKE02E_LIVE_AUTH_FLAG, "--polls=0"],
      [SPIKE02E_LIVE_AUTH_FLAG, "--polls=-5"],
      [SPIKE02E_LIVE_AUTH_FLAG, "--polls="],
      [SPIKE02E_LIVE_AUTH_FLAG, "--max-attempts=3"],
      [SPIKE02E_LIVE_AUTH_FLAG, "--max-attempts=0"],
      [SPIKE02E_LIVE_AUTH_FLAG, "--max-attempts=-10"],
      [SPIKE02E_LIVE_AUTH_FLAG, "--max-attempts=10.2"],
      [SPIKE02E_LIVE_AUTH_FLAG, "--max-attempts=NaN"],
      [SPIKE02E_LIVE_AUTH_FLAG, "--symbol="],
      [SPIKE02E_LIVE_AUTH_FLAG, "--polls=5", "--polls=6"],
      [SPIKE02E_LIVE_AUTH_FLAG, "--unknown-flag=1"],
    ];
    for (const argv of badCliCases) {
      expect(() => parseAuthorizedSpike02ECliArgs(argv), argv.join(" ")).toThrow();
    }
  });
});
