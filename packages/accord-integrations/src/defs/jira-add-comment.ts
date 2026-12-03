import { getJiraAuth } from "../auth.js";
import { defineTool } from "../framework.js";
import { DEFAULT_CLOUD_ID, makeJiraWriteRequest, textToAdf } from "../services/jira.client.js";

export interface AddCommentResult {
  issueKey: string;
  commentId: string;
  url: string;
}

export default defineTool<{ issueKey: string; body: string; cloudId?: string }, AddCommentResult>({
  name: "atlassian-addCommentToJiraIssue",
  label: "Add Jira Comment",
  description:
    "Add a comment to a Jira issue. Body is plain text; blank lines start new paragraphs. Writes to Jira — confirm with the user first.",

  params: {
    issueKey: { type: "string", required: true, description: "Issue key (e.g., STEP-12345)" },
    body: { type: "string", required: true, description: "Comment text" },
    cloudId: { type: "string", description: "Cloud ID (optional, MCP fallback only)" },
  },

  auth: { check: () => !!getJiraAuth(), service: "jira" },
  progress: (p) => `Commenting on ${p.issueKey}`,

  async execute(p) {
    const raw = (await makeJiraWriteRequest(
      `issue/${encodeURIComponent(p.issueKey)}/comment`,
      "POST",
      {
        body: textToAdf(p.body),
      },
    )) as { id?: string; self?: string } | null;
    return { issueKey: p.issueKey, commentId: raw?.id ?? "", url: raw?.self ?? "" };
  },

  mcp: {
    server: "atlassian",
    tool: "addCommentToJiraIssue",
    mapParams: (p) => ({
      cloudId: p.cloudId || DEFAULT_CLOUD_ID,
      issueIdOrKey: p.issueKey,
      commentBody: p.body,
    }),
    mapResult: (raw: unknown) => {
      const r = (raw ?? {}) as { id?: string; self?: string };
      return { issueKey: "", commentId: r.id ?? "", url: r.self ?? "" };
    },
  },

  format(r, p) {
    return {
      text: `Comment ${r.commentId || "(id unknown)"} added to ${r.issueKey || p.issueKey}`,
      details: { ...r, issueKey: r.issueKey || p.issueKey } as unknown as Record<string, unknown>,
    };
  },
});
