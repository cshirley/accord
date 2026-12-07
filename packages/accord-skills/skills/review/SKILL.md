---
name: review
description: Standalone code review on the current git diff via review-code, review-security, and review-test. No /dev harness, spec, plan, or work item. For quick fixes, ad-hoc changes, or pre-commit checks in any repo.
disable-model-invocation: true
---

# Review

General-purpose diff review using `review-*` subagents. No `/dev` workflow — point at local changes and get a merged findings report.

**Contract:** Task briefs and synthesis match `@clive.shirley/accord-core/review/standalone.js` (`buildStandaloneReviewTasks`, `synthesizeStandaloneReviewReport`). This skill may **overlap** test execution with `review-code` / `review-security` (two subagent waves when `has_test_files`); `accord review` CLI still runs tests before all agents in one parallel batch.

| Surface | Execution |
| --- | --- |
| `/review` (this skill) | `git_review_context` → (optional) tests ∥ code+security subagents → `review-test` subagent → synthesise |
| `accord review` (CLI only) | For terminals/CI — **not** this skill; do not spawn it from an agent review |

## Forbidden

- **Never** run `accord review`, `bun run accord review`, or `bun packages/accord-cli/... review` — that is a separate CLI entry, not the skill.
- **Never** use `accord review --harness <name>` as a shortcut; it nests another harness instead of spawning the reviewers directly.
- **Never** inline the full diff in task strings or shell one-liners that import `accord-core` to spawn agents; use `git_review_tasks` + subagents.

## Invocation

Standalone review uses two accord tools for diff + task briefs, run through the `accord-tools` CLI, and your harness's subagent tool for reviewers — not ad-hoc `git diff`, not **`accord review`**.

| Step | Command |
|------|---------|
| Diff ladder + temp file | `accord-tools run git_review_context --cwd '<checkout>' > <scratch>/ctx.json`, then read `.details` |
| Build `tasks[]` for reviewers | Write the params as JSON to `<scratch>/tasks-in.json`, then `accord-tools run git_review_tasks --json-input - --cwd '<repo_root>' < <scratch>/tasks-in.json`; tasks are in `.details.tasks` |
| Run reviewers | One subagent per task, all tasks of a wave started together: agent = task `agent`, prompt = task `task` unchanged. Wait for every result of a wave before the next step. One wave when no test files; **two** when `has_test_files` (see Step 2) |

- `accord-tools run` prints `{ ok, text, details }`. If `ok` is false, report `text` and stop.
- Keep CLI output in files and read it with `jq`. Do not pass it through `echo "$VAR"`: zsh `echo` expands the `\n` inside the JSON and breaks it.
- `git_review_tasks` params: `diff_path`, `source` (use `details.normalized_source`), `file_list`, `local_layers` when present, and `test_output` in wave 2 only.
- **Do not** paste the full diff into subagent briefs; reviewers read `details.diff_path` from `git_review_context`.
- Reviewers are read-only. Subagents may start in the session directory: when `details.repo_root` is not the session directory, put `Repository root: <repo_root>. Use absolute paths under it.` on the first line of each prompt, then the task text.
- Reviewer agents are `review-code`, `review-security`, `review-test` (installed by `accord-sync --apply` or `bash scripts/install-skills.sh`). If one is unknown, ask the user to install it; do not substitute a general-purpose agent.
- If `accord-tools` is not on `PATH`, ask the user to run `bun run install:shim` in the accord repo.

## When to use

| Use `/review` | Use full ACCORD `/dev` (optional separate install) |
| --- | --- |
| Ad-hoc or pre-commit review of local changes | Specced implement pipeline with work items |
| Infer intent from the diff alone | Spec, plan, AC, and orchestrator enforcement |

## Repo root and worktrees

`git_review_context` resolves **`git rev-parse --show-toplevel`** from the session `cwd` (subdirectory of a repo is fine). Diff, `test_command`, and harness lookup use that path — returned as **`details.repo_root`**.

| Situation | What to do |
| --- | --- |
| Ticket / `.worktrees/...` tree | `git_worktree_resolve` (same as **verify**) → pass the returned **`path`** as `--cwd` to `git_review_context` (see **worktree** skill) |
| Wrong tree reviewed | User edited files in worktree A but agent `cwd` is main checkout → ladder reflects **wrong** repo state. Fix `cwd`, re-run Step 1 |

## Step 1 — Gather review context

Run **`git_review_context`** (no parameters) with `--cwd` set to the intended checkout (see above). It runs the same ladder as `gatherStandaloneReviewDiff`:

1. **Local** — merged `git diff --cached` + `git diff` (staged **and** unstaged vs `HEAD`)
2. **Else branch** — `git diff origin/HEAD...HEAD` (commits on current branch not on `origin/HEAD`)

**First non-empty step wins** — only **one** source per run.

| `details.source` | What was reviewed | Common user intent |
| --- | --- | --- |
| `local` | All uncommitted changes (staged + unstaged) | Pre-commit / “everything I’m editing now” |
| `branch` | Clean index and working tree; branch-only diff | “Everything on my branch vs upstream” |

