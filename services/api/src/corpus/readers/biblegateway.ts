import { Effect, Option } from "effect";
import { CorpusParseError } from "../errors.ts";
import { tryParseScriptureRef } from "../osis.ts";
import {
  classSet,
  collapseWhitespace,
  type DomElement,
  type DomNode,
  findAllElements,
  findFirstElement,
  gunzipUtf8,
  isElement,
  isTextNode,
  parseHtmlDoc,
} from "./dom.ts";
import type { ParsedPassage, ParsedUnit, ReadingBlock } from "./types.d.ts";

const VERSE_CLASS_RE =
  /^([1-4]?[A-Za-z]+\d*)-(\d+)-(\d+)(?:-[1-4]?[A-Za-z]+\d*-(\d+)-(\d+))?$/u;
const HEADING_TAGS = new Set(["h2", "h3", "h4", "h5", "h6"]);
const DROP_CLASSES = new Set([
  "versenum",
  "chapternum",
  "footnote",
  "crossreference",
]);

function hasAncestor(
  el: DomElement,
  predicate: (ancestor: DomElement) => boolean,
): boolean {
  let cursor = el.parent;
  while (cursor) {
    if (isElement(cursor as DomNode) && predicate(cursor as DomElement)) {
      return true;
    }
    cursor = cursor.parent;
  }
  return false;
}

function collectCleanPieces(node: DomNode, dropMarkers: boolean): string[] {
  const out: string[] = [];
  if (isTextNode(node)) {
    out.push(node.data);
    return out;
  }
  if (!isElement(node)) return out;
  for (const child of node.children) {
    if (isTextNode(child)) {
      out.push(child.data);
    } else if (isElement(child)) {
      if (child.name === "br") {
        out.push(" ");
      } else if (
        !(
          dropMarkers &&
          Array.from(classSet(child)).some((c) => DROP_CLASSES.has(c))
        )
      ) {
        out.push(...collectCleanPieces(child, dropMarkers));
      }
    }
  }
  return out;
}

function cleanText(el: DomElement, dropMarkers = true): string {
  return collapseWhitespace(collectCleanPieces(el, dropMarkers).join(""));
}

function formatVerseRef(
  book: string,
  chapter: string,
  chapterLabel: string,
  match: RegExpExecArray,
): { readonly ref: string; readonly label: string } {
  const ch = match[2] ?? chapter;
  const v = match[3] ?? "1";
  const ch2 = match[4];
  const v2 = match[5];
  const lastSpace = chapterLabel.lastIndexOf(" ");
  const prefix =
    lastSpace > 0 && chapterLabel.slice(lastSpace + 1) === chapter
      ? `${chapterLabel.slice(0, lastSpace)} ${ch}`
      : chapterLabel;

  if (!ch2 || !v2) {
    return { ref: `${book}.${ch}.${v}`, label: `${prefix}:${v}` };
  }
  const end = ch2 === ch ? v2 : `${ch2}:${v2}`;
  return {
    ref: `${book}.${ch}.${v}-${book}.${ch2}.${v2}`,
    label: `${prefix}:${v}\u2013${end}`,
  };
}

interface VerseAcc {
  readonly ref: string;
  readonly label: string;
  readonly heading: string;
  readonly lines: string[];
  readonly noteRefs: number[];
  wordsOfJesus: boolean;
}

export interface ParsedBibleChapter {
  readonly label: string;
  readonly translation: string;
  readonly unit: ParsedUnit;
  readonly passages: ReadonlyArray<ParsedPassage>;
}

