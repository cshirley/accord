import { describe, expect, test } from "bun:test";
import { execFile as execFileCb } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { assembleSmartDiff } from "../src/lib/diff.js";

const execFile = promisify(execFileCb);

describe("assembleSmartDiff", () => {
  test("never runs a textconv or external diff driver (staged and unstaged)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "accord-smart-diff-"));
    const git = (args: string[]) => execFile("git", args, { cwd: dir });
    try {
      await git(["init", "-q", "-b", "main"]);
      await git(["config", "user.email", "test@example.com"]);
      await git(["config", "user.name", "Accord Test"]);
      // A textconv driver (sops, gpg) would decrypt into the diff an agent reads.
      await writeFile(join(dir, ".gitattributes"), "*.enc diff=dec\n*.x diff=ext\n", "utf8");
      await git(["config", "diff.dec.textconv", "sed s/CIPHER/PLAIN-SENTINEL/"]);
      await git(["config", "diff.ext.command", "echo EXT-SENTINEL"]);
      await writeFile(join(dir, "a.enc"), "CIPHER-1\n", "utf8");
      await writeFile(join(dir, "b.x"), "RAW-1\n", "utf8");
      await git(["add", "-A"]);
      await git(["commit", "-qm", "init"]);
      await writeFile(join(dir, "a.enc"), "CIPHER-2\n", "utf8");
      await git(["add", "a.enc"]);
      await writeFile(join(dir, "b.x"), "RAW-2\n", "utf8");

      const result = await assembleSmartDiff(dir);

      expect(result.diff).toContain("+CIPHER-2");
      expect(result.diff).toContain("+RAW-2");
      expect(result.diff).not.toContain("PLAIN-SENTINEL");
      expect(result.diff).not.toContain("EXT-SENTINEL");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
