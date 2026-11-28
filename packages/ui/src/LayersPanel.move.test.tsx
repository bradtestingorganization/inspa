/** Layers reorder (#418): drag a row onto a sibling row, or Alt+Shift+↑/↓, through the canvas drag's move edit (#340). */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type InspaApi } from "./api.js";
import { App } from "./App.js";
import { layerMove, layerSiblings, layerStep } from "./layers.js";
import { LayersPanel } from "./LayersPanel.js";
import { PROTOCOL_VERSION, type LayerNode, type ReorderPreviewMessage } from "./protocol.js";

afterEach(cleanup);

// jsdom has no DragEvent, so fireEvent.dragOver would drop clientY: give it one that keeps the mouse fields.
if (typeof window.DragEvent === "undefined") {
  (window as unknown as { DragEvent: typeof MouseEvent }).DragEvent = class DragEvent extends MouseEvent {};
}

const leaf = (id: string, component: string, src: string, extra: Partial<LayerNode> = {}): LayerNode => ({
  id,
  kind: "component",
  label: component,
  component,
  tag: "div",
  src,
  children: [],
  ...extra,
});

const TREE: LayerNode[] = [
  leaf("p", "InvoicesPage", "src/billing/InvoicesPage.tsx:5:3", {
    children: [
      leaf("a", "Header", "src/billing/Header.tsx:3:5", { usage: "src/billing/InvoicesPage.tsx:10:7" }),
      leaf("b", "Filters", "src/billing/Filters.tsx:3:5", { usage: "src/billing/InvoicesPage.tsx:11:7" }),
      leaf("c", "InvoiceTable", "src/billing/InvoiceTable.tsx:3:5", {
        usage: "src/billing/InvoicesPage.tsx:12:7",
        children: [
          leaf("r1", "Row", "src/billing/Row.tsx:2:3", { usage: "src/billing/InvoiceTable.tsx:20:9" }),
          leaf("r2", "Row", "src/billing/Row.tsx:2:3", { usage: "src/billing/InvoiceTable.tsx:20:9" }),
        ],
      }),
    ],
  }),
];

describe("layers move helpers (#418)", () => {
  it("finds siblings", () => {
    expect(layerSiblings(TREE, "b")?.map((n) => n.id)).toEqual(["a", "b", "c"]);
    expect(layerSiblings(TREE, "p")?.map((n) => n.id)).toEqual(["p"]);
    expect(layerSiblings(TREE, "zz")).toBeNull();
  });

  it("builds the canvas drag's reorder message for a sibling, nothing for a non-sibling or a no-op", () => {
    expect(layerMove(TREE, "c", "a", "before")).toEqual({
      type: "inspa:reorder-preview",
      version: PROTOCOL_VERSION,
      src: "src/billing/InvoiceTable.tsx:3:5",
      usage: "src/billing/InvoicesPage.tsx:12:7",
      component: "InvoiceTable",
      tag: "div",
      beforeSrc: "src/billing/InvoicesPage.tsx:10:7",
      siblingComponent: "Header",
      via: "drag",
    });
    expect(layerMove(TREE, "a", "c", "after")?.afterSrc).toBe("src/billing/InvoicesPage.tsx:12:7");
    expect(layerMove(TREE, "a", "r1", "before")).toBeNull(); // another parent
    expect(layerMove(TREE, "a", "a", "before")).toBeNull();
    expect(layerMove(TREE, "a", "b", "before")).toBeNull(); // already there
    expect(layerMove(TREE, "b", "a", "after")).toBeNull();
    expect(layerMove(TREE, "r2", "r1", "before")?.list).toBe(true); // same source line: a .map item
  });

  it("steps one sibling up or down, nothing at the ends", () => {
    expect(layerStep(TREE, "b", -1)).toMatchObject({ beforeSrc: "src/billing/InvoicesPage.tsx:10:7", via: "key" });
    expect(layerStep(TREE, "b", 1)).toMatchObject({ afterSrc: "src/billing/InvoicesPage.tsx:12:7", via: "key" });
    expect(layerStep(TREE, "a", -1)).toBeNull();
    expect(layerStep(TREE, "c", 1)).toBeNull();
  });
});

