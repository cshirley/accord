import { describe, expect, test } from "bun:test";
import { execFile as execFileCb } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gitRun } from "../src/git/helpers.js";
import { buildPrReviewTasks, planPrShards, splitDiffByFile } from "../src/review/pr.js";
import {
  buildShardedStandaloneReviewTasks,
  buildStandaloneReviewTasks,
  excerptStandaloneReviewDiff,
  formatStandaloneReviewExcluded,
  formatStandaloneReviewPath,
  formatStandaloneReviewPaths,
  gatherStandaloneReviewDiff,
  isLikelySecretPath,
  isStandaloneReviewTestFile,
  parseStandaloneReviewAgentResult,
  prepareStandaloneReviewContext,
  resolveStandaloneReviewSourceAlias,
  resolveStandaloneReviewTestCommand,
  STANDALONE_REVIEW_MAX_DIFF_BYTES,
  STANDALONE_REVIEW_MAX_UNTRACKED_BYTES,
  STANDALONE_REVIEW_MAX_UNTRACKED_FILES,
  STANDALONE_REVIEW_MAX_UNTRACKED_TOTAL_BYTES,
  synthesizeStandaloneReviewReport,
  writeStandaloneReviewDiffFile,
} from "../src/review/standalone.js";

const execFile = promisify(execFileCb);

async function runGit(cwd: string, args: string[]): Promise<void> {
  await execFile("git", args, { cwd });
}

async function runGitCapture(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFile("git", args, { cwd });
  return stdout;
}

async function ensureOriginHeadSymref(repoDir: string): Promise<void> {
  await runGit(repoDir, ["fetch", "origin"]);
  await runGit(repoDir, ["remote", "set-head", "origin", "-a"]);
}

async function createBareTestRepo(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "accord-review-git-"));
  await runGit(dir, ["init", "-b", "main"]);
  await runGit(dir, ["config", "user.email", "test@example.com"]);
  await runGit(dir, ["config", "user.name", "Accord Test"]);
  return {
    dir,
    cleanup: async () => {
      await rm(dir, { recursive: true, force: true });
    },
  };
}

