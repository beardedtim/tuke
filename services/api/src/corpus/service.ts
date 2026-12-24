import {
  type BibleBookListResponse,
  type BibleBookSummary,
  type BibleChapterListResponse,
  CorpusItemNotFoundError,
  type CorpusWorkGroupListResponse,
  type CorpusWorkGroupSummary,
  type CorpusWorkSourceKey,
  InvalidCorpusQueryError,
  type InvalidScriptureRefError,
} from "@tuke/api-contract";
import { Context, Effect, Layer, Option, Predicate, Schema } from "effect";
import { SqlClient } from "effect/sql";
import {
  CorpusEmbedder,
  type CorpusEmbedderService,
  formatWhere,
} from "./embedding.ts";
import { CorpusDbError, CorpusEmbeddingError } from "./errors.ts";
import {
  type BibleBookSpec,
  lookupBibleBook,
  parseScriptureRef,
  verseKey,
} from "./osis.ts";
import type { ExtractedScripRef, ReadingBlock } from "./readers/types.d.ts";
import {
  type AlsoInEntry,
  foldDuplicateFingerprints,
  fuseRankingsRrf,
  HYBRID_DEPTH,
  RRF_K,
} from "./rrf.ts";
import { makeScriptureVerseSlicer } from "./scripture-verses.ts";
import {
  ERAS,
  eraByKey,
  PUBLIC_TO_STORED_SOURCE,
  type PublicSourceKey,
  SOURCE_SPECS,
  type SourceSpec,
  STORED_TO_PUBLIC_SOURCE,
  type StoredSourceKey,
  sourceSpec,
  traditionNames,
} from "./taxonomy.ts";
import {
  hasProfileEmbeddings,
  type VectorSearchParams,
  vectorSearch,
} from "./vector.ts";

type SearchMode = "any" | "all" | "phrase";
type NotesFilter = "include" | "exclude" | "only";
export type RetrievalMode = "bm25" | "vector" | "hybrid";

interface SearchScopeInput {
  readonly source: PublicSourceKey;
  readonly filters?: Readonly<Record<string, string>>;
}

interface SearchPassagesRequest {
  readonly query: string;
  readonly scopes?: ReadonlyArray<SearchScopeInput>;
  readonly mode?: SearchMode;
  readonly notes?: NotesFilter;
  readonly retrieval?: RetrievalMode;
  readonly limit?: number;
  readonly cursor?: string;
  readonly facets?: boolean;
}

interface PlacedPassageFields {
  readonly id: string;
  readonly source: PublicSourceKey;
  readonly kind: "text" | "note";
  readonly workId: string;
  readonly title: string;
  readonly where: string;
  readonly by: string;
  readonly era: string | null;
  readonly eraLabel: string | null;
  readonly traditions: ReadonlyArray<string>;
  readonly traditionLabels: ReadonlyArray<string>;
  readonly unitKey: string | null;
  readonly ref: string | null;
  readonly editorial: boolean;
}

interface SearchHit extends PlacedPassageFields {
  readonly authorId: string | null;
  readonly score: number;
  readonly snippet: string;
  readonly alsoIn: ReadonlyArray<AlsoInEntry>;
}

interface FacetValueCount {
  readonly key: string;
  readonly name: string;
  readonly count: number;
  readonly parent?: string;
}

interface SearchPassagesResponse {
  readonly total: number;
  readonly nextCursor: string | null;
  readonly retrievalUsed: RetrievalMode;
  readonly hits: ReadonlyArray<SearchHit>;
  readonly facets: Readonly<
    Record<string, Readonly<Record<string, ReadonlyArray<FacetValueCount>>>>
  >;
}

interface CorpusSourceOverview {
  readonly key: PublicSourceKey;
  readonly name: string;
  readonly description: string;
  readonly passages: number;
  readonly filters: ReadonlyArray<{
    readonly key: string;
    readonly name: string;
    readonly options: "fixed" | "per-search";
    readonly values: ReadonlyArray<{
      readonly key: string;
      readonly name: string;
      readonly count: number;
      readonly parent?: string;
    }>;
  }>;
}

interface CorpusOverview {
  readonly indexed: boolean;
  readonly totalPassages: number;
  readonly sources: ReadonlyArray<CorpusSourceOverview>;
}

interface FindAuthorsRequest {
  readonly name?: string;
  readonly source?: PublicSourceKey;
  readonly era?: string;
  readonly tradition?: string;
  readonly limit?: number;
}

interface CorpusAuthorSummary {
  readonly key: string;
  readonly name: string;
  readonly era: string | null;
  readonly eraLabel: string | null;
  readonly traditions: ReadonlyArray<string>;
  readonly traditionLabels: ReadonlyArray<string>;
  readonly passages: number;
}

interface PassageDetail extends PlacedPassageFields {
  readonly text: string;
  readonly notes: ReadonlyArray<string>;
  readonly previousId: string | null;
  readonly nextId: string | null;
}

interface ReadScriptureRequest {
  readonly ref: string;
  readonly translations?: ReadonlyArray<string>;
}

interface ScriptureVerseEntry {
  readonly translation: string;
  readonly translationName: string;
  readonly ref: string;
  readonly label: string;
  readonly heading: string;
  readonly text: string;
  readonly blocks: ReadonlyArray<ReadingBlock>;
  readonly footnotes: ReadonlyArray<string>;
}

interface ScriptureCrossRefEntry {
  readonly fromRef: string;
  readonly toRef: string;
  readonly votes: number;
}

interface CitingClassicEntry {
  readonly workId: string;
  readonly title: string;
  readonly authorName: string;
  readonly unitKey: string;
  readonly passageUuid: string | null;
  readonly osisRef: string;
  readonly rawCitation: string;
}

interface ScriptureReadingResponse {
  readonly osisRef: string;
  readonly displayLabel: string;
  readonly book: string;
  readonly bookName: string;
  readonly startChapter: number;
  readonly endChapter: number;
  readonly isWholeChapter: boolean;
  readonly prevChapterRef: string | null;
  readonly nextChapterRef: string | null;
  readonly verses: ReadonlyArray<ScriptureVerseEntry>;
  readonly crossReferences: ReadonlyArray<ScriptureCrossRefEntry>;
  readonly citingClassics: ReadonlyArray<CitingClassicEntry>;
}

interface ListWorksRequest {
  readonly source?: PublicSourceKey;
  readonly author?: string;
  readonly era?: string;
  readonly tradition?: string;
  readonly collection?: string;
  readonly group?: string;
  readonly query?: string;
  readonly limit?: number;
  readonly cursor?: string;
}

interface BrowsePageRequest {
  readonly limit?: number;
  readonly cursor?: string;
}

interface ListWorkGroupsRequest extends BrowsePageRequest {
  readonly source: CorpusWorkSourceKey;
}

interface WorkSummary {
  readonly source: PublicSourceKey;
  readonly workId: string;
  readonly title: string;
  readonly collection: string;
  readonly collectionName: string;
  readonly authorId: string | null;
  readonly authorName: string;
  readonly credit: string | null;
  readonly era: string | null;
  readonly eraLabel: string | null;
  readonly traditions: ReadonlyArray<string>;
  readonly passageCount: number;
}

interface WorkListResponse {
  readonly nextCursor: string | null;
  readonly works: ReadonlyArray<WorkSummary>;
}

interface WorkOutlineNode {
  readonly unitKey: string;
  readonly parentKey: string | null;
  readonly ord: number;
  readonly depth: number;
  readonly kind: string;
  readonly title: string;
  readonly editorial: boolean;
  readonly hasNotes: boolean;
}

interface WorkOutlineResponse {
  readonly work: WorkSummary;
  readonly units: ReadonlyArray<WorkOutlineNode>;
}

interface WorkUnitResponse {
  readonly work: WorkSummary;
  readonly unitKey: string;
  readonly title: string;
  readonly sectionPath: ReadonlyArray<string>;
  readonly editorial: boolean;
  readonly blocks: ReadonlyArray<ReadingBlock>;
  readonly notes: ReadonlyArray<string>;
  readonly scripRefs: ReadonlyArray<ExtractedScripRef>;
  readonly prevUnitKey: string | null;
  readonly nextUnitKey: string | null;
}

export interface CorpusServiceShape {
  readonly describeCorpus: () => Effect.Effect<CorpusOverview, CorpusDbError>;
  readonly findAuthors: (
    request?: FindAuthorsRequest,
  ) => Effect.Effect<ReadonlyArray<CorpusAuthorSummary>, CorpusDbError>;
  readonly searchPassages: (
    request: SearchPassagesRequest,
  ) => Effect.Effect<
    SearchPassagesResponse,
    InvalidCorpusQueryError | CorpusDbError | CorpusEmbeddingError
  >;
  readonly getPassage: (
    passageId: string,
  ) => Effect.Effect<
    PassageDetail,
    InvalidCorpusQueryError | CorpusItemNotFoundError | CorpusDbError
  >;
  readonly readScripture: (
    request: ReadScriptureRequest,
  ) => Effect.Effect<
    ScriptureReadingResponse,
    InvalidScriptureRefError | CorpusItemNotFoundError | CorpusDbError
  >;
  readonly listBibleBooks: (
    request?: BrowsePageRequest,
  ) => Effect.Effect<
    BibleBookListResponse,
    InvalidCorpusQueryError | CorpusDbError
  >;
  readonly listBibleChapters: (
    book: string,
    request?: BrowsePageRequest,
  ) => Effect.Effect<
    BibleChapterListResponse,
    InvalidCorpusQueryError | CorpusItemNotFoundError | CorpusDbError
  >;
  readonly listWorkGroups: (
    request: ListWorkGroupsRequest,
  ) => Effect.Effect<
    CorpusWorkGroupListResponse,
    InvalidCorpusQueryError | CorpusDbError
  >;
  readonly listWorks: (
    request?: ListWorksRequest,
  ) => Effect.Effect<WorkListResponse, InvalidCorpusQueryError | CorpusDbError>;
  readonly getWorkOutline: (
    source: PublicSourceKey,
    workId: string,
  ) => Effect.Effect<
    WorkOutlineResponse,
    CorpusItemNotFoundError | CorpusDbError
  >;
  readonly readWorkUnit: (
    source: PublicSourceKey,
    workId: string,
    unitKey: string,
  ) => Effect.Effect<WorkUnitResponse, CorpusItemNotFoundError | CorpusDbError>;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const MODE_OPERATORS: Readonly<Record<SearchMode, string>> = {
  any: "|||",
  all: "&&&",
  phrase: "###",
};
const AUTHORED_FILTERS = new Set(["author", "era", "tradition"]);

const CursorPayloadSchema = Schema.fromJsonString(
  Schema.Struct({ offset: Schema.Int }),
);

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ offset }), "utf8").toString("base64url");
}

