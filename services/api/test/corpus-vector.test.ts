import { assert, describe, it } from "@effect/vitest";
import { Cause, Effect, Exit, Layer } from "effect";
import { SqlClient, SqlError } from "effect/sql";
import { TestClock } from "effect/testing";
import {
  CorpusEmbedder,
  type CorpusEmbedderService,
  DEFAULT_EMBEDDING_PROFILE,
  type EmbeddingProfile,
  formatQueryForEmbedding,
} from "../src/corpus/embedding.ts";
import { CorpusDbError, CorpusEmbeddingError } from "../src/corpus/errors.ts";
import {
  type EmbedReport,
  EXACT_BELOW,
  embedPassages,
  ensureHnswIndex,
  formatVector,
  HNSW_DEFAULT_CANDIDATES,
  HNSW_DEFAULT_EF_SEARCH,
  hasProfileEmbeddings,
  hnswIndexName,
  importEmbeddingsFromPostgres,
  pruneOrphanEmbeddings,
  resolveVectorSchema,
  SNIPPET_CHARS,
  truncateVectorSnippet,
  vectorSearch,
} from "../src/corpus/vector.ts";
import {
  makeFakeSqlLayer,
  type QueryHandler,
  type RecordedQuery,
} from "./helpers/fake-sql.ts";

const TEST_PROFILE: EmbeddingProfile = {
  key: "Qwen3-Test/4B",
  togetherModel: "test/embed-4d",
  dims: 4,
  indexDims: 2,
  rerankDims: 4,
  queryInstruction: "Find passages",
};

const ALL_SCOPES = [
  { storedSource: "ccel" as const, documentIds: null, excludeEditorial: false },
  {
    storedSource: "biblegateway" as const,
    documentIds: null,
    excludeEditorial: false,
  },
  {
    storedSource: "sefaria" as const,
    documentIds: null,
    excludeEditorial: false,
  },
  {
    storedSource: "pseudepigrapha" as const,
    documentIds: null,
    excludeEditorial: false,
  },
];

function makeSqlError(
  message: string,
  cause?: unknown,
  useConnection = false,
): SqlError.SqlError {
  return new SqlError.SqlError({
    reason: useConnection
      ? new SqlError.ConnectionError({
          message,
          cause: cause ?? new Error(message),
        })
      : new SqlError.UnknownError({
          message,
          cause: cause ?? new Error(message),
        }),
  });
}

function makeSqlClient(handler: QueryHandler) {
  const { layer, queries } = makeFakeSqlLayer(handler);
  return SqlClient.SqlClient.pipe(
    Effect.provide(layer),
    Effect.map((client) => ({ client, layer, queries })),
  );
}

function makeEmbedder(
  handler: (
    texts: ReadonlyArray<string>,
  ) => Effect.Effect<
    ReadonlyArray<ReadonlyArray<number>>,
    CorpusEmbeddingError
  >,
  profile: EmbeddingProfile = TEST_PROFILE,
): {
  readonly service: CorpusEmbedderService;
  readonly calls: Array<ReadonlyArray<string>>;
} {
  const calls: Array<ReadonlyArray<string>> = [];
  const service: CorpusEmbedderService = {
    profile,
    embed: (texts) => {
      calls.push(texts);
      return handler(texts);
    },
  };
  return { service, calls };
}

function runWithSql<A, E>(
  effect: Effect.Effect<A, E, SqlClient.SqlClient>,
  layer: Layer.Layer<SqlClient.SqlClient>,
) {
  return effect.pipe(Effect.provide(layer));
}

function isTxControl(sql: string): boolean {
  return sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK";
}

function makeRoutedHandler(
  routes: ReadonlyArray<readonly [match: string, handler: QueryHandler]>,
  fallback: QueryHandler = (sql) =>
    Effect.fail(makeSqlError(`Unexpected SQL: ${sql}`)),
): QueryHandler {
  return (sql, params) => {
    if (isTxControl(sql)) return Effect.succeed([]);
    const found = routes.find(([match]) => sql.includes(match));
    return found ? found[1](sql, params) : fallback(sql, params);
  };
}

function makeEmbedPassagesHandler(options: {
  readonly schema?: string;
  readonly counts?: ReadonlyArray<unknown>;
  readonly onSelect: QueryHandler;
  readonly onFallback: QueryHandler;
}): QueryHandler {
  return makeRoutedHandler(
    [
      [
        "extname = 'vector'",
        () => Effect.succeed([{ nspname: options.schema ?? "public" }]),
      ],
      [
        "COUNT(e.passage_uuid)",
        () => Effect.succeed(options.counts ?? [{ embedded: "0", total: "1" }]),
      ],
      ["NOT EXISTS", options.onSelect],
    ],
    options.onFallback,
  );
}

function makeHnswReadyHandler(options: {
  readonly schema?: string;
  readonly indexRows?: ReadonlyArray<unknown>;
  readonly onFallback: QueryHandler;
}): QueryHandler {
  return makeRoutedHandler(
    [
      ["pg_indexes", () => Effect.succeed(options.indexRows ?? [])],
      [
        "extname = 'vector'",
        () => Effect.succeed([{ nspname: options.schema ?? "ext" }]),
      ],
    ],
    options.onFallback,
  );
}

function passageRow(
  id: number,
  uuid: string,
  source = "ccel",
  overrides: Record<string, unknown> = {},
) {
  return {
    id: String(id),
    uuid,
    source,
    title: "Confessions",
    label: "Book 1",
    collection: "WEB",
    section_path: ["Book I", "Ch 1"],
    kind: "text",
    body: `Passage body ${id}`,
    ...overrides,
  };
}

function candidateRow(uuid: string, body: unknown = "Short body", score = 0.9) {
  return {
    uuid,
    source: "ccel",
    kind: "text",
    external_id: "augustine/confess",
    title: "Confessions",
    author_id: "augustine",
    author_name: "Augustine",
    credit: "single",
    era: "300-600",
    traditions: ["early-church"],
    collection: "",
    collection_name: "",
    section_path: ["Book I"],
    unit_key: "book1",
    ref: null,
    label: "",
    editorial: false,
    body,
    fingerprint: null,
    score,
  };
}

