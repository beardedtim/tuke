import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { Effect, Predicate } from "effect";
import { SqlClient } from "effect/sql";
import { computePassageFingerprint, computePassageUuids } from "./chunk.ts";
import { CorpusConfig } from "./config.ts";
import {
  CorpusDbError,
  CorpusDirectoryMissingError,
  CorpusParseError,
} from "./errors.ts";
import { runCorpusMigrations } from "./migrations.ts";
import { readBibleGatewayChapter } from "./readers/biblegateway.ts";
import {
  type AuthorRecord,
  type CatalogueMetadata,
  loadCatalogueMetadata,
} from "./readers/catalogue.ts";
import {
  extractZipEntryUtf8,
  type OpenBibleCrossRef,
  parseOpenBibleTsv,
} from "./readers/openbible.ts";
import {
  PSEUDEPIGRAPHA_META,
  readPseudepigraphon,
} from "./readers/pseudepigrapha.ts";
import { readSefariaWork } from "./readers/sefaria.ts";
import {
  ccelPublicationStatus,
  readThmlBook,
  resolveBookCredit,
} from "./readers/thml.ts";
import type { ParsedDocument, ParsedUnit } from "./readers/types.d.ts";

export const INDEX_VERSION = 1;
const INDEX_BATCH_SIZE = 25;
const XREF_BATCH_SIZE = 500;

export type IndexSourceTarget =
  | "all"
  | "ccel"
  | "bible"
  | "sefaria"
  | "pseudepigrapha"
  | "openbible";

export interface SourceIndexReport {
  readonly source: string;
  readonly indexed: number;
  readonly unchanged: number;
  readonly failed: number;
  readonly removed: number;
  readonly passages: number;
  readonly notes: number;
  readonly crossRefs: number;
  readonly problems: ReadonlyArray<string>;
}

export interface IndexCorpusOptions {
  readonly source?: IndexSourceTarget;
  readonly force?: boolean;
  readonly limit?: number;
}

interface CorpusFileItem {
  readonly externalId: string;
  readonly filePath: string;
}

function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed.length === 0 ? 0 : trimmed.split(/\s+/u).length;
}

const listDirEntries = (dirPath: string) =>
  Effect.tryPromise({
    try: () => readdir(dirPath, { withFileTypes: true }),
    catch: () => [],
  }).pipe(Effect.catch(() => Effect.succeed([])));

const readBuffer = (filePath: string, source: string) =>
  Effect.tryPromise({
    try: () => readFile(filePath),
    catch: (cause) =>
      new CorpusParseError({
        source,
        message: `Failed to read "${filePath}": ${String(cause)}`,
      }),
  });

const readSidecarUrl = (xmlGzPath: string): Effect.Effect<string | null> => {
  const sidecarPath = xmlGzPath.replace(/\.xml\.gz$/u, ".json");
  return Effect.tryPromise({
    try: async () => {
      const text = await readFile(sidecarPath, "utf8");
      const parsed = JSON.parse(text) as unknown;
      return Predicate.isObject(parsed) && Predicate.isString(parsed.url)
        ? parsed.url
        : null;
    },
    catch: () => null,
  }).pipe(Effect.catch(() => Effect.succeed(null)));
};

const ensureDirExists = (
  dirPath: string,
): Effect.Effect<void, CorpusDirectoryMissingError> =>
  Effect.tryPromise({
    try: async () => (await stat(dirPath)).isDirectory(),
    catch: () => false,
  }).pipe(
    Effect.catch(() => Effect.succeed(false)),
    Effect.flatMap((exists) =>
      exists
        ? Effect.void
        : Effect.fail(
            new CorpusDirectoryMissingError({
              path: dirPath,
              message: `Corpus directory not found at "${dirPath}". Run "task corpus:copy-from-soren" or set CORPUS_DATA_DIR.`,
            }),
          ),
    ),
  );

function attachPrevNextUnits(units: ReadonlyArray<ParsedUnit>): ReadonlyArray<
  ParsedUnit & {
    readonly prevUnitKey: string | null;
    readonly nextUnitKey: string | null;
  }
