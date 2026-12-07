import { z } from "zod";
import {
  Base58MintSchema,
  DECIMAL_STRING_REGEX,
  PositiveBaseUnitAmountSchema,
} from "../schemas/jupiter.schema.js";
import {
  SPIKE02D_APPROVED_PAIRS,
  SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT,
  SPIKE02D_USDC_DECIMALS,
  SPIKE02D_USDC_MINT,
  Spike02DBracketSchema,
  Spike02DOutputPopulationSchema,
  Spike02DPairIdSchema,
  Spike02DRawObservationSchema,
  Spike02DRoutingClassSchema,
  Spike02DTierStatsSchema,
  type Spike02DPairConfig,
  type Spike02DPairId,
} from "../schemas/spike02d.schema.js";
import { RfqConcentrationIntelligenceSchema } from "./rfq-intelligence.js";

export const MVP_SPEC_VERSION = "0.1.0-mvp-simulated";

export const MVP_SIMULATED_DISCLAIMER =
  "SIMULATED MOCK DATA ONLY: All quotes, route plans, makers, and sensitivities in this assessment were generated locally by EXITIQ's deterministic offline simulator. No live Jupiter API, Solana RPC, or Pyth network request was made. Never interpret simulated data as live market liquidity.";

export const MVP_EXECUTION_DISCLAIMER =
  "Read-only quote assessment only. EXITIQ did not connect a wallet, simulate a transaction, or execute a swap on-chain. Quoted rates are indicative, expire rapidly, and do not guarantee fillability, realized slippage, MEV protection, or settlement outcome.";

export const MVP_PROVIDER_ESTIMATE_DISCLAIMER =
  "Provider-reported priceImpact reflects an internal USD reference valuation deviation and may report non-zero impact even on small null-control trades. It is isolated from EXITIQ's bracketed position-size sensitivity.";

export const MVP_SINGLE_MAKER_WARNING_TEXT =
  "Counterparty concentration notice: >= 70% of target quotes in this assessment were supplied by a single private RFQ maker. Private RFQ liquidity is non-binding and may widen or withdraw abruptly under volatile market conditions.";

export interface MvpAssetMetadata {
  pairId: Spike02DPairId;
  inputSymbol: string;
  inputName: string;
  inputMint: string;
  inputDecimals: number;
  outputSymbol: "USDC";
  outputMint: string;
  outputDecimals: number;
  referenceAmountHuman: string;
  referenceAmountBaseUnits: string;
  presetSizesHuman: readonly string[];
  simulatedSpotReferenceUsdc: string;
  approvalStatus: Spike02DPairConfig["approvalStatus"];
  verificationBasis: string;
}

export interface MvpRejectedAsset {
  symbol: string;
  name: string;
  mint: string;
  status: "REJECTED_UNVERIFIED";
  reason: string;
}

