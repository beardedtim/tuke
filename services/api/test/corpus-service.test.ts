import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Tracer } from "effect";
import { SqlError } from "effect/sql";
import { computePassageFingerprint } from "../src/corpus/chunk.ts";
import {
  CorpusEmbedder,
  type CorpusEmbedderService,
  type EmbeddingProfile,
} from "../src/corpus/embedding.ts";
import {
  CorpusService,
  type MemoryCorpusSeed,
  type RetrievalMode,
} from "../src/corpus/service.ts";
import { makeFakeSqlLayer } from "./helpers/fake-sql.ts";

const UUID_1 = "11111111-1111-5111-8111-111111111111";
const UUID_2 = "22222222-2222-5222-8222-222222222222";
const UUID_3 = "33333333-3333-5333-8333-333333333333";
const UUID_NOTE = "44444444-4444-5444-8444-444444444444";

const SHARED_BODY =
  "Our heart is restless until it finds its rest in thee O Lord who made us for thyself.";
const SHARED_FP = computePassageFingerprint(SHARED_BODY);

const SEED: MemoryCorpusSeed = {
  documents: [
    {
      source: "ccel",
      workId: "augustine/confess",
      title: "Confessions",
      authorId: "augustine",
      authorName: "Augustine of Hippo",
      credit: "single",
      era: "300-600",
      traditions: ["early-church", "latin"],
      units: [
        {
          unitKey: "pref",
          kind: "section",
          title: "Translator's Preface",
          sectionPath: ["Translator's Preface"],
          editorial: true,
          blocks: [{ kind: "paragraph", text: "Editorial restless note." }],
        },
        {
          unitKey: "book1",
          kind: "section",
          title: "Book I",
          sectionPath: ["Book I"],
          editorial: false,
          blocks: [{ kind: "paragraph", text: SHARED_BODY }],
          notes: ["Pusey note."],
          scripRefs: [
            {
              unitKey: "book1",
              osisRef: "Ps.23.1",
              rawCitation: "Psalm 23:1",
              startVerseKey: 19_023_001,
              endVerseKey: 19_023_001,
            },
          ],
        },
      ],
      passages: [
        {
          id: UUID_1,
          kind: "text",
          unitKey: "book1",
          ref: null,
          sectionPath: ["Book I"],
          body: SHARED_BODY,
          editorial: false,
          fingerprint: SHARED_FP,
        },
        {
          id: UUID_NOTE,
          kind: "note",
          unitKey: "book1",
          ref: null,
          sectionPath: ["Book I"],
          body: "Pusey note.",
          editorial: false,
        },
      ],
    },
    {
      source: "ccel",
      workId: "schaff/npnf101",
      title: "NPNF1-01 Confessions",
      authorId: "augustine",
      authorName: "Augustine of Hippo",
      credit: "single",
      era: "300-600",
      traditions: ["early-church", "latin"],
      units: [
        {
          unitKey: "vi",
          kind: "section",
          title: "Book I",
          sectionPath: ["Book I"],
          editorial: false,
          blocks: [{ kind: "paragraph", text: SHARED_BODY }],
        },
      ],
      passages: [
        {
          id: UUID_2,
          kind: "text",
          unitKey: "vi",
          ref: null,
          sectionPath: ["Book I"],
          body: SHARED_BODY,
          editorial: false,
          fingerprint: SHARED_FP,
        },
      ],
    },
    {
      source: "bible",
      workId: "Ps",
      title: "Psalm 23",
      collection: "WEB",
      collectionName: "World English Bible",
      units: [
        {
          unitKey: "Ps.23",
          kind: "chapter",
          title: "Psalm 23",
          sectionPath: ["Psalm 23"],
          blocks: [
            {
              kind: "poetry",
              lines: ["The Lord is my shepherd."],
              ref: "Ps.23.1",
              label: "Psalm 23:1",
            },
          ],
          notes: ["A Psalm of David."],
        },
      ],
      passages: [
        {
          id: UUID_3,
          kind: "text",
          unitKey: "Ps.23",
          ref: "Ps.23.1",
          startVerseKey: 19_023_001,
          endVerseKey: 19_023_001,
          label: "Psalm 23:1",
          sectionPath: ["Psalm 23", "The Shepherd"],
          body: "The Lord is my shepherd; I shall not want.",
        },
      ],
    },
  ],
  crossReferences: [
    {
      fromRef: "Ps.23.1",
      toRef: "John.10.11",
      fromStartKey: 19_023_001,
      fromEndKey: 19_023_001,
      votes: 120,
    },
  ],
};

function makePassageRow(overrides: Record<string, unknown>) {
  return {
    uuid: UUID_1,
    source: "ccel",
    kind: "text",
    external_id: "aug/confess",
    title: "Confessions",
    author_id: null,
    author_name: "",
    credit: null,
    era: null,
    traditions: [],
    collection: "",
    collection_name: "",
    section_path: [],
    unit_key: "u1",
    ref: null,
    label: "",
    editorial: false,
    body: SHARED_BODY,
    fingerprint: null,
    score: 1,
    snippet: "",
    ...overrides,
  };
}

function assertQueryErrorCode(
  err: { readonly _tag: string; readonly code?: string },
  expectedCode: string,
): void {
  assert.strictEqual(err._tag, "InvalidCorpusQueryError");
  if (err._tag === "InvalidCorpusQueryError") {
    assert.strictEqual(err.code, expectedCode);
  }
}

const TEST_PROFILE: EmbeddingProfile = {
  key: "qwen3-4b",
  togetherModel: "Qwen/Qwen3-Embedding-4B",
  dims: 4,
  indexDims: 2,
  rerankDims: 4,
  queryInstruction: "Retrieve matching passages",
};

const TEST_VECTOR = [0.5, 0.5, 0.5, 0.5] as const;

function makeSpanCollector() {
  const spans: Array<Tracer.NativeSpan> = [];
  const tracer = Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  const searchAttrs = () =>
    spans
      .filter((s) => s.name.endsWith("searchPassages"))
      .map((s) => Object.fromEntries(s.attributes.entries()));
  const spanNames = () => spans.map((s) => s.name);
  return { tracer, searchAttrs, spanNames };
}

function makeEmbedderLayer(
  embed: CorpusEmbedderService["embed"],
  profile: EmbeddingProfile = TEST_PROFILE,
) {
  return Layer.succeed(CorpusEmbedder, CorpusEmbedder.of({ profile, embed }));
}

function bibleTranslationValues(overview: {
  readonly sources: ReadonlyArray<{
    readonly key: string;
    readonly filters: ReadonlyArray<{
      readonly key: string;
      readonly values: ReadonlyArray<{
        readonly key: string;
        readonly name: string;
        readonly count: number;
      }>;
    }>;
  }>;
}) {
  return overview.sources
    .find((s) => s.key === "bible")
    ?.filters.find((f) => f.key === "translation")?.values;
}

function encodeOffset(offset: number): string {
  return Buffer.from(JSON.stringify({ offset })).toString("base64url");
}

describe("CorpusService.layerMemory", () => {
  it.effect(
    "describes corpus with real filter counts, finds authors, searches with dedupe, reads passages/scripture/units",
    () =>
      Effect.gen(function* () {
        const svc = yield* CorpusService;

        const overview = yield* svc.describeCorpus();
        assert.strictEqual(overview.indexed, true);
        assert.strictEqual(overview.totalPassages, 4);
        const ccelSrc = overview.sources.find((s) => s.key === "ccel");
        const eraFilter = ccelSrc?.filters.find((f) => f.key === "era");
        assert.strictEqual(
          eraFilter?.values.find((v) => v.key === "300-600")?.count,
          3,
        );
        const tradFilter = ccelSrc?.filters.find((f) => f.key === "tradition");
        assert.strictEqual(
          tradFilter?.values.find((v) => v.key === "early-church")?.count,
          3,
        );

        const authors = yield* svc.findAuthors({ name: "august" });
        assert.strictEqual(authors.length, 1);
        assert.strictEqual(authors[0]?.key, "augustine");
        assert.strictEqual(authors[0]?.passages, 3);

        const deduped = yield* svc.searchPassages({
          query: "heart restless",
          scopes: [{ source: "ccel", filters: { author: "augustine" } }],
          mode: "all",
          notes: "exclude",
        });
        assert.strictEqual(deduped.total, 2);
        assert.strictEqual(deduped.hits.length, 1);
        assert.strictEqual(deduped.hits[0]?.alsoIn.length, 1);
        assert.strictEqual(
          deduped.hits[0]?.alsoIn[0]?.workId,
          "schaff/npnf101",
        );

        const phraseHits = yield* svc.searchPassages({
          query: "restless until",
          mode: "phrase",
        });
        assert.strictEqual(phraseHits.total, 2);

        const passage = yield* svc.getPassage(UUID_1);
        assert.strictEqual(passage.workId, "augustine/confess");
        assert.deepStrictEqual(passage.notes, [UUID_NOTE]);

        const scripture = yield* svc.readScripture({ ref: "Psalm 23:1" });
        assert.strictEqual(scripture.osisRef, "Ps.23.1");
        assert.strictEqual(scripture.verses.length, 1);
        assert.strictEqual(scripture.crossReferences[0]?.toRef, "John.10.11");
        assert.strictEqual(
          scripture.citingClassics[0]?.workId,
          "augustine/confess",
        );
        assert.strictEqual(scripture.prevChapterRef, "Ps.22");
        assert.strictEqual(scripture.nextChapterRef, "Ps.24");

        const works = yield* svc.listWorks({
          source: "ccel",
          query: "confess",
          limit: 1,
        });
        assert.strictEqual(works.works.length, 1);
        assert.isString(works.nextCursor);

        const outline = yield* svc.getWorkOutline("ccel", "augustine/confess");
        assert.strictEqual(outline.units.length, 2);

        const unit = yield* svc.readWorkUnit(
          "ccel",
          "augustine/confess",
          "book1",
        );
        assert.strictEqual(unit.prevUnitKey, "pref");
        assert.strictEqual(unit.nextUnitKey, null);
        assert.strictEqual(unit.scripRefs.length, 1);
      }).pipe(Effect.provide(CorpusService.layerMemory(SEED))),
  );

  it.effect(
    "validates queries, cursors, unknown sources/filters, and missing items",
    () =>
      Effect.gen(function* () {
        const svc = yield* CorpusService;

        assertQueryErrorCode(
          yield* svc.searchPassages({ query: "   " }).pipe(Effect.flip),
          "empty_query",
        );
        assertQueryErrorCode(
          yield* svc.searchPassages({ query: "a\0b" }).pipe(Effect.flip),
          "invalid_value",
        );
        assertQueryErrorCode(
          yield* svc
            .searchPassages({ query: "grace", limit: 99 })
            .pipe(Effect.flip),
          "invalid_value",
        );
        assertQueryErrorCode(
          yield* svc
            .searchPassages({ query: "grace", cursor: "not-valid-base64" })
            .pipe(Effect.flip),
          "invalid_cursor",
        );
        assertQueryErrorCode(
          yield* svc
            .searchPassages({
              query: "grace",
              cursor: Buffer.from(JSON.stringify({ offset: -5 })).toString(
                "base64url",
              ),
            })
            .pipe(Effect.flip),
          "invalid_cursor",
        );
        assertQueryErrorCode(
          yield* svc
            .searchPassages({
              query: "grace",
              scopes: [{ source: "bible", filters: { author: "augustine" } }],
            })
            .pipe(Effect.flip),
          "unknown_filter",
        );
        assertQueryErrorCode(
          yield* svc
            .searchPassages({
              query: "grace",
              scopes: [{ source: "ccel" }, { source: "ccel" }],
            })
            .pipe(Effect.flip),
          "unknown_source",
        );

        const badUuid = yield* svc.getPassage("not-a-uuid").pipe(Effect.flip);
        assert.strictEqual(badUuid._tag, "InvalidCorpusQueryError");

        const missingPassage = yield* svc
          .getPassage("99999999-9999-5999-8999-999999999999")
          .pipe(Effect.flip);
        assert.strictEqual(missingPassage._tag, "CorpusItemNotFoundError");

        const missingWork = yield* svc
          .getWorkOutline("ccel", "nope/missing")
          .pipe(Effect.flip);
        assert.strictEqual(missingWork._tag, "CorpusItemNotFoundError");

        const missingUnit = yield* svc
          .readWorkUnit("ccel", "augustine/confess", "nope")
          .pipe(Effect.flip);
        assert.strictEqual(missingUnit._tag, "CorpusItemNotFoundError");

        const missingScripture = yield* svc
          .readScripture({ ref: "Exod 1:1" })
          .pipe(Effect.flip);
        assert.strictEqual(missingScripture._tag, "CorpusItemNotFoundError");

        // Cover remaining memory service branches: notes:only, editorial exclusion,
        // whole-chapter scripture, translation filter, listWorks filters, findAuthors filters
        const notesOnly = yield* svc.searchPassages({
          query: "Pusey",
          notes: "only",
        });
        assert.strictEqual(notesOnly.total, 1);
        assert.strictEqual(notesOnly.hits[0]?.id, UUID_NOTE);
        assert.strictEqual(
          (yield* svc.searchPassages({ query: "Pusey", notes: "exclude" }))
            .total,
          0,
        );
        assert.strictEqual(
          (yield* svc.searchPassages({ query: "Pusey", notes: "include" }))
            .total,
          1,
        );

        const nonEditorial = yield* svc.searchPassages({
          query: "restless",
          scopes: [{ source: "ccel", filters: { era: "300-600" } }],
        });
        assert.strictEqual(nonEditorial.total, 2);
        assert.isTrue(nonEditorial.hits.every((h) => !h.editorial));

        const byTrad = yield* svc.searchPassages({
          query: "restless",
          scopes: [{ source: "ccel", filters: { tradition: "latin" } }],
        });
        assert.strictEqual(byTrad.total, 2);

        const byTranslation = yield* svc.searchPassages({
          query: "shepherd",
          scopes: [{ source: "bible", filters: { translation: "web" } }],
        });
        assert.strictEqual(byTranslation.total, 1);
        assert.isTrue(byTranslation.hits[0]?.where.includes("(WEB)"));

        const wholeChapter = yield* svc.readScripture({
          ref: "Psalm 23",
          translations: ["web"],
        });
        assert.strictEqual(wholeChapter.isWholeChapter, true);
        assert.strictEqual(wholeChapter.verses[0]?.blocks[0]?.kind, "poetry");

        const filteredAuthors = yield* svc.findAuthors({
          era: "300-600",
          tradition: "latin",
          name: "aug",
          limit: 5,
        });
        assert.strictEqual(filteredAuthors.length, 1);
        assert.strictEqual(
          (yield* svc.findAuthors({ era: "1500-1660" })).length,
          0,
        );
        assert.strictEqual(
          (yield* svc.findAuthors({ tradition: "reformed" })).length,
          0,
        );
        assert.strictEqual(
          (yield* svc.findAuthors({ name: "nobody" })).length,
          0,
        );

        const filteredWorks = yield* svc.listWorks({
          author: "augustine",
          era: "300-600",
          tradition: "latin",
          query: "confess",
        });
        assert.strictEqual(filteredWorks.works.length, 2);
        assert.strictEqual(
          (yield* svc.listWorks({ collection: "WEB" })).works.length,
          1,
        );
        assert.strictEqual(
          (yield* svc.listWorks({ author: "other" })).works.length,
          0,
        );
        assert.strictEqual(
          (yield* svc.listWorks({ era: "1500-1660" })).works.length,
          0,
        );
        assert.strictEqual(
          (yield* svc.listWorks({ tradition: "baptist" })).works.length,
          0,
        );
        assert.strictEqual(
          (yield* svc.listWorks({ query: "nonexistent" })).works.length,
          0,
        );

        assertQueryErrorCode(
          yield* svc
            .searchPassages({
              query: "grace",
              scopes: [{ source: "ccel", filters: { author: "   " } }],
            })
            .pipe(Effect.flip),
          "invalid_value",
        );
        assertQueryErrorCode(
          yield* svc
            .searchPassages({
              query: "grace",
              scopes: [{ source: "unknown" as "ccel" }],
            })
            .pipe(Effect.flip),
          "unknown_source",
        );
        assertQueryErrorCode(
          yield* svc
            .searchPassages({
              query: "grace",
              cursor: Buffer.from("{badjson").toString("base64url"),
            })
            .pipe(Effect.flip),
          "invalid_cursor",
        );

        // Cover dedupe limit truncation and same-work duplicate suppression
        const pageOne = yield* svc.searchPassages({
          query: "restless",
          limit: 1,
        });
        assert.strictEqual(pageOne.hits.length, 1);
        assert.isString(pageOne.nextCursor);
        const pageTwo = yield* svc.searchPassages({
          query: "restless",
          limit: 1,
          ...(pageOne.nextCursor ? { cursor: pageOne.nextCursor } : {}),
        });
        assert.strictEqual(pageTwo.hits.length, 1);

        const notePassage = yield* svc.getPassage(UUID_NOTE);
        assert.strictEqual(notePassage.kind, "note");
        assert.deepStrictEqual(notePassage.notes, [UUID_1]);
        assert.strictEqual(notePassage.previousId, null);
        assert.strictEqual(notePassage.nextId, null);

        const chapterOne = yield* svc.readScripture({ ref: "Psalm 23:1" });
        assert.strictEqual(chapterOne.prevChapterRef, "Ps.22");
        assert.strictEqual(chapterOne.nextChapterRef, "Ps.24");

        const memVectorErr = yield* svc
          .searchPassages({ query: "restless", retrieval: "vector" })
          .pipe(Effect.flip);
        assert.strictEqual(memVectorErr._tag, "CorpusEmbeddingError");
        assert.strictEqual(
          memVectorErr.message,
          "Vector search is not available in in-memory corpus mode.",
        );
      }).pipe(Effect.provide(CorpusService.layerMemory(SEED))),
  );
});

