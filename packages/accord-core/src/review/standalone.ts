/**
 * Standalone diff review — core helpers for `/review` skill and `accord review`.
 */

import { execFile as execFileCb } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { git, isSecretFile } from "../git/helpers.js";
import { extractReturnPacketFromSubagentResult } from "../subagent/result/packet.js";
import { err, ok, type Result } from "../types/result.js";

const TEST_FILE_PATTERN =
  /(?:\.(?:test|spec)\.|_test\.(?:go|rs)$|test_.*\.py$|_spec\.rb$|Test\.java$|Tests\.cs$|\/(?:test|__tests__|tests|spec)\/)/i;

/** Max bytes for optional orchestrator excerpt in tool/CLI text (not sent inline to reviewers). */
export const STANDALONE_REVIEW_MAX_DIFF_BYTES = 512 * 1024;
const MAX_TEST_OUTPUT_BYTES = 64 * 1024;

export const STANDALONE_REVIEW_DIFF_BASENAME = "diff.patch";

const execFile = promisify(execFileCb);
const GIT_MAX_BUFFER = 10 * 1024 * 1024;

/**
 * Untracked files with a credential-like name. They are never read into a review diff or a
 * review snapshot: an untracked file is often a token or key not yet in `.gitignore`.
 */
const SECRET_NAME_PATTERN =
  /token|secret|passw(?:or)?d|credential|api[_-]?key|private[_-]?key|\.netrc$|\.npmrc$|\.pypirc$|auth\.json$/i;

/** Untracked files above this size are listed, not diffed. */
export const STANDALONE_REVIEW_MAX_UNTRACKED_BYTES = 256 * 1024;

/** Per-worktree review state (snapshots, ledger) under the git dir: never committed. */
export const STANDALONE_REVIEW_STATE_DIRNAME = "accord-review";

export function isLikelySecretPath(path: string): boolean {
  return isSecretFile(path) || SECRET_NAME_PATTERN.test(basename(path));
}

export type StandaloneReviewExcludedFile = {
  path: string;
  reason: "secret-name" | "too-large" | "nested-repo";
};

export type StandaloneReviewLocalLayer = "staged" | "unstaged";

/** Ladder step for orchestrators (`local` merges staged + unstaged). */
export type StandaloneReviewNormalizedSource = "local" | "branch";

/** Backward-compatible `source` for callers that branched on staged/unstaged. */
export type StandaloneReviewLegacySource =
  | StandaloneReviewNormalizedSource
  | StandaloneReviewLocalLayer;

export type StandaloneReviewDiff = {
  /** Full raw diff from git for the resolved ladder step. */
  raw_diff: string;
  file_list: string[];
  /** Ladder step: uncommitted changes vs HEAD, or branch vs origin/HEAD. */
  normalized_source: StandaloneReviewNormalizedSource;
  /**
   * Legacy alias — `staged` / `unstaged` when a single local layer contributed,
   * otherwise `local` or `branch`. Prefer {@link normalized_source} for new code.
   */
  source: StandaloneReviewLegacySource;
  /** Present when {@link normalized_source} is `local`: which git diff layers contributed. */
  local_layers?: StandaloneReviewLocalLayer[];
  /** Untracked, non-ignored files diffed as new files (local reviews only). */
  untracked?: string[];
  /** Untracked files left out of the diff, with why. Review these by hand or `git add` them. */
  excluded?: StandaloneReviewExcludedFile[];
};

/** Migration helper for consumers that branched on pre-`local` ladder `source` values. */
export function resolveStandaloneReviewSourceAlias(
  normalized_source: StandaloneReviewNormalizedSource,
  local_layers?: StandaloneReviewLocalLayer[],
): StandaloneReviewLegacySource {
  if (normalized_source === "branch") {
    return "branch";
  }
  if (!local_layers || local_layers.length === 0) {
    return "local";
  }
  if (local_layers.length === 1) {
    return local_layers[0];
  }
  return "local";
}

