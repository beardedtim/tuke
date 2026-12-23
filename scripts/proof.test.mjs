import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import {
  appendHistoryAndReadTimeline,
  buildEvidenceIndex,
  buildLayersSummary,
  classifyLayerAndRing,
  collectProofFacts,
  getBranchHistoryPath,
  linkMutantsToEdits,
  loadTelemetryFromArtifacts,
  loadVisualsFromArtifacts,
  parseTempoTracePayload,
  parseUnifiedDiffEdits,
} from "./proof-collect.mjs";
import { assertContainedPath, getProofArtifactsDir } from "./proof-paths.mjs";
import {
  buildProofViewModel,
  extractPrototypeStyles,
  renderProofBundle,
  renderProofHtml,
  runProofRenderCli,
  serializeJsonForScript,
} from "./proof-render.mjs";
import { formatProofSummary, resolveProofBundleDir } from "./proof-summary.mjs";
import {
  deriveProofVerdict,
  validateAttestation,
  validateFacts,
  validateProofBundleDir,
  validateWalkthrough,
} from "./proof-validate.mjs";
import {
  createProofServer,
  getNetworkUrls,
  refreshProofHtmlIfNeeded,
  resolveProofHtmlPath,
} from "./serve-proof.mjs";
import {
  attestVerifyReceipt,
  checkVerifyReceipt,
  computeWorkingTreeHash,
  writeVerifyReceipt,
} from "./verify-receipt.mjs";

const TMP_BASE = "/tmp/opencode";

function makeHash(char = "a") {
  return char.repeat(64);
}

function makeTempDir(prefix) {
  mkdirSync(TMP_BASE, { recursive: true });
  return mkdtempSync(join(TMP_BASE, prefix));
}

function initProofGitRepo(repo, appSource) {
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  writeFileSync(join(repo, ".gitignore"), ".cache/\n.verification/\n");
  writeFileSync(join(repo, "app.ts"), appSource);
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-q",
      "-m",
      "init",
    ],
    { cwd: repo },
  );
}

