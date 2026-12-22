import { Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiError,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";

export const HealthResponse = Schema.Struct({
  status: Schema.Literal("ok"),
});

export type HealthResponse = typeof HealthResponse.Type;

export const WorkspaceNoteItem = Schema.Struct({
  kind: Schema.Literal("note"),
  id: Schema.String,
  title: Schema.String,
  contentHtml: Schema.String,
  updatedAt: Schema.String,
});

export type WorkspaceNoteItem = typeof WorkspaceNoteItem.Type;

export const WorkspaceItem = Schema.Union([WorkspaceNoteItem]);
export type WorkspaceItem = typeof WorkspaceItem.Type;

export const SessionMessageRole = Schema.Literals(["user", "assistant"]);
export type SessionMessageRole = typeof SessionMessageRole.Type;

export const SessionMessage = Schema.Struct({
  id: Schema.String,
  role: SessionMessageRole,
  content: Schema.String,
  createdAt: Schema.String,
  openedItemIds: Schema.Array(Schema.String),
});

export type SessionMessage = typeof SessionMessage.Type;

export const SessionSummary = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  preview: Schema.String,
  lastUsedAt: Schema.String,
  workspaceItemCount: Schema.Int,
});

export type SessionSummary = typeof SessionSummary.Type;

export const SessionDetail = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  lastUsedAt: Schema.String,
  messages: Schema.Array(SessionMessage),
  workspaceItems: Schema.Array(WorkspaceItem),
  activeWorkspaceItemId: Schema.NullOr(Schema.String),
});

export type SessionDetail = typeof SessionDetail.Type;

export const SessionListResponse = Schema.Struct({
  sessions: Schema.Array(SessionSummary),
});

export type SessionListResponse = typeof SessionListResponse.Type;

export const CreateSessionPayload = Schema.Struct({
  title: Schema.optionalKey(Schema.String),
});

export type CreateSessionPayload = typeof CreateSessionPayload.Type;

export const SendMessagePayload = Schema.Struct({
  content: Schema.String,
});

export type SendMessagePayload = typeof SendMessagePayload.Type;

export const CreateNotePayload = Schema.Struct({
  title: Schema.optionalKey(Schema.String),
  contentHtml: Schema.optionalKey(Schema.String),
});

export type CreateNotePayload = typeof CreateNotePayload.Type;

export const UpdateNotePayload = Schema.Struct({
  title: Schema.optionalKey(Schema.String),
  contentHtml: Schema.optionalKey(Schema.String),
});

export type UpdateNotePayload = typeof UpdateNotePayload.Type;

export const JournalSummary = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  subtitle: Schema.NullOr(Schema.String),
  preview: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});

export type JournalSummary = typeof JournalSummary.Type;

export const JournalDetail = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  subtitle: Schema.NullOr(Schema.String),
  contentHtml: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});

export type JournalDetail = typeof JournalDetail.Type;

export const JournalListResponse = Schema.Struct({
  journals: Schema.Array(JournalSummary),
});

export type JournalListResponse = typeof JournalListResponse.Type;

const journalMutationFields = {
  title: Schema.optionalKey(Schema.String),
  subtitle: Schema.optionalKey(Schema.NullOr(Schema.String)),
  contentHtml: Schema.optionalKey(Schema.String),
} as const;

export const CreateJournalPayload = Schema.Struct(journalMutationFields);

export type CreateJournalPayload = typeof CreateJournalPayload.Type;

export const UpdateJournalPayload = Schema.Struct(journalMutationFields);

export type UpdateJournalPayload = typeof UpdateJournalPayload.Type;

export const DeleteJournalResponse = Schema.Struct({
  deletedId: Schema.String,
});

export type DeleteJournalResponse = typeof DeleteJournalResponse.Type;

export class JournalNotFoundError extends Schema.TaggedError<JournalNotFoundError>()(
  "JournalNotFoundError",
  {
    journalId: Schema.String,
    message: Schema.String,
  },
  { httpApiStatus: 404 },
) {}

export class SessionNotFoundError extends Schema.TaggedError<SessionNotFoundError>()(
  "SessionNotFoundError",
  {
    sessionId: Schema.String,
    message: Schema.String,
  },
  { httpApiStatus: 404 },
) {}

export class WorkspaceItemNotFoundError extends Schema.TaggedError<WorkspaceItemNotFoundError>()(
  "WorkspaceItemNotFoundError",
  {
    sessionId: Schema.String,
    itemId: Schema.String,
    message: Schema.String,
  },
  { httpApiStatus: 404 },
) {}

export class EmptyMessageError extends Schema.TaggedError<EmptyMessageError>()(
  "EmptyMessageError",
  {
    message: Schema.String,
  },
  { httpApiStatus: 400 },
) {}

export class AssistantStreamError extends Schema.TaggedError<AssistantStreamError>()(
  "AssistantStreamError",
  {
    message: Schema.String,
  },
) {}

const namedSseEvent = <const Name extends string, S extends Schema.Top>(
  name: Name,
  dataSchema: S,
) =>
  Schema.Struct({
    id: Schema.optional(Schema.String),
    event: Schema.Literal(name),
    data: Schema.fromJsonString(Schema.toCodecJson(dataSchema)),
  });

