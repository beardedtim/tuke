import { AssistantStreamError } from "@tuke/api-contract";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import {
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
} from "effect/http";
import { PromptRegistry } from "../prompts/registry.ts";
import type { ToolName } from "../prompts/schema.ts";
import {
  AssistantEngine,
  type AssistantTurnInput,
  type AssistantTurnStep,
  findTargetNote,
} from "./assistant.ts";
import { buildAssistantPrompt } from "./assistant-prompt.ts";

export type TogetherReasoningEffort = "low" | "medium" | "high" | "max";

export interface TogetherAssistantConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly reasoningEffort?: TogetherReasoningEffort;
}

const UPSERT_STUDY_NOTE_TOOL = {
  type: "function",
  function: {
    name: "upsert_study_note",
    description:
      "Open or update the editable HTML study note in the user's workspace pane.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        contentHtml: { type: "string" },
      },
      required: ["title", "contentHtml"],
    },
  },
} as const;

type OpenAiToolDefinition = typeof UPSERT_STUDY_NOTE_TOOL;

const OPENAI_TOOLS: Record<ToolName, OpenAiToolDefinition> = {
  upsert_study_note: UPSERT_STUDY_NOTE_TOOL,
};

const ToolCallDeltaSchema = Schema.Struct({
  index: Schema.optional(Schema.NullOr(Schema.Int)),
  id: Schema.optional(Schema.NullOr(Schema.String)),
  type: Schema.optional(Schema.NullOr(Schema.String)),
  function: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        name: Schema.optional(Schema.NullOr(Schema.String)),
        arguments: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
});

const ChatCompletionChunkSchema = Schema.fromJsonString(
  Schema.Struct({
    choices: Schema.Array(
      Schema.Struct({
        delta: Schema.Struct({
          content: Schema.optional(Schema.NullOr(Schema.String)),
          reasoning_content: Schema.optional(Schema.NullOr(Schema.String)),
          reasoning: Schema.optional(Schema.NullOr(Schema.String)),
          tool_calls: Schema.optional(
            Schema.NullOr(Schema.Array(ToolCallDeltaSchema)),
          ),
        }),
        finish_reason: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  }),
);

const UpsertStudyNoteArgsSchema = Schema.fromJsonString(
  Schema.Struct({
    title: Schema.String,
    contentHtml: Schema.String,
  }),
);

const TogetherErrorBodySchema = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.Struct({
      message: Schema.String,
    }),
  }),
);

type OpenAiChatMessage =
  | { readonly role: "system" | "user" | "assistant"; readonly content: string }
  | {
      readonly role: "assistant";
      readonly content: string | null;
      readonly reasoning_content?: string;
      readonly tool_calls: ReadonlyArray<{
        readonly id: string;
        readonly type: "function";
        readonly function: {
          readonly name: string;
          readonly arguments: string;
        };
      }>;
    }
  | {
      readonly role: "tool";
      readonly tool_call_id: string;
      readonly content: string;
    };

interface AccumulatedToolCall {
  id: string;
  name: string;
  arguments: string;
}

interface TurnAccumulator {
  text: string;
  reasoningContent: string;
  readonly toolCalls: Map<number, AccumulatedToolCall>;
}

function toStreamError(message: string): AssistantStreamError {
  return new AssistantStreamError({ message });
}

function mapHttpClientError(
  err: HttpClientError.HttpClientError,
): AssistantStreamError {
  return toStreamError(`Together API request failed: ${err.message}`);
}

function extractHttpErrorMessage(status: number, bodyText: string): string {
  const parsed = Schema.decodeUnknownOption(TogetherErrorBodySchema)(bodyText);
  if (Option.isSome(parsed)) {
    return parsed.value.error.message;
  }
  const trimmed = bodyText.trim();
  return trimmed.length > 0 ? trimmed : `Together API returned HTTP ${status}.`;
}

function buildInitialMessages(
  input: AssistantTurnInput,
  systemPrompt: string,
): ReadonlyArray<OpenAiChatMessage> {
  const history: OpenAiChatMessage[] = input.session.messages.map((m) => ({
    role: m.role,
    content: m.content,
  }));
  const last = history[history.length - 1];
  if (last?.role !== "user" || last.content !== input.prompt) {
    history.push({ role: "user", content: input.prompt });
  }
  return [{ role: "system", content: systemPrompt }, ...history];
}

