import { checkVerifyReceipt } from "./verify-receipt.mjs";

const MAX_UNWRAP_DEPTH = 5;

const GIT_VALUE_GLOBAL_FLAGS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--exec-path",
]);

const GIT_VALUE_GLOBAL_PREFIXES = [
  "--git-dir=",
  "--work-tree=",
  "--namespace=",
  "--super-prefix=",
  "--config-env=",
  "--exec-path=",
];

const GIT_BOOL_GLOBAL_FLAGS = new Set([
  "-p",
  "-P",
  "--paginate",
  "--no-pager",
  "--no-replace-objects",
  "--bare",
  "--no-lazy-fetch",
  "--no-optional-locks",
  "--literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
]);

const COMMIT_VALUE_FLAGS = new Set([
  "-m",
  "-F",
  "-C",
  "-c",
  "-u",
  "-t",
  "--message",
  "--file",
  "--reuse-message",
  "--reedit-message",
  "--fixup",
  "--squash",
  "--author",
  "--date",
  "--template",
  "--cleanup",
  "--trailer",
]);

const COMMIT_VALUE_SHORT_CHARS = new Set(["m", "F", "C", "c", "u", "t", "S"]);
const WRAPPER_COMMANDS = new Set(["command", "builtin", "exec", "nohup"]);
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;
const VERIFY_SCRIPT_REF =
  /(?:verify-receipt\.mjs|run-verify\.mjs|verify:attest|verify:receipt|task\s+verify|\bgit\b)/u;
const FORGED_SESSION_ENV =
  /(?:^|[\s;&|])(?:export\s+)?(?:OPENCODE_SESSION_ID|TUKE_AGENT_SESSION|ANTIGRAVITY_CONVERSATION_ID|ANTIGRAVITY_AGENT)=/u;
const EXPORT_SESSION_ENV =
  /(?:^|[\s;&|])export\s+(?:OPENCODE_SESSION_ID|TUKE_AGENT_SESSION|ANTIGRAVITY_CONVERSATION_ID|ANTIGRAVITY_AGENT)=/u;
const FORGED_VERIFIER_ENV =
  /(?:^|[\s;&|])(?:export\s+)?TUKE_VERIFIER_SESSION=/u;
