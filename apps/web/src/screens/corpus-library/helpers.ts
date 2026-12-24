import type {
  BibleBookSummary,
  BibleChapterSummary,
  CorpusNotesFilter,
  CorpusOverviewResponse,
  CorpusSearchMode,
  CorpusSearchPayload,
  CorpusSearchResponse,
  CorpusSearchScope,
  CorpusSourceKey,
  CorpusWorkGroupSummary,
  CorpusWorkSourceKey,
  CorpusWorkSummary,
  CorpusWorkUnitResponse,
  OpenCorpusWorkspacePayload,
  ScriptureReadingResponse,
} from "@tuke/api-contract";
import type { BrowseTreeNode, FacetGroup } from "@tuke/components";
import type { CorpusSearchSourceKey } from "@tuke/features";
import { DEFAULT_BIBLE_TRANSLATION } from "../../lib/translation-preference";

const VALID_SOURCES: ReadonlySet<string> = new Set([
  "ccel",
  "bible",
  "sefaria",
  "pseudepigrapha",
]);

const WORK_SOURCES: ReadonlySet<string> = new Set([
  "ccel",
  "sefaria",
  "pseudepigrapha",
]);

const SOURCE_BROWSE_ORDER: readonly CorpusSourceKey[] = [
  "bible",
  "ccel",
  "sefaria",
  "pseudepigrapha",
];

const SOURCE_FALLBACK_LABELS: Readonly<Record<CorpusWorkSourceKey, string>> = {
  ccel: "Christian Classics Ethereal Library",
  sefaria: "Sefaria",
  pseudepigrapha: "Old Testament Pseudepigrapha",
};

export interface BrowsePageSlice<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
  readonly hasLoaded: boolean;
  readonly isLoading: boolean;
  readonly isLoadingMore: boolean;
  readonly errorMessage: string | null;
}

export const EMPTY_BROWSE_SLICE: BrowsePageSlice<never> = {
  items: [],
  nextCursor: null,
  hasLoaded: false,
  isLoading: false,
  isLoadingMore: false,
  errorMessage: null,
};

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

export function isWorkSourceKey(value: string): value is CorpusWorkSourceKey {
  return WORK_SOURCES.has(value);
}

export function sourceBranchId(source: CorpusSourceKey): string {
  return `source:${source}`;
}

export function bibleBookBranchId(book: string): string {
  return `bible-book:${book}`;
}

export function bibleChapterLeafId(book: string, chapter: number): string {
  return `bible-chapter:${book}:${chapter}`;
}

export function workGroupBranchId(
  source: CorpusWorkSourceKey,
  groupKey: string,
): string {
  return `group:${source}:${groupKey}`;
}

export function workLeafId(
  source: CorpusWorkSourceKey,
  workId: string,
): string {
  return `work:${source}:${workId}`;
}

export function workGroupSliceKey(
  source: CorpusWorkSourceKey,
  groupKey: string,
): string {
  return `${source}:${groupKey}`;
}

export type ParsedBrowseBranchId =
  | { readonly kind: "source"; readonly source: CorpusSourceKey }
  | { readonly kind: "bible-book"; readonly book: string }
  | {
      readonly kind: "work-group";
      readonly source: CorpusWorkSourceKey;
      readonly groupKey: string;
    };

export function parseBrowseBranchId(
  branchId: string,
): ParsedBrowseBranchId | null {
  if (branchId.startsWith("source:")) {
    const source = branchId.slice("source:".length);
    return isValidSourceKey(source) ? { kind: "source", source } : null;
  }
  if (branchId.startsWith("bible-book:")) {
    const book = branchId.slice("bible-book:".length);
    return book.length > 0 ? { kind: "bible-book", book } : null;
  }
  if (branchId.startsWith("group:")) {
    const rest = branchId.slice("group:".length);
    const sep = rest.indexOf(":");
    if (sep === -1) {
      return null;
    }
    const source = rest.slice(0, sep);
    const groupKey = rest.slice(sep + 1);
    return isWorkSourceKey(source) && groupKey.length > 0
      ? { kind: "work-group", source, groupKey }
      : null;
  }
  return null;
}

export type ParsedBrowseLeafId =
  | {
      readonly kind: "bible-chapter";
      readonly book: string;
      readonly chapter: number;
    }
  | {
      readonly kind: "work";
      readonly source: CorpusWorkSourceKey;
      readonly workId: string;
    };

