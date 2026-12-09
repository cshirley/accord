---
name: worktree
description: Create, list, run commands in, or resolve git worktrees for parallel ticket work, including one ticket spanning several repos. Use when the user mentions worktrees, STEP/CLD branches, a ticket root, or working in .worktrees or ~/src/.wt paths.
---

# Worktree

Three patterns in this environment:

1. **Ticket root (default for new work)** — `$ACCORD_WT_ROOT/<ticket>/<repo>` (default root `~/src/.wt`), one worktree per repo on the same branch, created by `scripts/wt-new.sh`. Worktrees stay outside every repo, so watchers, test globs and search in the main checkout never see them, and one ticket can span several repos.
2. **Managed in-repo (legacy)** — `<repo>/.worktrees/<name>` with branch `wt/<name>`. Still supported; use it only when the user asks.
3. **Existing ticket worktrees** — trees under `.worktrees/STEP-*` (or similar) created some other way.

`wt-new.sh` also prepares each tree: copies ignored local config from the main checkout (`.env*` and `.envrc`, or the patterns in `<repo>/.worktreeinclude`; regular files only, only when still ignored on the branch, never through a symlinked directory, never overwrites), installs dependencies from the lockfile (bun, pnpm, npm, yarn, uv) when it created a new branch from the default base (an existing branch or `--base` skips install unless `--install` is given, because install runs the ref's lifecycle scripts), and with `--verify '<cmd>'` runs a baseline so later failures are not blamed on the change. The ticket root gets a generated `AGENTS.md` (repos, branch, base SHAs, baseline results) and a `CLAUDE.md` that imports it.

## Commands

Plain git, with paths passed as arguments (`git -C`, `bun --cwd`, `make -C`) instead of `cd`. **Single-quote every value you substitute.** `git_worktree_resolve` and `repo_verify` run through the `accord-tools` CLI (output `{ ok, text, details }`; if `ok` is false, report `text` and stop).

| Goal | Command |
|------|---------|
| Create ticket worktrees | `scripts/wt-new.sh [--base '<ref>'] [--install \| --no-install] [--verify '<cmd>'] '<ticket>' '<branch>' '<repo>'...` (exit 1 a repo failed, 2 baseline failed) |
| List a ticket's worktrees | `scripts/wt-guard.sh ticket '<ticket>'` → `ticket_root=…`, then `repo<TAB>path<TAB>branch` lines |
| Create legacy in-repo worktree | `git -C '<repo>' worktree add '<repo>/.worktrees/<name>' -b 'wt/<name>'` |
| List worktrees | `git -C '<repo>' worktree list --porcelain` |
| Status | `git -C '<worktree>' status --short --branch` |
| Run a command in a tree | Pass the worktree as an argument (`git -C`, `bun --cwd`, `make -C`), or `(cd '<worktree>' && <cmd>)` when the tool has no such flag |
| Push + PR from a tree | `pr` skill, shell in the worktree |
| Remove | Ask the user first. `git -C '<repo>' worktree remove '<worktree>'`, then `git -C '<repo>' worktree prune` (never `--force` without approval) |
| Keep a long-lived tree | `git -C '<repo>' worktree lock --reason '<why>' '<worktree>'` |
| Find any worktree by ticket/path | `accord-tools run git_worktree_resolve --json-input '{"query":"<ticket>"}' --cwd '<repo>'` → `.details.match.path` |
| Run verify in resolved tree | `verify` skill (`repo_verify` with `worktree`) |

## Process

**New parallel task (greenfield), one or more repos:**

1. `scripts/wt-new.sh --verify '<repo check command>' '<TICKET>' '<branch>' '<repo>'...` — one branch name across all repos. Use `--no-install` when the user wants a fast start. For an existing branch or a `--base` ref, add `--install` only after the user confirms they trust that ref.
2. Read the printed `ticket_root=`. Report any `baseline: FAIL` to the user before editing: it predates the change.
3. Pin one repo worktree per change (below). For cross-repo work, run the agent or subagents with the ticket root as cwd so its `AGENTS.md` lists every tree; give each subagent one repo worktree.
4. Record the merge order (producers before consumers) under the table in `<ticket_root>/AGENTS.md`.
5. Open one PR per repo with the `pr` skill, shell in each worktree; link the PRs to each other.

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
2. Inspect it: `scripts/wt-guard.sh where '<path>'` — shows `kind=linked-worktree|main-checkout`, `ticket=<ticket root>` for `wt-new.sh` trees, and all sibling worktrees.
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
- Set work aside with a WIP commit, not `git stash`: the stash is shared by every worktree of a repo.
- Do not set `core.hooksPath` per worktree; git config is shared. `wt-new.sh` reports it so you can check hooks run.
- For specced multi-phase delivery with `/dev`, install the full ACCORD package separately; this skill does not require it.
