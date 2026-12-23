import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Console, Effect, Layer } from "effect";
import { Command } from "effect/cli";
import type { SqlClient } from "effect/sql";
import { corpusCommand, formatEmbedProgress } from "../src/corpus/cli.ts";
import { CorpusConfig } from "../src/corpus/config.ts";
import {
  CorpusEmbedder,
  type EmbeddingProfile,
} from "../src/corpus/embedding.ts";
import { CorpusService } from "../src/corpus/service.ts";
import { gz } from "./helpers/corpus-fixtures.ts";
import { makeFakeSqlLayer } from "./helpers/fake-sql.ts";

const TEST_PROFILE: EmbeddingProfile = {
  key: "qwen3-4b",
  togetherModel: "Qwen/Qwen3-Embedding-4B",
  dims: 4,
  indexDims: 2,
  rerankDims: 4,
  queryInstruction: "Retrieve passages",
};

const FakeEmbedderLayer = Layer.succeed(
  CorpusEmbedder,
  CorpusEmbedder.of({
    profile: TEST_PROFILE,
    embed: (texts) => Effect.succeed(texts.map(() => [0.5, 0.5, 0.5, 0.5])),
  }),
);

function makeCaptureConsole() {
  const lines: string[] = [];
  const errors: string[] = [];
  const impl: Console.Console = Object.assign(Object.create(console), {
    log: (...args: ReadonlyArray<unknown>) => {
      lines.push(args.map(String).join(" "));
    },
    error: (...args: ReadonlyArray<unknown>) => {
      errors.push(args.map(String).join(" "));
    },
  });
  return { lines, errors, impl };
}

function makeCliRunner(
  layer: Layer.Layer<
    | CorpusConfig
    | CorpusEmbedder
    | CorpusService
    | NodeServices.NodeServices
    | SqlClient.SqlClient
  >,
) {
  const capture = makeCaptureConsole();
  const run = Command.runWith(corpusCommand, { version: "0.1.0" });
  const exec = (args: ReadonlyArray<string>) =>
    run(args).pipe(
      Effect.provide(layer),
      Effect.provideService(Console.Console, capture.impl),
    );
  return { lines: capture.lines, errors: capture.errors, exec };
}

