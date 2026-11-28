/** Inspector appearance controls (#404): text Align, Opacity, Overflow and Hide. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditRequest, InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";
import { openPanel } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const SRC = "src/billing/InvoicesPage.tsx:20:7";
const OTHER = "src/billing/InvoicesPage.tsx:21:7";

const BASE_TOKENS = [
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
  { name: "--space-3", value: "12px", file: "src/tokens.css" },
];
const OPACITY_TOKENS = [
  { name: "--opacity-muted", value: "0.6", file: "src/tokens.css" },
  { name: "--opacity-subtle", value: "0.8", file: "src/tokens.css" },
];

const COMPUTED = {
  padding: "8px",
  margin: "0px",
  display: "block",
  "font-size": "24px",
  "text-align": "start",
  color: "rgb(14, 15, 18)",
  opacity: "1",
  overflow: "visible",
};

function selectMsg(src = SRC, text = "Invoices", nodeId = "n1"): SelectMessage {
  const line = Number(src.split(":")[1]);
  return {
    type: "inspa:select",
    version: PROTOCOL_VERSION,
    src,
    source: { file: "src/billing/InvoicesPage.tsx", line, column: 7 },
    component: "InvoicesPage",
    tag: "h1",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: `<InvoicesPage> src/billing/InvoicesPage.tsx:${line}`,
    text,
    nodeId,
  };
}

function post(data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
  });
}

const computedMsg = (style: Record<string, string>, src = SRC) => ({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src, style });

const TREE = {
  type: "inspa:tree",
  version: PROTOCOL_VERSION,
  nodes: [
    {
      id: "n0",
      kind: "component",
      label: "InvoicesPage",
      component: "InvoicesPage",
      tag: "main",
      src: "src/billing/InvoicesPage.tsx:19:5",
      children: [
        { id: "n1", kind: "element", label: 'h1 "Invoices"', component: "InvoicesPage", tag: "h1", src: SRC, children: [] },
        { id: "n2", kind: "element", label: 'p "Due"', component: "InvoicesPage", tag: "p", src: OTHER, children: [] },
      ],
    },
  ],
  selected: "n1",
};

function mockApi(tokens = BASE_TOKENS) {
  return {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    getTokens: vi.fn(async () => ({ files: ["src/tokens.css"], tokens })),
    edit: vi.fn(async () => ({ ok: true, files: ["src/billing/InvoicesPage.tsx"] })),
    undo: vi.fn(async () => ({ files: ["src/billing/InvoicesPage.tsx"] })),
  } satisfies InspaApi;
}

async function setup(api = mockApi()) {
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  const frame = screen.getByTitle("Your app") as HTMLIFrameElement;
  const spy = vi.spyOn(frame.contentWindow!, "postMessage");
  post(TREE);
  openPanel("Inspector");
  post(computedMsg(COMPUTED));
  post(selectMsg());
  const panel = screen.getByRole("complementary", { name: "Inspector" });
  await within(panel).findByRole("button", { name: "Larger padding" }); // tokens loaded
  const previews = () =>
    spy.mock.calls.map((c) => c[0] as { type: string; src?: string; changes?: unknown[] }).filter((m) => m.type === "inspa:style-preview");
  return { api, panel, previews };
}

const layerRow = (name: string) => screen.getByRole("treeitem", { name: (n) => n === name || n === `${name} hidden` }); // hidden rows say so (#1004)

describe("Inspector appearance controls (#404)", () => {
  it("Align centres a heading through the shared Apply", async () => {
    const { api, panel, previews } = await setup();
    const align = within(panel).getByRole("group", { name: "Align" });
    expect(within(align).getAllByRole("button").map((b) => b.textContent)).toEqual(["Left", "Center", "Right", "Justify"]);
    fireEvent.click(within(align).getByRole("button", { name: "Center" }));
    expect(within(align).getByRole("button", { name: "Center" }).getAttribute("aria-pressed")).toBe("true");
    expect(previews().at(-1)?.changes).toEqual([{ prop: "text-align", value: "center" }]);
    expect(screen.getByTestId("pending-changes").textContent).toContain("text-align center");
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = (api.edit.mock.calls as unknown as Array<[EditRequest]>)[0]![0];
    expect(req.prompt).toContain("- text-align: center");
    expect(req.prompt).not.toContain("off-system");
  });

  it("Opacity steps 5% at a time, marked off-system, when the repo has no opacity tokens", async () => {
    const { panel } = await setup();
    const opacity = within(panel).getByLabelText("Opacity") as HTMLInputElement;
    expect(opacity.value).toBe("1");
    fireEvent.click(within(panel).getByRole("button", { name: "Smaller opacity" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Smaller opacity" }));
    expect(opacity.value).toBe("0.9");
    expect(within(panel).getByTestId("opacity-percent").textContent).toBe("90%");
    expect(within(panel).getByTestId("off-opacity").textContent).toContain("off-system");
    expect(screen.getByTestId("pending-changes").textContent).toContain("opacity 0.9 (off-system)");
  });

  it("Opacity steps through the repo's opacity tokens when it has them", async () => {
    const { api, panel } = await setup(mockApi([...BASE_TOKENS, ...OPACITY_TOKENS]));
    fireEvent.click(within(panel).getByRole("button", { name: "Smaller opacity" }));
    expect((within(panel).getByLabelText("Opacity") as HTMLInputElement).value).toBe("var(--opacity-subtle)");
    fireEvent.click(within(panel).getByRole("button", { name: "Smaller opacity" }));
    expect((within(panel).getByLabelText("Opacity") as HTMLInputElement).value).toBe("var(--opacity-muted)");
    expect(within(panel).queryByTestId("off-opacity")).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    expect((api.edit.mock.calls as unknown as Array<[EditRequest]>)[0]![0].prompt).toContain("- opacity: var(--opacity-muted) (token --opacity-muted)");
  });

  it("Overflow is a Layout choice of visible / hidden / auto / scroll", async () => {
    const { panel, previews } = await setup();
    // An Ink menu-select (no native <select>): the chevron opens the choices.
    const overflow = within(panel).getByTestId("enum-overflow");
    expect(overflow.tagName).toBe("BUTTON");
    fireEvent.click(overflow);
    const menu = within(panel).getByRole("group", { name: /^Overflow menu/ });
    expect(within(menu).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["visible", "hidden", "auto", "scroll"]);
    fireEvent.click(within(menu).getByRole("button", { name: "hidden" }));
    expect(previews().at(-1)?.changes).toEqual([{ prop: "overflow", value: "hidden" }]);
  });

  it("Hide previews display: none, Layers marks the row, and the element stays selectable to show it again", async () => {
    const { panel, previews } = await setup();
    const hide = within(panel).getByRole("button", { name: /^Hide\b/ });
    expect(hide.getAttribute("aria-pressed")).toBe("false");
    expect(within(panel).getByRole("button", { name: "Hide Visible" })).toBe(hide); // label + visible state (#1004)
    expect(layerRow('h1 "Invoices"').getAttribute("data-hidden")).toBeNull();
    fireEvent.click(hide);
    expect(previews().at(-1)?.changes).toEqual([{ prop: "display", value: "none" }]);
    expect(within(panel).getByRole("button", { name: /^Hide\b/ }).getAttribute("aria-pressed")).toBe("true");
    expect(layerRow('h1 "Invoices"').getAttribute("data-hidden")).toBe("true");
    expect(within(layerRow('h1 "Invoices"')).getByTestId("layer-hidden").textContent).toBe("hidden");
    expect(layerRow('p "Due"').getAttribute("data-hidden")).toBeNull();
    // The overlay answers with the hidden element's computed style; it stays selected.
    post(computedMsg({ ...COMPUTED, display: "none" }));
    expect(within(panel).getByTestId("inspector-target").textContent).toContain("InvoicesPage");
    // Show it again: the pending hide is dropped.
    fireEvent.click(within(panel).getByRole("button", { name: /^Hide\b/ }));
    expect(previews().at(-1)?.changes).toEqual([]);
    post(computedMsg(COMPUTED));
    expect(layerRow('h1 "Invoices"').getAttribute("data-hidden")).toBeNull();
  });

  it("an element hidden in code is marked from the tree; selecting it from Layers and turning Hide off writes display: revert", async () => {
    const { api, panel, previews } = await setup();
    // Select the other element, which the code hides.
    post({ ...TREE, nodes: [{ ...TREE.nodes[0]!, children: [TREE.nodes[0]!.children[0]!, { ...TREE.nodes[0]!.children[1]!, hidden: true }] }] });
    expect(layerRow('p "Due"').getAttribute("data-hidden")).toBe("true");
    fireEvent.click(layerRow('p "Due"'));
    post(computedMsg({ ...COMPUTED, display: "none" }, OTHER));
    post(selectMsg(OTHER, "Due", "n2"));
    const hide = within(panel).getByRole("button", { name: /^Hide\b/ });
    expect(hide.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(hide);
    expect(previews().at(-1)).toMatchObject({ src: OTHER, changes: [{ prop: "display", value: "revert" }] });
    expect(layerRow('p "Due"').getAttribute("data-hidden")).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    expect((api.edit.mock.calls as unknown as Array<[EditRequest]>)[0]![0].prompt).toContain("- display: revert");
  });

  it("Hide → Apply → Undo goes through the edit job and the top bar's Undo", async () => {
    const { api, panel } = await setup();
    fireEvent.click(within(panel).getByRole("button", { name: /^Hide\b/ }));
    await act(async () => {
      fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    });
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    expect((api.edit.mock.calls as unknown as Array<[EditRequest]>)[0]![0].prompt).toContain("- display: none");
    const undo = await waitFor(() => {
      const b = screen.getByRole("button", { name: /^undo/i }) as HTMLButtonElement;
      expect(b.disabled).toBe(false);
      return b;
    });
    await act(async () => {
      fireEvent.click(undo);
    });
    expect(api.undo).toHaveBeenCalledTimes(1);
  });

  it("multi-select: Align and Hide apply to every selected element", async () => {
    const { api, panel, previews } = await setup();
    post(computedMsg(COMPUTED, OTHER));
    const a = selectMsg(SRC, "Invoices", "n1");
    const b = selectMsg(OTHER, "Due", "n2");
    const { type: _t, version: _v, ...ai } = a;
    const { type: _t2, version: _v2, ...bi } = b;
    post({ ...b, multi: [ai, bi] });
    expect(within(panel).getByTestId("inspector-target").textContent).toBe("2 elements");
    fireEvent.click(within(within(panel).getByRole("group", { name: "Align" })).getByRole("button", { name: "Right" }));
    fireEvent.click(within(panel).getByRole("button", { name: /^Hide\b/ }));
    const last = new Map(previews().map((m) => [m.src, m.changes]));
    for (const src of [SRC, OTHER]) {
      expect(last.get(src)).toEqual([
        { prop: "text-align", value: "right" },
        { prop: "display", value: "none" },
      ]);
    }
    expect(layerRow('h1 "Invoices"').getAttribute("data-hidden")).toBe("true");
    expect(layerRow('p "Due"').getAttribute("data-hidden")).toBe("true");
    fireEvent.click(within(panel).getByRole("button", { name: "Apply styles" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const prompt = (api.edit.mock.calls as unknown as Array<[EditRequest]>)[0]![0].prompt;
    expect(prompt.match(/- text-align: right/g)).toHaveLength(2);
    expect(prompt.match(/- display: none/g)).toHaveLength(2);
  });

  it("copy / paste style carries Align, Opacity and Overflow", async () => {
    const { panel, previews } = await setup();
    post(computedMsg({ ...COMPUTED, "text-align": "center", overflow: "hidden", opacity: "0.5" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Copy style" }));
    await within(panel).findByTestId("clip-chip");
    post(computedMsg(COMPUTED, OTHER));
    post(selectMsg(OTHER, "Due", "n2"));
    await act(async () => {});
    fireEvent.click(within(panel).getByRole("button", { name: "Paste style" }));
    const list = await within(panel).findByTestId("paste-checklist");
    expect(list.querySelector('[data-prop="text-align"]')?.textContent).toContain("center");
    expect(list.querySelector('[data-prop="overflow"]')?.textContent).toContain("hidden");
    expect(list.querySelector('[data-prop="opacity"]')?.textContent).toContain("0.5");
    expect(list.querySelector('[data-prop="display"]')).toBeNull();
    // The paste preview is posted from an effect; under a loaded test run it can land a tick after the checklist renders.
    await waitFor(() => {
      const changes = previews().filter((m) => m.src === OTHER).at(-1)?.changes ?? [];
      expect(changes).toEqual(expect.arrayContaining([{ prop: "text-align", value: "center" }, { prop: "overflow", value: "hidden" }]));
    });
  });
});
