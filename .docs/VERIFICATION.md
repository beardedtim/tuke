# Agent Verification

This is the single canonical guide for verifying agent work in `tuke`. Every claim that a code, UI, API, or infrastructure change works requires **evidence executed in this session**. Do not report a non-doc task complete — and do not run `git commit` on non-doc changes — until you complete this workflow.

> **Docs & tickets fast-path:** If `git status` / `git diff` touches **only** non-governed `.docs/**` and/or `.tickets/**` files (excluding `.docs/ARCHITECTURE.md`, `.docs/VERIFICATION.md`, `.docs/GIT_WORKFLOW.md`, and `.docs/change-proof/**`), skip `task verify` and the `verifier` subagent — run `pnpm check:lint` (Biome formatting and lint) and commit directly. Canonical governance docs and Change Proof schemas require full `task verify`, `verifier` attestation, and human Code Owner approval.

---

## Agent Workflow

### 1. Run the mechanical bar (`task verify`)

> **Fast inner loop:** During iteration, run `pnpm check:files -- <paths>` and `pnpm check:mutations -- <files>` instead of full `pnpm code-check` or `task verify`, then run full `task verify` once ready to verify and commit.

Run `task verify` from the repository root (`node scripts/run-verify.mjs`, optionally passing `--base <ref>` to override diff base detection). It snapshots the working-tree hash, runs the gates below in sequence (stopping on first failure), confirms the working tree was not mutated during the run, stamps `.cache/verify-receipt.json` (`schemaVersion: 2`), collects Stage 1 proof facts, and renders the local Change Proof dashboard:

1. **`pnpm code-check`** — Biome (`--error-on-warnings`), `scripts/check-architecture.mjs` (`.docs/ARCHITECTURE.md` rules + `.suppressions.txt`), TypeScript across all workspace packages, Knip, zero-threshold `jscpd`, script unit tests (`node --test 'scripts/*.test.mjs'`), and Vitest suites (Node `@effect/vitest` + Chromium `vitest-browser-react`).
2. **`pnpm check:coverage`** — V8 diff coverage requiring **≥ 90% statements** and **≥ 80% branches** on changed lines.
3. **`pnpm check:mutations`** — Stryker mutation testing on changed line ranges requiring **≥ 80% mutants killed**. Local runs default to incremental caching under `.cache/stryker-incremental/` and `vmThreads` on non-browser packages; iterate quickly per file with `pnpm check:mutations -- <files>` (or bypass cache with `--no-incremental`). CI shards changed files across 4 runners (`--shard i/4 --report-out ...`) and enforces the global 80% threshold via `--merge-reports`.
4. **`task verify:e2e`** — Starts ParadeDB, Redis, Grafana Alloy, and LGTM (`compose.services.yaml`) and runs Playwright across `desktop-chromium` and `mobile-chromium` (Pixel 7) with zero-tolerance console/`pageerror`/failed-request/`5xx` checks, `@axe-core/playwright` WCAG 2.1 AA audits (light and dark themes), mobile viewport/touch ergonomics, Service Worker prompt-update/offline lifecycle checks, and Tempo + Loki telemetry assertions (`tuke-web` → `tuke-api`, zero unexpected exceptions).
5. **Conditional workflow checks (`scripts/check-workflows.mjs`)** — When files under `.github/` change, runs pinned `rhysd/actionlint:1.7.12` (Docker, with bundled `shellcheck`) and, outside `CI=true`, a local `nektos/act` (`v0.2.99`) Docker smoke run of `.github/workflows/verify.yml` against a synthetic docs-only `push` event (both are skipped whenever `.github/` is untouched). On-demand commands: `task check:workflows` and `task ci:local`.
6. **Receipt & proof outputs** — Writes `.cache/verify-receipt.json` (`schemaVersion: 2`: `head`, `treeHash`, `baseRef`, `runnerSessionId`, per-step metrics/durations, `proof` paths, and clears any stale `verifier` attestation), `.verification/<treeHash>/facts.json`, and an initial Stage 1 `.verification/<treeHash>/index.html`. On failure, `facts.json` and `index.html` are still written for inspection.

Fix every failure instead of adding entries to `.suppressions.txt` or bypassing hooks.

### 2. Author the Stage 2a Change Proof walkthrough (`walkthrough.json`)

