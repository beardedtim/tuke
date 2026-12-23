import type {
  SessionDetail,
  SessionMessage,
  SessionStreamEvent,
  SessionSummary,
  WorkspaceItem,
} from "@tuke/api-contract";
import type { AssistantDeskContract } from "@tuke/features";
import {
  sortSessionsMostRecentFirst,
  upsertAndSortSessions,
} from "./formatters";

type NoteSaveState = AssistantDeskContract["noteSaveState"];

export interface SessionDeskState {
  readonly sessions: ReadonlyArray<SessionSummary>;
  readonly isLoadingSessions: boolean;
  readonly isCreatingSession: boolean;
  readonly activeSessionId: string | null;
  readonly activeSessionTitle: string;
  readonly messages: ReadonlyArray<SessionMessage>;
  readonly workspaceItems: ReadonlyArray<WorkspaceItem>;
  readonly activeNoteId: string | null;
  readonly isWorkspaceOpen: boolean;
  readonly streamingMessageId: string | null;
  readonly streamStatusLabel: string | null;
  readonly errorMessage: string | null;
  readonly noteSaveState: NoteSaveState;
}

export const INITIAL_SESSION_DESK_STATE: SessionDeskState = {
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
};

export type SessionDeskAction =
  | {
      readonly type: "sessionsBootstrapped";
      readonly sessions: ReadonlyArray<SessionSummary>;
      readonly activeDetail: SessionDetail | null;
    }
  | { readonly type: "sessionsLoadFailed" }
  | { readonly type: "sessionLoaded"; readonly detail: SessionDetail }
  | { readonly type: "createSessionStarted" }
  | { readonly type: "createSessionSucceeded"; readonly detail: SessionDetail }
  | { readonly type: "createSessionFailed"; readonly message: string }
  | { readonly type: "streamConnecting" }
  | { readonly type: "streamEvent"; readonly event: SessionStreamEvent }
  | { readonly type: "streamEnded" }
  | { readonly type: "streamFailed"; readonly message: string }
  | { readonly type: "errorRaised"; readonly message: string }
  | { readonly type: "noteFocused"; readonly noteId: string }
  | { readonly type: "workspaceToggled" }
  | { readonly type: "workspaceClosed" }
  | {
      readonly type: "workspaceItemDeleted";
      readonly deletedId: string;
      readonly activeWorkspaceItemId: string | null;
    }
  | { readonly type: "noteCreated"; readonly note: WorkspaceItem }
  | {
      readonly type: "noteTitleEdited";
      readonly noteId: string;
      readonly title: string;
    }
  | {
      readonly type: "noteContentEdited";
      readonly noteId: string;
      readonly contentHtml: string;
    }
  | {
      readonly type: "noteSaveStateChanged";
      readonly state: NoteSaveState;
    }
  | {
      readonly type: "noteSaveSucceeded";
      readonly noteId: string;
      readonly updatedAt: string;
    };

function applyDetail(
  state: SessionDeskState,
  detail: SessionDetail,
): SessionDeskState {
  return {
    ...state,
    activeSessionId: detail.id,
    activeSessionTitle: detail.title,
    messages: detail.messages,
    workspaceItems: detail.workspaceItems,
    activeNoteId:
      detail.activeWorkspaceItemId ?? detail.workspaceItems[0]?.id ?? null,
    isWorkspaceOpen: detail.activeWorkspaceItemId !== null,
    errorMessage: null,
    noteSaveState: "saved",
  };
}

function applyWorkspaceNoteEvent(
  state: SessionDeskState,
  messageId: string,
  item: WorkspaceItem,
  focusNote: boolean,
): SessionDeskState {
  const hasItem = state.workspaceItems.some(
    (existing) => existing.id === item.id,
  );
  const workspaceItems = hasItem
    ? state.workspaceItems.map((existing) =>
        existing.id === item.id ? item : existing,
      )
    : [...state.workspaceItems, item];

  const messages = state.messages.map((msg) =>
    msg.id === messageId && !msg.openedItemIds.includes(item.id)
      ? { ...msg, openedItemIds: [...msg.openedItemIds, item.id] }
      : msg,
  );

  return {
    ...state,
    workspaceItems,
    messages,
    ...(focusNote ? { activeNoteId: item.id, isWorkspaceOpen: true } : {}),
  };
}

