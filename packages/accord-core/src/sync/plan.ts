/**
 * Plan + apply for `accord-sync`. Idempotent; never overwrites real files or
 * foreign symlinks; generated files are replaced only if they carry our marker.
 */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  findPiOnlyRefs,
  GENERATED_MARKER,
  type PiMcpServer,
  parsePiAgent,
  toClaudeAgent,
  toClaudeMcp,
  toCodexToml,
  toCopilotAgent,
} from "./convert.js";

export type SyncAction =
  /** `replace`: `to` is a dangling symlink to swap for the new target. */
  | { kind: "link"; from: string; to: string; replace?: boolean }
  | { kind: "write"; path: string; content: string; mode?: number }
  /** Delete a generated file (carries GENERATED_MARKER) that is no longer wanted. */
  | { kind: "remove"; path: string; reason: string }
  | { kind: "skip"; path: string; reason: string }
  | { kind: "warn"; path: string; reason: string };

export type SyncInputs = {
  home: string;
  /** Extra skill source dirs (each holds <skill>/SKILL.md), e.g. pi skills + accord-skills. */
  skillSources: string[];
  /**
   * Also link sources into ~/.agents/skills (Codex reads it natively). Off by default:
   * pi also scans that dir, so it would see each skill twice and log name collisions.
   */
  codex?: boolean;
  /**
   * Agent names (file name without `.md`) to generate into ~/.claude/agents. Defaults to
   * DEFAULT_CLAUDE_AGENTS: the agents interactive skills spawn. Pipeline agents are not
   * needed there because `accord drive` passes agent files to `claude --system-prompt`.
   */
  claudeAgents?: readonly string[];
  /** Personal Copilot directory; defaults to ~/.copilot. */
  copilotHome?: string;
  /** Agents to generate for Copilot; defaults to the interactive skill-spawned set. */
  copilotAgents?: readonly string[];
};

/** Agents that skills spawn in general work (`review`, `pr-review`, `reuse-scout`). */
export const DEFAULT_CLAUDE_AGENTS: readonly string[] = [
  "phase-explore",
  "review-code",
  "review-security",
  "review-test",
];

function dirs(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter(
      (e) => (e.isDirectory() || e.isSymbolicLink()) && existsSync(join(root, e.name, "SKILL.md")),
    )
    .map((e) => e.name);
}

/** Immediate subdirectories (following symlinks), e.g. pi's `agents/accord` group. */
function subdirs(root: string): string[] {
  return readdirSync(root, { withFileTypes: true })
    .filter(
      (e) => e.isDirectory() || (e.isSymbolicLink() && statSync(join(root, e.name)).isDirectory()),
    )
    .map((e) => e.name)
    .sort();
}

function linkAction(from: string, to: string): SyncAction {
  try {
    const st = lstatSync(to);
    if (st.isSymbolicLink() && readlinkSync(to) === from)
      return { kind: "skip", path: to, reason: "already linked" };
    // A symlink whose target is gone (skill moved) is stale, not foreign: relink it.
    if (st.isSymbolicLink() && !existsSync(to)) return { kind: "link", from, to, replace: true };
    return {
      kind: "skip",
      path: to,
      reason: st.isSymbolicLink() ? "foreign symlink" : "exists (not a symlink)",
    };
  } catch {
    return { kind: "link", from, to };
  }
}

