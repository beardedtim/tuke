import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { assertContainedPath, getProofDir } from "./proof-paths.mjs";

const SHA256_RE = /^[0-9a-f]{64}$/u;
const EVIDENCE_ID_RE =
  /^(?:test|e2e|mutant|branch|trace|loki|preview|audit|workflow):[A-Za-z0-9._/#:=+-]+$/u;
const PORTABLE_EVIDENCE_PREFIXES =
  "test:*, e2e:*, trace:*, loki:*, preview:*, audit:*, workflow:*";
const EDIT_ID_RE = /^chg_[0-9a-f]{8,16}$/u;
const EDIT_LABEL_RE = /^Edit [1-9][0-9]*$/u;
const MUTANT_ID_RE = /^M-[0-9]{2,}$/u;
const CHAPTER_ID_RE = /^ch-[a-z0-9-]+$/u;
const CLAIM_ID_RE = /^c-[a-z0-9-]+$/u;
const TRACE_ID_RE = /^[0-9a-f]{32}$/u;
const DIGITS_RE = /^[0-9]+$/u;

const LAYERS = new Set([
  "api-contract",
  "components",
  "widgets",
  "features",
  "service-api",
  "apps/web",
  "e2e",
  "infra",
  "workflows",
  "scripts",
]);
const FAILED_STEPS = new Set([
  "codeCheck",
  "coverage",
  "mutations",
  "e2e",
  "workflows",
  "treeMutation",
]);
const SCORECARD_KEYS = [
  "spec_fidelity",
  "architecture_rules",
  "test_falsifiability",
  "visual_telemetry",
];
const SCORECARD_LABELS = new Set([
  "Spec fidelity",
  "Architecture rules",
  "Test falsifiability",
  "Visual / telemetry",
]);
const SCORECARD_STATUSES = new Set(["PASS", "NOTE", "LOOK", "WAIT", "FAIL"]);
const FINDING_CATEGORIES = new Set([
  "spec",
  "architecture",
  "test_falsifiability",
  "visual",
  "telemetry",
  "receipt",
]);
const ATTENTION_SECTIONS = new Set([
  "claims",
  "code-tour",
  "runtime-proof",
  "audit",
]);
const CLAIM_STATUSES = new Set(["verified", "gap", "needs-you"]);
const MUTANT_STATUSES = new Set([
  "Killed",
  "Survived",
  "NoCoverage",
  "Timeout",
  "CompileError",
  "RuntimeError",
  "Ignored",
]);
const TONES = new Set(["pass", "warn", "fail"]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isIsoDateTime(value) {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function isNonEmptyString(
  value,
  minLen = 1,
  maxLen = Number.POSITIVE_INFINITY,
) {
  return (
    typeof value === "string" &&
    value.length >= minLen &&
    value.length <= maxLen
  );
}

function isSafeRelPath(value) {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    !value.startsWith("/") &&
    !/\.\.(?:\/|$)/u.test(value)
  );
}

function isPct(value) {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 100
  );
}

function checkUnique(arr, label, errors) {
  const seen = new Set();
  for (const item of arr) {
    if (seen.has(item)) {
      errors.push(`${label}: duplicate entry "${item}"`);
    }
    seen.add(item);
  }
  return seen;
}

function validatePortableEvidenceRefs(
  evidenceIds,
  { ownerLabel, unknownSuffix = "", facts, evidenceSet, errors },
) {
  for (const evId of evidenceIds) {
    if (!EVIDENCE_ID_RE.test(evId)) {
      errors.push(`Invalid evidenceId "${evId}" in ${ownerLabel}`);
    } else if (evId.startsWith("mutant:")) {
      errors.push(
        `${ownerLabel} references non-portable evidenceId "${evId}": sequential mutant:M-* IDs can shift across sharded CI runs; cite portable prefixes (${PORTABLE_EVIDENCE_PREFIXES}) instead`,
      );
    } else if (facts && !evidenceSet.has(evId)) {
      errors.push(
        `${ownerLabel} references unknown evidenceId "${evId}"${unknownSuffix}`,
      );
    }
  }
}

export function validateFacts(facts) {
  const errors = [];
  if (!isPlainObject(facts)) {
    return { ok: false, errors: ["facts must be a JSON object"] };
  }
  if (facts.schemaVersion !== 1) {
    errors.push(`facts.schemaVersion must be 1 (got ${facts.schemaVersion})`);
  }
  if (!SHA256_RE.test(facts.treeHash ?? "")) {
    errors.push("facts.treeHash must be a 64-char lowercase hex SHA-256");
  }
  if (!isNonEmptyString(facts.head)) {
    errors.push("facts.head must be a non-empty string");
  }
  if (!isNonEmptyString(facts.branch)) {
    errors.push("facts.branch must be a non-empty string");
  }
  if (facts.baseRef !== null && typeof facts.baseRef !== "string") {
    errors.push("facts.baseRef must be string or null");
  }
  if (!Number.isInteger(facts.fileCount) || facts.fileCount < 0) {
    errors.push("facts.fileCount must be a non-negative integer");
  }
  if (!isIsoDateTime(facts.generatedAt)) {
    errors.push("facts.generatedAt must be an ISO date-time string");
  }
  if (facts.status !== "pass" && facts.status !== "fail") {
    errors.push('facts.status must be "pass" or "fail"');
  }
  if (facts.failedStep !== null && !FAILED_STEPS.has(facts.failedStep)) {
    errors.push(`facts.failedStep "${facts.failedStep}" is invalid`);
  }
  if (facts.status === "pass" && facts.failedStep !== null) {
    errors.push(
      `facts.failedStep must be null when facts.status is "pass" (got "${facts.failedStep}")`,
    );
  }

  if (!Array.isArray(facts.layers)) {
    errors.push("facts.layers must be an array");
  } else {
    for (const layer of facts.layers) {
      if (
        !isPlainObject(layer) ||
        !LAYERS.has(layer.name) ||
        ![1, 2, 3].includes(layer.ring) ||
        !isNonEmptyString(layer.ringLabel) ||
        !Number.isInteger(layer.fileCount) ||
        layer.fileCount < 1
      ) {
        errors.push(
          `facts.layers contains invalid entry: ${JSON.stringify(layer)}`,
        );
      }
    }
  }

  if (!Array.isArray(facts.untouchedLayers)) {
    errors.push("facts.untouchedLayers must be an array");
  } else {
    checkUnique(facts.untouchedLayers, "facts.untouchedLayers", errors);
    for (const name of facts.untouchedLayers) {
      if (!LAYERS.has(name)) {
        errors.push(`facts.untouchedLayers contains unknown layer "${name}"`);
      }
    }
  }

  if (!Array.isArray(facts.edits)) {
    errors.push("facts.edits must be an array");
  } else {
    const editIds = [];
    for (const edit of facts.edits) {
      if (!isPlainObject(edit)) {
        errors.push("facts.edits entries must be objects");
        continue;
      }
      if (!EDIT_ID_RE.test(edit.id ?? "")) {
        errors.push(`facts.edits[].id "${edit.id}" is invalid`);
      }
      editIds.push(edit.id);
      if (!EDIT_LABEL_RE.test(edit.label ?? "")) {
        errors.push(`facts.edits[].label "${edit.label}" must match "Edit N"`);
      }
      if (!isSafeRelPath(edit.file)) {
        errors.push(
          `facts.edits[].file "${edit.file}" must be a safe relative path`,
        );
      }
      if (!LAYERS.has(edit.layer)) {
        errors.push(`facts.edits[].layer "${edit.layer}" is invalid`);
      }
      if (![1, 2, 3].includes(edit.ring)) {
        errors.push(`facts.edits[].ring "${edit.ring}" must be 1, 2, or 3`);
      }
      if (!["added", "modified", "deleted"].includes(edit.changeType)) {
        errors.push(`facts.edits[].changeType "${edit.changeType}" is invalid`);
      }
      if (!Array.isArray(edit.lines) || edit.lines.length < 1) {
        errors.push(`facts.edits[${edit.id}].lines must be a non-empty array`);
      }
      if (
        !Array.isArray(edit.mutantIds) ||
        edit.mutantIds.some((id) => !MUTANT_ID_RE.test(id))
      ) {
        errors.push(
          `facts.edits[${edit.id}].mutantIds contains invalid mutant ID`,
        );
      }
    }
    checkUnique(editIds, "facts.edits[].id", errors);
  }

  if (!Array.isArray(facts.evidenceIndex)) {
    errors.push("facts.evidenceIndex must be an array");
  } else {
    checkUnique(facts.evidenceIndex, "facts.evidenceIndex", errors);
    for (const id of facts.evidenceIndex) {
      if (!EVIDENCE_ID_RE.test(id)) {
        errors.push(`facts.evidenceIndex contains invalid ID "${id}"`);
      }
    }
  }

  if (!isPlainObject(facts.coverage)) {
    errors.push("facts.coverage must be an object");
  } else {
    if (
      !isPct(facts.coverage.statementPct) ||
      !isPct(facts.coverage.branchPct)
    ) {
      errors.push("facts.coverage percentages must be numbers in [0, 100]");
    }
    if (
      !Array.isArray(facts.coverage.uncovered) ||
      !Array.isArray(facts.coverage.reportPaths)
    ) {
      errors.push("facts.coverage.uncovered and reportPaths must be arrays");
    }
  }

  if (!isPlainObject(facts.mutations)) {
    errors.push("facts.mutations must be an object");
  } else {
    if (!isPct(facts.mutations.scorePct)) {
      errors.push("facts.mutations.scorePct must be a number in [0, 100]");
    }
    if (!Array.isArray(facts.mutations.mutants)) {
      errors.push("facts.mutations.mutants must be an array");
    } else {
      for (const m of facts.mutations.mutants) {
        if (
          !isPlainObject(m) ||
          !MUTANT_ID_RE.test(m.id ?? "") ||
          !MUTANT_STATUSES.has(m.status)
        ) {
          errors.push(
            `facts.mutations.mutants contains invalid entry: ${JSON.stringify(m)}`,
          );
        }
      }
    }
  }

  if (facts.visuals !== null) {
    if (
      !isPlainObject(facts.visuals) ||
      !Array.isArray(facts.visuals.captures) ||
      !Array.isArray(facts.visuals.checks)
    ) {
      errors.push("facts.visuals must be null or { captures[], checks[] }");
    } else {
      for (const cap of facts.visuals.captures) {
        if (
          !isPlainObject(cap) ||
          !["desktop", "mobile"].includes(cap.device) ||
          !["light", "dark"].includes(cap.theme) ||
          !isSafeRelPath(cap.artifactPath) ||
          !SHA256_RE.test(cap.sha256 ?? "")
        ) {
          errors.push(
            `facts.visuals.captures contains invalid entry: ${cap?.id}`,
          );
        }
      }
      for (const chk of facts.visuals.checks) {
        if (
          !isPlainObject(chk) ||
          !TONES.has(chk.tone) ||
          !Array.isArray(chk.violations)
        ) {
          errors.push(
            `facts.visuals.checks contains invalid entry: ${chk?.id}`,
          );
        }
      }
    }
  }

  if (facts.telemetry !== null) {
    if (
      !isPlainObject(facts.telemetry) ||
      !Array.isArray(facts.telemetry.traces) ||
      !Array.isArray(facts.telemetry.logs) ||
      !Array.isArray(facts.telemetry.lokiArtifactPaths)
    ) {
      errors.push(
        "facts.telemetry must be null or structured traces/logs object",
      );
    } else {
      for (const tr of facts.telemetry.traces) {
        if (
          !isPlainObject(tr) ||
          !TRACE_ID_RE.test(tr.traceId ?? "") ||
          !isSafeRelPath(tr.artifactPath)
        ) {
          errors.push(
            `facts.telemetry.traces contains invalid entry: ${tr?.traceId}`,
          );
        }
      }
      for (const entry of facts.telemetry.logs) {
        if (!isPlainObject(entry) || !DIGITS_RE.test(entry.timestampNs ?? "")) {
          errors.push("facts.telemetry.logs contains invalid timestampNs");
        }
      }
    }
  }

  if (!Array.isArray(facts.timeline)) {
    errors.push("facts.timeline must be an array");
  }

  if (!isPlainObject(facts.receipt)) {
    errors.push("facts.receipt must be an object");
  }

  return { ok: errors.length === 0, errors };
}

export function validateWalkthrough(walkthrough, facts) {
  const errors = [];
  if (!isPlainObject(walkthrough)) {
    return { ok: false, errors: ["walkthrough must be a JSON object"] };
  }
  if (walkthrough.schemaVersion !== 1) {
    errors.push(
      `walkthrough.schemaVersion must be 1 (got ${walkthrough.schemaVersion})`,
    );
  }
  if (!SHA256_RE.test(walkthrough.treeHash ?? "")) {
    errors.push("walkthrough.treeHash must be a 64-char lowercase hex SHA-256");
  }
  if (!isIsoDateTime(walkthrough.generatedAt)) {
    errors.push("walkthrough.generatedAt must be an ISO date-time string");
  }
  if (
    walkthrough.authorSessionId !== null &&
    typeof walkthrough.authorSessionId !== "string"
  ) {
    errors.push("walkthrough.authorSessionId must be a string or null");
  }
  if (!isNonEmptyString(walkthrough.title, 4, 100)) {
    errors.push("walkthrough.title must be 4..100 characters");
  }
  if (!isNonEmptyString(walkthrough.lead, 10, 360)) {
    errors.push("walkthrough.lead must be 10..360 characters");
  }

  if (!Array.isArray(walkthrough.flow) || walkthrough.flow.length > 8) {
    errors.push("walkthrough.flow must be an array with at most 8 nodes");
  } else {
    for (const node of walkthrough.flow) {
      if (
        !isPlainObject(node) ||
        !isNonEmptyString(node.title, 1, 48) ||
        !isNonEmptyString(node.sub, 1, 48) ||
        !isNonEmptyString(node.note, 1, 80) ||
        !["neutral", "warn"].includes(node.tone)
      ) {
        errors.push(
          `walkthrough.flow contains invalid node: ${JSON.stringify(node)}`,
        );
      }
    }
  }

  const chapterIds = new Set();
  const seenEditIds = new Map();
  if (!Array.isArray(walkthrough.chapters)) {
    errors.push("walkthrough.chapters must be an array");
  } else {
    for (const ch of walkthrough.chapters) {
      if (!isPlainObject(ch)) {
        errors.push("walkthrough.chapters entries must be objects");
        continue;
      }
      if (!CHAPTER_ID_RE.test(ch.id ?? "")) {
        errors.push(`walkthrough.chapters[].id "${ch.id}" is invalid`);
      } else if (chapterIds.has(ch.id)) {
        errors.push(`walkthrough.chapters: duplicate id "${ch.id}"`);
      } else {
        chapterIds.add(ch.id);
      }
      if (!Number.isInteger(ch.order) || ch.order < 1) {
        errors.push(
          `walkthrough.chapters[${ch.id}].order must be integer >= 1`,
        );
      }
      if (!isNonEmptyString(ch.title, 3, 80)) {
        errors.push(`walkthrough.chapters[${ch.id}].title must be 3..80 chars`);
      }
      if (!isNonEmptyString(ch.prose, 10, 500)) {
        errors.push(
          `walkthrough.chapters[${ch.id}].prose must be 10..500 chars`,
        );
      }
      if (!Array.isArray(ch.editIds) || ch.editIds.length < 1) {
        errors.push(`walkthrough.chapters[${ch.id}].editIds must be non-empty`);
      } else {
        for (const editId of ch.editIds) {
          if (!EDIT_ID_RE.test(editId)) {
            errors.push(
              `walkthrough.chapters[${ch.id}] has invalid editId "${editId}"`,
            );
            continue;
          }
          if (seenEditIds.has(editId)) {
            errors.push(
              `Edit "${editId}" is assigned to multiple chapters (${seenEditIds.get(editId)} and ${ch.id})`,
            );
          } else {
            seenEditIds.set(editId, ch.id);
          }
        }
      }
    }
  }

  const evidenceSet = new Set(facts?.evidenceIndex ?? []);
  if (!Array.isArray(walkthrough.claims)) {
    errors.push("walkthrough.claims must be an array");
  } else {
    const claimIds = [];
    for (const claim of walkthrough.claims) {
      if (!isPlainObject(claim)) {
        errors.push("walkthrough.claims entries must be objects");
        continue;
      }
      if (!CLAIM_ID_RE.test(claim.id ?? "")) {
        errors.push(`walkthrough.claims[].id "${claim.id}" is invalid`);
      }
      claimIds.push(claim.id);
      if (!CLAIM_STATUSES.has(claim.status)) {
        errors.push(
          `walkthrough.claims[${claim.id}].status "${claim.status}" is invalid`,
        );
      }
      if (!isNonEmptyString(claim.title, 5, 120)) {
        errors.push(
          `walkthrough.claims[${claim.id}].title must be 5..120 chars`,
        );
      }
      if (!isNonEmptyString(claim.summary, 5, 280)) {
        errors.push(
          `walkthrough.claims[${claim.id}].summary must be 5..280 chars`,
        );
      }
      if (!isNonEmptyString(claim.proofNote, 5, 320)) {
        errors.push(
          `walkthrough.claims[${claim.id}].proofNote must be 5..320 chars`,
        );
      }
      if (!chapterIds.has(claim.chapterId)) {
        errors.push(
          `walkthrough.claims[${claim.id}].chapterId "${claim.chapterId}" does not match any chapter`,
        );
      }
      if (!Array.isArray(claim.evidenceIds) || claim.evidenceIds.length < 1) {
        errors.push(
          `walkthrough.claims[${claim.id}].evidenceIds must be non-empty`,
        );
      } else {
        checkUnique(
          claim.evidenceIds,
          `walkthrough.claims[${claim.id}].evidenceIds`,
          errors,
        );
        validatePortableEvidenceRefs(claim.evidenceIds, {
          ownerLabel: `Claim ${claim.id}`,
          unknownSuffix: " not present in facts.evidenceIndex",
          facts,
          evidenceSet,
          errors,
        });
      }
    }
    checkUnique(claimIds, "walkthrough.claims[].id", errors);
  }

  if (walkthrough.attentionItems !== undefined) {
    if (!Array.isArray(walkthrough.attentionItems)) {
      errors.push("walkthrough.attentionItems must be an array");
    } else {
      for (const item of walkthrough.attentionItems) {
        if (!isPlainObject(item) || !isNonEmptyString(item.text, 5, 240)) {
          errors.push(
            "walkthrough.attentionItems entries require text (5..240 chars)",
          );
          continue;
        }
        if (item.targetChapterId && !chapterIds.has(item.targetChapterId)) {
          errors.push(
            `attentionItem references unknown chapterId "${item.targetChapterId}"`,
          );
        }
        if (
          item.targetSection !== undefined &&
          !ATTENTION_SECTIONS.has(item.targetSection)
        ) {
          errors.push(
            `attentionItem references invalid targetSection "${item.targetSection}"`,
          );
        }
      }
    }
  }

  if (facts) {
    if (walkthrough.treeHash !== facts.treeHash) {
      errors.push(
        `walkthrough.treeHash (${walkthrough.treeHash}) does not match facts.treeHash (${facts.treeHash})`,
      );
    }
    const factEditIds = new Set((facts.edits ?? []).map((e) => e.id));
    for (const id of factEditIds) {
      if (!seenEditIds.has(id)) {
        errors.push(
          `Unexplained edit "${id}" from facts.edits is missing from walkthrough.chapters`,
        );
      }
    }
    for (const id of seenEditIds.keys()) {
      if (!factEditIds.has(id)) {
        errors.push(
          `walkthrough.chapters references unknown editId "${id}" not in facts.edits`,
        );
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

export function validateAttestation(attestation, facts, options = {}) {
  const errors = [];
  if (!isPlainObject(attestation)) {
    return { ok: false, errors: ["attestation must be a JSON object"] };
  }
  if (attestation.schemaVersion !== 1) {
    errors.push(
      `attestation.schemaVersion must be 1 (got ${attestation.schemaVersion})`,
    );
  }
  if (attestation.status !== "PASS" && attestation.status !== "FAIL") {
    errors.push('attestation.status must be "PASS" or "FAIL"');
  }
  if (!SHA256_RE.test(attestation.treeHash ?? "")) {
    errors.push("attestation.treeHash must be a 64-char lowercase hex SHA-256");
  }
  if (!isNonEmptyString(attestation.sessionId)) {
    errors.push("attestation.sessionId must be a non-empty string");
  }
  if (!isIsoDateTime(attestation.attestedAt)) {
    errors.push("attestation.attestedAt must be an ISO date-time string");
  }
  if (!isNonEmptyString(attestation.summary, 10, 400)) {
    errors.push("attestation.summary must be 10..400 characters");
  }

  const evidenceSet = new Set(facts?.evidenceIndex ?? []);
  const seenKeys = new Set();
  let hasScorecardFail = false;
  let hasScorecardWait = false;
  if (
    !Array.isArray(attestation.scorecard) ||
    attestation.scorecard.length !== 4
  ) {
    errors.push("attestation.scorecard must contain exactly 4 entries");
  } else {
    for (const row of attestation.scorecard) {
      if (!isPlainObject(row)) {
        errors.push("attestation.scorecard entries must be objects");
        continue;
      }
      if (!SCORECARD_KEYS.includes(row.key)) {
        errors.push(`attestation.scorecard[].key "${row.key}" is invalid`);
      }
      seenKeys.add(row.key);
      if (!SCORECARD_LABELS.has(row.label)) {
        errors.push(`attestation.scorecard[].label "${row.label}" is invalid`);
      }
      if (!SCORECARD_STATUSES.has(row.status)) {
        errors.push(
          `attestation.scorecard[${row.key}].status "${row.status}" is invalid`,
        );
      }
      if (row.status === "FAIL") hasScorecardFail = true;
      if (row.status === "WAIT") hasScorecardWait = true;
      if (!isNonEmptyString(row.note, 5, 280)) {
        errors.push(
          `attestation.scorecard[${row.key}].note must be 5..280 chars`,
        );
      }
      if (!Array.isArray(row.evidenceIds)) {
        errors.push(
          `attestation.scorecard[${row.key}].evidenceIds must be an array`,
        );
      } else {
        checkUnique(
          row.evidenceIds,
          `attestation.scorecard[${row.key}].evidenceIds`,
          errors,
        );
        validatePortableEvidenceRefs(row.evidenceIds, {
          ownerLabel: `scorecard[${row.key}]`,
          facts,
          evidenceSet,
          errors,
        });
      }
    }
    for (const key of SCORECARD_KEYS) {
      if (!seenKeys.has(key)) {
        errors.push(`attestation.scorecard is missing required key "${key}"`);
      }
    }
  }

  if (!Array.isArray(attestation.blockingFindings)) {
    errors.push("attestation.blockingFindings must be an array");
  } else {
    for (const finding of attestation.blockingFindings) {
      if (
        !isPlainObject(finding) ||
        !isNonEmptyString(finding.location) ||
        !FINDING_CATEGORIES.has(finding.category) ||
        !isNonEmptyString(finding.summary, 5, 400) ||
        !isNonEmptyString(finding.requiredEvidence, 5, 240)
      ) {
        errors.push(
          `attestation.blockingFindings contains invalid entry: ${JSON.stringify(finding)}`,
        );
      }
    }
  }

  if (!Array.isArray(attestation.nonBlockingNotes)) {
    errors.push("attestation.nonBlockingNotes must be an array");
  } else {
    for (const note of attestation.nonBlockingNotes) {
      if (
        !isPlainObject(note) ||
        (note.location !== null && typeof note.location !== "string") ||
        !isNonEmptyString(note.summary, 5, 320)
      ) {
        errors.push("attestation.nonBlockingNotes contains invalid entry");
      }
    }
  }

  if (attestation.status === "PASS") {
    if (
      Array.isArray(attestation.blockingFindings) &&
      attestation.blockingFindings.length > 0
    ) {
      errors.push(
        'attestation.status "PASS" forbids non-empty blockingFindings',
      );
    }
    if (hasScorecardFail) {
      errors.push(
        'attestation.status "PASS" forbids scorecard items with status "FAIL"',
      );
    }
    if (hasScorecardWait) {
      errors.push(
        'attestation.status "PASS" forbids scorecard items with status "WAIT"',
      );
    }
  }

  if (facts) {
    if (attestation.treeHash !== facts.treeHash) {
      errors.push(
        `attestation.treeHash (${attestation.treeHash}) does not match facts.treeHash (${facts.treeHash})`,
      );
    }
    if (
      facts.runnerSessionId &&
      attestation.sessionId === facts.runnerSessionId
    ) {
      errors.push(
        "Self-attestation forbidden: attestation.sessionId must differ from facts.runnerSessionId",
      );
    }
  }

  if (
    options.committerSessionId &&
    attestation.sessionId === options.committerSessionId
  ) {
    errors.push(
      "Self-attestation forbidden: attestation.sessionId must differ from committerSessionId",
    );
  }

  return { ok: errors.length === 0, errors };
}

function validateBundleArtifacts(facts, bundleDir, errors) {
  const captures = facts?.visuals?.captures ?? [];
  for (const cap of captures) {
    try {
      const absFile = assertContainedPath(
        bundleDir,
        join(bundleDir, cap.artifactPath),
      );
      if (!existsSync(absFile)) {
        errors.push(`Missing screenshot artifact: ${cap.artifactPath}`);
        continue;
      }
      const actualSha = createHash("sha256")
        .update(readFileSync(absFile))
        .digest("hex");
      if (actualSha !== cap.sha256) {
        errors.push(
          `SHA-256 mismatch for ${cap.artifactPath} (expected ${cap.sha256}, got ${actualSha})`,
        );
      }
    } catch (err) {
      errors.push(err.message);
    }
  }
  const traces = facts?.telemetry?.traces ?? [];
  for (const tr of traces) {
    try {
      const absFile = assertContainedPath(
        bundleDir,
        join(bundleDir, tr.artifactPath),
      );
      if (!existsSync(absFile)) {
        errors.push(`Missing trace artifact: ${tr.artifactPath}`);
      }
    } catch (err) {
      errors.push(err.message);
    }
  }
}

export function deriveProofVerdict({
  facts,
  walkthrough = null,
  attestation = null,
  receipt = null,
  bundleDir = null,
  committerSessionId = null,
}) {
  const errors = [];
  const warnings = [];

  const factsRes = validateFacts(facts);
  errors.push(...factsRes.errors);

  if (receipt && receipt.schemaVersion === 2 && facts) {
    if (receipt.treeHash !== facts.treeHash) {
      errors.push(
        `receipt.treeHash (${receipt.treeHash}) does not match facts.treeHash (${facts.treeHash})`,
      );
    }
    if (receipt.verifier && attestation) {
      for (const field of [
        "status",
        "treeHash",
        "sessionId",
        "summary",
        "attestedAt",
      ]) {
        if (receipt.verifier[field] !== attestation[field]) {
          errors.push(
            `receipt.verifier.${field} does not match attestation.${field}`,
          );
        }
      }
    }
  }

  if (facts?.status !== "pass") {
    errors.push(
      `Mechanical verification failed at step: ${facts?.failedStep ?? "unknown"}`,
    );
  }

  if (!walkthrough) {
    errors.push("walkthrough.json is missing");
  } else {
    const wtRes = validateWalkthrough(walkthrough, facts);
    errors.push(...wtRes.errors);
  }

  if (!attestation) {
    errors.push("attestation.json is missing");
  } else {
    const attRes = validateAttestation(attestation, facts, {
      committerSessionId,
    });
    errors.push(...attRes.errors);
    if (attestation.status === "FAIL") {
      errors.push("Verifier attestation status is FAIL");
    }
    for (const row of attestation.scorecard ?? []) {
      if (row.status === "WAIT") {
        errors.push(`Scorecard "${row.label}" is still WAIT (pending review)`);
      }
    }
  }

  if (bundleDir && facts) {
    validateBundleArtifacts(facts, bundleDir, errors);
  }

  if (errors.length > 0) {
    return {
      verdict: "BLOCKED",
      tone: "fail",
      reasons: errors,
      errors,
      warnings,
    };
  }

  if ((facts.mutations?.undetected ?? 0) > 0) {
    warnings.push(
      `${facts.mutations.undetected} surviving/undetected mutant(s)`,
    );
  }
  for (const claim of walkthrough.claims ?? []) {
    if (claim.status === "gap" || claim.status === "needs-you") {
      warnings.push(`Claim "${claim.title}" is marked ${claim.status}`);
    }
  }
  for (const row of attestation.scorecard ?? []) {
    if (row.status === "NOTE" || row.status === "LOOK") {
      warnings.push(`Scorecard "${row.label}" is marked ${row.status}`);
    }
  }
  for (const chk of facts.visuals?.checks ?? []) {
    if (chk.tone === "warn") {
      warnings.push(`Visual check "${chk.name}" needs review`);
    }
  }

  if (warnings.length > 0) {
    return {
      verdict: "NEEDS REVIEW",
      tone: "warn",
      reasons: warnings,
      errors,
      warnings,
    };
  }

  return {
    verdict: "PASS",
    tone: "pass",
    reasons: [
      "All mechanical gates passed, 100% of edits explained, zero surviving mutants, and separate-session verifier attested PASS.",
    ],
    errors,
    warnings,
  };
}

export function validateProofBundleDir(bundleDir, options = {}) {
  const resolvedDir = resolve(bundleDir);
  const readOptionalJson = (name) => {
    const full = join(resolvedDir, name);
    return existsSync(full) ? JSON.parse(readFileSync(full, "utf8")) : null;
  };
  const facts = readOptionalJson("facts.json");
  if (!facts) {
    return {
      verdict: "BLOCKED",
      tone: "fail",
      reasons: [`Missing facts.json in ${resolvedDir}`],
      errors: [`Missing facts.json in ${resolvedDir}`],
      warnings: [],
    };
  }
  const walkthrough = readOptionalJson("walkthrough.json");
  const attestation = readOptionalJson("attestation.json");
  const receipt = options.receipt ?? null;
  return deriveProofVerdict({
    facts,
    walkthrough,
    attestation,
    receipt,
    bundleDir: resolvedDir,
    committerSessionId: options.committerSessionId ?? null,
  });
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  const target = process.argv[2];
  if (!target) {
    process.stderr.write(
      "Usage: node scripts/proof-validate.mjs <treeHash|dir>\n",
    );
    process.exit(1);
  }
  const bundleDir = existsSync(target)
    ? resolve(target)
    : getProofDir(process.cwd(), target);
  const receiptPath = resolve(process.cwd(), ".cache/verify-receipt.json");
  const receipt = existsSync(receiptPath)
    ? JSON.parse(readFileSync(receiptPath, "utf8"))
    : null;
  const result = validateProofBundleDir(bundleDir, { receipt });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (result.verdict === "BLOCKED") {
    process.exit(1);
  }
}
