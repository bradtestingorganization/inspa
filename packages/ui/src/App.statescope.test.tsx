import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditRequest, EditResult, InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";
import { openPanel } from "./test/panels.js";

afterEach(() => {
  cleanup();
  try {
    window.localStorage.clear(); // Recent tokens (#392) would add a second "Background --color-accent"
  } catch {
    // no storage
  }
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

async function setup(api = mockApi(), viewport: "phone" | "desktop" = "desktop") {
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

const FILE = "src/components/Button.css";
const force = (state: string | null) => ({ type: "inspa:force-state", version: PROTOCOL_VERSION, state });
const computedIn = (state: string, extra: Record<string, unknown>) =>
  post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: SRC, style: { ...COMPUTED, "background-color": "rgb(1, 2, 3)" }, state, ...extra });

async function forced(state: "Hover" | "Disabled", extra: Record<string, unknown>) {
  const s = await setup();
  const states = within(s.panel).getByRole("group", { name: "State" });
  fireEvent.click(within(states).getByRole("button", { name: state }));
  expect(s.spy).toHaveBeenLastCalledWith(force(state.toLowerCase()), APP);
  computedIn(state.toLowerCase(), extra);
  const row = await within(s.panel).findByTestId("state-scope");
  const editing = within(row).getByRole("group", { name: "Editing" });
  const apply = async () => {
    fireEvent.click(within(s.panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(s.api.edit).toHaveBeenCalledTimes(1));
    return (s.api.edit.mock.calls[0]![0] as EditRequest).prompt;
  };
  return { ...s, row, editing, apply, note: () => within(s.panel).getByTestId("state-scope-note").textContent ?? "" };
}

describe("state scope (#453)", () => {
  it("defaults to the forced state and writes its existing rule", async () => {
    const { editing, note, panel, apply } = await forced("Hover", { rules: [{ selector: ".btn--secondary:hover", file: FILE }], base: { selector: ".btn--secondary", file: FILE } });
    expect(within(editing).getByRole("button", { name: "Hover" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(editing).getByRole("button", { name: "Rest" }).getAttribute("aria-pressed")).toBe("false");
    expect(note()).toContain(`.btn--secondary:hover in ${FILE}`);
    fireEvent.click(within(panel).getByTestId("colour-background"));
    fireEvent.click(within(panel).getByRole("button", { name: "Background --color-accent" }));
    const prompt = await apply();
    expect(prompt).toContain("- :hover background-color: var(--color-accent) (token --color-accent)");
    expect(prompt).toContain(`- :hover rule: .btn--secondary:hover in ${FILE}`);
  });

  it("adds a missing state rule beside the element's resting class rule", async () => {
    const { note, panel, apply } = await forced("Disabled", { rules: [], base: { selector: ".btn--secondary", file: FILE } });
    expect(note()).toContain(`Adds .btn--secondary:disabled in ${FILE}, next to .btn--secondary`);
    fireEvent.click(within(panel).getByTestId("colour-background"));
    fireEvent.click(within(panel).getByRole("button", { name: "Background --color-accent" }));
    const prompt = await apply();
    expect(prompt).toContain("- :disabled background-color: var(--color-accent) (token --color-accent)");
    expect(prompt).toContain(`- :disabled rule: .btn--secondary:disabled in ${FILE}`);
  });

  it("Rest edits the resting style while the state is forced", async () => {
    const { editing, note, panel, spy, apply, field } = await forced("Hover", { rules: [{ selector: ".btn--secondary:hover", file: FILE }], base: { selector: ".btn--secondary", file: FILE } });
    fireEvent.click(within(editing).getByRole("button", { name: "Rest" }));
    expect(within(editing).getByRole("button", { name: "Rest" }).getAttribute("aria-pressed")).toBe("true");
    expect(note()).toContain("Editing the resting style");
    fireEvent.click(within(panel).getByTestId("colour-background"));
    fireEvent.click(within(panel).getByRole("button", { name: "Background --color-accent" }));
    expect(field("Background").value).toBe("var(--color-accent)");
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "inspa:style-preview", changes: [{ prop: "background-color", value: "var(--color-accent)", token: "--color-accent" }] }),
      APP,
    );
    const prompt = await apply();
    expect(prompt).toContain("\n- background-color: var(--color-accent) (token --color-accent)");
    expect(prompt).not.toContain(":hover");
  });

  it("forcing a state again goes back to editing the state", async () => {
    const { editing, panel } = await forced("Hover", { rules: [], base: { selector: ".btn--secondary", file: FILE } });
    fireEvent.click(within(editing).getByRole("button", { name: "Rest" }));
    const states = within(panel).getByRole("group", { name: "State" });
    fireEvent.click(within(states).getByRole("button", { name: "Disabled" }));
    computedIn("disabled", { rules: [], base: { selector: ".btn--secondary", file: FILE } });
    const row = await within(panel).findByTestId("state-scope");
    expect(within(row).getByRole("button", { name: "Disabled" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("an inline-styled element can't be scoped to a state: says so, and edits the rest", async () => {
    const { editing, note, panel, apply } = await forced("Hover", { rules: [], base: null });
    expect(note()).toContain("Can't scope to a state");
    expect((within(editing).getByRole("button", { name: "Hover" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(editing).getByRole("button", { name: "Rest" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(within(panel).getByTestId("colour-background"));
    fireEvent.click(within(panel).getByRole("button", { name: "Background --color-accent" }));
    const prompt = await apply();
    expect(prompt).toContain("\n- background-color: var(--color-accent) (token --color-accent)");
    expect(prompt).not.toContain(":hover");
  });

  it("is hidden with no state forced", async () => {
    const { panel } = await setup();
    expect(within(panel).queryByTestId("state-scope")).toBeNull();
  });
});
