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
import {
  isFastPathDocOrTicketPath,
  isProofEnvelopePath,
  syncTrackedProofEnvelope,
} from "./factory-guardrails.mjs";
import { getProofDir } from "./proof-paths.mjs";
import { renderProofBundle } from "./proof-render.mjs";
import { validateAttestation, validateWalkthrough } from "./proof-validate.mjs";

const RECEIPT_REL_PATH = ".cache/verify-receipt.json";
const RECEIPT_SCHEMA_VERSION = 2;

export function resolveAgentSessionId(env = process.env) {
  const raw = env.OPENCODE_SESSION_ID ?? env.ANTIGRAVITY_CONVERSATION_ID ?? "";
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  return trimmed.length > 0 ? trimmed : null;
}

export function isAgentSession(env = process.env) {
  return (
    env.TUKE_AGENT_SESSION === "1" ||
    env.ANTIGRAVITY_AGENT === "1" ||
    Boolean(resolveAgentSessionId(env))
  );
}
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
    return dirty.length > 0 && dirty.every(isFastPathDocOrTicketPath);
  }

  if (!dirty.every(isFastPathDocOrTicketPath)) {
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
  return ahead.length > 0 && ahead.every(isFastPathDocOrTicketPath);
}

/**
 * Computes a deterministic SHA-256 fingerprint of all tracked and untracked
 * non-ignored code/config/infra/governed-law files by content (invariant to
 * `git add` staging, `.proof/` exports, and non-governed `.docs/` or `.tickets/` edits).
 */
export function computeWorkingTreeHash(rootDir = process.cwd()) {
  const head = getHeadOid(rootDir);
  const paths = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: rootDir, encoding: "utf8" },
  )
    .split("\0")
    .filter(
      (p) =>
        Boolean(p) && !isFastPathDocOrTicketPath(p) && !isProofEnvelopePath(p),
    );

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