export const MVP_SUPPORTED_ASSETS: readonly MvpAssetMetadata[] = [
  {
    pairId: "jup_usdc",
    inputSymbol: "JUP",
    inputName: "Jupiter",
    inputMint: SPIKE02D_APPROVED_PAIRS.jup_usdc.inputMint,
    inputDecimals: SPIKE02D_APPROVED_PAIRS.jup_usdc.inputDecimals,
    outputSymbol: "USDC",
    outputMint: SPIKE02D_USDC_MINT,
    outputDecimals: SPIKE02D_USDC_DECIMALS,
    referenceAmountHuman: "50",
    referenceAmountBaseUnits: "50000000",
    presetSizesHuman: ["50", "5000", "50000", "125000", "250000"],
    simulatedSpotReferenceUsdc: "0.182682",
    approvalStatus: "approved_arm_1",
    verificationBasis: SPIKE02D_APPROVED_PAIRS.jup_usdc.verificationBasis,
  },
  {
    pairId: "ray_usdc",
    inputSymbol: "RAY",
    inputName: "Raydium",
    inputMint: SPIKE02D_APPROVED_PAIRS.ray_usdc.inputMint,
    inputDecimals: SPIKE02D_APPROVED_PAIRS.ray_usdc.inputDecimals,
    outputSymbol: "USDC",
    outputMint: SPIKE02D_USDC_MINT,
    outputDecimals: SPIKE02D_USDC_DECIMALS,
    referenceAmountHuman: "10",
    referenceAmountBaseUnits: "10000000",
    presetSizesHuman: ["10", "1000", "10000", "25000", "50000"],
    simulatedSpotReferenceUsdc: "1.047200",
    approvalStatus: "approved_arm_2",
    verificationBasis: SPIKE02D_APPROVED_PAIRS.ray_usdc.verificationBasis,
  },
  {
    pairId: "jitosol_usdc",
    inputSymbol: "JitoSOL",
    inputName: "Jito Staked SOL",
    inputMint: SPIKE02D_APPROVED_PAIRS.jitosol_usdc.inputMint,
    inputDecimals: SPIKE02D_APPROVED_PAIRS.jitosol_usdc.inputDecimals,
    outputSymbol: "USDC",
    outputMint: SPIKE02D_USDC_MINT,
    outputDecimals: SPIKE02D_USDC_DECIMALS,
    referenceAmountHuman: "0.15",
    referenceAmountBaseUnits: "150000000",
    presetSizesHuman: ["0.15", "15", "150", "350", "700"],
    simulatedSpotReferenceUsdc: "71.050000",
    approvalStatus: "approved_backup",
    verificationBasis: SPIKE02D_APPROVED_PAIRS.jitosol_usdc.verificationBasis,
  },
];

export const MVP_REJECTED_ASSETS: readonly MvpRejectedAsset[] = [
  {
    symbol: "ORCA",
    name: "Orca",
    mint: "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE",
    status: "REJECTED_UNVERIFIED",
    reason:
      "Rejected in Technical Spike 02D preflight: primary issuer documentation and offline repository price evidence unavailable.",
  },
];

export const MvpScenarioProfileSchema = z.enum([
  "calm_mixed_meta_routing",
  "pure_non_rfq_amm",
  "single_maker_rfq_concentrated",
  "high_churn_hybrid_stress",
]);
export type MvpScenarioProfile = z.infer<typeof MvpScenarioProfileSchema>;

export const MVP_SCENARIO_DESCRIPTIONS: Record<
  MvpScenarioProfile,
  { label: string; summary: string }
> = {
  calm_mixed_meta_routing: {
    label: "Calm Mixed Meta-Routing (Spike 02B Profile)",
    summary:
      "Simulates default Jupiter V2 meta-routing: pure non-RFQ Metis references with large targets switching to private RFQ maker FkaLnX and occasional aggregator+rfq hybrids.",
  },
  pure_non_rfq_amm: {
    label: "Pure Non-RFQ AMM Depth (Metis Only)",
    summary:
      "Simulates consistent 3-leg confirmed non-RFQ aggregator routing across all brackets, illustrating Limited evidence when sweeps >= 8.",
  },
  single_maker_rfq_concentrated: {
    label: "Single-Maker RFQ Concentration",
    summary:
      "Simulates maker-stable private RFQ routing dominated by a single counterparty, triggering single-maker concentration warnings.",
  },
  high_churn_hybrid_stress: {
    label: "High Churn & Hybrid Quarantine Stress",
    summary:
      "Simulates frequent router transitions, aggregator+rfq hybrid targets, and elevated reference drift, triggering quarantine and Insufficient evidence downgrades.",
  },
};

/**
 * Exact string-to-BigInt converter for human token decimal inputs (zero IEEE-754 float math).
 */
export function parseHumanAmountToBaseUnits(
  humanAmount: string,
  decimals: number,
): string {
  const trimmed = humanAmount.trim().replace(/,/g, "");
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
    throw new RangeError(
      `Position size "${humanAmount}" must be a positive decimal number`,
    );
  }
  const parts = trimmed.split(".");
  const wholePart = parts[0]!;
  const fracPart = parts[1] ?? "";

  if (fracPart.length > decimals) {
    throw new RangeError(
      `Position size "${humanAmount}" has ${fracPart.length} decimal places, exceeding token precision (${decimals})`,
    );
  }

  const paddedFrac = fracPart.padEnd(decimals, "0");
  const combined = `${wholePart}${paddedFrac}`.replace(/^0+(?=\d)/, "");
  const asBigInt = BigInt(combined);
  if (asBigInt <= 0n) {
    throw new RangeError("Position size must be strictly greater than zero");
  }
  return asBigInt.toString();
}

