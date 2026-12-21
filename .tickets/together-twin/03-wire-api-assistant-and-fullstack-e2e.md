# Ticket 03: Wire `services/api` `AssistantEngine` Through `together-twin` & Prove End-to-End in Playwright + Tempo

- **Epic:** [Together.ai Digital Twin — Walking Skeleton (`PLAN.md`)](./PLAN.md)
- **Depends on:** [`02-scaffold-together-twin-effect-service.md`](./02-scaffold-together-twin-effect-service.md)
- **Unlocks:** Completes the full vertical slice (`tuke-web → tuke-api → tuke-together-twin → aimock`) on `tuke`'s active session study-note happy path with zero real Together API key required and full distributed trace verification in Tempo.

## Goal

Add `AssistantEngine.layerTogether` to `services/api` using Effect `4.2.1` `HttpClient` against OpenAI-compatible `POST /v1/chat/completions` (`stream: true` + `upsert_study_note` function tool), wire `services/api` to `services/together-twin` in dev, Docker Compose, and Playwright E2E, and verify distributed tracing across `["tuke-web", "tuke-api", "tuke-together-twin"]` during the study-note E2E flow.

## Files in Scope

- `services/api/src/sessions/together-assistant.ts` (new — keeps `assistant.ts` clean and focused)
- `services/api/src/sessions/assistant.ts`
- `services/api/src/routes.ts`
- `services/api/test/together-assistant.test.ts` (new)
- `Taskfile.yml`
- `compose.dev.yaml`
- `apps/web/playwright.config.ts`
- `apps/web/e2e/full-stack.spec.ts`

## Implementation Steps

### 1. Implement `AssistantEngine.layerTogether` (`services/api/src/sessions/together-assistant.ts`)

Keep `AssistantEngine.layerScripted()` in `services/api/src/sessions/assistant.ts` untouched so existing fast in-memory `sessions.test.ts` unit tests continue testing session/handler mechanics without network setup, and export `AssistantTurnInput` / `AssistantTurnStep` as needed so `together-assistant.ts` implements `AssistantEngine`.

- **Configuration (`TogetherAssistantConfig`):**
  - `baseUrl`: `string` (e.g. `http://localhost:3002/v1`, trailing `/` trimmed)
  - `apiKey`: `string` (defaults to `"tuke-local-twin"` when `TOGETHER_API_KEY` is unset)
  - `model`: `string` (defaults to `"zai-org/GLM-5.3-Flash"` when `TOGETHER_MODEL` is unset)
- **Conversation & Tool Schema sent to `POST ${baseUrl}/chat/completions`:**
  - Build OpenAI Chat messages from `input.session.messages` (mapping existing user/assistant turns; notice `input.session` in `handlers.ts` already includes the newly appended user prompt as the last message — verify in `repository.ts` whether `appendUserTurn`'s returned `detail.messages` already ends with `userMessage` so you don't duplicate the user message!) prepended by a concise `system` prompt instructing the assistant to help the user grow as a disciple of Jesus and call `upsert_study_note` whenever opening or updating a workspace study note.
  - Offer one OpenAI function tool:

    ```json
    {
      "type": "function",
      "function": {
        "name": "upsert_study_note",
        "description": "Open or update the editable HTML study note in the user's workspace pane.",
        "parameters": {
          "type": "object",
          "properties": {
            "title": { "type": "string" },
            "contentHtml": { "type": "string" }
          },
          "required": ["title", "contentHtml"]
        }
      }
    }
    ```
  - Always send `"stream": true`, `"model": config.model`, and header `Authorization: Bearer ${config.apiKey}`.
- **Streaming SSE Decoder (Effect `Stream` + `Schema`):**
  - Decode `response.stream` (`Stream<Uint8Array, HttpClientError>`) through UTF-8 text decoding and line splitting (`\r?\n`), parsing `data: <payload>` lines:
    - Ignore empty lines and `:` SSE comments; stop reading the current turn stream on `data: [DONE]`.
    - Decode each JSON chunk with `effect/Schema` matching OpenAI's `chat.completion.chunk`:
      `choices: Schema.Array(Schema.Struct({ delta: Schema.Struct({ content: Schema.optional(Schema.NullOr(Schema.String)), tool_calls: Schema.optional(Schema.Array(Schema.Struct({ index: Schema.optional(Schema.Int), id: Schema.optional(Schema.String), function: Schema.optional(Schema.Struct({ name: Schema.optional(Schema.String), arguments: Schema.optional(Schema.String) })) }))) }), finish_reason: Schema.optional(Schema.NullOr(Schema.String)) }))`.
    - As `delta.content` arrives (non-empty string), immediately emit `{ _tag: "Delta", delta: content }` downstream so chat tokens stream live to the browser!
    - Accumulate streamed `delta.tool_calls` fragments by `index` (`id`, `function.name`, concatenated `function.arguments`).