describe("standalone review", () => {
  test("isStandaloneReviewTestFile matches core regex", () => {
    expect(isStandaloneReviewTestFile("src/foo.test.ts")).toBe(true);
    expect(isStandaloneReviewTestFile("pkg/__tests__/bar.ts")).toBe(true);
    expect(isStandaloneReviewTestFile("src/foo.ts")).toBe(false);
  });

  test("resolveStandaloneReviewTestCommand prefers harness test.command", async () => {
    const customPkgDir = await mkdtemp(join(tmpdir(), "accord-review-pkg-"));
    try {
      await writeFile(
        join(customPkgDir, "package.json"),
        JSON.stringify({ scripts: { test: "node --test" } }),
        "utf8",
      );
      await expect(
        resolveStandaloneReviewTestCommand(customPkgDir, { test: { command: "bun test custom" } }),
      ).resolves.toBe("bun test custom");
      await expect(
        resolveStandaloneReviewTestCommand(customPkgDir, { test: { command: "  " } }),
      ).resolves.toBe("node --test");
      await expect(resolveStandaloneReviewTestCommand(customPkgDir, null)).resolves.toBe(
        "node --test",
      );
    } finally {
      await rm(customPkgDir, { recursive: true, force: true });
    }
    const noScriptDir = await mkdtemp(join(tmpdir(), "accord-review-noscript-"));
    try {
      await writeFile(join(noScriptDir, "package.json"), JSON.stringify({ scripts: {} }), "utf8");
      await expect(resolveStandaloneReviewTestCommand(noScriptDir, null)).resolves.toBeNull();
    } finally {
      await rm(noScriptDir, { recursive: true, force: true });
    }
  });

  test("buildStandaloneReviewTasks always references diff_path", () => {
    const diffPath = "/tmp/accord-review-abc/diff.patch";
    const tasks = buildStandaloneReviewTasks({
      diff_path: diffPath,
      source: "local",
      file_list: ["a.ts"],
      local_layers: ["staged", "unstaged"],
    });
    expect(tasks.map((task) => task.agent)).toEqual(["review-code", "review-security"]);
    expect(tasks[0].task).toContain(diffPath);
    expect(tasks[0].task).toContain("normalized_source: local");
    expect(tasks[0].task).toContain("local_layers: staged+unstaged");
    expect(tasks[0].task).toContain("Existing patterns / local consistency");
    expect(tasks[0].task).not.toContain("Diff:\n\n");
  });

  test("writeStandaloneReviewDiffFile writes full raw diff", async () => {
    const { diff_path, temp_dir, cleanup } = await writeStandaloneReviewDiffFile("diff body");
    const onDisk = await readFile(diff_path, "utf8");
    expect(onDisk).toBe("diff body");
    await cleanup();
    await expect(readFile(diff_path, "utf8")).rejects.toThrow();
    await rm(temp_dir, { recursive: true, force: true }).catch(() => {});
  });

  test("prepareStandaloneReviewContext returns temp diff path", async () => {
    const repo = await createBareTestRepo();
    try {
      await writeFile(join(repo.dir, "a.txt"), "v1\n", "utf8");
      await runGit(repo.dir, ["add", "a.txt"]);
      await runGit(repo.dir, ["commit", "-m", "init"]);
      await writeFile(join(repo.dir, "a.txt"), "v2\n", "utf8");
      const result = await prepareStandaloneReviewContext(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.diff_path).toContain("diff.patch");
      expect(await readFile(result.value.diff_path, "utf8")).toContain("+v2");
      expect(result.value.tree).toMatch(/^[0-9a-f]{40}$/);
      await result.value.cleanup();
    } finally {
      await repo.cleanup();
    }
  });

  test("prepareStandaloneReviewContext reports an empty repo state", async () => {
    const repo = await createBareTestRepo();
    try {
      await writeFile(join(repo.dir, "a.txt"), "v1\n", "utf8");
      await runGit(repo.dir, ["add", "a.txt"]);
      await runGit(repo.dir, ["commit", "-m", "init"]);
      const result = await prepareStandaloneReviewContext(repo.dir);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain("Failed to gather git diff");
    } finally {
      await repo.cleanup();
    }
  });

  test("parseStandaloneReviewAgentResult maps issue to message", () => {
    const result = parseStandaloneReviewAgentResult("review-code", {
      exitCode: 0,
      parsedReturn: {
        verdict: "issues",
        findings: [{ severity: "warning", issue: "unused var", file: "x.ts", line: 3 }],
      },
    });
    expect(result.findings[0]?.message).toBe("unused var");
    expect(result.findings[0]?.file).toBe("x.ts");
    expect(result.findings[0]?.line).toBe(3);
  });

  test("synthesizeStandaloneReviewReport formats file:line and omits test section when absent", () => {
    const report = synthesizeStandaloneReviewReport([
      {
        agent: "review-code",
        exit_code: 0,
        findings: [
          {
            severity: "warning",
            message: "nit",
            agent: "review-code",
            file: "src/a.ts",
            line: 10,
          },
        ],
      },
      { agent: "review-security", exit_code: 0, findings: [] },
    ]);
    expect(report.formatted).toContain("`src/a.ts:10`");
    expect(report.formatted).not.toContain("### Test Quality");
    expect(report.counts.quality).toBe(1);
  });

  test("synthesizeStandaloneReviewReport includes agent failures", () => {
    const report = synthesizeStandaloneReviewReport([
      {
        agent: "review-code",
        exit_code: 1,
        findings: [],
        error: "spawn failed",
      },
    ]);
    expect(report.formatted).toContain("### Agent failures");
    expect(report.formatted).toContain("review-code");
  });

  test("truncateStandaloneTestOutput caps test output", async () => {
    const { truncateStandaloneTestOutput } = await import("../src/review/standalone.js");
    const long = "x".repeat(70 * 1024);
    expect(Buffer.byteLength(truncateStandaloneTestOutput(long), "utf8")).toBeLessThanOrEqual(
      64 * 1024 + 32,
    );
  });

  test("excerptStandaloneReviewDiff caps excerpt bytes", () => {
    const long = "x".repeat(600 * 1024);
    expect(Buffer.byteLength(excerptStandaloneReviewDiff(long), "utf8")).toBeLessThanOrEqual(
      STANDALONE_REVIEW_MAX_DIFF_BYTES + 32,
    );
  });

  test("prepareStandaloneReviewContext preserves local_layers from gather", async () => {
    const repo = await createBareTestRepo();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v1\n", "utf8");
      await runGit(repo.dir, ["add", "tracked.txt"]);
      await runGit(repo.dir, ["commit", "-m", "init"]);
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      await runGit(repo.dir, ["add", "tracked.txt"]);
      await writeFile(join(repo.dir, "tracked.txt"), "v1\n", "utf8");

      const result = await prepareStandaloneReviewContext(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.normalized_source).toBe("local");
      expect(result.value.source).toBe("local");
      expect(result.value.local_layers).toEqual(["staged", "unstaged"]);
      expect(result.value.raw_diff).toContain("## ACCORD review: staged");
      await result.value.cleanup();
    } finally {
      await repo.cleanup();
    }
  });

  test("prepareStandaloneReviewContext preserves unstaged-only local_layers", async () => {
    const repo = await createBareTestRepo();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v1\n", "utf8");
      await runGit(repo.dir, ["add", "tracked.txt"]);
      await runGit(repo.dir, ["commit", "-m", "init"]);
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");

      const result = await prepareStandaloneReviewContext(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.source).toBe("unstaged");
      expect(result.value.local_layers).toEqual(["unstaged"]);
      await result.value.cleanup();
    } finally {
      await repo.cleanup();
    }
  });

  test("prepareStandaloneReviewContext preserves mixed local_layers", async () => {
    const repo = await createBareTestRepo();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v1\n", "utf8");
      await runGit(repo.dir, ["add", "tracked.txt"]);
      await runGit(repo.dir, ["commit", "-m", "init"]);
      await writeFile(join(repo.dir, "wt-only.txt"), "base\n", "utf8");
      await runGit(repo.dir, ["add", "wt-only.txt"]);
      await runGit(repo.dir, ["commit", "-m", "add wt-only"]);
      await writeFile(join(repo.dir, "staged-only.txt"), "staged\n", "utf8");
      await runGit(repo.dir, ["add", "staged-only.txt"]);
      await writeFile(join(repo.dir, "wt-only.txt"), "changed\n", "utf8");

      const result = await prepareStandaloneReviewContext(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.source).toBe("local");
      expect(result.value.local_layers).toEqual(["staged", "unstaged"]);
      await result.value.cleanup();
    } finally {
      await repo.cleanup();
    }
  });

  test("exports diff byte cap constant", () => {
    expect(STANDALONE_REVIEW_MAX_DIFF_BYTES).toBe(512 * 1024);
  });

  test("gatherStandaloneReviewDiff uses local for unborn HEAD with staged files", async () => {
    const repo = await createBareTestRepo();
    try {
      await writeFile(join(repo.dir, "first.txt"), "hello\n", "utf8");
      await runGit(repo.dir, ["add", "first.txt"]);

      const result = await gatherStandaloneReviewDiff(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.normalized_source).toBe("local");
      expect(result.value.source).toBe("staged");
      expect(result.value.file_list).toEqual(["first.txt"]);
      expect(result.value.raw_diff).toContain("diff --git a/first.txt b/first.txt");
      expect(result.value.raw_diff).toContain("+hello");
    } finally {
      await repo.cleanup();
    }
  });

  test("resolveStandaloneReviewSourceAlias maps single local layer to legacy source", () => {
    expect(resolveStandaloneReviewSourceAlias("local", ["staged"])).toBe("staged");
    expect(resolveStandaloneReviewSourceAlias("local", ["unstaged"])).toBe("unstaged");
    expect(resolveStandaloneReviewSourceAlias("local", ["staged", "unstaged"])).toBe("local");
    expect(resolveStandaloneReviewSourceAlias("branch")).toBe("branch");
  });

  test("gatherStandaloneReviewDiff merges staged and unstaged when both differ from HEAD", async () => {
    const repo = await createBareTestRepo();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v1\n", "utf8");
      await runGit(repo.dir, ["add", "tracked.txt"]);
      await runGit(repo.dir, ["commit", "-m", "init"]);
      await writeFile(join(repo.dir, "wt-only.txt"), "base\n", "utf8");
      await runGit(repo.dir, ["add", "wt-only.txt"]);
      await runGit(repo.dir, ["commit", "-m", "add wt-only"]);
      await writeFile(join(repo.dir, "staged-only.txt"), "staged\n", "utf8");
      await runGit(repo.dir, ["add", "staged-only.txt"]);
      await writeFile(join(repo.dir, "wt-only.txt"), "changed\n", "utf8");

      const result = await gatherStandaloneReviewDiff(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.normalized_source).toBe("local");
      expect(result.value.source).toBe("local");
      expect(result.value.local_layers).toEqual(["staged", "unstaged"]);
      expect(result.value.file_list.sort()).toEqual(["staged-only.txt", "wt-only.txt"]);
      expect(result.value.raw_diff).toContain("diff --git a/staged-only.txt");
      expect(result.value.raw_diff).toContain("+staged");
      expect(result.value.raw_diff).toContain("diff --git a/wt-only.txt");
      expect(result.value.raw_diff).toContain("+changed");
    } finally {
      await repo.cleanup();
    }
  });

  test("gatherStandaloneReviewDiff includes staged hunks when worktree matches HEAD", async () => {
    const repo = await createBareTestRepo();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v1\n", "utf8");
      await runGit(repo.dir, ["add", "tracked.txt"]);
      await runGit(repo.dir, ["commit", "-m", "init"]);
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      await runGit(repo.dir, ["add", "tracked.txt"]);
      await writeFile(join(repo.dir, "tracked.txt"), "v1\n", "utf8");

      const headOnly = await runGitCapture(repo.dir, ["diff", "HEAD"]);
      expect(headOnly.trim()).toBe("");

      const result = await gatherStandaloneReviewDiff(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.normalized_source).toBe("local");
      expect(result.value.source).toBe("local");
      expect(result.value.local_layers).toEqual(["staged", "unstaged"]);
      expect(result.value.raw_diff).toContain("## ACCORD review: staged");
      expect(result.value.raw_diff).toContain("+v2");
    } finally {
      await repo.cleanup();
    }
  });

  test("gatherStandaloneReviewDiff prefers local over branch when working tree is dirty", async () => {
    const repo = await createBareTestRepo();
    const bareDir = await mkdtemp(join(tmpdir(), "accord-review-bare-"));
    try {
      await runGit(bareDir, ["init", "--bare", "-b", "main"]);
      await writeFile(join(repo.dir, "tracked.txt"), "v1\n", "utf8");
      await runGit(repo.dir, ["add", "tracked.txt"]);
      await runGit(repo.dir, ["commit", "-m", "init"]);
      await runGit(repo.dir, ["remote", "add", "origin", bareDir]);
      await runGit(repo.dir, ["push", "-u", "origin", "main"]);
      await ensureOriginHeadSymref(repo.dir);

      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      await runGit(repo.dir, ["add", "tracked.txt"]);
      await runGit(repo.dir, ["commit", "-m", "ahead-of-origin"]);
      await writeFile(join(repo.dir, "tracked.txt"), "v2\nlocal edit\n", "utf8");

      const result = await gatherStandaloneReviewDiff(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.normalized_source).toBe("local");
      expect(result.value.source).toBe("unstaged");
      expect(result.value.file_list).toEqual(["tracked.txt"]);
      expect(result.value.raw_diff).toContain("diff --git a/tracked.txt b/tracked.txt");
      expect(result.value.raw_diff).toContain("+local edit");
      expect(result.value.raw_diff).not.toContain("-v1\n");
    } finally {
      await repo.cleanup();
      await rm(bareDir, { recursive: true, force: true });
    }
  });

  test("gatherStandaloneReviewDiff uses branch when tree is clean and ahead of origin", async () => {
    const repo = await createBareTestRepo();
    const bareDir = await mkdtemp(join(tmpdir(), "accord-review-bare-"));
    try {
      await runGit(bareDir, ["init", "--bare", "-b", "main"]);
      await writeFile(join(repo.dir, "tracked.txt"), "v1\n", "utf8");
      await runGit(repo.dir, ["add", "tracked.txt"]);
      await runGit(repo.dir, ["commit", "-m", "init"]);
      await runGit(repo.dir, ["remote", "add", "origin", bareDir]);
      await runGit(repo.dir, ["push", "-u", "origin", "main"]);
      await ensureOriginHeadSymref(repo.dir);

      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      await runGit(repo.dir, ["add", "tracked.txt"]);
      await runGit(repo.dir, ["commit", "-m", "second"]);

      const result = await gatherStandaloneReviewDiff(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.normalized_source).toBe("branch");
      expect(result.value.source).toBe("branch");
      expect(result.value.file_list).toEqual(["tracked.txt"]);
      expect(result.value.raw_diff).toContain("diff --git a/tracked.txt b/tracked.txt");
      expect(result.value.raw_diff).toContain("+v2");
    } finally {
      await repo.cleanup();
      await rm(bareDir, { recursive: true, force: true });
    }
  });
});

async function repoWithCommit(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const repo = await createBareTestRepo();
  await writeFile(join(repo.dir, "tracked.txt"), "v1\n", "utf8");
  await runGit(repo.dir, ["add", "tracked.txt"]);
  await runGit(repo.dir, ["commit", "-m", "init"]);
  return repo;
}

