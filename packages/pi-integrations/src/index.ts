/**
 * Jira, Slack and Google Workspace tool defs, plus pi setup/status commands.
 *
 * The tools are not registered with pi or any other harness. Every harness runs
 * them through the `accord-tools` CLI (`accord-tools run <name>`).
 *
 * The pi extension below registers only the setup UI: /jira-setup, /jira-status,
 * /slack-setup, /slack-status, /google-setup, /google-status (and extras).
 *
 * To add a new tool:
 *   1. Create a file in defs/ exporting defineTool({ ... })
 *   2. Import it here and add to integrationToolDefs
 *
 * To add setup/status commands:
 *   1. Create a file in commands/ exporting defineCommands("service", { ... })
 *   2. Import it here and add to the registerCommands list
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import googleCommands from "./commands/google.commands.js";
// Command sets — setup/status per service
import jiraCommands from "./commands/jira.commands.js";
import slackCommands from "./commands/slack.commands.js";
import calendarEvents from "./defs/calendar-events.js";
import gmailGet from "./defs/gmail-get.js";
import gmailSearch from "./defs/gmail-search.js";
import gmailThread from "./defs/gmail-thread.js";
import inboxUnread from "./defs/inbox-unread.js";
import jiraAddComment from "./defs/jira-add-comment.js";
import jiraCreateIssue from "./defs/jira-create-issue.js";
import jiraCreateLink from "./defs/jira-create-link.js";
import jiraCrqChanges from "./defs/jira-crq-changes.js";
import jiraGet from "./defs/jira-get.js";
import jiraGetFields from "./defs/jira-get-fields.js";
import jiraListFields from "./defs/jira-list-fields.js";
// Tool definitions — one per file
import jiraSearch from "./defs/jira-search.js";
import preflight from "./defs/preflight.js";
import slackChannelHistory from "./defs/slack-channel-history.js";
import slackConversations from "./defs/slack-conversations.js";
import slackDmHistory from "./defs/slack-dm-history.js";
import slackSearch from "./defs/slack-search.js";
import slackSend from "./defs/slack-send.js";
import slackUnread from "./defs/slack-unread.js";
import slackUserInfo from "./defs/slack-user-info.js";
import slackUserLookup from "./defs/slack-user-lookup.js";
import { registerCommands } from "./framework.js";
import { resetMcpRegistry } from "./mcp-registry.js";

/** Host-neutral tool defs, run by the accord-tools CLI. */
export const integrationToolDefs = [
  // Jira
  jiraSearch,
  jiraGet,
  jiraGetFields,
  jiraListFields,
  jiraCrqChanges,
  jiraAddComment,
  jiraCreateIssue,
  jiraCreateLink,
  // Google Workspace
  gmailSearch,
  gmailGet,
  gmailThread,
  calendarEvents,
  // Slack
  slackSearch,
  slackUserInfo,
  slackUserLookup,
  slackConversations,
  slackChannelHistory,
  slackDmHistory,
  slackUnread,
  slackSend,
  // Unified inbox
  inboxUnread,
  // Preflight
  preflight,
];

/** pi extension: setup/status commands only. */
export default function integrationCommands(pi: ExtensionAPI) {
  registerCommands(pi, [jiraCommands, slackCommands, googleCommands]);

  pi.on("session_shutdown", () => resetMcpRegistry());
}
