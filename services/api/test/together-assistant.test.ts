import { assert, describe, it } from "@effect/vitest";
import type { SessionDetail } from "@tuke/api-contract";
import { ConfigProvider, Effect, Layer, Stream } from "effect";
import {
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpServerResponse,
} from "effect/http";
import { AssistantEngineLive } from "../src/routes.ts";
import {
  AssistantEngine,
  type AssistantTurnStep,
} from "../src/sessions/assistant.ts";
import { layerTogether } from "../src/sessions/together-assistant.ts";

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

function runWithFakeClient(options: {
  readonly baseUrl?: string;
  readonly respond: (
    call: CapturedCall,
    index: number,
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    HttpClientError.HttpClientError
  >;
}) {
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
    return options
      .respond(call, index, request)
      .pipe(
        Effect.map((res) =>
          HttpServerResponse.toClientResponse(res, { request }),
        ),
      );
  });

  const layer = layerTogether({
    baseUrl: options.baseUrl ?? "http://twin.local:3002/v1///",
    apiKey: "tuke-local-twin",
    model: "zai-org/GLM-5.3-Flash",
  }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeClient)));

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
    "runs the 2-turn tool loop on an empty workspace, parsing fragmented tool_calls and without duplicating the user prompt",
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
                  `data: ${JSON.stringify({ choices: [{ delta: { content: "Let's look closely " } }] })}\n\n`,
                  `data: ${JSON.stringify({ choices: [{ delta: { content: "at Psalm 23. " } }] })}\n\n`,
                  `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_psalm23", function: { name: "upsert_study_note", arguments: noteArgs.slice(0, splitAt) } }] } }] })}\n\n`,
                  `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: noteArgs.slice(splitAt) } }] } }] })}\n\n`,
                  "data: [DONE]\n\n",
                  "data: {should-not-be-read-after-done}\n\n",
                ]),
              );
            }
            return Effect.succeed(
              makeSseResponse([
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

        const turn1Messages = turn1?.body.messages as ReadonlyArray<{
          role: string;
          content: string;
        }>;
        assert.strictEqual(turn1Messages.length, 2);
        assert.strictEqual(turn1Messages[0]?.role, "system");
        assert.strictEqual(turn1Messages[1]?.role, "user");
        assert.strictEqual(
          turn1Messages[1]?.content,
          "Draft a study note on Psalm 23",
        );

        const turn2Messages = calls[1]?.body.messages as ReadonlyArray<
          Record<string, unknown>
        >;
        assert.strictEqual(turn2Messages.length, 4);
        assert.strictEqual(turn2Messages[2]?.role, "assistant");
        assert.strictEqual(
          turn2Messages[2]?.content,
          "Let's look closely at Psalm 23. ",
        );
        assert.strictEqual(turn2Messages[3]?.role, "tool");
        assert.strictEqual(turn2Messages[3]?.tool_call_id, "call_psalm23");
        assert.include(String(turn2Messages[3]?.content), "note-42");
      }),
  );

  it.effect(
    "emits UpdateNote when updating an active note and OpenNote when updating an inactive existing note",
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
            respond: (_call, index) =>
              Effect.succeed(
                index === 0
                  ? makeSseResponse([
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
        const turn2Active = activeHarness.calls[1]?.body
          .messages as ReadonlyArray<Record<string, unknown>>;
        assert.strictEqual(turn2Active[2]?.content, null);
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
                    message: "Unable to access model gpt-4o",
                    type: "invalid_request_error",
                    code: "model_not_found",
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
        assert.strictEqual(err404.message, "Unable to access model gpt-4o");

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
    "AssistantEngineLive falls back to scripted mode when TOGETHER_BASE_URL is unset and selects Together mode when set",
    () =>
      Effect.gen(function* () {
        const scriptedLayer = AssistantEngineLive.pipe(
          Layer.provide(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
          ),
        );
        const scriptedSteps = yield* collectSteps(
          makeSession(),
          "Draft a study note on Psalm 23",
        ).pipe(Effect.provide(scriptedLayer));
        assert.isTrue(scriptedSteps.some((s) => s._tag === "OpenNote"));

        const togetherLayer = AssistantEngineLive.pipe(
          Layer.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnv({
                env: { TOGETHER_BASE_URL: "http://127.0.0.1:1/v1" },
              }),
            ),
          ),
        );
        const togetherErr = yield* collectSteps(makeSession(), "hi").pipe(
          Effect.provide(togetherLayer),
          Effect.flip,
        );
        assert.strictEqual(togetherErr._tag, "AssistantStreamError");
      }),
  );
});
