import { TukeStyleProvider } from "@tuke/components";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render, renderHook } from "vitest-browser-react";
import {
  type CorpusLibraryActions,
  CorpusLibraryActionsContext,
  CorpusLibraryContext,
  type CorpusLibraryContract,
  CorpusLibraryFeature,
  useCorpusLibrary,
  useCorpusLibraryActions,
} from "./CorpusLibraryFeature";

afterEach(() => {
  window.localStorage.removeItem("theme");
  document.documentElement.classList.remove("dark", "light");
});

function makeBaseContract(
  overrides: Partial<CorpusLibraryContract> = {},
): CorpusLibraryContract {
  return {
    browseWorks: [
      {
        source: "ccel",
        workId: "augustine-confessions",
        title: "Confessions",
        authorName: "Augustine of Hippo",
        collectionName: "Nicene Fathers",
      },
    ],
    activeWorkKey: "ccel:augustine-confessions",
    search: {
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
          description: "Church Fathers",
          passages: 100,
        },
      ],
      selectedSources: [],
      facetGroups: [],
      authorQuery: "",
      mode: "any",
      notesFilter: "include",
      retrievalUsed: "bm25",
      total: 1,
      hits: [
        {
          id: "h1",
          source: "ccel",
          workId: "augustine-confessions",
          title: "Confessions",
          where: "Confessions, Book I, Chapter 1",
          by: "Augustine of Hippo",
          eraLabel: "Patristic",
          traditionLabels: [],
          unitKey: "book-1-ch-1",
          ref: null,
          snippet: "Our heart is <b>restless</b> until it rests in thee.",
          alsoInCount: 0,
        },
      ],
      hasMore: false,
      hasSearched: true,
    },
    reader: {
      document: {
        id: "ccel:augustine-confessions:book-1-ch-1",
        eyebrow: "Augustine of Hippo",
        title: "Book I, Chapter 1",
        subtitle: "Confessions",
        blocks: [
          {
            kind: "paragraph",
            text: "Thou hast made us for thyself, O Lord.",
          },
        ],
        footnotes: [],
        crossReferences: [],
        citingClassics: [],
        prevLabel: null,
        nextLabel: "Chapter 2",
      },
      outline: [
        {
          id: "book-1-ch-1",
          parentId: null,
          label: "Book I, Chapter 1",
          depth: 0,
        },
      ],
      activeOutlineId: "book-1-ch-1",
      isLoading: false,
      errorMessage: null,
      canOpenInSession: true,
    },
    ...overrides,
  };
}

function makeActions(calls: string[]): CorpusLibraryActions {
  const push = (label: string) => () => calls.push(label);
  return {
    openWork: (source, workId) => calls.push(`work:${source}:${workId}`),
    openSessions: push("openSessions"),
    openJournals: push("openJournals"),
    openAdmin: push("openAdmin"),
    reader: {
      goNext: push("next"),
      goPrev: push("prev"),
      openInSession: push("openInSession"),
      selectCitingClassic: (item) => calls.push(`classic:${item}`),
      selectCrossReference: (ref) => calls.push(`xref:${ref}`),
      selectOutlineItem: (id) => calls.push(`outline:${id}`),
      selectTranslation: (tr) => calls.push(`tr:${tr}`),
    },
    search: {
      setQuery: (q) => calls.push(`search-q:${q}`),
      submitSearch: push("submit"),
      openQuickJump: (ref) => calls.push(`search-jump:${ref}`),
      toggleSource: (src) => calls.push(`search-src:${src}`),
      selectFacet: (k, v) => calls.push(`search-facet:${k}:${v ?? "none"}`),
      setAuthorQuery: (a) => calls.push(`search-author:${a}`),
      setMode: (m) => calls.push(`search-mode:${m}`),
      setNotesFilter: (n) => calls.push(`search-notes:${n}`),
      clearFilters: push("clear"),
      openHit: (hit) => calls.push(`hit:${hit.id}`),
      loadMore: push("more"),
    },
  };
}

function renderLibrary(
  calls: string[],
  overrides: Partial<CorpusLibraryContract> = {},
) {
  return render(
    <TukeStyleProvider>
      <CorpusLibraryContext value={makeBaseContract(overrides)}>
        <CorpusLibraryActionsContext value={makeActions(calls)}>
          <CorpusLibraryFeature />
        </CorpusLibraryActionsContext>
      </CorpusLibraryContext>
    </TukeStyleProvider>,
  );
}

