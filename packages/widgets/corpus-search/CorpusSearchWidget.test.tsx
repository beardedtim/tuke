import { TukeStyleProvider } from "@tuke/components";
import axe from "axe-core";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { render, renderHook } from "vitest-browser-react";
import {
  type CorpusSearchActions,
  CorpusSearchActionsContext,
  CorpusSearchContext,
  type CorpusSearchContract,
  type CorpusSearchHitView,
  CorpusSearchWidget,
  useCorpusSearch,
  useCorpusSearchActions,
} from "./CorpusSearchWidget";

function makeBaseState(
  overrides: Partial<CorpusSearchContract> = {},
): CorpusSearchContract {
  return {
    indexed: true,
    isLoading: false,
    isLoadingMore: false,
    errorMessage: null,
    query: "restless",
    quickJumpRef: null,
    sources: [
      {
        key: "ccel",
        name: "Christian Classics",
        description: "Church Fathers and theologians",
        passages: 120,
      },
      {
        key: "bible",
        name: "Bible",
        description: "Scripture translations",
        passages: 80,
      },
    ],
    selectedSources: [],
    facetGroups: [
      {
        key: "era",
        label: "Era",
        selectedValue: null,
        options: [{ value: "patristic", label: "Patristic", count: 42 }],
      },
    ],
    authorQuery: "",
    mode: "any",
    notesFilter: "include",
    retrievalUsed: "hybrid",
    total: 1,
    hits: [
      {
        id: "hit-1",
        source: "ccel",
        workId: "augustine-confessions",
        title: "Confessions",
        where: "Confessions, Book I, Chapter 1",
        by: "Augustine of Hippo",
        eraLabel: "Patristic",
        traditionLabels: ["Catholic"],
        unitKey: "book-1-ch-1",
        ref: null,
        snippet:
          'Our heart is <b>restless</b> <script>alert("xss")</script> until it rests in thee.',
        alsoInCount: 2,
      },
    ],
    hasMore: true,
    hasSearched: true,
    ...overrides,
  };
}

function makeNoopActions(
  overrides: Partial<CorpusSearchActions> = {},
): CorpusSearchActions {
  return {
    setQuery: () => {},
    submitSearch: () => {},
    openQuickJump: () => {},
    toggleSource: () => {},
    selectFacet: () => {},
    setAuthorQuery: () => {},
    setMode: () => {},
    setNotesFilter: () => {},
    clearFilters: () => {},
    openHit: () => {},
    loadMore: () => {},
    ...overrides,
  };
}