> {
  return units.map((unit, idx) => ({
    ...unit,
    prevUnitKey: idx > 0 ? (units[idx - 1]?.unitKey ?? null) : null,
    nextUnitKey:
      idx < units.length - 1 ? (units[idx + 1]?.unitKey ?? null) : null,
  }));
}

export function upsertAuthors(
  authors: ReadonlyMap<string, AuthorRecord>,
): Effect.Effect<void, CorpusDbError, SqlClient.SqlClient> {
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const author of authors.values()) {
      yield* sql
        .unsafe(
          `INSERT INTO corpus_authors
             (id, name, kind, born_year, died_year, active_year, era, traditions, wikidata_qid)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9)
           ON CONFLICT (id) DO UPDATE SET
             name = EXCLUDED.name,
             kind = EXCLUDED.kind,
             born_year = EXCLUDED.born_year,
             died_year = EXCLUDED.died_year,
             active_year = EXCLUDED.active_year,
             era = EXCLUDED.era,
             traditions = EXCLUDED.traditions,
             wikidata_qid = EXCLUDED.wikidata_qid`,
          [
            author.id,
            author.name,
            author.kind,
            author.bornYear,
            author.diedYear,
            author.activeYear,
            author.era,
            [...author.traditions],
            author.wikidataQid,
          ],
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new CorpusDbError({
                message: `Failed to upsert author "${author.id}".`,
                cause,
              }),
          ),
        );
    }
  });
}

export function writeDocumentBatch(
  docs: ReadonlyArray<ParsedDocument>,
): Effect.Effect<void, CorpusDbError, SqlClient.SqlClient> {
  if (docs.length === 0) return Effect.void;
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          for (const doc of docs) {
            const upserted = yield* sql.unsafe<{
              readonly id: string | number;
            }>(
              `INSERT INTO corpus_documents
                 (source, external_id, title, work, collection, collection_name,
                  author_id, author_name, credit, credit_reason, era, active_year,
                  traditions, language, url, sha256, index_version, passage_count, indexed_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::text[],$14,$15,$16,$17,$18,now())
               ON CONFLICT (source, external_id) DO UPDATE SET
                 title = EXCLUDED.title,
                 work = EXCLUDED.work,
                 collection = EXCLUDED.collection,
                 collection_name = EXCLUDED.collection_name,
                 author_id = EXCLUDED.author_id,
                 author_name = EXCLUDED.author_name,
                 credit = EXCLUDED.credit,
                 credit_reason = EXCLUDED.credit_reason,
                 era = EXCLUDED.era,
                 active_year = EXCLUDED.active_year,
                 traditions = EXCLUDED.traditions,
                 language = EXCLUDED.language,
                 url = EXCLUDED.url,
                 sha256 = EXCLUDED.sha256,
                 index_version = EXCLUDED.index_version,
                 passage_count = EXCLUDED.passage_count,
                 indexed_at = now()
               RETURNING id`,
              [
                doc.source,
                doc.externalId,
                doc.title,
                doc.work,
                doc.collection,
                doc.collectionName,
                doc.authorId,
                doc.authorName,
                doc.credit,
                doc.creditReason,
                doc.era,
                doc.activeYear,
                [...doc.traditions],
                doc.language,
                doc.url,
                doc.sha256,
                INDEX_VERSION,
                doc.passages.length,
              ],
            );
            const documentId = Number(upserted[0]?.id ?? 0);

            yield* sql.unsafe(
              "DELETE FROM corpus_passages WHERE document_id = $1",
              [documentId],
            );
            yield* sql.unsafe(
              "DELETE FROM corpus_units WHERE document_id = $1",
              [documentId],
            );
            yield* sql.unsafe(
              "DELETE FROM corpus_scriprefs WHERE document_id = $1",
              [documentId],
            );

            const linkedUnits = attachPrevNextUnits(doc.units);
            for (const unit of linkedUnits) {
              yield* sql.unsafe(
                `INSERT INTO corpus_units
                   (document_id, unit_key, parent_key, ord, depth, kind, title,
                    section_path, editorial, blocks_json, notes_json, prev_unit_key, next_unit_key)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8::text[],$9,$10::jsonb,$11::jsonb,$12,$13)`,
                [
                  documentId,
                  unit.unitKey,
                  unit.parentKey,
                  unit.ord,
                  unit.depth,
                  unit.kind,
                  unit.title,
                  [...unit.sectionPath],
                  unit.editorial,
                  JSON.stringify(unit.blocks),
                  JSON.stringify(unit.notes),
                  unit.prevUnitKey,
                  unit.nextUnitKey,
                ],
              );
            }

            const uuids = computePassageUuids(
              doc.source,
              doc.externalId,
              doc.passages.map((p) => ({
                kind: p.kind,
                unitKey: p.unitKey,
                ref: p.ref,
                sectionPath: p.sectionPath,
                body: p.body,
              })),
            );
            const firstUuidByUnit = new Map<string, string>();
            for (let seq = 0; seq < doc.passages.length; seq += 1) {
              const p = doc.passages[seq];
              const passageUuid = uuids[seq];
              if (!p || !passageUuid) continue;
              if (
                p.unitKey &&
                p.kind === "text" &&
                !firstUuidByUnit.has(p.unitKey)
              ) {
                firstUuidByUnit.set(p.unitKey, passageUuid);
              }
              yield* sql.unsafe(
                `INSERT INTO corpus_passages
                   (uuid, document_id, seq, source, kind, unit_key, ref,
                    start_verse_key, end_verse_key, label, section_path,
                    body, word_count, editorial, fingerprint)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::text[],$12,$13,$14,$15)`,
                [
                  passageUuid,
                  documentId,
                  seq,
                  doc.source,
                  p.kind,
                  p.unitKey,
                  p.ref,
                  p.startVerseKey,
                  p.endVerseKey,
                  p.label,
                  [...p.sectionPath],
                  p.body,
                  countWords(p.body),
                  p.editorial,
                  computePassageFingerprint(p.body),
                ],
              );
            }

            for (const sref of doc.scripRefs) {
              yield* sql.unsafe(
                `INSERT INTO corpus_scriprefs
                   (document_id, unit_key, passage_uuid, osis_ref, raw_citation, start_verse_key, end_verse_key)
                 VALUES ($1,$2,$3,$4,$5,$6,$7)`,
                [
                  documentId,
                  sref.unitKey,
                  firstUuidByUnit.get(sref.unitKey) ?? null,
                  sref.osisRef,
                  sref.rawCitation,
                  sref.startVerseKey,
                  sref.endVerseKey,
                ],
              );
            }
          }
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new CorpusDbError({
              message: "Failed to write corpus document batch.",
              cause,
            }),
        ),
      );
  });
}

