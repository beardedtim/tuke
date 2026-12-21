import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { evaluateDiffCoverage } from "./check-diff-coverage.mjs";
import { evaluateMutationReport } from "./check-diff-mutations.mjs";
import { resolveCanonicalFiles } from "./check-files.mjs";
import {
  collectChangedTestableFiles,
  isEligibleTestableSource,
  parseUnifiedDiffChangedLines,
} from "./git-diff-lines.mjs";
import {
  checkVerifyReceipt,
  computeWorkingTreeHash,
  isDocsOrTicketsOnlyChange,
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
    assert.equal(
      isEligibleTestableSource("packages/components/index.ts"),
      false,
    );
  });

  it("does not fall back to HEAD~1..HEAD when the working tree has non-testable dirty files", () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const repo = mkdtempSync(join(TMP_BASE, "tuke-diff-dirty-test-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: repo });
      mkdirSync(join(repo, "services/api/src"), { recursive: true });
      writeFileSync(
        join(repo, "services/api/package.json"),
        JSON.stringify({
          name: "@tuke/service-api",
          scripts: { test: "vitest run" },
        }),
        "utf8",
      );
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

      // Clean working tree -> falls back to HEAD~1..HEAD (routes.ts)
      const cleanRes = collectChangedTestableFiles(repo);
      assert.equal(cleanRes.changed.has("services/api/src/routes.ts"), true);

      // Dirty working tree with only .tickets/ file -> does NOT fall back to HEAD~1..HEAD
      mkdirSync(join(repo, ".tickets/setup"), { recursive: true });
      writeFileSync(join(repo, ".tickets/setup/PLAN.md"), "# Plan\n", "utf8");
      const dirtyNonSourceRes = collectChangedTestableFiles(repo);
      assert.equal(dirtyNonSourceRes.changed.size, 0);
      assert.equal(dirtyNonSourceRes.byPackage.size, 0);
    } finally {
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
    assert.ok(res.survivors[0].includes("services/api/src/routes.ts:18:12"));
  });
});

describe("verify-receipt", () => {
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
      assert.equal(checkVerifyReceipt(repo).ok, true);

      // Staging additions and deletions with `git add -A` must NOT invalidate the receipt
      execFileSync("git", ["add", "-A"], { cwd: repo });
      assert.equal(computeWorkingTreeHash(repo).treeHash, written.treeHash);
      assert.equal(checkVerifyReceipt(repo).ok, true);

      // Retargeting a tracked symlink MUST invalidate the receipt
      rmSync(join(repo, ".opencode/skills"));
      symlinkSync("../.agents/other-skills", join(repo, ".opencode/skills"));
      assert.equal(checkVerifyReceipt(repo).ok, false);

      // Re-stamp and confirm editing a regular file ALSO invalidates the receipt
      writeVerifyReceipt(repo);
      assert.equal(checkVerifyReceipt(repo).ok, true);
      writeFileSync(join(repo, "hello.ts"), "export const a = 2;\n", "utf8");
      const afterEdit = checkVerifyReceipt(repo);
      assert.equal(afterEdit.ok, false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("exempts .docs/ and .tickets/-only changes without a receipt, preserves receipt across git commit, and blocks mixed or stacked unverified code changes", () => {
    mkdirSync(TMP_BASE, { recursive: true });
    const repo = mkdtempSync(join(TMP_BASE, "tuke-receipt-docs-test-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: repo });
      writeFileSync(join(repo, ".gitignore"), ".cache/\n", "utf8");
      writeFileSync(join(repo, "hello.ts"), "export const a = 1;\n", "utf8");
      commitAll(repo, "init");

      // No receipt exists yet: clean working tree is NOT exempt
      assert.equal(isDocsOrTicketsOnlyChange(repo), false);
      assert.equal(checkVerifyReceipt(repo).ok, false);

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
      assert.equal(checkVerifyReceipt(repo).ok, false);

      // Stamping a receipt and then committing code + docs preserves receipt validity for git push
      const stamped = writeVerifyReceipt(repo);
      commitAll(repo, "verified code + docs");
      assert.equal(computeWorkingTreeHash(repo).treeHash, stamped.treeHash);
      assert.equal(checkVerifyReceipt(repo).ok, true);

      // Subsequent .tickets/ commit does NOT invalidate the code receipt
      writeFileSync(
        join(repo, ".tickets/setup/PLAN.md"),
        "# Updated Plan\n",
        "utf8",
      );
      commitAll(repo, "docs: update ticket");
      assert.equal(computeWorkingTreeHash(repo).treeHash, stamped.treeHash);
      assert.equal(checkVerifyReceipt(repo).ok, true);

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
      assert.equal(checkVerifyReceipt(repo).ok, false);
      assert.equal(checkVerifyReceipt(repo, { forPush: true }).ok, false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("check-files canonicalization", () => {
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