function decodeCursor(
  raw: string | undefined,
): Effect.Effect<number, InvalidCorpusQueryError> {
  if (raw === undefined) return Effect.succeed(0);
  return Effect.try({
    try: () => Buffer.from(raw, "base64url").toString("utf8"),
    catch: () =>
      new InvalidCorpusQueryError({
        code: "invalid_cursor",
        message: "Invalid pagination cursor.",
      }),
  }).pipe(
    Effect.flatMap((text) =>
      Schema.decodeUnknownEffect(CursorPayloadSchema)(text).pipe(
        Effect.mapError(
          () =>
            new InvalidCorpusQueryError({
              code: "invalid_cursor",
              message: "Invalid pagination cursor.",
            }),
        ),
      ),
    ),
    Effect.flatMap((decoded) =>
      decoded.offset >= 0
        ? Effect.succeed(decoded.offset)
        : Effect.fail(
            new InvalidCorpusQueryError({
              code: "invalid_cursor",
              message: "Cursor offset must be non-negative.",
            }),
          ),
    ),
  );
}

function normalizeSearchText(raw: string): string {
  return raw
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .trim();
}

function formatBy(row: {
  readonly credit: string | null;
  readonly editorial: boolean;
  readonly authorName: string;
  readonly collectionName: string;
}): string {
  if (row.credit === "single") {
    return row.editorial
      ? `editorial matter, in a book by ${row.authorName}`
      : row.authorName;
  }
  if (row.credit === "anonymous") return "anonymous";
  if (row.credit === "mixed") return "mixed authorship";
  return row.collectionName;
}

function isUndefinedTableError(cause: unknown): boolean {
  let cur: unknown = cause;
  for (let i = 0; i < 5 && Predicate.isObject(cur); i += 1) {
    if (
      cur.code === "42P01" ||
      String(cur.message ?? "").includes("does not exist")
    ) {
      return true;
    }
    cur = "reason" in cur ? cur.reason : "cause" in cur ? cur.cause : undefined;
  }
  return false;
}

interface FilterCountInput {
  readonly sourceCounts: ReadonlyMap<PublicSourceKey, number>;
  readonly eraBySource: ReadonlyMap<string, number>;
  readonly traditionBySource: ReadonlyMap<string, number>;
  readonly collectionBySource: ReadonlyMap<string, number>;
  readonly collectionNameBySource: ReadonlyMap<string, string>;
}

function recordOverviewRow(
  acc: {
    readonly sourceCounts: Map<PublicSourceKey, number>;
    readonly eraBySource: Map<string, number>;
    readonly traditionBySource: Map<string, number>;
    readonly collectionBySource: Map<string, number>;
    readonly collectionNameBySource: Map<string, string>;
  },
  row: {
    readonly source: PublicSourceKey;
    readonly count: number;
    readonly editorial: boolean;
    readonly era: string | null;
    readonly traditions: ReadonlyArray<string>;
    readonly collection: string;
    readonly collectionName: string | null;
  },
): void {
  acc.sourceCounts.set(
    row.source,
    (acc.sourceCounts.get(row.source) ?? 0) + row.count,
  );
  if (row.collection) {
    const ck = `${row.source}:${row.collection}`;
    acc.collectionBySource.set(
      ck,
      (acc.collectionBySource.get(ck) ?? 0) + row.count,
    );
    if (row.collectionName) {
      acc.collectionNameBySource.set(ck, row.collectionName);
    }
  }
  if (row.editorial) return;
  if (row.era) {
    const ek = `${row.source}:${row.era}`;
    acc.eraBySource.set(ek, (acc.eraBySource.get(ek) ?? 0) + row.count);
  }
  for (const t of row.traditions) {
    const tk = `${row.source}:${t}`;
    acc.traditionBySource.set(
      tk,
      (acc.traditionBySource.get(tk) ?? 0) + row.count,
    );
  }
}

function makeOverviewAccumulator() {
  return {
    sourceCounts: new Map<PublicSourceKey, number>(),
    eraBySource: new Map<string, number>(),
    traditionBySource: new Map<string, number>(),
    collectionBySource: new Map<string, number>(),
    collectionNameBySource: new Map<string, string>(),
  };
}

function buildTranslationFilterValues(stats: FilterCountInput) {
  const values: Array<{
    readonly key: string;
    readonly name: string;
    readonly count: number;
  }> = [];
  for (const [ck, count] of stats.collectionBySource) {
    if (ck.startsWith("bible:")) {
      const key = ck.slice("bible:".length);
      values.push({
        key,
        name: stats.collectionNameBySource.get(ck) ?? key,
        count,
      });
    }
  }
  return values.toSorted((a, b) => a.key.localeCompare(b.key));
}

function buildOverview(stats: FilterCountInput): CorpusOverview {
  let totalPassages = 0;
  for (const count of stats.sourceCounts.values()) {
    totalPassages += count;
  }
  return {
    indexed: totalPassages > 0,
    totalPassages,
    sources: SOURCE_SPECS.map((spec) => ({
      key: spec.key,
      name: spec.name,
      description: spec.description,
      passages: stats.sourceCounts.get(spec.key) ?? 0,
      filters: spec.filters.map((f) => ({
        key: f.key,
        name: f.name,
        options: f.options,
        values:
          f.key === "translation"
            ? buildTranslationFilterValues(stats)
            : f.values.map((v) => {
                const mapKey = `${spec.key}:${v.key}`;
                const count =
                  f.key === "era"
                    ? (stats.eraBySource.get(mapKey) ?? 0)
                    : f.key === "tradition"
                      ? (stats.traditionBySource.get(mapKey) ?? 0)
                      : (stats.collectionBySource.get(mapKey) ?? 0);
                return {
                  key: v.key,
                  name: v.name,
                  count,
                  ...(v.parent ? { parent: v.parent } : {}),
                };
              }),
      })),
    })),
  };
}

function emptyOverview(): CorpusOverview {
  return buildOverview({
    sourceCounts: new Map(),
    eraBySource: new Map(),
    traditionBySource: new Map(),
    collectionBySource: new Map(),
    collectionNameBySource: new Map(),
  });
}

function validateScopes(
  scopes: ReadonlyArray<SearchScopeInput> | undefined,
): Effect.Effect<
  ReadonlyArray<{
    readonly spec: SourceSpec;
    readonly filters: Readonly<Record<string, string>>;
  }>,
  InvalidCorpusQueryError
> {
  const effective: ReadonlyArray<SearchScopeInput> =
    scopes && scopes.length > 0
      ? scopes
      : SOURCE_SPECS.map((spec) => ({ source: spec.key, filters: {} }));

  const seen = new Set<string>();
  const checked: Array<{
    spec: SourceSpec;
    filters: Record<string, string>;
  }> = [];

  for (const scope of effective) {
    const spec = sourceSpec(scope.source);
    if (!spec) {
      return Effect.fail(
        new InvalidCorpusQueryError({
          code: "unknown_source",
          message: `Unknown corpus source "${scope.source}".`,
          source: scope.source,
        }),
      );
    }
    if (seen.has(spec.key)) {
      return Effect.fail(
        new InvalidCorpusQueryError({
          code: "unknown_source",
          message: `Source "${spec.key}" was specified more than once.`,
          source: spec.key,
        }),
      );
    }
    seen.add(spec.key);
    const cleanedFilters: Record<string, string> = {};
    for (const [key, value] of Object.entries(scope.filters ?? {})) {
      const declared = spec.filters.find((f) => f.key === key);
      if (!declared) {
        return Effect.fail(
          new InvalidCorpusQueryError({
            code: "unknown_filter",
            message: `Source "${spec.key}" has no filter "${key}".`,
            source: spec.key,
            filter: key,
          }),
        );
      }
      if (value.trim().length === 0 || value.includes("\0")) {
        return Effect.fail(
          new InvalidCorpusQueryError({
            code: "invalid_value",
            message: `Filter "${key}" for "${spec.key}" must be a non-empty string.`,
            source: spec.key,
            filter: key,
          }),
        );
      }
      cleanedFilters[key] = value.trim();
    }
    checked.push({ spec, filters: cleanedFilters });
  }

  return Effect.succeed(checked);
}

interface CandidateHit extends SearchHit {
  readonly fingerprint: string | null;
}

interface Bm25Result {
  readonly total: number;
  readonly candidates: ReadonlyArray<CandidateHit>;
  readonly facets: SearchPassagesResponse["facets"];
}

function emptySearchResponse(
  retrievalUsed: RetrievalMode,
): SearchPassagesResponse {
  return {
    total: 0,
    nextCursor: null,
    retrievalUsed,
    hits: [],
    facets: {},
  };
}

function sliceRankedResponse(
  dedupedAll: ReadonlyArray<SearchHit>,
  offset: number,
  limit: number,
  retrievalUsed: RetrievalMode,
  total: number,
  facets: SearchPassagesResponse["facets"],
): SearchPassagesResponse {
  const hits = dedupedAll.slice(offset, offset + limit);
  const nextOffset = offset + hits.length;
  return {
    total,
    nextCursor:
      nextOffset < dedupedAll.length ? encodeCursor(nextOffset) : null,
    retrievalUsed,
    hits,
    facets,
  };
}

function bm25PageResponse(
  bm25: Bm25Result,
  offset: number,
  limit: number,
): SearchPassagesResponse {
  const hits = foldDuplicateFingerprints(bm25.candidates, limit);
  const nextOffset = offset + limit;
  return {
    total: bm25.total,
    nextCursor: nextOffset < bm25.total ? encodeCursor(nextOffset) : null,
    retrievalUsed: "bm25",
    hits,
    facets: bm25.facets,
  };
}

function validateSearchInput(request: SearchPassagesRequest) {
  return Effect.gen(function* () {
    const query = request.query.trim().replace(/\s+/gu, " ");
    if (query.length === 0) {
      return yield* new InvalidCorpusQueryError({
        code: "empty_query",
        message: "Search query must not be empty.",
      });
    }
    if (query.includes("\0")) {
      return yield* new InvalidCorpusQueryError({
        code: "invalid_value",
        message: "Search query must not contain NUL bytes.",
      });
    }
    const mode: SearchMode = request.mode ?? "any";
    const notes: NotesFilter = request.notes ?? "include";
    const limit = request.limit ?? 10;
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      return yield* new InvalidCorpusQueryError({
        code: "invalid_value",
        message: "limit must be an integer between 1 and 50.",
      });
    }
    const offset = yield* decodeCursor(request.cursor);
    const checkedScopes = yield* validateScopes(request.scopes);
    return { query, mode, notes, limit, offset, checkedScopes };
  });
}

