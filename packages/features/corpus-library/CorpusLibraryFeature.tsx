import {
  BookOpenGlyph,
  Box,
  BrowseTree,
  type BrowseTreeNode,
  Button,
  ChevronLeftGlyph,
  Flex,
  Heading,
  HStack,
  SearchGlyph,
  SidebarLayout,
  type SidebarNavItem,
  Text,
  useIsDesktopViewport,
  useStableActions,
} from "@tuke/components";
import {
  type CorpusReaderActions,
  CorpusReaderActionsContext,
  CorpusReaderContext,
  type CorpusReaderContract,
  CorpusReaderWidget,
  type CorpusSearchActions,
  CorpusSearchActionsContext,
  CorpusSearchContext,
  type CorpusSearchContract,
  type CorpusSearchHitView,
  type CorpusSearchSourceKey,
  CorpusSearchWidget,
} from "@tuke/widgets";
import { createContext, use, useEffect, useState } from "react";

export interface CorpusLibraryContract {
  readonly search: CorpusSearchContract;
  readonly reader: CorpusReaderContract;
  readonly browseTree: readonly BrowseTreeNode[];
  readonly activeBrowseLeafId?: string | null;
  readonly isBrowseLoading?: boolean | undefined;
}

export interface CorpusLibraryActions {
  readonly search: CorpusSearchActions;
  readonly reader: CorpusReaderActions;
  readonly toggleBrowseBranch: (branchId: string) => void;
  readonly selectBrowseLeaf: (leafId: string) => void;
  readonly loadMoreBrowseBranch: (branchId: string) => void;
  readonly retryBrowseBranch: (branchId: string) => void;
  readonly openSessions: () => void;
  readonly openJournals: () => void;
  readonly openAdmin: () => void;
}

export const CorpusLibraryContext = createContext<CorpusLibraryContract | null>(
  null,
);
export const CorpusLibraryActionsContext =
  createContext<CorpusLibraryActions | null>(null);

export function useCorpusLibrary(): CorpusLibraryContract {
  const value = use(CorpusLibraryContext);
  if (value === null) {
    throw new Error(
      "useCorpusLibrary must be used inside a <CorpusLibraryContext> provider",
    );
  }
  return value;
}

export function useCorpusLibraryActions(): CorpusLibraryActions {
  const value = use(CorpusLibraryActionsContext);
  if (value === null) {
    throw new Error(
      "useCorpusLibraryActions must be used inside a <CorpusLibraryActionsContext> provider",
    );
  }
  return value;
}

