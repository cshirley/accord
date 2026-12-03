/**
 * Host-neutral registry over accord-git and accord-integrations tool defs.
 * The accord-tools CLI is the only way any harness (pi, Claude Code, Cursor, CI)
 * runs these tools; none of them registers the defs as native tools.
 */

import { gitToolDefs } from "@clive.shirley/accord-git/src/index.js";
import { runToolDef } from "@clive.shirley/accord-integrations/src/framework.js";
import { integrationToolDefs } from "@clive.shirley/accord-integrations/src/index.js";
import { resetMcpRegistry } from "@clive.shirley/accord-integrations/src/mcp-registry.js";

export type ParamDef = {
  type: "string" | "number" | "boolean" | "string[]" | "number[]";
  required?: boolean;
  default?: unknown;
  description?: string;
};

export type NeutralTool = {
  name: string;
  kind: "git" | "integration";
  /** True for tools that mutate external state (shown by list/describe). */
  writes: boolean;
  description: string;
  params: Record<string, ParamDef | ParamDef["type"]>;
  run: (params: Record<string, unknown>, cwd: string) => Promise<ToolOutput>;
  authCheck?: { check: () => boolean; service: string };
};

export type ToolOutput = { ok: boolean; text: string; details?: unknown };

type AnyDef = {
  name: string;
  description: string;
  params: NeutralTool["params"];
  execute: (p: never, ctx?: never) => Promise<unknown>;
  format?: (r: never, p: never) => { text: string; details: object };
  auth?: { check: () => boolean; service: string };
};

const WRITE_TOOLS = new Set([
  "git_commit_execute",
  "gh_pr_submit",
  "pr_review_post",
  "slack_send",
  "slack-sendMessage",
  "atlassian-addCommentToJiraIssue",
  "atlassian-createJiraIssue",
  "atlassian-createIssueLink",
]);

function isWrite(name: string): boolean {
  return WRITE_TOOLS.has(name) || /send|post|submit|execute|create/i.test(name);
}

function wrap(def: AnyDef, kind: NeutralTool["kind"]): NeutralTool {
  return {
    name: def.name,
    kind,
    writes: isWrite(def.name),
    description: def.description,
    params: def.params,
    authCheck: def.auth,
    async run(params, cwd) {
      try {
        if (kind === "git") {
          const r = (await def.execute(
            params as never,
            {
              cwd,
              signal: undefined,
              onUpdate: undefined,
            } as never,
          )) as { text: string; details?: unknown; isError?: boolean };
          return { ok: !r.isError, text: r.text, details: r.details };
        }
        // Native provider when auth passes, else the def's MCP fallback.
        const f = await runToolDef(def as never, params as never);
        return { ok: true, text: f.text, details: f.details };
      } catch (error) {
        return { ok: false, text: error instanceof Error ? error.message : String(error) };
      } finally {
        // Close any MCP fallback servers this run spawned so the CLI can exit.
        if (kind === "integration") resetMcpRegistry();
      }
    },
  };
}

export function neutralTools(): NeutralTool[] {
  return [
    ...(gitToolDefs as unknown as AnyDef[]).map((d) => wrap(d, "git")),
    ...(integrationToolDefs as unknown as AnyDef[]).map((d) => wrap(d, "integration")),
  ];
}
