import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { collectChangedTestableFiles } from "./git-diff-lines.mjs";
import {
  persistProofArtifactCopy,
  prepareProofRunDirs,
  sanitizeProofSlug,
} from "./proof-paths.mjs";
import { computeWorkingTreeHash } from "./verify-receipt.mjs";

const DEFAULT_MIN_MUTATION_PCT = 80;
const MAX_PASSING_STRUCTURAL_SURVIVORS = 25;
const DETECTED_STATUSES = new Set(["Killed"]);
const UNDETECTED_STATUSES = new Set(["Survived", "NoCoverage", "Timeout"]);
const ERROR_STATUSES = new Set(["CompileError", "RuntimeError"]);
const VITEST_CONFIG_CANDIDATES = [
  "vitest.config.ts",
  "vitest.config.mts",
  "vitest.config.mjs",
  "vitest.config.js",
];
const INCREMENTAL_IGNORED_DIRS = new Set([
  "node_modules",
  "dist",
  "coverage",
  ".stryker-tmp",
  ".turbo",
  "playwright-report",
  "test-results",
  "blob-report",
  ".git",
]);
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const SUPPORT_DIR_RE = /(?:^|\/)(?:test|tests|__tests__)\//u;
const SUPPORT_FILE_RE =
  /(?:^|\/)(?:vitest\.config|stryker\.config|setupTests|test-setup)\.[cm]?[jt]sx?$/u;

export function getIncrementalMetaPath(incFile) {
  return incFile.endsWith(".json")
    ? `${incFile.slice(0, -".json".length)}.meta.json`
    : `${incFile}.meta.json`;
}

function isPlainRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sortHashRecord(entries) {
  const sorted = {};
  for (const key of Object.keys(entries).sort()) {
    sorted[key] = entries[key];
  }
  return sorted;
}

function diffHashMaps(prev, next) {
  const changed = [];
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  for (const key of keys) {
    if (prev[key] !== next[key]) {
      changed.push(key);
    }
  }
  return changed.sort();
}

export function collectPackageTestHashes(pkgAbsDir) {
  const tests = {};
  const support = {};

  const walk = (currentDir) => {
    if (!existsSync(currentDir)) return;
    for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
      if (INCREMENTAL_IGNORED_DIRS.has(entry.name)) continue;
      const fullPath = join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      const relPath = normalizeRepoPath(relative(pkgAbsDir, fullPath));
      if (TEST_FILE_RE.test(relPath)) {
        tests[relPath] = createHash("sha256")
          .update(readFileSync(fullPath))
          .digest("hex");
      } else if (
        SUPPORT_DIR_RE.test(relPath) ||
        SUPPORT_FILE_RE.test(relPath)
      ) {
        support[relPath] = createHash("sha256")
          .update(readFileSync(fullPath))
          .digest("hex");
      }
    }
  };

  walk(pkgAbsDir);
  return {
    tests: sortHashRecord(tests),
    support: sortHashRecord(support),
  };
}

