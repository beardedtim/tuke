import type {
  SessionMessage,
  SessionSummary,
  WorkspaceItem,
} from "@tuke/api-contract";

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