export function readBibleGatewayChapter(
  gzippedData: Uint8Array,
  book: string,
  chapter: string,
): Effect.Effect<ParsedBibleChapter, CorpusParseError> {
  return Effect.gen(function* () {
    const html = yield* gunzipUtf8(gzippedData, "biblegateway");
    const doc = parseHtmlDoc(html);
    const content = findFirstElement(doc, (el) =>
      classSet(el).has("passage-content"),
    );
    if (!content) {
      return yield* new CorpusParseError({
        source: "biblegateway",
        message: "Missing .passage-content container in Bible Gateway HTML.",
      });
    }

    const bcv = findFirstElement(doc, (el) => classSet(el).has("bcv"));
    const label = bcv ? cleanText(bcv, false) : `${book} ${chapter}`;
    const display = findFirstElement(doc, (el) =>
      classSet(el).has("passage-display"),
    );
    const translationEl = display
      ? findFirstElement(display, (el) => classSet(el).has("translation"))
      : undefined;
    const translation = translationEl ? cleanText(translationEl, false) : "";

    const rawNotes: Array<{
      readonly id: string;
      readonly href: string;
      readonly text: string;
    }> = [];
    const footnoteBoxes = findAllElements(content, (el) =>
      classSet(el).has("footnotes"),
    );
    for (const box of footnoteBoxes) {
      for (const li of findAllElements(box, (el) => el.name === "li")) {
        const bodyEl = findFirstElement(li, (el) =>
          classSet(el).has("footnote-text"),
        );
        const linkEl = findFirstElement(li, (el) => el.name === "a");
        const href = (linkEl?.attribs.href ?? "").replace(/^#/u, "");
        const text = bodyEl ? cleanText(bodyEl, false) : "";
        if (li.attribs.id && text.length > 0) {
          rawNotes.push({ id: li.attribs.id, href, text });
        }
      }
    }

    const skipBoxes = new Set(
      findAllElements(content, (el) => {
        const classes = classSet(el);
        return classes.has("footnotes") || classes.has("crossrefs");
      }),
    );

    const verses = new Map<string, VerseAcc>();
    const byClass = new Map<string, VerseAcc>();
    const noteToVerse = new Map<string, VerseAcc>();
    const idToVerse = new Map<string, VerseAcc>();
    const isPoetryVerse = new Set<string>();
    const orderedRefs: string[] = [];
    let currentHeading = "";

    const walk = (node: DomNode) => {
      if (!isElement(node) || skipBoxes.has(node)) return;
      const classes = classSet(node);
      if (HEADING_TAGS.has(node.name)) {
        if (classes.has("psalm-title") || classes.has("chapter")) {
          for (const child of node.children) walk(child);
          return;
        }
        if (hasAncestor(node, (a) => HEADING_TAGS.has(a.name))) return;
        currentHeading = cleanText(node);
        return;
      }

      if (
        node.name === "span" &&
        classes.has("text") &&
        !hasAncestor(
          node,
          (a) =>
            (HEADING_TAGS.has(a.name) && !classSet(a).has("psalm-title")) ||
            (a.name === "span" && classSet(a).has("text")),
        )
      ) {
        const matchedClass = Array.from(classes)
          .filter((c) => c !== "text")
          .toSorted()
          .find((c) => VERSE_CLASS_RE.test(c));
        const match = matchedClass ? VERSE_CLASS_RE.exec(matchedClass) : null;
        if (match && matchedClass) {
          let acc = byClass.get(matchedClass);
          if (!acc) {
            const { ref, label: verseLabel } = formatVerseRef(
              book,
              chapter,
              label,
              match,
            );
            acc = verses.get(ref);
            if (!acc) {
              acc = {
                ref,
                label: verseLabel,
                heading: currentHeading,
                lines: [],
                noteRefs: [],
                wordsOfJesus: false,
              };
              verses.set(ref, acc);
              orderedRefs.push(ref);
            }
            byClass.set(matchedClass, acc);
          }

          const line = cleanText(node);
          if (line.length > 0) acc.lines.push(line);
          if (
            findFirstElement(node, (el) => classSet(el).has("woj")) !==
            undefined
          ) {
            acc.wordsOfJesus = true;
          }
          if (
            hasAncestor(node, (a) => {
              const ac = classSet(a);
              return (
                ac.has("poetry") || ac.has("indent-1") || ac.has("indent-2")
              );
            })
          ) {
            isPoetryVerse.add(acc.ref);
          }
          if (node.attribs.id) idToVerse.set(node.attribs.id, acc);
          for (const sup of findAllElements(
            node,
            (el) => el.name === "sup" && classSet(el).has("footnote"),
          )) {
            const fnId = (sup.attribs["data-fn"] ?? "").replace(/^#/u, "");
            if (fnId.length > 0 && !noteToVerse.has(fnId)) {
              noteToVerse.set(fnId, acc);
            }
          }
          return;
        }
      }

      for (const child of node.children) walk(child);
    };

    walk(content);

    const passages: ParsedPassage[] = [];
    const blocks: ReadingBlock[] = [];
    const unitNotes: string[] = [];
    let lastHeading = "";

    const attachedNotes: Array<{
      readonly ref: string;
      readonly label: string;
      readonly heading: string;
      readonly text: string;
      readonly noteIndex: number;
    }> = [];

    for (const rawNote of rawNotes) {
      const target = noteToVerse.get(rawNote.id) ?? idToVerse.get(rawNote.href);
      const noteIndex = unitNotes.length + 1;
      unitNotes.push(rawNote.text);
      if (target) {
        target.noteRefs.push(noteIndex);
        attachedNotes.push({
          ref: target.ref,
          label: target.label,
          heading: target.heading,
          text: rawNote.text,
          noteIndex,
        });
      } else {
        attachedNotes.push({
          ref: `${book}.${chapter}`,
          label,
          heading: "",
          text: rawNote.text,
          noteIndex,
        });
      }
    }

    for (const ref of orderedRefs) {
      const acc = verses.get(ref);
      if (!acc) continue;
      const body = collapseWhitespace(acc.lines.join(" "));
      if (body.length === 0) continue;

      if (acc.heading.length > 0 && acc.heading !== lastHeading) {
        blocks.push({ kind: "heading", level: 3, text: acc.heading });
        lastHeading = acc.heading;
      }

      const parsedRef = tryParseScriptureRef(acc.ref);
      const startVerseKey = Option.isSome(parsedRef)
        ? parsedRef.value.startVerseKey
        : null;
      const endVerseKey = Option.isSome(parsedRef)
        ? parsedRef.value.endVerseKey
        : null;
      const sectionPath = acc.heading ? [label, acc.heading] : [label];
      const noteRefs = acc.noteRefs.length > 0 ? acc.noteRefs : undefined;

      if (isPoetryVerse.has(acc.ref) || acc.lines.length > 1) {
        blocks.push({
          kind: "poetry",
          lines: acc.lines,
          ref: acc.ref,
          label: acc.label,
          ...(acc.wordsOfJesus ? { wordsOfJesus: true } : {}),
          ...(noteRefs ? { noteRefs } : {}),
        });
      } else {
        blocks.push({
          kind: "paragraph",
          text: body,
          ref: acc.ref,
          label: acc.label,
          ...(noteRefs ? { noteRefs } : {}),
        });
      }

      passages.push({
        kind: "text",
        unitKey: `${book}.${chapter}`,
        ref: acc.ref,
        startVerseKey,
        endVerseKey,
        label: acc.label,
        sectionPath,
        body,
        editorial: false,
      });
    }

    for (const note of attachedNotes) {
      const parsedRef = tryParseScriptureRef(note.ref);
      passages.push({
        kind: "note",
        unitKey: `${book}.${chapter}`,
        ref: note.ref,
        startVerseKey: Option.isSome(parsedRef)
          ? parsedRef.value.startVerseKey
          : null,
        endVerseKey: Option.isSome(parsedRef)
          ? parsedRef.value.endVerseKey
          : null,
        label: note.label,
        sectionPath: note.heading ? [label, note.heading] : [label],
        body: note.text,
        editorial: false,
      });
    }

    return {
      label,
      translation,
      unit: {
        unitKey: `${book}.${chapter}`,
        parentKey: null,
        ord: 0,
        depth: 0,
        kind: "chapter",
        title: label,
        sectionPath: [label],
        editorial: false,
        blocks,
        notes: unitNotes,
      },
      passages,
    };
  });
}
