import {
  Flex,
  HStack,
  NotebookGlyph,
  SidebarItemButton,
  SidebarPrimaryButton,
  Stack,
  Text,
} from "@tuke/components";
import { createContext, use } from "react";

export interface JournalListItem {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string | null;
  readonly preview: string;
  readonly updatedLabel: string;
}

export interface JournalListContract {
  readonly items: readonly JournalListItem[];
  readonly activeJournalId: string | null;
  readonly isLoading: boolean;
  readonly isCreating: boolean;
}

export interface JournalListActions {
  readonly selectJournal: (journalId: string) => void;
  readonly createJournal: () => void;
}

export const JournalListContext = createContext<JournalListContract | null>(
  null,
);
export const JournalListActionsContext =
  createContext<JournalListActions | null>(null);

export function useJournalList(): JournalListContract {
  const value = use(JournalListContext);
  if (value === null) {
    throw new Error(
      "useJournalList must be used inside a <JournalListContext> provider",
    );
  }
  return value;
}

export function useJournalListActions(): JournalListActions {
  const value = use(JournalListActionsContext);
  if (value === null) {
    throw new Error(
      "useJournalListActions must be used inside a <JournalListActionsContext> provider",
    );
  }
  return value;
}

export function JournalListWidget() {
  const { items, activeJournalId, isLoading, isCreating } = useJournalList();
  const { selectJournal, createJournal } = useJournalListActions();

  return (
    <Flex direction="column" h="full" minH="0" gap="3">
      <SidebarPrimaryButton
        label="New journal"
        disabled={isCreating}
        onClick={createJournal}
      />

      <Flex
        as="nav"
        aria-label="Journals"
        direction="column"
        flex="1"
        minH="0"
        overflowY="auto"
        px="2"
        pb="3"
        gap="1"
      >
        <Text px="2" py="1" fontSize="xs" fontWeight="600" color="fg.muted">
          All journals
        </Text>

        {isLoading && items.length === 0 ? (
          <Text px="2" py="3" fontSize="sm" color="fg.muted">
            Loading journals...
          </Text>
        ) : items.length === 0 ? (
          <Text px="2" py="3" fontSize="sm" color="fg.muted">
            No journals yet. Create your first journal above.
          </Text>
        ) : (
          <Stack gap="1">
            {items.map((item) => {
              const isActive = item.id === activeJournalId;
              return (
                <SidebarItemButton
                  key={item.id}
                  isActive={isActive}
                  onClick={() => selectJournal(item.id)}
                >
                  <Stack gap="0.5" w="full" align="stretch">
                    <HStack justify="space-between" align="baseline" gap="2">
                      <HStack gap="1.5" minW="0" flex="1">
                        <NotebookGlyph size={14} />
                        <Text
                          fontFamily="editorial"
                          fontSize="sm"
                          fontWeight={isActive ? "600" : "500"}
                          lineClamp={1}
                        >
                          {item.title}
                        </Text>
                      </HStack>
                      <Text fontSize="xs" color="fg.muted" flexShrink={0}>
                        {item.updatedLabel}
                      </Text>
                    </HStack>

                    {item.subtitle ? (
                      <Text
                        fontSize="xs"
                        fontStyle="italic"
                        color={isActive ? "ink.fg" : "fg.muted"}
                        lineClamp={1}
                      >
                        {item.subtitle}
                      </Text>
                    ) : null}

                    <Text fontSize="xs" color="fg.muted" lineClamp={1}>
                      {item.preview || "No entries yet."}
                    </Text>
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
