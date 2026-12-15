# accord-git

Host-neutral tool defs for git workflows: **`git_commit_*`**, **`gh_pr_*`**, **`gh_ci_context`**, **`git_review_*`**, **`pr_review_*`**, **`repo_*`** and **`git_worktree_resolve`**.

Not a pi extension. No harness registers these as native tools. Every harness (pi, Claude Code, Cursor, CI) runs them the same way, through the `accord-tools` CLI:

```bash
accord-tools list                       # all tools, with writes: true for mutating ones
accord-tools describe gh_pr_submit      # params
accord-tools run git_commit_context > ctx.json
accord-tools run repo_verify --json-input '{"filter":"jest"}' --cwd /path/to/repo
```

Output is `{ ok, text, details }` on stdout; exit 0 ok, 1 tool error, 64 usage.

## Why

Commit and PR flows repeat the same steps: status, diff, branch, ticket hints, secret checks, then `git add` / `git commit`, or PR context plus `gh pr create`. These tools wrap that in typed payloads so skills like `commit` and `pr` stay thin.

## Tools

| Tool | Description |
|------|-------------|
| `git_commit_context` | One-shot context: status, diff, recent log, branch, inferred ticket hints, secret scan warnings, dev artifacts, suggested files to stage |
| `git_commit_execute` | Stage a caller-provided file list and commit with a given message (after human confirmation in the skill flow) |
| `gh_pr_context` | Branch vs default remote, existing PR if any, commits summary, diffstat, optional spec/verify snippets, `gh auth` state |
| `gh_pr_submit` | Push current branch and create or update a PR via the GitHub CLI |
| `gh_ci_context` | PR merge/check rollup and excerpts from failed GitHub Actions logs on the current branch |
| `repo_harness_context` | Dev Harness config from `AGENTS.md` (verification_commands, test, lint, type_check) |
| `repo_verify` | Run harness verification commands in repo cwd or a resolved worktree |
| `git_worktree_resolve` | Find a worktree path by ticket, branch, or path fragment |
| `git_review_context` | Standalone review ladder from the repo root (local staged+unstaged+untracked vs HEAD → branch → untracked only; untracked files are capped and scanned for secrets by name and content); writes full diff to a temp file and returns `repo_root`, `diff_path`, `file_list`, `source_alias`, `local_layers`, test hints, `untracked`/`excluded`, the snapshot `tree` (pass back as `since` for a change-only round), `ledger_path`, and `shards_path` for large diffs |
| `git_review_tasks` | Build `tasks[]` for reviewer agents (review-code, review-security, optional review-test), optionally per shard (`shards_path`), with confirmed `invariants` and the round `ledger_path` — used by the `review` skill; not `accord review` |
| `pr_review_context` | Prepare a GitHub PR for sharded review: metadata, head worktree, diff shards, reviewer tasks |
| `pr_review_report` | Merge sharded review packets into one severity report with a Coverage section |
| `pr_review_post` | Create a pending (draft) GitHub review from the report; never submits |

## Worktrees

There are no worktree-management tools. Use plain `git worktree` with the `.worktrees/<name>` layout and `wt/<name>` branches; the `worktree` skill (and its `wt-guard.sh`) covers creating, pinning and checking worktrees. `git_worktree_resolve` and `repo_verify` (`worktree` param) find an existing one.

## Requirements

- **Git** — repository operations assume a normal git working tree.
- **`gh`** — PR tools need the [GitHub CLI](https://cli.github.com/) installed and authenticated (`gh auth login`).

## Architecture

```mermaid
flowchart TB
  P["packages/accord-git/"]
  P --> idx["src/index.ts — gitToolDefs"]
  P --> fw["src/framework.ts — defineTool, ToolDef types"]
  P --> lib["src/lib/ — git.ts, diff.ts, commit/, pr/, review/, harness/, worktree/resolve.ts"]
  P --> defs["src/defs/ — one defineTool per file"]
  cli["packages/accord-tools — accord-tools CLI"] --> idx
```

To add a tool: implement it under `src/lib/`, add `src/defs/<name>.ts` exporting `defineTool({ ... })`, and append it to `gitToolDefs` in `src/index.ts`. It then appears in `accord-tools list`.

Pair commit/PR tools with standalone skills under `packages/accord-skills/skills/commit` and `pr`.