export function parseBrowseLeafId(leafId: string): ParsedBrowseLeafId {
  if (leafId.startsWith("bible-chapter:")) {
    const rest = leafId.slice("bible-chapter:".length);
    const sep = rest.lastIndexOf(":");
    if (sep > 0) {
      const book = rest.slice(0, sep);
      const chapter = Number(rest.slice(sep + 1));
      if (Number.isInteger(chapter) && chapter >= 1) {
        return { kind: "bible-chapter", book, chapter };
      }
    }
  } else if (leafId.startsWith("work:")) {
    const rest = leafId.slice("work:".length);
    const sep = rest.indexOf(":");
    if (sep !== -1) {
      const source = rest.slice(0, sep);
      const workId = rest.slice(sep + 1);
      if (isWorkSourceKey(source) && workId.length > 0) {
        return { kind: "work", source, workId };
      }
    }
  }
  throw new Error(`Invalid browse leaf id: ${leafId}`);
}

export function deriveWorkBrowseGroup(work: {
  readonly authorId: string | null;
  readonly authorName: string;
  readonly collection: string;
  readonly collectionName: string;
}): {
  readonly key: string;
  readonly kind: "author" | "collection";
  readonly label: string;
} {
  const { authorId, authorName, collection, collectionName } = work;
  const trimmedName = authorName.trim();
  const trimmedId = (authorId ?? "").trim();
  if (trimmedName || trimmedId) {
    const label = trimmedName || trimmedId;
    const prefix = trimmedName ? "author" : "author-id";
    return { key: `${prefix}:${label}`, kind: "author", label };
  }
  const col = collection.trim();
  return {
    key: `collection:${col}`,
    kind: "collection",
    label: collectionName.trim() || col || "General",
  };
}

