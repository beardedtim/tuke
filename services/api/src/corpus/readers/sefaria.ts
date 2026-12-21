import { Effect, Predicate } from "effect";
import { splitBlock } from "../chunk.ts";
import { CorpusParseError } from "../errors.ts";
import {
  collectionForCategories,
  type SefariaCollectionSpec,
} from "../taxonomy.ts";
import {
  classSet,
  collapseWhitespace,
  type DomNode,
  gunzipUtf8,
  isElement,
  isTextNode,
  parseHtmlDoc,
} from "./dom.ts";
import type { ParsedPassage, ParsedUnit, ReadingBlock } from "./types.d.ts";

function formatNumber(index: number, levelName: string): string {
  if (levelName === "Daf") {
    return `${Math.floor(index / 2) + 1}${index % 2 === 0 ? "a" : "b"}`;
  }
  return String(index + 1);
}

function cleanSefariaSegment(raw: string): {
  readonly text: string;
  readonly notes: ReadonlyArray<string>;
} {
  const doc = parseHtmlDoc(raw);
  const notes: string[] = [];
  const textParts: string[] = [];

  const walk = (node: DomNode) => {
    if (isTextNode(node)) {
      textParts.push(node.data);
      return;
    }
    if (!isElement(node)) return;
    const classes = classSet(node);
    if (node.name === "i" && classes.has("footnote")) {
      const note = collapseWhitespace(collectInline(node));
      if (note.length > 0) notes.push(note);
      return;
    }
    if (node.name === "sup" && classes.has("footnote-marker")) {
      return;
    }
    if (node.name === "br") {
      textParts.push(" ");
      return;
    }
    for (const child of node.children) walk(child);
  };

  const collectInline = (node: DomNode): string => {
    if (isTextNode(node)) return node.data;
    if (!isElement(node)) return "";
    if (node.name === "br") return " ";
    return node.children.map(collectInline).join("");
  };

  for (const child of doc.children) walk(child);
  return { text: collapseWhitespace(textParts.join("")), notes };
}

function walkJaggedArray(
  node: unknown,
  names: ReadonlyArray<string>,
  path: ReadonlyArray<string>,
  out: Array<{ readonly numbers: ReadonlyArray<string>; readonly raw: string }>,
): void {
  if (Predicate.isString(node)) {
    if (node.trim().length > 0) {
      out.push({ numbers: path, raw: node });
    }
    return;
  }
  if (Array.isArray(node)) {
    const levelName = names[path.length] ?? "";
    for (let idx = 0; idx < node.length; idx += 1) {
      walkJaggedArray(
        node[idx],
        names,
        [...path, formatNumber(idx, levelName)],
        out,
      );
    }
  }
}

export interface ParsedSefariaWork {
  readonly title: string;
  readonly categories: ReadonlyArray<string>;
  readonly collection: SefariaCollectionSpec | undefined;
  readonly units: ReadonlyArray<ParsedUnit>;
  readonly passages: ReadonlyArray<ParsedPassage>;
}

export function readSefariaWork(
  gzippedData: Uint8Array,
): Effect.Effect<ParsedSefariaWork, CorpusParseError> {
  return Effect.gen(function* () {
    const rawJson = yield* gunzipUtf8(gzippedData, "sefaria");
    const doc = yield* Effect.try({
      try: () => JSON.parse(rawJson) as unknown,
      catch: (cause) =>
        new CorpusParseError({
          source: "sefaria",
          message: `Invalid Sefaria JSON: ${String(cause)}`,
        }),
    });

    if (
      !Predicate.isObject(doc) ||
      !("title" in doc) ||
      !(Array.isArray(doc.text) || Predicate.isObject(doc.text))
    ) {
      return yield* new CorpusParseError({
        source: "sefaria",
        message:
          "Sefaria JSON must contain title and array/object text fields.",
      });
    }

    const title = String(doc.title);
    const categories = Array.isArray(doc.categories)
      ? doc.categories.map((c) => String(c))
      : [];
    const sectionNames = Array.isArray(doc.sectionNames)
      ? doc.sectionNames.map((n) => String(n))
      : [];
    const collection = collectionForCategories(categories);

    const textNode = doc.text;
    const parts: ReadonlyArray<readonly [string, unknown]> =
      Predicate.isObject(textNode) && !Array.isArray(textNode)
        ? Object.entries(textNode)
        : [["", textNode]];

    const unitMap = new Map<
      string,
      {
        readonly title: string;
        readonly sectionPath: ReadonlyArray<string>;
        readonly kind: "chapter" | "daf";
        readonly blocks: ReadingBlock[];
        readonly notes: string[];
      }
    >();
    const passages: ParsedPassage[] = [];

    for (const [partName, node] of parts) {
      const prefix = partName ? `${title}, ${partName}` : title;
      const walked: Array<{
        readonly numbers: ReadonlyArray<string>;
        readonly raw: string;
      }> = [];
      walkJaggedArray(node, partName ? [] : sectionNames, [], walked);

      for (const entry of walked) {
        const { text, notes } = cleanSefariaSegment(entry.raw);
        if (text.length === 0 && notes.length === 0) continue;
        const ref =
          entry.numbers.length > 0
            ? `${prefix} ${entry.numbers.join(":")}`
            : prefix;
        const sectionNums = entry.numbers.slice(0, -1);
        const level =
          sectionNums.length > 0
            ? !partName && sectionNames[0]
              ? sectionNames[0]
              : "Chapter"
            : "";
        const heading = [
          partName,
          sectionNums.length > 0
            ? collapseWhitespace(`${level} ${sectionNums.join(":")}`)
            : "",
        ]
          .filter(Boolean)
          .join(", ");
        const unitKey = heading || title;
        const sectionPath = heading ? [title, heading] : [title];

        let unit = unitMap.get(unitKey);
        if (!unit) {
          unit = {
            title: heading || title,
            sectionPath,
            kind: level === "Daf" ? "daf" : "chapter",
            blocks: [],
            notes: [],
          };
          unitMap.set(unitKey, unit);
        }

        const noteRefs: number[] = [];
        for (const note of notes) {
          unit.notes.push(note);
          noteRefs.push(unit.notes.length);
        }

        if (text.length > 0) {
          unit.blocks.push({
            kind: "paragraph",
            text,
            ref,
            label: ref,
            ...(noteRefs.length > 0 ? { noteRefs } : {}),
          });

          const pieces = splitBlock(text);
          for (let i = 0; i < pieces.length; i += 1) {
            const piece = pieces[i] ?? text;
            passages.push({
              kind: "text",
              unitKey,
              ref,
              startVerseKey: null,
              endVerseKey: null,
              label: pieces.length === 1 ? ref : `${ref} (part ${i + 1})`,
              sectionPath,
              body: piece,
              editorial: false,
            });
          }
        }

        for (const note of notes) {
          passages.push({
            kind: "note",
            unitKey,
            ref,
            startVerseKey: null,
            endVerseKey: null,
            label: ref,
            sectionPath,
            body: note,
            editorial: false,
          });
        }
      }
    }

    const units: ParsedUnit[] = Array.from(unitMap.entries()).map(
      ([unitKey, entry], ord) => ({
        unitKey,
        parentKey: null,
        ord,
        depth: 0,
        kind: entry.kind,
        title: entry.title,
        sectionPath: entry.sectionPath,
        editorial: false,
        blocks: entry.blocks,
        notes: entry.notes,
      }),
    );

    return { title, categories, collection, units, passages };
  });
}