After `task verify` passes and writes `.verification/<treeHash>/facts.json`, run `pnpm proof:summary` (`task proof:summary`) to inspect `treeHash`, `edits[]` IDs, coverage/mutation summaries, and grouped `evidenceIndex` entries without reading raw `facts.json`. Then author `.verification/<treeHash>/walkthrough.json` matching `.docs/change-proof/schemas/walkthrough.schema.json` (see `.docs/change-proof/SCHEMAS.md`):

- Set `treeHash` to the exact `facts.treeHash` and `authorSessionId` to your active agent session ID (`OPENCODE_SESSION_ID` or `ANTIGRAVITY_CONVERSATION_ID`).
- **100% edit accounting:** Assign every `facts.edits[].id` (`chg_*`) to exactly one execution-ordered chapter in `chapters[].editIds` (no unexplained edits, no duplicates, no invented IDs). Use plain language (`Edit 1`, `edits` - never `hunk`/`hunks`, and avoid em dashes `—`).
- **Verifiable acceptance claims:** Populate `claims[]` citing only real, portable IDs from `facts.evidenceIndex` (`test:*`, `e2e:*`, `trace:*`, `loki:*`, `preview:*`, `audit:*`, `workflow:*`) and linking each claim to a valid `chapterId`.
- Run `pnpm proof:render` (`task proof:render`) to validate `walkthrough.json` against `facts.json`, render the explained code tour into `.verification/<treeHash>/index.html`, and sync `.proof/walkthrough.json` before spawning `verifier`. The CLI exits non-zero with itemized errors if `walkthrough.json` is missing or invalid (pass `--allow-missing-walkthrough` for Stage 1 previews).

### 3. Run an independent adversarial review (`verifier` subagent)

Spawn the read-only `verifier` subagent (`.opencode/agents/verifier.md`, or `/verify`) via the `subagent` tool:

- Pass the user's **original verbatim request** and any explicit decisions made during the conversation.
- Do **not** lead the witness with excuses or self-grading; let `verifier` inspect the diff, tests, `walkthrough.json`, screenshots, and telemetry with fresh context.
- Wait for the `<background-result kind="subagent">` verdict before committing or declaring completion.

### 4. Close every blocking finding

If `verifier` returns `VERDICT: FAIL`:

- Fix every blocking finding in code, tests, or `walkthrough.json`.
- Re-run `task verify` so all gates pass and `.cache/verify-receipt.json` matches the new working tree, then update `.verification/<newTreeHash>/walkthrough.json` for the new `facts.edits[]` and run `pnpm proof:render`.
- Resume the same `verifier` child session (`sessionID`) to confirm the fixes and re-attest `PASS`.

### 5. Audit the full git diff before committing

Run `pnpm verify:receipt:check`, `git status -s`, and `git diff` (plus `git diff --staged` after staging). Confirm `.proof/walkthrough.json` and `.proof/attestation.json` are staged alongside your code changes (both are excluded from `treeHash` so clean-room CI can validate 100% edit accounting and upload the `change-proof-dashboard` artifact), every hunk is intentional, and no scratch files, debug logs, or leftover artifacts remain. After committing, verify `git status -s` and `git log -1 --oneline`.

### 6. Report evidence separately from reasoning

Structure your completion summary with:

- **Evidence:** receipt hash, `task verify` pass counts, diff coverage %, diff mutation score %, Playwright + Tempo/Loki outcomes, screenshots inspected, and `verifier` verdict.
- **Unverified:** name anything backed only by reasoning rather than execution, or write `none`.

---

## Verifier Subagent Protocol

`verifier` runs in a fresh session with read-only repository permissions. Its job is to **falsify weak work**, catch missed requirements, and verify runtime and visual evidence — never to rubber-stamp changes or edit files itself.

1. **Check the mechanical receipt first.**
   Run `pnpm verify:receipt:check -- --mechanical-only`. If the receipt is missing or stale for the current working tree, either run `task verify` yourself or record a blocking finding if it fails.

2. **Compare the diff against `.docs/ARCHITECTURE.md` and the user's request.**
   Read `.docs/ARCHITECTURE.md` and inspect `git status -s` plus `git diff HEAD` (or `git show --stat` / `git diff HEAD~1..HEAD` if verifying the latest commit), plus any untracked files. Check for:
   - Any requirement, edge case, or acceptance criterion from the user's prompt that was skipped, half-implemented, or hardcoded.
   - Semantic architecture leaks that static regexes cannot judge: domain concepts (goals, theology, passages, assistant turns) placed inside `@tuke/components`; unstable action objects passed to `XxxActionsContext` without `useStableActions`; missing Effect `Schema` decoding at untrusted boundaries; swallowed errors instead of typed `Schema.TaggedError` / `Data.TaggedError`; or IO constructed at module top-level.
   - New entries in `.suppressions.txt` that paper over fixable code issues.

