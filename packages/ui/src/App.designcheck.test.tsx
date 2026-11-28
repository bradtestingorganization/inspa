// Design check on the live screen (#1376) in the app: the frame header's chip counts the screen's
// off-system values, opening it lists them and sends them to the overlay as marks, Fix all / Use /
// a click on a page tag run one edit through Page audit's fix path, and Mark as intentional writes
// the inline exception and moves the value to a closed group that is not counted.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditRequest, EditResult, InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type AuditElement, type CheckMark } from "./protocol.js";

afterEach(cleanup);

const APP = "http://localhost:5173";

const TOKENS = [
  { name: "--color-ink", value: "#0e0f12", file: "src/tokens.css" },
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
  { name: "--space-3", value: "12px", file: "src/tokens.css" },
  { name: "--space-4", value: "16px", file: "src/tokens.css" },
];

const HEADER = "src/layout/PageHeader.tsx:14:9";
const TABLE = "src/billing/Table.tsx:9:11";
const ELEMENTS: AuditElement[] = [
  { src: HEADER, component: "PageHeader", tag: "h1", count: 1, values: { "padding-top": "13px", "padding-right": "13px", "padding-bottom": "13px", "padding-left": "13px" } },
  { src: TABLE, component: "Table", tag: "td", count: 3, values: { "padding-left": "10px", "margin-top": "60px" } },
];

type Sent = { type: string; marks?: CheckMark[] | null; id?: string | null; on?: boolean };

function post(data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
  });
}
const audit = (elements: AuditElement[] = ELEMENTS) => post({ type: "inspa:audit", version: PROTOCOL_VERSION, url: `${APP}/`, elements });

/** `over` replaces calls with other mocks (the returned type keeps the mock handles). */
function mockApi(over: Partial<InspaApi> = {}) {
  const base = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    getTokens: vi.fn(async () => ({ files: ["src/tokens.css"], tokens: TOKENS })),
    edit: vi.fn(async (_req: EditRequest): Promise<EditResult> => ({ ok: true, files: ["src/layout/PageHeader.tsx"] })),
    listIntentional: vi.fn(async (_srcs: readonly string[]): Promise<Record<string, string[]>> => ({})),
    markIntentional: vi.fn(async (req: { target: string; kind: string }) => ({
      file: "src/billing/Table.tsx",
      src: "src/billing/Table.tsx:10:11",
      files: ["src/billing/Table.tsx"],
      message: "Marked the off-system spacing on <td> as intentional",
      kind: req.kind,
    })),
  } satisfies InspaApi;
  return Object.assign(base, over) as typeof base;
}

/** Render the app with an audited screen; returns what the UI posted to the app frame. */
async function start(api: InspaApi) {
  render(<App api={api} search="" />);
  const frame = (await screen.findByTitle("Your app")) as HTMLIFrameElement;
  const sent: Sent[] = [];
  vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation((m: unknown) => void sent.push(m as Sent));
  await act(async () => {});
  post({ type: "inspa:ready", version: PROTOCOL_VERSION, url: `${APP}/` });
  audit();
  const chip = await screen.findByTestId("check-chip");
  const marks = () => sent.filter((m) => m.type === "inspa:check-marks").map((m) => m.marks);
  return { sent, chip, marks, lastMarks: () => marks().at(-1) };
}

const open = async () => {
  fireEvent.click(screen.getByTestId("check-menu"));
  return screen.findByTestId("design-check");
};

