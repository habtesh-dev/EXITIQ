import { createMulberry32 } from "../experiments/spike02a-sensitivity.js";
import {
  JUPITER_RFQ_V2_AMM_KEY,
  SPIKE02D_USDC_DECIMALS,
} from "../schemas/spike02d.schema.js";
import {
  divideBigIntHalfUp,
  parseDecimalToScaledBigInt,
} from "../schemas/spike02a.schema.js";
import type { MvpAssetMetadata, MvpScenarioProfile } from "./schema.js";

export const SIMULATED_MAKER_SMALL =
  "5g1mPD7x8y2v3Q1e4g5h6j7k8m9n2p3q4r5s6t7u8v9w";
export const SIMULATED_MAKER_LARGE =
  "FkaLnX9x8y2v3Q1e4g5h6j7k8m9n2p3q4r5s6t7u8v9w";

interface SimulatedQuoteRouteChoice {
  kind: "metis_pure" | "metis_hybrid" | "jupiterz_rfq" | "okx_aggregator";
  maker: string | null;
  extraBpsDeltaHundredths: bigint;
}

/**
 * Computes exact BigInt simulated USDC output given input amount, spot rate
 * (scaled 1e6), and signed basis-point adjustment (in hundredths of a bps,
 * e.g. -2442n = -24.42 bps). Zero IEEE-754 floating-point math.
 */
function computeSimulatedUsdcOutBaseUnits(params: {
  inputBaseUnits: bigint;
  inputDecimals: number;
  spotRateScaled1e6: bigint;
  signedBpsHundredths: bigint;
}): bigint {
  // Base USDC out (6 decimals) = inputBaseUnits * spotRateScaled1e6 / 10^inputDecimals
  // Apply factor (1_000_000n + signedBpsHundredths) / 1_000_000n
  const denom = 10n ** BigInt(params.inputDecimals) * 1_000_000n;
  const num =
    params.inputBaseUnits *
    params.spotRateScaled1e6 *
    (1_000_000n + params.signedBpsHundredths);
  const out = num / denom;
  return out > 0n ? out : 1n;
}

/**
 * Creates a deterministic, strictly offline mock `fetch` implementation that
 * emits realistic Jupiter Swap V2 `/swap/v2/order`-shaped payloads without
 * making any live network requests.
 */
