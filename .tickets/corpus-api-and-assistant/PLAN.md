# Epic 3: Corpus HTTP API Contract, Workspace Reader Items & Multi-Step Assistant Research Loop

> **Status: Completed.** All tickets (`01`–`02`) are implemented and verified on `feat/corpus-api-and-assistant`.

- **Recommended Branch:** `feat/corpus-api-and-assistant`
- **Depends on:** [`../corpus-foundation/PLAN.md`](../corpus-foundation/PLAN.md) and [`../together-twin-embeddings/PLAN.md`](../together-twin-embeddings/PLAN.md)
- **Unlocks:** [`../corpus-ui/PLAN.md`](../corpus-ui/PLAN.md)

## Context & Goal

With `CorpusService` and hybrid search ready in `services/api`, this epic exposes corpus reading and searching across `tuke`'s two external seams:

1. **Shared Effect `HttpApi` wire contract (`@tuke/api-contract`):**
   - Adds `CorpusApi` (`/api/corpus/*`) for source discovery, author search, scoped faceted passage search (BM25 + hybrid RRF + `alsoIn` edition grouping), single-passage retrieval, deterministic OSIS Scripture chapter/range reading (with parallel translations, OpenBible cross-references, and reverse `<scripRef>` classic citations), browseable work listings, hierarchical TOC outlines, and full-section reading.
   - Extends `WorkspaceItem` (`packages/api-contract/index.ts`) from a single-member union (`WorkspaceNoteItem`) to `Schema.Union([WorkspaceNoteItem, WorkspaceCorpusItem])` (`kind: "note" | "corpus"`) and adds session workspace endpoints so both the user and the assistant can open Scripture chapters and treatise sections inside a session's right-hand Workspace Pane alongside editable study notes.
2. **Bounded multi-step assistant research tool loop (`services/api/src/sessions/together-assistant.ts` + declarative YAML prompts):**
   - Upgrades `together-assistant.ts` from its hardcoded 2-turn, single-tool (`upsert_study_note`) follow-up into a bounded multi-turn OpenAI tool-calling loop (`MAX_TOOL_ROUNDS = 5`, handling parallel tool calls in a single model turn and emitting human-readable `TurnStatusEvent` labels for each step).
   - Gives the assistant six structured tools (`search_passages`, `read_scripture`, `read_work_section`, `find_authors`, `open_corpus_item`, and `upsert_study_note`), declarative YAML prompts in `services/api/prompts/`, and deterministic `aimock` fixtures so `task dev:mock` and clean-room GitHub Actions CI (`task verify`) exercise the full research-to-workspace flow with zero external corpus files in Git.

```text
apps/web (ApiClient) ◀──HTTP / SSE──▶ @tuke/api-contract (SessionsApi + CorpusApi)
                                                │
                                                ▼
                                    services/api (Routes)
                                      ├── CorpusApiHandlers ─────────▶ CorpusService (ParadeDB / Seeded Twin Fixture)
                                      └── SessionsApiHandlers
                                            └── AssistantEngine (bounded 5-round tool loop)
                                                  ├── search_passages / read_scripture / read_work_section / find_authors
                                                  ├── open_corpus_item ──▶ workspace.opened SSE (WorkspaceCorpusItem)
                                                  └── upsert_study_note ──▶ workspace.opened / updated SSE (WorkspaceNoteItem)
```

---

## Ticket Index & Execution Order

Execute and verify these tickets sequentially (`01 → 02`) so `task verify` passes cleanly after every step:

| Order | Ticket                                                                                                         | Summary                                                                                                                                                                                                                                                                                                                   | Primary Surface                                                                                                                              |
| :---: | :------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | [`01-corpus-http-api-contract-and-handlers.md`](./01-corpus-http-api-contract-and-handlers.md)                 | Define `CorpusApi` schemas/endpoints and `WorkspaceCorpusItem` in `@tuke/api-contract`; implement `CorpusApiHandlers`, session corpus-item persistence, and clean-room synthetic E2E corpus seeding in `services/api` (plus transient ignores in `apps/web` / `packages/*` if needed to keep builds green before Epic 4). | `packages/api-contract/**`, `services/api/src/corpus/handlers.ts`, `services/api/src/sessions/**`, `apps/web/src/**`                         |
| **2** | [`02-multi-turn-assistant-corpus-tools-and-prompts.md`](./02-multi-turn-assistant-corpus-tools-and-prompts.md) | Generalize `together-assistant.ts` to a bounded multi-turn tool loop supporting all 6 tools, add declarative YAML corpus prompts (`corpus-research.yaml`, `active-corpus-item.yaml`) + regenerated `prompt.schema.json`, and add `aimock` research fixtures.                                                              | `services/api/prompts/**`, `services/api/src/prompts/**`, `services/api/src/sessions/**`, `infra/aimock/fixtures/**`, `services/api/test/**` |

---

## Shared Guardrails for Every Agent Implementing a Ticket

1. **`@tuke/api-contract` purity:** `packages/api-contract` has a single entry (`index.ts`) and may import **only** `effect` (`effect`, `effect/http-api`). Never put Node modules, SQL types, or UI types in `@tuke/api-contract`.
2. **Exhaustive `WorkspaceItem` narrowing in `apps/web`:** When extending `WorkspaceItem` with `WorkspaceCorpusItem` in Ticket `01`, update existing `apps/web` workspace-note filters (`item.kind === "note"`) in the same ticket so `pnpm check:types` and existing session-note E2E tests stay 100% green before Epic 4 builds the full corpus reader UI.
3. **Clean-room CI readiness:** When `corpus_documents` is empty and `ASSISTANT_PROVIDER=twin` (or a miniature E2E seed layer is enabled), seed a small 10–15 passage public-domain corpus fixture (e.g., KJV/WEB Psalm 23 & John 3, Augustine _Confessions_ I.1, Anselm _Proslogium_ II, Pirkei Avot 1:14) so full-stack Playwright E2E and `task dev:mock` work out of the box on clean checkouts without `data/`.
4. **Prompt bijection & JSON schema drift:** Any change to `PROMPT_IDS` or `ToolNameSchema` must update `services/api/prompts/*.yaml` and regenerate `services/api/prompts/prompt.schema.json` via `generatePromptJsonSchema()` so `prompt-registry.test.ts` passes.
5. **Definition of Done:** Complete `tuke-verify` (`.docs/VERIFICATION.md`: `task verify` + `walkthrough.json` + separate-session `verifier` `PASS` attestation) before committing.
