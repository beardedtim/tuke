import { createHash } from "node:crypto";

export const MAX_WORDS = 400;
export const PASSAGE_NAMESPACE = "d19aaf86-01f6-41f0-814b-369e5a2a06a1";

const SENTENCE_END_RE = /(?<=[.!?])["'\u201d\u2019)\]]*\s+/gu;
const MIN_FINGERPRINT_WORDS = 12;
const MAX_FINGERPRINT_WORDS = 50;

function splitSentences(text: string): ReadonlyArray<string> {
  const pieces: string[] = [];
  let start = 0;
  for (const match of text.matchAll(SENTENCE_END_RE)) {
    const end = match.index + match[0].length;
    const part = text.slice(start, end).trim();
    if (part.length > 0) pieces.push(part);
    start = end;
  }
  const tail = text.slice(start).trim();
  if (tail.length > 0) pieces.push(tail);
  return pieces;
}

export function splitBlock(
  text: string,
  maxWords: number = MAX_WORDS,
): ReadonlyArray<string> {
  const words = text.trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return [];
  if (words.length <= maxWords) return [text.trim()];

  const pieces: string[] = [];
  let current: string[] = [];

  for (const sentence of splitSentences(text.trim())) {
    let sentenceWords = sentence.split(/\s+/u).filter(Boolean);
    if (current.length + sentenceWords.length <= maxWords) {
      current.push(...sentenceWords);
      continue;
    }
    if (current.length > 0) {
      pieces.push(current.join(" "));
      current = [];
    }
    while (sentenceWords.length > maxWords) {
      pieces.push(sentenceWords.slice(0, maxWords).join(" "));
      sentenceWords = sentenceWords.slice(maxWords);
    }
    current = sentenceWords;
  }

  if (current.length > 0) {
    pieces.push(current.join(" "));
  }
  return pieces;
}

export function chunkBlocks(
  blocks: ReadonlyArray<string>,
  maxWords: number = MAX_WORDS,
): ReadonlyArray<string> {
  const pieces: string[] = [];
  for (const block of blocks) {
    const trimmed = block.trim();
    if (trimmed.length === 0) continue;
    pieces.push(...splitBlock(trimmed, maxWords));
  }

  const passages: string[][] = [];
  let total = 0;

  for (const piece of pieces) {
    const count = piece.split(/\s+/u).filter(Boolean).length;
    if (passages.length > 0 && total + count <= maxWords) {
      passages[passages.length - 1]?.push(piece);
      total += count;
    } else {
      passages.push([piece]);
      total = count;
    }
  }

  return passages.map((group) => group.join("\n\n"));
}

function uuidToBytes(uuid: string): Uint8Array {
  const hex = uuid.replace(/-/gu, "").toLowerCase();
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToUuid(bytes: Uint8Array): string {
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function uuidV5(namespaceUuid: string, name: string): string {
  const nsBytes = uuidToBytes(namespaceUuid);
  const nameBytes = Buffer.from(name, "utf8");
  const digest = createHash("sha1").update(nsBytes).update(nameBytes).digest();
  const result = new Uint8Array(digest.subarray(0, 16));
  result[6] = ((result[6] ?? 0) & 0x0f) | 0x50;
  result[8] = ((result[8] ?? 0) & 0x3f) | 0x80;
  return bytesToUuid(result);
}

export interface PassageIdentityInput {
  readonly kind: "text" | "note";
  readonly unitKey: string | null;
  readonly ref: string | null;
  readonly sectionPath: ReadonlyArray<string>;
  readonly body: string;
}

export function computePassageUuids(
  source: string,
  externalId: string,
  passages: ReadonlyArray<PassageIdentityInput>,
): ReadonlyArray<string> {
  const seen = new Map<string, number>();
  return passages.map((passage) => {
    const baseParts = [
      source,
      externalId,
      passage.kind,
      passage.unitKey,
      passage.ref,
      [...passage.sectionPath],
      passage.body,
    ];
    const baseKey = JSON.stringify(baseParts);
    const occurrence = seen.get(baseKey) ?? 0;
    seen.set(baseKey, occurrence + 1);
    const name = JSON.stringify([...baseParts, occurrence]);
    return uuidV5(PASSAGE_NAMESPACE, name);
  });
}

export function computePassageFingerprint(body: string): string | null {
  const normalized = body
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  if (normalized.length === 0) return null;
  const words = normalized.split(/\s+/u).filter(Boolean);
  if (words.length < MIN_FINGERPRINT_WORDS) return null;
  const slice = words.slice(0, MAX_FINGERPRINT_WORDS).join(" ");
  return createHash("sha256").update(slice, "utf8").digest("hex").slice(0, 32);
}
