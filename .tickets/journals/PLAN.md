# Epic: Journals — Dedicated `/journals` Screen, Workspace Integration & Assistant Lifecycle

- **Recommended Branch:** `feat/journals`
- **Unlocks:** Cross-session personal journals with title, optional subtitle, shared TipTap editing, session workspace integration, full assistant CRUD tools, and ParadeDB/Postgres persistence

## Context & Goal

Add **Journals** as a first-class, cross-session entity in `tuke` while strictly honoring every hexagonal layer and Context Contract rule in [`.docs/ARCHITECTURE.md`](../../.docs/ARCHITECTURE.md):

1. **Rich-Text Editor with Optional Subtitle (`@tuke/components`):**
   - Reuse `RichTextEditor` (`packages/components/rich-text-editor/RichTextEditor.tsx`) across both session Notes and Journals by adding optional, domain-agnostic subtitle props (`subtitle`, `onSubtitleChange`, `subtitlePlaceholder`, `subtitleAriaLabel`) and an optional `headerActions` slot. Notes omit `subtitle` and keep their single-field header; Journals enable `subtitle` right beneath the title.
2. **Primary Sidebar Navigation & `/journals` Screen (`@tuke/features` & `apps/web`):**
   - Extract domain-agnostic responsive sidebar chrome into `@tuke/components` (avoiding `jscpd` duplication across features) with a primary navigation switcher (`Sessions` | `Journals`) at the top of the left sidebar (desktop column + mobile drawer) and `System health` in the footer.
   - Deliver a dedicated `/journals` (`/journals/:journalId`) screen supporting the full human journal lifecycle: **create, list, read/open, edit (title, optional subtitle, rich-text body with `300ms` debounced autosave), and delete**.
3. **Shared Session Workspace Pane (`WorkspaceJournalItem`):**
   - Extend `WorkspaceItem` in `@tuke/api-contract` with `WorkspaceJournalItem` (`kind: "journal"`). Sessions store open journal references hydrated from `JournalRepository` (single source of truth) so edits in `/journals` and in a session's right-hand `WorkspacePaneWidget` always read and mutate the same underlying journal.
4. **Full Assistant Lifecycle & Hexagonal Persistence (`services/api`):**
   - Give the assistant the same full journal lifecycle as the human user (`list_journals`, `open_journal`, `create_journal`, `update_journal`, `delete_journal`) backed by declarative YAML prompts and `aimock` fixtures.
   - Define `JournalRepository` as an Effect `Context.Service` port shipping first with `JournalRepository.layerMemory` (required hexagonal fake/seeded layer for fast unit/seam tests and `dev:mock`), followed by `JournalRepository.layerPg` (`@effect/sql-pg` / ParadeDB) verified against a shared repository contract test suite.

```text
apps/web
  ├── screens/journals-desk/JournalsDeskScreen.tsx ──▶ JournalsDeskFeature ─┬─▶ JournalListWidget
  │                                                                         └─▶ RichTextEditor (title + optional subtitle)
  └── screens/sessions-desk/SessionsDeskScreen.tsx ──▶ AssistantDeskFeature ──▶ WorkspacePaneWidget (Notes + Journals)
                                                              │
                                                  HTTP / SSE (@tuke/api-contract)
                                                              ▼
                                                  services/api (Routes)
                                                    ├── JournalsApiHandlers ──▶ JournalRepository (layerMemory / layerPg)
                                                    └── SessionsApiHandlers
                                                          ├── SessionRepository (hydrates open journal IDs via JournalRepository)
                                                          └── AssistantEngine (list / open / create / update / delete journal tools)
```

---

## Ticket Index & Execution Order

Execute and verify these tickets sequentially (`01 → 02 → 03 → 04`) so `task verify` passes cleanly after every slice:

