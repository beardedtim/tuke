import { assert, describe, it } from "@effect/vitest";
import type { SessionDetail } from "@tuke/api-contract";
import { ConfigProvider, Effect, Layer, Stream } from "effect";
import {
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpServerResponse,
} from "effect/http";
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

  const layer = layerTogether({
    baseUrl: options.baseUrl ?? "http://twin.local:3002/v1///",
    apiKey: "tuke-local-twin",
    model: "zai-org/GLM-5.3-Flash",
    ...(options.reasoningEffort
      ? { reasoningEffort: options.reasoningEffort }
      : {}),
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HttpClient.HttpClient, fakeClient),
        promptLayer,
      ),
    ),
  );

  return { layer, calls };
}

function collectSteps(
  session: SessionDetail,
  prompt: string,
  nextNoteId = "note-new-1",
): Effect.Effect<
  ReadonlyArray<AssistantTurnStep>,
  { readonly _tag: string; readonly message: string },
  AssistantEngine
> {
  return Effect.gen(function* () {
    const engine = yield* AssistantEngine;
    return yield* Stream.runCollect(
      engine.respond({ session, prompt, nextNoteId }),
    );
  });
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
        assert.include(String(turn2Messages[3]?.content), "note-42");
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
        assert.strictEqual(turn2Active[3]?.tool_call_id, "call_study_note");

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
          respond: () =>
            Effect.succeed(
              makeSseResponse([
                `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_bad", function: { name: "upsert_study_note", arguments: "{broken" } }] } }] })}\n\n`,
                "data: [DONE]\n\n",
              ]),
            ),
        });
        const errTool = yield* collectSteps(makeSession(), "hi").pipe(
          Effect.provide(badToolArgs.layer),
          Effect.flip,
        );
        assert.strictEqual(errTool._tag, "AssistantStreamError");
        assert.strictEqual(
          errTool.message,
          "Invalid upsert_study_note tool arguments.",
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
          const layer = AssistantEngineFromClient.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(HttpClient.HttpClient, fakeClient),
                PromptRegistry.layerFromDefaultDir().pipe(Layer.orDie),
              ),
            ),
            Layer.provide(
              ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
            ),
          );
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

        // (a) Default turn (empty workspace, 5 messages < 6): identity + workspace-notes + upsert_study_note tool
        const defaultHarness = runWithFakeClient({ respond: simpleOkSse });
        yield* collectSteps(
          makeSession({ messages: makeMessages(5) }),
          "Turn 5",
        ).pipe(Effect.provide(defaultHarness.layer));

        const defaultSystem = getSystemPrompt(defaultHarness.calls[0]);
        assert.include(defaultSystem, "## Role & Mission");
        assert.include(defaultSystem, "## Workspace Study Notes");
        assert.notInclude(defaultSystem, "Active Workspace Note");
        assert.notInclude(defaultSystem, "Conversation Pacing");
        const defaultTools = defaultHarness.calls[0]?.body.tools as
          | ReadonlyArray<{ function: { name: string } }>
          | undefined;
        assert.strictEqual(defaultTools?.length, 1);
        assert.strictEqual(
          defaultTools?.[0]?.function.name,
          "upsert_study_note",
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
});
