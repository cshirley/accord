/**
 * Tool Framework — declarative, host-neutral tool definitions.
 *
 * A tool definition is a plain object describing:
 *   • params  — simple schema (shown by `accord-tools describe`)
 *   • execute — primary implementation returning domain data
 *   • mcp?    — optional MCP fallback returning the SAME domain type
 *   • format  — single place to convert domain data → { text, details }
 *
 * Tools are not registered with any harness: every harness runs them through
 * the `accord-tools` CLI (`runToolDef`: native provider, else MCP fallback, then format). The only pi
 * registration left is the /<service>-setup and /<service>-status commands.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getMcpRegistry, mcpText } from "./mcp-registry.js";

// ---------------------------------------------------------------------------
// ToolDef — what each tool definition file exports
// ---------------------------------------------------------------------------

export type ParamType = "string" | "number" | "boolean" | "string[]" | "number[]";

export interface ParamDef {
  type: ParamType;
  required?: boolean;
  default?: unknown;
  description: string;
}

/** Shorthand: "string" expands to { type: "string", required: true } */
export type ParamSchema = Record<string, ParamDef | ParamType>;

export interface McpFallback<TParams, TResult> {
  /** MCP server name in mcp.json. */
  server: string;
  /** MCP tool name on that server. */
  tool: string;
  /** Map native params → MCP args. */
  mapParams: (params: TParams) => Record<string, unknown>;
  /** Map raw MCP JSON → same TResult as execute(). */
  mapResult: (raw: unknown) => TResult;
}

export interface ToolDef<TParams = Record<string, unknown>, TResult = unknown> {
  /** Unique tool name (`accord-tools run <name>`). */
  name: string;
  /** Display label. */
  label: string;
  /** LLM-facing description. */
  description: string;
  /** Parameter schema. */
  params: ParamSchema;
  /** Optional auth gate: if check() returns false, native provider is skipped. */
  auth?: { check: () => boolean; service: string };
  /** Progress message shown while executing. */
  progress?: string | ((params: TParams) => string);
  /** Primary implementation — returns domain data, NOT ToolReturn. */
  execute: (params: TParams) => Promise<TResult>;
  /** Optional MCP fallback. mapResult must return same TResult as execute(). */
  mcp?: McpFallback<TParams, TResult>;
  /** Format domain result into content text + details. Called once regardless of provider. */
  format: (result: TResult, params: TParams) => { text: string; details: object };
}

/**
 * Identity function for type inference. Use as:
 *   export default defineTool({ ... })
 */
export function defineTool<TParams, TResult>(
  def: ToolDef<TParams, TResult>,
): ToolDef<TParams, TResult> {
  return def;
}

// ---------------------------------------------------------------------------
// Command definitions
// ---------------------------------------------------------------------------

export interface StatusTest {
  ok: boolean;
  message: string;
}

export interface CommandSetDef {
  /** Service name prefix (e.g. "jira" → /jira-setup, /jira-status). */
  service: string;
  setup?: {
    description: string;
    handler: (ctx: { ui: CommandUI }) => Promise<void>;
  };
  status?: {
    description: string;
    test: () => Promise<StatusTest>;
  };
  /** Additional named commands beyond setup/status. */
  extra?: Record<
    string,
    {
      description: string;
      handler: (args: string, ctx: { ui: CommandUI }) => Promise<void>;
    }
  >;
}

interface CommandUI {
  input: (prompt: string, defaultValue?: string) => Promise<string | undefined>;
  confirm: (title: string, message: string) => Promise<boolean>;
  notify: (message: string, type?: "info" | "warning" | "error") => void;
}

export function defineCommands(
  service: string,
  commands: Omit<CommandSetDef, "service">,
): CommandSetDef {
  return { service, ...commands };
}

// ---------------------------------------------------------------------------
// Execution: native provider, then MCP fallback (used by the accord-tools CLI)
// ---------------------------------------------------------------------------

interface ProviderError {
  provider: string;
  error: Error;
}

