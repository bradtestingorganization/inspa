import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommandRunner } from "./handoff.js";
import { sessionPrBody } from "./session/handoff.js";
import {
  closesIssue,
  findingLine,
  MAX_TICKET_FINDINGS,
  MAX_TICKET_TITLE,
  parseIssueList,
  parseIssueUrl,
  parseTicketDraft,
  parseTicketRefs,
  sessionNameForIssue,
  TICKET_FOOTER,
  ticketBody,
  ticketLabel,
  ticketLocation,
  ticketMarkdown,
  type TicketDraft,
} from "./tickets.js";
import { ghIssues, readTickets, recordTicket, TicketError } from "./tickets-store.js";

const FULL: TicketDraft = {
  title: "Rows too tall",
  note: "The table rows grew after the last release.",
  element: { component: "InvoiceTable", tag: "table", src: "src/billing/InvoiceTable.tsx:42:5" },
  screen: { route: "/invoices", viewport: "Desktop 1440", theme: "dark", dataState: "empty" },
  findings: [
    { kind: "spacing", prop: "padding", value: "13px", suggestion: "space-3", where: "src/billing/InvoiceTable.tsx:42" },
    { kind: "color", value: "#123456" },
  ],
  session: "Invoices polish",
  screenshot: true,
};

describe("ticketBody (#1359)", () => {
  it("lists the note, the element with file:line, the screen with viewport and theme, the session and the findings", () => {
    const body = ticketBody(FULL);
    expect(body.split("\n")).toEqual([
      "The table rows grew after the last release.",
      "",
      "## Where",
      "",
      "- **Element:** `<InvoiceTable>` at `src/billing/InvoiceTable.tsx:42`",
      "- **Screen:** `/invoices` · Desktop 1440 · dark theme · empty data",
      "- **Session:** Invoices polish",
      "",
      "## Design check",
      "",
      "2 off-system values here:",
      "",
      "- `padding: 13px` → use `space-3` (`src/billing/InvoiceTable.tsx:42`)",
      "- `color: #123456`",
      "",
      "_The designer has a screenshot of this in Inspa; ask them for it if the location above isn't enough._",
      "",
      TICKET_FOOTER,
    ]);
  });

  it("a session ticket with nothing else says so, and says the check found nothing", () => {
    const body = ticketBody({ title: "Tidy the nav" });
    expect(body).toContain("- The whole app");
    // Not checked is not the same as clean.
    expect(body).toContain("_The design check wasn't run for this");
    expect(ticketBody({ title: "Tidy the nav", findings: [] })).toContain("_No off-system values found here._");
    expect(body).not.toContain("screenshot");
    expect(ticketBody({ title: "x", session: "S" })).not.toContain("The whole app");
  });

  it("falls back to the tag when the element has no component", () => {
    expect(ticketBody({ title: "x", element: { tag: "td", src: "src/A.tsx:3" } })).toContain("- **Element:** `<td>` at `src/A.tsx:3`");
  });

  it("designer text can't open a tag, a code span or mention anyone", () => {
    const body = ticketBody({ title: "x", note: "<!-- hidden --> `code` @octocat", session: "<b>S</b> @team" });
    expect(body).not.toContain("<!--");
    expect(body).not.toMatch(/@octocat/);
    expect(body).toContain("&lt;b>S&lt;/b>");
    expect(body).toContain("\\`code\\`");
  });

  it("ticketMarkdown is the title and the body: what Copy as Markdown copies", () => {
    const md = ticketMarkdown(FULL);
    expect(md.startsWith("# Rows too tall\n\n")).toBe(true);
    expect(md).toContain(ticketBody(FULL));
    expect(ticketMarkdown({ title: "<script>" })).toContain("# &lt;script>");
  });

  it("findingLine and ticketLocation", () => {
    expect(findingLine({ kind: "radius", value: "5px" })).toBe("`radius: 5px`");
    expect(findingLine({ kind: "spacing", prop: "gap", value: "`7px`", suggestion: "space-2" })).toBe("`gap: '7px'` → use `space-2`");
    expect(ticketLocation("src/a/B.tsx:12:5")).toBe("src/a/B.tsx:12");
    expect(ticketLocation("src/a/B.tsx:12")).toBe("src/a/B.tsx:12");
  });
});

