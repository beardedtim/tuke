import { assert, describe, it } from "@effect/vitest";
import { ConfigProvider, Effect, Fiber, Layer, Stream } from "effect";
import {
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpServerResponse,
} from "effect/http";
import { TestClock } from "effect/testing";
import {
  CorpusEmbedder,
  DEFAULT_EMBEDDING_PROFILE,
  EMBEDDING_PROFILES,
  type EmbeddingProfile,
  formatPassageForEmbedding,
  formatQueryForEmbedding,
  formatWhere,
} from "../src/corpus/embedding.ts";

interface CapturedEmbeddingCall {
  readonly url: string;
  readonly authorization: string | undefined;
  readonly body: Record<string, unknown>;
}

const TEST_PROFILE: EmbeddingProfile = {
  key: "test-4d",
  togetherModel: "test/embed-4d",
  dims: 4,
  indexDims: 2,
  rerankDims: 4,
  queryInstruction: "Find matching passages",
};

function makeRecordingClient(
  respond: (
    call: CapturedEmbeddingCall,
    attempt: number,
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    HttpClientError.HttpClientError
  >,
) {
  const calls: CapturedEmbeddingCall[] = [];
  const client = HttpClient.make((request) => {
    const raw =
      request.body._tag === "Uint8Array"
        ? new TextDecoder().decode(request.body.body)
        : "{}";
    const call: CapturedEmbeddingCall = {
      url: request.url,
      authorization: request.headers.authorization,
      body: JSON.parse(raw) as Record<string, unknown>,
    };
    const attempt = calls.length;
    calls.push(call);
    return respond(call, attempt, request).pipe(
      Effect.map((response) =>
        HttpServerResponse.toClientResponse(response, { request }),
      ),
    );
  });
  return { client, calls };
}

function jsonResponse(
  body: string,
  status = 200,
): HttpServerResponse.HttpServerResponse {
  return HttpServerResponse.text(body, {
    status,
    contentType: "application/json",
  });
}

function makeVector(seed: number, dims = 2560): ReadonlyArray<number> {
  return Array.from({ length: dims }, (_, i) => seed + i * 0.001);
}

function buildEmbeddingLayer(options: {
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly profile?: EmbeddingProfile;
  readonly timeoutMs?: number;
  readonly cacheSize?: number;
  readonly maxRetries?: number;
  readonly retryBaseMs?: number;
  readonly respond: (
    call: CapturedEmbeddingCall,
    attempt: number,
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    HttpClientError.HttpClientError
  >;
}) {
  const recorded = makeRecordingClient(options.respond);
  const layer = CorpusEmbedder.layerTogether({
    baseUrl: options.baseUrl ?? "http://twin.local:3002/v1///",
    apiKey: options.apiKey ?? "tuke-local-twin",
    ...(options.profile ? { profile: options.profile } : {}),
    ...(options.timeoutMs !== undefined
      ? { timeoutMs: options.timeoutMs }
      : {}),
    ...(options.cacheSize !== undefined
      ? { cacheSize: options.cacheSize }
      : {}),
    ...(options.maxRetries !== undefined
      ? { maxRetries: options.maxRetries }
      : {}),
    ...(options.retryBaseMs !== undefined
      ? { retryBaseMs: options.retryBaseMs }
      : {}),
  }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, recorded.client)));
  return { layer, calls: recorded.calls };
}

function makeSequentialEmbeddingLayer(cacheSize: number) {
  let seq = 0;
  return buildEmbeddingLayer({
    profile: TEST_PROFILE,
    cacheSize,
    respond: () => {
      seq += 1;
      return Effect.succeed(
        jsonResponse(
          JSON.stringify({
            data: [{ index: 0, embedding: [seq, 0, 0, 0] }],
          }),
        ),
      );
    },
  });
}

function makeUnreadableResponse(
  status: number,
  message: string,
): HttpServerResponse.HttpServerResponse {
  return HttpServerResponse.stream(Stream.fail(new Error(message)), {
    status,
    contentType: "application/json",
  });
}

