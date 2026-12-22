import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { syncTrackedProofEnvelope } from "./factory-guardrails.mjs";
import { assertContainedPath, getProofDir } from "./proof-paths.mjs";
import { deriveProofVerdict, validateWalkthrough } from "./proof-validate.mjs";

const TEMPLATE_REL_PATH = ".docs/change-proof/template-prototype.html";
const MAX_INLINE_LOGS = 200;

const EXTRA_CSS = `
    .preview-image-wrap {
      border: 1px solid var(--line);
      border-radius: var(--radius-control);
      background: var(--code-bg);
      overflow: hidden;
      display: flex;
      justify-content: center;
      padding: 12px;
    }

    .preview-image {
      display: block;
      max-width: 100%;
      height: auto;
      border-radius: 4px;
      border: 1px solid var(--line-soft);
    }

    .preview-image.is-mobile {
      max-width: 340px;
    }

    .cov-dot {
      display: inline-block;
      width: 6px;
      height: 6px;
      border-radius: 999px;
      margin-right: 4px;
      vertical-align: middle;
    }

    .cov-dot.is-hit {
      background: var(--pass);
    }

    .cov-dot.is-miss {
      background: var(--fail);
    }

    .log-panel {
      margin-top: 12px;
      border: 1px solid var(--line);
      border-radius: var(--radius-panel);
      background: var(--surface);
      overflow: hidden;
    }

    .log-panel > summary {
      padding: 12px 16px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-weight: 600;
      font-size: 13.5px;
      list-style: none;
    }

    .log-panel > summary::-webkit-details-marker {
      display: none;
    }

    .log-body {
      border-top: 1px solid var(--line-soft);
      padding: 12px 16px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .log-search {
      width: 100%;
      max-width: 360px;
      padding: 7px 10px;
      border: 1px solid var(--line);
      border-radius: var(--radius-control);
      background: var(--canvas);
      color: var(--ink);
      font-family: var(--font-mono);
      font-size: 12.5px;
    }

    .log-list {
      margin: 0;
      padding: 10px 12px;
      border-radius: var(--radius-control);
      background: var(--code-bg);
      border: 1px solid var(--line-soft);
      font-family: var(--font-mono);
      font-size: 11.5px;
      line-height: 1.5;
      max-height: 280px;
      overflow: auto;
      list-style: none;
    }

    .visual-panel .shot-frame {
      position: sticky;
      top: 84px;
      align-self: start;
    }

    .audit-more > summary {
      margin-top: 8px;
      font-size: 12.5px;
      font-weight: 600;
      color: var(--accent);
      cursor: pointer;
    }

    .log-list li {
      padding: 2px 0;
      border-bottom: 1px solid var(--line-soft);
      word-break: break-word;
    }

    .log-list li:last-child {
      border-bottom: none;
    }

    .log-list li.is-exception {
      color: var(--fail);
      font-weight: 600;
    }

    .trunc-note {
      font-size: 12px;
      color: var(--warn);
      background: var(--warn-wash);
      border: 1px solid var(--warn-line);
      border-radius: var(--radius-tag);
      padding: 4px 8px;
      margin: 8px 16px 0;
    }

    .finding-list {
      margin: 0;
      padding-left: 18px;
      font-size: 13.5px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .edit-details {
      border-top: 1px solid var(--line-soft);
    }

    .edit-header {
      padding: 8px 16px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      background: var(--surface-subtle);
    }

    .edit-header.is-open {
      border-bottom: 1px solid var(--line-soft);
    }

    .edit-toggle {
      appearance: none;
      border: 0;
      background: transparent;
      color: inherit;
      font: inherit;
      padding: 2px 0;
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      flex: 1 1 auto;
      min-width: 0;
      text-align: left;
      cursor: pointer;
    }

    .edit-toggle:hover .chapter-file {
      color: var(--accent);
    }

    .btn-vscode {
      text-decoration: none;
      flex: none;
    }

    .visual-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 14px 16px;
      border-bottom: 1px solid var(--line-soft);
    }

    .visual-panel {
      border: 1px solid var(--line);
      border-radius: var(--radius-panel);
      background: var(--surface);
      overflow: hidden;
    }
`;

export function extractPrototypeStyles(rootDir = process.cwd()) {
  const candidate = resolve(rootDir, TEMPLATE_REL_PATH);
  const fallback = resolve(import.meta.dirname, "..", TEMPLATE_REL_PATH);
  const templatePath = existsSync(candidate) ? candidate : fallback;
  if (!existsSync(templatePath)) {
    throw new Error(
      `Missing dashboard template at ${TEMPLATE_REL_PATH}; cannot extract base styles.`,
    );
  }
  const html = readFileSync(templatePath, "utf8");
  const match = /<style>([\s\S]*?)<\/style>/u.exec(html);
  if (!match?.[1]) {
    throw new Error(
      `Could not find <style> block inside ${TEMPLATE_REL_PATH}.`,
    );
  }
  return `${match[1]}\n${EXTRA_CSS}`;
}

export function serializeJsonForScript(value) {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function inlineCaptureDataUrls(facts, bundleDir) {
  const captures = facts?.visuals?.captures ?? [];
  const out = [];
  for (const cap of captures) {
    let dataUrl = null;
    let integrityError = null;
    if (bundleDir && cap.artifactPath) {
      try {
        const absFile = assertContainedPath(
          bundleDir,
          join(bundleDir, cap.artifactPath),
        );
        if (existsSync(absFile)) {
          const bytes = readFileSync(absFile);
          const actualSha = createHash("sha256").update(bytes).digest("hex");
          if (actualSha !== cap.sha256) {
            integrityError = `SHA-256 mismatch (expected ${cap.sha256.slice(0, 12)}, got ${actualSha.slice(0, 12)})`;
          } else {
            dataUrl = `data:image/png;base64,${bytes.toString("base64")}`;
          }
        } else {
          integrityError = "Screenshot file missing on disk";
        }
      } catch (err) {
        integrityError = err.message;
      }
    }
    out.push({
      id: cap.id,
      evidenceId: cap.evidenceId,
      device: cap.device,
      theme: cap.theme,
      route: cap.route,
      label: cap.label,
      width: cap.width,
      height: cap.height,
      sha256: cap.sha256,
      dataUrl,
      integrityError,
    });
  }
  return out;
}

function buildMetrics(facts, explainedCount, totalEdits) {
  const allExplained = totalEdits === 0 || explainedCount === totalEdits;
  const changesMetric = {
    label: "Changes explained",
    termKey: "changes",
    value: `${explainedCount} / ${totalEdits}`,
    note: allExplained
      ? "0 unexplained edits"
      : `${totalEdits - explainedCount} edit(s) unexplained`,
    tone: allExplained ? "pass" : "fail",
  };

  const cov = facts?.coverage ?? null;
  let coverageMetric;
  if (!cov) {
    coverageMetric = {
      label: "Diff coverage",
      termKey: "coverage",
      value: "Not run",
      note: "No coverage data",
      tone: "fail",
    };
  } else if (cov.skipped) {
    coverageMetric = {
      label: "Diff coverage",
      termKey: "coverage",
      value: "Skipped",
      note: "No testable source edits",
      tone: "neutral",
    };
  } else {
    const pct = `${Number(cov.statementPct).toFixed(1)}%`;
    const uncoveredCount = (cov.uncovered ?? []).length;
    coverageMetric = {
      label: "Diff coverage",
      termKey: "coverage",
      value: pct,
      note: `${Number(cov.branchPct).toFixed(1)}% branches, ${uncoveredCount} uncovered`,
      tone: !cov.ok ? "fail" : uncoveredCount > 0 ? "warn" : "pass",
    };
  }

  const mut = facts?.mutations ?? null;
  let mutMetric;
  if (!mut) {
    mutMetric = {
      label: "Mutants killed",
      termKey: "mutants",
      value: "Not run",
      note: "No mutation report",
      tone: "fail",
    };
  } else if (mut.skipped) {
    mutMetric = {
      label: "Mutants killed",
      termKey: "mutants",
      value: "Skipped",
      note: "No testable source edits",
      tone: "neutral",
    };
  } else {
    mutMetric = {
      label: "Mutants killed",
      termKey: "mutants",
      value: `${Number(mut.scorePct).toFixed(1)}%`,
      note: `${mut.detected} killed, ${mut.undetected} survived`,
      tone: !mut.ok ? "fail" : mut.undetected > 0 ? "warn" : "pass",
    };
  }

  const tel = facts?.telemetry ?? null;
  let traceMetric;
  if (!tel) {
    traceMetric = {
      label: "Trace health",
      termKey: "trace",
      value: "Not run",
      note: "No telemetry captured",
      tone: "warn",
    };
  } else {
    const errCount = (tel.errorSpanCount ?? 0) + (tel.exceptionLogCount ?? 0);
    traceMetric = {
      label: "Trace health",
      termKey: "trace",
      value: errCount === 0 ? "0 errors" : `${errCount} error(s)`,
      note:
        (tel.services ?? []).length > 0
          ? tel.services.join(" <-> ")
          : `${(tel.traces ?? []).length} trace(s)`,
      tone: errCount === 0 ? "pass" : "fail",
    };
  }

  return [changesMetric, coverageMetric, mutMetric, traceMetric];
}

function buildChapters(facts, walkthrough) {
  const editById = new Map((facts?.edits ?? []).map((e) => [e.id, e]));
  const mutantById = new Map(
    (facts?.mutations?.mutants ?? []).map((m) => [m.id, m]),
  );
  const explainedIds = new Set();
  const chapters = [];

  const sortedWtChapters = [...(walkthrough?.chapters ?? [])].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0),
  );
  for (const ch of sortedWtChapters) {
    const edits = [];
    for (const editId of ch.editIds ?? []) {
      const edit = editById.get(editId);
      if (!edit) continue;
      explainedIds.add(edit.id);
      edits.push({
        ...edit,
        mutants: (edit.mutantIds ?? [])
          .map((mId) => mutantById.get(mId))
          .filter(Boolean),
      });
    }
    chapters.push({
      id: ch.id,
      order: ch.order,
      title: ch.title,
      prose: ch.prose,
      unexplained: false,
      edits,
    });
  }

  const unexplainedEdits = (facts?.edits ?? [])
    .filter((e) => !explainedIds.has(e.id))
    .map((edit) => ({
      ...edit,
      mutants: (edit.mutantIds ?? [])
        .map((mId) => mutantById.get(mId))
        .filter(Boolean),
    }));

  if (unexplainedEdits.length > 0) {
    chapters.push({
      id: "ch-unexplained",
      order: chapters.length + 1,
      title: `Unexplained code changes (${unexplainedEdits.length})`,
      prose: walkthrough
        ? "These edits were found in git diff but are not yet assigned to a chapter in walkthrough.json."
        : "No walkthrough.json was found for this tree hash. Showing every changed section directly from facts.json so you can still inspect the full diff.",
      unexplained: true,
      edits: unexplainedEdits,
    });
  }

  return {
    chapters,
    explainedCount: explainedIds.size,
    totalEdits: (facts?.edits ?? []).length,
  };
}

