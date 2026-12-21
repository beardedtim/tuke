import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { SqlError } from "effect/sql";
import { CorpusConfig } from "../src/corpus/config.ts";
import { INDEX_VERSION, indexCorpus } from "../src/corpus/indexer.ts";
import {
  CORPUS_MIGRATIONS,
  runCorpusMigrations,
} from "../src/corpus/migrations.ts";
import { gz, makeZipBuffer } from "./helpers/corpus-fixtures.ts";
import { makeFakeSqlLayer } from "./helpers/fake-sql.ts";

function makeConnError(message: string) {
  return Effect.fail(
    new SqlError.SqlError({
      reason: new SqlError.ConnectionError({
        cause: new Error(message),
        message,
      }),
    }),
  );
}

function makeMiniCorpusDir(): {
  readonly dir: string;
  readonly confessSha: string;
} {
  const dir = mkdtempSync(join(tmpdir(), "tuke-corpus-idx-"));
  const ccelBookDir = join(
    dir,
    "corpus",
    "christian",
    "ccel",
    "augustine",
    "confess",
  );
  const ccelSkippedDir = join(
    dir,
    "corpus",
    "christian",
    "ccel",
    "bible",
    "kjv",
  );
  const ccelMixedDir = join(
    dir,
    "corpus",
    "christian",
    "ccel",
    "schaff",
    "anf01",
  );
  const authorDir = join(
    dir,
    "corpus",
    "christian",
    "ccel",
    "_authors",
    "augustine",
  );
  const bibleDir = join(
    dir,
    "corpus",
    "bible",
    "translations",
    "biblegateway",
    "WEB",
    "John.3",
  );
  const sefariaDir = join(dir, "corpus", "jewish", "sefaria", "Pirkei_Avot");
  const sefariaMiscDir = join(dir, "corpus", "jewish", "sefaria", "Misc_Work");
  const pseudDir = join(dir, "corpus", "pseudepigrapha", "psalms-of-solomon");
  const pseudPartDir = join(
    dir,
    "corpus",
    "pseudepigrapha",
    "sibylline-oracles",
    "book-3",
  );
  const pseudUnknownDir = join(dir, "corpus", "pseudepigrapha", "custom-book");
  const obDir = join(dir, "corpus", "reference", "openbible");
  const catDir = join(dir, "catalogue");

  for (const p of [
    ccelBookDir,
    ccelSkippedDir,
    ccelMixedDir,
    authorDir,
    bibleDir,
    sefariaDir,
    sefariaMiscDir,
    pseudDir,
    pseudPartDir,
    pseudUnknownDir,
    obDir,
    catDir,
  ]) {
    mkdirSync(p, { recursive: true });
  }

  writeFileSync(
    join(catDir, "book-credits.toml"),
    '[books."augustine/confess"]\nperson = "augustine"\nby = "tim"\nnote = "Confirmed"\n[books."schaff/anf01"]\nperson = "missing_author"\nby = "tim"\nnote = "Unlisted"\n',
  );
  mkdirSync(join(catDir, "drafts", "ccel", "_shared"), { recursive: true });
  writeFileSync(
    join(catDir, "drafts", "ccel", "_shared", "people.toml"),
    '[[agents]]\nid = "ccel"\nkind = "group"\nname = "CCEL"\n',
  );
  writeFileSync(
    join(catDir, "tradition-drafts.toml"),
    '[[traditions]]\nperson = "augustine"\ntradition = "early-church"\nfamily = "latin"\n',
  );
  const ccelGuideDir = join(
    dir,
    "corpus",
    "christian",
    "ccel",
    "ccel",
    "guide",
  );
  mkdirSync(ccelGuideDir, { recursive: true });
  writeFileSync(
    join(ccelGuideDir, "g.xml.gz"),
    gz(
      `<ThML><ThML.head><DC.Title>Guide</DC.Title><DC.Language>eng</DC.Language></ThML.head><ThML.body><div1 id="g1" title="Intro"><p>Guide text.</p></div1></ThML.body></ThML>`,
    ),
  );
  writeFileSync(
    join(authorDir, "bio.html.gz"),
    gz(
      '<h1 property="dc:subject">Augustine</h1><span property="http://dbpedia.org/property/birthDate">AD 354</span><span property="http://dbpedia.org/property/deathDate">AD 430</span>',
    ),
  );
  const confessBuf = gz(
    `<ThML><ThML.head><DC.Title>Confessions</DC.Title><DC.Creator sub="Author" scheme="ccel">augustine</DC.Creator><DC.Language>eng</DC.Language></ThML.head><ThML.body><div1 id="i" title="Book I"><p>Our heart is restless, echoing <scripRef passage="Ps.23.1">Ps 23:1</scripRef>.<note>Editorial note.</note></p></div1><div1 id="ii" title="Book II"><p>Second unit body for prev and next links.</p></div1><div1 id="iii" title="Book III"><p>Third unit body.</p></div1></ThML.body></ThML>`,
  );
  writeFileSync(join(ccelBookDir, "abc.xml.gz"), confessBuf);
  writeFileSync(
    join(ccelBookDir, "abc.json"),
    JSON.stringify({ url: "https://example.org/confess" }),
  );
  writeFileSync(
    join(ccelMixedDir, "anf.xml.gz"),
    gz(
      `<ThML><ThML.head><DC.Title></DC.Title><DC.Creator sub="Editor" scheme="ccel">schaff</DC.Creator><DC.Language>eng</DC.Language></ThML.head><ThML.body><div1 id="a" title="Part"><p>Mixed text.</p></div1></ThML.body></ThML>`,
    ),
  );
  writeFileSync(join(ccelMixedDir, "anf.json"), "{bad-sidecar");
  writeFileSync(
    join(ccelSkippedDir, "kjv.xml.gz"),
    gz(
      `<ThML><ThML.head><DC.Title>KJV</DC.Title><DC.Language>eng</DC.Language></ThML.head><ThML.body><div1 id="a" title="Gen"><p>Ignored.</p></div1></ThML.body></ThML>`,
    ),
  );
  writeFileSync(
    join(bibleDir, "ch.xml.gz"),
    gz(
      `<div class="passage-display"><span class="translation">World English Bible</span></div><div class="passage-content"><h1 class="bcv">John 3</h1><p><span class="text John-3-16"><sup class="versenum">16 </sup>For God so loved the world.</span></p></div>`,
    ),
  );
  writeFileSync(
    join(sefariaDir, "work.xml.gz"),
    gz(
      JSON.stringify({
        title: "Pirkei Avot",
        categories: ["Mishnah"],
        sectionNames: ["Chapter", "Mishnah"],
        text: [["Moses received the Torah from Sinai."]],
      }),
    ),
  );
  writeFileSync(
    join(sefariaMiscDir, "work.xml.gz"),
    gz(
      JSON.stringify({
        title: "Misc Work",
        categories: ["Kabbalah", "Zohar"],
        sectionNames: ["Section"],
        text: [["   "]],
      }),
    ),
  );
  writeFileSync(join(ccelBookDir, "stray.txt"), "ignore");
  mkdirSync(join(dir, "corpus", "christian", "ccel", "_ignored", "book"), {
    recursive: true,
  });
  writeFileSync(
    join(dir, "corpus", "christian", "ccel", "_ignored", "book", "x.xml.gz"),
    gz(
      `<ThML><ThML.head><DC.Title>Skip</DC.Title><DC.Language>eng</DC.Language></ThML.head><ThML.body><div1 id="s" title="S"><p>Skip.</p></div1></ThML.body></ThML>`,
    ),
  );
  mkdirSync(join(dir, "corpus", "christian", "ccel", "augustine", "empty"), {
    recursive: true,
  });
  mkdirSync(join(dir, "corpus", "jewish", "sefaria", "_skip"), {
    recursive: true,
  });
  writeFileSync(
    join(dir, "corpus", "jewish", "sefaria", "_skip", "x.xml.gz"),
    gz(
      JSON.stringify({
        title: "Skip",
        categories: ["Mishnah"],
        sectionNames: ["Chapter"],
        text: ["Skip."],
      }),
    ),
  );
  mkdirSync(
    join(
      dir,
      "corpus",
      "bible",
      "translations",
      "biblegateway",
      "_skip",
      "John.1",
    ),
    { recursive: true },
  );
  writeFileSync(
    join(
      dir,
      "corpus",
      "bible",
      "translations",
      "biblegateway",
      "_skip",
      "John.1",
      "x.xml.gz",
    ),
    gz(
      `<div class="passage-content"><h1 class="bcv">John 1</h1><p><span class="text John-1-1">Skip.</span></p></div>`,
    ),
  );
  mkdirSync(join(dir, "corpus", "jewish", "sefaria", "empty"), {
    recursive: true,
  });
  const enochDir = join(dir, "corpus", "pseudepigrapha", "1-enoch");
  mkdirSync(enochDir, { recursive: true });
  writeFileSync(join(enochDir, "stray.txt"), "ignored");
  writeFileSync(
    join(enochDir, "e.xml.gz"),
    gz(`<div><h2>1 Enoch</h2><p>1 1 Blessing of Enoch.</p></div>`),
  );
  writeFileSync(
    join(pseudDir, "page.xml.gz"),
    gz(
      `<div><h2>Psalms of Solomon</h2><p class="bodytext"></p><p>1 1 The words of blessing.</p></div>`,
    ),
  );
  writeFileSync(
    join(pseudPartDir, "part.xml.gz"),
    gz(
      `<div><h2>Book 3</h2><p class="bodytext"></p><p>[Chapter 1]</p><p>Oracle text.</p></div>`,
    ),
  );
  writeFileSync(
    join(pseudUnknownDir, "u.xml.gz"),
    gz(
      `<div><h2>Custom</h2><p class="bodytext"></p><p>[Chapter 1]</p><p>Custom text.</p></div>`,
    ),
  );
  writeFileSync(
    join(obDir, "cross-references.zip"),
    makeZipBuffer([
      {
        name: "cross_references.txt",
        data: "From Verse\tTo Verse\tVotes\nJohn.3.16\tRom.5.8\t99\n",
      },
    ]),
  );

  const confessSha = createHash("sha256").update(confessBuf).digest("hex");
  return { dir, confessSha };
}

