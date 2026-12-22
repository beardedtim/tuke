# Ticket 02: Together Embeddings Client, Resumable `corpus:embed` CLI & Hybrid RRF Search

- **Epic:** [Together Embeddings Digital Twin (`PLAN.md`)](./PLAN.md)
- **Depends on:** [`01-together-twin-embeddings-aimock-and-ollama.md`](./01-together-twin-embeddings-aimock-and-ollama.md)
- **Unlocks:** [`../corpus-api-and-assistant/PLAN.md`](../corpus-api-and-assistant/PLAN.md) and [`../corpus-ui/PLAN.md`](../corpus-ui/PLAN.md)

## Goal

Wire `services/api` to compute and query `pgvector` `halfvec` passage embeddings through Together's `/v1/embeddings` endpoint (live Together or `@tuke/service-together-twin`), expose resumable `task corpus:embed` (plus an optional `import-embeddings` CLI subcommand so already-computed `qwen3-4b` UUIDv5 vectors in a local `soren` Postgres instance can be copied in minutes instead of re-running 12 hours of GPU compute), and add two-stage vector + Reciprocal Rank Fusion (`hybrid`) search to `CorpusService`.

## Files in Scope

- `services/api/src/corpus/errors.ts` (add `CorpusEmbeddingError`)
- `services/api/src/corpus/embedding.ts` (new — `EmbeddingProfile`, `CorpusEmbedder` service, Together `/v1/embeddings` HTTP client with bounded 512-entry single-query LRU cache and transient retry)
- `services/api/src/corpus/vector.ts` (new — dynamic `vector_schema` lookup, `formatVector`, resumable batch embedding writer `embedPassages`, Matryoshka `subvector` HNSW index builder `ensureHnswIndex`, orphan pruner `pruneOrphanEmbeddings`, `importEmbeddingsFromPostgres`, and two-stage `vectorSearch`)
- `services/api/src/corpus/rrf.ts` (new — pure Reciprocal Rank Fusion `RRF_K = 60`, `HYBRID_DEPTH = 100`, shared `alsoIn` duplicate-fingerprint folding)
- `services/api/src/corpus/service.ts` (widen `retrievalUsed` to `"bm25" | "vector" | "hybrid"`, extend `searchPassages` with `retrieval?: "bm25" | "vector" | "hybrid"`, share `formatWhere` and duplicate-fingerprint folding to keep `jscpd` at 0%, and integrate optional `CorpusEmbedder`)
- `services/api/src/corpus/cli.ts` (add `--retrieval <bm25|vector|hybrid>` to `search`, add `embed` and `import-embeddings` subcommands)
- `services/api/bin/corpus.ts` (provide `CorpusEmbedder.layerFromConfig` + `FetchHttpClient.layer` in `CorpusCliLive`)
- `Taskfile.yml` (add `corpus:embed` task)
- `services/api/test/corpus-embedding.test.ts` (new)
- `services/api/test/corpus-rrf.test.ts` (new)
- `services/api/test/corpus-vector.test.ts` (new)

## Implementation Steps

### 1. Error type, embedding profiles & Together `/v1/embeddings` client (`errors.ts`, `embedding.ts`)

- Add `CorpusEmbeddingError` (`Schema.TaggedError`) to `services/api/src/corpus/errors.ts` with `{ message: Schema.String, status?: number, cause?: Defect }`.
- Define `EmbeddingProfile` in `embedding.ts`:

  ```ts
  {
    key: "qwen3-4b",
    togetherModel: "Qwen/Qwen3-Embedding-4B",
    dims: 2560,
    indexDims: 768,
    rerankDims: 2048,
    queryInstruction:
      "Given a search query, retrieve passages from Christian and Jewish texts (scripture, commentary, theology, the Church Fathers, the Talmud and Midrash) that answer or match it",
  }
  ```