describe("design check on the live screen (#1376)", () => {
  it("the chip counts the screen's off-system values; nothing is drawn on the page until it is opened", async () => {
    const api = mockApi();
    const { sent, chip, marks } = await start(api);
    await waitFor(() => expect(chip.textContent).toBe("3 off-system"));
    expect(chip.getAttribute("data-state")).toBe("warn");
    // It asked the overlay for the audit itself (a short one), and drew nothing.
    expect(sent.some((m) => m.type === "inspa:get-audit" && m.on === true)).toBe(true);
    expect(marks()).toEqual([]);
    // A clean screen reads "On system".
    audit([{ src: HEADER, component: "PageHeader", tag: "h1", count: 1, values: { "padding-top": "12px" } }]);
    await waitFor(() => expect(chip.textContent).toBe("On system"));
    expect(chip.getAttribute("data-state")).toBe("ok");
  });

  it("closed, a re-render of the page refreshes the count with one audit, at most every few seconds", async () => {
    const api = mockApi();
    const { sent, chip } = await start(api);
    await waitFor(() => expect(chip.textContent).toBe("3 off-system"));
    const audits = () => sent.filter((m) => m.type === "inspa:get-audit").map((m) => m.on);
    const tree = () => post({ type: "inspa:tree", version: PROTOCOL_VERSION, nodes: [], selected: null });
    // Right after the screen loaded the audit is still on for its moment: a tree change adds nothing.
    const before = audits().length;
    tree();
    expect(audits()).toHaveLength(before);
    // Later (the moment has passed and it switched itself off): one look, on then off.
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 60_000);
    await waitFor(() => expect(audits().at(-1)).toBe(false), { timeout: 5000 });
    const settled = audits().length;
    tree();
    expect(audits().slice(settled)).toEqual([true, false]);
    tree(); // again at once: too soon
    expect(audits()).toHaveLength(settled + 2);
    clock.mockRestore();
  });

  it("opening it lists the findings and sends the same ones to the page as marks; closing removes them", async () => {
    const api = mockApi();
    const { chip, marks, lastMarks, sent } = await start(api);
    const list = await open();
    await waitFor(() => expect(lastMarks()).toHaveLength(3));
    const rows = within(list).getAllByTestId("check-item");
    // The chip, the list and the page agree.
    expect(chip.textContent).toBe("3 off-system");
    expect(rows.map((r) => r.getAttribute("data-check-id"))).toEqual(lastMarks()!.map((m) => m.id));
    expect(lastMarks()!.map((m) => m.label)).toEqual(["10px → space-2", "60px → space-4", "13px → space-3"]);
    expect(rows[2]!.textContent).toContain("13px → space-3");
    expect(rows[2]!.textContent).toContain("<PageHeader> src/layout/PageHeader.tsx:14");
    expect(within(list).getByTestId("check-summary").textContent).toBe("3 off-system values on this screen. Point at one to preview its token on the page.");
    // The audit stays live while it is open.
    expect(sent.filter((m) => m.type === "inspa:get-audit").at(-1)).toMatchObject({ on: true });
    // The old popover's tools are still here.
    expect(screen.getByTestId("audit-toggle")).toBeTruthy();
    expect(screen.getByTestId("stress-toggle")).toBeTruthy();

    // Pointing at a row previews its fix on the page; leaving restores it.
    fireEvent.mouseEnter(rows[0]!);
    expect(sent.at(-1)).toMatchObject({ type: "inspa:check-hover", id: rows[0]!.getAttribute("data-check-id") });
    fireEvent.mouseLeave(rows[0]!);
    expect(sent.at(-1)).toMatchObject({ type: "inspa:check-hover", id: null });
    // The pointer on a tag on the page lights its row.
    post({ type: "inspa:check-hover", version: PROTOCOL_VERSION, id: rows[1]!.getAttribute("data-check-id") });
    expect(rows[1]!.getAttribute("data-hot")).toBe("true");

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(lastMarks()).toBeNull());
    expect(sent.filter((m) => m.type === "inspa:get-audit").at(-1)).toMatchObject({ on: false });
    expect(marks().filter((m) => m !== null).length).toBeGreaterThan(0);
  });

  it("Audit in the popover closes it and opens Page audit, which keeps the audit on", async () => {
    const api = mockApi();
    const { sent, lastMarks } = await start(api);
    await open();
    await waitFor(() => expect(lastMarks()).toHaveLength(3));
    fireEvent.click(screen.getByTestId("audit-toggle"));
    await screen.findByTestId("page-audit");
    await waitFor(() => expect(screen.getByTestId("check-menu").getAttribute("aria-expanded")).toBe("false"));
    // The page's outlines go with the popover; the audit itself is Page audit's now, so it is not switched off.
    await waitFor(() => expect(lastMarks()).toBeNull());
    expect(sent.filter((m) => m.type === "inspa:get-audit").at(-1)).toMatchObject({ on: true });
    // Using a token does not close the popover (only Audit and Stress do).
    const list = await open();
    fireEvent.click(within(list).getAllByTestId("check-use")[0]!);
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("check-menu").getAttribute("aria-expanded")).toBe("true");
  });

  it("Fix all N writes every near token as one edit; a far value keeps its own button", async () => {
    let finish: (r: EditResult) => void = () => {};
    const api = mockApi({ edit: vi.fn(() => new Promise<EditResult>((r) => (finish = r))) });
    await start(api);
    const list = await open();
    const fixAll = within(list).getByTestId("check-fix-all") as HTMLButtonElement;
    expect(fixAll.textContent).toBe("Fix all 2");
    expect(list.textContent).toContain("1 far from any token: fix it one at a time.");
    fireEvent.click(fixAll);
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = api.edit.mock.calls[0]![0] as EditRequest & { selection: { src: string; also?: Array<{ src: string }> } };
    expect(req.prompt.split("\n")[0]).toBe("Snap 2 off-token values on 2 elements to the nearest token (page audit)");
    expect(req.prompt).toContain("- padding: var(--space-3) (token --space-3)");
    expect(req.prompt).toContain("- padding-left: var(--space-2) (token --space-2)");
    expect(req.prompt).not.toContain("margin-top");
    await waitFor(() => expect(fixAll.disabled).toBe(true));
    await act(async () => finish({ ok: true, files: ["src/layout/PageHeader.tsx", "src/billing/Table.tsx"] }));
    // The hot reload re-runs the audit: only the far value is left, on the chip and on the page.
    audit([{ src: TABLE, component: "Table", tag: "td", count: 3, values: { "margin-top": "60px" } }]);
    await waitFor(() => expect(screen.getByTestId("check-chip").textContent).toBe("1 off-system"));
    expect(within(list).queryByTestId("check-fix-all")).toBeNull();
    expect(within(list).getByTestId("check-use").textContent).toBe("Use space-4");
  });

  it("Use <token> on a row, and a click on a tag on the page, each write that one value", async () => {
    const api = mockApi();
    const { lastMarks } = await start(api);
    const list = await open();
    await waitFor(() => expect(lastMarks()).toHaveLength(3));
    const header = within(list)
      .getAllByTestId("check-item")
      .find((r) => r.textContent?.includes("PageHeader"))!;
    fireEvent.click(within(header).getByTestId("check-use"));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    expect((api.edit.mock.calls[0]![0] as EditRequest).prompt.split("\n")[0]).toBe("Use --space-3 for padding on <PageHeader> (page audit)");
    await waitFor(() => expect((within(header).getByTestId("check-use") as HTMLButtonElement).disabled).toBe(false));

    // The overlay says a tag was clicked.
    post({ type: "inspa:check-apply", version: PROTOCOL_VERSION, id: `spacing|${TABLE}|padding-left` });
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(2));
    expect((api.edit.mock.calls[1]![0] as EditRequest).prompt.split("\n")[0]).toBe("Use --space-2 for padding-left on <Table> (page audit)");
    // An id it does not know is ignored.
    post({ type: "inspa:check-apply", version: PROTOCOL_VERSION, id: "spacing|nope|padding" });
    await act(async () => {});
    expect(api.edit).toHaveBeenCalledTimes(2);
  });

  it("Mark as intentional writes the exception; the value leaves the count and sits in a closed group", async () => {
    const api = mockApi();
    const { chip, lastMarks } = await start(api);
    const list = await open();
    await waitFor(() => expect(lastMarks()).toHaveLength(3));
    expect(within(list).queryByTestId("check-intentional")).toBeNull();
    const header = within(list)
      .getAllByTestId("check-item")
      .find((r) => r.textContent?.includes("PageHeader"))!;
    api.listIntentional.mockResolvedValue({ [HEADER]: ["spacing"] });
    fireEvent.click(within(header).getByTestId("check-mark"));
    await waitFor(() => expect(api.markIntentional).toHaveBeenCalledWith({ target: HEADER, kind: "spacing", route: "/" }));
    await waitFor(() => expect(chip.textContent).toBe("2 off-system"));
    // Not counted, not on the page, listed apart and closed.
    await waitFor(() => expect(lastMarks()!.map((m) => m.src)).toEqual([TABLE, TABLE]));
    const group = within(list).getByTestId("check-intentional") as HTMLDetailsElement;
    expect(group.open).toBe(false);
    expect(group.querySelector("summary")!.textContent).toBe("Intentional 1");
    expect(within(group).getByTestId("check-intentional-item").textContent).toContain("padding: 13px");
    expect(within(list).getAllByTestId("check-item")).toHaveLength(2);
    // It is a change like any other.
    await waitFor(() => expect(screen.getAllByRole("status").map((s) => [s.getAttribute("data-state"), s.textContent])).toContainEqual(["done", "Marked the off-system spacing on <td> as intentional"]));
  });

  it("values already marked in the code are never counted, and a refusal is said in the popover", async () => {
    const { ApiError } = await import("./api/http.js");
    const api = mockApi({
      listIntentional: vi.fn(async () => ({ [TABLE]: ["*"] })),
      markIntentional: vi.fn(async () => {
        throw new ApiError("<h1> is written inside a string, so a comment can't go above it.", 422, "cant-place");
      }),
    });
    const { chip } = await start(api);
    await waitFor(() => expect(chip.textContent).toBe("1 off-system"));
    // The values go along, for the team rules' allow list (#1496).
    expect(api.listIntentional).toHaveBeenCalledWith([TABLE, HEADER], expect.arrayContaining([expect.objectContaining({ src: HEADER, kind: "spacing" })]));
    const list = await open();
    expect(within(list).getByTestId("check-intentional").querySelector("summary")!.textContent).toBe("Intentional 2");
    fireEvent.click(within(list).getByTestId("check-mark"));
    expect((await within(list).findByTestId("check-note")).textContent).toContain("can't go above it");
    expect(chip.textContent).toBe("1 off-system");
  });

  it("with no design tokens there is nothing to check: the chip stays quiet", async () => {
    const api = mockApi({ getTokens: vi.fn(async () => ({ files: [], tokens: [] })) });
    render(<App api={api} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    audit();
    await waitFor(() => expect(api.getTokens).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByTestId("check-chip")).toBeNull();
    fireEvent.click(screen.getByTestId("check-menu"));
    expect((await screen.findByTestId("check-summary")).textContent).toBe("No design tokens found, so there is nothing to check this screen against.");
  });
});
