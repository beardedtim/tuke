import { assert, describe, it } from "@effect/vitest";
import {
  CorpusItemNotFoundError,
  InvalidCorpusQueryError,
  InvalidScriptureRefError,
} from "@tuke/api-contract";
import { Effect, Option } from "effect";
import {
  chunkBlocks,
  computePassageFingerprint,
  computePassageUuids,
  MAX_WORDS,
  PASSAGE_NAMESPACE,
  splitBlock,
  uuidV5,
} from "../src/corpus/chunk.ts";
import {
  CorpusDbError,
  CorpusDirectoryMissingError,
  CorpusParseError,
} from "../src/corpus/errors.ts";
import {
  BIBLE_BOOKS,
  lookupBibleBook,
  parseScriptureRef,
  tryParseScriptureRef,
  verseKey,
} from "../src/corpus/osis.ts";
import {
  activeYear,
  collectionForCategories,
  deriveTraditions,
  ERAS,
  eraByKey,
  eraFor,
  PUBLIC_TO_STORED_SOURCE,
  SCHISM_YEAR,
  SEFARIA_COLLECTIONS,
  SOURCE_SPECS,
  STORED_TO_PUBLIC_SOURCE,
  searchTraditionKeys,
  sourceSpec,
  TRADITION_KEYS,
  traditionNames,
} from "../src/corpus/taxonomy.ts";