- Format passage input identically to `soren` (`formatPassageForEmbedding(where, isNote, body)` → `"${where}${isNote ? " (footnote)" : ""}\n\n${body}"`, reusing `formatWhere` from `service.ts` so `jscpd` stays at 0%) and query input as `"Instruct: ${profile.queryInstruction}\nQuery:${query}"` so vectors remain 100% compatible with `soren`'s `qwen3-4b` profile.
- Implement `CorpusEmbedder` (`Context.Service`) with `readonly profile: EmbeddingProfile` and `readonly embed: (texts: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<ReadonlyArray<number>>, CorpusEmbeddingError>`:
  - Calls `POST ${baseUrl}/embeddings` with `Authorization: Bearer ${apiKey}` and `{ model: profile.togetherModel, input: texts }`.
  - Validates the response with Effect `Schema`, sorting `data` by `index`, verifying `data.length === texts.length` and every vector has `embedding.length === profile.dims` (failing with `CorpusEmbeddingError` otherwise).
  - Caches up to `512` single-text (`texts.length === 1`) vectors in an in-memory LRU map (`Map` delete-and-reinsert).
  - Applies bounded exponential backoff retry (e.g., up to 3 attempts on transient network errors, `429`, or `5xx`) and a configurable request timeout (`EMBEDDINGS_TIMEOUT_MS`, default `120_000` for batch indexing).
- **Provider config precedence (`CorpusEmbedder.layerFromConfig`):**
  1. Resolve `EMBEDDINGS_PROVIDER` (if set: `"twin"` | `"together"` | `"disabled"`).
  2. Otherwise fall back to `ASSISTANT_PROVIDER` (if set), then `DEFAULT_ASSISTANT_PROVIDER`.
  3. `"twin"` → `TOGETHER_TWIN_URL` (default `http://localhost:3002/v1`) with `apiKey = "tuke-local-twin"`.
  4. `"together"` → `TOGETHER_BASE_URL` (default `https://api.together.ai/v1`) with `TOGETHER_API_KEY`; if `TOGETHER_API_KEY` is missing or placeholder (`tgp_v1_xxxreplacemexxx`), do **not** crash startup — return a failing `CorpusEmbedder` whose `embed()` yields `CorpusEmbeddingError` so `hybrid` degrades cleanly to `bm25`.
  5. `"disabled"`, `"scripted"`, or unset with no valid key/URL → return a failing `CorpusEmbedder` (`CorpusEmbeddingError`) for the same clean degradation.
  6. Optional `TOGETHER_EMBEDDINGS_MODEL` overrides `profile.togetherModel`.

### 2. Resumable `halfvec` indexer, HNSW builder, orphan pruner, importer & two-stage vector search (`vector.ts`)

