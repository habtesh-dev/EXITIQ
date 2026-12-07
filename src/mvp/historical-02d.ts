import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { divideBigIntHalfUp } from "../schemas/spike02a.schema.js";
import {
  SPIKE02D_APPROVED_PAIRS,
  SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT,
  Spike02DBracketsArtifactSchema,
  Spike02DRawArtifactSchema,
  assertZeroReferenceReuse,
  computeExactTierStats,
  type Spike02DBracketsArtifact,
  type Spike02DPairId,
  type Spike02DRawArtifact,
  type Spike02DTierName,
  type Spike02DTierStats,
} from "../schemas/spike02d.schema.js";
import {
  analyzeRfqConcentrationAndRouting,
  type RfqConcentrationIntelligence,
} from "./rfq-intelligence.js";

export const HISTORICAL_02D_BANNER =
  "HISTORICAL EXPERIMENT ARCHIVE (2026-12-05 UTC) — READ-ONLY TECHNICAL SPIKE 02D OBSERVATIONS · NOT CURRENT LIVE MARKET QUOTES";

export interface Historical02DSubStratifiedTier {
  tier: Spike02DTierName;
  target_size_human: string;
  target_size_base_units: string;
  approx_notional_usdc: string;
  strict_matched_non_rfq: Spike02DTierStats;
  strict_maker_stable_rfq: Spike02DTierStats[];
  diagnostic_metis_ref_to_rfq_target: Spike02DTierStats;
  diagnostic_rfq_ref_to_other_maker_target: Spike02DTierStats;
  quarantined_hybrid_count: number;
  excluded_ref_unstable_count: number;
}

export interface Historical02DArmView {
  pair_id: Spike02DPairId;
  arm_label: string;
  input_symbol: string;
  output_symbol: "USDC";
  input_mint: string;
  output_mint: string;
  input_decimals: number;
  output_decimals: number;
  provenance: {
    spike_id: "TECHNICAL_SPIKE_02D";
    data_source_mode: "HISTORICAL_EXPERIMENT_ARCHIVE";
    is_live_market_data: false;
    run_id: string;
    prng_seed: number;
    started_at_utc: string;
    finished_at_utc: string;
    endpoint: string;
    sweeps_completed: number;
    sweeps_planned: number;
    total_http_attempts: number;
    hard_max_http_attempts: number;
    http_200_count: number;
    abort_reason: string | null;
    zero_reference_reuse_verified: true;
    source_files: readonly [string, string];
  };
  accounting_summary: {
    fee_bps: number | null;
    fee_mint: string | null;
    metis_total_quotes: number;
    metis_discrepancy_quotes: number;
    jupiterz_total_quotes: number;
    jupiterz_discrepancy_quotes: number;
    neutral_accounting_statement: string;
  };
  median_reference_rate_usdc: string;
  tiers: Historical02DSubStratifiedTier[];
  /** RFQ concentration & routing intelligence specifically for non-null ($10k-$53k) exit tiers. */
  non_null_rfq_intelligence: RfqConcentrationIntelligence;
  /** Full-arm RFQ concentration & routing intelligence across all 30 brackets. */
  full_arm_rfq_intelligence: RfqConcentrationIntelligence;
}

export interface Historical02DArchivePayload {
  data_source_mode: "HISTORICAL_EXPERIMENT_ARCHIVE";
  is_live_market_data: false;
  historical_banner: string;
  core_finding: {
    non_null_target_quotes_total: number;
    non_null_targets_via_top_maker: number;
    top_maker_identity: string | null;
    non_null_strict_same_router_non_rfq_brackets: number;
    total_http_200_responses: number;
    combined_http_attempts: number;
    combined_hard_ceiling: number;
    supported_interpretation: string;
    scope_disclaimer: string;
  };
  arms: readonly [Historical02DArmView, Historical02DArmView];
}

