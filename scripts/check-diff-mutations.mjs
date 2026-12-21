import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import process from "node:process";
import {
  collectChangedTestableFiles,
  runIfCliMain,
} from "./git-diff-lines.mjs";
import {
  persistProofArtifactCopy,
  prepareProofRunDirs,
  sanitizeProofSlug,
} from "./proof-paths.mjs";
import { computeWorkingTreeHash } from "./verify-receipt.mjs";

const DEFAULT_MIN_MUTATION_PCT = 80;
const DETECTED_STATUSES = new Set(["Killed"]);
const UNDETECTED_STATUSES = new Set(["Survived", "NoCoverage", "Timeout"]);
const ERROR_STATUSES = new Set(["CompileError", "RuntimeError"]);

function sliceSourceRange(source, location) {
  if (typeof source !== "string" || !location?.start || !location?.end) {
    return "";
  }
  const lines = source.split(/\r?\n/u);
  const startLine = location.start.line - 1;
  const endLine = location.end.line - 1;
  const startCol = Math.max(0, location.start.column - 1);
  const endCol = Math.max(0, location.end.column - 1);
  if (startLine < 0 || endLine < startLine || endLine >= lines.length) {
    return "";
  }
  if (startLine === endLine) {
    return lines[startLine].slice(startCol, endCol);
  }
  const selected = [lines[startLine].slice(startCol)];
  for (let i = startLine + 1; i < endLine; i++) {
    selected.push(lines[i]);
  }
  selected.push(lines[endLine].slice(0, endCol));
  return selected.join("\n");
}

function buildTestLookup(testFiles) {
  const lookup = new Map();
  for (const [testFile, def] of Object.entries(testFiles ?? {})) {
    const cleanTestFile = testFile.replaceAll("\\", "/");
    for (const testDef of def?.tests ?? []) {
      const line = testDef.location?.start?.line;
      const locLabel =
        typeof line === "number" ? `${cleanTestFile}:${line}` : cleanTestFile;
      lookup.set(
        testDef.id,
        testDef.name ? `${locLabel} (${testDef.name})` : locLabel,
      );
    }
  }
  return lookup;
}

export function evaluateMutationReport(
  report,
  pkgDir,
  minScorePct = DEFAULT_MIN_MUTATION_PCT,
) {
  let detected = 0;
  let undetected = 0;
  const survivors = [];
  const errors = [];
  const mutants = [];
  const testLookup = buildTestLookup(report.testFiles);

  for (const [fileName, fileResult] of Object.entries(report.files ?? {})) {
    const cleanRel = fileName.startsWith(`${pkgDir}/`)
      ? fileName
      : `${pkgDir}/${fileName}`;
    for (const mutant of fileResult.mutants ?? []) {
      const line = mutant.location?.start?.line ?? "?";
      const col = mutant.location?.start?.column ?? "?";
      const formatted = `${cleanRel}:${line}:${col} [${mutant.status} / ${mutant.mutatorName}] replaced with \`${mutant.replacement}\``;
      const firstKillerId = mutant.killedBy?.[0];
      const killedBy = firstKillerId
        ? (testLookup.get(firstKillerId) ?? firstKillerId)
        : null;
      mutants.push({
        file: cleanRel.replaceAll("\\", "/"),
        line: typeof line === "number" && line >= 1 ? line : 1,
        column: typeof col === "number" && col >= 1 ? col : 1,
        mutatorName: mutant.mutatorName ?? "Unknown",
        status: mutant.status,
        original: sliceSourceRange(fileResult.source, mutant.location),
        replacement:
          typeof mutant.replacement === "string" ? mutant.replacement : "",
        killedBy,
      });
      if (DETECTED_STATUSES.has(mutant.status)) {
        detected++;
      } else if (UNDETECTED_STATUSES.has(mutant.status)) {
        undetected++;
        survivors.push(formatted);
      } else if (ERROR_STATUSES.has(mutant.status)) {
        errors.push(formatted);
      }
    }
  }

  const total = detected + undetected;
  const scorePct = total === 0 ? 100 : (detected / total) * 100;

  return {
    ok: errors.length === 0 && (total === 0 || scorePct >= minScorePct),
    detected,
    undetected,
    total,
    scorePct,
    minScorePct,
    survivors,
    errors,
    mutants,
  };
}

export function persistMutationArtifact(reportFile, artifactsDir, pkgDir) {
  return persistProofArtifactCopy(
    reportFile,
    artifactsDir,
    ["mutations", sanitizeProofSlug(pkgDir)],
    "mutation.json",
  );
}

