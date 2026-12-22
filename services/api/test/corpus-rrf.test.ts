import { assert, describe, it } from "@effect/vitest";
import {
  type DeduplicableHit,
  foldDuplicateFingerprints,
  fuseRankingsRrf,
  HYBRID_DEPTH,
  RRF_K,
} from "../src/corpus/rrf.ts";

interface TestHit extends DeduplicableHit {
  readonly snippet: string;
}

function makeHit(
  overrides: Partial<TestHit> & { readonly id: string },
): TestHit {
  return {
    workId: `work-${overrides.id}`,
    title: `Title ${overrides.id}`,
    where: `p. ${overrides.id}`,
    score: 0,
    alsoIn: [],
    fingerprint: null,
    snippet: `Snippet ${overrides.id}`,
    ...overrides,
  };
}

function assertSingleKeptHit(
  hits: ReadonlyArray<TestHit>,
  limit: number,
  expectedId: string,
  expectedAlsoIn: ReadonlyArray<{
    readonly workId: string;
    readonly title: string;
    readonly where: string;
  }>,
): void {
  const folded = foldDuplicateFingerprints(hits, limit);
  assert.strictEqual(folded.length, 1);
  assert.strictEqual(folded[0]?.id, expectedId);
  assert.deepStrictEqual(folded[0]?.alsoIn, expectedAlsoIn);
}

describe("rrf constants", () => {
  it("exports RRF_K = 60 and HYBRID_DEPTH = 100", () => {
    assert.strictEqual(RRF_K, 60);
    assert.strictEqual(HYBRID_DEPTH, 100);
  });
});

describe("foldDuplicateFingerprints", () => {
  it("merges duplicate non-null fingerprints into alsoIn and strips fingerprint", () => {
    const hits = [
      makeHit({
        id: "p1",
        workId: "w1",
        title: "Work One",
        where: "1:1",
        fingerprint: "fp-a",
        alsoIn: [{ workId: "stale", title: "Stale", where: "0:0" }],
      }),
      makeHit({
        id: "p2",
        workId: "w2",
        title: "Work Two",
        where: "2:3",
        fingerprint: "fp-a",
      }),
      makeHit({
        id: "p3",
        workId: "w3",
        title: "Work Three",
        where: "4:5",
        fingerprint: "fp-b",
      }),
    ];

    const folded = foldDuplicateFingerprints(hits, 10);
    assert.strictEqual(folded.length, 2);
    assert.strictEqual(folded[0]?.id, "p1");
    assert.deepStrictEqual(folded[0]?.alsoIn, [
      { workId: "w2", title: "Work Two", where: "2:3" },
    ]);
    assert.strictEqual(folded[1]?.id, "p3");
    assert.deepStrictEqual(folded[1]?.alsoIn, []);
    for (const hit of folded) {
      assert.strictEqual(Object.hasOwn(hit, "fingerprint"), false);
    }
  });

  it("skips duplicate workId matching either the kept hit or an earlier alsoIn entry", () => {
    const hits = [
      makeHit({ id: "p1", workId: "w1", where: "1:1", fingerprint: "fp-a" }),
      makeHit({ id: "p2", workId: "w1", where: "1:2", fingerprint: "fp-a" }),
      makeHit({ id: "p3", workId: "w2", where: "2:1", fingerprint: "fp-a" }),
      makeHit({ id: "p4", workId: "w2", where: "2:2", fingerprint: "fp-a" }),
      makeHit({ id: "p5", workId: "w3", where: "3:1", fingerprint: "fp-a" }),
    ];

    const folded = foldDuplicateFingerprints(hits, 10);
    assert.strictEqual(folded.length, 1);
    assert.deepStrictEqual(folded[0]?.alsoIn, [
      { workId: "w2", title: "Title p3", where: "2:1" },
      { workId: "w3", title: "Title p5", where: "3:1" },
    ]);
  });

  it("keeps null-fingerprint hits distinct even when workId matches", () => {
    const hits = [
      makeHit({ id: "p1", workId: "w1", fingerprint: null }),
      makeHit({ id: "p2", workId: "w1", fingerprint: null }),
    ];

    const folded = foldDuplicateFingerprints(hits, 10);
    assert.deepStrictEqual(
      folded.map((h) => h.id),
      ["p1", "p2"],
    );
    assert.strictEqual(Object.hasOwn(folded[0] ?? {}, "fingerprint"), false);
    assert.strictEqual(Object.hasOwn(folded[1] ?? {}, "fingerprint"), false);
  });

  it("continues folding duplicates for already-kept entries after reaching limit, then breaks on a new entry", () => {
    const hits = [
      makeHit({ id: "p1", workId: "w1", where: "1:1", fingerprint: "fp-a" }),
      makeHit({ id: "p2", workId: "w2", where: "2:1", fingerprint: "fp-a" }),
      makeHit({ id: "p3", workId: "w3", where: "3:1", fingerprint: "fp-b" }),
      makeHit({ id: "p4", workId: "w4", where: "4:1", fingerprint: "fp-a" }),
    ];

    assertSingleKeptHit(hits, 1, "p1", [
      { workId: "w2", title: "Title p2", where: "2:1" },
    ]);
  });

  it("breaks on null-fingerprint hit when limit is reached", () => {
    const hits = [
      makeHit({ id: "p1", workId: "w1", fingerprint: "fp-a" }),
      makeHit({ id: "p2", workId: "w2", fingerprint: null }),
      makeHit({ id: "p3", workId: "w3", fingerprint: "fp-a" }),
    ];

    assertSingleKeptHit(hits, 1, "p1", []);
  });

  it("returns an empty array when limit is 0 for both non-null and null fingerprints", () => {
    assert.deepStrictEqual(
      foldDuplicateFingerprints(
        [makeHit({ id: "p1", fingerprint: "fp-a" })],
        0,
      ),
      [],
    );
    assert.deepStrictEqual(
      foldDuplicateFingerprints([makeHit({ id: "p1", fingerprint: null })], 0),
      [],
    );
  });
});

