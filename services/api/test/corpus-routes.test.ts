import { assert, describe, it } from "@effect/vitest";
import { Api } from "@tuke/api-contract";
import { ConfigProvider, Effect, Layer, Logger, Tracer } from "effect";
import { HttpServer } from "effect/http";
import { HttpApiTest } from "effect/http-api";
import { SqlError } from "effect/sql";
import {
  computePassageFingerprint,
  computePassageUuids,
} from "../src/corpus/chunk.ts";
import { CorpusDbError, CorpusEmbeddingError } from "../src/corpus/errors.ts";
import { CorpusApiHandlers } from "../src/corpus/handlers.ts";
import {
  buildMemoryCorpusSeed,
  getPublicDomainMemorySeed,
  getPublicDomainSeedDocuments,
  PUBLIC_DOMAIN_SEED_AUTHORS,
  PUBLIC_DOMAIN_SEED_CROSS_REFS,
  seedPublicDomainCorpusIfEmpty,
} from "../src/corpus/seed-public-domain.ts";
import {
  CorpusService,
  type CorpusServiceShape,
  type MemoryCorpusSeed,
} from "../src/corpus/service.ts";
import { seedTwinCorpusIfConfigured } from "../src/routes.ts";
import { makeFakeSqlLayer } from "./helpers/fake-sql.ts";

const makeCorpusTestLayer = (serviceLayer: Layer.Layer<CorpusService>) =>
  Layer.mergeAll(
    CorpusApiHandlers.pipe(Layer.provide(serviceLayer)),
    HttpServer.layerServices,
  );

const makeSeededTestLayer = () =>
  makeCorpusTestLayer(CorpusService.layerMemory(getPublicDomainMemorySeed()));

const makeEmptyTestLayer = () =>
  makeCorpusTestLayer(CorpusService.layerMemory({ documents: [] }));

function makeLogCollector() {
  const entries: Array<{
    readonly level: string;
    readonly message: unknown;
  }> = [];
  const logger = Logger.make((options) => {
    entries.push({ level: options.logLevel, message: options.message });
  });
  const matching = (text: string, level?: string) =>
    entries.filter(
      (entry) =>
        (level === undefined || entry.level === level) &&
        Array.isArray(entry.message) &&
        entry.message[0] === text,
    );
  return { layer: Logger.layer([logger]), entries, matching };
}

function makeConnectionError(message: string): SqlError.SqlError {
  return new SqlError.SqlError({
    reason: new SqlError.ConnectionError({
      cause: new Error(message),
      message,
    }),
  });
}

function makeSeedFakeSql(options?: {
  readonly countRows?: ReadonlyArray<unknown>;
  readonly countError?: SqlError.SqlError;
  readonly xrefError?: SqlError.SqlError;
}) {
  let docIdSeq = 0;
  return makeFakeSqlLayer((sql) => {
    if (sql.includes("SELECT id FROM corpus_schema_migrations")) {
      return Effect.succeed([]);
    }
    if (sql.includes("COUNT(*)::int AS count FROM corpus_documents")) {
      if (options?.countError !== undefined) {
        return Effect.fail(options.countError);
      }
      return Effect.succeed(options?.countRows ?? [{ count: 0 }]);
    }
    if (sql.includes("INSERT INTO corpus_documents")) {
      docIdSeq += 1;
      return Effect.succeed([{ id: docIdSeq }]);
    }
    if (
      sql.includes("INSERT INTO bible_cross_references") &&
      options?.xrefError !== undefined
    ) {
      return Effect.fail(options.xrefError);
    }
    return Effect.succeed([]);
  });
}

function makeEnvLayer(env: Record<string, string>) {
  return ConfigProvider.layer(ConfigProvider.fromEnv({ env }));
}

function collectTracedSpans() {
  const captured: Tracer.NativeSpan[] = [];
  const layer = Layer.succeed(
    Tracer.Tracer,
    Tracer.make({
      span: (opts) => {
        const entry = new Tracer.NativeSpan(opts);
        captured.push(entry);
        return entry;
      },
    }),
  );
  return { layer, spans: captured };
}

const makeClient = HttpApiTest.groups(Api, ["corpus"]);