describe("parseTicketDraft (#1359)", () => {
  it("keeps a well-formed draft and drops unknown keys", () => {
    expect(parseTicketDraft({ ...FULL, extra: 1 })).toEqual(FULL);
    expect(parseTicketDraft({ title: "  Rows   too tall " })).toEqual({ title: "Rows too tall" });
    expect(parseTicketDraft({ title: "x", findings: [] })).toEqual({ title: "x", findings: [] });
  });

  it.each([
    [null, "Send a ticket draft"],
    [[], "Send a ticket draft"],
    [{}, "needs a title"],
    [{ title: "   " }, "needs a title"],
    [{ title: 5 }, "needs a title"],
    [{ title: "x".repeat(MAX_TICKET_TITLE + 1) }, "longer than"],
    [{ title: "x", note: 5 }, '"note" must be text'],
    [{ title: "x", element: { src: "no line" } }, "element.src"],
    [{ title: "x", element: "src/A.tsx:1" }, "element.src"],
    [{ title: "x", screen: { route: "invoices" } }, "screen.route"],
    [{ title: "x", findings: "none" }, '"findings" must be a list'],
    [{ title: "x", findings: [{ kind: "color" }] }, 'needs a "kind" and a "value"'],
    [{ title: "x", session: 3 }, '"session" must be'],
  ])("rejects %j", (input, why) => {
    const out = parseTicketDraft(input);
    expect("error" in out && out.error).toContain(why);
  });

  it("caps the findings", () => {
    const many = Array.from({ length: MAX_TICKET_FINDINGS + 5 }, (_, i) => ({ kind: "color", value: `#${i}` }));
    const out = parseTicketDraft({ title: "x", findings: many });
    expect("error" in out ? 0 : out.findings?.length).toBe(MAX_TICKET_FINDINGS);
  });
});

describe("what gh prints", () => {
  it("parseIssueUrl reads the number from the last issue URL", () => {
    expect(parseIssueUrl("Creating issue in acme/app\n\nhttps://github.com/acme/app/issues/431\n")).toEqual({ number: 431, url: "https://github.com/acme/app/issues/431" });
    expect(parseIssueUrl("https://github.com/acme/app/pull/12")).toBeUndefined();
    expect(parseIssueUrl("")).toBeUndefined();
  });

  it("parseIssueList keeps well-formed issues", () => {
    const json = JSON.stringify([{ number: 7, title: " Rows  too tall ", url: "https://github.com/a/b/issues/7" }, { number: "x", title: "bad" }, { number: 8, title: "No url", url: "javascript:1" }]);
    expect(parseIssueList(json)).toEqual([
      { number: 7, title: "Rows too tall", url: "https://github.com/a/b/issues/7" },
      { number: 8, title: "No url", url: "" },
    ]);
    expect(parseIssueList("not json")).toEqual([]);
    expect(parseIssueList("{}")).toEqual([]);
  });

  it("parseTicketRefs, ticketLabel and closesIssue", () => {
    const refs = parseTicketRefs([
      { number: 3, title: "A", url: "https://x/issues/3", route: "/invoices", session: "s1" },
      { number: 4, title: "B", url: "https://x/issues/4", session: "s1", started: true },
      { number: 5, title: "C", url: "https://x/issues/5", session: "s1", started: true },
      { number: 0, title: "bad" },
      "junk",
    ]);
    expect(refs).toHaveLength(3);
    expect(ticketLabel(refs[0]!)).toBe("#3 A");
    expect(ticketLabel({ number: 9, title: "" })).toBe("#9");
    expect(sessionNameForIssue({ number: 4, title: "B" })).toBe("#4 B");
    // Filing a ticket in a session doesn't make its PR close it; starting from one does (the latest wins).
    expect(closesIssue(refs.slice(0, 1), "s1")).toBeUndefined();
    expect(closesIssue(refs, "s1")).toBe(5);
    expect(closesIssue(refs, "s2")).toBeUndefined();
    expect(closesIssue(refs, undefined)).toBeUndefined();
  });
});

describe("the handoff PR body of a session started from an issue (#1359)", () => {
  const base = { name: "#431 Rows too tall", excluded: [], steps: [], shots: [], branch: "inspa/s", screenshots: [], screenshotsSkipped: "none", designCheck: { error: "n/a" } } as unknown as Parameters<typeof sessionPrBody>[0];
  it("says Closes #n on its own line", () => {
    expect(sessionPrBody({ ...base, closes: 431 }).split("\n")).toContain("Closes #431");
  });
  it("says nothing without one", () => {
    expect(sessionPrBody(base)).not.toContain("Closes #");
    expect(sessionPrBody({ ...base, closes: 0 })).not.toContain("Closes #");
  });
});