function loadStoredHashes(
  storedSource: string,
): Effect.Effect<
  ReadonlyMap<string, { readonly sha256: string; readonly version: number }>,
  CorpusDbError,
  SqlClient.SqlClient
> {
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql
      .unsafe<{
        readonly external_id: string;
        readonly sha256: string;
        readonly index_version: number;
      }>(
        "SELECT external_id, sha256, index_version FROM corpus_documents WHERE source = $1",
        [storedSource],
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new CorpusDbError({
              message: `Failed to read existing hashes for "${storedSource}".`,
              cause,
            }),
        ),
      );
    const map = new Map<string, { sha256: string; version: number }>();
    for (const row of rows) {
      map.set(String(row.external_id), {
        sha256: String(row.sha256),
        version: Number(row.index_version),
      });
    }
    return map;
  });
}

function removeStaleDocuments(
  storedSource: string,
  keepIds: ReadonlySet<string>,
  storedIds: Iterable<string>,
): Effect.Effect<number, CorpusDbError, SqlClient.SqlClient> {
  const gone = Array.from(storedIds).filter((id) => !keepIds.has(id));
  if (gone.length === 0) return Effect.succeed(0);
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql
      .unsafe(
        "DELETE FROM corpus_documents WHERE source = $1 AND external_id = ANY($2::text[])",
        [storedSource, gone],
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new CorpusDbError({
              message: `Failed to remove stale documents for "${storedSource}".`,
              cause,
            }),
        ),
      );
    return gone.length;
  });
}

