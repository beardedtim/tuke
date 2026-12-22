import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { evaluateMutationReport } from "./check-diff-mutations.mjs";
import {
  classifyProtectedPath,
  collectDiffNameStatus,
  countTestMetrics,
  detectAgentChangeInGit,
  evaluateFactoryPolicy,
  evaluateTestRatchet,
  fetchAllIssueEvents,
  fetchMergedPullForCommit,
  hydrateCiProofArtifacts,
  isAgentActor,
  isFastPathDocOrTicketPath,
  isGovernedDocPath,
  isProofEnvelopePath,
  OVERRIDE_LABELS,
  rebindPortableEvidenceIds,
  resolveCiBaseSha,
  syncTrackedProofEnvelope,
  verifyCiProofBundle,
  verifyHumanOverrideLabels,
} from "./factory-guardrails.mjs";
import { collectProofFacts } from "./proof-collect.mjs";
import { runProofRenderCli } from "./proof-render.mjs";
import { inspectAgentShellCommand } from "./verify-gate-guard.mjs";
import {
  attestVerifyReceipt,
  checkVerifyReceipt,
  computeWorkingTreeHash,
  isDocsOrTicketsOnlyChange,
  writeVerifyReceipt,
} from "./verify-receipt.mjs";

const TMP_BASE = "/tmp/opencode";

function withTempGitRepo(prefix, fn) {
  mkdirSync(TMP_BASE, { recursive: true });
  const repo = mkdtempSync(join(TMP_BASE, prefix));
  try {
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
    writeFileSync(
      join(repo, ".gitignore"),
      ".cache/\n.verification/\n",
      "utf8",
    );
    writeFileSync(
      join(repo, "packages-dummy.ts"),
      "export const seed = 1;\n",
      "utf8",
    );
    gitCommit(repo, "seed commit", "Human Owner", "human@example.com");
    fn(repo);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

function gitCommit(
  repo,
  message,
  name = "beardedtim-agent",
  email = "coding-agent@mck-p.com",
) {
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync(
    "git",
    [
      "-c",
      `user.name=${name}`,
      "-c",
      `user.email=${email}`,
      "commit",
      "-q",
      "-m",
      message,
    ],
    { cwd: repo },
  );
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repo,
    encoding: "utf8",
  }).trim();
}

function makePassingScorecard(evidenceIds = []) {
  return [
    {
      key: "spec_fidelity",
      label: "Spec fidelity",
      status: "PASS",
      note: "Matches spec and acceptance rules.",
      evidenceIds,
    },
    {
      key: "architecture_rules",
      label: "Architecture rules",
      status: "PASS",
      note: "Respects layer boundaries and contracts.",
      evidenceIds: [],
    },
    {
      key: "test_falsifiability",
      label: "Test falsifiability",
      status: "PASS",
      note: "Behavioral assertions cover error and edge paths.",
      evidenceIds: [],
    },
    {
      key: "visual_telemetry",
      label: "Visual / telemetry",
      status: "PASS",
      note: "Clean traces and screenshots verified.",
      evidenceIds: [],
    },
  ];
}

describe("CODEOWNERS guardrails", () => {
  it("assigns @beardedtim to sacred harness, law, gate config, supply-chain, twin, contract, UI primitive, and migration paths", () => {
    const codeowners = readFileSync(".github/CODEOWNERS", "utf8");
    const requiredRules = [
      "/.github/ @beardedtim",
      "/scripts/ @beardedtim",
      "/.githooks/ @beardedtim",
      "/.agents/ @beardedtim",
      "/.opencode/ @beardedtim",
      "/AGENTS.md @beardedtim",
      "/.docs/ARCHITECTURE.md @beardedtim",
      "/.docs/VERIFICATION.md @beardedtim",
      "/.docs/GIT_WORKFLOW.md @beardedtim",
      "/.docs/change-proof/ @beardedtim",
      "/.suppressions.txt @beardedtim",
      "/pnpm-workspace.yaml @beardedtim",
      "/pnpm-lock.yaml @beardedtim",
      "/**/package.json @beardedtim",
      "/**/stryker.config.json @beardedtim",
      "/services/together-twin/ @beardedtim",
      "/infra/ @beardedtim",
      "/packages/api-contract/ @beardedtim",
      "/packages/components/ @beardedtim",
      "/packages/widgets/ @beardedtim",
      "/services/api/src/corpus/migrations.ts @beardedtim",
    ];
    for (const rule of requiredRules) {
      assert.ok(
        codeowners.includes(rule),
        `Expected .github/CODEOWNERS to contain: ${rule}`,
      );
    }

    // Ring 1/2 product lanes stay unowned for fast iteration behind CI
    assert.ok(!codeowners.includes("/packages/features/ @beardedtim"));
    assert.ok(!codeowners.includes("/.tickets/ @beardedtim"));
  });
});