const RECEIPT_WRITE_REDIRECT = />\s*\|?\s*["']?[^\s;&|]*verify-receipt\.json/u;
const HEREDOC_START_REGEX = /<<-?\s*['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?/gu;
const GH_GLOBAL_VALUE_FLAGS = new Set(["-R", "--repo", "-H", "--hostname"]);
const GH_READONLY_REPO_SUBCMDS = new Set([
  "view",
  "list",
  "clone",
  "gitignore",
  "license",
]);
const GH_READONLY_WORKFLOW_SUBCMDS = new Set(["list", "view"]);
const RECEIPT_MUTATING_CMD =
  /(?:^|[\s;&|])(?:\/[^\s;&|]*\/)?(?:tee|cp|mv|rm|truncate|dd|install|ln|chmod|chown|touch|sed\s+-i|perl\s+-i|python3?|node)\b/u;
const READ_ONLY_RECEIPT_CMD =
  /^(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*(?:\/[^\s]*\/)?(?:cat|head|tail|less|more|grep|rg|jq|stat|ls|wc)\b/u;
const ENV_READ_COMMANDS = new Set([
  "cat",
  "head",
  "tail",
  "less",
  "more",
  "nl",
  "tac",
  "rev",
  "od",
  "hexdump",
  "xxd",
  "strings",
  "base64",
  "bat",
  "batcat",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "ag",
  "ack",
  "sed",
  "awk",
  "gawk",
  "mawk",
  "cut",
  "sort",
  "uniq",
  "diff",
  "cmp",
  "comm",
  "source",
  ".",
  "cp",
  "tee",
]);
const INLINE_SCRIPT_COMMANDS = new Set([
  "node",
  "bun",
  "deno",
  "python",
  "python3",
  "perl",
  "ruby",
]);
const INLINE_EVAL_FLAGS = new Set([
  "-e",
  "--eval",
  "-p",
  "--print",
  "-c",
  "-E",
]);
const INPUT_REDIRECT_REGEX = /<\s*["']?([^\s;&|)'"`]+)["']?/gu;
const EMBEDDED_ENV_PATH_REGEX =
  /(?:^|['"`(\s/,=])((?:[^\s'"`(),=]*\/)?\.env(?:\.[A-Za-z0-9._-]+)?)(?=$|['"`)\s,;])/gu;
const SHELL_C_REGEX =
  /(?:^|[\s;&|])(?:\/[^\s;&|]*\/)?(?:sh|bash|zsh|dash)\s+(?:-[A-Za-z]+\s+)*-[A-Za-z]*c\s+(?:"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+))/gu;
const BACKTICK_REGEX = /`([^`]+)`/gu;

export const ENV_SECRET_DENY_REASON =
  "Reading .env secret files is forbidden; inspect .env.example or pass --env-file to Node in local dev.";

export function isProtectedEnvPath(filePath) {
  if (typeof filePath !== "string") return false;
  const trimmed = filePath.trim().replace(/^['"]|['"]$/gu, "");
  if (!trimmed) return false;
  const normalized = trimmed.replaceAll("\\", "/");
  const base = normalized.includes("/")
    ? normalized.slice(normalized.lastIndexOf("/") + 1)
    : normalized;
  return (
    base === ".env" || (base.startsWith(".env.") && base !== ".env.example")
  );
}

export function inspectAgentFileRead(filePath) {
  return isProtectedEnvPath(filePath) ? ENV_SECRET_DENY_REASON : undefined;
}

function stripQuotedText(segment) {
  return segment
    .replace(/"(?:\\.|[^"\\])*"/gu, '""')
    .replace(/'[^']*'/gu, "''");
}

function unescapeDoubleQuoted(text) {
  return text.replace(/\\(["\\$`])/gu, "$1");
}

function splitShellSegments(command) {
  const segments = [];
  let current = "";
  let quote = null;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      current += ch;
      if (ch === "\\" && quote === '"' && i + 1 < command.length) {
        current += command[i + 1];
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === "\\") {
      current += ch;
      if (i + 1 < command.length) {
        current += command[i + 1];
        i++;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ";" || ch === "\n") {
      segments.push(current);
      current = "";
      continue;
    }
    if (ch === "&" && command[i + 1] === "&") {
      segments.push(current);
      current = "";
      i++;
      continue;
    }
    if (ch === "|") {
      segments.push(current);
      current = "";
      if (command[i + 1] === "|") i++;
      continue;
    }
    current += ch;
  }

  if (current.length > 0) segments.push(current);
  return segments;
}

function tokenizeShellSegment(segment) {
  const tokens = [];
  let current = "";
  let inToken = false;
  let quote = null;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < segment.length) {
        const next = segment[i + 1];
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
          current += next;
          i++;
          continue;
        }
      }
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      inToken = true;
      continue;
    }

    if (ch === "\\") {
      if (i + 1 < segment.length) {
        current += segment[i + 1];
        i++;
        inToken = true;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = "";
        inToken = false;
      }
      continue;
    }
    current += ch;
    inToken = true;
  }

  if (inToken) tokens.push(current);
  return tokens;
}

function extractCommandSubstitutions(command) {
  const out = [];
  for (let i = 0; i < command.length - 1; i++) {
    if (command[i] === "$" && command[i + 1] === "(") {
      let depth = 1;
      let j = i + 2;
      let quote = null;
      while (j < command.length && depth > 0) {
        const ch = command[j];
        if (quote) {
          if (ch === "\\" && quote === '"') {
            j += 2;
            continue;
          }
          if (ch === quote) quote = null;
        } else if (ch === "'" || ch === '"') {
          quote = ch;
        } else if (ch === "(") {
          depth++;
        } else if (ch === ")") {
          depth--;
        }
        j++;
      }
      if (depth === 0) {
        out.push(command.slice(i + 2, j - 1));
      }
    }
  }
  return out;
}

