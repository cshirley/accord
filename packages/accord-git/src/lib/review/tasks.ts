/**
 * Build subagent task briefs for standalone review (Pi `/review` skill).
 */

import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import {
  buildShardedStandaloneReviewTasks,
  buildStandaloneReviewTasks,
  type StandaloneReviewLegacySource,
  type StandaloneReviewLocalLayer,
  type StandaloneReviewShard,
  type StandaloneReviewShardTask,
  type StandaloneReviewTask,
} from "@clive.shirley/accord-core/review/standalone.js";

/** Reads `shards.json` written by git_review_context; throws on any malformed entry. */
export function readReviewShards(shardsPath: string): StandaloneReviewShard[] {
  const parsed = JSON.parse(readFileSync(shardsPath, "utf8")) as { shards?: unknown };
  if (!Array.isArray(parsed.shards) || parsed.shards.length === 0) {
    throw new Error(`${shardsPath}: no shards`);
  }
  return parsed.shards.map((entry, position) => {
    const shard = entry as Partial<StandaloneReviewShard>;
    const valid =
      typeof shard.index === "number" &&
      Array.isArray(shard.files) &&
      shard.files.every((file) => typeof file === "string") &&
      typeof shard.diff_path === "string" &&
      isAbsolute(shard.diff_path);
    if (!valid) {
      throw new Error(`${shardsPath}: shard ${String(position + 1)} is malformed`);
    }
    return {
      index: shard.index,
      files: shard.files,
      diff_path: shard.diff_path,
    } as StandaloneReviewShard;
  });
}

export function runGitReviewTasks(input: {
  diff_path: string;
  source: StandaloneReviewLegacySource;
  file_list: string[];
  local_layers?: StandaloneReviewLocalLayer[];
  test_output?: string;
  invariants?: string[];
  ledger_path?: string;
  shards_path?: string;
}): { tasks: (StandaloneReviewTask | StandaloneReviewShardTask)[]; sharded: boolean } {
  const shared = {
    source: input.source,
    local_layers: input.local_layers,
    test_output: input.test_output,
    invariants: input.invariants,
    ledger_path: input.ledger_path,
    depth_rules: true,
  };
  if (input.shards_path) {
    const shards = readReviewShards(input.shards_path);
    return { tasks: buildShardedStandaloneReviewTasks({ ...shared, shards }), sharded: true };
  }
  const tasks = buildStandaloneReviewTasks({
    ...shared,
    diff_path: input.diff_path,
    file_list: input.file_list,
  });
  return { tasks, sharded: false };
}

export function formatReviewTasks(d: {
  tasks: { agent: string; task: string; shard?: number }[];
  sharded?: boolean;
}): string {
  const agents = [...new Set(d.tasks.map((task) => task.agent))].join(", ");
  const hasTestTask = d.tasks.some((task) => task.agent === "review-test");
  const shardCount = new Set(
    d.tasks.map((task) => task.shard).filter((shard) => shard !== undefined),
  ).size;
  const shardHint = d.sharded
    ? ` Sharded: ${String(shardCount)} shard(s); check each packet's files_reviewed against its task files.`
    : "";
  const waveHint = hasTestTask
    ? " When tests apply: run review-code + review-security first (omit review-test); after test_output exists, call again with test_output and spawn only review-test."
    : " Pass details.tasks to subagent in one parallel call.";
  return `Built ${String(d.tasks.length)} subagent task(s): ${agents}.${shardHint}${waveHint}`;
}
