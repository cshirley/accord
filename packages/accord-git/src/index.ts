/**
 * accord-git — host-neutral git / gh / review / verify tool defs.
 *
 * Not a pi extension: no harness registers these as native tools. Every harness
 * (pi, Claude Code, Cursor, CI) runs them through the `accord-tools` CLI:
 *
 *   accord-tools run <name> [--json-input '<json>'|-] [--cwd <dir>]
 *
 * To add a tool:
 *   1. Implement logic under lib/
 *   2. Add defs/<name>.ts exporting defineTool({ ... })
 *   3. Import it here and append to gitToolDefs
 */

import ghCiContext from "./defs/gh-ci-context.js";
import ghPrContext from "./defs/gh-pr-context.js";
import ghPrSubmit from "./defs/gh-pr-submit.js";
import gitCommitContext from "./defs/git-commit-context.js";
import gitCommitExecute from "./defs/git-commit-execute.js";
import gitReviewContext from "./defs/git-review-context.js";
import gitReviewTasks from "./defs/git-review-tasks.js";
import gitWorktreeResolve from "./defs/git-worktree-resolve.js";
import prReviewContext from "./defs/pr-review-context.js";
import prReviewPost from "./defs/pr-review-post.js";
import prReviewReport from "./defs/pr-review-report.js";
import repoHarnessContext from "./defs/repo-harness-context.js";
import repoVerify from "./defs/repo-verify.js";

/** Host-neutral tool defs, run by the accord-tools CLI. */
export const gitToolDefs = [
  gitCommitContext,
  gitCommitExecute,
  ghPrContext,
  ghPrSubmit,
  ghCiContext,
  gitReviewContext,
  gitReviewTasks,
  prReviewContext,
  prReviewPost,
  prReviewReport,
  repoHarnessContext,
  repoVerify,
  gitWorktreeResolve,
];
