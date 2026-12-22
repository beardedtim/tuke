# Ticket 01: Subtitle `RichTextEditor`, `JournalsApi` (`layerMemory`), Primary Sidebar Nav Switcher & `/journals` Screen

- **Epic:** [Journals (`PLAN.md`)](./PLAN.md)
- **Depends on:** None
- **Unlocks:** [`02-session-workspace-journal-integration.md`](./02-session-workspace-journal-integration.md)

## Goal

Deliver the standalone full-CRUD Journals vertical slice end to end:

1. Extend `@tuke/components` `RichTextEditor` with optional subtitle editing and header actions, plus a domain-agnostic responsive sidebar layout with a primary navigation switcher so features share chrome without `jscpd` duplication.
2. Define `JournalsApi` (`list`, `get`, `create`, `update`, `remove`) and schemas in `@tuke/api-contract` and implement `JournalRepository` (`layerMemory` fake/seeded hexagonal layer) + `JournalsApiHandlers` in `services/api`.
3. Build `JournalListWidget` (`@tuke/widgets`), `JournalsDeskFeature` (`@tuke/features`), primary `Sessions` | `Journals` sidebar switching in both `AssistantDeskFeature` and `JournalsDeskFeature`, and `JournalsDeskScreen` (`/journals`, `/journals/:journalId`) in `apps/web` with `300ms` debounced autosave and full Playwright desktop + mobile verification.

## Files in Scope

- `packages/api-contract/index.ts` & `packages/api-contract/api-contract.test.ts`
- `services/api/src/journals/repository.ts` (new)
- `services/api/src/journals/seed-journals.json` (new)
- `services/api/src/journals/handlers.ts` (new)
- `services/api/src/sessions/repository.ts` (extract/share `stripHtmlPreview` if needed to avoid `jscpd` duplication)
- `services/api/src/routes.ts` (mount `JournalsApiHandlers` with `JournalRepository.layerMemory`)
- `services/api/test/journals.test.ts` (new)
- `packages/components/icons/Icons.tsx` & `Icons.test.tsx` (add `NotebookGlyph`, `TrashGlyph`)
- `packages/components/rich-text-editor/RichTextEditor.tsx` & `RichTextEditor.test.tsx` (optional `subtitle` + `headerActions`)
- `packages/components/sidebar-layout/SidebarLayout.tsx` & `SidebarLayout.test.tsx` (new — domain-agnostic desktop sidebar + mobile drawer + primary nav switcher + footer slot)
- `packages/components/index.ts`
- `packages/widgets/journal-list/JournalListWidget.tsx` & `JournalListWidget.test.tsx` (new)
- `packages/widgets/index.ts`
- `packages/features/journals-desk/JournalsDeskFeature.tsx` & `JournalsDeskFeature.test.tsx` (new)
- `packages/features/assistant-desk/AssistantDeskFeature.tsx` & `AssistantDeskFeature.test.tsx` (adopt `SidebarLayout` + add `openJournals` primary nav item)
- `packages/features/index.ts`
- `apps/web/src/routes.tsx` (add `/journals/:journalId` and `/journals` + `buildJournalPath`)
- `apps/web/src/screens/journals-desk/JournalsDeskScreen.tsx`, `reducer.ts`, `JournalsDeskScreen.test.tsx` (new)
- `apps/web/src/screens/sessions-desk/SessionsDeskScreen.tsx` & `formatters.ts` (wire `openJournals`, share relative-time / debounce helpers outside `screens/*` if needed for zero `jscpd` duplication)
- `apps/web/src/App.test.tsx`
- `apps/web/e2e/full-stack.spec.ts`

## Implementation Steps

### 1. Define `JournalsApi` in `@tuke/api-contract` (`packages/api-contract/index.ts`)

