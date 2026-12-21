import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Context, Effect, Layer, Schema } from "effect";
import { parse } from "yaml";
import { PromptLoadError } from "./errors.ts";
import { PROMPT_IDS, type PromptId, promptIdToRelativePath } from "./ids.ts";
import {
  collectTemplateVariables,
  type PromptTemplate,
  PromptTemplateSchema,
} from "./schema.ts";

export interface PromptRegistryService {
  readonly get: (
    id: PromptId,
  ) => Effect.Effect<PromptTemplate, PromptLoadError>;
  readonly all: () => Effect.Effect<ReadonlyArray<PromptTemplate>>;
}

const walkYamlFiles = (
  rootDir: string,
  currentDir: string,
): Effect.Effect<ReadonlyArray<string>, PromptLoadError> =>
  Effect.gen(function* () {
    const entries = yield* Effect.tryPromise({
      try: () => readdir(currentDir, { withFileTypes: true }),
      catch: (cause) =>
        new PromptLoadError({
          message: `Failed to read prompts directory: ${String(cause)}`,
          filePath: currentDir,
        }),
    });

    const files: string[] = [];
    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name);
      if (entry.isDirectory()) {
        const nested = yield* walkYamlFiles(rootDir, fullPath);
        files.push(...nested);
      } else if (entry.isFile() && entry.name.endsWith(".yaml")) {
        files.push(relative(rootDir, fullPath).replaceAll("\\", "/"));
      }
    }
    return files;
  });

const decodePromptTemplate = Schema.decodeUnknownEffect(PromptTemplateSchema, {
  onExcessProperty: "error",
});

function validateDeclaredVariables(
  template: PromptTemplate,
  filePath: string,
): Effect.Effect<void, PromptLoadError> {
  const declared = new Set(Object.keys(template.vars ?? {}));
  for (const name of collectTemplateVariables(template)) {
    if (!declared.has(name)) {
      return Effect.fail(
        new PromptLoadError({
          message: `Prompt "${template.id}" references undeclared variable "{{${name}}}".`,
          filePath,
        }),
      );
    }
  }
  return Effect.void;
}

function makeRegistryService(
  templates: ReadonlyMap<PromptId, PromptTemplate>,
): PromptRegistryService {
  return PromptRegistry.of({
    get: (id) => {
      const template = templates.get(id);
      if (template === undefined) {
        return Effect.fail(
          new PromptLoadError({
            message: `Prompt "${id}" is not registered in PromptRegistry.`,
          }),
        );
      }
      return Effect.succeed(template);
    },
    all: () => Effect.succeed(Array.from(templates.values())),
  });
}

export class PromptRegistry extends Context.Service<
  PromptRegistry,
  PromptRegistryService
>()("tuke/api/PromptRegistry") {
  static readonly defaultDir = fileURLToPath(
    new URL("../../prompts", import.meta.url),
  );

  static layerFromDir(
    dirPath: string,
  ): Layer.Layer<PromptRegistry, PromptLoadError> {
    return Layer.effect(
      PromptRegistry,
      Effect.gen(function* () {
        const registeredPaths = new Set(
          PROMPT_IDS.map((id) => promptIdToRelativePath(id)),
        );
        const relPaths = (yield* walkYamlFiles(dirPath, dirPath)).toSorted();
        const loaded = new Map<PromptId, PromptTemplate>();

        for (const relPath of relPaths) {
          const fullPath = join(dirPath, relPath);
          if (!registeredPaths.has(relPath)) {
            return yield* new PromptLoadError({
              message: `Unregistered prompt file "${relPath}" is not listed in PROMPT_IDS.`,
              filePath: fullPath,
            });
          }

          const rawContent = yield* Effect.tryPromise({
            try: () => readFile(fullPath, "utf8"),
            catch: (cause) =>
              new PromptLoadError({
                message: `Failed to read prompt file "${relPath}": ${String(cause)}`,
                filePath: fullPath,
              }),
          });

          const parsed = yield* Effect.try({
            try: () => parse(rawContent) as unknown,
            catch: (cause) =>
              new PromptLoadError({
                message: `Invalid YAML syntax in "${relPath}": ${String(cause)}`,
                filePath: fullPath,
              }),
          });

          const template = yield* decodePromptTemplate(parsed).pipe(
            Effect.mapError(
              (cause) =>
                new PromptLoadError({
                  message: `Invalid prompt schema in "${relPath}": ${cause.message}`,
                  filePath: fullPath,
                }),
            ),
          );

          const expectedRelPath = promptIdToRelativePath(template.id);
          if (relPath !== expectedRelPath) {
            return yield* new PromptLoadError({
              message: `Prompt ID "${template.id}" does not match file path "${relPath}" (expected "${expectedRelPath}").`,
              filePath: fullPath,
            });
          }

          yield* validateDeclaredVariables(template, fullPath);
          loaded.set(template.id, template);
        }

        const ordered = new Map<PromptId, PromptTemplate>();
        for (const id of PROMPT_IDS) {
          const template = loaded.get(id);
          if (template === undefined) {
            return yield* new PromptLoadError({
              message: `Missing prompt file for registered id "${id}" (expected "${promptIdToRelativePath(id)}").`,
              filePath: join(dirPath, promptIdToRelativePath(id)),
            });
          }
          ordered.set(id, template);
        }

        return makeRegistryService(ordered);
      }),
    );
  }

  static layerFromDefaultDir(): Layer.Layer<PromptRegistry, PromptLoadError> {
    return PromptRegistry.layerFromDir(PromptRegistry.defaultDir);
  }

  static layerMemory(
    templates: ReadonlyArray<PromptTemplate>,
  ): Layer.Layer<PromptRegistry> {
    const map = new Map<PromptId, PromptTemplate>();
    for (const template of templates) {
      map.set(template.id, template);
    }
    return Layer.succeed(PromptRegistry, makeRegistryService(map));
  }
}
