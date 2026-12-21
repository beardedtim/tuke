# Epic: Together.ai Digital Twin — Walking Skeleton (`aimock` + Effect Gateway)

> **Status: Completed.** All tickets (`01`–`03`) are implemented and verified against live Together.ai (`zai-org/GLM-5.3-Flash`). Human local dev (`task dev`) defaults to live Together.ai via `services/api/.env.dev`; offline/agent tight-loop dev (`task dev:mock`) and Playwright E2E use `@tuke/service-together-twin` + `aimock`. Validate fixtures with `task aimock:validate` (see `infra/aimock/README.md`).

## Context & Goal

`tuke` currently drives its session assistant (`POST /api/sessions/:sessionId/messages`) through an in-process scripted stub (`AssistantEngine.layerScripted()` in `services/api/src/sessions/assistant.ts`). To build against Together.ai's OpenAI-compatible API offline — with zero real Together account or API key required — we want a **digital twin** that combines:

1. **`aimock` in Docker (`compose.services.yaml` on `:4010`):** Handles OpenAI fixture matching, multi-turn tool-call loops (`hasToolResult`), chunked SSE streaming, and request journaling (`/ready`, `/__aimock/journal`) from a committed static JSON fixture (`infra/aimock/fixtures/session-chat.json`).
2. **`@tuke/service-together-twin` (`services/together-twin` on `:3002` / `:3102`):** A thin standalone **Effect v4** HTTP service that sits in front of `aimock`, enforces Together.ai's key wire quirks (`Authorization: Bearer <token>` and Together's namespaced `<org>/<model>` IDs, returning Together's OpenAI-shaped error JSON otherwise), emits OTLP traces (`serviceName: "tuke-together-twin"`) to Alloy/LGTM, and pipes `aimock`'s SSE byte stream straight through without full-body buffering.
3. **`AssistantEngine.layerTogether` in `services/api`:** Proves the entire vertical slice end-to-end on the single happy path `tuke` already uses in local dev and Playwright E2E (_"Draft a study note on Psalm 23"_ → streamed assistant deltas + `upsert_study_note` tool call opening/updating the TipTap workspace note).

```text
tuke-web ──POST /api/sessions/:id/messages──▶ tuke-api (:3001 / :3101)
                                                 │
                                                 │ POST /v1/chat/completions (stream: true)
                                                 │ Authorization: Bearer tuke-local-twin
                                                 │ model: "zai-org/GLM-5.3-Flash"
                                                 ▼
                                              tuke-together-twin (:3002 / :3102)
                                                 │ • Schema-validates Bearer + <org>/<model>
                                                 │ • Emits OTel spans (W3C traceparent)
                                                 │ • Streams response via HttpServerResponse.fromClientResponse
                                                 ▼
                                              aimock (:4010, ghcr.io/copilotkit/aimock:1.60.0)
                                                 └─ infra/aimock/fixtures/session-chat.json
```

In local dev, `task dev` defaults to live Together.ai (`DEFAULT_ASSISTANT_PROVIDER=together`, loading `services/api/.env.dev`), while `task dev:mock` and Playwright E2E route through `together-twin` + `aimock` (`ASSISTANT_PROVIDER=twin`).

---

## Ticket Index & Execution Order

Execute and verify these tickets sequentially (`01 → 02 → 03`) so `task verify` passes cleanly after every step:

| Order | Ticket                                                                                         | Summary                                                                                                                                                                                                                                                                                     | Primary Surface                                                                                                           |
| :---: | :--------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------ |
| **1** | [`01-aimock-container-and-session-fixture.md`](./01-aimock-container-and-session-fixture.md)   | Add pinned `ghcr.io/copilotkit/aimock:1.60.0` container + healthcheck to `compose.services.yaml` and commit the offline 2-turn study-note fixture (`infra/aimock/fixtures/session-chat.json`).                                                                                              | `compose.services.yaml`, `infra/aimock/fixtures/session-chat.json`                                                        |
| **2** | [`02-scaffold-together-twin-effect-service.md`](./02-scaffold-together-twin-effect-service.md) | Scaffold `@tuke/service-together-twin` (`services/together-twin`) implementing `/.well-known/{healthy,ready}` and `POST /v1/chat/completions` with Together auth + `<org>/<model>` enforcement, OTLP tracing, streaming passthrough, and Docker-free `@effect/vitest` seam tests.           | `services/together-twin/**`, `knip.json`, `package.json`, `Taskfile.yml`, `compose.dev.yaml`                              |
| **3** | [`03-wire-api-assistant-and-fullstack-e2e.md`](./03-wire-api-assistant-and-fullstack-e2e.md)   | Add `AssistantEngine.layerTogether` (2-turn OpenAI SSE + `upsert_study_note` tool loop) in `services/api`, wire `together-twin` into `dev:api`, `compose.dev.yaml`, and `playwright.config.ts`, and assert `tuke-web → tuke-api → tuke-together-twin` distributed traces in Playwright E2E. | `services/api/**`, `Taskfile.yml`, `compose.dev.yaml`, `apps/web/playwright.config.ts`, `apps/web/e2e/full-stack.spec.ts` |

---

## Shared Guardrails for Every Agent Implementing a Ticket

Before starting any ticket in this folder, read `AGENTS.md`, `.docs/ARCHITECTURE.md`, `.docs/VERIFICATION.md`, and `node_modules/.pnpm/effect@4.2.1/node_modules/effect/AGENTS.md`:

1. **Zero new npm dependencies:** Do **not** add packages to `pnpm-workspace.yaml`. Both `services/together-twin` and `services/api` must use only existing `catalog:` entries (`effect`, `@effect/platform-node`, and existing Vitest/Stryker devDependencies).
2. **Check Effect `4.2.1` types in `node_modules`:** This repo runs **Effect v4 (`4.2.1`)**, not Effect v3. HTTP modules live under `"effect/http"` (`HttpRouter`, `HttpServer`, `HttpServerRequest`, `HttpServerResponse`, `HttpClient`, `HttpClientRequest`, `HttpClientResponse`, `FetchHttpClient`) and observability under `"effect/observability"` (`Otlp`, `OtlpSerialization`). Inspect `.d.ts` files in `node_modules/.pnpm/effect@4.2.1/node_modules/effect/dist/` before writing imports.
3. **Architecture & Effect error-channel rules (`pnpm check:arch`):**
   - `scripts/check-architecture.mjs` bans `throw` statements inside `services/*/src/**`. Model all expected failures (`400`, `401`, `404`, `502`, `503`) with `Schema.TaggedError` in the Effect error channel (`E`) and convert them into `HttpServerResponse` values at the HTTP boundary.
   - Services must never import other services (`@tuke/service-*`) or UI packages. `@tuke/service-together-twin` does not even need `@tuke/api-contract`.
4. **Zero-threshold `jscpd` (`pnpm check:dupes`):**
   - `.jscpd.json` enforces `threshold: 0` with `minLines: 5` and `minTokens: 50` across all TypeScript files. Do **not** copy-paste `services/api/src/observability.ts` or `services/api/src/main.ts` verbatim into `services/together-twin/src/`. Keep `services/together-twin`'s bootstrap concise and structurally distinct.
5. **Docker-free unit/coverage/mutation gates:**
   - `pnpm test`, `pnpm check:coverage` (≥ 90% statements, ≥ 80% branches on diff), and `pnpm check:mutations` (Stryker ≥ 80% killed on diff) run **without** Docker containers. Inject upstream HTTP dependencies via Effect `Layer` (`Context.Service` / `HttpClient.HttpClient`) so unit and seam tests run fast in-memory. Only `services/*/src/main.ts` is exempt as a bootstrap entry in `scripts/git-diff-lines.mjs` — keep `src/main.ts` strictly to layer wiring and `Layer.launch(...).pipe(NodeRuntime.runMain)`.
6. **No new suppressions:** Fix underlying lint/type/architecture issues rather than adding entries to `.suppressions.txt`.
7. **Definition of Done:** Load the `tuke-verify` skill and complete the full workflow in [`.docs/VERIFICATION.md`](../../.docs/VERIFICATION.md) (`task verify` + separate-session `verifier` subagent `PASS` attestation) before declaring any ticket complete or committing code.