function runConfigEnv(
  env: Record<string, string>,
  respond?: (
    call: CapturedEmbeddingCall,
    attempt: number,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    HttpClientError.HttpClientError
  >,
) {
  const recorded = makeRecordingClient((call, attempt) =>
    respond
      ? respond(call, attempt)
      : Effect.succeed(
          jsonResponse(
            JSON.stringify({
              data: [{ index: 0, embedding: makeVector(1) }],
            }),
          ),
        ),
  );
  const layer = CorpusEmbedder.layerFromConfig.pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, recorded.client)),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
  );
  return { layer, calls: recorded.calls };
}

describe("embedding formatting helpers", () => {
  it("exposes the default qwen3-4b profile with expected dimensions", () => {
    const profile = EMBEDDING_PROFILES[DEFAULT_EMBEDDING_PROFILE];
    assert.isDefined(profile);
    assert.strictEqual(profile.key, "qwen3-4b");
    assert.strictEqual(profile.togetherModel, "Qwen/Qwen3-Embedding-4B");
    assert.strictEqual(profile.dims, 2560);
    assert.strictEqual(profile.indexDims, 768);
    assert.strictEqual(profile.rerankDims, 2048);
  });

  it("formats where strings matching corpus service conventions across sources", () => {
    assert.strictEqual(
      formatWhere({
        source: "biblegateway",
        title: "Psalms",
        label: "Psalm 23",
        collection: "NRSVUE",
        sectionPath: ["Psalms", "Book I", "", "The Good Shepherd"],
      }),
      "Psalm 23 (NRSVUE) \u203a Book I \u203a The Good Shepherd",
    );
    assert.strictEqual(
      formatWhere({
        source: "biblegateway",
        title: "Genesis 1",
        label: "",
        collection: "ESV",
        sectionPath: ["Genesis"],
      }),
      "Genesis 1 (ESV)",
    );
    assert.strictEqual(
      formatWhere({
        source: "sefaria",
        title: "Rashi on Genesis",
        label: "Rashi on Genesis 1:1",
        collection: "Tanakh",
        sectionPath: ["Commentary"],
      }),
      "Rashi on Genesis 1:1",
    );
    assert.strictEqual(
      formatWhere({
        source: "sefaria",
        title: "Berakhot",
        label: "",
        collection: "Talmud",
        sectionPath: ["Zeraim"],
      }),
      "Berakhot",
    );
    assert.strictEqual(
      formatWhere({
        source: "ccel",
        title: "Confessions",
        label: "Book I",
        collection: "Augustine",
        sectionPath: ["Book I", "", "Chapter 1"],
      }),
      "Confessions \u203a Book I \u203a Chapter 1",
    );
    assert.strictEqual(
      formatWhere({
        source: "pseudepigrapha",
        title: "1 Enoch",
        label: "",
        collection: "Apocrypha",
        sectionPath: [],
      }),
      "1 Enoch",
    );
  });

  it("formats passage and query embedding inputs verbatim for soren parity", () => {
    assert.strictEqual(
      formatPassageForEmbedding(
        "Psalm 23 (NRSVUE)",
        false,
        "The Lord is my shepherd.",
      ),
      "Psalm 23 (NRSVUE)\n\nThe Lord is my shepherd.",
    );
    assert.strictEqual(
      formatPassageForEmbedding(
        "Confessions \u203a Book I",
        true,
        "Footnote text.",
      ),
      "Confessions \u203a Book I (footnote)\n\nFootnote text.",
    );
    assert.strictEqual(
      formatQueryForEmbedding(TEST_PROFILE, "good shepherd"),
      "Instruct: Find matching passages\nQuery:good shepherd",
    );
  });
});

