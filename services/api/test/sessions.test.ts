import { assert, describe, it } from "@effect/vitest";
import {
  Api,
  AssistantStreamError,
  type SessionDetail,
  SessionNotFoundError,
  type SessionStreamEvent,
  type WorkspaceNoteItem,
} from "@tuke/api-contract";
import { Effect, Layer, Stream, Tracer } from "effect";
import { HttpServer } from "effect/http";
import { HttpApiTest } from "effect/http-api";
import {
  AssistantEngine,
  chunkTextToDeltas,
  extractTopicLabel,
  findTargetCorpusItem,
  findTargetNote,
} from "../src/sessions/assistant.ts";
import { SessionsApiHandlers } from "../src/sessions/handlers.ts";
import {
  deriveTitleFromPrompt,
  SessionRepository,
  sameCorpusTarget,
  stripHtmlPreview,
} from "../src/sessions/repository.ts";

const FastSessionsTestLayer = Layer.mergeAll(
  SessionsApiHandlers.pipe(
    Layer.provide(
      Layer.mergeAll(
        SessionRepository.layerMemory,
        AssistantEngine.layerScripted({ chunkDelay: "0 millis" }),
      ),
    ),
  ),
  HttpServer.layerServices,
);

const makeClient = HttpApiTest.groups(Api, ["sessions"]);

function expectStreamError(content: string, expectedMessage: string) {
  return Effect.gen(function* () {
    const client = yield* makeClient;
    const stream = yield* client.sessions.sendMessage({
      params: { sessionId: "ses-john-15" },
      payload: { content },
    });
    const err = yield* Stream.runCollect(stream).pipe(Effect.flip);
    assert.strictEqual(err._tag, "AssistantStreamError");
    if (err._tag === "AssistantStreamError") {
      assert.strictEqual(err.message, expectedMessage);
    }
  });
}

