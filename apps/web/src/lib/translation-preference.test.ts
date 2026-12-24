import type { ScriptureReadingResponse } from "@tuke/api-contract";
import { describe, expect, it } from "vitest";
import {
  browserStorage,
  DEFAULT_BIBLE_TRANSLATION,
  narrowScriptureToOneTranslation,
  PREFERRED_TRANSLATION_STORAGE_KEY,
  readPreferredTranslation,
  resolveBibleTranslation,
  type TranslationStorage,
  writePreferredTranslation,
} from "./translation-preference";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const storage: TranslationStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
  return { storage, data };
}

const throwingStorage: TranslationStorage = {
  getItem: () => {
    throw new DOMException("denied", "SecurityError");
  },
  setItem: () => {
    throw new DOMException("full", "QuotaExceededError");
  },
};

const buggyStorage: TranslationStorage = {
  getItem: () => {
    throw new TypeError("bug");
  },
  setItem: () => {
    throw new TypeError("bug");
  },
};

function verse(translation: string, ref: string) {
  return {
    translation,
    translationName: translation,
    ref,
    label: ref.split(".").at(-1) ?? "",
    heading: "",
    text: `${translation} ${ref}`,
    blocks: [],
    footnotes: [],
  };
}

const MIXED: ScriptureReadingResponse = {
  osisRef: "John.3",
  displayLabel: "John 3",
  book: "John",
  bookName: "John",
  startChapter: 3,
  endChapter: 3,
  isWholeChapter: true,
  prevChapterRef: "John.2",
  nextChapterRef: "John.4",
  verses: [
    verse("CEB", "John.3.1"),
    verse("CEB", "John.3.2"),
    verse("NIV", "John.3.1"),
    verse("NRSVUE", "John.3.1"),
    verse("NRSVUE", "John.3.2"),
  ],
  crossReferences: [],
  citingClassics: [],
};

describe("translation preference", () => {
  it("defaults to NRSVue", () => {
    expect(DEFAULT_BIBLE_TRANSLATION).toBe("NRSVUE");
  });

  it("reads, trims, and writes the saved translation", () => {
    const { storage, data } = memoryStorage();
    expect(readPreferredTranslation(storage)).toBeNull();

    writePreferredTranslation("NIV", storage);
    expect(data.get(PREFERRED_TRANSLATION_STORAGE_KEY)).toBe("NIV");
    expect(PREFERRED_TRANSLATION_STORAGE_KEY).toBe("tuke.library.translation");
    expect(readPreferredTranslation(storage)).toBe("NIV");

    data.set(PREFERRED_TRANSLATION_STORAGE_KEY, "  KJV ");
    expect(readPreferredTranslation(storage)).toBe("KJV");
    data.set(PREFERRED_TRANSLATION_STORAGE_KEY, "   ");
    expect(readPreferredTranslation(storage)).toBeNull();
  });

  it("tolerates missing or refusing storage but surfaces real bugs", () => {
    expect(readPreferredTranslation(null)).toBeNull();
    expect(readPreferredTranslation(throwingStorage)).toBeNull();
    expect(writePreferredTranslation("NIV", null)).toBe(false);
    expect(writePreferredTranslation("NIV", throwingStorage)).toBe(false);
    expect(writePreferredTranslation("NIV", memoryStorage().storage)).toBe(
      true,
    );
    expect(() => readPreferredTranslation(buggyStorage)).toThrow(TypeError);
    expect(() => writePreferredTranslation("NIV", buggyStorage)).toThrow(
      TypeError,
    );
  });

  it("falls back to no storage only when the browser refuses access", () => {
    const { storage } = memoryStorage();
    expect(browserStorage(() => storage)).toBe(storage);
    expect(browserStorage()).toBe(localStorage);
    expect(
      browserStorage(() => {
        throw new DOMException("blocked", "SecurityError");
      }),
    ).toBeNull();
    expect(() =>
      browserStorage(() => {
        throw new TypeError("bug");
      }),
    ).toThrow(TypeError);
  });

  it("uses browser localStorage by default", () => {
    localStorage.removeItem(PREFERRED_TRANSLATION_STORAGE_KEY);
    expect(readPreferredTranslation()).toBeNull();
    writePreferredTranslation("CEB");
    expect(localStorage.getItem(PREFERRED_TRANSLATION_STORAGE_KEY)).toBe("CEB");
    expect(readPreferredTranslation()).toBe("CEB");
    localStorage.removeItem(PREFERRED_TRANSLATION_STORAGE_KEY);
  });

  it("resolves saved choice, then NRSVue, then the first available", () => {
    const available = ["CEB", "NIV", "NRSVUE"];
    expect(resolveBibleTranslation("niv", available)).toBe("NIV");
    expect(resolveBibleTranslation(null, available)).toBe("NRSVUE");
    expect(resolveBibleTranslation("ESV", available)).toBe("NRSVUE");
    expect(resolveBibleTranslation(null, ["nrsvue", "CEB"])).toBe("nrsvue");
    expect(resolveBibleTranslation("ESV", ["WEB", "KJV"])).toBe("WEB");
    expect(resolveBibleTranslation(null, ["WEB", "KJV"])).toBe("WEB");
    expect(resolveBibleTranslation("NIV", [])).toBeNull();
  });

  it("narrows a mixed response to one translation", () => {
    const byDefault = narrowScriptureToOneTranslation(MIXED, null);
    expect(byDefault.translation).toBe("NRSVUE");
    expect(byDefault.response.verses.map((v) => v.text)).toEqual([
      "NRSVUE John.3.1",
      "NRSVUE John.3.2",
    ]);
    expect(byDefault.response.osisRef).toBe("John.3");

    const preferred = narrowScriptureToOneTranslation(MIXED, "niv");
    expect(preferred.translation).toBe("NIV");
    expect(preferred.response.verses.map((v) => v.text)).toEqual([
      "NIV John.3.1",
    ]);

    const empty = narrowScriptureToOneTranslation(
      { ...MIXED, verses: [] },
      "NIV",
    );
    expect(empty.translation).toBeNull();
    expect(empty.response.verses).toEqual([]);
  });
});
