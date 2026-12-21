import rawTaxonomyData from "./taxonomy-data.json" with { type: "json" };

export interface EraSpec {
  readonly key: string;
  readonly label: string;
  readonly start: number | null;
  readonly end: number | null;
}

export interface SefariaCollectionSpec {
  readonly prefix: readonly [string] | readonly [string, string];
  readonly key: string;
  readonly name: string;
  readonly era: string | null;
  readonly year: number | null;
}

export const ERAS: ReadonlyArray<EraSpec> = rawTaxonomyData.eras;

export function eraByKey(key: string): EraSpec | undefined {
  return ERAS.find((era) => era.key === key);
}

const FALLBACK_ERA: EraSpec = ERAS[ERAS.length - 1] ?? {
  key: "since-2000",
  label: "Since 2000",
  start: 2000,
  end: null,
};

export function eraFor(year: number): EraSpec {
  const matched = ERAS.find(
    (era) =>
      (era.start === null || year >= era.start) &&
      (era.end === null || year < era.end),
  );
  return matched ?? FALLBACK_ERA;
}

export function activeYear(input: {
  readonly born?: number | null;
  readonly died?: number | null;
  readonly floruit?: number | null;
}): { readonly year: number; readonly how: string } | undefined {
  const { born, died, floruit } = input;
  if (
    typeof born === "number" &&
    typeof died === "number" &&
    Number.isFinite(born) &&
    Number.isFinite(died) &&
    died >= born
  ) {
    return {
      year: Math.floor((born + 20 + died) / 2),
      how: "middle of adult life",
    };
  }
  if (typeof floruit === "number" && Number.isFinite(floruit)) {
    return { year: floruit, how: "floruit" };
  }
  if (typeof died === "number" && Number.isFinite(died)) {
    return { year: died - 10, how: "ten years before death" };
  }
  if (typeof born === "number" && Number.isFinite(born)) {
    return { year: born + 40, how: "forty years after birth" };
  }
  return undefined;
}

export const SCHISM_YEAR = 1054;

const TRADITIONS: Readonly<Record<string, string>> = rawTaxonomyData.traditions;
const FAMILIES: Readonly<Record<string, Readonly<Record<string, string>>>> =
  rawTaxonomyData.families;
const WIKIDATA_RELIGIONS =
  rawTaxonomyData.wikidataReligions as unknown as Readonly<
    Record<string, readonly [tradition: string, family: string | null]>
  >;
const IGNORED_WIKIDATA_RELIGIONS: Readonly<Record<string, string>> =
  rawTaxonomyData.ignoredWikidataReligions;

export const TRADITION_KEYS: ReadonlyArray<string> =
  rawTaxonomyData.traditionKeys;

interface WikidataClaimLabel {
  readonly qid: string;
  readonly label?: string;
  readonly start?: number | null;
  readonly end?: number | null;
}

export interface WikidataEntityLike {
  readonly qid?: string;
  readonly religions?: ReadonlyArray<WikidataClaimLabel>;
  readonly languages?: ReadonlyArray<{ readonly label?: string }>;
}

export interface TraditionProposal {
  readonly tradition: string;
  readonly family: string | null;
  readonly startYear: number | null;
  readonly endYear: number | null;
}

function languageFamily(
  languages: ReadonlyArray<{ readonly label?: string }>,
): string | null {
  const matched = new Set<string>();
  for (const lang of languages) {
    const label = (lang.label ?? "").toLowerCase();
    if (label.includes("greek")) matched.add("greek");
    if (label.includes("latin")) matched.add("latin");
    if (label.includes("syriac")) matched.add("syriac");
  }
  return matched.size === 1 ? (Array.from(matched)[0] ?? null) : null;
}

function resolveNestedFamily(families: ReadonlySet<string>): {
  readonly agree: boolean;
  readonly family: string | null;
} {
  if (families.size <= 1) {
    return { agree: true, family: Array.from(families)[0] ?? null };
  }
  if (families.size === 2 && families.has("reformed")) {
    if (families.has("congregational")) {
      return { agree: true, family: "congregational" };
    }
    if (families.has("baptist")) {
      return { agree: true, family: "baptist" };
    }
  }
  return { agree: false, family: null };
}

