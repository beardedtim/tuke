# Ticket 05: Clean-Room GitHub Actions Full-Stack CI Workflow

- **Epic:** [Trust & Speed Foundation (`PLAN.md`)](./PLAN.md)
- **Depends on:** [`01-harden-exclusions-and-pin-containers.md`](./01-harden-exclusions-and-pin-containers.md), [`02-branch-merge-base-and-honest-diff-scoring.md`](./02-branch-merge-base-and-honest-diff-scoring.md), and [`04-tamper-evident-receipts-and-verifier-attestation.md`](./04-tamper-evident-receipts-and-verifier-attestation.md)
- **Unlocks:** Enforces the full mechanical verification harness in an untampered remote runner on every PR and push to `main`.

## Problem

All current enforcement is local (`.githooks/` and `.opencode/plugins/`). Even though `apps/web/playwright.config.ts` checks `process.env.CI`, there is no `.github/workflows/` pipeline providing a clean-room backstop where local `.cache/`, git config, or environment state cannot bypass verification.

## Files in Scope

- `.github/workflows/verify.yml` (new)
- `.docs/ARCHITECTURE.md`
- `scripts/verification-scripts.test.mjs`

## Implementation Steps

1. **Create `.github/workflows/verify.yml` matching local toolchain versions:**
   - **Triggers:** `push` on `branches: [main]` and `pull_request` on all branches.
   - **Concurrency & Permissions:**
     - `permissions: { contents: read }`
     - `concurrency`: group `verify-${{ github.workflow }}-${{ github.ref }}`, `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`.
   - **Toolchain setup (`ubuntu-latest`, `timeout-minutes: 25`):**
     - `actions/checkout@v4` with **`fetch-depth: 0`** so `scripts/git-diff-lines.mjs` can compute `git merge-base` against `origin/${{ github.base_ref }}` or `origin/main` across multi-commit PRs.
     - Install `pnpm` **before** `actions/setup-node` using **`pnpm/action-setup@v6`** (`v6+` is required for `pnpm@12.29.0` and automatically reads `"packageManager"` from `package.json`; do **not** rely on `corepack enable`, because `actions/setup-node` with `cache: "pnpm"` invokes `pnpm store path` during setup and modern runners unbundle Corepack).
     - `actions/setup-node@v4` with **`node-version: "24"`** and `cache: "pnpm"` (matching local Node `v24.13.x` native TypeScript execution in `services/api`).
     - Install Go-Task v3 (`arduino/setup-task@v2` with `version: "3.x"`).
2. **Fast-path `.docs/**` & `.tickets/**`-only PRs/pushes, otherwise run full `task verify`:**
   - `pnpm install --frozen-lockfile`
   - Detect whether all changed files in the three-dot merge-base diff (`origin/${{ github.base_ref }}...HEAD` on `pull_request`, or `${{ github.event.before }}..HEAD` on `push` when `before` is non-zero) are inside `.docs/**` or `.tickets/**`:
     - **If docs/tickets-only:** run `pnpm check:lint` (Biome format/lint in seconds) and skip Playwright browser download, Docker backing services, and `task verify` — while still reporting a green `verify` job status for GitHub branch protection.
     - **Otherwise (code/UI/API/infra changes):**
       - Install Playwright Chromium and system libraries: `pnpm --filter @tuke/app-web exec playwright install --with-deps chromium`
       - Seed default web env file: `cp apps/web/.env.example apps/web/.env`
       - Run `task verify` with environment variables:
         - `CI: "true"`
         - `TUKE_DIFF_BASE: ${{ github.event_name == 'pull_request' && format('origin/{0}', github.base_ref) || '' }}`
       - Assert the stamped v2 mechanical receipt matches the post-run working tree: `pnpm verify:receipt:check -- --mechanical-only` (ensures no build/test step dirtied tracked or untracked files in CI).
3. **Upload actionable failure diagnostics:**
   - On `if: ${{ failure() }}`, print `docker compose -f compose.services.yaml ps` and `docker compose -f compose.services.yaml logs --no-color --tail=200` so container startup or OTLP/Alloy issues are immediately visible in workflow logs.
   - On `if: ${{ !cancelled() }}`, upload `.cache/verify-receipt.json`, `apps/web/playwright-report/`, and `apps/web/test-results/` via `actions/upload-artifact@v4` (`if-no-files-found: ignore`, `retention-days: 7`).
   - On `if: ${{ always() }}`, tear down containers cleanly with `docker compose -f compose.services.yaml down -v`.
4. **Document CI in `.docs/ARCHITECTURE.md`:**
   - Add a short bullet under `## Enforcement` describing the clean-room GitHub Actions `verify` workflow and `--base` branch diff enforcement.

## Verification & Acceptance Checks

1. Add a test in `scripts/verification-scripts.test.mjs` reading `.github/workflows/verify.yml` and asserting key invariants (`fetch-depth: 0`, `pnpm/action-setup@v6` ordered before `actions/setup-node`, Node `24`, `--frozen-lockfile`, `.docs/` + `.tickets/` fast-path, `playwright install --with-deps chromium`, `TUKE_DIFF_BASE`, `task verify`, and `verify:receipt:check -- --mechanical-only`).
2. Run `pnpm code-check` to confirm `biome`, `knip`, `jscpd`, `check:arch`, and `test:scripts` all pass cleanly with `.github/workflows/verify.yml` in the repository.
3. Complete the Definition of Done in [`PLAN.md`](./PLAN.md).