function extractSqls(queries: ReadonlyArray<RecordedQuery>): string[] {
  return queries.map((q) => q.sql);
}

describe("corpus/vector pure helpers", () => {
  it("exports expected constants", () => {
    assert.strictEqual(EXACT_BELOW, 150_000);
    assert.strictEqual(SNIPPET_CHARS, 300);
    assert.strictEqual(HNSW_DEFAULT_CANDIDATES, 200);
    assert.strictEqual(HNSW_DEFAULT_EF_SEARCH, 200);
  });

  it("formatVector formats numbers to 5 significant digits", () => {
    assert.strictEqual(formatVector([]), "[]");
    assert.strictEqual(
      formatVector([0.1234567, -1.5, 0, 123456]),
      "[0.12346,-1.5,0,123460]",
    );
  });

  it("hnswIndexName lowercases, sanitizes non-alphanumerics, and appends indexDims", () => {
    assert.strictEqual(
      hnswIndexName(TEST_PROFILE),
      "corpus_embeddings_hnsw_qwen3_test_4b_2",
    );
    assert.strictEqual(
      hnswIndexName({ ...TEST_PROFILE, key: "qwen3-4b", indexDims: 768 }),
      "corpus_embeddings_hnsw_qwen3_4b_768",
    );
  });

  it("truncateVectorSnippet handles short, word-boundary, no-space, leading-space, and default length", () => {
    assert.strictEqual(truncateVectorSnippet("hello", 5), "hello");
    assert.strictEqual(
      truncateVectorSnippet("hello world foo", 8),
      "hello\u2026",
    );
    assert.strictEqual(truncateVectorSnippet("hello world", 6), "hello\u2026");
    assert.strictEqual(truncateVectorSnippet("abcdefghij", 5), "abcde\u2026");
    assert.strictEqual(truncateVectorSnippet("   abcdef", 6), "   abc\u2026");

    const exact300 = "a".repeat(300);
    assert.strictEqual(truncateVectorSnippet(exact300), exact300);
    const over300 = `${"word ".repeat(65)}end`;
    const truncated = truncateVectorSnippet(over300);
    assert.isTrue(truncated.endsWith("\u2026"));
    assert.isTrue(truncated.length <= 301);
    assert.isFalse(truncated.endsWith(" \u2026"));
  });
});

describe("resolveVectorSchema", () => {
  it.effect("returns valid pgvector extension schema name", () =>
    Effect.gen(function* () {
      const { client } = yield* makeSqlClient((sql) => {
        assert.include(sql, "extname = 'vector'");
        return Effect.succeed([{ nspname: "ext_vector_1" }]);
      });
      const schema = yield* resolveVectorSchema(client);
      assert.strictEqual(schema, "ext_vector_1");
    }),
  );

  it.effect(
    "fails with CorpusDbError when extension row is missing or schema is invalid",
    () =>
      Effect.gen(function* () {
        for (const rows of [
          [],
          [{ nspname: null }],
          [{ nspname: "1bad" }],
          [{ nspname: "public; DROP TABLE x" }],
        ]) {
          const { client } = yield* makeSqlClient(() => Effect.succeed(rows));
          const err = yield* Effect.flip(resolveVectorSchema(client));
          assert.instanceOf(err, CorpusDbError);
          assert.include(err.message, "missing or invalid");
        }

        const { client: errClient } = yield* makeSqlClient(() =>
          Effect.fail(makeSqlError("boom")),
        );
        const err = yield* Effect.flip(resolveVectorSchema(errClient));
        assert.instanceOf(err, CorpusDbError);
        assert.include(err.message, "resolve pgvector");
      }),
  );
});

describe("hasProfileEmbeddings", () => {
  it.effect(
    "returns true when present, false when empty or undefined table, and propagates other errors",
    () =>
      Effect.gen(function* () {
        const present = yield* makeSqlClient((sql, params) => {
          assert.strictEqual(
            sql,
            "SELECT 1 FROM corpus_embeddings WHERE profile = $1 LIMIT 1",
          );
          assert.deepStrictEqual(params, ["qwen3-4b"]);
          return Effect.succeed([{ "?column?": 1 }]);
        });
        assert.strictEqual(
          yield* hasProfileEmbeddings(present.client, "qwen3-4b"),
          true,
        );

        const empty = yield* makeSqlClient(() => Effect.succeed([]));
        assert.strictEqual(
          yield* hasProfileEmbeddings(empty.client, "qwen3-4b"),
          false,
        );

        const code42P01 = yield* makeSqlClient(() =>
          Effect.fail(makeSqlError("missing", { code: "42P01" })),
        );
        assert.strictEqual(
          yield* hasProfileEmbeddings(code42P01.client, "qwen3-4b"),
          false,
        );

        const messageDoesNotExist = yield* makeSqlClient(() =>
          Effect.fail(
            makeSqlError("wrapper", {
              cause: { message: 'relation "corpus_embeddings" does not exist' },
            }),
          ),
        );
        assert.strictEqual(
          yield* hasProfileEmbeddings(messageDoesNotExist.client, "qwen3-4b"),
          false,
        );

        const deepCause = yield* makeSqlClient(() =>
          Effect.fail(
            makeSqlError("wrapper", {
              cause: { cause: { code: "42P01" } },
            }),
          ),
        );
        assert.strictEqual(
          yield* hasProfileEmbeddings(deepCause.client, "qwen3-4b"),
          false,
        );

        const tooDeepCause = yield* makeSqlClient(() =>
          Effect.fail(
            makeSqlError("wrapper", {
              cause: {
                cause: { cause: { code: "42P01" } },
              },
            }),
          ),
        );
        const deepErr = yield* Effect.flip(
          hasProfileEmbeddings(tooDeepCause.client, "qwen3-4b"),
        );
        assert.instanceOf(deepErr, CorpusDbError);

        const nonErrorCause = yield* makeSqlClient(() =>
          Effect.fail(makeSqlError("plain", "string-cause")),
        );
        const plainErr = yield* Effect.flip(
          hasProfileEmbeddings(nonErrorCause.client, "qwen3-4b"),
        );
        assert.instanceOf(plainErr, CorpusDbError);

        const connErr = yield* makeSqlClient(() =>
          Effect.fail(
            makeSqlError("connection refused", { code: "08006" }, true),
          ),
        );
        const err = yield* Effect.flip(
          hasProfileEmbeddings(connErr.client, "qwen3-4b"),
        );
        assert.instanceOf(err, CorpusDbError);
        assert.include(err.message, "availability");
      }),
  );
});

