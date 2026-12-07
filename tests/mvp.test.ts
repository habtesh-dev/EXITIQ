import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  refreshAssessmentFreshness,
  runSimulatedMvpAssessment,
} from "../src/mvp/assessment-service.js";
import {
  MvpAssessmentRepository,
  assertIsolatedMvpDbPath,
} from "../src/mvp/database.js";
import {
  MVP_REJECTED_ASSETS,
  MVP_SIMULATED_DISCLAIMER,
  MvpAssessmentRequestSchema,
  MvpEvidenceLevelSchema,
  parseHumanAmountToBaseUnits,
  resolveSupportedAsset,
} from "../src/mvp/schema.js";
import { createMvpServer } from "../src/mvp/server.js";
import { SecurityGuardrailError } from "../src/providers/jupiter.js";
import {
  SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT,
  SPIKE02D_USDC_MINT,
  assertZeroReferenceReuse,
} from "../src/schemas/spike02d.schema.js";

const PROJECT_ROOT = resolve(process.cwd());

describe("EXITIQ MVP v0.1 — Offline Assessment Engine, SQLite Store, API & Security", () => {
  it("converts human decimal amounts to exact BigInt base units without float drift", () => {
    expect(parseHumanAmountToBaseUnits("50000", 6)).toBe("50000000000");
    expect(parseHumanAmountToBaseUnits("0.15", 9)).toBe("150000000");
    expect(parseHumanAmountToBaseUnits("12.345678", 6)).toBe("12345678");
    expect(parseHumanAmountToBaseUnits("1,000.5", 6)).toBe("1000500000");

    expect(() => parseHumanAmountToBaseUnits("0", 6)).toThrow(RangeError);
    expect(() => parseHumanAmountToBaseUnits("-5", 6)).toThrow(RangeError);
    expect(() => parseHumanAmountToBaseUnits("1.1234567", 6)).toThrow(
      RangeError,
    );
  });

  it("rejects forbidden taker/wallet fields, non-USDC exit mints, unverified ORCA, and Execution-verified level", () => {
    // Reject unknown `taker` field via .strict()
    expect(
      MvpAssessmentRequestSchema.safeParse({
        pair_id: "jup_usdc",
        output_mint: SPIKE02D_USDC_MINT,
        position_size_human: "50000",
        taker: "11111111111111111111111111111111",
      }).success,
    ).toBe(false);

    // Reject rejected ORCA mint explicitly
    const orcaMint = MVP_REJECTED_ASSETS[0]!.mint;
    expect(() => resolveSupportedAsset({ inputMint: orcaMint })).toThrow(
      /rejected/i,
    );

    // Hard-block Execution-verified evidence in MVP v0.1 schema
    expect(
      MvpEvidenceLevelSchema.safeParse("Execution-verified evidence").success,
    ).toBe(false);
  });

  it("runs simulated assessments across regimes with strict separation, zero reference reuse, and simulated labeling", async () => {
    // 1. Pure non-RFQ AMM on RAY -> USDC (10 sweeps) -> Limited evidence
    const pureRay = await runSimulatedMvpAssessment(
      {
        pair_id: "ray_usdc",
        output_mint: SPIKE02D_USDC_MINT,
        position_size_human: "50000",
        sweeps: 10,
        scenario_profile: "pure_non_rfq_amm",
        prng_seed: 20260205,
      },
      { nowEpochMs: Date.parse("2026-12-06T00:00:00.000Z") },
    );

    expect(pureRay.is_simulated).toBe(true);
    expect(pureRay.data_source_mode).toBe("SIMULATED_MOCK_DATA");
    expect(pureRay.execution_verification_status).toBe("UNVERIFIED_QUOTE_ONLY");
    expect(pureRay.counts_and_exclusions.zero_reference_reuse_verified).toBe(
      true,
    );
    expect(() => assertZeroReferenceReuse(pureRay.brackets)).not.toThrow();
    expect(pureRay.sensitivity_measurement.matched_non_rfq.valid_count).toBe(10);
    expect(pureRay.evidence_quality.evidence_level).toBe("Limited evidence");
    expect(
      pureRay.reference_and_target_observations.accounting_observations
        .neutral_accounting_statement,
    ).toBe(SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT);
    expect(
      pureRay.reference_and_target_observations.accounting_observations
        .metis_discrepancy_quotes,
    ).toBeGreaterThan(0);
    expect(pureRay.disclaimers.simulated_data_disclaimer).toBe(
      MVP_SIMULATED_DISCLAIMER,
    );
    // Ensure zero 0-100 risk score property exists anywhere in payload
    expect(JSON.stringify(pureRay)).not.toContain("risk_score");

    // 2. Single-maker RFQ concentration -> triggers single_maker_warning >= 70%
    const rfqConc = await runSimulatedMvpAssessment(
      {
        pair_id: "jup_usdc",
        output_mint: SPIKE02D_USDC_MINT,
        position_size_human: "250000",
        sweeps: 6,
        scenario_profile: "single_maker_rfq_concentrated",
        prng_seed: 42,
      },
      { nowEpochMs: Date.parse("2026-12-06T00:10:00.000Z") },
    );
    expect(
      rfqConc.provider_and_routing.rfq_maker_concentration.single_maker_warning,
    ).toBe(true);
    expect(rfqConc.disclaimers.single_maker_rfq_warning).not.toBeNull();
    expect(
      rfqConc.sensitivity_measurement.maker_stable_rfq_by_maker.length,
    ).toBe(1);

    // 3. High-churn hybrid stress -> quarantines hybrids without leaking into matched_non_rfq
    const stress = await runSimulatedMvpAssessment(
      {
        pair_id: "jup_usdc",
        output_mint: SPIKE02D_USDC_MINT,
        position_size_human: "50000",
        sweeps: 6,
        scenario_profile: "high_churn_hybrid_stress",
        prng_seed: 777,
      },
      { nowEpochMs: Date.parse("2026-12-06T00:20:00.000Z") },
    );
    const hybridBrackets = stress.brackets.filter(
      (b) => b.routing_class === "hybrid_or_unidentifiable",
    );
    expect(hybridBrackets.length).toBeGreaterThan(0);
    for (const hb of hybridBrackets) {
      expect(hb.bracketed_sensitivity_bps).toBeNull();
    }
    expect(stress.evidence_quality.evidence_level).not.toBe("Limited evidence");
  });

  it("persists and queries assessment history in SQLite and blocks historical Spike file paths", async () => {
    expect(() => assertIsolatedMvpDbPath("data/quotes.json")).toThrow(
      SecurityGuardrailError,
    );
    expect(() => assertIsolatedMvpDbPath("data/spike02b_quotes.json")).toThrow(
      SecurityGuardrailError,
    );

    const repo = new MvpAssessmentRepository(":memory:");
    try {
      const a1 = await runSimulatedMvpAssessment(
        {
          pair_id: "jup_usdc",
          output_mint: SPIKE02D_USDC_MINT,
          position_size_human: "50000",
          sweeps: 4,
          scenario_profile: "calm_mixed_meta_routing",
        },
        { nowEpochMs: Date.parse("2026-12-06T01:00:00.000Z") },
      );
      const a2 = await runSimulatedMvpAssessment(
        {
          pair_id: "ray_usdc",
          output_mint: SPIKE02D_USDC_MINT,
          position_size_human: "10000",
          sweeps: 4,
          scenario_profile: "pure_non_rfq_amm",
        },
        { nowEpochMs: Date.parse("2026-12-06T01:05:00.000Z") },
      );

      repo.saveAssessment(a1);
      repo.saveAssessment(a2);

      expect(repo.countAssessments()).toBe(2);
      const all = repo.listAssessments();
      expect(all).toHaveLength(2);
      expect(all[0]!.assessment_id).toBe(a2.assessment_id); // Newest first
      expect(all[0]!.is_simulated).toBe(true);

      const rayOnly = repo.listAssessments({ pairId: "ray_usdc" });
      expect(rayOnly).toHaveLength(1);
      expect(rayOnly[0]!.pair_id).toBe("ray_usdc");

      const loaded = repo.getAssessmentById(a1.assessment_id);
      expect(loaded).not.toBeNull();
      expect(loaded!.assessment_id).toBe(a1.assessment_id);

      // Freshness recomputation check (+10 minutes -> stale)
      const aged = refreshAssessmentFreshness(
        loaded!,
        Date.parse(loaded!.data_freshness.window_end_utc) + 600_000,
      );
      expect(aged.data_freshness.freshness_status).toBe("stale");
      expect(aged.data_freshness.age_seconds_at_read).toBe(600);
    } finally {
      repo.close();
    }
  });

  it("serves backend REST API, dashboard HTML/CSS/JS, security headers, and blocks forbidden routes", async () => {
    const bundle = createMvpServer({ dbPath: ":memory:" });

    const invoke = async (params: {
      method?: string;
      url: string;
      body?: unknown;
    }): Promise<{
      status: number;
      headers: Record<string, string>;
      text: string;
      json: () => unknown;
    }> => {
      const req = new EventEmitter() as IncomingMessage;
      req.method = params.method ?? "GET";
      req.url = params.url;
      req.headers = { "content-type": "application/json" };
      req.destroy = () => req;

      const headers: Record<string, string> = {};
      const chunks: Buffer[] = [];
      let statusCode = 200;

      const res = {
        get statusCode() {
          return statusCode;
        },
        set statusCode(val: number) {
          statusCode = val;
        },
        setHeader(key: string, value: string | number) {
          headers[key.toLowerCase()] = String(value);
        },
        end(data?: string | Buffer) {
          if (data !== undefined) {
            chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
          }
        },
      } as unknown as ServerResponse;

      const handlePromise = bundle.handleRequest(req, res);
      if (params.body !== undefined) {
        const raw =
          typeof params.body === "string"
            ? params.body
            : JSON.stringify(params.body);
        queueMicrotask(() => {
          req.emit("data", Buffer.from(raw, "utf-8"));
          req.emit("end");
        });
      }
      await handlePromise;

      const text = Buffer.concat(chunks).toString("utf-8");
      return {
        status: statusCode,
        headers,
        text,
        json: () => JSON.parse(text),
      };
    };

    try {
      // 1. Health endpoint + security headers
      const healthRes = await invoke({ url: "/api/health" });
      expect(healthRes.status).toBe(200);
      expect(healthRes.headers["x-content-type-options"]).toBe("nosniff");
      expect(healthRes.headers["x-frame-options"]).toBe("DENY");
      expect(healthRes.headers["content-security-policy"]).toContain(
        "default-src 'self'",
      );
      const health = healthRes.json() as Record<string, unknown>;
      expect(health.data_source_mode).toBe("SIMULATED_MOCK_DATA");
      expect(health.live_api_enabled).toBe(false);
      expect(health.execution_enabled).toBe(false);

      // 2. Assets catalog
      const assetsRes = await invoke({ url: "/api/assets" });
      expect(assetsRes.status).toBe(200);
      const assets = assetsRes.json() as {
        supported_assets: unknown[];
        rejected_assets: Array<{ symbol: string }>;
      };
      expect(assets.supported_assets).toHaveLength(3);
      expect(assets.rejected_assets[0]!.symbol).toBe("ORCA");

      // 3. Reject execution & wallet endpoints with 403
      const execRes = await invoke({ method: "POST", url: "/api/execute" });
      expect(execRes.status).toBe(403);
      const walletRes = await invoke({ url: "/api/wallet" });
      expect(walletRes.status).toBe(403);

      // 4. Reject taker and rejected ORCA mint via POST /api/assessments
      const badTakerRes = await invoke({
        method: "POST",
        url: "/api/assessments",
        body: {
          pair_id: "jup_usdc",
          output_mint: SPIKE02D_USDC_MINT,
          position_size_human: "50000",
          taker: "11111111111111111111111111111111",
        },
      });
      expect(badTakerRes.status).toBe(400);

      const badOrcaRes = await invoke({
        method: "POST",
        url: "/api/assessments",
        body: {
          input_mint: MVP_REJECTED_ASSETS[0]!.mint,
          output_mint: SPIKE02D_USDC_MINT,
          position_size_human: "1000",
        },
      });
      expect(badOrcaRes.status).toBe(400);

      // 5. Create simulated assessment & retrieve via history and by ID
      const createRes = await invoke({
        method: "POST",
        url: "/api/assessments",
        body: {
          pair_id: "jup_usdc",
          output_mint: SPIKE02D_USDC_MINT,
          position_size_human: "250000",
          sweeps: 5,
          scenario_profile: "calm_mixed_meta_routing",
        },
      });
      expect(createRes.status).toBe(201);
      const created = createRes.json() as {
        assessment_id: string;
        is_simulated: boolean;
        data_source_mode: string;
      };
      expect(created.is_simulated).toBe(true);
      expect(created.data_source_mode).toBe("SIMULATED_MOCK_DATA");

      const listRes = await invoke({ url: "/api/assessments" });
      expect(listRes.status).toBe(200);
      const list = listRes.json() as {
        count: number;
        assessments: Array<{ assessment_id: string }>;
      };
      expect(list.count).toBe(1);
      expect(list.assessments[0]!.assessment_id).toBe(created.assessment_id);

      const getRes = await invoke({
        url: `/api/assessments/${created.assessment_id}`,
      });
      expect(getRes.status).toBe(200);

      // 6. Serve browser dashboard HTML/CSS/JS and block path traversal
      const htmlRes = await invoke({ url: "/" });
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.text).toContain("SIMULATED MOCK DATA ONLY");
      expect(htmlRes.text).toContain("EXITIQ");

      const cssRes = await invoke({ url: "/styles.css" });
      expect(cssRes.status).toBe(200);
      const jsRes = await invoke({ url: "/app.js" });
      expect(jsRes.status).toBe(200);

      const traversalRes = await invoke({ url: "/../package.json" });
      expect([403, 404]).toContain(traversalRes.status);
    } finally {
      await bundle.close();
    }
  });

  it("MVP source files contain zero live external calls, wallet SDKs, or signing primitives", () => {
    for (const relPath of [
      "src/mvp/schema.ts",
      "src/mvp/simulator.ts",
      "src/mvp/assessment-service.ts",
      "src/mvp/database.ts",
      "src/mvp/server.ts",
      "src/mvp/start-server.ts",
    ]) {
      const content = readFileSync(resolve(PROJECT_ROOT, relPath), "utf-8");
      expect(content).not.toContain("hermes.pyth.network");
      expect(content).not.toContain("sendTransaction");
      expect(content).not.toContain("signTransaction");
      expect(content).not.toContain("@solana/web3.js");
      expect(content).not.toContain("JUPITER_API_KEY");
    }
  });
});