describe("path classification and governed doc rules", () => {
  it("distinguishes governed docs, fast-path docs/tickets, proof envelopes, harness paths, twin paths, and product paths", () => {
    assert.equal(isGovernedDocPath(".docs/ARCHITECTURE.md"), true);
    assert.equal(isGovernedDocPath(".docs/VERIFICATION.md"), true);
    assert.equal(isGovernedDocPath(".docs/GIT_WORKFLOW.md"), true);
    assert.equal(
      isGovernedDocPath(".docs/change-proof/schemas/facts.schema.json"),
      true,
    );
    assert.equal(isGovernedDocPath(".docs/RESEARCH_JUDGE.md"), false);
    assert.equal(isGovernedDocPath(".tickets/setup/PLAN.md"), false);

    assert.equal(isFastPathDocOrTicketPath(".docs/RESEARCH_JUDGE.md"), true);
    assert.equal(isFastPathDocOrTicketPath(".tickets/setup/PLAN.md"), true);
    assert.equal(isFastPathDocOrTicketPath(".docs/ARCHITECTURE.md"), false);
    assert.equal(
      isFastPathDocOrTicketPath(".docs/change-proof/template-prototype.html"),
      false,
    );
    assert.equal(isFastPathDocOrTicketPath(".proof/walkthrough.json"), false);

    assert.equal(isProofEnvelopePath(".proof"), true);
    assert.equal(isProofEnvelopePath(".proof/walkthrough.json"), true);
    assert.equal(isProofEnvelopePath(".verification/abc/facts.json"), false);

    assert.equal(
      classifyProtectedPath(".github/workflows/verify.yml"),
      "harness",
    );
    assert.equal(classifyProtectedPath("scripts/check-files.mjs"), "harness");
    assert.equal(classifyProtectedPath(".suppressions.txt"), "harness");
    assert.equal(classifyProtectedPath("pnpm-workspace.yaml"), "harness");
    assert.equal(classifyProtectedPath("services/api/package.json"), "harness");
    assert.equal(
      classifyProtectedPath("apps/web/stryker.config.json"),
      "harness",
    );
    assert.equal(
      classifyProtectedPath("apps/web/playwright.config.ts"),
      "harness",
    );
    assert.equal(classifyProtectedPath(".docs/ARCHITECTURE.md"), "harness");

    assert.equal(
      classifyProtectedPath("services/together-twin/src/routes.ts"),
      "twin",
    );
    assert.equal(
      classifyProtectedPath("infra/aimock/fixtures/session-chat.json"),
      "twin",
    );
    assert.equal(classifyProtectedPath("compose.services.yaml"), "twin");

    assert.equal(
      classifyProtectedPath(
        "packages/features/assistant-desk/AssistantDeskFeature.tsx",
      ),
      null,
    );
    assert.equal(
      classifyProtectedPath("services/api/src/sessions/handlers.ts"),
      null,
    );
  });

  it("blocks governed docs from skipping verification and invalidates treeHash when governed docs change", () => {
    withTempGitRepo("tuke-gov-docs-", (repo) => {
      const before = computeWorkingTreeHash(repo);
      mkdirSync(join(repo, ".docs/change-proof"), { recursive: true });

      // Routine doc note stays exempt and leaves treeHash unchanged
      writeFileSync(join(repo, ".docs/NOTES.md"), "# routine note\n", "utf8");
      assert.equal(isDocsOrTicketsOnlyChange(repo), true);
      assert.equal(computeWorkingTreeHash(repo).treeHash, before.treeHash);

      // Governed doc (.docs/ARCHITECTURE.md) is NOT exempt and changes treeHash
      writeFileSync(
        join(repo, ".docs/ARCHITECTURE.md"),
        "# Modified law\n",
        "utf8",
      );
      assert.equal(isDocsOrTicketsOnlyChange(repo), false);
      assert.notEqual(computeWorkingTreeHash(repo).treeHash, before.treeHash);
    });
  });
});

