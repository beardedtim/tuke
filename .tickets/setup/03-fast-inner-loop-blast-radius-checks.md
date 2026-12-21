# Ticket 03: Fast Inner-Loop Blast-Radius Checks (`check-files` & `code-check`)

- **Epic:** [Trust & Speed Foundation (`PLAN.md`)](./PLAN.md)
- **Depends on:** [`01-harden-exclusions-and-pin-containers.md`](./01-harden-exclusions-and-pin-containers.md) (recommended after `02` to avoid merge conflicts in `scripts/verification-scripts.test.mjs`)
- **Unlocks:** Catches cross-package type/runtime breakage, repo-wide code duplication, and `shell`-edited files immediately when an agent session goes idle.

## Problem

1. **1-hop typecheck & zero downstream tests:** `scripts/check-files.mjs` only checks direct reverse dependencies (`pkg.deps.has(editedName)`). Editing `@tuke/components` misses 2-hop dependents (`@tuke/features`, `@tuke/app-web`) unless they declare a direct dependency, and `check-files.mjs` never runs Vitest in downstream packages when a shared package under `packages/*` changes.
2. **Single-file `jscpd` blind spot:** `scripts/check-files.mjs` passes `-- ...jscpdFiles` to `jscpd`, restricting clone detection to the edited files alone. Copy-pasting an existing helper from an untouched file passes `check:files` on idle and only fails much later during `task verify`. (`jscpd@5.4.3` uses a native prebuilt binary, so scanning the full workspace is sub-second.)
3. **`shell` edits bypass `code-check`:** `.opencode/plugins/code-check/index.ts` only tracks `edit`, `write`, and `apply_patch` tool hooks. Files created or mutated via `shell` (scripts, codemods, `cp`/`mv`, formatters) never trigger `pnpm check:files` on `session.idle`.

## Files in Scope

- `scripts/check-files.mjs`
- `.opencode/plugins/code-check/index.ts`
- `scripts/verification-scripts.test.mjs`

## Implementation Steps

1. **Transitive reverse-dependency resolution (`scripts/check-files.mjs`):**
   - Export a pure function `computeTransitiveDependents(workspacePackages, seedPackageNames)` using breadth-first search over `pkg.deps` (with a `visited` set so cycles cannot loop).
   - Export a pure check-planning helper `planFileChecks(workspacePackages, canonicalFiles)` so the exact check plan can be unit-tested without spawning child processes.
   - When `.ts`/`.tsx`/`tsconfig*.json`/`package.json` changes in any package, schedule `check:types` for the owning package **and** all transitive dependents that have `hasCheckTypes`.
   - Distinguish **shared contract/source edits** from **test-only edits** inside `packages/*`:
     - If an edited file inside `packages/<layer>/` is a non-test source file (not matching `/\.(?:test|spec)\.[cm]?[jt]sx?$/i`) or `package.json`, schedule `pnpm --dir <depDir> test` for every transitive dependent package that defines a `test` script (in addition to `vitest related` or `test` in the edited package).
     - If only `*.test.*` / `*.spec.*` files changed, or edits are strictly inside leaf `apps/*` / `services/*`, keep the fast local `vitest related` behavior.
2. **Full-workspace `jscpd` scan (`scripts/check-files.mjs`):**
   - Whenever `jscpdFiles.length > 0`, run `pnpm exec jscpd --config .jscpd.json` across the full repository (omitting `-- ...jscpdFiles`) so clones against untouched files fail immediately.
3. **Shell-mutation detection in `.opencode/plugins/code-check/index.ts`:**
   - Maintain a `lastCheckedFingerprints = new Map<string, string>()` (`relPath -> "${stat.mtimeMs}:${stat.size}"`) seeded lazily on plugin startup for any pre-existing dirty files (or updated after each check run).
   - Export or structure a helper using `execFileAsync("git", ["status", "--porcelain=v1", "-z", "-uall"], { cwd: root })` to list modified, staged, renamed, and untracked non-ignored paths.
   - When a `shell` or `bash` tool call completes (`execute.after`), or inside `runCheck` on `session.idle`, scan `git status` paths through `normalizeProjectPath(root, ...)`:
     - If a dirty file's current `mtimeMs:size` differs from `lastCheckedFingerprints.get(rel)`, queue it for `sessionID`.
     - Update `lastCheckedFingerprints` right before running `pnpm check:files` (and if `check:files` fails and the agent doesn't touch the file again, avoid an infinite synthetic-resume loop while re-checking immediately once any file changes).
     - Clean up deleted paths from `lastCheckedFingerprints`.

## Verification & Acceptance Checks

1. Add unit tests in `scripts/verification-scripts.test.mjs` testing `computeTransitiveDependents` and `planFileChecks`:
   - Editing `packages/components/icons/Icons.tsx` schedules `check:types` and `vitest` across `packages/widgets`, `packages/features`, and `apps/web`, plus full-repo `jscpd` (without trailing file args).
   - Editing `packages/components/icons/Icons.test.tsx` schedules `vitest related` in `packages/components` without scheduling full downstream `apps/web` tests.
   - Editing `packages/api-contract/index.ts` schedules downstream `check:types` and `vitest` in both `apps/web` and `services/api`.
2. Time `pnpm check:files -- packages/components/icons/Icons.test.tsx` and `pnpm check:files -- packages/components/icons/Icons.tsx` in the terminal to confirm clean execution and fast turnaround.
3. Complete the Definition of Done in [`PLAN.md`](./PLAN.md).
