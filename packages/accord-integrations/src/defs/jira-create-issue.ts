import { getJiraAuth } from "../auth.js";
import { defineTool } from "../framework.js";
import { DEFAULT_CLOUD_ID, makeJiraWriteRequest, textToAdf } from "../services/jira.client.js";

export interface CreateIssueParams {
  projectKey: string;
  issueType: string;
  summary: string;
  description?: string;
  parent?: string;
  labels?: string[];
  /** JSON object string merged into `fields` (e.g. custom fields). */
  fields?: string;
  cloudId?: string;
}

export interface CreateIssueResult {
  key: string;
  id: string;
  url: string;
}

function parseExtraFields(fields: string | undefined): Record<string, unknown> {
  if (!fields) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(fields);
  } catch (e) {
    throw new Error(`fields must be a JSON object string: ${(e as Error).message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("fields must be a JSON object string");
  }
  return parsed as Record<string, unknown>;
}

export function buildCreateIssueBody(p: CreateIssueParams): { fields: Record<string, unknown> } {
  const fields: Record<string, unknown> = {
    project: { key: p.projectKey },
    issuetype: { name: p.issueType },
    summary: p.summary,
  };
  if (p.description) fields.description = textToAdf(p.description);
  if (p.parent) fields.parent = { key: p.parent };
  if (p.labels?.length) fields.labels = p.labels;
  return { fields: { ...fields, ...parseExtraFields(p.fields) } };
}

export default defineTool<CreateIssueParams, CreateIssueResult>({
  name: "atlassian-createJiraIssue",
  label: "Create Jira Issue",
  description:
    "Create a Jira issue. Description is plain text; `fields` is an optional JSON object string merged into the issue fields (custom fields). Writes to Jira — confirm with the user first.",

  params: {
    projectKey: { type: "string", required: true, description: "Project key (e.g., STEP)" },
    issueType: { type: "string", required: true, description: "Issue type name (e.g., Task, Bug)" },
    summary: { type: "string", required: true, description: "Issue summary" },
    description: { type: "string", description: "Description text" },
    parent: { type: "string", description: "Parent issue key (epic or parent task)" },
    labels: { type: "string[]", description: "Labels" },
    fields: { type: "string", description: "Extra fields as a JSON object string" },
    cloudId: { type: "string", description: "Cloud ID (optional, MCP fallback only)" },
  },

  auth: { check: () => !!getJiraAuth(), service: "jira" },
  progress: (p) => `Creating ${p.issueType} in ${p.projectKey}`,

  async execute(p) {
    const raw = (await makeJiraWriteRequest("issue", "POST", buildCreateIssueBody(p))) as {
      key?: string;
      id?: string;
      self?: string;
    } | null;
    return { key: raw?.key ?? "", id: raw?.id ?? "", url: raw?.self ?? "" };
  },

  mcp: {
    server: "atlassian",
    tool: "createJiraIssue",
    mapParams: (p) => ({
      cloudId: p.cloudId || DEFAULT_CLOUD_ID,
      projectKey: p.projectKey,
      issueTypeName: p.issueType,
      summary: p.summary,
      ...(p.description ? { description: p.description } : {}),
      ...(p.parent ? { parent: p.parent } : {}),
      additional_fields: {
        ...(p.labels?.length ? { labels: p.labels } : {}),
        ...parseExtraFields(p.fields),
      },
    }),
    mapResult: (raw: unknown) => {
      const r = (raw ?? {}) as { key?: string; id?: string; self?: string };
      return { key: r.key ?? "", id: r.id ?? "", url: r.self ?? "" };
    },
  },

  format(r) {
    return {
      text: `Created ${r.key || "(key unknown)"}`,
      details: r as unknown as Record<string, unknown>,
    };
  },
});
