import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { runDiffCoverageCheck } from "./check-diff-coverage.mjs";
import { runDiffMutationCheck } from "./check-diff-mutations.mjs";
import { runWorkflowChecks } from "./check-workflows.mjs";
import { collectProofFacts } from "./proof-collect.mjs";
import { getProofArtifactsDir } from "./proof-paths.mjs";
import { renderProofBundle } from "./proof-render.mjs";
import {
  computeWorkingTreeHash,
  writeVerifyReceipt,
} from "./verify-receipt.mjs";

function parseBaseArg(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--base" && args[i + 1]) {
      return args[i + 1].trim() || undefined;
    }
    if (arg.startsWith("--base=")) {
      return arg.slice("--base=".length).trim() || undefined;
    }
  }
  return undefined;
}

function runCommandStep(label, cmd, args, rootDir, extraEnv = {}) {
  process.stdout.write(`\n==> verify: ${label}\n`);
  const start = Date.now();
  const res = spawnSync(cmd, args, {
    cwd: rootDir,
    stdio: "inherit",
    env: { ...process.env, ...extraEnv },
  });
  const durationMs = Date.now() - start;
  return { ok: res.status === 0, durationMs };
}

export function runVerify(rootDir = process.cwd(), options = {}) {
  const baseRef =
    typeof options.baseRef === "string" && options.baseRef.trim()
      ? options.baseRef.trim()
      : undefined;

  const before = computeWorkingTreeHash(rootDir);
  const artifactsDir = getProofArtifactsDir(rootDir, before.treeHash);
  const checkOptions = baseRef ? { baseRef, artifactsDir } : { artifactsDir };

  const recordFailure = (failedStep, extra = {}) => {
    const collected = collectProofFacts(rootDir, {
      snapshot: before,
      baseRef: extra.baseRef ?? baseRef ?? null,
      artifactsDir,
      runnerSessionId: process.env.OPENCODE_SESSION_ID ?? null,
      status: "fail",
      failedStep,
      coverageResult: extra.coverageResult ?? null,
      mutationResult: extra.mutationResult ?? null,
    });
    const rendered = renderProofBundle(rootDir, before.treeHash, {
      receipt: null,
    });
    process.stderr.write(
      `\n✗ verify failed at step: ${failedStep} (facts: ${collected.factsRelPath}, dashboard: ${rendered.htmlRelPath})\n`,
    );
    return {
      ok: false,
      failedStep,
      factsPath: collected.factsPath,
      dashboardPath: rendered.htmlPath,
    };
  };

  const codeCheck = runCommandStep(
    "code-check",
    "pnpm",
    ["code-check"],
    rootDir,
  );
  if (!codeCheck.ok) {
    return recordFailure("codeCheck");
  }

  process.stdout.write("\n==> verify: coverage\n");
  const covStart = Date.now();
  const covRes = runDiffCoverageCheck(rootDir, checkOptions);
  const covDurationMs = Date.now() - covStart;
  if (!covRes.ok) {
    return recordFailure("coverage", {
      baseRef: covRes.resolvedBase,
      coverageResult: covRes,
    });
  }

  process.stdout.write("\n==> verify: mutations\n");
  const mutStart = Date.now();
  const mutRes = runDiffMutationCheck(rootDir, checkOptions);
  const mutDurationMs = Date.now() - mutStart;
  if (!mutRes.ok) {
    return recordFailure("mutations", {
      baseRef: mutRes.resolvedBase ?? covRes.resolvedBase,
      coverageResult: covRes,
      mutationResult: mutRes,
    });
  }

  const e2e = runCommandStep("e2e", "task", ["verify:e2e"], rootDir, {
    TUKE_PROOF_ARTIFACTS_DIR: artifactsDir,
  });
  if (!e2e.ok) {
    return recordFailure("e2e", {
      baseRef: mutRes.resolvedBase ?? covRes.resolvedBase,
      coverageResult: covRes,
      mutationResult: mutRes,
    });
  }

  process.stdout.write("\n==> verify: workflows\n");
  const wfStart = Date.now();
  const wfRes = runWorkflowChecks(rootDir, checkOptions);
  const wfDurationMs = Date.now() - wfStart;
  if (!wfRes.ok) {
    return recordFailure("workflows", {
      baseRef: wfRes.resolvedBase ?? mutRes.resolvedBase ?? covRes.resolvedBase,
      coverageResult: covRes,
      mutationResult: mutRes,
    });
  }

  const after = computeWorkingTreeHash(rootDir);
  if (before.treeHash !== after.treeHash) {
    process.stderr.write(
      `\n✗ verify failed: working tree changed during verification (before=${before.treeHash.slice(0, 12)}, after=${after.treeHash.slice(0, 12)}). Remove generated artifacts and re-run \`task verify\`.\n`,
    );
    return recordFailure("treeMutation", {
      baseRef: wfRes.resolvedBase ?? mutRes.resolvedBase ?? covRes.resolvedBase,
      coverageResult: covRes,
      mutationResult: mutRes,
    });
  }

  const resolvedBase =
    mutRes.resolvedBase ??
    covRes.resolvedBase ??
    wfRes.resolvedBase ??
    baseRef ??
    null;

  const receipt = writeVerifyReceipt(rootDir, {
    snapshot: after,
    baseRef: resolvedBase,
    runnerSessionId: process.env.OPENCODE_SESSION_ID ?? null,
    proof: {
      factsPath: `.verification/${after.treeHash}/facts.json`,
      dashboardPath: `.verification/${after.treeHash}/index.html`,
    },
    steps: {
      codeCheck: { ok: true, durationMs: codeCheck.durationMs },
      coverage: {
        ok: true,
        durationMs: covDurationMs,
        statementPct: covRes.statementPct ?? 100,
        branchPct: covRes.branchPct ?? 100,
      },
      mutations: {
        ok: true,
        durationMs: mutDurationMs,
        scorePct: mutRes.scorePct ?? 100,
        detected: mutRes.detected ?? 0,
        total: mutRes.total ?? 0,
      },
      e2e: { ok: true, durationMs: e2e.durationMs },
      workflows: {
        ok: true,
        skipped: wfRes.skipped,
        durationMs: wfDurationMs,
        actionlint: wfRes.actionlint,
        act: wfRes.act,
      },
    },
  });

  const collected = collectProofFacts(rootDir, {
    snapshot: after,
    baseRef: resolvedBase,
    artifactsDir,
    runnerSessionId: receipt.runnerSessionId,
    status: "pass",
    failedStep: null,
    coverageResult: covRes,
    mutationResult: mutRes,
    receipt,
  });
  const rendered = renderProofBundle(rootDir, after.treeHash, { receipt });

  process.stdout.write(
    `\n✓ Verification receipt v2 written (${receipt.treeHash.slice(0, 12)}, base: ${receipt.baseRef ?? "none"}, at ${receipt.verifiedAt}).\n`,
  );
  process.stdout.write(
    `✓ Stage 1 facts written (${collected.factsRelPath}).\n`,
  );
  process.stdout.write(
    `✓ Change Proof dashboard rendered (${rendered.verdict}): ${rendered.htmlRelPath}\n`,
  );

  return {
    ok: true,
    receipt,
    factsPath: collected.factsPath,
    dashboardPath: rendered.htmlPath,
  };
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  const baseRef = parseBaseArg(process.argv.slice(2));
  const result = runVerify(process.cwd(), baseRef ? { baseRef } : {});
  if (!result.ok) {
    process.exit(1);
  }
}