function buildNoteSteps(
  input: AssistantTurnInput,
  args: { readonly title: string; readonly contentHtml: string },
): {
  readonly noteId: string;
  readonly steps: ReadonlyArray<AssistantTurnStep>;
} {
  const existingNote = findTargetNote(input.session);
  if (existingNote) {
    const step: AssistantTurnStep =
      input.session.activeWorkspaceItemId === existingNote.id
        ? {
            _tag: "UpdateNote",
            noteId: existingNote.id,
            title: args.title,
            contentHtml: args.contentHtml,
          }
        : {
            _tag: "OpenNote",
            noteId: existingNote.id,
            title: args.title,
            contentHtml: args.contentHtml,
          };
    return { noteId: existingNote.id, steps: [step] };
  }

  return {
    noteId: input.nextNoteId,
    steps: [
      { _tag: "Status", label: "Opening study note in workspace..." },
      {
        _tag: "OpenNote",
        noteId: input.nextNoteId,
        title: args.title,
        contentHtml: args.contentHtml,
      },
    ],
  };
}

function streamCompletionTurn(options: {
  readonly client: HttpClient.HttpClient;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly reasoningEffort: TogetherReasoningEffort;
  readonly messages: ReadonlyArray<OpenAiChatMessage>;
  readonly tools: ReadonlyArray<OpenAiToolDefinition>;
  readonly accumulator: TurnAccumulator;
}): Stream.Stream<AssistantTurnStep, AssistantStreamError> {
  return Stream.unwrap(
    Effect.gen(function* () {
      const request = HttpClientRequest.post(
        `${options.baseUrl}/chat/completions`,
      ).pipe(
        HttpClientRequest.setHeader(
          "authorization",
          `Bearer ${options.apiKey}`,
        ),
        HttpClientRequest.bodyText(
          JSON.stringify({
            model: options.model,
            stream: true,
            reasoning_effort: options.reasoningEffort,
            messages: options.messages,
            ...(options.tools.length > 0 ? { tools: options.tools } : {}),
          }),
          "application/json",
        ),
      );

      const response = yield* options.client
        .execute(request)
        .pipe(Effect.mapError(mapHttpClientError));

      if (response.status < 200 || response.status >= 300) {
        const bodyText = yield* response.text.pipe(
          Effect.catch(() => Effect.succeed("")),
        );
        return yield* toStreamError(
          extractHttpErrorMessage(response.status, bodyText),
        );
      }

      return response.stream.pipe(
        Stream.mapError(mapHttpClientError),
        Stream.decodeText(),
        Stream.splitLines,
        Stream.takeWhile((line) => line.trim() !== "data: [DONE]"),
        Stream.mapEffect((line) => {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) {
            return Effect.succeed<ReadonlyArray<AssistantTurnStep>>([]);
          }
          const payload = trimmed.slice("data:".length).trim();
          if (payload.length === 0) {
            return Effect.succeed<ReadonlyArray<AssistantTurnStep>>([]);
          }
          return Schema.decodeUnknownEffect(ChatCompletionChunkSchema)(
            payload,
          ).pipe(
            Effect.mapError(() =>
              toStreamError("Malformed SSE chunk from Together API."),
            ),
            Effect.map((chunk) => {
              const deltas: AssistantTurnStep[] = [];
              for (const choice of chunk.choices) {
                const reasoningDelta =
                  choice.delta.reasoning_content ?? choice.delta.reasoning;
                if (
                  typeof reasoningDelta === "string" &&
                  reasoningDelta.length > 0
                ) {
                  options.accumulator.reasoningContent += reasoningDelta;
                }
                const textDelta = choice.delta.content;
                if (typeof textDelta === "string" && textDelta.length > 0) {
                  options.accumulator.text += textDelta;
                  deltas.push({ _tag: "Delta", delta: textDelta });
                }
                if (choice.delta.tool_calls) {
                  for (const tc of choice.delta.tool_calls) {
                    const idx = tc.index ?? 0;
                    const existing = options.accumulator.toolCalls.get(idx) ?? {
                      id: "",
                      name: "",
                      arguments: "",
                    };
                    if (tc.id) {
                      existing.id = tc.id;
                    }
                    if (tc.function?.name) {
                      existing.name = tc.function.name;
                    }
                    if (tc.function?.arguments) {
                      existing.arguments += tc.function.arguments;
                    }
                    options.accumulator.toolCalls.set(idx, existing);
                  }
                }
              }
              return deltas;
            }),
          );
        }),
        Stream.flatMap((steps) => Stream.fromIterable(steps)),
      );
    }),
  );
}