describe("standalone review: untracked files", () => {
  test("isLikelySecretPath flags credential-like names", () => {
    expect(isLikelySecretPath("sdlc-factory/claude-oauth-token")).toBe(true);
    expect(isLikelySecretPath("config/api_key.txt")).toBe(true);
    expect(isLikelySecretPath(".env.local")).toBe(true);
    expect(isLikelySecretPath("src/screen.lua")).toBe(false);
  });

  test("local review diffs untracked files and never reads secret-named or large ones", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      await writeFile(join(repo.dir, "new_test.lua"), "print('new')\n", "utf8");
      await writeFile(join(repo.dir, "claude-oauth-token"), "SENTINEL-SECRET\n", "utf8");
      await writeFile(
        join(repo.dir, "big.txt"),
        "x".repeat(STANDALONE_REVIEW_MAX_UNTRACKED_BYTES + 1),
        "utf8",
      );
      await writeFile(join(repo.dir, ".gitignore"), "ignored.log\n", "utf8");
      await writeFile(join(repo.dir, "ignored.log"), "noise\n", "utf8");

      const result = await gatherStandaloneReviewDiff(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.normalized_source).toBe("local");
      expect(result.value.file_list).toEqual(["tracked.txt", ".gitignore", "new_test.lua"]);
      expect(result.value.untracked).toEqual([".gitignore", "new_test.lua"]);
      expect(result.value.raw_diff).toContain("+print('new')");
      expect(result.value.raw_diff).toContain("+v2");
      expect(result.value.raw_diff).not.toContain("SENTINEL-SECRET");
      expect(result.value.raw_diff).not.toContain("noise");
      expect(result.value.excluded).toEqual([
        { path: "big.txt", reason: "too-large" },
        { path: "claude-oauth-token", reason: "secret-name" },
      ]);
    } finally {
      await repo.cleanup();
    }
  });

  test("untracked files alone do not hide a branch review", async () => {
    const repo = await createBareTestRepo();
    const bareDir = await mkdtemp(join(tmpdir(), "accord-review-bare-"));
    try {
      await runGit(bareDir, ["init", "--bare", "-b", "main"]);
      await writeFile(join(repo.dir, "tracked.txt"), "v1\n", "utf8");
      await runGit(repo.dir, ["add", "tracked.txt"]);
      await runGit(repo.dir, ["commit", "-m", "init"]);
      await runGit(repo.dir, ["remote", "add", "origin", bareDir]);
      await runGit(repo.dir, ["push", "-u", "origin", "main"]);
      await ensureOriginHeadSymref(repo.dir);
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      await runGit(repo.dir, ["commit", "-am", "second"]);
      await writeFile(join(repo.dir, "scratch.txt"), "scratch\n", "utf8");

      const result = await gatherStandaloneReviewDiff(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.normalized_source).toBe("branch");
      expect(result.value.file_list).toEqual(["tracked.txt"]);
      expect(result.value.raw_diff).not.toContain("scratch");
    } finally {
      await repo.cleanup();
      await rm(bareDir, { recursive: true, force: true });
    }
  });

  test("untracked files are reviewed when nothing else changed", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "added.ts"), "export const a = 1;\n", "utf8");
      const result = await gatherStandaloneReviewDiff(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.normalized_source).toBe("local");
      expect(result.value.file_list).toEqual(["added.ts"]);
      expect(result.value.raw_diff).toContain("+export const a = 1;");
    } finally {
      await repo.cleanup();
    }
  });

  test("only excluded untracked files: an error that names them", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "my.token"), "SENTINEL\n", "utf8");
      const result = await gatherStandaloneReviewDiff(repo.dir);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toContain("my.token");
    } finally {
      await repo.cleanup();
    }
  });
});

describe("standalone review: snapshots and change-only rounds", () => {
  test("the snapshot is stored under the git dir, not in the repo, and leaves out excluded files", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      await writeFile(join(repo.dir, "secret-token"), "SENTINEL\n", "utf8");
      const prepared = await prepareStandaloneReviewContext(repo.dir);
      expect(prepared.ok).toBe(true);
      if (!prepared.ok) return;
      try {
        expect(prepared.value.tree).toMatch(/^[0-9a-f]{40}$/);
        expect(prepared.value.state_dir).toBe(
          join(
            await runGitCapture(repo.dir, ["rev-parse", "--absolute-git-dir"]).then((out) =>
              out.trim(),
            ),
            "accord-review",
          ),
        );
        // Not in the repository's own object store.
        await expect(runGit(repo.dir, ["cat-file", "-e", prepared.value.tree])).rejects.toThrow();
        const env = {
          ...process.env,
          GIT_OBJECT_DIRECTORY: join(prepared.value.state_dir, "objects"),
          GIT_ALTERNATE_OBJECT_DIRECTORIES: join(repo.dir, ".git", "objects"),
        };
        const { stdout } = await execFile("git", ["ls-tree", "--name-only", prepared.value.tree], {
          cwd: repo.dir,
          env,
        });
        expect(stdout.split("\n").filter(Boolean)).toEqual(["tracked.txt"]);
      } finally {
        await prepared.value.cleanup();
      }
    } finally {
      await repo.cleanup();
    }
  });

  test("since reviews only what changed after the earlier round", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      await writeFile(join(repo.dir, "other.txt"), "first\n", "utf8");
      const first = await prepareStandaloneReviewContext(repo.dir);
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      await first.value.cleanup();

      const unchanged = await prepareStandaloneReviewContext(repo.dir, { since: first.value.tree });
      expect(unchanged.ok).toBe(false);
      if (!unchanged.ok) expect(unchanged.error).toContain("No changes since the last review");

      await writeFile(join(repo.dir, "other.txt"), "first\nfix\n", "utf8");
      const second = await prepareStandaloneReviewContext(repo.dir, { since: first.value.tree });
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      try {
        expect(second.value.since).toBe(first.value.tree);
        expect(second.value.file_list).toEqual(["other.txt"]);
        expect(second.value.untracked).toEqual(["other.txt"]);
        expect(second.value.raw_diff).toContain("+fix");
        expect(second.value.raw_diff).not.toContain("+v2");
        expect(second.value.tree).not.toBe(first.value.tree);
        // What reviewers read is the delta, not the full diff.
        const onDisk = await readFile(second.value.diff_path, "utf8");
        expect(onDisk).toBe(second.value.raw_diff);
        expect(onDisk).not.toContain("+v2");
        expect(second.value.excerpt).not.toContain("+v2");
      } finally {
        await second.value.cleanup();
      }
    } finally {
      await repo.cleanup();
    }
  });

  test("since must be a known tree hash", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      const notHash = await prepareStandaloneReviewContext(repo.dir, { since: "--output=/tmp/x" });
      expect(notHash.ok).toBe(false);
      if (!notHash.ok) expect(notHash.error).toContain("tree hash");
      const unknown = await prepareStandaloneReviewContext(repo.dir, { since: "a".repeat(40) });
      expect(unknown.ok).toBe(false);
      if (!unknown.ok) expect(unknown.error).toContain("not in the review store");
    } finally {
      await repo.cleanup();
    }
  });
});

describe("standalone review: briefs", () => {
  const base = {
    diff_path: "/tmp/d.patch",
    source: "local" as const,
    file_list: ["a.ts", "a.test.ts"],
  };

  test("every brief asks for class, siblings, evidence and files_reviewed", () => {
    const tasks = buildStandaloneReviewTasks({ ...base, depth_rules: true });
    expect(tasks.map((task) => task.agent)).toEqual([
      "review-code",
      "review-security",
      "review-test",
    ]);
    for (const task of tasks) {
      expect(task.task).toContain("`class`");
      expect(task.task).toContain("`siblings_checked`");
      expect(task.task).toContain("`evidence`");
      expect(task.task).toContain("`files_reviewed`");
      expect(task.task).not.toContain("Invariants this change must keep");
    }
  });

  test("invariants are numbered in every brief, with the status shape", () => {
    const tasks = buildStandaloneReviewTasks({
      ...base,
      invariants: ["Agent text is never read as UI.", "  ", "Git never runs repo code."],
    });
    for (const task of tasks) {
      expect(task.task).toContain(
        "1. Agent text is never read as UI.\n2. Git never runs repo code.",
      );
      expect(task.task).toContain('"held" | "broken" | "unchecked"');
    }
  });

  test("the ledger path reaches every brief", () => {
    const tasks = buildStandaloneReviewTasks({
      ...base,
      ledger_path: "/repo/.git/accord-review/ledger.json",
    });
    for (const task of tasks) {
      expect(task.task).toContain("/repo/.git/accord-review/ledger.json");
      expect(task.task).toContain("marked fixed");
      expect(task.task).toContain("(its `anchor`) is unchanged");
    }
  });

  test("sharded tasks: one set per shard, review-test only where tests are, other files named", () => {
    const tasks = buildShardedStandaloneReviewTasks({
      source: "local",
      shards: [
        { index: 1, files: ["src/a.ts", "src/a.test.ts"], diff_path: "/tmp/shards/shard-1.diff" },
        { index: 2, files: ["src/b.ts"], diff_path: "/tmp/shards/shard-2.diff" },
      ],
    });
    expect(tasks.map((task) => `${String(task.shard)}:${task.agent}`)).toEqual([
      "1:review-code",
      "1:review-security",
      "1:review-test",
      "2:review-code",
      "2:review-security",
    ]);
    const second = tasks.find((task) => task.shard === 2);
    expect(second?.files).toEqual(["src/b.ts"]);
    expect(second?.task).toContain("/tmp/shards/shard-2.diff");
    expect(second?.task).toContain("shard 2 of 2");
    expect(second?.task).toContain("`src/a.ts, src/a.test.ts`");
    expect(second?.task).not.toContain("shard-1.diff");
  });

  test("a finding's class is shown in the report", () => {
    const parsed = parseStandaloneReviewAgentResult("review-security", {
      exitCode: 0,
      parsedReturn: {
        verdict: "issues",
        findings: [
          {
            severity: "warning",
            issue: "fake rule hides command",
            file: "screen.lua",
            line: 335,
            class: "agent text as UI marker",
          },
        ],
      },
    });
    expect(parsed.findings[0]?.class).toBe("agent text as UI marker");
    const report = synthesizeStandaloneReviewReport([parsed]);
    expect(report.formatted).toContain("[class: agent text as UI marker]");
  });
});

