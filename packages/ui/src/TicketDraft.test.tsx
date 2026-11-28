import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ticketMarkdown } from "@inspa/core/tickets";
import { createApi } from "./api.js";
import type { TicketRef } from "./api/tickets.js";
import { CommandPalette, type OmnibarIssue } from "./CommandPalette.js";
import type { Command } from "./commands.js";
import type { CheckItem } from "./designCheckModel.js";
import { targetChips } from "./palette/omnibar.js";
import { draftOf, findingsFor, TicketChips, TicketDraftSheet, ticketsOfSession, ticketsOnRoute, type TicketSubject, useTickets } from "./TicketDraft.js";

afterEach(cleanup);
beforeAll(() => {
  // jsdom has neither: the draft shows its screenshot through an object URL.
  URL.createObjectURL ??= () => "blob:shot";
  URL.revokeObjectURL ??= () => undefined;
});

const SUBJECT: TicketSubject = {
  title: "Rows too tall",
  element: { component: "InvoiceTable", tag: "table", src: "src/billing/InvoiceTable.tsx:42:5" },
  screen: { route: "/invoices", viewport: "Desktop 1440", theme: "dark" },
  findings: [{ kind: "spacing", prop: "padding", value: "13px", suggestion: "space-3", where: "src/billing/InvoiceTable.tsx:42" }],
  session: { id: "s-1", name: "Invoice polish" },
};
const ISSUE: TicketRef = { number: 431, title: "Rows too tall", url: "https://github.com/acme/app/issues/431", route: "/invoices", session: "s-1" };

