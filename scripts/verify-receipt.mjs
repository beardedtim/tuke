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

/**
 * Computes a deterministic SHA-256 fingerprint of `HEAD` plus all tracked and
 * untracked non-ignored files by content (invariant to `git add` staging).
 */
export function computeWorkingTreeHash(rootDir = process.cwd()) {
  const head = getHeadOid(rootDir);
  const paths = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: rootDir, encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean);

  const uniqueSorted = Array.from(new Set(paths)).sort();
  const treeHasher = createHash("sha256");
  treeHasher.update(`HEAD:${head}\n`);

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

export function checkVerifyReceipt(rootDir = process.cwd()) {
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
  if (subcommand === "write") {
    const payload = writeVerifyReceipt(process.cwd());
    process.stdout.write(
      `Verification receipt written (${payload.treeHash.slice(0, 12)} at ${payload.verifiedAt}).\n`,
    );
  } else if (subcommand === "hash") {
    const { treeHash } = computeWorkingTreeHash(process.cwd());
    process.stdout.write(`${treeHash}\n`);
  } else if (subcommand === "check") {
    const res = checkVerifyReceipt(process.cwd());
    if (!res.ok) {
      process.stderr.write(`✗ ${res.reason}\n`);
      process.exit(1);
    }
    process.stdout.write(
      `✓ Verification receipt matches working tree (${res.receipt.treeHash.slice(0, 12)}).\n`,
    );
  } else {
    process.stderr.write(
      `Unknown subcommand "${subcommand}". Expected write | check | hash.\n`,
    );
    process.exit(1);
  }
}