function collectPayloads(command, depth = 0, out = []) {
  if (depth > MAX_UNWRAP_DEPTH || !command) return out;
  out.push(command);

  for (const match of command.matchAll(SHELL_C_REGEX)) {
    const inner =
      match[1] !== undefined
        ? unescapeDoubleQuoted(match[1])
        : (match[2] ?? match[3] ?? "");
    if (inner) collectPayloads(inner, depth + 1, out);
  }

  for (const match of command.matchAll(BACKTICK_REGEX)) {
    if (match[1]) collectPayloads(match[1], depth + 1, out);
  }

  for (const inner of extractCommandSubstitutions(command)) {
    if (inner) collectPayloads(inner, depth + 1, out);
  }

  return out;
}

function skipCommandWrappers(tokens) {
  let i = 0;

  while (i < tokens.length) {
    const tok = tokens[i];
    if (ENV_ASSIGNMENT.test(tok)) {
      i++;
      continue;
    }
    const base = tok.includes("/") ? tok.slice(tok.lastIndexOf("/") + 1) : tok;
    if (base === "env") {
      i++;
      while (
        i < tokens.length &&
        (tokens[i].startsWith("-") || ENV_ASSIGNMENT.test(tokens[i]))
      ) {
        if (tokens[i] === "-u" || tokens[i] === "-C") i += 2;
        else i++;
      }
      continue;
    }
    if (base === "command") {
      i++;
      while (i < tokens.length && tokens[i].startsWith("-")) {
        if (tokens[i] === "-v" || tokens[i] === "-V") return -1;
        i++;
      }
      continue;
    }
    if (WRAPPER_COMMANDS.has(base)) {
      i++;
      continue;
    }
    if (base === "nice") {
      i++;
      if (tokens[i] === "-n" && tokens[i + 1]) i += 2;
      continue;
    }
    if (base === "timeout") {
      i++;
      while (i < tokens.length && tokens[i].startsWith("-")) {
        if (tokens[i] === "-s" || tokens[i] === "-k") i += 2;
        else i++;
      }
      if (i < tokens.length) i++;
      continue;
    }
    break;
  }

  return i;
}

function resolveUnwrappedCommand(tokens) {
  const index = skipCommandWrappers(tokens);
  if (index < 0 || index >= tokens.length) return null;
  const cmdTok = tokens[index];
  const cmdBase = cmdTok.includes("/")
    ? cmdTok.slice(cmdTok.lastIndexOf("/") + 1)
    : cmdTok;
  return { index, cmdBase, args: tokens.slice(index + 1) };
}

function segmentReadsProtectedEnv(trimmed, tokens) {
  for (const match of trimmed.matchAll(INPUT_REDIRECT_REGEX)) {
    if (isProtectedEnvPath(match[1])) return true;
  }

  const unwrapped = resolveUnwrappedCommand(tokens);
  if (!unwrapped) return false;
  const { cmdBase, args } = unwrapped;

  if (ENV_READ_COMMANDS.has(cmdBase)) {
    return args.some((arg) => {
      if (isProtectedEnvPath(arg)) return true;
      const eqIdx = arg.indexOf("=");
      return eqIdx > 0 && isProtectedEnvPath(arg.slice(eqIdx + 1));
    });
  }

  if (INLINE_SCRIPT_COMMANDS.has(cmdBase)) {
    const isNodeRuntime =
      cmdBase === "node" || cmdBase === "bun" || cmdBase === "deno";
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (
        isNodeRuntime &&
        (arg === "--env-file" || arg === "--env-file-if-exists")
      ) {
        i++;
        continue;
      }
      if (
        isNodeRuntime &&
        (arg.startsWith("--env-file=") ||
          arg.startsWith("--env-file-if-exists="))
      ) {
        continue;
      }
      if (INLINE_EVAL_FLAGS.has(arg) && args[i + 1]) {
        for (const match of args[i + 1].matchAll(EMBEDDED_ENV_PATH_REGEX)) {
          if (isProtectedEnvPath(match[1])) return true;
        }
        i++;
        continue;
      }
      if (isProtectedEnvPath(arg)) return true;
    }
  }

  return false;
}

