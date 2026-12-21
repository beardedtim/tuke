# Architecture

These are the rules for how the code in `tuke` fits together. They are rules, not suggestions: when
code and this document disagree, the code is wrong. Each rule is followed by the reason for it, so
you can apply its intent to cases the rule does not name.

`tuke` is a personal goal assistant built around pursuing a single goal (the user's: becoming a
better disciple of Jesus). It acts as an Agent that builds generative UI and helps research
theological data (such as the corpus in `~/Projects/soren`).

The design is hexagonal and **Effect-first**: we use **Effect** for typed errors, schemas,
dependency injection (`Layer` / `Context`), and IO wherever it applies. React UI is built in layers
that know nothing about how they are wired, **apps** do all the client wiring, and **services** are
standalone Effect server processes reached over HTTP.

> **Stop and ask before going outside these layers.**
>
> This document defines only the layers we are building first: `api-contract`, `components`,
> `widgets`, `features`, `apps`, and `services`. Layers such as `use-cases`, `adapters`, and `lib`
> are intentionally deferred until we need them.
>
> **If you are an agent and believe your task needs a new layer or a new workspace package outside
> those listed below, STOP work and ask the user before creating it.**

## Layers at a glance

| Layer        | Package              | One-line purpose                                                                                  |
| ------------ | -------------------- | ------------------------------------------------------------------------------------------------- |
| api-contract | `@tuke/api-contract` | Shared Effect `HttpApi` definition (routes, request/response schemas) used by both apps and API.  |
| components   | `@tuke/components`   | Domain-agnostic React building blocks.                                                            |
| widgets      | `@tuke/widgets`      | Components composed with internal state and a declared context.                                   |
| features     | `@tuke/features`     | Widgets and components grouped into a unit of value, whose layer provides its widgets' contracts. |
| apps         | `apps/<name>`        | React PWA(s) that wire routing, state, Effect runtimes/layers, and feature contracts.             |
| services     | `services/<name>`    | Standalone Effect server processes (e.g. the API). Reached over HTTP, never imported.             |

## Import matrix

Read across: may the row layer import the column layer?

| ↓ imports →      | api-contract | components | widgets | features | apps | services |
| ---------------- | ------------ | ---------- | ------- | -------- | ---- | -------- |
| **api-contract** | ❌           | ❌         | ❌      | ❌       | ❌   | ❌       |
| **components**   | ❌           | ✅         | ❌      | ❌       | ❌   | ❌       |
| **widgets**      | ❌           | ✅         | ❌      | ❌       | ❌   | ❌       |
| **features**     | ❌           | ✅         | ✅      | ❌       | ❌   | ❌       |
| **apps**         | ✅           | ✅         | ✅      | ✅       | ❌   | ❌       |
| **services**     | ✅           | ❌         | ❌      | ❌       | ❌   | ❌       |

- ✅ allowed
- ❌ forbidden

Within a layer: components may import other components. Widgets **must not** import other widgets,
and features **must not** import other features. Composing widgets is a feature's job, and
composing features is an app's job. Apps never import other apps, and services never import other
services.

Why: each layer is a flat set of independent units. Anything that needs two units together belongs
to the layer above.

## Runtime topology

- **Production:** a **Caddy** reverse proxy sits in front of both the React **PWA** (static assets)
  and the **API** service (`services/api`). The browser talks to a single origin; Caddy routes API
  requests to the API process and serves the PWA for everything else.
- **Local development:** the API and PWA run directly in dev mode (no Caddy required locally). The
  PWA reaches the API via its configured dev URL or Vite dev proxy.
- **External theological data:** theological corpora (such as `~/Projects/soren`) live outside
  `tuke`. Only **services** reach external data sources and model providers; the browser never
  calls them directly.

Why: keeping the API and external sources behind one origin in production avoids CORS sprawl and
keeps keys, corpus access, and agent loops off the client. Running both in dev mode keeps the local
feedback loop fast.

## Repository layout

```
packages/
  api-contract/
  components/
  widgets/
  features/
apps/
  <name>/
    src/
      main.tsx      # entry: wires runtime/layers and renders `App`
      routes.tsx    # route table: path → shell and screen
      shell/        # persistent chrome around screens
      screens/      # one folder per screen
services/
  <name>/
    src/            # Effect server: HTTP routes, schemas, services, layers
    test/           # tests against the service seam
infra/
  Caddyfile.dev     # dev reverse proxy config for serving the PWA and API together
```

- Every directory under `packages/` is a pnpm workspace package named `@tuke/<layer>`. Apps are
  named `@tuke/app-<name>`, and services `@tuke/service-<name>`.
