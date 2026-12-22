import {
  Box,
  Button,
  DocumentGlyph,
  Flex,
  Heading,
  HStack,
  MarkdownContent,
  SendGlyph,
  Stack,
  StopGlyph,
  Text,
  Textarea,
} from "@tuke/components";
import { createContext, type FormEvent, use, useState } from "react";

export interface ConversationNoteChip {
  readonly id: string;
  readonly title: string;
}

export interface ConversationMessageItem {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly openedNotes: readonly ConversationNoteChip[];
  readonly isStreaming?: boolean;
}

export interface ConversationPaneContract {
  readonly sessionTitle: string;
  readonly messages: readonly ConversationMessageItem[];
  readonly isStreaming: boolean;
  readonly statusLabel: string | null;
  readonly errorMessage: string | null;
  readonly totalNoteCount: number;
  readonly isWorkspaceOpen: boolean;
}

export interface ConversationPaneActions {
  readonly sendMessage: (content: string) => void;
  readonly stopStreaming: () => void;
  readonly openWorkspaceNote: (noteId: string) => void;
  readonly toggleWorkspace: () => void;
}

export const ConversationPaneContext =
  createContext<ConversationPaneContract | null>(null);
export const ConversationPaneActionsContext =
  createContext<ConversationPaneActions | null>(null);

export function useConversationPane(): ConversationPaneContract {
  const value = use(ConversationPaneContext);
  if (value === null) {
    throw new Error(
      "useConversationPane must be used inside a <ConversationPaneContext> provider",
    );
  }
  return value;
}

export function useConversationPaneActions(): ConversationPaneActions {
  const value = use(ConversationPaneActionsContext);
  if (value === null) {
    throw new Error(
      "useConversationPaneActions must be used inside a <ConversationPaneActionsContext> provider",
    );
  }
  return value;
}

const STARTER_PROMPTS = [
  "Draft a study note on Psalm 23 stillness",
  "Help me reflect on John 15 abiding this week",
  "Outline a twenty-minute morning prayer rhythm",
] as const;

