/** Tickets and the wheel in the editor (#1359, #1360): T, the draft's facts, the frame header's chip, `#`, and Q forwarded by the overlay. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditOptions, EditRequest, InspaApi, SessionInfo, TicketRef } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { WHEEL_HOLD_MS } from "./Wheel.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const APP = "http://localhost:5173";
const FILE = "src/billing/InvoiceTable.tsx";
const SESSION: SessionInfo = { id: "s-1", name: "Invoice polish", cur: 0, steps: [] };
const FILED: TicketRef = { number: 431, title: "Header is cramped", url: "https://github.com/acme/app/issues/431", route: "/invoices", session: "s-1" };

async function setup(over: Partial<InspaApi> = {}) {
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async (_req: EditRequest, _opts?: EditOptions) => ({ ok: true, message: "ok", files: [] as string[] })),
    getSession: vi.fn(async () => SESSION),
    listTickets: vi.fn(async (opts?: { checkGh?: boolean }) => ({ tickets: [] as TicketRef[], ...(opts?.checkGh ? { unavailable: null } : {}) })),
    createTicket: vi.fn(async () => ({ ticket: FILED, tickets: [FILED] })),
    ...over,
  } satisfies InspaApi;
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  return api;
}

/** A message from the app's overlay, as the frame posts it (`source` is the frame's window). */
function post(data: Record<string, unknown>) {
  const source = (screen.getByTitle("Your app") as HTMLIFrameElement).contentWindow;
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { origin: APP, source, data: { version: PROTOCOL_VERSION, ...data } }));
  });
}
const route = (path = "/invoices") => post({ type: "inspa:route", url: `${APP}${path}`, path });
const select = (nodeId = "n3") =>
  post({
    type: "inspa:select",
    nodeId,
    src: `${FILE}:14:7`,
    source: { file: FILE, line: 14, column: 7 },
    component: "InvoiceTable",
    tag: "th",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: `<InvoiceTable> ${FILE}:14`,
    text: "Customer",
  });
const key = (data: Record<string, unknown>) => post({ type: "inspa:key", meta: false, ctrl: false, shift: false, alt: false, ...data });

describe("tickets in the editor (#1359)", () => {
  it("T drafts a ticket from the selection: its component and file:line, the screen and the session; gh is asked only then", async () => {
    const api = await setup();
    route();
    select();
    expect(api.listTickets).toHaveBeenCalledTimes(1);
    expect(api.listTickets).toHaveBeenLastCalledWith();
    fireEvent.keyDown(window, { key: "t" });
    const draft = within(await screen.findByTestId("ticket-draft"));
    expect(api.listTickets).toHaveBeenLastCalledWith({ checkGh: true });
    const facts = draft.getByTestId("ticket-facts").textContent ?? "";
    expect(facts).toContain(`<InvoiceTable> ${FILE}:14`);
    expect(facts).toContain("/invoices");
    expect(facts).toContain("Invoice polish");
    expect((draft.getByLabelText("Ticket title") as HTMLInputElement).value).toBe("");

    // Create issue → the chip is on the frame header and opens the issue.
    fireEvent.change(draft.getByLabelText("Ticket title"), { target: { value: "Header is cramped" } });
    await waitFor(() => expect((draft.getByTestId("ticket-create") as HTMLButtonElement).disabled).toBe(false));
    await act(async () => fireEvent.click(draft.getByTestId("ticket-create")));
    expect(api.createTicket).toHaveBeenCalledWith({
      draft: expect.objectContaining({ title: "Header is cramped", element: { src: `${FILE}:14:7`, tag: "th", component: "InvoiceTable" }, session: "Invoice polish" }),
      session: "s-1",
      route: "/invoices",
    });
    expect(screen.queryByTestId("ticket-draft")).toBeNull();
    const chip = within(screen.getByTestId("frame-header")).getByTestId("ticket-chip");
    expect(chip.textContent).toBe("#431 Header is cramped");
    expect(chip.getAttribute("href")).toBe(FILED.url);
  });

  it("with nothing selected T is about the screen; T in a field is a letter", async () => {
    await setup();
    route();
    fireEvent.keyDown(screen.getByLabelText("Describe the change"), { key: "t" });
    expect(screen.queryByTestId("ticket-draft")).toBeNull();
    fireEvent.keyDown(window, { key: "t" });
    const facts = within(await screen.findByTestId("ticket-draft")).getByTestId("ticket-facts").textContent ?? "";
    expect(facts).not.toContain("Element");
    expect(facts).toContain("/invoices");
  });

  it("a ticket filed earlier from this page shows on the frame header; one from another page doesn't", async () => {
    await setup({ listTickets: vi.fn(async () => ({ tickets: [FILED, { ...FILED, number: 9, title: "Elsewhere", route: "/settings" }] })) });
    route();
    await waitFor(() => expect(within(screen.getByTestId("frame-header")).getAllByTestId("ticket-chip").map((c) => c.textContent)).toEqual(["#431 Header is cramped"]));
  });

  it("# → Enter starts a session named for the issue and records it for the handoff's Closes #n", async () => {
    const started: SessionInfo = { id: "s-2", name: "#7 Empty state", cur: 0, steps: [] };
    const api = await setup({
      openIssues: vi.fn(async () => [{ number: 7, title: "Empty state", url: "https://github.com/acme/app/issues/7" }]),
      sessionAction: vi.fn(async () => ({ session: started, files: [] })),
      startFromIssue: vi.fn(async () => [{ number: 7, title: "Empty state", url: "https://github.com/acme/app/issues/7", session: "s-2", started: true as const }]),
    });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = within(screen.getByTestId("command-palette")).getByRole("combobox");
    fireEvent.change(input, { target: { value: "#" } });
    await act(async () => {});
    expect(api.openIssues).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => {});
    expect(api.sessionAction).toHaveBeenCalledWith("new", { name: "#7 Empty state" });
    expect(api.startFromIssue).toHaveBeenCalledWith({ number: 7, title: "Empty state", url: "https://github.com/acme/app/issues/7", session: "s-2" });
    expect(screen.getByTestId("session-name").textContent).toBe("#7 Empty state");
  });
});

