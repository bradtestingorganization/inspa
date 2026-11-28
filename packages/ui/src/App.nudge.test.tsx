import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditRequest, EditResult, InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";
import { openPanel } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const SRC = "src/billing/InvoicesPage.tsx:33:13";

const TOKENS = [
  { name: "--color-accent", value: "#2b59ff", file: "src/tokens.css" },
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
  { name: "--space-3", value: "12px", file: "src/tokens.css" },
  { name: "--space-4", value: "16px", file: "src/tokens.css" },
  { name: "--radius-sm", value: "4px", file: "src/tokens.css" },
  { name: "--radius-md", value: "8px", file: "src/tokens.css" },
];

const COMPUTED = {
  width: "120px",
  height: "32px",
  padding: "8px",
  margin: "0px",
  gap: "normal",
  display: "inline-block",
  "flex-direction": "row",
  "align-items": "normal",
  "justify-content": "normal",
  "font-size": "14px",
  "font-weight": "500",
  "line-height": "20px",
  color: "rgb(255, 255, 255)",
  "background-color": "rgb(43, 89, 255)",
  border: "0px none rgb(255, 255, 255)",
  "border-radius": "4px",
  "box-shadow": "none",
};

function selectMsg(over: Partial<SelectMessage> = {}): SelectMessage {
  return {
    type: "inspa:select",
    version: PROTOCOL_VERSION,
    src: SRC,
    source: { file: "src/billing/InvoicesPage.tsx", line: 33, column: 13 },
    component: "InvoicesPage",
    tag: "button",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: "<InvoicesPage> src/billing/InvoicesPage.tsx:33",
    text: "New invoice",
    ...over,
  };
}

function post(data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
  });
}

function mockApi(edit?: (req: EditRequest) => Promise<EditResult>): InspaApi & { edit: ReturnType<typeof vi.fn> } {
  return {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    getTokens: vi.fn(async () => ({ files: ["src/tokens.css"], tokens: TOKENS })),
    edit: vi.fn(edit ?? (async () => ({ ok: true, files: ["src/billing/InvoicesPage.tsx"] }))),
  };
}

async function setup(api = mockApi(), sel: SelectMessage = selectMsg()) {
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  const frame = screen.getByTitle("Your app") as HTMLIFrameElement;
  const spy = vi.spyOn(frame.contentWindow!, "postMessage");
  openPanel("Inspector");
  post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: SRC, style: COMPUTED });
  post(sel);
  const panel = screen.getByRole("complementary", { name: "Inspector" });
  await within(panel).findByRole("button", { name: "Larger padding" }); // tokens loaded
  const sent = () => spy.mock.calls.map((c) => c[0] as { type: string });
  return { api, spy, panel, sent, field: (label: string) => within(panel).getByLabelText(label) as HTMLInputElement };
}

/** A key press in the workspace window; the first nudge loads the tokens, so let that settle. */
async function press(key: string, mods: Record<string, boolean> = {}) {
  fireEvent.keyDown(document.body, { key, ...mods });
  await act(async () => {});
}