function applyStreamEvent(
  state: SessionDeskState,
  event: SessionStreamEvent,
): SessionDeskState {
  switch (event.event) {
    case "turn.started": {
      const { userMessage, assistantMessageId, createdAt } = event.data;
      const placeholder: SessionMessage = {
        id: assistantMessageId,
        role: "assistant",
        content: "",
        createdAt,
        openedItemIds: [],
      };
      return {
        ...state,
        streamingMessageId: assistantMessageId,
        messages: [...state.messages, userMessage, placeholder],
      };
    }
    case "turn.status":
      return { ...state, streamStatusLabel: event.data.label };
    case "message.delta":
      return {
        ...state,
        messages: state.messages.map((msg) =>
          msg.id === event.data.messageId
            ? { ...msg, content: `${msg.content}${event.data.delta}` }
            : msg,
        ),
      };
    case "workspace.opened":
      return applyWorkspaceNoteEvent(
        state,
        event.data.messageId,
        event.data.item,
        true,
      );
    case "workspace.updated":
      return applyWorkspaceNoteEvent(
        state,
        event.data.messageId,
        event.data.item,
        false,
      );
    case "session.updated": {
      const updated = event.data.session;
      return {
        ...state,
        sessions: upsertAndSortSessions(state.sessions, updated),
        activeSessionTitle:
          updated.id === state.activeSessionId
            ? updated.title
            : state.activeSessionTitle,
      };
    }
    case "turn.completed": {
      const completed = event.data.message;
      const exists = state.messages.some((msg) => msg.id === completed.id);
      return {
        ...state,
        messages: exists
          ? state.messages.map((msg) =>
              msg.id === completed.id ? completed : msg,
            )
          : [...state.messages, completed],
        streamingMessageId: null,
        streamStatusLabel: null,
      };
    }
  }
}

export function sessionDeskReducer(
  state: SessionDeskState,
  action: SessionDeskAction,
): SessionDeskState {
  switch (action.type) {
    case "sessionsBootstrapped": {
      const base: SessionDeskState = {
        ...state,
        sessions: sortSessionsMostRecentFirst(action.sessions),
        isLoadingSessions: false,
      };
      return action.activeDetail
        ? applyDetail(base, action.activeDetail)
        : base;
    }
    case "sessionsLoadFailed":
      return { ...state, isLoadingSessions: false };
    case "sessionLoaded":
      return applyDetail(state, action.detail);
    case "createSessionStarted":
      return {
        ...state,
        isCreatingSession: true,
        streamingMessageId: null,
        streamStatusLabel: null,
      };
    case "createSessionSucceeded": {
      const summary: SessionSummary = {
        id: action.detail.id,
        title: action.detail.title,
        preview: "No messages yet. Ask a question or draft a note.",
        lastUsedAt: action.detail.lastUsedAt,
        workspaceItemCount: action.detail.workspaceItems.length,
      };
      return applyDetail(
        {
          ...state,
          isCreatingSession: false,
          sessions: upsertAndSortSessions(state.sessions, summary),
        },
        action.detail,
      );
    }
    case "createSessionFailed":
      return {
        ...state,
        isCreatingSession: false,
        errorMessage: action.message,
      };
    case "streamConnecting":
      return {
        ...state,
        errorMessage: null,
        streamStatusLabel: "Connecting...",
      };
    case "streamEvent":
      return applyStreamEvent(state, action.event);
    case "streamEnded":
      return {
        ...state,
        streamingMessageId: null,
        streamStatusLabel: null,
      };
    case "streamFailed":
      return {
        ...state,
        streamingMessageId: null,
        streamStatusLabel: null,
        errorMessage: action.message,
      };
    case "errorRaised":
      return { ...state, errorMessage: action.message };
    case "noteFocused":
      return { ...state, activeNoteId: action.noteId, isWorkspaceOpen: true };
    case "workspaceToggled":
      return { ...state, isWorkspaceOpen: !state.isWorkspaceOpen };
    case "workspaceClosed":
      return { ...state, isWorkspaceOpen: false };
    case "workspaceItemDeleted": {
      const nextItems = state.workspaceItems.filter(
        (item) => item.id !== action.deletedId,
      );
      return {
        ...state,
        workspaceItems: nextItems,
        activeNoteId: action.activeWorkspaceItemId ?? nextItems[0]?.id ?? null,
        sessions: state.sessions.map((s) =>
          s.id === state.activeSessionId
            ? { ...s, workspaceItemCount: nextItems.length }
            : s,
        ),
      };
    }
    case "noteCreated":
      return {
        ...state,
        workspaceItems: [...state.workspaceItems, action.note],
        activeNoteId: action.note.id,
        isWorkspaceOpen: true,
        sessions: state.sessions.map((s) =>
          s.id === state.activeSessionId
            ? { ...s, workspaceItemCount: s.workspaceItemCount + 1 }
            : s,
        ),
      };
    case "noteTitleEdited":
      return {
        ...state,
        noteSaveState: "unsaved",
        workspaceItems: state.workspaceItems.map((item) =>
          item.kind === "note" && item.id === action.noteId
            ? { ...item, title: action.title }
            : item,
        ),
      };
    case "noteContentEdited":
      return {
        ...state,
        noteSaveState: "unsaved",
        workspaceItems: state.workspaceItems.map((item) =>
          item.kind === "note" && item.id === action.noteId
            ? { ...item, contentHtml: action.contentHtml }
            : item,
        ),
      };
    case "noteSaveStateChanged":
      return { ...state, noteSaveState: action.state };
    case "noteSaveSucceeded":
      return {
        ...state,
        noteSaveState: "saved",
        workspaceItems: state.workspaceItems.map((item) =>
          item.kind === "note" && item.id === action.noteId
            ? { ...item, updatedAt: action.updatedAt }
            : item,
        ),
      };
    default:
      return state;
  }
}
