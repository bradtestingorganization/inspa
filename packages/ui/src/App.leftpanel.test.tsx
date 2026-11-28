import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App } from "./App.js";
import { type LayerNode, PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const APP = "http://localhost:5173";
const SRC = "src/billing/InvoicesPage.tsx:33:13";

function selectMsg(): SelectMessage {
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
  };
}

function post(data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
  });
}

/**
 * A layer tree whose root counts how often its children are read. With no layer selected, only the Layers tab's
 * render reads them (it flattens the tree into rows on each render), so the count is how often the left panel's
 * content rendered.
 */
function countedTree() {
  const reads = { n: 0 };
  const leaf: LayerNode = { id: "n1", kind: "element", label: "button", component: "InvoicesPage", tag: "button", src: SRC, children: [] };
  const kids = [leaf];
  const root = { id: "n0", kind: "component", label: "InvoicesPage", component: "InvoicesPage", tag: "main", src: "src/billing/InvoicesPage.tsx:19:5" } as LayerNode;
  Object.defineProperty(root, "children", {
    enumerable: true,
    get: () => {
      reads.n += 1;
      return kids;
    },
  });
  return { reads, msg: { type: "inspa:tree", version: PROTOCOL_VERSION, nodes: [root], selected: null } };
}

describe("The left panel while you write in the composer", () => {
  it("does not render again for each key, nor when you leave the field", async () => {
    const api: InspaApi = { getConfig: vi.fn(async () => ({ appUrl: APP })), edit: vi.fn(async () => ({ ok: true, files: [] })) };
    render(<App api={api} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    post(selectMsg());
    const tree = countedTree();
    post(tree.msg);
    expect(await screen.findByRole("treeitem", { name: /InvoicesPage/ })).toBeTruthy();
    // Let what the selection starts (loads, timers) settle, so only the typing is counted.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 100));
    });
    const input = screen.getByLabelText("Describe the change") as HTMLInputElement;
    expect(input.disabled).toBe(false);

    const before = tree.reads.n;
    act(() => input.focus());
    const text = "make it bigger";
    for (let i = 1; i <= text.length; i++) fireEvent.change(input, { target: { value: text.slice(0, i) } });
    fireEvent.keyDown(input, { key: "Escape" });
    act(() => input.blur());
    // Before: the whole left panel rendered again for every key (14 renders here). Now none.
    expect(tree.reads.n - before).toBe(0);

    // It stays mounted, and its handlers still reach App's latest state: the tabs switch, and back.
    fireEvent.click(screen.getByRole("tab", { name: "System" }));
    expect(screen.queryByRole("treeitem", { name: /InvoicesPage/ })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Layers" }));
    expect(screen.getByRole("treeitem", { name: /InvoicesPage/ })).toBeTruthy();
  });
});
