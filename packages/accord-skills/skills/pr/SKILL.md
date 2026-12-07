---
name: pr
description: Push the current branch and open a PR, or update the existing PR if one is already open. Use when the user asks to push, open a PR, update a PR, or ship their changes.
---

# PR

Push current branch and open or update a pull request.

## Invocation

PR flow uses accord tools, run through the `accord-tools` CLI with the shell in the PR's worktree root. Use them instead of ad-hoc `git push` / `gh pr create`: they set upstream, never force-push, and gather context in one call.

| Step | Command |
|------|---------|
| Gather context | `accord-tools run gh_pr_context > <scratch>/ctx.json`, then read `.details` with `jq` |
| Push only (update existing PR) | `accord-tools run gh_pr_submit` |
| Push + create PR | Write the body to `<scratch>/body.md` with your write tool, then `jq -n --arg t '<title>' --rawfile b <scratch>/body.md '{title: $t, body: $b}' \| accord-tools run gh_pr_submit --json-input -` |
| CI state | `accord-tools run gh_ci_context > <scratch>/ci.json` |

- `accord-tools run` prints `{ ok, text, details }`. If `ok` is false, report `text` and stop.
- Single-quote the title (write an embedded `'` as `'\''`). Keep CLI output in files and read it with `jq`; zsh `echo "$VAR"` breaks the JSON.
- `accord-tools describe <tool>` lists a tool's params. If `accord-tools` is not on `PATH`, ask the user to run `bun run install:shim` in the accord repo.

## Process

0. **Gates** (shell in the PR's worktree root; script paths are relative to this `SKILL.md`, call them by absolute path):
   - `../verify/scripts/green.sh check` — exit 1 or 2: run the `verify` skill first.
   - `../verify/scripts/green.sh check review` — exit 1 or 2: run the `review` skill first (it marks on completion). The check also fails when the last review left open **Critical** findings (unless the user accepted them: `mark review --source <local|branch> --critical <N> --accepted '<reason>'`. **Single-quote user text** and write an embedded `'` as `'\''`; never use double quotes, where `$(…)` and backticks run) and when a `local`-source review left commits ahead of `origin/HEAD` unreviewed. Read the message and follow it.
   - Exit 4 (fingerprint failed) or 64 (usage error): stop, show stderr, do not proceed; skip only with the user's explicit approval.
   - Exit 3 (not a git repo): the gate does not apply. Confirm with `git rev-parse --show-toplevel` in the intended directory; if that succeeds the directory is wrong, so fix it instead of skipping.
   - **Skip** a gate only when the user explicitly says so. Record each skip and its reason in the PR body under `## Risks / notes`.
1. Run `gh_pr_context` — gathers existing PR, branch/ticket, commits, diffstat, spec doc, verify report in one call
2. Review response:
   - **ghAuth** false → tell user to run `gh auth login`, stop
   - **existingPr** exists → **Update flow** (step 3a)
   - **existingPr** null → **Create flow** (step 3b)

### 3a. Update flow
- Run `gh_pr_submit` with no title/body (push-only; sets upstream/tracking with `git push --set-upstream origin HEAD`)
- Report: `Pushed to <branch>. PR #<number> updated: <url>`
- Then run the **CI check** (below)

### 3b. Create flow
- Draft **title**: `[TICKET-ID] short imperative summary` (≤70 chars)
  - Single commit → use its subject line
  - Multiple commits → summarise
- Draft **body** using sections below, enriched from spec/verify when available
- Run `gh_pr_submit` with title + body (sets upstream/tracking with `git push --set-upstream origin HEAD`)
- Report new PR URL
- Then run the **CI check** (below)

### CI check (after every submit)

Run `gh_ci_context` once after the push. Report each check as pass, fail or pending, with the failing job names.
- **Fail:** hand off to the `ci-debug` skill. Do not call the PR ready.
- **Pending:** say so. Zero checks registered yet, or no run for the pushed head SHA, also counts as pending (checks usually appear seconds after the push): re-check once after a short wait. Do not claim CI passed. Offer to wait and re-check (the `pr-babysit` skill, when it is installed).
- **Passed:** report it.
Never end the turn without reporting the CI state.

## PR Body Structure

```markdown
## Summary
<1-2 sentences: problem + solution. Use spec problem statement if available.>
- <what changed — bullets>

## Acceptance criteria
<If spec has ACs, copy as checklist:>
- [ ] AC-1 [MUST]: <criterion>
<If no spec: omit section>

## Test plan
<Commands to verify. From spec if available.>

## Verification evidence
Verify gate: <green at tree <hash> | skipped — reason>
Review gate: <reviewed at tree <hash>, <n> critical / <n> warning open | skipped — reason>
<If verify report: extract verdict, check results, AC table from report content.>
<If no report:>
⚠️ No verification report — run `/dev finish <ID>` before merging.

## Risks / notes
<From spec risks section + verify report gaps. Omit if nothing to note.>

<the harness's attribution line, if it gives one (for example `🤖 Generated with pi.dev`)>
```

## Rules

- Never open or update a PR with a failing verify or review gate without an explicit, recorded skip
- Gate only: no stack, retarget or `Accord:` evidence-section changes here; those belong to ASDLC-1 (`stack-compute`, `trunk-hardening`, `evidence-asset`)
- Never force push
- Never target a branch other than repo default unless user specifies
- Push rejection → stop, tell user to pull/rebase. Do not force push.
