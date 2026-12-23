import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { handlePostToolUse } from "./agy-post-tool-hook.mjs";
import {
  handlePreToolUse,
  VERIFIER_WRITE_DENY_REASON,
} from "./agy-pre-tool-hook.mjs";
import {
  evaluateDiffCoverage,
  persistCoverageArtifact,
} from "./check-diff-coverage.mjs";
import {
  classifyMutantContext,
  collectPackageTestHashes,
  detectNodeVitestPool,
  evaluateMutationReport,
  filterByPackageFiles,
  formatPassingSurvivorsNotice,
  getIncrementalMetaPath,
  mergeMutationReports,
  parseMutationCliArgs,
  partitionByPackageShard,
  persistMutationArtifact,
  reconcileIncrementalCache,
  resolveStrykerConcurrency,
  writeIncrementalCacheMeta,
} from "./check-diff-mutations.mjs";
import {
  computeTransitiveDependents,
  planFileChecks,
  resolveCanonicalFiles,
} from "./check-files.mjs";
import { hasGithubChanges } from "./check-workflows.mjs";
import {
  collectChangedPaths,
  collectChangedTestableFiles,
  isEligibleTestableSource,
  parseUnifiedDiffChangedLines,
} from "./git-diff-lines.mjs";
import {
  AGENT_GIT_EMAIL,
  AGENT_GIT_IDENT,
  AGENT_GIT_NAME,
  checkAgentGitIdentity,
  formatAgentGitExportPrefix,
  hasGitInvocation,
  injectAgentGitEnv,
} from "./git-identity.mjs";
import {
  getProofArtifactsDir,
  getProofDir,
  persistProofArtifactCopy,
  resolveProofArtifactsDir,
  sanitizeProofSlug,
  toBundleRelativePath,
} from "./proof-paths.mjs";
import {
  ENV_SECRET_DENY_REASON,
  inspectAgentFileRead,
  inspectAgentShellCommand,
  isProtectedEnvPath,
} from "./verify-gate-guard.mjs";
import {
  attestVerifyReceipt,
  checkVerifyReceipt,
  computeWorkingTreeHash,
  isAgentSession,
  isDocsOrTicketsOnlyChange,
  resolveAgentSessionId,
  writeVerifyReceipt,
} from "./verify-receipt.mjs";

const TMP_BASE = "/tmp/opencode";

function commitAll(repo, message) {
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-q",
      "-m",
      message,
    ],
    { cwd: repo },
  );
}

function initApiRepo(repo, branch = "main") {
  execFileSync("git", ["init", "-q", "-b", branch], { cwd: repo });
  mkdirSync(join(repo, "services/api/src"), { recursive: true });
  writeFileSync(
    join(repo, "services/api/package.json"),
    JSON.stringify({
      name: "@tuke/service-api",
      scripts: { test: "vitest run" },
    }),
    "utf8",
  );
}

