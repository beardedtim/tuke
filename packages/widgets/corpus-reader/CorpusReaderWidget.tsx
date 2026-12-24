import {
  BookOpenGlyph,
  Box,
  Button,
  CloseGlyph,
  Drawer,
  Flex,
  Heading,
  HStack,
  ListTreeGlyph,
  OutlineTree,
  type OutlineTreeItem,
  Portal,
  ReadingArticle,
  type ReadingArticleBlock,
  type ReadingArticleQuote,
  type ReadingArticleReference,
  Stack,
  Text,
  useIsDesktopViewport,
} from "@tuke/components";
import { createContext, use, useState } from "react";

export interface CorpusReaderTranslationOption {
  readonly key: string;
  readonly label: string;
}

export interface CorpusReaderDocumentView {
  readonly id: string;
  readonly eyebrow?: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly blocks: readonly ReadingArticleBlock[];
  readonly footnotes: readonly string[];
  readonly crossReferences: readonly ReadingArticleReference[];
  readonly citingClassics: readonly ReadingArticleReference[];
  readonly prevLabel: string | null;
  readonly nextLabel: string | null;
  readonly translations?: readonly CorpusReaderTranslationOption[];
  readonly activeTranslation?: string | null;
}

export interface CorpusReaderContract {
  readonly document: CorpusReaderDocumentView | null;
  readonly outline: readonly OutlineTreeItem[];
  readonly activeOutlineId: string | null;
  readonly isLoading: boolean;
  readonly errorMessage: string | null;
  readonly canOpenInSession?: boolean;
}

export interface CorpusReaderActions {
  readonly selectOutlineItem: (id: string) => void;
  readonly selectTranslation: (translation: string) => void;
  readonly selectCrossReference: (refKey: string) => void;
  readonly selectCitingClassic: (itemKey: string) => void;
  readonly goPrev: () => void;
  readonly goNext: () => void;
  readonly quoteBlock?: (quote: ReadingArticleQuote) => void;
  readonly openInSession?: () => void;
}

export const CorpusReaderContext = createContext<CorpusReaderContract | null>(
  null,
);
export const CorpusReaderActionsContext =
  createContext<CorpusReaderActions | null>(null);

export function useCorpusReader(): CorpusReaderContract {
  const value = use(CorpusReaderContext);
  if (value === null) {
    throw new Error(
      "useCorpusReader must be used inside a <CorpusReaderContext> provider",
    );
  }
  return value;
}

export function useCorpusReaderActions(): CorpusReaderActions {
  const value = use(CorpusReaderActionsContext);
  if (value === null) {
    throw new Error(
      "useCorpusReaderActions must be used inside a <CorpusReaderActionsContext> provider",
    );
  }
  return value;
}

