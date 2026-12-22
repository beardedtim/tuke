import { assert, describe, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Sse } from "effect/encoding";
import type {
  SessionMessage,
  SessionStreamEvent,
  SessionSummary,
  WorkspaceNoteItem,
} from "./index";

const loadContract = Effect.promise(() => import("./index"));

describe("@tuke/api-contract", () => {
  it("declares the tuke-api identifier, system endpoints, /api/sessions endpoints, and /api/journals endpoints with schemas", async () => {
    const {
      Api,
      AssistantStreamError,
      CreateJournalPayload,
      DeleteJournalResponse,
      EmptyMessageError,
      HealthResponse,
      JournalDetail,
      JournalListResponse,
      JournalNotFoundError,
      JournalSummary,
      SendMessagePayload,
      SessionDetail,
      SessionListResponse,
      SessionMessage: SessionMessageSchema,
      SessionMessageRole,
      SessionNotFoundError,
      UpdateJournalPayload,
      WorkspaceItemNotFoundError,
      WorkspaceNoteItem: WorkspaceNoteItemSchema,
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
});