- **2-Turn Agentic Tool Loop:**
  1. Emit `{ _tag: "Status", label: "Thinking..." }` before Turn 1.
  2. Stream Turn 1 (`POST ${baseUrl}/chat/completions`):
     - Yield all `{ _tag: "Delta" }` chunks as they arrive.
     - If Turn 1 finishes with no `upsert_study_note` tool call, the turn is complete!
     - If Turn 1 emitted an `upsert_study_note` tool call:
       - Decode the accumulated `arguments` JSON string with `Schema.fromJsonString(Schema.Struct({ title: Schema.String, contentHtml: Schema.String }))`.
       - Determine target note: if `input.session.workspaceItems` already has an active/existing note (same `findTargetNote` selection rule as `assistant.ts`):
         - Choose `noteId = existingNote.id`, and emit `UpdateNote` when `input.session.activeWorkspaceItemId === existingNote.id`, or `OpenNote` otherwise.
         - If `input.session.workspaceItems` is empty, choose `noteId = input.nextNoteId` and emit `{ _tag: "Status", label: "Opening study note in workspace..." }` + `{ _tag: "OpenNote", noteId, title, contentHtml }`.
       - Append the assistant `tool_calls` message (`{ role: "assistant", content: turn1Text || null, tool_calls: [{ id: callId, type: "function", function: { name: "upsert_study_note", arguments: rawArgs } }] }`) and the tool result message (`{ role: "tool", tool_call_id: callId, content: JSON.stringify({ status: "saved", noteId, title }) }`), then execute **Turn 2** (`POST ${baseUrl}/chat/completions`, `stream: true`) and stream Turn 2's `{ _tag: "Delta" }` chunks to completion.
- **Typed Error Mapping:**
  - If `response.status < 200 || response.status >= 300`, read the error body (extracting `error.message` via `Schema` if JSON) and fail the `Stream` with `new AssistantStreamError({ message: ... })` from `@tuke/api-contract`.
  - Map any `HttpClientError` or `Schema.SchemaError` (malformed SSE JSON or invalid tool arguments) to `new AssistantStreamError({ message: ... })`. Never `throw`!

### 2. Wire `services/api/src/routes.ts` via Effect `Config`

- In `services/api/src/routes.ts`, construct the `AssistantEngine` layer using `Layer.unwrap`:
  - Read `Config.option(Config.string("TOGETHER_BASE_URL"))`:
    - When `Option.isSome(baseUrl)` (and trimmed non-empty): read `TOGETHER_API_KEY` (default `"tuke-local-twin"`) and `TOGETHER_MODEL` (default `"zai-org/GLM-5.3-Flash"`) and return `layerTogether({ baseUrl: baseUrl.value, apiKey, model }).pipe(Layer.provide(FetchHttpClient.layer))`.
    - When `Option.isNone(baseUrl)`: fall back to `AssistantEngine.layerScripted()`.
  - Because `Effect`'s `FetchHttpClient` automatically propagates W3C `traceparent` headers (`HttpClient.TracerPropagationEnabled` defaults to `true`), `tuke-api`'s outgoing call to `tuke-together-twin` automatically joins the active browser/API distributed trace!

### 3. Wire Dev, Compose & Playwright E2E

- **`Taskfile.yml` (`dev:api`):**
  - Add `TOGETHER_BASE_URL: http://localhost:3002/v1`, `TOGETHER_API_KEY: tuke-local-twin`, and `TOGETHER_MODEL: zai-org/GLM-5.3-Flash` to `dev:api.env`.
- **`compose.dev.yaml` (`api`):**
  - Add `TOGETHER_BASE_URL: http://together-twin:3002/v1`, `TOGETHER_API_KEY: tuke-local-twin`, and `TOGETHER_MODEL: zai-org/GLM-5.3-Flash` to `services.api.environment`, and add `together-twin: { condition: service_started }` under `services.api.depends_on`.
