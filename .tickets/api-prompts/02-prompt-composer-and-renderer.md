# Ticket 02: Prompt Composer & Structured Template Renderer

- **Epic:** [Declarative YAML Prompt Library & Type-Safe Runtime Composer (`PLAN.md`)](./PLAN.md)
- **Depends on:** [`01-prompt-schema-registry-and-yaml-files.md`](./01-prompt-schema-registry-and-yaml-files.md)
- **Unlocks:** [`03-wire-assistant-prompt-and-observability.md`](./03-wire-assistant-prompt-and-observability.md)

## Goal

Build the TypeScript composition primitives (`usePrompt`, `includeWhen`, `rawSection`, `composePrompt`) and structured YAML renderer in `services/api/src/prompts/compose.ts` so application code decides _when_ and _how_ prompts are combined while the YAML schema drives consistent formatting, variable interpolation, and tool collection.

## Files in Scope

- `services/api/src/prompts/errors.ts` (add `PromptComposeError` if not already added in Ticket 01)
- `services/api/src/prompts/compose.ts` (new)
- `services/api/test/prompt-compose.test.ts` (new)

## Implementation Steps

### 1. Define `PromptComposeError` (`services/api/src/prompts/errors.ts`)

Add `Schema.TaggedError` (if not already present):

- `PromptComposeError`: `{ readonly message: string; readonly promptId?: string }`

### 2. Define composition primitives (`services/api/src/prompts/compose.ts`)

Keep the API small, ergonomic, and 100% type-safe on `PromptId`:

```ts
export type PromptPart =
  | {
      readonly _tag: "Template";
      readonly id: PromptId;
      readonly vars?: Readonly<Record<string, string>>;
    }
  | {
      readonly _tag: "Raw";
      readonly title?: string;
      readonly content: string;
    };

export interface ComposedPrompt {
  readonly systemPrompt: string;
  readonly tools: ReadonlyArray<ToolName>;
  readonly promptIds: ReadonlyArray<PromptId>;
}
```

Export these helpers:

- `usePrompt(id: PromptId, vars?: Readonly<Record<string, string>>): PromptPart`
  - Creates a `{ _tag: "Template", id, ...(vars ? { vars } : {}) }` part. Calling `usePrompt("nonexistent")` must be a TypeScript compile error.
- `rawSection(content: string, title?: string): PromptPart`
  - Creates a `{ _tag: "Raw", content, ...(title ? { title } : {}) }` part for dynamic runtime sections that don't belong in static YAML.
- `includeWhen(condition: boolean, part: PromptPart | (() => PromptPart)): PromptPart | undefined`
  - Returns `undefined` when `condition` is `false` (and does **not** invoke the lazy factory `() => PromptPart`), or returns the resolved `PromptPart` when `true`.

### 3. Implement variable resolution & structured rendering (`services/api/src/prompts/compose.ts`)

Implement `renderPromptTemplate(template: PromptTemplate, providedVars?: Readonly<Record<string, string>>): Effect.Effect<string, PromptComposeError>`:

1. **Variable resolution & validation:**
   - For each `[key, spec]` in `Object.entries(template.vars ?? {})`:
     - Use `providedVars?.[key]` if defined; otherwise fall back to `spec.default`.
     - If still `undefined` and `spec.required === true`, fail with `new PromptComposeError({ promptId: template.id, message: ... })`.
   - Reject unknown provided vars? Check: if `providedVars` includes a key not declared in `template.vars`, fail with `PromptComposeError` so caller typos fail loudly instead of silently being ignored.
   - Interpolate `{{varName}}` across `title`, `body`, `rules`, `constraints`, and `examples` (`input` and `output`). Replace unresolved optional placeholders with `""` only when the var is declared optional with no default (otherwise already validated above).
2. **Structured Markdown rendering driven by the YAML schema:**
   - Trim trailing whitespace on `body`.
   - Build section blocks in a deterministic order:
     - If `title` is present and non-empty: `## ${title}`
     - `${body}`
     - If `rules` is present and non-empty:

       ```markdown
       ### Rules
       - <rule 1>
       - <rule 2>
       ```
     - If `constraints` is present and non-empty:

       ```markdown
       ### Constraints
       - <constraint 1>
       ```
     - If `examples` is present and non-empty:

       ```markdown
       ### Examples
       Input: <example.input>
       Output: <example.output>
       ```

       (separate multiple examples with a blank line).
   - Join non-empty blocks within a template with `"\n\n"`.

### 4. Implement `composePrompt` (`services/api/src/prompts/compose.ts`)

```ts
export function composePrompt(
  registry: PromptRegistryService,
  parts: ReadonlyArray<PromptPart | undefined | false | null>,
): Effect.Effect<ComposedPrompt, PromptComposeError | PromptLoadError>;
```

- Iterate over `parts` in order, skipping `undefined`, `false`, and `null`.
- For `_tag === "Raw"`:
  - Skip if `content.trim().length === 0`.
  - Format as `title ? "## " + title + "\n\n" + content.trim() : content.trim()`.
- For `_tag === "Template"`:
  - Fetch `template = yield* registry.get(part.id)`.
  - Render via `renderPromptTemplate(template, part.vars)`.
  - Append `template.id` to `promptIds`.
  - Add each tool in `template.tools ?? []` to a `Set<ToolName>` (preserving first-seen order and deduplicating).
- Join all rendered sections with `"\n\n"` into `systemPrompt`.
- Return `{ systemPrompt, tools: Array.from(tools), promptIds }`.

## Unit & Seam Tests (`services/api/test/prompt-compose.test.ts`)

Write thorough Docker-free `@effect/vitest` tests using `PromptRegistry.layerMemory(...)` (aiming for ≥ 95% branch coverage and ≥ 85% Stryker mutation score on `compose.ts`):

1. **Structured rendering:**
   - Template with only `body` (no `title`, `rules`, `constraints`, `examples`).
   - Template with all fields (`title`, `body`, `rules`, `constraints`, multiple `examples`) renders exact expected Markdown sections and blank-line spacing.
   - Empty arrays (`rules: []`, `constraints: []`, `examples: []`) do not emit empty headings.
2. **Variable interpolation & validation:**
   - Required var provided → interpolated in `title`, `body`, `rules`, `constraints`, and `examples`.
   - Required var missing → fails with `PromptComposeError` naming `promptId` and variable.
   - Optional var with `default` → uses default when omitted, uses provided value when supplied.
   - Optional var without `default` → renders cleanly as `""` when omitted.
   - Undeclared extra var passed in `providedVars` → fails with `PromptComposeError`.
3. **Composition helpers & ordering:**
   - `composePrompt` preserves part order, skips `undefined` / `false` / `null`, deduplicates `tools` across multiple templates, and collects `promptIds` in order.
   - `includeWhen(false, factory)` does **not** execute `factory` (assert with a counter/flag) and returns `undefined`.
   - `includeWhen(true, factory)` executes `factory` and includes the part; also works with a direct `PromptPart` value.
   - `rawSection` renders with and without `title`, and skips whitespace-only content.
4. **Error propagation:**
   - Missing prompt in `PromptRegistry` propagates `PromptLoadError`.

## Verification & Acceptance Checks

1. Run `task check:files -- services/api/src/prompts/compose.ts services/api/src/prompts/errors.ts`.
2. Run `pnpm code-check` and confirm lint, `check:arch`, typecheck, `knip`, `jscpd`, and Vitest pass.
3. Follow the shared Definition of Done in [`PLAN.md`](./PLAN.md) (`tuke-verify` skill → `task verify` → `verifier` subagent).
