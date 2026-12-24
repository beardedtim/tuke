import type { ScriptureReadingResponse } from "@tuke/api-contract";

/** Bible translation the library reader opens when the user has no choice saved. */
export const DEFAULT_BIBLE_TRANSLATION = "NRSVUE";

export const PREFERRED_TRANSLATION_STORAGE_KEY = "tuke.library.translation";

export type TranslationStorage = Pick<Storage, "getItem" | "setItem">;

/**
 * Returns browser localStorage, or null where reading it throws (for example
 * sandboxed frames or disabled site data).
 */
export function browserStorage(
  get: () => TranslationStorage = () => globalThis.localStorage,
): TranslationStorage | null {
  try {
    return get();
  } catch (error) {
    if (error instanceof DOMException) return null;
    throw error;
  }
}

/** Reads the last translation the user chose in the reader, if any. */
export function readPreferredTranslation(
  storage: TranslationStorage | null = browserStorage(),
): string | null {
  if (storage === null) return null;
  let stored: string | null;
  try {
    stored = storage.getItem(PREFERRED_TRANSLATION_STORAGE_KEY);
  } catch (error) {
    if (error instanceof DOMException) return null;
    throw error;
  }
  const trimmed = stored?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Remembers the translation the user chose. Returns false when the browser
 * refuses (private browsing or a full quota), in which case the choice is
 * simply not remembered.
 */
export function writePreferredTranslation(
  translation: string,
  storage: TranslationStorage | null = browserStorage(),
): boolean {
  if (storage === null) return false;
  try {
    storage.setItem(PREFERRED_TRANSLATION_STORAGE_KEY, translation);
    return true;
  } catch (error) {
    if (error instanceof DOMException) return false;
    throw error;
  }
}

/**
 * Picks the translation to read from those available: the user's saved
 * choice, then NRSVue, then the first available. Matching ignores case and
 * returns the available key as written. Returns null when nothing is known.
 */
export function resolveBibleTranslation(
  preferred: string | null,
  available: readonly string[],
): string | null {
  for (const candidate of [preferred, DEFAULT_BIBLE_TRANSLATION]) {
    const match = available.find(
      (key) => key.toUpperCase() === candidate?.toUpperCase(),
    );
    if (match !== undefined) return match;
  }
  return available[0] ?? null;
}

/**
 * Keeps only one translation's verses. When the request named no
 * translation the API returns every translation interleaved, so the reader
 * narrows the response to the resolved one.
 */
export function narrowScriptureToOneTranslation(
  response: ScriptureReadingResponse,
  preferred: string | null,
): {
  readonly response: ScriptureReadingResponse;
  readonly translation: string | null;
} {
  const inResponse = [...new Set(response.verses.map((v) => v.translation))];
  const translation = resolveBibleTranslation(preferred, inResponse);
  return {
    translation,
    response: {
      ...response,
      verses: response.verses.filter((v) => v.translation === translation),
    },
  };
}
