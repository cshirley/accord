import type { StandaloneReviewLegacySource } from "@clive.shirley/accord-core/review/standalone.js";
import { defineTool } from "../framework.js";
import { formatReviewTasks, runGitReviewTasks } from "../lib/review/tasks.js";

type GitReviewTasksParams = {
  diff_path: string;
  source: StandaloneReviewLegacySource | "staged" | "unstaged";
  file_list: string[];
  local_layers?: ("staged" | "unstaged")[];
  test_output?: string;
  invariants?: string[];
  ledger_path?: string;
  shards_path?: string;
};

export default defineTool<GitReviewTasksParams>({
  name: "git_review_tasks",
  label: "Git Review Tasks",
  description:
    "Build parallel subagent briefs for standalone review (review-code, review-security, optional review-test) from git_review_context paths. Do not use accord review CLI.",
  promptSnippet: "Build subagent tasks[] for standalone review agents",
  params: {
    diff_path: {
      type: "string",
      description: "Absolute path from git_review_context details.diff_path",
    },
    source: {
      type: "string",
      description:
        "Diff ladder source from git_review_context (local or branch; staged/unstaged accepted as aliases for local)",
    },
    file_list: {
      type: "string[]",
      description: "Changed paths from git_review_context details.file_list",
    },
    local_layers: {
      type: "string[]",
      required: false,
      description: "From git_review_context details.local_layers when source is local",
    },
    test_output: {
      type: "string",
      required: false,
      description:
        "Captured test stdout/stderr (last 64 KiB) when has_test_files; omit if tests not run",
    },
    invariants: {
      type: "string[]",
      required: false,
      description:
        "Rules the change must keep, confirmed with the user; every reviewer tries to break each and reports held/broken/unchecked",
    },
    ledger_path: {
      type: "string",
      required: false,
      description:
        "From git_review_context details.ledger_path when details.ledger_exists: earlier rounds' findings and checked areas",
    },
    shards_path: {
      type: "string",
      required: false,
      description:
        "From git_review_context details.shards_path: build one task set per shard instead of one for the whole diff",
    },
  },
  progress: "Building review subagent tasks…",
  async execute(params) {
    const source = normalizeStandaloneReviewSource(params.source);
    if (!source) {
      return {
        text: `Invalid source: ${String(params.source)}`,
        isError: true,
      };
    }
    let result: ReturnType<typeof runGitReviewTasks>;
    try {
      result = runGitReviewTasks({
        diff_path: params.diff_path,
        source,
        file_list: params.file_list,
        local_layers: params.local_layers,
        test_output: params.test_output,
        invariants: params.invariants,
        ledger_path: params.ledger_path,
        shards_path: params.shards_path,
      });
    } catch (error) {
      return {
        text: `Could not build review tasks: ${error instanceof Error ? error.message : String(error)}`,
        isError: true,
      };
    }
    return {
      text: formatReviewTasks(result),
      details: result,
    };
  },
});

function normalizeStandaloneReviewSource(source: string): StandaloneReviewLegacySource | null {
  if (source === "local" || source === "branch" || source === "staged" || source === "unstaged") {
    return source;
  }
  return null;
}
