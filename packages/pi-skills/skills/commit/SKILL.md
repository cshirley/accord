---
name: commit
description: Stage all changes and commit with a detailed message. Use when asked to commit.
---

# Detailed Commit

## Invocation

Commit flow uses two accord tools, run through the `accord-tools` CLI with the shell in the commit's worktree root. Use them instead of ad-hoc `git add` / `git commit`: they exclude secrets and gather everything in one call.

| Step | Command |
|------|---------|
| Gather context | `accord-tools run git_commit_context > <scratch>/ctx.json`, then read `.details` with `jq` |
| Stage + commit | Write the message to `<scratch>/msg.txt` with your write tool, then `jq -n --rawfile m <scratch>/msg.txt --slurpfile c <scratch>/ctx.json '{files: $c[0].details.suggestedFiles, message: $m}' \| accord-tools run git_commit_execute --json-input -` |

- `accord-tools run` prints `{ ok, text, details }`. If `ok` is false, report `text` and stop.
- Keep CLI output in files and read it with `jq`; zsh `echo "$VAR"` expands the `\n` inside the JSON and breaks it.
- When the staging set differs from `suggestedFiles` (the user narrowed scope), build `files` explicitly instead of reading it from `ctx.json`.
- `accord-tools describe <tool>` lists a tool's params. If `accord-tools` is not on `PATH`, ask the user to run `bun run install:shim` in the accord repo.

## Format

```
[TICKET-ID] Short imperative summary (<72 chars)

Context:
Why — the problem, requirement, or goal.

Decisions:
- Key choices and trade-offs a reviewer should understand

Test areas:
- What could break, edge cases to verify

Verification: (only when the gate was skipped — reason)
```

## Process

0. **Verify gate.** Run `../verify/scripts/green.sh check` (path relative to this `SKILL.md`; call it by absolute path with the shell in the commit's worktree root).
   - Exit 0: continue.
   - Exit 1 or 2 (edits since last green verify, or none recorded): run the `verify` skill, then continue. Do not commit unverified work.
   - Exit 4 (fingerprint failed) or 64 (usage error): stop, show stderr, do not proceed; skip only with the user's explicit approval.
   - Exit 3 (not a git repo): the gate does not apply. Confirm with `git rev-parse --show-toplevel` in the intended directory; if that succeeds the directory is wrong, so fix it instead of skipping.
   - **Skip only** when the user explicitly says so (docs-only change, WIP checkpoint, verify not applicable). Put the reason in the commit body under `Verification:`.
1. Run `git_commit_context` — gathers status, diff, log, branch, secrets, artifacts, ticket in one call
2. Review response:
   - **secretWarnings** non-empty → warn user
   - **ticket** null → ask user for ticket ID
   - **artifacts** present → enrich context (e.g. "Plan increment 3 done", "Spec finalised")
   - **suggestedFiles** → staging set (secrets pre-excluded)
3. Draft commit message from **diffStat**, **diff**, and **status**:
   - Context: what problem, why now
   - Decisions: alternatives considered, why this approach
   - Test areas: what could break
4. Decide whether to confirm:
   - **Auto-commit** (show the message, do not wait) when `secretWarnings` is empty, `ticket` is known, and the user asked to commit ("commit", "/skill:commit").
   - **Wait for confirmation** only when `secretWarnings` is non-empty, `ticket` is null, files outside the user's stated scope are staged, or the user said "ask first" / "draft".
5. Run `git_commit_execute` with **suggestedFiles** and **message**
6. Confirm success from response

## Rules

- `[TICKET-ID] ` prefix, imperative mood, ≤72 char title
- Body: blank-line-separated sections, bullet points
- Focus on info not obvious from the diff
- Never amend unless user explicitly asks
- Confirm before `git_commit_execute` only in the cases listed in step 4
- Never commit when the verify gate fails without an explicit user-approved skip
- Gate only: this skill does not add trailers or change the subject format; commit grammar is owned by the evidence-stack work (ASDLC-1 `commit-evidence`)

## Example

```
[STEP-10107] Add anonymous order preview endpoint

Context:
Patients need pricing before creating an account. Existing preview
requires auth, so a new anonymous path was needed.

Decisions:
- invoice_items over subscription_details (no active subscription yet)
- Phase mapped at service boundary to keep API contract clean
- Made serviceRequest optional to avoid duplicating order assembly logic

Test areas:
- Anonymous preview returns correct line items per phase
- Authenticated preview path unchanged (regression)
- Error handling when pricing plan has no phase items
```

The harness may require an attribution trailer (some give one in their system context). Append that line as given; do not invent one.
