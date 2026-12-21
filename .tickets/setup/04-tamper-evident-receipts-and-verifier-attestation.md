# Ticket 04: Tamper-Evident Receipt Runner, Separate-Session `verifier` Attestation & Hardened `verify-gate`

- **Epic:** [Trust & Speed Foundation (`PLAN.md`)](./PLAN.md)
- **Depends on:** [`02-branch-merge-base-and-honest-diff-scoring.md`](./02-branch-merge-base-and-honest-diff-scoring.md) and [`03-fast-inner-loop-blast-radius-checks.md`](./03-fast-inner-loop-blast-radius-checks.md)
- **Unlocks:** Eliminates standalone receipt spoofing, mechanically binds `verifier` subagent approval to agent commits, and closes shell bypasses in `verify-gate`.

## Problem

1. **Spoofable receipts:** `package.json` exposes `"verify:receipt:write": "node scripts/verify-receipt.mjs write"`, which stamps `.cache/verify-receipt.json` without running any checks, and the receipt stores no gate metrics or diff base.
2. **Unverified `verifier` step:** Nothing in `verify-receipt.mjs`, `.githooks/pre-commit`, or `.opencode/plugins/verify-gate` checks whether the `verifier` subagent actually ran or returned `VERDICT: PASS` on the current `treeHash`.
3. **Bypassable shell inspection:** `.opencode/plugins/verify-gate/index.ts` matches `^git commit|push` on simple delimiter splits, missing `command git`, `env VAR=1 git`, `/usr/bin/git`, `--git-dir` / `--work-tree`, nested `bash -c "..."` / `$(...)`, abbreviated `--no-verif`, and direct shell manipulation of `.cache/verify-receipt.json` or `OPENCODE_SESSION_ID`.

## Files in Scope

- `scripts/run-verify.mjs` (new)
- `scripts/verify-gate-guard.mjs` (new pure guard module imported by `.opencode/plugins/verify-gate/index.ts`)
- `scripts/verify-receipt.mjs`
- `.opencode/plugins/verify-gate/index.ts`
- `.opencode/agents/verifier.md`
- `.agents/skills/tuke-verify/SKILL.md`
- `.githooks/pre-commit`
- `.githooks/pre-push`
- `Taskfile.yml`
- `package.json`
- `.docs/ARCHITECTURE.md`
- `scripts/verification-scripts.test.mjs`

## Implementation Steps

1. **Orchestrated verification runner (`scripts/run-verify.mjs`):**
   - Update `Taskfile.yml`'s `verify:` task to invoke `node scripts/run-verify.mjs {{.CLI_ARGS}}` (forwarding optional `--base <ref>`).
   - Remove `"verify:receipt:write"` from `package.json` and remove the `write` CLI subcommand from `scripts/verify-receipt.mjs` (keep an exported JS API used only by `run-verify.mjs` and unit tests).
   - `run-verify.mjs` must:
     1. Preserve the `.docs/` and `.tickets/` exclusion in `computeWorkingTreeHash` (`!isDocsOrTicketsPath(p)`), and ensure `treeHash` hashes **only** the sorted non-doc/non-ticket file and symlink manifest (`FILE:<relPath>:<sha256>` / `LINK:<relPath>:<sha256>`) — **do not** include `HEAD:${head}` in `treeHash` (store `head` as receipt metadata only). That guarantees a receipt and its `verifier` attestation remain valid across both `git add` and `git commit` when `git push` runs immediately afterward.
     2. Snapshot `before = computeWorkingTreeHash(rootDir)`.
     3. Execute in sequence, timing each step and stopping on the first failure:
        - `codeCheck` (`pnpm code-check`)
        - `coverage` (`runDiffCoverageCheck(rootDir, { baseRef })`)
        - `mutations` (`runDiffMutationCheck(rootDir, { baseRef })`)
        - `e2e` (`task verify:e2e`)
     4. Snapshot `after = computeWorkingTreeHash(rootDir)` and fail if `before.treeHash !== after.treeHash` (detects tests leaving untracked/mutated files behind).
     5. Stamp `.cache/verify-receipt.json` with `schemaVersion: 2`:
        - `head`, `fileCount`, `treeHash`, `baseRef` (resolved diff base), `verifiedAt`, `runnerSessionId: process.env.OPENCODE_SESSION_ID ?? null`
        - `steps`: `{ codeCheck: { ok: true, durationMs }, coverage: { ok: true, durationMs, statementPct, branchPct }, mutations: { ok: true, durationMs, scorePct, detected, total }, e2e: { ok: true, durationMs } }`
        - `verifier`: preserve an existing `verifier` block **only** if `existing.verifier?.treeHash === after.treeHash`; otherwise set `verifier: null`.