const LABELED_STAGED_HEADER = "## ACCORD review: staged (git diff --cached)\n";
const LABELED_UNSTAGED_HEADER = "## ACCORD review: unstaged (git diff)\n";

export type StandaloneReviewPreparedContext = StandaloneReviewDiff & {
  /**
   * Tree hash of the working tree as reviewed (tracked + untracked, minus excluded files), stored
   * in the review state dir. Pass it as `since` next round to review only what changed.
   */
  tree: string;
  /** The `since` tree when this is a change-only review. */
  since?: string;
  /** Per-worktree review state dir (`<git-dir>/accord-review`): snapshots and the ledger. */
  state_dir: string;
  /** Absolute path to the full diff on disk. */
  diff_path: string;
  /** Temp directory containing {@link diff_path} — remove when review finishes. */
  temp_dir: string;
  /** Tail excerpt for human/tool display only. */
  excerpt: string;
  cleanup: () => Promise<void>;
};

export type StandaloneReviewTask = {
  agent: string;
  task: string;
};

export type StandaloneReviewFinding = {
  severity: string;
  message: string;
  agent?: string;
  file?: string;
  line?: number;
  /** The general pattern the finding is an instance of (depth rules). */
  class?: string;
};

export type StandaloneReviewAgentResult = {
  agent: string;
  exit_code: number;
  findings: StandaloneReviewFinding[];
  verdict?: string;
  error?: string;
};

export type StandaloneReviewReport = {
  agents: StandaloneReviewAgentResult[];
  formatted: string;
  counts: {
    simplification: number;
    quality: number;
    security: number;
    test_quality: number;
  };
};

export function isStandaloneReviewTestFile(filePath: string): boolean {
  return TEST_FILE_PATTERN.test(filePath);
}

/** Test command for standalone review — harness `test.command`, then `package.json` `scripts.test`. */
export async function resolveStandaloneReviewTestCommand(
  cwd: string,
  devConfig: { test?: { command?: string | null } } | null | undefined,
): Promise<string | null> {
  const harnessCommand = devConfig?.test?.command?.trim();
  if (harnessCommand) {
    return harnessCommand;
  }
  try {
    const raw = await readFile(join(cwd, "package.json"), "utf8");
    const pkg = JSON.parse(raw) as { scripts?: { test?: string } };
    const script = pkg.scripts?.test?.trim();
    return script ? script : null;
  } catch {
    return null;
  }
}

