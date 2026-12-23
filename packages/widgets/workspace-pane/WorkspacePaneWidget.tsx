import {
  BookOpenGlyph,
  Box,
  Button,
  CloseGlyph,
  DocumentGlyph,
  Flex,
  Heading,
  HStack,
  PlusGlyph,
  ReadingArticle,
  type ReadingArticleBlock,
  type ReadingArticleQuote,
  type ReadingArticleReference,
  RichTextEditor,
  Stack,
  Text,
} from "@tuke/components";
import { createContext, use } from "react";

export interface WorkspaceNoteView {
  readonly id: string;
  readonly title: string;
  readonly contentHtml: string;
}

export interface WorkspaceDocumentTranslationOption {
  readonly key: string;
  readonly label: string;
}

export interface WorkspaceDocumentView {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly eyebrow?: string | undefined;
  readonly isLoading?: boolean | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly blocks: readonly ReadingArticleBlock[];
  readonly footnotes?: readonly string[] | undefined;
  readonly crossReferences?: readonly ReadingArticleReference[] | undefined;
  readonly citingClassics?: readonly ReadingArticleReference[] | undefined;
  readonly translations?:
    | readonly WorkspaceDocumentTranslationOption[]
    | undefined;
  readonly activeTranslation?: string | null | undefined;
  readonly prevLabel?: string | null | undefined;
  readonly nextLabel?: string | null | undefined;
}

export type WorkspaceTabItem =
  | ({ readonly kind: "note" } & WorkspaceNoteView)
  | ({ readonly kind: "document" } & WorkspaceDocumentView);

export type WorkspaceSaveState = "saved" | "saving" | "unsaved" | "error";

export interface WorkspacePaneContract {
  readonly items: readonly WorkspaceTabItem[];
  readonly activeItemId: string | null;
  readonly saveState: WorkspaceSaveState;
}

export interface WorkspaceDocumentActions {
  readonly selectDocumentTranslation?: (
    itemId: string,
    translation: string,
  ) => void;
  readonly navigateDocumentPrev?: (itemId: string) => void;
  readonly navigateDocumentNext?: (itemId: string) => void;
  readonly selectDocumentReference?: (itemId: string, refKey: string) => void;
}

export interface WorkspacePaneActions extends WorkspaceDocumentActions {
  readonly selectItem: (itemId: string) => void;
  readonly closeItem?: (itemId: string) => void;
  readonly createNote: () => void;
  readonly updateNoteTitle: (noteId: string, title: string) => void;
  readonly updateNoteContent: (noteId: string, contentHtml: string) => void;
  readonly quoteIntoNote?: (itemId: string, quote: ReadingArticleQuote) => void;
  readonly closeWorkspace: () => void;
}

export const WorkspacePaneContext = createContext<WorkspacePaneContract | null>(
  null,
);
export const WorkspacePaneActionsContext =
  createContext<WorkspacePaneActions | null>(null);

export function useWorkspacePane(): WorkspacePaneContract {
  const value = use(WorkspacePaneContext);
  if (value === null) {
    throw new Error(
      "useWorkspacePane must be used inside a <WorkspacePaneContext> provider",
    );
  }
  return value;
}

export function useWorkspacePaneActions(): WorkspacePaneActions {
  const value = use(WorkspacePaneActionsContext);
  if (value === null) {
    throw new Error(
      "useWorkspacePaneActions must be used inside a <WorkspacePaneActionsContext> provider",
    );
  }
  return value;
}

const SAVE_STATE_LABEL: Record<WorkspaceSaveState, string> = {
  saved: "Saved",
  saving: "Saving...",
  unsaved: "Editing...",
  error: "Save failed",
};

