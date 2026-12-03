import { describe, expect, test } from "bun:test";
import { defineTool, runToolDef } from "@clive.shirley/accord-integrations/src/framework.js";

type P = { id: string };
type R = { value: string };

function makeDef(opts: {
  authed: boolean;
  execute: (p: P) => Promise<R>;
  mcpMapParams?: (p: P) => Record<string, unknown>;
}) {
  return defineTool<P, R>({
    name: "fake-tool",
    label: "Fake",
    description: "test double",
    params: { id: "string" },
    auth: { check: () => opts.authed, service: "fake" },
    execute: opts.execute,
    ...(opts.mcpMapParams
      ? {
          mcp: {
            // Not declared in any mcp.json, so the fallback is never available.
            server: "accord-tools-test-no-such-server",
            tool: "get",
            mapParams: opts.mcpMapParams,
            mapResult: (raw: unknown) => raw as R,
          },
        }
      : {}),
    format: (r, p) => ({ text: `${p.id}=${r.value}`, details: { value: r.value } }),
  });
}

describe("runToolDef", () => {
  test("formats the native result when auth passes", async () => {
    const def = makeDef({ authed: true, execute: async () => ({ value: "ok" }) });
    expect(await runToolDef(def, { id: "a" })).toEqual({
      text: "a=ok",
      details: { value: "ok" },
    });
  });

  test("reports missing auth when no provider is available", async () => {
    let called = false;
    const def = makeDef({
      authed: false,
      execute: async () => {
        called = true;
        return { value: "x" };
      },
    });
    await expect(runToolDef(def, { id: "a" })).rejects.toThrow("fake auth not configured");
    expect(called).toBe(false);
  });

  test("a native error is the answer: MCP is not tried by default", async () => {
    let mcpTried = false;
    const def = makeDef({
      authed: true,
      execute: async () => {
        throw new Error("API error (404)");
      },
      mcpMapParams: () => {
        mcpTried = true;
        return {};
      },
    });
    await expect(runToolDef(def, { id: "a" })).rejects.toThrow("API error (404)");
    expect(mcpTried).toBe(false);
  });

  test("fallbackOnError skips an MCP fallback that is not configured", async () => {
    const def = makeDef({
      authed: true,
      execute: async () => {
        throw new Error("API error (500)");
      },
      mcpMapParams: () => ({}),
    });
    await expect(runToolDef(def, { id: "a" }, { fallbackOnError: true })).rejects.toThrow(
      "API error (500)",
    );
  });
});