2. **Separation-of-duties `verifier` attestation & `.docs`/`.tickets` fast-path (`scripts/verify-receipt.mjs`):**
   - Preserve `isDocsOrTicketsOnlyChange(rootDir, { forPush })`:
     - On `commit` (`forPush: false`): exempt only when `dirty.length > 0 && dirty.every(isDocsOrTicketsPath)`.
     - On `push` (`forPush: true` / `--for-push`): require `dirty.every(isDocsOrTicketsPath)` **and** an upstream ref (`@{u}` or `origin/main`) where `ahead.length > 0 && ahead.every(isDocsOrTicketsPath)`, so a dirty `.tickets/` file in the working tree can never bypass `git push` verification for an unverified code commit in `HEAD`. (Verified code commits + dirty `.tickets/` files still pass `git push` via the normal `saved.treeHash === current.treeHash` check.)
   - OpenCode sets a distinct `OPENCODE_SESSION_ID` in child subagent shells compared to the parent coding agent session.
   - Add `"verify:attest": "node scripts/verify-receipt.mjs attest"` to `package.json`.
   - Implement `node scripts/verify-receipt.mjs attest --verdict <PASS|FAIL> --summary "<text>"`:
     - Require an existing valid v2 mechanical receipt matching `current.treeHash` with all four `steps.*.ok === true`.
     - Require `process.env.OPENCODE_SESSION_ID` to be non-empty.
     - Write `verifier: { status: verdict, treeHash: current.treeHash, sessionId: process.env.OPENCODE_SESSION_ID, summary, attestedAt }` into `.cache/verify-receipt.json` (exit `0` on both `PASS` and `FAIL` after recording the verdict so `verifier` can record `FAIL` cleanly).
   - Update `checkVerifyReceipt(rootDir, options)` and `node scripts/verify-receipt.mjs check [--mechanical-only] [--for-push]`:
     - First check `isDocsOrTicketsOnlyChange(rootDir, { forPush: options?.forPush })` and short-circuit `{ ok: true, exempt: true }` when true.
     - Validate `schemaVersion === 2`, all four `steps.*.ok === true`, and `saved.treeHash === current.treeHash`.
     - Resolve `committerSessionId = options?.committerSessionId ?? process.env.OPENCODE_SESSION_ID ?? null`.
     - Determine `agentMode = !options?.mechanicalOnly && process.env.CI !== "true" && (Boolean(options?.agentMode) || process.env.TUKE_AGENT_SESSION === "1" || Boolean(committerSessionId))`.
     - When `agentMode` is true, **also** require:
       1. `saved.verifier?.status === "PASS"` and `saved.verifier?.treeHash === current.treeHash` (if missing or `FAIL`, return a clear message instructing the agent to spawn the `verifier` subagent).
       2. `Boolean(saved.verifier?.sessionId)`.
       3. If `committerSessionId` is non-empty, require `saved.verifier.sessionId !== committerSessionId` so the committing coding agent cannot self-attest from its own session.
   - Keep `.githooks/pre-commit` and `.githooks/pre-push` aligned: `.docs`/`.tickets`-only changes run `pnpm check:lint` and exit `0`; human commits/pushes (where `TUKE_AGENT_SESSION` and `OPENCODE_SESSION_ID` are unset) pass with a matching mechanical receipt (`--mechanical-only`); agent commits/pushes require both mechanical + `verifier` PASS attestation.