describe("embedPassages", () => {
  it.effect(
    "embeds batches with keyset resume, formats passages, reports progress, and tracks elapsed seconds",
    () =>
      Effect.gen(function* () {
        const batches = [
          [
            passageRow(
              10,
              "00000000-0000-0000-0000-000000000010",
              "biblegateway",
              {
                label: "Psalm 23:1",
                collection: "WEB",
                section_path: ["Psalms", "Shepherd"],
                body: "The Lord is my shepherd.",
              },
            ),
            passageRow(12, "00000000-0000-0000-0000-000000000012", "sefaria", {
              label: "Berakhot 2a",
              kind: "note",
              section_path: null,
              body: "Footnote text.",
            }),
          ],
          [
            passageRow(15, "00000000-0000-0000-0000-000000000015", "ccel", {
              section_path: null,
              body: "Restless heart.",
            }),
          ],
          [],
        ];
        let selectIdx = 0;
        const { layer: sqlLayer, queries } = makeFakeSqlLayer(
          makeEmbedPassagesHandler({
            counts: [{ embedded: "5", total: "8" }],
            onSelect: () => {
              const rows = batches[selectIdx] ?? [];
              selectIdx += 1;
              return Effect.succeed(rows);
            },
            onFallback: (sql) =>
              sql.includes("INSERT INTO corpus_embeddings")
                ? Effect.succeed([])
                : Effect.fail(makeSqlError(`Unexpected SQL: ${sql}`)),
          }),
        );

        const embedder = makeEmbedder((texts) =>
          TestClock.adjust("1500 millis").pipe(
            Effect.as(texts.map((_, i) => [i + 0.1, 0.2, 0.3, 0.4])),
          ),
        );
        const reports: EmbedReport[] = [];
        const final = yield* TestClock.adjust("1000 millis").pipe(
          Effect.andThen(
            embedPassages({
              batchSize: 2,
              onProgress: (r) => reports.push(r),
            }),
          ),
          Effect.provide(
            Layer.merge(
              sqlLayer,
              Layer.succeed(CorpusEmbedder, embedder.service),
            ),
          ),
        );

        assert.strictEqual(final.profile, TEST_PROFILE.key);
        assert.strictEqual(final.embedded, 3);
        assert.strictEqual(final.remaining, 0);
        assert.strictEqual(final.seconds, 3);
        assert.strictEqual(reports.length, 2);
        assert.deepStrictEqual(reports[0], {
          profile: TEST_PROFILE.key,
          embedded: 2,
          remaining: 1,
          seconds: 1.5,
        });
        assert.deepStrictEqual(reports[1], {
          profile: TEST_PROFILE.key,
          embedded: 3,
          remaining: 0,
          seconds: 3,
        });

        assert.deepStrictEqual(embedder.calls[0], [
          "Psalm 23:1 (WEB) \u203a Shepherd\n\nThe Lord is my shepherd.",
          "Berakhot 2a (footnote)\n\nFootnote text.",
        ]);
        assert.deepStrictEqual(embedder.calls[1], [
          "Confessions\n\nRestless heart.",
        ]);

        const countQ = queries.find((q) =>
          q.sql.includes("COUNT(e.passage_uuid)"),
        );
        assert.isFalse(countQ?.sql.includes("WHERE p.source"));
        assert.isFalse(countQ?.sql.includes("Stryker"));
        assert.deepStrictEqual(countQ?.params, [TEST_PROFILE.key]);

        const selects = queries.filter((q) => q.sql.includes("NOT EXISTS"));
        assert.isFalse(selects[0]?.sql.includes("AND p.source"));
        assert.isFalse(selects[0]?.sql.includes("Stryker"));
        assert.include(selects[0]?.sql ?? "", "LIMIT $3");
        assert.deepStrictEqual(selects[0]?.params, [TEST_PROFILE.key, 0, 2]);
        assert.deepStrictEqual(selects[1]?.params, [TEST_PROFILE.key, 12, 2]);
        assert.deepStrictEqual(selects[2]?.params, [TEST_PROFILE.key, 15, 2]);

        const inserts = queries.filter((q) =>
          q.sql.includes("INSERT INTO corpus_embeddings"),
        );
        assert.strictEqual(inserts.length, 2);
        assert.include(inserts[0]?.sql ?? "", "v.emb::public.halfvec");
        assert.deepStrictEqual(inserts[0]?.params, [
          TEST_PROFILE.key,
          [
            "00000000-0000-0000-0000-000000000010",
            "00000000-0000-0000-0000-000000000012",
          ],
          ["[0.1,0.2,0.3,0.4]", "[1.1,0.2,0.3,0.4]"],
        ]);
        assert.isTrue(extractSqls(queries).includes("BEGIN"));
        assert.isTrue(extractSqls(queries).includes("COMMIT"));
      }),
  );

  it.effect(
    "applies source filter, respects limit cap and limit=0, and handles empty tables",
    () =>
      Effect.gen(function* () {
        const { layer: sqlLayer, queries } = makeFakeSqlLayer((sql) => {
          if (isTxControl(sql)) return Effect.succeed([]);
          if (sql.includes("extname = 'vector'")) {
            return Effect.succeed([{ nspname: "vec" }]);
          }
          if (sql.includes("COUNT(e.passage_uuid)")) {
            return Effect.succeed([{ embedded: "0", total: "10" }]);
          }
          if (sql.includes("NOT EXISTS")) {
            return Effect.succeed([
              passageRow(
                1,
                "00000000-0000-0000-0000-000000000001",
                "biblegateway",
              ),
            ]);
          }
          return Effect.succeed([]);
        });
        const embedder = makeEmbedder((texts) =>
          Effect.succeed(texts.map(() => [1, 0, 0, 0])),
        );

        const report = yield* embedPassages({
          source: "bible",
          limit: 2,
          batchSize: 2,
        }).pipe(
          Effect.provide(
            Layer.merge(
              sqlLayer,
              Layer.succeed(CorpusEmbedder, embedder.service),
            ),
          ),
        );
        assert.strictEqual(report.embedded, 2);
        assert.strictEqual(report.remaining, 8);
        const countQuery = queries.find((q) =>
          q.sql.includes("COUNT(e.passage_uuid)"),
        );
        assert.include(countQuery?.sql ?? "", "WHERE p.source = $2");
        assert.deepStrictEqual(countQuery?.params, [
          TEST_PROFILE.key,
          "biblegateway",
        ]);
        const selectQueries = queries.filter((q) =>
          q.sql.includes("NOT EXISTS"),
        );
        assert.include(selectQueries[0]?.sql ?? "", "AND p.source = $3");
        assert.include(selectQueries[0]?.sql ?? "", "LIMIT $4");
        assert.deepStrictEqual(selectQueries[0]?.params, [
          TEST_PROFILE.key,
          0,
          "biblegateway",
          2,
        ]);
        assert.deepStrictEqual(selectQueries[1]?.params, [
          TEST_PROFILE.key,
          1,
          "biblegateway",
          1,
        ]);

        const zeroCalls = makeEmbedder(() =>
          Effect.fail(new CorpusEmbeddingError({ message: "should not call" })),
        );
        const zeroReport = yield* embedPassages({ limit: 0 }).pipe(
          Effect.provide(
            Layer.merge(
              sqlLayer,
              Layer.succeed(CorpusEmbedder, zeroCalls.service),
            ),
          ),
        );
        assert.strictEqual(zeroReport.embedded, 0);
        assert.strictEqual(zeroReport.remaining, 10);
        assert.strictEqual(zeroCalls.calls.length, 0);
      }),
  );

  it.effect(
    "uses default batchSize=32, returns early on empty selection, and validates args/errors",
    () =>
      Effect.gen(function* () {
        const { layer: emptySql, queries } = makeFakeSqlLayer((sql) => {
          if (sql.includes("extname = 'vector'")) {
            return Effect.succeed([{ nspname: "public" }]);
          }
          if (sql.includes("COUNT(e.passage_uuid)")) {
            return Effect.succeed([]);
          }
          return Effect.succeed([]);
        });
        const embedder = makeEmbedder(() =>
          Effect.fail(new CorpusEmbeddingError({ message: "nope" })),
        );
        const layer = Layer.merge(
          emptySql,
          Layer.succeed(CorpusEmbedder, embedder.service),
        );

        const emptyReport = yield* embedPassages().pipe(Effect.provide(layer));
        assert.strictEqual(emptyReport.embedded, 0);
        assert.strictEqual(emptyReport.remaining, 0);
        const sel = queries.find((q) => q.sql.includes("NOT EXISTS"));
        assert.deepStrictEqual(sel?.params, [TEST_PROFILE.key, 0, 32]);

        for (const badBatch of [0, -1, 1.5]) {
          const err = yield* Effect.flip(
            embedPassages({ batchSize: badBatch }).pipe(Effect.provide(layer)),
          );
          assert.instanceOf(err, CorpusDbError);
          assert.include(err.message, "batchSize");
        }
        for (const badLimit of [-1, 1.5]) {
          const err = yield* Effect.flip(
            embedPassages({ limit: badLimit }).pipe(Effect.provide(layer)),
          );
          assert.instanceOf(err, CorpusDbError);
          assert.include(err.message, "limit");
        }

        const { layer: oneRowSql } = makeFakeSqlLayer(
          makeEmbedPassagesHandler({
            onSelect: () =>
              Effect.succeed([
                passageRow(1, "00000000-0000-0000-0000-000000000001"),
              ]),
            onFallback: () => Effect.fail(makeSqlError("insert failed")),
          }),
        );
        const mismatchEmbedder = makeEmbedder(() => Effect.succeed([]));
        const mismatchErr = yield* Effect.flip(
          embedPassages().pipe(
            Effect.provide(
              Layer.merge(
                oneRowSql,
                Layer.succeed(CorpusEmbedder, mismatchEmbedder.service),
              ),
            ),
          ),
        );
        assert.instanceOf(mismatchErr, CorpusEmbeddingError);
        assert.include(mismatchErr.message, "Expected 1 embedding");

        const okEmbedder = makeEmbedder(() => Effect.succeed([[1, 2, 3, 4]]));
        const writeErr = yield* Effect.flip(
          embedPassages().pipe(
            Effect.provide(
              Layer.merge(
                oneRowSql,
                Layer.succeed(CorpusEmbedder, okEmbedder.service),
              ),
            ),
          ),
        );
        assert.instanceOf(writeErr, CorpusDbError);
        assert.include(writeErr.message, "write passage embeddings");
      }),
  );
});

