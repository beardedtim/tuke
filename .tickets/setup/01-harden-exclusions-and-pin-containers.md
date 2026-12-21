# Ticket 01: Harden Workspace Exclusions & Pin Container Infrastructure

- **Epic:** [Trust & Speed Foundation (`PLAN.md`)](./PLAN.md)
- **Depends on:** None (run first)
- **Unlocks:** Prevents scanner blowups during mutation testing in Tickets `02`–`05` and stabilizes Docker startup for E2E and CI.

## Problem

1. Interrupted Stryker runs leave `.stryker-tmp/` sandboxes inside package directories (e.g., `apps/web/.stryker-tmp/`). Currently `packages/{api-contract,components,widgets,features}/tsconfig.json` and `services/api/tsconfig.json` only exclude `["node_modules"]` while including `"**/*.ts"` / `"**/*.tsx"`, and `knip.json` has no global `.stryker-tmp` or `dist` ignore list. An aborted Stryker run in `packages/*` breaks `pnpm check:types` and `pnpm check:unused`.
2. Vitest `coverage.exclude` is configured in `packages/components/vitest.config.ts`, but omitted in the other five Vitest configs (`api-contract`, `widgets`, `features`, `apps/web`, `services/api`), and `services/api` + `api-contract` do not exclude `.stryker-tmp/**` from test discovery.
3. `compose.services.yaml` uses floating `:latest` tags for `paradedb/paradedb`, `grafana/otel-lgtm`, and `grafana/alloy`, and lacks `healthcheck` blocks on `lgtm` and `alloy` (so `docker compose up -d --wait` returns before Grafana/Alloy are actually ready).
4. `compose.dev.yaml` isolates container `node_modules` volumes for `components` and `api-contract` under the `web` service, but was never updated when `packages/widgets` and `packages/features` were added.

## Files in Scope

- Remove stale local directory `apps/web/.stryker-tmp/` if present on disk
- `packages/api-contract/tsconfig.json`
- `packages/components/tsconfig.json`
- `packages/widgets/tsconfig.json`
- `packages/features/tsconfig.json`
- `services/api/tsconfig.json`
- `knip.json`
- `packages/api-contract/vitest.config.ts`
- `packages/components/vitest.config.ts`
- `packages/widgets/vitest.config.ts`
- `packages/features/vitest.config.ts`
- `apps/web/vitest.config.ts`
- `services/api/vitest.config.ts`
- `compose.services.yaml`
- `compose.dev.yaml`

## Implementation Steps

1. **Harden `tsconfig.json` exclusions:**
   - Update `"exclude"` in `packages/api-contract/tsconfig.json`, `packages/components/tsconfig.json`, `packages/widgets/tsconfig.json`, `packages/features/tsconfig.json`, and `services/api/tsconfig.json` to `["node_modules", "dist", ".stryker-tmp", "coverage"]`.
2. **Harden `knip.json` exclusions:**
   - Inspect `node_modules/knip/schema.json` to confirm the top-level `"ignore"` array format for Knip v6.
   - Add `"ignore": ["**/.stryker-tmp/**", "**/dist/**", "**/coverage/**"]` at the root of `knip.json`.
3. **Standardize Vitest test and V8 coverage exclusions:**
   - Do **not** change Stryker's `tempDirName` away from `.stryker-tmp` inside each package—Stryker `10.2.0` relies on upward pnpm `node_modules` resolution from inside the package directory.
   - In every workspace `vitest.config.ts`, ensure `test.exclude` includes `"node_modules/**"`, `"dist/**"`, and `".stryker-tmp/**"`, and configure `test.coverage.exclude` consistently to omit `"**/*.json"`, `"**/*.test.{ts,tsx}"`, `"**/*.spec.ts"`, `"test/**"`, `"e2e/**"`, `"dist/**"`, and `".stryker-tmp/**"`.
   - Delete any leftover `.stryker-tmp` directories currently in the working tree.
4. **Pin `compose.services.yaml` tags & add observability healthchecks:**
   - Check locally cached image tags via `docker image ls` so local verification doesn't require huge downloads, and pin explicit versions instead of `:latest` (e.g., `paradedb/paradedb:0.28.2`, `redis:7-alpine`, `grafana/otel-lgtm:0.42.0`, `grafana/alloy:v1.22.0`).
   - Add a `healthcheck` to `lgtm` probing Grafana's `/api/health` on port `3000` and a `healthcheck` to `alloy` probing `/-/ready` on port `12345` (verify which probe binary—`wget`, `curl`, or `/dev/tcp`/native subcommand—exists inside each pinned container image before finalizing the `test:` command!).
   - Update `alloy.depends_on` to wait for `lgtm` (`condition: service_healthy`).
5. **Fix `compose.dev.yaml` volume drift:**
   - Add named volumes `web_widgets_node_modules:/app/packages/widgets/node_modules` and `web_features_node_modules:/app/packages/features/node_modules` under `services.web.volumes` and declare both under top-level `volumes:`. Also pin `node:24.13-slim` (or `node:24-slim` if minor isn't cached) and `caddy:2-alpine` consistently.

## Verification & Acceptance Checks

1. Temporarily create `packages/components/.stryker-tmp/sandbox-probe/bad.ts` with broken syntax/types (`const broken: number = "nope";`), verify that `pnpm check:types`, `pnpm check:unused`, `pnpm check:lint`, `pnpm check:dupes`, and `pnpm test` all ignore it and pass, then remove `packages/components/.stryker-tmp/`.
2. Run `task services:down && task services:up` and confirm `docker compose -f compose.services.yaml ps` reports `(healthy)` for all four backing containers (`db`, `cache`, `lgtm`, `alloy`).
3. Follow the shared Definition of Done in [`PLAN.md`](./PLAN.md) (`tuke-verify` skill → `task verify` → `verifier` subagent).
