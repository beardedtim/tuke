# Ticket 01: Pin `aimock` Backing Container & Commit Offline Study-Note Fixture

- **Epic:** [Together.ai Digital Twin — Walking Skeleton (`PLAN.md`)](./PLAN.md)
- **Depends on:** None (run first)
- **Unlocks:** Provides the deterministic offline OpenAI SSE + tool-call fixture server on `:4010` used by `@tuke/service-together-twin` (Ticket `02`) and full-stack Playwright E2E (Ticket `03`) with zero real Together API key required.

## Goal

Run a pinned `@copilotkit/aimock` container (`ghcr.io/copilotkit/aimock:1.60.0`) inside `compose.services.yaml` (`task services:up`) serving a committed static JSON fixture (`infra/aimock/fixtures/session-chat.json`) that models `tuke`'s 2-turn study-note assistant conversation over `POST /v1/chat/completions` (`stream: true` and `stream: false`).

## Files in Scope

- `compose.services.yaml`
- `infra/aimock/fixtures/session-chat.json` (new)

## Implementation Steps

### 1. Add pinned `aimock` service to `compose.services.yaml`

- Use the exact pinned semver image `ghcr.io/copilotkit/aimock:1.60.0` (never `:latest`).
- Container internals to be aware of (from `CopilotKit/aimock`'s `Dockerfile`):
  - The production stage starts `FROM scratch` copying a stripped `node:22.24.0-alpine` rootfs (`npm`/`npx` removed, `node` at `/usr/local/bin/node`, `ENTRYPOINT ["node", "dist/cli.js"]`). Do **not** assume `curl` or `bash` exist inside the container — use `node -e` (or `wget` if verified inside the image) for the `healthcheck`.
  - `dist/cli.js` is the `llmock` server binary, listening on port `4010` by default and exposing `GET /health` and `GET /ready` publicly.
- Configure `aimock` in `compose.services.yaml`:
  - `image: ghcr.io/copilotkit/aimock:1.60.0`
  - `command: ["--fixtures", "/fixtures", "--host", "0.0.0.0", "--port", "4010", "--validate-on-load"]`
  - `ports: ["4010:4010"]`
  - `volumes: ["./infra/aimock/fixtures:/fixtures:ro"]`
  - `healthcheck`: probe `http://127.0.0.1:4010/ready` using `node -e`:

    ```yaml
    healthcheck:
      test:
        [
          "CMD",
          "node",
          "-e",
          "fetch('http://127.0.0.1:4010/ready').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))",
        ]
      interval: 5s
      timeout: 5s
      retries: 10
    ```

### 2. Author `infra/aimock/fixtures/session-chat.json`

Create `infra/aimock/fixtures/session-chat.json` with zero warnings or errors under `aimock`'s `--validate-on-load` validator.

Important `aimock` v1.60.0 fixture rules:

- Top-level JSON shape is `{ "fixtures": [ ... ] }`. Do **not** include an `mcpFakes` key.
- `match.hasToolResult` (`boolean`) is turn-scoped: `false` matches when no `role: "tool"` message appears after the latest `role: "user"` message (Turn 1); `true` matches after the caller appends the `role: "tool"` tool result (Turn 2).
- `response.blocks` streams text and tool calls in array order on `POST /v1/chat/completions`; `arguments` on a `toolCall` block can be a JSON string (or plain JSON object, which `aimock` stringifies on load).
- An empty catch-all `{ "match": {}, ... }` **must** be the very last entry in `fixtures` (otherwise `aimock`'s `catch-all-not-last` validation warning fires).
- Compatibility with `apps/web/e2e/full-stack.spec.ts` (which sends `Draft a study note on Psalm 23 (${testInfo.project.name})` and asserts a button matching `/Open note: Study Note:/u` and note body containing `"Practice & Prayer"`):
  1. **Fixture 1 — Psalm 23 Turn 1 (`match: { "userMessage": "Psalm 23", "toolName": "upsert_study_note", "hasToolResult": false }`):**
     - Uses `response.blocks` to stream a brief intro text block (`"Let's look closely at Psalm 23. I am opening an editable study note in the workspace on the right. "`) followed by a `toolCall` block calling `"upsert_study_note"` (`id: "call_psalm23_note"`) with JSON arguments:
       - `title`: `"Study Note: Psalm 23"`
       - `contentHtml`: `"<h2>Psalm 23</h2><p>The Lord shepherds his people with unhurried care and presence.</p><h3>Key Observations</h3><ul><li>Rest and guidance come from the Shepherd's nearness, not self-sufficiency.</li><li>Even dark valleys become places of accompanied faithfulness.</li></ul><h3>Practice &amp; Prayer</h3><blockquote><p>Lord, form in me an unhurried trust in your shepherding today.</p></blockquote><ol><li>Read Psalm 23 slowly twice aloud.</li><li>Write one honest sentence below about where hurriedness is crowding out trust today.</li></ol>"`
  2. **Fixture 2 — Psalm 23 Turn 2 (`match: { "userMessage": "Psalm 23", "hasToolResult": true }`):**
     - Returns `response.content`: `"I opened \"Study Note: Psalm 23\" with key observations and a short Practice & Prayer outline. Edit any section directly in the workspace pane, and your changes will stay saved with this session."`
  3. **Fixture 3 — Generic Study-Note Turn 1 for local `task dev` (`match: { "toolName": "upsert_study_note", "hasToolResult": false }`):**
     - Uses `response.blocks` to emit a brief opening text block + `"upsert_study_note"` `toolCall` (`id: "call_generic_note"`, `title`: `"Study Note: Reflection & Practice"`, `contentHtml` containing `<h2>Reflection &amp; Practice</h2>`, `<h3>Key Observations</h3>`, and `<h3>Practice &amp; Prayer</h3>`) so any prompt typed during manual `task dev` testing works offline without a real API key.
  4. **Fixture 4 — Generic Tool-Result Turn 2 (`match: { "hasToolResult": true }`):**
     - Returns `response.content`: `"I added the study note with a Practice & Prayer outline in your workspace. Feel free to edit the note directly or ask a follow-up question."`
  5. **Fixture 5 — Final Catch-All (`match: {}`, MUST be last):**
     - Returns `response.content`: `"Faithful growth comes from one repeatable step today. Ask me to draft a study note anytime you want structured observations in the workspace."`

## Verification & Acceptance Checks

1. Run `task services:up` and confirm `docker compose -f compose.services.yaml ps` shows `aimock` as `(healthy)` alongside `db`, `cache`, `lgtm`, and `alloy`.
2. Smoke-test `aimock` directly over HTTP while `services:up` is running:
   - `curl -fsS http://localhost:4010/ready` returns `200`.
   - `POST http://localhost:4010/v1/chat/completions` with `{"model":"zai-org/GLM-5.3-Flash","stream":true,"tools":[{"type":"function","function":{"name":"upsert_study_note","parameters":{"type":"object"}}}],"messages":[{"role":"user","content":"Draft a study note on Psalm 23"}]}` streams `text/event-stream` SSE chunks containing `"upsert_study_note"`, `"Study Note: Psalm 23"`, `"Practice &amp; Prayer"`, and `data: [DONE]`.
   - Check `docker compose -f compose.services.yaml logs aimock` to confirm zero fixture validation warnings on startup.
3. Follow the shared Definition of Done in [`PLAN.md`](./PLAN.md) (`tuke-verify` skill → `task verify` → `verifier` subagent).
