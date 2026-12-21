import {
  Box,
  Button,
  CloseGlyph,
  DocumentGlyph,
  Flex,
  Heading,
  HStack,
  PlusGlyph,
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

export type WorkspaceSaveState = "saved" | "saving" | "unsaved" | "error";

export interface WorkspacePaneContract {
  readonly notes: readonly WorkspaceNoteView[];
  readonly activeNoteId: string | null;
  readonly saveState: WorkspaceSaveState;
}

export interface WorkspacePaneActions {
  readonly selectNote: (noteId: string) => void;
  readonly createNote: () => void;
  readonly updateNoteTitle: (noteId: string, title: string) => void;
  readonly updateNoteContent: (noteId: string, contentHtml: string) => void;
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
  const { notes, activeNoteId, saveState } = useWorkspacePane();
  const {
    selectNote,
    createNote,
    updateNoteTitle,
    updateNoteContent,
    closeWorkspace,
  } = useWorkspacePaneActions();

  const activeNote =
    notes.find((note) => note.id === activeNoteId) ?? notes[0] ?? null;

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

      {notes.length > 1 ? (
        <HStack
          px="3"
          py="2"
          gap="1.5"
          overflowX="auto"
          borderBottomWidth="1px"
          borderColor="border.subtle"
        >
          {notes.map((note) => {
            const selected = activeNote?.id === note.id;
            return (
              <Button
                key={note.id}
                type="button"
                size="sm"
                minH="34px"
                variant={selected ? "subtle" : "ghost"}
                colorPalette={selected ? "ink" : "gray"}
                aria-pressed={selected}
                flexShrink={0}
                onClick={() => selectNote(note.id)}
              >
                {note.title}
              </Button>
            );
          })}
        </HStack>
      ) : null}

      <Flex direction="column" flex="1" minH="0" p="3">
        {activeNote ? (
          <RichTextEditor
            documentId={activeNote.id}
            title={activeNote.title}
            contentHtml={activeNote.contentHtml}
            statusText={SAVE_STATE_LABEL[saveState]}
            titleAriaLabel="Note title"
            editorAriaLabel="Note body"
            toolbarAriaLabel="Note formatting"
            onTitleChange={(nextTitle) =>
              updateNoteTitle(activeNote.id, nextTitle)
            }
            onContentChange={(nextHtml) =>
              updateNoteContent(activeNote.id, nextHtml)
            }
          />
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
                No open notes in this session yet. Ask tuke to draft a study
                note or create a blank sheet.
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
