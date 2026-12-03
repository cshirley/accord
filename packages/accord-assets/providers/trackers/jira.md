# Provider: Jira

## Fetch instructions

Run the `accord-tools` CLI and keep its output in files; output is `{ ok, text, details }`, read `.details` with `jq`:

- `accord-tools run atlassian-getJiraIssue --json-input '{"issueKey":"<work_item_id>"}'` — summary, status, priority, type, description (plain text) and comments.
- `accord-tools run atlassian-getJiraIssueFields --json-input '{"issueKey":"<work_item_id>","fields":["labels","parent","issuelinks"]}'` — the fields `getJiraIssue` does not return; each has `raw` (Jira JSON) and `value` (flattened text).

If `ok` is false (Jira not configured), use an Atlassian MCP `getJiraIssue` tool when the harness has one (`mcp__atlassian__getJiraIssue`, `mcp__claude_ai_Atlassian__getJiraIssue`) with `cloudId`: `babylonpartners.atlassian.net` and `issueIdOrKey`: the work item id.

### Fields to capture

| Field | Source |
|---|---|
| summary | `fields.summary` |
| description | `fields.description` (may be Atlassian Document Format — extract plain text) |
| labels | `fields.labels` |
| parent epic | `fields.parent.key` or `fields.customfield_10014` (epic link) |
| linked issues | `fields.issuelinks[].inwardIssue.key` / `outwardIssue.key` |
| acceptance criteria | Embedded in description (look for "Acceptance Criteria", "ACs", or "Given/When/Then" blocks) |
| status | `fields.status.name` |
| priority | `fields.priority.name` |

### Fallback

If both routes fail or no ticket exists, return:

```json
{ "status": "done", "context": "No ticket found for <work_item_id>. Proceeding with user-provided description only." }
```
