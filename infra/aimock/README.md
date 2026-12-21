# aimock Fixtures (`ghcr.io/copilotkit/aimock:1.60.0`)

Fixtures under `infra/aimock/fixtures/*.json` back `@tuke/service-together-twin` during offline dev (`task dev:mock`), unit/seam tests, and Playwright E2E runs.

## Collapsed Fixture Shape

Prefer `aimock:1.60.0`'s collapsed `response` format over verbose `raw.events` arrays. Collapsed fixtures stay compact and pass zero-threshold `jscpd` (`.jscpd.json`: `minLines: 5`, `threshold: 0`), while `aimock` still streams realistic OpenAI/Together SSE chunks:

- Metadata: `id`, `created`, `model`, `systemFingerprint`, `finishReason`
- Reasoning: `reasoning` (emitted as `delta.reasoning_content` in SSE chunks)
- Tool calls: `toolCalls` (`id`, `name`, `arguments`)
- Assistant text: `content`

## Validation

Run `task aimock:validate` (or `pnpm aimock:validate`) after editing any fixture to run `aimock`'s `validateFixtures` inside the pinned container image plus `jscpd`.