function storeEnv(stateDir: string, repoDir: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_OBJECT_DIRECTORY: join(stateDir, "objects"),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: join(repoDir, ".git", "objects"),
  };
}

async function treeFiles(repoDir: string, stateDir: string, tree: string): Promise<string[]> {
  const { stdout } = await execFile("git", ["ls-tree", "-r", "--name-only", tree], {
    cwd: repoDir,
    env: storeEnv(stateDir, repoDir),
  });
  return stdout.split("\n").filter(Boolean).sort();
}

async function repoWithOrigin(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const repo = await repoWithCommit();
  const bareDir = await mkdtemp(join(tmpdir(), "accord-review-bare-"));
  await runGit(bareDir, ["init", "--bare", "-b", "main"]);
  await runGit(repo.dir, ["remote", "add", "origin", bareDir]);
  await runGit(repo.dir, ["push", "-u", "origin", "main"]);
  await ensureOriginHeadSymref(repo.dir);
  return {
    dir: repo.dir,
    cleanup: async () => {
      await repo.cleanup();
      await rm(bareDir, { recursive: true, force: true });
    },
  };
}

describe("standalone review: what reaches reviewers", () => {
  test.each([
    [".envrc", true],
    ["terraform.tfvars", true],
    ["prod.tfstate", true],
    ["id_ecdsa", true],
    ["id_dsa", true],
    [".pgpass", true],
    ["SERVER.KEY", true],
    ["AuthKey_ABC123.p8", true],
    ["kubeconfig", true],
    ["gcp-sa.json", true],
    ["keystore.jks", true],
    [".npmrc", true],
    [".netrc", true],
    ["auth.json", true],
    ["db-password.txt", true],
    ["client-secret.yaml", true],
    ["sdlc-factory/claude-oauth-token", true],
    ["notes/passwords.md", true],
    ["scripts/set-credentials.sh", true],
    ["putty.ppk", true],
    ["prod.kubeconfig", true],
    ["service-account-prod.json", true],
    ["prod.tfstate.backup", true],
    [".pypirc", true],
    ["id_rsa", true],
    ["ID_ED25519", true],
    // Source files are reviewed whatever their name (their content is scanned instead).
    ["src/auth/verifyToken.ts", false],
    ["src/auth/passwordReset.ts", false],
    ["src/tokenizer.py", false],
    ["credentials/loader.go", false],
    ["src/screen.lua", false],
    ["tokens/readme.md", false],
    [".npmrc.example", false],
    ["src/components/PasswordInput.vue", false],
    ["lib/auth_token.dart", false],
    ["db/tokens.sql", false],
    ["foo.npmrc", false],
    ["mykubeconfig.yaml", false],
  ])("isLikelySecretPath(%p) is %p", (path, expected) => {
    expect(isLikelySecretPath(path)).toBe(expected);
  });

  test("untracked content with a secret is excluded; clean auth source is reviewed", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      await mkdir(join(repo.dir, "src", "auth"), { recursive: true });
      await writeFile(
        join(repo.dir, "src", "auth", "verifyToken.ts"),
        "export const verify = (t: string) => t.length > 0;\n",
        "utf8",
      );
      await writeFile(
        join(repo.dir, "deploy.sh"),
        "export AWS_SECRET_ACCESS_KEY=SENTINELabcdef123\n",
        "utf8",
      );
      await writeFile(
        join(repo.dir, "src", "client.ts"),
        "const t = 'ghp_SENTINEL0123456789012345678901234567';\n",
        "utf8",
      );
      const result = await gatherStandaloneReviewDiff(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.untracked).toEqual(["src/auth/verifyToken.ts"]);
      expect(result.value.raw_diff).toContain("export const verify");
      expect(result.value.raw_diff).not.toContain("SENTINEL");
      expect(result.value.excluded).toEqual([
        { path: "deploy.sh", reason: "secret-content" },
        { path: "src/client.ts", reason: "secret-content" },
      ]);
    } finally {
      await repo.cleanup();
    }
  });

  test("a file of exactly the size limit is reviewed; one byte more is not", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      await writeFile(
        join(repo.dir, "at-limit.txt"),
        "y".repeat(STANDALONE_REVIEW_MAX_UNTRACKED_BYTES),
        "utf8",
      );
      await writeFile(
        join(repo.dir, "over.txt"),
        "y".repeat(STANDALONE_REVIEW_MAX_UNTRACKED_BYTES + 1),
        "utf8",
      );
      const result = await gatherStandaloneReviewDiff(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.untracked).toEqual(["at-limit.txt"]);
      expect(result.value.excluded).toEqual([{ path: "over.txt", reason: "too-large" }]);
    } finally {
      await repo.cleanup();
    }
  });

  test("untracked files past the file budget are listed as over-budget, not read", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      await mkdir(join(repo.dir, "many"));
      const count = STANDALONE_REVIEW_MAX_UNTRACKED_FILES + 3;
      for (let fileIndex = 0; fileIndex < count; fileIndex += 1) {
        await writeFile(
          join(repo.dir, "many", `f${String(fileIndex).padStart(4, "0")}.txt`),
          "z\n",
          "utf8",
        );
      }
      const result = await gatherStandaloneReviewDiff(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.untracked?.length).toBe(STANDALONE_REVIEW_MAX_UNTRACKED_FILES);
      expect(result.value.excluded?.map((file) => file.reason)).toEqual([
        "over-budget",
        "over-budget",
        "over-budget",
      ]);
    } finally {
      await repo.cleanup();
    }
  }, 60_000);

  test("non-ASCII and spaced untracked names come back unquoted", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "é.ts"), "export {};\n", "utf8");
      await writeFile(join(repo.dir, "a b.ts"), "export {};\n", "utf8");
      const result = await gatherStandaloneReviewDiff(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect([...(result.value.untracked ?? [])].sort()).toEqual(["a b.ts", "é.ts"]);
    } finally {
      await repo.cleanup();
    }
  });

  test("nested repositories are excluded, never read, and do not break the snapshot", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      await mkdir(join(repo.dir, "sub"));
      await runGit(join(repo.dir, "sub"), ["init", "-q"]);
      await writeFile(join(repo.dir, "sub", "secret.txt"), "NESTED-SENTINEL\n", "utf8");
      const prepared = await prepareStandaloneReviewContext(repo.dir);
      expect(prepared.ok).toBe(true);
      if (!prepared.ok) return;
      try {
        expect(prepared.value.excluded).toEqual([{ path: "sub/", reason: "nested-repo" }]);
        expect(prepared.value.raw_diff).not.toContain("NESTED-SENTINEL");
        expect(await treeFiles(repo.dir, prepared.value.state_dir, prepared.value.tree)).toEqual([
          "tracked.txt",
        ]);
      } finally {
        await prepared.value.cleanup();
      }
    } finally {
      await repo.cleanup();
    }
  });

  test("run from a subdirectory: root-relative paths, untracked files across the repo", async () => {
    const repo = await repoWithCommit();
    try {
      await mkdir(join(repo.dir, "sub"));
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      await writeFile(join(repo.dir, "root-new.ts"), "export const r = 1;\n", "utf8");
      await writeFile(join(repo.dir, "sub", "new.ts"), "export const s = 1;\n", "utf8");
      const prepared = await prepareStandaloneReviewContext(join(repo.dir, "sub"));
      expect(prepared.ok).toBe(true);
      if (!prepared.ok) return;
      try {
        expect(prepared.value.file_list).toEqual(["tracked.txt", "root-new.ts", "sub/new.ts"]);
        expect(prepared.value.raw_diff).toContain("diff --git a/sub/new.ts b/sub/new.ts");
        expect(await treeFiles(repo.dir, prepared.value.state_dir, prepared.value.tree)).toEqual([
          "root-new.ts",
          "sub/new.ts",
          "tracked.txt",
        ]);
      } finally {
        await prepared.value.cleanup();
      }
    } finally {
      await repo.cleanup();
    }
  });
});

