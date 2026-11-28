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

/**
 * Wait until the tokens have loaded: the "Larger padding" step button shows. Poll with a plain selector, then check
 * the button once by role. `findByRole` re-ran the role query (every button's accessible name) on each DOM mutation
 * while the app rendered, which was a third of this file's CPU (#549).
 */
async function tokensLoaded(panel: HTMLElement) {
  await waitFor(() => expect(panel.querySelector('button[aria-label="Larger padding"]')).not.toBeNull());
  within(panel).getByRole("button", { name: "Larger padding" });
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
  await tokensLoaded(panel);
  const sent = () => spy.mock.calls.map((c) => c[0] as { type: string });
  return { api, spy, panel, sent, field: (label: string) => within(panel).getByLabelText(label) as HTMLInputElement };
}

describe("style inspector (#189)", () => {
  it("asks for a selection when nothing is selected", async () => {
    render(<App api={mockApi()} search="" />);
    await screen.findByTitle("Your app");
    openPanel("Inspector");
    // #146: Nothing selected, the hint, and what the project is.
    const panel = screen.getByRole("complementary", { name: "Inspector" });
    expect(panel.textContent).toContain("Nothing selected");
    expect(panel.textContent).toContain("Click anything in your app to see its styles");
  });

  it("renders the computed values, with the matching token", async () => {
    const { field, panel } = await setup();
    expect(field("Padding").value).toBe("8px");
    expect(field("Radius").value).toBe("4px");
    expect(field("Background").value).toBe("rgb(43, 89, 255)");
    expect(within(panel).getByTestId("token-padding").textContent).toBe("--space-2");
    expect(within(panel).getByTestId("token-background-color").textContent).toBe("--color-accent");
    // Flex controls only for flex containers.
    expect(within(panel).queryByLabelText("Direction")).toBeNull();
  });

  const previewMsg = (changes: unknown[]) => ({
    type: "inspa:style-preview",
    version: PROTOCOL_VERSION,
    src: SRC,
    component: "InvoicesPage",
    tag: "button",
    changes,
  });

  it("steps through spacing tokens, previews each change live, and lists it in the shared pending changes", async () => {
    const { panel, field, spy } = await setup();
    fireEvent.click(within(panel).getByRole("button", { name: "Larger padding" }));
    expect(field("Padding").value).toBe("var(--space-3)");
    expect(spy).toHaveBeenLastCalledWith(previewMsg([{ prop: "padding", value: "var(--space-3)", token: "--space-3" }]), APP);
    fireEvent.click(within(panel).getByRole("button", { name: "Larger padding" }));
    expect(field("Padding").value).toBe("var(--space-4)");
    fireEvent.click(within(panel).getByRole("button", { name: "Smaller padding" }));
    expect(field("Padding").value).toBe("var(--space-3)");
    expect(within(panel).getByTestId("inspector-pending").textContent).toBe("1 change previewing");
    expect(panel.textContent).toContain("was 8px");
    expect(screen.getByTestId("pending-changes").textContent).toContain("padding --space-3");
  });

  it("reverting a field drops it from the pending list and its preview", async () => {
    const { panel, spy } = await setup();
    fireEvent.click(within(panel).getByRole("button", { name: "Larger padding" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Revert padding" }));
    expect(spy).toHaveBeenLastCalledWith(previewMsg([]), APP);
    expect(screen.queryByTestId("pending-changes")).toBeNull();
  });

  it("marks a typed raw value off-system and offers the nearest token", async () => {
    const { panel, field } = await setup();
    fireEvent.change(field("Radius"), { target: { value: "7px" } });
    const note = within(panel).getByTestId("off-border-radius");
    expect(note.textContent).toContain("off-system");
    expect(screen.getByTestId("pending-changes").textContent).toContain("border-radius 7px (off-system)");
    fireEvent.click(within(note).getByRole("button", { name: "use --radius-md" }));
    expect(field("Radius").value).toBe("var(--radius-md)");
    expect(within(panel).queryByTestId("off-border-radius")).toBeNull();
  });

  it("colour swatches set a colour token", async () => {
    const { panel, field } = await setup();
    fireEvent.click(within(panel).getByTestId("colour-colour"));
    fireEvent.click(within(panel).getByRole("button", { name: "Colour --color-accent" }));
    expect(field("Colour").value).toBe("var(--color-accent)");
  });

  it("Discard drops the changes and asks the overlay to drop every preview", async () => {
    const { panel, spy, field } = await setup();
    fireEvent.click(within(panel).getByRole("button", { name: "Larger padding" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Discard" }));
    expect(spy).toHaveBeenCalledWith({ type: "inspa:discard-preview", version: PROTOCOL_VERSION }, APP);
    expect(field("Padding").value).toBe("8px");
    expect(screen.queryByTestId("pending-changes")).toBeNull();
  });

  it("a design-mode drag of the same property takes over: the inspector stops previewing it", async () => {
    const { panel, spy } = await setup();
    fireEvent.click(within(panel).getByRole("button", { name: "Larger padding" }));
    spy.mockClear();
    post({ ...previewMsg([{ prop: "padding-left", value: "var(--space-4)", token: "--space-4" }]) });
    expect(spy).toHaveBeenLastCalledWith(previewMsg([]), APP);
    expect(screen.getByTestId("pending-changes").textContent).toContain("padding-left --space-4");
  });

  it("Apply sends the shared structured instruction through the edit job", async () => {
    const { api, panel, spy } = await setup();
    fireEvent.click(within(panel).getByRole("button", { name: "Larger padding" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Larger radius" }));
    spy.mockClear();
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(screen.getByRole("status").getAttribute("data-state")).toBe("done"));
    expect(api.edit).toHaveBeenCalledTimes(1);
    const req = api.edit.mock.calls[0]![0] as EditRequest;
    expect(req.selection.src).toBe(SRC);
    expect(req.prompt).toContain("<InvoicesPage> at src/billing/InvoicesPage.tsx:33:");
    expect(req.prompt).toContain("- padding: var(--space-3) (token --space-3)");
    expect(req.prompt).toContain("- border-radius: var(--radius-md) (token --radius-md)");
    expect(spy).toHaveBeenCalledWith({ type: "inspa:discard-preview", version: PROTOCOL_VERSION }, APP);
    expect(within(panel).getByTestId("inspector-pending").textContent).toBe("No changes");
  });

  it("box-model diagram (#311): a token on one side becomes the padding change Apply sends", async () => {
    const { api, panel, field, spy } = await setup();
    const box = within(panel).getByTestId("box-model");
    expect(within(box).getByRole("button", { name: /^Padding left\b/ }).textContent).toBe("space-2");
    fireEvent.click(within(box).getByRole("button", { name: /^Padding left\b/ }));
    fireEvent.click(within(box).getByTestId("box-padding-left-token"));
    fireEvent.click(within(box).getByRole("button", { name: "--space-4" }));
    expect(field("Padding").value).toBe("8px 8px 8px var(--space-4)");
    expect(spy).toHaveBeenLastCalledWith(previewMsg([{ prop: "padding", value: "8px 8px 8px var(--space-4)" }]), APP);
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(screen.getByRole("status").getAttribute("data-state")).toBe("done"));
    const req = api.edit.mock.calls[0]![0] as EditRequest;
    expect(req.prompt).toContain("- padding: 8px 8px 8px var(--space-4)");
  });

  it("Apply with 'the component' chosen edits the shared component's definition", async () => {
    const api = mockApi();
    api.usages = vi.fn(async () => 4);
    render(<App api={api} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    openPanel("Inspector");
    const def = "src/components/Button.tsx:10:10";
    post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: def, style: COMPUTED });
    post(selectMsg({ src: def, usage: SRC, component: "Button", label: "<Button> src/components/Button.tsx:10" }));
    const panel = screen.getByRole("complementary", { name: "Inspector" });
    await tokensLoaded(panel);
    await waitFor(() => expect(screen.getByTestId("scope-choice").textContent).toContain("4 uses"));
    fireEvent.click(screen.getByRole("radio", { name: /<Button> component/ }));
    fireEvent.click(within(panel).getByRole("button", { name: "Larger padding" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = api.edit.mock.calls[0]![0] as EditRequest;
    expect(req.selection).toMatchObject({ src: def, scope: "component", uses: 4 });
    expect(req.prompt).toContain("<Button> at src/components/Button.tsx:10 (the <Button> component itself, all 4 uses):");
  });

  it("a failed Apply keeps the changes and previews them again to retry", async () => {
    const api = mockApi(async () => {
      throw new Error("agent failed");
    });
    const { panel, sent } = await setup(api);
    fireEvent.click(within(panel).getByRole("button", { name: "Larger padding" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(screen.getByRole("status").getAttribute("data-state")).toBe("error"));
    // The changes come back a tick after the error shows (runEdit resolves, then they are restored),
    // so wait for the retry preview instead of reading whatever message happened to be last (#365).
    // Only messages after Apply's discard count: the first preview must not satisfy this.
    const afterDiscard = () => {
      const all = sent();
      const i = all.map((m) => m.type).lastIndexOf("inspa:discard-preview");
      expect(i).toBeGreaterThanOrEqual(0);
      return all.slice(i + 1).filter((m) => m.type === "inspa:style-preview");
    };
    await waitFor(() => {
      expect(within(panel).getByTestId("inspector-pending").textContent).toBe("1 change previewing");
      expect(afterDiscard().at(-1)).toEqual(previewMsg([{ prop: "padding", value: "var(--space-3)", token: "--space-3" }]));
    });
  });

  it("'3 options' seeds the prompt with the inspector's values", async () => {
    const { panel } = await setup();
    fireEvent.click(within(panel).getByRole("button", { name: "Larger padding" }));
    fireEvent.click(within(panel).getByRole("button", { name: "3 options" }));
    expect((screen.getByLabelText("Describe the change") as HTMLInputElement).value).toBe(
      "Start from padding: var(--space-3) and give me 3 options",
    );
    expect(screen.getByRole("button", { name: "Create 3" })).toBeTruthy();
  });
});

describe("states preview (#265)", () => {
  const force = (state: string | null) => ({ type: "inspa:force-state", version: PROTOCOL_VERSION, state });
  const HOVER = { ...COMPUTED, "background-color": "rgb(31, 71, 224)" };
  const RULES = [{ selector: ".btn--primary:hover", file: "src/components/Button.css" }];

  it("forces a state, shows that state's styles, and edits them as state-specific changes", async () => {
    const { api, panel, spy, field } = await setup();
    const states = within(panel).getByRole("group", { name: "State" });
    expect(within(states).getByRole("button", { name: "Disabled" })).toBeTruthy(); // a <button> can be disabled
    fireEvent.click(within(states).getByRole("button", { name: "Hover" }));
    expect(spy).toHaveBeenLastCalledWith(force("hover"), APP);
    expect(within(states).getByRole("button", { name: "Hover" }).getAttribute("aria-pressed")).toBe("true");
    post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: SRC, style: HOVER, state: "hover", rules: RULES });
    expect(field("Background").value).toBe("rgb(31, 71, 224)");
    expect(within(panel).getByTestId("inspector-state").textContent).toContain(".btn--primary:hover in src/components/Button.css");

    fireEvent.click(within(panel).getByTestId("colour-background"));
    fireEvent.click(within(panel).getByRole("button", { name: "Background --color-accent" }));
    expect(field("Background").value).toBe("var(--color-accent)");
    expect(spy).toHaveBeenLastCalledWith(
      {
        type: "inspa:style-preview",
        version: PROTOCOL_VERSION,
        src: SRC,
        component: "InvoicesPage",
        tag: "button",
        changes: [{ prop: "background-color", value: "var(--color-accent)", token: "--color-accent", state: "hover" }],
      },
      APP,
    );
    expect(screen.getByTestId("pending-changes").textContent).toContain(":hover background-color --color-accent");

    // Back to Default: the resting background is untouched by the hover change.
    fireEvent.click(within(states).getByRole("button", { name: "Default" }));
    expect(spy).toHaveBeenLastCalledWith(force(null), APP);
    post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: SRC, style: COMPUTED });
    expect(field("Background").value).toBe("rgb(43, 89, 255)");
    expect(within(panel).queryByTestId("inspector-state")).toBeNull();

    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = api.edit.mock.calls[0]![0] as EditRequest;
    expect(req.prompt).toContain("- :hover background-color: var(--color-accent) (token --color-accent)");
    expect(req.prompt).toContain("- :hover rule: .btn--primary:hover in src/components/Button.css");
  });

  it("selecting another element clears the forced state", async () => {
    const { panel, spy } = await setup();
    fireEvent.click(within(within(panel).getByRole("group", { name: "State" })).getByRole("button", { name: "Hover" }));
    post(selectMsg({ src: "src/App.tsx:3:5", tag: "div", component: "App" }));
    expect(spy).toHaveBeenLastCalledWith(force(null), APP);
    const states = within(panel).getByRole("group", { name: "State" });
    expect(within(states).getByRole("button", { name: "Default" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(states).queryByRole("button", { name: "Disabled" })).toBeNull(); // a <div> can't be disabled
  });

  it("offers ARIA/form states only when the overlay says the element takes them, and lists rules inside (#368)", async () => {
    const { panel, spy } = await setup();
    const states = within(panel).getByRole("group", { name: "State" });
    expect(within(states).queryByRole("button", { name: "Expanded" })).toBeNull();
    expect(within(states).queryByRole("button", { name: "Checked" })).toBeNull();
    post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: SRC, style: COMPUTED, states: ["expanded"] });
    fireEvent.click(within(states).getByRole("button", { name: "Expanded" }));
    expect(spy).toHaveBeenLastCalledWith(force("expanded"), APP);
    expect(within(states).queryByRole("button", { name: "Checked" })).toBeNull();
    post({
      type: "inspa:computed-style",
      version: PROTOCOL_VERSION,
      src: SRC,
      style: COMPUTED,
      state: "expanded",
      rules: [
        { selector: '.btn[aria-expanded="true"]', file: "src/components/Button.css" },
        { selector: '.btn[aria-expanded="true"] .icon', file: "src/components/Button.css", inside: true },
      ],
      states: ["expanded"],
    });
    const note = within(panel).getByTestId("inspector-state").textContent;
    expect(note).toContain('Editing [aria-expanded="true"]');
    expect(note).toContain('styled by .btn[aria-expanded="true"] in src/components/Button.css');
    expect(within(panel).getByTestId("inspector-state-inside").textContent).toContain('.btn[aria-expanded="true"] .icon');
  });
});

describe("Hug / Fill / Fixed sizing (#422)", () => {
  const previewMsg = (changes: unknown[]) => ({ type: "inspa:style-preview", version: PROTOCOL_VERSION, src: SRC, component: "InvoicesPage", tag: "button", changes });
  const sizing = (panel: HTMLElement, axis: string) => within(within(panel).getByTestId(`sizing-${axis}`).parentElement!.parentElement!);

  it("shows the mode per axis, the value field only for Fixed", async () => {
    const { panel, field } = await setup();
    const w = sizing(panel, "width");
    expect(w.getByRole("button", { name: "Fixed" }).getAttribute("aria-pressed")).toBe("true");
    expect(field("Width").value).toBe("120px");
    fireEvent.click(w.getByRole("button", { name: "Hug" }));
    expect(w.getByRole("button", { name: "Hug" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(panel).queryByLabelText("Width")).toBeNull();
    expect(within(panel).getByTestId("sizing-css-width").textContent).toBe("width: fit-content");
    // Back to Fixed: the code's own width, so nothing pending.
    fireEvent.click(w.getByRole("button", { name: "Fixed" }));
    expect(within(panel).queryByTestId("sizing-css-width")).toBeNull();
    expect(field("Width").value).toBe("120px");
  });

  it("Fill in a flex row writes flex + min-width, and Apply sends it as one edit", async () => {
    const { api, panel, spy } = await setup();
    post({
      type: "inspa:computed-style",
      version: PROTOCOL_VERSION,
      src: SRC,
      style: { ...COMPUTED, "parent-display": "flex", "parent-flex-direction": "row", "flex-grow": "0", flex: "0 1 auto" },
    });
    fireEvent.click(sizing(panel, "width").getByRole("button", { name: "Fill" }));
    expect(within(panel).getByTestId("sizing-css-width").textContent).toBe("flex: 1 1 0; min-width: 0");
    expect(spy).toHaveBeenLastCalledWith(previewMsg([{ prop: "flex", value: "1 1 0" }, { prop: "min-width", value: "0" }]), APP);
    // Switching to Hug drops the stale flex.
    fireEvent.click(sizing(panel, "width").getByRole("button", { name: "Hug" }));
    expect(within(panel).getByTestId("sizing-css-width").textContent).toBe("width: fit-content");
    fireEvent.click(sizing(panel, "width").getByRole("button", { name: "Fill" }));
    // Cross axis: stretch.
    fireEvent.click(sizing(panel, "height").getByRole("button", { name: "Fill" }));
    expect(within(panel).getByTestId("sizing-css-height").textContent).toBe("height: auto; align-self: stretch");
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(screen.getByRole("status").getAttribute("data-state")).toBe("done"));
    expect(api.edit).toHaveBeenCalledTimes(1);
    const req = api.edit.mock.calls[0]![0] as EditRequest;
    expect(req.prompt).toContain("- flex: 1 1 0");
    expect(req.prompt).toContain("- min-width: 0");
    expect(req.prompt).toContain("- align-self: stretch");
  });

  it("Fill in a block parent is width: 100%; revert drops it", async () => {
    const { panel, spy } = await setup();
    fireEvent.click(sizing(panel, "width").getByRole("button", { name: "Fill" }));
    expect(spy).toHaveBeenLastCalledWith(previewMsg([{ prop: "width", value: "100%" }]), APP);
    fireEvent.click(within(panel).getByRole("button", { name: "Revert width sizing" }));
    expect(spy).toHaveBeenLastCalledWith(previewMsg([]), APP);
  });

  it("detects an element that already fills its flex row", async () => {
    const { panel } = await setup();
    post({
      type: "inspa:computed-style",
      version: PROTOCOL_VERSION,
      src: SRC,
      style: { ...COMPUTED, "parent-display": "flex", "parent-flex-direction": "row", "flex-grow": "1" },
    });
    expect(sizing(panel, "width").getByRole("button", { name: "Fill" }).getAttribute("aria-pressed")).toBe("true");
  });
});
