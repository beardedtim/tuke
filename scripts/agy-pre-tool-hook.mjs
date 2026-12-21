import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { injectAgentGitEnv } from "./git-identity.mjs";

export function handlePreToolUse(payload, options = {}) {
  const toolName = payload?.toolCall?.name;
  const commandLine = payload?.toolCall?.args?.CommandLine;

  if (toolName !== "run_command" || typeof commandLine !== "string") {
    return { decision: "allow" };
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
