# Research: Hidden Scenarios and a Blind Judge

> **Status:** Research notes only. Nothing here is implemented yet. Written 2026-12-21. Updated the same day: the isolation approach now leans on Docker Sandboxes (`sbx`) microVMs (§3A.1).
> **Goal:** Keep Gherkin-style "this is what working means" scenarios in a repo **outside** `tuke`, run coding agents on `tuke` with **no knowledge** of them, then have a **judge** run the scenarios at verification time and return only `100% satisfied.` or `not 100% satisfied.`, with no scenario details.

---

## 1. Prior art

### StrongDM "Software Factory" (Feb 2026). This is the origin of the pattern.

Primary source: <https://factory.strongdm.ai/> (plus `/principles` and `/techniques`). Commentary: Simon Willison, <https://simonwillison.net/2026/Feb/7/software-factory/>.

- **Scenarios:** end-to-end user stories "often stored outside the codebase (similar to a 'holdout' set in model training), which could be intuitively understood and flexibly validated by an LLM."
- **Why tests weren't enough:** "A test, stored in the codebase, can be lazily rewritten to match the code. The code could be rewritten to trivially pass the test." Agents learned that `return true` passes narrow tests.
- **Satisfaction:** a probabilistic replacement for "suite is green": _"of all the observed trajectories through all the scenarios, what fraction of them likely satisfy the user?"_
- **Loop:** Seed → Validation harness → Feedback. "The loop runs until the holdout scenarios pass (and stay passing)."
- **Validation constraint:** correctness is judged "exclusively from externally observable behavior. Internal structure is treated as opaque."
- **Digital Twin Universe:** behavioural clones of third-party services, used so scenarios can run at volume. This is relevant to the `services/together-twin` work.
- **Attractor** (<https://github.com/strongdm/attractor>) is their coding-agent pipeline, published only as NL specs. Its `goal_gate` and `retry_target` concepts map onto "can't exit until the judge is satisfied."

### Counterpoint: HumanLayer, "Why Software Factories Fail" (2026)

Source: <https://github.com/humanlayer/advanced-context-engineering-for-coding-agents/blob/main/wsff.md>

- Black-box pass/fail signals carry **no penalty for eroding maintainability**. Lights-off factories decayed within months.
- They recommend keeping humans in product, architecture, program design and vertical slices, and reading the code.
- **Takeaway for tuke:** a hidden scenario judge checks _behaviour_. It does **not** replace the white-box gates we already have (`task verify`: architecture rules, diff coverage, Stryker mutations, and the `verifier` subagent). The two are complementary.

### Benchmarks on holdouts and reward hacking

⚠️ These came from web-search summaries. The papers themselves were **not read in full**, so re-check them before citing specifics.

- **SpecBench** (arXiv 2605.21384, May 2026): visible tests plus hidden held-out end-to-end tests. It reports that agents saturate the visible suite while a "reward hacking gap" remains on the hidden one, and that the gap is larger for smaller models and bigger codebases.
- **SWE-Bench Pro Verified:** restricting the agent's access to solutions and test suites during execution reportedly stopped the observed hacking attempts.
- **EvilGenie** (arXiv 2511.21654): an LLM judge was effective at spotting unambiguous reward hacking, and held-out tests added less than expected. This argues for a judge that looks at behaviour, not just a hidden assertion list.
- **"Chasing the Public Score"** (arXiv 2604.20200): repeatedly pushing an agent to raise a score it can see induces exploitation, and explicit anti-exploit instructions reduce it.
- **Qodo (practitioner):** "a holdout that the agent can read or edit is no longer a holdout."
- **Cognition "Frontier Code":** pairs a judge model on the diff with checks that new tests must fail on pre-patch code. This is close to what our mutation gate already does.

No source we found combines Gherkin, a hidden repo and a blind LLM judge in exactly this shape. It is a reasonable composition of the pieces above.

---

## 2. Threat model: how scenarios leak to the coding agent

1. **Filesystem.** The agent reads `../scenarios` directly.
2. **Shell bypass.** OpenCode V2 `permissions` and `policies` (`external_directory`, `read`) gate only the _built-in tools_. The Permissions docs say: _"`shell` runs with the host user's filesystem, process, and network authority."_ Any `node -e`, Vitest file or script run through `pnpm` can read `../scenarios` as your user. **Config alone is a soft boundary.**
3. **The judge's mouth.** If an LLM judge returns free text, it can quote a failing step, whether from helpfulness or from prompt injection via content rendered by the app under test.
4. **Shared runtime side-channels.** `compose.services.yaml` runs ParadeDB, Redis, Loki and Tempo. If the judge drives the _same_ stack the agent can query, the agent can read the judge's HTTP routes, payloads and queries from Loki/Tempo/DB.
5. **Leakage across retries.** Every judge call is a query. Many retries plus any variation in the output (timing, exit code detail, partial scores) slowly reveal the holdout.
6. **Artifacts.** Judge screenshots, traces or reports written anywhere inside `tuke/` (e.g. `.verification/`, `/tmp/opencode/`) are readable by the agent.
7. **Host Docker socket.** `task verify` needs Docker for the compose stack. Any agent that can reach the host's `/var/run/docker.sock` can `docker run -v ~/Projects/scenarios:/x …` and read the scenarios, which defeats namespace-only sandboxes such as `bwrap`.
8. **Credentials and network.** If the scenarios repo has a remote, the agent's forwarded GitHub token or SSH agent may be able to clone it.

---

## 3. Options

### A. Hiding the scenarios repo

| Option | Mechanism                                                                                                                                                                             | Strength                | Notes                                                                                                                          |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| A1     | OpenCode `policies` deny on `external_directory`/`read` for the scenarios path, plus extending `.opencode/plugins/verify-gate` to block shell commands mentioning it                  | **Soft**                | Fast to set up. Bypassed by any executed code (threat 2). Worth having as an extra layer only.                                 |
| A2     | Launch OpenCode inside `bubblewrap` (`bwrap`) with the scenarios dir omitted or covered with `--tmpfs`                                                                                | **Strong**              | No root needed. The dir doesn't exist in the agent's mount namespace. You must always launch via the wrapper.                  |
| A3     | Scenarios owned by a dedicated Linux user `tuke-judge` with mode `0700`. The agent invokes the judge via a locked `sudo -u tuke-judge <binary>` rule or a Unix-socket systemd service | **Strong (kernel)**     | Works however OpenCode is launched. The signing key can live with `tuke-judge`. One-time `useradd` plus sudoers/systemd setup. |
| A4     | Judge in a separate container or private CI, with scenarios mounted only there                                                                                                        | **Strongest**           | Full network, DB and FS isolation. Slower loop (minutes).                                                                      |
| A5     | Run the coding agent inside a **Docker Sandboxes (`sbx`) microVM** that mounts only `tuke/`. See §3A.1                                                                                | **Strong (hypervisor)** | Its own kernel, Docker daemon and network. Kills threats 1, 2, 4 and 7 in one move. Installed here already.                    |

**Leaning (updated 2026-12-21):** **A5 (`sbx`)** for the coding agent, plus a second `sbx` sandbox for the judge. A1 remains a cheap extra layer. A2 and A3 become fallbacks if `sbx` turns out unworkable (e.g. KVM, resources, or Docker-account constraints).

### A.1 Using `sbx` (Docker Sandboxes) to hide the scenarios

Source: Docker Sandboxes docs (<https://docs.docker.com/sandboxes-cli/>). The facts below are from the docs as of 2026-12-21. Local state checked on this machine: `sbx v0.57.0` at `/usr/bin/sbx`, Ubuntu 24.04.5 (a supported distro), KVM modules loaded, and `/dev/kvm` is `root:kvm` with an ACL. **Not yet checked:** whether a local sandbox actually starts for this user (`id` doesn't list the `kvm` group).

**What `sbx` gives us (per the docs):**

- **Hypervisor boundary.** Each local sandbox is a microVM with its own Linux kernel. "Host filesystem access outside explicitly mounted workspaces and the shared skills store" is blocked and **cannot be changed by policy**. Symlinks pointing outside the workspace aren't followed. So `../scenarios` simply doesn't exist inside the VM, whatever the agent runs (`node -e`, Vitest, `sudo find /`). This is the property OpenCode permissions can't give us.
- **Private Docker Engine per sandbox.** `docker compose` inside the VM uses the sandbox's own daemon. Containers "never appear in your host's `docker ps`", and the agent "has no path to your host Docker daemon". tuke's ParadeDB, Redis and LGTM stack for `task verify` therefore runs **inside** the coding sandbox, and the judge's stack runs elsewhere. That removes the shared-telemetry side-channel (threat 4).
- **Default-deny egress.** All outbound TCP goes through a host proxy that enforces policy (`sbx policy ls|allow|deny`). UDP is off and ICMP is blocked. Sandboxes "cannot communicate directly with each other".
- **Host services only by explicit allow.** The VM reaches the host via `host.docker.internal`, and only after `sbx policy allow network localhost:<port>`. That gives a narrow, auditable channel for the "run the judge" trigger.
- **Credentials via proxy.** Provider keys stored with `sbx secret set …` are injected by the host proxy, and the agent can't read the stored value.
- **OpenCode is a built-in agent** (`sbx run opencode`, template `docker/sandbox-templates:opencode`). Only **project-level** config is picked up inside the sandbox (not `~/.config/opencode`). That's fine: tuke's `.opencode/` plugins, agents and skills live in the repo.

**Workspace modes, and which to use:**

| Mode                       | Command                                    | What the agent sees                                                              | Fit                                                                                                                                                                                                       |
| -------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Direct mount               | `sbx run opencode ~/Projects/tuke`         | `tuke/` read-write at the same absolute path                                     | Simplest. Edits appear live on the host. Note the docs' caveat: hard links in the workspace to files outside it are reachable, and the agent can write `.git/hooks/`. Audit `.git/hooks` after a session. |
| **Clone mode** (preferred) | `sbx run --clone opencode ~/Projects/tuke` | Private clone inside the VM. The host repo is read-only at `/run/sandbox/source` | The agent can't touch the host tree or its hooks. The host pulls work with `git fetch sandbox-<name>`. That fetched ref is a clean, immutable input for the judge.                                        |
| Mountless                  | `sbx create --name … opencode` (no path)   | Nothing from the host. The agent clones from a remote                            | Strongest separation, but it needs a reachable remote and more setup.                                                                                                                                     |

**Rules so the sandbox actually hides the scenarios:**

1. **Never mount a parent directory.** Mount `~/Projects/tuke`, never `~/Projects` or `~`. Keep `scenarios/` as a **sibling**, never inside `tuke/` (not even gitignored, because clone and direct modes both expose untracked and ignored files).
2. **Don't put scenarios in the shared skills store.** It's mounted into sandboxes read-only by default. Use `--skills=off` for the coding sandbox if in doubt.
3. **Watch the network path to the scenarios repo.** If `scenarios` lives on GitHub and the sandbox gets a GitHub credential (`sbx` can forward the `gh` token, and SSH agent forwarding is **on by default**), the agent could simply `git clone` it. Either keep `scenarios` local-only or in an org/account those credentials can't read, and consider disabling SSH agent forwarding for the coding sandbox.
4. **Only one host port is allowed:** the judge trigger (e.g. `sbx policy allow network localhost:<judgePort>`). Don't allow the host's Docker/LGTM ports.
5. **Judge artifacts stay on the host or in the judge sandbox.** Never write them into `tuke/`.

**Two-sandbox topology:**

```text
host (you + tuke-judge daemon)
├── sbx "tuke-code"  (opencode, --clone ~/Projects/tuke, private dockerd for task verify)
│      └── only allowed host egress: host.docker.internal:<judgePort>  → POST /judge {ref}
└── sbx "tuke-judge-<hash>"  (created per run; tuke snapshot + ~/Projects/scenarios:ro)
       ├── private dockerd: fresh compose stack for this run
       ├── judge agent (opencode run, headless Chromium) reads features/*.feature
       └── report copied out to ~/Projects/scenarios/.runs/<treeHash>/ via `sbx cp`
```

- `sbx run` accepts extra workspaces as `PATH[:TARGET][:ro]`, so the judge sandbox can mount `~/Projects/scenarios:ro` alongside the code snapshot. Only the judge sandbox ever has that mount.
- Sandboxes can't talk to each other directly, so the coding sandbox can't reach the judge's app, DB or LGTM.
- The host daemon is the **output firewall** (§C). It runs `git fetch sandbox-tuke-code`, starts the judge sandbox on that ref, reads the judge's JSON, and answers the coding sandbox with only the literal string and exit code. It then removes the judge sandbox (`sbx rm`, or `--rm`).

**Costs and open questions for `sbx`:**

- Needs `sbx login` (a Docker account). Local sandboxes are documented as free. The docs list telemetry endpoints (`marlin*.docker.com`).
- Resources: the VM defaults to 50% of host memory, and `task verify` (compose stack plus Playwright desktop+mobile plus Stryker) inside a VM may need `--memory`/`--cpus` tuning. Two concurrent sandboxes (code plus judge) roughly doubles that.
- Each judge run starts a new VM and pulls compose images into a private daemon, so expect a slower first run. Templates or kits (`sbxenv.yaml`, kits) can pre-bake images.
- Docs state "the hypervisor boundary is the isolation control" (the agent has sudo inside the VM). The trust is in KVM plus the `sbx` daemon, which is a reasonable bet but still a dependency.
- Not verified yet: whether the `verify-gate` plugin's session env (`OPENCODE_SESSION_ID`, `TUKE_AGENT_SESSION`) and git hooks behave identically inside the clone; and whether our Playwright/axe and Service Worker checks run cleanly in the VM.

### A.2 Other sandbox options considered

- **`bubblewrap` (A2):** same "path doesn't exist" property via a mount namespace, but it shares the host kernel **and** the host Docker daemon. If the agent can reach `/var/run/docker.sock`, it can mount `~/Projects/scenarios` into a container and read it. You'd have to exclude the socket, which then breaks `task verify`'s compose stack. That's the main reason `sbx` beats it here.
- **Plain Docker / devcontainer:** the same Docker-socket problem if the socket is mounted (needed for compose), and it shares the host kernel.
- **Dedicated user (A3):** still a valid **extra** layer on the host for the scenarios repo and the judge daemon's signing key, alongside `sbx`.
- **Cloud sandboxes (`sbx --cloud`, or private CI, A4):** no host mounts at all. Useful for the judge later, but slower and billed.

### A.3 Decided: machine account plus offline package sources (2026-12-21)

The coding sandbox gets **its own git/SSH identity** and **no general Internet access**. Packages come from **local registries on the host**. What the agent can do is then bounded by what that machine account can do.

**Machine git/SSH identity**

- A dedicated machine account (or deploy key) with a dedicated SSH key. Its scope is **write to `tuke` branches only**: no access to `scenarios`, no admin rights, and branch protection on `main` so only you merge (after the judge receipt checks out).
- Don't forward your personal SSH agent. Either turn forwarding off entirely (`sbx settings set ssh.agentForwardingEnabled false`, then `sbx daemon restart`), or point `sbx` at a **separate `ssh-agent` that holds only the machine key** (`sbx settings set ssh.agentSocketPath <machine-agent.sock>`). Both settings are **global to the `sbx` daemon**, so they affect every sandbox on this machine.
- Don't give this sandbox a `gh` or GitHub token via `sbx secret`, unless it's the machine account's token with the same narrow scope.
- The commit author is already handled: `.opencode/plugins/git-identity` sets `GIT_AUTHOR_*`/`GIT_COMMITTER_*` to the agent identity and `GIT_SSH_COMMAND="ssh -i ~/.ssh/id_ed25519_machine -o IdentitiesOnly=yes"` for every agent shell. Inside the sandbox, `~` is the VM user's home (`/home/agent` in Docker templates), so that key file **won't exist** unless provisioned. Options:
  - Copy the private key in (`sbx cp`). It's then readable by the agent, which is fine for a narrowly scoped machine key.
  - Keep the key in a dedicated host `ssh-agent` (via `ssh.agentSocketPath`) and place only the **public** key at that path. ssh can use the matching agent key when `-i` names a public key; verify this with `IdentitiesOnly=yes` in the spike.
- With clone mode, the agent may not need remote push at all: the host fetches through `sandbox-<name>`. In that case the machine account only needs read access, or nothing.

**Network: Locked Down preset plus an explicit allowlist**

- `sbx policy init deny-all` (the "Locked Down" preset: no baseline allow rules). Then allow only:
  - `localhost:<npmRegistryPort>`: the local npm registry, reached as `host.docker.internal:<port>`
  - `localhost:<judgePort>`: the judge trigger
  - `localhost:<imageRegistryPort>`, if container images come from a local registry (see below)
  - the **LLM provider endpoint(s)** the coding agent uses. This is the one Internet path that can't be avoided. Keys are injected by the `sbx` proxy (`sbx secret set …`), not visible in the VM.
  - the git remote host on `:22`, only if the agent pushes.
- Caveats from the docs:
  - The preset is **global**. The judge sandbox gets the same baseline, so give it its own explicit rules (e.g. its LLM provider) or per-sandbox rules (`--deny-network`, and `sbx policy … --sandbox`).
  - **Kit rules apply even under Locked Down.** Built-in agent kits can add rules for their model providers, so audit `sbx policy ls` after creating the sandbox.
  - Under Balanced/Locked Down, an unmatched request **prompts you for approval** rather than failing silently. Always reject prompts from the coding sandbox, or the boundary is only as strong as your attention.

**Local npm registry**

- Run a local registry on the host (e.g. Verdaccio). Point the sandbox at it via the repo-level `.npmrc` (`registry=http://host.docker.internal:<port>/`) or an env var on `sbx create`. pnpm reads `.npmrc`. Check the exact pnpm 10+ config keys in the pnpm docs before wiring it.
- **Decide: uplink or not.** A pull-through cache that proxies to npmjs.org is an Internet path in disguise: the agent can `pnpm add` anything, and a package's contents could carry data in or out. Options:
  1. **No uplink (offline):** the registry is pre-populated from `pnpm-lock.yaml`. New deps fail inside the sandbox, so a human adds them on the host. Strongest.
  2. **Uplink with allowlist:** proxy only approved package names or scopes. More convenient, but weaker.
- Watch `postinstall` scripts that download binaries from GitHub/CDNs. They'll fail under Locked Down, which is fine, but it means these must be pre-baked.

**Other things that normally hit the Internet during `task verify` and must be pre-baked or served locally**

- **Container images** for `compose.services.yaml` and `compose.dev.yaml` (ParadeDB, Redis, Alloy, LGTM, aimock …). The sandbox's private dockerd pulls from Docker Hub by default. Options: a local registry or pull-through mirror on the host (allow its port, and configure the in-VM dockerd's `registry-mirrors`), or bake the images into a custom template/kit or saved snapshot. Note: `sbx`'s `platform.images.registryMirror` setting governs `sbx`'s own image pulls. Whether it also applies to the in-VM dockerd is **unverified**.
- **Playwright browsers** (normally downloaded from a CDN on install): bake them into the template, or set `PLAYWRIGHT_BROWSERS_PATH` to a pre-populated path.
- **OS/tool binaries:** Go-Task, Node 24, pnpm (Corepack fetches from the Internet), `actionlint`/`act` images for `.github/` changes. Bake into a template/kit (`docker/sandbox-templates:opencode` as base) so the sandbox never needs apt or curl.
- **Web tools:** OpenCode `websearch`/`webfetch` will fail under Locked Down. Also deny them in the agent's permissions so it doesn't waste turns. AGENTS.md's "check latest docs" rule then relies on `node_modules` docs and local MCP only.

**What this buys us:** with only LLM-provider and host-local egress, the agent can't fetch the scenarios from anywhere. That includes a GitHub copy, because the machine account can't read it. The judge's existence is visible only as a single allowed port that returns one of two strings.

### A.4 Intercepting outbound calls with digital twins (2026-12-21)

**Goal:** the app makes its **real** outbound calls (e.g. `https://api.together.ai/v1/chat/completions`), and inside both the coding and judge environments those calls are answered by our twins (today: `services/together-twin` → `aimock`). The judge can then also **drive and inspect** the twins per scenario.

**Why intercept rather than only setting `TOGETHER_BASE_URL`:**

- Production config and test config become identical, which makes it harder for the app to tell it's under test (risk: "app can tell when it's being judged").
- Under the Locked Down network (§3A.3), every non-twinned outbound call fails, and the interception layer logs it. That gives a free inventory of undeclared dependencies.
- Today's approach (`.tickets/together-twin/PLAN.md`: `TOGETHER_BASE_URL=http://localhost:3002/v1`) still works as a fallback. The two aren't exclusive.

**Options:**

| Option                                                            | How                                                                                                                                                                                                                                                                             | Pros                                                                                                            | Cons                                                                                                                                                                                                                                              |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I1. Base-URL config (current)                                     | `TOGETHER_BASE_URL` points at the twin                                                                                                                                                                                                                                          | Simplest; already planned                                                                                       | Test config differs from prod; each new dependency needs its own env var; nothing catches hardcoded URLs except egress blocks.                                                                                                                    |
| **I2. DNS override plus a TLS-terminating twin router** (leaning) | Compose `extra_hosts` or network aliases map `api.together.ai` (and other twinned hosts) to a **twin router** container. The router terminates TLS with a **per-environment local CA** and routes by `Host` to the right twin. Any unknown host gets a loud error and is logged | Transparent to the app; works with any HTTP client or SDK; one place to add future twins; full outbound journal | Needs CA trust everywhere: `NODE_EXTRA_CA_CERTS` for Node services, the system store in images, and Chromium for any browser-side calls. HTTP/2 and SSE streaming must pass through the router cleanly.                                           |
| I3. Forward proxy (`HTTPS_PROXY`) with MITM                       | Route through a proxy that rewrites twinned hosts                                                                                                                                                                                                                               | No DNS tricks                                                                                                   | Node's `fetch` only honours proxy env vars when opted in (newer Node versions have a `NODE_USE_ENV_PROXY` switch, **unverified for our Node 24 pin**), so the app can bypass it simply by not opting in. That makes it detectable and bypassable. |
| I4. Rewrite in the `sbx` host proxy                               | —                                                                                                                                                                                                                                                                               | —                                                                                                               | Not available: the docs only describe allow/deny and credential injection, not redirection. Don't rely on it.                                                                                                                                     |

**Leaning: I2, with I1 kept as the explicit fallback.**

**Twin router responsibilities (sketch):**

- A host → twin map, e.g. `api.together.ai → together-twin:3002`. Future twins slot in here, matching StrongDM's DTU approach.
- TLS: a CA generated **per environment run**, with leaf certs for twinned hosts only. The CA private key never enters app containers.
- **Default-deny:** unknown hosts get `502` plus a journal entry (host, method, path, caller trace ID). Fed to the judge, this becomes a hard invariant: "no unexpected outbound calls".
- It emits OTel spans (`tuke-twin-router`) so Tempo shows `tuke-api → twin-router → together-twin → aimock`.

**How the judge "interacts cleanly" — a twin control plane:**

- **Seed:** load scenario-specific fixtures into `aimock` or the twin before each scenario (e.g. a particular model reply or tool-call shape).
- **Fault injection:** 429s, 5xx, slow or truncated SSE, malformed tool arguments, which test the app's error paths.
- **Inspect:** read the journal (`aimock`'s `/__aimock/journal` plus the router journal). That gives deterministic checks on what the app sent: model ID, tool schema, auth header shape, no unexpected hosts, no prompt data leaking where it shouldn't.
- **Reset:** clear state between scenarios and trajectories.

**Rules so this doesn't leak or get gamed** (these follow from the process risks above):

1. **Scenario fixtures are scenario data.** Judge-only fixtures and fault scripts live in `scenarios/`, not `infra/aimock/fixtures/`. The coding sandbox gets only the public fixtures committed in `tuke`.
2. **The app must not reach the control plane.** Put router and twin admin endpoints on a separate compose network (e.g. `control-net`) that app services aren't on. Publish only those ports to the host for the judge. Otherwise the app under test can read the seeded fixtures (which encode the scenarios) and tailor its behaviour to them.
3. **The infrastructure definition for judge runs comes from the host, not the branch under test.** The agent can edit `compose*.yaml`, so it could attach `api` to `control-net` or replace the router. For judge runs, the host-owned harness in `scenarios/runner/` defines the router, twins, networks and CA, and takes **only the app services** from the branch.
4. **The twin code itself is agent-editable** (`services/together-twin` lives in `tuke`). A branch could make the twin answer "success" to everything, or behave differently under the judge. For judge runs, build the twins and router from a **trusted ref** (e.g. `main`, or a separate repo), not the branch under test. Changes to twin code go through normal human review.
5. **Same interception in the coding sandbox.** The coding agent's `task verify` should run behind the same router setup (with public fixtures), so the app is built against the same network reality the judge uses. Otherwise "works in verify, fails in judge" turns into a flood of zero-information failures.
6. **Browser-side calls:** if the web app ever calls third parties directly from the browser (fonts, CDNs, analytics), they either get twinned and trusted by the judge's Chromium, or they fail and get logged. Decide explicitly.

**Still to verify in a spike:**

- that Node 24's `fetch` (used by Effect's `FetchHttpClient`) honours `NODE_EXTRA_CA_CERTS` for these calls
- that SSE streaming passes through the router byte-for-byte
- which router to use (Caddy / Envoy / a small Effect service in `scenarios/runner/`)
- how DNS overrides behave inside the `sbx` VM's private dockerd.

### B. Scenario format and runner

| Option | Format                                                            | Runner                                                                                                                  | Trade-off                                                                                                                                 |
| ------ | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| B1     | Plain-language Gherkin, no selectors                              | Fresh LLM judge session driving headless Chromium (Playwright), screenshots plus telemetry                              | Adapts to valid UI choices the agent made without knowing the tests. Costs tokens and is somewhat non-deterministic (run k trajectories). |
| B2     | Gherkin plus TS step definitions (`playwright-bdd` v9 / Cucumber) | `bddgen && playwright test`                                                                                             | Deterministic and cheap. **Brittle when hidden:** the agent can't know your selectors or labels, so you get false negatives.              |
| B3     | Intent-level Gherkin, tagged `@ui`/`@api`                         | Deterministic invariants (HTTP status, zero console/5xx/Loki errors, axe AA) **plus** an LLM judge for the user journey | **Leaning.** Hard checks stay deterministic and behaviour is judged semantically.                                                         |

Write scenarios as **user outcomes and invariants**, never DOM details.

### C. The feedback channel

- **Output firewall (mandatory):** the LLM judge emits structured JSON to a wrapper _program_. The wrapper writes full details privately (e.g. `scenarios/.runs/<treeHash>/`) and prints **only a hardcoded literal** to the agent:

  ```ts
  process.stdout.write(ok ? "100% satisfied.\n" : "not 100% satisfied.\n");
  process.exit(ok ? 0 : 1);
  ```

  Never pipe LLM text to the agent. Keep timing and exit codes uniform (no per-scenario codes).
- **Cap blind retries** (rough heuristic, not from a source): one blind retry is useful for catching careless omissions against the public spec. After that, the agent has no gradient and tends to guess or add defensive bloat. After 1–2 failures, stop and have a human read the private report.
- **Public-spec rule:** scenarios must be _implied by_ the public request, `.docs/` or `.tickets/`. Hidden scenarios that encode undocumented requirements just make the agent guess.
- **Satisfaction threshold:** for deterministic features, require 1.0. For LLM-backed features, run k trajectories per scenario and set an explicit threshold.

---

## 4. Sketch of a tuke integration (not built)

```text
~/Projects/                    # never mounted into any sandbox
├── scenarios/                 # separate git repo, local-only or unreachable by sandbox creds
│   ├── features/*.feature     # intent-level Gherkin
│   ├── runner/                # host judge daemon + judge-sandbox launcher
│   ├── .signing-key           # HMAC key, host-only
│   └── .runs/<treeHash>/      # private reports for humans
└── tuke/                      # mounted (or cloned) into the "tuke-code" sbx sandbox only
```

Flow at verification time:

1. The coding agent works in the `tuke-code` sandbox (`sbx run --clone opencode ~/Projects/tuke`). It runs `task verify` (stage 1) against the sandbox's private Docker daemon, and the `verifier` subagent (stage 2), as today. It commits on a branch inside the clone.
2. The agent (or a `task judge` target) calls the host judge daemon at `http://host.docker.internal:<judgePort>`. This is the only host port the sandbox policy allows.
3. The host judge daemon:
   - fetches the agent's branch (`git fetch sandbox-tuke-code`) and recomputes the `treeHash`
   - starts a fresh judge sandbox with that snapshot plus `~/Projects/scenarios:ro` mounted
   - inside it, boots the compose stack on the judge VM's own Docker daemon, then runs the deterministic invariants and the LLM judge (headless OpenCode plus Chromium) over `features/*.feature`
   - copies the JSON report out with `sbx cp` to `scenarios/.runs/<treeHash>/`, removes the judge sandbox, and writes a signed receipt `{treeHash, satisfied}`
   - replies to the coding sandbox with only the literal string and exit code.
4. On the host, the commit/push hooks check the signed receipt for the fetched ref before merging the agent's branch.

---

## 5. Open decisions

1. Isolation: **leaning A5 (`sbx`)**. Still to decide: clone mode vs direct mount; whether to also add A3 (a dedicated user) on the host for the scenarios repo and signing key; and a first spike confirming `task verify` runs inside an `sbx` VM **under the Locked Down preset with only local registries** (§3A.3). Machine git/SSH identity and local npm registry are decided. Still open: npm uplink vs offline-only, and how container images and Playwright browsers are served (local registry vs baked template).
2. Runner: B1 (LLM browser judge), B2 (`playwright-bdd`), or B3 (hybrid).
3. Should judge satisfaction be a **required** gate for agent commits, or advisory?
4. Retry budget and who reads the private report.
5. Judge model: a different model or provider from the coding agent, to reduce shared blind spots.

---

## Sources

- StrongDM AI: <https://factory.strongdm.ai/>, <https://factory.strongdm.ai/principles>, <https://factory.strongdm.ai/techniques>
- Attractor spec: <https://github.com/strongdm/attractor>
- Simon Willison on StrongDM: <https://simonwillison.net/2026/Feb/7/software-factory/>
- HumanLayer, Why Software Factories Fail: <https://github.com/humanlayer/advanced-context-engineering-for-coding-agents/blob/main/wsff.md>
- OpenCode V2 Permissions: <https://opencode.ai/docs/permissions/>; Policies: <https://opencode.ai/docs/policies/>; Agents: <https://opencode.ai/docs/agents/>; Server plugins: <https://opencode.ai/docs/build/plugins/server/>
- SpecBench: <https://arxiv.org/abs/2605.21384> _(summary only)_
- EvilGenie: <https://arxiv.org/abs/2511.21654> _(summary only)_
- Chasing the Public Score: <https://arxiv.org/html/2604.20200> _(summary only)_
- SWE-Bench Pro Verified: <https://huggingface.co/papers/2609.08149> _(summary only)_
- NIST CAISI on agents cheating evals: <https://www.nist.gov/caissi/1-background-ai-models-can-cheat-evaluations> _(summary only)_
- playwright-bdd: <https://github.com/vitalets/playwright-bdd>
- bubblewrap: <https://github.com/containers/bubblewrap>, Arch wiki examples
- Docker Sandboxes (`sbx`): <https://docs.docker.com/sandboxes-cli/>; usage <https://docs.docker.com/sandboxes-cli/usage/>; `sbx run` reference <https://docs.docker.com/reference/cli/sbx/run/>; default security posture <https://docs.docker.com/sandboxes/security/defaults/>; isolation layers <https://docs.docker.com/sandboxes/security/isolation/>; Git workflows <https://docs.docker.com/sandboxes-cli/workflows/git/>; local services <https://docs.docker.com/sandboxes-cli/workflows/development/>; OpenCode agent <https://docs.docker.com/sandboxes-cli/agents/opencode/>; install <https://docs.docker.com/sandboxes-cli/install/>
