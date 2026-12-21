import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { getProofDir } from "./proof-paths.mjs";
import { deriveProofVerdict } from "./proof-validate.mjs";

const PREFIX_ORDER = [
  "test",
  "e2e",
  "mutant",
  "branch",
  "preview",
  "audit",
  "trace",
  "loki",
  "workflow",
];

function readJsonOptional(filePath) {
  if (!existsSync(filePath)) return { data: null, error: null };
  try {
    return { data: JSON.parse(readFileSync(filePath, "utf8")), error: null };
  } catch (err) {
    return {
      data: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function resolveProofBundleDir(
  rootDir = process.cwd(),
  target = "latest",
) {
  if (!target || target === "latest") {
    const receiptPath = resolve(rootDir, ".cache/verify-receipt.json");
    if (!existsSync(receiptPath)) {
      throw new Error(
        "No .cache/verify-receipt.json found. Run `task verify` or pass an explicit treeHash/directory.",
      );
    }
    const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
    if (typeof receipt?.treeHash !== "string" || !receipt.treeHash) {
      throw new Error("Invalid .cache/verify-receipt.json: missing treeHash.");
    }
    return getProofDir(rootDir, receipt.treeHash);
  }

  const directPath = resolve(rootDir, target);
  if (existsSync(directPath)) {
    return directPath;
  }
  return getProofDir(rootDir, target);
}

function formatCoverageLine(coverage) {
  if (!coverage) return "coverage: n/a";
  if (coverage.skipped) {
    return `coverage: skipped (statements ${coverage.statementPct ?? 100}%, branches ${coverage.branchPct ?? 100}%)`;
  }
  return `coverage: statements ${coverage.statementPct}% (${coverage.coveredStatements}/${coverage.totalStatements}, min ${coverage.minStatementPct}%), branches ${coverage.branchPct}% (${coverage.coveredBranches}/${coverage.totalBranches}, min ${coverage.minBranchPct}%)`;
}

function formatMutationLines(mutations) {
  if (!mutations) return ["mutations: n/a"];
  if (mutations.skipped) {
    return [
      `mutations: skipped (${mutations.detected ?? 0}/${mutations.total ?? 0})`,
    ];
  }
  const lines = [
    `mutations: ${mutations.detected}/${mutations.total} detected (${mutations.scorePct}%, min ${mutations.minScorePct}%)`,
  ];
  const survivors = (mutations.mutants ?? []).filter(
    (m) =>
      m.status === "Survived" ||
      m.status === "NoCoverage" ||
      m.status === "Timeout",
  );
  for (const m of survivors) {
    lines.push(
      `  survivor: ${m.id} ${m.status} ${m.file}:${m.line} (${m.mutatorName})`,
    );
  }
  return lines;
}

function groupEvidenceByPrefix(evidenceIndex) {
  const groups = new Map();
  for (const id of evidenceIndex ?? []) {
    if (typeof id !== "string") continue;
    const colonIdx = id.indexOf(":");
    const prefix = colonIdx > 0 ? id.slice(0, colonIdx) : "other";
    if (!groups.has(prefix)) groups.set(prefix, []);
    groups.get(prefix).push(id);
  }

  const orderedPrefixes = [
    ...PREFIX_ORDER.filter((p) => groups.has(p)),
    ...[...groups.keys()].filter((p) => !PREFIX_ORDER.includes(p)).sort(),
  ];
  return orderedPrefixes.map((prefix) => ({
    prefix,
    ids: groups.get(prefix),
  }));
}

export function formatProofSummary(rootDir = process.cwd(), target = "latest") {
  const bundleDir = resolveProofBundleDir(rootDir, target);
  const factsPath = join(bundleDir, "facts.json");
  if (!existsSync(factsPath)) {
    throw new Error(`Missing facts.json at ${factsPath}`);
  }

  const facts = JSON.parse(readFileSync(factsPath, "utf8"));
  const wtRead = readJsonOptional(join(bundleDir, "walkthrough.json"));
  const attRead = readJsonOptional(join(bundleDir, "attestation.json"));
  const receiptRead = readJsonOptional(
    resolve(rootDir, ".cache/verify-receipt.json"),
  );
  const receipt =
    receiptRead.data?.treeHash === facts.treeHash ? receiptRead.data : null;

  const verdictResult = deriveProofVerdict({
    facts,
    walkthrough: wtRead.data,
    attestation: attRead.data,
    receipt,
    bundleDir,
  });
  const verdict = wtRead.error ? "BLOCKED" : verdictResult.verdict;
  const edits = facts.edits ?? [];
  const explainedIds = new Set(
    (wtRead.data?.chapters ?? []).flatMap((c) => c.editIds ?? []),
  );
  const walkthroughState = wtRead.error
    ? `invalid JSON (${wtRead.error})`
    : wtRead.data
      ? `present (${explainedIds.size}/${edits.length} edits explained)`
      : "missing";

  const lines = [
    `treeHash: ${facts.treeHash}`,
    `baseRef: ${facts.baseRef ?? "unknown"}`,
    `runnerSessionId: ${facts.runnerSessionId ?? "none"}`,
    `verdict: ${verdict} (walkthrough: ${walkthroughState})`,
  ];

  lines.push(`edits (${edits.length}):`);
  if (edits.length === 0) {
    lines.push("  (none)");
  } else {
    for (const edit of edits) {
      const mutants =
        Array.isArray(edit.mutantIds) && edit.mutantIds.length > 0
          ? edit.mutantIds.join(",")
          : "-";
      lines.push(
        `  ${edit.id} | ${edit.label} | ${edit.file} | ${edit.changeType} | +${edit.newStart},${edit.newCount} | ${mutants}`,
      );
    }
  }

  lines.push(formatCoverageLine(facts.coverage));
  lines.push(...formatMutationLines(facts.mutations));

  const evidenceIndex = facts.evidenceIndex ?? [];
  lines.push(`evidenceIndex (${evidenceIndex.length}):`);
  const grouped = groupEvidenceByPrefix(evidenceIndex);
  if (grouped.length === 0) {
    lines.push("  (none)");
  } else {
    for (const group of grouped) {
      lines.push(
        `  ${group.prefix}:* (${group.ids.length}): ${group.ids.join(", ")}`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}

const isMainModule =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMainModule) {
  const target = process.argv[2] ?? "latest";
  try {
    process.stdout.write(formatProofSummary(process.cwd(), target));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`✗ proof:summary: ${message}`);
    process.exit(1);
  }
}
