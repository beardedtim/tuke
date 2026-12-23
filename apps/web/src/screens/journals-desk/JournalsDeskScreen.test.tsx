import type { JournalDetail, JournalSummary } from "@tuke/api-contract";
import { TukeStyleProvider } from "@tuke/components";
import type { JournalsDeskContract } from "@tuke/features";
import { Effect, Layer, ManagedRuntime } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { App } from "../../App";
import { ApiClient, type ApiRuntime } from "../../api";
import { buildJournalPath } from "../../routes";
import {
  detailToJournalSummary,
  INITIAL_JOURNALS_DESK_STATE,
  journalsDeskReducer,
  sortJournalsMostRecentFirst,
  summarizeJournalHtml,
  upsertAndSortJournals,
} from "./reducer";

const activeRuntimes: ApiRuntime[] = [];

function createStubJournalsRuntime(
  handler: (
    url: URL,
    req: Parameters<Parameters<typeof HttpClient.make>[0]>[0],
  ) => Response | Promise<Response>,
): ApiRuntime {
  const clientLayer = ApiClient.layer({
    apiUrl: "http://journals.tuke.test",
    retryTimes: 0,
  }).pipe(
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((req, url) =>
          Effect.promise(async () =>
            HttpClientResponse.fromWeb(req, await handler(url, req)),
          ),
        ),
      ),
    ),
  );
  const rt = ManagedRuntime.make(clientLayer);
  activeRuntimes.push(rt);
  return rt;
}

beforeEach(async () => {
  window.history.replaceState(null, "", "/journals");
  await page.viewport(1280, 800);
});

afterEach(async () => {
  await Promise.all(activeRuntimes.splice(0).map((rt) => rt.dispose()));
  window.history.replaceState(null, "", "/");
});

const OLDER_JOURNAL: JournalDetail = {
  id: "jrn-older",
  title: "Matthew 5 Kingdom Practices",
  subtitle: null,
  contentHtml: "<h2>Salt and Light</h2><p>Hidden faithfulness.</p>",
  createdAt: "2026-12-18T19:00:00.000Z",
  updatedAt: "2026-12-19T20:15:00.000Z",
};

const NEWER_JOURNAL: JournalDetail = {
  id: "jrn-newer",
  title: "Rule of Life & Daily Examen",
  subtitle: "Winter rhythm of prayer, work, and hospitality",
  contentHtml: "<h2>Morning Anchor</h2><p>Begin before screens.</p>",
  createdAt: "2026-12-15T07:30:00.000Z",
  updatedAt: "2026-12-20T15:10:00.000Z",
};