export function CorpusReaderWidget() {
  const state = useCorpusReader();
  const actions = useCorpusReaderActions();
  const isDesktop = useIsDesktopViewport();
  const [outlineOpen, setOutlineOpen] = useState(false);

  const hasOutline = state.outline.length > 1;
  const doc = state.document;

  if (state.isLoading && !doc) {
    return (
      <Flex align="center" justify="center" h="full" p="6" bg="bg">
        <Text fontSize="sm" color="fg.muted">
          Loading passage...
        </Text>
      </Flex>
    );
  }

  if (state.errorMessage && !doc) {
    return (
      <Flex align="center" justify="center" h="full" p="6" bg="bg">
        <Box
          role="alert"
          p="4"
          rounded="md"
          bg="bg.subtle"
          borderWidth="1px"
          borderColor="red.500"
          maxW="md"
        >
          <Text fontSize="sm" color="fg">
            {state.errorMessage}
          </Text>
        </Box>
      </Flex>
    );
  }

  if (!doc) {
    return (
      <Flex align="center" justify="center" h="full" p="6" bg="bg">
        <Stack gap="2.5" align="center" textAlign="center" maxW="sm">
          <BookOpenGlyph size={24} />
          <Heading as="h2" size="md" fontFamily="editorial" fontWeight="600">
            Select a passage or work to read
          </Heading>
          <Text fontSize="sm" color="fg.muted" lineHeight="1.6">
            Search the library or choose a text to open it in the reader with
            footnotes, cross-references, and outline navigation.
          </Text>
        </Stack>
      </Flex>
    );
  }

  const headerControls = (
    <HStack gap="2" flexWrap="wrap" align="center">
      {!isDesktop && hasOutline ? (
        <Button
          type="button"
          size="xs"
          minH="34px"
          variant="outline"
          gap="1.5"
          onClick={() => setOutlineOpen(true)}
        >
          <ListTreeGlyph size={14} />
          Contents
        </Button>
      ) : null}

      {doc.translations && doc.translations.length > 1 ? (
        <HStack gap="1" flexWrap="wrap" role="group" aria-label="Translations">
          {doc.translations.map((tr) => {
            const active = doc.activeTranslation === tr.key;
            return (
              <Button
                key={tr.key}
                type="button"
                size="xs"
                minH="34px"
                px="2.5"
                variant={active ? "solid" : "outline"}
                colorPalette={active ? "ink" : "gray"}
                aria-pressed={active}
                onClick={() => actions.selectTranslation(tr.key)}
              >
                {tr.label}
              </Button>
            );
          })}
        </HStack>
      ) : null}

      {state.canOpenInSession && actions.openInSession ? (
        <Button
          type="button"
          size="xs"
          minH="34px"
          variant="subtle"
          colorPalette="ink"
          gap="1.5"
          onClick={actions.openInSession}
        >
          <BookOpenGlyph size={14} />
          Open in session workspace
        </Button>
      ) : null}
    </HStack>
  );

  return (
    <Flex h="full" minH="0" w="full" bg="bg">
      {isDesktop && hasOutline ? (
        <Box
          w="240px"
          flexShrink={0}
          h="full"
          overflowY="auto"
          borderInlineEndWidth="1px"
          borderColor="border.subtle"
          bg="bg.subtle"
          py="2"
        >
          <OutlineTree
            title="Contents"
            items={state.outline}
            activeItemId={state.activeOutlineId}
            onSelectItem={actions.selectOutlineItem}
          />
        </Box>
      ) : null}

      <Box flex="1" minW="0" h="full" overflowY="auto">
        {state.errorMessage ? (
          <Box
            role="alert"
            mx="4"
            mt="4"
            p="3"
            rounded="md"
            bg="bg.subtle"
            borderWidth="1px"
            borderColor="red.500"
          >
            <Text fontSize="sm" color="fg">
              {state.errorMessage}
            </Text>
          </Box>
        ) : null}

        <ReadingArticle
          eyebrow={doc.eyebrow}
          title={doc.title}
          subtitle={doc.subtitle}
          headerControls={headerControls}
          blocks={doc.blocks}
          footnotes={doc.footnotes}
          references={doc.crossReferences}
          referencesLabel="Cross-references"
          relatedItems={doc.citingClassics}
          relatedItemsLabel="Citing classics"
          prevLabel={doc.prevLabel}
          nextLabel={doc.nextLabel}
          onPrev={doc.prevLabel ? actions.goPrev : undefined}
          onNext={doc.nextLabel ? actions.goNext : undefined}
          onSelectReference={actions.selectCrossReference}
          onSelectRelatedItem={actions.selectCitingClassic}
          onQuoteBlock={actions.quoteBlock}
        />
      </Box>

      {!isDesktop && hasOutline ? (
        <Drawer.Root
          open={outlineOpen}
          onOpenChange={(details) => setOutlineOpen(details.open)}
          placement="start"
          lazyMount
          unmountOnExit
        >
          <Portal>
            <Drawer.Backdrop />
            <Drawer.Positioner>
              <Drawer.Content bg="bg.subtle">
                <Drawer.Header
                  px="4"
                  py="3"
                  borderBottomWidth="1px"
                  borderColor="border.subtle"
                >
                  <Flex align="center" justify="space-between">
                    <Drawer.Title fontSize="md">Contents</Drawer.Title>
                    <Drawer.CloseTrigger asChild>
                      <Button
                        type="button"
                        size="sm"
                        minW="34px"
                        minH="34px"
                        px="2"
                        variant="ghost"
                        aria-label="Close contents"
                      >
                        <CloseGlyph size={16} />
                      </Button>
                    </Drawer.CloseTrigger>
                  </Flex>
                </Drawer.Header>
                <Drawer.Body p="0" overflowY="auto">
                  <OutlineTree
                    title="Contents"
                    items={state.outline}
                    activeItemId={state.activeOutlineId}
                    onSelectItem={(id) => {
                      actions.selectOutlineItem(id);
                      setOutlineOpen(false);
                    }}
                  />
                </Drawer.Body>
              </Drawer.Content>
            </Drawer.Positioner>
          </Portal>
        </Drawer.Root>
      ) : null}
    </Flex>
  );
}
