export function formatRelativeTime(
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
