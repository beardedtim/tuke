import {
  type CreateNotePayload,
  type CreateSessionPayload,
  type DeleteWorkspaceItemResponse,
  type OpenCorpusWorkspacePayload,
  type SessionDetail,
  SessionMessage,
  SessionNotFoundError,
  type SessionSummary,
  type UpdateNotePayload,
  type WorkspaceCorpusItem,
  type WorkspaceCorpusTarget,
  WorkspaceItem,
  WorkspaceItemNotFoundError,
  type WorkspaceNoteItem,
} from "@tuke/api-contract";
import { Context, DateTime, Effect, Layer, Ref, Schema } from "effect";
import rawSeedSessions from "./seed-sessions.json" with { type: "json" };

const StoredSessionSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  isDefaultTitle: Schema.Boolean,
  lastUsedAt: Schema.String,
  messages: Schema.Array(SessionMessage),
  workspaceItems: Schema.Array(WorkspaceItem),
  activeWorkspaceItemId: Schema.NullOr(Schema.String),
});

function corpusTargetKey(target: WorkspaceCorpusTarget): string {
  return target.kind === "scripture"
    ? `scripture:${target.ref}:${target.translation ?? ""}`
    : `work-unit:${target.source}:${target.workId}:${target.unitKey}`;
}

export function sameCorpusTarget(
  a: WorkspaceCorpusTarget,
  b: WorkspaceCorpusTarget,
): boolean {
  return corpusTargetKey(a) === corpusTargetKey(b);
}

type StoredSession = typeof StoredSessionSchema.Type;

interface RepositoryState {
  readonly nextId: number;
  readonly lastTimestampMs: number;
  readonly sessions: ReadonlyMap<string, StoredSession>;
}

const DEFAULT_SESSION_TITLE = "New study session";

