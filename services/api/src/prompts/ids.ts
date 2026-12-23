export const PROMPT_IDS = [
  "identity",
  "workspace-notes",
  "corpus-research",
  "active-note",
  "active-corpus-item",
  "concise-followup",
] as const;

export type PromptId = (typeof PROMPT_IDS)[number];

export function promptIdToRelativePath(id: PromptId): string {
  return `${id}.yaml`;
}