function runSourceLoop(input: {
  readonly storedSource: string;
  readonly items: ReadonlyArray<CorpusFileItem>;
  readonly force: boolean;
  readonly limit: number | undefined;
  readonly refreshUnchanged?: (
    item: CorpusFileItem,
  ) => Effect.Effect<void, CorpusDbError, SqlClient.SqlClient>;
  readonly parseItem: (
    item: CorpusFileItem,
    raw: Buffer,
    sha256: string,
  ) => Effect.Effect<ParsedDocument | null, CorpusParseError>;
}): Effect.Effect<SourceIndexReport, CorpusDbError, SqlClient.SqlClient> {
  return Effect.gen(function* () {
    const stored = yield* loadStoredHashes(input.storedSource);
    const seen = new Set<string>();
    const problems: string[] = [];
    let batch: ParsedDocument[] = [];
    let indexed = 0;
    let unchanged = 0;
    let failed = 0;
    let passages = 0;
    let notes = 0;

    const flushBatch = (docs: ReadonlyArray<ParsedDocument>) =>
      Effect.gen(function* () {
        if (docs.length === 0) return;
        yield* writeDocumentBatch(docs);
        for (const written of docs) {
          indexed += 1;
          passages += written.passages.filter((p) => p.kind === "text").length;
          notes += written.passages.filter((p) => p.kind === "note").length;
        }
      });

    for (const item of input.items) {
      seen.add(item.externalId);
      if (
        input.limit !== undefined &&
        indexed + unchanged + failed + batch.length >= input.limit
      ) {
        break;
      }

      const dataResult = yield* Effect.result(
        readBuffer(item.filePath, input.storedSource),
      );
      if (dataResult._tag === "Failure") {
        failed += 1;
        problems.push(`${item.externalId}: ${dataResult.failure.message}`);
        continue;
      }
      const raw = dataResult.success;
      const sha = sha256Hex(raw);
      const prev = stored.get(item.externalId);
      if (
        !input.force &&
        prev?.sha256 === sha &&
        prev.version === INDEX_VERSION
      ) {
        unchanged += 1;
        if (input.refreshUnchanged) {
          yield* input.refreshUnchanged(item);
        }
        continue;
      }

      const parsedResult = yield* Effect.result(
        input.parseItem(item, raw, sha),
      );
      if (parsedResult._tag === "Failure") {
        failed += 1;
        problems.push(`${item.externalId}: ${parsedResult.failure.message}`);
        continue;
      }
      if (parsedResult.success === null) {
        continue;
      }
      const doc = parsedResult.success;
      batch.push(doc);
      if (batch.length >= INDEX_BATCH_SIZE) {
        yield* flushBatch(batch);
        batch = [];
      }
    }

    yield* flushBatch(batch);

    const removed =
      input.limit === undefined
        ? yield* removeStaleDocuments(input.storedSource, seen, stored.keys())
        : 0;

    return {
      source: input.storedSource,
      indexed,
      unchanged,
      failed,
      removed,
      passages,
      notes,
      crossRefs: 0,
      problems,
    };
  });
}

function firstXmlGzInDir(dirPath: string): Effect.Effect<string | undefined> {
  return listDirEntries(dirPath).pipe(
    Effect.map(
      (entries) =>
        entries
          .filter((f) => f.isFile() && f.name.endsWith(".xml.gz"))
          .map((f) => f.name)
          .toSorted()[0],
    ),
  );
}

