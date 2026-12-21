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
const RECEIPT_SCHEMA_VERSION = 2;
const REQUIRED_STEPS = ["codeCheck", "coverage", "mutations", "e2e"];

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

function hasPassingMechanicalSteps(saved) {
  return REQUIRED_STEPS.every((step) => saved?.steps?.[step]?.ok === true);
}

function readFlagValue(args, flag) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === flag && args[i + 1] !== undefined) {
      return args[i + 1];
    }
    if (arg.startsWith(`${flag}=`)) {
      return arg.slice(flag.length + 1);
    }
  }
  return undefined;
}

export function writeVerifyReceipt(rootDir = process.cwd(), metadata = {}) {
  const snapshot = metadata.snapshot ?? computeWorkingTreeHash(rootDir);
  const receiptPath = resolve(rootDir, RECEIPT_REL_PATH);
  mkdirSync(dirname(receiptPath), { recursive: true });

  let existingVerifier = null;
  if (existsSync(receiptPath)) {
    try {
      const existing = JSON.parse(readFileSync(receiptPath, "utf8"));
      if (existing?.verifier?.treeHash === snapshot.treeHash) {
        existingVerifier = existing.verifier;
      }
    } catch {
      existingVerifier = null;
    }
  }

  const defaultSteps = {
    codeCheck: { ok: true, durationMs: 0 },
    coverage: { ok: true, durationMs: 0, statementPct: 100, branchPct: 100 },
    mutations: {
      ok: true,
      durationMs: 0,
      scorePct: 100,
      detected: 0,
      total: 0,
    },
    e2e: { ok: true, durationMs: 0 },
  };

  const payload = {
    schemaVersion: RECEIPT_SCHEMA_VERSION,
    head: snapshot.head,
    fileCount: snapshot.fileCount,
    treeHash: snapshot.treeHash,
    baseRef: metadata.baseRef ?? null,
    verifiedAt: new Date().toISOString(),
    runnerSessionId:
      metadata.runnerSessionId !== undefined
        ? metadata.runnerSessionId
        : (process.env.OPENCODE_SESSION_ID ?? null),
    steps: metadata.steps ?? defaultSteps,
    verifier: existingVerifier,
  };
  writeFileSync(receiptPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return payload;
}

export function attestVerifyReceipt(rootDir = process.cwd(), options = {}) {
  const verdict = String(options.verdict ?? "")
    .trim()
    .toUpperCase();
  if (verdict !== "PASS" && verdict !== "FAIL") {
    return {
      ok: false,
      reason: `Invalid --verdict "${options.verdict ?? ""}". Expected PASS or FAIL.`,
    };
  }

  const summary = String(options.summary ?? "").trim();
  const rawSessionId =
    options.sessionId !== undefined
      ? options.sessionId
      : process.env.OPENCODE_SESSION_ID;
  const sessionId = typeof rawSessionId === "string" ? rawSessionId.trim() : "";
  if (!sessionId) {
    return {
      ok: false,
      reason:
        "OPENCODE_SESSION_ID must be set to record a verifier attestation.",
    };
  }

  const receiptPath = resolve(rootDir, RECEIPT_REL_PATH);
  if (!existsSync(receiptPath)) {
    return {
      ok: false,
      reason: `No verification receipt found at ${RECEIPT_REL_PATH}. Run \`task verify\` before attesting.`,
    };
  }

  try {
    const saved = JSON.parse(readFileSync(receiptPath, "utf8"));
    const current = computeWorkingTreeHash(rootDir);
    if (
      saved.schemaVersion !== RECEIPT_SCHEMA_VERSION ||
      !hasPassingMechanicalSteps(saved)
    ) {
      return {
        ok: false,
        reason:
          "Existing verification receipt is not a passing schemaVersion 2 mechanical receipt. Run `task verify` first.",
      };
    }
    if (saved.treeHash !== current.treeHash) {
      return {
        ok: false,
        reason:
          "Working tree has changed since the last `task verify` run. Re-run `task verify` before attesting.",
      };
    }

    const updated = {
      ...saved,
      verifier: {
        status: verdict,
        treeHash: current.treeHash,
        sessionId,
        summary,
        attestedAt: new Date().toISOString(),
      },
    };
    writeFileSync(receiptPath, `${JSON.stringify(updated, null, 2)}\n`, "utf8");
    return { ok: true, receipt: updated };
  } catch (err) {
    return {
      ok: false,
      reason: `Invalid verification receipt (${err.message}). Re-run \`task verify\`.`,
    };
  }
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
    if (saved.schemaVersion !== RECEIPT_SCHEMA_VERSION) {
      return {
        ok: false,
        reason: `Verification receipt at ${RECEIPT_REL_PATH} uses unsupported schemaVersion (${saved.schemaVersion ?? "legacy"}). Re-run \`task verify\`.`,
      };
    }
    if (!hasPassingMechanicalSteps(saved)) {
      return {
        ok: false,
        reason:
          "Verification receipt is missing passing mechanical steps. Re-run `task verify`.",
      };
    }

    const current = computeWorkingTreeHash(rootDir);
    if (saved.treeHash !== current.treeHash) {
      return {
        ok: false,
        reason:
          "Working tree has changed since the last `task verify` run. Re-run `task verify` before committing or pushing.",
      };
    }

    const rawCommitter =
      options.committerSessionId !== undefined
        ? options.committerSessionId
        : process.env.OPENCODE_SESSION_ID;
    const committerSessionId =
      typeof rawCommitter === "string" && rawCommitter.trim()
        ? rawCommitter.trim()
        : null;

    const agentMode =
      !options.mechanicalOnly &&
      process.env.CI !== "true" &&
      (Boolean(options.agentMode) ||
        process.env.TUKE_AGENT_SESSION === "1" ||
        Boolean(committerSessionId));

    if (agentMode) {
      const verifier = saved.verifier;
      if (
        verifier?.status !== "PASS" ||
        verifier.treeHash !== current.treeHash
      ) {
        return {
          ok: false,
          reason: `Verifier PASS attestation is missing or not PASS (status: ${verifier?.status ?? "none"}). Spawn the \`verifier\` subagent to review and run \`pnpm verify:attest\`.`,
        };
      }
      const verifierSessionId =
        typeof verifier.sessionId === "string" ? verifier.sessionId.trim() : "";
      if (!verifierSessionId) {
        return {
          ok: false,
          reason:
            "Verifier attestation is missing sessionId. Re-run the `verifier` subagent so it attests with `OPENCODE_SESSION_ID`.",
        };
      }
      if (committerSessionId && verifierSessionId === committerSessionId) {
        return {
          ok: false,
          reason:
            "Self-attestation is forbidden: verifier session must differ from the committing session.",
        };
      }
    }

    return {
      ok: true,
      exempt: false,
      agentMode,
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
  const restArgs = process.argv.slice(3).filter((arg) => arg !== "--");
  const cliFlags = new Set(restArgs);
  const forPush = cliFlags.has("--for-push");
  const mechanicalOnly = cliFlags.has("--mechanical-only");

  if (subcommand === "hash") {
    const { treeHash } = computeWorkingTreeHash(process.cwd());
    process.stdout.write(`${treeHash}\n`);
  } else if (subcommand === "is-exempt") {
    process.exit(isDocsOrTicketsOnlyChange(process.cwd(), { forPush }) ? 0 : 1);
  } else if (subcommand === "attest") {
    const verdict = readFlagValue(restArgs, "--verdict");
    const summary = readFlagValue(restArgs, "--summary") ?? "";
    const res = attestVerifyReceipt(process.cwd(), { verdict, summary });
    if (!res.ok) {
      process.stderr.write(`✗ ${res.reason}\n`);
      process.exit(1);
    }
    process.stdout.write(
      `✓ Verifier attestation recorded (${res.receipt.verifier.status}, ${res.receipt.treeHash.slice(0, 12)}).\n`,
    );
  } else if (subcommand === "check") {
    const res = checkVerifyReceipt(process.cwd(), {
      forPush,
      mechanicalOnly,
    });
    if (!res.ok) {
      process.stderr.write(`✗ ${res.reason}\n`);
      process.exit(1);
    }
    if (res.exempt) {
      process.stdout.write(`✓ ${res.reason}\n`);
    } else if (res.agentMode) {
      process.stdout.write(
        `✓ Verification receipt v2 and verifier PASS attestation match working tree (${res.receipt.treeHash.slice(0, 12)}).\n`,
      );
    } else {
      process.stdout.write(
        `✓ Mechanical verification receipt v2 matches working tree (${res.receipt.treeHash.slice(0, 12)}).\n`,
      );
    }
  } else {
    process.stderr.write(
      `Unknown subcommand "${subcommand}". Expected check | attest | hash | is-exempt.\n`,
    );
    process.exit(1);
  }
}
