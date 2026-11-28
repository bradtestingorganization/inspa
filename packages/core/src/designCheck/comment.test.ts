import { describe, expect, it, vi } from "vitest";
import {
  DESIGN_CHECK_MARKER,
  githubCommentClient,
  kindLabel,
  renderComment,
  upsertComment,
  type CommentClient,
  type CommentFinding,
  type IssueComment,
} from "./comment.js";

const findings: CommentFinding[] = [
  { file: "src/App.css", line: 3, kind: "spacing", severity: "warn", value: "12px", suggestion: "--space-3" },
  { file: "src/App.css", line: 2, kind: "color", severity: "error", value: "#ff0000", suggestion: "--color-accent" },
  { file: "src/Card.tsx", line: 9, kind: "color", severity: "error", value: "rgb(1, 2, 3)", suggestion: null },
];
const sources = { "src/App.css": ".a {\n  color: #ff0000;\n  padding: 12px;\n}\n" };

describe("renderComment", () => {
  it("renders marker, summary, table and suggestion blocks", () => {
    const md = renderComment(findings, {
      base: { ref: "origin/main", sha: "abc" },
      tokens: { files: ["src/tokens.css"], count: 8 },
      sources,
    });
    expect(md.startsWith(`${DESIGN_CHECK_MARKER}\n`)).toBe(true);
    expect(md).toContain("**3 findings** (2 errors, 1 warning) in the lines this PR adds vs `origin/main`.");
    expect(md).toContain("Checked against 8 tokens from `src/tokens.css`.");
    expect(md).toContain("| Severity | Location | Finding | Value | Use instead |");
    // errors first, then file/line
    const rows = md.split("\n").filter((l) => /^\| (error|warn) /.test(l));
    expect(rows).toEqual([
      "| error | `src/App.css:2` | Off-palette colour | `#ff0000` | `var(--color-accent)` |",
      "| error | `src/Card.tsx:9` | Off-palette colour | `rgb(1, 2, 3)` | — |",
      "| warn | `src/App.css:3` | Off-scale spacing | `12px` | `var(--space-3)` |",
    ]);
    expect(md).toContain("```diff\n- color: #ff0000;\n+ color: var(--color-accent);\n```");
    expect(md).toContain("```diff\n- padding: 12px;\n+ padding: var(--space-3);\n```");
    expect(md).toMatchSnapshot();
  });

  it("is deterministic regardless of input order (so unchanged results don't rewrite the comment)", () => {
    expect(renderComment([...findings].reverse(), { sources })).toBe(renderComment(findings, { sources }));
  });

  it("renders an all-clear variant", () => {
    const md = renderComment([], { base: { ref: "main" }, filesChecked: 2 });
    expect(md).toContain(DESIGN_CHECK_MARKER);
    expect(md).toContain("✅ All clear: no off-system values in the lines this PR adds vs `main` (2 files checked).");
    expect(md).not.toContain("| Severity");
  });

  it("renders the could-not-check message instead of results", () => {
    const md = renderComment(findings, { message: "No design tokens found." });
    expect(md).toContain("ℹ️ No design tokens found.");
    expect(md).not.toContain("| Severity");
  });

  it("renders unknown kinds generically, with their message", () => {
    const md = renderComment([
      { file: "a.tsx", line: 1, kind: "font-size", value: "13px", message: "not on the type scale" },
      { file: "b.tsx", line: 1, kind: "rebuiltComponent", value: "<button className=x>", suggestion: "Button" },
    ]);
    expect(md).toContain("| warn | `a.tsx:1` | Font size: not on the type scale | `13px` | — |");
    expect(md).toContain("| Rebuilt component |");
    expect(md).toContain("2 findings** (0 errors, 2 warnings)");
    expect(kindLabel("border_radius")).toBe("Border radius");
    expect(kindLabel("")).toBe("Finding");
  });

  it("escapes pipes, backticks and newlines inside cells", () => {
    const md = renderComment([{ file: "a|b.css", line: 1, kind: "x|y", value: "`a`\nb" }]);
    const row = md.split("\n").find((l) => l.startsWith("| warn"))!;
    expect(row).toContain("`a\\|b.css:1`");
    expect(row).toContain("X\\|y");
    expect(row).toContain("`` `a` b ``");
  });

  it("caps the table and says how many were left out", () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ file: "a.css", line: i + 1, kind: "color", value: "#000" }));
    const md = renderComment(many, { maxRows: 5 });
    expect(md.split("\n").filter((l) => l.startsWith("| warn")).length).toBe(5);
    expect(md).toContain("…and 2 more.");
  });
});

