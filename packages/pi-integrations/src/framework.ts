/**
 * pi registration for accord-integrations command sets.
 *
 * Command sets (`defineCommands`) are host-neutral and live in
 * @clive.shirley/accord-integrations. This file maps them to pi slash commands.
 */

import type { CommandSetDef } from "@clive.shirley/accord-integrations/src/framework.js";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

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