function buildAttentionQueue(verdictResult, facts, walkthrough, attestation) {
  const items = [];
  for (const err of verdictResult.errors ?? []) {
    items.push({ text: err, tone: "fail", targetSection: "audit" });
  }
  for (const finding of attestation?.blockingFindings ?? []) {
    items.push({
      text: `${finding.location}: ${finding.summary}`,
      tone: "fail",
      targetSection: "audit",
    });
  }
  for (const mut of facts?.mutations?.mutants ?? []) {
    if (
      mut.status === "Survived" ||
      mut.status === "NoCoverage" ||
      mut.status === "Timeout"
    ) {
      items.push({
        text: `${mut.id} (${mut.status}) in ${mut.file}:${mut.line} (${mut.mutatorName})`,
        tone: "warn",
        targetSection: "code-tour",
      });
    }
  }
  for (const item of walkthrough?.attentionItems ?? []) {
    items.push({
      text: item.text,
      tone: "warn",
      targetChapterId: item.targetChapterId ?? null,
      targetSection: item.targetSection ?? null,
    });
  }
  if (items.length === 0) {
    items.push({
      text: "Every changed section is explained, automated gates passed, and independent verification attested PASS.",
      tone: "pass",
      targetSection: "code-tour",
    });
  }
  return items;
}

export function buildProofViewModel({
  facts,
  walkthrough = null,
  walkthroughParseError = null,
  attestation = null,
  receipt = null,
  bundleDir = null,
  repoRoot = null,
  committerSessionId = null,
}) {
  const baseVerdictResult = deriveProofVerdict({
    facts,
    walkthrough,
    attestation,
    receipt,
    bundleDir,
    committerSessionId,
  });
  const verdictResult = walkthroughParseError
    ? {
        ...baseVerdictResult,
        verdict: "BLOCKED",
        tone: "fail",
        reasons: [walkthroughParseError, ...(baseVerdictResult.reasons ?? [])],
        errors: [walkthroughParseError, ...(baseVerdictResult.errors ?? [])],
      }
    : baseVerdictResult;

  const { chapters, explainedCount, totalEdits } = buildChapters(
    facts,
    walkthrough,
  );
  const metrics = buildMetrics(facts, explainedCount, totalEdits);
  const captures = inlineCaptureDataUrls(facts, bundleDir);
  const attentionItems = buildAttentionQueue(
    verdictResult,
    facts,
    walkthrough,
    attestation,
  );

  const rawLogs = facts?.telemetry?.logs ?? [];
  const truncatedLogs = Math.max(0, rawLogs.length - MAX_INLINE_LOGS);

  return {
    title:
      walkthrough?.title ??
      `Change Proof for ${facts?.branch ?? "branch"} (${(facts?.treeHash ?? "").slice(0, 12)})`,
    lead:
      walkthrough?.lead ??
      `Generated directly from facts.json on ${facts?.branch ?? "unknown branch"} (${totalEdits} code change(s) across ${(facts?.layers ?? []).length} layer(s)). Add walkthrough.json to provide an execution-ordered explanation and claims matrix.`,
    hasWalkthrough: Boolean(walkthrough),
    hasAttestation: Boolean(attestation),
    verdict: verdictResult.verdict,
    verdictTone: verdictResult.tone,
    verdictSub: verdictResult.reasons[0] ?? "",
    meta: [
      ["Branch", facts?.branch ?? "unknown"],
      ["Base", facts?.baseRef ?? "none"],
      [
        "Changes explained",
        totalEdits === 0
          ? "0 of 0"
          : `${explainedCount} of ${totalEdits} (${Math.round((explainedCount / totalEdits) * 100)}%)`,
      ],
      ["Builder session", facts?.runnerSessionId ?? "none"],
      [
        "Verifier session",
        attestation?.sessionId ?? receipt?.verifier?.sessionId ?? "missing",
      ],
    ],
    binding: {
      treeHash: facts?.treeHash ?? "",
      head: facts?.head ?? "unknown",
      baseRef: facts?.baseRef ?? "none",
      fileCount: facts?.fileCount ?? 0,
      generatedAt: facts?.generatedAt ?? "",
      repoRoot: repoRoot ? resolve(repoRoot).replaceAll("\\", "/") : null,
    },
    metrics,
    attention: {
      tone: verdictResult.tone,
      title:
        verdictResult.verdict === "PASS"
          ? "Verified: ready for quick sign-off"
          : verdictResult.verdict === "NEEDS REVIEW"
            ? `Start here: ${attentionItems.length} item(s) need your eye`
            : `Blocked: ${verdictResult.errors.length} issue(s) must be resolved`,
      items: attentionItems,
    },
    layers: facts?.layers ?? [],
    untouchedLayers: facts?.untouchedLayers ?? [],
    flow: walkthrough?.flow ?? [],
    claims: walkthrough?.claims ?? [],
    chapters,
    totalEdits,
    explainedCount,
    visuals: facts?.visuals
      ? {
          captures,
          checks: facts.visuals.checks ?? [],
        }
      : null,
    telemetry: facts?.telemetry
      ? {
          errorSpanCount: facts.telemetry.errorSpanCount ?? 0,
          exceptionLogCount: facts.telemetry.exceptionLogCount ?? 0,
          services: facts.telemetry.services ?? [],
          traces: facts.telemetry.traces ?? [],
          logs: rawLogs.slice(0, MAX_INLINE_LOGS),
          truncatedLogs,
        }
      : null,
    timeline: facts?.timeline ?? [],
    scorecard: attestation?.scorecard ?? [],
    blockingFindings: attestation?.blockingFindings ?? [],
    nonBlockingNotes: attestation?.nonBlockingNotes ?? [],
    receipt: receipt ?? facts?.receipt ?? null,
    evidenceIndex: facts?.evidenceIndex ?? [],
  };
}

