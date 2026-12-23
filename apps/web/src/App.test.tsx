import type {
  SessionDetail,
  SessionSummary,
  WorkspaceNoteItem,
} from "@tuke/api-contract";
import { TukeStyleProvider } from "@tuke/components";
import { Effect, Layer, ManagedRuntime } from "effect";
import {
  HttpClient,
  type HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { App } from "./App";
import { ApiClient, type ApiRuntime, makeLiveApiRuntime } from "./api";
import { formatRelativeTime } from "./lib/relative-time";
import {
  buildJournalPath,
  buildSessionPath,
  decodeRouteParam,
  makeViewTransitionAroundNav,
} from "./routes";
import {
  buildAdminHealthChecks,
  resolveDbStatus,
} from "./screens/admin-health/health-checks";
import {
  mapMessageToConversationItem,
  mapWorkspaceNotes,
  sortSessionsMostRecentFirst,
  upsertAndSortSessions,
} from "./screens/sessions-desk/formatters";
import {
  INITIAL_SESSION_DESK_STATE,
  sessionDeskReducer,
} from "./screens/sessions-desk/reducer";

const runtimes: ApiRuntime[] = [];

function makeTestRuntime(
  respond: (
    url: URL,
    request: HttpClientRequest.HttpClientRequest,
  ) => Response | Promise<Response>,
  retryTimes = 0,
): ApiRuntime {
  const httpLayer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) =>
      Effect.promise(async () =>
        HttpClientResponse.fromWeb(request, await respond(url, request)),
      ),
    ),
  );
  const runtime = ManagedRuntime.make(
    ApiClient.layer({
      apiUrl: "http://api.tuke.test",
      ...(retryTimes > 0 ? {} : { retryTimes: 0 }),
    }).pipe(Layer.provide(httpLayer)),
  );
  runtimes.push(runtime);
  return runtime;
}

beforeEach(async () => {
  window.history.replaceState(null, "", "/");
  await page.viewport(1280, 800);
});

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((rt) => rt.dispose()));
  window.history.replaceState(null, "", "/");
});

const OLDER_SESSION: SessionSummary = {
  id: "ses-older",
  title: "Older Morning Rule",
  preview: "Twenty-minute prayer rhythm",
  lastUsedAt: "2026-12-18T08:00:00.000Z",
  workspaceItemCount: 0,
};

const SAMPLE_SESSIONS: ReadonlyArray<SessionSummary> = [
  OLDER_SESSION,
  {
    id: "ses-newest",
    title: "Newest Sermon Study",
    preview: "Salt and light notes",
    lastUsedAt: "2026-12-20T14:00:00.000Z",
    workspaceItemCount: 1,
  },
];

const NEWEST_DETAIL: SessionDetail = {
  id: "ses-newest",
  title: "Newest Sermon Study",
  lastUsedAt: "2026-12-20T14:00:00.000Z",
  activeWorkspaceItemId: "note-1",
  messages: [
    {
      id: "msg-1",
      role: "assistant",
      content: "Welcome back to your Matthew 5 study.",
      createdAt: "2026-12-20T14:00:00.000Z",
      openedItemIds: ["note-1"],
    },
  ],
  workspaceItems: [
    {
      kind: "note",
      id: "note-1",
      title: "Matthew 5 Study Sheet",
      contentHtml: "<h2>Beatitudes</h2><p>Initial note paragraph.</p>",
      updatedAt: "2026-12-20T14:00:00.000Z",
    },
  ],
};

function defaultReadResponse(
  pathname: string,
  method = "GET",
): Response | null {
  if (method !== "GET") {
    return null;
  }
  if (
    pathname === "/.well-known/healthy" ||
    pathname === "/.well-known/ready"
  ) {
    return Response.json({ status: "ok" }, { status: 200 });
  }
  if (pathname === "/api/sessions") {
    return Response.json({ sessions: SAMPLE_SESSIONS }, { status: 200 });
  }
  if (pathname === "/api/sessions/ses-newest") {
    return Response.json(NEWEST_DETAIL, { status: 200 });
  }
  return null;
}

function renderApp(runtime: ApiRuntime) {
  return render(
    <TukeStyleProvider>
      <App runtime={runtime} />
    </TukeStyleProvider>,
  );
}

async function renderReadySessionsApp(runtime: ApiRuntime) {
  const screen = await renderApp(runtime);
  await expect
    .element(screen.getByRole("heading", { name: "tuke" }))
    .toBeVisible();
  return screen;
}

async function renderBootstrappedApp(runtime: ApiRuntime) {
  const screen = await renderReadySessionsApp(runtime);
  await expect
    .element(screen.getByText("Welcome back to your Matthew 5 study."))
    .toBeVisible();
  return screen;
}

