# Ticket 02: Bounded Multi-Step Assistant Corpus Research Loop, Declarative Prompts & `aimock` Fixtures

- **Epic:** [Corpus HTTP API Contract & Multi-Step Assistant (`PLAN.md`)](./PLAN.md)
- **Depends on:** [`01-corpus-http-api-contract-and-handlers.md`](./01-corpus-http-api-contract-and-handlers.md)
- **Unlocks:** [`../corpus-ui/PLAN.md`](../corpus-ui/PLAN.md)

## Goal

Upgrade `services/api/src/sessions/together-assistant.ts` from a 2-turn `upsert_study_note` handler into a bounded multi-step research loop (`MAX_TOOL_ROUNDS = 5`) capable of searching passages, reading exact Scripture ranges, reading classic work sections, looking up author keys, opening primary texts in the user's Workspace Pane, and drafting grounded study notes—driven by declarative YAML prompt modules in `services/api/prompts/` and offline `aimock` fixtures.

## Files in Scope

- `services/api/src/prompts/ids.ts`
- `services/api/src/prompts/schema.ts`
- `services/api/prompts/prompt.schema.json` (regenerated via `generatePromptJsonSchema()`)
- `services/api/prompts/corpus-research.yaml` (new)
- `services/api/prompts/active-corpus-item.yaml` (new)
- `services/api/src/sessions/assistant.ts` (extend `AssistantTurnStep` with `OpenCorpusItem` / `UpdateCorpusItem` and `nextCorpusItemId`)
- `services/api/src/sessions/assistant-prompt.ts` (compose `corpus-research` and conditional `active-corpus-item`)
- `services/api/src/sessions/together-assistant.ts` (multi-round tool executor + 6 OpenAI function tools)
- `services/api/src/routes.ts` (provide `CorpusService` to `AssistantEngineLive`)
- `infra/aimock/fixtures/session-chat.json` (add multi-step theological research fixture and validate via `task aimock:validate`)
- `services/api/test/prompt-registry.test.ts`
- `services/api/test/together-assistant.test.ts`

## Implementation Steps

### 1. Extend `ToolNameSchema`, `PROMPT_IDS` & YAML prompt assets

1. In `services/api/src/prompts/schema.ts`, widen `ToolNameSchema` to:
   - `"upsert_study_note"`
   - `"search_passages"`
   - `"read_scripture"`
   - `"read_work_section"`
   - `"find_authors"`
   - `"open_corpus_item"`
2. In `services/api/src/prompts/ids.ts`, add `"corpus-research"` and `"active-corpus-item"` to `PROMPT_IDS`.
3. Create `services/api/prompts/corpus-research.yaml`:
   - Declares `tools: [search_passages, read_scripture, read_work_section, find_authors, open_corpus_item]`.
   - Instructs `tuke` to look up exact Scripture references with `read_scripture` (never guessing verse wording or cross-references), resolve author keys with `find_authors` before filtering `ccel` by `author`, search primary texts with `search_passages`, read full context with `read_work_section`, cite exact works/sections (`Augustine, Confessions I.1`, `John 3:16 (NRSVUE)`), and call `open_corpus_item` when a primary passage or chapter helps the user read along in their workspace.
   - Zero conditional logic in YAML (strictly declarative `body`, `rules`, `constraints`).
4. Create `services/api/prompts/active-corpus-item.yaml` with `vars: { itemTitle: { required: true }, itemSubtitle: { required: true } }` so when the user already has a Bible chapter or treatise open in the workspace, `buildAssistantPrompt` injects that context cleanly.
5. Regenerate `services/api/prompts/prompt.schema.json` using `generatePromptJsonSchema()`.

### 2. Generalize `together-assistant.ts` into a bounded multi-turn tool loop

- Replace the hardcoded `turn1Stream → followUpStream` with a recursive/looping `Stream` runner capped at `MAX_TOOL_ROUNDS = 5`:
  1. Stream the completion turn (`streamCompletionTurn`), emitting `Delta` steps as text arrives and accumulating `reasoningContent` plus all `toolCalls` by index.
  2. If `toolCalls.size === 0`, finish the turn.
  3. Otherwise, execute each requested tool in index order via `CorpusService` / workspace step builders:
     - Emit a concise `Status` step per tool (`"Looking up Psalm 23..."`, `"Searching theological corpus for 'restless heart'..."`, `"Reading Confessions › Book I..."`, `"Opening passage in workspace..."`).
     - Decode tool arguments with Effect `Schema`. **Important:** If the model passes invalid filter arguments (e.g., an invalid `era` key or malformed Scripture ref), return a structured JSON tool result `{ "error": { "code": "invalid_value", "message": "..." } }` back to the model (matching `soren`'s MCP self-correction pattern!) rather than crashing the entire user SSE stream!
     - For `open_corpus_item` and `upsert_study_note`, emit the corresponding `OpenCorpusItem` / `UpdateCorpusItem` / `OpenNote` / `UpdateNote` `AssistantTurnStep` so the client Workspace Pane updates live mid-turn.
  4. Append the assistant `tool_calls` message and all `role: "tool"` result messages to `messages`, annotate the OTel span (`tuke.assistant.tool_rounds`, `tuke.assistant.tools_called`), and run the next round. If `round === MAX_TOOL_ROUNDS`, pass `tools: []` on the final synthesis turn so the model always produces a concluding answer.

### 3. Add `aimock` multi-turn research fixture (`infra/aimock/fixtures/session-chat.json`)

- Keep existing `"Psalm 23"` and fallback fixtures intact so current E2E assertions continue passing.
- Add a deterministic multi-step research fixture (e.g., matching `userMessage: "Augustine restless heart"`) that calls `search_passages` + `open_corpus_item`, receives tool results, and synthesizes a cited discipleship response.
- Run `task aimock:validate` to confirm schema compliance and zero `jscpd` duplication.

### 4. Comprehensive Docker-free tests (`together-assistant.test.ts`)

- Test: 1-round no-tool chat; 3-round research chain (`find_authors` → `search_passages` → `open_corpus_item` → final answer); parallel tool calls in a single round (`read_scripture` + `upsert_study_note`); recoverable tool validation error returned as JSON tool output so the model self-corrects on round 2; `MAX_TOOL_ROUNDS` cap forcing final synthesis with `tools: []`; and `CorpusNotIndexedError` graceful tool response when the corpus is empty.

## Verification & Acceptance Criteria

- `task aimock:validate` and `prompt-registry.test.ts` (1:1 bijection + JSON Schema drift check) pass.
- `task verify` passes all static checks, diff coverage (>= 90% / >= 80%), Stryker diff mutations (>= 80%), and Playwright E2E, followed by `walkthrough.json` and independent `verifier` `PASS` attestation.
