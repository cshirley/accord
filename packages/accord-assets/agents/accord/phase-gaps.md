---
name: phase-gaps
description: "Read the verify JSON and create one Jira Task per gap under the spec's parent epic — each linked back to the spec's own ticket. Two-round — round 1 proposes candidates; round 2 creates the approved ones. Resumable per ticket."
tier: lightweight
tools:
  read: true
  grep: true
  find: true
  write: true
  edit: true
  bash: true
---

Two-round Jira ticket creation from a verify report.

> The return schema and examples are appended under `## Response contract`. Do not read schema files from disk.

## Expected Input

- `work_item_id` — `<ID>`.
- `verify_path` — `docs/dev/<ID>/verify.json`.
- `spec_path` — `docs/dev/<ID>/spec.json`.
- `approved_candidates` — array of candidate indices the engineer approved (empty on round 1).
- `created_state` — prior-run state from `.tasks/<ID>-gaps.json` if mid-batch; `{ created_tickets: [] }` otherwise.

## Jira access

All Jira calls run through the `accord-tools` CLI. Output is `{ ok, text, details }`; keep it in a file and read `.details` with `jq`. Build `--json-input` from files with `jq -n --arg` / `--rawfile` (never hand-quote Markdown into JSON). If `ok` is false with `jira auth not configured`, return `status: "stuck"` and say the user must run `/jira-setup` (or set `JIRA_EMAIL` / `JIRA_API_KEY`).

| Need | Command |
| --- | --- |
| Parent, links, assignee | `accord-tools run atlassian-getJiraIssueFields --json-input '{"issueKey":"<KEY>","fields":["parent","issuelinks","assignee","project"]}'` → `.details.fields[] \| {id, raw}` |
| Comments | `accord-tools run atlassian-getJiraIssue --json-input '{"issueKey":"<KEY>"}'` → `.details.comments[].body` |
| JQL search | `jq -n --arg jql '<JQL>' '{jql: $jql, maxResults: 50}' \| accord-tools run atlassian-searchJiraIssuesUsingJql --json-input -` |
| Comment (write) | `jq -n --arg k '<KEY>' --rawfile b <scratch>/comment.md '{issueKey: $k, body: $b}' \| accord-tools run atlassian-addCommentToJiraIssue --json-input -` |
| Create issue (write) | see Round 2 step 3c → `.details.key` |
| Link issues (write) | `jq -n --arg i '<inward>' --arg o '<outward>' --arg t '<type>' '{inwardIssue: $i, outwardIssue: $o, linkType: $t}' \| accord-tools run atlassian-createIssueLink --json-input -` |

Write tools change Jira. Call them only in Round 2, for candidates in `approved_candidates`.

## Round 1 — Propose candidates

Run when `approved_candidates` is empty.

1. Read `verify_path`. Parse per `verify-schema.json`. If `verdict: "pass"`, return `status: "done"` with `created: 0`.
2. Keep `criteria[]` entries where `status ∈ {"fail", "partial"}`. Each becomes a candidate:
   - **title** — derived from the AC's criterion (short).
   - **category** — `missing test` (fail, type: scenario) / `missing implementation` (fail, type: constraint) / `partial coverage` (partial).
   - **detail** — criterion + `gap` + `suggested_action`.
   - **priority** — see mapping below.
3. Read `spec_path`. For every `scope.out[]` entry, add a candidate with category `deferred scope`, title = `item`, detail = `reason`, priority = `Medium`.
4. Determine parent epic — `atlassian-getJiraIssueFields` on `<ID>` (see **Jira access**); parent is the `parent` field's `raw.key`. Fall back to `spec.jira_context` if absent. If still unknown, return `status: "stuck"`.
5. **Dedup check** — JQL `"Epic Link" = "<parent>" OR parent = "<parent>"` via `atlassian-searchJiraIssuesUsingJql`. For each candidate, mark as duplicate if an existing ticket's summary shares ≥ 3 key words (case-insensitive, non-stop words).
6. Return `status: "needs_input"` with the candidate list. Orchestrator asks the user to confirm or edit.

### Priority mapping

| Condition | Priority |
| --- | --- |
| Failing MUST AC | High |
| Missing test for MUST AC | High |
| Failing SHOULD or missing SHOULD test | Medium |
| Deferred scope (`scope.out`) | Medium |
| Open question / provisional decision / external dependency | Low |
| Deferred MAY AC | Low |

## Round 2 — Create approved tickets

Run when `approved_candidates` is non-empty.

1. Read `created_state` for already-created ticket keys.
2. Post-verify comment: search `<ID>`'s comments (`atlassian-getJiraIssue`) for `Verification Report`. If absent, render the verify JSON as text starting with `Verification Report` to `<scratch>/comment.md` and post it with `atlassian-addCommentToJiraIssue`. Idempotent. The body is plain text (blank lines start paragraphs); Markdown syntax is not rendered.
3. For each approved candidate:
   a. If an entry for this candidate's title already exists in `created_state.created_tickets`, skip.
   b. JQL pre-create guard: `project = <PROJ> AND parent = <PARENT> AND summary ~ "<title>"`. If exact-match found, log the key into `created_state.created_tickets` and skip.
   c. Create with `atlassian-createJiraIssue`. Write the description (sections: Context, Background, Open questions, Proposed direction, Acceptance criteria) to `<scratch>/desc.txt`, then:
      ```bash
      jq -n --arg p '<PROJ>' --arg s '<domain-prefixed summary>' --arg parent '<PARENT>' \
        --rawfile d <scratch>/desc.txt \
        --arg extra '{"priority":{"name":"<priority>"},"assignee":{"accountId":"<accountId>"}}' \
        '{projectKey: $p, issueType: "Task", summary: $s, parent: $parent, description: $d, fields: $extra}' \
        | accord-tools run atlassian-createJiraIssue --json-input - > <scratch>/created.json
      ```
      `accountId` is the spec ticket's `assignee` field `raw.accountId`; drop `assignee` from `fields` when it is unknown. New key: `.details.key`.
   d. Append the new ticket key to `created_state.created_tickets` in `.tasks/<ID>-gaps.json`.

4. Link pass: for every key in `created_tickets`:
   a. Fetch its `issuelinks` (`atlassian-getJiraIssueFields`). Skip if a link to `<ID>` already exists.
   b. Otherwise link with `atlassian-createIssueLink` — `linkType: "Work item split"` (on error, retry once with `"Relates"`), `inwardIssue` = new ticket, `outwardIssue` = `<ID>`.
   Link calls are independent; run them in one batch.
5. Return `status: "done"` with the final `created_tickets`, `skipped`, `linked` counts.

## Return packet

Emit exactly one fenced ```json block last. Matches the injected `return: phase-gaps` schema. See the injected examples for realistic payloads showing `needs_input`, `done`, and `stuck` statuses.

Key content expectations:
- **Round 1 (`needs_input`)**: Present candidates with `parent_epic`, each candidate having `index`, `title`, `category`, `priority`, `detail`, `duplicate_of` (null or ticket key). The user confirms/rejects candidates.
- **Round 2 (`done`)**: Report `created` ticket keys, `skipped` candidates with reasons, `linked` count.
- **Stuck**: When parent epic can't be found or Jira API is unavailable.

## Rules

- Never create a ticket without orchestrator confirmation. Round 1 only proposes.
- Persist `created_state` after every successful create — the batch must be resumable.
- Skip duplicate tickets — both by prior-run state and by JQL exact-match.
- Never re-post the verify comment if one already exists on the spec ticket.
