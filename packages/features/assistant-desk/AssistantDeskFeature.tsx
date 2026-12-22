import {
  SidebarLayout,
  type SidebarNavItem,
  useIsDesktopViewport,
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
import { createContext, use, useState } from "react";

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
  readonly openJournals: () => void;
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

  const navItems: readonly SidebarNavItem[] = [
    {
      id: "sessions",
      label: "Sessions",
      isActive: true,
      onSelect: () => {},
    },
    {
      id: "journals",
      label: "Journals",
      isActive: false,
      onSelect: actions.openJournals,
    },
  ];

  return (
    <SessionHistoryContext value={historyState}>
      <SessionHistoryActionsContext value={historyActions}>
        <ConversationPaneContext value={conversationState}>
          <ConversationPaneActionsContext value={conversationActions}>
            <WorkspacePaneContext value={workspaceState}>
              <WorkspacePaneActionsContext value={workspaceActions}>
                <SidebarLayout
                  navItems={navItems}
                  mobileTriggerLabel="Sessions"
                  mobileDrawerTitle="Sessions"
                  mobileCloseLabel="Close sessions"
                  mobileSidebarOpen={mobileHistoryOpen}
                  onMobileSidebarOpenChange={setMobileHistoryOpen}
                  footerLabel="System health"
                  onFooterAction={actions.openAdmin}
                  sidebarContent={<SessionHistoryWidget />}
                  asideTitle="Workspace"
                  isAsideOpen={effectiveWorkspaceOpen}
                  onAsideOpenChange={setMobileWorkspaceOpen}
                  asideContent={<WorkspacePaneWidget />}
                >
                  <ConversationPaneWidget />
                </SidebarLayout>
              </WorkspacePaneActionsContext>
            </WorkspacePaneContext>
          </ConversationPaneActionsContext>
        </ConversationPaneContext>
      </SessionHistoryActionsContext>
    </SessionHistoryContext>
  );
}
