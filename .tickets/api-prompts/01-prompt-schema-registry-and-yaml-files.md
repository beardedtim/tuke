# Ticket 01: Prompt Schema, Type-Safe `PromptId`, YAML Assets & `PromptRegistry`

- **Epic:** [Declarative YAML Prompt Library & Type-Safe Runtime Composer (`PLAN.md`)](./PLAN.md)
- **Depends on:** None
- **Unlocks:** [`02-prompt-composer-and-renderer.md`](./02-prompt-composer-and-renderer.md)

## Goal

Establish the `services/api/prompts/` directory, add `yaml` to the pnpm catalog, define the Effect v4 `PromptTemplateSchema` and type-safe `PromptId` registry, commit the initial YAML prompt files plus `prompt.schema.json`, and implement `PromptRegistry` (`layerFromDir` and `layerMemory`) with strict startup validation and Docker-free Vitest coverage.

## Files in Scope

- `pnpm-workspace.yaml` (add `yaml: 2.9.1` to `catalog:`)
- `services/api/package.json` (add `"yaml": "catalog:"` to `dependencies`)
- `pnpm-lock.yaml` (updated via `pnpm install`)
- `services/api/prompts/prompt.schema.json` (new — generated from `PromptTemplateSchema`)
- `services/api/prompts/identity.yaml` (new)
- `services/api/prompts/workspace-notes.yaml` (new)
- `services/api/prompts/active-note.yaml` (new)
- `services/api/prompts/concise-followup.yaml` (new)
- `services/api/src/prompts/ids.ts` (new)
- `services/api/src/prompts/schema.ts` (new)
- `services/api/src/prompts/errors.ts` (new)
- `services/api/src/prompts/registry.ts` (new)
- `services/api/test/prompt-registry.test.ts` (new)

## Implementation Steps

### 1. Add `yaml` dependency via pnpm catalog

- In `pnpm-workspace.yaml`, add `yaml: 2.9.1` under `catalog:` (note: published `2026-09-11`, well past `minimumReleaseAge: 10080`).
- In `services/api/package.json`, add `"yaml": "catalog:"` under `dependencies`.
- Run `pnpm install` to update `pnpm-lock.yaml`.

### 2. Define type-safe `PromptId` (`services/api/src/prompts/ids.ts`)

Keep extending the prompt library to a single line:

```ts
export const PROMPT_IDS = [
  "identity",
  "workspace-notes",
  "active-note",
  "concise-followup",
] as const;

export type PromptId = (typeof PROMPT_IDS)[number];
```

- Convention: each `PromptId` maps 1:1 to `services/api/prompts/<id>.yaml` (supports nested paths such as `"sessions/active-note"` → `services/api/prompts/sessions/active-note.yaml` in the future).
- Export a helper `promptIdToRelativePath(id: PromptId): string` returning `` `${id}.yaml` ``.

### 3. Define `PromptTemplateSchema` (`services/api/src/prompts/schema.ts`)

Define the structured YAML schema using Effect v4 `Schema`:

- `ToolNameSchema = Schema.Literals(["upsert_study_note"])` and `export type ToolName = typeof ToolNameSchema.Type;`
- `PromptIdSchema = Schema.Literals(PROMPT_IDS)`
- `PromptVarSpecSchema = Schema.Struct({ required: Schema.optional(Schema.Boolean), default: Schema.optional(Schema.String) })`
- `PromptExampleSchema = Schema.Struct({ input: Schema.String, output: Schema.String })`
- `PromptTemplateSchema = Schema.Struct({`
  - `id: PromptIdSchema`
  - `title: Schema.optional(Schema.String)`
  - `body: Schema.String`
  - `rules: Schema.optional(Schema.Array(Schema.String))`
  - `constraints: Schema.optional(Schema.Array(Schema.String))`
  - `examples: Schema.optional(Schema.Array(PromptExampleSchema))`
  - `tools: Schema.optional(Schema.Array(ToolNameSchema))`
  - `vars: Schema.optional(Schema.Record(Schema.String, PromptVarSpecSchema))`
    `})`
