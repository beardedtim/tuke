import { Effect, Predicate } from "effect";
import { chunkBlocks } from "../chunk.ts";
import { CorpusParseError } from "../errors.ts";
import {
  classSet,
  collapseWhitespace,
  type DomElement,
  type DomNode,
  elementText,
  findAllElements,
  findFirstElement,
  gunzipUtf8,
  isEditorialTitle,
  isElement,
  isTextNode,
  parseHtmlDoc,
} from "./dom.ts";
import rawPseudepigraphaMeta from "./pseudepigrapha-meta.json" with {
  type: "json",
};
import type { ParsedPassage, ParsedUnit, ReadingBlock } from "./types.d.ts";

const CHAPTER_RE = /^\[? ?(chapter|section|book|psalm) [\w.-]+\.? ?\]?$/iu;
const NUMBERED_RE = /^(\d+(?: ?[\u2014\u2013-] ?\d+)?)\.?(?: (.*))?$/su;
const BOILERPLATE_RE =
  /webmaster|Northwest Nazarene|Wesley Center|freely used for personal|report errors|Red numbers identify|Black numbers within|^Copyright|^Edited and (?:slightly )?adapted|^From.{0,3}The Apocrypha and Pseudepigrapha|^Translated from .{0,80}manuscripts by|Clarendon Press|University Press, 1[89]\d\d\)|prepared and edited by/iu;
const HEADING_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const BLOCK_TAGS = new Set(["p", "li", "dd", "dt", "blockquote", "pre"]);
const DROP_TAGS = new Set(["style", "script", "link", "meta", "noscript"]);
const DROP_CLASSES = new Set([
  "ws-noexport",
  "wst-header",
  "mw-editsection",
  "pagenum",
  "mw-cite-backlink",
]);

export const PSEUDEPIGRAPHA_META: Readonly<
  Record<string, readonly [title: string, era: string | null]>
> = rawPseudepigraphaMeta as unknown as Readonly<
  Record<string, readonly [title: string, era: string | null]>
>;

function shouldDropElement(el: DomElement): boolean {
  if (DROP_TAGS.has(el.name)) return true;
  const classes = classSet(el);
  if (el.name === "sup" && classes.has("reference")) return true;
  for (const cls of classes) {
    if (DROP_CLASSES.has(cls)) return true;
  }
  return false;
}

function cleanBlockText(node: DomNode): string {
  const parts: string[] = [];
  const collect = (cur: DomNode) => {
    if (isTextNode(cur)) {
      parts.push(cur.data);
      return;
    }
    if (!isElement(cur) || shouldDropElement(cur)) return;
    for (const child of cur.children) collect(child);
  };
  collect(node);
  return collapseWhitespace(parts.join(""));
}

function parseRootHtml(
  raw: string,
): Effect.Effect<
  { readonly root: DomNode; readonly title: string },
  CorpusParseError
> {
  if (raw.trimStart().startsWith("{")) {
    return Effect.try({
      try: () => {
        const data = JSON.parse(raw) as unknown;
        const parseObj =
          Predicate.isObject(data) && Predicate.isObject(data.parse)
            ? data.parse
            : Predicate.isObject(data)
              ? data
              : {};
        const textField = parseObj.text;
        const bodyHtml = Predicate.isString(textField)
          ? textField
          : Predicate.isObject(textField) && Predicate.isString(textField["*"])
            ? textField["*"]
            : "<div></div>";
        const fullTitle = Predicate.isString(parseObj.title)
          ? parseObj.title
          : "";
        const title = fullTitle.includes("/")
          ? (fullTitle.split("/").pop() ?? fullTitle)
          : fullTitle;
        return { root: parseHtmlDoc(bodyHtml), title };
      },
      catch: (cause) =>
        new CorpusParseError({
          source: "pseudepigrapha",
          message: `Invalid Wikisource JSON: ${String(cause)}`,
        }),
    });
  }

  const doc = parseHtmlDoc(raw);
  const marker = findFirstElement(doc, (el) => classSet(el).has("bodytext"));
  const root: DomNode =
    marker?.parent && isElement(marker.parent as DomNode)
      ? (marker.parent as DomElement)
      : (doc as unknown as DomNode);
  const heading = findFirstElement(root, (el) => el.name === "h2");
  return Effect.succeed({
    root,
    title: heading ? elementText(heading) : "",
  });
}

export interface ParsedPseudepigraphon {
  readonly title: string;
  readonly units: ReadonlyArray<ParsedUnit>;
  readonly passages: ReadonlyArray<ParsedPassage>;
}