export function ConversationPaneWidget() {
  const {
    sessionTitle,
    messages,
    isStreaming,
    statusLabel,
    errorMessage,
    totalNoteCount,
    isWorkspaceOpen,
  } = useConversationPane();
  const { sendMessage, stopStreaming, openWorkspaceNote, toggleWorkspace } =
    useConversationPaneActions();
  const [draft, setDraft] = useState("");

  const submitDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed || isStreaming) {
      return;
    }
    setDraft("");
    sendMessage(trimmed);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    submitDraft();
  };

  return (
    <Flex direction="column" h="full" minH="0" bg="bg">
      <Flex
        px="5"
        py="3"
        align="center"
        justify="space-between"
        gap="3"
        borderBottomWidth="1px"
        borderColor="border.subtle"
      >
        <Heading as="h2" size="md" fontWeight="600" lineClamp={1}>
          {sessionTitle}
        </Heading>

        <Button
          type="button"
          size="sm"
          minH="34px"
          variant={isWorkspaceOpen ? "subtle" : "outline"}
          colorPalette={isWorkspaceOpen ? "ink" : "gray"}
          gap="1.5"
          flexShrink={0}
          onClick={toggleWorkspace}
        >
          <DocumentGlyph size={15} />
          {isWorkspaceOpen
            ? "Hide workspace"
            : totalNoteCount > 0
              ? `Open workspace (${totalNoteCount})`
              : "Open workspace"}
        </Button>
      </Flex>

      {errorMessage ? (
        <Box
          role="alert"
          mx="5"
          mt="3"
          px="3.5"
          py="2.5"
          rounded="md"
          borderWidth="1px"
          borderColor="red.500"
          bg="bg.subtle"
        >
          <Text fontSize="sm" color="fg">
            {errorMessage}
          </Text>
        </Box>
      ) : null}

      <Flex direction="column" flex="1" minH="0" overflowY="auto" px="5" py="5">
        <Stack gap="5" maxW="68ch" w="full" mx="auto">
          {messages.length === 0 ? (
            <Stack gap="4" py="6">
              <Stack gap="1.5">
                <Heading
                  as="h3"
                  size="md"
                  fontFamily="editorial"
                  fontWeight="600"
                >
                  Begin a study or reflection
                </Heading>
                <Text fontSize="sm" color="fg.muted" lineHeight="1.6">
                  Ask about a passage, work through a habit, or ask tuke to open
                  an editable note in the workspace beside this chat.
                </Text>
              </Stack>

              <Stack gap="2" align="flex-start">
                {STARTER_PROMPTS.map((prompt) => (
                  <Button
                    key={prompt}
                    type="button"
                    variant="outline"
                    size="sm"
                    minH="36px"
                    h="auto"
                    py="2"
                    px="3.5"
                    whiteSpace="normal"
                    textAlign="left"
                    disabled={isStreaming}
                    onClick={() => sendMessage(prompt)}
                  >
                    {prompt}
                  </Button>
                ))}
              </Stack>
            </Stack>
          ) : (
            messages.map((msg) => {
              const isUser = msg.role === "user";
              return (
                <Stack
                  key={msg.id}
                  gap="2"
                  align={isUser ? "flex-end" : "flex-start"}
                >
                  <Text fontSize="xs" fontWeight="600" color="fg.muted">
                    {isUser ? "You" : "tuke"}
                  </Text>

                  <Box
                    maxW={isUser ? "88%" : "full"}
                    px={isUser ? "4" : "0"}
                    py={isUser ? "2.5" : "0"}
                    rounded={isUser ? "lg" : "none"}
                    bg={isUser ? "bg.muted" : "transparent"}
                    borderWidth={isUser ? "1px" : "0"}
                    borderColor="border.subtle"
                  >
                    {msg.content ? (
                      <MarkdownContent content={msg.content} />
                    ) : msg.isStreaming ? (
                      <Text fontSize="sm" lineHeight="1.7" color="fg">
                        Preparing reply...
                      </Text>
                    ) : null}
                  </Box>

                  {msg.openedNotes.length > 0 ? (
                    <HStack gap="2" flexWrap="wrap" pt="1">
                      {msg.openedNotes.map((note) => (
                        <Button
                          key={note.id}
                          type="button"
                          size="sm"
                          minH="36px"
                          h="auto"
                          py="2"
                          maxW="full"
                          whiteSpace="normal"
                          textAlign="left"
                          variant="subtle"
                          colorPalette="ink"
                          gap="2"
                          onClick={() => openWorkspaceNote(note.id)}
                        >
                          <DocumentGlyph size={15} />
                          Open note: {note.title}
                        </Button>
                      ))}
                    </HStack>
                  ) : null}
                </Stack>
              );
            })
          )}

          {isStreaming && statusLabel ? (
            <Text
              fontSize="xs"
              color="fg.muted"
              fontStyle="italic"
              aria-live="polite"
            >
              {statusLabel}
            </Text>
          ) : null}
        </Stack>
      </Flex>

      <Box
        asChild
        px="5"
        py="3.5"
        borderTopWidth="1px"
        borderColor="border.subtle"
        bg="bg"
      >
        <form onSubmit={handleSubmit}>
          <HStack maxW="68ch" mx="auto" align="flex-end" gap="2.5">
            <Textarea
              value={draft}
              aria-label="Message tuke"
              placeholder="Ask a question or ask to draft a note..."
              rows={2}
              resize="none"
              bg="bg.panel"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  submitDraft();
                }
              }}
            />

            {isStreaming ? (
              <Button
                key="stop"
                type="button"
                minH="40px"
                px="4"
                variant="outline"
                gap="1.5"
                flexShrink={0}
                onClick={stopStreaming}
              >
                <StopGlyph size={14} />
                Stop
              </Button>
            ) : (
              <Button
                key="send"
                type="submit"
                minH="40px"
                px="4"
                colorPalette="ink"
                variant="solid"
                gap="1.5"
                flexShrink={0}
                disabled={draft.trim().length === 0}
              >
                <SendGlyph size={15} />
                Send
              </Button>
            )}
          </HStack>
        </form>
      </Box>
    </Flex>
  );
}