export function resolveSupportedAsset(params: {
  pairId?: string;
  inputMint?: string;
}): MvpAssetMetadata {
  if (params.pairId) {
    const match = MVP_SUPPORTED_ASSETS.find((a) => a.pairId === params.pairId);
    if (match) {
      return match;
    }
    throw new RangeError(
      `Unsupported pair_id "${params.pairId}". Supported pairs: ${MVP_SUPPORTED_ASSETS.map((a) => a.pairId).join(", ")}`,
    );
  }
  if (params.inputMint) {
    const rejected = MVP_REJECTED_ASSETS.find(
      (r) => r.mint === params.inputMint,
    );
    if (rejected) {
      throw new RangeError(
        `Asset ${rejected.symbol} (${rejected.mint}) is explicitly rejected: ${rejected.reason}`,
      );
    }
    const match = MVP_SUPPORTED_ASSETS.find(
      (a) => a.inputMint === params.inputMint,
    );
    if (match) {
      return match;
    }
    throw new RangeError(
      `Mint "${params.inputMint}" is not in EXITIQ MVP v0.1's verified token registry`,
    );
  }
  throw new RangeError("Either pair_id or input_mint is required");
}

/**
 * Strict assessment creation request schema. Rejects unknown keys including
 * `taker`, `wallet`, `userPublicKey`, `execute`, and `apiKey`.
 */
export const MvpAssessmentRequestSchema = z
  .object({
    pair_id: Spike02DPairIdSchema.optional(),
    input_mint: Base58MintSchema.optional(),
    output_mint: z.literal(SPIKE02D_USDC_MINT).default(SPIKE02D_USDC_MINT),
    position_size_human: z.string().trim().min(1).max(32),
    sweeps: z.number().int().min(3).max(10).default(8),
    scenario_profile: MvpScenarioProfileSchema.default(
      "calm_mixed_meta_routing",
    ),
    prng_seed: z.number().int().min(0).max(2_147_483_647).optional(),
  })
  .strict()
  .refine((d) => Boolean(d.pair_id || d.input_mint), {
    message: "Either pair_id or input_mint must be supplied",
  });

export type MvpAssessmentRequest = z.infer<typeof MvpAssessmentRequestSchema>;

/**
 * Allowed MVP v0.1 Evidence Levels.
 * NOTE: `"Execution-verified evidence"` is HARD-BLOCKED from MVP v0.1 schema!
 */
export const MvpEvidenceLevelSchema = z.enum([
  "Insufficient evidence",
  "Exploratory evidence",
  "Limited evidence",
]);
export type MvpEvidenceLevel = z.infer<typeof MvpEvidenceLevelSchema>;

export const MvpFreshnessStatusSchema = z.enum([
  "live_snapshot",
  "recent",
  "stale",
  "historical",
]);
export type MvpFreshnessStatus = z.infer<typeof MvpFreshnessStatusSchema>;