describe("corpusCommand CLI", () => {
  it.effect(
    "runs stats, search, scripture, outline, and read in both JSON and text modes",
    () =>
      Effect.gen(function* () {
        const fake = makeFakeSqlLayer(() => Effect.succeed([]));
        const layer = Layer.mergeAll(
          fake.layer,
          FakeEmbedderLayer,
          CorpusConfig.layerStatic("/tmp/nonexistent-cli-corpus"),
          CorpusService.layerMemory({
            documents: [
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
                      { kind: "paragraph", text: "The Lord is my shepherd." },
                      {
                        kind: "poetry",
                        lines: [
                          "He leads me beside still waters.",
                          "He restores my soul.",
                        ],
                      },
                      { kind: "list", items: ["ignored list"] },
                    ],
                  },
                  {
                    unitKey: "Ps.23.child",
                    parentKey: "Ps.23",
                    depth: 1,
                    kind: "section",
                    title: "Pastures",
                    sectionPath: ["Psalm 23", "Pastures"],
                    blocks: [],
                  },
                ],
                passages: [
                  {
                    id: "55555555-5555-5555-8555-555555555555",
                    kind: "text",
                    unitKey: "Ps.23",
                    ref: "Ps.23.1",
                    startVerseKey: 19_023_001,
                    endVerseKey: 19_023_001,
                    label: "Psalm 23:1",
                    sectionPath: ["Psalm 23"],
                    body: "The Lord is my shepherd.",
                  },
                ],
              },
              {
                source: "ccel",
                workId: "augustine/confess",
                title: "Confessions",
                authorId: "augustine",
                authorName: "Augustine",
                credit: "single",
                era: "300-600",
                traditions: ["early-church", "latin"],
                units: [
                  {
                    unitKey: "i",
                    kind: "section",
                    title: "Book I",
                    sectionPath: ["Book I"],
                    blocks: [
                      { kind: "paragraph", text: "Our heart is restless." },
                    ],
                  },
                ],
                passages: [
                  {
                    id: "66666666-6666-5666-8666-666666666666",
                    kind: "text",
                    unitKey: "i",
                    ref: null,
                    sectionPath: ["Book I"],
                    body: "Our heart is restless.",
                  },
                ],
              },
              {
                source: "sefaria",
                workId: "Pirkei_Avot",
                title: "Pirkei Avot",
                collection: "mishnah",
                collectionName: "Mishnah",
                era: "to-300",
                traditions: ["jewish"],
                units: [],
                passages: [
                  {
                    id: "77777777-7777-5777-8777-777777777777",
                    kind: "text",
                    unitKey: null,
                    ref: "Avot 1:1",
                    label: "Avot 1:1",
                    sectionPath: [],
                    body: "Moses received Torah.",
                  },
                ],
              },
            ],
          }),
          NodeServices.layer,
        );

        const { lines, exec } = makeCliRunner(layer);
        const capture = { lines };

        yield* exec(["stats"]);
        const stats = JSON.parse(capture.lines.pop() ?? "{}") as {
          totalPassages: number;
        };
        assert.strictEqual(stats.totalPassages, 3);

        yield* exec(["search", "shepherd", "--json"]);
        const searchJson = JSON.parse(capture.lines.pop() ?? "{}") as {
          total: number;
        };
        assert.strictEqual(searchJson.total, 1);

        capture.lines.length = 0;
        yield* exec([
          "search",
          "restless",
          "--source",
          "ccel",
          "--author",
          "augustine",
          "--era",
          "300-600",
          "--tradition",
          "latin",
          "--mode",
          "phrase",
          "--limit",
          "5",
        ]);
        assert.deepStrictEqual(capture.lines, [
          "Found 1 passage(s) (bm25):",
          "- [ccel] Confessions \u203a Book I (Augustine)",
          "  Our heart is restless.",
        ]);

        capture.lines.length = 0;
        yield* exec([
          "search",
          "restless",
          "--source",
          "ccel",
          "--era",
          "1500-1660",
        ]);
        assert.strictEqual(capture.lines[0], "Found 0 passage(s) (bm25):");

        capture.lines.length = 0;
        yield* exec(["search", "restless missingword", "--mode", "all"]);
        assert.strictEqual(capture.lines[0], "Found 0 passage(s) (bm25):");

        capture.lines.length = 0;
        yield* exec([
          "search",
          "restless missingword",
          "--mode",
          "any",
          "--retrieval",
          "bm25",
        ]);
        assert.strictEqual(capture.lines[0], "Found 1 passage(s) (bm25):");

        const vecErr = yield* exec([
          "search",
          "restless",
          "--retrieval",
          "vector",
        ]).pipe(Effect.flip);
        assert.strictEqual(vecErr._tag, "CorpusEmbeddingError");

        capture.lines.length = 0;
        yield* exec([
          "search",
          "shepherd",
          "--source",
          "bible",
          "--translation",
          "NIV",
        ]);
        assert.strictEqual(capture.lines[0], "Found 0 passage(s) (bm25):");

        capture.lines.length = 0;
        yield* exec([
          "search",
          "Torah",
          "--source",
          "sefaria",
          "--collection",
          "bavli",
        ]);
        assert.strictEqual(capture.lines[0], "Found 0 passage(s) (bm25):");

        capture.lines.length = 0;
        yield* exec([
          "search",
          "shepherd",
          "--source",
          "bible",
          "--translation",
          "WEB",
        ]);
        assert.isTrue(capture.lines.some((l) => l.includes("Psalm 23:1")));

        capture.lines.length = 0;
        yield* exec([
          "search",
          "Torah",
          "--source",
          "sefaria",
          "--collection",
          "mishnah",
        ]);
        assert.isTrue(capture.lines.some((l) => l.includes("Avot 1:1")));

        yield* exec(["scripture", "Psalm 23:1", "--json"]);
        const scriptureJson = JSON.parse(capture.lines.pop() ?? "{}") as {
          osisRef: string;
        };
        assert.strictEqual(scriptureJson.osisRef, "Ps.23.1");

        capture.lines.length = 0;
        yield* exec([
          "search",
          "restless",
          "--source",
          "ccel",
          "--author",
          "nobody",
        ]);
        assert.strictEqual(capture.lines[0], "Found 0 passage(s) (bm25):");

        capture.lines.length = 0;
        yield* exec([
          "search",
          "restless",
          "--source",
          "ccel",
          "--tradition",
          "baptist",
        ]);
        assert.strictEqual(capture.lines[0], "Found 0 passage(s) (bm25):");

        capture.lines.length = 0;
        yield* exec(["scripture", "Psalm 23:1", "--translations", " , "]);
        assert.isTrue(capture.lines[1]?.startsWith("[WEB]"));

        capture.lines.length = 0;
        yield* exec(["scripture", "Psalm 23:1", "--translations", "  WEB  "]);
        assert.isTrue(capture.lines[1]?.startsWith("[WEB]"));

        capture.lines.length = 0;
        yield* exec(["scripture", "Psalm 23:1", "--translations", "WEB, "]);
        assert.deepStrictEqual(capture.lines, [
          "Psalm 23:1 (Ps.23.1) \u2014 1 verse(s), 0 cross-ref(s), 0 classic citation(s)",
          "[WEB] Psalm 23:1: The Lord is my shepherd.",
        ]);

        const missingTrans = yield* exec([
          "scripture",
          "Psalm 23:1",
          "--translations",
          "NIV",
        ]).pipe(Effect.flip);
        assert.strictEqual(missingTrans._tag, "CorpusItemNotFoundError");

        yield* exec(["outline", "bible", "Ps", "--json"]);
        const outlineJson = JSON.parse(capture.lines.pop() ?? "{}") as {
          units: ReadonlyArray<{ unitKey: string }>;
        };
        assert.strictEqual(outlineJson.units[0]?.unitKey, "Ps.23");

        capture.lines.length = 0;
        yield* exec(["outline", "bible", "Ps"]);
        assert.deepStrictEqual(capture.lines, [
          "Psalm 23 (2 units)",
          "- Ps.23: Psalm 23",
          "  - Ps.23.child: Pastures",
        ]);

        yield* exec(["read", "bible", "Ps", "Ps.23", "--json"]);
        const readJson = JSON.parse(capture.lines.pop() ?? "{}") as {
          unitKey: string;
        };
        assert.strictEqual(readJson.unitKey, "Ps.23");

        capture.lines.length = 0;
        yield* exec(["read", "bible", "Ps", "Ps.23"]);
        assert.deepStrictEqual(capture.lines, [
          "Psalm 23 \u2014 Psalm 23",
          "The Lord is my shepherd.",
          "He leads me beside still waters.\nHe restores my soul.",
        ]);
      }),
  );

  it.effect(
    "runs index subcommand with default, explicit, and unknown source args plus --limit and --force",
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() => {
          const dir = mkdtempSync(join(tmpdir(), "tuke-cli-idx-"));
          const pseudDir = join(dir, "corpus", "pseudepigrapha", "1-enoch");
          const pseudDir2 = join(dir, "corpus", "pseudepigrapha", "jubilees");
          mkdirSync(pseudDir, { recursive: true });
          mkdirSync(pseudDir2, { recursive: true });
          writeFileSync(
            join(pseudDir, "page.xml.gz"),
            gz(
              '<div><h2>1 Enoch</h2><p class="bodytext"></p><p>[Chapter 1]</p><p>Blessing.</p></div>',
            ),
          );
          writeFileSync(
            join(pseudDir2, "page.xml.gz"),
            gz(
              '<div><h2>Jubilees</h2><p class="bodytext"></p><p>[Chapter 1]</p><p>Covenant.</p></div>',
            ),
          );
          return dir;
        }),
        (dir) =>
          Effect.gen(function* () {
            const stored = new Map<
              string,
              { external_id: string; sha256: string; index_version: number }
            >();
            const fake = makeFakeSqlLayer((sql, params) => {
              if (sql.startsWith("SELECT external_id, sha256")) {
                return Effect.succeed(Array.from(stored.values()));
              }
              if (
                sql.includes("INSERT INTO corpus_documents") &&
                typeof params[1] === "string" &&
                typeof params[15] === "string" &&
                typeof params[16] === "number"
              ) {
                stored.set(params[1], {
                  external_id: params[1],
                  sha256: params[15],
                  index_version: params[16],
                });
                return Effect.succeed([{ id: stored.size }]);
              }
              if (sql.includes("RETURNING id")) {
                return Effect.succeed([{ id: 1 }]);
              }
              return Effect.succeed([]);
            });
            const layer = Layer.mergeAll(
              fake.layer,
              FakeEmbedderLayer,
              CorpusConfig.layerStatic(dir),
              CorpusService.layerMemory({ documents: [] }),
              NodeServices.layer,
            );
            const { lines, exec } = makeCliRunner(layer);
            const capture = { lines };

            yield* exec(["index", "pseudepigrapha", "--limit", "1", "--force"]);
            const first = JSON.parse(capture.lines.pop() ?? "[]") as Array<{
              source: string;
              indexed: number;
            }>;
            assert.strictEqual(first[0]?.source, "pseudepigrapha");
            assert.strictEqual(first[0]?.indexed, 1);

            yield* exec(["index", "pseudepigrapha"]);
            const full = JSON.parse(capture.lines.pop() ?? "[]") as Array<{
              source: string;
              indexed: number;
              unchanged: number;
            }>;
            assert.strictEqual(full[0]?.indexed, 1);
            assert.strictEqual(full[0]?.unchanged, 1);

            yield* exec(["index", "pseudepigrapha"]);
            const repeat = JSON.parse(capture.lines.pop() ?? "[]") as Array<{
              source: string;
              indexed: number;
              unchanged: number;
            }>;
            assert.strictEqual(repeat[0]?.indexed, 0);
            assert.strictEqual(repeat[0]?.unchanged, 2);

            yield* exec(["index"]);
            const second = JSON.parse(capture.lines.pop() ?? "[]") as Array<{
              source: string;
            }>;
            assert.strictEqual(second.length, 5);

            yield* exec(["index", "unknown-source"]);
            const fallback = JSON.parse(capture.lines.pop() ?? "[]") as Array<{
              source: string;
            }>;
            assert.strictEqual(fallback.length, 5);
          }),
        (dir) =>
          Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
      ),
  );

  it.effect(
    "runs embed (default and full flags) and import-embeddings subcommands",
    () =>
      Effect.gen(function* () {
        let fetched = false;
        const fake = makeFakeSqlLayer((sql) => {
          if (sql.includes("FROM pg_extension")) {
            return Effect.succeed([{ nspname: "public" }]);
          }
          if (sql.includes("DELETE FROM corpus_embeddings")) {
            return Effect.succeed([{ count: 2 }]);
          }
          if (sql.includes("COUNT(e.passage_uuid)")) {
            return Effect.succeed([{ embedded: 0, total: 1 }]);
          }
          if (sql.includes("NOT EXISTS")) {
            if (fetched) return Effect.succeed([]);
            fetched = true;
            return Effect.succeed([
              {
                id: 1,
                uuid: "11111111-1111-5111-8111-111111111111",
                source: "ccel",
                title: "Confessions",
                label: "",
                collection: "",
                section_path: ["Book I"],
                kind: "text",
                body: "Our heart is restless.",
              },
            ]);
          }
          if (sql.includes("FROM pg_indexes")) {
            return Effect.succeed([]);
          }
          return Effect.succeed([]);
        });
        const layer = Layer.mergeAll(
          fake.layer,
          FakeEmbedderLayer,
          CorpusConfig.layerStatic("/tmp/nonexistent-cli-corpus"),
          CorpusService.layerMemory({ documents: [] }),
          NodeServices.layer,
        );
        const { lines, errors, exec } = makeCliRunner(layer);

        // Full flags: --source, --limit, --batch-size, --prune, --build-index
        yield* exec([
          "embed",
          "--source",
          "ccel",
          "--limit",
          "1",
          "--batch-size",
          "5",
          "--prune",
          "--build-index",
        ]);
        const fullOut = JSON.parse(lines.pop() ?? "{}") as {
          pruned?: number;
          report: { profile: string; embedded: number; remaining: number };
          indexBuilt?: boolean;
        };
        assert.strictEqual(fullOut.pruned, 2);
        assert.strictEqual(fullOut.report.profile, "qwen3-4b");
        assert.strictEqual(fullOut.report.embedded, 1);
        assert.strictEqual(fullOut.report.remaining, 0);
        assert.strictEqual(fullOut.indexBuilt, true);
        assert.isTrue(
          errors.some((e) => e === "[embed] pruned 2 orphan embedding(s)"),
        );
        assert.isTrue(
          errors.some(
            (e) =>
              e ===
              "[embed] starting profile=qwen3-4b batchSize=5 source=ccel limit=1",
          ),
        );
        assert.isTrue(
          errors.some((e) =>
            e.startsWith("[embed] qwen3-4b: 1/1 (100.0%) | remaining=0"),
          ),
        );
        assert.isTrue(
          errors.some((e) => e === "[embed] ensuring HNSW index for qwen3-4b"),
        );
        assert.isTrue(errors.some((e) => e === "[embed] HNSW index created"));

        // Existing HNSW index logs "already exists"
        let hasIndexQueries = 0;
        const existingIdxFake = makeFakeSqlLayer((sql) => {
          hasIndexQueries += 1;
          if (sql.includes("FROM pg_indexes")) {
            return Effect.succeed([
              { indexname: "corpus_embeddings_hnsw_idx" },
            ]);
          }
          if (sql.includes("FROM pg_extension")) {
            return Effect.succeed([{ nspname: "public" }]);
          }
          if (sql.includes("COUNT(e.passage_uuid)")) {
            return Effect.succeed([{ embedded: 0, total: 0 }]);
          }
          return Effect.succeed([]);
        });
        const existingIdxRunner = makeCliRunner(
          Layer.mergeAll(
            existingIdxFake.layer,
            FakeEmbedderLayer,
            CorpusConfig.layerStatic("/tmp/nonexistent-cli-corpus"),
            CorpusService.layerMemory({ documents: [] }),
            NodeServices.layer,
          ),
        );
        yield* existingIdxRunner.exec(["embed", "--build-index"]);
        assert.isTrue(hasIndexQueries > 0);
        assert.isTrue(
          existingIdxRunner.errors.some(
            (e) => e === "[embed] HNSW index already exists",
          ),
        );

        assert.strictEqual(
          formatEmbedProgress({
            profile: "qwen3-4b",
            embedded: 0,
            remaining: 0,
            seconds: 0,
          }),
          "[embed] qwen3-4b: 0/0 (100.0%) | remaining=0 | elapsed=0.0s | rate=0.0/s | eta=0s",
        );
        assert.strictEqual(
          formatEmbedProgress({
            profile: "qwen3-4b",
            embedded: 50,
            remaining: 150,
            seconds: 10,
          }),
          "[embed] qwen3-4b: 50/200 (25.0%) | remaining=150 | elapsed=10.0s | rate=5.0/s | eta=30s",
        );
        assert.strictEqual(
          formatEmbedProgress({
            profile: "qwen3-4b",
            embedded: 20,
            remaining: 80,
            seconds: 0,
          }),
          "[embed] qwen3-4b: 20/100 (20.0%) | remaining=80 | elapsed=0.0s | rate=0.0/s | eta=0s",
        );

        const fullCountQ = fake.queries.find((q) =>
          q.sql.includes("COUNT(e.passage_uuid)"),
        );
        assert.isTrue(fullCountQ?.params.includes("ccel"));
        const fullBatchQ = fake.queries.find((q) =>
          q.sql.includes("SELECT 1 FROM corpus_embeddings e"),
        );
        assert.isTrue(fullBatchQ?.params.includes("ccel"));
        assert.strictEqual(fullBatchQ?.params.at(-1), 1);

        // Default flags omit pruned and indexBuilt and use default batchSize 32
        fake.queries.length = 0;
        errors.length = 0;
        yield* exec(["embed"]);
        const defaultOut = JSON.parse(lines.pop() ?? "{}") as Record<
          string,
          unknown
        >;
        assert.strictEqual("pruned" in defaultOut, false);
        assert.strictEqual("indexBuilt" in defaultOut, false);
        assert.strictEqual(
          (defaultOut.report as { embedded: number }).embedded,
          0,
        );
        assert.deepStrictEqual(errors, [
          "[embed] starting profile=qwen3-4b batchSize=32",
        ]);
        const defaultBatchQ = fake.queries.find((q) =>
          q.sql.includes("SELECT 1 FROM corpus_embeddings e"),
        );
        assert.strictEqual(defaultBatchQ?.params.at(-1), 32);

        // import-embeddings forwards --batch-size validation cleanly
        const badBatchErr = yield* exec([
          "import-embeddings",
          "--from-url",
          "postgres://unused/source",
          "--profile",
          "custom-profile",
          "--batch-size",
          "0",
        ]).pipe(Effect.flip);
        assert.strictEqual(badBatchErr._tag, "CorpusDbError");
        assert.isTrue(badBatchErr.message.includes("Import batchSize"));

        // import-embeddings parses flags and fails cleanly when target DB lacks pgvector
        const noVecFake = makeFakeSqlLayer(() => Effect.succeed([]));
        const importLayer = Layer.mergeAll(
          noVecFake.layer,
          FakeEmbedderLayer,
          CorpusConfig.layerStatic("/tmp/nonexistent-cli-corpus"),
          CorpusService.layerMemory({ documents: [] }),
          NodeServices.layer,
        );
        const importRunner = makeCliRunner(importLayer);
        const importErr = yield* importRunner
          .exec([
            "import-embeddings",
            "--from-url",
            "postgres://unused/source",
            "--profile",
            "custom-profile",
            "--batch-size",
            "100",
          ])
          .pipe(Effect.flip);
        assert.strictEqual(importErr._tag, "CorpusDbError");
        assert.isTrue(importErr.message.includes("pgvector extension schema"));
      }),
  );
});
