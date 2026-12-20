import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

const TS_EXT = /\.(?:[cm]?tsx?)$/i;
const JS_TS_EXT = /\.(?:[cm]?[jt]sx?)$/i;
const JSCPD_IGNORED_PATH = /^\.docs\//;

const root = process.cwd();
const rawArgs = process.argv.slice(2);
const files = rawArgs
  .filter((arg) => arg !== "--")
  .map((arg) => relative(root, resolve(root, arg)))
  .filter(
    (rel) =>
      rel &&
      !rel.startsWith("..") &&
      !rel.startsWith("/") &&
      existsSync(resolve(root, rel)),
  );

if (files.length === 0) {
  process.exit(0);
}

function findWorkspacePackage(relFile) {
  let current = dirname(resolve(root, relFile));
  const resolvedRoot = resolve(root);

  while (current.startsWith(resolvedRoot) && current !== resolvedRoot) {
    const pkgJsonPath = resolve(current, "package.json");
    if (existsSync(pkgJsonPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
        const dir = relative(resolvedRoot, current);
        const hasCheckTypes = typeof pkg.scripts?.["check:types"] === "string";
        return { dir, hasCheckTypes };
      } catch {
        return undefined;
      }
    }
    current = dirname(current);
  }

  return undefined;
}

const checks = [
  {
    label: "biome check",
    args: ["exec", "biome", "check", "--error-on-warnings", "--", ...files],
  },
];

const typecheckDirs = new Set();
const knipDirs = new Set();

for (const file of files) {
  if (!JS_TS_EXT.test(file)) continue;
  const pkg = findWorkspacePackage(file);
  if (!pkg) continue;
  knipDirs.add(pkg.dir);
  if (TS_EXT.test(file) && pkg.hasCheckTypes) {
    typecheckDirs.add(pkg.dir);
  }
}

for (const dir of typecheckDirs) {
  checks.push({
    label: `check:types (${dir})`,
    args: ["--dir", dir, "check:types"],
  });
}

for (const dir of knipDirs) {
  checks.push({
    label: `knip (${dir})`,
    args: ["exec", "knip", "--workspace", dir],
  });
}

const jscpdFiles = files.filter((file) => !JSCPD_IGNORED_PATH.test(file));
if (jscpdFiles.length > 0) {
  checks.push({
    label: "jscpd",
    args: ["exec", "jscpd", "--config", ".jscpd.json", "--", ...jscpdFiles],
  });
}

let failed = false;

for (const check of checks) {
  console.log(`\n> ${check.label}`);
  const result = spawnSync("pnpm", check.args, {
    cwd: root,
    stdio: "inherit",
  });
  if (result.status !== 0) {
    failed = true;
  }
}

process.exit(failed ? 1 : 0);
