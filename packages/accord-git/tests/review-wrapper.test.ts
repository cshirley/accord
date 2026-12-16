import { describe, expect, test } from "bun:test";
import { execFile as execFileCb } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import gitReviewContextDef from "../src/defs/git-review-context.js";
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
        for (const shard of details.shards ?? []) {
          const body = await readFile(shard.diff_path, "utf8");
          for (const file of allFiles) {
            expect(body.includes(`diff --git a/${file} `)).toBe(shard.files.includes(file));
          }
        }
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

  test("the tool defs pass since, invariants, ledger_path and shards_path through", async () => {
    const contextExecute = gitReviewContextDef.execute;
    const tasksExecute = gitReviewTasksDef.execute;
    if (!contextExecute || !tasksExecute) throw new Error("execute missing");
    const dir = await mkdtemp(join(tmpdir(), "accord-review-defs-"));
    const temps: string[] = [];
    try {
      await execFile("git", ["init", "-q", "-b", "main"], { cwd: dir });
      await writeFile(join(dir, "a.txt"), "one\n", "utf8");
      await execFile("git", ["add", "a.txt"], { cwd: dir });
      await execFile("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "i"], {
        cwd: dir,
      });
      await writeFile(join(dir, "a.txt"), "two\n", "utf8");
      await writeFile(join(dir, "b.txt"), "bee\n", "utf8");
      const ctx = {
        cwd: dir,
        signal: undefined,
        onUpdate: undefined,
      } satisfies GitToolExecuteContext;

      const first = await contextExecute({}, ctx);
      const firstDetails = first.details as {
        tree: string;
        ledger_path: string;
        ledger_exists: boolean;
        temp_dir: string;
      };
      temps.push(firstDetails.temp_dir);
      expect(firstDetails.ledger_exists).toBe(false);
      expect(first.text).toContain("(none yet)");
      await writeFile(firstDetails.ledger_path, "{}\n", "utf8");

      await writeFile(join(dir, "b.txt"), "bee\nfix\n", "utf8");
      const second = await contextExecute({ since: firstDetails.tree }, ctx);
      const secondDetails = second.details as {
        since?: string;
        ledger_exists: boolean;
        file_list: string[];
        temp_dir: string;
      };
      temps.push(secondDetails.temp_dir);
      expect(secondDetails.since).toBe(firstDetails.tree);
      expect(secondDetails.ledger_exists).toBe(true);
      expect(secondDetails.file_list).toEqual(["b.txt"]);
      expect(second.text).toContain("Change-only review");
      expect(second.text).not.toContain("(none yet)");

      const blank = await runGitReviewContext(dir, { since: "  " });
      const blankDetails = blank.details as { since?: string; temp_dir: string };
      temps.push(blankDetails.temp_dir);
      expect(blankDetails.since).toBeUndefined();

      const tasks = await tasksExecute(
        {
          diff_path: "/tmp/diff.patch",
          source: "local",
          file_list: ["a.ts"],
          invariants: ["R1 holds."],
          ledger_path: "/x/ledger.json",
        },
        ctx,
      );
      const built = (tasks.details as { tasks: { task: string }[] }).tasks;
      expect(built.length).toBe(2);
      for (const task of built) {
        expect(task.task).toContain("1. R1 holds.");
        expect(task.task).toContain("/x/ledger.json");
        expect(task.task).toContain("Depth rules");
      }

      const badShards = join(dir, "bad-shards.json");
      await writeFile(
        badShards,
        JSON.stringify({ shards: [{ index: "x", files: [], diff_path: "/a" }] }),
      );
      const bad = await tasksExecute(
        {
          diff_path: "/tmp/diff.patch",
          source: "local",
          file_list: ["a.ts"],
          shards_path: badShards,
        },
        ctx,
      );
      expect(bad.isError).toBe(true);
      expect(bad.text).toContain("Could not build review tasks");
    } finally {
      for (const temp of temps) await rm(temp, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  });

  test.each([
    [
      "index not a number",
      { shards: [{ index: "1", files: ["a"], diff_path: "/a" }] },
      "malformed",
    ],
    ["files not strings", { shards: [{ index: 1, files: [1], diff_path: "/a" }] }, "malformed"],
    ["files missing", { shards: [{ index: 1, diff_path: "/a" }] }, "malformed"],
    ["diff_path missing", { shards: [{ index: 1, files: ["a"] }] }, "malformed"],
    ["no shards key", {}, "no shards"],
  ])("readReviewShards rejects %s", async (_name, content, message) => {
    const dir = await mkdtemp(join(tmpdir(), "accord-review-shapes-"));
    try {
      const path = join(dir, "shards.json");
      await writeFile(path, JSON.stringify(content));
      expect(() => readReviewShards(path)).toThrow(message);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("formatReviewContext and formatReviewTasks show the new state", () => {
    const text = formatReviewContext({
      source: "local",
      normalized_source: "local",
      repo_root: "/repo",
      file_list: ["a.ts"],
      diff_path: "/tmp/diff.patch",
      temp_dir: "/tmp",
      excerpt: "",
      test_command: null,
      has_test_files: false,
      includes_unstaged: false,
      tree: "b".repeat(40),
      ledger_path: "/repo/.git/accord-review/ledger.json",
      ledger_exists: false,
      untracked: ["a.ts"],
      excluded: [{ path: ".envrc", reason: "secret-name" }],
    });
    expect(text).toContain(`Snapshot tree (pass as since next round): ${"b".repeat(40)}`);
    expect(text).toContain("ledger.json (none yet)");
    expect(text).toContain("Untracked files included as new files: a.ts");
    expect(text).toContain(
      "Security review incomplete: 1 untracked file(s) not reviewed or passed on: .envrc (secret-name)",
    );

    const summary = formatReviewTasks({
      tasks: [
        { agent: "review-code", task: "x", shard: 1 },
        { agent: "review-security", task: "x", shard: 1 },
        { agent: "review-code", task: "x", shard: 2 },
        { agent: "review-security", task: "x", shard: 2 },
      ],
      sharded: true,
    });
    expect(summary).toContain("Sharded: 2 shard(s)");
    expect(summary).toContain("subagent task(s): review-code, review-security.");
  });

  test("formatReviewContext escapes control and bidi characters in file names", () => {
    const evil = "x\u001b[2J‮y.ts";
    const text = formatReviewContext({
      source: "local",
      normalized_source: "local",
      repo_root: "/repo",
      file_list: [evil],
      diff_path: "/tmp/diff.patch",
      temp_dir: "/tmp",
      excerpt: "",
      test_command: null,
      has_test_files: false,
      includes_unstaged: false,
      untracked: [evil],
    });
    expect(text).toContain("Files (1): x\\x1b[2J\\u202ey.ts");
    expect(text).toContain("Untracked files included as new files: x\\x1b[2J\\u202ey.ts");
    expect(text).not.toContain("\u001b");
    expect(text).not.toContain("‮");
  });
});
