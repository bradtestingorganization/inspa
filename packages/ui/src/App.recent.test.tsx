import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditRequest, EditResult, InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";
import { openPanel } from "./test/panels.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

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

async function setup(api = mockApi()) {
  render(<App api={api} search="" />);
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

const SRC2 = "src/billing/InvoicesPage.tsx:50:9";

describe("Recent tokens (#392)", () => {
  it("an applied token shows in Recent; its chip sets it on another element, applied as one code edit", async () => {
    const { api, panel } = await setup();
    // Nothing applied yet: no Recent row.
    expect(within(panel).queryByTestId("recent-tokens")).toBeNull();
    fireEvent.click(within(panel).getByTestId("colour-colour"));
    fireEvent.click(within(panel).getByRole("button", { name: "Colour --color-accent" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("status").getAttribute("data-state")).toBe("done"));

    // The row lists it, with a colour swatch.
    const row = await within(panel).findByTestId("recent-tokens");
    const chip = within(row).getByRole("button", { name: "Colour --color-accent" });
    expect(chip.querySelector(".ip-insp-recent-swatch")).not.toBeNull();
    // Already on this element (after the hot reload): disabled with the reason.
    post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: SRC, style: { ...COMPUTED, color: "rgb(43, 89, 255)" } });
    await waitFor(() => expect((chip as HTMLButtonElement).disabled).toBe(true));
    expect(chip.getAttribute("title")).toBe("Colour already uses --color-accent");

    // Another element: one click sets the token on the same property, Apply makes one edit.
    post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: SRC2, style: { ...COMPUTED, color: "rgb(0, 0, 0)" } });
    post(selectMsg({ src: SRC2, source: { file: "src/billing/InvoicesPage.tsx", line: 50, column: 9 }, label: "<InvoicesPage> src/billing/InvoicesPage.tsx:50", text: "Total" }));
    await waitFor(() => expect(within(panel).getByTestId("inspector-target").textContent).toContain("50"));
    const chip2 = within(within(panel).getByTestId("recent-tokens")).getByRole("button", { name: "Colour --color-accent" }) as HTMLButtonElement;
    await waitFor(() => expect(chip2.disabled).toBe(false));
    fireEvent.click(chip2);
    expect((within(panel).getByLabelText("Colour") as HTMLInputElement).value).toBe("var(--color-accent)");
    expect(api.edit).toHaveBeenCalledTimes(1); // the chip itself calls nothing
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(2));
    const req = api.edit.mock.calls[1]![0] as EditRequest;
    expect(req.selection.src).toBe(SRC2);
    expect(req.prompt).toContain("- color: var(--color-accent) (token --color-accent)");
  });

  it("keeps the first token of a fresh session, whose id appears only after the first edit", async () => {
    let session: { id: string; name: string; cur: number; steps: { n: number; kind: string; at: string }[] } | null = null;
    const api = {
      ...mockApi(async () => {
        session = { id: "design-session-1", name: "Design session", cur: 0, steps: [{ n: 0, kind: "prompt", at: "2026-11-07T10:00:00Z" }] };
        return { ok: true, files: ["src/billing/InvoicesPage.tsx"] };
      }),
      getSession: vi.fn(async () => structuredClone(session)),
    } as InspaApi & { edit: ReturnType<typeof vi.fn>; getSession: ReturnType<typeof vi.fn> };
    const { panel } = await setup(api);
    expect(within(panel).queryByTestId("recent-tokens")).toBeNull();
    fireEvent.click(within(panel).getByTestId("colour-colour"));
    fireEvent.click(within(panel).getByRole("button", { name: "Colour --color-accent" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    // The session now exists: the row shows the first token anyway.
    await waitFor(() => expect(api.getSession.mock.calls.length).toBeGreaterThan(1));
    const row = await within(panel).findByTestId("recent-tokens");
    within(row).getByRole("button", { name: "Colour --color-accent" });

    // A second apply in the now-named session keeps the first token too.
    fireEvent.click(within(panel).getByRole("button", { name: "Larger padding" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(within(within(panel).getByTestId("recent-tokens")).getAllByRole("button")).toHaveLength(2));
    expect(within(within(panel).getByTestId("recent-tokens")).getByRole("button", { name: "Colour --color-accent" })).toBeTruthy();
    expect(localStorage.getItem("inspa:recent-tokens:local")).toBeNull();
    expect(JSON.parse(localStorage.getItem("inspa:recent-tokens:design-session-1")!)).toHaveLength(2);
  });

  it("survives a UI reload (stored per session)", async () => {
    localStorage.setItem("inspa:recent-tokens:local", JSON.stringify([{ token: "--space-4", prop: "padding" }]));
    const { panel } = await setup();
    const row = within(panel).getByTestId("recent-tokens");
    const chip = within(row).getByRole("button", { name: "Padding --space-4" }) as HTMLButtonElement;
    expect(chip.textContent).toContain("16px");
    expect(chip.disabled).toBe(false);
  });
});
