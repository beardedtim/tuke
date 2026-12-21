import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { readBibleGatewayChapter } from "../src/corpus/readers/biblegateway.ts";
import {
  extractAuthorPageInfo,
  loadBookCreditsFile,
  loadCatalogueMetadata,
  parseAuthorYear,
} from "../src/corpus/readers/catalogue.ts";
import {
  collapseWhitespace,
  findAllElements,
  isApparatusTitle,
  isEditorialTitle,
  parseHtmlDoc,
  parseXmlDoc,
} from "../src/corpus/readers/dom.ts";
import {
  extractZipEntryUtf8,
  parseOpenBibleTsv,
} from "../src/corpus/readers/openbible.ts";
import {
  PSEUDEPIGRAPHA_META,
  readPseudepigraphon,
} from "../src/corpus/readers/pseudepigrapha.ts";
import { readSefariaWork } from "../src/corpus/readers/sefaria.ts";
import {
  CCEL_REFERENCE_WORKS,
  ccelPublicationStatus,
  readThmlBook,
  resolveBookCredit,
} from "../src/corpus/readers/thml.ts";
import { gz, makeZipBuffer } from "./helpers/corpus-fixtures.ts";

describe("editorial and apparatus title heuristics", () => {
  it("flags genuine editorial matter without hiding primary patristic works", () => {
    assert.isTrue(isApparatusTitle("Index of Scripture"));
    assert.isTrue(isApparatusTitle("General Index"));
    assert.isFalse(isApparatusTitle("Chapter 1"));

    assert.isTrue(isEditorialTitle("Translator's Preface"));
    assert.isTrue(isEditorialTitle("Prolegomena"));
    assert.isTrue(isEditorialTitle("Introductory Essay by B. B. Warfield"));
    assert.isTrue(isEditorialTitle("Contents of Book III"));
    assert.isTrue(isEditorialTitle("Preface"));
    assert.isFalse(isEditorialTitle(""));

    assert.isFalse(isEditorialTitle("Book I"));
    assert.isFalse(isEditorialTitle("Book VI"));
    assert.isFalse(isEditorialTitle("Life of Antony"));
    assert.isFalse(isEditorialTitle("Life of Constantine"));
    assert.isFalse(isEditorialTitle("Life of S. Hilarion"));
    assert.isFalse(isEditorialTitle("Festal Letters"));
    assert.isFalse(isEditorialTitle("Oration in Praise of Constantine"));
  });
});

describe("CCEL ThML reader & credit rules", () => {
  it("classifies publication statuses and book credits accurately", () => {
    assert.strictEqual(CCEL_REFERENCE_WORKS.size, 42);
    assert.strictEqual(
      ccelPublicationStatus("bible/kjv", "eng"),
      "excluded:bible",
    );
    assert.strictEqual(
      ccelPublicationStatus("calvin/institutio1", "lat"),
      "excluded:language:lat",
    );
    assert.strictEqual(
      ccelPublicationStatus("wace/biodict", "eng"),
      "excluded:reference-work",
    );
    assert.strictEqual(
      ccelPublicationStatus("augustine/confess", "eng"),
      "in_scope",
    );

    assert.deepStrictEqual(
      resolveBookCredit({
        externalId: "schaff/npnf102",
        status: "in_scope",
        creators: [],
        hasHymns: false,
        listed: {
          person: "augustine",
          by: "claude-draft",
          note: "City of God",
        },
      }),
      {
        credit: "single",
        reason: "listed in book-credits.toml",
        authorId: "augustine",
      },
    );

    assert.strictEqual(
      resolveBookCredit({
        externalId: "wace/biodict",
        status: "excluded:reference-work",
        creators: [],
        hasHymns: false,
      }).credit,
      "mixed",
    );
    assert.strictEqual(
      resolveBookCredit({
        externalId: "wesley/hymn",
        status: "in_scope",
        creators: [],
        hasHymns: true,
      }).reason,
      "hymnal",
    );
    assert.strictEqual(
      resolveBookCredit({
        externalId: "anonymous/heidelberg",
        status: "in_scope",
        creators: [],
        hasHymns: false,
      }).credit,
      "anonymous",
    );
    assert.strictEqual(
      resolveBookCredit({
        externalId: "ccel/guide",
        status: "in_scope",
        creators: [],
        hasHymns: false,
        authorKind: "group",
      }).reason,
      "filed under an organisation",
    );
    assert.strictEqual(
      resolveBookCredit({
        externalId: "pair/work",
        status: "in_scope",
        creators: [
          { sub: "Author", scheme: "short-form", text: "Alice" },
          { sub: "Author", scheme: "short-form", text: "Bob" },
        ],
        hasHymns: false,
      }).reason,
      "2 authors listed",
    );
    assert.strictEqual(
      resolveBookCredit({
        externalId: "schaff/anf01",
        status: "in_scope",
        creators: [{ sub: "Editor", scheme: "ccel", text: "schaff" }],
        hasHymns: false,
      }).reason,
      "filed under its editor, compiler or translator",
    );
    assert.strictEqual(
      resolveBookCredit({
        externalId: "augustine/confess",
        status: "in_scope",
        creators: [{ sub: "Author", scheme: "ccel", text: "augustine" }],
        hasHymns: false,
      }).credit,
      "single",
    );
  });

  it.effect(
    "parses ThML units, notes, scripRefs, tables, poetry, and skips indexes",
    () =>
      Effect.gen(function* () {
        const xml = `
        <ThML>
          <ThML.head>
            <DC.Title>Confessions Sample</DC.Title>
            <DC.Creator sub="Author" scheme="ccel">augustine</DC.Creator>
            <DC.Language>eng</DC.Language>
          </ThML.head>
          <ThML.body>
            <div1 id="pref" title="Translator's Preface">
              <p>An editorial note about this edition.</p>
            </div1>
            <div1 id="i" title="Life of Antony">
              <h2 id="h">Opening</h2>
              <p>Great art Thou, O Lord, as in <scripRef passage="Ps.145.3">Psalm 145:3</scripRef>.<note>First footnote.</note></p>
              <blockquote><p>Quoted prayer.<br/>Continued.</p></blockquote>
              <ul><li>First point.</li><li>Second point.</li></ul>
              <l>Sing praise to God.</l>
              <table><tr><th>Creed</th><th>Clause</th></tr><tr><td>Nicene</td><td>One God</td></tr></table>
              <pb n="1"/>
              <index subject="ignored"/>
              <hymn id="hm" firstline="Glory be">Hymn text.</hymn>
            </div1>
            <div1 id="idx" title="Index of Scripture">
              <p>Should be dropped completely.</p>
            </div1>
            <div1 id="i" title="Repeated">
              <p>Second section sharing id.</p>
            </div1>
          </ThML.body>
        </ThML>`;

        const parsed = yield* readThmlBook(gz(xml));
        assert.strictEqual(parsed.title, "Confessions Sample");
        assert.strictEqual(parsed.language, "eng");
        assert.strictEqual(parsed.hasHymns, true);
        assert.strictEqual(parsed.creators.length, 1);

        const prefUnit = parsed.units.find((u) => u.unitKey === "pref");
        assert.strictEqual(prefUnit?.editorial, true);

        const lifeUnit = parsed.units.find((u) => u.unitKey === "i");
        assert.strictEqual(lifeUnit?.editorial, false);
        assert.deepStrictEqual(lifeUnit?.notes, ["First footnote."]);
        assert.isTrue(lifeUnit?.blocks.some((b) => b.kind === "blockquote"));
        assert.isTrue(lifeUnit?.blocks.some((b) => b.kind === "list"));
        assert.isTrue(lifeUnit?.blocks.some((b) => b.kind === "poetry"));
        assert.isTrue(lifeUnit?.blocks.some((b) => b.kind === "table"));
        assert.isTrue(
          lifeUnit?.blocks.some(
            (b) =>
              b.kind === "blockquote" && b.text === "Quoted prayer. Continued.",
          ),
        );
        assert.isTrue(
          parsed.passages.some((p) =>
            p.body.includes("Creed | Clause\nNicene | One God"),
          ),
        );

        assert.strictEqual(
          parsed.units.find((u) => u.unitKey === "idx"),
          undefined,
        );
        assert.isTrue(parsed.units.some((u) => u.unitKey === "i~1"));

        assert.strictEqual(parsed.scripRefs.length, 1);
        assert.strictEqual(parsed.scripRefs[0]?.osisRef, "Ps.145.3");
        assert.strictEqual(parsed.scripRefs[0]?.unitKey, "i");
      }),
  );

  it.effect(
    "returns CorpusParseError on invalid gzip or missing ThML.body",
    () =>
      Effect.gen(function* () {
        const badGz = yield* readThmlBook(Buffer.from("not-gzip")).pipe(
          Effect.flip,
        );
        assert.strictEqual(badGz._tag, "CorpusParseError");

        const noBody = yield* readThmlBook(
          gz("<ThML><ThML.head/></ThML>"),
        ).pipe(Effect.flip);
        assert.strictEqual(noBody._tag, "CorpusParseError");
        assert.isTrue(noBody.message.includes("ThML.body"));
      }),
  );
});

