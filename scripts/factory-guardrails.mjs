import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { scanTypeScriptSource } from "./check-architecture.mjs";
import { collectMutationReportFiles } from "./check-diff-mutations.mjs";
import { AGENT_GIT_EMAIL, AGENT_GIT_NAME } from "./git-identity.mjs";
import { collectProofFacts } from "./proof-collect.mjs";
import {
  getProofArtifactsDir,
  getProofDir,
  sanitizeProofSlug,
} from "./proof-paths.mjs";
import { renderProofBundle } from "./proof-render.mjs";
import { validateAttestation, validateWalkthrough } from "./proof-validate.mjs";

export const OVERRIDE_LABELS = {
  harness: "allow-harness-edit",
  twin: "allow-twin-edit",
  test: "allow-test-edit",
  needsReview: "allow-needs-review",
};

const ALL_OVERRIDE_LABELS = Object.values(OVERRIDE_LABELS);

const GOVERNED_DOC_EXACT = new Set([
  ".docs/ARCHITECTURE.md",
  ".docs/VERIFICATION.md",
  ".docs/GIT_WORKFLOW.md",
]);

const HARNESS_EXACT = new Set([
  "AGENTS.md",
  "opencode.json",
  "Taskfile.yml",
  ".suppressions.txt",
  "biome.json",
  "knip.json",
  ".jscpd.json",
  "tsconfig.base.json",
  "pnpm-workspace.yaml",
  "pnpm-lock.yaml",
  "package.json",
  ".gitignore",
]);

const HARNESS_PREFIXES = [
  ".github/",
  "scripts/",
  ".githooks/",
  ".agents/",
  ".opencode/",
];

const TWIN_PREFIXES = ["services/together-twin/", "infra/"];
const COMPOSE_FILE_RE = /^compose\.[^/]+\.ya?ml$/u;
const SUB_PACKAGE_JSON_RE = /(?:^|\/)package\.json$/u;
const TSCONFIG_FILE_RE = /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/u;
const GATE_CONFIG_FILE_RE =
  /(?:^|\/)(?:(?:stryker|vitest|playwright)\.config\.[cm]?[jt]sx?|stryker\.config\.json)$/u;

const TEST_OR_SPEC_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const E2E_ORACLE_SUPPORT_RE =
  /^apps\/web\/e2e\/(?:fixtures|telemetry|global-setup|proof-artifacts)\.ts$/u;