export function writeIncrementalCacheMeta(incFile, currentHashes) {
  const metaFile = getIncrementalMetaPath(incFile);
  mkdirSync(dirname(metaFile), { recursive: true });
  writeFileSync(
    metaFile,
    `${JSON.stringify(
      {
        schemaVersion: 1,
        tests: currentHashes.tests,
        support: currentHashes.support,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

export function reconcileIncrementalCache(incFile, currentHashes) {
  const metaFile = getIncrementalMetaPath(incFile);
  if (!existsSync(incFile)) {
    return {
      action: "cold",
      reason: "missing_cache",
      changedFiles: [],
      removedMutants: 0,
    };
  }
  if (!existsSync(metaFile)) {
    rmSync(incFile, { force: true });
    return {
      action: "reset",
      reason: "missing_meta",
      changedFiles: [],
      removedMutants: 0,
    };
  }

  let meta;
  let incReport;
  try {
    meta = JSON.parse(readFileSync(metaFile, "utf8"));
    incReport = JSON.parse(readFileSync(incFile, "utf8"));
  } catch {
    rmSync(incFile, { force: true });
    rmSync(metaFile, { force: true });
    return {
      action: "reset",
      reason: "corrupt_cache",
      changedFiles: [],
      removedMutants: 0,
    };
  }

  if (
    meta?.schemaVersion !== 1 ||
    !isPlainRecord(meta.tests) ||
    !isPlainRecord(meta.support) ||
    !isPlainRecord(incReport) ||
    !isPlainRecord(incReport.files)
  ) {
    rmSync(incFile, { force: true });
    rmSync(metaFile, { force: true });
    return {
      action: "reset",
      reason: "corrupt_cache",
      changedFiles: [],
      removedMutants: 0,
    };
  }

  const changedSupport = diffHashMaps(meta.support, currentHashes.support);
  if (changedSupport.length > 0) {
    rmSync(incFile, { force: true });
    return {
      action: "reset",
      reason: "support_changed",
      changedFiles: changedSupport,
      removedMutants: 0,
    };
  }

  const changedTests = diffHashMaps(meta.tests, currentHashes.tests);
  if (changedTests.length === 0) {
    return {
      action: "reuse",
      reason: "unchanged_tests",
      changedFiles: [],
      removedMutants: 0,
    };
  }

  const changedTestSet = new Set(changedTests);
  const testIdToFile = new Map();
  for (const [fileName, testFile] of Object.entries(
    incReport.testFiles ?? {},
  )) {
    const cleanFile = normalizeRepoPath(fileName);
    for (const testDef of testFile?.tests ?? []) {
      if (testDef?.id !== undefined) {
        testIdToFile.set(testDef.id, cleanFile);
      }
    }
  }

  let removedMutants = 0;
  for (const fileResult of Object.values(incReport.files)) {
    if (!Array.isArray(fileResult?.mutants)) continue;
    const kept = [];
    for (const mutant of fileResult.mutants) {
      const refIds = [
        ...(Array.isArray(mutant?.killedBy) ? mutant.killedBy : []),
        ...(Array.isArray(mutant?.coveredBy) ? mutant.coveredBy : []),
      ];
      const touchedChangedTest = refIds.some((id) =>
        changedTestSet.has(testIdToFile.get(id)),
      );
      if (
        mutant?.status === "Killed" &&
        mutant.static !== true &&
        !touchedChangedTest
      ) {
        kept.push(mutant);
      } else {
        removedMutants += 1;
      }
    }
    fileResult.mutants = kept;
  }

  writeFileSync(incFile, JSON.stringify(incReport), "utf8");
  return {
    action: "pruned",
    reason: "tests_changed",
    changedFiles: changedTests,
    removedMutants,
  };
}

function normalizeRepoPath(rawPath) {
  return String(rawPath ?? "")
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.\//u, "")
    .replace(/\/+$/u, "");
}

function parseShardSpec(raw) {
  const match = /^([1-9][0-9]*)\/([1-9][0-9]*)$/u.exec(
    String(raw ?? "").trim(),
  );
  if (!match) {
    throw new Error(
      `Invalid --shard value "${raw}". Expected "<index>/<total>" with 1 <= index <= total.`,
    );
  }
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isInteger(index) || !Number.isInteger(total) || index > total) {
    throw new Error(
      `Invalid --shard value "${raw}". Expected 1 <= index <= total.`,
    );
  }
  return { index, total };
}

export function parseMutationCliArgs(argv, env = process.env) {
  const args = argv[0] === "--" ? argv.slice(1) : [...argv];
  let baseRef;
  const files = [];
  let shard;
  let reportOutDir;
  let mergeReportsDir;
  let incremental = env.TUKE_STRYKER_NO_INCREMENTAL !== "1";

  const pushFiles = (raw) => {
    for (const part of String(raw ?? "").split(",")) {
      const normalized = normalizeRepoPath(part);
      if (normalized) files.push(normalized);
    }
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      for (let j = i + 1; j < args.length; j++) pushFiles(args[j]);
      break;
    }
    if (arg === "--base" && args[i + 1]) {
      baseRef = args[++i].trim() || undefined;
    } else if (arg.startsWith("--base=")) {
      baseRef = arg.slice("--base=".length).trim() || undefined;
    } else if (arg === "--files" && args[i + 1]) {
      pushFiles(args[++i]);
    } else if (arg.startsWith("--files=")) {
      pushFiles(arg.slice("--files=".length));
    } else if (arg === "--shard" && args[i + 1]) {
      shard = parseShardSpec(args[++i]);
    } else if (arg.startsWith("--shard=")) {
      shard = parseShardSpec(arg.slice("--shard=".length));
    } else if (arg === "--report-out" && args[i + 1]) {
      reportOutDir = args[++i].trim() || undefined;
    } else if (arg.startsWith("--report-out=")) {
      reportOutDir = arg.slice("--report-out=".length).trim() || undefined;
    } else if (arg === "--merge-reports" && args[i + 1]) {
      mergeReportsDir = args[++i].trim() || undefined;
    } else if (arg.startsWith("--merge-reports=")) {
      mergeReportsDir =
        arg.slice("--merge-reports=".length).trim() || undefined;
    } else if (arg === "--incremental") {
      incremental = true;
    } else if (arg === "--no-incremental") {
      incremental = false;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option "${arg}".`);
    } else {
      pushFiles(arg);
    }
  }

  return {
    ...(baseRef ? { baseRef } : {}),
    ...(files.length > 0 ? { files } : {}),
    ...(shard ? { shard } : {}),
    ...(reportOutDir ? { reportOutDir } : {}),
    ...(mergeReportsDir ? { mergeReportsDir } : {}),
    incremental,
  };
}

