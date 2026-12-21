# Harness & Verification Environment Updates

Actionable items from the 2026-12-21 session retrospective (`a536dbb3` + `verifier` `f11cbdfd`), ranked by severity so we can knock them out one by one.

Design principle (from `writing-for-agents` + `/retro`): keep `AGENTS.md` tiny (navigation pointers only) and convert repeated agent friction or harness drift into **deterministic hooks, git guards, or CLI subcommands**.

---

## 1. [HIGH] Cross-Harness Git Identity & SSH Key Enforcement (`beardedtim-agent`)

### Problem

- `.opencode/plugins/git-identity/index.ts` injects `GIT_AUTHOR_NAME=beardedtim-agent`, `GIT_AUTHOR_EMAIL=coding-agent@mck-p.com`, `GIT_COMMITTER_NAME=beardedtim-agent`, `GIT_COMMITTER_EMAIL=coding-agent@mck-p.com`, and `GIT_SSH_COMMAND="ssh -i ~/.ssh/id_ed25519_machine -o IdentitiesOnly=yes"`, **but only inside OpenCode's plugin runtime**.
- In Antigravity (`ANTIGRAVITY_AGENT=1` / `ANTIGRAVITY_CONVERSATION_ID`), `.opencode/plugins/*` does not run:
  - Commits `b8680a0` and `e3439db` silently inherited the host's personal git author (`Tim Roberts <tim@mck-p.com>`).
  - `git push` lacked `GIT_SSH_COMMAND`, costing 5 extra turns on HTTPS/SSH credential discovery.

### Changes to Make

- [ ] **`.githooks/pre-commit` & `.githooks/pre-push`:** When running in an agent session (`TUKE_AGENT_SESSION=1`, `ANTIGRAVITY_AGENT=1`, `OPENCODE_SESSION_ID`, or `ANTIGRAVITY_CONVERSATION_ID`), verify `git var GIT_AUTHOR_IDENT` and `git var GIT_COMMITTER_IDENT` use `beardedtim-agent <coding-agent@mck-p.com>` (failing fast with exact remediation if mismatched).
- [ ] **`.agents/hooks.json` (`PreToolUse` on `run_command`):** Add an Antigravity hook script (e.g. `scripts/agy-pre-tool-hook.mjs`) that mirrors `.opencode/plugins/git-identity/index.ts` by injecting `GIT_AUTHOR_*`, `GIT_COMMITTER_*`, and `GIT_SSH_COMMAND` via `PreToolUse` `overwrite` when `CommandLine` runs `git` commands (or exports them consistently).
- [ ] **Unit tests (`scripts/verification-scripts.test.mjs`):** Test the agent git-identity check and `PreToolUse` payload rewrite.

---

## 2. [HIGH] Cross-Harness `verify-gate` & Mechanical `.env.*` Secret Denylist

### Problem

- `.opencode/plugins/verify-gate/index.ts` blocks `--no-verify`, nested shell wrappers, direct writes to `.cache/verify-receipt.json`, and forged session env vars via `scripts/verify-gate-guard.mjs` **before** a shell command executes — but only in OpenCode.
- Secret files like `services/api/.env.dev` are currently protected from agent reads (`read_file` / `cat` / `grep`) only by prompt instructions rather than a mechanical tool hook.

### Changes to Make

