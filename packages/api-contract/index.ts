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

export const CorpusSourceKey = Schema.Literals([
  "ccel",
  "bible",
  "sefaria",
  "pseudepigrapha",
]);

export type CorpusSourceKey = typeof CorpusSourceKey.Type;

export const CorpusWorkSourceKey = Schema.Literals([
  "ccel",
  "sefaria",
  "pseudepigrapha",
]);

export type CorpusWorkSourceKey = typeof CorpusWorkSourceKey.Type;

export const WorkspaceScriptureTarget = Schema.Struct({
  kind: Schema.Literal("scripture"),
  ref: Schema.String,
  translation: Schema.optionalKey(Schema.String),
});

export type WorkspaceScriptureTarget = typeof WorkspaceScriptureTarget.Type;

export const WorkspaceWorkUnitTarget = Schema.Struct({
  kind: Schema.Literal("work-unit"),
  source: CorpusWorkSourceKey,
  workId: Schema.String,
  unitKey: Schema.String,
  highlightPassageId: Schema.optionalKey(Schema.String),
});

export type WorkspaceWorkUnitTarget = typeof WorkspaceWorkUnitTarget.Type;

export const WorkspaceCorpusTarget = Schema.Union([
  WorkspaceScriptureTarget,
  WorkspaceWorkUnitTarget,
]);

export type WorkspaceCorpusTarget = typeof WorkspaceCorpusTarget.Type;

export const WorkspaceCorpusItem = Schema.Struct({
  kind: Schema.Literal("corpus"),
  id: Schema.String,
  title: Schema.String,
  subtitle: Schema.String,
  target: WorkspaceCorpusTarget,
  updatedAt: Schema.String,
});

export type WorkspaceCorpusItem = typeof WorkspaceCorpusItem.Type;

export const WorkspaceItem = Schema.Union([
  WorkspaceNoteItem,
  WorkspaceCorpusItem,
]);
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

export const OpenCorpusWorkspacePayload = Schema.Struct({
  title: Schema.String,
  subtitle: Schema.optionalKey(Schema.String),
  target: WorkspaceCorpusTarget,
});

export type OpenCorpusWorkspacePayload = typeof OpenCorpusWorkspacePayload.Type;

export const DeleteWorkspaceItemResponse = Schema.Struct({
  deletedId: Schema.String,
  activeWorkspaceItemId: Schema.NullOr(Schema.String),
});

export type DeleteWorkspaceItemResponse =
  typeof DeleteWorkspaceItemResponse.Type;

export const CorpusSearchMode = Schema.Literals(["any", "all", "phrase"]);
export type CorpusSearchMode = typeof CorpusSearchMode.Type;

export const CorpusNotesFilter = Schema.Literals([
  "include",
  "exclude",
  "only",
]);
export type CorpusNotesFilter = typeof CorpusNotesFilter.Type;

export const CorpusRetrievalMode = Schema.Literals([
  "bm25",
  "vector",
  "hybrid",
]);
export type CorpusRetrievalMode = typeof CorpusRetrievalMode.Type;

export const CorpusReadingBlock = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("heading"),
    level: Schema.Int,
    text: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("paragraph"),
    text: Schema.String,
    ref: Schema.optionalKey(Schema.String),
    label: Schema.optionalKey(Schema.String),
    noteRefs: Schema.optionalKey(Schema.Array(Schema.Int)),
  }),
  Schema.Struct({
    kind: Schema.Literal("poetry"),
    lines: Schema.Array(Schema.String),
    ref: Schema.optionalKey(Schema.String),
    label: Schema.optionalKey(Schema.String),
    wordsOfJesus: Schema.optionalKey(Schema.Boolean),
    noteRefs: Schema.optionalKey(Schema.Array(Schema.Int)),
  }),
  Schema.Struct({
    kind: Schema.Literal("blockquote"),
    text: Schema.String,
    noteRefs: Schema.optionalKey(Schema.Array(Schema.Int)),
  }),
  Schema.Struct({
    kind: Schema.Literal("list"),
    items: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("table"),
    rows: Schema.Array(Schema.Array(Schema.String)),
  }),
]);

export type CorpusReadingBlock = typeof CorpusReadingBlock.Type;

