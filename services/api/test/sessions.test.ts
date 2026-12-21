import { assert, describe, it } from "@effect/vitest";
import {
  Api,
  AssistantStreamError,
  type SessionStreamEvent,
} from "@tuke/api-contract";
import { Effect, Layer, Stream } from "effect";
import { HttpServer } from "effect/http";
import { HttpApiTest } from "effect/http-api";
import {
  AssistantEngine,
  chunkTextToDeltas,
  extractTopicLabel,
} from "../src/sessions/assistant.ts";
import { SessionsApiHandlers } from "../src/sessions/handlers.ts";
import {
  deriveTitleFromPrompt,
  SessionRepository,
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
        assert.include(
          reloaded.workspaceItems[0]?.contentHtml ?? "",
          "Practice &amp; Prayer",
        );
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
        const generatedHtml = detail.workspaceItems[0]?.contentHtml ?? "";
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
          (n) => n.id === untitled.id,
        );
        assert.include(
          updatedUntitled?.contentHtml ?? "",
          "Added Reflection: Expand this hospitality check-in",
        );
        const untouchedMatt = afterActiveUpdate.workspaceItems.find(
          (n) => n.id === "note-matt-5",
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

      return Effect.gen(function* () {
        const client = yield* makeClient;
        const stream = yield* client.sessions.sendMessage({
          params: { sessionId: "ses-john-15" },
          payload: { content: "Trigger simulated stream error" },
        });
        const streamErr = yield* Stream.runCollect(stream).pipe(Effect.flip);
        assert.strictEqual(streamErr._tag, "AssistantStreamError");
        if (streamErr._tag === "AssistantStreamError") {
          assert.strictEqual(
            streamErr.message,
            "Simulated upstream model interruption",
          );
        }
      }).pipe(Effect.provide(FailingAssistantLayer));
    },
  );
});
