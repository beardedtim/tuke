# Ticket 02: Branch `merge-base` Diff Resolution & Honest Coverage/Mutation Scoring

- **Epic:** [Trust & Speed Foundation (`PLAN.md`)](./PLAN.md)
- **Depends on:** [`01-harden-exclusions-and-pin-containers.md`](./01-harden-exclusions-and-pin-containers.md)
- **Unlocks:** Ensures multi-commit branches cannot bypass diff coverage/mutation gates; used by `scripts/run-verify.mjs` (Ticket `04`) and GitHub Actions CI (Ticket `05`).

## Problem

1. `scripts/git-diff-lines.mjs` checks uncommitted changes against `HEAD`, and only falls back to `HEAD~1..HEAD` when the working tree has zero changed testable lines. On a multi-commit branch, earlier commits disappear from `check:coverage` and `check:mutations` as soon as a subsequent commit or working-tree edit exists.
2. `BOOTSTRAP_ENTRY` in `scripts/git-diff-lines.mjs` exempts `services/*/src/{main,db,observability}.ts` and `apps/*/src/{main.tsx,faro.ts}`, even though `faro.ts`, `db.ts`, and `observability.ts` contain real configuration and regex-escaping logic.
3. `scripts/check-diff-mutations.mjs` counts `"Timeout"` mutants as `"Killed"` (with a tight `timeoutMS: 2500` in headless Chromium), silently ignores `"CompileError"` and `"RuntimeError"` statuses, and does not clean `<pkgDir>/.stryker-tmp` if the Stryker child process aborts abnormally.
4. `scripts/check-diff-coverage.mjs` counts every raw line in an unexecuted file (including blank lines and comments) as an uncovered statement.

## Files in Scope

- `scripts/git-diff-lines.mjs`
- `scripts/check-diff-coverage.mjs`
- `scripts/check-diff-mutations.mjs`
- `scripts/verification-scripts.test.mjs`

## Implementation Steps

1. **Branch-wide `merge-base` resolution (`scripts/git-diff-lines.mjs`):**
   - Accept an explicit base ref via `options.baseRef`, `--base <ref>` on the CLI, or `process.env.TUKE_DIFF_BASE` (ignoring empty strings). When an explicit base ref is supplied, compute `mergeBase = git merge-base HEAD <baseRef>` (falling back to `<baseRef>` if `merge-base` is unavailable) and diff the working tree against `mergeBase` **plus** untracked non-ignored files (`git ls-files -z --others --exclude-standard`) so explicit base refs behave identically to automatic branch detection.
   - When no explicit base ref is supplied, resolve the comparison base automatically:
     1. Pick the default branch reference: `origin/main` if `git rev-parse --verify --quiet origin/main` succeeds, else `main` if `git rev-parse --verify --quiet main` succeeds.
     2. If a default branch reference exists and `HEAD` exists, compute `mergeBase = git merge-base HEAD <defaultRef>`.
     3. **Feature branch / ahead of remote (`mergeBase !== HEAD`):** Diff the working tree directly against `mergeBase` (`git diff --unified=0 --no-color <mergeBase>`) **and** add untracked non-ignored files (`git ls-files -z --others --exclude-standard`). This single diff includes every committed hunk on the branch plus staged and unstaged working-tree edits.
     4. **Direct on default branch (`mergeBase === HEAD` or no default ref):** Diff working tree against `HEAD` + untracked files; **only** when the working tree itself has zero changes at all (not merely zero testable source files!) and `HEAD~1` exists, diff `HEAD~1..HEAD`.
   - Return `resolvedBase` (e.g., the `mergeBase` OID, `"HEAD"`, or `"HEAD~1..HEAD"`) from `collectChangedTestableFiles` and log it in `check-diff-coverage.mjs` and `check-diff-mutations.mjs`.
2. **Narrow `BOOTSTRAP_ENTRY` (`scripts/git-diff-lines.mjs`):**
   - Restrict `BOOTSTRAP_ENTRY` solely to top-level mount/launch files: `/^(?:services\/[^/]+\/src\/main\.ts|apps\/[^/]+\/src\/main\.tsx)$/u`.
3. **Clean `.stryker-tmp` & tighten mutant accounting (`scripts/check-diff-mutations.mjs`):**
   - Wrap each per-package Stryker execution in `try / finally` that removes `join(rootDir, pkgDir, ".stryker-tmp")` (`rmSync(..., { recursive: true, force: true })`) both before launching Stryker and in `finally`.
   - Increase generated Stryker config `timeoutMS` to `5000` and `timeoutFactor` to `2` so normal Chromium browser overhead doesn't trigger spurious timeouts.
   - Update `evaluateMutationReport`:
     - Only `"Killed"` counts toward `detected`.
     - `"Survived"`, `"NoCoverage"`, and `"Timeout"` count toward `undetected` and are listed in `survivors` with their exact status and source location.
     - Track `"CompileError"` and `"RuntimeError"` mutants in a dedicated `errors` array; if `errors.length > 0`, `ok` must be `false` regardless of `scorePct`.
4. **Accurate unexecuted-file handling (`scripts/check-diff-coverage.mjs`):**
   - When a changed testable file is missing from `coverageByAbsPath`, mark `unexecutedFiles` and force `ok: false`. Estimate statement lines by filtering out blank lines and pure `//` / `/* ... */` comment lines when reading the file (falling back to `info.lines.size` when file contents aren't passed into pure unit-test calls).

## Verification & Acceptance Checks

Add unit tests in `scripts/verification-scripts.test.mjs` using temporary git repositories under `/tmp/opencode/`:

1. **Multi-commit feature branch test:** Create `main`, branch `feat/test`, make Commit 1 touching `services/api/src/a.ts`, Commit 2 touching `services/api/src/b.ts`, plus an uncommitted edit in `services/api/src/c.ts` and untracked `services/api/src/d.ts`. Assert `collectChangedTestableFiles` captures lines from all four files.
2. **Direct-on-`main` fallback test:** Confirm dirty-tree diff and clean-tree `HEAD~1..HEAD` fallback work in a repo with no `origin` remote.
3. **Eligibility filter test:** Assert `apps/web/src/faro.ts`, `services/api/src/db.ts`, and `services/api/src/observability.ts` are eligible (`true`), while `services/api/src/main.ts` and `apps/web/src/main.tsx` remain excluded (`false`).
4. **Mutant accounting test:** Assert `Timeout` mutants are not counted as `Killed`, and a single `CompileError` or `RuntimeError` forces `ok === false` even when 100% of other mutants are `Killed`.
5. Complete the Definition of Done in [`PLAN.md`](./PLAN.md).