describe("human override label verification and GitHub Issue Events pagination", () => {
  it("accepts labels applied by a human reviewer and rejects missing, bot, or beardedtim-agent label events", async () => {
    assert.equal(isAgentActor("beardedtim-agent"), true);
    assert.equal(isAgentActor("coding-agent@mck-p.com"), true);
    assert.equal(isAgentActor("github-actions[bot]"), true);
    assert.equal(isAgentActor("beardedtim"), false);

    const check = verifyHumanOverrideLabels({
      activeLabels: [
        OVERRIDE_LABELS.harness,
        OVERRIDE_LABELS.twin,
        OVERRIDE_LABELS.test,
        OVERRIDE_LABELS.needsReview,
      ],
      issueEvents: [
        // Human applied allow-harness-edit
        {
          event: "labeled",
          label: { name: OVERRIDE_LABELS.harness },
          actor: { login: "beardedtim", type: "User" },
        },
        // Human applied allow-twin-edit, then agent re-applied it -> latest actor is agent -> REJECTED
        {
          event: "labeled",
          label: { name: OVERRIDE_LABELS.twin },
          actor: { login: "beardedtim", type: "User" },
        },
        {
          event: "labeled",
          label: { name: OVERRIDE_LABELS.twin },
          actor: { login: "beardedtim-agent", type: "User" },
        },
        // Bot applied allow-test-edit -> REJECTED
        {
          event: "labeled",
          label: { name: OVERRIDE_LABELS.test },
          actor: { login: "helper-app[bot]", type: "Bot" },
        },
        // allow-needs-review has no event at all -> REJECTED
      ],
    });

    assert.deepEqual(Array.from(check.verified), [OVERRIDE_LABELS.harness]);
    assert.equal(check.rejected.length, 3);
    assert.match(check.rejected[0].reason, /beardedtim-agent/u);
    assert.match(check.rejected[1].reason, /helper-app\[bot\]/u);
    assert.match(check.rejected[2].reason, /no verified human/u);

    // Multi-page fetch pagination
    const page1 = Array.from({ length: 100 }, (_, idx) => ({
      id: idx + 1,
      event: "commented",
    }));
    const page2 = [
      {
        id: 101,
        event: "labeled",
        label: { name: OVERRIDE_LABELS.harness },
        actor: { login: "beardedtim", type: "User" },
      },
    ];
    const requestedUrls = [];
    const events = await fetchAllIssueEvents({
      apiBaseUrl: "https://api.github.example/",
      repository: "beardedtim/tuke",
      issueNumber: "42",
      token: "ghs_secret",
      fetchImpl: async (url) => {
        requestedUrls.push(url);
        const body =
          new URL(url).searchParams.get("page") === "1" ? page1 : page2;
        return { ok: true, status: 200, json: async () => body };
      },
    });
    assert.equal(requestedUrls.length, 2);
    assert.equal(events.length, 101);

    await assert.rejects(
      () =>
        fetchAllIssueEvents({
          repository: "beardedtim/tuke",
          issueNumber: "42",
          token: "ghs_secret",
          fetchImpl: async () => ({ ok: false, status: 403 }),
        }),
      /HTTP 403/u,
    );

    // Merged PR lookup for push-to-main runs inherits only merged PR labels
    const mergedSha = "0fb0786890cd1ac95320322c56a9f7cba8ac05ca";
    const resolvedPull = await fetchMergedPullForCommit({
      apiBaseUrl: "https://api.github.example/",
      repository: "beardedtim/tuke",
      commitSha: mergedSha,
      token: "ghs_secret",
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => [
          {
            number: 12,
            merged_at: null,
            merge_commit_sha: mergedSha,
            user: { login: "beardedtim-agent" },
            labels: [{ name: OVERRIDE_LABELS.twin }],
          },
          {
            number: 13,
            merged_at: "2026-12-22T17:48:16Z",
            merge_commit_sha: mergedSha,
            user: { login: "beardedtim-agent" },
            labels: [{ name: OVERRIDE_LABELS.harness }],
          },
        ],
      }),
    });
    assert.deepEqual(resolvedPull, {
      prNumber: "13",
      prAuthor: "beardedtim-agent",
      activeLabels: [OVERRIDE_LABELS.harness],
    });

    const unmergedOnly = await fetchMergedPullForCommit({
      repository: "beardedtim/tuke",
      commitSha: mergedSha,
      token: "ghs_secret",
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => [
          {
            number: 99,
            merged_at: null,
            merge_commit_sha: mergedSha,
            labels: [{ name: OVERRIDE_LABELS.harness }],
          },
        ],
      }),
    });
    assert.equal(unmergedOnly, null);

    await assert.rejects(
      () =>
        fetchMergedPullForCommit({
          repository: "beardedtim/tuke",
          commitSha: mergedSha,
          token: "ghs_secret",
          fetchImpl: async () => ({ ok: false, status: 500 }),
        }),
      /HTTP 500/u,
    );
  });
});

