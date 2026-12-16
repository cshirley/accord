/**
 * git_review_context implementation
 */

import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadDevHarnessConfig } from "@clive.shirley/accord-core/config/index.js";
import {
  planPrShards,
  splitDiffByFile,
  writePrShardFiles,
} from "@clive.shirley/accord-core/review/pr.js";
import {
  formatStandaloneReviewExcluded,
  formatStandaloneReviewPaths,
  isStandaloneReviewTestFile,
  prepareStandaloneReviewContext,
  resolveStandaloneReviewSourceAlias,
  resolveStandaloneReviewTestCommand,
  type StandaloneReviewExcludedFile,
  type StandaloneReviewShard,
  standaloneReviewIncludesUnstagedLayer,
} from "@clive.shirley/accord-core/review/standalone.js";
import { gitRoot } from "../git.js";

/** Ledger of earlier rounds, kept with the snapshots under the git dir. */
export const REVIEW_LEDGER_BASENAME = "ledger.json";
export const REVIEW_SHARDS_BASENAME = "shards.json";

export function formatReviewContext(d: {
  source: string;
  normalized_source: string;
  repo_root: string;
  file_list: string[];
  diff_path: string;
  temp_dir: string;
  excerpt: string;
  test_command: string | null;
  has_test_files: boolean;
  includes_unstaged: boolean;
  tree?: string;
  since?: string;
  ledger_path?: string;
  ledger_exists?: boolean;
  untracked?: string[];
  excluded?: StandaloneReviewExcludedFile[];
  shards?: StandaloneReviewShard[];
  shards_path?: string;
  shard_note?: string;
}): string {
  const lines: string[] = [
    `Source: ${d.source}`,
    `Normalized source: ${d.normalized_source}`,
    `Repo root: ${d.repo_root}`,
    `Files (${String(d.file_list.length)}): ${formatStandaloneReviewPaths(d.file_list) || "(none)"}`,
    `Diff file: ${d.diff_path}`,
    `Temp dir (delete when review finishes): ${d.temp_dir}`,
  ];
  if (d.tree) {
    lines.push(`Snapshot tree (pass as since next round): ${d.tree}`);
  }
  if (d.since) {
    lines.push(`Change-only review: since tree ${d.since}`);
  }
  if (d.ledger_path) {
    lines.push(`Ledger: ${d.ledger_path}${d.ledger_exists ? "" : " (none yet)"}`);
  }
  if (d.untracked && d.untracked.length > 0) {
    lines.push(
      `Untracked files included as new files: ${formatStandaloneReviewPaths(d.untracked)}`,
    );
  }
  if (d.excluded && d.excluded.length > 0) {
    lines.push(
      `Security review incomplete: ${String(d.excluded.length)} untracked file(s) not reviewed or passed on: ${formatStandaloneReviewExcluded(d.excluded)}`,
    );
  }
  if (d.shards && d.shards.length > 1) {
    lines.push(
      `Shards: ${String(d.shards.length)} (${d.shards_path ?? ""}); pass shards_path to git_review_tasks`,
    );
  }
  if (d.shard_note) {
    lines.push(d.shard_note);
  }
  if (d.includes_unstaged) {
    lines.push(
      "Warning: local review includes unstaged hunks — review agents receive uncommitted working-tree content.",
    );
  }
  if (d.has_test_files) {
    lines.push(
      d.test_command
        ? `Test command: ${d.test_command}`
        : "Test command: (not configured — set AGENTS.md test.command or package.json scripts.test)",
    );
  }
  lines.push("", "Excerpt (orchestrator only — reviewers read diff file):", d.excerpt);
  return lines.join("\n");
}

/**
 * Split a large diff into shards (same planner as PR review: reviewers go less deep the more
 * they are given). Returns no shards when one reviewer set is enough.
 */
async function planReviewShards(
  rawDiff: string,
  tempDir: string,
): Promise<{ shards?: StandaloneReviewShard[]; shards_path?: string; shard_note?: string }> {
  const files = splitDiffByFile(rawDiff);
  if (files.length === 0) {
    return {};
  }
  try {
    const plan = planPrShards(files);
    if (plan.shards.length <= 1) {
      return {};
    }
    const paths = await writePrShardFiles(join(tempDir, "shards"), files, plan);
    const shards = plan.shards.map((shard, index) => ({
      index: shard.index,
      files: shard.files,
      diff_path: paths[index] ?? "",
    }));
    const shards_path = join(tempDir, REVIEW_SHARDS_BASENAME);
    await writeFile(shards_path, `${JSON.stringify({ shards }, null, 2)}\n`, "utf8");
    return {
      shards,
      shards_path,
      ...(plan.skipped.length > 0
        ? {
            shard_note: `Generated files listed, not reviewed: ${formatStandaloneReviewPaths(plan.skipped)}`,
          }
        : {}),
    };
  } catch (error) {
    // A file in both the staged and unstaged sections breaks the partition: review unsharded.
    const message = error instanceof Error ? error.message : String(error);
    return { shard_note: `Not sharded (${message}); review the full diff.` };
  }
}

export async function runGitReviewContext(cwd: string, options: { since?: string } = {}) {
  const root = await gitRoot(cwd, undefined);

  const since = options.since?.trim() || undefined;
  const prepared = await prepareStandaloneReviewContext(root, since ? { since } : {});
  if (!prepared.ok) {
    return {
      text: prepared.error,
      details: { empty: true, error: prepared.error },
    };
  }

  const devConfig = loadDevHarnessConfig(root);
  const test_command = await resolveStandaloneReviewTestCommand(root, devConfig);
  const has_test_files = prepared.value.file_list.some(isStandaloneReviewTestFile);

  const source_alias = resolveStandaloneReviewSourceAlias(
    prepared.value.normalized_source,
    prepared.value.local_layers,
  );
  const ledger_path = join(prepared.value.state_dir, REVIEW_LEDGER_BASENAME);
  const sharding = await planReviewShards(prepared.value.raw_diff, prepared.value.temp_dir);

  const details = {
    repo_root: root,
    normalized_source: prepared.value.normalized_source,
    source: prepared.value.source,
    source_alias,
    local_layers: prepared.value.local_layers,
    includes_unstaged: standaloneReviewIncludesUnstagedLayer(prepared.value.local_layers),
    file_list: prepared.value.file_list,
    diff_path: prepared.value.diff_path,
    temp_dir: prepared.value.temp_dir,
    excerpt: prepared.value.excerpt,
    test_command,
    has_test_files,
    tree: prepared.value.tree,
    ...(prepared.value.since ? { since: prepared.value.since } : {}),
    state_dir: prepared.value.state_dir,
    ledger_path,
    ledger_exists: existsSync(ledger_path),
    untracked: prepared.value.untracked ?? [],
    excluded: prepared.value.excluded ?? [],
    ...sharding,
  };

  return {
    text: formatReviewContext(details),
    details,
  };
}
