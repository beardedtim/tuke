import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import process from "node:process";
import {
  collectChangedTestableFiles,
  runIfCliMain,
} from "./git-diff-lines.mjs";

const DEFAULT_MIN_STATEMENT_PCT = 90;
const DEFAULT_MIN_BRANCH_PCT = 80;
const TMP_BASE = "/tmp/opencode";

function rangeIntersectsLines(loc, changedLines) {
  const start = loc?.start?.line;
  const end = loc?.end?.line ?? start;
  if (typeof start !== "number") return false;
  const finalLine = typeof end === "number" && end >= start ? end : start;
  for (let ln = start; ln <= finalLine; ln++) {
    if (changedLines.has(ln)) return true;
  }
  return false;
}

function countEstimatedStatementLines(content, lines) {
  const fileLines = content.split(/\r?\n/u);
  let inBlockComment = false;
  let count = 0;

  for (let i = 0; i < fileLines.length; i++) {
    let rest = fileLines[i].trim();
    let isCommentOnly = false;

    while (true) {
      if (inBlockComment) {
        const endIdx = rest.indexOf("*/");
        if (endIdx === -1) {
          isCommentOnly = true;
          break;
        }
        inBlockComment = false;
        rest = rest.slice(endIdx + 2).trim();
        continue;
      }
      if (rest.startsWith("/*")) {
        const endIdx = rest.indexOf("*/", 2);
        if (endIdx === -1) {
          inBlockComment = true;
          isCommentOnly = true;
          break;
        }
        rest = rest.slice(endIdx + 2).trim();
        continue;
      }
      break;
    }

    if (isCommentOnly || rest.length === 0 || rest.startsWith("//")) continue;
    if (lines.has(i + 1)) count++;
  }

  return count;
}

export function evaluateDiffCoverage(
  coverageByAbsPath,
  changedFilesByAbsPath,
  thresholds = {},
) {
  const minStatementPct =
    thresholds.minStatementPct ?? DEFAULT_MIN_STATEMENT_PCT;
  const minBranchPct = thresholds.minBranchPct ?? DEFAULT_MIN_BRANCH_PCT;

  let totalStatements = 0;
  let coveredStatements = 0;
  let totalBranches = 0;
  let coveredBranches = 0;
  const uncoveredDetails = [];
  const unexecutedFiles = [];

  for (const [absPath, info] of changedFilesByAbsPath) {
    const fileCov = coverageByAbsPath[absPath];
    if (!fileCov) {
      unexecutedFiles.push(info.relPath);
      const estimatedLines =
        typeof info.content === "string"
          ? countEstimatedStatementLines(info.content, info.lines)
          : info.lines.size;
      totalStatements += estimatedLines;
      uncoveredDetails.push(
        `${info.relPath}: file was not executed by any test (${estimatedLines} changed statement line(s) uncovered)`,
      );
      continue;
    }

    for (const [stmtId, loc] of Object.entries(fileCov.statementMap ?? {})) {
      if (!rangeIntersectsLines(loc, info.lines)) continue;
      totalStatements++;
      const hits = fileCov.s?.[stmtId] ?? 0;
      if (hits > 0) {
        coveredStatements++;
      } else {
        uncoveredDetails.push(
          `${info.relPath}:${loc.start.line}: uncovered statement on changed line`,
        );
      }
    }

    for (const [branchId, branch] of Object.entries(fileCov.branchMap ?? {})) {
      const locations = branch.locations ?? (branch.loc ? [branch.loc] : []);
      const counts = fileCov.b?.[branchId] ?? [];
      const branchTouched =
        rangeIntersectsLines(branch.loc, info.lines) ||
        (typeof branch.line === "number" && info.lines.has(branch.line)) ||
        locations.some((loc) => rangeIntersectsLines(loc, info.lines));
      if (!branchTouched) continue;

      for (let armIdx = 0; armIdx < counts.length; armIdx++) {
        const armLoc = locations[armIdx] ?? branch.loc;
        totalBranches++;
        if ((counts[armIdx] ?? 0) > 0) {
          coveredBranches++;
        } else {
          const line = armLoc?.start?.line ?? branch.line ?? "?";
          uncoveredDetails.push(
            `${info.relPath}:${line}: uncovered ${branch.type ?? "branch"} arm #${armIdx + 1}`,
          );
        }
      }
    }
  }

  const statementPct =
    totalStatements === 0 ? 100 : (coveredStatements / totalStatements) * 100;
  const branchPct =
    totalBranches === 0 ? 100 : (coveredBranches / totalBranches) * 100;

  const ok =
    unexecutedFiles.length === 0 &&
    (totalStatements === 0 || statementPct >= minStatementPct) &&
    (totalBranches === 0 || branchPct >= minBranchPct);

  return {
    ok,
    totalStatements,
    coveredStatements,
    statementPct,
    minStatementPct,
    totalBranches,
    coveredBranches,
    branchPct,
    minBranchPct,
    uncoveredDetails,
    unexecutedFiles,
  };
}

