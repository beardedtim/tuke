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
- `infra/aimock/fixtures/embeddings.json` (if `aimock:1.60.0` serves `/v1/embeddings` fixtures cleanly under `task aimock:validate`; otherwise deterministic L2-normalized hash-vector generator inside `AimockUpstream` when `aimock` returns 404 on `/v1/embeddings`—verify against `ghcr.io/copilotkit/aimock:1.60.0`!)
- `Taskfile.yml` & `compose.dev.yaml` (pass optional `TWIN_EMBEDDINGS_BACKEND`, `OLLAMA_BASE_URL`, and `TWIN_OLLAMA_EMBED_MODEL` env vars)

## Implementation Steps

### 1. Validate Together `/v1/embeddings` payloads (`services/together-twin/src/policy.ts`)

Add `validateEmbeddingsPayload(rawBodyText: string)` using Effect `Schema` + `Predicate`:

- Require non-empty string `model` matching `TOGETHER_MODEL_RE` (`^[^/\s]+\/[^/\s]+$`, e.g., `"Qwen/Qwen3-Embedding-4B"` or `"BAAI/bge-large-en-v1.5"`; return `404 Model not found` otherwise, matching `validateChatCompletionPayload`).
- Require `input` to be either a non-empty `string` or a non-empty array of strings (`string[]`); reject empty string, empty array (`400 empty_array`), or non-string items (`400 invalid_request`) with Together/OpenAI-shaped error JSON.
- Normalize `inputs: ReadonlyArray<string>` so upstream handlers always receive a non-empty string list alongside `model` and `forwardBodyJson`.

### 2. Support `aimock` and `ollama` embedding backends (`services/together-twin/src/upstream.ts`)

Configure via Effect `Config`:

- `TWIN_EMBEDDINGS_BACKEND`: `"aimock"` (default) or `"ollama"`.
- `OLLAMA_BASE_URL`: default `"http://localhost:11434"`.
- `TWIN_OLLAMA_EMBED_MODEL`: default `"qwen3-embedding:4b-q8_0"` (optional JSON map or default fallback mapping Together's `<org>/<model>` name to the local Ollama model tag).

Behavior per backend:

1. **`aimock` mode:**
   - First check whether `ghcr.io/copilotkit/aimock:1.60.0` natively serves `POST /v1/embeddings` fixtures (`task aimock:validate`). If supported, forward `POST ${aimockBaseUrl}/v1/embeddings` and add `infra/aimock/fixtures/embeddings.json`. If `aimock:1.60.0` only mocks chat/responses endpoints, test `/ready` reachability via `aimock` and generate deterministic, unit-normalized vectors (`dims` configurable via `TWIN_AIMOCK_EMBED_DIMS`, default `2560` or `768`) hashed from each input string so identical texts always produce cosine similarity `1.0` in offline E2E and Vitest seam tests!
2. **`ollama` mode:**
   - Send `POST ${ollamaBaseUrl}/api/embed` with `{ model: ollamaModel, input: inputs, truncate: true, options: { num_ctx: 1024 }, keep_alive: "30m" }`.
   - Decode Ollama's `{ embeddings: number[][] }` response with Effect `Schema` (mapping network/non-2xx/malformed payloads to `502` / `503` `TogetherTwinHttpError`).
   - Return OpenAI/Together-shaped JSON:

     ```json
     {
       "object": "list",
       "model": "Qwen/Qwen3-Embedding-4B",
       "data": [{ "object": "embedding", "index": 0, "embedding": [...] }],
       "usage": { "prompt_tokens": 0, "total_tokens": 0 }
     }
     ```

3. **`/.well-known/ready`:** Keep checking `aimock` readiness; when `TWIN_EMBEDDINGS_BACKEND=ollama`, also verify `GET ${ollamaBaseUrl}/api/tags` (or `/`) returns 2xx so misconfigured local Ollama surfaces immediately on readiness checks.

### 3. Wire `POST /v1/embeddings` route & OTel spans (`services/together-twin/src/routes.ts`)

- Register `POST /v1/embeddings`, validating Bearer auth + payload, annotating the current span with `llm.provider: "together-twin"`, `gen_ai.request.model`, `tuke.embeddings.backend`, and `tuke.embeddings.batch_size`, and returning `toErrorResponse(err)` on `TogetherTwinHttpError`.

### 4. Docker-free seam tests (`services/together-twin/test/routes.test.ts`)

- Test `POST /v1/embeddings` across: missing/malformed Bearer token (`401`), invalid JSON / empty `input` / non-namespaced model (`400` / `404`), single string vs string array `input`, `aimock` backend success & `502` failure, and `ollama` backend request translation (`/api/embed` body shape), response envelope conversion, malformed Ollama vector payload (`502`), and readiness probe behavior.

## Verification & Acceptance Criteria

- If `infra/aimock/fixtures/*.json` is touched, `task aimock:validate` passes cleanly.
- `task verify` passes all static checks, diff coverage (>= 90% / >= 80%), Stryker diff mutations (>= 80%), and Playwright E2E, followed by `walkthrough.json` and independent `verifier` `PASS` attestation.