describe("ensureHnswIndex", () => {
  it.effect(
    "returns false if index already exists and validates memory, profile key, and indexDims",
    () =>
      Effect.gen(function* () {
        const validProfile: EmbeddingProfile = {
          ...TEST_PROFILE,
          key: "qwen3-test-4b",
        };
        const { layer, queries } = makeFakeSqlLayer(() =>
          Effect.succeed([{ "?column?": 1 }]),
        );
        const created = yield* runWithSql(ensureHnswIndex(validProfile), layer);
        assert.strictEqual(created, false);
        assert.strictEqual(queries.length, 1);
        assert.deepStrictEqual(queries[0]?.params, [
          hnswIndexName(validProfile),
        ]);

        for (const badMem of [
          "",
          "2gb",
          "2TB",
          "bad2GB",
          "2GB; DROP TABLE x",
        ]) {
          const err = yield* Effect.flip(
            runWithSql(
              ensureHnswIndex(validProfile, { memory: badMem }),
              layer,
            ),
          );
          assert.instanceOf(err, CorpusDbError);
          assert.include(err.message, "maintenance_work_mem");
        }

        for (const badKey of [
          "",
          "bad key",
          "Qwen3-Test/4B",
          "qwen3'; DROP TABLE x;--",
        ]) {
          const err = yield* Effect.flip(
            runWithSql(
              ensureHnswIndex({ ...validProfile, key: badKey }),
              layer,
            ),
          );
          assert.instanceOf(err, CorpusDbError);
          assert.include(err.message, "profile key");
        }

        const dimsErr = yield* Effect.flip(
          runWithSql(ensureHnswIndex({ ...validProfile, indexDims: 0 }), layer),
        );
        assert.instanceOf(dimsErr, CorpusDbError);
        assert.include(dimsErr.message, "indexDims");
      }),
  );

  it.effect(
    "creates HNSW index inside transaction with SET LOCAL statements and wraps build failures",
    () =>
      Effect.gen(function* () {
        const profile: EmbeddingProfile = {
          ...TEST_PROFILE,
          key: "qwen3-4b",
          indexDims: 768,
        };
        const { layer, queries } = makeFakeSqlLayer(
          makeHnswReadyHandler({
            onFallback: () => Effect.succeed([]),
          }),
        );
        const created = yield* runWithSql(
          ensureHnswIndex(profile, { memory: "512MB" }),
          layer,
        );
        assert.strictEqual(created, true);
        const sqls = extractSqls(queries);
        assert.deepStrictEqual(sqls.slice(2), [
          "BEGIN",
          "SET LOCAL maintenance_work_mem = '512MB'",
          "SET LOCAL max_parallel_maintenance_workers = 0",
          "CREATE INDEX corpus_embeddings_hnsw_qwen3_4b_768 ON corpus_embeddings USING hnsw ((ext.subvector(embedding, 1, 768)::ext.halfvec(768)) ext.halfvec_cosine_ops) WHERE profile = 'qwen3-4b'",
          "COMMIT",
        ]);

        const { layer: failLayer } = makeFakeSqlLayer(
          makeHnswReadyHandler({
            onFallback: (sql) =>
              sql.includes("CREATE INDEX")
                ? Effect.fail(makeSqlError("disk full"))
                : Effect.succeed([]),
          }),
        );
        const err = yield* Effect.flip(
          runWithSql(ensureHnswIndex(profile), failLayer),
        );
        assert.instanceOf(err, CorpusDbError);
        assert.include(err.message, "build HNSW index");
      }),
  );
});

