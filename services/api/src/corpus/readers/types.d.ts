import type { StoredSourceKey } from "../taxonomy.ts";

export type ReadingBlock =
  | {
      readonly kind: "heading";
      readonly level: number;
      readonly text: string;
    }
  | {
      readonly kind: "paragraph";
      readonly text: string;
      readonly ref?: string;
      readonly label?: string;
      readonly noteRefs?: ReadonlyArray<number>;
    }
  | {
      readonly kind: "poetry";
      readonly lines: ReadonlyArray<string>;
      readonly ref?: string;
      readonly label?: string;
      readonly wordsOfJesus?: boolean;
      readonly noteRefs?: ReadonlyArray<number>;
    }
  | {
      readonly kind: "blockquote";
      readonly text: string;
      readonly noteRefs?: ReadonlyArray<number>;
    }
  | {
      readonly kind: "list";
      readonly items: ReadonlyArray<string>;
    }
  | {
      readonly kind: "table";
      readonly rows: ReadonlyArray<ReadonlyArray<string>>;
    };

export interface ExtractedScripRef {
  readonly unitKey: string;
  readonly osisRef: string;
  readonly rawCitation: string;
  readonly startVerseKey: number;
  readonly endVerseKey: number;
}

export interface ParsedUnit {
  readonly unitKey: string;
  readonly parentKey: string | null;
  readonly ord: number;
  readonly depth: number;
  readonly kind: "root" | "section" | "hymn" | "chapter" | "daf";
  readonly title: string;
  readonly sectionPath: ReadonlyArray<string>;
  readonly editorial: boolean;
  readonly blocks: ReadonlyArray<ReadingBlock>;
  readonly notes: ReadonlyArray<string>;
}

export interface ParsedPassage {
  readonly kind: "text" | "note";
  readonly unitKey: string | null;
  readonly ref: string | null;
  readonly startVerseKey: number | null;
  readonly endVerseKey: number | null;
  readonly label: string;
  readonly sectionPath: ReadonlyArray<string>;
  readonly body: string;
  readonly editorial: boolean;
}

export interface ParsedDocument {
  readonly source: StoredSourceKey;
  readonly externalId: string;
  readonly title: string;
  readonly work: string;
  readonly sha256: string;
  readonly collection: string;
  readonly collectionName: string;
  readonly authorId: string | null;
  readonly authorName: string;
  readonly credit: "single" | "mixed" | "anonymous" | null;
  readonly creditReason: string;
  readonly era: string | null;
  readonly activeYear: number | null;
  readonly traditions: ReadonlyArray<string>;
  readonly language: string;
  readonly url: string | null;
  readonly units: ReadonlyArray<ParsedUnit>;
  readonly passages: ReadonlyArray<ParsedPassage>;
  readonly scripRefs: ReadonlyArray<ExtractedScripRef>;
}