- [ ] **`.agents/hooks.json` (`PreToolUse`):**
  - On `run_command`: run `inspectAgentShellCommand` from `scripts/verify-gate-guard.mjs` (passing `conversationId` from the hook's stdin JSON as `committerSessionId`) and return `{"decision": "deny", "reason": "..."}` on violations.
  - On `read_file` / `view_file` (and shell commands directly reading `.env` / `.env.*` other than `.env.example`): return `{"decision": "deny", "reason": "Reading .env secret files is forbidden; inspect .env.example or pass --env-file to Node in local dev."}`.
- [ ] **OpenCode parity (`.opencode/plugins/verify-gate/index.ts`):** Apply the same `.env` / `.env.*` (excluding `.env.example`) read guard on OpenCode `read` / `shell` tool hooks.
- [ ] **Unit tests (`scripts/verification-scripts.test.mjs`):** Cover `.env.dev` read denials while allowing `.env.example` and `node --env-file-if-exists=.env.dev`.

---

## 3. [HIGH] Allow `verifier` `FAIL` Attestations When `walkthrough.json` Is Invalid + Mechanical Read-Only `verifier` Guard

### Problem

- **Bug in `scripts/verify-receipt.mjs` (`attestVerifyReceipt`):** Currently validates `walkthrough.json` unconditionally before checking `structuredAttestation.status`. If `walkthrough.json` is malformed or missing an edit, `verifier` cannot record a `status: "FAIL"` `attestation.json`, preventing `index.html` from rendering `verifier`'s `blockingFindings` alongside the walkthrough errors.
- **Subagent write boundary in Antigravity:** `.opencode/agents/verifier.md` denies `edit` mechanically in OpenCode, whereas in Antigravity `EnableWriteTools: true` is required to grant `run_command`, leaving `edit_file` / `write_file` blocked only by `verifier`'s system prompt.

### Changes to Make

- [ ] **`scripts/verify-receipt.mjs`:** Gate `attestVerifyReceipt`'s `walkthrough.json` failure strictly on `structuredAttestation.status === "PASS"`. When `status === "FAIL"`, still record `attestation.json`, update `.cache/verify-receipt.json`, and call `renderProofBundle` (gracefully ignoring broken `walkthrough.json` JSON syntax in `renderProofBundle` by surfacing a validation error instead of throwing).
- [ ] **`.agents/hooks.json` (`PreToolUse` on `edit_file` / `write_file`):** Deny file edits when `conversationId` differs from `.cache/verify-receipt.json.runnerSessionId` during an active verification pass (or when running inside a `verifier` subagent session).
- [ ] **Unit tests (`scripts/proof.test.mjs`):** Assert `attestVerifyReceipt` with `status: "FAIL"` succeeds and renders `BLOCKED` HTML even when `walkthrough.json` is missing, incomplete, or syntactically invalid JSON.

---

## 4. [MEDIUM] Compact Change Proof Digest CLI (`pnpm proof:summary`)

### Problem

- `.verification/<treeHash>/facts.json` embeds every diff line, mutant record, and Loki log entry (often thousands of lines).
- Both the builder agent (when authoring `walkthrough.json`) and `verifier` (3 separate `read_file` / `node -e` turns in `f11cbdfd`) burn context and tool turns extracting `edits[]` IDs and `evidenceIndex` entries.

### Changes to Make

- [ ] **`scripts/proof-validate.mjs` (or `scripts/proof-summary.mjs`) + `package.json` / `Taskfile.yml` (`pnpm proof:summary` / `task proof:summary`):**
  - Print a compact ~40-line summary for `latest` (or `<treeHash>`): `treeHash`, `baseRef`, `runnerSessionId`, `verdict`, `edits` table (`id`, `label`, `file`, `changeType`, `+newStart,newCount`, `mutantIds`), `coverage` %, `mutations` (`detected/total`, surviving mutant IDs + `file:line`), and `evidenceIndex` grouped by prefix (`test:*`, `preview:*`, `audit:*`, `trace:*`, `loki:*`).
- [ ] **`.docs/VERIFICATION.md`:** Point Step 2 (`walkthrough.json` authoring) and `Verifier Subagent Protocol` Step 4 to `pnpm proof:summary` before opening raw `facts.json`.
- [ ] **Unit tests (`scripts/proof.test.mjs`):** Verify `proof:summary` output against a sample bundle.

---

## 5. [MEDIUM] First-Class `aimock` Fixture Validation Task & Host `ripgrep` (`rg`)

### Problem

- The main session spent 6 sequential `docker run ... ghcr.io/copilotkit/aimock:1.60.0` turns inspecting `dist/types.d.ts` and `validateFixtures` inside the container, and hit an avoidable `jscpd` failure trying `raw.events` before using `aimock`'s collapsed fixture format.
- `rg` (`ripgrep`) is not installed on the host (`exit 127` twice in shell commands before falling back to `grep`/`find`).

### Changes to Make

- [ ] **`Taskfile.yml` (`task aimock:validate`) & `package.json` (`pnpm aimock:validate`):** Run `ghcr.io/copilotkit/aimock:1.60.0`'s `validateFixtures` + `jscpd` check against `infra/aimock/fixtures/*.json` in a single one-liner.
- [ ] **`infra/aimock/README.md` (short 15-line reference):** Note `aimock:1.60.0`'s collapsed fixture shape (`id`, `created`, `model`, `systemFingerprint`, `finishReason`, `reasoning` -> `delta.reasoning_content`, `toolCalls`, `content`) and why collapsed fixtures are preferred over verbose `raw.events` under zero-threshold `jscpd`.
- [ ] **Host toolchain (`Taskfile.yml` `install` check or machine setup):** Install `ripgrep` (`sudo apt install ripgrep`) on the workstation.

---

## 6. [LOW] Post-Edit Inner-Loop Check & MCP Parity in Antigravity

### Problem

- `.opencode/plugins/code-check/index.ts` automatically runs `pnpm check:files` after file edits in OpenCode, catching TypeScript (`exactOptionalPropertyTypes`), Biome, architecture, and `jscpd` issues immediately; in Antigravity those waited until manual batch checks.
- `opencode.json` configures `@chakra-ui/react-mcp` for OpenCode, while `.agents/mcp_config.json` is not yet configured for Antigravity UI work.

### Changes to Make

- [ ] **`.agents/hooks.json` (`PostToolUse` on `edit_file` / `write_file`) or `.docs/VERIFICATION.md` inner-loop guidance:** Run fast file-scoped checks (`pnpm check:files -- <path>`) or surface lint/arch/type issues early without blocking multi-file refactors.
- [ ] **`.agents/mcp_config.json`:** Mirror the `@chakra-ui/react-mcp` local MCP server from `opencode.json` so Antigravity sessions have identical live Chakra UI v3 component/token docs.
