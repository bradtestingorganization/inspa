/**
 * Ticket routes (#1359) on a mocked tracker: the real `gh` is never run here.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TicketError, type IssueTracker } from "@inspa/core";
import { createRoutes } from "./index.js";
import { ticketsRoutes } from "./tickets.js";

let dir = "";
let server: Server;
let port = 0;
/** What the mocked tracker was asked to create. */
let created: Array<{ title: string; body: string }> = [];
let unavailable: string | null = null;
let failWith: string | null = null;

const tracker: IssueTracker = {
  unavailable: async () => unavailable,
  async create(_root, issue) {
    if (failWith) throw new TicketError(failWith);
    created.push(issue);
    return { number: 430 + created.length, url: `https://github.com/acme/app/issues/${430 + created.length}` };
  },
  async open() {
    if (failWith) throw new TicketError(failWith);
    return [{ number: 7, title: "Empty state for invoices", url: "https://github.com/acme/app/issues/7" }];
  },
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-ticket-routes-"));
  created = [];
  unavailable = null;
  failWith = null;
  const route = createRoutes({ appUrl: "http://x/", editEnabled: true, projectRoot: dir }, [ticketsRoutes(tracker)]);
  server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (!route(req, res, path)) res.writeHead(404).end("{}");
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  await new Promise((ok) => server.close(ok));
  rmSync(dir, { recursive: true, force: true });
});

function call(method: string, path: string, body?: unknown | string): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((ok, fail) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers: { "content-type": "application/json" } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, body: JSON.parse(text || "{}") as Record<string, unknown> }));
    });
    req.on("error", fail);
    req.end(body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body));
  });
}

const DRAFT = {
  title: "Rows too tall",
  note: "Since the last release.",
  element: { component: "InvoiceTable", src: "src/billing/InvoiceTable.tsx:42:5" },
  screen: { route: "/invoices?state=empty", viewport: "Desktop 1440", theme: "dark" },
  findings: [{ kind: "spacing", prop: "padding", value: "13px", suggestion: "space-3" }],
  session: "Invoices polish",
};

describe("POST /api/tickets (#1359)", () => {
  it("files the issue, answers its number and URL, and remembers only the number, title, URL, page and session", async () => {
    const res = await call("POST", "/api/tickets", { draft: DRAFT, session: "s-abc123" });
    expect(res.status).toBe(200);
    expect(res.body.ticket).toEqual({ number: 431, url: "https://github.com/acme/app/issues/431", title: "Rows too tall", route: "/invoices", session: "s-abc123" });
    expect(created).toHaveLength(1);
    expect(created[0]!.title).toBe("Rows too tall");
    expect(created[0]!.body).toContain("`<InvoiceTable>` at `src/billing/InvoiceTable.tsx:42`");
    expect(created[0]!.body).toContain("`/invoices?state=empty` · Desktop 1440 · dark theme");
    expect(created[0]!.body).toContain("`padding: 13px` → use `space-3`");
    expect(created[0]!.body).toContain("**Session:** Invoices polish");
    const stored = readFileSync(join(dir, ".inspa", "tickets.json"), "utf8");
    expect(JSON.parse(stored)).toEqual({ tickets: [res.body.ticket] });
    expect(stored).not.toContain("Since the last release");
    // The plain list never runs gh; `?gh=1` also says whether issues can be filed.
    expect((await call("GET", "/api/tickets")).body).toEqual({ tickets: [res.body.ticket] });
    expect((await call("GET", "/api/tickets?gh=1")).body).toEqual({ tickets: [res.body.ticket], unavailable: null });
  });

  it.each([
    ["no draft", {}],
    ["no title", { draft: { note: "x" } }],
    ["a blank title", { draft: { title: "  " } }],
    ["a note that isn't text", { draft: { title: "x", note: 5 } }],
    ["an element without a source location", { draft: { title: "x", element: { component: "A" } } }],
    ["a screen route that isn't a path", { draft: { title: "x", screen: { route: "invoices" } } }],
    ["findings that aren't a list", { draft: { title: "x", findings: {} } }],
    ["a session that isn't an id", { draft: { title: "x" }, session: "../etc" }],
    ["a route that isn't a path", { draft: { title: "x" }, route: "http://evil" }],
    ["an array", [1]],
  ])("answers 400 for %s and creates nothing", async (_name, body) => {
    const res = await call("POST", "/api/tickets", body);
    expect(res.status).toBe(400);
    expect(res.body.reason).toBe("invalid-request");
    expect(typeof res.body.error).toBe("string");
    expect(created).toEqual([]);
  });

  it("answers 400 for a body that isn't JSON", async () => {
    expect((await call("POST", "/api/tickets", "{not json")).status).toBe(400);
    expect(created).toEqual([]);
  });

  it("without gh: 503 no-gh with what to do, and nothing is created or stored", async () => {
    unavailable = "gh isn't signed in. Run `gh auth login`, or copy the ticket as Markdown.";
    const res = await call("POST", "/api/tickets", { draft: DRAFT });
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ ok: false, reason: "no-gh", error: unavailable });
    expect(created).toEqual([]);
    expect((await call("GET", "/api/tickets?gh=1")).body).toEqual({ tickets: [], unavailable });
  });

  it("gh refusing is a 502 with its message", async () => {
    failWith = "gh couldn't create the issue: Issues are disabled";
    const res = await call("POST", "/api/tickets", { draft: DRAFT });
    expect(res.status).toBe(502);
    expect(res.body).toMatchObject({ reason: "gh-failed", error: failWith });
  });

  it("other methods are 405", async () => {
    expect((await call("DELETE", "/api/tickets")).status).toBe(405);
    expect((await call("POST", "/api/tickets/open")).status).toBe(405);
    expect((await call("GET", "/api/tickets/start")).status).toBe(405);
  });
});

describe("GET /api/tickets/open and POST /api/tickets/start (#1359)", () => {
  it("lists the open issues", async () => {
    const res = await call("GET", "/api/tickets/open");
    expect(res.status).toBe(200);
    expect(res.body.issues).toEqual([{ number: 7, title: "Empty state for invoices", url: "https://github.com/acme/app/issues/7" }]);
  });

  it("503 without gh, 502 when gh fails", async () => {
    failWith = "gh couldn't list the issues: offline";
    expect((await call("GET", "/api/tickets/open")).status).toBe(502);
    unavailable = "The GitHub CLI (gh) isn't installed.";
    const res = await call("GET", "/api/tickets/open");
    expect(res.status).toBe(503);
    expect(res.body.reason).toBe("no-gh");
  });

  it("start records the issue a session was started from", async () => {
    const res = await call("POST", "/api/tickets/start", { number: 7, title: "Empty state for invoices", url: "https://github.com/acme/app/issues/7", session: "s-1" });
    expect(res.status).toBe(200);
    expect(res.body.tickets).toEqual([{ number: 7, title: "Empty state for invoices", url: "https://github.com/acme/app/issues/7", session: "s-1", started: true }]);
  });

  it.each([
    ["no number", { session: "s-1" }],
    ["a number that isn't one", { number: "7", session: "s-1" }],
    ["no session", { number: 7 }],
    ["a title that isn't text", { number: 7, session: "s-1", title: 3 }],
  ])("start answers 400 for %s", async (_name, body) => {
    const res = await call("POST", "/api/tickets/start", body);
    expect(res.status).toBe(400);
    expect(res.body.reason).toBe("invalid-request");
  });
});