describe("factory policy gate and test ratchet", () => {
  it("blocks unapproved agent edits to harness/twin paths, passes human main squash-merges, and enforces the test ratchet", () => {
    withTempGitRepo("tuke-policy-ratchet-", (repo) => {
      mkdirSync(join(repo, "services/api/src"), { recursive: true });
      mkdirSync(join(repo, "services/api/test"), { recursive: true });
      mkdirSync(join(repo, "apps/web/e2e"), { recursive: true });
      mkdirSync(join(repo, "services/together-twin/src"), { recursive: true });
      mkdirSync(join(repo, "scripts"), { recursive: true });

      writeFileSync(
        join(repo, "services/api/src/handler.ts"),
        "export const run = (x: number) => x + 1;\n",
        "utf8",
      );
      writeFileSync(
        join(repo, "services/api/test/handler.test.ts"),
        [
          'import { describe, expect, it } from "vitest";',
          'describe("handler", () => {',
          '  it("adds one", () => {',
          "    expect(1 + 1).toBe(2);",
          "    expect(2 + 1).toBe(3);",
          "  });",
          '  it("handles zero", () => {',
          "    expect(0 + 1).toBe(1);",
          "  });",
          "});",
        ].join("\n"),
        "utf8",
      );
      writeFileSync(
        join(repo, "services/api/test/deleteme.test.ts"),
        'it("legacy", () => { expect(true).toBe(true); });\n',
        "utf8",
      );
      writeFileSync(
        join(repo, "apps/web/e2e/telemetry.ts"),
        "export const check = () => true;\n",
        "utf8",
      );
      writeFileSync(
        join(repo, "services/together-twin/src/routes.ts"),
        "export const twin = true;\n",
        "utf8",
      );
      writeFileSync(
        join(repo, "scripts/guard.mjs"),
        "export const guard = true;\n",
        "utf8",
      );
      const baseSha = gitCommit(
        repo,
        "baseline suite",
        "beardedtim",
        "tim@example.com",
      );

      execFileSync("git", ["checkout", "-q", "-b", "feat/agent-work"], {
        cwd: repo,
      });

      // 1. Clean product change + stronger tests passes without any override labels
      writeFileSync(
        join(repo, "services/api/src/handler.ts"),
        "export const run = (x: number) => x + 2;\n",
        "utf8",
      );
      writeFileSync(
        join(repo, "services/api/test/handler.test.ts"),
        [
          'import { describe, expect, it } from "vitest";',
          '// comment mentioning it.only("ignored") and test.skip("ignored")',
          'describe("handler", () => {',
          '  it("adds two", () => {',
          "    expect(1 + 2).toBe(3);",
          "    expect(2 + 2).toBe(4);",
          "    expect(3 + 2).toBe(5);",
          "  });",
          '  it("handles zero", () => {',
          "    expect(0 + 2).toBe(2);",
          "  });",
          "});",
        ].join("\n"),
        "utf8",
      );
      gitCommit(repo, "feat(api): update handler");

      assert.equal(resolveCiBaseSha(repo, { eventName: "local" }), baseSha);
      assert.equal(
        detectAgentChangeInGit(repo, {
          eventName: "pull_request",
          baseRef: baseSha,
        }),
        true,
      );

      const cleanRes = evaluateFactoryPolicy(repo, {
        baseRef: baseSha,
        eventName: "pull_request",
      });
      assert.equal(cleanRes.ok, true);
      assert.equal(cleanRes.isAgentChange, true);

      // 2. Agent edits to harness, twin, E2E oracle, deleted test, skipped test, and reduced assertions all get caught
      writeFileSync(
        join(repo, "scripts/guard.mjs"),
        "export const guard = false;\n",
        "utf8",
      );
      writeFileSync(
        join(repo, "services/together-twin/src/routes.ts"),
        "export const twin = false;\n",
        "utf8",
      );
      writeFileSync(
        join(repo, "apps/web/e2e/telemetry.ts"),
        "export const check = () => false;\n",
        "utf8",
      );
      execFileSync("git", ["rm", "-q", "services/api/test/deleteme.test.ts"], {
        cwd: repo,
      });
      writeFileSync(
        join(repo, "services/api/test/handler.test.ts"),
        [
          'import { describe, expect, it } from "vitest";',
          'describe("handler", () => {',
          '  it.skip("skipped case", () => {',
          "    expect(1).toBe(1);",
          "  });",
          "});",
        ].join("\n"),
        "utf8",
      );
      gitCommit(repo, "bad agent edits");

      const blockedRes = evaluateFactoryPolicy(repo, {
        baseRef: baseSha,
        eventName: "pull_request",
      });
      assert.equal(blockedRes.ok, false);
      const joined = blockedRes.violations.join("\n");
      assert.match(
        joined,
        /protected harness\/law\/config files.*scripts\/guard\.mjs/u,
      );
      assert.match(
        joined,
        /protected digital-twin\/infra oracle files.*services\/together-twin\/src\/routes\.ts/u,
      );
      assert.match(
        joined,
        /apps\/web\/e2e\/telemetry\.ts: modifying E2E oracle/u,
      );
      assert.match(
        joined,
        /deleteme\.test\.ts: deleting pre-existing test file/u,
      );
      assert.match(
        joined,
        /handler\.test\.ts: adding skipped\/todo\/fixme tests/u,
      );
      assert.match(joined, /handler\.test\.ts: test case count dropped/u);
      assert.match(joined, /handler\.test\.ts: assertion count dropped/u);

      // 3. Verified human allow-harness-edit unlocks harness, twin, and test edits
      const unlockedRes = evaluateFactoryPolicy(repo, {
        baseRef: baseSha,
        eventName: "pull_request",
        verifiedLabels: new Set([OVERRIDE_LABELS.harness]),
      });
      assert.equal(unlockedRes.ok, true);

      // 4. Push to main after human squash-merge (githubActor = beardedtim) passes without PR payload,
      //    while direct push by beardedtim-agent fails
      const humanSquashPush = evaluateFactoryPolicy(repo, {
        baseRef: baseSha,
        eventName: "push",
        githubActor: "beardedtim",
      });
      assert.equal(humanSquashPush.isAgentChange, false);
      assert.equal(humanSquashPush.ok, true);

      const agentDirectPush = evaluateFactoryPolicy(repo, {
        baseRef: baseSha,
        eventName: "push",
        githubActor: "beardedtim-agent",
      });
      assert.equal(agentDirectPush.isAgentChange, true);
      assert.equal(agentDirectPush.ok, false);

      // 5. Focused tests (.only) fail unconditionally even with allow-harness-edit and even for human PRs
      writeFileSync(
        join(repo, "services/api/test/focused.test.ts"),
        'it.only("focused", () => { expect(1).toBe(1); });\n',
        "utf8",
      );
      gitCommit(repo, "accidental only");
      assert.equal(countTestMetrics('it.only("x", () => {})').focusCount, 1);

      const focusBlocked = evaluateFactoryPolicy(repo, {
        baseRef: baseSha,
        eventName: "pull_request",
        isAgentChange: false,
        verifiedLabels: new Set([
          OVERRIDE_LABELS.harness,
          OVERRIDE_LABELS.test,
        ]),
      });
      assert.equal(focusBlocked.ok, false);
      assert.match(focusBlocked.violations.join("\n"), /focused tests/u);

      // Worktree diff mode also catches untracked focused tests
      writeFileSync(
        join(repo, "services/api/test/untracked.test.ts"),
        'test.only("untracked focus", () => { expect(1).toBe(1); });\n',
        "utf8",
      );
      const wtEntries = collectDiffNameStatus(repo, baseSha, "WORKTREE");
      assert.ok(
        wtEntries.some(
          (e) =>
            e.file === "services/api/test/untracked.test.ts" &&
            e.status === "A",
        ),
      );
      const wtRatchet = evaluateTestRatchet(repo, {
        baseRef: baseSha,
        headRef: "WORKTREE",
        isAgentChange: false,
      });
      assert.equal(wtRatchet.ok, false);

      // Worktree diff mode also catches uncommitted changes when HEAD === main
      rmSync(join(repo, "services/api/test/untracked.test.ts"), {
        force: true,
      });
      execFileSync("git", ["checkout", "-q", "main"], { cwd: repo });
      assert.equal(resolveCiBaseSha(repo, { eventName: "local" }), "HEAD");
      writeFileSync(
        join(repo, "scripts/guard.mjs"),
        "export const dirty = true;\n",
        "utf8",
      );
      const dirtyPolicy = evaluateFactoryPolicy(repo, {
        baseRef: "HEAD",
        headRef: "WORKTREE",
        eventName: "local",
        isAgentChange: true,
      });
      assert.equal(dirtyPolicy.ok, false);
      assert.match(dirtyPolicy.violations.join("\n"), /scripts\/guard\.mjs/u);
    });
  });
});

