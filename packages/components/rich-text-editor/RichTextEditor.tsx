import {
  Box,
  Button,
  defineStyle,
  Flex,
  HStack,
  Input,
  Stack,
  StackSeparator,
  Text,
} from "@chakra-ui/react";
import Placeholder from "@tiptap/extension-placeholder";
import {
  type Editor,
  EditorContent,
  useEditor,
  useEditorState,
} from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { type ReactNode, useEffect, useRef } from "react";
import prosemirrorStyles from "./prosemirror-styles.json" with { type: "json" };
import toolbarIcons from "./toolbar-icons.json" with { type: "json" };

const proseMirrorSheetCss = defineStyle(prosemirrorStyles);

function ToolbarIcon({ paths }: { readonly paths: ReadonlyArray<string> }) {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

interface ToolbarState {
  readonly isBold: boolean;
  readonly isItalic: boolean;
  readonly isH2: boolean;
  readonly isH3: boolean;
  readonly isBulletList: boolean;
  readonly isOrderedList: boolean;
  readonly isBlockquote: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

interface RichTextToolbarProps {
  readonly editor: Editor;
  readonly readOnly: boolean;
  readonly ariaLabel: string;
}

function RichTextToolbar({
  editor,
  readOnly,
  ariaLabel,
}: RichTextToolbarProps) {
  const state = useEditorState({
    editor,
    selector: ({ editor: current }): ToolbarState => ({
      isBold: current.isActive("bold"),
      isItalic: current.isActive("italic"),
      isH2: current.isActive("heading", { level: 2 }),
      isH3: current.isActive("heading", { level: 3 }),
      isBulletList: current.isActive("bulletList"),
      isOrderedList: current.isActive("orderedList"),
      isBlockquote: current.isActive("blockquote"),
      canUndo: current.can().chain().focus().undo().run(),
      canRedo: current.can().chain().focus().redo().run(),
    }),
  });

  const formatButtons = [
    {
      label: "Bold",
      active: state.isBold,
      paths: toolbarIcons.bold,
      onClick: () => editor.chain().focus().toggleBold().run(),
    },
    {
      label: "Italic",
      active: state.isItalic,
      paths: toolbarIcons.italic,
      onClick: () => editor.chain().focus().toggleItalic().run(),
    },
    {
      label: "Heading 2",
      active: state.isH2,
      paths: toolbarIcons.h2,
      onClick: () => editor.chain().focus().toggleHeading({ level: 2 }).run(),
    },
    {
      label: "Heading 3",
      active: state.isH3,
      paths: toolbarIcons.h3,
      onClick: () => editor.chain().focus().toggleHeading({ level: 3 }).run(),
    },
    {
      label: "Bullet list",
      active: state.isBulletList,
      paths: toolbarIcons.bulletList,
      onClick: () => editor.chain().focus().toggleBulletList().run(),
    },
    {
      label: "Numbered list",
      active: state.isOrderedList,
      paths: toolbarIcons.orderedList,
      onClick: () => editor.chain().focus().toggleOrderedList().run(),
    },
    {
      label: "Blockquote",
      active: state.isBlockquote,
      paths: toolbarIcons.blockquote,
      onClick: () => editor.chain().focus().toggleBlockquote().run(),
    },
  ] as const;

  return (
    <HStack
      role="toolbar"
      aria-label={ariaLabel}
      px="4"
      py="2"
      gap="1.5"
      flexWrap="wrap"
      borderBottomWidth="1px"
      borderColor="border.subtle"
      bg="bg.subtle"
      separator={<StackSeparator h="4" alignSelf="center" />}
    >
      <HStack gap="1" flexWrap="wrap">
        {formatButtons.map((btn) => (
          <Button
            key={btn.label}
            type="button"
            size="sm"
            minW="32px"
            minH="32px"
            px="2"
            variant={btn.active ? "subtle" : "ghost"}
            colorPalette={btn.active ? "ink" : "gray"}
            aria-label={btn.label}
            aria-pressed={btn.active}
            disabled={readOnly}
            onClick={btn.onClick}
          >
            <ToolbarIcon paths={btn.paths} />
          </Button>
        ))}
      </HStack>

      <HStack gap="1">
        <Button
          type="button"
          size="sm"
          minW="32px"
          minH="32px"
          px="2.5"
          variant="ghost"
          aria-label="Undo"
          disabled={readOnly || !state.canUndo}
          onClick={() => editor.chain().focus().undo().run()}
        >
          Undo
        </Button>
        <Button
          type="button"
          size="sm"
          minW="32px"
          minH="32px"
          px="2.5"
          variant="ghost"
          aria-label="Redo"
          disabled={readOnly || !state.canRedo}
          onClick={() => editor.chain().focus().redo().run()}
        >
          Redo
        </Button>
      </HStack>
    </HStack>
  );
}

export interface RichTextEditorProps {
  readonly documentId: string;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly contentHtml: string;
  readonly onTitleChange?: (nextTitle: string) => void;
  readonly onSubtitleChange?: (nextSubtitle: string) => void;
  readonly onContentChange?: (nextHtml: string) => void;
  readonly placeholder?: string;
  readonly subtitlePlaceholder?: string;
  readonly statusText?: string;
  readonly headerActions?: ReactNode;
  readonly readOnly?: boolean;
  readonly titleAriaLabel?: string;
  readonly subtitleAriaLabel?: string;
  readonly editorAriaLabel?: string;
  readonly toolbarAriaLabel?: string;
}

export function RichTextEditor({
  documentId,
  title,
  subtitle,
  contentHtml,
  onTitleChange,
  onSubtitleChange,
  onContentChange,
  placeholder = "Write notes, observations, or steps...",
  subtitlePlaceholder = "Add a subtitle (optional)...",
  statusText,
  headerActions,
  readOnly = false,
  titleAriaLabel = "Document title",
  subtitleAriaLabel = "Document subtitle",
  editorAriaLabel = "Document body",
  toolbarAriaLabel = "Text formatting",
}: RichTextEditorProps) {
  const showSubtitle = subtitle !== undefined || onSubtitleChange !== undefined;
  const lastDocIdRef = useRef(documentId);
  const lastEmittedHtmlRef = useRef(contentHtml);
  const onContentChangeRef = useRef(onContentChange);
  onContentChangeRef.current = onContentChange;

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: { openOnClick: false },
      }),
      Placeholder.configure({
        placeholder,
      }),
    ],
    content: contentHtml,
    editable: !readOnly,
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": editorAriaLabel,
      },
    },
    onUpdate: ({ editor: instance, transaction }) => {
      if (!transaction.docChanged) {
        return;
      }
      const nextHtml = instance.getHTML();
      lastEmittedHtmlRef.current = nextHtml;
      onContentChangeRef.current?.(nextHtml);
    },
  });

  useEffect(() => {
    editor.setEditable(!readOnly, false);
  }, [editor, readOnly]);

  useEffect(() => {
    if (documentId !== lastDocIdRef.current) {
      lastDocIdRef.current = documentId;
      lastEmittedHtmlRef.current = contentHtml;
      editor.commands.setContent(contentHtml, { emitUpdate: false });
      return;
    }

    if (
      contentHtml !== lastEmittedHtmlRef.current &&
      contentHtml !== editor.getHTML()
    ) {
      lastEmittedHtmlRef.current = contentHtml;
      editor.commands.setContent(contentHtml, { emitUpdate: false });
    }
  }, [editor, documentId, contentHtml]);

  return (
    <Flex
      direction="column"
      flex="1"
      minH="0"
      bg="bg.panel"
      borderWidth="1px"
      borderColor="border"
      rounded="md"
      overflow="hidden"
    >
      <Flex
        px="4"
        py="2.5"
        align="center"
        justify="space-between"
        gap="3"
        borderBottomWidth="1px"
        borderColor="border.subtle"
        bg="bg.panel"
      >
        <Stack gap="0.5" flex="1" minW="0">
          <Input
            value={title}
            aria-label={titleAriaLabel}
            readOnly={readOnly}
            variant="flushed"
            fontFamily="editorial"
            fontSize="lg"
            fontWeight="600"
            px="1"
            borderBottomColor="transparent"
            onChange={(event) => onTitleChange?.(event.target.value)}
          />
          {showSubtitle ? (
            <Input
              value={subtitle ?? ""}
              placeholder={subtitlePlaceholder}
              aria-label={subtitleAriaLabel}
              readOnly={readOnly}
              size="sm"
              minH="28px"
              variant="flushed"
              fontSize="sm"
              color="fg.muted"
              px="1"
              borderBottomColor="transparent"
              onChange={(event) => onSubtitleChange?.(event.target.value)}
            />
          ) : null}
        </Stack>

        {statusText || headerActions ? (
          <HStack gap="2.5" flexShrink={0} align="center">
            {statusText ? (
              <Text
                fontSize="xs"
                color="fg.muted"
                flexShrink={0}
                aria-live="polite"
              >
                {statusText}
              </Text>
            ) : null}
            {headerActions}
          </HStack>
        ) : null}
      </Flex>

      <RichTextToolbar
        editor={editor}
        readOnly={readOnly}
        ariaLabel={toolbarAriaLabel}
      />

      <Box css={proseMirrorSheetCss}>
        <EditorContent editor={editor} />
      </Box>
    </Flex>
  );
}
