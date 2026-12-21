# Epic: Verification Harness — Trust & Speed Foundation

## Context & Goal

`tuke` already enforces static checks (`biome`, `knip`, `jscpd`, `scripts/check-architecture.mjs`, `.suppressions.txt`), V8 diff coverage, Stryker diff mutation testing, Vitest (`@effect/vitest` + Chromium Browser Mode), full-stack Playwright E2E with WCAG/ergonomics + PWA + LGTM (Tempo/Loki) checks, OpenCode plugins (`code-check`, `verify-gate`), and an adversarial `verifier` subagent.

However, an audit of the harness from the **orchestrating engineer's perspective** surfaced three high-leverage trust and speed gaps that must be closed before scaling up parallel feature work:

1. **Harness Self-Sabotage & Floating Container Tags:** Interrupted Stryker runs leave `.stryker-tmp/` behind (such as `apps/web/.stryker-tmp/`), while `packages/*/tsconfig.json`, `services/api/tsconfig.json`, and `knip.json` do not exclude `.stryker-tmp` or `dist`. Meanwhile, `compose.services.yaml` uses floating `:latest` tags without healthchecks on `lgtm`/`alloy`, and `compose.dev.yaml` is missing `node_modules` volume isolation for `packages/widgets` and `packages/features`.
2. **Porous Multi-Commit Diffs, Spoofable Receipts & No Remote CI:** `scripts/git-diff-lines.mjs` only checks uncommitted edits or `HEAD~1..HEAD` (allowing multi-commit branches to launder untested earlier commits), `pnpm verify:receipt:write` can be run standalone without executing `task verify`, `.cache/verify-receipt.json` does not enforce separate-session `verifier` attestation, `verify-gate` misses common shell wrappers, and there is no clean-room CI pipeline.
3. **Slow / Blind Inner Loop on Idle:** `scripts/check-files.mjs` only walks 1-hop reverse dependencies for typechecking, skips downstream behavioral tests when shared `packages/*` change, runs `jscpd` only among edited files (missing copy-paste from unmodified files), and `.opencode/plugins/code-check` misses files modified via `shell` commands.

---

## Ticket Index & Execution Order

Because parallel worktree port/DB isolation belongs to the next epic, **execute and verify these tickets sequentially (`01 → 02 → 03 → 04 → 05`)** so `task verify` runs cleanly after every step without port or service collisions:

| Order | Ticket                                                                                                               | Summary                                                                                                                                                                   | Primary Surface                                                                                                          |
| :---: | :------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------- |
| **1** | [`01-harden-exclusions-and-pin-containers.md`](./01-harden-exclusions-and-pin-containers.md)                         | Exclude `.stryker-tmp`/`dist` across TS, Knip, and Vitest; fix `compose.dev.yaml` volume drift; pin `compose.services.yaml` tags and add `lgtm`/`alloy` healthchecks.     | `tsconfig.json`, `knip.json`, `vitest.config.ts`, `compose.*.yaml`                                                       |
| **2** | [`02-branch-merge-base-and-honest-diff-scoring.md`](./02-branch-merge-base-and-honest-diff-scoring.md)               | Diff full feature branches via `git merge-base`; clean `.stryker-tmp` on abort; stop counting `Timeout` as `Killed`; narrow `BOOTSTRAP_ENTRY`.                            | `scripts/git-diff-lines.mjs`, `scripts/check-diff-*.mjs`                                                                 |
| **3** | [`03-fast-inner-loop-blast-radius-checks.md`](./03-fast-inner-loop-blast-radius-checks.md)                           | Walk transitive reverse package deps for types + downstream Vitest runs; run full-repo native `jscpd`; detect `shell`-modified dirty files in `code-check`.               | `scripts/check-files.mjs`, `.opencode/plugins/code-check/index.ts`                                                       |
| **4** | [`04-tamper-evident-receipts-and-verifier-attestation.md`](./04-tamper-evident-receipts-and-verifier-attestation.md) | Replace `verify:receipt:write` with `scripts/run-verify.mjs` (receipt v2); enforce separate-session `verifier` attestation (`OPENCODE_SESSION_ID`); harden `verify-gate`. | `scripts/run-verify.mjs`, `scripts/verify-receipt.mjs`, `.opencode/plugins/verify-gate/`, `.opencode/agents/verifier.md` |
| **5** | [`05-clean-room-github-actions-ci.md`](./05-clean-room-github-actions-ci.md)                                         | Add GitHub Actions workflow matching Node `24`, `pnpm@12.29.0`, `task`, and pinned Docker services to enforce `task verify` on PRs and `main`.                            | `.github/workflows/verify.yml`                                                                                           |

> **Note on file overlap:** Tickets `01` and `05` have zero code overlap with `02`–`04`, while `02`, `03`, and `04` all append unit suites to `scripts/verification-scripts.test.mjs`.

---

## Shared Guardrails for Every Agent Implementing a Ticket

Before starting any ticket in this folder, read `AGENTS.md`, `.docs/ARCHITECTURE.md`, and this file:

- **Check installed package schemas/types first:** Per `AGENTS.md`, inspect `node_modules` (e.g., `node_modules/knip/schema.json`, `apps/web/node_modules/@stryker-mutator/core/schema/stryker-schema.json`, `node_modules/jscpd/README.md`) rather than guessing CLI flags or config keys from older major versions.
- **No new suppressions or unapproved packages:** Fix underlying issues rather than adding lines to `.suppressions.txt`. Do not add third-party packages outside `pnpm-workspace.yaml` without asking the user; `scripts/*.mjs` must continue using Node `24` built-in modules (`node:*`).
- **Definition of Done (`tuke-verify`):** Every coding, UI, API, or infrastructure ticket requires loading the `tuke-verify` skill (`.agents/skills/tuke-verify/SKILL.md`), passing full `task verify`, passing an independent review by the `verifier` subagent (`VERDICT: PASS`), and reporting raw execution evidence separately from reasoning before committing. (Changes touching **only** `.docs/**` and/or `.tickets/**` fast-path via `pnpm check:lint` without `task verify` or `verifier`.)
