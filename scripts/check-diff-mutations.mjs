import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import process from "node:process";
import {
  collectChangedTestableFiles,
  runIfCliMain,
} from "./git-diff-lines.mjs";

const DEFAULT_MIN_MUTATION_PCT = 80;
const DETECTED_STATUSES = new Set(["Killed", "Timeout"]);
const UNDETECTED_STATUSES = new Set(["Survived", "NoCoverage"]);
const TMP_BASE = "/tmp/opencode";

export function evaluateMutationReport(
  report,
  pkgDir,
  minScorePct = DEFAULT_MIN_MUTATION_PCT,
) {
  let detected = 0;
  let undetected = 0;
  const survivors = [];

  for (const [fileName, fileResult] of Object.entries(report.files ?? {})) {
    const cleanRel = fileName.startsWith(`${pkgDir}/`)
      ? fileName
      : `${pkgDir}/${fileName}`;
    for (const mutant of fileResult.mutants ?? []) {
      if (DETECTED_STATUSES.has(mutant.status)) {
        detected++;
      } else if (UNDETECTED_STATUSES.has(mutant.status)) {
        undetected++;
        const line = mutant.location?.start?.line ?? "?";
        const col = mutant.location?.start?.column ?? "?";
        survivors.push(
          `${cleanRel}:${line}:${col} [${mutant.status} / ${mutant.mutatorName}] replaced with \`${mutant.replacement}\``,
        );
      }
    }
  }

  const total = detected + undetected;
  const scorePct = total === 0 ? 100 : (detected / total) * 100;

  return {
    ok: total === 0 || scorePct >= minScorePct,
    detected,
    undetected,
    total,
    scorePct,
    minScorePct,
    survivors,
  };
}

export function runDiffMutationCheck(rootDir = process.cwd(), options = {}) {
  const minScorePct = options.minScorePct ?? DEFAULT_MIN_MUTATION_PCT;
  const { byPackage } = collectChangedTestableFiles(rootDir, options);

  if (byPackage.size === 0) {
    process.stdout.write(
      "Diff mutations: no changed testable source lines found — skipping.\n",
    );
    return { ok: true };
  }

  mkdirSync(TMP_BASE, { recursive: true });
  const tempRoot = mkdtempSync(join(TMP_BASE, "tuke-stryker-"));
  let totalDetected = 0;
  let totalUndetected = 0;
  const allSurvivors = [];

  try {
    for (const [pkgDir, group] of byPackage) {
      const mutateSpecs = [];
      for (const [, fileInfo] of group.files) {
        for (const range of fileInfo.ranges) {
          mutateSpecs.push(`${fileInfo.relInPkg}:${range.start}-${range.end}`);
        }
      }
      if (mutateSpecs.length === 0) continue;

      const slug = pkgDir.replaceAll("/", "_");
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
            timeoutMS: 2500,
            timeoutFactor: 1.5,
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

      const res = spawnSync(
        "pnpm",
        ["--dir", pkgDir, "run", "test:mutate", configFile],
        {
          cwd: rootDir,
          stdio: "inherit",
        },
      );

      if (res.status !== 0) {
        return { ok: false };
      }

      if (existsSync(reportFile)) {
        const report = JSON.parse(readFileSync(reportFile, "utf8"));
        const pkgEval = evaluateMutationReport(report, pkgDir, minScorePct);
        totalDetected += pkgEval.detected;
        totalUndetected += pkgEval.undetected;
        allSurvivors.push(...pkgEval.survivors);
      }
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }

  const grandTotal = totalDetected + totalUndetected;
  const overallScore =
    grandTotal === 0 ? 100 : (totalDetected / grandTotal) * 100;
  const ok = grandTotal === 0 || overallScore >= minScorePct;

  process.stdout.write(
    `\nDiff mutation summary: ${totalDetected}/${grandTotal} mutants killed (${overallScore.toFixed(1)}%, min ${minScorePct}%).\n`,
  );

  if (!ok) {
    for (const survivor of allSurvivors) {
      process.stderr.write(`  ✗ ${survivor}\n`);
    }
    process.stderr.write(
      "\nDiff mutation check failed. Strengthen your test assertions so surviving mutants fail.\n",
    );
  }

  return {
    ok,
    detected: totalDetected,
    total: grandTotal,
    scorePct: overallScore,
    survivors: allSurvivors,
  };
}

runIfCliMain(import.meta.url, runDiffMutationCheck);