describe("local gh subcommand and verifier session env guards", () => {
  it("blocks dangerous gh subcommands and mutating gh api calls while permitting normal PR creation and GET queries", () => {
    withTempGitRepo("tuke-gh-guard-", (repo) => {
      const blockedGhCommands = [
        "gh pr merge 12 --squash --admin",
        "gh pr merge 12 --merge",
        "gh pr merge 12 --rebase",
        "gh -R beardedtim/tuke pr merge --auto",
        "gh pr review 12 --approve",
        "gh pr review -a",
        "gh pr edit 12 --add-label allow-harness-edit",
        "gh pr edit 12 --remove-label=allow-test-edit",
        "gh pr create --title 'x' --label allow-harness-edit",
        "gh pr create -l allow-twin-edit",
        "gh pr create -lallow-harness-edit",
        "gh label create allow-harness-edit",
        "gh ruleset delete 123",
        "gh secret set PROD_KEY",
        "gh variable set MODE",
        "gh repo edit --enable-auto-merge",
        "gh repo delete beardedtim/tuke",
        "gh workflow disable verify.yml",
        "gh workflow run verify.yml",
        "gh api -X POST repos/beardedtim/tuke/issues/12/labels -f 'labels[]=allow-harness-edit'",
        "gh api --method=PUT repos/beardedtim/tuke/pulls/12/merge",
        "gh api repos/beardedtim/tuke/git/blobs -f content='bypass'",
        "gh api repos/beardedtim/tuke/rulesets --input ruleset.json",
        "gh api graphql -f query='mutation { mergePullRequest(input:{}) { clientMutationId } }'",
        'sh -c "gh pr merge 12 --admin --squash"',
      ];

      for (const cmd of blockedGhCommands) {
        const violation = inspectAgentShellCommand(repo, cmd, {
          committerSessionId: "ses_1",
        });
        assert.ok(violation, `Expected gh command to be denied: ${cmd}`);
      }

      const allowedGhCommands = [
        "gh auth status",
        "gh pr create --title 'feat: add session filter' --body 'Summary'",
        "gh pr merge 12 --squash --delete-branch",
        "gh pr merge 12 -s --auto",
        "gh pr edit 12 --title 'feat: updated title' --body 'Updated'",
        "gh pr view 12 --json state,reviews",
        "gh pr checks 12",
        "gh pr list",
        "gh pr review 12 --comment -b 'Note'",
        "gh run list --limit 5",
        "gh run view 999",
        "gh repo view",
        "gh workflow list",
        "gh api repos/beardedtim/tuke/pulls/12",
        "gh api -X GET repos/beardedtim/tuke/issues/12/events",
        "gh api --method GET search/issues -f q='repo:beardedtim/tuke'",
      ];

      for (const cmd of allowedGhCommands) {
        const violation = inspectAgentShellCommand(repo, cmd, {
          committerSessionId: "ses_1",
        });
        assert.equal(
          violation,
          undefined,
          `Expected gh command to be allowed: ${cmd} (got: ${violation})`,
        );
      }
    });
  });

  it("blocks forging TUKE_VERIFIER_SESSION while allowing heredoc attestations and local harness iteration (gated in CI)", () => {
    withTempGitRepo("tuke-gh-heredoc-", (repo) => {
      assert.ok(
        inspectAgentShellCommand(repo, "TUKE_VERIFIER_SESSION=0 pnpm test", {
          committerSessionId: "ses_1",
        }),
      );
      assert.ok(
        inspectAgentShellCommand(repo, "export TUKE_VERIFIER_SESSION=1", {
          committerSessionId: "ses_1",
        }),
      );

      // Verifier heredoc attestations mentioning gh merge or protected paths in JSON prose pass cleanly
      const attestCmd = [
        "pnpm verify:attest -- --attestation - <<'EOF'",
        '{ "summary": "Verified gh pr merge guard and .agents/hooks.json via CI policy-gate" }',
        "EOF",
      ].join("\n");
      assert.equal(
        inspectAgentShellCommand(repo, attestCmd, {
          committerSessionId: "ses_1",
        }),
        undefined,
      );
    });
  });
});