describe("git-diff-lines", () => {
  it("parses unified=0 diff hunks and merges adjacent line ranges", () => {
    const sampleDiff = [
      "diff --git a/services/api/src/routes.ts b/services/api/src/routes.ts",
      "--- a/services/api/src/routes.ts",
      "+++ b/services/api/src/routes.ts",
      "@@ -10,0 +11,3 @@",
      "@@ -14 +14 @@",
      "@@ -25,2 +30,0 @@",
    ].join("\n");

    const parsed = parseUnifiedDiffChangedLines(sampleDiff);
    const entry = parsed.get("services/api/src/routes.ts");
    assert.ok(entry);
    assert.deepEqual(
      Array.from(entry.lines).sort((a, b) => a - b),
      [11, 12, 13, 14],
    );
    assert.deepEqual(entry.ranges, [{ start: 11, end: 14 }]);
  });

  it("filters eligible testable source files accurately", () => {
    assert.equal(isEligibleTestableSource("services/api/src/routes.ts"), true);
    assert.equal(isEligibleTestableSource("apps/web/src/faro.ts"), true);
    assert.equal(isEligibleTestableSource("services/api/src/db.ts"), true);
    assert.equal(
      isEligibleTestableSource("services/api/src/observability.ts"),
      true,
    );
    assert.equal(
      isEligibleTestableSource("packages/api-contract/index.ts"),
      true,
    );
    assert.equal(isEligibleTestableSource("apps/web/src/App.tsx"), true);
    assert.equal(isEligibleTestableSource("apps/web/src/App.test.tsx"), false);
    assert.equal(
      isEligibleTestableSource("apps/web/e2e/full-stack.spec.ts"),
      false,
    );
    assert.equal(isEligibleTestableSource("services/api/src/main.ts"), false);
    assert.equal(isEligibleTestableSource("apps/web/src/main.tsx"), false);
    assert.equal(
      isEligibleTestableSource("packages/components/index.ts"),
      false,
    );
  });

  it("captures all commits, uncommitted edits, and untracked files on a feature branch via merge-base", () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const repo = mkdtempSync(join(TMP_BASE, "tuke-diff-branch-test-"));
    const prevEnv = process.env.TUKE_DIFF_BASE;
    try {
      delete process.env.TUKE_DIFF_BASE;
      initApiRepo(repo, "main");
      writeFileSync(
        join(repo, "services/api/src/base.ts"),
        "export const base = 0;\n",
        "utf8",
      );
      commitAll(repo, "base on main");
      const mainSha = execFileSync("git", ["rev-parse", "main"], {
        cwd: repo,
        encoding: "utf8",
      }).trim();

      execFileSync("git", ["checkout", "-q", "-b", "feat/test"], { cwd: repo });
      writeFileSync(
        join(repo, "services/api/src/a.ts"),
        "export const a = 1;\n",
        "utf8",
      );
      commitAll(repo, "commit 1");
      writeFileSync(
        join(repo, "services/api/src/b.ts"),
        "export const b = 2;\n",
        "utf8",
      );
      commitAll(repo, "commit 2");
      writeFileSync(
        join(repo, "services/api/src/c.ts"),
        "export const c = 3;\n",
        "utf8",
      );
      execFileSync("git", ["add", "services/api/src/c.ts"], { cwd: repo });
      writeFileSync(
        join(repo, "services/api/src/d.ts"),
        "export const d = 4;\n",
        "utf8",
      );

      const res = collectChangedTestableFiles(repo);
      assert.equal(res.resolvedBase, mainSha);
      assert.equal(res.changed.has("services/api/src/a.ts"), true);
      assert.equal(res.changed.has("services/api/src/b.ts"), true);
      assert.equal(res.changed.has("services/api/src/c.ts"), true);
      assert.equal(res.changed.has("services/api/src/d.ts"), true);
      assert.equal(res.changed.has("services/api/src/base.ts"), false);

      // Explicit base ref (via TUKE_DIFF_BASE env) also includes untracked files
      process.env.TUKE_DIFF_BASE = "main";
      const envRes = collectChangedTestableFiles(repo);
      assert.equal(envRes.resolvedBase, mainSha);
      assert.equal(envRes.changed.has("services/api/src/a.ts"), true);
      assert.equal(envRes.changed.has("services/api/src/d.ts"), true);

      // Explicit empty string baseRef is ignored and falls back to automatic detection
      const emptyBaseRes = collectChangedTestableFiles(repo, { baseRef: "" });
      assert.equal(emptyBaseRes.resolvedBase, mainSha);
      assert.equal(emptyBaseRes.changed.has("services/api/src/a.ts"), true);
    } finally {
      if (prevEnv === undefined) delete process.env.TUKE_DIFF_BASE;
      else process.env.TUKE_DIFF_BASE = prevEnv;
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("handles direct-on-main dirty diffs and clean-tree HEAD~1..HEAD fallback without origin", () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const repo = mkdtempSync(join(TMP_BASE, "tuke-diff-dirty-test-"));
    const prevDiffBase = process.env.TUKE_DIFF_BASE;
    try {
      delete process.env.TUKE_DIFF_BASE;
      initApiRepo(repo, "main");
      writeFileSync(
        join(repo, "services/api/src/base.ts"),
        "export const base = 1;\n",
        "utf8",
      );
      commitAll(repo, "c1");

      writeFileSync(
        join(repo, "services/api/src/routes.ts"),
        "export const route = 2;\n",
        "utf8",
      );
      commitAll(repo, "c2");

      // Clean working tree on main -> falls back to HEAD~1..HEAD (routes.ts)
      const cleanRes = collectChangedTestableFiles(repo);
      assert.equal(cleanRes.resolvedBase, "HEAD~1..HEAD");
      assert.equal(cleanRes.changed.has("services/api/src/routes.ts"), true);

      // Dirty working tree with only .tickets/ file -> diffs against HEAD and does NOT fall back to HEAD~1..HEAD
      mkdirSync(join(repo, ".tickets/setup"), { recursive: true });
      writeFileSync(join(repo, ".tickets/setup/PLAN.md"), "# Plan\n", "utf8");
      const dirtyNonSourceRes = collectChangedTestableFiles(repo);
      assert.equal(dirtyNonSourceRes.resolvedBase, "HEAD");
      assert.equal(dirtyNonSourceRes.changed.size, 0);
      assert.equal(dirtyNonSourceRes.byPackage.size, 0);

      // Dirty working tree with testable source edit + untracked file -> captures both
      writeFileSync(
        join(repo, "services/api/src/base.ts"),
        "export const base = 99;\n",
        "utf8",
      );
      writeFileSync(
        join(repo, "services/api/src/extra.ts"),
        "export const extra = 1;\n",
        "utf8",
      );
      const dirtySourceRes = collectChangedTestableFiles(repo);
      assert.equal(dirtySourceRes.resolvedBase, "HEAD");
      assert.equal(
        dirtySourceRes.changed.has("services/api/src/base.ts"),
        true,
      );
      assert.equal(
        dirtySourceRes.changed.has("services/api/src/extra.ts"),
        true,
      );
      assert.equal(
        dirtySourceRes.changed.has("services/api/src/routes.ts"),
        false,
      );
    } finally {
      if (prevDiffBase === undefined) delete process.env.TUKE_DIFF_BASE;
      else process.env.TUKE_DIFF_BASE = prevDiffBase;
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("evaluateDiffCoverage", () => {
  it("passes when changed lines and branches meet thresholds and fails when uncovered", () => {
    const absFile = "/repo/services/api/src/routes.ts";
    const coverage = {
      [absFile]: {
        statementMap: {
          0: { start: { line: 10 }, end: { line: 10 } },
          1: { start: { line: 20 }, end: { line: 22 } },
        },
        s: { 0: 3, 1: 0 },
        branchMap: {
          0: {
            type: "if",
            locations: [
              { start: { line: 20 }, end: { line: 21 } },
              { start: { line: 22 }, end: { line: 22 } },
            ],
          },
        },
        b: { 0: [1, 0] },
      },
    };

    const passOnlyLine10 = evaluateDiffCoverage(
      coverage,
      new Map([
        [
          absFile,
          { relPath: "services/api/src/routes.ts", lines: new Set([10]) },
        ],
      ]),
    );
    assert.equal(passOnlyLine10.ok, true);
    assert.equal(passOnlyLine10.statementPct, 100);
    assert.deepEqual(passOnlyLine10.unexecutedFiles, []);

    const failLine20 = evaluateDiffCoverage(
      coverage,
      new Map([
        [
          absFile,
          { relPath: "services/api/src/routes.ts", lines: new Set([10, 20]) },
        ],
      ]),
    );
    assert.equal(failLine20.ok, false);
    assert.equal(failLine20.statementPct, 50);
    assert.equal(failLine20.branchPct, 50);
    assert.ok(failLine20.uncoveredDetails.length >= 2);
    assert.deepEqual(
      failLine20.uncoveredEntries.map((entry) => ({
        file: entry.file,
        line: entry.line,
        kind: entry.kind,
      })),
      [
        {
          file: "services/api/src/routes.ts",
          line: 20,
          kind: "statement",
        },
        {
          file: "services/api/src/routes.ts",
          line: 22,
          kind: "branch",
        },
      ],
    );
  });

  it("marks unexecuted files, forces ok=false, and excludes blank/comment lines when content is supplied", () => {
    const absFile = "/repo/services/api/src/untested.ts";
    const sampleContent = [
      "// pure single-line comment",
      "",
      "/*",
      " * multi-line block comment",
      " */",
      "/* inline block */ export const value = 1;",
      "export const other = value + 1;",
    ].join("\n");

    const withContent = evaluateDiffCoverage(
      {},
      new Map([
        [
          absFile,
          {
            relPath: "services/api/src/untested.ts",
            lines: new Set([1, 2, 3, 4, 5, 6, 7]),
            content: sampleContent,
          },
        ],
      ]),
    );
    assert.equal(withContent.ok, false);
    assert.deepEqual(withContent.unexecutedFiles, [
      "services/api/src/untested.ts",
    ]);
    assert.equal(withContent.totalStatements, 2);
    assert.equal(withContent.uncoveredEntries.length, 1);
    assert.deepEqual(
      {
        file: withContent.uncoveredEntries[0].file,
        line: withContent.uncoveredEntries[0].line,
        kind: withContent.uncoveredEntries[0].kind,
      },
      {
        file: "services/api/src/untested.ts",
        line: 1,
        kind: "unexecuted-file",
      },
    );

    const withoutContent = evaluateDiffCoverage(
      {},
      new Map([
        [
          absFile,
          {
            relPath: "services/api/src/untested.ts",
            lines: new Set([1, 2, 3]),
          },
        ],
      ]),
    );
    assert.equal(withoutContent.ok, false);
    assert.equal(withoutContent.totalStatements, 3);
  });
});

describe("evaluateMutationReport", () => {
  it("computes mutation score and reports surviving mutants below threshold", () => {
    const report = {
      files: {
        "src/routes.ts": {
          mutants: [
            {
              status: "Killed",
              mutatorName: "StringLiteral",
              replacement: '""',
              location: { start: { line: 13, column: 30 } },
            },
            {
              status: "Survived",
              mutatorName: "ConditionalExpression",
              replacement: "false",
              location: { start: { line: 18, column: 12 } },
            },
          ],
        },
      },
    };

    const res = evaluateMutationReport(report, "services/api", 80);
    assert.equal(res.ok, false);
    assert.equal(res.scorePct, 50);
    assert.equal(res.survivors.length, 1);
    assert.deepEqual(res.errors, []);
    assert.ok(res.survivors[0].includes("services/api/src/routes.ts:18:12"));
    assert.equal(res.mutants.length, 2);
    assert.equal(res.mutants[0].status, "Killed");
    assert.equal(res.mutants[1].status, "Survived");
    assert.equal(res.mutants[1].killedBy, null);
  });

  it("slices single-line and multi-line original source and resolves killedBy test labels", () => {
    const report = {
      files: {
        "src/guard.ts": {
          source: [
            "export function isEmpty(s: string) {",
            "  return s.trim().length === 0;",
            "}",
            "export const flag =",
            "  true &&",
            "  false;",
          ].join("\n"),
          mutants: [
            {
              status: "Killed",
              mutatorName: "EqualityOperator",
              replacement: "s.trim().length !== 0",
              killedBy: ["t1"],
              location: {
                start: { line: 2, column: 10 },
                end: { line: 2, column: 31 },
              },
            },
            {
              status: "Killed",
              mutatorName: "LogicalOperator",
              replacement: "true || false",
              killedBy: ["unknown-id"],
              location: {
                start: { line: 4, column: 14 },
                end: { line: 6, column: 9 },
              },
            },
          ],
        },
      },
      testFiles: {
        "test/guard.test.ts": {
          tests: [
            {
              id: "t1",
              name: "rejects empty string",
              location: { start: { line: 12, column: 3 } },
            },
          ],
        },
      },
    };

    const res = evaluateMutationReport(report, "services/api", 80);
    assert.equal(res.ok, true);
    assert.equal(res.mutants[0].original, "s.trim().length === 0");
    assert.equal(
      res.mutants[0].killedBy,
      "test/guard.test.ts:12 (rejects empty string)",
    );
    assert.equal(res.mutants[1].original, "flag =\n  true &&\n  false;");
    assert.equal(res.mutants[1].killedBy, "unknown-id");
  });

  it("persists coverage and mutation artifacts under .verification/<id>/artifacts without path traversal", () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const root = mkdtempSync(join(TMP_BASE, "tuke-proof-paths-test-"));
    try {
      const hash = "a".repeat(64);
      const proofDir = getProofDir(root, hash);
      const artifactsDir = getProofArtifactsDir(root, hash);
      assert.equal(proofDir, join(root, ".verification", hash));
      assert.equal(artifactsDir, join(proofDir, "artifacts"));
      assert.equal(sanitizeProofSlug("../services/api"), "services_api");
      assert.equal(sanitizeProofSlug("."), "artifact");
      assert.equal(sanitizeProofSlug(".."), "artifact");
      assert.equal(sanitizeProofSlug("   "), "artifact");
      assert.equal(
        resolveProofArtifactsDir(root, { treeHash: hash }),
        artifactsDir,
      );
      assert.equal(
        resolveProofArtifactsDir(root, {
          artifactsDir: ".verification/custom",
        }),
        join(root, ".verification/custom"),
      );

      const prevEnv = process.env.TUKE_PROOF_ARTIFACTS_DIR;
      try {
        process.env.TUKE_PROOF_ARTIFACTS_DIR = ".verification/from-env";
        assert.equal(
          resolveProofArtifactsDir(root),
          join(root, ".verification/from-env"),
        );
        delete process.env.TUKE_PROOF_ARTIFACTS_DIR;
        execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
        writeFileSync(join(root, "a.ts"), "export const a = 1;\n", "utf8");
        const fallbackHash = computeWorkingTreeHash(root).treeHash;
        assert.equal(
          resolveProofArtifactsDir(root, {
            resolveTreeHash: () => computeWorkingTreeHash(root).treeHash,
          }),
          getProofArtifactsDir(root, fallbackHash),
        );
        assert.throws(
          () => resolveProofArtifactsDir(root),
          /Unable to resolve proof artifacts directory/u,
        );
      } finally {
        if (prevEnv === undefined) {
          delete process.env.TUKE_PROOF_ARTIFACTS_DIR;
        } else {
          process.env.TUKE_PROOF_ARTIFACTS_DIR = prevEnv;
        }
      }

      const srcCov = join(root, "tmp-coverage-final.json");
      const srcMut = join(root, "tmp-mutation.json");
      writeFileSync(srcCov, '{"ok":true}\n', "utf8");
      writeFileSync(srcMut, '{"files":{}}\n', "utf8");

      const savedCov = persistCoverageArtifact(
        srcCov,
        artifactsDir,
        "services/api",
      );
      const savedMut = persistMutationArtifact(
        srcMut,
        artifactsDir,
        "packages/api-contract",
      );

      assert.ok(savedCov);
      assert.ok(savedMut);
      assert.equal(
        savedCov.relPath,
        "artifacts/coverage/services_api/coverage-final.json",
      );
      assert.equal(
        savedMut.relPath,
        "artifacts/mutations/packages_api-contract/mutation.json",
      );
      assert.equal(
        toBundleRelativePath(artifactsDir, savedCov.absPath),
        savedCov.relPath,
      );
      assert.equal(readFileSync(savedCov.absPath, "utf8"), '{"ok":true}\n');
      assert.equal(readFileSync(savedMut.absPath, "utf8"), '{"files":{}}\n');
      assert.equal(
        persistProofArtifactCopy(
          join(root, "does-not-exist.json"),
          artifactsDir,
          ["coverage"],
          "missing.json",
        ),
        null,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("does not count Timeout as Killed and fails on CompileError or RuntimeError even at 100% score", () => {
    const timeoutReport = {
      files: {
        "src/routes.ts": {
          mutants: [
            {
              status: "Killed",
              mutatorName: "BooleanLiteral",
              replacement: "false",
              location: { start: { line: 5, column: 4 } },
            },
            {
              status: "Timeout",
              mutatorName: "ConditionalExpression",
              replacement: "true",
              location: { start: { line: 9, column: 8 } },
            },
          ],
        },
      },
    };

    const timeoutRes = evaluateMutationReport(
      timeoutReport,
      "services/api",
      80,
    );
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.detected, 1);
    assert.equal(timeoutRes.undetected, 1);
    assert.equal(timeoutRes.scorePct, 50);
    assert.equal(timeoutRes.survivors.length, 1);
    assert.ok(timeoutRes.survivors[0].includes("[Timeout /"));

    for (const errorStatus of ["CompileError", "RuntimeError"]) {
      const errorReport = {
        files: {
          "src/routes.ts": {
            mutants: [
              {
                status: "Killed",
                mutatorName: "StringLiteral",
                replacement: '""',
                location: { start: { line: 2, column: 1 } },
              },
              {
                status: errorStatus,
                mutatorName: "BlockStatement",
                replacement: "{}",
                location: { start: { line: 12, column: 3 } },
              },
            ],
          },
        },
      };
      const errorRes = evaluateMutationReport(errorReport, "services/api", 80);
      assert.equal(errorRes.scorePct, 100);
      assert.equal(errorRes.ok, false);
      assert.equal(errorRes.errors.length, 1);
      assert.ok(errorRes.errors[0].includes(`[${errorStatus} /`));
    }
  });
});

describe("check-diff-mutations scoping, concurrency, sharding, and merging", () => {
  it("parses CLI flags, positional file filters, incremental toggles, and rejects invalid shards", () => {
    assert.deepEqual(
      parseMutationCliArgs(
        [
          "--",
          "--base",
          "origin/main",
          "--files",
          "./src/a.ts,src/b.ts",
          "--shard=2/4",
          "--report-out",
          ".cache/shards/2",
          "--no-incremental",
          "src\\c.ts",
        ],
        {},
      ),
      {
        baseRef: "origin/main",
        files: ["src/a.ts", "src/b.ts", "src/c.ts"],
        shard: { index: 2, total: 4 },
        reportOutDir: ".cache/shards/2",
        incremental: false,
      },
    );

    assert.equal(
      parseMutationCliArgs([], { TUKE_STRYKER_NO_INCREMENTAL: "1" })
        .incremental,
      false,
    );
    assert.equal(
      parseMutationCliArgs(["--incremental"], {
        TUKE_STRYKER_NO_INCREMENTAL: "1",
      }).incremental,
      true,
    );
    assert.deepEqual(
      parseMutationCliArgs(["--merge-reports=.cache/shards"], {}),
      {
        mergeReportsDir: ".cache/shards",
        incremental: true,
      },
    );
    assert.throws(() => parseMutationCliArgs(["--shard", "5/4"]), /1 <= index/);
    assert.throws(() => parseMutationCliArgs(["--shard", "0/4"]), /Invalid/);
    assert.throws(() => parseMutationCliArgs(["--bogus"]), /Unknown option/);
  });

  it("computes hardware-aware Stryker concurrency and honors override env", () => {
    assert.equal(resolveStrykerConcurrency({}, 16), 12);
    assert.equal(resolveStrykerConcurrency({}, 16, { isBrowser: false }), 12);
    assert.equal(resolveStrykerConcurrency({}, 4), 2);
    assert.equal(resolveStrykerConcurrency({}, 16, { isBrowser: true }), 4);
    assert.equal(resolveStrykerConcurrency({}, 4, { isBrowser: true }), 2);
    assert.equal(resolveStrykerConcurrency({ CI: "true" }, 4), 4);
    assert.equal(
      resolveStrykerConcurrency({ CI: "true" }, 4, { isBrowser: true }),
      4,
    );
    assert.equal(resolveStrykerConcurrency({ CI: "true" }, 1), 2);
    assert.equal(
      resolveStrykerConcurrency({ TUKE_STRYKER_CONCURRENCY: "6" }, 16),
      6,
    );
    assert.equal(
      resolveStrykerConcurrency({ TUKE_STRYKER_CONCURRENCY: "6" }, 16, {
        isBrowser: true,
      }),
      6,
    );
    assert.equal(
      resolveStrykerConcurrency({ TUKE_STRYKER_CONCURRENCY: "0" }, 16),
      12,
    );
  });

  it("uses vmThreads only for non-browser Vitest configs", () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const root = mkdtempSync(join(TMP_BASE, "tuke-pool-"));
    try {
      mkdirSync(join(root, "services/api"), { recursive: true });
      writeFileSync(
        join(root, "services/api/vitest.config.ts"),
        'export default { test: { environment: "node" } };\n',
        "utf8",
      );
      mkdirSync(join(root, "apps/web"), { recursive: true });
      writeFileSync(
        join(root, "apps/web/vitest.config.ts"),
        "export default { test: { browser: { enabled: true } } };\n",
        "utf8",
      );
      assert.equal(detectNodeVitestPool(root, "services/api"), "vmThreads");
      assert.equal(detectNodeVitestPool(root, "apps/web"), undefined);
      assert.equal(detectNodeVitestPool(root, "packages/missing"), undefined);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("filters by exact file or directory prefix and balances shards deterministically", () => {
    const makeEntry = (size) => ({
      relInPkg: "src/x.ts",
      lines: new Set(Array.from({ length: size }, (_, i) => i + 1)),
      ranges: [{ start: 1, end: size }],
    });
    const byPackage = new Map([
      [
        "services/api",
        {
          pkg: { dir: "services/api", name: "@tuke/service-api" },
          files: new Map([
            ["services/api/src/a.ts", makeEntry(100)],
            ["services/api/src/readers/b.ts", makeEntry(60)],
            ["services/api/src/readers/c.ts", makeEntry(50)],
            ["services/api/src/d.ts", makeEntry(40)],
            ["services/api/src/e.ts", makeEntry(30)],
          ]),
        },
      ],
    ]);

    const filtered = filterByPackageFiles(byPackage, [
      "./services/api/src/a.ts",
      "services/api/src/readers",
      "services/api/src/missing.ts",
    ]);
    assert.deepEqual([...filtered.get("services/api").files.keys()].sort(), [
      "services/api/src/a.ts",
      "services/api/src/readers/b.ts",
      "services/api/src/readers/c.ts",
    ]);

    const seen = [];
    for (let i = 1; i <= 4; i++) {
      const part = partitionByPackageShard(byPackage, i, 4);
      for (const [, grp] of part) {
        seen.push(...grp.files.keys());
      }
    }
    assert.deepEqual(
      seen.sort(),
      [...byPackage.get("services/api").files.keys()].sort(),
    );
    assert.equal(partitionByPackageShard(byPackage, 4, 4).size, 1);

    const tiny = new Map([
      [
        "services/api",
        {
          pkg: { dir: "services/api", name: "@tuke/service-api" },
          files: new Map([["services/api/src/only.ts", makeEntry(10)]]),
        },
      ],
    ]);
    assert.equal(partitionByPackageShard(tiny, 2, 4).size, 0);
  });

  it("merges shard mutation reports, enforces global threshold, fails on mutant errors, and passes empty dirs", () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const dir = mkdtempSync(join(TMP_BASE, "tuke-merge-"));
    try {
      const empty = mergeMutationReports(dir, join(dir, "none"), 80);
      assert.equal(empty.ok, true);
      assert.equal(empty.reportCount, 0);
      assert.equal(empty.scorePct, 100);

      const writeShard = (sub, pkgDir, statuses) => {
        const outDir = join(dir, sub);
        mkdirSync(outDir, { recursive: true });
        writeFileSync(
          join(outDir, "services_api.mutation.json"),
          JSON.stringify({
            pkgDir,
            report: {
              files: {
                "src/a.ts": {
                  mutants: statuses.map((status, idx) => ({
                    status,
                    mutatorName: "StringLiteral",
                    replacement: '""',
                    location: { start: { line: idx + 1, column: 1 } },
                  })),
                },
              },
            },
          }),
          "utf8",
        );
      };

      // Shard 1 is 60% (3/5), shard 2 is 93.3% (14/15) -> combined 17/20 = 85% >= 80%
      writeShard("s1", "services/api", [
        "Killed",
        "Killed",
        "Killed",
        "Survived",
        "Survived",
      ]);
      writeShard("s2", "services/api", [
        ...Array(14).fill("Killed"),
        "Survived",
      ]);
      const mergedPass = mergeMutationReports(dir, dir, 80);
      assert.equal(mergedPass.ok, true);
      assert.equal(mergedPass.detected, 17);
      assert.equal(mergedPass.total, 20);
      assert.equal(mergedPass.scorePct, 85);

      // Adding a RuntimeError fails even when score stays high
      writeShard("s3", "services/api", ["Killed", "RuntimeError"]);
      const mergedErr = mergeMutationReports(dir, dir, 80);
      assert.equal(mergedErr.ok, false);
      assert.equal(mergedErr.errors.length, 1);

      // Below global threshold fails
      rmSync(join(dir, "s3"), { recursive: true, force: true });
      writeShard("s2", "services/api", ["Killed", "Survived"]);
      const mergedFail = mergeMutationReports(dir, dir, 80);
      assert.equal(mergedFail.ok, false);
      assert.equal(mergedFail.detected, 4);
      assert.equal(mergedFail.total, 7);

      // Surviving Schema.Struct ObjectLiteral mutant fails merged gate even at >= 80% global score
      const schemaDir = join(dir, "s-schema");
      mkdirSync(schemaDir, { recursive: true });
      writeFileSync(
        join(schemaDir, "services_api.mutation.json"),
        JSON.stringify({
          pkgDir: "services/api",
          report: {
            files: {
              "src/schema.ts": {
                source: "const S = Schema.Struct({ a: Schema.String });\n",
                mutants: [
                  {
                    status: "Survived",
                    mutatorName: "ObjectLiteral",
                    replacement: "{}",
                    location: { start: { line: 1, column: 25 } },
                  },
                ],
              },
            },
          },
        }),
        "utf8",
      );
      writeShard("s2", "services/api", Array(14).fill("Killed"));
      const mergedSchemaFail = mergeMutationReports(dir, dir, 80);
      assert.equal(mergedSchemaFail.ok, false);
      assert.ok(mergedSchemaFail.scorePct >= 80);
      assert.equal(mergedSchemaFail.criticalSurvivors.length, 1);
      assert.ok(
        mergedSchemaFail.criticalSurvivors[0].includes("Schema.Struct"),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("collects test/support hashes and reconciles Stryker incremental caches across edits", () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const root = mkdtempSync(join(TMP_BASE, "tuke-stryker-inc-"));
    try {
      const pkgDir = join(root, "services/together-twin");
      const incFile = join(
        root,
        ".cache/stryker-incremental/services_together-twin.json",
      );
      const metaFile = getIncrementalMetaPath(incFile);
      assert.equal(
        metaFile,
        join(
          root,
          ".cache/stryker-incremental/services_together-twin.meta.json",
        ),
      );
      assert.equal(
        getIncrementalMetaPath("/tmp/cache"),
        "/tmp/cache.meta.json",
      );

      mkdirSync(join(pkgDir, "src"), { recursive: true });
      mkdirSync(join(pkgDir, "test/helpers"), { recursive: true });
      mkdirSync(join(pkgDir, "node_modules/fake"), { recursive: true });
      mkdirSync(join(pkgDir, ".stryker-tmp/sandbox"), { recursive: true });
      writeFileSync(join(pkgDir, "src/upstream.ts"), "export const x = 1;\n");
      writeFileSync(
        join(pkgDir, "test/routes.test.ts"),
        "it('a', () => {});\n",
      );
      writeFileSync(join(pkgDir, "test/other.test.ts"), "it('b', () => {});\n");
      writeFileSync(
        join(pkgDir, "test/helpers/fake-sql.ts"),
        "export const fake = 1;\n",
      );
      writeFileSync(
        join(pkgDir, "vitest.config.ts"),
        "export default { test: {} };\n",
      );
      writeFileSync(join(pkgDir, "node_modules/fake/a.test.ts"), "ignore\n");
      writeFileSync(join(pkgDir, ".stryker-tmp/sandbox/b.test.ts"), "ignore\n");

      const initialHashes = collectPackageTestHashes(pkgDir);
      assert.deepEqual(Object.keys(initialHashes.tests), [
        "test/other.test.ts",
        "test/routes.test.ts",
      ]);
      assert.deepEqual(Object.keys(initialHashes.support), [
        "test/helpers/fake-sql.ts",
        "vitest.config.ts",
      ]);

      // Cold start when cache does not exist
      assert.deepEqual(reconcileIncrementalCache(incFile, initialHashes), {
        action: "cold",
        reason: "missing_cache",
        changedFiles: [],
        removedMutants: 0,
      });

      const makeSampleCacheReport = () => ({
        testFiles: {
          "test/routes.test.ts": {
            tests: [{ id: "1", name: "routes test" }],
          },
          "test/other.test.ts": {
            tests: [{ id: "2", name: "other test" }],
          },
        },
        files: {
          "src/upstream.ts": {
            mutants: [
              // Static Survived mutant (e.g. schema M-146 regression)
              {
                id: "m-static-survived",
                status: "Survived",
                static: true,
                coveredBy: [],
                killedBy: [],
              },
              // Static Killed mutant must also be pruned on test change
              {
                id: "m-static-killed",
                status: "Killed",
                static: true,
                coveredBy: [],
                killedBy: ["2"],
              },
              // Non-static Survived/Timeout/NoCoverage must be pruned
              {
                id: "m-survived",
                status: "Survived",
                static: false,
                coveredBy: ["2"],
                killedBy: [],
              },
              {
                id: "m-timeout",
                status: "Timeout",
                static: false,
                coveredBy: ["2"],
                killedBy: [],
              },
              {
                id: "m-nocov",
                status: "NoCoverage",
                static: false,
                coveredBy: [],
                killedBy: [],
              },
              // Killed mutant covered/killed by changed test file must be pruned
              {
                id: "m-killed-routes",
                status: "Killed",
                static: false,
                coveredBy: ["1", "2"],
                killedBy: ["2"],
              },
              // Killed mutant touched only by untouched test file must be preserved
              {
                id: "m-killed-other",
                status: "Killed",
                static: false,
                coveredBy: ["2"],
                killedBy: ["2"],
              },
            ],
          },
        },
      });

      // Legacy cache without .meta.json resets cleanly
      mkdirSync(join(root, ".cache/stryker-incremental"), { recursive: true });
      writeFileSync(incFile, JSON.stringify(makeSampleCacheReport()));
      const missingMetaRes = reconcileIncrementalCache(incFile, initialHashes);
      assert.equal(missingMetaRes.action, "reset");
      assert.equal(missingMetaRes.reason, "missing_meta");
      assert.equal(existsSync(incFile), false);

      // Corrupt JSON cache or metadata resets cleanly and removes both files
      writeFileSync(incFile, "{bad");
      writeFileSync(metaFile, "{bad");
      const corruptRes = reconcileIncrementalCache(incFile, initialHashes);
      assert.equal(corruptRes.action, "reset");
      assert.equal(corruptRes.reason, "corrupt_cache");
      assert.equal(existsSync(incFile), false);
      assert.equal(existsSync(metaFile), false);

      // Invalid metadata shape also resets cleanly and removes both files
      writeFileSync(incFile, JSON.stringify(makeSampleCacheReport()));
      writeFileSync(metaFile, JSON.stringify({ schemaVersion: 2, tests: {} }));
      const badShapeRes = reconcileIncrementalCache(incFile, initialHashes);
      assert.equal(badShapeRes.action, "reset");
      assert.equal(badShapeRes.reason, "corrupt_cache");
      assert.equal(existsSync(incFile), false);
      assert.equal(existsSync(metaFile), false);

      // Round-trip writeIncrementalCacheMeta -> reuse without modifying cache bytes
      const originalCacheJson = JSON.stringify(makeSampleCacheReport());
      writeFileSync(incFile, originalCacheJson);
      writeIncrementalCacheMeta(incFile, initialHashes);
      assert.deepEqual(reconcileIncrementalCache(incFile, initialHashes), {
        action: "reuse",
        reason: "unchanged_tests",
        changedFiles: [],
        removedMutants: 0,
      });
      assert.equal(readFileSync(incFile, "utf8"), originalCacheJson);

      // Editing a test file prunes non-Killed, static, and changed-test mutants while keeping untouched Killed
      writeFileSync(
        join(pkgDir, "test/routes.test.ts"),
        "it('a-updated', () => {});\n",
      );
      const editedTestHashes = collectPackageTestHashes(pkgDir);
      const prunedRes = reconcileIncrementalCache(incFile, editedTestHashes);
      assert.deepEqual(prunedRes, {
        action: "pruned",
        reason: "tests_changed",
        changedFiles: ["test/routes.test.ts"],
        removedMutants: 6,
      });
      const prunedReport = JSON.parse(readFileSync(incFile, "utf8"));
      assert.deepEqual(
        prunedReport.files["src/upstream.ts"].mutants.map((m) => m.id),
        ["m-killed-other"],
      );
      assert.deepEqual(Object.keys(prunedReport.testFiles), [
        "test/routes.test.ts",
        "test/other.test.ts",
      ]);

      // Adding a brand-new test file also drops non-Killed and static mutants while keeping untouched Killed
      writeFileSync(incFile, JSON.stringify(makeSampleCacheReport()));
      writeIncrementalCacheMeta(incFile, editedTestHashes);
      writeFileSync(join(pkgDir, "test/new.test.ts"), "it('new', () => {});\n");
      const newTestHashes = collectPackageTestHashes(pkgDir);
      const newTestPruned = reconcileIncrementalCache(incFile, newTestHashes);
      assert.equal(newTestPruned.action, "pruned");
      assert.deepEqual(newTestPruned.changedFiles, ["test/new.test.ts"]);
      assert.equal(newTestPruned.removedMutants, 5);
      const newTestReport = JSON.parse(readFileSync(incFile, "utf8"));
      assert.deepEqual(
        newTestReport.files["src/upstream.ts"].mutants.map((m) => m.id),
        ["m-killed-routes", "m-killed-other"],
      );

      // Deleting a test file prunes non-Killed, static, and deleted-test mutants while keeping untouched Killed
      writeFileSync(incFile, JSON.stringify(makeSampleCacheReport()));
      writeIncrementalCacheMeta(incFile, newTestHashes);
      rmSync(join(pkgDir, "test/routes.test.ts"));
      const deletedTestHashes = collectPackageTestHashes(pkgDir);
      const deletedTestRes = reconcileIncrementalCache(
        incFile,
        deletedTestHashes,
      );
      assert.deepEqual(deletedTestRes, {
        action: "pruned",
        reason: "tests_changed",
        changedFiles: ["test/routes.test.ts"],
        removedMutants: 6,
      });
      const deletedTestReport = JSON.parse(readFileSync(incFile, "utf8"));
      assert.deepEqual(
        deletedTestReport.files["src/upstream.ts"].mutants.map((m) => m.id),
        ["m-killed-other"],
      );

      // Changing a test support helper or vitest config resets the whole package cache
      writeFileSync(incFile, JSON.stringify(makeSampleCacheReport()));
      writeIncrementalCacheMeta(incFile, deletedTestHashes);
      writeFileSync(
        join(pkgDir, "test/helpers/fake-sql.ts"),
        "export const fake = 2;\n",
      );
      const changedSupportHashes = collectPackageTestHashes(pkgDir);
      const supportRes = reconcileIncrementalCache(
        incFile,
        changedSupportHashes,
      );
      assert.deepEqual(supportRes, {
        action: "reset",
        reason: "support_changed",
        changedFiles: ["test/helpers/fake-sql.ts"],
        removedMutants: 0,
      });
      assert.equal(existsSync(incFile), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("classifies Schema.Struct and annotateCurrentSpan mutants, gates Schema.Struct survivors, and formats passing digests", () => {
    const src = [
      "const A = Schema.Struct({ a: Schema.String });",
      "const B = Schema.Struct(",
      "  { b: Schema.Number },",
      ");",
      "const C = Schema.Array(Schema.Struct({ c: Schema.String }));",
      "const span = Effect.annotateCurrentSpan({ k: 'v' });",
      "const spanMulti = Effect.annotateCurrentSpan(",
      "  { m: 1 },",
      ");",
      "const plain = { ok: true };",
    ].join("\n");

    assert.equal(
      classifyMutantContext(
        src,
        { start: { line: 1, column: 25 } },
        "ObjectLiteral",
      ),
      "schema_struct",
    );
    assert.equal(
      classifyMutantContext(
        src,
        { start: { line: 3, column: 3 } },
        "ObjectLiteral",
      ),
      "schema_struct",
    );
    assert.equal(
      classifyMutantContext(
        src,
        { start: { line: 5, column: 38 } },
        "ObjectLiteral",
      ),
      "schema_struct",
    );
    assert.equal(
      classifyMutantContext(
        src,
        { start: { line: 6, column: 41 } },
        "ObjectLiteral",
      ),
      "span_annotation",
    );
    assert.equal(
      classifyMutantContext(
        src,
        { start: { line: 8, column: 3 } },
        "ObjectLiteral",
      ),
      "span_annotation",
    );
    assert.equal(
      classifyMutantContext(
        src,
        { start: { line: 1, column: 25 } },
        "StringLiteral",
      ),
      null,
    );
    assert.equal(
      classifyMutantContext(
        src,
        { start: { line: 10, column: 15 } },
        "ObjectLiteral",
      ),
      null,
    );
    assert.equal(
      classifyMutantContext(
        undefined,
        { start: { line: 1, column: 1 } },
        "ObjectLiteral",
      ),
      null,
    );

    const makeKilledStrings = (count) =>
      Array.from({ length: count }, (_, i) => ({
        status: "Killed",
        mutatorName: "StringLiteral",
        replacement: '""',
        location: { start: { line: i + 1, column: 1 } },
      }));
    const makeReport = (mutants) => ({
      files: { "src/s.ts": { source: src, mutants } },
    });

    // Fails when Schema.Struct mutant survives even at 90% score (9/10)
    const failingSchemaReport = makeReport([
      ...makeKilledStrings(9),
      {
        status: "Survived",
        mutatorName: "ObjectLiteral",
        replacement: "{}",
        location: { start: { line: 1, column: 25 } },
      },
    ]);
    const schemaFail = evaluateMutationReport(
      failingSchemaReport,
      "services/api",
      80,
    );
    assert.equal(schemaFail.ok, false);
    assert.equal(schemaFail.scorePct, 90);
    assert.equal(schemaFail.criticalSurvivors.length, 1);
    assert.equal(schemaFail.structuralSurvivors.length, 0);
    assert.equal(schemaFail.stringLiteralSurvivorCount, 0);

    // Passes when Schema.Struct mutant is Killed; classifies other structural vs StringLiteral survivors
    const passingReport = makeReport([
      {
        status: "Killed",
        mutatorName: "ObjectLiteral",
        replacement: "{}",
        location: { start: { line: 1, column: 25 } },
      },
      ...makeKilledStrings(12),
      {
        status: "Survived",
        mutatorName: "ObjectLiteral",
        replacement: "{}",
        location: { start: { line: 6, column: 41 } },
      },
      {
        status: "Timeout",
        mutatorName: "ConditionalExpression",
        replacement: "true",
        location: { start: { line: 10, column: 1 } },
      },
      {
        status: "Survived",
        mutatorName: "StringLiteral",
        replacement: '""',
        location: { start: { line: 10, column: 1 } },
      },
    ]);
    const passEval = evaluateMutationReport(passingReport, "services/api", 80);
    assert.equal(passEval.ok, true);
    assert.equal(passEval.criticalSurvivors.length, 0);
    assert.equal(passEval.structuralSurvivors.length, 2);
    assert.ok(passEval.structuralSurvivors[0].includes("annotateCurrentSpan"));
    assert.equal(passEval.stringLiteralSurvivorCount, 1);

    // Passing notice formatting (empty, structural + truncation + strings, strings only)
    assert.equal(
      formatPassingSurvivorsNotice({
        structuralSurvivors: [],
        stringLiteralSurvivorCount: 0,
      }),
      "",
    );
    const strOnly = formatPassingSurvivorsNotice({
      structuralSurvivors: [],
      stringLiteralSurvivorCount: 4,
    });
    assert.ok(strOnly.includes("ℹ 4 StringLiteral survivor(s) omitted"));
    const truncated = formatPassingSurvivorsNotice({
      structuralSurvivors: ["s1", "s2", "s3"],
      stringLiteralSurvivorCount: 2,
      maxShown: 2,
    });
    assert.ok(
      truncated.includes("⚠ Structural surviving/undetected mutant(s) (3):"),
    );
    assert.ok(truncated.includes("  ! s1\n  ! s2\n"));
    assert.ok(!truncated.includes("  ! s3\n"));
    assert.ok(truncated.includes("... and 1 more structural survivor(s)"));
    assert.ok(truncated.includes("ℹ Plus 2 StringLiteral survivor(s) omitted"));
  });
});

function withSimpleRepo(prefix, fn) {
  mkdirSync(TMP_BASE, { recursive: true });
  const repo = mkdtempSync(join(TMP_BASE, prefix));
  const prevDiffBase = process.env.TUKE_DIFF_BASE;
  try {
    delete process.env.TUKE_DIFF_BASE;
    execFileSync("git", ["init", "-q"], { cwd: repo });
    writeFileSync(join(repo, ".gitignore"), ".cache/\n", "utf8");
    writeFileSync(join(repo, "app.ts"), "export const v = 1;\n", "utf8");
    commitAll(repo, "init");
    return fn(repo);
  } finally {
    if (prevDiffBase === undefined) delete process.env.TUKE_DIFF_BASE;
    else process.env.TUKE_DIFF_BASE = prevDiffBase;
    rmSync(repo, { recursive: true, force: true });
  }
}

describe("verify-receipt", () => {
  function withCleanEnv(fn) {
    const prev = {
      OPENCODE_SESSION_ID: process.env.OPENCODE_SESSION_ID,
      TUKE_AGENT_SESSION: process.env.TUKE_AGENT_SESSION,
      ANTIGRAVITY_CONVERSATION_ID: process.env.ANTIGRAVITY_CONVERSATION_ID,
      ANTIGRAVITY_AGENT: process.env.ANTIGRAVITY_AGENT,
      CI: process.env.CI,
    };
    delete process.env.OPENCODE_SESSION_ID;
    delete process.env.TUKE_AGENT_SESSION;
    delete process.env.ANTIGRAVITY_CONVERSATION_ID;
    delete process.env.ANTIGRAVITY_AGENT;
    delete process.env.CI;
    try {
      return fn();
    } finally {
      for (const [key, val] of Object.entries(prev)) {
        if (val === undefined) delete process.env[key];
        else process.env[key] = val;
      }
    }
  }

  it("supports Antigravity conversation IDs and ANTIGRAVITY_AGENT alongside OpenCode sessions", () => {
    withCleanEnv(() => {
      assert.equal(resolveAgentSessionId({}), null);
      assert.equal(isAgentSession({}), false);
      assert.equal(
        resolveAgentSessionId({
          ANTIGRAVITY_CONVERSATION_ID: "agy-conv-1",
        }),
        "agy-conv-1",
      );
      assert.equal(
        resolveAgentSessionId({
          OPENCODE_SESSION_ID: "ses_open",
          ANTIGRAVITY_CONVERSATION_ID: "agy-conv-1",
        }),
        "ses_open",
      );
      assert.equal(isAgentSession({ ANTIGRAVITY_AGENT: "1" }), true);
      assert.equal(
        isAgentSession({ ANTIGRAVITY_CONVERSATION_ID: "agy-conv-1" }),
        true,
      );

      mkdirSync(TMP_BASE, { recursive: true });
      const repo = mkdtempSync(join(TMP_BASE, "tuke-agy-receipt-"));
      try {
        execFileSync("git", ["init", "-q"], { cwd: repo });
        writeFileSync(join(repo, ".gitignore"), ".cache/\n", "utf8");
        writeFileSync(join(repo, "app.ts"), "export const x = 1;\n", "utf8");
        commitAll(repo, "init");

        process.env.ANTIGRAVITY_AGENT = "1";
        process.env.ANTIGRAVITY_CONVERSATION_ID = "agy-builder-conv";
        const written = writeVerifyReceipt(repo);
        assert.equal(written.runnerSessionId, "agy-builder-conv");

        // Agent mode blocks commit before separate-session verifier attestation
        assert.equal(checkVerifyReceipt(repo).ok, false);

        // Self-attestation from the same Antigravity conversation is rejected
        const selfAttest = attestVerifyReceipt(repo, {
          verdict: "PASS",
          summary: "self",
        });
        assert.equal(selfAttest.ok, false);

        // Separate Antigravity verifier conversation succeeds
        process.env.ANTIGRAVITY_CONVERSATION_ID = "agy-verifier-conv";
        const okAttest = attestVerifyReceipt(repo, {
          verdict: "PASS",
          summary: "Independent Antigravity verifier passed",
        });
        assert.equal(okAttest.ok, true);

        // Builder conversation can now pass checkVerifyReceipt
        process.env.ANTIGRAVITY_CONVERSATION_ID = "agy-builder-conv";
        const check = checkVerifyReceipt(repo);
        assert.equal(check.ok, true);
        assert.equal(check.agentMode, true);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });
  });

  it("produces identical hashes before and after git add (including deleted files), and invalidates on file edit", () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const repo = mkdtempSync(join(TMP_BASE, "tuke-receipt-test-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: repo });
      writeFileSync(join(repo, ".gitignore"), ".cache/\n", "utf8");
      writeFileSync(
        join(repo, "obsolete.ts"),
        "export const old = 1;\n",
        "utf8",
      );
      commitAll(repo, "init");

      // Delete a tracked file, create a new untracked file, and create a directory symlink before staging
      rmSync(join(repo, "obsolete.ts"));
      mkdirSync(join(repo, ".agents/skills/demo"), { recursive: true });
      writeFileSync(
        join(repo, ".agents/skills/demo/SKILL.md"),
        "# Demo\n",
        "utf8",
      );
      mkdirSync(join(repo, ".opencode"), { recursive: true });
      symlinkSync("../.agents/skills", join(repo, ".opencode/skills"));
      writeFileSync(join(repo, "hello.ts"), "export const a = 1;\n", "utf8");

      const written = writeVerifyReceipt(repo);
      assert.equal(written.schemaVersion, 2);
      assert.equal(checkVerifyReceipt(repo, { mechanicalOnly: true }).ok, true);

      // Staging additions and deletions with `git add -A` must NOT invalidate the receipt
      execFileSync("git", ["add", "-A"], { cwd: repo });
      assert.equal(computeWorkingTreeHash(repo).treeHash, written.treeHash);
      assert.equal(checkVerifyReceipt(repo, { mechanicalOnly: true }).ok, true);

      // Retargeting a tracked symlink MUST invalidate the receipt
      rmSync(join(repo, ".opencode/skills"));
      symlinkSync("../.agents/other-skills", join(repo, ".opencode/skills"));
      assert.equal(
        checkVerifyReceipt(repo, { mechanicalOnly: true }).ok,
        false,
      );

      // Re-stamp and confirm editing a regular file ALSO invalidates the receipt
      writeVerifyReceipt(repo);
      assert.equal(checkVerifyReceipt(repo, { mechanicalOnly: true }).ok, true);
      writeFileSync(join(repo, "hello.ts"), "export const a = 2;\n", "utf8");
      const afterEdit = checkVerifyReceipt(repo, { mechanicalOnly: true });
      assert.equal(afterEdit.ok, false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("exempts .docs/ and .tickets/-only changes without a receipt, preserves receipt and verifier attestation across git commit, and blocks mixed or stacked unverified code changes", () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const repo = mkdtempSync(join(TMP_BASE, "tuke-receipt-docs-test-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: repo });
      writeFileSync(join(repo, ".gitignore"), ".cache/\n", "utf8");
      writeFileSync(join(repo, "hello.ts"), "export const a = 1;\n", "utf8");
      commitAll(repo, "init");

      // No receipt exists yet: clean working tree is NOT exempt
      assert.equal(isDocsOrTicketsOnlyChange(repo), false);
      assert.equal(
        checkVerifyReceipt(repo, { mechanicalOnly: true }).ok,
        false,
      );

      // Untracked/edited .tickets/ and .docs/ files ARE exempt even without a receipt
      mkdirSync(join(repo, ".tickets/setup"), { recursive: true });
      mkdirSync(join(repo, ".docs"), { recursive: true });
      writeFileSync(join(repo, ".tickets/setup/PLAN.md"), "# Plan\n", "utf8");
      writeFileSync(join(repo, ".docs/NOTES.md"), "# Notes\n", "utf8");
      assert.equal(isDocsOrTicketsOnlyChange(repo), true);
      const exemptCheck = checkVerifyReceipt(repo);
      assert.equal(exemptCheck.ok, true);
      assert.equal(exemptCheck.exempt, true);

      // Mixing a code edit with .tickets/.docs edits is NOT exempt
      writeFileSync(join(repo, "hello.ts"), "export const a = 2;\n", "utf8");
      assert.equal(isDocsOrTicketsOnlyChange(repo), false);
      assert.equal(
        checkVerifyReceipt(repo, { mechanicalOnly: true }).ok,
        false,
      );

      // Stamping a receipt + verifier attestation and then committing code + docs preserves both for git push
      const stamped = writeVerifyReceipt(repo);
      assert.equal(
        attestVerifyReceipt(repo, {
          verdict: "PASS",
          summary: "verified",
          sessionId: "ses_verifier",
        }).ok,
        true,
      );
      commitAll(repo, "verified code + docs");
      assert.equal(computeWorkingTreeHash(repo).treeHash, stamped.treeHash);
      assert.equal(
        checkVerifyReceipt(repo, {
          forPush: true,
          agentMode: true,
          committerSessionId: "ses_coder",
        }).ok,
        true,
      );

      // Subsequent .tickets/ commit does NOT invalidate the code receipt
      writeFileSync(
        join(repo, ".tickets/setup/PLAN.md"),
        "# Updated Plan\n",
        "utf8",
      );
      commitAll(repo, "docs: update ticket");
      assert.equal(computeWorkingTreeHash(repo).treeHash, stamped.treeHash);
      assert.equal(
        checkVerifyReceipt(repo, {
          agentMode: true,
          committerSessionId: "ses_coder",
        }).ok,
        true,
      );

      // Fresh clone with origin/main where unpushed commits only touch .tickets/ is exempt even without a receipt
      rmSync(join(repo, ".cache"), { recursive: true, force: true });
      execFileSync(
        "git",
        ["update-ref", "refs/remotes/origin/main", "HEAD~1"],
        {
          cwd: repo,
        },
      );
      assert.equal(isDocsOrTicketsOnlyChange(repo, { forPush: true }), true);
      assert.equal(checkVerifyReceipt(repo, { forPush: true }).ok, true);

      // Unverified code commit ahead of origin/main + dirty .tickets/ scratch file MUST fail forPush
      writeFileSync(join(repo, "hello.ts"), "export const a = 3;\n", "utf8");
      commitAll(repo, "unverified code ahead of origin/main");
      writeFileSync(
        join(repo, ".tickets/setup/scratch.md"),
        "# Dirty ticket scratch\n",
        "utf8",
      );
      assert.equal(isDocsOrTicketsOnlyChange(repo, { forPush: true }), false);
      assert.equal(checkVerifyReceipt(repo, { forPush: true }).ok, false);
      rmSync(join(repo, ".tickets/setup/scratch.md"));
      execFileSync("git", ["update-ref", "-d", "refs/remotes/origin/main"], {
        cwd: repo,
      });

      // Unverified code commit followed by a .tickets/ commit STILL fails clean-tree receipt check
      writeVerifyReceipt(repo);
      writeFileSync(join(repo, "hello.ts"), "export const a = 4;\n", "utf8");
      commitAll(repo, "unverified code");
      writeFileSync(
        join(repo, ".tickets/setup/PLAN.md"),
        "# Attempted launder\n",
        "utf8",
      );
      commitAll(repo, "docs on top of unverified code");
      assert.equal(
        checkVerifyReceipt(repo, { mechanicalOnly: true }).ok,
        false,
      );
      assert.equal(
        checkVerifyReceipt(repo, { forPush: true, mechanicalOnly: true }).ok,
        false,
      );
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("enforces separate-session verifier attestation, blocks FAIL and self-attestation, and allows mechanical-only/CI", () => {
    withSimpleRepo("tuke-attest-test-", (repo) => {
      writeVerifyReceipt(repo);

      withCleanEnv(() => {
        // Without agent env flags, mechanical check succeeds
        assert.equal(checkVerifyReceipt(repo).ok, true);
        // With mechanicalOnly, succeeds even without verifier
        assert.equal(
          checkVerifyReceipt(repo, { mechanicalOnly: true }).ok,
          true,
        );
        // With CI=true, skips verifier requirement even if committerSessionId is passed
        process.env.CI = "true";
        assert.equal(
          checkVerifyReceipt(repo, { committerSessionId: "ses_coder" }).ok,
          true,
        );
        delete process.env.CI;

        // Agent mode without attestation fails
        assert.equal(
          checkVerifyReceipt(repo, {
            agentMode: true,
            committerSessionId: "ses_coder",
          }).ok,
          false,
        );

        // Self-attestation by ses_coder fails when ses_coder tries to commit
        const selfAttest = attestVerifyReceipt(repo, {
          verdict: "PASS",
          summary: "self",
          sessionId: "ses_coder",
        });
        assert.equal(selfAttest.ok, true);
        const selfCheck = checkVerifyReceipt(repo, {
          committerSessionId: "ses_coder",
        });
        assert.equal(selfCheck.ok, false);
        assert.ok(selfCheck.reason.includes("Self-attestation"));

        // FAIL verdict blocks commit even from a distinct session
        const failAttest = attestVerifyReceipt(repo, {
          verdict: "FAIL",
          summary: "found bug",
          sessionId: "ses_verifier",
        });
        assert.equal(failAttest.ok, true);
        assert.equal(
          checkVerifyReceipt(repo, { committerSessionId: "ses_coder" }).ok,
          false,
        );

        // PASS attestation from distinct ses_verifier allows ses_coder to commit
        const passAttest = attestVerifyReceipt(repo, {
          verdict: "PASS",
          summary: "looks good",
          sessionId: "ses_verifier",
        });
        assert.equal(passAttest.ok, true);
        assert.equal(
          checkVerifyReceipt(repo, { committerSessionId: "ses_coder" }).ok,
          true,
        );

        // Invalid verdict and missing sessionId are rejected by attestVerifyReceipt
        assert.equal(
          attestVerifyReceipt(repo, {
            verdict: "MAYBE",
            summary: "bad",
            sessionId: "ses_verifier",
          }).ok,
          false,
        );
        assert.equal(
          attestVerifyReceipt(repo, {
            verdict: "PASS",
            summary: "no session",
            sessionId: "",
          }).ok,
          false,
        );

        // Stale tree edit invalidates both attest and check
        writeFileSync(join(repo, "app.ts"), "export const v = 2;\n", "utf8");
        assert.equal(
          attestVerifyReceipt(repo, {
            verdict: "PASS",
            summary: "stale",
            sessionId: "ses_verifier",
          }).ok,
          false,
        );
        assert.equal(
          checkVerifyReceipt(repo, { committerSessionId: "ses_coder" }).ok,
          false,
        );
      });
    });
  });

  it("rejects legacy schemaVersion 1 receipts and missing passing mechanical steps", () => {
    withSimpleRepo("tuke-schema-test-", (repo) => {
      const { treeHash } = computeWorkingTreeHash(repo);
      mkdirSync(join(repo, ".cache"), { recursive: true });
      writeFileSync(
        join(repo, ".cache/verify-receipt.json"),
        JSON.stringify({ schemaVersion: 1, treeHash }),
        "utf8",
      );
      assert.equal(
        checkVerifyReceipt(repo, { mechanicalOnly: true }).ok,
        false,
      );
      assert.equal(
        attestVerifyReceipt(repo, {
          verdict: "PASS",
          summary: "legacy",
          sessionId: "ses_verifier",
        }).ok,
        false,
      );

      writeFileSync(
        join(repo, ".cache/verify-receipt.json"),
        JSON.stringify({
          schemaVersion: 2,
          treeHash,
          steps: {
            codeCheck: { ok: true },
            coverage: { ok: false },
            mutations: { ok: true },
            e2e: { ok: true },
          },
        }),
        "utf8",
      );
      assert.equal(
        checkVerifyReceipt(repo, { mechanicalOnly: true }).ok,
        false,
      );
    });
  });
});

describe("verify-gate-guard", () => {
  it("blocks shell wrappers, hook bypasses, env forgery, receipt tampering, and self-attestation while allowing valid commands", () => {
    withSimpleRepo("tuke-gate-guard-test-", (repo) => {
      // Harmless commands pass even without a receipt
      assert.equal(inspectAgentShellCommand(repo, "git status"), undefined);
      assert.equal(
        inspectAgentShellCommand(repo, 'git log --grep="git commit" -n 5'),
        undefined,
      );
      assert.equal(
        inspectAgentShellCommand(repo, "cat .cache/verify-receipt.json"),
        undefined,
      );

      // Wrapper & bypass commands are blocked
      assert.ok(
        inspectAgentShellCommand(repo, "/usr/bin/git commit -m x", {
          committerSessionId: "ses_coder",
        }),
      );
      assert.ok(
        inspectAgentShellCommand(
          repo,
          "command git --git-dir=.git commit -m x",
          {
            committerSessionId: "ses_coder",
          },
        ),
      );
      assert.ok(
        inspectAgentShellCommand(repo, "bash -c 'git commit --no-verif -m x'", {
          committerSessionId: "ses_coder",
        }),
      );
      assert.ok(
        inspectAgentShellCommand(
          repo,
          "OPENCODE_SESSION_ID=ses_other pnpm verify:attest --verdict PASS",
          { committerSessionId: "ses_coder" },
        ),
      );
      assert.ok(
        inspectAgentShellCommand(repo, "tee .cache/verify-receipt.json", {
          committerSessionId: "ses_coder",
        }),
      );
      assert.ok(
        inspectAgentShellCommand(
          repo,
          "echo '{}' > .cache/verify-receipt.json",
          { committerSessionId: "ses_coder" },
        ),
      );
      // Export session forgery across statements (;, &&, newline) is blocked
      for (const cmd of [
        'export OPENCODE_SESSION_ID=ses_fake; pnpm verify:attest -- --verdict PASS --summary "self"',
        'export OPENCODE_SESSION_ID=ses_fake && pnpm verify:attest -- --verdict PASS --summary "self"',
        "export OPENCODE_SESSION_ID=ses_fake\nnode scripts/verify-receipt.mjs attest --verdict PASS",
        'ANTIGRAVITY_CONVERSATION_ID=agy_fake pnpm verify:attest -- --verdict PASS --summary "self"',
        'export ANTIGRAVITY_CONVERSATION_ID=agy_fake && pnpm verify:attest -- --verdict PASS --summary "self"',
        'ANTIGRAVITY_AGENT=0 git commit -m "bypass"',
        '$(git commit --no-verify -m "x")',
        "`git push --no-verify`",
      ]) {
        assert.ok(
          inspectAgentShellCommand(repo, cmd, {
            committerSessionId: "ses_coder",
          }),
          `expected block for: ${cmd}`,
        );
      }

      // Self-attested receipt is blocked via event.sessionID
      writeVerifyReceipt(repo);
      attestVerifyReceipt(repo, {
        verdict: "PASS",
        summary: "self",
        sessionId: "ses_coder",
      });
      const selfBlocked = inspectAgentShellCommand(
        repo,
        'git commit -m "ship"',
        { committerSessionId: "ses_coder" },
      );
      assert.ok(selfBlocked);
      assert.ok(selfBlocked.includes("Self-attestation"));

      // Distinct verifier PASS attestation allows valid commits, but still blocks quoted/attached bypass flags
      attestVerifyReceipt(repo, {
        verdict: "PASS",
        summary: "verified",
        sessionId: "ses_verifier",
      });
      assert.equal(
        inspectAgentShellCommand(repo, 'git commit -m "ship"', {
          committerSessionId: "ses_coder",
        }),
        undefined,
      );
      assert.equal(
        inspectAgentShellCommand(
          repo,
          'git commit -m "document --no-verify and core.hooksPath; -n"',
          { committerSessionId: "ses_coder" },
        ),
        undefined,
      );
      assert.equal(
        inspectAgentShellCommand(repo, 'git commit -m"note"', {
          committerSessionId: "ses_coder",
        }),
        undefined,
      );
      for (const bypassCmd of [
        'git commit "--no-verify" -m "msg"',
        "git commit '--no-verif' -m \"msg\"",
        'git commit "-n" -m "msg"',
        'git push "--no-verify"',
        'git -c "core.hooksPath=/dev/null" commit -m "msg"',
        'git commit -anm"fix"',
      ]) {
        assert.ok(
          inspectAgentShellCommand(repo, bypassCmd, {
            committerSessionId: "ses_coder",
          }),
          `expected bypass block for: ${bypassCmd}`,
        );
      }
      // Attached -C"repo" still parses as a commit (blocked without receipt, allowed with valid attested receipt)
      assert.equal(
        inspectAgentShellCommand(repo, 'git -C"repo" commit -m x', {
          committerSessionId: "ses_coder",
        }),
        undefined,
      );
      rmSync(join(repo, ".cache/verify-receipt.json"));
      assert.ok(
        inspectAgentShellCommand(repo, 'git -C"repo" commit -m x', {
          committerSessionId: "ses_coder",
        }),
      );
    });
  });
});

describe("check-files planning & canonicalization", () => {
  const sampleWorkspace = [
    {
      name: "@tuke/api-contract",
      dir: "packages/api-contract",
      deps: new Set(),
      hasCheckTypes: true,
      hasTest: true,
      hasTestRelated: true,
    },
    {
      name: "@tuke/components",
      dir: "packages/components",
      deps: new Set(),
      hasCheckTypes: true,
      hasTest: true,
      hasTestRelated: true,
    },
    {
      name: "@tuke/widgets",
      dir: "packages/widgets",
      deps: new Set(["@tuke/components"]),
      hasCheckTypes: true,
      hasTest: true,
      hasTestRelated: true,
    },
    {
      name: "@tuke/features",
      dir: "packages/features",
      deps: new Set(["@tuke/components", "@tuke/widgets"]),
      hasCheckTypes: true,
      hasTest: true,
      hasTestRelated: true,
    },
    {
      name: "@tuke/app-web",
      dir: "apps/web",
      deps: new Set([
        "@tuke/api-contract",
        "@tuke/components",
        "@tuke/features",
      ]),
      hasCheckTypes: true,
      hasTest: true,
      hasTestRelated: true,
    },
    {
      name: "@tuke/service-api",
      dir: "services/api",
      deps: new Set(["@tuke/api-contract"]),
      hasCheckTypes: true,
      hasTest: true,
      hasTestRelated: true,
    },
  ];

  it("computes transitive reverse dependents via BFS and terminates on cycles", () => {
    const cyclic = [
      { name: "a", dir: "packages/a", deps: new Set(["c"]) },
      { name: "b", dir: "packages/b", deps: new Set(["a"]) },
      { name: "c", dir: "packages/c", deps: new Set(["b"]) },
    ];
    assert.deepEqual(
      computeTransitiveDependents(cyclic, ["a"]).map((p) => p.name),
      ["b", "c"],
    );
    assert.deepEqual(
      computeTransitiveDependents(sampleWorkspace, ["@tuke/components"]).map(
        (p) => p.name,
      ),
      ["@tuke/widgets", "@tuke/features", "@tuke/app-web"],
    );
  });

  it("plans transitive typechecks, downstream tests, and full-repo jscpd for shared source edits", () => {
    const checks = planFileChecks(sampleWorkspace, [
      "packages/components/icons/Icons.tsx",
    ]);
    const labels = checks.map((c) => c.label);
    for (const dir of [
      "packages/components",
      "packages/widgets",
      "packages/features",
      "apps/web",
    ]) {
      assert.equal(labels.includes(`check:types (${dir})`), true);
    }
    for (const dir of ["packages/widgets", "packages/features", "apps/web"]) {
      assert.equal(labels.includes(`vitest (${dir})`), true);
    }
    assert.equal(labels.includes("vitest related (packages/components)"), true);
    const jscpd = checks.find((c) => c.label === "jscpd");
    assert.deepEqual(jscpd?.args, ["exec", "jscpd", "--config", ".jscpd.json"]);
  });

  it("keeps test-only edits local without scheduling downstream full test suites", () => {
    const checks = planFileChecks(sampleWorkspace, [
      "packages/components/icons/Icons.test.tsx",
    ]);
    const labels = checks.map((c) => c.label);
    assert.equal(labels.includes("vitest related (packages/components)"), true);
    assert.equal(labels.includes("vitest (packages/widgets)"), false);
    assert.equal(labels.includes("vitest (packages/features)"), false);
    assert.equal(labels.includes("vitest (apps/web)"), false);
    assert.equal(labels.includes("check:types (packages/components)"), true);
    assert.equal(labels.includes("check:types (apps/web)"), true);
  });

  it("propagates api-contract edits to both apps/web and services/api", () => {
    const checks = planFileChecks(sampleWorkspace, [
      "packages/api-contract/index.ts",
    ]);
    const labels = checks.map((c) => c.label);
    assert.equal(labels.includes("check:types (packages/api-contract)"), true);
    assert.equal(labels.includes("check:types (apps/web)"), true);
    assert.equal(labels.includes("check:types (services/api)"), true);
    assert.equal(labels.includes("vitest (apps/web)"), true);
    assert.equal(labels.includes("vitest (services/api)"), true);
    assert.equal(
      labels.includes("vitest related (packages/api-contract)"),
      true,
    );
  });

  it("resolves symlinked skill paths to their canonical .agents/skills paths and rejects outside symlinks", () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const repo = mkdtempSync(join(TMP_BASE, "tuke-check-files-"));
    const outside = mkdtempSync(join(TMP_BASE, "tuke-outside-"));
    try {
      mkdirSync(join(repo, ".agents/skills/tuke-verify"), { recursive: true });
      writeFileSync(
        join(repo, ".agents/skills/tuke-verify/SKILL.md"),
        "# Verify\n",
        "utf8",
      );
      mkdirSync(join(repo, ".opencode"), { recursive: true });
      symlinkSync("../.agents/skills", join(repo, ".opencode/skills"));

      writeFileSync(join(outside, "escape.md"), "# Outside\n", "utf8");
      symlinkSync(join(outside, "escape.md"), join(repo, "escape.md"));

      const canonical = resolveCanonicalFiles(repo, [
        "--",
        ".opencode/skills/tuke-verify/SKILL.md",
        ".agents/skills/tuke-verify/SKILL.md",
        "escape.md",
      ]);

      assert.deepEqual(canonical, [".agents/skills/tuke-verify/SKILL.md"]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("github actions verify workflow", () => {
  it("pins the clean-room CI toolchain, ordering, docs fast-path, and per-job Playwright setup", () => {
    const workflow = readFileSync(".github/workflows/verify.yml", "utf8");
    const setupAction = readFileSync(
      ".github/actions/setup-workspace/action.yml",
      "utf8",
    );
    const pnpmSetupIdx = setupAction.indexOf("pnpm/action-setup@v6");
    const nodeSetupIdx = setupAction.indexOf("actions/setup-node@v4");

    assert.ok(pnpmSetupIdx > 0, "expected pnpm/action-setup@v6");
    assert.ok(nodeSetupIdx > 0, "expected actions/setup-node@v4");
    assert.ok(
      pnpmSetupIdx < nodeSetupIdx,
      "pnpm/action-setup@v6 must run before actions/setup-node@v4",
    );
    assert.ok(workflow.includes("uses: ./.github/actions/setup-workspace"));
    assert.ok(workflow.includes("fetch-depth: 0"));
    assert.ok(setupAction.includes('node-version: "24"'));
    assert.ok(setupAction.includes("pnpm install --frozen-lockfile"));
    assert.ok(setupAction.includes("actions/cache@v4"));
    assert.ok(setupAction.includes("~/.cache/ms-playwright"));
    assert.ok(setupAction.includes("playwright --version"));
    assert.ok(
      setupAction.includes(
        "pnpm --filter @tuke/app-web exec playwright install chromium",
      ),
    );
    assert.ok(!setupAction.includes("--with-deps"));
    assert.ok(workflow.includes(".docs/"));
    assert.ok(workflow.includes(".tickets/"));
    const jobBlocks = new Map();
    for (const part of workflow.split(/\n(?= {2}[a-z0-9-]+:\n)/u)) {
      const m = /^ {2}([a-z0-9-]+):/u.exec(part);
      if (m) jobBlocks.set(m[1], part);
    }
    const detectBlock = jobBlocks.get("detect");
    assert.ok(detectBlock, "missing detect job block");
    assert.ok(
      detectBlock.includes("mutations_need_playwright"),
      "detect must output mutations_need_playwright",
    );
    for (const job of ["code-check", "e2e"]) {
      const block = jobBlocks.get(job);
      assert.ok(block, `missing job block ${job}`);
      assert.ok(
        block.includes('install-playwright: "true"'),
        `${job} must install Playwright Chromium`,
      );
    }
    const mutationsBlock = jobBlocks.get("mutations");
    assert.ok(mutationsBlock, "missing mutations job block");
    assert.ok(
      mutationsBlock.includes(
        `install-playwright: \${{ needs.detect.outputs.mutations_need_playwright }}`,
      ),
      "mutations must scope Playwright Chromium install via detect output",
    );
    const lintBlock = jobBlocks.get("lint");
    assert.ok(lintBlock, "missing lint job block");
    assert.ok(!lintBlock.includes("install-playwright"));
    assert.ok(workflow.includes("TUKE_DIFF_BASE"));
    assert.ok(workflow.includes("run: pnpm code-check"));
    assert.ok(workflow.includes("run: pnpm check:coverage"));
    assert.ok(workflow.includes("run: task verify:e2e"));
    assert.ok(workflow.includes("shard: [1, 2, 3, 4]"));
    assert.ok(workflow.includes("actions/cache@v4"));
    assert.ok(workflow.includes(".cache/stryker-incremental"));
    assert.ok(workflow.includes("--merge-reports .cache/mutation-shards"));
    assert.ok(
      workflow.includes(
        "needs: [detect, policy-gate, lint, code-check, e2e, mutations]",
      ),
    );
    assert.ok(jobBlocks.has("policy-gate"), "missing policy-gate job block");
    assert.ok(workflow.includes("change-proof-dashboard"));
    assert.ok(workflow.includes("factory-guardrails.mjs ci-gate"));
    assert.ok(workflow.includes("factory-guardrails.mjs ci-proof"));
    assert.ok(
      workflow.includes(
        `TUKE_PROOF_ARTIFACTS_DIR: \${{ github.workspace }}/.cache/ci-proof-artifacts`,
      ),
      "TUKE_PROOF_ARTIFACTS_DIR must be absolute so package-scoped Playwright writes to repo root",
    );
    assert.ok(
      !workflow.includes("TUKE_PROOF_ARTIFACTS_DIR: .cache/ci-proof-artifacts"),
    );
    assert.ok(
      workflow.includes("docker compose -f compose.services.yaml logs"),
    );
    assert.ok(
      workflow.includes("docker compose -f compose.services.yaml down -v"),
    );
    assert.ok(!workflow.includes("corepack enable"));
    assert.ok(workflow.includes("--no-renames"));
    assert.ok(!workflow.includes("grep -Evq"));
    assert.ok(workflow.includes("include-hidden-files: true"));
  });

  it("gates actionlint and act workflow checks strictly to .github/ changes", () => {
    assert.equal(hasGithubChanges([".github/workflows/verify.yml"]), true);
    assert.equal(hasGithubChanges([".github"]), true);
    assert.equal(hasGithubChanges([".github\\workflows\\verify.yml"]), true);
    assert.equal(hasGithubChanges(["apps/web/src/App.tsx"]), false);
    assert.equal(hasGithubChanges(["docs/.github/note.md"]), false);

    const ghPlan = planFileChecks([], [".github/workflows/verify.yml"]);
    assert.equal(
      ghPlan.some((c) => c.label === "check:workflows (actionlint)"),
      true,
    );
    const nonGhPlan = planFileChecks([], ["scripts/check-files.mjs"]);
    assert.equal(
      nonGhPlan.some((c) => c.label === "check:workflows (actionlint)"),
      false,
    );

    withSimpleRepo("tuke-gh-detect-", (repo) => {
      assert.equal(hasGithubChanges(collectChangedPaths(repo).paths), false);

      // Untracked workflow file triggers .github/ detection
      mkdirSync(join(repo, ".github/workflows"), { recursive: true });
      writeFileSync(
        join(repo, ".github/workflows/verify.yml"),
        "name: verify\non: push\n",
        "utf8",
      );
      assert.equal(hasGithubChanges(collectChangedPaths(repo).paths), true);
      commitAll(repo, "add workflow");

      // Pure line deletion inside .github/ MUST still be detected
      writeFileSync(
        join(repo, ".github/workflows/verify.yml"),
        "name: verify\n",
        "utf8",
      );
      assert.equal(hasGithubChanges(collectChangedPaths(repo).paths), true);
      commitAll(repo, "delete line in workflow");

      // Rename out of .github/ MUST still be detected (--no-renames)
      mkdirSync(join(repo, "docs"), { recursive: true });
      execFileSync(
        "git",
        ["mv", ".github/workflows/verify.yml", "docs/verify.yml"],
        { cwd: repo },
      );
      assert.equal(hasGithubChanges(collectChangedPaths(repo).paths), true);
      commitAll(repo, "move workflow out of .github");

      // Deleting a file under .github/ MUST still be detected
      writeFileSync(
        join(repo, ".github/workflows/old.yml"),
        "name: old\n",
        "utf8",
      );
      commitAll(repo, "add old workflow");
      execFileSync("git", ["rm", ".github/workflows/old.yml"], { cwd: repo });
      assert.equal(hasGithubChanges(collectChangedPaths(repo).paths), true);
      commitAll(repo, "remove old workflow");

      // Untracked non-source binary file is listed by collectChangedPaths without breaking testable-file filtering
      writeFileSync(join(repo, "blob.bin"), Buffer.from([0, 255, 1, 2]));
      assert.equal(collectChangedPaths(repo).paths.has("blob.bin"), true);
      assert.equal(collectChangedTestableFiles(repo).changed.size, 0);
    });
  });

  it("executes the workflow docs-only detection safely across large diffs, renames, and zero/empty pushes", () => {
    const workflow = readFileSync(".github/workflows/verify.yml", "utf8");
    const stepMatch =
      /- name: Detect docs\/tickets-only changes[\s\S]*?run: \|\n(?<body>[\s\S]*?)\n\n {2}lint:/u.exec(
        workflow,
      );
    assert.ok(stepMatch?.groups?.body, "could not extract detect step script");
    const script = stepMatch.groups.body.replace(/^ {10}/gmu, "");

    withSimpleRepo("tuke-ci-detect-", (repo) => {
      const runDetect = (envOverrides) => {
        mkdirSync(join(repo, ".cache"), { recursive: true });
        const outFile = join(repo, ".cache/github-output");
        writeFileSync(outFile, "", "utf8");
        execFileSync("bash", ["-c", script], {
          cwd: repo,
          env: {
            ...process.env,
            GITHUB_OUTPUT: outFile,
            EVENT_NAME: "push",
            BASE_REF: "",
            BEFORE_SHA: "",
            ...envOverrides,
          },
        });
        return Object.fromEntries(
          readFileSync(outFile, "utf8")
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line) => line.split("=")),
        );
      };

      const baseSha = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: repo,
        encoding: "utf8",
      }).trim();

      // Empty diff and zero-SHA initial push fail closed (docs_only=false, mutations_need_playwright=true)
      assert.deepEqual(runDetect({ BEFORE_SHA: baseSha }), {
        docs_only: "false",
        mutations_need_playwright: "true",
        github_changed: "false",
      });
      assert.deepEqual(runDetect({ BEFORE_SHA: "0".repeat(40) }), {
        docs_only: "false",
        mutations_need_playwright: "true",
        github_changed: "false",
      });

      // Docs-only commit passes fast-path and skips browser setup
      mkdirSync(join(repo, ".docs"), { recursive: true });
      writeFileSync(join(repo, ".docs/note.md"), "# note\n", "utf8");
      commitAll(repo, "docs only");
      const docsSha = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: repo,
        encoding: "utf8",
      }).trim();
      assert.deepEqual(runDetect({ BEFORE_SHA: baseSha }), {
        docs_only: "true",
        mutations_need_playwright: "false",
        github_changed: "false",
      });

      // Governed canonical docs (.docs/ARCHITECTURE.md, .docs/change-proof/*) MUST NOT fast-path
      writeFileSync(
        join(repo, ".docs/ARCHITECTURE.md"),
        "# Architecture\n",
        "utf8",
      );
      commitAll(repo, "governed doc edit");
      const govDocSha = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: repo,
        encoding: "utf8",
      }).trim();
      assert.deepEqual(runDetect({ BEFORE_SHA: docsSha }), {
        docs_only: "false",
        mutations_need_playwright: "false",
        github_changed: "false",
      });

      // Rename from source into .docs/ MUST NOT fast-path (requires --no-renames)
      execFileSync("git", ["mv", "app.ts", ".docs/moved.md"], { cwd: repo });
      commitAll(repo, "rename source into docs");
      assert.deepEqual(runDetect({ BEFORE_SHA: govDocSha }), {
        docs_only: "false",
        mutations_need_playwright: "false",
        github_changed: "false",
      });

      // Large (>64KB) diff with a single code file + many docs files MUST stay docs_only=false
      const preBigSha = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: repo,
        encoding: "utf8",
      }).trim();
      writeFileSync(join(repo, "src-trigger.ts"), "export const x = 1;\n");
      for (let i = 0; i < 4000; i++) {
        writeFileSync(join(repo, `.docs/file-${i}.md`), "x\n");
      }
      commitAll(repo, "big mixed diff");
      const afterBigSha = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: repo,
        encoding: "utf8",
      }).trim();
      assert.deepEqual(runDetect({ BEFORE_SHA: preBigSha }), {
        docs_only: "false",
        mutations_need_playwright: "false",
        github_changed: "false",
      });

      // Node-only service package change skips Playwright in mutations
      mkdirSync(join(repo, "services/api/src"), { recursive: true });
      writeFileSync(
        join(repo, "services/api/vitest.config.ts"),
        'export default { test: { environment: "node" } };\n',
        "utf8",
      );
      writeFileSync(
        join(repo, "services/api/src/index.ts"),
        "export const api = 1;\n",
        "utf8",
      );
      commitAll(repo, "node service change");
      const afterServiceSha = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: repo,
        encoding: "utf8",
      }).trim();
      assert.deepEqual(runDetect({ BEFORE_SHA: afterBigSha }), {
        docs_only: "false",
        mutations_need_playwright: "false",
        github_changed: "false",
      });

      // Browser-tested package change enables Playwright in mutations
      mkdirSync(join(repo, "packages/components/src"), { recursive: true });
      writeFileSync(
        join(repo, "packages/components/vitest.config.ts"),
        'import { playwright } from "@vitest/browser-playwright";\n',
        "utf8",
      );
      writeFileSync(
        join(repo, "packages/components/src/Button.tsx"),
        "export const Button = () => null;\n",
        "utf8",
      );
      commitAll(repo, "browser package change");
      const afterBrowserSha = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: repo,
        encoding: "utf8",
      }).trim();
      assert.deepEqual(runDetect({ BEFORE_SHA: afterServiceSha }), {
        docs_only: "false",
        mutations_need_playwright: "true",
        github_changed: "false",
      });

      // .github/ workflow edits set github_changed=true
      mkdirSync(join(repo, ".github/workflows"), { recursive: true });
      writeFileSync(
        join(repo, ".github/workflows/verify.yml"),
        "name: verify\n",
        "utf8",
      );
      commitAll(repo, "workflow change");
      assert.deepEqual(runDetect({ BEFORE_SHA: afterBrowserSha }), {
        docs_only: "false",
        mutations_need_playwright: "false",
        github_changed: "true",
      });
    });
  });
});

describe("git-identity and agy-pre-tool-hook", () => {
  const baseNonAgentEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };

  it("enforces agent git author and committer identity only inside agent sessions", () => {
    withSimpleRepo("tuke-git-id-", (repo) => {
      execFileSync("git", ["config", "user.name", "Personal User"], {
        cwd: repo,
      });
      execFileSync("git", ["config", "user.email", "personal@example.com"], {
        cwd: repo,
      });

      const human = checkAgentGitIdentity(repo, { env: baseNonAgentEnv });
      assert.equal(human.ok, true);
      assert.equal(human.skipped, true);

      const agentTriggers = [
        { ANTIGRAVITY_AGENT: "1" },
        { TUKE_AGENT_SESSION: "1" },
        { OPENCODE_SESSION_ID: "ses_123" },
        { ANTIGRAVITY_CONVERSATION_ID: "conv_123" },
      ];
      for (const trigger of agentTriggers) {
        const mismatch = checkAgentGitIdentity(repo, {
          env: { ...baseNonAgentEnv, ...trigger },
          homeDir: "/home/agent",
        });
        assert.equal(mismatch.ok, false);
        assert.equal(mismatch.skipped, false);
        assert.match(
          mismatch.reason,
          /beardedtim-agent <coding-agent@mck-p\.com>/u,
        );
        assert.match(mismatch.reason, /GIT_AUTHOR_NAME='beardedtim-agent'/u);
      }

      // Partial mismatch (author right, committer wrong) still fails
      const committerMismatch = checkAgentGitIdentity(repo, {
        env: {
          ...baseNonAgentEnv,
          ANTIGRAVITY_AGENT: "1",
          GIT_AUTHOR_NAME: AGENT_GIT_NAME,
          GIT_AUTHOR_EMAIL: AGENT_GIT_EMAIL,
        },
      });
      assert.equal(committerMismatch.ok, false);
      assert.match(committerMismatch.reason, /GIT_COMMITTER_IDENT=/u);

      // Spoofed email suffix fails exact boundary check
      const spoofed = checkAgentGitIdentity(repo, {
        env: {
          ...baseNonAgentEnv,
          ANTIGRAVITY_AGENT: "1",
          GIT_AUTHOR_NAME: AGENT_GIT_NAME,
          GIT_AUTHOR_EMAIL: `${AGENT_GIT_EMAIL}.evil`,
          GIT_COMMITTER_NAME: AGENT_GIT_NAME,
          GIT_COMMITTER_EMAIL: `${AGENT_GIT_EMAIL}.evil`,
        },
      });
      assert.equal(spoofed.ok, false);

      // Matching agent identity passes
      const matching = checkAgentGitIdentity(repo, {
        env: {
          ...baseNonAgentEnv,
          ANTIGRAVITY_AGENT: "1",
          GIT_AUTHOR_NAME: AGENT_GIT_NAME,
          GIT_AUTHOR_EMAIL: AGENT_GIT_EMAIL,
          GIT_COMMITTER_NAME: AGENT_GIT_NAME,
          GIT_COMMITTER_EMAIL: AGENT_GIT_EMAIL,
        },
      });
      assert.equal(matching.ok, true);
      assert.equal(matching.skipped, false);
      assert.ok(matching.authorIdent.startsWith(`${AGENT_GIT_IDENT} `));
      assert.ok(matching.committerIdent.startsWith(`${AGENT_GIT_IDENT} `));
    });
  });

  it("rewrites only git run_command payloads via PreToolUse overwrite and stays idempotent", () => {
    const nonGitCommands = [
      "pnpm test",
      "ls -la .gitignore .githooks",
      "echo digital github legit",
    ];
    for (const cmd of nonGitCommands) {
      assert.equal(hasGitInvocation(cmd), false);
      assert.deepEqual(
        handlePreToolUse(
          { toolCall: { name: "run_command", args: { CommandLine: cmd } } },
          { homeDir: "/home/tester" },
        ),
        { decision: "allow" },
      );
    }

    assert.deepEqual(
      handlePreToolUse({
        toolCall: { name: "read_file", args: { Path: "/tmp/a.txt" } },
      }),
      { decision: "allow" },
    );

    const gitCommands = [
      "git status",
      "cd sub && git diff --stat",
      "/usr/bin/git fetch origin",
      "git log -n 1 --format='%h'",
      "gh auth status",
      "gh pr create --fill",
    ];
    const expectedPrefix = formatAgentGitExportPrefix("/home/test's dir");
    assert.ok(
      expectedPrefix.includes(
        "GIT_SSH_COMMAND='ssh -i /home/test'\\''s dir/.ssh/id_ed25519_machine -o IdentitiesOnly=yes'",
      ),
    );
    assert.ok(
      expectedPrefix.includes(
        "GH_CONFIG_DIR='/home/test'\\''s dir/.config/gh-agent'",
      ),
    );

    for (const cmd of gitCommands) {
      const res = handlePreToolUse(
        { toolCall: { name: "run_command", args: { CommandLine: cmd } } },
        { homeDir: "/home/test's dir" },
      );
      assert.equal(res.decision, "allow");
      assert.equal(res.overwrite?.CommandLine, `${expectedPrefix}\n${cmd}`);

      // Running the hook again on an already-prefixed command is a no-op
      const second = injectAgentGitEnv(
        res.overwrite.CommandLine,
        "/home/test's dir",
      );
      assert.equal(second.rewritten, false);
    }
  });

  it("enforces verify-gate and .env secret denylist across Antigravity and OpenCode guards", () => {
    // Protected .env paths are blocked, .env.example and regular files are allowed
    for (const secretPath of [
      ".env",
      "services/api/.env.dev",
      "/home/mothew/Projects/tuke/services/api/.env.dev",
      "apps/web/.env.local",
      "services\\api\\.env.production",
    ]) {
      assert.equal(isProtectedEnvPath(secretPath), true);
      assert.equal(inspectAgentFileRead(secretPath), ENV_SECRET_DENY_REASON);
      for (const toolName of ["read_file", "view_file"]) {
        assert.deepEqual(
          handlePreToolUse({
            toolCall: { name: toolName, args: { Path: secretPath } },
          }),
          { decision: "deny", reason: ENV_SECRET_DENY_REASON },
        );
      }
    }

    for (const allowedPath of [
      ".env.example",
      "services/api/.env.example",
      "services/api/src/env.dev.ts",
      "README.md",
    ]) {
      assert.equal(isProtectedEnvPath(allowedPath), false);
      assert.equal(inspectAgentFileRead(allowedPath), undefined);
      assert.deepEqual(
        handlePreToolUse({
          toolCall: { name: "read_file", args: { Path: allowedPath } },
        }),
        { decision: "allow" },
      );
    }

    withSimpleRepo("tuke-agy-guard-", (repo) => {
      // Direct shell reads of .env secret files are denied
      const forbiddenShellCommands = [
        "cat services/api/.env.dev",
        "head -n 5 .env",
        "grep TOGETHER services/api/.env.dev",
        "rg KEY services/api/.env.local",
        "source services/api/.env.dev",
        ". services/api/.env.dev",
        "cat < services/api/.env.dev",
        'sh -c "cat services/api/.env.dev"',
        `node -e "console.log(fs.readFileSync('services/api/.env.dev', 'utf8'))"`,
        `python3 -c "print(open('services/api/.env.dev').read())"`,
      ];
      for (const cmd of forbiddenShellCommands) {
        assert.equal(
          inspectAgentShellCommand(repo, cmd, {
            committerSessionId: "conv_1",
          }),
          ENV_SECRET_DENY_REASON,
          `expected deny for: ${cmd}`,
        );
        const hookRes = handlePreToolUse({
          cwd: repo,
          conversationId: "conv_1",
          toolCall: { name: "run_command", args: { CommandLine: cmd } },
        });
        assert.deepEqual(hookRes, {
          decision: "deny",
          reason: ENV_SECRET_DENY_REASON,
        });
      }

      // Allowed .env.example reads and Node --env-file local dev invocations pass
      const allowedShellCommands = [
        "cat services/api/.env.example",
        "grep TOGETHER services/api/.env.example",
        "node --env-file-if-exists=.env.dev --watch src/main.ts",
        "node --env-file=.env.dev src/main.ts",
        "node --env-file-if-exists services/api/.env.dev src/main.ts",
      ];
      for (const cmd of allowedShellCommands) {
        assert.equal(
          inspectAgentShellCommand(repo, cmd, {
            committerSessionId: "conv_1",
          }),
          undefined,
          `expected allow for: ${cmd}`,
        );
        const hookRes = handlePreToolUse({
          cwd: repo,
          conversationId: "conv_1",
          toolCall: { name: "run_command", args: { CommandLine: cmd } },
        });
        assert.equal(hookRes.decision, "allow");
      }

      // Unverified git commit and --no-verify bypass are denied by verify-gate via PreToolUse
      writeFileSync(join(repo, "app.ts"), "export const v = 2;\n", "utf8");
      const unverifiedCommit = handlePreToolUse({
        cwd: repo,
        conversationId: "conv_1",
        toolCall: {
          name: "run_command",
          args: { CommandLine: 'git commit -m "unverified"' },
        },
      });
      assert.equal(unverifiedCommit.decision, "deny");
      assert.match(unverifiedCommit.reason, /Cannot run `git commit`/u);

      const noVerifyCommit = handlePreToolUse({
        cwd: repo,
        conversationId: "conv_1",
        toolCall: {
          name: "run_command",
          args: { CommandLine: 'git commit --no-verify -m "bypass"' },
        },
      });
      assert.equal(noVerifyCommit.decision, "deny");
      assert.match(noVerifyCommit.reason, /Bypassing git verification hooks/u);

      // Read-only verifier guard denies edit_file/write_file during active verification pass
      writeVerifyReceipt(repo, {
        runnerSessionId: "ses_builder",
      });
      for (const writeTool of ["edit_file", "write_file"]) {
        assert.deepEqual(
          handlePreToolUse({
            cwd: repo,
            conversationId: "ses_verifier",
            toolCall: { name: writeTool, args: { Path: join(repo, "app.ts") } },
          }),
          { decision: "deny", reason: VERIFIER_WRITE_DENY_REASON },
        );
        // Builder session itself is allowed to write
        assert.deepEqual(
          handlePreToolUse({
            cwd: repo,
            conversationId: "ses_builder",
            toolCall: { name: writeTool, args: { Path: join(repo, "app.ts") } },
          }),
          { decision: "allow" },
        );
      }

      // After verifier attests PASS, verifier remains read-only while a new builder session is allowed
      attestVerifyReceipt(repo, {
        sessionId: "ses_verifier",
        verdict: "PASS",
        summary: "Verified",
      });
      assert.deepEqual(
        handlePreToolUse({
          cwd: repo,
          conversationId: "ses_verifier",
          toolCall: { name: "edit_file", args: { Path: join(repo, "app.ts") } },
        }),
        { decision: "deny", reason: VERIFIER_WRITE_DENY_REASON },
      );
      assert.deepEqual(
        handlePreToolUse({
          cwd: repo,
          conversationId: "ses_next_builder",
          toolCall: { name: "edit_file", args: { Path: join(repo, "app.ts") } },
        }),
        { decision: "allow" },
      );

      // Explicit verifier session env denies edits unconditionally
      assert.deepEqual(
        handlePreToolUse(
          {
            cwd: repo,
            conversationId: "ses_any",
            toolCall: {
              name: "write_file",
              args: { Path: join(repo, "app.ts") },
            },
          },
          { env: { TUKE_VERIFIER_SESSION: "1" } },
        ),
        { decision: "deny", reason: VERIFIER_WRITE_DENY_REASON },
      );
    });

    // OpenCode verify-gate plugin wires inspectAgentFileRead for read tool parity
    const openCodePlugin = readFileSync(
      ".opencode/plugins/verify-gate/index.ts",
      "utf8",
    );
    assert.ok(openCodePlugin.includes("inspectAgentFileRead"));
  });

  it("executes .agents/hooks.json command end-to-end and wires pre-commit/pre-push before is-exempt", () => {
    const hooksConfig = JSON.parse(readFileSync(".agents/hooks.json", "utf8"));
    const group = hooksConfig["verify-gate-and-git-identity"].PreToolUse[0];
    assert.equal(
      group.matcher,
      "run_command|read_file|view_file|edit_file|write_file",
    );
    const hookCmd = group.hooks[0].command;
    assert.equal(hookCmd, "node ../scripts/agy-pre-tool-hook.mjs");

    const stdout = execFileSync("sh", ["-c", hookCmd], {
      cwd: ".agents",
      input: JSON.stringify({
        hookEventName: "PreToolUse",
        cwd: process.cwd(),
        conversationId: "conv_test",
        toolCall: {
          id: "call_1",
          name: "run_command",
          args: { CommandLine: "git status" },
        },
      }),
      encoding: "utf8",
    });
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.decision, "allow");
    assert.match(
      parsed.overwrite.CommandLine,
      /^export GIT_AUTHOR_NAME='beardedtim-agent'.*GIT_SSH_COMMAND='ssh -i .*id_ed25519_machine -o IdentitiesOnly=yes' GH_CONFIG_DIR='.*\/\.config\/gh-agent'\ngit status$/u,
    );

    const openCodeGitIdentity = readFileSync(
      ".opencode/plugins/git-identity/index.ts",
      "utf8",
    );
    assert.ok(openCodeGitIdentity.includes("GH_CONFIG_DIR"));

    const denyEnvOut = execFileSync("sh", ["-c", hookCmd], {
      cwd: ".agents",
      input: JSON.stringify({
        hookEventName: "PreToolUse",
        toolCall: {
          id: "call_2",
          name: "read_file",
          args: { Path: "/home/mothew/Projects/tuke/services/api/.env.dev" },
        },
      }),
      encoding: "utf8",
    });
    assert.deepEqual(JSON.parse(denyEnvOut), {
      decision: "deny",
      reason: ENV_SECRET_DENY_REASON,
    });

    // Malformed stdin fails open with {"decision":"allow"}
    const fallbackOut = execFileSync("sh", ["-c", hookCmd], {
      cwd: ".agents",
      input: "{not-json",
      encoding: "utf8",
    });
    assert.deepEqual(JSON.parse(fallbackOut), { decision: "allow" });

    // Both git hooks invoke git-identity check before is-exempt
    for (const hookName of ["pre-commit", "pre-push"]) {
      const hookSrc = readFileSync(`.githooks/${hookName}`, "utf8");
      const idIdx = hookSrc.indexOf(
        `node scripts/git-identity.mjs check --hook=${hookName}`,
      );
      const exemptIdx = hookSrc.indexOf("scripts/verify-receipt.mjs is-exempt");
      assert.ok(idIdx >= 0, `${hookName} missing git-identity check`);
      assert.ok(
        idIdx < exemptIdx,
        `${hookName} must enforce git-identity before docs-only exemption`,
      );
    }
  });

  it("wires PostToolUse inner-loop checks and mirrors chakra-ui MCP in .agents/mcp_config.json", () => {
    const hooksConfig = JSON.parse(readFileSync(".agents/hooks.json", "utf8"));
    const postGroup =
      hooksConfig["verify-gate-and-git-identity"].PostToolUse[0];
    assert.equal(postGroup.matcher, "edit_file|write_file");
    assert.equal(
      postGroup.hooks[0].command,
      "node ../scripts/agy-post-tool-hook.mjs",
    );

    const mcpConfig = JSON.parse(
      readFileSync(".agents/mcp_config.json", "utf8"),
    );
    assert.deepEqual(mcpConfig.mcpServers["chakra-ui"], {
      command: "pnpm",
      args: ["dlx", "@chakra-ui/react-mcp"],
    });

    // PostToolUse skips errored edits, non-edit tools, and ignored paths
    assert.deepEqual(
      handlePostToolUse({
        error: "edit failed",
        toolCall: {
          name: "edit_file",
          args: { Path: "scripts/git-identity.mjs" },
        },
      }),
      {},
    );
    assert.deepEqual(
      handlePostToolUse({
        toolCall: {
          name: "read_file",
          args: { Path: "scripts/git-identity.mjs" },
        },
      }),
      {},
    );
    assert.deepEqual(
      handlePostToolUse({
        cwd: process.cwd(),
        toolCall: {
          name: "write_file",
          args: { Path: ".docs/VERIFICATION.md" },
        },
      }),
      {},
    );

    // Passing check leaves result untouched; failing check surfaces diagnostics via overwriteResult
    assert.deepEqual(
      handlePostToolUse(
        {
          cwd: process.cwd(),
          toolCall: {
            name: "edit_file",
            args: { Path: "scripts/git-identity.mjs" },
          },
        },
        { runChecks: () => [] },
      ),
      {},
    );
    const failed = handlePostToolUse(
      {
        cwd: process.cwd(),
        toolCall: {
          name: "edit_file",
          args: { Path: "scripts/git-identity.mjs" },
        },
      },
      { runChecks: () => ["[biome] formatting error"] },
    );
    assert.match(
      failed.overwriteResult,
      /Edit applied to scripts\/git-identity\.mjs.*\[biome\] formatting error/su,
    );
  });
});
