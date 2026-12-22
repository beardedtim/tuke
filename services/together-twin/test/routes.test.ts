import { assert, describe, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Stream, Tracer } from "effect";
import {
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpRouter,
  HttpServerResponse,
} from "effect/http";
import type { TogetherTwinHttpError } from "../src/errors.ts";
import {
  validateBearerAuth,
  validateChatCompletionPayload,
  validateEmbeddingsPayload,
} from "../src/policy.ts";
import { TwinRoutes } from "../src/routes.ts";
import { AimockUpstream } from "../src/upstream.ts";

interface CapturedRequest {
  readonly method: string;
  readonly url: string;
  readonly authorization: string | undefined;
  readonly contentType: string | undefined;
  readonly body: string;
}

interface TogetherErrorEnvelope {
  readonly error: {
    readonly message: string;
    readonly type: string;
    readonly param: string | null;
    readonly code?: string;
  };
}

const EXPECTED_MISSING_KEY_MSG =
  "Missing API key. You need to provide your API key in an Authorization header using Bearer auth (i.e. Authorization: Bearer YOUR_KEY) You can find your API key at https://api.together.ai/settings/api-keys.";
const EXPECTED_INVALID_KEY_MSG =
  "Invalid API key provided. You can find your API key at https://api.together.ai/settings/api-keys.";
const EXPECTED_EMPTY_MESSAGES_MSG =
  "messages: Invalid 'messages': empty array. Expected an array with minimum length 1, but got an empty array instead.";
const EXPECTED_EMPTY_INPUT_MSG =
  "input: Invalid 'input': empty array. Expected an array with minimum length 1, but got an empty array instead.";

