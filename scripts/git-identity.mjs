import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { isAgentSession } from "./verify-receipt.mjs";

export const AGENT_GIT_NAME = "beardedtim-agent";
export const AGENT_GIT_EMAIL = "coding-agent@mck-p.com";
export const AGENT_GIT_IDENT = `${AGENT_GIT_NAME} <${AGENT_GIT_EMAIL}>`;

const GIT_INVOCATION_PATTERN =
  /(?:^|[\s;&|(`])(?:\/[\w./-]+\/)?(?:git|gh)(?=$|[\s;&|)`])/u;

export function shellSingleQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

export function getAgentSshKeyPath(homeDir = homedir()) {
  return join(homeDir, ".ssh", "id_ed25519_machine");
}

export function getAgentGhConfigDir(homeDir = homedir()) {
  return join(homeDir, ".config", "gh-agent");
}

export function getAgentGitEnv(homeDir = homedir()) {
  const sshKeyPath = getAgentSshKeyPath(homeDir);
  return {
    GIT_AUTHOR_NAME: AGENT_GIT_NAME,
    GIT_AUTHOR_EMAIL: AGENT_GIT_EMAIL,
    GIT_COMMITTER_NAME: AGENT_GIT_NAME,
    GIT_COMMITTER_EMAIL: AGENT_GIT_EMAIL,
    GIT_SSH_COMMAND: `ssh -i ${sshKeyPath} -o IdentitiesOnly=yes`,
    GH_CONFIG_DIR: getAgentGhConfigDir(homeDir),
  };
}

export function formatAgentGitExportPrefix(homeDir = homedir()) {
  const gitEnv = getAgentGitEnv(homeDir);
  const assignments = Object.entries(gitEnv).map(
    ([key, value]) => `${key}=${shellSingleQuote(value)}`,
  );
  return `export ${assignments.join(" ")}`;
}

export function hasGitInvocation(commandLine) {
  return (
    typeof commandLine === "string" && GIT_INVOCATION_PATTERN.test(commandLine)
  );
}

export function injectAgentGitEnv(commandLine, homeDir = homedir()) {
  if (!hasGitInvocation(commandLine)) {
    return { rewritten: false, commandLine };
  }

  const prefix = formatAgentGitExportPrefix(homeDir);
  if (commandLine.startsWith(`${prefix}\n`)) {
    return { rewritten: false, commandLine };
  }

  return {
    rewritten: true,
    commandLine: `${prefix}\n${commandLine}`,
  };
}

function readGitVar(rootDir, variableName, env) {
  return execFileSync("git", ["var", variableName], {
    cwd: rootDir,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function matchesExpectedIdent(ident) {
  return ident.startsWith(`${AGENT_GIT_IDENT} `);
}

export function checkAgentGitIdentity(rootDir = process.cwd(), options = {}) {
  const env = options.env ?? process.env;
  if (!isAgentSession(env)) {
    return { ok: true, skipped: true };
  }

  const remediation = `Set agent identity before running git: ${formatAgentGitExportPrefix(options.homeDir)}`;
  let authorIdent = "";
  let committerIdent = "";

  try {
    authorIdent = readGitVar(rootDir, "GIT_AUTHOR_IDENT", env);
    committerIdent = readGitVar(rootDir, "GIT_COMMITTER_IDENT", env);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      skipped: false,
      authorIdent,
      committerIdent,
      reason: `unable to resolve git author/committer identity (${detail}). ${remediation}`,
    };
  }

  const authorMatches = matchesExpectedIdent(authorIdent);
  const committerMatches = matchesExpectedIdent(committerIdent);
  if (authorMatches && committerMatches) {
    return {
      ok: true,
      skipped: false,
      authorIdent,
      committerIdent,
    };
  }

  const mismatches = [];
  if (!authorMatches) mismatches.push(`GIT_AUTHOR_IDENT="${authorIdent}"`);
  if (!committerMatches) {
    mismatches.push(`GIT_COMMITTER_IDENT="${committerIdent}"`);
  }

  return {
    ok: false,
    skipped: false,
    authorIdent,
    committerIdent,
    reason: `coding agent git operations must use "${AGENT_GIT_IDENT}" (got ${mismatches.join(", ")}). ${remediation}`,
  };
}

const isMainModule =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMainModule) {
  const args = process.argv.slice(2);
  const cmd = args[0];
  if (cmd !== "check") {
    console.error("Usage: node scripts/git-identity.mjs check [--hook=<name>]");
    process.exit(1);
  }

  const hookArg = args.find((arg) => arg.startsWith("--hook="));
  const label = hookArg ? hookArg.slice("--hook=".length) : "git-identity";
  const result = checkAgentGitIdentity(process.cwd());
  if (!result.ok) {
    console.error(`✗ ${label}: ${result.reason}`);
    process.exit(1);
  }
}
