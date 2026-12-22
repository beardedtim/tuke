import { formatDistanceStrict, isValid, parseISO } from "date-fns";

export function formatRelativeTime(
  isoString: string,
  nowMs: number = Date.now(),
): string {
  const parsed = parseISO(isoString);
  if (!isValid(parsed)) {
    return "";
  }
  return formatDistanceStrict(parsed, new Date(nowMs), { addSuffix: true });
}
