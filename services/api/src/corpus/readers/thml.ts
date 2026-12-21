import { Effect, Option } from "effect";
import { chunkBlocks } from "../chunk.ts";
import { CorpusParseError } from "../errors.ts";
import { tryParseScriptureRef } from "../osis.ts";
import rawReferenceWorks from "./ccel-reference-works.json" with {
  type: "json",
};
import {
  childElements,
  collapseWhitespace,
  type DomElement,
  type DomNode,
  elementText,
  findFirstElement,
  gunzipUtf8,
  isApparatusTitle,
  isEditorialTitle,
  isElement,
  isTextNode,
  parseXmlDoc,
} from "./dom.ts";
import type {
  ExtractedScripRef,
  ParsedPassage,
  ParsedUnit,
  ReadingBlock,
} from "./types.d.ts";

const SECTION_TAGS = new Set(["div1", "div2", "div3", "div4", "div5", "div6"]);
const HYMN_TAG = "hymn";
const UNIT_TAGS = new Set([...SECTION_TAGS, HYMN_TAG]);
const SKIP_TAGS = new Set([
  "pb",
  "index",
  "insertIndex",
  "img",
  "style",
  "script",
  "ThML.head",
]);
const HEADING_TAGS = new Map<string, number>([
  ["h1", 1],
  ["h2", 2],
  ["h3", 3],
  ["h4", 4],
  ["h5", 5],
  ["h6", 6],
]);
const BLOCK_TAGS = new Set([
  "p",
  "li",
  "l",
  "verse",
  "tr",
  "dt",
  "dd",
  "blockquote",
  "div",
  "ul",
  "ol",
  "table",
  "argument",
  "attr",
  "stanza",
  "lg",
]);

export const CCEL_REFERENCE_WORKS: ReadonlySet<string> = new Set(
  rawReferenceWorks,
);

const ANONYMOUS_FOLDERS: ReadonlySet<string> = new Set([
  "anonymous",
  "anonymous2",
  "unknown",
]);

const ENGLISH_CODES = new Set(["eng", "en", ""]);
const NON_AUTHOR_ROLES = new Set(["Editor", "Compiler", "Translator"]);

export function ccelPublicationStatus(
  externalId: string,
  language: string,
): string {
  if (externalId.split("/", 1)[0] === "bible") return "excluded:bible";
  if (!ENGLISH_CODES.has(language.toLowerCase())) {
    return `excluded:language:${language}`;
  }
  if (CCEL_REFERENCE_WORKS.has(externalId)) return "excluded:reference-work";
  return "in_scope";
}

export interface BookCreator {
  readonly sub?: string | null;
  readonly scheme?: string | null;
  readonly text?: string | null;
}

export interface BookCreditListing {
  readonly person: string;
  readonly by: string;
  readonly note: string;
}

export interface BookCredit {
  readonly credit: "single" | "mixed" | "anonymous";
  readonly reason: string;
  readonly authorId: string;
}

export function resolveBookCredit(input: {
  readonly externalId: string;
  readonly status: string;
  readonly creators: ReadonlyArray<BookCreator>;
  readonly hasHymns: boolean;
  readonly authorKind?: "person" | "group" | "hypothetical";
  readonly listed?: BookCreditListing;
}): BookCredit {
  if (input.listed) {
    return {
      credit: "single",
      reason: "listed in book-credits.toml",
      authorId: input.listed.person,
    };
  }
  const folder = input.externalId.split("/", 1)[0] ?? input.externalId;
  if (input.status === "excluded:reference-work") {
    return { credit: "mixed", reason: "reference work", authorId: folder };
  }
  if (input.hasHymns) {
    return { credit: "mixed", reason: "hymnal", authorId: folder };
  }
  if (ANONYMOUS_FOLDERS.has(folder)) {
    return {
      credit: "anonymous",
      reason: "filed under anonymous",
      authorId: folder,
    };
  }
  if (input.authorKind === "group") {
    return {
      credit: "mixed",
      reason: "filed under an organisation",
      authorId: folder,
    };
  }
  const authorNames = new Set(
    input.creators
      .filter((c) => c.sub === "Author" && c.scheme === "short-form")
      .map((c) => collapseWhitespace(c.text ?? ""))
      .filter(Boolean),
  );
  if (authorNames.size >= 2) {
    return {
      credit: "mixed",
      reason: `${authorNames.size} authors listed`,
      authorId: folder,
    };
  }
  const folderHasRole = (roles: ReadonlySet<string>) =>
    input.creators.some(
      (c) =>
        typeof c.sub === "string" &&
        roles.has(c.sub) &&
        c.scheme === "ccel" &&
        c.text === folder,
    );
  if (folderHasRole(NON_AUTHOR_ROLES) && !folderHasRole(new Set(["Author"]))) {
    return {
      credit: "mixed",
      reason: "filed under its editor, compiler or translator",
      authorId: folder,
    };
  }
  return {
    credit: "single",
    reason: "filed under its author",
    authorId: folder,
  };
}