async function withProofHttpServer(htmlPath, options, fn) {
  const server = createProofServer(htmlPath, options);
  await new Promise((resolveListen) =>
    server.listen(0, "127.0.0.1", resolveListen),
  );
  try {
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    await fn(port);
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

function makePassingScorecard(evidenceIds = []) {
  return [
    {
      key: "spec_fidelity",
      label: "Spec fidelity",
      status: "PASS",
      note: "Matches requested behavior and edge cases.",
      evidenceIds,
    },
    {
      key: "architecture_rules",
      label: "Architecture rules",
      status: "PASS",
      note: "Layer boundaries and Effect Schema rules hold.",
      evidenceIds: [],
    },
    {
      key: "test_falsifiability",
      label: "Test falsifiability",
      status: "PASS",
      note: "Real seams exercised with strong assertions.",
      evidenceIds: [],
    },
    {
      key: "visual_telemetry",
      label: "Visual / telemetry",
      status: "PASS",
      note: "Zero error spans and clean screenshots.",
      evidenceIds: [],
    },
  ];
}

function makeSampleVisuals(artifactPath, sha256) {
  return {
    captures: [
      {
        id: "desktop-light-home",
        evidenceId: "preview:desktop-light-home",
        device: "desktop",
        theme: "light",
        route: "/",
        label: "Home",
        artifactPath,
        width: 1280,
        height: 720,
        sha256,
      },
    ],
    checks: [
      {
        id: "axe-home",
        evidenceId: "audit:axe-home",
        name: "axe-core WCAG 2.1 AA",
        status: "0 violations",
        tone: "pass",
        violations: [],
      },
    ],
  };
}

function makePassAttestationAndReceipt({
  hash,
  attestedAt,
  summary,
  evidenceIds,
}) {
  const attestation = {
    schemaVersion: 1,
    status: "PASS",
    treeHash: hash,
    sessionId: "ses_verify",
    attestedAt,
    summary,
    scorecard: makePassingScorecard(evidenceIds),
    blockingFindings: [],
    nonBlockingNotes: [],
  };
  const receipt = {
    schemaVersion: 2,
    treeHash: hash,
    verifier: {
      status: "PASS",
      treeHash: hash,
      sessionId: "ses_verify",
      summary: attestation.summary,
      attestedAt: attestation.attestedAt,
    },
  };
  return { attestation, receipt };
}

describe("proof-paths containment", () => {
  it("allows contained paths and rejects directory traversal", () => {
    const base = "/tmp/opencode/bundle";
    assert.equal(
      assertContainedPath(base, join(base, "artifacts/playwright/a.png")),
      "/tmp/opencode/bundle/artifacts/playwright/a.png",
    );
    assert.equal(
      assertContainedPath(base, join(base, "artifacts/playwright/..notes.png")),
      "/tmp/opencode/bundle/artifacts/playwright/..notes.png",
    );
    assert.throws(
      () => assertContainedPath(base, join(base, "../secret.txt")),
      /escapes verification root/u,
    );
  });
});

describe("proof-collect", () => {
  it("classifies blast-radius rings and excludes .docs/.tickets", () => {
    assert.equal(classifyLayerAndRing(".docs/ARCHITECTURE.md"), null);
    assert.equal(classifyLayerAndRing(".tickets/PLAN.md"), null);
    assert.deepEqual(
      classifyLayerAndRing("apps/web/e2e/full-stack.spec.ts", true),
      { layer: "e2e", ring: 1, ringLabel: "Ring 1 (new E2E test)" },
    );
    assert.equal(
      classifyLayerAndRing("services/api/src/sessions/handlers.ts", false).ring,
      2,
    );
    assert.equal(
      classifyLayerAndRing("packages/api-contract/index.ts", false).layer,
      "api-contract",
    );
    assert.equal(
      classifyLayerAndRing("packages/components/button/index.tsx", false).ring,
      3,
    );
    assert.equal(
      classifyLayerAndRing(".github/workflows/verify.yml", false).layer,
      "workflows",
    );
  });

  it("parses unified=3 diffs into Edit entries, links mutants, and computes layer summaries", () => {
    const diff = [
      "diff --git a/services/api/src/guard.ts b/services/api/src/guard.ts",
      "index 1111111..2222222 100644",
      "--- a/services/api/src/guard.ts",
      "+++ b/services/api/src/guard.ts",
      "@@ -10,3 +10,4 @@ export function check(s: string) {",
      " export function check(s: string) {",
      "-  return s.length === 0;",
      "+  const trimmed = s.trim();",
      "+  return trimmed.length === 0;",
      " }",
    ].join("\n");

    const parsed = parseUnifiedDiffEdits(diff, {
      rootDir: "/repo",
      coverageByAbsPath: {
        "/repo/services/api/src/guard.ts": {
          statementMap: {
            0: { start: { line: 11 }, end: { line: 11 } },
            1: { start: { line: 12 }, end: { line: 12 } },
          },
          s: { 0: 2, 1: 0 },
        },
      },
    });
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].label, "Edit 1");
    assert.match(parsed[0].id, /^chg_[0-9a-f]{12}$/u);
    assert.equal(parsed[0].layer, "service-api");
    assert.equal(parsed[0].ring, 2);
    assert.equal(parsed[0].lines.find((l) => l.newLn === 11)?.covered, true);
    assert.equal(parsed[0].lines.find((l) => l.newLn === 12)?.covered, false);

    const linked = linkMutantsToEdits(parsed, [
      {
        file: "services/api/src/guard.ts",
        line: 12,
        column: 10,
        mutatorName: "EqualityOperator",
        status: "Killed",
        original: "===",
        replacement: "!==",
        killedBy: "test/guard.test.ts:5 (rejects empty)",
      },
    ]);
    assert.deepEqual(linked.edits[0].mutantIds, ["M-01"]);
    assert.equal(linked.mutants[0].evidenceId, "mutant:M-01");

    const summary = buildLayersSummary(linked.edits);
    assert.equal(summary.layers.length, 1);
    assert.equal(summary.layers[0].name, "service-api");
    assert.ok(summary.untouchedLayers.includes("components"));
  });

  it("assigns deterministic M-01..M-N IDs regardless of rawMutants input order", () => {
    const makeEdit = (id, label, file, code) => ({
      id,
      label,
      file,
      layer: "service-api",
      ring: 2,
      changeType: "modified",
      oldStart: 1,
      oldCount: 10,
      newStart: 1,
      newCount: 10,
      lines: [
        { ln: 1, oldLn: null, newLn: 1, type: "add", code, covered: true },
      ],
      mutantIds: [],
    });
    const edits = [
      makeEdit("chg_0123456789ab", "Edit 1", "services/api/src/a.ts", "+x"),
      makeEdit("chg_fedcba987654", "Edit 2", "services/api/src/b.ts", "+y"),
    ];
    const m1 = {
      file: "services/api/src/a.ts",
      line: 2,
      column: 5,
      mutatorName: "EqualityOperator",
      status: "Killed",
      original: "===",
      replacement: "!==",
      killedBy: "test/a.test.ts:1",
    };
    const m2 = {
      file: "services/api/src/a.ts",
      line: 2,
      column: 12,
      mutatorName: "BooleanLiteral",
      status: "Killed",
      original: "true",
      replacement: "false",
      killedBy: "test/a.test.ts:2",
    };
    const m3 = {
      file: "services/api/src/a.ts",
      line: 8,
      column: 3,
      mutatorName: "ConditionalExpression",
      status: "Killed",
      original: "x > 0",
      replacement: "true",
      killedBy: "test/a.test.ts:3",
    };
    const m4 = {
      file: "services/api/src/b.ts",
      line: 1,
      column: 1,
      mutatorName: "StringLiteral",
      status: "Killed",
      original: '"ok"',
      replacement: '""',
      killedBy: "test/b.test.ts:1",
    };

    const orderA = linkMutantsToEdits(edits, [m4, m2, m3, m1]);
    const orderB = linkMutantsToEdits(edits, [m3, m1, m4, m2]);

    assert.deepEqual(orderA.mutants, orderB.mutants);
    assert.deepEqual(
      orderA.mutants.map((m) => [m.id, m.file, m.line, m.column]),
      [
        ["M-01", "services/api/src/a.ts", 2, 5],
        ["M-02", "services/api/src/a.ts", 2, 12],
        ["M-03", "services/api/src/a.ts", 8, 3],
        ["M-04", "services/api/src/b.ts", 1, 1],
      ],
    );
    assert.deepEqual(orderA.edits[0].mutantIds, ["M-01", "M-02", "M-03"]);
    assert.deepEqual(orderA.edits[1].mutantIds, ["M-04"]);
    assert.deepEqual(
      orderA.edits.map((e) => e.mutantIds),
      orderB.edits.map((e) => e.mutantIds),
    );
  });

  it("parses real OTLP Tempo traces, Loki logs, and Playwright captures into facts shapes", () => {
    const root = makeTempDir("tuke-proof-collect-");
    try {
      const hash = makeHash("b");
      const artifactsDir = getProofArtifactsDir(root, hash);
      const pwDir = join(artifactsDir, "playwright");
      const telDir = join(artifactsDir, "telemetry");
      mkdirSync(pwDir, { recursive: true });
      mkdirSync(telDir, { recursive: true });

      const pngBytes = Buffer.from("fake-png-bytes");
      const pngSha = createHash("sha256").update(pngBytes).digest("hex");
      writeFileSync(join(pwDir, "desktop-light-admin.png"), pngBytes);
      writeFileSync(
        join(pwDir, "captures.json"),
        JSON.stringify([
          {
            id: "desktop-light-admin",
            evidenceId: "preview:desktop-light-admin",
            device: "desktop",
            theme: "light",
            route: "/admin",
            label: "Admin health",
            artifactPath: "artifacts/playwright/desktop-light-admin.png",
            width: 1280,
            height: 720,
            sha256: pngSha,
          },
        ]),
      );
      writeFileSync(
        join(pwDir, "ui-audit-desktop-chromium.json"),
        JSON.stringify([
          {
            id: "axe-desktop-admin",
            evidenceId: "audit:axe-desktop-admin",
            project: "desktop-chromium",
            name: "axe-core WCAG 2.1 AA",
            label: "admin",
            status: "0 violations",
            tone: "pass",
            violations: [],
          },
        ]),
      );

      const traceId = "dc24effd5b0b9acae16cecbe030e6695";
      const tempoBody = {
        batches: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "tuke-web" } },
              ],
            },
            scopeSpans: [
              {
                spans: [
                  {
                    spanId: "web1",
                    name: "GET",
                    kind: "SPAN_KIND_CLIENT",
                    startTimeUnixNano: "1000000000",
                    endTimeUnixNano: "1010000000",
                    attributes: [
                      {
                        key: "http.url",
                        value: {
                          stringValue: "http://localhost/.well-known/healthy",
                        },
                      },
                    ],
                  },
                ],
              },
            ],
          },
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "tuke-api" } },
              ],
            },
            scopeSpans: [
              {
                spans: [
                  {
                    spanId: "api1",
                    parentSpanId: "web1",
                    name: "GET",
                    kind: "SPAN_KIND_SERVER",
                    startTimeUnixNano: "1002000000",
                    endTimeUnixNano: "1008000000",
                    attributes: [
                      {
                        key: "http.route",
                        value: { stringValue: "/.well-known/healthy" },
                      },
                    ],
                    status: { code: 2, message: "boom" },
                  },
                ],
              },
            ],
          },
        ],
      };
      writeFileSync(
        join(telDir, `tempo-${traceId}.json`),
        JSON.stringify(tempoBody),
      );
      writeFileSync(
        join(telDir, "loki-desktop-chromium-faro.json"),
        JSON.stringify({
          query: '{service_name="tuke-web"}',
          response: {
            status: "success",
            data: {
              result: [
                {
                  stream: { service_name: "tuke-web", detected_level: "info" },
                  values: [["1797824188034429087", "kind=event ok=true"]],
                },
              ],
            },
          },
        }),
      );

      writeFileSync(
        join(telDir, "loki-desktop-chromium-exceptions.json"),
        JSON.stringify({
          query: '{service_name="tuke-web"} |= "kind=exception"',
          response: {
            status: "success",
            data: {
              result: [
                {
                  stream: { service_name: "tuke-web", detected_level: "error" },
                  values: [["1797824188034429099", "kind=exception msg=boom"]],
                },
              ],
            },
          },
        }),
      );

      const visuals = loadVisualsFromArtifacts(artifactsDir);
      assert.ok(visuals);
      assert.equal(visuals.captures[0].sha256, pngSha);
      assert.equal(visuals.checks.length, 1);

      // Tampered screenshot must throw instead of silently overwriting sha256
      writeFileSync(join(pwDir, "desktop-light-admin.png"), Buffer.from("bad"));
      assert.throws(
        () => loadVisualsFromArtifacts(artifactsDir),
        /SHA-256 mismatch/u,
      );

      // Missing screenshot must throw instead of keeping stale sha256
      rmSync(join(pwDir, "desktop-light-admin.png"));
      assert.throws(
        () => loadVisualsFromArtifacts(artifactsDir),
        /Missing screenshot artifact/u,
      );

      // Traversal artifactPath must throw containment error
      writeFileSync(
        join(pwDir, "captures.json"),
        JSON.stringify([
          {
            id: "evil",
            evidenceId: "preview:evil",
            device: "desktop",
            theme: "light",
            route: "/",
            label: "Evil",
            artifactPath: "../../etc/passwd",
            width: 1280,
            height: 720,
            sha256: pngSha,
          },
        ]),
      );
      assert.throws(
        () => loadVisualsFromArtifacts(artifactsDir),
        /escapes verification root/u,
      );

      const directTrace = parseTempoTracePayload(
        traceId,
        tempoBody,
        `artifacts/telemetry/tempo-${traceId}.json`,
      );
      assert.equal(directTrace.totalMs, 10);
      assert.equal(directTrace.errorSpans.length, 1);
      assert.equal(directTrace.spans[1].kind, "error");

      const telemetry = loadTelemetryFromArtifacts(artifactsDir);
      assert.ok(telemetry);
      assert.equal(telemetry.errorSpanCount, 1);
      assert.equal(telemetry.exceptionLogCount, 1);
      assert.equal(
        telemetry.logs.some((entry) => entry.isException),
        true,
      );
      assert.deepEqual(telemetry.services, ["tuke-api", "tuke-web"]);

      const evIndex = buildEvidenceIndex({
        coverage: { uncovered: [] },
        mutations: { mutants: [] },
        visuals,
        telemetry,
        receipt: { steps: { workflows: { skipped: true } } },
      });
      assert.ok(evIndex.includes(`trace:${traceId}`));
      assert.ok(evIndex.includes("preview:desktop-light-admin"));
      assert.ok(evIndex.includes("audit:axe-desktop-admin"));
      assert.ok(evIndex.includes("loki:service_name=tuke-web"));

      const run1 = appendHistoryAndReadTimeline(root, "feat/demo", {
        timestamp: "2026-12-21T03:00:00.000Z",
        outcome: "fail",
        step: "mutations",
        title: "Run 1 failed",
        detail: "1 survivor",
        treeHash: hash,
      });
      const run2 = appendHistoryAndReadTimeline(root, "feat/demo", {
        timestamp: "2026-12-21T03:05:00.000Z",
        outcome: "pass",
        step: null,
        title: "Run 2 passed",
        detail: "All green",
        treeHash: hash,
      });
      assert.ok(existsSync(getBranchHistoryPath(root, "feat/demo")));
      assert.equal(run1.length, 1);
      assert.equal(run2.length, 2);
      assert.equal(run2[1].runNumber, 2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("collects schema-valid facts.json from a live temp git repo including untracked files", () => {
    const root = makeTempDir("tuke-proof-repo-");
    try {
      execFileSync("git", ["init", "-q", "-b", "feat/sample"], { cwd: root });
      mkdirSync(join(root, "scripts"), { recursive: true });
      writeFileSync(
        join(root, "scripts/new-helper.mjs"),
        "export const x = 1;\n",
      );

      const collected = collectProofFacts(root, {
        branch: "feat/sample",
        status: "pass",
        runnerSessionId: "ses_build",
        generatedAt: "2026-12-21T03:00:00.000Z",
        receipt: {
          schemaVersion: 2,
          head: "UNBORN",
          fileCount: 1,
          treeHash: "",
          baseRef: null,
          verifiedAt: "2026-12-21T03:00:00.000Z",
          runnerSessionId: "ses_build",
          steps: {
            codeCheck: { ok: true, durationMs: 10 },
            coverage: { ok: true, durationMs: 1 },
            mutations: { ok: true, durationMs: 1 },
            e2e: { ok: true, durationMs: 1 },
          },
          verifier: null,
        },
      });
      assert.ok(existsSync(collected.factsPath));
      assert.equal(collected.facts.edits.length, 1);
      assert.equal(collected.facts.edits[0].file, "scripts/new-helper.mjs");
      assert.equal(validateFacts(collected.facts).ok, true);

      const failedCollected = collectProofFacts(root, {
        branch: "feat/sample",
        status: "fail",
        failedStep: "mutations",
        runnerSessionId: "ses_build",
        generatedAt: "2026-12-21T03:05:00.000Z",
        coverageResult: {
          ok: true,
          skipped: false,
          statementPct: 95,
          minStatementPct: 90,
          coveredStatements: 19,
          totalStatements: 20,
          branchPct: 80,
          minBranchPct: 80,
          coveredBranches: 4,
          totalBranches: 5,
          unexecutedFiles: [],
          uncoveredEntries: [
            {
              file: "services/api/src/guard.ts",
              line: 12,
              kind: "branch",
              detail: "uncovered else arm",
            },
          ],
          reportPaths: ["artifacts/coverage/services_api/coverage-final.json"],
        },
        mutationResult: {
          ok: false,
          skipped: false,
          scorePct: 50,
          minScorePct: 80,
          detected: 1,
          total: 2,
          errors: ["CompileError in guard.ts"],
          reportPaths: ["artifacts/mutations/services_api/mutation.json"],
        },
      });
      assert.equal(failedCollected.facts.status, "fail");
      assert.equal(failedCollected.facts.failedStep, "mutations");
      assert.equal(failedCollected.facts.coverage.uncovered.length, 1);
      assert.match(
        failedCollected.facts.coverage.uncovered[0].evidenceId,
        /^branch:/u,
      );
      assert.equal(failedCollected.facts.mutations.scorePct, 50);
      assert.equal(failedCollected.facts.mutations.errors, 1);
      assert.equal(failedCollected.facts.timeline.length, 2);
      assert.equal(failedCollected.facts.timeline[1].outcome, "fail");
      assert.equal(validateFacts(failedCollected.facts).ok, true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("proof-validate & verdict derivation", () => {
  it("enforces schema, 100% edit accounting, evidence IDs, self-attestation, and PASS/NEEDS REVIEW/BLOCKED", () => {
    const hash = makeHash("c");
    const root = makeTempDir("tuke-proof-validate-");
    try {
      const bundleDir = join(root, ".verification", hash);
      const imgRel = "artifacts/playwright/desktop-light-home.png";
      const imgAbs = join(bundleDir, imgRel);
      mkdirSync(join(bundleDir, "artifacts/playwright"), { recursive: true });
      const bytes = Buffer.from("png-data");
      writeFileSync(imgAbs, bytes);
      const imgSha = createHash("sha256").update(bytes).digest("hex");

      const facts = {
        schemaVersion: 1,
        treeHash: hash,
        head: "abc123",
        branch: "feat/demo",
        baseRef: "main",
        fileCount: 1,
        generatedAt: "2026-12-21T03:00:00.000Z",
        runnerSessionId: "ses_build",
        status: "pass",
        failedStep: null,
        layers: [
          {
            name: "service-api",
            ring: 2,
            ringLabel: "Ring 2 (existing)",
            fileCount: 1,
          },
        ],
        untouchedLayers: ["components"],
        edits: [
          {
            id: "chg_0123456789ab",
            label: "Edit 1",
            file: "services/api/src/guard.ts",
            layer: "service-api",
            ring: 2,
            changeType: "modified",
            oldStart: 1,
            oldCount: 1,
            newStart: 1,
            newCount: 2,
            lines: [
              {
                ln: 1,
                oldLn: null,
                newLn: 1,
                type: "add",
                code: "+ok",
                covered: true,
              },
            ],
            mutantIds: ["M-01"],
          },
        ],
        evidenceIndex: [
          "mutant:M-01",
          "test:test/guard.test.ts:1",
          "e2e:full-stack.spec.ts",
          "trace:0123456789abcdef0123456789abcdef",
          "loki:tuke-api",
          "preview:desktop-light-home",
          "audit:axe-home",
          "workflow:actionlint",
        ],
        coverage: {
          ok: true,
          skipped: false,
          statementPct: 100,
          minStatementPct: 90,
          coveredStatements: 1,
          totalStatements: 1,
          branchPct: 100,
          minBranchPct: 80,
          coveredBranches: 0,
          totalBranches: 0,
          unexecutedFiles: [],
          uncovered: [],
          reportPaths: [],
        },
        mutations: {
          ok: true,
          skipped: false,
          scorePct: 100,
          minScorePct: 80,
          detected: 1,
          undetected: 0,
          errors: 0,
          total: 1,
          mutants: [
            {
              id: "M-01",
              evidenceId: "mutant:M-01",
              file: "services/api/src/guard.ts",
              line: 1,
              column: 1,
              mutatorName: "EqualityOperator",
              status: "Killed",
              original: "===",
              replacement: "!==",
              killedBy: "test/guard.test.ts:1",
            },
          ],
          reportPaths: [],
        },
        visuals: makeSampleVisuals(imgRel, imgSha),
        telemetry: null,
        timeline: [],
        receipt: {
          schemaVersion: 2,
          treeHash: hash,
          steps: {},
          verifier: null,
        },
      };

      const walkthrough = {
        schemaVersion: 1,
        treeHash: hash,
        generatedAt: "2026-12-21T03:01:00.000Z",
        authorSessionId: "ses_build",
        title: "Guard empty messages",
        lead: "Rejects empty messages cleanly before touching the database.",
        flow: [
          {
            title: "Handler",
            sub: "services/api",
            note: "Trim guard",
            tone: "neutral",
          },
        ],
        claims: [
          {
            id: "c-empty",
            status: "verified",
            title: "Empty messages rejected",
            summary: "Killed mutant confirms guard runs.",
            evidenceIds: ["test:test/guard.test.ts:1"],
            chapterId: "ch-guard",
            proofNote: "Mutant M-01 killed by guard test.",
          },
        ],
        chapters: [
          {
            id: "ch-guard",
            order: 1,
            title: "Trim guard",
            prose: "Rejects whitespace drafts before database allocation.",
            editIds: ["chg_0123456789ab"],
          },
        ],
      };

      const { attestation, receipt } = makePassAttestationAndReceipt({
        hash,
        attestedAt: "2026-12-21T03:02:00.000Z",
        summary: "All gates green and separate-session review passed.",
        evidenceIds: ["test:test/guard.test.ts:1"],
      });

      assert.equal(validateFacts(facts).ok, true);
      assert.equal(validateWalkthrough(walkthrough, facts).ok, true);
      assert.equal(validateAttestation(attestation, facts).ok, true);

      // PASS
      assert.equal(
        deriveProofVerdict({
          facts,
          walkthrough,
          attestation,
          receipt,
          bundleDir,
        }).verdict,
        "PASS",
      );

      // BLOCKED: facts.status "pass" with non-null failedStep
      const contradictoryFacts = { ...facts, failedStep: "e2e" };
      assert.equal(validateFacts(contradictoryFacts).ok, false);
      assert.equal(
        deriveProofVerdict({
          facts: contradictoryFacts,
          walkthrough,
          attestation,
          receipt,
          bundleDir,
        }).verdict,
        "BLOCKED",
      );

      // BLOCKED: invalid facts hash and empty edit lines
      assert.equal(validateFacts({ ...facts, treeHash: "bad" }).ok, false);
      assert.equal(
        validateFacts({
          ...facts,
          edits: [{ ...facts.edits[0], lines: [] }],
        }).ok,
        false,
      );

      // NEEDS REVIEW (surviving mutant)
      const reviewFacts = {
        ...facts,
        mutations: { ...facts.mutations, undetected: 1 },
      };
      assert.equal(
        deriveProofVerdict({
          facts: reviewFacts,
          walkthrough,
          attestation,
          receipt,
          bundleDir,
        }).verdict,
        "NEEDS REVIEW",
      );

      // BLOCKED: unexplained edit, duplicate editId across chapters, unknown chapterId, invalid targetSection
      const missingEdit = { ...walkthrough, chapters: [] };
      assert.equal(validateWalkthrough(missingEdit, facts).ok, false);

      const dupEditChapters = {
        ...walkthrough,
        chapters: [
          walkthrough.chapters[0],
          {
            id: "ch-dup",
            order: 2,
            title: "Duplicate chapter",
            prose: "Claims the exact same edit a second time.",
            editIds: ["chg_0123456789ab"],
          },
        ],
      };
      assert.equal(validateWalkthrough(dupEditChapters, facts).ok, false);

      const badChapterClaim = {
        ...walkthrough,
        claims: [{ ...walkthrough.claims[0], chapterId: "ch-missing" }],
      };
      assert.equal(validateWalkthrough(badChapterClaim, facts).ok, false);

      // BLOCKED: missing or non-string/non-null authorSessionId
      const missingAuthor = { ...walkthrough };
      delete missingAuthor.authorSessionId;
      assert.equal(validateWalkthrough(missingAuthor, facts).ok, false);
      assert.equal(
        validateWalkthrough({ ...walkthrough, authorSessionId: 123 }, facts).ok,
        false,
      );
      assert.equal(
        validateWalkthrough({ ...walkthrough, authorSessionId: null }, facts)
          .ok,
        true,
      );

      const badSection = {
        ...walkthrough,
        attentionItems: [
          { text: "Check visual spacing", targetSection: "bogus" },
        ],
      };
      assert.equal(validateWalkthrough(badSection, facts).ok, false);

      // BLOCKED: unknown evidence ID
      const badEv = {
        ...walkthrough,
        claims: [
          { ...walkthrough.claims[0], evidenceIds: ["test:missing.test.ts:1"] },
        ],
      };
      assert.equal(validateWalkthrough(badEv, facts).ok, false);

      // BLOCKED: non-portable mutant:* evidence ID in walkthrough claims (even when present in facts.evidenceIndex)
      const nonPortableClaim = {
        ...walkthrough,
        claims: [{ ...walkthrough.claims[0], evidenceIds: ["mutant:M-01"] }],
      };
      const nonPortableClaimRes = validateWalkthrough(nonPortableClaim, facts);
      assert.equal(nonPortableClaimRes.ok, false);
      assert.ok(
        nonPortableClaimRes.errors.some(
          (err) =>
            err.includes("c-empty") &&
            err.includes("mutant:M-01") &&
            err.includes("test:*") &&
            err.includes("workflow:*"),
        ),
      );

      // PASS: all portable prefixes accepted in walkthrough claims
      const allPortableClaim = {
        ...walkthrough,
        claims: [
          {
            ...walkthrough.claims[0],
            evidenceIds: [
              "test:test/guard.test.ts:1",
              "e2e:full-stack.spec.ts",
              "trace:0123456789abcdef0123456789abcdef",
              "loki:tuke-api",
              "preview:desktop-light-home",
              "audit:axe-home",
              "workflow:actionlint",
            ],
          },
        ],
      };
      assert.equal(validateWalkthrough(allPortableClaim, facts).ok, true);

      // BLOCKED: non-portable mutant:* evidence ID in attestation scorecard
      const nonPortableAtt = {
        ...attestation,
        scorecard: makePassingScorecard(["mutant:M-01"]),
      };
      const nonPortableAttRes = validateAttestation(nonPortableAtt, facts);
      assert.equal(nonPortableAttRes.ok, false);
      assert.ok(
        nonPortableAttRes.errors.some(
          (err) =>
            err.includes("spec_fidelity") &&
            err.includes("mutant:M-01") &&
            err.includes("test:*"),
        ),
      );

      // BLOCKED: self-attestation
      const selfAtt = { ...attestation, sessionId: "ses_build" };
      assert.equal(validateAttestation(selfAtt, facts).ok, false);

      // BLOCKED: duplicate scorecard evidenceIds
      const dupScorecardEv = {
        ...attestation,
        scorecard: makePassingScorecard([
          "test:test/guard.test.ts:1",
          "test:test/guard.test.ts:1",
        ]),
      };
      assert.equal(validateAttestation(dupScorecardEv, facts).ok, false);

      // BLOCKED: PASS with WAIT scorecard item
      const waitScorecard = makePassingScorecard([
        "test:test/guard.test.ts:1",
      ]).map((row) =>
        row.key === "visual_telemetry" ? { ...row, status: "WAIT" } : row,
      );
      const waitAtt = { ...attestation, scorecard: waitScorecard };
      assert.equal(validateAttestation(waitAtt, facts).ok, false);
      assert.equal(
        deriveProofVerdict({
          facts,
          walkthrough,
          attestation: waitAtt,
          receipt,
          bundleDir,
        }).verdict,
        "BLOCKED",
      );

      // BLOCKED: receipt.verifier.attestedAt mismatch
      const staleReceipt = {
        ...receipt,
        verifier: {
          ...receipt.verifier,
          attestedAt: "2026-12-21T03:99:00.000Z",
        },
      };
      const mismatchRes = deriveProofVerdict({
        facts,
        walkthrough,
        attestation,
        receipt: staleReceipt,
        bundleDir,
      });
      assert.equal(mismatchRes.verdict, "BLOCKED");
      assert.ok(
        mismatchRes.errors.some((e) =>
          e.includes("receipt.verifier.attestedAt"),
        ),
      );

      // BLOCKED: attestation status FAIL
      const failAtt = { ...attestation, status: "FAIL" };
      assert.equal(
        deriveProofVerdict({
          facts,
          walkthrough,
          attestation: failAtt,
          receipt: {
            ...receipt,
            verifier: { ...receipt.verifier, status: "FAIL" },
          },
          bundleDir,
        }).verdict,
        "BLOCKED",
      );

      // BLOCKED: PASS with blocking findings
      const badPass = {
        ...attestation,
        blockingFindings: [
          {
            location: "services/api/src/guard.ts:1",
            category: "spec",
            summary: "Missing trim check",
            requiredEvidence: "Add failing whitespace test",
          },
        ],
      };
      assert.equal(validateAttestation(badPass, facts).ok, false);

      // BLOCKED: missing bundle facts.json
      assert.equal(
        validateProofBundleDir(join(root, "nonexistent")).verdict,
        "BLOCKED",
      );

      // BLOCKED: tampered screenshot sha256 on disk
      writeFileSync(join(bundleDir, "facts.json"), JSON.stringify(facts));
      writeFileSync(
        join(bundleDir, "walkthrough.json"),
        JSON.stringify(walkthrough),
      );
      writeFileSync(
        join(bundleDir, "attestation.json"),
        JSON.stringify(attestation),
      );
      assert.equal(
        validateProofBundleDir(bundleDir, { receipt }).verdict,
        "PASS",
      );
      writeFileSync(imgAbs, Buffer.from("tampered-bytes"));
      const tampered = validateProofBundleDir(bundleDir, { receipt });
      assert.equal(tampered.verdict, "BLOCKED");
      assert.ok(tampered.errors.some((e) => e.includes("SHA-256 mismatch")));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("structured verifier attestation", () => {
  it("validates, persists .verification/<treeHash>/attestation.json, mirrors receipt v2, and blocks forgery", () => {
    const repo = makeTempDir("tuke-structured-attest-");
    try {
      initProofGitRepo(repo, "export const ok = true;\n");

      const snapshot = computeWorkingTreeHash(repo);
      const { facts } = collectProofFacts(repo, {
        snapshot,
        branch: "main",
        status: "pass",
        runnerSessionId: "ses_build",
        generatedAt: "2026-12-21T03:00:00.000Z",
      });
      writeVerifyReceipt(repo, {
        snapshot,
        runnerSessionId: "ses_build",
        proof: { factsPath: `.verification/${snapshot.treeHash}/facts.json` },
      });

      const validAtt = {
        schemaVersion: 1,
        status: "PASS",
        treeHash: snapshot.treeHash,
        sessionId: "ses_verify",
        attestedAt: "2026-12-21T03:05:00.000Z",
        summary: "Structured attestation passed all four scorecard dimensions.",
        scorecard: makePassingScorecard([]),
        blockingFindings: [],
        nonBlockingNotes: [],
      };

      // Reject self-attestation matching runnerSessionId
      assert.equal(
        attestVerifyReceipt(repo, {
          sessionId: "ses_build",
          attestation: { ...validAtt, sessionId: "ses_build" },
        }).ok,
        false,
      );

      // Reject sessionId forgery inside JSON vs OPENCODE_SESSION_ID
      assert.equal(
        attestVerifyReceipt(repo, {
          sessionId: "ses_verify",
          attestation: { ...validAtt, sessionId: "ses_spoof" },
        }).ok,
        false,
      );

      // Reject conflicting --verdict flag vs attestation.status
      assert.equal(
        attestVerifyReceipt(repo, {
          sessionId: "ses_verify",
          verdict: "FAIL",
          attestation: validAtt,
        }).ok,
        false,
      );

      // Reject stale treeHash
      assert.equal(
        attestVerifyReceipt(repo, {
          sessionId: "ses_verify",
          attestation: { ...validAtt, treeHash: makeHash("0") },
        }).ok,
        false,
      );

      // Reject invalid scorecard (PASS + WAIT)
      const waitAtt = {
        ...validAtt,
        scorecard: makePassingScorecard([]).map((row) =>
          row.key === "spec_fidelity" ? { ...row, status: "WAIT" } : row,
        ),
      };
      assert.equal(
        attestVerifyReceipt(repo, {
          sessionId: "ses_verify",
          attestation: waitAtt,
        }).ok,
        false,
      );

      // Reject unknown evidenceId against facts.json
      assert.equal(
        attestVerifyReceipt(repo, {
          sessionId: "ses_verify",
          attestation: {
            ...validAtt,
            scorecard: makePassingScorecard(["test:missing.test.ts:1"]),
          },
        }).ok,
        false,
      );

      // Reject malformed JSON file
      const tmpAttDir = join(repo, ".verification", "test-inputs");
      mkdirSync(tmpAttDir, { recursive: true });
      const badJsonPath = join(tmpAttDir, "bad-attestation.json");
      writeFileSync(badJsonPath, "{not-json", "utf8");
      assert.equal(
        attestVerifyReceipt(repo, {
          sessionId: "ses_verify",
          attestationPath: badJsonPath,
        }).ok,
        false,
      );

      // Accept valid structured attestation via file path
      const attInputPath = join(tmpAttDir, "input-attestation.json");
      writeFileSync(attInputPath, JSON.stringify(validAtt), "utf8");
      const okRes = attestVerifyReceipt(repo, {
        sessionId: "ses_verify",
        attestationPath: attInputPath,
      });
      assert.equal(okRes.ok, true);
      assert.equal(
        okRes.attestationRelPath,
        `.verification/${snapshot.treeHash}/attestation.json`,
      );
      assert.equal(existsSync(okRes.attestationPath), true);
      assert.equal(okRes.receipt.verifier.status, "PASS");
      assert.equal(okRes.receipt.verifier.attestedAt, validAtt.attestedAt);
      assert.equal(
        okRes.receipt.proof.factsPath,
        `.verification/${snapshot.treeHash}/facts.json`,
      );
      assert.equal(
        okRes.receipt.proof.attestationPath,
        okRes.attestationRelPath,
      );
      assert.equal(validateAttestation(validAtt, facts).ok, true);

      // Re-writing receipt for same treeHash preserves verifier + proof.attestationPath
      const rewritten = writeVerifyReceipt(repo, {
        snapshot,
        runnerSessionId: "ses_build",
        proof: { factsPath: `.verification/${snapshot.treeHash}/facts.json` },
      });
      assert.equal(rewritten.verifier.status, "PASS");
      assert.equal(
        rewritten.proof.attestationPath,
        `.verification/${snapshot.treeHash}/attestation.json`,
      );

      // Record FAIL structured attestation cleanly
      const failAtt = {
        ...validAtt,
        status: "FAIL",
        summary: "Blocking finding detected in handler validation.",
        scorecard: makePassingScorecard([]).map((row) =>
          row.key === "spec_fidelity" ? { ...row, status: "FAIL" } : row,
        ),
        blockingFindings: [
          {
            location: "app.ts:1",
            category: "spec",
            summary: "Missing boundary check.",
            requiredEvidence: "Add failing boundary test.",
          },
        ],
      };
      const failRes = attestVerifyReceipt(repo, {
        sessionId: "ses_verify",
        attestation: failAtt,
      });
      assert.equal(failRes.ok, true);
      assert.equal(failRes.receipt.verifier.status, "FAIL");

      // Legacy overwrite clears stale proof.attestationPath
      const legacyOverwrite = attestVerifyReceipt(repo, {
        sessionId: "ses_verify",
        verdict: "FAIL",
        summary: "Legacy override after failure",
      });
      assert.equal(legacyOverwrite.ok, true);
      assert.equal(legacyOverwrite.receipt.verifier.status, "FAIL");
      assert.equal(legacyOverwrite.receipt.proof?.attestationPath, undefined);
      assert.equal(
        legacyOverwrite.receipt.proof?.factsPath,
        `.verification/${snapshot.treeHash}/facts.json`,
      );

      // Falsy JSON payload (null) and empty --attestation= must fail closed
      assert.equal(
        attestVerifyReceipt(repo, {
          sessionId: "ses_verify",
          verdict: "PASS",
          attestation: null,
        }).ok,
        false,
      );
      assert.equal(
        attestVerifyReceipt(repo, {
          sessionId: "ses_verify",
          verdict: "PASS",
          attestationPath: "",
        }).ok,
        false,
      );

      // CLI --attestation - (stdin) tests
      const scriptAbs = resolve(import.meta.dirname, "verify-receipt.mjs");
      const runCli = (args, input) =>
        spawnSync(process.execPath, [scriptAbs, "attest", "--", ...args], {
          cwd: repo,
          input,
          encoding: "utf8",
          env: { ...process.env, OPENCODE_SESSION_ID: "ses_verify" },
        });

      const cliNull = runCli(
        ["--verdict", "PASS", "--attestation", "-"],
        "null",
      );
      assert.equal(cliNull.status, 1);

      const cliEmpty = runCli(["--verdict", "PASS", "--attestation="], "");
      assert.equal(cliEmpty.status, 1);

      const cliBadJson = runCli(["--attestation", "-"], "{bad");
      assert.equal(cliBadJson.status, 1);

      const cliPass = runCli(["--attestation", "-"], JSON.stringify(validAtt));
      assert.equal(cliPass.status, 0);
      assert.match(cliPass.stdout, /saved \.verification\//u);

      const cliFail = runCli(["--attestation", "-"], JSON.stringify(failAtt));
      assert.equal(cliFail.status, 0);
      assert.match(cliFail.stdout, /\(FAIL,/u);

      // Missing declared facts.json must fail closed instead of skipping evidenceIds check
      rmSync(join(repo, ".verification", snapshot.treeHash, "facts.json"));
      const missingFactsRes = attestVerifyReceipt(repo, {
        sessionId: "ses_verify",
        attestation: {
          ...validAtt,
          scorecard: makePassingScorecard(["test:missing.test.ts:1"]),
        },
      });
      assert.equal(missingFactsRes.ok, false);
      assert.match(missingFactsRes.reason, /Missing facts\.json/u);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("proof-render", () => {
  const makeSkippedCheckStats = () => ({
    coverage: {
      ok: true,
      skipped: true,
      statementPct: 100,
      minStatementPct: 90,
      coveredStatements: 0,
      totalStatements: 0,
      branchPct: 100,
      minBranchPct: 80,
      coveredBranches: 0,
      totalBranches: 0,
      unexecutedFiles: [],
      uncovered: [],
      reportPaths: [],
    },
    mutations: {
      ok: true,
      skipped: true,
      scorePct: 100,
      minScorePct: 80,
      detected: 0,
      undetected: 0,
      errors: 0,
      total: 0,
      mutants: [],
      reportPaths: [],
    },
  });

  it("escapes script tags safely, inlines verified PNG screenshots, and stays self-contained offline", () => {
    const escaped = serializeJsonForScript({
      evil: "</script><img src=x>",
      sep: "a\u2028b\u2029c",
    });
    assert.equal(escaped.includes("</script>"), false);
    assert.equal(escaped.includes("\\u003c/script>"), true);
    assert.equal(escaped.includes("\\u2028"), true);
    assert.equal(escaped.includes("\\u2029"), true);

    const repoRoot = resolve(import.meta.dirname, "..");
    const styles = extractPrototypeStyles(repoRoot);
    assert.ok(styles.includes(".proof-ledger"));
    assert.ok(styles.includes(".preview-image-wrap"));

    const root = makeTempDir("tuke-proof-render-");
    try {
      const hash = makeHash("d");
      const bundleDir = join(root, ".verification", hash);
      const pwDir = join(bundleDir, "artifacts/playwright");
      mkdirSync(pwDir, { recursive: true });
      const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
      const pngSha = createHash("sha256").update(pngBytes).digest("hex");
      writeFileSync(join(pwDir, "desktop-light-home.png"), pngBytes);

      const facts = {
        schemaVersion: 1,
        treeHash: hash,
        head: "abc1234567890",
        branch: "feat/render-test",
        baseRef: "main",
        fileCount: 1,
        generatedAt: "2026-12-21T04:10:00.000Z",
        runnerSessionId: "ses_build",
        status: "pass",
        failedStep: null,
        layers: [
          {
            name: "scripts",
            ring: 3,
            ringLabel: "Ring 3 (shared shell/tooling)",
            fileCount: 1,
          },
        ],
        untouchedLayers: ["components"],
        edits: [
          {
            id: "chg_abcdef012345",
            label: "Edit 1",
            file: "scripts/proof-render.mjs",
            layer: "scripts",
            ring: 3,
            changeType: "added",
            oldStart: 0,
            oldCount: 0,
            newStart: 1,
            newCount: 300,
            lines: [
              {
                ln: 1,
                oldLn: null,
                newLn: 1,
                type: "add",
                code: "+export const ok = true;",
                covered: true,
              },
            ],
            mutantIds: [],
          },
        ],
        evidenceIndex: ["preview:desktop-light-home"],
        ...makeSkippedCheckStats(),
        visuals: makeSampleVisuals(
          "artifacts/playwright/desktop-light-home.png",
          pngSha,
        ),
        telemetry: null,
        timeline: [],
        receipt: {
          schemaVersion: 2,
          treeHash: hash,
          steps: {},
          verifier: null,
        },
      };

      writeFileSync(join(bundleDir, "facts.json"), JSON.stringify(facts));

      // Without walkthrough or attestation: honestly BLOCKED with unexplained edits chapter
      const blockedView = buildProofViewModel({ facts, bundleDir });
      assert.equal(blockedView.verdict, "BLOCKED");
      assert.equal(blockedView.chapters.length, 1);
      assert.equal(blockedView.chapters[0].unexplained, true);
      assert.ok(
        blockedView.visuals.captures[0].dataUrl.startsWith(
          "data:image/png;base64,",
        ),
      );

      const html = renderProofHtml(blockedView, { styles });
      assert.equal(html.includes("<script src="), false);
      assert.equal(html.includes("<link href="), false);
      assert.equal(html.includes("—"), false);
      assert.equal(/\bhunks?\b/iu.test(html), false);
      assert.ok(html.includes("data:image/png;base64,"));
      assert.ok(html.includes("Preview capped at first"));

      // Full PASS bundle written to disk via renderProofBundle
      const walkthrough = {
        schemaVersion: 1,
        treeHash: hash,
        generatedAt: "2026-12-21T04:11:00.000Z",
        authorSessionId: "ses_build",
        title: "Add HTML dashboard renderer",
        lead: "Renders facts, walkthrough, and attestation into a single offline HTML file.",
        flow: [
          {
            title: "facts.json",
            sub: "Stage 1",
            note: "Machine evidence",
            tone: "neutral",
          },
          {
            title: "index.html",
            sub: "Stage 3",
            note: "Offline dashboard",
            tone: "neutral",
          },
        ],
        claims: [
          {
            id: "c-inline-img",
            status: "verified",
            title: "Screenshots inline as base64 data URLs",
            summary: "No broken external image links offline.",
            evidenceIds: ["preview:desktop-light-home"],
            chapterId: "ch-render",
            proofNote: "Verified SHA-256 before base64 encoding.",
          },
        ],
        chapters: [
          {
            id: "ch-render",
            order: 1,
            title: "HTML renderer",
            prose: "Joins deterministic facts with human prose safely.",
            editIds: ["chg_abcdef012345"],
          },
        ],
      };
      const { attestation, receipt } = makePassAttestationAndReceipt({
        hash,
        attestedAt: "2026-12-21T04:12:00.000Z",
        summary: "Rendered dashboard is accurate, offline, and verified.",
        evidenceIds: ["preview:desktop-light-home"],
      });

      const renderedPass = renderProofBundle(repoRoot, bundleDir, {
        walkthrough,
        attestation,
        receipt,
      });
      assert.equal(renderedPass.verdict, "PASS");
      assert.equal(existsSync(renderedPass.htmlPath), true);
      assert.equal(renderedPass.viewModel.explainedCount, 1);

      // Tampered screenshot surfaces integrityError and blocks PASS
      writeFileSync(join(pwDir, "desktop-light-home.png"), Buffer.from("bad"));
      const tamperedRender = renderProofBundle(repoRoot, bundleDir, {
        walkthrough,
        attestation,
        receipt,
      });
      assert.equal(tamperedRender.verdict, "BLOCKED");
      assert.match(
        tamperedRender.viewModel.visuals.captures[0].integrityError,
        /SHA-256 mismatch/u,
      );

      // Forged verdict fields must be ignored; XSS payloads must be escaped in HTML + script JSON
      const forgedFacts = {
        ...facts,
        verdict: "PASS",
        edits: [
          {
            ...facts.edits[0],
            lines: [
              {
                ln: 1,
                oldLn: null,
                newLn: 1,
                type: "add",
                code: "+const s = '</script><img src=x onerror=alert(1)>';",
                covered: true,
              },
            ],
          },
        ],
        telemetry: {
          errorSpanCount: 0,
          exceptionLogCount: 0,
          services: ["tuke-web", "tuke-api"],
          traces: [
            {
              traceId: "1234567890abcdef1234567890abcdef",
              evidenceId: "trace:1234567890abcdef1234567890abcdef",
              totalMs: 12,
              services: ["tuke-web", "tuke-api"],
              spans: [
                {
                  id: "s1",
                  parentSpanId: null,
                  service: "tuke-web",
                  name: "GET /.well-known/healthy",
                  startPct: 0,
                  widthPct: 100,
                  durationMs: 12,
                  kind: "ok",
                  detail: "SPAN_KIND_CLIENT",
                },
              ],
              errorSpans: [],
              artifactPath: "artifacts/telemetry/tempo-1234.json",
            },
          ],
          logs: [
            {
              query: '{service_name="tuke-web"}',
              timestampNs: "1797824188034429087",
              service: "tuke-web",
              level: "info",
              line: "kind=event event_name=session_resume",
              isException: false,
            },
          ],
          lokiArtifactPaths: ["artifacts/telemetry/loki-faro.json"],
        },
      };
      const xssWt = {
        ...walkthrough,
        verdict: "PASS",
        title: "Render </script><svg onload=alert(1)>",
        lead: "Lead with <img src=x onerror=alert(1)> payload.",
      };
      const xssView = buildProofViewModel({
        facts: forgedFacts,
        walkthrough: xssWt,
        attestation: null,
        receipt: null,
        bundleDir,
      });
      assert.equal(xssView.verdict, "BLOCKED");
      assert.equal(xssView.metrics[1].tone, "neutral");
      assert.equal(xssView.metrics[2].tone, "neutral");
      assert.equal(xssView.telemetry.traces.length, 1);
      assert.equal(xssView.telemetry.logs.length, 1);

      const xssHtml = renderProofHtml(xssView, { styles });
      assert.equal(xssHtml.includes("</script><img"), false);
      assert.equal(xssHtml.includes("<svg onload=alert(1)>"), false);
      assert.equal(xssHtml.includes("<img src=x onerror=alert(1)>"), false);
      assert.ok(xssHtml.includes("\\u003c/script>"));
      assert.ok(xssHtml.includes("1234567890abcdef1234567890abcdef"));
      assert.ok(xssHtml.includes("event_name=session_resume"));

      // Stale .cache/verify-receipt.json (different treeHash) must NOT leak into bundle
      mkdirSync(join(root, ".cache"), { recursive: true });
      writeFileSync(
        join(root, ".cache/verify-receipt.json"),
        JSON.stringify({
          schemaVersion: 2,
          treeHash: makeHash("f"),
          verifier: null,
        }),
      );
      const isolatedBundle = renderProofBundle(root, bundleDir, {
        styles,
        walkthrough,
        attestation: null,
      });
      assert.equal(isolatedBundle.viewModel.receipt.treeHash, hash);
      assert.equal(
        isolatedBundle.viewModel.attention.items.some((i) =>
          i.text.includes("receipt.treeHash"),
        ),
        false,
      );

      // VS Code deep-link repoRoot binding, portable repoRoot: null, and custom outPath htmlRelPath
      assert.equal(isolatedBundle.viewModel.binding.repoRoot, root);
      const customOut = renderProofBundle(root, bundleDir, {
        styles,
        walkthrough,
        attestation: null,
        repoRoot: null,
        outPath: "custom/report.html",
      });
      assert.equal(customOut.viewModel.binding.repoRoot, null);
      assert.equal(customOut.htmlRelPath, "custom/report.html");
      assert.equal(existsSync(join(root, "custom/report.html")), true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reports walkthroughValidation in renderProofBundle and exits non-zero in runProofRenderCli on missing or invalid walkthrough.json", () => {
    const root = makeTempDir("tuke-proof-render-cli-");
    try {
      const hash = makeHash("a");
      const bundleDir = join(root, ".verification", hash);
      mkdirSync(bundleDir, { recursive: true });
      const facts = {
        schemaVersion: 1,
        treeHash: hash,
        head: "abc1234",
        branch: "devex/proof-render",
        baseRef: "origin/main",
        fileCount: 1,
        generatedAt: "2026-12-22T15:00:00.000Z",
        runnerSessionId: "ses_build",
        status: "pass",
        failedStep: null,
        layers: [
          { name: "scripts", ring: 3, ringLabel: "tooling", fileCount: 1 },
        ],
        untouchedLayers: ["apps/web"],
        edits: [
          {
            id: "chg_0123456789ab",
            label: "Edit 1",
            file: "scripts/proof-render.mjs",
            layer: "scripts",
            ring: 3,
            changeType: "modified",
            newStart: 1,
            newCount: 2,
            lines: ["+const a = 1;"],
            mutantIds: [],
          },
        ],
        evidenceIndex: ["test:scripts/proof.test.mjs:1"],
        ...makeSkippedCheckStats(),
        visuals: null,
        telemetry: null,
        timeline: [],
        receipt: { schemaVersion: 2, treeHash: hash, verifier: null },
      };
      writeFileSync(join(bundleDir, "facts.json"), JSON.stringify(facts));

      const makeIo = () => {
        let out = "";
        let err = "";
        return {
          stdout: { write: (s) => (out += s) },
          stderr: { write: (s) => (err += s) },
          read: () => ({ out, err }),
        };
      };

      // Missing receipt with `latest` exits 1
      const noReceiptIo = makeIo();
      assert.equal(runProofRenderCli(["latest"], root, noReceiptIo), 1);
      assert.ok(noReceiptIo.read().err.includes("Usage:"));

      // Unknown flag exits 1
      const badFlagIo = makeIo();
      assert.equal(runProofRenderCli(["--bogus"], root, badFlagIo), 1);
      assert.ok(badFlagIo.read().err.includes("Unknown option: --bogus"));

      mkdirSync(join(root, ".cache"), { recursive: true });
      writeFileSync(
        join(root, ".cache/verify-receipt.json"),
        JSON.stringify({ schemaVersion: 2, treeHash: hash, verifier: null }),
      );

      // Missing walkthrough.json: renderProofBundle reports missing without throwing, CLI exits 1
      const missingRes = renderProofBundle(root, hash);
      assert.equal(missingRes.walkthroughValidation.status, "missing");
      assert.equal(missingRes.walkthroughValidation.ok, false);
      assert.equal(existsSync(missingRes.htmlPath), true);

      const missingIo = makeIo();
      assert.equal(runProofRenderCli([], root, missingIo), 1);
      assert.ok(missingIo.read().err.includes("--allow-missing-walkthrough"));

      const allowMissingIo = makeIo();
      assert.equal(
        runProofRenderCli(
          ["latest", "--allow-missing-walkthrough", "--out", "out.html"],
          root,
          allowMissingIo,
        ),
        0,
      );
      assert.equal(existsSync(join(root, "out.html")), true);

      // Malformed JSON walkthrough.json exits 1 with parse error on stderr
      writeFileSync(join(bundleDir, "walkthrough.json"), "{bad-json");
      const brokenIo = makeIo();
      assert.equal(runProofRenderCli([hash], root, brokenIo), 1);
      assert.ok(
        brokenIo.read().err.includes("walkthrough.json is not valid JSON"),
      );

      // Schema-invalid walkthrough.json (247-char attentionItem) exits 1 and prints details
      const validWalkthrough = {
        schemaVersion: 1,
        treeHash: hash,
        generatedAt: "2026-12-22T15:01:00.000Z",
        authorSessionId: "ses_build",
        title: "Validate walkthrough on render",
        lead: "Validates walkthrough.json during pnpm proof:render so errors surface immediately.",
        attentionItems: [],
        flow: [],
        claims: [
          {
            id: "c-validate",
            status: "verified",
            title: "Validates walkthrough",
            summary: "Exits non-zero when walkthrough.json is invalid.",
            evidenceIds: ["test:scripts/proof.test.mjs:1"],
            chapterId: "ch-main",
            proofNote: "Covered by CLI unit and subprocess tests.",
          },
        ],
        chapters: [
          {
            id: "ch-main",
            order: 1,
            title: "Proof render validation",
            prose: "Checks walkthrough.json schema and edit coverage.",
            editIds: ["chg_0123456789ab"],
          },
        ],
      };
      const tooLongWalkthrough = {
        ...validWalkthrough,
        attentionItems: [{ text: "x".repeat(247) }],
      };
      writeFileSync(
        join(bundleDir, "walkthrough.json"),
        JSON.stringify(tooLongWalkthrough),
      );
      const invalidIo = makeIo();
      assert.equal(runProofRenderCli([hash], root, invalidIo), 1);
      assert.ok(invalidIo.read().err.includes("5..240 chars"));
      assert.equal(existsSync(join(bundleDir, "index.html")), true);

      // Subprocess check against real CLI entrypoint (invalid -> exit 1)
      const scriptPath = resolve("scripts/proof-render.mjs");
      const badProc = spawnSync("node", [scriptPath, hash], {
        cwd: root,
        encoding: "utf8",
      });
      assert.equal(badProc.status, 1);
      assert.ok(badProc.stderr.includes("Invalid walkthrough.json"));

      // Valid walkthrough.json without attestation.json -> exit 0 (BLOCKED HTML still rendered)
      writeFileSync(
        join(bundleDir, "walkthrough.json"),
        JSON.stringify(validWalkthrough),
      );
      const validIo = makeIo();
      assert.equal(runProofRenderCli([hash], root, validIo), 0);
      assert.ok(
        validIo.read().out.includes("walkthrough.json valid (1/1 edits"),
      );
      assert.ok(validIo.read().out.includes("(BLOCKED)"));

      const goodProc = spawnSync("node", [scriptPath, hash], {
        cwd: root,
        encoding: "utf8",
      });
      assert.equal(goodProc.status, 0);
      assert.ok(goodProc.stdout.includes("walkthrough.json valid"));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("serve-proof", () => {
  it("resolves latest/explicit proof HTML, rejects path traversal, lists network URLs, and serves only / and /index.html", async () => {
    const root = makeTempDir("tuke-serve-proof-");
    try {
      const hash = makeHash("9");
      const htmlDir = join(root, ".verification", hash);
      mkdirSync(htmlDir, { recursive: true });
      const htmlPath = join(htmlDir, "index.html");
      writeFileSync(htmlPath, "<!doctype html><h1>Change Proof</h1>", "utf8");

      // Falls back to newest .verification/*/index.html when no receipt exists
      assert.equal(resolveProofHtmlPath(root, "latest"), htmlPath);
      assert.equal(resolveProofHtmlPath(root, hash), htmlPath);

      // Uses receipt pointer when present
      mkdirSync(join(root, ".cache"), { recursive: true });
      writeFileSync(
        join(root, ".cache/verify-receipt.json"),
        JSON.stringify({
          schemaVersion: 2,
          treeHash: hash,
          proof: { dashboardPath: `.verification/${hash}/index.html` },
        }),
      );
      assert.equal(resolveProofHtmlPath(root, "latest"), htmlPath);

      // Rejects traversal and missing hashes
      assert.throws(() => resolveProofHtmlPath(root, "../etc"));
      assert.throws(() => resolveProofHtmlPath(root, makeHash("0")));

      // Formats local + non-internal IPv4 network URLs
      const urls = getNetworkUrls(4321, {
        lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
        eth0: [
          { address: "192.168.1.42", family: "IPv4", internal: false },
          { address: "fe80::1", family: "IPv6", internal: false },
        ],
        tailscale0: [
          { address: "100.64.0.7", family: "IPv4", internal: false },
        ],
      });
      assert.deepEqual(urls, [
        "http://localhost:4321/",
        "http://192.168.1.42:4321/",
        "http://100.64.0.7:4321/",
      ]);

      // Serves HTML on / and /index.html and returns 404 elsewhere
      await withProofHttpServer(htmlPath, undefined, async (port) => {
        const rootRes = await fetch(`http://127.0.0.1:${port}/`);
        assert.equal(rootRes.status, 200);
        assert.ok(
          (rootRes.headers.get("content-type") ?? "").includes("text/html"),
        );
        assert.equal(
          await rootRes.text(),
          "<!doctype html><h1>Change Proof</h1>",
        );

        const headRes = await fetch(`http://127.0.0.1:${port}/index.html`, {
          method: "HEAD",
        });
        assert.equal(headRes.status, 200);

        const missingRes = await fetch(`http://127.0.0.1:${port}/secret`);
        assert.equal(missingRes.status, 404);
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("enforces walkthrough.json in agent receipt checks and auto-rerenders index.html on verify:attest and serve-proof", async () => {
    const repo = makeTempDir("tuke-proof-autorerender-");
    try {
      initProofGitRepo(repo, "export const v = 1;\n");

      // Modify app.ts so facts.edits contains a real diff edit
      writeFileSync(join(repo, "app.ts"), "export const v = 2;\n");
      const snapshot = computeWorkingTreeHash(repo);
      const { facts } = collectProofFacts(repo, {
        snapshot,
        branch: "main",
        status: "pass",
        runnerSessionId: "ses_build",
        generatedAt: "2026-12-21T05:00:00.000Z",
      });
      assert.equal(facts.edits.length, 1);

      const receipt = writeVerifyReceipt(repo, {
        snapshot,
        runnerSessionId: "ses_build",
        proof: {
          factsPath: `.verification/${snapshot.treeHash}/facts.json`,
          dashboardPath: `.verification/${snapshot.treeHash}/index.html`,
        },
      });
      const initialRender = renderProofBundle(repo, snapshot.treeHash, {
        receipt,
      });
      assert.equal(initialRender.verdict, "BLOCKED");

      const validAtt = {
        schemaVersion: 1,
        status: "PASS",
        treeHash: snapshot.treeHash,
        sessionId: "ses_verify",
        attestedAt: "2026-12-21T05:05:00.000Z",
        summary: "Verified all mechanical and runtime evidence.",
        scorecard: makePassingScorecard([]),
        blockingFindings: [],
        nonBlockingNotes: [],
      };

      // FAIL attestation succeeds and renders BLOCKED HTML with blockingFindings even when walkthrough.json is missing
      const failAtt = {
        ...validAtt,
        status: "FAIL",
        summary: "Walkthrough is missing or invalid; blocking merge.",
        blockingFindings: [
          {
            location: "walkthrough.json",
            category: "receipt",
            summary: "Explain every changed edit before passing verification.",
            requiredEvidence:
              "Valid walkthrough.json explaining 100% of facts.edits[].",
          },
        ],
      };
      const failMissingWt = attestVerifyReceipt(repo, {
        sessionId: "ses_verify",
        attestation: failAtt,
      });
      assert.equal(failMissingWt.ok, true);
      assert.equal(failMissingWt.dashboardVerdict, "BLOCKED");
      assert.ok(
        readFileSync(failMissingWt.dashboardPath, "utf8").includes(
          "Explain every changed edit before passing verification.",
        ),
      );

      // Attesting PASS before walkthrough.json exists auto-renders index.html (still BLOCKED due to missing walkthrough),
      // and checkVerifyReceipt in agentMode rejects until walkthrough.json explains 100% of facts.edits[]
      const preWtAttest = attestVerifyReceipt(repo, {
        sessionId: "ses_verify",
        attestation: validAtt,
      });
      assert.equal(preWtAttest.ok, true);
      assert.equal(preWtAttest.dashboardVerdict, "BLOCKED");

      const missingWtCheck = checkVerifyReceipt(repo, {
        agentMode: true,
        committerSessionId: "ses_build",
      });
      assert.equal(missingWtCheck.ok, false);
      assert.match(missingWtCheck.reason, /Missing Change Proof walkthrough/u);

      // Incomplete walkthrough.json is rejected by PASS attestation and checkVerifyReceipt,
      // but FAIL attestation still records attestation.json and renders BLOCKED HTML
      const bundleDir = join(repo, ".verification", snapshot.treeHash);
      const wtPath = join(bundleDir, "walkthrough.json");
      writeFileSync(
        wtPath,
        JSON.stringify({
          schemaVersion: 1,
          treeHash: snapshot.treeHash,
          generatedAt: "2026-12-21T05:06:00.000Z",
          authorSessionId: "ses_build",
          title: "Incomplete walkthrough",
          lead: "Missing the required editId from facts.edits.",
          flow: [],
          claims: [],
          chapters: [],
        }),
        "utf8",
      );
      assert.equal(
        attestVerifyReceipt(repo, {
          sessionId: "ses_verify",
          attestation: validAtt,
        }).ok,
        false,
      );
      const invalidWtCheck = checkVerifyReceipt(repo, {
        agentMode: true,
        committerSessionId: "ses_build",
      });
      assert.equal(invalidWtCheck.ok, false);
      assert.match(invalidWtCheck.reason, /Invalid Change Proof walkthrough/u);

      const failIncompleteWt = attestVerifyReceipt(repo, {
        sessionId: "ses_verify",
        attestation: failAtt,
      });
      assert.equal(failIncompleteWt.ok, true);
      assert.equal(failIncompleteWt.dashboardVerdict, "BLOCKED");
      assert.equal(failIncompleteWt.receipt.proof.walkthroughPath, undefined);
      assert.ok(
        readFileSync(failIncompleteWt.dashboardPath, "utf8").includes(
          "Explain every changed edit before passing verification.",
        ),
      );

      // Syntactically invalid walkthrough.json is rejected by PASS attestation,
      // while FAIL attestation succeeds and renders BLOCKED HTML surfacing the parse error
      writeFileSync(wtPath, "{not-valid-json", "utf8");
      assert.equal(
        attestVerifyReceipt(repo, {
          sessionId: "ses_verify",
          attestation: validAtt,
        }).ok,
        false,
      );
      const failSyntaxWt = attestVerifyReceipt(repo, {
        sessionId: "ses_verify",
        attestation: failAtt,
      });
      assert.equal(failSyntaxWt.ok, true);
      assert.equal(failSyntaxWt.dashboardVerdict, "BLOCKED");
      const syntaxHtml = readFileSync(failSyntaxWt.dashboardPath, "utf8");
      assert.ok(syntaxHtml.includes("walkthrough.json is not valid JSON"));
      assert.ok(
        syntaxHtml.includes(
          "Explain every changed edit before passing verification.",
        ),
      );

      const failStatusCheck = checkVerifyReceipt(repo, {
        agentMode: true,
        committerSessionId: "ses_build",
      });
      assert.equal(failStatusCheck.ok, false);
      assert.match(failStatusCheck.reason, /status: FAIL/u);

      // Valid walkthrough explaining 100% of facts.edits[] -> attestVerifyReceipt auto-renders PASS dashboard
      // and checkVerifyReceipt passes in agentMode
      const validWalkthrough = {
        schemaVersion: 1,
        treeHash: snapshot.treeHash,
        generatedAt: "2026-12-21T05:07:00.000Z",
        authorSessionId: "ses_build",
        title: "Bump exported version value",
        lead: "Updates the exported constant in app.ts and verifies receipt wiring.",
        flow: [
          {
            title: "app.ts",
            sub: "Constant update",
            note: "Bumps v from 1 to 2",
            tone: "neutral",
          },
        ],
        claims: [],
        chapters: [
          {
            id: "ch-bump",
            order: 1,
            title: "Update exported constant",
            prose: "Updates v in app.ts so downstream callers see version 2.",
            editIds: [facts.edits[0].id],
          },
        ],
      };
      writeFileSync(wtPath, JSON.stringify(validWalkthrough, null, 2), "utf8");

      const fullAttest = attestVerifyReceipt(repo, {
        sessionId: "ses_verify",
        attestation: validAtt,
      });
      assert.equal(fullAttest.ok, true);
      assert.equal(fullAttest.dashboardVerdict, "PASS");
      assert.equal(
        fullAttest.receipt.proof.walkthroughPath,
        `.verification/${snapshot.treeHash}/walkthrough.json`,
      );
      assert.ok(
        readFileSync(fullAttest.dashboardPath, "utf8").includes(
          "Bump exported version value",
        ),
      );

      const passingCheck = checkVerifyReceipt(repo, {
        agentMode: true,
        committerSessionId: "ses_build",
      });
      assert.equal(passingCheck.ok, true);

      // serve-proof auto-refreshes stale index.html when walkthrough.json is updated on disk
      const htmlPath = fullAttest.dashboardPath;
      const past = new Date("2026-12-21T05:00:00.000Z");
      const future = new Date("2026-12-21T05:10:00.000Z");
      writeFileSync(htmlPath, "<!doctype html><p>stale</p>", "utf8");
      utimesSync(htmlPath, past, past);
      utimesSync(wtPath, future, future);

      await withProofHttpServer(htmlPath, { rootDir: repo }, async (port) => {
        const res = await fetch(`http://127.0.0.1:${port}/`);
        assert.equal(res.status, 200);
        const body = await res.text();
        assert.ok(body.includes("Bump exported version value"));
        assert.equal(refreshProofHtmlIfNeeded(htmlPath, repo), false);
      });
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("proof-summary", () => {
  it("formats a compact digest with edits, coverage, surviving mutants, grouped evidenceIndex, and latest resolution", () => {
    const root = makeTempDir("tuke-proof-summary-");
    try {
      const hash = makeHash("d");
      const bundleDir = join(root, ".verification", hash);
      mkdirSync(bundleDir, { recursive: true });
      mkdirSync(join(root, ".cache"), { recursive: true });

      const sampleFacts = {
        schemaVersion: 1,
        treeHash: hash,
        head: "abcdef1234567890",
        branch: "feat/summary",
        baseRef: "origin/main",
        fileCount: 2,
        generatedAt: "2026-12-21T12:00:00.000Z",
        runnerSessionId: "ses_runner",
        status: "pass",
        failedStep: null,
        layers: [],
        untouchedLayers: [],
        edits: [
          {
            id: "chg_111111111111",
            label: "Edit 1",
            file: "services/api/src/routes.ts",
            layer: "api",
            ring: 1,
            changeType: "modified",
            oldStart: 10,
            oldCount: 2,
            newStart: 10,
            newCount: 6,
            lines: [],
            mutantIds: ["M-1", "M-2"],
          },
        ],
        evidenceIndex: [
          "test:services/api/test/routes.test.ts",
          "preview:desktop-light-sessions-home",
          "audit:axe-desktop-chromium-sessions-home",
          "trace:1234567890abcdef",
          "loki:service_name=tuke-api",
        ],
        coverage: {
          ok: true,
          skipped: false,
          statementPct: 95.5,
          minStatementPct: 90,
          coveredStatements: 19,
          totalStatements: 20,
          branchPct: 87.5,
          minBranchPct: 80,
          coveredBranches: 7,
          totalBranches: 8,
          unexecutedFiles: [],
          uncovered: [],
          reportPaths: [],
        },
        mutations: {
          ok: true,
          skipped: false,
          scorePct: 83.33,
          minScorePct: 80,
          detected: 5,
          undetected: 1,
          errors: 0,
          total: 6,
          mutants: [
            {
              id: "M-1",
              file: "services/api/src/routes.ts",
              line: 12,
              mutatorName: "ConditionalExpression",
              status: "Killed",
            },
            {
              id: "M-2",
              file: "services/api/src/routes.ts",
              line: 14,
              mutatorName: "StringLiteral",
              status: "Survived",
            },
          ],
          reportPaths: [],
        },
        visuals: { captures: [], axeViolations: 0, layoutViolations: 0 },
        telemetry: {
          errorSpanCount: 0,
          exceptionLogCount: 0,
          services: ["tuke-api"],
          traces: [],
          logs: [],
          lokiArtifactPaths: [],
        },
        timeline: [],
        receipt: null,
      };

      writeFileSync(
        join(bundleDir, "facts.json"),
        JSON.stringify(sampleFacts, null, 2),
        "utf8",
      );
      writeFileSync(
        join(root, ".cache/verify-receipt.json"),
        JSON.stringify({
          schemaVersion: 2,
          treeHash: hash,
          runnerSessionId: "ses_runner",
          verifier: null,
        }),
        "utf8",
      );

      assert.equal(resolveProofBundleDir(root, "latest"), bundleDir);
      const summary = formatProofSummary(root, "latest");
      assert.ok(summary.includes(`treeHash: ${hash}`));
      assert.ok(summary.includes("baseRef: origin/main"));
      assert.ok(summary.includes("runnerSessionId: ses_runner"));
      assert.ok(summary.includes("verdict: BLOCKED (walkthrough: missing)"));
      assert.ok(
        summary.includes(
          "chg_111111111111 | Edit 1 | services/api/src/routes.ts | modified | +10,6 | M-1,M-2",
        ),
      );
      assert.ok(
        summary.includes(
          "coverage: statements 95.5% (19/20, min 90%), branches 87.5% (7/8, min 80%)",
        ),
      );
      assert.ok(summary.includes("mutations: 5/6 detected (83.33%, min 80%)"));
      assert.ok(
        summary.includes(
          "survivor: M-2 Survived services/api/src/routes.ts:14 (StringLiteral)",
        ),
      );
      assert.ok(
        summary.includes("test:* (1): test:services/api/test/routes.test.ts"),
      );
      assert.ok(
        summary.includes("preview:* (1): preview:desktop-light-sessions-home"),
      );
      assert.ok(
        summary.includes(
          "audit:* (1): audit:axe-desktop-chromium-sessions-home",
        ),
      );
      assert.ok(summary.includes("trace:* (1): trace:1234567890abcdef"));
      assert.ok(summary.includes("loki:* (1): loki:service_name=tuke-api"));

      // Invalid walkthrough.json syntax surfaces gracefully without throwing
      writeFileSync(join(bundleDir, "walkthrough.json"), "{bad-json", "utf8");
      const brokenSummary = formatProofSummary(root, hash);
      assert.ok(
        brokenSummary.includes("verdict: BLOCKED (walkthrough: invalid JSON"),
      );

      // CLI smoke test against explicit bundle path
      const cliOut = execFileSync(
        "node",
        [resolve("scripts/proof-summary.mjs"), bundleDir],
        { cwd: root, encoding: "utf8" },
      );
      assert.ok(cliOut.includes(`treeHash: ${hash}`));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