1. Define journal wire schemas:
   - `JournalSummary = Schema.Struct({ id: Schema.String, title: Schema.String, subtitle: Schema.NullOr(Schema.String), preview: Schema.String, createdAt: Schema.String, updatedAt: Schema.String })`
   - `JournalDetail = Schema.Struct({ id: Schema.String, title: Schema.String, subtitle: Schema.NullOr(Schema.String), contentHtml: Schema.String, createdAt: Schema.String, updatedAt: Schema.String })`
   - `JournalListResponse = Schema.Struct({ journals: Schema.Array(JournalSummary) })`
   - `CreateJournalPayload = Schema.Struct({ title: Schema.optionalKey(Schema.String), subtitle: Schema.optionalKey(Schema.NullOr(Schema.String)), contentHtml: Schema.optionalKey(Schema.String) })`
   - `UpdateJournalPayload = Schema.Struct({ title: Schema.optionalKey(Schema.String), subtitle: Schema.optionalKey(Schema.NullOr(Schema.String)), contentHtml: Schema.optionalKey(Schema.String) })`
   - `DeleteJournalResponse = Schema.Struct({ deletedId: Schema.String })`
   - `JournalNotFoundError` (`Schema.TaggedError` with `{ journalId: Schema.String, message: Schema.String }` and `{ httpApiStatus: 404 }`)
2. Define `JournalsApi = HttpApiGroup.make("journals").prefix("/api")`:
   - `GET /journals` (`list`) → `JournalListResponse`
   - `POST /journals` (`create`, payload `CreateJournalPayload`) → `JournalDetail` (`201`)
   - `GET /journals/:journalId` (`get`) → `JournalDetail`, error `JournalNotFoundError`
   - `PATCH /journals/:journalId` (`update`, payload `UpdateJournalPayload`) → `JournalDetail`, error `JournalNotFoundError`
   - `DELETE /journals/:journalId` (`remove`) → `DeleteJournalResponse`, error `JournalNotFoundError`
3. Register `.add(JournalsApi)` on `Api`.

### 2. Implement `JournalRepository` (`layerMemory`) & `JournalsApiHandlers` (`services/api`)

- Declare `JournalRepository` as an Effect `Context.Service` port (`"tuke/api/JournalRepository"`) with `list`, `get`, `create`, `update`, `remove`, and `nextIdentifier`.
- Normalization rules:
  - Blank or omitted `title` defaults to `"Untitled journal"`.
  - `subtitle`: `undefined` on `update` leaves existing `subtitle` unchanged; `null` or empty/whitespace-only string normalizes to `null`; non-empty string is trimmed.
  - `list()` sorts most-recently-updated first (`updatedAt` descending).
- Provide `JournalRepository.layerMemory` seeded from `seed-journals.json` (include 2 realistic entries—one with a subtitle and one with `subtitle: null`—so both states are covered in dev and E2E).
- Wire `JournalsApiHandlers` into `ApiRoutes` in `services/api/src/routes.ts` using a shared `JournalRepository` layer scope (preparing cleanly for Ticket `02` where `SessionsApiHandlers` and `JournalsApiHandlers` share the same `JournalRepository` instance).

### 3. Extend `RichTextEditor` & extract domain-agnostic `SidebarLayout` (`@tuke/components`)

- Check Chakra UI v3 docs via the `chakra-ui` MCP server first, and keep `@tuke/components` 100% free of domain terms (`journal`, `session`, `note`, `assistant`):
  - **`RichTextEditor`:**
    - Add optional `subtitle?: string`, `onSubtitleChange?: (nextSubtitle: string) => void`, `subtitlePlaceholder?: string` (default `"Add a subtitle (optional)..."`), `subtitleAriaLabel?: string` (default `"Document subtitle"`), and `headerActions?: ReactNode`.
    - When `subtitle !== undefined || onSubtitleChange !== undefined`, render a secondary flushed `<Input>` directly below the title input (`fontSize="sm"`, `color="fg.muted"`) inside the editor header. When omitted (as in existing Notes), render the exact single-input header so Notes UX is unchanged.
  - **`SidebarLayout`:**
    - Encapsulate the responsive `1024px` desktop `276px` left sidebar + mobile `Drawer.Root` chrome, brand status bar (`brandTitle`, `ThemeToggleButton`), primary navigation switcher (`navItems: readonly { id: string; label: string; icon?: ReactNode; isActive: boolean; onSelect: () => void }[]`), scrollable sidebar body slot, footer action slot (`footerLabel`, `onFooterAction`), main pane slot, and optional right-hand aside/drawer slot.