describe("routes & session formatters", () => {
  it("encodes/decodes /sessions/:id params, triggers View Transitions via aroundNav, and formats relative timestamps", () => {
    expect(buildSessionPath("ses a/b")).toBe("/sessions/ses%20a%2Fb");
    expect(buildJournalPath("jrn a/b")).toBe("/journals/jrn%20a%2Fb");
    expect(decodeRouteParam("ses%20a%2Fb")).toBe("ses a/b");
    expect(decodeRouteParam("%E0%A4%A")).toBe("%E0%A4%A");

    const calls: Array<[string, boolean | undefined]> = [];
    let viewTransitionCount = 0;
    const originalStartVt = document.startViewTransition;
    document.startViewTransition = ((cb: () => void) => {
      viewTransitionCount++;
      cb();
      return {} as ViewTransition;
    }) as typeof document.startViewTransition;

    try {
      const aroundNav = makeViewTransitionAroundNav({
        isTopWindow: () => true,
      });
      aroundNav((to, opts) => calls.push([to, opts?.replace]), "/admin");
      expect(viewTransitionCount).toBe(1);
      expect(calls).toEqual([["/admin", undefined]]);

      aroundNav(
        (to, opts) => calls.push([to, opts?.replace]),
        "/sessions/ses-1",
        { replace: true, transition: false },
      );
      expect(viewTransitionCount).toBe(1);
      expect(calls[1]).toEqual(["/sessions/ses-1", true]);

      const iframeNav = makeViewTransitionAroundNav({
        isTopWindow: () => false,
      });
      iframeNav((to) => calls.push([to, false]), "/admin");
      expect(viewTransitionCount).toBe(1);
    } finally {
      document.startViewTransition = originalStartVt;
    }

    expect(resolveDbStatus(true, true)).toBe("ok");
    expect(resolveDbStatus(true, false)).toBe("degraded");
    expect(resolveDbStatus(false, false)).toBe("offline");

    const onlineChecks = buildAdminHealthChecks(
      {
        apiStatus: "ok",
        apiLatencyMs: 8,
        dbStatus: "ok",
        dbLatencyMs: 4,
      },
      { isOnline: true, hasSwController: true, hasFaro: true },
    );
    expect(onlineChecks).toEqual([
      {
        id: "api-healthy",
        label: "API process",
        detail: "Liveness probe (GET /.well-known/healthy)",
        status: "ok",
        statusLabel: "Healthy",
        latencyMs: 8,
      },
      {
        id: "db-ready",
        label: "ParadeDB readiness",
        detail: "PostgreSQL query probe (GET /.well-known/ready)",
        status: "ok",
        statusLabel: "Ready",
        latencyMs: 4,
      },
      {
        id: "pwa-shell",
        label: "Browser & PWA runtime",
        detail: "Network connected and Workbox service worker is active",
        status: "ok",
        statusLabel: "Online (PWA active)",
      },
      {
        id: "telemetry",
        label: "Observability collector",
        detail: "Grafana Faro RUM & OTLP trace propagation enabled",
        status: "ok",
        statusLabel: "Configured",
      },
    ]);

    const checkingChecks = buildAdminHealthChecks(
      {
        apiStatus: "checking",
        apiLatencyMs: null,
        dbStatus: "checking",
        dbLatencyMs: null,
      },
      { isOnline: true, hasSwController: false, hasFaro: false },
    );
    expect(checkingChecks.map((c) => c.statusLabel)).toEqual([
      "Checking",
      "Checking",
      "Online",
      "Disabled",
    ]);
    expect(checkingChecks[2]?.detail).toBe(
      "Network connected (service worker not active in dev mode)",
    );
    expect(checkingChecks[3]?.detail).toBe("VITE_FARO_URL not configured");

    const degradedOfflineSwChecks = buildAdminHealthChecks(
      {
        apiStatus: "offline",
        apiLatencyMs: null,
        dbStatus: "degraded",
        dbLatencyMs: null,
      },
      { isOnline: false, hasSwController: true, hasFaro: false },
    );
    expect(degradedOfflineSwChecks).toEqual([
      {
        id: "api-healthy",
        label: "API process",
        detail: "Liveness probe (GET /.well-known/healthy)",
        status: "offline",
        statusLabel: "Offline",
        latencyMs: null,
      },
      {
        id: "db-ready",
        label: "ParadeDB readiness",
        detail: "PostgreSQL query probe (GET /.well-known/ready)",
        status: "degraded",
        statusLabel: "Unavailable",
        latencyMs: null,
      },
      {
        id: "pwa-shell",
        label: "Browser & PWA runtime",
        detail:
          "Browser offline; precached PWA service worker is serving the app shell",
        status: "offline",
        statusLabel: "Offline",
      },
      {
        id: "telemetry",
        label: "Observability collector",
        detail: "VITE_FARO_URL not configured",
        status: "degraded",
        statusLabel: "Disabled",
      },
    ]);

    const offlineNoSwChecks = buildAdminHealthChecks(
      {
        apiStatus: "offline",
        apiLatencyMs: null,
        dbStatus: "offline",
        dbLatencyMs: null,
      },
      { isOnline: false, hasSwController: false, hasFaro: false },
    );
    expect(offlineNoSwChecks).toEqual([
      {
        id: "api-healthy",
        label: "API process",
        detail: "Liveness probe (GET /.well-known/healthy)",
        status: "offline",
        statusLabel: "Offline",
        latencyMs: null,
      },
      {
        id: "db-ready",
        label: "ParadeDB readiness",
        detail: "PostgreSQL query probe (GET /.well-known/ready)",
        status: "offline",
        statusLabel: "Offline",
        latencyMs: null,
      },
      {
        id: "pwa-shell",
        label: "Browser & PWA runtime",
        detail: "Browser reports no network connection",
        status: "offline",
        statusLabel: "Offline",
      },
      {
        id: "telemetry",
        label: "Observability collector",
        detail: "VITE_FARO_URL not configured",
        status: "degraded",
        statusLabel: "Disabled",
      },
    ]);

    const sorted = sortSessionsMostRecentFirst(SAMPLE_SESSIONS);
    expect(sorted.map((s) => s.id)).toEqual(["ses-newest", "ses-older"]);

    const bumped = upsertAndSortSessions(sorted, {
      ...OLDER_SESSION,
      lastUsedAt: "2026-12-20T16:00:00.000Z",
    });
    expect(bumped).toHaveLength(2);
    expect(bumped[0]?.id).toBe("ses-older");

    const inserted = upsertAndSortSessions(sorted, {
      id: "ses-brand-new",
      title: "Brand New",
      preview: "Preview",
      lastUsedAt: "2026-12-20T17:00:00.000Z",
      workspaceItemCount: 0,
    });
    expect(inserted).toHaveLength(3);
    expect(inserted[0]?.id).toBe("ses-brand-new");

    const mapped = mapMessageToConversationItem(
      {
        id: "m-stream",
        role: "assistant",
        content: "Streaming",
        createdAt: "2026-12-20T15:00:00.000Z",
        openedItemIds: ["missing-note"],
      },
      [],
      "m-stream",
    );
    expect(mapped.isStreaming).toBe(true);
    expect(mapped.openedNotes).toEqual([
      { id: "missing-note", title: "Study note" },
    ]);
    const notStreaming = mapMessageToConversationItem(
      {
        id: "m-done",
        role: "assistant",
        content: "Done",
        createdAt: "2026-12-20T15:00:00.000Z",
        openedItemIds: [],
      },
      [],
      "m-stream",
    );
    expect(notStreaming.isStreaming).toBe(false);

    const refNow = Date.parse("2026-12-20T15:00:00.000Z");
    expect(formatRelativeTime("invalid", refNow)).toBe("");
    expect(formatRelativeTime("2026-12-20T14:59:45.000Z", refNow)).toBe(
      "15 seconds ago",
    );
    expect(formatRelativeTime("2026-12-20T14:59:00.000Z", refNow)).toBe(
      "1 minute ago",
    );
    expect(formatRelativeTime("2026-12-20T14:58:20.000Z", refNow)).toBe(
      "2 minutes ago",
    );
    expect(formatRelativeTime("2026-12-20T14:00:00.000Z", refNow)).toBe(
      "1 hour ago",
    );
    expect(formatRelativeTime("2026-12-19T15:00:00.000Z", refNow)).toBe(
      "1 day ago",
    );
    expect(formatRelativeTime("2026-12-14T15:00:00.000Z", refNow)).toBe(
      "6 days ago",
    );
    expect(formatRelativeTime("2026-12-13T15:00:00.000Z", refNow)).toBe(
      "7 days ago",
    );

    const noteItem: WorkspaceNoteItem = {
      kind: "note",
      id: "note-map-1",
      title: "Map Note",
      contentHtml: "<p>Body</p>",
      updatedAt: "2026-12-20T15:00:00.000Z",
    };
    const corpusItem = {
      kind: "corpus" as const,
      id: "corpus-map-1",
      title: "Confessions I.1",
      subtitle: "Augustine",
      target: {
        kind: "scripture" as const,
        ref: "Ps.23",
      },
      updatedAt: "2026-12-20T15:00:00.000Z",
    };
    expect(mapWorkspaceNotes([noteItem, corpusItem])).toEqual([
      {
        id: "note-map-1",
        title: "Map Note",
        contentHtml: "<p>Body</p>",
      },
    ]);
    expect(mapWorkspaceNotes([corpusItem])).toEqual([]);
    expect(mapWorkspaceNotes([])).toEqual([]);
  });

  it("transitions SessionDeskState deterministically across all reducer actions", () => {
    expect(INITIAL_SESSION_DESK_STATE).toEqual({
      sessions: [],
      isLoadingSessions: true,
      isCreatingSession: false,
      activeSessionId: null,
      activeSessionTitle: "New study session",
      messages: [],
      workspaceItems: [],
      activeNoteId: null,
      isWorkspaceOpen: false,
      streamingMessageId: null,
      streamStatusLabel: null,
      errorMessage: null,
      noteSaveState: "saved",
    });

    const closedWithNotes = sessionDeskReducer(INITIAL_SESSION_DESK_STATE, {
      type: "sessionLoaded",
      detail: { ...NEWEST_DETAIL, activeWorkspaceItemId: null },
    });
    expect(closedWithNotes.isWorkspaceOpen).toBe(false);
    expect(closedWithNotes.activeNoteId).toBe("note-1");

    let s = sessionDeskReducer(INITIAL_SESSION_DESK_STATE, {
      type: "sessionsLoadFailed",
    });
    expect(s.isLoadingSessions).toBe(false);

    s = sessionDeskReducer(INITIAL_SESSION_DESK_STATE, {
      type: "sessionsBootstrapped",
      sessions: SAMPLE_SESSIONS,
      activeDetail: NEWEST_DETAIL,
    });
    expect(s.activeSessionId).toBe("ses-newest");
    expect(s.isWorkspaceOpen).toBe(true);
    expect(s.activeNoteId).toBe("note-1");

    s = sessionDeskReducer(s, { type: "workspaceToggled" });
    expect(s.isWorkspaceOpen).toBe(false);
    s = sessionDeskReducer(s, { type: "workspaceToggled" });
    expect(s.isWorkspaceOpen).toBe(true);
    s = sessionDeskReducer(s, { type: "workspaceClosed" });
    expect(s.isWorkspaceOpen).toBe(false);
    s = sessionDeskReducer(s, { type: "noteFocused", noteId: "note-1" });
    expect(s.isWorkspaceOpen).toBe(true);

    s = sessionDeskReducer(s, {
      type: "noteCreated",
      note: {
        kind: "note",
        id: "note-2",
        title: "Second",
        contentHtml: "<p>2</p>",
        updatedAt: "2026-12-20T15:00:00.000Z",
      },
    });
    expect(
      s.sessions.find((x) => x.id === "ses-newest")?.workspaceItemCount,
    ).toBe(2);
    expect(
      s.sessions.find((x) => x.id === "ses-older")?.workspaceItemCount,
    ).toBe(0);

    s = sessionDeskReducer(s, {
      type: "noteTitleEdited",
      noteId: "note-2",
      title: "Second Edited",
    });
    expect(s.noteSaveState).toBe("unsaved");
    expect(s.workspaceItems.find((n) => n.id === "note-1")?.title).toBe(
      "Matthew 5 Study Sheet",
    );
    expect(s.workspaceItems.find((n) => n.id === "note-2")?.title).toBe(
      "Second Edited",
    );

    s = sessionDeskReducer(s, {
      type: "noteContentEdited",
      noteId: "note-2",
      contentHtml: "<p>Updated 2</p>",
    });
    expect(
      s.workspaceItems.find(
        (n): n is WorkspaceNoteItem => n.kind === "note" && n.id === "note-1",
      )?.contentHtml,
    ).toBe("<h2>Beatitudes</h2><p>Initial note paragraph.</p>");
    expect(
      s.workspaceItems.find(
        (n): n is WorkspaceNoteItem => n.kind === "note" && n.id === "note-2",
      )?.contentHtml,
    ).toBe("<p>Updated 2</p>");

    s = sessionDeskReducer(s, {
      type: "noteSaveSucceeded",
      noteId: "note-2",
      updatedAt: "2026-12-20T15:05:00.000Z",
    });
    expect(s.noteSaveState).toBe("saved");
    expect(s.workspaceItems.find((n) => n.id === "note-2")?.updatedAt).toBe(
      "2026-12-20T15:05:00.000Z",
    );
    expect(s.workspaceItems.find((n) => n.id === "note-1")?.updatedAt).toBe(
      "2026-12-20T14:00:00.000Z",
    );

    const corpusTab = {
      kind: "corpus" as const,
      id: "corpus-1",
      title: "Confessions I.1",
      subtitle: "Augustine of Hippo",
      target: {
        kind: "work-unit" as const,
        source: "ccel" as const,
        workId: "augustine/confessions",
        unitKey: "i.1",
      },
      updatedAt: "2026-12-20T14:00:00.000Z",
    };
    const withCorpus = {
      ...s,
      workspaceItems: [...s.workspaceItems, corpusTab],
    };
    expect(
      sessionDeskReducer(withCorpus, {
        type: "noteTitleEdited",
        noteId: "corpus-1",
        title: "Should Not Change",
      }).workspaceItems.find((n) => n.id === "corpus-1"),
    ).toEqual(corpusTab);
    expect(
      sessionDeskReducer(withCorpus, {
        type: "noteContentEdited",
        noteId: "corpus-1",
        contentHtml: "<p>Should Not Change</p>",
      }).workspaceItems.find((n) => n.id === "corpus-1"),
    ).toEqual(corpusTab);
    expect(
      sessionDeskReducer(withCorpus, {
        type: "noteSaveSucceeded",
        noteId: "corpus-1",
        updatedAt: "2026-12-20T19:00:00.000Z",
      }).workspaceItems.find((n) => n.id === "corpus-1"),
    ).toEqual(corpusTab);

    s = sessionDeskReducer(s, { type: "createSessionStarted" });
    expect(s.isCreatingSession).toBe(true);
    s = sessionDeskReducer(s, {
      type: "createSessionFailed",
      message: "Create failed",
    });
    expect(s.isCreatingSession).toBe(false);
    expect(s.errorMessage).toBe("Create failed");

    s = sessionDeskReducer(s, { type: "streamConnecting" });
    expect(s.errorMessage).toBeNull();
    expect(s.streamStatusLabel).toBe("Connecting...");

    s = sessionDeskReducer(s, {
      type: "streamEvent",
      event: {
        event: "turn.started",
        data: {
          userMessage: {
            id: "u-9",
            role: "user",
            content: "Question",
            createdAt: "2026-12-20T16:00:00.000Z",
            openedItemIds: [],
          },
          assistantMessageId: "a-9",
          createdAt: "2026-12-20T16:00:00.000Z",
        },
      },
    });
    expect(s.streamingMessageId).toBe("a-9");
    expect(s.messages.find((m) => m.id === "a-9")?.content).toBe("");
    expect(s.messages.find((m) => m.id === "a-9")?.role).toBe("assistant");
    expect(s.messages.find((m) => m.id === "a-9")?.openedItemIds).toEqual([]);

    s = sessionDeskReducer(s, {
      type: "streamEvent",
      event: { event: "turn.status", data: { label: "Drafting..." } },
    });
    expect(s.streamStatusLabel).toBe("Drafting...");

    s = sessionDeskReducer(s, {
      type: "streamEvent",
      event: {
        event: "message.delta",
        data: { messageId: "a-9", delta: "First " },
      },
    });
    s = sessionDeskReducer(s, {
      type: "streamEvent",
      event: {
        event: "message.delta",
        data: { messageId: "a-9", delta: "Second" },
      },
    });
    expect(s.messages.find((m) => m.id === "a-9")?.content).toBe(
      "First Second",
    );
    expect(s.messages.find((m) => m.id === "u-9")?.content).toBe("Question");

    s = sessionDeskReducer(
      { ...s, isWorkspaceOpen: false },
      {
        type: "streamEvent",
        event: {
          event: "workspace.updated",
          data: {
            messageId: "a-9",
            item: {
              kind: "note",
              id: "note-2",
              title: "Second Updated",
              contentHtml: "<p>Streamed</p>",
              updatedAt: "2026-12-20T16:01:00.000Z",
            },
          },
        },
      },
    );
    expect(s.isWorkspaceOpen).toBe(false);
    expect(s.messages.find((m) => m.id === "a-9")?.openedItemIds).toEqual([
      "note-2",
    ]);
    expect(s.messages.find((m) => m.id === "u-9")?.openedItemIds).toEqual([]);
    expect(s.workspaceItems.find((n) => n.id === "note-1")?.title).toBe(
      "Matthew 5 Study Sheet",
    );

    s = sessionDeskReducer(s, {
      type: "streamEvent",
      event: {
        event: "session.updated",
        data: {
          session: {
            ...OLDER_SESSION,
            title: "Other Updated",
          },
        },
      },
    });
    expect(s.activeSessionTitle).toBe("Newest Sermon Study");

    s = sessionDeskReducer(s, {
      type: "streamFailed",
      message: "Stream failed",
    });
    expect(s.streamingMessageId).toBeNull();
    expect(s.streamStatusLabel).toBeNull();
    expect(s.errorMessage).toBe("Stream failed");
  });
});