- **Dynamic `vector` schema & vector formatting:**
  - `resolveVectorSchema(sql)` queries `SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'vector'` (matching `migrations.ts`) and caches/returns the validated identifier for `${s}.halfvec`, `${s}.subvector(...)`, `OPERATOR(${s}.<=>)`, and `${s}.halfvec_cosine_ops`.
  - `formatVector(vector)` formats `halfvec` text as `"[" + vector.map((x) => Number(x.toPrecision(5))).join(",") + "]"` (matching `soren`'s `:.5g`).
- **`embedPassages(options)`:**
  - Streams unembedded passages (`p.id > $after AND NOT EXISTS (SELECT 1 FROM corpus_embeddings e WHERE e.profile = $profile AND e.passage_uuid = p.uuid)`) in `p.id` order, optionally filtered by `source` and capped by `limit`, in batches of `batchSize` (default `32`).
  - Inserts `(profile, passage_uuid, embedding::${s}.halfvec) ON CONFLICT DO NOTHING` in a per-batch transaction so Ctrl-C and restarts resume without lost progress.
  - Invokes an optional `onProgress(report)` callback after each batch (`{ profile, embedded, remaining, seconds }`).
- **`ensureHnswIndex(profile, { memory = "2GB" })`:**
  - Index name: `corpus_embeddings_hnsw_${safeKey}_${profile.indexDims}` (e.g., `corpus_embeddings_hnsw_qwen3_4b_768`).
  - Checks `pg_indexes` first; if already present, returns `false`.
  - Otherwise runs inside a single transaction (do **not** use `CONCURRENTLY`, since `SET LOCAL` requires a transaction):
    - `SET LOCAL maintenance_work_mem = '2GB'`
    - `SET LOCAL max_parallel_maintenance_workers = 0`
    - `CREATE INDEX ${name} ON corpus_embeddings USING hnsw ((${s}.subvector(embedding, 1, ${indexDims})::${s}.halfvec(${indexDims})) ${s}.halfvec_cosine_ops) WHERE profile = '${profile.key}'`
  - Returns `true` when built.
- **`pruneOrphanEmbeddings(profile)`:**
  - Deletes rows from `corpus_embeddings e` where `e.profile = $1` and `NOT EXISTS (SELECT 1 FROM corpus_passages p WHERE p.uuid = e.passage_uuid)`, returning the deleted count.
- **`importEmbeddingsFromPostgres({ fromUrl, profile = "qwen3-4b", batchSize = 500 })`:**
  - Uses a second `@effect/sql-pg` `PgClient` connection (zero new npm dependencies — do not add `pg-copy-streams`) to stream `(passage_uuid, embedding::text)` in keyset-ordered batches from the source database's `search_embeddings` (or `corpus_embeddings`) table and insert matching `passage_uuid` rows (`WHERE EXISTS (SELECT 1 FROM corpus_passages p WHERE p.uuid = ...)`) into `tuke`'s `corpus_embeddings` with `ON CONFLICT DO NOTHING`.
- **`vectorSearch`:**
  - Matches `soren/src/soren/search/vector.py`:
    - Applies the same `notes` (`include` | `exclude` | `only`), per-source document filters (`author`, `era`, `tradition`, `collection`, `translation`), and `p.editorial = false` (when `author` / `era` / `tradition` is active) as BM25.
    - Uses exact scan (`ORDER BY subvector(e.embedding, 1, 2048) <=> $q, p.id`) when the filtered document set has fewer than `150_000` passages (`EXACT_BELOW = 150_000`) OR the HNSW index does not yet exist.
    - Otherwise runs two-stage indexed search inside a transaction with `SET LOCAL hnsw.ef_search = ${Math.min(1000, Math.max(200, k))}` and `SET LOCAL hnsw.iterative_scan = relaxed_order`: probes `k = Math.max(200, candidateLimit)` candidates using the exact `768`-dim HNSW expression, then re-ranks those candidates by `1 - (${s}.subvector(e.embedding, 1, 2048) OPERATOR(${s}.<=>) $q::${s}.halfvec)` (`ORDER BY score DESC, p.id`).
    - Generates vector-only hit snippets as word-boundary truncated `body` prefixes (`max 300 chars` + `"…"`).

### 3. Hybrid RRF fusion & graceful BM25 fallback (`rrf.ts`, `service.ts`)

- In `rrf.ts`:
  - Export `RRF_K = 60`, `HYBRID_DEPTH = 100`, shared `foldDuplicateFingerprints` (moved from `service.ts` so both BM25 and RRF share one implementation with 0% `jscpd` duplication), and pure `fuseRankingsRrf(lists, { k = 60, limit })`:
    - Uses **1-indexed** ranks (`rank = 1, 2, ...`): `score += 1 / (k + rank)`.
    - Preserves the first-seen hit's metadata/snippet (pass BM25 first so BM25's highlighted snippet wins when a passage appears in both lists).
    - Deterministic tie-breaking: `score DESC`, then `hit.id ASC`.
    - Applies `foldDuplicateFingerprints` after fusion so `alsoIn` grouping works identically to BM25.