function buildClientScript(serializedData) {
  return `
    (() => {
      "use strict";

      const DATA = ${serializedData};
      const TERMS = {
        changes: {
          title: "Changes explained",
          what: "Every separate edited section in the git diff is counted once and paired with a plain-English explanation in the code tour.",
          want: "We want 100% of changed sections explained (0 unexplained edits), so nothing ships unreviewed."
        },
        coverage: {
          title: "Diff coverage (V8)",
          what: "Checks which newly added or edited lines and decision branches (like if/else) actually ran when the tests executed.",
          want: "In tuke we want at least 90% of changed statements and 80% of changed branches covered by tests."
        },
        mutants: {
          title: "Mutants killed (Stryker)",
          what: "A mutant is a tiny deliberate bug planted in your changed code (for example flipping === 0 to === 1 or deleting a guard). If the tests fail, the mutant is killed; if tests still pass, the mutant survived.",
          want: "In tuke we want at least 80% of mutants killed (100% on risky logic). Every surviving mutant points to a potential blind spot in our tests."
        },
        trace: {
          title: "Trace health (Tempo + Loki)",
          what: "A distributed trace follows one real request from the browser (tuke-web) through the API (tuke-api) to the database (ParadeDB), recording how long each step (span) took alongside matching log lines.",
          want: "We want real end-to-end spans connecting the changed layers with 0 unexpected error spans and 0 exception log lines."
        },
        rings: {
          title: "Blast-radius rings (Ring 1, 2, 3)",
          what: "Shows how far a mistake could spread. Ring 1 is brand-new code or isolated tests/UI state, Ring 2 is existing features or API contracts, and Ring 3 is shared app framing, tooling, or infra.",
          want: "Smaller rings are faster to review; edits in Ring 2 or Ring 3 deserve a closer look at existing behavior."
        },
        verifier: {
          title: "Separate-session verifier and tree hash",
          what: "A fresh, read-only verifier agent checks the work independently from the agent that wrote it, and stamps a cryptographic hash (treeHash) of every code and config file.",
          want: "We want PASS from a different session ID matching the exact current tree hash, proving nobody rubber-stamped their own work or edited files after the check."
        },
        axe: {
          title: "axe-core WCAG 2.1 AA",
          what: "An automated accessibility check run in real desktop and mobile browsers for color contrast, keyboard landmarks, missing labels, and heading order.",
          want: "We want 0 violations, paired with a quick human eye check for layout balance and clarity."
        }
      };

      const state = {
        claimFilter: "all",
        openClaims: new Set(),
        selectedChapterId: null,
        findingsOnly: false,
        openMutants: new Set(),
        openTermKey: null,
        selectedCaptureId: DATA.visuals?.captures?.[0]?.id ?? null,
        selectedTraceId: DATA.telemetry?.traces?.[0]?.traceId ?? null,
        openSpanId: null,
        openEdits: null,
        logsOpen: false,
        logQuery: "",
        theme: "light"
      };

      const el = {
        html: document.documentElement,
        glossaryBtn: document.getElementById("glossary-btn"),
        glossaryDialog: document.getElementById("glossary-dialog"),
        glossaryCloseBtn: document.getElementById("glossary-close-btn"),
        glossaryList: document.getElementById("glossary-list"),
        themeToggle: document.getElementById("theme-toggle"),
        railVerdict: document.getElementById("rail-verdict"),
        railNav: document.getElementById("rail-nav"),
        railLayers: document.getElementById("rail-layers"),
        railUntouched: document.getElementById("rail-untouched"),
        railBinding: document.getElementById("rail-binding"),
        title: document.getElementById("change-title"),
        lead: document.getElementById("change-lead"),
        meta: document.getElementById("change-meta"),
        ledger: document.getElementById("proof-ledger"),
        termDrawer: document.getElementById("term-drawer-container"),
        attention: document.getElementById("attention-container"),
        claimFilters: document.getElementById("claim-filters"),
        claimsContainer: document.getElementById("claims-container"),
        flowContainer: document.getElementById("flow-container"),
        chapterTabs: document.getElementById("chapter-tabs"),
        chaptersContainer: document.getElementById("chapters-container"),
        findingsOnlyBtn: document.getElementById("findings-only-btn"),
        visualContainer: document.getElementById("visual-container"),
        traceContainer: document.getElementById("trace-container"),
        auditContainer: document.getElementById("audit-container"),
        receiptSummaryHash: document.getElementById("receipt-summary-hash"),
        receiptPre: document.getElementById("receipt-pre"),
        copyReceiptBtn: document.getElementById("copy-receipt-btn")
      };

      function clear(node) {
        while (node.firstChild) node.removeChild(node.firstChild);
      }

      function h(tag, attrs, children) {
        const node = document.createElement(tag);
        if (attrs) {
          for (const [k, v] of Object.entries(attrs)) {
            if (v === null || v === undefined || v === false) continue;
            if (k === "text") node.textContent = String(v);
            else if (k === "class") node.className = String(v);
            else if (k.startsWith("on") && typeof v === "function") {
              node.addEventListener(k.slice(2).toLowerCase(), v);
            } else {
              node.setAttribute(k, v === true ? "" : String(v));
            }
          }
        }
        if (Array.isArray(children)) {
          for (const child of children) {
            if (child === null || child === undefined || child === false) continue;
            node.appendChild(
              typeof child === "string" ? document.createTextNode(child) : child
            );
          }
        }
        return node;
      }

      function toneClass(tone) {
        return tone === "pass" ? "tone-pass" : tone === "warn" ? "tone-warn" : tone === "fail" ? "tone-fail" : "tone-neutral";
      }

      function applyTheme(theme) {
        state.theme = theme;
        el.html.setAttribute("data-theme", theme);
        const isDark = theme === "dark";
        el.themeToggle.textContent = isDark ? "Light theme" : "Dark theme";
        el.themeToggle.setAttribute("aria-pressed", String(isDark));
      }

      function renderGlossary() {
        clear(el.glossaryList);
        for (const [key, term] of Object.entries(TERMS)) {
          el.glossaryList.appendChild(
            h("div", { class: "glossary-item", id: \`glossary-term-\${key}\` }, [
              h("dt", { text: term.title }),
              h("dd", null, [
                term.what,
                h("span", { class: "glossary-goal" }, [
                  h("strong", { text: "What we want: " }),
                  term.want
                ])
              ])
            ])
          );
        }
      }

      function openGlossary(focusKey) {
        renderGlossary();
        if (typeof el.glossaryDialog.showModal === "function") {
          el.glossaryDialog.showModal();
        } else {
          el.glossaryDialog.setAttribute("open", "open");
        }
        if (focusKey) {
          const target = document.getElementById(\`glossary-term-\${focusKey}\`);
          if (target) target.scrollIntoView({ block: "nearest" });
        }
      }

      function closeGlossary() {
        if (typeof el.glossaryDialog.close === "function") {
          el.glossaryDialog.close();
        } else {
          el.glossaryDialog.removeAttribute("open");
        }
      }

      function jumpToChapter(chapterId) {
        state.selectedChapterId = chapterId;
        state.findingsOnly = false;
        el.findingsOnlyBtn.setAttribute("aria-pressed", "false");
        renderCodeTour();
        const target = document.getElementById(chapterId);
        if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
      }

      function renderRail() {
        clear(el.railVerdict);
        el.railVerdict.appendChild(
          h("div", { class: \`verdict-badge \${toneClass(DATA.verdictTone)}\` }, [
            h("span", { class: "verdict-dot", "aria-hidden": "true" }),
            DATA.verdict
          ])
        );
        el.railVerdict.appendChild(
          h("p", { class: "verdict-sub", text: DATA.verdictSub })
        );

        clear(el.railNav);
        const navItems = [
          { id: "summary", label: "Summary", count: "" },
          { id: "claims", label: "Claims & evidence", count: String(DATA.claims.length) },
          { id: "code-tour", label: "Code tour", count: \`\${DATA.totalEdits} edits\` },
          { id: "runtime-proof", label: "Visual & trace", count: \`\${DATA.visuals?.captures?.length ?? 0} shots\` },
          { id: "audit", label: "Audit trail", count: \`\${DATA.timeline.length} runs\` }
        ];
        navItems.forEach((item, idx) => {
          el.railNav.appendChild(
            h("li", null, [
              h("a", {
                class: "rail-link",
                href: \`#\${item.id}\`,
                "aria-current": idx === 0 ? "location" : null
              }, [
                h("span", { text: item.label }),
                item.count ? h("span", { class: "rail-count", text: item.count }) : null
              ])
            ])
          );
        });

        clear(el.railLayers);
        for (const layer of DATA.layers) {
          el.railLayers.appendChild(
            h("li", { class: "layer-item" }, [
              h("span", { class: "mono-meta", text: \`\${layer.name} (\${layer.fileCount})\` }),
              h("span", { class: "ring-label", text: layer.ringLabel })
            ])
          );
        }

        clear(el.railUntouched);
        for (const name of DATA.untouchedLayers) {
          el.railUntouched.appendChild(h("span", { class: "untouched-chip", text: name }));
        }

        clear(el.railBinding);
        const baseShort =
          DATA.binding.baseRef && DATA.binding.baseRef.length === 40
            ? DATA.binding.baseRef.slice(0, 12)
            : DATA.binding.baseRef;
        el.railBinding.appendChild(h("div", { text: \`tree: \${DATA.binding.treeHash.slice(0, 12)}\` }));
        el.railBinding.appendChild(h("div", { text: \`head: \${DATA.binding.head.slice(0, 12)}\` }));
        el.railBinding.appendChild(h("div", { text: \`base: \${baseShort}\` }));
        el.railBinding.appendChild(h("div", { text: \`files: \${DATA.binding.fileCount}\` }));
      }

      function renderSummary() {
        el.title.textContent = DATA.title;
        el.lead.textContent = DATA.lead;

        clear(el.meta);
        for (const [k, v] of DATA.meta) {
          el.meta.appendChild(
            h("span", { class: "meta-pair" }, [
              h("strong", { text: \`\${k}: \` }),
              String(v)
            ])
          );
        }

        clear(el.ledger);
        for (const m of DATA.metrics) {
          const valColor =
            m.tone === "pass"
              ? "var(--pass)"
              : m.tone === "warn"
                ? "var(--warn)"
                : m.tone === "neutral"
                  ? "var(--ink-muted)"
                  : "var(--fail)";
          const isOpen = m.termKey && state.openTermKey === m.termKey;
          el.ledger.appendChild(
            h("div", { class: "ledger-cell" }, [
              h("div", { class: "ledger-label-row" }, [
                h("span", { class: "ledger-label", text: m.label }),
                m.termKey
                  ? h("button", {
                      type: "button",
                      class: "info-btn",
                      "aria-expanded": String(isOpen),
                      "aria-controls": "term-drawer-container",
                      "aria-label": \`What is \${m.label}?\`,
                      onClick: () => {
                        state.openTermKey = isOpen ? null : m.termKey;
                        renderSummary();
                      }
                    }, [h("span", { class: "info-dot", "aria-hidden": "true", text: "?" })])
                  : null
              ]),
              h("span", { class: "ledger-value", text: m.value, style: \`color:\${valColor}\` }),
              h("span", { class: "ledger-note", text: m.note })
            ])
          );
        }

        clear(el.termDrawer);
        if (state.openTermKey && TERMS[state.openTermKey]) {
          const term = TERMS[state.openTermKey];
          el.termDrawer.appendChild(
            h("div", { class: "term-drawer", role: "region", "aria-label": \`Explanation of \${term.title}\` }, [
              h("div", null, [
                h("p", null, [h("strong", { text: \`\${term.title}: \` }), term.what]),
                h("p", { class: "term-goal" }, [h("strong", { text: "What we want: " }), term.want])
              ]),
              h("div", { style: "display:flex;flex-wrap:wrap;gap:6px;flex:none;" }, [
                h("button", { type: "button", class: "btn btn-inline", text: "Full guide", onClick: () => openGlossary(state.openTermKey) }),
                h("button", { type: "button", class: "btn btn-inline", text: "Close", onClick: () => { state.openTermKey = null; renderSummary(); } })
              ])
            ])
          );
        }

        clear(el.attention);
        const extraClass = DATA.attention.tone === "fail" ? " is-fail" : DATA.attention.tone === "pass" ? " is-pass" : "";
        const list = h("ul", { class: "attention-list" });
        for (const item of DATA.attention.items) {
          const prefixTag =
            DATA.attention.tone === "fail"
              ? h("span", {
                  class: \`tag \${toneClass(item.tone === "fail" ? "fail" : "warn")}\`,
                  style: "margin-right:6px;",
                  text: item.tone === "fail" ? "Blocking" : "Note"
                })
              : null;
          list.appendChild(
            h("li", null, [
              prefixTag,
              \`\${item.text} \`,
              item.targetChapterId
                ? h("button", { type: "button", class: "btn btn-inline", text: "View code", onClick: () => jumpToChapter(item.targetChapterId) })
                : item.targetSection
                  ? h("a", {
                      href: \`#\${item.targetSection}\`,
                      style: "color:var(--accent);font-weight:600;text-decoration:underline;margin-left:4px;",
                      text: "Jump to section"
                    })
                  : null
            ])
          );
        }
        el.attention.appendChild(
          h("div", { class: \`attention\${extraClass}\`, role: "region", "aria-label": "Review priorities" }, [
            h("div", { class: "attention-head", text: DATA.attention.title }),
            list
          ])
        );
      }

      function renderClaims() {
        clear(el.claimFilters);
        const counts = {
          all: DATA.claims.length,
          verified: DATA.claims.filter((c) => c.status === "verified").length,
          gap: DATA.claims.filter((c) => c.status === "gap").length,
          "needs-you": DATA.claims.filter((c) => c.status === "needs-you").length
        };
        const defs = [
          ["all", \`All (\${counts.all})\`],
          ["verified", \`Verified (\${counts.verified})\`],
          ["gap", \`Gaps (\${counts.gap})\`],
          ["needs-you", \`Needs you (\${counts["needs-you"]})\`]
        ];
        for (const [key, label] of defs) {
          el.claimFilters.appendChild(
            h("button", {
              type: "button",
              class: "btn btn-toggle",
              "aria-pressed": String(state.claimFilter === key),
              text: label,
              onClick: () => { state.claimFilter = key; renderClaims(); }
            })
          );
        }

        clear(el.claimsContainer);
        if (DATA.claims.length === 0) {
          el.claimsContainer.appendChild(
            h("div", { class: "empty-state" }, [
              h("h3", { text: "No claims recorded yet" }),
              h("p", { style: "margin:0;", text: "Add walkthrough.json to map acceptance claims to verified evidence IDs from facts.json." })
            ])
          );
          return;
        }

        const filtered = state.claimFilter === "all"
          ? DATA.claims
          : DATA.claims.filter((c) => c.status === state.claimFilter);

        if (filtered.length === 0) {
          el.claimsContainer.appendChild(
            h("div", { class: "empty-state" }, [
              h("h3", { text: "No claims match this filter" }),
              h("p", { style: "margin:0 0 12px;", text: "Switch back to All to inspect every recorded claim." }),
              h("button", {
                type: "button",
                class: "btn",
                text: "Reset filter",
                onClick: () => { state.claimFilter = "all"; renderClaims(); }
              })
            ])
          );
          return;
        }

        const wrap = h("div", { class: "claims-list" });
        for (const c of filtered) {
          const open = state.openClaims.has(c.id);
          const tone = c.status === "verified" ? "pass" : "warn";
          const label = c.status === "verified" ? "Verified" : c.status === "gap" ? "Gap" : "Needs you";
          wrap.appendChild(
            h("div", { class: "claim-row" }, [
              h("button", {
                type: "button",
                class: "claim-trigger",
                "aria-expanded": String(open),
                "aria-controls": \`detail-\${c.id}\`,
                onClick: () => {
                  if (open) state.openClaims.delete(c.id);
                  else state.openClaims.add(c.id);
                  renderClaims();
                }
              }, [
                h("span", { class: \`tag \${toneClass(tone)}\`, text: label }),
                h("span", null, [
                  h("span", { class: "claim-title", text: c.title }),
                  h("span", { class: "claim-summary", text: c.summary })
                ]),
                h("span", { class: "claim-caret", "aria-hidden": "true", text: open ? "Hide" : "Proof" })
              ]),
              open
                ? h("div", { id: \`detail-\${c.id}\`, class: "claim-detail" }, [
                    h("div", { class: "claim-detail-inner" }, [
                      h("p", { style: "margin:0;color:var(--ink);", text: c.proofNote }),
                      h("div", { class: "evidence-chips" }, c.evidenceIds.map((id) => h("span", { class: "evidence-ref", text: id }))),
                      c.chapterId
                        ? h("div", null, [
                            h("button", {
                              type: "button",
                              class: "btn",
                              text: "Jump to code change",
                              onClick: () => jumpToChapter(c.chapterId)
                            })
                          ])
                        : null
                    ])
                  ])
                : null
            ])
          );
        }
        el.claimsContainer.appendChild(wrap);
      }

      function getEditJumpLine(edit) {
        if (edit.changeType === "added") return Math.max(1, edit.newStart || 1);
        const firstAdd = (edit.lines ?? []).find((l) => l.type === "add" && typeof l.newLn === "number");
        if (firstAdd) return Math.max(1, firstAdd.newLn);
        return Math.max(1, edit.newStart || edit.oldStart || 1);
      }

      function buildVscodeHref(relPath, line) {
        const root = DATA.binding?.repoRoot;
        if (!root || typeof relPath !== "string" || !relPath) return null;
        const normRel = relPath.replaceAll("\\\\", "/");
        if (
          normRel.startsWith("/") ||
          normRel === ".." ||
          normRel.startsWith("../") ||
          normRel.includes("/../")
        ) {
          return null;
        }
        let cleanRoot = root;
        while (cleanRoot.endsWith("/")) cleanRoot = cleanRoot.slice(0, -1);
        const absPath = cleanRoot.length >= 2 && cleanRoot[1] === ":"
          ? \`/\${cleanRoot}/\${normRel}\`
          : \`\${cleanRoot}/\${normRel}\`;
        const lineNum = Math.max(1, Number(line) || 1);
        return \`vscode://file\${encodeURI(absPath)}:\${lineNum}:1\`;
      }

      function renderCodeTour() {
        clear(el.flowContainer);
        if (DATA.flow.length > 0) {
          el.flowContainer.style.display = "block";
          el.flowContainer.appendChild(
            h("p", { class: "flow-caption", text: "Execution path across touched packages (highlighted stages contain an item to review):" })
          );
          const diagram = h("div", { class: "flow-diagram" });
          DATA.flow.forEach((node, idx) => {
            if (idx > 0) {
              diagram.appendChild(h("span", { class: "flow-sep", "aria-hidden": "true", text: ">" }));
            }
            diagram.appendChild(
              h("div", { class: \`flow-node\${node.tone === "warn" ? " is-warn" : ""}\` }, [
                h("span", { class: "flow-node-title", text: node.title }),
                h("span", { class: "flow-node-sub", text: node.sub }),
                h("span", { class: "flow-node-note", text: node.note })
              ])
            );
          });
          el.flowContainer.appendChild(diagram);
        } else {
          el.flowContainer.style.display = "none";
        }

        clear(el.chapterTabs);
        el.chapterTabs.appendChild(
          h("button", {
            type: "button",
            class: "btn btn-toggle",
            "aria-pressed": String(state.selectedChapterId === null),
            text: \`All chapters (\${DATA.chapters.length})\`,
            onClick: () => { state.selectedChapterId = null; renderCodeTour(); }
          })
        );
        for (const ch of DATA.chapters) {
          el.chapterTabs.appendChild(
            h("button", {
              type: "button",
              class: "btn btn-toggle",
              "aria-pressed": String(state.selectedChapterId === ch.id),
              text: ch.title,
              onClick: () => { state.selectedChapterId = ch.id; renderCodeTour(); }
            })
          );
        }

        clear(el.chaptersContainer);
        let visibleChapters = state.selectedChapterId
          ? DATA.chapters.filter((ch) => ch.id === state.selectedChapterId)
          : DATA.chapters;

        if (state.findingsOnly) {
          visibleChapters = visibleChapters
            .map((ch) => ({
              ...ch,
              edits: ch.edits.filter((edit) =>
                edit.mutants.some((m) => m.status !== "Killed" && m.status !== "Ignored") ||
                edit.lines.some((l) => l.covered === false)
              )
            }))
            .filter((ch) => ch.edits.length > 0);
        }

        if (visibleChapters.length === 0) {
          el.chaptersContainer.appendChild(
            h("div", { class: "empty-state" }, [
              h("h3", { text: state.findingsOnly ? "No edits have open findings" : "No code changes recorded" }),
              h("p", { style: "margin:0 0 12px;", text: state.findingsOnly ? "Turn off Show findings only to view all edits." : "This working tree has zero code diffs against baseRef." }),
              state.findingsOnly
                ? h("button", {
                    type: "button",
                    class: "btn",
                    text: "Show all changes",
                    onClick: () => {
                      state.findingsOnly = false;
                      state.selectedChapterId = null;
                      el.findingsOnlyBtn.setAttribute("aria-pressed", "false");
                      renderCodeTour();
                    }
                  })
                : null
            ])
          );
          return;
        }

        const listWrap = h("div", { class: "chapters" });
        if (!state.openEdits) {
          state.openEdits = new Set();
          DATA.chapters.forEach((c, ci) => {
            if (ci === 0 || c.edits.length <= 2) {
              c.edits.forEach((e, ei) => {
                if (ei < 2) state.openEdits.add(e.id);
              });
            }
          });
        }
        visibleChapters.forEach((ch) => {
          const card = h("article", { class: "chapter-card", id: ch.id });
          card.appendChild(
            h("div", { class: "chapter-header" }, [
              h("div", null, [
                h("h3", { text: ch.title }),
                h("p", { class: "chapter-prose", text: ch.prose })
              ]),
              h("span", { class: \`tag \${ch.unexplained ? "tone-fail" : "tone-neutral"}\`, text: ch.unexplained ? "Needs explanation" : \`\${ch.edits.length} edit(s)\` })
            ])
          );

          ch.edits.forEach((edit) => {
            const mutantByLine = new Map();
            for (const m of edit.mutants) {
              const bucket = mutantByLine.get(m.line) ?? [];
              bucket.push(m);
              mutantByLine.set(m.line, bucket);
            }

            const isEditOpen = state.openEdits.has(edit.id);
            const editWrap = h("div", { class: "edit-details" });
            const jumpLine = getEditJumpLine(edit);
            const vscodeHref = buildVscodeHref(edit.file, jumpLine);
            const openBtn = vscodeHref
              ? h("a", {
                  class: "btn btn-inline btn-vscode",
                  href: vscodeHref,
                  "aria-label": \`Open \${edit.file} line \${jumpLine} in VS Code\`,
                  text: "Open in VS Code"
                })
              : null;
            const bodyId = \`edit-body-\${edit.id}\`;
            const bodyWrap = h("div", { id: bodyId, hidden: !isEditOpen });
            const headerRow = h("div", { class: \`edit-header\${isEditOpen ? " is-open" : ""}\` }, [
              h("button", {
                type: "button",
                class: "edit-toggle",
                "aria-expanded": String(isEditOpen),
                "aria-controls": bodyId,
                onClick: () => {
                  if (state.openEdits.has(edit.id)) state.openEdits.delete(edit.id);
                  else state.openEdits.add(edit.id);
                  const nowOpen = state.openEdits.has(edit.id);
                  bodyWrap.hidden = !nowOpen;
                  headerRow.className = \`edit-header\${nowOpen ? " is-open" : ""}\`;
                  const btn = headerRow.querySelector(".edit-toggle");
                  if (btn) btn.setAttribute("aria-expanded", String(nowOpen));
                }
              }, [
                h("span", { class: "chapter-file", text: \`\${edit.file} (\${edit.label})\` }),
                h("span", { class: "tag tone-neutral", text: \`Ring \${edit.ring} · \${edit.changeType} · \${edit.lines.length} line(s)\` })
              ]),
              openBtn
            ]);
            editWrap.appendChild(headerRow);

            if (edit.newCount > edit.lines.length && edit.changeType === "added") {
              bodyWrap.appendChild(
                h("p", { class: "trunc-note", text: \`Preview capped at first \${edit.lines.length} of \${edit.newCount} lines.\` })
              );
            }

            const tbody = h("tbody");
            for (const line of edit.lines) {
              const lineMutants = line.newLn ? mutantByLine.get(line.newLn) ?? [] : [];
              const rowClass = line.type === "add" ? "diff-row is-add" : line.type === "del" ? "diff-row is-del" : "diff-row";
              const covDot = line.covered === true
                ? h("span", { class: "cov-dot is-hit", title: "Executed by tests" })
                : line.covered === false
                  ? h("span", { class: "cov-dot is-miss", title: "Uncovered by tests" })
                  : null;

              const markerCell = h("td", { class: "diff-gutter" });
              for (const m of lineMutants) {
                const isOpen = state.openMutants.has(m.id);
                const tone = m.status === "Killed" ? "pass" : m.status === "Ignored" ? "neutral" : "warn";
                markerCell.appendChild(
                  h("button", {
                    type: "button",
                    class: \`mutant-btn \${toneClass(tone)}\`,
                    "aria-expanded": String(isOpen),
                    text: \`\${m.id}: \${m.status}\`,
                    onClick: () => {
                      if (isOpen) state.openMutants.delete(m.id);
                      else state.openMutants.add(m.id);
                      renderCodeTour();
                    }
                  })
                );
              }

              tbody.appendChild(
                h("tr", { class: rowClass }, [
                  h("td", { class: "diff-ln" }, [covDot, String(line.ln)]),
                  h("td", { class: "diff-code", text: line.code }),
                  markerCell
                ])
              );

              for (const m of lineMutants) {
                if (!state.openMutants.has(m.id)) continue;
                tbody.appendChild(
                  h("tr", { class: "mutant-detail-row" }, [
                    h("td", { colspan: "3" }, [
                      h("div", null, [
                        h("strong", { text: \`Stryker \${m.id} (\${m.mutatorName}): \` }),
                        h("span", { class: "mutant-snippet", text: \`\${m.original} -> \${m.replacement}\` }),
                        h("span", { style: "margin-left:10px;", text: m.status === "Killed" ? \`Result: Killed by \${m.killedBy ?? "test suite"}.\` : \`Result: \${m.status} (consider adding a boundary test).\` })
                      ]),
                      h("p", { class: "term-inline-note", text: "A mutant is a tiny deliberate bug planted in your code. We want tests to fail and kill it (at least 80% killed overall)." })
                    ])
                  ])
                );
              }
            }

            bodyWrap.appendChild(
              h("div", {
                class: "diff-scroll",
                tabindex: "0",
                role: "region",
                "aria-label": \`Diff for \${edit.file} \${edit.label}\`
              }, [
                h("table", { class: "diff-table" }, [tbody])
              ])
            );
            editWrap.appendChild(bodyWrap);
            card.appendChild(editWrap);
          });

          listWrap.appendChild(card);
        });
        el.chaptersContainer.appendChild(listWrap);
      }

      function renderRuntimeProof() {
        clear(el.visualContainer);
        if (!DATA.visuals) {
          el.visualContainer.appendChild(
            h("div", { class: "empty-state" }, [
              h("h3", { text: "No browser screenshots captured" }),
              h("p", { style: "margin:0;", text: "Run task verify so Playwright records desktop and mobile screenshots and axe-core checks." })
            ])
          );
        } else {
          const vPanel = h("div", { class: "visual-panel" });
          const caps = DATA.visuals.captures ?? [];
          const selected = caps.find((c) => c.id === state.selectedCaptureId) ?? caps[0] ?? null;

          if (caps.length > 0) {
            const select = h("select", {
              class: "select-control",
              "aria-label": "Select Playwright screenshot",
              onChange: (event) => {
                state.selectedCaptureId = event.target.value;
                renderRuntimeProof();
              }
            }, caps.map((c) =>
              h("option", {
                value: c.id,
                selected: selected && c.id === selected.id,
                text: \`\${c.device === "mobile" ? "Pixel 7" : "Desktop"} · \${c.theme} · \${c.label}\`
              })
            ));

            vPanel.appendChild(
              h("div", { class: "visual-toolbar" }, [
                h("div", null, [
                  h("h3", { style: "margin:0;", text: "Captured Playwright screenshot" }),
                  selected ? h("span", { class: "mono-meta", text: \`\${selected.route} · \${selected.width}x\${selected.height} · sha256:\${(selected.sha256 ?? "").slice(0, 12)}\` }) : null
                ]),
                select
              ])
            );
          }

          const shotFrame = h("div", { class: "shot-frame" });
          if (selected?.dataUrl) {
            shotFrame.appendChild(
              h("div", { class: "preview-image-wrap" }, [
                h("img", {
                  src: selected.dataUrl,
                  alt: \`\${selected.label} on \${selected.device} (\${selected.theme} theme)\`,
                  class: \`preview-image\${selected.device === "mobile" ? " is-mobile" : ""}\`
                })
              ])
            );
          } else if (caps.length > 0) {
            shotFrame.appendChild(
              h("div", { class: "empty-state" }, [
                h("h3", { text: "Screenshot unavailable" }),
                h("p", { style: "margin:0;", text: selected?.integrityError ?? "No image bytes embedded." })
              ])
            );
          }

          const auditCard = h("div", { class: "audit-summary" });
          const failingChecks = DATA.visuals.checks.filter((c) => c.tone !== "pass");
          const passingChecks = DATA.visuals.checks.filter((c) => c.tone === "pass");
          auditCard.appendChild(
            h("div", { style: "display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:6px;" }, [
              h("h3", { style: "margin:0;", text: \`Automated UI checks (\${passingChecks.length}/\${DATA.visuals.checks.length} pass)\` }),
              h("button", { type: "button", class: "term-link", text: "What is axe-core?", onClick: () => openGlossary("axe") })
            ])
          );
          for (const chk of failingChecks) {
            auditCard.appendChild(
              h("div", { class: "audit-row" }, [
                h("span", { text: chk.name }),
                h("span", { class: \`tag \${toneClass(chk.tone)}\`, text: chk.status })
              ])
            );
          }
          if (passingChecks.length > 0) {
            const visiblePass = passingChecks.slice(0, 6);
            const hiddenPass = passingChecks.slice(6);
            for (const chk of visiblePass) {
              auditCard.appendChild(
                h("div", { class: "audit-row" }, [
                  h("span", { text: chk.name }),
                  h("span", { class: \`tag \${toneClass(chk.tone)}\`, text: chk.status })
                ])
              );
            }
            if (hiddenPass.length > 0) {
              const more = h("details", { class: "audit-more" }, [
                h("summary", { text: \`Show \${hiddenPass.length} more passing checks\` }),
                ...hiddenPass.map((chk) =>
                  h("div", { class: "audit-row" }, [
                    h("span", { text: chk.name }),
                    h("span", { class: \`tag \${toneClass(chk.tone)}\`, text: chk.status })
                  ])
                )
              ]);
              auditCard.appendChild(more);
            }
          }

          vPanel.appendChild(h("div", { class: "visual-grid" }, [shotFrame, auditCard]));
          el.visualContainer.appendChild(vPanel);
        }

        clear(el.traceContainer);
        if (!DATA.telemetry) {
          el.traceContainer.appendChild(
            h("div", { class: "empty-state", style: "margin-top:16px;" }, [
              h("h3", { text: "No Tempo/Loki telemetry captured" }),
              h("p", { style: "margin:0;", text: "Run task verify with LGTM running to record distributed traces and Faro RUM logs." })
            ])
          );
          return;
        }

        const traces = DATA.telemetry.traces ?? [];
        const selectedTrace = traces.find((t) => t.traceId === state.selectedTraceId) ?? traces[0] ?? null;
        const tPanel = h("div", { class: "trace-panel" });

        if (selectedTrace) {
          const traceSelect = traces.length > 1
            ? h("select", {
                class: "select-control",
                "aria-label": "Select distributed trace",
                onChange: (event) => {
                  state.selectedTraceId = event.target.value;
                  state.openSpanId = null;
                  renderRuntimeProof();
                }
              }, traces.map((t) =>
                h("option", {
                  value: t.traceId,
                  selected: t.traceId === selectedTrace.traceId,
                  text: \`\${t.traceId.slice(0, 12)} (\${t.totalMs} ms)\`
                })
              ))
            : null;

          tPanel.appendChild(
            h("div", { class: "trace-head" }, [
              h("div", null, [
                h("h3", { style: "margin:0;", text: "Distributed trace waterfall (Tempo + Loki)" }),
                h("span", { class: "mono-meta", text: \`traceId: \${selectedTrace.traceId}\` }),
                h("p", { class: "term-inline-note", style: "margin:4px 0 0;", text: "Shows one real request crossing browser, API, and database. Each bar (span) is one step; we want 0 error spans and 0 exception logs." })
              ]),
              h("div", { style: "display:flex;flex-wrap:wrap;gap:8px;align-items:center;" }, [
                traceSelect,
                h("span", {
                  class: \`tag \${selectedTrace.errorSpans.length === 0 ? "tone-pass" : "tone-fail"}\`,
                  text: \`\${selectedTrace.totalMs} ms total\`
                })
              ])
            ])
          );

          for (const sp of selectedTrace.spans) {
            const isOpen = state.openSpanId === sp.id;
            tPanel.appendChild(
              h("button", {
                type: "button",
                class: "trace-row",
                "aria-expanded": String(isOpen),
                onClick: () => {
                  state.openSpanId = isOpen ? null : sp.id;
                  renderRuntimeProof();
                }
              }, [
                h("span", { class: "trace-name" }, [
                  h("span", { class: "trace-svc", text: sp.service }),
                  h("span", { text: sp.name })
                ]),
                h("span", { class: "trace-track", "aria-hidden": "true" }, [
                  h("span", {
                    class: \`trace-bar\${sp.kind === "db" ? " is-db" : sp.kind === "error" ? " is-err" : ""}\`,
                    style: \`left:\${sp.startPct}%;width:\${sp.widthPct}%;\`
                  })
                ]),
                h("span", { class: "trace-ms", text: \`\${sp.durationMs} ms\` })
              ])
            );

            if (isOpen) {
              tPanel.appendChild(
                h("div", { class: "trace-inspector" }, [
                  h("strong", { style: "color:var(--ink);", text: \`\${sp.service} span details: \` }),
                  sp.detail
                ])
              );
            }
          }
        }

        el.traceContainer.appendChild(tPanel);

        const logsPanel = h("details", {
          class: "log-panel",
          open: state.logsOpen ? true : null
        });
        logsPanel.addEventListener("toggle", () => {
          state.logsOpen = logsPanel.open;
        });
        const logCountLabel = h("span", {
          text: \`Loki logs (\${DATA.telemetry.logs.length} shown\${DATA.telemetry.truncatedLogs > 0 ? \`, \${DATA.telemetry.truncatedLogs} more omitted\` : ""})\`
        });
        logsPanel.appendChild(
          h("summary", null, [
            logCountLabel,
            h("span", {
              class: \`tag \${DATA.telemetry.exceptionLogCount === 0 ? "tone-pass" : "tone-fail"}\`,
              text: \`\${DATA.telemetry.exceptionLogCount} exception(s)\`
            })
          ])
        );
        const logList = h("ul", { class: "log-list", tabindex: "0", "aria-label": "Filtered Loki log lines" });
        const populateLogList = () => {
          clear(logList);
          const q = state.logQuery.trim().toLowerCase();
          const filteredLogs = q
            ? DATA.telemetry.logs.filter((entry) =>
                entry.line.toLowerCase().includes(q) || entry.service.toLowerCase().includes(q)
              )
            : DATA.telemetry.logs;
          const total = DATA.telemetry.logs.length;
          const omitted = DATA.telemetry.truncatedLogs > 0 ? \`, \${DATA.telemetry.truncatedLogs} more omitted\` : "";
          logCountLabel.textContent = q
            ? \`Loki logs (\${filteredLogs.length} of \${total} matching\${omitted})\`
            : \`Loki logs (\${total} shown\${omitted})\`;
          if (filteredLogs.length === 0) {
            logList.appendChild(h("li", { text: "No matching log lines." }));
          } else {
            for (const entry of filteredLogs) {
              logList.appendChild(
                h("li", {
                  class: entry.isException ? "is-exception" : "",
                  text: \`[\${entry.service}] \${entry.line}\`
                })
              );
            }
          }
        };
        populateLogList();
        logsPanel.appendChild(
          h("div", { class: "log-body" }, [
            h("input", {
              type: "search",
              class: "log-search",
              value: state.logQuery,
              placeholder: "Filter log lines...",
              "aria-label": "Filter Loki log lines",
              onInput: (event) => {
                state.logQuery = event.target.value;
                populateLogList();
              }
            }),
            logList
          ])
        );
        el.traceContainer.appendChild(logsPanel);
      }

      function renderAudit() {
        clear(el.auditContainer);

        const tl = h("ol", { class: "timeline" });
        if (DATA.timeline.length === 0) {
          tl.appendChild(
            h("li", { class: "timeline-item" }, [
              h("span", { class: "timeline-dot", "aria-hidden": "true" }),
              h("div", { style: "color:var(--ink-muted);", text: "No prior runs recorded for this branch yet." })
            ])
          );
        } else {
          for (const item of DATA.timeline) {
            const dotClass = item.outcome === "fail" ? "timeline-dot is-fail" : item.outcome === "pass" ? "timeline-dot is-pass" : "timeline-dot";
            tl.appendChild(
              h("li", { class: "timeline-item" }, [
                h("span", { class: dotClass, "aria-hidden": "true" }),
                h("div", { style: "font-weight:650;", text: \`Run \${item.runNumber}: \${item.title}\` }),
                h("div", { class: "mono-meta", text: \`\${item.timestamp} · \${item.treeHash.slice(0, 12)}\` }),
                h("div", { style: "color:var(--ink-muted);", text: item.detail })
              ])
            );
          }
        }

        const sc = h("div", { class: "scorecard" });
        if (DATA.scorecard.length === 0) {
          sc.appendChild(
            h("div", { class: "scorecard-row" }, [
              h("span", { class: "scorecard-key", text: "Pending" }),
              h("span", { class: "scorecard-note", text: "No structured verifier attestation.json found for this tree hash yet." }),
              h("span", { class: "tag tone-fail", text: "WAIT" })
            ])
          );
        } else {
          for (const row of DATA.scorecard) {
            const tone = row.status === "PASS" ? "pass" : row.status === "FAIL" || row.status === "WAIT" ? "fail" : "warn";
            sc.appendChild(
              h("div", { class: "scorecard-row" }, [
                h("span", { class: "scorecard-key", text: row.label }),
                h("span", { class: "scorecard-note", text: row.note }),
                h("span", { class: \`tag \${toneClass(tone)}\`, text: row.status })
              ])
            );
          }
        }

        const scWrap = h("div", null, [
          h("h3", { style: "margin:0 0 12px;", text: "Independent verifier scorecard" }),
          sc
        ]);
        if (DATA.blockingFindings.length > 0) {
          scWrap.appendChild(h("h4", { style: "margin:14px 0 6px;color:var(--fail);", text: "Blocking findings" }));
          scWrap.appendChild(
            h("ul", { class: "finding-list" },
              DATA.blockingFindings.map((f) => h("li", { text: \`\${f.location}: \${f.summary} (need: \${f.requiredEvidence})\` }))
            )
          );
        }
        if (DATA.nonBlockingNotes.length > 0) {
          scWrap.appendChild(h("h4", { style: "margin:14px 0 6px;color:var(--ink-muted);", text: "Non-blocking notes" }));
          scWrap.appendChild(
            h("ul", { class: "finding-list" },
              DATA.nonBlockingNotes.map((n) => h("li", { text: n.location ? \`\${n.location}: \${n.summary}\` : n.summary }))
            )
          );
        }

        el.auditContainer.appendChild(
          h("div", { class: "audit-grid" }, [
            h("div", null, [
              h("h3", { style: "margin:0 0 12px;", text: "Verification iterations" }),
              tl
            ]),
            scWrap
          ])
        );

        el.receiptSummaryHash.textContent = DATA.binding.treeHash.slice(0, 12);
        el.receiptPre.textContent = JSON.stringify(DATA.receipt, null, 2);
      }

      function renderAll() {
        renderRail();
        renderSummary();
        renderClaims();
        renderCodeTour();
        renderRuntimeProof();
        renderAudit();
      }

      el.findingsOnlyBtn.addEventListener("click", () => {
        state.findingsOnly = !state.findingsOnly;
        el.findingsOnlyBtn.setAttribute("aria-pressed", String(state.findingsOnly));
        renderCodeTour();
      });

      el.glossaryBtn.addEventListener("click", () => openGlossary(null));
      el.glossaryCloseBtn.addEventListener("click", closeGlossary);
      el.glossaryDialog.addEventListener("click", (event) => {
        if (event.target === el.glossaryDialog) closeGlossary();
      });
      document.querySelectorAll("[data-open-glossary]").forEach((btn) => {
        btn.addEventListener("click", () => openGlossary(btn.getAttribute("data-open-glossary")));
      });

      el.themeToggle.addEventListener("click", () => {
        applyTheme(state.theme === "dark" ? "light" : "dark");
      });

      el.copyReceiptBtn.addEventListener("click", async () => {
        const text = el.receiptPre.textContent ?? "";
        try {
          await navigator.clipboard.writeText(text);
          el.copyReceiptBtn.textContent = "Copied";
          setTimeout(() => { el.copyReceiptBtn.textContent = "Copy receipt JSON"; }, 1200);
        } catch {
          el.copyReceiptBtn.textContent = "Copy failed";
        }
      });

      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && !el.glossaryDialog.open) {
          if (state.openTermKey) {
            state.openTermKey = null;
            renderSummary();
          } else if (state.openSpanId) {
            state.openSpanId = null;
            renderRuntimeProof();
          } else if (state.openMutants.size > 0) {
            state.openMutants.clear();
            renderCodeTour();
          }
        }
      });

      if (window.matchMedia?.("(prefers-color-scheme: dark)").matches) {
        applyTheme("dark");
      } else {
        applyTheme("light");
      }
      renderAll();
    })();
  `;
}