describe("Bible Gateway HTML reader", () => {
  it.effect(
    "extracts headings, verses, poetry, words of Jesus, and linked footnotes",
    () =>
      Effect.gen(function* () {
        const html = `
        <div class="passage-display"><span class="translation">Public Domain Test</span></div>
        <div class="passage-content">
          <h1 class="bcv">Psalm 23</h1>
          <h3>The Good Shepherd</h3>
          <div class="poetry">
            <span class="text Ps-23-1" id="en-1"><sup class="versenum">1 </sup>The Lord is my shepherd.<sup class="footnote" data-fn="#fn-1">[a]</sup></span>
            <span class="text Ps-23-1"><br/>I shall not want.</span>
          </div>
          <p><span class="text Ps-23-2"><span class="woj">Peace to you.</span></span></p>
          <div class="footnotes"><ol>
            <li id="fn-1"><a href="#en-1">a</a><span class="footnote-text">Lit. I lack nothing.</span></li>
            <li id="fn-2"><a href="#missing">b</a><span class="footnote-text">Chapter note.</span></li>
          </ol></div>
          <div class="crossrefs">ignored</div>
        </div>`;

        const chapter = yield* readBibleGatewayChapter(gz(html), "Ps", "23");
        assert.strictEqual(chapter.label, "Psalm 23");
        assert.strictEqual(chapter.translation, "Public Domain Test");
        assert.strictEqual(chapter.unit.unitKey, "Ps.23");
        assert.deepStrictEqual(chapter.unit.notes, [
          "Lit. I lack nothing.",
          "Chapter note.",
        ]);

        const textPassages = chapter.passages.filter((p) => p.kind === "text");
        assert.strictEqual(textPassages.length, 2);
        assert.strictEqual(textPassages[0]?.ref, "Ps.23.1");
        assert.strictEqual(
          textPassages[0]?.body,
          "The Lord is my shepherd. I shall not want.",
        );
        assert.strictEqual(
          chapter.unit.blocks.find((b) => b.kind === "poetry")?.kind,
          "poetry",
        );

        const notePassages = chapter.passages.filter((p) => p.kind === "note");
        assert.strictEqual(notePassages.length, 2);
        assert.strictEqual(notePassages[0]?.ref, "Ps.23.1");
        assert.strictEqual(notePassages[1]?.ref, "Ps.23");
      }),
  );

  it.effect("returns CorpusParseError when passage-content is absent", () =>
    Effect.gen(function* () {
      const err = yield* readBibleGatewayChapter(
        gz("<html><body>empty</body></html>"),
        "John",
        "3",
      ).pipe(Effect.flip);
      assert.strictEqual(err._tag, "CorpusParseError");
    }),
  );
});

describe("Sefaria JSON reader", () => {
  it.effect(
    "parses Talmud Daf numbering, inline footnotes, and complex dicts",
    () =>
      Effect.gen(function* () {
        const talmud = {
          title: "Berakhot",
          categories: ["Talmud", "Bavli"],
          sectionNames: ["Daf", "Line"],
          text: [
            [],
            [],
            [
              'From when may one recite the Shema?<sup class="footnote-marker">1</sup><i class="footnote">Note on evening recitation.</i>',
            ],
          ],
        };

        const parsed = yield* readSefariaWork(gz(JSON.stringify(talmud)));
        assert.strictEqual(parsed.collection?.key, "bavli");
        assert.strictEqual(parsed.units[0]?.kind, "daf");
        assert.strictEqual(parsed.units[0]?.title, "Daf 2a");
        assert.strictEqual(parsed.passages[0]?.ref, "Berakhot 2a:1");
        assert.strictEqual(
          parsed.passages[0]?.body,
          "From when may one recite the Shema?",
        );
        assert.strictEqual(parsed.passages[1]?.kind, "note");
        assert.strictEqual(
          parsed.passages[1]?.body,
          "Note on evening recitation.",
        );

        const complex = {
          title: "Midrash Sample",
          categories: ["Midrash", "Aggadah"],
          sectionNames: ["Section"],
          text: { Bereshit: [["Opening line."]] },
        };
        const parsedComplex = yield* readSefariaWork(
          gz(JSON.stringify(complex)),
        );
        assert.strictEqual(parsedComplex.collection?.key, "midrash-aggadah");
        assert.strictEqual(
          parsedComplex.passages[0]?.ref,
          "Midrash Sample, Bereshit 1:1",
        );
      }),
  );

  it.effect("rejects invalid JSON or missing required fields", () =>
    Effect.gen(function* () {
      const badJson = yield* readSefariaWork(gz("{bad")).pipe(Effect.flip);
      assert.strictEqual(badJson._tag, "CorpusParseError");

      const missing = yield* readSefariaWork(
        gz(JSON.stringify({ title: "NoText" })),
      ).pipe(Effect.flip);
      assert.strictEqual(missing._tag, "CorpusParseError");
    }),
  );
});

describe("Pseudepigrapha reader", () => {
  it.effect(
    "parses Wesley HTML, boilerplate filtering, Contents editorial flag, and Wikisource JSON",
    () =>
      Effect.gen(function* () {
        assert.strictEqual(PSEUDEPIGRAPHA_META["1-enoch"]?.[0], "1 Enoch");
        const wesleyHtml = `
        <div>
          <h2>1 Enoch</h2>
          <p class="bodytext"></p>
          <p>Edited by Wesley Center webmaster</p>
          <p>[Chapter 1]</p>
          <p>1 1 The words of the blessing of Enoch.</p>
          <p>2. A Psalm of Solomon.</p>
          <p>Sing a new song.</p>
        </div>`;

        const wesley = yield* readPseudepigraphon(gz(wesleyHtml), "Psalm");
        assert.strictEqual(wesley.title, "1 Enoch");
        assert.isTrue(
          wesley.passages.every((p) => !p.body.includes("webmaster")),
        );
        assert.isTrue(
          wesley.units.some((u) => u.title.includes("Psalm of Solomon")),
        );

        const wiki = {
          parse: {
            title: "Sibylline Oracles/Book 3",
            text: {
              "*": '<div><h2>Contents of Book 3</h2><p>Editor summary.</p><h2>Book 3</h2><p>Main oracle text.<sup class="reference">[1]</sup></p><ol class="references"><li><span class="reference-text">Wiki footnote.</span></li></ol></div>',
            },
          },
        };
        const wikiParsed = yield* readPseudepigraphon(gz(JSON.stringify(wiki)));
        assert.strictEqual(wikiParsed.title, "Book 3");
        const contentsUnit = wikiParsed.units.find(
          (u) => u.title === "Contents of Book 3",
        );
        assert.strictEqual(contentsUnit?.editorial, true);
        assert.isTrue(
          wikiParsed.passages.some(
            (p) => p.kind === "note" && p.body === "Wiki footnote.",
          ),
        );
      }),
  );

  it.effect("rejects empty pages and invalid Wikisource JSON", () =>
    Effect.gen(function* () {
      const emptyErr = yield* readPseudepigraphon(gz("<div></div>")).pipe(
        Effect.flip,
      );
      assert.strictEqual(emptyErr._tag, "CorpusParseError");

      const jsonErr = yield* readPseudepigraphon(gz("{oops")).pipe(Effect.flip);
      assert.strictEqual(jsonErr._tag, "CorpusParseError");
    }),
  );
});

describe("OpenBible ZIP and TSV reader", () => {
  it.effect(
    "extracts deflate and stored ZIP entries and parses cross-references",
    () =>
      Effect.gen(function* () {
        const tsv = [
          "From Verse\tTo Verse\tVotes\t#OpenBible",
          "# comment line",
          "Gen.1.1\tJohn.1.1\t140",
          "Rom.8.28\tPs.23.1-Ps.23.2\t55",
          "BadBook.1.1\tJohn.1.1\t5",
          "Gen.1.1\tJohn.1.2\tnotanumber",
        ].join("\n");

        const deflatedZip = makeZipBuffer([
          { name: "cross_references.txt", data: tsv, method: 8 },
        ]);
        const extracted = yield* extractZipEntryUtf8(
          deflatedZip,
          "cross_references.txt",
        );
        const refs = parseOpenBibleTsv(extracted);
        assert.strictEqual(refs.length, 2);
        assert.strictEqual(refs[0]?.fromRef, "Gen.1.1");
        assert.strictEqual(refs[0]?.toRef, "John.1.1");
        assert.strictEqual(refs[0]?.votes, 140);
        assert.strictEqual(refs[1]?.toRef, "Ps.23.1-Ps.23.2");

        const storedZip = makeZipBuffer([
          { name: "other.txt", data: "hi", method: 0 },
        ]);
        assert.strictEqual(
          yield* extractZipEntryUtf8(storedZip, "other.txt"),
          "hi",
        );

        const missing = yield* extractZipEntryUtf8(
          storedZip,
          "missing.txt",
        ).pipe(Effect.flip);
        assert.strictEqual(missing._tag, "CorpusParseError");

        const badZip = yield* extractZipEntryUtf8(
          Buffer.from("not a zip"),
          "cross_references.txt",
        ).pipe(Effect.flip);
        assert.strictEqual(badZip._tag, "CorpusParseError");
      }),
  );
});