/** In-memory GitHub issue-comments API. */
function mockClient(initial: IssueComment[] = []) {
  const comments = [...initial];
  let next = 1000;
  const client: CommentClient = {
    listComments: vi.fn(async () => comments.map((c) => ({ ...c }))),
    createComment: vi.fn(async ({ body }) => {
      const c = { id: next++, body };
      comments.push(c);
      return c;
    }),
    updateComment: vi.fn(async ({ commentId, body }) => {
      const c = comments.find((x) => x.id === commentId)!;
      c.body = body;
      return c;
    }),
  };
  return { client, comments };
}

const target = { owner: "acme", repo: "web", pr: 7 };

describe("upsertComment", () => {
  it("creates the comment when none is marked, then updates it in place, then no-ops", async () => {
    const { client, comments } = mockClient([{ id: 1, body: "LGTM" }]);
    const first = await upsertComment(client, { ...target, body: renderComment(findings) });
    expect(first.action).toBe("created");
    expect(client.createComment).toHaveBeenCalledWith(expect.objectContaining({ owner: "acme", repo: "web", issue: 7 }));
    expect(comments).toHaveLength(2);

    const second = await upsertComment(client, { ...target, body: renderComment([]) });
    expect(second).toEqual({ action: "updated", id: first.id });
    expect(comments).toHaveLength(2);
    expect(comments[1]!.body).toContain("All clear");
    expect(comments[0]!.body).toBe("LGTM");

    const third = await upsertComment(client, { ...target, body: renderComment([]) });
    expect(third).toEqual({ action: "unchanged", id: first.id });
    expect(client.updateComment).toHaveBeenCalledTimes(1);
    expect(client.createComment).toHaveBeenCalledTimes(1);
  });

  it("treats CRLF / trailing-whitespace differences as unchanged", async () => {
    const body = renderComment([]);
    const { client } = mockClient([{ id: 5, body: body.replace(/\n/g, "\r\n") + "\r\n\r\n" }]);
    expect(await upsertComment(client, { ...target, body })).toEqual({ action: "unchanged", id: 5 });
    expect(client.updateComment).not.toHaveBeenCalled();
  });

  it("prepends the marker to a body without one", async () => {
    const { client, comments } = mockClient();
    await upsertComment(client, { ...target, body: "hello" });
    expect(comments[0]!.body).toBe(`${DESIGN_CHECK_MARKER}\nhello`);
  });

  it("ignores comments without the marker and null bodies", async () => {
    const { client } = mockClient([{ id: 1, body: null }, { id: 2, body: "inspa-design-check mentioned in prose" }]);
    expect((await upsertComment(client, { ...target, body: "x" })).action).toBe("created");
  });
});

describe("githubCommentClient (mocked fetch)", () => {
  function fakeFetch(pages: IssueComment[][]) {
    const calls: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
    const fetch = vi.fn(async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
      calls.push({ url, ...init });
      if (init.method === "GET") {
        const page = Number(new URL(url).searchParams.get("page"));
        return { ok: true, status: 200, json: async () => pages[page - 1] ?? [], text: async () => "" };
      }
      return { ok: true, status: 201, json: async () => ({ id: 42, body: JSON.parse(init.body!).body }), text: async () => "" };
    });
    return { fetch, calls };
  }

  it("paginates listComments, then PATCHes the marked comment with the token", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, body: "noise" }));
    const page2 = [{ id: 500, body: `${DESIGN_CHECK_MARKER}\nold` }];
    const { fetch, calls } = fakeFetch([page1, page2]);
    const client = githubCommentClient({ token: "t0k", apiUrl: "https://ghe.example/api/v3/", fetch });
    const res = await upsertComment(client, { owner: "acme", repo: "web", pr: 7, body: "new" });
    expect(res).toEqual({ action: "updated", id: 500 });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET https://ghe.example/api/v3/repos/acme/web/issues/7/comments?per_page=100&page=1",
      "GET https://ghe.example/api/v3/repos/acme/web/issues/7/comments?per_page=100&page=2",
      "PATCH https://ghe.example/api/v3/repos/acme/web/issues/comments/500",
    ]);
    expect(calls[2]!.headers.Authorization).toBe("Bearer t0k");
    expect(JSON.parse(calls[2]!.body!)).toEqual({ body: `${DESIGN_CHECK_MARKER}\nnew` });
  });

  it("POSTs a new comment and surfaces HTTP errors", async () => {
    const { fetch, calls } = fakeFetch([[]]);
    const client = githubCommentClient({ token: "t", fetch });
    expect(await upsertComment(client, { owner: "a", repo: "b", pr: 1, body: "x" })).toEqual({ action: "created", id: 42 });
    expect(calls[1]!.method).toBe("POST");
    expect(calls[1]!.url).toBe("https://api.github.com/repos/a/b/issues/1/comments");

    const denied = githubCommentClient({
      token: "t",
      fetch: async () => ({ ok: false, status: 403, json: async () => ({}), text: async () => "Resource not accessible by integration" }),
    });
    await expect(denied.listComments({ owner: "a", repo: "b", issue: 1 })).rejects.toThrow(/HTTP 403 Resource not accessible/);
  });
});