describe("CorpusService.layerPg", () => {
  it.effect(
    "returns empty unindexed overview when tables are missing (42P01)",
    () =>
      Effect.gen(function* () {
        const fake = makeFakeSqlLayer(() =>
          Effect.fail(
            new SqlError.SqlError({
              reason: new SqlError.UnknownError({
                cause: {
                  code: "42P01",
                  message: 'relation "corpus_passages" does not exist',
                },
                message: 'relation "corpus_passages" does not exist',
              }),
            }),
          ),
        );
        const pgLayer = CorpusService.layerPg.pipe(Layer.provide(fake.layer));
        const overview = yield* CorpusService.pipe(
          Effect.flatMap((s) => s.describeCorpus()),
          Effect.provide(pgLayer),
        );
        assert.strictEqual(overview.indexed, false);
        assert.strictEqual(overview.totalPassages, 0);
        assert.strictEqual(overview.sources.length, 4);
      }),
  );

  it.effect("covers all 8 CorpusService.layerPg methods against fake SQL", () =>
    Effect.gen(function* () {
      const docRow = {
        id: 42,
        source: "ccel",
        external_id: "augustine/confess",
        title: "Confessions",
        collection: "",
        collection_name: "",
        author_id: "augustine",
        author_name: "Augustine of Hippo",
        credit: "single",
        era: "300-600",
        traditions: ["early-church", "latin"],
        passage_count: 5,
      };
      const fake = makeFakeSqlLayer((sql) => {
        if (sql.includes("GROUP BY d.source, p.editorial")) {
          return Effect.succeed([
            {
              source: "ccel",
              editorial: false,
              era: "300-600",
              traditions: ["early-church", "latin"],
              collection: "",
              count: 5,
            },
            {
              source: "sefaria",
              editorial: false,
              era: "to-300",
              traditions: ["jewish"],
              collection: "mishnah",
              count: 3,
            },
          ]);
        }
        if (sql.includes("GROUP BY d.author_id")) {
          return Effect.succeed([
            {
              author_id: "augustine",
              author_name: "Augustine of Hippo",
              era: "300-600",
              traditions: ["early-church", "latin"],
              passages: 5,
            },
          ]);
        }
        if (sql.includes("SELECT id FROM corpus_documents")) {
          return Effect.succeed([{ id: 42 }]);
        }
        if (sql.includes("AS total FROM corpus_passages")) {
          return Effect.succeed([{ total: 1 }]);
        }
        if (sql.includes("WITH ranked AS")) {
          return Effect.succeed([
            {
              ...docRow,
              uuid: UUID_1,
              kind: "text",
              section_path: ["Book I"],
              unit_key: "book1",
              ref: null,
              label: "",
              editorial: false,
              body: SHARED_BODY,
              fingerprint: SHARED_FP,
              score: 4.5,
              snippet: "Our <b>heart</b> is restless",
            },
          ]);
        }
        if (sql.includes("WITH m AS")) {
          return Effect.succeed([
            {
              source: "ccel",
              n: 5,
              editorial: false,
              credit: "single",
              author_id: "augustine",
              author_name: "Augustine of Hippo",
              era: "300-600",
              traditions: ["early-church", "latin"],
              collection: "",
              collection_name: "",
            },
          ]);
        }
        if (sql.includes("WHERE p.uuid = $1::uuid")) {
          return Effect.succeed([
            {
              ...docRow,
              uuid: UUID_1,
              kind: "text",
              section_path: ["Book I"],
              unit_key: "book1",
              ref: null,
              label: "",
              editorial: false,
              body: SHARED_BODY,
              seq: 0,
              document_id: 42,
            },
          ]);
        }
        if (sql.includes("SELECT uuid FROM corpus_passages")) {
          return Effect.succeed([{ uuid: UUID_NOTE }]);
        }
        if (
          sql.includes("FROM corpus_passages p") &&
          sql.includes("start_verse_key <=")
        ) {
          return Effect.succeed([
            {
              collection: "WEB",
              collection_name: "World English Bible",
              ref: "John.3.16",
              label: "John 3:16",
              section_path: ["John 3", "God's Love"],
              body: "For God so loved the world.",
              unit_key: "John.3",
              blocks_json: JSON.stringify([
                { kind: "paragraph", text: "For God so loved the world." },
              ]),
              notes_json: JSON.stringify(["Sample note"]),
            },
          ]);
        }
        if (sql.includes("FROM bible_cross_references")) {
          return Effect.succeed([
            { from_ref: "John.3.16", to_ref: "Rom.5.8", votes: 100 },
          ]);
        }
        if (sql.includes("FROM corpus_scriprefs s")) {
          return Effect.succeed([
            {
              external_id: "augustine/confess",
              title: "Confessions",
              author_name: "Augustine of Hippo",
              unit_key: "book1",
              passage_uuid: UUID_1,
              osis_ref: "John.3.16",
              raw_citation: "John 3:16",
            },
          ]);
        }
        if (sql.includes("FROM corpus_documents\n       WHERE")) {
          return Effect.succeed([docRow]);
        }
        if (sql.includes("SELECT * FROM corpus_documents")) {
          return Effect.succeed([docRow]);
        }
        if (sql.includes("SELECT unit_key, parent_key")) {
          return Effect.succeed([
            {
              unit_key: "book1",
              parent_key: null,
              ord: 0,
              depth: 0,
              kind: "section",
              title: "Book I",
              editorial: false,
              notes_json: "[]",
            },
          ]);
        }
        if (sql.includes("SELECT unit_key, title, section_path")) {
          return Effect.succeed([
            {
              unit_key: "book1",
              title: "Book I",
              section_path: ["Book I"],
              editorial: false,
              blocks_json: JSON.stringify([
                { kind: "paragraph", text: SHARED_BODY },
              ]),
              notes_json: JSON.stringify(["Note"]),
              prev_unit_key: null,
              next_unit_key: "book2",
            },
          ]);
        }
        if (sql.includes("FROM corpus_scriprefs WHERE document_id")) {
          return Effect.succeed([
            {
              unit_key: "book1",
              osis_ref: "Ps.23.1",
              raw_citation: "Ps 23:1",
              start_verse_key: 19_023_001,
              end_verse_key: 19_023_001,
            },
          ]);
        }
        return Effect.succeed([]);
      });

      const pgLayer = CorpusService.layerPg.pipe(Layer.provide(fake.layer));
      yield* Effect.gen(function* () {
        const svc = yield* CorpusService;

        const overview = yield* svc.describeCorpus();
        assert.strictEqual(overview.indexed, true);
        assert.strictEqual(overview.totalPassages, 8);
        const sefariaCol = overview.sources
          .find((s) => s.key === "sefaria")
          ?.filters.find((f) => f.key === "collection")
          ?.values.find((v) => v.key === "mishnah");
        assert.strictEqual(sefariaCol?.count, 3);

        const authors = yield* svc.findAuthors({ name: "aug" });
        assert.strictEqual(authors[0]?.key, "augustine");

        const search = yield* svc.searchPassages({
          query: "heart",
          scopes: [
            {
              source: "ccel",
              filters: { author: "augustine", era: "300-600" },
            },
          ],
          notes: "exclude",
        });
        assert.strictEqual(search.total, 1);
        assert.strictEqual(search.hits[0]?.id, UUID_1);
        assert.strictEqual(search.facets.ccel?.era?.[0]?.key, "300-600");

        const passage = yield* svc.getPassage(UUID_1);
        assert.strictEqual(passage.id, UUID_1);
        assert.deepStrictEqual(passage.notes, [UUID_NOTE]);

        const scripture = yield* svc.readScripture({
          ref: "John 3:16",
          translations: ["WEB"],
        });
        assert.strictEqual(scripture.verses[0]?.translation, "WEB");
        assert.strictEqual(scripture.crossReferences[0]?.toRef, "Rom.5.8");
        assert.strictEqual(
          scripture.citingClassics[0]?.workId,
          "augustine/confess",
        );

        const works = yield* svc.listWorks({ source: "ccel" });
        assert.strictEqual(works.works[0]?.workId, "augustine/confess");

        const outline = yield* svc.getWorkOutline("ccel", "augustine/confess");
        assert.strictEqual(outline.units[0]?.unitKey, "book1");

        const unit = yield* svc.readWorkUnit(
          "ccel",
          "augustine/confess",
          "book1",
        );
        assert.strictEqual(unit.nextUnitKey, "book2");
        assert.strictEqual(unit.scripRefs[0]?.osisRef, "Ps.23.1");
      }).pipe(Effect.provide(pgLayer));

      assert.isTrue(fake.queries.some((q) => q.sql.includes("pdb.const(0)")));
      assert.isTrue(
        fake.queries.some((q) =>
          q.sql.includes("p.editorial @@@ pdb.term(false)"),
        ),
      );
    }),
  );

  it.effect(
    "returns empty hits when filtered document lookup matches no docs and surfaces 404s",
    () =>
      Effect.gen(function* () {
        const fake = makeFakeSqlLayer(() => Effect.succeed([]));
        const pgLayer = CorpusService.layerPg.pipe(Layer.provide(fake.layer));

        yield* Effect.gen(function* () {
          const svc = yield* CorpusService;
          const empty = yield* svc.searchPassages({
            query: "grace",
            scopes: [{ source: "ccel", filters: { author: "nobody" } }],
            facets: false,
          });
          assert.strictEqual(empty.total, 0);
          assert.deepStrictEqual(empty.hits, []);

          // Zero-match filtered scope followed by matching scope keeps SQL $1..$N contiguous
          const mixedScopes = yield* svc.searchPassages({
            query: "grace",
            scopes: [
              { source: "ccel", filters: { author: "nobody" } },
              { source: "bible" },
            ],
            facets: false,
          });
          assert.strictEqual(mixedScopes.total, 0);
          const countQuery = fake.queries.find((q) =>
            q.sql.includes("AS total FROM corpus_passages"),
          );
          assert.isTrue(
            countQuery?.sql.includes("p.source === $2::pdb.const(0)"),
          );
          assert.isFalse(countQuery?.sql.includes("$3"));
          assert.deepStrictEqual(countQuery?.params, ["grace", "biblegateway"]);

          assert.strictEqual(
            (yield* svc.getPassage(UUID_1).pipe(Effect.flip))._tag,
            "CorpusItemNotFoundError",
          );
          assert.strictEqual(
            (yield* svc.readScripture({ ref: "John 3:16" }).pipe(Effect.flip))
              ._tag,
            "CorpusItemNotFoundError",
          );
          assert.strictEqual(
            (yield* svc.getWorkOutline("ccel", "x/y").pipe(Effect.flip))._tag,
            "CorpusItemNotFoundError",
          );
          assert.strictEqual(
            (yield* svc.readWorkUnit("ccel", "x/y", "u").pipe(Effect.flip))
              ._tag,
            "CorpusItemNotFoundError",
          );
        }).pipe(Effect.provide(pgLayer));
      }),
  );

  it.effect(
    "covers layerPg non-42P01 DB errors, format variants, facets, and invalid JSON blocks",
    () =>
      Effect.gen(function* () {
        const boomLayer = CorpusService.layerPg.pipe(
          Layer.provide(
            makeFakeSqlLayer(() =>
              Effect.fail(
                new SqlError.SqlError({
                  reason: new SqlError.ConnectionError({
                    cause: new Error("pg down"),
                    message: "pg down",
                  }),
                }),
              ),
            ).layer,
          ),
        );
        const dbErr = yield* CorpusService.pipe(
          Effect.flatMap((s) => s.describeCorpus()),
          Effect.provide(boomLayer),
          Effect.flip,
        );
        assert.strictEqual(dbErr._tag, "CorpusDbError");

        const nested42 = CorpusService.layerPg.pipe(
          Layer.provide(
            makeFakeSqlLayer(() =>
              Effect.fail(
                new SqlError.SqlError({
                  reason: new SqlError.UnknownError({
                    cause: { cause: { code: "42P01" } },
                    message: "missing",
                  }),
                }),
              ),
            ).layer,
          ),
        );
        const nestedOverview = yield* CorpusService.pipe(
          Effect.flatMap((s) => s.describeCorpus()),
          Effect.provide(nested42),
        );
        assert.strictEqual(nestedOverview.indexed, false);

        const multiFake = makeFakeSqlLayer((sql) => {
          if (sql.includes("SELECT id FROM corpus_documents")) {
            return Effect.succeed([{ id: 1 }]);
          }
          if (sql.includes("AS total FROM corpus_passages")) {
            return Effect.succeed([{ total: 4 }]);
          }
          if (sql.includes("WITH ranked AS")) {
            return Effect.succeed([
              {
                uuid: UUID_1,
                source: "ccel",
                kind: "text",
                external_id: "a/b",
                title: "Book A",
                author_id: "aug",
                author_name: "Augustine",
                credit: "single",
                era: "300-600",
                traditions: ["early-church"],
                collection: "",
                collection_name: "",
                section_path: ["Preface"],
                unit_key: "u1",
                ref: null,
                label: "",
                editorial: true,
                body: SHARED_BODY,
                fingerprint: SHARED_FP,
                score: 3,
                snippet: SHARED_BODY,
              },
              {
                uuid: UUID_2,
                source: "ccel",
                kind: "text",
                external_id: "c/d",
                title: "Book C",
                author_id: null,
                author_name: "",
                credit: "anonymous",
                era: null,
                traditions: [],
                collection: "",
                collection_name: "",
                section_path: ["Ch 1"],
                unit_key: "u2",
                ref: null,
                label: "",
                editorial: false,
                body: SHARED_BODY,
                fingerprint: null,
                score: 2,
                snippet: "",
              },
              makePassageRow({
                uuid: UUID_3,
                source: "biblegateway",
                external_id: "WEB/Ps.1",
                title: "Psalm 1",
                collection: "WEB",
                collection_name: "World English Bible",
                section_path: ["Psalm 1", "Two Ways"],
                unit_key: "Ps.1",
                ref: "Ps.1.1",
                label: "Psalm 1:1",
                body: "Blessed is the one.",
                score: 1.5,
                snippet: "Blessed",
              }),
              {
                uuid: UUID_NOTE,
                source: "sefaria",
                kind: "text",
                external_id: "Pirkei_Avot",
                title: "Pirkei Avot",
                author_id: null,
                author_name: "",
                credit: "mixed",
                era: "to-300",
                traditions: ["jewish"],
                collection: "mishnah",
                collection_name: "Mishnah",
                section_path: [],
                unit_key: "u3",
                ref: "Avot 1:1",
                label: "Avot 1:1",
                editorial: false,
                body: "Moses received Torah.",
                fingerprint: null,
                score: 1,
                snippet: "Moses",
              },
            ]);
          }
          if (sql.includes("WITH m AS")) {
            return Effect.succeed([
              {
                source: "biblegateway",
                n: 2,
                editorial: false,
                credit: null,
                author_id: null,
                author_name: null,
                era: null,
                traditions: [],
                collection: "WEB",
                collection_name: "World English Bible",
              },
              {
                source: "sefaria",
                n: 3,
                editorial: false,
                credit: null,
                author_id: null,
                author_name: null,
                era: "to-300",
                traditions: ["jewish"],
                collection: "mishnah",
                collection_name: "",
              },
              {
                source: "ccel",
                n: 1,
                editorial: true,
                credit: "single",
                author_id: "aug",
                author_name: "Augustine",
                era: "300-600",
                traditions: ["early-church"],
                collection: "",
                collection_name: "",
              },
            ]);
          }
          if (
            sql.includes("FROM corpus_passages p") &&
            sql.includes("start_verse_key <=")
          ) {
            return Effect.succeed([
              {
                collection: "WEB",
                collection_name: "World English Bible",
                ref: "Gen.1.1",
                label: "Genesis 1:1",
                section_path: ["Genesis 1"],
                body: "In the beginning.",
                unit_key: "Gen.1",
                blocks_json: "{invalid-json",
                notes_json: "not-an-array",
              },
            ]);
          }
          if (sql.includes("SELECT * FROM corpus_documents")) {
            return Effect.succeed([
              {
                id: 9,
                source: "ccel",
                external_id: "a/b",
                title: "Book A",
                collection: "",
                collection_name: "",
                author_id: null,
                author_name: "",
                credit: "mixed",
                era: null,
                traditions: [],
                passage_count: 1,
              },
            ]);
          }
          if (sql.includes("SELECT unit_key, title, section_path")) {
            return Effect.succeed([]);
          }
          return Effect.succeed([]);
        });

        const multiLayer = CorpusService.layerPg.pipe(
          Layer.provide(multiFake.layer),
        );
        yield* Effect.gen(function* () {
          const svc = yield* CorpusService;
          const res = yield* svc.searchPassages({
            query: "blessed",
            mode: "phrase",
            notes: "only",
            scopes: [
              { source: "ccel", filters: { tradition: "early-church" } },
              { source: "bible", filters: { translation: "web" } },
              { source: "sefaria", filters: { collection: "mishnah" } },
              { source: "pseudepigrapha" },
            ],
          });
          assert.strictEqual(res.total, 4);
          assert.isTrue(
            res.hits[0]?.by.startsWith("editorial matter, in a book by"),
          );
          assert.strictEqual(res.hits[0]?.alsoIn.length, 0);
          assert.strictEqual(res.hits[1]?.by, "anonymous");
          assert.strictEqual(res.hits[1]?.snippet, SHARED_BODY);
          assert.isTrue(
            res.hits.some((h) => h.where === "Psalm 1:1 (WEB) \u203a Two Ways"),
          );
          assert.isTrue(
            res.hits.some(
              (h) => h.where === "Avot 1:1" && h.by === "mixed authorship",
            ),
          );
          assert.deepStrictEqual(
            Object.keys(res.facets.ccel ?? {}).toSorted(),
            ["author", "era"],
          );
          assert.deepStrictEqual(res.facets.ccel?.era, []);
          assert.deepStrictEqual(res.facets.ccel?.author, []);
          assert.deepStrictEqual(Object.keys(res.facets.bible ?? {}), [
            "translation",
          ]);
          assert.strictEqual(res.facets.bible?.translation?.[0]?.key, "WEB");
          assert.deepStrictEqual(
            Object.keys(res.facets.sefaria ?? {}).toSorted(),
            ["collection", "era"],
          );
          assert.deepStrictEqual(res.facets.sefaria?.collection, [
            { key: "mishnah", name: "mishnah", count: 3 },
          ]);
          assert.deepStrictEqual(Object.keys(res.facets.pseudepigrapha ?? {}), [
            "era",
          ]);

          const ch1 = yield* svc.readScripture({ ref: "Genesis 1" });
          assert.strictEqual(ch1.prevChapterRef, null);
          assert.strictEqual(ch1.nextChapterRef, "Gen.2");
          assert.deepStrictEqual(ch1.verses[0]?.blocks, [
            {
              kind: "paragraph",
              text: "In the beginning.",
              ref: "Gen.1.1",
              label: "Genesis 1:1",
            },
          ]);
          assert.deepStrictEqual(ch1.verses[0]?.footnotes, []);

          const missingUnit = yield* svc
            .readWorkUnit("ccel", "a/b", "missing-unit")
            .pipe(Effect.flip);
          assert.strictEqual(missingUnit._tag, "CorpusItemNotFoundError");
        }).pipe(Effect.provide(multiLayer));
      }),
  );

  it.effect(
    "asserts exact SQL operators, params, pagination, facets, editorial rules, and full shapes",
    () =>
      Effect.gen(function* () {
        const fake = makeFakeSqlLayer((sql) => {
          if (sql.includes("SELECT id FROM corpus_documents")) {
            return Effect.succeed([{ id: 1 }, { id: 2 }]);
          }
          if (sql.includes("AS total FROM corpus_passages")) {
            return Effect.succeed([{ total: 10 }]);
          }
          if (sql.includes("WITH ranked AS")) {
            return Effect.succeed([
              makePassageRow({
                uuid: UUID_1,
                author_id: "aug",
                author_name: "Augustiné",
                credit: "single",
                era: "300-600",
                traditions: ["early-church", "latin"],
                section_path: ["Book I", ""],
                fingerprint: SHARED_FP,
                score: 5,
                snippet: "snippet-1",
              }),
              makePassageRow({
                uuid: UUID_2,
                author_id: "aug",
                author_name: "Augustiné",
                credit: "single",
                era: "300-600",
                traditions: ["early-church", "latin"],
                section_path: ["Book II"],
                unit_key: "u2",
                fingerprint: SHARED_FP,
                score: 4,
                snippet: "snippet-2",
              }),
              makePassageRow({
                uuid: UUID_3,
                source: "biblegateway",
                external_id: "WEB/Ps.1",
                title: "Psalm 1",
                collection: "WEB",
                collection_name: "World English Bible",
                section_path: ["Psalm 1"],
                unit_key: "Ps.1",
                ref: "Ps.1.1",
                body: "Blessed.",
                score: 3,
                snippet: "Blessed",
              }),
              makePassageRow({
                uuid: UUID_NOTE,
                source: "sefaria",
                kind: "note",
                external_id: "Avot",
                title: "Pirkei Avot",
                era: "to-300",
                traditions: ["jewish"],
                collection: "mishnah",
                collection_name: "Mishnah",
                unit_key: "u3",
                body: "Note text.",
                score: 2,
                snippet: "Note",
              }),
            ]);
          }
          if (sql.includes("WITH m AS")) {
            return Effect.succeed([
              {
                source: "ccel",
                n: 2,
                editorial: false,
                credit: "single",
                author_id: "b",
                author_name: "Bede",
                era: "600-1100",
                traditions: [],
                collection: "",
                collection_name: "",
              },
              {
                source: "ccel",
                n: 5,
                editorial: false,
                credit: "single",
                author_id: "a",
                author_name: "Augustine",
                era: "300-600",
                traditions: [],
                collection: "",
                collection_name: "",
              },
              {
                source: "ccel",
                n: 2,
                editorial: false,
                credit: "single",
                author_id: "c",
                author_name: "",
                era: "300-600",
                traditions: [],
                collection: "",
                collection_name: "",
              },
              {
                source: "ccel",
                n: 9,
                editorial: false,
                credit: "mixed",
                author_id: "ignored-mixed",
                author_name: "Should Not Appear",
                era: "300-600",
                traditions: [],
                collection: "",
                collection_name: "",
              },
              {
                source: "biblegateway",
                n: 4,
                editorial: false,
                credit: null,
                author_id: null,
                author_name: "",
                era: null,
                traditions: [],
                collection: "",
                collection_name: "Empty Key Ignored",
              },
            ]);
          }
          if (sql.includes("GROUP BY d.author_id")) {
            return Effect.succeed([
              {
                author_id: "aug",
                author_name: "Augustiné",
                era: "300-600",
                traditions: ["early-church", "latin"],
                passages: 12,
              },
              {
                author_id: "cal",
                author_name: "Calvin",
                era: null,
                traditions: [],
                passages: 4,
              },
            ]);
          }
          if (sql.includes("FROM corpus_documents\n       WHERE")) {
            return Effect.succeed([
              {
                source: "ccel",
                external_id: "a/1",
                title: "Work 1",
                collection: "",
                collection_name: "",
                author_id: "aug",
                author_name: "Augustine",
                credit: "single",
                era: "300-600",
                traditions: ["early-church"],
                passage_count: 3,
              },
              {
                source: "ccel",
                external_id: "a/2",
                title: "Work 2",
                collection: "",
                collection_name: "",
                author_id: "aug",
                author_name: "Augustine",
                credit: "single",
                era: "300-600",
                traditions: ["early-church"],
                passage_count: 2,
              },
            ]);
          }
          if (sql.includes("SELECT uuid FROM corpus_passages")) {
            return Effect.succeed([{ uuid: UUID_2 }]);
          }
          if (sql.includes("WHERE p.uuid = $1::uuid")) {
            return Effect.succeed([
              makePassageRow({
                uuid: UUID_1,
                source: "biblegateway",
                external_id: "WEB/Ps.1",
                title: "Psalm 1",
                collection: "WEB",
                collection_name: "World English Bible",
                section_path: ["Psalm 1"],
                unit_key: "Ps.1",
                ref: "Ps.1.1",
                label: "Psalm 1:1",
                body: "Blessed.",
                seq: 3,
                document_id: 7,
              }),
            ]);
          }
          return Effect.succeed([]);
        });

        const layer = CorpusService.layerPg.pipe(Layer.provide(fake.layer));
        yield* Effect.gen(function* () {
          const svc = yield* CorpusService;

          const anyRes = yield* svc.searchPassages({
            query: "  grace   peace ",
            mode: "any",
            notes: "include",
            limit: 2,
            scopes: [{ source: "ccel", filters: { era: "300-600" } }],
          });
          assert.strictEqual(anyRes.total, 10);
          assert.strictEqual(anyRes.retrievalUsed, "bm25");
          assert.strictEqual(anyRes.hits.length, 2);
          // Same-work duplicate suppressed from alsoIn
          assert.deepStrictEqual(anyRes.hits[0]?.alsoIn, []);
          assert.strictEqual(
            anyRes.hits[0]?.where,
            "Confessions \u203a Book I",
          );
          assert.strictEqual(anyRes.hits[1]?.where, "Psalm 1 (WEB)");
          assert.deepStrictEqual(
            anyRes.facets.ccel?.era?.map((e) => e.key),
            ["300-600", "600-1100"],
          );
          assert.deepStrictEqual(
            anyRes.facets.ccel?.author?.map((a) => ({
              key: a.key,
              name: a.name,
              count: a.count,
            })),
            [
              { key: "a", name: "Augustine", count: 5 },
              { key: "b", name: "Bede", count: 2 },
              { key: "c", name: "c", count: 2 },
            ],
          );
          assert.deepStrictEqual(
            JSON.parse(
              Buffer.from(anyRes.nextCursor ?? "", "base64url").toString(
                "utf8",
              ),
            ),
            { offset: 2 },
          );

          const allRes = yield* svc.searchPassages({
            query: "grace peace",
            mode: "all",
            notes: "exclude",
            facets: false,
            scopes: [{ source: "bible", filters: { translation: "web" } }],
          });
          assert.deepStrictEqual(allRes.facets, {});
          assert.isTrue(
            fake.queries.some((q) => q.sql.includes("p.body &&& $1")),
          );
          assert.isTrue(
            fake.queries.some((q) => q.sql.includes("p.body ||| $1")),
          );
          assert.isFalse(
            fake.queries
              .filter((q) => q.params.includes("biblegateway"))
              .some((q) => q.sql.includes("p.editorial @@@")),
          );

          const defaultScope = yield* svc.searchPassages({
            query: "grace",
            scopes: [],
            limit: 50,
          });
          assert.strictEqual(defaultScope.nextCursor, null);

          const authors = yield* svc.findAuthors({
            source: "ccel",
            era: "300-600",
            tradition: "latin",
            name: "AUG",
            limit: 0,
          });
          assert.strictEqual(authors.length, 1);
          assert.strictEqual(authors[0]?.key, "aug");
          assert.strictEqual(authors[0]?.eraLabel, "Constantine to c. 600");
          const authorById = yield* svc.findAuthors({ name: "cal" });
          assert.strictEqual(authorById[0]?.eraLabel, null);
          assert.strictEqual(authorById[0]?.key, "cal");

          const works = yield* svc.listWorks({
            source: "ccel",
            author: "aug",
            era: "300-600",
            tradition: "early-church",
            collection: "",
            query: " work ",
            limit: 1,
          });
          assert.strictEqual(works.works.length, 1);
          assert.isString(works.nextCursor);
          const workQuery = fake.queries.find((q) =>
            q.sql.includes("FROM corpus_documents\n       WHERE"),
          );
          assert.deepStrictEqual(workQuery?.params, [
            "ccel",
            "aug",
            "300-600",
            "early-church",
            "",
            "work",
            2,
            0,
          ]);

          const passage = yield* svc.getPassage(UUID_1);
          assert.strictEqual(passage.text, "Blessed.");
          assert.deepStrictEqual(passage.notes, [UUID_2]);
          assert.strictEqual(passage.previousId, UUID_2);
          assert.strictEqual(passage.nextId, UUID_2);
          assert.isTrue(
            fake.queries.some((q) =>
              q.sql.includes("AND ref IS NOT DISTINCT FROM $3"),
            ),
          );

          assertQueryErrorCode(
            yield* svc
              .searchPassages({ query: "x", limit: 0 })
              .pipe(Effect.flip),
            "invalid_value",
          );
          assertQueryErrorCode(
            yield* svc
              .searchPassages({ query: "x", limit: 1.5 })
              .pipe(Effect.flip),
            "invalid_value",
          );
          assertQueryErrorCode(
            yield* svc
              .searchPassages({
                query: "x",
                scopes: [{ source: "ccel", filters: { author: "a\0b" } }],
              })
              .pipe(Effect.flip),
            "invalid_value",
          );
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect(
    "verifies editorial passages count toward totals but stay out of era/tradition counts in memory",
    () =>
      Effect.gen(function* () {
        const svc = yield* CorpusService;
        const overview = yield* svc.describeCorpus();
        const ccel = overview.sources.find((s) => s.key === "ccel");
        assert.strictEqual(ccel?.passages, 10);
        assert.strictEqual(
          ccel?.filters
            .find((f) => f.key === "era")
            ?.values.find((v) => v.key === "300-600")?.count,
          3,
        );
        const latin = ccel?.filters
          .find((f) => f.key === "tradition")
          ?.values.find((v) => v.key === "latin");
        assert.strictEqual(latin?.parent, "early-church");
        const catholic = ccel?.filters
          .find((f) => f.key === "tradition")
          ?.values.find((v) => v.key === "catholic");
        assert.strictEqual(catholic?.parent, undefined);
        assert.strictEqual(
          overview.sources.find((s) => s.key === "pseudepigrapha")?.passages,
          0,
        );

        // Exercise memory sorting tie-breakers, getPassage prev/next, outline hasNotes,
        // citingClassics skipping note passages, and crossRef vote sorting
        const authors = yield* svc.findAuthors({ limit: 500 });
        assert.deepStrictEqual(
          authors.map((a) => a.key),
          ["aug", "augustine", "amb", "bede"],
        );
        const ranked = yield* svc.searchPassages({
          query: "alpha beta",
          mode: "any",
        });
        assert.deepStrictEqual(
          ranked.hits.map((h) => h.id),
          [
            "aaaaaaaa-aaaa-5aaa-8aaa-aaaaaaaaaaaa",
            "bbbbbbbb-bbbb-5bbb-8bbb-bbbbbbbbbbbb",
            "cccccccc-cccc-5ccc-8ccc-cccccccccccc",
          ],
        );
        const mid = yield* svc.getPassage(
          "bbbbbbbb-bbbb-5bbb-8bbb-bbbbbbbbbbbb",
        );
        assert.strictEqual(
          mid.previousId,
          "cccccccc-cccc-5ccc-8ccc-cccccccccccc",
        );
        assert.strictEqual(mid.nextId, "aaaaaaaa-aaaa-5aaa-8aaa-aaaaaaaaaaaa");
        const firstTie = yield* svc.getPassage(
          "cccccccc-cccc-5ccc-8ccc-cccccccccccc",
        );
        assert.strictEqual(firstTie.previousId, null);
        assert.strictEqual(
          firstTie.nextId,
          "bbbbbbbb-bbbb-5bbb-8bbb-bbbbbbbbbbbb",
        );
        const lastTie = yield* svc.getPassage(
          "aaaaaaaa-aaaa-5aaa-8aaa-aaaaaaaaaaaa",
        );
        assert.strictEqual(
          lastTie.previousId,
          "bbbbbbbb-bbbb-5bbb-8bbb-bbbbbbbbbbbb",
        );
        assert.strictEqual(lastTie.nextId, null);
        const outline = yield* svc.getWorkOutline("ccel", "a/tie");
        assert.deepStrictEqual(
          outline.units.map((u) => u.hasNotes),
          [false, true, false, false],
        );
        const u1 = yield* svc.readWorkUnit("ccel", "a/tie", "u1");
        assert.strictEqual(u1.prevUnitKey, null);
        assert.strictEqual(u1.nextUnitKey, "u2");
        const u2 = yield* svc.readWorkUnit("ccel", "a/tie", "u2");
        assert.strictEqual(u2.prevUnitKey, "u1");
        assert.strictEqual(u2.nextUnitKey, "u3");
        const u3 = yield* svc.readWorkUnit("ccel", "a/tie", "u3");
        assert.strictEqual(u3.prevUnitKey, "u2");
        assert.strictEqual(u3.nextUnitKey, "u4");
        const u4 = yield* svc.readWorkUnit("ccel", "a/tie", "u4");
        assert.strictEqual(u4.prevUnitKey, "u3");
        assert.strictEqual(u4.nextUnitKey, null);
        const scr = yield* svc.readScripture({ ref: "Ps.23.1" });
        assert.deepStrictEqual(
          scr.crossReferences.map((x) => x.votes),
          [200, 50],
        );
        assert.strictEqual(
          scr.citingClassics[1]?.passageUuid,
          "bbbbbbbb-bbbb-5bbb-8bbb-bbbbbbbbbbbb",
        );

        const zeroCursor = yield* svc.searchPassages({
          query: "alpha",
          cursor: Buffer.from(JSON.stringify({ offset: 0 })).toString(
            "base64url",
          ),
        });
        assert.strictEqual(zeroCursor.total, 2);

        const tradUndefinedExcluded = yield* svc.searchPassages({
          query: "two",
          scopes: [{ source: "ccel", filters: { tradition: "latin" } }],
        });
        assert.strictEqual(tradUndefinedExcluded.total, 0);

        const authorIdOnly = yield* svc.findAuthors({ name: "bede" });
        assert.deepStrictEqual(
          authorIdOnly.map((a) => a.key),
          ["bede"],
        );
        const emptyName = yield* svc.findAuthors({ name: "   " });
        assert.strictEqual(emptyName.length, 4);
        assert.deepStrictEqual(
          yield* svc.findAuthors({ name: "unmatched-author" }),
          [],
        );

        const sortedWorks = yield* svc.listWorks({ source: "ccel" });
        assert.deepStrictEqual(
          sortedWorks.works.map((w) => w.title),
          [
            "Ambrose Work",
            "Bede Work",
            "Confessions",
            "Editorial",
            "NPNF1-01 Confessions",
            "Tie Work",
          ],
        );
        assert.strictEqual(
          (yield* svc.listWorks({ collection: "NOPE" })).works.length,
          0,
        );
        const noteOnlyRef = yield* svc
          .readScripture({ ref: "Ps.23.2" })
          .pipe(Effect.flip);
        assert.strictEqual(noteOnlyRef._tag, "CorpusItemNotFoundError");
        const noteOnlyClassic = yield* svc.readScripture({ ref: "Ps.23.1" });
        assert.strictEqual(
          noteOnlyClassic.citingClassics[2]?.passageUuid,
          "cccccccc-cccc-5ccc-8ccc-cccccccccccc",
        );
        assert.strictEqual(
          noteOnlyClassic.citingClassics[3]?.passageUuid,
          null,
        );

        const pgDetailFake = makeFakeSqlLayer((sql) => {
          if (sql.includes("SELECT id FROM corpus_documents")) {
            return Effect.succeed([{ id: 3 }]);
          }
          if (sql.includes("WHERE p.uuid = $1::uuid")) {
            return Effect.succeed([
              makePassageRow({
                uuid: UUID_NOTE,
                source: "ccel",
                kind: "note",
                external_id: "aug/confess",
                title: "Confessions",
                unit_key: "book1",
                ref: null,
                body: "A note.",
                seq: 1,
                document_id: 3,
              }),
            ]);
          }
          if (
            sql.includes("FROM corpus_passages p") &&
            sql.includes("start_verse_key <=")
          ) {
            return Effect.succeed([
              {
                collection: "WEB",
                collection_name: "World English Bible",
                ref: "Ps.23.1",
                label: "Psalm 23:1",
                section_path: ["Psalm 23", "Shepherd"],
                body: "Lord is my shepherd.",
                unit_key: "Ps.23",
                blocks_json: [{ kind: "paragraph", text: "ok" }],
                notes_json: ["fn1"],
              },
            ]);
          }
          if (sql.includes("FROM corpus_scriprefs s")) {
            return Effect.succeed([
              {
                external_id: "a/b",
                title: "T",
                author_name: "A",
                unit_key: "u",
                passage_uuid: null,
                osis_ref: "Ps.23.1",
                raw_citation: "Ps 23:1",
              },
            ]);
          }
          if (sql.includes("SELECT uuid FROM corpus_passages")) {
            return Effect.succeed([{ uuid: UUID_1 }]);
          }
          return Effect.succeed([]);
        });

        yield* Effect.gen(function* () {
          const pgSvc = yield* CorpusService;
          const noteDet = yield* pgSvc.getPassage(UUID_NOTE);
          assert.deepStrictEqual(noteDet, {
            id: UUID_NOTE,
            source: "ccel",
            kind: "note",
            workId: "aug/confess",
            title: "Confessions",
            where: "Confessions",
            by: "",
            era: null,
            eraLabel: null,
            traditions: [],
            traditionLabels: [],
            unitKey: "book1",
            ref: null,
            editorial: false,
            text: "A note.",
            notes: [UUID_1],
            previousId: UUID_1,
            nextId: UUID_1,
          });
          assert.isTrue(
            pgDetailFake.queries.some(
              (q) =>
                q.sql.includes("AND unit_key IS NOT DISTINCT FROM $3") &&
                q.params[1] === "text" &&
                q.params[2] === "book1",
            ),
          );

          const scrPg = yield* pgSvc.readScripture({ ref: "Psalm 23" });
          assert.deepStrictEqual(scrPg.verses[0]?.blocks, [
            {
              kind: "paragraph",
              text: "Lord is my shepherd.",
              ref: "Ps.23.1",
              label: "Psalm 23:1",
            },
          ]);
          assert.deepStrictEqual(scrPg.verses[0]?.footnotes, ["fn1"]);
          assert.strictEqual(scrPg.citingClassics[0]?.passageUuid, null);
          const scrQuery = pgDetailFake.queries.find((q) =>
            q.sql.includes("AND ($3::text[] IS NULL"),
          );
          assert.strictEqual(scrQuery?.params[2], null);

          yield* pgSvc.searchPassages({
            query: "shepherd",
            notes: "exclude",
            limit: 4,
            scopes: [
              {
                source: "ccel",
                filters: { author: "aug", era: "300-600", tradition: "latin" },
              },
              { source: "bible", filters: { translation: "web" } },
              { source: "sefaria", filters: { collection: "mishnah" } },
            ],
          });
          assert.isTrue(
            pgDetailFake.queries.some(
              (q) => q.sql.includes("p.kind === $2") && q.params[1] === "text",
            ),
          );
          assert.isTrue(
            pgDetailFake.queries.some(
              (q) =>
                q.sql.includes("credit = 'single' AND author_id = $2") &&
                q.sql.includes("era = $3") &&
                q.sql.includes("$4 = ANY(traditions)") &&
                q.params[1] === "aug" &&
                q.params[2] === "300-600" &&
                q.params[3] === "latin",
            ),
          );
          assert.isTrue(
            pgDetailFake.queries.some(
              (q) => q.sql.includes("collection = $2") && q.params[1] === "WEB",
            ),
          );
          assert.isTrue(
            pgDetailFake.queries.some(
              (q) =>
                q.sql.includes("collection = $2") && q.params[1] === "mishnah",
            ),
          );
          const rankedQ = pgDetailFake.queries.find((q) =>
            q.sql.includes("WITH ranked AS"),
          );
          assert.strictEqual(rankedQ?.params.at(-2), 12);
          assert.strictEqual(rankedQ?.params.at(-1), 0);

          yield* pgSvc.searchPassages({
            query: "shepherd",
            notes: "only",
            mode: "phrase",
          });
          assert.isTrue(
            pgDetailFake.queries.some(
              (q) =>
                q.sql.includes("p.body ### $1") &&
                q.sql.includes("p.kind === $2") &&
                q.params[1] === "note",
            ),
          );
          assert.strictEqual(
            pgDetailFake.queries.filter((q) => q.sql.includes("p.kind ==="))
              .length,
            6,
          );
          yield* pgSvc.findAuthors({
            source: "ccel",
            era: "300-600",
            tradition: "latin",
          });
          assert.isTrue(
            pgDetailFake.queries.some(
              (q) =>
                q.sql.includes("GROUP BY d.author_id") &&
                q.params[0] === "ccel" &&
                q.params[1] === "300-600" &&
                q.params[2] === "latin",
            ),
          );
          assert.strictEqual(
            (yield* pgSvc.listWorks({ limit: 5 })).nextCursor,
            null,
          );
        }).pipe(
          Effect.provide(
            CorpusService.layerPg.pipe(Layer.provide(pgDetailFake.layer)),
          ),
        );

        assert.strictEqual((yield* svc.findAuthors({ limit: 0 })).length, 1);
        assert.strictEqual(
          (yield* svc.listWorks({ limit: 0 })).works.length,
          1,
        );
        assert.strictEqual(
          (yield* svc.listWorks({ limit: 200 })).works.length,
          7,
        );
        assert.deepStrictEqual(yield* svc.readWorkUnit("ccel", "a/tie", "u2"), {
          work: {
            source: "ccel",
            workId: "a/tie",
            title: "Tie Work",
            collection: "",
            collectionName: "",
            authorId: "aug",
            authorName: "Augustine",
            credit: "single",
            era: null,
            eraLabel: null,
            traditions: [],
            passageCount: 4,
          },
          unitKey: "u2",
          title: "U2",
          sectionPath: ["U2"],
          editorial: false,
          blocks: [],
          notes: ["n1"],
          scripRefs: [
            {
              unitKey: "u2",
              osisRef: "Ps.23.1",
              rawCitation: "Ps 23:1",
              startVerseKey: 19_023_001,
              endVerseKey: 19_023_001,
            },
          ],
          prevUnitKey: "u1",
          nextUnitKey: "u3",
        });

        const nonObjErr = yield* CorpusService.pipe(
          Effect.flatMap((s) => s.describeCorpus()),
          Effect.provide(
            CorpusService.layerPg.pipe(
              Layer.provide(
                makeFakeSqlLayer(() => Effect.fail("raw-string" as never))
                  .layer,
              ),
            ),
          ),
          Effect.flip,
        );
        assert.strictEqual(nonObjErr._tag, "CorpusDbError");

        const describeWithSqlCause = (cause: unknown, message: string) =>
          CorpusService.pipe(
            Effect.flatMap((s) => s.describeCorpus()),
            Effect.provide(
              CorpusService.layerPg.pipe(
                Layer.provide(
                  makeFakeSqlLayer(() =>
                    Effect.fail(
                      new SqlError.SqlError({
                        reason: new SqlError.UnknownError({ cause, message }),
                      }),
                    ),
                  ).layer,
                ),
              ),
            ),
          );

        const msgOnly42 = yield* describeWithSqlCause(
          new Error('relation "foo" does not exist'),
          'relation "foo" does not exist',
        );
        assert.strictEqual(msgOnly42.indexed, false);

        const tooDeepErr = yield* describeWithSqlCause(
          { cause: { cause: { cause: { cause: { code: "42P01" } } } } },
          "deep",
        ).pipe(Effect.flip);
        assert.strictEqual(tooDeepErr._tag, "CorpusDbError");

        // Final precision assertions for safeParseJsonArray, translations:[],
        // getWorkOutline hasNotes, listWorks defaults, memory getPassage ref-vs-unitKey,
        // findAuthors source/id-only/mixed exclusion, and listWorks pagination cursor
        const precisionFake = makeFakeSqlLayer((sql) => {
          if (sql.includes("FROM corpus_passages p")) {
            return Effect.succeed([
              {
                collection: "WEB",
                collection_name: "World English Bible",
                ref: "Ps.23.1",
                label: "Psalm 23:1",
                section_path: ["Psalm 23"],
                body: "Shepherd.",
                unit_key: "Ps.23",
                blocks_json: 123,
                notes_json: '{"a":1}',
              },
            ]);
          }
          if (sql.includes("SELECT * FROM corpus_documents")) {
            return Effect.succeed([
              {
                id: 5,
                source: "ccel",
                external_id: "aug/c",
                title: "C",
                collection: "",
                collection_name: "",
                author_id: "aug",
                author_name: "Aug",
                credit: "single",
                era: "300-600",
                traditions: ["latin"],
                passage_count: 1,
              },
            ]);
          }
          if (sql.includes("SELECT unit_key, parent_key")) {
            return Effect.succeed([
              {
                unit_key: "u1",
                parent_key: null,
                ord: 0,
                depth: 0,
                kind: "section",
                title: "No Notes",
                editorial: false,
                notes_json: "[]",
              },
              {
                unit_key: "u2",
                parent_key: "u1",
                ord: 1,
                depth: 1,
                kind: "section",
                title: "Has Notes",
                editorial: true,
                notes_json: '["n1"]',
              },
            ]);
          }
          return Effect.succeed([]);
        });
        yield* Effect.gen(function* () {
          const ps = yield* CorpusService;
          const scr = yield* ps.readScripture({
            ref: "Psalm 23",
            translations: [],
          });
          assert.deepStrictEqual(scr.verses[0]?.blocks, [
            {
              kind: "paragraph",
              text: "Shepherd.",
              ref: "Ps.23.1",
              label: "Psalm 23:1",
            },
          ]);
          assert.deepStrictEqual(scr.verses[0]?.footnotes, []);
          assert.strictEqual(
            precisionFake.queries.find((q) =>
              q.sql.includes("AND ($3::text[] IS NULL"),
            )?.params[2],
            null,
          );
          yield* ps.readScripture({
            ref: "John 3:16",
            translations: ["  web  "],
          });
          assert.deepStrictEqual(
            precisionFake.queries
              .filter((q) => q.sql.includes("AND ($3::text[] IS NULL"))
              .at(-1)?.params[2],
            ["WEB"],
          );
          const ol = yield* ps.getWorkOutline("ccel", "aug/c");
          assert.deepStrictEqual(
            ol.units.map((u) => ({
              unitKey: u.unitKey,
              hasNotes: u.hasNotes,
              editorial: u.editorial,
              parentKey: u.parentKey,
            })),
            [
              {
                unitKey: "u1",
                hasNotes: false,
                editorial: false,
                parentKey: null,
              },
              {
                unitKey: "u2",
                hasNotes: true,
                editorial: true,
                parentKey: "u1",
              },
            ],
          );
          yield* ps.listWorks();
          assert.deepStrictEqual(
            precisionFake.queries.find((q) =>
              q.sql.includes("FROM corpus_documents\n       WHERE"),
            )?.params,
            [null, null, null, null, null, null, 26, 0],
          );
        }).pipe(
          Effect.provide(
            CorpusService.layerPg.pipe(Layer.provide(precisionFake.layer)),
          ),
        );

        const memExtraLayer = CorpusService.layerMemory({
          documents: [
            {
              source: "ccel",
              workId: "m/1",
              title: "Mixed Doc",
              authorId: "mix_id",
              authorName: "Mixed Author",
              credit: "mixed",
              units: [],
              passages: [
                {
                  id: "12121212-1212-5121-8121-121212121212",
                  kind: "text",
                  unitKey: null,
                  ref: null,
                  sectionPath: [],
                  body: "mixed keyword",
                },
              ],
            },
            {
              source: "ccel",
              workId: "z/1",
              title: "Alpha Title",
              authorId: "z_id",
              authorName: "Other Name",
              credit: "single",
              units: [],
              passages: [
                {
                  id: "23232323-2323-5232-8232-232323232323",
                  kind: "text",
                  unitKey: null,
                  ref: null,
                  sectionPath: [],
                  body: "single keyword",
                },
              ],
            },
            {
              source: "ccel",
              workId: "e/accent",
              title: "Accent Work",
              authorId: "épic",
              authorName: "Alpha",
              credit: "single",
              units: [],
              passages: [
                {
                  id: "12345678-1234-5234-8234-123456789013",
                  kind: "text",
                  unitKey: null,
                  ref: null,
                  sectionPath: [],
                  body: "four",
                },
              ],
            },
            {
              source: "bible",
              workId: "Ps",
              title: "Psalm 23",
              collection: "WEB",
              collectionName: "WEB",
              units: [],
              passages: [
                {
                  id: "34343434-3434-5343-8343-343434343434",
                  kind: "text",
                  unitKey: "Ps.23",
                  ref: "Ps.23.1",
                  sectionPath: ["Psalm 23"],
                  body: "v1",
                },
                {
                  id: "45454545-4545-5454-8454-454545454545",
                  kind: "note",
                  unitKey: "Ps.23",
                  ref: "Ps.23.1",
                  sectionPath: ["Psalm 23"],
                  body: "n1",
                },
                {
                  id: "56565656-5656-5565-8565-565656565656",
                  kind: "text",
                  unitKey: "Ps.23",
                  ref: "Ps.23.2",
                  sectionPath: ["Psalm 23"],
                  body: "v2",
                },
              ],
            },
          ],
        });
        yield* Effect.gen(function* () {
          const ms = yield* CorpusService;
          assert.deepStrictEqual(
            yield* ms.findAuthors({ source: "bible" }),
            [],
          );
          assert.deepStrictEqual(
            (yield* ms.findAuthors({ name: "z_id" })).map((a) => a.key),
            ["z_id"],
          );
          assert.deepStrictEqual(
            (yield* ms.findAuthors({ name: "epic" })).map((a) => a.key),
            ["épic"],
          );
          assert.deepStrictEqual(
            (yield* ms.findAuthors({ name: "   " })).map((a) => a.key),
            ["épic", "z_id"],
          );
          assert.strictEqual(
            (yield* ms.searchPassages({
              query: "keyword",
              scopes: [{ source: "ccel", filters: { author: "mix_id" } }],
            })).total,
            0,
          );
          assert.deepStrictEqual(
            (yield* ms.getPassage("34343434-3434-5343-8343-343434343434"))
              .notes,
            ["45454545-4545-5454-8454-454545454545"],
          );
          assert.deepStrictEqual(
            (yield* ms.getPassage("56565656-5656-5565-8565-565656565656"))
              .notes,
            [],
          );
          const w1 = yield* ms.listWorks({
            limit: 1,
            cursor: Buffer.from(JSON.stringify({ offset: 1 })).toString(
              "base64url",
            ),
          });
          assert.deepStrictEqual(
            JSON.parse(
              Buffer.from(w1.nextCursor ?? "", "base64url").toString("utf8"),
            ),
            { offset: 2 },
          );
          assert.strictEqual(
            (yield* ms.listWorks({ limit: 4 })).nextCursor,
            null,
          );
          const noUnitScr = yield* ms.readScripture({ ref: "Ps.23.1" });
          assert.deepStrictEqual(noUnitScr.verses[0]?.footnotes, []);
        }).pipe(Effect.provide(memExtraLayer));
      }).pipe(
        Effect.provide(
          CorpusService.layerMemory({
            documents: [
              ...SEED.documents,
              {
                source: "ccel",
                workId: "ed/only",
                title: "Editorial",
                era: "300-600",
                traditions: ["early-church", "latin"],
                units: [],
                passages: [
                  {
                    id: "88888888-8888-5888-8888-888888888888",
                    kind: "text",
                    unitKey: null,
                    ref: null,
                    sectionPath: [],
                    body: "Editorial intro.",
                    editorial: true,
                  },
                ],
              },
              {
                source: "ccel",
                workId: "a/tie",
                title: "Tie Work",
                authorId: "aug",
                authorName: "Augustine",
                credit: "single",
                units: [
                  {
                    unitKey: "u1",
                    kind: "section",
                    title: "U1",
                    sectionPath: ["U1"],
                    blocks: [],
                    notes: [],
                  },
                  {
                    unitKey: "u2",
                    kind: "section",
                    title: "U2",
                    sectionPath: ["U2"],
                    blocks: [],
                    notes: ["n1"],
                    scripRefs: [
                      {
                        unitKey: "u2",
                        osisRef: "Ps.23.1",
                        rawCitation: "Ps 23:1",
                        startVerseKey: 19_023_001,
                        endVerseKey: 19_023_001,
                      },
                    ],
                  },
                  {
                    unitKey: "u3",
                    kind: "section",
                    title: "U3",
                    sectionPath: ["U3"],
                    blocks: [],
                    scripRefs: [
                      {
                        unitKey: "u3",
                        osisRef: "Ps.23.1",
                        rawCitation: "Ps 23:1",
                        startVerseKey: 19_023_001,
                        endVerseKey: 19_023_001,
                      },
                    ],
                  },
                  {
                    unitKey: "u4",
                    kind: "section",
                    title: "U4",
                    sectionPath: ["U4"],
                    blocks: [],
                    scripRefs: [
                      {
                        unitKey: "u4",
                        osisRef: "Ps.23.1",
                        rawCitation: "Ps 23:1",
                        startVerseKey: 19_023_001,
                        endVerseKey: 19_023_001,
                      },
                    ],
                  },
                ],
                passages: [
                  {
                    id: "cccccccc-cccc-5ccc-8ccc-cccccccccccc",
                    kind: "text",
                    unitKey: "u3",
                    ref: null,
                    sectionPath: ["U3"],
                    body: "beta only",
                  },
                  {
                    id: "bbbbbbbb-bbbb-5bbb-8bbb-bbbbbbbbbbbb",
                    kind: "text",
                    unitKey: "u2",
                    ref: null,
                    sectionPath: ["U2"],
                    body: "alpha only",
                  },
                  {
                    id: "aaaaaaaa-aaaa-5aaa-8aaa-aaaaaaaaaaaa",
                    kind: "text",
                    unitKey: "u1",
                    ref: null,
                    sectionPath: ["U1"],
                    body: "alpha beta",
                  },
                  {
                    id: "dddddddd-dddd-5ddd-8ddd-dddddddddddd",
                    kind: "note",
                    unitKey: "u2",
                    ref: null,
                    sectionPath: ["U2"],
                    body: "note only for u2",
                  },
                ],
              },
              {
                source: "ccel",
                workId: "b/amb",
                title: "Ambrose Work",
                authorId: "amb",
                authorName: "Ambrose",
                credit: "single",
                units: [],
                passages: [
                  {
                    id: "eeeeeeee-eeee-5eee-8eee-eeeeeeeeeeee",
                    kind: "text",
                    unitKey: null,
                    ref: null,
                    sectionPath: [],
                    body: "one",
                  },
                ],
              },
              {
                source: "ccel",
                workId: "c/bede",
                title: "Bede Work",
                authorId: "bede",
                authorName: "Bede",
                credit: "single",
                units: [],
                passages: [
                  {
                    id: "ffffffff-ffff-5fff-8fff-ffffffffffff",
                    kind: "text",
                    unitKey: null,
                    ref: null,
                    sectionPath: [],
                    body: "two",
                  },
                ],
              },
            ],
            crossReferences: [
              {
                fromRef: "Ps.23.1",
                toRef: "Heb.1.1",
                fromStartKey: 19_023_001,
                fromEndKey: 19_023_001,
                votes: 50,
              },
              {
                fromRef: "Ps.23.1",
                toRef: "John.10.11",
                fromStartKey: 19_023_001,
                fromEndKey: 19_023_001,
                votes: 200,
              },
            ],
          }),
        ),
      ),
  );

  it.effect(
    "supports bm25, hybrid fallback modes, full RRF fusion, and vector search with span annotations",
    () =>
      Effect.gen(function* () {
        const makeHybridFake = (opts: {
          readonly hasEmbeddings: boolean;
          readonly bm25Total?: number;
          readonly bm25Rows?: ReadonlyArray<Record<string, unknown>>;
          readonly vectorRows?: ReadonlyArray<Record<string, unknown>>;
          readonly vectorFailSql?: boolean;
          readonly matchDocs?: boolean;
          readonly hasHnsw?: boolean;
        }) =>
          makeFakeSqlLayer((sql) => {
            if (sql.includes("FROM pg_extension")) {
              return Effect.succeed([{ nspname: "public" }]);
            }
            if (
              sql.includes(
                "SELECT 1 FROM corpus_embeddings WHERE profile = $1 LIMIT 1",
              )
            ) {
              return Effect.succeed(opts.hasEmbeddings ? [{ ok: 1 }] : []);
            }
            if (sql.includes("FROM pg_indexes")) {
              return Effect.succeed(opts.hasHnsw ? [{ ok: 1 }] : []);
            }
            if (sql.includes("SELECT COALESCE(SUM(passage_count)")) {
              return Effect.succeed([{ total: 10 }]);
            }
            if (sql.includes("SELECT id FROM corpus_documents")) {
              return Effect.succeed(
                opts.matchDocs === false ? [] : [{ id: 42 }],
              );
            }
            if (sql.includes("AS total FROM corpus_passages")) {
              return Effect.succeed([{ total: opts.bm25Total ?? 10 }]);
            }
            if (sql.includes("WITH ranked AS")) {
              return Effect.succeed([...(opts.bm25Rows ?? [])]);
            }
            if (sql.includes("WITH m AS")) {
              return Effect.succeed([
                {
                  source: "ccel",
                  n: 4,
                  editorial: false,
                  credit: "single",
                  author_id: "aug",
                  author_name: "Augustine",
                  era: "300-600",
                  traditions: ["early-church"],
                  collection: "",
                  collection_name: "",
                },
              ]);
            }
            if (sql.includes("corpus_embeddings e")) {
              if (opts.vectorFailSql) {
                return Effect.fail(
                  new SqlError.SqlError({
                    reason: new SqlError.ConnectionError({
                      cause: new Error("vector db down"),
                      message: "vector db down",
                    }),
                  }),
                );
              }
              return Effect.succeed([...(opts.vectorRows ?? [])]);
            }
            return Effect.succeed([]);
          });

        const bm25Row1 = makePassageRow({
          uuid: UUID_1,
          author_id: "aug",
          author_name: "Augustine",
          credit: "single",
          era: "300-600",
          section_path: ["Book I"],
          body: "bm25 body 1",
          snippet: "bm25-snippet-1",
          score: 5,
        });
        const bm25Row2 = makePassageRow({
          uuid: UUID_2,
          author_id: "aug",
          author_name: "Augustine",
          credit: "single",
          era: "300-600",
          section_path: ["Book II"],
          body: "bm25 body 2",
          snippet: "bm25-snippet-2",
          score: 4,
        });
        const vecRowOverlap = makePassageRow({
          uuid: UUID_1,
          author_id: "aug",
          author_name: "Augustine",
          credit: "single",
          era: "300-600",
          section_path: ["Book I"],
          body: "vector body 1",
          snippet: "",
          score: 0.85,
        });
        const vecRowUnique = makePassageRow({
          uuid: UUID_3,
          source: "biblegateway",
          external_id: "WEB/Ps.23",
          title: "Psalm 23",
          collection: "WEB",
          collection_name: "World English Bible",
          section_path: ["Psalm 23"],
          ref: "Ps.23.1",
          label: "Psalm 23:1",
          body: "The Lord is my shepherd.",
          snippet: "",
          score: 0.92,
        });

        type HybridTestReq = {
          readonly limit?: number;
          readonly cursor?: string;
          readonly scopes?: ReadonlyArray<{
            readonly source: "ccel" | "bible";
            readonly filters?: Readonly<Record<string, string>>;
          }>;
        };

        const runSearch = (
          fake: ReturnType<typeof makeFakeSqlLayer>,
          embedderLayer: Layer.Layer<CorpusEmbedder> | null,
          mode: RetrievalMode,
          req: HybridTestReq = {},
        ) => {
          const deps = embedderLayer
            ? Layer.mergeAll(fake.layer, embedderLayer)
            : fake.layer;
          const layer = CorpusService.layerPg.pipe(Layer.provide(deps));
          return CorpusService.pipe(
            Effect.flatMap((svc) =>
              svc.searchPassages({
                query: "restless",
                retrieval: mode,
                ...req,
              }),
            ),
            Effect.provide(layer),
          );
        };

        const runWith = (
          fake: ReturnType<typeof makeFakeSqlLayer>,
          embedderLayer: Layer.Layer<CorpusEmbedder> | null,
          mode: RetrievalMode,
          req: HybridTestReq = {},
        ) => {
          const collector = makeSpanCollector();
          return runSearch(fake, embedderLayer, mode, req).pipe(
            Effect.provideService(Tracer.Tracer, collector.tracer),
            Effect.map((res) => ({
              res,
              attrs: collector.searchAttrs().at(-1),
            })),
          );
        };

        const runErrWith = (
          fake: ReturnType<typeof makeFakeSqlLayer>,
          embedderLayer: Layer.Layer<CorpusEmbedder> | null,
          mode: RetrievalMode,
          scopes?: HybridTestReq["scopes"],
        ) =>
          runSearch(fake, embedderLayer, mode, scopes ? { scopes } : {}).pipe(
            Effect.flip,
          );

        // 1. Explicit bm25 never touches corpus_embeddings even when embedder is present
        let embedCalls = 0;
        const okEmbedder = makeEmbedderLayer(() => {
          embedCalls += 1;
          return Effect.succeed([TEST_VECTOR]);
        });
        const bm25Fake = makeHybridFake({
          hasEmbeddings: true,
          bm25Total: 1,
          bm25Rows: [bm25Row1],
        });
        const explicitBm25 = yield* runWith(bm25Fake, okEmbedder, "bm25");
        assert.strictEqual(explicitBm25.res.retrievalUsed, "bm25");
        assert.strictEqual(
          explicitBm25.attrs?.["tuke.corpus.retrieval_used"],
          "bm25",
        );
        assert.strictEqual(
          explicitBm25.attrs?.["tuke.corpus.embedding_fallback_reason"],
          undefined,
        );
        assert.strictEqual(embedCalls, 0);
        assert.isFalse(
          bm25Fake.queries.some((q) => q.sql.includes("corpus_embeddings")),
        );

        // 2. Hybrid unconfigured skips corpus_embeddings entirely and annotates fallback reason
        const uncfgFake = makeHybridFake({
          hasEmbeddings: true,
          bm25Total: 1,
          bm25Rows: [bm25Row1],
        });
        const uncfg = yield* runWith(uncfgFake, null, "hybrid");
        assert.strictEqual(uncfg.res.retrievalUsed, "bm25");
        assert.strictEqual(uncfg.attrs?.["tuke.corpus.retrieval_used"], "bm25");
        assert.strictEqual(
          uncfg.attrs?.["tuke.corpus.embedding_fallback_reason"],
          "unconfigured",
        );
        assert.isFalse(
          uncfgFake.queries.some((q) => q.sql.includes("corpus_embeddings")),
        );

        // 3. Hybrid with 0 embeddings falls back cleanly with reason "no_embeddings"
        const noEmbFake = makeHybridFake({
          hasEmbeddings: false,
          bm25Total: 1,
          bm25Rows: [bm25Row1],
        });
        const noEmb = yield* runWith(noEmbFake, okEmbedder, "hybrid");
        assert.strictEqual(noEmb.res.retrievalUsed, "bm25");
        assert.strictEqual(noEmb.res.facets.ccel?.era?.[0]?.key, "300-600");
        assert.strictEqual(noEmb.attrs?.["tuke.corpus.retrieval_used"], "bm25");
        assert.strictEqual(
          noEmb.attrs?.["tuke.corpus.embedding_fallback_reason"],
          "no_embeddings",
        );
        assert.strictEqual(embedCalls, 0);

        // 4. Hybrid with empty scopes (with embeddings available) returns empty bm25 without querying vector
        const emptyScopeFake = makeHybridFake({
          hasEmbeddings: true,
          matchDocs: false,
        });
        const emptyHybrid = yield* runWith(
          emptyScopeFake,
          okEmbedder,
          "hybrid",
          {
            scopes: [{ source: "ccel", filters: { author: "nobody" } }],
          },
        );
        assert.deepStrictEqual(emptyHybrid.res, {
          total: 0,
          nextCursor: null,
          retrievalUsed: "bm25",
          hits: [],
          facets: {},
        });
        assert.strictEqual(
          emptyHybrid.attrs?.["tuke.corpus.retrieval_used"],
          "bm25",
        );
        assert.strictEqual(embedCalls, 0);

        // 5. Hybrid embedder error falls back to sliced BM25 page and preserves cursor/facets
        const failEmbedder = CorpusEmbedder.layerFailing(
          "together timeout",
          TEST_PROFILE,
        );
        const errFallbackFake = makeHybridFake({
          hasEmbeddings: true,
          bm25Total: 3,
          bm25Rows: [bm25Row1, bm25Row2, vecRowUnique],
        });
        const errFallback = yield* runWith(
          errFallbackFake,
          failEmbedder,
          "hybrid",
          { limit: 1, cursor: encodeOffset(1) },
        );
        assert.strictEqual(errFallback.res.retrievalUsed, "bm25");
        assert.strictEqual(errFallback.res.total, 3);
        assert.deepStrictEqual(
          errFallback.res.hits.map((h) => h.id),
          [UUID_2],
        );
        assert.strictEqual(errFallback.res.nextCursor, encodeOffset(2));
        assert.strictEqual(
          errFallback.res.facets.ccel?.era?.[0]?.key,
          "300-600",
        );
        assert.strictEqual(
          errFallback.attrs?.["tuke.corpus.retrieval_used"],
          "bm25",
        );
        assert.strictEqual(
          errFallback.attrs?.["tuke.corpus.embedding_fallback_reason"],
          "embedder_error",
        );
        const fallbackRankedQ = errFallbackFake.queries.find((q) =>
          q.sql.includes("WITH ranked AS"),
        );
        assert.strictEqual(fallbackRankedQ?.params.at(-2), 100);
        assert.strictEqual(fallbackRankedQ?.params.at(-1), 0);

        // 5b. Hybrid propagates CorpusDbError from vectorSearch
        const vecDbErr = yield* runErrWith(
          makeHybridFake({
            hasEmbeddings: true,
            bm25Total: 1,
            bm25Rows: [bm25Row1],
            vectorFailSql: true,
          }),
          okEmbedder,
          "hybrid",
        );
        assert.strictEqual(vecDbErr._tag, "CorpusDbError");

        // 6. Hybrid full RRF fusion boosts overlapping passage, preserves BM25 snippet & facets, paginates
        const rrfFake = makeHybridFake({
          hasEmbeddings: true,
          bm25Total: 1,
          bm25Rows: [bm25Row1, bm25Row2],
          vectorRows: [vecRowUnique, vecRowOverlap],
        });
        const rrfPage1 = yield* runWith(rrfFake, okEmbedder, "hybrid", {
          limit: 2,
          scopes: [
            { source: "ccel", filters: { era: "300-600" } },
            { source: "bible" },
          ],
        });
        assert.strictEqual(rrfPage1.res.retrievalUsed, "hybrid");
        assert.strictEqual(rrfPage1.res.total, 3);
        assert.deepStrictEqual(
          rrfPage1.res.hits.map((h) => h.id),
          [UUID_1, UUID_3],
        );
        assert.strictEqual(rrfPage1.res.hits[0]?.snippet, "bm25-snippet-1");
        assert.strictEqual(rrfPage1.res.nextCursor, encodeOffset(2));
        assert.strictEqual(rrfPage1.res.facets.ccel?.era?.[0]?.key, "300-600");
        assert.strictEqual(
          rrfPage1.attrs?.["tuke.corpus.retrieval_used"],
          "hybrid",
        );
        assert.strictEqual(
          rrfPage1.attrs?.["tuke.corpus.embedding_fallback_reason"],
          undefined,
        );
        const vecQuery = rrfFake.queries.find((q) =>
          q.sql.includes("WITH c AS MATERIALIZED"),
        );
        assert.isTrue(vecQuery?.sql.includes("p.editorial = false"));

        const rrfPage2 = yield* runWith(rrfFake, okEmbedder, "hybrid", {
          limit: 2,
          cursor: encodeOffset(2),
        });
        assert.deepStrictEqual(
          rrfPage2.res.hits.map((h) => h.id),
          [UUID_2],
        );
        assert.strictEqual(rrfPage2.res.nextCursor, null);

        // High limit+offset pushes hybrid depth above HYBRID_DEPTH (100)
        const deepFake = makeHybridFake({
          hasEmbeddings: true,
          bm25Total: 150,
          bm25Rows: [bm25Row1],
          vectorRows: [vecRowUnique],
        });
        const deepRes = yield* runWith(deepFake, okEmbedder, "hybrid", {
          limit: 30,
          cursor: encodeOffset(20),
        });
        assert.strictEqual(deepRes.res.total, 150);
        const deepBm25Q = deepFake.queries.find((q) =>
          q.sql.includes("WITH ranked AS"),
        );
        assert.strictEqual(deepBm25Q?.params.at(-2), 150);
        const deepVecQ = deepFake.queries.find((q) =>
          q.sql.includes("WITH c AS MATERIALIZED"),
        );
        assert.strictEqual(deepVecQ?.params.at(-1), 150);

        // 7. Explicit vector search: errors when unconfigured or empty (even with empty scopes)
        const vecUncfg = yield* runErrWith(
          makeHybridFake({ hasEmbeddings: true, matchDocs: false }),
          null,
          "vector",
          [{ source: "ccel", filters: { author: "nobody" } }],
        );
        assert.strictEqual(vecUncfg._tag, "CorpusEmbeddingError");
        assert.strictEqual(
          vecUncfg.message,
          "Embeddings client is not configured.",
        );

        const vecNoEmb = yield* runErrWith(
          makeHybridFake({ hasEmbeddings: false, matchDocs: false }),
          okEmbedder,
          "vector",
          [{ source: "ccel", filters: { author: "nobody" } }],
        );
        assert.strictEqual(vecNoEmb._tag, "CorpusEmbeddingError");
        assert.isTrue(vecNoEmb.message.includes("qwen3-4b"));

        // Explicit vector with empty scopes returns empty vector response
        const vecEmptyScope = yield* runWith(
          makeHybridFake({ hasEmbeddings: true, matchDocs: false }),
          okEmbedder,
          "vector",
          { scopes: [{ source: "ccel", filters: { author: "nobody" } }] },
        );
        assert.deepStrictEqual(vecEmptyScope.res, {
          total: 0,
          nextCursor: null,
          retrievalUsed: "vector",
          hits: [],
          facets: {},
        });
        assert.strictEqual(
          vecEmptyScope.attrs?.["tuke.corpus.retrieval_used"],
          "vector",
        );

        // Explicit vector success with fingerprint dedupe and pagination cursor
        const vecDup1 = makePassageRow({
          uuid: UUID_1,
          external_id: "w/1",
          title: "Work 1",
          fingerprint: SHARED_FP,
          score: 0.9,
        });
        const vecDup2 = makePassageRow({
          uuid: UUID_2,
          external_id: "w/2",
          title: "Work 2",
          fingerprint: SHARED_FP,
          score: 0.8,
        });
        const vecSuccessFake = makeHybridFake({
          hasEmbeddings: true,
          vectorRows: [vecDup1, vecDup2, vecRowUnique],
        });
        const vecPage1 = yield* runWith(vecSuccessFake, okEmbedder, "vector", {
          limit: 1,
        });
        assert.strictEqual(vecPage1.res.retrievalUsed, "vector");
        assert.strictEqual(vecPage1.res.total, 2);
        assert.deepStrictEqual(
          vecPage1.res.hits.map((h) => h.id),
          [UUID_1],
        );
        assert.strictEqual(vecPage1.res.hits[0]?.alsoIn.length, 1);
        assert.strictEqual(vecPage1.res.nextCursor, encodeOffset(1));
        assert.deepStrictEqual(vecPage1.res.facets, {});
        assert.strictEqual(
          vecPage1.attrs?.["tuke.corpus.retrieval_used"],
          "vector",
        );

        const vecPage2 = yield* runWith(vecSuccessFake, okEmbedder, "vector", {
          limit: 1,
          cursor: encodeOffset(1),
        });
        assert.strictEqual(vecPage2.res.total, 2);
        assert.deepStrictEqual(
          vecPage2.res.hits.map((h) => h.id),
          [UUID_3],
        );
        assert.strictEqual(vecPage2.res.nextCursor, null);
        const vecLimitQueries = vecSuccessFake.queries.filter((q) =>
          q.sql.includes("WITH c AS MATERIALIZED"),
        );
        assert.strictEqual(vecLimitQueries[0]?.params.at(-1), 3);
        assert.strictEqual(vecLimitQueries[1]?.params.at(-1), 6);

        // RRF hybrid sets nextCursor strictly when offset + hits.length < fusedAll.length.
        const rrfCursorFake = makeHybridFake({
          hasEmbeddings: true,
          bm25Total: 1,
          bm25Rows: [bm25Row1, bm25Row2],
          vectorRows: [vecRowUnique],
        });
        const rrfSingle = yield* runWith(rrfCursorFake, okEmbedder, "hybrid", {
          limit: 1,
        });
        assert.strictEqual(rrfSingle.res.total, 3);
        assert.strictEqual(rrfSingle.res.nextCursor, encodeOffset(1));
      }),
  );
});

function makeAnonymousWorkRow(
  externalId: string,
  title: string,
  authorId: string,
  passageCount: number,
) {
  return {
    source: "ccel",
    external_id: externalId,
    title,
    collection: "",
    collection_name: "",
    author_id: authorId,
    author_name: "Anonymous",
    credit: "anonymous",
    era: null,
    traditions: [],
    passage_count: passageCount,
  };
}

describe("CorpusService browse endpoints", () => {
  const BROWSE_SEED: MemoryCorpusSeed = {
    documents: [
      {
        source: "bible",
        workId: "NIV/1Chr.10",
        title: "1 Chronicles 10",
        collection: "NIV",
        collectionName: "New International Version",
        units: [
          {
            unitKey: "1Chr.10",
            kind: "chapter",
            title: "1 Chronicles 10",
            sectionPath: ["1 Chronicles 10"],
            blocks: [],
          },
        ],
        passages: [
          {
            id: UUID_1,
            kind: "text",
            unitKey: "1Chr.10",
            ref: "1Chr.10.1",
            sectionPath: ["1 Chronicles 10"],
            body: "ch 10",
          },
        ],
      },
      {
        source: "bible",
        workId: "NRSVUE/1Chr.10",
        title: "1 Chronicles 10",
        collection: "NRSVUE",
        collectionName: "NRSVUE",
        units: [
          {
            unitKey: "1Chr.10",
            kind: "chapter",
            title: "1 Chronicles 10",
            sectionPath: ["1 Chronicles 10"],
            blocks: [],
          },
        ],
        passages: [
          {
            id: UUID_2,
            kind: "text",
            unitKey: "1Chr.10",
            ref: "1Chr.10.1",
            sectionPath: ["1 Chronicles 10"],
            body: "ch 10 nrsv",
          },
        ],
      },
      {
        source: "bible",
        workId: "CEB/1Chr.2",
        title: "1 Chronicles 2",
        collection: "CEB",
        collectionName: "CEB",
        units: [
          {
            unitKey: "1Chr.2",
            kind: "chapter",
            title: "1 Chronicles 2",
            sectionPath: ["1 Chronicles 2"],
            blocks: [],
          },
        ],
        passages: [
          {
            id: UUID_3,
            kind: "text",
            unitKey: "1Chr.2",
            ref: "1Chr.2.1",
            sectionPath: ["1 Chronicles 2"],
            body: "ch 2",
          },
        ],
      },
      {
        source: "bible",
        workId: "CEB/1Chr.1",
        title: "1 Chronicles 1",
        collection: "CEB",
        collectionName: "CEB",
        units: [
          {
            unitKey: "1Chr.1",
            kind: "chapter",
            title: "1 Chronicles 1",
            sectionPath: ["1 Chronicles 1"],
            blocks: [],
          },
        ],
        passages: [],
      },
      {
        source: "bible",
        workId: "WEB/Ps.23",
        title: "Psalm 23",
        collection: "WEB",
        collectionName: "WEB",
        units: [
          {
            unitKey: "Ps.23",
            kind: "chapter",
            title: "Psalm 23",
            sectionPath: ["Psalm 23"],
            blocks: [],
          },
        ],
        passages: [],
      },
      {
        source: "bible",
        workId: "WEB/Gen.1",
        title: "Genesis 1",
        collection: "WEB",
        collectionName: "WEB",
        units: [
          {
            unitKey: "Gen.1",
            kind: "chapter",
            title: "Genesis 1",
            sectionPath: ["Genesis 1"],
            blocks: [],
          },
        ],
        passages: [],
      },
      {
        source: "bible",
        workId: "WEB/Rev.22",
        title: "Revelation 22",
        collection: "WEB",
        collectionName: "WEB",
        units: [
          {
            unitKey: "Rev.22",
            kind: "chapter",
            title: "Revelation 22",
            sectionPath: ["Revelation 22"],
            blocks: [],
          },
        ],
        passages: [],
      },
      {
        source: "bible",
        workId: "WEB/UnknownBook.1",
        title: "Unknown",
        collection: "WEB",
        collectionName: "WEB",
        units: [
          {
            unitKey: "BadRef",
            kind: "chapter",
            title: "Bad",
            sectionPath: [],
            blocks: [],
          },
        ],
        passages: [
          {
            id: UUID_NOTE,
            kind: "text",
            unitKey: null,
            ref: null,
            sectionPath: [],
            body: "ignored",
          },
        ],
      },
      {
        source: "bible",
        workId: "WEB/Gen.0",
        title: "Genesis 0",
        collection: "WEB",
        collectionName: "WEB",
        units: [],
        passages: [],
      },
      {
        source: "ccel",
        workId: "schaff/anf01",
        title: "ANF Vol 1",
        authorId: "schaff",
        authorName: "Philip Schaff",
        credit: "mixed",
        units: [],
        passages: [],
      },
      {
        source: "ccel",
        workId: "anonymous/bcf",
        title: "London Baptist Confession",
        authorId: "anonymous",
        authorName: "Anonymous",
        credit: "anonymous",
        units: [],
        passages: [],
      },
      {
        source: "ccel",
        workId: "anonymous2/cloud",
        title: "The Cloud of Unknowing",
        authorId: "anonymous2",
        authorName: "Anonymous",
        credit: "anonymous",
        units: [],
        passages: [],
      },
      {
        source: "ccel",
        workId: "idonly/work",
        title: "ID Only Work",
        authorId: "id_only",
        authorName: "  ",
        credit: "single",
        units: [],
        passages: [],
      },
      {
        source: "sefaria",
        workId: "berakhot",
        title: "Berakhot",
        collection: "bavli",
        collectionName: "Babylonian Talmud",
        units: [],
        passages: [],
      },
      {
        source: "sefaria",
        workId: "pirkei-avot",
        title: "Pirkei Avot",
        collection: "mishnah",
        collectionName: "Mishnah",
        units: [],
        passages: [],
      },
      {
        source: "pseudepigrapha",
        workId: "1-enoch",
        title: "1 Enoch",
        collection: "pseudepigrapha",
        collectionName: "Old Testament Pseudepigrapha",
        units: [],
        passages: [],
      },
      {
        source: "sefaria",
        workId: "uncollected",
        title: "Uncollected Tract",
        collection: "",
        collectionName: "",
        units: [],
        passages: [],
      },
      {
        source: "sefaria",
        workId: "fallback-name",
        title: "Fallback Name Tract",
        collection: "raw-col",
        collectionName: "",
        units: [],
        passages: [],
      },
    ],
  };

  it.effect(
    "orders Bible books canonically, deduplicates chapters numerically, and groups all CCEL/Sefaria/Pseudepigrapha works in memory",
    () =>
      Effect.gen(function* () {
        const collector = makeSpanCollector();
        const svc = yield* CorpusService;

        const allBooks = yield* svc
          .listBibleBooks()
          .pipe(Effect.withTracer(collector.tracer));
        assert.deepStrictEqual(
          allBooks.books.map((b) => ({ book: b.book, count: b.chapterCount })),
          [
            { book: "Gen", count: 1 },
            { book: "1Chr", count: 3 },
            { book: "Ps", count: 1 },
            { book: "Rev", count: 1 },
          ],
        );
        assert.isNull(allBooks.nextCursor);

        const page1Books = yield* svc.listBibleBooks({ limit: 2 });
        assert.deepStrictEqual(
          page1Books.books.map((b) => b.book),
          ["Gen", "1Chr"],
        );
        assert.isString(page1Books.nextCursor);
        const page2Books = yield* svc.listBibleBooks({
          limit: 2,
          ...(page1Books.nextCursor ? { cursor: page1Books.nextCursor } : {}),
        });
        assert.deepStrictEqual(
          page2Books.books.map((b) => b.book),
          ["Ps", "Rev"],
        );
        assert.isNull(page2Books.nextCursor);

        const chrChapters = yield* svc
          .listBibleChapters("1Chr")
          .pipe(Effect.withTracer(collector.tracer));
        assert.strictEqual(chrChapters.book, "1Chr");
        assert.strictEqual(chrChapters.bookName, "1 Chronicles");
        assert.deepStrictEqual(
          chrChapters.chapters.map((c) => c.label),
          ["1 Chronicles 1", "1 Chronicles 2", "1 Chronicles 10"],
        );
        assert.deepStrictEqual(
          chrChapters.chapters.map((c) => c.ref),
          ["1Chr.1", "1Chr.2", "1Chr.10"],
        );

        const psChapters = yield* svc.listBibleChapters("Psalms", { limit: 1 });
        assert.strictEqual(psChapters.chapters[0]?.label, "Psalm 23");
        assert.isNull(psChapters.nextCursor);

        const chrPage1 = yield* svc.listBibleChapters("1Chr", { limit: 2 });
        assert.deepStrictEqual(
          chrPage1.chapters.map((c) => c.chapter),
          [1, 2],
        );
        assert.isString(chrPage1.nextCursor);

        const unknownBook = yield* svc
          .listBibleChapters("  NopeBook  ")
          .pipe(Effect.flip);
        assert.strictEqual(unknownBook._tag, "CorpusItemNotFoundError");
        if (unknownBook._tag === "CorpusItemNotFoundError") {
          assert.strictEqual(unknownBook.kind, "book");
          assert.strictEqual(unknownBook.identifier, "NopeBook");
          assert.strictEqual(
            unknownBook.message,
            'Unknown Bible book "  NopeBook  ".',
          );
        }

        const emptyBook = yield* svc
          .listBibleChapters("Matt")
          .pipe(Effect.flip);
        assert.strictEqual(emptyBook._tag, "CorpusItemNotFoundError");
        if (emptyBook._tag === "CorpusItemNotFoundError") {
          assert.strictEqual(emptyBook.kind, "book");
          assert.strictEqual(emptyBook.identifier, "Matt");
          assert.strictEqual(
            emptyBook.message,
            'No indexed chapters found for "Matthew".',
          );
        }

        const badCursor = yield* svc
          .listBibleBooks({ cursor: "bad!" })
          .pipe(Effect.flip);
        assertQueryErrorCode(badCursor, "invalid_cursor");

        const ccelGroups = yield* svc
          .listWorkGroups({ source: "ccel" })
          .pipe(Effect.withTracer(collector.tracer));
        assert.includeMembers(collector.spanNames(), [
          "CorpusService.memory.listBibleBooks",
          "CorpusService.memory.listBibleChapters",
          "CorpusService.memory.listWorkGroups",
        ]);
        assert.deepStrictEqual(ccelGroups.groups, [
          {
            key: "author:Anonymous",
            kind: "author",
            label: "Anonymous",
            workCount: 2,
          },
          {
            key: "author-id:id_only",
            kind: "author",
            label: "id_only",
            workCount: 1,
          },
          {
            key: "author:Philip Schaff",
            kind: "author",
            label: "Philip Schaff",
            workCount: 1,
          },
        ]);

        const ccelGroupsPaged = yield* svc.listWorkGroups({
          source: "ccel",
          limit: 1,
        });
        assert.strictEqual(ccelGroupsPaged.groups.length, 1);
        assert.isString(ccelGroupsPaged.nextCursor);

        const anonWorks = yield* svc.listWorks({
          source: "ccel",
          group: "author:Anonymous",
        });
        assert.deepStrictEqual(
          anonWorks.works.map((w) => w.workId),
          ["anonymous/bcf", "anonymous2/cloud"],
        );
        assert.deepStrictEqual(
          (yield* svc.listWorks({
            source: "ccel",
            group: "author-id:id_only",
          })).works.map((w) => w.workId),
          ["idonly/work"],
        );
        assert.deepStrictEqual(
          (yield* svc.listWorks({
            source: "sefaria",
            group: "collection:  bavli  ",
          })).works.map((w) => w.workId),
          ["berakhot"],
        );

        const sefariaGroups = yield* svc.listWorkGroups({ source: "sefaria" });
        assert.deepStrictEqual(
          sefariaGroups.groups.map((g) => ({ key: g.key, label: g.label })),
          [
            { key: "collection:bavli", label: "Babylonian Talmud" },
            { key: "collection:", label: "General" },
            { key: "collection:mishnah", label: "Mishnah" },
            { key: "collection:raw-col", label: "raw-col" },
          ],
        );

        const pseudoGroups = yield* svc.listWorkGroups({
          source: "pseudepigrapha",
        });
        assert.deepStrictEqual(pseudoGroups.groups, [
          {
            key: "collection:pseudepigrapha",
            kind: "collection",
            label: "Old Testament Pseudepigrapha",
            workCount: 1,
          },
        ]);

        const badAuthorGroup = yield* svc
          .listWorks({ group: "author:   " })
          .pipe(Effect.flip);
        assertQueryErrorCode(badAuthorGroup, "invalid_value");
        if (badAuthorGroup._tag === "InvalidCorpusQueryError") {
          assert.strictEqual(
            badAuthorGroup.message,
            'Invalid work group "author:   ".',
          );
        }
        const badAuthorIdGroup = yield* svc
          .listWorks({ group: "author-id:  " })
          .pipe(Effect.flip);
        assertQueryErrorCode(badAuthorIdGroup, "invalid_value");
        if (badAuthorIdGroup._tag === "InvalidCorpusQueryError") {
          assert.strictEqual(
            badAuthorIdGroup.message,
            'Invalid work group "author-id:  ".',
          );
        }
        const badPrefixGroup = yield* svc
          .listWorks({ group: "badprefix:foo" })
          .pipe(Effect.flip);
        assertQueryErrorCode(badPrefixGroup, "invalid_value");
        if (badPrefixGroup._tag === "InvalidCorpusQueryError") {
          assert.strictEqual(
            badPrefixGroup.message,
            'Invalid work group "badprefix:foo".',
          );
        }
      }).pipe(Effect.provide(CorpusService.layerMemory(BROWSE_SEED))),
  );

  it.effect(
    "extracts memory Bible chapters from workId/unitKey/passage refs, ignores malformed refs, and sorts groups case-insensitively",
    () =>
      Effect.gen(function* () {
        const svc = yield* CorpusService;

        const overview = yield* svc.describeCorpus();
        assert.deepStrictEqual(bibleTranslationValues(overview), [
          { key: "CEB", name: "CEB", count: 1 },
          { key: "WEB", name: "World English Bible", count: 2 },
        ]);

        const books = yield* svc.listBibleBooks();
        assert.deepStrictEqual(
          books.books.map((b) => ({ book: b.book, count: b.chapterCount })),
          [
            { book: "Exod", count: 1 },
            { book: "1Chr", count: 3 },
            { book: "Ps", count: 1 },
          ],
        );
        const chr = yield* svc.listBibleChapters("1Chr");
        assert.deepStrictEqual(
          chr.chapters.map((c) => c.chapter),
          [1, 2, 10],
        );

        const groups = yield* svc.listWorkGroups({ source: "ccel" });
        assert.deepStrictEqual(
          groups.groups.map((g) => ({ key: g.key, label: g.label })),
          [
            { key: "author:abelard", label: "abelard" },
            { key: "collection:a", label: "Alpha" },
            { key: "collection:z", label: "alpha" },
            { key: "author:Bernard", label: "Bernard" },
            { key: "author-id:trim-id", label: "trim-id" },
            { key: "collection:trim-col", label: "Trimmed Col" },
          ],
        );
      }).pipe(
        Effect.provide(
          CorpusService.layerMemory({
            documents: [
              {
                source: "bible",
                workId: "WEB/1Chr.10",
                title: "1Chr 10",
                collection: "WEB",
                collectionName: "World English Bible",
                units: [
                  {
                    unitKey: "1Chr.2.4",
                    kind: "chapter",
                    title: "2",
                    sectionPath: ["2"],
                    blocks: [],
                  },
                  {
                    unitKey: "Ps",
                    kind: "chapter",
                    title: "no-chapter",
                    sectionPath: [],
                    blocks: [],
                  },
                  {
                    unitKey: "NoDot",
                    kind: "chapter",
                    title: "bad",
                    sectionPath: [],
                    blocks: [],
                  },
                  {
                    unitKey: ".1",
                    kind: "chapter",
                    title: "leading-dot",
                    sectionPath: [],
                    blocks: [],
                  },
                  {
                    unitKey: "1Chr.0",
                    kind: "chapter",
                    title: "zero",
                    sectionPath: [],
                    blocks: [],
                  },
                  {
                    unitKey: "1Chr.abc",
                    kind: "chapter",
                    title: "nan",
                    sectionPath: [],
                    blocks: [],
                  },
                  {
                    unitKey: "/Ps.0",
                    kind: "chapter",
                    title: "slash-zero",
                    sectionPath: [],
                    blocks: [],
                  },
                ],
                passages: [
                  {
                    id: UUID_1,
                    kind: "text",
                    unitKey: "u",
                    ref: "1Chr.1",
                    sectionPath: [],
                    body: "text",
                  },
                  {
                    id: UUID_2,
                    kind: "text",
                    unitKey: "u",
                    ref: "WEB/Ps.23.1",
                    sectionPath: [],
                    body: "text",
                  },
                ],
              },
              {
                source: "bible",
                workId: "Exod.3",
                title: "Exod 3",
                collection: "CEB",
                collectionName: "",
                units: [],
                passages: [
                  {
                    id: UUID_3,
                    kind: "text",
                    unitKey: "u",
                    ref: "CEB/Exod.3.1",
                    sectionPath: [],
                    body: "text",
                  },
                ],
              },
              {
                source: "sefaria",
                workId: "avot",
                title: "Avot",
                collection: "mishnah",
                collectionName: "Mishnah",
                units: [],
                passages: [
                  {
                    id: UUID_NOTE,
                    kind: "text",
                    unitKey: "u",
                    ref: "Avot 1:1",
                    sectionPath: [],
                    body: "text",
                  },
                ],
              },
              {
                source: "ccel",
                workId: "Matt.5",
                title: "Ignored non-bible",
                authorId: "bernard",
                authorName: "Bernard",
                units: [
                  {
                    unitKey: "Matt.5",
                    kind: "chapter",
                    title: "ignored",
                    sectionPath: [],
                    blocks: [],
                  },
                ],
                passages: [],
              },
              {
                source: "ccel",
                workId: "z/alpha",
                title: "Z Alpha",
                collection: "z",
                collectionName: "alpha",
                units: [],
                passages: [],
              },
              {
                source: "ccel",
                workId: "a/alpha",
                title: "A Alpha",
                collection: "a",
                collectionName: "Alpha",
                units: [],
                passages: [],
              },
              {
                source: "ccel",
                workId: "abelard/w",
                title: "A",
                authorId: "abelard",
                authorName: "abelard",
                units: [],
                passages: [],
              },
              {
                source: "ccel",
                workId: "trim-id/w",
                title: "T",
                authorId: "  trim-id  ",
                authorName: "  ",
                units: [],
                passages: [],
              },
              {
                source: "ccel",
                workId: "trim-col/w",
                title: "C",
                collection: "  trim-col  ",
                collectionName: "  Trimmed Col  ",
                units: [],
                passages: [],
              },
            ],
          }),
        ),
      ),
  );

  it.effect(
    "queries Postgres cleanly for listBibleBooks, listBibleChapters, listWorkGroups, and group-filtered listWorks",
    () =>
      Effect.gen(function* () {
        const fake = makeFakeSqlLayer((sql, params) => {
          if (sql.includes("GROUP BY d.source, p.editorial")) {
            return Effect.succeed([
              {
                source: "biblegateway",
                editorial: false,
                era: null,
                traditions: [],
                collection: "NRSVUE",
                collection_name: "New Revised Standard Version Updated Edition",
                count: 4,
              },
              {
                source: "biblegateway",
                editorial: false,
                era: null,
                traditions: [],
                collection: "CEB",
                collection_name: null,
                count: 2,
              },
              {
                source: "sefaria",
                editorial: false,
                era: "to-300",
                traditions: ["jewish"],
                collection: "mishnah",
                collection_name: "Mishnah",
                count: 3,
              },
            ]);
          }
          if (sql.includes("GROUP BY work")) {
            return Effect.succeed([
              { book: "John", chapter_count: 21 },
              { book: "1Chr", chapter_count: 29 },
              { book: "Gen", chapter_count: 50 },
              { book: "BadBook", chapter_count: 3 },
              { book: "Ps", chapter_count: 0 },
            ]);
          }
          if (sql.includes("SELECT DISTINCT substring(external_id")) {
            return Effect.succeed([
              { chapter: 10 },
              { chapter: 0 },
              { chapter: -1 },
              { chapter: 2 },
              { chapter: 1 },
              { chapter: 2 },
            ]);
          }
          if (sql.includes("WITH grouped AS")) {
            return Effect.succeed([
              {
                group_key: "author:Anonymous",
                group_kind: "author",
                group_label: "Anonymous",
                work_count: 2,
              },
              {
                group_key: "collection:bavli",
                group_kind: "collection",
                group_label: "Babylonian Talmud",
                work_count: 50,
              },
            ]);
          }
          if (sql.includes("BTRIM(author_name) = $2")) {
            return Effect.succeed([
              makeAnonymousWorkRow(
                "anonymous/bcf",
                "Confession",
                "anonymous",
                4,
              ),
              makeAnonymousWorkRow(
                "anonymous2/cloud",
                "Cloud",
                "anonymous2",
                2,
              ),
            ]);
          }
          if (sql.includes("BTRIM(author_id) = $2")) {
            assert.strictEqual(params[1], "id_only");
            return Effect.succeed([
              makeAnonymousWorkRow("idonly/work", "Id Only", "id_only", 1),
            ]);
          }
          if (sql.includes("BTRIM(collection) = $2")) {
            assert.strictEqual(params[1], "bavli");
            return Effect.succeed([
              makeAnonymousWorkRow("sefaria/berakhot", "Berakhot", "bavli", 3),
            ]);
          }
          return Effect.succeed([]);
        });

        yield* Effect.gen(function* () {
          const collector = makeSpanCollector();
          const service = yield* CorpusService;

          const books = yield* service
            .listBibleBooks({ limit: 100 })
            .pipe(Effect.withTracer(collector.tracer));
          assert.deepStrictEqual(
            books.books.map((b) => b.book),
            ["Gen", "1Chr", "John"],
          );
          const booksSql =
            fake.queries.find((q) => q.sql.includes("GROUP BY work"))?.sql ??
            "";
          assert.include(booksSql, "\\.([0-9]+)$");

          const chapters = yield* service
            .listBibleChapters("1Chr", { limit: 200 })
            .pipe(Effect.withTracer(collector.tracer));
          assert.deepStrictEqual(
            chapters.chapters.map((c) => c.label),
            ["1 Chronicles 1", "1 Chronicles 2", "1 Chronicles 10"],
          );
          const chaptersQuery = fake.queries.find((q) =>
            q.sql.includes("SELECT DISTINCT substring(external_id"),
          );
          assert.deepStrictEqual(chaptersQuery?.params, ["1Chr"]);

          const groups = yield* service
            .listWorkGroups({ source: "ccel", limit: 1 })
            .pipe(Effect.withTracer(collector.tracer));
          assert.strictEqual(groups.groups.length, 1);
          assert.strictEqual(groups.groups[0]?.kind, "author");
          assert.strictEqual(groups.groups[0]?.workCount, 2);
          assert.isString(groups.nextCursor);
          const groupQuery = fake.queries.find((q) =>
            q.sql.includes("WITH grouped AS"),
          );
          assert.deepStrictEqual(groupQuery?.params, ["ccel", 2, 0]);
          assert.includeMembers(collector.spanNames(), [
            "CorpusService.listBibleBooks",
            "CorpusService.listBibleChapters",
            "CorpusService.listWorkGroups",
          ]);

          // Exact boundary: rows.length === limit -> nextCursor is null
          const exactGroups = yield* service.listWorkGroups({
            source: "ccel",
            limit: 2,
          });
          assert.strictEqual(exactGroups.groups.length, 2);
          assert.strictEqual(exactGroups.groups[1]?.kind, "collection");
          assert.isNull(exactGroups.nextCursor);
          const exactOffsetGroups = yield* service.listWorkGroups({
            source: "ccel",
            limit: 1,
            cursor: encodeOffset(1),
          });
          assert.strictEqual(exactOffsetGroups.nextCursor, encodeOffset(2));

          const anon = yield* service.listWorks({
            source: "ccel",
            group: "author:Anonymous",
            era: "patristic",
            tradition: "latin",
            query: "  grace  ",
            limit: 1,
          });
          assert.strictEqual(anon.works.length, 1);
          assert.strictEqual(anon.works[0]?.workId, "anonymous/bcf");
          assert.isString(anon.nextCursor);
          const anonQuery = fake.queries.find((q) =>
            q.sql.includes("BTRIM(author_name) = $2"),
          );
          assert.deepStrictEqual(anonQuery?.params, [
            "ccel",
            "Anonymous",
            "patristic",
            "latin",
            "grace",
            2,
            0,
          ]);

          const idOnly = yield* service.listWorks({
            source: "ccel",
            group: "author-id:id_only",
            query: "   ",
          });
          assert.strictEqual(idOnly.works.length, 1);
          assert.isNull(idOnly.nextCursor);
          const idOnlyQuery = fake.queries.find((q) =>
            q.sql.includes("BTRIM(author_id) = $2"),
          );
          assert.deepStrictEqual(idOnlyQuery?.params, [
            "ccel",
            "id_only",
            null,
            null,
            null,
            26,
            0,
          ]);

          const col = yield* service.listWorks({
            source: "sefaria",
            group: "collection:bavli",
          });
          assert.strictEqual(col.works.length, 1);
          assert.isNull(col.nextCursor);

          const overview = yield* service.describeCorpus();
          assert.deepStrictEqual(bibleTranslationValues(overview), [
            { key: "CEB", name: "CEB", count: 2 },
            {
              key: "NRSVUE",
              name: "New Revised Standard Version Updated Edition",
              count: 4,
            },
          ]);
        }).pipe(
          Effect.provide(CorpusService.layerPg.pipe(Layer.provide(fake.layer))),
        );
      }),
  );
});