export function CorpusLibraryFeature() {
  const state = useCorpusLibrary();
  const actions = useCorpusLibraryActions();
  const isDesktop = useIsDesktopViewport();
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [searchCollapsed, setSearchCollapsed] = useState(false);
  const [mobileView, setMobileView] = useState<"search" | "reader">(() =>
    state.reader.document ? "reader" : "search",
  );

  const activeDocId = state.reader.document?.id ?? null;
  useEffect(() => {
    if (activeDocId) {
      setMobileView("reader");
    }
  }, [activeDocId]);

  const searchActions = useStableActions({
    setQuery: (query: string) => actions.search.setQuery(query),
    submitSearch: (query?: string) => actions.search.submitSearch(query),
    openQuickJump: (ref: string) => {
      actions.search.openQuickJump(ref);
      setMobileView("reader");
    },
    toggleSource: (source: CorpusSearchSourceKey) =>
      actions.search.toggleSource(source),
    selectFacet: (groupKey: string, value: string | null) =>
      actions.search.selectFacet(groupKey, value),
    setAuthorQuery: (author: string) => actions.search.setAuthorQuery(author),
    setMode: (mode: CorpusSearchContract["mode"]) =>
      actions.search.setMode(mode),
    setNotesFilter: (notes: CorpusSearchContract["notesFilter"]) =>
      actions.search.setNotesFilter(notes),
    clearFilters: () => actions.search.clearFilters(),
    openHit: (hit: CorpusSearchHitView) => {
      actions.search.openHit(hit);
      setMobileView("reader");
    },
    loadMore: () => actions.search.loadMore(),
  });

  const readerActions = useStableActions({
    selectOutlineItem: (id: string) => actions.reader.selectOutlineItem(id),
    selectTranslation: (translation: string) =>
      actions.reader.selectTranslation(translation),
    selectCrossReference: (refKey: string) =>
      actions.reader.selectCrossReference(refKey),
    selectCitingClassic: (itemKey: string) =>
      actions.reader.selectCitingClassic(itemKey),
    goPrev: () => actions.reader.goPrev(),
    goNext: () => actions.reader.goNext(),
    openInSession: () => actions.reader.openInSession?.(),
  });

  const navItems: readonly SidebarNavItem[] = [
    {
      id: "sessions",
      label: "Sessions",
      isActive: false,
      onSelect: actions.openSessions,
    },
    {
      id: "journals",
      label: "Journals",
      isActive: false,
      onSelect: actions.openJournals,
    },
    {
      id: "library",
      label: "Library",
      isActive: true,
      onSelect: () => {},
    },
  ];

  const sidebarContent = (
    <Flex
      as="aside"
      aria-label="Library collections"
      direction="column"
      h="full"
      minH="0"
    >
      <Flex px="3.5" pt="3" pb="2" align="center" gap="2">
        <BookOpenGlyph size={15} />
        <Heading as="h2" size="xs" fontWeight="600" color="fg.muted">
          Collections
        </Heading>
      </Flex>

      <Box px="2.5" pb="3" flex="1" minH="0" overflowY="auto">
        <BrowseTree
          ariaLabel="Collections"
          nodes={state.browseTree}
          activeLeafId={state.activeBrowseLeafId}
          isLoading={Boolean(state.isBrowseLoading)}
          loadingLabel="Loading..."
          emptyLabel="Search the library or choose a collection once indexed."
          emptyBranchLabel="No items in this collection."
          onToggleBranch={actions.toggleBrowseBranch}
          onSelectLeaf={(leafId) => {
            actions.selectBrowseLeaf(leafId);
            setMobileSidebarOpen(false);
            setMobileView("reader");
          }}
          onLoadMoreBranch={actions.loadMoreBrowseBranch}
          onRetryBranch={actions.retryBrowseBranch}
        />
      </Box>
    </Flex>
  );

  const showMobileReader =
    !isDesktop &&
    mobileView === "reader" &&
    (state.reader.document !== null || state.reader.isLoading);

  return (
    <CorpusSearchContext value={state.search}>
      <CorpusSearchActionsContext value={searchActions}>
        <CorpusReaderContext value={state.reader}>
          <CorpusReaderActionsContext value={readerActions}>
            <SidebarLayout
              navItems={navItems}
              mobileTriggerLabel="Library"
              mobileDrawerTitle="Library"
              mobileCloseLabel="Close library menu"
              mobileSidebarOpen={mobileSidebarOpen}
              onMobileSidebarOpenChange={setMobileSidebarOpen}
              footerLabel="System health"
              onFooterAction={actions.openAdmin}
              sidebarContent={sidebarContent}
            >
              {isDesktop ? (
                <Flex h="full" minH="0" w="full" bg="bg">
                  {searchCollapsed ? (
                    <Flex
                      w="48px"
                      flexShrink={0}
                      direction="column"
                      align="center"
                      py="2.5"
                      borderInlineEndWidth="1px"
                      borderColor="border"
                      bg="bg.subtle"
                    >
                      <Button
                        type="button"
                        size="sm"
                        minW="36px"
                        minH="36px"
                        px="0"
                        variant="ghost"
                        aria-label="Expand search"
                        aria-expanded={false}
                        onClick={() => setSearchCollapsed(false)}
                      >
                        <SearchGlyph size={15} />
                      </Button>
                    </Flex>
                  ) : (
                    <Flex
                      direction="column"
                      w="clamp(360px, 30vw, 420px)"
                      flexShrink={0}
                      h="full"
                      minH="0"
                      borderInlineEndWidth="1px"
                      borderColor="border"
                    >
                      <Flex
                        px="4"
                        py="2"
                        align="center"
                        justify="space-between"
                        gap="2"
                        borderBottomWidth="1px"
                        borderColor="border.subtle"
                        bg="bg.subtle"
                      >
                        <Text fontSize="xs" fontWeight="600" color="fg.muted">
                          Search
                        </Text>
                        <Button
                          type="button"
                          size="xs"
                          minH="32px"
                          variant="ghost"
                          gap="1"
                          aria-expanded={true}
                          onClick={() => setSearchCollapsed(true)}
                        >
                          <ChevronLeftGlyph size={14} />
                          Collapse search
                        </Button>
                      </Flex>
                      <Box flex="1" minH="0">
                        <CorpusSearchWidget />
                      </Box>
                    </Flex>
                  )}
                  <Box flex="1" minW="0" h="full" minH="0">
                    <CorpusReaderWidget />
                  </Box>
                </Flex>
              ) : showMobileReader ? (
                <Flex direction="column" h="full" minH="0" w="full" bg="bg">
                  <HStack
                    px="3"
                    py="2"
                    borderBottomWidth="1px"
                    borderColor="border.subtle"
                    bg="bg.subtle"
                    justify="space-between"
                  >
                    <Button
                      type="button"
                      size="sm"
                      minH="36px"
                      variant="ghost"
                      gap="1.5"
                      onClick={() => setMobileView("search")}
                    >
                      <ChevronLeftGlyph size={15} />
                      Back to search
                    </Button>
                  </HStack>
                  <Box flex="1" minH="0">
                    <CorpusReaderWidget />
                  </Box>
                </Flex>
              ) : (
                <Flex direction="column" h="full" minH="0" w="full" bg="bg">
                  {state.reader.document ? (
                    <HStack
                      px="3"
                      py="2"
                      borderBottomWidth="1px"
                      borderColor="border.subtle"
                      bg="bg.subtle"
                      justify="flex-end"
                    >
                      <Button
                        type="button"
                        size="sm"
                        minH="36px"
                        variant="subtle"
                        colorPalette="ink"
                        gap="1.5"
                        onClick={() => setMobileView("reader")}
                      >
                        <BookOpenGlyph size={14} />
                        Return to reader
                      </Button>
                    </HStack>
                  ) : null}
                  <Box flex="1" minH="0">
                    <CorpusSearchWidget />
                  </Box>
                </Flex>
              )}
            </SidebarLayout>
          </CorpusReaderActionsContext>
        </CorpusReaderContext>
      </CorpusSearchActionsContext>
    </CorpusSearchContext>
  );
}