describe("corpus taxonomy", () => {
  it("resolves eras across all Cambridge History boundaries", () => {
    assert.strictEqual(ERAS.length, 9);
    assert.strictEqual(eraFor(200).key, "to-300");
    assert.strictEqual(eraFor(299).key, "to-300");
    assert.strictEqual(eraFor(300).key, "300-600");
    assert.strictEqual(eraFor(599).key, "300-600");
    assert.strictEqual(eraFor(600).key, "600-1100");
    assert.strictEqual(eraFor(1100).key, "1100-1500");
    assert.strictEqual(eraFor(1500).key, "1500-1660");
    assert.strictEqual(eraFor(1517).key, "1500-1660");
    assert.strictEqual(eraFor(1660).key, "1660-1815");
    assert.strictEqual(eraFor(1815).key, "1815-1914");
    assert.strictEqual(eraFor(1914).key, "1914-2000");
    assert.strictEqual(eraFor(1999).key, "1914-2000");
    assert.strictEqual(eraFor(2000).key, "since-2000");
    assert.strictEqual(eraFor(2026).key, "since-2000");
    assert.strictEqual(eraByKey("1500-1660")?.start, 1500);
    assert.strictEqual(eraByKey("unknown"), undefined);
  });

  it("computes activeYear with documented priority rules", () => {
    assert.deepStrictEqual(activeYear({ born: 354, died: 430 }), {
      year: 402,
      how: "middle of adult life",
    });
    assert.deepStrictEqual(activeYear({ born: 500, died: 400, floruit: 450 }), {
      year: 450,
      how: "floruit",
    });
    assert.deepStrictEqual(activeYear({ died: 420 }), {
      year: 410,
      how: "ten years before death",
    });
    assert.deepStrictEqual(activeYear({ born: 1509 }), {
      year: 1549,
      how: "forty years after birth",
    });
    assert.strictEqual(activeYear({}), undefined);
    assert.strictEqual(activeYear({ born: Number.NaN }), undefined);
    assert.strictEqual(
      activeYear({ died: Number.POSITIVE_INFINITY }),
      undefined,
    );
    assert.strictEqual(activeYear({ floruit: Number.NaN }), undefined);
    assert.strictEqual(
      activeYear({ born: Number.NaN, died: 420 })?.how,
      "ten years before death",
    );
    assert.deepStrictEqual(activeYear({ born: 400, died: 400 }), {
      year: 410,
      how: "middle of adult life",
    });
    assert.deepStrictEqual(activeYear({ born: 400, died: 300 }), {
      year: 290,
      how: "ten years before death",
    });
    assert.deepStrictEqual(
      deriveTraditions(
        {
          religions: [
            { qid: "Q82708", start: 1800, end: null },
            { qid: "Q9592", start: null, end: 1850 },
          ],
        },
        1850,
      ),
      [
        {
          tradition: "catholic",
          family: null,
          startYear: null,
          endYear: 1850,
        },
        {
          tradition: "protestant",
          family: "anglican",
          startYear: 1800,
          endYear: null,
        },
      ],
    );
    assert.deepStrictEqual(splitBlock("Hello. ", 5), ["Hello."]);
    assert.strictEqual(
      activeYear({ born: 400, died: Number.NaN })?.how,
      "forty years after birth",
    );
  });

  it("derives traditions before and after the schism year", () => {
    assert.strictEqual(SCHISM_YEAR, 1054);
    assert.deepStrictEqual(
      deriveTraditions({ religions: [{ qid: "Q9592" }] }, 1053),
      [
        {
          tradition: "early-church",
          family: null,
          startYear: null,
          endYear: null,
        },
      ],
    );
    assert.deepStrictEqual(
      deriveTraditions({ religions: [{ qid: "Q9592" }] }, 1054),
      [{ tradition: "catholic", family: null, startYear: null, endYear: null }],
    );
    assert.deepStrictEqual(
      deriveTraditions(
        {
          religions: [
            { qid: "Q82708", start: 1810, end: 1830 },
            { qid: "Q82708", start: 1800, end: 1840 },
            { qid: "Q9592", start: 1845, end: 1890 },
            { qid: "Q9592", start: 1850, end: 1880 },
          ],
        },
        1850,
      ),
      [
        {
          tradition: "protestant",
          family: "anglican",
          startYear: 1800,
          endYear: 1840,
        },
        { tradition: "catholic", family: null, startYear: 1845, endYear: 1890 },
      ],
    );
    assert.deepStrictEqual(deriveTraditions(undefined, 400), []);
    assert.deepStrictEqual(
      deriveTraditions({ religions: [{ qid: "Q999999999" }] }, 400),
      [],
    );
    assert.deepStrictEqual(deriveTraditions({ religions: [] }, 400), []);
    assert.deepStrictEqual(deriveTraditions({ religions: [] }, 1600), []);

    assert.deepStrictEqual(
      deriveTraditions(
        {
          qid: "Q8018",
          religions: [{ qid: "Q9592" }, { qid: "Q131165" }],
          languages: [{ label: "Latin" }],
        },
        402,
      ),
      [
        {
          tradition: "early-church",
          family: "latin",
          startYear: null,
          endYear: null,
        },
      ],
    );

    assert.deepStrictEqual(
      deriveTraditions(
        {
          religions: [{ qid: "Q80292" }],
          languages: [{ label: "Greek" }],
        },
        360,
      ),
      [
        {
          tradition: "early-church",
          family: "syriac",
          startYear: null,
          endYear: null,
        },
      ],
    );

    assert.deepStrictEqual(
      deriveTraditions(
        {
          religions: [{ qid: "Q9268" }],
          languages: [{ label: "Ancient Greek" }],
        },
        30,
      ),
      [{ tradition: "jewish", family: null, startYear: null, endYear: null }],
    );

    assert.deepStrictEqual(
      deriveTraditions(
        {
          religions: [{ qid: "Q5043" }],
          languages: [{ label: "Greek" }, { label: "Latin" }],
        },
        380,
      ),
      [
        {
          tradition: "early-church",
          family: null,
          startYear: null,
          endYear: null,
        },
      ],
    );

    assert.deepStrictEqual(
      deriveTraditions({ religions: [{ qid: "Q5043" }] }, 1700),
      [],
    );

    assert.deepStrictEqual(
      deriveTraditions(
        {
          religions: [{ qid: "Q9592" }, { qid: "Q80292" }],
          languages: [{ label: "Latin" }],
        },
        360,
      ),
      [
        {
          tradition: "early-church",
          family: "syriac",
          startYear: null,
          endYear: null,
        },
      ],
    );
    assert.deepStrictEqual(
      deriveTraditions(
        {
          religions: [{ qid: "Q5043" }],
          languages: [{ label: "Classical Syriac" }],
        },
        350,
      ),
      [
        {
          tradition: "early-church",
          family: "syriac",
          startYear: null,
          endYear: null,
        },
      ],
    );
    assert.deepStrictEqual(
      deriveTraditions(
        {
          religions: [
            { qid: "Q9592", start: 1520 },
            { qid: "Q75809", end: 1540 },
          ],
        },
        1530,
      ),
      [
        {
          tradition: "protestant",
          family: "lutheran",
          startYear: null,
          endYear: 1540,
        },
        { tradition: "catholic", family: null, startYear: 1520, endYear: null },
      ],
    );
    assert.deepStrictEqual(
      deriveTraditions(
        {
          religions: [
            { qid: "Q178169" },
            { qid: "Q1062789" },
            { qid: "Q75809" },
          ],
        },
        1650,
      ),
      [],
    );
    assert.deepStrictEqual(
      deriveTraditions(
        { religions: [{ qid: "Q178169" }, { qid: "Q1062789" }] },
        1650,
      ),
      [
        {
          tradition: "protestant",
          family: "congregational",
          startYear: null,
          endYear: null,
        },
      ],
    );

    assert.deepStrictEqual(
      deriveTraditions(
        { religions: [{ qid: "Q178169" }, { qid: "Q93191" }] },
        1860,
      ),
      [
        {
          tradition: "protestant",
          family: "baptist",
          startYear: null,
          endYear: null,
        },
      ],
    );

    assert.deepStrictEqual(
      deriveTraditions(
        { religions: [{ qid: "Q75809" }, { qid: "Q33203" }] },
        1800,
      ),
      [],
    );

    assert.deepStrictEqual(
      deriveTraditions(
        {
          religions: [
            { qid: "Q82708" },
            { qid: "Q9592", start: 1845, end: 1890 },
          ],
        },
        1850,
      ),
      [],
    );

    assert.deepStrictEqual(
      deriveTraditions(
        {
          religions: [
            { qid: "Q82708", start: 1801, end: 1845 },
            { qid: "Q9592", start: 1845, end: 1890 },
            { qid: "Q9592", start: null, end: null },
          ],
        },
        1850,
      ),
      [],
    );

    assert.deepStrictEqual(
      deriveTraditions(
        {
          religions: [
            { qid: "Q9592", start: 1845, end: 1890 },
            { qid: "Q82708", start: 1801, end: 1845 },
          ],
        },
        1850,
      ),
      [
        {
          tradition: "protestant",
          family: "anglican",
          startYear: 1801,
          endYear: 1845,
        },
        { tradition: "catholic", family: null, startYear: 1845, endYear: 1890 },
      ],
    );

    assert.deepStrictEqual(
      deriveTraditions(
        {
          religions: [{ qid: "Q80292" }],
          languages: [{ label: "Syriac" }, {}],
        },
        360,
      ),
      [
        {
          tradition: "early-church",
          family: "syriac",
          startYear: null,
          endYear: null,
        },
      ],
    );

    assert.deepStrictEqual(
      deriveTraditions(
        {
          religions: [{ qid: "Q9592" }, { qid: "Q5043" }],
        },
        380,
      ),
      [
        {
          tradition: "early-church",
          family: null,
          startYear: null,
          endYear: null,
        },
      ],
    );

    assert.deepStrictEqual(
      deriveTraditions(
        {
          religions: [{ qid: "Q9592", start: 1845 }, { qid: "Q5043" }],
        },
        1850,
      ),
      [
        {
          tradition: "catholic",
          family: null,
          startYear: null,
          endYear: null,
        },
      ],
    );

    assert.strictEqual(eraFor(10000).key, "since-2000");
    assert.strictEqual(eraFor(-100).key, "to-300");
    assert.strictEqual(collectionForCategories(["Talmud"])?.key, undefined);
    assert.deepStrictEqual(traditionNames(["unknown-only"]), []);
  });

  it("formats tradition names, Sefaria collections, and source specs", () => {
    assert.deepStrictEqual(searchTraditionKeys("protestant", "anglican"), [
      "protestant",
      "anglican",
    ]);
    assert.deepStrictEqual(searchTraditionKeys("catholic", null), ["catholic"]);
    assert.deepStrictEqual(
      traditionNames([
        "protestant",
        "anglican",
        "reformed",
        "unknown",
        "jewish",
      ]),
      ["Protestant (Anglican, Reformed)", "Jewish"],
    );
    assert.isTrue(TRADITION_KEYS.includes("anglican"));
    assert.isTrue(TRADITION_KEYS.includes("early-church"));

    assert.strictEqual(SEFARIA_COLLECTIONS.length, 8);
    assert.strictEqual(
      collectionForCategories(["Talmud", "Bavli", "Seder Zeraim"])?.key,
      "bavli",
    );
    assert.strictEqual(
      collectionForCategories(["Mishnah", "Seder Moed"])?.key,
      "mishnah",
    );
    assert.strictEqual(collectionForCategories(["Other"]), undefined);

    assert.strictEqual(PUBLIC_TO_STORED_SOURCE.bible, "biblegateway");
    assert.strictEqual(STORED_TO_PUBLIC_SOURCE.biblegateway, "bible");
    assert.strictEqual(SOURCE_SPECS.length, 4);
    assert.strictEqual(sourceSpec("sefaria")?.filters[0]?.key, "collection");
    assert.strictEqual(sourceSpec("missing"), undefined);
  });
});