export const TurnStartedEvent = namedSseEvent(
  "turn.started",
  Schema.Struct({
    userMessage: SessionMessage,
    assistantMessageId: Schema.String,
    createdAt: Schema.String,
  }),
);

export const TurnStatusEvent = namedSseEvent(
  "turn.status",
  Schema.Struct({
    label: Schema.String,
  }),
);

export const MessageDeltaEvent = namedSseEvent(
  "message.delta",
  Schema.Struct({
    messageId: Schema.String,
    delta: Schema.String,
  }),
);

export const WorkspaceOpenedEvent = namedSseEvent(
  "workspace.opened",
  Schema.Struct({
    messageId: Schema.String,
    item: WorkspaceItem,
  }),
);

export const WorkspaceUpdatedEvent = namedSseEvent(
  "workspace.updated",
  Schema.Struct({
    messageId: Schema.String,
    item: WorkspaceItem,
  }),
);

export const SessionUpdatedEvent = namedSseEvent(
  "session.updated",
  Schema.Struct({
    session: SessionSummary,
  }),
);

export const TurnCompletedEvent = namedSseEvent(
  "turn.completed",
  Schema.Struct({
    message: SessionMessage,
  }),
);

export const SessionStreamEvent = Schema.Union([
  TurnStartedEvent,
  TurnStatusEvent,
  MessageDeltaEvent,
  WorkspaceOpenedEvent,
  WorkspaceUpdatedEvent,
  SessionUpdatedEvent,
  TurnCompletedEvent,
]);

export type SessionStreamEvent = typeof SessionStreamEvent.Type;

export class SystemApi extends HttpApiGroup.make("system", { topLevel: true })
  .add(
    HttpApiEndpoint.get("healthy", "/.well-known/healthy", {
      success: HealthResponse,
    }),
  )
  .add(
    HttpApiEndpoint.get("ready", "/.well-known/ready", {
      success: HealthResponse,
      error: HttpApiError.ServiceUnavailable,
    }),
  ) {}

export class SessionsApi extends HttpApiGroup.make("sessions")
  .add(
    HttpApiEndpoint.get("list", "/sessions", {
      success: SessionListResponse,
    }),
  )
  .add(
    HttpApiEndpoint.post("create", "/sessions", {
      payload: CreateSessionPayload,
      success: SessionDetail.pipe(HttpApiSchema.status(201)),
    }),
  )
  .add(
    HttpApiEndpoint.get("get", "/sessions/:sessionId", {
      params: { sessionId: Schema.String },
      success: SessionDetail,
      error: SessionNotFoundError,
    }),
  )
  .add(
    HttpApiEndpoint.post("sendMessage", "/sessions/:sessionId/messages", {
      params: { sessionId: Schema.String },
      payload: SendMessagePayload,
      success: HttpApiSchema.StreamSse({
        events: SessionStreamEvent,
        error: AssistantStreamError,
        keepAlive: "15 seconds",
      }),
      error: [SessionNotFoundError, EmptyMessageError],
    }),
  )
  .add(
    HttpApiEndpoint.post("createNote", "/sessions/:sessionId/notes", {
      params: { sessionId: Schema.String },
      payload: CreateNotePayload,
      success: WorkspaceNoteItem.pipe(HttpApiSchema.status(201)),
      error: SessionNotFoundError,
    }),
  )
  .add(
    HttpApiEndpoint.patch("updateNote", "/sessions/:sessionId/notes/:noteId", {
      params: { sessionId: Schema.String, noteId: Schema.String },
      payload: UpdateNotePayload,
      success: WorkspaceNoteItem,
      error: [SessionNotFoundError, WorkspaceItemNotFoundError],
    }),
  )
  .prefix("/api") {}

export class JournalsApi extends HttpApiGroup.make("journals")
  .add(
    HttpApiEndpoint.get("list", "/journals", {
      success: JournalListResponse,
    }),
  )
  .add(
    HttpApiEndpoint.post("create", "/journals", {
      payload: CreateJournalPayload,
      success: JournalDetail.pipe(HttpApiSchema.status(201)),
    }),
  )
  .add(
    HttpApiEndpoint.get("get", "/journals/:journalId", {
      params: { journalId: Schema.String },
      success: JournalDetail,
      error: JournalNotFoundError,
    }),
  )
  .add(
    HttpApiEndpoint.patch("update", "/journals/:journalId", {
      params: { journalId: Schema.String },
      payload: UpdateJournalPayload,
      success: JournalDetail,
      error: JournalNotFoundError,
    }),
  )
  .add(
    HttpApiEndpoint.delete("remove", "/journals/:journalId", {
      params: { journalId: Schema.String },
      success: DeleteJournalResponse,
      error: JournalNotFoundError,
    }),
  )
  .prefix("/api") {}

export class Api extends HttpApi.make("tuke-api")
  .add(SystemApi)
  .add(SessionsApi)
  .add(JournalsApi) {}
