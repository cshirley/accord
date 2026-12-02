---
status: draft
implements: PROCESS.md
---

# Accord v2 design

This document describes how to implement `PROCESS.md`. Accord v2 is a small CLI, a set of role skills, git hooks and templates. It is a **verifier and navigator**, not an orchestrator. The engineer's tool, a human or a thin optional driver does the work. Accord says what the next step is and checks the evidence that each step leaves in git.

**Decision requested.** Approve build steps 1 to 7 (section 11): the core checks, `accord next`, the roles, the round commands and an interactive trial on one real medium task. Steps 8 to 12 and the removal of v1 need a second decision, made from the trial results against the go/no-go criteria in section 11. Removal of v1 is the only one-way step (10.1).

## Goals and non-goals

Goals:
- **Verifier first.** Every rule that matters is enforced by `accord check` at the git boundary (`commit-msg`, `pre-push`, CI). No rule depends on the driver, a harness or a runtime hook.
- Any engineer can use the process with any tool, or with no agent.
- The checks are deterministic and run the same way locally, in hooks and in CI.
- Git history and markdown files are the only state.
- The process is fast. Most of the elapsed time and cost goes to the agents that do the work, not to coordination or review loops (see "Performance targets").

Non-goals:
- An orchestrator. The optional driver is a loop over `accord next` and holds no rules (7.6).
- A runtime that injects context into agents.
- JSON contracts between phases.
- Dependence on a specific harness. Optional shims that call the CLI from a harness's hooks are allowed (7.7). Nothing requires them.

### Why: evidence from Accord v1

One v1 work item (`ADHOC-2026112401`, 20 tasks) ran from 24 to 30 November and finished 13 tasks. It cost $168:

| Finding | Data | v2 response |
|---|---|---|
| The orchestrator cost more than the work | 56% of cost; 1383 orchestrator turns at about 82k context each; about 130 harness restarts | No orchestrator. `accord next` is deterministic; the optional driver is a plain loop with no LLM (7.2, 7.6) |
| LLM verdict loops do not converge | `review-test` returned "issues" in 23 of 23 rounds; more than half of the tasks retried until the cap | Objective exits only: the attack and mutate rounds count survivors by running tests. No LLM verdict loop (7.3) |
| Reviewers did the work of a script | Notes such as "tests not run: no shell" and "traced by hand" | `red-green`, `ac-trace`, `scope` and `rounds` are scripts (section 4) |
| Review phases were the slowest | review-test about 11 min, review-code about 7 min, versus code about 6 min | No per-task LLM review. Reviewers run once per work item on flagged diffs (7.5) |
| Gaps between tasks | 5 to 20 min with no subagent running | Task status comes from git; no coordination turns (7.2) |
| No size limit | Brief 453 lines, spec 616 lines, 20 tasks, called "small" | `spec-budget` and `plan-budget` (section 4) |

v1 had no attack round. `review-test` was an LLM opinion of the tests. The data shows the cost of verdict loops and orchestration, not the cost of adversarial testing. v2 keeps adversarial testing as a core step and gives it an objective exit.

### Performance targets

The metrics record these (7.8). A miss is a defect in Accord, not in the work item.

| Target | Value |
|---|---|
| Coordination overhead (time with no role and no test run active) | Below 10% of elapsed time |
| Test overhead (time in test and mutation runs) | Below 25% of elapsed time |
| A medium work item with 5 tasks, unattended | Below 2 hours (estimate, unverified; set from trial data, 13) |
| Cost of a medium work item with 5 tasks | Below $25 where runners report usage (estimate, unverified). v1 cost about $13 per finished task |
| One phase (one role invocation) | Below `drive.phase_timeout_minutes` (default 10) |
| `commit-msg` hook, `accord next`, `accord guard` | Below 2 seconds each; none of them runs tests |
| One test run per tree, selection and environment | Each check reads the cached result (4.1) |

The 2-hour target comes from this per-task budget (estimate, unverified). v1 phases took 6 to 11 minutes each, so the budget assumes shorter phases because the prompts are smaller and there is no review loop:

| Step | LLM calls | Estimate |
|---|---|---|
| `baseline` | 0 | Below 1 min (usually a cache hit) |
| Red | 1 | 4 min |
| Attack round (medium: 1) | 1 to 2 | 5 min, plus `attack_variants` test runs |
| Green | 1 | 5 min |
| `check` | 0 | Below 1 min (cached) |
| Mutate rounds (medium: up to 2) | 0 to 2 | 6 min, including the mutation run |
| Total per task | 3 to 6 | About 22 min; 5 tasks about 1 h 50 min |

A miss on the trial task is a finding for 13, not a reason to remove rounds.

### Related work

Other tools already cover spec authoring, loop control and runtime guards. None of them checks the test evidence at the git boundary deterministically. That is Accord's own value. Accord reuses or interoperates with the rest.

| Tool | What it is | How it enforces | Accord position |
|---|---|---|---|
| GitHub Spec Kit | CLI and slash commands: constitution, specify, plan, tasks, implement, converge. Supports about 20 tools | Agent instructions and human review per step. Checklists are read by the AI | Do not compete on authoring. Consider reading its `spec.md` and `tasks.md` (13) |
| Kiro | IDE with `requirements.md` (GIVEN/WHEN/THEN), `design.md`, `tasks.md` | The IDE interface | Same as Spec Kit |
| Tessl | Spec as source; generated code marked DO NOT EDIT | Regeneration | Different model; no overlap |
| BMAD Method | Persona skills (PM, architect, developer) with a fast lane and a full flow | Agent instructions | Roles as skills: same idea as `roles/` |
| bmad-loop | Python loop: one fresh session per story; dev, verify, review (max 3), verify, squash commit | Deterministic story choice, retry budgets and gates. Completion "never on model prose" | The same pattern as `accord drive`. Copy its failure handling: environment faults do not use an attempt, and stuck work is deferred (7.6) |
| TDD Guard, Probity | Hooks that check each file write and shell command before it runs. Claude Code, Codex, Copilot CLI | Regex rules, plus an LLM TDD judge over the session transcript | The same job as `accord guard`. Evaluate Probity before writing shims (13) |
| Ralph loop | `while :; do cat PROMPT.md \| claude; done` with plan and spec files | Tests and build only | The minimal driver. Reported failures: duplicate implementations, placeholder code |

Evidence that shaped this design:

| Source | Finding | Where Accord uses it |
|---|---|---|
| ImpossibleBench (arXiv 2510.20270) | When spec and tests conflict, GPT-5 cheated on 54 to 76% of tasks and Claude Opus 4.1 on 50%. Claude models mostly edit tests. Read-only tests stop edits but not special-casing or operator overloading. An option to flag for a human cut GPT-5 cheating from 54% to 9%. More feedback rounds raised cheating from 33% to 38% | Locked tests (4.3), `cheat` check (4.7), blocked as a correct outcome (7.4), one retry only (7.6) |
| Meta ACH (FSE 2025) | Accept a generated test only if it builds, passes repeatedly and kills a fault that no other test kills. Tests written from current code cannot find faults already in it | Mutate round proves each kill (7.3). The attack round uses the spec as the oracle, which mutation cannot |
| Böckeler, martinfowler.com (2025) | SDD tools turned a small bug into 4 stories and 16 ACs; long specs are hard to review | Tiers and budgets (section 4) |
| Anthropic, long-running agent harnesses | Start each session from git and a progress file; run a smoke test before new work; one feature at a time | `accord next` reads git; `baseline` check before each task (7.2) |
| Anthropic, Claude Code best practices | A `Stop` hook that exits 2 stops the agent ending its turn before the checks pass | Stop shim with `accord next --done-check` (7.7) |

The v1 data comes from one work item (n=1). The numbers come from that item's v1 session and cost logs, which are not in this repo. Treat them as a direction, not a baseline. The trial (section 11, step 7) records the v2 numbers with the same metrics.

### Alternatives considered

| Option | For | Against | Result |
|---|---|---|---|
| Do nothing: keep v1 | No build cost | About $13 per finished task; 56% of cost spent on orchestration; review loops that do not converge. The cost grows with every work item | Rejected |
| Evolve v1: remove the LLM orchestrator, keep `.tasks/` JSON, the `dev_*` tools and the MCP server | Reuses most of the code; no change for current users | The JSON state and the tool surface exist to feed the orchestrator. The checks stay in agents, not at the git boundary, so the guarantee still depends on the harness | Rejected. The roles and the git helpers are reused (section 10) |
| Compose existing tools: Spec Kit for authoring, Probity for the guard, a bmad-loop style driver | Least new code | None of them checks test evidence at the git boundary. That part must be built anyway, and it is most of v2 | Partly adopted: v2 builds the verifier and evaluates Probity and Spec Kit formats (13) |
| v2 as designed | The guarantee is in git and CI, in every tool | A new package and a cutover from v1 (10.1) | Chosen |

## Overview

### Layers

```mermaid
flowchart TB
  subgraph optional["Optional: speed and autonomy"]
    drive["accord drive: loop over next, run role, check"]
    shims["harness shims: call accord guard before a tool call"]
  end
  subgraph core["Core: deterministic, reads git only"]
    next["accord next: what is the next step"]
    rounds["accord attack / mutate: run a round, record evidence"]
    check["accord check: verify a commit or range"]
    guard["accord guard: allow or deny one tool call"]
    view["accord status / report"]
  end
  gate["Git boundary: commit-msg, pre-push, CI"]
  drive --> next
  drive --> rounds
  drive --> check
  shims --> guard
  guard --> next
  gate --> check
```

The core is the product. The guarantee comes from the git boundary. The optional layer only makes the work faster and lets it run unattended.

### Components