describe("pruneOrphanEmbeddings", () => {
  it.effect(
    "returns deleted count, defaults to 0 on empty result, and wraps failures",
    () =>
      Effect.gen(function* () {
        const { layer, queries } = makeFakeSqlLayer(() =>
          Effect.succeed([{ count: "7" }]),
        );
        const count = yield* runWithSql(
          pruneOrphanEmbeddings("qwen3-4b"),
          layer,
        );
        assert.strictEqual(count, 7);
        assert.deepStrictEqual(queries[0]?.params, ["qwen3-4b"]);
        assert.include(queries[0]?.sql ?? "", "DELETE FROM corpus_embeddings");

        const { layer: emptyLayer } = makeFakeSqlLayer(() =>
          Effect.succeed([]),
        );
        assert.strictEqual(
          yield* runWithSql(pruneOrphanEmbeddings("qwen3-4b"), emptyLayer),
          0,
        );

        const { layer: failLayer } = makeFakeSqlLayer(() =>
          Effect.fail(makeSqlError("deadlock")),
        );
        const err = yield* Effect.flip(
          runWithSql(pruneOrphanEmbeddings("qwen3-4b"), failLayer),
        );
        assert.instanceOf(err, CorpusDbError);
        assert.include(err.message, "prune orphan");
      }),
  );
});

