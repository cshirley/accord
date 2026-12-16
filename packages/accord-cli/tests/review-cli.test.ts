import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { execFile as execFileCb } from "node:child_process";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { runReviewCommand } from "../src/commands/review.js";
import type { CliContext } from "../src/context.js";
import type { AgentHarness } from "../src/harnesses/types.js";

const execFile = promisify(execFileCb);

async function repoWithEdit(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "accord-review-cli-"));
  const git = (args: string[]) => execFile("git", args, { cwd: dir });
  await git(["init", "-q", "-b", "main"]);
  await git(["config", "user.email", "test@example.com"]);
  await git(["config", "user.name", "Accord Test"]);
  await writeFile(join(dir, "tracked.txt"), "v1\n", "utf8");
  await git(["add", "tracked.txt"]);
  await git(["commit", "-qm", "init"]);
  await writeFile(join(dir, "tracked.txt"), "v2\n", "utf8");
  return dir;
}

describe("accord review (CLI)", () => {
  const spies: { mockRestore: () => void }[] = [];
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  test("warns about excluded untracked files and sends depth rules to every reviewer", async () => {
    const dir = await repoWithEdit();
    try {
      await writeFile(join(dir, ".envrc"), "export X=1\n", "utf8");
      const stderr: string[] = [];
      spies.push(
        spyOn(console, "error").mockImplementation((...args: unknown[]) => {
          stderr.push(args.join(" "));
        }),
        spyOn(console, "log").mockImplementation(() => {}),
      );
      const spawned: { agent: string; task: string }[] = [];
      const harness = {
        spawnSubagent: async (request: { agent: string; task: string }) => {
          spawned.push(request);
          return { exitCode: 0, parsedReturn: { verdict: "clean", findings: [] } };
        },
      } as unknown as AgentHarness;
      const ctx = { cwd: dir, devConfig: null } as unknown as CliContext;

      const code = await runReviewCommand(ctx, harness, {});

      expect(code).toBe(0);
      expect(
        stderr.some((line) =>
          line.includes("Not reviewed (untracked, not passed on): .envrc (secret-name)"),
        ),
      ).toBe(true);
      expect(spawned.length).toBeGreaterThan(0);
      for (const request of spawned) {
        expect(request.task).toContain("Depth rules");
        expect(request.task).not.toContain(".envrc");
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("escapes control characters in excluded names, runs exactly code and security, removes the temp dir", async () => {
    const dir = await repoWithEdit();
    try {
      // A terminal escape in a file name must reach stderr as text, never as a raw ESC byte.
      await writeFile(join(dir, "evil\u001b[2J.pem"), "x\n", "utf8");
      const stderr: string[] = [];
      spies.push(
        spyOn(console, "error").mockImplementation((...args: unknown[]) => {
          stderr.push(args.join(" "));
        }),
        spyOn(console, "log").mockImplementation(() => {}),
      );
      const spawned: { agent: string; task: string }[] = [];
      const harness = {
        spawnSubagent: async (request: { agent: string; task: string }) => {
          spawned.push(request);
          return { exitCode: 0, parsedReturn: { verdict: "clean", findings: [] } };
        },
      } as unknown as AgentHarness;
      const ctx = { cwd: dir, devConfig: null } as unknown as CliContext;

      const code = await runReviewCommand(ctx, harness, {});

      expect(code).toBe(0);
      const warning = stderr.find((line) => line.includes("Not reviewed"));
      expect(warning).toContain("evil\\x1b[2J.pem (secret-name)");
      expect(stderr.join("\n")).not.toContain("\u001b[2J");
      expect(spawned.map((request) => request.agent).sort()).toEqual([
        "review-code",
        "review-security",
      ]);
      const diffPath = stderr
        .map((line) => /at (\/\S+)\.$/.exec(line)?.[1])
        .find((path) => path !== undefined);
      expect(diffPath).toBeDefined();
      await expect(access(diffPath as string)).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