describe("standalone review: snapshot safety and rounds", () => {
  test("the user's index and object store are untouched; the store is private", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "staged.txt"), "staged\n", "utf8");
      await runGit(repo.dir, ["add", "staged.txt"]);
      await writeFile(join(repo.dir, "tracked.txt"), "unstaged edit\n", "utf8");
      await writeFile(join(repo.dir, "fresh.txt"), "UNIQUE-UNTRACKED-CONTENT\n", "utf8");
      const indexBefore = await runGitCapture(repo.dir, ["ls-files", "--stage"]);
      const headBefore = await runGitCapture(repo.dir, ["rev-parse", "HEAD"]);
      const refsBefore = await runGitCapture(repo.dir, ["for-each-ref"]);
      const cachedBefore = await runGitCapture(repo.dir, ["diff", "--cached"]);
      const objectsBefore = await runGitCapture(repo.dir, ["count-objects", "-v"]);
      const snapDirsBefore = (await readdir(tmpdir())).filter((n) =>
        n.startsWith("accord-review-snap-"),
      ).length;

      const prepared = await prepareStandaloneReviewContext(repo.dir);
      expect(prepared.ok).toBe(true);
      if (!prepared.ok) return;
      try {
        expect(await runGitCapture(repo.dir, ["ls-files", "--stage"])).toBe(indexBefore);
        expect(await runGitCapture(repo.dir, ["rev-parse", "HEAD"])).toBe(headBefore);
        expect(await runGitCapture(repo.dir, ["for-each-ref"])).toBe(refsBefore);
        expect(await runGitCapture(repo.dir, ["diff", "--cached"])).toBe(cachedBefore);
        expect(await runGitCapture(repo.dir, ["count-objects", "-v"])).toBe(objectsBefore);
        const blob = (await runGitCapture(repo.dir, ["hash-object", "fresh.txt"])).trim();
        await expect(runGit(repo.dir, ["cat-file", "-e", blob])).rejects.toThrow();
        expect((await stat(join(prepared.value.state_dir, "objects"))).mode & 0o077).toBe(0);
        expect(
          (await readdir(tmpdir())).filter((n) => n.startsWith("accord-review-snap-")).length,
        ).toBe(snapDirsBefore);
      } finally {
        await prepared.value.cleanup();
      }
    } finally {
      await repo.cleanup();
    }
  });

  test("a branch round snapshots no untracked file; the next round reviews them", async () => {
    const repo = await repoWithOrigin();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      await runGit(repo.dir, ["commit", "-am", "second"]);
      await writeFile(join(repo.dir, "scratch.txt"), "scratch\n", "utf8");
      await writeFile(join(repo.dir, "deploy-token"), "SENTINEL\n", "utf8");
      const first = await prepareStandaloneReviewContext(repo.dir);
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      await first.value.cleanup();
      expect(first.value.normalized_source).toBe("branch");
      expect(first.value.excluded).toEqual([{ path: "deploy-token", reason: "secret-name" }]);
      expect(await treeFiles(repo.dir, first.value.state_dir, first.value.tree)).toEqual([
        "tracked.txt",
      ]);

      await writeFile(join(repo.dir, "tracked.txt"), "v3\n", "utf8");
      const second = await prepareStandaloneReviewContext(repo.dir, { since: first.value.tree });
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      await second.value.cleanup();
      expect([...second.value.file_list].sort()).toEqual(["scratch.txt", "tracked.txt"]);
      expect(second.value.raw_diff).not.toContain("SENTINEL");
    } finally {
      await repo.cleanup();
    }
  });

  test("untracked-only reviews report excluded files and keep them out of the snapshot", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "added.ts"), "export const a = 1;\n", "utf8");
      await writeFile(join(repo.dir, "my.token"), "SENTINEL\n", "utf8");
      const prepared = await prepareStandaloneReviewContext(repo.dir);
      expect(prepared.ok).toBe(true);
      if (!prepared.ok) return;
      try {
        expect(prepared.value.excluded).toEqual([{ path: "my.token", reason: "secret-name" }]);
        expect(await treeFiles(repo.dir, prepared.value.state_dir, prepared.value.tree)).toEqual([
          "added.ts",
          "tracked.txt",
        ]);
      } finally {
        await prepared.value.cleanup();
      }
    } finally {
      await repo.cleanup();
    }
  });

  test("since works after the fixes are committed and the tree is clean", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      const first = await prepareStandaloneReviewContext(repo.dir);
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      await first.value.cleanup();
      await writeFile(join(repo.dir, "tracked.txt"), "v2\nfix\n", "utf8");
      await runGit(repo.dir, ["commit", "-am", "fix"]);
      const second = await prepareStandaloneReviewContext(repo.dir, { since: first.value.tree });
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      await second.value.cleanup();
      expect(second.value.file_list).toEqual(["tracked.txt"]);
      expect(second.value.raw_diff).toContain("+fix");
    } finally {
      await repo.cleanup();
    }
  });

  test("a full review drops earlier snapshots; a since round keeps them", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      const first = await prepareStandaloneReviewContext(repo.dir);
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      await first.value.cleanup();
      await writeFile(join(repo.dir, "tracked.txt"), "v3\n", "utf8");
      const delta = await prepareStandaloneReviewContext(repo.dir, { since: first.value.tree });
      expect(delta.ok).toBe(true);
      if (!delta.ok) return;
      await delta.value.cleanup();
      const env = storeEnv(first.value.state_dir, repo.dir);
      await execFile("git", ["cat-file", "-e", `${first.value.tree}^{tree}`], {
        cwd: repo.dir,
        env,
      });

      await writeFile(join(repo.dir, "tracked.txt"), "v4\n", "utf8");
      const full = await prepareStandaloneReviewContext(repo.dir);
      expect(full.ok).toBe(true);
      if (!full.ok) return;
      await full.value.cleanup();
      await expect(
        execFile("git", ["cat-file", "-e", `${first.value.tree}^{tree}`], { cwd: repo.dir, env }),
      ).rejects.toThrow();
    } finally {
      await repo.cleanup();
    }
  });

  test("PR review briefs carry no standalone depth rules", () => {
    const raw =
      "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n";
    const files = splitDiffByFile(raw);
    const plan = planPrShards(files);
    const tasks = buildPrReviewTasks({
      pr: { number: 1, title: "t", baseRefName: "main", headRefOid: "a".repeat(40) },
      plan,
      shardPaths: ["/tmp/shard-1.diff"],
      manifestPath: "/tmp/manifest.md",
      worktree: "/tmp/wt",
      wave: "main",
    });
    expect(tasks.length).toBeGreaterThan(0);
    for (const task of tasks) {
      expect(task.task).not.toContain("Depth rules");
      expect(task.task).not.toContain("siblings_checked");
      expect(task.task).not.toContain("Invariants this change must keep");
      expect(task.task).not.toContain("Earlier rounds of this review");
    }
  });
});

async function prepareOk(
  dir: string,
  options: { since?: string } = {},
): Promise<Awaited<ReturnType<typeof prepareStandaloneReviewContext>> & { ok: true }> {
  const prepared = await prepareStandaloneReviewContext(dir, options);
  if (!prepared.ok) {
    throw new Error(`prepare failed: ${prepared.error}`);
  }
  await prepared.value.cleanup();
  return prepared;
}

const isRoot = process.getuid?.() === 0;