export function resolveStrykerConcurrency(
  env = process.env,
  cpus = availableParallelism(),
  options = {},
) {
  const { isBrowser = false } = options;
  const overrideRaw = env.TUKE_STRYKER_CONCURRENCY;
  if (typeof overrideRaw === "string" && /^[1-9][0-9]*$/u.test(overrideRaw)) {
    return Number(overrideRaw);
  }
  if (env.CI === "true") {
    return Math.max(2, cpus);
  }
  const maxLocal = isBrowser ? 4 : 12;
  return Math.min(maxLocal, Math.max(2, cpus - 2));
}

export function detectNodeVitestPool(rootDir, pkgDir) {
  for (const name of VITEST_CONFIG_CANDIDATES) {
    const configPath = join(rootDir, pkgDir, name);
    if (!existsSync(configPath)) continue;
    const text = readFileSync(configPath, "utf8");
    return /\bbrowser\s*:/u.test(text) ? undefined : "vmThreads";
  }
  return undefined;
}

export function filterByPackageFiles(byPackage, requestedFiles) {
  const normalized = requestedFiles.map(normalizeRepoPath).filter(Boolean);
  if (normalized.length === 0) return byPackage;
  const filtered = new Map();
  for (const [pkgDir, group] of byPackage) {
    const files = new Map();
    for (const [relPath, fileInfo] of group.files) {
      const cleanRel = normalizeRepoPath(relPath);
      const matched = normalized.some(
        (req) => cleanRel === req || cleanRel.startsWith(`${req}/`),
      );
      if (matched) files.set(relPath, fileInfo);
    }
    if (files.size > 0) {
      filtered.set(pkgDir, { pkg: group.pkg, files });
    }
  }
  return filtered;
}