| Order | Ticket                                                                                         | Summary                                                                                                                                                                                                                                                                                                                                                                           | Primary Surface                                                                                                                                                 |
| :---: | :--------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | [`01-journals-contract-api-and-screen.md`](./01-journals-contract-api-and-screen.md)           | Extend `RichTextEditor` with optional subtitle + extract domain-agnostic sidebar layout & nav switcher in `@tuke/components`; define `JournalsApi` in `@tuke/api-contract`; implement `JournalRepository.layerMemory` & `JournalsApiHandlers`; build `JournalListWidget`, `JournalsDeskFeature`, `/journals` routes/screen, and primary `Sessions` / `Journals` sidebar switcher. | `packages/api-contract/**`, `packages/components/**`, `packages/widgets/**`, `packages/features/**`, `apps/web/**`, `services/api/**`                           |
| **2** | [`02-session-workspace-journal-integration.md`](./02-session-workspace-journal-integration.md) | Add `WorkspaceJournalItem` (`kind: "journal"`) and session journal attach/close endpoints; hydrate session workspace journals from `JournalRepository`; update `WorkspacePaneWidget`, `ConversationPaneWidget`, `AssistantDeskFeature`, `SessionsDeskScreen`, and `JournalsDeskScreen` (`"Open in session"` / `"View in Journals"`).                                              | `packages/api-contract/**`, `packages/widgets/**`, `packages/features/**`, `apps/web/**`, `services/api/src/sessions/**`                                        |
| **3** | [`03-assistant-journal-lifecycle-tools.md`](./03-assistant-journal-lifecycle-tools.md)         | Generalize `together-assistant.ts` for multi-step tool turns (if not already landed via `corpus-api-and-assistant`); add `list_journals`, `open_journal`, `create_journal`, `update_journal`, and `delete_journal` tools, `workspace.removed` SSE event, declarative YAML prompts (`journals.yaml`, `active-journal.yaml`), scripted fallback, and `aimock` fixtures.             | `packages/api-contract/**`, `services/api/prompts/**`, `services/api/src/prompts/**`, `services/api/src/sessions/**`, `infra/aimock/fixtures/**`, `apps/web/**` |
| **4** | [`04-journals-postgres-persistence.md`](./04-journals-postgres-persistence.md)                 | Add idempotent Postgres migration (`journals` table), implement `JournalRepository.layerPg` via `SqlClient.SqlClient`, run a shared behavioral contract suite against both `layerMemory` and `layerPg`, and wire `layerPg` into production `ApiRoutes`.                                                                                                                           | `services/api/src/journals/**`, `services/api/src/routes.ts`, `services/api/test/**`, `apps/web/e2e/**`                                                         |

---

## Shared Guardrails for Every Agent Implementing a Ticket

Before starting any ticket in this folder, read `AGENTS.md`, `.docs/ARCHITECTURE.md`, `.docs/GIT_WORKFLOW.md`, and `.docs/VERIFICATION.md` (do **not** load the `antislop` or `antislop-copywriting` skills for this technical work):

1. **Check latest package docs first:** Query `get_component_props` / `get_component_example` on the `chakra-ui` MCP server before using Chakra UI v3 (`@chakra-ui/react@3.38.0`) compound components, and check `node_modules` docs for Effect (`effect`, `effect/http-api`, `@effect/sql`) and TipTap (`@tiptap/react`).
2. **Strict layer & Context Contract enforcement (`pnpm check:arch`):**
   - **`@tuke/api-contract` purity:** Single entry (`index.ts`), `effect` imports only.
   - **`@tuke/components` MUST BE 100% DOMAIN-AGNOSTIC:** Zero React context (`createContext` / `useContext`) and zero domain vocabulary (`journal`, `session`, `note`, `assistant`, `scripture`, `passage`). Use generic names (`RichTextEditor` with `subtitle`, `SidebarLayout` / `SidebarNavSwitch`, `NotebookGlyph`, `TrashGlyph`).
   - **Intra-layer isolation:** Widgets never import other widgets; features never import other features; screens never import other screens.
   - **Exact 6-export Context Contract shape:** Stateful widgets and features export `XxxContract`, `XxxContext`, `useXxx`, `XxxActions`, `XxxActionsContext`, and `useXxxActions` with `null` defaults, exact missing-provider throw messages, and `useStableActions` on all production providers.
   - **Effect error channel in `services/`:** Never `throw` in `services/api/src/**`; model expected failures (`JournalNotFoundError`, SQL errors) in the Effect error channel (`E`).
3. **Zero copy-paste (`jscpd`):** `tuke` enforces a zero-duplication threshold across packages and services. Share domain-agnostic layout primitives in `@tuke/components`, client debounce/formatting helpers in `apps/web/src/lib/` (or screen-shared app modules outside `src/screens/*`), and server text utilities (such as `stripHtmlPreview`) across repositories in `services/api/src/`.
4. **Protected CI surfaces (`.docs/GIT_WORKFLOW.md`):** Note `.github/CODEOWNERS` review requirements on shared layers (`packages/api-contract`, `packages/components`, `packages/widgets`), and remember that Ticket `03` touches `infra/aimock/fixtures/session-chat.json`, which requires a human reviewer to apply the `allow-twin-edit` label on the GitHub PR.
5. **Definition of Done:** Load `tuke-verify` and complete `.docs/VERIFICATION.md` (`task verify` + inspect desktop & mobile light/dark screenshots + Stage 2a `walkthrough.json` + independent `verifier` `PASS` attestation) before committing.