describe("TicketDraftSheet (#1359)", () => {
  it("is filled in: the screenshot, the component and file:line, the screen, the findings and the session; the title is the omnibar's text", async () => {
    const shot = vi.fn(async () => new Blob(["png"], { type: "image/png" }));
    render(<TicketDraftSheet subject={{ ...SUBJECT, shot }} unavailable={null} onCreate={vi.fn()} onClose={vi.fn()} />);
    const draft = within(screen.getByTestId("ticket-draft"));
    expect((draft.getByLabelText("Ticket title") as HTMLInputElement).value).toBe("Rows too tall");
    expect((draft.getByLabelText("Note for the engineer") as HTMLTextAreaElement).value).toBe("");
    const facts = draft.getByTestId("ticket-facts").textContent ?? "";
    expect(facts).toContain("<InvoiceTable> src/billing/InvoiceTable.tsx:42");
    expect(facts).toContain("/invoices · Desktop 1440 · dark theme");
    expect(facts).toContain("Invoice polish");
    expect(draft.getByTestId("ticket-findings").textContent).toBe("padding: 13px → use space-3 (src/billing/InvoiceTable.tsx:42)");
    expect(draft.getByTestId("ticket-shot").getAttribute("data-state")).toBe("loading");
    await waitFor(() => expect(draft.getByTestId("ticket-shot").getAttribute("data-state")).toBe("ready"));
    expect(draft.getByRole("img").getAttribute("alt")).toBe("Screenshot of the selected element");
    expect(shot).toHaveBeenCalledTimes(1);
  });

  it("Create issue files the draft and closes; the note is optional", async () => {
    const onCreate = vi.fn(async () => ISSUE);
    const onCreated = vi.fn();
    const onClose = vi.fn();
    render(<TicketDraftSheet subject={SUBJECT} unavailable={null} onCreate={onCreate} onCreated={onCreated} onClose={onClose} />);
    fireEvent.change(screen.getByLabelText("Note for the engineer"), { target: { value: "  Since the last release. " } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create issue" })));
    expect(onCreate).toHaveBeenCalledWith({
      title: "Rows too tall",
      note: "Since the last release.",
      element: SUBJECT.element,
      screen: SUBJECT.screen,
      findings: SUBJECT.findings,
      session: "Invoice polish",
    });
    expect(onCreated).toHaveBeenCalledWith(ISSUE);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a ticket needs a title; gh failing is said and the draft stays", async () => {
    const onCreate = vi.fn(async () => {
      throw new Error("gh couldn't create the issue: Issues are disabled");
    });
    const onClose = vi.fn();
    render(<TicketDraftSheet subject={{ ...SUBJECT, title: "" }} unavailable={null} onCreate={onCreate} onClose={onClose} />);
    const create = screen.getByRole("button", { name: "Create issue" }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Copy as Markdown" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Ticket title"), { target: { value: "Rows too tall" } });
    expect(create.disabled).toBe(false);
    await act(async () => fireEvent.click(create));
    expect(screen.getByRole("alert").textContent).toBe("gh couldn't create the issue: Issues are disabled");
    expect(onClose).not.toHaveBeenCalled();
    expect(create.disabled).toBe(false);
  });

  it("without gh: Create issue is off with the reason, and Copy as Markdown puts the same content on the clipboard", async () => {
    const copy = vi.fn(async () => undefined);
    const onCreate = vi.fn();
    const { rerender } = render(<TicketDraftSheet subject={SUBJECT} unavailable={undefined} onCreate={onCreate} copy={copy} onClose={vi.fn()} />);
    // While the connection is being checked, it can't be created yet.
    expect((screen.getByRole("button", { name: "Create issue" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("ticket-status").textContent).toBe("Checking the GitHub connection…");
    rerender(<TicketDraftSheet subject={SUBJECT} unavailable="gh isn't signed in. Run `gh auth login`, or copy the ticket as Markdown." onCreate={onCreate} copy={copy} onClose={vi.fn()} />);
    expect((screen.getByRole("button", { name: "Create issue" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("ticket-status").textContent).toContain("gh isn't signed in");
    fireEvent.change(screen.getByLabelText("Note for the engineer"), { target: { value: "Seen on staging." } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy as Markdown" })));
    // Exactly what the server would file: core's builder.
    expect(copy).toHaveBeenCalledWith(ticketMarkdown(draftOf(SUBJECT, "Rows too tall", "Seen on staging.", false)));
    const copied = (copy.mock.calls[0] as unknown as [string])[0];
    expect(copied).toContain("# Rows too tall");
    expect(copied).toContain("- **Element:** `<InvoiceTable>` at `src/billing/InvoiceTable.tsx:42`");
    expect(copied).toContain("- `padding: 13px` → use `space-3`");
    expect(screen.getByTestId("ticket-status").textContent).toBe("Copied the ticket as Markdown");
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("a screen or session ticket says what it has: no element row, no screenshot, not checked", () => {
    render(<TicketDraftSheet subject={{ title: "", session: { name: "Invoice polish" } }} unavailable={null} onCreate={vi.fn()} onClose={vi.fn()} />);
    const facts = screen.getByTestId("ticket-facts").textContent ?? "";
    expect(facts).not.toContain("Element");
    expect(facts).toContain("Not checked from here");
    expect(screen.getByTestId("ticket-shot").getAttribute("data-state")).toBe("none");
  });
});

describe("findings, chips and the list (#1359)", () => {
  const item = (src: string, extra: Partial<CheckItem> = {}): CheckItem => ({ id: `spacing|${src}|padding`, kind: "spacing", src, component: "X", tag: "div", where: src.replace(/:\d+$/, ""), count: 1, prop: "padding", value: "13px", label: "13px", intentional: false, ...extra });

  it("findingsFor: the design check's open items, for one element or the whole screen", () => {
    const fix = { id: "f", findingId: "x", kind: "spacing" as const, src: "a", component: "X", tag: "div", where: "a", prop: "padding", from: "13px", token: "--space-3", value: "var(--space-3)" };
    const items = [item("src/A.tsx:3:5", { fix: fix as CheckItem["fix"] }), item("src/B.tsx:9:1", { kind: "color", prop: "color", value: "rgb(18, 52, 86)" }), item("src/A.tsx:3:5", { intentional: true })];
    expect(findingsFor(items, "src/A.tsx:3:5")).toEqual([{ kind: "spacing", prop: "padding", value: "13px", suggestion: "space-3", where: "src/A.tsx:3" }]);
    expect(findingsFor(items).map((f) => f.value)).toEqual(["13px", "#123456"]);
    expect(findingsFor(null)).toEqual([]);
  });

  const LIST: TicketRef[] = [
    { number: 3, title: "A", url: "https://x/issues/3", route: "/invoices", session: "s-1" },
    { number: 4, title: "B", url: "https://x/issues/4", route: "/customers", session: "s-2" },
    { number: 7, title: "Empty state", url: "https://x/issues/7", session: "s-1", started: true },
    { number: 9, title: "No url", url: "", route: "/invoices" },
  ];

  it("ticketsOnRoute: the tickets filed from a page, whatever its query; ticketsOfSession: the issue it started from first", () => {
    expect(ticketsOnRoute(LIST, "/invoices?state=empty").map((t) => t.number)).toEqual([3, 9]);
    expect(ticketsOnRoute(LIST, "/settings")).toEqual([]);
    expect(ticketsOnRoute(LIST, null)).toEqual([]);
    expect(ticketsOfSession(LIST, "s-1").map((t) => t.number)).toEqual([7, 3]);
    expect(ticketsOfSession(LIST, undefined)).toEqual([]);
  });

  it("a chip reads #n title and opens the issue in a new tab", () => {
    render(<TicketChips tickets={LIST.filter((t) => t.route === "/invoices")} />);
    const chips = screen.getAllByTestId("ticket-chip");
    expect(chips.map((c) => c.textContent)).toEqual(["#3 A", "#9 No url"]);
    expect(chips[0]!.tagName).toBe("A");
    expect(chips[0]!.getAttribute("href")).toBe("https://x/issues/3");
    expect(chips[0]!.getAttribute("target")).toBe("_blank");
    expect(chips[0]!.getAttribute("rel")).toBe("noreferrer");
    // Without an address there is nothing to open.
    expect(chips[1]!.tagName).toBe("SPAN");
    cleanup();
    const { container } = render(<TicketChips tickets={[]} />);
    expect(container.innerHTML).toBe("");
  });

  it("useTickets loads the list without asking gh, asks when a draft opens, and adds what it files", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      const body = url.endsWith("?gh=1") ? { tickets: [LIST[0]], unavailable: null } : init?.method === "POST" ? { ok: true, ticket: LIST[1], tickets: [LIST[0], LIST[1]] } : { tickets: [LIST[0]] };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    });
    const api = createApi("", fetchImpl as unknown as typeof fetch);
    let tickets!: ReturnType<typeof useTickets>;
    function Probe() {
      tickets = useTickets(api);
      return null;
    }
    render(<Probe />);
    await waitFor(() => expect(tickets.list).toEqual([LIST[0]]));
    expect(calls).toEqual(["GET /api/tickets"]);
    expect(tickets.unavailable).toBeUndefined();
    await act(async () => tickets.check());
    await waitFor(() => expect(tickets.unavailable).toBeNull());
    expect(calls.at(-1)).toBe("GET /api/tickets?gh=1");
    let made: TicketRef | undefined;
    await act(async () => {
      made = await tickets.create!({ title: "B" }, { session: "s-2", route: "/customers" });
    });
    expect(made).toEqual(LIST[1]);
    expect(tickets.list).toEqual([LIST[0], LIST[1]]);
    expect(JSON.parse(String(fetchImpl.mock.calls.at(-1)![1]!.body))).toEqual({ draft: { title: "B" }, session: "s-2", route: "/customers" });
  });
});

describe("the omnibar: #, recipes that fill the input, and the wheel's Options (#1359, #1381, #1360)", () => {
  const COMMANDS: Command[] = [
    { id: "undo", title: "Undo", run: vi.fn() },
    { id: "recipe-Tighten", title: "Recipe: Tighten", section: "recent", fill: "Tighten the spacing. Then run the design check.", run: vi.fn() },
  ];
  const ISSUES: OmnibarIssue[] = [
    { number: 7, title: "Empty state for invoices", url: "https://x/issues/7" },
    { number: 12, title: "Rows too tall", url: "https://x/issues/12" },
  ];
  const input = () => screen.getByRole("combobox") as HTMLInputElement;
  const rows = () => screen.getAllByRole("option").map((r) => r.textContent ?? "");
  const type = (v: string) => fireEvent.change(input(), { target: { value: v } });

  it("# lists the open issues (asked for once, the first time it is typed); Enter starts a session from the highlighted one", async () => {
    const load = vi.fn(async () => ISSUES);
    const start = vi.fn();
    const onClose = vi.fn();
    render(<CommandPalette commands={COMMANDS} onClose={onClose} chips={targetChips({ session: "S" })} issues={{ load, start }} />);
    expect(load).not.toHaveBeenCalled();
    // Issues are not places: nothing of them is listed without the prefix.
    type("rows");
    expect(rows().join("|")).not.toContain("#12");
    type("#");
    expect(screen.getByTestId("omnibar-issues-note").textContent).toBe("Loading the open issues…");
    await act(async () => {});
    expect(load).toHaveBeenCalledTimes(1);
    expect(rows().slice(2)).toEqual(["#7 Empty state for invoicesStart a session", "#12 Rows too tallStart a session"]);
    expect(screen.getByTestId("omnibar-section-find").textContent).toBe("Open issues");
    type("#rows");
    expect(rows().slice(2)).toEqual(["#12 Rows too tallStart a session"]);
    expect(screen.getByRole("option", { selected: true }).textContent).toContain("#12 Rows too tall");
    type("#12");
    expect(screen.getByRole("option", { selected: true }).textContent).toContain("#12 Rows too tall");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(start).toHaveBeenCalledWith(ISSUES[1]);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("# says why when there is nothing to list", async () => {
    render(<CommandPalette commands={COMMANDS} onClose={vi.fn()} issues={{ load: async () => [], start: vi.fn() }} />);
    type("#");
    await act(async () => {});
    expect(screen.getByTestId("omnibar-issues-note").textContent).toBe("No open issues");
    cleanup();
    render(
      <CommandPalette
        commands={COMMANDS}
        onClose={vi.fn()}
        issues={{
          load: async () => {
            throw new Error("gh isn't signed in. Run `gh auth login`.");
          },
          start: vi.fn(),
        }}
      />,
    );
    type("#");
    await act(async () => {});
    expect(screen.getByTestId("omnibar-issues-note").textContent).toBe("gh isn't signed in. Run `gh auth login`.");
    cleanup();
    render(<CommandPalette commands={COMMANDS} onClose={vi.fn()} />);
    type("#");
    expect(screen.getByTestId("omnibar-issues-note").textContent).toBe("Issues aren't available here");
  });

  it("a recipe with no composer to fill puts its text in the input, under Recent in the empty omnibar", () => {
    const onClose = vi.fn();
    render(<CommandPalette commands={COMMANDS} onClose={onClose} />);
    expect(screen.getByTestId("omnibar-section-recent").textContent).toBe("Recent");
    const recipe = screen.getByRole("option", { name: /Recipe: Tighten/ });
    fireEvent.click(recipe);
    expect(input().value).toBe("Tighten the spacing. Then run the design check.");
    expect(onClose).not.toHaveBeenCalled();
    expect(COMMANDS[1]!.run).not.toHaveBeenCalled();
  });

  it("opened by the wheel's Options slice, row 1 and Tab ask for options; `level` opens it on a wider level", () => {
    const onAsk = vi.fn();
    const chips = targetChips({ session: "S", screen: "/invoices", element: "<Button>" });
    const { unmount } = render(<CommandPalette commands={COMMANDS} onClose={vi.fn()} chips={chips} onAsk={onAsk} intent="options" />);
    type("make it pop");
    expect(rows()[0]).toContain('Ask for 3 options: "make it pop"');
    fireEvent.keyDown(input(), { key: "Tab" });
    expect(onAsk).toHaveBeenLastCalledWith({ text: "make it pop", level: "element", options: 3 });
    unmount();
    render(<CommandPalette commands={COMMANDS} onClose={vi.fn()} chips={chips} onAsk={onAsk} level="screen" />);
    expect(within(screen.getByTestId("omnibar-chips")).getAllByRole("button")).toHaveLength(2);
    type("denser");
    fireEvent.keyDown(input(), { key: "Tab" });
    expect(onAsk).toHaveBeenLastCalledWith({ text: "denser", level: "screen", options: 1 });
  });
});
