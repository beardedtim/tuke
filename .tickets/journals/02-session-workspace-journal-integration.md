# Ticket 02: Session Workspace Journal Integration (Single Source of Truth)

- **Epic:** [Journals (`PLAN.md`)](./PLAN.md)
- **Depends on:** [`01-journals-contract-api-and-screen.md`](./01-journals-contract-api-and-screen.md)
- **Unlocks:** [`03-assistant-journal-lifecycle-tools.md`](./03-assistant-journal-lifecycle-tools.md)

## Goal

Allow Journals to be opened, edited (title, optional subtitle, and TipTap body), and closed inside a Session's right-hand `WorkspacePaneWidget` alongside session Notes—backed by a **single source of truth** in `JournalRepository` so edits made in a session's Workspace Pane and edits made on `/journals/:journalId` stay automatically in sync.

## Files in Scope

- `packages/api-contract/index.ts` & `packages/api-contract/api-contract.test.ts`
- `services/api/src/sessions/repository.ts` & `services/api/src/sessions/handlers.ts`
- `services/api/src/routes.ts` (share a single `JournalRepository` layer across `JournalsApiHandlers` and `SessionsApiHandlers`)
- `services/api/test/sessions.test.ts`
- `packages/widgets/workspace-pane/WorkspacePaneWidget.tsx` & `WorkspacePaneWidget.test.tsx`
- `packages/widgets/conversation-pane/ConversationPaneWidget.tsx` & `ConversationPaneWidget.test.tsx`
- `packages/features/assistant-desk/AssistantDeskFeature.tsx` & `AssistantDeskFeature.test.tsx`
- `packages/features/journals-desk/JournalsDeskFeature.tsx` & `JournalsDeskFeature.test.tsx`
- `apps/web/src/screens/sessions-desk/SessionsDeskScreen.tsx` & `reducer.ts`
- `apps/web/src/screens/journals-desk/JournalsDeskScreen.tsx`
- `apps/web/e2e/full-stack.spec.ts`

## Implementation Steps

### 1. Extend `WorkspaceItem` & `SessionsApi` in `@tuke/api-contract`

1. Define `WorkspaceJournalItem`:

   ```ts
   export const WorkspaceJournalItem = Schema.Struct({
     kind: Schema.Literal("journal"),
     id: Schema.String,
     title: Schema.String,
     subtitle: Schema.NullOr(Schema.String),
     contentHtml: Schema.String,
     updatedAt: Schema.String,
   });
   ```
2. Widen `WorkspaceItem = Schema.Union([WorkspaceNoteItem, WorkspaceJournalItem])` (preserving any additional union members such as `WorkspaceCorpusItem` if Epic 3 has already landed).
3. Add session workspace endpoints to `SessionsApi`:
   - `POST /sessions/:sessionId/journals` (`openJournal`, payload `{ journalId: Schema.String }`) → `WorkspaceJournalItem`, errors `[SessionNotFoundError, JournalNotFoundError]`.
   - `DELETE /sessions/:sessionId/workspace-items/:itemId` (`closeWorkspaceItem`) → `{ removedId: Schema.String }`, errors `[SessionNotFoundError, WorkspaceItemNotFoundError]` (detaches an open journal from the session workspace without deleting the journal itself, or removes a workspace item tab).

### 2. Hydrate session workspace journals from `JournalRepository` (`services/api`)

- Inject `JournalRepository` into `SessionRepository.layerMemory`:
  - Store attached journal IDs (`attachedJournalIds: ReadonlyArray<string>`) on `StoredSession` rather than copying journal fields into session state.
  - When building `SessionDetail` (`get`, `create`, `appendUserTurn`) or `SessionSummary` (`workspaceItemCount`), hydrate each `journalId` via `JournalRepository` into a `WorkspaceJournalItem` (`kind: "journal"`), silently skipping any `journalId` whose journal was deleted globally via `DELETE /api/journals/:journalId`.
  - Deduplicate `openJournal(sessionId, journalId)`: if `journalId` is already attached to `sessionId`, focus it (`activeWorkspaceItemId = journalId`) instead of adding a duplicate tab.
