import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { arch, platform } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { collectChangedPaths } from "./git-diff-lines.mjs";

const ACTIONLINT_IMAGE = "rhysd/actionlint:1.7.12";
const ACT_VERSION = "v0.2.99";
const ACT_RUNNER_IMAGE = "catthehacker/ubuntu:act-24.04";
const TMP_BASE = "/tmp/opencode";

const ACT_ARCHIVES = {
  "linux:x64": {
    asset: "act_Linux_x86_64.tar.gz",
    sha256: "244abf6b011257ae959be907d618a8243863991020190c9107e151b545e32cdd",
  },
  "linux:arm64": {
    asset: "act_Linux_arm64.tar.gz",
    sha256: "e7544abd0d74a06fd63a158a45c0f935c54a3f8759bf4c615034b1eb66d3a950",
  },
};

export function hasGithubChanges(paths) {
  for (const relPath of paths) {
    const normalized = relPath.replaceAll("\\", "/");
    if (normalized === ".github" || normalized.startsWith(".github/")) {
      return true;
    }
  }
  return false;
}

function resolveActBinary(rootDir) {
  const pathCheck = spawnSync("which", ["act"], { encoding: "utf8" });
  if (pathCheck.status === 0 && pathCheck.stdout.trim()) {
    return pathCheck.stdout.trim();
  }

  const cachedBin = resolve(rootDir, `.cache/bin/act-${ACT_VERSION}/act`);
  if (existsSync(cachedBin)) {
    return cachedBin;
  }

  const key = `${platform()}:${arch()}`;
  const spec = ACT_ARCHIVES[key];
  if (!spec) {
    throw new Error(
      `act is not installed on PATH and no pinned binary checksum is configured for ${key}. Install nektos/act ${ACT_VERSION} manually.`,
    );
  }

  mkdirSync(TMP_BASE, { recursive: true });
  const tempDir = mkdtempSync(join(TMP_BASE, "tuke-act-dl-"));
  try {
    const tarball = join(tempDir, spec.asset);
    const url = `https://github.com/nektos/act/releases/download/${ACT_VERSION}/${spec.asset}`;
    process.stdout.write(`\n> Downloading nektos/act ${ACT_VERSION}...\n`);
    execFileSync("curl", ["-fsSL", "-o", tarball, url], { stdio: "inherit" });
    const actualSha = createHash("sha256")
      .update(readFileSync(tarball))
      .digest("hex");
    if (actualSha !== spec.sha256) {
      throw new Error(
        `SHA-256 mismatch for ${spec.asset}: expected ${spec.sha256}, got ${actualSha}`,
      );
    }
    const destDir = resolve(rootDir, `.cache/bin/act-${ACT_VERSION}`);
    mkdirSync(destDir, { recursive: true });
    execFileSync("tar", ["-xzf", tarball, "-C", destDir, "act"], {
      stdio: "inherit",
    });
    return cachedBin;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function hasDockerImage(image) {
  const res = spawnSync("docker", ["image", "inspect", image], {
    stdio: "ignore",
  });
  return res.status === 0;
}

function runActionlint(rootDir) {
  process.stdout.write(`\n> Running actionlint (${ACTIONLINT_IMAGE})...\n`);
  const res = spawnSync(
    "docker",
    ["run", "--rm", "-v", `${rootDir}:/repo`, "-w", "/repo", ACTIONLINT_IMAGE],
    { cwd: rootDir, stdio: "inherit" },
  );
  return res.status === 0;
}

function runActSmoke(rootDir) {
  const actBin = resolveActBinary(rootDir);
  mkdirSync(TMP_BASE, { recursive: true });
  const tempRoot = mkdtempSync(join(TMP_BASE, "tuke-act-run-"));
  const tempRepo = join(tempRoot, "repo");
  const artifactsDir = join(tempRoot, "artifacts");
  const eventPath = join(tempRoot, "event.json");

  try {
    mkdirSync(artifactsDir, { recursive: true });
    execFileSync("git", ["clone", "-q", rootDir, tempRepo], {
      stdio: "inherit",
    });

    // Overlay current working-tree .github/ and scripts/ so uncommitted workflow and gate edits are tested together.
    for (const overlayDir of [".github", "scripts"]) {
      const sourceDir = resolve(rootDir, overlayDir);
      const targetDir = join(tempRepo, overlayDir);
      if (existsSync(sourceDir)) {
        rmSync(targetDir, { recursive: true, force: true });
        cpSync(sourceDir, targetDir, { recursive: true });
      }
    }
    execFileSync("git", ["add", "-A", ".github", "scripts"], { cwd: tempRepo });
    const status = execFileSync(
      "git",
      ["status", "--porcelain", "--", ".github", "scripts"],
      { cwd: tempRepo, encoding: "utf8" },
    ).trim();
    if (status) {
      execFileSync(
        "git",
        [
          "-c",
          "user.name=act",
          "-c",
          "user.email=act@local",
          "commit",
          "-q",
          "-m",
          "ci: overlay working-tree .github and scripts",
        ],
        { cwd: tempRepo },
      );
    }

    const beforeSha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: tempRepo,
      encoding: "utf8",
    }).trim();

    mkdirSync(join(tempRepo, ".docs"), { recursive: true });
    writeFileSync(
      join(tempRepo, ".docs/act-smoke.md"),
      "# act smoke\n",
      "utf8",
    );
    execFileSync("git", ["add", ".docs/act-smoke.md"], { cwd: tempRepo });
    execFileSync(
      "git",
      [
        "-c",
        "user.name=act",
        "-c",
        "user.email=act@local",
        "commit",
        "-q",
        "-m",
        "docs: act smoke",
      ],
      { cwd: tempRepo },
    );
    const afterSha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: tempRepo,
      encoding: "utf8",
    }).trim();

    writeFileSync(
      eventPath,
      JSON.stringify(
        {
          ref: "refs/heads/main",
          before: beforeSha,
          after: afterSha,
          repository: { default_branch: "main" },
        },
        null,
        2,
      ),
      "utf8",
    );

    const actArgs = [
      "push",
      "-C",
      tempRepo,
      "-W",
      ".github/workflows/verify.yml",
      "-e",
      eventPath,
      "-P",
      `ubuntu-latest=${ACT_RUNNER_IMAGE}`,
      "--container-daemon-socket",
      "-",
      "--artifact-server-path",
      artifactsDir,
    ];
    if (hasDockerImage(ACT_RUNNER_IMAGE)) {
      actArgs.push("--pull=false");
    }

    process.stdout.write(
      `\n> Running act smoke test (${ACT_VERSION}, ${ACT_RUNNER_IMAGE})...\n`,
    );
    const res = spawnSync(actBin, actArgs, {
      cwd: rootDir,
      stdio: "inherit",
    });
    return res.status === 0;
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

