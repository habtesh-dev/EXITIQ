import { z } from "zod";
import { DECIMAL_STRING_REGEX } from "../schemas/jupiter.schema.js";
import { divideBigIntHalfUp } from "../schemas/spike02a.schema.js";
import type {
  Spike02DBracket,
  Spike02DRawObservation,
} from "../schemas/spike02d.schema.js";

export const RfqConcentrationLevelSchema = z.enum([
  "HIGH_SINGLE_MAKER_CONCENTRATION",
  "MODERATE_MAKER_CONCENTRATION",
  "DISPERSED_OR_NON_RFQ",
]);
export type RfqConcentrationLevel = z.infer<typeof RfqConcentrationLevelSchema>;

export const RoutingTransitionEntrySchema = z.object({
  transition_key: z.string().min(1),
  reference_routing: z.string().min(1),
  target_routing: z.string().min(1),
  diagnostic_sub_class: z.string().min(1),
  population_bucket: z.enum([
    "strict_matched",
    "diagnostic_target_switched",
    "quarantined_hybrid",
    "excluded_ref_unstable",
    "excluded_incomplete",
  ]),
  bracket_count: z.number().int().min(0),
  share_pct: z.string().regex(DECIMAL_STRING_REGEX),
  explanation: z.string().min(1),
});
export type RoutingTransitionEntry = z.infer<
  typeof RoutingTransitionEntrySchema
>;

export const MakerShareEntrySchema = z.object({
  maker_identity: z.string().min(1),
  quote_count: z.number().int().min(0),
  share_of_role_pct: z.string().regex(DECIMAL_STRING_REGEX),
  share_of_rfq_role_pct: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
});
export type MakerShareEntry = z.infer<typeof MakerShareEntrySchema>;

export const RfqConcentrationIntelligenceSchema = z.object({
  supported_interpretation: z.string().min(1),
  concentration_level: RfqConcentrationLevelSchema,
  pure_amm_depth_claim_permitted: z.boolean(),
  scope_limitation_note: z.string().min(1),
  population_counts: z.object({
    total_brackets: z.number().int().min(0),
    strict_same_router_non_rfq: z.number().int().min(0),
    strict_rfq_maker_stable: z.number().int().min(0),
    diagnostic_metis_ref_to_rfq_target: z.number().int().min(0),
    diagnostic_rfq_ref_to_other_maker_target: z.number().int().min(0),
    diagnostic_rfq_ref_to_other_router_target: z.number().int().min(0),
    quarantined_hybrid_or_unidentifiable: z.number().int().min(0),
    excluded_ref_unstable: z.number().int().min(0),
    excluded_incomplete_or_gate_failed: z.number().int().min(0),
  }),
  reference_routing_summary: z.object({
    total_reference_quotes: z.number().int().min(0),
    non_rfq_aggregator_quotes: z.number().int().min(0),
    rfq_quotes: z.number().int().min(0),
    hybrid_quotes: z.number().int().min(0),
    makers: z.array(MakerShareEntrySchema),
  }),
  target_routing_summary: z.object({
    total_target_quotes: z.number().int().min(0),
    non_rfq_aggregator_quotes: z.number().int().min(0),
    rfq_quotes: z.number().int().min(0),
    hybrid_quotes: z.number().int().min(0),
    rfq_target_share_pct: z.string().regex(DECIMAL_STRING_REGEX),
    top_maker_identity: z.string().min(1).nullable(),
    top_maker_target_share_pct: z.string().regex(DECIMAL_STRING_REGEX).nullable(),
    distinct_target_makers: z.number().int().min(0),
    makers: z.array(MakerShareEntrySchema),
  }),
  maker_overlap_between_ref_and_target: z.object({
    shared_makers: z.array(z.string().min(1)),
    reference_only_makers: z.array(z.string().min(1)),
    target_only_makers: z.array(z.string().min(1)),
    explanation: z.string().min(1),
  }),
  observed_routing_transitions: z.array(RoutingTransitionEntrySchema),
  router_switching_explanations: z.array(z.string().min(1)),
  evidence_limitations: z.array(z.string().min(1)),
});
export type RfqConcentrationIntelligence = z.infer<
  typeof RfqConcentrationIntelligenceSchema
>;

function pct2(num: number, den: number): string {
  if (den <= 0) return "0.00";
  return divideBigIntHalfUp(BigInt(num) * 100n, BigInt(den), 2);
}

