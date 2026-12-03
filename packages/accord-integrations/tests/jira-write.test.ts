import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

// Fake Jira auth so tests never read the real service-auth.json or reach Jira.
// Bun module mocks last for the whole process, so keep every real export and
// pass getJiraAuth through to the real one once this file is done.
const realAuth = { ...(await import("../src/auth.js")) };
let mode: "fake" | "none" | "real" = "fake";
mock.module("../src/auth.js", () => ({
  ...realAuth,
  getJiraAuth: () =>
    mode === "real"
      ? realAuth.getJiraAuth()
      : mode === "fake"
        ? { email: "a@b.c", apiToken: "tok", baseUrl: "https://jira.example" }
        : null,
}));
afterAll(() => {
  mode = "real";
});

const { runToolDef } = await import("../src/framework.js");
const { textToAdf } = await import("../src/services/jira.client.js");
const addComment = (await import("../src/defs/jira-add-comment.js")).default;
const createIssue = (await import("../src/defs/jira-create-issue.js")).default;
const { buildCreateIssueBody } = await import("../src/defs/jira-create-issue.js");
const createLink = (await import("../src/defs/jira-create-link.js")).default;

type Call = { url: string; method?: string; body?: unknown };
let calls: Call[];
let reply: { status: number; body: string };
const realFetch = globalThis.fetch;

beforeEach(() => {
  mode = "fake";
  calls = [];
  reply = { status: 201, body: "{}" };
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({
      url: String(url),
      method: init?.method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(reply.body, { status: reply.status });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("textToAdf", () => {
  test("splits paragraphs on blank lines and keeps single newlines as hardBreaks", () => {
    expect(textToAdf("one\ntwo\n\nthree")).toEqual({
      type: "doc",
      version: 1,
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "one" },
            { type: "hardBreak" },
            { type: "text", text: "two" },
          ],
        },
        { type: "paragraph", content: [{ type: "text", text: "three" }] },
      ],
    });
  });
});

describe("atlassian-addCommentToJiraIssue", () => {
  test("POSTs an ADF body to issue/<key>/comment", async () => {
    reply = {
      status: 201,
      body: JSON.stringify({ id: "1001", self: "https://jira.example/c/1001" }),
    };
    const out = await runToolDef(addComment, { issueKey: "STEP-1", body: "hello" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://jira.example/rest/api/3/issue/STEP-1/comment");
    expect(calls[0].method).toBe("POST");
    expect(calls[0].body).toEqual({ body: textToAdf("hello") });
    expect(out.details).toMatchObject({ issueKey: "STEP-1", commentId: "1001" });
  });

  test("surfaces Jira errors", async () => {
    reply = { status: 404, body: "Issue does not exist" };
    await expect(runToolDef(addComment, { issueKey: "NOPE-1", body: "x" })).rejects.toThrow(
      "Jira API error (404): Issue does not exist",
    );
  });

  test("auth check fails and native execute refuses without Jira auth", async () => {
    mode = "none";
    expect(addComment.auth?.check()).toBe(false);
    await expect(addComment.execute({ issueKey: "STEP-1", body: "x" })).rejects.toThrow(
      "Jira not configured",
    );
    expect(calls).toHaveLength(0);
  });
});

describe("atlassian-createJiraIssue", () => {
  test("builds fields with ADF description, parent, labels and extra fields", () => {
    expect(
      buildCreateIssueBody({
        projectKey: "STEP",
        issueType: "Task",
        summary: "Do it",
        description: "why",
        parent: "STEP-9",
        labels: ["gap"],
        fields: '{"customfield_1":"x"}',
      }),
    ).toEqual({
      fields: {
        project: { key: "STEP" },
        issuetype: { name: "Task" },
        summary: "Do it",
        description: textToAdf("why"),
        parent: { key: "STEP-9" },
        labels: ["gap"],
        customfield_1: "x",
      },
    });
  });

  test("rejects a fields value that is not a JSON object", () => {
    expect(() =>
      buildCreateIssueBody({ projectKey: "S", issueType: "Task", summary: "s", fields: "[1]" }),
    ).toThrow("fields must be a JSON object string");
  });

  test("POSTs to issue and returns the new key", async () => {
    reply = { status: 201, body: JSON.stringify({ id: "1", key: "STEP-42", self: "u" }) };
    const out = await runToolDef(createIssue, {
      projectKey: "STEP",
      issueType: "Task",
      summary: "s",
    });
    expect(calls[0].url).toBe("https://jira.example/rest/api/3/issue");
    expect(calls[0].method).toBe("POST");
    expect(out.text).toBe("Created STEP-42");
  });
});

describe("atlassian-createIssueLink", () => {
  test("POSTs the link type and both keys to issueLink (201 with empty body)", async () => {
    reply = { status: 201, body: "" };
    const out = await runToolDef(createLink, {
      inwardIssue: "STEP-2",
      outwardIssue: "STEP-1",
      linkType: "Relates",
    });
    expect(calls[0].url).toBe("https://jira.example/rest/api/3/issueLink");
    expect(calls[0].body).toEqual({
      type: { name: "Relates" },
      inwardIssue: { key: "STEP-2" },
      outwardIssue: { key: "STEP-1" },
    });
    expect(out.text).toBe("Linked STEP-1 → STEP-2 (Relates)");
  });
});