describe("ghIssues with a mocked gh (#1359)", () => {
  /** A mocked `gh`: records every call, answers from `answers` by its first two words. */
  function mock(answers: Record<string, { code?: number; stdout?: string; stderr?: string }>) {
    const calls: string[][] = [];
    const bodies: string[] = [];
    const run: CommandRunner = async (cmd, args) => {
      expect(cmd).toBe("gh");
      calls.push(args);
      const at = args.indexOf("--body-file");
      if (at >= 0) bodies.push(readFileSync(args[at + 1]!, "utf8"));
      const hit = answers[args.slice(0, 2).join(" ")] ?? answers[args[0]!] ?? {};
      return { code: hit.code ?? 0, stdout: hit.stdout ?? "", stderr: hit.stderr ?? "" };
    };
    return { run, calls, bodies };
  }

  it("creates the issue with the title and the body from a file, and returns its number and URL", async () => {
    const gh = mock({ "issue create": { stdout: "https://github.com/acme/app/issues/431\n" } });
    const made = await ghIssues(gh.run).create("/repo", { title: "Rows too tall", body: ticketBody(FULL) });
    expect(made).toEqual({ number: 431, url: "https://github.com/acme/app/issues/431" });
    const create = gh.calls.find((c) => c[0] === "issue")!;
    expect(create.slice(0, 4)).toEqual(["issue", "create", "--title", "Rows too tall"]);
    expect(gh.bodies).toEqual([ticketBody(FULL)]);
  });

  it("says why when gh is missing or signed out, and creates nothing", async () => {
    const missing = mock({ "--version": { code: 127 } });
    expect(await ghIssues(missing.run).unavailable("/repo")).toContain("isn't installed");
    await expect(ghIssues(missing.run).create("/repo", { title: "x", body: "y" })).rejects.toBeInstanceOf(TicketError);
    expect(missing.calls.some((c) => c[0] === "issue")).toBe(false);
    const signedOut = mock({ "auth status": { code: 1 } });
    expect(await ghIssues(signedOut.run).unavailable("/repo")).toContain("isn't signed in");
    expect(await ghIssues(mock({}).run).unavailable("/repo")).toBeNull();
  });

  it("passes gh's own message on when it refuses", async () => {
    const gh = mock({ "issue create": { code: 1, stderr: "GraphQL: Issues are disabled for this repo\nmore" } });
    await expect(ghIssues(gh.run).create("/repo", { title: "x", body: "y" })).rejects.toThrow("Issues are disabled for this repo");
  });

  it("lists the open issues", async () => {
    const gh = mock({ "issue list": { stdout: JSON.stringify([{ number: 9, title: "Empty state", url: "https://github.com/a/b/issues/9" }]) } });
    expect(await ghIssues(gh.run).open("/repo")).toEqual([{ number: 9, title: "Empty state", url: "https://github.com/a/b/issues/9" }]);
    expect(gh.calls.find((c) => c[0] === "issue")).toEqual(["issue", "list", "--state", "open", "--limit", "50", "--json", "number,title,url"]);
  });
});

describe("the local ticket list (.inspa/tickets.json)", () => {
  let root = "";
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "inspa-tickets-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("starts empty, remembers tickets, and keeps only the issue's number, title, URL, page and session", async () => {
    expect(await readTickets(root)).toEqual([]);
    await recordTicket(root, { number: 3, title: "A", url: "https://x/issues/3", route: "/invoices", session: "s1", ...({ note: "secret" } as object) });
    await recordTicket(root, { number: 4, title: "B", url: "https://x/issues/4", session: "s2", started: true });
    expect(await readTickets(root)).toEqual([
      { number: 3, title: "A", url: "https://x/issues/3", route: "/invoices", session: "s1" },
      { number: 4, title: "B", url: "https://x/issues/4", session: "s2", started: true },
    ]);
    expect(readFileSync(join(root, ".inspa", "tickets.json"), "utf8")).not.toContain("secret");
  });

  it("the same issue is recorded once per purpose; two writes at once both land", async () => {
    await Promise.all([
      recordTicket(root, { number: 3, title: "A", url: "https://x/issues/3" }),
      recordTicket(root, { number: 5, title: "C", url: "https://x/issues/5" }),
    ]);
    await recordTicket(root, { number: 3, title: "A renamed", url: "https://x/issues/3" });
    await recordTicket(root, { number: 3, title: "A renamed", url: "https://x/issues/3", session: "s9", started: true });
    const all = await readTickets(root);
    expect(all.map((t) => [t.number, t.title, !!t.started])).toEqual([
      [5, "C", false],
      [3, "A renamed", false],
      [3, "A renamed", true],
    ]);
    await expect(recordTicket(root, { number: 0, title: "", url: "" })).rejects.toBeInstanceOf(TicketError);
  });
});
