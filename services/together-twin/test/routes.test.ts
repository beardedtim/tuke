import { assert, describe, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Stream } from "effect";
import {
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpRouter,
  HttpServerResponse,
} from "effect/http";
import {
  validateBearerAuth,
  validateChatCompletionPayload,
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

function makeChatRequest(
  body: string | Record<string, unknown>,
  headers: Record<string, string> = {
    authorization: "Bearer tuke-local-twin",
  },
): Request {
  return new Request("http://twin.local/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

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
  const webApp = HttpRouter.toWebHandler(appLayer);
  return { ...webApp, captured };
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

        for (const missingModel of [
          { messages: [{ role: "user", content: "hi" }] },
          { model: "", messages: [{ role: "user", content: "hi" }] },
          { model: 123, messages: [{ role: "user", content: "hi" }] },
        ]) {
          const err = yield* validateChatCompletionPayload(
            JSON.stringify(missingModel),
          ).pipe(Effect.flip);
          assert.strictEqual(err.status, 400);
          assert.strictEqual(err.param, "model");
          assert.strictEqual(err.code, "invalid_request");
        }

        for (const badMessages of [
          { model: "zai-org/GLM-5.3-Flash" },
          { model: "zai-org/GLM-5.3-Flash", messages: "hello" },
          { model: "zai-org/GLM-5.3-Flash", messages: ["raw"] },
        ]) {
          const err = yield* validateChatCompletionPayload(
            JSON.stringify(badMessages),
          ).pipe(Effect.flip);
          assert.strictEqual(err.status, 400);
          assert.strictEqual(err.param, "messages");
          assert.strictEqual(err.code, "invalid_request");
        }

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

        for (const badEffort of ["ultra", "", 42, null]) {
          const err = yield* validateChatCompletionPayload(
            JSON.stringify({
              model: "zai-org/GLM-5.3-Flash",
              messages: [{ role: "user", content: "hi" }],
              reasoning_effort: badEffort,
            }),
          ).pipe(Effect.flip);
          assert.strictEqual(err.status, 400);
          assert.strictEqual(err.param, "reasoning_effort");
          assert.strictEqual(err.code, "invalid_value");
        }

        for (const invalidModel of [
          "gpt-4o",
          "zai-org/",
          "/GLM-5.3",
          "a/b/c",
          "zai org/GLM-5.3",
        ]) {
          const err = yield* validateChatCompletionPayload(
            JSON.stringify({
              model: invalidModel,
              messages: [{ role: "user", content: "hi" }],
            }),
          ).pipe(Effect.flip);
          assert.strictEqual(err.status, 404);
          assert.strictEqual(err.errorType, "not_found");
          assert.strictEqual(err.param, null);
          assert.strictEqual(err.code, null);
          assert.strictEqual(err.message, "Model not found");
        }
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
});