describe("standalone review: the snapshot holds what the round showed", () => {
  test("staged-new and intent-to-add files are in the snapshot; later edits reach the since round", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "new.ts"), "export const n = 1;\n", "utf8");
      await runGit(repo.dir, ["add", "new.ts"]);
      await writeFile(join(repo.dir, "ita.ts"), "export const i = 1;\n", "utf8");
      await runGit(repo.dir, ["add", "-N", "ita.ts"]);
      const first = await prepareOk(repo.dir);
      expect(await treeFiles(repo.dir, first.value.state_dir, first.value.tree)).toEqual([
        "ita.ts",
        "new.ts",
        "tracked.txt",
      ]);

      await writeFile(join(repo.dir, "new.ts"), "export const n = 2;\n", "utf8");
      await writeFile(join(repo.dir, "ita.ts"), "export const i = 2;\n", "utf8");
      const second = await prepareOk(repo.dir, { since: first.value.tree });
      expect([...second.value.file_list].sort()).toEqual(["ita.ts", "new.ts"]);
      expect(second.value.raw_diff).toContain("+export const n = 2;");
      expect(second.value.raw_diff).toContain("+export const i = 2;");
    } finally {
      await repo.cleanup();
    }
  });

  test("unborn HEAD: staged files are snapshotted, so the next round shows their edits", async () => {
    const repo = await createBareTestRepo();
    try {
      await writeFile(join(repo.dir, "a.ts"), "export const a = 1;\n", "utf8");
      await runGit(repo.dir, ["add", "a.ts"]);
      const first = await prepareOk(repo.dir);
      expect(await treeFiles(repo.dir, first.value.state_dir, first.value.tree)).toEqual(["a.ts"]);
      await writeFile(join(repo.dir, "a.ts"), "export const a = 2;\n", "utf8");
      const second = await prepareOk(repo.dir, { since: first.value.tree });
      expect(second.value.file_list).toEqual(["a.ts"]);
      expect(second.value.raw_diff).toContain("+export const a = 2;");
    } finally {
      await repo.cleanup();
    }
  });

  test("staging a reviewed untracked file between rounds is no change", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "new.ts"), "export const n = 1;\n", "utf8");
      const first = await prepareOk(repo.dir);
      await runGit(repo.dir, ["add", "new.ts"]);
      const second = await prepareStandaloneReviewContext(repo.dir, { since: first.value.tree });
      expect(second.ok).toBe(false);
      if (second.ok) return;
      expect(second.error).toContain("No changes since the last review");
    } finally {
      await repo.cleanup();
    }
  });

  test.each([
    ["plain", false],
    ["ignored", true],
  ])(
    "a file removed with git rm --cached never reaches a later round (%s)",
    async (_label, ignore) => {
      const repo = await repoWithCommit();
      try {
        await writeFile(join(repo.dir, "settings.txt"), "harmless=1\n", "utf8");
        await runGit(repo.dir, ["add", "settings.txt"]);
        await runGit(repo.dir, ["commit", "-m", "settings"]);
        await runGit(repo.dir, ["rm", "-q", "--cached", "settings.txt"]);
        if (ignore) {
          await writeFile(join(repo.dir, ".gitignore"), "settings.txt\n", "utf8");
        }
        await writeFile(join(repo.dir, "settings.txt"), "API_TOKEN=SENTINELold123\n", "utf8");
        const first = await prepareOk(repo.dir);
        expect(await treeFiles(repo.dir, first.value.state_dir, first.value.tree)).not.toContain(
          "settings.txt",
        );
        expect(first.value.raw_diff).not.toContain("SENTINEL");

        await writeFile(join(repo.dir, "settings.txt"), "API_TOKEN=SENTINELnew456\n", "utf8");
        await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
        await runGit(repo.dir, ["commit", "-qam", "drop settings"]);
        await writeFile(join(repo.dir, "tracked.txt"), "v3\n", "utf8");
        const second = await prepareOk(repo.dir, { since: first.value.tree });
        expect(second.value.raw_diff).not.toContain("SENTINEL");
      } finally {
        await repo.cleanup();
      }
    },
  );

  test("a skip-worktree file's local edit stays out of the snapshot", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "db.yml"), "password: from-repo\n", "utf8");
      await runGit(repo.dir, ["add", "db.yml"]);
      await runGit(repo.dir, ["commit", "-m", "db"]);
      await runGit(repo.dir, ["update-index", "--skip-worktree", "db.yml"]);
      await writeFile(join(repo.dir, "db.yml"), "password: LOCAL-SENTINEL\n", "utf8");
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      const first = await prepareOk(repo.dir);
      expect(first.value.raw_diff).not.toContain("LOCAL-SENTINEL");
      await writeFile(join(repo.dir, "db.yml"), "password: LOCAL-SENTINEL-2\n", "utf8");
      await writeFile(join(repo.dir, "tracked.txt"), "v3\n", "utf8");
      const second = await prepareOk(repo.dir, { since: first.value.tree });
      expect(second.value.file_list).toEqual(["tracked.txt"]);
      expect(second.value.raw_diff).not.toContain("LOCAL-SENTINEL");
    } finally {
      await repo.cleanup();
    }
  });

  test("non-ASCII tracked paths come back unquoted, in full and since rounds", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "é.ts"), "export const e = 1;\n", "utf8");
      await runGit(repo.dir, ["add", "é.ts"]);
      await runGit(repo.dir, ["commit", "-m", "e"]);
      await writeFile(join(repo.dir, "é.ts"), "export const e = 2;\n", "utf8");
      await writeFile(join(repo.dir, "ü.ts"), "export const u = 1;\n", "utf8");
      const first = await prepareOk(repo.dir);
      expect(first.value.file_list).toEqual(["é.ts", "ü.ts"]);
      await writeFile(join(repo.dir, "ü.ts"), "export const u = 2;\n", "utf8");
      const second = await prepareOk(repo.dir, { since: first.value.tree });
      expect(second.value.file_list).toEqual(["ü.ts"]);
      expect(second.value.untracked).toEqual(["ü.ts"]);
    } finally {
      await repo.cleanup();
    }
  });
});

describe("standalone review: since rounds and failures", () => {
  test("a since round with only excluded untracked files still reports them", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      await writeFile(join(repo.dir, ".envrc"), "x\n", "utf8");
      const first = await prepareOk(repo.dir);
      expect(first.value.excluded).toEqual([{ path: ".envrc", reason: "secret-name" }]);
      await writeFile(join(repo.dir, "tracked.txt"), "v2\nfix\n", "utf8");
      await runGit(repo.dir, ["commit", "-am", "fix"]);
      const second = await prepareOk(repo.dir, { since: first.value.tree });
      expect(second.value.excluded).toEqual([{ path: ".envrc", reason: "secret-name" }]);
      expect(second.value.raw_diff).toContain("+fix");
    } finally {
      await repo.cleanup();
    }
  });

  test.skipIf(isRoot)(
    "an unreadable untracked file is listed, and tracked changes are still reviewed",
    async () => {
      const repo = await repoWithCommit();
      const locked = join(repo.dir, "locked.txt");
      try {
        await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
        await writeFile(locked, "locked\n", "utf8");
        await chmod(locked, 0o000);
        const result = await gatherStandaloneReviewDiff(repo.dir);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value.excluded).toEqual([{ path: "locked.txt", reason: "unreadable" }]);
        expect(result.value.raw_diff).toContain("+v2");
      } finally {
        await chmod(locked, 0o644);
        await repo.cleanup();
      }
    },
  );

  test.skipIf(isRoot)(
    "files excluded by name or size, and untracked files on a branch round, are never opened",
    async () => {
      const repo = await repoWithOrigin();
      const unreadable = ["claude-oauth-token", "big.txt", "scratch.txt"].map((name) =>
        join(repo.dir, name),
      );
      try {
        await writeFile(unreadable[0], "SENTINEL\n", "utf8");
        await writeFile(unreadable[1], "x".repeat(STANDALONE_REVIEW_MAX_UNTRACKED_BYTES + 1));
        await writeFile(unreadable[2], "scratch\n", "utf8");
        await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
        await runGit(repo.dir, ["commit", "-am", "second"]);
        for (const path of unreadable) {
          await chmod(path, 0o000);
        }
        // Branch round: scratch.txt would fail as unreadable if it were opened.
        const branch = await prepareOk(repo.dir);
        expect(branch.value.normalized_source).toBe("branch");
        expect(branch.value.excluded).toEqual([
          { path: "big.txt", reason: "too-large" },
          { path: "claude-oauth-token", reason: "secret-name" },
        ]);
        // Local round: the name and size exclusions still never open the files.
        await chmod(unreadable[2], 0o644);
        await writeFile(join(repo.dir, "tracked.txt"), "v3\n", "utf8");
        const local = await prepareOk(repo.dir);
        expect(local.value.excluded).toEqual([
          { path: "big.txt", reason: "too-large" },
          { path: "claude-oauth-token", reason: "secret-name" },
        ]);
        expect(local.value.untracked).toEqual(["scratch.txt"]);
      } finally {
        for (const path of unreadable) {
          await chmod(path, 0o644);
        }
        await repo.cleanup();
      }
    },
  );

  test("the byte budget: exactly 2 MiB is reviewed, the next file is over budget", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      const perFile = STANDALONE_REVIEW_MAX_UNTRACKED_BYTES;
      const count = STANDALONE_REVIEW_MAX_UNTRACKED_TOTAL_BYTES / perFile;
      const names: string[] = [];
      for (let index = 0; index < count; index += 1) {
        names.push(`b${index}.txt`);
        await writeFile(join(repo.dir, `b${index}.txt`), "y".repeat(perFile), "utf8");
      }
      await writeFile(join(repo.dir, "z.txt"), "BUDGET-SENTINEL\n", "utf8");
      // Unreadable: a read would report "unreadable", so "over-budget" proves it was never opened.
      await chmod(join(repo.dir, "z.txt"), 0o000);
      const result = await gatherStandaloneReviewDiff(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.untracked).toEqual(names);
      expect(result.value.excluded).toEqual([{ path: "z.txt", reason: "over-budget" }]);
      expect(result.value.raw_diff).not.toContain("BUDGET-SENTINEL");
    } finally {
      await chmod(join(repo.dir, "z.txt"), 0o644).catch(() => {});
      await repo.cleanup();
    }
  }, 60_000);

  test("the file budget goes to program source before other files", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      await mkdir(join(repo.dir, "a-build"));
      for (let index = 0; index < STANDALONE_REVIEW_MAX_UNTRACKED_FILES; index += 1) {
        await writeFile(join(repo.dir, "a-build", `out${index}.txt`), "z\n", "utf8");
      }
      await mkdir(join(repo.dir, "src"));
      await writeFile(join(repo.dir, "src", "main.ts"), "export const m = 1;\n", "utf8");
      // Unreadable: a read would report "unreadable", so "over-budget" proves it was never opened.
      await chmod(join(repo.dir, "a-build", "out99.txt"), 0o000);
      const result = await gatherStandaloneReviewDiff(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.untracked).toContain("src/main.ts");
      expect(result.value.excluded).toEqual([{ path: "a-build/out99.txt", reason: "over-budget" }]);
    } finally {
      await chmod(join(repo.dir, "a-build", "out99.txt"), 0o644).catch(() => {});
      await repo.cleanup();
    }
  }, 60_000);

  test("an untracked symlink is diffed as its link text, never followed", async () => {
    const repo = await repoWithCommit();
    const outside = await mkdtemp(join(tmpdir(), "accord-review-outside-"));
    try {
      await writeFile(join(outside, "secret.txt"), "API_TOKEN=SENTINELx1\n", "utf8");
      await symlink(join(outside, "secret.txt"), join(repo.dir, "link"));
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      const result = await gatherStandaloneReviewDiff(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.untracked).toEqual(["link"]);
      expect(result.value.excluded).toEqual([]);
      expect(result.value.raw_diff).toContain("new file mode 120000");
      expect(result.value.raw_diff).not.toContain("SENTINEL");
    } finally {
      await rm(outside, { recursive: true, force: true });
      await repo.cleanup();
    }
  });
});

