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
- **Write a clear PR description.** Summarize the changes, link relevant tickets or context, and include verification evidence (see [VERIFICATION.md](./VERIFICATION.md)).
- **Keep PRs reviewable.** Prefer smaller, cohesive PRs over sweeping multi-topic branches.

## Day-to-day best practices

- **Stay current with `main`.** Rebase your feature branch onto `origin/main` (or merge `origin/main` into your branch) before opening or finalizing a PR so CI tests the latest state. If you rebase a branch you already pushed, use `git push --force-with-lease` rather than `--force`, and never force-push `main`.
- **Inspect your diff before committing.** Run `git status -s`, `git diff`, and `git diff --staged` before every commit. Never stage secrets (`.env`, credentials), build outputs, or leftover scratch files.
- **Respect repository git hooks.** Run `task install` so `core.hooksPath` points to `.githooks` (`pre-commit` and `pre-push`). Do not bypass hooks with `--no-verify` or `-n`.
- **Verify before opening a PR.** Follow [VERIFICATION.md](./VERIFICATION.md): run `task verify` for code, UI, API, or infrastructure changes, or `pnpm check:lint` for `.docs/**` and `.tickets/**`-only changes.
- **Revert cleanly on `main`.** If a merged change causes a regression on `main`, open a PR with `git revert <sha>` rather than rewriting `main` history.
