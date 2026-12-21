# Ticket 01: Domain-Agnostic Reader/Search Components & Isolated Corpus Widgets

- **Epic:** [Corpus Reading & Searching UI (`PLAN.md`)](./PLAN.md)
- **Depends on:** [`../corpus-api-and-assistant/PLAN.md`](../corpus-api-and-assistant/PLAN.md)
- **Unlocks:** [`02-library-screen-workspace-integration-and-e2e.md`](./02-library-screen-workspace-integration-and-e2e.md)

## Goal

Build domain-agnostic editorial reading, hierarchical outline, and facet-filtering building blocks in `@tuke/components`, implement `CorpusSearchWidget` and `CorpusReaderWidget` with strict Context Contracts in `@tuke/widgets`, and upgrade `WorkspacePaneWidget` to support mixed workspace tabs (editable rich-text notes + read-only structured documents with one-click quotation) with Chromium `vitest-browser-react` coverage.

## Files in Scope

- `packages/components/icons/Icons.tsx` & `Icons.test.tsx` (add `BookOpenGlyph`, `SearchGlyph`, `QuoteGlyph`, `ChevronLeftGlyph`, `ChevronRightGlyph`, `ListTreeGlyph`)
- `packages/components/reading-article/ReadingArticle.tsx` & `ReadingArticle.test.tsx` (new — domain-agnostic structured document renderer)
- `packages/components/outline-tree/OutlineTree.tsx` & `OutlineTree.test.tsx` (new — domain-agnostic collapsible TOC tree)
- `packages/components/facet-filter-bar/FacetFilterBar.tsx` & `FacetFilterBar.test.tsx` (new — domain-agnostic filter pills/menus)
- `packages/components/index.ts` (re-export new components and Chakra v3 primitives needed by widgets/features)
- `packages/widgets/corpus-search/CorpusSearchWidget.tsx` & `CorpusSearchWidget.test.tsx` (new)
- `packages/widgets/corpus-reader/CorpusReaderWidget.tsx` & `CorpusReaderWidget.test.tsx` (new)
- `packages/widgets/workspace-pane/WorkspacePaneWidget.tsx` & `WorkspacePaneWidget.test.tsx` (extend for mixed `note` + `document` workspace views and `quoteIntoNote` action)
- `packages/widgets/index.ts`

## Implementation Steps

### 1. Domain-agnostic primitives in `@tuke/components`

Check Chakra UI v3 props via the `chakra-ui` MCP server first, and keep **zero** theological/domain vocabulary in `@tuke/components`:

- **`ReadingArticle`:** Renders a structured document header (`eyebrow`, `title`, `subtitle`, optional header control slot), a list of typed blocks (`heading`, `paragraph`, `line-group` for numbered/poetic lines with optional speaker accent and line numbers, `blockquote`, `list`, `table`), accessible inline footnote triggers (expanding/revealing footnote text without losing reading position), inline reference badges (`onSelectReference?: (refKey: string) => void`), an optional related-references footer drawer/collapsible, and previous/next section footer buttons. Includes a `"Quote"` action per block or selection callback (`onQuoteBlock?: (quote: { label: string; text: string }) => void`).
- **`OutlineTree`:** Accessible keyboard-navigable hierarchical section outline (`items` with `id`, `label`, `depth`, `badge?`, `activeItemId`, `onSelectItem`) supporting collapsible parent nodes.
- **`FacetFilterBar`:** Clean horizontal/collapsible filter chips and choice selectors with counts (`label`, `options: { value, label, count? }[]`, `selectedValue`, `onChange`, `onClearAll`).

### 2. `CorpusSearchWidget` (`packages/widgets/corpus-search/`)

- Export `CorpusSearchContract`, `CorpusSearchContext`, `useCorpusSearch`, `CorpusSearchActions`, `CorpusSearchActionsContext`, and `useCorpusSearchActions` (exact missing-provider error strings per `.docs/ARCHITECTURE.md`).
- Supports:
  - Search input + submit + quick-jump indicator when the query looks like a direct reference (`"John 3:16"` → prominent `"Open passage"` shortcut).
  - Source toggles (`ccel`, `bible`, `sefaria`, `pseudepigrapha`) and dynamic per-source filters (`era`, `tradition`, `collection`, `translation`, `author` filter input/suggestions, `mode`, and footnotes toggle).
  - Ranked result cards showing `where`, `by`, `era` & `tradition` badges, highlighted snippet (safely rendered without `dangerouslySetInnerHTML` XSS—parse `<b>...</b>` segments cleanly into `<mark>` elements!), `alsoIn` duplicate-edition count badge, `"Read"` action, and `"Load more"` cursor pagination.
  - Empty, loading, unindexed-corpus (`indexed: false` onboarding message showing `task corpus:index`), and error states.

### 3. `CorpusReaderWidget` (`packages/widgets/corpus-reader/`)

- Export the 6 `CorpusReader*` contract symbols.
- Renders `ReadingArticle` + `OutlineTree` (side panel on wide viewports, `Drawer` on narrow viewports), translation switcher pills when viewing Scripture (`CEB`, `NET`, `NIV`, `NRSVUE`, etc.), clickable cross-references and classic `<scripRef>` commentary citations, prev/next chapter or section navigation, `"Quote"` action, and optional `"Open in session workspace"` action when browsing from `/library`.

### 4. Extend `WorkspacePaneWidget` (`packages/widgets/workspace-pane/`)

- **Do not import `CorpusReaderWidget`** (widgets never import widgets). Compose `ReadingArticle` directly when the active workspace item is a read-only corpus document, and `RichTextEditor` when the active item is an editable study note.
- Display clear visual distinction in the workspace tab bar between editable study notes and open primary texts, support closing/removing individual workspace tabs, and wire `quoteSelection(itemId, quote)` so clicking `"Quote into note"` on any verse or paragraph inserts it into the active study note!

### 5. Browser unit tests (`vitest-browser-react`)

- Test every new component and widget in real Chromium via `vitest-browser-react`: missing-provider throws on `useCorpusSearch*` and `useCorpusReader*`, XSS-safe `<b>` snippet highlighting, facet selection & clearing, outline tree navigation, inline footnote reveal, mixed note + reader workspace tabs, and `"Quote into note"` callbacks.

## Verification & Acceptance Criteria

- `pnpm check:arch` confirms zero domain leaks in `@tuke/components`, zero intra-layer widget imports, and valid Context Contract shapes.
- `task verify` passes all static checks, diff coverage (>= 90% / >= 80%), Stryker diff mutations (>= 80%), and Playwright E2E, followed by `walkthrough.json` and independent `verifier` `PASS` attestation.