describe("keyboard nudge (#305)", () => {
  it("arrows step the margin, Shift+arrows the size, as pending token changes; Enter applies them as one edit", async () => {
    const { api, panel, field, spy } = await setup();
    await press("ArrowDown");
    await press("ArrowDown");
    expect(field("Margin").value).toBe("var(--space-3) 0px 0px");
    await press("ArrowLeft", { shiftKey: true }); // 120px is off-system: snaps to the nearest token below
    expect(field("Width").value).toBe("var(--space-4)");
    expect(within(panel).getByTestId("token-width").textContent).toBe("--space-4");
    // One pending change per property, however many presses.
    expect(within(panel).getByTestId("inspector-pending").textContent).toBe("2 changes previewing");
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ type: "inspa:style-preview", changes: expect.arrayContaining([{ prop: "width", value: "var(--space-4)", token: "--space-4" }]) }),
      APP,
    );
    await press("Enter");
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = api.edit.mock.calls[0]![0] as EditRequest;
    expect(req.prompt).toContain("- margin: var(--space-3) 0px 0px");
    expect(req.prompt).toContain("- width: var(--space-4) (token --space-4)");
    await waitFor(() => expect(within(panel).getByTestId("inspector-pending").textContent).toBe("No changes"));
    await press("Enter"); // nothing pending: Enter does nothing more
    expect(api.edit).toHaveBeenCalledTimes(1);
  });

  it("stops at the end of the scale with a note, and Alt+arrows still walk the tree", async () => {
    const { panel, field, sent } = await setup();
    await press("ArrowUp"); // margin 0px: nothing smaller
    expect(within(panel).getByTestId("nudge-note").textContent).toBe("Top margin is at the smallest spacing token; nudge stops here.");
    expect(field("Margin").value).toBe("0px");
    await press("ArrowRight", { shiftKey: true }); // 120px: no larger size token, no raw-pixel fallback
    expect(within(panel).getByTestId("nudge-note").textContent).toContain("largest size token");
    expect(field("Width").value).toBe("120px");
    await press("ArrowUp", { altKey: true });
    expect(sent()).toContainEqual({ type: "inspa:navigate", version: PROTOCOL_VERSION, to: "parent" });
    expect(screen.queryByTestId("pending-changes")).toBeNull();
  });

  it("Esc discards the pending nudges and keeps the selection; text fields keep their arrows", async () => {
    const { api, field, panel } = await setup();
    fireEvent.keyDown(field("Padding"), { key: "ArrowDown" });
    expect(field("Margin").value).toBe("0px");
    await press("ArrowRight");
    expect(field("Margin").value).toBe("0px 0px 0px var(--space-2)");
    await press("Escape");
    expect(field("Margin").value).toBe("0px");
    expect(within(panel).getByTestId("inspector-target").textContent).not.toBe("");
    expect(screen.queryByTestId("pending-changes")).toBeNull();
    expect(api.edit).not.toHaveBeenCalled();
  });

  it("arrows pressed inside the app (forwarded by the overlay) nudge too", async () => {
    const { field } = await setup();
    post({ type: "inspa:key", version: PROTOCOL_VERSION, key: "ArrowUp", meta: false, ctrl: false, shift: true, alt: false });
    await act(async () => {});
    expect(field("Height").value).toBe("var(--space-4)");
  });

  it("multi-select: every selected element takes the same step from its own value", async () => {
    const OTHER = "src/billing/InvoicesPage.tsx:34:13";
    const second = { ...selectMsg(), src: OTHER, source: { file: "src/billing/InvoicesPage.tsx", line: 34, column: 13 } };
    const api = mockApi();
    render(<App api={api} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    openPanel("Inspector");
    post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: SRC, style: COMPUTED });
    post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: OTHER, style: { ...COMPUTED, margin: "8px" } });
    const { type: _t, version: _v, ...a } = selectMsg();
    const { type: _t2, version: _v2, ...b } = second;
    post({ ...second, multi: [a, b] });
    const panel = screen.getByRole("complementary", { name: "Inspector" });
    await within(panel).findByRole("button", { name: "Larger padding" });
    await press("ArrowDown");
    await press("Enter");
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = api.edit.mock.calls[0]![0] as EditRequest;
    expect(req.prompt).toContain("- margin: var(--space-2) 0px 0px");
    expect(req.prompt).toContain("- margin: var(--space-3) 8px 8px");
  });

  it("the command palette lists Nudge, and the shortcut sheet explains it", async () => {
    await setup();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const pal = within(screen.getByTestId("command-palette"));
    fireEvent.change(pal.getByRole("combobox", { name: "Ask, find or run a command" }), { target: { value: "nudge" } });
    const first = pal.getByRole("option", { selected: true });
    expect(first.textContent).toContain("Nudge");
    fireEvent.click(first);
    expect(document.body.textContent).toContain("Nudge: step top/left margin through spacing tokens");
  });
});