describe("importEmbeddingsFromPostgres", () => {
  it.effect(
    "prefers search_embeddings, loops keyset batches, and handles partial termination",
    () =>
      Effect.gen(function* () {
        const sourceBatches = [
          [
            { uuid: "00000000-0000-0000-0000-000000000001", emb: "[1,2]" },
            { uuid: "00000000-0000-0000-0000-000000000002", emb: "[3,4]" },
          ],
          [{ uuid: "00000000-0000-0000-0000-000000000003", emb: "[5,6]" }],
        ];
        let batchIdx = 0;
        const source = yield* makeSqlClient((sql) => {
          if (sql.includes("to_regclass")) {
            return Effect.succeed([
              { legacy: "search_embeddings", current: "corpus_embeddings" },
            ]);
          }
          const rows = sourceBatches[batchIdx] ?? [];
          batchIdx += 1;
          return Effect.succeed(rows);
        });

        const insertCounts = [{ count: "1" }, { count: "1" }];
        let insertIdx = 0;
        const target = makeFakeSqlLayer((sql) => {
          if (sql.includes("extname = 'vector'")) {
            return Effect.succeed([{ nspname: "vec" }]);
          }
          const row = insertCounts[insertIdx];
          insertIdx += 1;
          return Effect.succeed(row ? [row] : []);
        });

        const result = yield* runWithSql(
          importEmbeddingsFromPostgres({
            fromUrl: "postgres://ignored",
            batchSize: 2,
            sourceSql: source.client,
          }),
          target.layer,
        );
        assert.deepStrictEqual(result, { imported: 2, scanned: 3 });

        const readQueries = source.queries.filter((q) =>
          q.sql.includes("FROM search_embeddings"),
        );
        assert.strictEqual(readQueries.length, 2);
        assert.deepStrictEqual(readQueries[0]?.params, [
          DEFAULT_EMBEDDING_PROFILE,
          "00000000-0000-0000-0000-000000000000",
          2,
        ]);
        assert.deepStrictEqual(readQueries[1]?.params, [
          DEFAULT_EMBEDDING_PROFILE,
          "00000000-0000-0000-0000-000000000002",
          2,
        ]);
        const inserts = target.queries.filter((q) =>
          q.sql.includes("INSERT INTO corpus_embeddings"),
        );
        assert.include(inserts[0]?.sql ?? "", "v.emb::vec.halfvec");
        assert.include(inserts[0]?.sql ?? "", "JOIN corpus_passages p");
        assert.deepStrictEqual(inserts[0]?.params, [
          DEFAULT_EMBEDDING_PROFILE,
          [
            "00000000-0000-0000-0000-000000000001",
            "00000000-0000-0000-0000-000000000002",
          ],
          ["[1,2]", "[3,4]"],
        ]);
        assert.deepStrictEqual(inserts[1]?.params, [
          DEFAULT_EMBEDDING_PROFILE,
          ["00000000-0000-0000-0000-000000000003"],
          ["[5,6]"],
        ]);
      }),
  );

  it.effect(
    "falls back to corpus_embeddings, terminates on empty batch after full batch, and reports errors",
    () =>
      Effect.gen(function* () {
        const sourceBatches = [
          [{ uuid: "00000000-0000-0000-0000-00000000000a", emb: "[1]" }],
          [],
        ];
        let idx = 0;
        const source = yield* makeSqlClient((sql) => {
          if (sql.includes("to_regclass")) {
            return Effect.succeed([
              { legacy: null, current: "corpus_embeddings" },
            ]);
          }
          const rows = sourceBatches[idx] ?? [];
          idx += 1;
          return Effect.succeed(rows);
        });
        const target = makeFakeSqlLayer((sql) => {
          if (sql.includes("extname = 'vector'")) {
            return Effect.succeed([{ nspname: "public" }]);
          }
          return Effect.succeed([]);
        });
        const res = yield* runWithSql(
          importEmbeddingsFromPostgres({
            fromUrl: "postgres://ignored",
            profile: "custom-p",
            batchSize: 1,
            sourceSql: source.client,
          }),
          target.layer,
        );
        assert.deepStrictEqual(res, { imported: 0, scanned: 1 });
        assert.strictEqual(
          source.queries.filter((q) => q.sql.includes("FROM corpus_embeddings"))
            .length,
          2,
        );

        // Empty source table
        const emptySource = yield* makeSqlClient((sql) => {
          if (sql.includes("to_regclass")) {
            return Effect.succeed([
              { legacy: null, current: "corpus_embeddings" },
            ]);
          }
          return Effect.succeed([]);
        });
        assert.deepStrictEqual(
          yield* runWithSql(
            importEmbeddingsFromPostgres({
              fromUrl: "postgres://ignored",
              sourceSql: emptySource.client,
            }),
            target.layer,
          ),
          { imported: 0, scanned: 0 },
        );

        // Neither table exists (null columns and empty result)
        const missingSource = yield* makeSqlClient(() =>
          Effect.succeed([{ legacy: null, current: null }]),
        );
        for (const sourceRows of [[{ legacy: null, current: null }], []]) {
          const emptyTableSrc = yield* makeSqlClient(() =>
            Effect.succeed(sourceRows),
          );
          const missingErr = yield* Effect.flip(
            runWithSql(
              importEmbeddingsFromPostgres({
                fromUrl: "postgres://ignored",
                sourceSql: emptyTableSrc.client,
              }),
              target.layer,
            ),
          );
          assert.instanceOf(missingErr, CorpusDbError);
          assert.include(missingErr.message, "neither search_embeddings");
        }

        // Invalid batchSize
        const badBatchErr = yield* Effect.flip(
          runWithSql(
            importEmbeddingsFromPostgres({
              fromUrl: "postgres://ignored",
              batchSize: 0,
              sourceSql: missingSource.client,
            }),
            target.layer,
          ),
        );
        assert.instanceOf(badBatchErr, CorpusDbError);
        assert.include(badBatchErr.message, "batchSize");

        // Malformed fromUrl without sourceSql fails cleanly as CorpusDbError
        const urlExit = yield* Effect.exit(
          runWithSql(
            importEmbeddingsFromPostgres({ fromUrl: "not-a-valid-url" }),
            target.layer,
          ),
        );
        assert.isTrue(Exit.isFailure(urlExit));
        if (Exit.isFailure(urlExit)) {
          const failure = Cause.findErrorOption(urlExit.cause);
          assert.strictEqual(failure._tag, "Some");
          if (failure._tag === "Some") {
            assert.instanceOf(failure.value, CorpusDbError);
            assert.include(failure.value.message, "connect to source Postgres");
          }
        }
      }),
  );
});