export const CorpusExtractedScripRef = Schema.Struct({
  unitKey: Schema.String,
  osisRef: Schema.String,
  rawCitation: Schema.String,
  startVerseKey: Schema.Int,
  endVerseKey: Schema.Int,
});

export type CorpusExtractedScripRef = typeof CorpusExtractedScripRef.Type;

export const CorpusFilterValue = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  count: Schema.Int,
  parent: Schema.optionalKey(Schema.String),
});

export type CorpusFilterValue = typeof CorpusFilterValue.Type;

export const CorpusSourceFilterSpec = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  options: Schema.Literals(["fixed", "per-search"]),
  values: Schema.Array(CorpusFilterValue),
});

export type CorpusSourceFilterSpec = typeof CorpusSourceFilterSpec.Type;

export const CorpusSourceOverview = Schema.Struct({
  key: CorpusSourceKey,
  name: Schema.String,
  description: Schema.String,
  passages: Schema.Int,
  filters: Schema.Array(CorpusSourceFilterSpec),
});

export type CorpusSourceOverview = typeof CorpusSourceOverview.Type;

export const CorpusOverviewResponse = Schema.Struct({
  indexed: Schema.Boolean,
  totalPassages: Schema.Int,
  sources: Schema.Array(CorpusSourceOverview),
});

export type CorpusOverviewResponse = typeof CorpusOverviewResponse.Type;

export const CorpusAuthorSummary = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  era: Schema.NullOr(Schema.String),
  eraLabel: Schema.NullOr(Schema.String),
  traditions: Schema.Array(Schema.String),
  traditionLabels: Schema.Array(Schema.String),
  passages: Schema.Int,
});

export type CorpusAuthorSummary = typeof CorpusAuthorSummary.Type;

export const CorpusAuthorsQuery = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(CorpusSourceKey),
  era: Schema.optionalKey(Schema.String),
  tradition: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.Int),
});

export type CorpusAuthorsQuery = typeof CorpusAuthorsQuery.Type;

export const CorpusAuthorsResponse = Schema.Struct({
  authors: Schema.Array(CorpusAuthorSummary),
});

export type CorpusAuthorsResponse = typeof CorpusAuthorsResponse.Type;