- Each package exposes **one public entry**, `index.ts`. Importing any other path inside another
  package (a deep import) is forbidden.
- A package's `package.json` dependencies **are** its import allowlist. If a layer may not import
  something, it must not be listed as a dependency.

Why: package boundaries make an import of an unlisted workspace package fail to resolve, not only
fail lint. A single entry point keeps each package's public surface deliberate.

## Third-party packages

- The pnpm **catalog** in `pnpm-workspace.yaml` is the only source of approved third-party packages
  and their versions. Every third-party dependency in every package **must** use the `catalog:`
  protocol (or a named catalog, `catalog:<name>`).
- Being in the catalog does not make a package usable everywhere. Each layer may use only the catalog
  entries its rules allow:

| Layer        | May use                                                              |
| ------------ | -------------------------------------------------------------------- |
| api-contract | `effect` only (schemas and `HttpApi` definitions). No IO, no UI.     |
| components   | `react` and UI/styling libraries. No Effect IO.                      |
| widgets      | `react` and UI/styling libraries.                                    |
| features     | `react` and UI/styling libraries.                                    |
| apps         | Anything in the catalog (React, PWA tooling, router, `effect`, etc.) |
| services     | `effect`, `@effect/*`, server/data libraries. No React or UI.        |

Validation and wire schemas use **Effect Schema** (`effect/Schema` / `@effect/schema`, per the
catalog version). Do not introduce a second validation library without asking the user.

Why: one place to approve and pin dependencies, plus per-layer limits so that, for example, an HTTP
client or server library can never end up inside a component.

## Effect conventions

We use **Effect** wherever we do IO, validation, error modeling, or dependency wiring:

- **Typed errors over throwing.** Expected failures (network errors, non-2xx responses, schema
  decode failures, missing resources, provider outages, refused inputs) live in the Effect error
  channel (`E`) as tagged data (`Data.TaggedError` or tagged unions). Do not `throw` for expected
  failures. A defect (`die` / thrown exception) means a bug: one of our own invariants is broken.
- **Dependencies as services and layers.** In `services/` (and client IO inside `apps/`), declare
  ports as Effect services (`Context.Tag` / `Effect.Service`) and provide implementations via
  `Layer`. Never construct IO clients at module top level.
- **Schema at every boundary.** Decode and encode untrusted data (HTTP bodies, query params,
  external API responses, persisted state, generative UI payloads) with Effect Schema at the edge
  of the layer that reads it.
- **Cancellation and streaming.** Use Effect's fiber interruption and `Stream` for cancellable or
  streaming agent responses rather than ad-hoc `AbortController` plumbing where Effect covers the
  path.

Why: a `catch` cannot tell an outage from a bug, and a function that throws says nothing in its
type about how it fails. Making errors and dependencies part of the type lets the compiler enforce
that every failure is handled and keeps every unit testable by swapping a `Layer`.

## Context contracts

Widgets and features get what they need from props or from a **context they declare themselves**.
The consumer owns the contract, and an ancestor is responsible for providing it.

Each contract comes in two halves, the state contract and the actions, each in its own context and
set by a provider:

- **State contract** (`XxxContract`): the data a unit reads. It changes often. Any member the unit
  calls **during render** is state, even if it is a function.
- **Actions** (`XxxActions`): functions the unit calls only from event handlers and effects, never
  during render. Their identity never changes while their provider stays mounted.
- **Provider**: any element rendering `<XxxContext value>` or `<XxxActionsContext value>`.

A widget or feature that needs context **must** export exactly these six things:

```ts
// The state: what the consumer reads, and nothing more.
export interface AssistantContract {
  readonly messages: readonly AssistantMessage[];
  readonly status: ReplyStatus;
}

// The actions: called only from handlers and effects.
export interface AssistantActions {
  readonly send: (text: string) => void;
  readonly stop: () => void;
}

// The React contexts. No default value.
export const AssistantContext = createContext<AssistantContract | null>(null);
export const AssistantActionsContext = createContext<AssistantActions | null>(
  null,
);

// The accessors. Each throws when its provider is missing.
export function useAssistant(): AssistantContract {
  const value = use(AssistantContext);
  if (value === null) {
    throw new Error(
      "useAssistant must be used inside an <AssistantContext> provider",
    );
  }
  return value;
}

export function useAssistantActions(): AssistantActions {
  const value = use(AssistantActionsContext);
  if (value === null) {
    throw new Error(
      "useAssistantActions must be used inside an <AssistantActionsContext> provider",
    );
  }
  return value;
}
```

