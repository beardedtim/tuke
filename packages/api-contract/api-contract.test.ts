import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Sse } from "effect/encoding";
import type {
  SessionMessage,
  SessionStreamEvent,
  SessionSummary,
  WorkspaceCorpusItem,
  WorkspaceNoteItem,
} from "./index";

const loadContract = Effect.promise(() => import("./index"));

describe("@tuke/api-contract", () => {
  it("declares the tuke-api identifier, system endpoints, /api/sessions endpoints, and /api/journals endpoints with schemas", async () => {
    const {
      Api,
      AssistantStreamError,
      BibleBookListResponse,
      BibleBookSummary,
      BibleChapterListResponse,
      BibleChapterSummary,
      CreateJournalPayload,
      DeleteJournalResponse,
      CorpusAlsoInEntry,
      CorpusAuthorSummary,
      CorpusAuthorsResponse,
      CorpusExtractedScripRef,
      CorpusFilterValue,
      CorpusItemNotFoundError,
      CorpusNotIndexedError,
      CorpusNotesFilter,
      CorpusOverviewResponse,
      CorpusPassageDetail,
      CorpusReadingBlock,
      CorpusRetrievalMode,
      CorpusSearchHit,
      CorpusSearchMode,
      CorpusSearchPayload,
      CorpusSearchResponse,
      CorpusSearchScope,
      CorpusSourceFilterSpec,
      CorpusSourceKey,
      CorpusSourceOverview,
      CorpusWorkGroupKind,
      CorpusWorkGroupListResponse,
      CorpusWorkGroupSummary,
      CorpusWorkListResponse,
      CorpusWorkOutlineNode,
      CorpusWorkOutlineResponse,
      CorpusWorkSourceKey,
      CorpusWorkSummary,
      CorpusWorkUnitResponse,
      CitingClassicEntry,
      DeleteWorkspaceItemResponse,
      EmptyMessageError,
      HealthResponse,
      InvalidCorpusQueryError,
      InvalidScriptureRefError,
      JournalDetail,
      JournalListResponse,
      JournalNotFoundError,
      JournalSummary,
      OpenCorpusWorkspacePayload,
      ScriptureCrossRefEntry,
      ScriptureReadingResponse,
      ScriptureVerseEntry,
      SendMessagePayload,
      SessionDetail,
      SessionListResponse,
      SessionMessage: SessionMessageSchema,
      SessionMessageRole,
      SessionNotFoundError,
      UpdateJournalPayload,
      WorkspaceCorpusItem: WorkspaceCorpusItemSchema,
      WorkspaceCorpusTarget,
      WorkspaceItem,
      WorkspaceItemNotFoundError,
      WorkspaceNoteItem: WorkspaceNoteItemSchema,
      WorkspaceScriptureTarget,
      WorkspaceWorkUnitTarget,
    } = await import("./index");

    assert.deepStrictEqual(
      Schema.decodeUnknownSync(HealthResponse)({ status: "ok" }),
      { status: "ok" },
    );
    for (const requiredSchema of [
      WorkspaceNoteItemSchema,
      SessionMessageSchema,
      SessionDetail,
      SessionListResponse,
      SendMessagePayload,
      JournalSummary,
      JournalDetail,
      JournalListResponse,
      DeleteJournalResponse,
      SessionNotFoundError,
      WorkspaceItemNotFoundError,
      EmptyMessageError,
      AssistantStreamError,
      JournalNotFoundError,
    ]) {
      assert.throws(() => Schema.decodeUnknownSync(requiredSchema)({}));
    }
    for (const [optSchema, bad] of [
      [CreateJournalPayload, { title: false }],
      [CreateJournalPayload, { subtitle: 0 }],
      [UpdateJournalPayload, { contentHtml: true }],
    ] as const) {
      assert.throws(() => Schema.decodeUnknownSync(optSchema)(bad));
    }
    assert.strictEqual(
      Schema.decodeUnknownSync(SessionMessageRole)("user"),
      "user",
    );
    assert.strictEqual(
      JournalNotFoundError.ast.annotations?.httpApiStatus,
      404,
    );
    const jErr = new JournalNotFoundError({
      journalId: "jrn-404",
      message: "Missing journal",
    });
    assert.strictEqual(jErr._tag, "JournalNotFoundError");
    assert.strictEqual(jErr.journalId, "jrn-404");
    assert.strictEqual(jErr.message, "Missing journal");

    for (const [litSchema, values] of [
      [CorpusSourceKey, ["ccel", "bible", "sefaria", "pseudepigrapha"]],
      [CorpusWorkSourceKey, ["ccel", "sefaria", "pseudepigrapha"]],
      [CorpusWorkGroupKind, ["author", "collection"]],
      [CorpusSearchMode, ["any", "all", "phrase"]],
      [CorpusNotesFilter, ["include", "exclude", "only"]],
      [CorpusRetrievalMode, ["bm25", "vector", "hybrid"]],
    ] as const) {
      for (const v of values) {
        assert.strictEqual(Schema.decodeUnknownSync(litSchema)(v), v);
      }
      assert.throws(() => Schema.decodeUnknownSync(litSchema)("bad"));
    }

    const syncScriptureTarget = {
      kind: "scripture" as const,
      ref: "Ps.23",
      translation: "KJV",
    };
    const syncWorkUnitTarget = {
      kind: "work-unit" as const,
      source: "ccel" as const,
      workId: "augustine/confessions",
      unitKey: "i.1",
      highlightPassageId: "p-1",
    };
    assert.deepStrictEqual(
      Schema.decodeUnknownSync(WorkspaceScriptureTarget)(syncScriptureTarget),
      syncScriptureTarget,
    );
    assert.deepStrictEqual(
      Schema.decodeUnknownSync(WorkspaceWorkUnitTarget)(syncWorkUnitTarget),
      syncWorkUnitTarget,
    );
    assert.deepStrictEqual(
      Schema.decodeUnknownSync(WorkspaceCorpusTarget)(syncScriptureTarget),
      syncScriptureTarget,
    );
    assert.deepStrictEqual(
      Schema.decodeUnknownSync(WorkspaceCorpusTarget)(syncWorkUnitTarget),
      syncWorkUnitTarget,
    );
    assert.deepStrictEqual(
      Schema.decodeUnknownSync(WorkspaceItem)({
        kind: "corpus",
        id: "corpus-1",
        title: "Psalm 23",
        subtitle: "KJV",
        target: syncScriptureTarget,
        updatedAt: "2026-12-22T00:00:00.000Z",
      }),
      {
        kind: "corpus",
        id: "corpus-1",
        title: "Psalm 23",
        subtitle: "KJV",
        target: syncScriptureTarget,
        updatedAt: "2026-12-22T00:00:00.000Z",
      },
    );
    for (const block of [
      { kind: "heading" as const, level: 1, text: "H" },
      { kind: "paragraph" as const, text: "P" },
      { kind: "poetry" as const, lines: ["L"] },
      { kind: "blockquote" as const, text: "B" },
      { kind: "list" as const, items: ["I"] },
      { kind: "table" as const, rows: [["C"]] },
    ]) {
      assert.deepStrictEqual(
        Schema.decodeUnknownSync(CorpusReadingBlock)(block),
        block,
      );
    }
    for (const badTarget of [
      { kind: "scripture", ref: 42 },
      { kind: "work-unit", source: "ccel", workId: 42, unitKey: "i.1" },
    ]) {
      assert.throws(() =>
        Schema.decodeUnknownSync(WorkspaceScriptureTarget)(badTarget),
      );
      assert.throws(() =>
        Schema.decodeUnknownSync(WorkspaceWorkUnitTarget)(badTarget),
      );
    }
    for (const badBlock of [
      { kind: "heading", level: "bad", text: "H" },
      { kind: "paragraph", text: 42 },
      { kind: "poetry", lines: "bad" },
      { kind: "blockquote", text: 42 },
      { kind: "list", items: "bad" },
      { kind: "table", rows: "bad" },
    ]) {
      assert.throws(() =>
        Schema.decodeUnknownSync(CorpusReadingBlock)(badBlock),
      );
    }
    assert.deepStrictEqual(
      Schema.decodeUnknownSync(CorpusSourceFilterSpec)({
        key: "era",
        name: "Era",
        options: "fixed",
        values: [],
      }),
      { key: "era", name: "Era", options: "fixed", values: [] },
    );
    assert.deepStrictEqual(
      Schema.decodeUnknownSync(CorpusSourceFilterSpec)({
        key: "author",
        name: "Author",
        options: "per-search",
        values: [],
      }),
      { key: "author", name: "Author", options: "per-search", values: [] },
    );
    assert.throws(() =>
      Schema.decodeUnknownSync(CorpusSourceFilterSpec)({
        key: "era",
        name: "Era",
        options: "other",
        values: [],
      }),
    );

    for (const reqSchema of [
      WorkspaceCorpusItemSchema,
      OpenCorpusWorkspacePayload,
      DeleteWorkspaceItemResponse,
      CorpusExtractedScripRef,
      CorpusFilterValue,
      CorpusSourceOverview,
      CorpusOverviewResponse,
      CorpusAuthorSummary,
      CorpusAuthorsResponse,
      CorpusSearchScope,
      CorpusSearchPayload,
      CorpusAlsoInEntry,
      CorpusSearchHit,
      CorpusSearchResponse,
      CorpusPassageDetail,
      ScriptureVerseEntry,
      ScriptureCrossRefEntry,
      CitingClassicEntry,
      ScriptureReadingResponse,
      CorpusWorkSummary,
      CorpusWorkListResponse,
      BibleBookSummary,
      BibleBookListResponse,
      BibleChapterSummary,
      BibleChapterListResponse,
      CorpusWorkGroupSummary,
      CorpusWorkGroupListResponse,
      CorpusWorkOutlineNode,
      CorpusWorkOutlineResponse,
      CorpusWorkUnitResponse,
      InvalidCorpusQueryError,
      InvalidScriptureRefError,
      CorpusItemNotFoundError,
      CorpusNotIndexedError,
    ]) {
      assert.throws(() => Schema.decodeUnknownSync(reqSchema)({}));
    }

    assert.strictEqual(
      InvalidCorpusQueryError.ast.annotations?.httpApiStatus,
      400,
    );
    assert.strictEqual(
      InvalidScriptureRefError.ast.annotations?.httpApiStatus,
      400,
    );
    assert.strictEqual(
      CorpusItemNotFoundError.ast.annotations?.httpApiStatus,
      404,
    );
    assert.strictEqual(
      CorpusNotIndexedError.ast.annotations?.httpApiStatus,
      503,
    );
    for (const code of [
      "empty_query",
      "unknown_source",
      "unknown_filter",
      "invalid_value",
      "invalid_cursor",
    ] as const) {
      const e = new InvalidCorpusQueryError({ code, message: "bad" });
      assert.strictEqual(e._tag, "InvalidCorpusQueryError");
      assert.strictEqual(e.code, code);
      assert.strictEqual(
        Schema.decodeUnknownSync(InvalidCorpusQueryError)({
          _tag: "InvalidCorpusQueryError",
          code,
          message: "bad",
        }).code,
        code,
      );
    }
    assert.throws(() =>
      Schema.decodeUnknownSync(InvalidCorpusQueryError)({
        _tag: "InvalidCorpusQueryError",
        code: "bad_code",
        message: "bad",
      }),
    );
    const refE = new InvalidScriptureRefError({
      input: "bad",
      message: "bad ref",
    });
    assert.strictEqual(refE._tag, "InvalidScriptureRefError");
    assert.strictEqual(refE.input, "bad");
    const itemE = new CorpusItemNotFoundError({
      kind: "passage",
      identifier: "id-1",
      message: "missing",
    });
    assert.strictEqual(itemE._tag, "CorpusItemNotFoundError");
    assert.strictEqual(itemE.identifier, "id-1");
    const notIdxE = new CorpusNotIndexedError({ message: "empty" });
    assert.strictEqual(notIdxE._tag, "CorpusNotIndexedError");
    assert.strictEqual(notIdxE.message, "empty");

    // Verify query parameter schemas on CorpusApi endpoints reject malformed ints
    const authorsQuery = Api.groups.corpus.endpoints.authors.query;
    const readScriptureQuery = Api.groups.corpus.endpoints.readScripture.query;
    const listBibleBooksQuery =
      Api.groups.corpus.endpoints.listBibleBooks.query;
    const listBibleChaptersQuery =
      Api.groups.corpus.endpoints.listBibleChapters.query;
    const listWorkGroupsQuery =
      Api.groups.corpus.endpoints.listWorkGroups.query;
    const listWorksQuery = Api.groups.corpus.endpoints.listWorks.query;
    assert.isDefined(authorsQuery);
    assert.isDefined(readScriptureQuery);
    assert.isDefined(listBibleBooksQuery);
    assert.isDefined(listBibleChaptersQuery);
    assert.isDefined(listWorkGroupsQuery);
    assert.isDefined(listWorksQuery);
    assert.throws(() =>
      Schema.decodeUnknownSync(authorsQuery as Schema.Decoder<unknown>)({
        limit: "not-an-int",
      }),
    );
    assert.throws(() =>
      Schema.decodeUnknownSync(readScriptureQuery as Schema.Decoder<unknown>)(
        {},
      ),
    );
    assert.throws(() =>
      Schema.decodeUnknownSync(listBibleBooksQuery as Schema.Decoder<unknown>)({
        limit: "not-an-int",
      }),
    );
    assert.throws(() =>
      Schema.decodeUnknownSync(
        listBibleChaptersQuery as Schema.Decoder<unknown>,
      )({
        limit: "not-an-int",
      }),
    );
    assert.throws(() =>
      Schema.decodeUnknownSync(listWorkGroupsQuery as Schema.Decoder<unknown>)({
        source: "bible",
      }),
    );
    assert.throws(() =>
      Schema.decodeUnknownSync(listWorksQuery as Schema.Decoder<unknown>)({
        limit: "not-an-int",
      }),
    );
    assert.deepStrictEqual(
      Schema.decodeUnknownSync(listBibleBooksQuery as Schema.Decoder<unknown>)({
        cursor: "c1",
        limit: "50",
      }),
      { cursor: "c1", limit: 50 },
    );
    assert.deepStrictEqual(
      Schema.decodeUnknownSync(
        listBibleChaptersQuery as Schema.Decoder<unknown>,
      )({
        cursor: "c2",
        limit: "200",
      }),
      { cursor: "c2", limit: 200 },
    );
    assert.deepStrictEqual(
      Schema.decodeUnknownSync(listWorkGroupsQuery as Schema.Decoder<unknown>)({
        source: "ccel",
        cursor: "c3",
        limit: "30",
      }),
      { source: "ccel", cursor: "c3", limit: 30 },
    );
    assert.deepStrictEqual(
      Schema.decodeUnknownSync(authorsQuery as Schema.Decoder<unknown>)({
        name: "aug",
        source: "ccel",
        era: "patristic",
        tradition: "western-catholic",
        limit: "5",
      }),
      {
        name: "aug",
        source: "ccel",
        era: "patristic",
        tradition: "western-catholic",
        limit: 5,
      },
    );
    assert.deepStrictEqual(
      Schema.decodeUnknownSync(readScriptureQuery as Schema.Decoder<unknown>)({
        ref: "Ps.23",
        translations: "KJV,WEB",
      }),
      { ref: "Ps.23", translations: "KJV,WEB" },
    );
    assert.deepStrictEqual(
      Schema.decodeUnknownSync(listWorksQuery as Schema.Decoder<unknown>)({
        source: "ccel",
        author: "augustine",
        era: "patristic",
        tradition: "western-catholic",
        collection: "",
        group: "author:Augustine of Hippo",
        q: "confessions",
        cursor: "abc",
        limit: "10",
      }),
      {
        source: "ccel",
        author: "augustine",
        era: "patristic",
        tradition: "western-catholic",
        collection: "",
        group: "author:Augustine of Hippo",
        q: "confessions",
        cursor: "abc",
        limit: 10,
      },
    );

    assert.strictEqual(Api.identifier, "tuke-api");
    const systemGroup = Api.groups.system;
    assert.isDefined(systemGroup);
    assert.strictEqual(
      systemGroup.endpoints.healthy.path,
      "/.well-known/healthy",
    );
    assert.strictEqual(systemGroup.endpoints.ready.path, "/.well-known/ready");

    const sessionsGroup = Api.groups.sessions;
    assert.isDefined(sessionsGroup);
    assert.strictEqual(sessionsGroup.endpoints.list.path, "/api/sessions");
    assert.isTrue(sessionsGroup.endpoints.list.success.size > 0);
    assert.strictEqual(sessionsGroup.endpoints.create.path, "/api/sessions");
    assert.isTrue(sessionsGroup.endpoints.create.success.size > 0);
    assert.strictEqual(
      sessionsGroup.endpoints.get.path,
      "/api/sessions/:sessionId",
    );
    assert.isTrue(sessionsGroup.endpoints.get.error.size > 0);
    assert.strictEqual(
      sessionsGroup.endpoints.sendMessage.path,
      "/api/sessions/:sessionId/messages",
    );
    assert.strictEqual(sessionsGroup.endpoints.sendMessage.error.size, 2);
    assert.strictEqual(
      sessionsGroup.endpoints.createNote.path,
      "/api/sessions/:sessionId/notes",
    );
    assert.strictEqual(sessionsGroup.endpoints.createNote.error.size, 1);
    assert.strictEqual(
      sessionsGroup.endpoints.updateNote.path,
      "/api/sessions/:sessionId/notes/:noteId",
    );
    assert.strictEqual(sessionsGroup.endpoints.updateNote.error.size, 2);
    assert.strictEqual(
      sessionsGroup.endpoints.openCorpusItem.path,
      "/api/sessions/:sessionId/corpus-items",
    );
    assert.strictEqual(sessionsGroup.endpoints.openCorpusItem.error.size, 1);
    assert.strictEqual(
      sessionsGroup.endpoints.deleteWorkspaceItem.path,
      "/api/sessions/:sessionId/workspace-items/:itemId",
    );
    assert.strictEqual(
      sessionsGroup.endpoints.deleteWorkspaceItem.error.size,
      2,
    );

    const corpusGroup = Api.groups.corpus;
    assert.isDefined(corpusGroup);
    assert.strictEqual(
      corpusGroup.endpoints.sources.path,
      "/api/corpus/sources",
    );
    assert.strictEqual(corpusGroup.endpoints.sources.error.size, 1);
    assert.strictEqual(
      corpusGroup.endpoints.authors.path,
      "/api/corpus/authors",
    );
    assert.strictEqual(corpusGroup.endpoints.authors.error.size, 1);
    assert.strictEqual(corpusGroup.endpoints.search.path, "/api/corpus/search");
    assert.strictEqual(corpusGroup.endpoints.search.error.size, 3);
    assert.strictEqual(
      corpusGroup.endpoints.getPassage.path,
      "/api/corpus/passages/:passageId",
    );
    assert.strictEqual(corpusGroup.endpoints.getPassage.error.size, 3);
    assert.strictEqual(
      corpusGroup.endpoints.readScripture.path,
      "/api/corpus/scripture",
    );
    assert.strictEqual(corpusGroup.endpoints.readScripture.error.size, 3);
    assert.strictEqual(
      corpusGroup.endpoints.listBibleBooks.path,
      "/api/corpus/bible/books",
    );
    assert.strictEqual(corpusGroup.endpoints.listBibleBooks.error.size, 2);
    assert.strictEqual(
      corpusGroup.endpoints.listBibleChapters.path,
      "/api/corpus/bible/books/:book/chapters",
    );
    assert.strictEqual(corpusGroup.endpoints.listBibleChapters.error.size, 3);
    assert.strictEqual(
      corpusGroup.endpoints.listWorkGroups.path,
      "/api/corpus/work-groups",
    );
    assert.strictEqual(corpusGroup.endpoints.listWorkGroups.error.size, 2);
    assert.strictEqual(
      corpusGroup.endpoints.listWorks.path,
      "/api/corpus/works",
    );
    assert.strictEqual(corpusGroup.endpoints.listWorks.error.size, 2);
    assert.strictEqual(
      corpusGroup.endpoints.getWorkOutline.path,
      "/api/corpus/works/:source/:workId",
    );
    assert.strictEqual(corpusGroup.endpoints.getWorkOutline.error.size, 2);
    assert.strictEqual(
      corpusGroup.endpoints.readWorkUnit.path,
      "/api/corpus/works/:source/:workId/units/:unitKey",
    );
    assert.strictEqual(corpusGroup.endpoints.readWorkUnit.error.size, 2);

    const journalsGroup = Api.groups.journals;
    assert.isDefined(journalsGroup);
    assert.strictEqual(journalsGroup.endpoints.list.path, "/api/journals");
    assert.isTrue(journalsGroup.endpoints.list.success.size > 0);
    assert.strictEqual(journalsGroup.endpoints.create.path, "/api/journals");
    assert.isTrue(journalsGroup.endpoints.create.success.size > 0);
    assert.strictEqual(
      journalsGroup.endpoints.get.path,
      "/api/journals/:journalId",
    );
    assert.strictEqual(journalsGroup.endpoints.get.error.size, 1);
    assert.strictEqual(
      journalsGroup.endpoints.update.path,
      "/api/journals/:journalId",
    );
    assert.strictEqual(journalsGroup.endpoints.update.error.size, 1);
    assert.strictEqual(
      journalsGroup.endpoints.remove.path,
      "/api/journals/:journalId",
    );
    assert.strictEqual(journalsGroup.endpoints.remove.error.size, 1);
  });

  it.effect("round-trips HealthResponse through encode and decode", () =>
    Effect.gen(function* () {
      const { HealthResponse } = yield* loadContract;
      const value = { status: "ok" as const };
      const encoded = yield* Schema.encodeEffect(HealthResponse)(value);
      const decoded =
        yield* Schema.decodeUnknownEffect(HealthResponse)(encoded);
      assert.deepStrictEqual(decoded, value);
    }),
  );

  it.effect(
    "validates required fields and rejects malformed payloads across all session, note & journal schemas",
    () =>
      Effect.gen(function* () {
        const {
          CreateJournalPayload,
          CreateNotePayload,
          CreateSessionPayload,
          DeleteJournalResponse,
          JournalDetail,
          JournalListResponse,
          JournalSummary,
          SendMessagePayload,
          SessionDetail,
          SessionListResponse,
          SessionMessage: SessionMessageSchema,
          SessionMessageRole,
          SessionSummary: SessionSummarySchema,
          UpdateJournalPayload,
          UpdateNotePayload,
          WorkspaceNoteItem: WorkspaceNoteItemSchema,
        } = yield* loadContract;

        assert.strictEqual(
          yield* Schema.decodeUnknownEffect(SessionMessageRole)("user"),
          "user",
        );
        assert.strictEqual(
          yield* Schema.decodeUnknownEffect(SessionMessageRole)("assistant"),
          "assistant",
        );
        const badRole = yield* Schema.decodeUnknownEffect(SessionMessageRole)(
          "system",
        ).pipe(Effect.flip);
        assert.strictEqual(badRole._tag, "SchemaError");

        for (const schema of [
          WorkspaceNoteItemSchema,
          SessionMessageSchema,
          SessionSummarySchema,
          SessionDetail,
          SessionListResponse,
          SendMessagePayload,
          JournalSummary,
          JournalDetail,
          JournalListResponse,
          DeleteJournalResponse,
        ]) {
          const err = yield* Schema.decodeUnknownEffect(schema)({}).pipe(
            Effect.flip,
          );
          assert.strictEqual(err._tag, "SchemaError");
        }

        const validSummary = yield* Schema.decodeUnknownEffect(JournalSummary)({
          id: "jrn-1",
          title: "Daily Examen",
          subtitle: "Winter prayer rhythm",
          preview: "Where did I notice grace today?",
          createdAt: "2026-12-20T08:00:00.000Z",
          updatedAt: "2026-12-20T09:00:00.000Z",
        });
        assert.strictEqual(validSummary.subtitle, "Winter prayer rhythm");

        const nullSubDetail = yield* Schema.decodeUnknownEffect(JournalDetail)({
          id: "jrn-2",
          title: "Kingdom Practices",
          subtitle: null,
          contentHtml: "<p>Hidden faithfulness.</p>",
          createdAt: "2026-12-19T08:00:00.000Z",
          updatedAt: "2026-12-19T09:00:00.000Z",
        });
        assert.isNull(nullSubDetail.subtitle);

        const validCreate = yield* Schema.decodeUnknownEffect(
          CreateJournalPayload,
        )({
          title: "Morning Examen",
          subtitle: null,
          contentHtml: "<p>Peace</p>",
        });
        assert.isNull(validCreate.subtitle);

        for (const [schema, badInput] of [
          [CreateSessionPayload, { title: 42 }],
          [CreateNotePayload, { title: 42 }],
          [UpdateNotePayload, { contentHtml: 42 }],
          [CreateJournalPayload, { title: 42 }],
          [CreateJournalPayload, { subtitle: 42 }],
          [UpdateJournalPayload, { subtitle: 99 }],
          [UpdateJournalPayload, { contentHtml: 42 }],
          [
            JournalSummary,
            {
              id: "jrn-1",
              title: "Daily Examen",
              subtitle: 42,
              preview: "Text",
              createdAt: "2026-12-20T08:00:00.000Z",
              updatedAt: "2026-12-20T09:00:00.000Z",
            },
          ],
        ] as const) {
          const err = yield* Schema.decodeUnknownEffect(schema)(badInput).pipe(
            Effect.flip,
          );
          assert.strictEqual(err._tag, "SchemaError");
        }
      }),
  );

  it.effect(
    "encodes and decodes all 7 named SessionStreamEvent variants and rejects missing event fields",
    () =>
      Effect.gen(function* () {
        const { SessionStreamEvent: SessionStreamEventSchema } =
          yield* loadContract;

        const note: WorkspaceNoteItem = {
          kind: "note",
          id: "note-1",
          title: "John 15 Reflection",
          contentHtml: "<h2>Abiding</h2><p>Remain in me.</p>",
          updatedAt: "2026-12-20T12:00:00.000Z",
        };
        const msg: SessionMessage = {
          id: "msg-1",
          role: "assistant",
          content: "Remain in the vine.",
          createdAt: "2026-12-20T12:00:00.000Z",
          openedItemIds: ["note-1"],
        };
        const summary: SessionSummary = {
          id: "ses-1",
          title: "John 15",
          preview: "Remain in the vine.",
          lastUsedAt: "2026-12-20T12:00:00.000Z",
          workspaceItemCount: 1,
        };

        const allEvents: ReadonlyArray<SessionStreamEvent> = [
          {
            event: "turn.started",
            data: {
              userMessage: { ...msg, role: "user" },
              assistantMessageId: "msg-1",
              createdAt: "2026-12-20T12:00:00.000Z",
            },
          },
          { event: "turn.status", data: { label: "Drafting..." } },
          {
            event: "message.delta",
            data: { messageId: "msg-1", delta: "Hello" },
          },
          {
            event: "workspace.opened",
            data: { messageId: "msg-1", item: note },
          },
          {
            event: "workspace.updated",
            data: { messageId: "msg-1", item: note },
          },
          { event: "session.updated", data: { session: summary } },
          { event: "turn.completed", data: { message: msg } },
        ];

        for (const ev of allEvents) {
          const encoded = yield* Schema.encodeEffect(SessionStreamEventSchema)(
            ev,
          );
          assert.strictEqual(encoded.event, ev.event);
          const sseFrame = Sse.encoder.write({
            _tag: "Event",
            id: encoded.id,
            event: encoded.event,
            data: encoded.data,
          });
          assert.include(sseFrame, `event: ${ev.event}\n`);
          const decoded = yield* Schema.decodeUnknownEffect(
            SessionStreamEventSchema,
          )(encoded);
          assert.deepStrictEqual(decoded, ev);

          const badPayload = yield* Schema.decodeUnknownEffect(
            SessionStreamEventSchema,
          )({
            event: ev.event,
            data: "{}",
          }).pipe(Effect.flip);
          assert.strictEqual(badPayload._tag, "SchemaError");
        }
      }),
  );

  it.effect(
    "rejects invalid HealthResponse and unknown SSE event names in the error channel",
    () =>
      Effect.gen(function* () {
        const { HealthResponse, SessionStreamEvent: SessionStreamEventSchema } =
          yield* loadContract;

        const healthErr = yield* Schema.decodeUnknownEffect(HealthResponse)({
          status: "degraded",
        }).pipe(Effect.flip);
        assert.strictEqual(healthErr._tag, "SchemaError");

        const sseErr = yield* Schema.decodeUnknownEffect(
          SessionStreamEventSchema,
        )({
          event: "unknown.event",
          data: "{}",
        }).pipe(Effect.flip);
        assert.strictEqual(sseErr._tag, "SchemaError");
      }),
  );

  it.effect(
    "constructs typed tagged errors with expected tags, fields, and HTTP statuses",
    () =>
      Effect.gen(function* () {
        const {
          AssistantStreamError,
          EmptyMessageError,
          JournalNotFoundError,
          SessionNotFoundError,
          WorkspaceItemNotFoundError,
        } = yield* loadContract;

        assert.strictEqual(
          SessionNotFoundError.ast.annotations?.httpApiStatus,
          404,
        );
        assert.strictEqual(
          WorkspaceItemNotFoundError.ast.annotations?.httpApiStatus,
          404,
        );
        assert.strictEqual(
          EmptyMessageError.ast.annotations?.httpApiStatus,
          400,
        );
        assert.strictEqual(
          JournalNotFoundError.ast.annotations?.httpApiStatus,
          404,
        );

        for (const errSchema of [
          SessionNotFoundError,
          WorkspaceItemNotFoundError,
          EmptyMessageError,
          AssistantStreamError,
          JournalNotFoundError,
        ]) {
          const invalidErr = yield* Schema.decodeUnknownEffect(errSchema)(
            {},
          ).pipe(Effect.flip);
          assert.strictEqual(invalidErr._tag, "SchemaError");
        }

        const notFound = yield* new SessionNotFoundError({
          sessionId: "ses-404",
          message: "Missing session",
        }).pipe(Effect.flip);
        assert.strictEqual(notFound._tag, "SessionNotFoundError");
        assert.strictEqual(notFound.sessionId, "ses-404");

        const noteNotFound = yield* new WorkspaceItemNotFoundError({
          sessionId: "ses-1",
          itemId: "note-404",
          message: "Missing note",
        }).pipe(Effect.flip);
        assert.strictEqual(noteNotFound._tag, "WorkspaceItemNotFoundError");
        assert.strictEqual(noteNotFound.itemId, "note-404");

        const emptyMsg = yield* new EmptyMessageError({
          message: "Prompt cannot be blank",
        }).pipe(Effect.flip);
        assert.strictEqual(emptyMsg._tag, "EmptyMessageError");
        assert.strictEqual(emptyMsg.message, "Prompt cannot be blank");

        const streamErr = yield* new AssistantStreamError({
          message: "Interrupted",
        }).pipe(Effect.flip);
        assert.strictEqual(streamErr._tag, "AssistantStreamError");
        assert.strictEqual(streamErr.message, "Interrupted");

        const journalErr = yield* new JournalNotFoundError({
          journalId: "jrn-404",
          message: "Missing journal",
        }).pipe(Effect.flip);
        assert.strictEqual(journalErr._tag, "JournalNotFoundError");
        assert.strictEqual(journalErr.journalId, "jrn-404");
        assert.strictEqual(journalErr.message, "Missing journal");
      }),
  );

  it.effect(
    "encodes, decodes, and rejects malformed corpus & WorkspaceCorpusItem schemas and errors",
    () =>
      Effect.gen(function* () {
        const c = yield* loadContract;

        const corpusNote: WorkspaceCorpusItem = {
          kind: "corpus",
          id: "corpus-1",
          title: "Augustine, Confessions I.1",
          subtitle: "Book I",
          target: {
            kind: "work-unit",
            source: "ccel",
            workId: "augustine/confessions",
            unitKey: "i.1",
            highlightPassageId: "11111111-1111-4111-8111-111111111111",
          },
          updatedAt: "2026-12-22T00:00:00.000Z",
        };
        const scriptureItem: WorkspaceCorpusItem = {
          kind: "corpus",
          id: "corpus-2",
          title: "Psalm 23",
          subtitle: "KJV",
          target: {
            kind: "scripture",
            ref: "Ps.23",
            translation: "KJV",
          },
          updatedAt: "2026-12-22T00:00:00.000Z",
        };

        assert.deepStrictEqual(
          yield* Schema.decodeUnknownEffect(c.WorkspaceItem)(corpusNote),
          corpusNote,
        );
        assert.deepStrictEqual(
          yield* Schema.decodeUnknownEffect(c.WorkspaceItem)(scriptureItem),
          scriptureItem,
        );

        const sseOpened = {
          event: "workspace.opened" as const,
          data: { messageId: "msg-1", item: corpusNote },
        };
        const encodedSse = yield* Schema.encodeEffect(c.SessionStreamEvent)(
          sseOpened,
        );
        assert.deepStrictEqual(
          yield* Schema.decodeUnknownEffect(c.SessionStreamEvent)(encodedSse),
          sseOpened,
        );

        const sampleBlocks = [
          { kind: "heading" as const, level: 2, text: "Psalm 23" },
          {
            kind: "paragraph" as const,
            text: "Our heart is restless.",
            ref: "I.1",
            label: "1",
            noteRefs: [1],
          },
          {
            kind: "poetry" as const,
            lines: ["The Lord is my shepherd;", "I shall not want."],
            ref: "Ps.23.1",
            label: "1",
            wordsOfJesus: false,
            noteRefs: [2],
          },
          {
            kind: "blockquote" as const,
            text: "Quoted line.",
            noteRefs: [3],
          },
          { kind: "list" as const, items: ["Item 1"] },
          { kind: "table" as const, rows: [["A", "B"]] },
        ];
        for (const block of sampleBlocks) {
          assert.deepStrictEqual(
            yield* Schema.decodeUnknownEffect(c.CorpusReadingBlock)(block),
            block,
          );
        }

        const sampleFilterValue = {
          key: "patristic",
          name: "Patristic",
          count: 4,
          parent: "christian",
        };
        const sampleWork = {
          source: "ccel" as const,
          workId: "augustine/confessions",
          title: "Confessions",
          collection: "",
          collectionName: "CCEL",
          authorId: "augustine",
          authorName: "Augustine of Hippo",
          credit: "single",
          era: "patristic",
          eraLabel: "Patristic",
          traditions: ["western-catholic"],
          passageCount: 1,
        };
        const samplePlaced = {
          id: "11111111-1111-4111-8111-111111111111",
          source: "ccel" as const,
          kind: "text" as const,
          workId: "augustine/confessions",
          title: "Confessions",
          where: "Confessions, Book I.1",
          by: "Augustine of Hippo",
          era: "patristic",
          eraLabel: "Patristic",
          traditions: ["western-catholic"],
          traditionLabels: ["Western Catholic"],
          unitKey: "i.1",
          ref: null,
          editorial: false,
        };
        const validSamples: ReadonlyArray<
          readonly [Schema.Decoder<unknown>, unknown]
        > = [
          [
            c.OpenCorpusWorkspacePayload,
            {
              title: "Psalm 23",
              subtitle: "KJV",
              target: { kind: "scripture", ref: "Ps.23" },
            },
          ],
          [
            c.DeleteWorkspaceItemResponse,
            { deletedId: "corpus-1", activeWorkspaceItemId: null },
          ],
          [
            c.CorpusOverviewResponse,
            {
              indexed: true,
              totalPassages: 12,
              sources: [
                {
                  key: "ccel",
                  name: "CCEL",
                  description: "Classic texts",
                  passages: 2,
                  filters: [
                    {
                      key: "era",
                      name: "Era",
                      options: "fixed",
                      values: [sampleFilterValue],
                    },
                  ],
                },
              ],
            },
          ],
          [
            c.CorpusAuthorsResponse,
            {
              authors: [
                {
                  key: "augustine",
                  name: "Augustine of Hippo",
                  era: "patristic",
                  eraLabel: "Patristic",
                  traditions: ["western-catholic"],
                  traditionLabels: ["Western Catholic"],
                  passages: 1,
                },
              ],
            },
          ],
          [
            c.CorpusSearchPayload,
            {
              query: "restless",
              scopes: [{ source: "ccel", filters: { author: "augustine" } }],
              mode: "all",
              notes: "include",
              retrieval: "hybrid",
              limit: 10,
              cursor: "eyJvZmZzZXQiOjB9",
              facets: true,
            },
          ],
          [
            c.CorpusSearchResponse,
            {
              total: 1,
              nextCursor: null,
              retrievalUsed: "bm25",
              hits: [
                {
                  ...samplePlaced,
                  authorId: "augustine",
                  score: 1.5,
                  snippet: "Our heart is <b>restless</b>.",
                  alsoIn: [
                    {
                      workId: "other",
                      title: "Other",
                      where: "Ch 1",
                    },
                  ],
                },
              ],
              facets: { ccel: { era: [sampleFilterValue] } },
            },
          ],
          [
            c.CorpusPassageDetail,
            {
              ...samplePlaced,
              text: "Our heart is restless.",
              notes: ["Note 1"],
              previousId: null,
              nextId: null,
            },
          ],
          [
            c.ScriptureReadingResponse,
            {
              osisRef: "Ps.23",
              displayLabel: "Psalm 23",
              book: "Ps",
              bookName: "Psalms",
              startChapter: 23,
              endChapter: 23,
              isWholeChapter: true,
              prevChapterRef: "Ps.22",
              nextChapterRef: "Ps.24",
              verses: [
                {
                  translation: "KJV",
                  translationName: "King James Version",
                  ref: "Ps.23.1",
                  label: "1",
                  heading: "The Lord Is My Shepherd",
                  text: "The LORD is my shepherd.",
                  blocks: [sampleBlocks[2]],
                  footnotes: [],
                },
              ],
              crossReferences: [
                { fromRef: "Ps.23.1", toRef: "John.10.11", votes: 42 },
              ],
              citingClassics: [
                {
                  workId: "augustine/confessions",
                  title: "Confessions",
                  authorName: "Augustine of Hippo",
                  unitKey: "i.1",
                  passageUuid: samplePlaced.id,
                  osisRef: "Ps.23.1",
                  rawCitation: "Ps. 23:1",
                },
              ],
            },
          ],
          [c.CorpusWorkListResponse, { nextCursor: null, works: [sampleWork] }],
          [
            c.BibleBookListResponse,
            {
              nextCursor: null,
              books: [
                {
                  book: "Ps",
                  bookName: "Psalms",
                  ord: 19,
                  chapterCount: 150,
                },
              ],
            },
          ],
          [
            c.BibleChapterListResponse,
            {
              book: "Ps",
              bookName: "Psalms",
              nextCursor: null,
              chapters: [{ chapter: 23, ref: "Ps.23", label: "Psalm 23" }],
            },
          ],
          [
            c.CorpusWorkGroupListResponse,
            {
              nextCursor: "next",
              groups: [
                {
                  key: "author:Augustine of Hippo",
                  kind: "author" as const,
                  label: "Augustine of Hippo",
                  workCount: 3,
                },
              ],
            },
          ],
          [
            c.CorpusWorkOutlineResponse,
            {
              work: sampleWork,
              units: [
                {
                  unitKey: "i.1",
                  parentKey: null,
                  ord: 0,
                  depth: 0,
                  kind: "section",
                  title: "Book I.1",
                  editorial: false,
                  hasNotes: false,
                },
              ],
            },
          ],
          [
            c.CorpusWorkUnitResponse,
            {
              work: sampleWork,
              unitKey: "i.1",
              title: "Book I.1",
              sectionPath: ["Book I"],
              editorial: false,
              blocks: sampleBlocks,
              notes: ["Note"],
              scripRefs: [
                {
                  unitKey: "i.1",
                  osisRef: "Ps.23.1",
                  rawCitation: "Ps. 23:1",
                  startVerseKey: 19023001,
                  endVerseKey: 19023001,
                },
              ],
              prevUnitKey: null,
              nextUnitKey: null,
            },
          ],
        ];
        for (const [schema, sample] of validSamples) {
          assert.deepStrictEqual(
            yield* Schema.decodeUnknownEffect(schema)(sample),
            sample,
          );
          const emptyErr = yield* Schema.decodeUnknownEffect(schema)({}).pipe(
            Effect.flip,
          );
          assert.strictEqual(emptyErr._tag, "SchemaError");
        }

        const invalidSamples: ReadonlyArray<
          readonly [Schema.Decoder<unknown>, unknown]
        > = [
          [c.CorpusSourceKey, "invalid"],
          [c.CorpusWorkSourceKey, "bible"],
          [c.CorpusSearchMode, "regex"],
          [c.CorpusNotesFilter, "maybe"],
          [c.CorpusRetrievalMode, "fts"],
          [c.WorkspaceScriptureTarget, { kind: "scripture", ref: 42 }],
          [
            c.WorkspaceScriptureTarget,
            { kind: "scripture", ref: "Ps.23", translation: 42 },
          ],
          [
            c.WorkspaceWorkUnitTarget,
            {
              kind: "work-unit",
              source: "ccel",
              workId: "w",
              unitKey: "u",
              highlightPassageId: 123,
            },
          ],
          [
            c.OpenCorpusWorkspacePayload,
            {
              title: "T",
              subtitle: 42,
              target: { kind: "scripture", ref: "Ps.23" },
            },
          ],
          [c.CorpusFilterValue, { key: "k", name: "n", count: 1, parent: 99 }],
          [c.CorpusSearchScope, { source: "ccel", filters: { a: 1 } }],
          [c.CorpusSearchPayload, { query: "q", limit: "10" }],
          [c.CorpusSearchPayload, { query: "q", cursor: 10 }],
          [c.CorpusSearchPayload, { query: "q", facets: "yes" }],
          [
            c.CorpusReadingBlock,
            { kind: "paragraph", text: "t", noteRefs: ["bad"] },
          ],
          [
            c.CorpusReadingBlock,
            { kind: "poetry", lines: ["l"], wordsOfJesus: "yes" },
          ],
          [
            c.CorpusReadingBlock,
            { kind: "blockquote", text: "t", ref: 1, noteRefs: ["bad"] },
          ],
          [c.CorpusReadingBlock, { kind: "heading", level: "1", text: "h" }],
          [c.CorpusReadingBlock, { kind: "list", items: [1] }],
          [c.CorpusReadingBlock, { kind: "table", rows: [[1]] }],
        ];
        for (const [schema, bad] of invalidSamples) {
          const err = yield* Schema.decodeUnknownEffect(schema)(bad).pipe(
            Effect.flip,
          );
          assert.strictEqual(err._tag, "SchemaError");
        }

        assert.strictEqual(
          c.InvalidCorpusQueryError.ast.annotations?.httpApiStatus,
          400,
        );
        assert.strictEqual(
          c.InvalidScriptureRefError.ast.annotations?.httpApiStatus,
          400,
        );
        assert.strictEqual(
          c.CorpusItemNotFoundError.ast.annotations?.httpApiStatus,
          404,
        );
        assert.strictEqual(
          c.CorpusNotIndexedError.ast.annotations?.httpApiStatus,
          503,
        );

        const qErr = new c.InvalidCorpusQueryError({
          code: "invalid_value",
          message: "Bad filter",
          source: "ccel",
          filter: "era",
        });
        assert.strictEqual(qErr._tag, "InvalidCorpusQueryError");
        assert.strictEqual(qErr.code, "invalid_value");
        assert.strictEqual(qErr.source, "ccel");
        assert.strictEqual(qErr.filter, "era");
        const refErr = new c.InvalidScriptureRefError({
          input: "bad",
          message: "Invalid ref",
        });
        assert.strictEqual(refErr._tag, "InvalidScriptureRefError");
        assert.strictEqual(refErr.input, "bad");
        const missingErr = new c.CorpusItemNotFoundError({
          kind: "passage",
          identifier: "id",
          message: "Not found",
        });
        assert.strictEqual(missingErr._tag, "CorpusItemNotFoundError");
        assert.strictEqual(missingErr.identifier, "id");
        const notIndexedErr = new c.CorpusNotIndexedError({
          message: "Not indexed",
        });
        assert.strictEqual(notIndexedErr._tag, "CorpusNotIndexedError");
        assert.strictEqual(notIndexedErr.message, "Not indexed");
        for (const errSchema of [
          c.InvalidCorpusQueryError,
          c.InvalidScriptureRefError,
          c.CorpusItemNotFoundError,
          c.CorpusNotIndexedError,
        ]) {
          assert.throws(() => Schema.decodeUnknownSync(errSchema)({}));
        }
        assert.throws(() =>
          Schema.decodeUnknownSync(c.InvalidCorpusQueryError)({
            code: "invalid_value",
            message: "Bad",
            source: 42,
          }),
        );
        assert.throws(() =>
          Schema.decodeUnknownSync(c.InvalidCorpusQueryError)({
            code: "invalid_value",
            message: "Bad",
            filter: 42,
          }),
        );
      }),
  );
});
