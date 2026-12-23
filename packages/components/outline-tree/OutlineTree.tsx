import { Box, Button, Flex, HStack, Stack, Text } from "@chakra-ui/react";
import { type KeyboardEvent, useMemo, useRef, useState } from "react";
import { ChevronRightGlyph } from "../icons/Icons";

export interface OutlineTreeItem {
  readonly id: string;
  readonly parentId: string | null;
  readonly label: string;
  readonly depth: number;
  readonly badge?: string;
}

export interface OutlineTreeProps {
  readonly title?: string;
  readonly items: readonly OutlineTreeItem[];
  readonly activeItemId: string | null;
  readonly onSelectItem: (id: string) => void;
  readonly emptyLabel?: string;
}

export function OutlineTree({
  title = "Contents",
  items,
  activeItemId,
  onSelectItem,
  emptyLabel = "No sections available.",
}: OutlineTreeProps) {
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const containerRef = useRef<HTMLDivElement | null>(null);

  const parentSet = useMemo(() => {
    const parents = new Set<string>();
    for (const item of items) {
      if (item.parentId !== null) {
        parents.add(item.parentId);
      }
    }
    return parents;
  }, [items]);

  const itemById = useMemo(
    () => new Map(items.map((item) => [item.id, item])),
    [items],
  );

  const visibleItems = useMemo(() => {
    return items.filter((item) => {
      let currentParentId = item.parentId;
      while (currentParentId !== null) {
        if (collapsedIds.has(currentParentId)) {
          return false;
        }
        currentParentId = itemById.get(currentParentId)?.parentId ?? null;
      }
      return true;
    });
  }, [items, collapsedIds, itemById]);

  const toggleBranch = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
      return;
    }
    const buttons = Array.from(
      containerRef.current?.querySelectorAll<HTMLButtonElement>(
        'button[data-outline-item="true"]',
      ) ?? [],
    );
    if (buttons.length === 0) {
      return;
    }
    const currentIdx = buttons.indexOf(
      document.activeElement as HTMLButtonElement,
    );
    if (currentIdx === -1) {
      return;
    }
    event.preventDefault();
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const nextIdx = (currentIdx + delta + buttons.length) % buttons.length;
    buttons[nextIdx]?.focus();
  };

  return (
    <Box
      as="nav"
      aria-label={title}
      ref={containerRef}
      onKeyDown={handleKeyDown}
    >
      <Text fontSize="xs" fontWeight="600" color="fg.muted" px="3" py="2">
        {title}
      </Text>

      {visibleItems.length === 0 ? (
        <Text fontSize="xs" color="fg.muted" px="3" py="2">
          {emptyLabel}
        </Text>
      ) : (
        <Stack gap="0.5" px="2" pb="3">
          {visibleItems.map((item) => {
            const hasChildren = parentSet.has(item.id);
            const isCollapsed = collapsedIds.has(item.id);
            const isActive = item.id === activeItemId;
            const indent = Math.min(item.depth, 4) * 12;

            return (
              <Flex
                key={item.id}
                align="center"
                gap="1"
                style={{ paddingInlineStart: `${indent}px` }}
              >
                {hasChildren ? (
                  <Button
                    type="button"
                    size="xs"
                    minW="28px"
                    minH="34px"
                    px="1"
                    variant="ghost"
                    color="fg.muted"
                    aria-label={`Toggle ${item.label}`}
                    aria-expanded={!isCollapsed}
                    onClick={() => toggleBranch(item.id)}
                  >
                    <Box
                      display="inline-flex"
                      transform={isCollapsed ? "rotate(0deg)" : "rotate(90deg)"}
                      transition="transform 120ms ease"
                    >
                      <ChevronRightGlyph size={14} />
                    </Box>
                  </Button>
                ) : (
                  <Box w="28px" flexShrink={0} />
                )}

                <Button
                  type="button"
                  data-outline-item="true"
                  size="sm"
                  flex="1"
                  h="auto"
                  minH="34px"
                  py="1.5"
                  px="2.5"
                  variant="ghost"
                  justifyContent="space-between"
                  textAlign="left"
                  whiteSpace="normal"
                  rounded="sm"
                  bg={isActive ? "ink.subtle" : "transparent"}
                  color={isActive ? "ink.fg" : "fg"}
                  fontWeight={isActive ? "600" : "400"}
                  aria-current={isActive ? "true" : undefined}
                  onClick={() => onSelectItem(item.id)}
                >
                  <HStack gap="2" justify="space-between" w="full">
                    <Text fontSize="xs" lineHeight="1.4">
                      {item.label}
                    </Text>
                    {item.badge ? (
                      <Text
                        as="span"
                        fontSize="2xs"
                        color="fg.muted"
                        flexShrink={0}
                      >
                        {item.badge}
                      </Text>
                    ) : null}
                  </HStack>
                </Button>
              </Flex>
            );
          })}
        </Stack>
      )}
    </Box>
  );
}
