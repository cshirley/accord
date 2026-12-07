---
name: pr-review
description: Review a GitHub pull request (by number or URL) with the standalone review-code, review-security and review-test agents, sharded for large PRs, and leave the findings as a pending (draft) inline review. Use when the user asks to review a PR. For local or pre-commit changes use the `review` skill instead.
disable-model-invocation: true
---

# PR review

Reviews a **pull request**, not the local tree. Uses the same agents and the same report shape as the `review` skill. It adds three things `review` does not have: an explicit PR base and head, sharding for diffs too big for one reviewer, and a draft inline review on GitHub.

Nothing is posted as a submitted review. The review is left **pending** for the human to read and submit.

## Forbidden

- Never run `accord review` or spawn a nested harness.
- Never submit the review (`event` set) or post comments outside a pending review. The human submits.
- Never inline a diff into a subagent task string. Reviewers read shard files from disk.
- Never run `git reset --hard`, `git clean -fd`, force-push, `git config` or anything else the repo's AGENTS.md forbids. Never use the shared checkout to build in; use a worktree outside the repo.

## Tools

The three accord tools run through the `accord-tools` CLI, from inside the repo that owns the PR. Reviewers run as subagents (Step 2). Use plain `gh` and `git worktree remove` in the shell for the rest.

| Step | Command |
|------|---------|
| `pr_review_context` | `accord-tools run pr_review_context --json-input '{"pr":"<n>"}' > <scratch>/ctx.json`. Read `.details`. |
| `pr_review_report` | Build the params file with `jq` (Step 3), then `accord-tools run pr_review_report --json-input - < <scratch>/report-in.json` |
| `pr_review_post` | Same: params in a file, `accord-tools run pr_review_post --json-input - < <scratch>/post-in.json` |

`accord-tools run` prints `{ ok, text, details }`. If `ok` is false, report `text` and stop. Keep output in files and read it with `jq`; zsh `echo "$VAR"` expands the `\n` inside the JSON and breaks it. `accord-tools describe <tool>` lists every param.

## Step 1: Prepare

Run **`pr_review_context`** with `pr` (number or URL). Optional: `max_shards` (safety cap, default 24), `budget_kb` (default 60), `single_shard_max_files` (default 20), `runs` (1 to 3, default 2), `models` (one per run, up to 3), `lens` (default true), `worktree: false`. A PR is one shard only when it is at most 20 files and 60 KiB; reviewers go less deeply on bigger diffs (a 127 KB PR reviewed whole missed findings that three shards caught), so raise these only for a quick look.

**Runs and models.** Reviewer output varies from run to run, so every task is run twice by default and the results merged by location. On PR 449, one sonnet run found about 49% of the locations that three runs found, and two sonnet runs about 77%. Different models make different mistakes, so a mixed pair does better still: one opus run found more than any sonnet run (30 against about 23 of 62 warning-or-above locations), and opus plus one sonnet run found about 38, against about 33 for two sonnet runs.

- **Default:** `models` is sonnet then opus on `github-copilot` (`claude-sonnet-5.5`, `claude-opus-5.5`) or `anthropic` (`claude-sonnet-5-5`, `claude-opus-5-5`). Model ids are provider-specific. On any other provider the default is the same model twice.
- **Choose:** pass `models` (up to 3, one per run; it sets the run count) or `runs` (the same model repeated). Use a single opus run for a quick look and three runs for a high-stakes PR.
- **Avoid** `gemini-3.8-flash`: it was the slowest and had the lowest yield. `gpt-5.6-sol` finds different things but marks many ordinary bugs critical. The report shows a critical reported by one non-Claude model alone as a warning, and says so.
- **Cost:** opus took about 230 s per task against about 145 s for sonnet, and costs about 1.7 times per token. Each posted comment says how many runs, and which models, reported it, so a finding from one run is visibly lower confidence.

**Lens.** Each brief carries a per-agent lens (STRIDE for `review-security`; doc-versus-code and no finding cap for `review-code`; no-spec checks for `review-test`) and an explicit return shape. `lens: false` gives the bare briefs, for comparison.

