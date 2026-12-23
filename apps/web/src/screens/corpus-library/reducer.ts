import type {
  CorpusNotesFilter,
  CorpusOverviewResponse,
  CorpusSearchMode,
  CorpusSearchResponse,
  CorpusWorkOutlineNode,
  CorpusWorkSummary,
} from "@tuke/api-contract";
import type {
  CorpusLibraryBrowseWork,
  CorpusSearchHitView,
  CorpusSearchSourceKey,
} from "@tuke/features";
import {
  type LibraryReaderTarget,
  toggleSourceInList,
  updateFacetRecord,
} from "./helpers";

export interface CorpusLibraryState {
  readonly overview: CorpusOverviewResponse | null;
  readonly browseWorks: readonly CorpusLibraryBrowseWork[];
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
  browseWorks: [],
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

export type CorpusLibraryAction =
  | {
      readonly type: "bootstrapped";
      readonly overview: CorpusOverviewResponse;
      readonly works: readonly CorpusWorkSummary[];
    }
  | { readonly type: "bootstrapFailed"; readonly message: string }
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

export function corpusLibraryReducer(
  state: CorpusLibraryState,
  action: CorpusLibraryAction,
): CorpusLibraryState {
  switch (action.type) {
    case "bootstrapped":
      return {
        ...state,
        overview: action.overview,
        browseWorks: action.works.map((w) => ({
          source: w.source,
          workId: w.workId,
          title: w.title,
          authorName: w.authorName,
          collectionName: w.collectionName,
        })),
      };
    case "bootstrapFailed":
      return { ...state, searchError: action.message };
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
    case "readerLoaded":
      return {
        ...state,
        readerTarget: action.target,
        isLoadingReader: false,
        ...(action.outline ? { outlineNodes: action.outline } : {}),
      };
    case "readerFailed":
      return {
        ...state,
        isLoadingReader: false,
        readerError: action.message,
        ...(action.outline ? { outlineNodes: action.outline } : {}),
      };
  }
}
