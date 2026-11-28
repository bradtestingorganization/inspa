// The Select matching card under the Layers tree (#279, C04): how far it reaches, and a click does what ⌥⌘A does.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LayersPanel } from "./LayersPanel.js";
import { depthStore } from "./modes/index.js";
import type { LayerNode } from "./protocol.js";

afterEach(() => {
  cleanup();
  act(() => depthStore.set("pro"));
});

const PILL = "src/components/StatusPill.tsx:7:5";
const USE = "src/InvoiceTable.tsx:22:11";
const pill = (id: string): LayerNode => ({ id, kind: "component", label: "StatusPill", component: "StatusPill", tag: "span", src: PILL, usage: USE, children: [] });
const TREE: LayerNode[] = [
  { id: "t", kind: "component", label: "InvoiceTable", component: "InvoiceTable", tag: "table", src: "src/InvoiceTable.tsx:10:3", usage: "src/App.tsx:9:5", children: [pill("a"), pill("b"), pill("c")] },
];

function panel(props: Partial<Parameters<typeof LayersPanel>[0]> = {}) {
  const onSelectMatching = vi.fn();
  const view = render(
    <LayersPanel tree={TREE} selectedId="b" onSelect={() => {}} onHover={() => {}} onSelectMatching={onSelectMatching} selectMatchingKeys="⌥⌘A" selectionUses={11} {...props} />,
  );
  return { onSelectMatching, ...view };
}

describe("Layers Select matching card (#279)", () => {
  it("says how far it reaches, under the tree; a click sends select matching", () => {
    act(() => depthStore.set("pro"));
    const { onSelectMatching } = panel();
    const card = screen.getByTestId("layers-select-matching");
    expect(card.textContent).toBe("Select matching3 StatusPills on this screen, 11 across the app");
    expect(card.getAttribute("title")).toContain("(⌥⌘A)");
    // Under the tree, as on C04.
    expect(screen.getByRole("tree").compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(card);
    expect(onSelectMatching).toHaveBeenCalledTimes(1);
  });

  it("leaves out what it doesn't know, and names things plainly in Simple", () => {
    act(() => depthStore.set("simple"));
    panel({ selectionUses: undefined });
    expect(screen.getByTestId("layers-select-matching-reach").textContent).toBe("3 Status pills on this screen");
  });

  it("is not shown with nothing selected, or while filtering", () => {
    const { rerender } = panel({ selectedId: null });
    expect(screen.queryByTestId("layers-select-matching")).toBeNull();
    rerender(<LayersPanel tree={TREE} selectedId="b" onSelect={() => {}} onHover={() => {}} onSelectMatching={() => {}} />);
    expect(screen.getByTestId("layers-select-matching")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Find layer"), { target: { value: "Status" } });
    expect(screen.queryByTestId("layers-select-matching")).toBeNull();
  });
});
