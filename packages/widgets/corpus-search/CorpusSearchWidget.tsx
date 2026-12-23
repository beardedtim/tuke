import {
  Badge,
  BookOpenGlyph,
  Box,
  Button,
  FacetFilterBar,
  type FacetGroup,
  Flex,
  Heading,
  HStack,
  Input,
  SearchGlyph,
  Stack,
  Text,
} from "@tuke/components";
import {
  createContext,
  type FormEvent,
  type ReactNode,
  use,
  useState,
} from "react";

export type CorpusSearchSourceKey =
  | "ccel"
  | "bible"
  | "sefaria"
  | "pseudepigrapha";

export type CorpusSearchMode = "any" | "all" | "phrase";
export type CorpusSearchNotesFilter = "include" | "exclude" | "only";
export type CorpusSearchRetrievalUsed = "bm25" | "vector" | "hybrid";

export interface CorpusSearchSourceOption {
  readonly key: CorpusSearchSourceKey;
  readonly name: string;
  readonly description: string;
  readonly passages: number;
}

export interface CorpusSearchHitView {
  readonly id: string;
  readonly source: CorpusSearchSourceKey;
  readonly workId: string;
  readonly title: string;
  readonly where: string;
  readonly by: string;
  readonly eraLabel: string | null;
  readonly traditionLabels: readonly string[];
  readonly unitKey: string | null;
  readonly ref: string | null;
  readonly snippet: string;
  readonly alsoInCount: number;
}

export interface CorpusSearchContract {
  readonly indexed: boolean;
  readonly isLoading: boolean;
  readonly isLoadingMore: boolean;
  readonly errorMessage: string | null;
  readonly query: string;
  readonly quickJumpRef: string | null;
  readonly sources: readonly CorpusSearchSourceOption[];
  readonly selectedSources: readonly CorpusSearchSourceKey[];
  readonly facetGroups: readonly FacetGroup[];
  readonly authorQuery: string;
  readonly mode: CorpusSearchMode;
  readonly notesFilter: CorpusSearchNotesFilter;
  readonly retrievalUsed: CorpusSearchRetrievalUsed | null;
  readonly total: number;
  readonly hits: readonly CorpusSearchHitView[];
  readonly hasMore: boolean;
  readonly hasSearched: boolean;
}

export interface CorpusSearchActions {
  readonly setQuery: (query: string) => void;
  readonly submitSearch: (query?: string) => void;
  readonly openQuickJump: (ref: string) => void;
  readonly toggleSource: (source: CorpusSearchSourceKey) => void;
  readonly selectFacet: (groupKey: string, value: string | null) => void;
  readonly setAuthorQuery: (author: string) => void;
  readonly setMode: (mode: CorpusSearchMode) => void;
  readonly setNotesFilter: (notes: CorpusSearchNotesFilter) => void;
  readonly clearFilters: () => void;
  readonly openHit: (hit: CorpusSearchHitView) => void;
  readonly loadMore: () => void;
}

export const CorpusSearchContext = createContext<CorpusSearchContract | null>(
  null,
);
export const CorpusSearchActionsContext =
  createContext<CorpusSearchActions | null>(null);

export function useCorpusSearch(): CorpusSearchContract {
  const value = use(CorpusSearchContext);
  if (value === null) {
    throw new Error(
      "useCorpusSearch must be used inside a <CorpusSearchContext> provider",
    );
  }
  return value;
}

export function useCorpusSearchActions(): CorpusSearchActions {
  const value = use(CorpusSearchActionsContext);
  if (value === null) {
    throw new Error(
      "useCorpusSearchActions must be used inside a <CorpusSearchActionsContext> provider",
    );
  }
  return value;
}

const BOLD_TAG_SPLIT = /(<b>.*?<\/b>)/giu;
const BOLD_TAG_INNER = /^<b>(.*)<\/b>$/iu;

export function renderHighlightedSnippet(snippet: string): ReactNode[] {
  const parts = snippet.split(BOLD_TAG_SPLIT);
  return parts
    .filter((part) => part.length > 0)
    .map((part, idx) => {
      const match = BOLD_TAG_INNER.exec(part);
      if (match) {
        return (
          <Box
            key={`hl-${idx}`}
            as="mark"
            bg="ink.subtle"
            color="ink.fg"
            px="0.5"
            rounded="xs"
            fontWeight="600"
          >
            {match[1]}
          </Box>
        );
      }
      return <span key={`tx-${idx}`}>{part}</span>;
    });
}

const MODE_OPTIONS: ReadonlyArray<{
  readonly value: CorpusSearchMode;
  readonly label: string;
}> = [
  { value: "any", label: "Any words" },
  { value: "all", label: "All words" },
  { value: "phrase", label: "Exact phrase" },
];

const NOTES_OPTIONS: ReadonlyArray<{
  readonly value: CorpusSearchNotesFilter;
  readonly label: string;
}> = [
  { value: "include", label: "With footnotes" },
  { value: "exclude", label: "Text only" },
  { value: "only", label: "Footnotes only" },
];

