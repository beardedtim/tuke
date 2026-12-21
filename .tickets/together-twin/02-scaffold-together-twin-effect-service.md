# Ticket 02: Build `@tuke/service-together-twin` Effect Gateway (`POST /v1/chat/completions`)

- **Epic:** [Together.ai Digital Twin — Walking Skeleton (`PLAN.md`)](./PLAN.md)
- **Depends on:** [`01-aimock-container-and-session-fixture.md`](./01-aimock-container-and-session-fixture.md)
- **Unlocks:** Exposes the Together.ai-compatible HTTP surface (`:3002` in dev, `:3102` in E2E) enforcing Together's auth + `<org>/<model>` contract in Effect v4 and streaming responses from `aimock`.

## Goal

Create a minimal, standalone Effect v4 service at `services/together-twin` (`@tuke/service-together-twin`) that wraps `aimock` (`AIMOCK_BASE_URL`, default `http://localhost:4010`), enforces Together.ai's `Authorization: Bearer` and `<org>/<model>` namespace rules on `POST /v1/chat/completions` with Together-shaped error envelopes, exports OTLP traces (`serviceName: "tuke-together-twin"`), and streams SSE responses straight through without buffering.

## Files in Scope

- `services/together-twin/package.json` (new)
- `services/together-twin/tsconfig.json` (new)
- `services/together-twin/vitest.config.ts` (new)
- `services/together-twin/stryker.config.json` (new)
- `services/together-twin/src/errors.ts` (new)
- `services/together-twin/src/policy.ts` (new)
- `services/together-twin/src/upstream.ts` (new)
- `services/together-twin/src/routes.ts` (new)
- `services/together-twin/src/main.ts` (new)
- `services/together-twin/test/routes.test.ts` (new)
- `knip.json`
- `package.json`
- `Taskfile.yml`
- `compose.dev.yaml`

## Implementation Steps

### 1. Scaffold workspace package `services/together-twin`

- **`services/together-twin/package.json`:**
  - `"name": "@tuke/service-together-twin"`, `"version": "0.0.0"`, `"private": true`, `"type": "module"`.
  - `"scripts"`: match `services/api/package.json` (`dev`, `start`, `check:types`, `test`, `test:coverage`, `test:mutate`, `test:related`).
  - `"dependencies"`: **only** `"@effect/platform-node": "catalog:"` and `"effect": "catalog:"` (do not list unused dependencies like `@effect/sql-pg` or `@tuke/api-contract` — `knip` will flag unused deps!).
  - `"devDependencies"`: `"@effect/vitest": "catalog:"`, `"@stryker-mutator/core": "catalog:"`, `"@stryker-mutator/vitest-runner": "catalog:"`, `"@types/node": "catalog:"`, `"@vitest/coverage-v8": "catalog:"`, `"typescript": "catalog:"`, `"vitest": "catalog:"`.
- **`services/together-twin/tsconfig.json`, `vitest.config.ts`, `stryker.config.json`:**
  - Mirror the exclusions in `services/api/` (`"exclude": ["node_modules", "dist", ".stryker-tmp", "coverage"]` in `tsconfig.json`; `test.exclude` and `test.coverage.exclude` in `vitest.config.ts`). Note that `**/package.json` and `**/vitest.config.ts` are ignored in `.jscpd.json`.
- **`knip.json`:**
  - Register `"services/together-twin": { "project": ["src/**/*.ts", "test/**/*.ts", "*.config.ts"] }` under `"workspaces"`.
- Run `pnpm install` so workspace symlinks for `@tuke/service-together-twin` are linked (lockfile catalog entries are unchanged).

### 2. Model Together errors & validation (`src/errors.ts` and `src/policy.ts`)

Remember `scripts/check-architecture.mjs` rule 9: **never use `throw` in `services/*/src/**`**. Use `Schema.TaggedError` from `"effect"`:

- **Together error wire format (`TogetherErrorResponse`):**
  Together returns OpenAI-shaped error envelopes:

  ```json
  {
    "error": {
      "message": "...",
      "type": "invalid_request_error",
      "param": "model",
      "code": "model_not_found"
    }
  }
  ```