describe("journalsDeskReducer & helpers", () => {
  it("formats paths, previews, sorting, and deterministic reducer state transitions", () => {
    expect(buildJournalPath("jrn a/b")).toBe("/journals/jrn%20a%2Fb");
    expect(summarizeJournalHtml("  <h2>Heading</h2> <p>Body</p> ")).toBe(
      "Heading Body",
    );
    const exact96 = "z".repeat(96);
    expect(summarizeJournalHtml(exact96)).toBe(exact96);
    expect(summarizeJournalHtml(`${"z".repeat(92)}   abcd`)).toBe(
      `${"z".repeat(92)}...`,
    );

    expect(INITIAL_JOURNALS_DESK_STATE).toEqual({
      journals: [],
      activeJournal: null,
      isLoading: true,
      isCreating: false,
      isDeleting: false,
      saveState: "saved",
      errorMessage: null,
    });

    // Editing when activeJournal is null leaves activeJournal null without throwing
    expect(
      journalsDeskReducer(INITIAL_JOURNALS_DESK_STATE, {
        type: "journalTitleEdited",
        journalId: "jrn-none",
        title: "Noop",
      }).activeJournal,
    ).toBeNull();
    expect(
      journalsDeskReducer(INITIAL_JOURNALS_DESK_STATE, {
        type: "journalSubtitleEdited",
        journalId: "jrn-none",
        subtitle: "Noop",
      }).activeJournal,
    ).toBeNull();
    expect(
      journalsDeskReducer(INITIAL_JOURNALS_DESK_STATE, {
        type: "journalContentEdited",
        journalId: "jrn-none",
        contentHtml: "<p>Noop</p>",
      }).activeJournal,
    ).toBeNull();
    expect(
      journalsDeskReducer(INITIAL_JOURNALS_DESK_STATE, {
        type: "journalSaveSucceeded",
        journalId: "jrn-none",
        updatedAt: "2026-12-22T00:00:00.000Z",
      }).activeJournal,
    ).toBeNull();

    const summaries: ReadonlyArray<JournalSummary> = [
      detailToJournalSummary(OLDER_JOURNAL),
      detailToJournalSummary(NEWER_JOURNAL),
    ];
    const sorted = sortJournalsMostRecentFirst(summaries);
    expect(sorted.map((j) => j.id)).toEqual(["jrn-newer", "jrn-older"]);

    const bumped = upsertAndSortJournals(sorted, {
      ...detailToJournalSummary(OLDER_JOURNAL),
      updatedAt: "2026-12-21T10:00:00.000Z",
    });
    expect(bumped).toHaveLength(2);
    expect(bumped[0]?.id).toBe("jrn-older");

    const inserted = upsertAndSortJournals(sorted, {
      id: "jrn-added",
      title: "Added",
      subtitle: null,
      preview: "",
      createdAt: "2026-12-22T00:00:00.000Z",
      updatedAt: "2026-12-22T00:00:00.000Z",
    });
    expect(inserted).toHaveLength(3);
    expect(inserted[0]?.id).toBe("jrn-added");

    let s = journalsDeskReducer(INITIAL_JOURNALS_DESK_STATE, {
      type: "journalsLoadFailed",
      message: "Load failed",
    });
    expect(s.isLoading).toBe(false);
    expect(s.errorMessage).toBe("Load failed");

    s = journalsDeskReducer(INITIAL_JOURNALS_DESK_STATE, {
      type: "journalsBootstrapped",
      journals: summaries,
      activeDetail: NEWER_JOURNAL,
    });
    expect(s.isLoading).toBe(false);
    expect(s.activeJournal?.id).toBe("jrn-newer");
    expect(s.journals.map((j) => j.id)).toEqual(["jrn-newer", "jrn-older"]);

    s = journalsDeskReducer(s, {
      type: "journalTitleEdited",
      journalId: "jrn-newer",
      title: "   ",
    });
    expect(s.saveState).toBe("unsaved");
    expect(s.activeJournal?.title).toBe("   ");
    expect(s.journals.find((j) => j.id === "jrn-newer")?.title).toBe(
      "Untitled journal",
    );
    expect(s.journals.find((j) => j.id === "jrn-older")?.title).toBe(
      "Matthew 5 Kingdom Practices",
    );

    s = journalsDeskReducer(s, {
      type: "journalSubtitleEdited",
      journalId: "jrn-newer",
      subtitle: "   ",
    });
    expect(s.activeJournal?.subtitle).toBe("   ");
    expect(s.journals.find((j) => j.id === "jrn-newer")?.subtitle).toBeNull();
    expect(s.journals.find((j) => j.id === "jrn-older")?.subtitle).toBeNull();

    // Editing a non-active journal updates its summary without overwriting activeJournal
    s = journalsDeskReducer(s, {
      type: "journalTitleEdited",
      journalId: "jrn-older",
      title: "Background Title",
    });
    expect(s.activeJournal?.id).toBe("jrn-newer");
    expect(s.journals.find((j) => j.id === "jrn-older")?.title).toBe(
      "Background Title",
    );

    s = journalsDeskReducer(s, {
      type: "journalSubtitleEdited",
      journalId: "jrn-older",
      subtitle: "Background Sub",
    });
    expect(s.activeJournal?.subtitle).toBe("   ");
    expect(s.journals.find((j) => j.id === "jrn-older")?.subtitle).toBe(
      "Background Sub",
    );

    s = journalsDeskReducer(s, {
      type: "journalContentEdited",
      journalId: "jrn-older",
      contentHtml: "<p>Background Body</p>",
    });
    expect(s.journals.find((j) => j.id === "jrn-older")?.preview).toBe(
      "Background Body",
    );

    s = journalsDeskReducer(s, {
      type: "journalContentEdited",
      journalId: "jrn-newer",
      contentHtml: "<p>Revised paragraph</p>",
    });
    expect(s.activeJournal?.contentHtml).toBe("<p>Revised paragraph</p>");
    expect(s.journals.find((j) => j.id === "jrn-newer")?.preview).toBe(
      "Revised paragraph",
    );
    expect(s.journals.find((j) => j.id === "jrn-older")?.preview).toBe(
      "Background Body",
    );

    const savingState: JournalsDeskContract["saveState"] = "saving";
    s = journalsDeskReducer(s, {
      type: "journalSaveStateChanged",
      state: savingState,
    });
    expect(s.saveState).toBe("saving");

    // Saving older journal bumps it to top of list and updates activeJournal.updatedAt
    s = journalsDeskReducer(s, {
      type: "journalLoaded",
      detail: OLDER_JOURNAL,
    });
    s = journalsDeskReducer(s, {
      type: "journalSaveSucceeded",
      journalId: "jrn-newer",
      updatedAt: "2026-12-21T09:00:00.000Z",
    });
    expect(s.activeJournal?.updatedAt).toBe(OLDER_JOURNAL.updatedAt);

    s = journalsDeskReducer(s, {
      type: "journalSaveSucceeded",
      journalId: "jrn-older",
      updatedAt: "2026-12-22T10:00:00.000Z",
    });
    expect(s.saveState).toBe("saved");
    expect(s.activeJournal?.updatedAt).toBe("2026-12-22T10:00:00.000Z");
    expect(s.journals[0]?.id).toBe("jrn-older");

    s = journalsDeskReducer(s, { type: "createJournalStarted" });
    expect(s.isCreating).toBe(true);
    s = journalsDeskReducer(s, {
      type: "createJournalFailed",
      message: "Create error",
    });
    expect(s.isCreating).toBe(false);
    expect(s.errorMessage).toBe("Create error");

    const created: JournalDetail = {
      id: "jrn-created",
      title: "Untitled journal",
      subtitle: null,
      contentHtml: "",
      createdAt: "2026-12-22T11:00:00.000Z",
      updatedAt: "2026-12-22T11:00:00.000Z",
    };
    s = journalsDeskReducer(s, {
      type: "createJournalSucceeded",
      detail: created,
    });
    expect(s.isCreating).toBe(false);
    expect(s.activeJournal?.id).toBe("jrn-created");
    expect(s.journals[0]?.id).toBe("jrn-created");

    s = journalsDeskReducer(s, { type: "deleteJournalStarted" });
    expect(s.isDeleting).toBe(true);
    s = journalsDeskReducer(s, {
      type: "deleteJournalFailed",
      message: "Delete error",
    });
    expect(s.isDeleting).toBe(false);
    expect(s.errorMessage).toBe("Delete error");

    s = journalsDeskReducer(s, {
      type: "deleteJournalSucceeded",
      deletedId: "jrn-created",
      nextDetail: OLDER_JOURNAL,
    });
    expect(s.journals.some((j) => j.id === "jrn-created")).toBe(false);
    expect(s.activeJournal?.id).toBe("jrn-older");

    s = journalsDeskReducer(s, {
      type: "errorRaised",
      message: "Custom alert",
    });
    expect(s.errorMessage).toBe("Custom alert");
  });
});