### 4. Build `JournalListWidget`, `JournalsDeskFeature` & update `AssistantDeskFeature`

- **`JournalListWidget` (`packages/widgets/journal-list/JournalListWidget.tsx`):**
  - Export the 6 `JournalList*` Context Contract symbols (`JournalListContract`, `JournalListContext`, `useJournalList`, `JournalListActions`, `JournalListActionsContext`, `useJournalListActions`) with exact missing-provider error messages.
  - Render `"New journal"` button (`PlusGlyph`), loading state, empty state, and selectable journal cards showing `title`, optional `subtitle` line when non-null, `preview`, and `updatedLabel` (`aria-current="true"` on the active item).
- **`JournalsDeskFeature` (`packages/features/journals-desk/JournalsDeskFeature.tsx`):**
  - Export the 6 `JournalsDesk*` Context Contract symbols (`journals`, `activeJournal`, `isLoading`, `isCreating`, `isDeleting`, `saveState`, `errorMessage`; actions: `selectJournal`, `createJournal`, `updateJournalTitle`, `updateJournalSubtitle`, `updateJournalContent`, `deleteJournal`, `openSessions`, `openAdmin`).
  - Provide `JournalListContext` and `JournalListActionsContext` via `useStableActions`.
  - Render `SidebarLayout` with primary nav switcher (`Sessions` | `Journals`, `Journals` active), `JournalListWidget` in the sidebar, `"System health"` in the footer, and `RichTextEditor` (with subtitle enabled + `"Delete"` action button in `headerActions`) or an empty-state card (`"Create journal"`) in the main pane.
- **`AssistantDeskFeature` (`packages/features/assistant-desk/AssistantDeskFeature.tsx`):**
  - Refactor onto `SidebarLayout` and add `openJournals: () => void` to `AssistantDeskActions` so the top of the left sidebar (desktop & mobile drawer) renders the identical `Sessions` | `Journals` primary switcher (`Sessions` active).

### 5. Wire `JournalsDeskScreen` & `/journals` routes (`apps/web`)

- Add `/journals/:journalId` and `/journals` routes + `buildJournalPath(journalId)` in `apps/web/src/routes.tsx`.
- Build `JournalsDeskScreen` + `journalsDeskReducer` mirroring `SessionsDeskScreen`'s Effect `ApiClient` patterns:
  - Bootstrap `client.journals.list()` and load `routeJournalId` (or most recent journal), syncing the URL with `setLocation`.
  - Optimistic title, subtitle, and content updates with `300ms` debounced `client.journals.update` patches and flush-on-unmount/navigation.
  - `createJournal` (`client.journals.create`) and `deleteJournal` (`client.journals.remove`, navigating cleanly to the next most-recent journal or `/journals` when empty).
- Update `SessionsDeskScreen` to implement `openJournals` (aborting active streams, flushing pending note edits, and navigating to `/journals`).

### 6. Unit, Browser & Full-Stack Playwright E2E Tests

- `@effect/vitest` tests in `packages/api-contract/api-contract.test.ts` and `services/api/test/journals.test.ts` (list order, create defaults, subtitle trim/`null` clearing, update, delete, and `404` `JournalNotFoundError` via `Effect.flip`).
- `vitest-browser-react` tests for `RichTextEditor` (with and without `subtitle`), `SidebarLayout`, `JournalListWidget` (including missing-provider throws), `JournalsDeskFeature`, and `AssistantDeskFeature`.
- Extend `apps/web/e2e/full-stack.spec.ts` (desktop + mobile Pixel 7): switch from Sessions → Journals via the sidebar switcher, create a journal, edit its title, optional subtitle, and TipTap rich-text body, reload to verify persistence, delete a journal, and run `@axe-core/playwright` WCAG 2.1 AA audits in light and dark themes.

## Verification & Acceptance Criteria

- `pnpm check:arch` and `pnpm code-check` pass with zero `jscpd` duplication and zero domain leaks in `@tuke/components`.
- `task verify` passes every gate (diff coverage >= 90% / >= 80%, Stryker diff mutations >= 80%, desktop + mobile Playwright + LGTM telemetry), followed by Stage 2a `walkthrough.json` and independent `verifier` `PASS` attestation.
