import { assert, describe, it } from "@effect/vitest";
import type { SessionDetail } from "@tuke/api-contract";
import { ConfigProvider, Effect, Layer, Stream, Tracer } from "effect";
import {
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpServerResponse,
} from "effect/http";
import { getPublicDomainMemorySeed } from "../src/corpus/seed-public-domain.ts";
import { CorpusService } from "../src/corpus/service.ts";
import { PromptRegistry } from "../src/prompts/registry.ts";
import {
  AssistantEngineFromClient,
  AssistantEngineLive,
} from "../src/routes.ts";
import {
  AssistantEngine,
  type AssistantTurnStep,
} from "../src/sessions/assistant.ts";
import {
  layerTogether,
  MAX_TOOL_ROUNDS,
  type TogetherReasoningEffort,
} from "../src/sessions/together-assistant.ts";

interface CapturedCall {
  readonly url: string;
  readonly authorization: string | undefined;
  readonly body: Record<string, unknown>;
}

function makeSseResponse(
  lines: ReadonlyArray<string>,
): HttpServerResponse.HttpServerResponse {
  const encoder = new TextEncoder();
  return HttpServerResponse.stream(
    Stream.fromIterable(lines.map((line) => encoder.encode(line))),
    { status: 200, contentType: "text/event-stream" },
  );
}

function makeSession(overrides?: Partial<SessionDetail>): SessionDetail {
  return {
    id: "ses-test",
    title: "New study session",
    lastUsedAt: "2026-12-21T00:00:00.000Z",
    messages: [
      {
        id: "msg-1",
        role: "user",
        content: "Draft a study note on Psalm 23",
        createdAt: "2026-12-21T00:00:00.000Z",
        openedItemIds: [],
      },
    ],
    workspaceItems: [],
    activeWorkspaceItemId: null,
    ...overrides,
  };
}

function makeRecordingClient(
  respond: (
    call: CapturedCall,
    index: number,
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    HttpClientError.HttpClientError
  >,
) {
  const calls: CapturedCall[] = [];
  const fakeClient = HttpClient.make((request) => {
    const raw =
      request.body._tag === "Uint8Array"
        ? new TextDecoder().decode(request.body.body)
        : "{}";
    const call: CapturedCall = {
      url: request.url,
      authorization: request.headers.authorization,
      body: JSON.parse(raw) as Record<string, unknown>,
    };
    const index = calls.length;
    calls.push(call);
    return respond(call, index, request).pipe(
      Effect.map((res) =>
        HttpServerResponse.toClientResponse(res, { request }),
      ),
    );
  });
  return { fakeClient, calls };
}

function runWithFakeClient(options: {
  readonly baseUrl?: string;
  readonly reasoningEffort?: TogetherReasoningEffort;
  readonly promptRegistryLayer?: Layer.Layer<PromptRegistry>;
  readonly corpusLayer?: Layer.Layer<CorpusService>;
  readonly respond: (
    call: CapturedCall,
    index: number,
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    HttpClientError.HttpClientError
  >;
}) {
  const { fakeClient, calls } = makeRecordingClient(options.respond);
  const promptLayer =
    options.promptRegistryLayer ??
    PromptRegistry.layerFromDefaultDir().pipe(Layer.orDie);

  const deps = options.corpusLayer
    ? Layer.mergeAll(
        Layer.succeed(HttpClient.HttpClient, fakeClient),
        promptLayer,
        options.corpusLayer,
      )
    : Layer.mergeAll(
        Layer.succeed(HttpClient.HttpClient, fakeClient),
        promptLayer,
      );

  const layer = layerTogether({
    baseUrl: options.baseUrl ?? "http://twin.local:3002/v1///",
    apiKey: "tuke-local-twin",
    model: "zai-org/GLM-5.3-Flash",
    ...(options.reasoningEffort
      ? { reasoningEffort: options.reasoningEffort }
      : {}),
  }).pipe(Layer.provide(deps));

  return { layer, calls };
}

function collectSteps(
  session: SessionDetail,
  prompt: string,
  nextNoteId = "note-new-1",
  nextCorpusItemId?: string,
): Effect.Effect<
  ReadonlyArray<AssistantTurnStep>,
  { readonly _tag: string; readonly message: string },
  AssistantEngine
> {
  return Effect.gen(function* () {
    const engine = yield* AssistantEngine;
    return yield* Stream.runCollect(
      engine.respond({
        session,
        prompt,
        nextNoteId,
        ...(nextCorpusItemId !== undefined ? { nextCorpusItemId } : {}),
      }),
    );
  });
}

function buildEnvLayer(
  fakeClient: HttpClient.HttpClient,
  env: Record<string, string>,
  corpusLayer?: Layer.Layer<CorpusService>,
) {
  const base = AssistantEngineFromClient.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HttpClient.HttpClient, fakeClient),
        PromptRegistry.layerFromDefaultDir().pipe(Layer.orDie),
      ),
    ),
  );
  const withCorpus = corpusLayer ? base.pipe(Layer.provide(corpusLayer)) : base;
  return withCorpus.pipe(
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
  );
}

