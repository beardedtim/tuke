---

name: tuke-verify
description: "Verify tuke changes before reporting work complete or committing: runs task verify (static checks, architecture rules, V8 diff coverage, Stryker diff mutations, Playwright desktop+mobile E2E, WCAG/layout audits, and LGTM trace/log checks), delegates an independent adversarial review to the verifier subagent, and reports raw evidence separately from reasoning."
---

# tuke Verification Workflow

Every claim that a code, UI, API, or infrastructure change works requires **evidence executed in this session**. Do not report a code, UI, API, or infrastructure task complete — and do not run `git commit` on non-doc changes — until you complete this workflow.

> **Docs & tickets fast-path:** If `git status` / `git diff` touches **only** `.docs/**` and/or `.tickets/**`, skip `task verify` and the `verifier` subagent — run `pnpm check:lint` and commit directly.

## Steps

1. **Run the full mechanical bar (`task verify`).**
   Run `task verify` from the repository root. It executes, in order:
   - `pnpm code-check`: Biome (`--error-on-warnings`), `scripts/check-architecture.mjs` (`.docs/ARCHITECTURE.md` rules + `.suppressions.txt`), TypeScript across all workspace packages, Knip, zero-threshold `jscpd`, script unit tests, and Vitest suites (Node `@effect/vitest` + Chromium `vitest-browser-react`).
   - `pnpm check:coverage`: V8 diff coverage requiring **≥ 90% statements** and **≥ 80% branches** on changed lines.
   - `pnpm check:mutations`: Stryker `10.2.0` mutation testing on changed line ranges requiring **≥ 80% mutants killed**.
   - `task verify:e2e`: Starts ParadeDB, Redis, Grafana Alloy, and LGTM (`compose.services.yaml`) and runs Playwright across `desktop-chromium` and `mobile-chromium` (Pixel 7) with zero-tolerance console/pageerror/`5xx` checks, `@axe-core/playwright` WCAG 2.1 AA audits, mobile viewport/touch ergonomics, PWA update/offline lifecycle checks, and Tempo + Loki telemetry assertions.
   - `pnpm verify:receipt:write`: Stamps `.cache/verify-receipt.json` for the current working-tree content hash (required by `.opencode/plugins/verify-gate` and `.githooks/pre-commit`).

   Fix every failure instead of adding entries to `.suppressions.txt` or bypassing hooks (`--no-verify` is blocked).

2. **Run an independent adversarial review (`verifier` subagent).**
   Spawn the `verifier` subagent via the `subagent` tool:
   - Pass the user's **original verbatim request** and any explicit decisions made during the conversation.
   - Do **not** lead the witness with excuses or self-grading; let the `verifier` inspect `git diff`, tests, screenshots, and telemetry with fresh context.
   - Wait for the `<background-result kind="subagent">` verdict before committing or declaring completion.

3. **Close every blocking finding.**
   If `verifier` returns `VERDICT: FAIL`:
   - Fix every blocking finding in code or tests.
   - Re-run `task verify` so all gates pass and `.cache/verify-receipt.json` matches the new file contents.
   - Resume the same `verifier` child session (`sessionID`) to confirm the fixes until it returns `VERDICT: PASS`.

4. **Audit the full git diff before committing.**
   Run `git status -s` and `git diff` (plus `git diff --staged` after staging). Confirm every hunk is intentional and no scratch files, debug logs, or leftover artifacts remain. After committing, verify `git status -s` and `git log -1 --oneline`.

5. **Report evidence separately from reasoning.**
   Structure your completion summary with:
   - **Evidence:** receipt hash, `task verify` pass counts, diff coverage %, diff mutation score %, Playwright + Tempo/Loki outcomes, screenshots inspected, and `verifier` verdict.
   - **Unverified:** name anything backed only by reasoning rather than execution, or write `none`.
