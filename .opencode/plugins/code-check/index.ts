import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { relative, resolve } from "node:path";
import { stderr } from "node:process";
import { promisify } from "node:util";
// biome-ignore lint/correctness/noUndeclaredDependencies: provided by the OpenCode runtime
import { Plugin } from "@opencode/plugin";

const execFileAsync = promisify(execFile);

const EDIT_TOOLS = new Set(["edit", "write", "apply_patch"]);
const CHECKABLE_EXT =
  /(?:^\.suppressions\.txt$|\.(?:[cm]?[jt]sx?|jsonc?|css|md|ya?ml|svg|html))$/i;
const IGNORED_PATH =
  /^(?:node_modules|dist|\.cache|\.stryker-tmp|coverage|reports|playwright-report|test-results)\/|\/(?:node_modules|dist|\.cache|\.stryker-tmp|coverage|reports|playwright-report|test-results)\/|^pnpm-lock\.yaml$/;

function extractFilePaths(tool: string, input: unknown): string[] {
  if (!input || typeof input !== "object") return [];

  const record = input as Record<string, unknown>;
  if (tool === "apply_patch") {
    const patch =
      typeof record.patchText === "string"
        ? record.patchText
        : typeof record.patch === "string"
          ? record.patch
          : "";
    const matches = patch.matchAll(
      /^\*\*\* (?:Add|Update|Delete) File: (?<file>.+)$/gm,
    );
    return Array.from(matches, (m) => m.groups?.file?.trim() ?? "").filter(
      Boolean,
    );
  }

  const filePath =
    typeof record.path === "string"
      ? record.path
      : typeof record.filePath === "string"
        ? record.filePath
        : undefined;
  return filePath ? [filePath] : [];
}

function normalizeProjectPath(
  root: string,
  filePath: string,
): string | undefined {
  const canonicalRoot = existsSync(root) ? realpathSync(root) : resolve(root);
  const candidate = resolve(canonicalRoot, filePath);
  const abs = existsSync(candidate) ? realpathSync(candidate) : candidate;
  const rel = relative(canonicalRoot, abs).replaceAll("\\", "/");
  if (!rel || rel.startsWith("..") || rel.startsWith("/")) return undefined;
  if (IGNORED_PATH.test(rel)) return undefined;
  if (!CHECKABLE_EXT.test(rel)) return undefined;
  return rel;
}

function formatErrorOutput(err: unknown): string {
  const error = err as { stdout?: string; stderr?: string; message?: string };
  const combined = [error.stdout, error.stderr]
    .filter(Boolean)
    .join("\n")
    .trim();
  return combined || error.message || String(err);
}

export default Plugin.define({
  id: "code-check",
  async setup(ctx) {
    const root = ctx.location.directory;
    const changedBySession = new Map<string, Set<string>>();
    const checkingSessions = new Set<string>();
    const controller = new AbortController();

    await ctx.tool.hook("execute.after", (event) => {
      if (event.status !== "completed" || !EDIT_TOOLS.has(event.tool)) return;

      const paths = extractFilePaths(event.tool, event.input);
      if (paths.length === 0) return;

      let files = changedBySession.get(event.sessionID);
      for (const rawPath of paths) {
        const rel = normalizeProjectPath(root, rawPath);
        if (!rel) continue;
        if (!files) {
          files = new Set();
          changedBySession.set(event.sessionID, files);
        }
        files.add(rel);
      }
    });

    const runCheck = async (sessionID: string) => {
      if (checkingSessions.has(sessionID)) return;
      const pending = changedBySession.get(sessionID);
      if (!pending || pending.size === 0) return;

      changedBySession.delete(sessionID);
      const files = Array.from(pending).filter((file) =>
        existsSync(resolve(root, file)),
      );
      if (files.length === 0) return;

      checkingSessions.add(sessionID);
      try {
        await execFileAsync("pnpm", ["check:files", "--", ...files], {
          cwd: root,
          timeout: 120_000,
          maxBuffer: 10 * 1024 * 1024,
        });
      } catch (err) {
        const output = formatErrorOutput(err);
        const fileList = files.join(", ");
        await ctx.session.synthetic({
          sessionID,
          description: `pnpm check:files failed (${files.length} file${files.length === 1 ? "" : "s"})`,
          text: [
            `\`pnpm check:files\` failed after editing: ${fileList}`,
            "",
            "Fix these check issues:",
            "",
            "```",
            output,
            "```",
          ].join("\n"),
          resume: true,
        });
      } finally {
        checkingSessions.delete(sessionID);
      }
    };

    const subscribe = async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: ["session.idle"],
          signal: controller.signal,
        })) {
          runCheck(event.data.sessionID).catch((err) => {
            stderr.write(`[code-check] failed to run check: ${err}\n`);
          });
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          stderr.write(`[code-check] event subscription error: ${err}\n`);
        }
      }
    };
    subscribe();

    return () => controller.abort();
  },
});
