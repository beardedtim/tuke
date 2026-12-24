import type {
  CorpusWorkUnitResponse,
  ScriptureReadingResponse,
  SessionMessage,
  SessionSummary,
  WorkspaceItem,
} from "@tuke/api-contract";
import type { WorkspaceTabItem } from "@tuke/features";
import {
  mapScriptureToDocumentView,
  mapWorkUnitToDocumentView,
} from "../../lib/corpus-mappers";

export type CachedCorpusPayload =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | {
      readonly status: "scripture";
      readonly response: ScriptureReadingResponse;
      readonly translation: string | null;
    }
  | {
      readonly status: "work-unit";
      readonly response: CorpusWorkUnitResponse;
    };

export function sortSessionsMostRecentFirst(
  sessions: ReadonlyArray<SessionSummary>,
): SessionSummary[] {
  return [...sessions].sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
}

export function upsertAndSortSessions(
  sessions: ReadonlyArray<SessionSummary>,
  updated: SessionSummary,
): SessionSummary[] {
  const exists = sessions.some((item) => item.id === updated.id);
  const next = exists
    ? sessions.map((item) => (item.id === updated.id ? updated : item))
    : [updated, ...sessions];
  return sortSessionsMostRecentFirst(next);
}

export function mapMessageToConversationItem(
  message: SessionMessage,
  workspaceItems: ReadonlyArray<WorkspaceItem>,
  streamingMessageId: string | null,
) {
  const byId = new Map(workspaceItems.map((item) => [item.id, item]));
  const openedNotes = message.openedItemIds.map((id) => ({
    id,
    title: byId.get(id)?.title ?? "Study note",
  }));

  return {
    id: message.id,
    role: message.role,
    content: message.content,
    openedNotes,
    isStreaming: message.id === streamingMessageId,
  };
}

export function mapWorkspaceNotes(
  workspaceItems: ReadonlyArray<WorkspaceItem>,
): ReadonlyArray<{
  readonly id: string;
  readonly title: string;
  readonly contentHtml: string;
}> {
  return workspaceItems
    .filter((item) => item.kind === "note")
    .map((item) => ({
      id: item.id,
      title: item.title,
      contentHtml: item.contentHtml,
    }));
}

/**
 * Returns the translation a loaded Scripture item is showing, as a target
 * fragment, so follow-up reads such as cross-references stay in it.
 */
export function keepScriptureTranslation(
  cached: CachedCorpusPayload | undefined,
): { readonly translation?: string } {
  return cached !== undefined &&
    "translation" in cached &&
    cached.translation !== null
    ? { translation: cached.translation }
    : {};
}

export function resolveWorkspaceAdjacentTarget(
  cached: CachedCorpusPayload | undefined,
  direction: "prev" | "next",
):
  | {
      readonly kind: "scripture";
      readonly ref: string;
      readonly translation?: string;
    }
  | {
      readonly kind: "work-unit";
      readonly source: "ccel" | "sefaria" | "pseudepigrapha";
      readonly workId: string;
      readonly unitKey: string;
    }
  | null {
  if (cached?.status === "scripture") {
    const ref =
      direction === "prev"
        ? cached.response.prevChapterRef
        : cached.response.nextChapterRef;
    return ref
      ? {
          kind: "scripture",
          ref,
          ...(cached.translation ? { translation: cached.translation } : {}),
        }
      : null;
  }
  if (cached?.status === "work-unit") {
    const unitKey =
      direction === "prev"
        ? cached.response.prevUnitKey
        : cached.response.nextUnitKey;
    if (!unitKey) {
      return null;
    }
    const source =
      cached.response.work.source === "bible"
        ? "ccel"
        : cached.response.work.source;
    return {
      kind: "work-unit",
      source,
      workId: cached.response.work.workId,
      unitKey,
    };
  }
  return null;
}

export function mapWorkspaceTabItems(
  workspaceItems: ReadonlyArray<WorkspaceItem>,
  corpusCache: ReadonlyMap<string, CachedCorpusPayload>,
  availableTranslations: readonly {
    readonly key: string;
    readonly label: string;
  }[],
): WorkspaceTabItem[] {
  return workspaceItems.map((item): WorkspaceTabItem => {
    if (item.kind === "note") {
      return {
        kind: "note",
        id: item.id,
        title: item.title,
        contentHtml: item.contentHtml,
      };
    }

    const cached = corpusCache.get(item.id);
    if (!cached || cached.status === "loading") {
      return {
        kind: "document",
        id: item.id,
        title: item.title,
        subtitle: item.subtitle,
        isLoading: true,
        blocks: [],
      };
    }

    if (cached.status === "error") {
      return {
        kind: "document",
        id: item.id,
        title: item.title,
        subtitle: item.subtitle,
        errorMessage: cached.message,
        blocks: [],
      };
    }

    const docView =
      cached.status === "scripture"
        ? mapScriptureToDocumentView(
            cached.response,
            availableTranslations,
            cached.translation,
          )
        : mapWorkUnitToDocumentView(cached.response);

    return {
      kind: "document",
      id: item.id,
      title: item.title,
      eyebrow: docView.eyebrow,
      subtitle: docView.subtitle ?? item.subtitle,
      blocks: docView.blocks,
      footnotes: docView.footnotes,
      crossReferences: docView.crossReferences,
      citingClassics: docView.citingClassics,
      translations: docView.translations,
      activeTranslation: docView.activeTranslation,
      prevLabel: docView.prevLabel,
      nextLabel: docView.nextLabel,
    };
  });
}
