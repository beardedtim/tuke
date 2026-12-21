import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { injectAgentGitEnv } from "./git-identity.mjs";
import {
  inspectAgentFileRead,
  inspectAgentShellCommand,
} from "./verify-gate-guard.mjs";

const FILE_READ_TOOLS = new Set(["read_file", "view_file"]);

function resolveHookRootDir(payload, options) {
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

  const commandLine = args?.CommandLine;
  if (toolName !== "run_command" || typeof commandLine !== "string") {
    return { decision: "allow" };
  }

  const rootDir = resolveHookRootDir(payload, options);
  const committerSessionId =
    typeof payload?.conversationId === "string" &&
    payload.conversationId.trim().length > 0
      ? payload.conversationId.trim()
      : null;

  const violation = inspectAgentShellCommand(rootDir, commandLine, {
    committerSessionId,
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
  let payload = null;
  try {
    const raw = readFileSync(0, "utf8").trim();
    if (raw.length > 0) {
      payload = JSON.parse(raw);
    }
  } catch {
    process.stdout.write(`${JSON.stringify({ decision: "allow" })}\n`);
    process.exit(0);
  }

  const result = handlePreToolUse(payload);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
