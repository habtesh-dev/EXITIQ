import http from "node:http";
import net from "node:net";
import { describe, expect, it } from "vitest";
import {
  refreshAssessmentFreshness,
  runSimulatedMvpAssessment,
} from "../src/mvp/assessment-service.js";
import { loadHistoricalSpike02DArchive } from "../src/mvp/historical-02d.js";
import { createMvpServer } from "../src/mvp/server.js";
import { attachServerStartupErrorHandler } from "../src/mvp/start-server.js";
import { SPIKE02D_USDC_MINT } from "../src/schemas/spike02d.schema.js";

async function listenOnEphemeralLocalhost(
  server: http.Server,
): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    server.once("error", rejectPort);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", rejectPort);
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        rejectPort(new Error("Unexpected server address"));
        return;
      }
      resolvePort(addr.port);
    });
  });
}

async function sendChunkedPost(params: {
  port: number;
  path: string;
  chunks: string[];
}): Promise<{ status: number; body: string }> {
  return new Promise((resolveRes, rejectRes) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: params.port,
        path: params.path,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Transfer-Encoding": "chunked",
        },
      },
      (res) => {
        const parts: Buffer[] = [];
        res.on("data", (d: Buffer) => parts.push(d));
        res.on("end", () => {
          resolveRes({
            status: res.statusCode ?? 0,
            body: Buffer.concat(parts).toString("utf-8"),
          });
        });
      },
    );

    req.on("error", (err) => {
      // If server closed connection after sending 413 while late chunks were still writing,
      // wait for the response event rather than failing prematurely.
      if ((err as NodeJS.ErrnoException).code === "ECONNRESET") {
        return;
      }
      rejectRes(err);
    });

    for (const chunk of params.chunks) {
      req.write(chunk);
    }
    req.end();
  });
}

