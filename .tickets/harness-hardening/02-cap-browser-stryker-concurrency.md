# Ticket 02: Cap Local Stryker Concurrency for Browser Packages

- **Epic:** [Verification Harness — CI Parity & Browser Stability (`PLAN.md`)](./PLAN.md)
- **Depends on:** None
- **Unlocks:** Reliable local `pnpm check:mutations` and `task verify` runs on `apps/web` without flaky 60s Chromium `DryRunExecutor` timeouts or manual `TUKE_STRYKER_CONCURRENCY` overrides.

## Problem

1. In `scripts/check-diff-mutations.mjs`, `resolveStrykerConcurrency` computes a single global concurrency (`Math.min(12, Math.max(2, cpus - 2))` locally) before the per-package loop.
2. Inside the per-package loop, `detectNodeVitestPool(rootDir, pkgDir)` already distinguishes Node packages (`"vmThreads"`) from browser packages (`undefined`, matched via `/\bbrowser\s*:/u` in `vitest.config.*`).
3. On high-core local machines (`cpus >= 14`), launching 12 concurrent headless Chromium runners for `apps/web` (`vitest-browser-playwright`) starves startup and triggers flaky 60s `DryRunExecutor` timeouts (`Error: Failed to run the test ... src/App.test.tsx`), whereas capping browser concurrency at `4` completes reliably in 13–25s.

## Files in Scope

- `scripts/check-diff-mutations.mjs`
- `scripts/verification-scripts.test.mjs`

## Implementation Steps

1. **Make `resolveStrykerConcurrency` browser-aware (`scripts/check-diff-mutations.mjs`):**
   - Extend `resolveStrykerConcurrency(env = process.env, cpus = availableParallelism(), options = {})` with an optional `{ isBrowser = false }` parameter (preserving backward compatibility for existing 0-, 1-, and 2-argument callers).
   - Keep `TUKE_STRYKER_CONCURRENCY` as the highest-priority override for both Node and browser packages.
   - Keep `env.CI === "true"` behavior unchanged (`Math.max(2, cpus)`, since CI runners have smaller core counts and shard files across 4 runners).
   - For local runs (`env.CI !== "true"`):
     - Node packages (`!isBrowser`): keep `Math.min(12, Math.max(2, cpus - 2))`.
     - Browser packages (`isBrowser`): cap at `Math.min(4, Math.max(2, cpus - 2))`.
2. **Resolve concurrency per package (`scripts/check-diff-mutations.mjs`):**
   - Move the `resolveStrykerConcurrency` call inside the `for (const [pkgDir, group] of byPackage)` loop after `const vitestPool = detectNodeVitestPool(rootDir, pkgDir);`, passing `{ isBrowser: vitestPool === undefined }`.

## Verification & Acceptance Checks

Add unit tests in `scripts/verification-scripts.test.mjs`:

1. **Browser cap test:** Assert `resolveStrykerConcurrency({}, 16, { isBrowser: true }) === 4` and `resolveStrykerConcurrency({}, 4, { isBrowser: true }) === 2`.
2. **Node default preserved:** Assert existing assertions (`resolveStrykerConcurrency({}, 16) === 12`, `resolveStrykerConcurrency({}, 16, { isBrowser: false }) === 12`) remain unchanged.
3. **Explicit override & CI precedence:** Assert `resolveStrykerConcurrency({ TUKE_STRYKER_CONCURRENCY: "6" }, 16, { isBrowser: true }) === 6` and `resolveStrykerConcurrency({ CI: "true" }, 4, { isBrowser: true }) === 4`.
4. Run `node --test 'scripts/*.test.mjs'` and complete the Definition of Done in [`PLAN.md`](./PLAN.md).