function loadValidatedArm(
  dataDir: string,
  prefix: "spike02d_jup" | "spike02d_ray",
): {
  raw: Spike02DRawArtifact;
  brackets: Spike02DBracketsArtifact;
  sourceFiles: readonly [string, string];
} {
  const quotesFile = `data/${prefix}_quotes.json`;
  const bracketsFile = `data/${prefix}_brackets.json`;
  const raw = Spike02DRawArtifactSchema.parse(
    JSON.parse(readFileSync(resolve(dataDir, `${prefix}_quotes.json`), "utf-8")),
  );
  const brackets = Spike02DBracketsArtifactSchema.parse(
    JSON.parse(
      readFileSync(resolve(dataDir, `${prefix}_brackets.json`), "utf-8"),
    ),
  );
  assertZeroReferenceReuse(brackets.brackets);
  return { raw, brackets, sourceFiles: [quotesFile, bracketsFile] };
}

function buildArmView(
  raw: Spike02DRawArtifact,
  brackets: Spike02DBracketsArtifact,
  sourceFiles: readonly [string, string],
): Historical02DArmView {
  const pair = SPIKE02D_APPROVED_PAIRS[raw.pair_id];

  // Compute exact median reference rate (USDC per 1 input token, 6 dp)
  const refRatesScaled = raw.observations
    .filter(
      (o) => o.quote_role !== "target" && o.output_amount_base_units !== null,
    )
    .map(
      (o) =>
        (BigInt(o.output_amount_base_units!) * 10n ** BigInt(raw.input_decimals)) /
        BigInt(o.input_amount_base_units),
    )
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const medRateScaled =
    refRatesScaled.length > 0
      ? refRatesScaled[Math.floor(refRatesScaled.length / 2)]!
      : 0n;
  const medianRefRateStr = divideBigIntHalfUp(medRateScaled, 1_000_000n, 6);

  // Strictly sub-stratified tier summaries (NEVER pooling metis-ref with 5g1mPD-ref!)
  const tiers: Historical02DSubStratifiedTier[] = pair.tiers.map((tierSpec) => {
    const tierBrackets = brackets.brackets.filter(
      (b) => b.tier === tierSpec.tier,
    );
    const approxNotional = divideBigIntHalfUp(
      BigInt(tierSpec.amountBaseUnits) * medRateScaled,
      10n ** BigInt(raw.input_decimals) * 1_000_000n,
      2,
    );

    const strictNonRfq = computeExactTierStats({
      tier: tierSpec.tier,
      targetSizeBaseUnits: tierSpec.amountBaseUnits,
      targetSizeHuman: tierSpec.amountHuman,
      makerIdentity: "NOT_APPLICABLE",
      entries: tierBrackets
        .filter(
          (b) =>
            b.diagnostic_sub_class === "strict_matched_non_rfq" &&
            b.bracketed_sensitivity_bps !== null,
        )
        .map((b) => ({
          sweepIndex: b.sweep_index,
          sensitivityBps: b.bracketed_sensitivity_bps!,
        })),
    });

    const diagMetisToRfq = computeExactTierStats({
      tier: tierSpec.tier,
      targetSizeBaseUnits: tierSpec.amountBaseUnits,
      targetSizeHuman: tierSpec.amountHuman,
      makerIdentity: null,
      entries: tierBrackets
        .filter(
          (b) =>
            b.diagnostic_sub_class ===
              "ref_stable_non_rfq__target_router_changed" &&
            b.diagnostic_target_switched_sensitivity_bps !== null,
        )
        .map((b) => ({
          sweepIndex: b.sweep_index,
          sensitivityBps: b.diagnostic_target_switched_sensitivity_bps!,
        })),
    });

    const diagRfqMakerSwitch = computeExactTierStats({
      tier: tierSpec.tier,
      targetSizeBaseUnits: tierSpec.amountBaseUnits,
      targetSizeHuman: tierSpec.amountHuman,
      makerIdentity: null,
      entries: tierBrackets
        .filter(
          (b) =>
            b.diagnostic_sub_class ===
              "ref_maker_stable__target_maker_changed" &&
            b.diagnostic_target_switched_sensitivity_bps !== null,
        )
        .map((b) => ({
          sweepIndex: b.sweep_index,
          sensitivityBps: b.diagnostic_target_switched_sensitivity_bps!,
        })),
    });

    const strictRfqMakers = brackets.summary_maker_stable_rfq_by_maker.filter(
      (s) => s.tier === tierSpec.tier && s.valid_count > 0,
    );

    return {
      tier: tierSpec.tier,
      target_size_human: tierSpec.amountHuman,
      target_size_base_units: tierSpec.amountBaseUnits,
      approx_notional_usdc: approxNotional,
      strict_matched_non_rfq: strictNonRfq,
      strict_maker_stable_rfq: strictRfqMakers,
      diagnostic_metis_ref_to_rfq_target: diagMetisToRfq,
      diagnostic_rfq_ref_to_other_maker_target: diagRfqMakerSwitch,
      quarantined_hybrid_count: tierBrackets.filter(
        (b) => b.routing_class === "hybrid_or_unidentifiable",
      ).length,
      excluded_ref_unstable_count: tierBrackets.filter(
        (b) =>
          b.diagnostic_sub_class === "ref_router_changed" ||
          b.diagnostic_sub_class === "ref_maker_changed",
      ).length,
    };
  });

  // Accounting summary
  const metisObs = raw.observations.filter((o) => o.router === "metis");
  const jupzObs = raw.observations.filter((o) => o.router === "jupiterz");

  // Non-null ($10k-$53k) exit tiers RFQ intelligence vs full-arm intelligence
  const nonNullBrackets = brackets.brackets.filter((b) => !b.is_null_control);
  const nonNullRefObs = raw.observations.filter(
    (o) => o.tier !== "null_control" && o.quote_role !== "target",
  );
  const nonNullTargetObs = raw.observations.filter(
    (o) => o.tier !== "null_control" && o.quote_role === "target",
  );

  const nonNullRfqIntel = analyzeRfqConcentrationAndRouting({
    brackets: nonNullBrackets,
    referenceQuotes: nonNullRefObs,
    targetQuotes: nonNullTargetObs,
    contextLabel: `Historical Technical Spike 02D ${pair.inputSymbol} -> USDC non-null exit tiers (${raw.started_at_utc} to ${raw.finished_at_utc})`,
  });

  const fullArmRfqIntel = analyzeRfqConcentrationAndRouting({
    brackets: brackets.brackets,
    referenceQuotes: raw.observations.filter((o) => o.quote_role !== "target"),
    targetQuotes: raw.observations.filter((o) => o.quote_role === "target"),
    contextLabel: `Historical Technical Spike 02D ${pair.inputSymbol} -> USDC full arm (${raw.started_at_utc} to ${raw.finished_at_utc})`,
  });

  return {
    pair_id: raw.pair_id,
    arm_label: raw.arm_label,
    input_symbol: pair.inputSymbol,
    output_symbol: "USDC",
    input_mint: raw.input_mint,
    output_mint: raw.output_mint,
    input_decimals: raw.input_decimals,
    output_decimals: raw.output_decimals,
    provenance: {
      spike_id: "TECHNICAL_SPIKE_02D",
      data_source_mode: "HISTORICAL_EXPERIMENT_ARCHIVE",
      is_live_market_data: false,
      run_id: raw.run_id,
      prng_seed: raw.prng_seed,
      started_at_utc: raw.started_at_utc,
      finished_at_utc: raw.finished_at_utc,
      endpoint: raw.endpoint,
      sweeps_completed: raw.sweeps_completed,
      sweeps_planned: raw.sweeps_planned,
      total_http_attempts: raw.total_http_attempts,
      hard_max_http_attempts: raw.hard_max_http_attempts,
      http_200_count: raw.observations.filter((o) => o.http_status === 200)
        .length,
      abort_reason: raw.abort_reason,
      zero_reference_reuse_verified: true,
      source_files: sourceFiles,
    },
    accounting_summary: {
      fee_bps: raw.observations[0]?.fee_bps ?? null,
      fee_mint: raw.observations[0]?.fee_mint ?? null,
      metis_total_quotes: metisObs.length,
      metis_discrepancy_quotes: metisObs.filter(
        (o) => o.accounting_observations.length > 0,
      ).length,
      jupiterz_total_quotes: jupzObs.length,
      jupiterz_discrepancy_quotes: jupzObs.filter(
        (o) => o.accounting_observations.length > 0,
      ).length,
      neutral_accounting_statement: SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT,
    },
    median_reference_rate_usdc: medianRefRateStr,
    tiers,
    non_null_rfq_intelligence: nonNullRfqIntel,
    full_arm_rfq_intelligence: fullArmRfqIntel,
  };
}