const RETRIEVAL_LABEL: Record<CorpusSearchRetrievalUsed, string> = {
  hybrid: "Hybrid search",
  bm25: "Keyword search",
  vector: "Semantic search",
};

const TOGGLE_PILL_STYLE = {
  _pressed: {
    bg: "ink.solid",
    color: "ink.contrast",
    borderColor: "ink.solid",
  },
} as const;

const SUBTLE_TOGGLE_STYLE = {
  _pressed: {
    bg: "ink.subtle",
    color: "ink.fg",
  },
} as const;

export function CorpusSearchWidget() {
  const state = useCorpusSearch();
  const actions = useCorpusSearchActions();
  const [filtersOpen, setFiltersOpen] = useState(false);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    actions.submitSearch();
  };

  const activeFilterCount =
    state.selectedSources.length +
    (state.authorQuery.trim().length > 0 ? 1 : 0) +
    (state.mode !== "any" ? 1 : 0) +
    (state.notesFilter !== "include" ? 1 : 0) +
    state.facetGroups.filter((group) => group.selectedValue !== null).length;

  const hasAnyActiveFilter = activeFilterCount > 0;

  return (
    <Flex direction="column" h="full" minH="0" bg="bg">
      <Stack
        gap="3"
        p="4"
        borderBottomWidth="1px"
        borderColor="border.subtle"
        bg="bg.subtle"
      >
        <Box asChild>
          <form onSubmit={handleSubmit}>
            <HStack gap="2">
              <Input
                value={state.query}
                aria-label="Search library"
                placeholder="Search passages or jump to Rom 8:28-39..."
                bg="bg.panel"
                minH="38px"
                onChange={(event) => actions.setQuery(event.target.value)}
              />
              <Button
                type="submit"
                size="sm"
                minH="38px"
                px="3.5"
                colorPalette="ink"
                gap="1.5"
                disabled={state.isLoading}
              >
                <SearchGlyph size={15} />
                Search
              </Button>
            </HStack>
          </form>
        </Box>

        {state.quickJumpRef ? (
          <Flex
            align="center"
            justify="space-between"
            gap="2"
            px="3"
            py="2"
            rounded="md"
            bg="ink.subtle"
            borderWidth="1px"
            borderColor="ink.emphasized"
          >
            <Text fontSize="xs" fontWeight="600" color="ink.fg">
              Scripture reference: {state.quickJumpRef}
            </Text>
            <Button
              type="button"
              size="xs"
              minH="34px"
              colorPalette="ink"
              gap="1.5"
              onClick={() => actions.openQuickJump(state.quickJumpRef ?? "")}
            >
              <BookOpenGlyph size={14} />
              Open passage
            </Button>
          </Flex>
        ) : null}

        <Flex align="center" justify="space-between" gap="2" flexWrap="wrap">
          <Button
            type="button"
            size="xs"
            minH="34px"
            variant="outline"
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen((open) => !open)}
          >
            {activeFilterCount > 0
              ? `Filters (${activeFilterCount})`
              : "Filters"}
          </Button>

          {hasAnyActiveFilter ? (
            <Button
              type="button"
              size="xs"
              minH="34px"
              variant="ghost"
              color="ink.fg"
              onClick={actions.clearFilters}
            >
              Clear filters
            </Button>
          ) : null}
        </Flex>

        {filtersOpen ? (
          <Stack gap="2.5" maxH="40vh" overflowY="auto" pt="1">
            {state.sources.length > 0 ? (
              <HStack
                gap="1.5"
                flexWrap="wrap"
                role="group"
                aria-label="Sources"
              >
                {state.sources.map((src) => {
                  const selected = state.selectedSources.includes(src.key);
                  return (
                    <Button
                      key={src.key}
                      type="button"
                      size="xs"
                      minH="34px"
                      px="2.5"
                      variant="outline"
                      aria-pressed={selected}
                      {...TOGGLE_PILL_STYLE}
                      onClick={() => actions.toggleSource(src.key)}
                    >
                      {src.name}
                    </Button>
                  );
                })}
              </HStack>
            ) : null}

            <Input
              value={state.authorQuery}
              size="sm"
              minH="34px"
              bg="bg.panel"
              aria-label="Filter by author"
              placeholder="Filter by author (e.g. Augustine, Calvin)..."
              onChange={(event) => actions.setAuthorQuery(event.target.value)}
            />

            <HStack gap="1.5" flexWrap="wrap">
              {MODE_OPTIONS.map((opt) => (
                <Button
                  key={opt.value}
                  type="button"
                  size="xs"
                  minH="34px"
                  variant="ghost"
                  aria-pressed={state.mode === opt.value}
                  {...SUBTLE_TOGGLE_STYLE}
                  onClick={() => actions.setMode(opt.value)}
                >
                  {opt.label}
                </Button>
              ))}

              {NOTES_OPTIONS.map((opt) => (
                <Button
                  key={opt.value}
                  type="button"
                  size="xs"
                  minH="34px"
                  variant="ghost"
                  aria-pressed={state.notesFilter === opt.value}
                  {...SUBTLE_TOGGLE_STYLE}
                  onClick={() => actions.setNotesFilter(opt.value)}
                >
                  {opt.label}
                </Button>
              ))}
            </HStack>

            <FacetFilterBar
              groups={state.facetGroups}
              hasActiveFilters={false}
              onSelect={actions.selectFacet}
            />
          </Stack>
        ) : null}
      </Stack>

      <Flex direction="column" flex="1" minH="0" overflowY="auto" p="4">
        {!state.indexed ? (
          <Box
            p="5"
            rounded="md"
            bg="bg.panel"
            borderWidth="1px"
            borderColor="border"
          >
            <Stack gap="2">
              <Heading as="h3" size="sm" fontWeight="600">
                Corpus index not built yet
              </Heading>
              <Text fontSize="sm" color="fg.muted" lineHeight="1.6">
                Run{" "}
                <Box
                  as="code"
                  fontSize="xs"
                  px="1.5"
                  py="0.5"
                  bg="bg.muted"
                  rounded="xs"
                >
                  task corpus:index
                </Box>{" "}
                to index local texts for searching and reading.
              </Text>
            </Stack>
          </Box>
        ) : state.errorMessage ? (
          <Box
            role="alert"
            p="4"
            rounded="md"
            bg="bg.subtle"
            borderWidth="1px"
            borderColor="red.500"
          >
            <Text fontSize="sm" color="fg">
              {state.errorMessage}
            </Text>
          </Box>
        ) : state.isLoading && state.hits.length === 0 ? (
          <Text fontSize="sm" color="fg.muted" py="4">
            Searching library...
          </Text>
        ) : !state.hasSearched ? (
          <Stack gap="2" py="4">
            <Text fontSize="sm" color="fg.muted" lineHeight="1.6">
              Search across Scripture, Church Fathers, Jewish classics, and
              Second Temple texts, or enter a Scripture reference like Psalm 23
              to open it directly.
            </Text>
          </Stack>
        ) : state.hits.length === 0 ? (
          <Box
            p="5"
            rounded="md"
            bg="bg.panel"
            borderWidth="1px"
            borderColor="border"
          >
            <Stack gap="2">
              <Heading as="h3" size="sm" fontWeight="600">
                No matching passages
              </Heading>
              <Text fontSize="sm" color="fg.muted">
                Try broader search terms or clear active source and facet
                filters.
              </Text>
            </Stack>
          </Box>
        ) : (
          <Stack gap="3">
            <Flex
              align="center"
              justify="space-between"
              gap="2"
              flexWrap="wrap"
            >
              <Text fontSize="xs" color="fg.muted">
                {state.total} {state.total === 1 ? "passage" : "passages"}
              </Text>
              {state.retrievalUsed ? (
                <Badge size="sm" variant="subtle" colorPalette="ink">
                  {RETRIEVAL_LABEL[state.retrievalUsed]}
                </Badge>
              ) : null}
            </Flex>

            {state.hits.map((hit) => (
              <Box
                key={hit.id}
                p="3.5"
                rounded="md"
                bg="bg.panel"
                borderWidth="1px"
                borderColor="border"
              >
                <Stack gap="2">
                  <Flex align="flex-start" justify="space-between" gap="2">
                    <Stack gap="0.5" minW="0">
                      <Text
                        fontSize="sm"
                        fontWeight="600"
                        color="fg"
                        lineHeight="1.35"
                      >
                        {hit.where}
                      </Text>
                      {hit.by ? (
                        <Text fontSize="xs" color="fg.muted">
                          {hit.by}
                        </Text>
                      ) : null}
                    </Stack>

                    <Button
                      type="button"
                      size="xs"
                      minH="34px"
                      px="3"
                      variant="subtle"
                      colorPalette="ink"
                      flexShrink={0}
                      onClick={() => actions.openHit(hit)}
                    >
                      Read
                    </Button>
                  </Flex>

                  <HStack gap="1.5" flexWrap="wrap">
                    {hit.eraLabel ? (
                      <Badge size="sm" variant="outline">
                        {hit.eraLabel}
                      </Badge>
                    ) : null}
                    {hit.traditionLabels.map((tradition) => (
                      <Badge key={tradition} size="sm" variant="subtle">
                        {tradition}
                      </Badge>
                    ))}
                    {hit.alsoInCount > 0 ? (
                      <Badge size="sm" variant="subtle" colorPalette="gray">
                        +{hit.alsoInCount} other{" "}
                        {hit.alsoInCount === 1 ? "edition" : "editions"}
                      </Badge>
                    ) : null}
                  </HStack>

                  <Text
                    fontFamily="editorial"
                    fontSize="sm"
                    lineHeight="1.65"
                    color="fg"
                  >
                    {renderHighlightedSnippet(hit.snippet)}
                  </Text>
                </Stack>
              </Box>
            ))}

            {state.hasMore ? (
              <Button
                type="button"
                size="sm"
                minH="36px"
                variant="outline"
                disabled={state.isLoadingMore}
                onClick={actions.loadMore}
              >
                {state.isLoadingMore ? "Loading more..." : "Load more"}
              </Button>
            ) : null}
          </Stack>
        )}
      </Flex>
    </Flex>
  );
}
