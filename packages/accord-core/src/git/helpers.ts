/**
 * Minimal git helpers for harness commit steps (no Pi tool dependency).
 */

import { execFile as execFileCb, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFile = promisify(execFileCb);

const SECRET_PATTERNS = [
  /\.env($|\.)/,
  /\.pem$/,
  /\.key$/,
  /\.p12$/,
  /\.pfx$/,
  /credentials/i,
  /\.keystore$/,
  /id_rsa/,
  /id_ed25519/,
  /\.secret/,
  /token\.json$/i,
];

export function isSecretFile(path: string): boolean {
  return SECRET_PATTERNS.some((p) => p.test(path));
}

export async function gitRoot(cwd: string, signal?: AbortSignal): Promise<string> {
  const { stdout } = await execFile("git", ["rev-parse", "--show-toplevel"], { cwd, signal });
  return stdout.trim();
}

export async function git(args: string[], cwd: string, signal?: AbortSignal): Promise<string> {
  return (await gitRun(args, cwd, { signal })).stdout;
}

/** `git` with an optional env, returning stderr too (git reports some failures as warnings). */
export async function gitRun(
  args: string[],
  cwd: string,
  options: { env?: NodeJS.ProcessEnv; signal?: AbortSignal; input?: string } = {},
): Promise<{ stdout: string; stderr: string }> {
  const running = execFile("git", args, {
    cwd,
    signal: options.signal,
    env: options.env,
    maxBuffer: 10 * 1024 * 1024,
  });
  if (options.input !== undefined) {
    // git may exit before reading all of stdin (EPIPE); its exit code carries the real failure,
    // so a stream error must not become an uncaught exception.
    running.child.stdin?.on("error", () => {});
    running.child.stdin?.end(options.input);
  }
  const { stdout, stderr } = await running;
  return { stdout, stderr };
}

/** Paths from `git status --porcelain` (repo-relative). */
export function extractStatusPaths(statusRaw: string): string[] {
  const paths: string[] = [];
  for (const line of statusRaw.split("\n")) {
    if (!line.trim()) continue;
    const rest = line.slice(3);
    if (rest.includes(" -> ")) {
      const [, to] = rest.split(" -> ");
      if (to) paths.push(to.trim());
    } else {
      paths.push(rest.trim());
    }
  }
  return paths;
}

export async function commitWithMessage(
  cwd: string,
  files: string[],
  message: string,
  signal?: AbortSignal,
  options: { allowEmpty?: boolean } = {},
): Promise<{ hash: string }> {
  const root = await gitRoot(cwd, signal);
  for (const file of files) {
    await git(["add", "--", file], root, signal);
  }
  const staged = await git(["diff", "--staged", "--stat"], root, signal);
  if (!staged.trim() && !options.allowEmpty) {
    throw new Error("Nothing staged. Files may be unchanged.");
  }

  const dir = await mkdtemp(join(tmpdir(), "accord-commit-"));
  const msgFile = join(dir, "message.txt");
  try {
    await writeFile(msgFile, message, "utf8");
    const commitArgs = ["commit", "-F", msgFile];
    if (options.allowEmpty && !staged.trim()) commitArgs.push("--allow-empty");
    await git(commitArgs, root, signal);
  } finally {
    await unlink(msgFile).catch(() => {});
  }

  const hash = (await git(["rev-parse", "--short", "HEAD"], root, signal)).trim();
  return { hash };
}

/**
 * Synchronous fingerprint of the working tree (HEAD + uncommitted diff, excluding `.tasks/`).
 * `null` outside a git repository. Used to detect a "blind" unblock (nothing changed since the
 * block).
 */
export function worktreeFingerprintSync(cwd: string = process.cwd()): string | null {
  const run = (args: string[]): string | null => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return result.status === 0 ? result.stdout : null;
  };
  const head = run(["rev-parse", "HEAD"]);
  if (head === null) return null;
  const diff = run(["diff", "HEAD", "--", ".", ":(exclude).tasks"]) ?? "";
  const untracked =
    run(["ls-files", "--others", "--exclude-standard", "--", ".", ":(exclude).tasks"]) ?? "";
  return createHash("sha1").update(head).update(diff).update(untracked).digest("hex");
}