describe("getPublicDomainMemorySeed", () => {
  it("contains deterministic UUIDv5 IDs, cross-references, scripRefs, and expected works", () => {
    const seedDocs = getPublicDomainSeedDocuments();
    const memorySeed = getPublicDomainMemorySeed();
    assert.strictEqual(PUBLIC_DOMAIN_SEED_AUTHORS.size, 2);
    assert.isTrue(PUBLIC_DOMAIN_SEED_AUTHORS.has("augustine"));
    assert.isTrue(PUBLIC_DOMAIN_SEED_AUTHORS.has("anselm"));

    const totalPassages = memorySeed.documents.reduce(
      (sum, doc) => sum + doc.passages.length,
      0,
    );
    assert.strictEqual(totalPassages, 19);

    for (const [idx, rawDoc] of seedDocs.entries()) {
      const memDoc = memorySeed.documents[idx];
      assert.isDefined(memDoc);
      assert.match(rawDoc.sha256, /^[0-9a-f]{64}$/u);
      const expectedUuids = computePassageUuids(
        rawDoc.source,
        rawDoc.externalId,
        rawDoc.passages,
      );
      assert.deepStrictEqual(
        memDoc?.passages.map((p) => p.id),
        expectedUuids,
      );
      assert.deepStrictEqual(
        memDoc?.passages.map((p) => p.fingerprint),
        rawDoc.passages.map((p) => computePassageFingerprint(p.body)),
      );
    }

    const rawPs23 = seedDocs.find((d) => d.externalId === "KJV/Ps.23");
    assert.isDefined(rawPs23);
    assert.strictEqual(rawPs23?.authorName, "");
    assert.strictEqual(rawPs23?.creditReason, "public-domain twin seed");
    assert.deepStrictEqual(rawPs23?.traditions, []);
    assert.strictEqual(rawPs23?.language, "eng");
    assert.isNull(rawPs23?.url);
    assert.deepStrictEqual(rawPs23?.scripRefs, []);
    assert.strictEqual(rawPs23?.units[0]?.kind, "chapter");
    assert.deepStrictEqual(rawPs23?.units[0]?.sectionPath, ["Psalm 23"]);
    assert.isFalse(rawPs23?.units[0]?.editorial);
    assert.deepStrictEqual(rawPs23?.units[0]?.notes, []);
    assert.deepStrictEqual(rawPs23?.passages[0]?.sectionPath, [
      "Psalm 23",
      "The Lord is my shepherd",
    ]);
    assert.isFalse(rawPs23?.passages[0]?.editorial);
    assert.deepStrictEqual(rawPs23?.units[0]?.blocks[1], {
      kind: "poetry",
      lines: [rawPs23?.passages[0]?.body],
      ref: "Ps.23.1",
      label: "Psalm 23:1",
    });

    const confessions = memorySeed.documents.find(
      (d) => d.workId === "augustine/confessions",
    );
    assert.isDefined(confessions);
    assert.strictEqual(confessions?.era, "patristic");
    assert.deepStrictEqual(confessions?.traditions, ["western-catholic"]);
    assert.strictEqual(confessions?.credit, "single");
    assert.include(
      confessions?.passages[0]?.body ?? "",
      "Thou hast made us for thyself, O Lord, and our heart is restless until it rests in thee.",
    );
    assert.strictEqual(
      confessions?.units[0]?.scripRefs?.[0]?.osisRef,
      "Ps.23.1",
    );

    const proslogium = memorySeed.documents.find(
      (d) => d.workId === "anselm/proslogium",
    );
    assert.isDefined(proslogium);
    assert.strictEqual(proslogium?.era, "medieval");
    assert.strictEqual(proslogium?.units[0]?.unitKey, "ch.2");

    const pirkeiAvot = memorySeed.documents.find(
      (d) => d.workId === "pirkei-avot",
    );
    assert.isDefined(pirkeiAvot);
    assert.strictEqual(pirkeiAvot?.collection, "mishnah");
    assert.strictEqual(pirkeiAvot?.collectionName, "Mishnah");
    assert.include(
      pirkeiAvot?.passages[0]?.body ?? "",
      "If I am not for myself, who will be for me?",
    );

    const kjvPs23 = memorySeed.documents.find(
      (d) => d.source === "bible" && d.workId === "KJV/Ps.23",
    );
    assert.isDefined(kjvPs23);
    assert.strictEqual(kjvPs23?.passages.length, 6);
    assert.strictEqual(kjvPs23?.units[0]?.blocks[0]?.kind, "heading");
    assert.strictEqual(kjvPs23?.units[0]?.blocks[1]?.kind, "poetry");

    const webJohn3 = memorySeed.documents.find(
      (d) => d.source === "bible" && d.workId === "WEB/John.3",
    );
    assert.isDefined(webJohn3);
    const johnBlock = webJohn3?.units[0]?.blocks[1];
    assert.isDefined(johnBlock);
    if (johnBlock?.kind === "poetry") {
      assert.isTrue(johnBlock.wordsOfJesus);
    } else {
      assert.fail("Expected poetry block with wordsOfJesus for John 3:16");
    }

    assert.deepStrictEqual(
      PUBLIC_DOMAIN_SEED_CROSS_REFS.map((r) => `${r.fromRef}->${r.toRef}`),
      ["Ps.23.1->John.10.11", "Ps.23.1->Ezek.34.11", "John.3.16->Rom.5.8"],
    );
    for (const ref of PUBLIC_DOMAIN_SEED_CROSS_REFS) {
      assert.isAbove(ref.fromStartKey, 1_000_000);
      assert.isAbove(ref.toStartKey, 1_000_000);
    }
    assert.deepStrictEqual(
      getPublicDomainMemorySeed().crossReferences,
      PUBLIC_DOMAIN_SEED_CROSS_REFS.map((ref) => ({
        fromRef: ref.fromRef,
        toRef: ref.toRef,
        votes: ref.votes,
        fromStartKey: ref.fromStartKey,
        fromEndKey: ref.fromEndKey,
      })),
    );
  });

  it("filters scripRefs per unitKey when building memory corpus seed documents", () => {
    const baseDoc = getPublicDomainSeedDocuments().find(
      (d) => d.externalId === "augustine/confessions",
    );
    assert.isDefined(baseDoc);
    const firstUnit = baseDoc?.units[0];
    assert.isDefined(firstUnit);
    if (baseDoc === undefined || firstUnit === undefined) return;

    const multiUnitSeed = buildMemoryCorpusSeed(
      [
        {
          ...baseDoc,
          units: [
            firstUnit,
            {
              ...firstUnit,
              unitKey: "i.2",
              title: "Book I, Chapter 2",
              ord: 1,
            },
          ],
        },
      ],
      PUBLIC_DOMAIN_SEED_CROSS_REFS,
    );

    const units = multiUnitSeed.documents[0]?.units;
    assert.strictEqual(units?.length, 2);
    assert.deepStrictEqual(
      units?.[0]?.scripRefs?.map((r) => r.osisRef),
      ["Ps.23.1"],
    );
    assert.deepStrictEqual(units?.[1]?.scripRefs, []);
  });
});