function parseGitInvocation(tokens) {
  let i = skipCommandWrappers(tokens);
  if (i < 0 || i >= tokens.length) return null;
  const cmdTok = tokens[i];
  const cmdBase = cmdTok.includes("/")
    ? cmdTok.slice(cmdTok.lastIndexOf("/") + 1)
    : cmdTok;
  if (cmdBase !== "git") return null;
  i++;

  const globalStart = i;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (GIT_VALUE_GLOBAL_FLAGS.has(tok)) {
      i += 2;
      continue;
    }
    if (
      (tok.startsWith("-C") || tok.startsWith("-c")) &&
      tok.length > 2 &&
      !tok.startsWith("--")
    ) {
      i++;
      continue;
    }
    if (GIT_VALUE_GLOBAL_PREFIXES.some((prefix) => tok.startsWith(prefix))) {
      i++;
      continue;
    }
    if (GIT_BOOL_GLOBAL_FLAGS.has(tok)) {
      i++;
      continue;
    }
    break;
  }

  const globalTokens = tokens.slice(globalStart, i);
  const subcmd = tokens[i];
  if (subcmd !== "commit" && subcmd !== "push") return null;

  return {
    subcmd,
    globalTokens,
    args: tokens.slice(i + 1),
  };
}

function hasShortNoVerifyChar(tok) {
  // Walk short flag cluster until a value-taking flag character (e.g. -anm"fix")
  for (let j = 1; j < tok.length; j++) {
    const ch = tok[j];
    if (COMMIT_VALUE_SHORT_CHARS.has(ch)) {
      return false;
    }
    if (ch === "n") {
      return true;
    }
  }
  return false;
}

function hasBypassFlag(subcmd, globalTokens, args) {
  if (globalTokens.some((tok) => /core\.hooksPath/iu.test(tok))) {
    return true;
  }

  for (let i = 0; i < args.length; i++) {
    const tok = args[i];
    if (tok === "--") break;

    if (COMMIT_VALUE_FLAGS.has(tok)) {
      i++;
      continue;
    }
    if (tok.startsWith("--")) {
      if (tok.startsWith("--message=") || tok.startsWith("--file=")) {
        continue;
      }
      if (/^--no-verif\w*$/u.test(tok) || /core\.hooksPath/iu.test(tok)) {
        return true;
      }
      continue;
    }
    if (tok.startsWith("-") && tok.length > 1) {
      if (subcmd === "commit" && hasShortNoVerifyChar(tok)) {
        return true;
      }
      continue;
    }
    if (/core\.hooksPath/iu.test(tok)) {
      return true;
    }
  }

  return false;
}

function stripHeredocBodies(command) {
  const lines = command.split("\n");
  const out = [];
  let activeDelimiter = null;

  for (const line of lines) {
    if (activeDelimiter !== null) {
      if (line.trim() === activeDelimiter) {
        activeDelimiter = null;
      }
      continue;
    }
    out.push(line);
    const unquoted = stripQuotedText(line);
    for (const match of unquoted.matchAll(HEREDOC_START_REGEX)) {
      if (match[1]) {
        activeDelimiter = match[1];
        break;
      }
    }
  }

  return out.join("\n");
}

