import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import type https from "node:https";
import { resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import {
  SOL_MINT,
  USDC_MINT,
  runQuoteValidationExperiment,
  serializeObservationsToCsv,
} from "../src/experiments/quote-validation.js";
import {
  assertReadOnlyPhoenixEndpoint,
  createDefaultIPv4Transport,
} from "../src/perps/phoenix-client.js";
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

describe("EXITIQ M4-A / M5-A — Phoenix C-1 Read-Only Transport & Static Security Guardrails", () => {
  it("allows exactly the seven read-only Phoenix endpoints with strict per-route query allowlisting", () => {
    expect(assertReadOnlyPhoenixEndpoint("/v1/view/exchange/markets").href).toBe(
      "https://perp-api.phoenix.trade/v1/view/exchange/markets",
    );
    expect(assertReadOnlyPhoenixEndpoint("/v1/view/orderbook/SOL").href).toBe(
      "https://perp-api.phoenix.trade/v1/view/orderbook/SOL",
    );
    expect(
      assertReadOnlyPhoenixEndpoint("/v1/market/SOL/mark-price").href,
    ).toBe("https://perp-api.phoenix.trade/v1/market/SOL/mark-price");
    expect(assertReadOnlyPhoenixEndpoint("/v1/funding/SOL/rates").href).toBe(
      "https://perp-api.phoenix.trade/v1/funding/SOL/rates",
    );
    expect(
      assertReadOnlyPhoenixEndpoint("/v1/market/SOL/stats/latest").href,
    ).toBe("https://perp-api.phoenix.trade/v1/market/SOL/stats/latest");
    const fillsUrl = assertReadOnlyPhoenixEndpoint(
      "/v1/trades/SOL/fills?limit=200",
    );
    expect(fillsUrl.href).toBe(
      "https://perp-api.phoenix.trade/v1/trades/SOL/fills?limit=200",
    );
    expect(fillsUrl.pathname).toBe("/v1/trades/SOL/fills");
    expect(fillsUrl.search).toBe("?limit=200");

    // 7th allowlisted read-only endpoint (M5-A): requiredQuery: null
    const calendarUrl = assertReadOnlyPhoenixEndpoint(
      "/v1/market/SPY/next-market-calendar-transition",
    );
    expect(calendarUrl.href).toBe(
      "https://perp-api.phoenix.trade/v1/market/SPY/next-market-calendar-transition",
    );
    expect(calendarUrl.pathname).toBe(
      "/v1/market/SPY/next-market-calendar-transition",
    );
    expect(calendarUrl.search).toBe("");
  });

  it("blocks URL smuggling, query tampering, alternate limits, and forbidden route segments", () => {
    const attackPaths = [
      // Missing or tampered query on fills
      "/v1/trades/SOL/fills",
      "/v1/trades/SOL/fills?",
      "/v1/trades/SOL/fills?limit=100",
      "/v1/trades/SOL/fills?limit=1000",
      "/v1/trades/SOL/fills?limit=200&limit=200",
      "/v1/trades/SOL/fills?limit=200&limit=999",
      "/v1/trades/SOL/fills?LIMIT=200",
      "/v1/trades/SOL/fills?Limit=200",
      "/v1/trades/SOL/fills?limit=200&foo=bar",
      "/v1/trades/SOL/fills?limit=200&cursor=abc",
      "/v1/trades/SOL/fills?limit=200&startTime=1700000000000",
      "/v1/trades/SOL/fills?limit=200&endTime=1700000000000",
      "/v1/trades/SOL/fills?limit=200&",
      "/v1/trades/SOL/fills?limit=+200",
      "/v1/trades/SOL/fills?limit=200.0",
      // Any query on the 6 non-fills routes (including M5-A calendar endpoint with requiredQuery: null)
      "/v1/view/exchange/markets?",
      "/v1/view/exchange/markets?limit=200",
      "/v1/view/orderbook/SOL?include_splines=true",
      "/v1/market/SOL/mark-price?foo=bar",
      "/v1/funding/SOL/rates?limit=200",
      "/v1/market/SOL/stats/latest?limit=200",
      "/v1/market/SPY/next-market-calendar-transition?",
      "/v1/market/SPY/next-market-calendar-transition?limit=200",
      "/v1/market/SPY/next-market-calendar-transition?foo=bar",
      "/v1/market/SPY/next-market-calendar-transition?calendarUri=https://evil.example/cal.json",
      // Unlisted calendar endpoints or external calendarUri targets
      "/v1/market/SPY/calendar",
      "/v1/market/SPY/market-calendar",
      "/v1/market/SPY/next-market-calendar-transition/extra",
      "https://arweave.net/some-calendar-uri",
      "https://evil.example/calendar.json",
      "/v1/market/SPY/next-market-calendar-transition#frag",
      "/v1/market/SPY%2fnext-market-calendar-transition",
      "/v1/market/../market/SPY/next-market-calendar-transition",
      `/v1/market/${"A".repeat(25)}/next-market-calendar-transition`,
      // Protocol-relative and absolute URLs
      "//evil.example/v1/view/exchange/markets",
      "//perp-api.phoenix.trade/v1/view/exchange/markets",
      "https://perp-api.phoenix.trade/v1/view/exchange/markets",
      "https://evil.example/v1/trades/SOL/fills?limit=200",
      "http://perp-api.phoenix.trade/v1/view/exchange/markets",
      // Backslashes, percent-encoding, dot segments, double slashes
      "\\v1\\view\\exchange\\markets",
      "/v1/view/orderbook/SOL\\..",
      "/v1/view/orderbook/%2e%2e/trade",
      "/v1/trades/SOL%2ffills?limit=200",
      "/v1/trades/SOL/fills?limit=200%26cursor=abc",
      "/v1/view/orderbook/../trade",
      "/v1/view/./exchange/markets",
      "/v1//view/exchange/markets",
      // Fragments, userinfo, whitespace, control characters
      "/v1/trades/SOL/fills?limit=200#frag",
      "/v1/view/orderbook/SOL#frag",
      "/v1/view/orderbook/user@SOL",
      "/v1/trades/SOL/fills?limit=200\r\nX-Injected: 1",
      "/v1/trades/SOL/fills?limit=200\n",
      "/v1/view/orderbook/SOL\0",
      "/v1/view/orderbook/SOL ",
      " /v1/view/exchange/markets",
      // Forbidden segment-boundary routes
      "/v1/execute",
      "/v1/trade/order",
      "/v1/ix/place-isolated-market-order",
      "/v1/order/123",
      "/v1/orders/123",
      "/v1/cancel/123",
      "/v1/withdraw",
      "/v1/deposit",
      "/v1/sign",
      "/v1/wallet/pubkey",
      "/v1/account/0",
      "/v1/auth/login/wallet",
      "/v1/users/abc/pnl",
      "/v1/traders/abc/pnl",
      // Oversized symbol (>24 chars)
      `/v1/market/${"A".repeat(25)}/stats/latest`,
      `/v1/trades/${"A".repeat(25)}/fills?limit=200`,
    ];

    for (const bad of attackPaths) {
      expect(() => assertReadOnlyPhoenixEndpoint(bad), bad).toThrow(
        SecurityGuardrailError,
      );
    }
  });

  it("transmits full pathname + search in actual https.request options and blocks 3xx redirects", async () => {
    const capturedOptions: Array<Record<string, unknown>> = [];

    const makeMockHttpsRequest = (statusCode: number, body: string) =>
      ((
        options: Record<string, unknown>,
        callback?: (res: EventEmitter) => void,
      ) => {
        capturedOptions.push(options);
        const req = new EventEmitter() as EventEmitter & {
          end: () => void;
          destroy: () => void;
        };
        req.destroy = () => {};
        req.end = () => {
          const res = new EventEmitter() as EventEmitter & {
            statusCode?: number;
            headers: Record<string, string>;
            resume: () => void;
            destroy: () => void;
          };
          res.statusCode = statusCode;
          res.headers = { "content-type": "application/json" };
          res.resume = () => {};
          res.destroy = () => {};
          callback?.(res);
          if (statusCode >= 200 && statusCode < 300) {
            res.emit("data", Buffer.from(body, "utf-8"));
            res.emit("end");
          }
        };
        return req;
      }) as unknown as typeof https.request;

    const okTransport = createDefaultIPv4Transport(
      makeMockHttpsRequest(200, JSON.stringify({ data: [], hasMore: false })),
    );
    const fillsUrl = assertReadOnlyPhoenixEndpoint(
      "/v1/trades/SOL/fills?limit=200",
    );
    const okRes = await okTransport(fillsUrl, 2_000);
    expect(okRes.status).toBe(200);
    expect(capturedOptions).toHaveLength(1);
    expect(capturedOptions[0]?.path).toBe("/v1/trades/SOL/fills?limit=200");
    expect(capturedOptions[0]?.method).toBe("GET");
    expect(capturedOptions[0]?.family).toBe(4);
    expect(capturedOptions[0]?.hostname).toBe("perp-api.phoenix.trade");
    expect(capturedOptions[0]?.port).toBe(443);

    const redirectTransport = createDefaultIPv4Transport(
      makeMockHttpsRequest(302, ""),
    );
    await expect(redirectTransport(fillsUrl, 2_000)).rejects.toThrow(
      SecurityGuardrailError,
    );
  });

  it("M4A-06A: rejects preconstructed malicious URL objects before https.request is ever invoked", async () => {
    let requestInvocations = 0;
    const spyRequest = (() => {
      requestInvocations += 1;
      throw new Error("https.request must not be called for rejected URLs");
    }) as unknown as typeof https.request;

    const transport = createDefaultIPv4Transport(spyRequest);
    const maliciousUrls = [
      // userinfo / username
      new URL("https://attacker@perp-api.phoenix.trade/v1/trades/SOL/fills?limit=200"),
      // username + password
      new URL("https://user:secretpass@perp-api.phoenix.trade/v1/trades/SOL/fills?limit=200"),
      // alternate port
      new URL("https://perp-api.phoenix.trade:8443/v1/trades/SOL/fills?limit=200"),
      // fragment
      new URL("https://perp-api.phoenix.trade/v1/trades/SOL/fills?limit=200#frag"),
      // alternate host
      new URL("https://evil.example/v1/trades/SOL/fills?limit=200"),
      // HTTP protocol
      new URL("http://perp-api.phoenix.trade/v1/view/exchange/markets"),
      // unexpected query parameter
      new URL("https://perp-api.phoenix.trade/v1/trades/SOL/fills?limit=500"),
      new URL("https://perp-api.phoenix.trade/v1/market/SOL/stats/latest?foo=bar"),
      new URL("https://perp-api.phoenix.trade/v1/market/SPY/next-market-calendar-transition?foo=bar"),
      new URL("https://perp-api.phoenix.trade/v1/market/SPY/next-market-calendar-transition?limit=200"),
      new URL("https://perp-api.phoenix.trade/v1/market/SPY/next-market-calendar-transition#frag"),
      new URL("https://evil.example/v1/market/SPY/next-market-calendar-transition"),
      new URL("http://perp-api.phoenix.trade/v1/market/SPY/next-market-calendar-transition"),
      // malformed / forbidden path
      new URL("https://perp-api.phoenix.trade/v1/trade/order"),
    ];

    for (const badUrl of maliciousUrls) {
      await expect(transport(badUrl, 2_000), badUrl.href).rejects.toThrow(
        SecurityGuardrailError,
      );
    }
    expect(requestInvocations).toBe(0);
  });

  it("M4A-05 / ACC-03: TypeScript compiler lexer strips genuine comments while preserving strings, templates, regex literals, and regex character classes", () => {
    /**
     * Spec-compliant TypeScript compiler comment stripper using the already-installed
     * `typescript` devDependency (`ts.createSourceFile` + comment trivia ranges).
     * Properly distinguishes comments from single/double strings, template literals,
     * nested `${...}` expressions, division operators, regex literals, and regex
     * character classes such as `[//]` and `[/*]`.
     */
    const stripTypeScriptComments = (
      source: string,
      fileName = "input.ts",
    ): string => {
      const sf = ts.createSourceFile(
        fileName,
        source,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS,
      );
      const commentRanges: Array<{ pos: number; end: number }> = [];
      const seen = new Set<string>();
      const addRange = (range: ts.CommentRange): void => {
        const key = `${range.pos}:${range.end}`;
        if (!seen.has(key)) {
          seen.add(key);
          commentRanges.push({ pos: range.pos, end: range.end });
        }
      };

      const visit = (node: ts.Node): void => {
        const leading = ts.getLeadingCommentRanges(source, node.pos);
        if (leading) {
          for (const r of leading) addRange(r);
        }
        const trailing = ts.getTrailingCommentRanges(source, node.end);
        if (trailing) {
          for (const r of trailing) addRange(r);
        }
        for (const child of node.getChildren(sf)) {
          visit(child);
        }
      };
      visit(sf);

      commentRanges.sort((a, b) => a.pos - b.pos);
      let out = "";
      let cursor = 0;
      for (const r of commentRanges) {
        if (r.pos < cursor) continue;
        out += source.slice(cursor, r.pos);
        out += " ";
        cursor = r.end;
      }
      out += source.slice(cursor);
      return out;
    };

    // Regression fixtures proving string, template, and regex bypass attempts are caught
    const urlFollowedByEvil = `const u = "https://perp-api.phoenix.trade"; sendTransaction(tx);`;
    expect(stripTypeScriptComments(urlFollowedByEvil)).toMatch(
      /sendTransaction/,
    );

    const fakeBlockCommentStrings = `const a = "/*"; sendTransaction(tx); const b = "*/";`;
    expect(stripTypeScriptComments(fakeBlockCommentStrings)).toMatch(
      /sendTransaction/,
    );

    const escapedQuoteFixture = `const s = 'escaped \\' quote // not a comment'; signTransaction(tx);`;
    expect(stripTypeScriptComments(escapedQuoteFixture)).toMatch(
      /signTransaction/,
    );

    const escapedBackslashFixture = `const s = "trailing \\\\"; // real comment\nconst k = Keypair.fromSecretKey(buf);`;
    const strippedBackslash = stripTypeScriptComments(escapedBackslashFixture);
    expect(strippedBackslash).not.toContain("real comment");
    expect(strippedBackslash).toMatch(/Keypair\.fromSecretKey/);

    const templateFixture =
      "const t = `https://example.com ${/* ok comment */ 'x'}`; signAllTransactions(txs);";
    const strippedTemplate = stripTypeScriptComments(templateFixture);
    expect(strippedTemplate).not.toContain("ok comment");
    expect(strippedTemplate).toMatch(/signAllTransactions/);

    // ACC-03 regex literal & regex character-class fixtures (`[//]`, `[/*]`, escaped slashes)
    const regexDoubleSlashClass = `const re = /[//]/; sendTransaction(tx);`;
    expect(stripTypeScriptComments(regexDoubleSlashClass)).toMatch(
      /sendTransaction/,
    );

    const regexBlockCommentClass = `const re1 = /[/*]/; sendTransaction(tx); const re2 = /[*/]/;`;
    expect(stripTypeScriptComments(regexBlockCommentClass)).toMatch(
      /sendTransaction/,
    );

    const regexEscapedSlashes = `const re = /\\/\\*/; signTransaction(tx); const re2 = /\\*\\//;`;
    expect(stripTypeScriptComments(regexEscapedSlashes)).toMatch(
      /signTransaction/,
    );

    const divisionAndComment = `const ratio = a / b; // genuine comment\nconst ok = 1;`;
    const strippedDiv = stripTypeScriptComments(divisionAndComment);
    expect(strippedDiv).not.toContain("genuine comment");
    expect(strippedDiv).toContain("const ratio = a / b;");

    const genuineCommentsOnly = `// sendTransaction\n/* privateKey */\nconst ok = 1;`;
    const strippedGenuine = stripTypeScriptComments(genuineCommentsOnly);
    expect(strippedGenuine).not.toMatch(/sendTransaction|privateKey/);
    expect(strippedGenuine).toContain("const ok = 1;");

    // Scan actual M4-A production modules with the real TypeScript compiler lexer
    const perpsFiles = [
      "src/perps/fills-analyzer.ts",
      "src/perps/phoenix-client.ts",
      "src/perps/phoenix.schema.ts",
      "src/perps/exit-engine.ts",
    ];
    const forbiddenCodePatterns = [
      /sendTransaction/i,
      /signTransaction/i,
      /signAllTransactions/i,
      /VersionedTransaction/i,
      /Keypair\.fromSecretKey/i,
      /bs58/i,
      /seedPhrase/i,
      /mnemonic/i,
      /\bprivateKey\b/i,
      /method:\s*["']POST["']/i,
      /method:\s*["']PUT["']/i,
      /method:\s*["']DELETE["']/i,
    ];

    for (const relPath of perpsFiles) {
      const rawContent = readFileSync(resolve(PROJECT_ROOT, relPath), "utf-8");
      const codeOnly = stripTypeScriptComments(rawContent, relPath);
      for (const pattern of forbiddenCodePatterns) {
        expect(codeOnly, `${relPath} matched ${pattern}`).not.toMatch(pattern);
      }
    }

    // fills-analyzer.ts must remain strictly pure (no network/filesystem I/O, no wallet/signing/custody code)
    const analyzerCodeOnly = stripTypeScriptComments(
      readFileSync(resolve(PROJECT_ROOT, "src/perps/fills-analyzer.ts"), "utf-8"),
      "src/perps/fills-analyzer.ts",
    );
    expect(analyzerCodeOnly).not.toMatch(
      /node:https|node:http|node:fs|\bfetch\(|wallet|custody|signMessage|executeOrder/i,
    );
  });
});