describe("runCorpusMigrations", () => {
  it.effect(
    "applies all migrations from empty state with required ParadeDB and halfvec DDL",
    () =>
      Effect.gen(function* () {
        const fake = makeFakeSqlLayer((sql) => {
          if (sql.startsWith("SELECT id FROM corpus_schema_migrations")) {
            return Effect.succeed([]);
          }
          return Effect.succeed([]);
        });

        const applied = yield* runCorpusMigrations.pipe(
          Effect.provide(fake.layer),
        );
        assert.deepStrictEqual(applied, [
          "0001_corpus_core",
          "0002_corpus_embeddings",
        ]);

        const allSql = fake.queries.map((q) => q.sql).join("\n");
        for (const fragment of [
          "CREATE TABLE IF NOT EXISTS corpus_schema_migrations",
          "CREATE TABLE IF NOT EXISTS corpus_authors",
          "CREATE TABLE IF NOT EXISTS corpus_documents",
          "corpus_documents_author",
          "corpus_documents_era",
          "corpus_documents_work",
          "CREATE TABLE IF NOT EXISTS corpus_units",
          "CREATE TABLE IF NOT EXISTS corpus_passages",
          "corpus_passages_uuid",
          "corpus_passages_verse_range",
          "corpus_passages_bm25",
          "CREATE TABLE IF NOT EXISTS corpus_scriprefs",
          "corpus_scriprefs_range",
          "CREATE TABLE IF NOT EXISTS bible_cross_references",
          "bible_cross_references_from",
          "CREATE EXTENSION IF NOT EXISTS vector",
          "corpus_embeddings",
          "halfvec",
        ]) {
          assert.isTrue(allSql.includes(fragment), `missing DDL: ${fragment}`);
        }

        const inserts = fake.queries.filter((q) =>
          q.sql.includes("INSERT INTO corpus_schema_migrations"),
        );
        assert.deepStrictEqual(
          inserts.map((q) => q.params),
          [["0001_corpus_core"], ["0002_corpus_embeddings"]],
        );
      }),
  );

  it.effect("skips already-applied migrations", () =>
    Effect.gen(function* () {
      const firstId = CORPUS_MIGRATIONS[0]?.id ?? "";
      const secondId = CORPUS_MIGRATIONS[1]?.id ?? "";
      const fake = makeFakeSqlLayer((sql) => {
        if (sql.startsWith("SELECT id FROM corpus_schema_migrations")) {
          return Effect.succeed([{ id: firstId }]);
        }
        return Effect.succeed([]);
      });

      const applied = yield* runCorpusMigrations.pipe(
        Effect.provide(fake.layer),
      );
      assert.deepStrictEqual(applied, [secondId]);
      assert.isTrue(
        fake.queries.some((q) => q.sql.includes("corpus_embeddings")),
      );
      assert.isFalse(
        fake.queries.some((q) =>
          q.sql.includes("CREATE TABLE IF NOT EXISTS corpus_passages"),
        ),
      );
    }),
  );

  it.effect(
    "maps SQL errors into typed CorpusDbError with distinct messages",
    () =>
      Effect.gen(function* () {
        const ensureErr = yield* runCorpusMigrations.pipe(
          Effect.provide(makeFakeSqlLayer(() => makeConnError("boom")).layer),
          Effect.flip,
        );
        assert.strictEqual(ensureErr._tag, "CorpusDbError");
        assert.isTrue(ensureErr.message.includes("corpus_schema_migrations"));

        const readErr = yield* runCorpusMigrations.pipe(
          Effect.provide(
            makeFakeSqlLayer((sql) =>
              sql.startsWith("SELECT id FROM corpus_schema_migrations")
                ? makeConnError("read boom")
                : Effect.succeed([]),
            ).layer,
          ),
          Effect.flip,
        );
        assert.strictEqual(readErr._tag, "CorpusDbError");
        assert.isTrue(readErr.message.includes("read applied"));

        const stmtErr = yield* runCorpusMigrations.pipe(
          Effect.provide(
            makeFakeSqlLayer((sql) =>
              sql.includes("CREATE TABLE IF NOT EXISTS corpus_authors")
                ? makeConnError("ddl boom")
                : Effect.succeed([]),
            ).layer,
          ),
          Effect.flip,
        );
        assert.strictEqual(stmtErr._tag, "CorpusDbError");
        assert.isTrue(stmtErr.message.includes("0001_corpus_core"));
      }),
  );
});

