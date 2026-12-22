# Git Workflow

This document defines how branches, commits, and pull requests work in `tuke`.

## Branching

Always branch from an up-to-date `main`:

```bash
git fetch origin
git switch -c <type>/<short-kebab-description> origin/main
```

Use a prefix that matches the kind of change:

| Prefix      | Use for                                             | Example                     |
| ----------- | --------------------------------------------------- | --------------------------- |
| `feat/`     | New user-facing or system capability                | `feat/api-session-export`   |
| `fix/`      | Bug fix                                             | `fix/web-sse-reconnect`     |
| `devex/`    | Developer tooling, harnesses, CI, or local scripts  | `devex/update-verify-hooks` |
| `chore/`    | Routine maintenance, dependencies, or tickets       | `chore/bump-pnpm-catalog`   |
| `docs/`     | Documentation changes                               | `docs/git-workflow`         |
| `refactor/` | Internal code restructuring with no behavior change | `refactor/api-layer-wiring` |
| `test/`     | Test-only additions or improvements                 | `test/widgets-error-states` |

Keep branches focused on a single concern and short-lived. Delete remote and local branches once their PR is merged.

## Commit messages

Use a type prefix, an optional scope in parentheses, and an active, imperative subject line:

```text
<type>(<scope>): <active imperative subject>

<short summary of what changed and why>
```

Examples:

- `feat(API): add new handler for session export`
- `fix(web): prevent duplicate toast notifications on reconnect`
- `devex(verify): run actionlint when workflow files change`
- `docs: add Git workflow guide`
- `chore(deps): update Effect packages in catalog`

Guidelines:

- **Active, imperative subject:** Write the subject as a command ("add", "fix", "remove", "update"), not past tense ("added", "fixed"). Keep it under ~72 characters with no trailing period.
- **Summary in the description:** Include a brief commit body summarizing what changed and why. Skip restating the diff line by line; focus on intent, key decisions, and any non-obvious trade-offs.
- **Matches the PR title:** Because PRs are squash merged, the PR title and description become the final commit on `main`. Keep them clean and accurate.

## Pull requests and merging

- **All changes to `main` go through a PR.** Do not push directly to `main`.
- **All PRs are squash merged.** Every merged PR lands on `main` as a single, self-contained commit, keeping `main` linear and easy to bisect or revert.
- **Write a clear PR description.** Summarize the changes, link relevant tickets or context, and include verification evidence plus the tracked `.proof/{walkthrough,attestation}.json` Change Proof envelope on agent code PRs (see [VERIFICATION.md](./VERIFICATION.md)).
- **Keep PRs reviewable.** Prefer smaller, cohesive PRs over sweeping multi-topic branches.

## Software factory guardrails and code ownership

- **Code ownership (`.github/CODEOWNERS`):** `@beardedtim` owns all Ring 3, harness, CI workflow, hook, repo-law (`.docs/ARCHITECTURE.md`, `.docs/VERIFICATION.md`, `.docs/GIT_WORKFLOW.md`, `.docs/change-proof/**`), gate threshold, supply-chain (`pnpm-workspace.yaml`, `pnpm-lock.yaml`, `**/package.json`), digital-twin/infra (`services/together-twin/**`, `infra/**`, `compose*.yaml`), shared contract/UI (`packages/api-contract/**`, `packages/components/**`, `packages/widgets/**`), and database migration surfaces. Low-blast-radius Ring 1/2 product lanes (`packages/features/**`, `apps/web/src/screens/**`, `.tickets/**`, `.proof/**`, and non-governed `.docs/**` notes) remain unowned for fast iteration behind clean-room CI.
- **Server-side `main` ruleset (managed in GitHub Settings UI):** Enforces pull requests, squash-only merges, Code Owner review (`require_code_owner_review`), stale-review dismissal on new pushes (`dismiss_stale_reviews_on_push`), and a passing `verify` status check.

- **Human-only CI override labels:** Coding agents run as `beardedtim-agent` and are mechanically blocked from bypassing rulesets (`gh pr merge --admin`), using non-squash merge methods, approving PRs, mutating PR labels, or running non-`GET` `gh api` calls (normal `gh pr merge --squash` is permitted once GitHub's `main` ruleset checks and any required `CODEOWNERS` approvals are satisfied). When an agent PR intentionally modifies a protected surface, a human reviewer must apply the matching PR label (verified in CI via GitHub's Issue Events API):
  - `allow-harness-edit` — permits edits to `.github/**`, `scripts/**`, hooks/plugins, canonical governance docs, configs, or dependency manifests.
  - `allow-twin-edit` — permits edits to `services/together-twin/**`, `infra/**`, or `compose*.yaml`.
  - `allow-test-edit` — permits deleting pre-existing test files, editing E2E oracle helpers, adding `.skip`/`.todo`/`.fixme`, or lowering test/assertion counts in pre-existing test suites.
  - `allow-needs-review` — permits merging an agent PR whose clean-room Change Proof dashboard derives `NEEDS REVIEW` (e.g., surviving structural/string mutants above the 80% threshold).

## Day-to-day best practices

- **Stay current with `main`.** Rebase your feature branch onto `origin/main` (or merge `origin/main` into your branch) before opening or finalizing a PR so CI tests the latest state. If you rebase a branch you already pushed, use `git push --force-with-lease` rather than `--force`, and never force-push `main`.
- **Inspect your diff before committing.** Run `git status -s`, `git diff`, and `git diff --staged` before every commit. Never stage secrets (`.env`, credentials), build outputs, or leftover scratch files.
- **Respect repository git hooks.** Run `task install` so `core.hooksPath` points to `.githooks` (`pre-commit` and `pre-push`). Do not bypass hooks with `--no-verify` or `-n`.
- **Verify before opening a PR.** Follow [VERIFICATION.md](./VERIFICATION.md): run `task verify` for code, UI, API, or infrastructure changes, or `pnpm check:lint` for `.docs/**` and `.tickets/**`-only changes.
- **Revert cleanly on `main`.** If a merged change causes a regression on `main`, open a PR with `git revert <sha>` rather than rewriting `main` history.
