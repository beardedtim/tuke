# Ticket 02: `CorpusLibraryFeature`, `/library` Screen, Workspace Integration & Full-Stack Playwright E2E

- **Epic:** [Corpus Reading & Searching UI (`PLAN.md`)](./PLAN.md)
- **Depends on:** [`01-reader-and-search-components-and-widgets.md`](./01-reader-and-search-components-and-widgets.md)
- **Unlocks:** Complete end-to-end theological reading and searching across `tuke`

## Goal

Compose `CorpusLibraryFeature` in `@tuke/features`, update `AssistantDeskFeature` with `/library` navigation and mixed workspace items, wire `/library` routes (`CorpusLibraryScreen`) and `SessionsDeskScreen` workspace corpus items (including live SSE `workspace.opened` for `kind: "corpus"` and `"Quote into note"`) in `apps/web`, and verify desktop + mobile light/dark UX, WCAG 2.1 AA accessibility, and distributed traces in full-stack Playwright E2E.

## Files in Scope

- `packages/features/corpus-library/CorpusLibraryFeature.tsx` & `CorpusLibraryFeature.test.tsx` (new)
- `packages/features/assistant-desk/AssistantDeskFeature.tsx` & `AssistantDeskFeature.test.tsx`
- `packages/features/index.ts`
- `apps/web/src/routes.tsx`
- `apps/web/src/screens/corpus-library/CorpusLibraryScreen.tsx` (new)
- `apps/web/src/screens/corpus-library/CorpusLibraryScreen.test.tsx` (new)
- `apps/web/src/screens/sessions-desk/SessionsDeskScreen.tsx`
- `apps/web/src/App.test.tsx`
- `apps/web/e2e/full-stack.spec.ts`

## Implementation Steps

### 1. Build `CorpusLibraryFeature` (`packages/features/corpus-library/`)

- Declare the 6 `CorpusLibrary*` Context Contract exports (`CorpusLibraryContract`, `CorpusLibraryContext`, `useCorpusLibrary`, `CorpusLibraryActions`, `CorpusLibraryActionsContext`, `useCorpusLibraryActions`).
- Adapt its contract into `CorpusSearchContext` / `CorpusSearchActionsContext` and `CorpusReaderContext` / `CorpusReaderActionsContext` using `useStableActions`.
- Responsive layout:
  - **Desktop (`>= 1024px`):** Persistent header/navigation back to Sessions Desk + split/resizable Search & Browse column alongside the full `CorpusReaderWidget` (or browseable source/author/Bible-book grid when no document is selected yet).
  - **Mobile (`< 1024px`):** Clean view switcher / drill-down between Search & Browse and the active Reader view with sticky back-to-results bar and minimum `36px` touch targets.

### 2. Update `AssistantDeskFeature` (`packages/features/assistant-desk/`)

- Do **not** import `CorpusLibraryFeature` (features never import features).
- Add `openLibrary: () => void` to `AssistantDeskActions` and place a prominent `"Library"` navigation button alongside Sessions / System health in both the desktop left sidebar and mobile Sessions drawer.
- Extend `AssistantDeskContract` & `AssistantDeskActions` to pass mixed workspace items (`notes` + `corpus` reader states, active workspace item ID, translation switching, section navigation, and `quoteIntoActiveNote`) down to `WorkspacePaneWidget`.

### 3. Wire `CorpusLibraryScreen`, `/library` routes & `SessionsDeskScreen` (`apps/web`)

- In `apps/web/src/routes.tsx`, add routes before the catch-all redirect:
  - `/library/bible/:translation/:book/:chapter`
  - `/library/:source/:workId/:unitKey`
  - `/library/:source/:workId`
  - `/library`
    (plus helper URL builders using `encodeURIComponent` / `decodeRouteParam`, keeping view transitions active via `viewTransitionAroundNav`).
- In `CorpusLibraryScreen.tsx`, call `ApiClient` (`corpus.*` and `sessions.openCorpusItem`) via Effect fibers (interrupting stale in-flight search fibers on rapid query/filter changes!), sync search & active document state with the URL, and support `"Open in session"` (opening the current chapter/section into the most recent or newly created session and navigating to `/sessions/:sessionId`).
- In `SessionsDeskScreen.tsx`:
  - Fetch and cache reading payloads for open `WorkspaceCorpusItem` tabs (`ApiClient.corpus.readScripture` or `readWorkUnit`).
  - Handle live `workspace.opened` / `workspace.updated` SSE events when the assistant invokes `open_corpus_item` mid-turn.
  - Implement `quoteIntoActiveNote`: append `<blockquote><p>…</p><p>— Citation</p></blockquote>` to the active study note (or create a new `"Study Note: <Work Title>"` via `createNote` if the session has no note yet) and switch focus or toast confirmation cleanly.

### 4. Full-Stack Playwright E2E & Accessibility/Telemetry Verification (`apps/web/e2e/full-stack.spec.ts`)

Add end-to-end coverage across both `desktop-chromium` and `mobile-chromium` (Pixel 7) against the seeded twin stack:

1. Navigate from Sessions Desk → `/library`, run a faceted search (e.g. `"shepherd"` or `"restless"`), open a result in the reader, navigate sections/chapters and reveal a footnote, and run `@axe-core/playwright` WCAG 2.1 AA scans in both light and dark themes.
2. Click `"Open in session"` (or ask the assistant `"What did Augustine mean by our heart is restless?"` triggering the `aimock` multi-turn `search_passages` + `open_corpus_item` fixture), verify the primary passage opens in the session's Workspace Pane, click `"Quote into note"`, and confirm the quoted text persists in the study note across page reload.
3. Verify distributed OTel traces (`tuke-web → tuke-api → tuke-together-twin`) and zero unexpected error logs in Tempo/Loki.

## Verification & Acceptance Criteria

- Inspect captured desktop and mobile light/dark screenshots from Playwright to confirm clean typography, contrast, hierarchy, and zero horizontal overflow on Pixel 7 (`393x851` / `412x915`).
- `task verify` passes every gate (`code-check`, diff coverage >= 90% / >= 80%, Stryker diff mutations >= 80%, full-stack Playwright + telemetry), followed by Stage 2a `walkthrough.json` and independent `verifier` `PASS` attestation.
