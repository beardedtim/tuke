import {
  Box,
  Button,
  Flex,
  Heading,
  HStack,
  Stack,
  Text,
} from "@chakra-ui/react";
import { type ReactNode, useState } from "react";
import {
  ChevronLeftGlyph,
  ChevronRightGlyph,
  QuoteGlyph,
} from "../icons/Icons";

export type ReadingArticleBlock =
  | {
      readonly kind: "heading";
      readonly level: number;
      readonly text: string;
    }
  | {
      readonly kind: "paragraph";
      readonly text: string;
      readonly refKey?: string;
      readonly label?: string;
      readonly noteRefs?: readonly number[];
    }
  | {
      readonly kind: "line-group";
      readonly lines: readonly string[];
      readonly refKey?: string;
      readonly label?: string;
      readonly accent?: boolean;
      readonly noteRefs?: readonly number[];
    }
  | {
      readonly kind: "blockquote";
      readonly text: string;
      readonly noteRefs?: readonly number[];
    }
  | {
      readonly kind: "list";
      readonly items: readonly string[];
    }
  | {
      readonly kind: "table";
      readonly rows: readonly (readonly string[])[];
    };

export interface ReadingArticleReference {
  readonly key: string;
  readonly label: string;
  readonly detail?: string;
}

export interface ReadingArticleQuote {
  readonly label: string;
  readonly text: string;
}

export interface ReadingArticleProps {
  readonly eyebrow?: string | undefined;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly headerControls?: ReactNode | undefined;
  readonly blocks: readonly ReadingArticleBlock[];
  readonly footnotes?: readonly string[] | undefined;
  readonly references?: readonly ReadingArticleReference[] | undefined;
  readonly referencesLabel?: string | undefined;
  readonly relatedItems?: readonly ReadingArticleReference[] | undefined;
  readonly relatedItemsLabel?: string | undefined;
  readonly prevLabel?: string | null | undefined;
  readonly nextLabel?: string | null | undefined;
  readonly onPrev?: (() => void) | undefined;
  readonly onNext?: (() => void) | undefined;
  readonly onSelectReference?: ((refKey: string) => void) | undefined;
  readonly onSelectRelatedItem?: ((itemKey: string) => void) | undefined;
  readonly onQuoteBlock?: ((quote: ReadingArticleQuote) => void) | undefined;
  readonly quoteButtonLabel?: string | undefined;
}

const HEADING_SIZE: Record<"h2" | "h3" | "h4", "lg" | "md" | "sm"> = {
  h2: "lg",
  h3: "md",
  h4: "sm",
};

function headingAs(level: number): "h2" | "h3" | "h4" {
  if (level <= 2) {
    return "h2";
  }
  if (level === 3) {
    return "h3";
  }
  return "h4";
}

interface FootnoteTriggersProps {
  readonly blockKey: string;
  readonly noteRefs: readonly number[];
  readonly footnotes: readonly string[];
  readonly openFootnotes: ReadonlySet<string>;
  readonly onToggle: (id: string) => void;
}

function FootnoteTriggers({
  blockKey,
  noteRefs,
  footnotes,
  openFootnotes,
  onToggle,
}: FootnoteTriggersProps) {
  const validRefs = noteRefs.filter(
    (num) => num >= 1 && num <= footnotes.length,
  );
  if (validRefs.length === 0) {
    return null;
  }

  return (
    <HStack
      as="span"
      display="inline-flex"
      gap="1"
      ms="1.5"
      verticalAlign="baseline"
    >
      {validRefs.map((num) => {
        const id = `${blockKey}-fn-${num}`;
        const isOpen = openFootnotes.has(id);
        return (
          <Button
            key={id}
            type="button"
            size="2xs"
            minW="22px"
            minH="22px"
            px="1.5"
            rounded="sm"
            variant={isOpen ? "solid" : "subtle"}
            colorPalette="ink"
            aria-expanded={isOpen}
            aria-label={`Footnote ${num}`}
            onClick={() => onToggle(id)}
          >
            {num}
          </Button>
        );
      })}
    </HStack>
  );
}

