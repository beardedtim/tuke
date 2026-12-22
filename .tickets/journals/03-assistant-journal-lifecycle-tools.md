# Ticket 03: Assistant Full Journal Lifecycle Tools, Declarative Prompts & `aimock` Fixtures

- **Epic:** [Journals (`PLAN.md`)](./PLAN.md)
- **Depends on:** [`02-session-workspace-journal-integration.md`](./02-session-workspace-journal-integration.md)
- **Unlocks:** [`04-journals-postgres-persistence.md`](./04-journals-postgres-persistence.md)

> **GitHub CI Guardrail Reminder:** Touching `infra/aimock/fixtures/session-chat.json` modifies a protected digital-twin surface. Per [`.docs/GIT_WORKFLOW.md`](../../.docs/GIT_WORKFLOW.md), a human reviewer must apply the `allow-twin-edit` label on the pull request for GitHub Actions `policy-gate` to pass.

## Goal

Give the assistant the complete journal lifecycle (**list, read/open, create, update, and delete**) matching every action available to the human user—driven by a bounded multi-turn tool loop, live SSE workspace events (`workspace.opened`, `workspace.updated`, `workspace.removed`), declarative YAML prompts in `services/api/prompts/`, scripted fallback support, and validated `aimock` fixtures.

## Files in Scope

- `packages/api-contract/index.ts` & `packages/api-contract/api-contract.test.ts` (add `WorkspaceRemovedEvent` to `SessionStreamEvent`)
- `services/api/src/prompts/ids.ts`
- `services/api/src/prompts/schema.ts`
- `services/api/prompts/journals.yaml` (new)
- `services/api/prompts/active-journal.yaml` (new)
- `services/api/prompts/prompt.schema.json` (regenerated via `generatePromptJsonSchema()`)
- `services/api/src/sessions/assistant.ts`
- `services/api/src/sessions/assistant-prompt.ts`
- `services/api/src/sessions/together-assistant.ts`
- `services/api/src/sessions/handlers.ts`
- `services/api/src/routes.ts` (provide `JournalRepository` to `AssistantEngineLive`)
- `apps/web/src/screens/sessions-desk/reducer.ts` & `SessionsDeskScreen.tsx` (handle `workspace.removed` SSE event + live `WorkspaceJournalItem` stream updates)
- `infra/aimock/fixtures/session-chat.json` (add journal lifecycle fixture and validate with `task aimock:validate`)
- `services/api/test/prompt-registry.test.ts`
- `services/api/test/together-assistant.test.ts`
- `services/api/test/sessions.test.ts`
- `apps/web/e2e/full-stack.spec.ts`

## Implementation Steps

### 1. Add `WorkspaceRemovedEvent` to `@tuke/api-contract`

- Add `WorkspaceRemovedEvent = namedSseEvent("workspace.removed", Schema.Struct({ messageId: Schema.String, itemId: Schema.String }))` to `SessionStreamEvent` in `packages/api-contract/index.ts` so when the assistant deletes a journal mid-turn, any open workspace tab for that journal closes cleanly on the client.
- Update `sessionDeskReducer` (`apps/web/src/screens/sessions-desk/reducer.ts`) to handle `workspace.removed` by removing `itemId` from `workspaceItems`, falling back `activeWorkspaceItemId` to the next open item (or closing the workspace when no items remain), and updating `workspaceItemCount`.

### 2. Add Declarative YAML Prompts & Journal Tool Names (`services/api/prompts/`)

1. In `services/api/src/prompts/schema.ts`, extend `ToolNameSchema` with the 5 journal lifecycle tools:
   - `"list_journals"`
   - `"open_journal"`
   - `"create_journal"`
   - `"update_journal"`
   - `"delete_journal"`
2. In `services/api/src/prompts/ids.ts`, add `"journals"` and `"active-journal"` to `PROMPT_IDS`.
3. Create `services/api/prompts/journals.yaml`:
   - Declares `tools: [list_journals, open_journal, create_journal, update_journal, delete_journal]`.
   - Clear declarative guidance distinguishing session-scoped Study Notes (`upsert_study_note`) from cross-session personal Journals (which support a `title`, an optional `subtitle`, and rich HTML `contentHtml`).
   - Rules: call `list_journals` first when the user refers to an existing journal by topic/title and its `journalId` is not already in active context; call `open_journal` to read a journal's full HTML and open it in the user's workspace; call `create_journal` / `update_journal` to draft or revise title, optional subtitle, and HTML content; call `delete_journal` only when the user clearly asks to delete a specific journal.
