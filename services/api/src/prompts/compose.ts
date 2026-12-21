import { Effect } from "effect";
import { PromptComposeError, type PromptLoadError } from "./errors.ts";
import type { PromptId } from "./ids.ts";
import type { PromptRegistryService } from "./registry.ts";
import type { PromptTemplate, ToolName } from "./schema.ts";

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

const TEMPLATE_VAR_REGEX = /\{\{([a-zA-Z0-9_]+)\}\}/gu;

export function usePrompt(
  id: PromptId,
  vars?: Readonly<Record<string, string>>,
): PromptPart {
  return vars === undefined
    ? { _tag: "Template", id }
    : { _tag: "Template", id, vars };
}

export function rawSection(content: string, title?: string): PromptPart {
  return title === undefined
    ? { _tag: "Raw", content }
    : { _tag: "Raw", content, title };
}

export function includeWhen(
  condition: boolean,
  part: PromptPart | (() => PromptPart),
): PromptPart | undefined {
  if (!condition) {
    return undefined;
  }
  return typeof part === "function" ? part() : part;
}

function resolveTemplateVars(
  template: PromptTemplate,
  providedVars?: Readonly<Record<string, string>>,
): Effect.Effect<ReadonlyMap<string, string>, PromptComposeError> {
  const declaredVars = template.vars ?? {};

  if (providedVars !== undefined) {
    for (const key of Object.keys(providedVars)) {
      if (!Object.hasOwn(declaredVars, key)) {
        return Effect.fail(
          new PromptComposeError({
            promptId: template.id,
            message: `Prompt "${template.id}" received undeclared variable "${key}".`,
          }),
        );
      }
    }
  }

  const resolved = new Map<string, string>();
  for (const [key, spec] of Object.entries(declaredVars)) {
    const provided =
      providedVars !== undefined && Object.hasOwn(providedVars, key)
        ? providedVars[key]
        : undefined;
    const value = provided ?? spec.default;

    if (value === undefined) {
      if (spec.required === true) {
        return Effect.fail(
          new PromptComposeError({
            promptId: template.id,
            message: `Prompt "${template.id}" is missing required variable "${key}".`,
          }),
        );
      }
      continue;
    }

    resolved.set(key, value);
  }

  return Effect.succeed(resolved);
}

function formatBulletSection(
  heading: string,
  items: ReadonlyArray<string> | undefined,
  interpolate: (text: string) => string,
): string | undefined {
  if (items === undefined || items.length === 0) {
    return undefined;
  }
  const lines = items.map((item) => `- ${interpolate(item)}`);
  return `### ${heading}\n${lines.join("\n")}`;
}

export function renderPromptTemplate(
  template: PromptTemplate,
  providedVars?: Readonly<Record<string, string>>,
): Effect.Effect<string, PromptComposeError> {
  return Effect.gen(function* () {
    const resolvedVars = yield* resolveTemplateVars(template, providedVars);
    const interpolate = (text: string): string =>
      text.replace(
        TEMPLATE_VAR_REGEX,
        (_match, name: string) => resolvedVars.get(name) ?? "",
      );

    const blocks: string[] = [];

    if (template.title !== undefined) {
      const title = interpolate(template.title).trim();
      if (title.length > 0) {
        blocks.push(`## ${title}`);
      }
    }

    const body = interpolate(template.body).trimEnd();
    if (body.length > 0) {
      blocks.push(body);
    }

    const rulesBlock = formatBulletSection(
      "Rules",
      template.rules,
      interpolate,
    );
    if (rulesBlock !== undefined) {
      blocks.push(rulesBlock);
    }

    const constraintsBlock = formatBulletSection(
      "Constraints",
      template.constraints,
      interpolate,
    );
    if (constraintsBlock !== undefined) {
      blocks.push(constraintsBlock);
    }

    if (template.examples !== undefined && template.examples.length > 0) {
      const formattedExamples = template.examples.map(
        (example) =>
          `Input: ${interpolate(example.input)}\nOutput: ${interpolate(example.output)}`,
      );
      blocks.push(`### Examples\n${formattedExamples.join("\n\n")}`);
    }

    return blocks.join("\n\n");
  });
}

export function composePrompt(
  registry: PromptRegistryService,
  parts: ReadonlyArray<PromptPart | undefined | false | null>,
): Effect.Effect<ComposedPrompt, PromptComposeError | PromptLoadError> {
  return Effect.gen(function* () {
    const sections: string[] = [];
    const tools = new Set<ToolName>();
    const promptIds: PromptId[] = [];

    for (const part of parts) {
      if (!part) {
        continue;
      }

      if (part._tag === "Raw") {
        const trimmedContent = part.content.trim();
        if (trimmedContent.length === 0) {
          continue;
        }
        const trimmedTitle = part.title?.trim() ?? "";
        sections.push(
          trimmedTitle.length > 0
            ? `## ${trimmedTitle}\n\n${trimmedContent}`
            : trimmedContent,
        );
        continue;
      }

      const template = yield* registry.get(part.id);
      const rendered = yield* renderPromptTemplate(template, part.vars);
      if (rendered.length > 0) {
        sections.push(rendered);
      }
      promptIds.push(template.id);
      for (const tool of template.tools ?? []) {
        tools.add(tool);
      }
    }

    return {
      systemPrompt: sections.join("\n\n"),
      tools: Array.from(tools),
      promptIds,
    };
  });
}