describe("App & ApiClient", () => {
  it("loads /api/sessions without API status clutter on home, keeps open notes Saved without spurious PATCH writes, and probes health & readiness on /admin", async () => {
    const requestedUrls: string[] = [];
    const requestedMethods: string[] = [];
    const runtime = makeTestRuntime((url, request) => {
      requestedUrls.push(url.pathname);
      requestedMethods.push(`${request.method} ${url.pathname}`);
      return (
        defaultReadResponse(url.pathname, request.method) ??
        Response.json({ message: "not found" }, { status: 404 })
      );
    });

    const screen = await renderApp(runtime);

    await expect
      .element(screen.getByText("Welcome back to your Matthew 5 study."))
      .toBeVisible();
    await expect
      .element(screen.getByText("Initial note paragraph."))
      .toBeVisible();
    await expect.element(screen.getByText("Saved")).toBeVisible();
    expect(
      requestedMethods.filter((entry) => entry.startsWith("PATCH ")),
    ).toEqual([]);
    expect(screen.container.textContent).not.toContain("API: ok");
    expect(window.location.pathname).toBe("/sessions/ses-newest");

    // Navigate to /admin via System health footer button
    const callsBeforeAdmin = requestedUrls.filter(
      (u) => u === "/.well-known/healthy",
    ).length;
    await userEvent.click(
      screen.getByRole("button", { name: "System health" }),
    );
    expect(window.location.pathname).toBe("/admin");
    await expect.element(screen.getByText("API: ok")).toBeVisible();
    await expect.element(screen.getByText("Ready")).toBeVisible();
    await expect
      .element(screen.getByText(/Last checked \d{2}:\d{2}:\d{2}\./u))
      .toBeVisible();

    await userEvent.click(
      screen.getByRole("button", { name: "Refresh status" }),
    );
    await expect.element(screen.getByText("API: ok")).toBeVisible();
    expect(
      requestedUrls.filter((u) => u === "/.well-known/healthy").length,
    ).toBeGreaterThanOrEqual(callsBeforeAdmin + 2);

    // Return to sessions from /admin
    await userEvent.click(
      screen.getByRole("button", { name: "Back to sessions" }),
    );
    expect(requestedUrls).toContain("/.well-known/healthy");
    expect(requestedUrls).toContain("/.well-known/ready");
  });

  it("streams named SSE events, opens & updates a TipTap workspace note, and auto-saves note edits via PATCH", async () => {
    const patchedNotes: Array<{ readonly url: string; readonly body: string }> =
      [];

    const sseBody = [
      `event: turn.started\ndata: ${JSON.stringify({
        userMessage: {
          id: "msg-u1",
          role: "user",
          content: "Draft a note on Psalm 23",
          createdAt: "2026-12-20T15:00:00.000Z",
          openedItemIds: [],
        },
        assistantMessageId: "msg-a1",
        createdAt: "2026-12-20T15:00:00.000Z",
      })}\n\n`,
      `event: turn.status\ndata: ${JSON.stringify({
        label: "Opening study note in workspace...",
      })}\n\n`,
      `event: message.delta\ndata: ${JSON.stringify({
        messageId: "msg-a1",
        delta: "I opened a Psalm 23 note ",
      })}\n\n`,
      `event: workspace.opened\ndata: ${JSON.stringify({
        messageId: "msg-a1",
        item: {
          kind: "note",
          id: "note-psalm-23",
          title: "Study Note: Psalm 23",
          contentHtml: "<h2>Psalm 23</h2><p>The Lord is my shepherd.</p>",
          updatedAt: "2026-12-20T15:00:01.000Z",
        },
      })}\n\n`,
      `event: message.delta\ndata: ${JSON.stringify({
        messageId: "msg-a1",
        delta: "in your workspace.",
      })}\n\n`,
      `event: workspace.updated\ndata: ${JSON.stringify({
        messageId: "msg-a1",
        item: {
          kind: "note",
          id: "note-psalm-23",
          title: "Study Note: Psalm 23",
          contentHtml:
            "<h2>Psalm 23</h2><p>The Lord is my shepherd. Still waters.</p>",
          updatedAt: "2026-12-20T15:00:02.000Z",
        },
      })}\n\n`,
      `event: session.updated\ndata: ${JSON.stringify({
        session: {
          id: "ses-created",
          title: "Draft a note on Psalm 23",
          preview: "I opened a Psalm 23 note in your workspace.",
          lastUsedAt: "2026-12-20T15:00:02.000Z",
          workspaceItemCount: 1,
        },
      })}\n\n`,
      `event: turn.completed\ndata: ${JSON.stringify({
        message: {
          id: "msg-a1",
          role: "assistant",
          content: "I opened a Psalm 23 note in your workspace.",
          createdAt: "2026-12-20T15:00:02.000Z",
          openedItemIds: ["note-psalm-23"],
        },
      })}\n\n`,
    ].join("");

    const runtime = makeTestRuntime((url, request) => {
      const base = defaultReadResponse(url.pathname, request.method);
      if (base) {
        return base;
      }
      if (url.pathname === "/api/sessions" && request.method === "POST") {
        const created: SessionDetail = {
          id: "ses-created",
          title: "New study session",
          lastUsedAt: "2026-12-20T14:59:00.000Z",
          messages: [],
          workspaceItems: [],
          activeWorkspaceItemId: null,
        };
        return Response.json(created, { status: 201 });
      }
      if (
        url.pathname === "/api/sessions/ses-created/messages" &&
        request.method === "POST"
      ) {
        return new Response(sseBody, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      if (
        url.pathname === "/api/sessions/ses-created/notes/note-psalm-23" &&
        request.method === "PATCH"
      ) {
        const rawBody =
          request.body._tag === "Uint8Array"
            ? new TextDecoder().decode(request.body.body)
            : "";
        patchedNotes.push({ url: url.pathname, body: rawBody });
        return Response.json(
          {
            kind: "note",
            id: "note-psalm-23",
            title: "Study Note: Psalm 23",
            contentHtml: "<h2>Psalm 23</h2><p>Edited</p>",
            updatedAt: "2026-12-20T15:01:00.000Z",
          },
          { status: 200 },
        );
      }
      return Response.json({ message: "not found" }, { status: 404 });
    });

    const screen = await renderBootstrappedApp(runtime);

    await userEvent.click(screen.getByRole("button", { name: "New session" }));
    expect(window.location.pathname).toBe("/sessions/ses-created");

    const composer = screen.getByRole("textbox", { name: "Message tuke" });
    await userEvent.type(composer, "Draft a note on Psalm 23");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));

    await expect
      .element(
        screen
          .getByRole("main")
          .getByText("I opened a Psalm 23 note in your workspace."),
      )
      .toBeVisible();
    await expect
      .element(
        screen
          .getByRole("navigation", { name: "Recent sessions" })
          .getByText("I opened a Psalm 23 note in your workspace."),
      )
      .toBeVisible();
    await expect
      .element(screen.getByText("The Lord is my shepherd. Still waters."))
      .toBeVisible();

    const noteBody = screen.getByRole("textbox", { name: "Note body" });
    await userEvent.click(noteBody);
    await userEvent.type(noteBody, " My reflection.");

    await expect
      .poll(() => patchedNotes.length, { timeout: 3000 })
      .toBeGreaterThan(0);
    await expect.element(screen.getByText("Saved")).toBeVisible();
    expect(patchedNotes[0]?.body).toContain("My reflection.");
  });

  it("supports session switching, popstate navigation, manual note creation & title edits, stream stop, and error alerts", async () => {
    const olderDetail: SessionDetail = {
      id: "ses-older",
      title: "Older Morning Rule",
      lastUsedAt: "2026-12-18T08:00:00.000Z",
      activeWorkspaceItemId: null,
      messages: [
        {
          id: "m-old",
          role: "assistant",
          content: "Morning prayer draft ready.",
          createdAt: "2026-12-18T08:00:00.000Z",
          openedItemIds: [],
        },
      ],
      workspaceItems: [],
    };

    let failStream = false;
    const runtime = makeTestRuntime((url, request) => {
      const base = defaultReadResponse(url.pathname, request.method);
      if (base) {
        return base;
      }
      if (url.pathname === "/api/sessions/ses-older") {
        return Response.json(olderDetail, { status: 200 });
      }
      if (
        url.pathname === "/api/sessions/ses-newest/notes" &&
        request.method === "POST"
      ) {
        return Response.json(
          {
            kind: "note",
            id: "note-extra",
            title: "Extra Note",
            contentHtml: "<p>Blank extra sheet.</p>",
            updatedAt: "2026-12-20T15:10:00.000Z",
          },
          { status: 201 },
        );
      }
      if (
        url.pathname.startsWith("/api/sessions/ses-newest/notes/") &&
        request.method === "PATCH"
      ) {
        return Response.json(
          {
            kind: "note",
            id: "note-extra",
            title: "Renamed Extra Note",
            contentHtml: "<p>Blank extra sheet.</p>",
            updatedAt: "2026-12-20T15:11:00.000Z",
          },
          { status: 200 },
        );
      }
      if (
        url.pathname === "/api/sessions/ses-older/messages" &&
        request.method === "POST"
      ) {
        if (failStream) {
          return Response.json({ message: "upstream down" }, { status: 500 });
        }
        const openStream = new ReadableStream({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                `event: turn.status\ndata: ${JSON.stringify({ label: "Thinking slowly..." })}\n\n`,
              ),
            );
          },
        });
        return new Response(openStream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return Response.json({ message: "not found" }, { status: 404 });
    });

    const screen = await renderBootstrappedApp(runtime);

    await userEvent.click(screen.getByRole("button", { name: "New note" }));
    await expect.element(screen.getByText("Blank extra sheet.")).toBeVisible();

    const titleInput = screen.getByRole("textbox", { name: "Note title" });
    await userEvent.type(titleInput, " Renamed");

    await userEvent.click(
      screen.getByRole("button", { name: "Close workspace" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Open note: Matthew 5 Study Sheet" }),
    );
    await expect
      .element(screen.getByText("Initial note paragraph."))
      .toBeVisible();

    await userEvent.click(
      screen.getByRole("button", { name: "Hide workspace" }),
    );

    await userEvent.click(
      screen.getByRole("button", { name: /Older Morning Rule/u }),
    );
    await expect
      .element(screen.getByText("Morning prayer draft ready."))
      .toBeVisible();

    const composer = screen.getByRole("textbox", { name: "Message tuke" });
    await userEvent.type(composer, "Hold stream open");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await expect
      .element(screen.getByRole("button", { name: "Stop" }))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    await expect
      .element(screen.getByRole("button", { name: "Send" }))
      .toBeVisible();

    failStream = true;
    await userEvent.type(composer, "Fail please");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await expect.element(screen.getByRole("alert")).toBeVisible();

    window.history.pushState(null, "", "/sessions/ses-newest");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await expect
      .element(screen.getByText("Welcome back to your Matthew 5 study."))
      .toBeVisible();

    // Popstate to a missing session surfaces "Could not load the requested session."
    window.history.pushState(null, "", "/sessions/ses-404");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Could not load the requested session.");
  });

  it("boots directly into a requested /sessions/:id URL and surfaces selection errors when a session fails to load", async () => {
    window.history.replaceState(null, "", "/sessions/ses-older");
    let failOlderAfterBoot = false;
    let olderFetches = 0;

    const runtime = makeTestRuntime((url, request) => {
      if (url.pathname === "/api/sessions" && request.method === "GET") {
        return Response.json({ sessions: SAMPLE_SESSIONS }, { status: 200 });
      }
      if (url.pathname === "/api/sessions/ses-older") {
        olderFetches++;
        if (failOlderAfterBoot) {
          return Response.json({ message: "gone" }, { status: 404 });
        }
        return Response.json(
          {
            id: "ses-older",
            title: "Older Morning Rule",
            lastUsedAt: "2026-12-18T08:00:00.000Z",
            activeWorkspaceItemId: null,
            messages: [
              {
                id: "m-1",
                role: "assistant",
                content: "Booted directly into older session.",
                createdAt: "2026-12-18T08:00:00.000Z",
                openedItemIds: [],
              },
            ],
            workspaceItems: [],
          } satisfies SessionDetail,
          { status: 200 },
        );
      }
      if (url.pathname === "/api/sessions/ses-newest") {
        return Response.json(NEWEST_DETAIL, { status: 200 });
      }
      return Response.json({ message: "not found" }, { status: 404 });
    });

    const screen = await renderReadySessionsApp(runtime);
    await expect
      .element(screen.getByText("Booted directly into older session."))
      .toBeVisible();
    expect(olderFetches).toBe(1);

    // Clicking the already-active session does not refetch it
    await userEvent.click(
      screen.getByRole("button", { name: /Older Morning Rule/u }),
    );
    expect(olderFetches).toBe(1);

    // Switch to ses-newest, then fail loading ses-older on click
    await userEvent.click(
      screen.getByRole("button", { name: /Newest Sermon Study/u }),
    );
    await expect
      .element(screen.getByText("Welcome back to your Matthew 5 study."))
      .toBeVisible();

    failOlderAfterBoot = true;
    await userEvent.click(
      screen.getByRole("button", { name: /Older Morning Rule/u }),
    );
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Could not load the requested session.");
  });

  it("auto-creates a session when sending from an empty history and surfaces API error states", async () => {
    let createShouldFail = true;
    const runtime = makeTestRuntime((url, request) => {
      if (url.pathname === "/api/sessions" && request.method === "GET") {
        return Response.json({ sessions: [] }, { status: 200 });
      }
      if (url.pathname === "/api/sessions" && request.method === "POST") {
        if (createShouldFail) {
          return Response.json({ message: "db error" }, { status: 500 });
        }
        return Response.json(
          {
            id: "ses-auto",
            title: "New study session",
            lastUsedAt: "2026-12-20T16:00:00.000Z",
            messages: [],
            workspaceItems: [
              {
                kind: "note",
                id: "note-auto",
                title: "Auto Note",
                contentHtml: "<p>Initial</p>",
                updatedAt: "2026-12-20T16:00:00.000Z",
              },
            ],
            activeWorkspaceItemId: "note-auto",
          } satisfies SessionDetail,
          { status: 201 },
        );
      }
      if (
        url.pathname === "/api/sessions/ses-auto/messages" &&
        request.method === "POST"
      ) {
        return new Response(
          `event: turn.completed\ndata: ${JSON.stringify({
            message: {
              id: "m-auto",
              role: "assistant",
              content: "Auto session reply.",
              createdAt: "2026-12-20T16:00:01.000Z",
              openedItemIds: [],
            },
          })}\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }
      return Response.json({ message: "fail" }, { status: 500 });
    });

    const screen = await renderReadySessionsApp(runtime);
    await expect
      .element(screen.getByText("No sessions yet. Start a new session above."))
      .toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "New session" }));
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Could not start a new session.");

    createShouldFail = false;
    await userEvent.click(
      screen.getByRole("button", {
        name: "Draft a study note on Psalm 23 stillness",
      }),
    );
    await expect.element(screen.getByText("Auto session reply.")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "New note" }));
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Could not create a note in this session.");

    const noteTitle = screen.getByRole("textbox", { name: "Note title" });
    await userEvent.type(noteTitle, "X");
    await expect.element(screen.getByText("Save failed")).toBeVisible();
  });

  it("retries transient 503 responses on /admin health checks and renders degraded/offline states", async () => {
    window.history.replaceState(null, "", "/admin");
    let attempts = 0;
    const runtime = makeTestRuntime((url) => {
      if (url.pathname === "/.well-known/healthy") {
        attempts++;
        if (attempts < 2) {
          return Response.json({ status: "starting" }, { status: 503 });
        }
        return Response.json({ status: "ok" }, { status: 200 });
      }
      return Response.json({ status: "db down" }, { status: 503 });
    }, 3);

    const screen = await renderApp(runtime);

    await expect.element(screen.getByText("API: ok")).toBeVisible();
    await expect.element(screen.getByText("Unavailable")).toBeVisible();
    expect(attempts).toBe(2);
  });

  it("renders API: offline on /admin when the API stays unavailable", async () => {
    window.history.replaceState(null, "", "/admin");
    const runtime = makeTestRuntime(() =>
      Response.json({ status: "broken" }, { status: 503 }),
    );

    const screen = await renderApp(runtime);

    await expect.element(screen.getByText("API: offline")).toBeVisible();
  });

  it("fails with a defect when VITE_API_URL is missing and routes to the configured URL when set", async () => {
    const missingRuntime = makeLiveApiRuntime("");
    runtimes.push(missingRuntime);
    await expect(
      missingRuntime.runPromise(ApiClient.use((c) => c.healthy())),
    ).rejects.toThrow("Missing required environment variable: VITE_API_URL");

    const seenUrls: string[] = [];
    const stubHttp = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request, url) => {
        seenUrls.push(url.toString());
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({ status: "ok" }, { status: 200 }),
          ),
        );
      }),
    );
    const configuredRuntime = makeLiveApiRuntime(
      "http://api.live.test",
      stubHttp,
    );
    runtimes.push(configuredRuntime);
    const health = await configuredRuntime.runPromise(
      ApiClient.use((c) => c.healthy()),
    );
    expect(health).toEqual({ status: "ok" });
    expect(seenUrls).toEqual(["http://api.live.test/.well-known/healthy"]);
  });

  it("filters corpus workspace items out of the notes list on SessionsDeskScreen", async () => {
    const mixedDetail: SessionDetail = {
      ...NEWEST_DETAIL,
      workspaceItems: [
        ...NEWEST_DETAIL.workspaceItems,
        {
          kind: "corpus",
          id: "corpus-hidden",
          title: "Corpus Only Tab",
          subtitle: "Book I",
          target: {
            kind: "scripture",
            ref: "Ps.23",
          },
          updatedAt: "2026-12-20T14:00:00.000Z",
        },
      ],
    };
    const runtime = makeTestRuntime((url) => {
      if (url.pathname === "/api/sessions/ses-newest") {
        return Response.json(mixedDetail, { status: 200 });
      }
      return (
        defaultReadResponse(url.pathname) ?? Response.json({}, { status: 404 })
      );
    });

    const screen = await renderApp(runtime);
    await expect
      .element(screen.getByRole("textbox", { name: "Note title" }))
      .toHaveValue("Matthew 5 Study Sheet");
    expect(screen.getByText("Corpus Only Tab").query()).toBeNull();
  });
});