function inspectGhInvocation(tokens) {
  let i = skipCommandWrappers(tokens);
  if (i < 0 || i >= tokens.length) return undefined;
  const cmdTok = tokens[i];
  const cmdBase = cmdTok.includes("/")
    ? cmdTok.slice(cmdTok.lastIndexOf("/") + 1)
    : cmdTok;
  if (cmdBase !== "gh") return undefined;
  i++;

  while (i < tokens.length) {
    const tok = tokens[i];
    if (GH_GLOBAL_VALUE_FLAGS.has(tok)) {
      i += 2;
      continue;
    }
    if (
      tok.startsWith("--repo=") ||
      tok.startsWith("--hostname=") ||
      ((tok.startsWith("-R") || tok.startsWith("-H")) && tok.length > 2)
    ) {
      i++;
      continue;
    }
    if (tok === "--help" || tok === "--version") return undefined;
    break;
  }

  const category = tokens[i];
  const rest = tokens.slice(i + 1);
  if (!category) return undefined;

  if (
    category === "label" ||
    category === "ruleset" ||
    category === "secret" ||
    category === "variable"
  ) {
    return `Managing GitHub ${category}s via \`gh ${category}\` is forbidden for coding agents.`;
  }

  if (category === "pr") {
    const action = rest.find((t) => !t.startsWith("-")) ?? "";
    if (action === "merge") {
      if (rest.includes("--admin")) {
        return "Bypassing branch rulesets via `gh pr merge --admin` is forbidden for coding agents.";
      }
      const hasSquash = rest.some(
        (t) =>
          t === "--squash" ||
          (t.startsWith("-") &&
            !t.startsWith("--") &&
            t.slice(1).includes("s")),
      );
      const hasForbiddenMethod = rest.some(
        (t) =>
          t === "--merge" ||
          t === "--rebase" ||
          (t.startsWith("-") &&
            !t.startsWith("--") &&
            (t.slice(1).includes("m") || t.slice(1).includes("r"))),
      );
      if (!hasSquash || hasForbiddenMethod) {
        return "Pull request merges by coding agents must use `--squash` (never `--merge`, `--rebase`, or `--admin`).";
      }
      return undefined;
    }
    if (action === "review") {
      const approves = rest.some(
        (t) =>
          t === "--approve" ||
          t === "-a" ||
          (t.startsWith("-") &&
            !t.startsWith("--") &&
            !t.startsWith("-b") &&
            !t.startsWith("-F") &&
            t.slice(1).includes("a")),
      );
      if (approves) {
        return "Approving pull requests via `gh pr review --approve` is forbidden for coding agents.";
      }
    }
    const touchesLabels = rest.some(
      (t) =>
        t === "--add-label" ||
        t.startsWith("--add-label=") ||
        t === "--remove-label" ||
        t.startsWith("--remove-label=") ||
        t === "--label" ||
        t.startsWith("--label=") ||
        t === "-l" ||
        (t.startsWith("-l") && !t.startsWith("--")),
    );
    if (touchesLabels) {
      return "Modifying pull request labels via `gh pr` is forbidden for coding agents; policy override labels must be applied by a human reviewer.";
    }
    return undefined;
  }

  if (category === "repo") {
    const action = rest.find((t) => !t.startsWith("-")) ?? "";
    if (action && !GH_READONLY_REPO_SUBCMDS.has(action)) {
      return `Mutating repository settings via \`gh repo ${action}\` is forbidden for coding agents.`;
    }
    return undefined;
  }

  if (category === "workflow") {
    const action = rest.find((t) => !t.startsWith("-")) ?? "";
    if (action && !GH_READONLY_WORKFLOW_SUBCMDS.has(action)) {
      return `Mutating or dispatching workflows via \`gh workflow ${action}\` is forbidden for coding agents.`;
    }
    return undefined;
  }

  if (category === "api") {
    let explicitMethod = null;
    let impliesPost = false;
    let hasGraphqlMutation = false;

    for (let j = 0; j < rest.length; j++) {
      const tok = rest[j];
      if ((tok === "-X" || tok === "--method") && rest[j + 1]) {
        explicitMethod = rest[++j].toUpperCase();
        continue;
      }
      if (tok.startsWith("--method=")) {
        explicitMethod = tok.slice("--method=".length).toUpperCase();
        continue;
      }
      if (tok.startsWith("-X") && tok.length > 2 && !tok.startsWith("--")) {
        explicitMethod = tok.slice(2).toUpperCase();
        continue;
      }
      if (
        tok === "-f" ||
        tok === "--raw-field" ||
        tok === "-F" ||
        tok === "--field" ||
        tok.startsWith("-f") ||
        tok.startsWith("-F") ||
        tok.startsWith("--raw-field=") ||
        tok.startsWith("--field=") ||
        tok === "--input" ||
        tok.startsWith("--input=")
      ) {
        impliesPost = true;
        const val =
          tok === "-f" ||
          tok === "-F" ||
          tok === "--raw-field" ||
          tok === "--field" ||
          tok === "--input"
            ? (rest[j + 1] ?? "")
            : tok;
        if (/\bmutation\b/iu.test(val)) {
          hasGraphqlMutation = true;
        }
        if (
          (tok === "-f" ||
            tok === "-F" ||
            tok === "--raw-field" ||
            tok === "--field" ||
            tok === "--input") &&
          rest[j + 1]
        ) {
          j++;
        }
      }
    }

    const effectiveMethod = explicitMethod ?? (impliesPost ? "POST" : "GET");
    if (
      hasGraphqlMutation ||
      (effectiveMethod !== "GET" && effectiveMethod !== "HEAD")
    ) {
      return "Mutating GitHub API calls via `gh api` are forbidden for coding agents; use local git commits/pushes and read-only GET queries.";
    }
  }

  return undefined;
}