describe("the wheel in the editor (#1360)", () => {
  it("Q held inside the app: the overlay says where the pointer is and what is under it; the centre names that element", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await setup();
    route();
    key({ key: "q", at: { x: 40, y: 30, nodeId: "n7", label: "<StatusPill>" } });
    expect(screen.getByTestId("wheel-layer")).toBeTruthy();
    act(() => void vi.advanceTimersByTime(WHEEL_HOLD_MS));
    expect(screen.getByTestId("wheel-centre").textContent).toBe("Element<StatusPill>");
    expect(screen.getByTestId("wheel").getAttribute("data-level")).toBe("element");
    // Not a component instance: Open is dimmed, in place.
    expect(screen.getByTestId("wheel-open").getAttribute("data-disabled")).toBe("true");
    expect(screen.getByTestId("wheel-ask").getAttribute("data-disabled")).toBeNull();
    // Q released inside the app, in the centre: nothing runs.
    key({ key: "q", up: true });
    expect(screen.queryByTestId("wheel-layer")).toBeNull();
    expect(screen.queryByTestId("command-palette")).toBeNull();
  });

  it("a slice on an element that isn't selected selects it first, then runs: Ask opens the omnibar on it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await setup();
    route();
    const frame = screen.getByTitle("Your app") as HTMLIFrameElement;
    const sent: Array<Record<string, unknown>> = [];
    vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation((m: unknown) => void sent.push(m as Record<string, unknown>));
    key({ key: "q", at: { x: 40, y: 30, nodeId: "n3", label: "<InvoiceTable>" } });
    act(() => void vi.advanceTimersByTime(WHEEL_HOLD_MS));
    const layer = screen.getByTestId("wheel-layer");
    const origin = screen.getByTestId("wheel");
    const [x, y] = [parseFloat(origin.style.left), parseFloat(origin.style.top)];
    fireEvent(layer, new MouseEvent("pointermove", { bubbles: true, clientX: x, clientY: y - 80 }));
    expect(origin.getAttribute("data-over")).toBe("ask");
    key({ key: "q", up: true });
    // The element under the pointer is selected through the overlay…
    expect(sent.some((m) => m.type === "inspa:select-node" && m.id === "n3")).toBe(true);
    expect(screen.queryByTestId("command-palette")).toBeNull();
    // …and once it says so, the omnibar opens on the element.
    select("n3");
    const chips = within(within(screen.getByTestId("command-palette")).getByTestId("omnibar-chips")).getAllByRole("button");
    expect(chips.at(-1)!.textContent).toContain("<InvoiceTable>");
  });

  it("the wheel's layer is not put up under the omnibar", async () => {
    await setup();
    route();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    key({ key: "q", at: { x: 40, y: 30 } });
    expect(screen.queryByTestId("wheel-layer")).toBeNull();
  });
});
