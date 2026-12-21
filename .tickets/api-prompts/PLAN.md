# Epic: Declarative YAML Prompt Library & Type-Safe Runtime Composer (`services/api`)

> **Status: Completed.** All tickets (`01`–`03`) are implemented and verified on `feat/api-prompts`. Declarative YAML prompt assets live in `services/api/prompts/*.yaml` (validated by `services/api/prompts/prompt.schema.json` and `PromptTemplateSchema`), `PromptRegistry` loads and enforces 1:1 bijection with `PROMPT_IDS` on startup, `composePrompt` renders structured Markdown and collects declared tools, and `buildAssistantPrompt` wires runtime composition + `tuke.prompt.ids` OTel span attribution into `together-assistant.ts`. To add a new prompt, create `services/api/prompts/<id>.yaml` and add `"<id>"` to `PROMPT_IDS` in `services/api/src/prompts/ids.ts`.

## Context & Goal

`services/api/src/sessions/together-assistant.ts` currently hardcodes the assistant's system prompt as a single inline string (`SYSTEM_PROMPT`) and unconditionally attaches `UPSERT_STUDY_NOTE_TOOL`. As `tuke` grows across discipleship workflows (workspace study notes, active-note editing, long-session follow-ups, theological research), we want:

1. **Declarative YAML prompt assets (`services/api/prompts/*.yaml`):** Pure content and structured metadata (`id`, `title`, `body`, `rules`, `constraints`, `examples`, `tools`, `vars`). YAML files **never** encode control flow, conditionals (`when`), or routing logic.
2. **A strict Effect v4 schema (`PromptTemplateSchema`) + generated JSON Schema (`prompt.schema.json`):** Validates every `.yaml` file at startup (fail-fast on syntax errors, unknown keys, undeclared `{{vars}}`, or duplicate IDs) and gives editors inline autocomplete/validation via `# yaml-language-server: $schema=...`.
3. **Type-safe `PromptId` with low-friction extensibility:** A single `PROMPT_IDS` `as const` tuple in `services/api/src/prompts/ids.ts` drives the `PromptId` union type and maps 1:1 to `services/api/prompts/<id>.yaml` (supporting nested paths like `sessions/active-note` as the library grows). Both startup loading and unit tests enforce a strict bijection between `PROMPT_IDS` and `.yaml` files on disk so they can never drift.
4. **TypeScript compose functions (`services/api/src/prompts/compose.ts`):** All "when and how" decisions live in plain TypeScript (`usePrompt`, `includeWhen`, `rawSection`, `composePrompt`). Custom rendering logic turns the YAML schema's structured fields (`title`, `body`, `rules`, `constraints`, `examples`) into a consistent system prompt string, validates/interpolates `vars`, deduplicates declared `tools`, and records `promptIds` for OpenTelemetry tracing.

```text
services/api/prompts/*.yaml
  │  (loaded & Schema-validated on boot via PromptRegistry.layerFromDir)
  ▼
PromptRegistry (Effect Context.Service)
  │  get(id: PromptId) -> PromptTemplate
  ▼
services/api/src/sessions/assistant-prompt.ts
  │  buildAssistantPrompt(input) using composePrompt / usePrompt / includeWhen
  ▼
ComposedPrompt { systemPrompt, tools, promptIds }
  │
  ▼
services/api/src/sessions/together-assistant.ts (layerTogether)
  └─ POST /v1/chat/completions + OTel span attribute `tuke.prompt.ids`
```

---

## Ticket Index & Execution Order

Execute and verify these tickets sequentially (`01 → 02 → 03`) so `task verify` passes cleanly after every step:

| Order | Ticket                                                                                             | Summary                                                                                                                                                                                                                                                                                             | Primary Surface                                                                                                                                                                        |
| :---: | :------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | [`01-prompt-schema-registry-and-yaml-files.md`](./01-prompt-schema-registry-and-yaml-files.md)     | Add `yaml` to the pnpm catalog, define `PromptId` + `PromptTemplateSchema` + `PromptRegistry` (`layerFromDir` & `layerMemory`), commit the initial `services/api/prompts/*.yaml` files and `prompt.schema.json`, and add Docker-free Vitest tests (including bijection & JSON-schema drift checks). | `pnpm-workspace.yaml`, `services/api/package.json`, `services/api/prompts/**`, `services/api/src/prompts/{ids,schema,errors,registry}.ts`, `services/api/test/prompt-registry.test.ts` |
| **2** | [`02-prompt-composer-and-renderer.md`](./02-prompt-composer-and-renderer.md)                       | Implement `usePrompt`, `includeWhen`, `rawSection`, `composePrompt`, structured template rendering (`title`, `body`, `rules`, `constraints`, `examples`), variable validation/interpolation, and tool deduplication with full branch & mutation test coverage.                                      | `services/api/src/prompts/compose.ts`, `services/api/test/prompt-compose.test.ts`                                                                                                      |
| **3** | [`03-wire-assistant-prompt-and-observability.md`](./03-wire-assistant-prompt-and-observability.md) | Add `buildAssistantPrompt(input)` in `services/api/src/sessions/assistant-prompt.ts`, replace hardcoded `SYSTEM_PROMPT` in `together-assistant.ts`, wire `PromptRegistry` into `routes.ts`, attach `tuke.prompt.ids` to OTel spans, and update `together-assistant.test.ts`.                        | `services/api/src/sessions/{assistant-prompt,together-assistant}.ts`, `services/api/src/routes.ts`, `services/api/test/together-assistant.test.ts`                                     |

---

## Shared Guardrails for Every Agent Implementing a Ticket

Before starting any ticket in this folder, read `AGENTS.md`, `.docs/ARCHITECTURE.md`, `.docs/VERIFICATION.md`, and `node_modules/.pnpm/effect@4.2.1/node_modules/effect/AGENTS.md`:

1. **Effect v4 (`4.2.1`) conventions:**
   - Use `Context.Service<Self, Shape>()("tuke/api/...")` (not v3 `Context.Tag`).
   - Use `Schema.Literals([...])`, `Schema.Struct`, `Schema.Record`, `Schema.TaggedError`, `Schema.decodeUnknownEffect`, and `Schema.toJsonSchemaDocument`. Inspect `.d.ts` files in `node_modules/.pnpm/effect@4.2.1/node_modules/effect/dist/` before writing imports if unsure.
2. **Strict pnpm catalog (`pnpm-workspace.yaml`):**
   - `catalogMode: strict` is enabled. Only Ticket `01` adds a dependency (`yaml: 2.9.1` in `pnpm-workspace.yaml` catalog, referenced as `"yaml": "catalog:"` in `services/api/package.json`). Do not add any other packages.
3. **Architecture & Effect error-channel rules (`pnpm check:arch`):**
   - `scripts/check-architecture.mjs` bans `throw` statements inside `services/*/src/**`. Model all expected failures (`PromptLoadError`, `PromptComposeError`) with `Schema.TaggedError` in the Effect error channel (`E`).
   - Keep all prompt modules inside `services/api/src/prompts/` — do **not** create a new workspace package under `packages/`.
4. **Path resolution independent of `process.cwd()`:**
   - Resolve the default prompts directory via `fileURLToPath(new URL("../../prompts", import.meta.url))` so `services/api` finds `prompts/` whether started from repo root, `services/api/`, Docker (`/app`), or Playwright E2E.
5. **Zero-threshold `jscpd` (`pnpm check:dupes`) & `knip` (`pnpm check:unused`):**
   - Do not duplicate code blocks across files (`.jscpd.json` has `threshold: 0`, `minLines: 5`, `minTokens: 50`).
   - Export only symbols that are consumed by `services/api/src/**` or `services/api/test/**` so `knip` passes cleanly.
6. **Docker-free unit/coverage/mutation gates:**
   - `pnpm test`, `pnpm check:coverage` (≥ 90% statements, ≥ 80% branches on diff), and `pnpm check:mutations` (Stryker ≥ 80% killed on diff) run without Docker. Use `PromptRegistry.layerMemory(...)` for in-memory unit tests and temporary directories (`mkdtempSync`) only where testing `layerFromDir` filesystem error handling.
7. **No new suppressions:** Fix underlying lint/type/architecture issues rather than adding entries to `.suppressions.txt`.
8. **Definition of Done:** Load the `tuke-verify` skill and complete `.docs/VERIFICATION.md` (`task verify` + independent `verifier` subagent `PASS` attestation) before declaring a ticket complete or committing.
