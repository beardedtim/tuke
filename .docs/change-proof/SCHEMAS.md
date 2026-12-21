# Change Proof Schemas (v1)

Concrete contracts for the 3-stage Change Proof Dashboard pipeline matching `.docs/change-proof/template-prototype.html` and `.cache/verify-receipt.json` (`schemaVersion: 2`).

## Canonical JSON Schemas

- `schemas/facts.schema.json`: Stage 1 (`collect`), deterministic machine evidence from `scripts/run-verify.mjs`
- `schemas/walkthrough.schema.json`: Stage 2a (`annotate`), plain-language code tour and acceptance claims
- `schemas/attestation.schema.json`: Stage 2b (`verify`), structured independent `verifier` subagent scorecard

## Local Artifact Layout (gitignored)

```text
.verification/
  history/
    <branch-slug>.jsonl          # Append-only run log across retries on this branch
  <treeHash>/
    facts.json                   # Stage 1: written by scripts/run-verify.mjs
    walkthrough.json             # Stage 2a: written by builder/annotator against facts.json
    attestation.json             # Stage 2b: written by separate-session verifier subagent
    index.html                   # Stage 3: locked self-contained offline dashboard
    artifacts/
      coverage/
        <pkg-slug>/coverage-final.json
      mutations/
        <pkg-slug>/mutation.json
      playwright/
        desktop-light-*.png
        desktop-dark-*.png
        mobile-light-*.png
        mobile-dark-*.png
      telemetry/
        tempo-<traceId>.json
        loki-<projectName>-faro.json
        loki-<projectName>-exceptions.json
```

Large screenshots, coverage reports, mutation JSONs, and Tempo/Loki payloads stay under `.verification/` locally (upload as CI artifacts; optionally attach compact JSON summaries via `git notes` under `refs/notes/verify`). Never commit `evidence.tar.xz` archives.

## Trust Boundary

| File               | Author                                                                             | May provide                                                                                                                                                  | May NOT provide                                                                             |
| ------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `facts.json`       | Deterministic scripts (`run-verify.mjs`, coverage, Stryker, Playwright, telemetry) | `treeHash`, diff lines, edit IDs, blast-radius rings, coverage %, mutants, screenshots, Tempo spans, Loki logs, timeline, receipt v2 snapshot                | Prose explanations, subjective claim verdicts                                               |
| `walkthrough.json` | Builder or annotator agent                                                         | `title`, `lead`, `flow`, `claims` (referencing `facts.evidenceIndex`), `chapters` (ordering & prose mapped to `facts.edits[].id`), optional `attentionItems` | Diff lines, mutant statuses, coverage %, trace spans, receipt fields, invented evidence IDs |
| `attestation.json` | Separate-session `verifier` subagent                                               | `status` (`PASS`/`FAIL`), 4-row `scorecard`, `blockingFindings`, `nonBlockingNotes`, `summary`                                                               | Mechanical step overrides, self-attestation from the runner/committing session              |

## Cross-File Validation Rules (enforced before Stage 3 render)

1. **Exact `treeHash` match:** `facts.treeHash`, `walkthrough.treeHash`, `attestation.treeHash`, and `.cache/verify-receipt.json.treeHash` must all be identical 64-char hex SHA-256 values.
2. **100% edit accounting:** Every `facts.edits[].id` must appear in `walkthrough.chapters[].editIds` exactly once (no missing edits, no duplicates, no unknown IDs). Plain-language UI labels always call these `edits` / `Edit 1`, `Edit 2`, ... (never `hunks`).
3. **Referential integrity for evidence IDs:** Every ID in `walkthrough.claims[].evidenceIds` and `attestation.scorecard[].evidenceIds` must exist in `facts.evidenceIndex`.
4. **Valid chapter links:** Every `walkthrough.claims[].chapterId` and `walkthrough.attentionItems[].targetChapterId` must exist in `walkthrough.chapters[].id`.
5. **Cross-session verifier independence:** `attestation.sessionId` must be non-empty and must differ from `facts.runnerSessionId` (and the committing session ID in agent mode).
6. **Consistent PASS attestation:** `attestation.status === "PASS"` requires `blockingFindings.length === 0`, all 4 distinct `scorecard[].key` values present (`spec_fidelity`, `architecture_rules`, `test_falsifiability`, `visual_telemetry`), and zero scorecard items with `status === "FAIL"`.
7. **Receipt v2 parity:** When `attestation.json` is recorded via `pnpm verify:attest`, its `status`, `treeHash`, `sessionId`, `summary`, and `attestedAt` mirror `.cache/verify-receipt.json.verifier`.
8. **Artifact integrity:** Every `artifactPath` in `facts.visuals.captures` and `facts.telemetry.traces` must resolve inside `.verification/<treeHash>/` (no `..` traversal); screenshot `sha256` must match the file bytes.

## Deterministic Verdict Derivation

The HTML renderer computes the top-level verdict strictly from validated data (never from a freeform LLM field):