/**
 * Loads and verifies the read-only Historical Technical Spike 02D archive
 * (`JUP -> USDC` and `RAY -> USDC`) directly from raw JSON datasets on disk.
 * Never mutates historical files and never represents them as live market quotes.
 */
export function loadHistoricalSpike02DArchive(
  dataDir: string = resolve(process.cwd(), "data"),
): Historical02DArchivePayload {
  const jup = loadValidatedArm(dataDir, "spike02d_jup");
  const ray = loadValidatedArm(dataDir, "spike02d_ray");

  const jupView = buildArmView(jup.raw, jup.brackets, jup.sourceFiles);
  const rayView = buildArmView(ray.raw, ray.brackets, ray.sourceFiles);

  // Verify exact combined non-null target concentration directly from raw data
  const nonNullTargets = [
    ...jup.raw.observations.filter(
      (o) => o.tier !== "null_control" && o.quote_role === "target",
    ),
    ...ray.raw.observations.filter(
      (o) => o.tier !== "null_control" && o.quote_role === "target",
    ),
  ];
  const makerCounts = new Map<string, number>();
  for (const o of nonNullTargets) {
    const maker =
      typeof o.unknown_fields.maker === "string"
        ? o.unknown_fields.maker.trim()
        : null;
    if (maker) {
      makerCounts.set(maker, (makerCounts.get(maker) ?? 0) + 1);
    }
  }
  const topMaker = [...makerCounts.entries()].sort((a, b) => b[1] - a[1])[0];

  const nonNullStrictNonRfq =
    jupView.non_null_rfq_intelligence.population_counts
      .strict_same_router_non_rfq +
    rayView.non_null_rfq_intelligence.population_counts
      .strict_same_router_non_rfq;

  return {
    data_source_mode: "HISTORICAL_EXPERIMENT_ARCHIVE",
    is_live_market_data: false,
    historical_banner: HISTORICAL_02D_BANNER,
    core_finding: {
      non_null_target_quotes_total: nonNullTargets.length,
      non_null_targets_via_top_maker: topMaker?.[1] ?? 0,
      top_maker_identity: topMaker?.[0] ?? null,
      non_null_strict_same_router_non_rfq_brackets: nonNullStrictNonRfq,
      total_http_200_responses:
        jupView.provenance.http_200_count + rayView.provenance.http_200_count,
      combined_http_attempts:
        jupView.provenance.total_http_attempts +
        rayView.provenance.total_http_attempts,
      combined_hard_ceiling: 200,
      supported_interpretation:
        "Reference-stable, cross-venue meta-routed quote sensitivity with observed single-maker RFQ concentration.",
      scope_disclaimer:
        "Limited strictly to the tested assets (JUP -> USDC, RAY -> USDC), position sizes (~$10k–$53k), Jupiter Swap API V2 unauthenticated default meta-routing, independent unchained bracket methodology, and the 2026-12-05T21:11Z–22:13Z UTC experiment window. Historical archive only — NOT current live market quotes and NOT guaranteed execution.",
    },
    arms: [jupView, rayView],
  };
}