export function createDefaultVerifySteps() {
  return {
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

  const defaultSteps = createDefaultVerifySteps();

  const walkthroughRelPath = `.verification/${snapshot.treeHash}/walkthrough.json`;
  const hasWalkthroughOnDisk = existsSync(resolve(rootDir, walkthroughRelPath));

  const proof =
    metadata.proof || existingVerifier?.attestationPath || hasWalkthroughOnDisk
      ? {
          ...(metadata.proof ?? {}),
          ...(hasWalkthroughOnDisk
            ? { walkthroughPath: walkthroughRelPath }
            : {}),
          ...(existingVerifier?.attestationPath
            ? { attestationPath: existingVerifier.attestationPath }
            : {}),
        }
      : undefined;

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
        : resolveAgentSessionId(),
    steps: metadata.steps ?? defaultSteps,
    ...(proof ? { proof } : {}),
    verifier: existingVerifier,
  };
  writeFileSync(receiptPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return payload;
}

export function attestVerifyReceipt(rootDir = process.cwd(), options = {}) {
  const rawSessionId =
    options.sessionId !== undefined
      ? options.sessionId
      : resolveAgentSessionId();
  const sessionId = typeof rawSessionId === "string" ? rawSessionId.trim() : "";
  if (!sessionId) {
    return {
      ok: false,
      reason:
        "OPENCODE_SESSION_ID or ANTIGRAVITY_CONVERSATION_ID must be set to record a verifier attestation.",
    };
  }

  const hasAttestationObject = options.attestation !== undefined;
  const hasAttestationPath = options.attestationPath !== undefined;
  const hasAttestationInput = hasAttestationObject || hasAttestationPath;
  let structuredAttestation = null;

  if (hasAttestationPath) {
    if (
      typeof options.attestationPath !== "string" ||
      !options.attestationPath.trim()
    ) {
      return {
        ok: false,
        reason:
          "Flag --attestation requires a non-empty file path or '-' for stdin.",
      };
    }
    try {
      const rawJson =
        options.attestationPath === "-"
          ? readFileSync(0, "utf8")
          : readFileSync(resolve(rootDir, options.attestationPath), "utf8");
      structuredAttestation = JSON.parse(rawJson);
    } catch (err) {
      return {
        ok: false,
        reason: `Could not read attestation JSON (${err.message}).`,
      };
    }
  } else if (hasAttestationObject) {
    structuredAttestation = options.attestation;
  }

  if (
    hasAttestationInput &&
    (!structuredAttestation ||
      typeof structuredAttestation !== "object" ||
      Array.isArray(structuredAttestation))
  ) {
    return {
      ok: false,
      reason: "Invalid attestation.json: expected a JSON object.",
    };
  }

  const rawVerdict = String(options.verdict ?? "")
    .trim()
    .toUpperCase();
  if (!hasAttestationInput) {
    if (rawVerdict !== "PASS" && rawVerdict !== "FAIL") {
      return {
        ok: false,
        reason: `Invalid --verdict "${options.verdict ?? ""}". Expected PASS or FAIL.`,
      };
    }
  } else if (rawVerdict && rawVerdict !== "PASS" && rawVerdict !== "FAIL") {
    return {
      ok: false,
      reason: `Invalid --verdict "${options.verdict ?? ""}". Expected PASS or FAIL.`,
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

    if (saved.runnerSessionId && sessionId === saved.runnerSessionId) {
      return {
        ok: false,
        reason:
          "Self-attestation is forbidden: verifier session must differ from runnerSessionId.",
      };
    }

    if (hasAttestationInput) {
      if (structuredAttestation.sessionId !== sessionId) {
        return {
          ok: false,
          reason: `attestation.sessionId ("${structuredAttestation.sessionId ?? ""}") must match active agent session ID ("${sessionId}").`,
        };
      }
      if (rawVerdict && structuredAttestation.status !== rawVerdict) {
        return {
          ok: false,
          reason: `Conflicting verdict: --verdict "${rawVerdict}" does not match attestation.status "${structuredAttestation.status}".`,
        };
      }
      if (structuredAttestation.treeHash !== current.treeHash) {
        return {
          ok: false,
          reason: `attestation.treeHash ("${structuredAttestation.treeHash ?? ""}") does not match current working tree (${current.treeHash}).`,
        };
      }

      const proofDir = getProofDir(rootDir, current.treeHash);
      const declaredFactsRel = saved.proof?.factsPath;
      const factsPath = declaredFactsRel
        ? resolve(rootDir, declaredFactsRel)
        : resolve(proofDir, "facts.json");
      let facts = null;
      if (existsSync(factsPath)) {
        facts = JSON.parse(readFileSync(factsPath, "utf8"));
      } else if (declaredFactsRel) {
        return {
          ok: false,
          reason: `Missing facts.json declared at "${declaredFactsRel}"; re-run \`task verify\` before attesting.`,
        };
      }
      const validation = validateAttestation(structuredAttestation, facts);
      if (!validation.ok) {
        return {
          ok: false,
          reason: `Invalid attestation.json: ${validation.errors.join("; ")}`,
        };
      }

      const isPassAttestation = structuredAttestation.status === "PASS";
      const walkthroughAbsPath = resolve(proofDir, "walkthrough.json");
      const walkthroughRelPath = `.verification/${current.treeHash}/walkthrough.json`;
      let hasWalkthrough = false;
      if (existsSync(walkthroughAbsPath)) {
        let parsedWalkthrough;
        let parseFailed = false;
        try {
          parsedWalkthrough = JSON.parse(
            readFileSync(walkthroughAbsPath, "utf8"),
          );
        } catch (err) {
          parseFailed = true;
          if (isPassAttestation) {
            return {
              ok: false,
              reason: `Could not parse walkthrough.json (${err.message}).`,
            };
          }
        }
        if (!parseFailed) {
          const wtValidation = validateWalkthrough(parsedWalkthrough, facts);
          if (!wtValidation.ok) {
            if (isPassAttestation) {
              return {
                ok: false,
                reason: `Invalid walkthrough.json: ${wtValidation.errors.join("; ")}`,
              };
            }
          } else {
            hasWalkthrough = true;
          }
        }
      }

      mkdirSync(proofDir, { recursive: true });
      const attestationAbsPath = resolve(proofDir, "attestation.json");
      const attestationRelPath = `.verification/${current.treeHash}/attestation.json`;
      writeFileSync(
        attestationAbsPath,
        `${JSON.stringify(structuredAttestation, null, 2)}\n`,
        "utf8",
      );

      const nextProof = { ...(saved.proof ?? {}) };
      if (hasWalkthrough) {
        nextProof.walkthroughPath = walkthroughRelPath;
      } else {
        delete nextProof.walkthroughPath;
      }
      nextProof.attestationPath = attestationRelPath;
      if (facts) {
        nextProof.dashboardPath =
          saved.proof?.dashboardPath ??
          `.verification/${current.treeHash}/index.html`;
      }

      const updated = {
        ...saved,
        proof: nextProof,
        verifier: {
          status: structuredAttestation.status,
          treeHash: current.treeHash,
          sessionId,
          summary: structuredAttestation.summary,
          attestedAt: structuredAttestation.attestedAt,
          attestationPath: attestationRelPath,
        },
      };
      writeFileSync(
        receiptPath,
        `${JSON.stringify(updated, null, 2)}\n`,
        "utf8",
      );

      let renderedDashboard = null;
      if (facts) {
        renderedDashboard = renderProofBundle(rootDir, current.treeHash, {
          receipt: updated,
        });
      }

      if (isPassAttestation && hasWalkthrough) {
        syncTrackedProofEnvelope(rootDir, current.treeHash);
      }

      return {
        ok: true,
        receipt: updated,
        attestationPath: attestationAbsPath,
        attestationRelPath,
        ...(renderedDashboard
          ? {
              dashboardPath: renderedDashboard.htmlPath,
              dashboardRelPath: renderedDashboard.htmlRelPath,
              dashboardVerdict: renderedDashboard.verdict,
            }
          : {}),
      };
    }

    const summary = String(options.summary ?? "").trim();
    const cleanedProof = saved.proof ? { ...saved.proof } : undefined;
    if (cleanedProof && "attestationPath" in cleanedProof) {
      delete cleanedProof.attestationPath;
    }
    const updated = {
      ...saved,
      ...(cleanedProof && Object.keys(cleanedProof).length > 0
        ? { proof: cleanedProof }
        : {}),
      verifier: {
        status: rawVerdict,
        treeHash: current.treeHash,
        sessionId,
        summary,
        attestedAt: new Date().toISOString(),
      },
    };
    if (!cleanedProof || Object.keys(cleanedProof).length === 0) {
      delete updated.proof;
    }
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
        : resolveAgentSessionId();
    const committerSessionId =
      typeof rawCommitter === "string" && rawCommitter.trim()
        ? rawCommitter.trim()
        : null;

    const agentMode =
      !options.mechanicalOnly &&
      (options.agentMode === true ||
        (process.env.CI !== "true" &&
          (isAgentSession() || Boolean(committerSessionId))));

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
            "Verifier attestation is missing sessionId. Re-run the `verifier` subagent so it attests with `OPENCODE_SESSION_ID` or `ANTIGRAVITY_CONVERSATION_ID`.",
        };
      }
      if (committerSessionId && verifierSessionId === committerSessionId) {
        return {
          ok: false,
          reason:
            "Self-attestation is forbidden: verifier session must differ from the committing session.",
        };
      }

      if (saved.proof?.factsPath) {
        const factsAbsPath = resolve(rootDir, saved.proof.factsPath);
        if (!existsSync(factsAbsPath)) {
          return {
            ok: false,
            reason: `Missing facts.json declared at "${saved.proof.factsPath}". Re-run \`task verify\`.`,
          };
        }
        const facts = JSON.parse(readFileSync(factsAbsPath, "utf8"));
        const walkthroughRelPath =
          saved.proof.walkthroughPath ??
          `.verification/${current.treeHash}/walkthrough.json`;
        const walkthroughAbsPath = resolve(rootDir, walkthroughRelPath);
        if (!existsSync(walkthroughAbsPath)) {
          return {
            ok: false,
            reason: `Missing Change Proof walkthrough at "${walkthroughRelPath}". Author walkthrough.json covering 100% of facts.edits[] and run \`pnpm proof:render\`.`,
          };
        }
        const walkthrough = JSON.parse(
          readFileSync(walkthroughAbsPath, "utf8"),
        );
        const wtRes = validateWalkthrough(walkthrough, facts);
        if (!wtRes.ok) {
          return {
            ok: false,
            reason: `Invalid Change Proof walkthrough (${walkthroughRelPath}): ${wtRes.errors.join("; ")}`,
          };
        }

        if (verifier.attestationPath) {
          const trackedWtAbs = resolve(rootDir, ".proof/walkthrough.json");
          const trackedAttAbs = resolve(rootDir, ".proof/attestation.json");
          if (!existsSync(trackedWtAbs) || !existsSync(trackedAttAbs)) {
            return {
              ok: false,
              reason:
                "Missing tracked Change Proof envelope (.proof/walkthrough.json or .proof/attestation.json). Run `pnpm proof:export` and stage `.proof/`.",
            };
          }
          const trackedWt = JSON.parse(readFileSync(trackedWtAbs, "utf8"));
          const trackedAtt = JSON.parse(readFileSync(trackedAttAbs, "utf8"));
          if (
            trackedWt?.treeHash !== current.treeHash ||
            trackedAtt?.treeHash !== current.treeHash
          ) {
            return {
              ok: false,
              reason:
                "Tracked .proof/ envelope treeHash does not match current working tree. Run `pnpm proof:export`.",
            };
          }
        }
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
    const attestationPath = readFlagValue(restArgs, "--attestation");
    const res = attestVerifyReceipt(process.cwd(), {
      verdict,
      summary,
      attestationPath,
    });
    if (!res.ok) {
      process.stderr.write(`✗ ${res.reason}\n`);
      process.exit(1);
    }
    const extraParts = [];
    if (res.attestationRelPath) {
      extraParts.push(`saved ${res.attestationRelPath}`);
    }
    if (res.dashboardVerdict) {
      extraParts.push(`dashboard: ${res.dashboardVerdict}`);
    }
    const extra = extraParts.length > 0 ? `, ${extraParts.join(", ")}` : "";
    process.stdout.write(
      `✓ Verifier attestation recorded (${res.receipt.verifier.status}, ${res.receipt.treeHash.slice(0, 12)}${extra}).\n`,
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
