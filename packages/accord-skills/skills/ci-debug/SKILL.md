---
name: ci-debug
description: Triage failing PR CI — merge state, checks, and GitHub Actions log excerpts. Use when CI is red, checks fail, or pr-babysit needs root cause before fixes.
---

# CI Debug

Fast triage for **current branch PR** CI. Pairs with **`pr-babysit`** (merge-ready loop); this skill is **diagnose**, not babysit.

## Invocation

Tools run through the `accord-tools` CLI with the shell in the PR's worktree root. Output is `{ ok, text, details }`; if `ok` is false, report `text` and stop. Keep output in files and read `.details` with `jq`.

| Step | Command |
|------|---------|
| PR + branch context (optional) | `accord-tools run gh_pr_context > <scratch>/pr.json` |
| CI state + failed logs | `accord-tools run gh_ci_context > <scratch>/ci.json` |
| Harness commands | `accord-tools run repo_harness_context > <scratch>/harness.json` |
| Local reproduce | `verify` skill, or `accord-tools run repo_verify --json-input '{"filter":"<job>"}'` |

- **Do not** scrape `gh api` ad hoc when `gh_ci_context` covers it.
- **Do not** paste full workflow logs into chat — summarize from tool excerpts.

## Process

1. `gh_ci_context` — note `mergeStateStatus`, failing checks, log excerpts.
2. Map failure to local command (unit test, lint, build). Run `repo_harness_context` if unsure.
3. `repo_verify` with `filter` (e.g. `jest`, `test:ci`) or fix config and re-run.
4. After fix, `verify` then push; hand off to **pr-babysit** or the `pr` skill for merge-ready.

## Rules

- External checks (third-party) may have no workflow log — report and ask user.
- If no PR on branch, use the `pr` skill first or specify branch in user message.