Shard count is `ceil(total / budget)`, so every shard stays near `budget_kb` however large the PR; a directory bigger than one budget is split by file (a source keeps its tests). If the cap or one huge file forces a shard over budget, the output says `WARNING: shard(s) N exceed ...`: treat findings there as shallower and say so in the summary.

It reads the PR from its own base (so a stacked PR is reviewed against its parent), creates a detached head worktree beside the repo, splits the diff per file, skips generated files, groups files by directory with tests beside their source, and writes shard files and a manifest. It fails if the shard partition is not exact (every file in exactly one shard, bytes equal), if the PR is not open, or if the worktree path already exists. It never reuses or forces a path.

State the base branch, shard count and skipped files to the user. Stop if it returns an error.

## Step 2: Run the reviewers

`details.tasks` holds one task per shard and agent, each with `agent`, `task`, `cwd` and `shard`.

Run them as **single-agent subagent calls, keeping 4 in flight**: a rolling pool, not batches of 4. When a task finishes, start the next at once, so one slow task never idles the other slots. For each task:

- **Agent:** the task's `agent` (`review-code`, `review-security`, `review-test`, installed by `accord-sync --apply`). If it is unknown, stop and ask the user to install it; do not substitute a general-purpose agent.
- **Model:** the task's `model` when it has one, else the session's own (see below). If your harness takes model aliases, map an id containing `opus` → `opus`, `sonnet` → `sonnet`, `haiku` → `haiku`; a model your harness cannot run → the session's model, noted in the summary.
- **Effort:** size it to the whole PR's changed lines (`additions + deletions`) and file count: ≤ 100 lines and ≤ 3 files → `medium`; ≤ 500 lines → `high`; larger → `high` for `review-test`, agent default for the rest. `review-security` never goes below `high` and keeps its default on auth, payment, secrets, crypto or permission paths. `effort=<level>` in the args overrides for every task. Claude Code: the Agent tool's `effort` parameter (this skill is the explicit instruction that permits it). pi: the subagent tool's `thinking` parameter. No per-call setting: skip. State the level in the summary.
- **Prompt:** first line `Work in <task cwd> (PR head worktree). Use absolute paths under it.`, then the task text unchanged. Subagents may start in the session directory, so the line is required.
- **Harness gotcha:** spawn each task as its own call. A batched parallel mode that returns only a one-line preview per agent (pi `subagent` `tasks[]`) loses the return packet.

Four is a convention, not a measured limit: it keeps machine load modest and stays clear of provider rate limits. Do not raise it without checking.

Record each result as `{ shard, run, agent, exitCode, output }`: `exitCode` 0 and the agent's final text when it returns; `exitCode` 1, empty `output` and the error in `stderr` when the call errors. Append each one to `<scratch>/results.json` (a JSON array) with your write tool as it arrives, so a long run does not depend on holding every packet in context.

The agents' own tier models fail on some providers (on github-copilot with `model_not_supported`; probably because the profile in `subagent.json` uses dashed ids such as `claude-sonnet-5-5` where Copilot lists dotted ones such as `claude-sonnet-5.5`, which has not been tested). So always pass a `model`: the task's, or else the session's own. If a task's model is not available, say so, run that task with the session's model, and note the substitution in the summary.

Collect `{ shard, run, agent, exitCode, output, stderr }` for every task (copy `shard`, `run` and `agent` from the task), including failures.

## Step 3: Report

