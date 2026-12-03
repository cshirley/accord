---
type: Architecture
title: Monorepo packages
description: Bun workspace layout of the ACCORD monorepo and ownership boundaries between host-neutral core and host adapters.
tags: [monorepo, packages, layering, bun]
status: stable
generated: { by: agent:pi, at: 2026-09-28T16:41:59Z }
sources:
  - id: pi-extension
    resource: /packages/pi-accord/src/extension.ts
    title: Pi extension entry (/dev wiring, tools, hooks)
  - id: subcommand-routing
    resource: /packages/accord-core/src/commands/subcommand-routing.ts
    title: /dev subcommand ownership (local vs core orchestrator)
  - id: file-structure
    resource: /docs/file-structure.md
    title: File structure
  - id: root-package
    resource: /package.json
    title: Root package.json (workspaces, pi manifest, scripts)
  - id: evidence-check
    resource: /packages/accord-ci/src/evidence-check.ts
    title: accord/evidence check runner
  - id: evidence-workflow
    resource: /.github/workflows/accord-evidence.yml
    title: accord/evidence required workflow
---

# Layering

```mermaid
flowchart TB
  assets["accord-assets<br/>agents · providers · lang-profiles"]
  core["accord-core<br/>orchestration · work-items · schemas · dev_* registry"]
  cli["accord-cli<br/>accord bin · harness registry"]
  mcp["accord-mcp<br/>stdio MCP"]
  ci["accord-ci<br/>GH Actions autopipeline"]
  pia["pi-accord<br/>/dev · hooks · spawn UI"]
  sub["pi-subagent<br/>subagent tool · runSubagent()"]
  assets --> core
  core --> cli
  core --> mcp
  cli --> pia
  cli --> mcp
  cli --> ci
  sub --> pia
  sub --> cli
```

Rule: orchestration and domain logic live in **`accord-core`** and stay host-neutral. Adapters
(`pi-accord`, `accord-mcp`) only map host events/tools onto core callables. Pi-specific APIs
never enter `accord-core`.

# Packages

| Package | npm name | Owns |
|---------|----------|------|
| `packages/accord-core` | `@clive.shirley/accord-core` | Orchestration (`src/orchestration/`), work items (`work-items/`), artifacts + validation, briefing, Crucible (`verification/`), harness hook callables (`harness/`), subagent prepare/result pipeline, standalone review, `dev_*` tool registry, config/detect, telemetry, **schemas/** |
| `packages/accord-cli` | `@clive.shirley/accord-cli` | `accord` bin, argv parsing, commands (`resume`, `finish`, `drive`, `run`, `block`, …), harness backends (`pi`, `exec`, claude/cursor presets) |
| `packages/accord-mcp` | `@clive.shirley/accord-mcp` | Stdio MCP server exposing the same `dev_*` tools; `ACCORD_MCP_HARNESS` execution |
| `packages/accord-ci` | `@clive.shirley/accord-ci` | Autopipeline scripts + contract tests for `.github/workflows/autopipeline.yml`; `evidence-check.ts` runs the `accord/evidence` commit-status check (`accord-evidence.yml`) with the `contract-lock` rule (`checks/contract-lock.ts`: locked files change only in `outcome=amend` commits) |
| `packages/accord-assets` | `@clive.shirley/accord-assets` | Agent markdown (`agents/accord/*.md`), providers, lang-profiles, `manifest.json`, asset validator |
| `packages/pi-accord` | `@clive.shirley/pi-accord` | Pi extension: `/dev` command, autocomplete, hook listeners, `cli-client.ts`, spawn bridge + UI, status bar, CI templates under `assets/` |
| `packages/pi-subagent` | `@clive.shirley/pi-subagent` | `subagent` tool; `runSubagent()` / `spawnSubagent()` child `pi` processes; agent discovery; `subagent.json` profiles |
| `packages/accord-tools` | `@clive.shirley/accord-tools` | `accord-tools` CLI: the one way every harness (pi, Claude Code, Cursor, CI) runs the `accord-git` and `accord-integrations` tool defs |
| `packages/accord-git` | `@clive.shirley/accord-git` | Host-neutral tool defs `git_commit_*`, `gh_pr_*`, `gh_ci_context`, `git_review_*`, `pr_review_*`, `repo_*`, `git_worktree_resolve`; not a pi extension, run via `accord-tools` |
| `packages/pi-thrift` | `@clive.shirley/pi-thrift` | Input/output token pruning, `/thrift` (`/tp`), `thrift_recall` |
| `packages/accord-integrations` | `@clive.shirley/accord-integrations` | Jira, Slack, Gmail, Calendar tool defs (`defineTool()`, run via `accord-tools`); no pi imports |
| `packages/pi-integrations` | `@clive.shirley/pi-integrations` | pi adapter over `accord-integrations`: registers only `/<service>-setup` and `/<service>-status` |
| `packages/accord-skills` | `@clive.shirley/accord-skills` | Standalone skills: `commit`, `pr`, `review`, `verify`, `worktree`, `ci-debug`, `workflow-retro`, `crq-notify`, `brief`, `reuse-scout`, `risk-checklist`, `doc-verify` (helper scripts in `verify/`, `worktree/`, `brief/`, `doc-verify/`) |

# Pi manifest

Root `package.json` → `pi.extensions` loads, in order: `pi-subagent`, `pi-thrift`, `pi-adapters`,
`pi-integrations` (setup commands only), `pi-accord`. `accord-git` and `accord-integrations` are not loaded: their tools run via `accord-tools`. `pi.skills` points at `packages/accord-skills/skills/*`;
`pi.agents` at `packages/accord-assets/agents`. One `pi install <repo>` registers all of them.
See [Local development setup](/playbooks/local-development-setup.md).

# Runtime directories

| Path | Committed | Purpose |
|------|-----------|---------|
| `docs/dev/<ID>/` | yes | Contract artifacts per work item |
| `.tasks/` | no | Transient work-item, checkpoint, task, usage state |
| `~/.config/accord/accord.json` | — | Global harness backends/tiers ([config](/references/dev-harness-config.md)) |
| `~/.config/pi/agent/` | — | Linked assets, `subagent.json`, Pi settings |

See [Artifacts and state](/references/artifacts-and-state.md).
