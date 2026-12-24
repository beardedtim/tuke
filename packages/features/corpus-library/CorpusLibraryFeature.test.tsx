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
    browseTree: [
      {
        kind: "branch",
        id: "source:ccel",
        label: "Christian Classics",
        count: 1,
        isExpanded: true,
        children: [
          {
            kind: "branch",
            id: "group:ccel:author:Augustine of Hippo",
            label: "Augustine of Hippo",
            count: 1,
            isExpanded: true,
            hasMore: true,
            children: [
              {
                kind: "leaf",
                id: "work:ccel:augustine-confessions",
                label: "Confessions",
                isActive: true,
              },
            ],
          },
          {
            kind: "branch",
            id: "group:ccel:author:Broken",
            label: "Broken group",
            isExpanded: true,
            errorMessage: "Failed to load works.",
            children: [],
          },
        ],
      },
    ],
    activeBrowseLeafId: "work:ccel:augustine-confessions",
    isBrowseLoading: false,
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
        {
          id: "book-1-ch-2",
          parentId: null,
          label: "Book I, Chapter 2",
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
    toggleBrowseBranch: (id) => calls.push(`toggle:${id}`),
    selectBrowseLeaf: (id) => calls.push(`leaf:${id}`),
    loadMoreBrowseBranch: (id) => calls.push(`loadMore:${id}`),
    retryBrowseBranch: (id) => calls.push(`retry:${id}`),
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

  it("renders desktop browse tree, collapsible search rail, reader outline, and passes axe in light and dark themes", async () => {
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
      .element(screen.getByRole("navigation", { name: "Collections" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Confessions" }))
      .toHaveAttribute("aria-current", "true");
    await expect
      .element(screen.getByText("Thou hast made us for thyself, O Lord."))
      .toBeVisible();

    // Browse tree interactions
    await userEvent.click(screen.getByRole("button", { name: "Confessions" }));
    await userEvent.click(
      screen.getByRole("button", { name: /Augustine of Hippo/u }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    await userEvent.click(screen.getByRole("button", { name: "Sessions" }));
    await userEvent.click(screen.getByRole("button", { name: "Journals" }));
    await userEvent.click(
      screen.getByRole("button", { name: "System health" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Read" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Open in session workspace" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Chapter 2" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Book I, Chapter 1" }),
    );
    expect(
      screen.getByRole("button", { name: "Filters" }).query(),
    ).not.toBeNull();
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
        "leaf:work:ccel:augustine-confessions",
        "toggle:group:ccel:author:Augustine of Hippo",
        "loadMore:group:ccel:author:Augustine of Hippo",
        "retry:group:ccel:author:Broken",
        "openSessions",
        "openJournals",
        "openAdmin",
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

    const lightResults = await axe.run(screen.container);
    expect(lightResults.violations).toEqual([]);

    // Collapse search panel, check reader room & dark theme axe audit, then expand back
    expect(
      screen.getByRole("button", { name: "Collapse search" }).query(),
    ).not.toBeNull();
    const collapseBtn = screen.getByRole("button", {
      name: "Collapse search",
    });
    await expect.element(collapseBtn).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(collapseBtn);
    expect(
      screen.getByRole("textbox", { name: "Search library" }).query(),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Expand search" }).query(),
    ).not.toBeNull();
    const expandBtn = screen.getByRole("button", { name: "Expand search" });
    await expect.element(expandBtn).toHaveAttribute("aria-expanded", "false");

    await userEvent.click(screen.getByRole("button", { name: "Dark mode" }));
    const darkCollapsedResults = await axe.run(screen.container);
    expect(darkCollapsedResults.violations).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Light mode" }));

    await userEvent.click(expandBtn);
    expect(
      screen.getByRole("textbox", { name: "Search library" }).query(),
    ).not.toBeNull();
    await expect
      .element(screen.getByRole("textbox", { name: "Search library" }))
      .toHaveValue("restless");

    const baseContract = makeBaseContract();
    // Empty browseTree, single-section outline hides Contents, quick-jump + load more + translations
    await screen.rerender(
      <TukeStyleProvider>
        <CorpusLibraryContext
          value={makeBaseContract({
            browseTree: [],
            isBrowseLoading: false,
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
              outline: [
                {
                  id: "book-1-ch-1",
                  parentId: null,
                  label: "Book I, Chapter 1",
                  depth: 0,
                },
              ],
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

    expect(
      screen.getByRole("navigation", { name: "Contents" }).query(),
    ).toBeNull();
    await expect
      .element(
        screen.getByText(
          "Search the library or choose a collection once indexed.",
        ),
      )
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Open passage" }));
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await userEvent.click(screen.getByRole("button", { name: "Filters (1)" }));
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

  it("drills down between search, drawer browse tree, and reader on mobile viewports and passes axe", async () => {
    await page.viewport(390, 844);
    const calls: string[] = [];
    const screen = await renderLibrary(calls, {
      reader: {
        ...makeBaseContract().reader,
        document: null,
      },
    });

    await expect
      .element(screen.getByRole("textbox", { name: "Search library" }))
      .toBeVisible();

    // Open mobile drawer and pick a leaf from the browse tree
    await userEvent.click(screen.getByRole("button", { name: "Library" }));
    await userEvent.click(screen.getByRole("button", { name: "Confessions" }));
    expect(calls).toContain("leaf:work:ccel:augustine-confessions");
    await expect
      .element(screen.getByRole("button", { name: "Close library menu" }), {
        timeout: 1000,
      })
      .not.toBeInTheDocument();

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

    const clickBackToSearch = async () => {
      await expect
        .element(screen.getByRole("button", { name: "Back to search" }))
        .toBeVisible();
      await userEvent.click(
        screen.getByRole("button", { name: "Back to search" }),
      );
    };
    await clickBackToSearch();
    // Picking a leaf from the mobile drawer while a document is already open switches back to reader immediately
    await userEvent.click(screen.getByRole("button", { name: "Library" }));
    await userEvent.click(screen.getByRole("button", { name: "Confessions" }));
    expect(
      screen.getByRole("button", { name: "Back to search" }).query(),
    ).not.toBeNull();
    await expect
      .element(screen.getByRole("button", { name: "Close library menu" }), {
        timeout: 1000,
      })
      .not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Back to search" }),
    );
    const returnBtn = screen.getByRole("button", { name: "Return to reader" });
    await expect.element(returnBtn).toBeVisible();
    await userEvent.click(returnBtn);
    await clickBackToSearch();
    await userEvent.click(screen.getByRole("button", { name: "Read" }));
    await expect
      .element(screen.getByRole("button", { name: "Back to search" }))
      .toBeVisible();

    const results = await axe.run(screen.container);
    expect(results.violations).toEqual([]);
  });
});