function optString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function reqString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function eraLabelFor(era: string | null): string | null {
  return era ? (eraByKey(era)?.label ?? null) : null;
}

function resolveKind(value: unknown): "text" | "note" {
  return value === "note" ? "note" : "text";
}

function clampLimit(
  limit: number | undefined,
  fallback: number,
  max: number,
): number {
  return Math.min(Math.max(limit ?? fallback, 1), max);
}

function paginateSlice<T>(
  items: ReadonlyArray<T>,
  offset: number,
  limit: number,
): { readonly items: T[]; readonly nextCursor: string | null } {
  return {
    items: items.slice(offset, offset + limit),
    nextCursor:
      offset + limit < items.length ? encodeCursor(offset + limit) : null,
  };
}

function formatBibleChapterLabel(spec: BibleBookSpec, chapter: number): string {
  return `${spec.code === "Ps" ? "Psalm" : spec.name} ${chapter}`;
}

function finalizeBibleBooks(
  chapterCounts: ReadonlyMap<string, number>,
  offset: number,
  limit: number,
): BibleBookListResponse {
  const byCode = new Map<string, BibleBookSummary>();
  for (const [rawBook, count] of chapterCounts) {
    if (count < 1) continue;
    const spec = lookupBibleBook(rawBook);
    if (!spec) continue;
    const prev = byCode.get(spec.code);
    byCode.set(spec.code, {
      book: spec.code,
      bookName: spec.name,
      ord: spec.ord,
      chapterCount: Math.max(prev?.chapterCount ?? 0, count),
    });
  }
  const ordered = Array.from(byCode.values()).toSorted((a, b) => a.ord - b.ord);
  const paged = paginateSlice(ordered, offset, limit);
  return { nextCursor: paged.nextCursor, books: paged.items };
}

function buildBibleChapterResponse(
  spec: BibleBookSpec,
  chapters: ReadonlyArray<number>,
  offset: number,
  limit: number,
): Effect.Effect<BibleChapterListResponse, CorpusItemNotFoundError> {
  const uniquePositive = Array.from(
    new Set(chapters.filter((ch) => Number.isInteger(ch) && ch >= 1)),
  ).toSorted((a, b) => a - b);
  if (uniquePositive.length === 0) {
    return Effect.fail(
      new CorpusItemNotFoundError({
        kind: "book",
        identifier: spec.code,
        message: `No indexed chapters found for "${spec.name}".`,
      }),
    );
  }
  const paged = paginateSlice(
    uniquePositive.map((chapter) => ({
      chapter,
      ref: `${spec.code}.${chapter}`,
      label: formatBibleChapterLabel(spec, chapter),
    })),
    offset,
    limit,
  );
  return Effect.succeed({
    book: spec.code,
    bookName: spec.name,
    nextCursor: paged.nextCursor,
    chapters: paged.items,
  });
}

function requireKnownBibleBook(
  book: string,
): Effect.Effect<BibleBookSpec, CorpusItemNotFoundError> {
  const spec = lookupBibleBook(book);
  return spec
    ? Effect.succeed(spec)
    : Effect.fail(
        new CorpusItemNotFoundError({
          kind: "book",
          identifier: book.trim(),
          message: `Unknown Bible book "${book}".`,
        }),
      );
}

function extractBookChapter(
  raw: string,
): { readonly book: BibleBookSpec; readonly chapter: number } | null {
  const [bookCode, chapterText] = raw
    .slice(raw.lastIndexOf("/") + 1)
    .split(".");
  const book = lookupBibleBook(String(bookCode));
  const chapter = Number(chapterText);
  return book && Number.isInteger(chapter) && chapter >= 1
    ? { book, chapter }
    : null;
}

function deriveDocumentWorkGroup(doc: {
  readonly authorId: string | null;
  readonly authorName: string;
  readonly collection: string;
  readonly collectionName: string;
}): {
  readonly key: string;
  readonly kind: "author" | "collection";
  readonly label: string;
} {
  const authorName = doc.authorName.trim();
  if (authorName.length > 0) {
    return {
      key: `author:${authorName}`,
      kind: "author",
      label: authorName,
    };
  }
  const authorId = (doc.authorId ?? "").trim();
  if (authorId.length > 0) {
    return {
      key: `author-id:${authorId}`,
      kind: "author",
      label: authorId,
    };
  }
  const collection = doc.collection.trim();
  const collectionName = doc.collectionName.trim();
  return {
    key: `collection:${collection}`,
    kind: "collection",
    label: collectionName || collection || "General",
  };
}

type WorkGroupFilter = {
  readonly clauseSql: string;
  readonly value: string;
  readonly key: string;
};

function parseWorkGroupFilter(
  raw: string,
): Effect.Effect<WorkGroupFilter, InvalidCorpusQueryError> {
  if (raw.startsWith("author:")) {
    const value = raw.slice("author:".length).trim();
    if (value.length > 0) {
      return Effect.succeed({
        clauseSql: "BTRIM(author_name) = $2",
        value,
        key: `author:${value}`,
      });
    }
  } else if (raw.startsWith("author-id:")) {
    const value = raw.slice("author-id:".length).trim();
    if (value.length > 0) {
      return Effect.succeed({
        clauseSql:
          "NULLIF(BTRIM(author_name), '') IS NULL AND BTRIM(author_id) = $2",
        value,
        key: `author-id:${value}`,
      });
    }
  } else if (raw.startsWith("collection:")) {
    const value = raw.slice("collection:".length).trim();
    return Effect.succeed({
      clauseSql:
        "NULLIF(BTRIM(author_name), '') IS NULL AND NULLIF(BTRIM(author_id), '') IS NULL AND BTRIM(collection) = $2",
      value,
      key: `collection:${value}`,
    });
  }
  return Effect.fail(
    new InvalidCorpusQueryError({
      code: "invalid_value",
      message: `Invalid work group "${raw}".`,
    }),
  );
}

