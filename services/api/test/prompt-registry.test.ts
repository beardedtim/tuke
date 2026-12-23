import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  PROMPT_IDS,
  type PromptId,
  promptIdToRelativePath,
} from "../src/prompts/ids.ts";
import { PromptRegistry } from "../src/prompts/registry.ts";
import {
  collectTemplateVariables,
  extractTemplateVariables,
  generatePromptJsonSchema,
  type PromptTemplate,
  type ToolName,
} from "../src/prompts/schema.ts";

const VALID_FILES: Record<PromptId, string> = {
  identity: "id: identity\ntitle: Role\nbody: Be helpful.\n",
  "workspace-notes":
    "id: workspace-notes\ntools:\n  - upsert_study_note\nbody: Use notes.\n",
  "corpus-research":
    "id: corpus-research\ntools:\n  - search_passages\n  - read_scripture\n  - read_work_section\n  - find_authors\n  - open_corpus_item\nbody: Ground answers in verified corpus passages.\n",
  "active-note":
    "id: active-note\nvars:\n  noteTitle:\n    required: true\nbody: Editing {{noteTitle}}.\n",
  "active-corpus-item":
    "id: active-corpus-item\nvars:\n  itemTitle:\n    required: true\n  itemSubtitle:\n    required: true\nbody: Reading {{itemTitle}} ({{itemSubtitle}}).\n",
  "concise-followup": "id: concise-followup\nbody: Stay concise.\n",
};

function withTempPromptDir<A, E>(
  files: Readonly<Record<string, string>>,
  use: (dir: string) => Effect.Effect<A, E>,
): Effect.Effect<A, E> {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const dir = mkdtempSync(join(tmpdir(), "tuke-prompts-test-"));
      for (const [relPath, content] of Object.entries(files)) {
        const fullPath = join(dir, relPath);
        const parent = fullPath.slice(0, fullPath.lastIndexOf("/"));
        mkdirSync(parent, { recursive: true });
        writeFileSync(fullPath, content, "utf8");
      }
      return dir;
    }),
    use,
    (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
  );
}

function validPromptFiles(
  overrides: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const id of PROMPT_IDS) {
    result[promptIdToRelativePath(id)] = VALID_FILES[id];
  }
  return { ...result, ...overrides };
}

function expectLoadFailure(
  files: Readonly<Record<string, string>>,
  expectedRelPath: string,
  expectedMessageSubstring: string,
) {
  return withTempPromptDir(files, (dir) =>
    Effect.gen(function* () {
      const error = yield* PromptRegistry.pipe(
        Effect.provide(PromptRegistry.layerFromDir(dir)),
        Effect.flip,
      );
      assert.strictEqual(error._tag, "PromptLoadError");
      assert.strictEqual(error.filePath, join(dir, expectedRelPath));
      assert.isTrue(
        error.message.includes(expectedMessageSubstring),
        `Expected "${error.message}" to include "${expectedMessageSubstring}"`,
      );
    }),
  );
}