function parseGitNameOnly(raw: string): string[] {
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function mergeUniquePaths(...lists: string[][]): string[] {
  return [...new Set(lists.flat())];
}

function formatLabeledLocalDiff(
  staged: string,
  unstaged: string,
  local_layers: StandaloneReviewLocalLayer[],
): string {
  const parts: string[] = [];
  if (local_layers.includes("staged") && staged.trim()) {
    parts.push(`${LABELED_STAGED_HEADER}${staged.trimEnd()}`);
  }
  if (local_layers.includes("unstaged") && unstaged.trim()) {
    parts.push(`${LABELED_UNSTAGED_HEADER}${unstaged.trimEnd()}`);
  }
  return parts.join("\n\n");
}

/** Staged + unstaged vs HEAD; labeled layer sections when `git diff HEAD` is empty or HEAD is unborn. */
async function collectLocalReviewDiff(
  cwd: string,
): Promise<{ raw_diff: string; file_list: string[]; local_layers: StandaloneReviewLocalLayer[] }> {
  const staged = await git(["diff", "--cached"], cwd);
  const unstaged = await git(["diff"], cwd);
  const local_layers: StandaloneReviewLocalLayer[] = [];
  if (staged.trim()) {
    local_layers.push("staged");
  }
  if (unstaged.trim()) {
    local_layers.push("unstaged");
  }
  const layerFiles = mergeUniquePaths(
    parseGitNameOnly(await git(["diff", "--cached", "--name-only"], cwd)),
    parseGitNameOnly(await git(["diff", "--name-only"], cwd)),
  );

  let hasHead = true;
  try {
    await git(["rev-parse", "HEAD"], cwd);
  } catch {
    hasHead = false;
  }

  if (hasHead) {
    const headDiff = await git(["diff", "HEAD"], cwd);
    const headFiles = parseGitNameOnly(await git(["diff", "--name-only", "HEAD"], cwd));
    if (headDiff.trim() || headFiles.length > 0) {
      return {
        raw_diff: headDiff,
        file_list: headFiles.length > 0 ? headFiles : layerFiles,
        local_layers,
      };
    }
  }

  return {
    raw_diff: formatLabeledLocalDiff(staged, unstaged, local_layers),
    file_list: layerFiles,
    local_layers,
  };
}

/** `git diff --no-index` exits 1 when the files differ, which is always the case here. */
async function untrackedFileDiff(cwd: string, path: string): Promise<string> {
  try {
    await execFile("git", ["diff", "--no-index", "--", "/dev/null", path], {
      cwd,
      maxBuffer: GIT_MAX_BUFFER,
    });
    return "";
  } catch (error) {
    const failure = error as { code?: number; stdout?: string };
    if (failure.code === 1 && typeof failure.stdout === "string") {
      return failure.stdout;
    }
    throw error;
  }
}

/**
 * Untracked, non-ignored files as new-file diffs. Files with a credential-like name, large files
 * and nested repositories are listed in `excluded` and never read.
 */
async function collectUntrackedReviewDiff(cwd: string): Promise<{
  raw_diff: string;
  files: string[];
  excluded: StandaloneReviewExcludedFile[];
}> {
  const listed = (await git(["ls-files", "--others", "--exclude-standard", "-z"], cwd))
    .split("\0")
    .filter(Boolean);
  const parts: string[] = [];
  const files: string[] = [];
  const excluded: StandaloneReviewExcludedFile[] = [];
  for (const path of listed) {
    if (path.endsWith("/")) {
      excluded.push({ path, reason: "nested-repo" });
      continue;
    }
    if (isLikelySecretPath(path)) {
      excluded.push({ path, reason: "secret-name" });
      continue;
    }
    const stats = await lstat(join(cwd, path));
    if (stats.isFile() && stats.size > STANDALONE_REVIEW_MAX_UNTRACKED_BYTES) {
      excluded.push({ path, reason: "too-large" });
      continue;
    }
    const diff = await untrackedFileDiff(cwd, path);
    if (diff.trim()) {
      parts.push(diff.trimEnd());
      files.push(path);
    }
  }
  return { raw_diff: parts.join("\n"), files, excluded };
}

function joinDiffs(...diffs: string[]): string {
  const present = diffs.map((diff) => diff.trimEnd()).filter(Boolean);
  return present.length > 0 ? `${present.join("\n")}\n` : "";
}

/**
 * Ladder: tracked local changes (plus untracked files) → branch vs origin/HEAD → untracked files
 * alone. Untracked files never hide a branch review on their own: stray scratch files are common.
 */
export async function gatherStandaloneReviewDiff(
  cwd: string,
): Promise<Result<StandaloneReviewDiff>> {
  try {
    const local = await collectLocalReviewDiff(cwd);
    const untracked = await collectUntrackedReviewDiff(cwd);
    const untrackedFields = {
      untracked: untracked.files,
      excluded: untracked.excluded,
    };

    if (local.raw_diff.trim() || local.file_list.length > 0) {
      const normalized_source: StandaloneReviewNormalizedSource = "local";
      return ok({
        raw_diff: joinDiffs(local.raw_diff, untracked.raw_diff),
        file_list: mergeUniquePaths(local.file_list, untracked.files),
        normalized_source,
        source: resolveStandaloneReviewSourceAlias(normalized_source, local.local_layers),
        local_layers: local.local_layers,
        ...untrackedFields,
      });
    }

    // No origin/HEAD (a new repo, no remote) fails this step; untracked files still get a review.
    let branchDiff = "";
    let branchFiles: string[] = [];
    let branchError: unknown;
    try {
      branchDiff = await git(["diff", "origin/HEAD...HEAD"], cwd);
      branchFiles = parseGitNameOnly(await git(["diff", "--name-only", "origin/HEAD...HEAD"], cwd));
    } catch (error) {
      branchError = error;
    }

    if (branchDiff.trim() || branchFiles.length > 0) {
      return ok({
        raw_diff: branchDiff,
        file_list: branchFiles,
        normalized_source: "branch",
        source: "branch",
        excluded: untracked.excluded,
      });
    }

    if (untracked.files.length > 0) {
      return ok({
        raw_diff: joinDiffs(untracked.raw_diff),
        file_list: untracked.files,
        normalized_source: "local",
        source: "local",
        local_layers: [],
        ...untrackedFields,
      });
    }

    if (untracked.excluded.length > 0) {
      return err(
        `No reviewable diff: only excluded untracked files (${untracked.excluded.map((file) => file.path).join(", ")}).`,
      );
    }
    if (branchError !== undefined) {
      throw branchError;
    }
    return err("No diff found (local changes vs HEAD, or origin/HEAD...HEAD).");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return err(`Failed to gather git diff: ${message}`);
  }
}

export function excerptStandaloneReviewDiff(rawDiff: string): string {
  return truncateText(rawDiff, STANDALONE_REVIEW_MAX_DIFF_BYTES).text;
}

export async function writeStandaloneReviewDiffFile(
  rawDiff: string,
): Promise<{ diff_path: string; temp_dir: string; cleanup: () => Promise<void> }> {
  const temp_dir = await mkdtemp(join(tmpdir(), "accord-review-"));
  const diff_path = join(temp_dir, STANDALONE_REVIEW_DIFF_BASENAME);
  await writeFile(diff_path, rawDiff, "utf8");
  return {
    diff_path,
    temp_dir,
    cleanup: async () => {
      await rm(temp_dir, { recursive: true, force: true });
    },
  };
}

const TREE_HASH_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export function isReviewTreeHash(value: string): boolean {
  return TREE_HASH_PATTERN.test(value);
}

/** `<git-dir>/accord-review` for this worktree. */
export async function resolveStandaloneReviewStateDir(cwd: string): Promise<string> {
  const gitDir = (await git(["rev-parse", "--absolute-git-dir"], cwd)).trim();
  return join(gitDir, STANDALONE_REVIEW_STATE_DIRNAME);
}

/**
 * Git env that writes objects to the review store and reads the repo's own objects through
 * alternates, so snapshots never add objects to the repository itself.
 */
async function snapshotGitEnv(cwd: string, stateDir: string): Promise<NodeJS.ProcessEnv> {
  const store = join(stateDir, "objects");
  await mkdir(store, { recursive: true, mode: 0o700 });
  const repoObjects = resolve(cwd, (await git(["rev-parse", "--git-path", "objects"], cwd)).trim());
  return {
    ...process.env,
    LC_ALL: "C",
    GIT_OBJECT_DIRECTORY: store,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: repoObjects,
  };
}

async function gitWithEnv(args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await execFile("git", args, { cwd, env, maxBuffer: GIT_MAX_BUFFER });
  return stdout;
}

/**
 * Hash the working tree as reviewed (HEAD + every tracked and untracked change, minus `exclude`)
 * into the review store, and return the tree hash. Starts from HEAD, not the real index, so stat
 * data can't hide a same-size edit.
 */
export async function snapshotStandaloneReviewTree(
  cwd: string,
  stateDir: string,
  exclude: string[],
): Promise<string> {
  const env = await snapshotGitEnv(cwd, stateDir);
  const work = await mkdtemp(join(tmpdir(), "accord-review-snap-"));
  const indexEnv = { ...env, GIT_INDEX_FILE: join(work, "index") };
  try {
    let hasHead = true;
    try {
      await gitWithEnv(["rev-parse", "--verify", "-q", "HEAD"], cwd, indexEnv);
    } catch {
      hasHead = false;
    }
    await gitWithEnv(hasHead ? ["read-tree", "HEAD"] : ["read-tree", "--empty"], cwd, indexEnv);
    const excludes = exclude.map((path) => `:(exclude,literal)${path}`);
    await gitWithEnv(["add", "-A", "--", ".", ...excludes], cwd, indexEnv);
    const tree = (await gitWithEnv(["write-tree"], cwd, indexEnv)).trim();
    if (!isReviewTreeHash(tree)) {
      throw new Error(`snapshot gave no tree hash: ${tree.slice(0, 80)}`);
    }
    return tree;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** Diff between two review snapshots (`since` → `tree`). */
export async function diffStandaloneReviewSnapshots(
  cwd: string,
  stateDir: string,
  since: string,
  tree: string,
): Promise<Result<{ raw_diff: string; file_list: string[] }>> {
  if (!isReviewTreeHash(since)) {
    return err(`since must be a tree hash from an earlier git_review_context (got ${since})`);
  }
  const env = await snapshotGitEnv(cwd, stateDir);
  try {
    await gitWithEnv(["cat-file", "-e", `${since}^{tree}`], cwd, env);
  } catch {
    return err(
      `since tree ${since} is not in the review store (${stateDir}); run a full review instead`,
    );
  }
  const raw_diff = await gitWithEnv(["diff", since, tree], cwd, env);
  const file_list = parseGitNameOnly(
    await gitWithEnv(["diff", "--name-only", since, tree], cwd, env),
  );
  return ok({ raw_diff, file_list });
}

export async function prepareStandaloneReviewContext(
  cwd: string,
  options: { since?: string } = {},
): Promise<Result<StandaloneReviewPreparedContext>> {
  const gathered = await gatherStandaloneReviewDiff(cwd);
  if (!gathered.ok) {
    return gathered;
  }
  let state_dir: string;
  let tree: string;
  try {
    state_dir = await resolveStandaloneReviewStateDir(cwd);
    tree = await snapshotStandaloneReviewTree(
      cwd,
      state_dir,
      (gathered.value.excluded ?? []).map((file) => file.path),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return err(`Failed to snapshot the working tree for review: ${message}`);
  }

  let reviewed: StandaloneReviewDiff = gathered.value;
  if (options.since) {
    const delta = await diffStandaloneReviewSnapshots(cwd, state_dir, options.since, tree);
    if (!delta.ok) {
      return delta;
    }
    if (!delta.value.raw_diff.trim() && delta.value.file_list.length === 0) {
      return err(`No changes since the last review (tree ${options.since}).`);
    }
    reviewed = {
      ...gathered.value,
      raw_diff: delta.value.raw_diff,
      file_list: delta.value.file_list,
      untracked: (gathered.value.untracked ?? []).filter((path) =>
        delta.value.file_list.includes(path),
      ),
    };
  }

  const file = await writeStandaloneReviewDiffFile(reviewed.raw_diff);
  return ok({
    ...reviewed,
    tree,
    ...(options.since ? { since: options.since } : {}),
    state_dir,
    diff_path: file.diff_path,
    temp_dir: file.temp_dir,
    excerpt: excerptStandaloneReviewDiff(reviewed.raw_diff),
    cleanup: file.cleanup,
  });
}

/** One slice of a large local diff, reviewed by its own set of agents. */
export type StandaloneReviewShard = {
  index: number;
  files: string[];
  diff_path: string;
};

export type StandaloneReviewTaskInput = {
  /** Absolute path to full git diff (always written to a temp file). */
  diff_path: string;
  source: StandaloneReviewLegacySource;
  file_list: string[];
  local_layers?: StandaloneReviewLocalLayer[];
  test_output?: string;
  /**
   * Rules the change must keep, confirmed with the user. Every reviewer tries to break each one
   * and reports it as held, broken or unchecked.
   */
  invariants?: string[];
  /** Earlier rounds' findings and checked areas (JSON). Reviewers check fixes and skip known items. */
  ledger_path?: string;
  /** Set when this task covers one shard of a larger diff. */
  shard?: { index: number; total: number; other_files: string[] };
};

/**
 * Asked of every reviewer. Findings name their class and the siblings checked, so one round
 * finds every instance of a pattern instead of one per round, and `files_reviewed` makes
 * coverage checkable.
 */
const STANDALONE_REVIEW_DEPTH_RULES =
  "Depth rules: for every critical or warning finding, add `class` (the general pattern, for example 'agent-controlled text parsed as a UI marker') and `siblings_checked` (every other place in the repository with the same pattern that you checked, each with its verdict); report broken siblings as findings of their own. Give each critical or warning finding a concrete failure scenario in `evidence` (inputs or state, then the wrong result). At the end of the return packet add a top-level `files_reviewed` array: the changed paths you actually read.";

function formatInvariantsSection(invariants: string[] | undefined): string {
  const rules = (invariants ?? []).map((rule) => rule.trim()).filter(Boolean);
  if (rules.length === 0) {
    return "";
  }
  const listed = rules.map((rule, index) => `${String(index + 1)}. ${rule}`).join("\n");
  return `\n\nInvariants this change must keep:\n${listed}\nTry to break each invariant in the code you review. In the return packet add \`invariants\`: one entry per invariant, \`{ "id": <number>, "status": "held" | "broken" | "unchecked", "evidence": "<what you checked, or the failing input>" }\`. A broken invariant is also a finding.`;
}

function formatLedgerSection(ledgerPath: string | undefined): string {
  if (!ledgerPath?.trim()) {
    return "";
  }
  return ` Earlier rounds of this review are recorded in \`${ledgerPath}\` (JSON: findings with their status, and areas already checked and found fine). Confirm that findings marked fixed really are fixed, do not report again findings marked accepted, and spend your effort on code that changed since then.`;
}

function formatShardSection(shard: StandaloneReviewTaskInput["shard"]): string {
  if (!shard) {
    return "";
  }
  const others = shard.other_files.join(", ") || "(none)";
  return ` This is shard ${String(shard.index)} of ${String(shard.total)}: review only its files in depth. The other shards hold: \`${others}\`; read them only for cross-file context.`;
}

export function buildStandaloneReviewTasks(
  input: StandaloneReviewTaskInput,
): StandaloneReviewTask[] {
  const fileList = input.file_list.join(", ") || "(none)";
  const normalized_source: StandaloneReviewNormalizedSource =
    input.source === "branch" ? "branch" : "local";
  const diffSection = formatStandaloneReviewDiffSection(
    input.diff_path,
    normalized_source,
    input.local_layers,
  );
  const context = `${formatLedgerSection(input.ledger_path)}${formatShardSection(input.shard)}`;
  const tail = `${formatInvariantsSection(input.invariants)}\n\n${STANDALONE_REVIEW_DEPTH_RULES}`;

  const codeBrief = (role: string) =>
    `${role} Changed files: \`${fileList}\`. ${diffSection}${context}${tail}`;

  const testOutput = input.test_output?.trim() || "(not run)";

  const tasks: StandaloneReviewTask[] = [
    {
      agent: "review-code",
      task: codeBrief(
        "Review the following diff. There is no spec or plan — skip the Drift section entirely. Apply **Existing patterns / local consistency** from review-code (targeted grep/find; advisory unless clear duplicate).",
      ),
    },
    {
      agent: "review-security",
      task: codeBrief(
        "Review the following diff for security issues (OWASP A01–A10). There is no spec or plan — infer intent from the diff only. Flag only security-relevant issues; general correctness belongs to review-code.",
      ),
    },
  ];

  const hasTests = input.file_list.some(isStandaloneReviewTestFile);
  if (hasTests) {
    tasks.push({
      agent: "review-test",
      task: `${codeBrief(
        "Review test quality in the following diff. `mode: post-impl`. There is no spec — skip Check 1 (per-AC adversarial analysis against spec ACs), Check 3/3b (AC negation and inventory), and Check 7 (spec contract). Run Checks 1b, 2, 4, 5, and 6 on changed tests.",
      )}\n\nTest output:\n${testOutput}`,
    });
  }

  return tasks;
}

export type StandaloneReviewShardTask = StandaloneReviewTask & {
  shard: number;
  /** The files assigned to this task, for the `files_reviewed` coverage check. */
  files: string[];
};

/** One task set per shard; review-test only for shards that hold test files. */
export function buildShardedStandaloneReviewTasks(
  input: Omit<StandaloneReviewTaskInput, "diff_path" | "file_list" | "shard"> & {
    shards: StandaloneReviewShard[];
  },
): StandaloneReviewShardTask[] {
  const { shards, ...rest } = input;
  return shards.flatMap((shard) =>
    buildStandaloneReviewTasks({
      ...rest,
      diff_path: shard.diff_path,
      file_list: shard.files,
      shard: {
        index: shard.index,
        total: shards.length,
        other_files: shards.filter((other) => other !== shard).flatMap((other) => other.files),
      },
    }).map((task) => ({ ...task, shard: shard.index, files: shard.files })),
  );
}

function formatStandaloneReviewDiffSection(
  diffPath: string,
  normalized_source: StandaloneReviewNormalizedSource,
  local_layers?: StandaloneReviewLocalLayer[],
): string {
  const layerText =
    normalized_source === "local" && local_layers && local_layers.length > 0
      ? `, local_layers: ${local_layers.join("+")}`
      : "";
  const artifactNote =
    normalized_source === "local" && local_layers && local_layers.length > 1
      ? " Artifact is a single `git diff HEAD` patch when non-empty; otherwise labeled staged/unstaged sections. Unstaged hunks may include secrets not meant for review — treat as sensitive."
      : "";
  return `Read the full diff from \`${diffPath}\` (git diff output, normalized_source: ${normalized_source}${layerText}).${artifactNote} Do not rely on inline excerpts.`;
}

/** True when both staged and unstaged layers contribute to a local review payload. */
export function standaloneReviewIncludesUnstagedLayer(
  local_layers?: StandaloneReviewLocalLayer[],
): boolean {
  return Boolean(local_layers?.includes("unstaged"));
}

export function parseStandaloneReviewAgentResult(
  agent: string,
  spawnResult: { exitCode: number; parsedReturn?: unknown; output?: string; stderr?: string },
): StandaloneReviewAgentResult {
  const packet =
    spawnResult.parsedReturn && typeof spawnResult.parsedReturn === "object"
      ? (spawnResult.parsedReturn as Record<string, unknown>)
      : extractReturnPacketFromSubagentResult({
          exitCode: spawnResult.exitCode,
          parsedReturn: spawnResult.parsedReturn,
          output: spawnResult.output,
          stderr: spawnResult.stderr,
        });

  const findings = extractFindings(packet, agent);
  const verdict = typeof packet?.verdict === "string" ? packet.verdict : undefined;

  return {
    agent,
    exit_code: spawnResult.exitCode,
    findings,
    verdict,
    ...(spawnResult.exitCode !== 0
      ? {
          error:
            typeof spawnResult.stderr === "string" && spawnResult.stderr.trim()
              ? spawnResult.stderr.trim()
              : "subagent exited with non-zero status",
        }
      : {}),
  };
}

export function synthesizeStandaloneReviewReport(
  agents: StandaloneReviewAgentResult[],
): StandaloneReviewReport {
  const allFindings = agents.flatMap((agentResult) => agentResult.findings);

  const critical = allFindings.filter((finding) => isSeverity(finding, "critical"));
  const warnings = allFindings.filter((finding) => isSeverity(finding, "warning"));
  const suggestions = allFindings.filter((finding) => isSeverity(finding, "suggestion"));

  const securityAgent = agents.find((agentResult) => agentResult.agent === "review-security");
  const testAgent = agents.find((agentResult) => agentResult.agent === "review-test");

  const securityFindings = securityAgent?.findings ?? [];
  const testFindings = testAgent?.findings ?? [];

  const counts = {
    simplification: suggestions.length,
    quality: critical.length + warnings.length,
    security: securityFindings.filter((finding) => !isSeverity(finding, "suggestion")).length,
    test_quality: testFindings.filter((finding) => !isSeverity(finding, "suggestion")).length,
  };

  const lines: string[] = ["## Review", ""];

  lines.push("### Critical", formatFindingBlock(critical), "");
  lines.push("### Warnings", formatFindingBlock(warnings), "");
  lines.push("### Suggestions", formatFindingBlock(suggestions), "");
  lines.push(
    "### Security",
    securityFindings.length > 0
      ? formatFindingBlock(securityFindings)
      : "No security issues found.",
    "",
  );

  if (testAgent) {
    lines.push(
      "### Test Quality",
      testFindings.length > 0 ? formatFindingBlock(testFindings) : "No test issues found.",
      "",
    );
  }

  const failed = agents.filter((agentResult) => agentResult.exit_code !== 0);
  if (failed.length > 0) {
    lines.push(
      "### Agent failures",
      failed
        .map((agentResult) => `- ${agentResult.agent}: ${agentResult.error ?? "failed"}`)
        .join("\n"),
      "",
    );
  }

  lines.push(
    "---",
    `Simplification opportunities: ${String(counts.simplification)}`,
    `Quality issues: ${String(counts.quality)}`,
    `Security issues: ${String(counts.security)}`,
    `Test quality issues: ${String(testAgent ? counts.test_quality : 0)}`,
  );

  return {
    agents,
    formatted: lines.join("\n"),
    counts,
  };
}

function extractFindings(
  packet: Record<string, unknown> | null,
  agent: string,
): StandaloneReviewFinding[] {
  if (!packet || !Array.isArray(packet.findings)) {
    return [];
  }

  return packet.findings
    .filter(
      (entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object",
    )
    .map((entry) => ({
      severity: typeof entry.severity === "string" ? entry.severity : "warning",
      message:
        typeof entry.message === "string"
          ? entry.message
          : typeof entry.issue === "string"
            ? entry.issue
            : typeof entry.summary === "string"
              ? entry.summary
              : JSON.stringify(entry),
      file: typeof entry.file === "string" ? entry.file : undefined,
      line: typeof entry.line === "number" ? entry.line : undefined,
      ...(typeof entry.class === "string" && entry.class.trim()
        ? { class: entry.class.trim() }
        : {}),
      agent,
    }));
}

function isSeverity(finding: StandaloneReviewFinding, severity: string): boolean {
  return finding.severity.toLowerCase() === severity;
}

function formatFindingBlock(findings: StandaloneReviewFinding[]): string {
  if (findings.length === 0) {
    return "(none)";
  }
  return findings
    .map((finding) => {
      const location = formatFindingLocation(finding);
      const prefix = location ? ` ${location}` : "";
      const kind = finding.class ? ` [class: ${finding.class}]` : "";
      return `- **${finding.agent ?? "review"}** (${finding.severity})${prefix}: ${finding.message}${kind}`;
    })
    .join("\n");
}

function formatFindingLocation(finding: StandaloneReviewFinding): string {
  if (!finding.file) {
    return "";
  }
  const line =
    finding.line !== undefined && Number.isFinite(finding.line) ? `:${String(finding.line)}` : "";
  return `\`${finding.file}${line}\``;
}

function truncateText(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes <= maxBytes) {
    return { text, truncated: false };
  }
  const buf = Buffer.from(text, "utf8");
  const tail = buf.subarray(buf.length - maxBytes).toString("utf8");
  return { text: `${tail}\n…(truncated)`, truncated: true };
}

export function truncateStandaloneTestOutput(text: string): string {
  return truncateText(text, MAX_TEST_OUTPUT_BYTES).text;
}