export function runDiffMutationCheck(rootDir = process.cwd(), options = {}) {
  const minScorePct = options.minScorePct ?? DEFAULT_MIN_MUTATION_PCT;
  const { byPackage, resolvedBase } = collectChangedTestableFiles(
    rootDir,
    options,
  );
  const baseLabel = resolvedBase ?? "none";

  if (byPackage.size === 0) {
    process.stdout.write(
      `Diff mutations (base: ${baseLabel}): no changed testable source lines found — skipping.\n`,
    );
    return {
      ok: true,
      skipped: true,
      resolvedBase,
      reportPaths: [],
      mutants: [],
    };
  }

  const { artifactsDir, tempRoot } = prepareProofRunDirs(
    rootDir,
    options,
    () => computeWorkingTreeHash(rootDir).treeHash,
    "tuke-stryker-",
  );
  let totalDetected = 0;
  let totalUndetected = 0;
  const allSurvivors = [];
  const allErrors = [];
  const allMutants = [];
  const reportPaths = [];

  try {
    for (const [pkgDir, group] of byPackage) {
      const mutateSpecs = [];
      for (const [, fileInfo] of group.files) {
        for (const range of fileInfo.ranges) {
          mutateSpecs.push(`${fileInfo.relInPkg}:${range.start}-${range.end}`);
        }
      }
      if (mutateSpecs.length === 0) continue;

      const slug = sanitizeProofSlug(pkgDir);
      const reportFile = join(tempRoot, `${slug}-mutation.json`);
      const configFile = join(tempRoot, `${slug}-stryker.config.json`);

      writeFileSync(
        configFile,
        JSON.stringify(
          {
            testRunner: "vitest",
            plugins: ["@stryker-mutator/vitest-runner"],
            mutate: mutateSpecs,
            reporters: ["json", "clear-text"],
            jsonReporter: { fileName: reportFile },
            concurrency: Math.min(8, Math.max(2, availableParallelism() - 2)),
            timeoutMS: 5000,
            timeoutFactor: 2,
            cleanTempDir: "always",
            allowEmpty: true,
          },
          null,
          2,
        ),
        "utf8",
      );

      process.stdout.write(
        `\n> Running Stryker diff mutations in ${pkgDir} (${mutateSpecs.join(", ")})...\n`,
      );

      const strykerTmpDir = join(rootDir, pkgDir, ".stryker-tmp");
      rmSync(strykerTmpDir, { recursive: true, force: true });
      let res;
      try {
        res = spawnSync(
          "pnpm",
          ["--dir", pkgDir, "run", "test:mutate", configFile],
          {
            cwd: rootDir,
            stdio: "inherit",
          },
        );
      } finally {
        rmSync(strykerTmpDir, { recursive: true, force: true });
      }

      const savedArtifact = persistMutationArtifact(
        reportFile,
        artifactsDir,
        pkgDir,
      );
      if (savedArtifact) {
        reportPaths.push(savedArtifact.relPath);
      }

      if (res.status !== 0) {
        return {
          ok: false,
          skipped: false,
          resolvedBase,
          reportPaths,
          mutants: allMutants,
        };
      }

      if (existsSync(reportFile)) {
        const report = JSON.parse(readFileSync(reportFile, "utf8"));
        const pkgEval = evaluateMutationReport(report, pkgDir, minScorePct);
        totalDetected += pkgEval.detected;
        totalUndetected += pkgEval.undetected;
        allSurvivors.push(...pkgEval.survivors);
        allErrors.push(...pkgEval.errors);
        allMutants.push(...pkgEval.mutants);
      }
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }

  const grandTotal = totalDetected + totalUndetected;
  const overallScore =
    grandTotal === 0 ? 100 : (totalDetected / grandTotal) * 100;
  const ok =
    allErrors.length === 0 && (grandTotal === 0 || overallScore >= minScorePct);

  process.stdout.write(
    `\nDiff mutation summary (base: ${baseLabel}): ${totalDetected}/${grandTotal} mutants killed (${overallScore.toFixed(1)}%, min ${minScorePct}%, ${allErrors.length} error(s)).\n`,
  );
  if (reportPaths.length > 0) {
    process.stdout.write(
      `Saved raw Stryker mutation report(s): ${reportPaths.join(", ")}\n`,
    );
  }

  if (!ok) {
    for (const survivor of allSurvivors) {
      process.stderr.write(`  ✗ ${survivor}\n`);
    }
    for (const error of allErrors) {
      process.stderr.write(`  ✗ ${error}\n`);
    }
    process.stderr.write(
      "\nDiff mutation check failed. Fix mutant errors and strengthen your test assertions so surviving/timed-out mutants fail.\n",
    );
  }

  return {
    ok,
    skipped: false,
    detected: totalDetected,
    total: grandTotal,
    scorePct: overallScore,
    survivors: allSurvivors,
    errors: allErrors,
    mutants: allMutants,
    reportPaths,
    resolvedBase,
  };
}

runIfCliMain(import.meta.url, runDiffMutationCheck);