export const MvpAssessmentResultSchema = z.object({
  spec_version: z.literal(MVP_SPEC_VERSION),
  assessment_id: z.string().uuid(),
  assessment_timestamp_utc: z.string().datetime({ offset: true }),
  is_simulated: z.literal(true),
  data_source_mode: z.literal("SIMULATED_MOCK_DATA"),
  scenario_profile: MvpScenarioProfileSchema,
  prng_seed: z.number().int().min(0),
  read_only: z.literal(true),
  taker_supplied: z.literal(false),
  execution_verification_status: z.literal("UNVERIFIED_QUOTE_ONLY"),
  pair: z.object({
    pair_id: Spike02DPairIdSchema,
    input_mint: Base58MintSchema,
    input_symbol: z.string().min(1),
    input_name: z.string().min(1),
    input_decimals: z.number().int().min(0).max(18),
    output_mint: z.literal(SPIKE02D_USDC_MINT),
    output_symbol: z.literal("USDC"),
    output_decimals: z.literal(SPIKE02D_USDC_DECIMALS),
    verification_basis: z.string().min(1),
  }),
  position: z.object({
    target_size_base_units: PositiveBaseUnitAmountSchema,
    target_size_human: z.string().min(1),
    reference_size_base_units: PositiveBaseUnitAmountSchema,
    reference_size_human: z.string().min(1),
    approx_target_notional_usdc: z.string().regex(DECIMAL_STRING_REGEX),
    approx_reference_notional_usdc: z.string().regex(DECIMAL_STRING_REGEX),
  }),
  provider_and_routing: z.object({
    quote_provider: z.literal("SIMULATED_JUPITER_SWAP_V2_MOCK"),
    routing_mode: z.literal("default_meta_routing_only"),
    authenticated: z.literal(false),
    dominant_target_routing_class: Spike02DRoutingClassSchema,
    dominant_target_router: z.string().min(1).nullable(),
    rfq_maker_concentration: z.object({
      rfq_target_quotes: z.number().int().min(0),
      distinct_target_makers: z.number().int().min(0),
      top_maker_identity: z.string().min(1).nullable(),
      top_maker_share_pct: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
      single_maker_warning: z.boolean(),
    }),
    hybrid_target_quotes_observed: z.number().int().min(0),
    hybrid_reference_quotes_observed: z.number().int().min(0),
    routing_class_counts: z.record(
      Spike02DRoutingClassSchema,
      z.number().int().min(0),
    ),
    output_population_counts: z.record(
      Spike02DOutputPopulationSchema,
      z.number().int().min(0),
    ),
  }),
  reference_and_target_observations: z.object({
    reference_median_implied_rate: z
      .string()
      .regex(DECIMAL_STRING_REGEX)
      .nullable(),
    target_median_implied_rate: z
      .string()
      .regex(DECIMAL_STRING_REGEX)
      .nullable(),
    provider_estimates_isolated: z.object({
      label: z.literal(
        "PROVIDER_USD_REFERENCE_DEVIATION_NOT_MEASURED_SENSITIVITY",
      ),
      provider_price_impact_pct_median: z
        .string()
        .regex(DECIMAL_STRING_REGEX)
        .nullable(),
      usd_ref_deviation_bps_median: z
        .string()
        .regex(DECIMAL_STRING_REGEX)
        .nullable(),
    }),
    accounting_observations: z.object({
      total_discrepancy_quotes: z.number().int().min(0),
      metis_discrepancy_quotes: z.number().int().min(0),
      neutral_accounting_statement: z.literal(
        SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT,
      ),
    }),
  }),
  sensitivity_measurement: z.object({
    formula_id: z.literal("exact_bigint_linear_time_bracket_v1"),
    rounding_policy: z.literal("exact_bigint_half_away_from_zero_2dp"),
    sign_convention: z.literal(
      "negative_bps_means_target_receives_less_output_per_input_than_interpolated_reference",
    ),
    sampling_topology: z.literal("unchained_independent_brackets"),
    primary_display_stratum: z.enum([
      "matched_non_rfq",
      "maker_stable_rfq",
      "ref_stable_target_switched_diagnostic",
      "none",
    ]),
    primary_display_median_bps: z
      .string()
      .regex(DECIMAL_STRING_REGEX)
      .nullable(),
    matched_non_rfq: Spike02DTierStatsSchema,
    maker_stable_rfq_by_maker: z.array(Spike02DTierStatsSchema),
    ref_stable_target_switched_diagnostic: Spike02DTierStatsSchema,
    null_control_baseline: z.object({
      matched_non_rfq: Spike02DTierStatsSchema,
      maker_stable_rfq_by_maker: z.array(Spike02DTierStatsSchema),
    }),
  }),
  counts_and_exclusions: z.object({
    sweeps_completed: z.number().int().min(0),
    planned_quotes: z.number().int().min(0),
    completed_http_200: z.number().int().min(0),
    target_brackets_total: z.number().int().min(0),
    target_brackets_strict_valid: z.number().int().min(0),
    target_brackets_diagnostic_switched: z.number().int().min(0),
    target_brackets_excluded_or_quarantined: z.number().int().min(0),
    null_brackets_total: z.number().int().min(0),
    null_brackets_strict_valid: z.number().int().min(0),
    zero_reference_reuse_verified: z.literal(true),
  }),
  data_freshness: z.object({
    window_start_utc: z.string().datetime({ offset: true }),
    window_end_utc: z.string().datetime({ offset: true }),
    age_seconds_at_read: z.number().int().min(0),
    freshness_status: MvpFreshnessStatusSchema,
  }),
  evidence_quality: z.object({
    evidence_level: MvpEvidenceLevelSchema,
    evidence_level_rationale: z.string().min(1),
    dimensions: z.object({
      observation_completeness: z.object({
        http_200_pct: z.string().regex(DECIMAL_STRING_REGEX),
        schema_valid_pct: z.string().regex(DECIMAL_STRING_REGEX),
      }),
      sample_sufficiency: z.object({
        strict_valid_target_brackets: z.number().int().min(0),
        diagnostic_switched_target_brackets: z.number().int().min(0),
        strict_valid_null_brackets: z.number().int().min(0),
        distinct_sweeps: z.number().int().min(0),
        sampling_topology: z.literal("unchained_independent_brackets"),
      }),
      routing_stability: z.object({
        strict_match_rate_pct: z.string().regex(DECIMAL_STRING_REGEX),
        target_router_switch_count: z.number().int().min(0),
        ref_instability_count: z.number().int().min(0),
      }),
      maker_identifiability: z.object({
        identifiable_target_pct: z.string().regex(DECIMAL_STRING_REGEX),
        hybrid_or_unidentifiable_target_count: z.number().int().min(0),
        top_maker_share_pct: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
      }),
      reference_stability: z.object({
        max_abs_ref_drift_bps: z
          .string()
          .regex(DECIMAL_STRING_REGEX)
          .nullable(),
        max_bracket_span_ms: z.number().int().min(0).nullable(),
        null_control_range_bps: z
          .string()
          .regex(DECIMAL_STRING_REGEX)
          .nullable(),
      }),
      data_freshness: z.object({
        status: MvpFreshnessStatusSchema,
        is_simulated: z.literal(true),
      }),
      measurement_uncertainty: z.object({
        primary_iqr_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
        primary_mad_bps: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
        primary_min_max_span_bps: z
          .string()
          .regex(DECIMAL_STRING_REGEX)
          .nullable(),
      }),
      execution_verification: z.object({
        status: z.literal("UNVERIFIED_QUOTE_ONLY"),
      }),
    }),
  }),
  confidence_limitations: z.array(z.string().min(1)),
  known_unknowns: z.array(z.string().min(1)),
  disclaimers: z.object({
    simulated_data_disclaimer: z.literal(MVP_SIMULATED_DISCLAIMER),
    execution_disclaimer: z.literal(MVP_EXECUTION_DISCLAIMER),
    provider_estimate_disclaimer: z.literal(MVP_PROVIDER_ESTIMATE_DISCLAIMER),
    accounting_disclaimer: z.literal(SPIKE02D_NEUTRAL_ACCOUNTING_STATEMENT),
    single_maker_rfq_warning: z.string().nullable(),
  }),
  rfq_concentration_intelligence: RfqConcentrationIntelligenceSchema.optional(),
  brackets: z.array(
    Spike02DBracketSchema.extend({
      is_simulated: z.literal(true),
    }),
  ),
  observations: z.array(
    Spike02DRawObservationSchema.extend({
      is_simulated: z.literal(true),
    }),
  ),
});

export type MvpAssessmentResult = z.infer<typeof MvpAssessmentResultSchema>;

export interface MvpAssessmentHistorySummary {
  assessment_id: string;
  created_at_utc: string;
  data_source_mode: "SIMULATED_MOCK_DATA";
  is_simulated: true;
  pair_id: Spike02DPairId;
  input_symbol: string;
  output_symbol: "USDC";
  target_size_human: string;
  target_size_base_units: string;
  approx_target_notional_usdc: string;
  scenario_profile: MvpScenarioProfile;
  evidence_level: MvpEvidenceLevel;
  primary_display_stratum: string;
  primary_display_median_bps: string | null;
  target_brackets_strict_valid: number;
  target_brackets_diagnostic_switched: number;
  target_brackets_excluded_or_quarantined: number;
}
