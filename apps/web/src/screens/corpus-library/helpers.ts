import type {
  CorpusNotesFilter,
  CorpusOverviewResponse,
  CorpusSearchMode,
  CorpusSearchPayload,
  CorpusSearchResponse,
  CorpusSearchScope,
  CorpusSourceKey,
  CorpusWorkUnitResponse,
  OpenCorpusWorkspacePayload,
  ScriptureReadingResponse,
} from "@tuke/api-contract";
import type { FacetGroup } from "@tuke/components";
import type { CorpusSearchSourceKey } from "@tuke/features";
import { DEFAULT_BIBLE_TRANSLATION } from "../../lib/translation-preference";

const VALID_SOURCES: ReadonlySet<string> = new Set([
  "ccel",
  "bible",
  "sefaria",
  "pseudepigrapha",
]);

export type LibraryDeepLink =
  | {
      readonly kind: "scripture";
      readonly ref: string;
      readonly translation: string;
    }
  | {
      readonly kind: "work-unit";
      readonly source: CorpusSourceKey;
      readonly workId: string;
      readonly unitKey: string | null;
    };

export function resolveLibraryDeepLink(input: {
  readonly bible: {
    readonly translation: string;
    readonly book: string;
    readonly chapter: string;
  } | null;
  readonly unit: {
    readonly source: string;
    readonly workId: string;
    readonly unitKey: string;
  } | null;
  readonly work: {
    readonly source: string;
    readonly workId: string;
  } | null;
}): LibraryDeepLink | null {
  if (input.bible) {
    return {
      kind: "scripture",
      ref: `${input.bible.book} ${input.bible.chapter}`,
      translation: input.bible.translation,
    };
  }
  if (input.unit && isValidSourceKey(input.unit.source)) {
    return {
      kind: "work-unit",
      source: input.unit.source,
      workId: input.unit.workId,
      unitKey: input.unit.unitKey,
    };
  }
  if (input.work && isValidSourceKey(input.work.source)) {
    return {
      kind: "work-unit",
      source: input.work.source,
      workId: input.work.workId,
      unitKey: null,
    };
  }
  return null;
}

export function isValidSourceKey(value: string): value is CorpusSourceKey {
  return VALID_SOURCES.has(value);
}

export function toggleSourceInList(
  current: readonly CorpusSearchSourceKey[],
  source: CorpusSearchSourceKey,
): CorpusSearchSourceKey[] {
  return current.includes(source)
    ? current.filter((item) => item !== source)
    : [...current, source];
}

export function updateFacetRecord(
  current: Readonly<Record<string, string>>,
  groupKey: string,
  value: string | null,
): Record<string, string> {
  const next = { ...current };
  if (value === null) {
    delete next[groupKey];
  } else {
    next[groupKey] = value;
  }
  return next;
}

export interface BuildSearchPayloadInput {
  readonly query: string;
  readonly selectedSources: readonly CorpusSearchSourceKey[];
  readonly selectedFacets: Readonly<Record<string, string>>;
  readonly authorQuery: string;
  readonly mode: CorpusSearchMode;
  readonly notesFilter: CorpusNotesFilter;
  readonly overview: CorpusOverviewResponse | null;
  readonly cursor?: string | null;
}

export function buildCorpusSearchPayload(
  input: BuildSearchPayloadInput,
): CorpusSearchPayload {
  const trimmedAuthor = input.authorQuery.trim();
  const activeFilters: Record<string, string> = {
    ...input.selectedFacets,
    ...(trimmedAuthor ? { author: trimmedAuthor } : {}),
  };

  const hasFilters = Object.keys(activeFilters).length > 0;
  const targetSources: readonly CorpusSourceKey[] =
    input.selectedSources.length > 0
      ? input.selectedSources
      : hasFilters
        ? (input.overview?.sources.map((s) => s.key) ?? ["ccel"])
        : [];

  const scopes: CorpusSearchScope[] = targetSources.map((src) => {
    const spec = input.overview?.sources.find((s) => s.key === src);
    const allowedKeys = new Set(spec?.filters.map((f) => f.key) ?? []);
    const filtered: Record<string, string> = {};
    for (const [key, val] of Object.entries(activeFilters)) {
      if (allowedKeys.size === 0 || allowedKeys.has(key)) {
        filtered[key] = val;
      }
    }
    return {
      source: src,
      ...(Object.keys(filtered).length > 0 ? { filters: filtered } : {}),
    };
  });

  return {
    query: input.query.trim(),
    ...(scopes.length > 0 ? { scopes } : {}),
    mode: input.mode,
    notes: input.notesFilter,
    facets: true,
    limit: 20,
    ...(input.cursor ? { cursor: input.cursor } : {}),
  };
}