export function isSingleSelfCollection(
  source: CorpusWorkSourceKey,
  slice: BrowsePageSlice<CorpusWorkGroupSummary> | undefined,
): boolean {
  return Boolean(
    slice?.hasLoaded &&
      slice.nextCursor === null &&
      slice.items.map((item) => item.key).join(",") === `collection:${source}`,
  );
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

export function needsInitialBrowseLoad(
  slice:
    | {
        readonly hasLoaded: boolean;
        readonly isLoading: boolean;
        readonly errorMessage: string | null;
      }
    | undefined,
): boolean {
  return !slice?.hasLoaded && !slice?.isLoading && !slice?.errorMessage;
}

export function resolveActiveBrowseInfo(target: LibraryReaderTarget | null): {
  readonly activeLeafId: string;
  readonly ancestorBranchIds: readonly string[];
} | null {
  if (!target) {
    return null;
  }
  if (target.kind === "scripture") {
    return {
      activeLeafId: bibleChapterLeafId(
        target.response.book,
        target.response.startChapter,
      ),
      ancestorBranchIds: [
        sourceBranchId("bible"),
        bibleBookBranchId(target.response.book),
      ],
    };
  }
  if (!isWorkSourceKey(target.source)) {
    return null;
  }
  const group = deriveWorkBrowseGroup(target.response.work);
  return {
    activeLeafId: workLeafId(target.source, target.workId),
    ancestorBranchIds: [
      sourceBranchId(target.source),
      workGroupBranchId(target.source, group.key),
    ],
  };
}

export interface CorpusBrowseSlices {
  readonly expandedBranchIds: readonly string[];
  readonly bibleBooks: BrowsePageSlice<BibleBookSummary>;
  readonly bibleChaptersByBook: Readonly<
    Record<string, BrowsePageSlice<BibleChapterSummary>>
  >;
  readonly workGroupsBySource: Readonly<
    Record<string, BrowsePageSlice<CorpusWorkGroupSummary>>
  >;
  readonly worksByGroup: Readonly<
    Record<string, BrowsePageSlice<CorpusWorkSummary>>
  >;
}

export interface BuildCorpusBrowseTreeInput extends CorpusBrowseSlices {
  readonly overview: CorpusOverviewResponse | null;
  readonly readerTarget: LibraryReaderTarget | null;
}

export type BrowseFetchTarget =
  | { readonly kind: "bible-books"; readonly cursor: string | null }
  | {
      readonly kind: "bible-chapters";
      readonly book: string;
      readonly cursor: string | null;
    }
  | {
      readonly kind: "work-groups";
      readonly source: CorpusWorkSourceKey;
      readonly cursor: string | null;
    }
  | {
      readonly kind: "works";
      readonly source: CorpusWorkSourceKey;
      readonly groupKey: string;
      readonly cursor: string | null;
    };

function resolveBranchSlice(
  parsed: ParsedBrowseBranchId,
  state: CorpusBrowseSlices,
): {
  readonly target: BrowseFetchTarget;
  readonly slice: BrowsePageSlice<unknown> | undefined;
} {
  if (parsed.kind === "source") {
    if (parsed.source === "bible") {
      return {
        target: { kind: "bible-books", cursor: null },
        slice: state.bibleBooks,
      };
    }
    const groupsSlice = state.workGroupsBySource[parsed.source];
    if (isSingleSelfCollection(parsed.source, groupsSlice)) {
      const selfKey = `collection:${parsed.source}`;
      return {
        target: {
          kind: "works",
          source: parsed.source,
          groupKey: selfKey,
          cursor: null,
        },
        slice: state.worksByGroup[workGroupSliceKey(parsed.source, selfKey)],
      };
    }
    return {
      target: { kind: "work-groups", source: parsed.source, cursor: null },
      slice: groupsSlice,
    };
  }
  if (parsed.kind === "bible-book") {
    return {
      target: { kind: "bible-chapters", book: parsed.book, cursor: null },
      slice: state.bibleChaptersByBook[parsed.book],
    };
  }
  return {
    target: {
      kind: "works",
      source: parsed.source,
      groupKey: parsed.groupKey,
      cursor: null,
    },
    slice:
      state.worksByGroup[workGroupSliceKey(parsed.source, parsed.groupKey)],
  };
}

export function resolveAutoBrowseTargets(
  state: CorpusBrowseSlices,
): BrowseFetchTarget[] {
  const targets: BrowseFetchTarget[] = [];
  for (const branchId of state.expandedBranchIds) {
    const parsed = parseBrowseBranchId(branchId);
    if (!parsed) {
      continue;
    }
    const { target, slice } = resolveBranchSlice(parsed, state);
    if (needsInitialBrowseLoad(slice)) {
      targets.push(target);
    }
  }
  return targets;
}

export function resolveManualBrowseTargets(
  branchId: string,
  append: boolean,
  state: CorpusBrowseSlices,
): BrowseFetchTarget[] {
  const parsed = parseBrowseBranchId(branchId);
  if (!parsed) {
    return [];
  }
  const { target, slice } = resolveBranchSlice(parsed, state);
  if (!append) {
    return [target];
  }
  return slice?.nextCursor ? [{ ...target, cursor: slice.nextCursor }] : [];
}

function buildWorkLeaves(
  source: CorpusWorkSourceKey,
  worksSlice: BrowsePageSlice<CorpusWorkSummary>,
  activeWork: CorpusWorkSummary | null,
  activeLeafId: string | null,
): BrowseTreeNode[] {
  const works = [...worksSlice.items];
  if (activeWork && !works.some((w) => w.workId === activeWork.workId)) {
    works.push(activeWork);
    works.sort((a, b) => a.title.localeCompare(b.title));
  }
  return works.map((work) => {
    const id = workLeafId(source, work.workId);
    return {
      kind: "leaf" as const,
      id,
      label: work.title,
      isActive: id === activeLeafId,
    };
  });
}

export function buildCorpusBrowseTree(input: BuildCorpusBrowseTreeInput): {
  readonly nodes: BrowseTreeNode[];
  readonly activeLeafId: string | null;
} {
  const expandedSet = new Set(input.expandedBranchIds);
  const activeInfo = resolveActiveBrowseInfo(input.readerTarget);
  const activeLeafId = activeInfo?.activeLeafId ?? null;
  const activeScripture =
    input.readerTarget?.kind === "scripture"
      ? input.readerTarget.response
      : null;
  const activeWorkEntry =
    input.readerTarget?.kind === "work-unit" &&
    isWorkSourceKey(input.readerTarget.source)
      ? {
          source: input.readerTarget.source,
          work: input.readerTarget.response.work,
          group: deriveWorkBrowseGroup(input.readerTarget.response.work),
        }
      : null;

  const nodes: BrowseTreeNode[] = [];
  for (const sourceKey of SOURCE_BROWSE_ORDER) {
    const overviewSource = input.overview?.sources.find(
      (s) => s.key === sourceKey,
    );
    const hasActiveTargetInSource =
      (sourceKey === "bible" && activeScripture !== null) ||
      activeWorkEntry?.source === sourceKey;
    if (
      !hasActiveTargetInSource &&
      (!overviewSource || overviewSource.passages <= 0)
    ) {
      continue;
    }

    const branchId = sourceBranchId(sourceKey);
    const label =
      sourceKey === "bible"
        ? "Bible"
        : (overviewSource?.name ?? SOURCE_FALLBACK_LABELS[sourceKey]);

    if (sourceKey === "bible") {
      const books = [...input.bibleBooks.items];
      if (
        activeScripture &&
        !books.some((b) => b.book === activeScripture.book)
      ) {
        books.push({
          book: activeScripture.book,
          bookName: activeScripture.bookName,
          ord: 0,
          chapterCount: 0,
        });
      }

      const bookNodes: BrowseTreeNode[] = books.map((book) => {
        const bId = bibleBookBranchId(book.book);
        const chSlice =
          input.bibleChaptersByBook[book.book] ?? EMPTY_BROWSE_SLICE;
        const chapters: Array<{
          readonly chapter: number;
          readonly label: string;
        }> = [...chSlice.items];
        if (
          activeScripture?.book === book.book &&
          !chapters.some((c) => c.chapter === activeScripture.startChapter)
        ) {
          chapters.push({
            chapter: activeScripture.startChapter,
            label: activeScripture.displayLabel,
          });
          chapters.sort((a, b) => a.chapter - b.chapter);
        }

        return {
          kind: "branch" as const,
          id: bId,
          label: book.bookName,
          ...(book.chapterCount > 0 ? { count: book.chapterCount } : {}),
          isExpanded: expandedSet.has(bId),
          isLoading: chSlice.isLoading,
          isLoadingMore: chSlice.isLoadingMore,
          errorMessage: chSlice.errorMessage,
          hasMore: chSlice.nextCursor !== null,
          children: chapters.map((ch) => {
            const cId = bibleChapterLeafId(book.book, ch.chapter);
            return {
              kind: "leaf" as const,
              id: cId,
              label: ch.label,
              isActive: cId === activeLeafId,
            };
          }),
        };
      });

      nodes.push({
        kind: "branch",
        id: branchId,
        label,
        isExpanded: expandedSet.has(branchId),
        isLoading: input.bibleBooks.isLoading,
        isLoadingMore: input.bibleBooks.isLoadingMore,
        errorMessage: input.bibleBooks.errorMessage,
        hasMore: input.bibleBooks.nextCursor !== null,
        children: bookNodes,
      });
      continue;
    }

    const groupsSlice =
      input.workGroupsBySource[sourceKey] ?? EMPTY_BROWSE_SLICE;
    const isFlattened = isSingleSelfCollection(sourceKey, groupsSlice);
    if (isFlattened) {
      const selfKey = `collection:${sourceKey}`;
      const worksSlice =
        input.worksByGroup[workGroupSliceKey(sourceKey, selfKey)] ??
        EMPTY_BROWSE_SLICE;
      const activeForSelf =
        activeWorkEntry?.source === sourceKey &&
        activeWorkEntry.group.key === selfKey
          ? activeWorkEntry.work
          : null;
      nodes.push({
        kind: "branch",
        id: branchId,
        label,
        isExpanded: expandedSet.has(branchId),
        isLoading: worksSlice.isLoading,
        isLoadingMore: worksSlice.isLoadingMore,
        errorMessage: worksSlice.errorMessage,
        hasMore: worksSlice.nextCursor !== null,
        children: buildWorkLeaves(
          sourceKey,
          worksSlice,
          activeForSelf,
          activeLeafId,
        ),
      });
      continue;
    }

    const groups = [...groupsSlice.items];
    if (
      activeWorkEntry?.source === sourceKey &&
      !groups.some((g) => g.key === activeWorkEntry.group.key)
    ) {
      groups.push({
        key: activeWorkEntry.group.key,
        kind: activeWorkEntry.group.kind,
        label: activeWorkEntry.group.label,
        workCount: 0,
      });
      groups.sort(
        (a, b) =>
          a.label.localeCompare(b.label, "en", { sensitivity: "base" }) ||
          a.key.localeCompare(b.key),
      );
    }

    const groupNodes: BrowseTreeNode[] = groups.map((group) => {
      const gId = workGroupBranchId(sourceKey, group.key);
      const worksSlice =
        input.worksByGroup[workGroupSliceKey(sourceKey, group.key)] ??
        EMPTY_BROWSE_SLICE;
      const activeForGroup =
        activeWorkEntry?.source === sourceKey &&
        activeWorkEntry.group.key === group.key
          ? activeWorkEntry.work
          : null;
      return {
        kind: "branch" as const,
        id: gId,
        label: group.label,
        ...(group.workCount > 0 ? { count: group.workCount } : {}),
        isExpanded: expandedSet.has(gId),
        isLoading: worksSlice.isLoading,
        isLoadingMore: worksSlice.isLoadingMore,
        errorMessage: worksSlice.errorMessage,
        hasMore: worksSlice.nextCursor !== null,
        children: buildWorkLeaves(
          sourceKey,
          worksSlice,
          activeForGroup,
          activeLeafId,
        ),
      };
    });

    nodes.push({
      kind: "branch",
      id: branchId,
      label,
      isExpanded: expandedSet.has(branchId),
      isLoading: groupsSlice.isLoading,
      isLoadingMore: groupsSlice.isLoadingMore,
      errorMessage: groupsSlice.errorMessage,
      hasMore: groupsSlice.nextCursor !== null,
      children: groupNodes,
    });
  }

  return { nodes, activeLeafId };
}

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