- Export `export type PromptTemplate = typeof PromptTemplateSchema.Type;`
- Export `extractTemplateVariables(text: string): ReadonlySet<string>` that scans `{{varName}}` placeholders (`\{\{([a-zA-Z0-9_]+)\}\}/gu`) across `title`, `body`, `rules`, `constraints`, and `examples`.
- Export `generatePromptJsonSchema(): Record<string, unknown>` using Effect v4's `Schema.toJsonSchemaDocument(PromptTemplateSchema)` so both `prompt.schema.json` and the drift test share the exact same generator.

### 4. Define typed errors (`services/api/src/prompts/errors.ts`)

Never `throw` in `services/api/src/**`. Model failures with `Schema.TaggedError`:

- `PromptLoadError`: `{ readonly message: string; readonly filePath?: string }`
- `PromptComposeError`: `{ readonly message: string; readonly promptId?: string }` (will also be used by Ticket `02`; if `knip` flags an unused export in Ticket `01`, introduce `PromptComposeError` in Ticket `02` instead — check `pnpm check:unused`!).

### 5. Commit initial YAML prompt files & `prompt.schema.json`

Create `services/api/prompts/`:

1. **`prompt.schema.json`**: Generated from `generatePromptJsonSchema()` (formatted JSON).
2. **`identity.yaml`**:
   - `# yaml-language-server: $schema=./prompt.schema.json`
   - `id: identity`, `title: Role & Mission`
   - `body`: `"You are tuke, a personal assistant helping the user grow as a disciple of Jesus."`
   - `rules`: clear, thoughtful, practical; ground encouragement in Scripture without being preachy; favor one concrete next step over long lectures.
3. **`workspace-notes.yaml`**:
   - `# yaml-language-server: $schema=./prompt.schema.json`
   - `id: workspace-notes`, `title: Workspace Study Notes`
   - `tools: [upsert_study_note]`
   - `body`: instructions to call `upsert_study_note` whenever opening or updating a study note in the workspace.
   - `rules`: concise title starting with `"Study Note: "`, clean HTML body with headings such as `Key Observations` and `Practice & Prayer`, lists, paragraphs, and a short prayer blockquote.
4. **`active-note.yaml`**:
   - `# yaml-language-server: $schema=./prompt.schema.json`
   - `id: active-note`, `title: Active Workspace Note`
   - `vars: { noteTitle: { required: true }, notePreview: { required: true } }`
   - `body`: references `{{noteTitle}}` and `{{notePreview}}`, instructing the assistant to preserve the user's existing structure and build on it unless asked for a fresh note.
5. **`concise-followup.yaml`**:
   - `# yaml-language-server: $schema=./prompt.schema.json`
   - `id: concise-followup`, `title: Conversation Pacing`
   - `body`: guidance for longer conversations to stay concise and synthesize prior points rather than repeating them.

YAML files must contain **zero** `when`/conditional logic.

### 6. Implement `PromptRegistry` (`services/api/src/prompts/registry.ts`)

```ts
export interface PromptRegistryService {
  readonly get: (id: PromptId) => Effect.Effect<PromptTemplate>;
  readonly all: () => Effect.Effect<ReadonlyArray<PromptTemplate>>;
}
```

Implement `export class PromptRegistry extends Context.Service<PromptRegistry, PromptRegistryService>()("tuke/api/PromptRegistry")`:

- `static readonly defaultDir = fileURLToPath(new URL("../../prompts", import.meta.url));`
- `static layerFromDir(dirPath: string): Layer.Layer<PromptRegistry, PromptLoadError>`:
  1. Recursively walk `dirPath` for `*.yaml` files (using `node:fs/promises` wrapped in `Effect.tryPromise` mapping errors to `PromptLoadError`).
  2. Parse each file with `yaml`'s `parse` inside `Effect.try` (mapping YAML syntax errors to `PromptLoadError` with `filePath`).
  3. Decode each parsed object with `Schema.decodeUnknownEffect(PromptTemplateSchema)` (mapping `SchemaError` to `PromptLoadError` with `filePath`).
  4. Enforce **strict integrity invariants** on load:
     - **Path/ID match:** each file's `id` must match its relative path without `.yaml` (normalized with `/`).
     - **Bijection with `PROMPT_IDS`:** fail with `PromptLoadError` if any `PROMPT_IDS` entry is missing on disk, or if any `.yaml` file on disk is unregistered (not in `PROMPT_IDS`).
     - **Variable declaration check:** every `{{varName}}` placeholder found by `extractTemplateVariables` in a template must be declared in that template's `vars` map (fail with `PromptLoadError` if undeclared).
  5. Store templates in an immutable `ReadonlyMap<PromptId, PromptTemplate>` and return `PromptRegistry.of({ get, all })`.
- `static layerFromDefaultDir(): Layer.Layer<PromptRegistry, PromptLoadError>` — delegates to `PromptRegistry.layerFromDir(PromptRegistry.defaultDir)`.
- `static layerMemory(templates: ReadonlyArray<PromptTemplate>): Layer.Layer<PromptRegistry, PromptLoadError>`:
  - Validates that every `PromptId` in `PROMPT_IDS` is present (or allow a partial map if you prefer `get` to return `Effect<PromptTemplate, PromptLoadError>` — **choose one consistently!** Recommended: `layerMemory` accepts `Partial<Record<PromptId, PromptTemplate>>` or `ReadonlyArray<PromptTemplate>` and `get(id)` returns `Effect.Effect<PromptTemplate, PromptLoadError>` if missing, while `layerFromDir` guarantees all `PROMPT_IDS` exist on boot so runtime calls never miss).

## Unit & Seam Tests (`services/api/test/prompt-registry.test.ts`)

Write Docker-free `@effect/vitest` tests covering:

1. **Default directory smoke test:** `PromptRegistry.layerFromDefaultDir()` loads all `PROMPT_IDS` cleanly, `all()` returns every committed prompt, and `get("identity")` / `get("workspace-notes")` / `get("active-note")` / `get("concise-followup")` return decoded templates with expected fields.
2. **JSON Schema drift test:** `JSON.parse(readFileSync("services/api/prompts/prompt.schema.json", "utf8"))` deeply equals `generatePromptJsonSchema()` so `prompt.schema.json` never goes stale.
3. **Failure paths (falsifiable `Effect.flip` assertions using temp dirs via `mkdtempSync` + `rmSync` cleanup):**
   - Missing directory → `PromptLoadError`.
   - Invalid YAML syntax → `PromptLoadError` with `filePath`.
   - Schema violation (e.g. missing `body`, unknown `tools` entry, unknown `id`) → `PromptLoadError`.
   - ID/filename mismatch (`identity.yaml` declaring `id: active-note`) → `PromptLoadError`.
   - Missing registered `PromptId` on disk → `PromptLoadError`.
   - Unregistered extra `.yaml` file on disk → `PromptLoadError`.
   - Undeclared `{{foo}}` variable in `body` or `rules` → `PromptLoadError`.
4. **`layerMemory` test:** Loads in-memory templates without filesystem access and fails with `PromptLoadError` when requesting a missing ID.

## Verification & Acceptance Checks

1. Run `task check:files -- services/api/src/prompts/ids.ts services/api/src/prompts/schema.ts services/api/src/prompts/errors.ts services/api/src/prompts/registry.ts`.
2. Run `pnpm code-check` and confirm lint, architecture rules (`check:arch`), typecheck, `knip`, `jscpd` (0% clones), and Vitest all pass.
3. Follow the shared Definition of Done in [`PLAN.md`](./PLAN.md) (`tuke-verify` skill → `task verify` → `verifier` subagent).
