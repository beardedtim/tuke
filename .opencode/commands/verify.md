---

description: Run an independent adversarial verification of current repository changes
agent: verifier
subagent: true
---

Verify the current `tuke` repository changes following `.docs/VERIFICATION.md` against `.docs/ARCHITECTURE.md` and the user focus below.

User focus: $ARGUMENTS

Current git status and diff summary:
!`git status -s && git diff --stat HEAD`
