import type {
  CorpusOverviewResponse,
  CorpusSearchResponse,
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
  buildCorpusSearchPayload,
  buildLibraryFacetGroups,
  buildOpenCorpusWorkspacePayload,
  isValidSourceKey,
  pickMostRecentSessionId,
  resolveAdjacentTarget,
  resolveLibraryDeepLink,
  toggleSourceInList,
  updateFacetRecord,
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

function baseCorpusHandler(pathname: string): Response | null {
  if (pathname === "/api/corpus/sources") {
    return Response.json(SAMPLE_OVERVIEW, { status: 200 });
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
    const base = baseCorpusHandler(url.pathname);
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
    return (
      baseCorpusHandler(url.pathname) ?? Response.json({}, { status: 404 })
    );
  }, activeRuntimes);
  return { runtime, requested, requestedByRef };
}

async function openQuickJump(runtime: ApiRuntime, ref: string) {
  const screen = await renderMockApp(runtime);
  await expect
    .element(screen.getByRole("button", { name: /Confessions Augustine/u }))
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
      .element(screen.getByRole("button", { name: /Confessions Augustine/u }))
      .toBeVisible();

    // Open work from sidebar, navigate next/prev/outline
    await userEvent.click(
      screen.getByRole("button", { name: /Confessions Augustine/u }),
    );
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
      screen.getByRole("button", { name: "Christian Classics" }),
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

    // Clicking Confessions work fails with 500 -> shows work-unit error
    await userEvent.click(
      screen.getByRole("button", { name: /Confessions Augustine/u }),
    );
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

    let s = corpusLibraryReducer(INITIAL_CORPUS_LIBRARY_STATE, {
      type: "bootstrapped",
      overview: SAMPLE_OVERVIEW,
      works: SAMPLE_WORKS.works,
    });
    expect(s.overview).toEqual(SAMPLE_OVERVIEW);
    expect(s.browseWorks).toEqual([
      {
        source: "ccel",
        workId: "augustine-confessions",
        title: "Confessions",
        authorName: "Augustine of Hippo",
        collectionName: "Nicene Fathers",
      },
    ]);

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
});