test("excluded paths are shown with control characters escaped", () => {
  expect(
    formatStandaloneReviewExcluded([
      { path: "a\u001b[2Kb.token", reason: "secret-name" },
      { path: "c\rd", reason: "unreadable" },
    ]),
  ).toBe("a\\x1b[2Kb.token (secret-name), c\\x0dd (unreadable)");
  expect(formatStandaloneReviewPath("del\u007f c1\u009b[2K bidi\u202Etxt.ts")).toBe(
    "del\\x7f c1\\x9b[2K bidi\\u202etxt.ts",
  );
  expect(formatStandaloneReviewPaths(["ok.ts", "x\u2066y.ts"])).toBe("ok.ts, x\\u2066y.ts");
});

describe("standalone review: round 3 fixes", () => {
  test.each([
    ["only an excluded file inside", false],
    ["an excluded and a reviewed file inside", true],
  ])(
    "a tracked file replaced by a directory: excluded files inside never reach a round (%s)",
    async (_label, withReviewed) => {
      const repo = await repoWithCommit();
      try {
        await writeFile(join(repo.dir, "conf"), "plain\n", "utf8");
        await runGit(repo.dir, ["add", "conf"]);
        await runGit(repo.dir, ["commit", "-m", "conf"]);
        await rm(join(repo.dir, "conf"));
        await mkdir(join(repo.dir, "conf"));
        await writeFile(join(repo.dir, "conf", ".envrc"), "export K=SENTINEL-1\n", "utf8");
        await writeFile(join(repo.dir, "conf", "app.yml"), "db_password: SENTINEL-hunter2\n");
        if (withReviewed) {
          await writeFile(join(repo.dir, "conf", "app.ts"), "export const a = 1;\n", "utf8");
        }
        const first = await prepareOk(repo.dir);
        expect(first.value.excluded).toEqual([
          { path: "conf/.envrc", reason: "secret-name" },
          { path: "conf/app.yml", reason: "secret-content" },
        ]);
        expect(await treeFiles(repo.dir, first.value.state_dir, first.value.tree)).toEqual(
          withReviewed ? ["conf/app.ts", "tracked.txt"] : ["tracked.txt"],
        );

        await writeFile(join(repo.dir, "conf", ".envrc"), "export K=SENTINEL-2\n", "utf8");
        await writeFile(join(repo.dir, "conf", "app.yml"), "db_password: SENTINEL-hunter3\n");
        await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
        const second = await prepareOk(repo.dir, { since: first.value.tree });
        expect(second.value.file_list).toEqual(["tracked.txt"]);
        expect(second.value.raw_diff).not.toContain("SENTINEL");
      } finally {
        await repo.cleanup();
      }
    },
  );

  test("a reviewed untracked file that is excluded later is not shown as deleted", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      await writeFile(join(repo.dir, "notes.txt"), "hello\n", "utf8");
      const first = await prepareOk(repo.dir);
      expect(first.value.untracked).toEqual(["notes.txt"]);
      await writeFile(join(repo.dir, "notes.txt"), "hello\nAPI_TOKEN=abc123xyz\n", "utf8");
      await writeFile(join(repo.dir, "tracked.txt"), "v3\n", "utf8");
      const second = await prepareOk(repo.dir, { since: first.value.tree });
      expect(second.value.excluded).toEqual([{ path: "notes.txt", reason: "secret-content" }]);
      expect(second.value.file_list).toEqual(["tracked.txt"]);
      expect(second.value.raw_diff).not.toContain("notes.txt");
    } finally {
      await repo.cleanup();
    }
  });

  test("a reviewed untracked file is not shown as deleted when the next round is a branch round", async () => {
    const repo = await repoWithOrigin();
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      await writeFile(join(repo.dir, "notes.txt"), "hello\n", "utf8");
      const first = await prepareOk(repo.dir);
      expect(first.value.untracked).toEqual(["notes.txt"]);
      await writeFile(join(repo.dir, "tracked.txt"), "v2\nfix\n", "utf8");
      await runGit(repo.dir, ["commit", "-am", "fix"]);
      const second = await prepareOk(repo.dir, { since: first.value.tree });
      expect(second.value.normalized_source).toBe("branch");
      expect(second.value.file_list).toEqual(["tracked.txt"]);
      expect(second.value.raw_diff).not.toContain("notes.txt");
    } finally {
      await repo.cleanup();
    }
  });

  test("an unstaged deletion is in the snapshot; restoring the file is a change", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "gone.ts"), "export const g = 1;\n", "utf8");
      await runGit(repo.dir, ["add", "gone.ts"]);
      await runGit(repo.dir, ["commit", "-m", "gone"]);
      await rm(join(repo.dir, "gone.ts"));
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      const first = await prepareOk(repo.dir);
      expect(await treeFiles(repo.dir, first.value.state_dir, first.value.tree)).toEqual([
        "tracked.txt",
      ]);
      await writeFile(join(repo.dir, "gone.ts"), "export const g = 1;\n", "utf8");
      const second = await prepareOk(repo.dir, { since: first.value.tree });
      expect(second.value.file_list).toEqual(["gone.ts"]);
      expect(second.value.raw_diff).toContain("+export const g = 1;");
    } finally {
      await repo.cleanup();
    }
  });

  test("a same-size edit made in the second the index was written is snapshotted as edited", async () => {
    const repo = await createBareTestRepo();
    try {
      // git compares whole seconds and rehashes an entry only when it is as new as the index
      // file. Commit and edit early in one second, snapshot in a later one: an index copy with a
      // fresh timestamp would trust the stale stat data and keep "v1".
      await new Promise((resolve) => setTimeout(resolve, 1020 - (Date.now() % 1000)));
      await writeFile(join(repo.dir, "f.txt"), "v1\n", "utf8");
      await runGit(repo.dir, ["add", "f.txt"]);
      await runGit(repo.dir, ["commit", "-qm", "init"]);
      await writeFile(join(repo.dir, "f.txt"), "v2\n", "utf8");
      await new Promise((resolve) => setTimeout(resolve, 1300));
      const prepared = await prepareOk(repo.dir);
      expect(prepared.value.file_list).toEqual(["f.txt"]);
      const { stdout } = await execFile("git", ["show", `${prepared.value.tree}:f.txt`], {
        cwd: repo.dir,
        env: storeEnv(prepared.value.state_dir, repo.dir),
      });
      expect(stdout).toBe("v2\n");
    } finally {
      await repo.cleanup();
    }
  });

  test("a new repository with no index file: untracked files are reviewed and snapshotted", async () => {
    const repo = await createBareTestRepo();
    try {
      await writeFile(join(repo.dir, "a.ts"), "export const a = 1;\n", "utf8");
      const prepared = await prepareOk(repo.dir);
      expect(prepared.value.untracked).toEqual(["a.ts"]);
      expect(await treeFiles(repo.dir, prepared.value.state_dir, prepared.value.tree)).toEqual([
        "a.ts",
      ]);
    } finally {
      await repo.cleanup();
    }
  });

  test("an unstaged rename: the new name is reviewed as untracked, the old one is gone", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "a.ts"), "export const a = 1;\n", "utf8");
      await runGit(repo.dir, ["add", "a.ts"]);
      await runGit(repo.dir, ["commit", "-m", "a"]);
      await rm(join(repo.dir, "a.ts"));
      await writeFile(join(repo.dir, "b.ts"), "export const a = 1;\n", "utf8");
      const first = await prepareOk(repo.dir);
      expect(first.value.untracked).toEqual(["b.ts"]);
      expect(await treeFiles(repo.dir, first.value.state_dir, first.value.tree)).toEqual([
        "b.ts",
        "tracked.txt",
      ]);
    } finally {
      await repo.cleanup();
    }
  });

  test("a merge conflict: the snapshot holds the working-tree file the diff showed", async () => {
    const repo = await repoWithCommit();
    try {
      await runGit(repo.dir, ["checkout", "-q", "-b", "side"]);
      await writeFile(join(repo.dir, "tracked.txt"), "side\n", "utf8");
      await runGit(repo.dir, ["commit", "-qam", "side"]);
      await runGit(repo.dir, ["checkout", "-q", "main"]);
      await writeFile(join(repo.dir, "tracked.txt"), "main\n", "utf8");
      await runGit(repo.dir, ["commit", "-qam", "main"]);
      await expect(runGit(repo.dir, ["merge", "-q", "side"])).rejects.toThrow();
      await writeFile(join(repo.dir, "tracked.txt"), "resolved\n", "utf8");
      const first = await prepareOk(repo.dir);
      const { stdout } = await execFile("git", ["show", `${first.value.tree}:tracked.txt`], {
        cwd: repo.dir,
        env: storeEnv(first.value.state_dir, repo.dir),
      });
      expect(stdout).toBe("resolved\n");
    } finally {
      await repo.cleanup();
    }
  });

  test("an assume-unchanged file's local edit stays out of the snapshot", async () => {
    const repo = await repoWithCommit();
    try {
      await writeFile(join(repo.dir, "db.yml"), "password: from-repo\n", "utf8");
      await runGit(repo.dir, ["add", "db.yml"]);
      await runGit(repo.dir, ["commit", "-m", "db"]);
      await runGit(repo.dir, ["update-index", "--assume-unchanged", "db.yml"]);
      await writeFile(join(repo.dir, "db.yml"), "password: LOCAL-SENTINEL\n", "utf8");
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      const first = await prepareOk(repo.dir);
      expect(first.value.raw_diff).not.toContain("LOCAL-SENTINEL");
      const { stdout } = await execFile("git", ["show", `${first.value.tree}:db.yml`], {
        cwd: repo.dir,
        env: storeEnv(first.value.state_dir, repo.dir),
      });
      expect(stdout).toBe("password: from-repo\n");
    } finally {
      await repo.cleanup();
    }
  });

  test("a large index (listing over 10 MiB) is snapshotted without being held in memory", async () => {
    const repo = await repoWithCommit();
    try {
      const empty = (await runGitCapture(repo.dir, ["hash-object", "-w", "/dev/null"])).trim();
      const dir = "a/fairly/long/directory/path/used/to/make/the/index/listing/big";
      const paths = Array.from({ length: 120_000 }, (_, index) => `${dir}/f${index}.txt`);
      await gitRun(["update-index", "-z", "--index-info"], repo.dir, {
        input: `${paths.map((path) => `100644 ${empty}\t${path}`).join("\0")}\0`,
      });
      await runGit(repo.dir, ["commit", "-qm", "many"]);
      await gitRun(["update-index", "--skip-worktree", "-z", "--stdin"], repo.dir, {
        input: `${paths.join("\0")}\0`,
      });
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      const prepared = await prepareOk(repo.dir);
      expect(prepared.value.file_list).toEqual(["tracked.txt"]);
    } finally {
      await repo.cleanup();
    }
  }, 120_000);

  test("branch step errors other than a missing origin/HEAD are reported, not skipped", async () => {
    const repo = await repoWithOrigin();
    try {
      await runGit(repo.dir, ["checkout", "-q", "--orphan", "fresh"]);
      await runGit(repo.dir, ["commit", "-qm", "unrelated", "--allow-empty"]);
      await writeFile(join(repo.dir, "scratch.ts"), "export const s = 1;\n", "utf8");
      const result = await prepareStandaloneReviewContext(repo.dir);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toContain("Failed to gather git diff");
      expect(result.error).toContain("no merge base");
    } finally {
      await repo.cleanup();
    }
  });

  test.skipIf(isRoot)(
    "an unreadable untracked directory is listed, whatever the locale",
    async () => {
      const repo = await repoWithCommit();
      const locked = join(repo.dir, "locked");
      const saved = { LC_ALL: process.env.LC_ALL, LANGUAGE: process.env.LANGUAGE };
      try {
        await mkdir(locked);
        await writeFile(join(locked, "a.ts"), "export const a = 1;\n", "utf8");
        await chmod(locked, 0o000);
        await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
        process.env.LC_ALL = "de_DE.UTF-8";
        process.env.LANGUAGE = "de";
        const result = await gatherStandaloneReviewDiff(repo.dir);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value.excluded).toEqual([{ path: "locked/", reason: "unreadable" }]);
      } finally {
        for (const [name, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
        await chmod(locked, 0o755);
        await repo.cleanup();
      }
    },
  );

  test("a branch round never diffs an untracked file; a local round does", async () => {
    const repo = await repoWithOrigin();
    const trace = join(repo.dir, "..", `${join(repo.dir).split("/").pop()}-trace.log`);
    const savedTrace = process.env.GIT_TRACE;
    try {
      await writeFile(join(repo.dir, "tracked.txt"), "v2\n", "utf8");
      await runGit(repo.dir, ["commit", "-am", "second"]);
      await writeFile(join(repo.dir, "scratch.txt"), "scratch\n", "utf8");
      process.env.GIT_TRACE = trace;
      const branch = await prepareOk(repo.dir);
      expect(branch.value.normalized_source).toBe("branch");
      expect(await readFile(trace, "utf8")).not.toContain("--no-index");

      await writeFile(join(repo.dir, "tracked.txt"), "v3\n", "utf8");
      const local = await prepareOk(repo.dir);
      expect(local.value.untracked).toEqual(["scratch.txt"]);
      expect(await readFile(trace, "utf8")).toContain("--no-index");
    } finally {
      if (savedTrace === undefined) delete process.env.GIT_TRACE;
      else process.env.GIT_TRACE = savedTrace;
      await rm(trace, { force: true });
      await repo.cleanup();
    }
  });
});