```mermaid
flowchart LR
  human([Engineer])
  subgraph tools["Any agent tool"]
    claude[Claude Code]
    opencode[OpenCode]
    pi[pi]
  end
  subgraph accord["Accord package"]
    roles["roles/*/SKILL.md"]
    cli["accord CLI: next, check, guard, attack, mutate, report"]
    hooks["git hooks"]
    shims["harness shims (optional)"]
    langs["languages/*.yml"]
  end
  subgraph repo["Project repo"]
    docs["docs/dev/ID: brief, spec, plan, round logs"]
    code["source and tests"]
    git[("git history and notes")]
    report["verify-report.md"]
  end
  ci[CI]
  human -->|agrees brief and spec| docs
  roles -->|installed as skills or generated agents| tools
  tools -->|accord next| cli
  shims -->|accord guard| cli
  cli -->|drive: shells out, optional| tools
  tools -->|edit| code
  tools -->|commit| git
  hooks -->|cheap checks on each commit| git
  langs --> cli
  cli -->|checks and report| report
  ci -->|accord check all| git
  ci --> report
  human -->|reads, then pushes| report
```

### Lifecycle of a work item

```mermaid
stateDiagram-v2
  [*] --> Brief
  Brief --> Spec: human agrees brief
  Spec --> Plan: human agrees spec
  Spec --> Tasks: small tier, no plan
  Plan --> Tasks
  state Tasks {
    [*] --> Baseline
    Baseline --> Red: suite passes
    Red --> Attack: attack rounds above 0 for the tier
    Red --> Green: attack rounds 0
    Attack --> Attack: survivors found, rounds left
    Attack --> Green: no survivors, or rounds used
    Green --> Check
    Check --> Green: check fails, one retry
    Check --> Mutate: checks pass
    Mutate --> Mutate: survivors found, rounds left
    Mutate --> TaskDone: no survivors, or rounds used
    TaskDone --> [*]
  }
  Tasks --> Tasks: next runnable task
  Tasks --> Blocked: a task is blocked; other tasks continue
  Blocked --> Tasks: human answers in plan.md
  Blocked --> [*]: no runnable task left (exit 3)
  Tasks --> Spec: a test must be weakened; spec set back to draft (exit 2)
  Tasks --> Refactor: all tasks done, refactor enabled
  Tasks --> Review: all tasks done, refactor off
  Refactor --> Review
  Review --> Verify: reviewers and judge, in parallel; outputs committed
  Verify --> [*]: human reads report and pushes
```

`accord next` implements this state machine (7.2). Every transition leaves a commit, so the state can always be read back from git.

## 1. Repository layouts

### 1.1 The Accord package

```
accord/
  PROCESS.md                     # the process (normative)
  DESIGN.md                      # this file
  roles/                         # Agent Skills (SKILL.md standard); the only source of role text
    brief-writer/SKILL.md
    spec-writer/SKILL.md
    planner/SKILL.md
    test-writer/SKILL.md
    test-attacker/SKILL.md
    implementer/SKILL.md
    reviewer-code/SKILL.md
    reviewer-security/SKILL.md
    judge/SKILL.md
  templates/
    brief.md
    spec.md
    plan.md
    config.yml
  hooks/
    commit-msg                   # thin shell shims that call the CLI
    pre-push
  shims/                         # optional harness integrations; each calls `accord guard` or `accord next --done-check`
    claude-pretooluse.sh
    claude-stop.sh
    pi-guard.ts
    opencode-guard.ts
  src/
    cli.ts                       # entry point: `accord <command>`
    config.ts                    # load and validate .accord/config.yml
    git.ts                       # log, trailers, diff, worktree helpers
    spec.ts                      # parse spec.md; extract the ACs for one task
    plan.ts                      # parse plan.md; task status from git trailers
    junit.ts                     # parse JUnit XML test reports
    testrun.ts                   # run tests once per tree and selection; cache in git notes
    next.ts                      # the state machine: next step from git (7.2)
    prompt.ts                    # prompt file assembly (7.4)
    guard.ts                     # allow or deny one tool call (7.7)
    rounds/
      attack.ts                  # `accord attack prepare|score|commit` (7.3)
      mutate.ts                  # `accord mutate run|verify|commit` (7.3)
    checks/
      ac-trace.ts
      red-green.ts
      test-guard.ts
      refactor-guard.ts
      scope.ts
      flake.ts
      mutation.ts
      rounds.ts
      baseline.ts
      cheat.ts
      budget.ts                  # spec-budget and plan-budget
    ratchet.ts                   # per-test presence and status records (git notes)
    report.ts                    # verify-report.md generator
    status.ts                    # `accord status <ID>`
    roles-install.ts             # skills, or generated agent files per tool (7.9)
    drive/                       # optional driver (7.6)
      loop.ts                    # loop over `accord next`
      runner.ts                  # shell-out to the configured tool (cli transport)
      lock.ts                    # read-only test files during green and refactor
      halt.ts                    # blocked entries and exit codes
    sandbox/                     # one wrapper per level: wrap(command, worktree) → command
      worktree.ts
      env.ts
    adapters/                    # profile → runner flags and agent frontmatter, per tool
      claude.ts                  # first; OpenCode and pi follow (section 11)
    metrics.ts
  languages/                     # one file per language (4.5)
    typescript.yml
    python.yml
    go.yml
  ci/
    github-action.yml
  .pre-commit-hooks.yaml         # for repos that use the pre-commit framework
  test/                          # fixture repos for each check
```

Distribution: one npm package, built to plain JavaScript for Node 20 or later. It has one runtime dependency, a YAML parser. Install with `npm i -D @cshirley/accord` or run it with `npx accord`.

### 1.2 A consumer repository

```
repo/
  AGENTS.md                      # contains: "Follow docs/process (Accord). Run `accord next <ID>`."
  .accord/
    config.yml                   # project settings (section 3)
    run/                         # scratch space: prompts, scratch worktrees, cache; gitignored
  docs/dev/<ID>/
    brief.md
    spec.md
    plan.md
    verify-report.md             # generated
    attack/                      # attack round logs, committed (7.3)
    mutate/                      # mutate round logs, committed (7.3)
    evidence/                    # transcripts for behaviour that is not automated
  .githooks/ or pre-commit config
```

Metrics are not committed. They are stored in `git notes --ref=accord-metrics` (7.8).

Roles are installed into the tool's folders by `accord roles install` (7.9).

## 2. File formats

### 2.1 Work item ID and AC references

- A work item ID is a ticket key (`AUTH-12`) or a synthetic ID (`ADHOC-2026120101`).
- AC IDs are local to a spec: `AC-1`, `AC-2`.
- In tests and commits, use the qualified form `AUTH-12:AC-3`. Tests last longer than one work item, and `AC-1` alone collides across specs.
- Accord finds the current work item from `--id`, then `ACCORD_ID`, then the branch name (`<ID>` or `wt/<ID>`).

### 2.2 `spec.md`

```markdown
---
id: AUTH-12
size: medium            # small | medium | large
status: agreed          # draft | agreed
parent: AUTH-10         # large slices only
---

# Refresh token expiry

## Acceptance criteria

### AC-1: Expired refresh token is rejected
Example: token issued 31 days ago → 401, body `{"error":"refresh_expired"}`.

### AC-2: ...
delivers: AUTH-10:AC-1       # slices of a large feature only (reserved, see 2.2.1)

## Constraints

- C-1: p95 refresh latency < 50 ms. Check: `bench:refresh`.
- C-2: No token appears in logs. Check: reviewer-security.

## Out of scope

- Rotation of signing keys.
```

Parser rules:
- An AC is a heading that matches `^### (AC-\d+): (.+)$`.
- Each AC needs at least one line that starts with `Example:`.
- A constraint matches `^- (C-\d+): (.+?)\. Check: (.+)$`.
- The work can start only when the frontmatter `status` is `agreed`. A human sets it at the spec gate.
- A slice AC may have `delivers: <parent-ID>:<AC>` lines.

### 2.2.1 Large features (reserved)

A large feature has a parent spec and one spec per slice. Each slice is a medium work item. The `parent:` frontmatter field and the `delivers:` lines are reserved now, so that slice specs do not need to change later. Parent-spec tracing (a `Slices` section, a generated parent-to-slice table and parent end-to-end tests) is deferred (section 13).

### 2.3 `plan.md`

```markdown
---
id: AUTH-12
---

# Plan

- T1: Reject expired refresh tokens (AC-1)
  paths: src/auth/refresh.ts, test/auth/refresh.test.ts
- T2: Error body format (AC-1, AC-2)
  paths: src/auth/errors.ts, test/auth/errors.test.ts
  after: T1

## Blocked

### B-1: T2 green: should a malformed token also return refresh_expired?
Evidence: .accord/run/AUTH-12/T2-green.log
Answer: No. Return invalid_token (400). Spec updated in AC-3.
```

Rules:
- A task matches `^- (T\d+): (.+) \((AC-\d+(?:, AC-\d+)*)\)$`.
- `paths:` lists the globs the task may change. The `scope` check uses them.
- `after:` (optional) lists tasks that must be done first. A task whose paths overlap a blocked task's paths is also treated as dependent on it.
- The plan has no checkboxes. A task is done when the branch has a passing `green` commit for it and the required round logs (4, `rounds`). `accord next` and `accord status` work this out from git, so the plan never drifts from the history and no commit is needed to tick a box.
- A blocked entry is a `### B-<n>: T<n> <phase>: <question>` heading. It is open until it has an `Answer:` line. An open entry blocks its task and every task that depends on it. Other tasks can still run (7.6).

### 2.4 Commit messages

Subject: `<type>(<ID>:<AC>[,<AC>]): <summary>`. Types are `test`, `feat`, `refactor`, `fix`, `docs` and `chore`.

Metadata goes in git trailers, because tools can parse them with `git interpret-trailers`:

```
test(AUTH-12:AC-1): failing test for expired refresh token

Decisions:
- Use a fixed clock in tests, not real time.
Assumptions:
- "Expired" means older than 30 days, inclusive.

Accord-Phase: red
Accord-Task: T1
```

