import { Box, Button, Flex, HStack, Stack, Text } from "@chakra-ui/react";

export interface FacetOption {
  readonly value: string;
  readonly label: string;
  readonly count?: number;
}

export interface FacetGroup {
  readonly key: string;
  readonly label: string;
  readonly options: readonly FacetOption[];
  readonly selectedValue: string | null;
}

export interface FacetFilterBarProps {
  readonly groups: readonly FacetGroup[];
  readonly onSelect: (groupKey: string, value: string | null) => void;
  readonly onClearAll?: () => void;
  readonly hasActiveFilters?: boolean;
  readonly clearAllLabel?: string;
}

export function FacetFilterBar({
  groups,
  onSelect,
  onClearAll,
  hasActiveFilters,
  clearAllLabel = "Clear filters",
}: FacetFilterBarProps) {
  const nonEmptyGroups = groups.filter((group) => group.options.length > 0);
  const anySelected =
    hasActiveFilters ?? groups.some((group) => group.selectedValue !== null);

  if (nonEmptyGroups.length === 0 && !anySelected) {
    return null;
  }

  return (
    <Stack gap="2.5">
      {nonEmptyGroups.map((group) => (
        <Box key={group.key}>
          <Text fontSize="xs" fontWeight="600" color="fg.muted" mb="1.5">
            {group.label}
          </Text>
          <HStack gap="1.5" flexWrap="wrap">
            {group.options.map((option) => {
              const selected = group.selectedValue === option.value;
              return (
                <Button
                  key={option.value}
                  type="button"
                  size="xs"
                  minH="34px"
                  px="2.5"
                  rounded="md"
                  variant={selected ? "solid" : "outline"}
                  colorPalette={selected ? "ink" : "gray"}
                  aria-pressed={selected}
                  onClick={() =>
                    onSelect(group.key, selected ? null : option.value)
                  }
                >
                  {option.label}
                  {option.count !== undefined ? ` (${option.count})` : ""}
                </Button>
              );
            })}
          </HStack>
        </Box>
      ))}

      {anySelected && onClearAll ? (
        <Flex justify="flex-start">
          <Button
            type="button"
            size="xs"
            minH="34px"
            variant="ghost"
            color="ink.fg"
            onClick={onClearAll}
          >
            {clearAllLabel}
          </Button>
        </Flex>
      ) : null}
    </Stack>
  );
}
