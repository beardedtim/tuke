import type {
  CorpusOverviewResponse,
  CorpusReadingBlock,
  CorpusWorkOutlineNode,
  CorpusWorkUnitResponse,
  ScriptureReadingResponse,
} from "@tuke/api-contract";
import type {
  OutlineTreeItem,
  ReadingArticleBlock,
  ReadingArticleQuote,
  ReadingArticleReference,
} from "@tuke/components";
import type { CorpusReaderDocumentView } from "@tuke/features";

const SCRIPTURE_REF_HINT =
  /^(?:[1-3]\s+)?[A-Za-z]{2,}(?:\s+[A-Za-z]+)?\s+\d+(?::\d+(?:[-–]\d+)?)?$/u;

export function extractBibleTranslations(
  overview: CorpusOverviewResponse | null,
): Array<{ readonly key: string; readonly label: string }> {
  const bibleSource = overview?.sources.find((s) => s.key === "bible");
  const trFilter = bibleSource?.filters.find((f) => f.key === "translation");
  return (trFilter?.values ?? []).map((v) => ({
    key: v.key,
    label: v.key,
  }));
}

export function detectQuickJumpScriptureRef(query: string): string | null {
  const trimmed = query.trim();
  if (trimmed.length < 3 || trimmed.length > 40) {
    return null;
  }
  return SCRIPTURE_REF_HINT.test(trimmed) ? trimmed : null;
}

function mapCorpusReadingBlock(block: CorpusReadingBlock): ReadingArticleBlock {
  switch (block.kind) {
    case "heading":
      return { kind: "heading", level: block.level, text: block.text };
    case "paragraph":
      return {
        kind: "paragraph",
        text: block.text,
        ...(block.ref ? { refKey: block.ref } : {}),
        ...(block.label ? { label: block.label } : {}),
        ...(block.noteRefs ? { noteRefs: block.noteRefs } : {}),
      };
    case "poetry":
      return {
        kind: "line-group",
        lines: block.lines,
        ...(block.ref ? { refKey: block.ref } : {}),
        ...(block.label ? { label: block.label } : {}),
        ...(block.wordsOfJesus !== undefined
          ? { accent: block.wordsOfJesus }
          : {}),
        ...(block.noteRefs ? { noteRefs: block.noteRefs } : {}),
      };
    case "blockquote":
      return {
        kind: "blockquote",
        text: block.text,
        ...(block.noteRefs ? { noteRefs: block.noteRefs } : {}),
      };
    case "list":
      return { kind: "list", items: block.items };
    case "table":
      return { kind: "table", rows: block.rows };
  }
}

export function mapScriptureToDocumentView(
  response: ScriptureReadingResponse,
  availableTranslations: readonly {
    readonly key: string;
    readonly label: string;
  }[],
  activeTranslation: string | null,
): CorpusReaderDocumentView {
  const blocks: ReadingArticleBlock[] = [];
  const footnotes: string[] = [];
  const seenHeadings = new Set<string>();

  for (const verse of response.verses) {
    const footnoteOffset = footnotes.length;
    footnotes.push(...verse.footnotes);

    if (verse.heading && !seenHeadings.has(verse.heading)) {
      seenHeadings.add(verse.heading);
      blocks.push({ kind: "heading", level: 3, text: verse.heading });
    }

    if (verse.blocks.length > 0) {
      for (const b of verse.blocks) {
        const mapped = mapCorpusReadingBlock(b);
        if (
          footnoteOffset > 0 &&
          "noteRefs" in mapped &&
          mapped.noteRefs &&
          mapped.noteRefs.length > 0
        ) {
          blocks.push({
            ...mapped,
            noteRefs: mapped.noteRefs.map((n) => n + footnoteOffset),
          });
        } else {
          blocks.push(mapped);
        }
      }
    } else {
      blocks.push({
        kind: "paragraph",
        label: verse.label,
        refKey: verse.ref,
        text: verse.text,
        ...(verse.footnotes.length > 0
          ? {
              noteRefs: verse.footnotes.map(
                (_, idx) => footnoteOffset + idx + 1,
              ),
            }
          : {}),
      });
    }
  }

  const primaryTranslationName =
    response.verses[0]?.translationName ?? activeTranslation ?? "Scripture";
  const effectiveTranslation =
    activeTranslation ?? response.verses[0]?.translation ?? null;

  const crossReferences: ReadingArticleReference[] =
    response.crossReferences.map((xref) => ({
      key: xref.toRef,
      label: xref.toRef,
      ...(xref.votes > 0 ? { detail: `${xref.votes}` } : {}),
    }));

  const citingClassics: ReadingArticleReference[] = response.citingClassics.map(
    (entry) => ({
      key: `ccel:${entry.workId}:${entry.unitKey}`,
      label: entry.title,
      detail: `${entry.authorName} (${entry.rawCitation})`,
    }),
  );

  return {
    id: `scripture:${response.osisRef}:${effectiveTranslation ?? "default"}`,
    eyebrow: "Scripture",
    title: response.displayLabel,
    subtitle: primaryTranslationName,
    blocks,
    footnotes,
    crossReferences,
    citingClassics,
    prevLabel: response.prevChapterRef
      ? `Previous (${response.prevChapterRef})`
      : null,
    nextLabel: response.nextChapterRef
      ? `Next (${response.nextChapterRef})`
      : null,
    translations: availableTranslations,
    activeTranslation: effectiveTranslation,
  };
}

export function mapWorkUnitToDocumentView(
  response: CorpusWorkUnitResponse,
): CorpusReaderDocumentView {
  const crossReferences: ReadingArticleReference[] = response.scripRefs.map(
    (ref) => ({
      key: ref.osisRef,
      label: ref.rawCitation,
    }),
  );

  return {
    id: `${response.work.source}:${response.work.workId}:${response.unitKey}`,
    eyebrow: response.work.authorName || response.work.collectionName,
    title: response.title,
    subtitle: [response.work.title, response.work.eraLabel]
      .filter(Boolean)
      .join(", "),
    blocks: response.blocks.map(mapCorpusReadingBlock),
    footnotes: response.notes,
    crossReferences,
    citingClassics: [],
    prevLabel: response.prevUnitKey ? "Previous section" : null,
    nextLabel: response.nextUnitKey ? "Next section" : null,
  };
}

export function mapOutlineNodes(
  nodes: readonly CorpusWorkOutlineNode[],
): OutlineTreeItem[] {
  return nodes.map((node) => ({
    id: node.unitKey,
    parentId: node.parentKey,
    label: node.title,
    depth: node.depth,
    ...(node.hasNotes ? { badge: "Notes" } : {}),
  }));
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function formatQuoteAsBlockquoteHtml(
  quote: ReadingArticleQuote,
): string {
  const escapedBody = escapeHtml(quote.text).replaceAll("\n", "<br>");
  const escapedLabel = escapeHtml(quote.label);
  return `<blockquote><p>${escapedBody}</p><p>Source: ${escapedLabel}</p></blockquote>`;
}

export function parseCitingClassicKey(key: string): {
  readonly source: "ccel";
  readonly workId: string;
  readonly unitKey: string;
} | null {
  const parts = key.split(":");
  if (parts.length < 3 || parts[0] !== "ccel") {
    return null;
  }
  const workId = parts[1];
  const unitKey = parts.slice(2).join(":");
  if (!workId || !unitKey) {
    return null;
  }
  return { source: "ccel", workId, unitKey };
}
