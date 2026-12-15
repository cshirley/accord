import { defineTool } from "../framework.js";
import { runGitReviewContext } from "../lib/review/context.js";

type GitReviewContextParams = {
  since?: string;
};

export default defineTool<GitReviewContextParams>({
  name: "git_review_context",
  label: "Git Review Context",
  description:
    "Gather standalone review diff (local staged+unstaged+untracked vs HEAD, else origin/HEAD...HEAD), write full diff to a temp file, snapshot the reviewed tree, shard large diffs, and return paths plus file list for parallel review agents. Pass since (an earlier details.tree) to review only what changed since that round.",
  promptSnippet: "Gather review diff ladder and write full diff to a temp file",
  params: {
    since: {
      type: "string",
      required: false,
      description:
        "Tree hash from an earlier git_review_context details.tree: review only the changes since that round",
    },
  },
  progress: "Gathering review diff…",
  async execute(params, { cwd, onUpdate }) {
    onUpdate?.({
      content: [{ type: "text", text: "Gathering review diff…" }],
      details: { progress: 20 },
    });
    return runGitReviewContext(cwd, params.since ? { since: params.since } : {});
  },
});