- Define tagged errors in `src/errors.ts` (e.g. `TogetherTwinHttpError extends Schema.TaggedError<TogetherTwinHttpError>()("TogetherTwinHttpError", { status: Schema.Int, message: Schema.String, errorType: Schema.String, param: Schema.NullOr(Schema.String), code: Schema.String }) {}`) plus a helper `toErrorResponse(err: TogetherTwinHttpError): HttpServerResponse.HttpServerResponse` using `HttpServerResponse.jsonUnsafe({ error: { message: err.message, type: err.errorType, param: err.param, code: err.code } }, { status: err.status })`.
- Define Together request validation in `src/policy.ts`:
  1. **`validateBearerAuth(authorizationHeader: string | undefined)`:**
     - Requires header matching `/^Bearer\s+\S+$/u`.
     - Otherwise fails with `TogetherTwinHttpError` (`status: 401`, `errorType: "authentication_error"`, `param: null`, `code: "invalid_api_key"`, `message: "Missing or invalid Authorization Bearer token."`).
  2. **`validateChatCompletionPayload(rawBodyText: string)`:**
     - Parse JSON safely via `Schema.decodeUnknownEffect(Schema.fromJsonString(ChatCompletionEnvelopeSchema))` (or `Effect.try` + `Schema.decodeUnknownEffect`), where the envelope requires `model: Schema.String` and `messages: Schema.NonEmptyArray(Schema.Record(Schema.String, Schema.Unknown))` while preserving all extra top-level fields (`tools`, `tool_choice`, `stream`, `temperature`, etc.) in the forwarded JSON string!
       - _Tip:_ Parse raw JSON once via `Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))`, then decode `{ model, messages }` from that object with `Schema.Struct({ model: Schema.String, messages: Schema.Array(Schema.Unknown) })` (`messages.length > 0`). If JSON syntax or required fields fail, fail with `status: 400`, `errorType: "invalid_request_error"`, `param: null`, `code: "invalid_request"`.
     - Validate **Together model ID namespace**: `model` must match `/^[^/\s]+\/[^/\s]+$/u` (e.g. `zai-org/GLM-5.3-Flash`). Bare OpenAI model names like `gpt-4o` must fail with `status: 404`, `errorType: "invalid_request_error"`, `param: "model"`, `code: "model_not_found"`, `message: \`Unable to access non-namespaced model "${model}". Together AI requires "<org>/<model>" identifiers.\``.
     - If `store` is present on the object, strip `store` before re-serializing (Together ignores `store` and never persists completions), keeping all other keys intact.

### 3. Upstream `aimock` service (`src/upstream.ts`)

Use Effect `4.2.1` `Context.Service` + `HttpClient` from `"effect/http"`:

- Define `AimockUpstream extends Context.Service<AimockUpstream, { readonly checkReady: Effect.Effect<void, TogetherTwinHttpError>; readonly forwardChatCompletions: (options: { readonly bodyJson: string; readonly authorization: string }) => Effect.Effect<HttpServerResponse.HttpServerResponse, TogetherTwinHttpError> }>()`(`"tuke/together-twin/AimockUpstream"`):
  - Read `AIMOCK_BASE_URL` via `Config.string("AIMOCK_BASE_URL").pipe(Config.withDefault("http://localhost:4010"))` inside `AimockUpstream.layer` (strip any trailing `/`).
  - `checkReady`: executes `client.get(`${baseUrl}/ready`)` and succeeds when `res.status >= 200 && res.status < 300`, otherwise fails with `TogetherTwinHttpError` (`status: 503`, `errorType: "server_error"`, `param: null`, `code: "upstream_unavailable"`).
  - `forwardChatCompletions`: executes `HttpClientRequest.post(`${baseUrl}/v1/chat/completions`)` with `content-type: application/json`, `authorization`, and `HttpClientRequest.bodyText(bodyJson, "application/json")`, then converts the `HttpClientResponse` directly to an `HttpServerResponse` via **`HttpServerResponse.fromClientResponse(response)`**!
    - Why `HttpServerResponse.fromClientResponse`: built into Effect `4.2.1` (`effect/http`), it streams the upstream SSE response body directly without buffering and forwards upstream status + headers (`text/event-stream`, `x-request-id`, `429` `retry-after`, etc.).
    - Map transport/network errors from `client.execute` to `TogetherTwinHttpError` (`status: 502`, `errorType: "server_error"`, `param: null`, `code: "upstream_error"`).
  - Provide `FetchHttpClient.layer` in `AimockUpstream.layerLive` (also expose a `AimockUpstream.layerFromClient` depending on `HttpClient.HttpClient` so unit tests can inject a stub `HttpClient` or stub `AimockUpstream` layer cleanly!).

### 4. HTTP Router & Entrypoint (`src/routes.ts` and `src/main.ts`)

- **`src/routes.ts`:**
  Build `TwinRoutes` using `HttpRouter.add` / `HttpRouter.use` from `"effect/http"`:
  - `GET /.well-known/healthy` → `HttpServerResponse.jsonUnsafe({ status: "ok" })`
  - `GET /.well-known/ready` → calls `upstream.checkReady`, returning `200 { status: "ok" }` on success or `toErrorResponse(err)` (`503`) on failure.
  - `POST /v1/chat/completions` → reads `request.headers.authorization` and `yield* request.text`, runs `validateBearerAuth` + `validateChatCompletionPayload`, delegates to `upstream.forwardChatCompletions`, and catches `TogetherTwinHttpError` into `toErrorResponse(err)`. Wrap the handler with `Effect.fn("TogetherTwin.chatCompletions")` so OTLP traces record a named span annotated with `{ "llm.provider": "together-twin", "gen_ai.request.model": validated.model }`.