export function createSimulatedJupiterFetch(params: {
  asset: MvpAssetMetadata;
  scenario: MvpScenarioProfile;
  prngSeed: number;
  advanceClockMs: (ms: number) => void;
}): typeof fetch {
  const nextRand = createMulberry32(params.prngSeed);
  const baseSpotScaled1e6 = parseDecimalToScaledBigInt(
    params.asset.simulatedSpotReferenceUsdc,
    SPIKE02D_USDC_DECIMALS,
  );
  const refSizeBig = BigInt(params.asset.referenceAmountBaseUnits);
  const feeBps = params.asset.pairId === "jitosol_usdc" ? 5 : 10;

  let callIndex = 0;
  // Slowly drifting simulated market rate (in hundredths of a bps)
  let cumulativeMarketDriftHundredths = 0n;

  return async (input: string | URL | Request): Promise<Response> => {
    const idx = callIndex++;
    const parsedUrl = new URL(String(input));
    const inMint = parsedUrl.searchParams.get("inputMint")!;
    const outMint = parsedUrl.searchParams.get("outputMint")!;
    const amountStr = parsedUrl.searchParams.get("amount")!;
    const inAmtBig = BigInt(amountStr);

    // Simulate realistic latency (210–680 ms) on fake clock.
    const latencyMs = 210 + Math.floor(nextRand() * 470);
    params.advanceClockMs(latencyMs);

    // Small market drift per quote (-1.80 to +1.80 bps, larger under stress).
    const driftSpan =
      params.scenario === "high_churn_hybrid_stress" ? 900 : 180;
    const stepDrift = BigInt(
      Math.round((nextRand() * 2 - 1) * driftSpan),
    );
    cumulativeMarketDriftHundredths += stepDrift;
    // Mean-revert gently so prices stay near empirical baseline.
    cumulativeMarketDriftHundredths =
      (cumulativeMarketDriftHundredths * 92n) / 100n;

    // Approximate USD notional of this quote (in whole dollars, exact BigInt).
    const approxNotionalUsd =
      (inAmtBig * baseSpotScaled1e6) /
      (10n ** BigInt(params.asset.inputDecimals) * 1_000_000n);
    const isRefSize = inAmtBig === refSizeBig;

    // Position-size sensitivity curve (negative bps hundredths) calibrated to
    // empirical Spike 02B magnitudes (~0 bps at $10, ~-7.5 bps at $9k, ~-24.4 bps at $46k).
    // RAY (thinner SPL) exhibits slightly steeper depth sensitivity than JUP; JitoSOL slightly flatter.
    const depthMultiplier =
      params.asset.pairId === "ray_usdc"
        ? 135n
        : params.asset.pairId === "jitosol_usdc"
          ? 65n
          : 100n;

    let baseSizeImpactHundredths = 0n;
    if (!isRefSize) {
      // Smooth concave-to-linear impact curve in hundredths of a bps:
      // ~$1,000 -> -1.5 bps, ~$10,000 -> -7.5 bps, ~$50,000 -> -25.0 bps
      const usdCapped = approxNotionalUsd > 5_000_000n ? 5_000_000n : approxNotionalUsd;
      const linearTerm = (usdCapped * 45n) / 100n; // 0.45 bps per $1000 -> 22.5 bps at $50k
      const fixedSpread = usdCapped > 500n ? 250n : 0n; // 2.5 bps above $500
      baseSizeImpactHundredths =
        -((linearTerm + fixedSpread) * depthMultiplier) / 100n;
    }

    // Per-quote microstructure jitter (-1.60 to +1.60 bps).
    const microNoiseHundredths = BigInt(
      Math.round((nextRand() * 2 - 1) * 160),
    );

    // Choose simulated route regime based on scenario & quote size.
    const r = nextRand();
    let choice: SimulatedQuoteRouteChoice;

    if (params.scenario === "pure_non_rfq_amm") {
      choice = {
        kind: "metis_pure",
        maker: null,
        extraBpsDeltaHundredths: 0n,
      };
    } else if (params.scenario === "single_maker_rfq_concentrated") {
      choice = {
        kind: "jupiterz_rfq",
        maker: SIMULATED_MAKER_LARGE,
        extraBpsDeltaHundredths: isRefSize ? 30n : -120n,
      };
    } else if (params.scenario === "high_churn_hybrid_stress") {
      if (r < 0.38) {
        choice = {
          kind: "metis_hybrid",
          maker: null,
          extraBpsDeltaHundredths: 750n, // mimics Sweep 4 +10 bps hybrid anomaly
        };
      } else if (r < 0.65) {
        choice = {
          kind: "jupiterz_rfq",
          maker: r < 0.52 ? SIMULATED_MAKER_SMALL : SIMULATED_MAKER_LARGE,
          extraBpsDeltaHundredths: -180n,
        };
      } else if (r < 0.78) {
        choice = {
          kind: "okx_aggregator",
          maker: null,
          extraBpsDeltaHundredths: -90n,
        };
      } else {
        choice = {
          kind: "metis_pure",
          maker: null,
          extraBpsDeltaHundredths: 0n,
        };
      }
    } else {
      // `calm_mixed_meta_routing` — mirrors Spike 02B empirical regime:
      // Small references mostly route via pure `metis` (occasional `5g1mPD` or hybrid),
      // while large sizes (>= $5,000) frequently route via `jupiterz:FkaLnX` on JUP
      // and more frequently stay on `metis` on RAY!
      if (isRefSize) {
        if (r < 0.78) {
          choice = {
            kind: "metis_pure",
            maker: null,
            extraBpsDeltaHundredths: 0n,
          };
        } else if (r < 0.90) {
          choice = {
            kind: "jupiterz_rfq",
            maker: SIMULATED_MAKER_SMALL,
            extraBpsDeltaHundredths: 40n,
          };
        } else if (r < 0.97) {
          choice = {
            kind: "metis_hybrid",
            maker: null,
            extraBpsDeltaHundredths: 65n,
          };
        } else {
          choice = {
            kind: "okx_aggregator",
            maker: null,
            extraBpsDeltaHundredths: -20n,
          };
        }
      } else {
        const rfqThreshold =
          approxNotionalUsd >= 5_000n
            ? params.asset.pairId === "ray_usdc"
              ? 0.35
              : 0.72
            : 0.30;
        if (r < rfqThreshold) {
          choice = {
            kind: "jupiterz_rfq",
            maker:
              approxNotionalUsd >= 2_500n
                ? SIMULATED_MAKER_LARGE
                : SIMULATED_MAKER_SMALL,
            extraBpsDeltaHundredths: 50n,
          };
        } else if (r < rfqThreshold + 0.10) {
          choice = {
            kind: "metis_hybrid",
            maker: null,
            extraBpsDeltaHundredths: 850n,
          };
        } else {
          choice = {
            kind: "metis_pure",
            maker: null,
            extraBpsDeltaHundredths: 0n,
          };
        }
      }
    }

    const totalSignedBpsHundredths =
      cumulativeMarketDriftHundredths +
      baseSizeImpactHundredths +
      microNoiseHundredths +
      choice.extraBpsDeltaHundredths;

    const outAmtBig = computeSimulatedUsdcOutBaseUnits({
      inputBaseUnits: inAmtBig,
      inputDecimals: params.asset.inputDecimals,
      spotRateScaled1e6: baseSpotScaled1e6,
      signedBpsHundredths: totalSignedBpsHundredths,
    });
    const outAmtStr = outAmtBig.toString();

    // Compute realistic provider USD reference estimates (showing deliberate
    // ~-18 to -31 bps provider valuation offset like Spike 02B, independent of size!).
    const outUsdDecimal = divideBigIntHalfUp(outAmtBig, 1_000_000n, 6);
    const providerUsdBiasBpsHundredths = -2_100n + BigInt(Math.round((nextRand() * 2 - 1) * 600));
    const inUsdScaled1e6 =
      (outAmtBig * 1_000_000n) / (1_000_000n + providerUsdBiasBpsHundredths + baseSizeImpactHundredths);
    const inUsdDecimal = divideBigIntHalfUp(inUsdScaled1e6, 1_000_000n, 6);
    const providerPriceImpactPct = divideBigIntHalfUp(
      (outAmtBig - inUsdScaled1e6) * 100n,
      inUsdScaled1e6 > 0n ? inUsdScaled1e6 : 1n,
      6,
    );

    // For `metis` quotes (pure & hybrid), synthesize exact historical terminal routePlan
    // gross sum where `termSum - outAmount === floor(termSum * feeBps / 10000)`.
    const feeBpsBig = BigInt(feeBps);
    let metisGrossSum = (outAmtBig * 10_000n) / (10_000n - feeBpsBig);
    while (metisGrossSum - (metisGrossSum * feeBpsBig) / 10_000n < outAmtBig) {
      metisGrossSum += 1n;
    }

    let payload: Record<string, unknown>;

    if (choice.kind === "metis_pure") {
      const ammLabel =
        params.asset.pairId === "ray_usdc"
          ? "Raydium CLMM"
          : params.asset.pairId === "jitosol_usdc"
            ? "Meteora DLMM"
            : idx % 2 === 0
              ? "Meteora DLMM"
              : "Whirlpool";
      payload = {
        inputMint: inMint,
        outputMint: outMint,
        inAmount: amountStr,
        outAmount: outAmtStr,
        router: "metis",
        swapType: "aggregator",
        maker: null,
        guaranteedPrice: false,
        gasless: false,
        feeBps,
        feeMint: outMint,
        platformFee: { feeBps, feeMint: outMint },
        otherAmountThreshold: outAmtStr,
        priceImpact: Number(providerPriceImpactPct),
        inUsdValue: Number(inUsdDecimal),
        outUsdValue: Number(outUsdDecimal),
        transaction: null,
        simulatedSource: "EXITIQ_OFFLINE_MOCK_SIMULATOR",
        routePlan: [
          {
            percent: 100,
            bps: 10_000,
            swapInfo: {
              ammKey: "9ZpFyuMaHjSbM8feuarrWf4VZN2gmLxtwEc3e471n1KN",
              label: ammLabel,
              inputMint: inMint,
              outputMint: outMint,
              inAmount: amountStr,
              outAmount: metisGrossSum.toString(),
            },
          },
        ],
      };
    } else if (choice.kind === "metis_hybrid") {
      const rfqOut = (metisGrossSum * 9_443n) / 10_000n;
      const ammOut = metisGrossSum - rfqOut;
      const rfqIn = (inAmtBig * 9_443n) / 10_000n;
      const ammIn = inAmtBig - rfqIn;
      payload = {
        inputMint: inMint,
        outputMint: outMint,
        inAmount: amountStr,
        outAmount: outAmtStr,
        router: "metis",
        swapType: "aggregator+rfq",
        maker: null,
        guaranteedPrice: false,
        gasless: false,
        feeBps,
        feeMint: outMint,
        platformFee: { feeBps, feeMint: outMint },
        otherAmountThreshold: outAmtStr,
        priceImpact: Number(providerPriceImpactPct),
        inUsdValue: Number(inUsdDecimal),
        outUsdValue: Number(outUsdDecimal),
        transaction: null,
        simulatedSource: "EXITIQ_OFFLINE_MOCK_SIMULATOR",
        routePlan: [
          {
            percent: 94.43,
            bps: 9_443,
            swapInfo: {
              ammKey: JUPITER_RFQ_V2_AMM_KEY,
              label: "JupiterRfqV2",
              inputMint: inMint,
              outputMint: outMint,
              inAmount: rfqIn.toString(),
              outAmount: rfqOut.toString(),
            },
          },
          {
            percent: 5.57,
            bps: 557,
            swapInfo: {
              ammKey: "9mzt81moHM2tCkFzWxETM4ztTnhjzWt4e1iMrZBf29NP",
              label: "Scorch",
              inputMint: inMint,
              outputMint: outMint,
              inAmount: ammIn.toString(),
              outAmount: ammOut.toString(),
            },
          },
        ],
      };
    } else if (choice.kind === "jupiterz_rfq") {
      payload = {
        inputMint: inMint,
        outputMint: outMint,
        inAmount: amountStr,
        outAmount: outAmtStr,
        router: "jupiterz",
        swapType: "rfq",
        maker: choice.maker,
        guaranteedPrice: true,
        gasless: false,
        feeBps,
        feeMint: outMint,
        platformFee: { feeBps, feeMint: outMint },
        otherAmountThreshold: outAmtStr,
        priceImpact: Number(providerPriceImpactPct),
        inUsdValue: Number(inUsdDecimal),
        outUsdValue: Number(outUsdDecimal),
        transaction: null,
        simulatedSource: "EXITIQ_OFFLINE_MOCK_SIMULATOR",
        routePlan: [
          {
            percent: 100,
            bps: 10_000,
            swapInfo: {
              ammKey: "2wT8Yq49kHgDzXuPxZSaeLaH1qbmGXtEyPy64bL7aD3c",
              label: "JupiterZ",
              inputMint: inMint,
              outputMint: outMint,
              inAmount: amountStr,
              outAmount: outAmtStr,
            },
          },
        ],
      };
    } else {
      payload = {
        inputMint: inMint,
        outputMint: outMint,
        inAmount: amountStr,
        outAmount: outAmtStr,
        router: "okx",
        swapType: "aggregator",
        maker: null,
        guaranteedPrice: false,
        gasless: false,
        feeBps,
        feeMint: outMint,
        platformFee: { feeBps, feeMint: outMint },
        otherAmountThreshold: outAmtStr,
        priceImpact: Number(providerPriceImpactPct),
        inUsdValue: Number(inUsdDecimal),
        outUsdValue: Number(outUsdDecimal),
        transaction: null,
        simulatedSource: "EXITIQ_OFFLINE_MOCK_SIMULATOR",
        routePlan: [
          {
            percent: 100,
            bps: 10_000,
            swapInfo: {
              ammKey: "6m2CDdhRgxpH4WjvdzxAYbGxwdGUz5MziiL5jek2kBma",
              label: "OKX DEX Router",
              inputMint: inMint,
              outputMint: outMint,
              inAmount: amountStr,
              outAmount: outAmtStr,
            },
          },
        ],
      };
    }

    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}
