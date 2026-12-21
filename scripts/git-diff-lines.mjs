import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const SOURCE_EXT = /\.[cm]?tsx?$/u;
const TEST_OR_DECL =
  /(?:\.(?:test|spec)\.[cm]?tsx?$|\.d\.ts$|(?:^|\/)(?:vite|vitest|playwright)\.config\.[cm]?ts$)/u;
const NON_UNIT_TEST_SUBDIR = /\/(?:test|e2e)\//u;
const PURE_BARREL_ENTRY =
  /^packages\/(?:components|widgets|features)\/index\.ts$/u;
const BOOTSTRAP_ENTRY =
  /^(?:services\/[^/]+\/src\/main\.ts|apps\/[^/]+\/src\/main\.tsx)$/u;

export function isEligibleTestableSource(relPath) {
  if (!SOURCE_EXT.test(relPath)) return false;
  if (TEST_OR_DECL.test(relPath)) return false;
  if (NON_UNIT_TEST_SUBDIR.test(relPath)) return false;
  if (PURE_BARREL_ENTRY.test(relPath)) return false;
  if (BOOTSTRAP_ENTRY.test(relPath)) return false;
  return (
    relPath.startsWith("packages/") ||
    /^services\/[^/]+\/src\//u.test(relPath) ||
    /^apps\/[^/]+\/src\//u.test(relPath)
  );
}

export function mergeLineRanges(ranges) {
  if (ranges.length === 0) return [];
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr.start <= prev.end + 1) {
      prev.end = Math.max(prev.end, curr.end);
    } else {
      merged.push({ ...curr });
    }
  }
  return merged;
}

export function parseUnifiedDiffChangedLines(diffText) {
  const byFile = new Map();
  let currentFile = null;

  for (const rawLine of diffText.split(/\r?\n/u)) {
    if (rawLine.startsWith("diff --git ")) {
      currentFile = null;
      continue;
    }
    if (rawLine.startsWith("+++ ")) {
      const target = rawLine.slice(4).trim();
      if (target === "/dev/null") {
        currentFile = null;
      } else {
        currentFile = target.startsWith("b/") ? target.slice(2) : target;
      }
      continue;
    }
    if (!currentFile || !rawLine.startsWith("@@ ")) continue;

    const match =
      /^@@\s+-\d+(?:,\d+)?\s+\+(?<start>\d+)(?:,(?<count>\d+))?\s+@@/u.exec(
        rawLine,
      );
    if (!match?.groups?.start) continue;

    const start = Number(match.groups.start);
    const count =
      match.groups.count === undefined ? 1 : Number(match.groups.count);
    if (count <= 0) continue;

    const end = start + count - 1;
    let entry = byFile.get(currentFile);
    if (!entry) {
      entry = { lines: new Set(), ranges: [] };
      byFile.set(currentFile, entry);
    }
    entry.ranges.push({ start, end });
    for (let ln = start; ln <= end; ln++) {
      entry.lines.add(ln);
    }
  }

  for (const [file, entry] of byFile) {
    byFile.set(file, {
      lines: entry.lines,
      ranges: mergeLineRanges(entry.ranges),
    });
  }

  return byFile;
}

