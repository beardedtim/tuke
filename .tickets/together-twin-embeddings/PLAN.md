# Epic 2: Together Embeddings Digital Twin (`aimock` | `ollama`) & Hybrid RRF Search

> **Status: Completed.** All tickets (`01`–`02`) are implemented and merged on `main` (PR #8, `6a7d8bc`).

- **Recommended Branch:** `feat/together-twin-embeddings`
- **Depends on:** [`../corpus-foundation/PLAN.md`](../corpus-foundation/PLAN.md)
- **Unlocks:** Semantic/hybrid retrieval in [`../corpus-api-and-assistant/PLAN.md`](../corpus-api-and-assistant/PLAN.md) and [`../corpus-ui/PLAN.md`](../corpus-ui/PLAN.md)

## Context & Goal

BM25 keyword search excels at exact citations and known theological terminology (_sola fide_, _hypostasis_, _Summa_), but misses paraphrases and modern discipleship language (_"spiritual burnout"_ → _acedia_, _"Augustine stealing pears as a boy"_, _"distraction when I try to pray"_).

To add semantic and hybrid retrieval (`BM25 + pgvector halfvec` fused via Reciprocal Rank Fusion) while honoring `tuke`'s **Together.ai Digital Twin** architecture:

1. **`services/api` speaks a single OpenAI/Together wire contract (`POST /v1/embeddings`):** In live mode (`EMBEDDINGS_PROVIDER=together`), `services/api` calls Together.ai directly; in twin mode (`EMBEDDINGS_PROVIDER=twin`, or when `EMBEDDINGS_PROVIDER` is unset and `ASSISTANT_PROVIDER=twin`), it calls `@tuke/service-together-twin` (`http://localhost:3002/v1/embeddings`).
2. **`@tuke/service-together-twin` fronts two selectable embedding backends (`TWIN_EMBEDDINGS_BACKEND=aimock|ollama`):**
   - **`aimock` (default for `task dev:mock`, Playwright E2E, and clean-room GitHub Actions CI):** Forwards `POST /v1/embeddings` to `ghcr.io/copilotkit/aimock:1.60.0` (which natively implements `POST /v1/embeddings` with deterministic SHA-256 fallback vectors when no fixture matches), injecting `dimensions: TWIN_AIMOCK_EMBED_DIMS` (default `2560`, matching `qwen3-4b`) whenever the caller omits `dimensions` so offline tests and CI require zero GPU, zero Ollama daemon, and zero Together API key.
   - **`ollama` (local GPU bulk indexing & local semantic search):** Translates Together's `/v1/embeddings` request (`{ model: "Qwen/Qwen3-Embedding-4B", input: string | string[] }`) to local Ollama's `/api/embed` endpoint (`http://localhost:11434/api/embed`, default model `qwen3-embedding:4b-q8_0`) and wraps the returned vectors in Together's OpenAI-compatible `{ object: "list", data: [...], model, usage }` envelope—allowing 1.07M passages to be embedded locally for free on the host GPU.
3. **Resumable `halfvec` indexing & two-stage hybrid RRF in `services/api`:** Keyed by deterministic passage UUIDv5 in `corpus_embeddings` (so re-indexing text never discards existing embeddings, and any pre-computed `qwen3-4b` embeddings from `soren`'s local Postgres instance can be imported directly via `corpus import-embeddings`), using a leading-dimension (`768`-dim Matryoshka subvector) HNSW index + `2,048`-dim two-stage reranking fused with BM25 via `RRF_K = 60`, gracefully falling back to BM25 whenever embeddings are unavailable in `hybrid` mode.

```text
services/api (CorpusEmbedder / CorpusService)
  │  POST /v1/embeddings { model: "<org>/<model>", input: [...] }
  ▼
services/together-twin (:3002)
  ├── TWIN_EMBEDDINGS_BACKEND=aimock (default in CI & dev:mock) ──▶ aimock (:4010 /v1/embeddings, dims=2560)
  └── TWIN_EMBEDDINGS_BACKEND=ollama (local GPU dev/indexing)   ──▶ Ollama (:11434 /api/embed)
```

---

## Ticket Index & Execution Order

Execute and verify these tickets sequentially (`01 → 02`) so `task verify` passes cleanly after every step:

| Order | Ticket                                                                                                   | Summary                                                                                                                                                                                               | Primary Surface                                                                                                                              |
| :---: | :------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | [`01-together-twin-embeddings-aimock-and-ollama.md`](./01-together-twin-embeddings-aimock-and-ollama.md) | Add `POST /v1/embeddings` to `@tuke/service-together-twin` with Together Bearer + `<org>/<model>` policy validation, OTel tracing, and pluggable `aimock` / `ollama` upstream translation.            | `services/together-twin/src/**`, `services/together-twin/test/**`, `Taskfile.yml`, `compose.dev.yaml`                                        |
| **2** | [`02-api-embeddings-cli-and-hybrid-rrf-search.md`](./02-api-embeddings-cli-and-hybrid-rrf-search.md)     | Implement `TogetherEmbeddingClient`, resumable `task corpus:embed` + HNSW index builder (and `import-embeddings` from `soren` DB), and `bm25` / `vector` / `hybrid` RRF retrieval in `CorpusService`. | `services/api/src/corpus/{embedding,vector,rrf,service,cli,errors}.ts`, `services/api/bin/corpus.ts`, `services/api/test/**`, `Taskfile.yml` |

---

## Shared Guardrails for Every Agent Implementing a Ticket

1. **Zero new npm dependencies:** Use existing `catalog:` entries (`effect`, `@effect/platform-node`, `@effect/sql-pg`). Do not add `pg-copy-streams` or any other package.
2. **No `throw` in `services/*/src/**` & 0% `jscpd` duplication:** Model all errors with `Schema.TaggedError` (`TogetherTwinHttpError`, `CorpusEmbeddingError`), share helpers (`formatWhere`, duplicate-fingerprint folding) rather than duplicating them, and keep `services/together-twin` and `services/api` free of copy-pasted HTTP helpers.
3. **Graceful degradation in CI & cold starts:** When `corpus_embeddings` has 0 rows for the active profile or `CorpusEmbedder` is unconfigured / returns `CorpusEmbeddingError`, `searchPassages` in `hybrid` mode must degrade cleanly to `bm25` (setting `retrievalUsed: "bm25"` on the response and `tuke.corpus.retrieval_used: "bm25"` on the OTel span) rather than failing user searches. Explicit `retrieval: "vector"` requests fail with `CorpusEmbeddingError`.
4. **Definition of Done:** Complete `tuke-verify` (`.docs/VERIFICATION.md`: `task verify` + `walkthrough.json` + separate-session `verifier` `PASS` attestation) before committing.