export function runDiffCoverageCheck(rootDir = process.cwd(), options = {}) {
  const { byPackage, resolvedBase } = collectChangedTestableFiles(
    rootDir,
    options,
  );
  const baseLabel = resolvedBase ?? "none";
  if (byPackage.size === 0) {
    process.stdout.write(
      `Diff coverage (base: ${baseLabel}): no changed testable source lines found — skipping.\n`,
    );
    return { ok: true, resolvedBase };
  }

  mkdirSync(TMP_BASE, { recursive: true });
  const tempRoot = mkdtempSync(join(TMP_BASE, "tuke-diff-cov-"));
  const mergedCoverage = {};
  const changedByAbsPath = new Map();

  try {
    for (const [pkgDir, group] of byPackage) {
      const reportDir = join(tempRoot, pkgDir.replaceAll("/", "_"));
      process.stdout.write(
        `\n> Collecting V8 coverage in ${pkgDir} (${group.files.size} changed file(s))...\n`,
      );
      const res = spawnSync(
        "pnpm",
        [
          "--dir",
          pkgDir,
          "run",
          "test:coverage",
          `--coverage.reportsDirectory=${reportDir}`,
        ],
        { cwd: rootDir, stdio: "inherit" },
      );

      if (res.status !== 0) {
        return { ok: false };
      }

      const covJsonPath = join(reportDir, "coverage-final.json");
      if (existsSync(covJsonPath)) {
        const parsed = JSON.parse(readFileSync(covJsonPath, "utf8"));
        for (const [fileKey, covData] of Object.entries(parsed)) {
          mergedCoverage[resolve(rootDir, fileKey)] = covData;
        }
      }

      for (const [relPath, entry] of group.files) {
        const absPath = resolve(rootDir, relPath);
        changedByAbsPath.set(absPath, {
          relPath: relative(rootDir, absPath).replaceAll("\\", "/"),
          lines: entry.lines,
          content: existsSync(absPath)
            ? readFileSync(absPath, "utf8")
            : undefined,
        });
      }
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }

  const summary = evaluateDiffCoverage(
    mergedCoverage,
    changedByAbsPath,
    options,
  );

  process.stdout.write(
    `\nDiff coverage summary (base: ${baseLabel}): statements ${summary.coveredStatements}/${summary.totalStatements} (${summary.statementPct.toFixed(1)}%, min ${summary.minStatementPct}%), branches ${summary.coveredBranches}/${summary.totalBranches} (${summary.branchPct.toFixed(1)}%, min ${summary.minBranchPct}%).\n`,
  );

  if (!summary.ok) {
    for (const detail of summary.uncoveredDetails) {
      process.stderr.write(`  ✗ ${detail}\n`);
    }
    process.stderr.write(
      "\nDiff coverage check failed. Add behavioral tests covering the uncovered changed lines/branches above.\n",
    );
  }

  return { ...summary, resolvedBase };
}

runIfCliMain(import.meta.url, runDiffCoverageCheck);
