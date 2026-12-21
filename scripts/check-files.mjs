import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const TS_EXT = /\.(?:[cm]?tsx?)$/i;
const JS_TS_EXT = /\.(?:[cm]?[jt]sx?)$/i;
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

export function runCheckFiles(
  root = process.cwd(),
  rawArgs = process.argv.slice(2),
) {
  const files = resolveCanonicalFiles(root, rawArgs);
  if (files.length === 0) {
    return true;
  }

  const workspacePackages = discoverWorkspacePackages(root);

  function findOwningPackage(relFile) {
    return workspacePackages.find(
      (pkg) => relFile === pkg.dir || relFile.startsWith(`${pkg.dir}/`),
    );
  }

  const checks = [];

  const biomeFiles = files.filter((file) => BIOME_EXT.test(file));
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
    files.some(
      (file) => file.startsWith("scripts/") || file === ".suppressions.txt",
    )
  ) {
    checks.push({
      label: "test:scripts",
      cmd: "pnpm",
      args: ["test:scripts"],
    });
  }

  const typecheckDirs = new Set();
  const knipDirs = new Set();
  const relatedTestsByDir = new Map();
  const fullTestDirs = new Set();
  const editedPkgNames = new Set();

  for (const file of files) {
    const pkg = findOwningPackage(file);
    if (!pkg) continue;

    if (JS_TS_EXT.test(file) || file.endsWith("/package.json")) {
      knipDirs.add(pkg.dir);
    }

    if (
      (TS_EXT.test(file) || file.endsWith("/tsconfig.json")) &&
      pkg.hasCheckTypes
    ) {
      typecheckDirs.add(pkg.dir);
      editedPkgNames.add(pkg.name);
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

  // Also typecheck downstream workspace packages that depend on an edited package
  if (editedPkgNames.size > 0) {
    for (const pkg of workspacePackages) {
      if (!pkg.hasCheckTypes) continue;
      for (const editedName of editedPkgNames) {
        if (pkg.deps.has(editedName)) {
          typecheckDirs.add(pkg.dir);
        }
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

  const jscpdFiles = files.filter((file) => !JSCPD_IGNORED_PATH.test(file));
  if (jscpdFiles.length > 0) {
    checks.push({
      label: "jscpd",
      cmd: "pnpm",
      args: ["exec", "jscpd", "--config", ".jscpd.json", "--", ...jscpdFiles],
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