export function WorkspacePaneWidget() {
  const { items, activeItemId, saveState } = useWorkspacePane();
  const {
    selectItem,
    closeItem,
    createNote,
    updateNoteTitle,
    updateNoteContent,
    quoteIntoNote,
    selectDocumentTranslation,
    navigateDocumentPrev,
    navigateDocumentNext,
    selectDocumentReference,
    closeWorkspace,
  } = useWorkspacePaneActions();

  const activeItem =
    items.find((item) => item.id === activeItemId) ?? items[0] ?? null;

  const showTabBar = items.length > 0;

  return (
    <Flex
      as="aside"
      aria-label="Workspace"
      direction="column"
      h="full"
      minH="0"
      bg="bg.subtle"
    >
      <Flex
        px="4"
        py="2.5"
        align="center"
        justify="space-between"
        gap="2"
        borderBottomWidth="1px"
        borderColor="border"
      >
        <HStack gap="2">
          <DocumentGlyph size={16} />
          <Heading as="h2" size="sm" fontWeight="600">
            Workspace
          </Heading>
        </HStack>

        <HStack gap="1.5">
          <Button
            type="button"
            size="sm"
            minH="34px"
            variant="outline"
            gap="1.5"
            onClick={createNote}
          >
            <PlusGlyph size={14} />
            New note
          </Button>
          <Button
            type="button"
            size="sm"
            minW="34px"
            minH="34px"
            px="2"
            variant="ghost"
            aria-label="Close workspace"
            onClick={closeWorkspace}
          >
            <CloseGlyph size={16} />
          </Button>
        </HStack>
      </Flex>

      {showTabBar ? (
        <HStack
          px="3"
          py="2"
          gap="1.5"
          flexWrap="wrap"
          borderBottomWidth="1px"
          borderColor="border.subtle"
        >
          {items.map((item) => {
            const selected = activeItem?.id === item.id;
            const isDocument = item.kind === "document";
            return (
              <HStack
                key={item.id}
                gap="0"
                maxW="full"
                rounded="md"
                bg={selected ? "ink.subtle" : "transparent"}
                borderWidth="1px"
                borderColor={selected ? "ink.emphasized" : "border.subtle"}
              >
                <Button
                  type="button"
                  size="sm"
                  minH="34px"
                  h="auto"
                  py="1.5"
                  px="2.5"
                  gap="1.5"
                  maxW="220px"
                  whiteSpace="normal"
                  textAlign="left"
                  variant="ghost"
                  color={selected ? "ink.fg" : "fg"}
                  aria-pressed={selected}
                  onClick={() => selectItem(item.id)}
                >
                  {isDocument ? (
                    <BookOpenGlyph size={14} />
                  ) : (
                    <DocumentGlyph size={14} />
                  )}
                  <Text as="span" lineClamp={1}>
                    {item.title}
                  </Text>
                </Button>

                {closeItem ? (
                  <Button
                    type="button"
                    size="xs"
                    minW="28px"
                    minH="34px"
                    px="1.5"
                    variant="ghost"
                    color="fg.muted"
                    aria-label={`Remove ${item.title}`}
                    onClick={() => closeItem(item.id)}
                  >
                    <CloseGlyph size={12} />
                  </Button>
                ) : null}
              </HStack>
            );
          })}
        </HStack>
      ) : null}

      <Flex direction="column" flex="1" minH="0" p="3">
        {activeItem?.kind === "note" ? (
          <RichTextEditor
            documentId={activeItem.id}
            title={activeItem.title}
            contentHtml={activeItem.contentHtml}
            statusText={SAVE_STATE_LABEL[saveState]}
            titleAriaLabel="Note title"
            editorAriaLabel="Note body"
            toolbarAriaLabel="Note formatting"
            onTitleChange={(nextTitle) =>
              updateNoteTitle(activeItem.id, nextTitle)
            }
            onContentChange={(nextHtml) =>
              updateNoteContent(activeItem.id, nextHtml)
            }
          />
        ) : activeItem?.kind === "document" ? (
          <Box
            flex="1"
            minH="0"
            overflowY="auto"
            bg="bg.panel"
            borderWidth="1px"
            borderColor="border"
            rounded="md"
          >
            {activeItem.isLoading && activeItem.blocks.length === 0 ? (
              <Flex align="center" justify="center" p="6">
                <Text fontSize="sm" color="fg.muted">
                  Loading passage...
                </Text>
              </Flex>
            ) : activeItem.errorMessage && activeItem.blocks.length === 0 ? (
              <Box role="alert" p="4">
                <Text fontSize="sm" color="fg">
                  {activeItem.errorMessage}
                </Text>
              </Box>
            ) : (
              <ReadingArticle
                eyebrow={activeItem.eyebrow}
                title={activeItem.title}
                subtitle={activeItem.subtitle}
                headerControls={
                  activeItem.translations &&
                  activeItem.translations.length > 1 &&
                  selectDocumentTranslation ? (
                    <HStack
                      gap="1"
                      flexWrap="wrap"
                      role="group"
                      aria-label="Translations"
                    >
                      {activeItem.translations.map((tr) => (
                        <Button
                          key={tr.key}
                          type="button"
                          size="xs"
                          minH="34px"
                          px="2"
                          variant="outline"
                          aria-pressed={activeItem.activeTranslation === tr.key}
                          _pressed={{
                            bg: "ink.solid",
                            color: "ink.contrast",
                            borderColor: "ink.solid",
                          }}
                          onClick={() =>
                            selectDocumentTranslation(activeItem.id, tr.key)
                          }
                        >
                          {tr.label}
                        </Button>
                      ))}
                    </HStack>
                  ) : undefined
                }
                blocks={activeItem.blocks}
                footnotes={activeItem.footnotes}
                references={activeItem.crossReferences}
                referencesLabel="Cross-references"
                relatedItems={activeItem.citingClassics}
                relatedItemsLabel="Citing classics"
                prevLabel={activeItem.prevLabel}
                nextLabel={activeItem.nextLabel}
                onPrev={
                  activeItem.prevLabel && navigateDocumentPrev
                    ? () => navigateDocumentPrev(activeItem.id)
                    : undefined
                }
                onNext={
                  activeItem.nextLabel && navigateDocumentNext
                    ? () => navigateDocumentNext(activeItem.id)
                    : undefined
                }
                onSelectReference={
                  selectDocumentReference
                    ? (refKey) => selectDocumentReference(activeItem.id, refKey)
                    : undefined
                }
                onQuoteBlock={
                  quoteIntoNote
                    ? (quote) => quoteIntoNote(activeItem.id, quote)
                    : undefined
                }
                quoteButtonLabel="Quote into note"
              />
            )}
          </Box>
        ) : (
          <Box
            flex="1"
            display="flex"
            alignItems="center"
            justifyContent="center"
            p="6"
            bg="bg.panel"
            borderWidth="1px"
            borderColor="border"
            rounded="md"
          >
            <Stack gap="3" align="center" textAlign="center" maxW="sm">
              <Text fontSize="sm" color="fg.muted">
                No open notes or passages in this session yet. Ask tuke to draft
                a study note or create a blank sheet.
              </Text>
              <Button
                type="button"
                size="sm"
                minH="36px"
                colorPalette="ink"
                onClick={createNote}
              >
                Create note
              </Button>
            </Stack>
          </Box>
        )}
      </Flex>
    </Flex>
  );
}
