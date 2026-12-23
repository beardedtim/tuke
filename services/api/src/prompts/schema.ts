import { JsonSchema, Schema } from "effect";
import { PROMPT_IDS } from "./ids.ts";

const ToolNameSchema = Schema.Literals([
  "upsert_study_note",
  "search_passages",
  "read_scripture",
  "read_work_section",
  "find_authors",
  "open_corpus_item",
]);

export type ToolName = typeof ToolNameSchema.Type;

const PromptIdSchema = Schema.Literals(PROMPT_IDS);

const PromptVarSpecSchema = Schema.Struct({
  required: Schema.optional(Schema.Boolean),
  default: Schema.optional(Schema.String),
});

const PromptExampleSchema = Schema.Struct({
  input: Schema.String,
  output: Schema.String,
});

export const PromptTemplateSchema = Schema.Struct({
  id: PromptIdSchema,
  title: Schema.optional(Schema.String),
  body: Schema.String,
  rules: Schema.optional(Schema.Array(Schema.String)),
  constraints: Schema.optional(Schema.Array(Schema.String)),
  examples: Schema.optional(Schema.Array(PromptExampleSchema)),
  tools: Schema.optional(Schema.Array(ToolNameSchema)),
  vars: Schema.optional(Schema.Record(Schema.String, PromptVarSpecSchema)),
});

export type PromptTemplate = typeof PromptTemplateSchema.Type;

const TEMPLATE_VARIABLE_PATTERN = /\{\{[a-zA-Z0-9_]+\}\}/gu;

export function extractTemplateVariables(text: string): ReadonlySet<string> {
  const names = new Set<string>();
  for (const match of text.matchAll(TEMPLATE_VARIABLE_PATTERN)) {
    names.add(match[0].slice(2, -2));
  }
  return names;
}

export function collectTemplateVariables(
  template: PromptTemplate,
): ReadonlySet<string> {
  const names = new Set<string>();
  const addFrom = (value: string) => {
    for (const name of extractTemplateVariables(value)) {
      names.add(name);
    }
  };

  if (template.title !== undefined) {
    addFrom(template.title);
  }
  addFrom(template.body);
  for (const rule of template.rules ?? []) {
    addFrom(rule);
  }
  for (const constraint of template.constraints ?? []) {
    addFrom(constraint);
  }
  for (const example of template.examples ?? []) {
    addFrom(example.input);
    addFrom(example.output);
  }

  return names;
}

export function generatePromptJsonSchema(): Record<string, unknown> {
  const doc = Schema.toJsonSchemaDocument(PromptTemplateSchema, {
    onExcessProperty: "error",
  });
  return {
    $schema: JsonSchema.META_SCHEMA_URI_DRAFT_2020_12,
    ...doc.schema,
  };
}
