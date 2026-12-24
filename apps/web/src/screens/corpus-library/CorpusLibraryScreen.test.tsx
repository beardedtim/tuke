import type {
  BibleBookListResponse,
  BibleChapterListResponse,
  CorpusOverviewResponse,
  CorpusSearchResponse,
  CorpusWorkGroupListResponse,
  CorpusWorkListResponse,
  CorpusWorkOutlineResponse,
  CorpusWorkUnitResponse,
  ScriptureReadingResponse,
  SessionSummary,
} from "@tuke/api-contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { ApiRuntime } from "../../api";
import {
  detectQuickJumpScriptureRef,
  extractBibleTranslations,
  formatQuoteAsBlockquoteHtml,
  mapOutlineNodes,
  mapScriptureToDocumentView,
  mapWorkUnitToDocumentView,
  parseCitingClassicKey,
} from "../../lib/corpus-mappers";
import { PREFERRED_TRANSLATION_STORAGE_KEY } from "../../lib/translation-preference";
import {
  buildLibraryPath,
  buildLibraryScripturePath,
  buildLibraryWorkPath,
  buildLibraryWorkUnitPath,
} from "../../routes";
import { createMockApiRuntime, renderMockApp } from "../../test-helpers";
import {
  bibleBookBranchId,
  bibleChapterLeafId,
  buildCorpusBrowseTree,
  buildCorpusSearchPayload,
  buildLibraryFacetGroups,
  buildOpenCorpusWorkspacePayload,
  deriveWorkBrowseGroup,
  EMPTY_BROWSE_SLICE,
  isSingleSelfCollection,
  isValidSourceKey,
  isWorkSourceKey,
  needsInitialBrowseLoad,
  parseBrowseBranchId,
  parseBrowseLeafId,
  pickMostRecentSessionId,
  resolveActiveBrowseInfo,
  resolveAdjacentTarget,
  resolveAutoBrowseTargets,
  resolveLibraryDeepLink,
  resolveManualBrowseTargets,
  sourceBranchId,
  toggleSourceInList,
  updateFacetRecord,
  workGroupBranchId,
  workGroupSliceKey,
  workLeafId,
} from "./helpers";
import { corpusLibraryReducer, INITIAL_CORPUS_LIBRARY_STATE } from "./reducer";

const activeRuntimes: ApiRuntime[] = [];

const SAMPLE_OVERVIEW: CorpusOverviewResponse = {
  indexed: true,
  totalPassages: 24,
  sources: [
    {
      key: "ccel",
      name: "Christian Classics",
      description: "Church Fathers and theologians",
      passages: 12,
      filters: [
        {
          key: "era",
          name: "Era",
          options: "fixed",
          values: [{ key: "patristic", name: "Patristic", count: 12 }],
        },
      ],
    },
    {
      key: "bible",
      name: "Bible",
      description: "Scripture",
      passages: 12,
      filters: [
        {
          key: "translation",
          name: "Translation",
          options: "fixed",
          values: [
            { key: "WEB", name: "World English Bible", count: 6 },
            { key: "KJV", name: "King James Version", count: 6 },
          ],
        },
      ],
    },
  ],
};

const CONFESSIONS_WORK = {
  source: "ccel" as const,
  workId: "augustine-confessions",
  title: "Confessions",
  collection: "npnf",
  collectionName: "Nicene Fathers",
  authorId: "augustine",
  authorName: "Augustine of Hippo",
  credit: "Public domain",
  era: "patristic",
  eraLabel: "Patristic",
  traditions: ["catholic"],
  passageCount: 4,
};

const SAMPLE_WORKS: CorpusWorkListResponse = {
  nextCursor: null,
  works: [CONFESSIONS_WORK],
};

const SAMPLE_OUTLINE: CorpusWorkOutlineResponse = {
  work: CONFESSIONS_WORK,
  units: [
    {
      unitKey: "book-1-ch-1",
      parentKey: null,
      ord: 1,
      depth: 0,
      kind: "chapter",
      title: "Book I, Chapter 1",
      editorial: false,
      hasNotes: true,
    },
    {
      unitKey: "book-1-ch-2",
      parentKey: null,
      ord: 2,
      depth: 0,
      kind: "chapter",
      title: "Book I, Chapter 2",
      editorial: false,
      hasNotes: false,
    },
  ],
};

const SAMPLE_UNIT_1: CorpusWorkUnitResponse = {
  work: CONFESSIONS_WORK,
  unitKey: "book-1-ch-1",
  title: "Book I, Chapter 1",
  sectionPath: ["Book I", "Chapter 1"],
  editorial: false,
  blocks: [
    {
      kind: "paragraph",
      label: "1",
      text: "Thou hast made us for thyself, O Lord, and our heart is restless until it rests in thee.",
      noteRefs: [1],
    },
  ],
  notes: ["Echoes Psalm 145:3."],
  scripRefs: [
    {
      unitKey: "book-1-ch-1",
      osisRef: "Ps.145.3",
      rawCitation: "Psalm 145:3",
      startVerseKey: 19145003,
      endVerseKey: 19145003,
    },
  ],
  prevUnitKey: null,
  nextUnitKey: "book-1-ch-2",
};

const SAMPLE_SEARCH: CorpusSearchResponse = {
  total: 1,
  nextCursor: null,
  retrievalUsed: "bm25",
  hits: [
    {
      id: "p-1",
      source: "ccel",
      kind: "text",
      workId: "augustine-confessions",
      title: "Confessions",
      where: "Confessions, Book I, Chapter 1",
      by: "Augustine of Hippo",
      era: "patristic",
      eraLabel: "Patristic",
      traditions: ["catholic"],
      traditionLabels: ["Catholic"],
      unitKey: "book-1-ch-1",
      ref: null,
      editorial: false,
      authorId: "augustine",
      score: 4.2,
      snippet: "Our heart is <b>restless</b> until it rests in thee.",
      alsoIn: [],
    },
  ],
  facets: {},
};

const SAMPLE_SCRIPTURE: ScriptureReadingResponse = {
  osisRef: "John.1",
  displayLabel: "John 1",
  book: "John",
  bookName: "John",
  startChapter: 1,
  endChapter: 1,
  isWholeChapter: true,
  prevChapterRef: null,
  nextChapterRef: "John.2",
  verses: [
    {
      translation: "WEB",
      translationName: "World English Bible",
      ref: "John.1.1",
      label: "1",
      heading: "The Word Became Flesh",
      text: "In the beginning was the Word.",
      blocks: [
        {
          kind: "poetry",
          label: "1",
          ref: "John.1.1",
          lines: [
            "In the beginning was the Word,",
            "and the Word was with God.",
          ],
        },
      ],
      footnotes: ["Greek: logos"],
    },
  ],
  crossReferences: [{ fromRef: "John.1.1", toRef: "Gen.1.1", votes: 25 }],
  citingClassics: [],
};

const SAMPLE_BIBLE_BOOKS: BibleBookListResponse = {
  nextCursor: null,
  books: [
    { book: "Gen", bookName: "Genesis", ord: 1, chapterCount: 50 },
    { book: "1Chr", bookName: "1 Chronicles", ord: 13, chapterCount: 3 },
    { book: "Ps", bookName: "Psalms", ord: 19, chapterCount: 150 },
    { book: "John", bookName: "John", ord: 61, chapterCount: 21 },
  ],
};

const SAMPLE_CHAPTERS_BY_BOOK: Readonly<
  Record<string, BibleChapterListResponse>
> = {
  "1Chr": {
    book: "1Chr",
    bookName: "1 Chronicles",
    nextCursor: null,
    chapters: [
      { chapter: 1, ref: "1Chr.1", label: "1 Chronicles 1" },
      { chapter: 2, ref: "1Chr.2", label: "1 Chronicles 2" },
      { chapter: 10, ref: "1Chr.10", label: "1 Chronicles 10" },
    ],
  },
  Ps: {
    book: "Ps",
    bookName: "Psalms",
    nextCursor: null,
    chapters: [{ chapter: 23, ref: "Ps.23", label: "Psalm 23" }],
  },
  John: {
    book: "John",
    bookName: "John",
    nextCursor: null,
    chapters: [
      { chapter: 1, ref: "John.1", label: "John 1" },
      { chapter: 3, ref: "John.3", label: "John 3" },
    ],
  },
};

const SAMPLE_CCEL_GROUPS: CorpusWorkGroupListResponse = {
  nextCursor: null,
  groups: [
    {
      key: "author:Augustine of Hippo",
      kind: "author",
      label: "Augustine of Hippo",
      workCount: 1,
    },
  ],
};

const OVERVIEW_WITH_PSEUDEPIGRAPHA: CorpusOverviewResponse = {
  ...SAMPLE_OVERVIEW,
  sources: [
    ...SAMPLE_OVERVIEW.sources,
    {
      key: "pseudepigrapha",
      name: "Old Testament Pseudepigrapha",
      description: "Second Temple works",
      passages: 10,
      filters: [],
    },
  ],
};

const PSEUDEPIGRAPHA_SELF_GROUPS: CorpusWorkGroupListResponse = {
  nextCursor: null,
  groups: [
    {
      key: "collection:pseudepigrapha",
      kind: "collection",
      label: "Old Testament Pseudepigrapha",
      workCount: 2,
    },
  ],
};

const corpusBaseFallback = (url: URL) =>
  baseCorpusHandler(url) ?? Response.json({}, { status: 404 });

async function expandBible(screen: Awaited<ReturnType<typeof renderMockApp>>) {
  await userEvent.click(screen.getByRole("button", { name: "Bible" }));
}

function makePseudepigraphaWork(workId: string, title: string) {
  return {
    ...CONFESSIONS_WORK,
    source: "pseudepigrapha" as const,
    workId,
    title,
    collection: "pseudepigrapha",
    collectionName: "Old Testament Pseudepigrapha",
    authorId: null,
    authorName: "",
  };
}

function baseCorpusHandler(urlOrPathname: URL | string): Response | null {
  const pathname =
    typeof urlOrPathname === "string" ? urlOrPathname : urlOrPathname.pathname;
  if (pathname === "/api/corpus/sources") {
    return Response.json(SAMPLE_OVERVIEW, { status: 200 });
  }
  if (pathname === "/api/corpus/bible/books") {
    return Response.json(SAMPLE_BIBLE_BOOKS, { status: 200 });
  }
  const chMatch = /^\/api\/corpus\/bible\/books\/([^/]+)\/chapters$/u.exec(
    pathname,
  );
  if (chMatch?.[1]) {
    const book = decodeURIComponent(chMatch[1]);
    const payload = SAMPLE_CHAPTERS_BY_BOOK[book];
    return payload
      ? Response.json(payload, { status: 200 })
      : Response.json({}, { status: 404 });
  }
  if (pathname === "/api/corpus/work-groups") {
    return Response.json(SAMPLE_CCEL_GROUPS, { status: 200 });
  }
  if (pathname === "/api/corpus/works") {
    return Response.json(SAMPLE_WORKS, { status: 200 });
  }
  if (pathname === "/api/corpus/scripture") {
    return Response.json(SAMPLE_SCRIPTURE, { status: 200 });
  }
  if (pathname === "/api/corpus/works/ccel/augustine-confessions") {
    return Response.json(SAMPLE_OUTLINE, { status: 200 });
  }
  if (
    pathname ===
    "/api/corpus/works/ccel/augustine-confessions/units/book-1-ch-1"
  ) {
    return Response.json(SAMPLE_UNIT_1, { status: 200 });
  }
  return null;
}

function makeCorpusRuntime(
  extra?: (
    url: URL,
    req: Parameters<Parameters<typeof createMockApiRuntime>[0]>[1],
  ) => Response | null | Promise<Response | null>,
) {
  return createMockApiRuntime(async (url, req) => {
    const base = baseCorpusHandler(url);
    if (base) {
      return base;
    }
    const handled = extra ? await extra(url, req) : null;
    return handled ?? Response.json({}, { status: 404 });
  }, activeRuntimes);
}

beforeEach(async () => {
  await page.viewport(1280, 800);
  window.history.replaceState(null, "", "/library");
  localStorage.removeItem(PREFERRED_TRANSLATION_STORAGE_KEY);
});

afterEach(async () => {
  window.history.replaceState(null, "", "/");
  localStorage.removeItem(PREFERRED_TRANSLATION_STORAGE_KEY);
  for (const rt of activeRuntimes.splice(0)) {
    await rt.dispose();
  }
});

function makeTranslationRuntime(
  translations: readonly string[] | null,
  versesFor: (requested: string | null) => readonly string[],
) {
  const requested: Array<string | null> = [];
  const requestedByRef = new Map<string, string | null>();
  const overview: CorpusOverviewResponse = {
    ...SAMPLE_OVERVIEW,
    sources: SAMPLE_OVERVIEW.sources.map((s) => ({
      ...s,
      filters:
        s.key === "bible" && translations
          ? [
              {
                key: "translation",
                name: "Translation",
                options: "fixed" as const,
                values: translations.map((key) => ({
                  key,
                  name: key,
                  count: 6,
                })),
              },
            ]
          : [],
    })),
  };
  const runtime = createMockApiRuntime((url) => {
    if (url.pathname === "/api/corpus/sources") {
      return Response.json(overview, { status: 200 });
    }
    if (url.pathname === "/api/corpus/scripture") {
      const tr = url.searchParams.get("translations");
      requested.push(tr);
      requestedByRef.set(url.searchParams.get("ref") ?? "", tr);
      return Response.json(
        {
          ...SAMPLE_SCRIPTURE,
          verses: versesFor(tr).map((translation) => ({
            ...SAMPLE_SCRIPTURE.verses[0],
            translation,
            text: `${translation} words`,
            blocks: [],
          })),
        },
        { status: 200 },
      );
    }
    return baseCorpusHandler(url) ?? Response.json({}, { status: 404 });
  }, activeRuntimes);
  return { runtime, requested, requestedByRef };
}