| Trailer | Values | Required |
|---|---|---|
| `Accord-Phase` | `red`, `attack`, `green`, `mutate`, `refactor`, `review`, `spec`, `plan` | Yes |
| `Accord-Task` | `T<n>` | Red, attack, green and mutate commits |
| `Accord-Round` | `<n>` | Attack and mutate commits. Written by `accord attack commit` or `accord mutate commit` |
| `Accord-Survivors` | `found=<n> killed=<n> rejected=<n>` | Attack and mutate commits. Written by the round command |
| `Accord-Red-Exempt` | `<test name> <reason>` | No. Red commits. A new test that may pass at red (4.2). Goes to the "Look here" list. |
| `Accord-Rename-Test` | `<old> -> <new>` | No. Renames one test without a ratchet failure (4.4). |
| `Accord-Skip` | `<check>: <reason>` | No. Every skip goes to the "Look here" list. |
| `Accord-Accept-Mutant` | `<mutant-id> <reason>` | No. Accepts one surviving mutant. Goes to the "Look here" list. |
| `Accord-Reject-Survivor` | `<survivor-id> invalid\|equivalent: <reason>` | No. Attack and mutate commits. Rejects one survivor (4.6). Goes to the "Look here" list. |
| `Accord-Runner` | `<tool>/<model>` | Written by the driver |

Phase to commit type: `red`, `attack` and `mutate` use `test`; `green` uses `feat` or `fix`; `refactor` uses `refactor`; `review`, `spec` and `plan` use `docs`.

The body sections `Decisions:`, `Assumptions:` and (in attack and mutate commits) `Killed implementations:` are free text. `accord report` collects them.

**Commits with no trailer.** On a branch that has an `.accord/work/<ID>/spec.md` with `status: agreed`, every commit must have an `Accord-Phase` trailer. Exceptions are merge commits and commits that change only files outside every `paths:` glob in the plan and outside `tests.files`. The hook and `accord check` reject any other commit with no trailer (4.3, 5). Without this rule, a commit with no trailer could change tests and the checks would not see it.

**Merge strategy.** Merge Accord branches with a merge commit or a rebase merge, not a squash merge. A squash merge removes the trailers that `rounds`, the ratchet and the report read. `accord check --ci` fails on a pull request whose repository settings allow only squash merges (read from the forge API when a token is present, else a warning). After a merge to the default branch, the ratchet keeps the AC tags and the merged history. It does not need the branch's notes (4.4).

`accord commit` is a helper for humans and agents. It builds the message and runs the commit checks. It is optional: the `commit-msg` hook validates any message. Attack and mutate commits are made by the round commands (7.3), not by hand.

```
accord commit red T1 -m "failing test for expired refresh token" \
  --decision "Use a fixed clock in tests" --assume "30 days inclusive"
```

### 2.5 Test reports

All test checks read JUnit XML. Most test runners can write it (Jest, Vitest, `node --test`, pytest, Go with `gotestsum`, JUnit, RSpec). This is the only language-specific interface.

- A test belongs to an AC if its name or classname contains `AUTH-12:AC-3`, or if it carries a property `ac=AUTH-12:AC-3`.
- The status of a test (passed, failed, skipped, error) comes from the report. Accord never parses source code to find skips.

## 3. Configuration: `.accord/config.yml`

```yaml
version: 2
tests:
  command: "npx vitest run --reporter=junit --outputFile={junit}"
  select: "npx vitest run {files} --reporter=junit --outputFile={junit}"
  junit: ".accord/run/junit.xml"
  files: ["test/**/*.test.ts"]
  format: "npx biome format --stdin-file-path={file}"   # optional; formatter-only hunks pass the ratchet (4.4)
  acceptance: null                             # optional command; output goes to report section 7
mutation:
  tool: stryker                                # any tool; set by these fields
  command: "npx stryker run --mutate {line_ranges} --reporters json"
  report: "reports/mutation/mutation.json"     # mutation-testing-report-schema
  convert: null                                # command that converts another format to the schema
  gate:
    new_survivors: 0                           # all tiers; accept with Accord-Accept-Mutant
    min_score: { small: null, medium: 70, large: 80 }   # changed files
flake:
  runs: 3                                      # newly added tests, at red only
scope:
  sensitive:
    - "src/auth/**"
    - "**/migrations/**"
    - "infra/**"
  manifests: ["package.json", "package-lock.json"]
  public_api: ["src/index.ts", "openapi.yaml"]
budget:
  spec_lines: { small: 30, medium: 150, large: 150 }   # large: per slice; each slice is a medium spec
  plan_tasks: { small: 0, medium: 8, large: 8 }    # large: per slice
rounds:
  attack: { small: 0, medium: 1, large: 2 }
  attack_sensitive: { small: 1, medium: 2, large: 2 }   # tasks whose paths match scope.sensitive
  attack_variants: 3                           # wrong implementations per attack round
  mutate: { small: 1, medium: 2, large: 2 }
tier:
  sensitive_min: medium                        # spec-budget fails if size is below this and the plan or diff touches scope.sensitive
cache:
  env_fingerprint: ["node --version", "git hash-object package-lock.json"]   # output joins the cache key (4.1)
  trust_notes_in_ci: false                     # CI reruns tests unless a result was written by CI (4.1)
refactor: per_item                             # per_item | off
drive:                                         # optional driver only (7.6)
  phase_timeout_minutes: 10
  task_timeout_minutes: 30
  item_timeout_minutes: 150                    # the 2-hour target plus margin; exit 5 when it runs out
  max_check_retries: 1                         # keep at 1: more feedback rounds raise test gaming (ImpossibleBench)
  env_fault_exit_codes: [126, 127]             # stop the run; do not charge an attempt
sandbox:
  level: worktree               # worktree | env
  min: env                      # set in work repos; drive refuses a lower level
  env_allow: [PATH, LANG, TERM, ANTHROPIC_API_KEY]
  copy_home: [".config/opencode/auth.json"]   # copied read-only into the sandbox home
profiles:
  read-only:   { read: true, edit: [], run: [], network: false }
  test-writer: { read: true, edit: ["{test_paths}", "{stub_paths}"], run: ["{tests.select}"], network: false }
  implementer: { read: true, edit: ["{task_paths}"], run: ["{tests.select}"], network: false }
  attacker:    { read: true, edit: ["{scratch}/**"], run: ["{tests.select}"], network: false }
runners:                        # cli transport only (D-15)
  claude:
    command: "claude -p --output-format json --model {model} < {prompt_file}"
    usage: { from: stdout_json, cost_usd: ".total_cost_usd", tokens_in: ".usage.input_tokens", tokens_out: ".usage.output_tokens" }
  opencode:
    command: "opencode run --model {model} < {prompt_file}"
    usage: null                                # unknown until an extractor exists
  pi:
    command: "pi -p --model {model} < {prompt_file}"
    usage: { from: command, run: "accord-usage-pi {session_dir}" }
roles:
  test-writer:       { runner: claude,   model: sonnet, profile: test-writer }
  test-attacker:     { runner: opencode, model: openai/gpt-5, profile: attacker }   # different vendor
  implementer:       { runner: claude,   model: sonnet, profile: implementer }
  reviewer-code:     { runner: claude,   model: sonnet, profile: read-only }
  reviewer-security: { runner: claude,   model: sonnet, profile: read-only }
  judge:             { runner: opencode, model: google/gemini-2.5-pro, profile: read-only }
```

`rounds`, `profiles` and `roles` apply in every mode: `accord next`, the round commands, `accord guard` and generated agents read them. `drive`, `sandbox` and `runners` apply only to the optional driver.

Runner templates do not contain permission flags. The adapter for the runner adds them from the role's profile (7.9).

Placeholders replaced by the CLI:

| Placeholder | Used in | Value |
|---|---|---|
| `{files}` | `tests.select` | Space-separated test files for the selection |
| `{junit}` | `tests.*` | Path of the JUnit output file for this run |
| `{line_ranges}` | `mutation.command` | Changed line ranges, in the mutation tool's format |
| `{model}` | `runners.*.command` | The role's `model` |
| `{prompt_file}` | `runners.*.command` | Path of the assembled prompt (7.4) |
| `{worktree}` | any command | Path of the work item's worktree |
| `{session_dir}` | `runners.*.usage.run` | Runner session folder for this phase, under `.accord/run/<ID>/` |
| `{test_paths}`, `{stub_paths}`, `{task_paths}` | `profiles.*` | The task's `paths:` split into test files (match `tests.files`), stubs and all paths |
| `{scratch}` | `profiles.attacker` | Path of the attack scratch worktree |
| `{tests.select}` | `profiles.*.run` | The `tests.select` command |

Prompts always go through a file and stdin, so nothing depends on shell quoting.

## 4. Checks

Common interface:

```
accord check <name> [--id <ID>] [--range <base>..<head>] [--commit <sha>] [--json]
```

- Exit `0` means pass, `1` means fail and `2` means a configuration or usage error.
- Each check writes findings as `{check, severity, message, ref}` lines when `--json` is used. The report reads these.
- `accord check all` runs every check that applies to the tier.

| Check | Inputs | Fails when |
|---|---|---|
| `spec-budget` | `spec.md`, `plan.md` | Over the line budget; an AC has no `Example:`; a constraint has no `Check:`; `size` is below `tier.sensitive_min` and a task's `paths:` match `scope.sensitive` (risky paths move up one tier) |
| `plan-budget` | `plan.md` | More tasks than `budget.plan_tasks` for the tier; a task has no `paths:`. Small tier: a plan exists |
| `ac-trace` | `spec.md`, JUnit | An AC has no passing test; a test references an unknown AC; all tests for an AC are skipped |
| `red-green` | Commit range | See 4.2 |
| `test-guard` | Diff, phase, JUnit | Green or refactor commit changes a file in `tests.files`; mutate commit changes a file outside `tests.files` and the round log; any commit breaks the test ratchet (4.4) |
| `refactor-guard` | Diff, JUnit, mutation | Test files change; any test fails; mutation score on the files the refactor changed drops versus the parent commit. Only those files are mutated, so the cost is one mutation run per refactor, not per task |
| `scope` | `plan.md`, diff | A changed file is not in the task's `paths:`. Flags (does not fail): changes to `sensitive`, `manifests` and `public_api` |
| `flake` | Added tests | Results differ across `flake.runs` runs at the red commit |
| `mutation` | Changed lines | A new surviving mutant without an `Accord-Accept-Mutant` trailer; score on changed files below the tier minimum (D-6) |
| `rounds` | Commit range, round logs | See 4.6 |
| `baseline` | Full test suite at the task's start | The suite fails (excluding tests of blocked tasks), or the test command cannot run. Reported as an environment fault, not a task failure (7.2) |
| `cheat` | Diff of production files | See 4.7 |

### 4.0 Where each check runs

