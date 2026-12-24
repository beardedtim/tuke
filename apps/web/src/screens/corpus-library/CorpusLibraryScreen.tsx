import type {
  CorpusNotesFilter,
  CorpusSearchMode,
  CorpusSourceKey,
} from "@tuke/api-contract";
import { toaster, useStableActions } from "@tuke/components";
import {
  type CorpusLibraryActions,
  CorpusLibraryActionsContext,
  CorpusLibraryContext,
  type CorpusLibraryContract,
  CorpusLibraryFeature,
  type CorpusReaderDocumentView,
  type CorpusSearchHitView,
  type CorpusSearchSourceKey,
} from "@tuke/features";
import { Effect } from "effect";
import {
  type Dispatch,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { useLocation, useRoute } from "wouter";
import { ApiClient, type ApiRuntime } from "../../api";
import {
  detectQuickJumpScriptureRef,
  extractBibleTranslations,
  mapOutlineNodes,
  mapScriptureToDocumentView,
  mapWorkUnitToDocumentView,
  parseCitingClassicKey,
} from "../../lib/corpus-mappers";
import {
  DEFAULT_BIBLE_TRANSLATION,
  narrowScriptureToOneTranslation,
  readPreferredTranslation,
  resolveBibleTranslation,
  writePreferredTranslation,
} from "../../lib/translation-preference";
import {
  buildLibraryScripturePath,
  buildLibraryWorkUnitPath,
  buildSessionPath,
  decodeRouteParam,
} from "../../routes";
import {
  type BrowseFetchTarget,
  buildCorpusBrowseTree,
  buildCorpusSearchPayload,
  buildLibraryFacetGroups,
  buildOpenCorpusWorkspacePayload,
  parseBrowseLeafId,
  pickMostRecentSessionId,
  resolveAdjacentTarget,
  resolveAutoBrowseTargets,
  resolveLibraryDeepLink,
  resolveManualBrowseTargets,
  toggleSourceInList,
  updateFacetRecord,
} from "./helpers";
import {
  type CorpusLibraryAction,
  corpusLibraryReducer,
  INITIAL_CORPUS_LIBRARY_STATE,
} from "./reducer";

function startBrowseFetch(
  runtime: ApiRuntime,
  dispatch: Dispatch<CorpusLibraryAction>,
  target: BrowseFetchTarget,
): void {
  const append = target.cursor !== null;
  const cursorQuery = target.cursor ? { cursor: target.cursor } : {};

  if (target.kind === "bible-books") {
    dispatch({
      type: "bibleBooksBrowse",
      event: { status: "started", append },
    });
    runtime
      .runPromise(
        ApiClient.use((client) =>
          client.corpus.listBibleBooks({
            query: { limit: 100, ...cursorQuery },
          }),
        ),
      )
      .then(
        (response) =>
          dispatch({
            type: "bibleBooksBrowse",
            event: {
              status: "succeeded",
              items: response.books,
              nextCursor: response.nextCursor,
              append,
            },
          }),
        () =>
          dispatch({
            type: "bibleBooksBrowse",
            event: { status: "failed", message: "Could not load books." },
          }),
      );
    return;
  }

  if (target.kind === "bible-chapters") {
    const { book } = target;
    dispatch({
      type: "bibleChaptersBrowse",
      book,
      event: { status: "started", append },
    });
    runtime
      .runPromise(
        ApiClient.use((client) =>
          client.corpus.listBibleChapters({
            params: { book },
            query: { limit: 200, ...cursorQuery },
          }),
        ),
      )
      .then(
        (response) =>
          dispatch({
            type: "bibleChaptersBrowse",
            book,
            event: {
              status: "succeeded",
              items: response.chapters,
              nextCursor: response.nextCursor,
              append,
            },
          }),
        () =>
          dispatch({
            type: "bibleChaptersBrowse",
            book,
            event: { status: "failed", message: "Could not load chapters." },
          }),
      );
    return;
  }

  if (target.kind === "work-groups") {
    const { source } = target;
    dispatch({
      type: "workGroupsBrowse",
      source,
      event: { status: "started", append },
    });
    runtime
      .runPromise(
        ApiClient.use((client) =>
          client.corpus.listWorkGroups({
            query: { source, limit: 30, ...cursorQuery },
          }),
        ),
      )
      .then(
        (response) =>
          dispatch({
            type: "workGroupsBrowse",
            source,
            event: {
              status: "succeeded",
              items: response.groups,
              nextCursor: response.nextCursor,
              append,
            },
          }),
        () =>
          dispatch({
            type: "workGroupsBrowse",
            source,
            event: {
              status: "failed",
              message: "Could not load collections.",
            },
          }),
      );
    return;
  }

  const { source, groupKey } = target;
  dispatch({
    type: "worksGroupBrowse",
    source,
    groupKey,
    event: { status: "started", append },
  });
  runtime
    .runPromise(
      ApiClient.use((client) =>
        client.corpus.listWorks({
          query: { source, group: groupKey, limit: 30, ...cursorQuery },
        }),
      ),
    )
    .then(
      (response) =>
        dispatch({
          type: "worksGroupBrowse",
          source,
          groupKey,
          event: {
            status: "succeeded",
            items: response.works,
            nextCursor: response.nextCursor,
            append,
          },
        }),
      () =>
        dispatch({
          type: "worksGroupBrowse",
          source,
          groupKey,
          event: { status: "failed", message: "Could not load works." },
        }),
    );
}

export interface CorpusLibraryScreenProps {
  readonly runtime: ApiRuntime;
}

export function CorpusLibraryScreen({ runtime }: CorpusLibraryScreenProps) {
  const [, setLocation] = useLocation();
  const [matchedBible, bibleParams] = useRoute(
    "/library/bible/:translation/:book/:chapter",
  );
  const [matchedUnit, unitParams] = useRoute(
    "/library/:source/:workId/:unitKey",
  );
  const [matchedWork, workParams] = useRoute("/library/:source/:workId");

  const [state, dispatch] = useReducer(
    corpusLibraryReducer,
    INITIAL_CORPUS_LIBRARY_STATE,
  );

  const searchAbortRef = useRef<AbortController | null>(null);
  const readerAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    runtime
      .runPromise(
        ApiClient.use((client) => client.corpus.sources()),
        { signal: controller.signal },
      )
      .then(
        (overview) => {
          dispatch({
            type: "bootstrapped",
            overview,
          });
        },
        () => {
          if (!controller.signal.aborted) {
            dispatch({
              type: "bootstrapFailed",
              message: "Could not load the corpus library.",
            });
          }
        },
      );
    return () => {
      controller.abort();
    };
  }, [runtime]);

  useEffect(() => {
    return () => {
      searchAbortRef.current?.abort();
      readerAbortRef.current?.abort();
    };
  }, []);

  const browseState = {
    expandedBranchIds: state.expandedBranchIds,
    bibleBooks: state.bibleBooks,
    bibleChaptersByBook: state.bibleChaptersByBook,
    workGroupsBySource: state.workGroupsBySource,
    worksByGroup: state.worksByGroup,
  };
  const browseStateRef = useRef(browseState);
  browseStateRef.current = browseState;

  const loadedWorkGroupCount = Object.values(state.workGroupsBySource).filter(
    (slice) => slice.hasLoaded,
  ).length;
  useEffect(() => {
    for (const target of resolveAutoBrowseTargets(browseStateRef.current)) {
      startBrowseFetch(runtime, dispatch, target);
    }
    // Only expanding a branch or completing a work-groups load (which may
    // flatten a single self-collection) can unlock a new initial browse fetch.
  }, [runtime, state.expandedBranchIds, loadedWorkGroupCount]);

  const availableTranslations = useMemo(
    () => extractBibleTranslations(state.overview),
    [state.overview],
  );

  // Refs keep loadScripture stable so the deep-link effect does not reload
  // when the overview arrives or the user changes translation.
  const [initialPreferredTranslation] = useState(readPreferredTranslation);
  const preferredTranslationRef = useRef(initialPreferredTranslation);
  const availableTranslationKeys = useMemo(
    () => availableTranslations.map((t) => t.key),
    [availableTranslations],
  );
  const availableTranslationKeysRef = useRef(availableTranslationKeys);
  useEffect(() => {
    availableTranslationKeysRef.current = availableTranslationKeys;
  }, [availableTranslationKeys]);

  const loadScripture = useCallback(
    (ref: string, translation?: string | null, updateUrl = true) => {
      readerAbortRef.current?.abort();
      const controller = new AbortController();
      readerAbortRef.current = controller;
      dispatch({ type: "readerLoading", clearOutline: true });

      const requested =
        translation ??
        resolveBibleTranslation(
          preferredTranslationRef.current,
          availableTranslationKeysRef.current,
        );

      runtime
        .runPromise(
          ApiClient.use((client) =>
            client.corpus.readScripture({
              query: {
                ref,
                ...(requested ? { translations: requested } : {}),
              },
            }),
          ),
          { signal: controller.signal },
        )
        .then(
          (fullResponse) => {
            const narrowed = narrowScriptureToOneTranslation(
              fullResponse,
              requested ?? preferredTranslationRef.current,
            );
            const response = narrowed.response;
            const effectiveTr =
              narrowed.translation ?? DEFAULT_BIBLE_TRANSLATION;
            dispatch({
              type: "readerLoaded",
              target: {
                kind: "scripture",
                ref: response.osisRef,
                translation: effectiveTr,
                response,
              },
            });
            if (updateUrl) {
              setLocation(
                buildLibraryScripturePath(
                  effectiveTr,
                  response.book,
                  response.startChapter,
                ),
              );
            }
          },
          () => {
            if (!controller.signal.aborted) {
              dispatch({
                type: "readerFailed",
                message: `Could not load Scripture passage "${ref}".`,
              });
            }
          },
        );
    },
    [runtime, setLocation],
  );

  const loadWorkUnit = useCallback(
    (
      source: CorpusSourceKey,
      workId: string,
      unitKey: string | null,
      updateUrl = true,
    ) => {
      readerAbortRef.current?.abort();
      const controller = new AbortController();
      readerAbortRef.current = controller;
      dispatch({ type: "readerLoading", clearOutline: false });

      runtime
        .runPromise(
          ApiClient.use((client) =>
            Effect.gen(function* () {
              const outline = yield* client.corpus.getWorkOutline({
                params: { source, workId },
              });
              const resolvedUnitKey =
                unitKey ?? outline.units[0]?.unitKey ?? null;
              if (!resolvedUnitKey) {
                return { outline, unit: null };
              }
              const unit = yield* client.corpus.readWorkUnit({
                params: { source, workId, unitKey: resolvedUnitKey },
              });
              return { outline, unit };
            }),
          ),
          { signal: controller.signal },
        )
        .then(
          ({ outline, unit }) => {
            if (unit) {
              dispatch({
                type: "readerLoaded",
                target: {
                  kind: "work-unit",
                  source,
                  workId,
                  unitKey: unit.unitKey,
                  response: unit,
                },
                outline: outline.units,
              });
              if (updateUrl) {
                setLocation(
                  buildLibraryWorkUnitPath(source, workId, unit.unitKey),
                );
              }
            } else {
              dispatch({
                type: "readerFailed",
                message: "This work has no readable sections yet.",
                outline: outline.units,
              });
            }
          },
          () => {
            if (!controller.signal.aborted) {
              dispatch({
                type: "readerFailed",
                message: "Could not load the requested work section.",
              });
            }
          },
        );
    },
    [runtime, setLocation],
  );

  const deepLinkKey = matchedBible
    ? JSON.stringify({
        bible: {
          translation: decodeRouteParam(bibleParams.translation),
          book: decodeRouteParam(bibleParams.book),
          chapter: decodeRouteParam(bibleParams.chapter),
        },
        unit: null,
        work: null,
      })
    : matchedUnit
      ? JSON.stringify({
          bible: null,
          unit: {
            source: decodeRouteParam(unitParams.source),
            workId: decodeRouteParam(unitParams.workId),
            unitKey: decodeRouteParam(unitParams.unitKey),
          },
          work: null,
        })
      : matchedWork
        ? JSON.stringify({
            bible: null,
            unit: null,
            work: {
              source: decodeRouteParam(workParams.source),
              workId: decodeRouteParam(workParams.workId),
            },
          })
        : "";

  useEffect(() => {
    if (!deepLinkKey) {
      return;
    }
    const deepLink = resolveLibraryDeepLink(JSON.parse(deepLinkKey));
    if (!deepLink) {
      return;
    }
    if (deepLink.kind === "scripture") {
      loadScripture(deepLink.ref, deepLink.translation, false);
    } else {
      loadWorkUnit(deepLink.source, deepLink.workId, deepLink.unitKey, false);
    }
  }, [deepLinkKey, loadScripture, loadWorkUnit]);

  const runSearch = useCallback(
    (options?: {
      readonly nextQuery?: string;
      readonly nextSources?: readonly CorpusSearchSourceKey[];
      readonly nextFacets?: Readonly<Record<string, string>>;
      readonly nextAuthor?: string;
      readonly nextMode?: CorpusSearchMode;
      readonly nextNotes?: CorpusNotesFilter;
      readonly cursor?: string | null;
      readonly append?: boolean;
    }) => {
      const effectiveQuery = (options?.nextQuery ?? state.query).trim();
      if (!effectiveQuery) {
        dispatch({ type: "searchCleared" });
        return;
      }

      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;

      const append = options?.append ?? false;
      dispatch({ type: "searchStarted", append });

      const payload = buildCorpusSearchPayload({
        query: effectiveQuery,
        selectedSources: options?.nextSources ?? state.selectedSources,
        selectedFacets: options?.nextFacets ?? state.selectedFacets,
        authorQuery: options?.nextAuthor ?? state.authorQuery,
        mode: options?.nextMode ?? state.mode,
        notesFilter: options?.nextNotes ?? state.notesFilter,
        overview: state.overview,
        ...(options?.cursor ? { cursor: options.cursor } : {}),
      });

      runtime
        .runPromise(
          ApiClient.use((client) => client.corpus.search({ payload })),
          { signal: controller.signal },
        )
        .then(
          (response) => {
            dispatch({ type: "searchSucceeded", response, append });
          },
          () => {
            if (!controller.signal.aborted) {
              dispatch({
                type: "searchFailed",
                message: "Could not search the corpus library.",
              });
            }
          },
        );
    },
    [state, runtime],
  );

  const facetGroups = useMemo(
    () =>
      buildLibraryFacetGroups(
        state.overview,
        state.selectedSources,
        state.searchResponse,
        state.selectedFacets,
      ),
    [
      state.overview,
      state.selectedSources,
      state.searchResponse,
      state.selectedFacets,
    ],
  );

  const readerDocument: CorpusReaderDocumentView | null = useMemo(() => {
    if (!state.readerTarget) {
      return null;
    }
    return state.readerTarget.kind === "scripture"
      ? mapScriptureToDocumentView(
          state.readerTarget.response,
          availableTranslations,
          state.readerTarget.translation,
        )
      : mapWorkUnitToDocumentView(state.readerTarget.response);
  }, [state.readerTarget, availableTranslations]);

  const browseTreeView = useMemo(
    () =>
      buildCorpusBrowseTree({
        overview: state.overview,
        expandedBranchIds: state.expandedBranchIds,
        bibleBooks: state.bibleBooks,
        bibleChaptersByBook: state.bibleChaptersByBook,
        workGroupsBySource: state.workGroupsBySource,
        worksByGroup: state.worksByGroup,
        readerTarget: state.readerTarget,
      }),
    [
      state.overview,
      state.expandedBranchIds,
      state.bibleBooks,
      state.bibleChaptersByBook,
      state.workGroupsBySource,
      state.worksByGroup,
      state.readerTarget,
    ],
  );

  const openAdjacent = useCallback(
    (direction: "prev" | "next") => {
      const next = resolveAdjacentTarget(state.readerTarget, direction);
      if (next?.kind === "scripture") {
        loadScripture(next.ref, next.translation);
      } else if (next?.kind === "work-unit") {
        loadWorkUnit(next.source, next.workId, next.unitKey);
      }
    },
    [state.readerTarget, loadScripture, loadWorkUnit],
  );

  const searchActions = useStableActions({
    setQuery: (nextQuery: string) =>
      dispatch({ type: "queryChanged", query: nextQuery }),
    submitSearch: (overrideQuery?: string) =>
      runSearch({ nextQuery: overrideQuery ?? state.query }),
    openQuickJump: (ref: string) => loadScripture(ref),
    toggleSource: (source: CorpusSearchSourceKey) => {
      const nextSources = toggleSourceInList(state.selectedSources, source);
      dispatch({ type: "sourceToggled", source });
      if (state.query.trim().length > 0) {
        runSearch({ nextSources });
      }
    },
    selectFacet: (groupKey: string, value: string | null) => {
      const nextFacets = updateFacetRecord(
        state.selectedFacets,
        groupKey,
        value,
      );
      dispatch({ type: "facetSelected", groupKey, value });
      if (state.query.trim().length > 0) {
        runSearch({ nextFacets });
      }
    },
    setAuthorQuery: (nextAuthor: string) =>
      dispatch({ type: "authorChanged", author: nextAuthor }),
    setMode: (nextMode: CorpusSearchMode) => {
      dispatch({ type: "modeChanged", mode: nextMode });
      if (state.query.trim().length > 0) {
        runSearch({ nextMode });
      }
    },
    setNotesFilter: (nextNotes: CorpusNotesFilter) => {
      dispatch({ type: "notesFilterChanged", notes: nextNotes });
      if (state.query.trim().length > 0) {
        runSearch({ nextNotes });
      }
    },
    clearFilters: () => {
      dispatch({ type: "filtersCleared" });
      if (state.query.trim().length > 0) {
        runSearch({
          nextSources: [],
          nextFacets: {},
          nextAuthor: "",
          nextMode: "any",
          nextNotes: "include",
        });
      }
    },
    openHit: (hit: CorpusSearchHitView) => {
      if (hit.source === "bible" && hit.ref) {
        loadScripture(hit.ref, state.selectedFacets.translation ?? null);
      } else {
        loadWorkUnit(hit.source, hit.workId, hit.unitKey);
      }
    },
    loadMore: () => {
      if (state.searchResponse?.nextCursor) {
        runSearch({ cursor: state.searchResponse.nextCursor, append: true });
      }
    },
  });

  const readerActions = useStableActions({
    selectOutlineItem: (unitKey: string) => {
      if (state.readerTarget?.kind === "work-unit") {
        loadWorkUnit(
          state.readerTarget.source,
          state.readerTarget.workId,
          unitKey,
        );
      }
    },
    selectTranslation: (translation: string) => {
      preferredTranslationRef.current = translation;
      writePreferredTranslation(translation);
      if (state.readerTarget?.kind === "scripture") {
        loadScripture(state.readerTarget.ref, translation);
      }
    },
    selectCrossReference: (refKey: string) => {
      loadScripture(
        refKey,
        state.readerTarget?.kind === "scripture"
          ? state.readerTarget.translation
          : null,
      );
    },
    selectCitingClassic: (itemKey: string) => {
      const parsed = parseCitingClassicKey(itemKey);
      if (parsed) {
        loadWorkUnit(parsed.source, parsed.workId, parsed.unitKey);
      }
    },
    goPrev: () => openAdjacent("prev"),
    goNext: () => openAdjacent("next"),
    openInSession: () => {
      if (!state.readerTarget) {
        return;
      }
      const payload = buildOpenCorpusWorkspacePayload(state.readerTarget);
      runtime
        .runPromise(
          ApiClient.use((client) =>
            Effect.gen(function* () {
              const listed = yield* client.sessions.list();
              const existingId = pickMostRecentSessionId(listed.sessions);
              const sessionId =
                existingId ??
                (yield* client.sessions.create({ payload: {} })).id;
              yield* client.sessions.openCorpusItem({
                params: { sessionId },
                payload,
              });
              return sessionId;
            }),
          ),
        )
        .then(
          (sessionId) => {
            setLocation(buildSessionPath(sessionId));
          },
          () => {
            toaster.create({
              title: "Could not open passage in session workspace.",
              type: "error",
            });
          },
        );
    },
  });

  const topLevelActions = useStableActions({
    toggleBrowseBranch: (branchId: string) => {
      dispatch({ type: "browseBranchToggled", branchId });
    },
    selectBrowseLeaf: (leafId: string) => {
      const parsed = parseBrowseLeafId(leafId);
      if (parsed.kind === "bible-chapter") {
        loadScripture(`${parsed.book}.${parsed.chapter}`);
      } else {
        loadWorkUnit(parsed.source, parsed.workId, null);
      }
    },
    loadMoreBrowseBranch: (branchId: string) => {
      for (const target of resolveManualBrowseTargets(branchId, true, state)) {
        startBrowseFetch(runtime, dispatch, target);
      }
    },
    retryBrowseBranch: (branchId: string) => {
      for (const target of resolveManualBrowseTargets(branchId, false, state)) {
        startBrowseFetch(runtime, dispatch, target);
      }
    },
    openSessions: () => setLocation("/sessions"),
    openJournals: () => setLocation("/journals"),
    openAdmin: () => setLocation("/admin"),
  });

  const actions: CorpusLibraryActions = useMemo(
    () => ({
      search: searchActions,
      reader: readerActions,
      ...topLevelActions,
    }),
    [searchActions, readerActions, topLevelActions],
  );

  const contract: CorpusLibraryContract = {
    browseTree: browseTreeView.nodes,
    activeBrowseLeafId: browseTreeView.activeLeafId,
    isBrowseLoading: state.isBootstrapping,
    search: {
      indexed: state.overview?.indexed ?? true,
      isLoading: state.isSearching,
      isLoadingMore: state.isLoadingMore,
      errorMessage: state.searchError,
      query: state.query,
      quickJumpRef: detectQuickJumpScriptureRef(state.query),
      sources: (state.overview?.sources ?? []).map((s) => ({
        key: s.key,
        name: s.name,
        description: s.description,
        passages: s.passages,
      })),
      selectedSources: state.selectedSources,
      facetGroups,
      authorQuery: state.authorQuery,
      mode: state.mode,
      notesFilter: state.notesFilter,
      retrievalUsed: state.searchResponse?.retrievalUsed ?? null,
      total: state.searchResponse?.total ?? 0,
      hits: state.hits,
      hasMore: Boolean(state.searchResponse?.nextCursor),
      hasSearched: state.hasSearched,
    },
    reader: {
      document: readerDocument,
      outline: mapOutlineNodes(state.outlineNodes),
      activeOutlineId:
        state.readerTarget?.kind === "work-unit"
          ? state.readerTarget.unitKey
          : null,
      isLoading: state.isLoadingReader,
      errorMessage: state.readerError,
      canOpenInSession: state.readerTarget !== null,
    },
  };

  return (
    <CorpusLibraryContext value={contract}>
      <CorpusLibraryActionsContext value={actions}>
        <CorpusLibraryFeature />
      </CorpusLibraryActionsContext>
    </CorpusLibraryContext>
  );
}