function toStringArray(value: unknown): ReadonlyArray<string> {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

function toWorkSummary(row: Record<string, unknown>): WorkSummary {
  const stored = reqString(row.source) as StoredSourceKey;
  const era = optString(row.era);
  return {
    source: STORED_TO_PUBLIC_SOURCE[stored] ?? "ccel",
    workId: reqString(row.external_id),
    title: reqString(row.title),
    collection: reqString(row.collection),
    collectionName: reqString(row.collection_name),
    authorId: optString(row.author_id),
    authorName: reqString(row.author_name),
    credit: optString(row.credit),
    era,
    eraLabel: eraLabelFor(era),
    traditions: toStringArray(row.traditions),
    passageCount: Number(row.passage_count ?? 0),
  };
}

function toCandidateHit(row: Record<string, unknown>): CandidateHit {
  const stored = reqString(row.source) as StoredSourceKey;
  const sectionPath = toStringArray(row.section_path);
  const traditions = toStringArray(row.traditions);
  const era = optString(row.era);
  const credit = optString(row.credit);
  const editorial = Boolean(row.editorial);
  const title = reqString(row.title);
  const authorName = reqString(row.author_name);
  const collection = reqString(row.collection);
  const collectionName = reqString(row.collection_name);
  const label = reqString(row.label);

  return {
    id: reqString(row.uuid),
    source: STORED_TO_PUBLIC_SOURCE[stored] ?? "ccel",
    kind: resolveKind(row.kind),
    workId: reqString(row.external_id),
    title,
    where: formatWhere({
      source: stored,
      title,
      label,
      collection,
      sectionPath,
    }),
    by: formatBy({ credit, editorial, authorName, collectionName }),
    authorId: optString(row.author_id),
    era,
    eraLabel: eraLabelFor(era),
    traditions,
    traditionLabels: traditionNames(traditions),
    unitKey: optString(row.unit_key),
    ref: optString(row.ref),
    editorial,
    score: Number(row.score ?? 0),
    snippet: reqString(row.snippet) || reqString(row.body),
    alsoIn: [],
    fingerprint: optString(row.fingerprint),
  };
}

function chapterSiblingRef(
  book: string,
  chapter: number,
  delta: number,
): string | null {
  const next = chapter + delta;
  return next >= 1 ? `${book}.${next}` : null;
}

function safeParseJsonArray<T>(raw: unknown): ReadonlyArray<T> {
  if (Array.isArray(raw)) return raw as ReadonlyArray<T>;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? (parsed as ReadonlyArray<T>) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function makePgService(
  sql: SqlClient.SqlClient,
  maybeEmbedder: Option.Option<CorpusEmbedderService>,
): CorpusServiceShape {
  const queryDb = <A extends object = Record<string, unknown>>(
    statement: string,
    params?: ReadonlyArray<unknown>,
  ) =>
    sql.unsafe<A>(statement, params ? [...params] : undefined).pipe(
      Effect.mapError(
        (cause) =>
          new CorpusDbError({
            message: "Corpus database query failed.",
            cause,
          }),
      ),
    );

  const describeCorpus = Effect.fn("CorpusService.describeCorpus")(
    function* () {
      const statRows = yield* queryDb<{
        readonly source: string;
        readonly editorial: boolean;
        readonly era: string | null;
        readonly traditions: ReadonlyArray<string>;
        readonly collection: string;
        readonly collection_name: string | null;
        readonly count: string | number;
      }>(
        `SELECT d.source, p.editorial, d.era, d.traditions, d.collection,
                MAX(d.collection_name) AS collection_name,
                COUNT(*)::int AS count
         FROM corpus_passages p
         JOIN corpus_documents d ON d.id = p.document_id
         GROUP BY d.source, p.editorial, d.era, d.traditions, d.collection`,
      ).pipe(
        Effect.catchTag("CorpusDbError", (err) =>
          isUndefinedTableError(err.cause)
            ? Effect.succeed(null)
            : Effect.fail(err),
        ),
      );
      if (statRows === null) return emptyOverview();

      const acc = makeOverviewAccumulator();
      for (const row of statRows) {
        recordOverviewRow(acc, {
          source:
            STORED_TO_PUBLIC_SOURCE[row.source as StoredSourceKey] ?? "ccel",
          count: Number(row.count),
          editorial: Boolean(row.editorial),
          era: row.era,
          traditions: toStringArray(row.traditions),
          collection: row.collection,
          collectionName: optString(row.collection_name),
        });
      }
      return buildOverview(acc);
    },
  );

  const findAuthors = Effect.fn("CorpusService.findAuthors")(function* (
    request: FindAuthorsRequest = {},
  ) {
    const limit = clampLimit(request.limit, 20, 100);
    const storedSource = PUBLIC_TO_STORED_SOURCE[request.source ?? "ccel"];
    const rows = yield* queryDb<{
      readonly author_id: string;
      readonly author_name: string;
      readonly era: string | null;
      readonly traditions: ReadonlyArray<string>;
      readonly passages: string | number;
    }>(
      `SELECT d.author_id, MAX(d.author_name) AS author_name, MAX(d.era) AS era,
              d.traditions, SUM(d.passage_count)::int AS passages
       FROM corpus_documents d
       WHERE d.source = $1 AND d.credit = 'single' AND d.author_id IS NOT NULL
         AND ($2::text IS NULL OR d.era = $2)
         AND ($3::text IS NULL OR $3 = ANY(d.traditions))
       GROUP BY d.author_id, d.traditions
       ORDER BY passages DESC, author_name ASC`,
      [storedSource, request.era ?? null, request.tradition ?? null],
    );

    const needle = request.name ? normalizeSearchText(request.name) : "";
    return rows
      .filter((row) =>
        needle.length === 0
          ? true
          : normalizeSearchText(row.author_name).includes(needle) ||
            normalizeSearchText(row.author_id).includes(needle),
      )
      .slice(0, limit)
      .map((row) => {
        const traditions = toStringArray(row.traditions);
        const era = optString(row.era);
        return {
          key: reqString(row.author_id),
          name: reqString(row.author_name),
          era,
          eraLabel: eraLabelFor(era),
          traditions,
          traditionLabels: traditionNames(traditions),
          passages: Number(row.passages),
        };
      });
  });

  const searchPassages = Effect.fn("CorpusService.searchPassages")(function* (
    request: SearchPassagesRequest,
  ) {
    const { query, mode, notes, limit, offset, checkedScopes } =
      yield* validateSearchInput(request);
    const requestedRetrieval: RetrievalMode = request.retrieval ?? "hybrid";

    const params: unknown[] = [query];
    const whereParts: string[] = [`p.body ${MODE_OPERATORS[mode]} $1`];
    if (notes !== "include") {
      params.push(notes === "only" ? "note" : "text");
      whereParts.push(`p.kind === $${params.length}`);
    }

    const scopeBlocks: string[] = [];
    const vectorScopes: Array<VectorSearchParams["scopes"][number]> = [];
    for (const { spec, filters } of checkedScopes) {
      const stored = PUBLIC_TO_STORED_SOURCE[spec.key];
      const filterEntries = Object.entries(filters);
      if (filterEntries.length === 0) {
        params.push(stored);
        scopeBlocks.push(`p.source === $${params.length}::pdb.const(0)`);
        vectorScopes.push({
          storedSource: stored,
          documentIds: null,
          excludeEditorial: false,
        });
        continue;
      }

      const docClauses = ["source = $1"];
      const docParams: unknown[] = [stored];
      for (const [k, v] of filterEntries) {
        docParams.push(k === "translation" ? v.toUpperCase() : v);
        const pIdx = `$${docParams.length}`;
        if (k === "author") {
          docClauses.push(`credit = 'single' AND author_id = ${pIdx}`);
        } else if (k === "era") {
          docClauses.push(`era = ${pIdx}`);
        } else if (k === "tradition") {
          docClauses.push(`${pIdx} = ANY(traditions)`);
        } else {
          docClauses.push(`collection = ${pIdx}`);
        }
      }

      const docRows = yield* queryDb<{ readonly id: string | number }>(
        `SELECT id FROM corpus_documents WHERE ${docClauses.join(" AND ")}`,
        docParams,
      );
      if (docRows.length === 0) continue;

      const docIds = docRows.map((r) => Number(r.id));
      const excludeEditorial = filterEntries.some(([k]) =>
        AUTHORED_FILTERS.has(k),
      );
      params.push(stored);
      const sourceClause = `p.source === $${params.length}::pdb.const(0)`;
      params.push(docIds);
      const parts = [
        sourceClause,
        `p.document_id @@@ pdb.term_set($${params.length}::bigint[])::pdb.const(0)`,
      ];
      if (excludeEditorial) {
        parts.push("p.editorial @@@ pdb.term(false)::pdb.const(0)");
      }
      scopeBlocks.push(`(${parts.join(" AND ")})`);
      vectorScopes.push({
        storedSource: stored,
        documentIds: docIds,
        excludeEditorial,
      });
    }

    const runBm25Search = (
      bm25Offset: number,
      bm25Limit: number,
    ): Effect.Effect<Bm25Result, CorpusDbError> =>
      Effect.gen(function* () {
        const fullWhere = [...whereParts, `(${scopeBlocks.join(" OR ")})`].join(
          " AND ",
        );
        const countRows = yield* queryDb<{ readonly total: string | number }>(
          `SELECT COUNT(*)::int AS total FROM corpus_passages p WHERE ${fullWhere}`,
          params,
        );
        const total = Number(countRows[0]?.total ?? 0);

        const hitParams = [...params, bm25Limit, bm25Offset];
        const hitRows = yield* queryDb<Record<string, unknown>>(
          `WITH ranked AS (
             SELECT p.id, pdb.score(p.id) AS score,
                    pdb.snippet(p.body, max_num_chars => 300) AS snippet
             FROM corpus_passages p
             WHERE ${fullWhere}
             ORDER BY score DESC, p.id
             LIMIT $${hitParams.length - 1} OFFSET $${hitParams.length}
           )
           SELECT p.uuid, d.source, p.kind, d.external_id, d.title, d.author_id,
                  d.author_name, d.credit, d.era, d.traditions, d.collection,
                  d.collection_name, p.section_path, p.unit_key, p.ref, p.label,
                  p.editorial, p.body, p.fingerprint, r.score,
                  COALESCE(r.snippet, p.body) AS snippet
           FROM ranked r
           JOIN corpus_passages p ON p.id = r.id
           JOIN corpus_documents d ON d.id = p.document_id
           ORDER BY r.score DESC, p.id`,
          hitParams,
        );

        const facets: Record<string, Record<string, FacetValueCount[]>> = {};
        if (request.facets !== false) {
          const facetRows = yield* queryDb<{
            readonly source: string;
            readonly n: string | number;
            readonly editorial: boolean;
            readonly credit: string | null;
            readonly author_id: string | null;
            readonly author_name: string | null;
            readonly era: string | null;
            readonly traditions: ReadonlyArray<string>;
            readonly collection: string;
            readonly collection_name: string;
          }>(
            `WITH m AS (
               SELECT p.document_id, p.editorial, COUNT(*)::int AS n
               FROM corpus_passages p
               WHERE ${whereParts.join(" AND ")}
               GROUP BY p.document_id, p.editorial
             )
             SELECT d.source, m.n, m.editorial, d.credit, d.author_id, d.author_name,
                    d.era, d.traditions, d.collection, d.collection_name
             FROM m JOIN corpus_documents d ON d.id = m.document_id`,
            params.slice(0, whereParts.length),
          );
          for (const { spec } of checkedScopes) {
            const stored = PUBLIC_TO_STORED_SOURCE[spec.key];
            const bucket: Record<string, FacetValueCount[]> = {};
            const eraCounts = new Map<string, number>();
            const authorCounts = new Map<
              string,
              { name: string; count: number }
            >();
            const colCounts = new Map<
              string,
              { name: string; count: number }
            >();
            for (const r of facetRows) {
              if (r.source !== stored) continue;
              const n = Number(r.n);
              if (
                (stored === "biblegateway" || stored === "sefaria") &&
                r.collection
              ) {
                const prev = colCounts.get(r.collection);
                colCounts.set(r.collection, {
                  name: r.collection_name || r.collection,
                  count: (prev?.count ?? 0) + n,
                });
              }
              if (r.editorial) continue;
              if (r.era) eraCounts.set(r.era, (eraCounts.get(r.era) ?? 0) + n);
              if (r.credit === "single" && r.author_id) {
                const prev = authorCounts.get(r.author_id);
                authorCounts.set(r.author_id, {
                  name: r.author_name || r.author_id,
                  count: (prev?.count ?? 0) + n,
                });
              }
            }
            if (spec.filters.some((f) => f.key === "era")) {
              bucket.era = ERAS.filter(
                (e) => (eraCounts.get(e.key) ?? 0) > 0,
              ).map((e) => ({
                key: e.key,
                name: e.label,
                count: eraCounts.get(e.key) ?? 0,
              }));
            }
            if (spec.filters.some((f) => f.key === "author")) {
              bucket.author = Array.from(authorCounts.entries())
                .map(([key, val]) => ({
                  key,
                  name: val.name,
                  count: val.count,
                }))
                .toSorted(
                  (a, b) => b.count - a.count || a.name.localeCompare(b.name),
                )
                .slice(0, 20);
            }
            if (spec.filters.some((f) => f.key === "translation")) {
              bucket.translation = Array.from(colCounts.entries()).map(
                ([key, val]) => ({ key, name: val.name, count: val.count }),
              );
            }
            if (spec.filters.some((f) => f.key === "collection")) {
              bucket.collection = Array.from(colCounts.entries()).map(
                ([key, val]) => ({ key, name: val.name, count: val.count }),
              );
            }
            facets[spec.key] = bucket;
          }
        }

        return {
          total,
          candidates: hitRows.map(toCandidateHit),
          facets,
        };
      });

    const respondBm25 = (
      reason?: "unconfigured" | "no_embeddings" | "embedder_error",
      bm25?: Bm25Result,
      detail?: string,
    ): Effect.Effect<SearchPassagesResponse, CorpusDbError> =>
      Effect.gen(function* () {
        if (reason !== undefined) {
          yield* Effect.logWarning(
            "Falling back from hybrid search to BM25.",
            detail ? { reason, detail } : { reason },
          );
          yield* Effect.annotateCurrentSpan({
            "tuke.corpus.retrieval_used": "bm25",
            "tuke.corpus.embedding_fallback_reason": reason,
          });
        } else {
          yield* Effect.annotateCurrentSpan({
            "tuke.corpus.retrieval_used": "bm25",
          });
        }
        if (scopeBlocks.length === 0) {
          return emptySearchResponse("bm25");
        }
        const resolved =
          bm25 !== undefined
            ? {
                ...bm25,
                candidates: bm25.candidates.slice(offset, offset + limit * 3),
              }
            : yield* runBm25Search(offset, limit * 3);
        return bm25PageResponse(resolved, offset, limit);
      });

    if (requestedRetrieval === "bm25") {
      return yield* respondBm25();
    }

    if (requestedRetrieval === "vector") {
      if (Option.isNone(maybeEmbedder)) {
        return yield* new CorpusEmbeddingError({
          message: "Embeddings client is not configured.",
        });
      }
      const embedder = maybeEmbedder.value;
      if (!(yield* hasProfileEmbeddings(sql, embedder.profile.key))) {
        return yield* new CorpusEmbeddingError({
          message: `No corpus embeddings found for profile "${embedder.profile.key}".`,
        });
      }
      yield* Effect.annotateCurrentSpan({
        "tuke.corpus.retrieval_used": "vector",
      });
      if (scopeBlocks.length === 0) {
        return emptySearchResponse("vector");
      }
      const candidateLimit = (limit + offset) * 3;
      const vectorRows = yield* vectorSearch(sql, embedder, {
        query,
        notes,
        scopes: vectorScopes,
        limit: candidateLimit,
      });
      const dedupedAll = foldDuplicateFingerprints(
        vectorRows.map(toCandidateHit),
        candidateLimit,
      );
      return sliceRankedResponse(
        dedupedAll,
        offset,
        limit,
        "vector",
        dedupedAll.length,
        {},
      );
    }

    if (Option.isNone(maybeEmbedder)) {
      return yield* respondBm25("unconfigured");
    }
    const embedder = maybeEmbedder.value;
    if (!(yield* hasProfileEmbeddings(sql, embedder.profile.key))) {
      return yield* respondBm25("no_embeddings");
    }
    if (scopeBlocks.length === 0) {
      return yield* respondBm25();
    }

    const depth = Math.max(HYBRID_DEPTH, (limit + offset) * 3);
    const bm25 = yield* runBm25Search(0, depth);
    const vectorOutcome = yield* vectorSearch(sql, embedder, {
      query,
      notes,
      scopes: vectorScopes,
      limit: depth,
    }).pipe(
      Effect.map((rows) => ({ ok: true as const, rows })),
      Effect.catchTag("CorpusEmbeddingError", (err) =>
        Effect.succeed({ ok: false as const, message: err.message }),
      ),
    );
    if (!vectorOutcome.ok) {
      return yield* respondBm25("embedder_error", bm25, vectorOutcome.message);
    }

    const fusedAll = fuseRankingsRrf(
      [bm25.candidates, vectorOutcome.rows.map(toCandidateHit)],
      { k: RRF_K },
    );
    yield* Effect.annotateCurrentSpan({
      "tuke.corpus.retrieval_used": "hybrid",
    });
    return sliceRankedResponse(
      fusedAll,
      offset,
      limit,
      "hybrid",
      Math.max(bm25.total, fusedAll.length),
      bm25.facets,
    );
  });

  const getPassage = Effect.fn("CorpusService.getPassage")(function* (
    passageId: string,
  ) {
    const trimmed = passageId.trim();
    if (!UUID_RE.test(trimmed)) {
      return yield* new InvalidCorpusQueryError({
        code: "invalid_value",
        message: `Passage ID "${passageId}" is not a valid UUID.`,
      });
    }
    const rows = yield* queryDb<Record<string, unknown>>(
      `SELECT p.uuid, d.source, p.kind, d.external_id, d.title, d.author_id,
              d.author_name, d.credit, d.era, d.traditions, d.collection,
              d.collection_name, p.section_path, p.unit_key, p.ref, p.label,
              p.editorial, p.body, p.seq, p.document_id
       FROM corpus_passages p
       JOIN corpus_documents d ON d.id = p.document_id
       WHERE p.uuid = $1::uuid`,
      [trimmed],
    );
    const row = rows[0];
    if (!row) {
      return yield* new CorpusItemNotFoundError({
        kind: "passage",
        identifier: trimmed,
        message: `No passage found with ID "${trimmed}".`,
      });
    }
    const docId = Number(row.document_id);
    const seq = Number(row.seq);
    const kind = resolveKind(row.kind);
    const otherKind = kind === "note" ? "text" : "note";
    const stored = reqString(row.source);
    const placeCol = stored === "ccel" ? "unit_key" : "ref";
    const placeVal = optString(row[placeCol]);

    const notesRows = yield* queryDb<{ readonly uuid: string }>(
      `SELECT uuid FROM corpus_passages
       WHERE document_id = $1 AND kind = $2 AND ${placeCol} IS NOT DISTINCT FROM $3
       ORDER BY seq`,
      [docId, otherKind, placeVal],
    );
    const prevRows = yield* queryDb<{ readonly uuid: string }>(
      `SELECT uuid FROM corpus_passages
       WHERE document_id = $1 AND kind = $2 AND seq < $3
       ORDER BY seq DESC LIMIT 1`,
      [docId, kind, seq],
    );
    const nextRows = yield* queryDb<{ readonly uuid: string }>(
      `SELECT uuid FROM corpus_passages
       WHERE document_id = $1 AND kind = $2 AND seq > $3
       ORDER BY seq ASC LIMIT 1`,
      [docId, kind, seq],
    );

    const hit = toCandidateHit(row);
    return {
      id: hit.id,
      source: hit.source,
      kind: hit.kind,
      workId: hit.workId,
      title: hit.title,
      where: hit.where,
      by: hit.by,
      era: hit.era,
      eraLabel: hit.eraLabel,
      traditions: hit.traditions,
      traditionLabels: hit.traditionLabels,
      unitKey: hit.unitKey,
      ref: hit.ref,
      editorial: hit.editorial,
      text: String(row.body ?? ""),
      notes: notesRows.map((r) => String(r.uuid)),
      previousId: prevRows[0] ? String(prevRows[0].uuid) : null,
      nextId: nextRows[0] ? String(nextRows[0].uuid) : null,
    };
  });

  const readScripture = Effect.fn("CorpusService.readScripture")(function* (
    request: ReadScriptureRequest,
  ) {
    const parsed = yield* parseScriptureRef(request.ref);
    const translations =
      request.translations && request.translations.length > 0
        ? request.translations.map((t) => t.trim().toUpperCase())
        : null;

    const verseRows = yield* queryDb<Record<string, unknown>>(
      `SELECT d.collection, d.collection_name, p.ref, p.label, p.section_path,
              p.body, p.unit_key, u.blocks_json, u.notes_json
       FROM corpus_passages p
       JOIN corpus_documents d ON d.id = p.document_id
       LEFT JOIN corpus_units u ON u.document_id = p.document_id AND u.unit_key = p.unit_key
       WHERE p.source = 'biblegateway' AND p.kind = 'text'
         AND p.start_verse_key <= $2 AND p.end_verse_key >= $1
         AND ($3::text[] IS NULL OR d.collection = ANY($3::text[]))
       ORDER BY d.collection ASC, p.start_verse_key ASC`,
      [parsed.startVerseKey, parsed.endVerseKey, translations],
    );

    if (verseRows.length === 0) {
      return yield* new CorpusItemNotFoundError({
        kind: "scripture",
        identifier: parsed.osisRef,
        message: `No indexed Bible verses found for "${parsed.displayLabel}".`,
      });
    }

    const xrefRows = yield* queryDb<{
      readonly from_ref: string;
      readonly to_ref: string;
      readonly votes: number;
    }>(
      `SELECT from_ref, to_ref, votes FROM bible_cross_references
       WHERE from_start_key <= $2 AND from_end_key >= $1
       ORDER BY votes DESC
       LIMIT 20`,
      [parsed.startVerseKey, parsed.endVerseKey],
    );

    const citingRows = yield* queryDb<{
      readonly external_id: string;
      readonly title: string;
      readonly author_name: string;
      readonly unit_key: string;
      readonly passage_uuid: string | null;
      readonly osis_ref: string;
      readonly raw_citation: string;
    }>(
      `SELECT d.external_id, d.title, d.author_name, s.unit_key,
              s.passage_uuid, s.osis_ref, s.raw_citation
       FROM corpus_scriprefs s
       JOIN corpus_documents d ON d.id = s.document_id
       WHERE s.start_verse_key <= $2 AND s.end_verse_key >= $1
       ORDER BY d.title ASC, s.unit_key ASC
       LIMIT 20`,
      [parsed.startVerseKey, parsed.endVerseKey],
    );

    const sliceVerse = makeScriptureVerseSlicer();
    return {
      ...buildScriptureHeader(parsed),
      verses: verseRows.map((row) => {
        const path = toStringArray(row.section_path);
        const translation = reqString(row.collection);
        const ref = reqString(row.ref);
        const label = reqString(row.label);
        const text = reqString(row.body);
        const { blocks, footnotes } = sliceVerse({
          unitScope: JSON.stringify([translation, row.unit_key]),
          loadUnit: () => ({
            blocks: safeParseJsonArray<ReadingBlock>(row.blocks_json),
            notes: safeParseJsonArray<string>(row.notes_json),
          }),
          ref,
          label,
          text,
          includeUnreferencedNotes: parsed.isWholeChapter,
        });
        return {
          translation,
          translationName: reqString(row.collection_name),
          ref,
          label,
          heading: path[1] ?? "",
          text,
          blocks,
          footnotes,
        };
      }),
      crossReferences: xrefRows.map((r) => ({
        fromRef: reqString(r.from_ref),
        toRef: reqString(r.to_ref),
        votes: Number(r.votes),
      })),
      citingClassics: citingRows.map((r) => ({
        workId: reqString(r.external_id),
        title: reqString(r.title),
        authorName: reqString(r.author_name),
        unitKey: reqString(r.unit_key),
        passageUuid: optString(r.passage_uuid),
        osisRef: reqString(r.osis_ref),
        rawCitation: reqString(r.raw_citation),
      })),
    };
  });

  const listBibleBooks = Effect.fn("CorpusService.listBibleBooks")(function* (
    request: BrowsePageRequest = {},
  ) {
    const limit = clampLimit(request.limit, 100, 100);
    const offset = yield* decodeCursor(request.cursor);
    const rows = yield* queryDb<{
      readonly book: string;
      readonly chapter_count: string | number;
    }>(
      `SELECT work AS book,
              COUNT(DISTINCT substring(external_id FROM '\\.([0-9]+)$')::int)::int AS chapter_count
       FROM corpus_documents
       WHERE source = 'biblegateway'
         AND substring(external_id FROM '\\.([0-9]+)$') IS NOT NULL
         AND substring(external_id FROM '\\.([0-9]+)$')::int >= 1
       GROUP BY work`,
    );
    const counts = new Map<string, number>();
    for (const row of rows) {
      counts.set(reqString(row.book), Number(row.chapter_count ?? 0));
    }
    return finalizeBibleBooks(counts, offset, limit);
  });

  const listBibleChapters = Effect.fn("CorpusService.listBibleChapters")(
    function* (book: string, request: BrowsePageRequest = {}) {
      const limit = clampLimit(request.limit, 200, 200);
      const offset = yield* decodeCursor(request.cursor);
      const spec = yield* requireKnownBibleBook(book);
      const rows = yield* queryDb<{ readonly chapter: string | number }>(
        `SELECT DISTINCT substring(external_id FROM '\\.([0-9]+)$')::int AS chapter
         FROM corpus_documents
         WHERE source = 'biblegateway'
           AND work = $1
           AND substring(external_id FROM '\\.([0-9]+)$') IS NOT NULL
         ORDER BY chapter ASC`,
        [spec.code],
      );
      return yield* buildBibleChapterResponse(
        spec,
        rows.map((r) => Number(r.chapter)),
        offset,
        limit,
      );
    },
  );

  const listWorkGroups = Effect.fn("CorpusService.listWorkGroups")(function* (
    request: ListWorkGroupsRequest,
  ) {
    const limit = clampLimit(request.limit, 30, 100);
    const offset = yield* decodeCursor(request.cursor);
    const stored = PUBLIC_TO_STORED_SOURCE[request.source];
    const rows = yield* queryDb<{
      readonly group_key: string;
      readonly group_kind: string;
      readonly group_label: string;
      readonly work_count: string | number;
    }>(
      `WITH grouped AS (
         SELECT
           CASE
             WHEN NULLIF(BTRIM(author_name), '') IS NOT NULL THEN 'author:' || BTRIM(author_name)
             WHEN NULLIF(BTRIM(author_id), '') IS NOT NULL THEN 'author-id:' || BTRIM(author_id)
             ELSE 'collection:' || BTRIM(collection)
           END AS group_key,
           CASE
             WHEN NULLIF(BTRIM(author_name), '') IS NOT NULL OR NULLIF(BTRIM(author_id), '') IS NOT NULL THEN 'author'
             ELSE 'collection'
           END AS group_kind,
           CASE
             WHEN NULLIF(BTRIM(author_name), '') IS NOT NULL THEN BTRIM(author_name)
             WHEN NULLIF(BTRIM(author_id), '') IS NOT NULL THEN BTRIM(author_id)
             WHEN NULLIF(BTRIM(collection_name), '') IS NOT NULL THEN BTRIM(collection_name)
             WHEN NULLIF(BTRIM(collection), '') IS NOT NULL THEN BTRIM(collection)
             ELSE 'General'
           END AS group_label
         FROM corpus_documents
         WHERE source = $1
       )
       SELECT group_key, group_kind, MIN(group_label) AS group_label, COUNT(*)::int AS work_count
       FROM grouped
       GROUP BY group_key, group_kind
       ORDER BY LOWER(MIN(group_label)) ASC, group_key ASC
       LIMIT $2 OFFSET $3`,
      [stored, limit + 1, offset],
    );
    const hasMore = rows.length > limit;
    return {
      nextCursor: hasMore ? encodeCursor(offset + limit) : null,
      groups: rows.slice(0, limit).map((row) => ({
        key: reqString(row.group_key),
        kind:
          row.group_kind === "author"
            ? ("author" as const)
            : ("collection" as const),
        label: reqString(row.group_label),
        workCount: Number(row.work_count ?? 0),
      })),
    };
  });

  const listWorks = Effect.fn("CorpusService.listWorks")(function* (
    request: ListWorksRequest = {},
  ) {
    const limit = clampLimit(request.limit, 25, 100);
    const offset = yield* decodeCursor(request.cursor);
    const stored = request.source
      ? PUBLIC_TO_STORED_SOURCE[request.source]
      : null;
    let rows: ReadonlyArray<Record<string, unknown>>;
    if (request.group !== undefined) {
      const groupFilter = yield* parseWorkGroupFilter(request.group);
      rows = yield* queryDb<Record<string, unknown>>(
        `SELECT source, external_id, title, collection, collection_name,
                author_id, author_name, credit, era, traditions, passage_count
         FROM corpus_documents
         WHERE ($1::text IS NULL OR source = $1)
           AND ${groupFilter.clauseSql}
           AND ($3::text IS NULL OR era = $3)
           AND ($4::text IS NULL OR $4 = ANY(traditions))
           AND ($5::text IS NULL OR title ILIKE '%' || $5 || '%' OR author_name ILIKE '%' || $5 || '%')
         ORDER BY title ASC, external_id ASC
         LIMIT $6 OFFSET $7`,
        [
          stored,
          groupFilter.value,
          request.era ?? null,
          request.tradition ?? null,
          request.query?.trim() || null,
          limit + 1,
          offset,
        ],
      );
    } else {
      rows = yield* queryDb<Record<string, unknown>>(
        `SELECT source, external_id, title, collection, collection_name,
              author_id, author_name, credit, era, traditions, passage_count
       FROM corpus_documents
       WHERE ($1::text IS NULL OR source = $1)
         AND ($2::text IS NULL OR (credit = 'single' AND author_id = $2))
         AND ($3::text IS NULL OR era = $3)
         AND ($4::text IS NULL OR $4 = ANY(traditions))
         AND ($5::text IS NULL OR collection = $5)
         AND ($6::text IS NULL OR title ILIKE '%' || $6 || '%' OR author_name ILIKE '%' || $6 || '%')
       ORDER BY title ASC, external_id ASC
       LIMIT $7 OFFSET $8`,
        [
          stored,
          request.author ?? null,
          request.era ?? null,
          request.tradition ?? null,
          request.collection ?? null,
          request.query?.trim() || null,
          limit + 1,
          offset,
        ],
      );
    }
    const hasMore = rows.length > limit;
    return {
      nextCursor: hasMore ? encodeCursor(offset + limit) : null,
      works: rows.slice(0, limit).map(toWorkSummary),
    };
  });

  const requirePgDoc = (source: PublicSourceKey, workId: string) =>
    queryDb<Record<string, unknown>>(
      "SELECT * FROM corpus_documents WHERE source = $1 AND external_id = $2 LIMIT 1",
      [PUBLIC_TO_STORED_SOURCE[source], workId],
    ).pipe(
      Effect.flatMap((rows) => {
        const doc = rows[0];
        return doc
          ? Effect.succeed(doc)
          : Effect.fail(
              new CorpusItemNotFoundError({
                kind: "work",
                identifier: `${source}/${workId}`,
                message: `No work found for "${source}/${workId}".`,
              }),
            );
      }),
    );

  const getWorkOutline = Effect.fn("CorpusService.getWorkOutline")(function* (
    source: PublicSourceKey,
    workId: string,
  ) {
    const doc = yield* requirePgDoc(source, workId);
    const unitRows = yield* queryDb<Record<string, unknown>>(
      `SELECT unit_key, parent_key, ord, depth, kind, title, editorial, notes_json
       FROM corpus_units WHERE document_id = $1 ORDER BY ord ASC`,
      [Number(doc.id)],
    );
    return {
      work: toWorkSummary(doc),
      units: unitRows.map((u) => ({
        unitKey: reqString(u.unit_key),
        parentKey: optString(u.parent_key),
        ord: Number(u.ord),
        depth: Number(u.depth),
        kind: reqString(u.kind),
        title: reqString(u.title),
        editorial: Boolean(u.editorial),
        hasNotes: safeParseJsonArray(u.notes_json).length > 0,
      })),
    };
  });

  const readWorkUnit = Effect.fn("CorpusService.readWorkUnit")(function* (
    source: PublicSourceKey,
    workId: string,
    unitKey: string,
  ) {
    const doc = yield* requirePgDoc(source, workId);
    const unitRows = yield* queryDb<Record<string, unknown>>(
      `SELECT unit_key, title, section_path, editorial, blocks_json, notes_json,
              prev_unit_key, next_unit_key
       FROM corpus_units WHERE document_id = $1 AND unit_key = $2 LIMIT 1`,
      [Number(doc.id), unitKey],
    );
    const unit = unitRows[0];
    if (!unit) {
      return yield* new CorpusItemNotFoundError({
        kind: "unit",
        identifier: `${source}/${workId}#${unitKey}`,
        message: `No section "${unitKey}" found in "${source}/${workId}".`,
      });
    }
    const srefRows = yield* queryDb<Record<string, unknown>>(
      `SELECT unit_key, osis_ref, raw_citation, start_verse_key, end_verse_key
       FROM corpus_scriprefs WHERE document_id = $1 AND unit_key = $2`,
      [Number(doc.id), unitKey],
    );
    return {
      work: toWorkSummary(doc),
      unitKey: reqString(unit.unit_key),
      title: reqString(unit.title),
      sectionPath: toStringArray(unit.section_path),
      editorial: Boolean(unit.editorial),
      blocks: safeParseJsonArray<ReadingBlock>(unit.blocks_json),
      notes: safeParseJsonArray<string>(unit.notes_json),
      scripRefs: srefRows.map((s) => ({
        unitKey: reqString(s.unit_key),
        osisRef: reqString(s.osis_ref),
        rawCitation: reqString(s.raw_citation),
        startVerseKey: Number(s.start_verse_key),
        endVerseKey: Number(s.end_verse_key),
      })),
      prevUnitKey: optString(unit.prev_unit_key),
      nextUnitKey: optString(unit.next_unit_key),
    };
  });

  return {
    describeCorpus,
    findAuthors,
    searchPassages,
    getPassage,
    readScripture,
    listBibleBooks,
    listBibleChapters,
    listWorkGroups,
    listWorks,
    getWorkOutline,
    readWorkUnit,
  };
}

interface MemoryCorpusDocument {
  readonly source: PublicSourceKey;
  readonly workId: string;
  readonly title: string;
  readonly collection?: string;
  readonly collectionName?: string;
  readonly authorId?: string | null;
  readonly authorName?: string;
  readonly credit?: "single" | "mixed" | "anonymous" | null;
  readonly era?: string | null;
  readonly traditions?: ReadonlyArray<string>;
  readonly units: ReadonlyArray<{
    readonly unitKey: string;
    readonly parentKey?: string | null;
    readonly depth?: number;
    readonly kind: string;
    readonly title: string;
    readonly sectionPath: ReadonlyArray<string>;
    readonly editorial?: boolean;
    readonly blocks: ReadonlyArray<ReadingBlock>;
    readonly notes?: ReadonlyArray<string>;
    readonly scripRefs?: ReadonlyArray<ExtractedScripRef>;
  }>;
  readonly passages: ReadonlyArray<{
    readonly id: string;
    readonly kind: "text" | "note";
    readonly unitKey: string | null;
    readonly ref: string | null;
    readonly startVerseKey?: number | null;
    readonly endVerseKey?: number | null;
    readonly label?: string;
    readonly sectionPath: ReadonlyArray<string>;
    readonly body: string;
    readonly editorial?: boolean;
    readonly fingerprint?: string | null;
  }>;
}

export interface MemoryCorpusSeed {
  readonly documents: ReadonlyArray<MemoryCorpusDocument>;
  readonly crossReferences?: ReadonlyArray<
    ScriptureCrossRefEntry & {
      readonly fromStartKey: number;
      readonly fromEndKey: number;
    }
  >;
}

function buildScriptureHeader(parsed: {
  readonly osisRef: string;
  readonly displayLabel: string;
  readonly book: string;
  readonly bookName: string;
  readonly startChapter: number;
  readonly endChapter: number;
  readonly isWholeChapter: boolean;
}) {
  return {
    osisRef: parsed.osisRef,
    displayLabel: parsed.displayLabel,
    book: parsed.book,
    bookName: parsed.bookName,
    startChapter: parsed.startChapter,
    endChapter: parsed.endChapter,
    isWholeChapter: parsed.isWholeChapter,
    prevChapterRef: chapterSiblingRef(parsed.book, parsed.startChapter, -1),
    nextChapterRef: chapterSiblingRef(parsed.book, parsed.endChapter, 1),
  };
}

function makeMemoryPlacedFields(
  doc: MemoryCorpusDocument,
  p: MemoryCorpusDocument["passages"][number],
): PlacedPassageFields {
  const stored = PUBLIC_TO_STORED_SOURCE[doc.source];
  const traditions = doc.traditions ?? [];
  return {
    id: p.id,
    source: doc.source,
    kind: p.kind,
    workId: doc.workId,
    title: doc.title,
    where: formatWhere({
      source: stored,
      title: doc.title,
      label: p.label ?? "",
      collection: doc.collection ?? "",
      sectionPath: p.sectionPath,
    }),
    by: formatBy({
      credit: doc.credit ?? null,
      editorial: Boolean(p.editorial),
      authorName: doc.authorName ?? "",
      collectionName: doc.collectionName ?? "",
    }),
    era: doc.era ?? null,
    eraLabel: eraLabelFor(doc.era ?? null),
    traditions,
    traditionLabels: traditionNames(traditions),
    unitKey: p.unitKey,
    ref: p.ref,
    editorial: Boolean(p.editorial),
  };
}

function requireMemoryDoc<T extends MemoryCorpusDocument>(
  docs: ReadonlyArray<T>,
  source: PublicSourceKey,
  workId: string,
): Effect.Effect<T, CorpusItemNotFoundError> {
  const found = docs.find((d) => d.source === source && d.workId === workId);
  return found
    ? Effect.succeed(found)
    : Effect.fail(
        new CorpusItemNotFoundError({
          kind: "work",
          identifier: `${source}/${workId}`,
          message: `No work found for "${source}/${workId}".`,
        }),
      );
}

interface NormalizedMemoryDocument extends MemoryCorpusDocument {
  readonly collection: string;
  readonly collectionName: string;
  readonly authorId: string | null;
  readonly authorName: string;
  readonly credit: "single" | "mixed" | "anonymous" | null;
  readonly era: string | null;
  readonly traditions: ReadonlyArray<string>;
}

function normalizeMemoryDoc(
  doc: MemoryCorpusDocument,
): NormalizedMemoryDocument {
  return {
    ...doc,
    collection: doc.collection ?? "",
    collectionName: doc.collectionName ?? "",
    authorId: doc.authorId ?? null,
    authorName: doc.authorName ?? "",
    credit: doc.credit ?? null,
    era: doc.era ?? null,
    traditions: doc.traditions ?? [],
  };
}

function makeMemoryService(seed: MemoryCorpusSeed): CorpusServiceShape {
  const docs = seed.documents.map(normalizeMemoryDoc);

  const describeCorpus: CorpusServiceShape["describeCorpus"] = () => {
    const acc = makeOverviewAccumulator();
    for (const doc of docs) {
      for (const p of doc.passages) {
        recordOverviewRow(acc, {
          source: doc.source,
          count: 1,
          editorial: Boolean(p.editorial),
          era: doc.era,
          traditions: doc.traditions,
          collection: doc.collection,
          collectionName: doc.collectionName,
        });
      }
    }
    return Effect.succeed(buildOverview(acc));
  };

  const docSummary = (doc: NormalizedMemoryDocument): WorkSummary => ({
    source: doc.source,
    workId: doc.workId,
    title: doc.title,
    collection: doc.collection,
    collectionName: doc.collectionName,
    authorId: doc.authorId,
    authorName: doc.authorName,
    credit: doc.credit,
    era: doc.era,
    eraLabel: eraLabelFor(doc.era),
    traditions: doc.traditions,
    passageCount: doc.passages.length,
  });

  const findAuthors: CorpusServiceShape["findAuthors"] = (request = {}) => {
    const targetSource = request.source ?? "ccel";
    const needle = request.name ? normalizeSearchText(request.name) : "";
    const grouped = new Map<string, CorpusAuthorSummary>();
    for (const doc of docs) {
      if (
        doc.source !== targetSource ||
        doc.credit !== "single" ||
        !doc.authorId
      ) {
        continue;
      }
      if (request.era && doc.era !== request.era) continue;
      if (request.tradition && !doc.traditions.includes(request.tradition)) {
        continue;
      }
      const name = doc.authorName || doc.authorId;
      if (
        !normalizeSearchText(name).includes(needle) &&
        !normalizeSearchText(doc.authorId).includes(needle)
      ) {
        continue;
      }
      const prev = grouped.get(doc.authorId);
      grouped.set(doc.authorId, {
        key: doc.authorId,
        name,
        era: doc.era,
        eraLabel: eraLabelFor(doc.era),
        traditions: doc.traditions,
        traditionLabels: traditionNames(doc.traditions),
        passages: (prev?.passages ?? 0) + doc.passages.length,
      });
    }
    const limit = clampLimit(request.limit, 20, 100);
    return Effect.succeed(
      Array.from(grouped.values())
        .toSorted(
          (a, b) => b.passages - a.passages || a.name.localeCompare(b.name),
        )
        .slice(0, limit),
    );
  };

  const searchPassages: CorpusServiceShape["searchPassages"] = Effect.fn(
    "CorpusService.memory.searchPassages",
  )(function* (request) {
    if (request.retrieval === "vector") {
      return yield* new CorpusEmbeddingError({
        message: "Vector search is not available in in-memory corpus mode.",
      });
    }
    const { query, mode, notes, limit, offset, checkedScopes } =
      yield* validateSearchInput(request);
    const terms = query.toLowerCase().split(/\s+/u).filter(Boolean);
    const scopeMap = new Map(checkedScopes.map((s) => [s.spec.key, s.filters]));
    const matched: CandidateHit[] = [];

    for (const doc of seed.documents) {
      const filters = scopeMap.get(doc.source);
      if (!filters) continue;
      const filterEntries = Object.entries(filters);
      let docMatches = true;
      for (const [k, v] of filterEntries) {
        if (
          k === "author" &&
          !(doc.credit === "single" && doc.authorId === v)
        ) {
          docMatches = false;
        } else if (k === "era" && doc.era !== v) {
          docMatches = false;
        } else if (k === "tradition" && !(doc.traditions ?? []).includes(v)) {
          docMatches = false;
        } else if (
          k === "translation" &&
          (doc.collection ?? "").toUpperCase() !== v.toUpperCase()
        ) {
          docMatches = false;
        } else if (k === "collection" && doc.collection !== v) {
          docMatches = false;
        }
      }
      if (!docMatches) continue;
      const excludeEditorial = filterEntries.some(([k]) =>
        AUTHORED_FILTERS.has(k),
      );
      for (const p of doc.passages) {
        if (notes === "exclude" && p.kind === "note") continue;
        if (notes === "only" && p.kind !== "note") continue;
        if (excludeEditorial && p.editorial) continue;
        const lowerBody = p.body.toLowerCase();
        let score = 0;
        if (mode === "phrase") {
          score = lowerBody.includes(query.toLowerCase()) ? 1 : 0;
        } else if (mode === "all") {
          score = terms.every((t) => lowerBody.includes(t)) ? terms.length : 0;
        } else {
          score = terms.filter((t) => lowerBody.includes(t)).length;
        }
        if (score <= 0) continue;
        matched.push({
          ...makeMemoryPlacedFields(doc, p),
          authorId: doc.authorId ?? null,
          score,
          snippet: p.body.slice(0, 300),
          alsoIn: [],
          fingerprint: p.fingerprint ?? null,
        });
      }
    }

    matched.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    const slice = matched.slice(offset, offset + limit * 3);
    yield* Effect.annotateCurrentSpan({
      "tuke.corpus.retrieval_used": "bm25",
    });
    return bm25PageResponse(
      { total: matched.length, candidates: slice, facets: {} },
      offset,
      limit,
    );
  });

  const getPassage: CorpusServiceShape["getPassage"] = Effect.fn(
    "CorpusService.memory.getPassage",
  )(function* (passageId) {
    const trimmed = passageId.trim();
    if (!UUID_RE.test(trimmed)) {
      return yield* new InvalidCorpusQueryError({
        code: "invalid_value",
        message: `Passage ID "${passageId}" is not a valid UUID.`,
      });
    }
    for (const doc of seed.documents) {
      const idx = doc.passages.findIndex((p) => p.id === trimmed);
      if (idx === -1) continue;
      const p = doc.passages[idx];
      if (!p) continue;
      const sameKind = doc.passages.filter((x) => x.kind === p.kind);
      const kindIdx = sameKind.findIndex((x) => x.id === p.id);
      return {
        ...makeMemoryPlacedFields(doc, p),
        text: p.body,
        notes: doc.passages
          .filter(
            (x) =>
              x.kind !== p.kind &&
              (doc.source === "ccel"
                ? x.unitKey === p.unitKey
                : x.ref === p.ref),
          )
          .map((x) => x.id),
        previousId: kindIdx > 0 ? (sameKind[kindIdx - 1]?.id ?? null) : null,
        nextId:
          kindIdx < sameKind.length - 1
            ? (sameKind[kindIdx + 1]?.id ?? null)
            : null,
      };
    }
    return yield* new CorpusItemNotFoundError({
      kind: "passage",
      identifier: trimmed,
      message: `No passage found with ID "${trimmed}".`,
    });
  });

  const readScripture: CorpusServiceShape["readScripture"] = Effect.fn(
    "CorpusService.memory.readScripture",
  )(function* (request) {
    const parsed = yield* parseScriptureRef(request.ref);
    const allowedTranslations =
      request.translations && request.translations.length > 0
        ? new Set(request.translations.map((t) => t.trim().toUpperCase()))
        : null;
    const verses: ScriptureVerseEntry[] = [];
    const citingClassics: CitingClassicEntry[] = [];
    const sliceVerse = makeScriptureVerseSlicer();

    for (const doc of seed.documents) {
      if (doc.source === "bible") {
        const col = (doc.collection ?? "").toUpperCase();
        if (allowedTranslations && !allowedTranslations.has(col)) continue;
        for (const p of doc.passages) {
          if (p.kind !== "text") continue;
          const start =
            p.startVerseKey ?? verseKey(parsed.bookOrd, parsed.startChapter, 1);
          const end = p.endVerseKey ?? start;
          if (start <= parsed.endVerseKey && end >= parsed.startVerseKey) {
            const ref = p.ref ?? parsed.osisRef;
            const label = p.label ?? parsed.displayLabel;
            const { blocks, footnotes } = sliceVerse({
              unitScope: JSON.stringify([col, doc.workId, p.unitKey]),
              loadUnit: () =>
                doc.units.find((u) => u.unitKey === p.unitKey) ?? {},
              ref,
              label,
              text: p.body,
              includeUnreferencedNotes: parsed.isWholeChapter,
            });
            verses.push({
              translation: col,
              translationName: doc.collectionName ?? col,
              ref,
              label,
              heading: p.sectionPath[1] ?? "",
              text: p.body,
              blocks,
              footnotes,
            });
          }
        }
      } else {
        for (const u of doc.units) {
          for (const sref of u.scripRefs ?? []) {
            if (
              sref.startVerseKey <= parsed.endVerseKey &&
              sref.endVerseKey >= parsed.startVerseKey
            ) {
              citingClassics.push({
                workId: doc.workId,
                title: doc.title,
                authorName: doc.authorName ?? "",
                unitKey: u.unitKey,
                passageUuid:
                  doc.passages.find(
                    (p) => p.unitKey === u.unitKey && p.kind === "text",
                  )?.id ?? null,
                osisRef: sref.osisRef,
                rawCitation: sref.rawCitation,
              });
            }
          }
        }
      }
    }

    if (verses.length === 0) {
      return yield* new CorpusItemNotFoundError({
        kind: "scripture",
        identifier: parsed.osisRef,
        message: `No indexed Bible verses found for "${parsed.displayLabel}".`,
      });
    }

    const crossReferences = (seed.crossReferences ?? [])
      .filter(
        (x) =>
          x.fromStartKey <= parsed.endVerseKey &&
          x.fromEndKey >= parsed.startVerseKey,
      )
      .toSorted((a, b) => b.votes - a.votes)
      .map((x) => ({ fromRef: x.fromRef, toRef: x.toRef, votes: x.votes }));

    return {
      ...buildScriptureHeader(parsed),
      verses,
      crossReferences,
      citingClassics,
    };
  });

  const collectMemoryBibleChapters = () => {
    const byBook = new Map<string, Set<number>>();
    const record = (raw: string | null) => {
      if (!raw) return;
      const parsed = extractBookChapter(raw);
      if (!parsed) return;
      const set = byBook.get(parsed.book.code) ?? new Set<number>();
      set.add(parsed.chapter);
      byBook.set(parsed.book.code, set);
    };
    for (const doc of docs) {
      if (doc.source !== "bible") continue;
      record(doc.workId);
      for (const u of doc.units) record(u.unitKey);
      for (const p of doc.passages) record(p.ref);
    }
    return byBook;
  };

  const listBibleBooks: CorpusServiceShape["listBibleBooks"] = Effect.fn(
    "CorpusService.memory.listBibleBooks",
  )(function* (request = {}) {
    const limit = clampLimit(request.limit, 100, 100);
    const offset = yield* decodeCursor(request.cursor);
    const byBook = collectMemoryBibleChapters();
    const counts = new Map<string, number>();
    for (const [code, set] of byBook) {
      counts.set(code, set.size);
    }
    return finalizeBibleBooks(counts, offset, limit);
  });

  const listBibleChapters: CorpusServiceShape["listBibleChapters"] = Effect.fn(
    "CorpusService.memory.listBibleChapters",
  )(function* (book, request = {}) {
    const limit = clampLimit(request.limit, 200, 200);
    const offset = yield* decodeCursor(request.cursor);
    const spec = yield* requireKnownBibleBook(book);
    const chapters = Array.from(
      collectMemoryBibleChapters().get(spec.code) ?? new Set<number>(),
    );
    return yield* buildBibleChapterResponse(spec, chapters, offset, limit);
  });

  const listWorkGroups: CorpusServiceShape["listWorkGroups"] = Effect.fn(
    "CorpusService.memory.listWorkGroups",
  )(function* (request) {
    const limit = clampLimit(request.limit, 30, 100);
    const offset = yield* decodeCursor(request.cursor);
    const grouped = new Map<string, CorpusWorkGroupSummary>();
    for (const doc of docs) {
      if (doc.source !== request.source) continue;
      const g = deriveDocumentWorkGroup(doc);
      const prev = grouped.get(g.key);
      grouped.set(g.key, {
        key: g.key,
        kind: g.kind,
        label: prev?.label ?? g.label,
        workCount: (prev?.workCount ?? 0) + 1,
      });
    }
    const sorted = Array.from(grouped.values()).toSorted(
      (a, b) =>
        a.label.localeCompare(b.label, "en", { sensitivity: "base" }) ||
        a.key.localeCompare(b.key),
    );
    const paged = paginateSlice(sorted, offset, limit);
    return { nextCursor: paged.nextCursor, groups: paged.items };
  });

  const listWorks: CorpusServiceShape["listWorks"] = Effect.fn(
    "CorpusService.memory.listWorks",
  )(function* (request = {}) {
    const offset = yield* decodeCursor(request.cursor);
    const limit = clampLimit(request.limit, 25, 100);
    const groupFilter =
      request.group !== undefined
        ? yield* parseWorkGroupFilter(request.group)
        : null;
    const needle = request.query?.trim().toLowerCase() ?? "";
    const filtered = docs
      .filter((doc) => {
        if (request.source && doc.source !== request.source) return false;
        if (
          groupFilter &&
          deriveDocumentWorkGroup(doc).key !== groupFilter.key
        ) {
          return false;
        }
        if (
          request.author &&
          !(doc.credit === "single" && doc.authorId === request.author)
        ) {
          return false;
        }
        if (request.era && doc.era !== request.era) return false;
        if (request.tradition && !doc.traditions.includes(request.tradition)) {
          return false;
        }
        if (request.collection && doc.collection !== request.collection) {
          return false;
        }
        if (
          needle.length > 0 &&
          !doc.title.toLowerCase().includes(needle) &&
          !doc.authorName.toLowerCase().includes(needle)
        ) {
          return false;
        }
        return true;
      })
      .map(docSummary)
      .toSorted((a, b) => a.title.localeCompare(b.title));
    return {
      nextCursor:
        offset + limit < filtered.length ? encodeCursor(offset + limit) : null,
      works: filtered.slice(offset, offset + limit),
    };
  });

  const getWorkOutline: CorpusServiceShape["getWorkOutline"] = (
    source,
    workId,
  ) =>
    requireMemoryDoc(docs, source, workId).pipe(
      Effect.map((doc) => ({
        work: docSummary(doc),
        units: doc.units.map((u, ord) => ({
          unitKey: u.unitKey,
          parentKey: u.parentKey ?? null,
          ord,
          depth: u.depth ?? 0,
          kind: u.kind,
          title: u.title,
          editorial: Boolean(u.editorial),
          hasNotes: (u.notes?.length ?? 0) > 0,
        })),
      })),
    );

  const readWorkUnit: CorpusServiceShape["readWorkUnit"] = (
    source,
    workId,
    unitKey,
  ) =>
    requireMemoryDoc(docs, source, workId).pipe(
      Effect.flatMap((doc) => {
        const idx = doc.units.findIndex((u) => u.unitKey === unitKey);
        const unit = doc.units[idx];
        if (!unit) {
          return Effect.fail(
            new CorpusItemNotFoundError({
              kind: "unit",
              identifier: `${source}/${workId}#${unitKey}`,
              message: `No section "${unitKey}" found in "${source}/${workId}".`,
            }),
          );
        }
        return Effect.succeed({
          work: docSummary(doc),
          unitKey: unit.unitKey,
          title: unit.title,
          sectionPath: unit.sectionPath,
          editorial: Boolean(unit.editorial),
          blocks: unit.blocks,
          notes: unit.notes ?? [],
          scripRefs: unit.scripRefs ?? [],
          prevUnitKey: idx > 0 ? (doc.units[idx - 1]?.unitKey ?? null) : null,
          nextUnitKey:
            idx < doc.units.length - 1
              ? (doc.units[idx + 1]?.unitKey ?? null)
              : null,
        });
      }),
    );

  return {
    describeCorpus,
    findAuthors,
    searchPassages,
    getPassage,
    readScripture,
    listBibleBooks,
    listBibleChapters,
    listWorkGroups,
    listWorks,
    getWorkOutline,
    readWorkUnit,
  };
}

export class CorpusService extends Context.Service<
  CorpusService,
  CorpusServiceShape
>()("tuke/api/CorpusService") {
  static readonly layerPg: Layer.Layer<
    CorpusService,
    never,
    SqlClient.SqlClient
  > = Layer.effect(
    CorpusService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const maybeEmbedder = yield* Effect.serviceOption(CorpusEmbedder);
      return CorpusService.of(makePgService(sql, maybeEmbedder));
    }),
  );

  static layerMemory(seed: MemoryCorpusSeed): Layer.Layer<CorpusService> {
    return Layer.succeed(
      CorpusService,
      CorpusService.of(makeMemoryService(seed)),
    );
  }
}