describe("seedPublicDomainCorpusIfEmpty", () => {
  it.effect(
    "seeds authors, documents, and cross-references when DB is empty",
    () =>
      Effect.gen(function* () {
        const fakeSql = makeSeedFakeSql();

        const seeded = yield* seedPublicDomainCorpusIfEmpty.pipe(
          Effect.provide(fakeSql.layer),
        );

        assert.isTrue(seeded);
        const sqls = fakeSql.queries.map((q) => q.sql);
        assert.strictEqual(
          sqls.filter((s) => s.includes("INSERT INTO corpus_authors")).length,
          2,
        );
        assert.strictEqual(
          sqls.filter((s) => s.includes("INSERT INTO corpus_documents")).length,
          getPublicDomainSeedDocuments().length,
        );
        const xrefQueries = fakeSql.queries.filter((q) =>
          q.sql.includes("INSERT INTO bible_cross_references"),
        );
        assert.strictEqual(xrefQueries.length, 3);
        assert.include(
          xrefQueries[0]?.sql ?? "",
          "ON CONFLICT (from_ref, to_ref) DO NOTHING",
        );
        assert.deepStrictEqual(
          xrefQueries.map((q) => q.params),
          PUBLIC_DOMAIN_SEED_CROSS_REFS.map((ref) => [
            ref.fromRef,
            ref.toRef,
            ref.fromStartKey,
            ref.fromEndKey,
            ref.toStartKey,
            ref.toEndKey,
            ref.votes,
          ]),
        );
      }),
  );

  it.effect(
    "treats an empty COUNT(*) result as empty and seeds the database",
    () =>
      Effect.gen(function* () {
        const fakeSql = makeSeedFakeSql({ countRows: [] });

        const seeded = yield* seedPublicDomainCorpusIfEmpty.pipe(
          Effect.provide(fakeSql.layer),
        );

        assert.isTrue(seeded);
        assert.strictEqual(
          fakeSql.queries.filter((q) =>
            q.sql.includes("INSERT INTO bible_cross_references"),
          ).length,
          3,
        );
      }),
  );

  it.effect("wraps COUNT(*) query failures in CorpusDbError with cause", () =>
    Effect.gen(function* () {
      const dbCause = makeConnectionError("count failed");
      const fakeSql = makeSeedFakeSql({ countError: dbCause });

      const err = yield* seedPublicDomainCorpusIfEmpty.pipe(
        Effect.provide(fakeSql.layer),
        Effect.flip,
      );

      assert.strictEqual(err._tag, "CorpusDbError");
      assert.strictEqual(
        err.message,
        "Failed to check whether corpus_documents is empty.",
      );
      assert.strictEqual(err.cause, dbCause);
    }),
  );

  it.effect(
    "wraps cross-reference INSERT failures in CorpusDbError with cause",
    () =>
      Effect.gen(function* () {
        const dbCause = makeConnectionError("xref insert failed");
        const fakeSql = makeSeedFakeSql({ xrefError: dbCause });

        const err = yield* seedPublicDomainCorpusIfEmpty.pipe(
          Effect.provide(fakeSql.layer),
          Effect.flip,
        );
        const firstRef = PUBLIC_DOMAIN_SEED_CROSS_REFS[0];
        assert.isDefined(firstRef);
        assert.strictEqual(err._tag, "CorpusDbError");
        assert.strictEqual(
          err.message,
          `Failed to seed cross-reference "${firstRef?.fromRef}" -> "${firstRef?.toRef}".`,
        );
        assert.strictEqual(err.cause, dbCause);
      }),
  );

  it.effect(
    "skips seeding and returns false when corpus_documents is non-empty",
    () =>
      Effect.gen(function* () {
        const fakeSql = makeSeedFakeSql({ countRows: [{ count: 4 }] });

        const seeded = yield* seedPublicDomainCorpusIfEmpty.pipe(
          Effect.provide(fakeSql.layer),
        );

        assert.isFalse(seeded);
        assert.isFalse(
          fakeSql.queries.some(
            (q) =>
              q.sql.includes("INSERT INTO corpus_authors") ||
              q.sql.includes("INSERT INTO corpus_documents") ||
              q.sql.includes("INSERT INTO bible_cross_references"),
          ),
        );
      }),
  );
});