describe("CorpusEmbedder.layerTogether", () => {
  it.effect("returns [] without HTTP call when input is empty", () =>
    Effect.gen(function* () {
      const h = buildEmbeddingLayer({
        profile: TEST_PROFILE,
        respond: () => Effect.succeed(jsonResponse("{}")),
      });
      const result = yield* CorpusEmbedder.pipe(
        Effect.flatMap((embedder) => embedder.embed([])),
        Effect.provide(h.layer),
      );
      assert.deepStrictEqual(result, []);
      assert.strictEqual(h.calls.length, 0);
    }),
  );

  it.effect(
    "normalizes base URL, sends bearer auth and model, and reorders out-of-order batch indices",
    () =>
      Effect.gen(function* () {
        const h = buildEmbeddingLayer({
          profile: TEST_PROFILE,
          respond: () =>
            Effect.succeed(
              jsonResponse(
                JSON.stringify({
                  data: [
                    { index: 2, embedding: [3, 0, 0, 0] },
                    { index: 0, embedding: [1, 0, 0, 0] },
                    { index: 1, embedding: [2, 0, 0, 0] },
                  ],
                }),
              ),
            ),
        });
        const vectors = yield* CorpusEmbedder.pipe(
          Effect.flatMap((embedder) => embedder.embed(["a", "b", "c"])),
          Effect.provide(h.layer),
        );
        assert.deepStrictEqual(vectors, [
          [1, 0, 0, 0],
          [2, 0, 0, 0],
          [3, 0, 0, 0],
        ]);
        assert.strictEqual(h.calls.length, 1);
        assert.strictEqual(
          h.calls[0]?.url,
          "http://twin.local:3002/v1/embeddings",
        );
        assert.strictEqual(h.calls[0]?.authorization, "Bearer tuke-local-twin");
        assert.deepStrictEqual(h.calls[0]?.body, {
          model: "test/embed-4d",
          input: ["a", "b", "c"],
        });
      }),
  );

  it.effect(
    "rejects wrong count, duplicate/missing index, dimension mismatch, non-finite values, and invalid JSON without retrying",
    () =>
      Effect.gen(function* () {
        const cases: ReadonlyArray<{
          readonly label: string;
          readonly body: string;
          readonly expected: string;
        }> = [
          {
            label: "invalid json",
            body: "{not-json",
            expected: "Malformed embedding response JSON",
          },
          {
            label: "missing data field",
            body: "{}",
            expected: "Malformed embedding response JSON",
          },
          {
            label: "non-array data field",
            body: JSON.stringify({ data: "bad" }),
            expected: "Malformed embedding response JSON",
          },
          {
            label: "float index field",
            body: JSON.stringify({
              data: [{ index: 0.5, embedding: [1, 2, 3, 4] }],
            }),
            expected: "Malformed embedding response JSON",
          },
          {
            label: "non-numeric embedding entry",
            body: JSON.stringify({
              data: [{ index: 0, embedding: ["bad"] }],
            }),
            expected: "Malformed embedding response JSON",
          },
          {
            label: "wrong count",
            body: JSON.stringify({
              data: [{ index: 0, embedding: [1, 2, 3, 4] }],
            }),
            expected: "Expected 2 embedding(s), received 1",
          },
          {
            label: "duplicate index",
            body: JSON.stringify({
              data: [
                { index: 0, embedding: [1, 2, 3, 4] },
                { index: 0, embedding: [5, 6, 7, 8] },
              ],
            }),
            expected: "contiguous 0..1",
          },
          {
            label: "missing index gap",
            body: JSON.stringify({
              data: [
                { index: 0, embedding: [1, 2, 3, 4] },
                { index: 2, embedding: [5, 6, 7, 8] },
              ],
            }),
            expected: "contiguous 0..1",
          },
          {
            label: "dimension mismatch",
            body: JSON.stringify({
              data: [
                { index: 0, embedding: [1, 2, 3, 4] },
                { index: 1, embedding: [5, 6, 7] },
              ],
            }),
            expected: "Expected embedding dimension 4 at index 1, received 3",
          },
          {
            label: "non-finite value",
            body: '{"data":[{"index":0,"embedding":[1,2,3,4]},{"index":1,"embedding":[1e400,2,3,4]}]}',
            expected: "non-finite value",
          },
        ];

        for (const testCase of cases) {
          const h = buildEmbeddingLayer({
            profile: TEST_PROFILE,
            maxRetries: 2,
            retryBaseMs: 0,
            respond: () => Effect.succeed(jsonResponse(testCase.body)),
          });
          const err = yield* CorpusEmbedder.pipe(
            Effect.flatMap((embedder) => embedder.embed(["first", "second"])),
            Effect.provide(h.layer),
            Effect.flip,
          );
          assert.strictEqual(err._tag, "CorpusEmbeddingError", testCase.label);
          assert.include(err.message, testCase.expected, testCase.label);
          assert.strictEqual(
            h.calls.length,
            1,
            `${testCase.label} should not be retried`,
          );
        }
      }),
  );

  it.effect(
    "does not retry HTTP 400 errors and preserves status and body",
    () =>
      Effect.gen(function* () {
        const h = buildEmbeddingLayer({
          profile: TEST_PROFILE,
          maxRetries: 2,
          retryBaseMs: 0,
          respond: () => Effect.succeed(jsonResponse("bad input payload", 400)),
        });
        const err = yield* CorpusEmbedder.pipe(
          Effect.flatMap((embedder) => embedder.embed(["bad"])),
          Effect.provide(h.layer),
          Effect.flip,
        );
        assert.strictEqual(err._tag, "CorpusEmbeddingError");
        assert.strictEqual(err.status, 400);
        assert.include(err.message, "HTTP 400: bad input payload");
        assert.strictEqual(h.calls.length, 1);
      }),
  );

  it.effect("handles empty error bodies on non-2xx responses", () =>
    Effect.gen(function* () {
      const h = buildEmbeddingLayer({
        profile: TEST_PROFILE,
        maxRetries: 0,
        respond: () => Effect.succeed(jsonResponse("   ", 401)),
      });
      const err = yield* CorpusEmbedder.pipe(
        Effect.flatMap((embedder) => embedder.embed(["x"])),
        Effect.provide(h.layer),
        Effect.flip,
      );
      assert.strictEqual(err.status, 401);
      assert.strictEqual(err.message, "Embedding request returned HTTP 401.");
    }),
  );

  it.effect("retries HTTP 429 and succeeds on a later attempt", () =>
    Effect.gen(function* () {
      const h = buildEmbeddingLayer({
        profile: TEST_PROFILE,
        maxRetries: 2,
        retryBaseMs: 0,
        respond: (_call, attempt) =>
          attempt === 0
            ? Effect.succeed(jsonResponse("rate limited", 429))
            : Effect.succeed(
                jsonResponse(
                  JSON.stringify({
                    data: [{ index: 0, embedding: [9, 8, 7, 6] }],
                  }),
                ),
              ),
      });
      const vectors = yield* CorpusEmbedder.pipe(
        Effect.flatMap((embedder) => embedder.embed(["query"])),
        Effect.provide(h.layer),
      );
      assert.deepStrictEqual(vectors, [[9, 8, 7, 6]]);
      assert.strictEqual(h.calls.length, 2);
    }),
  );

  it.effect("retries HTTP 503 until maxRetries is exhausted", () =>
    Effect.gen(function* () {
      const h = buildEmbeddingLayer({
        profile: TEST_PROFILE,
        maxRetries: 2,
        retryBaseMs: 0,
        respond: () => Effect.succeed(jsonResponse("service unavailable", 503)),
      });
      const err = yield* CorpusEmbedder.pipe(
        Effect.flatMap((embedder) => embedder.embed(["query"])),
        Effect.provide(h.layer),
        Effect.flip,
      );
      assert.strictEqual(err._tag, "CorpusEmbeddingError");
      assert.strictEqual(err.status, 503);
      assert.strictEqual(h.calls.length, 3);
    }),
  );

  it.effect(
    "retries transport errors and succeeds when the upstream recovers",
    () =>
      Effect.gen(function* () {
        const h = buildEmbeddingLayer({
          profile: TEST_PROFILE,
          maxRetries: 2,
          retryBaseMs: 0,
          respond: (_call, attempt, request) =>
            attempt === 0
              ? Effect.fail(
                  new HttpClientError.HttpClientError({
                    reason: new HttpClientError.TransportError({
                      request,
                      description: "ECONNRESET",
                    }),
                  }),
                )
              : Effect.succeed(
                  jsonResponse(
                    JSON.stringify({
                      data: [{ index: 0, embedding: [1, 1, 1, 1] }],
                    }),
                  ),
                ),
        });
        const vectors = yield* CorpusEmbedder.pipe(
          Effect.flatMap((embedder) => embedder.embed(["retry-me"])),
          Effect.provide(h.layer),
        );
        assert.deepStrictEqual(vectors, [[1, 1, 1, 1]]);
        assert.strictEqual(h.calls.length, 2);
      }),
  );

  it.effect(
    "fails with a timeout CorpusEmbeddingError when request exceeds timeoutMs",
    () =>
      Effect.gen(function* () {
        const h = buildEmbeddingLayer({
          profile: TEST_PROFILE,
          timeoutMs: 50,
          maxRetries: 1,
          retryBaseMs: 100,
          respond: () => Effect.never,
        });

        const fiber = yield* CorpusEmbedder.pipe(
          Effect.flatMap((embedder) => embedder.embed(["slow"])),
          Effect.provide(h.layer),
          Effect.flip,
          Effect.forkChild,
        );

        yield* TestClock.adjust("50 millis");
        yield* TestClock.adjust("100 millis");
        yield* TestClock.adjust("50 millis");

        const err = yield* Fiber.join(fiber);
        assert.strictEqual(err._tag, "CorpusEmbeddingError");
        assert.include(err.message, "timed out after 50ms");
        assert.strictEqual(h.calls.length, 2);
      }),
  );

  it.effect(
    "caches single-text queries with LRU recency refresh and eviction",
    () =>
      Effect.gen(function* () {
        const h = makeSequentialEmbeddingLayer(2);

        const result = yield* Effect.gen(function* () {
          const embedder = yield* CorpusEmbedder;
          const a1 = yield* embedder.embed(["a"]);
          const b1 = yield* embedder.embed(["b"]);
          const aHit = yield* embedder.embed(["a"]);
          const c1 = yield* embedder.embed(["c"]);
          const aStillCached = yield* embedder.embed(["a"]);
          const bRefetched = yield* embedder.embed(["b"]);
          return { a1, b1, aHit, c1, aStillCached, bRefetched };
        }).pipe(Effect.provide(h.layer));

        assert.deepStrictEqual(result.a1, [[1, 0, 0, 0]]);
        assert.deepStrictEqual(result.b1, [[2, 0, 0, 0]]);
        assert.deepStrictEqual(result.aHit, [[1, 0, 0, 0]]);
        assert.deepStrictEqual(result.c1, [[3, 0, 0, 0]]);
        assert.deepStrictEqual(result.aStillCached, [[1, 0, 0, 0]]);
        assert.deepStrictEqual(result.bRefetched, [[4, 0, 0, 0]]);
        assert.strictEqual(h.calls.length, 4);
      }),
  );

  it.effect("disables single-text caching when cacheSize is 0", () =>
    Effect.gen(function* () {
      const h = makeSequentialEmbeddingLayer(0);

      const [first, second] = yield* Effect.gen(function* () {
        const embedder = yield* CorpusEmbedder;
        return [
          yield* embedder.embed(["same"]),
          yield* embedder.embed(["same"]),
        ] as const;
      }).pipe(Effect.provide(h.layer));

      assert.deepStrictEqual(first, [[1, 0, 0, 0]]);
      assert.deepStrictEqual(second, [[2, 0, 0, 0]]);
      assert.strictEqual(h.calls.length, 2);
    }),
  );

  it.effect(
    "handles unreadable response bodies on both non-2xx and 2xx responses",
    () =>
      Effect.gen(function* () {
        const errBodyLayer = buildEmbeddingLayer({
          profile: TEST_PROFILE,
          maxRetries: 0,
          respond: () =>
            Effect.succeed(makeUnreadableResponse(502, "broken error stream")),
        });
        const non2xxErr = yield* CorpusEmbedder.pipe(
          Effect.flatMap((embedder) => embedder.embed(["x"])),
          Effect.provide(errBodyLayer.layer),
          Effect.flip,
        );
        assert.strictEqual(non2xxErr.status, 502);
        assert.strictEqual(
          non2xxErr.message,
          "Embedding request returned HTTP 502.",
        );

        const okBodyLayer = buildEmbeddingLayer({
          profile: TEST_PROFILE,
          maxRetries: 1,
          retryBaseMs: 0,
          respond: (_call, attempt) =>
            attempt === 0
              ? Effect.succeed(makeUnreadableResponse(200, "truncated stream"))
              : Effect.succeed(
                  jsonResponse(
                    JSON.stringify({
                      data: [{ index: 0, embedding: [4, 3, 2, 1] }],
                    }),
                  ),
                ),
        });
        const recovered = yield* CorpusEmbedder.pipe(
          Effect.flatMap((embedder) => embedder.embed(["x"])),
          Effect.provide(okBodyLayer.layer),
        );
        assert.deepStrictEqual(recovered, [[4, 3, 2, 1]]);
        assert.strictEqual(okBodyLayer.calls.length, 2);
      }),
  );
});

