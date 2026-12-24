import type { Page } from "@playwright/test";
import type {
  JournalDetail,
  JournalListResponse,
  SessionDetail,
  SessionListResponse,
} from "@tuke/api-contract";
import { expect, test } from "./fixtures.ts";
import { captureProofScreenshot } from "./proof-artifacts.ts";
import {
  extractTraceIdFromTraceparent,
  waitForDistributedTrace,
  waitForLokiLogs,
} from "./telemetry.ts";

interface WebManifest {
  readonly name: string;
  readonly short_name: string;
  readonly display: string;
  readonly icons: ReadonlyArray<{
    readonly src: string;
    readonly sizes: string;
    readonly type: string;
  }>;
}

async function openLibraryCollections(page: Page, isMobile: boolean) {
  await page.goto("/library");
  if (isMobile) {
    await page.getByRole("button", { name: "Library" }).click();
  }
  const collections = page.getByRole("navigation", { name: "Collections" });
  await expect(collections).toBeVisible();
  return collections;
}

async function openHomeSidebar(page: Page, isMobile: boolean): Promise<void> {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "tuke" })).toBeVisible();
  if (isMobile) {
    await page.getByRole("button", { name: "Sessions" }).click();
  }
}

test.describe("tuke full-stack verification", () => {
  test("serves the sessions UI and /admin system health, reaches ParadeDB readiness, toggles theme, passes WCAG + layout audits, and correlates traces & logs across LGTM", async ({
    page,
    request,
    uiAudit,
  }, testInfo) => {
    const startedAtMs = Date.now();
    const projectName = testInfo.project.name;

    // 1. Verify API readiness against real ParadeDB Postgres (`SELECT 1`)
    const readyRes = await request.get("/.well-known/ready");
    expect(readyRes.status()).toBe(200);
    expect(await readyRes.json()).toEqual({ status: "ok" });

    // 2. Capture the browser's outgoing W3C traceparent header on `/.well-known/healthy`
    let capturedTraceId: string | undefined;
    page.on("request", (req) => {
      if (req.url().endsWith("/.well-known/healthy")) {
        const traceId = extractTraceIdFromTraceparent(
          req.headers().traceparent,
        );
        if (traceId) {
          capturedTraceId = traceId;
        }
      }
    });

    await page.goto("/");
    await expect(page.getByRole("heading", { name: "tuke" })).toBeVisible();
    await uiAudit.checkAll("sessions home");
    await captureProofScreenshot(page, {
      projectName,
      slug: "sessions-home",
      label: "Sessions home",
      route: "/",
    });

    // Navigate to /admin to inspect system health (API: ok + ParadeDB Ready)
    await page.goto("/admin");
    await expect(
      page.getByRole("heading", { name: "System health" }),
    ).toBeVisible();
    await expect(page.getByText("API: ok")).toBeVisible();
    await expect(page.getByText("Ready", { exact: true })).toBeVisible();
    await uiAudit.checkAll("admin initial theme");
    await captureProofScreenshot(page, {
      projectName,
      slug: "admin-health",
      label: "System health (initial theme)",
      route: "/admin",
    });

    // 3. Verify TukeStyleProvider / next-themes color-mode toggle mutates <html> class
    const html = page.locator("html");
    const themeToggle = page.getByRole("button", {
      name: /Dark mode|Light mode/u,
    });
    await expect(themeToggle).toBeVisible();
    const initialClass = (await html.getAttribute("class")) ?? "";
    await themeToggle.click();
    await expect(html).not.toHaveAttribute("class", initialClass);
    await uiAudit.checkAll("admin toggled theme");
    await captureProofScreenshot(page, {
      projectName,
      slug: "admin-health",
      label: "System health (toggled theme)",
      route: "/admin",
    });

    // 4. Verify distributed trace propagation from tuke-web -> tuke-api in Tempo
    expect(
      capturedTraceId,
      "Expected Faro TracingInstrumentation to attach W3C traceparent to /.well-known/healthy",
    ).toBeDefined();

    const traceSummary = await waitForDistributedTrace(
      capturedTraceId ?? "",
      ["tuke-web", "tuke-api"],
      20_000,
      {
        artifactRelPath: `telemetry/tempo-${capturedTraceId ?? "missing"}.json`,
      },
    );
    expect(traceSummary.errorSpans).toEqual([]);

    // 5. Verify Faro RUM logs reached Loki labeled as service_name="tuke-web" with zero exceptions
    const faroLogs = await waitForLokiLogs({
      query: '{service_name="tuke-web"}',
      startMs: startedAtMs,
      minLines: 1,
      artifactRelPath: `telemetry/loki-${projectName}-faro.json`,
    });
    expect(faroLogs.length).toBeGreaterThan(0);

    const exceptionLogs = await waitForLokiLogs({
      query: '{service_name="tuke-web"} |= "kind=exception"',
      startMs: startedAtMs,
      minLines: 0,
      artifactRelPath: `telemetry/loki-${projectName}-exceptions.json`,
    });
    expect(exceptionLogs).toEqual([]);
  });

  test("orders session history most-recent-first, streams named SSE replies, opens & edits TipTap workspace notes to the right of chat, and persists edits", async ({
    page,
    request,
    uiAudit,
  }, testInfo) => {
    const isMobile = (page.viewportSize()?.width ?? 1280) < 1024;

    const initialListRes = await request.get("/api/sessions");
    expect(initialListRes.status()).toBe(200);
    const initialList = (await initialListRes.json()) as SessionListResponse;
    expect(initialList.sessions.length).toBeGreaterThanOrEqual(3);
    for (let i = 0; i < initialList.sessions.length - 1; i++) {
      expect(
        (initialList.sessions[i]?.lastUsedAt ?? "") >=
          (initialList.sessions[i + 1]?.lastUsedAt ?? ""),
      ).toBe(true);
    }

    await openHomeSidebar(page, isMobile);

    const nav = page.getByRole("navigation", { name: "Recent sessions" });
    await expect(nav).toBeVisible();
    const firstSessionBtn = nav.locator("button").first();
    await expect(firstSessionBtn).toContainText(
      initialList.sessions[0]?.title ?? "",
    );

    const urlBeforeCreate = page.url();
    await page.getByRole("button", { name: "New session" }).click();
    await expect(page).not.toHaveURL(urlBeforeCreate);
    await expect(page).toHaveURL(/\/sessions\/ses-/u);
    const sessionId = page.url().split("/sessions/")[1] ?? "";
    expect(sessionId.length).toBeGreaterThan(0);

    let rawSseContentType: string | undefined;
    let messageTraceId: string | undefined;
    page.on("request", (req) => {
      if (
        req.method() === "POST" &&
        /\/api\/sessions\/[^/]+\/messages$/u.test(req.url())
      ) {
        const traceId = extractTraceIdFromTraceparent(
          req.headers().traceparent,
        );
        if (traceId) {
          messageTraceId = traceId;
        }
      }
    });
    page.on("response", (res) => {
      if (/\/api\/sessions\/[^/]+\/messages$/u.test(res.url())) {
        rawSseContentType = res.headers()["content-type"];
      }
    });

    const prompt = `Draft a study note on Psalm 23 (${testInfo.project.name})`;
    const composer = page.getByRole("textbox", { name: "Message tuke" });
    await composer.fill(prompt);
    await page.getByRole("button", { name: "Send" }).click();

    const openNoteChip = page.getByRole("button", {
      name: /Open note: Study Note:/u,
    });
    await expect(openNoteChip).toBeVisible();
    expect(rawSseContentType).toContain("text/event-stream");

    if (isMobile) {
      await openNoteChip.click();
    } else {
      const navBox = await nav.boundingBox();
      const mainBox = await page.locator("main").boundingBox();
      const workspaceBox = await page
        .getByRole("complementary", { name: "Workspace" })
        .boundingBox();
      expect(navBox).not.toBeNull();
      expect(mainBox).not.toBeNull();
      expect(workspaceBox).not.toBeNull();
      expect((navBox?.x ?? 0) + (navBox?.width ?? 0)).toBeLessThanOrEqual(
        (mainBox?.x ?? 0) + 2,
      );
      expect((mainBox?.x ?? 0) + (mainBox?.width ?? 0)).toBeLessThanOrEqual(
        (workspaceBox?.x ?? 0) + 2,
      );
    }

    const noteBody = page.getByRole("textbox", { name: "Note body" });
    await expect(noteBody).toBeVisible();
    await expect(noteBody).toContainText("Practice & Prayer");

    const customEdit = `Personal takeaway (${testInfo.project.name}).`;
    await noteBody.click();
    await page.keyboard.type(` ${customEdit}`);

    await expect
      .poll(
        async () => {
          const detailRes = await request.get(`/api/sessions/${sessionId}`);
          const detail = (await detailRes.json()) as SessionDetail;
          const firstNote = detail.workspaceItems.find(
            (item) => item.kind === "note",
          );
          return firstNote?.contentHtml ?? "";
        },
        { timeout: 5_000 },
      )
      .toContain(customEdit);

    await uiAudit.checkAll("active workspace note editor");
    await captureProofScreenshot(page, {
      projectName: testInfo.project.name,
      slug: "workspace-note",
      label: "Active workspace note editor",
      route: `/sessions/${sessionId}`,
    });

    const updatedListRes = await request.get("/api/sessions");
    const updatedList = (await updatedListRes.json()) as SessionListResponse;
    expect(updatedList.sessions[0]?.id).toBe(sessionId);

    expect(
      messageTraceId,
      "Expected Faro TracingInstrumentation to attach W3C traceparent to POST /api/sessions/:id/messages",
    ).toBeDefined();

    const twinTraceSummary = await waitForDistributedTrace(
      messageTraceId ?? "",
      ["tuke-web", "tuke-api", "tuke-together-twin"],
      20_000,
      {
        artifactRelPath: `telemetry/tempo-twin-${testInfo.project.name}-${messageTraceId ?? "missing"}.json`,
      },
    );
    expect(twinTraceSummary.errorSpans).toEqual([]);
  });

  test("switches between Sessions and Journals, supports full journal create/edit/subtitle/reload/delete lifecycle, and passes light & dark WCAG audits", async ({
    page,
    request,
    uiAudit,
  }, testInfo) => {
    const projectName = testInfo.project.name;
    const isMobile = (page.viewportSize()?.width ?? 1280) < 1024;

    const initialJournalsRes = await request.get("/api/journals");
    expect(initialJournalsRes.status()).toBe(200);
    const initialJournals =
      (await initialJournalsRes.json()) as JournalListResponse;
    expect(initialJournals.journals.length).toBeGreaterThanOrEqual(2);
    expect(
      initialJournals.journals.some(
        (j) => typeof j.subtitle === "string" && j.subtitle.length > 0,
      ),
    ).toBe(true);
    expect(initialJournals.journals.some((j) => j.subtitle === null)).toBe(
      true,
    );

    await openHomeSidebar(page, isMobile);
    await page.getByRole("button", { name: "Journals" }).click();

    await expect(page).toHaveURL(/\/journals\/jrn-/u);
    await expect(page.getByRole("heading", { name: "Journals" })).toBeVisible();

    const urlBeforeCreate = page.url();
    if (isMobile) {
      await page.getByRole("button", { name: "Journals" }).click();
    }
    await page.getByRole("button", { name: "New journal" }).click();
    await expect(page).not.toHaveURL(urlBeforeCreate);
    await expect(page).toHaveURL(/\/journals\/jrn-/u);
    const createdId = page.url().split("/journals/")[1] ?? "";
    expect(createdId.length).toBeGreaterThan(0);

    const customTitle = `Evening Examen (${projectName})`;
    const customSubtitle = `Quiet winter rhythm (${projectName})`;
    const customBody = `Grateful for steady patience today (${projectName}).`;

    await page
      .getByRole("textbox", { name: "Journal title" })
      .fill(customTitle);
    await page
      .getByRole("textbox", { name: "Journal subtitle" })
      .fill(customSubtitle);

    const bodyEditor = page.getByRole("textbox", { name: "Journal body" });
    await bodyEditor.click();
    await page.keyboard.type(customBody);

    await expect
      .poll(
        async () => {
          const detailRes = await request.get(`/api/journals/${createdId}`);
          if (detailRes.status() !== 200) {
            return null;
          }
          const detail = (await detailRes.json()) as JournalDetail;
          return {
            title: detail.title,
            subtitle: detail.subtitle,
            hasBody: detail.contentHtml.includes(customBody),
          };
        },
        { timeout: 5_000 },
      )
      .toEqual({
        title: customTitle,
        subtitle: customSubtitle,
        hasBody: true,
      });

    await expect(page.getByText("Saved")).toBeVisible();

    await uiAudit.checkAll("journals editor initial theme");
    await captureProofScreenshot(page, {
      projectName,
      slug: "journals-desk",
      label: "Journals desk (initial theme)",
      route: `/journals/${createdId}`,
    });

    const themeToggle = page.getByRole("button", {
      name: /Dark mode|Light mode/u,
    });
    await themeToggle.click();
    await uiAudit.checkAll("journals editor toggled theme");
    await captureProofScreenshot(page, {
      projectName,
      slug: "journals-desk",
      label: "Journals desk (toggled theme)",
      route: `/journals/${createdId}`,
    });

    // Reload directly into the created journal URL and confirm persistence
    await page.goto(`/journals/${createdId}`);
    await expect(
      page.getByRole("textbox", { name: "Journal title" }),
    ).toHaveValue(customTitle);
    await expect(
      page.getByRole("textbox", { name: "Journal subtitle" }),
    ).toHaveValue(customSubtitle);
    await expect(
      page.getByRole("textbox", { name: "Journal body" }),
    ).toContainText(customBody);

    // Delete the created journal and verify 404 + fallback to remaining journal
    await page.getByRole("button", { name: "Delete" }).click();
    await expect(page).not.toHaveURL(
      new RegExp(`/journals/${createdId}$`, "u"),
    );

    const deletedLookup = await request.get(`/api/journals/${createdId}`);
    expect(deletedLookup.status()).toBe(404);

    // Switch back to Sessions via the primary sidebar switcher
    if (isMobile) {
      await page.getByRole("button", { name: "Journals" }).click();
    }
    await page.getByRole("button", { name: "Sessions" }).click();
    await expect(page).toHaveURL(/\/sessions\/ses-/u);
  });

  test("navigates to /library, searches seeded corpus, reads with light/dark WCAG audits, opens in session workspace, and quotes into a persistent study note", async ({
    page,
    uiAudit,
  }, testInfo) => {
    const projectName = testInfo.project.name;
    const isMobile = projectName.includes("mobile");

    await openHomeSidebar(page, isMobile);
    await page.getByRole("button", { name: "Library" }).click();
    await expect(page).toHaveURL(/\/library$/u);

    const searchBox = page.getByRole("textbox", { name: "Search library" });
    await expect(searchBox).toBeVisible();
    await searchBox.fill("restless");
    await page.getByRole("button", { name: "Search", exact: true }).click();

    const firstReadBtn = page.getByRole("button", { name: "Read" }).first();
    await expect(firstReadBtn).toBeVisible({ timeout: 10_000 });
    await firstReadBtn.click();

    await expect(page.locator("article")).toBeVisible({ timeout: 10_000 });

    await uiAudit.checkAll("corpus library reader initial theme");
    await captureProofScreenshot(page, {
      projectName,
      slug: "corpus-library",
      label: "Corpus library reader (initial theme)",
      route: "/library",
    });

    const themeToggle = page.getByRole("button", {
      name: /Dark mode|Light mode/u,
    });
    await themeToggle.click();
    await uiAudit.checkAll("corpus library reader toggled theme");
    await captureProofScreenshot(page, {
      projectName,
      slug: "corpus-library",
      label: "Corpus library reader (toggled theme)",
      route: "/library",
    });

    // Open the primary passage into the session workspace
    await page
      .getByRole("button", { name: "Open in session workspace" })
      .click();
    await expect(page).toHaveURL(/\/sessions\/ses-/u, { timeout: 10_000 });

    if (isMobile) {
      const openWs = page.getByRole("button", { name: /Open workspace/u });
      if (await openWs.isVisible()) {
        await openWs.click();
      }
    }

    const quoteButton = page
      .getByRole("button", { name: /^Quote into note/u })
      .first();
    await expect(quoteButton).toBeVisible({ timeout: 10_000 });
    await quoteButton.click();

    const noteBody = page.getByRole("textbox", { name: "Note body" });
    await expect(noteBody).toBeVisible({ timeout: 10_000 });
    await expect(noteBody).toContainText("Source:", { timeout: 10_000 });
    await expect(page.getByText("Saved")).toBeVisible({ timeout: 10_000 });

    // Confirm quoted note persists across page reload
    await page.reload();
    if (isMobile) {
      await page.getByRole("button", { name: /Open workspace/u }).click();
    }
    await expect(
      page.getByRole("textbox", { name: "Note body" }),
    ).toContainText("Source:", { timeout: 10_000 });
  });

  test("browses /library by collection with canonical Bible order, deduplicated chapters, deep-link highlight, and collapsible desktop search", async ({
    page,
    uiAudit,
  }, testInfo) => {
    const projectName = testInfo.project.name;
    const isMobile = projectName.includes("mobile");

    const collections = await openLibraryCollections(page, isMobile);

    await collections.getByRole("button", { name: "Bible" }).click();
    const psalmsBook = collections.locator(
      'button[data-tree-node-id="bible-book:Ps"]',
    );
    const johnBook = collections.locator(
      'button[data-tree-node-id="bible-book:John"]',
    );
    await expect(psalmsBook).toBeVisible();
    await expect(johnBook).toBeVisible();

    const bookIds = await collections
      .locator('button[data-tree-node-id^="bible-book:"]')
      .evaluateAll((els) =>
        els.map((el) => el.getAttribute("data-tree-node-id") ?? ""),
      );
    const psIdx = bookIds.indexOf("bible-book:Ps");
    const johnIdx = bookIds.indexOf("bible-book:John");
    expect(psIdx).toBeGreaterThanOrEqual(0);
    expect(johnIdx).toBeGreaterThan(psIdx);

    await psalmsBook.click();
    const psalm23Btn = collections.getByRole("button", {
      name: "Psalm 23",
      exact: true,
    });
    await expect(psalm23Btn).toBeVisible();
    await expect(psalm23Btn).toHaveCount(1);

    await psalm23Btn.click();
    await expect(page).toHaveURL(/\/library\/bible\/[^/]+\/Ps\/23$/u, {
      timeout: 10_000,
    });
    await expect(page.getByRole("heading", { name: "Psalm 23" })).toBeVisible();
    await expect(
      page.getByRole("group", { name: "Translations" }),
    ).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Contents" }),
    ).toHaveCount(0);

    const activeTr = /\/library\/bible\/([^/]+)\/Ps\/23$/u.exec(
      page.url(),
    )?.[1];
    expect(activeTr).toBeTruthy();

    await uiAudit.checkAll("library collection browser");
    await captureProofScreenshot(page, {
      projectName,
      slug: "library-browser",
      label: "Library collection browser (initial theme)",
      route: `/library/bible/${activeTr ?? "KJV"}/Ps/23`,
    });

    if (!isMobile) {
      const readerPane = page.locator("article").locator("..");
      const readerBoxBefore = await readerPane.boundingBox();
      await page.getByRole("button", { name: "Collapse search" }).click();
      await expect(
        page.getByRole("textbox", { name: "Search library" }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Expand search" }),
      ).toBeVisible();
      const readerBoxAfter = await readerPane.boundingBox();
      expect(readerBoxBefore).not.toBeNull();
      expect(readerBoxAfter).not.toBeNull();
      expect(
        (readerBoxAfter?.width ?? 0) - (readerBoxBefore?.width ?? 0),
      ).toBeGreaterThan(200);

      await uiAudit.checkAll("library collapsed search");
      await captureProofScreenshot(page, {
        projectName,
        slug: "library-collapsed-search",
        label: "Library reader with search collapsed",
        route: `/library/bible/${activeTr ?? "KJV"}/Ps/23`,
      });

      const themeToggle = page.getByRole("button", {
        name: /Dark mode|Light mode/u,
      });
      await themeToggle.click();
      await uiAudit.checkAll("library collection browser dark");
      await page.getByRole("button", { name: "Expand search" }).click();
      await expect(
        page.getByRole("textbox", { name: "Search library" }),
      ).toBeVisible();
    } else {
      const themeToggle = page.getByRole("button", {
        name: /Dark mode|Light mode/u,
      });
      await themeToggle.click();
      await uiAudit.checkAll("library collection browser dark");
    }

    // Deep link highlights and auto-expands John 3
    await page.goto(`/library/bible/${activeTr ?? "KJV"}/John/3`);
    await expect(page.getByRole("heading", { name: "John 3" })).toBeVisible();
    if (isMobile) {
      await page.getByRole("button", { name: "Library" }).click();
    }
    await expect(
      page
        .getByRole("navigation", { name: "Collections" })
        .getByRole("button", { name: "John 3", exact: true }),
    ).toHaveAttribute("aria-current", "true");
  });

  test("orders multi-chapter Bible books numerically without duplicates and lazily pages large collections", async ({
    page,
    uiAudit,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes("mobile");

    await page.route("**/api/corpus/sources", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          indexed: true,
          totalPassages: 100,
          sources: [
            {
              key: "bible",
              name: "Bible translations",
              description: "Scripture",
              passages: 50,
              filters: [
                {
                  key: "translation",
                  name: "Translation",
                  options: "fixed",
                  values: [
                    { key: "NRSVUE", name: "NRSVUE", count: 25 },
                    { key: "NIV", name: "NIV", count: 25 },
                  ],
                },
              ],
            },
            {
              key: "ccel",
              name: "Christian Classics Ethereal Library",
              description: "Classics",
              passages: 50,
              filters: [],
            },
          ],
        }),
      });
    });

    await page.route("**/api/corpus/bible/books*", async (route) => {
      if (route.request().url().includes("/chapters")) {
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          nextCursor: null,
          books: [
            {
              book: "1Chr",
              bookName: "1 Chronicles",
              ord: 13,
              chapterCount: 3,
            },
            { book: "Ps", bookName: "Psalms", ord: 19, chapterCount: 1 },
          ],
        }),
      });
    });

    await page.route(
      "**/api/corpus/bible/books/1Chr/chapters*",
      async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            book: "1Chr",
            bookName: "1 Chronicles",
            nextCursor: null,
            chapters: [
              { chapter: 1, ref: "1Chr.1", label: "1 Chronicles 1" },
              { chapter: 2, ref: "1Chr.2", label: "1 Chronicles 2" },
              { chapter: 10, ref: "1Chr.10", label: "1 Chronicles 10" },
            ],
          }),
        });
      },
    );

    const groupCursors: Array<string | null> = [];
    await page.route("**/api/corpus/work-groups*", async (route) => {
      const url = new URL(route.request().url());
      const cursor = url.searchParams.get("cursor");
      groupCursors.push(cursor);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          cursor
            ? {
                nextCursor: null,
                groups: [
                  {
                    key: "author:Irenaeus",
                    kind: "author",
                    label: "Irenaeus",
                    workCount: 2,
                  },
                ],
              }
            : {
                nextCursor: "page-2",
                groups: [
                  {
                    key: "author:Anselm",
                    kind: "author",
                    label: "Anselm",
                    workCount: 1,
                  },
                  {
                    key: "author:Augustine",
                    kind: "author",
                    label: "Augustine",
                    workCount: 2,
                  },
                ],
              },
        ),
      });
    });

    const collections = await openLibraryCollections(page, isMobile);
    await collections.getByRole("button", { name: "Bible" }).click();
    await collections.getByRole("button", { name: /1 Chronicles/u }).click();

    const chapterLabels = await collections
      .locator('button[data-tree-node-id^="bible-chapter:"]')
      .allTextContents();
    expect(chapterLabels).toEqual([
      "1 Chronicles 1",
      "1 Chronicles 2",
      "1 Chronicles 10",
    ]);

    await collections
      .getByRole("button", { name: "Christian Classics Ethereal Library" })
      .click();
    await expect(
      collections.getByRole("button", { name: /Augustine/u }),
    ).toBeVisible();
    await collections.getByRole("button", { name: "Load more" }).click();
    await expect(
      collections.getByRole("button", { name: /Irenaeus/u }),
    ).toBeVisible();
    expect(groupCursors).toEqual([null, "page-2"]);

    await uiAudit.checkAll("library numeric chapters and lazy paging");
  });

  test("registers the production PWA manifest, icon assets, and Workbox service worker", async ({
    page,
    request,
  }) => {
    const manifestRes = await request.get("/manifest.webmanifest");
    expect(manifestRes.status()).toBe(200);
    const manifest = (await manifestRes.json()) as WebManifest;
    expect(manifest.name).toBe("tuke");
    expect(manifest.display).toBe("standalone");
    expect(manifest.icons.length).toBeGreaterThanOrEqual(4);

    for (const icon of manifest.icons) {
      const iconRes = await request.get(`/${icon.src.replace(/^\//u, "")}`);
      expect(iconRes.status(), `Icon ${icon.src} failed to load`).toBe(200);
      expect((await iconRes.body()).byteLength).toBeGreaterThan(0);
    }

    const appleIconRes = await request.get("/apple-touch-icon.png");
    expect(appleIconRes.status()).toBe(200);

    await page.goto("/admin");
    await expect(page.getByText("API: ok")).toBeVisible();

    const swScriptUrl = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      return registration.active?.scriptURL ?? null;
    });
    expect(swScriptUrl).toMatch(/\/sw\.js$/u);
  });
});