describe("JournalsDeskScreen integration", () => {
  async function createCrudJournalsFixture() {
    const store = new Map<string, JournalDetail>([
      [OLDER_JOURNAL.id, OLDER_JOURNAL],
      [NEWER_JOURNAL.id, NEWER_JOURNAL],
    ]);
    const patchPayloads: Array<{
      readonly id: string;
      readonly body: Record<string, unknown>;
    }> = [];
    let getCount = 0;
    let nextNum = 1;

    const runtime = createStubJournalsRuntime((url, req) => {
      if (url.pathname === "/api/journals" && req.method === "GET") {
        const journals = Array.from(store.values()).map(detailToJournalSummary);
        return Response.json({ journals }, { status: 200 });
      }
      if (url.pathname === "/api/journals" && req.method === "POST") {
        const id = `jrn-new-${nextNum++}`;
        const created: JournalDetail = {
          id,
          title: "Untitled journal",
          subtitle: null,
          contentHtml: "",
          createdAt: "2026-12-22T12:00:00.000Z",
          updatedAt: "2026-12-22T12:00:00.000Z",
        };
        store.set(id, created);
        return Response.json(created, { status: 201 });
      }
      if (url.pathname.startsWith("/api/journals/")) {
        const id = decodeURIComponent(
          url.pathname.slice("/api/journals/".length),
        );
        const existing = store.get(id);
        if (!existing) {
          return Response.json(
            { _tag: "JournalNotFoundError", journalId: id, message: "Missing" },
            { status: 404 },
          );
        }
        if (req.method === "GET") {
          getCount += 1;
          return Response.json(existing, { status: 200 });
        }
        if (req.method === "PATCH") {
          const raw =
            req.body._tag === "Uint8Array"
              ? new TextDecoder().decode(req.body.body)
              : "{}";
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          patchPayloads.push({ id, body: parsed });
          const updated: JournalDetail = {
            ...existing,
            title:
              typeof parsed.title === "string"
                ? parsed.title.trim() || "Untitled journal"
                : existing.title,
            subtitle:
              "subtitle" in parsed
                ? typeof parsed.subtitle === "string" &&
                  parsed.subtitle.trim().length > 0
                  ? parsed.subtitle.trim()
                  : null
                : existing.subtitle,
            contentHtml:
              typeof parsed.contentHtml === "string"
                ? parsed.contentHtml
                : existing.contentHtml,
            updatedAt: "2026-12-22T12:05:00.000Z",
          };
          store.set(id, updated);
          return Response.json(updated, { status: 200 });
        }
        if (req.method === "DELETE") {
          store.delete(id);
          return Response.json({ deletedId: id }, { status: 200 });
        }
      }
      if (url.pathname === "/api/sessions" && req.method === "GET") {
        return Response.json({ sessions: [] }, { status: 200 });
      }
      if (
        url.pathname === "/.well-known/healthy" ||
        url.pathname === "/.well-known/ready"
      ) {
        return Response.json({ status: "ok" }, { status: 200 });
      }
      return Response.json({ message: "not found" }, { status: 404 });
    });

    const screen = await render(
      <TukeStyleProvider>
        <App runtime={runtime} />
      </TukeStyleProvider>,
    );
    await expect
      .element(screen.getByText("Begin before screens."))
      .toBeVisible();

    return {
      screen,
      store,
      patchPayloads,
      getReadCount: () => getCount,
    };
  }

  it("loads /journals, switches journals, and edits title/subtitle/body with debounced PATCH and flush", async () => {
    const { screen, store, patchPayloads, getReadCount } =
      await createCrudJournalsFixture();

    expect(window.location.pathname).toBe("/journals/jrn-newer");

    // Clicking the already-active journal does not refetch
    const getsBeforeSameClick = getReadCount();
    await userEvent.click(
      screen.getByRole("button", { name: /Rule of Life & Daily Examen/u }),
    );
    expect(getReadCount()).toBe(getsBeforeSameClick);

    // Switch to older journal with null subtitle
    await userEvent.click(
      screen.getByRole("button", { name: /Matthew 5 Kingdom Practices/u }),
    );
    await expect
      .element(screen.getByText("Hidden faithfulness."))
      .toBeVisible();
    expect(window.location.pathname).toBe("/journals/jrn-older");

    // Create a new journal and edit title, subtitle, and body
    await userEvent.click(screen.getByRole("button", { name: "New journal" }));
    expect(window.location.pathname).toBe("/journals/jrn-new-1");

    const titleBox = screen.getByRole("textbox", { name: "Journal title" });
    await userEvent.clear(titleBox);
    await userEvent.type(titleBox, "Advent Examen");

    const subBox = screen.getByRole("textbox", { name: "Journal subtitle" });
    await userEvent.type(subBox, "Evening stillness");

    const bodyBox = screen.getByRole("textbox", { name: "Journal body" });
    await userEvent.click(bodyBox);
    await userEvent.type(bodyBox, "Waiting quietly in hope.");

    await expect
      .poll(() => patchPayloads.length, { timeout: 3000 })
      .toBeGreaterThan(0);
    await expect.element(screen.getByText("Saved")).toBeVisible();

    const savedNew = store.get("jrn-new-1");
    expect(savedNew?.title).toBe("Advent Examen");
    expect(savedNew?.subtitle).toBe("Evening stillness");
    expect(savedNew?.contentHtml).toContain("Waiting quietly in hope.");

    // Clearing subtitle to whitespace sends null on PATCH, and navigating away flushes immediately
    await userEvent.clear(subBox);
    await userEvent.type(subBox, "   ");
    await userEvent.click(
      screen.getByRole("button", { name: /Rule of Life & Daily Examen/u }),
    );
    await expect
      .poll(() => store.get("jrn-new-1")?.subtitle, { timeout: 2000 })
      .toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: /Advent Examen/u }),
    );
    await expect
      .element(screen.getByRole("textbox", { name: "Journal body" }))
      .toHaveTextContent("Waiting quietly in hope.");
  });

  it("cancels pending PATCH on delete, deletes down to empty state, and switches screens", async () => {
    const { screen, patchPayloads } = await createCrudJournalsFixture();

    // Editing then immediately deleting cancels the queued PATCH for the deleted journal
    const patchesBeforeDelete = patchPayloads.length;
    const titleBox = screen.getByRole("textbox", { name: "Journal title" });
    await userEvent.type(titleBox, " Pending");
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await expect
      .element(screen.getByText("Hidden faithfulness."))
      .toBeVisible();
    expect(window.location.pathname).toBe("/journals/jrn-older");
    expect(
      patchPayloads
        .slice(patchesBeforeDelete)
        .some((p) => p.id === "jrn-newer"),
    ).toBe(false);

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await expect
      .element(
        screen.getByRole("heading", { name: "Start a personal journal" }),
      )
      .toBeVisible();
    expect(window.location.pathname).toBe("/journals");

    // Switch back to Sessions via primary nav switcher
    await userEvent.click(screen.getByRole("button", { name: "Sessions" }));
    await expect
      .element(screen.getByText("No sessions yet. Start a new session above."))
      .toBeVisible();

    // Switch back to Journals via primary nav switcher from SessionsDeskScreen
    await userEvent.click(screen.getByRole("button", { name: "Journals" }));
    await expect
      .element(
        screen.getByRole("heading", { name: "Start a personal journal" }),
      )
      .toBeVisible();

    // Open System health from Journals footer
    await userEvent.click(
      screen.getByRole("button", { name: "System health" }),
    );
    expect(window.location.pathname).toBe("/admin");
  });

  it("surfaces load, create, save, popstate, and delete error states cleanly", async () => {
    window.history.replaceState(null, "", "/journals/jrn-older");
    let failCreate = true;
    let failPatch = true;
    let failDelete = true;

    const runtime = createStubJournalsRuntime((url, req) => {
      if (url.pathname === "/api/journals" && req.method === "GET") {
        return Response.json(
          { journals: [detailToJournalSummary(OLDER_JOURNAL)] },
          { status: 200 },
        );
      }
      if (url.pathname === "/api/journals/jrn-older" && req.method === "GET") {
        return Response.json(OLDER_JOURNAL, { status: 200 });
      }
      if (url.pathname === "/api/journals" && req.method === "POST") {
        if (failCreate) {
          return Response.json({ message: "fail" }, { status: 500 });
        }
        return Response.json(NEWER_JOURNAL, { status: 201 });
      }
      if (
        url.pathname === "/api/journals/jrn-older" &&
        req.method === "PATCH"
      ) {
        if (failPatch) {
          return Response.json({ message: "fail" }, { status: 500 });
        }
        return Response.json(OLDER_JOURNAL, { status: 200 });
      }
      if (
        url.pathname === "/api/journals/jrn-older" &&
        req.method === "DELETE"
      ) {
        if (failDelete) {
          return Response.json({ message: "fail" }, { status: 500 });
        }
        return Response.json({ deletedId: "jrn-older" }, { status: 200 });
      }
      return Response.json({ message: "missing" }, { status: 404 });
    });

    const screen = await render(
      <TukeStyleProvider>
        <App runtime={runtime} />
      </TukeStyleProvider>,
    );

    await expect
      .element(screen.getByText("Hidden faithfulness."))
      .toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "New journal" }));
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Could not create a new journal.");

    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Could not delete this journal.");

    const titleBox = screen.getByRole("textbox", { name: "Journal title" });
    await userEvent.type(titleBox, "!");
    await expect.element(screen.getByText("Save failed")).toBeVisible();

    failCreate = false;
    failPatch = false;
    failDelete = false;

    window.history.pushState(null, "", "/journals/jrn-404");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Could not load the requested journal.");
  });

  it("surfaces initial list bootstrap errors and normalizes stale /journals/:id URLs when list is empty", async () => {
    window.history.replaceState(null, "", "/journals/jrn-stale");
    let failList = true;

    const runtime = createStubJournalsRuntime((url) => {
      if (url.pathname === "/api/journals") {
        if (failList) {
          return Response.json({ message: "down" }, { status: 500 });
        }
        return Response.json({ journals: [] }, { status: 200 });
      }
      return Response.json({ message: "missing" }, { status: 404 });
    });

    const firstScreen = await render(
      <TukeStyleProvider>
        <App runtime={runtime} />
      </TukeStyleProvider>,
    );
    await expect
      .element(firstScreen.getByRole("alert"))
      .toHaveTextContent("Could not load journals.");
    await firstScreen.unmount();

    failList = false;
    window.history.replaceState(null, "", "/journals/jrn-stale");
    const emptyScreen = await render(
      <TukeStyleProvider>
        <App runtime={runtime} />
      </TukeStyleProvider>,
    );
    await expect
      .element(
        emptyScreen.getByRole("heading", { name: "Start a personal journal" }),
      )
      .toBeVisible();
    expect(window.location.pathname).toBe("/journals");
    await emptyScreen.unmount();

    // When non-empty list does not contain stale route ID, falls back to most recent journal
    const fallbackRuntime = createStubJournalsRuntime((url) => {
      if (url.pathname === "/api/journals") {
        return Response.json(
          {
            journals: [
              detailToJournalSummary(OLDER_JOURNAL),
              detailToJournalSummary(NEWER_JOURNAL),
            ],
          },
          { status: 200 },
        );
      }
      if (url.pathname === "/api/journals/jrn-newer") {
        return Response.json(NEWER_JOURNAL, { status: 200 });
      }
      return Response.json({ message: "missing" }, { status: 404 });
    });
    window.history.replaceState(null, "", "/journals/jrn-stale");
    const fallbackScreen = await render(
      <TukeStyleProvider>
        <App runtime={fallbackRuntime} />
      </TukeStyleProvider>,
    );
    await expect
      .element(fallbackScreen.getByText("Begin before screens."))
      .toBeVisible();
    expect(window.location.pathname).toBe("/journals/jrn-newer");
  });
});
