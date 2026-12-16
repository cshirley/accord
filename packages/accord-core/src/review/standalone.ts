/**
 * Standalone diff review — core helpers for `/review` skill and `accord review`.
 */

import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { git, gitRoot, gitRun, isSecretFile } from "../git/helpers.js";
import { containsSecret } from "../state/redact.js";
import { extractReturnPacketFromSubagentResult } from "../subagent/result/packet.js";
import { err, ok, type Result } from "../types/result.js";

const TEST_FILE_PATTERN =
  /(?:\.(?:test|spec)\.|_test\.(?:go|rs)$|test_.*\.py$|_spec\.rb$|Test\.java$|Tests\.cs$|\/(?:test|__tests__|tests|spec)\/)/i;

/** Max bytes for optional orchestrator excerpt in tool/CLI text (not sent inline to reviewers). */
export const STANDALONE_REVIEW_MAX_DIFF_BYTES = 512 * 1024;
const MAX_TEST_OUTPUT_BYTES = 64 * 1024;

export const STANDALONE_REVIEW_DIFF_BASENAME = "diff.patch";

/**
 * Untracked config-like files whose name suggests a credential. Matched on the basename,
 * case-insensitively. Source files are never excluded by name (a new `verifyToken.ts` must be
 * reviewed); their content is scanned instead, like every other untracked file.
 */
const SECRET_NAME_PATTERN =
  /token|secret|passw(?:or)?d|credential|api[_-]?key|private[_-]?key|^\.envrc$|^\.netrc$|^\.npmrc$|^\.pypirc$|^\.pgpass$|auth\.json$|\.tfvars$|\.tfstate(?:\.backup)?$|^id_(?:rsa|dsa|ecdsa|ed25519)|\.p8$|\.jks$|\.ppk$|^kubeconfig|\.kubeconfig$|service[_-]?account.*\.json$|-sa\.json$/i;

/**
 * Program-source extensions, reviewed whatever their name (a `verifyToken.ts` is code); only a
 * content match keeps them out. Notes and shell scripts (`passwords.md`, `set-credentials.sh`)
 * are left to the name check: they often hold credentials in forms a content scan misses.
 */
const SOURCE_FILE_PATTERN =
  /\.(?:[cm]?[jt]sx?|py|go|rs|lua|rb|java|kts?|swift|c|cc|cpp|h|hpp|cs|php|scala|vue|svelte|astro|dart|exs?|erl|hs|ml|clj[cs]?|sql|html?|css|scss|less|zig|nim|jl|groovy|gradle|proto|graphql)$/i;

/**
 * Diff the bytes the repository stores. A textconv driver (sops, gpg) would otherwise put
 * decrypted content in a diff that leaves the machine, past the secret scan.
 */
const RAW_DIFF_FLAGS = ["--no-textconv", "--no-ext-diff", "--no-color"];

/** Untracked files above this size are listed, not diffed. */
export const STANDALONE_REVIEW_MAX_UNTRACKED_BYTES = 256 * 1024;
/** At most this many untracked files are diffed; the rest are listed as over budget. */
export const STANDALONE_REVIEW_MAX_UNTRACKED_FILES = 200;
/** At most this many untracked bytes in total are diffed. */
export const STANDALONE_REVIEW_MAX_UNTRACKED_TOTAL_BYTES = 2 * 1024 * 1024;

/** Per-worktree review state (snapshots, ledger) under the git dir: never committed. */
export const STANDALONE_REVIEW_STATE_DIRNAME = "accord-review";

/** Name check for untracked files. Source files always pass (their content is scanned instead). */
export function isLikelySecretPath(path: string): boolean {
  if (SOURCE_FILE_PATTERN.test(path)) {
    return false;
  }
  return isSecretFile(path.toLowerCase()) || SECRET_NAME_PATTERN.test(basename(path));
}

export type StandaloneReviewExcludedFile = {
  path: string;
  reason:
    | "secret-name"
    | "secret-content"
    | "too-large"
    | "over-budget"
    | "nested-repo"
    | "unreadable";
};

