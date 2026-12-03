# File structure

```
packages/                      Bun workspaces — Pi extensions bundled with pi-accord
  accord-assets/               Host-neutral agents, providers, lang-profiles
    agents/
    providers/
    lang-profiles/
    manifest.json
    scripts/validate-assets.ts
  accord-core/                 Host-neutral ACCORD harness (orchestration, work-items, schemas)
    src/
      orchestration/           Graph, runner, policy, post-result handlers, plan payload
      work-items/              .tasks/ I/O, lifecycle, rehydrate
      artifacts/               Schema validation, markdown renderers
      briefing/                Agent brief builders
      verification/            Crucible command runner
      subagent/                Preflight + result pipeline (host-neutral)
      harness/                 Hook callables (artifact write, session start, …)
      review/                  Standalone diff review helpers (`accord review`)
      commands/                Intent, dispatch, help
      queries/                 dev_tasks, resume state, dashboard, …
      tools/                   dev_* tool registry
      agents/                  Agent metadata registry
      config/                  AGENTS.md, accord.json, init-detect/write, paths
      telemetry/               Usage accounting
      types/                   HarnessHost, domain enums, spawn contracts
      integrations/            Provider sidecar loader
    schemas/                   Artifact + return-packet JSON schemas and examples
    tests/                     Host-neutral harness tests (orchestration, work-items, briefing, …)
  accord-cli/                  Standalone `accord` CLI
    src/
      main.ts, cli.ts          Entry + argv parser
      context.ts               Dev harness config + mutable harness state
      commands/                tasks, plan, resume, finish, workflow, init, review
      harnesses/               types, registry, spawn-pipeline, exec, as-runtime-host
      index.ts                 Programmatic exports (Pi client, MCP)
    tests/                     CLI smoke + exec harness tests
  accord-mcp/                  Stdio MCP server — npm: `@clive.shirley/accord-mcp`
    src/
      server.ts                MCP entry (`bun run mcp` from repo root)
      register-tools.ts        dev_* tool registration
      mcp-orchestrate-host.ts  ACCORD_MCP_HARNESS + dev_orchestrate execution
    examples/cursor-hooks/     Reference Cursor hook scripts
    tests/
  pi-accord/                   Pi extension (/dev, hooks, assets) — npm: `@clive.shirley/pi-accord`
    src/
      index.ts                 Harness entry; registers pi-subagent preflight backend
      extension.ts             /dev command, autocomplete, tools, hooks, status bar
      cli-client.ts            accord-cli delegate (in-process or subprocess)
      subagent/                Spawn bridge, runtime host, judgment, spawn UI
      command/                 /dev autocomplete
      integrations/            pi-subagent re-exports
      queries/                 Pi-backed subagent spawn preflight
    assets/                    Pi skills + CI templates (agents/providers → accord-assets)
    scripts/                   install-assets, runtime-smoke
  accord-skills/               harness-neutral skills (commit, pr, review, verify, worktree, brief, reuse-scout, risk-checklist, doc-verify, crq-notify, …)
    scripts/                   validate-skills
    tests/                     Pi adapter tests only (hooks, CLI client, spawn UI, …)
  pi-subagent/
    src/                       subagent tool + agent discovery
    tests/
  accord-git/src/                  framework.ts, defs/, lib/ — git_commit_*, gh_pr_*, repo_* tool defs (run via accord-tools)
  pi-thrift/
    src/                       /thrift (alias /tp) input + output token pruning
    tests/
  accord-integrations/src/     Jira / Slack / Google Workspace tool defs (run via accord-tools)
  pi-integrations/src/         /<service>-setup and /<service>-status pi commands
  accord-ci/                   GitHub Actions autopipeline scripts + contract tests

scripts/install-dev.sh         pi install + install:assets (`install:dev`)

docs/dev/<ID>/                 Committed work artifacts (brief, spec, plan, verify, …)
docs/*.md                      Project documentation (see accord-cli.md for standalone CLI)
docs/plans/                    Phased implementation and migration plans
.tasks/                        Runtime work item state (transient)
```

## Navigation guide

- Change `/dev` command routing or intent classification in `packages/accord-core/src/commands/`.
- Change harness orchestration in `packages/accord-core/src/orchestration/` — see [`docs/harness-orchestration.md`](harness-orchestration.md). The core orchestrator owns `/dev` workflow routing by default (`ACCORD_CORE_ORCHESTRATOR=0` only disables programmatic spawns).
- Change Pi-specific command behavior, autocomplete, hook listeners, status, or tool envelope wrapping in `packages/pi-accord/src/`.
- Change standalone CLI commands and harness registry in `packages/accord-cli/src/`.
- Change work item state and `.tasks/` handling in `packages/accord-core/src/work-items/`.
- Change agent brief construction in `packages/accord-core/src/briefing/`.
- Change verification pressure, command execution, or stale artifact checks in `packages/accord-core/src/verification/`.
- Change subagent prepare/preflight/result handling in `packages/accord-core/src/subagent/`; Pi spawn bridge in `packages/pi-accord/src/subagent/`.
- Change standalone diff review in `packages/accord-core/src/review/`.
- Add, remove, or rename a `dev_*` tool surface in `packages/accord-core/src/tools/registry.ts` — both Pi and MCP adapters pick it up automatically.
- Change schemas or return packet rules in `packages/accord-core/schemas/` and `packages/accord-core/src/artifacts/validation.ts`.
- Run `bun run accord resume <ID>` or `accord resume <ID>` for headless orchestration without Pi REPL — see [`docs/accord-cli.md`](accord-cli.md).
- Run `npm run check` from the package root after structural changes; it includes `bun test`, schema examples, asset validation, bundle, and runtime smoke checks.

Core modules live in `accord-core` and stay host-neutral; Pi-specific APIs belong in `packages/pi-accord/src/`.