export function renderProofHtml(viewModel, options = {}) {
  const styles = options.styles ?? extractPrototypeStyles(options.rootDir);
  const serialized = serializeJsonForScript(viewModel);
  const pageTitle = `Change Proof: ${viewModel.title}`
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

  return `<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${pageTitle}</title>
  <style>${styles}</style>
</head>
<body>
  <a class="skip-link" href="#main-content">Skip to main content</a>

  <header class="topbar">
    <div class="topbar-inner">
      <div class="brand">
        <span>Change Proof</span>
        <span class="brand-repo">tuke</span>
      </div>
      <div class="topbar-controls">
        <button type="button" id="glossary-btn" class="btn">How to read this</button>
        <button type="button" id="theme-toggle" class="btn" aria-pressed="false">Dark theme</button>
      </div>
    </div>
  </header>

  <div class="shell">
    <aside class="rail" aria-label="Change navigation and blast radius">
      <div class="verdict-box" id="rail-verdict"></div>

      <div class="rail-nav-wrap">
        <p class="rail-group-title">On this page</p>
        <nav aria-label="Section index">
          <ul class="rail-nav-list" id="rail-nav"></ul>
        </nav>
      </div>

      <div class="rail-extra">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">
          <p class="rail-group-title" style="margin:0;">Touched layers</p>
          <button type="button" class="term-link" data-open-glossary="rings">What are rings?</button>
        </div>
        <ul class="layer-list" id="rail-layers"></ul>
      </div>

      <div class="rail-extra">
        <p class="rail-group-title">Untouched</p>
        <div class="untouched-list" id="rail-untouched"></div>
      </div>

      <div class="rail-extra">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;">
          <p class="rail-group-title" style="margin:0;">Receipt binding</p>
          <button type="button" class="term-link" data-open-glossary="verifier">Why hash?</button>
        </div>
        <div class="mono-meta" id="rail-binding"></div>
      </div>
    </aside>

    <main id="main-content" class="main">
      <nav class="mobile-jump" aria-label="Section shortcuts">
        <a href="#summary">Summary</a>
        <a href="#claims">Claims</a>
        <a href="#code-tour">Code tour</a>
        <a href="#runtime-proof">Visual &amp; trace</a>
        <a href="#audit">Audit trail</a>
      </nav>

      <section id="summary" class="hero" aria-labelledby="change-title">
        <h1 id="change-title">Loading change proof...</h1>
        <p class="lead" id="change-lead"></p>
        <div class="meta-strip" id="change-meta"></div>
        <section class="proof-ledger" id="proof-ledger" aria-label="Verification summary"></section>
        <div id="term-drawer-container"></div>
        <div id="attention-container"></div>
      </section>

      <section id="claims" aria-labelledby="claims-heading">
        <div class="section-head">
          <div>
            <h2 id="claims-heading">Claims and evidence</h2>
            <p class="section-desc">Each requirement maps to concrete machine evidence or stays marked for human review. Open any row to inspect linked tests, mutants, or trace IDs and jump straight to the code.</p>
          </div>
          <fieldset class="filter-row" id="claim-filters" aria-label="Filter claims by status"></fieldset>
        </div>
        <div id="claims-container"></div>
      </section>

      <section id="code-tour" aria-labelledby="code-tour-heading">
        <div class="section-head">
          <div>
            <h2 id="code-tour-heading">Guided code tour</h2>
            <p class="section-desc">Ordered by execution flow rather than filename. Every changed code section appears here once so nothing ships unexplained. Click any gutter marker to inspect the mutation or branch coverage behind that line.</p>
          </div>
          <button type="button" id="findings-only-btn" class="btn btn-toggle" aria-pressed="false">Show findings only</button>
        </div>

        <div class="flow-panel" id="flow-container"></div>
        <div class="chapter-bar">
          <fieldset class="chapter-tabs" id="chapter-tabs" aria-label="Select code chapter"></fieldset>
        </div>
        <div id="chapters-container"></div>
      </section>

      <section id="runtime-proof" aria-labelledby="runtime-heading">
        <div class="section-head">
          <div>
            <h2 id="runtime-heading">Visual and runtime proof</h2>
            <p class="section-desc">Passing Playwright screenshots across desktop and mobile themes, axe-core checks, and the distributed trace waterfall from Tempo and Loki.</p>
          </div>
        </div>
        <div id="visual-container"></div>
        <div id="trace-container"></div>
      </section>

      <section id="audit" aria-labelledby="audit-heading">
        <div class="section-head">
          <div>
            <h2 id="audit-heading">Agent work and independent audit</h2>
            <p class="section-desc">Shows how the change was checked across runs, including what failed first and got fixed, plus the separate-session verifier scorecard bound to the exact tree hash.</p>
          </div>
        </div>
        <div id="audit-container"></div>
        <details class="receipt-details" id="receipt-details">
          <summary>
            <span>Inspect verification receipt JSON (schemaVersion: 2)</span>
            <span class="mono-meta" id="receipt-summary-hash"></span>
          </summary>
          <div class="receipt-body">
            <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;">
              <span style="font-size:13px;color:var(--ink-muted);">Payload written by <span class="mono-meta">scripts/verify-receipt.mjs</span>.</span>
              <button type="button" id="copy-receipt-btn" class="btn">Copy receipt JSON</button>
            </div>
            <pre class="receipt-pre" id="receipt-pre"></pre>
          </div>
        </details>
      </section>
    </main>
  </div>

  <footer class="footer">
    <div class="footer-inner">
      <span>tuke Change Proof (single-file offline report, zero external scripts or fonts).</span>
      <span>Keyboard: Tab to move, Enter to expand, Escape to close open details.</span>
    </div>
  </footer>

  <dialog id="glossary-dialog" class="glossary-dialog" aria-labelledby="glossary-title">
    <div class="dialog-head">
      <h2 id="glossary-title">How to read this proof</h2>
      <button type="button" id="glossary-close-btn" class="btn">Close</button>
    </div>
    <dl class="glossary-list" id="glossary-list"></dl>
  </dialog>

  <script>${buildClientScript(serialized)}</script>
</body>
</html>
`;
}

