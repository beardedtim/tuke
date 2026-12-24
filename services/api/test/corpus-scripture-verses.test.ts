import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import type { ReadingBlock } from "../src/corpus/readers/types.d.ts";
import {
  type ChapterUnitContent,
  makeScriptureVerseSlicer,
  type ScriptureVerseSliceInput,
} from "../src/corpus/scripture-verses.ts";
import { CorpusService, type MemoryCorpusSeed } from "../src/corpus/service.ts";
import { makeFakeSqlLayer } from "./helpers/fake-sql.ts";

// A chapter shaped like the BibleGateway reader output: one unit holding a
// heading plus every verse's block, and chapter-level notes addressed by
// 1-based noteRefs. Note 4 is not referenced by any verse.
const CHAPTER_BLOCKS: ReadonlyArray<ReadingBlock> = [
  { kind: "heading", level: 3, text: "The Shepherd" },
  {
    kind: "poetry",
    lines: ["The Lord is my shepherd;", "I shall not want."],
    ref: "Ps.23.1",
    label: "1",
    noteRefs: [2],
  },
  {
    kind: "paragraph",
    text: "He makes me lie down in green pastures.",
    ref: "Ps.23.2",
    label: "2",
  },
  {
    kind: "paragraph",
    text: "He restores my soul.",
    ref: "Ps.23.3",
    label: "3",
    noteRefs: [1, 3, 99, 1],
  },
];
const CHAPTER_NOTES = ["note one", "note two", "note three", "orphan note"];
const CHAPTER: ChapterUnitContent = {
  blocks: CHAPTER_BLOCKS,
  notes: CHAPTER_NOTES,
};

const VERSES = [
  { ref: "Ps.23.1", label: "1", text: "The Lord is my shepherd." },
  { ref: "Ps.23.2", label: "2", text: "Green pastures." },
  { ref: "Ps.23.3", label: "3", text: "He restores my soul." },
] as const;

function verseInput(
  verse: (typeof VERSES)[number],
  overrides: Partial<ScriptureVerseSliceInput> = {},
): ScriptureVerseSliceInput {
  return {
    unitScope: "WEB:Ps.23",
    loadUnit: () => CHAPTER,
    ref: verse.ref,
    label: verse.label,
    text: verse.text,
    includeUnreferencedNotes: true,
    ...overrides,
  };
}

