# Ticket 01: `POST /v1/embeddings` in `@tuke/service-together-twin` (`aimock` & `ollama` Backends)

- **Epic:** [Together Embeddings Digital Twin (`PLAN.md`)](./PLAN.md)
- **Depends on:** [`../corpus-foundation/PLAN.md`](../corpus-foundation/PLAN.md)
- **Unlocks:** [`02-api-embeddings-cli-and-hybrid-rrf-search.md`](./02-api-embeddings-cli-and-hybrid-rrf-search.md)

## Goal

Extend `@tuke/service-together-twin` (`services/together-twin`) with Together's OpenAI-compatible `POST /v1/embeddings` endpoint, enforcing `Authorization: Bearer <token>` and `<org>/<model>` IDs, emitting `tuke-together-twin` OTel span attributes, and backing requests via `TWIN_EMBEDDINGS_BACKEND=aimock` (default for offline CI / `task dev:mock`) or `TWIN_EMBEDDINGS_BACKEND=ollama` (translating to local Ollama `/api/embed` under the hood).

## Files in Scope

- `services/together-twin/src/policy.ts`
- `services/together-twin/src/upstream.ts`
- `services/together-twin/src/routes.ts`
- `services/together-twin/test/routes.test.ts`
- `Taskfile.yml` & `compose.dev.yaml` (pass optional `TWIN_EMBEDDINGS_BACKEND`, `TWIN_AIMOCK_EMBED_DIMS`, `OLLAMA_BASE_URL`, and `TWIN_OLLAMA_EMBED_MODEL` env vars)

> **Verified `aimock:1.60.0` capability:** `ghcr.io/copilotkit/aimock:1.60.0` natively implements `POST /v1/embeddings` (`/app/dist/embeddings.js`) and generates deterministic SHA-256 vectors when no fixture matches (defaulting to `1536` dims unless `dimensions` is supplied). No new fixture file under `infra/aimock/fixtures/` is required for happy-path deterministic embeddings.

## Implementation Steps

### 1. Validate Together `/v1/embeddings` payloads (`services/together-twin/src/policy.ts`)

Add `ValidatedEmbeddingsRequest` and `validateEmbeddingsPayload(rawBodyText: string)` using Effect `Schema` + `Predicate`, matching the `TogetherTwinHttpError` conventions already in `policy.ts`:

- Parse JSON object; reject malformed JSON with `400` (`errorType: "invalid_request_error"`, `code: "json_syntax_error"`, `param: null`).
- Require non-empty string `model` (`400`, `param: "model"`, `code: "invalid_request"` otherwise) matching `TOGETHER_MODEL_RE` (`^[^/\s]+\/[^/\s]+$`, e.g., `"Qwen/Qwen3-Embedding-4B"` or `"BAAI/bge-large-en-v1.5"`; return `404`, `errorType: "not_found"`, `param: null`, `code: null`, `message: "Model not found"` otherwise, matching `validateChatCompletionPayload`).
- Require `input` to be either:
  - a non-empty string (`input.trim().length > 0`; reject empty/whitespace-only string with `400`, `param: "input"`, `code: "invalid_request"`), OR
  - a non-empty `string[]` (reject empty array `[]` with `400`, `param: "input"`, `code: "empty_array"`; reject non-string elements or empty/whitespace-only elements with `400`, `param: "input"`, `code: "invalid_request"`).
- Optional `dimensions`: if present, must be a positive integer (`Number.isInteger(d) && d >= 1 && d <= 16384`; reject otherwise with `400`, `param: "dimensions"`, `code: "invalid_value"`).
- Optional `encoding_format`: if present, must be `"float"` or `"base64"` (reject otherwise with `400`, `param: "encoding_format"`, `code: "invalid_value"`). In `ollama` mode, reject `"base64"` with `400` (`code: "invalid_value"`).
- Return `{ model: string, inputs: ReadonlyArray<string>, dimensions?: number, encodingFormat?: "float" | "base64", forwardableRecord: Record<string, unknown> }`.

### 2. Support `aimock` and `ollama` embedding backends (`services/together-twin/src/upstream.ts`)

Extend `AimockUpstreamService` with:

- `readonly embeddingsBackend: "aimock" | "ollama"` (so `routes.ts` can annotate `tuke.embeddings.backend` on spans)
- `readonly forwardEmbeddings: (options: ForwardEmbeddingsOptions) => Effect.Effect<HttpServerResponse.HttpServerResponse, TogetherTwinHttpError>`

Configure via Effect `Config`:

- `TWIN_EMBEDDINGS_BACKEND`: `"aimock"` (default) or `"ollama"` (reject other values via `Config.literal` or map to a clear startup/config failure).
- `TWIN_AIMOCK_EMBED_DIMS`: integer, default `2560` (matches `qwen3-4b` `EmbeddingProfile.dims` so `CorpusEmbedder` dimension validation and `subvector(..., 2048)` succeed against `aimock`).
- `OLLAMA_BASE_URL`: default `"http://localhost:11434"`.
- `TWIN_OLLAMA_EMBED_MODEL`: default `"qwen3-embedding:4b-q8_0"`. Accepts either a plain Ollama tag string (used as the fallback for any validated `<org>/<model>`) or a JSON object mapping Together model IDs to Ollama tags (e.g. `{"Qwen/Qwen3-Embedding-4B":"qwen3-embedding:4b-q8_0"}`; if a JSON map is provided and the requested model is absent, return `404 Model not found`).

