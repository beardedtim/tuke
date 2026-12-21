import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const TS_EXT = /\.(?:[cm]?tsx?)$/i;
const JS_TS_EXT = /\.(?:[cm]?[jt]sx?)$/i;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const TSCONFIG_FILE = /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/i;
const BIOME_EXT = /\.(?:[cm]?[jt]sx?|jsonc?|css|md|html|svg)$/i;
const JSCPD_IGNORED_PATH =
  /^(?:\.docs\/|\.tickets\/|\.suppressions\.txt$|pnpm-lock\.yaml$|(?:.+\/)?(?:package\.json|vitest\.config\.ts)$)/;
const VITEST_CONFIG_FILE = /(?:^|\/)(?:vite|vitest)\.config\.[cm]?[jt]s$/i;

export function resolveCanonicalFiles(rootDir, rawArgs) {
  if (!existsSync(rootDir)) return [];
  const canonicalRoot = realpathSync(rootDir);
  const resolved = [];

  for (const arg of rawArgs) {
    if (arg === "--") continue;
    const candidate = resolve(canonicalRoot, arg);
    if (!existsSync(candidate)) continue;
    const realAbs = realpathSync(candidate);
    const rel = relative(canonicalRoot, realAbs).replaceAll("\\", "/");
    if (rel && !rel.startsWith("..") && !rel.startsWith("/")) {
      resolved.push(rel);
    }
  }

  return Array.from(new Set(resolved));
}

function discoverWorkspacePackages(root) {
  const packages = [];
  for (const group of ["packages", "apps", "services"]) {
    const groupDir = resolve(root, group);
    if (!existsSync(groupDir)) continue;
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const dir = `${group}/${entry.name}`;
      const pkgPath = join(groupDir, entry.name, "package.json");
      if (!existsSync(pkgPath)) continue;
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
        const deps = new Set([
          ...Object.keys(pkg.dependencies ?? {}),
          ...Object.keys(pkg.devDependencies ?? {}),
          ...Object.keys(pkg.peerDependencies ?? {}),
        ]);
        packages.push({
          name: pkg.name,
          dir,
          deps,
          hasCheckTypes: typeof pkg.scripts?.["check:types"] === "string",
          hasTest: typeof pkg.scripts?.test === "string",
          hasTestRelated: typeof pkg.scripts?.["test:related"] === "string",
        });
      } catch {
        // Malformed package.json is reported by check:arch below.
      }
    }
  }
  return packages;
}

export function computeTransitiveDependents(
  workspacePackages,
  seedPackageNames,
) {
  const seeds = new Set(seedPackageNames);
  const visited = new Set(seeds);
  const queue = Array.from(seeds);
  const dependents = [];

  while (queue.length > 0) {
    const current = queue.shift();
    for (const pkg of workspacePackages) {
      if (visited.has(pkg.name)) continue;
      if (!pkg.deps.has(current)) continue;
      visited.add(pkg.name);
      dependents.push(pkg);
      queue.push(pkg.name);
    }
  }

  return dependents;
}

