import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  type ComposedPrompt,
  composePrompt,
  includeWhen,
  type PromptPart,
  rawSection,
  renderPromptTemplate,
  usePrompt,
} from "../src/prompts/compose.ts";
import { PromptRegistry } from "../src/prompts/registry.ts";
import type { PromptTemplate } from "../src/prompts/schema.ts";

describe("renderPromptTemplate", () => {
  it.effect("renders a body-only template and trims trailing whitespace", () =>
    Effect.gen(function* () {
      const template: PromptTemplate = {
        id: "identity",
        body: "  Keep leading indent.\nLine two.   \n\n",
      };
      const rendered = yield* renderPromptTemplate(template);
      assert.strictEqual(rendered, "  Keep leading indent.\nLine two.");
    }),
  );

  it.effect(
    "renders all structured sections in deterministic order with expected spacing",
    () =>
      Effect.gen(function* () {
        const template: PromptTemplate = {
          id: "identity",
          title: "  Role & Mission  ",
          body: "Help the user study Scripture.   ",
          rules: ["Be clear.", "Cite passages accurately."],
          constraints: ["Do not invent quotes."],
          examples: [
            { input: "What is Psalm 23 about?", output: "God as shepherd." },
            { input: "Next step?", output: "Read verses 1-3 slowly." },
          ],
        };

        const rendered = yield* renderPromptTemplate(template);
        assert.strictEqual(
          rendered,
          [
            "## Role & Mission",
            "Help the user study Scripture.",
            "### Rules\n- Be clear.\n- Cite passages accurately.",
            "### Constraints\n- Do not invent quotes.",
            "### Examples\nInput: What is Psalm 23 about?\nOutput: God as shepherd.\n\nInput: Next step?\nOutput: Read verses 1-3 slowly.",
          ].join("\n\n"),
        );
      }),
  );

  it.effect(
    "omits empty headings for blank title, empty body, and empty arrays",
    () =>
      Effect.gen(function* () {
        const template: PromptTemplate = {
          id: "concise-followup",
          title: "   ",
          body: "Stay brief.",
          rules: [],
          constraints: [],
          examples: [],
        };

        const rendered = yield* renderPromptTemplate(template);
        assert.strictEqual(rendered, "Stay brief.");

        const emptyTemplate: PromptTemplate = {
          id: "concise-followup",
          body: "   ",
        };
        const emptyRendered = yield* renderPromptTemplate(emptyTemplate);
        assert.strictEqual(emptyRendered, "");
      }),
  );

  it.effect(
    "interpolates variables across title, body, rules, constraints, and examples",
    () =>
      Effect.gen(function* () {
        const template: PromptTemplate = {
          id: "active-note",
          title: "Editing {{noteTitle}}",
          body: "Preview: {{notePreview}} ({{noteTitle}})",
          rules: ["Keep {{noteTitle}} structured."],
          constraints: ["Limit edits to {{scope}}."],
          examples: [
            {
              input: "Update {{noteTitle}}",
              output: "Updated {{noteTitle}} within {{scope}}.",
            },
          ],
          vars: {
            noteTitle: { required: true },
            notePreview: { required: true },
            scope: { default: "current section" },
          },
        };

        const rendered = yield* renderPromptTemplate(template, {
          noteTitle: "Romans 8",
          notePreview: "No condemnation...",
          scope: "outline",
        });

        assert.strictEqual(
          rendered,
          [
            "## Editing Romans 8",
            "Preview: No condemnation... (Romans 8)",
            "### Rules\n- Keep Romans 8 structured.",
            "### Constraints\n- Limit edits to outline.",
            "### Examples\nInput: Update Romans 8\nOutput: Updated Romans 8 within outline.",
          ].join("\n\n"),
        );
      }),
  );

  it.effect(
    "uses defaults for omitted optional vars, overrides defaults when supplied, and renders missing optional vars as empty string",
    () =>
      Effect.gen(function* () {
        const template: PromptTemplate = {
          id: "active-note",
          body: "Tone={{tone}}; Extra={{extra}}.",
          vars: {
            tone: { required: false, default: "warm" },
            extra: {},
          },
        };

        const withDefaults = yield* renderPromptTemplate(template);
        assert.strictEqual(withDefaults, "Tone=warm; Extra=.");

        const withOverride = yield* renderPromptTemplate(template, {
          tone: "direct",
          extra: "concise",
        });
        assert.strictEqual(withOverride, "Tone=direct; Extra=concise.");

        const withEmptyRequired = yield* renderPromptTemplate(
          {
            id: "active-note",
            body: "Val=[{{val}}]",
            vars: { val: { required: true } },
          },
          { val: "" },
        );
        assert.strictEqual(withEmptyRequired, "Val=[]");
      }),
  );

  it.effect(
    "fails with PromptComposeError when a required variable is missing",
    () =>
      Effect.gen(function* () {
        const template: PromptTemplate = {
          id: "active-note",
          body: "Note: {{noteTitle}}",
          vars: {
            noteTitle: { required: true },
          },
        };

        const error = yield* renderPromptTemplate(template).pipe(Effect.flip);
        assert.strictEqual(error._tag, "PromptComposeError");
        if (error._tag === "PromptComposeError") {
          assert.strictEqual(error.promptId, "active-note");
        }
        assert.isTrue(error.message.includes("active-note"));
        assert.isTrue(error.message.includes("noteTitle"));
      }),
  );

  it.effect(
    "fails with PromptComposeError when an undeclared variable is provided",
    () =>
      Effect.gen(function* () {
        const template: PromptTemplate = {
          id: "identity",
          body: "Static body.",
        };

        const error = yield* renderPromptTemplate(template, {
          typoVar: "value",
        }).pipe(Effect.flip);

        assert.strictEqual(error._tag, "PromptComposeError");
        assert.strictEqual(error.promptId, "identity");
        assert.isTrue(error.message.includes("identity"));
        assert.isTrue(error.message.includes("typoVar"));
      }),
  );
});

