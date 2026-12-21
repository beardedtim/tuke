import { execFile } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { stderr } from "node:process";
import { promisify } from "node:util";
// biome-ignore lint/correctness/noUndeclaredDependencies: provided by the OpenCode runtime
import { Plugin } from "@opencode/plugin";

const execFileAsync = promisify(execFile);

const EDIT_TOOLS = new Set(["edit", "write", "apply_patch"]);
const SHELL_TOOLS = new Set(["shell", "bash"]);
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

function parseGitStatusPorcelainZ(output: string): string[] {
  const entries = output.split("\0");
  const paths: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || entry.length < 4) continue;
    const status = entry.slice(0, 2);
    const filePath = entry.slice(3);
    if (filePath) paths.push(filePath);
    if (status[0] === "R" || status[0] === "C") {
      // Skip original path token emitted after rename/copy entries in -z mode.
      i++;
    }
  }
  return paths;
}

function getFileFingerprint(absPath: string): string | undefined {
  try {
    const st = statSync(absPath);
    if (!st.isFile()) return undefined;
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return undefined;
  }
}

async function scanDirtyFingerprints(
  root: string,
): Promise<Map<string, string>> {
  const current = new Map<string, string>();
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["status", "--porcelain=v1", "-z", "-uall"],
      { cwd: root, timeout: 10_000, maxBuffer: 10 * 1024 * 1024 },
    );
    for (const rawPath of parseGitStatusPorcelainZ(stdout)) {
      const rel = normalizeProjectPath(root, rawPath);
      if (!rel) continue;
      const fp = getFileFingerprint(resolve(root, rel));
      if (fp) current.set(rel, fp);
    }
  } catch {
    // Ignore transient git errors (e.g., non-git directory or lock contention).
  }
  return current;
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
    let lastCheckedFingerprints = new Map<string, string>();
    const seedReady = scanDirtyFingerprints(root).then((fingerprints) => {
      lastCheckedFingerprints = fingerprints;
    });
    const controller = new AbortController();

    const queueFile = (sessionID: string, rel: string) => {
      let files = changedBySession.get(sessionID);
      if (!files) {
        files = new Set();
        changedBySession.set(sessionID, files);
      }
      files.add(rel);
    };

    const syncDirtyFiles = async (sessionID: string) => {
      await seedReady;
      const current = await scanDirtyFingerprints(root);
      for (const rel of Array.from(lastCheckedFingerprints.keys())) {
        if (!current.has(rel)) {
          lastCheckedFingerprints.delete(rel);
        }
      }
      for (const [rel, fp] of current) {
        if (lastCheckedFingerprints.get(rel) !== fp) {
          queueFile(sessionID, rel);
        }
      }
    };

    await ctx.tool.hook("execute.after", async (event) => {
      if (event.status !== "completed") return;

      if (SHELL_TOOLS.has(event.tool)) {
        await syncDirtyFiles(event.sessionID);
        return;
      }

      if (!EDIT_TOOLS.has(event.tool)) return;

      const paths = extractFilePaths(event.tool, event.input);
      if (paths.length === 0) return;

      for (const rawPath of paths) {
        const rel = normalizeProjectPath(root, rawPath);
        if (!rel) continue;
        queueFile(event.sessionID, rel);
      }
    });

    const runCheck = async (sessionID: string) => {
      if (checkingSessions.has(sessionID)) return;
      await syncDirtyFiles(sessionID);
      const pending = changedBySession.get(sessionID);
      if (!pending || pending.size === 0) return;

      changedBySession.delete(sessionID);
      const files = Array.from(pending).filter((file) =>
        existsSync(resolve(root, file)),
      );
      if (files.length === 0) return;

      for (const file of files) {
        const fp = getFileFingerprint(resolve(root, file));
        if (fp) lastCheckedFingerprints.set(file, fp);
        else lastCheckedFingerprints.delete(file);
      }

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