function shortMaker(maker: string | null): string {
  if (!maker) return "unknown";
  if (
    maker === "NOT_APPLICABLE" ||
    maker === "UNIDENTIFIABLE" ||
    maker === "UNIDENTIFIABLE_HYBRID"
  ) {
    return maker;
  }
  return maker.length > 12 ? `${maker.slice(0, 6)}...` : maker;
}

function describeRefRouting(b: Spike02DBracket): string {
  if (b.ref_pre_router !== b.ref_post_router) {
    return `unstable (${b.ref_pre_router ?? "?"} -> ${b.ref_post_router ?? "?"})`;
  }
  if (
    b.ref_pre_route_type === "hybrid_aggregator_rfq" ||
    b.ref_post_route_type === "hybrid_aggregator_rfq"
  ) {
    return `${b.ref_pre_router ?? "metis"} (aggregator+rfq hybrid)`;
  }
  if (
    b.ref_pre_route_type === "confirmed_non_rfq_aggregator" &&
    b.ref_post_route_type === "confirmed_non_rfq_aggregator"
  ) {
    return `${b.ref_pre_router ?? "metis"} (confirmed non-RFQ)`;
  }
  if (
    b.ref_pre_route_type === "confirmed_rfq_identifiable_maker" &&
    b.ref_post_route_type === "confirmed_rfq_identifiable_maker"
  ) {
    if (b.ref_pre_maker_identity === b.ref_post_maker_identity) {
      return `${b.ref_pre_router ?? "jupiterz"}:${shortMaker(b.ref_pre_maker_identity)} (RFQ)`;
    }
    return `${b.ref_pre_router ?? "jupiterz"} (maker switched ${shortMaker(b.ref_pre_maker_identity)} -> ${shortMaker(b.ref_post_maker_identity)})`;
  }
  return `${b.ref_pre_router ?? "unknown"} (${b.ref_pre_route_type})`;
}

function describeTargetRouting(b: Spike02DBracket): string {
  if (b.target_route_type === "hybrid_aggregator_rfq") {
    return `${b.target_router ?? "metis"} (aggregator+rfq hybrid, maker: null)`;
  }
  if (b.target_route_type === "confirmed_non_rfq_aggregator") {
    return `${b.target_router ?? "metis"} (confirmed non-RFQ)`;
  }
  if (b.target_route_type === "confirmed_rfq_identifiable_maker") {
    return `${b.target_router ?? "jupiterz"}:${shortMaker(b.target_maker_identity)} (private RFQ)`;
  }
  return `${b.target_router ?? "unknown"} (${b.target_route_type})`;
}

function explainTransition(subClass: Spike02DBracket["diagnostic_sub_class"]): {
  bucket: RoutingTransitionEntry["population_bucket"];
  explanation: string;
} {
  switch (subClass) {
    case "strict_matched_non_rfq":
      return {
        bucket: "strict_matched",
        explanation:
          "All three bracket legs (R_pre, T, R_post) remained on the same confirmed non-RFQ aggregator router with zero embedded RFQ legs.",
      };
    case "strict_rfq_maker_stable":
      return {
        bucket: "strict_matched",
        explanation:
          "All three bracket legs remained on the same RFQ router with the exact same identifiable Base58 maker.",
      };
    case "ref_stable_non_rfq__target_router_changed":
      return {
        bucket: "diagnostic_target_switched",
        explanation:
          "Small reference quotes (R_pre, R_post) stayed on a stable non-RFQ aggregator, while the larger target quote switched to a different router (typically a private RFQ maker). Kept strictly separate from pure non-RFQ AMM results.",
      };
    case "ref_maker_stable__target_maker_changed":
      return {
        bucket: "diagnostic_target_switched",
        explanation:
          "Reference quotes stayed on one RFQ maker while the target quote switched to a different RFQ maker (maker specialization by size). Kept strictly separate from single-maker RFQ results.",
      };
    case "ref_stable_rfq__target_router_changed":
      return {
        bucket: "diagnostic_target_switched",
        explanation:
          "Reference quotes stayed on a stable RFQ maker while the target quote switched to a different top-level router. Kept strictly separate from strict matched populations.",
      };
    case "hybrid_in_reference":
    case "hybrid_in_target":
    case "unidentifiable_route_or_maker":
      return {
        bucket: "quarantined_hybrid",
        explanation:
          "At least one leg contained an aggregator+rfq hybrid (e.g., embedded JupiterRfqV2 with maker: null) or unidentifiable venue. Quarantined from sensitivity summaries with zero interpolation.",
      };
    case "ref_router_changed":
    case "ref_maker_changed":
      return {
        bucket: "excluded_ref_unstable",
        explanation:
          "Reference regime shifted between R_pre and R_post; excluded with zero interpolation so reference-venue noise cannot contaminate sensitivity.",
      };
    default:
      return {
        bucket: "excluded_incomplete",
        explanation:
          "Bracket failed completeness, timestamp monotonicity, span (<=12,000 ms), or reference-drift (<=25 bps) gates; excluded with zero interpolation.",
      };
  }
}

