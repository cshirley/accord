import { describe, expect, test } from "bun:test";
import { classify } from "../src/guardrail/patterns";

const categories = (cmd: string) => classify(cmd).map((m) => m.category);

describe("classify: temp directory removal", () => {
  test.each([
    "rm -rf /tmp/foo",
    "rm -rf /private/tmp/claude-503/s/721364645518/scratchpad/x",
    "rm -rf /var/folders/0x/hptg9jds7xd8jfhb2z13f9jc0000gq/T/pr-review-2131-zBbGv7",
    'rm -rf "$TMPDIR/pr-review-1"',
    "rm -rf ${TMPDIR}/x /tmp/y",
    "rm -r -f -- /tmp/a",
    "git worktree remove /tmp/wt && rm -rf /tmp/wt-scratch",
  ])("allows %p", (cmd) => {
    expect(categories(cmd)).not.toContain("destructive-fs");
  });

  test.each([
    "rm -rf /",
    "rm -rf /tmp",
    "rm -rf /tmp/",
    "rm -rf /tmp/../etc",
    "rm -rf /tmp/x/../../Users",
    "rm -rf /tmp/*",
    "rm -rf /tmp/$HOME",
    "rm -rf /tmp/x ~/src",
    "rm -rf /tmp/x; rm -rf ~/src",
    "rm -rf /tmp/x && rm -rf ~/src",
    "rm -rf /tmp/x`rm -rf ~`",
    "rm -rf /tmpfoo",
    "rm -rf /private/etc",
    'rm -rf "/tmp/x',
  ])("still flags %p", (cmd) => {
    expect(categories(cmd)).toContain("destructive-fs");
  });
});