Run **`pr_review_report`** with `temp_dir` and `results_json` (the collected array as a JSON string, including each result's `run`). `results_json` is a string, so build the params with `jq -n --arg t "<temp_dir>" --rawfile r <scratch>/results.json '{temp_dir: $t, results_json: $r}' > <scratch>/report-in.json`. It merges shards and de-duplicates. Findings at the same `file:line` (from different agents or shards) are merged into one entry at the highest severity, listed under **By location** and posted as one comment. It adds a **Coverage** section: assigned files against each agent's `files_reviewed`, failed agents, and tasks that never ran. A missing `files_reviewed` counts as a gap.

Re-run a shard once if its agent failed or missed files. Treat anything still missed as not reviewed, never as clean.

Optionally run one cross-shard `review-code` task with the manifest and the merged findings, asking only for interactions between shards (callers and callees, shared state, invariants spanning files). Add its findings.

Before showing it, apply two filters to the report and the comments you will post (the agents themselves stay uncapped):

- **Evidence gate.** A critical or warning whose `evidence` has no concrete failure scenario (inputs or state → wrong output or crash) becomes a suggestion marked `(unproven)`. A suggestion whose `recommendation` states no concrete cost (duplicate logic, extra I/O, harder to read, etc.) is dropped.
- **Finding cap.** Post at most **15** comments by default (`max-findings=<n|all>` overrides). Over the cap, drop suggestions first, then warnings reported by fewest runs; **never drop a critical**. Say `N lower-severity findings omitted` in the summary and list them, one line each, in the report shown to the user so they can promote any.

Show the report to the user before posting.

## Step 4: Post a pending review

Only after the user has seen the report and agrees (or asked for a draft review up front).

Run **`pr_review_post`** with `temp_dir` and a `summary` (what was read and not read, the verdict you would suggest, and any coverage gaps). Pass cross-shard findings as `extra_findings_json`. Use `dry_run: true` first if the user wants to see the payload.

The tool puts each finding with a `file:line` that is in the diff into an inline comment on the `RIGHT` side, and the rest into the review body. It creates the review with no `event`, so GitHub keeps it **pending**: only its author sees it. It refuses if the PR is no longer open or its head moved since `pr_review_context` (the line numbers would be wrong), and it fails if GitHub does not answer `PENDING`.

Give the user the URL it returns and tell them to open the PR, choose "Finish your review" and pick the verdict. Never choose it for them. If GitHub refuses because the user already has a pending review on that PR, say so and let them decide.

Tone: state what was read and what was not. Do not claim a clean review for files that were skipped or missed.

## Step 4b: Submit large reviews as batched COMMENT reviews

Use this only when the user asked for **submitted** comment reviews, or when GitHub will not take the pending review in one request. Run `pr_review_post` with `submit: "comment-batches"`. It posts several COMMENT reviews, 20 inline comments each, 30 seconds apart. It is the only mode that submits; the user must have asked for it.

What was measured (PRs 463 and 465 of population-health, 2026-10-22, 68 and 112 comments):

- **Batches of 5, 10, 15 and 20** comments returned 200 in 3 to 6 seconds, every time.
- **Batches of 40 and 52** returned 502 after about 10 seconds, but GitHub had created the review. A blind retry would post it twice. The tool looks for the batch marker in the user's reviews before it reports a failure.
- **The first failures were not about size.** After a burst of attempts GitHub returned "secondary rate limit" even for a 5-comment batch. Four spaced retries did not clear it. Twenty minutes with no request did, and then every batch succeeded. So on a rate limit the tool stops and tells you to wait at least 20 minutes, then call again with `resume_from` set to the number of inline comments already posted. Never loop on retries.
- **Line check.** The tool lists the PR's files from GitHub (`pulls/N/files`) and keeps only comments whose line is in GitHub's own patch. A locally built diff disagreed with GitHub on 12 of 190 lines, and one such line makes GitHub refuse the whole review with 422. Comments it cannot place go into the first review's body. A file with no `patch` (the diff is too large) has no inline comments.

Do not raise `batch_size` above 25. Check each posted batch on GitHub if a run ends with an error.

## Cleanup

When done, success or failure: `git worktree remove <details.worktree>` (read any refusal; never force) and delete `details.temp_dir`.

## Limits

- No spec or plan: reviewers infer intent from the diff, the PR body and the manifest.
- Sharding proves a valid partition and coverage, not that related files were read together. The cross-shard pass reduces that gap; it does not close it.
- `pr_review_context` runs `gh pr view` in the current directory's repository, so run it from inside the repo that owns the PR.
- Review agents are read-only (no `write`): collect each agent's returned text and save it from the caller, do not ask the agent to write a file.
- GitHub can answer `secondary rate limit` after a burst of review requests. Waiting 20 minutes cleared it; retrying did not. See Step 4b.
- Agent failures such as `model_not_supported` look like empty results in parallel mode. Check each result for an error before treating a shard as clean.
- Tests are not run by default. `review-test` then judges the tests by reading them.