export const CorpusSearchScope = Schema.Struct({
  source: CorpusSourceKey,
  filters: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

export type CorpusSearchScope = typeof CorpusSearchScope.Type;

export const CorpusSearchPayload = Schema.Struct({
  query: Schema.String,
  scopes: Schema.optionalKey(Schema.Array(CorpusSearchScope)),
  mode: Schema.optionalKey(CorpusSearchMode),
  notes: Schema.optionalKey(CorpusNotesFilter),
  retrieval: Schema.optionalKey(CorpusRetrievalMode),
  limit: Schema.optionalKey(Schema.Int),
  cursor: Schema.optionalKey(Schema.String),
  facets: Schema.optionalKey(Schema.Boolean),
});

export type CorpusSearchPayload = typeof CorpusSearchPayload.Type;

export const CorpusAlsoInEntry = Schema.Struct({
  workId: Schema.String,
  title: Schema.String,
  where: Schema.String,
});

export type CorpusAlsoInEntry = typeof CorpusAlsoInEntry.Type;

const placedPassageFields = {
  id: Schema.String,
  source: CorpusSourceKey,
  kind: Schema.Literals(["text", "note"]),
  workId: Schema.String,
  title: Schema.String,
  where: Schema.String,
  by: Schema.String,
  era: Schema.NullOr(Schema.String),
  eraLabel: Schema.NullOr(Schema.String),
  traditions: Schema.Array(Schema.String),
  traditionLabels: Schema.Array(Schema.String),
  unitKey: Schema.NullOr(Schema.String),
  ref: Schema.NullOr(Schema.String),
  editorial: Schema.Boolean,
} as const;

export const CorpusSearchHit = Schema.Struct({
  ...placedPassageFields,
  authorId: Schema.NullOr(Schema.String),
  score: Schema.Number,
  snippet: Schema.String,
  alsoIn: Schema.Array(CorpusAlsoInEntry),
});

export type CorpusSearchHit = typeof CorpusSearchHit.Type;

export const CorpusSearchResponse = Schema.Struct({
  total: Schema.Int,
  nextCursor: Schema.NullOr(Schema.String),
  retrievalUsed: CorpusRetrievalMode,
  hits: Schema.Array(CorpusSearchHit),
  facets: Schema.Record(
    Schema.String,
    Schema.Record(Schema.String, Schema.Array(CorpusFilterValue)),
  ),
});

export type CorpusSearchResponse = typeof CorpusSearchResponse.Type;

export const CorpusPassageDetail = Schema.Struct({
  ...placedPassageFields,
  text: Schema.String,
  notes: Schema.Array(Schema.String),
  previousId: Schema.NullOr(Schema.String),
  nextId: Schema.NullOr(Schema.String),
});

export type CorpusPassageDetail = typeof CorpusPassageDetail.Type;

export const ScriptureVerseEntry = Schema.Struct({
  translation: Schema.String,
  translationName: Schema.String,
  ref: Schema.String,
  label: Schema.String,
  heading: Schema.String,
  text: Schema.String,
  blocks: Schema.Array(CorpusReadingBlock),
  footnotes: Schema.Array(Schema.String),
});

export type ScriptureVerseEntry = typeof ScriptureVerseEntry.Type;

export const ScriptureCrossRefEntry = Schema.Struct({
  fromRef: Schema.String,
  toRef: Schema.String,
  votes: Schema.Int,
});

export type ScriptureCrossRefEntry = typeof ScriptureCrossRefEntry.Type;

export const CitingClassicEntry = Schema.Struct({
  workId: Schema.String,
  title: Schema.String,
  authorName: Schema.String,
  unitKey: Schema.String,
  passageUuid: Schema.NullOr(Schema.String),
  osisRef: Schema.String,
  rawCitation: Schema.String,
});

export type CitingClassicEntry = typeof CitingClassicEntry.Type;

export const ScriptureReadingResponse = Schema.Struct({
  osisRef: Schema.String,
  displayLabel: Schema.String,
  book: Schema.String,
  bookName: Schema.String,
  startChapter: Schema.Int,
  endChapter: Schema.Int,
  isWholeChapter: Schema.Boolean,
  prevChapterRef: Schema.NullOr(Schema.String),
  nextChapterRef: Schema.NullOr(Schema.String),
  verses: Schema.Array(ScriptureVerseEntry),
  crossReferences: Schema.Array(ScriptureCrossRefEntry),
  citingClassics: Schema.Array(CitingClassicEntry),
});

export type ScriptureReadingResponse = typeof ScriptureReadingResponse.Type;

export const CorpusWorkSummary = Schema.Struct({
  source: CorpusSourceKey,
  workId: Schema.String,
  title: Schema.String,
  collection: Schema.String,
  collectionName: Schema.String,
  authorId: Schema.NullOr(Schema.String),
  authorName: Schema.String,
  credit: Schema.NullOr(Schema.String),
  era: Schema.NullOr(Schema.String),
  eraLabel: Schema.NullOr(Schema.String),
  traditions: Schema.Array(Schema.String),
  passageCount: Schema.Int,
});

export type CorpusWorkSummary = typeof CorpusWorkSummary.Type;

export const CorpusWorkListResponse = Schema.Struct({
  nextCursor: Schema.NullOr(Schema.String),
  works: Schema.Array(CorpusWorkSummary),
});

export type CorpusWorkListResponse = typeof CorpusWorkListResponse.Type;

export const BibleBookSummary = Schema.Struct({
  book: Schema.String,
  bookName: Schema.String,
  ord: Schema.Int,
  chapterCount: Schema.Int,
});

export type BibleBookSummary = typeof BibleBookSummary.Type;

export const BibleBookListResponse = Schema.Struct({
  nextCursor: Schema.NullOr(Schema.String),
  books: Schema.Array(BibleBookSummary),
});

export type BibleBookListResponse = typeof BibleBookListResponse.Type;

export const BibleChapterSummary = Schema.Struct({
  chapter: Schema.Int,
  ref: Schema.String,
  label: Schema.String,
});

export type BibleChapterSummary = typeof BibleChapterSummary.Type;

export const BibleChapterListResponse = Schema.Struct({
  book: Schema.String,
  bookName: Schema.String,
  nextCursor: Schema.NullOr(Schema.String),
  chapters: Schema.Array(BibleChapterSummary),
});

export type BibleChapterListResponse = typeof BibleChapterListResponse.Type;

export const CorpusWorkGroupKind = Schema.Literals(["author", "collection"]);

export type CorpusWorkGroupKind = typeof CorpusWorkGroupKind.Type;

export const CorpusWorkGroupSummary = Schema.Struct({
  key: Schema.String,
  kind: CorpusWorkGroupKind,
  label: Schema.String,
  workCount: Schema.Int,
});

export type CorpusWorkGroupSummary = typeof CorpusWorkGroupSummary.Type;

export const CorpusWorkGroupListResponse = Schema.Struct({
  nextCursor: Schema.NullOr(Schema.String),
  groups: Schema.Array(CorpusWorkGroupSummary),
});

export type CorpusWorkGroupListResponse =
  typeof CorpusWorkGroupListResponse.Type;

export const CorpusWorkOutlineNode = Schema.Struct({
  unitKey: Schema.String,
  parentKey: Schema.NullOr(Schema.String),
  ord: Schema.Int,
  depth: Schema.Int,
  kind: Schema.String,
  title: Schema.String,
  editorial: Schema.Boolean,
  hasNotes: Schema.Boolean,
});

export type CorpusWorkOutlineNode = typeof CorpusWorkOutlineNode.Type;

export const CorpusWorkOutlineResponse = Schema.Struct({
  work: CorpusWorkSummary,
  units: Schema.Array(CorpusWorkOutlineNode),
});

export type CorpusWorkOutlineResponse = typeof CorpusWorkOutlineResponse.Type;

export const CorpusWorkUnitResponse = Schema.Struct({
  work: CorpusWorkSummary,
  unitKey: Schema.String,
  title: Schema.String,
  sectionPath: Schema.Array(Schema.String),
  editorial: Schema.Boolean,
  blocks: Schema.Array(CorpusReadingBlock),
  notes: Schema.Array(Schema.String),
  scripRefs: Schema.Array(CorpusExtractedScripRef),
  prevUnitKey: Schema.NullOr(Schema.String),
  nextUnitKey: Schema.NullOr(Schema.String),
});

export type CorpusWorkUnitResponse = typeof CorpusWorkUnitResponse.Type;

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

export class InvalidCorpusQueryError extends Schema.TaggedError<InvalidCorpusQueryError>()(
  "InvalidCorpusQueryError",
  {
    code: Schema.Literals([
      "empty_query",
      "unknown_source",
      "unknown_filter",
      "invalid_value",
      "invalid_cursor",
    ]),
    message: Schema.String,
    source: Schema.optionalKey(Schema.String),
    filter: Schema.optionalKey(Schema.String),
  },
  { httpApiStatus: 400 },
) {}

export class InvalidScriptureRefError extends Schema.TaggedError<InvalidScriptureRefError>()(
  "InvalidScriptureRefError",
  {
    input: Schema.String,
    message: Schema.String,
  },
  { httpApiStatus: 400 },
) {}

export class CorpusItemNotFoundError extends Schema.TaggedError<CorpusItemNotFoundError>()(
  "CorpusItemNotFoundError",
  {
    kind: Schema.String,
    identifier: Schema.String,
    message: Schema.String,
  },
  { httpApiStatus: 404 },
) {}

export class CorpusNotIndexedError extends Schema.TaggedError<CorpusNotIndexedError>()(
  "CorpusNotIndexedError",
  {
    message: Schema.String,
  },
  { httpApiStatus: 503 },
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
  .add(
    HttpApiEndpoint.post(
      "openCorpusItem",
      "/sessions/:sessionId/corpus-items",
      {
        params: { sessionId: Schema.String },
        payload: OpenCorpusWorkspacePayload,
        success: WorkspaceCorpusItem.pipe(HttpApiSchema.status(201)),
        error: SessionNotFoundError,
      },
    ),
  )
  .add(
    HttpApiEndpoint.delete(
      "deleteWorkspaceItem",
      "/sessions/:sessionId/workspace-items/:itemId",
      {
        params: { sessionId: Schema.String, itemId: Schema.String },
        success: DeleteWorkspaceItemResponse,
        error: [SessionNotFoundError, WorkspaceItemNotFoundError],
      },
    ),
  )
  .prefix("/api") {}

export class CorpusApi extends HttpApiGroup.make("corpus")
  .add(
    HttpApiEndpoint.get("sources", "/sources", {
      success: CorpusOverviewResponse,
      error: HttpApiError.ServiceUnavailable,
    }),
  )
  .add(
    HttpApiEndpoint.get("authors", "/authors", {
      query: CorpusAuthorsQuery,
      success: CorpusAuthorsResponse,
      error: HttpApiError.ServiceUnavailable,
    }),
  )
  .add(
    HttpApiEndpoint.post("search", "/search", {
      payload: CorpusSearchPayload,
      success: CorpusSearchResponse,
      error: [
        InvalidCorpusQueryError,
        CorpusNotIndexedError,
        HttpApiError.ServiceUnavailable,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.get("getPassage", "/passages/:passageId", {
      params: { passageId: Schema.String },
      success: CorpusPassageDetail,
      error: [
        InvalidCorpusQueryError,
        CorpusItemNotFoundError,
        HttpApiError.ServiceUnavailable,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.get("readScripture", "/scripture", {
      query: {
        ref: Schema.String,
        translations: Schema.optionalKey(Schema.String),
      },
      success: ScriptureReadingResponse,
      error: [
        InvalidScriptureRefError,
        CorpusItemNotFoundError,
        HttpApiError.ServiceUnavailable,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.get("listBibleBooks", "/bible/books", {
      query: {
        cursor: Schema.optionalKey(Schema.String),
        limit: Schema.optionalKey(Schema.Int),
      },
      success: BibleBookListResponse,
      error: [InvalidCorpusQueryError, HttpApiError.ServiceUnavailable],
    }),
  )
  .add(
    HttpApiEndpoint.get("listBibleChapters", "/bible/books/:book/chapters", {
      params: { book: Schema.String },
      query: {
        cursor: Schema.optionalKey(Schema.String),
        limit: Schema.optionalKey(Schema.Int),
      },
      success: BibleChapterListResponse,
      error: [
        InvalidCorpusQueryError,
        CorpusItemNotFoundError,
        HttpApiError.ServiceUnavailable,
      ],
    }),
  )
  .add(
    HttpApiEndpoint.get("listWorkGroups", "/work-groups", {
      query: {
        source: CorpusWorkSourceKey,
        cursor: Schema.optionalKey(Schema.String),
        limit: Schema.optionalKey(Schema.Int),
      },
      success: CorpusWorkGroupListResponse,
      error: [InvalidCorpusQueryError, HttpApiError.ServiceUnavailable],
    }),
  )
  .add(
    HttpApiEndpoint.get("listWorks", "/works", {
      query: {
        source: Schema.optionalKey(CorpusSourceKey),
        author: Schema.optionalKey(Schema.String),
        era: Schema.optionalKey(Schema.String),
        tradition: Schema.optionalKey(Schema.String),
        collection: Schema.optionalKey(Schema.String),
        group: Schema.optionalKey(Schema.String),
        q: Schema.optionalKey(Schema.String),
        cursor: Schema.optionalKey(Schema.String),
        limit: Schema.optionalKey(Schema.Int),
      },
      success: CorpusWorkListResponse,
      error: [InvalidCorpusQueryError, HttpApiError.ServiceUnavailable],
    }),
  )
  .add(
    HttpApiEndpoint.get("getWorkOutline", "/works/:source/:workId", {
      params: { source: CorpusSourceKey, workId: Schema.String },
      success: CorpusWorkOutlineResponse,
      error: [CorpusItemNotFoundError, HttpApiError.ServiceUnavailable],
    }),
  )
  .add(
    HttpApiEndpoint.get(
      "readWorkUnit",
      "/works/:source/:workId/units/:unitKey",
      {
        params: {
          source: CorpusSourceKey,
          workId: Schema.String,
          unitKey: Schema.String,
        },
        success: CorpusWorkUnitResponse,
        error: [CorpusItemNotFoundError, HttpApiError.ServiceUnavailable],
      },
    ),
  )
  .prefix("/api/corpus") {}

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
  .add(CorpusApi)
  .add(JournalsApi) {}