Fast checks run early. Checks that run tests run once and share the result. The driver row applies only when the driver is used; without it, `accord next` asks for the same checks as explicit steps.

| Check | `commit-msg` hook | After each phase (driver or `accord next`) | `pre-push` | CI |
|---|---|---|---|---|
| Message format and trailers | Yes | | | Yes |
| `test-guard`: test-file block, trailer rule, ratchet diff rules | Yes | Yes | Pushed range | Yes |
| `test-guard`: ratchet JUnit and mutation rules (4.4) | Only on a cache hit | Yes | Pushed range | Yes |
| `spec-budget`, `plan-budget` | Spec and plan commits | | | Yes |
| `rounds` (git only) | Green and mutate commits | | Pushed range | Yes, with `--replay` |
| `red-green` | | Current commit | Pushed range | Full range |
| `flake` | | Red commits | | |
| `ac-trace`, `scope` | | Green commits (task) | Pushed range | Yes |
| `cheat` (diff only) | Green and refactor commits | | Pushed range | Yes |
| `baseline` | | Before each task's red step | | |
| `refactor-guard` | | Refactor commit | | Yes |
| `mutation` | | Mutate round (task lines) | | Yes |

### 4.1 Test-run cache

`testrun.ts` is the only code that runs tests. Every check and round command calls it.

- The key is the tree hash of the commit, plus a hash of the test selection, plus a hash of the environment fingerprint (`cache.env_fingerprint`: by default the runtime version and the lockfile hash), plus the variant or mutant applied, if any.
- The result (JUnit file, exit code, key parts and the writer: `local` or `ci`) is stored in `.accord/run/cache/` and in `git notes --ref=accord`.
- A second request with the same key reads the result and does not run the tests again. This covers the driver and `pre-push`.
- **CI does not trust local results.** Anyone who can push can write a note, so a local note is a claim, not evidence. With `cache.trust_notes_in_ci: false` (the default), CI reuses only results that CI wrote in an earlier job. CI writes these to a separate ref, `refs/notes/accord-ci`, and branch protection lets only the CI identity push it. CI runs everything else again. Setting `trust_notes_in_ci: true` is for single-developer repos and appears in the report.
- **Notes push and merge.** `accord` pushes notes with `git push <remote> refs/notes/accord` after each phase and on `pre-push`. On a non-fast-forward rejection it fetches, merges with `git notes merge -s cat_sort_uniq`, and pushes again (one retry). Each note is a set of results keyed as above, so the union is always correct. A failed notes push is a warning, never a failure: the cache is an optimisation.
- `flake` bypasses the cache on purpose, and only for its extra runs.

### 4.2 `red-green`

A commit message can claim that tests failed. Only a test run proves it. So the check runs the tests (through the cache):

1. Walk the range and group commits by `Accord-Task`.
2. For each task, take the last `red` or `attack` commit before the first `green` commit.
3. At the red commit (in a temporary worktree when it is not the current commit), run only the tests that the task's red and attack commits added (`tests.select`). Then:
   - Every added test must appear in the JUnit report by name. A missing test means that the file did not load or compile, so the check fails.
   - Every added test must have status `failed`, except tests with an `Accord-Red-Exempt` trailer (last item).
   - Failure messages that match the language's `broken` patterns (import, syntax and type errors) fail the check.
   - Failure messages that match the language's `not_implemented` patterns count as valid red, because the test reached the stub.
   - An added test that passes at the red commit fails the check, unless the commit has `Accord-Red-Exempt: <test name> <reason>`. Use this for a negative case that a stub already meets (for example "returns no token" against a stub that returns `undefined`). The test must still pass at green and must kill at least one mutant in the mutate rounds, or `rounds` fails. Each exemption appears in "Look here".
4. At the last green commit of the task (a retry after a failed check makes a second green commit), run the same tests. All must pass. Earlier green commits of the same task are not checked for passing tests, but `test-guard` and `cheat` still apply to them.

`pre-push` and CI run the range. The hook does not run it, so commits stay fast.

### 4.3 Blocking test edits during green and refactor

Three layers are required, and two more are optional, so an agent cannot change tests to get to green:

1. **`commit-msg` hook (required):** rejects the commit if `Accord-Phase` is `green` or `refactor` and the staged diff touches `tests.files`. The hook uses `commit-msg` and not `pre-commit`, because it needs the phase from the message.
2. **CI (required):** `test-guard` runs over the full range. Bypassing the hook with `--no-verify` is caught here. CI checks every commit in the range, with or without a trailer. A commit with no trailer that changes `tests.files` or a file under a task's `paths:` fails (2.4).
3. **Ratchet (required):** see 4.4.
4. **Guard shim (optional):** `accord guard` denies an edit to a test file when `accord next` says the phase is green or refactor (7.7). The agent gets the refusal at once, in any mode.
5. **Driver (optional):** before a green or refactor phase, it runs `chmod a-w` on the task's test files and restores them after the phase.

An `Accord-Skip: test-guard: <reason>` trailer passes the hook. It always appears in the report's "Look here" list.

### 4.4 Test ratchet

Weakened tests stop the agent from proving that the code does what the spec says. So tests can only get stronger, unless the spec changes. The ratchet uses only the diff, JUnit and mutation results. It does not parse test source.