function summarizeRoleQuotes(quotes: readonly Spike02DRawObservation[]): {
  total: number;
  nonRfq: number;
  rfq: number;
  hybrid: number;
  makerCounts: Map<string, number>;
  makers: MakerShareEntry[];
} {
  let nonRfq = 0;
  let rfq = 0;
  let hybrid = 0;
  const makerCounts = new Map<string, number>();

  for (const o of quotes) {
    const swapType =
      typeof o.unknown_fields.swapType === "string"
        ? o.unknown_fields.swapType.trim().toLowerCase()
        : "";
    const hasRfqLeg =
      Array.isArray(o.route_plan) &&
      o.route_plan.some((l) =>
        (l.swapInfo?.label ?? "").toLowerCase().includes("rfq"),
      );
    const maker =
      typeof o.unknown_fields.maker === "string" &&
      o.unknown_fields.maker.trim().length >= 32
        ? o.unknown_fields.maker.trim()
        : null;

    if (swapType === "aggregator+rfq" || (swapType === "aggregator" && hasRfqLeg)) {
      hybrid += 1;
    } else if (swapType === "aggregator") {
      nonRfq += 1;
    } else if (swapType === "rfq") {
      rfq += 1;
      if (maker) {
        makerCounts.set(maker, (makerCounts.get(maker) ?? 0) + 1);
      }
    }
  }

  const total = quotes.length;
  const makers: MakerShareEntry[] = [...makerCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([maker, count]) => ({
      maker_identity: maker,
      quote_count: count,
      share_of_role_pct: pct2(count, total),
      share_of_rfq_role_pct: rfq > 0 ? pct2(count, rfq) : null,
    }));

  return { total, nonRfq, rfq, hybrid, makerCounts, makers };
}

/**
 * Computes evidence-backed RFQ Concentration Intelligence & Router-Switching
 * diagnostics from evaluated Spike 02D / MVP brackets and raw observations.
 *
 * Strictly preserves strict non-RFQ vs. target-switched diagnostic populations
 * without pooling, and never claims pure AMM depth when target quotes route to RFQ.
 */