function dataTransfer() {
  return { effectAllowed: "", dropEffect: "", setData: vi.fn(), getData: vi.fn() };
}

/** Rows are 20px tall at y = 0 in these tests: clientY 5 is the top half, 15 the bottom half. */
function stubRects() {
  for (const el of screen.getAllByRole("treeitem")) {
    el.getBoundingClientRect = () => ({ top: 0, height: 20, left: 0, width: 100, bottom: 20, right: 100, x: 0, y: 0, toJSON() {} });
  }
}

function drag(from: string, to: string, clientY: number) {
  const dt = dataTransfer();
  const src = screen.getByRole("treeitem", { name: from });
  const dst = screen.getByRole("treeitem", { name: to });
  fireEvent.dragStart(src, { dataTransfer: dt });
  fireEvent.dragOver(dst, { dataTransfer: dt, clientY });
  return { dt, dst, drop: () => (fireEvent.drop(dst, { dataTransfer: dt, clientY }), fireEvent.dragEnd(src, { dataTransfer: dt })) };
}

describe("<LayersPanel> reorder (#418)", () => {
  const setup = (selectedId: string | null = null) => {
    const onMove = vi.fn<(m: ReorderPreviewMessage) => void>();
    const onSelect = vi.fn();
    render(<LayersPanel tree={TREE} selectedId={selectedId} onSelect={onSelect} onHover={() => {}} onMove={onMove} />);
    stubRects();
    return { onMove, onSelect };
  };

  it("dropping on a sibling's top edge moves before it, with a drop indicator, and selects the moved row", () => {
    const { onMove, onSelect } = setup();
    const d = drag("InvoiceTable", "Header", 5);
    expect(d.dst.getAttribute("data-drop")).toBe("before");
    expect(d.dt.dropEffect).toBe("move");
    d.drop();
    expect(onSelect).toHaveBeenCalledWith("c");
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove.mock.calls[0]![0]).toMatchObject({ src: "src/billing/InvoiceTable.tsx:3:5", beforeSrc: "src/billing/InvoicesPage.tsx:10:7" });
    expect(d.dst.getAttribute("data-drop")).toBeNull();
  });

  it("the drop indicator stays while the pointer crosses between the row and its label, and clears once it leaves", () => {
    setup();
    const d = drag("InvoiceTable", "Header", 5);
    const label = d.dst.querySelector(".ip-layer-label")!;
    // Row padding -> label, then label -> row padding (the event bubbles to the row): still inside the row.
    fireEvent.dragLeave(d.dst, { dataTransfer: d.dt, clientX: 50, clientY: 8, relatedTarget: label });
    fireEvent.dragLeave(label, { dataTransfer: d.dt, clientX: 50, clientY: 2, relatedTarget: d.dst });
    expect(d.dst.getAttribute("data-drop")).toBe("before");
    fireEvent.dragLeave(d.dst, { dataTransfer: d.dt, clientX: 50, clientY: 25, relatedTarget: document.body });
    expect(d.dst.getAttribute("data-drop")).toBeNull();
  });

  it("dropping on a sibling's bottom edge moves after it", () => {
    const { onMove } = setup("a");
    const d = drag("Header", "InvoiceTable", 15);
    expect(d.dst.getAttribute("data-drop")).toBe("after");
    d.drop();
    expect(onMove.mock.calls[0]![0]).toMatchObject({ afterSrc: "src/billing/InvoicesPage.tsx:12:7" });
  });

  it("a non-sibling row is not a drop target and sends nothing", () => {
    const { onMove } = setup();
    const dt = dataTransfer();
    fireEvent.dragStart(screen.getByRole("treeitem", { name: "Header" }), { dataTransfer: dt });
    const rows = screen.getAllByRole("treeitem", { name: "Row" });
    const notCancelled = fireEvent.dragOver(rows[0]!, { dataTransfer: dt, clientY: 5 });
    expect(notCancelled).toBe(true); // no preventDefault: the browser shows "not allowed"
    expect(dt.dropEffect).toBe("none");
    expect(rows[0]!.getAttribute("data-drop")).toBeNull();
    fireEvent.drop(rows[0]!, { dataTransfer: dt, clientY: 5 });
    expect(onMove).not.toHaveBeenCalled();
  });

  it("Alt+Shift+↑/↓ on a focused row moves it one sibling", () => {
    const { onMove } = setup("b");
    const row = screen.getByRole("treeitem", { name: "Filters" });
    fireEvent.keyDown(row, { key: "ArrowUp", altKey: true, shiftKey: true });
    expect(onMove.mock.calls[0]![0]).toMatchObject({ src: "src/billing/Filters.tsx:3:5", beforeSrc: "src/billing/InvoicesPage.tsx:10:7", via: "key" });
    fireEvent.keyDown(row, { key: "ArrowDown", altKey: true, shiftKey: true });
    expect(onMove.mock.calls[1]![0]).toMatchObject({ afterSrc: "src/billing/InvoicesPage.tsx:12:7" });
    fireEvent.keyDown(screen.getByRole("treeitem", { name: "Header" }), { key: "ArrowUp", altKey: true, shiftKey: true });
    expect(onMove).toHaveBeenCalledTimes(2); // the first sibling has nowhere to go
  });

  it("rows aren't draggable without onMove", () => {
    render(<LayersPanel tree={TREE} selectedId={null} onSelect={() => {}} onHover={() => {}} />);
    expect(screen.getByRole("treeitem", { name: "Header" }).getAttribute("draggable")).toBe("false");
  });
});