describe("indexCorpus", () => {
  it.effect(
    "fails with CorpusDirectoryMissingError when corpusDir is absent",
    () =>
      Effect.gen(function* () {
        const fake = makeFakeSqlLayer(() => Effect.succeed([]));
        const layer = Layer.mergeAll(
          fake.layer,
          CorpusConfig.layerStatic("/tmp/tuke-does-not-exist-987654"),
        );

        const err = yield* indexCorpus({ source: "all" }).pipe(
          Effect.provide(layer),
          Effect.flip,
        );
        assert.strictEqual(err._tag, "CorpusDirectoryMissingError");
        if (err._tag === "CorpusDirectoryMissingError") {
          assert.strictEqual(
            err.path,
            "/tmp/tuke-does-not-exist-987654/corpus",
          );
        }
        assert.isTrue(err.message.includes("CORPUS_DATA_DIR"));
      }),
  );

  it.effect(
    "indexes all sources with accurate SQL params, skips excluded CCEL bible, and removes stale docs",
    () =>
      Effect.acquireUseRelease(
        Effect.sync(makeMiniCorpusDir),
        ({ dir }) =>
          Effect.gen(function* () {
            let nextId = 1;
            const fake = makeFakeSqlLayer((sql) => {
              if (sql.startsWith("SELECT id FROM corpus_schema_migrations")) {
                return Effect.succeed([]);
              }
              if (sql.startsWith("SELECT external_id, sha256, index_version")) {
                return Effect.succeed([
                  {
                    external_id: "removed/old-book",
                    sha256: "stale",
                    index_version: INDEX_VERSION,
                  },
                ]);
              }
              if (sql.includes("RETURNING id")) {
                const id = nextId;
                nextId += 1;
                return Effect.succeed([{ id }]);
              }
              return Effect.succeed([]);
            });

            const layer = Layer.mergeAll(
              fake.layer,
              CorpusConfig.layerStatic(dir),
            );

            const reports = yield* indexCorpus({ source: "all" }).pipe(
              Effect.provide(layer),
            );
            assert.strictEqual(reports.length, 5);
            const ccel = reports.find((r) => r.source === "ccel");
            assert.strictEqual(ccel?.indexed, 3);
            assert.strictEqual(ccel?.removed, 1);
            assert.strictEqual(ccel?.passages, 5);
            assert.strictEqual(ccel?.notes, 1);

            const docInserts = fake.queries.filter((q) =>
              q.sql.includes("INSERT INTO corpus_documents"),
            );
            const guideDoc = docInserts.find(
              (q) => q.params[1] === "ccel/guide",
            );
            assert.strictEqual(guideDoc?.params[8], "mixed");
            assert.strictEqual(
              guideDoc?.params[9],
              "filed under an organisation",
            );
            const confessDoc = docInserts.find(
              (q) => q.params[1] === "augustine/confess",
            );
            assert.strictEqual(confessDoc?.params[2], "Confessions");
            assert.strictEqual(confessDoc?.params[6], "augustine");
            assert.strictEqual(confessDoc?.params[8], "single");
            assert.strictEqual(confessDoc?.params[10], "300-600");
            assert.deepStrictEqual(confessDoc?.params[12], [
              "early-church",
              "latin",
            ]);
            assert.strictEqual(
              confessDoc?.params[14],
              "https://example.org/confess",
            );
            assert.strictEqual(confessDoc?.params[17], 4);

            const mixedDoc = docInserts.find(
              (q) => q.params[1] === "schaff/anf01",
            );
            assert.strictEqual(mixedDoc?.params[2], "schaff/anf01");
            assert.strictEqual(mixedDoc?.params[6], "schaff");
            assert.strictEqual(mixedDoc?.params[7], "schaff");
            assert.strictEqual(mixedDoc?.params[8], "mixed");
            assert.strictEqual(mixedDoc?.params[10], null);
            assert.deepStrictEqual(mixedDoc?.params[12], []);
            assert.strictEqual(mixedDoc?.params[14], null);

            const bibleDoc = docInserts.find(
              (q) => q.params[0] === "biblegateway",
            );
            assert.deepStrictEqual(bibleDoc?.params.slice(0, 15), [
              "biblegateway",
              "WEB/John.3",
              "John 3",
              "John",
              "WEB",
              "World English Bible",
              null,
              "",
              null,
              "",
              null,
              null,
              [],
              "eng",
              null,
            ]);
            const bibleUnit = fake.queries.find(
              (q) =>
                q.sql.includes("INSERT INTO corpus_units") &&
                q.params[1] === "John.3",
            );
            assert.strictEqual(bibleUnit?.params[6], "John 3");
            assert.strictEqual(bibleUnit?.params[11], null);
            assert.strictEqual(bibleUnit?.params[12], null);

            const sefariaDoc = docInserts.find(
              (q) => q.params[1] === "Pirkei_Avot",
            );
            assert.strictEqual(sefariaDoc?.params[4], "mishnah");
            assert.strictEqual(sefariaDoc?.params[5], "Mishnah");
            assert.strictEqual(sefariaDoc?.params[10], "to-300");
            assert.strictEqual(sefariaDoc?.params[11], 200);
            assert.deepStrictEqual(sefariaDoc?.params[12], ["jewish"]);
            assert.strictEqual(
              sefariaDoc?.params[14],
              "https://www.sefaria.org/Pirkei_Avot",
            );

            const miscSefaria = docInserts.find(
              (q) => q.params[1] === "Misc_Work",
            );
            assert.strictEqual(miscSefaria?.params[4], "");
            assert.strictEqual(miscSefaria?.params[5], "Kabbalah > Zohar");
            assert.strictEqual(miscSefaria?.params[10], null);
            assert.strictEqual(miscSefaria?.params[11], null);

            const pseudSol = docInserts.find(
              (q) => q.params[1] === "psalms-of-solomon",
            );
            assert.strictEqual(pseudSol?.params[2], "Psalms of Solomon");
            assert.strictEqual(pseudSol?.params[10], "to-300");
            const pseudUnitInserts = fake.queries.filter((q) =>
              q.sql.includes("INSERT INTO corpus_units"),
            );
            assert.isTrue(
              pseudUnitInserts.some((q) => q.params[6] === "Psalm 1"),
            );
            assert.isTrue(
              pseudUnitInserts.some((q) => q.params[6] === "Chapter 1"),
            );
            assert.deepStrictEqual(
              docInserts
                .find((q) => q.params[1] === "augustine/confess")
                ?.params.slice(0, 15),
              [
                "ccel",
                "augustine/confess",
                "Confessions",
                "augustine/confess",
                "",
                "",
                "augustine",
                "Augustine",
                "single",
                "listed in book-credits.toml",
                "300-600",
                402,
                ["early-church", "latin"],
                "eng",
                "https://example.org/confess",
              ],
            );

            const pseudPart = docInserts.find(
              (q) => q.params[1] === "sibylline-oracles/book-3",
            );
            assert.strictEqual(
              pseudPart?.params[2],
              "Sibylline Oracles, book 3",
            );
            assert.strictEqual(pseudPart?.params[10], null);

            const pseudCustom = docInserts.find(
              (q) => q.params[1] === "custom-book",
            );
            assert.strictEqual(pseudCustom?.params[2], "custom book");

            const unitInserts = fake.queries.filter((q) =>
              q.sql.includes("INSERT INTO corpus_units"),
            );
            assert.isTrue(
              unitInserts.some(
                (q) =>
                  q.params[1] === "i" &&
                  q.params[11] === null &&
                  q.params[12] === "ii",
              ),
            );
            assert.isTrue(
              unitInserts.some(
                (q) =>
                  q.params[1] === "ii" &&
                  q.params[11] === "i" &&
                  q.params[12] === "iii",
              ),
            );
            assert.isTrue(
              unitInserts.some(
                (q) =>
                  q.params[1] === "iii" &&
                  q.params[11] === "ii" &&
                  q.params[12] === null,
              ),
            );

            const passageInserts = fake.queries.filter((q) =>
              q.sql.includes("INSERT INTO corpus_passages"),
            );
            const firstText = passageInserts.find(
              (q) => q.params[4] === "text" && q.params[5] === "i",
            );
            assert.strictEqual(firstText?.params[2], 0);
            assert.strictEqual(firstText?.params[3], "ccel");
            assert.strictEqual(firstText?.params[12], 8);
            assert.strictEqual(firstText?.params[13], false);

            const srefInsert = fake.queries.find((q) =>
              q.sql.includes("INSERT INTO corpus_scriprefs"),
            );
            assert.strictEqual(srefInsert?.params[1], "i");
            assert.strictEqual(srefInsert?.params[2], firstText?.params[0]);
            assert.strictEqual(srefInsert?.params[3], "Ps.23.1");
            assert.strictEqual(srefInsert?.params[4], "Ps 23:1");
            assert.strictEqual(srefInsert?.params[5], 19_023_001);
            assert.strictEqual(srefInsert?.params[6], 19_023_001);

            const bibleDocNoDotDir = join(
              dir,
              "corpus",
              "bible",
              "translations",
              "biblegateway",
              "WEB",
              "Jude",
            );
            mkdirSync(bibleDocNoDotDir, { recursive: true });
            writeFileSync(
              join(bibleDocNoDotDir, "x.xml.gz"),
              gz(
                '<div class="passage-content"><h1 class="bcv">Jude 1</h1><p><span class="text Jude-1-1">Jude.</span></p></div>',
              ),
            );
            const refWorkDir = join(
              dir,
              "corpus",
              "christian",
              "ccel",
              "wace",
              "biodict",
            );
            mkdirSync(refWorkDir, { recursive: true });
            writeFileSync(
              join(refWorkDir, "w.xml.gz"),
              gz(
                `<ThML><ThML.head><DC.Title>BioDict</DC.Title><DC.Language>eng</DC.Language></ThML.head><ThML.body><div1 id="r1" title="Entry"><p>Dictionary entry.</p></div1></ThML.body></ThML>`,
              ),
            );
            const latWorkDir = join(
              dir,
              "corpus",
              "christian",
              "ccel",
              "calvin",
              "institutio1",
            );
            mkdirSync(latWorkDir, { recursive: true });
            writeFileSync(
              join(latWorkDir, "l.xml.gz"),
              gz(
                `<ThML><ThML.head><DC.Title>Institutes</DC.Title><DC.Language>lat</DC.Language></ThML.head><ThML.body><div1 id="l1" title="Cap"><p>Latin.</p></div1></ThML.body></ThML>`,
              ),
            );
            const unlistedDir = join(
              dir,
              "corpus",
              "christian",
              "ccel",
              "unlisted",
              "solo",
            );
            mkdirSync(unlistedDir, { recursive: true });
            writeFileSync(
              join(unlistedDir, "s.xml.gz"),
              gz(
                `<ThML><ThML.head><DC.Title>Solo</DC.Title><DC.Creator sub="Author" scheme="ccel">unlisted</DC.Creator><DC.Language>eng</DC.Language></ThML.head><ThML.body><div1 id="s1" title="One"><p>Solo body.</p></div1></ThML.body></ThML>`,
              ),
            );
            const extraReports = yield* indexCorpus().pipe(
              Effect.provide(layer),
            );
            assert.strictEqual(extraReports.length, 5);
            const unlistedDoc = fake.queries.find(
              (q) =>
                q.sql.includes("INSERT INTO corpus_documents") &&
                q.params[1] === "unlisted/solo",
            );
            assert.strictEqual(unlistedDoc?.params[6], "unlisted");
            assert.strictEqual(unlistedDoc?.params[7], "unlisted");
            assert.strictEqual(unlistedDoc?.params[8], "single");
            assert.deepStrictEqual(unlistedDoc?.params[12], []);
            assert.isTrue(
              fake.queries.some(
                (q) =>
                  q.sql.includes("INSERT INTO corpus_documents") &&
                  q.params[1] === "wace/biodict" &&
                  q.params[8] === "mixed",
              ),
            );
            assert.isFalse(
              fake.queries.some(
                (q) =>
                  q.sql.includes("INSERT INTO corpus_documents") &&
                  q.params[1] === "calvin/institutio1",
              ),
            );
            assert.isFalse(
              fake.queries.some(
                (q) =>
                  q.sql.includes("INSERT INTO corpus_documents") &&
                  q.params[1] === "WEB/Jude",
              ),
            );

            const xrefInserts = fake.queries.filter((q) =>
              q.sql.includes("INSERT INTO bible_cross_references"),
            );
            assert.strictEqual(xrefInserts.length, 2);
            assert.deepStrictEqual(xrefInserts[0]?.params, [
              "John.3.16",
              "Rom.5.8",
              61_003_016,
              61_003_016,
              63_005_008,
              63_005_008,
              99,
            ]);
            assert.isTrue(
              xrefInserts[0]?.sql.includes("($1,$2,$3,$4,$5,$6,$7)"),
            );

            const deleteQuery = fake.queries.find((q) =>
              q.sql.includes(
                "DELETE FROM corpus_documents WHERE source = $1 AND external_id = ANY",
              ),
            );
            assert.deepStrictEqual(deleteQuery?.params, [
              "ccel",
              ["removed/old-book"],
            ]);

            const authorInserts = fake.queries.filter((q) =>
              q.sql.includes("INSERT INTO corpus_authors"),
            );
            assert.strictEqual(authorInserts[0]?.params[0], "augustine");
            assert.strictEqual(authorInserts[0]?.params[1], "Augustine");
          }),
        ({ dir }) =>
          Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
      ),
  );

  it.effect(
    "skips unchanged sha256 CCEL books, refreshes credits, respects --limit/--force, and surfaces errors",
    () =>
      Effect.acquireUseRelease(
        Effect.sync(makeMiniCorpusDir),
        ({ dir, confessSha }) =>
          Effect.gen(function* () {
            const brokenDir = join(
              dir,
              "corpus",
              "christian",
              "ccel",
              "broken",
              "bad",
            );
            mkdirSync(brokenDir, { recursive: true });
            writeFileSync(join(brokenDir, "bad.xml.gz"), Buffer.from("nope"));

            const fake = makeFakeSqlLayer((sql) => {
              if (sql.startsWith("SELECT external_id, sha256, index_version")) {
                return Effect.succeed([
                  {
                    external_id: "augustine/confess",
                    sha256: confessSha,
                    index_version: INDEX_VERSION,
                  },
                  {
                    external_id: "stale/keep-when-limited",
                    sha256: "x",
                    index_version: INDEX_VERSION,
                  },
                ]);
              }
              if (sql.includes("RETURNING id")) {
                return Effect.succeed([{ id: 7 }]);
              }
              return Effect.succeed([]);
            });

            const layer = Layer.mergeAll(
              fake.layer,
              CorpusConfig.layerStatic(dir),
            );

            const limited = yield* indexCorpus({
              source: "ccel",
              limit: 2,
            }).pipe(Effect.provide(layer));
            assert.strictEqual(limited[0]?.unchanged, 1);
            assert.strictEqual(limited[0]?.failed, 1);
            assert.strictEqual(limited[0]?.removed, 0);
            assert.isTrue(limited[0]?.problems[0]?.startsWith("broken/bad:"));

            const refreshQuery = fake.queries.find((q) =>
              q.sql.includes("UPDATE corpus_documents SET"),
            );
            assert.deepStrictEqual(refreshQuery?.params, [
              "augustine/confess",
              "augustine",
              "Augustine",
              "300-600",
              402,
              ["early-church", "latin"],
            ]);

            const forced = yield* indexCorpus({
              source: "ccel",
              force: true,
              limit: 1,
            }).pipe(Effect.provide(layer));
            assert.strictEqual(forced[0]?.indexed, 1);
            assert.strictEqual(forced[0]?.unchanged, 0);

            rmSync(
              join(
                dir,
                "corpus",
                "reference",
                "openbible",
                "cross-references.zip",
              ),
            );
            const missingOb = yield* indexCorpus({ source: "openbible" }).pipe(
              Effect.provide(layer),
            );
            assert.strictEqual(missingOb[0]?.failed, 1);
            assert.strictEqual(missingOb[0]?.problems.length, 1);

            writeFileSync(
              join(
                dir,
                "corpus",
                "reference",
                "openbible",
                "cross-references.zip",
              ),
              Buffer.from("corrupt-zip"),
            );
            const corruptOb = yield* indexCorpus({ source: "openbible" }).pipe(
              Effect.provide(layer),
            );
            assert.strictEqual(corruptOb[0]?.failed, 1);

            writeFileSync(
              join(
                dir,
                "corpus",
                "reference",
                "openbible",
                "cross-references.zip",
              ),
              makeZipBuffer([{ name: "wrong.txt", data: "nope" }]),
            );
            const missingEntry = yield* indexCorpus({
              source: "openbible",
            }).pipe(Effect.provide(layer));
            assert.strictEqual(missingEntry[0]?.failed, 1);
            assert.isTrue(
              missingEntry[0]?.problems[0]?.includes("cross_references.txt"),
            );

            const secondLimited = yield* indexCorpus({
              source: "ccel",
              limit: 1,
            }).pipe(Effect.provide(layer));
            assert.strictEqual(secondLimited[0]?.indexed, 0);
            assert.strictEqual(secondLimited[0]?.unchanged, 1);

            const emptyDir = mkdtempSync(join(tmpdir(), "tuke-empty-corpus-"));
            mkdirSync(join(emptyDir, "corpus"), { recursive: true });
            const emptyReports = yield* indexCorpus({ source: "bible" }).pipe(
              Effect.provide(
                Layer.mergeAll(fake.layer, CorpusConfig.layerStatic(emptyDir)),
              ),
            );
            assert.strictEqual(emptyReports[0]?.indexed, 0);
            rmSync(emptyDir, { recursive: true, force: true });

            const errCases: ReadonlyArray<{
              readonly label: string;
              readonly source: "ccel" | "pseudepigrapha" | "openbible";
              readonly limit?: number;
              readonly match: string;
              readonly msgPart: string;
            }> = [
              {
                label: "author",
                source: "ccel",
                match: "INSERT INTO corpus_authors",
                msgPart: "upsert author",
              },
              {
                label: "hashes",
                source: "ccel",
                match: "SELECT external_id, sha256",
                msgPart: "existing hashes",
              },
              {
                label: "delete",
                source: "ccel",
                match: "DELETE FROM corpus_documents WHERE source",
                msgPart: "remove stale",
              },
              {
                label: "refresh",
                source: "ccel",
                limit: 1,
                match: "UPDATE corpus_documents SET",
                msgPart: "refresh credit",
              },
              {
                label: "insert",
                source: "pseudepigrapha",
                match: "INSERT INTO corpus_documents",
                msgPart: "write",
              },
              {
                label: "openbible",
                source: "openbible",
                match: "INSERT INTO bible_cross_references",
                msgPart: "OpenBible",
              },
            ];

            writeFileSync(
              join(
                dir,
                "corpus",
                "reference",
                "openbible",
                "cross-references.zip",
              ),
              makeZipBuffer([
                {
                  name: "cross_references.txt",
                  data: "From\tTo\tVotes\nGen.1.1\tJohn.1.1\t50\nPs.23.1\tJohn.10.11\t40\n",
                },
              ]),
            );
            const obLimited = yield* indexCorpus({
              source: "openbible",
              limit: 1,
            }).pipe(Effect.provide(layer));
            assert.strictEqual(obLimited[0]?.crossRefs, 1);

            for (const c of errCases) {
              const errFake = makeFakeSqlLayer((sql) => {
                if (sql.includes(c.match)) {
                  return makeConnError(`${c.label} failed`);
                }
                if (sql.startsWith("SELECT external_id, sha256")) {
                  return Effect.succeed([
                    {
                      external_id:
                        c.label === "refresh" ? "augustine/confess" : "gone/x",
                      sha256: c.label === "refresh" ? confessSha : "old",
                      index_version: INDEX_VERSION,
                    },
                  ]);
                }
                if (sql.includes("RETURNING id")) {
                  return Effect.succeed([{ id: 1 }]);
                }
                return Effect.succeed([]);
              });
              const err = yield* indexCorpus({
                source: c.source,
                ...(c.limit !== undefined ? { limit: c.limit } : {}),
              }).pipe(
                Effect.provide(
                  Layer.mergeAll(errFake.layer, CorpusConfig.layerStatic(dir)),
                ),
                Effect.flip,
              );
              assert.strictEqual(err._tag, "CorpusDbError", c.label);
              assert.isTrue(
                err.message.toLowerCase().includes(c.msgPart.toLowerCase()),
                `${c.label}: ${err.message}`,
              );
            }

            const batchDir = mkdtempSync(join(tmpdir(), "tuke-batch-"));
            const psRoot = join(batchDir, "corpus", "pseudepigrapha");
            for (let i = 0; i < 26; i++) {
              const itemDir = join(
                psRoot,
                `work-${String(i).padStart(2, "0")}`,
              );
              mkdirSync(itemDir, { recursive: true });
              writeFileSync(
                join(itemDir, "p.xml.gz"),
                gz(
                  `<div><h2>Work ${i}</h2><p class="bodytext"></p><p>[Chapter 1]</p><p>Line ${i}.</p></div>`,
                ),
              );
            }
            const batchFake = makeFakeSqlLayer((sql) =>
              sql.includes("RETURNING id")
                ? Effect.succeed([{ id: 1 }])
                : Effect.succeed([]),
            );
            const batchRes = yield* indexCorpus({
              source: "pseudepigrapha",
            }).pipe(
              Effect.provide(
                Layer.mergeAll(
                  batchFake.layer,
                  CorpusConfig.layerStatic(batchDir),
                ),
              ),
            );
            assert.strictEqual(batchRes[0]?.indexed, 26);
            assert.strictEqual(
              batchFake.queries.filter((q) => q.sql === "BEGIN").length,
              4,
            );
            if (process.getuid && process.getuid() !== 0) {
              const unreadFile = join(psRoot, "work-00", "p.xml.gz");
              chmodSync(unreadFile, 0o000);
              const unreadRes = yield* indexCorpus({
                source: "pseudepigrapha",
                limit: 1,
              }).pipe(
                Effect.provide(
                  Layer.mergeAll(
                    batchFake.layer,
                    CorpusConfig.layerStatic(batchDir),
                  ),
                ),
              );
              chmodSync(unreadFile, 0o644);
              assert.strictEqual(unreadRes[0]?.failed, 1);
              assert.isTrue(unreadRes[0]?.problems[0]?.includes("work-00"));
            }
            rmSync(batchDir, { recursive: true, force: true });
          }),
        ({ dir }) =>
          Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
      ),
  );
});