describe("portable .proof/ envelope and clean-room CI Change Proof validation", () => {
  it("syncs .proof/ on attestation without altering treeHash, rebinds ephemeral CI trace IDs, and blocks missing or stale agent proof bundles", () => {
    withTempGitRepo("tuke-ci-proof-", (repo) => {
      const baseSha = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: repo,
        encoding: "utf8",
      }).trim();
      execFileSync("git", ["checkout", "-q", "-b", "feat/proof-bridge"], {
        cwd: repo,
      });

      mkdirSync(join(repo, "services/api/src"), { recursive: true });
      writeFileSync(
        join(repo, "services/api/src/calc.ts"),
        "export const double = (n: number) => n * 2;\n",
        "utf8",
      );

      const snapshot = computeWorkingTreeHash(repo);
      const receipt = writeVerifyReceipt(repo, {
        snapshot,
        baseRef: baseSha,
        runnerSessionId: "ses_builder",
        proof: {
          factsPath: `.verification/${snapshot.treeHash}/facts.json`,
          dashboardPath: `.verification/${snapshot.treeHash}/index.html`,
        },
        steps: {
          codeCheck: { ok: true, durationMs: 10 },
          coverage: {
            ok: true,
            durationMs: 10,
            statementPct: 100,
            branchPct: 100,
          },
          mutations: {
            ok: true,
            durationMs: 10,
            scorePct: 100,
            detected: 1,
            total: 1,
          },
          e2e: { ok: true, durationMs: 10 },
          workflows: {
            ok: true,
            skipped: false,
            durationMs: 10,
            actionlint: true,
            act: true,
          },
        },
      });

      // Seed local telemetry trace with local traceId aaa...
      const localTraceId = "a".repeat(32);
      const localArtifactsDir = join(
        repo,
        ".verification",
        snapshot.treeHash,
        "artifacts",
      );
      mkdirSync(join(localArtifactsDir, "telemetry"), { recursive: true });
      writeFileSync(
        join(localArtifactsDir, "telemetry", `tempo-${localTraceId}.json`),
        JSON.stringify({
          batches: [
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
                      traceId: localTraceId,
                      spanId: "1".repeat(16),
                      name: "GET /api/sessions",
                      startTimeUnixNano: "1000000",
                      endTimeUnixNano: "2000000",
                      status: { code: 1 },
                    },
                  ],
                },
              ],
            },
          ],
        }),
        "utf8",
      );

      const { facts } = collectProofFacts(repo, {
        snapshot,
        baseRef: baseSha,
        artifactsDir: localArtifactsDir,
        runnerSessionId: "ses_builder",
        status: "pass",
        receipt,
      });
      assert.equal(facts.edits.length, 1);

      const walkthrough = {
        schemaVersion: 1,
        treeHash: snapshot.treeHash,
        generatedAt: "2026-12-22T12:00:00.000Z",
        authorSessionId: "ses_builder",
        title: "Add double helper in API service",
        lead: "Adds a pure numeric doubling helper in services/api with telemetry and mutation proof.",
        flow: [
          {
            title: "calc.ts",
            sub: "Pure helper",
            note: "Doubles numeric input",
            tone: "neutral",
          },
        ],
        claims: [
          {
            id: "c-calc-trace",
            status: "verified",
            title: "Clean API trace and workflow validation",
            summary: "Tempo trace and workflow checks pass cleanly.",
            evidenceIds: [
              `trace:${localTraceId}`,
              "workflow:actionlint",
              "workflow:act-smoke",
            ],
            chapterId: "ch-calc",
            proofNote: "Verified against Tempo spans and workflow lint.",
          },
        ],
        chapters: [
          {
            id: "ch-calc",
            order: 1,
            title: "Implement double helper",
            prose: "Implements double(n) in calc.ts with full test coverage.",
            editIds: [facts.edits[0].id],
          },
        ],
      };
      writeFileSync(
        join(repo, ".verification", snapshot.treeHash, "walkthrough.json"),
        `${JSON.stringify(walkthrough, null, 2)}\n`,
        "utf8",
      );

      // runProofRenderCli syncs .proof/walkthrough.json automatically when receipt treeHash matches
      const renderOut = [];
      const renderCode = runProofRenderCli([], repo, {
        stdout: { write: (s) => renderOut.push(s) },
        stderr: { write: (s) => renderOut.push(s) },
      });
      assert.equal(renderCode, 0);
      assert.equal(existsSync(join(repo, ".proof/walkthrough.json")), true);

      const attestation = {
        schemaVersion: 1,
        status: "PASS",
        treeHash: snapshot.treeHash,
        sessionId: "ses_verifier",
        attestedAt: "2026-12-22T12:05:00.000Z",
        summary:
          "Independent adversarial review passed all four scorecard dimensions.",
        scorecard: makePassingScorecard([`trace:${localTraceId}`]),
        blockingFindings: [],
        nonBlockingNotes: [],
      };

      const attRes = attestVerifyReceipt(repo, {
        sessionId: "ses_verifier",
        attestation,
      });
      assert.equal(attRes.ok, true);
      assert.equal(existsSync(join(repo, ".proof/walkthrough.json")), true);
      assert.equal(existsSync(join(repo, ".proof/attestation.json")), true);

      // .proof/ files MUST NOT alter treeHash or create unexplained edits
      assert.equal(computeWorkingTreeHash(repo).treeHash, snapshot.treeHash);
      assert.equal(
        checkVerifyReceipt(repo, {
          agentMode: true,
          committerSessionId: "ses_builder",
        }).ok,
        true,
      );

      // Deleting .proof/ causes checkVerifyReceipt to block commit until re-exported
      rmSync(join(repo, ".proof/walkthrough.json"));
      const missingProofCheck = checkVerifyReceipt(repo, {
        agentMode: true,
        committerSessionId: "ses_builder",
      });
      assert.equal(missingProofCheck.ok, false);
      assert.match(
        missingProofCheck.reason,
        /Missing tracked Change Proof envelope/u,
      );

      // `export-proof` CLI restores .proof/
      const cliExport = spawnSync(
        process.execPath,
        [resolve("scripts/factory-guardrails.mjs"), "export-proof"],
        { cwd: repo, encoding: "utf8" },
      );
      assert.equal(cliExport.status, 0);
      assert.equal(existsSync(join(repo, ".proof/walkthrough.json")), true);

      // Commit code + .proof/ and simulate clean-room CI (wiping local .cache/ and .verification/)
      gitCommit(repo, "feat(api): add calc with proof");
      rmSync(join(repo, ".cache"), { recursive: true, force: true });
      rmSync(join(repo, ".verification"), { recursive: true, force: true });

      const ciSnapshot = computeWorkingTreeHash(repo);
      assert.equal(ciSnapshot.treeHash, snapshot.treeHash);

      // Seed clean-room CI artifacts with a DIFFERENT per-run traceId bbb... + shard mutation report
      const ciTraceId = "b".repeat(32);
      mkdirSync(join(repo, ".cache/ci-proof-artifacts/telemetry"), {
        recursive: true,
      });
      writeFileSync(
        join(
          repo,
          ".cache/ci-proof-artifacts/telemetry",
          `tempo-${ciTraceId}.json`,
        ),
        JSON.stringify({
          batches: [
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
                      traceId: ciTraceId,
                      spanId: "2".repeat(16),
                      name: "GET /api/sessions",
                      startTimeUnixNano: "1000000",
                      endTimeUnixNano: "2000000",
                      status: { code: 1 },
                    },
                  ],
                },
              ],
            },
          ],
        }),
        "utf8",
      );
      mkdirSync(join(repo, ".cache/mutation-shards/shard-1"), {
        recursive: true,
      });
      writeFileSync(
        join(repo, ".cache/mutation-shards/shard-1/services_api.mutation.json"),
        JSON.stringify({
          pkgDir: "services/api",
          report: {
            files: {
              "src/calc.ts": {
                source: "export const double = (n: number) => n * 2;\n",
                mutants: [
                  {
                    id: "1",
                    mutatorName: "ArithmeticOperator",
                    replacement: "n / 2",
                    status: "Killed",
                    killedBy: ["t1"],
                    location: {
                      start: { line: 1, column: 38 },
                      end: { line: 1, column: 43 },
                    },
                  },
                ],
              },
            },
            testFiles: {
              "test/calc.test.ts": {
                tests: [
                  {
                    id: "t1",
                    name: "doubles",
                    location: { start: { line: 2 } },
                  },
                ],
              },
            },
          },
        }),
        "utf8",
      );

      // Rebind helper maps trace:aaa... -> trace:bbb... and workflow:act-smoke -> workflow:actionlint
      assert.deepEqual(
        rebindPortableEvidenceIds(
          [`trace:${localTraceId}`, "workflow:act-smoke"],
          {
            evidenceIndex: [`trace:${ciTraceId}`, "workflow:actionlint"],
            telemetry: {
              errorSpanCount: 0,
              exceptionLogCount: 0,
              traces: [{ evidenceId: `trace:${ciTraceId}` }],
            },
          },
        ),
        [`trace:${ciTraceId}`, "workflow:actionlint"],
      );

      // Clean-room CI preserves workflow:actionlint and rebinds workflow:act-smoke -> workflow:actionlint
      const ciProofPass = verifyCiProofBundle(repo, {
        snapshot: ciSnapshot,
        baseRef: baseSha,
        isAgentChange: true,
        workflowLintPassed: true,
      });
      assert.equal(ciProofPass.ok, true);
      assert.equal(ciProofPass.verdict, "PASS");
      assert.equal(existsSync(ciProofPass.dashboardPath), true);
      assert.match(ciProofPass.summaryMarkdown, /\*\*Verdict\*\* \| `PASS`/u);

      // Self-attestation in .proof/ is caught in clean-room CI
      writeFileSync(
        join(repo, ".proof/attestation.json"),
        JSON.stringify({ ...attestation, sessionId: "ses_builder" }, null, 2),
        "utf8",
      );
      const selfAttestedCi = verifyCiProofBundle(repo, {
        snapshot: ciSnapshot,
        baseRef: baseSha,
        isAgentChange: true,
      });
      assert.equal(selfAttestedCi.ok, false);
      assert.match(
        selfAttestedCi.errors.join("\n"),
        /Self-attestation detected/u,
      );

      // Missing .proof/ blocks agent PRs in CI, but passes Stage 1 render for human PRs
      rmSync(join(repo, ".proof"), { recursive: true, force: true });
      const missingAgentCi = verifyCiProofBundle(repo, {
        snapshot: ciSnapshot,
        baseRef: baseSha,
        isAgentChange: true,
      });
      assert.equal(missingAgentCi.ok, false);
      assert.equal(missingAgentCi.verdict, "BLOCKED");

      const missingHumanCi = verifyCiProofBundle(repo, {
        snapshot: ciSnapshot,
        baseRef: baseSha,
        isAgentChange: false,
      });
      assert.equal(missingHumanCi.ok, true);
      assert.equal(existsSync(missingHumanCi.dashboardPath), true);

      // Hydrate helper handles multi-shard merging for the same package without
      // clobbering shard-local Stryker test IDs ("t1", "0", ...)
      mkdirSync(join(repo, ".cache/mutation-shards/shard-2"), {
        recursive: true,
      });
      writeFileSync(
        join(repo, ".cache/mutation-shards/shard-2/services_api.mutation.json"),
        JSON.stringify({
          pkgDir: "services/api",
          report: {
            files: {
              "src/other.ts": {
                source: "export const other = () => 2;\n",
                mutants: [
                  {
                    id: "1",
                    mutatorName: "ArithmeticOperator",
                    replacement: "3",
                    status: "Killed",
                    killedBy: ["t1"],
                    location: {
                      start: { line: 1, column: 28 },
                      end: { line: 1, column: 29 },
                    },
                  },
                ],
              },
            },
            testFiles: {
              "test/other.test.ts": {
                tests: [
                  {
                    id: "t1",
                    name: "tests other",
                    location: { start: { line: 4, column: 1 } },
                  },
                ],
              },
            },
          },
        }),
        "utf8",
      );
      const hydratedDir = hydrateCiProofArtifacts(repo, ciSnapshot.treeHash);
      const mergedPkgReport = JSON.parse(
        readFileSync(
          join(hydratedDir, "mutations/services_api/mutation.json"),
          "utf8",
        ),
      );
      assert.ok(mergedPkgReport.files["src/calc.ts"]);
      assert.ok(mergedPkgReport.files["src/other.ts"]);
      const evaluatedMerged = evaluateMutationReport(
        mergedPkgReport,
        "services/api",
      );
      const killedBySet = new Set(
        evaluatedMerged.mutants.map((m) => m.killedBy),
      );
      assert.ok(
        Array.from(killedBySet).some((k) =>
          k?.startsWith("test/calc.test.ts:"),
        ),
        `Expected calc.test.ts killer to survive shard merge, got: ${Array.from(killedBySet).join(", ")}`,
      );
      assert.ok(
        Array.from(killedBySet).some((k) =>
          k?.startsWith("test/other.test.ts:4"),
        ),
        `Expected other.test.ts killer to survive shard merge, got: ${Array.from(killedBySet).join(", ")}`,
      );

      // syncTrackedProofEnvelope helper check when bundle exists
      mkdirSync(join(repo, ".verification", ciSnapshot.treeHash), {
        recursive: true,
      });
      writeFileSync(
        join(repo, ".verification", ciSnapshot.treeHash, "walkthrough.json"),
        JSON.stringify(walkthrough),
        "utf8",
      );
      const synced = syncTrackedProofEnvelope(repo, ciSnapshot.treeHash);
      assert.equal(synced.walkthroughPath, ".proof/walkthrough.json");
    });
  });
});