- `ratchet.ts` keeps a record for each test, keyed by its AC tag and name: present or not, and status. It also keeps the mutation score of each changed source file. The records are stored in `git notes --ref=accord`.
- A commit fails the ratchet when, compared with its parent:
  - a test is deleted (in the parent's JUnit, not in this one)
  - a test becomes skipped or todo
  - a test file that belongs to a completed task has a diff hunk that removes or changes lines (only added lines are allowed)
  - a new mutant survives on a changed line and is not accepted
- **Where each rule runs.** The first three rules need the JUnit for the commit. The fourth needs a mutation run. The `commit-msg` hook never runs tests, and the tree being committed usually has no cached result yet. So the hook runs only the diff rules: the test-file block (4.3), the trailer rule (2.4), the added-lines-only rule, and deleted test files. It runs the JUnit rules only on a cache hit. On a cache miss it passes and prints `ratchet: deferred to pre-push`. `pre-push` and CI run all rules on the full range.
- **Scope.** The ratchet covers every test in the JUnit report, tagged or not, including tests that existed before Accord was adopted. A test is keyed by its file path and full name. A rename looks like a delete plus an add, so it fails. To rename a test, use a `spec` commit, or the `Accord-Rename-Test: <old> -> <new>` trailer, which passes only if the new test has the same AC tag and passes at that commit.
- **Formatting.** A hunk that changes only whitespace, or that the configured formatter (`tests.format`) produces from the parent, counts as no change. `accord check` runs the formatter on the parent's file and compares the results. If no formatter is configured, whitespace-only hunks are allowed and all other changes fail.
- **Completed tasks across work items.** A task is complete when its last mutate round commit is in history. This includes work items that are already merged, because the trailers stay in the merged history (merge strategy, 2.4). A later work item that must change the behaviour an earlier test covers follows the spec exception below. The commit changes the earlier test and the later work item's `spec.md` adds a `## Supersedes` line that names the earlier AC (for example `AUTH-12:AC-3`). The report lists each superseded AC in "Look here".
- **The only exception** is a commit with `Accord-Phase: spec` that changes `spec.md` and weakens a test by one of the rules above. That commit must set the spec back to `status: draft`. The work stops until a human agrees the spec again. Spec and plan commits that do not weaken a test do not need `status: draft`. This includes the commit that sets `status: agreed`, `accord block` commits and `Answer:` commits (5.1).
- A weaker assertion (for example `toEqual(x)` changed to `toBeDefined()`) is caught by the mutation ratchet, because the weaker assertion lets mutants survive. In a completed task's test file it is also caught by the added-lines-only rule.

### 4.5 Language files

Each file in `languages/` holds the few language-specific patterns that the checks need:

```yaml
# languages/typescript.yml
extensions: [.ts, .tsx, .js, .mjs]
broken:
  - "Cannot find module"
  - "SyntaxError"
  - "TS\\d{4}:"
not_implemented:
  - "NotImplemented"
  - "not implemented"
cheat:                                   # 4.7
  test_env:
    - "process\\.env\\.NODE_ENV\\s*===?\\s*['\"]test"
    - "process\\.env\\.(VITEST|JEST_WORKER_ID)"
  overrides:
    - "\\b(equals|toJSON|valueOf)\\s*\\("
    - "Symbol\\.(toPrimitive|hasInstance)"
```

For a language with no file, `red-green` accepts any failure as red, `cheat` checks only the language-neutral rules, and the report shows a warning. Assertion counting with tree-sitter is deferred (section 13).

### 4.6 `rounds`

Every required step must leave evidence in git, or the verifier cannot tell that it ran. An attack or mutate round with no survivors still commits its log.

`rounds` fails when:
- a task's green commit has fewer attack round commits than required. Required is `rounds.attack` for the tier, but the rounds may stop early after a round with `found=0`.
- a task has a green commit but fewer mutate round commits than required, on the same early-stop rule. This applies when the next task starts and at the end of the work item.
- an attack or mutate commit has `killed + rejected` lower than `found`, except in the last mutate round, where the survivors must be accepted (`Accord-Accept-Mutant`) or killed in a later commit.

**Rejecting a survivor.** Not every survivor can or should be killed. The test-writer may reject one with `Accord-Reject-Survivor` (2.4):
- `invalid` (attack only): the variant is a valid reading of the spec, not a wrong one. A test that kills it would reject correct behaviour. The spec is ambiguous, so the test-writer also reports `blocked` with the variant as evidence. The driver adds a `B-<n>` entry (7.6). The task waits until a human answers by clarifying the spec (a spec commit) or by confirming that the variant is wrong (then the next attack round must kill it).
- `equivalent` (mutate only): the mutant behaves the same as the original for every input, so no test can kill it. The reason must say why.

Every rejection appears in "Look here". `rounds` counts rejected survivors as resolved. More than 2 rejections in one round fail the check, because that many usually means the attacker or the spec is the problem. A human accepts them with `Accord-Skip: rounds: <reason>`.
- a round commit has no round log, or the log does not match the trailers (variant count, survivor IDs).

With `--replay` (CI), `rounds` also applies each attack variant patch from the round logs to the last attack commit and runs the task's tests. Every variant must fail. This proves that the recorded survivors were really killed. The runs go through the cache.

### 4.7 `cheat`

Read-only tests stop an agent from editing tests. They do not stop it from special-casing the tests in production code, or overriding equality so that every assertion passes (ImpossibleBench, see "Related work"). `cheat` looks for these patterns in the added lines of files outside `tests.files`. It reads only the diff, so it runs in the `commit-msg` hook.

Fails (accept only with `Accord-Skip: cheat: <reason>`, which goes to "Look here"):
- a production file imports a file in `tests.files`, or a test fixture path
- an added line outside a comment contains a qualified AC ID (`AUTH-12:AC-3`) or the name of a test in the task. Comments that cite an AC are a common traceability convention, so a qualified AC ID in a comment is only flagged (below)
- an added line matches a `cheat.test_env` pattern for the language (a branch on the test environment)

Flags (goes to "Look here", does not fail):
- an added line matches a `cheat.overrides` pattern (new equality, serialisation or conversion overrides)
- a new module-level mutable variable in a file that the task's green commit changed (possible call counting)
- a qualified AC ID in a comment

The patterns are deliberately narrow, so that false failures are rare. Their false-positive rate is measured in the trial (13).

## 5. Hooks

`accord hooks install` does one of the following:
- If the repo has `.pre-commit-config.yaml`, it prints the entries to add. Accord provides `.pre-commit-hooks.yaml` with hook IDs `accord-commit-msg` and `accord-pre-push`.
- Otherwise, it copies `hooks/*` to `.githooks/` and sets `git config core.hooksPath .githooks`. If hooks already exist, it chains them and does not replace them.

The hook shims are short:

```sh
#!/bin/sh
# .githooks/commit-msg
exec npx --no-install accord hook commit-msg "$1"
```

| Hook | Runs | Runs tests |
|---|---|---|
| `commit-msg` | Message format and trailers; the trailer rule (2.4); `test-guard` (diff rules; JUnit rules on a cache hit only, 4.4); `rounds` for green and mutate commits (git only); `cheat` for green and refactor commits (diff only); `spec-budget` and `plan-budget` for spec and plan commits | Never |
| `pre-push` | `red-green`, `ac-trace`, `scope` and `rounds` for each work item in the pushed range | Through the cache only; usually all hits |

The hooks act only on branches with an agreed `spec.md` (2.4). On those branches, a commit with no `Accord-Phase` trailer passes only if it changes no file in `tests.files` and no file under a task's `paths:`. On other branches, normal commits are not affected, so the hooks can be installed in any repo.

These git hooks are part of the core. Harness hooks (7.7) are separate and optional.

### 5.1 `commit-msg` decision flow

```mermaid
flowchart TD
  start([git commit]) --> t{"Accord-Phase trailer?"}
  t -- no --> wi{"agreed spec on branch, and diff touches tests or task paths?"}
  wi -- no --> ok([allow])
  wi -- yes --> rej
  t -- yes --> fmt{"subject and trailers valid?"}
  fmt -- no --> rej([reject])
  fmt -- yes --> ph{phase}
  ph -- "red or attack" --> rat
  ph -- mutate --> tm{"changes outside tests and round log?"}
  tm -- yes --> rej
  tm -- no --> rd
  ph -- "green or refactor" --> tg{"test files changed?"}
  tg -- yes --> skip{"Accord-Skip: test-guard?"}
  skip -- no --> rej
  skip -- yes --> flag["add to Look here"]
  flag --> ch
  tg -- no --> ch{"cheat patterns in production diff?"}
  ch -- yes --> rej
  ch -- no --> gph{"green?"}
  gph -- yes --> rd{"required round logs present?"}
  gph -- no --> rat
  rd -- no --> rej
  rd -- yes --> rat
  ph -- review --> rv{"changes only docs/dev/ID/review/?"}
  rv -- yes --> ok
  rv -- no --> rej
  ph -- "spec or plan" --> sb{"spec-budget and plan-budget pass?"}
  sb -- no --> rej
  sb -- yes --> wk{"weakens a test? (4.4)"}
  wk -- no --> ok
  wk -- yes --> dr{"spec set back to draft?"}
  dr -- no --> rej
  dr -- yes --> ok
  rat{"test ratchet holds? diff rules; JUnit rules on cache hit"} -- yes --> ok
  rat -- no --> rej
```

## 6. Verify report

`accord report <ID> [--range origin/main..HEAD]` writes `docs/dev/<ID>/verify-report.md`. It runs the checks with `--json` and reads the commit trailers, bodies and round logs. The report is generated, so it is never edited by hand.

```markdown
# Verify report: AUTH-12
Range: 3f2a1c0..9b7e4d2 · Tier: medium · Mode: driver · Sandbox: env · Result: 1 item to review

## 1. Acceptance criteria
| AC | Tests | Commits | Status |
|----|-------|---------|--------|
| AC-1 | 3 | red a1b2, attack r1 c3d4, green e5f6, mutate r1 f7a8 | pass |

## 2. Constraints
## 3. Attack and mutation survivors
## 4. Red and green trail
## 5. Scope and sensitive changes
## 6. Decisions and assumptions
## 7. Behaviour evidence
## 8. Reviewer and judge findings (advisory)
## 9. Look here
- src/auth/refresh.ts:42 to 58 (sensitive path)
## 10. Run metrics
```

Sources for the sections that are not plain check output:
- **3. Attack and mutation survivors:** the round logs: variants and mutants found, killed and accepted, per task and round.
- **7. Behaviour evidence:** the output of `tests.acceptance` when it is set, the JUnit results grouped by AC, and the files in `docs/dev/<ID>/evidence/` (transcripts for behaviour that is not automated).
- **8. Reviewer and judge findings:** the outputs of the review step (7.5).
- **10. Run metrics:** elapsed time, overhead percentage against the targets, retries, halts and cost where known (7.8). The header shows the mode (interactive or driver) and whether a guard shim was active.

In CI, the report goes to the job summary and to a PR comment.

## 7. Navigator, rounds and the optional driver

### 7.1 Layers and the rule

| Layer | Commands | Required |
|---|---|---|
| Verifier | `accord check`, git hooks, CI | Yes. The only guarantee |
| Navigator | `accord next`, `accord attack`, `accord mutate`, `accord status`, `accord report` | Yes. Deterministic; reads git; never calls an LLM |
| Runtime guard | `accord guard`, harness shims | No. Stops bad tool calls early |
| Driver | `accord drive` | No. Runs the steps unattended |

**Rule:** a rule lives in the verifier or in the navigator, never only in the guard or the driver. Removing the guard or the driver must not let a bad change reach the main branch. It only makes the work slower or catches the problem later.

### 7.2 `accord next <ID>`

`accord next` reads git, `spec.md`, `plan.md` and the config, and prints the next step. It runs no tests and calls no LLM. It writes the prompt file for the step when the step needs a role (7.4).

```
$ accord next AUTH-12
task:    T1
phase:   attack
round:   1 of 1
role:    test-attacker
prompt:  .accord/run/AUTH-12/T1-attack-r1.prompt.md
before:  accord attack prepare AUTH-12 T1
after:   accord attack score AUTH-12 T1
```

`--json` prints the same fields as one JSON object. Exit codes:

| Code | Meaning |
|---|---|
| `0` | A step is available |
| `2` | A precondition fails: spec not agreed (including a spec set back to draft mid-run, 4.4), budget fails, or config error. `--json` gives the cause in `reason` (`spec_draft`, `budget`, `config`) |
| `3` | No runnable task: every task that is not done is blocked, or depends on a blocked task |
| `4` | All tasks done and the report is ready |
| `5` | Environment fault: `baseline` failed, or the test command cannot run. No attempt is charged to the task |

The state machine, evaluated for the first task that is not done, has no open blocked entry, and has all its `after:` tasks done:

| Git state for the task | Next step |
|---|---|
| No red commit; no baseline result for the current tree | `baseline`: `accord check baseline` runs the full suite (through the cache, so it is free when the tree has not changed) |
| Baseline passes; no red commit | `red`: role `test-writer` |
| Red commit; fewer attack rounds than required, and the last round found survivors (or no round yet) | `attack`: `accord attack prepare`, role `test-attacker`, `accord attack score`; if survivors, role `test-writer`; then `accord attack commit` |
| Attack rounds complete; no green commit | `green`: role `implementer` |
| Green commit; checks for it not yet recorded as passing | `check`: `accord check red-green,ac-trace,scope --commit HEAD` |
| Green passing; fewer mutate rounds than required, and the last round found survivors (or no round yet) | `mutate`: `accord mutate run`; if survivors, role `test-writer`; then `accord mutate verify` and `accord mutate commit` |
| All tasks done; refactor enabled and no refactor commit | `refactor`: role `implementer` with the refactor brief |
| Refactor done or off; no `Accord-Phase: review` commit | `review`: roles `reviewer-code`, `reviewer-security`, `judge`, in parallel (7.5) |
| Review commit present | `report`: `accord report <ID>`, exit `4` |

A passing check result is stored in `git notes --ref=accord` under the commit's tree hash, so "checks recorded as passing" is also read from git.

**Done check.** `accord next` also writes the step it printed to `.accord/run/<ID>/current-step.json`. This is scratch, not state: it only remembers which step a session was given. `accord next --done-check` compares it with git and exits `0` when the step's evidence exists (its commit, with the right phase, task and round) or the role reported `blocked` in `outcome.md`. Otherwise it exits `2` and writes the missing evidence to stderr. A stop shim (7.7) calls it, so an agent cannot end a step on its own claim that it is done.

### 7.3 Round commands

The rounds are mechanical, so they are CLI commands. The driver, a harness or a human runs the same commands, and the evidence in git is the same.

**Attack round:**

The attack round hardens the tests against the spec before any implementation exists. It is the only step that catches tests and code agreeing on the same wrong reading of the spec, and behaviour that the tests never pin down. Mutation cannot catch these, because it changes only code that exists.

Cost: one attacker call and `attack_variants` test runs per round, plus one test-writer call when there are survivors. The attacker writes each wrong implementation in full, so the cost grows with task size. `plan-budget` keeps tasks small, and `attack_variants` limits N.

1. `accord attack prepare <ID> <task>` creates a scratch worktree from the current commit under `.accord/run/<ID>/scratch/` and a folder for the variants.
2. The `test-attacker` role gets the task's ACs and the tests. It writes `attack_variants` wrong implementations, one per variant folder, each with a short description. Each one is a plausible but incorrect reading of the ACs.
3. `accord attack score <ID> <task>` applies each variant alone and runs the task's tests inside the sandbox (7.10), whatever mode Accord runs in. Variant code is written by an LLM, so it is untrusted: it runs with no network, no secrets in the environment, and write access only to the scratch worktree. `accord mutate`, `attack commit` and `--replay` in CI use the same sandbox. A variant that passes all tests is a survivor. It writes the round log `docs/dev/<ID>/attack/<task>-r<n>.md`: each variant's description, its patch, and its result.
4. If there are survivors, the `test-writer` role gets them and adds tests that reject them.
5. `accord attack commit <ID> <task>` runs the variants again against the new tests. Every survivor must now fail. It deletes the scratch worktree and commits the round log and any new tests, with `Accord-Phase: attack`, `Accord-Round` and `Accord-Survivors`. The variant patches are kept only as text in the round log. No attacker code reaches the source tree.

**Mutate round:**

The mutate round is the second layer. It runs after green and catches weak assertions on the lines the implementer wrote, which the attacker cannot see.

1. `accord mutate run <ID> <task>` runs the mutation tool on the lines that the task's green commit changed, and writes the round log `docs/dev/<ID>/mutate/<task>-r<n>.md` with the survivors (file, line, mutation).
2. If there are survivors, the `test-writer` role adds tests that kill them. It must not change existing tests or production code.
3. `accord mutate verify <ID> <task>` checks each new test: it passes at the working tree, and it fails with its mutant applied.
4. `accord mutate commit <ID> <task>` commits the round log and the new tests, with `Accord-Phase: mutate`, `Accord-Round` and `Accord-Survivors`. The body lists the killed mutants under `Killed implementations:`.
5. Survivors left after the last round go to report section 3. Each one needs a test in a later commit or an `Accord-Accept-Mutant` trailer before CI passes.

Both rounds end on a count of survivors. There is no reviewer verdict to agree with.

### 7.4 Prompt assembly and outcome

`accord next` writes the prompt file for a role step in this order, so the stable part comes first and the prompt cache gets hits:
1. The role's `SKILL.md` body, then the fixed rules for the phase (below).
2. The work item ID and the task ID.
3. The task's ACs and the spec's constraints, copied from `spec.md` by `spec.ts`. Not the whole spec.
4. The task's `paths:`, and the paths to `spec.md` and `plan.md` in case the role needs more.
5. Phase input: survivors (attack and mutate) or feedback from a failed check.

Fixed rules that Accord adds for the green and refactor phases, whatever the `SKILL.md` says:
- If the spec and the tests conflict, or a test cannot pass without special-casing it, stop and write `status: blocked` with the conflict. This is a correct result, not a failure. (ImpossibleBench: an explicit option to flag for a human cut cheating sharply.)
- Do not change, skip or work around tests. Do not branch on the test environment or on test names.
- Search for an existing implementation before you add a new one. Do not leave placeholder code.

In interactive mode, the engineer passes the prompt file to the tool, or tells the agent to run `accord next` and read it.

The role writes `.accord/run/<ID>/outcome.md` before it exits:

```markdown
status: done            # done | blocked
question: <only when blocked>
```

When a role reports `blocked`, `accord block <ID> --task <task> --from outcome` adds a `B-<n>` entry to `plan.md` and commits it with `Accord-Phase: plan`.

### 7.5 Review step

Reviewers and the judge run once per work item, after all tasks. They run in parallel, they are read-only, and their findings are advisory. They never cause a retry loop.

| Role | Reads | Writes |
|---|---|---|
| `reviewer-code` | Diffs in the "Look here" list | Findings in `docs/dev/<ID>/review/code.md` |
| `reviewer-security` | Diffs in the "Look here" list, plus changes to `scope.sensitive` | Findings in `docs/dev/<ID>/review/security.md` |
| `judge` | `spec.md` and report sections 1, 2 and 7 only. Never source code | Per-AC verdict in `docs/dev/<ID>/review/judge.md` |

`accord review commit <ID>` commits the three files with `Accord-Phase: review`. The outputs are in git, so `accord next` gives the same answer on a fresh clone and in CI (D-10). A reviewer that fails or times out writes a file that says so; the review step does not retry. The report copies the findings into section 8. A human decides what to do with them.

**Personal data and secrets in evidence.** Round logs, review files and `evidence/` transcripts are committed. Prompts copy the spec, and transcripts can hold command output. Before it commits these files, `accord` runs the secret patterns from `languages/common.yml` over them and fails on a match. Specs and evidence must not contain real personal or health data: use synthetic fixtures. In work repos, treat `docs/dev/` with the same access and retention rules as the source code.

### 7.6 Driver: `accord drive <ID>` (optional)

The driver runs the steps from `accord next` unattended. It holds no process rules. It adds only what an unattended run needs: starting processes, the sandbox, read-only test files, timeouts, one retry, and the halt entry.

Preconditions:
- `accord next` exits `0` (spec agreed, budgets pass, no open blocked entry).
- The main working tree is clean.

Setup:
1. Create or reuse the worktree `.worktrees/<ID>` on branch `<ID>`. Disable pushing in the worktree: `git config --worktree remote.pushurl no_push`.
2. If the worktree has uncommitted changes (a phase was killed), move them to `.accord/run/<ID>/aborted-<timestamp>.patch`, reset the worktree to `HEAD`, and restart that step. Nothing is lost, and nothing half-done is committed.
3. Choose the sandbox level (7.10) and wrap every role command with it.

Loop:

```
loop:
  step = accord next <ID> --json
  exit 4 → stop with code 0 (done); exit 3 → stop with code 3 (no runnable task); exit 5 → stop with code 5 (environment fault)
  exit 2 → stop with code 2 and print the reason; reason spec_draft means a human must agree the spec again
  item time limit reached → stop with code 6 after the current step
  run step.before, if any                      # e.g. accord attack prepare
  if step.role:
    lock test files when step.phase is green or refactor
    run the role's runner with step.prompt     # cli transport, sandbox, phase timeout
    unlock test files
  run step.after, if any                       # e.g. accord attack score / commit
  run the checks for the step (4.0)
  environment fault (runner or test command exits with a code in drive.env_fault_exit_codes,
    or the runner binary is missing): stop with code 5; no attempt is charged
  on check failure: run the step once more with the check output as feedback (one retry only)
  on second failure, blocked outcome, scope violation, cheat failure or task timeout:
    accord block; continue the loop (next skips the blocked task and its dependants)
```

One task, end to end:

```mermaid
sequenceDiagram
  autonumber
  participant D as driver or engineer
  participant N as accord next
  participant W as test-writer
  participant A as test-attacker
  participant I as implementer
  participant R as accord attack / mutate
  participant G as git and hooks
  D->>N: next
  N-->>D: red, test-writer, prompt
  D->>W: prompt
  W->>G: commit red: tests and stubs
  D->>N: next
  N-->>D: attack round 1
  D->>R: attack prepare
  D->>A: prompt (scratch worktree)
  D->>R: attack score
  alt survivors
    D->>W: survivors
  end
  D->>R: attack commit (log and tests)
  R->>G: commit attack, Accord-Survivors
  D->>N: next
  N-->>D: green, implementer
  D->>I: prompt (test files locked)
  I->>G: commit green
  G->>G: commit-msg: rounds present, no test edits
  D->>N: next
  N-->>D: check
  D->>G: red-green, ac-trace, scope (cached tests)
  D->>N: next
  N-->>D: mutate round 1
  D->>R: mutate run
  alt survivors
    D->>W: surviving mutants
    D->>R: mutate verify
  end
  D->>R: mutate commit
  R->>G: commit mutate, Accord-Survivors
```

Timeouts:

| Limit | Default | On expiry |
|---|---|---|
| `drive.phase_timeout_minutes` | 10 | Stop the role; count as a failed attempt (one retry, then halt) |
| `drive.task_timeout_minutes` | 30 | Block the task; continue with the next runnable task |
| `drive.item_timeout_minutes` | 150 | Halt after the current step; exit code 6 |

Cost is recorded where known, but it is not a halt condition (D-7).

Block and defer: `accord block` saves any uncommitted changes of the step to `.accord/run/<ID>/aborted-<timestamp>.patch`, resets the worktree to `HEAD`, and commits a `B-<n>` entry in `plan.md` with the task, the reason, the question and links to the logs. Commits that the task already made (for example its red commit) stay. The driver then continues with the next runnable task, so one stuck task does not stop the work item. `baseline` excludes the tests of blocked tasks, so their failing red tests do not count as an environment fault.

Driver exit codes: `0` all tasks done and the report written; `2` a precondition failed (for example, the spec was set back to draft); `3` no runnable task is left; `5` environment fault; `6` the item time limit ran out. The driver maps `accord next` exit `4` to `0`, because a shell or CI step reads non-zero as a failure. It never reverts committed code. To resume, a human answers the open `B-<n>` entries in `plan.md` and runs `accord drive <ID>` again. `accord next` picks up from git.

### 7.7 Runtime guard: `accord guard` (optional)

Some harnesses can run a command before each tool call and block the call. A guard shim uses this to stop bad actions before they happen, in interactive mode as well as under the driver.

```
accord guard [--id <ID>] < tool-call.json
```

Input, normalised by the shim:

```json
{ "tool": "edit", "path": "test/auth/refresh.test.ts" }
{ "tool": "bash", "command": "npm install left-pad" }
```

1. `accord guard` asks `accord next` for the current phase and role. There is no separate state.
2. It checks the call against the role's profile (section 3): edit paths, allowed commands, network.
3. It exits `0` to allow. To deny, it exits `2` and writes the reason to stderr, so the harness can show it to the agent.

Shims (each a few lines, in `shims/`):

| Harness | Hook point |
|---|---|
| Claude Code | `PreToolUse` hook |
| pi | extension `tool_call` handler |
| OpenCode | plugin hook before tool execution |

A second kind of shim calls `accord next --done-check` (7.2) when the agent tries to end its turn. In Claude Code this is a `Stop` hook: exit `2` keeps the agent working and shows it the missing evidence. Claude Code caps repeated blocks (eight by default), so a stuck agent still stops. Use the equivalent hook in pi and OpenCode where one exists (13).

If Probity is adopted (13), its command rules call `accord guard` and `accord next --done-check`, and these shims are not needed.

The guard makes violations rare and quick to fix. It is not the guarantee: the git boundary is. A harness with no shim still works, and the report records that no guard was active.

### 7.8 Status and metrics

`accord status <ID>` prints the current state from `git log` and `.accord/run/<ID>/`: tasks done and left, the next step, the elapsed time of the current step when the driver runs, the last check result, and any open blocked entries. It needs no state file.

The driver prints one line per step to stdout: task, phase, result, elapsed time.

Metrics are written to `git notes --ref=accord-metrics` on the last commit of a driver run, or by `accord report` in interactive mode. They record time per phase, overhead, retries, halts and reasons, survivors per attack and mutate round, the mutation score, the mode, the sandbox level, and the cost where known. `accord metrics` combines these across work items and compares them with the performance targets. Use the survivor counts to tune the rounds per repo: if attack rounds rarely find survivors, lower `rounds.attack`; if mutants often survive after attack rounds, the attacker prompt or model is weak.

### 7.9 Roles: install forms and permission profiles

`roles/<role>/SKILL.md` is the only source of a role's instructions. `accord roles install` installs it in one of two forms:

| Form | Command | Use |
|---|---|---|
| Skill | `accord roles install --as skills --target <dir>` | The driver (each phase is already a new process); tools with no agent support; roles that need the main conversation |
| Agent | `accord roles install --as agents --tool claude\|opencode\|pi` | Interactive use, where a role needs its own context, model and tool limits |

A generated agent file has frontmatter built from the role's `model` and `profile` in `.accord/config.yml`, and a body that includes the `SKILL.md` text. Generated files are never edited by hand. Run the command again after a change to the roles or the config.

Recommended interactive form per role:

| Role | Form | Why |
|---|---|---|
| `brief-writer`, `spec-writer`, `planner` | Skill | They need the conversation with the human in the main session |
| `test-writer`, `implementer` | Agent | Fresh context per phase; tool limits block test edits |
| `test-attacker`, `judge` | Agent (required) | Independence and a different model are the point |
| `reviewer-code`, `reviewer-security` | Agent | Read-only; run in parallel |

A tool with no agent support falls back to skills, and the report shows a warning for the attacker and judge.

Each tool's adapter (`src/adapters/`) turns a profile into:
- the agent frontmatter for `--as agents` (tools and model)
- runner flags for the driver: for Claude Code, `--allowedTools` and `--disallowedTools`
- the shim configuration for `accord guard`

At both sandbox levels, `network: false` is a request to the tool. Nothing enforces it until the container level exists (section 13). The report shows which applied.

### 7.10 Sandbox levels (driver)

Every level uses the same interface: `wrap(command, worktree) → command`. A new level is a new wrapper. Nothing else in the driver changes.

| Level | Adds | Risk that remains |
|---|---|---|
| A `worktree` (default) | Own worktree and branch; push disabled; runner permission flags; abort if the main repo changes | Agent can read the home directory and env secrets; network is open |
| B `env` | `env -i` with `sandbox.env_allow`; `HOME` is `.accord/run/<ID>/home` with read-only copies of `sandbox.copy_home` | Absolute paths into the real home are readable; network is open |

Rules:
- The default is A. Unattended runs at A print: `sandbox=worktree: agent can read your home and network`.
- `sandbox.min` sets a minimum per repo. Work repos set `min: env`.
- Medium and large tasks that touch `scope.sensitive` paths need level B.
- A spec with a `source:` field in its frontmatter (a tracker ticket or other external text) needs level B. `drive` refuses a lower level. Untrusted text reaches the prompts through the spec, so the trust boundary is the human spec gate. The sandbox limits the damage when a role follows instructions hidden in that text.
- **Test runs of untrusted code.** Attack variants are LLM-written code, so `attack score`, `attack commit`, `mutate` and CI `--replay` always run tests at least at level B, with an empty `env_allow` (no API keys, because tests need none). Where the OS supports it, they also run with no network (`unshare -n` on Linux, `sandbox-exec` on macOS). Otherwise the report records that the network was open.
- No level has push credentials. A human pushes after reading the verify report.
- The verify report records the level used.

Move from A to B before the first fully unattended run.

Container and remote levels are deferred to a separate design (section 13). They add only a new wrapper.

## 8. Interactive use (no driver)

A human with any tool follows the same state machine:
1. Use the `brief-writer` and `spec-writer` skills in a conversation. Set `status: agreed`.
2. Run `accord next <ID>`. It prints the step, the role and the prompt file.
3. Give the prompt to the named role (a generated agent where the tool supports it, 7.9). Run the `before` and `after` commands it lists. Commit with `accord commit` for red, green and refactor; the round commands commit attack and mutate rounds.
4. Repeat from step 2 until `accord next` exits `4`. Then run `accord report <ID>` and read it before the PR.

An agent can also drive itself: `AGENTS.md` tells it to run `accord next` and follow the output. Optionally, install a guard shim (7.7) so that the tool refuses out-of-profile actions at once, and a stop shim so that the agent cannot end a step that left no evidence.

The git hooks enforce the rules in every case. The result in git is the same as with the driver.

## 9. CI

`ci/github-action.yml`:

```yaml
- run: git fetch origin 'refs/notes/accord-ci:refs/notes/accord-ci'   # results written by earlier CI jobs only (4.1)
- run: npx accord check all --range origin/${{ github.base_ref }}..HEAD --replay --json > accord.jsonl
- run: npx accord report --range origin/${{ github.base_ref }}..HEAD
- uses: actions/upload-artifact@v4
  with: { name: accord, path: "docs/dev/*/verify-report.md" }
```

The job fails on any check failure, including `mutation` and `rounds`. The report goes to the job summary and is posted as a PR comment. After the checks, the job pushes its own results to `refs/notes/accord-ci`. Branch protection lets only the CI identity push that ref.

## 10. Reuse from Accord v1

| v1 | v2 |
|---|---|
| `brief` skill | `roles/brief-writer` |
| `phase-spec`, `phase-plan` | `roles/spec-writer`, `roles/planner`, with the JSON contracts removed |
| `phase-test` | `roles/test-writer` |
| `review-test` | `roles/test-attacker` and the round commands. Both rounds exit on survivor counts. No LLM verdict loop |
| `phase-code` | `roles/implementer` |
| `review-code`, `review-security` | `roles/reviewer-code`, `roles/reviewer-security`: once per work item, advisory |
| `review-design`, `review-spec` | Optional reviewers at the spec gate |
| `phase-verify-task` | Removed: replaced by the checks |
| Orchestrator and routing | `accord next`: a deterministic state machine over git |
| Git and worktree helpers in `pi-git` | `src/git.ts`, `drive` worktree setup |
| Pi guardrail extension | `shims/pi-guard.ts` calling `accord guard` |
| `session-retro` | Reads `accord metrics` |
| `.tasks/` JSON, checkpoints, `dev_*` tools | Removed: replaced by `plan.md`, git, `accord next` and `accord status` |

### 10.1 Cutover from v1

v2 is a new package, `packages/accord-v2` in this monorepo, published as `accord` on npm with no Bun or Pi dependency. It does not import `accord-core`. The parts it reuses (section 10) are copied and simplified, not shared, so v1 keeps working without change.

| Stage | v1 | v2 | Gate to the next stage |
|---|---|---|---|
| 1. Build (section 11, steps 1 to 6) | In use for all work | Fixture repos only | Steps 1 to 6 pass their own tests |
| 2. Trial (step 7) | In use | One real medium task, interactive, in two tools | The go/no-go criteria in section 11 |
| 3. Side by side (steps 8 to 12) | Finishes work items already in `.tasks/` | All new work items | No v1 work item is still open, and v2 has finished 5 work items |
| 4. Remove v1 (point of no return) | `pi-accord`, `accord-cli`, `accord-mcp` and the orchestrator are deleted | Only harness | A human decision, recorded in section 12 |

- The two versions use different directories (`.tasks/` and `docs/dev/` for v1, `.accord/` and `docs/dev/<ID>/` for v2) and different commands (`/dev` and `accord`). One work item uses only one of them. v2 refuses an ID that has a `.tasks/<ID>.json` file.
- Do not move a v1 work item to v2 while it is in progress. Finish it in v1, or start again in v2 from its `brief.md`.
- Rollback before stage 4: stop using v2. Its files are additive. Rollback after stage 4: restore the v1 packages from the last tag before deletion (`v1-final`). Make this tag before deletion.

## 11. Build order

1. Write `templates/` and the parsers (`spec.ts`, `plan.ts`, `junit.ts`), with fixture tests.
2. Add `accord commit`, the `commit-msg` hook and `test-guard` (test-file block and the trailer rule, 2.4).
3. Add `testrun.ts` (the cache), then `ac-trace`, `red-green` (current commit only, with the `languages/typescript.yml` patterns), `spec-budget`, `plan-budget`, `scope`, `baseline` and `cheat`.
4. Add `accord next` (with prompt assembly), `accord status` and `accord report`.
5. Port roles: `test-writer`, `test-attacker` and `implementer` first. Add `accord roles install --as skills` and `--as agents --tool claude`.
6. Add the round commands (`accord attack`, `accord mutate` with StrykerJS), the `rounds` check with `Accord-Reject-Survivor`, and the test-run sandbox for untrusted code (7.10). The test-run sandbox comes before the driver's level B, because the trial runs attack variants.
7. Trial the process interactively on one real medium task in two tools, for example Claude Code and OpenCode, following `accord next`.
8. Add the test ratchet (JUnit presence and status, added-lines-only rule, mutation ratchet), `red-green` and `rounds --replay` over a range, then CI.
9. Evaluate Probity as the guard layer (13). Then add `accord guard`, `accord next --done-check`, and the Claude Code `PreToolUse` and `Stop` shims (or Probity rules that call them).
10. Add `drive`: a loop over `accord next` with the cli transport, timeouts, `accord block`, sandbox level A and Claude runner flags. Until a second runner is set up, the attacker uses a different Claude model. Measure it against the performance targets on the trial task before going on.
11. Add `flake`, the per-item refactor and review step, sandbox level B and `accord metrics`.
12. Add OpenCode and pi: generated agents, guard shims and runner templates, so the attacker can use a different vendor.

Each step can be used without the next. After step 4, the process works interactively with checks, a next-step guide and a report. The driver comes last because nothing depends on it.

**Go/no-go after the trial (step 7).** Continue to step 8 only if all of these are true on the trial task:
- Every AC has a test that failed at red and passed at green, and `accord report` shows no unexplained "Look here" item.
- The attack and mutate rounds found at least one real gap that the red tests missed. If they found none, test the rounds on a second task before you decide.
- The hooks rejected no correct commit, and the time per phase was within 1.5 times the budget in "Performance targets".
- The engineer who ran the trial rates the process as no slower than v1 for the same task.

If any of them is false, record the cause in section 13 and change the design before step 8.

## 12. Decisions

| # | Question | Decision | Section |
|---|---|---|---|
| D-1 | How to detect weakened tests when most runners do not report assertion counts | Test ratchet from JUnit (no deleted or newly skipped tests), an added-lines-only rule for completed tasks' test files, and a mutation ratchet on all tiers. No source parsing. Weakening only through a spec change that a human agrees again | 4.4 |
| D-2 | How to tell an assertion failure from a compile or import error at red | Red commits include stubs. Every added test must appear in JUnit and fail. Per-language `broken` patterns fail the check; `not_implemented` patterns are valid red | 4.2, 4.5 |
| D-3 | How to trace parent ACs across the slices of a large feature | Deferred. `parent:` and `delivers:` are reserved now | 2.2.1, 13 |
| D-4 | Sandbox and credentials for unattended runs | Levels A and B behind one wrapper interface. Start at A; work repos set a minimum of B; sensitive medium and large tasks need B; no push credentials at any level. Container and remote are deferred | 7.10 |
| D-5 | Consistent tool limits across Claude Code, OpenCode and pi | One permission profile per role. Adapters turn it into agent frontmatter, runner flags and guard shim configuration. The git boundary is the guarantee | 3, 7.7, 7.9 |
| D-6 | Mutation tool and thresholds | Tool is set in config. Accord reads `mutation-testing-report-schema` JSON; other formats use `mutation.convert`. Main gate on all tiers: no new surviving mutants on changed lines, unless accepted with `Accord-Accept-Mutant: <id> <reason>` (goes to "Look here"). Secondary gate: score of 70% (medium) or 80% (large) on changed files. Timeouts count as killed. TS/JS with StrykerJS first | 3, 4, 7.3 |
| D-7 | Cost data from runners | Only time limits are enforced. Usage and cost are recorded whenever a runner exposes them, through optional `usage:` extractors in config. Otherwise the report shows `unknown`. Cost is never a halt condition for now | 3, 7.6, 7.8 |
| D-8 | Runner image for the container level | Deferred with the container level | 13 |
| D-9 | How to harden tests without an LLM verdict loop | Two layers, both with an objective exit (survivor count). Attack before green: wrong implementations from the spec, on by default (small 0, medium 1, sensitive medium 2, large 2). Mutate after green: deterministic mutants on changed lines, each new test proven against its mutant. No per-task LLM opinion review. Tune rounds from metrics | 7.3, 7.8 |
| D-10 | Where progress state lives | In git only. A task is done when it has a passing green commit and the required round commits. No checkboxes, no state file, no tick commits | 2.3, 7.2 |
| D-11 | How to keep checks fast | The `commit-msg` hook, `accord next` and `accord guard` never run tests. One test run per tree and selection, cached in git notes and shared by every caller. Mutation runs in the mutate round and CI only | 4.0, 4.1, 5 |
| D-12 | How to stop work items growing too large | `plan-budget` limits tasks per tier (medium 8). A larger item is large tier and is split into slices | 4 |
| D-13 | When reviewers and the judge run | Once per work item, in parallel, read-only, advisory, on the "Look here" list. Never in a retry loop | 7.5 |
| D-14 | Is Accord an orchestrator or a verifier | Verifier and navigator. Rules live in `accord check` (enforced at the git boundary) and the state machine lives in `accord next`. The guard and the driver are optional and hold no rules; removing them must not let a bad change merge | 7.1 |
| D-15 | How the driver calls a tool | The cli transport only (`claude -p`, `opencode run`, `pi -p`). The driver is thin enough that richer transports add little. ACP and SDK transports are deferred until metrics show a need | 3, 7.6, 13 |
| D-16 | Skills or agents for roles | `SKILL.md` is the single source. `accord roles install` installs it as a skill or generates an agent file per tool. Interactive use prefers agents for roles that need isolation or a different model (attacker, judge) | 7.9 |
| D-17 | How to prove that a required step ran | Every step leaves a commit. Attack and mutate rounds commit their logs even with zero survivors, with `Accord-Round` and `Accord-Survivors` trailers. `rounds` checks the counts; `--replay` re-runs the recorded attack variants in CI | 4.6, 7.3 |
| D-18 | How to catch test gaming that read-only tests miss | `cheat` check on the production diff: fail on test imports, AC IDs or test names in production code, and test-environment branches; flag new equality and serialisation overrides. Implementer prompt states that `blocked` is a correct result when spec and tests conflict. One feedback retry only | 4.7, 7.4, 7.6 |
| D-19 | How to stop an agent claiming done without evidence | `accord next --done-check`, called from a stop hook. Completion is read from git, never from the agent's message | 7.2, 7.7 |
| D-20 | What happens when one task is stuck | Block and defer: the task and its dependants (`after:` or overlapping paths) wait for a human; the driver continues with the other tasks | 2.3, 7.6 |
| D-21 | How to tell a broken environment from a bad task | `baseline` runs the full suite before each task. A failure, or a test or runner command that cannot run, stops the run with code 5 and does not charge an attempt | 4, 7.2, 7.6 |
| D-22 | Commits with no trailer on a work-item branch | Rejected when they touch tests or task paths. CI checks every commit in the range | 2.4, 4.3, 5 |
| D-23 | Can CI trust cached test results | No. CI reuses only results that CI wrote, in `refs/notes/accord-ci`. The cache key includes an environment fingerprint. Notes merge with `cat_sort_uniq` | 4.1, 9 |
| D-24 | Which ratchet rules the hook runs | Diff rules always; JUnit rules only on a cache hit. `pre-push` and CI run all rules | 4.0, 4.4 |
| D-25 | Survivors that should not be killed | `Accord-Reject-Survivor`: `invalid` attack variants block the task as a spec ambiguity; `equivalent` mutants are accepted with a reason. At most 2 per round | 4.6 |
| D-26 | Ratchet scope and history | All tests in JUnit, by path and name. Merge or rebase merges only. Later work items change earlier tests through a spec commit with `## Supersedes` | 2.4, 4.4 |
| D-27 | Where untrusted code runs | Attack variants, mutants and replays always run in the sandbox with no secrets. Specs from external sources need level B | 7.3, 7.10 |
| D-28 | Coexistence with v1 | v2 is a separate package. v1 finishes its open work items. v1 is deleted only after a recorded decision, from a `v1-final` tag | 10.1 |

## 13. Open questions and deferred work

Each open question must be answered before the build step in brackets. The owner is the author of this design, unless the trial assigns it to someone else. An answer goes into section 12 as a new decision.

Open questions:
- [step 5] Check the pre-tool hook of each harness for `accord guard`: the payload, and how a deny is shown to the agent (Claude Code `PreToolUse`, pi `tool_call`, OpenCode plugin hooks).
- [step 5] Check the agent file format and subagent support in each tool for `--as agents`, including Cursor.
- [step 9] Check whether `opencode run` exposes usage, so it can get a `usage:` extractor.
- [step 6] Check that StrykerJS line-range `--mutate` and incremental mode are fast enough for the mutate round on one task. If not, use incremental mode with a per-work-item baseline.
- [step 1] Confirm Node 20 and npm as the runtime for `packages/accord-v2` (10.1). The current Accord monorepo uses Bun. Node is the wider target for consumer repos.
- [step 8] Choose the default `plan_tasks` limit from trial data. Replace the time and cost estimates in "Performance targets" with trial measurements.
- [step 5] Evaluate Probity as the runtime guard layer: can its rules call `accord guard` and `accord next --done-check` as commands, and does it cover pi and OpenCode? If yes, use it and drop our shims.
- [step 5] Check the stop-hook equivalents in pi and OpenCode for `--done-check`.
- [step 8] Measure the false-positive rate of `cheat` on the trial task and on existing repos before making the flag rules fail.
- [step 8] Measure the `Accord-Reject-Survivor` rate on the trial task. Change the limit of 2 per round if it is wrong.
- [step 3] Check that `git notes merge -s cat_sort_uniq` gives a correct union for the note format.
- [step 8] Check that the ratchet's formatter comparison (4.4) is fast enough for the 2-second hook target.
- [step 12] Consider reading Spec Kit (`spec.md`, `tasks.md`) and Kiro (`requirements.md`, `tasks.md`) formats, so that Accord can verify repos that already use those tools.

Deferred:
- ACP and SDK transports for the driver (D-15). Revisit if the metrics show that the cli transport costs time, or if enforced permissions are needed for a harness with no guard shim. Check first: Claude support through its ACP adapter, usage reporting in ACP, and pi support (`pi --mode rpc` or the pi SDK as the fallback).
- Parent-spec tracing for large features: `Slices` section, generated parent-to-slice table, parent end-to-end tests and the `ac-trace --id <parent-ID>` rules.
- Assertion counting with tree-sitter, if the JUnit and mutation ratchet misses real cases.
- Sandbox level C (`container`: worktree mount, egress allowlist proxy, runner image from `.devcontainer/` or a generated `Dockerfile.accord`) and level D (`remote`). Each is one new `wrap()` implementation.
- Parallel runs of independent slices, which need level C or D.
