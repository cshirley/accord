# pi-integrations

pi setup and status commands for the [`accord-integrations`](../accord-integrations/README.md) tool defs.

This package registers no tools. The Jira, Slack and Google Workspace tools live in `accord-integrations`, and every harness runs them through the `accord-tools` CLI. This pi extension only adds the commands that store and check credentials.

## Setup

```bash
/jira-setup        # Atlassian email + API token
/jira-status
/slack-setup       # Slack token (xoxp- or xoxb-)
/slack-status
/google-setup      # OAuth2 or handoff mode
/google-status
```

## Structure

- `src/index.ts` — pi extension entry: registers the commands, resets the MCP pool on `session_shutdown`
- `src/framework.ts` — `registerCommands()`: turns an accord-integrations `CommandSetDef` into pi commands
- `src/commands/` — `jira.commands.ts`, `slack.commands.ts`, `google.commands.ts`