describe("CorpusLibraryFeature", () => {
  it("throws descriptive errors when rendered outside its context providers", async () => {
    await expect(renderHook(() => useCorpusLibrary())).rejects.toThrow(
      "useCorpusLibrary must be used inside a <CorpusLibraryContext> provider",
    );
    await expect(renderHook(() => useCorpusLibraryActions())).rejects.toThrow(
      "useCorpusLibraryActions must be used inside a <CorpusLibraryActionsContext> provider",
    );
  });

  it("renders desktop split search + reader layout with navigation and passes axe", async () => {
    await page.viewport(1280, 800);
    const calls: string[] = [];
    const screen = await renderLibrary(calls);

    await expect
      .element(screen.getByRole("button", { name: "Library" }))
      .toHaveAttribute("aria-current", "page");
    await expect
      .element(screen.getByRole("button", { name: "Sessions" }))
      .not.toHaveAttribute("aria-current", "page");
    await expect
      .element(screen.getByRole("button", { name: "Journals" }))
      .not.toHaveAttribute("aria-current", "page");
    await expect
      .element(
        screen.getByRole("button", { name: /Confessions Augustine of Hippo/u }),
      )
      .toHaveAttribute("aria-current", "true");
    await expect
      .element(screen.getByText("Thou hast made us for thyself, O Lord."))
      .toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Sessions" }));
    await userEvent.click(screen.getByRole("button", { name: "Journals" }));
    await userEvent.click(
      screen.getByRole("button", { name: "System health" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: /Confessions Augustine of Hippo/u }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Read" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Open in session workspace" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Chapter 2" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Book I, Chapter 1" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Filters" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Christian Classics" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "All words" }));
    await userEvent.click(screen.getByRole("button", { name: "Text only" }));
    await userEvent.type(
      screen.getByRole("textbox", { name: "Search library" }),
      "!",
    );
    await userEvent.type(
      screen.getByRole("textbox", { name: "Filter by author" }),
      "A",
    );
    await userEvent.click(screen.getByRole("button", { name: "Search" }));

    expect(calls).toEqual(
      expect.arrayContaining([
        "openSessions",
        "openJournals",
        "openAdmin",
        "work:ccel:augustine-confessions",
        "hit:h1",
        "openInSession",
        "next",
        "outline:book-1-ch-1",
        "search-src:ccel",
        "search-mode:all",
        "search-notes:exclude",
        "submit",
      ]),
    );

    const results = await axe.run(screen.container);
    expect(results.violations).toEqual([]);

    const baseContract = makeBaseContract();
    // Empty browseWorks & quick-jump + load more + quoteBlock
    await screen.rerender(
      <TukeStyleProvider>
        <CorpusLibraryContext
          value={makeBaseContract({
            browseWorks: [],
            search: {
              ...baseContract.search,
              selectedSources: ["ccel"],
              quickJumpRef: "Ps 23",
              hasMore: true,
              facetGroups: [
                {
                  key: "era",
                  label: "Era",
                  selectedValue: null,
                  options: [
                    { value: "patristic", label: "Patristic", count: 2 },
                  ],
                },
              ],
            },
            reader: {
              ...baseContract.reader,
              document: baseContract.reader.document
                ? {
                    ...baseContract.reader.document,
                    prevLabel: "Preface",
                    translations: [
                      { key: "WEB", label: "WEB" },
                      { key: "KJV", label: "KJV" },
                    ],
                    activeTranslation: "WEB",
                    crossReferences: [{ key: "Ps.23.1", label: "Psalm 23:1" }],
                    citingClassics: [
                      { key: "ccel:confessions:b1", label: "Confessions" },
                    ],
                  }
                : null,
            },
          })}
        >
          <CorpusLibraryActionsContext value={makeActions(calls)}>
            <CorpusLibraryFeature />
          </CorpusLibraryActionsContext>
        </CorpusLibraryContext>
      </TukeStyleProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Open passage" }));
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Patristic (2)" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Clear filters" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "KJV" }));
    await userEvent.click(screen.getByRole("button", { name: "Preface" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Cross-references (2)" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Psalm 23:1" }));
    await userEvent.click(screen.getByRole("button", { name: "Confessions" }));

    expect(calls).toEqual(
      expect.arrayContaining([
        "search-jump:Ps 23",
        "more",
        "search-facet:era:patristic",
        "tr:KJV",
        "prev",
        "xref:Ps.23.1",
        "classic:ccel:confessions:b1",
      ]),
    );
  });

  it("drills down between search and reader on mobile viewports and passes axe", async () => {
    await page.viewport(390, 844);
    const calls: string[] = [];
    const screen = await renderLibrary(calls, {
      reader: {
        ...makeBaseContract().reader,
        document: null,
      },
    });

    // Starts in search when no document is active
    await expect
      .element(screen.getByRole("textbox", { name: "Search library" }))
      .toBeVisible();

    // Rerendering with an active document switches to reader
    await screen.rerender(
      <TukeStyleProvider>
        <CorpusLibraryContext value={makeBaseContract()}>
          <CorpusLibraryActionsContext value={makeActions(calls)}>
            <CorpusLibraryFeature />
          </CorpusLibraryActionsContext>
        </CorpusLibraryContext>
      </TukeStyleProvider>,
    );

    await expect
      .element(screen.getByRole("button", { name: "Back to search" }))
      .toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Back to search" }),
    );
    const returnBtn = screen.getByRole("button", { name: "Return to reader" });
    await expect.element(returnBtn).toBeVisible();
    await userEvent.click(returnBtn);
    await expect
      .element(screen.getByRole("button", { name: "Back to search" }))
      .toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Back to search" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Read" }));
    await expect
      .element(screen.getByRole("button", { name: "Back to search" }))
      .toBeVisible();

    const results = await axe.run(screen.container);
    expect(results.violations).toEqual([]);
  });
});