describe("EXITIQ Phase 3B — UAT Defect Remediation Regression Suite", () => {
  it("UAT-ISSUE-01: returns clean HTTP 413 JSON over live TCP for oversized bodies (declared & chunked), handles disconnects, and serves subsequent valid requests", async () => {
    const bundle = createMvpServer({ dbPath: ":memory:" });
    const port = await listenOnEphemeralLocalhost(bundle.server);
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Oversized body (> 64 KiB) with declared Content-Length via real fetch()
      const oversizedPayload = `{"pad":"${"A".repeat(70_000)}"}`;
      const resDeclared = await fetch(`${baseUrl}/api/assessments`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: baseUrl,
        },
        body: oversizedPayload,
      });
      expect(resDeclared.status).toBe(413);
      const declaredJson = (await resDeclared.json()) as { error?: string };
      expect(declaredJson.error).toMatch(/exceeded maximum allowed size/i);
      expect(bundle.repository.countAssessments()).toBe(0);

      // 2. Oversized chunked streaming body (> 64 KiB) without Content-Length
      const chunkedRes = await sendChunkedPost({
        port,
        path: "/api/assessments",
        chunks: [
          '{"pad":"',
          "B".repeat(35_000),
          "C".repeat(35_000),
          '"}',
        ],
      });
      expect(chunkedRes.status).toBe(413);
      const chunkedJson = JSON.parse(chunkedRes.body) as { error?: string };
      expect(chunkedJson.error).toMatch(/exceeded maximum allowed size/i);
      expect(bundle.repository.countAssessments()).toBe(0);

      // 3. Abrupt client disconnect mid-request must not crash the server
      await new Promise<void>((resolveDone) => {
        const rawSocket = net.connect(port, "127.0.0.1", () => {
          rawSocket.write(
            `POST /api/assessments HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{"partial":`,
          );
          setTimeout(() => {
            rawSocket.destroy();
            resolveDone();
          }, 25);
        });
        rawSocket.on("error", () => resolveDone());
      });

      // 4. Subsequent valid POST still succeeds with HTTP 201 and persists cleanly
      const validRes = await fetch(`${baseUrl}/api/assessments`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: baseUrl,
        },
        body: JSON.stringify({
          pair_id: "jup_usdc",
          output_mint: SPIKE02D_USDC_MINT,
          position_size_human: "50000",
          sweeps: 3,
          scenario_profile: "pure_non_rfq_amm",
          prng_seed: 3101,
        }),
      });
      expect(validRes.status).toBe(201);
      const created = (await validRes.json()) as {
        assessment_id: string;
        is_simulated: boolean;
      };
      expect(created.is_simulated).toBe(true);
      expect(bundle.repository.countAssessments()).toBe(1);
    } finally {
      await bundle.close();
    }
  });

  it("UAT-ISSUE-02: anchors simulated timestamps backward so window_end_utc is never in the future, freshness advances accurately, and historical archive timestamps remain untouched", async () => {
    const t0 = Date.parse("2026-12-06T12:00:00.000Z");

    const runA = await runSimulatedMvpAssessment(
      {
        pair_id: "ray_usdc",
        output_mint: SPIKE02D_USDC_MINT,
        position_size_human: "50000",
        sweeps: 6,
        scenario_profile: "pure_non_rfq_amm",
        prng_seed: 20260301,
      },
      { nowEpochMs: t0 },
    );

    const runB = await runSimulatedMvpAssessment(
      {
        pair_id: "ray_usdc",
        output_mint: SPIKE02D_USDC_MINT,
        position_size_human: "50000",
        sweeps: 6,
        scenario_profile: "pure_non_rfq_amm",
        prng_seed: 20260301,
      },
      { nowEpochMs: t0 },
    );

    // Deterministic timestamps & exact measurement reproducibility
    expect(runA.data_freshness.window_end_utc).toBe("2026-12-06T12:00:00.000Z");
    expect(runA.assessment_timestamp_utc).toBe("2026-12-06T12:00:00.000Z");
    expect(runA.data_freshness.window_start_utc).toBe(
      runB.data_freshness.window_start_utc,
    );
    expect(
      Date.parse(runA.data_freshness.window_start_utc),
    ).toBeLessThan(Date.parse(runA.data_freshness.window_end_utc));
    expect(runA.sensitivity_measurement.primary_display_median_bps).toBe(
      runB.sensitivity_measurement.primary_display_median_bps,
    );

    // Every simulated observation timestamp stays within [window_start_utc, window_end_utc]
    const startMs = Date.parse(runA.data_freshness.window_start_utc);
    const endMs = Date.parse(runA.data_freshness.window_end_utc);
    for (const obs of runA.observations) {
      const obsMs = Date.parse(obs.timestamp_utc);
      expect(obsMs).toBeGreaterThanOrEqual(startMs);
      expect(obsMs).toBeLessThanOrEqual(endMs);
    }

    // Initial age is valid (0s) and advances realistically across repeated reads without resetting
    expect(runA.data_freshness.age_seconds_at_read).toBe(0);
    expect(runA.data_freshness.freshness_status).toBe("live_snapshot");

    const read1 = refreshAssessmentFreshness(runA, t0 + 5_000);
    expect(read1.data_freshness.age_seconds_at_read).toBe(5);
    expect(read1.data_freshness.freshness_status).toBe("live_snapshot");

    const read2 = refreshAssessmentFreshness(read1, t0 + 75_000);
    expect(read2.data_freshness.age_seconds_at_read).toBe(75);
    expect(read2.data_freshness.freshness_status).toBe("recent");
    expect(read2.data_freshness.window_end_utc).toBe(
      runA.data_freshness.window_end_utc,
    );

    // Future timestamps never produce negative age
    const futureRead = refreshAssessmentFreshness(runA, t0 - 30_000);
    expect(futureRead.data_freshness.age_seconds_at_read).toBe(0);

    // Live wall-clock run ends <= Date.now() (never projected into the future)
    const wallRun = await runSimulatedMvpAssessment({
      pair_id: "jup_usdc",
      output_mint: SPIKE02D_USDC_MINT,
      position_size_human: "50000",
      sweeps: 3,
      scenario_profile: "calm_mixed_meta_routing",
    });
    expect(Date.parse(wallRun.data_freshness.window_end_utc)).toBeLessThanOrEqual(
      Date.now(),
    );
    expect(wallRun.is_simulated).toBe(true);
    expect(wallRun.data_source_mode).toBe("SIMULATED_MOCK_DATA");

    // Historical Spike 02D archive timestamps remain strictly untouched
    const archive = loadHistoricalSpike02DArchive();
    expect(archive.is_live_market_data).toBe(false);
    expect(archive.arms[0].provenance.started_at_utc).toMatch(/^2026-12-05T/);
    expect(archive.arms[1].provenance.started_at_utc).toMatch(/^2026-12-05T/);
  });

  it("UAT-ISSUE-03: handles occupied localhost port (EADDRINUSE) cleanly with actionable diagnostic and preserves unexpected error visibility", async () => {
    // Occupy an ephemeral localhost port with a real TCP listener
    const blocker = net.createServer();
    const occupiedPort = await new Promise<number>((resolvePort, rejectPort) => {
      blocker.once("error", rejectPort);
      blocker.listen(0, "127.0.0.1", () => {
        const addr = blocker.address();
        if (!addr || typeof addr === "string") {
          rejectPort(new Error("Unexpected blocker address"));
          return;
        }
        resolvePort(addr.port);
      });
    });

    const bundle = createMvpServer({ dbPath: ":memory:" });
    try {
      const errorMessages: string[] = [];
      let exitCode: number | null = null;

      await new Promise<void>((resolveHandled) => {
        attachServerStartupErrorHandler({
          server: bundle.server,
          host: "127.0.0.1",
          port: occupiedPort,
          close: bundle.close,
          onErrorLog: (msg) => errorMessages.push(msg),
          onExit: (code) => {
            exitCode = code;
            resolveHandled();
          },
        });
        bundle.server.listen(occupiedPort, "127.0.0.1");
      });

      expect(exitCode).toBe(1);
      expect(errorMessages).toHaveLength(1);
      expect(errorMessages[0]).toContain(`http://127.0.0.1:${occupiedPort}`);
      expect(errorMessages[0]).toContain("EADDRINUSE");
      expect(errorMessages[0]).toContain("PORT=");

      // Verify unexpected non-EADDRINUSE errors remain clearly visible
      const bundle2 = createMvpServer({ dbPath: ":memory:" });
      const unexpectedLogs: string[] = [];
      let unexpectedExit: number | null = null;
      await new Promise<void>((resolveHandled) => {
        attachServerStartupErrorHandler({
          server: bundle2.server,
          host: "127.0.0.1",
          port: 443,
          close: bundle2.close,
          onErrorLog: (msg) => unexpectedLogs.push(msg),
          onExit: (code) => {
            unexpectedExit = code;
            resolveHandled();
          },
        });
        const syntheticErr = Object.assign(new Error("permission denied"), {
          code: "EACCES",
        });
        bundle2.server.emit("error", syntheticErr);
      });

      expect(unexpectedExit).toBe(1);
      expect(unexpectedLogs[0]).toContain("EACCES");
      expect(unexpectedLogs[0]).toContain("permission denied");
    } finally {
      await new Promise<void>((resolveClose) =>
        blocker.close(() => resolveClose()),
      );
    }
  });
});