- **`apps/web/playwright.config.ts`:**
  - Define `const twinPort = Number(process.env.E2E_TWIN_PORT ?? "3102");`.
  - Prepend a `webServer` entry `"tuke-together-twin"` (before `"tuke-api"`):
    - `cwd: repoRoot`
    - `command: "pnpm --filter @tuke/service-together-twin start"`
    - `url: \`http://localhost:${twinPort}/.well-known/ready\``
    - `reuseExistingServer: false`, `timeout: 30_000`
    - `env`: `PORT: String(twinPort)`, `AIMOCK_BASE_URL: process.env.AIMOCK_BASE_URL ?? "http://localhost:4010"`, plus the same OTLP env vars (`OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_TRACES_EXPORTER`, `OTEL_METRICS_EXPORTER`, `OTEL_LOGS_EXPORTER`, `OTEL_BSP_SCHEDULE_DELAY: "200"`, `OTEL_BLRP_SCHEDULE_DELAY: "200"`, `OTEL_METRIC_EXPORT_INTERVAL: "1000"`).
  - Pass `TOGETHER_BASE_URL: \`http://localhost:${twinPort}/v1\``, `TOGETHER_API_KEY: "tuke-local-twin"`, and `TOGETHER_MODEL: "zai-org/GLM-5.3-Flash"`to`"tuke-api"`'s `webServer` `env`.
- **`apps/web/e2e/full-stack.spec.ts`:**
  - In the second test (_"orders session history most-recent-first, streams named SSE replies, opens & edits TipTap workspace notes..."_):
    - Capture the browser's outgoing W3C `traceparent` header on `POST /api/sessions/:sessionId/messages` (using `extractTraceIdFromTraceparent(req.headers().traceparent)`).
    - After the study note (`"Study Note: Psalm 23"`, `"Practice & Prayer"`) renders and edits persist, call `waitForDistributedTrace(messageTraceId, ["tuke-web", "tuke-api", "tuke-together-twin"], 20_000, { artifactRelPath: \`telemetry/tempo-twin-${projectName}-${messageTraceId}.json\` })`and assert`traceSummary.errorSpans`is`[]`!

### 4. Unit & Seam Tests (`services/api/test/together-assistant.test.ts`)

Write thorough `@effect/vitest` tests injecting a fake `HttpClient.HttpClient` (`HttpClient.make(...)` returning `HttpServerResponse.toClientResponse(...)`) — zero Docker needed:

1. **Happy-path 2-turn tool loop:** Verifies Turn 1 sends `Authorization: Bearer ...`, `model: "zai-org/GLM-5.3-Flash"`, `stream: true`, `tools: [upsert_study_note]`, and session history without duplicating the latest user prompt; parses fragmented `tool_calls` argument chunks across multiple SSE frames; emits `Status` → Turn 1 `Delta`s → `OpenNote` (for empty workspace) or `UpdateNote` (when updating active note); sends Turn 2 with `role: "tool"` and `tool_call_id`; and streams Turn 2 `Delta`s to `[DONE]`.
2. **1-turn plain-text reply (no tool call):** Streams `Delta` chunks cleanly without firing a second HTTP request.
3. **Failure paths (falsifiable `Effect.flip` assertions):**
   - Non-2xx Together error response (`404` `model_not_found` JSON envelope and plain-text `502`) fails the stream with `AssistantStreamError` carrying the upstream error message.
   - Malformed SSE JSON or invalid `upsert_study_note` tool arguments JSON fails cleanly with `AssistantStreamError`.

## Verification & Acceptance Checks

1. Run `task check:files -- services/api/src/sessions/together-assistant.ts services/api/src/routes.ts` and confirm all static checks, typechecks, `jscpd` (0% clones), and Vitest suites pass.
2. Run `task verify:e2e` and confirm:
   - `aimock` container is healthy, `tuke-together-twin` becomes ready against `aimock`, and `tuke-api` routes chat messages through `tuke-together-twin`.
   - Both `desktop-chromium` and `mobile-chromium` pass the Psalm 23 study-note flow and Tempo records distributed traces spanning `tuke-web → tuke-api → tuke-together-twin` with zero error spans.
3. Follow the shared Definition of Done in [`PLAN.md`](./PLAN.md) (`tuke-verify` skill → `task verify` → `verifier` subagent).