describe("vectorSearch", () => {
  it.effect(
    "returns [] without calling embedder or SQL for empty scopes, empty documentIds, or non-positive limit",
    () =>
      Effect.gen(function* () {
        const { client, queries } = yield* makeSqlClient(() =>
          Effect.fail(makeSqlError("should not query")),
        );
        const embedder = makeEmbedder(() =>
          Effect.fail(
            new CorpusEmbeddingError({ message: "should not embed" }),
          ),
        );

        for (const params of [
          { query: "q", notes: "include" as const, scopes: [], limit: 10 },
          {
            query: "q",
            notes: "include" as const,
            scopes: [
              {
                storedSource: "ccel" as const,
                documentIds: [],
                excludeEditorial: false,
              },
            ],
            limit: 10,
          },
          {
            query: "q",
            notes: "include" as const,
            scopes: ALL_SCOPES,
            limit: 0,
          },
        ]) {
          const hits = yield* vectorSearch(client, embedder.service, params);
          assert.deepStrictEqual(hits, []);
        }
        assert.strictEqual(queries.length, 0);
        assert.strictEqual(embedder.calls.length, 0);
      }),
  );

  it.effect(
    "fails with CorpusEmbeddingError when query embedder returns wrong count or short vector",
    () =>
      Effect.gen(function* () {
        const { client } = yield* makeSqlClient(() => Effect.succeed([]));

        const emptyEmbedder = makeEmbedder(() => Effect.succeed([]));
        const emptyErr = yield* Effect.flip(
          vectorSearch(client, emptyEmbedder.service, {
            query: "faith",
            notes: "include",
            scopes: ALL_SCOPES,
            limit: 5,
          }),
        );
        assert.instanceOf(emptyErr, CorpusEmbeddingError);
        assert.include(emptyErr.message, "Expected 1 query embedding");
        assert.deepStrictEqual(emptyEmbedder.calls[0], [
          formatQueryForEmbedding(TEST_PROFILE, "faith"),
        ]);

        const twoEmbedder = makeEmbedder(() =>
          Effect.succeed([
            [1, 2, 3, 4],
            [5, 6, 7, 8],
          ]),
        );
        const twoErr = yield* Effect.flip(
          vectorSearch(client, twoEmbedder.service, {
            query: "faith",
            notes: "include",
            scopes: ALL_SCOPES,
            limit: 5,
          }),
        );
        assert.instanceOf(twoErr, CorpusEmbeddingError);
        assert.include(twoErr.message, "Expected 1 query embedding");

        const shortEmbedder = makeEmbedder(() => Effect.succeed([[1, 2]]));
        const shortErr = yield* Effect.flip(
          vectorSearch(client, shortEmbedder.service, {
            query: "faith",
            notes: "include",
            scopes: ALL_SCOPES,
            limit: 5,
          }),
        );
        assert.instanceOf(shortErr, CorpusEmbeddingError);
        assert.include(shortErr.message, "smaller than profile dimensions");

        const shortIndexEmbedder = makeEmbedder(
          () => Effect.succeed([[1, 2, 3]]),
          { ...TEST_PROFILE, rerankDims: 2, indexDims: 4 },
        );
        const shortIndexErr = yield* Effect.flip(
          vectorSearch(client, shortIndexEmbedder.service, {
            query: "faith",
            notes: "include",
            scopes: ALL_SCOPES,
            limit: 5,
          }),
        );
        assert.instanceOf(shortIndexErr, CorpusEmbeddingError);

        const { client: okClient } = yield* makeSqlClient(
          makeRoutedHandler([
            [
              "extname = 'vector'",
              () => Effect.succeed([{ nspname: "public" }]),
            ],
            ["pg_indexes", () => Effect.succeed([])],
            ["WITH c AS MATERIALIZED", () => Effect.succeed([])],
          ]),
        );
        const equalIndexEmbedder = makeEmbedder(
          () => Effect.succeed([[1, 2, 3, 4]]),
          { ...TEST_PROFILE, rerankDims: 2, indexDims: 4 },
        );
        assert.deepStrictEqual(
          yield* vectorSearch(okClient, equalIndexEmbedder.service, {
            query: "faith",
            notes: "include",
            scopes: ALL_SCOPES,
            limit: 5,
          }),
          [],
        );
      }),
  );

  it.effect(
    "uses exact search when narrowed below EXACT_BELOW and supports notes/editorial/snippet truncation",
    () =>
      Effect.gen(function* () {
        const longBody = `${"grace ".repeat(60)}rest`;
        const { client, queries } = yield* makeSqlClient(
          makeRoutedHandler([
            ["extname = 'vector'", () => Effect.succeed([{ nspname: "vec" }])],
            [
              "SUM(passage_count)",
              () => Effect.succeed([{ total: String(EXACT_BELOW - 1) }]),
            ],
            [
              "WITH c AS MATERIALIZED",
              () =>
                Effect.succeed([
                  candidateRow("u1", longBody, 0.95),
                  candidateRow("u2", 42, 0.8),
                ]),
            ],
          ]),
        );
        const embedder = makeEmbedder(() =>
          Effect.succeed([[0.1, 0.2, 0.3, 0.4, 0.5, 0.6]]),
        );

        const hits = yield* vectorSearch(client, embedder.service, {
          query: "grace",
          notes: "exclude",
          scopes: [
            {
              storedSource: "ccel",
              documentIds: [1, 2],
              excludeEditorial: true,
            },
            {
              storedSource: "sefaria",
              documentIds: [],
              excludeEditorial: false,
            },
          ],
          limit: 10,
        });
        assert.strictEqual(hits.length, 2);
        assert.strictEqual(hits[0]?.snippet, truncateVectorSnippet(longBody));
        assert.strictEqual(hits[1]?.snippet, "");

        const sumQuery = queries.find((q) =>
          q.sql.includes("SUM(passage_count)"),
        );
        assert.include(
          sumQuery?.sql ?? "",
          "WHERE (source = $1 AND id = ANY($2::bigint[]))",
        );
        assert.isFalse(sumQuery?.sql.includes("editorial"));
        assert.deepStrictEqual(sumQuery?.params, ["ccel", [1, 2]]);

        const exactQuery = queries.find((q) =>
          q.sql.includes("WITH c AS MATERIALIZED"),
        );
        assert.isDefined(exactQuery);
        const exactSql = exactQuery?.sql ?? "";
        assert.include(
          exactSql,
          "WHERE e.profile = $1 AND p.kind = $2 AND ((p.source = $3 AND p.document_id = ANY($4::bigint[]) AND p.editorial = false))",
        );
        assert.include(exactSql, "p.uuid, d.source");
        assert.include(exactSql, "p.body, p.fingerprint");
        assert.include(exactSql, "vec.subvector(e.embedding, 1, 4)");
        assert.include(exactSql, "OPERATOR(vec.<=>) $5::vec.halfvec");
        assert.include(exactSql, "LIMIT $6");
        assert.isTrue(exactSql.endsWith("ORDER BY score DESC, p.id"));
        assert.deepStrictEqual(exactQuery?.params, [
          TEST_PROFILE.key,
          "text",
          "ccel",
          [1, 2],
          "[0.1,0.2,0.3,0.4]",
          10,
        ]);
        assert.isFalse(queries.some((q) => q.sql.includes("pg_indexes")));
      }),
  );

  it.effect(
    "uses exact search when HNSW index is missing (all sources and narrowed >= EXACT_BELOW)",
    () =>
      Effect.gen(function* () {
        const { client, queries } = yield* makeSqlClient((sql) => {
          if (sql.includes("extname = 'vector'")) {
            return Effect.succeed([{ nspname: "public" }]);
          }
          if (sql.includes("SUM(passage_count)")) {
            return Effect.succeed([{ total: String(EXACT_BELOW) }]);
          }
          if (sql.includes("pg_indexes")) {
            return Effect.succeed([]);
          }
          if (sql.includes("WITH c AS MATERIALIZED")) {
            return Effect.succeed([candidateRow("u1")]);
          }
          return Effect.fail(makeSqlError(`Unexpected SQL: ${sql}`));
        });
        const embedder = makeEmbedder(() => Effect.succeed([[1, 2, 3, 4]]));

        yield* vectorSearch(client, embedder.service, {
          query: "love",
          notes: "only",
          scopes: ALL_SCOPES,
          limit: 5,
        });
        assert.isFalse(
          queries.some((q) => q.sql.includes("SUM(passage_count)")),
        );
        const onlyQuery = queries.find((q) =>
          q.sql.includes("WITH c AS MATERIALIZED"),
        );
        assert.isFalse(onlyQuery?.sql.includes("p.editorial = false"));
        assert.include(
          onlyQuery?.sql ?? "",
          "(p.source = $3) OR (p.source = $4) OR (p.source = $5) OR (p.source = $6)",
        );
        assert.deepStrictEqual(onlyQuery?.params?.[1], "note");

        queries.length = 0;
        yield* vectorSearch(client, embedder.service, {
          query: "love",
          notes: "include",
          scopes: [
            {
              storedSource: "ccel",
              documentIds: null,
              excludeEditorial: false,
            },
          ],
          limit: 5,
        });
        assert.isTrue(
          queries.some((q) => q.sql.includes("SUM(passage_count)")),
        );
        assert.isTrue(queries.some((q) => q.sql.includes("pg_indexes")));
        const includeQuery = queries.find((q) =>
          q.sql.includes("WITH c AS MATERIALIZED"),
        );
        assert.isFalse(includeQuery?.sql.includes("p.kind ="));
        assert.isTrue(Boolean(includeQuery));

        queries.length = 0;
        yield* vectorSearch(client, embedder.service, {
          query: "love",
          notes: "include",
          scopes: [
            ...ALL_SCOPES.slice(0, 3),
            {
              storedSource: "pseudepigrapha",
              documentIds: [9],
              excludeEditorial: false,
            },
          ],
          limit: 5,
        });
        const mixedSum = queries.find((q) =>
          q.sql.includes("SUM(passage_count)"),
        );
        assert.include(mixedSum?.sql ?? "", " OR ");

        // Empty SUM(passage_count) result falls back to 0 (< EXACT_BELOW -> exact)
        const { client: emptySumClient, queries: emptySumQueries } =
          yield* makeSqlClient(
            makeRoutedHandler([
              [
                "extname = 'vector'",
                () => Effect.succeed([{ nspname: "public" }]),
              ],
              ["SUM(passage_count)", () => Effect.succeed([])],
              ["WITH c AS MATERIALIZED", () => Effect.succeed([])],
            ]),
          );
        yield* vectorSearch(emptySumClient, embedder.service, {
          query: "love",
          notes: "include",
          scopes: [
            {
              storedSource: "ccel",
              documentIds: null,
              excludeEditorial: false,
            },
          ],
          limit: 5,
        });
        assert.isFalse(
          emptySumQueries.some((q) => q.sql.includes("pg_indexes")),
        );
      }),
  );

  it.effect(
    "uses two-stage HNSW search inside transaction with dynamic ef_search and wraps SQL errors",
    () =>
      Effect.gen(function* () {
        const { client, queries } = yield* makeSqlClient(
          makeHnswReadyHandler({
            indexRows: [{ "?column?": 1 }],
            onFallback: (sql) =>
              sql.startsWith("SET LOCAL ")
                ? Effect.succeed([])
                : sql.includes("WITH c AS (")
                  ? Effect.succeed([candidateRow("u1", "Found passage", 0.77)])
                  : Effect.fail(makeSqlError(`Unexpected SQL: ${sql}`)),
          }),
        );
        const embedder = makeEmbedder(() =>
          Effect.succeed([[0.1, 0.2, 0.3, 0.4]]),
        );

        const hits = yield* vectorSearch(client, embedder.service, {
          query: "hope",
          notes: "include",
          scopes: ALL_SCOPES,
          limit: 20,
        });
        assert.strictEqual(hits.length, 1);
        assert.strictEqual(hits[0]?.snippet, "Found passage");
        const sqls = extractSqls(queries);
        assert.include(sqls, "BEGIN");
        assert.include(sqls, "SET LOCAL hnsw.ef_search = 200");
        assert.include(sqls, "SET LOCAL hnsw.iterative_scan = relaxed_order");
        assert.include(sqls, "COMMIT");
        const hnswQuery = queries.find((q) => q.sql.includes("WITH c AS ("));
        const hnswSql = hnswQuery?.sql ?? "";
        assert.include(
          hnswSql,
          "ext.subvector(e.embedding, 1, 2)::ext.halfvec(2) OPERATOR(ext.<=>) $6::ext.halfvec(2)",
        );
        assert.include(hnswSql, "LIMIT $7");
        assert.include(
          hnswSql,
          "ext.subvector(e.embedding, 1, 4) OPERATOR(ext.<=>) $8::ext.halfvec",
        );
        assert.isTrue(hnswSql.endsWith("ORDER BY score DESC, p.id\nLIMIT $9"));
        assert.deepStrictEqual(hnswQuery?.params?.slice(-4), [
          "[0.1,0.2]",
          200,
          "[0.1,0.2,0.3,0.4]",
          20,
        ]);

        queries.length = 0;
        yield* vectorSearch(client, embedder.service, {
          query: "hope",
          notes: "include",
          scopes: ALL_SCOPES,
          limit: 300,
        });
        assert.include(extractSqls(queries), "SET LOCAL hnsw.ef_search = 300");

        queries.length = 0;
        yield* vectorSearch(client, embedder.service, {
          query: "hope",
          notes: "include",
          scopes: ALL_SCOPES,
          limit: 1200,
        });
        assert.include(extractSqls(queries), "SET LOCAL hnsw.ef_search = 1000");

        const { client: failClient } = yield* makeSqlClient(
          makeHnswReadyHandler({
            indexRows: [{ "?column?": 1 }],
            onFallback: () => Effect.fail(makeSqlError("hnsw crash")),
          }),
        );
        const err = yield* Effect.flip(
          vectorSearch(failClient, embedder.service, {
            query: "hope",
            notes: "include",
            scopes: ALL_SCOPES,
            limit: 10,
          }),
        );
        assert.instanceOf(err, CorpusDbError);
        assert.include(err.message, "indexed search");
      }),
  );
});
