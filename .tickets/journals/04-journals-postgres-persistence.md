# Ticket 04: `JournalRepository.layerPg` (ParadeDB / Postgres Adapter & Port Contract Suite)

- **Epic:** [Journals (`PLAN.md`)](./PLAN.md)
- **Depends on:** [`03-assistant-journal-lifecycle-tools.md`](./03-assistant-journal-lifecycle-tools.md)
- **Unlocks:** Durable ParadeDB/Postgres journal storage across API restarts while keeping `JournalRepository.layerMemory` as the fast hexagonal fake for unit/seam tests

## Goal

Implement `JournalRepository.layerPg` using `@effect/sql-pg` (`SqlClient.SqlClient`) and an idempotent SQL migration behind the existing `JournalRepository` Effect service port, prove behavioral equivalence between `JournalRepository.layerMemory` and `JournalRepository.layerPg` via a shared contract test suite, and wire `layerPg` into production `ApiRoutes` so journals survive server restarts.

## Files in Scope

- `services/api/src/journals/migrations.ts` (new)
- `services/api/src/journals/errors.ts` (new — `JournalDbError` `Schema.TaggedError` / `Data.TaggedError`)
- `services/api/src/journals/repository.ts` (add `JournalRepository.layerPg`)
- `services/api/src/routes.ts` & `services/api/src/main.ts` (run journal migrations on startup and wire `JournalRepository.layerPg` with clean seed fallback or config toggle when desired)
- `services/api/test/journals-pg.test.ts` (new — shared `JournalRepository` contract suite executed against both `layerMemory` and SQL-backed `layerPg`)
- `apps/web/e2e/full-stack.spec.ts`

## Implementation Steps

### 1. Idempotent Journal Schema Migration (`services/api/src/journals/migrations.ts`)

- Follow the transactional migration runner pattern in `services/api/src/corpus/migrations.ts`:
  - Track applied migrations in `app_schema_migrations` (or `journal_schema_migrations`).
  - Migration `0001_journals_core`:

    ```sql
    CREATE TABLE IF NOT EXISTS journals (
      id text PRIMARY KEY,
      title text NOT NULL,
      subtitle text,
      content_html text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS journals_updated_at_idx ON journals (updated_at DESC, id DESC);
    ```
  - Map any `SqlError` into a typed `JournalDbError` in the Effect error channel (zero `throw`).

### 2. Implement `JournalRepository.layerPg` (`services/api/src/journals/repository.ts`)

- Keep `JournalRepository.layerMemory` completely intact as the fast in-memory fake/mock `Layer` for unit and seam tests across `services/api/test/*`.
- Implement `JournalRepository.layerPg: Layer.Layer<JournalRepository, JournalDbError, SqlClient.SqlClient>`:
  - Run `runJournalMigrations` during layer construction (and optionally seed `seed-journals.json` on first boot when `journals` is empty in `dev` / `twin` mode so fresh checkouts and E2E start with rich sample journals).
  - Implement `list`, `get`, `create`, `update`, `remove`, and `nextIdentifier` (using crypto UUID / monotonic sequence IDs `jrn-<id>`) via parameterized `SqlClient` queries.
  - Decode database rows with Effect `Schema`, convert missing-row lookups/updates/deletes into `JournalNotFoundError`, and handle unexpected SQL failures cleanly without leaking untyped exceptions.

### 3. Shared Hexagonal Contract Test Suite & Wiring

- Build a shared `describeJournalRepositoryContract(name, makeLayer)` test suite in `services/api/test/journals-pg.test.ts` and execute it against **both**:
  1. `JournalRepository.layerMemory`
  2. `JournalRepository.layerPg` (backed by a mock/test `SqlClient` connection for unit error-path tests and against real ParadeDB Postgres when `DATABASE_URL` is reachable or in E2E)
- Verify identical normalization (`"Untitled journal"` fallback, `subtitle` trimming and `null` clearing, `updatedAt` ordering, `JournalNotFoundError` on `get`/`update`/`remove`).
- Wire `JournalRepository.layerPg` into `ApiRoutes` (`services/api/src/routes.ts`, falling back to `layerMemory` only when explicitly configured for pure in-memory test harnesses).
- Confirm full-stack Playwright E2E (`task verify:e2e`) passes end to end against real ParadeDB Postgres with clean Tempo distributed traces (`tuke-web → tuke-api` including `pg` SQL spans) and zero Loki error logs.

## Verification & Acceptance Criteria

- Both `JournalRepository.layerMemory` and `JournalRepository.layerPg` pass the shared port contract suite.
- `task verify` passes every gate (`code-check`, diff coverage >= 90% / >= 80%, Stryker diff mutations >= 80%, desktop + mobile Playwright E2E + LGTM telemetry), followed by Stage 2a `walkthrough.json` and independent `verifier` `PASS` attestation.
