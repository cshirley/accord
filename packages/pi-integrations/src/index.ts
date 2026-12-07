/**
 * pi extension: setup/status commands for the accord-integrations tool defs.
 *
 * Registers /jira-setup, /jira-status, /slack-setup, /slack-status,
 * /google-setup, /google-status (and extras). The tool defs themselves live in
 * @clive.shirley/accord-integrations and run through the `accord-tools` CLI in
 * every harness.
 *
 * To add setup/status commands:
 *   1. Create a file in commands/ exporting defineCommands("service", { ... })
 *   2. Import it here and add to the registerCommands list
 */

import { resetMcpRegistry } from "@clive.shirley/accord-integrations/src/mcp-registry.js";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import googleCommands from "./commands/google.commands.js";
import jiraCommands from "./commands/jira.commands.js";
import slackCommands from "./commands/slack.commands.js";
import { registerCommands } from "./framework.js";

/** pi extension: setup/status commands only. */
export default function integrationCommands(pi: ExtensionAPI) {
  registerCommands(pi, [jiraCommands, slackCommands, googleCommands]);

  pi.on("session_shutdown", () => resetMcpRegistry());
}
