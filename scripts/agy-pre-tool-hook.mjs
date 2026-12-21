import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { injectAgentGitEnv } from "./git-identity.mjs";
import {
  inspectAgentFileRead,
  inspectAgentShellCommand,
} from "./verify-gate-guard.mjs";
import { computeWorkingTreeHash } from "./verify-receipt.mjs";

const FILE_READ_TOOLS = new Set(["read_file", "view_file"]);
const FILE_WRITE_TOOLS = new Set(["edit_file", "write_file"]);

export const VERIFIER_WRITE_DENY_REASON =
  "Verifier sessions are read-only and may not edit or write repository files.";

export function resolveHookRootDir(payload, options = {}) {
  if (typeof options.rootDir === "string" && options.rootDir.length > 0) {
    return options.rootDir;
  }
  if (typeof payload?.cwd === "string" && payload.cwd.length > 0) {
    return payload.cwd;
  }
  const firstWorkspace = payload?.workspacePaths?.[0];
  if (typeof firstWorkspace === "string" && firstWorkspace.length > 0) {
    return firstWorkspace;
  }
  return resolve(process.cwd(), "..");
}

export function runHookCli(handler, fallbackResult) {
  let payload = null;
  try {
    const raw = readFileSync(0, "utf8").trim();
    if (raw.length > 0) {
      payload = JSON.parse(raw);
    }
  } catch {
    process.stdout.write(`${JSON.stringify(fallbackResult)}\n`);
    process.exit(0);
  }

  const result = handler(payload);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

function resolveConversationId(payload) {
  return typeof payload?.conversationId === "string" &&
    payload.conversationId.trim().length > 0
    ? payload.conversationId.trim()
    : null;
}

export function inspectAgentFileWrite(rootDir, options = {}) {
  const env = options.env ?? process.env;
  if (env.TUKE_VERIFIER_SESSION === "1") {
    return VERIFIER_WRITE_DENY_REASON;
  }

  const conversationId = options.conversationId ?? null;
  if (!conversationId) return undefined;

  const receiptPath = resolve(rootDir, ".cache/verify-receipt.json");
  if (!existsSync(receiptPath)) return undefined;

  let saved;
  try {
    saved = JSON.parse(readFileSync(receiptPath, "utf8"));
  } catch {
    return undefined;
  }

  if (saved?.schemaVersion !== 2) return undefined;

  if (
    saved.verifier?.sessionId &&
    conversationId === saved.verifier.sessionId
  ) {
    return VERIFIER_WRITE_DENY_REASON;
  }

  if (
    saved.runnerSessionId &&
    conversationId !== saved.runnerSessionId &&
    !saved.verifier
  ) {
    try {
      const current = computeWorkingTreeHash(rootDir);
      if (current.treeHash === saved.treeHash) {
        return VERIFIER_WRITE_DENY_REASON;
      }
    } catch {
      return undefined;
    }
  }

  return undefined;
}

export function handlePreToolUse(payload, options = {}) {
  const toolName = payload?.toolCall?.name;
  const args = payload?.toolCall?.args;

  if (FILE_READ_TOOLS.has(toolName)) {
    const targetPath =
      args?.Path ?? args?.AbsolutePath ?? args?.path ?? args?.filePath;
    const violation = inspectAgentFileRead(targetPath);
    if (violation) {
      return { decision: "deny", reason: violation };
    }
    return { decision: "allow" };
  }

  const rootDir = resolveHookRootDir(payload, options);
  const conversationId = resolveConversationId(payload);

  if (FILE_WRITE_TOOLS.has(toolName)) {
    const violation = inspectAgentFileWrite(rootDir, {
      conversationId,
      env: options.env,
    });
    if (violation) {
      return { decision: "deny", reason: violation };
    }
    return { decision: "allow" };
  }

  const commandLine = args?.CommandLine;
  if (toolName !== "run_command" || typeof commandLine !== "string") {
    return { decision: "allow" };
  }

  const violation = inspectAgentShellCommand(rootDir, commandLine, {
    committerSessionId: conversationId,
  });
  if (violation) {
    return { decision: "deny", reason: violation };
  }

  const rewritten = injectAgentGitEnv(commandLine, options.homeDir);
  if (!rewritten.rewritten) {
    return { decision: "allow" };
  }

  return {
    decision: "allow",
    overwrite: {
      CommandLine: rewritten.commandLine,
    },
  };
}

const isMainModule =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMainModule) {
  runHookCli(handlePreToolUse, { decision: "allow" });
}