/** `*.enc` goes through a textconv driver, `*.x` through an external diff command. */
async function withDiffDrivers(dir: string): Promise<void> {
  await writeFile(join(dir, ".gitattributes"), "*.enc diff=dec\n*.x diff=ext\n", "utf8");
  await runGit(dir, ["config", "diff.dec.textconv", "sed s/CIPHER/PLAIN-SENTINEL/"]);
  await runGit(dir, ["config", "diff.ext.command", "echo EXT-SENTINEL"]);
}

async function expectRawDiff(raw: string, lines: string[]): Promise<void> {
  for (const line of lines) expect(raw).toContain(line);
  expect(raw).not.toContain("PLAIN-SENTINEL");
  expect(raw).not.toContain("EXT-SENTINEL");
}

describe("standalone review: diff drivers are off at every diff call", () => {
  test("local changes vs HEAD", async () => {
    const repo = await repoWithCommit();
    try {
      await withDiffDrivers(repo.dir);
      await writeFile(join(repo.dir, "a.enc"), "CIPHER-1\n", "utf8");
      await writeFile(join(repo.dir, "b.x"), "RAW-1\n", "utf8");
      await runGit(repo.dir, ["add", "-A"]);
      await runGit(repo.dir, ["commit", "-qm", "drivers"]);
      await writeFile(join(repo.dir, "a.enc"), "CIPHER-2\n", "utf8");
      await writeFile(join(repo.dir, "b.x"), "RAW-2\n", "utf8");
      const prepared = await prepareOk(repo.dir);
      await expectRawDiff(prepared.value.raw_diff, ["+CIPHER-2", "+RAW-2"]);
      await writeFile(join(repo.dir, "a.enc"), "CIPHER-3\n", "utf8");
      await writeFile(join(repo.dir, "b.x"), "RAW-3\n", "utf8");
      const since = await prepareOk(repo.dir, { since: prepared.value.tree });
      await expectRawDiff(since.value.raw_diff, ["+CIPHER-3", "+RAW-3"]);
    } finally {
      await repo.cleanup();
    }
  });

  test("unborn HEAD: staged and unstaged layers", async () => {
    const repo = await createBareTestRepo();
    try {
      await withDiffDrivers(repo.dir);
      await writeFile(join(repo.dir, "a.enc"), "CIPHER-1\n", "utf8");
      await writeFile(join(repo.dir, "b.x"), "RAW-1\n", "utf8");
      await runGit(repo.dir, ["add", "-A"]);
      await writeFile(join(repo.dir, "a.enc"), "CIPHER-2\n", "utf8");
      await writeFile(join(repo.dir, "b.x"), "RAW-2\n", "utf8");
      const result = await gatherStandaloneReviewDiff(repo.dir);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.local_layers).toEqual(["staged", "unstaged"]);
      await expectRawDiff(result.value.raw_diff, ["+CIPHER-1", "+CIPHER-2", "+RAW-1", "+RAW-2"]);
    } finally {
      await repo.cleanup();
    }
  });

  test("branch vs origin/HEAD", async () => {
    const repo = await repoWithOrigin();
    try {
      await withDiffDrivers(repo.dir);
      await writeFile(join(repo.dir, "a.enc"), "CIPHER-1\n", "utf8");
      await writeFile(join(repo.dir, "b.x"), "RAW-1\n", "utf8");
      await runGit(repo.dir, ["add", "-A"]);
      await runGit(repo.dir, ["commit", "-qm", "drivers"]);
      await runGit(repo.dir, ["push", "-q", "origin", "main"]);
      await writeFile(join(repo.dir, "a.enc"), "CIPHER-2\n", "utf8");
      await writeFile(join(repo.dir, "b.x"), "RAW-2\n", "utf8");
      await runGit(repo.dir, ["commit", "-qam", "change"]);
      const prepared = await prepareOk(repo.dir);
      expect(prepared.value.normalized_source).toBe("branch");
      await expectRawDiff(prepared.value.raw_diff, ["+CIPHER-2", "+RAW-2"]);
    } finally {
      await repo.cleanup();
    }
  });

  test("untracked files", async () => {
    const repo = await repoWithCommit();
    try {
      await withDiffDrivers(repo.dir);
      await runGit(repo.dir, ["add", ".gitattributes"]);
      await runGit(repo.dir, ["commit", "-qm", "attrs"]);
      await writeFile(join(repo.dir, "new.enc"), "CIPHER-new\n", "utf8");
      await writeFile(join(repo.dir, "new.x"), "RAW-new\n", "utf8");
      const prepared = await prepareOk(repo.dir);
      expect(prepared.value.untracked).toEqual(["new.enc", "new.x"]);
      await expectRawDiff(prepared.value.raw_diff, ["+CIPHER-new", "+RAW-new"]);
    } finally {
      await repo.cleanup();
    }
  });
});