export function stripHtmlPreview(text: string): string {
  const collapsed = text
    .replace(/<[^>]+>/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (collapsed.length <= 96) {
    return collapsed;
  }
  return `${collapsed.slice(0, 93).trimEnd()}...`;
}

export function deriveTitleFromPrompt(prompt: string): string {
  const cleaned = prompt.replace(/\s+/gu, " ").trim();
  if (cleaned.length <= 46) {
    return cleaned;
  }
  return `${cleaned.slice(0, 43).trimEnd()}...`;
}

function toSummary(session: StoredSession): SessionSummary {
  const lastMessage = session.messages[session.messages.length - 1];
  const preview = lastMessage
    ? stripHtmlPreview(lastMessage.content)
    : "No messages yet. Ask a question or draft a note.";
  return {
    id: session.id,
    title: session.title,
    preview,
    lastUsedAt: session.lastUsedAt,
    workspaceItemCount: session.workspaceItems.length,
  };
}

function toDetail(session: StoredSession): SessionDetail {
  return {
    id: session.id,
    title: session.title,
    lastUsedAt: session.lastUsedAt,
    messages: [...session.messages],
    workspaceItems: [...session.workspaceItems],
    activeWorkspaceItemId: session.activeWorkspaceItemId,
  };
}

export interface SessionRepositoryService {
  readonly list: () => Effect.Effect<ReadonlyArray<SessionSummary>>;
  readonly get: (
    sessionId: string,
  ) => Effect.Effect<SessionDetail, SessionNotFoundError>;
  readonly create: (
    input: CreateSessionPayload,
  ) => Effect.Effect<SessionDetail>;
  readonly nextIdentifier: (prefix: string) => Effect.Effect<string>;
  readonly appendUserTurn: (
    sessionId: string,
    content: string,
  ) => Effect.Effect<
    {
      readonly userMessage: SessionMessage;
      readonly summary: SessionSummary;
      readonly detail: SessionDetail;
    },
    SessionNotFoundError
  >;
  readonly completeAssistantTurn: (
    sessionId: string,
    input: {
      readonly messageId: string;
      readonly content: string;
      readonly openedItemIds: ReadonlyArray<string>;
    },
  ) => Effect.Effect<
    {
      readonly assistantMessage: SessionMessage;
      readonly summary: SessionSummary;
    },
    SessionNotFoundError
  >;
  readonly createNote: (
    sessionId: string,
    input: CreateNotePayload,
  ) => Effect.Effect<WorkspaceNoteItem, SessionNotFoundError>;
  readonly upsertAssistantNote: (
    sessionId: string,
    note: {
      readonly id: string;
      readonly title: string;
      readonly contentHtml: string;
    },
  ) => Effect.Effect<WorkspaceNoteItem, SessionNotFoundError>;
  readonly updateNote: (
    sessionId: string,
    noteId: string,
    patch: UpdateNotePayload,
  ) => Effect.Effect<
    WorkspaceNoteItem,
    SessionNotFoundError | WorkspaceItemNotFoundError
  >;
  readonly openCorpusItem: (
    sessionId: string,
    payload: OpenCorpusWorkspacePayload,
  ) => Effect.Effect<WorkspaceCorpusItem, SessionNotFoundError>;
  readonly upsertAssistantCorpusItem: (
    sessionId: string,
    input: {
      readonly id: string;
      readonly title: string;
      readonly subtitle: string;
      readonly target: WorkspaceCorpusTarget;
    },
  ) => Effect.Effect<
    { readonly item: WorkspaceCorpusItem; readonly created: boolean },
    SessionNotFoundError
  >;
  readonly deleteWorkspaceItem: (
    sessionId: string,
    itemId: string,
  ) => Effect.Effect<
    DeleteWorkspaceItemResponse,
    SessionNotFoundError | WorkspaceItemNotFoundError
  >;
}

export class SessionRepository extends Context.Service<
  SessionRepository,
  SessionRepositoryService
>()("tuke/api/SessionRepository") {
  static readonly layerMemory = Layer.effect(
    SessionRepository,
    Effect.gen(function* () {
      const seeded = yield* Schema.decodeUnknownEffect(
        Schema.Array(StoredSessionSchema),
      )(rawSeedSessions).pipe(Effect.orDie);
      const initialMap = new Map<string, StoredSession>(
        seeded.map((s) => [s.id, s]),
      );
      const initialMaxMs = seeded.reduce(
        (acc, s) => Math.max(acc, Date.parse(s.lastUsedAt)),
        0,
      );

      const stateRef = yield* Ref.make<RepositoryState>({
        nextId: 100,
        lastTimestampMs: initialMaxMs,
        sessions: initialMap,
      });

      const nextTimestampIso = Effect.gen(function* () {
        const now = yield* DateTime.now;
        const nowMs = DateTime.toEpochMillis(now);
        return yield* Ref.modify(stateRef, (state) => {
          const monotonicMs = Math.max(nowMs, state.lastTimestampMs + 1);
          const iso = DateTime.formatIso(DateTime.makeUnsafe(monotonicMs));
          return [
            iso,
            {
              ...state,
              lastTimestampMs: monotonicMs,
            },
          ];
        });
      });

      const nextIdentifier = Effect.fn("SessionRepository.nextIdentifier")(
        function* (prefix: string) {
          return yield* Ref.modify(stateRef, (state) => [
            `${prefix}-${state.nextId}`,
            { ...state, nextId: state.nextId + 1 },
          ]);
        },
      );

      const saveSession = (updated: StoredSession) =>
        Ref.update(stateRef, (state) => {
          const next = new Map(state.sessions);
          next.set(updated.id, updated);
          return { ...state, sessions: next };
        });

      const getStored = (sessionId: string) =>
        Effect.gen(function* () {
          const state = yield* Ref.get(stateRef);
          const found = state.sessions.get(sessionId);
          if (!found) {
            return yield* new SessionNotFoundError({
              sessionId,
              message: `Session "${sessionId}" was not found.`,
            });
          }
          return found;
        });

      const list = Effect.fn("SessionRepository.list")(function* () {
        const state = yield* Ref.get(stateRef);
        return Array.from(state.sessions.values())
          .sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt))
          .map(toSummary);
      });

      const get = Effect.fn("SessionRepository.get")(function* (
        sessionId: string,
      ) {
        const stored = yield* getStored(sessionId);
        return toDetail(stored);
      });

      const create = Effect.fn("SessionRepository.create")(function* (
        input: CreateSessionPayload,
      ) {
        const id = yield* nextIdentifier("ses");
        const nowIso = yield* nextTimestampIso;
        const customTitle = input.title?.trim();
        const session: StoredSession = {
          id,
          title:
            customTitle && customTitle.length > 0
              ? customTitle
              : DEFAULT_SESSION_TITLE,
          isDefaultTitle: !customTitle || customTitle.length === 0,
          lastUsedAt: nowIso,
          messages: [],
          workspaceItems: [],
          activeWorkspaceItemId: null,
        };
        yield* saveSession(session);
        return toDetail(session);
      });

      const appendUserTurn = Effect.fn("SessionRepository.appendUserTurn")(
        function* (sessionId: string, content: string) {
          const existing = yield* getStored(sessionId);
          const msgId = yield* nextIdentifier("msg");
          const nowIso = yield* nextTimestampIso;
          const userMessage: SessionMessage = {
            id: msgId,
            role: "user",
            content,
            createdAt: nowIso,
            openedItemIds: [],
          };
          const updated: StoredSession = {
            ...existing,
            title: existing.isDefaultTitle
              ? deriveTitleFromPrompt(content)
              : existing.title,
            isDefaultTitle: false,
            lastUsedAt: nowIso,
            messages: [...existing.messages, userMessage],
          };
          yield* saveSession(updated);
          return {
            userMessage,
            summary: toSummary(updated),
            detail: toDetail(updated),
          };
        },
      );

      const completeAssistantTurn = Effect.fn(
        "SessionRepository.completeAssistantTurn",
      )(function* (
        sessionId: string,
        input: {
          readonly messageId: string;
          readonly content: string;
          readonly openedItemIds: ReadonlyArray<string>;
        },
      ) {
        const existing = yield* getStored(sessionId);
        const nowIso = yield* nextTimestampIso;
        const assistantMessage: SessionMessage = {
          id: input.messageId,
          role: "assistant",
          content: input.content,
          createdAt: nowIso,
          openedItemIds: [...input.openedItemIds],
        };
        const updated: StoredSession = {
          ...existing,
          lastUsedAt: nowIso,
          messages: [...existing.messages, assistantMessage],
        };
        yield* saveSession(updated);
        return {
          assistantMessage,
          summary: toSummary(updated),
        };
      });

      const createNote = Effect.fn("SessionRepository.createNote")(function* (
        sessionId: string,
        input: CreateNotePayload,
      ) {
        const existing = yield* getStored(sessionId);
        const noteId = yield* nextIdentifier("note");
        const nowIso = yield* nextTimestampIso;
        const title = input.title?.trim();
        const note: WorkspaceNoteItem = {
          kind: "note",
          id: noteId,
          title: title && title.length > 0 ? title : "Untitled note",
          contentHtml:
            input.contentHtml ??
            "<h2>Study Notes</h2><p>Capture observations, questions, and practices here.</p>",
          updatedAt: nowIso,
        };
        yield* saveSession({
          ...existing,
          lastUsedAt: nowIso,
          workspaceItems: [...existing.workspaceItems, note],
          activeWorkspaceItemId: note.id,
        });
        return note;
      });

      const upsertAssistantNote = Effect.fn(
        "SessionRepository.upsertAssistantNote",
      )(function* (
        sessionId: string,
        input: {
          readonly id: string;
          readonly title: string;
          readonly contentHtml: string;
        },
      ) {
        const existing = yield* getStored(sessionId);
        const nowIso = yield* nextTimestampIso;
        const note: WorkspaceNoteItem = {
          kind: "note",
          id: input.id,
          title: input.title,
          contentHtml: input.contentHtml,
          updatedAt: nowIso,
        };
        const hasNote = existing.workspaceItems.some(
          (item) => item.id === note.id,
        );
        const workspaceItems = hasNote
          ? existing.workspaceItems.map((item) =>
              item.id === note.id ? note : item,
            )
          : [...existing.workspaceItems, note];
        yield* saveSession({
          ...existing,
          lastUsedAt: nowIso,
          workspaceItems,
          activeWorkspaceItemId: note.id,
        });
        return note;
      });

      const updateNote = Effect.fn("SessionRepository.updateNote")(function* (
        sessionId: string,
        noteId: string,
        patch: UpdateNotePayload,
      ) {
        const existing = yield* getStored(sessionId);
        const target = existing.workspaceItems.find(
          (item): item is WorkspaceNoteItem =>
            item.id === noteId && item.kind === "note",
        );
        if (!target) {
          return yield* new WorkspaceItemNotFoundError({
            sessionId,
            itemId: noteId,
            message: `Note "${noteId}" was not found in session "${sessionId}".`,
          });
        }
        const nowIso = yield* nextTimestampIso;
        const nextTitle =
          patch.title !== undefined
            ? patch.title.trim() || "Untitled note"
            : target.title;
        const updatedNote: WorkspaceNoteItem = {
          ...target,
          title: nextTitle,
          contentHtml: patch.contentHtml ?? target.contentHtml,
          updatedAt: nowIso,
        };
        yield* saveSession({
          ...existing,
          workspaceItems: existing.workspaceItems.map((item) =>
            item.id === noteId ? updatedNote : item,
          ),
          activeWorkspaceItemId: noteId,
        });
        return updatedNote;
      });

      const upsertCorpus = (
        sessionId: string,
        input: {
          readonly id: string | undefined;
          readonly title: string;
          readonly subtitle: string | undefined;
          readonly target: WorkspaceCorpusTarget;
        },
      ) =>
        Effect.gen(function* () {
          const existing = yield* getStored(sessionId);
          const matched = existing.workspaceItems.find(
            (item): item is WorkspaceCorpusItem =>
              item.kind === "corpus" &&
              (item.id === input.id ||
                sameCorpusTarget(item.target, input.target)),
          );
          const id = matched
            ? matched.id
            : input.id !== undefined
              ? input.id
              : yield* nextIdentifier("corpus");
          const nowIso = yield* nextTimestampIso;
          const item: WorkspaceCorpusItem = {
            kind: "corpus",
            id,
            title: input.title,
            subtitle: input.subtitle ?? matched?.subtitle ?? "",
            target: input.target,
            updatedAt: nowIso,
          };
          const workspaceItems = matched
            ? existing.workspaceItems.map((entry) =>
                entry.id === matched.id ? item : entry,
              )
            : [...existing.workspaceItems, item];
          yield* saveSession({
            ...existing,
            lastUsedAt: nowIso,
            workspaceItems,
            activeWorkspaceItemId: item.id,
          });
          return { item, created: matched === undefined };
        });

      const openCorpusItem = Effect.fn("SessionRepository.openCorpusItem")(
        function* (sessionId: string, payload: OpenCorpusWorkspacePayload) {
          const { item } = yield* upsertCorpus(sessionId, {
            id: undefined,
            title: payload.title,
            subtitle: payload.subtitle,
            target: payload.target,
          });
          return item;
        },
      );

      const upsertAssistantCorpusItem = Effect.fn(
        "SessionRepository.upsertAssistantCorpusItem",
      )(function* (
        sessionId: string,
        input: {
          readonly id: string;
          readonly title: string;
          readonly subtitle: string;
          readonly target: WorkspaceCorpusTarget;
        },
      ) {
        return yield* upsertCorpus(sessionId, {
          id: input.id,
          title: input.title,
          subtitle: input.subtitle,
          target: input.target,
        });
      });

      const deleteWorkspaceItem = Effect.fn(
        "SessionRepository.deleteWorkspaceItem",
      )(function* (sessionId: string, itemId: string) {
        const existing = yield* getStored(sessionId);
        const exists = existing.workspaceItems.some(
          (item) => item.id === itemId,
        );
        if (!exists) {
          return yield* new WorkspaceItemNotFoundError({
            sessionId,
            itemId,
            message: `Workspace item "${itemId}" was not found in session "${sessionId}".`,
          });
        }
        const remaining = existing.workspaceItems.filter(
          (item) => item.id !== itemId,
        );
        const activeWorkspaceItemId =
          existing.activeWorkspaceItemId === itemId
            ? (remaining[remaining.length - 1]?.id ?? null)
            : existing.activeWorkspaceItemId;
        yield* saveSession({
          ...existing,
          workspaceItems: remaining,
          activeWorkspaceItemId,
        });
        return { deletedId: itemId, activeWorkspaceItemId };
      });

      return SessionRepository.of({
        list,
        get,
        create,
        nextIdentifier,
        appendUserTurn,
        completeAssistantTurn,
        createNote,
        upsertAssistantNote,
        updateNote,
        openCorpusItem,
        upsertAssistantCorpusItem,
        deleteWorkspaceItem,
      });
    }),
  );
}