export function deriveTraditions(
  entity: WikidataEntityLike | undefined,
  personActiveYear: number | null,
): ReadonlyArray<TraditionProposal> {
  if (!entity) return [];
  const religions = entity.religions ?? [];
  const hasUnknown = religions.some(
    (r) =>
      !(r.qid in WIKIDATA_RELIGIONS) && !(r.qid in IGNORED_WIKIDATA_RELIGIONS),
  );
  if (hasUnknown) return [];

  if (personActiveYear !== null && personActiveYear < SCHISM_YEAR) {
    if (religions.length === 0) return [];
    const mapped = religions
      .map((r) => WIKIDATA_RELIGIONS[r.qid])
      .filter(
        (entry): entry is readonly [string, string | null] =>
          entry !== undefined,
      );
    if (mapped.some(([tradition]) => tradition === "jewish")) {
      return [
        { tradition: "jewish", family: null, startYear: null, endYear: null },
      ];
    }
    const explicitFamily =
      mapped.find(([t, f]) => t === "early-church" && f !== null)?.[1] ?? null;
    const family = explicitFamily ?? languageFamily(entity.languages ?? []);
    return [
      { tradition: "early-church", family, startYear: null, endYear: null },
    ];
  }

  if (religions.length === 0) return [];
  const grouped = new Map<
    string,
    {
      readonly families: Set<string>;
      readonly starts: number[];
      readonly ends: number[];
      undated: boolean;
    }
  >();

  for (const r of religions) {
    if (r.qid in IGNORED_WIKIDATA_RELIGIONS) continue;
    const mapped = WIKIDATA_RELIGIONS[r.qid];
    if (!mapped) continue;
    const [tradition, family] = mapped;
    let bucket = grouped.get(tradition);
    if (!bucket) {
      bucket = { families: new Set(), starts: [], ends: [], undated: false };
      grouped.set(tradition, bucket);
    }
    if (family) bucket.families.add(family);
    if (typeof r.start === "number") bucket.starts.push(r.start);
    if (typeof r.end === "number") bucket.ends.push(r.end);
    if (r.start === undefined && r.end === undefined) bucket.undated = true;
    if (r.start === null && r.end === null) bucket.undated = true;
  }

  if (grouped.size === 0) return [];
  if (
    grouped.size > 1 &&
    Array.from(grouped.values()).some((bucket) => bucket.undated)
  ) {
    return [];
  }

  const proposals: TraditionProposal[] = [];
  for (const [tradition, bucket] of grouped) {
    const { agree, family } = resolveNestedFamily(bucket.families);
    if (!agree) return [];
    proposals.push({
      tradition,
      family,
      startYear:
        grouped.size > 1 && bucket.starts.length > 0
          ? Math.min(...bucket.starts)
          : null,
      endYear:
        grouped.size > 1 && bucket.ends.length > 0
          ? Math.max(...bucket.ends)
          : null,
    });
  }

  return proposals.toSorted(
    (a, b) =>
      (a.startYear ?? -9999) - (b.startYear ?? -9999) ||
      a.tradition.localeCompare(b.tradition),
  );
}

export function searchTraditionKeys(
  tradition: string,
  family: string | null | undefined,
): ReadonlyArray<string> {
  return family ? [tradition, family] : [tradition];
}

export function traditionNames(
  keys: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const keySet = new Set(keys);
  const out: string[] = [];
  for (const [tradition, label] of Object.entries(TRADITIONS)) {
    if (!keySet.has(tradition)) continue;
    const families = Object.entries(FAMILIES[tradition] ?? {})
      .filter(([familyKey]) => keySet.has(familyKey))
      .map(([, familyLabel]) => familyLabel);
    out.push(families.length > 0 ? `${label} (${families.join(", ")})` : label);
  }
  return out;
}

export const SEFARIA_COLLECTIONS: ReadonlyArray<SefariaCollectionSpec> =
  rawTaxonomyData.sefariaCollections as unknown as ReadonlyArray<SefariaCollectionSpec>;

export function collectionForCategories(
  categories: ReadonlyArray<string>,
): SefariaCollectionSpec | undefined {
  for (const length of [2, 1]) {
    if (categories.length < length) continue;
    const found = SEFARIA_COLLECTIONS.find(
      (col) =>
        col.prefix.length === length &&
        col.prefix.every((segment, idx) => categories[idx] === segment),
    );
    if (found) return found;
  }
  return undefined;
}

export type PublicSourceKey = "ccel" | "bible" | "sefaria" | "pseudepigrapha";
export type StoredSourceKey =
  | "ccel"
  | "biblegateway"
  | "sefaria"
  | "pseudepigrapha";

export const PUBLIC_TO_STORED_SOURCE: Readonly<
  Record<PublicSourceKey, StoredSourceKey>
> = {
  ccel: "ccel",
  bible: "biblegateway",
  sefaria: "sefaria",
  pseudepigrapha: "pseudepigrapha",
};

export const STORED_TO_PUBLIC_SOURCE: Readonly<
  Record<StoredSourceKey, PublicSourceKey>
> = {
  ccel: "ccel",
  biblegateway: "bible",
  sefaria: "sefaria",
  pseudepigrapha: "pseudepigrapha",
};

interface FilterOptionValue {
  readonly key: string;
  readonly name: string;
  readonly parent?: string;
}

interface SourceFilterSpec {
  readonly key: string;
  readonly name: string;
  readonly kind: "choice";
  readonly options: "fixed" | "per-search";
  readonly values: ReadonlyArray<FilterOptionValue>;
  readonly description?: string;
}

export interface SourceSpec {
  readonly key: PublicSourceKey;
  readonly name: string;
  readonly description: string;
  readonly filters: ReadonlyArray<SourceFilterSpec>;
}

const FILTER_VALUES = rawTaxonomyData.filterValues as Readonly<
  Record<string, ReadonlyArray<FilterOptionValue>>
>;

export const SOURCE_SPECS: ReadonlyArray<SourceSpec> =
  rawTaxonomyData.sourceSpecs.map((spec) => ({
    key: spec.key as PublicSourceKey,
    name: spec.name,
    description: spec.description,
    filters: spec.filters.map((f) => ({
      key: f.key,
      name: f.name,
      kind: "choice" as const,
      options: f.options as "fixed" | "per-search",
      values: FILTER_VALUES[f.values] ?? [],
      ...(f.description ? { description: f.description } : {}),
    })),
  }));

export function sourceSpec(key: string): SourceSpec | undefined {
  return SOURCE_SPECS.find((spec) => spec.key === key);
}
