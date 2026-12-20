# Check Latest Docs

Almost all of the libraries and packages/SDKs that this project use have had major
updates since your training data. You **MUST** check the latest docs for any package
that you use before using them. Use the MCP if available or check the node_modules folders
for the docs in code.

# Verification

Before claiming any code, UI, API, or infrastructure task is complete — and before running
`git commit` — load the `tuke-verify` skill (`.agents/skills/tuke-verify/SKILL.md`), run
`task verify` so `.cache/verify-receipt.json` matches the working tree, and run an independent
check with the `verifier` subagent.