describe("CorpusApiHandlers", () => {
  it.effect("serves happy paths across all 8 corpus endpoints", () =>
    Effect.gen(function* () {
      const client = yield* makeClient;

      const overview = yield* client.corpus.sources();
      assert.isTrue(overview.indexed);
      assert.strictEqual(overview.totalPassages, 19);

      const authors = yield* client.corpus.authors({
        query: { name: "aug", source: "ccel", era: "patristic" },
      });
      assert.strictEqual(authors.authors.length, 1);
      assert.strictEqual(authors.authors[0]?.key, "augustine");

      const searchRes = yield* client.corpus.search({
        payload: { query: "restless" },
      });
      assert.strictEqual(searchRes.total, 1);
      assert.strictEqual(searchRes.hits[0]?.workId, "augustine/confessions");
      const passageId = searchRes.hits[0]?.id ?? "";

      const passage = yield* client.corpus.getPassage({
        params: { passageId },
      });
      assert.strictEqual(passage.id, passageId);
      assert.include(passage.text, "restless until it rests in thee");

      const scripture = yield* client.corpus.readScripture({
        query: { ref: "Ps.23.1", translations: "KJV,WEB" },
      });
      assert.strictEqual(scripture.osisRef, "Ps.23.1");
      assert.strictEqual(scripture.verses.length, 2);
      assert.deepStrictEqual(
        scripture.verses.map((v) => v.translation).toSorted(),
        ["KJV", "WEB"],
      );
      assert.strictEqual(scripture.crossReferences.length, 2);
      assert.strictEqual(
        scripture.citingClassics[0]?.workId,
        "augustine/confessions",
      );

      const works = yield* client.corpus.listWorks({
        query: { q: "confessions" },
      });
      assert.strictEqual(works.works.length, 1);
      assert.strictEqual(works.works[0]?.workId, "augustine/confessions");

      const books = yield* client.corpus.listBibleBooks({ query: {} });
      assert.deepStrictEqual(
        books.books.map((b) => b.book),
        ["Ps", "John"],
      );
      const chapters = yield* client.corpus.listBibleChapters({
        params: { book: "Ps" },
        query: {},
      });
      assert.deepStrictEqual(
        chapters.chapters.map((c) => c.chapter),
        [23],
      );
      const groups = yield* client.corpus.listWorkGroups({
        query: { source: "ccel" },
      });
      assert.deepStrictEqual(
        groups.groups.map((g) => g.key),
        ["author:Anselm of Canterbury", "author:Augustine of Hippo"],
      );

      const outline = yield* client.corpus.getWorkOutline({
        params: { source: "ccel", workId: "augustine/confessions" },
      });
      assert.strictEqual(outline.work.title, "Confessions");
      assert.strictEqual(outline.units[0]?.unitKey, "i.1");

      const unit = yield* client.corpus.readWorkUnit({
        params: {
          source: "sefaria",
          workId: "pirkei-avot",
          unitKey: "1.14",
        },
      });
      assert.strictEqual(unit.title, "Pirkei Avot 1.14");
      assert.strictEqual(unit.blocks[0]?.kind, "paragraph");
    }).pipe(Effect.provide(makeSeededTestLayer())),
  );

  it.effect(
    "returns 503 CorpusNotIndexedError on search when memory corpus is empty",
    () =>
      Effect.gen(function* () {
        const client = yield* makeClient;
        const err = yield* client.corpus
          .search({ payload: { query: "shepherd" } })
          .pipe(Effect.flip);
        assert.strictEqual(err._tag, "CorpusNotIndexedError");
        if (err._tag === "CorpusNotIndexedError") {
          assert.include(err.message, "task corpus:index");
        }
      }).pipe(Effect.provide(makeEmptyTestLayer())),
  );

  it.effect(
    "maps validation and not-found errors cleanly across corpus endpoints",
    () =>
      Effect.gen(function* () {
        const logs = makeLogCollector();
        const err = yield* Effect.gen(function* () {
          const client = yield* makeClient;

          const emptyQuery = yield* client.corpus
            .search({ payload: { query: "   " } })
            .pipe(Effect.flip);
          assert.strictEqual(emptyQuery._tag, "InvalidCorpusQueryError");
          if (emptyQuery._tag === "InvalidCorpusQueryError") {
            assert.strictEqual(emptyQuery.code, "empty_query");
          }

          const badUuid = yield* client.corpus
            .getPassage({ params: { passageId: "not-a-uuid" } })
            .pipe(Effect.flip);
          assert.strictEqual(badUuid._tag, "InvalidCorpusQueryError");

          const missingUuid = yield* client.corpus
            .getPassage({
              params: { passageId: "00000000-0000-4000-8000-000000000000" },
            })
            .pipe(Effect.flip);
          assert.strictEqual(missingUuid._tag, "CorpusItemNotFoundError");

          const badRef = yield* client.corpus
            .readScripture({ query: { ref: "NotABook 99:1" } })
            .pipe(Effect.flip);
          assert.strictEqual(badRef._tag, "InvalidScriptureRefError");

          const missingScripture = yield* client.corpus
            .readScripture({ query: { ref: "Gen.1.1" } })
            .pipe(Effect.flip);
          assert.strictEqual(missingScripture._tag, "CorpusItemNotFoundError");

          const missingWork = yield* client.corpus
            .getWorkOutline({
              params: { source: "ccel", workId: "unknown/work" },
            })
            .pipe(Effect.flip);
          assert.strictEqual(missingWork._tag, "CorpusItemNotFoundError");

          const missingUnit = yield* client.corpus
            .readWorkUnit({
              params: {
                source: "ccel",
                workId: "augustine/confessions",
                unitKey: "missing.unit",
              },
            })
            .pipe(Effect.flip);
          assert.strictEqual(missingUnit._tag, "CorpusItemNotFoundError");
          return missingUnit;
        }).pipe(
          Effect.provide(makeSeededTestLayer()),
          Effect.provide(logs.layer),
        );

        assert.strictEqual(err._tag, "CorpusItemNotFoundError");
        assert.deepStrictEqual(
          logs.entries.filter(
            (entry) =>
              Array.isArray(entry.message) &&
              entry.message[0] === "Corpus database error",
          ),
          [],
        );
      }),
  );

  it.effect(
    "maps CorpusDbError to ServiceUnavailable and CorpusEmbeddingError to CorpusNotIndexedError",
    () =>
      Effect.gen(function* () {
        const logs = makeLogCollector();
        const dbFailure = Effect.fail(
          new CorpusDbError({ message: "db down" }),
        );
        const failingService: CorpusServiceShape = {
          describeCorpus: () => dbFailure,
          findAuthors: () => dbFailure,
          searchPassages: () =>
            Effect.fail(
              new CorpusEmbeddingError({ message: "embeddings unavailable" }),
            ),
          getPassage: () => dbFailure,
          readScripture: () => dbFailure,
          listBibleBooks: () => dbFailure,
          listBibleChapters: () => dbFailure,
          listWorkGroups: () => dbFailure,
          listWorks: () => dbFailure,
          getWorkOutline: () => dbFailure,
          readWorkUnit: () => dbFailure,
        };
        const layer = makeCorpusTestLayer(
          Layer.succeed(CorpusService, CorpusService.of(failingService)),
        );

        yield* Effect.gen(function* () {
          const client = yield* makeClient;

          assert.strictEqual(
            (yield* client.corpus.sources().pipe(Effect.flip))._tag,
            "ServiceUnavailable",
          );
          assert.strictEqual(
            (yield* client.corpus.authors({ query: {} }).pipe(Effect.flip))
              ._tag,
            "ServiceUnavailable",
          );
          const embedErr = yield* client.corpus
            .search({ payload: { query: "grace", retrieval: "vector" } })
            .pipe(Effect.flip);
          assert.strictEqual(embedErr._tag, "CorpusNotIndexedError");
          if (embedErr._tag === "CorpusNotIndexedError") {
            assert.strictEqual(embedErr.message, "embeddings unavailable");
          }
          assert.strictEqual(
            (yield* client.corpus
              .getPassage({
                params: {
                  passageId: "00000000-0000-4000-8000-000000000000",
                },
              })
              .pipe(Effect.flip))._tag,
            "ServiceUnavailable",
          );
          assert.strictEqual(
            (yield* client.corpus
              .readScripture({ query: { ref: "Ps.23.1" } })
              .pipe(Effect.flip))._tag,
            "ServiceUnavailable",
          );
          assert.strictEqual(
            (yield* client.corpus
              .listBibleBooks({ query: {} })
              .pipe(Effect.flip))._tag,
            "ServiceUnavailable",
          );
          assert.strictEqual(
            (yield* client.corpus
              .listBibleChapters({ params: { book: "Ps" }, query: {} })
              .pipe(Effect.flip))._tag,
            "ServiceUnavailable",
          );
          assert.strictEqual(
            (yield* client.corpus
              .listWorkGroups({ query: { source: "ccel" } })
              .pipe(Effect.flip))._tag,
            "ServiceUnavailable",
          );
          assert.strictEqual(
            (yield* client.corpus.listWorks({ query: {} }).pipe(Effect.flip))
              ._tag,
            "ServiceUnavailable",
          );
          assert.strictEqual(
            (yield* client.corpus
              .getWorkOutline({
                params: { source: "ccel", workId: "augustine/confessions" },
              })
              .pipe(Effect.flip))._tag,
            "ServiceUnavailable",
          );
          assert.strictEqual(
            (yield* client.corpus
              .readWorkUnit({
                params: {
                  source: "ccel",
                  workId: "augustine/confessions",
                  unitKey: "i.1",
                },
              })
              .pipe(Effect.flip))._tag,
            "ServiceUnavailable",
          );
        }).pipe(Effect.provide(layer), Effect.provide(logs.layer));

        const dbWarnings = logs.entries.filter(
          (entry) =>
            entry.level === "Warn" &&
            Array.isArray(entry.message) &&
            entry.message[0] === "Corpus database error",
        );
        assert.strictEqual(dbWarnings.length, 10);
      }),
  );

  it.effect(
    "returns empty 200 (not 503) on search when corpus is indexed but query has no matches",
    () =>
      Effect.gen(function* () {
        const client = yield* makeClient;
        const res = yield* client.corpus.search({
          payload: { query: "nonexistenttokenxyz" },
        });
        assert.strictEqual(res.total, 0);
        assert.deepStrictEqual(res.hits, []);
      }).pipe(Effect.provide(makeSeededTestLayer())),
  );

  it.effect(
    "records handler and search span attributes and skips describeCorpus when hits exist",
    () =>
      Effect.gen(function* () {
        const spans = collectTracedSpans();
        let describeCalls = 0;
        const baseService = yield* CorpusService.pipe(
          Effect.provide(
            CorpusService.layerMemory(getPublicDomainMemorySeed()),
          ),
        );
        const spyService: CorpusServiceShape = {
          ...baseService,
          describeCorpus: () => {
            describeCalls += 1;
            return baseService.describeCorpus();
          },
        };
        const layer = makeCorpusTestLayer(
          Layer.succeed(CorpusService, CorpusService.of(spyService)),
        ).pipe(Layer.provide(spans.layer));

        const res = yield* Effect.gen(function* () {
          const client = yield* makeClient;
          return yield* client.corpus.search({
            payload: { query: "restless" },
          });
        }).pipe(Effect.provide(layer), Effect.provide(spans.layer));

        assert.strictEqual(res.total, 1);
        assert.strictEqual(describeCalls, 0);
        assert.isTrue(spans.spans.some((s) => s.name === "CorpusApiHandlers"));
        const searchSpan = spans.spans.find(
          (s) => s.name === "CorpusApiHandlers.search",
        );
        assert.isDefined(searchSpan);
        const attrs = Object.fromEntries(
          searchSpan?.attributes.entries() ?? [],
        );
        assert.strictEqual(attrs["tuke.corpus.query"], "restless");
        assert.strictEqual(
          attrs["tuke.corpus.retrieval_used"],
          res.retrievalUsed,
        );
        assert.strictEqual(attrs["tuke.corpus.hit_count"], 1);
      }),
  );

  it.effect(
    "normalizes translations and omits optional translations and query keys when absent",
    () =>
      Effect.gen(function* () {
        const scriptureReqs: Array<Record<string, unknown>> = [];
        const listWorkReqs: Array<Record<string, unknown>> = [];
        const baseService = yield* CorpusService.pipe(
          Effect.provide(
            CorpusService.layerMemory(getPublicDomainMemorySeed()),
          ),
        );
        const spyService: CorpusServiceShape = {
          ...baseService,
          readScripture: (req) => {
            scriptureReqs.push({ ...req });
            return baseService.readScripture(req);
          },
          listWorks: (req) => {
            listWorkReqs.push({ ...req });
            return baseService.listWorks(req);
          },
        };
        const layer = makeCorpusTestLayer(
          Layer.succeed(CorpusService, CorpusService.of(spyService)),
        );

        yield* Effect.gen(function* () {
          const client = yield* makeClient;
          yield* client.corpus.readScripture({ query: { ref: "Ps.23.1" } });
          yield* client.corpus.readScripture({
            query: { ref: "Ps.23.1", translations: "" },
          });
          yield* client.corpus.readScripture({
            query: { ref: "Ps.23.1", translations: " , , " },
          });
          yield* client.corpus.readScripture({
            query: { ref: "Ps.23.1", translations: " KJV , , WEB " },
          });
          yield* client.corpus.listWorks({ query: {} });
          yield* client.corpus.listWorks({ query: { q: "confessions" } });
        }).pipe(Effect.provide(layer));

        assert.strictEqual(scriptureReqs.length, 4);
        assert.isFalse("translations" in (scriptureReqs[0] ?? {}));
        assert.isFalse("translations" in (scriptureReqs[1] ?? {}));
        assert.isFalse("translations" in (scriptureReqs[2] ?? {}));
        assert.isTrue("translations" in (scriptureReqs[3] ?? {}));
        assert.deepStrictEqual(scriptureReqs[3]?.translations, ["KJV", "WEB"]);

        assert.strictEqual(listWorkReqs.length, 2);
        assert.isFalse("query" in (listWorkReqs[0] ?? {}));
        assert.strictEqual(listWorkReqs[1]?.query, "confessions");
      }),
  );
});

