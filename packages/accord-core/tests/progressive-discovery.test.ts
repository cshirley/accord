import { afterEach, describe, expect, test } from "bun:test";
import { isProgressiveToolsEnabled } from "../src/tools/progressive-discovery.js";

describe("isProgressiveToolsEnabled", () => {
  const keys = ["PI_PROGRESSIVE_TOOLS", "ACCORD_DYNAMIC_TOOLS"] as const;
  const saved: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  test("master env disables all", () => {
    for (const key of keys) saved[key] = process.env[key];
    process.env.PI_PROGRESSIVE_TOOLS = "0";
    expect(isProgressiveToolsEnabled("ACCORD_DYNAMIC_TOOLS")).toBe(false);
  });

  test("package env can disable when master unset", () => {
    for (const key of keys) saved[key] = process.env[key];
    delete process.env.PI_PROGRESSIVE_TOOLS;
    process.env.ACCORD_DYNAMIC_TOOLS = "0";
    expect(isProgressiveToolsEnabled("ACCORD_DYNAMIC_TOOLS")).toBe(false);
  });
});