**Ladder traps (tell the user in synthesis):**

- **Uncommitted changes exist** → **`local`** wins; committed-only branch delta is **not** included until index and working tree are clean (then re-run for `branch`).
- **“Review my last commit”** → with a clean tree, `branch` may include that commit among others since `origin/HEAD`. For one commit only, user should say so or provide a explicit rev range (not built into the ladder).
- **Empty ladder** → tool error or `details.empty`; nothing to review. Suggest `git status` and which layer they want.
- **`origin/HEAD` missing** → branch step fails; fix remote/HEAD or make local changes to review via `local`.

Always state **`Source: <local|branch>`** (from tool text or `details.source`) at the top of the synthesized report.

If git errors or every step is empty, report the tool error and stop.

The tool **always** writes the **full** raw diff to an absolute temp path (`details.diff_path` under `details.temp_dir`). Reviewers read that file — never inline the full diff in subagent briefs.

From `details`:

- `repo_root`, `source`, `source_alias`, `local_layers`, `file_list`, `diff_path`, `temp_dir`, `excerpt` (orchestrator display only)
- `has_test_files`, `test_command` when tests may apply

**Tests (wave 1A):** run `test_command` with **`cwd` = `details.repo_root`**.

**Subagents:** work in **`details.repo_root`** (name it on the first line of the prompt).

When the review finishes (success or failure), delete `details.temp_dir` (e.g. `rm -rf`).

## Step 2 — Launch reviewers

Briefs are standalone (no spec/plan). Reviewers read `diff_path` on disk — never paste the diff into the task string.