export function planFileChecks(workspacePackages, canonicalFiles) {
  if (canonicalFiles.length === 0) return [];

  function findOwningPackage(relFile) {
    return workspacePackages.find(
      (pkg) => relFile === pkg.dir || relFile.startsWith(`${pkg.dir}/`),
    );
  }

  const checks = [];

  const biomeFiles = canonicalFiles.filter((file) => BIOME_EXT.test(file));
  if (biomeFiles.length > 0) {
    checks.push({
      label: "biome check",
      cmd: "pnpm",
      args: [
        "exec",
        "biome",
        "check",
        "--error-on-warnings",
        "--",
        ...biomeFiles,
      ],
    });
  }

  checks.push({
    label: "check:arch",
    cmd: "node",
    args: ["scripts/check-architecture.mjs"],
  });

  if (
    canonicalFiles.some(
      (file) => file.startsWith("scripts/") || file === ".suppressions.txt",
    )
  ) {
    checks.push({
      label: "test:scripts",
      cmd: "pnpm",
      args: ["test:scripts"],
    });
  }

  if (canonicalFiles.some((file) => file.startsWith(".github/"))) {
    checks.push({
      label: "check:workflows (actionlint)",
      cmd: "pnpm",
      args: ["check:workflows"],
    });
  }

  const typecheckDirs = new Set();
  const knipDirs = new Set();
  const relatedTestsByDir = new Map();
  const fullTestDirs = new Set();
  const editedTypecheckPkgNames = new Set();
  const sharedSourcePkgNames = new Set();

  for (const file of canonicalFiles) {
    const pkg = findOwningPackage(file);
    if (!pkg) continue;

    if (JS_TS_EXT.test(file) || file.endsWith("/package.json")) {
      knipDirs.add(pkg.dir);
    }

    if (
      TS_EXT.test(file) ||
      TSCONFIG_FILE.test(file) ||
      file.endsWith("/package.json")
    ) {
      if (pkg.hasCheckTypes) {
        typecheckDirs.add(pkg.dir);
      }
      editedTypecheckPkgNames.add(pkg.name);
    }

    if (
      pkg.dir.startsWith("packages/") &&
      (file.endsWith("/package.json") ||
        (JS_TS_EXT.test(file) &&
          !TEST_FILE.test(file) &&
          !VITEST_CONFIG_FILE.test(file)))
    ) {
      sharedSourcePkgNames.add(pkg.name);
    }

    if (VITEST_CONFIG_FILE.test(file) && pkg.hasTest) {
      fullTestDirs.add(pkg.dir);
    } else if (
      JS_TS_EXT.test(file) &&
      !file.includes("/e2e/") &&
      !file.endsWith("/playwright.config.ts") &&
      pkg.hasTestRelated
    ) {
      const relInPkg = file.slice(pkg.dir.length + 1);
      let set = relatedTestsByDir.get(pkg.dir);
      if (!set) {
        set = new Set();
        relatedTestsByDir.set(pkg.dir, set);
      }
      set.add(relInPkg);
    }
  }

  if (editedTypecheckPkgNames.size > 0) {
    for (const dep of computeTransitiveDependents(
      workspacePackages,
      editedTypecheckPkgNames,
    )) {
      if (dep.hasCheckTypes) {
        typecheckDirs.add(dep.dir);
      }
    }
  }

  if (sharedSourcePkgNames.size > 0) {
    for (const dep of computeTransitiveDependents(
      workspacePackages,
      sharedSourcePkgNames,
    )) {
      if (dep.hasTest) {
        fullTestDirs.add(dep.dir);
      }
    }
  }

  for (const dir of typecheckDirs) {
    checks.push({
      label: `check:types (${dir})`,
      cmd: "pnpm",
      args: ["--dir", dir, "check:types"],
    });
  }

  for (const dir of knipDirs) {
    checks.push({
      label: `knip (${dir})`,
      cmd: "pnpm",
      args: ["exec", "knip", "--workspace", dir],
    });
  }

  const jscpdFiles = canonicalFiles.filter(
    (file) => !JSCPD_IGNORED_PATH.test(file),
  );
  if (jscpdFiles.length > 0) {
    checks.push({
      label: "jscpd",
      cmd: "pnpm",
      args: ["exec", "jscpd", "--config", ".jscpd.json"],
    });
  }

  for (const dir of fullTestDirs) {
    checks.push({
      label: `vitest (${dir})`,
      cmd: "pnpm",
      args: ["--dir", dir, "test"],
    });
  }

  for (const [dir, relFiles] of relatedTestsByDir) {
    if (fullTestDirs.has(dir)) continue;
    checks.push({
      label: `vitest related (${dir})`,
      cmd: "pnpm",
      args: [
        "--dir",
        dir,
        "exec",
        "vitest",
        "related",
        "--run",
        "--passWithNoTests",
        ...relFiles,
      ],
    });
  }

  return checks;
}

export function runCheckFiles(
  root = process.cwd(),
  rawArgs = process.argv.slice(2),
) {
  const files = resolveCanonicalFiles(root, rawArgs);
  if (files.length === 0) {
    return true;
  }

  const workspacePackages = discoverWorkspacePackages(root);
  const checks = planFileChecks(workspacePackages, files);

  let failed = false;

  for (const check of checks) {
    console.log(`\n> ${check.label}`);
    const result = spawnSync(check.cmd, check.args, {
      cwd: root,
      stdio: "inherit",
    });
    if (result.status !== 0) {
      failed = true;
    }
  }

  return !failed;
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  process.exit(runCheckFiles() ? 0 : 1);
}