describe("OSIS Scripture reference parser", () => {
  it("contains Protestant and Deuterocanonical books with unique order", () => {
    assert.strictEqual(BIBLE_BOOKS.length, 84);
    assert.strictEqual(lookupBibleBook("Sirach")?.code, "Sir");
    assert.strictEqual(lookupBibleBook("1Cor")?.code, "1Cor");
    assert.strictEqual(lookupBibleBook("1cor")?.code, "1Cor");
    assert.strictEqual(lookupBibleBook("I John")?.code, "1John");
    assert.strictEqual(lookupBibleBook("II John")?.code, "2John");
    assert.strictEqual(lookupBibleBook("III John")?.code, "3John");
    assert.strictEqual(lookupBibleBook("iii john")?.code, "3John");
    assert.strictEqual(lookupBibleBook("xii john"), undefined);
    assert.strictEqual(lookupBibleBook("1 corinthians")?.code, "1Cor");
    assert.strictEqual(lookupBibleBook("1corinthians")?.code, "1Cor");
    assert.strictEqual(lookupBibleBook("Ecclus.")?.code, "Sir");
    assert.strictEqual(lookupBibleBook("I Cor")?.code, "1Cor");
    assert.strictEqual(lookupBibleBook("II Kings")?.code, "2Kgs");
    assert.strictEqual(lookupBibleBook("III John")?.code, "3John");
    assert.strictEqual(lookupBibleBook("4 Ezra")?.code, "2Esd");
    assert.strictEqual(lookupBibleBook("Nope"), undefined);
    assert.strictEqual(verseKey(61, 3, 16), 61_003_016);
  });

  it.effect("parses human and OSIS single verses, ranges, and chapters", () =>
    Effect.gen(function* () {
      const john316 = yield* parseScriptureRef("John 3:16");
      assert.strictEqual(john316.osisRef, "John.3.16");
      assert.strictEqual(john316.displayLabel, "John 3:16");
      assert.strictEqual(john316.isWholeChapter, false);
      assert.strictEqual(john316.startVerseKey, john316.endVerseKey);

      const ps23 = yield* parseScriptureRef("Psalm 23");
      assert.strictEqual(ps23.osisRef, "Ps.23");
      assert.strictEqual(ps23.displayLabel, "Psalm 23");
      assert.strictEqual(ps23.isWholeChapter, true);
      assert.strictEqual(ps23.startVerseKey, verseKey(ps23.bookOrd, 23, 1));
      assert.strictEqual(ps23.endVerseKey, verseKey(ps23.bookOrd, 23, 999));

      const chRange = yield* parseScriptureRef("Genesis 1-3");
      assert.strictEqual(chRange.osisRef, "Gen.1-Gen.3");
      assert.strictEqual(chRange.displayLabel, "Genesis 1\u20133");

      const corRange = yield* parseScriptureRef("1 Cor. 13:4–7");
      assert.strictEqual(corRange.osisRef, "1Cor.13.4-1Cor.13.7");
      assert.strictEqual(corRange.displayLabel, "1 Corinthians 13:4\u20137");

      const crossChapter = yield* parseScriptureRef("Gen 1:26-2:3");
      assert.strictEqual(crossChapter.osisRef, "Gen.1.26-Gen.2.3");
      assert.strictEqual(crossChapter.displayLabel, "Genesis 1:26\u20132:3");

      const osisRange = yield* parseScriptureRef("Rom.1.19-Rom.1.20");
      assert.strictEqual(osisRange.osisRef, "Rom.1.19-Rom.1.20");
      assert.strictEqual(osisRange.displayLabel, "Romans 1:19\u201320");

      const osisSingle = yield* parseScriptureRef("Ps.23");
      assert.strictEqual(osisSingle.osisRef, "Ps.23");
      assert.strictEqual(osisSingle.isWholeChapter, true);

      const osisChRange = yield* parseScriptureRef("Ps.1-Ps.2");
      assert.strictEqual(osisChRange.osisRef, "Ps.1-Ps.2");
      assert.strictEqual(osisChRange.isWholeChapter, true);

      assert.isTrue(Option.isSome(tryParseScriptureRef("Matt. 5:44")));
      assert.isTrue(Option.isNone(tryParseScriptureRef("NotABook 1:1")));
    }),
  );

  it.effect("rejects empty, unknown, cross-book, and inverted references", () =>
    Effect.gen(function* () {
      for (const bad of [
        "",
        "   ",
        "Hezekiah 4:1",
        "Hezekiah.4.1",
        "Gen.1.1-Exod.1.1",
        "John.3.1-John.4",
        "John.3-John.4.5",
        "John 3:16-10",
        "John 4:1-3:2",
        "John 0:1",
        "John 1:2-2:3:4",
        "John 1-2:3",
        "nonsense",
      ]) {
        const err = yield* parseScriptureRef(bad).pipe(Effect.flip);
        assert.strictEqual(err._tag, "InvalidScriptureRefError");
        assert.strictEqual(err.input, bad);
      }
    }),
  );
});