describe("makeScriptureVerseSlicer", () => {
  it("gives each verse only its own blocks and localized footnotes", () => {
    const slice = makeScriptureVerseSlicer();
    const [v1, v2, v3] = VERSES.map((v) => slice(verseInput(v)));

    assert.deepStrictEqual(v1, {
      blocks: [
        {
          kind: "poetry",
          lines: ["The Lord is my shepherd;", "I shall not want."],
          ref: "Ps.23.1",
          label: "1",
          noteRefs: [1],
        },
      ],
      footnotes: ["note two", "orphan note"],
    });
    assert.deepStrictEqual(v2, {
      blocks: [
        {
          kind: "paragraph",
          text: "He makes me lie down in green pastures.",
          ref: "Ps.23.2",
          label: "2",
        },
      ],
      footnotes: [],
    });
    // Out-of-range refs are dropped and repeated refs reuse one footnote.
    assert.deepStrictEqual(v3, {
      blocks: [
        {
          kind: "paragraph",
          text: "He restores my soul.",
          ref: "Ps.23.3",
          label: "3",
          noteRefs: [1, 2, 1],
        },
      ],
      footnotes: ["note one", "note three"],
    });
  });

  it("never repeats chapter blocks or notes across verses", () => {
    const slice = makeScriptureVerseSlicer();
    const slices = VERSES.map((v) => slice(verseInput(v)));
    const refs = slices.flatMap((s) =>
      s.blocks.map((b) => ("ref" in b ? b.ref : b.kind)),
    );
    assert.deepStrictEqual(refs, ["Ps.23.1", "Ps.23.2", "Ps.23.3"]);
    assert.deepStrictEqual(
      slices.flatMap((s) => s.footnotes).toSorted(),
      [...CHAPTER_NOTES].toSorted(),
    );
  });

  it("loads and indexes each unit scope once", () => {
    let loads = 0;
    const slice = makeScriptureVerseSlicer();
    const loadUnit = () => {
      loads += 1;
      return CHAPTER;
    };
    for (const v of VERSES) slice(verseInput(v, { loadUnit }));
    assert.strictEqual(loads, 1);

    const other = slice(
      verseInput(VERSES[1], { unitScope: "NIV:Ps.23", loadUnit }),
    );
    assert.strictEqual(loads, 2);
    assert.deepStrictEqual(other.footnotes, ["orphan note"]);
  });

  it("omits unreferenced notes when the read is a verse range", () => {
    const slice = makeScriptureVerseSlicer();
    const v1 = slice(
      verseInput(VERSES[0], { includeUnreferencedNotes: false }),
    );
    assert.deepStrictEqual(v1.footnotes, ["note two"]);
  });

  it("falls back to the verse body when the unit has no block for the verse", () => {
    const slice = makeScriptureVerseSlicer();
    const result = slice(
      verseInput(VERSES[0], {
        loadUnit: () => ({
          blocks: [{ kind: "paragraph", text: "unkeyed chapter text" }],
          notes: ["legacy note"],
        }),
      }),
    );
    assert.deepStrictEqual(result, {
      blocks: [
        {
          kind: "paragraph",
          text: "The Lord is my shepherd.",
          ref: "Ps.23.1",
          label: "1",
        },
      ],
      footnotes: ["legacy note"],
    });
  });

  it("keeps every block of a verse split across several blocks", () => {
    const slice = makeScriptureVerseSlicer();
    const result = slice(
      verseInput(VERSES[0], {
        loadUnit: () => ({
          blocks: [
            { kind: "poetry", lines: ["a"], ref: "Ps.23.1", noteRefs: [2] },
            { kind: "paragraph", text: "other", ref: "Ps.23.2" },
            { kind: "paragraph", text: "b", ref: "Ps.23.1", noteRefs: [1] },
          ],
          notes: ["first", "second"],
        }),
      }),
    );
    assert.deepStrictEqual(result, {
      blocks: [
        { kind: "poetry", lines: ["a"], ref: "Ps.23.1", noteRefs: [1] },
        { kind: "paragraph", text: "b", ref: "Ps.23.1", noteRefs: [2] },
      ],
      footnotes: ["second", "first"],
    });
  });

  it("handles units stored without blocks or without notes", () => {
    const noBlocks = makeScriptureVerseSlicer()(
      verseInput(VERSES[0], { loadUnit: () => ({ notes: ["loose note"] }) }),
    );
    assert.deepStrictEqual(noBlocks, {
      blocks: [
        {
          kind: "paragraph",
          text: "The Lord is my shepherd.",
          ref: "Ps.23.1",
          label: "1",
        },
      ],
      footnotes: ["loose note"],
    });

    const noNotes = makeScriptureVerseSlicer()(
      verseInput(VERSES[0], {
        loadUnit: () => ({
          blocks: [
            { kind: "paragraph", text: "x", ref: "Ps.23.1", noteRefs: [1] },
          ],
        }),
      }),
    );
    assert.deepStrictEqual(noNotes, {
      blocks: [{ kind: "paragraph", text: "x", ref: "Ps.23.1" }],
      footnotes: [],
    });

    const empty = makeScriptureVerseSlicer()(
      verseInput(VERSES[1], { loadUnit: () => ({}) }),
    );
    assert.deepStrictEqual(empty, {
      blocks: [
        {
          kind: "paragraph",
          text: "Green pastures.",
          ref: "Ps.23.2",
          label: "2",
        },
      ],
      footnotes: [],
    });
  });

  it("removes noteRefs entirely when none point at a real note", () => {
    const slice = makeScriptureVerseSlicer();
    const result = slice(
      verseInput(VERSES[0], {
        loadUnit: () => ({
          blocks: [
            { kind: "paragraph", text: "x", ref: "Ps.23.1", noteRefs: [7] },
          ],
          notes: [],
        }),
      }),
    );
    assert.deepStrictEqual(result, {
      blocks: [{ kind: "paragraph", text: "x", ref: "Ps.23.1" }],
      footnotes: [],
    });
  });
});

