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

function mockApi(edit?: (req: EditRequest) => Promise<EditResult>): InspaApi & { edit: ReturnType<typeof vi.fn>; getBreakpoints: ReturnType<typeof vi.fn> } {
  return {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    getTokens: vi.fn(async () => ({ files: ["src/tokens.css"], tokens: TOKENS })),
    edit: vi.fn(edit ?? (async () => ({ ok: true, files: ["src/billing/InvoicesPage.tsx"] }))),
    getBreakpoints: vi.fn(async () => ({
      breakpoints: [{ width: 640, query: "max-width" as const, file: "src/App.css" }],
      rule: { selector: ".btn", file: "src/components/Button.css" },
    })),
  };
}

async function setup(api = mockApi(), viewport: "phone" | "desktop" = "phone") {
  render(<App api={api} search="" initialViewport={viewport} />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  const frame = screen.getByTitle("Your app") as HTMLIFrameElement;
  const spy = vi.spyOn(frame.contentWindow!, "postMessage");
  openPanel("Inspector");
  post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: SRC, style: COMPUTED });
  post(selectMsg());
  const panel = screen.getByRole("complementary", { name: "Inspector" });
  await within(panel).findByRole("button", { name: "Larger padding" }); // tokens loaded
  const sent = () => spy.mock.calls.map((c) => c[0] as { type: string });
  return { api, spy, panel, sent, field: (label: string) => within(panel).getByLabelText(label) as HTMLInputElement };
}

describe("breakpoint scope (#395)", () => {
  it("on Phone: offers All sizes / This size and below at the app's breakpoint, and Apply sends @media lines", async () => {
    const { api, panel } = await setup();
    const row = await within(panel).findByTestId("breakpoint-scope");
    expect(api.getBreakpoints).toHaveBeenCalledWith(SRC);
    const all = within(row).getByRole("button", { name: "All sizes" });
    expect(all.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(row).getByRole("button", { name: "This size and below (≤ 640px)" }));
    expect(within(panel).getByTestId("breakpoint-scope-note").textContent).toContain("@media (max-width: 640px)");
    expect(within(panel).getByTestId("breakpoint-scope-note").textContent).toContain(".btn in src/components/Button.css");
    fireEvent.click(within(panel).getByRole("button", { name: "Larger padding" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = api.edit.mock.calls[0]![0] as EditRequest;
    expect(req.prompt.split("\n")[0]).toBe("padding → --space-3 at ≤ 640px");
    expect(req.prompt).toContain("- @media (max-width: 640px) padding: var(--space-3) (token --space-3)");
    expect(req.prompt).toContain("- @media (max-width: 640px) rule: .btn in src/components/Button.css");
    expect(req.prompt).not.toContain("\n- padding:");
  });

  it("All sizes (the default) sends the plain edit", async () => {
    const { api, panel } = await setup();
    await within(panel).findByTestId("breakpoint-scope");
    fireEvent.click(within(panel).getByRole("button", { name: "Larger padding" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = api.edit.mock.calls[0]![0] as EditRequest;
    expect(req.prompt).toContain("- padding: var(--space-3) (token --space-3)");
    expect(req.prompt).not.toContain("@media");
  });

  it("is hidden on Desktop", async () => {
    const { api, panel } = await setup(mockApi(), "desktop");
    await waitFor(() => expect(api.getBreakpoints).toHaveBeenCalled());
    expect(within(panel).queryByTestId("breakpoint-scope")).toBeNull();
  });
});
