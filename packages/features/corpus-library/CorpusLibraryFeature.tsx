import {
  BookOpenGlyph,
  Box,
  Button,
  ChevronLeftGlyph,
  Flex,
  Heading,
  HStack,
  SidebarItemButton,
  SidebarLayout,
  type SidebarNavItem,
  Stack,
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

export interface CorpusLibraryBrowseWork {
  readonly source: CorpusSearchSourceKey;
  readonly workId: string;
  readonly title: string;
  readonly authorName: string;
  readonly collectionName: string;
}

export interface CorpusLibraryContract {
  readonly search: CorpusSearchContract;
  readonly reader: CorpusReaderContract;
  readonly browseWorks: readonly CorpusLibraryBrowseWork[];
  readonly activeWorkKey: string | null;
}

export interface CorpusLibraryActions {
  readonly search: CorpusSearchActions;
  readonly reader: CorpusReaderActions;
  readonly openWork: (source: CorpusSearchSourceKey, workId: string) => void;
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
      aria-label="Library works"
      direction="column"
      h="full"
      minH="0"
    >
      <Flex px="3.5" pt="3" pb="2" align="center" gap="2">
        <BookOpenGlyph size={15} />
        <Heading as="h2" size="xs" fontWeight="600" color="fg.muted">
          Works in library
        </Heading>
      </Flex>

      <Stack gap="1" px="2.5" pb="3" flex="1" minH="0" overflowY="auto">
        {state.browseWorks.length === 0 ? (
          <Text fontSize="xs" color="fg.muted" px="1.5" py="2">
            Search the library or choose a source to browse works.
          </Text>
        ) : (
          state.browseWorks.map((work) => {
            const key = `${work.source}:${work.workId}`;
            const active = state.activeWorkKey === key;
            return (
              <SidebarItemButton
                key={key}
                isActive={active}
                onClick={() => {
                  actions.openWork(work.source, work.workId);
                  setMobileSidebarOpen(false);
                  setMobileView("reader");
                }}
              >
                <Stack gap="0.5" minW="0">
                  <Text fontSize="sm" fontWeight="600" lineClamp={1}>
                    {work.title}
                  </Text>
                  <Text fontSize="xs" color="fg.muted" lineClamp={1}>
                    {work.authorName || work.collectionName}
                  </Text>
                </Stack>
              </SidebarItemButton>
            );
          })
        )}
      </Stack>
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
                  <Box
                    w={{ lg: "360px", xl: "420px" }}
                    flexShrink={0}
                    h="full"
                    minH="0"
                    borderInlineEndWidth="1px"
                    borderColor="border"
                  >
                    <CorpusSearchWidget />
                  </Box>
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