3. **Audit test falsifiability.**
   Read every added or modified `.test.ts`, `.test.tsx`, and `.spec.ts` file:
   - Flag tautological or shallow assertions (`toBeDefined()`, testing mocks instead of real Effect `Layer` seams, or ignoring the error channel).
   - Ensure failure paths are tested (`Effect.flip` on typed errors, missing Context Contract provider throws, offline/`5xx` states).

4. **Inspect `walkthrough.json`, visual, & telemetry evidence.**
   - Run `pnpm proof:summary` first for a compact digest of `treeHash`, `edits[]`, `coverage`, `mutations` (including surviving mutants), `evidenceIndex`, and `verdict`, then read `.verification/<treeHash>/walkthrough.json` (and open raw `.verification/<treeHash>/facts.json` only if deeper detail is needed). Record a blocking finding if `walkthrough.json` is missing, leaves any `facts.edits[]` unexplained, or makes inaccurate claims about the diff.
   - **UI changes (`packages/components`, `packages/widgets`, `packages/features`, `apps/web`):** Verify desktop and mobile light/dark behavior by inspecting screenshots under `.verification/<treeHash>/artifacts/playwright/` or `/tmp/opencode/` with `read` (or capture headless screenshots to `/tmp/opencode/verify-*.png` and read them) to check visual hierarchy, alignment, contrast, text truncation, and toast/overlay placement.
   - **API / observability changes (`services/`, `infra/`):** Confirm Playwright E2E and LGTM payloads under `.verification/<treeHash>/artifacts/telemetry/` show clean service attribution (`tuke-web`, `tuke-api`) and zero unexpected error spans or exceptions.

5. **Record a separate-session attestation before outputting the final verdict.**
   When the mechanical v2 receipt matches the working tree, submit a validated `attestation.json` payload matching `.docs/change-proof/schemas/attestation.schema.json` using your own active agent session ID (`OPENCODE_SESSION_ID` or `ANTIGRAVITY_CONVERSATION_ID`) and the exact `treeHash`:

   ```bash
   pnpm verify:attest -- --attestation - <<'EOF'
   {
     "schemaVersion": 1,
     "status": "PASS",
     "treeHash": "<64-char sha256 matching receipt>",
     "sessionId": "<your OPENCODE_SESSION_ID or ANTIGRAVITY_CONVERSATION_ID>",
     "attestedAt": "<ISO 8601 timestamp>",
     "summary": "<concise 10..400 char evidence summary>",
     "scorecard": [
       { "key": "spec_fidelity", "label": "Spec fidelity", "status": "PASS", "note": "<5..280 chars>", "evidenceIds": [] },
       { "key": "architecture_rules", "label": "Architecture rules", "status": "PASS", "note": "<5..280 chars>", "evidenceIds": [] },
       { "key": "test_falsifiability", "label": "Test falsifiability", "status": "PASS", "note": "<5..280 chars>", "evidenceIds": [] },
       { "key": "visual_telemetry", "label": "Visual / telemetry", "status": "PASS", "note": "<5..280 chars>", "evidenceIds": [] }
     ],
     "blockingFindings": [],
     "nonBlockingNotes": []
   }
   EOF
   ```

   Rules enforced by `pnpm verify:attest`:
   - `evidenceIds` must only cite portable IDs (`test:*`, `e2e:*`, `trace:*`, `loki:*`, `preview:*`, `audit:*`, `workflow:*`, never `mutant:*`) present in `.verification/<treeHash>/facts.json.evidenceIndex` (use `[]` if none apply).
   - `status: "PASS"` requires `blockingFindings: []` and zero scorecard rows marked `"FAIL"` or `"WAIT"`.
   - `sessionId` must match the active agent session ID (`OPENCODE_SESSION_ID` or `ANTIGRAVITY_CONVERSATION_ID`, available via `pnpm exec node -p "process.env.OPENCODE_SESSION_ID ?? process.env.ANTIGRAVITY_CONVERSATION_ID ?? ''"`) and differ from `runnerSessionId`.
   - Record `"FAIL"` with populated `blockingFindings` (`location`, `category`, `summary`, `requiredEvidence`) whenever any blocking issue remains.
   - `pnpm verify:attest` writes `.verification/<treeHash>/attestation.json`, mirrors its summary into `.cache/verify-receipt.json`, validates `.verification/<treeHash>/walkthrough.json` when `status` is `"PASS"` (while still allowing `"FAIL"` attestations to record findings and render `BLOCKED` HTML even if `walkthrough.json` is missing, incomplete, or invalid JSON), and automatically re-renders `.verification/<treeHash>/index.html`. (The legacy `--verdict PASS|FAIL --summary "..."` flag form is still accepted by `scripts/verify-receipt.mjs`, but `verifier` should use `--attestation`.)