Rules:

1. Name them `XxxContract`, `XxxContext`, `useXxx()`, `XxxActions`, `XxxActionsContext`, and
   `useXxxActions()`. A unit with no actions exports only the first three; one with no state only
   the last three.
2. Each context **must not** have a usable default value. Each accessor **must** throw when its
   provider is missing: `"useXxx must be used inside a <XxxContext> provider"` and
   `"useXxxActions must be used inside a <XxxActionsContext> provider"`.
3. **A contract is provided by any ancestor in the layer that owns it**, and the **nearest provider
   wins**. Apps (App, routes, shells, screens and their components) provide feature contracts.
   Features provide their widgets' contracts, adapting from their own as needed. An app never
   provides a widget's contract. A unit's state and actions may be provided at different levels.
4. To re-wire a region, wrap it in a new provider. To replace one action and keep the rest, the
   wrapping parent reads the outer value and spreads it while keeping action identity stable.
5. In production code, every value passed to an `XxxActionsContext` keeps a stable identity for the
   lifetime of the providing component (via a shared helper such as `useStableActions` from
   `@tuke/components`). Tests and fake parents may pass plain recording fakes.
6. Navigation, identity, API calls, and Effect execution reach features **only** as contract
   members (actions and state). Features and widgets never import a router, an auth library, an
   Effect runtime, or an HTTP client.

Why: the contract is the seam, owned by its consumer. Tests provide a fake contract one level down,
and a missing provider fails loudly instead of rendering wrong data quietly. The owning layer
bounds the ripple of a contract change. Splitting actions out keeps identity stable so consumers
that only call actions do not re-render when state changes.

## Layers

### components — `@tuke/components`

Domain-agnostic React building blocks that can be mixed and matched anywhere in the application.

**MAY**

- Import `react`, other components, and approved UI/styling catalog packages.
- Hold **local, UI-only** state: `useState`, `useRef`, `useId`, `useReducer` for interaction
  mechanics such as an open dropdown or a focused item.
- Export generic React hooks with no domain knowledge (such as `useStableActions`).

**MUST NOT**

- Import from `widgets`, `features`, `apps`, or `services`.
- Reference domain concepts (goals, theology, passages, assistant turns). Components describe UI,
  not domain.
- Consume context.
- Perform IO, run Effects, or call APIs.
- Hold data that outlives the component.

Why: the rule is "no knowledge of the app," not "no hooks." A component that knows nothing about
the app can be reused anywhere and needs nothing but props to render.

### widgets — `@tuke/widgets`

Components composed into something with internal state and a declared context.

**MAY**

- Import `components` and approved UI/styling catalog packages.
- Hold internal state.
- Define custom hooks, which stay **private** to the widget. The exceptions are the exported
  `useXxx` and `useXxxActions` contract accessors.
