import { describe, expect, it } from "vitest";
import { findCommand } from "./index.js";
import { TicketDraftSchema, TicketRefSchema } from "./tickets.js";

/** The answers below are shaped as cli `routes/tickets.ts` and core `tickets.ts` build them. */
const cmd = (method: "GET" | "POST", path: string) => {
  const c = findCommand(method, path);
  if (!c) throw new Error(`no command for ${method} ${path}`);
  return c;
};

const DRAFT = {
  title: "Rows too tall",
  note: "Since the last release.",
  element: { component: "InvoiceTable", src: "src/billing/InvoiceTable.tsx:42:5" },
  screen: { route: "/invoices?state=empty", viewport: "Desktop 1440", theme: "dark" },
  findings: [{ kind: "spacing", prop: "padding", value: "13px", suggestion: "space-3" }],
  session: "Invoices polish",
};
const ticket = { number: 431, url: "https://github.com/acme/app/issues/431", title: "Rows too tall", route: "/invoices", session: "s-abc123" };
const started = { number: 7, title: "", url: "", session: "s-abc123", started: true };

describe("ticket commands", () => {
  it("are found by method and path", () => {
    const names: Array<["GET" | "POST" | "HEAD", string, string]> = [
      ["GET", "/api/tickets", "handoff.tickets"],
      ["HEAD", "/api/tickets", "handoff.tickets"],
      ["POST", "/api/tickets", "handoff.fileTicket"],
      ["GET", "/api/tickets/open", "handoff.openIssues"],
      ["POST", "/api/tickets/start", "handoff.startFromTicket"],
    ];
    for (const [method, path, name] of names) expect(findCommand(method, path)?.name, `${method} ${path}`).toBe(name);
    expect(findCommand("POST", "/api/tickets/open")).toBeUndefined();
    expect(findCommand("GET", "/api/tickets/start")).toBeUndefined();
  });

  it("check a draft", () => {
    expect(TicketDraftSchema.safeParse(DRAFT).success).toBe(true);
    expect(TicketDraftSchema.safeParse({ title: "Whole app" }).success).toBe(true);
    expect(TicketDraftSchema.safeParse({ title: "x", note: null, element: null, screen: null, findings: [], screenshot: true }).success).toBe(true);
    expect(TicketDraftSchema.safeParse({ title: "  " }).success, "a title").toBe(false);
    expect(TicketDraftSchema.safeParse({ title: "x".repeat(201) }).success).toBe(false);
    expect(TicketDraftSchema.safeParse({ title: "x", note: 3 }).success).toBe(false);
    expect(TicketDraftSchema.safeParse({ title: "x", element: { src: "App.tsx" } }).success, "src has a line").toBe(false);
    expect(TicketDraftSchema.safeParse({ title: "x", screen: { route: "invoices" } }).success).toBe(false);
    expect(TicketDraftSchema.safeParse({ title: "x", findings: [{ kind: "spacing" }] }).success, "a finding has a value").toBe(false);
    expect(TicketDraftSchema.safeParse({ title: "x", findings: {} }).success).toBe(false);
  });

  it("check the ticket list and a filed ticket", () => {
    const list = cmd("GET", "/api/tickets");
    expect(list.request.safeParse({}).success).toBe(true);
    expect(list.request.safeParse({ gh: "1" }).success).toBe(true);
    expect(list.response.safeParse({ tickets: [] }).success).toBe(true);
    expect(list.response.safeParse({ tickets: [ticket, started], unavailable: null }).success).toBe(true);
    expect(list.response.safeParse({ tickets: [ticket], unavailable: "Install the GitHub CLI (gh) to file issues." }).success).toBe(true);
    expect(TicketRefSchema.safeParse({ ...ticket, number: 0 }).success).toBe(false);
    expect(TicketRefSchema.safeParse({ ...ticket, url: "javascript:alert(1)" }).success).toBe(false);
    expect(TicketRefSchema.safeParse({ ...ticket, started: false }).success).toBe(false);

    const file = cmd("POST", "/api/tickets");
    expect(file.request.safeParse({ draft: DRAFT, session: "s-abc123" }).success).toBe(true);
    expect(file.request.safeParse({ draft: DRAFT, route: "/invoices", session: null }).success).toBe(true);
    expect(file.request.safeParse({ draft: DRAFT, session: "Not An Id" }).success).toBe(false);
    expect(file.request.safeParse({ draft: DRAFT, route: "https://evil.example/" }).success).toBe(false);
    expect(file.request.safeParse({}).success, "a draft").toBe(false);
    expect(file.response.safeParse({ ok: true, ticket, tickets: [ticket] }).success).toBe(true);
    expect(file.response.safeParse({ ticket, tickets: [ticket] }).success).toBe(false);
  });

  it("check the open issues and a session started from one", () => {
    const open = cmd("GET", "/api/tickets/open");
    expect(open.response.safeParse({ issues: [{ number: 7, title: "Empty state for invoices", url: "https://github.com/acme/app/issues/7" }] }).success).toBe(true);
    expect(open.response.safeParse({ issues: [{ number: 7, title: "No url", url: "" }] }).success).toBe(true);
    expect(open.response.safeParse({ issues: [{ number: "7", title: "x", url: "" }] }).success).toBe(false);

    const start = cmd("POST", "/api/tickets/start");
    expect(start.request.safeParse({ number: 7, session: "s-abc123" }).success).toBe(true);
    expect(start.request.safeParse({ number: 7, title: "Empty state", url: "https://github.com/acme/app/issues/7", session: "s-abc123" }).success).toBe(true);
    expect(start.request.safeParse({ number: 7 }).success, "a session").toBe(false);
    expect(start.request.safeParse({ number: 1.5, session: "s-abc123" }).success).toBe(false);
    expect(start.response.safeParse({ ok: true, tickets: [started] }).success).toBe(true);
  });
});
