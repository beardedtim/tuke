import {
  AssistantStreamError,
  CorpusAuthorsQuery,
  CorpusSearchPayload,
  CorpusWorkSourceKey,
  OpenCorpusWorkspacePayload,
  type WorkspaceCorpusItem,
  type WorkspaceNoteItem,
} from "@tuke/api-contract";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import {
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
} from "effect/http";
import { CorpusService, type CorpusServiceShape } from "../corpus/service.ts";
import { PromptRegistry } from "../prompts/registry.ts";
import type { ToolName } from "../prompts/schema.ts";
import {
  AssistantEngine,
  type AssistantTurnInput,
  type AssistantTurnStep,
  findTargetNote,
} from "./assistant.ts";
import { buildAssistantPrompt } from "./assistant-prompt.ts";
import rawOpenAiTools from "./openai-tools.json" with { type: "json" };
import { sameCorpusTarget } from "./repository.ts";

export type TogetherReasoningEffort = "low" | "medium" | "high" | "max";

export interface TogetherAssistantConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly reasoningEffort?: TogetherReasoningEffort;
}

export const MAX_TOOL_ROUNDS = 5;

interface OpenAiToolDefinition {
  readonly type: "function";
  readonly function: {
    readonly name: ToolName;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

const OPENAI_TOOLS = rawOpenAiTools as unknown as Readonly<
  Record<ToolName, OpenAiToolDefinition>
>;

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

const SearchPassagesArgsSchema = Schema.fromJsonString(CorpusSearchPayload);

const ReadScriptureArgsSchema = Schema.fromJsonString(
  Schema.Struct({
    ref: Schema.String,
    translations: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
);

const ReadWorkSectionArgsSchema = Schema.fromJsonString(
  Schema.Struct({
    source: CorpusWorkSourceKey,
    workId: Schema.String,
    unitKey: Schema.String,
  }),
);

const FindAuthorsArgsSchema = Schema.fromJsonString(CorpusAuthorsQuery);

const OpenCorpusItemArgsSchema = Schema.fromJsonString(
  OpenCorpusWorkspacePayload,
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

interface NormalizedToolCall {
  readonly callId: string;
  readonly name: string;
  readonly arguments: string;
}

interface TurnAccumulator {
  text: string;
  reasoningContent: string;
  readonly toolCalls: Map<number, AccumulatedToolCall>;
}

type TurnNoteState = Pick<WorkspaceNoteItem, "id" | "title" | "contentHtml">;
type TurnCorpusItemState = Pick<
  WorkspaceCorpusItem,
  "id" | "subtitle" | "target"
>;

interface TurnWorkspaceState {
  readonly activeWorkspaceItemId: string | null;
  readonly note: TurnNoteState | undefined;
  readonly corpusItems: ReadonlyArray<TurnCorpusItemState>;
  readonly newCorpusCount: number;
}

interface ToolExecutionResult {
  readonly steps: ReadonlyArray<AssistantTurnStep>;
  readonly toolMessage: OpenAiChatMessage;
  readonly workspace: TurnWorkspaceState;
}

function toStreamError(message: string): AssistantStreamError {
  return new AssistantStreamError({ message });
}

function toolError(code: string, message: string) {
  return { error: { code, message } } as const;
}

function makeToolMessage(callId: string, payload: unknown): OpenAiChatMessage {
  return {
    role: "tool",
    tool_call_id: callId,
    content: JSON.stringify(payload),
  };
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
  workspace: TurnWorkspaceState,
  nextNoteId: string,
  args: { readonly title: string; readonly contentHtml: string },
): {
  readonly noteId: string;
  readonly steps: ReadonlyArray<AssistantTurnStep>;
  readonly workspace: TurnWorkspaceState;
} {
  const existingNote = workspace.note;
  if (existingNote) {
    const step: AssistantTurnStep =
      workspace.activeWorkspaceItemId === existingNote.id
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
    return {
      noteId: existingNote.id,
      steps: [step],
      workspace: {
        ...workspace,
        activeWorkspaceItemId: existingNote.id,
        note: {
          id: existingNote.id,
          title: args.title,
          contentHtml: args.contentHtml,
        },
      },
    };
  }

  return {
    noteId: nextNoteId,
    steps: [
      { _tag: "Status", label: "Opening study note in workspace..." },
      {
        _tag: "OpenNote",
        noteId: nextNoteId,
        title: args.title,
        contentHtml: args.contentHtml,
      },
    ],
    workspace: {
      ...workspace,
      activeWorkspaceItemId: nextNoteId,
      note: {
        id: nextNoteId,
        title: args.title,
        contentHtml: args.contentHtml,
      },
    },
  };
}

function buildCorpusItemSteps(
  workspace: TurnWorkspaceState,
  nextCorpusItemId: string | undefined,
  args: typeof OpenCorpusWorkspacePayload.Type,
): {
  readonly itemId: string;
  readonly status: "opened" | "updated";
  readonly steps: ReadonlyArray<AssistantTurnStep>;
  readonly workspace: TurnWorkspaceState;
} {
  const statusStep: AssistantTurnStep = {
    _tag: "Status",
    label: `Opening ${args.title} in workspace...`,
  };
  const matched = workspace.corpusItems.find((item) =>
    sameCorpusTarget(item.target, args.target),
  );
  if (matched) {
    const subtitle = args.subtitle ?? matched.subtitle;
    const updatedItem: TurnCorpusItemState = {
      id: matched.id,
      subtitle,
      target: args.target,
    };
    return {
      itemId: matched.id,
      status: "updated",
      steps: [
        statusStep,
        {
          _tag: "UpdateCorpusItem",
          itemId: matched.id,
          title: args.title,
          subtitle,
          target: args.target,
        },
      ],
      workspace: {
        ...workspace,
        activeWorkspaceItemId: matched.id,
        corpusItems: workspace.corpusItems.map((item) =>
          item.id === matched.id ? updatedItem : item,
        ),
      },
    };
  }

  const baseId = nextCorpusItemId ?? "corpus-1";
  const itemId =
    workspace.newCorpusCount === 0
      ? baseId
      : `${baseId}-${workspace.newCorpusCount + 1}`;
  const subtitle = args.subtitle ?? "";
  const createdItem: TurnCorpusItemState = {
    id: itemId,
    subtitle,
    target: args.target,
  };
  return {
    itemId,
    status: "opened",
    steps: [
      statusStep,
      {
        _tag: "OpenCorpusItem",
        itemId,
        title: args.title,
        subtitle,
        target: args.target,
      },
    ],
    workspace: {
      ...workspace,
      activeWorkspaceItemId: itemId,
      corpusItems: [...workspace.corpusItems, createdItem],
      newCorpusCount: workspace.newCorpusCount + 1,
    },
  };
}

function decodeToolArgs<
  S extends Schema.Top & { readonly DecodingServices: never },
>(schema: S, call: NormalizedToolCall): Option.Option<S["Type"]> {
  return Schema.decodeUnknownOption(schema)(call.arguments);
}

function invalidArgsOutcome(
  call: NormalizedToolCall,
  workspace: TurnWorkspaceState,
): ToolExecutionResult {
  return {
    steps: [],
    toolMessage: makeToolMessage(
      call.callId,
      toolError("invalid_value", `Invalid arguments for "${call.name}".`),
    ),
    workspace,
  };
}

function runCorpusTool<A>(
  maybeCorpus: Option.Option<CorpusServiceShape>,
  run: (
    corpus: CorpusServiceShape,
  ) => Effect.Effect<A, { readonly _tag: string; readonly message: string }>,
): Effect.Effect<unknown> {
  if (Option.isNone(maybeCorpus)) {
    return Effect.succeed(
      toolError("corpus_not_indexed", "Corpus service is unavailable."),
    );
  }
  return run(maybeCorpus.value).pipe(
    Effect.catch((err) => Effect.succeed(toolError(err._tag, err.message))),
  );
}

function executeToolCall(options: {
  readonly call: NormalizedToolCall;
  readonly input: AssistantTurnInput;
  readonly maybeCorpus: Option.Option<CorpusServiceShape>;
  readonly workspace: TurnWorkspaceState;
}): Effect.Effect<ToolExecutionResult> {
  const { call, input, maybeCorpus, workspace } = options;

  switch (call.name) {
    case "upsert_study_note": {
      const parsed = decodeToolArgs(UpsertStudyNoteArgsSchema, call);
      if (Option.isNone(parsed)) {
        return Effect.succeed(invalidArgsOutcome(call, workspace));
      }
      const {
        noteId,
        steps,
        workspace: nextWorkspace,
      } = buildNoteSteps(workspace, input.nextNoteId, parsed.value);
      return Effect.succeed({
        steps,
        toolMessage: makeToolMessage(call.callId, {
          status: "saved",
          noteId,
          title: parsed.value.title,
        }),
        workspace: nextWorkspace,
      });
    }

    case "open_corpus_item": {
      const parsed = decodeToolArgs(OpenCorpusItemArgsSchema, call);
      if (Option.isNone(parsed)) {
        return Effect.succeed(invalidArgsOutcome(call, workspace));
      }
      const {
        itemId,
        status,
        steps,
        workspace: nextWorkspace,
      } = buildCorpusItemSteps(workspace, input.nextCorpusItemId, parsed.value);
      return Effect.succeed({
        steps,
        toolMessage: makeToolMessage(call.callId, {
          status,
          itemId,
          title: parsed.value.title,
          target: parsed.value.target,
        }),
        workspace: nextWorkspace,
      });
    }

    case "search_passages": {
      const parsed = decodeToolArgs(SearchPassagesArgsSchema, call);
      if (Option.isNone(parsed)) {
        return Effect.succeed(invalidArgsOutcome(call, workspace));
      }
      return runCorpusTool(maybeCorpus, (corpus) =>
        Effect.gen(function* () {
          const res = yield* corpus.searchPassages(parsed.value);
          if (res.total === 0) {
            const overview = yield* corpus.describeCorpus();
            if (!overview.indexed) {
              return toolError(
                "corpus_not_indexed",
                "Corpus is not indexed yet.",
              );
            }
          }
          return res;
        }),
      ).pipe(
        Effect.map((result) => ({
          steps: [
            {
              _tag: "Status",
              label: `Searching theological corpus for '${parsed.value.query}'...`,
            },
          ],
          toolMessage: makeToolMessage(call.callId, result),
          workspace,
        })),
      );
    }

    case "read_scripture": {
      const parsed = decodeToolArgs(ReadScriptureArgsSchema, call);
      if (Option.isNone(parsed)) {
        return Effect.succeed(invalidArgsOutcome(call, workspace));
      }
      return runCorpusTool(maybeCorpus, (corpus) =>
        corpus.readScripture(parsed.value),
      ).pipe(
        Effect.map((result) => ({
          steps: [
            {
              _tag: "Status",
              label: `Looking up ${parsed.value.ref}...`,
            },
          ],
          toolMessage: makeToolMessage(call.callId, result),
          workspace,
        })),
      );
    }

    case "read_work_section": {
      const parsed = decodeToolArgs(ReadWorkSectionArgsSchema, call);
      if (Option.isNone(parsed)) {
        return Effect.succeed(invalidArgsOutcome(call, workspace));
      }
      return runCorpusTool(maybeCorpus, (corpus) =>
        corpus.readWorkUnit(
          parsed.value.source,
          parsed.value.workId,
          parsed.value.unitKey,
        ),
      ).pipe(
        Effect.map((result) => ({
          steps: [
            {
              _tag: "Status",
              label: `Reading ${parsed.value.workId} › ${parsed.value.unitKey}...`,
            },
          ],
          toolMessage: makeToolMessage(call.callId, result),
          workspace,
        })),
      );
    }

    case "find_authors": {
      const parsed = decodeToolArgs(FindAuthorsArgsSchema, call);
      if (Option.isNone(parsed)) {
        return Effect.succeed(invalidArgsOutcome(call, workspace));
      }
      const label = parsed.value.name
        ? `Finding authors matching '${parsed.value.name}'...`
        : "Finding authors...";
      return runCorpusTool(maybeCorpus, (corpus) =>
        corpus.findAuthors(parsed.value),
      ).pipe(
        Effect.map((result) => ({
          steps: [{ _tag: "Status", label }],
          toolMessage: makeToolMessage(call.callId, result),
          workspace,
        })),
      );
    }

    default:
      return Effect.succeed({
        steps: [],
        toolMessage: makeToolMessage(
          call.callId,
          toolError("unknown_tool", `Unknown tool "${call.name}".`),
        ),
        workspace,
      });
  }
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
      const maybeCorpus = yield* Effect.serviceOption(CorpusService);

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

              const declaredTools = composed.tools.map(
                (name) => OPENAI_TOOLS[name],
              );
              const initialMessages = buildInitialMessages(
                input,
                composed.systemPrompt,
              );
              const initialWorkspace: TurnWorkspaceState = {
                activeWorkspaceItemId: input.session.activeWorkspaceItemId,
                note: findTargetNote(input.session),
                corpusItems: input.session.workspaceItems.filter(
                  (item): item is WorkspaceCorpusItem => item.kind === "corpus",
                ),
                newCorpusCount: 0,
              };

              const runRound = (
                round: number,
                messages: ReadonlyArray<OpenAiChatMessage>,
                toolsCalled: ReadonlyArray<string>,
                workspace: TurnWorkspaceState,
              ): Stream.Stream<AssistantTurnStep, AssistantStreamError> => {
                const accumulator: TurnAccumulator = {
                  text: "",
                  reasoningContent: "",
                  toolCalls: new Map(),
                };

                const turnStream = streamCompletionTurn({
                  client,
                  baseUrl: normalizedBaseUrl,
                  apiKey: config.apiKey,
                  model: config.model,
                  reasoningEffort,
                  messages,
                  tools: round === MAX_TOOL_ROUNDS ? [] : declaredTools,
                  accumulator,
                });

                const followUpStream = Stream.unwrap(
                  Effect.gen(function* () {
                    if (
                      accumulator.toolCalls.size === 0 ||
                      round === MAX_TOOL_ROUNDS
                    ) {
                      yield* Effect.annotateCurrentSpan({
                        "tuke.assistant.tool_rounds": round,
                        "tuke.assistant.tools_called": toolsCalled.join(","),
                      });
                      return Stream.empty;
                    }

                    const sortedCalls: ReadonlyArray<NormalizedToolCall> =
                      Array.from(accumulator.toolCalls.entries())
                        .sort(([a], [b]) => a - b)
                        .map(([idx, tc]) => ({
                          callId:
                            tc.id.length > 0 ? tc.id : `call_${round}_${idx}`,
                          name: tc.name,
                          arguments: tc.arguments,
                        }));

                    const emittedSteps: AssistantTurnStep[] = [];
                    const toolMessages: OpenAiChatMessage[] = [];
                    const nextToolsCalled = [...toolsCalled];
                    let nextWorkspace = workspace;

                    for (const call of sortedCalls) {
                      nextToolsCalled.push(call.name);
                      const outcome = yield* executeToolCall({
                        call,
                        input,
                        maybeCorpus,
                        workspace: nextWorkspace,
                      });
                      emittedSteps.push(...outcome.steps);
                      toolMessages.push(outcome.toolMessage);
                      nextWorkspace = outcome.workspace;
                    }

                    const assistantMsg: OpenAiChatMessage = {
                      role: "assistant",
                      content:
                        accumulator.text.length > 0 ? accumulator.text : null,
                      ...(accumulator.reasoningContent.length > 0
                        ? { reasoning_content: accumulator.reasoningContent }
                        : {}),
                      tool_calls: sortedCalls.map((call) => ({
                        id: call.callId,
                        type: "function",
                        function: {
                          name: call.name,
                          arguments: call.arguments,
                        },
                      })),
                    };

                    const nextMessages: ReadonlyArray<OpenAiChatMessage> = [
                      ...messages,
                      assistantMsg,
                      ...toolMessages,
                    ];

                    return Stream.fromIterable(emittedSteps).pipe(
                      Stream.concat(
                        runRound(
                          round + 1,
                          nextMessages,
                          nextToolsCalled,
                          nextWorkspace,
                        ),
                      ),
                    );
                  }),
                );

                return turnStream.pipe(Stream.concat(followUpStream));
              };

              return Stream.succeed<AssistantTurnStep>({
                _tag: "Status",
                label: "Thinking...",
              }).pipe(
                Stream.concat(
                  runRound(0, initialMessages, [], initialWorkspace),
                ),
              );
            }),
          ),
      });
    }),
  );
}
