# Ticket 01: Portable Proof Evidence Validation & Deterministic Mutant Ordering

- **Epic:** [Verification Harness — CI Parity & Browser Stability (`PLAN.md`)](./PLAN.md)
- **Depends on:** None
- **Unlocks:** Local `pnpm proof:render` catches non-portable `mutant:M-*` claim citations in ~1s instead of failing clean-room CI after a full 4-shard Stryker run.

## Problem

1. `linkMutantsToEdits` in `scripts/proof-collect.mjs` assigns sequential `M-01..M-N` IDs in whatever order `rawMutants` arrives from Stryker. Across 4 merged CI shards, array ordering (and therefore sequential IDs) can diverge from a single local Stryker run.
2. `.docs/VERIFICATION.md` (Step 2) lists `mutant:*` alongside `test:*`, `e2e:*`, `trace:*`, `loki:*`, `preview:*`, `audit:*`, and `workflow:*` as valid `claims[].evidenceIds` prefixes.
3. `rebindPortableEvidenceIds` in `scripts/factory-guardrails.mjs` only rebinds `trace:*` and `workflow:act-smoke` in clean-room CI — it does not rebind `mutant:M-*`.
4. Result: a `walkthrough.json` that passes local `pnpm proof:render` can fail CI `Verify and render clean-room Change Proof dashboard` with `Claim <id> references unknown evidenceId "mutant:M-XXXX"` (observed on PR #15, CI run `51245335769`).

## Files in Scope

- `scripts/proof-collect.mjs`
- `scripts/proof-validate.mjs`
- `scripts/proof.test.mjs`
- `.docs/VERIFICATION.md`

## Implementation Steps

1. **Deterministic mutant ordering (`scripts/proof-collect.mjs`):**
   - In `linkMutantsToEdits`, sort a shallow copy of `rawMutants` deterministically before assigning `M-01..M-N` IDs — e.g., by normalized `file` (lexicographic), then `line` (numeric), `column` (numeric), `mutatorName`, `original`, and `replacement`.
   - Keep the existing `M-01..M-N` / `mutant:M-*` format intact so `.docs/change-proof/schemas/facts.schema.json` remains backward-compatible.
2. **Reject non-portable `mutant:*` claim refs locally (`scripts/proof-validate.mjs`):**
   - In `validateWalkthrough` (where `claims[].evidenceIds` are validated against `facts.evidenceIndex`), reject any `mutant:*` evidence ID with an actionable error message explaining that sequential `mutant:M-*` IDs are not portable across sharded CI runs and to cite portable prefixes (`test:*`, `e2e:*`, `trace:*`, `loki:*`, `preview:*`, `audit:*`, `workflow:*`) instead.
   - Keep `mutant:M-*` valid inside `facts.evidenceIndex`, `facts.mutations.mutants`, and `facts.edits[].mutantIds` (so the dashboard's inline mutant markers and mutation ledger continue working unchanged).
3. **Update verification guidance (`.docs/VERIFICATION.md`):**
   - In Step 2 (`Author the Stage 2a Change Proof walkthrough`), remove `mutant:*` from the list of `claims[].evidenceIds` prefixes so the doc states the positive portable set (`test:*`, `e2e:*`, `trace:*`, `loki:*`, `preview:*`, `audit:*`, `workflow:*`).

## Verification & Acceptance Checks

Add unit tests in `scripts/proof.test.mjs`:

1. **Deterministic mutant ordering test:** Pass identical `rawMutants` arrays in two different orders to `linkMutantsToEdits` and assert the resulting `mutants` and `edits[].mutantIds` have identical `M-01..M-N` assignments.
2. **Non-portable claim rejection test:** Pass a `walkthrough.json` whose `claims[0].evidenceIds` includes `"mutant:M-01"` (even when `"mutant:M-01"` exists in `facts.evidenceIndex`) to `validateWalkthrough` and assert it fails with a clear error naming the claim and portable prefixes.
3. **Portable claim acceptance test:** Confirm `walkthrough.json` citing `test:*`, `e2e:*`, `trace:*`, `loki:*`, `preview:*`, `audit:*`, or `workflow:*` continues to validate cleanly.
4. Run `node --test 'scripts/*.test.mjs'` and complete the Definition of Done in [`PLAN.md`](./PLAN.md).
