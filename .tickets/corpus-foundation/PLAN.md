# Epic 1: Corpus Foundation — Gitignored `/data/` Exclusions, Readers, ParadeDB Schema & Direct Ingestion

> **Status: Completed.** All tickets (01–03) are implemented and verified on `feat/corpus-foundation`.

- **Recommended Branch:** `feat/corpus-foundation`
- **Depends on:** None
- **Unlocks:** [`../together-twin-embeddings/PLAN.md`](../together-twin-embeddings/PLAN.md) and [`../corpus-api-and-assistant/PLAN.md`](../corpus-api-and-assistant/PLAN.md)

## Context & Goal

`tuke` needs direct reading and searching over the ~1.1 GB theological corpus originally assembled in `~/Projects/soren` (`ccel`, `bible`, `sefaria`, `pseudepigrapha`, and `openbible` cross-references, plus catalogue attribution files) **without storing a single byte of corpus, catalogue, or evaluation data in Git or GitHub**.

Unlike `soren`—which stored only `<= 400`-word whitespace-flattened plain-text chunks for external LLM keyword retrieval—`tuke` serves **both human reading and agentic research**. This epic builds the storage, parsing, indexing, and query foundation directly inside `services/api` against `tuke`'s existing `paradedb/paradedb:0.28.2` container:

1. **Hermetic `/data/` exclusions & local copy:** Configures `.gitignore`, `biome.json`, `.jscpd.json`, `knip.json`, and Vite/Vitest watchers so copying `data/corpus/` (~1.1 GB, ~15,000 files including 7,600+ JSON sidecars), `data/catalogue/`, and `data/eval/` into `/data/` never touches Git, lint, duplicate detection, unused-file checks, or verification receipt tree hashes. Tunes `db` memory and `shm_size` in `compose.services.yaml` for 1.07M-passage indexing.
2. **Rich format readers & OSIS reference parser:** Pure TypeScript parsers (using `node:zlib`, `htmlparser2`, and `smol-toml`) for CCEL ThML XML, Bible Gateway print-view HTML chapters, Sefaria merged-English JSON, Pseudepigrapha HTML/Wikisource JSON, OpenBible cross-references ZIP/TSV, and optional `data/catalogue/*.toml` attribution files. Preserves **hierarchical `units` TOC outlines**, structured reading blocks (paragraphs, headings, poetry/stanzas, tables, inline footnote anchors, `<scripRef>` OSIS Scripture citations), deterministic UUIDv5 passage IDs (`PASSAGE_NAMESPACE = "d19aaf86-01f6-41f0-814b-369e5a2a06a1"`), normalized duplicate-edition fingerprints, and a narrowed `editorial` title heuristic that no longer hides primary patristic works (_Confessions_, _City of God_, _Life of Antony_, _Life of Constantine_) in the 20 credited single-Father Schaff volumes.
3. **ParadeDB migrations, incremental `sha256` indexer CLI & `CorpusService`:** Effect v4 `PgMigrator` SQL schema (`pg_search` BM25 + `pgvector` `halfvec`-ready tables), `task corpus:index` CLI (`effect/cli`), and `CorpusService` (`layerPg` + `layerMemory`) supporting scoped faceted BM25 search with `alsoIn` duplicate grouping, deterministic OSIS Scripture chapter/verse-range reading with cross-references and `<scripRef>` reverse commentary lookup, work TOC outlines, and full-section reading.

```text
data/ (100% gitignored; absent in clean-room CI)
  ├── corpus/{christian/ccel,bible/translations/biblegateway,jewish/sefaria,pseudepigrapha,reference}
  ├── catalogue/{book-credits.toml,tradition-drafts.toml,wikidata-overrides.toml,drafts/...}
  └── eval/{queries.toml,judgments.jsonl}
        │
        ▼  (incremental sha256 batch ingest via `task corpus:index`)
services/api/src/corpus/
  ├── domain.ts, errors.ts, osis.ts, chunk.ts, fingerprint.ts
  ├── readers/{thml,biblegateway,sefaria,pseudepigrapha,openbible,catalogue}.ts
  ├── migrations.ts  ──▶ ParadeDB 0.28.2 (corpus_documents, corpus_units, corpus_passages [BM25],
  ├── indexer.ts                          corpus_scriprefs, bible_cross_references)
  └── service.ts     ──▶ CorpusService (layerPg + layerMemory for Docker-free tests)
```

---

## Ticket Index & Execution Order

Execute and verify these tickets sequentially (`01 → 02 → 03`) so `task verify` passes cleanly after every step:

| Order | Ticket                                                                                                           | Summary                                                                                                                                                                                                                                                                                                                                        | Primary Surface                                                                                                                                  |
| :---: | :--------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | [`01-gitignored-data-exclusions-and-db-tuning.md`](./01-gitignored-data-exclusions-and-db-tuning.md)             | Exclude `/data/` across Git, Biome, jscpd, Knip, and Vite/Vitest; tune ParadeDB `shm_size` & memory in `compose.services.yaml`; add `htmlparser2@12.0.0` and `smol-toml@1.9.1` to `pnpm-workspace.yaml`; copy `soren` data locally into gitignored `data/`.                                                                                    | `.gitignore`, `biome.json`, `.jscpd.json`, `knip.json`, `compose.services.yaml`, `pnpm-workspace.yaml`, `services/api/package.json`              |
| **2** | [`02-corpus-domain-osis-and-format-readers.md`](./02-corpus-domain-osis-and-format-readers.md)                   | Implement Effect v4 corpus domain types, Cambridge eras & traditions taxonomy, deterministic OSIS reference parser, UUIDv5 + duplicate passage fingerprinting, narrowed editorial heuristic, and pure format readers for CCEL ThML (with `<scripRef>` & inline notes), Bible Gateway, Sefaria, Pseudepigrapha, OpenBible, and catalogue TOMLs. | `services/api/src/corpus/**`, `services/api/test/corpus-*.test.ts`                                                                               |
| **3** | [`03-paradedb-migrations-indexer-and-corpus-service.md`](./03-paradedb-migrations-indexer-and-corpus-service.md) | Add ParadeDB SQL migrations, incremental `sha256` batch indexer, `services/api/bin/corpus.ts` (`task corpus:index`), and `CorpusService` (`layerPg` + `layerMemory`) for scoped faceted BM25 search, OSIS chapter/range reading, cross-references, reverse `<scripRef>` citations, and full-section TOC reading.                               | `services/api/src/corpus/{migrations,indexer,service,cli}.ts`, `services/api/bin/corpus.ts`, `Taskfile.yml`, `knip.json`, `services/api/test/**` |

---

## Shared Guardrails for Every Agent Implementing a Ticket

Before starting any ticket in this folder, read `AGENTS.md`, `.docs/ARCHITECTURE.md`, `.docs/VERIFICATION.md`, `.docs/GIT_WORKFLOW.md`, and `node_modules/.pnpm/effect@4.2.1/node_modules/effect/AGENTS.md`:

1. **Zero corpus or catalogue data in Git:** Never commit any file from `data/corpus/`, `data/catalogue/`, or `data/eval/`, nor copy real copyrighted translations (`NIV`, `NRSVUE`, `CEB`, `NET`) into test fixtures. All unit, seam, and E2E test fixtures must be tiny, synthetic, or public-domain snippets authored in test code.
2. **Effect v4 (`4.2.1`) conventions:**
   - Use `Context.Service<Self, Shape>()("tuke/api/...")`, `Schema.TaggedError`, `Schema.Literals([...])`, `Schema.Struct`, `Effect.fn("...")`, `Effect.fnUntraced`, `PgMigrator` from `"@effect/sql-pg"`, `SqlClient` from `"effect/sql"`, and `Command` / `Argument` / `Flag` from `"effect/cli"`.
   - Inspect `.d.ts` files in `node_modules/.pnpm/effect@4.2.1/node_modules/effect/dist/` and `services/api/node_modules/@effect/sql-pg/dist/` before writing imports.
3. **Architecture & Effect error-channel rules (`pnpm check:arch`):**
   - `scripts/check-architecture.mjs` bans `throw` statements inside `services/*/src/**`. Model all expected failures (`CorpusParseError`, `CorpusNotIndexedError`, `CorpusItemNotFoundError`, `InvalidCorpusQueryError`, `InvalidScriptureRefError`) with `Schema.TaggedError` in the Effect error channel (`E`).
   - Per-section attribution for multi-author Schaff volumes (`schaff/anf01`–`09`, `npnf2*`) is explicitly **deferred**—use book-level attribution (`single` | `mixed` | `anonymous`) plus `book-credits.toml`.
4. **Docker-free unit/coverage/mutation gates & bootstrap exemptions:**
   - `pnpm test`, `pnpm check:coverage` (>= 90% statements, >= 80% branches on diff), and `pnpm check:mutations` (Stryker >= 80% killed on diff) run **without** Docker containers. Test SQL builders/decoders against in-memory/fake `SqlClient.SqlClient` layers and `CorpusService.layerMemory`, and keep CLI process bootstrap (`NodeRuntime.runMain`) in `services/api/bin/corpus.ts` (outside `services/api/src/**`, which `scripts/git-diff-lines.mjs` scores for diff coverage/mutations) while testing the `effect/cli` handler logic inside `services/api/src/corpus/cli.ts`.
5. **Zero-threshold `jscpd` (`pnpm check:dupes`) & `knip` (`pnpm check:unused`):**
   - `.jscpd.json` enforces `threshold: 0` (`minLines: 5`, `minTokens: 50`). Share reader/DOM helpers instead of duplicating XML/HTML traversal blocks.
   - Export only symbols consumed by `src/**`, `bin/**`, or `test/**`.
6. **Definition of Done:** Load the `tuke-verify` skill and complete `.docs/VERIFICATION.md` (`task verify` + Stage 2a `walkthrough.json` + independent `verifier` subagent `PASS` attestation) before declaring any code ticket complete or committing.
