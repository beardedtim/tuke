import {
  Box,
  Button,
  Flex,
  Heading,
  HStack,
  NotebookGlyph,
  PlusGlyph,
  RichTextEditor,
  SidebarLayout,
  type SidebarNavItem,
  Stack,
  Text,
  TrashGlyph,
  useStableActions,
} from "@tuke/components";
import {
  JournalListActionsContext,
  JournalListContext,
  type JournalListContract,
  type JournalListItem,
  JournalListWidget,
  type WorkspaceSaveState,
} from "@tuke/widgets";
import { createContext, use, useState } from "react";

export interface ActiveJournalView {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string | null;
  readonly contentHtml: string;
  readonly updatedLabel: string;
}

export interface JournalsDeskContract {
  readonly journals: readonly JournalListItem[];
  readonly activeJournal: ActiveJournalView | null;
  readonly isLoading: boolean;
  readonly isCreating: boolean;
  readonly isDeleting: boolean;
  readonly saveState: WorkspaceSaveState;
  readonly errorMessage: string | null;
}

export interface JournalsDeskActions {
  readonly selectJournal: (journalId: string) => void;
  readonly createJournal: () => void;
  readonly updateJournalTitle: (journalId: string, title: string) => void;
  readonly updateJournalSubtitle: (journalId: string, subtitle: string) => void;
  readonly updateJournalContent: (
    journalId: string,
    contentHtml: string,
  ) => void;
  readonly deleteJournal: (journalId: string) => void;
  readonly openSessions: () => void;
  readonly openLibrary: () => void;
  readonly openAdmin: () => void;
}

export const JournalsDeskContext = createContext<JournalsDeskContract | null>(
  null,
);
export const JournalsDeskActionsContext =
  createContext<JournalsDeskActions | null>(null);

export function useJournalsDesk(): JournalsDeskContract {
  const value = use(JournalsDeskContext);
  if (value === null) {
    throw new Error(
      "useJournalsDesk must be used inside a <JournalsDeskContext> provider",
    );
  }
  return value;
}

export function useJournalsDeskActions(): JournalsDeskActions {
  const value = use(JournalsDeskActionsContext);
  if (value === null) {
    throw new Error(
      "useJournalsDeskActions must be used inside a <JournalsDeskActionsContext> provider",
    );
  }
  return value;
}

function describeSaveState(saveState: WorkspaceSaveState): string {
  switch (saveState) {
    case "saved":
      return "Saved";
    case "saving":
      return "Saving...";
    case "unsaved":
      return "Editing...";
    case "error":
      return "Save failed";
  }
}

export function JournalsDeskFeature() {
  const state = useJournalsDesk();
  const actions = useJournalsDeskActions();
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const listState: JournalListContract = {
    items: state.journals,
    activeJournalId: state.activeJournal?.id ?? null,
    isLoading: state.isLoading,
    isCreating: state.isCreating,
  };

  const listActions = useStableActions({
    selectJournal: (journalId: string) => {
      actions.selectJournal(journalId);
      setMobileSidebarOpen(false);
    },
    createJournal: () => {
      actions.createJournal();
      setMobileSidebarOpen(false);
    },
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
      isActive: true,
      onSelect: () => {},
    },
    {
      id: "library",
      label: "Library",
      isActive: false,
      onSelect: actions.openLibrary,
    },
  ];

  const active = state.activeJournal;

  return (
    <JournalListContext value={listState}>
      <JournalListActionsContext value={listActions}>
        <SidebarLayout
          navItems={navItems}
          mobileTriggerLabel="Journals"
          mobileDrawerTitle="Journals"
          mobileCloseLabel="Close journals"
          mobileSidebarOpen={mobileSidebarOpen}
          onMobileSidebarOpenChange={setMobileSidebarOpen}
          footerLabel="System health"
          onFooterAction={actions.openAdmin}
          sidebarContent={<JournalListWidget />}
        >
          <Flex direction="column" h="full" minH="0" bg="bg">
            <Flex
              px={{ base: "4", md: "6" }}
              py="3"
              align="center"
              justify="space-between"
              gap="3"
              borderBottomWidth="1px"
              borderColor="border.subtle"
            >
              <HStack gap="2">
                <NotebookGlyph size={16} />
                <Heading as="h2" size="md" fontWeight="600">
                  Journals
                </Heading>
              </HStack>

              {active?.updatedLabel ? (
                <Text fontSize="xs" color="fg.muted">
                  Updated {active.updatedLabel}
                </Text>
              ) : null}
            </Flex>

            {state.errorMessage ? (
              <Box
                role="alert"
                mx={{ base: "4", md: "6" }}
                mt="3"
                px="3.5"
                py="2.5"
                rounded="md"
                borderWidth="1px"
                borderColor="red.500"
                bg="bg.subtle"
              >
                <Text fontSize="sm" color="fg">
                  {state.errorMessage}
                </Text>
              </Box>
            ) : null}

            <Flex
              direction="column"
              flex="1"
              minH="0"
              w="full"
              maxW="860px"
              mx="auto"
              p={{ base: "3", md: "5" }}
            >
              {active ? (
                <RichTextEditor
                  documentId={active.id}
                  title={active.title}
                  subtitle={active.subtitle ?? ""}
                  contentHtml={active.contentHtml}
                  placeholder="Write reflections, prayers, or observations..."
                  subtitlePlaceholder="Add a subtitle (optional)..."
                  statusText={describeSaveState(state.saveState)}
                  titleAriaLabel="Journal title"
                  subtitleAriaLabel="Journal subtitle"
                  editorAriaLabel="Journal body"
                  toolbarAriaLabel="Journal formatting"
                  onTitleChange={(nextTitle) =>
                    actions.updateJournalTitle(active.id, nextTitle)
                  }
                  onSubtitleChange={(nextSubtitle) =>
                    actions.updateJournalSubtitle(active.id, nextSubtitle)
                  }
                  onContentChange={(nextHtml) =>
                    actions.updateJournalContent(active.id, nextHtml)
                  }
                  headerActions={
                    <Button
                      type="button"
                      size="sm"
                      minH="34px"
                      px="2.5"
                      variant="ghost"
                      colorPalette="red"
                      gap="1.5"
                      disabled={state.isDeleting}
                      onClick={() => actions.deleteJournal(active.id)}
                    >
                      <TrashGlyph size={14} />
                      Delete
                    </Button>
                  }
                />
              ) : state.isLoading ? (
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
                  <Text fontSize="sm" color="fg.muted">
                    Loading journal...
                  </Text>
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
                    <Heading
                      as="h3"
                      size="md"
                      fontFamily="editorial"
                      fontWeight="600"
                    >
                      Start a personal journal
                    </Heading>
                    <Text fontSize="sm" color="fg.muted" lineHeight="1.6">
                      Keep cross-session reflections, prayers, and rules of life
                      in one place.
                    </Text>
                    <Button
                      type="button"
                      size="sm"
                      minH="36px"
                      colorPalette="ink"
                      gap="1.5"
                      disabled={state.isCreating}
                      onClick={actions.createJournal}
                    >
                      <PlusGlyph size={15} />
                      Create journal
                    </Button>
                  </Stack>
                </Box>
              )}
            </Flex>
          </Flex>
        </SidebarLayout>
      </JournalListActionsContext>
    </JournalListContext>
  );
}
