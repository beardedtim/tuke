import {
  Box,
  Button,
  CloseGlyph,
  Drawer,
  Flex,
  Heading,
  HStack,
  Portal,
  SidebarGlyph,
  ThemeToggleButton,
  useStableActions,
} from "@tuke/components";
import {
  type ConversationMessageItem,
  ConversationPaneActionsContext,
  ConversationPaneContext,
  type ConversationPaneContract,
  ConversationPaneWidget,
  SessionHistoryActionsContext,
  SessionHistoryContext,
  type SessionHistoryContract,
  type SessionHistoryItem,
  SessionHistoryWidget,
  type WorkspaceNoteView,
  WorkspacePaneActionsContext,
  WorkspacePaneContext,
  type WorkspacePaneContract,
  WorkspacePaneWidget,
  type WorkspaceSaveState,
} from "@tuke/widgets";
import { createContext, use, useEffect, useState } from "react";

export interface AssistantDeskContract {
  readonly sessions: readonly SessionHistoryItem[];
  readonly activeSessionId: string | null;
  readonly activeSessionTitle: string;
  readonly isLoadingSessions: boolean;
  readonly isCreatingSession: boolean;
  readonly messages: readonly ConversationMessageItem[];
  readonly isStreaming: boolean;
  readonly streamStatusLabel: string | null;
  readonly errorMessage: string | null;
  readonly notes: readonly WorkspaceNoteView[];
  readonly activeNoteId: string | null;
  readonly isWorkspaceOpen: boolean;
  readonly noteSaveState: WorkspaceSaveState;
}

export interface AssistantDeskActions {
  readonly selectSession: (sessionId: string) => void;
  readonly createSession: () => void;
  readonly sendMessage: (content: string) => void;
  readonly stopStreaming: () => void;
  readonly openWorkspaceNote: (noteId: string) => void;
  readonly toggleWorkspace: () => void;
  readonly closeWorkspace: () => void;
  readonly createNote: () => void;
  readonly updateNoteTitle: (noteId: string, title: string) => void;
  readonly updateNoteContent: (noteId: string, contentHtml: string) => void;
  readonly openAdmin: () => void;
}

export const AssistantDeskContext = createContext<AssistantDeskContract | null>(
  null,
);
export const AssistantDeskActionsContext =
  createContext<AssistantDeskActions | null>(null);

export function useAssistantDesk(): AssistantDeskContract {
  const value = use(AssistantDeskContext);
  if (value === null) {
    throw new Error(
      "useAssistantDesk must be used inside an <AssistantDeskContext> provider",
    );
  }
  return value;
}

export function useAssistantDeskActions(): AssistantDeskActions {
  const value = use(AssistantDeskActionsContext);
  if (value === null) {
    throw new Error(
      "useAssistantDeskActions must be used inside an <AssistantDeskActionsContext> provider",
    );
  }
  return value;
}

function useIsDesktopViewport(): boolean {
  const [isDesktop, setIsDesktop] = useState(
    () => window.matchMedia("(min-width: 1024px)").matches,
  );

  useEffect(() => {
    const mediaQuery = window.matchMedia("(min-width: 1024px)");
    const update = () => setIsDesktop(mediaQuery.matches);
    update();
    mediaQuery.addEventListener("change", update);
    return () => {
      mediaQuery.removeEventListener("change", update);
    };
  }, []);

  return isDesktop;
}

interface BrandStatusBarProps {
  readonly leadingAction?: React.ReactNode;
}

function BrandStatusBar({ leadingAction }: BrandStatusBarProps) {
  return (
    <Flex
      as="header"
      px="3.5"
      py="3"
      align="center"
      justify="space-between"
      gap="2"
      borderBottomWidth="1px"
      borderColor="border.subtle"
      bg="bg.subtle"
    >
      <HStack gap="2.5" minW="0">
        {leadingAction}
        <Heading
          as="h1"
          size="md"
          fontFamily="editorial"
          fontWeight="600"
          letterSpacing="-0.01em"
        >
          tuke
        </Heading>
      </HStack>

      <ThemeToggleButton />
    </Flex>
  );
}

function AdminFooterBar({ onOpenAdmin }: { readonly onOpenAdmin: () => void }) {
  return (
    <Box
      px="3"
      py="2.5"
      borderTopWidth="1px"
      borderColor="border.subtle"
      bg="bg.subtle"
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        w="full"
        minH="34px"
        justifyContent="flex-start"
        color="fg.muted"
        onClick={onOpenAdmin}
      >
        System health
      </Button>
    </Box>
  );
}

