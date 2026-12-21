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

export function formatRelativeSessionTime(
  isoString: string,
  nowMs: number = Date.now(),
): string {
  const parsedMs = Date.parse(isoString);
  if (Number.isNaN(parsedMs)) {
    return "";
  }
  const diffMinutes = Math.max(0, Math.floor((nowMs - parsedMs) / 60_000));
  if (diffMinutes < 1) {
    return "Just now";
  }
  if (diffMinutes < 60) {
    return `${diffMinutes}m ago`;
  }
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) {
    return `${diffHours}h ago`;
  }
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) {
    return "Yesterday";
  }
  if (diffDays < 7) {
    return `${diffDays}d ago`;
  }
  return isoString.slice(0, 10);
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
