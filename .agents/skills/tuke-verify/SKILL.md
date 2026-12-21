---

name: tuke-verify
description: "Verify tuke changes before reporting work complete or committing: runs task verify (static checks, architecture rules, V8 diff coverage, Stryker diff mutations, Playwright desktop+mobile E2E, WCAG/layout audits, and LGTM trace/log checks), delegates an independent adversarial review to the verifier subagent, and reports raw evidence separately from reasoning."
---

# tuke Verification Workflow

Read and follow **`.docs/VERIFICATION.md`** — it is the single source of truth for verifying agent work in `tuke` (including the `.docs/**` / `.tickets/**` fast-path, `task verify`, the `verifier` subagent review and attestation, diff auditing, and reporting evidence separately from reasoning).
