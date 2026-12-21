# Ticket 01: `CorpusApi` Wire Contract, `WorkspaceCorpusItem` Union & HTTP Handlers

- **Epic:** [Corpus HTTP API Contract & Multi-Step Assistant (`PLAN.md`)](./PLAN.md)
- **Depends on:** [`../corpus-foundation/PLAN.md`](../corpus-foundation/PLAN.md) and [`../together-twin-embeddings/PLAN.md`](../together-twin-embeddings/PLAN.md)
- **Unlocks:** [`02-multi-turn-assistant-corpus-tools-and-prompts.md`](./02-multi-turn-assistant-corpus-tools-and-prompts.md) and [`../corpus-ui/PLAN.md`](../corpus-ui/PLAN.md)

## Goal

Define the typed `CorpusApi` HTTP contract and `WorkspaceCorpusItem` union member in `@tuke/api-contract`, wire `CorpusApiHandlers` and session corpus-item management in `services/api`, update `apps/web` `WorkspaceItem` narrowing so existing builds stay green, and provide a tiny public-domain seed fixture when running in `twin` mode against an empty database so clean-room CI is self-contained.

## Files in Scope

- `packages/api-contract/index.ts`
- `packages/api-contract/api-contract.test.ts`
- `services/api/src/corpus/handlers.ts` (new)
- `services/api/src/corpus/seed-public-domain.ts` (new — tiny public-domain seed used only when `ASSISTANT_PROVIDER=twin` and DB has 0 documents)
- `services/api/src/sessions/repository.ts` (support `WorkspaceCorpusItem` in `workspaceItems`, `openCorpusItem`, `deleteWorkspaceItem`)
- `services/api/src/sessions/handlers.ts` (add `openCorpusItem` handler + `OpenCorpusItem` assistant step mapping to `workspace.opened` / `workspace.updated`)
- `services/api/src/routes.ts` (mount `CorpusApiHandlers` on `Api`)
- `apps/web/src/screens/sessions-desk/SessionsDeskScreen.tsx` (narrow `workspaceItems` with `item.kind === "note"` until Epic 4 renders `kind === "corpus"`)
- `services/api/test/corpus-routes.test.ts` (new)
- `services/api/test/sessions.test.ts` (extend for `WorkspaceCorpusItem`)

## Implementation Steps

### 1. Extend `@tuke/api-contract` (`packages/api-contract/index.ts`)

1. **`WorkspaceCorpusTarget` & `WorkspaceCorpusItem`:**
   - `WorkspaceScriptureTarget = Schema.Struct({ kind: Schema.Literal("scripture"), ref: Schema.String, translation: Schema.optionalKey(Schema.String) })`
   - `WorkspaceWorkUnitTarget = Schema.Struct({ kind: Schema.Literal("work-unit"), source: Schema.Literals(["ccel", "sefaria", "pseudepigrapha"]), workId: Schema.String, unitKey: Schema.String, highlightPassageId: Schema.optionalKey(Schema.String) })`
   - `WorkspaceCorpusItem = Schema.Struct({ kind: Schema.Literal("corpus"), id: Schema.String, title: Schema.String, subtitle: Schema.String, target: Schema.Union([WorkspaceScriptureTarget, WorkspaceWorkUnitTarget]), updatedAt: Schema.String })`
   - Update `WorkspaceItem = Schema.Union([WorkspaceNoteItem, WorkspaceCorpusItem])`.
   - Add `OpenCorpusWorkspacePayload = Schema.Struct({ title: Schema.String, subtitle: Schema.optionalKey(Schema.String), target: Schema.Union([WorkspaceScriptureTarget, WorkspaceWorkUnitTarget]) })` and `HttpApiEndpoint.post("openCorpusItem", "/sessions/:sessionId/corpus-items", ...)` on `SessionsApi`.
2. **`CorpusApi` (`HttpApiGroup.make("corpus").prefix("/api/corpus")`):**
   - `GET /sources` → `CorpusOverviewResponse` (`indexed`, `totalPassages`, `sources` with filter declarations & fixed facet values)
   - `GET /authors` → `CorpusAuthorsResponse` (urlParams: `name?`, `source?`, `era?`, `tradition?`, `limit?`)
   - `POST /search` → `CorpusSearchResponse` (`total`, `nextCursor`, `retrievalUsed`, `hits` with `alsoIn`, per-source `facets`; errors: `InvalidCorpusQueryError` `400`, `CorpusNotIndexedError` `503`)
   - `GET /passages/:passageId` → `CorpusPassageDetail` (`400` invalid UUID, `404` `CorpusItemNotFoundError`)
   - `GET /scripture` → `ScriptureReadingResponse` (urlParams: `ref`, `translations?`; returns verses with `lines`, `heading`, `wordsOfJesus`, `footnotes`, `prevChapterRef`, `nextChapterRef`, OpenBible `crossReferences`, and `citingClassics` from `<scripRef>`; errors: `InvalidScriptureRefError` `400`, `CorpusItemNotFoundError` `404`)
   - `GET /works` → `CorpusWorkListResponse` (urlParams: `source?`, `author?`, `era?`, `tradition?`, `collection?`, `q?`, `cursor?`, `limit?`)
   - `GET /works/:source/:workId` → `CorpusWorkOutlineResponse` (work metadata + hierarchical `units` TOC nodes)
   - `GET /works/:source/:workId/units/:unitKey` → `CorpusWorkUnitResponse` (structured reading `blocks`, `footnotes`, `scripRefs`, `prevUnitKey`, `nextUnitKey`)
3. Add `.add(CorpusApi)` to `Api`.

### 2. Implement `CorpusApiHandlers` & session corpus-item persistence (`services/api`)

- Implement `CorpusApiHandlers = HttpApiBuilder.group(Api, "corpus", ...)` delegating to `CorpusService` and annotating OTel spans (`tuke.corpus.query`, `tuke.corpus.retrieval_used`, `tuke.corpus.hit_count`).
- Extend `SessionRepository` to store and deduplicate `WorkspaceCorpusItem` entries (if the user or assistant opens the same `target` again in a session, focus/update that existing item rather than creating duplicate tabs!).
- When `ASSISTANT_PROVIDER === "twin"` and `CorpusService.describeCorpus()` sees `totalPassages === 0`, automatically seed the miniature ~12-passage public-domain fixture (`seed-public-domain.ts`: KJV/WEB Psalm 23 & John 3:16–17, Augustine _Confessions_ I.1 with `<scripRef passage="Ps.23.1">`, Anselm _Proslogium_ II, Pirkei Avot 1:14, plus 3 cross-references) so offline `dev:mock` and CI E2E have real queryable passages without `data/` on disk.

### 3. Tests

- Test all `CorpusApi` schemas/codecs in `packages/api-contract/api-contract.test.ts`.
- Test every `CorpusApi` endpoint (200 happy paths + `400`/`404`/`503` typed error statuses) and `POST /api/sessions/:sessionId/corpus-items` deduplication in `services/api/test/corpus-routes.test.ts` using `CorpusService.layerMemory`.

## Verification & Acceptance Criteria

- `pnpm code-check` and `task verify` pass cleanly (existing session-note UI and E2E remain green with narrowed `item.kind === "note"`), followed by Stage 2a `walkthrough.json` and independent `verifier` `PASS` attestation.
