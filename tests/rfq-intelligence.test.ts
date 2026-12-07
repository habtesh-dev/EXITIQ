import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runSimulatedMvpAssessment } from "../src/mvp/assessment-service.js";
import {
  HISTORICAL_02D_BANNER,
  loadHistoricalSpike02DArchive,
} from "../src/mvp/historical-02d.js";
import { createMvpServer } from "../src/mvp/server.js";
import {
  SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT,
  SPIKE02D_USDC_MINT,
} from "../src/schemas/spike02d.schema.js";

const PROJECT_ROOT = resolve(process.cwd());

describe("EXITIQ Post-02D — RFQ Concentration Intelligence & Historical Archive", () => {
  it("verifies exact Spike 02D live findings from raw datasets without pooling strict and diagnostic populations", () => {
    const archive = loadHistoricalSpike02DArchive();

    expect(archive.data_source_mode).toBe("HISTORICAL_EXPERIMENT_ARCHIVE");
    expect(archive.is_live_market_data).toBe(false);
    expect(archive.historical_banner).toBe(HISTORICAL_02D_BANNER);

    // Core finding verified directly against raw Spike 02D JSON files
    expect(archive.core_finding.non_null_target_quotes_total).toBe(40);
    expect(archive.core_finding.non_null_targets_via_top_maker).toBe(39);
    expect(archive.core_finding.top_maker_identity).toMatch(/^FkaLnX/);
    expect(archive.core_finding.non_null_strict_same_router_non_rfq_brackets).toBe(1);
    expect(archive.core_finding.total_http_200_responses).toBe(180);
    expect(archive.core_finding.combined_http_attempts).toBe(180);

    const [jupArm, rayArm] = archive.arms;

    // Arm 1: JUP -> USDC strict vs sub-stratified diagnostic verification
    expect(jupArm.pair_id).toBe("jup_usdc");
    expect(jupArm.provenance.run_id).toBe("0138df54-277d-4ba2-bfce-4371b422b56d");
    expect(jupArm.provenance.is_live_market_data).toBe(false);
    expect(jupArm.accounting_summary.metis_total_quotes).toBe(47);
    expect(jupArm.accounting_summary.metis_discrepancy_quotes).toBe(47);
    expect(jupArm.accounting_summary.jupiterz_discrepancy_quotes).toBe(0);
    expect(jupArm.accounting_summary.neutral_accounting_statement).toBe(
      SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT,
    );

    // Null 50 JUP (strict n=5, +0.27 bps)
    expect(jupArm.tiers[0]!.strict_matched_non_rfq.valid_count).toBe(5);
    expect(jupArm.tiers[0]!.strict_matched_non_rfq.median_bps).toBe("0.27");

    // 50,000 JUP: 0 strict, 4 metis-ref (-3.63 bps) kept SEPARATE from 3 5g1mPD-ref (-3.09 bps)
    expect(jupArm.tiers[1]!.strict_matched_non_rfq.valid_count).toBe(0);
    expect(
      jupArm.tiers[1]!.diagnostic_metis_ref_to_rfq_target.valid_count,
    ).toBe(4);
    expect(
      jupArm.tiers[1]!.diagnostic_metis_ref_to_rfq_target.median_bps,
    ).toBe("-3.63");
    expect(
      jupArm.tiers[1]!.diagnostic_rfq_ref_to_other_maker_target.valid_count,
    ).toBe(3);
    expect(
      jupArm.tiers[1]!.diagnostic_rfq_ref_to_other_maker_target.median_bps,
    ).toBe("-3.09");

    // 250,000 JUP: 1 strict (-19.33 bps) separate from 2 metis-ref (-25.35 bps) and 1 5g1mPD-ref (-16.92 bps)
    expect(jupArm.tiers[2]!.strict_matched_non_rfq.valid_count).toBe(1);
    expect(jupArm.tiers[2]!.strict_matched_non_rfq.median_bps).toBe("-19.33");
    expect(
      jupArm.tiers[2]!.diagnostic_metis_ref_to_rfq_target.valid_count,
    ).toBe(2);
    expect(
      jupArm.tiers[2]!.diagnostic_metis_ref_to_rfq_target.median_bps,
    ).toBe("-25.35");
    expect(
      jupArm.tiers[2]!.diagnostic_rfq_ref_to_other_maker_target.valid_count,
    ).toBe(1);
    expect(
      jupArm.tiers[2]!.diagnostic_rfq_ref_to_other_maker_target.median_bps,
    ).toBe("-16.92");

    // JUP non-null RFQ concentration intelligence
    expect(jupArm.non_null_rfq_intelligence.concentration_level).toBe(
      "HIGH_SINGLE_MAKER_CONCENTRATION",
    );
    expect(jupArm.non_null_rfq_intelligence.pure_amm_depth_claim_permitted).toBe(
      false,
    );
    expect(
      jupArm.non_null_rfq_intelligence.maker_overlap_between_ref_and_target
        .shared_makers,
    ).toEqual([]);

    // Arm 2: RAY -> USDC verification
    expect(rayArm.pair_id).toBe("ray_usdc");
    expect(rayArm.provenance.run_id).toBe("25372c16-f16b-46fc-ae0a-ad1f0400be69");
    expect(rayArm.accounting_summary.metis_total_quotes).toBe(68);
    expect(rayArm.accounting_summary.metis_discrepancy_quotes).toBe(68);
    expect(rayArm.accounting_summary.jupiterz_discrepancy_quotes).toBe(0);

    expect(rayArm.tiers[0]!.strict_matched_non_rfq.valid_count).toBe(8);
    expect(rayArm.tiers[0]!.strict_matched_non_rfq.median_bps).toBe("-0.01");
    expect(rayArm.tiers[1]!.strict_matched_non_rfq.valid_count).toBe(0);
    expect(
      rayArm.tiers[1]!.diagnostic_metis_ref_to_rfq_target.valid_count,
    ).toBe(9);
    expect(
      rayArm.tiers[1]!.diagnostic_metis_ref_to_rfq_target.median_bps,
    ).toBe("-12.64");
    expect(rayArm.tiers[2]!.strict_matched_non_rfq.valid_count).toBe(0);
    expect(
      rayArm.tiers[2]!.diagnostic_metis_ref_to_rfq_target.valid_count,
    ).toBe(9);
    expect(
      rayArm.tiers[2]!.diagnostic_metis_ref_to_rfq_target.median_bps,
    ).toBe("-40.75");
    expect(rayArm.non_null_rfq_intelligence.concentration_level).toBe(
      "HIGH_SINGLE_MAKER_CONCENTRATION",
    );
    expect(rayArm.non_null_rfq_intelligence.pure_amm_depth_claim_permitted).toBe(
      false,
    );
  });

  it("populates evidence-backed RFQ concentration intelligence on simulated MVP assessments", async () => {
    const pureAmm = await runSimulatedMvpAssessment({
      pair_id: "ray_usdc",
      output_mint: SPIKE02D_USDC_MINT,
      position_size_human: "50000",
      sweeps: 6,
      scenario_profile: "pure_non_rfq_amm",
      prng_seed: 101,
    });
    expect(pureAmm.rfq_concentration_intelligence).toBeDefined();
    expect(
      pureAmm.rfq_concentration_intelligence!.pure_amm_depth_claim_permitted,
    ).toBe(true);
    expect(pureAmm.rfq_concentration_intelligence!.concentration_level).toBe(
      "DISPERSED_OR_NON_RFQ",
    );

    const rfqHeavy = await runSimulatedMvpAssessment({
      pair_id: "jup_usdc",
      output_mint: SPIKE02D_USDC_MINT,
      position_size_human: "250000",
      sweeps: 6,
      scenario_profile: "single_maker_rfq_concentrated",
      prng_seed: 202,
    });
    expect(rfqHeavy.rfq_concentration_intelligence).toBeDefined();
    expect(
      rfqHeavy.rfq_concentration_intelligence!.pure_amm_depth_claim_permitted,
    ).toBe(false);
    expect(rfqHeavy.rfq_concentration_intelligence!.concentration_level).toBe(
      "HIGH_SINGLE_MAKER_CONCENTRATION",
    );
    expect(
      rfqHeavy.rfq_concentration_intelligence!.observed_routing_transitions
        .length,
    ).toBeGreaterThan(0);
  });

  it("serves GET /api/research/spike02d as read-only historical archive with security headers and UI hooks", async () => {
    const bundle = createMvpServer({ dbPath: ":memory:" });
    try {
      const req = new EventEmitter() as IncomingMessage;
      req.method = "GET";
      req.url = "/api/research/spike02d";
      req.headers = {};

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
        setHeader(k: string, v: string | number) {
          headers[k.toLowerCase()] = String(v);
        },
        end(data?: string | Buffer) {
          if (data !== undefined) {
            chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
          }
        },
      } as unknown as ServerResponse;

      await bundle.handleRequest(req, res);
      expect(statusCode).toBe(200);
      expect(headers["x-content-type-options"]).toBe("nosniff");
      const body = JSON.parse(Buffer.concat(chunks).toString("utf-8")) as {
        data_source_mode: string;
        is_live_market_data: boolean;
        core_finding: { non_null_targets_via_top_maker: number };
        arms: unknown[];
      };
      expect(body.data_source_mode).toBe("HISTORICAL_EXPERIMENT_ARCHIVE");
      expect(body.is_live_market_data).toBe(false);
      expect(body.core_finding.non_null_targets_via_top_maker).toBe(39);
      expect(body.arms).toHaveLength(2);
    } finally {
      await bundle.close();
    }

    // Verify UI assets expose RFQ Concentration Intelligence & Historical 02D archive view
    const html = readFileSync(
      resolve(PROJECT_ROOT, "public/index.html"),
      "utf-8",
    );
    const js = readFileSync(resolve(PROJECT_ROOT, "public/app.js"), "utf-8");
    expect(html).toContain("Historical Research · Spike 02D");
    expect(js).toContain("RFQ Concentration Intelligence");
    expect(js).toContain("Pure AMM Depth Claim:");
    expect(js).toContain("HISTORICAL 2026-12-05 · NOT LIVE");
    expect(js).toContain("/api/research/spike02d");
  });
});
