import type {
  UpdateNotePayload,
  WorkspaceCorpusItem,
  WorkspaceCorpusTarget,
} from "@tuke/api-contract";
import {
  type ReadingArticleQuote,
  toaster,
  useStableActions,
} from "@tuke/components";
import {
  AssistantDeskActionsContext,
  AssistantDeskContext,
  type AssistantDeskContract,
  AssistantDeskFeature,
} from "@tuke/features";
import { Effect, Stream } from "effect";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { useLocation, useRoute } from "wouter";
import { ApiClient, type ApiRuntime } from "../../api";
import {
  extractBibleTranslations,
  formatQuoteAsBlockquoteHtml,
} from "../../lib/corpus-mappers";
import { formatRelativeTime } from "../../lib/relative-time";
import {
  narrowScriptureToOneTranslation,
  readPreferredTranslation,
  writePreferredTranslation,
} from "../../lib/translation-preference";
import { buildSessionPath, decodeRouteParam } from "../../routes";
import {
  type CachedCorpusPayload,
  keepScriptureTranslation,
  mapMessageToConversationItem,
  mapWorkspaceTabItems,
  resolveWorkspaceAdjacentTarget,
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
  const [corpusCache, setCorpusCache] = useState<
    ReadonlyMap<string, CachedCorpusPayload>
  >(() => new Map());
  const [availableTranslations, setAvailableTranslations] = useState<
    readonly { readonly key: string; readonly label: string }[]
  >([]);

  const streamAbortRef = useRef<AbortController | null>(null);
  const pendingNoteEditsRef = useRef<Map<string, PendingNoteEdit>>(new Map());
  const activeSessionIdRef = useRef<string | null>(null);
  activeSessionIdRef.current = state.activeSessionId;
  const workspaceItemsRef = useRef(state.workspaceItems);
  workspaceItemsRef.current = state.workspaceItems;
  const corpusCacheRef = useRef(corpusCache);
  corpusCacheRef.current = corpusCache;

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

  const fetchCorpusTarget = useCallback(
    (itemId: string, target: WorkspaceCorpusTarget) => {
      setCorpusCache((prev) => {
        const next = new Map(prev);
        next.set(itemId, { status: "loading" });
        return next;
      });

      if (target.kind === "scripture") {
        void runtime
          .runPromise(
            ApiClient.use((client) =>
              client.corpus.readScripture({
                query: {
                  ref: target.ref,
                  ...(target.translation
                    ? { translations: target.translation }
                    : {}),
                },
              }),
            ),
          )
          .then(
            (fullResponse) => {
              // Items saved without a translation read every translation;
              // show the user's saved choice, else NRSVue.
              const narrowed = narrowScriptureToOneTranslation(
                fullResponse,
                target.translation ?? readPreferredTranslation(),
              );
              setCorpusCache((prev) => {
                const next = new Map(prev);
                next.set(itemId, {
                  status: "scripture",
                  response: narrowed.response,
                  translation: narrowed.translation,
                });
                return next;
              });
            },
            () => {
              setCorpusCache((prev) => {
                const next = new Map(prev);
                next.set(itemId, {
                  status: "error",
                  message: `Could not load Scripture passage "${target.ref}".`,
                });
                return next;
              });
            },
          );
      } else {
        void runtime
          .runPromise(
            ApiClient.use((client) =>
              client.corpus.readWorkUnit({
                params: {
                  source: target.source,
                  workId: target.workId,
                  unitKey: target.unitKey,
                },
              }),
            ),
          )
          .then(
            (response) => {
              setCorpusCache((prev) => {
                const next = new Map(prev);
                next.set(itemId, { status: "work-unit", response });
                return next;
              });
            },
            () => {
              setCorpusCache((prev) => {
                const next = new Map(prev);
                next.set(itemId, {
                  status: "error",
                  message: "Could not load this corpus passage.",
                });
                return next;
              });
            },
          );
      }
    },
    [runtime],
  );

  // Load available Bible translations lazily when any corpus item is present
  const hasCorpusItems = state.workspaceItems.some(
    (item) => item.kind === "corpus",
  );
  useEffect(() => {
    if (!hasCorpusItems || availableTranslations.length > 0) {
      return;
    }
    const controller = new AbortController();
    runtime
      .runPromise(
        ApiClient.use((client) => client.corpus.sources()),
        { signal: controller.signal },
      )
      .then(
        (overview) => {
          const translations = extractBibleTranslations(overview);
          if (translations.length > 0) {
            setAvailableTranslations(translations);
          }
        },
        () => undefined,
      );
    return () => {
      controller.abort();
    };
  }, [hasCorpusItems, availableTranslations.length, runtime]);

  // Fetch uncached corpus workspace items
  useEffect(() => {
    for (const item of state.workspaceItems) {
      if (item.kind === "corpus" && !corpusCacheRef.current.has(item.id)) {
        fetchCorpusTarget(item.id, item.target);
      }
    }
  }, [state.workspaceItems, fetchCorpusTarget]);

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

  const navigateDocumentAdjacent = useCallback(
    (itemId: string, direction: "prev" | "next") => {
      const target = resolveWorkspaceAdjacentTarget(
        corpusCacheRef.current.get(itemId),
        direction,
      );
      if (target) {
        fetchCorpusTarget(itemId, target);
      }
    },
    [fetchCorpusTarget],
  );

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

    openWorkspaceItem: (itemId: string) => {
      dispatch({ type: "noteFocused", noteId: itemId });
    },

    closeWorkspaceItem: (itemId: string) => {
      const sessionId = activeSessionIdRef.current;
      if (!sessionId) {
        return;
      }
      runtime
        .runPromise(
          ApiClient.use((client) =>
            client.sessions.deleteWorkspaceItem({
              params: { sessionId, itemId },
            }),
          ),
        )
        .then(
          (res) => {
            dispatch({
              type: "workspaceItemDeleted",
              deletedId: res.deletedId,
              activeWorkspaceItemId: res.activeWorkspaceItemId,
            });
          },
          () => {
            dispatch({
              type: "errorRaised",
              message: "Could not remove workspace item.",
            });
          },
        );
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

    quoteIntoActiveNote: (itemId: string, quote: ReadingArticleQuote) => {
      const sessionId = activeSessionIdRef.current;
      if (!sessionId) {
        return;
      }
      const quoteHtml = formatQuoteAsBlockquoteHtml(quote);
      const existingNote = workspaceItemsRef.current.find(
        (item) => item.kind === "note",
      );

      if (existingNote && existingNote.kind === "note") {
        const nextHtml = `${existingNote.contentHtml}${quoteHtml}`;
        dispatch({
          type: "noteContentEdited",
          noteId: existingNote.id,
          contentHtml: nextHtml,
        });
        dispatch({ type: "noteFocused", noteId: existingNote.id });
        scheduleNotePatch(existingNote.id, { contentHtml: nextHtml });
        toaster.create({
          title: `Quoted into ${existingNote.title}`,
          type: "success",
        });
        return;
      }

      const sourceItem = workspaceItemsRef.current.find(
        (item): item is WorkspaceCorpusItem =>
          item.kind === "corpus" && item.id === itemId,
      );
      const title = sourceItem
        ? `Study Note: ${sourceItem.title}`
        : `Study Note: ${quote.label}`;

      runtime
        .runPromise(
          ApiClient.use((client) =>
            client.sessions.createNote({
              params: { sessionId },
              payload: { title, contentHtml: quoteHtml },
            }),
          ),
        )
        .then(
          (note) => {
            dispatch({ type: "noteCreated", note });
            toaster.create({
              title: `Quoted into ${note.title}`,
              type: "success",
            });
          },
          () => {
            dispatch({
              type: "errorRaised",
              message: "Could not create a study note for the quotation.",
            });
          },
        );
    },

    selectDocumentTranslation: (itemId: string, translation: string) => {
      writePreferredTranslation(translation);
      const cached = corpusCacheRef.current.get(itemId);
      if (cached?.status === "scripture") {
        fetchCorpusTarget(itemId, {
          kind: "scripture",
          ref: cached.response.osisRef,
          translation,
        });
      }
    },

    navigateDocumentPrev: (itemId: string) =>
      navigateDocumentAdjacent(itemId, "prev"),

    navigateDocumentNext: (itemId: string) =>
      navigateDocumentAdjacent(itemId, "next"),

    selectDocumentReference: (itemId: string, refKey: string) => {
      fetchCorpusTarget(itemId, {
        kind: "scripture",
        ref: refKey,
        ...keepScriptureTranslation(corpusCacheRef.current.get(itemId)),
      });
    },

    openJournals: () => {
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      flushPendingEdits();
      setLocation("/journals");
    },

    openLibrary: () => {
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      flushPendingEdits();
      setLocation("/library");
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
    activeWorkspaceItemId: state.activeNoteId,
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
    workspaceItems: mapWorkspaceTabItems(
      state.workspaceItems,
      corpusCache,
      availableTranslations,
    ),
  };

  return (
    <AssistantDeskContext value={contract}>
      <AssistantDeskActionsContext value={actions}>
        <AssistantDeskFeature />
      </AssistantDeskActionsContext>
    </AssistantDeskContext>
  );
}
