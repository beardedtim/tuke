// biome-ignore lint/correctness/noUndeclaredDependencies: provided by the OpenCode runtime
import { Plugin } from "@opencode/plugin";
import {
  inspectAgentFileRead,
  inspectAgentShellCommand,
} from "../../../scripts/verify-gate-guard.mjs";

const SHELL_TOOLS = new Set(["shell", "bash"]);
const READ_TOOLS = new Set(["read"]);

export default Plugin.define({
  id: "verify-gate",
  async setup(ctx) {
    const root = ctx.location.directory;

    await ctx.shell.hook("create.before", (event) => {
      event.env.TUKE_AGENT_SESSION = "1";
    });

    await ctx.permission.hook("evaluate", (event) => {
      if (READ_TOOLS.has(event.action)) {
        for (const resource of event.resources) {
          const violation = inspectAgentFileRead(resource);
          if (violation) {
            event.effect = "deny";
            event.message = violation;
            return;
          }
        }
        return;
      }

      if (!SHELL_TOOLS.has(event.action)) return;
      for (const resource of event.resources) {
        const violation = inspectAgentShellCommand(root, resource, {
          committerSessionId: event.sessionID,
        });
        if (violation) {
          event.effect = "deny";
          event.message = violation;
          return;
        }
      }
    });

    await ctx.tool.hook("execute.before", (event) => {
      if (READ_TOOLS.has(event.tool)) {
        const input = event.input as
          | { filePath?: unknown; path?: unknown }
          | undefined;
        const target =
          typeof input?.filePath === "string"
            ? input.filePath
            : typeof input?.path === "string"
              ? input.path
              : undefined;
        const violation = inspectAgentFileRead(target);
        if (violation) {
          throw new Error(violation);
        }
        return;
      }

      if (!SHELL_TOOLS.has(event.tool)) return;
      const input = event.input as { command?: unknown } | undefined;
      if (!input || typeof input.command !== "string") return;

      const violation = inspectAgentShellCommand(root, input.command, {
        committerSessionId: event.sessionID,
      });
      if (violation) {
        throw new Error(violation);
      }
    });
  },
});
