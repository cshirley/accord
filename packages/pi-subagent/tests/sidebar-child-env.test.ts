import { describe, expect, test } from "bun:test";
import { sidebarChildEnv } from "../src/spawn/child.js";

describe("sidebarChildEnv", () => {
  test("marks the child and gives it its own sidebar identity", () => {
    const env = sidebarChildEnv("phase-test", "Run the suite");
    expect(env.TMUX_AGENT_SIDEBAR_ROLE).toBe("child");
    expect(env.TMUX_AGENT_SIDEBAR_AGENT_TYPE).toBe("phase-test");
    expect(env.TMUX_AGENT_SIDEBAR_TASK).toBe("Run the suite");
    // Hex only: no `:` or `,`, which delimit @pane_subagents entries.
    expect(env.TMUX_AGENT_SIDEBAR_AGENT_ID).toMatch(/^[0-9a-f]{12}$/);
  });

  test("ids differ between children so parallel rows stay distinct", () => {
    const a = sidebarChildEnv("review-code", "x").TMUX_AGENT_SIDEBAR_AGENT_ID;
    const b = sidebarChildEnv("review-code", "x").TMUX_AGENT_SIDEBAR_AGENT_ID;
    expect(a).not.toBe(b);
  });

  test("caps the task passed through the environment", () => {
    const env = sidebarChildEnv("phase-code", "t".repeat(5000));
    expect(env.TMUX_AGENT_SIDEBAR_TASK.length).toBe(200);
  });
});
