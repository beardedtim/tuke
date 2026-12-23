# Epic: Verification Harness — CI Parity & Browser Stability

## Context & Goal

Retrospective findings from Epic 3 (`corpus-api-and-assistant`, PR #15) surfaced two high-severity verification-harness defects that caused avoidable CI failures and local dry-run timeouts:

1. **Non-portable `mutant:M-*` claim IDs (`scripts/proof-collect.mjs`, `scripts/proof-validate.mjs`, `.docs/VERIFICATION.md`):** Local `pnpm proof:render` accepts `mutant:M-*` IDs in `walkthrough.json` `claims[].evidenceIds` (and `.docs/VERIFICATION.md` encourages citing `mutant:*`), while clean-room CI merges 4 Stryker shards whose sequential `M-01..M-N` numbering can differ from local runs. `rebindPortableEvidenceIds` in `scripts/factory-guardrails.mjs` does not rebind `mutant:*`, causing `Verify and render clean-room Change Proof dashboard` to fail (`BLOCKED`) after a ~4 minute CI run.
2. **Uncapped local Stryker concurrency on browser packages (`scripts/check-diff-mutations.mjs`):** `resolveStrykerConcurrency` defaults to `Math.min(12, Math.max(2, cpus - 2))` (`12` workers) even for browser packages (`apps/web`, `vitest-browser-playwright`) that `detectNodeVitestPool` already identifies. Launching 12 headless Chromium workers locally causes flaky 60s `DryRunExecutor` timeouts until `TUKE_STRYKER_CONCURRENCY=4` is set manually.

---

## Ticket Index & Execution Order

Tickets `01` and `02` have zero file overlap and can be implemented independently or in a single `devex/` PR:

| Order | Ticket                                                                                                                       | Summary                                                                                                                                                                                                               | Primary Surface                                                                                              |
| :---: | :--------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------- |
| **1** | [`01-portable-proof-evidence-and-deterministic-mutant-ids.md`](./01-portable-proof-evidence-and-deterministic-mutant-ids.md) | Reject non-portable `mutant:M-*` claim references locally in `proof-validate.mjs`, sort mutants deterministically in `proof-collect.mjs`, and update `.docs/VERIFICATION.md` to cite only portable evidence prefixes. | `scripts/proof-collect.mjs`, `scripts/proof-validate.mjs`, `scripts/proof.test.mjs`, `.docs/VERIFICATION.md` |
| **2** | [`02-cap-browser-stryker-concurrency.md`](./02-cap-browser-stryker-concurrency.md)                                           | Cap default local Stryker concurrency for browser packages (`vitestPool === undefined`) in `check-diff-mutations.mjs` while preserving explicit `TUKE_STRYKER_CONCURRENCY` overrides and CI behavior.                 | `scripts/check-diff-mutations.mjs`, `scripts/verification-scripts.test.mjs`                                  |

---

## Shared Guardrails for Every Agent Implementing a Ticket

Before starting any ticket in this folder, read `AGENTS.md`, `.docs/ARCHITECTURE.md`, `.docs/GIT_WORKFLOW.md`, and `.docs/VERIFICATION.md`:

- **Protected harness surfaces:** Both tickets modify `scripts/**` (and Ticket `01` updates `.docs/VERIFICATION.md`). PRs require the human-applied `allow-harness-edit` label and `@beardedtim` Code Owner approval.
- **Zero external dependencies:** `scripts/*.mjs` must continue using Node `24` built-in modules (`node:*`) only.
- **Definition of Done:** Follow [`.docs/VERIFICATION.md`](../../.docs/VERIFICATION.md) (via the `tuke-verify` skill), including `node --test 'scripts/*.test.mjs'`, full `task verify`, and `verifier` attestation.
