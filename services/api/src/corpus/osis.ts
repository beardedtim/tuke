import { InvalidScriptureRefError } from "@tuke/api-contract";
import { Effect, type Option } from "effect";
import rawBookRows from "./osis-books.json" with { type: "json" };

export interface BibleBookSpec {
  readonly code: string;
  readonly name: string;
  readonly ord: number;
  readonly aliases: ReadonlyArray<string>;
}

const BOOK_ROWS = rawBookRows as unknown as ReadonlyArray<
  readonly [string, string, ReadonlyArray<string>]
>;

export const BIBLE_BOOKS: ReadonlyArray<BibleBookSpec> = BOOK_ROWS.map(
  ([code, name, aliases], index) => ({
    code,
    name,
    ord: index + 1,
    aliases,
  }),
);

function normalizeAlias(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\./gu, "")
    .replace(/\s+/gu, " ")
    .replace(/^iii /u, "3 ")
    .replace(/^ii /u, "2 ")
    .replace(/^i /u, "1 ");
}

interface BookIndex {
  readonly byCode: ReadonlyMap<string, BibleBookSpec>;
  readonly byAlias: ReadonlyMap<string, BibleBookSpec>;
}

let cachedBookIndex: BookIndex | undefined;

function getBookIndex(): BookIndex {
  if (cachedBookIndex) return cachedBookIndex;
  const byCode = new Map<string, BibleBookSpec>();
  const byAlias = new Map<string, BibleBookSpec>();
  for (const book of BIBLE_BOOKS) {
    byCode.set(book.code.toLowerCase(), book);
    byAlias.set(normalizeAlias(book.code), book);
    byAlias.set(normalizeAlias(book.name), book);
    for (const alias of book.aliases) {
      const normalized = normalizeAlias(alias);
      byAlias.set(normalized, book);
      byAlias.set(normalized.replaceAll(" ", ""), book);
    }
  }
  cachedBookIndex = { byCode, byAlias };
  return cachedBookIndex;
}

export function lookupBibleBook(raw: string): BibleBookSpec | undefined {
  const { byCode, byAlias } = getBookIndex();
  const normalized = normalizeAlias(raw);
  return (
    byCode.get(raw.trim().toLowerCase()) ??
    byAlias.get(normalized) ??
    byAlias.get(normalized.replaceAll(" ", ""))
  );
}

export function verseKey(
  bookOrd: number,
  chapter: number,
  verse: number,
): number {
  return bookOrd * 1_000_000 + chapter * 1_000 + verse;
}

export interface ParsedScriptureRef {
  readonly book: string;
  readonly bookName: string;
  readonly bookOrd: number;
  readonly startChapter: number;
  readonly startVerse: number | null;
  readonly endChapter: number;
  readonly endVerse: number | null;
  readonly isWholeChapter: boolean;
  readonly osisRef: string;
  readonly displayLabel: string;
  readonly startVerseKey: number;
  readonly endVerseKey: number;
}

const OSIS_REF_RE =
  /^(?<book>[1-4]?[A-Za-z]+)\.(?<ch1>\d+)(?:\.(?<v1>\d+))?(?: ?[-\u2013\u2014] ?(?:(?<book2>[1-4]?[A-Za-z]+)\.)?(?<ch2>\d+)(?:\.(?<v2>\d+))?)?$/u;

const HUMAN_REF_RE =
  /^(?<book>(?:[1-4]|I{1,3}) ?[A-Za-z]+(?: of [A-Za-z]+)?|[A-Za-z]+(?: of [A-Za-z]+)?)\.? (?<ch1>\d+)(?: ?: ?(?<v1>\d+))?(?: ?[-\u2013\u2014] ?(?:(?<ch2>\d+) ?: ?)?(?<endNum>\d+))?$/u;

