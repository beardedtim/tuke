// biome-ignore lint/correctness/noUndeclaredDependencies: provided by the OpenCode runtime
import { Plugin } from "@opencode/plugin";
import { checkVerifyReceipt } from "../../../scripts/verify-receipt.mjs";

const SHELL_TOOLS = new Set(["shell", "bash"]);
const COMMAND_SPLIT = /\s*(?:&&|\|\||;|\n|\|)\s*/u;
const GIT_COMMIT_OR_PUSH =
  /^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*git(?:\s+(?:-C|-c)\s+\S+)*\s+(?<subcmd>commit|push)\b(?<args>.*)$/u;

function stripQuotedText(segment: string): string {
  return segment
    .replace(/"(?:\\.|[^"\\])*"/gu, '""')
    .replace(/'[^']*'/gu, "''");
}

function inspectShellCommand(
  root: string,
  command: string,
): string | undefined {
  for (const rawSegment of command.split(COMMAND_SPLIT)) {
    const trimmed = rawSegment.trim();
    if (!trimmed) continue;

    const sanitized = stripQuotedText(trimmed);
    const match = GIT_COMMIT_OR_PUSH.exec(sanitized);
    if (!match?.groups?.subcmd) continue;

    const subcmd = match.groups.subcmd;
    const args = match.groups.args ?? "";

    if (
      /--no-verify\b/u.test(args) ||
      /core\.hooksPath/u.test(sanitized) ||
      (subcmd === "commit" &&
        /(?:^|\s)-(?!m\b)[A-Za-z]*n[A-Za-z]*\b/u.test(args))
    ) {
      return "Bypassing git verification hooks (--no-verify / -n / core.hooksPath) is forbidden. Run `task verify` and commit normally.";
    }

    const receipt = checkVerifyReceipt(root, { forPush: subcmd === "push" });
    if (!receipt.ok) {
      return `Cannot run \`git ${subcmd}\`: ${receipt.reason}`;
    }
  }

  return undefined;
}

export default Plugin.define({
  id: "verify-gate",
  async setup(ctx) {
    const root = ctx.location.directory;

    await ctx.shell.hook("create.before", (event) => {
      event.env.TUKE_AGENT_SESSION = "1";
    });

    await ctx.permission.hook("evaluate", (event) => {
      if (!SHELL_TOOLS.has(event.action)) return;
      for (const resource of event.resources) {
        const violation = inspectShellCommand(root, resource);
        if (violation) {
          event.effect = "deny";
          event.message = violation;
          return;
        }
      }
    });

    await ctx.tool.hook("execute.before", (event) => {
      if (!SHELL_TOOLS.has(event.tool)) return;
      const input = event.input as { command?: unknown } | undefined;
      if (!input || typeof input.command !== "string") return;

      const violation = inspectShellCommand(root, input.command);
      if (violation) {
        throw new Error(violation);
      }
    });
  },
});