- **`src/main.ts` (avoid `jscpd` duplication with `services/api`!):**
  - Remember `.jscpd.json` checks `minLines: 5, minTokens: 50` at `threshold: 0`. Do **not** copy `services/api/src/observability.ts` + `services/api/src/main.ts`.
  - Keep `src/main.ts` compact (inline `Otlp.layerFromConfig({ resource: { serviceName: "tuke-together-twin", serviceVersion: "0.0.0" }, loggerMergeWithExisting: true })` with `PORT` default `3002` via `Config.Port("PORT").pipe(Config.withDefault(3002))` and `NodeHttpServer.layer(createServer, { port })`), and run `pnpm check:dupes` early to confirm 0 clones.

### 5. Dev & Docker Compose Wiring

- **`package.json` (root):** Add `"dev:twin": "pnpm --filter @tuke/service-together-twin dev"`.
- **`Taskfile.yml`:**
  - Add `dev:twin` task (`PORT: "3002"`, `AIMOCK_BASE_URL: http://localhost:4010`, `OTEL_EXPORTER_OTLP_ENDPOINT: http://localhost:4318`, `OTEL_TRACES_EXPORTER: otlp`, `OTEL_METRICS_EXPORTER: otlp`, `OTEL_LOGS_EXPORTER: otlp`, command `pnpm dev:twin`).
  - Add `dev:twin` to `dev:local.deps` alongside `dev:api` and `dev:web`.
- **`compose.dev.yaml`:**
  - Add `together-twin` service (`image: node:24-slim`, `PORT: "3002"`, `AIMOCK_BASE_URL: http://aimock:4010`, OTLP env pointing to `http://alloy:4318`, `depends_on` `aimock` healthy + `alloy` started, isolated `twin_node_modules` and `twin_svc_node_modules` volumes declared under top-level `volumes:`, command installing `@tuke/service-together-twin...` and running `pnpm dev:twin`, exposing `"3002"`).

### 6. Unit & Seam Tests (`services/together-twin/test/routes.test.ts`)

Write falsifiable `@effect/vitest` tests using `HttpRouter.toWebHandler` and `HttpClient.make` (so both `TwinRoutes` and `AimockUpstream.layerFromClient` are exercised end-to-end in memory without Docker, achieving ≥ 90% statement / ≥ 80% branch diff coverage and ≥ 80% Stryker mutation kill score):

1. `GET /.well-known/healthy` returns `200 { status: "ok" }` even when upstream fails.
2. `GET /.well-known/ready` hits `${baseUrl}/ready` and returns `200 { status: "ok" }` on upstream `200`, and `503` Together error JSON when upstream returns `503` or rejects with a transport error.
3. `POST /v1/chat/completions` rejects missing, empty, or non-`Bearer` `Authorization` headers with `401` (`type: "authentication_error"`, `code: "invalid_api_key"`).
4. `POST /v1/chat/completions` rejects malformed JSON, missing `model`, or empty `messages` with `400` (`type: "invalid_request_error"`, `code: "invalid_request"`).
5. `POST /v1/chat/completions` rejects bare OpenAI model names (`"gpt-4o"`, `"zai-org/"`, `"/GLM-5.3"`) with `404` (`param: "model"`, `code: "model_not_found"`).
6. `POST /v1/chat/completions` with valid `Authorization: Bearer tuke-local-twin` and `"model": "zai-org/GLM-5.3-Flash"` strips `store: true`, preserves `tools` + `stream: true`, forwards to `/v1/chat/completions`, and streams multi-chunk `text/event-stream` SSE bytes back intact.
7. Upstream transport failure on `POST /v1/chat/completions` returns `502` (`code: "upstream_error"`), and upstream `429` status/headers pass through intact.

## Verification & Acceptance Checks

1. Run `task check:files -- services/together-twin/src/errors.ts services/together-twin/src/policy.ts services/together-twin/src/upstream.ts services/together-twin/src/routes.ts` to confirm Biome, `check:arch`, TypeScript, Knip, `jscpd` (0% clones), and Vitest all pass.
2. With `task services:up` running, start `@tuke/service-together-twin` locally and verify:
   - `POST http://localhost:3002/v1/chat/completions` with `"model": "gpt-4o"` returns `404` (`model_not_found`).
   - `POST http://localhost:3002/v1/chat/completions` with `Authorization: Bearer tuke-local-twin`, `"model": "zai-org/GLM-5.3-Flash"`, `"stream": true`, and `"Draft a study note on Psalm 23"` streams SSE chunks from `aimock`!
3. Follow the shared Definition of Done in [`PLAN.md`](./PLAN.md) (`tuke-verify` skill → `task verify` → `verifier` subagent).