- Declare and consume its own context contract (see [Context contracts](#context-contracts)).

**MUST NOT**

- Import other widgets, `features`, `apps`, or `services`.
- Get data or behaviour except through props or its own declared contract.
- Perform IO or run Effect programs directly.

Why: getting every behaviour through props or a declared contract keeps widgets self-contained and
testable with a mock provider.

### features — `@tuke/features`

A unit of user value: widgets and components grouped together, with the contexts they need set up.

**MAY**

- Import `components`, `widgets`, and approved UI/styling catalog packages.
- Hold UI state.
- Define custom hooks.
- Declare and consume its own context contract.

**MUST**

- Ensure an ancestor within the feature provides the context contracts of every widget it renders,
  built from its own contract and state.

**MUST NOT**

- Import other features, `apps`, or `services`.
- Perform IO, import a router, or run Effect programs directly. It calls its actions and reads state
  from its contract.

Why: a feature is the boundary an app plugs into. It hides its widgets from the app and its app
from its widgets.

### apps — `apps/<name>`

The React PWA(s) and any other entry points that wire the client tree together.

**MAY**

- Import `components`, `widgets`, `features`, and any catalog package needed for the client
  (routing, PWA tooling, Effect client/runtime, state).

**MUST**

- Own auth, routing, PWA registration/manifest, client Effect runtimes/layers, and app state
  containers.
- Talk to `services` only over HTTP.
- Ensure an ancestor in the app provides the context contract of every feature it renders.
- Expose app state and Effect-driven actions to features **only** through their declared
  contracts.

**MUST NOT**

- Import another app or any `services/*` package.
- Put Node-only modules, server secrets, or database/corpus drivers in browser code.

Why: all knowledge of _which_ implementation is used lives in the app and nowhere else.

#### Routes, shells and screens

An app that has URLs splits its tree into three parts, all inside the app:

- **Routes** (`src/routes.tsx`): the route table. Each path maps to one screen and one shell.
- **Shells** (`src/shell/`): the persistent chrome rendered around the screens. A shell composes
  features (such as navigation) and provides their contracts, just as a screen does.
- **Screens** (`src/screens/<name>/`): one per route. A screen composes features into a page.

A screen **MUST**:

- Compose features and ensure an ancestor provides the context contract of every feature it
  renders.
- Turn route params and app state into contract values.

A screen **MUST NOT**:

- Be imported by anything outside its app.
- Import another screen. Shared composition belongs in a feature.

Only routes, shells, and screens may import the router.

Why: features are units of value and know nothing about pages. Deciding which features share a
page, which shell it sits in, and wiring them to the URL is the app's job.

### services — `services/<name>`

Standalone **Effect** server processes that run beside the apps (starting with `services/api`).

**MAY**

- Import Node built-ins (`node:*`), read configuration via Effect `Config`, and use any catalog
  entry that is not React or UI (`effect`, `@effect/*`, HTTP server, storage, AI/model SDKs,
  external corpus clients).
- Own its storage, migrations, and agent loop.

**MUST**

- Stand alone: hold its own HTTP routes, wire schemas, domain logic, services/ports (`Context.Tag` /
  `Effect.Service`), `Layer` implementations, and storage.
- Compose dependencies through Effect `Layer`s rather than module-level singletons.
- Return expected failures through the Effect error channel (`E`) as tagged data.
- Validate all incoming and outgoing wire payloads with Effect Schema.
- Reach any other service or external corpus (such as `~/Projects/soren`) only over HTTP/network
  protocols configured via environment/config, never through an import or shared database.

**MUST NOT**

- Import any `@tuke/*` package (other than `@tuke/api-contract`) or another service.
- Import React or any UI library.
- Be imported by any app or package.

Why: a service has no React tree and no context contracts. Standing alone means the PWA and API
meet strictly at the HTTP wire contract, with no build-time coupling between client and server.

## Data & action flow

A user or agent interaction flows through the layers in one direction:

1. A feature declares its contract (`XxxContract` and `XxxActions`) and reads them with `useXxx()`
   and `useXxxActions()`.
2. The feature (or one of its widgets via the feature) invokes an action from `XxxActions`.
3. The app's implementation runs the Effect program (calling `services/api` over HTTP via the
   app's wired layers and decoding responses with Effect Schema).
4. The app updates its state from the resulting values, events, or streamed chunks.
5. The app provides the new state through `XxxContext`, and the feature re-renders. Action
   identities stay stable, so consumers that only read actions do not re-render.

```
feature ──action()─▶ app (Effect runtime / Layers) ──HTTP──▶ services/api (Effect)
    ▲                                                               │
    └──────────── state via XxxContext ◀── decoded stream/values ◀──┘
```

In production, HTTP traffic between `app` and `services/api` passes through **Caddy**. In local
development, the dev server talks directly to the API dev process.

## Enforcement

These tools keep the rules honest from day one:

- **pnpm workspace + `catalog:`:** every package lists its allowed dependencies in `package.json`,
  referencing `catalog:` in `pnpm-workspace.yaml`. Unlisted workspace imports fail to resolve.
- **Biome:** formatting, linting, `useImportType` / `useExportType`, and
  `noUndeclaredDependencies` (catching imports of packages missing from a workspace package's
  `package.json`, including root devDependencies). Keeps browser code free of Node modules and
  `process.env` globals via Biome's Node rules.
- **knip:** detects unused files, unused exports, and unused or unlisted dependencies across the
  pnpm workspace so dead code and stray packages don't accumulate.
- **jscpd:** detects copy-pasted code across packages and services. Duplication is a signal to
  extract a shared component, widget, or (after asking the user) a new layer.
- **Architecture & suppression checker (`scripts/check-architecture.mjs` + `.suppressions.txt`):**
  enforces approved workspace layers, `catalog:` versions, the import matrix, single `index.ts`
  entries (no deep imports), intra-layer widget/feature/screen isolation, Context Contract shape
  and missing-provider messages, `TukeStyleProvider` encapsulation, Effect error-channel rules in
  `services/`, and an explicit `.suppressions.txt` allowlist for any `biome-ignore` or `@ts-*`
  directive.
- **Vitest (`@effect/vitest` + Vitest Browser Mode on Playwright Chromium):** exercises Effect
  schemas, property tests, and in-memory `HttpApiTest` service seams in Node, and mounts React UI
  components, contracts, and `apps/web` in headless Chromium. `scripts/check-files.mjs` (triggered
  by `.opencode/plugins/code-check`) runs `vitest related` automatically on edited files.
- **Playwright full-stack & observability verification (`apps/web/e2e/`, `task verify:e2e`):**
  boots the real `@tuke/service-api` and production PWA build against ParadeDB, Redis, Grafana
  Alloy, Loki, and Tempo; fails on any `console.error`, uncaught `pageerror`, failed request, or
  HTTP `5xx`; runs `@axe-core/playwright` WCAG 2.1 AA + mobile viewport/touch ergonomics checks in
  light and dark themes; exercises Service Worker prompt-update toast reload and offline app-shell
  boot; and queries Tempo and Loki to confirm end-to-end distributed trace propagation
  (`tuke-web` → `tuke-api`) and zero browser exceptions.
- **Anti-greenwashing diff gates (`task check:coverage`, `task check:mutations`):** enforces V8
  statement (≥90%) and branch (≥80%) coverage plus Stryker mutation testing (≥80% killed) on changed
  lines in `git diff`.
- **Commit & push verification gates (`.githooks/`, `.opencode/plugins/verify-gate`,
  `scripts/verify-gate-guard.mjs`, `scripts/run-verify.mjs`, `scripts/verify-receipt.mjs`):**
  `task verify` runs `scripts/run-verify.mjs`, which executes all mechanical gates in order, verifies
  the working tree did not drift during the run, and stamps a `schemaVersion: 2` content-hashed
  receipt in `.cache/verify-receipt.json` covering all non-doc/non-ticket files (`treeHash` excludes
  `HEAD`, so receipts and attestations remain valid across `git add` and `git commit`). Agent commits
  and pushes also require a separate-session `verifier` `PASS` attestation recorded via
  `pnpm verify:attest` (`verifier.sessionId !== committerSessionId`). Git hooks
  (`core.hooksPath = .githooks`) and the hardened `verify-gate` plugin (forwarding
  `event.sessionID`) block `--no-verify` / `-n` / `core.hooksPath` bypasses, nested shell wrappers,
  forged session env vars, and direct receipt edits, while changes touching **only** `.docs/**`
  and/or `.tickets/**` fast-path with Biome lint/format checks only.
- **Clean-room GitHub Actions CI (`.github/workflows/verify.yml`):** mirrors the local toolchain
  (Node `24`, `pnpm/action-setup@v6` reading `packageManager`, Go-Task v3, `fetch-depth: 0`
  checkouts, and pinned `compose.services.yaml` containers) on every pull request and push to
  `main`. Changes touching **only** `.docs/**` or `.tickets/**` fast-path through `pnpm check:lint`;
  all other changes run full `task verify` with `CI=true` and PR `TUKE_DIFF_BASE=origin/<base_ref>`
  branch-diff enforcement, confirm the stamped receipt v2 via
  `pnpm verify:receipt:check -- --mechanical-only`, dump Docker logs on failure, upload receipt and
  Playwright artifacts, and tear down volumes cleanly.
- **Conditional workflow checks (`scripts/check-workflows.mjs`):** when files under `.github/`
  change, `check:files` runs pinned `rhysd/actionlint:1.7.12` (Docker, with bundled `shellcheck`),
  and `task verify` runs `actionlint` plus a local `nektos/act` (`v0.2.99`) Docker smoke run of
  `.github/workflows/verify.yml` against a synthetic docs-only `push` event (skipped inside
  `CI=true` and skipped whenever `.github/` is untouched). On-demand commands: `task check:workflows`
  and `task ci:local`.
- **Independent adversarial review (`.agents/skills/tuke-verify/SKILL.md` symlinked at
  `.opencode/skills`, `.opencode/agents/verifier.md`, `.opencode/commands/verify.md`):** a
  read-only `verifier` subagent audits diffs in fresh context against `.docs/ARCHITECTURE.md`, user
  requirements, test falsifiability, and runtime/visual evidence before completion.

If you believe you need to introduce an additional enforcement tool (such as a dependency graph
checker or custom lint plugin), or ignore a Biome/knip/jscpd rule, explain why before doing so.

## Deferred decisions (ask before acting)

The following are deliberately left undecided for this initial draft:

- **`use-cases`, `adapters`, and `lib` packages:** do not create them until the user asks to
  extract them.
- **Specific UI library, router, persistence/database, and agent/model SDKs:** choose and add to
  `pnpm-workspace.yaml` only when approved by the user.
- **Exact integration contract with `~/Projects/soren`:** not yet defined.
