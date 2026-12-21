import { gunzipSync } from "node:zlib";
import { Effect } from "effect";
import { DomUtils, ElementType, parseDocument } from "htmlparser2";
import { CorpusParseError } from "../errors.ts";

export type DomDocument = ReturnType<typeof parseDocument>;
export type DomNode = DomDocument["children"][number];
export type DomElement = Extract<DomNode, { attribs: Record<string, string> }>;
export type DomTextNode = Extract<DomNode, { data: string }>;

export function isElement(node: DomNode): node is DomElement {
  return (
    node.type === ElementType.Tag ||
    node.type === ElementType.Script ||
    node.type === ElementType.Style
  );
}

export function isTextNode(node: DomNode): node is DomTextNode {
  return node.type === ElementType.Text;
}

export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

export function classSet(el: DomElement): ReadonlySet<string> {
  const raw = el.attribs.class ?? "";
  return new Set(raw.split(/\s+/u).filter(Boolean));
}

export function elementText(node: DomNode): string {
  return collapseWhitespace(DomUtils.textContent(node));
}

export function childElements(
  el: DomElement | DomDocument,
): ReadonlyArray<DomElement> {
  return el.children.filter(isElement);
}

export function findAllElements(
  root: DomNode | DomDocument | ReadonlyArray<DomNode>,
  predicate: (el: DomElement) => boolean,
): ReadonlyArray<DomElement> {
  const found: DomElement[] = [];
  const stack: Array<DomNode | DomDocument> = Array.isArray(root)
    ? [...root]
    : [root as DomNode | DomDocument];
  while (stack.length > 0) {
    const node = stack.shift();
    if (!node) continue;
    if (isElement(node as DomNode)) {
      const el = node as DomElement;
      if (predicate(el)) found.push(el);
      stack.unshift(...el.children);
    } else if ("children" in node && Array.isArray(node.children)) {
      stack.unshift(...(node.children as ReadonlyArray<DomNode>));
    }
  }
  return found;
}

export function findFirstElement(
  root: DomNode | DomDocument | ReadonlyArray<DomNode>,
  predicate: (el: DomElement) => boolean,
): DomElement | undefined {
  return findAllElements(root, predicate)[0];
}

function gunzipBuffer(
  data: Uint8Array,
  source: string,
): Effect.Effect<Buffer, CorpusParseError> {
  return Effect.try({
    try: () => gunzipSync(data),
    catch: (cause) =>
      new CorpusParseError({
        source,
        message: `Failed to decompress gzip payload: ${String(cause)}`,
      }),
  });
}

export function gunzipUtf8(
  data: Uint8Array,
  source: string,
): Effect.Effect<string, CorpusParseError> {
  return gunzipBuffer(data, source).pipe(
    Effect.map((buf) => buf.toString("utf8")),
  );
}

export function parseXmlDoc(xml: string): DomDocument {
  return parseDocument(xml, {
    xmlMode: true,
    decodeEntities: true,
    lowerCaseTags: false,
    lowerCaseAttributeNames: false,
  });
}

export function parseHtmlDoc(html: string): DomDocument {
  return parseDocument(html, {
    xmlMode: false,
    decodeEntities: true,
    lowerCaseTags: true,
    lowerCaseAttributeNames: true,
  });
}

const APPARATUS_TITLE_RE = /^(?:indexes|index\b|general index)/iu;

const EDITORIAL_TITLE_RE =
  /\b(?:translator'?s? pref(?:ace|atory)|editor'?s? pref(?:ace|atory)|introductory (?:essay|note|notice|remarks)|prolegomena|prefatory (?:note|remarks|essay)|foreword|advertisement|biographical (?:notice|sketch)|memoir of\b|to the reader|title ?page|table of contents|contents of book\b|supplementary notes|elucidations?|note by the (?:editor|translator)|american (?:editor|reviser)'?s? (?:preface|introduction|note))\b/iu;

const SIMPLE_EDITORIAL_HEADING_RE =
  /^(?:preface|introduction|appendix|contents|dedication) ?(?:\.|[:—-].*)?$/iu;

export function isApparatusTitle(title: string): boolean {
  return APPARATUS_TITLE_RE.test(collapseWhitespace(title));
}

export function isEditorialTitle(title: string): boolean {
  const clean = collapseWhitespace(title);
  return (
    EDITORIAL_TITLE_RE.test(clean) || SIMPLE_EDITORIAL_HEADING_RE.test(clean)
  );
}