describe("CorpusEmbedder.layerFromConfig", () => {
  it.effect(
    "resolves twin provider URL precedence and default model override",
    () =>
      Effect.gen(function* () {
        const twinDefault = runConfigEnv({ EMBEDDINGS_PROVIDER: "  TWIN " });
        yield* CorpusEmbedder.pipe(
          Effect.flatMap((e) => e.embed(["q"])),
          Effect.provide(twinDefault.layer),
        );
        assert.strictEqual(
          twinDefault.calls[0]?.url,
          "http://localhost:3002/v1/embeddings",
        );
        assert.strictEqual(
          twinDefault.calls[0]?.authorization,
          "Bearer tuke-local-twin",
        );

        const twinFromBase = runConfigEnv({
          ASSISTANT_PROVIDER: "twin",
          TOGETHER_BASE_URL: "http://base.twin:4002/v1",
          TOGETHER_EMBEDDINGS_MODEL: "custom/qwen-embed",
        });
        yield* CorpusEmbedder.pipe(
          Effect.flatMap((e) => e.embed(["q"])),
          Effect.provide(twinFromBase.layer),
        );
        assert.strictEqual(
          twinFromBase.calls[0]?.url,
          "http://base.twin:4002/v1/embeddings",
        );
        assert.strictEqual(
          twinFromBase.calls[0]?.body.model,
          "custom/qwen-embed",
        );

        const twinExplicit = runConfigEnv({
          DEFAULT_ASSISTANT_PROVIDER: "twin",
          TOGETHER_TWIN_URL: "http://explicit.twin:5002/v1",
          TOGETHER_BASE_URL: "http://ignored.base:4002/v1",
        });
        yield* CorpusEmbedder.pipe(
          Effect.flatMap((e) => e.embed(["q"])),
          Effect.provide(twinExplicit.layer),
        );
        assert.strictEqual(
          twinExplicit.calls[0]?.url,
          "http://explicit.twin:5002/v1/embeddings",
        );
      }),
  );

  it.effect(
    "resolves together provider with live key and rejects missing/placeholder/twin keys cleanly",
    () =>
      Effect.gen(function* () {
        const live = runConfigEnv({
          EMBEDDINGS_PROVIDER: "together",
          TOGETHER_API_KEY: "real-live-key",
          EMBEDDINGS_TIMEOUT_MS: "45000",
        });
        yield* CorpusEmbedder.pipe(
          Effect.flatMap((e) => e.embed(["q"])),
          Effect.provide(live.layer),
        );
        assert.strictEqual(
          live.calls[0]?.url,
          "https://api.together.ai/v1/embeddings",
        );
        assert.strictEqual(
          live.calls[0]?.authorization,
          "Bearer real-live-key",
        );

        const liveCustomBase = runConfigEnv({
          EMBEDDINGS_PROVIDER: "together",
          TOGETHER_BASE_URL: "https://proxy.together.example/v1",
          TOGETHER_API_KEY: "real-live-key",
        });
        yield* CorpusEmbedder.pipe(
          Effect.flatMap((e) => e.embed(["q"])),
          Effect.provide(liveCustomBase.layer),
        );
        assert.strictEqual(
          liveCustomBase.calls[0]?.url,
          "https://proxy.together.example/v1/embeddings",
        );

        for (const apiKey of [
          "",
          "tgp_v1_xxxreplacemexxx",
          "tuke-local-twin",
        ]) {
          const invalid = runConfigEnv({
            EMBEDDINGS_PROVIDER: "together",
            ...(apiKey ? { TOGETHER_API_KEY: apiKey } : {}),
          });
          const err = yield* CorpusEmbedder.pipe(
            Effect.flatMap((e) => e.embed(["q"])),
            Effect.provide(invalid.layer),
            Effect.flip,
          );
          assert.strictEqual(err._tag, "CorpusEmbeddingError");
          assert.include(err.message, "TOGETHER_API_KEY");
          assert.strictEqual(invalid.calls.length, 0);
        }
      }),
  );

  it.effect(
    "returns a failing embedder for disabled, scripted, and unknown providers",
    () =>
      Effect.gen(function* () {
        for (const testCase of [
          {
            env: {
              EMBEDDINGS_PROVIDER: "disabled",
              ASSISTANT_PROVIDER: "together",
              TOGETHER_API_KEY: "real-key",
            },
            expected: 'Embeddings disabled for provider "disabled"',
          },
          {
            env: { ASSISTANT_PROVIDER: "scripted" },
            expected: 'Embeddings disabled for provider "scripted"',
          },
          {
            env: { EMBEDDINGS_PROVIDER: "openai" },
            expected: 'Unsupported embeddings provider "openai"',
          },
        ]) {
          const h = runConfigEnv(testCase.env);
          const err = yield* CorpusEmbedder.pipe(
            Effect.flatMap((e) => e.embed(["q"])),
            Effect.provide(h.layer),
            Effect.flip,
          );
          assert.strictEqual(err._tag, "CorpusEmbeddingError");
          assert.include(err.message, testCase.expected);
          assert.strictEqual(h.calls.length, 0);
        }
      }),
  );

  it.effect(
    "handles unset provider fallbacks with TOGETHER_BASE_URL, real key, or neither",
    () =>
      Effect.gen(function* () {
        const fromBaseUrl = runConfigEnv({
          TOGETHER_BASE_URL: "http://custom:8080/v1",
        });
        yield* CorpusEmbedder.pipe(
          Effect.flatMap((e) => e.embed(["q"])),
          Effect.provide(fromBaseUrl.layer),
        );
        assert.strictEqual(
          fromBaseUrl.calls[0]?.url,
          "http://custom:8080/v1/embeddings",
        );
        assert.strictEqual(
          fromBaseUrl.calls[0]?.authorization,
          "Bearer tuke-local-twin",
        );

        const fromBaseUrlWithKey = runConfigEnv({
          TOGETHER_BASE_URL: "http://custom:8080/v1",
          TOGETHER_API_KEY: "custom-key",
        });
        yield* CorpusEmbedder.pipe(
          Effect.flatMap((e) => e.embed(["q"])),
          Effect.provide(fromBaseUrlWithKey.layer),
        );
        assert.strictEqual(
          fromBaseUrlWithKey.calls[0]?.authorization,
          "Bearer custom-key",
        );

        const fromRealKey = runConfigEnv({
          TOGETHER_API_KEY: "live-key-only",
        });
        yield* CorpusEmbedder.pipe(
          Effect.flatMap((e) => e.embed(["q"])),
          Effect.provide(fromRealKey.layer),
        );
        assert.strictEqual(
          fromRealKey.calls[0]?.url,
          "https://api.together.ai/v1/embeddings",
        );
        assert.strictEqual(
          fromRealKey.calls[0]?.authorization,
          "Bearer live-key-only",
        );

        const empty = runConfigEnv({});
        const emptyErr = yield* CorpusEmbedder.pipe(
          Effect.flatMap((e) => e.embed(["q"])),
          Effect.provide(empty.layer),
          Effect.flip,
        );
        assert.strictEqual(emptyErr._tag, "CorpusEmbeddingError");
        assert.include(emptyErr.message, "No embeddings provider");
        assert.strictEqual(empty.calls.length, 0);
      }),
  );

  it.effect(
    "falls back to default timeout when EMBEDDINGS_TIMEOUT_MS is non-positive or empty and rejects non-integer values",
    () =>
      Effect.gen(function* () {
        for (const value of ["", "0", "-10"]) {
          const h = runConfigEnv({
            EMBEDDINGS_PROVIDER: "twin",
            EMBEDDINGS_TIMEOUT_MS: value,
          });
          const vectors = yield* CorpusEmbedder.pipe(
            Effect.flatMap((e) => e.embed(["ok"])),
            Effect.provide(h.layer),
          );
          assert.strictEqual(vectors.length, 1);
        }

        const invalid = runConfigEnv({
          EMBEDDINGS_PROVIDER: "twin",
          EMBEDDINGS_TIMEOUT_MS: "not-an-int",
        });
        const err = yield* CorpusEmbedder.pipe(
          Effect.flatMap((e) => e.embed(["ok"])),
          Effect.provide(invalid.layer),
          Effect.flip,
        );
        assert.strictEqual(err._tag, "ConfigError");
      }),
  );
});