export function partitionByPackageShard(byPackage, shardIndex, shardTotal) {
  const items = [];
  for (const [pkgDir, group] of byPackage) {
    for (const [relPath, fileInfo] of group.files) {
      items.push({
        pkgDir,
        pkg: group.pkg,
        relPath,
        fileInfo,
        weight: fileInfo.lines.size,
      });
    }
  }
  items.sort(
    (a, b) => b.weight - a.weight || a.relPath.localeCompare(b.relPath),
  );

  const buckets = Array.from({ length: shardTotal }, () => ({
    weight: 0,
    items: [],
  }));
  for (const item of items) {
    let best = 0;
    for (let i = 1; i < buckets.length; i++) {
      if (buckets[i].weight < buckets[best].weight) best = i;
    }
    buckets[best].weight += item.weight;
    buckets[best].items.push(item);
  }

  const chosen = buckets[shardIndex - 1]?.items ?? [];
  const sharded = new Map();
  for (const item of chosen) {
    let group = sharded.get(item.pkgDir);
    if (!group) {
      group = { pkg: item.pkg, files: new Map() };
      sharded.set(item.pkgDir, group);
    }
    group.files.set(item.relPath, item.fileInfo);
  }
  return sharded;
}

export function collectMutationReportFiles(dirPath) {
  if (!existsSync(dirPath)) return [];
  const found = [];
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const full = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      found.push(...collectMutationReportFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".mutation.json")) {
      found.push(full);
    }
  }
  return found.sort();
}

function finalizeMutationOutcome({
  detected,
  undetected,
  survivors,
  criticalSurvivors,
  structuralSurvivors,
  stringLiteralSurvivorCount,
  errors,
  minScorePct,
  enforceThreshold,
  summaryPrefix,
  failLabel,
}) {
  const total = detected + undetected;
  const scorePct = total === 0 ? 100 : (detected / total) * 100;
  const ok = enforceThreshold
    ? errors.length === 0 &&
      criticalSurvivors.length === 0 &&
      (total === 0 || scorePct >= minScorePct)
    : errors.length === 0;
  const criticalNote =
    criticalSurvivors.length > 0
      ? `, ${criticalSurvivors.length} critical Schema.Struct survivor(s)`
      : "";
  const thresholdNote = enforceThreshold
    ? `min ${minScorePct}%, ${errors.length} error(s)${criticalNote}`
    : `${errors.length} error(s)${criticalNote}; threshold enforced at --merge-reports`;

  process.stdout.write(
    `\n${summaryPrefix}: ${detected}/${total} mutants killed (${scorePct.toFixed(1)}%, ${thresholdNote}).\n`,
  );
  if (ok) {
    if (undetected > 0) {
      const notice = formatPassingSurvivorsNotice({
        structuralSurvivors,
        stringLiteralSurvivorCount,
      });
      if (notice) process.stdout.write(notice);
    }
  } else {
    const criticalSet = new Set(criticalSurvivors);
    for (const critical of criticalSurvivors) {
      process.stderr.write(`  ✗ [CRITICAL Schema.Struct] ${critical}\n`);
    }
    if (criticalSurvivors.length > 0) {
      process.stderr.write(
        "  Hint: Effect v4 Schema.Struct({}) preserves excess properties and disables boundary validation; add malformed-shape tests rejecting missing or wrong-typed fields.\n",
      );
    }
    for (const survivor of survivors) {
      if (!criticalSet.has(survivor)) {
        process.stderr.write(`  ✗ ${survivor}\n`);
      }
    }
    for (const error of errors) {
      process.stderr.write(`  ✗ ${error}\n`);
    }
    process.stderr.write(
      `\n${failLabel}. Fix mutant errors and strengthen your test assertions so surviving/timed-out mutants fail.\n`,
    );
  }
  return { ok, total, scorePct };
}

function createMutationTotals() {
  return {
    detected: 0,
    undetected: 0,
    survivors: [],
    criticalSurvivors: [],
    structuralSurvivors: [],
    stringLiteralSurvivorCount: 0,
    errors: [],
    mutants: [],
  };
}

