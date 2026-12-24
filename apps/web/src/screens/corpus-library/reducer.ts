import type {
  BibleBookSummary,
  BibleChapterSummary,
  CorpusNotesFilter,
  CorpusOverviewResponse,
  CorpusSearchMode,
  CorpusSearchResponse,
  CorpusWorkGroupSummary,
  CorpusWorkOutlineNode,
  CorpusWorkSourceKey,
  CorpusWorkSummary,
} from "@tuke/api-contract";
import type {
  CorpusSearchHitView,
  CorpusSearchSourceKey,
} from "@tuke/features";
import {
  type BrowsePageSlice,
  type CorpusBrowseSlices,
  EMPTY_BROWSE_SLICE,
  type LibraryReaderTarget,
  resolveActiveBrowseInfo,
  toggleSourceInList,
  updateFacetRecord,
  workGroupSliceKey,
} from "./helpers";

export interface CorpusLibraryState extends CorpusBrowseSlices {
  readonly overview: CorpusOverviewResponse | null;
  readonly isBootstrapping: boolean;
  readonly query: string;
  readonly selectedSources: readonly CorpusSearchSourceKey[];
  readonly selectedFacets: Readonly<Record<string, string>>;
  readonly authorQuery: string;
  readonly mode: CorpusSearchMode;
  readonly notesFilter: CorpusNotesFilter;
  readonly searchResponse: CorpusSearchResponse | null;
  readonly hits: readonly CorpusSearchHitView[];
  readonly hasSearched: boolean;
  readonly isSearching: boolean;
  readonly isLoadingMore: boolean;
  readonly searchError: string | null;
  readonly readerTarget: LibraryReaderTarget | null;
  readonly outlineNodes: readonly CorpusWorkOutlineNode[];
  readonly isLoadingReader: boolean;
  readonly readerError: string | null;
}

export const INITIAL_CORPUS_LIBRARY_STATE: CorpusLibraryState = {
  overview: null,
  isBootstrapping: true,
  expandedBranchIds: [],
  bibleBooks: EMPTY_BROWSE_SLICE,
  bibleChaptersByBook: {},
  workGroupsBySource: {},
  worksByGroup: {},
  query: "",
  selectedSources: [],
  selectedFacets: {},
  authorQuery: "",
  mode: "any",
  notesFilter: "include",
  searchResponse: null,
  hits: [],
  hasSearched: false,
  isSearching: false,
  isLoadingMore: false,
  searchError: null,
  readerTarget: null,
  outlineNodes: [],
  isLoadingReader: false,
  readerError: null,
};

type BrowseSliceEvent<T> =
  | { readonly status: "started"; readonly append: boolean }
  | {
      readonly status: "succeeded";
      readonly items: readonly T[];
      readonly nextCursor: string | null;
      readonly append: boolean;
    }
  | { readonly status: "failed"; readonly message: string };

export type CorpusLibraryAction =
  | {
      readonly type: "bootstrapped";
      readonly overview: CorpusOverviewResponse;
    }
  | { readonly type: "bootstrapFailed"; readonly message: string }
  | { readonly type: "browseBranchToggled"; readonly branchId: string }
  | {
      readonly type: "bibleBooksBrowse";
      readonly event: BrowseSliceEvent<BibleBookSummary>;
    }
  | {
      readonly type: "bibleChaptersBrowse";
      readonly book: string;
      readonly event: BrowseSliceEvent<BibleChapterSummary>;
    }
  | {
      readonly type: "workGroupsBrowse";
      readonly source: CorpusWorkSourceKey;
      readonly event: BrowseSliceEvent<CorpusWorkGroupSummary>;
    }
  | {
      readonly type: "worksGroupBrowse";
      readonly source: CorpusWorkSourceKey;
      readonly groupKey: string;
      readonly event: BrowseSliceEvent<CorpusWorkSummary>;
    }
  | { readonly type: "queryChanged"; readonly query: string }
  | { readonly type: "authorChanged"; readonly author: string }
  | { readonly type: "sourceToggled"; readonly source: CorpusSearchSourceKey }
  | {
      readonly type: "facetSelected";
      readonly groupKey: string;
      readonly value: string | null;
    }
  | { readonly type: "modeChanged"; readonly mode: CorpusSearchMode }
  | { readonly type: "notesFilterChanged"; readonly notes: CorpusNotesFilter }
  | { readonly type: "filtersCleared" }
  | { readonly type: "searchCleared" }
  | { readonly type: "searchStarted"; readonly append: boolean }
  | {
      readonly type: "searchSucceeded";
      readonly response: CorpusSearchResponse;
      readonly append: boolean;
    }
  | { readonly type: "searchFailed"; readonly message: string }
  | { readonly type: "readerLoading"; readonly clearOutline: boolean }
  | {
      readonly type: "readerLoaded";
      readonly target: LibraryReaderTarget;
      readonly outline?: readonly CorpusWorkOutlineNode[];
    }
  | {
      readonly type: "readerFailed";
      readonly message: string;
      readonly outline?: readonly CorpusWorkOutlineNode[];
    };

function reduceBrowsePageSlice<T>(
  current: BrowsePageSlice<T>,
  event: BrowseSliceEvent<T>,
  getKey: (item: T) => string,
): BrowsePageSlice<T> {
  if (event.status === "started") {
    return {
      ...current,
      errorMessage: null,
      ...(event.append ? { isLoadingMore: true } : { isLoading: true }),
    };
  }
  if (event.status === "failed") {
    return {
      ...current,
      isLoading: false,
      isLoadingMore: false,
      errorMessage: event.message,
    };
  }
  if (event.status !== "succeeded") {
    throw new Error(
      `Unknown browse event status: ${(event as { readonly status: string }).status}`,
    );
  }
  const nextItems = event.append
    ? [
        ...current.items,
        ...event.items.filter(
          (item) =>
            !current.items.some((prev) => getKey(prev) === getKey(item)),
        ),
      ]
    : [...event.items];
  return {
    items: nextItems,
    nextCursor: event.nextCursor,
    hasLoaded: true,
    isLoading: false,
    isLoadingMore: false,
    errorMessage: null,
  };
}

