<p align="center">
  <img
    src=".docs/assets/tuke-logo.png"
    alt="tuke logo: a friendly fish wearing an amber knit beanie"
    width="144"
  />
</p>

<h1 align="center">tuke</h1>

<p align="center">
  A personal goal assistant for becoming a better disciple of Jesus, with generative UI and theological research tools.
</p>

## What tuke does

`tuke` is a personal agent built around a single goal: growing as a disciple of Jesus. It pairs a React PWA with an Effect-powered API service to build generative UI on the fly and support theological research.

## Feature demos

These recordings were captured locally against ParadeDB (38,954 indexed passages across `ccel`, `bible`, `sefaria`, and `pseudepigrapha`) using the live Together.ai model (`zai-org/GLM-5.3-Flash`).

### Sessions & study notes

Starts a new session, prompts `tuke` to draft a study note on Luke 10:38–42 (Mary and Martha) with two practical takeaways, and streams the SSE reply alongside a side-by-side TipTap study note created automatically in the workspace pane. Notice the model also surfaces its own honest caveat when a verse lookup fails before falling back to opening the chapter directly.

[![Sessions and study notes demo preview](.docs/assets/videos/notes-demo-preview.webp)](.docs/assets/videos/notes-demo.mp4)

[Watch HD MP4: notes-demo.mp4](.docs/assets/videos/notes-demo.mp4) (19s, 1280×720)

### Journals

Switches to the `/journals` desk, creates a new journal entry with a title, optional subtitle, and body in the rich-text editor, waits for automatic persistence (`Saved`), and toggles dark and light themes.

[![Journals demo preview](.docs/assets/videos/journals-demo-preview.webp)](.docs/assets/videos/journals-demo.mp4)

[Watch HD MP4: journals-demo.mp4](.docs/assets/videos/journals-demo.mp4) (22s, 1280×720)

### Corpus search & library reader

Opens `/library`, runs a BM25 keyword search for `"grace"` across 474 matching passages (CCEL, Bereshit Rabbah, and Babylonian Talmud), opens a result in the full reader with its table of contents, sends it to the active session workspace, and quotes it straight into the persistent study note.

[![Corpus search and library reader demo preview](.docs/assets/videos/corpus-search-demo-preview.webp)](.docs/assets/videos/corpus-search-demo.mp4)

[Watch HD MP4: corpus-search-demo.mp4](.docs/assets/videos/corpus-search-demo.mp4) (18s, 1280×720)

## Getting started

### Prerequisites

- Node.js 24 and `pnpm`
- [Task](https://taskfile.dev/) (`task`)
- Docker (for ParadeDB, Redis, Grafana LGTM, Alloy, and `aimock`)

### Install

```bash
task install
```

This installs workspace dependencies, downloads Chromium for Playwright, configures `.githooks`, and creates a default `apps/web/.env` if one does not exist yet.

### Run locally

Start the backing services and run the web app, API, and Together.ai gateway together:

```bash
task dev
```

For an offline loop that runs against local `aimock` fixtures instead of live model calls:

```bash
task dev:mock
```

## How the repo is structured

`tuke` uses a hexagonal, Effect-first architecture where UI layers stay decoupled from wiring and services run as standalone HTTP processes:

| Path                     | Package                       | Purpose                                                          |
| ------------------------ | ----------------------------- | ---------------------------------------------------------------- |
| `packages/api-contract`  | `@tuke/api-contract`          | Shared Effect `HttpApi` routes and request/response schemas      |
| `packages/components`    | `@tuke/components`            | Domain-agnostic React building blocks                            |
| `packages/widgets`       | `@tuke/widgets`               | Components composed with internal state and a declared context   |
| `packages/features`      | `@tuke/features`              | Widgets and components grouped into a unit of value              |
| `apps/web`               | `@tuke/app-web`               | React PWA that wires routing, state, Effect layers, and features |
| `services/api`           | `@tuke/service-api`           | Standalone Effect HTTP API service                               |
| `services/together-twin` | `@tuke/service-together-twin` | Local Together.ai digital twin gateway                           |
| `infra`                  |                               | Caddy, Grafana Alloy, and `aimock` configuration                 |

## Useful commands

| Command                                   | What it runs                                                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `task dev`                                | Backing services, web UI, API, and Together.ai twin                                                          |
| `task dev:mock`                           | Same local stack against offline `aimock` fixtures                                                           |
| `task build`                              | Production build of the web PWA                                                                              |
| `task code-check`                         | Biome lint, architecture rules, typecheck, Knip, jscpd, script tests, and Vitest                             |
| `task verify`                             | Full verification suite (static checks, diff coverage, mutation tests, Playwright E2E, and telemetry checks) |
| `task services:up` / `task services:down` | Start or stop Docker backing services                                                                        |

## Docs

- [Architecture](.docs/ARCHITECTURE.md): layer boundaries, import rules, and Effect conventions
- [Git workflow](.docs/GIT_WORKFLOW.md): branching, commit messages, PRs, and squash-merge rules
- [Verification](.docs/VERIFICATION.md): local checks, E2E audits, and change-proof workflow