export function analyzeRfqConcentrationAndRouting(params: {
  brackets: readonly Spike02DBracket[];
  referenceQuotes: readonly Spike02DRawObservation[];
  targetQuotes: readonly Spike02DRawObservation[];
  contextLabel: string;
}): RfqConcentrationIntelligence {
  const { brackets, referenceQuotes, targetQuotes, contextLabel } = params;

  const refSummary = summarizeRoleQuotes(referenceQuotes);
  const tgtSummary = summarizeRoleQuotes(targetQuotes);

  const counts = {
    total_brackets: brackets.length,
    strict_same_router_non_rfq: 0,
    strict_rfq_maker_stable: 0,
    diagnostic_metis_ref_to_rfq_target: 0,
    diagnostic_rfq_ref_to_other_maker_target: 0,
    diagnostic_rfq_ref_to_other_router_target: 0,
    quarantined_hybrid_or_unidentifiable: 0,
    excluded_ref_unstable: 0,
    excluded_incomplete_or_gate_failed: 0,
  };

  const transitionMap = new Map<
    string,
    {
      refLabel: string;
      tgtLabel: string;
      subClass: Spike02DBracket["diagnostic_sub_class"];
      count: number;
    }
  >();

  for (const b of brackets) {
    switch (b.diagnostic_sub_class) {
      case "strict_matched_non_rfq":
        counts.strict_same_router_non_rfq += 1;
        break;
      case "strict_rfq_maker_stable":
        counts.strict_rfq_maker_stable += 1;
        break;
      case "ref_stable_non_rfq__target_router_changed":
        counts.diagnostic_metis_ref_to_rfq_target += 1;
        break;
      case "ref_maker_stable__target_maker_changed":
        counts.diagnostic_rfq_ref_to_other_maker_target += 1;
        break;
      case "ref_stable_rfq__target_router_changed":
        counts.diagnostic_rfq_ref_to_other_router_target += 1;
        break;
      case "hybrid_in_reference":
      case "hybrid_in_target":
      case "unidentifiable_route_or_maker":
        counts.quarantined_hybrid_or_unidentifiable += 1;
        break;
      case "ref_router_changed":
      case "ref_maker_changed":
        counts.excluded_ref_unstable += 1;
        break;
      default:
        counts.excluded_incomplete_or_gate_failed += 1;
        break;
    }

    const refLabel = describeRefRouting(b);
    const tgtLabel = describeTargetRouting(b);
    const key = `${b.diagnostic_sub_class}::${refLabel} => ${tgtLabel}`;
    const existing = transitionMap.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      transitionMap.set(key, {
        refLabel,
        tgtLabel,
        subClass: b.diagnostic_sub_class,
        count: 1,
      });
    }
  }

  const observedTransitions: RoutingTransitionEntry[] = [
    ...transitionMap.entries(),
  ]
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .map(([key, item]) => {
      const meta = explainTransition(item.subClass);
      return {
        transition_key: key,
        reference_routing: item.refLabel,
        target_routing: item.tgtLabel,
        diagnostic_sub_class: item.subClass,
        population_bucket: meta.bucket,
        bracket_count: item.count,
        share_pct: pct2(item.count, brackets.length),
        explanation: meta.explanation,
      };
    });

  // Reference vs. Target maker overlap analysis
  const refMakerSet = new Set(refSummary.makerCounts.keys());
  const tgtMakerSet = new Set(tgtSummary.makerCounts.keys());
  const sharedMakers = [...refMakerSet].filter((m) => tgtMakerSet.has(m)).sort();
  const refOnlyMakers = [...refMakerSet]
    .filter((m) => !tgtMakerSet.has(m))
    .sort();
  const tgtOnlyMakers = [...tgtMakerSet]
    .filter((m) => !refMakerSet.has(m))
    .sort();

  let overlapExplanation: string;
  if (refMakerSet.size === 0 && tgtMakerSet.size === 0) {
    overlapExplanation =
      "No private RFQ makers appeared in either reference or target quotes; all identifiable observations used non-RFQ aggregator routing.";
  } else if (sharedMakers.length === 0 && tgtMakerSet.size > 0) {
    overlapExplanation =
      refMakerSet.size > 0
        ? `Zero maker overlap between small references (${refOnlyMakers.map(shortMaker).join(", ")}) and target orders (${tgtOnlyMakers.map(shortMaker).join(", ")}); private RFQ quoting bifurcated strictly by position size.`
        : `Small references used non-RFQ aggregator routing while target orders switched to private RFQ maker(s) (${tgtOnlyMakers.map(shortMaker).join(", ")}); zero maker continuity across sizes.`;
  } else {
    overlapExplanation = `Shared RFQ maker(s) across reference and target quotes: ${sharedMakers.map(shortMaker).join(", ")}.`;
  }

  const topTargetMaker = tgtSummary.makers[0] ?? null;
  const topTargetMakerShareNum = topTargetMaker
    ? Number(topTargetMaker.share_of_role_pct)
    : 0;
  const rfqTargetSharePct = pct2(tgtSummary.rfq, tgtSummary.total);

  let concentrationLevel: RfqConcentrationLevel;
  if (topTargetMaker && topTargetMakerShareNum >= 70) {
    concentrationLevel = "HIGH_SINGLE_MAKER_CONCENTRATION";
  } else if (topTargetMaker && topTargetMakerShareNum >= 40) {
    concentrationLevel = "MODERATE_MAKER_CONCENTRATION";
  } else {
    concentrationLevel = "DISPERSED_OR_NON_RFQ";
  }

  const pureAmmClaimPermitted =
    tgtSummary.rfq === 0 &&
    tgtSummary.hybrid === 0 &&
    counts.strict_same_router_non_rfq > 0 &&
    counts.diagnostic_metis_ref_to_rfq_target === 0;

  let supportedInterpretation: string;
  if (
    concentrationLevel === "HIGH_SINGLE_MAKER_CONCENTRATION" &&
    counts.diagnostic_metis_ref_to_rfq_target > 0
  ) {
    supportedInterpretation =
      "Reference-stable, cross-venue meta-routed quote sensitivity with observed single-maker RFQ concentration (NOT pure on-chain AMM depth).";
  } else if (concentrationLevel === "HIGH_SINGLE_MAKER_CONCENTRATION") {
    supportedInterpretation =
      "Single-maker private RFQ quote sensitivity with observed counterparty concentration (NOT market-wide AMM liquidity).";
  } else if (pureAmmClaimPermitted) {
    supportedInterpretation =
      "Strict 3-leg same-router non-RFQ aggregator quote sensitivity (zero RFQ target switching observed in this sample; still quote-only and unverified for on-chain execution).";
  } else {
    supportedInterpretation =
      "Mixed or routing-unstable meta-routed quote observations; strict matched and target-switched diagnostic populations are reported separately without pooling.";
  }

  const routerSwitchingExplanations: string[] = [];
  if (counts.diagnostic_metis_ref_to_rfq_target > 0) {
    routerSwitchingExplanations.push(
      `${counts.diagnostic_metis_ref_to_rfq_target} bracket(s) paired stable non-RFQ aggregator references with a target quote routed to private RFQ (${topTargetMaker ? shortMaker(topTargetMaker.maker_identity) : "RFQ"}). Under default Jupiter V2 meta-routing, larger exits can switch from on-chain AMMs to private RFQ counterparties — measuring effective meta-routed output rather than pure AMM depth.`,
    );
  }
  if (counts.diagnostic_rfq_ref_to_other_maker_target > 0) {
    routerSwitchingExplanations.push(
      `${counts.diagnostic_rfq_ref_to_other_maker_target} bracket(s) stayed on the same RFQ router but switched counterparty makers between reference and target sizes, demonstrating maker size-tier specialization.`,
    );
  }
  if (counts.quarantined_hybrid_or_unidentifiable > 0) {
    routerSwitchingExplanations.push(
      `${counts.quarantined_hybrid_or_unidentifiable} bracket(s) contained aggregator+rfq hybrids (maker: null) or unidentifiable legs and were quarantined without interpolation.`,
    );
  }
  if (counts.excluded_ref_unstable > 0) {
    routerSwitchingExplanations.push(
      `${counts.excluded_ref_unstable} bracket(s) experienced reference router or maker instability between R_pre and R_post and were excluded without interpolation.`,
    );
  }
  if (routerSwitchingExplanations.length === 0) {
    routerSwitchingExplanations.push(
      "No router or maker switching occurred across brackets in this sample.",
    );
  }

  const evidenceLimitations: string[] = [
    `Limited strictly to ${contextLabel}; cannot be extrapolated to untested tokens, position sizes, other aggregators, or stressed market regimes.`,
    "Quote-only observation: quote sensitivity is NOT realized slippage and does NOT establish guaranteed liquidity or on-chain fillability.",
    "Private RFQ maker quotes expire rapidly and may widen or withdraw abruptly under volatility.",
    "Observed quote accounting difference. Settlement interpretation not independently verified.",
  ];

  return RfqConcentrationIntelligenceSchema.parse({
    supported_interpretation: supportedInterpretation,
    concentration_level: concentrationLevel,
    pure_amm_depth_claim_permitted: pureAmmClaimPermitted,
    scope_limitation_note: `Observed strictly within ${contextLabel}. Does not represent market-wide Solana liquidity or live quote availability.`,
    population_counts: counts,
    reference_routing_summary: {
      total_reference_quotes: refSummary.total,
      non_rfq_aggregator_quotes: refSummary.nonRfq,
      rfq_quotes: refSummary.rfq,
      hybrid_quotes: refSummary.hybrid,
      makers: refSummary.makers,
    },
    target_routing_summary: {
      total_target_quotes: tgtSummary.total,
      non_rfq_aggregator_quotes: tgtSummary.nonRfq,
      rfq_quotes: tgtSummary.rfq,
      hybrid_quotes: tgtSummary.hybrid,
      rfq_target_share_pct: rfqTargetSharePct,
      top_maker_identity: topTargetMaker?.maker_identity ?? null,
      top_maker_target_share_pct: topTargetMaker?.share_of_role_pct ?? null,
      distinct_target_makers: tgtSummary.makers.length,
      makers: tgtSummary.makers,
    },
    maker_overlap_between_ref_and_target: {
      shared_makers: sharedMakers,
      reference_only_makers: refOnlyMakers,
      target_only_makers: tgtOnlyMakers,
      explanation: overlapExplanation,
    },
    observed_routing_transitions: observedTransitions,
    router_switching_explanations: routerSwitchingExplanations,
    evidence_limitations: evidenceLimitations,
  });
}