export interface ParsedThmlBook {
  readonly title: string;
  readonly language: string;
  readonly creators: ReadonlyArray<BookCreator>;
  readonly hasHymns: boolean;
  readonly units: ReadonlyArray<ParsedUnit>;
  readonly passages: ReadonlyArray<ParsedPassage>;
  readonly scripRefs: ReadonlyArray<ExtractedScripRef>;
}

interface MutableUnit {
  readonly unitKey: string;
  readonly parentKey: string | null;
  readonly ord: number;
  readonly depth: number;
  readonly kind: "root" | "section" | "hymn";
  readonly title: string;
  readonly sectionPath: ReadonlyArray<string>;
  readonly editorial: boolean;
  readonly blocks: ReadingBlock[];
  readonly plainBlocks: string[];
  readonly notes: string[];
  textBuffer: string[];
  noteRefsBuffer: number[];
}

function flushBuffer(
  unit: MutableUnit,
  asBlock: "paragraph" | "blockquote" | "list-item" | "poetry" = "paragraph",
): void {
  const text = collapseWhitespace(unit.textBuffer.join(""));
  const noteRefs =
    unit.noteRefsBuffer.length > 0 ? [...unit.noteRefsBuffer] : undefined;
  unit.textBuffer = [];
  unit.noteRefsBuffer = [];
  if (text.length === 0) return;
  unit.plainBlocks.push(text);
  if (asBlock === "blockquote") {
    unit.blocks.push(
      noteRefs
        ? { kind: "blockquote", text, noteRefs }
        : { kind: "blockquote", text },
    );
  } else if (asBlock === "poetry") {
    unit.blocks.push(
      noteRefs
        ? { kind: "poetry", lines: [text], noteRefs }
        : { kind: "poetry", lines: [text] },
    );
  } else if (asBlock === "list-item") {
    const prev = unit.blocks[unit.blocks.length - 1];
    if (prev && prev.kind === "list") {
      unit.blocks[unit.blocks.length - 1] = {
        kind: "list",
        items: [...prev.items, text],
      };
    } else {
      unit.blocks.push({ kind: "list", items: [text] });
    }
  } else {
    unit.blocks.push(
      noteRefs
        ? { kind: "paragraph", text, noteRefs }
        : { kind: "paragraph", text },
    );
  }
}

function unitTitle(el: DomElement): string {
  if (el.name === HYMN_TAG) {
    return collapseWhitespace(el.attribs.title ?? el.attribs.firstline ?? "");
  }
  return collapseWhitespace(el.attribs.title ?? "");
}

function extractTableRows(
  tableEl: DomElement,
): ReadonlyArray<ReadonlyArray<string>> {
  const rows: ReadonlyArray<string>[] = [];
  const walkRows = (node: DomElement) => {
    for (const child of childElements(node)) {
      if (child.name === "tr") {
        const cells = childElements(child)
          .filter((c) => c.name === "td" || c.name === "th")
          .map((c) => elementText(c));
        if (cells.length > 0) rows.push(cells);
      } else if (
        child.name === "thead" ||
        child.name === "tbody" ||
        child.name === "tfoot"
      ) {
        walkRows(child);
      }
    }
  };
  walkRows(tableEl);
  return rows;
}