Spawn reviewers as in [Invocation](#invocation). Filter `git_review_tasks` output by `agent` name — never spawn `review-test` before test output exists.

### Reviewer effort by diff size

Small diffs do not need the agents' default `xhigh` thinking. Count changed lines (`+`/`-` lines in `diff_path`, excluding `+++`/`---` headers) and files (`file_list`), then pick a level per subagent call:

| Diff | Effort |
| --- | --- |
| ≤ 100 changed lines and ≤ 3 files | `medium` |
| ≤ 500 changed lines | `high` |
| Larger | agent default (omit the override) |

- `review-security` never goes below `high`, and keeps its default when any path touches auth, payment, secrets, crypto or permissions.
- The user can force a level with `effort=<low|medium|high|xhigh|max>` in the args; it overrides the table for every reviewer.
- Claude Code: pass the level as the Agent tool's `effort` parameter (this skill is the explicit instruction that permits it). pi: pass it as the subagent tool's `thinking` parameter. Harnesses with no per-call setting: skip; agents run at their default.
- Say the chosen level in the report footer (`Reviewer effort: medium (42 lines, 2 files)`).

### When `has_test_files` is false

1. Run **`git_review_tasks`** with `diff_path`, `source`, `file_list` (omit `test_output`).
2. Spawn one subagent per task in `details.tasks` (`review-code`, `review-security` only), all together.

### When `has_test_files` is true — wave 1 (parallel)

Run **both** branches; await **both** before wave 2.

**A — Tests (parent shell, `cwd` = `details.repo_root`)**

1. Use `details.test_command` when set (from `AGENTS.md` `test.command` or `package.json` `scripts.test`).
2. If missing, set `{test_output}` to `"(not run)"` and note in synthesis (still run wave 2 so `review-test` can flag the gap).
3. Else run the command; capture stdout/stderr; truncate to the last **64 KiB** if larger (same cap as `truncateStandaloneTestOutput` in accord-core).

**B — Code + security (subagents, in `details.repo_root`)**

1. Run **`git_review_tasks`** with `diff_path`, `source`, `file_list` — **omit** `test_output`.
2. Spawn one subagent per task whose `agent` is `review-code` or `review-security` (drop `review-test` from the tool response), all together.

### When `has_test_files` is true — wave 2

1. Run **`git_review_tasks`** again with the same paths plus `{test_output}` from branch **A**.
2. Spawn one subagent for the task whose `agent` is `review-test`.

Collect return packets from **all** subagent calls for Step 3.

| Agent | Wave |
| --- | --- |
| `review-code` | 1 (or only wave when no test files) |
| `review-security` | 1 (or only wave when no test files) |
| `review-test` | 2 only when `has_test_files` |

Agents resolve by name (`review-code`, `review-security`, `review-test`) from the harness's agent directory (`accord-sync --apply` installs them for each harness). Install without the harness: `bun packages/accord-skills/scripts/install-review-agents.ts --force` (or `bash scripts/install-skills.sh`).

## Step 3 — Synthesise

Parse each agent's return packet: last fenced `json` block in the subagent's final text (same shape as `parseStandaloneReviewAgentResult` in accord-core). On CLI, `parsedReturn` may already be structured. Agents sometimes return the packet as bare JSON with no fence; then use the last top-level JSON object that has a `verdict` or `status` key (the same fallback as `extractReturnPacket`). A subagent call that errors, or a result with no packet either way, is an agent failure. Map each `findings[]` entry to:

- **message** ← `message`, else `issue`, else `summary`
- **file** / **line** when present

Merge by severity across agents. **Security** and **Test Quality** sections repeat findings from those agents for visibility; they are not deduped out of Critical/Warnings/Suggestions.

Mirror `synthesizeStandaloneReviewReport`:

```
## Review

### Critical
<must-fix findings from any agent — bullet: **agent** (severity) `file:line`: message>

### Warnings
<should-fix>

### Suggestions
<nice-to-have>

### Security
<review-security findings, or "No security issues found.">

### Test Quality
<only when review-test ran — findings or "No test issues found.">

### Agent failures
<when any subagent exitCode !== 0 or isError — agent name and error; keep partial findings from others>

---
Simplification opportunities: N
Quality issues: N
Security issues: N
Test quality issues: N
Reviewer effort: <level> (<lines> lines, <files> files)
```

- If `review-test` did not run, **omit** the Test Quality section and set test quality issues to **0**.
- Empty severity sections: `(none)`.
- **Evidence gate.** For Critical and Warning findings, show the failure scenario from `evidence` on an indented line under the bullet (`  Fails when: <inputs/state → wrong output/crash>`). A Critical or Warning with no concrete scenario moves to Suggestions, marked `(unproven)`. A Suggestion with no stated cost in `recommendation` (duplicate logic, extra I/O, harder to read, etc.) is dropped.
- **Finding cap.** Show at most **15** findings across Critical/Warnings/Suggestions (default; the user can pass `max-findings=<n|all>`). When over the cap, drop Suggestions first, then Warnings, lowest-confidence first; **never drop a Critical**. Add `N lower-severity findings omitted (max-findings=all to show).` under the last section. Footer counts still count every finding.
- Footer counts: suggestions → simplification; critical + warning → quality; security/test counts exclude suggestion-severity items from those agents.
- Delete `details.temp_dir` after synthesis.

## After the report — actions and limits

### Severity → what to do

| Severity | Default action |
| --- | --- |
| **Critical** | Block merge/commit until fixed or user explicitly accepts risk; re-run `/review` on the same diff layer after fixes |
| **Warning** | Should fix; user decides before ship |
| **Suggestion** | Optional polish |

Address **Critical** first, then warnings. Agent `findings[]` order is advisory; merged report groups by severity.

**Agent failures** (`exitCode !== 0`, parse errors): treat that agent as incomplete; do not assume “clean” for that dimension. Re-spawn failed agent or narrow scope if user asks.

### Record the review

The mark must describe what was actually reviewed, so capture it in two steps (paths relative to
this skill, same worktree as the diff):

1. **At diff capture (Step 1)**, right after `git_review_context`:
   `../verify/scripts/green.sh fingerprint` (absolute path, shell in the reviewed worktree root). **Write the printed 40- or 64-character hex hash down**: shell variables may not survive between tool calls, and `mark` rejects an empty or blank `--tree`. Edits made while the reviewers run then make the
   mark stale instead of being attested.
2. **After the report**, when **every** reviewer agent completed (no agent failures):

   ```bash
   ../verify/scripts/green.sh mark review --tree <hash from step 1> --source <local|branch> --critical <N>
   ```

   - `--source` is `details.source`. A `local` review covers only uncommitted changes, so
     `check review` fails while the branch has commits ahead of `origin/HEAD`. Re-run on a clean tree
     (`branch`) to cover them.
   - `--source` and `--critical` are both required (`mark review` exits 64 without them). `--critical` is the number of Critical findings **still open**. `check review` fails while it is
     above 0. If the user accepts the risk, add `--accepted '<reason>'` (their words, plus a ticket if
     any). Never add it on your own. **Single-quote user text** and write an embedded `'` as `'\''`; never put it inside double quotes, where `$(…)` and backticks run.

Mark even when Warnings or Suggestions remain: the mark means "reviewed with this outcome", not
"clean". Do not mark when an agent failed. After fixes, run `/review` again to refresh the mark.

### Suggested next steps (do not auto-run)

1. Fix findings → stage if pre-commit → `/review` again (confirm `source` still matches intent).
2. Broader confidence → **verify** skill (`repo_verify` / full `verification_commands`) — `/review` only runs `test_command` when the diff touches test-like paths (`has_test_files`).
3. Ship → **commit** / **pr** skills when user asks.

### What standalone `/review` does **not** cover

No work item, spec, plan, or AC — reviewers infer intent from the diff and briefs from `buildStandaloneReviewTasks` only.

| Missing vs full `/dev` pipeline | Effect |
| --- | --- |
| Spec / plan drift, `reuse_candidates`, deployment compliance | `review-code` harness-only dimensions skipped or reduced |
| `review-test` checks 1/3/7 (AC adversarial, spec test cases) | Not run; standalone `review-test` uses diff + optional test output only |
| `review-spec`, `review-plan`, `review-design`, … | Not spawned — three agents only |

**`review-code` existing-pattern grep** (standalone) is **advisory** — targeted consistency, not a repo-wide audit.

Set expectations in synthesis when the user wanted harness-grade gates: offer **`/dev`** or a scoped re-review after they add spec/plan context.