6. **Respond in this exact output format:**

   ```markdown
   VERDICT: PASS | FAIL

   ## Observed Evidence

   - Receipt & gates: <output of `pnpm verify:receipt:check` / `task verify`>
   - Diff scope: <files reviewed>
   - Visual / telemetry checks: <screenshots read or trace/log checks run, or "N/A — no UI/telemetry surface touched">

   ## Blocking Findings

   - `path/to/file.ts:line` — <what fails spec, architecture, test quality, or visual quality, and what evidence is needed to pass>
     (Write "None." only when VERDICT is PASS.)

   ## Non-Blocking Notes

   - <optional minor observations, or "None.">
   ```

---

## Enforcement Mechanisms

- **Receipt v2 (`scripts/run-verify.mjs`, `scripts/verify-receipt.mjs`, `.cache/verify-receipt.json`):** `treeHash` hashes sorted non-doc/non-ticket files and symlinks while excluding `HEAD`, so matching receipts and attestations remain valid across `git add` and `git commit`. Agent mode requires both passing mechanical steps and a separate-session `verifier` `PASS` attestation (`verifier.sessionId !== committerSessionId`).
- **Inner-loop checks (`.opencode/plugins/code-check`, `.agents/hooks.json` `PostToolUse`, `scripts/check-files.mjs`):** OpenCode runs `pnpm check:files` automatically after edits; Antigravity runs fast Biome + `check-architecture` checks via `.agents/hooks.json` `PostToolUse` on `edit_file`/`write_file` (with `pnpm check:files -- <paths>` available on demand for transitive typechecks, `knip`, downstream Vitest, and full-repo `jscpd`).
- **Git hooks (`.githooks/pre-commit`, `.githooks/pre-push` via `core.hooksPath = .githooks`):**
  - Agent sessions (`TUKE_AGENT_SESSION=1`, `ANTIGRAVITY_AGENT=1`, `OPENCODE_SESSION_ID`, or `ANTIGRAVITY_CONVERSATION_ID` set) first enforce `beardedtim-agent <coding-agent@mck-p.com>` via `scripts/git-identity.mjs check` (even on `.docs/**` / `.tickets/**`-only changes) and require a matching receipt v2 **and** separate-session `verifier` `PASS` attestation on code changes.
  - `.docs/**` / `.tickets/**`-only changes run `pnpm check:lint` on commit and skip full verification on push.
  - Human sessions pass immediately with a matching mechanical receipt v2 (`--mechanical-only`); otherwise `pre-commit` runs `pnpm code-check` + `pnpm check:coverage`, and `pre-push` runs `task verify`.