function buildParsedRef(
  book: BibleBookSpec,
  startChapter: number,
  startVerse: number | null,
  endChapter: number,
  endVerse: number | null,
  rawInput: string,
): Effect.Effect<ParsedScriptureRef, InvalidScriptureRefError> {
  if (
    startChapter < 1 ||
    endChapter < startChapter ||
    (startVerse === null) !== (endVerse === null) ||
    (startVerse !== null && startVerse < 1) ||
    (endVerse !== null && endVerse < 1) ||
    (startChapter === endChapter &&
      startVerse !== null &&
      endVerse !== null &&
      endVerse < startVerse)
  ) {
    return Effect.fail(
      new InvalidScriptureRefError({
        input: rawInput,
        message: `Invalid chapter or verse range in "${rawInput}".`,
      }),
    );
  }

  const isWholeChapter = startVerse === null && endVerse === null;
  const startKey = verseKey(book.ord, startChapter, startVerse ?? 1);
  const endKey = verseKey(book.ord, endChapter, endVerse ?? 999);

  let osisRef: string;
  let displayLabel: string;
  const singleChapterLabel = book.code === "Ps" ? "Psalm" : book.name;

  if (isWholeChapter) {
    if (startChapter === endChapter) {
      osisRef = `${book.code}.${startChapter}`;
      displayLabel = `${singleChapterLabel} ${startChapter}`;
    } else {
      osisRef = `${book.code}.${startChapter}-${book.code}.${endChapter}`;
      displayLabel = `${book.name} ${startChapter}\u2013${endChapter}`;
    }
  } else if (startChapter === endChapter && startVerse === endVerse) {
    osisRef = `${book.code}.${startChapter}.${startVerse}`;
    displayLabel = `${singleChapterLabel} ${startChapter}:${startVerse}`;
  } else if (startChapter === endChapter) {
    osisRef = `${book.code}.${startChapter}.${startVerse}-${book.code}.${endChapter}.${endVerse}`;
    displayLabel = `${singleChapterLabel} ${startChapter}:${startVerse}\u2013${endVerse}`;
  } else {
    osisRef = `${book.code}.${startChapter}.${startVerse}-${book.code}.${endChapter}.${endVerse}`;
    displayLabel = `${book.name} ${startChapter}:${startVerse}\u2013${endChapter}:${endVerse}`;
  }

  return Effect.succeed({
    book: book.code,
    bookName: book.name,
    bookOrd: book.ord,
    startChapter,
    startVerse,
    endChapter,
    endVerse,
    isWholeChapter,
    osisRef,
    displayLabel,
    startVerseKey: startKey,
    endVerseKey: endKey,
  });
}

export function parseScriptureRef(
  raw: string,
): Effect.Effect<ParsedScriptureRef, InvalidScriptureRefError> {
  const cleaned = raw.trim().replace(/\s+/gu, " ");
  if (cleaned.length === 0) {
    return Effect.fail(
      new InvalidScriptureRefError({
        input: raw,
        message: "Scripture reference must not be empty.",
      }),
    );
  }

  const osisMatch = OSIS_REF_RE.exec(cleaned);
  if (osisMatch?.groups?.book && osisMatch.groups.ch1) {
    const book = lookupBibleBook(osisMatch.groups.book);
    if (!book) {
      return Effect.fail(
        new InvalidScriptureRefError({
          input: raw,
          message: `Unknown Bible book "${osisMatch.groups.book}".`,
        }),
      );
    }
    if (osisMatch.groups.book2) {
      const endBook = lookupBibleBook(osisMatch.groups.book2);
      if (!endBook || endBook.code !== book.code) {
        return Effect.fail(
          new InvalidScriptureRefError({
            input: raw,
            message: `Cross-book ranges are not supported: "${raw}".`,
          }),
        );
      }
    }
    const ch1 = Number(osisMatch.groups.ch1);
    const v1 = osisMatch.groups.v1 ? Number(osisMatch.groups.v1) : null;
    const ch2 = osisMatch.groups.ch2 ? Number(osisMatch.groups.ch2) : ch1;
    const v2 = osisMatch.groups.v2
      ? Number(osisMatch.groups.v2)
      : osisMatch.groups.ch2
        ? null
        : v1;
    return buildParsedRef(book, ch1, v1, ch2, v2, raw);
  }

  const humanMatch = HUMAN_REF_RE.exec(cleaned);
  if (humanMatch?.groups?.book && humanMatch.groups.ch1) {
    const book = lookupBibleBook(humanMatch.groups.book);
    if (!book) {
      return Effect.fail(
        new InvalidScriptureRefError({
          input: raw,
          message: `Unknown Bible book "${humanMatch.groups.book}".`,
        }),
      );
    }
    const ch1 = Number(humanMatch.groups.ch1);
    const v1 = humanMatch.groups.v1 ? Number(humanMatch.groups.v1) : null;
    const ch2Raw = humanMatch.groups.ch2;
    const endRaw = humanMatch.groups.endNum;
    if (v1 === null) {
      if (ch2Raw !== undefined) {
        return Effect.fail(
          new InvalidScriptureRefError({
            input: raw,
            message: `Malformed range "${raw}".`,
          }),
        );
      }
      const ch2 = endRaw !== undefined ? Number(endRaw) : ch1;
      return buildParsedRef(book, ch1, null, ch2, null, raw);
    }
    if (endRaw === undefined) {
      return buildParsedRef(book, ch1, v1, ch1, v1, raw);
    }
    const ch2 = ch2Raw !== undefined ? Number(ch2Raw) : ch1;
    const v2 = Number(endRaw);
    return buildParsedRef(book, ch1, v1, ch2, v2, raw);
  }

  return Effect.fail(
    new InvalidScriptureRefError({
      input: raw,
      message: `Unrecognized Scripture reference "${raw}".`,
    }),
  );
}

export function tryParseScriptureRef(
  raw: string,
): Option.Option<ParsedScriptureRef> {
  return Effect.runSync(Effect.option(parseScriptureRef(raw)));
}