export function AssistantDeskFeature() {
  const state = useAssistantDesk();
  const actions = useAssistantDeskActions();
  const isDesktop = useIsDesktopViewport();
  const [mobileHistoryOpen, setMobileHistoryOpen] = useState(false);
  const [mobileWorkspaceOpen, setMobileWorkspaceOpen] = useState(false);

  const historyState: SessionHistoryContract = {
    items: state.sessions,
    activeSessionId: state.activeSessionId,
    isLoading: state.isLoadingSessions,
    isCreating: state.isCreatingSession,
  };

  const historyActions = useStableActions({
    selectSession: (sessionId: string) => {
      actions.selectSession(sessionId);
      setMobileHistoryOpen(false);
    },
    createSession: () => {
      actions.createSession();
      setMobileHistoryOpen(false);
    },
  });

  const effectiveWorkspaceOpen = isDesktop
    ? state.isWorkspaceOpen
    : mobileWorkspaceOpen;

  const conversationState: ConversationPaneContract = {
    sessionTitle: state.activeSessionTitle,
    messages: state.messages,
    isStreaming: state.isStreaming,
    statusLabel: state.streamStatusLabel,
    errorMessage: state.errorMessage,
    totalNoteCount: state.notes.length,
    isWorkspaceOpen: effectiveWorkspaceOpen,
  };

  const conversationActions = useStableActions({
    sendMessage: (content: string) => actions.sendMessage(content),
    stopStreaming: () => actions.stopStreaming(),
    openWorkspaceNote: (noteId: string) => {
      actions.openWorkspaceNote(noteId);
      if (!isDesktop) {
        setMobileWorkspaceOpen(true);
      }
    },
    toggleWorkspace: () => {
      if (isDesktop) {
        actions.toggleWorkspace();
      } else {
        setMobileWorkspaceOpen((open) => !open);
      }
    },
  });

  const workspaceState: WorkspacePaneContract = {
    notes: state.notes,
    activeNoteId: state.activeNoteId,
    saveState: state.noteSaveState,
  };

  const workspaceActions = useStableActions({
    selectNote: (noteId: string) => actions.openWorkspaceNote(noteId),
    createNote: () => actions.createNote(),
    updateNoteTitle: (noteId: string, title: string) =>
      actions.updateNoteTitle(noteId, title),
    updateNoteContent: (noteId: string, contentHtml: string) =>
      actions.updateNoteContent(noteId, contentHtml),
    closeWorkspace: () => {
      if (isDesktop) {
        actions.closeWorkspace();
      } else {
        setMobileWorkspaceOpen(false);
      }
    },
  });

  const handleOpenAdmin = () => {
    setMobileHistoryOpen(false);
    actions.openAdmin();
  };

  return (
    <SessionHistoryContext value={historyState}>
      <SessionHistoryActionsContext value={historyActions}>
        <ConversationPaneContext value={conversationState}>
          <ConversationPaneActionsContext value={conversationActions}>
            <WorkspacePaneContext value={workspaceState}>
              <WorkspacePaneActionsContext value={workspaceActions}>
                {isDesktop ? (
                  <Flex h="100dvh" w="full" overflow="hidden" bg="bg">
                    <Flex
                      w="276px"
                      flexShrink={0}
                      direction="column"
                      borderInlineEndWidth="1px"
                      borderColor="border"
                      bg="bg.subtle"
                    >
                      <BrandStatusBar />
                      <Box flex="1" minH="0">
                        <SessionHistoryWidget />
                      </Box>
                      <AdminFooterBar onOpenAdmin={handleOpenAdmin} />
                    </Flex>

                    <Box as="main" flex="1" minW="0" h="full">
                      <ConversationPaneWidget />
                    </Box>

                    {state.isWorkspaceOpen ? (
                      <Box
                        w={{ lg: "430px", xl: "500px" }}
                        flexShrink={0}
                        h="full"
                        borderInlineStartWidth="1px"
                        borderColor="border"
                      >
                        <WorkspacePaneWidget />
                      </Box>
                    ) : null}
                  </Flex>
                ) : (
                  <Flex
                    direction="column"
                    h="100dvh"
                    w="full"
                    overflow="hidden"
                    bg="bg"
                  >
                    <BrandStatusBar
                      leadingAction={
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          minH="34px"
                          px="2.5"
                          gap="1.5"
                          onClick={() => setMobileHistoryOpen(true)}
                        >
                          <SidebarGlyph size={15} />
                          Sessions
                        </Button>
                      }
                    />

                    <Box as="main" flex="1" minH="0" w="full">
                      <ConversationPaneWidget />
                    </Box>

                    <Drawer.Root
                      open={mobileHistoryOpen}
                      onOpenChange={(details) =>
                        setMobileHistoryOpen(details.open)
                      }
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
                                <Drawer.Title fontSize="md">
                                  Sessions
                                </Drawer.Title>
                                <Drawer.CloseTrigger asChild>
                                  <Button
                                    type="button"
                                    size="sm"
                                    minW="34px"
                                    minH="34px"
                                    px="2"
                                    variant="ghost"
                                    aria-label="Close sessions"
                                  >
                                    <CloseGlyph size={16} />
                                  </Button>
                                </Drawer.CloseTrigger>
                              </Flex>
                            </Drawer.Header>
                            <Drawer.Body
                              p="0"
                              display="flex"
                              flexDirection="column"
                              minH="0"
                            >
                              <Box flex="1" minH="0">
                                <SessionHistoryWidget />
                              </Box>
                              <AdminFooterBar onOpenAdmin={handleOpenAdmin} />
                            </Drawer.Body>
                          </Drawer.Content>
                        </Drawer.Positioner>
                      </Portal>
                    </Drawer.Root>

                    <Drawer.Root
                      open={mobileWorkspaceOpen}
                      onOpenChange={(details) =>
                        setMobileWorkspaceOpen(details.open)
                      }
                      placement="end"
                      size="full"
                      lazyMount
                      unmountOnExit
                    >
                      <Portal>
                        <Drawer.Backdrop />
                        <Drawer.Positioner>
                          <Drawer.Content bg="bg.subtle">
                            <Drawer.Title srOnly>Workspace</Drawer.Title>
                            <Drawer.Body
                              p="0"
                              display="flex"
                              flexDirection="column"
                              minH="0"
                            >
                              <WorkspacePaneWidget />
                            </Drawer.Body>
                          </Drawer.Content>
                        </Drawer.Positioner>
                      </Portal>
                    </Drawer.Root>
                  </Flex>
                )}
              </WorkspacePaneActionsContext>
            </WorkspacePaneContext>
          </ConversationPaneActionsContext>
        </ConversationPaneContext>
      </SessionHistoryActionsContext>
    </SessionHistoryContext>
  );
}