function recordPkgEval(totals, report, pkgDir, minScorePct) {
  const pkgEval = evaluateMutationReport(report, pkgDir, minScorePct);
  totals.detected += pkgEval.detected;
  totals.undetected += pkgEval.undetected;
  totals.survivors.push(...pkgEval.survivors);
  totals.criticalSurvivors.push(...pkgEval.criticalSurvivors);
  totals.structuralSurvivors.push(...pkgEval.structuralSurvivors);
  totals.stringLiteralSurvivorCount += pkgEval.stringLiteralSurvivorCount;
  totals.errors.push(...pkgEval.errors);
  totals.mutants.push(...pkgEval.mutants);
}

export function mergeMutationReports(
  rootDir,
  reportsDir,
  minScorePct = DEFAULT_MIN_MUTATION_PCT,
) {
  const absDir = resolve(rootDir, reportsDir);
  const files = collectMutationReportFiles(absDir);
  const totals = createMutationTotals();

  for (const file of files) {
    const payload = JSON.parse(readFileSync(file, "utf8"));
    const pkgDir = payload.pkgDir;
    const report = payload.report;
    if (typeof pkgDir !== "string" || !report) {
      throw new Error(`Invalid shard mutation report file: ${file}`);
    }
    recordPkgEval(totals, report, pkgDir, minScorePct);
  }

  const { ok, total, scorePct } = finalizeMutationOutcome({
    ...totals,
    minScorePct,
    enforceThreshold: true,
    summaryPrefix: `Merged mutation summary (${files.length} report(s))`,
    failLabel: "Merged mutation check failed",
  });

  return {
    ok,
    reportCount: files.length,
    ...totals,
    total,
    scorePct,
  };
}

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

function slicePrecedingSource(source, location, maxChars = 120) {
  if (typeof source !== "string" || !location?.start) {
    return "";
  }
  const lines = source.split(/\r?\n/u);
  const startLine = location.start.line - 1;
  const startCol = Math.max(0, location.start.column - 1);
  if (startLine < 0 || startLine >= lines.length) {
    return "";
  }
  let prefix = lines[startLine].slice(0, startCol);
  for (let i = startLine - 1; i >= 0 && prefix.length < maxChars; i--) {
    prefix = `${lines[i]}\n${prefix}`;
  }
  return prefix.length > maxChars ? prefix.slice(-maxChars) : prefix;
}