const MEMORY_SEED: MemoryCorpusSeed = {
  documents: ["WEB", "KJV"].map((collection) => ({
    source: "bible" as const,
    workId: "Ps",
    title: "Psalm 23",
    collection,
    collectionName: collection,
    units: [
      {
        unitKey: "Ps.23",
        kind: "chapter",
        title: "Psalm 23",
        sectionPath: ["Psalm 23"],
        blocks: CHAPTER_BLOCKS,
        notes: CHAPTER_NOTES,
      },
    ],
    passages: VERSES.map((v, idx) => ({
      id: `0000000${idx}-0000-5000-8000-${collection === "WEB" ? "0" : "1"}00000000000`,
      kind: "text" as const,
      unitKey: "Ps.23",
      ref: v.ref,
      startVerseKey: 19_023_001 + idx,
      endVerseKey: 19_023_001 + idx,
      label: v.label,
      sectionPath: ["Psalm 23", "The Shepherd"],
      body: v.text,
    })),
  })),
};

describe("CorpusService.readScripture whole-chapter regression", () => {
  it.effect("layerMemory returns each verse once per translation", () =>
    Effect.gen(function* () {
      const svc = yield* CorpusService;
      const chapter = yield* svc.readScripture({
        ref: "Psalm 23",
        translations: ["web"],
      });
      assert.deepStrictEqual(
        chapter.verses.map((v) => v.blocks.length),
        [1, 1, 1],
      );
      assert.deepStrictEqual(
        chapter.verses.map((v) => v.footnotes),
        [["note two", "orphan note"], [], ["note one", "note three"]],
      );

      const both = yield* svc.readScripture({ ref: "Psalm 23" });
      assert.strictEqual(both.verses.length, 6);
      assert.strictEqual(
        both.verses.flatMap((v) => v.blocks).length,
        6,
        "each verse in each translation carries exactly one block",
      );
      assert.strictEqual(
        both.verses.filter((v) => v.footnotes.includes("orphan note")).length,
        2,
        "orphan notes appear once per translation",
      );

      const range = yield* svc.readScripture({
        ref: "Psalm 23:1-2",
        translations: ["web"],
      });
      assert.deepStrictEqual(range.verses[0]?.blocks, [
        {
          kind: "poetry",
          lines: ["The Lord is my shepherd;", "I shall not want."],
          ref: "Ps.23.1",
          label: "1",
          noteRefs: [1],
        },
      ]);
      assert.deepStrictEqual(range.verses[0]?.footnotes, ["note two"]);
    }).pipe(Effect.provide(CorpusService.layerMemory(MEMORY_SEED))),
  );

  it.effect(
    "layerMemory keys units per chapter and tolerates missing units",
    () =>
      Effect.gen(function* () {
        const svc = yield* CorpusService;
        const span = yield* svc.readScripture({ ref: "Psalm 23:6-24:1" });
        assert.deepStrictEqual(
          span.verses.map((v) => [v.blocks, v.footnotes]),
          [
            [
              [
                {
                  kind: "paragraph",
                  text: "Ps 23:6",
                  ref: "Ps.23.6",
                  noteRefs: [1],
                },
              ],
              ["n23"],
            ],
            [
              [
                {
                  kind: "paragraph",
                  text: "Ps 24:1",
                  ref: "Ps.24.1",
                  noteRefs: [1],
                },
              ],
              ["n24"],
            ],
          ],
        );

        const orphan = yield* svc.readScripture({ ref: "Psalm 25" });
        assert.deepStrictEqual(orphan.verses[0]?.blocks, [
          {
            kind: "paragraph",
            text: "No unit body.",
            ref: "Ps.25.1",
            label: orphan.displayLabel,
          },
        ]);
        assert.deepStrictEqual(orphan.verses[0]?.footnotes, []);
      }).pipe(
        Effect.provide(
          CorpusService.layerMemory({
            documents: [
              {
                source: "bible",
                workId: "Ps",
                title: "Psalms",
                collection: "WEB",
                units: ["23", "24"].map((ch) => ({
                  unitKey: `Ps.${ch}`,
                  kind: "chapter",
                  title: `Psalm ${ch}`,
                  sectionPath: [`Psalm ${ch}`],
                  blocks: [
                    {
                      kind: "paragraph" as const,
                      text: `Ps ${ch}:${ch === "23" ? 6 : 1}`,
                      ref: `Ps.${ch}.${ch === "23" ? 6 : 1}`,
                      noteRefs: [1],
                    },
                  ],
                  notes: [`n${ch}`],
                })),
                passages: [
                  ["Ps.23", "Ps.23.6", 19_023_006],
                  ["Ps.24", "Ps.24.1", 19_024_001],
                  ["Ps.25", "Ps.25.1", 19_025_001],
                ].map(([unitKey, ref, key], idx) => ({
                  id: `0000000${idx}-0000-5000-8000-200000000000`,
                  kind: "text" as const,
                  unitKey: unitKey as string,
                  ref: ref as string,
                  startVerseKey: key as number,
                  endVerseKey: key as number,
                  sectionPath: ["Psalms"],
                  body: idx === 2 ? "No unit body." : "unused",
                })),
              },
            ],
          }),
        ),
      ),
  );

  it.effect("layerPg keeps chapters apart when a range spans two units", () =>
    Effect.gen(function* () {
      const unitRow = (ch: string, verse: number) => ({
        collection: "WEB",
        collection_name: "World English Bible",
        ref: `Ps.${ch}.${verse}`,
        label: `${verse}`,
        section_path: [`Psalm ${ch}`],
        body: "unused",
        unit_key: `Ps.${ch}`,
        blocks_json: [
          { kind: "paragraph", text: `Ps ${ch}`, ref: `Ps.${ch}.${verse}` },
        ],
        notes_json: [],
      });
      const fake = makeFakeSqlLayer((sql) =>
        Effect.succeed(
          sql.includes("p.source = 'biblegateway'")
            ? [unitRow("23", 6), unitRow("24", 1)]
            : [],
        ),
      );
      const span = yield* Effect.gen(function* () {
        const svc = yield* CorpusService;
        return yield* svc.readScripture({ ref: "Psalm 23:6-24:1" });
      }).pipe(
        Effect.provide(CorpusService.layerPg.pipe(Layer.provide(fake.layer))),
      );
      assert.deepStrictEqual(
        span.verses.map((v) => v.blocks),
        [
          [{ kind: "paragraph", text: "Ps 23", ref: "Ps.23.6" }],
          [{ kind: "paragraph", text: "Ps 24", ref: "Ps.24.1" }],
        ],
      );
    }),
  );

  it.effect("layerPg slices the chapter unit joined onto every verse row", () =>
    Effect.gen(function* () {
      const blocksJson = JSON.stringify(CHAPTER_BLOCKS);
      const notesJson = JSON.stringify(CHAPTER_NOTES);
      const fake = makeFakeSqlLayer((sql) =>
        Effect.succeed(
          sql.includes("p.source = 'biblegateway'")
            ? VERSES.map((v) => ({
                collection: "WEB",
                collection_name: "World English Bible",
                ref: v.ref,
                label: v.label,
                section_path: ["Psalm 23", "The Shepherd"],
                body: v.text,
                unit_key: "Ps.23",
                blocks_json: blocksJson,
                notes_json: notesJson,
              }))
            : [],
        ),
      );

      const chapter = yield* Effect.gen(function* () {
        const svc = yield* CorpusService;
        return yield* svc.readScripture({ ref: "Psalm 23" });
      }).pipe(
        Effect.provide(CorpusService.layerPg.pipe(Layer.provide(fake.layer))),
      );

      assert.deepStrictEqual(
        chapter.verses.map((v) =>
          v.blocks.map((b) => ("ref" in b ? b.ref : b.kind)),
        ),
        [["Ps.23.1"], ["Ps.23.2"], ["Ps.23.3"]],
      );
      assert.deepStrictEqual(
        chapter.verses.map((v) => v.footnotes),
        [["note two", "orphan note"], [], ["note one", "note three"]],
      );
      assert.strictEqual(chapter.verses[0]?.heading, "The Shepherd");
    }),
  );
});