export function buildLibraryFacetGroups(
  overview: CorpusOverviewResponse | null,
  selectedSources: readonly CorpusSearchSourceKey[],
  searchResponse: CorpusSearchResponse | null,
  selectedFacets: Readonly<Record<string, string>>,
): FacetGroup[] {
  const specsByKey = new Map<
    string,
    {
      label: string;
      options: Map<string, { value: string; label: string; count: number }>;
    }
  >();

  const relevantSources =
    selectedSources.length > 0
      ? (overview?.sources.filter((s) => selectedSources.includes(s.key)) ?? [])
      : (overview?.sources ?? []);

  for (const src of relevantSources) {
    const dynamicSourceFacets = searchResponse?.facets[src.key];
    for (const filter of src.filters) {
      if (filter.key === "author") {
        continue;
      }
      const values = dynamicSourceFacets?.[filter.key] ?? filter.values;
      if (values.length === 0) {
        continue;
      }
      const existing = specsByKey.get(filter.key) ?? {
        label: filter.name,
        options: new Map(),
      };
      for (const val of values.slice(0, 8)) {
        const prev = existing.options.get(val.key);
        existing.options.set(val.key, {
          value: val.key,
          label: val.name,
          count: (prev?.count ?? 0) + val.count,
        });
      }
      specsByKey.set(filter.key, existing);
    }
  }

  return Array.from(specsByKey.entries()).map(([key, group]) => ({
    key,
    label: group.label,
    selectedValue: selectedFacets[key] ?? null,
    options: Array.from(group.options.values()),
  }));
}

export type LibraryReaderTarget =
  | {
      readonly kind: "scripture";
      readonly ref: string;
      readonly translation: string | null;
      readonly response: ScriptureReadingResponse;
    }
  | {
      readonly kind: "work-unit";
      readonly source: CorpusSourceKey;
      readonly workId: string;
      readonly unitKey: string;
      readonly response: CorpusWorkUnitResponse;
    };

export function resolveAdjacentTarget(
  target: LibraryReaderTarget | null,
  direction: "prev" | "next",
): LibraryDeepLink | null {
  if (!target) {
    return null;
  }
  if (target.kind === "scripture") {
    const ref =
      direction === "prev"
        ? target.response.prevChapterRef
        : target.response.nextChapterRef;
    return ref
      ? {
          kind: "scripture",
          ref,
          translation: target.translation ?? DEFAULT_BIBLE_TRANSLATION,
        }
      : null;
  }
  const unitKey =
    direction === "prev"
      ? target.response.prevUnitKey
      : target.response.nextUnitKey;
  return unitKey
    ? {
        kind: "work-unit",
        source: target.source,
        workId: target.workId,
        unitKey,
      }
    : null;
}

export function pickMostRecentSessionId(
  sessions: readonly { readonly id: string; readonly lastUsedAt: string }[],
): string | null {
  const sorted = [...sessions].sort((a, b) =>
    b.lastUsedAt.localeCompare(a.lastUsedAt),
  );
  return sorted[0]?.id ?? null;
}

export function buildOpenCorpusWorkspacePayload(
  target: LibraryReaderTarget,
): OpenCorpusWorkspacePayload {
  if (target.kind === "scripture") {
    return {
      title: target.response.displayLabel,
      subtitle: target.response.verses[0]?.translationName ?? "Scripture",
      target: {
        kind: "scripture",
        ref: target.response.osisRef,
        ...(target.translation ? { translation: target.translation } : {}),
      },
    };
  }

  return {
    title: `${target.response.work.title}, ${target.response.title}`,
    subtitle: target.response.work.authorName,
    target: {
      kind: "work-unit",
      source: target.source === "bible" ? "ccel" : target.source,
      workId: target.workId,
      unitKey: target.unitKey,
    },
  };
}