export function planSync(input: SyncInputs): SyncAction[] {
  const { home } = input;
  const actions: SyncAction[] = [];
  const canonical = join(home, ".agents", "skills");
  const claudeSkills = join(home, ".claude", "skills");

  // 1. Skills: sources → Claude Code directly (and ~/.agents/skills when `codex`)
  const seen = new Set<string>();
  for (const src of input.skillSources) {
    for (const name of dirs(src)) {
      const md = readFileSync(join(src, name, "SKILL.md"), "utf8");
      // Skills that also document the `accord-tools run` route work outside pi; only flag the rest.
      const refs = md.includes("accord-tools run") ? [] : findPiOnlyRefs(md);
      if (refs.length)
        actions.push({
          kind: "warn",
          path: join(src, name, "SKILL.md"),
          reason: `pi-only tool refs: ${refs.join(", ")}`,
        });
      if (seen.has(name)) {
        actions.push({
          kind: "skip",
          path: join(src, name),
          reason: "duplicate skill name (earlier source wins)",
        });
        continue;
      }
      seen.add(name);
      actions.push(linkAction(join(src, name), join(claudeSkills, name)));
      if (input.codex) actions.push(linkAction(join(src, name), join(canonical, name)));
    }
  }
  // 2. Skills already canonical in ~/.agents/skills → Claude Code
  for (const name of dirs(canonical)
    .filter((n) => !seen.has(n))
    .sort())
    actions.push(linkAction(join(canonical, name), join(claudeSkills, name)));

  // Dangling links in ~/.claude/skills that no source provides any more: report, never delete.
  if (existsSync(claudeSkills)) {
    const planned = new Set(actions.flatMap((a) => (a.kind === "link" ? [a.to] : [])));
    for (const name of readdirSync(claudeSkills).sort()) {
      const p = join(claudeSkills, name);
      if (planned.has(p) || !lstatSync(p).isSymbolicLink() || existsSync(p)) continue;
      actions.push({
        kind: "warn",
        path: p,
        reason: `dangling symlink -> ${readlinkSync(p)} (no source provides it; remove by hand)`,
      });
    }
  }

  // 3. Subagents: pi agents/*.md and agents/<group>/*.md → flat ~/.claude/agents
  const piAgents = join(home, ".config", "pi", "agent", "agents");
  if (existsSync(piAgents)) {
    const sources = [piAgents, ...subdirs(piAgents).map((d) => join(piAgents, d))].flatMap((dir) =>
      readdirSync(dir)
        .filter((n) => n.endsWith(".md"))
        .map((f) => ({ src: join(dir, f), f })),
    );
    const wanted = new Set(input.claudeAgents ?? DEFAULT_CLAUDE_AGENTS);
    const claudeAgents = join(home, ".claude", "agents");
    const claimed = new Set<string>();
    for (const { src, f } of sources) {
      if (!wanted.has(f.slice(0, -".md".length))) continue;
      const agent = parsePiAgent(readFileSync(src, "utf8"));
      const target = join(home, ".claude", "agents", f);
      if (claimed.has(f)) {
        actions.push({
          kind: "warn",
          path: src,
          reason: `duplicate agent file name ${f}`,
        });
        continue;
      }
      claimed.add(f);
      if (!agent) {
        actions.push({
          kind: "warn",
          path: src,
          reason: "no parsable frontmatter",
        });
        continue;
      }
      if (existsSync(target) && !readFileSync(target, "utf8").includes(GENERATED_MARKER)) {
        actions.push({
          kind: "skip",
          path: target,
          reason: "exists (not generated)",
        });
        continue;
      }
      actions.push({
        kind: "write",
        path: target,
        content: toClaudeAgent(agent),
      });
    }
    // Generated agents no longer wanted: remove ours, never hand-written files.
    if (existsSync(claudeAgents)) {
      for (const f of readdirSync(claudeAgents).sort()) {
        const p = join(claudeAgents, f);
        if (!f.endsWith(".md") || claimed.has(f) || !lstatSync(p).isFile()) continue;
        if (!readFileSync(p, "utf8").includes(GENERATED_MARKER)) continue;
        actions.push({
          kind: "remove",
          path: p,
          reason: "generated agent not in claudeAgents",
        });
      }
    }

    const copilotAgents = join(input.copilotHome ?? join(home, ".copilot"), "agents");
    const copilotWanted = new Set(input.copilotAgents ?? DEFAULT_CLAUDE_AGENTS);
    const copilotClaimed = new Set<string>();
    const existing = new Set(existsSync(copilotAgents) ? readdirSync(copilotAgents) : []);
    for (const { src, f } of sources) {
      if (!copilotWanted.has(f.slice(0, -".md".length))) continue;
      if (copilotClaimed.has(f)) {
        actions.push({
          kind: "warn",
          path: src,
          reason: `duplicate agent file name ${f}`,
        });
        continue;
      }
      copilotClaimed.add(f);
      const agent = parsePiAgent(readFileSync(src, "utf8"));
      if (!agent?.description) {
        actions.push({
          kind: "warn",
          path: src,
          reason: "missing name or description",
        });
        continue;
      }
      const target = join(copilotAgents, f);
      if (
        existing.has(f) &&
        (!lstatSync(target).isFile() || !readFileSync(target, "utf8").includes(GENERATED_MARKER))
      ) {
        actions.push({
          kind: "skip",
          path: target,
          reason: "exists (not generated regular file)",
        });
        continue;
      }
      actions.push({
        kind: "write",
        path: target,
        content: toCopilotAgent(agent),
      });
    }
    for (const f of [...existing].sort()) {
      const p = join(copilotAgents, f);
      if (!f.endsWith(".md") || copilotClaimed.has(f) || !lstatSync(p).isFile()) continue;
      if (!readFileSync(p, "utf8").includes(GENERATED_MARKER)) continue;
      actions.push({
        kind: "remove",
        path: p,
        reason: "generated agent not in copilotAgents",
      });
    }
  }

  // 4. MCP: pi mcp.json → generated Claude + Codex snippets (never edits ~/.claude.json)
  const mcpPath = join(home, ".config", "pi", "agent", "mcp.json");
  if (existsSync(mcpPath)) {
    const servers = (JSON.parse(readFileSync(mcpPath, "utf8")).mcpServers ?? {}) as Record<
      string,
      PiMcpServer
    >;
    const gen = join(home, ".agents", "generated");
    actions.push({
      kind: "write",
      path: join(gen, "mcp.claude.json"),
      content: `${JSON.stringify(toClaudeMcp(servers), null, 2)}\n`,
      mode: 0o600,
    });
    actions.push({
      kind: "write",
      path: join(gen, "mcp.codex.toml"),
      content: toCodexToml(servers),
      mode: 0o600,
    });
  }
  return actions;
}

export function applySync(actions: SyncAction[]): void {
  for (const a of actions) {
    if (a.kind === "link") {
      mkdirSync(join(a.to, ".."), { recursive: true });
      if (a.replace) unlinkSync(a.to);
      symlinkSync(a.from, a.to);
    } else if (a.kind === "write") {
      mkdirSync(join(a.path, ".."), { recursive: true });
      writeFileSync(a.path, a.content, { mode: a.mode ?? 0o644 });
    } else if (a.kind === "remove") {
      unlinkSync(a.path);
    }
  }
}
