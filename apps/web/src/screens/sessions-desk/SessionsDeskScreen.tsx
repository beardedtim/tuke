import type { UpdateNotePayload } from "@tuke/api-contract";
import { useStableActions } from "@tuke/components";
import {
  AssistantDeskActionsContext,
  AssistantDeskContext,
  type AssistantDeskContract,
  AssistantDeskFeature,
} from "@tuke/features";
import { Effect, Stream } from "effect";
import { useCallback, useEffect, useReducer, useRef } from "react";
import { useLocation, useRoute } from "wouter";
import { ApiClient, type ApiRuntime } from "../../api";
import { formatRelativeTime } from "../../lib/relative-time";
import { buildSessionPath, decodeRouteParam } from "../../routes";
import {
  mapMessageToConversationItem,
  sortSessionsMostRecentFirst,
} from "./formatters";
import { INITIAL_SESSION_DESK_STATE, sessionDeskReducer } from "./reducer";

export interface SessionsDeskScreenProps {
  readonly runtime: ApiRuntime;
}

interface PendingNoteEdit {
  readonly sessionId: string;
  readonly noteId: string;
  readonly patch: UpdateNotePayload;
  readonly timerId: ReturnType<typeof setTimeout>;
}

export function SessionsDeskScreen({ runtime }: SessionsDeskScreenProps) {
  const [, setLocation] = useLocation();
  const [matchedSession, sessionParams] = useRoute("/sessions/:sessionId");
  const routeSessionId = matchedSession
    ? decodeRouteParam(sessionParams.sessionId)
    : null;
  const [state, dispatch] = useReducer(
    sessionDeskReducer,
    INITIAL_SESSION_DESK_STATE,
  );

  const streamAbortRef = useRef<AbortController | null>(null);
  const pendingNoteEditsRef = useRef<Map<string, PendingNoteEdit>>(new Map());
  const activeSessionIdRef = useRef<string | null>(null);
  activeSessionIdRef.current = state.activeSessionId;

  const navigateToSession = useCallback(
    (sessionId: string, replace = false) => {
      setLocation(buildSessionPath(sessionId), {
        replace,
        transition: !replace,
      });
    },
    [setLocation],
  );

  const flushPendingEdits = useCallback(() => {
    for (const [key, entry] of pendingNoteEditsRef.current.entries()) {
      clearTimeout(entry.timerId);
      pendingNoteEditsRef.current.delete(key);
      void runtime
        .runPromise(
          ApiClient.use((client) =>
            client.sessions.updateNote({
              params: { sessionId: entry.sessionId, noteId: entry.noteId },
              payload: entry.patch,
            }),
          ),
        )
        .catch(() => undefined);
    }
  }, [runtime]);

  const bootstrappedRef = useRef(false);

  useEffect(() => {
    if (bootstrappedRef.current) {
      return;
    }
    const controller = new AbortController();
    runtime
      .runPromise(
        ApiClient.use((client) =>
          Effect.gen(function* () {
            const listed = yield* client.sessions.list();
            const sorted = sortSessionsMostRecentFirst(listed.sessions);
            const preferredId =
              routeSessionId &&
              sorted.some((item) => item.id === routeSessionId)
                ? routeSessionId
                : (sorted[0]?.id ?? null);

            const activeDetail = preferredId
              ? yield* client.sessions.get({
                  params: { sessionId: preferredId },
                })
              : null;

            return { sorted, activeDetail };
          }),
        ),
        { signal: controller.signal },
      )
      .then(
        ({ sorted, activeDetail }) => {
          bootstrappedRef.current = true;
          dispatch({
            type: "sessionsBootstrapped",
            sessions: sorted,
            activeDetail,
          });
          if (activeDetail) {
            navigateToSession(activeDetail.id, true);
          }
        },
        () => {
          dispatch({ type: "sessionsLoadFailed" });
        },
      );
    return () => {
      controller.abort();
    };
  }, [runtime, routeSessionId, navigateToSession]);

  useEffect(() => {
    if (
      !bootstrappedRef.current ||
      !routeSessionId ||
      routeSessionId === activeSessionIdRef.current
    ) {
      return;
    }
    const controller = new AbortController();
    runtime
      .runPromise(
        ApiClient.use((client) =>
          client.sessions.get({ params: { sessionId: routeSessionId } }),
        ),
        { signal: controller.signal },
      )
      .then(
        (detail) => {
          dispatch({ type: "sessionLoaded", detail });
        },
        () => {
          if (!controller.signal.aborted) {
            dispatch({
              type: "errorRaised",
              message: "Could not load the requested session.",
            });
          }
        },
      );
    return () => {
      controller.abort();
    };
  }, [routeSessionId, runtime]);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
      flushPendingEdits();
    };
  }, [flushPendingEdits]);

  const scheduleNotePatch = (noteId: string, patch: UpdateNotePayload) => {
    const sessionId = activeSessionIdRef.current;
    if (!sessionId) {
      return;
    }
    const key = `${sessionId}:${noteId}`;
    const existing = pendingNoteEditsRef.current.get(key);
    if (existing) {
      clearTimeout(existing.timerId);
    }
    const mergedPatch: UpdateNotePayload = { ...existing?.patch, ...patch };

    const timerId = setTimeout(() => {
      pendingNoteEditsRef.current.delete(key);
      dispatch({ type: "noteSaveStateChanged", state: "saving" });
      runtime
        .runPromise(
          ApiClient.use((client) =>
            client.sessions.updateNote({
              params: { sessionId, noteId },
              payload: mergedPatch,
            }),
          ),
        )
        .then(
          (saved) => {
            if (activeSessionIdRef.current === sessionId) {
              dispatch({
                type: "noteSaveSucceeded",
                noteId: saved.id,
                updatedAt: saved.updatedAt,
              });
            }
          },
          () => {
            if (activeSessionIdRef.current === sessionId) {
              dispatch({ type: "noteSaveStateChanged", state: "error" });
            }
          },
        );
    }, 300);

    pendingNoteEditsRef.current.set(key, {
      sessionId,
      noteId,
      patch: mergedPatch,
      timerId,
    });
  };

  const actions = useStableActions({
    selectSession: (sessionId: string) => {
      if (sessionId === state.activeSessionId) {
        return;
      }
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      dispatch({ type: "streamEnded" });
      flushPendingEdits();
      navigateToSession(sessionId);
    },

    createSession: () => {
      if (state.isCreatingSession) {
        return;
      }
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      flushPendingEdits();
      dispatch({ type: "createSessionStarted" });

      runtime
        .runPromise(
          ApiClient.use((client) => client.sessions.create({ payload: {} })),
        )
        .then(
          (created) => {
            dispatch({ type: "createSessionSucceeded", detail: created });
            navigateToSession(created.id);
          },
          () => {
            dispatch({
              type: "createSessionFailed",
              message: "Could not start a new session.",
            });
          },
        );
    },

    sendMessage: (content: string) => {
      streamAbortRef.current?.abort();
      const abortController = new AbortController();
      streamAbortRef.current = abortController;
      dispatch({ type: "streamConnecting" });

      const program = ApiClient.use((client) =>
        Effect.gen(function* () {
          let targetSessionId = activeSessionIdRef.current;
          if (!targetSessionId) {
            const created = yield* client.sessions.create({ payload: {} });
            targetSessionId = created.id;
            yield* Effect.sync(() => {
              dispatch({ type: "createSessionSucceeded", detail: created });
              navigateToSession(created.id);
            });
          }

          const stream = yield* client.sessions.sendMessage({
            params: { sessionId: targetSessionId },
            payload: { content },
          });

          yield* Stream.runForEach(stream, (event) =>
            Effect.sync(() => dispatch({ type: "streamEvent", event })),
          );
        }),
      );

      runtime.runPromise(program, { signal: abortController.signal }).then(
        () => {
          if (!abortController.signal.aborted) {
            dispatch({ type: "streamEnded" });
          }
        },
        () => {
          if (!abortController.signal.aborted) {
            dispatch({
              type: "streamFailed",
              message:
                "The assistant reply was interrupted. Please try sending again.",
            });
          }
        },
      );
    },

    stopStreaming: () => {
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      dispatch({ type: "streamEnded" });
    },

    openWorkspaceNote: (noteId: string) => {
      dispatch({ type: "noteFocused", noteId });
    },

    toggleWorkspace: () => {
      dispatch({ type: "workspaceToggled" });
    },

    closeWorkspace: () => {
      dispatch({ type: "workspaceClosed" });
    },

    createNote: () => {
      const sessionId = activeSessionIdRef.current;
      if (!sessionId) {
        return;
      }
      runtime
        .runPromise(
          ApiClient.use((client) =>
            client.sessions.createNote({
              params: { sessionId },
              payload: {},
            }),
          ),
        )
        .then(
          (note) => {
            dispatch({ type: "noteCreated", note });
          },
          () => {
            dispatch({
              type: "errorRaised",
              message: "Could not create a note in this session.",
            });
          },
        );
    },

    updateNoteTitle: (noteId: string, title: string) => {
      dispatch({ type: "noteTitleEdited", noteId, title });
      scheduleNotePatch(noteId, { title });
    },

    updateNoteContent: (noteId: string, contentHtml: string) => {
      dispatch({ type: "noteContentEdited", noteId, contentHtml });
      scheduleNotePatch(noteId, { contentHtml });
    },

    openJournals: () => {
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      flushPendingEdits();
      setLocation("/journals");
    },

    openAdmin: () => {
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      flushPendingEdits();
      setLocation("/admin");
    },
  });

  const contract: AssistantDeskContract = {
    activeSessionId: state.activeSessionId,
    activeSessionTitle: state.activeSessionTitle,
    isLoadingSessions: state.isLoadingSessions,
    isCreatingSession: state.isCreatingSession,
    isStreaming:
      state.streamingMessageId !== null || state.streamStatusLabel !== null,
    streamStatusLabel: state.streamStatusLabel,
    errorMessage: state.errorMessage,
    isWorkspaceOpen: state.isWorkspaceOpen,
    noteSaveState: state.noteSaveState,
    activeNoteId: state.activeNoteId,
    sessions: state.sessions.map((session) => ({
      id: session.id,
      title: session.title,
      preview: session.preview,
      lastUsedLabel: formatRelativeTime(session.lastUsedAt),
      noteCount: session.workspaceItemCount,
    })),
    messages: state.messages.map((msg) =>
      mapMessageToConversationItem(
        msg,
        state.workspaceItems,
        state.streamingMessageId,
      ),
    ),
    notes: state.workspaceItems
      .filter((item) => item.kind === "note")
      .map((item) => ({
        id: item.id,
        title: item.title,
        contentHtml: item.contentHtml,
      })),
  };

  return (
    <AssistantDeskContext value={contract}>
      <AssistantDeskActionsContext value={actions}>
        <AssistantDeskFeature />
      </AssistantDeskActionsContext>
    </AssistantDeskContext>
  );
}