/**
 * A path for display in tool text or a terminal: C0 and C1 control characters and bidi controls
 * escaped, so a crafted name (ESC, CSI, OSC, CR, U+202E) can't rewrite or reorder the lines
 * around it.
 */
export function formatStandaloneReviewPath(path: string): string {
  let out = "";
  for (const char of path) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      out += `\\x${code.toString(16).padStart(2, "0")}`;
    } else if (isBidiControl(code)) {
      out += `\\u${code.toString(16).padStart(4, "0")}`;
    } else {
      out += char;
    }
  }
  return out;
}

function isBidiControl(code: number): boolean {
  return (
    code === 0x061c ||
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

/** Paths for display, escaped and comma-separated. */
export function formatStandaloneReviewPaths(paths: string[]): string {
  return paths.map(formatStandaloneReviewPath).join(", ");
}

/** Excluded files for display: escaped path plus reason. */
export function formatStandaloneReviewExcluded(files: StandaloneReviewExcludedFile[]): string {
  return files
    .map((file) => `${formatStandaloneReviewPath(file.path)} (${file.reason})`)
    .join(", ");
}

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

/** `--name-only -z` output: NUL-separated, so non-ASCII and odd names come back unquoted. */
function parseGitNameOnly(raw: string): string[] {
  return raw.split("\0").filter(Boolean);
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
  const staged = await git(["diff", ...RAW_DIFF_FLAGS, "--cached"], cwd);
  const unstaged = await git(["diff", ...RAW_DIFF_FLAGS], cwd);
  const local_layers: StandaloneReviewLocalLayer[] = [];
  if (staged.trim()) {
    local_layers.push("staged");
  }
  if (unstaged.trim()) {
    local_layers.push("unstaged");
  }
  const layerFiles = mergeUniquePaths(
    parseGitNameOnly(await git(["diff", "--cached", "--name-only", "-z"], cwd)),
    parseGitNameOnly(await git(["diff", "--name-only", "-z"], cwd)),
  );

  let hasHead = true;
  try {
    await git(["rev-parse", "HEAD"], cwd);
  } catch {
    hasHead = false;
  }

  if (hasHead) {
    const headDiff = await git(["diff", ...RAW_DIFF_FLAGS, "HEAD"], cwd);
    const headFiles = parseGitNameOnly(await git(["diff", "--name-only", "-z", "HEAD"], cwd));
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
async function untrackedFileDiff(root: string, path: string): Promise<string> {
  try {
    await gitRun(["diff", ...RAW_DIFF_FLAGS, "--no-index", "--", "/dev/null", path], root);
    return "";
  } catch (error) {
    const failure = error as { code?: number; stdout?: string };
    if (failure.code === 1 && typeof failure.stdout === "string") {
      return failure.stdout;
    }
    throw error;
  }
}

type UntrackedCandidate = { path: string; size: number; symlink: boolean };

/** Program source first, so build output and dependencies don't use up the file budget. */
function budgetOrder(a: UntrackedCandidate, b: UntrackedCandidate): number {
  return Number(!SOURCE_FILE_PATTERN.test(a.path)) - Number(!SOURCE_FILE_PATTERN.test(b.path));
}

/**
 * Untracked, non-ignored files, sorted out by name and size only (no file is read). Paths are
 * repository-relative: every call runs from the repository root. A file that can't be stat'ed
 * (removed meanwhile, unreadable directory) is listed as unreadable, not fatal.
 */
async function listUntrackedCandidates(root: string): Promise<{
  candidates: UntrackedCandidate[];
  excluded: StandaloneReviewExcludedFile[];
  /** Every untracked, non-ignored file (nested repositories left out). */
  files: string[];
}> {
  // LC_ALL=C: the unreadable-directory warning below is parsed, so it must not be translated.
  const { stdout, stderr } = await gitRun(
    ["ls-files", "--others", "--exclude-standard", "-z"],
    root,
    { env: { ...process.env, LC_ALL: "C" } },
  );
  const listed = stdout.split("\0").filter(Boolean);
  const candidates: UntrackedCandidate[] = [];
  const excluded: StandaloneReviewExcludedFile[] = unreadableDirectories(stderr).map((path) => ({
    path,
    reason: "unreadable",
  }));
  for (const path of listed) {
    if (path.endsWith("/")) {
      excluded.push({ path, reason: "nested-repo" });
      continue;
    }
    if (isLikelySecretPath(path)) {
      excluded.push({ path, reason: "secret-name" });
      continue;
    }
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(join(root, path));
    } catch {
      excluded.push({ path, reason: "unreadable" });
      continue;
    }
    if (stats.isFile() && stats.size > STANDALONE_REVIEW_MAX_UNTRACKED_BYTES) {
      excluded.push({ path, reason: "too-large" });
      continue;
    }
    candidates.push({ path, size: stats.size, symlink: stats.isSymbolicLink() });
  }
  return { candidates, excluded, files: listed.filter((path) => !path.endsWith("/")) };
}

/** `ls-files` warns `could not open directory 'x/': Permission denied` and skips the directory. */
function unreadableDirectories(stderr: string): string[] {
  return [...stderr.matchAll(/could not open directory '([^']+)'/g)].map((match) => match[1]);
}

/**
 * New-file diffs for the candidates, within the file and byte budget. Each file's content, and
 * then the diff git produced for it, is scanned for secrets; a hit is excluded and its content
 * goes nowhere. A symlink is never followed: its link text is what is scanned and diffed.
 */
async function readUntrackedDiffs(
  root: string,
  candidates: UntrackedCandidate[],
): Promise<{ raw_diff: string; files: string[]; excluded: StandaloneReviewExcludedFile[] }> {
  type Outcome = { diff: string } | { reason: StandaloneReviewExcludedFile["reason"] };
  const outcomes = new Map<string, Outcome>();
  let reviewedCount = 0;
  let totalBytes = 0;
  // Spend the budget on program source first; report in path order.
  for (const candidate of [...candidates].sort(budgetOrder)) {
    if (
      reviewedCount >= STANDALONE_REVIEW_MAX_UNTRACKED_FILES ||
      totalBytes + candidate.size > STANDALONE_REVIEW_MAX_UNTRACKED_TOTAL_BYTES
    ) {
      outcomes.set(candidate.path, { reason: "over-budget" });
      continue;
    }
    const outcome = await readUntrackedDiff(root, candidate);
    outcomes.set(candidate.path, outcome);
    if ("diff" in outcome && outcome.diff.trim()) {
      reviewedCount += 1;
      totalBytes += candidate.size;
    }
  }
  const parts: string[] = [];
  const files: string[] = [];
  const excluded: StandaloneReviewExcludedFile[] = [];
  for (const { path } of candidates) {
    const outcome = outcomes.get(path);
    if (outcome === undefined) continue;
    if ("reason" in outcome) {
      excluded.push({ path, reason: outcome.reason });
    } else if (outcome.diff.trim()) {
      parts.push(outcome.diff.trimEnd());
      files.push(path);
    }
  }
  return { raw_diff: parts.join("\n"), files, excluded };
}

async function readUntrackedDiff(
  root: string,
  candidate: UntrackedCandidate,
): Promise<{ diff: string } | { reason: StandaloneReviewExcludedFile["reason"] }> {
  const absolute = join(root, candidate.path);
  let diff: string;
  try {
    const content = candidate.symlink ? await readlink(absolute) : await readFile(absolute, "utf8");
    if (containsSecret(content)) {
      return { reason: "secret-content" };
    }
    diff = await untrackedFileDiff(root, candidate.path);
  } catch {
    return { reason: "unreadable" };
  }
  // The file may have changed between the read and the diff: scan what is passed on, with the
  // `+` markers removed so line-anchored patterns (`key: value`) still match.
  return containsSecret(diff.replace(/^\+/gm, "")) ? { reason: "secret-content" } : { diff };
}

function joinDiffs(...diffs: string[]): string {
  const present = diffs.map((diff) => diff.trimEnd()).filter(Boolean);
  return present.length > 0 ? `${present.join("\n")}\n` : "";
}

/** The repository root; every git call in a review runs from it, so paths are root-relative. */
const reviewRoot = (cwd: string): Promise<string> => gitRoot(cwd);

/**
 * Why the ladder found nothing to review. `excluded` lists untracked files left out; a missing
 * origin/HEAD is kept as `branch_error` so callers can still tell "nothing" from "broken".
 */
type StandaloneReviewEmpty = {
  excluded: StandaloneReviewExcludedFile[];
  branch_error?: unknown;
};

/** `untracked_all`: every untracked file now, reviewed or not (a since round carries the rest). */
type StandaloneReviewGathered = { untracked_all: string[] } & (
  | { kind: "diff"; diff: StandaloneReviewDiff }
  | { kind: "empty"; empty: StandaloneReviewEmpty }
);

/**
 * The branch step needs both refs. A missing one (no remote, `origin/HEAD` not set, unborn HEAD)
 * means "no branch step", not a failure; any other git error is a real failure and propagates.
 */
async function missingBranchRef(root: string): Promise<Error | undefined> {
  for (const ref of ["origin/HEAD", "HEAD"]) {
    try {
      await gitRun(["rev-parse", "--verify", "-q", `${ref}^{commit}`], root);
    } catch {
      return new Error(
        ref === "HEAD"
          ? "no commit on this branch to compare with origin/HEAD"
          : "no origin/HEAD to compare the branch with (no remote, or run `git remote set-head origin -a`)",
      );
    }
  }
  return undefined;
}

async function collectStandaloneReviewDiff(root: string): Promise<StandaloneReviewGathered> {
  const local = await collectLocalReviewDiff(root);
  const listing = await listUntrackedCandidates(root);
  const untracked_all = listing.files;

  if (local.raw_diff.trim() || local.file_list.length > 0) {
    const untracked = await readUntrackedDiffs(root, listing.candidates);
    const normalized_source: StandaloneReviewNormalizedSource = "local";
    return {
      kind: "diff",
      untracked_all,
      diff: {
        raw_diff: joinDiffs(local.raw_diff, untracked.raw_diff),
        file_list: mergeUniquePaths(local.file_list, untracked.files),
        normalized_source,
        source: resolveStandaloneReviewSourceAlias(normalized_source, local.local_layers),
        local_layers: local.local_layers,
        untracked: untracked.files,
        excluded: [...listing.excluded, ...untracked.excluded],
      },
    };
  }

  // No origin/HEAD (a new repo, no remote) skips this step; untracked files still get a review.
  let branchDiff = "";
  let branchFiles: string[] = [];
  const branchError = await missingBranchRef(root);
  if (branchError === undefined) {
    branchDiff = await git(["diff", ...RAW_DIFF_FLAGS, "origin/HEAD...HEAD"], root);
    branchFiles = parseGitNameOnly(
      await git(["diff", "--name-only", "-z", "origin/HEAD...HEAD"], root),
    );
  }

  if (branchDiff.trim() || branchFiles.length > 0) {
    return {
      kind: "diff",
      untracked_all,
      diff: {
        raw_diff: branchDiff,
        file_list: branchFiles,
        normalized_source: "branch",
        source: "branch",
        untracked: [],
        excluded: listing.excluded,
      },
    };
  }

  const untracked = await readUntrackedDiffs(root, listing.candidates);
  const excluded = [...listing.excluded, ...untracked.excluded];
  if (untracked.files.length > 0) {
    return {
      kind: "diff",
      untracked_all,
      diff: {
        raw_diff: joinDiffs(untracked.raw_diff),
        file_list: untracked.files,
        normalized_source: "local",
        source: "local",
        local_layers: [],
        untracked: untracked.files,
        excluded,
      },
    };
  }
  return {
    kind: "empty",
    untracked_all,
    empty: { excluded, ...(branchError !== undefined ? { branch_error: branchError } : {}) },
  };
}

function emptyLadderError(empty: StandaloneReviewEmpty): string {
  if (empty.excluded.length > 0) {
    return `No reviewable diff: only excluded untracked files (${formatStandaloneReviewExcluded(empty.excluded)}).`;
  }
  if (empty.branch_error !== undefined) {
    return `Failed to gather git diff: ${errorText(empty.branch_error)}`;
  }
  return "No diff found (local changes vs HEAD, or origin/HEAD...HEAD).";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Ladder: tracked local changes (plus untracked files) → branch vs origin/HEAD → untracked files
 * alone. Untracked files never hide a branch review on their own (stray scratch files are
 * common), and are not read at all when the branch step wins.
 */
export async function gatherStandaloneReviewDiff(
  cwd: string,
): Promise<Result<StandaloneReviewDiff>> {
  try {
    const gathered = await collectStandaloneReviewDiff(await reviewRoot(cwd));
    return gathered.kind === "diff" ? ok(gathered.diff) : err(emptyLadderError(gathered.empty));
  } catch (error) {
    return err(`Failed to gather git diff: ${errorText(error)}`);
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
 * alternates, so snapshots never add objects to the repository itself. The store is private
 * (0700): it holds copies of reviewed working-tree files.
 */
async function snapshotGitEnv(root: string, stateDir: string): Promise<NodeJS.ProcessEnv> {
  const store = join(stateDir, "objects");
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await mkdir(store, { recursive: true, mode: 0o700 });
  const repoObjects = resolve(
    root,
    (await git(["rev-parse", "--git-path", "objects"], root)).trim(),
  );
  return {
    ...process.env,
    LC_ALL: "C",
    GIT_OBJECT_DIRECTORY: store,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: repoObjects,
  };
}

/** git exits 0 after only warning about an unreadable directory, then leaves its files out. */
const UNREADABLE_WARNING = /permission denied|could not open directory/i;

/**
 * Settings for git calls on the temporary index: write it whole (no split index into the git
 * dir), and don't consult or update the fsmonitor daemon or the untracked cache.
 */
const SNAPSHOT_GIT_CONFIG = [
  "-c",
  "core.splitIndex=false",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.untrackedCache=false",
];

/** Paths per `git ls-tree` call when carrying entries forward (keeps argv short). */
const CARRY_CHUNK = 200;

/** Fails unless `since` is a tree hash present in the review store. */
async function checkSinceTree(
  root: string,
  stateDir: string,
  since: string,
): Promise<Result<NodeJS.ProcessEnv>> {
  if (!isReviewTreeHash(since)) {
    return err(`since must be a tree hash from an earlier git_review_context (got ${since})`);
  }
  const env = await snapshotGitEnv(root, stateDir);
  try {
    await gitRun(["cat-file", "-e", `${since}^{tree}`], root, { env });
  } catch {
    return err(
      `since tree ${since} is not in the review store (${stateDir}); run a full review instead`,
    );
  }
  return ok(env);
}

/**
 * Index entries (ls-tree format) from the `since` tree for untracked files this round did not
 * review, so a since delta shows nothing for them instead of a deletion. Only paths that are in
 * the `since` tree and not in the real index are looked up (`diff-index --diff-filter=D`), so the
 * cost follows the change, not the repository size.
 */
async function carriedEntries(
  root: string,
  env: NodeJS.ProcessEnv,
  since: string,
  unreviewedUntracked: string[],
): Promise<string[]> {
  if (unreviewedUntracked.length === 0) return [];
  const onlyInSince = new Set(
    parseGitNameOnly(
      (
        await gitRun(
          ["diff-index", "--cached", "--name-only", "-z", "--diff-filter=D", since],
          root,
          { env },
        )
      ).stdout,
    ),
  );
  const wanted = unreviewedUntracked.filter((path) => onlyInSince.has(path));
  const entries: string[] = [];
  for (let start = 0; start < wanted.length; start += CARRY_CHUNK) {
    const chunk = wanted.slice(start, start + CARRY_CHUNK);
    const exact = new Set(chunk);
    const listed = (
      await gitRun(["--literal-pathspecs", "ls-tree", "-r", "-z", since, "--", ...chunk], root, {
        env,
      })
    ).stdout;
    for (const entry of listed.split("\0")) {
      const tab = entry.indexOf("\t");
      // `<mode> blob <oid>\t<path>`: exact paths only (a pathspec can match a directory prefix).
      if (tab > 0 && entry.includes(" blob ") && exact.has(entry.slice(tab + 1))) {
        entries.push(entry);
      }
    }
  }
  return entries;
}

/**
 * Hash what this round reviewed into the review store and return the tree hash.
 *
 * The temporary index starts as a byte copy of the real index, so staged, intent-to-add,
 * conflicted, skip-worktree and `git rm --cached` paths are as the round's diff showed them, with
 * no whole-index listing held in memory. Then `update-index --add --remove --replace --stdin`
 * takes exact paths (never a pathspec, which would expand a tracked file now replaced by a
 * directory to the untracked files inside it): the working-tree side of each unstaged change
 * (`git diff --name-only` against the real index, which leaves out skip-worktree and
 * assume-unchanged entries; a deletion removes the entry, a conflict takes the working-tree
 * file) and the reviewed untracked files. On a since round, untracked files not reviewed this
 * round keep their entry from the `since` tree (`carryUntracked`). Nothing the round did not show
 * is read from disk; the user's index is never written.
 *
 * Known gap: the snapshot is taken after the diff, so an edit saved in between is recorded
 * without being reviewed.
 */
export async function snapshotStandaloneReviewTree(
  cwd: string,
  stateDir: string,
  reviewedUntracked: string[],
  options: { since?: string; carryUntracked?: string[] } = {},
): Promise<string> {
  const root = await reviewRoot(cwd);
  const env = await snapshotGitEnv(root, stateDir);
  const work = await mkdtemp(join(tmpdir(), "accord-review-snap-"));
  const tempIndex = join(work, "index");
  const indexEnv = { ...env, GIT_INDEX_FILE: tempIndex };
  try {
    const realIndex = resolve(
      root,
      (await gitRun(["rev-parse", "--git-path", "index"], root)).stdout.trim(),
    );
    try {
      await copyFile(realIndex, tempIndex);
      // Keep the real index's timestamp: git trusts an entry's stat data unless the entry is
      // "racy" (modified at or after the index was written), so a fresh timestamp on the copy
      // would let a same-size edit keep its old blob although `git diff` listed it.
      const { atime, mtime } = await stat(realIndex);
      await utimes(tempIndex, atime, mtime);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await gitRun(["read-tree", "--empty"], root, { env: indexEnv });
    }
    const unstaged = parseGitNameOnly((await gitRun(["diff", "--name-only", "-z"], root)).stdout);
    const paths = mergeUniquePaths(unstaged, reviewedUntracked);
    if (paths.length > 0) {
      const { stderr } = await gitRun(
        [...SNAPSHOT_GIT_CONFIG, "update-index", "--add", "--remove", "--replace", "-z", "--stdin"],
        root,
        { env: indexEnv, input: `${paths.join("\0")}\0` },
      );
      if (UNREADABLE_WARNING.test(stderr)) {
        throw new Error(
          `git update-index could not read part of the tree: ${stderr.slice(0, 200)}`,
        );
      }
    }
    if (options.since) {
      const carried = await carriedEntries(root, env, options.since, options.carryUntracked ?? []);
      if (carried.length > 0) {
        await gitRun([...SNAPSHOT_GIT_CONFIG, "update-index", "-z", "--index-info"], root, {
          env: indexEnv,
          input: `${carried.join("\0")}\0`,
        });
      }
    }
    const tree = (
      await gitRun([...SNAPSHOT_GIT_CONFIG, "write-tree"], root, { env: indexEnv })
    ).stdout.trim();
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
  const root = await reviewRoot(cwd);
  const checked = await checkSinceTree(root, stateDir, since);
  if (!checked.ok) {
    return checked;
  }
  const env = checked.value;
  try {
    const raw_diff = (await gitRun(["diff", ...RAW_DIFF_FLAGS, since, tree], root, { env })).stdout;
    const file_list = parseGitNameOnly(
      (await gitRun(["diff", "--name-only", "-z", since, tree], root, { env })).stdout,
    );
    return ok({ raw_diff, file_list });
  } catch (error) {
    return err(`Failed to diff review snapshots: ${errorText(error)}`);
  }
}

export async function prepareStandaloneReviewContext(
  cwd: string,
  options: { since?: string } = {},
): Promise<Result<StandaloneReviewPreparedContext>> {
  let root: string;
  let gathered: StandaloneReviewGathered;
  try {
    root = await reviewRoot(cwd);
    gathered = await collectStandaloneReviewDiff(root);
  } catch (error) {
    return err(`Failed to gather git diff: ${errorText(error)}`);
  }
  let base: StandaloneReviewDiff;
  if (gathered.kind === "diff") {
    base = gathered.diff;
  } else if (options.since) {
    // Fixes committed since the last round: the tree is clean (or origin/HEAD is missing), but
    // the delta isn't. Only "nothing to review" lands here; real git failures returned above.
    // Excluded untracked files are kept, so the report still says the review is incomplete.
    base = {
      raw_diff: "",
      file_list: [],
      normalized_source: "branch",
      source: "branch",
      untracked: [],
      excluded: gathered.empty.excluded,
    };
  } else {
    return err(emptyLadderError(gathered.empty));
  }

  let state_dir: string;
  let tree: string;
  try {
    state_dir = await resolveStandaloneReviewStateDir(root);
    if (options.since) {
      const checked = await checkSinceTree(root, state_dir, options.since);
      if (!checked.ok) {
        return checked;
      }
    } else {
      // A full review starts a new series: drop earlier snapshots (they may hold copies of files
      // since deleted or ignored). Only this round's tree is kept for the next `since`.
      await rm(join(state_dir, "objects"), { recursive: true, force: true });
    }
    const reviewedUntracked = base.untracked ?? [];
    const reviewedSet = new Set(reviewedUntracked);
    tree = await snapshotStandaloneReviewTree(root, state_dir, reviewedUntracked, {
      ...(options.since
        ? {
            since: options.since,
            carryUntracked: gathered.untracked_all.filter((path) => !reviewedSet.has(path)),
          }
        : {}),
    });
  } catch (error) {
    return err(`Failed to snapshot the working tree for review: ${errorText(error)}`);
  }

  let reviewed: StandaloneReviewDiff = base;
  if (options.since) {
    const delta = await diffStandaloneReviewSnapshots(root, state_dir, options.since, tree);
    if (!delta.ok) {
      return delta;
    }
    if (!delta.value.raw_diff.trim() && delta.value.file_list.length === 0) {
      return err(`No changes since the last review (tree ${options.since}).`);
    }
    reviewed = {
      ...base,
      raw_diff: delta.value.raw_diff,
      file_list: delta.value.file_list,
      untracked: (base.untracked ?? []).filter((path) => delta.value.file_list.includes(path)),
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
  /**
   * Append the depth rules (class, siblings_checked, evidence, files_reviewed). Standalone
   * callers set it; PR review keeps its own lens and return shape, so it leaves it off.
   */
  depth_rules?: boolean;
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
  return ` Earlier rounds of this review are recorded in \`${ledgerPath}\` (JSON: findings with their status, and areas already checked and found fine). Confirm that findings marked fixed really are fixed. Skip a finding marked accepted only when the code it flagged (its \`anchor\`) is unchanged; the same class at a new location, or in changed code, is a new finding. Spend your effort on code that changed since then.`;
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
  const depth = input.depth_rules ? `\n\n${STANDALONE_REVIEW_DEPTH_RULES}` : "";
  const tail = `${formatInvariantsSection(input.invariants)}${depth}`;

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
