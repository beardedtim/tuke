import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { computePassageFingerprint, computePassageUuids } from "./chunk.ts";
import { CorpusDbError } from "./errors.ts";
import { upsertAuthors, writeDocumentBatch } from "./indexer.ts";
import { runCorpusMigrations } from "./migrations.ts";
import type { AuthorRecord } from "./readers/catalogue.ts";
import type { ParsedDocument } from "./readers/types.d.ts";
import rawSeedData from "./seed-public-domain.json" with { type: "json" };
import type { MemoryCorpusSeed } from "./service.ts";
import { STORED_TO_PUBLIC_SOURCE } from "./taxonomy.ts";

export interface SeedCrossReference {
  readonly fromRef: string;
  readonly toRef: string;
  readonly fromStartKey: number;
  readonly fromEndKey: number;
  readonly toStartKey: number;
  readonly toEndKey: number;
  readonly votes: number;
}

const seedAuthors = new Map<string, AuthorRecord>();
for (const author of rawSeedData.authors as ReadonlyArray<AuthorRecord>) {
  seedAuthors.set(author.id, author);
}

export const PUBLIC_DOMAIN_SEED_AUTHORS: ReadonlyMap<string, AuthorRecord> =
  seedAuthors;

type RawBibleVerseRow = readonly [
  ref: string,
  verseKey: number,
  label: string,
  body: string,
];

type RawBibleChapterRow = readonly [
  externalId: string,
  title: string,
  work: string,
  unitKey: string,
  sha256: string,
  collection: string,
  collectionName: string,
  heading: string,
  wordsOfJesus: boolean,
  verses: ReadonlyArray<RawBibleVerseRow>,
];

function expandBibleChapter(row: RawBibleChapterRow): ParsedDocument {
  const [
    externalId,
    title,
    work,
    unitKey,
    sha256,
    collection,
    collectionName,
    heading,
    wordsOfJesus,
    verses,
  ] = row;
  return {
    source: "biblegateway",
    externalId,
    title,
    work,
    sha256,
    collection,
    collectionName,
    authorId: null,
    authorName: "",
    credit: null,
    creditReason: "public-domain twin seed",
    era: null,
    activeYear: null,
    traditions: [],
    language: "eng",
    url: null,
    units: [
      {
        unitKey,
        parentKey: null,
        ord: 0,
        depth: 0,
        kind: "chapter",
        title,
        sectionPath: [title],
        editorial: false,
        blocks: [
          { kind: "heading", level: 2, text: heading },
          ...verses.map(([ref, , label, body]) => ({
            kind: "poetry" as const,
            lines: [body],
            ref,
            label,
            ...(wordsOfJesus ? { wordsOfJesus: true } : {}),
          })),
        ],
        notes: [],
      },
    ],
    passages: verses.map(([ref, vKey, label, body]) => ({
      kind: "text" as const,
      unitKey,
      ref,
      startVerseKey: vKey,
      endVerseKey: vKey,
      label,
      sectionPath: [title, heading],
      body,
      editorial: false,
    })),
    scripRefs: [],
  };
}

export function getPublicDomainSeedDocuments(): ReadonlyArray<ParsedDocument> {
  return [
    ...(
      rawSeedData.bibleChapters as unknown as ReadonlyArray<RawBibleChapterRow>
    ).map(expandBibleChapter),
    ...(rawSeedData.documents as unknown as ReadonlyArray<ParsedDocument>),
  ];
}

export const PUBLIC_DOMAIN_SEED_CROSS_REFS: ReadonlyArray<SeedCrossReference> =
  rawSeedData.crossRefs;

function toMemoryDocument(
  doc: ParsedDocument,
): MemoryCorpusSeed["documents"][number] {
  const uuids = computePassageUuids(doc.source, doc.externalId, doc.passages);
  return {
    source: STORED_TO_PUBLIC_SOURCE[doc.source],
    workId: doc.externalId,
    title: doc.title,
    collection: doc.collection,
    collectionName: doc.collectionName,
    authorId: doc.authorId,
    authorName: doc.authorName,
    credit: doc.credit,
    era: doc.era,
    traditions: doc.traditions,
    units: doc.units.map((u) => ({
      unitKey: u.unitKey,
      parentKey: u.parentKey,
      depth: u.depth,
      kind: u.kind,
      title: u.title,
      sectionPath: u.sectionPath,
      editorial: u.editorial,
      blocks: u.blocks,
      notes: u.notes,
      scripRefs: doc.scripRefs.filter((sref) => sref.unitKey === u.unitKey),
    })),
    passages: doc.passages.map((p, idx) => ({
      id: uuids[idx] as string,
      kind: p.kind,
      unitKey: p.unitKey,
      ref: p.ref,
      startVerseKey: p.startVerseKey,
      endVerseKey: p.endVerseKey,
      label: p.label,
      sectionPath: p.sectionPath,
      body: p.body,
      editorial: p.editorial,
      fingerprint: computePassageFingerprint(p.body),
    })),
  };
}

export function buildMemoryCorpusSeed(
  documents: ReadonlyArray<ParsedDocument>,
  crossRefs: ReadonlyArray<SeedCrossReference>,
): MemoryCorpusSeed {
  return {
    documents: documents.map(toMemoryDocument),
    crossReferences: crossRefs.map((ref) => ({
      fromRef: ref.fromRef,
      toRef: ref.toRef,
      votes: ref.votes,
      fromStartKey: ref.fromStartKey,
      fromEndKey: ref.fromEndKey,
    })),
  };
}

export function getPublicDomainMemorySeed(): MemoryCorpusSeed {
  return buildMemoryCorpusSeed(
    getPublicDomainSeedDocuments(),
    PUBLIC_DOMAIN_SEED_CROSS_REFS,
  );
}

export const seedPublicDomainCorpusIfEmpty: Effect.Effect<
  boolean,
  CorpusDbError,
  SqlClient.SqlClient
> = Effect.gen(function* () {
  yield* runCorpusMigrations;
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql
    .unsafe<{ readonly count: string | number }>(
      "SELECT COUNT(*)::int AS count FROM corpus_documents",
    )
    .pipe(
      Effect.mapError(
        (cause) =>
          new CorpusDbError({
            message: "Failed to check whether corpus_documents is empty.",
            cause,
          }),
      ),
    );
  if (Number(rows[0]?.count ?? 0) > 0) {
    return false;
  }

  yield* upsertAuthors(PUBLIC_DOMAIN_SEED_AUTHORS);
  yield* writeDocumentBatch(getPublicDomainSeedDocuments());
  for (const ref of PUBLIC_DOMAIN_SEED_CROSS_REFS) {
    yield* sql
      .unsafe(
        `INSERT INTO bible_cross_references
           (from_ref, to_ref, from_start_key, from_end_key, to_start_key, to_end_key, votes)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (from_ref, to_ref) DO NOTHING`,
        [
          ref.fromRef,
          ref.toRef,
          ref.fromStartKey,
          ref.fromEndKey,
          ref.toStartKey,
          ref.toEndKey,
          ref.votes,
        ],
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new CorpusDbError({
              message: `Failed to seed cross-reference "${ref.fromRef}" -> "${ref.toRef}".`,
              cause,
            }),
        ),
      );
  }
  return true;
});
