import { describe, expect, test } from "bun:test";
import { execFile as execFileCb } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import gitReviewTasksDef from "../src/defs/git-review-tasks.js";
import type { GitToolExecuteContext } from "../src/framework.js";
import { formatReviewContext, runGitReviewContext } from "../src/lib/review/context.js";
import { formatReviewTasks, readReviewShards, runGitReviewTasks } from "../src/lib/review/tasks.js";

const execFile = promisify(execFileCb);

describe("accord-git standalone review wrappers", () => {
  test("runGitReviewTasks passes local_layers into briefs", () => {
    const { tasks } = runGitReviewTasks({
      diff_path: "/tmp/diff.patch",
      source: "local",
      file_list: ["a.test.ts"],
      local_layers: ["staged", "unstaged"],
      test_output: "ok",
    });
    expect(tasks.some((task) => task.agent === "review-test")).toBe(true);
    expect(tasks[0]?.task).toContain("local_layers: staged+unstaged");
  });

  test("formatReviewTasks mentions two-wave hint when review-test present", () => {
    const text = formatReviewTasks({
      tasks: [
        { agent: "review-code", task: "x" },
        { agent: "review-security", task: "x" },
        { agent: "review-test", task: "x" },
      ],
    });
    expect(text).toContain("review-test");
    expect(text).toContain("after test_output exists");
  });

  test("formatReviewContext warns when unstaged layer included", () => {
    const text = formatReviewContext({
      source: "local",
      normalized_source: "local",
      repo_root: "/repo",
      file_list: ["a.ts"],
      diff_path: "/tmp/diff.patch",
      temp_dir: "/tmp",
      excerpt: "",
      test_command: "bun test",
      has_test_files: true,
      includes_unstaged: true,
    });
    expect(text).toContain("Warning:");
    expect(text).toContain("unstaged");
  });

  test("git_review_tasks accepts staged alias and rejects invalid source", async () => {
    const execute = gitReviewTasksDef.execute;
    if (!execute) {
      throw new Error("git_review_tasks execute missing");
    }
    const ctx = {
      cwd: process.cwd(),
      signal: undefined,
      onUpdate: undefined,
    } satisfies GitToolExecuteContext;
    const okResult = await execute(
      {
        diff_path: "/tmp/diff.patch",
        source: "staged",
        file_list: ["x.test.ts"],
        test_output: "pass",
      },
      ctx,
    );
    expect(okResult.isError).not.toBe(true);
    expect(okResult.text).toContain("review-test");

    const bad = await execute(
      {
        diff_path: "/tmp/diff.patch",
        source: "invalid" as "local",
        file_list: ["x.ts"],
      },
      ctx,
    );
    expect(bad.isError).toBe(true);
  });

  test("git_review_context shards a large local diff and git_review_tasks builds a set per shard", async () => {
    const dir = await mkdtemp(join(tmpdir(), "accord-review-shards-"));
    try {
      await execFile("git", ["init", "-q", "-b", "main"], { cwd: dir });
      await execFile(
        "git",
        ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "i"],
        {
          cwd: dir,
        },
      );
      // 3 folders x 40 KiB: over one 60 KiB shard budget.
      for (const folder of ["alpha", "beta", "gamma"]) {
        await mkdir(join(dir, folder));
        const body = Array.from(
          { length: 1000 },
          (_, n) => `line ${String(n)} ${folder} padding padding\n`,
        ).join("");
        await writeFile(join(dir, folder, "file.ts"), body, "utf8");
      }
      const context = await runGitReviewContext(dir);
      const details = context.details as {
        shards?: { index: number; files: string[]; diff_path: string }[];
        shards_path?: string;
        ledger_path?: string;
        ledger_exists?: boolean;
        tree?: string;
        temp_dir?: string;
      };
      try {
        expect(details.tree).toMatch(/^[0-9a-f]{40}$/);
        expect(details.ledger_path).toBe(
          join(realpathSync(dir), ".git", "accord-review", "ledger.json"),
        );
        expect(details.ledger_exists).toBe(false);
        expect((details.shards ?? []).length).toBeGreaterThan(1);
        const allFiles = (details.shards ?? []).flatMap((shard) => shard.files).sort();
        expect(allFiles).toEqual(["alpha/file.ts", "beta/file.ts", "gamma/file.ts"]);
        expect(context.text).toContain("Shards:");

        const { tasks, sharded } = runGitReviewTasks({
          diff_path: "/unused",
          source: "local",
          file_list: allFiles,
          shards_path: details.shards_path,
          invariants: ["No secret is printed."],
        });
        expect(sharded).toBe(true);
        expect(tasks.length).toBe((details.shards ?? []).length * 2);
        expect(tasks.every((task) => task.task.includes("1. No secret is printed."))).toBe(true);
        expect(formatReviewTasks({ tasks, sharded })).toContain("files_reviewed");
      } finally {
        if (details.temp_dir) await rm(details.temp_dir, { recursive: true, force: true });
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("readReviewShards rejects a malformed shards file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "accord-review-badshards-"));
    try {
      const path = join(dir, "shards.json");
      await writeFile(
        path,
        JSON.stringify({ shards: [{ index: 1, files: ["a.ts"], diff_path: "relative.diff" }] }),
      );
      expect(() => readReviewShards(path)).toThrow("malformed");
      await writeFile(path, JSON.stringify({ shards: [] }));
      expect(() => readReviewShards(path)).toThrow("no shards");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