export function listVitestPackages(rootDir) {
  const out = [];
  for (const group of ["packages", "services", "apps"]) {
    const groupAbs = resolve(rootDir, group);
    if (!existsSync(groupAbs)) continue;
    for (const entry of readdirSync(groupAbs, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const dir = `${group}/${entry.name}`;
      const pkgPath = join(groupAbs, entry.name, "package.json");
      if (!existsSync(pkgPath)) continue;
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      if (typeof pkg.scripts?.test === "string") {
        out.push({ name: pkg.name, dir });
      }
    }
  }
  return out;
}

function gitRefExists(rootDir, ref) {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", ref], {
      cwd: rootDir,
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function gitRevParse(rootDir, ref) {
  try {
    return execFileSync("git", ["rev-parse", "--verify", "--quiet", ref], {
      cwd: rootDir,
      encoding: "utf8",
    }).trim();
  } catch {
    return null;
  }
}

function gitMergeBase(rootDir, left, right) {
  try {
    return execFileSync("git", ["merge-base", left, right], {
      cwd: rootDir,
      encoding: "utf8",
    }).trim();
  } catch {
    return null;
  }
}

function diffWorkingTreeAgainst(rootDir, baseRef, recordFileEntry) {
  const diff = execFileSync(
    "git",
    ["diff", "--unified=0", "--no-color", baseRef],
    { cwd: rootDir, encoding: "utf8" },
  );
  for (const [relPath, entry] of parseUnifiedDiffChangedLines(diff)) {
    recordFileEntry(relPath, entry);
  }
  return diff.trim().length > 0;
}

function listUntrackedPaths(rootDir) {
  return execFileSync(
    "git",
    ["ls-files", "-z", "--others", "--exclude-standard"],
    { cwd: rootDir, encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);
}

function listDiffNameOnly(rootDir, args) {
  return execFileSync(
    "git",
    ["diff", "--no-renames", "--name-only", "-z", ...args],
    {
      cwd: rootDir,
      encoding: "utf8",
    },
  )
    .split("\0")
    .filter(Boolean);
}

function resolveDiffPlan(rootDir, options = {}) {
  const rawExplicitBase =
    options.baseRef !== undefined
      ? options.baseRef
      : process.env.TUKE_DIFF_BASE;
  const explicitBase =
    typeof rawExplicitBase === "string" ? rawExplicitBase.trim() : "";

  if (explicitBase) {
    const mergeBase = gitRefExists(rootDir, "HEAD")
      ? gitMergeBase(rootDir, "HEAD", explicitBase)
      : null;
    const resolvedBase = mergeBase ?? explicitBase;
    return { mode: "base", resolvedBase };
  }

  const defaultRef = gitRefExists(rootDir, "origin/main")
    ? "origin/main"
    : gitRefExists(rootDir, "main")
      ? "main"
      : null;
  const headSha = gitRevParse(rootDir, "HEAD");
  const mergeBase =
    defaultRef && headSha ? gitMergeBase(rootDir, "HEAD", defaultRef) : null;

  if (mergeBase && headSha && mergeBase !== headSha) {
    return { mode: "base", resolvedBase: mergeBase };
  }

  return { mode: "head", resolvedBase: headSha ? "HEAD" : null, headSha };
}

export function collectChangedPaths(rootDir, options = {}) {
  const plan = resolveDiffPlan(rootDir, options);
  const paths = new Set();

  if (plan.mode === "base") {
    for (const rel of listDiffNameOnly(rootDir, [plan.resolvedBase])) {
      paths.add(rel);
    }
    for (const rel of listUntrackedPaths(rootDir)) {
      paths.add(rel);
    }
    return { paths, resolvedBase: plan.resolvedBase };
  }

  let hasWorkingTreeChanges = false;
  if (plan.headSha) {
    const headChanged = listDiffNameOnly(rootDir, ["HEAD"]);
    if (headChanged.length > 0) hasWorkingTreeChanges = true;
    for (const rel of headChanged) paths.add(rel);
  }
  const untracked = listUntrackedPaths(rootDir);
  if (untracked.length > 0) hasWorkingTreeChanges = true;
  for (const rel of untracked) paths.add(rel);

  if (!hasWorkingTreeChanges && gitRefExists(rootDir, "HEAD~1")) {
    for (const rel of listDiffNameOnly(rootDir, ["HEAD~1", "HEAD"])) {
      paths.add(rel);
    }
    return { paths, resolvedBase: "HEAD~1..HEAD" };
  }

  return { paths, resolvedBase: plan.resolvedBase };
}

export function collectChangedTestableFiles(rootDir, options = {}) {
  const plan = resolveDiffPlan(rootDir, options);
  const changed = new Map();
  let resolvedBase = plan.resolvedBase;

  const recordFileEntry = (relPath, entry) => {
    if (!isEligibleTestableSource(relPath)) return;
    if (!existsSync(resolve(rootDir, relPath))) return;
    if (entry.lines.size === 0) return;
    const existing = changed.get(relPath);
    if (!existing) {
      changed.set(relPath, {
        lines: new Set(entry.lines),
        ranges: mergeLineRanges(entry.ranges),
      });
      return;
    }
    for (const ln of entry.lines) existing.lines.add(ln);
    existing.ranges = mergeLineRanges([...existing.ranges, ...entry.ranges]);
  };

  const addUntrackedTestableFiles = () => {
    const untracked = listUntrackedPaths(rootDir);
    for (const relPath of untracked) {
      if (!isEligibleTestableSource(relPath)) continue;
      const abs = resolve(rootDir, relPath);
      if (!existsSync(abs)) continue;
      const lineCount = readFileSync(abs, "utf8").split(/\r?\n/u).length;
      if (lineCount <= 0) continue;
      const lines = new Set();
      for (let ln = 1; ln <= lineCount; ln++) lines.add(ln);
      recordFileEntry(relPath, {
        lines,
        ranges: [{ start: 1, end: lineCount }],
      });
    }
    return untracked.length > 0;
  };

  if (plan.mode === "base") {
    diffWorkingTreeAgainst(rootDir, plan.resolvedBase, recordFileEntry);
    addUntrackedTestableFiles();
  } else {
    let hasWorkingTreeChanges = false;
    if (plan.headSha) {
      if (diffWorkingTreeAgainst(rootDir, "HEAD", recordFileEntry)) {
        hasWorkingTreeChanges = true;
      }
    }
    if (addUntrackedTestableFiles()) {
      hasWorkingTreeChanges = true;
    }

    if (
      !hasWorkingTreeChanges &&
      changed.size === 0 &&
      gitRefExists(rootDir, "HEAD~1")
    ) {
      resolvedBase = "HEAD~1..HEAD";
      const commitDiff = execFileSync(
        "git",
        ["diff", "--unified=0", "--no-color", "HEAD~1", "HEAD"],
        { cwd: rootDir, encoding: "utf8" },
      );
      for (const [relPath, entry] of parseUnifiedDiffChangedLines(commitDiff)) {
        recordFileEntry(relPath, entry);
      }
    }
  }

  const packages = listVitestPackages(rootDir);
  const byPackage = new Map();

  for (const [relPath, entry] of changed) {
    const pkg = packages.find((p) => relPath.startsWith(`${p.dir}/`));
    if (!pkg) continue;
    let pkgGroup = byPackage.get(pkg.dir);
    if (!pkgGroup) {
      pkgGroup = { pkg, files: new Map() };
      byPackage.set(pkg.dir, pkgGroup);
    }
    pkgGroup.files.set(relPath, {
      relInPkg: relPath.slice(pkg.dir.length + 1),
      lines: entry.lines,
      ranges: entry.ranges,
    });
  }

  return { changed, byPackage, resolvedBase };
}

export function runIfCliMain(importMetaUrl, runner) {
  const entryArg = process.argv[1];
  if (!entryArg || importMetaUrl !== pathToFileURL(resolve(entryArg)).href) {
    return;
  }
  const args = process.argv.slice(2);
  const baseIdx = args.indexOf("--base");
  const baseRef = baseIdx >= 0 ? args[baseIdx + 1] : undefined;
  const result = runner(process.cwd(), baseRef ? { baseRef } : {});
  if (!result.ok) {
    process.exit(1);
  }
}