interface OpenFootnoteListProps {
  readonly blockKey: string;
  readonly noteRefs: readonly number[];
  readonly footnotes: readonly string[];
  readonly openFootnotes: ReadonlySet<string>;
}

function OpenFootnoteList({
  blockKey,
  noteRefs,
  footnotes,
  openFootnotes,
}: OpenFootnoteListProps) {
  const visible = noteRefs.filter((num) =>
    openFootnotes.has(`${blockKey}-fn-${num}`),
  );

  if (visible.length === 0) {
    return null;
  }

  return (
    <Stack
      gap="1.5"
      mt="2"
      p="3"
      rounded="md"
      bg="bg.subtle"
      borderWidth="1px"
      borderColor="border.subtle"
    >
      {visible.map((num) => (
        <Text key={num} fontSize="xs" color="fg.muted" lineHeight="1.6">
          <Text as="span" fontWeight="600" color="ink.fg" me="1.5">
            [{num}]
          </Text>
          {footnotes[num - 1]}
        </Text>
      ))}
    </Stack>
  );
}

export function ReadingArticle({
  eyebrow,
  title,
  subtitle,
  headerControls,
  blocks,
  footnotes = [],
  references = [],
  referencesLabel = "Related references",
  relatedItems = [],
  relatedItemsLabel = "Related items",
  prevLabel,
  nextLabel,
  onPrev,
  onNext,
  onSelectReference,
  onSelectRelatedItem,
  onQuoteBlock,
  quoteButtonLabel = "Quote",
}: ReadingArticleProps) {
  const [openFootnotes, setOpenFootnotes] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [referencesOpen, setReferencesOpen] = useState(false);

  const toggleFootnote = (id: string) => {
    setOpenFootnotes((prev) =>
      prev.has(id)
        ? new Set([...prev].filter((item) => item !== id))
        : new Set([...prev, id]),
    );
  };

  const renderInlineFootnotes = (
    blockKey: string,
    noteRefs: readonly number[] | undefined,
  ) =>
    noteRefs && noteRefs.length > 0 ? (
      <FootnoteTriggers
        blockKey={blockKey}
        noteRefs={noteRefs}
        footnotes={footnotes}
        openFootnotes={openFootnotes}
        onToggle={toggleFootnote}
      />
    ) : null;

  const renderQuotableBlock = (
    blockKey: string,
    quoteLabel: string,
    quoteText: string,
    noteRefs: readonly number[] | undefined,
    content: ReactNode,
  ) => (
    <>
      <Flex align="flex-start" justify="space-between" gap="3">
        {content}
        {onQuoteBlock ? (
          <Button
            type="button"
            size="xs"
            minH="34px"
            px="2"
            variant="ghost"
            color="fg.muted"
            flexShrink={0}
            aria-label={`${quoteButtonLabel} ${quoteLabel}`}
            onClick={() => onQuoteBlock({ label: quoteLabel, text: quoteText })}
          >
            <QuoteGlyph size={14} />
          </Button>
        ) : null}
      </Flex>

      {noteRefs && noteRefs.length > 0 ? (
        <OpenFootnoteList
          blockKey={blockKey}
          noteRefs={noteRefs}
          footnotes={footnotes}
          openFootnotes={openFootnotes}
        />
      ) : null}
    </>
  );

  const hasReferencesSection = references.length > 0 || relatedItems.length > 0;
  const hasFooterNav = Boolean((prevLabel && onPrev) || (nextLabel && onNext));

  return (
    <Box
      as="article"
      aria-label={title}
      w="full"
      maxW="68ch"
      mx="auto"
      px={{ base: "4", md: "6" }}
      py={{ base: "5", md: "7" }}
    >
      <Stack
        gap="2.5"
        pb="5"
        mb="6"
        borderBottomWidth="1px"
        borderColor="border.subtle"
      >
        {eyebrow ? (
          <Text fontSize="xs" fontWeight="600" color="ink.fg">
            {eyebrow}
          </Text>
        ) : null}

        <Heading
          as="h2"
          size="xl"
          fontFamily="editorial"
          fontWeight="600"
          lineHeight="1.25"
          letterSpacing="-0.01em"
        >
          {title}
        </Heading>

        {subtitle ? (
          <Text fontSize="sm" color="fg.muted" lineHeight="1.5">
            {subtitle}
          </Text>
        ) : null}

        {headerControls ? <Box pt="1.5">{headerControls}</Box> : null}
      </Stack>

      <Stack gap="4">
        {blocks.map((block, index) => {
          const blockKey = `block-${index}`;

          switch (block.kind) {
            case "heading": {
              const tag = headingAs(block.level);
              return (
                <Heading
                  key={blockKey}
                  as={tag}
                  size={HEADING_SIZE[tag]}
                  fontFamily="editorial"
                  fontWeight="600"
                  pt="3"
                  color="fg"
                >
                  {block.text}
                </Heading>
              );
            }

            case "paragraph": {
              const quoteLabel = block.label
                ? `${title}, ${block.label}`
                : title;
              return (
                <Box key={blockKey}>
                  {renderQuotableBlock(
                    blockKey,
                    quoteLabel,
                    block.text,
                    block.noteRefs,
                    <Text
                      flex="1"
                      fontFamily="editorial"
                      fontSize="md"
                      lineHeight="1.8"
                      color="fg"
                    >
                      {block.label ? (
                        <Text
                          as="span"
                          fontFamily="body"
                          fontSize="xs"
                          fontWeight="600"
                          color="ink.fg"
                          me="2"
                        >
                          {block.label}
                        </Text>
                      ) : null}
                      {block.text}
                      {renderInlineFootnotes(blockKey, block.noteRefs)}
                    </Text>,
                  )}
                </Box>
              );
            }

            case "line-group": {
              const quoteLabel = block.label
                ? `${title}, ${block.label}`
                : title;
              const joined = block.lines.join("\n");
              return (
                <Box
                  key={blockKey}
                  ps="4"
                  borderInlineStartWidth="2px"
                  borderColor={block.accent ? "ink.solid" : "border"}
                >
                  {renderQuotableBlock(
                    blockKey,
                    quoteLabel,
                    joined,
                    block.noteRefs,
                    <Stack gap="0.5" flex="1">
                      {block.lines.map((line, lineIdx) => (
                        <Text
                          key={`${blockKey}-line-${lineIdx}`}
                          fontFamily="editorial"
                          fontSize="md"
                          lineHeight="1.75"
                          color={block.accent ? "ink.fg" : "fg"}
                        >
                          {lineIdx === 0 && block.label ? (
                            <Text
                              as="span"
                              fontFamily="body"
                              fontSize="xs"
                              fontWeight="600"
                              color="ink.fg"
                              me="2"
                            >
                              {block.label}
                            </Text>
                          ) : null}
                          {line}
                          {lineIdx === block.lines.length - 1
                            ? renderInlineFootnotes(blockKey, block.noteRefs)
                            : null}
                        </Text>
                      ))}
                    </Stack>,
                  )}
                </Box>
              );
            }

            case "blockquote":
              return (
                <Box
                  key={blockKey}
                  as="blockquote"
                  ps="4"
                  py="1"
                  borderInlineStartWidth="2px"
                  borderColor="ink.emphasized"
                  bg="bg.subtle"
                  roundedEnd="md"
                >
                  {renderQuotableBlock(
                    blockKey,
                    title,
                    block.text,
                    block.noteRefs,
                    <Text
                      flex="1"
                      fontFamily="editorial"
                      fontStyle="italic"
                      fontSize="md"
                      lineHeight="1.75"
                      color="fg"
                    >
                      {block.text}
                      {renderInlineFootnotes(blockKey, block.noteRefs)}
                    </Text>,
                  )}
                </Box>
              );

            case "list":
              return (
                <Stack
                  key={blockKey}
                  as="ul"
                  gap="1.5"
                  ps="5"
                  listStyleType="disc"
                >
                  {block.items.map((item, itemIdx) => (
                    <Box
                      key={`${blockKey}-item-${itemIdx}`}
                      as="li"
                      fontFamily="editorial"
                      fontSize="md"
                      lineHeight="1.75"
                      color="fg"
                    >
                      {item}
                    </Box>
                  ))}
                </Stack>
              );

            case "table":
              return (
                <Box key={blockKey} overflowX="auto">
                  <Box
                    as="table"
                    w="full"
                    fontSize="sm"
                    borderWidth="1px"
                    borderColor="border"
                  >
                    <Box as="tbody">
                      {block.rows.map((row, rowIdx) => (
                        <Box
                          key={`${blockKey}-row-${rowIdx}`}
                          as="tr"
                          borderBottomWidth="1px"
                          borderColor="border.subtle"
                        >
                          {row.map((cell, cellIdx) => (
                            <Box
                              key={`${blockKey}-cell-${rowIdx}-${cellIdx}`}
                              as="td"
                              px="3"
                              py="2"
                              borderInlineEndWidth="1px"
                              borderColor="border.subtle"
                            >
                              {cell}
                            </Box>
                          ))}
                        </Box>
                      ))}
                    </Box>
                  </Box>
                </Box>
              );
          }
          return null;
        })}
      </Stack>

      {hasReferencesSection ? (
        <Box mt="8" pt="5" borderTopWidth="1px" borderColor="border.subtle">
          <Button
            type="button"
            size="sm"
            minH="36px"
            variant="outline"
            aria-expanded={referencesOpen}
            onClick={() => setReferencesOpen((open) => !open)}
          >
            {referencesLabel} ({references.length + relatedItems.length})
          </Button>

          {referencesOpen ? (
            <Stack gap="4" mt="4">
              {references.length > 0 ? (
                <Stack gap="2">
                  <Text fontSize="xs" fontWeight="600" color="fg.muted">
                    {referencesLabel}
                  </Text>
                  <HStack gap="2" flexWrap="wrap">
                    {references.map((ref) => (
                      <Button
                        key={ref.key}
                        type="button"
                        size="xs"
                        minH="34px"
                        variant="subtle"
                        colorPalette="ink"
                        onClick={() => onSelectReference?.(ref.key)}
                      >
                        {ref.label}
                        {ref.detail ? ` (${ref.detail})` : ""}
                      </Button>
                    ))}
                  </HStack>
                </Stack>
              ) : null}

              {relatedItems.length > 0 ? (
                <Stack gap="2">
                  <Text fontSize="xs" fontWeight="600" color="fg.muted">
                    {relatedItemsLabel}
                  </Text>
                  <Stack gap="1.5">
                    {relatedItems.map((item) => (
                      <Button
                        key={item.key}
                        type="button"
                        size="sm"
                        minH="36px"
                        h="auto"
                        py="2"
                        px="3"
                        variant="ghost"
                        justifyContent="flex-start"
                        textAlign="left"
                        whiteSpace="normal"
                        onClick={() => onSelectRelatedItem?.(item.key)}
                      >
                        <Stack gap="0.5">
                          <Text fontSize="sm" fontWeight="500" color="fg">
                            {item.label}
                          </Text>
                          {item.detail ? (
                            <Text fontSize="xs" color="fg.muted">
                              {item.detail}
                            </Text>
                          ) : null}
                        </Stack>
                      </Button>
                    ))}
                  </Stack>
                </Stack>
              ) : null}
            </Stack>
          ) : null}
        </Box>
      ) : null}

      {hasFooterNav ? (
        <Flex
          as="nav"
          aria-label="Section navigation"
          mt="8"
          pt="5"
          borderTopWidth="1px"
          borderColor="border.subtle"
          justify="space-between"
          gap="3"
          flexWrap="wrap"
        >
          {prevLabel && onPrev ? (
            <Button
              type="button"
              size="sm"
              minH="36px"
              variant="outline"
              gap="1.5"
              onClick={onPrev}
            >
              <ChevronLeftGlyph size={15} />
              {prevLabel}
            </Button>
          ) : (
            <Box />
          )}

          {nextLabel && onNext ? (
            <Button
              type="button"
              size="sm"
              minH="36px"
              variant="outline"
              gap="1.5"
              onClick={onNext}
            >
              {nextLabel}
              <ChevronRightGlyph size={15} />
            </Button>
          ) : null}
        </Flex>
      ) : null}
    </Box>
  );
}