function mergeExpandedBranchIds(
  current: readonly string[],
  additions: readonly string[],
): readonly string[] {
  const missing = additions.filter((id) => !current.includes(id));
  return missing.length === 0 ? current : [...current, ...missing];
}

export function corpusLibraryReducer(
  state: CorpusLibraryState,
  action: CorpusLibraryAction,
): CorpusLibraryState {
  switch (action.type) {
    case "bootstrapped":
      return {
        ...state,
        overview: action.overview,
        isBootstrapping: false,
      };
    case "bootstrapFailed":
      return {
        ...state,
        isBootstrapping: false,
        searchError: action.message,
      };
    case "browseBranchToggled": {
      const nextExpanded = state.expandedBranchIds.includes(action.branchId)
        ? state.expandedBranchIds.filter((id) => id !== action.branchId)
        : [...state.expandedBranchIds, action.branchId];
      return { ...state, expandedBranchIds: nextExpanded };
    }
    case "bibleBooksBrowse":
      return {
        ...state,
        bibleBooks: reduceBrowsePageSlice(
          state.bibleBooks,
          action.event,
          (item) => item.book,
        ),
      };
    case "bibleChaptersBrowse":
      return {
        ...state,
        bibleChaptersByBook: {
          ...state.bibleChaptersByBook,
          [action.book]: reduceBrowsePageSlice(
            state.bibleChaptersByBook[action.book] ?? EMPTY_BROWSE_SLICE,
            action.event,
            (item) => String(item.chapter),
          ),
        },
      };
    case "workGroupsBrowse":
      return {
        ...state,
        workGroupsBySource: {
          ...state.workGroupsBySource,
          [action.source]: reduceBrowsePageSlice(
            state.workGroupsBySource[action.source] ?? EMPTY_BROWSE_SLICE,
            action.event,
            (item) => item.key,
          ),
        },
      };
    case "worksGroupBrowse": {
      const key = workGroupSliceKey(action.source, action.groupKey);
      return {
        ...state,
        worksByGroup: {
          ...state.worksByGroup,
          [key]: reduceBrowsePageSlice(
            state.worksByGroup[key] ?? EMPTY_BROWSE_SLICE,
            action.event,
            (item) => `${item.source}:${item.workId}`,
          ),
        },
      };
    }
    case "queryChanged":
      return { ...state, query: action.query };
    case "authorChanged":
      return { ...state, authorQuery: action.author };
    case "sourceToggled":
      return {
        ...state,
        selectedSources: toggleSourceInList(
          state.selectedSources,
          action.source,
        ),
      };
    case "facetSelected":
      return {
        ...state,
        selectedFacets: updateFacetRecord(
          state.selectedFacets,
          action.groupKey,
          action.value,
        ),
      };
    case "modeChanged":
      return { ...state, mode: action.mode };
    case "notesFilterChanged":
      return { ...state, notesFilter: action.notes };
    case "filtersCleared":
      return {
        ...state,
        selectedSources: [],
        selectedFacets: {},
        authorQuery: "",
        mode: "any",
        notesFilter: "include",
      };
    case "searchCleared":
      return {
        ...state,
        hasSearched: false,
        hits: [],
        searchResponse: null,
        searchError: null,
      };
    case "searchStarted":
      return {
        ...state,
        searchError: null,
        ...(action.append
          ? { isLoadingMore: true }
          : { isSearching: true, hasSearched: true }),
      };
    case "searchSucceeded": {
      const mappedHits: CorpusSearchHitView[] = action.response.hits.map(
        (h) => ({
          id: h.id,
          source: h.source,
          workId: h.workId,
          title: h.title,
          where: h.where,
          by: h.by,
          eraLabel: h.eraLabel,
          traditionLabels: h.traditionLabels,
          unitKey: h.unitKey,
          ref: h.ref,
          snippet: h.snippet,
          alsoInCount: h.alsoIn.length,
        }),
      );
      const nextHits = action.append
        ? [
            ...state.hits,
            ...mappedHits.filter(
              (item) => !state.hits.some((prev) => prev.id === item.id),
            ),
          ]
        : mappedHits;
      return {
        ...state,
        searchResponse: action.response,
        hits: nextHits,
        isSearching: false,
        isLoadingMore: false,
      };
    }
    case "searchFailed":
      return {
        ...state,
        isSearching: false,
        isLoadingMore: false,
        searchError: action.message,
      };
    case "readerLoading":
      return {
        ...state,
        isLoadingReader: true,
        readerError: null,
        ...(action.clearOutline ? { outlineNodes: [] } : {}),
      };
    case "readerLoaded": {
      const activeInfo = resolveActiveBrowseInfo(action.target);
      return {
        ...state,
        readerTarget: action.target,
        isLoadingReader: false,
        expandedBranchIds: mergeExpandedBranchIds(
          state.expandedBranchIds,
          activeInfo?.ancestorBranchIds ?? [],
        ),
        ...(action.outline ? { outlineNodes: action.outline } : {}),
      };
    }
    case "readerFailed":
      return {
        ...state,
        isLoadingReader: false,
        readerError: action.message,
        ...(action.outline ? { outlineNodes: action.outline } : {}),
      };
  }
}