describe("chunking, UUIDv5, and fingerprinting", () => {
  it("matches soren Python uuid.uuid5 golden vectors byte-for-byte", () => {
    assert.strictEqual(
      PASSAGE_NAMESPACE,
      "d19aaf86-01f6-41f0-814b-369e5a2a06a1",
    );
    assert.strictEqual(
      uuidV5(
        PASSAGE_NAMESPACE,
        JSON.stringify([
          "biblegateway",
          "WEB/John.3",
          "text",
          null,
          "John.3.16",
          ["John 3"],
          "For God so loved the world.",
          0,
        ]),
      ),
      "c12c7065-4110-5227-bc02-4e10b782c824",
    );

    const uuids = computePassageUuids("ccel", "augustine/confess", [
      {
        kind: "text",
        unitKey: "ii",
        ref: null,
        sectionPath: ["Book I", "Chapter 1"],
        body: "Our heart is restless.",
      },
      {
        kind: "text",
        unitKey: "ii",
        ref: null,
        sectionPath: ["Book I", "Chapter 1"],
        body: "Our heart is restless.",
      },
    ]);
    assert.deepStrictEqual(uuids, [
      "8ff0728f-edef-5882-9a4d-b524048fa319",
      "f96649ec-a92b-531c-b447-84b24674f030",
    ]);
  });

  it("splits long blocks at sentence boundaries and cuts runaway sentences", () => {
    assert.strictEqual(MAX_WORDS, 400);
    assert.deepStrictEqual(splitBlock("   "), []);
    assert.deepStrictEqual(splitBlock("Short text.", 10), ["Short text."]);

    const split = splitBlock(
      "One two three four. Five six seven eight. Nine ten.",
      5,
    );
    assert.deepStrictEqual(split, [
      "One two three four.",
      "Five six seven eight.",
      "Nine ten.",
    ]);

    const longWordRun = Array.from({ length: 11 }, (_, i) => `w${i}`).join(" ");
    assert.deepStrictEqual(splitBlock(longWordRun, 4), [
      "w0 w1 w2 w3",
      "w4 w5 w6 w7",
      "w8 w9 w10",
    ]);

    const packed = chunkBlocks(
      ["  ", "First block.", "Second block.", "Third block four five."],
      4,
    );
    assert.deepStrictEqual(packed, [
      "First block.\n\nSecond block.",
      "Third block four five.",
    ]);

    assert.deepStrictEqual(splitBlock("One. Two. Three. Four.", 3), [
      "One. Two. Three.",
      "Four.",
    ]);
    assert.deepStrictEqual(splitBlock("Exact fit sentence!", 3), [
      "Exact fit sentence!",
    ]);
    assert.deepStrictEqual(splitBlock("One two. Three four.", 4), [
      "One two. Three four.",
    ]);
    assert.deepStrictEqual(chunkBlocks(["One two.", "Three four."], 4), [
      "One two.\n\nThree four.",
    ]);
    const twelve =
      "one two three four five six seven eight nine ten eleven twelve";
    assert.isString(computePassageFingerprint(twelve));
    const fiftyOne = Array.from({ length: 51 }, (_, i) => `tok${i}`).join(" ");
    const fifty = Array.from({ length: 50 }, (_, i) => `tok${i}`).join(" ");
    assert.strictEqual(
      computePassageFingerprint(fiftyOne),
      computePassageFingerprint(fifty),
    );
    assert.deepStrictEqual(splitBlock("Trailing sentence without space.", 10), [
      "Trailing sentence without space.",
    ]);
    assert.deepStrictEqual(chunkBlocks(["a b c d e f"], 3), ["a b c", "d e f"]);
    assert.strictEqual(
      uuidV5("00000000-0000-0000-0000-000000000000", "zero").length,
      36,
    );
  });

  it("computes normalized fingerprints only for sufficiently long text", () => {
    assert.strictEqual(computePassageFingerprint("Amen."), null);
    assert.strictEqual(computePassageFingerprint("   "), null);
    const short11 = "one two three four five six seven eight nine ten eleven";
    assert.strictEqual(computePassageFingerprint(short11), null);

    const a = computePassageFingerprint(
      "The LORD is my shepherd; I shall not want. He makes me lie down in green pastures.",
    );
    const b = computePassageFingerprint(
      "the lord is my shepherd i shall not want he makes me lie down in green pastures!",
    );
    assert.isString(a);
    assert.strictEqual(a?.length, 32);
    assert.strictEqual(a, b);

    const base50 = Array.from({ length: 50 }, (_, i) => `token${i}`).join(" ");
    assert.strictEqual(
      computePassageFingerprint(`${base50} extra ending one`),
      computePassageFingerprint(`${base50} completely different ending`),
    );

    const accented = computePassageFingerprint(
      "Éléison hémâs kýrie chrísté dóxa en hýpsistóis theô kái epí gês eirénē.",
    );
    const plain = computePassageFingerprint(
      "eleison hemas kyrie christe doxa en hypsistois theo kai epi ges eirene",
    );
    assert.strictEqual(accented, plain);
  });

  it("constructs all corpus tagged errors preserving fields", () => {
    const db = new CorpusDbError({ message: "db fail", cause: "ECONN" });
    assert.strictEqual(db._tag, "CorpusDbError");
    assert.strictEqual(db.message, "db fail");
    assert.strictEqual(db.cause, "ECONN");

    const dir = new CorpusDirectoryMissingError({
      path: "/missing",
      message: "absent",
    });
    assert.strictEqual(dir._tag, "CorpusDirectoryMissingError");
    assert.strictEqual(dir.path, "/missing");

    const parse = new CorpusParseError({ source: "ccel", message: "bad xml" });
    assert.strictEqual(parse._tag, "CorpusParseError");
    assert.strictEqual(parse.source, "ccel");

    const notFound = new CorpusItemNotFoundError({
      kind: "unit",
      identifier: "a/b#c",
      message: "gone",
    });
    assert.strictEqual(notFound._tag, "CorpusItemNotFoundError");
    assert.strictEqual(notFound.identifier, "a/b#c");

    const badQuery = new InvalidCorpusQueryError({
      code: "unknown_filter",
      message: "bad filter",
      source: "bible",
      filter: "era",
    });
    assert.strictEqual(badQuery._tag, "InvalidCorpusQueryError");
    assert.strictEqual(badQuery.filter, "era");

    const badRef = new InvalidScriptureRefError({
      input: "Nope 1",
      message: "unknown",
    });
    assert.strictEqual(badRef._tag, "InvalidScriptureRefError");
    assert.strictEqual(badRef.input, "Nope 1");
  });

  it.effect(
    "covers multi-word books, OSIS shorthand, dashes, and whitespace boundaries",
    () =>
      Effect.gen(function* () {
        assert.strictEqual(
          (yield* parseScriptureRef("Song of Solomon 2:1")).osisRef,
          "Song.2.1",
        );
        assert.strictEqual(
          (yield* parseScriptureRef("Prayer of Azariah 1:2")).osisRef,
          "PrAzar.1.2",
        );
        assert.strictEqual(
          (yield* parseScriptureRef("1 Samuel 1:1")).osisRef,
          "1Sam.1.1",
        );
        assert.strictEqual(
          (yield* parseScriptureRef("John.3.16-John.4.2")).osisRef,
          "John.3.16-John.4.2",
        );
        assert.strictEqual(
          (yield* parseScriptureRef("John.3.16-4.2")).osisRef,
          "John.3.16-John.4.2",
        );
        assert.strictEqual(
          (yield* parseScriptureRef("John 3 : 16 \u2014 17")).osisRef,
          "John.3.16-John.3.17",
        );
        for (const junk of [
          "x John 3:16",
          "John 3:16 y",
          "John 0",
          "John 1:0",
          "John 1:1-0",
        ]) {
          assert.strictEqual(
            (yield* parseScriptureRef(junk).pipe(Effect.flip))._tag,
            "InvalidScriptureRefError",
            junk,
          );
        }
        assert.deepStrictEqual(splitBlock('He said "Go." Then stopped.', 3), [
          'He said "Go."',
          "Then stopped.",
        ]);
        const [u1, u2, u3] = computePassageUuids("ccel", "w", [
          {
            kind: "text",
            unitKey: "u1",
            ref: null,
            sectionPath: ["A"],
            body: "Body",
          },
          {
            kind: "note",
            unitKey: "u1",
            ref: null,
            sectionPath: ["A"],
            body: "Body",
          },
          {
            kind: "text",
            unitKey: "u2",
            ref: "John.1.1",
            sectionPath: ["B"],
            body: "Body",
          },
        ]);
        assert.notStrictEqual(u1, u2);
        assert.notStrictEqual(u1, u3);
      }),
  );
});