describe("fuseRankingsRrf", () => {
  it("uses 1-indexed RRF scoring with default k = 60", () => {
    const fused = fuseRankingsRrf([
      [
        makeHit({ id: "first", score: 99 }),
        makeHit({ id: "second", score: 1 }),
      ],
    ]);

    assert.strictEqual(fused.length, 2);
    assert.strictEqual(fused[0]?.id, "first");
    assert.strictEqual(fused[0]?.score, 1 / (60 + 1));
    assert.strictEqual(fused[1]?.id, "second");
    assert.strictEqual(fused[1]?.score, 1 / (60 + 2));
    assert.strictEqual(Object.hasOwn(fused[0] ?? {}, "fingerprint"), false);
  });

  it("supports a custom k option", () => {
    const fused = fuseRankingsRrf(
      [[makeHit({ id: "a" }), makeHit({ id: "b" })]],
      { k: 10 },
    );

    assert.strictEqual(fused[0]?.score, 1 / 11);
    assert.strictEqual(fused[1]?.score, 1 / 12);
  });

  it("interleaves disjoint lists cleanly by score with ASCII id tie-breaking", () => {
    const listA = [makeHit({ id: "a" }), makeHit({ id: "d" })];
    const listB = [makeHit({ id: "B" }), makeHit({ id: "C" })];

    const fused = fuseRankingsRrf([listA, listB]);
    assert.deepStrictEqual(
      fused.map((h) => h.id),
      ["B", "a", "C", "d"],
    );
    assert.strictEqual(fused[0]?.score, 1 / 61);
    assert.strictEqual(fused[1]?.score, 1 / 61);
    assert.strictEqual(fused[2]?.score, 1 / 62);
    assert.strictEqual(fused[3]?.score, 1 / 62);
  });

  it("ranks an overlapping hit at #2 in both lists above a single-list #1", () => {
    const bm25 = [makeHit({ id: "only-bm25" }), makeHit({ id: "both" })];
    const vector = [makeHit({ id: "only-vector" }), makeHit({ id: "both" })];

    const fused = fuseRankingsRrf([bm25, vector]);
    assert.deepStrictEqual(
      fused.map((h) => h.id),
      ["both", "only-bm25", "only-vector"],
    );
    assert.strictEqual(fused[0]?.score, 2 / 62);
    assert.strictEqual(fused[1]?.score, 1 / 61);
    assert.strictEqual(fused[2]?.score, 1 / 61);
    assert.isAbove(fused[0]?.score ?? 0, fused[1]?.score ?? 0);
  });

  it("preserves metadata and snippet from the first list when an id appears in multiple lists", () => {
    const bm25 = [
      makeHit({
        id: "shared",
        title: "BM25 Title",
        where: "BM25 1:1",
        snippet: "<mark>highlighted</mark> snippet",
        fingerprint: "fp-bm25",
      }),
    ];
    const vector = [
      makeHit({
        id: "shared",
        title: "Vector Title",
        where: "Vector 9:9",
        snippet: "plain prefix snippet…",
        fingerprint: "fp-vector",
      }),
    ];

    const fused = fuseRankingsRrf([bm25, vector]);
    assert.strictEqual(fused.length, 1);
    assert.strictEqual(fused[0]?.title, "BM25 Title");
    assert.strictEqual(fused[0]?.where, "BM25 1:1");
    assert.strictEqual(fused[0]?.snippet, "<mark>highlighted</mark> snippet");
    assert.strictEqual(fused[0]?.score, 2 / 61);
    assert.strictEqual(Object.hasOwn(fused[0] ?? {}, "fingerprint"), false);
  });

  it("returns empty array for empty input lists", () => {
    assert.deepStrictEqual(fuseRankingsRrf([]), []);
    assert.deepStrictEqual(fuseRankingsRrf([[], []]), []);
  });

  it("applies limit after fusion and folds duplicate fingerprints across fused hits", () => {
    const bm25 = [
      makeHit({
        id: "p1",
        workId: "w1",
        where: "1:1",
        fingerprint: "fp-shared",
      }),
      makeHit({ id: "p3", workId: "w3", fingerprint: "fp-other" }),
    ];
    const vector = [
      makeHit({
        id: "p2",
        workId: "w2",
        where: "2:1",
        fingerprint: "fp-shared",
      }),
      makeHit({
        id: "p4",
        workId: "w4",
        where: "4:1",
        fingerprint: "fp-shared",
      }),
    ];

    const fused = fuseRankingsRrf([bm25, vector], { limit: 1 });
    assert.strictEqual(fused.length, 1);
    assert.strictEqual(fused[0]?.id, "p1");
    assert.strictEqual(fused[0]?.score, 1 / 61);
    assert.deepStrictEqual(fused[0]?.alsoIn, [
      { workId: "w2", title: "Title p2", where: "2:1" },
    ]);
  });

  it("returns empty array when limit is 0", () => {
    const fused = fuseRankingsRrf([[makeHit({ id: "p1" })]], { limit: 0 });
    assert.deepStrictEqual(fused, []);
  });
});
