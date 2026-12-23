import type { UpdateJournalPayload } from "@tuke/api-contract";
import { useStableActions } from "@tuke/components";
import {
  JournalsDeskActionsContext,
  JournalsDeskContext,
  type JournalsDeskContract,
  JournalsDeskFeature,
} from "@tuke/features";
import { Effect } from "effect";
import { useCallback, useReducer, useRef } from "react";
import { useLocation, useRoute } from "wouter";
import { ApiClient, type ApiRuntime } from "../../api";
import { useCollectionRouteSync } from "../../lib/collection-route-sync";
import { formatRelativeTime } from "../../lib/relative-time";
import { buildJournalPath, decodeRouteParam } from "../../routes";
import {
  INITIAL_JOURNALS_DESK_STATE,
  journalsDeskReducer,
  sortJournalsMostRecentFirst,
} from "./reducer";

export interface JournalsDeskScreenProps {
  readonly runtime: ApiRuntime;
}

interface QueuedJournalPatch {
  readonly patch: UpdateJournalPayload;
  readonly timerId: ReturnType<typeof setTimeout>;
}

export function JournalsDeskScreen({ runtime }: JournalsDeskScreenProps) {
  const [, setLocation] = useLocation();
  const [matchedJournal, journalParams] = useRoute("/journals/:journalId");
  const routeJournalId = matchedJournal
    ? decodeRouteParam(journalParams.journalId)
    : null;

  const [state, dispatch] = useReducer(
    journalsDeskReducer,
    INITIAL_JOURNALS_DESK_STATE,
  );

  const pendingPatchesRef = useRef<Map<string, QueuedJournalPatch>>(new Map());
  const activeJournalIdRef = useRef<string | null>(null);
  activeJournalIdRef.current = state.activeJournal?.id ?? null;
  const journalsRef = useRef(state.journals);
  journalsRef.current = state.journals;

  const goToJournal = useCallback(
    (journalId: string, replace = false) => {
      setLocation(buildJournalPath(journalId), {
        replace,
        transition: !replace,
      });
    },
    [setLocation],
  );

  const cancelPendingPatch = useCallback((journalId: string) => {
    const queued = pendingPatchesRef.current.get(journalId);
    if (queued) {
      clearTimeout(queued.timerId);
      pendingPatchesRef.current.delete(journalId);
    }
  }, []);

  const flushPendingPatches = useCallback(() => {
    for (const [journalId, entry] of pendingPatchesRef.current.entries()) {
      clearTimeout(entry.timerId);
      pendingPatchesRef.current.delete(journalId);
      void runtime
        .runPromise(
          ApiClient.use((client) =>
            client.journals.update({
              params: { journalId },
              payload: entry.patch,
            }),
          ),
        )
        .catch(() => undefined);
    }
  }, [runtime]);

  useCollectionRouteSync({
    runtime,
    routeId: routeJournalId,
    activeId: state.activeJournal?.id ?? null,
    loadList: (client) =>
      client.journals
        .list()
        .pipe(
          Effect.map((listed) => sortJournalsMostRecentFirst(listed.journals)),
        ),
    loadDetail: (client, journalId) =>
      client.journals.get({ params: { journalId } }),
    onBootstrapped: ({ items, activeDetail }) => {
      dispatch({
        type: "journalsBootstrapped",
        journals: items,
        activeDetail,
      });
      if (activeDetail) {
        goToJournal(activeDetail.id, true);
      } else if (routeJournalId !== null) {
        setLocation("/journals", { replace: true, transition: false });
      }
    },
    onBootstrapFailed: () => {
      dispatch({
        type: "journalsLoadFailed",
        message: "Could not load journals.",
      });
    },
    onDetailLoaded: (detail) => {
      dispatch({ type: "journalLoaded", detail });
    },
    onDetailFailed: () => {
      dispatch({
        type: "errorRaised",
        message: "Could not load the requested journal.",
      });
    },
    onUnmount: flushPendingPatches,
  });

  const queueJournalPatch = (
    journalId: string,
    patch: UpdateJournalPayload,
  ) => {
    const existing = pendingPatchesRef.current.get(journalId);
    if (existing) {
      clearTimeout(existing.timerId);
    }
    const mergedPatch: UpdateJournalPayload = { ...existing?.patch, ...patch };

    const timerId = setTimeout(() => {
      pendingPatchesRef.current.delete(journalId);
      dispatch({ type: "journalSaveStateChanged", state: "saving" });
      runtime
        .runPromise(
          ApiClient.use((client) =>
            client.journals.update({
              params: { journalId },
              payload: mergedPatch,
            }),
          ),
        )
        .then(
          (saved) => {
            if (!pendingPatchesRef.current.has(journalId)) {
              dispatch({
                type: "journalSaveSucceeded",
                journalId: saved.id,
                updatedAt: saved.updatedAt,
              });
            }
          },
          () => {
            if (activeJournalIdRef.current === journalId) {
              dispatch({ type: "journalSaveStateChanged", state: "error" });
            }
          },
        );
    }, 300);

    pendingPatchesRef.current.set(journalId, {
      patch: mergedPatch,
      timerId,
    });
  };

  const actions = useStableActions({
    selectJournal: (journalId: string) => {
      if (journalId === state.activeJournal?.id) {
        return;
      }
      flushPendingPatches();
      goToJournal(journalId);
    },

    createJournal: () => {
      if (state.isCreating) {
        return;
      }
      flushPendingPatches();
      dispatch({ type: "createJournalStarted" });
      runtime
        .runPromise(
          ApiClient.use((client) => client.journals.create({ payload: {} })),
        )
        .then(
          (created) => {
            dispatch({ type: "createJournalSucceeded", detail: created });
            goToJournal(created.id);
          },
          () => {
            dispatch({
              type: "createJournalFailed",
              message: "Could not create a new journal.",
            });
          },
        );
    },

    updateJournalTitle: (journalId: string, title: string) => {
      dispatch({ type: "journalTitleEdited", journalId, title });
      queueJournalPatch(journalId, { title });
    },

    updateJournalSubtitle: (journalId: string, subtitle: string) => {
      dispatch({ type: "journalSubtitleEdited", journalId, subtitle });
      queueJournalPatch(journalId, {
        subtitle: subtitle.trim().length > 0 ? subtitle : null,
      });
    },

    updateJournalContent: (journalId: string, contentHtml: string) => {
      dispatch({ type: "journalContentEdited", journalId, contentHtml });
      queueJournalPatch(journalId, { contentHtml });
    },

    deleteJournal: (journalId: string) => {
      if (state.isDeleting) {
        return;
      }
      cancelPendingPatch(journalId);
      flushPendingPatches();
      dispatch({ type: "deleteJournalStarted" });

      const nextId =
        journalsRef.current.find((entry) => entry.id !== journalId)?.id ?? null;

      runtime
        .runPromise(
          ApiClient.use((client) =>
            Effect.gen(function* () {
              yield* client.journals.remove({ params: { journalId } });
              const nextDetail = nextId
                ? yield* client.journals.get({ params: { journalId: nextId } })
                : null;
              return nextDetail;
            }),
          ),
        )
        .then(
          (nextDetail) => {
            dispatch({
              type: "deleteJournalSucceeded",
              deletedId: journalId,
              nextDetail,
            });
            if (nextDetail) {
              goToJournal(nextDetail.id, true);
            } else {
              setLocation("/journals", { replace: true });
            }
          },
          () => {
            dispatch({
              type: "deleteJournalFailed",
              message: "Could not delete this journal.",
            });
          },
        );
    },

    openSessions: () => {
      flushPendingPatches();
      setLocation("/sessions");
    },

    openLibrary: () => {
      flushPendingPatches();
      setLocation("/library");
    },

    openAdmin: () => {
      flushPendingPatches();
      setLocation("/admin");
    },
  });

  const contract: JournalsDeskContract = {
    isLoading: state.isLoading,
    isCreating: state.isCreating,
    isDeleting: state.isDeleting,
    saveState: state.saveState,
    errorMessage: state.errorMessage,
    journals: state.journals.map((entry) => ({
      id: entry.id,
      title: entry.title,
      subtitle: entry.subtitle,
      preview: entry.preview,
      updatedLabel: formatRelativeTime(entry.updatedAt),
    })),
    activeJournal: state.activeJournal
      ? {
          id: state.activeJournal.id,
          title: state.activeJournal.title,
          subtitle: state.activeJournal.subtitle,
          contentHtml: state.activeJournal.contentHtml,
          updatedLabel: formatRelativeTime(state.activeJournal.updatedAt),
        }
      : null,
  };

  return (
    <JournalsDeskContext value={contract}>
      <JournalsDeskActionsContext value={actions}>
        <JournalsDeskFeature />
      </JournalsDeskActionsContext>
    </JournalsDeskContext>
  );
}
