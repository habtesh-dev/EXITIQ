import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  SOL_MINT,
  USDC_MINT,
  runQuoteValidationExperiment,
  serializeObservationsToCsv,
} from "../src/experiments/quote-validation.js";
import {
  JUPITER_SWAP_V2_ORDER_ENDPOINT,
  JupiterQuoteClient,
  SecurityGuardrailError,
  assertReadOnlyOrderEndpoint,
  buildReadOnlyQuoteUrl,
} from "../src/providers/jupiter.js";
import { extractUnknownProviderFields } from "../src/schemas/jupiter.schema.js";
import { SequentialRateLimiter } from "../src/utils/rate-limit.js";

const PROJECT_ROOT = resolve(process.cwd());

describe("EXITIQ Spike 01 — Security Guardrails", () => {
  it("never calls an execution (/execute) endpoint and blocks any /execute configuration", () => {
    expect(() =>
      assertReadOnlyOrderEndpoint("https://api.jup.ag/swap/v2/execute"),
    ).toThrow(SecurityGuardrailError);

    expect(() =>
      new JupiterQuoteClient({
        endpoint: "https://api.jup.ag/swap/v2/execute",
      }),
    ).toThrow(SecurityGuardrailError);

    expect(() =>
      new JupiterQuoteClient({
        endpoint: "https://api.jup.ag/ultra/v1/execute",
      }),
    ).toThrow(SecurityGuardrailError);

    expect(() =>
      assertReadOnlyOrderEndpoint("http://api.jup.ag/swap/v2/order"),
    ).toThrow(SecurityGuardrailError);

    expect(() =>
      assertReadOnlyOrderEndpoint("https://api.jup.ag/swap/v2/order?taker=abc"),
    ).toThrow(SecurityGuardrailError);
  });

  it("rejects the taker parameter and never includes taker in any outgoing request", async () => {
    expect(() =>
      buildReadOnlyQuoteUrl(JUPITER_SWAP_V2_ORDER_ENDPOINT, {
        inputMint: SOL_MINT,
        outputMint: USDC_MINT,
        amount: "100000000",
        // @ts-expect-error Testing runtime rejection of forbidden taker parameter.
        taker: "11111111111111111111111111111111",
      }),
    ).toThrow(SecurityGuardrailError);

    const capturedRequests: Array<{ url: string; method: string }> = [];
    const mockFetch = vi.fn<typeof fetch>().mockImplementation(
      async (input, init) => {
        const url = String(input);
        capturedRequests.push({ url, method: init?.method ?? "GET" });
        const parsed = new URL(url);
        return new Response(
          JSON.stringify({
            inAmount: parsed.searchParams.get("amount"),
            outAmount: "15000000",
            router: "metis",
            transaction: null,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    );

    let clock = 0;
    const client = new JupiterQuoteClient({
      fetchImpl: mockFetch,
      rateLimiter: new SequentialRateLimiter({
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
      }),
      nowMs: () => clock,
    });

    await runQuoteValidationExperiment({ client });

    expect(capturedRequests).toHaveLength(3);
    for (const req of capturedRequests) {
      const parsed = new URL(req.url);
      expect(req.method).toBe("GET");
      expect(parsed.pathname).toBe("/swap/v2/order");
      expect(parsed.pathname.toLowerCase()).not.toContain("execute");
      expect(parsed.searchParams.has("taker")).toBe(false);
      expect([...parsed.searchParams.keys()].sort()).toEqual([
        "amount",
        "inputMint",
        "outputMint",
      ]);
    }
  });

  it("never leaks API credentials or authorization headers in observations, errors, JSON, or CSV", async () => {
    const fakeSecretKey = "jup_test_secret_987654321_DO_NOT_LEAK";
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: `Rejected header x-api-key: ${fakeSecretKey}`,
        }),
        { status: 401, headers: { "content-type": "application/json" } },
      ),
    );

    let clock = 0;
    const client = new JupiterQuoteClient({
      apiKey: fakeSecretKey,
      fetchImpl: mockFetch,
      maxRetries: 0,
      rateLimiter: new SequentialRateLimiter({
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
      }),
      nowMs: () => clock,
    });

    const obs = await client.getReadOnlyQuote({
      inputMint: SOL_MINT,
      outputMint: USDC_MINT,
      amount: "100000000",
    });

    const serializedJson = JSON.stringify(obs);
    const serializedCsv = serializeObservationsToCsv([obs]);

    expect(serializedJson).not.toContain(fakeSecretKey);
    expect(serializedCsv).not.toContain(fakeSecretKey);
    expect(obs.provider_error).toContain("[REDACTED");
  });

  it("strips prototype-pollution keys and redacts sensitive keys in unknown provider fields", () => {
    const rawPayload = JSON.parse(
      '{"inAmount":"100","outAmount":"200","router":"metis","__proto__":{"polluted":true},"constructor":{"bad":1},"safeResearchTag":"v2","apiKey":"secret123"}',
    ) as Record<string, unknown>;

    const extracted = extractUnknownProviderFields(rawPayload);
    expect(extracted.safeResearchTag).toBe("v2");
    expect(extracted.apiKey).toBe("[REDACTED]");
    expect(Object.prototype.hasOwnProperty.call(extracted, "__proto__")).toBe(
      false,
    );
    expect(Object.prototype.hasOwnProperty.call(extracted, "constructor")).toBe(
      false,
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("contains no wallet, signing, or transaction execution dependencies in package.json", () => {
    const pkgRaw = readFileSync(resolve(PROJECT_ROOT, "package.json"), "utf-8");
    const pkg = JSON.parse(pkgRaw) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    const allDeps = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ];

    const forbiddenPatterns = [
      /@solana\/web3\.js/i,
      /@solana\/kit/i,
      /@solana\/wallet/i,
      /tweetnacl/i,
      /ed25519/i,
      /bip39/i,
      /ethers/i,
      /viem/i,
      /bs58/i,
      /keypair/i,
    ];

    for (const dep of allDeps) {
      for (const pattern of forbiddenPatterns) {
        expect(dep).not.toMatch(pattern);
      }
    }
  });

  it("source files do not contain transaction execution or signing primitives", () => {
    const sourceFiles = [
      "src/providers/jupiter.ts",
      "src/schemas/jupiter.schema.ts",
      "src/schemas/spike02a.schema.ts",
      "src/schemas/spike02b.schema.ts",
      "src/experiments/quote-validation.ts",
      "src/experiments/spike02a-sensitivity.ts",
      "src/experiments/spike02b-sensitivity.ts",
      "src/utils/rate-limit.ts",
    ];

    const forbiddenSourcePatterns = [
      /sendTransaction/i,
      /signTransaction/i,
      /signAllTransactions/i,
      /VersionedTransaction/i,
      /Keypair\.fromSecretKey/i,
      /method:\s*["']POST["']/i,
    ];

    for (const relPath of sourceFiles) {
      const content = readFileSync(resolve(PROJECT_ROOT, relPath), "utf-8");
      for (const pattern of forbiddenSourcePatterns) {
        expect(content).not.toMatch(pattern);
      }
    }
  });

  it("preserves original Spike 01 data/quotes.json and Spike 02A datasets in strictly read-only state", () => {
    const raw = readFileSync(resolve(PROJECT_ROOT, "data/quotes.json"), "utf-8");
    const artifact = JSON.parse(raw) as {
      read_only: boolean;
      taker_supplied: boolean;
      observations: Array<{
        unknown_fields: { taker?: unknown; transaction?: unknown };
      }>;
    };

    expect(artifact.read_only).toBe(true);
    expect(artifact.taker_supplied).toBe(false);
    expect(artifact.observations).toHaveLength(3);
    for (const obs of artifact.observations) {
      expect(obs.unknown_fields.taker).toBeNull();
      expect(obs.unknown_fields.transaction).toBeNull();
    }

    const spike02aRaw = readFileSync(
      resolve(PROJECT_ROOT, "data/spike02a_quotes.json"),
      "utf-8",
    );
    const spike02a = JSON.parse(spike02aRaw) as {
      read_only: boolean;
      taker_supplied: boolean;
      observations: Array<{
        unknown_fields: { taker?: unknown; transaction?: unknown };
      }>;
    };
    expect(spike02a.read_only).toBe(true);
    expect(spike02a.taker_supplied).toBe(false);
    expect(spike02a.observations).toHaveLength(78);
  });

  it("Spike 02A and Spike 02B Option B source code never read API keys, call Pyth, or override default routing", () => {
    for (const relPath of [
      "src/experiments/spike02a-sensitivity.ts",
      "src/experiments/spike02b-sensitivity.ts",
      "src/schemas/spike02b.schema.ts",
    ]) {
      const content = readFileSync(resolve(PROJECT_ROOT, relPath), "utf-8");
      expect(content).not.toContain("JUPITER_API_KEY");
      expect(content).not.toContain("PYTH_API_KEY");
      expect(content).not.toContain("hermes.pyth.network");
      expect(content).not.toContain("excludeRouters");
      expect(content).not.toContain("onlyDirectRoutes");
      expect(content).not.toContain("slippageBps");
    }
  });
});