export function readPseudepigraphon(
  gzippedData: Uint8Array,
  unitLabel = "Chapter",
): Effect.Effect<ParsedPseudepigraphon, CorpusParseError> {
  return Effect.gen(function* () {
    const raw = yield* gunzipUtf8(gzippedData, "pseudepigrapha");
    const { root, title } = yield* parseRootHtml(raw);

    const notes: string[] = [];
    const referenceLists = new Set(
      findAllElements(
        root,
        (el) => el.name === "ol" && classSet(el).has("references"),
      ),
    );
    for (const ol of referenceLists) {
      for (const noteEl of findAllElements(ol, (el) =>
        classSet(el).has("reference-text"),
      )) {
        const text = elementText(noteEl);
        if (text.length > 0) notes.push(text);
      }
    }

    const sections: Array<{
      path: ReadonlyArray<string>;
      editorial: boolean;
      blocks: string[];
    }> = [{ path: [], editorial: false, blocks: [] }];
    const openHeadings: string[] = [];

    const openSection = (heading: string, level: number) => {
      openHeadings.length = Math.min(openHeadings.length, level);
      openHeadings.push(heading);
      sections.push({
        path: [...openHeadings],
        editorial: openHeadings.some((h) => isEditorialTitle(h)),
        blocks: [],
      });
    };

    const openChapter = (name: string) => {
      const current = sections[sections.length - 1];
      if (
        current &&
        current.blocks.length === 0 &&
        current.path.at(-1) === name
      ) {
        return;
      }
      const nextPath = [...openHeadings, name];
      sections.push({
        path: nextPath,
        editorial: nextPath.some((h) => isEditorialTitle(h)),
        blocks: [],
      });
    };

    const appendBlock = (text: string) => {
      const current = sections[sections.length - 1];
      if (current) current.blocks.push(text);
    };

    const walk = (node: DomNode) => {
      const children =
        "children" in node && Array.isArray(node.children)
          ? (node.children as ReadonlyArray<DomNode>)
          : [];
      for (const child of children) {
        if (isTextNode(child)) {
          const text = collapseWhitespace(child.data);
          if (text.length > 0 && !BOILERPLATE_RE.test(text)) {
            appendBlock(text);
          }
          continue;
        }
        if (
          !isElement(child) ||
          referenceLists.has(child) ||
          shouldDropElement(child)
        ) {
          continue;
        }
        if (HEADING_TAGS.has(child.name)) {
          const text = elementText(child);
          if (text.length > 0 && text !== title) {
            const level = child.name === "h1" || child.name === "h2" ? 0 : 1;
            if (openHeadings[level] !== text) {
              openSection(text, level);
            }
          }
          continue;
        }
        if (
          BLOCK_TAGS.has(child.name) ||
          classSet(child).has("ws-poem-stanza")
        ) {
          const text = cleanBlockText(child);
          if (text.length === 0 || BOILERPLATE_RE.test(text)) continue;
          const numbered = NUMBERED_RE.exec(text);
          if (CHAPTER_RE.test(text)) {
            openChapter(text.replace(/^\[| ?\]$/gu, "").trim());
          } else if (numbered) {
            const num = numbered[1] ?? "";
            const rest = (numbered[2] ?? "").trim();
            if (rest.length === 0 || /^\d+\s/u.test(rest)) {
              openChapter(`${unitLabel} ${num}`);
              if (rest.length > 0) appendBlock(rest);
            } else if (
              (/[\u2014\u2013-]/u.test(num) ||
                (unitLabel !== "Chapter" &&
                  rest.toLowerCase().includes(unitLabel.toLowerCase()))) &&
              rest.split(/\s+/u).length <= 15
            ) {
              openChapter(`${num}. ${rest}`);
            } else {
              appendBlock(text);
            }
          } else {
            appendBlock(text);
          }
          continue;
        }
        walk(child);
      }
    };

    walk(root);

    const nonEmpty = sections.filter((s) => s.blocks.length > 0);
    if (nonEmpty.length === 0) {
      return yield* new CorpusParseError({
        source: "pseudepigrapha",
        message: "No readable text found in pseudepigraphon page.",
      });
    }

    const units: ParsedUnit[] = [];
    const passages: ParsedPassage[] = [];

    for (let i = 0; i < nonEmpty.length; i += 1) {
      const sec = nonEmpty[i];
      if (!sec) continue;
      const unitKey = `sec-${i + 1}`;
      const secTitle = sec.path[sec.path.length - 1] ?? (title || unitKey);
      const readingBlocks: ReadingBlock[] = sec.blocks.map((text) => ({
        kind: "paragraph",
        text,
      }));
      units.push({
        unitKey,
        parentKey: null,
        ord: i,
        depth: Math.max(0, sec.path.length - 1),
        kind: "section",
        title: secTitle,
        sectionPath: sec.path,
        editorial: sec.editorial,
        blocks: readingBlocks,
        notes: i === nonEmpty.length - 1 ? notes : [],
      });
      for (const chunk of chunkBlocks(sec.blocks)) {
        passages.push({
          kind: "text",
          unitKey,
          ref: null,
          startVerseKey: null,
          endVerseKey: null,
          label: "",
          sectionPath: sec.path,
          body: chunk,
          editorial: sec.editorial,
        });
      }
    }

    for (const chunk of chunkBlocks(notes)) {
      passages.push({
        kind: "note",
        unitKey: null,
        ref: null,
        startVerseKey: null,
        endVerseKey: null,
        label: "",
        sectionPath: [],
        body: chunk,
        editorial: false,
      });
    }

    return { title, units, passages };
  });
}
