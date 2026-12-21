import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const DEFAULT_AIMOCK_IMAGE = "ghcr.io/copilotkit/aimock:1.60.0";

export function resolveAimockImage(rootDir = process.cwd()) {
  const composePath = resolve(rootDir, "compose.services.yaml");
  if (!existsSync(composePath)) return DEFAULT_AIMOCK_IMAGE;
  const raw = readFileSync(composePath, "utf8");
  const match = /^\s*image:\s*(ghcr\.io\/copilotkit\/aimock:\S+)/mu.exec(raw);
  return match ? match[1] : DEFAULT_AIMOCK_IMAGE;
}

export function validateAimockFixtures(rootDir = process.cwd()) {
  const fixturesDir = resolve(rootDir, "infra/aimock/fixtures");
  if (!existsSync(fixturesDir)) {
    throw new Error(`Missing aimock fixtures directory at ${fixturesDir}`);
  }

  const image = resolveAimockImage(rootDir);
  const containerScript = [
    'const m = await import("/app/dist/index.js");',
    'const fixtures = m.loadFixturesFromDir("/fixtures");',
    'if (fixtures.length === 0) { console.error("No fixtures found in /fixtures"); process.exit(1); }',
    "const issues = m.validateFixtures(fixtures);",
    "if (issues.length > 0) { console.error(JSON.stringify(issues, null, 2)); process.exit(1); }",
    'console.log("✓ aimock: validated " + fixtures.length + " fixture(s) with " + process.env.AIMOCK_IMAGE);',
  ].join("\n");

  execFileSync(
    "docker",
    [
      "run",
      "--rm",
      "-e",
      `AIMOCK_IMAGE=${image}`,
      "--entrypoint",
      "node",
      "-v",
      `${fixturesDir}:/fixtures:ro`,
      image,
      "--input-type=module",
      "-e",
      containerScript,
    ],
    { cwd: rootDir, stdio: "inherit" },
  );

  execFileSync(
    "pnpm",
    ["exec", "jscpd", "--config", ".jscpd.json", "infra/aimock/fixtures"],
    { cwd: rootDir, stdio: "inherit" },
  );
}

const isMainModule =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMainModule) {
  try {
    validateAimockFixtures(process.cwd());
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`✗ aimock:validate: ${message}`);
    process.exit(1);
  }
}