describe("SessionsApiHandlers", () => {
  it("formats previews, titles, topics, and 3-word token delta chunks at exact boundaries", () => {
    assert.strictEqual(
      stripHtmlPreview("  <h2>Alpha</h2>   <p><b>Beta</b>  Gamma</p>  "),
      "Alpha Beta Gamma",
    );
    const exact96 = "a".repeat(96);
    assert.strictEqual(stripHtmlPreview(exact96), exact96);
    assert.strictEqual(
      stripHtmlPreview(`${"a".repeat(92)}   bcde`),
      `${"a".repeat(92)}...`,
    );

    assert.strictEqual(
      deriveTitleFromPrompt("   Quiet   morning   prayer   "),
      "Quiet morning prayer",
    );
    const exact46 = "x".repeat(46);
    assert.strictEqual(deriveTitleFromPrompt(exact46), exact46);
    assert.strictEqual(
      deriveTitleFromPrompt(`${"x".repeat(42)}   yzab`),
      `${"x".repeat(42)}...`,
    );

    assert.strictEqual(
      extractTopicLabel("   Psalm   23:1   stillness?!!  "),
      "Psalm 23:1 stillness",
    );
    const exact42 = "y".repeat(42);
    assert.strictEqual(extractTopicLabel(exact42), exact42);
    assert.strictEqual(
      extractTopicLabel(`${"y".repeat(38)}   zabc`),
      `${"y".repeat(38)}...`,
    );

    assert.deepStrictEqual(chunkTextToDeltas("one two three four"), [
      { _tag: "Delta", delta: "one two three " },
      { _tag: "Delta", delta: "four" },
    ]);
  });

  it.effect(
    "lists seeded sessions in reverse chronological order (most recently used first)",
    () =>
      Effect.gen(function* () {
        const client = yield* makeClient;
        const { sessions } = yield* client.sessions.list();

        assert.strictEqual(sessions.length, 3);
        assert.deepStrictEqual(
          sessions.map((s) => s.id),
          ["ses-sermon-mount", "ses-john-15", "ses-morning-rhythm"],
        );
        const [first, second, third] = sessions;
        assert.isDefined(first);
        assert.isDefined(second);
        assert.isDefined(third);
        assert.isTrue((first?.lastUsedAt ?? "") > (second?.lastUsedAt ?? ""));
        assert.isTrue((second?.lastUsedAt ?? "") > (third?.lastUsedAt ?? ""));

        const detail = yield* client.sessions.get({
          params: { sessionId: "ses-sermon-mount" },
        });
        assert.strictEqual(detail.workspaceItems.length, 2);
        assert.strictEqual(detail.activeWorkspaceItemId, "note-matt-5");
      }).pipe(Effect.provide(FastSessionsTestLayer)),
  );

  it.effect(
    "creates a new session at the top of history and streams named SSE events that open and update a workspace note",
    () =>
      Effect.gen(function* () {
        const client = yield* makeClient;
        const created = yield* client.sessions.create({ payload: {} });
        assert.strictEqual(created.title, "New study session");
        assert.strictEqual(created.messages.length, 0);
        assert.strictEqual(created.workspaceItems.length, 0);

        const afterCreate = yield* client.sessions.list();
        assert.strictEqual(afterCreate.sessions[0]?.id, created.id);
        assert.strictEqual(
          afterCreate.sessions[0]?.preview,
          "No messages yet. Ask a question or draft a note.",
        );

        const stream = yield* client.sessions.sendMessage({
          params: { sessionId: created.id },
          payload: { content: "Draft a study note on Psalm 23 stillness" },
        });
        const events = yield* Stream.runCollect(stream);
        const eventNames = events.map((e) => e.event);

        assert.strictEqual(eventNames[0], "turn.started");
        assert.include(eventNames, "turn.status");
        assert.include(eventNames, "message.delta");
        assert.include(eventNames, "workspace.opened");
        assert.include(eventNames, "workspace.updated");
        assert.include(eventNames, "session.updated");
        assert.strictEqual(eventNames[eventNames.length - 1], "turn.completed");

        const opened = events.find(
          (
            e,
          ): e is Extract<
            SessionStreamEvent,
            { readonly event: "workspace.opened" }
          > => e.event === "workspace.opened",
        );
        assert.isDefined(opened);
        assert.strictEqual(opened?.data.item.kind, "note");
        assert.include(opened?.data.item.title, "Psalm 23 stillness");

        const reloaded = yield* client.sessions.get({
          params: { sessionId: created.id },
        });
        assert.strictEqual(
          reloaded.title,
          "Draft a study note on Psalm 23 stillness",
        );
        assert.strictEqual(reloaded.messages.length, 2);
        assert.strictEqual(reloaded.messages[1]?.openedItemIds.length, 1);
        assert.strictEqual(reloaded.workspaceItems.length, 1);
        assert.strictEqual(
          reloaded.activeWorkspaceItemId,
          opened?.data.item.id ?? null,
        );
        const firstNote = reloaded.workspaceItems.find(
          (item) => item.kind === "note",
        );
        assert.include(firstNote?.contentHtml ?? "", "Practice &amp; Prayer");
      }).pipe(Effect.provide(FastSessionsTestLayer)),
  );

  it.effect(
    "reorders an older session to the top when messaged, updates its existing note, and supports direct conversational replies",
    () =>
      Effect.gen(function* () {
        const client = yield* makeClient;

        // ses-morning-rhythm starts last and has activeWorkspaceItemId === null
        const updateStream = yield* client.sessions.sendMessage({
          params: { sessionId: "ses-morning-rhythm" },
          payload: {
            content: "Add an eveningexamen question to my morning rule",
          },
        });
        const updateEvents = yield* Stream.runCollect(updateStream);
        assert.isTrue(updateEvents.some((e) => e.event === "workspace.opened"));

        const listed = yield* client.sessions.list();
        assert.strictEqual(listed.sessions[0]?.id, "ses-morning-rhythm");

        // Now activeWorkspaceItemId is "note-morning-rhythm"; an "expand" prompt emits workspace.updated
        const secondUpdate = yield* client.sessions.sendMessage({
          params: { sessionId: "ses-morning-rhythm" },
          payload: { content: "Expand the silence practice with a breath cue" },
        });
        const secondEvents = yield* Stream.runCollect(secondUpdate);
        assert.isTrue(
          secondEvents.some((e) => e.event === "workspace.updated"),
        );

        // Conversational follow-up without note keywords keeps note count unchanged
        const beforeChat = yield* client.sessions.get({
          params: { sessionId: "ses-morning-rhythm" },
        });
        const chatStream = yield* client.sessions.sendMessage({
          params: { sessionId: "ses-morning-rhythm" },
          payload: { content: "Why is starting small helpful on busy days?" },
        });
        const chatEvents = yield* Stream.runCollect(chatStream);
        assert.isTrue(chatEvents.some((e) => e.event === "message.delta"));
        assert.isFalse(chatEvents.some((e) => e.event === "workspace.opened"));

        const afterChat = yield* client.sessions.get({
          params: { sessionId: "ses-morning-rhythm" },
        });
        assert.strictEqual(
          afterChat.workspaceItems.length,
          beforeChat.workspaceItems.length,
        );
      }).pipe(Effect.provide(FastSessionsTestLayer)),
  );

  it.effect(
    "creates and updates editable workspace notes and persists changes",
    () =>
      Effect.gen(function* () {
        const client = yield* makeClient;
        const createdNote = yield* client.sessions.createNote({
          params: { sessionId: "ses-john-15" },
          payload: {
            title: "Evening Examen",
            contentHtml: "<h2>Gratitude</h2><p>First draft</p>",
          },
        });
        assert.strictEqual(createdNote.title, "Evening Examen");

        const patchedNote = yield* client.sessions.updateNote({
          params: { sessionId: "ses-john-15", noteId: createdNote.id },
          payload: {
            title: "Evening Examen (Revised)",
            contentHtml: "<h2>Gratitude</h2><p>Revised in TipTap workspace</p>",
          },
        });
        assert.strictEqual(patchedNote.title, "Evening Examen (Revised)");
        assert.include(patchedNote.contentHtml, "Revised in TipTap workspace");

        const detail = yield* client.sessions.get({
          params: { sessionId: "ses-john-15" },
        });
        assert.strictEqual(detail.activeWorkspaceItemId, createdNote.id);
        const stored = detail.workspaceItems.find(
          (item) => item.id === createdNote.id,
        );
        assert.deepStrictEqual(stored, patchedNote);
      }).pipe(Effect.provide(FastSessionsTestLayer)),
  );

  it.effect(
    "saves partial assistant text when a client stops the SSE stream mid-turn",
    () =>
      Effect.gen(function* () {
        const client = yield* makeClient;
        const created = yield* client.sessions.create({
          payload: { title: "Interruptible Session" },
        });
        const stream = yield* client.sessions.sendMessage({
          params: { sessionId: created.id },
          payload: { content: "Draft a note on patience in trials" },
        });

        // Take turn.started, session.updated, turn.status, and first message.delta, then stop
        const partial = yield* Stream.runCollect(Stream.take(stream, 4));
        assert.strictEqual(partial.length, 4);

        const afterStop = yield* client.sessions.get({
          params: { sessionId: created.id },
        });
        assert.strictEqual(afterStop.messages.length, 2);
        assert.strictEqual(afterStop.messages[1]?.role, "assistant");
        assert.isTrue((afterStop.messages[1]?.content.length ?? 0) > 0);
      }).pipe(Effect.provide(FastSessionsTestLayer)),
  );

  it.effect(
    "escapes HTML characters in scripted notes, truncates long titles/previews, isolates multi-note updates, and handles blank titles",
    () =>
      Effect.gen(function* () {
        const client = yield* makeClient;

        const customSession = yield* client.sessions.create({
          payload: { title: "  Custom Study Title  " },
        });
        assert.strictEqual(customSession.title, "Custom Study Title");

        const blankTitleSession = yield* client.sessions.create({
          payload: { title: "   " },
        });
        assert.strictEqual(blankTitleSession.title, "New study session");

        const longXssPrompt =
          'Draft a study note on <script>alert("a&b")</script> and steady patience across fifty characters?!';
        const stream = yield* client.sessions.sendMessage({
          params: { sessionId: blankTitleSession.id },
          payload: { content: longXssPrompt },
        });
        yield* Stream.runCollect(stream);

        const detail = yield* client.sessions.get({
          params: { sessionId: blankTitleSession.id },
        });
        assert.isTrue(detail.title.endsWith("..."));
        assert.isTrue(detail.title.length <= 46);
        const firstGenerated = detail.workspaceItems.find(
          (item) => item.kind === "note",
        );
        const generatedHtml = firstGenerated?.contentHtml ?? "";
        assert.include(generatedHtml, "&lt;script&gt;");
        assert.include(generatedHtml, "&quot;a&amp;b&quot;");
        assert.notInclude(generatedHtml, "<script>");

        const listed = yield* client.sessions.list();
        const summary = listed.sessions.find(
          (s) => s.id === blankTitleSession.id,
        );
        assert.isTrue((summary?.preview.length ?? 0) <= 96);
        assert.isTrue(summary?.preview.endsWith("...") ?? false);

        // Blank note title defaults to "Untitled note", and updating one note leaves sibling notes untouched
        const untitled = yield* client.sessions.createNote({
          params: { sessionId: "ses-sermon-mount" },
          payload: { title: "   " },
        });
        assert.strictEqual(untitled.title, "Untitled note");
        assert.include(untitled.contentHtml, "Capture observations");

        const clearedTitle = yield* client.sessions.updateNote({
          params: { sessionId: "ses-sermon-mount", noteId: untitled.id },
          payload: { title: "   " },
        });
        assert.strictEqual(clearedTitle.title, "Untitled note");

        const sermonDetail = yield* client.sessions.get({
          params: { sessionId: "ses-sermon-mount" },
        });
        const mattNote = sermonDetail.workspaceItems.find(
          (n) => n.id === "note-matt-5",
        );
        assert.strictEqual(mattNote?.title, "Matthew 5:13-16 Study Notes");

        // Updating when activeWorkspaceItemId points to the non-first note updates THAT active note
        const activeUpdateStream = yield* client.sessions.sendMessage({
          params: { sessionId: "ses-sermon-mount" },
          payload: { content: "Expand this hospitality check-in" },
        });
        yield* Stream.runCollect(activeUpdateStream);
        const afterActiveUpdate = yield* client.sessions.get({
          params: { sessionId: "ses-sermon-mount" },
        });
        const updatedUntitled = afterActiveUpdate.workspaceItems.find(
          (n): n is WorkspaceNoteItem =>
            n.kind === "note" && n.id === untitled.id,
        );
        assert.include(
          updatedUntitled?.contentHtml ?? "",
          "Added Reflection: Expand this hospitality check-in",
        );
        const untouchedMatt = afterActiveUpdate.workspaceItems.find(
          (n): n is WorkspaceNoteItem =>
            n.kind === "note" && n.id === "note-matt-5",
        );
        assert.notInclude(
          untouchedMatt?.contentHtml ?? "",
          "Added Reflection: Expand this hospitality check-in",
        );
      }).pipe(Effect.provide(FastSessionsTestLayer)),
  );

  it.effect(
    "returns typed errors for missing sessions, missing notes, blank messages, and mid-stream failures",
    () =>
      Effect.gen(function* () {
        const client = yield* makeClient;

        const missingSession = yield* client.sessions
          .get({ params: { sessionId: "ses-missing" } })
          .pipe(Effect.flip);
        assert.strictEqual(missingSession._tag, "SessionNotFoundError");

        const emptyMsg = yield* client.sessions
          .sendMessage({
            params: { sessionId: "ses-john-15" },
            payload: { content: "   " },
          })
          .pipe(Effect.flip);
        assert.strictEqual(emptyMsg._tag, "EmptyMessageError");

        const missingNote = yield* client.sessions
          .updateNote({
            params: { sessionId: "ses-john-15", noteId: "note-missing" },
            payload: { title: "Nope" },
          })
          .pipe(Effect.flip);
        assert.strictEqual(missingNote._tag, "WorkspaceItemNotFoundError");
      }).pipe(Effect.provide(FastSessionsTestLayer)),
  );

  it.effect(
    "propagates typed AssistantStreamError over SSE when the assistant stream fails mid-turn",
    () => {
      const FailingAssistantLayer = Layer.mergeAll(
        SessionsApiHandlers.pipe(
          Layer.provide(
            Layer.mergeAll(
              SessionRepository.layerMemory,
              Layer.succeed(
                AssistantEngine,
                AssistantEngine.of({
                  respond: () =>
                    Stream.make({
                      _tag: "Delta" as const,
                      delta: "Partial before outage",
                    }).pipe(
                      Stream.concat(
                        Stream.fail(
                          new AssistantStreamError({
                            message: "Simulated upstream model interruption",
                          }),
                        ),
                      ),
                    ),
                }),
              ),
            ),
          ),
        ),
        HttpServer.layerServices,
      );

      return expectStreamError(
        "Trigger simulated stream error",
        "Simulated upstream model interruption",
      ).pipe(Effect.provide(FailingAssistantLayer));
    },
  );

  it("compares corpus targets accurately with sameCorpusTarget", () => {
    assert.isTrue(
      sameCorpusTarget(
        { kind: "scripture", ref: "John.15.1-John.15.8" },
        { kind: "scripture", ref: "John.15.1-John.15.8" },
      ),
    );
    assert.isTrue(
      sameCorpusTarget(
        { kind: "scripture", ref: "John.15.1-John.15.8" },
        { kind: "scripture", ref: "John.15.1-John.15.8", translation: "" },
      ),
    );
    assert.isTrue(
      sameCorpusTarget(
        { kind: "scripture", ref: "John.15.1-John.15.8", translation: "ESV" },
        { kind: "scripture", ref: "John.15.1-John.15.8", translation: "ESV" },
      ),
    );
    assert.isFalse(
      sameCorpusTarget(
        { kind: "scripture", ref: "John.15.1-John.15.8", translation: "ESV" },
        { kind: "scripture", ref: "John.15.1-John.15.8" },
      ),
    );
    assert.isFalse(
      sameCorpusTarget(
        { kind: "scripture", ref: "John.15.1-John.15.8", translation: "ESV" },
        { kind: "scripture", ref: "John.15.1-John.15.8", translation: "KJV" },
      ),
    );
    assert.isFalse(
      sameCorpusTarget(
        { kind: "scripture", ref: "John.15.1" },
        { kind: "scripture", ref: "John.15.2" },
      ),
    );
    const makeWorkUnit = (
      highlightPassageId?: string,
      overrides?: {
        readonly source?: "ccel" | "sefaria" | "pseudepigrapha";
        readonly workId?: string;
        readonly unitKey?: string;
      },
    ) => ({
      kind: "work-unit" as const,
      source: overrides?.source ?? ("ccel" as const),
      workId: overrides?.workId ?? "augustine/confessions",
      unitKey: overrides?.unitKey ?? "book-1.ch-1",
      ...(highlightPassageId !== undefined ? { highlightPassageId } : {}),
    });
    assert.isTrue(sameCorpusTarget(makeWorkUnit("p-1"), makeWorkUnit("p-2")));
    assert.isTrue(sameCorpusTarget(makeWorkUnit("p-1"), makeWorkUnit()));
    assert.isFalse(
      sameCorpusTarget(
        makeWorkUnit(),
        makeWorkUnit(undefined, { source: "sefaria" }),
      ),
    );
    assert.isFalse(
      sameCorpusTarget(
        {
          kind: "work-unit",
          source: "ccel",
          workId: "augustine/confessions",
          unitKey: "book-1.ch-1",
        },
        {
          kind: "work-unit",
          source: "ccel",
          workId: "augustine/city-of-god",
          unitKey: "book-1.ch-1",
        },
      ),
    );
    assert.isFalse(
      sameCorpusTarget(
        {
          kind: "work-unit",
          source: "ccel",
          workId: "augustine/confessions",
          unitKey: "book-1.ch-1",
        },
        {
          kind: "work-unit",
          source: "ccel",
          workId: "augustine/confessions",
          unitKey: "book-1.ch-2",
        },
      ),
    );
    assert.isFalse(
      sameCorpusTarget(
        { kind: "scripture", ref: "John.15.1" },
        {
          kind: "work-unit",
          source: "ccel",
          workId: "augustine/confessions",
          unitKey: "book-1.ch-1",
        },
      ),
    );
  });

  it.effect(
    "opens and deduplicates scripture and work-unit corpus items and rejects updateNote on corpus IDs",
    () =>
      Effect.gen(function* () {
        const client = yield* makeClient;
        const created = yield* client.sessions.create({
          payload: { title: "Corpus Desk" },
        });

        const scripture = yield* client.sessions.openCorpusItem({
          params: { sessionId: created.id },
          payload: {
            title: "John 15:1-8",
            target: { kind: "scripture", ref: "John.15.1-John.15.8" },
          },
        });
        assert.strictEqual(scripture.kind, "corpus");
        assert.isTrue(scripture.id.startsWith("corpus-"));
        assert.strictEqual(scripture.subtitle, "");

        const scriptureWithSubtitle = yield* client.sessions.openCorpusItem({
          params: { sessionId: created.id },
          payload: {
            title: "John 15:1-8 (Vine & Branches)",
            subtitle: "Gospel of John",
            target: { kind: "scripture", ref: "John.15.1-John.15.8" },
          },
        });
        assert.strictEqual(scriptureWithSubtitle.id, scripture.id);
        assert.strictEqual(
          scriptureWithSubtitle.title,
          "John 15:1-8 (Vine & Branches)",
        );
        assert.strictEqual(scriptureWithSubtitle.subtitle, "Gospel of John");

        // Reopening without subtitle preserves existing subtitle
        const scriptureKeptSubtitle = yield* client.sessions.openCorpusItem({
          params: { sessionId: created.id },
          payload: {
            title: "John 15:1-8 (Updated)",
            target: { kind: "scripture", ref: "John.15.1-John.15.8" },
          },
        });
        assert.strictEqual(scriptureKeptSubtitle.id, scripture.id);
        assert.strictEqual(scriptureKeptSubtitle.subtitle, "Gospel of John");

        // Different translation opens a distinct tab
        const scriptureEsv = yield* client.sessions.openCorpusItem({
          params: { sessionId: created.id },
          payload: {
            title: "John 15:1-8 (ESV)",
            target: {
              kind: "scripture",
              ref: "John.15.1-John.15.8",
              translation: "ESV",
            },
          },
        });
        assert.notStrictEqual(scriptureEsv.id, scripture.id);

        const workUnit = yield* client.sessions.openCorpusItem({
          params: { sessionId: created.id },
          payload: {
            title: "Confessions I.1",
            subtitle: "Augustine",
            target: {
              kind: "work-unit",
              source: "ccel",
              workId: "augustine/confessions",
              unitKey: "book-1.ch-1",
              highlightPassageId: "p-1",
            },
          },
        });
        assert.strictEqual(workUnit.kind, "corpus");

        // Deduplicates work-unit and updates highlightPassageId while preserving subtitle when omitted
        const workUnitHighlighted = yield* client.sessions.openCorpusItem({
          params: { sessionId: created.id },
          payload: {
            title: "Confessions I.1 (Highlighted)",
            target: {
              kind: "work-unit",
              source: "ccel",
              workId: "augustine/confessions",
              unitKey: "book-1.ch-1",
              highlightPassageId: "p-42",
            },
          },
        });
        assert.strictEqual(workUnitHighlighted.id, workUnit.id);
        assert.strictEqual(workUnitHighlighted.subtitle, "Augustine");
        assert.deepStrictEqual(workUnitHighlighted.target, {
          kind: "work-unit",
          source: "ccel",
          workId: "augustine/confessions",
          unitKey: "book-1.ch-1",
          highlightPassageId: "p-42",
        });

        // Reopening without highlightPassageId clears highlight
        const workUnitCleared = yield* client.sessions.openCorpusItem({
          params: { sessionId: created.id },
          payload: {
            title: "Confessions I.1",
            target: {
              kind: "work-unit",
              source: "ccel",
              workId: "augustine/confessions",
              unitKey: "book-1.ch-1",
            },
          },
        });
        assert.strictEqual(workUnitCleared.id, workUnit.id);
        assert.deepStrictEqual(workUnitCleared.target, {
          kind: "work-unit",
          source: "ccel",
          workId: "augustine/confessions",
          unitKey: "book-1.ch-1",
        });

        const detail = yield* client.sessions.get({
          params: { sessionId: created.id },
        });
        assert.deepStrictEqual(detail.workspaceItems, [
          scriptureKeptSubtitle,
          scriptureEsv,
          workUnitCleared,
        ]);
        assert.strictEqual(detail.activeWorkspaceItemId, workUnit.id);

        const noteUpdateOnCorpus = yield* client.sessions
          .updateNote({
            params: { sessionId: created.id, noteId: workUnit.id },
            payload: { title: "Should fail" },
          })
          .pipe(Effect.flip);
        assert.strictEqual(
          noteUpdateOnCorpus._tag,
          "WorkspaceItemNotFoundError",
        );

        const missingSessionOpen = yield* client.sessions
          .openCorpusItem({
            params: { sessionId: "ses-missing" },
            payload: {
              title: "John 1",
              target: { kind: "scripture", ref: "John.1" },
            },
          })
          .pipe(Effect.flip);
        assert.strictEqual(missingSessionOpen._tag, "SessionNotFoundError");
      }).pipe(Effect.provide(FastSessionsTestLayer)),
  );

  it.effect(
    "deletes active and non-active workspace items and returns typed 404 errors",
    () =>
      Effect.gen(function* () {
        const client = yield* makeClient;
        const created = yield* client.sessions.create({
          payload: { title: "Delete Tabs" },
        });

        const noteA = yield* client.sessions.createNote({
          params: { sessionId: created.id },
          payload: { title: "Note A" },
        });
        const corpusB = yield* client.sessions.openCorpusItem({
          params: { sessionId: created.id },
          payload: {
            title: "Psalm 23",
            target: { kind: "scripture", ref: "Ps.23" },
          },
        });
        const noteC = yield* client.sessions.createNote({
          params: { sessionId: created.id },
          payload: { title: "Note C" },
        });

        // Deleting non-active item leaves activeWorkspaceItemId unchanged
        const deletedNonActive = yield* client.sessions.deleteWorkspaceItem({
          params: { sessionId: created.id, itemId: noteA.id },
        });
        assert.deepStrictEqual(deletedNonActive, {
          deletedId: noteA.id,
          activeWorkspaceItemId: noteC.id,
        });

        // Deleting active item shifts focus to the last remaining item
        const deletedActive = yield* client.sessions.deleteWorkspaceItem({
          params: { sessionId: created.id, itemId: noteC.id },
        });
        assert.deepStrictEqual(deletedActive, {
          deletedId: noteC.id,
          activeWorkspaceItemId: corpusB.id,
        });

        // Deleting a missing item while workspaceItems is non-empty still fails with exact message
        const missingWhileNonEmpty = yield* client.sessions
          .deleteWorkspaceItem({
            params: { sessionId: created.id, itemId: "missing-item" },
          })
          .pipe(Effect.flip);
        assert.strictEqual(
          missingWhileNonEmpty._tag,
          "WorkspaceItemNotFoundError",
        );
        assert.strictEqual(
          missingWhileNonEmpty.message,
          `Workspace item "missing-item" was not found in session "${created.id}".`,
        );

        // Deleting the final remaining item clears activeWorkspaceItemId to null
        const deletedLast = yield* client.sessions.deleteWorkspaceItem({
          params: { sessionId: created.id, itemId: corpusB.id },
        });
        assert.deepStrictEqual(deletedLast, {
          deletedId: corpusB.id,
          activeWorkspaceItemId: null,
        });

        // Deleting non-active middle item while first item is active leaves activeWorkspaceItemId unchanged (not last remaining)
        const noteA2 = yield* client.sessions.createNote({
          params: { sessionId: created.id },
          payload: { title: "Note A2" },
        });
        const corpusB2 = yield* client.sessions.openCorpusItem({
          params: { sessionId: created.id },
          payload: {
            title: "John 3",
            target: { kind: "scripture", ref: "John.3" },
          },
        });
        const noteC2 = yield* client.sessions.createNote({
          params: { sessionId: created.id },
          payload: { title: "Note C2" },
        });
        yield* client.sessions.updateNote({
          params: { sessionId: created.id, noteId: noteA2.id },
          payload: { title: "Note A2 (Active)" },
        });
        const deletedMiddleNonActive =
          yield* client.sessions.deleteWorkspaceItem({
            params: { sessionId: created.id, itemId: corpusB2.id },
          });
        assert.deepStrictEqual(deletedMiddleNonActive, {
          deletedId: corpusB2.id,
          activeWorkspaceItemId: noteA2.id,
        });
        const deletedNoteA2 = yield* client.sessions.deleteWorkspaceItem({
          params: { sessionId: created.id, itemId: noteA2.id },
        });
        assert.deepStrictEqual(deletedNoteA2, {
          deletedId: noteA2.id,
          activeWorkspaceItemId: noteC2.id,
        });
        const deletedNoteC2 = yield* client.sessions.deleteWorkspaceItem({
          params: { sessionId: created.id, itemId: noteC2.id },
        });
        assert.deepStrictEqual(deletedNoteC2, {
          deletedId: noteC2.id,
          activeWorkspaceItemId: null,
        });

        const missingItem = yield* client.sessions
          .deleteWorkspaceItem({
            params: { sessionId: created.id, itemId: "missing-item" },
          })
          .pipe(Effect.flip);
        assert.strictEqual(missingItem._tag, "WorkspaceItemNotFoundError");

        const missingSession = yield* client.sessions
          .deleteWorkspaceItem({
            params: { sessionId: "ses-missing", itemId: corpusB.id },
          })
          .pipe(Effect.flip);
        assert.strictEqual(missingSession._tag, "SessionNotFoundError");
      }).pipe(Effect.provide(FastSessionsTestLayer)),
  );

  it.effect(
    "streams OpenCorpusItem and UpdateCorpusItem steps as workspace.opened/updated SSE events and records openedItemIds",
    () => {
      let seenNextCorpusItemId: string | undefined;

      const CorpusStreamingLayer = Layer.mergeAll(
        SessionsApiHandlers.pipe(
          Layer.provide(
            Layer.mergeAll(
              SessionRepository.layerMemory,
              Layer.succeed(
                AssistantEngine,
                AssistantEngine.of({
                  respond: (input) => {
                    seenNextCorpusItemId = input.nextCorpusItemId;
                    const itemId = input.nextCorpusItemId ?? "corpus-fallback";
                    return Stream.fromIterable([
                      {
                        _tag: "OpenCorpusItem" as const,
                        itemId,
                        title: "Confessions I.1",
                        subtitle: "Augustine",
                        target: {
                          kind: "work-unit" as const,
                          source: "ccel" as const,
                          workId: "augustine/confessions",
                          unitKey: "book-1.ch-1",
                          highlightPassageId: "p-1",
                        },
                      },
                      {
                        _tag: "Delta" as const,
                        delta: "Opened Confessions I.1.",
                      },
                      {
                        _tag: "UpdateCorpusItem" as const,
                        itemId: "corpus-different-id",
                        title: "Confessions I.1 (Updated)",
                        subtitle: "Augustine of Hippo",
                        target: {
                          kind: "work-unit" as const,
                          source: "ccel" as const,
                          workId: "augustine/confessions",
                          unitKey: "book-1.ch-1",
                          highlightPassageId: "p-9",
                        },
                      },
                    ]);
                  },
                }),
              ),
            ),
          ),
        ),
        HttpServer.layerServices,
      );

      return Effect.gen(function* () {
        const client = yield* makeClient;
        const created = yield* client.sessions.create({
          payload: { title: "Streamed Corpus" },
        });
        const stream = yield* client.sessions.sendMessage({
          params: { sessionId: created.id },
          payload: { content: "Open Confessions book 1 chapter 1" },
        });
        const events = yield* Stream.runCollect(stream);

        assert.isDefined(seenNextCorpusItemId);
        assert.isTrue(seenNextCorpusItemId?.startsWith("corpus-") ?? false);

        const opened = events.find(
          (
            e,
          ): e is Extract<
            SessionStreamEvent,
            { readonly event: "workspace.opened" }
          > => e.event === "workspace.opened",
        );
        const updated = events.find(
          (
            e,
          ): e is Extract<
            SessionStreamEvent,
            { readonly event: "workspace.updated" }
          > => e.event === "workspace.updated",
        );

        assert.isDefined(opened);
        assert.isDefined(updated);
        assert.strictEqual(opened?.data.item.kind, "corpus");
        assert.strictEqual(updated?.data.item.kind, "corpus");
        assert.strictEqual(opened?.data.item.id, seenNextCorpusItemId);
        assert.strictEqual(updated?.data.item.id, seenNextCorpusItemId);
        assert.strictEqual(
          updated?.data.item.title,
          "Confessions I.1 (Updated)",
        );

        const reloaded = yield* client.sessions.get({
          params: { sessionId: created.id },
        });
        assert.strictEqual(reloaded.workspaceItems.length, 1);
        assert.strictEqual(
          reloaded.activeWorkspaceItemId,
          seenNextCorpusItemId ?? null,
        );
        assert.deepStrictEqual(reloaded.messages[1]?.openedItemIds, [
          seenNextCorpusItemId,
        ]);
        const stored = reloaded.workspaceItems[0];
        assert.strictEqual(stored?.kind, "corpus");
        if (stored?.kind === "corpus") {
          assert.strictEqual(stored.subtitle, "Augustine of Hippo");
          assert.deepStrictEqual(stored.target, {
            kind: "work-unit",
            source: "ccel",
            workId: "augustine/confessions",
            unitKey: "book-1.ch-1",
            highlightPassageId: "p-9",
          });
        }
      }).pipe(Effect.provide(CorpusStreamingLayer));
    },
  );

  it("narrows findTargetNote and findTargetCorpusItem across mixed workspace items", () => {
    const corpusItem = {
      kind: "corpus" as const,
      id: "corpus-1",
      title: "Psalm 23",
      subtitle: "Scripture",
      target: { kind: "scripture" as const, ref: "Ps.23" },
      updatedAt: "2026-12-20T12:00:00.000Z",
    };
    const firstNote = {
      kind: "note" as const,
      id: "note-1",
      title: "First Note",
      contentHtml: "<p>One</p>",
      updatedAt: "2026-12-20T12:01:00.000Z",
    };
    const secondNote = {
      kind: "note" as const,
      id: "note-2",
      title: "Second Note",
      contentHtml: "<p>Two</p>",
      updatedAt: "2026-12-20T12:02:00.000Z",
    };
    const baseSession: SessionDetail = {
      id: "ses-mixed",
      title: "Mixed Session",
      lastUsedAt: "2026-12-20T12:02:00.000Z",
      messages: [],
      workspaceItems: [corpusItem, firstNote, secondNote],
      activeWorkspaceItemId: "corpus-1",
    };

    assert.deepStrictEqual(findTargetCorpusItem(baseSession), corpusItem);
    assert.deepStrictEqual(findTargetNote(baseSession), firstNote);

    const noteFocused: SessionDetail = {
      ...baseSession,
      activeWorkspaceItemId: "note-2",
    };
    assert.isUndefined(findTargetCorpusItem(noteFocused));
    assert.deepStrictEqual(findTargetNote(noteFocused), secondNote);

    const noneFocused: SessionDetail = {
      ...baseSession,
      activeWorkspaceItemId: null,
    };
    assert.isUndefined(findTargetCorpusItem(noneFocused));
    assert.deepStrictEqual(findTargetNote(noneFocused), firstNote);

    const corpusOnly: SessionDetail = {
      ...baseSession,
      workspaceItems: [corpusItem],
      activeWorkspaceItemId: "corpus-1",
    };
    assert.deepStrictEqual(findTargetCorpusItem(corpusOnly), corpusItem);
    assert.isUndefined(findTargetNote(corpusOnly));

    const emptyActiveId: SessionDetail = {
      ...baseSession,
      workspaceItems: [{ ...corpusItem, id: "" }],
      activeWorkspaceItemId: "",
    };
    assert.isUndefined(findTargetCorpusItem(emptyActiveId));
  });

  it.effect(
    "matches upsertAssistantCorpusItem by id vs target, reports created flag, and records repository span names",
    () =>
      Effect.gen(function* () {
        const spanNames: Array<string> = [];
        const tracer = Tracer.make({
          span(options) {
            spanNames.push(options.name);
            return new Tracer.NativeSpan(options);
          },
        });

        yield* Effect.gen(function* () {
          const repo = yield* SessionRepository;
          const created = yield* repo.create({ title: "Repo Direct" });

          const first = yield* repo.upsertAssistantCorpusItem(created.id, {
            id: "corpus-a",
            title: "Psalm 23",
            subtitle: "KJV",
            target: { kind: "scripture", ref: "Ps.23", translation: "KJV" },
          });
          assert.strictEqual(first.created, true);
          assert.strictEqual(first.item.id, "corpus-a");

          // Different id AND different target creates a distinct item
          const second = yield* repo.upsertAssistantCorpusItem(created.id, {
            id: "corpus-b",
            title: "John 3",
            subtitle: "WEB",
            target: { kind: "scripture", ref: "John.3", translation: "WEB" },
          });
          assert.strictEqual(second.created, true);
          assert.strictEqual(second.item.id, "corpus-b");

          // Matching id with different target updates in place
          const updatedById = yield* repo.upsertAssistantCorpusItem(
            created.id,
            {
              id: "corpus-a",
              title: "Psalm 24",
              subtitle: "KJV Updated",
              target: { kind: "scripture", ref: "Ps.24", translation: "KJV" },
            },
          );
          assert.strictEqual(updatedById.created, false);
          assert.strictEqual(updatedById.item.id, "corpus-a");
          assert.strictEqual(updatedById.item.title, "Psalm 24");

          // Different id with matching target updates the matched item
          const updatedByTarget = yield* repo.upsertAssistantCorpusItem(
            created.id,
            {
              id: "corpus-c",
              title: "John 3 (Revised)",
              subtitle: "WEB Revised",
              target: { kind: "scripture", ref: "John.3", translation: "WEB" },
            },
          );
          assert.strictEqual(updatedByTarget.created, false);
          assert.strictEqual(updatedByTarget.item.id, "corpus-b");
          assert.strictEqual(updatedByTarget.item.title, "John 3 (Revised)");

          const openedViaApi = yield* repo.openCorpusItem(created.id, {
            title: "Romans 8",
            target: { kind: "scripture", ref: "Rom.8" },
          });
          assert.strictEqual(openedViaApi.subtitle, "");

          const deleted = yield* repo.deleteWorkspaceItem(
            created.id,
            openedViaApi.id,
          );
          assert.strictEqual(deleted.deletedId, openedViaApi.id);
        }).pipe(
          Effect.provide(SessionRepository.layerMemory),
          Effect.provideService(Tracer.Tracer, tracer),
        );

        assert.include(spanNames, "SessionRepository.openCorpusItem");
        assert.include(
          spanNames,
          "SessionRepository.upsertAssistantCorpusItem",
        );
        assert.include(spanNames, "SessionRepository.deleteWorkspaceItem");
      }),
  );

  it.effect(
    "maps persistence failures during workspace SSE steps to AssistantStreamError with the exact message",
    () => {
      const FailingPersistRepoLayer = Layer.effect(
        SessionRepository,
        Effect.gen(function* () {
          const base = yield* SessionRepository;
          return SessionRepository.of({
            ...base,
            upsertAssistantCorpusItem: (sessionId) =>
              Effect.fail(
                new SessionNotFoundError({
                  sessionId,
                  message: "Session vanished during corpus persist",
                }),
              ),
          });
        }),
      ).pipe(Layer.provide(SessionRepository.layerMemory));

      const LayerWithFailingPersist = Layer.mergeAll(
        SessionsApiHandlers.pipe(
          Layer.provide(
            Layer.mergeAll(
              FailingPersistRepoLayer,
              Layer.succeed(
                AssistantEngine,
                AssistantEngine.of({
                  respond: () =>
                    Stream.make({
                      _tag: "OpenCorpusItem" as const,
                      itemId: "corpus-fail",
                      title: "Psalm 23",
                      subtitle: "KJV",
                      target: { kind: "scripture" as const, ref: "Ps.23" },
                    }),
                }),
              ),
            ),
          ),
        ),
        HttpServer.layerServices,
      );

      return expectStreamError(
        "Trigger persistence failure",
        "Session vanished during corpus persist",
      ).pipe(Effect.provide(LayerWithFailingPersist));
    },
  );
});
