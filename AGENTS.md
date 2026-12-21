# Check Latest Docs

Almost all of the libraries and packages/SDKs that this project use have had major
updates since your training data. You **MUST** check the latest docs for any package
that you use before using them. Use the MCP if available or check the node_modules folders
for the docs in code.

# Verification

Before claiming any code, UI, API, or infrastructure task is complete — and before running
`git commit` on changes outside `.docs/` or `.tickets/` — load the `tuke-verify` skill and follow
`.docs/VERIFICATION.md` (including the `.docs/**` / `.tickets/**` fast-path).

# Git Workflow

Before creating branches, writing commit messages, or opening pull requests, read and follow
`.docs/GIT_WORKFLOW.md` (branch prefixes, active imperative commit subjects with summary bodies,
PR-only merges into `main`, and squash merges).

# Parallel Work & Fast Iteration

For multi-ticket epics or `>= 3` independent files, fan out file-scoped subagents (`invoke_subagent`
with `workspace: "share"` or `run_workflow`) and land tickets incrementally. Iterate with
`pnpm check:files -- <paths>` and `pnpm check:mutations -- <files>` before running full
`task verify`.