4. Create `services/api/prompts/active-journal.yaml` (`vars: { journalId: { required: true }, journalTitle: { required: true }, journalSubtitle: { default: "none" }, journalPreview: { required: true } }`) and compose both in `buildAssistantPrompt` (`assistant-prompt.ts`).
5. Regenerate `services/api/prompts/prompt.schema.json` via `generatePromptJsonSchema()`.

### 3. Implement Multi-Turn Journal Tool Execution (`together-assistant.ts`, `assistant.ts`, `handlers.ts`)

- Extend `AssistantTurnStep` in `assistant.ts` with:
  - `OpenWorkspaceItem` (`{ readonly _tag: "OpenWorkspaceItem"; readonly item: WorkspaceItem }`) / `UpdateWorkspaceItem` (`{ readonly _tag: "UpdateWorkspaceItem"; readonly item: WorkspaceItem }`) — or dedicated `OpenJournal` / `UpdateJournal` / `RemoveWorkspaceItem` steps mapped in `SessionsApiHandlers` to `workspace.opened`, `workspace.updated`, and `workspace.removed` SSE events (and updating `SessionRepository` attached journal IDs + `openedItemIds` on `SessionMessage`).
- Upgrade `together-assistant.ts` to a bounded multi-turn tool loop (`MAX_TOOL_ROUNDS = 5`; if `corpus-api-and-assistant` Ticket `02` has already landed, plug into its existing loop rather than duplicating it):
  - **`list_journals` (`{}`):** Emits `Status("Checking your journals...")`, calls `JournalRepository.list()`, and returns `{ journals }` JSON to the model.
  - **`open_journal` (`{ journalId }`):** Emits `Status("Opening journal in workspace...")`, calls `JournalRepository.get(journalId)`, attaches it to the active session, emits `workspace.opened`, and returns full `{ journal }` (`id`, `title`, `subtitle`, `contentHtml`, `updatedAt`) to the model.
  - **`create_journal` (`{ title, subtitle?, contentHtml }`):** Emits `Status("Creating journal in workspace...")`, calls `JournalRepository.create(...)`, attaches it to the active session, emits `workspace.opened`, and returns `{ status: "created", journal }`.
  - **`update_journal` (`{ journalId, title?, subtitle?, contentHtml? }`):** Emits `Status("Updating journal...")`, calls `JournalRepository.update(...)`, attaches/focuses if not yet open (`workspace.opened` or `workspace.updated`), and returns `{ status: "updated", journal }`.
  - **`delete_journal` (`{ journalId }`):** Emits `Status("Deleting journal...")`, calls `JournalRepository.remove(journalId)`, detaches `journalId` from the session, emits `workspace.removed`, and returns `{ status: "deleted", deletedId }`.
  - **Recoverable tool errors:** Decode tool arguments with Effect `Schema` and catch `JournalNotFoundError` / decode failures inside tool execution as structured JSON tool results (`{ error: { code: "not_found" | "invalid_arguments", message } }`) so the model can recover gracefully instead of aborting the user's SSE stream.
- Extend `AssistantEngine.layerScripted` (`assistant.ts`) with a deterministic `"journal"` prompt branch so scripted mode can also open/update a journal during local non-LLM testing.

### 4. `aimock` Fixtures & Full-Stack Verification

- Add deterministic multi-turn journal fixtures to `infra/aimock/fixtures/session-chat.json` (e.g., creating/opening a journal with a title + subtitle, and listing/updating or deleting a journal) while keeping existing `"Psalm 23"` study-note fixtures untouched, and run `task aimock:validate`.
- Add unit tests in `services/api/test/together-assistant.test.ts` covering all 5 tools, multi-round `list_journals → open_journal → update_journal` chains, `delete_journal` emitting `workspace.removed`, recoverable `JournalNotFoundError` tool responses, and `MAX_TOOL_ROUNDS` termination.
- Extend `apps/web/e2e/full-stack.spec.ts` to prompt `tuke` in chat to create/open a journal with a subtitle, verify it streams live into the Workspace Pane with `"Open journal: …"` chip in the conversation, and verify it also appears on `/journals`.

## Verification & Acceptance Criteria

- `task aimock:validate` and `prompt-registry.test.ts` pass with zero schema drift or `jscpd` duplication.
- `task verify` passes all static checks, diff coverage (>= 90% / >= 80%), Stryker diff mutations (>= 80%), and desktop + mobile Playwright E2E + LGTM trace/log checks, followed by Stage 2a `walkthrough.json` and independent `verifier` `PASS` attestation.