const FOCUS_CALL_RE =
  /\b(?:(?:it|test|describe)\s*\.\s*only|fit|fdescribe)\s*\(/gu;
const SKIP_CALL_RE =
  /\b(?:(?:it|test|describe)\s*\.\s*(?:skip|todo|fixme)|xit|xtest|xdescribe)\s*\(/gu;
const TEST_CASE_CALL_RE = /\b(?:it|test)\s*(?:\.\s*each\s*\([^)]*\)\s*)?\(/gu;
const ASSERTION_TOKEN_RE = /\b(?:expect|assert)\b/gu;
const TRACE_EVIDENCE_RE = /^trace:[0-9a-f]{32}$/u;

export function normalizeRepoRelPath(rawPath) {
  return String(rawPath ?? "")
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.\//u, "")
    .replace(/^\/+/u, "")
    .replace(/\/+$/u, "");
}

export function isGovernedDocPath(relPath) {
  const norm = normalizeRepoRelPath(relPath);
  return (
    GOVERNED_DOC_EXACT.has(norm) ||
    norm === ".docs/change-proof" ||
    norm.startsWith(".docs/change-proof/")
  );
}

export function isProofEnvelopePath(relPath) {
  const norm = normalizeRepoRelPath(relPath);
  return norm === ".proof" || norm.startsWith(".proof/");
}

export function isFastPathDocOrTicketPath(relPath) {
  const norm = normalizeRepoRelPath(relPath);
  if (!norm || isGovernedDocPath(norm)) {
    return false;
  }
  return (
    norm === ".docs" ||
    norm.startsWith(".docs/") ||
    norm === ".tickets" ||
    norm.startsWith(".tickets/")
  );
}

export function classifyProtectedPath(relPath) {
  const norm = normalizeRepoRelPath(relPath);
  if (!norm) return null;

  if (
    HARNESS_EXACT.has(norm) ||
    isGovernedDocPath(norm) ||
    HARNESS_PREFIXES.some(
      (prefix) => norm === prefix.slice(0, -1) || norm.startsWith(prefix),
    ) ||
    SUB_PACKAGE_JSON_RE.test(norm) ||
    TSCONFIG_FILE_RE.test(norm) ||
    GATE_CONFIG_FILE_RE.test(norm)
  ) {
    return "harness";
  }

  if (
    COMPOSE_FILE_RE.test(norm) ||
    TWIN_PREFIXES.some(
      (prefix) => norm === prefix.slice(0, -1) || norm.startsWith(prefix),
    )
  ) {
    return "twin";
  }

  return null;
}

export function isAgentActor(identity) {
  if (typeof identity !== "string") return false;
  const lower = identity.trim().toLowerCase();
  if (!lower) return false;
  return (
    lower === AGENT_GIT_NAME.toLowerCase() ||
    lower.includes(AGENT_GIT_NAME.toLowerCase()) ||
    lower.includes(AGENT_GIT_EMAIL.toLowerCase()) ||
    lower.endsWith("[bot]") ||
    lower.includes("[bot]") ||
    lower === "github-actions"
  );
}

export function verifyHumanOverrideLabels({
  activeLabels = [],
  issueEvents = [],
} = {}) {
  const activeSet = new Set(
    activeLabels
      .map((item) => (typeof item === "string" ? item : item?.name))
      .filter((name) => typeof name === "string" && name.trim().length > 0),
  );

  const verified = new Set();
  const rejected = [];

  for (const labelName of ALL_OVERRIDE_LABELS) {
    if (!activeSet.has(labelName)) continue;

    let latestLabeledEvent = null;
    for (const ev of issueEvents) {
      if (ev?.event === "labeled" && ev?.label?.name === labelName) {
        latestLabeledEvent = ev;
      }
    }

    const actorLogin = latestLabeledEvent?.actor?.login ?? "";
    const actorType = latestLabeledEvent?.actor?.type ?? "";
    if (
      !latestLabeledEvent ||
      !actorLogin ||
      actorType === "Bot" ||
      isAgentActor(actorLogin)
    ) {
      rejected.push({
        label: labelName,
        actor: actorLogin || "unknown",
        reason: latestLabeledEvent
          ? `label "${labelName}" was applied by non-human actor "${actorLogin}"`
          : `label "${labelName}" has no verified human "labeled" issue event`,
      });
      continue;
    }

    verified.add(labelName);
  }

  return { verified, rejected };
}

function buildGithubApiHeaders(token) {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

export async function fetchAllIssueEvents({
  apiBaseUrl = process.env.GITHUB_API_URL || "https://api.github.com",
  repository,
  issueNumber,
  token,
  fetchImpl = globalThis.fetch,
}) {
  if (
    !repository ||
    !issueNumber ||
    !token ||
    typeof fetchImpl !== "function"
  ) {
    return [];
  }
  const events = [];
  const cleanBase = apiBaseUrl.replace(/\/+$/u, "");
  for (let page = 1; page <= 10; page++) {
    const url = `${cleanBase}/repos/${repository}/issues/${issueNumber}/events?per_page=100&page=${page}`;
    const res = await fetchImpl(url, {
      headers: buildGithubApiHeaders(token),
    });
    if (!res.ok) {
      throw new Error(
        `GitHub Issue Events API returned HTTP ${res.status} for ${repository}#${issueNumber}`,
      );
    }
    const batch = await res.json();
    if (!Array.isArray(batch) || batch.length === 0) break;
    events.push(...batch);
    if (batch.length < 100) break;
  }
  return events;
}

export async function fetchMergedPullForCommit({
  apiBaseUrl = process.env.GITHUB_API_URL || "https://api.github.com",
  repository,
  commitSha,
  token,
  fetchImpl = globalThis.fetch,
}) {
  if (!repository || !commitSha || !token || typeof fetchImpl !== "function") {
    return null;
  }
  const cleanBase = apiBaseUrl.replace(/\/+$/u, "");
  const url = `${cleanBase}/repos/${repository}/commits/${commitSha}/pulls`;
  const res = await fetchImpl(url, {
    headers: buildGithubApiHeaders(token),
  });
  if (!res.ok) {
    throw new Error(
      `GitHub Commit Pulls API returned HTTP ${res.status} for ${repository}@${commitSha.slice(0, 12)}`,
    );
  }
  const pulls = await res.json();
  if (!Array.isArray(pulls) || pulls.length === 0) return null;

  const merged =
    pulls.find((pr) => pr?.merged_at && pr?.merge_commit_sha === commitSha) ??
    pulls.find((pr) => Boolean(pr?.merged_at));
  if (!merged) return null;

  return {
    prNumber: String(merged.number ?? ""),
    prAuthor: merged.user?.login ?? "",
    activeLabels: (merged.labels ?? []).map((l) => l?.name).filter(Boolean),
  };
}

export function countTestMetrics(sourceText) {
  const { codeOnly } = scanTypeScriptSource(String(sourceText ?? ""));
  const focusMatches = Array.from(codeOnly.matchAll(FOCUS_CALL_RE));
  const skipMatches = Array.from(codeOnly.matchAll(SKIP_CALL_RE));
  const testMatches = Array.from(codeOnly.matchAll(TEST_CASE_CALL_RE));
  const assertionMatches = Array.from(codeOnly.matchAll(ASSERTION_TOKEN_RE));
  return {
    focusCount: focusMatches.length,
    skipCount: skipMatches.length,
    testCount: testMatches.length,
    assertionCount: assertionMatches.length,
  };
}

function readFileAtGitRef(rootDir, gitRef, relPath) {
  try {
    return execFileSync("git", ["show", `${gitRef}:${relPath}`], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

function readHeadOrWorktreeFile(rootDir, headRef, relPath) {
  if (!headRef || headRef === "WORKTREE") {
    const abs = resolve(rootDir, relPath);
    return existsSync(abs) ? readFileSync(abs, "utf8") : null;
  }
  return readFileAtGitRef(rootDir, headRef, relPath);
}

export function collectDiffNameStatus(rootDir, baseRef, headRef = "HEAD") {
  const rangeArgs =
    !headRef || headRef === "WORKTREE" ? [baseRef] : [`${baseRef}..${headRef}`];
  const raw = execFileSync(
    "git",
    ["diff", "--no-renames", "--name-status", "-z", ...rangeArgs],
    { cwd: rootDir, encoding: "utf8" },
  );
  const tokens = raw.split("\0").filter(Boolean);
  const entries = [];
  for (let i = 0; i < tokens.length; i += 2) {
    const status = tokens[i]?.[0] ?? "M";
    const file = normalizeRepoRelPath(tokens[i + 1] ?? "");
    if (file) {
      entries.push({ status, file });
    }
  }

  if (!headRef || headRef === "WORKTREE") {
    const untracked = execFileSync(
      "git",
      ["ls-files", "-z", "--others", "--exclude-standard"],
      { cwd: rootDir, encoding: "utf8" },
    )
      .split("\0")
      .filter(Boolean)
      .map(normalizeRepoRelPath);
    const seen = new Set(entries.map((e) => e.file));
    for (const file of untracked) {
      if (file && !seen.has(file)) {
        entries.push({ status: "A", file });
      }
    }
  }

  return entries;
}

export function evaluateTestRatchet(
  rootDir,
  {
    baseRef,
    headRef = "HEAD",
    diffEntries,
    isAgentChange = true,
    allowTestEdit = false,
    allowHarnessEdit = false,
  },
) {
  const entries =
    diffEntries ?? collectDiffNameStatus(rootDir, baseRef, headRef);
  const violations = [];
  const canEditTests = allowTestEdit || allowHarnessEdit;

  for (const { status, file } of entries) {
    if (E2E_ORACLE_SUPPORT_RE.test(file) && isAgentChange && !canEditTests) {
      violations.push(
        `${file}: modifying E2E oracle support file requires human "${OVERRIDE_LABELS.test}" (or "${OVERRIDE_LABELS.harness}") approval.`,
      );
      continue;
    }

    if (!TEST_OR_SPEC_RE.test(file)) continue;

    if (status === "D") {
      if (isAgentChange && !canEditTests) {
        violations.push(
          `${file}: deleting pre-existing test file is blocked by the test ratchet (requires human "${OVERRIDE_LABELS.test}" label).`,
        );
      }
      continue;
    }

    const headSource = readHeadOrWorktreeFile(rootDir, headRef, file);
    if (headSource === null) continue;
    const headMetrics = countTestMetrics(headSource);

    if (headMetrics.focusCount > 0) {
      violations.push(
        `${file}: focused tests (.only / fit / fdescribe) are forbidden (${headMetrics.focusCount} found).`,
      );
    }

    const baseSource =
      status === "A" || !baseRef
        ? null
        : readFileAtGitRef(rootDir, baseRef, file);
    const baseMetrics = baseSource ? countTestMetrics(baseSource) : null;
    const addedSkips =
      headMetrics.skipCount - (baseMetrics ? baseMetrics.skipCount : 0);

    if (addedSkips > 0 && (isAgentChange ? !canEditTests : false)) {
      violations.push(
        `${file}: adding skipped/todo/fixme tests (+${addedSkips}) is blocked by the test ratchet (requires human "${OVERRIDE_LABELS.test}" label).`,
      );
    }

    if (baseMetrics && isAgentChange && !canEditTests) {
      if (headMetrics.testCount < baseMetrics.testCount) {
        violations.push(
          `${file}: test case count dropped from ${baseMetrics.testCount} to ${headMetrics.testCount} (requires human "${OVERRIDE_LABELS.test}" label).`,
        );
      }
      if (headMetrics.assertionCount < baseMetrics.assertionCount) {
        violations.push(
          `${file}: assertion count dropped from ${baseMetrics.assertionCount} to ${headMetrics.assertionCount} (requires human "${OVERRIDE_LABELS.test}" label).`,
        );
      }
    }
  }

  return {
    ok: violations.length === 0,
    violations,
  };
}

export function detectAgentChangeInGit(
  rootDir,
  {
    eventName = "local",
    prAuthor = "",
    githubActor = "",
    baseRef = null,
    headRef = "HEAD",
  } = {},
) {
  if (eventName === "push") {
    return isAgentActor(githubActor);
  }

  if (isAgentActor(prAuthor)) {
    return true;
  }

  if (baseRef) {
    try {
      const range =
        !headRef || headRef === "WORKTREE"
          ? `${baseRef}..HEAD`
          : `${baseRef}..${headRef}`;
      const logOut = execFileSync(
        "git",
        ["log", "--format=%an <%ae>%n%cn <%ce>", range],
        { cwd: rootDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      );
      if (logOut.split(/\r?\n/u).some((line) => isAgentActor(line))) {
        return true;
      }
    } catch {
      // Ignore git log failures when baseRef === HEAD.
    }
  }

  return false;
}

export function evaluateFactoryPolicy(
  rootDir,
  {
    baseRef,
    headRef = "HEAD",
    eventName = "pull_request",
    prAuthor = "",
    githubActor = "",
    isAgentChange: explicitAgentChange,
    verifiedLabels = new Set(),
    rejectedLabels = [],
  },
) {
  const isAgentChange =
    typeof explicitAgentChange === "boolean"
      ? explicitAgentChange
      : detectAgentChangeInGit(rootDir, {
          eventName,
          prAuthor,
          githubActor,
          baseRef,
          headRef,
        });

  const allowHarnessEdit =
    !isAgentChange || verifiedLabels.has(OVERRIDE_LABELS.harness);
  const allowTwinEdit =
    !isAgentChange ||
    allowHarnessEdit ||
    verifiedLabels.has(OVERRIDE_LABELS.twin);
  const allowTestEdit =
    !isAgentChange ||
    allowHarnessEdit ||
    verifiedLabels.has(OVERRIDE_LABELS.test);
  const allowNeedsReview =
    !isAgentChange ||
    allowHarnessEdit ||
    verifiedLabels.has(OVERRIDE_LABELS.needsReview);

  const diffEntries = baseRef
    ? collectDiffNameStatus(rootDir, baseRef, headRef)
    : [];
  const violations = [];

  for (const rej of rejectedLabels) {
    violations.push(`Rejected override label: ${rej.reason}.`);
  }

  if (isAgentChange) {
    const harnessTouched = [];
    const twinTouched = [];

    for (const { file } of diffEntries) {
      const kind = classifyProtectedPath(file);
      if (kind === "harness" && !allowHarnessEdit) {
        harnessTouched.push(file);
      } else if (kind === "twin" && !allowTwinEdit) {
        twinTouched.push(file);
      }
    }

    if (harnessTouched.length > 0) {
      violations.push(
        `Agent changes touched protected harness/law/config files without human "${OVERRIDE_LABELS.harness}" approval: ${harnessTouched.join(", ")}`,
      );
    }
    if (twinTouched.length > 0) {
      violations.push(
        `Agent changes touched protected digital-twin/infra oracle files without human "${OVERRIDE_LABELS.twin}" (or "${OVERRIDE_LABELS.harness}") approval: ${twinTouched.join(", ")}`,
      );
    }
  }

  if (baseRef) {
    const ratchet = evaluateTestRatchet(rootDir, {
      baseRef,
      headRef,
      diffEntries,
      isAgentChange,
      allowTestEdit,
      allowHarnessEdit,
    });
    violations.push(...ratchet.violations);
  }

  return {
    ok: violations.length === 0,
    isAgentChange,
    allowHarnessEdit,
    allowTwinEdit,
    allowTestEdit,
    allowNeedsReview,
    changedCount: diffEntries.length,
    violations,
  };
}

export function resolveCiBaseSha(
  rootDir,
  { eventName = "", baseRef = "", beforeSha = "" } = {},
) {
  const zeroSha = "0".repeat(40);
  if (eventName === "pull_request" && baseRef) {
    const candidate = baseRef.startsWith("origin/")
      ? baseRef
      : `origin/${baseRef}`;
    try {
      return execFileSync("git", ["merge-base", candidate, "HEAD"], {
        cwd: rootDir,
        encoding: "utf8",
      }).trim();
    } catch {
      return candidate;
    }
  }
  if (eventName === "push" && beforeSha && beforeSha !== zeroSha) {
    try {
      execFileSync("git", ["cat-file", "-e", `${beforeSha}^{commit}`], {
        cwd: rootDir,
        stdio: "ignore",
      });
      return beforeSha;
    } catch {
      return null;
    }
  }
  for (const candidate of ["origin/main", "main"]) {
    try {
      const mb = execFileSync("git", ["merge-base", candidate, "HEAD"], {
        cwd: rootDir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      const head = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: rootDir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (mb && mb !== head) return mb;
      if (mb && eventName === "local") return "HEAD";
    } catch {
      // Try next candidate.
    }
  }
  return eventName === "local" ? "HEAD" : null;
}

export function syncTrackedProofEnvelope(rootDir, treeHash) {
  const bundleDir = getProofDir(rootDir, treeHash);
  const wtSrc = join(bundleDir, "walkthrough.json");
  const attSrc = join(bundleDir, "attestation.json");
  const proofOutDir = resolve(rootDir, ".proof");
  mkdirSync(proofOutDir, { recursive: true });

  const exported = {};
  if (existsSync(wtSrc)) {
    const dest = join(proofOutDir, "walkthrough.json");
    cpSync(wtSrc, dest);
    exported.walkthroughPath = ".proof/walkthrough.json";
  }
  if (existsSync(attSrc)) {
    const dest = join(proofOutDir, "attestation.json");
    cpSync(attSrc, dest);
    exported.attestationPath = ".proof/attestation.json";
  }
  return exported;
}

export function hydrateCiProofArtifacts(
  rootDir,
  treeHash,
  {
    ciArtifactsDir = ".cache/ci-proof-artifacts",
    mutationShardsDir = ".cache/mutation-shards",
  } = {},
) {
  const targetArtifactsDir = getProofArtifactsDir(rootDir, treeHash);
  mkdirSync(targetArtifactsDir, { recursive: true });

  const srcCiAbs = resolve(rootDir, ciArtifactsDir);
  if (existsSync(srcCiAbs)) {
    for (const sub of ["coverage", "playwright", "telemetry"]) {
      const subSrc = join(srcCiAbs, sub);
      if (existsSync(subSrc)) {
        cpSync(subSrc, join(targetArtifactsDir, sub), { recursive: true });
      }
    }
  }

  const shardFiles = collectMutationReportFiles(
    resolve(rootDir, mutationShardsDir),
  );
  const byPkgReport = new Map();
  for (let shardIdx = 0; shardIdx < shardFiles.length; shardIdx++) {
    const shardFile = shardFiles[shardIdx];
    const parsed = JSON.parse(readFileSync(shardFile, "utf8"));
    if (typeof parsed?.pkgDir !== "string" || !parsed?.report) continue;

    // Namespace shard-local Stryker test IDs ("0", "1", ...) before merging so
    // two shards mutating files in the same package never clobber killedBy lookups.
    const prefix = `s${shardIdx}:`;
    const scopedFiles = {};
    for (const [fileName, fileResult] of Object.entries(
      parsed.report.files ?? {},
    )) {
      scopedFiles[fileName] = {
        ...fileResult,
        mutants: (fileResult?.mutants ?? []).map((m) => ({
          ...m,
          ...(Array.isArray(m?.killedBy)
            ? { killedBy: m.killedBy.map((id) => `${prefix}${id}`) }
            : {}),
          ...(Array.isArray(m?.coveredBy)
            ? { coveredBy: m.coveredBy.map((id) => `${prefix}${id}`) }
            : {}),
        })),
      };
    }

    const scopedTestFiles = {};
    for (const [testFile, def] of Object.entries(
      parsed.report.testFiles ?? {},
    )) {
      scopedTestFiles[testFile] = {
        ...def,
        tests: (def?.tests ?? []).map((t) => ({
          ...t,
          id: `${prefix}${t.id}`,
        })),
      };
    }

    const prev = byPkgReport.get(parsed.pkgDir);
    if (!prev) {
      byPkgReport.set(parsed.pkgDir, {
        ...structuredClone(parsed.report),
        files: scopedFiles,
        testFiles: scopedTestFiles,
      });
      continue;
    }
    prev.files = { ...(prev.files ?? {}), ...scopedFiles };
    prev.testFiles = { ...(prev.testFiles ?? {}) };
    for (const [testFile, def] of Object.entries(scopedTestFiles)) {
      const existing = prev.testFiles[testFile];
      if (!existing) {
        prev.testFiles[testFile] = def;
      } else {
        prev.testFiles[testFile] = {
          ...existing,
          tests: [...(existing.tests ?? []), ...(def.tests ?? [])],
        };
      }
    }
  }

  for (const [pkgDir, mergedReport] of byPkgReport) {
    const mutDestDir = join(
      targetArtifactsDir,
      "mutations",
      sanitizeProofSlug(pkgDir),
    );
    mkdirSync(mutDestDir, { recursive: true });
    writeFileSync(
      join(mutDestDir, "mutation.json"),
      `${JSON.stringify(mergedReport, null, 2)}\n`,
      "utf8",
    );
  }

  return targetArtifactsDir;
}

export function rebindPortableEvidenceIds(evidenceIds, facts) {
  if (!Array.isArray(evidenceIds)) return [];
  const available = new Set(facts?.evidenceIndex ?? []);
  const cleanTraceId =
    facts?.telemetry &&
    facts.telemetry.errorSpanCount === 0 &&
    facts.telemetry.exceptionLogCount === 0 &&
    Array.isArray(facts.telemetry.traces) &&
    facts.telemetry.traces.length > 0
      ? facts.telemetry.traces[0].evidenceId
      : null;

  const rebound = [];
  for (const id of evidenceIds) {
    if (available.has(id)) {
      rebound.push(id);
      continue;
    }
    if (TRACE_EVIDENCE_RE.test(id) && cleanTraceId) {
      rebound.push(cleanTraceId);
      continue;
    }
    if (id === "workflow:act-smoke" && available.has("workflow:actionlint")) {
      rebound.push("workflow:actionlint");
      continue;
    }
    rebound.push(id);
  }

  return Array.from(new Set(rebound));
}

export function buildCiStepSummaryMarkdown({
  verdict,
  treeHash,
  facts,
  isAgentChange,
  explainedCount,
  totalEdits,
  verifierSessionId,
  errors,
}) {
  const lines = [
    "## Change Proof Summary",
    "",
    `| Metric | Value |`,
    `| --- | --- |`,
    `| **Verdict** | \`${verdict}\` |`,
    `| **Tree Hash** | \`${treeHash.slice(0, 16)}...\` |`,
    `| **Author Mode** | ${isAgentChange ? "Agent (`beardedtim-agent`)" : "Human"} |`,
    `| **Explained Edits** | ${explainedCount}/${totalEdits} |`,
    `| **Diff Coverage** | Statements ${facts.coverage.statementPct.toFixed(1)}% / Branches ${facts.coverage.branchPct.toFixed(1)}% |`,
    `| **Diff Mutations** | ${facts.mutations.detected}/${facts.mutations.total} (${facts.mutations.scorePct.toFixed(1)}%) |`,
    `| **Verifier Session** | \`${verifierSessionId || "n/a"}\` |`,
  ];

  if (errors.length > 0) {
    lines.push("", "### Blocking Issues", "");
    for (const err of errors) {
      lines.push(`- ${err}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

export function verifyCiProofBundle(
  rootDir,
  {
    snapshot,
    baseRef = null,
    isAgentChange = false,
    allowNeedsReview = false,
    workflowLintPassed = false,
    ciArtifactsDir = ".cache/ci-proof-artifacts",
    mutationShardsDir = ".cache/mutation-shards",
  },
) {
  const treeHash = snapshot.treeHash;
  const artifactsDir = hydrateCiProofArtifacts(rootDir, treeHash, {
    ciArtifactsDir,
    mutationShardsDir,
  });

  const ciReceipt = {
    schemaVersion: 2,
    head: snapshot.head,
    fileCount: snapshot.fileCount,
    treeHash,
    baseRef,
    verifiedAt: new Date().toISOString(),
    runnerSessionId: "ci-clean-room",
    steps: {
      codeCheck: { ok: true, durationMs: 0 },
      coverage: { ok: true, durationMs: 0 },
      mutations: { ok: true, durationMs: 0 },
      e2e: { ok: true, durationMs: 0 },
      ...(workflowLintPassed
        ? {
            workflows: {
              ok: true,
              skipped: false,
              durationMs: 0,
              actionlint: true,
              act: false,
            },
          }
        : {}),
    },
    verifier: null,
  };

  const { facts } = collectProofFacts(rootDir, {
    snapshot,
    baseRef,
    artifactsDir,
    runnerSessionId: "ci-clean-room",
    status: "pass",
    receipt: ciReceipt,
    recordHistory: false,
  });

  ciReceipt.steps.coverage = {
    ok: facts.coverage.ok,
    durationMs: 0,
    statementPct: facts.coverage.statementPct,
    branchPct: facts.coverage.branchPct,
  };
  ciReceipt.steps.mutations = {
    ok: facts.mutations.ok,
    durationMs: 0,
    scorePct: facts.mutations.scorePct,
    detected: facts.mutations.detected,
    total: facts.mutations.total,
  };

  const proofDir = getProofDir(rootDir, treeHash);
  const trackedWtPath = resolve(rootDir, ".proof/walkthrough.json");
  const trackedAttPath = resolve(rootDir, ".proof/attestation.json");
  const hasTrackedWt = existsSync(trackedWtPath);
  const hasTrackedAtt = existsSync(trackedAttPath);

  const errors = [];
  if (!hasTrackedWt || !hasTrackedAtt) {
    const rendered = renderProofBundle(rootDir, treeHash, {
      receipt: ciReceipt,
    });
    if (isAgentChange) {
      if (!hasTrackedWt) {
        errors.push(
          "Missing .proof/walkthrough.json on agent PR. Run `task verify`, author `walkthrough.json` covering 100% of `facts.edits[]`, and run `pnpm verify:attest` so `.proof/` is committed.",
        );
      }
      if (!hasTrackedAtt) {
        errors.push(
          "Missing .proof/attestation.json on agent PR. Spawn the separate-session `verifier` subagent to run `pnpm verify:attest` and commit `.proof/attestation.json`.",
        );
      }
    }
    const summaryMarkdown = buildCiStepSummaryMarkdown({
      verdict: isAgentChange ? "BLOCKED" : "STAGE 1 (HUMAN)",
      treeHash,
      facts,
      isAgentChange,
      explainedCount: 0,
      totalEdits: facts.edits.length,
      verifierSessionId: null,
      errors,
    });
    return {
      ok: !isAgentChange,
      verdict: isAgentChange ? "BLOCKED" : rendered.verdict,
      dashboardPath: rendered.htmlPath,
      dashboardRelPath: rendered.htmlRelPath,
      errors,
      summaryMarkdown,
    };
  }

  let rawWt;
  let rawAtt;
  try {
    rawWt = JSON.parse(readFileSync(trackedWtPath, "utf8"));
  } catch (err) {
    errors.push(`Invalid JSON in .proof/walkthrough.json (${err.message})`);
  }
  try {
    rawAtt = JSON.parse(readFileSync(trackedAttPath, "utf8"));
  } catch (err) {
    errors.push(`Invalid JSON in .proof/attestation.json (${err.message})`);
  }

  let verifierSessionId = null;
  if (rawWt && rawAtt && errors.length === 0) {
    if (rawWt.treeHash !== treeHash) {
      errors.push(
        `.proof/walkthrough.json treeHash (${rawWt.treeHash}) does not match clean-room working tree (${treeHash}).`,
      );
    }
    if (rawAtt.treeHash !== treeHash) {
      errors.push(
        `.proof/attestation.json treeHash (${rawAtt.treeHash}) does not match clean-room working tree (${treeHash}).`,
      );
    }
    verifierSessionId =
      typeof rawAtt.sessionId === "string" ? rawAtt.sessionId.trim() : "";
    if (!verifierSessionId) {
      errors.push(".proof/attestation.json is missing verifier sessionId.");
    } else if (
      rawWt.authorSessionId &&
      verifierSessionId === String(rawWt.authorSessionId).trim()
    ) {
      errors.push(
        `Self-attestation detected in .proof/: attestation.sessionId ("${verifierSessionId}") matches walkthrough.authorSessionId.`,
      );
    }

    const reboundWt = {
      ...rawWt,
      claims: Array.isArray(rawWt.claims)
        ? rawWt.claims.map((claim) => ({
            ...claim,
            evidenceIds: rebindPortableEvidenceIds(claim?.evidenceIds, facts),
          }))
        : rawWt.claims,
    };
    const reboundAtt = {
      ...rawAtt,
      scorecard: Array.isArray(rawAtt.scorecard)
        ? rawAtt.scorecard.map((row) => ({
            ...row,
            evidenceIds: rebindPortableEvidenceIds(row?.evidenceIds, facts),
          }))
        : rawAtt.scorecard,
    };

    const wtCheck = validateWalkthrough(reboundWt, facts);
    if (!wtCheck.ok) {
      errors.push(
        `Walkthrough validation failed: ${wtCheck.errors.join("; ")}`,
      );
    }
    const attCheck = validateAttestation(reboundAtt, facts);
    if (!attCheck.ok) {
      errors.push(
        `Attestation validation failed: ${attCheck.errors.join("; ")}`,
      );
    }

    writeFileSync(
      join(proofDir, "walkthrough.json"),
      `${JSON.stringify(reboundWt, null, 2)}\n`,
      "utf8",
    );
    writeFileSync(
      join(proofDir, "attestation.json"),
      `${JSON.stringify(reboundAtt, null, 2)}\n`,
      "utf8",
    );

    if (errors.length === 0) {
      ciReceipt.verifier = {
        status: reboundAtt.status,
        treeHash,
        sessionId: verifierSessionId,
        summary: reboundAtt.summary,
        attestedAt: reboundAtt.attestedAt,
        attestationPath: `.verification/${treeHash}/attestation.json`,
      };
    }
  }

  // Refresh facts.receipt with verifier snapshot for accurate dashboard rendering
  writeFileSync(
    join(proofDir, "facts.json"),
    `${JSON.stringify({ ...facts, receipt: ciReceipt }, null, 2)}\n`,
    "utf8",
  );
  const rendered = renderProofBundle(rootDir, treeHash, { receipt: ciReceipt });

  if (rendered.verdict === "BLOCKED" && errors.length === 0) {
    errors.push(
      "Change Proof derived verdict is BLOCKED (check walkthrough edit accounting and verifier attestation).",
    );
  } else if (
    rendered.verdict === "NEEDS REVIEW" &&
    isAgentChange &&
    !allowNeedsReview
  ) {
    errors.push(
      `Change Proof derived verdict is NEEDS REVIEW on an agent PR (surviving mutants or attention items require human "${OVERRIDE_LABELS.needsReview}" or "${OVERRIDE_LABELS.harness}" approval).`,
    );
  }

  const summaryMarkdown = buildCiStepSummaryMarkdown({
    verdict: rendered.verdict,
    treeHash,
    facts,
    isAgentChange,
    explainedCount: rendered.viewModel.explainedCount,
    totalEdits: rendered.viewModel.totalEdits,
    verifierSessionId,
    errors,
  });

  return {
    ok: errors.length === 0,
    verdict: rendered.verdict,
    dashboardPath: rendered.htmlPath,
    dashboardRelPath: rendered.htmlRelPath,
    errors,
    summaryMarkdown,
  };
}

function writeGithubOutputs(outputFile, pairs) {
  if (!outputFile) return;
  const lines = Object.entries(pairs).map(([k, v]) => `${k}=${v}`);
  appendFileSync(outputFile, `${lines.join("\n")}\n`, "utf8");
}

async function runCli(argv = process.argv.slice(2)) {
  const rootDir = process.cwd();
  const subcmd = argv[0] ?? "check";

  if (subcmd === "export-proof") {
    const receiptPath = resolve(rootDir, ".cache/verify-receipt.json");
    const explicitHash = argv[1];
    let treeHash = explicitHash;
    if (!treeHash) {
      if (!existsSync(receiptPath)) {
        process.stderr.write(
          "✗ No .cache/verify-receipt.json found. Run `task verify` first or pass a treeHash.\n",
        );
        return 1;
      }
      treeHash = JSON.parse(readFileSync(receiptPath, "utf8")).treeHash;
    }
    const exported = syncTrackedProofEnvelope(rootDir, treeHash);
    if (!exported.walkthroughPath) {
      process.stderr.write(
        `✗ Missing .verification/${treeHash}/walkthrough.json; nothing exported to .proof/.\n`,
      );
      return 1;
    }
    process.stdout.write(
      `✓ Exported Change Proof envelope for ${treeHash.slice(0, 12)} (${Object.values(exported).join(", ")}).\n`,
    );
    return 0;
  }

  if (subcmd === "ci-gate" || subcmd === "check") {
    const eventName =
      process.env.EVENT_NAME || (subcmd === "ci-gate" ? "push" : "local");
    const baseSha = resolveCiBaseSha(rootDir, {
      eventName,
      baseRef: process.env.BASE_REF || "",
      beforeSha: process.env.BEFORE_SHA || "",
    });

    let activeLabels = [];
    let prAuthor = process.env.PR_AUTHOR || "";
    let prNumber = process.env.PR_NUMBER || "";
    if (
      process.env.GITHUB_EVENT_PATH &&
      existsSync(process.env.GITHUB_EVENT_PATH)
    ) {
      try {
        const payload = JSON.parse(
          readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"),
        );
        if (payload?.pull_request) {
          prAuthor ||= payload.pull_request.user?.login ?? "";
          prNumber ||= String(payload.pull_request.number ?? "");
          activeLabels = (payload.pull_request.labels ?? [])
            .map((l) => l?.name)
            .filter(Boolean);
        }
      } catch {
        // Ignore malformed event payloads outside GitHub Actions.
      }
    }

    if (
      eventName === "push" &&
      activeLabels.length === 0 &&
      isAgentActor(process.env.GITHUB_ACTOR || "") &&
      process.env.GITHUB_TOKEN &&
      process.env.GITHUB_REPOSITORY
    ) {
      let commitSha = process.env.GITHUB_SHA || "";
      if (!commitSha) {
        try {
          commitSha = execFileSync("git", ["rev-parse", "HEAD"], {
            cwd: rootDir,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
          }).trim();
        } catch {
          commitSha = "";
        }
      }
      const mergedPull = await fetchMergedPullForCommit({
        repository: process.env.GITHUB_REPOSITORY,
        commitSha,
        token: process.env.GITHUB_TOKEN,
      });
      if (mergedPull) {
        prNumber ||= mergedPull.prNumber;
        prAuthor ||= mergedPull.prAuthor;
        activeLabels = mergedPull.activeLabels;
      }
    }

    let issueEvents = [];
    if (
      (eventName === "pull_request" || eventName === "push") &&
      activeLabels.some((l) => ALL_OVERRIDE_LABELS.includes(l)) &&
      process.env.GITHUB_TOKEN &&
      process.env.GITHUB_REPOSITORY &&
      prNumber
    ) {
      issueEvents = await fetchAllIssueEvents({
        repository: process.env.GITHUB_REPOSITORY,
        issueNumber: prNumber,
        token: process.env.GITHUB_TOKEN,
      });
    }

    const { verified, rejected } = verifyHumanOverrideLabels({
      activeLabels,
      issueEvents,
    });

    const headRef = subcmd === "check" ? "WORKTREE" : "HEAD";
    const explicitAgent = argv.includes("--agent")
      ? true
      : argv.includes("--human")
        ? false
        : undefined;

    const policy = evaluateFactoryPolicy(rootDir, {
      baseRef: baseSha,
      headRef,
      eventName,
      prAuthor,
      githubActor: process.env.GITHUB_ACTOR || "",
      ...(explicitAgent !== undefined ? { isAgentChange: explicitAgent } : {}),
      verifiedLabels: verified,
      rejectedLabels: rejected,
    });

    writeGithubOutputs(process.env.GITHUB_OUTPUT, {
      is_agent_change: String(policy.isAgentChange),
      allow_harness_edit: String(policy.allowHarnessEdit),
      allow_twin_edit: String(policy.allowTwinEdit),
      allow_test_edit: String(policy.allowTestEdit),
      allow_needs_review: String(policy.allowNeedsReview),
      harness_pin_mode:
        eventName === "pull_request" && !policy.allowHarnessEdit
          ? "harness"
          : "none",
      twin_pin_mode:
        eventName === "pull_request" &&
        !policy.allowTwinEdit &&
        !policy.allowHarnessEdit
          ? "twin"
          : "none",
    });

    if (!policy.ok) {
      process.stderr.write("✗ Factory policy gate failed:\n");
      for (const v of policy.violations) {
        process.stderr.write(`  - ${v}\n`);
      }
      return 1;
    }

    process.stdout.write(
      `✓ Factory policy gate passed (agent=${policy.isAgentChange}, changed=${policy.changedCount}, base=${baseSha ? baseSha.slice(0, 12) : "none"}).\n`,
    );
    return 0;
  }

  if (subcmd === "ci-proof") {
    const { computeWorkingTreeHash } = await import("./verify-receipt.mjs");
    const snapshot = computeWorkingTreeHash(rootDir);
    const baseSha = resolveCiBaseSha(rootDir, {
      eventName: process.env.EVENT_NAME || "pull_request",
      baseRef: process.env.BASE_REF || "",
      beforeSha: process.env.BEFORE_SHA || "",
    });
    const isAgentChange = process.env.IS_AGENT_CHANGE === "true";
    const allowNeedsReview = process.env.ALLOW_NEEDS_REVIEW === "true";
    const workflowLintPassed = process.env.WORKFLOW_LINT_PASSED === "true";

    const res = verifyCiProofBundle(rootDir, {
      snapshot,
      baseRef: baseSha,
      isAgentChange,
      allowNeedsReview,
      workflowLintPassed,
    });

    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `${res.summaryMarkdown}\n`,
        "utf8",
      );
    }
    writeGithubOutputs(process.env.GITHUB_OUTPUT, {
      proof_dir: relative(rootDir, dirname(res.dashboardPath)).replaceAll(
        "\\",
        "/",
      ),
      proof_verdict: res.verdict,
    });

    if (!res.ok) {
      process.stderr.write(
        `✗ CI Change Proof verification failed (verdict: ${res.verdict}):\n`,
      );
      for (const err of res.errors) {
        process.stderr.write(`  - ${err}\n`);
      }
      return 1;
    }

    process.stdout.write(
      `✓ CI Change Proof bundle verified (${res.verdict}): ${res.dashboardRelPath}\n`,
    );
    return 0;
  }

  process.stderr.write(
    `Unknown subcommand "${subcmd}". Expected check | ci-gate | ci-proof | export-proof.\n`,
  );
  return 1;
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  runCli().then(
    (code) => {
      if (code !== 0) process.exit(code);
    },
    (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`✗ factory-guardrails: ${msg}\n`);
      process.exit(1);
    },
  );
}
