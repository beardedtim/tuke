import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { checkArchitecture } from "./check-architecture.mjs";

const TMP_BASE = "/tmp/opencode";

function makeTempWorkspace(files) {
  mkdirSync(TMP_BASE, { recursive: true });
  const root = mkdtempSync(join(TMP_BASE, "tuke-arch-test-"));
  const baseFiles = {
    "package.json": JSON.stringify({
      name: "tuke-fixture",
      private: true,
      devDependencies: {
        typescript: "catalog:",
      },
    }),
    ".suppressions.txt": "# empty\n",
    ...files,
  };

  for (const [relPath, content] of Object.entries(baseFiles)) {
    const abs = join(root, relPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  return root;
}

function withWorkspace(files, fn) {
  const root = makeTempWorkspace(files);
  try {
    fn(checkArchitecture(root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("check-architecture", () => {
  it("passes on the live tuke repository", () => {
    const result = checkArchitecture(process.cwd());
    assert.deepEqual(result.errors, []);
    assert.equal(result.ok, true);
  });

  it("rejects unapproved workspace layers under packages/", () => {
    withWorkspace(
      {
        "packages/use-cases/package.json": JSON.stringify({
          name: "@tuke/use-cases",
          exports: { ".": "./index.ts" },
        }),
        "packages/use-cases/index.ts": "export const x = 1;\n",
      },
      (res) => {
        assert.equal(res.ok, false);
        assert.ok(
          res.errors.some((e) =>
            e.includes('unapproved workspace package "use-cases"'),
          ),
        );
      },
    );
  });

  it("rejects non-catalog dependency versions and forbidden layer dependencies", () => {
    withWorkspace(
      {
        "packages/components/package.json": JSON.stringify({
          name: "@tuke/components",
          exports: { ".": "./index.ts" },
          dependencies: {
            react: "^19.0.0",
            effect: "catalog:",
          },
        }),
        "packages/components/index.ts": "export const Button = () => null;\n",
      },
      (res) => {
        assert.equal(res.ok, false);
        assert.ok(res.errors.some((e) => e.includes('must use "catalog:"')));
        assert.ok(
          res.errors.some((e) =>
            e.includes('must not depend on Effect package "effect"'),
          ),
        );
      },
    );
  });

  it("rejects deep imports, upward layer imports, and widget-to-widget imports", () => {
    withWorkspace(
      {
        "packages/components/package.json": JSON.stringify({
          name: "@tuke/components",
          exports: { ".": "./index.ts" },
        }),
        "packages/components/index.ts": "export const Box = () => null;\n",
        "packages/widgets/package.json": JSON.stringify({
          name: "@tuke/widgets",
          exports: { ".": "./index.ts" },
          dependencies: {
            "@tuke/components": "workspace:*",
          },
        }),
        "packages/widgets/index.ts":
          'export { Alpha } from "./alpha/Alpha";\nexport { Beta } from "./beta/Beta";\n',
        "packages/widgets/alpha/Alpha.tsx":
          'import { Box } from "@tuke/components/box";\nimport { Beta } from "../beta/Beta";\nexport const Alpha = () => null;\n',
        "packages/widgets/beta/Beta.tsx":
          'import { Something } from "@tuke/features";\nexport const Beta = () => null;\n',
      },
      (res) => {
        assert.equal(res.ok, false);
        assert.ok(res.errors.some((e) => e.includes("deep import")));
        assert.ok(
          res.errors.some((e) =>
            e.includes('widget "alpha" must not import from "beta"'),
          ),
        );
        assert.ok(
          res.errors.some((e) =>
            e.includes('"widgets" may not import "@tuke/features"'),
          ),
        );
      },
    );
  });

  it("enforces Context Contract naming, null default, and missing-provider error text", () => {
    withWorkspace(
      {
        "packages/widgets/package.json": JSON.stringify({
          name: "@tuke/widgets",
          exports: { ".": "./index.ts" },
        }),
        "packages/widgets/index.ts": 'export * from "./goal/contract";\n',
        "packages/widgets/goal/contract.ts": [
          'import { createContext, use } from "react";',
          "export interface GoalContract { readonly title: string; }",
          "export interface GoalActions { readonly save: () => void; }",
          "export const GoalContext = createContext<GoalContract | null>(null);",
          "export const GoalActionsContext = createContext<GoalActions | null>(null);",
          "export function useGoal(): GoalContract {",
          "  const value = use(GoalContext);",
          '  if (value === null) throw new Error("useGoal must be used inside a <GoalContext> provider");',
          "  return value;",
          "}",
          "export function useGoalActions(): GoalActions {",
          "  const value = use(GoalActionsContext);",
          '  if (value === null) throw new Error("useGoalActions must be used inside a <GoalActionsContext> provider");',
          "  return value;",
          "}",
        ].join("\n"),
      },
      (res) => {
        assert.deepEqual(res.errors, []);
        assert.equal(res.ok, true);
      },
    );

    withWorkspace(
      {
        "packages/widgets/package.json": JSON.stringify({
          name: "@tuke/widgets",
          exports: { ".": "./index.ts" },
        }),
        "packages/widgets/index.ts": 'export * from "./bad/contract";\n',
        "packages/widgets/bad/contract.ts": [
          'import { createContext } from "react";',
          'export const BadContext = createContext({ title: "default" });',
        ].join("\n"),
      },
      (res) => {
        assert.equal(res.ok, false);
        assert.ok(res.errors.some((e) => e.includes("initialized with null")));
        assert.ok(
          res.errors.some((e) => e.includes('requires exported "BadContract"')),
        );
        assert.ok(
          res.errors.some((e) => e.includes('requires exported "useBad()"')),
        );
      },
    );
  });

  it("rejects ChakraProvider outside TukeStyleProvider, window.location.origin in apps, throw in services, and unlisted suppressions", () => {
    withWorkspace(
      {
        "apps/web/package.json": JSON.stringify({
          name: "@tuke/app-web",
          dependencies: {
            "@tuke/components": "workspace:*",
          },
        }),
        "apps/web/src/App.tsx": [
          "// @ts-ignore sneaking past typecheck",
          'import { ChakraProvider } from "@tuke/components";',
          "const api = window.location.origin;",
          "export const App = () => <ChakraProvider>{api}</ChakraProvider>;",
        ].join("\n"),
        "services/api/package.json": JSON.stringify({
          name: "@tuke/service-api",
          dependencies: {
            effect: "catalog:",
          },
        }),
        "services/api/src/handler.ts":
          'export function fail() { throw new Error("boom"); }\n',
      },
      (res) => {
        assert.equal(res.ok, false);
        assert.ok(res.errors.some((e) => e.includes("TukeStyleProvider")));
        assert.ok(res.errors.some((e) => e.includes("window.location.origin")));
        assert.ok(
          res.errors.some((e) =>
            e.includes("do not `throw` in Effect services"),
          ),
        );
        assert.ok(res.errors.some((e) => e.includes("Unlisted suppression")));
      },
    );
  });

  it("accepts multiline createContext(null,) with trailing comma and forbids @tiptap/* in services", () => {
    withWorkspace(
      {
        "packages/widgets/package.json": JSON.stringify({
          name: "@tuke/widgets",
          exports: { ".": "./index.ts" },
          dependencies: {
            react: "catalog:",
          },
        }),
        "packages/widgets/index.ts": [
          'import { createContext, use } from "react";',
          "export interface NoteContract { readonly id: string; }",
          "export const NoteContext = createContext<NoteContract | null>(",
          "  null,",
          ");",
          "export function useNote(): NoteContract {",
          "  const v = use(NoteContext);",
          '  if (v === null) throw new Error("useNote must be used inside a <NoteContext> provider");',
          "  return v;",
          "}",
        ].join("\n"),
        "services/api/package.json": JSON.stringify({
          name: "@tuke/service-api",
          dependencies: {
            "@tiptap/core": "catalog:",
          },
        }),
      },
      (res) => {
        assert.equal(res.ok, false);
        assert.ok(
          !res.errors.some((e) =>
            e.includes('"NoteContext" must be initialized'),
          ),
        );
        assert.ok(
          res.errors.some((e) =>
            e.includes('must not depend on React or UI library "@tiptap/core"'),
          ),
        );
      },
    );
  });

  it("ignores files under data/ when scanning for suppressions", () => {
    withWorkspace(
      {
        "data/corpus/sample.ts": "// @ts-ignore\nexport const ignored = 1;\n",
      },
      (res) => {
        assert.equal(res.ok, true);
        assert.deepEqual(res.errors, []);
      },
    );
  });
});
