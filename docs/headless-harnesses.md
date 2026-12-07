# Using ACCORD tooling from any harness or CI

The logic lives in `accord-core`. Pi extensions are thin adapters. Every other
harness, and CI, uses the same capabilities through these CLIs:

| CLI | Purpose | Exit codes |
|-----|---------|------------|
| `accord-guardrail check "<cmd>" [--json]` | Classify a shell command | 0 allow, 1 ask (medium), 2 deny (high) |
| `accord-guardrail hook claude` | Claude Code `PreToolUse` hook (JSON on stdin) | 0 |
| `accord-notify "<msg>"` / `hook claude` | OSC 9 terminal notification, tmux-aware | 0 |
| `gdoc-md <url\|id> [-o out.md] [--json]` | Google Doc to Markdown | 0, 1 error, 64 usage |
| `accord-morning run\|briefing\|email` | Daily briefing, journal, weekly objectives email (draft unless `--send`) | 0, 1 error, 64 usage |
| `accord-sync [--apply] [--codex] [--agents a,b]` | Link skills for Claude, generate Claude and Copilot agents (skill-spawned set by default; prunes stale generated ones) and MCP snippets. `--agents` selects Claude agents only. | 0 |
| `accord-tools list\|describe\|run` | git/gh/Jira/Slack/Google tool defs as JSON | 0, 1 tool error, 64 usage |

Install locally with `bun run install:shim` (installs all shims to `~/.local/bin`).
In CI, run the entry files directly: `bun packages/accord-cli/src/guardrail-main.ts ...`.

Copilot agents go to `$COPILOT_HOME/agents` (default `~/.copilot/agents`).
Register Accord skills for Copilot with
`copilot skill add /path/to/accord/packages/accord-skills/skills`.

## Claude Code

`~/.claude/settings.json` (or `.claude/settings.json`):

```json
{
  "hooks": {
    "PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "accord-guardrail hook claude"}]}],
    "Stop": [{"hooks": [{"type": "command", "command": "accord-notify hook claude"}]}]
  }
}
```

## Headless agents in CI

Skills and `AGENTS.md` are shared (`~/.agents/`), so headless runs behave like local ones:

```bash
claude -p "Run accord-tools run repo_verify and summarise failures"
codex exec "Use accord-tools run gh_ci_context --json-input '{...}' to triage CI"
```

Gate a command list in any job:

```bash
accord-guardrail check "$CMD" || { echo "blocked by guardrail"; exit 1; }
```

`accord-tools` runs without a pi session. Credentials: `JIRA_EMAIL`, `JIRA_API_KEY`,
`SLACK_BOT_TOKEN`, or `~/.pi/agent/service-auth.json` / `AI_TOOLS_AUTH_PATH`.
Check with `accord-tools run native_preflight_check`. `accord-tools list --json`
marks tools that mutate external state (`writes: true`).

`accord-tools` is the only way to run the git and integration tools, in every
harness including pi: no harness registers them as native tools, and `accord-mcp`
does not expose them (it serves `dev_*` only). Integration tools use the native
client when its auth check passes, else the def's MCP fallback from
`~/.pi/agent/mcp.json`. For worktrees, use `git worktree` (the `worktree` skill).
