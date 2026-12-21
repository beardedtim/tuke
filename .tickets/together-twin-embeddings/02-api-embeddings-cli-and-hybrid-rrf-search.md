# Ticket 02: Together Embeddings Client, Resumable `corpus:embed` CLI & Hybrid RRF Search

- **Epic:** [Together Embeddings Digital Twin (`PLAN.md`)](./PLAN.md)
- **Depends on:** [`01-together-twin-embeddings-aimock-and-ollama.md`](./01-together-twin-embeddings-aimock-and-ollama.md)
- **Unlocks:** [`../corpus-api-and-assistant/PLAN.md`](../corpus-api-and-assistant/PLAN.md) and [`../corpus-ui/PLAN.md`](../corpus-ui/PLAN.md)

## Goal

Wire `services/api` to compute and query `pgvector` `halfvec` passage embeddings through Together's `/v1/embeddings` endpoint (live Together or `@tuke/service-together-twin`), expose resumable `task corpus:embed` (plus an optional `import-soren-db` subcommand so any already-computed `qwen3-4b` UUIDv5 vectors in a local `soren` Postgres instance can be copied in minutes instead of re-running 12 hours of GPU compute), and add two-stage vector + Reciprocal Rank Fusion (`hybrid`) search to `CorpusService`.

## Files in Scope

- `services/api/src/corpus/embedding.ts` (new — embedding profiles, `CorpusEmbedder` service, Together `/v1/embeddings` HTTP client with bounded query LRU cache)
- `services/api/src/corpus/vector.ts` (new — resumable batch embedding writer, Matryoshka `subvector` HNSW index builder, orphan pruner, two-stage vector search)
- `services/api/src/corpus/rrf.ts` (new — pure Reciprocal Rank Fusion `RRF_K = 60` + duplicate-fingerprint folding)
- `services/api/src/corpus/service.ts` (extend `searchPassages` with `retrieval: "bm25" | "vector" | "hybrid"`, defaulting to `"hybrid"` when embeddings + embedder are ready and falling back cleanly to `"bm25"`)
- `services/api/src/corpus/cli.ts` (add `embed [--source ...] [--limit N] [--prune] [--build-index]` and `import-embeddings --from-url <postgres-url>`)
- `Taskfile.yml` (add `corpus:embed` task)
- `services/api/test/corpus-embedding.test.ts` (new)
- `services/api/test/corpus-rrf.test.ts` (new)

## Implementation Steps

### 1. Embedding profiles & Together `/v1/embeddings` client (`embedding.ts`)

- Define `EmbeddingProfile`: `{ key: "qwen3-4b", togetherModel: "Qwen/Qwen3-Embedding-4B", dims: 2560, indexDims: 768, queryInstruction: "Given a search query, retrieve passages from Christian and Jewish texts (scripture, commentary, theology, the Church Fathers, the Talmud and Midrash) that answer or match it" }`.
- Format passage input identically to `soren` (`"${where}${isNote ? " (footnote)" : ""}\n\n${body}"`) and query input as `"Instruct: ${queryInstruction}\nQuery:${query}"` so vectors stay 100% compatible with `soren`'s `qwen3-4b` profile!
- Implement `CorpusEmbedder` (`Context.Service`) calling `POST ${baseUrl}/embeddings` (reusing `ASSISTANT_PROVIDER` / `EMBEDDINGS_PROVIDER`, `TOGETHER_BASE_URL`, `TOGETHER_TWIN_URL`, and `TOGETHER_API_KEY` config conventions from `routes.ts`), validating vector dimensions with Effect `Schema`, and caching up to 512 single-query vectors in memory.

### 2. Resumable `halfvec` indexer, HNSW builder & two-stage vector search (`vector.ts`)

- **`embedPassages`:** Stream unembedded passages (`NOT EXISTS` in `corpus_embeddings` for `profile.key`) in batches of 32, writing `(profile, passage_uuid, embedding::halfvec)` in per-batch transactions so Ctrl-C and restarts resume without lost progress.
- **`ensureHnswIndex`:** Build partial HNSW cosine index on `subvector(embedding, 1, 768)::halfvec(768)` with `SET LOCAL maintenance_work_mem = '2GB'` and `SET LOCAL max_parallel_maintenance_workers = 0` (avoiding Docker shared-memory worker crashes).
- **`importEmbeddingsFromPostgres`:** Optional CLI helper streaming `(profile, passage_uuid, embedding::text)` via `COPY` / batched selects from an existing local `soren` database (`postgresql://soren:soren@localhost:9902/soren`) into `tuke`'s `corpus_embeddings` where `passage_uuid` matches!
- **`vectorSearch`:** Two-stage Matryoshka search matching `soren/search/vector.py`: probe top 200 candidates using the 768-dim HNSW index (or exact scan when document filters narrow the candidate pool below 150k passages), then re-rank those 200 by `subvector(embedding, 1, 2048)` cosine distance, applying the same per-source document and `editorial = false` filters as BM25.

### 3. Hybrid RRF fusion & graceful BM25 fallback (`rrf.ts`, `service.ts`)

- Implement pure `fuseRankingsRrf(lists, { k = 60, limit })`: sum `1 / (k + rank)` across ranked hit lists (preferring BM25's highlighted snippet when a passage appears in both BM25 and vector top-100), then apply `alsoIn` duplicate-fingerprint grouping.
- In `CorpusService.searchPassages`: support `retrieval?: "bm25" | "vector" | "hybrid"`. When `"hybrid"` is requested (or defaulted) but `corpus_embeddings` lacks coverage for the profile or `CorpusEmbedder` returns `CorpusEmbeddingError`, log a structured warning, annotate the OTel span, and answer cleanly with BM25 (`retrievalUsed: "bm25"`).

### 4. Docker-free unit & seam tests

- Test `CorpusEmbedder` against mock `HttpClient` layers (batch order, dimension mismatch error, HTTP 4xx/5xx `CorpusEmbeddingError`, single-query LRU cache hit).
- Test `fuseRankingsRrf` (disjoint lists, overlapping boost beating single-list #1, tie-breaking, snippet preservation, fingerprint deduplication).
- Test `CorpusService` hybrid fallback to BM25 when embedder fails or 0 embeddings exist.

## Verification & Acceptance Criteria

- All unit/seam tests pass without Docker, Ollama, or live Together credentials.
- `task verify` passes all static checks, diff coverage (>= 90% / >= 80%), Stryker diff mutations (>= 80%), and Playwright E2E, with Stage 2a `walkthrough.json` and independent `verifier` `PASS` attestation.
