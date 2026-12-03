/**
 * Host-neutral Jira, Slack and Google Workspace tool defs.
 *
 * No harness registers these as native tools. Every harness runs them through
 * the `accord-tools` CLI (`accord-tools run <name>`).
 *
 * To add a new tool:
 *   1. Create a file in defs/ exporting defineTool({ ... })
 *   2. Import it here and add to integrationToolDefs
 *
 * Setup/status command sets (defineCommands) live with the pi adapter in
 * @clive.shirley/pi-integrations.
 */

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