function makeCatDirs(dir: string, authors: ReadonlyArray<string>) {
  const catDir = join(dir, "catalogue");
  const corpusDir = join(dir, "corpus");
  mkdirSync(join(catDir, "drafts", "ccel", "_shared"), { recursive: true });
  mkdirSync(join(corpusDir, "reference", "wikidata"), { recursive: true });
  for (const author of authors) {
    mkdirSync(join(corpusDir, "christian", "ccel", "_authors", author), {
      recursive: true,
    });
  }
  return { catDir, corpusDir };
}

describe("catalogue loaders", () => {
  it("parses CCEL author page dates and names", () => {
    assert.strictEqual(parseAuthorYear("AD 354"), 354);
    assert.strictEqual(parseAuthorYear("25 BC"), -24);
    assert.strictEqual(parseAuthorYear("AD 500 to AD 599"), 549);
    assert.strictEqual(parseAuthorYear("unknown"), null);
    assert.strictEqual(parseAuthorYear("1"), null);

    const info = extractAuthorPageInfo(
      '<h1 property="dc:subject">St. Augustine</h1><span property="http://dbpedia.org/property/birthDate">AD 354</span><span property="http://dbpedia.org/property/deathDate">AD 430</span>',
      "augustine",
    );
    assert.deepStrictEqual(info, {
      name: "St. Augustine",
      bornYear: 354,
      diedYear: 430,
    });
  });

  it.effect(
    "loads optional catalogue TOML, author HTML, and Wikidata snapshots cleanly",
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() => mkdtempSync(join(tmpdir(), "tuke-cat-test-"))),
        (dir) =>
          Effect.gen(function* () {
            const { catDir, corpusDir } = makeCatDirs(dir, ["augustine"]);

            writeFileSync(
              join(catDir, "book-credits.toml"),
              '[books."schaff/npnf101"]\nperson = "augustine"\nby = "claude-draft"\nnote = "Confessions"\n',
              "utf8",
            );
            writeFileSync(
              join(catDir, "drafts", "ccel", "_shared", "people.toml"),
              '[[agents]]\nid = "ccel"\nkind = "group"\nname = "CCEL"\n',
              "utf8",
            );
            writeFileSync(
              join(catDir, "tradition-drafts.toml"),
              '[[traditions]]\nperson = "augustine"\ntradition = "early-church"\nfamily = "latin"\n',
              "utf8",
            );
            writeFileSync(
              join(catDir, "wikidata-overrides.toml"),
              '[people.augustine]\nqid = "Q8018"\n',
              "utf8",
            );
            writeFileSync(
              join(
                corpusDir,
                "christian",
                "ccel",
                "_authors",
                "augustine",
                "page.html.gz",
              ),
              gz(
                '<h1 property="dc:subject">Augustine of Hippo</h1><span property="http://dbpedia.org/property/birthDate">AD 354</span><span property="http://dbpedia.org/property/deathDate">AD 430</span>',
              ),
            );
            writeFileSync(
              join(corpusDir, "reference", "wikidata", "augustine.json"),
              JSON.stringify({
                entity: {
                  qid: "Q8018",
                  born: 354,
                  died: 430,
                  religions: [{ qid: "Q9592" }],
                  languages: [{ label: "Latin" }],
                },
              }),
              "utf8",
            );

            const meta = yield* loadCatalogueMetadata({
              catalogueDir: catDir,
              corpusDir,
            });
            assert.strictEqual(
              meta.bookCredits.get("schaff/npnf101")?.person,
              "augustine",
            );
            assert.strictEqual(meta.authors.get("ccel")?.kind, "group");
            assert.strictEqual(meta.authors.get("augustine")?.era, "300-600");
            assert.deepStrictEqual(meta.authors.get("augustine")?.traditions, [
              "early-church",
              "latin",
            ]);
            assert.strictEqual(
              meta.authors.get("augustine")?.wikidataQid,
              "Q8018",
            );

            writeFileSync(
              join(catDir, "bad-credits.toml"),
              '[books."x/y"]\nperson = ""\nby = "a"\nnote = "b"\n',
              "utf8",
            );
            const badErr = yield* loadBookCreditsFile(
              join(catDir, "bad-credits.toml"),
            ).pipe(Effect.flip);
            assert.strictEqual(badErr._tag, "CorpusParseError");

            const missingCredits = yield* loadBookCreditsFile(
              join(catDir, "does-not-exist.toml"),
            );
            assert.strictEqual(missingCredits.size, 0);

            writeFileSync(
              join(catDir, "bad-syntax.toml"),
              "books = [unclosed",
              "utf8",
            );
            const syntaxErr = yield* loadBookCreditsFile(
              join(catDir, "bad-syntax.toml"),
            ).pipe(Effect.flip);
            assert.strictEqual(syntaxErr._tag, "CorpusParseError");

            writeFileSync(
              join(catDir, "bad-table.toml"),
              'books = "not-a-table"\n',
              "utf8",
            );
            const tableErr = yield* loadBookCreditsFile(
              join(catDir, "bad-table.toml"),
            ).pipe(Effect.flip);
            assert.strictEqual(tableErr._tag, "CorpusParseError");

            const readDirErr = yield* loadBookCreditsFile(catDir).pipe(
              Effect.flip,
            );
            assert.strictEqual(readDirErr._tag, "CorpusParseError");

            assert.strictEqual(parseAuthorYear(""), null);
            assert.strictEqual(parseAuthorYear("AD 500 to unknown"), null);
            assert.strictEqual(parseAuthorYear("no digits here"), null);
            assert.deepStrictEqual(
              extractAuthorPageInfo("<div>no header</div>", "fallback-id"),
              { name: "fallback-id", bornYear: null, diedYear: null },
            );

            // Exercise optional missing catalogue directory
            const emptyMeta = yield* loadCatalogueMetadata({
              catalogueDir: join(dir, "absent-cat"),
              corpusDir: join(dir, "absent-corpus"),
            });
            assert.strictEqual(emptyMeta.bookCredits.size, 0);
            assert.strictEqual(emptyMeta.authors.size, 0);
          }),
        (dir) =>
          Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
      ),
  );
});