function makeTwinRequest(
  path: string,
  body: string | Record<string, unknown>,
  headers: Record<string, string> = {
    authorization: "Bearer tuke-local-twin",
  },
): Request {
  return new Request(`http://twin.local${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function makeChatRequest(
  body: string | Record<string, unknown>,
  headers?: Record<string, string>,
): Request {
  return makeTwinRequest("/v1/chat/completions", body, headers);
}

function makeEmbeddingsRequest(
  body: string | Record<string, unknown>,
  headers?: Record<string, string>,
): Request {
  return makeTwinRequest("/v1/embeddings", body, headers);
}

async function assertErrorEnvelope(
  res: Response,
  expectedStatus: number,
  expected: {
    readonly type: string;
    readonly param: string | null;
    readonly code?: string | null;
    readonly messageIncludes?: string;
    readonly message?: string;
  },
): Promise<void> {
  assert.strictEqual(res.status, expectedStatus);
  const body = (await res.json()) as TogetherErrorEnvelope;
  assert.strictEqual(body.error.type, expected.type);
  assert.strictEqual(body.error.param, expected.param);
  if (expected.code === null) {
    assert.strictEqual("code" in body.error, false);
  } else if (expected.code !== undefined) {
    assert.strictEqual(body.error.code, expected.code);
  }
  if (expected.message !== undefined) {
    assert.strictEqual(body.error.message, expected.message);
  }
  if (expected.messageIncludes !== undefined) {
    assert.include(body.error.message, expected.messageIncludes);
  }
}

const assertPolicyFieldErrors = Effect.fnUntraced(function* (
  validate: (rawBody: string) => Effect.Effect<unknown, TogetherTwinHttpError>,
  payloads: ReadonlyArray<Record<string, unknown>>,
  expected: {
    readonly param: string;
    readonly code: string;
  },
) {
  for (const payload of payloads) {
    const err = yield* validate(JSON.stringify(payload)).pipe(Effect.flip);
    assert.strictEqual(err.status, 400);
    assert.strictEqual(err.param, expected.param);
    assert.strictEqual(err.code, expected.code);
  }
});

const assertInvalidModels = Effect.fnUntraced(function* (
  validate: (rawBody: string) => Effect.Effect<unknown, TogetherTwinHttpError>,
  invalidModels: ReadonlyArray<string>,
  extraFields: Record<string, unknown>,
) {
  for (const invalidModel of invalidModels) {
    const err = yield* validate(
      JSON.stringify({ model: invalidModel, ...extraFields }),
    ).pipe(Effect.flip);
    assert.strictEqual(err.status, 404);
    assert.strictEqual(err.errorType, "not_found");
    assert.strictEqual(err.param, null);
    assert.strictEqual(err.code, null);
    assert.strictEqual(err.message, "Model not found");
  }
});

function readRequestBody(request: HttpClientRequest.HttpClientRequest): string {
  if (request.body._tag === "Uint8Array") {
    return new TextDecoder().decode(request.body.body);
  }
  return "";
}

function makeWebApp(options: {
  readonly env?: Record<string, string>;
  readonly respond: (
    request: HttpClientRequest.HttpClientRequest,
    captured: CapturedRequest,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    HttpClientError.HttpClientError
  >;
}) {
  const captured: CapturedRequest[] = [];
  const spans: Tracer.NativeSpan[] = [];
  const tracer = Tracer.make({
    span(spanOptions) {
      const span = new Tracer.NativeSpan(spanOptions);
      spans.push(span);
      return span;
    },
  });
  const fakeClient = HttpClient.make((request) => {
    const entry: CapturedRequest = {
      method: request.method,
      url: request.url,
      authorization: request.headers.authorization,
      contentType:
        request.body._tag === "Uint8Array"
          ? request.body.contentType
          : request.headers["content-type"],
      body: readRequestBody(request),
    };
    captured.push(entry);
    return options
      .respond(request, entry)
      .pipe(
        Effect.map((serverRes) =>
          HttpServerResponse.toClientResponse(serverRes, { request }),
        ),
      );
  });

  const configLayer = ConfigProvider.layer(
    ConfigProvider.fromEnv({ env: options.env ?? {} }),
  );
  const upstreamLayer = AimockUpstream.layerFromClient.pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeClient)),
    Layer.provide(configLayer),
  );
  const appLayer = TwinRoutes.pipe(Layer.provide(upstreamLayer));
  const webApp = HttpRouter.toWebHandler(appLayer, {
    middleware: (effect) =>
      Effect.provideService(effect, Tracer.Tracer, tracer),
  });
  return { ...webApp, captured, spans };
}

function makeTransportError(
  request: HttpClientRequest.HttpClientRequest,
): HttpClientError.HttpClientError {
  return new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({
      request,
      description: "ECONNREFUSED",
    }),
  });
}

describe("together-twin policy helpers", () => {
  it.effect(
    "distinguishes missing_api_key vs invalid_api_key matching real Together 401 envelopes",
    () =>
      Effect.gen(function* () {
        const ok = yield* validateBearerAuth("  Bearer tuke-local-twin  ");
        assert.strictEqual(ok, "Bearer tuke-local-twin");

        for (const missing of [undefined, "", "   "]) {
          const err = yield* validateBearerAuth(missing).pipe(Effect.flip);
          assert.strictEqual(err.status, 401);
          assert.strictEqual(err.errorType, "invalid_request_error");
          assert.strictEqual(err.param, null);
          assert.strictEqual(err.code, "missing_api_key");
          assert.strictEqual(err.message, EXPECTED_MISSING_KEY_MSG);
        }

        for (const invalid of [
          "Basic dGVzdDp0ZXN0",
          "Bearer",
          "Bearer   ",
          "Bearer token extra",
        ]) {
          const err = yield* validateBearerAuth(invalid).pipe(Effect.flip);
          assert.strictEqual(err.status, 401);
          assert.strictEqual(err.errorType, "invalid_request_error");
          assert.strictEqual(err.param, null);
          assert.strictEqual(err.code, "invalid_api_key");
          assert.strictEqual(err.message, EXPECTED_INVALID_KEY_MSG);
        }
      }),
  );

  it.effect(
    "validates JSON syntax, model, messages, reasoning_effort, and strips Together-only fields",
    () =>
      Effect.gen(function* () {
        for (const effort of ["low", "medium", "high", "max"] as const) {
          const valid = yield* validateChatCompletionPayload(
            JSON.stringify({
              model: "zai-org/GLM-5.3-Flash",
              messages: [{ role: "user", content: "Psalm 23" }],
              store: true,
              reasoning_effort: effort,
              chat_template_kwargs: { clear_thinking: false },
              stream: true,
              temperature: 0.2,
            }),
          );
          assert.strictEqual(valid.model, "zai-org/GLM-5.3-Flash");
          const parsed = JSON.parse(valid.forwardBodyJson) as Record<
            string,
            unknown
          >;
          assert.strictEqual("store" in parsed, false);
          assert.strictEqual("reasoning_effort" in parsed, false);
          assert.strictEqual("chat_template_kwargs" in parsed, false);
          assert.strictEqual(parsed.stream, true);
          assert.strictEqual(parsed.temperature, 0.2);
        }

        for (const badJson of ["{not-json", "[]"]) {
          const err = yield* validateChatCompletionPayload(badJson).pipe(
            Effect.flip,
          );
          assert.strictEqual(err.status, 400);
          assert.strictEqual(err.errorType, "invalid_request_error");
          assert.strictEqual(err.param, null);
          assert.strictEqual(err.code, "json_syntax_error");
          assert.strictEqual(err.message, "Invalid JSON payload");
        }

        yield* assertPolicyFieldErrors(
          validateChatCompletionPayload,
          [
            { messages: [{ role: "user", content: "hi" }] },
            { model: "", messages: [{ role: "user", content: "hi" }] },
            { model: 123, messages: [{ role: "user", content: "hi" }] },
          ],
          { param: "model", code: "invalid_request" },
        );

        yield* assertPolicyFieldErrors(
          validateChatCompletionPayload,
          [
            { model: "zai-org/GLM-5.3-Flash" },
            { model: "zai-org/GLM-5.3-Flash", messages: "hello" },
            { model: "zai-org/GLM-5.3-Flash", messages: ["raw"] },
          ],
          { param: "messages", code: "invalid_request" },
        );

        const emptyMessagesErr = yield* validateChatCompletionPayload(
          JSON.stringify({ model: "zai-org/GLM-5.3-Flash", messages: [] }),
        ).pipe(Effect.flip);
        assert.strictEqual(emptyMessagesErr.status, 400);
        assert.strictEqual(emptyMessagesErr.errorType, "invalid_request_error");
        assert.strictEqual(emptyMessagesErr.param, "messages");
        assert.strictEqual(emptyMessagesErr.code, "empty_array");
        assert.strictEqual(
          emptyMessagesErr.message,
          EXPECTED_EMPTY_MESSAGES_MSG,
        );

        yield* assertPolicyFieldErrors(
          validateChatCompletionPayload,
          ["ultra", "", 42, null].map((reasoning_effort) => ({
            model: "zai-org/GLM-5.3-Flash",
            messages: [{ role: "user", content: "hi" }],
            reasoning_effort,
          })),
          { param: "reasoning_effort", code: "invalid_value" },
        );

        yield* assertInvalidModels(
          validateChatCompletionPayload,
          ["gpt-4o", "zai-org/", "/GLM-5.3", "a/b/c", "zai org/GLM-5.3"],
          { messages: [{ role: "user", content: "hi" }] },
        );
      }),
  );

  it.effect(
    "validates embeddings payloads including single/array input, dimensions, encoding_format, and model namespace",
    () =>
      Effect.gen(function* () {
        const single = yield* validateEmbeddingsPayload(
          JSON.stringify({
            model: "Qwen/Qwen3-Embedding-4B",
            input: "In the beginning",
            user: "study-1",
          }),
        );
        assert.strictEqual(single.model, "Qwen/Qwen3-Embedding-4B");
        assert.deepStrictEqual(single.inputs, ["In the beginning"]);
        assert.strictEqual("dimensions" in single, false);
        assert.strictEqual("encodingFormat" in single, false);
        assert.strictEqual(single.forwardableRecord.user, "study-1");

        const batchMin = yield* validateEmbeddingsPayload(
          JSON.stringify({
            model: "BAAI/bge-large-en-v1.5",
            input: ["Psalm 23", "Psalm 24"],
            dimensions: 1,
            encoding_format: "float",
          }),
        );
        assert.deepStrictEqual(batchMin.inputs, ["Psalm 23", "Psalm 24"]);
        assert.strictEqual(batchMin.dimensions, 1);
        assert.strictEqual(batchMin.encodingFormat, "float");

        const maxDims = yield* validateEmbeddingsPayload(
          JSON.stringify({
            model: "Qwen/Qwen3-Embedding-4B",
            input: "Grace",
            dimensions: 16384,
            encoding_format: "base64",
          }),
        );
        assert.strictEqual(maxDims.dimensions, 16384);
        assert.strictEqual(maxDims.encodingFormat, "base64");

        for (const badJson of ["{not-json", "[]"]) {
          const err = yield* validateEmbeddingsPayload(badJson).pipe(
            Effect.flip,
          );
          assert.strictEqual(err.status, 400);
          assert.strictEqual(err.param, null);
          assert.strictEqual(err.code, "json_syntax_error");
        }

        yield* assertPolicyFieldErrors(
          validateEmbeddingsPayload,
          [
            { input: "hi" },
            { model: "", input: "hi" },
            { model: 99, input: "hi" },
          ],
          { param: "model", code: "invalid_request" },
        );

        yield* assertPolicyFieldErrors(
          validateEmbeddingsPayload,
          [
            { model: "Qwen/Qwen3-Embedding-4B" },
            { model: "Qwen/Qwen3-Embedding-4B", input: 42 },
            { model: "Qwen/Qwen3-Embedding-4B", input: "" },
            { model: "Qwen/Qwen3-Embedding-4B", input: "   \t\n" },
            { model: "Qwen/Qwen3-Embedding-4B", input: ["valid", 123] },
            { model: "Qwen/Qwen3-Embedding-4B", input: ["valid", ""] },
            { model: "Qwen/Qwen3-Embedding-4B", input: ["valid", "   "] },
          ],
          { param: "input", code: "invalid_request" },
        );

        const emptyArrayErr = yield* validateEmbeddingsPayload(
          JSON.stringify({ model: "Qwen/Qwen3-Embedding-4B", input: [] }),
        ).pipe(Effect.flip);
        assert.strictEqual(emptyArrayErr.status, 400);
        assert.strictEqual(emptyArrayErr.param, "input");
        assert.strictEqual(emptyArrayErr.code, "empty_array");
        assert.strictEqual(emptyArrayErr.message, EXPECTED_EMPTY_INPUT_MSG);

        yield* assertPolicyFieldErrors(
          validateEmbeddingsPayload,
          [0, -1, 1.5, 16385, "256", null].map((dimensions) => ({
            model: "Qwen/Qwen3-Embedding-4B",
            input: "hello",
            dimensions,
          })),
          { param: "dimensions", code: "invalid_value" },
        );

        yield* assertPolicyFieldErrors(
          validateEmbeddingsPayload,
          ["int8", "", 42, null].map((encoding_format) => ({
            model: "Qwen/Qwen3-Embedding-4B",
            input: "hello",
            encoding_format,
          })),
          { param: "encoding_format", code: "invalid_value" },
        );

        yield* assertInvalidModels(
          validateEmbeddingsPayload,
          [
            "text-embedding-3-small",
            "Qwen/",
            "/Qwen3-Embedding-4B",
            "a/b/c",
            "Qwen org/model",
          ],
          { input: "hello" },
        );
      }),
  );
});

describe("TwinRoutes HTTP seam", () => {
  it("returns 200 ok from /.well-known/healthy even when upstream fails", async () => {
    const app = makeWebApp({
      respond: (req) => Effect.fail(makeTransportError(req)),
    });
    try {
      const res = await app.handler(
        new Request("http://twin.local/.well-known/healthy"),
      );
      assert.strictEqual(res.status, 200);
      assert.deepStrictEqual(await res.json(), { status: "ok" });
      assert.strictEqual(app.captured.length, 0);
    } finally {
      await app.dispose();
    }
  });

  it("probes AIMOCK_BASE_URL/ready on /.well-known/ready and normalizes trailing slashes", async () => {
    const app = makeWebApp({
      env: { AIMOCK_BASE_URL: "http://aimock.internal:4010///" },
      respond: () =>
        Effect.succeed(HttpServerResponse.jsonUnsafe({ status: "ready" })),
    });
    try {
      const res = await app.handler(
        new Request("http://twin.local/.well-known/ready"),
      );
      assert.strictEqual(res.status, 200);
      assert.deepStrictEqual(await res.json(), { status: "ok" });
      assert.strictEqual(app.captured.length, 1);
      assert.strictEqual(app.captured[0]?.method, "GET");
      assert.strictEqual(
        app.captured[0]?.url,
        "http://aimock.internal:4010/ready",
      );
    } finally {
      await app.dispose();
    }
  });

  it("uses default http://localhost:4010 and returns 503 when upstream /ready returns non-2xx or transport errors", async () => {
    const assertUnavailable = async (
      res: Response,
      expectedMessagePart: string,
    ) => {
      assert.strictEqual(res.status, 503);
      const body = (await res.json()) as TogetherErrorEnvelope;
      assert.strictEqual(body.error.type, "server_error");
      assert.strictEqual(body.error.param, null);
      assert.strictEqual(body.error.code, "upstream_unavailable");
      assert.include(body.error.message, expectedMessagePart);
    };

    for (const status of [199, 300, 503]) {
      const app = makeWebApp({
        respond: () =>
          Effect.succeed(HttpServerResponse.text("not ready", { status })),
      });
      try {
        const res = await app.handler(
          new Request("http://twin.local/.well-known/ready"),
        );
        assert.strictEqual(app.captured[0]?.url, "http://localhost:4010/ready");
        await assertUnavailable(res, String(status));
      } finally {
        await app.dispose();
      }
    }

    const downApp = makeWebApp({
      respond: (req) => Effect.fail(makeTransportError(req)),
    });
    try {
      const res = await downApp.handler(
        new Request("http://twin.local/.well-known/ready"),
      );
      await assertUnavailable(res, "Upstream aimock readiness probe failed.");
    } finally {
      await downApp.dispose();
    }
  });

  it("accepts boundary 200 and 299 statuses from upstream /ready", async () => {
    for (const status of [200, 299]) {
      const app = makeWebApp({
        respond: () => Effect.succeed(HttpServerResponse.empty({ status })),
      });
      try {
        const readyRes = await app.handler(
          new Request("http://twin.local/.well-known/ready"),
        );
        assert.strictEqual(readyRes.status, 200);
        const payload = (await readyRes.json()) as { status: string };
        assert.strictEqual(payload.status, "ok");
      } finally {
        await app.dispose();
      }
    }
  });

  it("returns Together-exact 401 JSON envelopes for missing vs malformed Authorization headers", async () => {
    const app = makeWebApp({
      respond: () => Effect.succeed(HttpServerResponse.empty({ status: 200 })),
    });
    try {
      const cases: ReadonlyArray<{
        readonly headers: Record<string, string>;
        readonly code: string;
        readonly message: string;
      }> = [
        {
          headers: {},
          code: "missing_api_key",
          message: EXPECTED_MISSING_KEY_MSG,
        },
        {
          headers: { authorization: "" },
          code: "missing_api_key",
          message: EXPECTED_MISSING_KEY_MSG,
        },
        {
          headers: { authorization: "Basic abc123" },
          code: "invalid_api_key",
          message: EXPECTED_INVALID_KEY_MSG,
        },
        {
          headers: { authorization: "Bearer   " },
          code: "invalid_api_key",
          message: EXPECTED_INVALID_KEY_MSG,
        },
      ];

      for (const testCase of cases) {
        const res = await app.handler(
          new Request("http://twin.local/v1/chat/completions", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...testCase.headers,
            },
            body: JSON.stringify({
              model: "zai-org/GLM-5.3-Flash",
              messages: [{ role: "user", content: "Hello" }],
            }),
          }),
        );
        assert.strictEqual(res.status, 401);
        assert.deepStrictEqual(await res.json(), {
          error: {
            message: testCase.message,
            type: "invalid_request_error",
            param: null,
            code: testCase.code,
          },
        });
      }
      assert.strictEqual(app.captured.length, 0);
    } finally {
      await app.dispose();
    }
  });

  it("returns Together-exact 400 JSON envelopes for malformed JSON, empty messages, and invalid fields", async () => {
    const app = makeWebApp({
      respond: () => Effect.succeed(HttpServerResponse.empty({ status: 200 })),
    });
    try {
      const badJsonRes = await app.handler(makeChatRequest("{bad json"));
      assert.strictEqual(badJsonRes.status, 400);
      assert.deepStrictEqual(await badJsonRes.json(), {
        error: {
          message: "Invalid JSON payload",
          type: "invalid_request_error",
          param: null,
          code: "json_syntax_error",
        },
      });

      const emptyMsgsRes = await app.handler(
        makeChatRequest({ model: "zai-org/GLM-5.3-Flash", messages: [] }),
      );
      assert.strictEqual(emptyMsgsRes.status, 400);
      assert.deepStrictEqual(await emptyMsgsRes.json(), {
        error: {
          message: EXPECTED_EMPTY_MESSAGES_MSG,
          type: "invalid_request_error",
          param: "messages",
          code: "empty_array",
        },
      });

      const badEffortRes = await app.handler(
        makeChatRequest({
          model: "zai-org/GLM-5.3-Flash",
          messages: [{ role: "user", content: "hi" }],
          reasoning_effort: "extreme",
        }),
      );
      assert.strictEqual(badEffortRes.status, 400);
      const effortBody = (await badEffortRes.json()) as TogetherErrorEnvelope;
      assert.strictEqual(effortBody.error.param, "reasoning_effort");
      assert.strictEqual(effortBody.error.code, "invalid_value");

      assert.strictEqual(app.captured.length, 0);
    } finally {
      await app.dispose();
    }
  });

  it("rejects non-namespaced OpenAI model names with Together's exact 404 not_found envelope (without code key)", async () => {
    const app = makeWebApp({
      respond: () => Effect.succeed(HttpServerResponse.empty({ status: 200 })),
    });
    try {
      for (const model of ["gpt-4o", "zai-org/", "/GLM-5.3"]) {
        const res = await app.handler(
          makeChatRequest({
            model,
            messages: [{ role: "user", content: "Psalm 23" }],
          }),
        );
        assert.strictEqual(res.status, 404);
        const body = (await res.json()) as Record<string, unknown>;
        assert.deepStrictEqual(body, {
          error: {
            message: "Model not found",
            type: "not_found",
            param: null,
          },
        });
      }
      assert.strictEqual(app.captured.length, 0);
    } finally {
      await app.dispose();
    }
  });

  it("strips Together-only fields, preserves tools + stream, forwards Bearer auth, and streams multi-chunk SSE bytes intact", async () => {
    const sseChunks = [
      'data: {"choices":[{"delta":{"reasoning_content":"Thinking..."}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"Let\'s look at Psalm 23."}}]}\n\n',
      "data: [DONE]\n\n",
    ];
    const encoder = new TextEncoder();

    const app = makeWebApp({
      env: { AIMOCK_BASE_URL: "http://aimock.local:4010" },
      respond: () =>
        Effect.succeed(
          HttpServerResponse.stream(
            Stream.fromIterable(sseChunks.map((c) => encoder.encode(c))),
            {
              status: 200,
              contentType: "text/event-stream",
              headers: {
                "cache-control": "no-cache",
                "x-request-id": "req-sse-123",
              },
            },
          ),
        ),
    });

    try {
      const requestPayload = {
        model: "zai-org/GLM-5.3-Flash",
        stream: true,
        store: true,
        reasoning_effort: "low",
        chat_template_kwargs: { clear_thinking: false },
        tool_choice: "auto",
        tools: [
          {
            type: "function",
            function: {
              name: "upsert_study_note",
              parameters: { type: "object" },
            },
          },
        ],
        messages: [{ role: "user", content: "Draft a study note on Psalm 23" }],
      };

      const res = await app.handler(makeChatRequest(requestPayload));

      assert.strictEqual(res.status, 200);
      assert.strictEqual(res.headers.get("content-type"), "text/event-stream");
      assert.strictEqual(res.headers.get("x-request-id"), "req-sse-123");
      assert.strictEqual(await res.text(), sseChunks.join(""));

      assert.strictEqual(app.captured.length, 1);
      const forwarded = app.captured[0];
      assert.strictEqual(forwarded?.method, "POST");
      assert.strictEqual(
        forwarded?.url,
        "http://aimock.local:4010/v1/chat/completions",
      );
      assert.strictEqual(forwarded?.authorization, "Bearer tuke-local-twin");
      assert.strictEqual(forwarded?.contentType, "application/json");

      const forwardedBody = JSON.parse(forwarded?.body ?? "{}") as Record<
        string,
        unknown
      >;
      assert.strictEqual("store" in forwardedBody, false);
      assert.strictEqual("reasoning_effort" in forwardedBody, false);
      assert.strictEqual("chat_template_kwargs" in forwardedBody, false);
      assert.strictEqual(forwardedBody.model, "zai-org/GLM-5.3-Flash");
      assert.strictEqual(forwardedBody.stream, true);
      assert.strictEqual(forwardedBody.tool_choice, "auto");
      assert.deepStrictEqual(forwardedBody.tools, requestPayload.tools);
      assert.deepStrictEqual(forwardedBody.messages, requestPayload.messages);
    } finally {
      await app.dispose();
    }
  });

  it("maps upstream transport errors to 502 and passes upstream 429 status/headers through intact", async () => {
    const simplePayload = {
      model: "zai-org/GLM-5.3-Flash",
      messages: [{ role: "user", content: "Hello" }],
    };

    const transportDownApp = makeWebApp({
      respond: (req) => Effect.fail(makeTransportError(req)),
    });
    try {
      const res = await transportDownApp.handler(
        makeChatRequest(simplePayload),
      );
      assert.strictEqual(res.status, 502);
      assert.deepStrictEqual(await res.json(), {
        error: {
          message: "Upstream aimock request failed.",
          type: "server_error",
          param: null,
          code: "upstream_error",
        },
      });
    } finally {
      await transportDownApp.dispose();
    }

    const rateLimitedApp = makeWebApp({
      respond: () =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            {
              error: {
                message: "Rate limit exceeded",
                type: "rate_limit_error",
                param: null,
                code: "rate_limit_exceeded",
              },
            },
            {
              status: 429,
              headers: {
                "retry-after": "12",
                "x-request-id": "req-429-xyz",
              },
            },
          ),
        ),
    });
    try {
      const res = await rateLimitedApp.handler(makeChatRequest(simplePayload));
      assert.strictEqual(res.status, 429);
      assert.strictEqual(res.headers.get("retry-after"), "12");
      assert.strictEqual(res.headers.get("x-request-id"), "req-429-xyz");
      const body = (await res.json()) as TogetherErrorEnvelope;
      assert.strictEqual(body.error.code, "rate_limit_exceeded");
    } finally {
      await rateLimitedApp.dispose();
    }
  });

  it("handles POST /v1/embeddings auth and validation failures before calling upstream", async () => {
    const app = makeWebApp({
      respond: () => Effect.succeed(HttpServerResponse.empty({ status: 200 })),
    });
    try {
      const noAuth = await app.handler(
        makeEmbeddingsRequest(
          { model: "Qwen/Qwen3-Embedding-4B", input: "hello" },
          {},
        ),
      );
      await assertErrorEnvelope(noAuth, 401, {
        type: "invalid_request_error",
        param: null,
        code: "missing_api_key",
        message: EXPECTED_MISSING_KEY_MSG,
      });

      const badAuth = await app.handler(
        makeEmbeddingsRequest(
          { model: "Qwen/Qwen3-Embedding-4B", input: "hello" },
          { authorization: "Basic abc" },
        ),
      );
      await assertErrorEnvelope(badAuth, 401, {
        type: "invalid_request_error",
        param: null,
        code: "invalid_api_key",
        message: EXPECTED_INVALID_KEY_MSG,
      });

      const badJson = await app.handler(makeEmbeddingsRequest("{bad"));
      await assertErrorEnvelope(badJson, 400, {
        type: "invalid_request_error",
        param: null,
        code: "json_syntax_error",
        message: "Invalid JSON payload",
      });

      const emptyArr = await app.handler(
        makeEmbeddingsRequest({ model: "Qwen/Qwen3-Embedding-4B", input: [] }),
      );
      await assertErrorEnvelope(emptyArr, 400, {
        type: "invalid_request_error",
        param: "input",
        code: "empty_array",
        message: EXPECTED_EMPTY_INPUT_MSG,
      });

      const badModel = await app.handler(
        makeEmbeddingsRequest({ model: "text-embedding-3", input: "hello" }),
      );
      await assertErrorEnvelope(badModel, 404, {
        type: "not_found",
        param: null,
        code: null,
        message: "Model not found",
      });

      assert.strictEqual(app.captured.length, 0);
    } finally {
      await app.dispose();
    }
  });

  it("proxies POST /v1/embeddings to aimock with default/custom/caller dimensions and maps transport errors to 502", async () => {
    const aimockPayload = {
      object: "list",
      model: "Qwen/Qwen3-Embedding-4B",
      data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }],
      usage: { prompt_tokens: 3, total_tokens: 3 },
    };

    const defaultApp = makeWebApp({
      respond: () =>
        Effect.succeed(HttpServerResponse.jsonUnsafe(aimockPayload)),
    });
    try {
      const res = await defaultApp.handler(
        makeEmbeddingsRequest({
          model: "Qwen/Qwen3-Embedding-4B",
          input: "Psalm 23",
          encoding_format: "float",
        }),
      );
      assert.strictEqual(res.status, 200);
      assert.deepStrictEqual(await res.json(), aimockPayload);
      const req = defaultApp.captured[0];
      assert.strictEqual(req?.method, "POST");
      assert.strictEqual(req?.url, "http://localhost:4010/v1/embeddings");
      assert.strictEqual(req?.authorization, "Bearer tuke-local-twin");
      assert.strictEqual(req?.contentType, "application/json");
      assert.deepStrictEqual(JSON.parse(req?.body ?? "{}"), {
        model: "Qwen/Qwen3-Embedding-4B",
        input: "Psalm 23",
        encoding_format: "float",
        dimensions: 2560,
      });
    } finally {
      await defaultApp.dispose();
    }

    const customApp = makeWebApp({
      env: {
        AIMOCK_BASE_URL: "http://aimock.local:4010/",
        TWIN_EMBEDDINGS_BACKEND: "aimock",
        TWIN_AIMOCK_EMBED_DIMS: "1024",
      },
      respond: () =>
        Effect.succeed(HttpServerResponse.jsonUnsafe(aimockPayload)),
    });
    try {
      const firstCustomRes = await customApp.handler(
        makeEmbeddingsRequest({
          model: "Qwen/Qwen3-Embedding-4B",
          input: ["a", "b"],
        }),
      );
      const secondCustomRes = await customApp.handler(
        makeEmbeddingsRequest({
          model: "Qwen/Qwen3-Embedding-4B",
          input: "c",
          dimensions: 512,
        }),
      );
      assert.strictEqual(firstCustomRes.status, 200);
      assert.strictEqual(secondCustomRes.status, 200);
      assert.strictEqual(
        customApp.captured[0]?.url,
        "http://aimock.local:4010/v1/embeddings",
      );
      assert.strictEqual(
        (
          JSON.parse(customApp.captured[0]?.body ?? "{}") as {
            dimensions: number;
          }
        ).dimensions,
        1024,
      );
      assert.strictEqual(
        (
          JSON.parse(customApp.captured[1]?.body ?? "{}") as {
            dimensions: number;
          }
        ).dimensions,
        512,
      );
    } finally {
      await customApp.dispose();
    }

    const downApp = makeWebApp({
      respond: (req) => Effect.fail(makeTransportError(req)),
    });
    try {
      const res = await downApp.handler(
        makeEmbeddingsRequest({
          model: "Qwen/Qwen3-Embedding-4B",
          input: "hello",
        }),
      );
      await assertErrorEnvelope(res, 502, {
        type: "server_error",
        param: null,
        code: "upstream_error",
        message: "Upstream aimock embeddings request failed.",
      });
    } finally {
      await downApp.dispose();
    }
  });

  it("translates POST /v1/embeddings to Ollama /api/embed with model resolution, usage mapping, and dimension truncation", async () => {
    const plainApp = makeWebApp({
      env: {
        TWIN_EMBEDDINGS_BACKEND: "ollama",
      },
      respond: () =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe({
            embeddings: [
              [0.1, 0.2, 0.3],
              [0.4, 0.5, 0.6],
            ],
            prompt_eval_count: 14,
          }),
        ),
    });
    try {
      const res = await plainApp.handler(
        makeEmbeddingsRequest({
          model: "Qwen/Qwen3-Embedding-4B",
          input: ["first", "second"],
          dimensions: 2,
          encoding_format: "float",
        }),
      );
      assert.strictEqual(res.status, 200);
      assert.deepStrictEqual(await res.json(), {
        object: "list",
        model: "Qwen/Qwen3-Embedding-4B",
        data: [
          { object: "embedding", index: 0, embedding: [0.1, 0.2] },
          { object: "embedding", index: 1, embedding: [0.4, 0.5] },
        ],
        usage: { prompt_tokens: 14, total_tokens: 14 },
      });
      const req = plainApp.captured[0];
      assert.strictEqual(req?.method, "POST");
      assert.strictEqual(req?.url, "http://localhost:11434/api/embed");
      assert.strictEqual(req?.authorization, undefined);
      assert.strictEqual(req?.contentType, "application/json");
      assert.deepStrictEqual(JSON.parse(req?.body ?? "{}"), {
        model: "qwen3-embedding:4b-q8_0",
        input: ["first", "second"],
        truncate: true,
        options: { num_ctx: 1024 },
        keep_alive: "30m",
      });
      const embedSpan = plainApp.spans.find(
        (span) => span.name === "TogetherTwin.embeddings",
      );
      assert.isDefined(embedSpan);
      assert.strictEqual(
        embedSpan?.attributes.get("llm.provider"),
        "together-twin",
      );
      assert.strictEqual(
        embedSpan?.attributes.get("gen_ai.request.model"),
        "Qwen/Qwen3-Embedding-4B",
      );
      assert.strictEqual(
        embedSpan?.attributes.get("tuke.embeddings.backend"),
        "ollama",
      );
      assert.strictEqual(
        embedSpan?.attributes.get("tuke.embeddings.batch_size"),
        2,
      );
    } finally {
      await plainApp.dispose();
    }

    const mappedApp = makeWebApp({
      env: {
        TWIN_EMBEDDINGS_BACKEND: "ollama",
        OLLAMA_BASE_URL: "http://ollama.local:11434///",
        TWIN_OLLAMA_EMBED_MODEL: JSON.stringify({
          "Qwen/Qwen3-Embedding-4B": "  custom-embed:latest  ",
          "BAAI/bge-large": "   ",
        }),
      },
      respond: () =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe({
            embeddings: [[1.0, 2.0]],
          }),
        ),
    });
    try {
      const okRes = await mappedApp.handler(
        makeEmbeddingsRequest({
          model: "Qwen/Qwen3-Embedding-4B",
          input: "single",
          dimensions: 2,
        }),
      );
      assert.strictEqual(okRes.status, 200);
      assert.deepStrictEqual(await okRes.json(), {
        object: "list",
        model: "Qwen/Qwen3-Embedding-4B",
        data: [{ object: "embedding", index: 0, embedding: [1.0, 2.0] }],
        usage: { prompt_tokens: 0, total_tokens: 0 },
      });
      assert.strictEqual(
        mappedApp.captured[0]?.url,
        "http://ollama.local:11434/api/embed",
      );
      assert.strictEqual(
        (JSON.parse(mappedApp.captured[0]?.body ?? "{}") as { model: string })
          .model,
        "custom-embed:latest",
      );

      const unmappedRes = await mappedApp.handler(
        makeEmbeddingsRequest({
          model: "other/model",
          input: "single",
        }),
      );
      await assertErrorEnvelope(unmappedRes, 404, {
        type: "not_found",
        param: null,
        code: null,
        message: "Model not found",
      });

      const blankMappedRes = await mappedApp.handler(
        makeEmbeddingsRequest({
          model: "BAAI/bge-large",
          input: "single",
        }),
      );
      await assertErrorEnvelope(blankMappedRes, 404, {
        type: "not_found",
        param: null,
        code: null,
        message: "Model not found",
      });
    } finally {
      await mappedApp.dispose();
    }
  });

  it("handles Ollama backend errors: base64, over-dim, bad model config, non-2xx, body failure, malformed payload, and transport failure", async () => {
    const base64AndOverDimApp = makeWebApp({
      env: { TWIN_EMBEDDINGS_BACKEND: "ollama" },
      respond: () =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe({ embeddings: [[0.1, 0.2]] }),
        ),
    });
    try {
      const base64Res = await base64AndOverDimApp.handler(
        makeEmbeddingsRequest({
          model: "Qwen/Qwen3-Embedding-4B",
          input: "hi",
          encoding_format: "base64",
        }),
      );
      await assertErrorEnvelope(base64Res, 400, {
        type: "invalid_request_error",
        param: "encoding_format",
        code: "invalid_value",
        messageIncludes: "base64",
      });
      assert.strictEqual(base64AndOverDimApp.captured.length, 0);

      const overDimRes = await base64AndOverDimApp.handler(
        makeEmbeddingsRequest({
          model: "Qwen/Qwen3-Embedding-4B",
          input: "hi",
          dimensions: 3,
        }),
      );
      await assertErrorEnvelope(overDimRes, 400, {
        type: "invalid_request_error",
        param: "dimensions",
        code: "invalid_value",
        messageIncludes: "exceed embedding length",
      });
    } finally {
      await base64AndOverDimApp.dispose();
    }

    for (const badModelConfig of ["   ", "{bad-json"]) {
      const badConfigApp = makeWebApp({
        env: {
          TWIN_EMBEDDINGS_BACKEND: "ollama",
          TWIN_OLLAMA_EMBED_MODEL: badModelConfig,
        },
        respond: () =>
          Effect.succeed(HttpServerResponse.empty({ status: 200 })),
      });
      try {
        const res = await badConfigApp.handler(
          makeEmbeddingsRequest({
            model: "Qwen/Qwen3-Embedding-4B",
            input: "hi",
          }),
        );
        await assertErrorEnvelope(res, 502, {
          type: "server_error",
          param: null,
          code: "upstream_error",
        });
        assert.strictEqual(badConfigApp.captured.length, 0);
      } finally {
        await badConfigApp.dispose();
      }
    }

    for (const status of [199, 300, 500]) {
      const statusApp = makeWebApp({
        env: { TWIN_EMBEDDINGS_BACKEND: "ollama" },
        respond: () =>
          Effect.succeed(HttpServerResponse.text("boom", { status })),
      });
      try {
        const res = await statusApp.handler(
          makeEmbeddingsRequest({
            model: "Qwen/Qwen3-Embedding-4B",
            input: "hi",
          }),
        );
        await assertErrorEnvelope(res, 502, {
          type: "server_error",
          param: null,
          code: "upstream_error",
          messageIncludes: String(status),
        });
      } finally {
        await statusApp.dispose();
      }
    }

    const boundaryOkApp = makeWebApp({
      env: { TWIN_EMBEDDINGS_BACKEND: "ollama" },
      respond: () =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            { embeddings: [[0.5]] },
            { status: 299 },
          ),
        ),
    });
    try {
      const ok299 = await boundaryOkApp.handler(
        makeEmbeddingsRequest({
          model: "Qwen/Qwen3-Embedding-4B",
          input: "hi",
        }),
      );
      assert.strictEqual(ok299.status, 200);
      assert.deepStrictEqual(await ok299.json(), {
        object: "list",
        model: "Qwen/Qwen3-Embedding-4B",
        data: [{ object: "embedding", index: 0, embedding: [0.5] }],
        usage: { prompt_tokens: 0, total_tokens: 0 },
      });
    } finally {
      await boundaryOkApp.dispose();
    }

    const badStreamApp = makeWebApp({
      env: { TWIN_EMBEDDINGS_BACKEND: "ollama" },
      respond: () =>
        Effect.succeed(
          HttpServerResponse.stream(Stream.fail(new Error("stream broke")), {
            status: 200,
            contentType: "application/json",
          }),
        ),
    });
    try {
      const res = await badStreamApp.handler(
        makeEmbeddingsRequest({
          model: "Qwen/Qwen3-Embedding-4B",
          input: "hi",
        }),
      );
      await assertErrorEnvelope(res, 502, {
        type: "server_error",
        param: null,
        code: "upstream_error",
        messageIncludes: "Failed to read upstream Ollama",
      });
    } finally {
      await badStreamApp.dispose();
    }

    const malformedPayloads = [
      "{not-json",
      "{}",
      JSON.stringify({ embeddings: "wrong" }),
      JSON.stringify({ embeddings: ["x"] }),
      JSON.stringify({ embeddings: [[0.1]], prompt_eval_count: "bad" }),
      JSON.stringify({ embeddings: [[0.1], [0.2]] }),
      JSON.stringify({ embeddings: [[]] }),
      '{"embeddings":[[0.1,1e309]]}',
    ];
    for (const raw of malformedPayloads) {
      const badPayloadApp = makeWebApp({
        env: { TWIN_EMBEDDINGS_BACKEND: "ollama" },
        respond: () =>
          Effect.succeed(
            HttpServerResponse.text(raw, {
              status: 200,
              contentType: "application/json",
            }),
          ),
      });
      try {
        const res = await badPayloadApp.handler(
          makeEmbeddingsRequest({
            model: "Qwen/Qwen3-Embedding-4B",
            input: "hi",
          }),
        );
        await assertErrorEnvelope(res, 502, {
          type: "server_error",
          param: null,
          code: "upstream_error",
        });
      } finally {
        await badPayloadApp.dispose();
      }
    }

    const downApp = makeWebApp({
      env: { TWIN_EMBEDDINGS_BACKEND: "ollama" },
      respond: (req) => Effect.fail(makeTransportError(req)),
    });
    try {
      const res = await downApp.handler(
        makeEmbeddingsRequest({
          model: "Qwen/Qwen3-Embedding-4B",
          input: "hi",
        }),
      );
      await assertErrorEnvelope(res, 503, {
        type: "server_error",
        param: null,
        code: "upstream_unavailable",
        messageIncludes: "Ollama",
      });
    } finally {
      await downApp.dispose();
    }
  });

  it("checks both aimock /ready and Ollama /api/tags in /.well-known/ready when TWIN_EMBEDDINGS_BACKEND=ollama", async () => {
    const okApp = makeWebApp({
      env: {
        TWIN_EMBEDDINGS_BACKEND: "ollama",
        OLLAMA_BASE_URL: "http://ollama.internal:11434/",
      },
      respond: (req) =>
        Effect.succeed(
          HttpServerResponse.empty({
            status: req.url.endsWith("/api/tags") ? 299 : 200,
          }),
        ),
    });
    try {
      const res = await okApp.handler(
        new Request("http://twin.local/.well-known/ready"),
      );
      assert.strictEqual(res.status, 200);
      assert.deepStrictEqual(
        okApp.captured.map((entry) => entry.url),
        [
          "http://localhost:4010/ready",
          "http://ollama.internal:11434/api/tags",
        ],
      );
    } finally {
      await okApp.dispose();
    }

    for (const status of [199, 300, 503]) {
      const ollamaBadStatus = makeWebApp({
        env: { TWIN_EMBEDDINGS_BACKEND: "ollama" },
        respond: (req) =>
          Effect.succeed(
            HttpServerResponse.empty({
              status: req.url.endsWith("/api/tags") ? status : 200,
            }),
          ),
      });
      try {
        const res = await ollamaBadStatus.handler(
          new Request("http://twin.local/.well-known/ready"),
        );
        await assertErrorEnvelope(res, 503, {
          type: "server_error",
          param: null,
          code: "upstream_unavailable",
          messageIncludes: `Ollama is not ready (HTTP ${status})`,
        });
      } finally {
        await ollamaBadStatus.dispose();
      }
    }

    const ollamaDown = makeWebApp({
      env: { TWIN_EMBEDDINGS_BACKEND: "ollama" },
      respond: (req) =>
        req.url.endsWith("/api/tags")
          ? Effect.fail(makeTransportError(req))
          : Effect.succeed(HttpServerResponse.empty({ status: 200 })),
    });
    try {
      const res = await ollamaDown.handler(
        new Request("http://twin.local/.well-known/ready"),
      );
      await assertErrorEnvelope(res, 503, {
        type: "server_error",
        param: null,
        code: "upstream_unavailable",
        messageIncludes: "Upstream Ollama readiness probe failed.",
      });
    } finally {
      await ollamaDown.dispose();
    }

    const aimockDown = makeWebApp({
      env: { TWIN_EMBEDDINGS_BACKEND: "ollama" },
      respond: (req) =>
        req.url.endsWith("/ready")
          ? Effect.fail(makeTransportError(req))
          : Effect.succeed(HttpServerResponse.empty({ status: 200 })),
    });
    try {
      const res = await aimockDown.handler(
        new Request("http://twin.local/.well-known/ready"),
      );
      await assertErrorEnvelope(res, 503, {
        type: "server_error",
        param: null,
        code: "upstream_unavailable",
        messageIncludes: "Upstream aimock readiness probe failed.",
      });
      assert.strictEqual(aimockDown.captured.length, 1);
    } finally {
      await aimockDown.dispose();
    }
  });
});
