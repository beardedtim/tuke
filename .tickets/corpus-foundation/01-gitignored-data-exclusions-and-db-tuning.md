# Ticket 01: Gitignored `/data/` Exclusions, ParadeDB Tuning & Approved Parser Catalog Entries

- **Epic:** [Corpus Foundation (`PLAN.md`)](./PLAN.md)
- **Depends on:** None
- **Unlocks:** [`02-corpus-domain-osis-and-format-readers.md`](./02-corpus-domain-osis-and-format-readers.md)

## Goal

Prepare `tuke` to hold the ~1.1 GB local corpus (`data/corpus/`, `data/catalogue/`, `data/eval/`) on disk without leaking a single file into Git, Biome, `jscpd`, Knip, Vite/Vitest watchers, or verification receipt hashes; tune `compose.services.yaml` ParadeDB memory and shared memory so 1.07M-passage indexing and HNSW builds never exhaust `/dev/shm` or host RAM; add `htmlparser2@12.0.0` and `smol-toml@1.9.1` to the strict pnpm catalog; and expose `CORPUS_DATA_DIR` config resolution in `services/api`.

## Files in Scope

- `.gitignore`
- `biome.json`
- `.jscpd.json`
- `knip.json`
- `apps/web/vite.config.ts`
- `compose.services.yaml`
- `pnpm-workspace.yaml`
- `services/api/package.json`
- `pnpm-lock.yaml`
- `services/api/.env.example`
- `services/api/src/corpus/config.ts` (new)
- `services/api/test/corpus-config.test.ts` (new)
- `Taskfile.yml` (optional `corpus:sync-soren` convenience task for local dev machines)

## Implementation Steps

### 1. Wire `/data/` exclusions across Git and static analysis tools

1. **`.gitignore`:** Add `/data/` under a `# Local theological corpus & catalogue (never committed)` heading.
2. **`biome.json`:** Add `"!**/data"` to `files.includes` so `pnpm check:lint` skips the 7,600+ `.json` sidecar and reference files inside `data/corpus/`.
3. **`.jscpd.json`:** Add `"data/**"` to `ignore`.
4. **`knip.json`:** Add `"data/**"` to top-level `ignore`.
5. **`apps/web/vite.config.ts`:** Add `server: { watch: { ignored: ["**/data/**"] } }` (merging cleanly with existing Vite config) so local file watchers never traverse `data/`.

### 2. Tune ParadeDB (`db`) in `compose.services.yaml`

Update the `db` service (`paradedb/paradedb:0.28.2`) in `compose.services.yaml` to prevent `/dev/shm` parallel-worker errors (Docker defaults to 64 MB) and unbounded host RAM allocation during bulk BM25 and `pgvector` indexing:

- Set `shm_size: 1g` and `mem_limit: 8g`.
- Override Postgres flags via `command`:
  `["postgres", "-c", "shared_buffers=1GB", "-c", "effective_cache_size=4GB", "-c", "maintenance_work_mem=1GB", "-c", "work_mem=32MB"]`
- Keep the existing `pg_isready -U tuke -d tuke` healthcheck, ports, credentials, and `db_data` volume unchanged so `task verify:e2e` and GitHub Actions `ubuntu-latest` runners (which have ~16 GB RAM) start cleanly.

### 3. Add `htmlparser2` and `smol-toml` to the strict pnpm catalog

Check latest package metadata and types in `node_modules` after installing:

- In `pnpm-workspace.yaml` under `catalog:`, add:
  - `htmlparser2: 12.0.0` (parses both ThML XML via `xmlMode: true` and Bible Gateway / Sefaria / Pseudepigrapha HTML via `xmlMode: false`, returning `domhandler` nodes)
  - `smol-toml: 1.9.1` (zero-dependency TOML 1.0 parser for `data/catalogue/*.toml` and `data/eval/queries.toml`)
- In `services/api/package.json` under `dependencies`, add `"htmlparser2": "catalog:"` and `"smol-toml": "catalog:"`.
- Run `pnpm install` to update `pnpm-lock.yaml`.

### 4. Add `CorpusConfig` (`services/api/src/corpus/config.ts`)

- Resolve the default repo-root `data/` path relative to `import.meta.url` (`fileURLToPath(new URL("../../../../data", import.meta.url))`), never `process.cwd()`.
- Define `CorpusConfig` (`Context.Service<CorpusConfig, CorpusConfigShape>()("tuke/api/CorpusConfig")`) reading `Config.String("CORPUS_DATA_DIR")` with fallback to the default `data/` path, deriving subpaths `{ dataDir, corpusDir, catalogueDir, evalDir }` and an effectful `inspectAvailability` check (`node:fs/promises` `stat`) reporting `{ exists: boolean, corpusExists: boolean, catalogueExists: boolean }` without ever failing when `data/` is absent (clean-room CI).
- Document `CORPUS_DATA_DIR` in `services/api/.env.example`.
- Add an optional `corpus:copy-from-soren` task in `Taskfile.yml` (guarded with `test -d ../soren/corpus`) that copies `../soren/corpus` → `data/corpus`, `../soren/data/catalogue` → `data/catalogue`, and `../soren/data/eval` → `data/eval` using `rsync -a` (or `cp -a`), and run it locally once exclusions are active.

### 5. Write Docker-free unit tests (`services/api/test/corpus-config.test.ts`)

- Verify `CorpusConfig.layerFromEnv` honors `CORPUS_DATA_DIR` overrides via `ConfigProvider.fromMap`, falls back to repo-root `data/` when unset, trims trailing slashes, and reports `{ exists: false, corpusExists: false, catalogueExists: false }` cleanly when pointed at a non-existent temp path as well as `{ exists: true, ... }` against a `mkdtempSync` directory containing `corpus/` and `catalogue/`.
- Export `CorpusConfig` from a consumed test/module entry (or wire into `SystemApiHandlers` / `routes.ts` log debug on startup if needed so `knip` reports zero unused files/exports).

## Verification & Acceptance Criteria

- After copying `~/Projects/soren/corpus` and `~/Projects/soren/data/{catalogue,eval}` into `/home/mothew/Projects/tuke/data/`, `git status -s` shows **zero** files under `data/`.
- `pnpm code-check` (`biome`, `check:arch`, `tsc`, `knip`, `jscpd`, Vitest) completes fast without scanning `data/`.
- `task verify` passes end-to-end (including diff coverage >= 90%/80%, Stryker diff mutations >= 80%, and Playwright E2E against the tuned ParadeDB container), followed by Stage 2a `walkthrough.json` and independent `verifier` `PASS` attestation.