describe("PromptRegistry", () => {
  it.effect(
    "loads all registered prompts from the default prompts directory",
    () =>
      Effect.gen(function* () {
        const registry = yield* PromptRegistry;
        const all = yield* registry.all();
        assert.deepStrictEqual(
          all.map((template) => template.id),
          [...PROMPT_IDS],
        );

        const identity = yield* registry.get("identity");
        assert.strictEqual(identity.title, "Role & Mission");
        assert.isTrue(identity.body.includes("disciple of Jesus"));
        assert.isDefined(identity.rules);
        assert.isAbove(identity.rules.length, 0);

        const workspaceNotes = yield* registry.get("workspace-notes");
        const expectedTools: ReadonlyArray<ToolName> = ["upsert_study_note"];
        assert.deepStrictEqual(workspaceNotes.tools, expectedTools);

        const corpusResearch = yield* registry.get("corpus-research");
        assert.strictEqual(corpusResearch.title, "Theological Corpus Research");
        const expectedCorpusTools: ReadonlyArray<ToolName> = [
          "search_passages",
          "read_scripture",
          "read_work_section",
          "find_authors",
          "open_corpus_item",
        ];
        assert.deepStrictEqual(corpusResearch.tools, expectedCorpusTools);
        assert.isDefined(corpusResearch.rules);
        assert.isAbove(corpusResearch.rules.length, 0);
        assert.isDefined(corpusResearch.constraints);
        assert.isAbove(corpusResearch.constraints.length, 0);

        const activeNote = yield* registry.get("active-note");
        assert.deepStrictEqual(activeNote.vars, {
          noteTitle: { required: true },
          notePreview: { required: true },
        });
        assert.isTrue(activeNote.body.includes("{{noteTitle}}"));
        assert.isTrue(activeNote.body.includes("{{notePreview}}"));

        const activeCorpusItem = yield* registry.get("active-corpus-item");
        assert.strictEqual(activeCorpusItem.title, "Active Workspace Reading");
        assert.deepStrictEqual(activeCorpusItem.vars, {
          itemTitle: { required: true },
          itemSubtitle: { required: true },
        });
        assert.isTrue(activeCorpusItem.body.includes("{{itemTitle}}"));
        assert.isTrue(activeCorpusItem.body.includes("{{itemSubtitle}}"));

        const conciseFollowup = yield* registry.get("concise-followup");
        assert.strictEqual(conciseFollowup.title, "Conversation Pacing");
      }).pipe(Effect.provide(PromptRegistry.layerFromDefaultDir())),
  );

  it("keeps committed prompt.schema.json in sync with generatePromptJsonSchema()", () => {
    const committedSchemaPath = join(
      PromptRegistry.defaultDir,
      "prompt.schema.json",
    );
    const committed = JSON.parse(
      readFileSync(committedSchemaPath, "utf8"),
    ) as unknown;
    assert.deepStrictEqual(committed, generatePromptJsonSchema());
  });

  it("extracts and collects template variables across all template fields", () => {
    assert.deepStrictEqual(
      Array.from(extractTemplateVariables("No placeholders here")),
      [],
    );
    assert.deepStrictEqual(
      Array.from(extractTemplateVariables("Hello {{user_1}} and {{user_1}}!")),
      ["user_1"],
    );

    const template: PromptTemplate = {
      id: "identity",
      title: "Title {{titleVar}}",
      body: "Body {{bodyVar}}",
      rules: ["Rule {{ruleVar}}"],
      constraints: ["Constraint {{constraintVar}}"],
      examples: [{ input: "In {{inputVar}}", output: "Out {{outputVar}}" }],
    };

    assert.deepStrictEqual(
      Array.from(collectTemplateVariables(template)).toSorted(),
      [
        "bodyVar",
        "constraintVar",
        "inputVar",
        "outputVar",
        "ruleVar",
        "titleVar",
      ],
    );
  });

  it.effect(
    "fails with PromptLoadError when the directory does not exist",
    () =>
      Effect.gen(function* () {
        const missingDir = join(
          tmpdir(),
          "tuke-prompts-does-not-exist-9d8a7f6e",
        );
        const error = yield* PromptRegistry.pipe(
          Effect.provide(PromptRegistry.layerFromDir(missingDir)),
          Effect.flip,
        );
        assert.strictEqual(error._tag, "PromptLoadError");
        assert.strictEqual(error.filePath, missingDir);
      }),
  );

  it.effect("fails with PromptLoadError on invalid YAML syntax", () =>
    expectLoadFailure(
      validPromptFiles({
        "identity.yaml": "id: identity\nbody: [unterminated",
      }),
      "identity.yaml",
      "Invalid YAML syntax",
    ),
  );

  it.effect(
    "fails with PromptLoadError when a YAML file violates PromptTemplateSchema",
    () =>
      Effect.all([
        expectLoadFailure(
          validPromptFiles({
            "identity.yaml": "id: identity\ntitle: Missing body\n",
          }),
          "identity.yaml",
          "Invalid prompt schema",
        ),
        expectLoadFailure(
          validPromptFiles({
            "workspace-notes.yaml":
              "id: workspace-notes\nbody: ok\ntools:\n  - unknown_tool\n",
          }),
          "workspace-notes.yaml",
          "Invalid prompt schema",
        ),
        expectLoadFailure(
          validPromptFiles({
            "identity.yaml": "id: identity\nbody: ok\nwhen: always\n",
          }),
          "identity.yaml",
          "Invalid prompt schema",
        ),
        expectLoadFailure(
          validPromptFiles({
            "identity.yaml": "id: unknown-id\nbody: ok\n",
          }),
          "identity.yaml",
          "Invalid prompt schema",
        ),
      ]),
  );

  it.effect(
    "fails with PromptLoadError when prompt id does not match filename",
    () =>
      expectLoadFailure(
        validPromptFiles({
          "identity.yaml": "id: active-note\nbody: Mismatched ID.\n",
        }),
        "identity.yaml",
        "does not match file path",
      ),
  );

  it.effect(
    "fails with PromptLoadError when a registered PromptId is missing on disk",
    () => {
      const files = validPromptFiles();
      delete files["concise-followup.yaml"];
      return expectLoadFailure(
        files,
        "concise-followup.yaml",
        "Missing prompt file",
      );
    },
  );

  it.effect(
    "fails with PromptLoadError when an unregistered .yaml file exists on disk (including nested dirs)",
    () =>
      expectLoadFailure(
        validPromptFiles({
          "nested/extra.yaml": "id: identity\nbody: Unregistered file.\n",
        }),
        "nested/extra.yaml",
        "Unregistered prompt file",
      ),
  );

  it.effect(
    "fails with PromptLoadError when a template references an undeclared variable in body or rules",
    () =>
      Effect.all([
        expectLoadFailure(
          validPromptFiles({
            "identity.yaml":
              "id: identity\nbody: Hello {{undeclaredBodyVar}}.\n",
          }),
          "identity.yaml",
          "{{undeclaredBodyVar}}",
        ),
        expectLoadFailure(
          validPromptFiles({
            "identity.yaml":
              "id: identity\nbody: ok\nrules:\n  - Use {{undeclaredRuleVar}}\n",
          }),
          "identity.yaml",
          "{{undeclaredRuleVar}}",
        ),
      ]),
  );

  it.effect(
    "supports in-memory templates via layerMemory and fails with PromptLoadError on missing id",
    () => {
      const memoryIdentity: PromptTemplate = {
        id: "identity",
        title: "In-Memory Identity",
        body: "You are a test assistant.",
      };

      return Effect.gen(function* () {
        const registry = yield* PromptRegistry;
        const loaded = yield* registry.get("identity");
        assert.deepStrictEqual(loaded, memoryIdentity);

        const all = yield* registry.all();
        assert.deepStrictEqual(all, [memoryIdentity]);

        const missingError = yield* registry
          .get("concise-followup")
          .pipe(Effect.flip);
        assert.strictEqual(missingError._tag, "PromptLoadError");
        assert.isTrue(missingError.message.includes("concise-followup"));
      }).pipe(Effect.provide(PromptRegistry.layerMemory([memoryIdentity])));
    },
  );
});
