import { Effect } from "effect";
import {
  type ComposedPrompt,
  composePrompt,
  includeWhen,
  usePrompt,
} from "../prompts/compose.ts";
import type { PromptComposeError, PromptLoadError } from "../prompts/errors.ts";
import { PromptRegistry } from "../prompts/registry.ts";
import {
  type AssistantTurnInput,
  findTargetCorpusItem,
  findTargetNote,
} from "./assistant.ts";
import { stripHtmlPreview } from "./repository.ts";

const LONG_CONVERSATION_MIN_MESSAGES = 6;

export const buildAssistantPrompt = (
  input: AssistantTurnInput,
): Effect.Effect<
  ComposedPrompt,
  PromptComposeError | PromptLoadError,
  PromptRegistry
> =>
  Effect.gen(function* () {
    const registry = yield* PromptRegistry;
    const activeNote = findTargetNote(input.session);
    const activeCorpus = findTargetCorpusItem(input.session);
    const isLongConversation =
      input.session.messages.length >= LONG_CONVERSATION_MIN_MESSAGES;

    return yield* composePrompt(registry, [
      usePrompt("identity"),
      usePrompt("workspace-notes"),
      usePrompt("corpus-research"),
      activeNote
        ? usePrompt("active-note", {
            noteTitle: activeNote.title,
            notePreview: stripHtmlPreview(activeNote.contentHtml),
          })
        : undefined,
      activeCorpus
        ? usePrompt("active-corpus-item", {
            itemTitle: activeCorpus.title,
            itemSubtitle: activeCorpus.subtitle,
          })
        : undefined,
      includeWhen(isLongConversation, usePrompt("concise-followup")),
    ]);
  });