export function runWorkflowChecks(rootDir = process.cwd(), options = {}) {
  const force = Boolean(options.force);
  const lintOnly = Boolean(options.lintOnly);
  const actOnly = Boolean(options.actOnly);
  const baseRef = options.baseRef;

  const { paths, resolvedBase } = collectChangedPaths(
    rootDir,
    baseRef ? { baseRef } : {},
  );
  if (!force && !hasGithubChanges(paths)) {
    process.stdout.write(
      `Workflow checks (base: ${resolvedBase ?? "none"}): no .github/ changes found — skipping.\n`,
    );
    return {
      ok: true,
      skipped: true,
      resolvedBase,
      actionlint: false,
      act: false,
    };
  }

  let actionlint = false;
  if (!actOnly) {
    actionlint = runActionlint(rootDir);
    if (!actionlint) {
      return {
        ok: false,
        skipped: false,
        resolvedBase,
        actionlint: false,
        act: false,
      };
    }
  }

  let act = false;
  if (!lintOnly && process.env.CI !== "true") {
    act = runActSmoke(rootDir);
    if (!act) {
      return {
        ok: false,
        skipped: false,
        resolvedBase,
        actionlint,
        act: false,
      };
    }
  }

  return { ok: true, skipped: false, resolvedBase, actionlint, act };
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  const args = process.argv.slice(2);
  const baseIdx = args.indexOf("--base");
  const baseRef = baseIdx >= 0 ? args[baseIdx + 1] : undefined;
  const res = runWorkflowChecks(process.cwd(), {
    force: args.includes("--force"),
    lintOnly: args.includes("--lint-only"),
    actOnly: args.includes("--act-only"),
    ...(baseRef ? { baseRef } : {}),
  });
  if (!res.ok) {
    process.exit(1);
  }
}