class FallbackChainError extends Error {
  constructor(
    strategyName: string,
    public readonly errors: ProviderError[],
  ) {
    const summary = errors.map((e) => `  • ${e.provider}: ${e.error.message}`).join("\n");
    super(`[${strategyName}] all ${errors.length} providers failed:\n${summary}`);
    this.name = "FallbackChainError";
  }
}

interface Provider<TParams, TResult> {
  name: string;
  isAvailable?: () => boolean;
  execute: (p: TParams) => Promise<TResult>;
}

function buildProviderChain<TParams, TResult>(
  def: ToolDef<TParams, TResult>,
): Provider<TParams, TResult>[] {
  const providers: Provider<TParams, TResult>[] = [
    { name: "native", isAvailable: def.auth ? def.auth.check : undefined, execute: def.execute },
  ];
  if (def.mcp) {
    const mcp = def.mcp;
    providers.push({
      name: `mcp:${mcp.server}/${mcp.tool}`,
      isAvailable: () => getMcpRegistry().has(mcp.server),
      execute: async (params) => {
        const result = await getMcpRegistry().call(mcp.server, mcp.tool, mcp.mapParams(params));
        if (result.isError) {
          throw new Error(`MCP tool error: ${mcpText(result)}`);
        }
        const text = mcpText(result);
        const raw = text ? JSON.parse(text) : result;
        return mcp.mapResult(raw);
      },
    });
  }
  return providers;
}

/**
 * Run a tool def: the native provider when its auth check passes, else the MCP
 * fallback when declared and configured. Returns the formatted result; throws
 * when no provider is available or every tried provider fails.
 *
 * By default a native provider that runs and throws (for example a 404) is the
 * answer: the MCP fallback is tried only when native is unavailable, because
 * starting an MCP server per CLI call is slow. `fallbackOnError: true` also
 * tries MCP after a native error.
 */
export async function runToolDef<TParams, TResult>(
  def: ToolDef<TParams, TResult>,
  params: TParams,
  options: { fallbackOnError?: boolean } = {},
): Promise<{ text: string; details: object }> {
  const errors: ProviderError[] = [];
  for (const provider of buildProviderChain(def)) {
    if (provider.isAvailable && !provider.isAvailable()) continue;
    try {
      const result = await provider.execute(params);
      return def.format(result, params);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      errors.push({ provider: provider.name, error });
      if (!options.fallbackOnError) break;
    }
  }
  if (errors.length === 0) {
    const service = def.auth?.service;
    throw new Error(
      service ? `${service} auth not configured` : `[${def.name}] no available providers`,
    );
  }
  if (errors.length === 1) throw errors[0].error;
  throw new FallbackChainError(def.name, errors);
}

// ---------------------------------------------------------------------------
// Registration: setup/status slash commands only (tools run via accord-tools)
// ---------------------------------------------------------------------------

/** Register command sets with pi. */
export function registerCommands(pi: ExtensionAPI, sets: CommandSetDef[]): void {
  for (const set of sets) {
    if (set.setup) {
      const setup = set.setup;
      pi.registerCommand(`${set.service}-setup`, {
        description: setup.description,
        handler: async (_args, ctx) => {
          await setup.handler({ ui: ctx.ui });
        },
      });
    }

    if (set.status) {
      const status = set.status;
      pi.registerCommand(`${set.service}-status`, {
        description: status.description,
        handler: async (_args, ctx) => {
          try {
            const result = await status.test();
            ctx.ui.notify(result.message, result.ok ? "info" : "error");
          } catch (error) {
            ctx.ui.notify(
              `${set.service} status check failed: ${error instanceof Error ? error.message : String(error)}`,
              "error",
            );
          }
        },
      });
    }

    if (set.extra) {
      for (const [name, cmd] of Object.entries(set.extra)) {
        pi.registerCommand(`${set.service}-${name}`, {
          description: cmd.description,
          handler: async (args, ctx) => {
            await cmd.handler(args, { ui: ctx.ui });
          },
        });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Re-exports for service/def files
// ---------------------------------------------------------------------------

export type { McpToolResult } from "./mcp-registry.js";
export { getMcpRegistry, mcpJson, mcpText } from "./mcp-registry.js";