export function classifyMutantContext(source, location, mutatorName) {
  if (mutatorName !== "ObjectLiteral") {
    return null;
  }
  const prefix = slicePrecedingSource(source, location);
  if (/\bSchema\.Struct\s*\(\s*$/u.test(prefix)) {
    return "schema_struct";
  }
  if (/\bannotateCurrentSpan\s*\(\s*$/u.test(prefix)) {
    return "span_annotation";
  }
  return null;
}

export function formatPassingSurvivorsNotice({
  structuralSurvivors,
  stringLiteralSurvivorCount,
  maxShown = MAX_PASSING_STRUCTURAL_SURVIVORS,
}) {
  if (structuralSurvivors.length === 0 && stringLiteralSurvivorCount === 0) {
    return "";
  }
  let out = "";
  if (structuralSurvivors.length > 0) {
    out += `⚠ Structural surviving/undetected mutant(s) (${structuralSurvivors.length}):\n`;
    const shown = structuralSurvivors.slice(0, maxShown);
    for (const entry of shown) {
      out += `  ! ${entry}\n`;
    }
    if (structuralSurvivors.length > maxShown) {
      out += `  ... and ${structuralSurvivors.length - maxShown} more structural survivor(s)\n`;
    }
  }
  if (stringLiteralSurvivorCount > 0) {
    const prefix = structuralSurvivors.length > 0 ? "Plus " : "";
    out += `ℹ ${prefix}${stringLiteralSurvivorCount} StringLiteral survivor(s) omitted (threshold met).\n`;
  }
  return out;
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
  const criticalSurvivors = [];
  const structuralSurvivors = [];
  let stringLiteralSurvivorCount = 0;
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
      const context = classifyMutantContext(
        fileResult.source,
        mutant.location,
        mutant.mutatorName,
      );
      const contextTag =
        context === "schema_struct"
          ? " / Schema.Struct"
          : context === "span_annotation"
            ? " / annotateCurrentSpan"
            : "";
      const formatted = `${cleanRel}:${line}:${col} [${mutant.status} / ${mutant.mutatorName}${contextTag}] replaced with \`${mutant.replacement}\``;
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
        if (context === "schema_struct") {
          criticalSurvivors.push(formatted);
        } else if (mutant.mutatorName !== "StringLiteral") {
          structuralSurvivors.push(formatted);
        } else {
          stringLiteralSurvivorCount++;
        }
      } else if (ERROR_STATUSES.has(mutant.status)) {
        errors.push(formatted);
      }
    }
  }

  const total = detected + undetected;
  const scorePct = total === 0 ? 100 : (detected / total) * 100;

  return {
    ok:
      errors.length === 0 &&
      criticalSurvivors.length === 0 &&
      (total === 0 || scorePct >= minScorePct),
    detected,
    undetected,
    total,
    scorePct,
    minScorePct,
    survivors,
    criticalSurvivors,
    structuralSurvivors,
    stringLiteralSurvivorCount,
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
  const shard = options.shard;
  const requestedFiles = options.files ?? [];
  const reportOutDir = options.reportOutDir;
  const incremental =
    options.incremental ?? process.env.TUKE_STRYKER_NO_INCREMENTAL !== "1";
  const isScopedRun = requestedFiles.length > 0 || Boolean(shard);

  let { byPackage, resolvedBase } = collectChangedTestableFiles(
    rootDir,
    options,
  );
  const baseLabel = resolvedBase ?? "none";

  if (requestedFiles.length > 0) {
    byPackage = filterByPackageFiles(byPackage, requestedFiles);
  }
  if (shard) {
    byPackage = partitionByPackageShard(byPackage, shard.index, shard.total);
  }

  if (reportOutDir) {
    mkdirSync(resolve(rootDir, reportOutDir), { recursive: true });
  }

  if (byPackage.size === 0) {
    const scopeNote = shard
      ? ` (shard ${shard.index}/${shard.total})`
      : requestedFiles.length > 0
        ? ` (files: ${requestedFiles.join(", ")})`
        : "";
    process.stdout.write(
      `Diff mutations (base: ${baseLabel})${scopeNote}: no changed testable source lines found — skipping.\n`,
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
  const totals = createMutationTotals();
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
      const vitestPool = detectNodeVitestPool(rootDir, pkgDir);
      const concurrency = resolveStrykerConcurrency(
        process.env,
        availableParallelism(),
        { isBrowser: vitestPool === undefined },
      );
      const strykerConfig = {
        testRunner: "vitest",
        plugins: ["@stryker-mutator/vitest-runner"],
        mutate: mutateSpecs,
        reporters: ["json", "clear-text"],
        jsonReporter: { fileName: reportFile },
        concurrency,
        timeoutMS: 5000,
        timeoutFactor: 2,
        cleanTempDir: "always",
        allowEmpty: true,
        ...(vitestPool ? { vitest: { pool: vitestPool } } : {}),
      };

      let incFile = null;
      let currentTestHashes = null;
      if (incremental) {
        const incName = shard
          ? `${slug}-shard-${shard.index}-of-${shard.total}.json`
          : `${slug}.json`;
        incFile = join(rootDir, ".cache", "stryker-incremental", incName);
        mkdirSync(dirname(incFile), { recursive: true });
        currentTestHashes = collectPackageTestHashes(join(rootDir, pkgDir));
        const reconcile = reconcileIncrementalCache(incFile, currentTestHashes);
        if (reconcile.action === "reset") {
          const detail =
            reconcile.changedFiles.length > 0
              ? ` (${reconcile.changedFiles.join(", ")})`
              : "";
          process.stdout.write(
            `  ℹ Reset Stryker incremental cache for ${pkgDir}: ${reconcile.reason}${detail}\n`,
          );
        } else if (reconcile.action === "pruned") {
          process.stdout.write(
            `  ℹ Pruned ${reconcile.removedMutants} cached mutant(s) for ${pkgDir} after test changes (${reconcile.changedFiles.join(", ")})\n`,
          );
        }
        strykerConfig.incremental = true;
        strykerConfig.incrementalFile = incFile;
      }

      writeFileSync(configFile, JSON.stringify(strykerConfig, null, 2), "utf8");

      const poolLabel = vitestPool ? `, pool=${vitestPool}` : "";
      const incLabel = incremental ? ", incremental" : "";
      const shardLabel = shard ? ` [shard ${shard.index}/${shard.total}]` : "";
      process.stdout.write(
        `\n> Running Stryker diff mutations${shardLabel} in ${pkgDir} (concurrency=${concurrency}${poolLabel}${incLabel}; ${mutateSpecs.join(", ")})...\n`,
      );

      const strykerTmpDir = join(rootDir, pkgDir, ".stryker-tmp");
      if (!isScopedRun) {
        rmSync(strykerTmpDir, { recursive: true, force: true });
      }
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
        if (!isScopedRun) {
          rmSync(strykerTmpDir, { recursive: true, force: true });
        }
      }

      if (!shard) {
        const savedArtifact = persistMutationArtifact(
          reportFile,
          artifactsDir,
          pkgDir,
        );
        if (savedArtifact) {
          reportPaths.push(savedArtifact.relPath);
        }
      }

      if (res.status !== 0) {
        return {
          ok: false,
          skipped: false,
          resolvedBase,
          reportPaths,
          mutants: totals.mutants,
        };
      }

      if (incremental && incFile && currentTestHashes && existsSync(incFile)) {
        writeIncrementalCacheMeta(incFile, currentTestHashes);
      }

      if (existsSync(reportFile)) {
        const report = JSON.parse(readFileSync(reportFile, "utf8"));
        if (reportOutDir) {
          const outFile = join(
            resolve(rootDir, reportOutDir),
            `${slug}.mutation.json`,
          );
          mkdirSync(dirname(outFile), { recursive: true });
          writeFileSync(outFile, JSON.stringify({ pkgDir, report }), "utf8");
        }
        recordPkgEval(totals, report, pkgDir, minScorePct);
      }
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }

  const summaryPrefix = shard
    ? `Diff mutation summary [shard ${shard.index}/${shard.total}] (base: ${baseLabel})`
    : `Diff mutation summary (base: ${baseLabel})`;
  const {
    ok,
    total: grandTotal,
    scorePct: overallScore,
  } = finalizeMutationOutcome({
    ...totals,
    minScorePct,
    enforceThreshold: !shard,
    summaryPrefix,
    failLabel: "Diff mutation check failed",
  });
  if (reportPaths.length > 0) {
    process.stdout.write(
      `Saved raw Stryker mutation report(s): ${reportPaths.join(", ")}\n`,
    );
  }

  return {
    ok,
    skipped: false,
    detected: totals.detected,
    total: grandTotal,
    scorePct: overallScore,
    survivors: totals.survivors,
    criticalSurvivors: totals.criticalSurvivors,
    structuralSurvivors: totals.structuralSurvivors,
    stringLiteralSurvivorCount: totals.stringLiteralSurvivorCount,
    errors: totals.errors,
    mutants: totals.mutants,
    reportPaths,
    resolvedBase,
  };
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  const cli = parseMutationCliArgs(process.argv.slice(2));
  const result = cli.mergeReportsDir
    ? mergeMutationReports(process.cwd(), cli.mergeReportsDir)
    : runDiffMutationCheck(process.cwd(), cli);
  if (!result.ok) {
    process.exit(1);
  }
}