- **`BLOCKED` (red):** Any mechanical step failed (`facts.status === "fail"`), `treeHash` mismatch across files or receipt, `walkthrough.json` missing or has unexplained edits, `attestation.json` missing / `status === "FAIL"`, self-attestation detected, or `blockingFindings.length > 0`.
- **`NEEDS REVIEW` (amber):** All mechanical gates and verifier `PASS` hold, **and** at least one of:
  - `facts.mutations.undetected > 0` (surviving/timed-out/uncovered mutants)
  - Any `walkthrough.claims[]` has `status` of `"gap"` or `"needs-you"`
  - Any `attestation.scorecard[]` has `status` of `"NOTE"` or `"LOOK"`
  - Any `facts.visuals.checks[]` has `tone === "warn"`
- **`PASS` (green):** All mechanical gates passed, 100% of edits explained, separate-session verifier attested `PASS`, zero surviving mutants, zero `"gap"`/`"needs-you"` claims, and all 4 scorecard rows are `"PASS"`.

## Blast-Radius Ring Assignment (deterministic in `collect`)

- **Ring 1 (`new / isolated`):** Newly added files, tests (`*.test.*`, `*.spec.*`, `apps/web/e2e/**`), or new isolated feature units under `packages/features/**`.
- **Ring 2 (`existing`):** Modifications to existing files in `packages/api-contract/**` or `services/**` (or existing `packages/features/**` state/logic).
- **Ring 3 (`shared shell / infra`):** `packages/components/**`, `packages/widgets/**`, `apps/web/src/**`, `infra/**`, `.github/**`, or `scripts/**`.

## Template Prototype Mapping

| Section in `template-prototype.html` | Source                                                                                            |
| ------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Verdict banner & rail badge          | Computed by renderer using rules above                                                            |
| Title, lead                          | `walkthrough.{title,lead}` (fallback: branch + HEAD subject)                                      |
| Meta strip                           | `facts.{branch,baseRef,runnerSessionId}`, explained edits ratio, `attestation.sessionId`          |
| 4-metric ledger                      | `facts.{edits,coverage,mutations,telemetry}` + explained edits count                              |
| Attention queue                      | Machine-derived blockers/warnings + `walkthrough.attentionItems` + `attestation.blockingFindings` |
| Touched / untouched layers           | `facts.{layers,untouchedLayers}`                                                                  |
| Receipt binding                      | `facts.{treeHash,head,baseRef,fileCount}`                                                         |
| Flow schematic                       | `walkthrough.flow`                                                                                |
| Claims matrix                        | `walkthrough.claims` joined with `facts.evidenceIndex`                                            |
| Code tour + inline mutant markers    | `walkthrough.chapters` joined with `facts.edits[].lines` and `facts.mutations.mutants`            |
| Visual preview + automated UI checks | `facts.visuals.{captures,checks}`                                                                 |
| Trace waterfall + Loki logs          | `facts.telemetry.{traces,logs}`                                                                   |
| Iteration timeline                   | `facts.timeline`                                                                                  |
| Verifier scorecard                   | `attestation.scorecard`                                                                           |
| Receipt v2 JSON inspector            | `facts.receipt`                                                                                   |

## Receipt v2 Compatibility

`.cache/verify-receipt.json` keeps `schemaVersion: 2` and all existing required fields unchanged. When wired into `scripts/run-verify.mjs` and `scripts/verify-receipt.mjs`:

- Add optional `proof` pointer on the receipt:

  ```json
  {
    "proof": {
      "factsPath": ".verification/<treeHash>/facts.json",
      "walkthroughPath": ".verification/<treeHash>/walkthrough.json",
      "attestationPath": ".verification/<treeHash>/attestation.json",
      "dashboardPath": ".verification/<treeHash>/index.html"
    }
  }
  ```
- Extend `pnpm verify:attest` with an optional `--attestation <path|->` flag that validates `attestation.json` (using Node 24 built-ins, zero new root deps), enforces `treeHash` + `sessionId === OPENCODE_SESSION_ID` + `sessionId !== runnerSessionId` + `blockingFindings.length === 0` and zero `FAIL`/`WAIT` scorecard rows for `PASS`, saves `.verification/<treeHash>/attestation.json`, sets `receipt.proof.attestationPath`, and mirrors its summary into `receipt.verifier`.

## Planned Implementation Units

1. **Persist raw Stage 1 artifacts:** Keep `coverage-final.json` in `scripts/check-diff-coverage.mjs` and `mutation.json` in `scripts/check-diff-mutations.mjs` under `.verification/<treeHash>/artifacts/` (instead of deleting temp dirs only); capture passing Desktop/Pixel 7 Light/Dark screenshots and Tempo/Loki JSON payloads in `apps/web/e2e/full-stack.spec.ts` + `apps/web/e2e/telemetry.ts`.
2. **Deterministic collector & validator (`scripts/proof-collect.mjs`, `scripts/proof-validate.mjs`):** Emit `facts.json` + branch `history.jsonl` inside `scripts/run-verify.mjs`, and validate all 3 JSON documents plus cross-file invariants with `node:test` coverage.
3. **Verifier upgrade (`.opencode/agents/verifier.md`, `scripts/verify-receipt.mjs`):** Emit structured `attestation.json` and pass `--attestation` to `pnpm verify:attest`.
4. **Locked HTML renderer (`scripts/proof-render.mjs`):** Render `.verification/<treeHash>/index.html` using `.docs/change-proof/template-prototype.html` layout/styles with zero external scripts or fonts and inline base64 PNG screenshots.
