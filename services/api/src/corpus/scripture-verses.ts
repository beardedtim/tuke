import type { ReadingBlock } from "./readers/types.d.ts";

/**
 * Bible chapters are stored as one unit holding every verse's blocks and the
 * chapter's notes, while each verse is its own passage row. A Scripture read
 * returns one entry per verse, so each entry must carry only its own blocks
 * and notes. Handing every verse the full unit makes readers print the
 * chapter once per verse.
 */

/** A chapter unit's content. Fields are missing when the unit is not stored. */
export interface ChapterUnitContent {
  readonly blocks?: ReadonlyArray<ReadingBlock>;
  readonly notes?: ReadonlyArray<string>;
}

export interface ScriptureVerseSliceInput {
  /** Identifies one chapter unit within one translation. */
  readonly unitScope: string;
  readonly loadUnit: () => ChapterUnitContent;
  readonly ref: string;
  readonly label: string;
  readonly text: string;
  /** Whole-chapter reads also carry notes no verse references. */
  readonly includeUnreferencedNotes: boolean;
}

export interface ScriptureVerseSlice {
  readonly blocks: ReadonlyArray<ReadingBlock>;
  readonly footnotes: ReadonlyArray<string>;
}

interface LoadedUnit {
  readonly content: ChapterUnitContent;
  readonly unreferencedNotes: ReadonlyArray<string>;
}

type VerseBlock = Extract<
  ReadingBlock,
  { readonly kind: "paragraph" | "poetry" }
>;

// Only paragraph and poetry blocks carry a verse ref, so matching the ref
// alone selects them.
function belongsToVerse(block: ReadingBlock, ref: string): block is VerseBlock {
  return (block as { readonly ref?: unknown }).ref === ref;
}

function referencesNote(block: ReadingBlock, noteNumber: number): boolean {
  return (
    (block as { readonly noteRefs?: ReadonlyArray<number> }).noteRefs?.includes(
      noteNumber,
    ) === true
  );
}

function loadUnit(content: ChapterUnitContent): LoadedUnit {
  return {
    content,
    unreferencedNotes:
      content.notes?.filter(
        (_, idx) => !content.blocks?.some((b) => referencesNote(b, idx + 1)),
      ) ?? [],
  };
}

function renumberVerseBlocks(
  blocks: ReadonlyArray<VerseBlock>,
  unitNotes: ReadonlyArray<string> | undefined,
): ScriptureVerseSlice {
  const footnotes: string[] = [];
  const localIndex = new Map<number, number>();
  const localize = (n: number): number | null => {
    const note = unitNotes?.[n - 1];
    if (note === undefined) return null;
    const known = localIndex.get(n);
    if (known !== undefined) return known;
    footnotes.push(note);
    localIndex.set(n, footnotes.length);
    return footnotes.length;
  };
  const renumbered = blocks.map((block): VerseBlock => {
    if (!block.noteRefs) return block;
    const { noteRefs, ...rest } = block;
    const local = noteRefs.map(localize).filter((n): n is number => n !== null);
    return local.length > 0 ? { ...rest, noteRefs: local } : rest;
  });
  return { blocks: renumbered, footnotes };
}

/**
 * Returns a stateful slicer for one Scripture read. Each chapter unit is
 * loaded once, and unreferenced chapter notes are attached only to the first
 * verse seen for that unit.
 */
export function makeScriptureVerseSlicer(): (
  input: ScriptureVerseSliceInput,
) => ScriptureVerseSlice {
  const units = new Map<string, LoadedUnit>();
  return (input) => {
    let unit = units.get(input.unitScope);
    const firstVerseOfUnit = unit === undefined;
    if (unit === undefined) {
      unit = loadUnit(input.loadUnit());
      units.set(input.unitScope, unit);
    }

    const own =
      unit.content.blocks?.filter((b) => belongsToVerse(b, input.ref)) ?? [];
    const slice: ScriptureVerseSlice =
      own.length > 0
        ? renumberVerseBlocks(own, unit.content.notes)
        : {
            blocks: [
              {
                kind: "paragraph",
                text: input.text,
                ref: input.ref,
                label: input.label,
              },
            ],
            footnotes: [],
          };

    if (!input.includeUnreferencedNotes || !firstVerseOfUnit) return slice;
    return {
      blocks: slice.blocks,
      footnotes: [...slice.footnotes, ...unit.unreferencedNotes],
    };
  };
}