describe("CorpusSearchWidget", () => {
  it("throws descriptive errors when rendered outside its context providers", async () => {
    await expect(renderHook(() => useCorpusSearch())).rejects.toThrow(
      "useCorpusSearch must be used inside a <CorpusSearchContext> provider",
    );
    await expect(renderHook(() => useCorpusSearchActions())).rejects.toThrow(
      "useCorpusSearchActions must be used inside a <CorpusSearchActionsContext> provider",
    );
  });

  it("renders hits with XSS-safe highlighting, quick-jump, filters, pagination, and passes axe", async () => {
    const calls: string[] = [];
    const openedHits: CorpusSearchHitView[] = [];

    const actions = makeNoopActions({
      setQuery: (q) => calls.push(`query:${q}`),
      submitSearch: () => calls.push("submit"),
      openQuickJump: (ref) => calls.push(`jump:${ref}`),
      toggleSource: (src) => calls.push(`source:${src}`),
      selectFacet: (k, v) => calls.push(`facet:${k}:${v ?? "null"}`),
      setAuthorQuery: (a) => calls.push(`author:${a}`),
      setMode: (m) => calls.push(`mode:${m}`),
      setNotesFilter: (n) => calls.push(`notes:${n}`),
      clearFilters: () => calls.push("clear"),
      openHit: (hit) => openedHits.push(hit),
      loadMore: () => calls.push("loadMore"),
    });

    const wrap = (state: CorpusSearchContract) => (
      <TukeStyleProvider>
        <CorpusSearchContext value={state}>
          <CorpusSearchActionsContext value={actions}>
            <CorpusSearchWidget />
          </CorpusSearchActionsContext>
        </CorpusSearchContext>
      </TukeStyleProvider>
    );

    const screen = await render(
      wrap(
        makeBaseState({
          quickJumpRef: "John 3:16",
          selectedSources: ["ccel"],
        }),
      ),
    );

    // XSS-safe highlight: <mark> contains "restless", <script> is escaped text not an element
    const marks = screen.container.querySelectorAll("mark");
    expect(marks.length).toBe(1);
    expect(marks[0]?.textContent).toBe("restless");
    expect(screen.container.querySelectorAll("script").length).toBeLessThan(2);
    expect(screen.container.textContent).toContain('<script>alert("xss")');
    await expect.element(screen.getByText("1 passage")).toBeVisible();
    await expect.element(screen.getByText("+2 other editions")).toBeVisible();
    await expect.element(screen.getByText("Hybrid search")).toBeVisible();
    const filtersToggle = screen.getByRole("button", { name: "Filters (1)" });
    await expect
      .element(filtersToggle)
      .toHaveAttribute("aria-expanded", "false");
    await userEvent.click(filtersToggle);
    await expect
      .element(filtersToggle)
      .toHaveAttribute("aria-expanded", "true");
    await expect
      .element(screen.getByRole("button", { name: "Christian Classics" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .element(screen.getByRole("button", { name: "Bible" }))
      .toHaveAttribute("aria-pressed", "false");
    await expect
      .element(screen.getByRole("button", { name: "Any words" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .element(screen.getByRole("button", { name: "All words" }))
      .toHaveAttribute("aria-pressed", "false");
    await expect
      .element(screen.getByRole("button", { name: "With footnotes" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .element(screen.getByRole("button", { name: "Text only" }))
      .toHaveAttribute("aria-pressed", "false");
    await expect
      .element(screen.getByRole("textbox", { name: "Search library" }))
      .toHaveValue("restless");

    await userEvent.type(
      screen.getByRole("textbox", { name: "Search library" }),
      "!",
    );
    await userEvent.type(
      screen.getByRole("textbox", { name: "Filter by author" }),
      "Aug",
    );

    await userEvent.click(screen.getByRole("button", { name: "Open passage" }));
    await userEvent.click(screen.getByRole("button", { name: "Bible" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Patristic (42)" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Exact phrase" }));
    await userEvent.click(screen.getByRole("button", { name: "Text only" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Clear filters" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Read" }));
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await userEvent.click(screen.getByRole("button", { name: "Search" }));

    expect(calls).toEqual(
      expect.arrayContaining([
        "jump:John 3:16",
        "source:bible",
        "facet:era:patristic",
        "mode:phrase",
        "notes:exclude",
        "clear",
        "loadMore",
        "submit",
      ]),
    );
    expect(openedHits.map((h) => h.id)).toEqual(["hit-1"]);

    const results = await axe.run(screen.container);
    expect(results.violations).toEqual([]);

    // Unindexed state
    await screen.rerender(wrap(makeBaseState({ indexed: false, hits: [] })));
    await expect
      .element(screen.getByText("Corpus index not built yet"))
      .toBeVisible();

    // Error state
    await screen.rerender(
      wrap(makeBaseState({ errorMessage: "Search failed", hits: [] })),
    );
    await expect.element(screen.getByText("Search failed")).toBeVisible();

    // Loading state
    await screen.rerender(
      wrap(makeBaseState({ isLoading: true, hits: [], hasSearched: true })),
    );
    await expect
      .element(screen.getByText("Searching library..."))
      .toBeVisible();

    // Empty results state
    await screen.rerender(
      wrap(makeBaseState({ hits: [], total: 0, hasMore: false })),
    );
    await expect
      .element(screen.getByText("No matching passages"))
      .toBeVisible();

    // Initial unsearched state & loading-more state with singular edition count
    await screen.rerender(
      wrap(
        makeBaseState({
          hasSearched: false,
          hits: [],
          sources: [],
          retrievalUsed: null,
        }),
      ),
    );
    await expect
      .element(screen.getByText(/Search across Scripture/u))
      .toBeVisible();

    const [firstHit] = makeBaseState().hits;
    if (firstHit) {
      await screen.rerender(
        wrap(
          makeBaseState({
            isLoadingMore: true,
            retrievalUsed: "bm25",
            total: 2,
            hits: [
              {
                ...firstHit,
                by: "",
                eraLabel: null,
                alsoInCount: 1,
              },
            ],
          }),
        ),
      );
      await expect.element(screen.getByText("2 passages")).toBeVisible();
      await expect.element(screen.getByText("Keyword search")).toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Loading more..." }))
        .toBeDisabled();
      await expect.element(screen.getByText("+1 other edition")).toBeVisible();

      await screen.rerender(
        wrap(
          makeBaseState({
            retrievalUsed: "vector",
            hits: [{ ...firstHit, alsoInCount: 0 }],
          }),
        ),
      );
      await expect.element(screen.getByText("Semantic search")).toBeVisible();
      expect(screen.container.textContent).not.toContain("other edition");
    }

    // Active filter badge reflects all 5 filter categories and omits (0) when none are active
    await screen.rerender(
      wrap(
        makeBaseState({
          selectedSources: ["ccel"],
          authorQuery: "Augustine",
          mode: "phrase",
          notesFilter: "only",
          facetGroups: [
            {
              key: "era",
              label: "Era",
              selectedValue: "patristic",
              options: [{ value: "patristic", label: "Patristic", count: 42 }],
            },
          ],
        }),
      ),
    );
    await expect
      .element(screen.getByRole("button", { name: "Filters (5)" }))
      .toBeVisible();

    await screen.rerender(
      wrap(
        makeBaseState({
          sources: [],
          selectedSources: [],
          authorQuery: "   ",
          mode: "any",
          notesFilter: "include",
          facetGroups: [],
        }),
      ),
    );
    await expect
      .element(screen.getByRole("button", { name: "Filters" }))
      .toBeVisible();
    expect(
      screen.getByRole("button", { name: /Filters \(/u }).query(),
    ).toBeNull();
  });
});
