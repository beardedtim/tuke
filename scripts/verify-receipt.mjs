import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const RECEIPT_REL_PATH = ".cache/verify-receipt.json";

export function isDocsOrTicketsPath(relPath) {
  const normalized = relPath.replaceAll("\\", "/");
  return (
    normalized === ".docs" ||
    normalized.startsWith(".docs/") ||
    normalized === ".tickets" ||
    normalized.startsWith(".tickets/")
  );
}

function getHeadOid(rootDir) {
  try {
    return execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "UNBORN";
  }
}

function getUpstreamBaseRef(rootDir) {
  for (const candidate of ["@{u}", "origin/main"]) {
    try {
      execFileSync("git", ["rev-parse", "--verify", "--quiet", candidate], {
        cwd: rootDir,
        stdio: "ignore",
      });
      return candidate;
    } catch {
      // Try next upstream candidate.
    }
  }
  return null;
}

export function getWorkingTreeChangedPaths(rootDir = process.cwd()) {
  const head = getHeadOid(rootDir);
  const stagedRaw = execFileSync(
    "git",
    ["diff", "--cached", "--name-only", "-z"],
    { cwd: rootDir, encoding: "utf8" },
  );
  const headDiffRaw =
    head === "UNBORN"
      ? ""
      : execFileSync("git", ["diff", "--name-only", "-z", "HEAD"], {
          cwd: rootDir,
          encoding: "utf8",
        });
  const untrackedRaw = execFileSync(
    "git",
    ["ls-files", "-z", "--others", "--exclude-standard"],
    { cwd: rootDir, encoding: "utf8" },
  );

  const combined = [
    ...stagedRaw.split("\0"),
    ...headDiffRaw.split("\0"),
    ...untrackedRaw.split("\0"),
  ]
    .filter(Boolean)
    .map((p) => p.replaceAll("\\", "/"));

  return Array.from(new Set(combined)).sort();
}

export function isDocsOrTicketsOnlyChange(
  rootDir = process.cwd(),
  options = {},
) {
  const forPush = Boolean(options.forPush);
  const dirty = getWorkingTreeChangedPaths(rootDir);
  if (!forPush) {
    return dirty.length > 0 && dirty.every(isDocsOrTicketsPath);
  }

  if (!dirty.every(isDocsOrTicketsPath)) {
    return false;
  }

  const upstream = getUpstreamBaseRef(rootDir);
  if (!upstream) {
    return false;
  }

  const aheadRaw = execFileSync(
    "git",
    ["diff", "--name-only", "-z", `${upstream}...HEAD`],
    { cwd: rootDir, encoding: "utf8" },
  );
  const ahead = Array.from(
    new Set(
      aheadRaw
        .split("\0")
        .filter(Boolean)
        .map((p) => p.replaceAll("\\", "/")),
    ),
  );
  return ahead.length > 0 && ahead.every(isDocsOrTicketsPath);
}

/**
 * Computes a deterministic SHA-256 fingerprint of all tracked and untracked
 * non-ignored code/config/infra files by content (invariant to `git add`
 * staging and `.docs/` or `.tickets/` edits).
 */
export function computeWorkingTreeHash(rootDir = process.cwd()) {
  const head = getHeadOid(rootDir);
  const paths = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: rootDir, encoding: "utf8" },
  )
    .split("\0")
    .filter((p) => Boolean(p) && !isDocsOrTicketsPath(p));

  const uniqueSorted = Array.from(new Set(paths)).sort();
  const treeHasher = createHash("sha256");

  const existingFiles = [];
  for (const relPath of uniqueSorted) {
    const absPath = resolve(rootDir, relPath);
    const stat = lstatSync(absPath, { throwIfNoEntry: false });
    if (!stat) {
      continue;
    }
    if (stat.isSymbolicLink()) {
      const targetHash = createHash("sha256")
        .update(readlinkSync(absPath))
        .digest("hex");
      existingFiles.push([`LINK:${relPath}`, targetHash]);
    } else if (stat.isFile()) {
      const contentHash = createHash("sha256")
        .update(readFileSync(absPath))
        .digest("hex");
      existingFiles.push([`FILE:${relPath}`, contentHash]);
    }
  }

  for (const [entryKey, contentHash] of existingFiles) {
    treeHasher.update(`${entryKey}:${contentHash}\n`);
  }

  return {
    head,
    fileCount: existingFiles.length,
    treeHash: treeHasher.digest("hex"),
  };
}

export function writeVerifyReceipt(rootDir = process.cwd()) {
  const snapshot = computeWorkingTreeHash(rootDir);
  const receiptPath = resolve(rootDir, RECEIPT_REL_PATH);
  mkdirSync(dirname(receiptPath), { recursive: true });
  const payload = {
    ...snapshot,
    verifiedAt: new Date().toISOString(),
  };
  writeFileSync(receiptPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return payload;
}

export function checkVerifyReceipt(rootDir = process.cwd(), options = {}) {
  if (isDocsOrTicketsOnlyChange(rootDir, options)) {
    return {
      ok: true,
      exempt: true,
      reason:
        "Only .docs/ or .tickets/ files changed; full task verify is not required.",
    };
  }

  const receiptPath = resolve(rootDir, RECEIPT_REL_PATH);
  if (!existsSync(receiptPath)) {
    return {
      ok: false,
      reason: `No verification receipt found at ${RECEIPT_REL_PATH}. Run \`task verify\` first.`,
    };
  }

  try {
    const saved = JSON.parse(readFileSync(receiptPath, "utf8"));
    const current = computeWorkingTreeHash(rootDir);
    if (saved.treeHash !== current.treeHash) {
      return {
        ok: false,
        reason:
          "Working tree has changed since the last `task verify` run. Re-run `task verify` before committing or pushing.",
      };
    }
    return {
      ok: true,
      exempt: false,
      receipt: saved,
    };
  } catch (err) {
    return {
      ok: false,
      reason: `Invalid verification receipt (${err.message}). Re-run \`task verify\`.`,
    };
  }
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  const subcommand = process.argv[2] ?? "check";
  const cliFlags = new Set(process.argv.slice(3));
  const forPush = cliFlags.has("--for-push");
  if (subcommand === "write") {
    const payload = writeVerifyReceipt(process.cwd());
    process.stdout.write(
      `Verification receipt written (${payload.treeHash.slice(0, 12)} at ${payload.verifiedAt}).\n`,
    );
  } else if (subcommand === "hash") {
    const { treeHash } = computeWorkingTreeHash(process.cwd());
    process.stdout.write(`${treeHash}\n`);
  } else if (subcommand === "is-exempt") {
    process.exit(isDocsOrTicketsOnlyChange(process.cwd(), { forPush }) ? 0 : 1);
  } else if (subcommand === "check") {
    const res = checkVerifyReceipt(process.cwd(), { forPush });
    if (!res.ok) {
      process.stderr.write(`✗ ${res.reason}\n`);
      process.exit(1);
    }
    if (res.exempt) {
      process.stdout.write(`✓ ${res.reason}\n`);
    } else {
      process.stdout.write(
        `✓ Verification receipt matches working tree (${res.receipt.treeHash.slice(0, 12)}).\n`,
      );
    }
  } else {
    process.stderr.write(
      `Unknown subcommand "${subcommand}". Expected write | check | hash | is-exempt.\n`,
    );
    process.exit(1);
  }
}