async function openQuickJump(runtime: ApiRuntime, ref: string) {
  const screen = await renderMockApp(runtime);
  await expect
    .element(screen.getByRole("button", { name: "Bible" }))
    .toBeVisible();
  await userEvent.type(
    screen.getByRole("textbox", { name: "Search library" }),
    ref,
  );
  await userEvent.click(screen.getByRole("button", { name: "Open passage" }));
  return screen;
}

async function submitLibrarySearch(
  screen: Awaited<ReturnType<typeof renderMockApp>>,
  query: string,
) {
  const input = screen.getByRole("textbox", { name: "Search library" });
  await userEvent.clear(input);
  await userEvent.type(input, query);
  await userEvent.click(screen.getByRole("button", { name: "Search" }));
  return input;
}

async function expandAndOpenConfessions(
  screen: Awaited<ReturnType<typeof renderMockApp>>,
) {
  await userEvent.click(
    screen.getByRole("button", { name: "Christian Classics" }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: /Augustine of Hippo/u }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Confessions" }));
}

describe("CorpusLibraryScreen", () => {
  it("builds library deep-link paths cleanly", () => {
    expect(buildLibraryPath()).toBe("/library");
    expect(buildLibraryScripturePath("WEB", "John", 1)).toBe(
      "/library/bible/WEB/John/1",
    );
    expect(buildLibraryWorkPath("ccel", "augustine-confessions")).toBe(
      "/library/ccel/augustine-confessions",
    );
    expect(
      buildLibraryWorkUnitPath("ccel", "augustine-confessions", "book-1-ch-1"),
    ).toBe("/library/ccel/augustine-confessions/book-1-ch-1");
  });

  it("searches library, opens result in reader, reveals footnote, and opens passage in session workspace", async () => {
    let openedInSessionPayload: unknown = null;
    const sessions: SessionSummary[] = [
      {
        id: "ses-1",
        title: "Augustine Study",
        preview: "",
        lastUsedAt: "2026-12-22T12:00:00.000Z",
        workspaceItemCount: 0,
      },
    ];

    const runtime = makeCorpusRuntime(async (url, req) => {
      if (url.pathname === "/api/corpus/search" && req.method === "POST") {
        return Response.json(SAMPLE_SEARCH, { status: 200 });
      }
      if (url.pathname === "/api/sessions" && req.method === "GET") {
        return Response.json({ sessions }, { status: 200 });
      }
      if (
        url.pathname === "/api/sessions/ses-1/corpus-items" &&
        req.method === "POST"
      ) {
        openedInSessionPayload =
          req.body._tag === "Uint8Array"
            ? JSON.parse(new TextDecoder().decode(req.body.body))
            : null;
        return Response.json(
          {
            kind: "corpus",
            id: "corp-1",
            title: "Confessions, Book I, Chapter 1",
            subtitle: "Augustine of Hippo",
            target: {
              kind: "work-unit",
              source: "ccel",
              workId: "augustine-confessions",
              unitKey: "book-1-ch-1",
            },
            updatedAt: "2026-12-22T12:01:00.000Z",
          },
          { status: 201 },
        );
      }
      if (url.pathname === "/api/sessions/ses-1") {
        return Response.json(
          {
            id: "ses-1",
            title: "Augustine Study",
            lastUsedAt: "2026-12-22T12:01:00.000Z",
            messages: [],
            workspaceItems: [],
            activeWorkspaceItemId: null,
          },
          { status: 200 },
        );
      }
      return null;
    });

    const screen = await renderMockApp(runtime);
    // Initial empty state assertions (kills default useState mutants)
    await expect
      .element(screen.getByRole("textbox", { name: "Search library" }))
      .toHaveValue("");
    await expect
      .element(screen.getByText("Select a passage or work to read"))
      .toBeVisible();
    await expect
      .element(screen.getByText(/Search across Scripture/u))
      .toBeVisible();

    await submitLibrarySearch(screen, "restless");

    await expect
      .element(screen.getByText("Confessions, Book I, Chapter 1"))
      .toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Read" }));
    await expect
      .element(screen.getByText(/Thou hast made us for thyself, O Lord/u))
      .toBeVisible();
    expect(window.location.pathname).toBe(
      "/library/ccel/augustine-confessions/book-1-ch-1",
    );

    await userEvent.click(screen.getByRole("button", { name: "Footnote 1" }));
    await expect
      .element(screen.getByText(/Echoes Psalm 145:3\./u))
      .toBeVisible();

    await userEvent.click(
      screen.getByRole("button", { name: "Open in session workspace" }),
    );
    await expect.poll(() => openedInSessionPayload).not.toBeNull();
    await expect.poll(() => window.location.pathname).toBe("/sessions/ses-1");
  });

  it("boots directly into a Scripture deep-link URL", async () => {
    window.history.replaceState(null, "", "/library/bible/WEB/John/1");

    const runtime = createMockApiRuntime(
      (url) =>
        baseCorpusHandler(url.pathname) ?? Response.json({}, { status: 404 }),
      activeRuntimes,
    );

    const screen = await renderMockApp(runtime);

    await expect
      .element(screen.getByRole("heading", { name: "John 1" }))
      .toBeVisible();
    await expect
      .element(screen.getByText(/In the beginning was the Word,/u))
      .toBeVisible();

    // Switch translation, follow cross-ref, and go to next chapter
    await userEvent.click(screen.getByRole("button", { name: "KJV" }));
    await userEvent.click(
      screen.getByRole("button", { name: /Next \(John\.2\)/u }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Cross-references (1)" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Gen.1.1 (25)" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Open in session workspace" }),
    );
  });

  it("defaults Scripture reads to NRSVue and then to the reader's last chosen translation", async () => {
    const t = makeTranslationRuntime(["NIV", "NRSVUE"], (tr) => [tr ?? "NIV"]);
    const screen = await openQuickJump(t.runtime, "John 1");
    await expect.element(screen.getByText(/NRSVUE words/u)).toBeVisible();
    // Every read so far (including the route sync reload) asked for NRSVue.
    expect(new Set(t.requested)).toEqual(new Set(["NRSVUE"]));
    expect(window.location.pathname).toBe("/library/bible/NRSVUE/John/1");
    expect(localStorage.getItem(PREFERRED_TRANSLATION_STORAGE_KEY)).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "NIV" }));
    await expect.element(screen.getByText(/NIV words/u)).toBeVisible();
    expect(t.requested.at(-1)).toBe("NIV");
    expect(localStorage.getItem(PREFERRED_TRANSLATION_STORAGE_KEY)).toBe("NIV");

    // A fresh quick-jump in the same session reuses the chosen translation.
    const input = screen.getByRole("textbox", { name: "Search library" });
    await userEvent.clear(input);
    await userEvent.type(input, "John 3");
    await userEvent.click(screen.getByRole("button", { name: "Open passage" }));
    await expect.poll(() => t.requestedByRef.get("John 3")).toBe("NIV");
    expect(window.location.pathname).toBe("/library/bible/NIV/John/1");
  });

  it("restores the saved translation on load and narrows unfiltered reads to it", async () => {
    localStorage.setItem(PREFERRED_TRANSLATION_STORAGE_KEY, "KJV");
    // No translation facet: the reader cannot pick before the read, so the
    // API returns every translation and the reader narrows to the saved one.
    const t = makeTranslationRuntime(null, () => ["WEB", "KJV", "NRSVUE"]);
    const screen = await openQuickJump(t.runtime, "John 1");
    await expect.element(screen.getByText(/KJV words/u)).toBeVisible();
    expect(t.requested[0]).toBeNull();
    expect(screen.getByText(/WEB words/u).query()).toBeNull();
    expect(screen.getByText(/NRSVUE words/u).query()).toBeNull();
    expect(window.location.pathname).toBe("/library/bible/KJV/John/1");
  });

  it("covers quick-jump, faceted search pagination, work browsing, and error states", async () => {
    const searchPayloads: Array<Record<string, unknown>> = [];

    const runtime = makeCorpusRuntime(async (url, req) => {
      if (url.pathname === "/api/corpus/search" && req.method === "POST") {
        const body =
          req.body._tag === "Uint8Array"
            ? JSON.parse(new TextDecoder().decode(req.body.body))
            : {};
        searchPayloads.push(body);
        const isNextPage = Boolean(body.cursor);
        return Response.json(
          {
            ...SAMPLE_SEARCH,
            hits: isNextPage
              ? [
                  {
                    ...SAMPLE_SEARCH.hits[0],
                    id: "p-2",
                    where: "Confessions, Book I, Chapter 2",
                  },
                ]
              : SAMPLE_SEARCH.hits,
            nextCursor: isNextPage ? null : "cursor-2",
          },
          { status: 200 },
        );
      }
      if (
        url.pathname ===
        "/api/corpus/works/ccel/augustine-confessions/units/book-1-ch-2"
      ) {
        return Response.json(
          {
            ...SAMPLE_UNIT_1,
            unitKey: "book-1-ch-2",
            title: "Book I, Chapter 2",
            prevUnitKey: "book-1-ch-1",
            nextUnitKey: null,
          },
          { status: 200 },
        );
      }
      return Response.json({}, { status: 500 });
    });

    const screen = await renderMockApp(runtime);
    await expect
      .element(screen.getByRole("button", { name: "Christian Classics" }))
      .toBeVisible();

    // Open work lazily from collection tree, navigate next/prev/outline
    await expandAndOpenConfessions(screen);
    await expect
      .element(screen.getByText(/Thou hast made us for thyself/u))
      .toBeVisible();
    expect(window.location.pathname).toBe(
      "/library/ccel/augustine-confessions/book-1-ch-1",
    );
    await userEvent.click(screen.getByRole("button", { name: "Next section" }));
    await expect
      .element(screen.getByRole("heading", { name: "Book I, Chapter 2" }))
      .toBeVisible();
    expect(window.location.pathname).toBe(
      "/library/ccel/augustine-confessions/book-1-ch-2",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Previous section" }),
    );
    await expect
      .element(screen.getByRole("heading", { name: "Book I, Chapter 1" }))
      .toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Book I, Chapter 2" }),
    );
    await expect
      .element(screen.getByRole("heading", { name: "Book I, Chapter 2" }))
      .toBeVisible();

    // Search with source/facet/mode/notes/author filters + Load more + Clear
    const searchInput = await submitLibrarySearch(screen, "restless");
    await expect.poll(() => searchPayloads.length).toBeGreaterThanOrEqual(1);
    expect(searchPayloads[0]).toMatchObject({
      query: "restless",
      mode: "any",
      notes: "include",
      facets: true,
      limit: 20,
    });

    await userEvent.click(screen.getByRole("button", { name: "Filters" }));
    await userEvent.click(screen.getByRole("button", { name: "Exact phrase" }));
    await expect.poll(() => searchPayloads.at(-1)?.mode).toBe("phrase");

    await userEvent.click(
      screen.getByRole("button", { name: "Footnotes only" }),
    );
    await expect.poll(() => searchPayloads.at(-1)?.notes).toBe("only");

    await userEvent.click(
      screen
        .getByRole("group", { name: "Sources" })
        .getByRole("button", { name: "Christian Classics" }),
    );
    await expect
      .poll(() => searchPayloads.at(-1)?.scopes)
      .toEqual([{ source: "ccel" }]);

    await userEvent.click(
      screen.getByRole("button", { name: "Patristic (12)" }),
    );
    await expect
      .poll(() => searchPayloads.at(-1)?.scopes)
      .toEqual([{ source: "ccel", filters: { era: "patristic" } }]);

    await userEvent.type(
      screen.getByRole("textbox", { name: "Filter by author" }),
      "Augustine",
    );
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await expect.poll(() => searchPayloads.at(-1)?.cursor).toBe("cursor-2");
    await expect
      .element(screen.getByText("Confessions, Book I, Chapter 2"))
      .toBeVisible();

    await userEvent.click(
      screen.getByRole("button", { name: "Clear filters" }),
    );
    await expect
      .poll(() => searchPayloads.at(-1))
      .toMatchObject({
        query: "restless",
        mode: "any",
        notes: "include",
      });
    expect(searchPayloads.at(-1)?.scopes).toBeUndefined();

    // Empty search resets hits cleanly
    await userEvent.clear(searchInput);
    await userEvent.click(screen.getByRole("button", { name: "Search" }));
    await expect
      .element(screen.getByText(/Search across Scripture/u))
      .toBeVisible();

    // Quick-jump to Scripture
    await userEvent.type(searchInput, "John 1:1");
    await userEvent.click(screen.getByRole("button", { name: "Open passage" }));
    await expect
      .element(screen.getByRole("heading", { name: "John 1" }))
      .toBeVisible();
    expect(window.location.pathname).toBe("/library/bible/WEB/John/1");

    // Navigation buttons
    await userEvent.click(screen.getByRole("button", { name: "Journals" }));
    await expect.poll(() => window.location.pathname).toBe("/journals");
  });

  it("handles Scripture and work-unit load errors, empty outlines, Bible search hits, and Sessions/Admin navigation", async () => {
    const runtime = createMockApiRuntime(async (url, req) => {
      if (url.pathname === "/api/corpus/sources") {
        return Response.json(SAMPLE_OVERVIEW, { status: 200 });
      }
      if (url.pathname === "/api/corpus/work-groups") {
        return Response.json(SAMPLE_CCEL_GROUPS, { status: 200 });
      }
      if (url.pathname === "/api/corpus/works") {
        return Response.json(SAMPLE_WORKS, { status: 200 });
      }
      if (url.pathname === "/api/corpus/search" && req.method === "POST") {
        return Response.json(
          {
            ...SAMPLE_SEARCH,
            hits: [
              {
                ...SAMPLE_SEARCH.hits[0],
                id: "b-1",
                source: "bible",
                workId: "web",
                title: "John",
                where: "John 1:1",
                ref: "John.1.1",
                unitKey: null,
              },
            ],
          },
          { status: 200 },
        );
      }
      if (url.pathname === "/api/corpus/works/ccel/empty-work") {
        return Response.json(
          { work: CONFESSIONS_WORK, units: [] },
          { status: 200 },
        );
      }
      return Response.json({}, { status: 500 });
    }, activeRuntimes);

    window.history.replaceState(null, "", "/library/ccel/empty-work");
    const screen = await renderMockApp(runtime);
    await expect
      .element(screen.getByText("This work has no readable sections yet."))
      .toBeVisible();

    // Expanding Christian Classics -> Augustine of Hippo -> Confessions fails with 500 -> shows work-unit error
    await expandAndOpenConfessions(screen);
    await expect
      .element(screen.getByText("Could not load the requested work section."))
      .toBeVisible();

    // Opening a Bible hit fails with 500 -> shows Scripture error
    await submitLibrarySearch(screen, "Word");
    await userEvent.click(screen.getByRole("button", { name: "Read" }));
    await expect
      .element(screen.getByText('Could not load Scripture passage "John.1.1".'))
      .toBeVisible();

    // System health navigation
    await userEvent.click(
      screen.getByRole("button", { name: "System health" }),
    );
    await expect.poll(() => window.location.pathname).toBe("/admin");
  });

  it("surfaces error states for failed library bootstrap, search, and work-unit loads, and auto-creates a session on open-in-session", async () => {
    // 1. Bootstrap error
    const failingRuntime = createMockApiRuntime(
      () => Response.json({}, { status: 500 }),
      activeRuntimes,
    );
    const failScreen = await renderMockApp(failingRuntime);
    await expect
      .element(failScreen.getByText("Could not load the corpus library."))
      .toBeVisible();
    await failScreen.unmount();

    // 2. Work-only deep link + empty sessions list auto-creates session on Open in session workspace
    window.history.replaceState(
      null,
      "",
      "/library/ccel/augustine-confessions",
    );
    let createdSession = false;
    const autoCreateRuntime = makeCorpusRuntime(async (url, req) => {
      if (url.pathname === "/api/corpus/search" && req.method === "POST") {
        return Response.json({}, { status: 500 });
      }
      if (url.pathname === "/api/sessions" && req.method === "GET") {
        return Response.json({ sessions: [] }, { status: 200 });
      }
      if (url.pathname === "/api/sessions" && req.method === "POST") {
        createdSession = true;
        return Response.json(
          {
            id: "ses-created",
            title: "New study session",
            lastUsedAt: "2026-12-22T12:00:00.000Z",
            messages: [],
            workspaceItems: [],
            activeWorkspaceItemId: null,
          },
          { status: 201 },
        );
      }
      if (
        url.pathname === "/api/sessions/ses-created/corpus-items" &&
        req.method === "POST"
      ) {
        return Response.json(
          {
            kind: "corpus",
            id: "corp-2",
            title: "Confessions",
            subtitle: "Augustine",
            target: {
              kind: "work-unit",
              source: "ccel",
              workId: "augustine-confessions",
              unitKey: "book-1-ch-1",
            },
            updatedAt: "2026-12-22T12:01:00.000Z",
          },
          { status: 201 },
        );
      }
      if (url.pathname === "/api/sessions/ses-created") {
        return Response.json(
          {
            id: "ses-created",
            title: "New study session",
            lastUsedAt: "2026-12-22T12:01:00.000Z",
            messages: [],
            workspaceItems: [],
            activeWorkspaceItemId: null,
          },
          { status: 200 },
        );
      }
      return null;
    });

    const screen = await renderMockApp(autoCreateRuntime);
    await expect
      .element(screen.getByText(/Thou hast made us for thyself/u))
      .toBeVisible();

    const searchInput = screen.getByRole("textbox", { name: "Search library" });
    await userEvent.type(searchInput, "failing-query");
    await userEvent.click(screen.getByRole("button", { name: "Search" }));
    await expect
      .element(screen.getByText("Could not search the corpus library."))
      .toBeVisible();

    await userEvent.click(
      screen.getByRole("button", { name: "Open in session workspace" }),
    );
    await expect.poll(() => createdSession).toBe(true);
    await expect
      .poll(() => window.location.pathname)
      .toBe("/sessions/ses-created");
  });

  it("maps corpus reading blocks, footnotes, citing classics, and quotes cleanly", () => {
    expect(detectQuickJumpScriptureRef("")).toBeNull();
    expect(detectQuickJumpScriptureRef("a")).toBeNull();
    expect(detectQuickJumpScriptureRef("ab")).toBeNull();
    expect(detectQuickJumpScriptureRef("Ps 1")).toBe("Ps 1");
    expect(detectQuickJumpScriptureRef("  John 3:16  ")).toBe("John 3:16");
    expect(detectQuickJumpScriptureRef("1 Cor 13:4-7")).toBe("1 Cor 13:4-7");
    expect(detectQuickJumpScriptureRef("A".repeat(41))).toBeNull();
    expect(detectQuickJumpScriptureRef("not a ref")).toBeNull();
    expect(detectQuickJumpScriptureRef("see also John 3:16")).toBeNull();

    expect(parseCitingClassicKey("ccel:confessions:b1")).toEqual({
      source: "ccel",
      workId: "confessions",
      unitKey: "b1",
    });
    expect(parseCitingClassicKey("ccel:confessions:b1:c1")).toEqual({
      source: "ccel",
      workId: "confessions",
      unitKey: "b1:c1",
    });
    expect(parseCitingClassicKey("invalid")).toBeNull();
    expect(parseCitingClassicKey("bible:w1:u1")).toBeNull();
    expect(parseCitingClassicKey("ccel::u1")).toBeNull();
    expect(parseCitingClassicKey("ccel:w1:")).toBeNull();

    expect(
      formatQuoteAsBlockquoteHtml({
        label: "Ps 23:1",
        text: 'Line <1>\nLine & "2"',
      }),
    ).toBe(
      "<blockquote><p>Line &lt;1&gt;<br>Line &amp; &quot;2&quot;</p><p>Source: Ps 23:1</p></blockquote>",
    );

    const scriptureDoc = mapScriptureToDocumentView(
      {
        ...SAMPLE_SCRIPTURE,
        prevChapterRef: "John.0",
        verses: [
          ...SAMPLE_SCRIPTURE.verses,
          {
            translation: "WEB",
            translationName: "World English Bible",
            ref: "John.1.2",
            label: "2",
            heading: "The Word Became Flesh",
            text: "The same was in the beginning with God.",
            blocks: [
              {
                kind: "poetry",
                label: "2",
                ref: "John.1.2",
                lines: ["The same was in the beginning with God."],
                wordsOfJesus: true,
                noteRefs: [1],
              },
            ],
            footnotes: ["Second note"],
          },
          {
            translation: "WEB",
            translationName: "World English Bible",
            ref: "John.1.3",
            label: "3",
            heading: "",
            text: "All things were made through him.",
            blocks: [],
            footnotes: ["Third note"],
          },
        ],
        crossReferences: [
          { fromRef: "John.1.1", toRef: "Gen.1.1", votes: 25 },
          { fromRef: "John.1.1", toRef: "Prov.8.22", votes: 0 },
        ],
        citingClassics: [
          {
            workId: "confessions",
            title: "Confessions",
            authorName: "Augustine",
            unitKey: "b7",
            passageUuid: null,
            osisRef: "John.1.1",
            rawCitation: "John 1:1",
          },
        ],
      },
      [{ key: "WEB", label: "WEB" }],
      "WEB",
    );
    expect(scriptureDoc.id).toBe("scripture:John.1:WEB");
    expect(scriptureDoc.eyebrow).toBe("Scripture");
    expect(scriptureDoc.subtitle).toBe("World English Bible");
    expect(scriptureDoc.prevLabel).toBe("Previous (John.0)");
    expect(scriptureDoc.nextLabel).toBe("Next (John.2)");
    expect(scriptureDoc.footnotes).toEqual([
      "Greek: logos",
      "Second note",
      "Third note",
    ]);
    // Duplicate heading is deduplicated; noteRefs on verse 2 shifted by footnoteOffset=1 -> [2]
    expect(
      scriptureDoc.blocks.filter((b) => b.kind === "heading"),
    ).toHaveLength(1);
    expect(scriptureDoc.blocks[2]).toEqual({
      kind: "line-group",
      label: "2",
      refKey: "John.1.2",
      lines: ["The same was in the beginning with God."],
      accent: true,
      noteRefs: [2],
    });
    expect(scriptureDoc.blocks[3]).toEqual({
      kind: "paragraph",
      label: "3",
      refKey: "John.1.3",
      text: "All things were made through him.",
      noteRefs: [3],
    });
    expect(scriptureDoc.crossReferences).toEqual([
      { key: "Gen.1.1", label: "Gen.1.1", detail: "25" },
      { key: "Prov.8.22", label: "Prov.8.22" },
    ]);
    expect(scriptureDoc.citingClassics).toEqual([
      {
        key: "ccel:confessions:b7",
        label: "Confessions",
        detail: "Augustine (John 1:1)",
      },
    ]);

    const emptyScripture = mapScriptureToDocumentView(
      {
        ...SAMPLE_SCRIPTURE,
        prevChapterRef: null,
        nextChapterRef: null,
        verses: [],
      },
      [],
      null,
    );
    expect(emptyScripture.id).toBe("scripture:John.1:default");
    expect(emptyScripture.subtitle).toBe("Scripture");
    expect(emptyScripture.prevLabel).toBeNull();
    expect(emptyScripture.nextLabel).toBeNull();

    const workDoc = mapWorkUnitToDocumentView({
      ...SAMPLE_UNIT_1,
      work: { ...CONFESSIONS_WORK, authorName: "", eraLabel: null },
      prevUnitKey: "prev-u",
      nextUnitKey: null,
      blocks: [
        { kind: "heading", level: 2, text: "H" },
        { kind: "paragraph", text: "P", ref: "r1", label: "1", noteRefs: [1] },
        { kind: "blockquote", text: "Q", noteRefs: [1] },
        { kind: "list", items: ["A"] },
        { kind: "table", rows: [["X"]] },
      ],
    });
    expect(workDoc.id).toBe("ccel:augustine-confessions:book-1-ch-1");
    expect(workDoc.eyebrow).toBe("Nicene Fathers");
    expect(workDoc.subtitle).toBe("Confessions");
    expect(workDoc.prevLabel).toBe("Previous section");
    expect(workDoc.nextLabel).toBeNull();
    expect(workDoc.citingClassics).toEqual([]);
    expect(workDoc.crossReferences).toEqual([
      { key: "Ps.145.3", label: "Psalm 145:3" },
    ]);
    expect(mapOutlineNodes(SAMPLE_OUTLINE.units)).toEqual([
      {
        id: "book-1-ch-1",
        parentId: null,
        label: "Book I, Chapter 1",
        depth: 0,
        badge: "Notes",
      },
      {
        id: "book-1-ch-2",
        parentId: null,
        label: "Book I, Chapter 2",
        depth: 0,
      },
    ]);
    expect(workDoc.blocks).toEqual([
      { kind: "heading", level: 2, text: "H" },
      {
        kind: "paragraph",
        text: "P",
        refKey: "r1",
        label: "1",
        noteRefs: [1],
      },
      { kind: "blockquote", text: "Q", noteRefs: [1] },
      { kind: "list", items: ["A"] },
      { kind: "table", rows: [["X"]] },
    ]);
  });

  it("builds search payloads, facet groups, and workspace payloads deterministically", () => {
    expect(extractBibleTranslations(SAMPLE_OVERVIEW)).toEqual([
      { key: "WEB", label: "WEB" },
      { key: "KJV", label: "KJV" },
    ]);
    expect(extractBibleTranslations(null)).toEqual([]);

    expect(isValidSourceKey("ccel")).toBe(true);
    expect(isValidSourceKey("bible")).toBe(true);
    expect(isValidSourceKey("sefaria")).toBe(true);
    expect(isValidSourceKey("pseudepigrapha")).toBe(true);
    expect(isValidSourceKey("unknown")).toBe(false);

    expect(
      resolveLibraryDeepLink({
        bible: { translation: "WEB", book: "Ps", chapter: "23" },
        unit: null,
        work: null,
      }),
    ).toEqual({ kind: "scripture", ref: "Ps 23", translation: "WEB" });
    expect(
      resolveLibraryDeepLink({
        bible: null,
        unit: { source: "ccel", workId: "w1", unitKey: "u1" },
        work: null,
      }),
    ).toEqual({
      kind: "work-unit",
      source: "ccel",
      workId: "w1",
      unitKey: "u1",
    });
    expect(
      resolveLibraryDeepLink({
        bible: null,
        unit: null,
        work: { source: "sefaria", workId: "avot" },
      }),
    ).toEqual({
      kind: "work-unit",
      source: "sefaria",
      workId: "avot",
      unitKey: null,
    });
    expect(
      resolveLibraryDeepLink({
        bible: null,
        unit: { source: "invalid", workId: "w1", unitKey: "u1" },
        work: { source: "invalid", workId: "w1" },
      }),
    ).toBeNull();

    expect(resolveAdjacentTarget(null, "next")).toBeNull();
    expect(
      resolveAdjacentTarget(
        {
          kind: "scripture",
          ref: "John.1",
          translation: null,
          response: SAMPLE_SCRIPTURE,
        },
        "prev",
      ),
    ).toBeNull();
    expect(
      resolveAdjacentTarget(
        {
          kind: "scripture",
          ref: "John.1",
          translation: null,
          response: SAMPLE_SCRIPTURE,
        },
        "next",
      ),
    ).toEqual({ kind: "scripture", ref: "John.2", translation: "NRSVUE" });
    expect(
      resolveAdjacentTarget(
        {
          kind: "work-unit",
          source: "ccel",
          workId: "augustine-confessions",
          unitKey: "book-1-ch-1",
          response: SAMPLE_UNIT_1,
        },
        "next",
      ),
    ).toEqual({
      kind: "work-unit",
      source: "ccel",
      workId: "augustine-confessions",
      unitKey: "book-1-ch-2",
    });
    expect(
      resolveAdjacentTarget(
        {
          kind: "work-unit",
          source: "ccel",
          workId: "augustine-confessions",
          unitKey: "book-1-ch-1",
          response: SAMPLE_UNIT_1,
        },
        "prev",
      ),
    ).toBeNull();

    expect(pickMostRecentSessionId([])).toBeNull();
    expect(
      pickMostRecentSessionId([
        { id: "old", lastUsedAt: "2026-12-01T00:00:00Z" },
        { id: "new", lastUsedAt: "2026-12-22T00:00:00Z" },
      ]),
    ).toBe("new");

    expect(toggleSourceInList([], "ccel")).toEqual(["ccel"]);
    expect(toggleSourceInList(["ccel", "bible"], "ccel")).toEqual(["bible"]);

    expect(updateFacetRecord({}, "era", "patristic")).toEqual({
      era: "patristic",
    });
    expect(updateFacetRecord({ era: "patristic" }, "era", null)).toEqual({});

    expect(
      buildCorpusSearchPayload({
        query: "  grace ",
        selectedSources: [],
        selectedFacets: { era: "patristic" },
        authorQuery: "  ",
        mode: "all",
        notesFilter: "exclude",
        overview: SAMPLE_OVERVIEW,
        cursor: "c2",
      }),
    ).toEqual({
      query: "grace",
      scopes: [
        { source: "ccel", filters: { era: "patristic" } },
        { source: "bible" },
      ],
      mode: "all",
      notes: "exclude",
      facets: true,
      limit: 20,
      cursor: "c2",
    });

    expect(
      buildCorpusSearchPayload({
        query: "grace",
        selectedSources: [],
        selectedFacets: {},
        authorQuery: "Augustine",
        mode: "any",
        notesFilter: "include",
        overview: null,
      }),
    ).toEqual({
      query: "grace",
      scopes: [{ source: "ccel", filters: { author: "Augustine" } }],
      mode: "any",
      notes: "include",
      facets: true,
      limit: 20,
    });

    const groups = buildLibraryFacetGroups(
      {
        ...SAMPLE_OVERVIEW,
        sources: [
          ...SAMPLE_OVERVIEW.sources,
          {
            key: "sefaria",
            name: "Sefaria",
            description: "Jewish texts",
            passages: 5,
            filters: [
              {
                key: "author",
                name: "Author",
                options: "per-search",
                values: [],
              },
              { key: "empty", name: "Empty", options: "fixed", values: [] },
              {
                key: "era",
                name: "Era",
                options: "fixed",
                values: [{ key: "patristic", name: "Patristic", count: 3 }],
              },
            ],
          },
        ],
      },
      [],
      null,
      { era: "patristic" },
    );
    expect(groups).toEqual([
      {
        key: "era",
        label: "Era",
        selectedValue: "patristic",
        options: [{ value: "patristic", label: "Patristic", count: 15 }],
      },
      {
        key: "translation",
        label: "Translation",
        selectedValue: null,
        options: [
          { value: "WEB", label: "World English Bible", count: 6 },
          { value: "KJV", label: "King James Version", count: 6 },
        ],
      },
    ]);

    expect(
      buildOpenCorpusWorkspacePayload({
        kind: "scripture",
        ref: "John.1",
        translation: "WEB",
        response: SAMPLE_SCRIPTURE,
      }),
    ).toEqual({
      title: "John 1",
      subtitle: "World English Bible",
      target: { kind: "scripture", ref: "John.1", translation: "WEB" },
    });

    expect(
      buildOpenCorpusWorkspacePayload({
        kind: "scripture",
        ref: "John.1",
        translation: null,
        response: { ...SAMPLE_SCRIPTURE, verses: [] },
      }),
    ).toEqual({
      title: "John 1",
      subtitle: "Scripture",
      target: { kind: "scripture", ref: "John.1" },
    });

    expect(
      buildOpenCorpusWorkspacePayload({
        kind: "work-unit",
        source: "ccel",
        workId: "augustine-confessions",
        unitKey: "book-1-ch-1",
        response: SAMPLE_UNIT_1,
      }),
    ).toEqual({
      title: "Confessions, Book I, Chapter 1",
      subtitle: "Augustine of Hippo",
      target: {
        kind: "work-unit",
        source: "ccel",
        workId: "augustine-confessions",
        unitKey: "book-1-ch-1",
      },
    });
  });

  it("transitions corpusLibraryReducer deterministically across all actions", () => {
    expect(INITIAL_CORPUS_LIBRARY_STATE.selectedSources).toEqual([]);
    expect(INITIAL_CORPUS_LIBRARY_STATE.isLoadingReader).toBe(false);
    expect(INITIAL_CORPUS_LIBRARY_STATE.outlineNodes).toEqual([]);
    expect(INITIAL_CORPUS_LIBRARY_STATE.isBootstrapping).toBe(true);
    expect(INITIAL_CORPUS_LIBRARY_STATE.expandedBranchIds).toEqual([]);

    let s = corpusLibraryReducer(INITIAL_CORPUS_LIBRARY_STATE, {
      type: "bootstrapped",
      overview: SAMPLE_OVERVIEW,
    });
    expect(s.overview).toEqual(SAMPLE_OVERVIEW);
    expect(s.isBootstrapping).toBe(false);

    s = corpusLibraryReducer(s, {
      type: "browseBranchToggled",
      branchId: "source:bible",
    });
    expect(s.expandedBranchIds).toEqual(["source:bible"]);
    s = corpusLibraryReducer(s, {
      type: "browseBranchToggled",
      branchId: "source:ccel",
    });
    expect(s.expandedBranchIds).toEqual(["source:bible", "source:ccel"]);
    s = corpusLibraryReducer(s, {
      type: "browseBranchToggled",
      branchId: "source:bible",
    });
    expect(s.expandedBranchIds).toEqual(["source:ccel"]);
    s = corpusLibraryReducer(s, {
      type: "browseBranchToggled",
      branchId: "source:ccel",
    });
    expect(s.expandedBranchIds).toEqual([]);

    s = corpusLibraryReducer(s, {
      type: "bibleBooksBrowse",
      event: { status: "started", append: false },
    });
    expect(s.bibleBooks.isLoading).toBe(true);
    s = corpusLibraryReducer(s, {
      type: "bibleBooksBrowse",
      event: {
        status: "succeeded",
        items: SAMPLE_BIBLE_BOOKS.books.slice(0, 2),
        nextCursor: "b2",
        append: false,
      },
    });
    expect(s.bibleBooks.hasLoaded).toBe(true);
    s = corpusLibraryReducer(s, {
      type: "bibleBooksBrowse",
      event: { status: "started", append: true },
    });
    expect(s.bibleBooks.isLoadingMore).toBe(true);
    const [, book1Chr, bookPs] = SAMPLE_BIBLE_BOOKS.books;
    const chrChapters = SAMPLE_CHAPTERS_BY_BOOK["1Chr"]?.chapters ?? [];
    if (!book1Chr || !bookPs || chrChapters.length === 0) {
      throw new Error("Expected sample Bible book and chapter fixtures");
    }
    s = corpusLibraryReducer(s, {
      type: "bibleBooksBrowse",
      event: {
        status: "succeeded",
        items: [book1Chr, bookPs],
        nextCursor: null,
        append: true,
      },
    });
    expect(s.bibleBooks.items.map((b) => b.book)).toEqual([
      "Gen",
      "1Chr",
      "Ps",
    ]);
    s = corpusLibraryReducer(s, {
      type: "bibleBooksBrowse",
      event: { status: "failed", message: "boom" },
    });
    expect(s.bibleBooks.errorMessage).toBe("boom");

    s = corpusLibraryReducer(s, {
      type: "bibleChaptersBrowse",
      book: "1Chr",
      event: {
        status: "succeeded",
        items: chrChapters,
        nextCursor: null,
        append: false,
      },
    });
    expect(s.bibleChaptersByBook["1Chr"]?.items).toHaveLength(3);

    s = corpusLibraryReducer(s, {
      type: "workGroupsBrowse",
      source: "ccel",
      event: {
        status: "succeeded",
        items: SAMPLE_CCEL_GROUPS.groups,
        nextCursor: null,
        append: false,
      },
    });
    expect(s.workGroupsBySource.ccel?.items).toHaveLength(1);

    s = corpusLibraryReducer(s, {
      type: "worksGroupBrowse",
      source: "ccel",
      groupKey: "author:Augustine of Hippo",
      event: {
        status: "succeeded",
        items: [CONFESSIONS_WORK],
        nextCursor: null,
        append: false,
      },
    });
    expect(
      s.worksByGroup[workGroupSliceKey("ccel", "author:Augustine of Hippo")]
        ?.items,
    ).toHaveLength(1);

    const failedBootstrap = corpusLibraryReducer(INITIAL_CORPUS_LIBRARY_STATE, {
      type: "bootstrapFailed",
      message: "offline",
    });
    expect(failedBootstrap.isBootstrapping).toBe(false);
    expect(failedBootstrap.searchError).toBe("offline");
    s = corpusLibraryReducer(s, {
      type: "bootstrapFailed",
      message: "offline",
    });
    expect(s.searchError).toBe("offline");

    s = corpusLibraryReducer(s, { type: "queryChanged", query: "grace" });
    s = corpusLibraryReducer(s, { type: "authorChanged", author: "Augustine" });
    s = corpusLibraryReducer(s, { type: "sourceToggled", source: "ccel" });
    s = corpusLibraryReducer(s, {
      type: "facetSelected",
      groupKey: "era",
      value: "patristic",
    });
    s = corpusLibraryReducer(s, { type: "modeChanged", mode: "phrase" });
    s = corpusLibraryReducer(s, { type: "notesFilterChanged", notes: "only" });
    expect(s).toMatchObject({
      query: "grace",
      authorQuery: "Augustine",
      selectedSources: ["ccel"],
      selectedFacets: { era: "patristic" },
      mode: "phrase",
      notesFilter: "only",
    });

    s = corpusLibraryReducer(s, { type: "searchStarted", append: false });
    expect(s.isSearching).toBe(true);
    expect(s.hasSearched).toBe(true);
    expect(s.searchError).toBeNull();

    s = corpusLibraryReducer(s, {
      type: "searchSucceeded",
      response: SAMPLE_SEARCH,
      append: false,
    });
    expect(s.isSearching).toBe(false);
    expect(s.hits).toHaveLength(1);

    // Appending duplicate + new hit keeps existing and adds only the unseen hit
    const firstHit = SAMPLE_SEARCH.hits[0];
    if (!firstHit) {
      throw new Error("Expected SAMPLE_SEARCH to have a first hit");
    }
    s = corpusLibraryReducer(s, { type: "searchStarted", append: true });
    expect(s.isLoadingMore).toBe(true);
    s = corpusLibraryReducer(s, {
      type: "searchSucceeded",
      response: {
        ...SAMPLE_SEARCH,
        hits: [
          firstHit,
          { ...firstHit, id: "hit-2", title: "Book I, Chapter 2" },
        ],
      },
      append: true,
    });
    expect(s.isLoadingMore).toBe(false);
    expect(s.hits.map((h) => h.id)).toEqual([firstHit.id, "hit-2"]);

    // searchFailed clears both isSearching and isLoadingMore
    s = corpusLibraryReducer(s, { type: "searchStarted", append: true });
    s = corpusLibraryReducer(s, { type: "searchFailed", message: "boom" });
    expect(s.isSearching).toBe(false);
    expect(s.isLoadingMore).toBe(false);
    expect(s.searchError).toBe("boom");

    s = corpusLibraryReducer(s, { type: "searchCleared" });
    expect(s.hasSearched).toBe(false);
    expect(s.hits).toEqual([]);
    expect(s.searchResponse).toBeNull();
    expect(s.searchError).toBeNull();

    s = corpusLibraryReducer(s, { type: "filtersCleared" });
    expect(s.selectedSources).toEqual([]);
    expect(s.selectedFacets).toEqual({});
    expect(s.authorQuery).toBe("");
    expect(s.mode).toBe("any");
    expect(s.notesFilter).toBe("include");

    s = corpusLibraryReducer(s, { type: "readerLoading", clearOutline: true });
    expect(s.isLoadingReader).toBe(true);
    expect(s.outlineNodes).toEqual([]);

    s = corpusLibraryReducer(s, {
      type: "readerLoaded",
      target: {
        kind: "work-unit",
        source: "ccel",
        workId: "augustine-confessions",
        unitKey: "book-1-ch-1",
        response: SAMPLE_UNIT_1,
      },
      outline: SAMPLE_OUTLINE.units,
    });
    expect(s.isLoadingReader).toBe(false);
    expect(s.outlineNodes).toHaveLength(2);

    // readerLoading with clearOutline: false preserves the current outline
    s = corpusLibraryReducer(s, { type: "readerLoading", clearOutline: false });
    expect(s.outlineNodes).toHaveLength(2);

    s = corpusLibraryReducer(s, {
      type: "readerFailed",
      message: "not found",
      outline: [],
    });
    expect(s.isLoadingReader).toBe(false);
    expect(s.readerError).toBe("not found");
    expect(s.outlineNodes).toEqual([]);
  });

  it("handles corpus-mappers edge cases for quick-jump refs, footnotes, and translations", () => {
    // Quick-jump length & regex boundaries
    expect(detectQuickJumpScriptureRef("Jn")).toBeNull();
    expect(detectQuickJumpScriptureRef("A 1")).toBeNull();
    expect(detectQuickJumpScriptureRef("Ab 1")).toBe("Ab 1");
    expect(detectQuickJumpScriptureRef("John 1:1 extra")).toBeNull();
    expect(detectQuickJumpScriptureRef("1  John 1")).toBe("1  John 1");
    expect(detectQuickJumpScriptureRef("Song   of 1:1-12")).toBe(
      "Song   of 1:1-12",
    );
    expect(detectQuickJumpScriptureRef("John  1")).toBe("John  1");
    expect(detectQuickJumpScriptureRef("John! 1")).toBeNull();
    expect(detectQuickJumpScriptureRef("123 1")).toBeNull();
    expect(detectQuickJumpScriptureRef(`${"A".repeat(38)} 1`)).toBe(
      `${"A".repeat(38)} 1`,
    );
    expect(detectQuickJumpScriptureRef(`${"A".repeat(39)} 1`)).toBeNull();

    // extractBibleTranslations filters strictly to source === "bible" and filter === "translation"
    expect(
      extractBibleTranslations({
        indexed: true,
        totalPassages: 10,
        sources: [
          {
            key: "ccel",
            name: "Classics",
            description: "Christian classics",
            passages: 5,
            filters: [
              {
                key: "translation",
                name: "Ignored",
                options: "fixed",
                values: [{ key: "LATIN", name: "Latin", count: 5 }],
              },
            ],
          },
          {
            key: "bible",
            name: "Bible",
            description: "Scripture",
            passages: 5,
            filters: [
              {
                key: "era",
                name: "Era",
                options: "fixed",
                values: [{ key: "NT", name: "New Testament", count: 5 }],
              },
              {
                key: "translation",
                name: "Translation",
                options: "fixed",
                values: [
                  { key: "BSB", name: "Berean Standard Bible", count: 5 },
                ],
              },
            ],
          },
        ],
      }),
    ).toEqual([{ key: "BSB", label: "BSB" }]);

    // Multi-verse footnote offset shifting for both structured blocks and fallback paragraphs
    const multiVerseScripture: ScriptureReadingResponse = {
      ...SAMPLE_SCRIPTURE,
      verses: [
        {
          translation: "BSB",
          translationName: "Berean Standard Bible",
          label: "1",
          ref: "John.1.1",
          heading: "The Word",
          text: "First verse.",
          footnotes: ["First note."],
          blocks: [
            {
              kind: "poetry",
              lines: ["Line one"],
              wordsOfJesus: false,
              noteRefs: [1],
            },
          ],
        },
        {
          translation: "BSB",
          translationName: "Berean Standard Bible",
          label: "2",
          ref: "John.1.2",
          heading: "The Word",
          text: "Second verse.",
          footnotes: ["Second note."],
          blocks: [
            {
              kind: "paragraph",
              text: "Second verse.",
              noteRefs: [1],
            },
          ],
        },
        {
          translation: "BSB",
          translationName: "Berean Standard Bible",
          label: "3",
          ref: "John.1.3",
          heading: "",
          text: "Third verse.",
          footnotes: ["Third note A.", "Third note B."],
          blocks: [],
        },
      ],
    };
    const mappedScripture = mapScriptureToDocumentView(
      multiVerseScripture,
      [{ key: "BSB", label: "BSB" }],
      null,
    );
    expect(mappedScripture.activeTranslation).toBe("BSB");
    expect(mappedScripture.footnotes).toEqual([
      "First note.",
      "Second note.",
      "Third note A.",
      "Third note B.",
    ]);
    // Verse 1 poetry keeps accent: false and noteRefs: [1]
    expect(mappedScripture.blocks[1]).toMatchObject({
      kind: "line-group",
      accent: false,
      noteRefs: [1],
    });
    // Verse 2 block noteRefs shifted by footnoteOffset (1 -> 2)
    expect(mappedScripture.blocks[2]).toMatchObject({
      kind: "paragraph",
      noteRefs: [2],
    });
    // Verse 3 fallback paragraph noteRefs shifted by footnoteOffset (2 -> [3, 4])
    expect(mappedScripture.blocks[3]).toMatchObject({
      kind: "paragraph",
      noteRefs: [3, 4],
    });

    // mapWorkUnitToDocumentView falls back to collectionName when authorName is empty
    const unitView = mapWorkUnitToDocumentView({
      ...SAMPLE_UNIT_1,
      work: { ...SAMPLE_UNIT_1.work, authorName: "" },
      prevUnitKey: null,
      nextUnitKey: null,
    });
    expect(unitView.eyebrow).toBe("Nicene Fathers");
    expect(unitView.prevLabel).toBeNull();
    expect(unitView.nextLabel).toBeNull();

    // parseCitingClassicKey edge cases
    expect(parseCitingClassicKey("bible:gen:1")).toBeNull();
    expect(parseCitingClassicKey("ccel:only")).toBeNull();
    expect(parseCitingClassicKey("ccel::unit")).toBeNull();
    expect(parseCitingClassicKey("ccel:work:")).toBeNull();
    expect(parseCitingClassicKey("ccel:work:ch:1")).toEqual({
      source: "ccel",
      workId: "work",
      unitKey: "ch:1",
    });
  });

  it("orders Bible books canonically with deduplicated numeric chapters and opens chapter in Bible reader", async () => {
    const scriptureUrls: string[] = [];
    const runtime = createMockApiRuntime((url) => {
      if (url.pathname === "/api/corpus/scripture") {
        scriptureUrls.push(url.toString());
        return Response.json(
          {
            ...SAMPLE_SCRIPTURE,
            osisRef: "1Chr.10",
            displayLabel: "1 Chronicles 10",
            book: "1Chr",
            bookName: "1 Chronicles",
            startChapter: 10,
            endChapter: 10,
            prevChapterRef: "1Chr.9",
            nextChapterRef: "1Chr.11",
          },
          { status: 200 },
        );
      }
      return corpusBaseFallback(url);
    }, activeRuntimes);

    const screen = await renderMockApp(runtime);
    await expandBible(screen);

    const collectionsNav = screen
      .getByRole("navigation", { name: "Collections" })
      .element();
    await expect
      .element(screen.getByRole("button", { name: /1 Chronicles/u }))
      .toBeVisible();
    const bookTexts = Array.from(
      collectionsNav.querySelectorAll('button[data-tree-branch="true"]'),
    ).map((el) => el.textContent ?? "");
    expect(bookTexts.findIndex((t) => t.includes("Genesis"))).toBeLessThan(
      bookTexts.findIndex((t) => t.includes("1 Chronicles")),
    );
    expect(bookTexts.findIndex((t) => t.includes("1 Chronicles"))).toBeLessThan(
      bookTexts.findIndex((t) => t.includes("Psalms")),
    );
    expect(bookTexts.findIndex((t) => t.includes("Psalms"))).toBeLessThan(
      bookTexts.findIndex((t) => t.includes("John")),
    );

    await userEvent.click(
      screen.getByRole("button", { name: /1 Chronicles/u }),
    );
    await expect
      .element(screen.getByRole("button", { name: "1 Chronicles 10" }))
      .toBeVisible();

    const chLabels = Array.from(
      collectionsNav.querySelectorAll(
        'button[data-tree-node-id^="bible-chapter:"]',
      ),
    ).map((el) => el.textContent ?? "");
    expect(chLabels).toEqual([
      "1 Chronicles 1",
      "1 Chronicles 2",
      "1 Chronicles 10",
    ]);

    await userEvent.click(
      screen.getByRole("button", { name: "1 Chronicles 10" }),
    );
    await expect
      .element(screen.getByRole("heading", { name: "1 Chronicles 10" }))
      .toBeVisible();
    expect(window.location.pathname).toBe("/library/bible/WEB/1Chr/10");
    expect(
      screen.getByRole("navigation", { name: "Contents" }).query(),
    ).toBeNull();
    expect(scriptureUrls.some((u) => u.includes("ref=1Chr.10"))).toBe(true);
    await expect
      .element(screen.getByRole("button", { name: "1 Chronicles 10" }))
      .toHaveAttribute("aria-current", "true");
  });

  it("lazily pages large collections, flattens single self-collection sources, retries branch errors, and collapses desktop search", async () => {
    let failGroupsOnce = true;
    const requestedGroupCursors: Array<string | null> = [];
    const requestedWorkCursors: Array<string | null> = [];

    const runtime = createMockApiRuntime(async (url, req) => {
      if (url.pathname === "/api/corpus/sources") {
        return Response.json(OVERVIEW_WITH_PSEUDEPIGRAPHA, { status: 200 });
      }
      if (url.pathname === "/api/corpus/search" && req.method === "POST") {
        return Response.json(SAMPLE_SEARCH, { status: 200 });
      }
      if (url.pathname === "/api/corpus/work-groups") {
        const src = url.searchParams.get("source");
        if (src === "pseudepigrapha") {
          return Response.json(PSEUDEPIGRAPHA_SELF_GROUPS, { status: 200 });
        }
        if (failGroupsOnce) {
          failGroupsOnce = false;
          return Response.json({}, { status: 500 });
        }
        const cursor = url.searchParams.get("cursor");
        requestedGroupCursors.push(cursor);
        return Response.json(
          cursor
            ? {
                nextCursor: null,
                groups: [
                  {
                    key: "author:Thomas Aquinas",
                    kind: "author",
                    label: "Thomas Aquinas",
                    workCount: 1,
                  },
                ],
              }
            : {
                nextCursor: "grp-2",
                groups: [
                  {
                    key: "author:Augustine of Hippo",
                    kind: "author",
                    label: "Augustine of Hippo",
                    workCount: 2,
                  },
                ],
              },
          { status: 200 },
        );
      }
      if (url.pathname === "/api/corpus/works") {
        const src = url.searchParams.get("source");
        if (src === "pseudepigrapha") {
          return Response.json(
            {
              nextCursor: null,
              works: [makePseudepigraphaWork("1-enoch", "1 Enoch")],
            },
            { status: 200 },
          );
        }
        const cursor = url.searchParams.get("cursor");
        requestedWorkCursors.push(cursor);
        return Response.json(
          cursor
            ? {
                nextCursor: null,
                works: [
                  {
                    ...CONFESSIONS_WORK,
                    workId: "augustine-city",
                    title: "City of God",
                  },
                ],
              }
            : { nextCursor: "wrk-2", works: [CONFESSIONS_WORK] },
          { status: 200 },
        );
      }
      return baseCorpusHandler(url) ?? Response.json({}, { status: 404 });
    }, activeRuntimes);

    const screen = await renderMockApp(runtime);

    // No upfront /api/corpus/works or /api/corpus/work-groups before expanding
    expect(requestedGroupCursors).toEqual([]);
    expect(requestedWorkCursors).toEqual([]);

    // Expand Christian Classics -> error -> Retry -> page 1 -> Load more -> page 2
    await userEvent.click(
      screen.getByRole("button", { name: "Christian Classics" }),
    );
    await expect
      .element(screen.getByText("Could not load collections."))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await expect
      .element(screen.getByRole("button", { name: /Augustine of Hippo/u }))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await expect
      .element(screen.getByRole("button", { name: /Thomas Aquinas/u }))
      .toBeVisible();
    expect(requestedGroupCursors).toEqual([null, "grp-2"]);

    // Expand Augustine of Hippo -> page 1 works -> Load more -> page 2 works
    await userEvent.click(
      screen.getByRole("button", { name: /Augustine of Hippo/u }),
    );
    await expect
      .element(screen.getByRole("button", { name: "Confessions" }))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await expect
      .element(screen.getByRole("button", { name: "City of God" }))
      .toBeVisible();
    expect(requestedWorkCursors).toEqual([null, "wrk-2"]);

    // Flattened single self-collection: Pseudepigrapha shows "1 Enoch" directly without wrapper row
    await userEvent.click(
      screen.getByRole("button", { name: "Old Testament Pseudepigrapha" }),
    );
    await expect
      .element(screen.getByRole("button", { name: "1 Enoch" }))
      .toBeVisible();

    // Search, collapse desktop search, verify hidden input, re-expand and verify state preserved
    await submitLibrarySearch(screen, "restless");
    await expect
      .element(screen.getByText("Confessions, Book I, Chapter 1"))
      .toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Collapse search" }),
    );
    expect(
      screen.getByRole("textbox", { name: "Search library" }).query(),
    ).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Expand search" }),
    );
    await expect
      .element(screen.getByRole("textbox", { name: "Search library" }))
      .toHaveValue("restless");
    await expect
      .element(screen.getByText("Confessions, Book I, Chapter 1"))
      .toBeVisible();
  });

  it("auto-expands and pins active deep-link items beyond page 1 and tests browse helpers", async () => {
    window.history.replaceState(
      null,
      "",
      "/library/ccel/augustine-confessions/book-1-ch-1",
    );
    const runtime = createMockApiRuntime((url) => {
      if (url.pathname === "/api/corpus/work-groups") {
        // Return a different page-1 group so Augustine must be pinned
        return Response.json(
          {
            nextCursor: "next-g",
            groups: [
              {
                key: "author:Anselm",
                kind: "author",
                label: "Anselm",
                workCount: 1,
              },
            ],
          },
          { status: 200 },
        );
      }
      if (url.pathname === "/api/corpus/works") {
        // Return empty page 1 so Confessions must be pinned
        return Response.json(
          { nextCursor: "next-w", works: [] },
          { status: 200 },
        );
      }
      return baseCorpusHandler(url) ?? Response.json({}, { status: 404 });
    }, activeRuntimes);

    const screen = await renderMockApp(runtime);
    await expect
      .element(screen.getByRole("button", { name: "Confessions" }))
      .toHaveAttribute("aria-current", "true");

    // Pure browse helper branch checks
    expect(isWorkSourceKey("ccel")).toBe(true);
    expect(isWorkSourceKey("bible")).toBe(false);
    expect(parseBrowseBranchId("source:bible")).toEqual({
      kind: "source",
      source: "bible",
    });
    expect(parseBrowseBranchId("source:invalid")).toBeNull();
    expect(parseBrowseBranchId("bible-book:Ps")).toEqual({
      kind: "bible-book",
      book: "Ps",
    });
    expect(parseBrowseBranchId("bible-book:")).toBeNull();
    expect(parseBrowseBranchId("group:ccel:author:A: B")).toEqual({
      kind: "work-group",
      source: "ccel",
      groupKey: "author:A: B",
    });
    expect(parseBrowseBranchId("group:invalid")).toBeNull();
    expect(parseBrowseBranchId("group:ccelx")).toBeNull();
    expect(parseBrowseBranchId("group:bible:x")).toBeNull();
    expect(parseBrowseBranchId("ccel:author:Augustine")).toBeNull();
    expect(parseBrowseBranchId("xxxxxxccel:author:A")).toBeNull();
    expect(parseBrowseBranchId("unknown:1")).toBeNull();

    expect(parseBrowseLeafId("bible-chapter:1Chr:10")).toEqual({
      kind: "bible-chapter",
      book: "1Chr",
      chapter: 10,
    });
    expect(parseBrowseLeafId("work:ccel:aug/conf:1")).toEqual({
      kind: "work",
      source: "ccel",
      workId: "aug/conf:1",
    });
    for (const badLeaf of [
      "bible-chapter:11",
      "bible-chapter::1",
      "bible-chapter:Ps:0",
      "bible-chapter:Ps:1.5",
      "ccel:confessions",
      "work:ccelx",
      "work::id",
      "work:ccel:",
      "work:bible:Ps",
      "xxxxxccel:aug",
      "other:1",
    ]) {
      expect(() => parseBrowseLeafId(badLeaf)).toThrow(
        `Invalid browse leaf id: ${badLeaf}`,
      );
    }

    expect(
      deriveWorkBrowseGroup({
        authorId: "aug",
        authorName: "Augustine",
        collection: "",
        collectionName: "",
      }),
    ).toEqual({ key: "author:Augustine", kind: "author", label: "Augustine" });
    expect(
      deriveWorkBrowseGroup({
        authorId: "id_only",
        authorName: " ",
        collection: "",
        collectionName: "",
      }),
    ).toEqual({ key: "author-id:id_only", kind: "author", label: "id_only" });
    expect(
      deriveWorkBrowseGroup({
        authorId: null,
        authorName: "",
        collection: "mishnah",
        collectionName: "Mishnah",
      }),
    ).toEqual({
      key: "collection:mishnah",
      kind: "collection",
      label: "Mishnah",
    });
    expect(
      deriveWorkBrowseGroup({
        authorId: null,
        authorName: "",
        collection: "",
        collectionName: "",
      }),
    ).toEqual({ key: "collection:", kind: "collection", label: "General" });

    expect(
      isSingleSelfCollection("pseudepigrapha", {
        ...EMPTY_BROWSE_SLICE,
        hasLoaded: true,
        items: [
          {
            key: "collection:pseudepigrapha",
            kind: "collection",
            label: "Old Testament Pseudepigrapha",
            workCount: 23,
          },
        ],
      }),
    ).toBe(true);
    expect(
      isSingleSelfCollection("ccel", {
        ...EMPTY_BROWSE_SLICE,
        hasLoaded: true,
        nextCursor: "more",
        items: [
          {
            key: "collection:ccel",
            kind: "collection",
            label: "CCEL",
            workCount: 1,
          },
        ],
      }),
    ).toBe(false);

    expect(resolveActiveBrowseInfo(null)).toBeNull();
    expect(
      resolveActiveBrowseInfo({
        kind: "scripture",
        ref: "John.1",
        translation: "WEB",
        response: SAMPLE_SCRIPTURE,
      }),
    ).toEqual({
      activeLeafId: bibleChapterLeafId("John", 1),
      ancestorBranchIds: [sourceBranchId("bible"), bibleBookBranchId("John")],
    });
    expect(
      resolveActiveBrowseInfo({
        kind: "work-unit",
        source: "bible",
        workId: "Ps.23",
        unitKey: "Ps.23",
        response: SAMPLE_UNIT_1,
      }),
    ).toBeNull();

    const pinnedBibleTree = buildCorpusBrowseTree({
      overview: null,
      expandedBranchIds: [sourceBranchId("bible"), bibleBookBranchId("John")],
      bibleBooks: {
        ...EMPTY_BROWSE_SLICE,
        hasLoaded: true,
        items: [{ book: "Gen", bookName: "Genesis", ord: 1, chapterCount: 50 }],
      },
      bibleChaptersByBook: {},
      workGroupsBySource: {},
      worksByGroup: {},
      readerTarget: {
        kind: "scripture",
        ref: "John.1",
        translation: "WEB",
        response: SAMPLE_SCRIPTURE,
      },
    });
    expect(pinnedBibleTree.activeLeafId).toBe("bible-chapter:John:1");
    expect(pinnedBibleTree.nodes[0]).toMatchObject({
      kind: "branch",
      id: "source:bible",
      label: "Bible",
      isExpanded: true,
      children: [
        { id: "bible-book:Gen", label: "Genesis", isExpanded: false },
        {
          id: "bible-book:John",
          label: "John",
          isExpanded: true,
          children: [
            {
              id: "bible-chapter:John:1",
              label: "John 1",
              isActive: true,
            },
          ],
        },
      ],
    });

    const collapsedBibleTree = buildCorpusBrowseTree({
      overview: null,
      expandedBranchIds: [],
      bibleBooks: EMPTY_BROWSE_SLICE,
      bibleChaptersByBook: {},
      workGroupsBySource: {},
      worksByGroup: {},
      readerTarget: {
        kind: "scripture",
        ref: "John.1",
        translation: "WEB",
        response: SAMPLE_SCRIPTURE,
      },
    });
    expect(collapsedBibleTree.nodes[0]).toMatchObject({
      isExpanded: false,
      children: [{ id: "bible-book:John", isExpanded: false }],
    });

    const pinnedWorkTree = buildCorpusBrowseTree({
      overview: null,
      expandedBranchIds: [
        sourceBranchId("ccel"),
        workGroupBranchId("ccel", "author:Augustine of Hippo"),
      ],
      bibleBooks: EMPTY_BROWSE_SLICE,
      bibleChaptersByBook: {},
      workGroupsBySource: {},
      worksByGroup: {},
      readerTarget: {
        kind: "work-unit",
        source: "ccel",
        workId: "augustine-confessions",
        unitKey: "book-1-ch-1",
        response: SAMPLE_UNIT_1,
      },
    });
    expect(pinnedWorkTree.activeLeafId).toBe(
      workLeafId("ccel", "augustine-confessions"),
    );
  });

  it("covers reducer slice deduplication, helper boundary cases, and browse fallback labels", () => {
    // Reducer: started/failed/succeeded append & deduplication across all 4 browse slices
    const [genBook, chrBook, psBook] = SAMPLE_BIBLE_BOOKS.books;
    const chrChapters = SAMPLE_CHAPTERS_BY_BOOK["1Chr"]?.chapters ?? [];
    if (!genBook || !chrBook || !psBook || chrChapters.length < 3) {
      throw new Error("Expected Bible fixtures");
    }
    const [ch1, ch2, ch10] = chrChapters;
    if (!ch1 || !ch2 || !ch10) {
      throw new Error("Expected 1Chr chapter fixtures");
    }

    let s = corpusLibraryReducer(INITIAL_CORPUS_LIBRARY_STATE, {
      type: "bibleBooksBrowse",
      event: { status: "started", append: true },
    });
    expect(s.bibleBooks.isLoadingMore).toBe(true);
    s = corpusLibraryReducer(s, {
      type: "bibleBooksBrowse",
      event: { status: "failed", message: "books err" },
    });
    expect(s.bibleBooks.isLoading).toBe(false);
    expect(s.bibleBooks.isLoadingMore).toBe(false);
    expect(s.bibleBooks.errorMessage).toBe("books err");

    // Chapters slice: initial load, append with duplicate, failed resets loading
    s = corpusLibraryReducer(s, {
      type: "bibleChaptersBrowse",
      book: "1Chr",
      event: { status: "started", append: false },
    });
    expect(s.bibleChaptersByBook["1Chr"]?.isLoading).toBe(true);
    s = corpusLibraryReducer(s, {
      type: "bibleChaptersBrowse",
      book: "1Chr",
      event: {
        status: "succeeded",
        items: [ch1],
        nextCursor: "ch-2",
        append: false,
      },
    });
    s = corpusLibraryReducer(s, {
      type: "bibleChaptersBrowse",
      book: "1Chr",
      event: { status: "started", append: true },
    });
    expect(s.bibleChaptersByBook["1Chr"]?.isLoadingMore).toBe(true);
    s = corpusLibraryReducer(s, {
      type: "bibleChaptersBrowse",
      book: "1Chr",
      event: {
        status: "succeeded",
        items: [ch1, ch2],
        nextCursor: null,
        append: true,
      },
    });
    expect(s.bibleChaptersByBook["1Chr"]?.items.map((c) => c.chapter)).toEqual([
      1, 2,
    ]);
    expect(s.bibleChaptersByBook["1Chr"]?.isLoadingMore).toBe(false);
    expect(s.bibleChaptersByBook["1Chr"]?.isLoading).toBe(false);
    s = corpusLibraryReducer(s, {
      type: "bibleChaptersBrowse",
      book: "1Chr",
      event: { status: "failed", message: "ch err" },
    });
    expect(s.bibleChaptersByBook["1Chr"]?.isLoading).toBe(false);
    expect(s.bibleChaptersByBook["1Chr"]?.isLoadingMore).toBe(false);

    // Work groups slice: append deduplication
    const grpA = {
      key: "author:A",
      kind: "author" as const,
      label: "A",
      workCount: 1,
    };
    const grpB = {
      key: "author:B",
      kind: "author" as const,
      label: "B",
      workCount: 2,
    };
    s = corpusLibraryReducer(s, {
      type: "workGroupsBrowse",
      source: "ccel",
      event: {
        status: "succeeded",
        items: [grpA],
        nextCursor: "g-2",
        append: false,
      },
    });
    s = corpusLibraryReducer(s, {
      type: "workGroupsBrowse",
      source: "ccel",
      event: {
        status: "succeeded",
        items: [grpA, grpB],
        nextCursor: null,
        append: true,
      },
    });
    expect(s.workGroupsBySource.ccel?.items.map((g) => g.key)).toEqual([
      "author:A",
      "author:B",
    ]);

    // Works slice: append deduplication by source:workId
    const secondWork = {
      ...CONFESSIONS_WORK,
      workId: "augustine-city",
      title: "City of God",
    };
    s = corpusLibraryReducer(s, {
      type: "worksGroupBrowse",
      source: "ccel",
      groupKey: "author:Augustine of Hippo",
      event: {
        status: "succeeded",
        items: [CONFESSIONS_WORK],
        nextCursor: "w-2",
        append: false,
      },
    });
    s = corpusLibraryReducer(s, {
      type: "worksGroupBrowse",
      source: "ccel",
      groupKey: "author:Augustine of Hippo",
      event: {
        status: "succeeded",
        items: [CONFESSIONS_WORK, secondWork],
        nextCursor: null,
        append: true,
      },
    });
    expect(
      s.worksByGroup[
        workGroupSliceKey("ccel", "author:Augustine of Hippo")
      ]?.items.map((w) => w.workId),
    ).toEqual(["augustine-confessions", "augustine-city"]);

    // mergeExpandedBranchIds deduplicates already-present branch IDs and handles source:"bible" work-unit
    const beforeExpanded = s.expandedBranchIds;
    s = corpusLibraryReducer(s, {
      type: "readerLoaded",
      target: {
        kind: "work-unit",
        source: "bible",
        workId: "Ps.23",
        unitKey: "Ps.23",
        response: SAMPLE_UNIT_1,
      },
    });
    expect(s.expandedBranchIds).toBe(beforeExpanded);

    s = corpusLibraryReducer(s, {
      type: "readerLoaded",
      target: {
        kind: "scripture",
        ref: "John.1",
        translation: "WEB",
        response: SAMPLE_SCRIPTURE,
      },
    });
    expect(s.expandedBranchIds).toEqual(["source:bible", "bible-book:John"]);
    const afterFirstExpand = s.expandedBranchIds;
    s = corpusLibraryReducer(s, {
      type: "readerLoaded",
      target: {
        kind: "scripture",
        ref: "John.1",
        translation: "WEB",
        response: SAMPLE_SCRIPTURE,
      },
    });
    expect(s.expandedBranchIds).toBe(afterFirstExpand);

    // Check explicit non-zero `status` fallback in reducer throws
    expect(() =>
      corpusLibraryReducer(INITIAL_CORPUS_LIBRARY_STATE, {
        type: "bibleBooksBrowse",
        event: {
          status: "" as "succeeded",
          items: [],
          nextCursor: null,
          append: false,
        },
      }),
    ).toThrow("Unknown browse event status: ");
    // Helper boundary tests
    expect(EMPTY_BROWSE_SLICE).toEqual({
      items: [],
      nextCursor: null,
      hasLoaded: false,
      isLoading: false,
      isLoadingMore: false,
      errorMessage: null,
    });
    expect(isWorkSourceKey("sefaria")).toBe(true);
    expect(isWorkSourceKey("pseudepigrapha")).toBe(true);

    expect(parseBrowseBranchId("group::foo")).toBeNull();
    expect(parseBrowseBranchId("group:ccel:")).toBeNull();
    expect(parseBrowseLeafId("bible-chapter:Ps:1")).toEqual({
      kind: "bible-chapter",
      book: "Ps",
      chapter: 1,
    });
    expect(needsInitialBrowseLoad(undefined)).toBe(true);
    expect(needsInitialBrowseLoad(EMPTY_BROWSE_SLICE)).toBe(true);
    expect(
      needsInitialBrowseLoad({ ...EMPTY_BROWSE_SLICE, hasLoaded: true }),
    ).toBe(false);
    expect(
      needsInitialBrowseLoad({ ...EMPTY_BROWSE_SLICE, isLoading: true }),
    ).toBe(false);
    expect(
      needsInitialBrowseLoad({ ...EMPTY_BROWSE_SLICE, errorMessage: "err" }),
    ).toBe(false);

    const selfSliceLoaded = {
      ...EMPTY_BROWSE_SLICE,
      hasLoaded: true,
      items: [
        {
          key: "collection:pseudepigrapha",
          kind: "collection" as const,
          label: "OTP",
          workCount: 1,
        },
      ],
    };
    const browseSlicesFixture = {
      expandedBranchIds: [
        "bad-branch",
        "source:bible",
        "bible-book:1Chr",
        "source:ccel",
        "source:pseudepigrapha",
        "group:ccel:author:Augustine of Hippo",
      ],
      bibleBooks: { ...EMPTY_BROWSE_SLICE, nextCursor: "b-2" },
      bibleChaptersByBook: {
        "1Chr": { ...EMPTY_BROWSE_SLICE, hasLoaded: true, nextCursor: "c-2" },
      },
      workGroupsBySource: {
        ccel: { ...EMPTY_BROWSE_SLICE, isLoading: true, nextCursor: "g-2" },
        pseudepigrapha: selfSliceLoaded,
      },
      worksByGroup: {
        [workGroupSliceKey("pseudepigrapha", "collection:pseudepigrapha")]: {
          ...EMPTY_BROWSE_SLICE,
          errorMessage: "err",
          nextCursor: "pw-2",
        },
        [workGroupSliceKey("ccel", "author:Augustine of Hippo")]: {
          ...EMPTY_BROWSE_SLICE,
          nextCursor: "w-2",
        },
      },
    };
    expect(resolveAutoBrowseTargets(browseSlicesFixture)).toEqual([
      { kind: "bible-books", cursor: null },
      {
        kind: "works",
        source: "ccel",
        groupKey: "author:Augustine of Hippo",
        cursor: null,
      },
    ]);
    expect(
      resolveAutoBrowseTargets({
        ...browseSlicesFixture,
        expandedBranchIds: ["source:pseudepigrapha"],
        worksByGroup: {},
      }),
    ).toEqual([
      {
        kind: "works",
        source: "pseudepigrapha",
        groupKey: "collection:pseudepigrapha",
        cursor: null,
      },
    ]);
    expect(
      resolveManualBrowseTargets("bad-branch", false, browseSlicesFixture),
    ).toEqual([]);
    expect(
      resolveManualBrowseTargets("source:sefaria", true, browseSlicesFixture),
    ).toEqual([]);
    expect(
      resolveManualBrowseTargets("source:bible", true, browseSlicesFixture),
    ).toEqual([{ kind: "bible-books", cursor: "b-2" }]);
    expect(
      resolveManualBrowseTargets("source:bible", false, browseSlicesFixture),
    ).toEqual([{ kind: "bible-books", cursor: null }]);
    expect(
      resolveManualBrowseTargets("bible-book:1Chr", true, browseSlicesFixture),
    ).toEqual([{ kind: "bible-chapters", book: "1Chr", cursor: "c-2" }]);
    expect(
      resolveManualBrowseTargets("source:ccel", true, browseSlicesFixture),
    ).toEqual([{ kind: "work-groups", source: "ccel", cursor: "g-2" }]);
    expect(
      resolveManualBrowseTargets(
        "source:pseudepigrapha",
        true,
        browseSlicesFixture,
      ),
    ).toEqual([
      {
        kind: "works",
        source: "pseudepigrapha",
        groupKey: "collection:pseudepigrapha",
        cursor: "pw-2",
      },
    ]);
    expect(
      resolveManualBrowseTargets(
        "group:ccel:author:Augustine of Hippo",
        true,
        browseSlicesFixture,
      ),
    ).toEqual([
      {
        kind: "works",
        source: "ccel",
        groupKey: "author:Augustine of Hippo",
        cursor: "w-2",
      },
    ]);
    expect(
      resolveManualBrowseTargets("bible-book:Ps", true, browseSlicesFixture),
    ).toEqual([]);

    expect(
      deriveWorkBrowseGroup({
        authorId: "  id_trim  ",
        authorName: "  ",
        collection: "",
        collectionName: "",
      }),
    ).toEqual({ key: "author-id:id_trim", kind: "author", label: "id_trim" });
    expect(
      deriveWorkBrowseGroup({
        authorId: null,
        authorName: "",
        collection: "  mishnah  ",
        collectionName: "  Mishnah  ",
      }),
    ).toEqual({
      key: "collection:mishnah",
      kind: "collection",
      label: "Mishnah",
    });

    expect(isSingleSelfCollection("pseudepigrapha", undefined)).toBe(false);
    expect(
      isSingleSelfCollection("pseudepigrapha", {
        ...EMPTY_BROWSE_SLICE,
        hasLoaded: false,
        items: [
          {
            key: "collection:pseudepigrapha",
            kind: "collection",
            label: "Old Testament Pseudepigrapha",
            workCount: 1,
          },
        ],
      }),
    ).toBe(false);
    expect(
      isSingleSelfCollection("pseudepigrapha", {
        ...EMPTY_BROWSE_SLICE,
        hasLoaded: true,
        items: [
          {
            key: "collection:other",
            kind: "collection",
            label: "Other",
            workCount: 1,
          },
        ],
      }),
    ).toBe(false);
    expect(
      isSingleSelfCollection("pseudepigrapha", {
        ...EMPTY_BROWSE_SLICE,
        hasLoaded: true,
        items: [],
      }),
    ).toBe(false);
    expect(
      isSingleSelfCollection("pseudepigrapha", {
        ...EMPTY_BROWSE_SLICE,
        hasLoaded: true,
        items: [
          {
            key: "collection:",
            kind: "collection",
            label: "Empty",
            workCount: 1,
          },
          {
            key: "pseudepigrapha",
            kind: "collection",
            label: "Split",
            workCount: 1,
          },
        ],
      }),
    ).toBe(false);
    expect(
      isSingleSelfCollection("pseudepigrapha", {
        ...EMPTY_BROWSE_SLICE,
        hasLoaded: true,
        items: [
          {
            key: "collection:pseudepigrapha",
            kind: "collection",
            label: "OTP",
            workCount: 1,
          },
          {
            key: "collection:extra",
            kind: "collection",
            label: "Extra",
            workCount: 1,
          },
        ],
      }),
    ).toBe(false);

    // buildCorpusBrowseTree: overview ordering, passages === 0 skipped unless active, fallback labels, counts, hasMore, sorting
    const orderedTree = buildCorpusBrowseTree({
      overview: {
        indexed: true,
        totalPassages: 10,
        sources: [
          {
            key: "pseudepigrapha",
            name: "OTP",
            description: "",
            passages: 0,
            filters: [],
          },
          {
            key: "sefaria",
            name: "Sefaria",
            description: "",
            passages: 3,
            filters: [],
          },
          {
            key: "ccel",
            name: "CCEL",
            description: "",
            passages: 2,
            filters: [],
          },
          {
            key: "bible",
            name: "Holy Scriptures",
            description: "",
            passages: 5,
            filters: [],
          },
        ],
      },
      expandedBranchIds: [
        sourceBranchId("bible"),
        bibleBookBranchId("1Chr"),
        sourceBranchId("ccel"),
        workGroupBranchId("ccel", "author:Augustine of Hippo"),
      ],
      bibleBooks: {
        ...EMPTY_BROWSE_SLICE,
        hasLoaded: true,
        nextCursor: "books-more",
        items: [
          { book: "1Chr", bookName: "1 Chronicles", ord: 13, chapterCount: 0 },
          { book: "Ps", bookName: "Psalms", ord: 19, chapterCount: 150 },
        ],
      },
      bibleChaptersByBook: {
        "1Chr": {
          ...EMPTY_BROWSE_SLICE,
          hasLoaded: true,
          nextCursor: "ch-more",
          items: [ch10, ch1],
        },
      },
      workGroupsBySource: {
        ccel: {
          ...EMPTY_BROWSE_SLICE,
          hasLoaded: true,
          nextCursor: "grp-more",
          items: [
            {
              key: "author:zeta",
              kind: "author",
              label: "Zeta",
              workCount: 0,
            },
            {
              key: "author:abelard",
              kind: "author",
              label: "abelard",
              workCount: 3,
            },
            {
              key: "author:Bernard",
              kind: "author",
              label: "Bernard",
              workCount: 1,
            },
          ],
        },
        sefaria: EMPTY_BROWSE_SLICE,
      },
      worksByGroup: {
        [workGroupSliceKey("ccel", "author:Augustine of Hippo")]: {
          ...EMPTY_BROWSE_SLICE,
          hasLoaded: true,
          nextCursor: "w-more",
          items: [
            { ...CONFESSIONS_WORK, workId: "zeta-work", title: "Zeta Work" },
          ],
        },
      },
      readerTarget: {
        kind: "scripture",
        ref: "1Chr.2",
        translation: "WEB",
        response: {
          ...SAMPLE_SCRIPTURE,
          book: "1Chr",
          bookName: "1 Chronicles",
          startChapter: 2,
          displayLabel: "1 Chronicles 2",
        },
      },
    });
    expect(orderedTree.nodes.map((n) => n.label)).toEqual([
      "Bible",
      "CCEL",
      "Sefaria",
    ]);
    const bibleNode = orderedTree.nodes[0];
    expect(bibleNode?.kind).toBe("branch");
    if (bibleNode?.kind === "branch") {
      expect(bibleNode.hasMore).toBe(true);
      const chrNode = bibleNode.children[0];
      const psNode = bibleNode.children[1];
      if (chrNode?.kind === "branch" && psNode?.kind === "branch") {
        expect(chrNode.count).toBeUndefined();
        expect(psNode.count).toBe(150);
        expect(chrNode.hasMore).toBe(true);
        expect(
          chrNode.children.map((c) => ({
            id: c.id,
            label: c.label,
            isActive: c.kind === "leaf" ? c.isActive : null,
          })),
        ).toEqual([
          {
            id: "bible-chapter:1Chr:1",
            label: "1 Chronicles 1",
            isActive: false,
          },
          {
            id: "bible-chapter:1Chr:2",
            label: "1 Chronicles 2",
            isActive: true,
          },
          {
            id: "bible-chapter:1Chr:10",
            label: "1 Chronicles 10",
            isActive: false,
          },
        ]);
      }
    }

    // Active book already present is not duplicated; active chapter already present is not duplicated
    const dedupeBibleTree = buildCorpusBrowseTree({
      overview: {
        indexed: true,
        totalPassages: 1,
        sources: [
          {
            key: "bible",
            name: "Bible",
            description: "",
            passages: 0,
            filters: [],
          },
        ],
      },
      expandedBranchIds: [sourceBranchId("bible"), bibleBookBranchId("1Chr")],
      bibleBooks: {
        ...EMPTY_BROWSE_SLICE,
        hasLoaded: true,
        items: [chrBook],
      },
      bibleChaptersByBook: {
        "1Chr": {
          ...EMPTY_BROWSE_SLICE,
          hasLoaded: true,
          items: [ch1, ch2, ch10],
        },
      },
      workGroupsBySource: {},
      worksByGroup: {},
      readerTarget: {
        kind: "scripture",
        ref: "1Chr.2",
        translation: "WEB",
        response: {
          ...SAMPLE_SCRIPTURE,
          book: "1Chr",
          bookName: "1 Chronicles",
          startChapter: 2,
          displayLabel: "1 Chronicles 2",
        },
      },
    });
    expect(dedupeBibleTree.nodes).toHaveLength(1);
    const dedupeBibleNode = dedupeBibleTree.nodes[0];
    if (dedupeBibleNode?.kind === "branch") {
      expect(dedupeBibleNode.hasMore).toBe(false);
      expect(dedupeBibleNode.children).toHaveLength(1);
      const chrBranch = dedupeBibleNode.children[0];
      if (chrBranch?.kind === "branch") {
        expect(chrBranch.hasMore).toBe(false);
        expect(chrBranch.children).toHaveLength(3);
      }
    }

    // Fallback labels when overview is null + active group/work pinning & sorting + flattened self-collection
    for (const [src, expectedLabel] of [
      ["ccel", "Christian Classics Ethereal Library"],
      ["sefaria", "Sefaria"],
      ["pseudepigrapha", "Old Testament Pseudepigrapha"],
    ] as const) {
      const t = buildCorpusBrowseTree({
        overview: null,
        expandedBranchIds: [sourceBranchId(src)],
        bibleBooks: EMPTY_BROWSE_SLICE,
        bibleChaptersByBook: {},
        workGroupsBySource:
          src === "pseudepigrapha"
            ? {
                pseudepigrapha: {
                  ...EMPTY_BROWSE_SLICE,
                  hasLoaded: true,
                  items: [
                    {
                      key: "collection:pseudepigrapha",
                      kind: "collection",
                      label: "Old Testament Pseudepigrapha",
                      workCount: 1,
                    },
                  ],
                },
              }
            : {
                [src]: {
                  ...EMPTY_BROWSE_SLICE,
                  hasLoaded: true,
                  nextCursor: "g2",
                  items: [
                    {
                      key: "author:Zeno",
                      kind: "author",
                      label: "zeno",
                      workCount: 0,
                    },
                    {
                      key: "collection:z",
                      kind: "collection",
                      label: "alpha",
                      workCount: 1,
                    },
                    {
                      key: "collection:a",
                      kind: "collection",
                      label: "Alpha",
                      workCount: 2,
                    },
                  ],
                },
              },
        worksByGroup: {
          [workGroupSliceKey(src, `collection:${src}`)]: {
            ...EMPTY_BROWSE_SLICE,
            hasLoaded: true,
            nextCursor: "self-more",
            items: [
              {
                ...CONFESSIONS_WORK,
                source: src,
                workId: "other-work",
                title: "Z Work",
              },
            ],
          },
        },
        readerTarget: {
          kind: "work-unit",
          source: src,
          workId: "active-work",
          unitKey: "u1",
          response: {
            ...SAMPLE_UNIT_1,
            work: {
              ...CONFESSIONS_WORK,
              source: src,
              workId: "active-work",
              title: "Alpha Work",
              authorId: src === "pseudepigrapha" ? null : "aug",
              authorName: src === "pseudepigrapha" ? "" : "Augustine",
              collection: src === "pseudepigrapha" ? "pseudepigrapha" : "",
              collectionName:
                src === "pseudepigrapha" ? "Old Testament Pseudepigrapha" : "",
            },
          },
        },
      });
      expect(t.nodes[0]?.label).toBe(expectedLabel);
      const srcNode = t.nodes[0];
      if (srcNode?.kind === "branch") {
        expect(srcNode.kind).toBe("branch");
        expect(srcNode.hasMore).toBe(true);
        if (src === "pseudepigrapha") {
          expect(
            srcNode.children.map((c) => ({
              label: c.label,
              isActive: c.kind === "leaf" ? c.isActive : null,
            })),
          ).toEqual([
            { label: "Alpha Work", isActive: true },
            { label: "Z Work", isActive: false },
          ]);
        } else {
          expect(srcNode.children.map((c) => c.label)).toEqual([
            "Alpha",
            "alpha",
            "Augustine",
            "zeno",
          ]);
          const zenoNode = srcNode.children[3];
          const alpha0Node = srcNode.children[0];
          const alpha1Node = srcNode.children[1];
          if (
            zenoNode?.kind === "branch" &&
            alpha0Node?.kind === "branch" &&
            alpha1Node?.kind === "branch"
          ) {
            expect(zenoNode.count).toBeUndefined();
            expect(alpha0Node.count).toBe(2);
            expect(alpha1Node.count).toBe(1);
          }
        }
      }
    }

    // Flattened self-collection where active work belongs to a different group does NOT pin inside self-collection
    const nonMatchingSelf = buildCorpusBrowseTree({
      overview: null,
      expandedBranchIds: [sourceBranchId("pseudepigrapha")],
      bibleBooks: EMPTY_BROWSE_SLICE,
      bibleChaptersByBook: {},
      workGroupsBySource: {
        pseudepigrapha: {
          ...EMPTY_BROWSE_SLICE,
          hasLoaded: true,
          items: [
            {
              key: "collection:pseudepigrapha",
              kind: "collection",
              label: "OTP",
              workCount: 1,
            },
          ],
        },
      },
      worksByGroup: {
        [workGroupSliceKey("pseudepigrapha", "collection:pseudepigrapha")]: {
          ...EMPTY_BROWSE_SLICE,
          hasLoaded: true,
          items: [
            {
              ...CONFESSIONS_WORK,
              source: "pseudepigrapha",
              workId: "w1",
              title: "1 Enoch",
            },
          ],
        },
      },
      readerTarget: {
        kind: "work-unit",
        source: "pseudepigrapha",
        workId: "w2",
        unitKey: "u1",
        response: {
          ...SAMPLE_UNIT_1,
          work: {
            ...CONFESSIONS_WORK,
            source: "pseudepigrapha",
            workId: "w2",
            title: "Other Author Work",
            authorId: "other",
            authorName: "Other",
          },
        },
      },
    });
    const nonMatchingNode = nonMatchingSelf.nodes[0];
    expect(nonMatchingNode?.kind).toBe("branch");
    if (nonMatchingNode?.kind === "branch") {
      expect(nonMatchingNode.hasMore).toBe(false);
      expect(nonMatchingNode.children.map((c) => c.label)).toEqual(["1 Enoch"]);
    }

    // Active group already in slice is not duplicated; active work already in slice is not duplicated
    const dedupeWorkTree = buildCorpusBrowseTree({
      overview: {
        indexed: true,
        totalPassages: 2,
        sources: [
          {
            key: "ccel",
            name: "CCEL",
            description: "",
            passages: 1,
            filters: [],
          },
          {
            key: "sefaria",
            name: "Sefaria",
            description: "",
            passages: 1,
            filters: [],
          },
        ],
      },
      expandedBranchIds: [
        sourceBranchId("ccel"),
        workGroupBranchId("ccel", "author:Augustine of Hippo"),
      ],
      bibleBooks: EMPTY_BROWSE_SLICE,
      bibleChaptersByBook: {},
      workGroupsBySource: {
        ccel: {
          ...EMPTY_BROWSE_SLICE,
          hasLoaded: true,
          items: [
            ...SAMPLE_CCEL_GROUPS.groups,
            {
              key: "author:Bernard",
              kind: "author",
              label: "Bernard",
              workCount: 1,
            },
          ],
        },
        sefaria: {
          ...EMPTY_BROWSE_SLICE,
          hasLoaded: true,
          items: SAMPLE_CCEL_GROUPS.groups,
        },
      },
      worksByGroup: {
        [workGroupSliceKey("ccel", "author:Augustine of Hippo")]: {
          ...EMPTY_BROWSE_SLICE,
          hasLoaded: true,
          items: [CONFESSIONS_WORK],
        },
        [workGroupSliceKey("sefaria", "author:Augustine of Hippo")]: {
          ...EMPTY_BROWSE_SLICE,
          hasLoaded: true,
          items: [],
        },
      },
      readerTarget: {
        kind: "work-unit",
        source: "ccel",
        workId: "augustine-confessions",
        unitKey: "book-1-ch-1",
        response: SAMPLE_UNIT_1,
      },
    });
    const dedupeCcelNode = dedupeWorkTree.nodes[0];
    const dedupeSefariaNode = dedupeWorkTree.nodes[1];
    expect(dedupeCcelNode?.kind).toBe("branch");
    if (
      dedupeCcelNode?.kind === "branch" &&
      dedupeSefariaNode?.kind === "branch"
    ) {
      expect(dedupeCcelNode.kind).toBe("branch");
      expect(dedupeCcelNode.hasMore).toBe(false);
      expect(dedupeCcelNode.children).toHaveLength(2);
      const augNode = dedupeCcelNode.children[0];
      const bernardNode = dedupeCcelNode.children[1];
      if (augNode?.kind === "branch" && bernardNode?.kind === "branch") {
        expect(augNode.hasMore).toBe(false);
        expect(augNode.children).toHaveLength(1);
        expect(bernardNode.children).toHaveLength(0);
      }
      expect(dedupeSefariaNode.isExpanded).toBe(false);
      const sefAugNode = dedupeSefariaNode.children[0];
      if (sefAugNode?.kind === "branch") {
        expect(sefAugNode.children).toHaveLength(0);
      }
    }
  });

  it("handles browse errors with Retry, paging for Bible books/chapters/self-collections, and unmount abort cleanup", async () => {
    let failBooks = true;
    let failChapters = true;
    let failSelfWorks = true;
    const bookCursors: Array<string | null> = [];
    const chapterCursors: Array<string | null> = [];
    const selfWorkCursors: Array<string | null> = [];

    const runtime = createMockApiRuntime((url) => {
      if (url.pathname === "/api/corpus/sources") {
        return Response.json(OVERVIEW_WITH_PSEUDEPIGRAPHA, { status: 200 });
      }
      if (url.pathname === "/api/corpus/bible/books") {
        if (failBooks) {
          failBooks = false;
          return Response.json({}, { status: 500 });
        }
        const cursor = url.searchParams.get("cursor");
        bookCursors.push(cursor);
        return Response.json(
          cursor
            ? {
                nextCursor: null,
                books: [
                  {
                    book: "Ps",
                    bookName: "Psalms",
                    ord: 19,
                    chapterCount: 150,
                  },
                ],
              }
            : {
                nextCursor: "books-2",
                books: [
                  {
                    book: "1Chr",
                    bookName: "1 Chronicles",
                    ord: 13,
                    chapterCount: 3,
                  },
                ],
              },
          { status: 200 },
        );
      }
      if (url.pathname === "/api/corpus/bible/books/1Chr/chapters") {
        if (failChapters) {
          failChapters = false;
          return Response.json({}, { status: 500 });
        }
        const cursor = url.searchParams.get("cursor");
        chapterCursors.push(cursor);
        return Response.json(
          cursor
            ? {
                book: "1Chr",
                bookName: "1 Chronicles",
                nextCursor: null,
                chapters: [
                  { chapter: 10, ref: "1Chr.10", label: "1 Chronicles 10" },
                ],
              }
            : {
                book: "1Chr",
                bookName: "1 Chronicles",
                nextCursor: "ch-2",
                chapters: [
                  { chapter: 1, ref: "1Chr.1", label: "1 Chronicles 1" },
                ],
              },
          { status: 200 },
        );
      }
      if (
        url.pathname === "/api/corpus/work-groups" &&
        url.searchParams.get("source") === "pseudepigrapha"
      ) {
        return Response.json(PSEUDEPIGRAPHA_SELF_GROUPS, { status: 200 });
      }
      if (
        url.pathname === "/api/corpus/works" &&
        url.searchParams.get("source") === "pseudepigrapha"
      ) {
        if (failSelfWorks) {
          failSelfWorks = false;
          return Response.json({}, { status: 500 });
        }
        const cursor = url.searchParams.get("cursor");
        selfWorkCursors.push(cursor);
        return Response.json(
          cursor
            ? {
                nextCursor: null,
                works: [makePseudepigraphaWork("jubilees", "Jubilees")],
              }
            : {
                nextCursor: "self-2",
                works: [makePseudepigraphaWork("1-enoch", "1 Enoch")],
              },
          { status: 200 },
        );
      }
      return corpusBaseFallback(url);
    }, activeRuntimes);

    const screen = await renderMockApp(runtime);

    // Bible books error -> Retry -> Load more
    await expandBible(screen);
    await expect
      .element(screen.getByText("Could not load books."))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await expect
      .element(screen.getByRole("button", { name: /1 Chronicles/u }))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await expect
      .element(screen.getByRole("button", { name: /Psalms/u }))
      .toBeVisible();
    expect(bookCursors).toEqual([null, "books-2"]);

    // Bible chapters error -> Retry -> Load more
    await userEvent.click(
      screen.getByRole("button", { name: /1 Chronicles/u }),
    );
    await expect
      .element(screen.getByText("Could not load chapters."))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await expect
      .element(screen.getByRole("button", { name: "1 Chronicles 1" }))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await expect
      .element(screen.getByRole("button", { name: "1 Chronicles 10" }))
      .toBeVisible();
    expect(chapterCursors).toEqual([null, "ch-2"]);

    // Flattened Pseudepigrapha works error -> Retry -> Load more
    await userEvent.click(
      screen.getByRole("button", { name: "Old Testament Pseudepigrapha" }),
    );
    await expect
      .element(screen.getByText("Could not load works."))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await expect
      .element(screen.getByRole("button", { name: "1 Enoch" }))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await expect
      .element(screen.getByRole("button", { name: "Jubilees" }))
      .toBeVisible();
    expect(selfWorkCursors).toEqual([null, "self-2"]);

    // Collapse + re-expand Bible should not duplicate books or re-fetch
    await userEvent.click(screen.getByRole("button", { name: "Bible" }));
    await userEvent.click(screen.getByRole("button", { name: "Bible" }));
    expect(bookCursors).toEqual([null, "books-2"]);

    // Pending initial browse request shows "Loading..." (append=false) before resolving
    await screen.unmount();
    const booksGate: { resolve: () => void; promise: Promise<void> } = {
      resolve: () => {},
      promise: Promise.resolve(),
    };
    booksGate.promise = new Promise<void>((resolve) => {
      booksGate.resolve = resolve;
    });
    const pendingRuntime = createMockApiRuntime(async (url) => {
      if (url.pathname === "/api/corpus/sources") {
        return Response.json(SAMPLE_OVERVIEW, { status: 200 });
      }
      if (url.pathname === "/api/corpus/bible/books") {
        await booksGate.promise;
        return Response.json(SAMPLE_BIBLE_BOOKS, { status: 200 });
      }
      return Response.json({}, { status: 404 });
    }, activeRuntimes);
    const pendingScreen = await renderMockApp(pendingRuntime);
    await userEvent.click(pendingScreen.getByRole("button", { name: "Bible" }));
    await expect
      .element(
        pendingScreen
          .getByRole("navigation", { name: "Collections" })
          .getByRole("status"),
        { timeout: 500 },
      )
      .toHaveTextContent("Loading...");
    booksGate.resolve();
    await expect
      .element(pendingScreen.getByRole("button", { name: /1 Chronicles/u }))
      .toBeVisible();
    await pendingScreen.unmount();
  });
});