- **Cross-harness `verify-gate`, `.env` secret guard, `gh` guard, read-only `verifier`, and git/gh identity (`.agents/hooks.json`, `scripts/agy-pre-tool-hook.mjs`, `scripts/git-identity.mjs`, `scripts/verify-gate-guard.mjs`, `.opencode/plugins/verify-gate`, `.opencode/plugins/git-identity`):**
  - Blocks `--no-verify` / `-n` / `core.hooksPath` bypasses, nested shell wrappers, forged session env vars (`OPENCODE_SESSION_ID=`, `TUKE_AGENT_SESSION=`, `ANTIGRAVITY_CONVERSATION_ID=`, `ANTIGRAVITY_AGENT=`, `TUKE_VERIFIER_SESSION=`), and direct edits to `.cache/verify-receipt.json`.
  - Blocks `gh pr merge --admin`/`--merge`/`--rebase` (allowing `gh pr merge --squash` behind GitHub's server-side `main` ruleset), `gh pr review --approve`, `gh pr` label mutations (`--add-label`, `--remove-label`, `--label`, `-l`), `gh label`, `gh ruleset`, `gh secret`, `gh variable`, mutating `gh repo` / `gh workflow` commands, and non-`GET` `gh api` calls. Harness, script, and digital-twin edits remain allowed locally for fast iteration and are gated in GitHub Actions CI (`policy-gate` + `.github/CODEOWNERS`).
  - Mechanically denies direct reads of `.env` / `.env.*` secret files (excluding `.env.example`, while permitting `node --env-file` / `--env-file-if-exists`) across file read tools and shell commands.
  - Denies `edit_file` / `write_file` from read-only `verifier` sessions in Antigravity during active pending verification passes and after attestation.
  - Injects `beardedtim-agent <coding-agent@mck-p.com>`, `GIT_SSH_COMMAND` (`~/.ssh/id_ed25519_machine`), and isolated `GH_CONFIG_DIR` (`~/.config/gh-agent`) on agent `git` and `gh` commands.
- **Fixture, factory & proof CLIs:** `pnpm check:factory` (`task check:factory`) runs the local factory policy gate and test ratchet; `pnpm proof:summary` (`task proof:summary`) prints a compact Change Proof digest for `latest` or `<treeHash>`; `pnpm proof:render` / `pnpm proof:export` / `pnpm proof:serve` render, sync `.proof/{walkthrough,attestation}.json`, and serve `.verification/<treeHash>/index.html`; `pnpm aimock:validate` (`task aimock:validate`) validates `infra/aimock/fixtures/*.json` against the pinned `aimock` container and `jscpd`.
- **Clean-room GitHub Actions CI & Software Factory Gates (`.github/workflows/verify.yml`, `scripts/factory-guardrails.mjs`, `.github/CODEOWNERS`):** Mirrors the local toolchain (Node `24`, `pnpm/action-setup@v6`, Go-Task v3, `fetch-depth: 0` checkouts, and pinned `compose.services.yaml` containers) on every pull request and push to `main`.
  - `detect` routes non-governed `.docs/**` / `.tickets/**`-only diffs through `lint` (`pnpm check:lint`), while canonical governance files (`.docs/ARCHITECTURE.md`, `.docs/VERIFICATION.md`, `.docs/GIT_WORKFLOW.md`, `.docs/change-proof/**`) always take the full verification pipeline.
  - `policy-gate` executes `scripts/factory-guardrails.mjs` from `origin/<base>` when present on pull requests, verifies via the GitHub Issue Events API that any override labels (`allow-harness-edit`, `allow-twin-edit`, `allow-test-edit`, `allow-needs-review`) were applied by a human actor rather than `beardedtim-agent` or a bot, blocks unapproved agent edits to harness/law/config or digital-twin/infra files, and enforces the Test Ratchet (blocking `.only`, unapproved `.skip`/`.todo`/`.fixme`, deleted pre-existing test files, E2E oracle edits, or dropped test/assertion counts).
  - Non-doc changes fan out in parallel across `code-check` (`pnpm code-check` + `pnpm check:coverage`, with `scripts/` and `.suppressions.txt` pinned to `origin/<base>` unless `allow-harness-edit` is active), `e2e` (`task verify:e2e`, with `services/together-twin`, `infra/aimock`, and `compose.services.yaml` pinned to `origin/<base>` unless `allow-twin-edit` or `allow-harness-edit` is active), and 4-way sharded `mutations`, then join in `verify` which merges shard reports, assembles clean-room `facts.json`, validates `.proof/walkthrough.json` and `.proof/attestation.json`, uploads the `change-proof-dashboard` HTML bundle, and fails agent PRs unless the derived Change Proof verdict is `PASS` (or `NEEDS REVIEW` with human `allow-needs-review`).
- **Change Proof Dashboard schemas:** See `.docs/change-proof/SCHEMAS.md` for the 3-stage pipeline (`facts.json`, `walkthrough.json`, `attestation.json`, `index.html`), trust boundaries, cross-file validation rules, and deterministic verdict derivation (`BLOCKED` / `NEEDS REVIEW` / `PASS`).
- **Entry points:**
  - `AGENTS.md` — mandatory repository instruction for agents.
  - `.agents/skills/tuke-verify/SKILL.md` (symlinked at `.opencode/skills`) — skill loader wrapper.
  - `.agents/hooks.json` & `.agents/mcp_config.json` — Antigravity Pre/PostToolUse hooks and `@chakra-ui/react-mcp` server config.
  - `.opencode/agents/verifier.md` — `verifier` subagent definition and permissions.
  - `.opencode/commands/verify.md` — `/verify` slash-command launcher.
