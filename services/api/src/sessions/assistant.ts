import type {
  AssistantStreamError,
  SessionDetail,
  WorkspaceCorpusItem,
  WorkspaceCorpusTarget,
  WorkspaceNoteItem,
} from "@tuke/api-contract";
import { Context, Duration, Effect, Layer, Schema, Stream } from "effect";
import rawTemplates from "./script-templates.json" with { type: "json" };

const ScriptTemplatesSchema = Schema.Struct({
  updateConcreteStep: Schema.String,
  updateClosingReply: Schema.String,
  newObservations: Schema.String,
  newPracticeSection: Schema.String,
  newClosingReply: Schema.String,
  chatClosingHint: Schema.String,
});

type ScriptTemplates = typeof ScriptTemplatesSchema.Type;

export type AssistantTurnStep =
  | { readonly _tag: "Status"; readonly label: string }
  | { readonly _tag: "Delta"; readonly delta: string }
  | {
      readonly _tag: "OpenNote";
      readonly noteId: string;
      readonly title: string;
      readonly contentHtml: string;
    }
  | {
      readonly _tag: "UpdateNote";
      readonly noteId: string;
      readonly title: string;
      readonly contentHtml: string;
    }
  | {
      readonly _tag: "OpenCorpusItem";
      readonly itemId: string;
      readonly title: string;
      readonly subtitle: string;
      readonly target: WorkspaceCorpusTarget;
    }
  | {
      readonly _tag: "UpdateCorpusItem";
      readonly itemId: string;
      readonly title: string;
      readonly subtitle: string;
      readonly target: WorkspaceCorpusTarget;
    };

export interface AssistantTurnInput {
  readonly session: SessionDetail;
  readonly prompt: string;
  readonly nextNoteId: string;
  readonly nextCorpusItemId?: string;
}

export interface AssistantEngineService {
  readonly respond: (
    input: AssistantTurnInput,
  ) => Stream.Stream<AssistantTurnStep, AssistantStreamError>;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function extractTopicLabel(prompt: string): string {
  const cleaned = prompt
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/[.?!]+$/u, "");
  if (cleaned.length <= 42) {
    return cleaned;
  }
  return `${cleaned.slice(0, 39).trimEnd()}...`;
}

export function chunkTextToDeltas(
  text: string,
): ReadonlyArray<AssistantTurnStep> {
  const tokens = text.match(/\S+\s*/gu) ?? [text];
  const steps: AssistantTurnStep[] = [];
  for (let i = 0; i < tokens.length; i += 3) {
    steps.push({
      _tag: "Delta",
      delta: tokens.slice(i, i + 3).join(""),
    });
  }
  return steps;
}

export function findTargetNote(
  session: SessionDetail,
): WorkspaceNoteItem | undefined {
  if (session.activeWorkspaceItemId) {
    const active = session.workspaceItems.find(
      (item): item is WorkspaceNoteItem =>
        item.id === session.activeWorkspaceItemId && item.kind === "note",
    );
    if (active) {
      return active;
    }
  }
  return session.workspaceItems.find(
    (item): item is WorkspaceNoteItem => item.kind === "note",
  );
}

export function findTargetCorpusItem(
  session: SessionDetail,
): WorkspaceCorpusItem | undefined {
  if (!session.activeWorkspaceItemId) {
    return undefined;
  }
  return session.workspaceItems.find(
    (item): item is WorkspaceCorpusItem =>
      item.id === session.activeWorkspaceItemId && item.kind === "corpus",
  );
}

function buildScriptSteps(
  input: AssistantTurnInput,
  templates: ScriptTemplates,
): ReadonlyArray<AssistantTurnStep> {
  const { session, prompt, nextNoteId } = input;
  const topic = extractTopicLabel(prompt);
  const safeTopic = escapeHtml(topic);
  const existingNote = findTargetNote(session);

  const wantsUpdate =
    existingNote !== undefined &&
    /\b(add|append|update|expand|refine|question|practice)\b/iu.test(prompt);

  if (wantsUpdate && existingNote) {
    const appendedHtml =
      `${existingNote.contentHtml}` +
      `<h3>Added Reflection: ${safeTopic}</h3>` +
      `<ul><li><strong>Prompted focus:</strong> ${escapeHtml(prompt.trim())}</li>` +
      templates.updateConcreteStep;

    const noteStep: AssistantTurnStep =
      session.activeWorkspaceItemId !== existingNote.id
        ? {
            _tag: "OpenNote",
            noteId: existingNote.id,
            title: existingNote.title,
            contentHtml: appendedHtml,
          }
        : {
            _tag: "UpdateNote",
            noteId: existingNote.id,
            title: existingNote.title,
            contentHtml: appendedHtml,
          };

    return [
      { _tag: "Status", label: `Updating "${existingNote.title}"...` },
      ...chunkTextToDeltas(
        `I added a new reflection section to "${existingNote.title}" in your workspace. `,
      ),
      noteStep,
      ...chunkTextToDeltas(templates.updateClosingReply),
    ];
  }

  const wantsNewNote =
    session.workspaceItems.length === 0 ||
    /\b(note|draft|outline|study|passage|scripture|psalm|john|matthew|romans|plan|goal|habit)\b/iu.test(
      prompt,
    );

  if (wantsNewNote) {
    const noteTitle = `Study Note: ${topic}`;
    const initialHtml =
      `<h2>${safeTopic}</h2>` +
      `<p>Working notes opened from your prompt: <em>${escapeHtml(prompt.trim())}</em></p>` +
      templates.newObservations;

    const completedHtml = `${initialHtml}${templates.newPracticeSection}`;

    return [
      { _tag: "Status", label: "Opening study note in workspace..." },
      ...chunkTextToDeltas(
        `Let's look closely at "${topic}". I am opening an editable study note in the workspace on the right. `,
      ),
      {
        _tag: "OpenNote",
        noteId: nextNoteId,
        title: noteTitle,
        contentHtml: initialHtml,
      },
      { _tag: "Status", label: "Adding practice outline to workspace note..." },
      ...chunkTextToDeltas(templates.newClosingReply),
      {
        _tag: "UpdateNote",
        noteId: nextNoteId,
        title: noteTitle,
        contentHtml: completedHtml,
      },
    ];
  }

  const noteHint = existingNote
    ? ` Your "${existingNote.title}" note remains available in the workspace.`
    : "";

  return [
    { _tag: "Status", label: "Considering your prompt..." },
    ...chunkTextToDeltas(
      `Regarding "${topic}": faithful growth comes from one repeatable step.${noteHint} ${templates.chatClosingHint}`,
    ),
  ];
}

export interface ScriptedAssistantOptions {
  readonly chunkDelay?: Duration.Input;
}

export class AssistantEngine extends Context.Service<
  AssistantEngine,
  AssistantEngineService
>()("tuke/api/AssistantEngine") {
  static layerScripted(
    options?: ScriptedAssistantOptions,
  ): Layer.Layer<AssistantEngine> {
    const delay = Duration.fromInputUnsafe(options?.chunkDelay ?? "18 millis");
    const delayMs = Duration.toMillis(delay);

    return Layer.effect(
      AssistantEngine,
      Effect.gen(function* () {
        const templates = yield* Schema.decodeUnknownEffect(
          ScriptTemplatesSchema,
        )(rawTemplates).pipe(Effect.orDie);

        return AssistantEngine.of({
          respond: (input) =>
            Stream.fromIterable(buildScriptSteps(input, templates)).pipe(
              delayMs > 0 ? Stream.tap(() => Effect.sleep(delay)) : (s) => s,
            ),
        });
      }),
    );
  }
}