Behavior per backend:

1. **`aimock` mode:**
   - Build the forwarded JSON body from `validated.forwardableRecord`, injecting `dimensions: validated.dimensions ?? aimockEmbedDims` (default `2560`) so `aimock:1.60.0` does not fall back to its built-in `1536`-dim default.
   - Forward `POST ${aimockBaseUrl}/v1/embeddings` with `authorization` header and `application/json` body; map network/client failures to `502` (`code: "upstream_error"`), and return `HttpServerResponse.fromClientResponse(response)`.
2. **`ollama` mode:**
   - Send `POST ${ollamaBaseUrl}/api/embed` with `{ model: resolvedOllamaModel, input: validated.inputs, truncate: true, options: { num_ctx: 1024 }, keep_alive: "30m" }`.
   - Map network failures to `503` (`code: "upstream_unavailable"`) and non-2xx or malformed JSON/schema responses to `502` (`code: "upstream_error"`).
   - Decode Ollama's `{ embeddings: number[][], prompt_eval_count?: number }` response with Effect `Schema`, verifying `embeddings.length === validated.inputs.length` and every vector is non-empty (and if `validated.dimensions` was explicitly requested, truncating each vector to `validated.dimensions` if `<= v.length`).
   - Return OpenAI/Together-shaped JSON (`prompt_tokens` and `total_tokens` populated from `prompt_eval_count ?? 0`):

     ```json
     {
       "object": "list",
       "model": "Qwen/Qwen3-Embedding-4B",
       "data": [{ "object": "embedding", "index": 0, "embedding": [...] }],
       "usage": { "prompt_tokens": 0, "total_tokens": 0 }
     }
     ```

3. **`/.well-known/ready`:**
   - Always check `GET ${aimockBaseUrl}/ready` (`2xx`).
   - When `TWIN_EMBEDDINGS_BACKEND=ollama`, also check `GET ${ollamaBaseUrl}/api/tags` returns `2xx` (failing with `503`, `code: "upstream_unavailable"` otherwise) so misconfigured local Ollama surfaces immediately on readiness checks.

### 3. Wire `POST /v1/embeddings` route, OTel spans & dev env (`routes.ts`, `Taskfile.yml`, `compose.dev.yaml`)

- In `services/together-twin/src/routes.ts`, register `POST /v1/embeddings`, validating Bearer auth + payload, annotating the current span with:
  - `llm.provider: "together-twin"`
  - `gen_ai.request.model: validated.model`
  - `tuke.embeddings.backend: upstream.embeddingsBackend`
  - `tuke.embeddings.batch_size: validated.inputs.length`
    and returning `toErrorResponse(err)` on `TogetherTwinHttpError`.
- In `Taskfile.yml` (`dev:twin`), pass through optional `TWIN_EMBEDDINGS_BACKEND`, `TWIN_AIMOCK_EMBED_DIMS`, `OLLAMA_BASE_URL`, and `TWIN_OLLAMA_EMBED_MODEL` (without overriding host env when set).
- In `compose.dev.yaml` (`together-twin`), pass through those optional env vars and add `extra_hosts: ["host.docker.internal:host-gateway"]` so containerized `together-twin` can reach a host GPU Ollama daemon via `OLLAMA_BASE_URL=http://host.docker.internal:11434`.

### 4. Docker-free seam tests (`services/together-twin/test/routes.test.ts`)

- Test `POST /v1/embeddings` across:
  - Missing/malformed Bearer token (`401`).
  - Invalid JSON, missing/empty `model`, non-namespaced `model` (`404`), missing/empty/whitespace `input`, empty array (`400 empty_array`), array containing non-string or empty string, invalid `dimensions`, invalid `encoding_format`.
  - Single string vs string array `input`.
  - `aimock` backend: verifies default `dimensions: 2560` injection when omitted, preserves caller `dimensions` when provided, passes through `200` JSON, and maps network error to `502`.
  - `ollama` backend: verifies `/api/embed` request body shape, plain-string vs JSON-map `TWIN_OLLAMA_EMBED_MODEL` resolution (including `404` on unmapped model in JSON map), OpenAI envelope conversion with `prompt_eval_count`, malformed/mismatched-length Ollama payload (`502`), non-2xx Ollama status (`502`), network failure (`503`), and `/.well-known/ready` checking both `aimock` and Ollama `/api/tags`.

## Verification & Acceptance Criteria

- `task verify` passes all static checks, diff coverage (>= 90% / >= 80%), Stryker diff mutations (>= 80%), and Playwright E2E, followed by `walkthrough.json` and independent `verifier` `PASS` attestation.
