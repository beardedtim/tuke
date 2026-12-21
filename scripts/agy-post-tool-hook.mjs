import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { relative, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { resolveHookRootDir, runHookCli } from "./agy-pre-tool-hook.mjs";

const EDIT_TOOLS = new Set(["edit_file", "write_file"]);
const CHECKABLE_EXT = /\.(?:[cm]?[jt]sx?|jsonc?|css)$/iu;
const IGNORED_PREFIXES = [
  ".verification/",
  ".cache/",
  ".docs/",
  ".tickets/",
  "node_modules/",
  "dist/",
  ".stryker-tmp/",
  "coverage/",
];
const MAX_OUTPUT_CHARS = 2000;

function normalizeCheckablePath(rootDir, targetPath) {
  if (typeof targetPath !== "string" || !targetPath.trim()) return null;
  const absRoot = resolve(rootDir);
  const absTarget = resolve(absRoot, targetPath);
  const rel = relative(absRoot, absTarget).replaceAll("\\", "/");
  if (!rel || rel.startsWith("..") || rel.startsWith("/")) return null;
  if (IGNORED_PREFIXES.some((prefix) => rel.startsWith(prefix))) return null;
  if (!CHECKABLE_EXT.test(rel)) return null;
  if (!existsSync(absTarget)) return null;
  return rel;
}

function formatExecError(err) {
  const stdout = typeof err?.stdout === "string" ? err.stdout.trim() : "";
  const stderr = typeof err?.stderr === "string" ? err.stderr.trim() : "";
  const combined = [stdout, stderr].filter(Boolean).join("\n").trim();
  return combined || (err instanceof Error ? err.message : String(err));
}

function defaultRunFastChecks(rootDir, relPath) {
  const failures = [];
  const checks = [
    {
      label: "biome",
      cmd: "pnpm",
      args: ["exec", "biome", "check", "--error-on-warnings", relPath],
    },
    {
      label: "check:arch",
      cmd: "node",
      args: ["scripts/check-architecture.mjs"],
    },
  ];

  for (const check of checks) {
    try {
      execFileSync(check.cmd, check.args, {
        cwd: rootDir,
        encoding: "utf8",
        timeout: 8000,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      failures.push(`[${check.label}] ${formatExecError(err)}`);
    }
  }

  return failures;
}

export function handlePostToolUse(payload, options = {}) {
  if (payload?.error) return {};
  const toolName = payload?.toolCall?.name;
  if (!EDIT_TOOLS.has(toolName)) return {};

  const args = payload?.toolCall?.args;
  const targetPath =
    args?.Path ?? args?.AbsolutePath ?? args?.path ?? args?.filePath;
  const rootDir = resolveHookRootDir(payload, options);
  const relPath = normalizeCheckablePath(rootDir, targetPath);
  if (!relPath) return {};

  const runChecks = options.runChecks ?? defaultRunFastChecks;
  const failures = runChecks(rootDir, relPath);
  if (!Array.isArray(failures) || failures.length === 0) {
    return {};
  }

  const combined = failures.join("\n\n").slice(0, MAX_OUTPUT_CHARS);
  return {
    overwriteResult: [
      `Edit applied to ${relPath}, but fast inner-loop check found issues:`,
      "",
      combined,
      "",
      `(Run \`pnpm check:files -- ${relPath}\` for full file-scoped type/test/duplicate checks.)`,
    ].join("\n"),
  };
}

const isMainModule =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMainModule) {
  runHookCli(handlePostToolUse, {});
}