describe("additional reader edge cases", () => {
  it.effect(
    "covers ThML table sections, nested scripRefs, poetry, and blockquote headings",
    () =>
      Effect.gen(function* () {
        const xml = `
        <ThML>
          <ThML.head><DC.Title/></ThML.head>
          <ThML.body>
            <div1 title="No Id Section">
              <blockquote><p>Lead quote</p><h3>Nested Heading</h3><p>After heading</p></blockquote>
              <table><thead><tr><th>A</th></tr></thead><tbody><tr><td>B</td></tr></tbody><tfoot><tr><td>C</td></tr></tfoot></table>
              <scripRef parsed="Rom.8.28">Romans 8:28</scripRef>
              <scripRef>Heb.11.1</scripRef>
              <verse>Line one.</verse>
              <div2 id="sub" title="Preface"><p>Inner editorial.</p></div2>
            </div1>
          </ThML.body>
        </ThML>`;
        const parsed = yield* readThmlBook(gz(xml));
        assert.strictEqual(parsed.units[0]?.unitKey, "@1");
        assert.isTrue(
          parsed.units[0]?.blocks.some(
            (b) => b.kind === "table" && b.rows.length === 3,
          ),
        );
        assert.isTrue(
          parsed.units[0]?.blocks.some((b) => b.kind === "blockquote"),
        );
        assert.isTrue(parsed.scripRefs.some((s) => s.osisRef === "Rom.8.28"));
        assert.isTrue(parsed.scripRefs.some((s) => s.osisRef === "Heb.11.1"));
        assert.strictEqual(
          parsed.units.find((u) => u.unitKey === "sub")?.editorial,
          true,
        );
      }),
  );

  it.effect(
    "covers Bible Gateway psalm titles, verse ranges, and empty lines",
    () =>
      Effect.gen(function* () {
        const html = `
        <div class="passage-content">
          <h3 class="psalm-title"><span class="text Ps-1-1">A Psalm</span></h3>
          <div class="indent-1"><span class="text Ps-1-1-Ps-1-2">  </span><span class="text Ps-1-2">Blessed<sup class="crossreference">x</sup></span></div>
          <h2><span><h3>Ignored nested</h3></span></h2>
        </div>`;
        const chapter = yield* readBibleGatewayChapter(gz(html), "Ps", "1");
        assert.isTrue(chapter.passages.length >= 1);
        assert.strictEqual(chapter.unit.unitKey, "Ps.1");
      }),
  );

  it.effect(
    "covers Sefaria missing text, empty arrays, and plain-text segments",
    () =>
      Effect.gen(function* () {
        const work = {
          title: "Simple Work",
          categories: ["Mishnah"],
          sectionNames: ["Chapter", "Verse"],
          text: [[], ["", "Plain line without HTML."]],
        };
        const parsed = yield* readSefariaWork(gz(JSON.stringify(work)));
        assert.strictEqual(
          parsed.passages[0]?.body,
          "Plain line without HTML.",
        );
        assert.strictEqual(parsed.units[0]?.title, "Chapter 2");

        const badText = yield* readSefariaWork(
          gz(JSON.stringify({ title: "Bad", text: 42 })),
        ).pipe(Effect.flip);
        assert.strictEqual(badText._tag, "CorpusParseError");
      }),
  );

  it.effect(
    "covers Pseudepigrapha plain-string Wikisource JSON and dropped tags",
    () =>
      Effect.gen(function* () {
        const wiki = {
          parse: {
            title: "Simple Title",
            text: '<div class="ws-noexport">Skip me</div><style>.x{}</style><p>1. First verse text.</p><p>2-3. Combined verses.</p><p>Plain follow-up line.</p>',
          },
        };
        const parsed = yield* readPseudepigraphon(gz(JSON.stringify(wiki)));
        assert.strictEqual(parsed.title, "Simple Title");
        assert.isTrue(
          parsed.passages.every((p) => !p.body.includes("Skip me")),
        );
        assert.isTrue(parsed.passages.length >= 1);
      }),
  );

  it.effect(
    "covers Bible Gateway full block shapes, headings, ranges, and cleanText rules",
    () =>
      Effect.gen(function* () {
        const html = `
        <div class="passage-content">
          <h3 class="chapter">Chapter 1</h3>
          <h2>First Heading</h2>
          <p><span class="text Gen-1-1-Gen-1-2" id="v1"><sup class="versenum">1</sup>In the beginning , God said “ peace ” !<sup class="footnote" data-fn="#fn-a">[a]</sup><sup class="footnote" data-fn="#fn-a">[dup]</sup></span></p>
          <p><span class="text Gen-1-3">Let there be light.<span class="text Gen-1-4">Nested ignored.</span></span></p>
          <div class="indent-2"><span class="text Gen-1-5"><span class="woj">Follow me.</span></span></div>
          <h2>Second Heading</h2>
          <h4><span>Second Inner</span></h4>
          <p><span class="text Gen-1-6">Final verse.</span></p>
          <div class="footnotes"><ol>
            <li id="fn-a"><a href="#v1">a</a><span class="footnote-text">First note.</span></li>
            <li id="fn-b"><a href="#v1">b</a><span class="footnote-text">Linked via href.</span></li>
          </ol></div>
        </div>`;
        const chapter = yield* readBibleGatewayChapter(gz(html), "Gen", "1");
        assert.strictEqual(chapter.label, "Gen 1");
        assert.strictEqual(chapter.translation, "");
        const headings = chapter.unit.blocks.filter(
          (b) => b.kind === "heading",
        );
        assert.deepStrictEqual(
          headings.map((h) => h.text),
          ["First Heading", "Second Inner"],
        );
        const firstPara = chapter.unit.blocks.find(
          (b) => b.kind === "paragraph",
        );
        assert.strictEqual(
          firstPara?.kind === "paragraph" ? firstPara.ref : "",
          "Gen.1.1-Gen.1.2",
        );
        assert.strictEqual(
          firstPara?.kind === "paragraph" ? firstPara.label : "",
          "Gen 1:1\u20132",
        );
        assert.deepStrictEqual(
          firstPara?.kind === "paragraph" ? firstPara.noteRefs : [],
          [1, 2],
        );
        const poetry = chapter.unit.blocks.find((b) => b.kind === "poetry");
        assert.strictEqual(
          poetry?.kind === "poetry" ? poetry.wordsOfJesus : false,
          true,
        );
        assert.isFalse(chapter.passages.some((p) => p.ref === "Gen.1.4"));
        assert.strictEqual(
          chapter.passages[0]?.body,
          "In the beginning , God said \u201c peace \u201d !",
        );
      }),
  );

  it.effect(
    "covers Pseudepigrapha headings, sections, numbered lines, lists, quotes, and bare JSON",
    () =>
      Effect.gen(function* () {
        const bareJson = {
          title: "Bare Work",
          text: `<div>
            <h1>Bare Work</h1>
            <h3>Sub Part</h3>
            <p>Intro to sub part.</p>
            <script>var x=1;</script>
            <noscript>no</noscript>
            <span class="wst-header">hdr</span>
            <span class="mw-editsection">[edit]</span>
            <span class="pagenum">p1</span>
            <span class="mw-cite-backlink">^</span>
            <p>[Section 2]</p>
            <p>Section two body.</p>
            <p>12.</p>
            <p>12 3 First verse line.</p>
            <blockquote>Quoted oracle.</blockquote>
            <ul><li>List item.</li></ul>
          </div>`,
        };
        const parsed = yield* readPseudepigraphon(gz(JSON.stringify(bareJson)));
        assert.strictEqual(parsed.title, "Bare Work");
        assert.isTrue(parsed.units.some((u) => u.title === "Sub Part"));
        assert.isTrue(parsed.units.some((u) => u.title === "Section 2"));
        assert.isTrue(
          parsed.passages.every(
            (p) =>
              !p.body.includes("var x=1") &&
              !p.body.includes("[edit]") &&
              !p.body.includes("hdr"),
          ),
        );
        assert.isTrue(
          parsed.passages.some((p) => p.body.includes("First verse line")),
        );
        assert.isTrue(
          parsed.passages.some((p) => p.body.includes("Quoted oracle")),
        );
        assert.isTrue(
          parsed.passages.some((p) => p.body.includes("List item")),
        );
      }),
  );

  it.effect(
    "covers OpenBible multi-entry ZIP, bad headers, unsupported methods, and TSV edges",
    () =>
      Effect.gen(function* () {
        const multiZip = makeZipBuffer([
          { name: "first.txt", data: "skip", method: 0 },
          {
            name: "cross_references.txt",
            data: "\nGen.1.1\tJohn.1.1\t0\nGen.1.1\tPs.1.1\t-5\nOnlyOneCol\nGen.1.1\t\t3\n\tJohn.1.1\t3\n",
            method: 8,
          },
        ]);
        const text = yield* extractZipEntryUtf8(
          multiZip,
          "cross_references.txt",
        );
        const refs = parseOpenBibleTsv(text);
        assert.strictEqual(refs.length, 2);
        assert.strictEqual(refs[0]?.votes, 0);
        assert.strictEqual(refs[1]?.votes, -5);

        const badMethod = makeZipBuffer([
          { name: "cross_references.txt", data: "hi", method: 0 },
        ]);
        // Corrupt compression method to 99 in both CD and LFH
        const cdIdx = badMethod.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
        badMethod.writeUInt16LE(99, cdIdx + 10);
        badMethod.writeUInt16LE(99, 8);
        assert.strictEqual(
          (yield* extractZipEntryUtf8(badMethod, "cross_references.txt").pipe(
            Effect.flip,
          ))._tag,
          "CorpusParseError",
        );

        const badLfh = makeZipBuffer([
          { name: "cross_references.txt", data: "hi", method: 0 },
        ]);
        badLfh.writeUInt32LE(0xdeadbeef, 0);
        assert.strictEqual(
          (yield* extractZipEntryUtf8(badLfh, "cross_references.txt").pipe(
            Effect.flip,
          ))._tag,
          "CorpusParseError",
        );

        const badDeflate = makeZipBuffer([
          { name: "cross_references.txt", data: "hello world", method: 8 },
        ]);
        const pos = 30 + "cross_references.txt".length;
        badDeflate[pos] = (badDeflate[pos] ?? 0) ^ 0xff;
        assert.strictEqual(
          (yield* extractZipEntryUtf8(badDeflate, "cross_references.txt").pipe(
            Effect.flip,
          ))._tag,
          "CorpusParseError",
        );
      }),
  );

  it.effect(
    "covers Sefaria <br> spacing, >400 word splitting, footnote-only segments, and ThML title fallback",
    () =>
      Effect.gen(function* () {
        const longSeg = Array.from({ length: 420 }, (_, i) => `word${i}`).join(
          " ",
        );
        const work = {
          title: "Long Work",
          categories: ["Talmud", "Bavli"],
          sectionNames: ["Daf", "Line"],
          text: [
            [
              'Line one<br/>line two.<sup class="footnote-marker">1</sup><i class="footnote">Note<br/>two.</i>',
              '<i class="footnote">Only a note.</i>',
              longSeg,
            ],
          ],
        };
        const parsed = yield* readSefariaWork(gz(JSON.stringify(work)));
        assert.strictEqual(parsed.units[0]?.title, "Daf 1a");
        assert.strictEqual(parsed.passages[0]?.body, "Line one line two.");
        assert.strictEqual(parsed.passages[1]?.body, "Note two.");
        assert.isTrue(parsed.passages.some((p) => p.body === "Only a note."));
        assert.isTrue(
          parsed.passages.some((p) => p.label.endsWith("(part 1)")),
        );
        assert.isTrue(
          parsed.passages.some((p) => p.label.endsWith("(part 2)")),
        );

        const thml = yield* readThmlBook(
          gz(
            `<ThML><ThML.head><title>Fallback Title</title><DC.Creator sub="Translator">Trans</DC.Creator></ThML.head><ThML.body><hymn id="h1" title="Hymn Title"><p>Verse<note/></p></hymn><div1 id="d1" title="S"><h2/><table><tr/></table></div1></ThML.body></ThML>`,
          ),
        );
        assert.strictEqual(thml.title, "Fallback Title");
        assert.strictEqual(thml.units[0]?.kind, "hymn");
        assert.strictEqual(thml.units[0]?.title, "Hymn Title");
        assert.deepStrictEqual(thml.units[0]?.notes, []);

        assert.strictEqual(
          resolveBookCredit({
            externalId: "hyp/work",
            status: "in_scope",
            creators: [],
            hasHymns: false,
            authorKind: "hypothetical",
          }).credit,
          "single",
        );
        assert.strictEqual(parseAuthorYear("AD 25"), 25);
        assert.strictEqual(parseAuthorYear("25"), null);
        assert.strictEqual(parseAuthorYear("30"), 30);
        assert.strictEqual(parseAuthorYear("100 BC"), -99);
        assert.strictEqual(parseAuthorYear("Unknown"), null);

        const doc = parseHtmlDoc(
          "<div><script>1</script><style>a{}</style><p>hi\t\nthere</p></div>",
        );
        assert.strictEqual(collapseWhitespace("  a\t\nb  "), "a b");
        assert.strictEqual(
          findAllElements(
            doc.children,
            (el) => el.name === "script" || el.name === "style",
          ).length,
          2,
        );
      }),
  );

  it.effect(
    "covers catalogue uncompressed .html pages, hypothetical kind, malformed entries, and Wikidata fallback",
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() => mkdtempSync(join(tmpdir(), "tuke-cat-edge-"))),
        (dir) =>
          Effect.gen(function* () {
            const { catDir, corpusDir } = makeCatDirs(dir, ["hyp", "wdonly"]);
            writeFileSync(
              join(catDir, "drafts", "ccel", "_shared", "people.toml"),
              '[[agents]]\nid = "hyp"\nkind = "hypothetical"\nname = "Hypothetical Group"\n[[agents]]\nid = ""\n',
            );
            writeFileSync(
              join(catDir, "tradition-drafts.toml"),
              '[[traditions]]\nperson = ""\ntradition = "latin"\n',
            );
            writeFileSync(
              join(catDir, "wikidata-overrides.toml"),
              '[people.wdonly]\nqid = "Q123"\n[people.bad]\nfoo = 1\n',
            );
            writeFileSync(
              join(
                corpusDir,
                "christian",
                "ccel",
                "_authors",
                "hyp",
                "bio.html",
              ),
              '<h1 property="dc:subject">Hyp Author</h1>',
            );
            writeFileSync(
              join(
                corpusDir,
                "christian",
                "ccel",
                "_authors",
                "wdonly",
                "bio.html",
              ),
              '<h1 property="dc:subject">WD Author</h1><span property="http://dbpedia.org/property/birthDate">AD 1509</span>',
            );
            writeFileSync(
              join(corpusDir, "reference", "wikidata", "wdonly.json"),
              JSON.stringify({
                entity: {
                  qid: "Q123",
                  religions: [{ qid: "Q75809" }],
                },
              }),
            );
            const meta = yield* loadCatalogueMetadata({
              catalogueDir: catDir,
              corpusDir,
            });
            assert.strictEqual(meta.authors.get("hyp")?.kind, "hypothetical");
            assert.strictEqual(
              meta.authors.get("hyp")?.name,
              "Hypothetical Group",
            );
            assert.deepStrictEqual(meta.authors.get("wdonly")?.traditions, [
              "lutheran",
              "protestant",
            ]);
            assert.strictEqual(meta.authors.get("wdonly")?.era, "1500-1660");
            assert.strictEqual(meta.authors.get("wdonly")?.wikidataQid, "Q123");
          }),
        (dir) =>
          Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
      ),
  );

  it.effect(
    "covers complete editorial matrix, cross-chapter BG ranges, ZIP extra/comment fields, and deep reader outputs",
    () =>
      Effect.gen(function* () {
        for (const ed of [
          "Editor's Preface",
          "Translator's Prefatory Note",
          "Prefatory Essay",
          "Foreword",
          "Advertisement",
          "Biographical Sketch",
          "Memoir of Calvin",
          "To the Reader",
          "Title Page",
          "Table of Contents",
          "Supplementary Notes",
          "Elucidation",
          "Note by the Translator",
          "American Editor's Note",
          "Appendix — Notes",
          "Dedication.",
          "Introduction: Overview",
        ]) {
          assert.isTrue(isEditorialTitle(ed), ed);
        }
        for (const nonEd of [
          "Chapter 1: Preface to Life",
          "The Book of Introductions",
        ]) {
          assert.isFalse(isEditorialTitle(nonEd), nonEd);
        }
        assert.isTrue(CCEL_REFERENCE_WORKS.has("schaff/encyc13a"));
        assert.isTrue(CCEL_REFERENCE_WORKS.has("herbermann/cathen16"));
        assert.strictEqual(
          resolveBookCredit({
            externalId: "augustine/mixroles",
            status: "in_scope",
            creators: [
              { sub: "Author", scheme: "ccel", text: "augustine" },
              { sub: "Editor", scheme: "ccel", text: "augustine" },
            ],
            hasHymns: false,
          }).credit,
          "single",
        );

        const bg = yield* readBibleGatewayChapter(
          gz(
            `<div class="passage-display"><span class="translation">Test Bible</span></div><div class="passage-content"><h1 class="bcv">Genesis 1</h1><h5>Sub</h5><div class="poetry"><span class="text Gen-1-31-Gen-2-1" id="v31">End<br/>start<sup class="footnote">[x]</sup></span></div><div class="footnotes"><ol><li id="fn-empty"><span class="footnote-text">   </span></li><li><span class="footnote-text">no id</span></li></ol></div></div>`,
          ),
          "Gen",
          "1",
        );
        assert.strictEqual(bg.label, "Genesis 1");
        assert.strictEqual(bg.passages[0]?.ref, "Gen.1.31-Gen.2.1");
        assert.strictEqual(bg.passages[0]?.label, "Genesis 1:31\u20132:1");
        assert.deepStrictEqual(bg.unit.notes, []);

        const srefWork = yield* readSefariaWork(
          gz(
            JSON.stringify({
              title: "Direct",
              categories: ["Talmud", "Bavli"],
              sectionNames: ["Daf", "Line"],
              text: [[], ["Daf 1b <i>kept</i><sup>mark</sup>"]],
            }),
          ),
        );
        assert.strictEqual(srefWork.units[0]?.title, "Daf 1b");
        assert.strictEqual(srefWork.passages[0]?.body, "Daf 1b keptmark");

        const directText = yield* readSefariaWork(
          gz(
            JSON.stringify({
              title: "Solo",
              categories: [],
              sectionNames: [],
              text: "Direct line.",
            }),
          ),
        ).pipe(Effect.flip);
        assert.strictEqual(directText._tag, "CorpusParseError");

        const ps = yield* readPseudepigraphon(
          gz(
            `<div><h1>Title</h1><h2>Same</h2><h2>Same</h2><link/><meta/><p>Book 1</p><p>Book one body.</p><p>1\u20132. Short title</p><p>1\u20132. This sentence has far more than fifteen separate words so it must remain regular paragraph text instead of chapter.</p><p>5. Regular sentence.</p><p class="ws-poem-stanza">Stanza line.</p><p>Northwest Nazarene</p><p>Copyright 1999</p><p>Clarendon Press</p><ol class="references"><li><span class="reference-text">End note.</span></li></ol></div>`,
          ),
        );
        assert.isTrue(ps.units.some((u) => u.title === "Book 1"));
        assert.isTrue(
          ps.units.some((u) => u.title === "1\u20132. Short title"),
        );
        assert.deepStrictEqual(ps.units[0]?.notes, []);
        assert.deepStrictEqual(ps.units[ps.units.length - 1]?.notes, [
          "End note.",
        ]);
        assert.isTrue(
          ps.passages.every(
            (p) =>
              !p.body.includes("Northwest Nazarene") &&
              !p.body.includes("Copyright 1999") &&
              !p.body.includes("Clarendon Press"),
          ),
        );

        // Multi-entry ZIP with non-zero extraLen and commentLen in CD entry #1
        const rawZip = makeZipBuffer([
          { name: "a.txt", data: "skip", method: 0 },
          {
            name: "cross_references.txt",
            data: "From\tTo\tVotes\n# ignore\nGen.1.1\tJohn.1.1\t77\n",
            method: 0,
          },
        ]);
        const cd1 = rawZip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
        const cd2 = rawZip.indexOf(
          Buffer.from([0x50, 0x4b, 0x01, 0x02]),
          cd1 + 4,
        );
        const eocd = rawZip.indexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
        const patched = Buffer.concat([
          rawZip.subarray(0, cd2),
          Buffer.from("EXCM"),
          rawZip.subarray(cd2),
        ]);
        patched.writeUInt16LE(2, cd1 + 30);
        patched.writeUInt16LE(2, cd1 + 32);
        patched.writeUInt32LE(
          patched.readUInt32LE(eocd + 4 + 12) + 4,
          eocd + 4 + 12,
        );
        const extracted = yield* extractZipEntryUtf8(
          patched,
          "cross_references.txt",
        );
        assert.deepStrictEqual(parseOpenBibleTsv(extracted), [
          {
            fromRef: "Gen.1.1",
            toRef: "John.1.1",
            fromStartKey: 1_001_001,
            fromEndKey: 1_001_001,
            toStartKey: 61_001_001,
            toEndKey: 61_001_001,
            votes: 77,
          },
        ]);

        assert.strictEqual(parseAuthorYear("AD 10"), 10);
        assert.strictEqual(parseAuthorYear("10"), null);
        assert.strictEqual(parseAuthorYear("200 BC to 100 BC"), -149);

        const badCd = Buffer.from(rawZip);
        badCd.writeUInt32LE(0xdeadbeef, cd1);
        assert.strictEqual(
          (yield* extractZipEntryUtf8(badCd, "cross_references.txt").pipe(
            Effect.flip,
          ))._tag,
          "CorpusParseError",
        );
      }),
  );

  it.effect(
    "covers remaining thml, pseudepigrapha, biblegateway, catalogue, and sefaria survivor assertions",
    () =>
      Effect.acquireUseRelease(
        Effect.sync(() => mkdtempSync(join(tmpdir(), "tuke-rdr-mut-"))),
        (dir) =>
          Effect.gen(function* () {
            const thml = yield* readThmlBook(
              gz(
                `<ThML><ThML.head><DC.Title>Rich</DC.Title><DC.Language>eng</DC.Language><DC.Language>lat</DC.Language></ThML.head><ThML.body><div1 id="d1" title="Top"><h1/><h3 class="x">H3</h3><h4/><h5>H5</h5><h6>H6</h6><p>Intro<note>N1</note></p><blockquote>Quote<note>N2</note></blockquote><l>Poem<note>N3</note></l><ul><li>One</li><li>Two</li></ul><insertIndex/><img src="a"/><stanza><lg><dt>Term</dt><dd>Def</dd></lg></stanza><div2 id="d2" title="D2"><div3 id="d3" title="D3"><div4 id="d4" title="D4"><div5 id="d5" title="D5"><div6 id="d6" title="D6"><p>Deep</p></div6></div5></div4></div3></div2><hymn id="hm2" firstline="First Line"><p>Hymn body</p></hymn></div1></ThML.body></ThML>`,
              ),
            );
            assert.strictEqual(thml.language, "eng");
            const d1 = thml.units.find((u) => u.unitKey === "d1");
            assert.deepStrictEqual(
              d1?.blocks.map((b) => b.kind),
              [
                "heading",
                "heading",
                "heading",
                "paragraph",
                "blockquote",
                "poetry",
                "list",
                "paragraph",
                "paragraph",
              ],
            );
            assert.deepStrictEqual(d1?.blocks[0], {
              kind: "heading",
              level: 3,
              text: "H3",
            });
            assert.deepStrictEqual(d1?.blocks[3], {
              kind: "paragraph",
              text: "Intro [1]",
              noteRefs: [1],
            });
            assert.deepStrictEqual(d1?.blocks[4], {
              kind: "blockquote",
              text: "Quote [2]",
              noteRefs: [2],
            });
            assert.deepStrictEqual(d1?.blocks[5], {
              kind: "poetry",
              lines: ["Poem [3]"],
              noteRefs: [3],
            });
            assert.deepStrictEqual(d1?.blocks[6], {
              kind: "list",
              items: ["One", "Two"],
            });
            assert.strictEqual(
              thml.units.find((u) => u.unitKey === "d6")?.depth,
              6,
            );
            assert.strictEqual(
              thml.units.find((u) => u.unitKey === "hm2")?.title,
              "First Line",
            );
            assert.strictEqual(
              resolveBookCredit({
                externalId: "pair/two",
                status: "in_scope",
                creators: [
                  { sub: "Author", scheme: "ccel", text: "pair" },
                  { sub: "Translator", scheme: "short-form", text: "Other" },
                ],
                hasHymns: false,
              }).credit,
              "single",
            );

            const bg = yield* readBibleGatewayChapter(
              gz(
                `<div class="passage-display"><span class="translation">KJV</span></div><div class="passage-content"><h1 class="bcv">Psalm 23</h1><h2><span><span class="text Ps-23-99">skip</span></span>Ignored Heading</h2><h3 class="psalm-title"><span class="text Ps-23-1">A psalm</span></h3><h6>H6</h6><div class="crossrefs">cross skip</div><div class="indent-1"><span class="text Ps-23-2" id="v2">Still waters<br/>here.<sup class="footnote" data-fn="#fn1">[a]</sup></span></div><div class="footnotes"><ol><li id="fn1"><a href="#v2">a</a><span class="footnote-text">Lit. quiet.</span></li></ol></div></div>`,
              ),
              "Ps",
              "23",
            );
            assert.strictEqual(bg.label, "Psalm 23");
            assert.strictEqual(bg.passages[0]?.label, "Psalm 23:1");
            assert.strictEqual(bg.passages[0]?.startVerseKey, 19_023_001);
            assert.strictEqual(bg.passages[1]?.body, "Still waters here.");
            assert.isFalse(bg.passages.some((p) => p.ref === "Ps.23.99"));
            assert.isFalse(bg.passages.some((p) => p.body.includes("cross")));
            const bgAlt = yield* readBibleGatewayChapter(
              gz(
                `<div class="passage-content"><h1 class="bcv">Intro</h1><p><span class="text 1Cor-13-4-1Cor-13-7">Love is patient.</span></p></div>`,
              ),
              "1Cor",
              "13",
            );
            assert.strictEqual(bgAlt.passages[0]?.label, "Intro:4\u20137");
            const bgMismatch = yield* readBibleGatewayChapter(
              gz(
                `<div class="passage-content"><h1 class="bcv">Psalm 99</h1><p><span class="text Ps-23-1">Lord.</span></p></div>`,
              ),
              "Ps",
              "23",
            );
            assert.strictEqual(bgMismatch.passages[0]?.label, "Psalm 99:1");
            const bgCrossCh = yield* readBibleGatewayChapter(
              gz(
                `<div class="passage-content"><h1 class="bcv">Psalm 23</h1><p><span class="text Ps-24-1">Cross.</span></p></div>`,
              ),
              "Ps",
              "23",
            );
            assert.strictEqual(bgCrossCh.passages[0]?.label, "Psalm 24:1");
            const bgNoHashFn = yield* readBibleGatewayChapter(
              gz(
                `<div class="passage-content"><p><span class="text Gen-1-1">Alpha<sup class="footnote" data-fn="fnh">[a]</sup></span><span class="text Gen-1-2"><sup class="footnote" data-fn="fnh">[dup]</sup>Beta</span></p><div class="footnotes"><ol><li id="fnh"><a href="#missing">a</a><span class="footnote-text">No hash note<sup class="versenum">1</sup>.</span></li></ol></div></div>`,
              ),
              "Gen",
              "1",
            );
            assert.strictEqual(
              bgNoHashFn.passages.find((p) => p.kind === "note")?.ref,
              "Gen.1.1",
            );
            assert.strictEqual(
              bgNoHashFn.passages.find((p) => p.kind === "note")?.body,
              "No hash note1.",
            );

            const ps = yield* readPseudepigraphon(
              gz(
                `<div>Bare root text.<h4>H4</h4><h5>H5</h5><h6>H6</h6><p>Sub text.</p><p>Psalm 3</p><p>Psalm 3</p><dd>DD text.</dd><dt>DT text.</dt><pre>PRE text.</pre><p>2. A Psalm of Solomon.</p><p>Song.</p><p>report errors</p><p>Red numbers identify</p><p>Black numbers within</p><p>Edited and adapted</p><p>From The Apocrypha and Pseudepigrapha</p><p>Translated from Greek manuscripts by</p><p>University Press, 1913)</p><p>prepared and edited by</p></div>`,
              ),
              "Psalm",
            );
            assert.isTrue(
              ps.passages.some((p) => p.body.includes("Bare root text.")),
            );
            assert.isTrue(ps.passages.some((p) => p.body.includes("DD text.")));
            assert.isTrue(ps.passages.some((p) => p.body.includes("DT text.")));
            assert.isTrue(
              ps.passages.some((p) => p.body.includes("PRE text.")),
            );
            assert.isTrue(
              ps.units.some((u) => u.title === "2. A Psalm of Solomon."),
            );
            for (const bp of [
              "report errors",
              "Red numbers identify",
              "Black numbers within",
              "Edited and adapted",
              "From The Apocrypha",
              "Translated from Greek",
              "University Press, 1913)",
              "prepared and edited by",
            ]) {
              assert.isFalse(
                ps.passages.some((p) => p.body.includes(bp)),
                bp,
              );
            }

            const sefDict = yield* readSefariaWork(
              gz(
                JSON.stringify({
                  title: "Dict",
                  categories: ["Midrash", "Aggadah"],
                  sectionNames: ["Daf", "Line"],
                  text: {
                    PartA: [
                      ['Line<i class="footnote">   </i>', "   "],
                      ["Second section line"],
                    ],
                  },
                }),
              ),
            );
            assert.strictEqual(sefDict.units[0]?.title, "PartA, Chapter 1");
            assert.strictEqual(sefDict.units[0]?.kind, "chapter");
            assert.strictEqual(sefDict.passages.length, 2);
            const sefArrRoot = yield* readSefariaWork(gz("[]")).pipe(
              Effect.flip,
            );
            assert.strictEqual(sefArrRoot._tag, "CorpusParseError");

            const { catDir, corpusDir } = makeCatDirs(dir, ["plain", "draft"]);
            writeFileSync(
              join(catDir, "drafts", "ccel", "_shared", "people.toml"),
              '[[agents]]\nid = "plain"\nkind = "person"\nname = "Plain Person"\n[[agents]]\nid = "draft"\nkind = "person"\nname = "Draft Person"\n[[agents]]\nfoo = 1\n',
            );
            writeFileSync(
              join(catDir, "tradition-drafts.toml"),
              '[[traditions]]\nperson = "draft"\ntradition = "catholic"\n[[traditions]]\nperson = "x"\n',
            );
            writeFileSync(
              join(catDir, "wikidata-overrides.toml"),
              '[people.plain]\nqid = "Q1"\n',
            );
            writeFileSync(
              join(
                corpusDir,
                "christian",
                "ccel",
                "_authors",
                "plain",
                "ignore.txt",
              ),
              "skip",
            );
            writeFileSync(
              join(
                corpusDir,
                "christian",
                "ccel",
                "_authors",
                "plain",
                "bio.html",
              ),
              '<h1>Not subject</h1><span property="http://dbpedia.org/property/birthDate">AD 100 to AD 200</span>',
            );
            writeFileSync(
              join(corpusDir, "reference", "wikidata", "plain.json"),
              JSON.stringify({ entity: { qid: "Q1", floruit: 150 } }),
            );
            writeFileSync(
              join(corpusDir, "reference", "wikidata", "bad.json"),
              JSON.stringify({ nope: true }),
            );
            const meta = yield* loadCatalogueMetadata({
              catalogueDir: catDir,
              corpusDir,
            });
            assert.deepStrictEqual(meta.authors.get("plain"), {
              id: "plain",
              name: "Plain Person",
              kind: "person",
              bornYear: 150,
              diedYear: null,
              activeYear: 150,
              era: "to-300",
              traditions: [],
              wikidataQid: "Q1",
            });
            assert.deepStrictEqual(meta.authors.get("draft")?.traditions, [
              "catholic",
            ]);

            const finalThml = yield* readThmlBook(
              gz(
                `<ThML><ThML.head><DC.Title>Args</DC.Title></ThML.head><ThML.body><div1 id="a1" title="A"><argument>Arg text.</argument><attr>Attr text.</attr><hymn id="hm3"><p>No title</p></hymn></div1></ThML.body></ThML>`,
              ),
            );
            const headlessThml = yield* readThmlBook(
              gz(
                `<ThML><ThML.body><div1 id="h1" title="H"><p>Body.</p></div1></ThML.body></ThML>`,
              ),
            );
            assert.strictEqual(headlessThml.title, "");
            assert.strictEqual(headlessThml.language, "");
            assert.deepStrictEqual(headlessThml.creators, []);
            assert.strictEqual(
              resolveBookCredit({
                externalId: "x/y",
                status: "in_scope",
                creators: [
                  { sub: "Author", scheme: "short-form", text: "   " },
                  { sub: "Author", scheme: "short-form", text: "Alice" },
                ],
                hasHymns: false,
              }).credit,
              "single",
            );
            assert.strictEqual(
              finalThml.units.find((u) => u.unitKey === "hm3")?.title,
              "",
            );
            assert.deepStrictEqual(
              finalThml.units.find((u) => u.unitKey === "a1")?.blocks,
              [
                { kind: "paragraph", text: "Arg text." },
                { kind: "paragraph", text: "Attr text." },
              ],
            );
            assert.strictEqual(
              resolveBookCredit({
                externalId: "x/y",
                status: "in_scope",
                creators: [
                  { sub: null, scheme: "short-form", text: "A" },
                  { sub: "Author", scheme: "ccel", text: "B" },
                ],
                hasHymns: false,
              }).credit,
              "single",
            );

            const finalBg = yield* readBibleGatewayChapter(
              gz(
                `<div class="passage-content"><p><span class="text Gen-1-1" id="g1">Plain<sup>2</sup><sup class="footnote" data-fn="#f1">[a]</sup></span><span class="text Gen-1-2"><span class="footnote" data-fn="#f1">not sup</span><sup class="footnote" data-fn="#f1">[dup]</sup>Second</span></p><div class="footnotes"><ol><li id="f1"><a href="#g1">a</a><span class="footnote-text">Only v1.</span></li></ol></div></div>`,
              ),
              "Gen",
              "1",
            );
            assert.strictEqual(finalBg.passages[0]?.body, "Plain2");
            assert.strictEqual(
              finalBg.passages.find((p) => p.kind === "note")?.ref,
              "Gen.1.1",
            );
            assert.strictEqual(finalBg.unit.blocks[0]?.kind, "paragraph");

            const finalPs = yield* readPseudepigraphon(
              gz(
                `<div><h2>Exact</h2><p>Line<sup>2</sup><sup class="reference">[1]</sup></p><p>12.</p><p>12 3 Verse three.</p><p>12.</p></div>`,
              ),
            );
            assert.isTrue(
              finalPs.passages.some((p) => p.body.includes("Line2")),
            );
            assert.isFalse(
              finalPs.passages.some((p) => p.body.includes("[1]")),
            );
            assert.isTrue(
              finalPs.passages.some((p) => p.body === "3 Verse three."),
            );
            assert.strictEqual(finalPs.units.length, 2);
            assert.strictEqual(finalPs.units[0]?.title, "Exact");
            assert.strictEqual(finalPs.units[1]?.title, "Chapter 12");

            const finalSef = yield* readSefariaWork(
              gz(
                JSON.stringify({
                  title: "S",
                  categories: ["Mishnah"],
                  sectionNames: ["Chapter", "Verse"],
                  text: [["No note", 'With note<i class="footnote">N</i>']],
                }),
              ),
            );
            assert.deepStrictEqual(finalSef.units[0]?.blocks, [
              {
                kind: "paragraph",
                text: "No note",
                ref: "S 1:1",
                label: "S 1:1",
              },
              {
                kind: "paragraph",
                text: "With note",
                ref: "S 1:2",
                label: "S 1:2",
                noteRefs: [1],
              },
            ]);
            assert.strictEqual(parseAuthorYear("AD 15"), 15);
            assert.strictEqual(parseAuthorYear("15"), null);

            // Final precision matrix for thml, bg, pseud, catalogue, openbible, sefaria
            const extraThml = yield* readThmlBook(
              gz(
                `<ThML><ThML.head><DC.Title>Extra</DC.Title></ThML.head><ThML.body><div1 id="x" title="X"><ThML.head><p>skip</p></ThML.head><table><tr></tr></table><p>Keep.</p>Trailing bare text</div1></ThML.body></ThML>`,
              ),
            );
            assert.deepStrictEqual(extraThml.units[0]?.blocks, [
              { kind: "paragraph", text: "Keep." },
              { kind: "paragraph", text: "Trailing bare text" },
            ]);
            const extraBg = yield* readBibleGatewayChapter(
              gz(
                `<div class="passage-content"><h1 class="bcv">23</h1><h3 class="chapter"><span class="text Ps-23-1">Ch</span></h3><h3><span class="text Ps-23-2">Skip</span></h3><div class="text Ps-23-3">Div ignored</div><div class="poetry"><span class="text Ps-23-4">P1<sup class="footnote" data-fn="">[e]</sup></span></div><div class="indent-2"><span class="text Ps-23-5">P2</span></div></div>`,
              ),
              "Ps",
              "23",
            );
            assert.deepStrictEqual(
              extraBg.passages.map((p) => p.ref),
              ["Ps.23.4", "Ps.23.5"],
            );
            assert.isTrue(
              extraBg.unit.blocks
                .filter((b) => b.kind === "poetry")
                .every((b) => b.kind === "poetry"),
            );
            assert.strictEqual(
              extraBg.unit.blocks.filter((b) => b.kind === "poetry").length,
              2,
            );
            const extraPs = yield* readPseudepigraphon(
              gz(
                `<div id="outer">Outside noise.</div><div><p class="bodytext"></p><h2>   </h2>Wesley Center<p>[Chapter 2 ]</p><p>2. A Chapter of Enoch</p><p>1\u20132. one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen</p><p>Normal.</p><ol class="references"><li><span class="reference-text">   </span></li></ol></div>`,
              ),
              "Chapter",
            );
            const headingHierarchy = yield* readPseudepigraphon(
              gz(
                `<div><h2>Doc Title</h2><h1>Top H1</h1><p>One</p><h2>Top H2</h2><p>Two</p><h3>Sub H3</h3><p>Three</p><h4>Sub H4</h4><p>Four</p><h5>Sub H5</h5><p>Five</p><h6>Sub H6</h6><p>Six</p></div>`,
              ),
            );
            assert.strictEqual(headingHierarchy.title, "Doc Title");
            assert.deepStrictEqual(
              headingHierarchy.units.map((u) => u.sectionPath),
              [
                ["Top H1"],
                ["Top H2"],
                ["Top H2", "Sub H3"],
                ["Top H2", "Sub H4"],
                ["Top H2", "Sub H5"],
                ["Top H2", "Sub H6"],
              ],
            );
            const blockAndDropPs = yield* readPseudepigraphon(
              gz(
                `<div><style>sdrop</style><script>jdrop</script><link/><meta/><noscript>ndrop</noscript><dd>DD <span>joined</span>.</dd><dt>DT <span>joined</span>.</dt><pre>PRE <span>joined</span>.</pre><blockquote>Quote <span>joined</span>.</blockquote><ul><li>Item <span>joined</span>.</li></ul></div>`,
              ),
            );
            assert.deepStrictEqual(
              blockAndDropPs.units[0]?.blocks.map((b) =>
                b.kind === "paragraph" ? b.text : "",
              ),
              [
                "DD joined.",
                "DT joined.",
                "PRE joined.",
                "Quote joined.",
                "Item joined.",
              ],
            );
            for (const dropped of ["sdrop", "jdrop", "ndrop"]) {
              assert.isFalse(
                blockAndDropPs.passages.some((p) => p.body.includes(dropped)),
                dropped,
              );
            }
            const bgNestAndSkip = yield* readBibleGatewayChapter(
              gz(
                `<div class="passage-content"><div class="text"><span class="text Gen-1-1">Keep in div</span></div><span class="other"><span class="text Gen-1-2">Keep in span</span></span><span class="text Gen-1-3">Outer<span class="text Gen-1-4">Nested</span></span><span class="text Gen-1-5">Fn<sup class="other" data-fn="#fn-x">1</sup><span class="footnote" data-fn="#fn-x">2</span><sup class="footnote" data-fn="#a#b">3</sup></span><div class="footnotes"><span class="text Gen-1-88">Fn leak</span><ol><li id="a#b"><span class="footnote-text">Hash note</span></li><li id="fn-x"><span class="footnote-text">Unattached</span></li></ol></div><div class="crossrefs"><span class="text Gen-1-89">Cr leak</span></div></div>`,
              ),
              "Gen",
              "1",
            );
            assert.deepStrictEqual(
              bgNestAndSkip.passages
                .filter((p) => p.kind === "text")
                .map((p) => p.ref),
              ["Gen.1.1", "Gen.1.2", "Gen.1.3", "Gen.1.5"],
            );
            assert.strictEqual(
              bgNestAndSkip.passages.find((p) => p.body === "Hash note")?.ref,
              "Gen.1.5",
            );
            assert.strictEqual(
              bgNestAndSkip.passages.find((p) => p.body === "Unattached")?.ref,
              "Gen.1",
            );
            const obCommentAndPad = parseOpenBibleTsv(
              "From\tTo\tVotes\n# Gen.1.1\tJohn.1.1\t99\n\n  Gen.1.1  \t  John.1.2  \t 12 \n",
            );
            assert.strictEqual(obCommentAndPad.length, 1);
            assert.strictEqual(obCommentAndPad[0]?.fromRef, "Gen.1.1");
            assert.strictEqual(obCommentAndPad[0]?.toRef, "John.1.2");
            assert.strictEqual(obCommentAndPad[0]?.votes, 12);
            assert.isFalse(
              extraPs.passages.some((p) => p.body.includes("Outside noise")),
            );
            assert.isTrue(extraPs.units.some((u) => u.title === "Chapter 2"));
            assert.isTrue(
              extraPs.units.some((u) => u.title.includes("fourteen fifteen")),
            );
            assert.isFalse(
              extraPs.passages.some((p) => p.body.includes("Wesley Center")),
            );
            assert.isTrue(
              extraPs.passages.some((p) =>
                p.body.includes("2. A Chapter of Enoch"),
              ),
            );
            assert.strictEqual(
              extraPs.passages.filter((p) => p.kind === "note").length,
              0,
            );
            const badWikiObj = yield* readPseudepigraphon(
              gz(JSON.stringify({ parse: { title: "X", text: {} } })),
            ).pipe(Effect.flip);
            assert.strictEqual(badWikiObj._tag, "CorpusParseError");

            const xmlDoc = parseXmlDoc("<ThML.body>A &amp; B</ThML.body>");
            const xmlEl = findAllElements(
              xmlDoc,
              (el) => el.name === "ThML.body",
            );
            assert.strictEqual(xmlEl.length, 1);
            assert.strictEqual(
              (xmlEl[0]?.children[0] as { data?: string } | undefined)?.data,
              "A & B",
            );
            const htmlDoc = parseHtmlDoc("<DIV CLASS='x'>A &amp; B</DIV>");
            const htmlEl = findAllElements(htmlDoc, (el) => el.name === "div");
            assert.strictEqual(htmlEl[0]?.attribs.class, "x");
            assert.strictEqual(
              (htmlEl[0]?.children[0] as { data?: string } | undefined)?.data,
              "A & B",
            );

            assert.strictEqual(isEditorialTitle("Translators Preface"), true);
            assert.strictEqual(isEditorialTitle("Editors Preface"), true);
            assert.strictEqual(isEditorialTitle("TitlePage"), true);
            assert.strictEqual(
              isEditorialTitle("American Reviser Preface"),
              true,
            );
            assert.strictEqual(
              extractAuthorPageInfo(
                '<p property="dc:subject">No</p><h1 property="other">No</h1>',
                "fb",
              ).name,
              "fb",
            );
            assert.deepStrictEqual(
              parseOpenBibleTsv(
                "From\tTo\tVotes\n\n  Gen.1.1 \t John.1.1 \t 5 \nGen.1.1\tJohn.1.2\n",
              ),
              [
                {
                  fromRef: "Gen.1.1",
                  toRef: "John.1.1",
                  fromStartKey: 1_001_001,
                  fromEndKey: 1_001_001,
                  toStartKey: 61_001_001,
                  toEndKey: 61_001_001,
                  votes: 5,
                },
                {
                  fromRef: "Gen.1.1",
                  toRef: "John.1.2",
                  fromStartKey: 1_001_001,
                  fromEndKey: 1_001_001,
                  toStartKey: 61_001_002,
                  toEndKey: 61_001_002,
                  votes: 0,
                },
              ],
            );
            assert.strictEqual(
              (yield* extractZipEntryUtf8(
                Buffer.alloc(21),
                "cross_references.txt",
              ).pipe(Effect.flip))._tag,
              "CorpusParseError",
            );
            const sef1d = yield* readSefariaWork(
              gz(
                JSON.stringify({
                  title: "Title",
                  categories: [],
                  sectionNames: ["Verse"],
                  text: ["Solo verse."],
                }),
              ),
            );
            assert.strictEqual(sef1d.units[0]?.unitKey, "Title");
            assert.deepStrictEqual(sef1d.units[0]?.sectionPath, ["Title"]);
            assert.strictEqual(sef1d.passages[0]?.ref, "Title 1");

            const badCatDir = mkdtempSync(join(tmpdir(), "tuke-cat-mal-"));
            try {
              const { catDir: mc, corpusDir: mcorp } = makeCatDirs(badCatDir, [
                "wdback",
              ]);
              writeFileSync(
                join(mc, "drafts", "ccel", "_shared", "people.toml"),
                'agents = ["bad", { id = "only-id" }, { name = "only-name" }]\n',
              );
              writeFileSync(
                join(mc, "tradition-drafts.toml"),
                'traditions = ["bad", { person = "p" }, { tradition = "t" }]\n',
              );
              writeFileSync(
                join(mc, "wikidata-overrides.toml"),
                '[people]\nbadstr = "x"\n',
              );
              writeFileSync(
                join(
                  mcorp,
                  "christian",
                  "ccel",
                  "_authors",
                  "wdback",
                  "only.txt",
                ),
                "skip",
              );
              writeFileSync(
                join(
                  mcorp,
                  "christian",
                  "ccel",
                  "_authors",
                  "wdback",
                  "bio.html",
                ),
                '<h1 property="dc:subject">Backfill Author</h1>',
              );
              writeFileSync(
                join(mcorp, "reference", "wikidata", "wdback.json"),
                JSON.stringify({
                  entity: { qid: "Q99", born: 400, died: 470 },
                }),
              );
              const malMeta = yield* loadCatalogueMetadata({
                catalogueDir: mc,
                corpusDir: mcorp,
              });
              assert.strictEqual(malMeta.authors.get("wdback")?.bornYear, 400);
              assert.strictEqual(malMeta.authors.get("wdback")?.diedYear, 470);
              assert.strictEqual(malMeta.authors.get("wdback")?.era, "300-600");
              assert.strictEqual(malMeta.authors.get("only-id"), undefined);
              assert.strictEqual(malMeta.authors.get("badstr"), undefined);
            } finally {
              rmSync(badCatDir, { recursive: true, force: true });
            }
          }),
        (dir) =>
          Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
      ),
  );
});