describe("App + Layers reorder (#418)", () => {
  const APP = "http://localhost:5173";
  const post = (data: unknown) =>
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
    });

  async function setup(moveElement: InspaApi["moveElement"]) {
    const api = {
      getConfig: vi.fn(async () => ({ appUrl: APP })),
      edit: vi.fn(async () => ({ ok: true, files: [] })),
      undo: vi.fn(async () => ({ files: [] })),
      moveElement: vi.fn(moveElement!),
    } satisfies InspaApi;
    render(<App api={api} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    post({ type: "inspa:ready", version: PROTOCOL_VERSION, url: APP });
    post({ type: "inspa:tree", version: PROTOCOL_VERSION, nodes: TREE, selected: null });
    stubRects();
    return api;
  }

  it("a drop calls moveElement like a canvas drag and lands as one step", async () => {
    const api = await setup(async () => ({
      file: "src/billing/InvoicesPage.tsx",
      src: "src/billing/InvoicesPage.tsx:10:7",
      files: ["src/billing/InvoicesPage.tsx"],
      message: "Move <InvoiceTable> before <Header>",
      step: 1,
    }));
    drag("InvoiceTable", "Header", 5).drop();
    await act(async () => {});
    expect(api.moveElement).toHaveBeenCalledWith(
      expect.objectContaining({ src: "src/billing/InvoicesPage.tsx:12:7", target: "src/billing/InvoicesPage.tsx:10:7", where: "before" }),
    );
    expect(api.edit).not.toHaveBeenCalled();
    expect(screen.getAllByRole("status").some((s) => s.textContent?.includes("Move <InvoiceTable> before <Header>"))).toBe(true);
  });

  it("a rejection shows the canvas drag's message", async () => {
    const api = await setup(async () => {
      throw new ApiError("Inspa is busy with another edit.", 409, "busy");
    });
    fireEvent.keyDown(screen.getByRole("treeitem", { name: "Filters" }), { key: "ArrowDown", altKey: true, shiftKey: true });
    await act(async () => {});
    expect(api.moveElement).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("Couldn't move it: Inspa is busy with another edit.");
  });

  it("a list item offers the Reorder the data prompt instead of moving", async () => {
    const api = await setup(async () => {
      throw new Error("must not be called");
    });
    const rows = screen.getAllByRole("treeitem", { name: "Row" });
    fireEvent.keyDown(rows[1]!, { key: "ArrowUp", altKey: true, shiftKey: true });
    await act(async () => {});
    expect(api.moveElement).not.toHaveBeenCalled();
    expect(screen.getByTestId("move-note").textContent).toContain("comes from a list (.map)");
  });
});