export function inspectAgentShellCommand(root, command, options = {}) {
  const committerSessionId = options.committerSessionId ?? null;
  const payloads = collectPayloads(command);

  const sanitizedPayloads = payloads.map((p) =>
    stripQuotedText(stripHeredocBodies(p)),
  );
  if (sanitizedPayloads.some((p) => FORGED_VERIFIER_ENV.test(p))) {
    return "Forging TUKE_VERIFIER_SESSION in shell commands is forbidden.";
  }
  const anyForgedEnv = sanitizedPayloads.some((p) =>
    FORGED_SESSION_ENV.test(p),
  );
  const anyExportedSessionEnv = sanitizedPayloads.some((p) =>
    EXPORT_SESSION_ENV.test(p),
  );
  const anyVerifyRef = payloads.some((p) => VERIFY_SCRIPT_REF.test(p));
  if (anyExportedSessionEnv || (anyForgedEnv && anyVerifyRef)) {
    return "Forging OPENCODE_SESSION_ID, TUKE_AGENT_SESSION, ANTIGRAVITY_CONVERSATION_ID, or ANTIGRAVITY_AGENT for verification or git commands is forbidden.";
  }

  for (const payload of payloads) {
    const commandLinesOnly = stripHeredocBodies(payload);
    for (const rawSegment of splitShellSegments(commandLinesOnly)) {
      const trimmed = rawSegment.trim();
      if (!trimmed) continue;

      if (
        trimmed.includes("verify-receipt.json") &&
        (RECEIPT_WRITE_REDIRECT.test(trimmed) ||
          (!READ_ONLY_RECEIPT_CMD.test(trimmed) &&
            RECEIPT_MUTATING_CMD.test(trimmed)))
      ) {
        return "Directly modifying or deleting .cache/verify-receipt.json is forbidden. Run `task verify` and have the `verifier` subagent run `pnpm verify:attest`.";
      }

      const tokens = tokenizeShellSegment(trimmed);
      if (segmentReadsProtectedEnv(trimmed, tokens)) {
        return ENV_SECRET_DENY_REASON;
      }

      const ghViolation = inspectGhInvocation(tokens);
      if (ghViolation) {
        return ghViolation;
      }

      const git = parseGitInvocation(tokens);
      if (!git) continue;

      if (hasBypassFlag(git.subcmd, git.globalTokens, git.args)) {
        return "Bypassing git verification hooks (--no-verify / -n / core.hooksPath) is forbidden. Run `task verify` and commit normally.";
      }

      const receipt = checkVerifyReceipt(root, {
        committerSessionId,
        agentMode: true,
        forPush: git.subcmd === "push",
      });
      if (!receipt.ok) {
        return `Cannot run \`git ${git.subcmd}\`: ${receipt.reason}`;
      }
    }
  }

  return undefined;
}