3. **Update `verifier` subagent & `tuke-verify` docs:**
   - In `.opencode/agents/verifier.md`:
     - Ensure shell permissions allow `"pnpm verify:receipt:check*"` and `"pnpm verify:attest*"` (already covered by `"pnpm *"`, keep permissions explicit/documented).
     - Update Step 1 to run `pnpm verify:receipt:check -- --mechanical-only`.
     - Add a required step before final output: run `pnpm verify:attest -- --verdict PASS --summary "<concise evidence summary>"` (or `--verdict FAIL --summary "<first blocking finding>"`).
   - Update `.agents/skills/tuke-verify/SKILL.md` and `.docs/ARCHITECTURE.md` (`## Enforcement`) to reflect `scripts/run-verify.mjs`, mandatory separate-session `verifier` attestation, and the `.docs/` + `.tickets/` fast-path.
4. **Harden `verify-gate` (`scripts/verify-gate-guard.mjs` + `.opencode/plugins/verify-gate/index.ts`):**
   - **Important OpenCode server-plugin detail:** `.opencode/plugins/verify-gate/index.ts` executes inside the background OpenCode service process where `process.env.OPENCODE_SESSION_ID` is unset; both `ctx.permission.hook("evaluate", (event) => ...)` and `ctx.tool.hook("execute.before", (event) => ...)` provide the calling session on `event.sessionID`. Always forward `event.sessionID` as `committerSessionId` into `inspectAgentShellCommand(root, command, { committerSessionId: event.sessionID })` so separation-of-duties checks are enforced at the plugin layer as well as in `.githooks/`.
   - Extract shell-command inspection into `scripts/verify-gate-guard.mjs` (`inspectAgentShellCommand(root, command, options)`).
   - Recursively unwrap nested shell payloads (`(?:sh|bash|zsh|dash)\s+-.*c\s+["']...["']`, `$(...)`, and backticks) before scanning segments.
   - Match `git` invocations even when preceded by env assignments, `env`, `command`, `builtin`, `exec`, or path prefixes (`/usr/bin/git`), and across global git flags (`-C <path>`, `-c <k=v>`, `--git-dir(?:=|\s+)\S+`, `--work-tree(?:=|\s+)\S+`, `--no-pager`, etc.).
   - Block:
     - `--no-verif\w*` (catches `--no-verify` and git getopt prefix abbreviations), `-n` short flags on `git commit`, and `core.hooksPath` overrides.
     - Direct writes/redirections/deletions targeting `verify-receipt.json` or calling `run-verify.mjs` / `verify-receipt.mjs` with forged `OPENCODE_SESSION_ID=` or `TUKE_AGENT_SESSION=` inline env overrides.
     - `git commit` or `git push` when `checkVerifyReceipt(root, { committerSessionId: options.committerSessionId, agentMode: true, forPush: subcmd === "push" })` is not `ok`.

## Verification & Acceptance Checks

1. Add unit tests in `scripts/verification-scripts.test.mjs` covering:
   - Receipt v2 mechanical validation, working-tree edit invalidation, `.docs/` + `.tickets/`-only exemption, and receipt + `verifier` attestation survival across **both** `git add` and `git commit` (so `git push` succeeds immediately after committing verified files).
   - Separation of duties: `committerSessionId: "ses_coder"` attempting to commit a receipt attested by `"ses_coder"` fails both via CLI env and via `inspectAgentShellCommand` (`event.sessionID`), whereas attestation by `"ses_verifier"` passes; `--verdict FAIL` blocks commits; `--mechanical-only` and `CI=true` validate mechanical gates without requiring `verifier`.
   - `inspectAgentShellCommand` blocking `/usr/bin/git commit -m x`, `command git --git-dir=.git commit -m x`, `bash -c 'git commit --no-verif -m x'`, `OPENCODE_SESSION_ID=ses_other pnpm verify:attest --verdict PASS`, and `tee .cache/verify-receipt.json`, while allowing valid commits (with a valid attested receipt) and harmless commands like `git status` or `git log --grep="git commit"`.
2. Exercise the live end-to-end flow on this very ticket: run `task verify` (via `scripts/run-verify.mjs`), spawn the `verifier` subagent, confirm `verifier` runs `pnpm verify:attest -- --verdict PASS ...`, inspect `.cache/verify-receipt.json` to confirm `schemaVersion: 2` and `verifier.status === "PASS"`, and verify `pnpm verify:receipt:check` exits `0`.
