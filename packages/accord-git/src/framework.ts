/**
 * Git tool framework — declarative, host-neutral tool defs.
 *
 * Add a tool: create defs/<name>.ts exporting defineTool({ ... }) and append it to
 * `gitToolDefs` in index.ts. Every harness runs the defs through the `accord-tools` CLI.
 */

export type ParamType = "string" | "number" | "boolean" | "string[]" | "number[]";

export interface ParamDef {
  type: ParamType;
  required?: boolean;
  default?: unknown;
  description: string;
}

export type ParamSchema = Record<string, ParamDef | ParamType>;

/** Progress update a tool may emit while it runs (ignored by the CLI). */
export interface ToolProgressUpdate {
  content: { type: "text"; text: string }[];
  details: unknown;
}

export type ToolProgress = ((partial: ToolProgressUpdate) => void) | undefined;

export interface GitToolExecuteContext {
  cwd: string;
  signal: AbortSignal | undefined;
  onUpdate: ToolProgress;
}

export interface FormattedToolResult {
  text: string;
  details?: unknown;
  isError?: boolean;
}

export interface ToolDef<TParams = Record<string, unknown>> {
  name: string;
  label: string;
  description: string;
  promptSnippet?: string;
  params: ParamSchema;
  progress?: string | ((params: TParams) => string);
  execute: (params: TParams, ctx: GitToolExecuteContext) => Promise<FormattedToolResult>;
}

export function defineTool<TParams>(def: ToolDef<TParams>): ToolDef<TParams> {
  return def;
}