function runSeededHarness(
  respond: (
    call: CapturedCall,
    index: number,
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    HttpClientError.HttpClientError
  >,
) {
  return runWithFakeClient({
    corpusLayer: CorpusService.layerMemory(getPublicDomainMemorySeed()),
    respond,
  });
}

function makeSingleToolCall(
  id: string,
  name: string,
  args: Record<string, unknown>,
) {
  return toolCallSse([{ index: 0, id, name, arguments: JSON.stringify(args) }]);
}

function toolCallSse(
  calls: ReadonlyArray<{
    readonly index?: number;
    readonly id?: string;
    readonly name: string;
    readonly arguments: string;
  }>,
): HttpServerResponse.HttpServerResponse {
  return makeSseResponse([
    `data: ${JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: calls.map((call) => ({
              ...(call.index !== undefined ? { index: call.index } : {}),
              ...(call.id !== undefined ? { id: call.id } : {}),
              type: "function",
              function: { name: call.name, arguments: call.arguments },
            })),
          },
        },
      ],
    })}\n\n`,
    "data: [DONE]\n\n",
  ]);
}

function textSse(text: string): HttpServerResponse.HttpServerResponse {
  return makeSseResponse([
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`,
    "data: [DONE]\n\n",
  ]);
}

function getToolMessages(call: CapturedCall | undefined): ReadonlyArray<{
  readonly role: "tool";
  readonly tool_call_id: string;
  readonly parsed: Record<string, unknown>;
}> {
  const messages = (call?.body.messages ?? []) as ReadonlyArray<
    Record<string, unknown>
  >;
  return messages
    .filter((m) => m.role === "tool")
    .map((m) => ({
      role: "tool" as const,
      tool_call_id: String(m.tool_call_id),
      parsed: JSON.parse(String(m.content)) as Record<string, unknown>,
    }));
}

describe("layerTogether AssistantEngine", () => {
  it.effect(
    "handles Together GLM-5.3-Flash SSE chunks (reasoning_content, nullable tool_call fields, empty choices) and replays reasoning_content in Turn 2",
    () =>
      Effect.gen(function* () {
        const noteArgs = JSON.stringify({
          title: "Study Note: Psalm 23",
          contentHtml: "<h2>Psalm 23</h2><p>Practice &amp; Prayer</p>",
        });
        const splitAt = Math.floor(noteArgs.length / 2);

        const { layer, calls } = runWithFakeClient({
          respond: (_call, index) => {
            if (index === 0) {
              return Effect.succeed(
                makeSseResponse([
                  ": keepalive\n",
                  "data: \n",
                  `data: ${JSON.stringify({ choices: [{ delta: { content: "", reasoning_content: "", tool_calls: null }, finish_reason: null }] })}\n\n`,
                  `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "Drafting Psalm 23 " } }] })}\n\n`,
                  `data: ${JSON.stringify({ choices: [{ delta: { reasoning: "via upsert_study_note." } }] })}\n\n`,
                  `data: ${JSON.stringify({ choices: [{ delta: { content: "Let's look closely " } }] })}\n\n`,
                  `data: ${JSON.stringify({ choices: [{ delta: { content: "at Psalm 23. " } }] })}\n\n`,
                  `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_psalm23", type: "function", function: { name: "upsert_study_note", arguments: "" } }] } }] })}\n\n`,
                  `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: null, id: null, type: null, function: { name: null, arguments: noteArgs.slice(0, splitAt) } }] } }] })}\n\n`,
                  `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: null, function: { name: null, arguments: noteArgs.slice(splitAt) } }] } }] })}\n\n`,
                  `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`,
                  `data: ${JSON.stringify({ choices: [] })}\n\n`,
                  "data: [DONE]\n\n",
                  "data: {should-not-be-read-after-done}\n\n",
                ]),
              );
            }
            return Effect.succeed(
              makeSseResponse([
                `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "Confirming save." } }] })}\n\n`,
                `data: ${JSON.stringify({ choices: [{ delta: { content: "Opened your Psalm 23 note." } }] })}\n\n`,
                "data: [DONE]\n\n",
              ]),
            );
          },
        });

        const steps = yield* collectSteps(
          makeSession(),
          "Draft a study note on Psalm 23",
          "note-42",
        ).pipe(Effect.provide(layer));

        assert.deepStrictEqual(steps, [
          { _tag: "Status", label: "Thinking..." },
          { _tag: "Delta", delta: "Let's look closely " },
          { _tag: "Delta", delta: "at Psalm 23. " },
          { _tag: "Status", label: "Opening study note in workspace..." },
          {
            _tag: "OpenNote",
            noteId: "note-42",
            title: "Study Note: Psalm 23",
            contentHtml: "<h2>Psalm 23</h2><p>Practice &amp; Prayer</p>",
          },
          { _tag: "Delta", delta: "Opened your Psalm 23 note." },
        ]);

        assert.strictEqual(calls.length, 2);
        const turn1 = calls[0];
        assert.strictEqual(
          turn1?.url,
          "http://twin.local:3002/v1/chat/completions",
        );
        assert.strictEqual(turn1?.authorization, "Bearer tuke-local-twin");
        assert.strictEqual(turn1?.body.model, "zai-org/GLM-5.3-Flash");
        assert.strictEqual(turn1?.body.stream, true);
        assert.strictEqual(turn1?.body.reasoning_effort, "low");

        const turn1Messages = turn1?.body.messages as ReadonlyArray<{
          role: string;
          content: string;
        }>;
        assert.strictEqual(turn1Messages.length, 2);
        assert.strictEqual(turn1Messages[0]?.role, "system");
        assert.include(turn1Messages[0]?.content ?? "", "Study Note: ");
        assert.strictEqual(turn1Messages[1]?.role, "user");
        assert.strictEqual(
          turn1Messages[1]?.content,
          "Draft a study note on Psalm 23",
        );

        const turn2Messages = calls[1]?.body.messages as ReadonlyArray<
          Record<string, unknown>
        >;
        assert.strictEqual(calls[1]?.body.reasoning_effort, "low");
        assert.strictEqual(turn2Messages.length, 4);
        assert.strictEqual(turn2Messages[2]?.role, "assistant");
        assert.strictEqual(
          turn2Messages[2]?.content,
          "Let's look closely at Psalm 23. ",
        );
        assert.strictEqual(
          turn2Messages[2]?.reasoning_content,
          "Drafting Psalm 23 via upsert_study_note.",
        );
        assert.strictEqual(turn2Messages[3]?.role, "tool");
        assert.strictEqual(turn2Messages[3]?.tool_call_id, "call_psalm23");
        const turn2ToolCalls = turn2Messages[2]?.tool_calls as ReadonlyArray<{
          type: string;
        }>;
        assert.strictEqual(turn2ToolCalls[0]?.type, "function");
        assert.deepStrictEqual(JSON.parse(String(turn2Messages[3]?.content)), {
          status: "saved",
          noteId: "note-42",
          title: "Study Note: Psalm 23",
        });
      }),
  );

  it.effect(
    "omits reasoning_content when Turn 1 emitted none, supports custom reasoningEffort, and emits UpdateNote vs OpenNote properly",
    () =>
      Effect.gen(function* () {
        const existingNote = {
          kind: "note" as const,
          id: "note-existing",
          title: "Old Note",
          contentHtml: "<p>Old</p>",
          updatedAt: "2026-12-21T00:00:00.000Z",
        };
        const argsJson = JSON.stringify({
          title: "Updated Note",
          contentHtml: "<p>New</p>",
        });

        const makeToolHarness = () =>
          runWithFakeClient({
            reasoningEffort: "medium",
            respond: (_call, index) =>
              Effect.succeed(
                index === 0
                  ? makeSseResponse([
                      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ function: null }] } }] })}\n\n`,
                      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ function: { name: "upsert_study_note", arguments: argsJson } }] } }] })}\n\n`,
                      "data: [DONE]\n\n",
                    ])
                  : makeSseResponse([
                      `data: ${JSON.stringify({ choices: [{ delta: { content: "Saved." } }] })}\n\n`,
                      "data: [DONE]\n\n",
                    ]),
              ),
          });

        const activeHarness = makeToolHarness();
        const activeSteps = yield* collectSteps(
          makeSession({
            messages: [],
            workspaceItems: [existingNote],
            activeWorkspaceItemId: "note-existing",
          }),
          "Refine my note",
        ).pipe(Effect.provide(activeHarness.layer));

        assert.deepStrictEqual(activeSteps, [
          { _tag: "Status", label: "Thinking..." },
          {
            _tag: "UpdateNote",
            noteId: "note-existing",
            title: "Updated Note",
            contentHtml: "<p>New</p>",
          },
          { _tag: "Delta", delta: "Saved." },
        ]);
        assert.strictEqual(
          activeHarness.calls[0]?.body.reasoning_effort,
          "medium",
        );
        const turn2Active = activeHarness.calls[1]?.body
          .messages as ReadonlyArray<Record<string, unknown>>;
        assert.strictEqual(turn2Active[2]?.content, null);
        assert.strictEqual(
          "reasoning_content" in (turn2Active[2] ?? {}),
          false,
        );
        assert.strictEqual(turn2Active[3]?.tool_call_id, "call_0_0");

        const inactiveHarness = makeToolHarness();
        const inactiveSteps = yield* collectSteps(
          makeSession({
            workspaceItems: [existingNote],
            activeWorkspaceItemId: null,
          }),
          "Draft a study note on Psalm 23",
        ).pipe(Effect.provide(inactiveHarness.layer));

        assert.deepStrictEqual(inactiveSteps, [
          { _tag: "Status", label: "Thinking..." },
          {
            _tag: "OpenNote",
            noteId: "note-existing",
            title: "Updated Note",
            contentHtml: "<p>New</p>",
          },
          { _tag: "Delta", delta: "Saved." },
        ]);
      }),
  );

  it.effect(
    "completes in 1 turn without firing a second HTTP request when no tool call is emitted",
    () =>
      Effect.gen(function* () {
        const { layer, calls } = runWithFakeClient({
          respond: () =>
            Effect.succeed(
              makeSseResponse([
                `data: ${JSON.stringify({ choices: [{ delta: { content: "Faithful growth " } }] })}\n\n`,
                `data: ${JSON.stringify({ choices: [{ delta: { content: "takes one step." } }] })}\n\n`,
                "data: [DONE]\n\n",
              ]),
            ),
        });

        const steps = yield* collectSteps(
          makeSession(),
          "Draft a study note on Psalm 23",
        ).pipe(Effect.provide(layer));

        assert.strictEqual(calls.length, 1);
        assert.deepStrictEqual(steps, [
          { _tag: "Status", label: "Thinking..." },
          { _tag: "Delta", delta: "Faithful growth " },
          { _tag: "Delta", delta: "takes one step." },
        ]);
      }),
  );

  it.effect(
    "maps non-2xx JSON envelopes, plain-text errors, empty errors, transport failures, malformed SSE, and bad tool args to AssistantStreamError",
    () =>
      Effect.gen(function* () {
        const notFound = runWithFakeClient({
          respond: () =>
            Effect.succeed(
              HttpServerResponse.jsonUnsafe(
                {
                  error: {
                    message: "Model not found",
                    type: "not_found",
                    param: null,
                  },
                },
                { status: 404 },
              ),
            ),
        });
        const err404 = yield* collectSteps(makeSession(), "hi").pipe(
          Effect.provide(notFound.layer),
          Effect.flip,
        );
        assert.strictEqual(err404._tag, "AssistantStreamError");
        assert.strictEqual(err404.message, "Model not found");

        const plain502 = runWithFakeClient({
          respond: () =>
            Effect.succeed(
              HttpServerResponse.text("Bad Gateway", { status: 502 }),
            ),
        });
        const err502 = yield* collectSteps(makeSession(), "hi").pipe(
          Effect.provide(plain502.layer),
          Effect.flip,
        );
        assert.strictEqual(err502._tag, "AssistantStreamError");
        assert.strictEqual(err502.message, "Bad Gateway");

        const empty503 = runWithFakeClient({
          respond: () =>
            Effect.succeed(HttpServerResponse.empty({ status: 503 })),
        });
        const err503 = yield* collectSteps(makeSession(), "hi").pipe(
          Effect.provide(empty503.layer),
          Effect.flip,
        );
        assert.strictEqual(err503._tag, "AssistantStreamError");
        assert.strictEqual(err503.message, "Together API returned HTTP 503.");

        const transportFail = runWithFakeClient({
          respond: (_call, _idx, request) =>
            Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({
                  request,
                  description: "ECONNREFUSED",
                }),
              }),
            ),
        });
        const errTransport = yield* collectSteps(makeSession(), "hi").pipe(
          Effect.provide(transportFail.layer),
          Effect.flip,
        );
        assert.strictEqual(errTransport._tag, "AssistantStreamError");
        assert.include(errTransport.message, "Together API request failed:");

        const malformedSse = runWithFakeClient({
          respond: () =>
            Effect.succeed(makeSseResponse(["data: {not-json}\n\n"])),
        });
        const errSse = yield* collectSteps(makeSession(), "hi").pipe(
          Effect.provide(malformedSse.layer),
          Effect.flip,
        );
        assert.strictEqual(errSse._tag, "AssistantStreamError");
        assert.strictEqual(
          errSse.message,
          "Malformed SSE chunk from Together API.",
        );

        const badToolArgs = runWithFakeClient({
          respond: (_call, index) =>
            Effect.succeed(
              index === 0
                ? toolCallSse([
                    {
                      index: 0,
                      id: "call_bad",
                      name: "upsert_study_note",
                      arguments: "{broken",
                    },
                  ])
                : index === 1
                  ? toolCallSse([
                      {
                        index: 0,
                        id: "call_fixed",
                        name: "upsert_study_note",
                        arguments: JSON.stringify({
                          title: "Recovered Note",
                          contentHtml: "<p>Fixed</p>",
                        }),
                      },
                    ])
                  : textSse("Saved after fixing arguments."),
            ),
        });
        const recoveredSteps = yield* collectSteps(
          makeSession(),
          "hi",
          "note-recovered",
        ).pipe(Effect.provide(badToolArgs.layer));
        assert.strictEqual(badToolArgs.calls.length, 3);
        const recoveredToolMsgs = getToolMessages(badToolArgs.calls[1]);
        assert.strictEqual(recoveredToolMsgs.length, 1);
        assert.strictEqual(recoveredToolMsgs[0]?.tool_call_id, "call_bad");
        assert.strictEqual(
          (recoveredToolMsgs[0]?.parsed.error as Record<string, unknown>)?.code,
          "invalid_value",
        );
        assert.include(
          String(
            (recoveredToolMsgs[0]?.parsed.error as Record<string, unknown>)
              ?.message,
          ),
          "upsert_study_note",
        );
        assert.isTrue(
          recoveredSteps.some(
            (s) =>
              s._tag === "OpenNote" &&
              s.noteId === "note-recovered" &&
              s.title === "Recovered Note",
          ),
        );
        assert.isTrue(
          recoveredSteps.some(
            (s) =>
              s._tag === "Delta" && s.delta === "Saved after fixing arguments.",
          ),
        );
      }),
  );

  it.live(
    "resolves ASSISTANT_PROVIDER, DEFAULT_ASSISTANT_PROVIDER, live Together defaults, twin URL precedence, and scripted fallbacks",
    () =>
      Effect.gen(function* () {
        const runEnv = (env: Record<string, string>) => {
          const { fakeClient, calls } = makeRecordingClient(() =>
            Effect.succeed(
              makeSseResponse([
                `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\n`,
                "data: [DONE]\n\n",
              ]),
            ),
          );
          const layer = buildEnvLayer(fakeClient, env);
          return { layer, calls };
        };

        // 1. Empty env (or placeholder keys only) -> scripted fallback, zero HTTP calls
        for (const env of [
          {},
          { TOGETHER_API_KEY: "tgp_v1_xxxreplacemexxx" },
          { TOGETHER_API_KEY: "tuke-local-twin" },
          {
            ASSISTANT_PROVIDER: "  SCRIPTED ",
            DEFAULT_ASSISTANT_PROVIDER: "together",
            TOGETHER_API_KEY: "real-key-ignored",
          },
        ] as ReadonlyArray<Record<string, string>>) {
          const h = runEnv(env);
          const steps = yield* collectSteps(
            makeSession(),
            "Draft a study note on Psalm 23",
          ).pipe(Effect.provide(h.layer));
          assert.strictEqual(h.calls.length, 0);
          assert.isTrue(steps.some((s) => s._tag === "OpenNote"));
        }

        // 2. Human dev default (`DEFAULT_ASSISTANT_PROVIDER=together` + `.env.dev` key) -> live Together.ai
        const liveDefault = runEnv({
          DEFAULT_ASSISTANT_PROVIDER: "together",
          TOGETHER_API_KEY: "  live-together-key  ",
          TOGETHER_MODEL: "  zai-org/GLM-5.3-Flash  ",
        });
        yield* collectSteps(makeSession(), "hi").pipe(
          Effect.provide(liveDefault.layer),
        );
        assert.strictEqual(liveDefault.calls.length, 1);
        assert.strictEqual(
          liveDefault.calls[0]?.url,
          "https://api.together.ai/v1/chat/completions",
        );
        assert.strictEqual(
          liveDefault.calls[0]?.authorization,
          "Bearer live-together-key",
        );
        assert.strictEqual(
          liveDefault.calls[0]?.body.model,
          "zai-org/GLM-5.3-Flash",
        );

        // 3. Auto-detect live Together when only real TOGETHER_API_KEY is present, plus custom TOGETHER_BASE_URL override
        const autoLive = runEnv({ TOGETHER_API_KEY: "auto-live-key" });
        yield* collectSteps(makeSession(), "hi").pipe(
          Effect.provide(autoLive.layer),
        );
        assert.strictEqual(
          autoLive.calls[0]?.url,
          "https://api.together.ai/v1/chat/completions",
        );
        assert.strictEqual(
          autoLive.calls[0]?.authorization,
          "Bearer auto-live-key",
        );

        const customLive = runEnv({
          ASSISTANT_PROVIDER: "TOGETHER",
          TOGETHER_BASE_URL: "https://proxy.together.example/v1/",
          TOGETHER_API_KEY: "proxy-key",
          TOGETHER_MODEL: "meta-llama/Llama-4-Scout",
        });
        yield* collectSteps(makeSession(), "hi").pipe(
          Effect.provide(customLive.layer),
        );
        assert.strictEqual(
          customLive.calls[0]?.url,
          "https://proxy.together.example/v1/chat/completions",
        );
        assert.strictEqual(
          customLive.calls[0]?.body.model,
          "meta-llama/Llama-4-Scout",
        );

        // 4. `ASSISTANT_PROVIDER=together` rejects missing/placeholder/twin keys cleanly
        for (const badKey of [
          "",
          "tgp_v1_xxxreplacemexxx",
          "tuke-local-twin",
        ]) {
          const bad = runEnv({
            ASSISTANT_PROVIDER: "together",
            TOGETHER_API_KEY: badKey,
          });
          const err = yield* collectSteps(makeSession(), "hi").pipe(
            Effect.provide(bad.layer),
            Effect.flip,
          );
          assert.strictEqual(err._tag, "AssistantStreamError");
          assert.include(err.message, "TOGETHER_API_KEY is missing");
          assert.strictEqual(bad.calls.length, 0);
        }

        // 5. `ASSISTANT_PROVIDER=twin` overrides `DEFAULT_ASSISTANT_PROVIDER=together`, ignores real key, and respects TOGETHER_TWIN_URL > TOGETHER_BASE_URL > default
        const twinDefaultUrl = runEnv({
          ASSISTANT_PROVIDER: "  TWIN ",
          DEFAULT_ASSISTANT_PROVIDER: "together",
          TOGETHER_API_KEY: "real-key-must-not-leak",
        });
        yield* collectSteps(makeSession(), "hi").pipe(
          Effect.provide(twinDefaultUrl.layer),
        );
        assert.strictEqual(
          twinDefaultUrl.calls[0]?.url,
          "http://localhost:3002/v1/chat/completions",
        );
        assert.strictEqual(
          twinDefaultUrl.calls[0]?.authorization,
          "Bearer tuke-local-twin",
        );

        const twinFromBase = runEnv({
          ASSISTANT_PROVIDER: "twin",
          TOGETHER_BASE_URL: "http://base-twin:3102/v1",
        });
        yield* collectSteps(makeSession(), "hi").pipe(
          Effect.provide(twinFromBase.layer),
        );
        assert.strictEqual(
          twinFromBase.calls[0]?.url,
          "http://base-twin:3102/v1/chat/completions",
        );

        const twinFromTwinUrl = runEnv({
          ASSISTANT_PROVIDER: "twin",
          TOGETHER_TWIN_URL: "http://compose-twin:3002/v1",
          TOGETHER_BASE_URL: "http://ignored-base:3102/v1",
        });
        yield* collectSteps(makeSession(), "hi").pipe(
          Effect.provide(twinFromTwinUrl.layer),
        );
        assert.strictEqual(
          twinFromTwinUrl.calls[0]?.url,
          "http://compose-twin:3002/v1/chat/completions",
        );

        // 6. Legacy `TOGETHER_BASE_URL` without `ASSISTANT_PROVIDER`
        const legacyBaseDefaultKey = runEnv({
          TOGETHER_BASE_URL: "http://legacy-twin:3002/v1",
        });
        yield* collectSteps(makeSession(), "hi").pipe(
          Effect.provide(legacyBaseDefaultKey.layer),
        );
        assert.strictEqual(
          legacyBaseDefaultKey.calls[0]?.authorization,
          "Bearer tuke-local-twin",
        );

        const legacyBaseCustomKey = runEnv({
          TOGETHER_BASE_URL: "http://legacy-twin:3002/v1",
          TOGETHER_API_KEY: "custom-legacy-key",
        });
        yield* collectSteps(makeSession(), "hi").pipe(
          Effect.provide(legacyBaseCustomKey.layer),
        );
        assert.strictEqual(
          legacyBaseCustomKey.calls[0]?.authorization,
          "Bearer custom-legacy-key",
        );

        // 7. Unsupported ASSISTANT_PROVIDER value
        const invalidProvider = runEnv({ ASSISTANT_PROVIDER: "openai" });
        const invalidErr = yield* collectSteps(makeSession(), "hi").pipe(
          Effect.provide(invalidProvider.layer),
          Effect.flip,
        );
        assert.strictEqual(invalidErr._tag, "AssistantStreamError");
        assert.include(
          invalidErr.message,
          'Unsupported ASSISTANT_PROVIDER "openai"',
        );

        // 8. AssistantEngineLive provides real FetchHttpClient
        const liveFetchLayer = AssistantEngineLive.pipe(
          Layer.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnv({
                env: { TOGETHER_BASE_URL: "http://127.0.0.1:1/v1" },
              }),
            ),
          ),
        );
        const liveErr = yield* collectSteps(makeSession(), "hi").pipe(
          Effect.provide(liveFetchLayer),
          Effect.flip,
        );
        assert.strictEqual(liveErr._tag, "AssistantStreamError");
      }),
  );

  it.effect(
    "composes default, active-note, and long-conversation prompts, omits empty tools, and maps prompt failures to AssistantStreamError",
    () =>
      Effect.gen(function* () {
        const simpleOkSse = () =>
          Effect.succeed(
            makeSseResponse([
              `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\n`,
              "data: [DONE]\n\n",
            ]),
          );

        const makeMessages = (count: number) =>
          Array.from({ length: count }, (_, idx) => ({
            id: `msg-${idx + 1}`,
            role: idx % 2 === 0 ? ("user" as const) : ("assistant" as const),
            content: `Turn ${idx + 1}`,
            createdAt: "2026-12-21T00:00:00.000Z",
            openedItemIds: [] as ReadonlyArray<string>,
          }));

        const getSystemPrompt = (call: CapturedCall | undefined): string => {
          const messages = call?.body.messages as
            | ReadonlyArray<{ content: string }>
            | undefined;
          return messages?.[0]?.content ?? "";
        };

        // (a) Default turn (empty workspace, 5 messages < 6): identity + workspace-notes + corpus-research + all 6 tools
        const defaultHarness = runWithFakeClient({ respond: simpleOkSse });
        yield* collectSteps(
          makeSession({ messages: makeMessages(5) }),
          "Turn 5",
        ).pipe(Effect.provide(defaultHarness.layer));

        const defaultSystem = getSystemPrompt(defaultHarness.calls[0]);
        assert.include(defaultSystem, "## Role & Mission");
        assert.include(defaultSystem, "## Workspace Study Notes");
        assert.include(defaultSystem, "## Theological Corpus Research");
        assert.notInclude(defaultSystem, "Active Workspace Note");
        assert.notInclude(defaultSystem, "Active Workspace Reading");
        assert.notInclude(defaultSystem, "Conversation Pacing");
        const defaultTools = defaultHarness.calls[0]?.body.tools as
          | ReadonlyArray<{ function: { name: string } }>
          | undefined;
        assert.deepStrictEqual(
          defaultTools?.map((tool) => tool.function.name),
          [
            "upsert_study_note",
            "search_passages",
            "read_scripture",
            "read_work_section",
            "find_authors",
            "open_corpus_item",
          ],
        );

        // (b) Active-note turn: includes Active Workspace Note with title & stripped HTML preview
        const activeNoteHarness = runWithFakeClient({ respond: simpleOkSse });
        yield* collectSteps(
          makeSession({
            workspaceItems: [
              {
                kind: "note",
                id: "note-rom8",
                title: "Study Note: Romans 8",
                contentHtml:
                  "<h2>Romans 8</h2><p>There is now   no condemnation.</p>",
                updatedAt: "2026-12-21T00:00:00.000Z",
              },
            ],
            activeWorkspaceItemId: "note-rom8",
          }),
          "Refine my Romans 8 note",
        ).pipe(Effect.provide(activeNoteHarness.layer));

        const activeNoteSystem = getSystemPrompt(activeNoteHarness.calls[0]);
        assert.include(activeNoteSystem, "## Active Workspace Note");
        assert.include(activeNoteSystem, '"Study Note: Romans 8"');
        assert.include(
          activeNoteSystem,
          "Romans 8 There is now no condemnation.",
        );

        // (b2) Active corpus item turn: includes Active Workspace Reading with title & subtitle
        const activeCorpusHarness = runWithFakeClient({ respond: simpleOkSse });
        yield* collectSteps(
          makeSession({
            workspaceItems: [
              {
                kind: "corpus",
                id: "corpus-aug",
                title: "Confessions I.1",
                subtitle: "Augustine of Hippo",
                target: {
                  kind: "work-unit",
                  source: "ccel",
                  workId: "augustine/confessions",
                  unitKey: "i.1",
                },
                updatedAt: "2026-12-21T00:00:00.000Z",
              },
            ],
            activeWorkspaceItemId: "corpus-aug",
          }),
          "Help me understand this opening prayer",
        ).pipe(Effect.provide(activeCorpusHarness.layer));

        const activeCorpusSystem = getSystemPrompt(
          activeCorpusHarness.calls[0],
        );
        assert.include(activeCorpusSystem, "## Active Workspace Reading");
        assert.include(activeCorpusSystem, '"Confessions I.1"');
        assert.include(activeCorpusSystem, "(Augustine of Hippo)");

        // (c) Long conversation (>= 6 messages): includes Conversation Pacing
        const longHarness = runWithFakeClient({ respond: simpleOkSse });
        yield* collectSteps(
          makeSession({ messages: makeMessages(6) }),
          "Turn 6",
        ).pipe(Effect.provide(longHarness.layer));

        const longSystem = getSystemPrompt(longHarness.calls[0]);
        assert.include(longSystem, "## Conversation Pacing");
        assert.include(longSystem, "stay concise and synthesize");

        // (d) Broken PromptRegistry fails cleanly with AssistantStreamError
        const brokenHarness = runWithFakeClient({
          promptRegistryLayer: PromptRegistry.layerMemory([]),
          respond: simpleOkSse,
        });
        const brokenErr = yield* collectSteps(makeSession(), "hi").pipe(
          Effect.provide(brokenHarness.layer),
          Effect.flip,
        );
        assert.strictEqual(brokenErr._tag, "AssistantStreamError");
        assert.include(brokenErr.message, "Failed to compose assistant prompt");
        assert.strictEqual(brokenHarness.calls.length, 0);

        // (e) Empty tools omits `tools` from request payload
        const noToolsHarness = runWithFakeClient({
          promptRegistryLayer: PromptRegistry.layerMemory([
            { id: "identity", body: "Minimal identity" },
            { id: "workspace-notes", body: "Notes without tools" },
            { id: "corpus-research", body: "Corpus guidance without tools" },
          ]),
          respond: simpleOkSse,
        });
        yield* collectSteps(makeSession(), "hi").pipe(
          Effect.provide(noToolsHarness.layer),
        );
        assert.strictEqual(
          "tools" in (noToolsHarness.calls[0]?.body ?? {}),
          false,
        );
      }),
  );

  it.effect(
    "executes a 3-round research chain (find_authors -> search_passages -> open_corpus_item -> cited answer)",
    () =>
      Effect.gen(function* () {
        const harness = runSeededHarness((_call, index) => {
          if (index === 0) {
            return Effect.succeed(
              makeSingleToolCall("call_authors", "find_authors", {
                name: "Augustine",
              }),
            );
          }
          if (index === 1) {
            return Effect.succeed(
              toolCallSse([
                {
                  index: 0,
                  id: "call_search",
                  name: "search_passages",
                  arguments: JSON.stringify({
                    query: "restless",
                    scopes: [
                      { source: "ccel", filters: { author: "augustine" } },
                    ],
                  }),
                },
              ]),
            );
          }
          if (index === 2) {
            return Effect.succeed(
              toolCallSse([
                {
                  index: 0,
                  id: "call_open",
                  name: "open_corpus_item",
                  arguments: JSON.stringify({
                    title: "Confessions I.1",
                    subtitle: "Augustine of Hippo",
                    target: {
                      kind: "work-unit",
                      source: "ccel",
                      workId: "augustine/confessions",
                      unitKey: "i.1",
                    },
                  }),
                },
              ]),
            );
          }
          return Effect.succeed(textSse("See Augustine, Confessions I.1."));
        });

        const steps = yield* collectSteps(
          makeSession(),
          "What did Augustine write about a restless heart?",
          "note-1",
          "corpus-9",
        ).pipe(Effect.provide(harness.layer));

        assert.strictEqual(harness.calls.length, 4);
        assert.deepStrictEqual(steps, [
          { _tag: "Status", label: "Thinking..." },
          {
            _tag: "Status",
            label: "Finding authors matching 'Augustine'...",
          },
          {
            _tag: "Status",
            label: "Searching theological corpus for 'restless'...",
          },
          {
            _tag: "Status",
            label: "Opening Confessions I.1 in workspace...",
          },
          {
            _tag: "OpenCorpusItem",
            itemId: "corpus-9",
            title: "Confessions I.1",
            subtitle: "Augustine of Hippo",
            target: {
              kind: "work-unit",
              source: "ccel",
              workId: "augustine/confessions",
              unitKey: "i.1",
            },
          },
          { _tag: "Delta", delta: "See Augustine, Confessions I.1." },
        ]);

        const toolMsgs = getToolMessages(harness.calls[3]);
        assert.strictEqual(toolMsgs.length, 3);
        assert.strictEqual(toolMsgs[0]?.tool_call_id, "call_authors");
        assert.strictEqual(toolMsgs[1]?.tool_call_id, "call_search");
        assert.strictEqual(toolMsgs[2]?.tool_call_id, "call_open");
        assert.strictEqual(toolMsgs[2]?.parsed.itemId, "corpus-9");
        assert.strictEqual(toolMsgs[2]?.parsed.status, "opened");
        const round2Messages = harness.calls[1]?.body.messages as ReadonlyArray<
          Record<string, unknown>
        >;
        const authorsResult = JSON.parse(
          String(round2Messages[round2Messages.length - 1]?.content),
        ) as ReadonlyArray<{ key: string }>;
        assert.strictEqual(authorsResult[0]?.key, "augustine");
        const searchMessages = harness.calls[2]?.body.messages as ReadonlyArray<
          Record<string, unknown>
        >;
        const searchResult = JSON.parse(
          String(searchMessages[searchMessages.length - 1]?.content),
        ) as { total: number; hits: ReadonlyArray<{ workId: string }> };
        assert.isTrue(searchResult.total >= 1);
        assert.strictEqual(
          searchResult.hits[0]?.workId,
          "augustine/confessions",
        );
      }),
  );

  it.effect(
    "executes parallel tool calls in chunk index ASC order even when streamed out-of-order",
    () =>
      Effect.gen(function* () {
        const harness = runWithFakeClient({
          corpusLayer: CorpusService.layerMemory(getPublicDomainMemorySeed()),
          respond: (_call, index) =>
            Effect.succeed(
              index === 0
                ? makeSseResponse([
                    `data: ${JSON.stringify({
                      choices: [
                        {
                          delta: {
                            tool_calls: [
                              {
                                index: 1,
                                id: "call_note",
                                type: "function",
                                function: {
                                  name: "upsert_study_note",
                                  arguments: JSON.stringify({
                                    title: "Psalm 23 Study",
                                    contentHtml: "<p>Shepherd</p>",
                                  }),
                                },
                              },
                            ],
                          },
                        },
                      ],
                    })}\n\n`,
                    `data: ${JSON.stringify({
                      choices: [
                        {
                          delta: {
                            tool_calls: [
                              {
                                index: 0,
                                id: "call_scripture",
                                type: "function",
                                function: {
                                  name: "read_scripture",
                                  arguments: JSON.stringify({
                                    ref: "Ps.23.1",
                                    translations: ["KJV"],
                                  }),
                                },
                              },
                            ],
                          },
                        },
                      ],
                    })}\n\n`,
                    "data: [DONE]\n\n",
                  ])
                : textSse("Both done."),
            ),
        });

        const steps = yield* collectSteps(
          makeSession(),
          "Look up Psalm 23:1 and save a note",
          "note-par",
        ).pipe(Effect.provide(harness.layer));

        assert.deepStrictEqual(steps, [
          { _tag: "Status", label: "Thinking..." },
          { _tag: "Status", label: "Looking up Ps.23.1..." },
          { _tag: "Status", label: "Opening study note in workspace..." },
          {
            _tag: "OpenNote",
            noteId: "note-par",
            title: "Psalm 23 Study",
            contentHtml: "<p>Shepherd</p>",
          },
          { _tag: "Delta", delta: "Both done." },
        ]);

        const toolMsgs = getToolMessages(harness.calls[1]);
        assert.deepStrictEqual(
          toolMsgs.map((m) => m.tool_call_id),
          ["call_scripture", "call_note"],
        );
        const verses = toolMsgs[0]?.parsed.verses as ReadonlyArray<{
          text: string;
        }>;
        assert.include(verses[0]?.text ?? "", "shepherd");
        assert.strictEqual(toolMsgs[1]?.parsed.noteId, "note-par");
      }),
  );

  it.effect(
    "handles read_work_section happy path and recovers from CorpusItemNotFoundError",
    () =>
      Effect.gen(function* () {
        const harness = runSeededHarness((_call, index) => {
          if (index === 0) {
            return Effect.succeed(
              makeSingleToolCall("call_missing", "read_work_section", {
                source: "ccel",
                workId: "augustine/confessions",
                unitKey: "xiii.99",
              }),
            );
          }
          if (index === 1) {
            return Effect.succeed(
              toolCallSse([
                {
                  index: 0,
                  id: "call_found",
                  name: "read_work_section",
                  arguments: JSON.stringify({
                    source: "ccel",
                    workId: "augustine/confessions",
                    unitKey: "i.1",
                  }),
                },
              ]),
            );
          }
          return Effect.succeed(textSse("Found Book I, Chapter 1."));
        });

        const steps = yield* collectSteps(
          makeSession(),
          "Read Confessions I.1",
        ).pipe(Effect.provide(harness.layer));

        assert.strictEqual(harness.calls.length, 3);
        assert.deepStrictEqual(steps, [
          { _tag: "Status", label: "Thinking..." },
          {
            _tag: "Status",
            label: "Reading augustine/confessions › xiii.99...",
          },
          {
            _tag: "Status",
            label: "Reading augustine/confessions › i.1...",
          },
          { _tag: "Delta", delta: "Found Book I, Chapter 1." },
        ]);

        const toolMsgs = getToolMessages(harness.calls[2]);
        assert.strictEqual(
          (toolMsgs[0]?.parsed.error as Record<string, unknown>)?.code,
          "CorpusItemNotFoundError",
        );
        assert.strictEqual(toolMsgs[1]?.parsed.unitKey, "i.1");
        assert.strictEqual(toolMsgs[1]?.parsed.title, "Book I, Chapter 1");
      }),
  );

  it.effect(
    "deduplicates open_corpus_item against existing items and assigns distinct IDs for multiple new items",
    () =>
      Effect.gen(function* () {
        const harness = runWithFakeClient({
          respond: (_call, index) =>
            Effect.succeed(
              index === 0
                ? toolCallSse([
                    {
                      index: 0,
                      id: "call_existing",
                      name: "open_corpus_item",
                      arguments: JSON.stringify({
                        title: "Psalm 23 (Updated)",
                        target: {
                          kind: "scripture",
                          ref: "Ps.23",
                          translation: "KJV",
                        },
                      }),
                    },
                    {
                      index: 1,
                      id: "call_new_1",
                      name: "open_corpus_item",
                      arguments: JSON.stringify({
                        title: "John 3",
                        subtitle: "WEB",
                        target: {
                          kind: "scripture",
                          ref: "John.3",
                          translation: "WEB",
                        },
                      }),
                    },
                    {
                      index: 2,
                      id: "call_new_2",
                      name: "open_corpus_item",
                      arguments: JSON.stringify({
                        title: "Proslogium 2",
                        subtitle: "Anselm",
                        target: {
                          kind: "work-unit",
                          source: "ccel",
                          workId: "anselm/proslogium",
                          unitKey: "ch.2",
                        },
                      }),
                    },
                  ])
                : textSse("Opened all readings."),
            ),
        });

        const steps = yield* collectSteps(
          makeSession({
            workspaceItems: [
              {
                kind: "corpus",
                id: "corpus-existing",
                title: "Psalm 23",
                subtitle: "KJV",
                target: {
                  kind: "scripture",
                  ref: "Ps.23",
                  translation: "KJV",
                },
                updatedAt: "2026-12-21T00:00:00.000Z",
              },
            ],
            activeWorkspaceItemId: "corpus-existing",
          }),
          "Open these passages",
          "note-1",
          "corpus-fresh",
        ).pipe(Effect.provide(harness.layer));

        assert.deepStrictEqual(steps, [
          { _tag: "Status", label: "Thinking..." },
          {
            _tag: "Status",
            label: "Opening Psalm 23 (Updated) in workspace...",
          },
          {
            _tag: "UpdateCorpusItem",
            itemId: "corpus-existing",
            title: "Psalm 23 (Updated)",
            subtitle: "KJV",
            target: { kind: "scripture", ref: "Ps.23", translation: "KJV" },
          },
          { _tag: "Status", label: "Opening John 3 in workspace..." },
          {
            _tag: "OpenCorpusItem",
            itemId: "corpus-fresh",
            title: "John 3",
            subtitle: "WEB",
            target: { kind: "scripture", ref: "John.3", translation: "WEB" },
          },
          { _tag: "Status", label: "Opening Proslogium 2 in workspace..." },
          {
            _tag: "OpenCorpusItem",
            itemId: "corpus-fresh-2",
            title: "Proslogium 2",
            subtitle: "Anselm",
            target: {
              kind: "work-unit",
              source: "ccel",
              workId: "anselm/proslogium",
              unitKey: "ch.2",
            },
          },
          { _tag: "Delta", delta: "Opened all readings." },
        ]);
      }),
  );

  it.effect(
    "returns recoverable structured errors for unknown tools, malformed JSON, invalid corpus filter, and malformed Scripture ref, then self-corrects",
    () =>
      Effect.gen(function* () {
        const harness = runSeededHarness((_call, index) => {
          if (index === 0) {
            return Effect.succeed(
              toolCallSse([
                {
                  index: 0,
                  id: "call_unknown",
                  name: "delete_everything",
                  arguments: "{}",
                },
                {
                  index: 1,
                  id: "call_json",
                  name: "read_scripture",
                  arguments: "{not-json",
                },
                {
                  index: 2,
                  id: "call_filter",
                  name: "search_passages",
                  arguments: JSON.stringify({
                    query: "shepherd",
                    scopes: [
                      { source: "bible", filters: { era: "patristic" } },
                    ],
                  }),
                },
                {
                  index: 3,
                  id: "call_ref",
                  name: "read_scripture",
                  arguments: JSON.stringify({ ref: "NotABook 99:99" }),
                },
              ]),
            );
          }
          if (index === 1) {
            return Effect.succeed(
              toolCallSse([
                {
                  index: 0,
                  id: "call_fix",
                  name: "read_scripture",
                  arguments: JSON.stringify({
                    ref: "Ps.23.1",
                    translations: ["KJV"],
                  }),
                },
              ]),
            );
          }
          return Effect.succeed(textSse("Recovered with Psalm 23:1."));
        });

        const steps = yield* collectSteps(
          makeSession(),
          "Test error recovery",
        ).pipe(Effect.provide(harness.layer));

        assert.deepStrictEqual(steps, [
          { _tag: "Status", label: "Thinking..." },
          {
            _tag: "Status",
            label: "Searching theological corpus for 'shepherd'...",
          },
          { _tag: "Status", label: "Looking up NotABook 99:99..." },
          { _tag: "Status", label: "Looking up Ps.23.1..." },
          { _tag: "Delta", delta: "Recovered with Psalm 23:1." },
        ]);
        assert.strictEqual(harness.calls.length, 3);

        const round1Errors = getToolMessages(harness.calls[1]).map(
          (m) => m.parsed.error as { code: string; message: string },
        );
        assert.deepStrictEqual(
          round1Errors.map((e) => e.code),
          [
            "unknown_tool",
            "invalid_value",
            "InvalidCorpusQueryError",
            "InvalidScriptureRefError",
          ],
        );
        assert.strictEqual(
          round1Errors[0]?.message,
          'Unknown tool "delete_everything".',
        );
        assert.strictEqual(
          round1Errors[1]?.message,
          'Invalid arguments for "read_scripture".',
        );
      }),
  );

  it.effect(
    "validates malformed arguments across every tool schema and omits extra steps",
    () =>
      Effect.gen(function* () {
        const cases: ReadonlyArray<{
          readonly id: string;
          readonly name: string;
          readonly args: string;
        }> = [
          { id: "bad_note", name: "upsert_study_note", args: "{}" },
          { id: "bad_search", name: "search_passages", args: "{}" },
          { id: "bad_script_empty", name: "read_scripture", args: "{}" },
          {
            id: "bad_script_type",
            name: "read_scripture",
            args: JSON.stringify({ ref: 42 }),
          },
          { id: "bad_work_empty", name: "read_work_section", args: "{}" },
          {
            id: "bad_work_source",
            name: "read_work_section",
            args: JSON.stringify({
              source: "bible",
              workId: "x",
              unitKey: "y",
            }),
          },
          {
            id: "bad_authors",
            name: "find_authors",
            args: JSON.stringify({ source: "invalid" }),
          },
          { id: "bad_open", name: "open_corpus_item", args: "{}" },
        ];
        const harness = runSeededHarness((_call, index) =>
          Effect.succeed(
            index === 0
              ? toolCallSse(
                  cases.map((c, idx) => ({
                    index: idx,
                    id: c.id,
                    name: c.name,
                    arguments: c.args,
                  })),
                )
              : textSse("All invalid args rejected."),
          ),
        );

        const steps = yield* collectSteps(
          makeSession(),
          "Test invalid tool args",
        ).pipe(Effect.provide(harness.layer));

        assert.deepStrictEqual(steps, [
          { _tag: "Status", label: "Thinking..." },
          { _tag: "Delta", delta: "All invalid args rejected." },
        ]);

        const toolMsgs = getToolMessages(harness.calls[1]);
        assert.deepStrictEqual(
          toolMsgs.map((m) => ({
            id: m.tool_call_id,
            error: m.parsed.error,
          })),
          cases.map((c) => ({
            id: c.id,
            error: {
              code: "invalid_value",
              message: `Invalid arguments for "${c.name}".`,
            },
          })),
        );
      }),
  );

  it.effect(
    "updates TurnWorkspaceState across multi-round note and corpus tool calls, handles mixed sessions, and defaults corpus ID/subtitle",
    () =>
      Effect.gen(function* () {
        const makeNoteHarness = () =>
          runWithFakeClient({
            respond: (_call, index) =>
              Effect.succeed(
                index === 0
                  ? makeSingleToolCall("call_note_1", "upsert_study_note", {
                      title: "Draft 1",
                      contentHtml: "<p>One</p>",
                    })
                  : index === 1
                    ? makeSingleToolCall("call_note_2", "upsert_study_note", {
                        title: "Draft 2",
                        contentHtml: "<p>Two</p>",
                      })
                    : textSse("Note updated twice."),
              ),
          });
        const noteHarness = makeNoteHarness();
        const existingNoteSteps = yield* collectSteps(
          makeSession({
            workspaceItems: [
              {
                kind: "note",
                id: "note-existing",
                title: "Initial",
                contentHtml: "<p>Zero</p>",
                updatedAt: "2026-12-21T00:00:00.000Z",
              },
            ],
            activeWorkspaceItemId: null,
          }),
          "Update note twice",
          "note-unused",
        ).pipe(Effect.provide(noteHarness.layer));

        assert.deepStrictEqual(existingNoteSteps, [
          { _tag: "Status", label: "Thinking..." },
          {
            _tag: "OpenNote",
            noteId: "note-existing",
            title: "Draft 1",
            contentHtml: "<p>One</p>",
          },
          {
            _tag: "UpdateNote",
            noteId: "note-existing",
            title: "Draft 2",
            contentHtml: "<p>Two</p>",
          },
          { _tag: "Delta", delta: "Note updated twice." },
        ]);

        const newNoteHarness = makeNoteHarness();
        const newNoteSteps = yield* collectSteps(
          makeSession(),
          "Create then update note",
          "note-created",
        ).pipe(Effect.provide(newNoteHarness.layer));
        assert.deepStrictEqual(newNoteSteps, [
          { _tag: "Status", label: "Thinking..." },
          { _tag: "Status", label: "Opening study note in workspace..." },
          {
            _tag: "OpenNote",
            noteId: "note-created",
            title: "Draft 1",
            contentHtml: "<p>One</p>",
          },
          {
            _tag: "UpdateNote",
            noteId: "note-created",
            title: "Draft 2",
            contentHtml: "<p>Two</p>",
          },
          { _tag: "Delta", delta: "Note updated twice." },
        ]);

        const corpusHarness = runWithFakeClient({
          respond: (_call, index) =>
            Effect.succeed(
              index === 0
                ? toolCallSse([
                    {
                      index: 0,
                      id: "call_upd_a",
                      name: "open_corpus_item",
                      arguments: JSON.stringify({
                        title: "Psalm 23 (Rev 1)",
                        subtitle: "Revised KJV",
                        target: {
                          kind: "scripture",
                          ref: "Ps.23",
                          translation: "KJV",
                        },
                      }),
                    },
                    {
                      index: 1,
                      id: "call_new_default",
                      name: "open_corpus_item",
                      arguments: JSON.stringify({
                        title: "Romans 8",
                        target: { kind: "scripture", ref: "Rom.8" },
                      }),
                    },
                  ])
                : index === 1
                  ? toolCallSse([
                      {
                        index: 0,
                        id: "call_upd_a_keep",
                        name: "open_corpus_item",
                        arguments: JSON.stringify({
                          title: "Psalm 23 (Rev 2)",
                          target: {
                            kind: "scripture",
                            ref: "Ps.23",
                            translation: "KJV",
                          },
                        }),
                      },
                      {
                        index: 1,
                        id: "call_upd_b_keep",
                        name: "open_corpus_item",
                        arguments: JSON.stringify({
                          title: "John 3 (Rev 1)",
                          target: {
                            kind: "scripture",
                            ref: "John.3",
                            translation: "WEB",
                          },
                        }),
                      },
                      {
                        index: 2,
                        id: "call_upd_new_keep",
                        name: "open_corpus_item",
                        arguments: JSON.stringify({
                          title: "Romans 8 (Rev 1)",
                          target: { kind: "scripture", ref: "Rom.8" },
                        }),
                      },
                    ])
                  : textSse("Corpus state preserved."),
            ),
        });

        const corpusSteps = yield* collectSteps(
          makeSession({
            workspaceItems: [
              {
                kind: "note",
                id: "note-mixed",
                title: "Mixed Note",
                contentHtml: "<p>Ignore in corpus filter</p>",
                updatedAt: "2026-12-21T00:00:00.000Z",
              },
              {
                kind: "corpus",
                id: "corpus-a",
                title: "Psalm 23",
                subtitle: "Old KJV",
                target: {
                  kind: "scripture",
                  ref: "Ps.23",
                  translation: "KJV",
                },
                updatedAt: "2026-12-21T00:00:00.000Z",
              },
              {
                kind: "corpus",
                id: "corpus-b",
                title: "John 3",
                subtitle: "WEB Original",
                target: {
                  kind: "scripture",
                  ref: "John.3",
                  translation: "WEB",
                },
                updatedAt: "2026-12-21T00:00:00.000Z",
              },
            ],
            activeWorkspaceItemId: "note-mixed",
          }),
          "Manage mixed workspace corpus tabs",
          "note-unused",
        ).pipe(Effect.provide(corpusHarness.layer));

        assert.deepStrictEqual(corpusSteps, [
          { _tag: "Status", label: "Thinking..." },
          { _tag: "Status", label: "Opening Psalm 23 (Rev 1) in workspace..." },
          {
            _tag: "UpdateCorpusItem",
            itemId: "corpus-a",
            title: "Psalm 23 (Rev 1)",
            subtitle: "Revised KJV",
            target: { kind: "scripture", ref: "Ps.23", translation: "KJV" },
          },
          { _tag: "Status", label: "Opening Romans 8 in workspace..." },
          {
            _tag: "OpenCorpusItem",
            itemId: "corpus-1",
            title: "Romans 8",
            subtitle: "",
            target: { kind: "scripture", ref: "Rom.8" },
          },
          { _tag: "Status", label: "Opening Psalm 23 (Rev 2) in workspace..." },
          {
            _tag: "UpdateCorpusItem",
            itemId: "corpus-a",
            title: "Psalm 23 (Rev 2)",
            subtitle: "Revised KJV",
            target: { kind: "scripture", ref: "Ps.23", translation: "KJV" },
          },
          { _tag: "Status", label: "Opening John 3 (Rev 1) in workspace..." },
          {
            _tag: "UpdateCorpusItem",
            itemId: "corpus-b",
            title: "John 3 (Rev 1)",
            subtitle: "WEB Original",
            target: { kind: "scripture", ref: "John.3", translation: "WEB" },
          },
          { _tag: "Status", label: "Opening Romans 8 (Rev 1) in workspace..." },
          {
            _tag: "UpdateCorpusItem",
            itemId: "corpus-1",
            title: "Romans 8 (Rev 1)",
            subtitle: "",
            target: { kind: "scripture", ref: "Rom.8" },
          },
          { _tag: "Delta", delta: "Corpus state preserved." },
        ]);

        const round1CorpusMsgs = getToolMessages(corpusHarness.calls[1]);
        assert.strictEqual(round1CorpusMsgs[0]?.parsed.status, "updated");
        assert.strictEqual(round1CorpusMsgs[0]?.parsed.itemId, "corpus-a");
        assert.strictEqual(round1CorpusMsgs[1]?.parsed.status, "opened");
        assert.strictEqual(round1CorpusMsgs[1]?.parsed.itemId, "corpus-1");
        const round2CorpusMsgs = getToolMessages(corpusHarness.calls[2]);
        assert.strictEqual(round2CorpusMsgs[4]?.parsed.status, "updated");
        assert.strictEqual(round2CorpusMsgs[4]?.parsed.itemId, "corpus-1");
      }),
  );

  it.effect(
    "annotates assistant span with tool_rounds/tools_called, omits author name label when absent, and sorts 3 out-of-order parallel calls",
    () =>
      Effect.gen(function* () {
        const spanAttrs = new Map<string, ReadonlyMap<string, unknown>>();
        const tracer = Tracer.make({
          span: (options) => {
            const native = new Tracer.NativeSpan(options);
            spanAttrs.set(options.name, native.attributes);
            return native;
          },
        });

        const harness = runSeededHarness((_call, index) => {
          if (index === 0) {
            return Effect.succeed(
              makeSingleToolCall("call_authors_all", "find_authors", {}),
            );
          }
          if (index === 1) {
            return Effect.succeed(
              toolCallSse([
                {
                  index: 2,
                  id: "call_read_2",
                  name: "read_scripture",
                  arguments: JSON.stringify({ ref: "Ps.23.1" }),
                },
                {
                  index: 0,
                  id: "call_search_0",
                  name: "search_passages",
                  arguments: JSON.stringify({
                    query: "restless",
                    scopes: [{ source: "ccel" }],
                    mode: "phrase",
                    notes: "exclude",
                    retrieval: "bm25",
                    limit: 5,
                    facets: true,
                  }),
                },
                {
                  index: 1,
                  id: "call_search_miss_1",
                  name: "search_passages",
                  arguments: JSON.stringify({
                    query: "xyzzynonexistentterm",
                  }),
                },
              ]),
            );
          }
          return Effect.succeed(textSse("Researched."));
        });

        const steps = yield* collectSteps(
          makeSession(),
          "Run multi-round traced research",
        ).pipe(
          Effect.withSpan("test.assistant"),
          Effect.provide(harness.layer),
          Effect.provideService(Tracer.Tracer, tracer),
        );

        assert.deepStrictEqual(steps, [
          { _tag: "Status", label: "Thinking..." },
          { _tag: "Status", label: "Finding authors..." },
          {
            _tag: "Status",
            label: "Searching theological corpus for 'restless'...",
          },
          {
            _tag: "Status",
            label: "Searching theological corpus for 'xyzzynonexistentterm'...",
          },
          { _tag: "Status", label: "Looking up Ps.23.1..." },
          { _tag: "Delta", delta: "Researched." },
        ]);

        const toolMsgs = getToolMessages(harness.calls[2]);
        assert.deepStrictEqual(
          toolMsgs.map((m) => m.tool_call_id),
          [
            "call_authors_all",
            "call_search_0",
            "call_search_miss_1",
            "call_read_2",
          ],
        );
        assert.isTrue((toolMsgs[1]?.parsed.total as number) >= 1);
        assert.isDefined(toolMsgs[1]?.parsed.facets);
        assert.strictEqual(toolMsgs[2]?.parsed.total, 0);
        assert.isUndefined(toolMsgs[2]?.parsed.error);
        const scriptureVerses = toolMsgs[3]?.parsed.verses as ReadonlyArray<{
          text: string;
        }>;
        assert.isTrue(scriptureVerses.length >= 1);

        const rootAttrs = spanAttrs.get("test.assistant");
        assert.isDefined(rootAttrs);
        assert.strictEqual(rootAttrs?.get("tuke.assistant.tool_rounds"), 2);
        assert.strictEqual(
          rootAttrs?.get("tuke.assistant.tools_called"),
          "find_authors,search_passages,search_passages,read_scripture",
        );
      }),
  );

  it.effect("skips describeCorpus when search_passages returns hits", () =>
    Effect.gen(function* () {
      let describeCalls = 0;
      const spyCorpusLayer = Layer.effect(
        CorpusService,
        Effect.gen(function* () {
          const base = yield* CorpusService;
          return CorpusService.of({
            ...base,
            describeCorpus: () => {
              describeCalls += 1;
              return base.describeCorpus();
            },
          });
        }),
      ).pipe(
        Layer.provide(CorpusService.layerMemory(getPublicDomainMemorySeed())),
      );

      const harness = runWithFakeClient({
        corpusLayer: spyCorpusLayer,
        respond: (_call, index) =>
          Effect.succeed(
            index === 0
              ? makeSingleToolCall("call_hit", "search_passages", {
                  query: "restless",
                })
              : textSse("Found."),
          ),
      });

      yield* collectSteps(makeSession(), "Find restless").pipe(
        Effect.provide(harness.layer),
      );
      assert.strictEqual(describeCalls, 0);
    }),
  );

  it.effect(
    "caps recursive tool rounds at MAX_TOOL_ROUNDS and omits tools on the final synthesis call",
    () =>
      Effect.gen(function* () {
        const harness = runWithFakeClient({
          corpusLayer: CorpusService.layerMemory(getPublicDomainMemorySeed()),
          respond: (_call, index) =>
            Effect.succeed(
              index <= MAX_TOOL_ROUNDS
                ? toolCallSse([
                    {
                      index: 0,
                      id: `call_round_${index}`,
                      name: "find_authors",
                      arguments: JSON.stringify({ name: "Augustine" }),
                    },
                  ])
                : textSse("Final synthesis after cap."),
            ),
        });

        const steps = yield* collectSteps(
          makeSession(),
          "Keep researching forever",
        ).pipe(Effect.provide(harness.layer));

        assert.strictEqual(harness.calls.length, MAX_TOOL_ROUNDS + 1);
        for (let i = 0; i < MAX_TOOL_ROUNDS; i += 1) {
          assert.isTrue("tools" in (harness.calls[i]?.body ?? {}));
        }
        assert.strictEqual(
          "tools" in (harness.calls[MAX_TOOL_ROUNDS]?.body ?? {}),
          false,
        );
        assert.isTrue(steps.some((s) => s._tag === "Status"));
      }),
  );

  it.effect(
    "returns corpus_not_indexed when corpus is empty or CorpusService is unavailable without crashing the stream",
    () =>
      Effect.gen(function* () {
        const emptyCorpusHarness = runWithFakeClient({
          corpusLayer: CorpusService.layerMemory({ documents: [] }),
          respond: (_call, index) =>
            Effect.succeed(
              index === 0
                ? toolCallSse([
                    {
                      index: 0,
                      id: "call_empty",
                      name: "search_passages",
                      arguments: JSON.stringify({ query: "shepherd" }),
                    },
                  ])
                : textSse("Corpus is not indexed yet."),
            ),
        });

        const emptySteps = yield* collectSteps(
          makeSession(),
          "Search empty corpus",
        ).pipe(Effect.provide(emptyCorpusHarness.layer));
        assert.isTrue(
          emptySteps.some(
            (s) =>
              s._tag === "Delta" && s.delta === "Corpus is not indexed yet.",
          ),
        );
        assert.deepStrictEqual(
          getToolMessages(emptyCorpusHarness.calls[1])[0]?.parsed.error,
          {
            code: "corpus_not_indexed",
            message: "Corpus is not indexed yet.",
          },
        );

        const missingCorpusHarness = runWithFakeClient({
          respond: (_call, index) =>
            Effect.succeed(
              index === 0
                ? toolCallSse([
                    {
                      index: 0,
                      id: "call_missing_search",
                      name: "search_passages",
                      arguments: JSON.stringify({ query: "shepherd" }),
                    },
                    {
                      index: 1,
                      id: "call_missing_authors",
                      name: "find_authors",
                      arguments: JSON.stringify({ name: "Augustine" }),
                    },
                    {
                      index: 2,
                      id: "call_missing_scripture",
                      name: "read_scripture",
                      arguments: JSON.stringify({ ref: "Ps.23.1" }),
                    },
                    {
                      index: 3,
                      id: "call_missing_work",
                      name: "read_work_section",
                      arguments: JSON.stringify({
                        source: "ccel",
                        workId: "augustine/confessions",
                        unitKey: "i.1",
                      }),
                    },
                  ])
                : textSse("Corpus service unavailable."),
            ),
        });

        const missingSteps = yield* collectSteps(
          makeSession(),
          "Search unavailable corpus",
        ).pipe(Effect.provide(missingCorpusHarness.layer));
        assert.isTrue(
          missingSteps.some(
            (s) =>
              s._tag === "Delta" && s.delta === "Corpus service unavailable.",
          ),
        );
        assert.deepStrictEqual(
          getToolMessages(missingCorpusHarness.calls[1]).map((m) => ({
            id: m.tool_call_id,
            error: m.parsed.error,
          })),
          [
            "call_missing_search",
            "call_missing_authors",
            "call_missing_scripture",
            "call_missing_work",
          ].map((id) => ({
            id,
            error: {
              code: "corpus_not_indexed",
              message: "Corpus service is unavailable.",
            },
          })),
        );
      }),
  );

  it.live(
    "wires AssistantEngineFromClient with CorpusService.layerMemory to execute search_passages against Augustine Confessions",
    () =>
      Effect.gen(function* () {
        const { fakeClient, calls } = makeRecordingClient((_call, index) =>
          Effect.succeed(
            index === 0
              ? toolCallSse([
                  {
                    index: 0,
                    id: "call_confessions",
                    name: "search_passages",
                    arguments: JSON.stringify({ query: "restless" }),
                  },
                ])
              : textSse("Augustine writes that our heart is restless."),
          ),
        );

        const layer = buildEnvLayer(
          fakeClient,
          { ASSISTANT_PROVIDER: "twin" },
          CorpusService.layerMemory(getPublicDomainMemorySeed()),
        );

        const steps = yield* collectSteps(
          makeSession(),
          "Where does Augustine call the heart restless?",
        ).pipe(Effect.provide(layer));

        assert.strictEqual(calls.length, 2);
        const searchTool = getToolMessages(calls[1])[0];
        assert.strictEqual(searchTool?.tool_call_id, "call_confessions");
        const hits = searchTool?.parsed.hits as ReadonlyArray<{
          workId: string;
          snippet: string;
        }>;
        assert.isTrue((searchTool?.parsed.total as number) >= 1);
        assert.strictEqual(hits[0]?.workId, "augustine/confessions");
        assert.include(hits[0]?.snippet ?? "", "restless");
        assert.isTrue(
          steps.some(
            (s) =>
              s._tag === "Delta" &&
              s.delta === "Augustine writes that our heart is restless.",
          ),
        );
      }),
  );
});
