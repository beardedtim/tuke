# Ticket 03: Wire `buildAssistantPrompt`, `together-assistant.ts` & OTel Observability

- **Epic:** [Declarative YAML Prompt Library & Type-Safe Runtime Composer (`PLAN.md`)](./PLAN.md)
- **Depends on:** [`02-prompt-composer-and-renderer.md`](./02-prompt-composer-and-renderer.md)
- **Unlocks:** Completes the YAML prompt library and runtime composition pipeline end-to-end in `services/api`.

## Goal

Replace the hardcoded `SYSTEM_PROMPT` and static tool list in `services/api/src/sessions/together-assistant.ts` with a TypeScript domain composer (`buildAssistantPrompt`), wire `PromptRegistry.layerFromDefaultDir()` into `services/api/src/routes.ts`, emit composed prompt IDs on OpenTelemetry spans, and verify full unit, mutation, and E2E coverage.

## Files in Scope

- `services/api/src/sessions/assistant-prompt.ts` (new)
- `services/api/src/sessions/together-assistant.ts`
- `services/api/src/routes.ts`
- `services/api/test/together-assistant.test.ts`

## Implementation Steps

### 1. Create domain prompt builder (`services/api/src/sessions/assistant-prompt.ts`)

Write a focused TypeScript function that owns all "when and how" logic for assistant turns:

```ts
import { Effect } from "effect";
import {
  type ComposedPrompt,
  composePrompt,
  includeWhen,
  usePrompt,
} from "../prompts/compose.ts";
import type { PromptComposeError, PromptLoadError } from "../prompts/errors.ts";
import { PromptRegistry } from "../prompts/registry.ts";
import { type AssistantTurnInput, findTargetNote } from "./assistant.ts";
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
    const isLongConversation =
      input.session.messages.length >= LONG_CONVERSATION_MIN_MESSAGES;

    return yield* composePrompt(registry, [
      usePrompt("identity"),
      usePrompt("workspace-notes"),
      includeWhen(activeNote !== undefined, () =>
        usePrompt("active-note", {
          noteTitle: activeNote!.title,
          notePreview: stripHtmlPreview(activeNote!.contentHtml),
        }),
      ),
      includeWhen(isLongConversation, usePrompt("concise-followup")),
    ]);
  });
```

_(Note: avoid non-null assertions `!` if Biome flags them — narrow `activeNote` cleanly with `activeNote ? usePrompt("active-note", { ... }) : undefined` or a small helper so `biome check --error-on-warnings` passes with zero warnings!)_

### 2. Wire `buildAssistantPrompt` into `services/api/src/sessions/together-assistant.ts`

- Remove the hardcoded `SYSTEM_PROMPT` constant.
- Map `ToolName` to OpenAI function tool definitions via a typed record:

  ```ts
  const OPENAI_TOOLS: Record<ToolName, OpenAiToolDefinition> = {
    upsert_study_note: UPSERT_STUDY_NOTE_TOOL,
  };
  ```
- Update `layerTogether(config)` signature to require `PromptRegistry` in its `R` channel:

  ```ts
  export function layerTogether(
    config: TogetherAssistantConfig,
  ): Layer.Layer<AssistantEngine, never, HttpClient.HttpClient | PromptRegistry>
  ```
- Inside `Layer.effect(AssistantEngine, Effect.gen(...))`, yield `const prompts = yield* PromptRegistry;` (alongside `HttpClient.HttpClient`).
- Inside `respond(input)`:
  - Compose the prompt via `buildAssistantPrompt(input).pipe(Effect.provideService(PromptRegistry, prompts))` inside `Stream.unwrap(Effect.gen(...))` (mapping `PromptComposeError | PromptLoadError` to `new AssistantStreamError({ message: ... })`).
  - Annotate the active span with `Effect.annotateCurrentSpan("tuke.prompt.ids", composed.promptIds.join(","))` and log at debug level so Grafana/Tempo traces show exactly which prompts were composed for each turn.
  - Pass `composed.systemPrompt` into `buildInitialMessages(input, composed.systemPrompt)`.
  - Pass `tools: composed.tools.map((name) => OPENAI_TOOLS[name])` to `streamCompletionTurn` (omit the `tools` property from the JSON payload if the array is empty).

### 3. Wire `PromptRegistry` into `services/api/src/routes.ts`

- Keep `AssistantEngineFromClient` requiring `HttpClient.HttpClient | PromptRegistry` (or provide `PromptRegistry.layerFromDefaultDir()` alongside `FetchHttpClient.layer` in `AssistantEngineLive`).
- Use `PromptRegistry.layerFromDefaultDir().pipe(Layer.orDie)` in `AssistantEngineLive`:
  - If any committed `.yaml` prompt file is broken, the API process fails fast at startup with a clear `PromptLoadError` rather than serving broken responses.
  - `ApiRoutes` keeps its `never` error channel for `HttpRouter.serve`.

### 4. Update & expand tests (`services/api/test/together-assistant.test.ts`)

- Update `runWithFakeClient` to provide `PromptRegistry.layerFromDefaultDir()` (or an optional custom `PromptRegistry` layer parameter so tests can also inject `PromptRegistry.layerMemory(...)` for error-path testing!).
- Add test cases verifying:
  1. **Default turn (empty workspace, short history):** System message sent to Together contains rendered sections from `identity` and `workspace-notes`, does **not** contain `Active Workspace Note` or `Conversation Pacing`, and attaches `upsert_study_note` in `tools`.
  2. **Active note turn:** When `session.workspaceItems` contains an active note, the system message includes the `Active Workspace Note` section with the note's title and stripped HTML preview.
  3. **Long conversation turn (≥ 6 messages):** System message includes the `Conversation Pacing` (`concise-followup`) section.
  4. **Prompt composition failure:** Injecting a broken `PromptRegistry.layerMemory([])` causes `AssistantEngine.respond` to fail cleanly with `AssistantStreamError` (never throws).
  5. **Existing `AssistantEngineFromClient` / `AssistantEngineLive` config tests:** Still pass with `PromptRegistry` wired in.

## Verification & Acceptance Checks

1. Run `task check:files -- services/api/src/sessions/assistant-prompt.ts services/api/src/sessions/together-assistant.ts services/api/src/routes.ts`.
2. Run `pnpm code-check` and confirm lint, `check:arch`, typecheck, `knip`, `jscpd` (0% clones), and Vitest all pass.
3. Verify `infra/aimock/fixtures/session-chat.json` still matches the composed prompt flow by running `task verify:e2e` (note: `aimock` matches on `userMessage` and `toolName: "upsert_study_note"`, so the study-note E2E flow and distributed Tempo trace `tuke-web → tuke-api → tuke-together-twin` should pass unchanged).
4. Follow the shared Definition of Done in [`PLAN.md`](./PLAN.md) (`tuke-verify` skill → `task verify` → `verifier` subagent).