function collectTwoLevelItems(
  rootDir: string,
  childAllowed: (name: string) => boolean,
): Effect.Effect<ReadonlyArray<CorpusFileItem>> {
  return Effect.gen(function* () {
    const out: CorpusFileItem[] = [];
    for (const top of (yield* listDirEntries(rootDir)).toSorted((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (!top.isDirectory() || top.name.startsWith("_")) continue;
      const topDir = join(rootDir, top.name);
      for (const child of (yield* listDirEntries(topDir)).toSorted((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        if (!child.isDirectory() || !childAllowed(child.name)) continue;
        const childDir = join(topDir, child.name);
        const xmlGz = yield* firstXmlGzInDir(childDir);
        if (!xmlGz) continue;
        out.push({
          externalId: `${top.name}/${child.name}`,
          filePath: join(childDir, xmlGz),
        });
      }
    }
    return out;
  });
}

function collectSefariaItems(
  sefariaRoot: string,
): Effect.Effect<ReadonlyArray<CorpusFileItem>> {
  return Effect.gen(function* () {
    const out: CorpusFileItem[] = [];
    for (const workEntry of (yield* listDirEntries(sefariaRoot)).toSorted(
      (a, b) => a.name.localeCompare(b.name),
    )) {
      if (!workEntry.isDirectory() || workEntry.name.startsWith("_")) continue;
      const workDir = join(sefariaRoot, workEntry.name);
      const xmlGz = yield* firstXmlGzInDir(workDir);
      if (!xmlGz) continue;
      out.push({
        externalId: workEntry.name,
        filePath: join(workDir, xmlGz),
      });
    }
    return out;
  });
}

function collectPseudepigraphaItems(
  root: string,
  dir: string = root,
): Effect.Effect<ReadonlyArray<CorpusFileItem>> {
  return Effect.gen(function* () {
    const out: CorpusFileItem[] = [];
    for (const entry of (yield* listDirEntries(dir)).toSorted((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push(...(yield* collectPseudepigraphaItems(root, fullPath)));
      } else if (entry.isFile() && entry.name.endsWith(".xml.gz")) {
        const relParent = relative(root, dir).replaceAll("\\", "/");
        out.push({ externalId: relParent, filePath: fullPath });
      }
    }
    return out;
  });
}

function indexOpenBible(
  corpusDir: string,
  limit: number | undefined,
): Effect.Effect<SourceIndexReport, CorpusDbError, SqlClient.SqlClient> {
  return Effect.gen(function* () {
    const zipPath = join(
      corpusDir,
      "reference",
      "openbible",
      "cross-references.zip",
    );
    const zipResult = yield* Effect.result(readBuffer(zipPath, "openbible"));
    if (zipResult._tag === "Failure") {
      return {
        source: "openbible",
        indexed: 0,
        unchanged: 0,
        failed: 1,
        removed: 0,
        passages: 0,
        notes: 0,
        crossRefs: 0,
        problems: [zipResult.failure.message],
      };
    }

    const tsvResult = yield* Effect.result(
      extractZipEntryUtf8(zipResult.success, "cross_references.txt"),
    );
    if (tsvResult._tag === "Failure") {
      return {
        source: "openbible",
        indexed: 0,
        unchanged: 0,
        failed: 1,
        removed: 0,
        passages: 0,
        notes: 0,
        crossRefs: 0,
        problems: [tsvResult.failure.message],
      };
    }

    const allRefs: ReadonlyArray<OpenBibleCrossRef> = parseOpenBibleTsv(
      tsvResult.success,
    );
    const refs = limit !== undefined ? allRefs.slice(0, limit) : allRefs;
    const sql = yield* SqlClient.SqlClient;

    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          for (let i = 0; i < refs.length; i += XREF_BATCH_SIZE) {
            const chunk = refs.slice(i, i + XREF_BATCH_SIZE);
            const placeholders: string[] = [];
            const params: unknown[] = [];
            chunk.forEach((row, idx) => {
              const base = idx * 7;
              placeholders.push(
                `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7})`,
              );
              params.push(
                row.fromRef,
                row.toRef,
                row.fromStartKey,
                row.fromEndKey,
                row.toStartKey,
                row.toEndKey,
                row.votes,
              );
            });
            yield* sql.unsafe(
              `INSERT INTO bible_cross_references
                 (from_ref, to_ref, from_start_key, from_end_key, to_start_key, to_end_key, votes)
               VALUES ${placeholders.join(",")}
               ON CONFLICT (from_ref, to_ref) DO UPDATE SET
                 votes = EXCLUDED.votes,
                 from_start_key = EXCLUDED.from_start_key,
                 from_end_key = EXCLUDED.from_end_key,
                 to_start_key = EXCLUDED.to_start_key,
                 to_end_key = EXCLUDED.to_end_key`,
              params,
            );
          }
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new CorpusDbError({
              message: "Failed to write OpenBible cross-references.",
              cause,
            }),
        ),
      );

    return {
      source: "openbible",
      indexed: 1,
      unchanged: 0,
      failed: 0,
      removed: 0,
      passages: 0,
      notes: 0,
      crossRefs: refs.length,
      problems: [],
    };
  });
}

export const indexCorpus = Effect.fn("corpus.indexCorpus")(function* (
  options: IndexCorpusOptions = {},
): Effect.fn.Return<
  ReadonlyArray<SourceIndexReport>,
  CorpusDirectoryMissingError | CorpusParseError | CorpusDbError,
  CorpusConfig | SqlClient.SqlClient
> {
  const config = yield* CorpusConfig;
  const target = options.source ?? "all";
  const force = options.force ?? false;
  const limit = options.limit;

  yield* ensureDirExists(config.paths.corpusDir);
  yield* runCorpusMigrations;

  const reports: SourceIndexReport[] = [];

  if (target === "all" || target === "ccel") {
    const catalogue: CatalogueMetadata = yield* loadCatalogueMetadata({
      catalogueDir: config.paths.catalogueDir,
      corpusDir: config.paths.corpusDir,
    });
    yield* upsertAuthors(catalogue.authors);
    const items = yield* collectTwoLevelItems(
      join(config.paths.corpusDir, "christian", "ccel"),
      (name) => !name.startsWith("_"),
    );
    reports.push(
      yield* runSourceLoop({
        storedSource: "ccel",
        items,
        force,
        limit,
        refreshUnchanged: (item) =>
          Effect.gen(function* () {
            const listed = catalogue.bookCredits.get(item.externalId);
            const validListing =
              listed && catalogue.authors.has(listed.person)
                ? listed
                : undefined;
            if (!validListing) return;
            const author = catalogue.authors.get(validListing.person);
            const sql = yield* SqlClient.SqlClient;
            yield* sql
              .unsafe(
                `UPDATE corpus_documents SET
                   author_id = $2,
                   author_name = $3,
                   credit = 'single',
                   credit_reason = 'listed in book-credits.toml',
                   era = $4,
                   active_year = $5,
                   traditions = $6::text[]
                 WHERE source = 'ccel' AND external_id = $1
                   AND (author_id, author_name, credit, credit_reason, era, active_year, traditions)
                   IS DISTINCT FROM ($2, $3, 'single', 'listed in book-credits.toml', $4, $5::integer, $6::text[])`,
                [
                  item.externalId,
                  validListing.person,
                  author?.name ?? validListing.person,
                  author?.era ?? null,
                  author?.activeYear ?? null,
                  [...(author?.traditions ?? [])],
                ],
              )
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new CorpusDbError({
                      message: `Failed to refresh credit metadata for "${item.externalId}".`,
                      cause,
                    }),
                ),
              );
          }),
        parseItem: (item, raw, sha) =>
          Effect.gen(function* () {
            const book = yield* readThmlBook(raw);
            const status = ccelPublicationStatus(
              item.externalId,
              book.language,
            );
            if (status !== "in_scope" && status !== "excluded:reference-work") {
              return null;
            }
            const folder = item.externalId.split("/", 1)[0] ?? item.externalId;
            const listed = catalogue.bookCredits.get(item.externalId);
            const validListing =
              listed && catalogue.authors.has(listed.person)
                ? listed
                : undefined;
            const authorKind = catalogue.authors.get(folder)?.kind;
            const credit = resolveBookCredit({
              externalId: item.externalId,
              status,
              creators: book.creators,
              hasHymns: book.hasHymns,
              ...(authorKind !== undefined ? { authorKind } : {}),
              ...(validListing !== undefined ? { listed: validListing } : {}),
            });
            const author = catalogue.authors.get(credit.authorId);
            const url = yield* readSidecarUrl(item.filePath);
            return {
              source: "ccel",
              externalId: item.externalId,
              title: book.title || item.externalId,
              work: item.externalId,
              sha256: sha,
              collection: "",
              collectionName: "",
              authorId: credit.authorId,
              authorName: author?.name ?? credit.authorId,
              credit: credit.credit,
              creditReason: credit.reason,
              era: credit.credit === "single" ? (author?.era ?? null) : null,
              activeYear:
                credit.credit === "single"
                  ? (author?.activeYear ?? null)
                  : null,
              traditions:
                credit.credit === "single" ? (author?.traditions ?? []) : [],
              language: book.language,
              url,
              units: book.units,
              passages: book.passages,
              scripRefs: book.scripRefs,
            } satisfies ParsedDocument;
          }),
      }),
    );
  }

  if (target === "all" || target === "bible") {
    const items = yield* collectTwoLevelItems(
      join(config.paths.corpusDir, "bible", "translations", "biblegateway"),
      (name) => name.includes("."),
    );
    reports.push(
      yield* runSourceLoop({
        storedSource: "biblegateway",
        items,
        force,
        limit,
        parseItem: (item, raw, sha) =>
          Effect.gen(function* () {
            const [translation = "", folder = ""] = item.externalId.split(
              "/",
              2,
            );
            const dotIdx = folder.lastIndexOf(".");
            const book = dotIdx > 0 ? folder.slice(0, dotIdx) : folder;
            const chapter = dotIdx > 0 ? folder.slice(dotIdx + 1) : "1";
            const parsed = yield* readBibleGatewayChapter(raw, book, chapter);
            const url = yield* readSidecarUrl(item.filePath);
            return {
              source: "biblegateway",
              externalId: item.externalId,
              title: parsed.label,
              work: book,
              sha256: sha,
              collection: translation,
              collectionName: parsed.translation || translation,
              authorId: null,
              authorName: "",
              credit: null,
              creditReason: "",
              era: null,
              activeYear: null,
              traditions: [],
              language: "eng",
              url,
              units: [parsed.unit],
              passages: parsed.passages,
              scripRefs: [],
            } satisfies ParsedDocument;
          }),
      }),
    );
  }

  if (target === "all" || target === "sefaria") {
    const items = yield* collectSefariaItems(
      join(config.paths.corpusDir, "jewish", "sefaria"),
    );
    reports.push(
      yield* runSourceLoop({
        storedSource: "sefaria",
        items,
        force,
        limit,
        parseItem: (item, raw, sha) =>
          Effect.gen(function* () {
            const work = yield* readSefariaWork(raw);
            return {
              source: "sefaria",
              externalId: item.externalId,
              title: work.title,
              work: item.externalId,
              sha256: sha,
              collection: work.collection?.key ?? "",
              collectionName:
                work.collection?.name ?? work.categories.join(" > "),
              authorId: null,
              authorName: "",
              credit: null,
              creditReason: "",
              era: work.collection?.era ?? null,
              activeYear: work.collection?.era ? work.collection.year : null,
              traditions: ["jewish"],
              language: "eng",
              url: `https://www.sefaria.org/${item.externalId}`,
              units: work.units,
              passages: work.passages,
              scripRefs: [],
            } satisfies ParsedDocument;
          }),
      }),
    );
  }

  if (target === "all" || target === "pseudepigrapha") {
    const items = yield* collectPseudepigraphaItems(
      join(config.paths.corpusDir, "pseudepigrapha"),
    );
    reports.push(
      yield* runSourceLoop({
        storedSource: "pseudepigrapha",
        items,
        force,
        limit,
        parseItem: (item, raw, sha) =>
          Effect.gen(function* () {
            const [workKey = "", part = ""] = item.externalId.split("/", 2);
            const meta = PSEUDEPIGRAPHA_META[workKey];
            const baseTitle = meta?.[0] ?? workKey.replaceAll("-", " ");
            const title = part
              ? `${baseTitle}, ${part.replaceAll("-", " ")}`
              : baseTitle;
            const unitLabel =
              workKey === "psalms-of-solomon" ? "Psalm" : "Chapter";
            const parsed = yield* readPseudepigraphon(raw, unitLabel);
            const url = yield* readSidecarUrl(item.filePath);
            return {
              source: "pseudepigrapha",
              externalId: item.externalId,
              title,
              work: workKey,
              sha256: sha,
              collection: "pseudepigrapha",
              collectionName: "Old Testament Pseudepigrapha",
              authorId: null,
              authorName: "",
              credit: null,
              creditReason: "",
              era: meta?.[1] ?? null,
              activeYear: null,
              traditions: [],
              language: "eng",
              url,
              units: parsed.units,
              passages: parsed.passages,
              scripRefs: [],
            } satisfies ParsedDocument;
          }),
      }),
    );
  }

  if (target === "all" || target === "openbible") {
    reports.push(yield* indexOpenBible(config.paths.corpusDir, limit));
  }

  return reports;
});
