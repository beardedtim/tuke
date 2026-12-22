import {
  Badge,
  Flex,
  HStack,
  SidebarItemButton,
  SidebarPrimaryButton,
  Stack,
  Text,
} from "@tuke/components";
import { createContext, use } from "react";

export interface SessionHistoryItem {
  readonly id: string;
  readonly title: string;
  readonly preview: string;
  readonly lastUsedLabel: string;
  readonly noteCount: number;
}

export interface SessionHistoryContract {
  readonly items: readonly SessionHistoryItem[];
  readonly activeSessionId: string | null;
  readonly isLoading: boolean;
  readonly isCreating: boolean;
}

export interface SessionHistoryActions {
  readonly selectSession: (sessionId: string) => void;
  readonly createSession: () => void;
}

export const SessionHistoryContext =
  createContext<SessionHistoryContract | null>(null);
export const SessionHistoryActionsContext =
  createContext<SessionHistoryActions | null>(null);

export function useSessionHistory(): SessionHistoryContract {
  const value = use(SessionHistoryContext);
  if (value === null) {
    throw new Error(
      "useSessionHistory must be used inside a <SessionHistoryContext> provider",
    );
  }
  return value;
}

export function useSessionHistoryActions(): SessionHistoryActions {
  const value = use(SessionHistoryActionsContext);
  if (value === null) {
    throw new Error(
      "useSessionHistoryActions must be used inside a <SessionHistoryActionsContext> provider",
    );
  }
  return value;
}

export function SessionHistoryWidget() {
  const { items, activeSessionId, isLoading, isCreating } = useSessionHistory();
  const { selectSession, createSession } = useSessionHistoryActions();

  return (
    <Flex direction="column" h="full" minH="0" gap="3">
      <SidebarPrimaryButton
        label="New session"
        disabled={isCreating}
        onClick={createSession}
      />

      <Flex
        as="nav"
        aria-label="Recent sessions"
        direction="column"
        flex="1"
        minH="0"
        overflowY="auto"
        px="2"
        pb="3"
        gap="1"
      >
        <Text px="2" py="1" fontSize="xs" fontWeight="600" color="fg.muted">
          Recent sessions
        </Text>

        {isLoading && items.length === 0 ? (
          <Text px="2" py="3" fontSize="sm" color="fg.muted">
            Loading sessions...
          </Text>
        ) : items.length === 0 ? (
          <Text px="2" py="3" fontSize="sm" color="fg.muted">
            No sessions yet. Start a new session above.
          </Text>
        ) : (
          <Stack gap="1">
            {items.map((item) => {
              const isActive = item.id === activeSessionId;
              return (
                <SidebarItemButton
                  key={item.id}
                  isActive={isActive}
                  onClick={() => selectSession(item.id)}
                >
                  <Stack gap="1" w="full" align="stretch">
                    <HStack justify="space-between" align="baseline" gap="2">
                      <Text
                        fontSize="sm"
                        fontWeight={isActive ? "600" : "500"}
                        lineClamp={1}
                      >
                        {item.title}
                      </Text>
                      <Text fontSize="xs" color="fg.muted" flexShrink={0}>
                        {item.lastUsedLabel}
                      </Text>
                    </HStack>

                    <HStack justify="space-between" align="center" gap="2">
                      <Text
                        fontSize="xs"
                        color="fg.muted"
                        lineClamp={1}
                        flex="1"
                      >
                        {item.preview}
                      </Text>
                      {item.noteCount > 0 ? (
                        <Badge
                          size="sm"
                          variant="subtle"
                          colorPalette="ink"
                          flexShrink={0}
                        >
                          {item.noteCount}{" "}
                          {item.noteCount === 1 ? "note" : "notes"}
                        </Badge>
                      ) : null}
                    </HStack>
                  </Stack>
                </SidebarItemButton>
              );
            })}
          </Stack>
        )}
      </Flex>
    </Flex>
  );
}
