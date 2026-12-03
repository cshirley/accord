import { getJiraAuth } from "../auth.js";
import { defineTool } from "../framework.js";
import { DEFAULT_CLOUD_ID, makeJiraWriteRequest } from "../services/jira.client.js";

export interface CreateLinkResult {
  inwardIssue: string;
  outwardIssue: string;
  linkType: string;
}

export default defineTool<
  { inwardIssue: string; outwardIssue: string; linkType: string; cloudId?: string },
  CreateLinkResult
>({
  name: "atlassian-createIssueLink",
  label: "Link Jira Issues",
  description:
    'Link two Jira issues. linkType is the link type name (e.g. "Relates", "Blocks", "Cloners"); for "Blocks", outwardIssue blocks inwardIssue. Writes to Jira — confirm with the user first.',

  params: {
    inwardIssue: { type: "string", required: true, description: "Inward issue key" },
    outwardIssue: { type: "string", required: true, description: "Outward issue key" },
    linkType: { type: "string", required: true, description: 'Link type name (e.g. "Relates")' },
    cloudId: { type: "string", description: "Cloud ID (optional, MCP fallback only)" },
  },

  auth: { check: () => !!getJiraAuth(), service: "jira" },
  progress: (p) => `Linking ${p.outwardIssue} → ${p.inwardIssue} (${p.linkType})`,

  async execute(p) {
    await makeJiraWriteRequest("issueLink", "POST", {
      type: { name: p.linkType },
      inwardIssue: { key: p.inwardIssue },
      outwardIssue: { key: p.outwardIssue },
    });
    return { inwardIssue: p.inwardIssue, outwardIssue: p.outwardIssue, linkType: p.linkType };
  },

  mcp: {
    server: "atlassian",
    tool: "createIssueLink",
    mapParams: (p) => ({
      cloudId: p.cloudId || DEFAULT_CLOUD_ID,
      inwardIssue: p.inwardIssue,
      outwardIssue: p.outwardIssue,
      type: p.linkType,
    }),
    mapResult: () => ({ inwardIssue: "", outwardIssue: "", linkType: "" }),
  },

  format(_r, p) {
    return {
      text: `Linked ${p.outwardIssue} → ${p.inwardIssue} (${p.linkType})`,
      details: {
        inwardIssue: p.inwardIssue,
        outwardIssue: p.outwardIssue,
        linkType: p.linkType,
      },
    };
  },
});