export function layerTogether(
  config: TogetherAssistantConfig,
): Layer.Layer<AssistantEngine, never, HttpClient.HttpClient | PromptRegistry> {
  const normalizedBaseUrl = config.baseUrl.replace(/\/+$/u, "");
  const reasoningEffort = config.reasoningEffort ?? "low";

  return Layer.effect(
    AssistantEngine,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const prompts = yield* PromptRegistry;

      return AssistantEngine.of({
        respond: (input) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const composed = yield* buildAssistantPrompt(input).pipe(
                Effect.provideService(PromptRegistry, prompts),
                Effect.mapError((err) =>
                  toStreamError(
                    `Failed to compose assistant prompt: ${err.message}`,
                  ),
                ),
              );
              yield* Effect.annotateCurrentSpan(
                "tuke.prompt.ids",
                composed.promptIds.join(","),
              );
              yield* Effect.logDebug("Composed assistant prompt", {
                promptIds: composed.promptIds,
                tools: composed.tools,
              });

              const tools = composed.tools.map((name) => OPENAI_TOOLS[name]);
              const turn1Messages = buildInitialMessages(
                input,
                composed.systemPrompt,
              );
              const turn1Accumulator: TurnAccumulator = {
                text: "",
                reasoningContent: "",
                toolCalls: new Map(),
              };

              const turn1Stream = streamCompletionTurn({
                client,
                baseUrl: normalizedBaseUrl,
                apiKey: config.apiKey,
                model: config.model,
                reasoningEffort,
                messages: turn1Messages,
                tools,
                accumulator: turn1Accumulator,
              });

              const followUpStream = Stream.unwrap(
                Effect.gen(function* () {
                  const noteCall = Array.from(
                    turn1Accumulator.toolCalls.values(),
                  ).find((tc) => tc.name === "upsert_study_note");

                  if (!noteCall) {
                    return Stream.empty;
                  }

                  const args = yield* Schema.decodeUnknownEffect(
                    UpsertStudyNoteArgsSchema,
                  )(noteCall.arguments).pipe(
                    Effect.mapError(() =>
                      toStreamError(
                        "Invalid upsert_study_note tool arguments.",
                      ),
                    ),
                  );

                  const callId =
                    noteCall.id.length > 0 ? noteCall.id : "call_study_note";
                  const { noteId, steps: noteSteps } = buildNoteSteps(
                    input,
                    args,
                  );

                  const turn2Messages: ReadonlyArray<OpenAiChatMessage> = [
                    ...turn1Messages,
                    {
                      role: "assistant",
                      content:
                        turn1Accumulator.text.length > 0
                          ? turn1Accumulator.text
                          : null,
                      ...(turn1Accumulator.reasoningContent.length > 0
                        ? {
                            reasoning_content:
                              turn1Accumulator.reasoningContent,
                          }
                        : {}),
                      tool_calls: [
                        {
                          id: callId,
                          type: "function",
                          function: {
                            name: "upsert_study_note",
                            arguments: noteCall.arguments,
                          },
                        },
                      ],
                    },
                    {
                      role: "tool",
                      tool_call_id: callId,
                      content: JSON.stringify({
                        status: "saved",
                        noteId,
                        title: args.title,
                      }),
                    },
                  ];

                  const turn2Accumulator: TurnAccumulator = {
                    text: "",
                    reasoningContent: "",
                    toolCalls: new Map(),
                  };

                  const turn2Stream = streamCompletionTurn({
                    client,
                    baseUrl: normalizedBaseUrl,
                    apiKey: config.apiKey,
                    model: config.model,
                    reasoningEffort,
                    messages: turn2Messages,
                    tools,
                    accumulator: turn2Accumulator,
                  });

                  return Stream.fromIterable(noteSteps).pipe(
                    Stream.concat(turn2Stream),
                  );
                }),
              );

              return Stream.succeed<AssistantTurnStep>({
                _tag: "Status",
                label: "Thinking...",
              }).pipe(
                Stream.concat(turn1Stream),
                Stream.concat(followUpStream),
              );
            }),
          ),
      });
    }),
  );
}
