# accord-integrations

Host-neutral tool defs for Jira, Slack and Google Workspace: **`atlassian-*`**, **`slack-*`**, **`google-workspace-*`**, **`inbox-unread`** and **`native_preflight_check`**.

Not a pi extension. No harness registers these as native tools. Every harness (pi, Claude Code, Cursor, CI) runs them the same way, through the `accord-tools` CLI:

```bash
accord-tools list                                   # all tools, with writes: true for mutating ones
accord-tools describe atlassian-getJiraIssue        # params
accord-tools run atlassian-getJiraIssue --json-input '{"issueKey":"PROJ-123"}'
accord-tools run inbox-unread > inbox.json
```

Output is `{ ok, text, details }` on stdout; exit 0 ok, 1 tool error, 64 usage.

Credential setup (`/jira-setup`, `/slack-setup`, `/google-setup` and the `*-status` commands) is pi UI and lives in [`pi-integrations`](../pi-integrations/README.md).

## Why

Each tool is one declarative `defineTool()` file. `runToolDef()` tries the native REST provider first, falls back to an MCP server when one is configured, then formats the result once. The same def serves every harness, with no per-harness wrappers.

## Tools

| Tool | Description |
|------|-------------|
| `atlassian-searchJiraIssuesUsingJql` | Search Jira issues with JQL |
| `atlassian-getJiraIssue` | Get one Jira issue |
| `atlassian-getJiraIssueFields` | Get selected fields of a Jira issue |
| `atlassian-listJiraFields` | List Jira field ids and names |
| `atlassian-getCrqLinkedIssues` | Issues linked to a change request |
| `atlassian-createJiraIssue` | Create a Jira issue (write) |
| `atlassian-addCommentToJiraIssue` | Comment on a Jira issue (write) |
| `atlassian-createIssueLink` | Link two Jira issues (write) |
| `slack-search` | Search Slack messages |
| `slack-getUnread` | Unread Slack conversations |
| `slack-getConversations` | List channels and DMs |
| `slack-getChannelHistory` | Channel message history |
| `slack-getDMHistory` | DM history with a user |
| `slack-getUserInfo` | Slack user profile by id |
| `slack-lookupUser` | Find a Slack user by name or email |
| `slack-sendMessage` | Post a Slack message (write) |
| `google-workspace-gmail_search` | Search Gmail |
| `google-workspace-gmail_get` | Get one Gmail message |
| `google-workspace-gmail_getThread` | Get a Gmail thread |
| `google-workspace-calendar_listEvents` | List calendar events |
| `inbox-unread` | Combined unread Slack and Gmail |
| `native_preflight_check` | Connectivity and credential probe for each service |

Run `accord-tools list` for the authoritative list and `describe` for params.

## Structure

`packages/accord-integrations/src/` layout:

```mermaid
flowchart TB
  subgraph core["Core"]
    index["index.ts — integrationToolDefs"]
    fw["framework.ts — defineTool, runToolDef, defineCommands"]
    auth["auth.ts — credential store"]
    mcp["mcp-registry.ts — MCP client pool"]
  end
  subgraph defs["defs/ — one file per tool"]
    jiraS["jira-* — REST, Atlassian MCP fallback"]
    g["gmail-*, calendar-events — OAuth, Google MCP fallback"]
    slack["slack-*, inbox-unread — native REST"]
    pre["preflight.ts — connectivity probe"]
  end
  subgraph svc["services/"]
    jc["jira.client.ts"]
    sc["slack.client.ts"]
    gc["google.client.ts"]
  end
  index --> defs
  defs --> fw
  defs --> svc
  fw --> auth
  fw --> mcp
```

## Adding a New Tool

Create one file in `defs/` and add its import to `index.ts`:

```typescript
// defs/my-tool.ts
import { defineTool } from "../framework.js";

export default defineTool({
  name: "my-tool",
  label: "My Tool",
  description: "Does something useful",
  params: { query: "string" },
  progress: (p) => `Running: ${p.query}`,

  async execute(p) {
    const data = await callMyApi(p.query);
    return data;
  },

  // Optional MCP fallback — omit if no MCP server
  mcp: {
    server: "my-server",
    tool: "my_tool",
    mapParams: (p) => ({ q: p.query }),
    mapResult: (raw) => raw,
  },

  format(result) {
    return { text: `Found ${result.length} items`, details: { result } };
  },
});
```

## How It Works

```mermaid
flowchart TB
  CLI["accord-tools run name"] --> FW["runToolDef(def, params)"]
  DT["defineTool({ params, execute, mcp?, format })"] --> FW
  FW --> PC["Provider chain"]
  PC --> NAT["native: auth.check → execute(params) → TResult"]
  PC --> MCP["mcp: isAvailable → call server → mapResult → TResult"]
  FW --> FMT["format(result) → content + details (once)"]
```

Both `execute()` and `mcp.mapResult()` return the same domain type. `format()` runs once, whichever provider succeeded.

## Error Handling

When all providers fail:

```
[atlassian-searchJiraIssuesUsingJql] all 2 providers failed:
  • native: Jira API error (401): Unauthorized
  • mcp:atlassian/searchJiraIssuesUsingJql: MCP server exited
```