describe("seedTwinCorpusIfConfigured", () => {
  const SEEDED_MESSAGE =
    "Seeded public-domain twin corpus fixture into empty database.";

  it.effect(
    "seeds an empty DB and logs info when ASSISTANT_PROVIDER is twin",
    () =>
      Effect.gen(function* () {
        const logs = makeLogCollector();
        const spans = collectTracedSpans();
        const fakeSql = makeSeedFakeSql();

        yield* seedTwinCorpusIfConfigured.pipe(
          Effect.provide(fakeSql.layer),
          Effect.provide(
            makeEnvLayer({
              ASSISTANT_PROVIDER: "twin",
              DEFAULT_ASSISTANT_PROVIDER: "together",
            }),
          ),
          Effect.provide(logs.layer),
          Effect.provide(spans.layer),
        );

        assert.isTrue(
          spans.spans.some((s) => s.name === "resolveAssistantProvider"),
        );
        assert.isTrue(
          fakeSql.queries.some((q) =>
            q.sql.includes("INSERT INTO corpus_documents"),
          ),
        );
        assert.strictEqual(logs.matching(SEEDED_MESSAGE, "Info").length, 1);
      }),
  );

  it.effect(
    "falls back to DEFAULT_ASSISTANT_PROVIDER when ASSISTANT_PROVIDER is blank",
    () =>
      Effect.gen(function* () {
        const logs = makeLogCollector();
        const fakeSql = makeSeedFakeSql();

        yield* seedTwinCorpusIfConfigured.pipe(
          Effect.provide(fakeSql.layer),
          Effect.provide(
            makeEnvLayer({
              ASSISTANT_PROVIDER: "   ",
              DEFAULT_ASSISTANT_PROVIDER: "twin",
            }),
          ),
          Effect.provide(logs.layer),
        );

        assert.isTrue(
          fakeSql.queries.some((q) =>
            q.sql.includes("INSERT INTO corpus_documents"),
          ),
        );
      }),
  );

  it.effect(
    "skips logging seeded info when ASSISTANT_PROVIDER is twin and DB is non-empty",
    () =>
      Effect.gen(function* () {
        const logs = makeLogCollector();
        const fakeSql = makeSeedFakeSql({ countRows: [{ count: 5 }] });

        yield* seedTwinCorpusIfConfigured.pipe(
          Effect.provide(fakeSql.layer),
          Effect.provide(makeEnvLayer({ ASSISTANT_PROVIDER: "twin" })),
          Effect.provide(logs.layer),
        );

        assert.isFalse(
          fakeSql.queries.some((q) =>
            q.sql.includes("INSERT INTO corpus_documents"),
          ),
        );
        assert.strictEqual(logs.matching(SEEDED_MESSAGE).length, 0);
      }),
  );

  it.effect(
    "logs warning and succeeds when ASSISTANT_PROVIDER is twin and SQL fails",
    () =>
      Effect.gen(function* () {
        const logs = makeLogCollector();
        const fakeSql = makeFakeSqlLayer(() =>
          Effect.fail(makeConnectionError("db down")),
        );

        yield* seedTwinCorpusIfConfigured.pipe(
          Effect.provide(fakeSql.layer),
          Effect.provide(makeEnvLayer({ ASSISTANT_PROVIDER: "twin" })),
          Effect.provide(logs.layer),
        );

        assert.strictEqual(
          logs.matching("Twin corpus seed skipped", "Warn").length,
          1,
        );
      }),
  );

  it.effect(
    "skips seeding without touching SQL when ASSISTANT_PROVIDER is together",
    () =>
      Effect.gen(function* () {
        const fakeSql = makeSeedFakeSql();

        yield* seedTwinCorpusIfConfigured.pipe(
          Effect.provide(fakeSql.layer),
          Effect.provide(
            makeEnvLayer({
              ASSISTANT_PROVIDER: "together",
              DEFAULT_ASSISTANT_PROVIDER: "twin",
            }),
          ),
        );

        assert.deepStrictEqual(fakeSql.queries, []);
      }),
  );
});

describe("MemoryCorpusSeed type compatibility check", () => {
  it("satisfies MemoryCorpusSeed", () => {
    const seed: MemoryCorpusSeed = getPublicDomainMemorySeed();
    assert.isAbove(seed.documents.length, 0);
  });
});