export function readThmlBook(
  gzippedData: Uint8Array,
): Effect.Effect<ParsedThmlBook, CorpusParseError> {
  return Effect.gen(function* () {
    const xml = yield* gunzipUtf8(gzippedData, "ccel");
    const doc = parseXmlDoc(xml);
    const body = findFirstElement(doc, (el) => el.name === "ThML.body");
    if (!body) {
      return yield* new CorpusParseError({
        source: "ccel",
        message: "Missing <ThML.body> element in ThML document.",
      });
    }

    const head = findFirstElement(doc, (el) => el.name === "ThML.head");
    const titleEl = head
      ? (findFirstElement(head, (el) => el.name === "DC.Title") ??
        findFirstElement(head, (el) => el.name === "title"))
      : undefined;
    const title = titleEl ? elementText(titleEl) : "";

    const creators: BookCreator[] = [];
    let language = "";
    if (head) {
      const scanHead = (node: DomElement) => {
        for (const child of childElements(node)) {
          if (child.name === "DC.Creator") {
            creators.push({
              sub: child.attribs.sub ?? null,
              scheme: child.attribs.scheme ?? null,
              text: elementText(child),
            });
          } else if (child.name === "DC.Language" && language.length === 0) {
            language = elementText(child);
          }
          scanHead(child);
        }
      };
      scanHead(head);
    }

    const units: MutableUnit[] = [];
    const scripRefs: ExtractedScripRef[] = [];
    const seenKeys = new Map<string, number>();
    let ordCounter = 1;
    let hasHymns = false;

    const rootUnit: MutableUnit = {
      unitKey: "@root",
      parentKey: null,
      ord: 0,
      depth: 0,
      kind: "root",
      title,
      sectionPath: [],
      editorial: false,
      blocks: [],
      plainBlocks: [],
      notes: [],
      textBuffer: [],
      noteRefsBuffer: [],
    };
    units.push(rootUnit);

    const recordScripRef = (el: DomElement, unit: MutableUnit) => {
      const rawText = elementText(el);
      const passageAttr = el.attribs.passage ?? el.attribs.parsed ?? rawText;
      const parsed = tryParseScriptureRef(passageAttr);
      if (Option.isSome(parsed)) {
        scripRefs.push({
          unitKey: unit.unitKey,
          osisRef: parsed.value.osisRef,
          rawCitation: rawText || passageAttr,
          startVerseKey: parsed.value.startVerseKey,
          endVerseKey: parsed.value.endVerseKey,
        });
      }
    };

    const walkChildren = (
      nodes: ReadonlyArray<DomNode>,
      unit: MutableUnit | null,
      path: ReadonlyArray<string>,
      depth: number,
      inheritedEditorial: boolean,
      activeBlock:
        | "paragraph"
        | "blockquote"
        | "list-item"
        | "poetry" = "paragraph",
    ) => {
      for (const child of nodes) {
        if (isTextNode(child)) {
          if (unit) unit.textBuffer.push(child.data);
          continue;
        }
        if (!isElement(child)) continue;

        const tag = child.name;
        if (tag === "ThML.head") continue;

        if (UNIT_TAGS.has(tag)) {
          if (tag === HYMN_TAG) hasHymns = true;
          const base = child.attribs.id ?? `@${ordCounter}`;
          const prevSeen = seenKeys.get(base) ?? 0;
          const key = prevSeen > 0 ? `${base}~${prevSeen}` : base;
          seenKeys.set(base, prevSeen + 1);
          const ord = ordCounter;
          ordCounter += 1;

          const secTitle = unitTitle(child);
          const nextPath = [...path, secTitle];
          const isApparatus = tag !== HYMN_TAG && isApparatusTitle(secTitle);
          const isEditorial =
            inheritedEditorial ||
            (tag !== HYMN_TAG && isEditorialTitle(secTitle));

          let inner: MutableUnit | null = null;
          if (unit && !isApparatus) {
            flushBuffer(unit);
            inner = {
              unitKey: key,
              parentKey: unit.unitKey,
              ord,
              depth,
              kind: tag === HYMN_TAG ? "hymn" : "section",
              title: secTitle,
              sectionPath: nextPath,
              editorial: isEditorial,
              blocks: [],
              plainBlocks: [],
              notes: [],
              textBuffer: [],
              noteRefsBuffer: [],
            };
            units.push(inner);
          }

          walkChildren(child.children, inner, nextPath, depth + 1, isEditorial);
          if (inner) flushBuffer(inner);
          continue;
        }

        if (!unit) {
          walkChildren(child.children, null, path, depth, inheritedEditorial);
          continue;
        }

        if (tag === "note") {
          const noteText = elementText(child);
          if (noteText.length > 0) {
            unit.notes.push(noteText);
            const noteIndex = unit.notes.length;
            unit.noteRefsBuffer.push(noteIndex);
            unit.textBuffer.push(` [${noteIndex}]`);
          }
          continue;
        }

        if (SKIP_TAGS.has(tag)) continue;

        if (tag === "scripRef") {
          recordScripRef(child, unit);
          walkChildren(child.children, unit, path, depth, inheritedEditorial);
          continue;
        }

        if (tag === "br") {
          unit.textBuffer.push(" ");
          continue;
        }

        const headingLevel = HEADING_TAGS.get(tag);
        if (headingLevel !== undefined) {
          flushBuffer(unit, activeBlock);
          const headingText = elementText(child);
          if (headingText.length > 0) {
            unit.blocks.push({
              kind: "heading",
              level: headingLevel,
              text: headingText,
            });
            unit.plainBlocks.push(headingText);
          }
          continue;
        }

        if (tag === "table") {
          flushBuffer(unit);
          const rows = extractTableRows(child);
          if (rows.length > 0) {
            unit.blocks.push({ kind: "table", rows });
            unit.plainBlocks.push(rows.map((r) => r.join(" | ")).join("\n"));
          }
          continue;
        }

        if (tag === "blockquote") {
          flushBuffer(unit, activeBlock);
          walkChildren(
            child.children,
            unit,
            path,
            depth,
            inheritedEditorial,
            "blockquote",
          );
          flushBuffer(unit, "blockquote");
          continue;
        }

        if (tag === "li") {
          flushBuffer(unit, activeBlock);
          walkChildren(
            child.children,
            unit,
            path,
            depth,
            inheritedEditorial,
            "list-item",
          );
          flushBuffer(unit, "list-item");
          continue;
        }

        if (tag === "l" || tag === "verse") {
          flushBuffer(unit, activeBlock);
          walkChildren(
            child.children,
            unit,
            path,
            depth,
            inheritedEditorial,
            "poetry",
          );
          flushBuffer(unit, "poetry");
          continue;
        }

        if (BLOCK_TAGS.has(tag)) {
          flushBuffer(unit, activeBlock);
          walkChildren(
            child.children,
            unit,
            path,
            depth,
            inheritedEditorial,
            activeBlock,
          );
          flushBuffer(unit, activeBlock);
          continue;
        }

        walkChildren(
          child.children,
          unit,
          path,
          depth,
          inheritedEditorial,
          activeBlock,
        );
      }
    };

    walkChildren(body.children, rootUnit, [], 1, false);
    flushBuffer(rootUnit);

    const parsedUnits: ParsedUnit[] = [];
    const passages: ParsedPassage[] = [];

    for (const unit of units) {
      if (unit.blocks.length === 0 && unit.notes.length === 0) continue;
      parsedUnits.push({
        unitKey: unit.unitKey,
        parentKey: unit.parentKey,
        ord: unit.ord,
        depth: unit.depth,
        kind: unit.kind,
        title: unit.title,
        sectionPath: unit.sectionPath,
        editorial: unit.editorial,
        blocks: unit.blocks,
        notes: unit.notes,
      });

      for (const chunk of chunkBlocks(unit.plainBlocks)) {
        passages.push({
          kind: "text",
          unitKey: unit.unitKey,
          ref: null,
          startVerseKey: null,
          endVerseKey: null,
          label: "",
          sectionPath: unit.sectionPath,
          body: chunk,
          editorial: unit.editorial,
        });
      }

      for (const chunk of chunkBlocks(unit.notes)) {
        passages.push({
          kind: "note",
          unitKey: unit.unitKey,
          ref: null,
          startVerseKey: null,
          endVerseKey: null,
          label: "",
          sectionPath: unit.sectionPath,
          body: chunk,
          editorial: unit.editorial,
        });
      }
    }

    return {
      title,
      language,
      creators,
      hasHymns,
      units: parsedUnits,
      passages,
      scripRefs,
    };
  });
}
