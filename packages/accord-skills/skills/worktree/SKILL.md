---
name: worktree
description: Create, list, run commands in, or resolve git worktrees for parallel ticket work. Use when the user mentions worktrees, STEP/CLD branches, or working in .worktrees paths.
---

# Worktree

Two patterns in this environment:

1. **Managed** — `.worktrees/<name>` with branch `wt/<name>`, created by this skill.
2. **Ticket worktrees** — existing trees under `.worktrees/STEP-*` (or similar) created some other way.

## Commands

Plain git, with paths passed as arguments (`git -C`, `bun --cwd`, `make -C`) instead of `cd`. **Single-quote every value you substitute.** `git_worktree_resolve` and `repo_verify` run through the `accord-tools` CLI (output `{ ok, text, details }`; if `ok` is false, report `text` and stop).

| Goal | Command |
|------|---------|
| Create managed worktree | `git -C '<repo>' worktree add '<repo>/.worktrees/<name>' -b 'wt/<name>'` |
| List worktrees | `git -C '<repo>' worktree list --porcelain` |
| Status | `git -C '<worktree>' status --short --branch` |
| Run a command in a tree | Pass the worktree as an argument (`git -C`, `bun --cwd`, `make -C`), or `(cd '<worktree>' && <cmd>)` when the tool has no such flag |
| Push + PR from a tree | `pr` skill, shell in the worktree |
| Remove | Ask the user first. `git -C '<repo>' worktree remove '<worktree>'` (never `--force` without approval) |
| Find any worktree by ticket/path | `accord-tools run git_worktree_resolve --json-input '{"query":"<ticket>"}' --cwd '<repo>'` → `.details.match.path` |
| Run verify in resolved tree | `verify` skill (`repo_verify` with `worktree`) |

## Process

**New parallel task (greenfield):**

1. Create the managed worktree with a short name (e.g. `step-12748`).
2. Install and test with the worktree passed as an argument, or give subagents the worktree path.
3. Open the PR with the `pr` skill when ready.

**Existing ticket worktree:**

1. `git_worktree_resolve` with ticket id.
2. Use the returned `path` for every command, or `repo_verify` with `worktree` — **avoid** long `cd` chains in bash.

## Pin the worktree (do this before the first edit)

Whenever the user names a ticket, branch or worktree, or the cwd is under `.worktrees/`, pin one root
and state it in your next message:

```
Worktree: <absolute path>   Branch: <branch>   Ticket: <id or none>
```

1. Resolve it: `git_worktree_resolve`, or `scripts/wt-guard.sh find '<ticket>'` (path relative to this `SKILL.md`; call it by absolute path). **Single-quote every value you substitute** (ticket ids, paths) and write an embedded `'` as `'\''`; never use double quotes, where `$(…)` and backticks run.
2. Inspect it: `scripts/wt-guard.sh where '<path>'` — shows `kind=linked-worktree|main-checkout` and all sibling worktrees.
3. **Stop and ask** if any of these hold:
   - `kind=main-checkout` while a worktree matching the named ticket or branch exists.
   - More than one worktree matches the query.
   - The user named a worktree and you are not in it.
4. Before each batch of edits, writes or commands that take paths, check them:
   `scripts/wt-guard.sh inside '<pinned-root>' '<path>'...` — exit 1 lists the offenders. Do not edit
   them. Tell the user, and either switch the pin (with their confirmation) or fix the path.
5. Subagent tasks: spawn with your harness's subagent tool and put `Work in <pinned path>. Use absolute paths under it.` on the first line of the prompt.
6. Re-state the pin after context compaction or when switching tickets.

The pin is per task. A second ticket gets its own worktree; never reuse one for another ticket.
Host-neutral: the script needs only `git` and `bash`; `git_worktree_resolve` is optional.

## Rules

- All edits, tests and git commands for a ticket target its pinned worktree. Never fall back to the main checkout without telling the user.
- When `git worktree remove` or `work remove` fails, report the exact error and `git -C '<worktree>' status --short --branch` output. Do not retry blindly or delete the directory by hand.
- Do not delete worktrees without user confirmation if dirty.
- Merge a worktree branch only when the user wants land + cleanup.
- For specced multi-phase delivery with `/dev`, install the full ACCORD package separately; this skill does not require it.
