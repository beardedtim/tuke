import { homedir } from "node:os";
import { join } from "node:path";
// biome-ignore lint/correctness/noUndeclaredDependencies: provided by the OpenCode runtime
import { Plugin } from "@opencode/plugin";

const AGENT_NAME = "beardedtim-agent";
const AGENT_EMAIL = "coding-agent@mck-p.com";
const SSH_KEY = join(homedir(), ".ssh", "id_ed25519_machine");
const GH_CONFIG_DIR = join(homedir(), ".config", "gh-agent");

export default Plugin.define({
  id: "git-identity",
  async setup(ctx) {
    await ctx.shell.hook("create.before", (event) => {
      event.env.GIT_AUTHOR_NAME = AGENT_NAME;
      event.env.GIT_AUTHOR_EMAIL = AGENT_EMAIL;
      event.env.GIT_COMMITTER_NAME = AGENT_NAME;
      event.env.GIT_COMMITTER_EMAIL = AGENT_EMAIL;
      event.env.GIT_SSH_COMMAND = `ssh -i ${SSH_KEY} -o IdentitiesOnly=yes`;
      event.env.GH_CONFIG_DIR = GH_CONFIG_DIR;
    });
  },
});