export function renderProofBundle(rootDir, target, options = {}) {
  const bundleDir = existsSync(target)
    ? resolve(target)
    : getProofDir(rootDir, target);
  const factsPath = join(bundleDir, "facts.json");
  if (!existsSync(factsPath)) {
    throw new Error(`Missing facts.json at ${factsPath}`);
  }
  const readOptional = (filePath) =>
    existsSync(filePath) ? JSON.parse(readFileSync(filePath, "utf8")) : null;

  const facts = JSON.parse(readFileSync(factsPath, "utf8"));
  let walkthrough = options.walkthrough ?? null;
  let walkthroughParseError = null;
  if (options.walkthrough === undefined) {
    const walkthroughPath = join(bundleDir, "walkthrough.json");
    if (existsSync(walkthroughPath)) {
      try {
        walkthrough = JSON.parse(readFileSync(walkthroughPath, "utf8"));
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        walkthroughParseError = `walkthrough.json is not valid JSON (${detail})`;
      }
    }
  }
  const attestation =
    options.attestation ?? readOptional(join(bundleDir, "attestation.json"));
  let receipt = options.receipt !== undefined ? options.receipt : null;
  if (options.receipt === undefined) {
    const candidateReceipt = readOptional(
      resolve(rootDir, ".cache/verify-receipt.json"),
    );
    if (candidateReceipt?.treeHash === facts.treeHash) {
      receipt = candidateReceipt;
    }
  }

  const viewModel = buildProofViewModel({
    facts,
    walkthrough,
    walkthroughParseError,
    attestation,
    receipt,
    bundleDir,
    repoRoot: options.repoRoot !== undefined ? options.repoRoot : rootDir,
    committerSessionId: options.committerSessionId ?? null,
  });

  const html = renderProofHtml(viewModel, {
    rootDir,
    ...(options.styles ? { styles: options.styles } : {}),
  });
  const htmlPath = options.outPath
    ? resolve(rootDir, options.outPath)
    : join(bundleDir, "index.html");
  mkdirSync(dirname(htmlPath), { recursive: true });
  writeFileSync(htmlPath, html, "utf8");

  let walkthroughValidation;
  if (walkthroughParseError) {
    walkthroughValidation = {
      status: "invalid",
      ok: false,
      errors: [walkthroughParseError],
    };
  } else if (walkthrough === null) {
    walkthroughValidation = {
      status: "missing",
      ok: false,
      errors: ["walkthrough.json is missing"],
    };
  } else {
    const wtRes = validateWalkthrough(walkthrough, facts);
    walkthroughValidation = {
      status: wtRes.ok ? "valid" : "invalid",
      ok: wtRes.ok,
      errors: wtRes.errors,
    };
  }

  return {
    treeHash: facts.treeHash,
    htmlPath,
    htmlRelPath: options.outPath
      ? relative(rootDir, htmlPath).replaceAll("\\", "/")
      : `.verification/${facts.treeHash}/index.html`,
    walkthroughPath: join(bundleDir, "walkthrough.json"),
    walkthroughRelPath: relative(
      rootDir,
      join(bundleDir, "walkthrough.json"),
    ).replaceAll("\\", "/"),
    walkthroughValidation,
    verdict: viewModel.verdict,
    viewModel,
  };
}