- In `services/api/src/routes.ts`, build `JournalRepository.layerMemory` once via `Layer.fresh` / shared `Layer` composition so `JournalsApiHandlers` and `SessionsApiHandlers` share the exact same repository state.

### 3. Update `WorkspacePaneWidget` & `ConversationPaneWidget` (`@tuke/widgets`)

- **`WorkspacePaneWidget`:**
  - Generalize `WorkspacePaneContract` from `notes`-only to mixed `items` (`kind: "note" | "journal"`, with `subtitle: string | null` on `"journal"` items) plus `availableJournals` (`readonly { id: string; title: string; subtitle: string | null }[]`) for quick opening from the workspace header.
  - When the active item has `kind === "journal"`, pass `subtitle={activeItem.subtitle ?? ""}` and `onSubtitleChange` to `RichTextEditor` (with `titleAriaLabel="Journal title"`, `subtitleAriaLabel="Journal subtitle"`, `editorAriaLabel="Journal body"`), plus a `"View in Journals"` header action and a `"Remove from workspace"` tab/header action (`closeWorkspaceItem`).
  - When the active item has `kind === "note"`, omit `subtitle` and `onSubtitleChange` so Notes continue rendering without a subtitle field.
  - Render clear visual differentiation in workspace tabs (`NotebookGlyph` for journals vs `DocumentGlyph` for notes).
- **`ConversationPaneWidget`:**
  - Update message opened-item chips (`ConversationWorkspaceChip` with `kind: "note" | "journal"`) so chips read `"Open journal: <title>"` (with `NotebookGlyph`) or `"Open note: <title>"` (with `DocumentGlyph`).

### 4. Cross-Screen Wiring (`JournalsDeskFeature`, `AssistantDeskFeature`, `SessionsDeskScreen`, `JournalsDeskScreen`)

- On `/journals/:journalId` (`JournalsDeskFeature` + `JournalsDeskScreen`), add an `"Open in session"` action in `RichTextEditor`'s `headerActions` that flushes pending edits, attaches the journal to the most recent session (creating one via `client.sessions.create` if none exists) via `client.sessions.openJournal`, and navigates to `/sessions/:sessionId` with the workspace open and focused on that journal.
- In `SessionsDeskScreen`:
  - Route `kind === "journal"` edits (`title`, `subtitle`, `contentHtml`) to debounced `client.journals.update({ params: { journalId }, payload })` calls and `kind === "note"` edits to `client.sessions.updateNote`.
  - Support opening an existing journal into the active session workspace (`client.sessions.openJournal`), detaching a journal tab (`client.sessions.closeWorkspaceItem`), and jumping to `/journals/:journalId` (`"View in Journals"`).

### 5. Seam, Browser & Playwright E2E Tests

- `services/api/test/sessions.test.ts`: verify `openJournal` deduplication, live hydration when a journal is updated via `JournalRepository.update`, automatic pruning when a journal is deleted via `JournalRepository.remove`, and `closeWorkspaceItem` detaching without deleting the underlying journal.
- `vitest-browser-react` tests for mixed `note` + `journal` tabs in `WorkspacePaneWidget` (confirming subtitle input appears for journals and stays hidden for notes) and kind-aware chips in `ConversationPaneWidget`.
- Extend `apps/web/e2e/full-stack.spec.ts`: click `"Open in session"` from `/journals/:journalId`, edit the journal's subtitle and body inside the Session Workspace Pane, navigate back to `/journals/:journalId`, and assert the updated subtitle and body match across both screens and pass WCAG 2.1 AA audits.

## Verification & Acceptance Criteria

- `task verify` passes all static checks, diff coverage (>= 90% / >= 80%), Stryker diff mutations (>= 80%), and desktop + mobile Playwright E2E, followed by Stage 2a `walkthrough.json` and independent `verifier` `PASS` attestation.