- In `services/api/src/corpus/service.ts`:
  - Widen `SearchPassagesResponse.retrievalUsed` to `"bm25" | "vector" | "hybrid"` and add `retrieval?: "bm25" | "vector" | "hybrid"` to `SearchPassagesRequest` (default `"hybrid"`).
  - Resolve `CorpusEmbedder` optionally via `Effect.serviceOption(CorpusEmbedder)` inside `CorpusService.layerPg` so existing `SqlClient`-only callers/tests continue to work without breaking layer signatures.
  - **Coverage & fallback rules:**
    - `retrieval === "bm25"`: run BM25 directly (`retrievalUsed: "bm25"`).
    - `retrieval === "vector"`: require `CorpusEmbedder` and at least one embedding row (`SELECT 1 FROM corpus_embeddings WHERE profile = $1 LIMIT 1`); fail with `CorpusEmbeddingError` if unconfigured, empty, or the embedder errors. Returns `total = deduped.length`, `facets = {}`, and offset cursor within the probed pool.
    - `retrieval === "hybrid"` (default): check `CorpusEmbedder` availability + `SELECT 1 FROM corpus_embeddings WHERE profile = $1 LIMIT 1`. If unavailable, 0 rows exist, or `CorpusEmbedder` fails with `CorpusEmbeddingError`, log a structured warning, annotate the OTel span (`tuke.corpus.retrieval_used: "bm25"`, `tuke.corpus.embedding_fallback_reason: "unconfigured" | "no_embeddings" | "embedder_error"`), and fall back cleanly to BM25 (`retrievalUsed: "bm25"`).
    - When `hybrid` runs: fetch `depth = Math.max(HYBRID_DEPTH, (limit + offset) * 3)` from BM25 and `vectorSearch`, fuse with `fuseRankingsRrf`, slice `[offset, offset + limit]`, compute `nextCursor` within the fused pool, preserve BM25's `facets` when `request.facets` is true, set `total = Math.max(bm25.total, fusedDeduped.length)`, and annotate `tuke.corpus.retrieval_used: "hybrid"`.
  - **`CorpusService.layerMemory`:** Always answers using in-memory BM25 (`retrievalUsed: "bm25"`), ignoring `hybrid` fallback and returning `CorpusEmbeddingError` if `retrieval: "vector"` is explicitly requested.

### 4. CLI (`cli.ts`, `bin/corpus.ts`) & `Taskfile.yml`

- Update `corpus search` in `cli.ts` to accept `--retrieval <bm25|vector|hybrid>` (default `hybrid`) and print `retrievalUsed`.
- Add `corpus embed [--source <ccel|bible|sefaria|pseudepigrapha>] [--limit N] [--batch-size 32] [--prune] [--build-index]` to `cli.ts` and `corpus:embed` to `Taskfile.yml`.
- Add `corpus import-embeddings --from-url <postgres-url> [--profile qwen3-4b] [--batch-size 500]` to `cli.ts`.
- Wire `CorpusEmbedder.layerFromConfig.pipe(Layer.provide(FetchHttpClient.layer))` into `CorpusCliLive` in `services/api/bin/corpus.ts`.

### 5. Docker-free unit & seam tests

- `corpus-embedding.test.ts`: Test `CorpusEmbedder` against mock `HttpClient` layers (batch index reordering, dimension mismatch `CorpusEmbeddingError`, HTTP 4xx/5xx error & retry, single-query LRU cache hit/eviction, provider config precedence including placeholder API key degradation).
- `corpus-rrf.test.ts`: Test `fuseRankingsRrf` (1-indexed scores, disjoint lists, overlapping boost beating single-list #1, `id ASC` tie-breaking, BM25 snippet preservation, `alsoIn` fingerprint deduplication).
- `corpus-vector.test.ts`: Test `formatVector`, `ensureHnswIndex` (skip when existing vs build in transaction with `SET LOCAL`), `pruneOrphanEmbeddings`, `vectorSearch` exact vs indexed two-stage SQL paths (including `notes`, `editorial`, and `EXACT_BELOW`), and `CorpusService.searchPassages` `hybrid` fallback to `bm25` (when unconfigured, 0 rows, or embedder errors) vs explicit `vector` failing with `CorpusEmbeddingError`.

## Verification & Acceptance Criteria

- All unit/seam tests pass without Docker, Ollama, or live Together credentials.
- `task verify` passes all static checks, diff coverage (>= 90% / >= 80%), Stryker diff mutations (>= 80%), and Playwright E2E, with Stage 2a `walkthrough.json` and independent `verifier` `PASS` attestation.
