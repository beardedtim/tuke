import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { evaluateMutationReport } from "./check-diff-mutations.mjs";
import { isProofEnvelopePath } from "./factory-guardrails.mjs";
import {
  assertContainedPath,
  getProofArtifactsDir,
  getProofDir,
  getVerificationRootDir,
  sanitizeProofSlug,
} from "./proof-paths.mjs";
import {
  computeWorkingTreeHash,
  isDocsOrTicketsPath,
  resolveAgentSessionId,
} from "./verify-receipt.mjs";

const CANONICAL_LAYERS = [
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
];

const DEFAULT_MIN_STATEMENT_PCT = 90;
const DEFAULT_MIN_BRANCH_PCT = 80;
const DEFAULT_MIN_MUTATION_PCT = 80;

function isTestPath(relPath) {
  return /\.(?:test|spec)\.[cm]?tsx?$/u.test(relPath);
}

export function classifyLayerAndRing(relPath, isNewFile = false) {
  const norm = relPath.replaceAll("\\", "/").replace(/^\.\//u, "");
  if (isDocsOrTicketsPath(norm) || isProofEnvelopePath(norm)) {
    return null;
  }

  let layer = "scripts";
  let ring = 3;
  let ringLabel = "Ring 3 (shared tooling/config)";

  if (norm.startsWith("apps/web/e2e/")) {
    layer = "e2e";
    ring = 1;
    ringLabel = isNewFile ? "Ring 1 (new E2E test)" : "Ring 1 (E2E suite)";
  } else if (norm.startsWith("packages/api-contract/")) {
    layer = "api-contract";
    if (isNewFile || isTestPath(norm)) {
      ring = 1;
      ringLabel = "Ring 1 (new/test)";
    } else {
      ring = 2;
      ringLabel = "Ring 2 (existing contract)";
    }
  } else if (norm.startsWith("services/api/")) {
    layer = "service-api";
    if (isNewFile || isTestPath(norm)) {
      ring = 1;
      ringLabel = "Ring 1 (new/test)";
    } else {
      ring = 2;
      ringLabel = "Ring 2 (existing service)";
    }
  } else if (norm.startsWith("packages/features/")) {
    layer = "features";
    if (isNewFile || isTestPath(norm)) {
      ring = 1;
      ringLabel = "Ring 1 (new UI state/test)";
    } else {
      ring = 2;
      ringLabel = "Ring 2 (existing feature)";
    }
  } else if (norm.startsWith("packages/components/")) {
    layer = "components";
    ring = 3;
    ringLabel = "Ring 3 (shared UI primitive)";
  } else if (norm.startsWith("packages/widgets/")) {
    layer = "widgets";
    ring = 3;
    ringLabel = "Ring 3 (shared widget)";
  } else if (norm.startsWith("apps/web/")) {
    layer = "apps/web";
    ring = isTestPath(norm) ? 1 : 3;
    ringLabel = isTestPath(norm)
      ? "Ring 1 (app test)"
      : "Ring 3 (shared app shell)";
  } else if (
    norm.startsWith("infra/") ||
    /^compose\.[^/]+\.ya?ml$/u.test(norm)
  ) {
    layer = "infra";
    ring = 3;
    ringLabel = "Ring 3 (infrastructure)";
  } else if (norm.startsWith(".github/")) {
    layer = "workflows";
    ring = 3;
    ringLabel = "Ring 3 (CI workflow)";
  } else if (norm.startsWith("scripts/")) {
    layer = "scripts";
    ring = isTestPath(norm) ? 1 : 3;
    ringLabel = isTestPath(norm)
      ? "Ring 1 (script test)"
      : "Ring 3 (verification tooling)";
  }

  return { layer, ring, ringLabel };
}

function buildEditId(file, oldStart, newStart, bodyLines) {
  const hash = createHash("sha256")
    .update(`${file}:${oldStart}:${newStart}\n${bodyLines.join("\n")}`)
    .digest("hex")
    .slice(0, 12);
  return `chg_${hash}`;
}

function buildCoveredLineMap(coverageByAbsPath) {
  const byAbs = new Map();
  for (const [absPath, fileCov] of Object.entries(coverageByAbsPath ?? {})) {
    const lineStatus = new Map();
    for (const [stmtId, loc] of Object.entries(fileCov?.statementMap ?? {})) {
      const start = loc?.start?.line;
      const end = loc?.end?.line ?? start;
      if (typeof start !== "number") continue;
      const hits = fileCov?.s?.[stmtId] ?? 0;
      const isHit = hits > 0;
      const finalLine = typeof end === "number" && end >= start ? end : start;
      for (let ln = start; ln <= finalLine; ln++) {
        const prev = lineStatus.get(ln);
        lineStatus.set(ln, prev === true ? true : isHit);
      }
    }
    byAbs.set(resolve(absPath), lineStatus);
  }
  return byAbs;
}

export function parseUnifiedDiffEdits(diffText, options = {}) {
  const rootDir = options.rootDir ?? process.cwd();
  const coverageLineMap = buildCoveredLineMap(options.coverageByAbsPath);
  const rawEdits = [];
  const fileModes = new Map();

  let currentFile = null;
  let oldFile = null;
  let currentEdit = null;
  let oldCursor = 0;
  let newCursor = 0;

  const flushEdit = () => {
    if (!currentEdit || currentEdit.lines.length === 0) {
      currentEdit = null;
      return;
    }
    const mode = fileModes.get(currentEdit.file) ?? "modified";
    currentEdit.changeType = mode;
    rawEdits.push(currentEdit);
    currentEdit = null;
  };

  for (const rawLine of String(diffText ?? "").split(/\r?\n/u)) {
    if (rawLine.startsWith("diff --git ")) {
      flushEdit();
      currentFile = null;
      oldFile = null;
      continue;
    }
    if (rawLine.startsWith("new file mode ")) {
      if (currentFile) fileModes.set(currentFile, "added");
      continue;
    }
    if (rawLine.startsWith("deleted file mode ")) {
      if (currentFile) fileModes.set(currentFile, "deleted");
      continue;
    }
    if (rawLine.startsWith("--- ")) {
      oldFile = rawLine.slice(4).trim();
      continue;
    }
    if (rawLine.startsWith("+++ ")) {
      const target = rawLine.slice(4).trim();
      if (target === "/dev/null") {
        currentFile = oldFile?.startsWith("a/")
          ? oldFile.slice(2)
          : (oldFile ?? null);
        if (currentFile) fileModes.set(currentFile, "deleted");
      } else {
        currentFile = target.startsWith("b/") ? target.slice(2) : target;
        if (oldFile === "/dev/null") {
          fileModes.set(currentFile, "added");
        } else if (!fileModes.has(currentFile)) {
          fileModes.set(currentFile, "modified");
        }
      }
      continue;
    }
    if (rawLine.startsWith("@@ ")) {
      flushEdit();
      if (!currentFile || isDocsOrTicketsPath(currentFile)) continue;
      const match =
        /^@@\s+-(?<oldStart>\d+)(?:,(?<oldCount>\d+))?\s+\+(?<newStart>\d+)(?:,(?<newCount>\d+))?\s+@@/u.exec(
          rawLine,
        );
      if (!match?.groups?.oldStart || !match?.groups?.newStart) continue;
      const oldStart = Number(match.groups.oldStart);
      const oldCount =
        match.groups.oldCount === undefined ? 1 : Number(match.groups.oldCount);
      const newStart = Number(match.groups.newStart);
      const newCount =
        match.groups.newCount === undefined ? 1 : Number(match.groups.newCount);
      oldCursor = oldStart;
      newCursor = newStart;
      const isNew = fileModes.get(currentFile) === "added";
      const cls = classifyLayerAndRing(currentFile, isNew);
      if (!cls) continue;
      currentEdit = {
        file: currentFile.replaceAll("\\", "/"),
        layer: cls.layer,
        ring: cls.ring,
        ringLabel: cls.ringLabel,
        changeType: isNew ? "added" : "modified",
        oldStart,
        oldCount,
        newStart,
        newCount,
        lines: [],
        mutantIds: [],
      };
      continue;
    }
    if (!currentEdit) continue;
    if (rawLine.startsWith("\\ No newline")) continue;

    const absPath = resolve(rootDir, currentEdit.file);
    const fileCovLines = coverageLineMap.get(absPath);

    if (rawLine.startsWith("+")) {
      const lineNum = Math.max(1, newCursor);
      currentEdit.lines.push({
        ln: lineNum,
        oldLn: null,
        newLn: lineNum,
        type: "add",
        code: rawLine,
        covered: fileCovLines?.has(lineNum) ? fileCovLines.get(lineNum) : null,
      });
      newCursor++;
    } else if (rawLine.startsWith("-")) {
      const lineNum = Math.max(1, oldCursor);
      currentEdit.lines.push({
        ln: lineNum,
        oldLn: lineNum,
        newLn: null,
        type: "del",
        code: rawLine,
        covered: null,
      });
      oldCursor++;
    } else if (rawLine.startsWith(" ")) {
      const lineNum = Math.max(1, newCursor);
      currentEdit.lines.push({
        ln: lineNum,
        oldLn: Math.max(1, oldCursor),
        newLn: lineNum,
        type: "ctx",
        code: rawLine,
        covered: null,
      });
      oldCursor++;
      newCursor++;
    }
  }
  flushEdit();

  return rawEdits.map((edit, idx) => ({
    id: buildEditId(
      edit.file,
      edit.oldStart,
      edit.newStart,
      edit.lines.map((l) => l.code),
    ),
    label: `Edit ${idx + 1}`,
    file: edit.file,
    layer: edit.layer,
    ring: edit.ring,
    changeType: edit.changeType,
    oldStart: edit.oldStart,
    oldCount: edit.oldCount,
    newStart: edit.newStart,
    newCount: edit.newCount,
    lines: edit.lines,
    mutantIds: [],
  }));
}

function appendUntrackedEdits(rootDir, existingEdits, coverageByAbsPath) {
  let untracked = [];
  try {
    untracked = execFileSync(
      "git",
      ["ls-files", "-z", "--others", "--exclude-standard"],
      { cwd: rootDir, encoding: "utf8" },
    )
      .split("\0")
      .filter(
        (p) => Boolean(p) && !isDocsOrTicketsPath(p) && !isProofEnvelopePath(p),
      )
      .sort();
  } catch {
    return existingEdits;
  }

  const knownFiles = new Set(existingEdits.map((e) => e.file));
  const covLineMap = buildCoveredLineMap(coverageByAbsPath);
  const combined = [...existingEdits];

  for (const relPath of untracked) {
    const norm = relPath.replaceAll("\\", "/");
    if (knownFiles.has(norm)) continue;
    const cls = classifyLayerAndRing(norm, true);
    if (!cls) continue;
    const absPath = resolve(rootDir, norm);
    if (!existsSync(absPath)) continue;
    const raw = readFileSync(absPath, "utf8");
    const splitLines = raw.split(/\r?\n/u);
    if (splitLines.length > 0 && splitLines[splitLines.length - 1] === "") {
      splitLines.pop();
    }
    if (splitLines.length === 0) continue;
    const maxPreviewLines = Math.min(splitLines.length, 200);
    const fileCovLines = covLineMap.get(absPath);
    const lines = splitLines.slice(0, maxPreviewLines).map((text, i) => {
      const ln = i + 1;
      return {
        ln,
        oldLn: null,
        newLn: ln,
        type: "add",
        code: `+${text}`,
        covered: fileCovLines?.has(ln) ? fileCovLines.get(ln) : null,
      };
    });
    const bodyLines = lines.map((l) => l.code);
    combined.push({
      id: buildEditId(norm, 0, 1, bodyLines),
      label: `Edit ${combined.length + 1}`,
      file: norm,
      layer: cls.layer,
      ring: cls.ring,
      changeType: "added",
      oldStart: 0,
      oldCount: 0,
      newStart: 1,
      newCount: splitLines.length,
      lines,
      mutantIds: [],
    });
  }

  return combined;
}

export function buildLayersSummary(edits, untrackedFallbackPaths = []) {
  const filesByLayer = new Map();
  const highestRingByLayer = new Map();

  for (const edit of edits) {
    let files = filesByLayer.get(edit.layer);
    if (!files) {
      files = new Set();
      filesByLayer.set(edit.layer, files);
    }
    files.add(edit.file);
    const prevRing = highestRingByLayer.get(edit.layer) ?? 0;
    if (edit.ring > prevRing) {
      highestRingByLayer.set(edit.layer, edit.ring);
    }
  }

  for (const relPath of untrackedFallbackPaths) {
    const cls = classifyLayerAndRing(relPath, false);
    if (!cls) continue;
    let files = filesByLayer.get(cls.layer);
    if (!files) {
      files = new Set();
      filesByLayer.set(cls.layer, files);
    }
    files.add(relPath);
    const prevRing = highestRingByLayer.get(cls.layer) ?? 0;
    if (cls.ring > prevRing) {
      highestRingByLayer.set(cls.layer, cls.ring);
    }
  }

  const ringLabels = {
    1: "Ring 1 (new/isolated)",
    2: "Ring 2 (existing)",
    3: "Ring 3 (shared shell/tooling)",
  };

  const layers = [];
  const untouchedLayers = [];
  for (const layerName of CANONICAL_LAYERS) {
    const files = filesByLayer.get(layerName);
    if (!files || files.size === 0) {
      untouchedLayers.push(layerName);
      continue;
    }
    const ring = highestRingByLayer.get(layerName) ?? 3;
    layers.push({
      name: layerName,
      ring,
      ringLabel: ringLabels[ring] ?? ringLabels[3],
      fileCount: files.size,
    });
  }

  return { layers, untouchedLayers };
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortMutantsDeterministically(rawMutants) {
  return [...(rawMutants ?? [])].sort((a, b) => {
    const fileA = String(a?.file ?? "").replaceAll("\\", "/");
    const fileB = String(b?.file ?? "").replaceAll("\\", "/");
    return (
      compareStrings(fileA, fileB) ||
      (a?.line ?? 0) - (b?.line ?? 0) ||
      (a?.column ?? 0) - (b?.column ?? 0) ||
      compareStrings(
        String(a?.mutatorName ?? ""),
        String(b?.mutatorName ?? ""),
      ) ||
      compareStrings(String(a?.original ?? ""), String(b?.original ?? "")) ||
      compareStrings(String(a?.replacement ?? ""), String(b?.replacement ?? ""))
    );
  });
}

export function linkMutantsToEdits(edits, rawMutants) {
  const normalizedMutants = sortMutantsDeterministically(rawMutants).map(
    (m, idx) => {
      const id = `M-${String(idx + 1).padStart(2, "0")}`;
      return {
        id,
        evidenceId: `mutant:${id}`,
        file: m.file.replaceAll("\\", "/"),
        line: m.line,
        column: m.column,
        mutatorName: m.mutatorName,
        status: m.status,
        original: m.original ?? "",
        replacement: m.replacement ?? "",
        killedBy: m.killedBy ?? null,
      };
    },
  );

  const updatedEdits = edits.map((edit) => {
    const start = edit.newStart;
    const end =
      edit.newCount > 0 ? edit.newStart + edit.newCount - 1 : edit.newStart;
    const mutantIds = normalizedMutants
      .filter((m) => m.file === edit.file && m.line >= start && m.line <= end)
      .map((m) => m.id);
    return { ...edit, mutantIds };
  });

  return { edits: updatedEdits, mutants: normalizedMutants };
}

function loadCoverageArtifacts(artifactsDir, rootDir) {
  const covDir = join(artifactsDir, "coverage");
  const mergedCoverage = {};
  const reportPaths = [];
  if (!existsSync(covDir)) {
    return { mergedCoverage, reportPaths };
  }
  for (const slug of readdirSync(covDir).sort()) {
    const reportPath = join(covDir, slug, "coverage-final.json");
    if (!existsSync(reportPath)) continue;
    const parsed = JSON.parse(readFileSync(reportPath, "utf8"));
    for (const [fileKey, covData] of Object.entries(parsed)) {
      mergedCoverage[resolve(rootDir, fileKey)] = covData;
    }
    reportPaths.push(`artifacts/coverage/${slug}/coverage-final.json`);
  }
  return { mergedCoverage, reportPaths };
}

function loadMutationArtifacts(artifactsDir) {
  const mutDir = join(artifactsDir, "mutations");
  const reportPaths = [];
  const rawMutants = [];
  let detected = 0;
  let undetected = 0;
  let errors = 0;

  if (!existsSync(mutDir)) {
    return { reportPaths, rawMutants, detected, undetected, errors };
  }
  for (const slug of readdirSync(mutDir).sort()) {
    const reportPath = join(mutDir, slug, "mutation.json");
    if (!existsSync(reportPath)) continue;
    const report = JSON.parse(readFileSync(reportPath, "utf8"));
    const pkgDir = slug.replace("_", "/");
    const evaluated = evaluateMutationReport(report, pkgDir);
    detected += evaluated.detected;
    undetected += evaluated.undetected;
    errors += evaluated.errors.length;
    rawMutants.push(...evaluated.mutants);
    reportPaths.push(`artifacts/mutations/${slug}/mutation.json`);
  }
  return { reportPaths, rawMutants, detected, undetected, errors };
}

export function loadVisualsFromArtifacts(artifactsDir) {
  const pwDir = join(artifactsDir, "playwright");
  if (!existsSync(pwDir)) {
    return null;
  }

  const capturesPath = join(pwDir, "captures.json");
  const captures = [];
  if (existsSync(capturesPath)) {
    const rawCaptures = JSON.parse(readFileSync(capturesPath, "utf8"));
    if (Array.isArray(rawCaptures)) {
      for (const item of rawCaptures) {
        const bundleRoot = resolve(artifactsDir, "..");
        const absFile = assertContainedPath(
          bundleRoot,
          join(bundleRoot, item.artifactPath),
        );
        if (!existsSync(absFile)) {
          throw new Error(`Missing screenshot artifact: ${item.artifactPath}`);
        }
        const actualSha = createHash("sha256")
          .update(readFileSync(absFile))
          .digest("hex");
        if (item.sha256 && actualSha !== item.sha256) {
          throw new Error(
            `Screenshot SHA-256 mismatch for ${item.artifactPath} (expected ${item.sha256}, got ${actualSha})`,
          );
        }
        captures.push({
          id: item.id,
          evidenceId: item.evidenceId,
          device: item.device,
          theme: item.theme,
          route: item.route,
          label: item.label,
          artifactPath: item.artifactPath,
          width: item.width,
          height: item.height,
          sha256: actualSha,
        });
      }
    }
  }

  const checks = [];
  for (const fileName of readdirSync(pwDir).sort()) {
    if (!fileName.startsWith("ui-audit-") || !fileName.endsWith(".json")) {
      continue;
    }
    const entries = JSON.parse(readFileSync(join(pwDir, fileName), "utf8"));
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      checks.push({
        id: entry.id,
        evidenceId: entry.evidenceId,
        name: `${entry.name} (${entry.project}: ${entry.label})`,
        status: entry.status,
        tone: entry.tone,
        violations: Array.isArray(entry.violations) ? entry.violations : [],
      });
    }
  }

  if (captures.length === 0 && checks.length === 0) {
    return null;
  }
  return { captures, checks };
}

function getOtlpStringAttr(attributes, key) {
  const found = (attributes ?? []).find((a) => a.key === key);
  if (!found?.value) return undefined;
  if (typeof found.value.stringValue === "string") {
    return found.value.stringValue;
  }
  if (typeof found.value.intValue === "string") {
    return found.value.intValue;
  }
  return undefined;
}

export function parseTempoTracePayload(traceId, body, artifactPath) {
  const rawSpans = [];
  const serviceSet = new Set();
  const errorSpans = [];

  for (const batch of body?.batches ?? []) {
    const service =
      getOtlpStringAttr(batch?.resource?.attributes, "service.name") ??
      "unknown_service";
    serviceSet.add(service);

    for (const scopeSpan of batch?.scopeSpans ?? []) {
      for (const span of scopeSpan?.spans ?? []) {
        const startNs = BigInt(span.startTimeUnixNano ?? "0");
        const endNs = BigInt(
          span.endTimeUnixNano ?? span.startTimeUnixNano ?? "0",
        );
        const route = getOtlpStringAttr(span.attributes, "http.route");
        const url = getOtlpStringAttr(span.attributes, "http.url");
        const statusCode = getOtlpStringAttr(
          span.attributes,
          "http.status_code",
        );
        const code = span.status?.code;
        const isError = code === 2 || code === "STATUS_CODE_ERROR";
        const isDb =
          Boolean(getOtlpStringAttr(span.attributes, "db.system")) ||
          service.toLowerCase().includes("db") ||
          service.toLowerCase().includes("paradedb");
        const detailParts = [];
        if (span.kind) detailParts.push(span.kind);
        if (route) detailParts.push(`route=${route}`);
        else if (url) detailParts.push(`url=${url}`);
        if (statusCode) detailParts.push(`status=${statusCode}`);
        if (span.status?.message) detailParts.push(span.status.message);

        if (isError) {
          errorSpans.push(
            `${service}:${span.name} (${span.status?.message ?? "error"})`,
          );
        }

        rawSpans.push({
          id: span.spanId ?? `sp_${rawSpans.length + 1}`,
          parentSpanId: span.parentSpanId ?? null,
          service,
          name: route ? `${span.name} ${route}` : span.name,
          startNs,
          endNs,
          kind: isError ? "error" : isDb ? "db" : "ok",
          detail: detailParts.join(" ") || `${service} span`,
        });
      }
    }
  }

  rawSpans.sort((a, b) =>
    a.startNs < b.startNs ? -1 : a.startNs > b.startNs ? 1 : 0,
  );
  const minStart = rawSpans[0]?.startNs ?? 0n;
  let maxEnd = minStart;
  for (const s of rawSpans) {
    if (s.endNs > maxEnd) {
      maxEnd = s.endNs;
    }
  }
  const totalNs = maxEnd > minStart ? maxEnd - minStart : 1n;
  const totalMs =
    rawSpans.length === 0 ? 0 : Number((totalNs * 1000n) / 1_000_000n) / 1000;

  const spans = rawSpans.map((s) => {
    const durNs = s.endNs > s.startNs ? s.endNs - s.startNs : 0n;
    const startPct = Number(((s.startNs - minStart) * 1000n) / totalNs) / 10;
    const rawWidthPct = Number((durNs * 1000n) / totalNs) / 10;
    const widthPct = Math.max(2, Math.min(100 - startPct, rawWidthPct));
    const durationMs = Number((durNs * 1000n) / 1_000_000n) / 1000;
    return {
      id: s.id,
      parentSpanId: s.parentSpanId,
      service: s.service,
      name: s.name,
      startPct,
      widthPct,
      durationMs,
      kind: s.kind,
      detail: s.detail,
    };
  });

  return {
    traceId,
    evidenceId: `trace:${traceId}`,
    totalMs,
    services: Array.from(serviceSet).sort(),
    spans,
    errorSpans,
    artifactPath,
  };
}

export function loadTelemetryFromArtifacts(artifactsDir) {
  const telDir = join(artifactsDir, "telemetry");
  if (!existsSync(telDir)) {
    return null;
  }

  const traces = [];
  const logs = [];
  const lokiArtifactPaths = [];
  const services = new Set();
  let errorSpanCount = 0;
  let exceptionLogCount = 0;

  for (const fileName of readdirSync(telDir).sort()) {
    const fullPath = join(telDir, fileName);
    if (fileName.startsWith("tempo-") && fileName.endsWith(".json")) {
      const traceId = fileName.slice("tempo-".length, -".json".length);
      if (!/^[0-9a-f]{32}$/u.test(traceId)) continue;
      const body = JSON.parse(readFileSync(fullPath, "utf8"));
      const parsedTrace = parseTempoTracePayload(
        traceId,
        body,
        `artifacts/telemetry/${fileName}`,
      );
      errorSpanCount += parsedTrace.errorSpans.length;
      for (const svc of parsedTrace.services) services.add(svc);
      traces.push(parsedTrace);
    } else if (fileName.startsWith("loki-") && fileName.endsWith(".json")) {
      const payload = JSON.parse(readFileSync(fullPath, "utf8"));
      const query =
        typeof payload?.query === "string" ? payload.query : "unknown";
      const response = payload?.response ?? payload;
      lokiArtifactPaths.push(`artifacts/telemetry/${fileName}`);
      for (const streamEntry of response?.data?.result ?? []) {
        const svc = streamEntry?.stream?.service_name ?? "unknown";
        const level = streamEntry?.stream?.detected_level ?? null;
        services.add(svc);
        for (const [tsNs, line] of streamEntry?.values ?? []) {
          const isException =
            String(line).includes("kind=exception") ||
            query.includes("kind=exception");
          if (isException) exceptionLogCount++;
          logs.push({
            query,
            timestampNs: String(tsNs),
            service: svc,
            level,
            line: String(line),
            isException,
          });
        }
      }
    }
  }

  if (traces.length === 0 && lokiArtifactPaths.length === 0) {
    return null;
  }

  return {
    errorSpanCount,
    exceptionLogCount,
    services: Array.from(services).sort(),
    traces,
    logs,
    lokiArtifactPaths,
  };
}

function sanitizeEvidenceSuffix(raw) {
  return raw
    .replaceAll(/[^A-Za-z0-9._/#:=+-]+/gu, "_")
    .replace(/^_+|_+$/gu, "")
    .slice(0, 120);
}

export function buildEvidenceIndex({
  coverage,
  mutations,
  visuals,
  telemetry,
  receipt,
}) {
  const ids = new Set();

  for (const item of coverage?.uncovered ?? []) {
    ids.add(item.evidenceId);
  }
  for (const m of mutations?.mutants ?? []) {
    ids.add(m.evidenceId);
    if (m.killedBy) {
      const testRef = sanitizeEvidenceSuffix(
        m.killedBy.split(" ")[0] ?? m.killedBy,
      );
      if (testRef) ids.add(`test:${testRef}`);
    }
  }
  for (const cap of visuals?.captures ?? []) {
    ids.add(cap.evidenceId);
  }
  for (const check of visuals?.checks ?? []) {
    ids.add(check.evidenceId);
  }
  for (const tr of telemetry?.traces ?? []) {
    ids.add(tr.evidenceId);
  }
  for (const svc of telemetry?.services ?? []) {
    ids.add(`loki:service_name=${sanitizeEvidenceSuffix(svc)}`);
  }
  if (receipt?.steps?.workflows && !receipt.steps.workflows.skipped) {
    if (receipt.steps.workflows.actionlint) ids.add("workflow:actionlint");
    if (receipt.steps.workflows.act) ids.add("workflow:act-smoke");
  }

  return Array.from(ids).sort();
}

function getCurrentBranch(rootDir) {
  try {
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return branch === "HEAD" ? "DETACHED" : branch || "DETACHED";
  } catch {
    return "DETACHED";
  }
}

function readGitDiff(rootDir, baseRef) {
  const diffTarget = baseRef && baseRef !== "HEAD~1..HEAD" ? baseRef : "HEAD";
  const args =
    baseRef === "HEAD~1..HEAD"
      ? ["diff", "--unified=3", "--no-color", "HEAD~1", "HEAD"]
      : ["diff", "--unified=3", "--no-color", diffTarget];
  try {
    return execFileSync("git", args, {
      cwd: rootDir,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return "";
  }
}

export function getBranchHistoryPath(rootDir, branch) {
  return join(
    getVerificationRootDir(rootDir),
    "history",
    `${sanitizeProofSlug(branch)}.jsonl`,
  );
}

export function appendHistoryAndReadTimeline(rootDir, branch, entry) {
  const historyPath = getBranchHistoryPath(rootDir, branch);
  mkdirSync(join(getVerificationRootDir(rootDir), "history"), {
    recursive: true,
  });

  const existing = [];
  if (existsSync(historyPath)) {
    for (const line of readFileSync(historyPath, "utf8").split(/\r?\n/u)) {
      if (!line.trim()) continue;
      existing.push(JSON.parse(line));
    }
  }

  const fullEntry = {
    runNumber: existing.length + 1,
    timestamp: entry.timestamp,
    outcome: entry.outcome,
    step: entry.step ?? null,
    title: entry.title,
    detail: entry.detail,
    treeHash: entry.treeHash,
  };
  appendFileSync(historyPath, `${JSON.stringify(fullEntry)}\n`, "utf8");
  return [...existing, fullEntry];
}

export function collectProofFacts(rootDir = process.cwd(), options = {}) {
  const snapshot = options.snapshot ?? computeWorkingTreeHash(rootDir);
  const treeHash = snapshot.treeHash;
  const branch = options.branch ?? getCurrentBranch(rootDir);
  const baseRef = options.baseRef ?? null;
  const artifactsDir =
    options.artifactsDir ?? getProofArtifactsDir(rootDir, treeHash);
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const status = options.status === "fail" ? "fail" : "pass";
  const failedStep = status === "fail" ? (options.failedStep ?? null) : null;
  const runnerSessionId =
    options.runnerSessionId !== undefined
      ? options.runnerSessionId
      : resolveAgentSessionId();

  const covArtifacts = loadCoverageArtifacts(artifactsDir, rootDir);
  const mutArtifacts = loadMutationArtifacts(artifactsDir);

  const diffText =
    options.diffText !== undefined
      ? options.diffText
      : readGitDiff(rootDir, baseRef);
  let edits = parseUnifiedDiffEdits(diffText, {
    rootDir,
    coverageByAbsPath: covArtifacts.mergedCoverage,
  });
  edits = appendUntrackedEdits(rootDir, edits, covArtifacts.mergedCoverage);

  const linked = linkMutantsToEdits(edits, mutArtifacts.rawMutants);
  edits = linked.edits;

  const { layers, untouchedLayers } = buildLayersSummary(edits);

  const covRes = options.coverageResult ?? null;
  const uncovered = (covRes?.uncoveredEntries ?? []).map((entry, idx) => {
    const lineNum =
      typeof entry.line === "number" && entry.line >= 1 ? entry.line : 1;
    return {
      evidenceId: `branch:${sanitizeEvidenceSuffix(`${entry.file}:${lineNum}:${idx + 1}`)}`,
      file: entry.file,
      line: lineNum,
      kind: entry.kind,
      detail: entry.detail,
    };
  });
  const covTotalStatements = covRes?.totalStatements ?? 0;
  const covCoveredStatements = covRes?.coveredStatements ?? 0;
  const covTotalBranches = covRes?.totalBranches ?? 0;
  const covCoveredBranches = covRes?.coveredBranches ?? 0;
  const coverage = {
    ok: covRes ? Boolean(covRes.ok) : status === "pass",
    skipped: covRes
      ? Boolean(covRes.skipped)
      : covArtifacts.reportPaths.length === 0,
    statementPct: covRes?.statementPct ?? 100,
    minStatementPct: covRes?.minStatementPct ?? DEFAULT_MIN_STATEMENT_PCT,
    coveredStatements: covCoveredStatements,
    totalStatements: covTotalStatements,
    branchPct: covRes?.branchPct ?? 100,
    minBranchPct: covRes?.minBranchPct ?? DEFAULT_MIN_BRANCH_PCT,
    coveredBranches: covCoveredBranches,
    totalBranches: covTotalBranches,
    unexecutedFiles: covRes?.unexecutedFiles ?? [],
    uncovered,
    reportPaths:
      covRes?.reportPaths?.length > 0
        ? covRes.reportPaths
        : covArtifacts.reportPaths,
  };

  const mutRes = options.mutationResult ?? null;
  const mutDetected = mutRes?.detected ?? mutArtifacts.detected;
  const mutTotal =
    mutRes?.total ?? mutArtifacts.detected + mutArtifacts.undetected;
  const mutUndetected = Math.max(0, mutTotal - mutDetected);
  const mutErrors = mutRes?.errors?.length ?? mutArtifacts.errors;
  const mutations = {
    ok: mutRes ? Boolean(mutRes.ok) : status === "pass",
    skipped: mutRes
      ? Boolean(mutRes.skipped)
      : mutArtifacts.reportPaths.length === 0,
    scorePct:
      mutRes?.scorePct ??
      (mutTotal === 0 ? 100 : (mutDetected / mutTotal) * 100),
    minScorePct: mutRes?.minScorePct ?? DEFAULT_MIN_MUTATION_PCT,
    detected: mutDetected,
    undetected: mutUndetected,
    errors: mutErrors,
    total: mutTotal,
    mutants: linked.mutants,
    reportPaths:
      mutRes?.reportPaths?.length > 0
        ? mutRes.reportPaths
        : mutArtifacts.reportPaths,
  };

  const visuals = loadVisualsFromArtifacts(artifactsDir);
  const telemetry = loadTelemetryFromArtifacts(artifactsDir);

  const receipt = options.receipt ?? {
    error: status === "fail" ? "VERIFY_FAILED" : "MISSING_RECEIPT",
    reason:
      status === "fail"
        ? `Verification stopped at step: ${failedStep ?? "unknown"}.`
        : "No verification receipt v2 snapshot was supplied.",
    nextCommand: "task verify",
  };

  const timelineTitle =
    status === "pass"
      ? `Run passed (${mutDetected}/${mutTotal} mutants, ${coverage.statementPct.toFixed(1)}% stmt)`
      : `Run failed (${failedStep ?? "unknown"})`;
  const timelineDetail =
    status === "pass"
      ? `codeCheck, coverage, mutations, and E2E completed for ${treeHash.slice(0, 12)}.`
      : `Stopped at ${failedStep ?? "unknown"} for ${treeHash.slice(0, 12)}.`;

  const timeline =
    options.recordHistory === false
      ? []
      : appendHistoryAndReadTimeline(rootDir, branch, {
          timestamp: generatedAt,
          outcome: status === "pass" ? "pass" : "fail",
          step: failedStep,
          title: timelineTitle,
          detail: timelineDetail,
          treeHash,
        });

  const evidenceIndex = buildEvidenceIndex({
    coverage,
    mutations,
    visuals,
    telemetry,
    receipt,
  });

  const facts = {
    schemaVersion: 1,
    treeHash,
    head: snapshot.head,
    branch,
    baseRef,
    fileCount: snapshot.fileCount,
    generatedAt,
    runnerSessionId,
    status,
    failedStep,
    layers,
    untouchedLayers,
    edits,
    evidenceIndex,
    coverage,
    mutations,
    visuals,
    telemetry,
    timeline,
    receipt,
  };

  const proofDir = getProofDir(rootDir, treeHash);
  mkdirSync(proofDir, { recursive: true });
  const factsPath = join(proofDir, "facts.json");
  writeFileSync(factsPath, `${JSON.stringify(facts, null, 2)}\n`, "utf8");

  return {
    facts,
    factsPath,
    factsRelPath: `.verification/${treeHash}/facts.json`,
  };
}
