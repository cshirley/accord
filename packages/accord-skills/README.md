# @clive.shirley/accord-skills

Standalone Pi skills for git workflow — **no ACCORD harness** (`/dev`, `dev_*`, work items).

| Skill | Needs |
| --- | --- |
| `commit`, `pr`, `verify`, `worktree`, `ci-debug` | **pi-git** (`verify` and `worktree` also ship host-neutral scripts: `git`, `bash`) |
| `brief`, `reuse-scout`, `risk-checklist` | Nothing required; optional `accord` CLI for `brief` harness mode |
| `doc-verify` | `python3` and `git` (optional `mmdc` for mermaid) |
| `review` | **pi-git** + **pi-subagent** + review agents (see install) |
| `workflow-retro` | Bun only (reads `~/.config/pi/agent/sessions`) |
| `crq-notify` | **pi-integrations** (Jira + Slack + GitHub tools) |

## Install (harness-free)

From the monorepo root:

```bash
bash scripts/install-skills.sh
# optional: Jira/Slack for crq-notify
bash scripts/install-skills.sh --integrations
```

This runs `pi install` on **pi-subagent**, **pi-git**, and **accord-skills** only — not `pi-accord`, not `accord` CLI, not full `install:assets` (providers, phase agents).

Review agents (`review-code`, `review-security`, `review-test`) are symlinked into `~/.config/pi/agent/agents/accord/` via:

```bash
bun packages/accord-skills/scripts/install-review-agents.ts --force
```

## Manual install

```bash
pi install /path/to/accord/packages/pi-subagent
pi install /path/to/accord/packages/pi-git
pi install /path/to/accord/packages/accord-skills
bun /path/to/accord/packages/accord-skills/scripts/install-review-agents.ts --force
```

## vs full ACCORD

| | `install-skills.sh` | `install-dev.sh` (full) |
| --- | --- | --- |
| `/commit`, `/pr`, `/review`, `/verify`, … | yes | yes |
| `git_*`, `gh_*`, `repo_verify`, `wt_*` | yes | yes |
| `/dev`, `dev_*`, orchestration | no | yes |
| Phase agents, providers, `accord` CLI | no | yes |

Full monorepo `pi install` still loads everything; use the harness-free script when you only want workflow skills in other repos.