const PROOF_RENDER_USAGE =
  "Usage: node scripts/proof-render.mjs [treeHash|dir|latest] [--out <path>] [--allow-missing-walkthrough]\n";

export function runProofRenderCli(
  argv = process.argv.slice(2),
  rootDir = process.cwd(),
  io = { stdout: process.stdout, stderr: process.stderr },
) {
  let target;
  let outPath;
  let allowMissingWalkthrough = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out" && argv[i + 1]) {
      outPath = argv[++i];
    } else if (arg === "--allow-missing-walkthrough") {
      allowMissingWalkthrough = true;
    } else if (arg.startsWith("-")) {
      io.stderr.write(`✗ Unknown option: ${arg}\n${PROOF_RENDER_USAGE}`);
      return 1;
    } else {
      target = arg;
    }
  }

  if (!target || target === "latest") {
    const receiptPath = resolve(rootDir, ".cache/verify-receipt.json");
    if (!existsSync(receiptPath)) {
      io.stderr.write(PROOF_RENDER_USAGE);
      return 1;
    }
    const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
    target = receipt.treeHash;
  }

  const result = renderProofBundle(rootDir, target, { outPath });
  io.stdout.write(
    `✓ Rendered Change Proof dashboard (${result.verdict}): ${result.htmlPath}\n`,
  );

  const wt = result.walkthroughValidation;
  if (wt.status === "valid") {
    const receiptPath = resolve(rootDir, ".cache/verify-receipt.json");
    if (existsSync(receiptPath)) {
      try {
        const savedReceipt = JSON.parse(readFileSync(receiptPath, "utf8"));
        if (savedReceipt?.treeHash === result.treeHash) {
          syncTrackedProofEnvelope(rootDir, result.treeHash);
        }
      } catch {
        // Ignore malformed receipt cache during standalone renders.
      }
    }
    io.stdout.write(
      `✓ walkthrough.json valid (${result.viewModel.explainedCount}/${result.viewModel.totalEdits} edits explained)\n`,
    );
    return 0;
  }

  if (wt.status === "invalid") {
    io.stderr.write(
      `✗ Invalid walkthrough.json (${wt.errors.length} error(s)):\n`,
    );
    for (const err of wt.errors) {
      io.stderr.write(`  - ${err}\n`);
    }
    return 1;
  }

  if (allowMissingWalkthrough) {
    io.stdout.write(
      `ℹ walkthrough.json is missing at ${result.walkthroughRelPath} (allowed via --allow-missing-walkthrough).\n`,
    );
    return 0;
  }

  io.stderr.write(
    `✗ Missing walkthrough.json at ${result.walkthroughRelPath}. Author walkthrough.json covering 100% of facts.edits[] or pass --allow-missing-walkthrough to render a Stage 1 dashboard.\n`,
  );
  return 1;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const exitCode = runProofRenderCli();
  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}