describe("composition helpers and composePrompt", () => {
  it("builds PromptPart values with usePrompt, rawSection, and includeWhen", () => {
    assert.deepStrictEqual(usePrompt("identity"), {
      _tag: "Template",
      id: "identity",
    });
    assert.deepStrictEqual(usePrompt("active-note", { noteTitle: "John 1" }), {
      _tag: "Template",
      id: "active-note",
      vars: { noteTitle: "John 1" },
    });

    assert.deepStrictEqual(rawSection("Context body"), {
      _tag: "Raw",
      content: "Context body",
    });
    assert.deepStrictEqual(rawSection("Context body", "Runtime"), {
      _tag: "Raw",
      content: "Context body",
      title: "Runtime",
    });

    let factoryCalls = 0;
    const skipped = includeWhen(false, () => {
      factoryCalls += 1;
      return rawSection("never");
    });
    assert.isUndefined(skipped);
    assert.strictEqual(factoryCalls, 0);

    const includedFromFactory = includeWhen(true, () => {
      factoryCalls += 1;
      return rawSection("lazy");
    });
    assert.deepStrictEqual(includedFromFactory, {
      _tag: "Raw",
      content: "lazy",
    });
    assert.strictEqual(factoryCalls, 1);

    const directPart: PromptPart = usePrompt("concise-followup");
    assert.deepStrictEqual(includeWhen(true, directPart), directPart);
    assert.isUndefined(includeWhen(false, directPart));
  });

  it.effect(
    "composes parts in order, skips falsy/blank parts, deduplicates tools, and tracks promptIds",
    () => {
      const templates: ReadonlyArray<PromptTemplate> = [
        {
          id: "identity",
          title: "Role",
          body: "You are tuke.",
          tools: ["upsert_study_note"],
        },
        {
          id: "workspace-notes",
          title: "Notes",
          body: "Manage study notes.",
          tools: ["upsert_study_note"],
        },
        {
          id: "active-note",
          body: "Open note: {{noteTitle}}",
          vars: { noteTitle: { required: true } },
        },
        {
          id: "concise-followup",
          body: "   ",
        },
      ];

      return Effect.gen(function* () {
        const registry = yield* PromptRegistry;
        const composed: ComposedPrompt = yield* composePrompt(registry, [
          usePrompt("identity"),
          undefined,
          false,
          null,
          rawSection("   ", "Ignored Empty Raw"),
          usePrompt("workspace-notes"),
          rawSection("  Dynamic context.  ", "  Session Info  "),
          rawSection("  Untitled note.  "),
          rawSection("  Blank title body.  ", "   "),
          includeWhen(true, () =>
            usePrompt("active-note", { noteTitle: "Psalm 1" }),
          ),
          includeWhen(false, () => usePrompt("concise-followup")),
          usePrompt("concise-followup"),
        ]);

        assert.strictEqual(
          composed.systemPrompt,
          [
            "## Role\n\nYou are tuke.",
            "## Notes\n\nManage study notes.",
            "## Session Info\n\nDynamic context.",
            "Untitled note.",
            "Blank title body.",
            "Open note: Psalm 1",
          ].join("\n\n"),
        );
        assert.deepStrictEqual(composed.tools, ["upsert_study_note"]);
        assert.deepStrictEqual(composed.promptIds, [
          "identity",
          "workspace-notes",
          "active-note",
          "concise-followup",
        ]);
      }).pipe(Effect.provide(PromptRegistry.layerMemory(templates)));
    },
  );

  it.effect(
    "propagates PromptLoadError when a referenced prompt is missing from PromptRegistry",
    () =>
      Effect.gen(function* () {
        const registry = yield* PromptRegistry;
        const error = yield* composePrompt(registry, [
          usePrompt("identity"),
        ]).pipe(Effect.flip);

        assert.strictEqual(error._tag, "PromptLoadError");
        assert.isTrue(error.message.includes("identity"));
      }).pipe(Effect.provide(PromptRegistry.layerMemory([]))),
  );

  it.effect(
    "propagates PromptComposeError when a composed template is missing a required variable",
    () =>
      Effect.gen(function* () {
        const registry = yield* PromptRegistry;
        const error = yield* composePrompt(registry, [
          usePrompt("active-note"),
        ]).pipe(Effect.flip);

        assert.strictEqual(error._tag, "PromptComposeError");
        if (error._tag === "PromptComposeError") {
          assert.strictEqual(error.promptId, "active-note");
        }
      }).pipe(
        Effect.provide(
          PromptRegistry.layerMemory([
            {
              id: "active-note",
              body: "Open note: {{noteTitle}}",
              vars: { noteTitle: { required: true } },
            },
          ]),
        ),
      ),
  );
});
