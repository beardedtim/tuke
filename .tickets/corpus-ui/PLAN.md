# Epic 4: Corpus Reading & Searching UI — Workspace Reader Pane & `/library` Screen

- **Recommended Branch:** `feat/corpus-ui`
- **Depends on:** [`../corpus-api-and-assistant/PLAN.md`](../corpus-api-and-assistant/PLAN.md)
- **Unlocks:** Full end-to-end theological reading, searching, and workspace quotation in `apps/web`

## Context & Goal

Deliver both user-approved corpus UI surfaces in `@tuke/app-web` while strictly obeying every layer boundary in [`.docs/ARCHITECTURE.md`](../../.docs/ARCHITECTURE.md):

1. **Workspace Pane Corpus Reader (`SessionsDeskScreen` / `AssistantDeskFeature` / `WorkspacePaneWidget`):**
   - Renders `WorkspaceCorpusItem` tabs alongside editable TipTap `WorkspaceNoteItem` tabs in the right-hand Workspace Pane (and full-screen mobile drawer).
   - Supports full chapter/section reading (headings, paragraphs, poetry indentation, inline footnotes, parallel Bible translation switcher, OpenBible cross-references, citing Christian classics, prev/next chapter or section navigation) and a one-click **"Quote into note"** action that inserts a formatted blockquote + citation into the active study note (creating one if needed).
2. **Dedicated `/library` Reading & Searching Screen (`CorpusLibraryScreen` / `CorpusLibraryFeature`):**
   - Reachable from the sidebar navigation on desktop and mobile drawer, with shareable deep-link URLs (`/library`, `/library/bible/:translation/:book/:chapter`, `/library/:source/:workId`, `/library/:source/:workId/:unitKey`).
   - Pairs faceted multi-source search (`ccel`, `bible`, `sefaria`, `pseudepigrapha` with per-source filters for `author`, `era`, `tradition`, `translation`, `collection`, search mode, hybrid/BM25 indicator, and `alsoIn` duplicate-edition badges) with a distraction-free theological reader (hierarchical TOC outline drawer/sidebar, Scripture quick-jump bar e.g. `"Rom 8:28-39"`, and **"Open in session workspace"** action).

```text
apps/web
  ├── screens/sessions-desk/SessionsDeskScreen.tsx ──▶ AssistantDeskFeature ──▶ WorkspacePaneWidget (Notes + Reader)
  └── screens/corpus-library/CorpusLibraryScreen.tsx ─▶ CorpusLibraryFeature ─┬─▶ CorpusSearchWidget
                                                                              └─▶ CorpusReaderWidget
                                                                                      │
                                                                            @tuke/components (domain-agnostic UI)
```

---

## Ticket Index & Execution Order

Execute and verify these tickets sequentially (`01 → 02`) so `task verify` passes cleanly after every step:

| Order | Ticket                                                                                                       | Summary                                                                                                                                                                                                                                                                                            | Primary Surface                                 |
| :---: | :----------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------- |
| **1** | [`01-reader-and-search-components-and-widgets.md`](./01-reader-and-search-components-and-widgets.md)         | Build domain-agnostic reader typography, outline tree, and filter-chip primitives in `@tuke/components`; build isolated `CorpusSearchWidget` and `CorpusReaderWidget` contracts in `@tuke/widgets`; extend `WorkspacePaneWidget` for mixed items + quotation action.                               | `packages/components/**`, `packages/widgets/**` |
| **2** | [`02-library-screen-workspace-integration-and-e2e.md`](./02-library-screen-workspace-integration-and-e2e.md) | Build `CorpusLibraryFeature` in `@tuke/features`, update `AssistantDeskFeature` navigation & workspace wiring, add `/library` routes and `CorpusLibraryScreen` in `apps/web`, wire `SessionsDeskScreen` corpus items & quotation, and add desktop + mobile Playwright E2E + WCAG/telemetry checks. | `packages/features/**`, `apps/web/**`           |

---

## Shared Guardrails for Every Agent Implementing a Ticket

Before starting any ticket in this folder, read `AGENTS.md`, `.docs/ARCHITECTURE.md`, `.docs/VERIFICATION.md`, and load the `antislop` + `frontend-design` skills:

1. **Check Chakra UI v3 (`@chakra-ui/react@3.38.0`) docs via the `chakra-ui` MCP server:** Always query `get_component_props` / `get_component_example` on the `chakra-ui` MCP server before using new Chakra UI v3 components (v3 uses compound components like `Drawer.Root`, `Tabs.Root`, `Popover.Root`, `Collapsible.Root`—never v2 props). Respect `TukeStyleProvider` encapsulation in `@tuke/components/index.ts`.
2. **Strict layer & Context Contract enforcement (`pnpm check:arch`):**
   - **`@tuke/components` MUST BE 100% DOMAIN-AGNOSTIC:** Zero theological, biblical, or session identifiers (`passage`, `scripture`, `verse`, `tradition`, `ccel`, `sefaria`, `sermon`, `note`, `assistant` are forbidden in `@tuke/components`!). Name components and props generically (`ReadingArticle`, `ReadingBlock`, `OutlineTree`, `FacetChipGroup`, `FootnoteMarker`, `BookOpenGlyph`, `SearchGlyph`, `QuoteGlyph`).
   - **Widgets never import other widgets; features never import other features:** `WorkspacePaneWidget` and `CorpusReaderWidget` must both render `@tuke/components` reading primitives rather than importing one another.
   - **Exact 6-export Context Contract shape:** Every stateful widget/feature exports `XxxContract`, `XxxContext`, `useXxx`, `XxxActions`, `XxxActionsContext`, `useXxxActions` with `null` defaults, exact missing-provider throw messages (`"useXxx must be used inside a <XxxContext> provider"` / `"useXxxActions must be used inside a <XxxActionsContext> provider"`), and `useStableActions` on all production providers.
3. **Editorial typography, mobile ergonomics & WCAG 2.1 AA:**
   - Use `tuke`'s editorial font token (`fontFamily="editorial"`) and comfortable measure (`60–72ch`) for long-form reading, high-contrast semantic tokens (`fg`, `fg.muted`, `bg.panel`, `bg.subtle`, `border`) across light and dark themes, and minimum `34px–36px` touch targets on mobile (`Pixel 7` viewport in Playwright).
4. **Definition of Done:** Load `tuke-verify` and complete `.docs/VERIFICATION.md` (`task verify` + inspect desktop & mobile light/dark screenshots + Stage 2a `walkthrough.json` + independent `verifier` `PASS` attestation) before committing.
