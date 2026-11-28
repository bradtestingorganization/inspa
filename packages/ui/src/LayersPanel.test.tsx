import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App } from "./App.js";
import { DEFAULT_OPEN_DEPTH, filterRows, layerHit, layerPath, layerTitle, visibleRows } from "./layers.js";
import { LayerBreadcrumbs, LayersPanel } from "./LayersPanel.js";
import { PROTOCOL_VERSION, type LayerNode } from "./protocol.js";
import { openPanel, panelTab } from "./test/panels.js";

afterEach(cleanup);

const node = (id: string, kind: LayerNode["kind"], label: string, children: LayerNode[] = [], extra: Partial<LayerNode> = {}): LayerNode => ({
  id,
  kind,
  label,
  component: kind === "component" ? label : "InvoiceTable",
  tag: kind === "component" ? "div" : label.split(" ")[0]!,
  src: `src/billing/${kind === "component" ? label : "InvoiceTable"}.tsx:${id.slice(1)}:5`,
  children,
  ...extra,
});

const TREE: LayerNode[] = [
  node("n1", "component", "App", [
    node("n2", "component", "InvoicesPage", [
      node("n3", "element", 'h1 "Invoices"'),
      node("n4", "component", "InvoiceTable", [node("n5", "element", "tr", [node("n6", "element", 'th "Customer"')])], { tag: "table" }),
    ]),
  ]),
];

describe("layers helpers (#235)", () => {
  it("finds the path to a node", () => {
    expect(layerPath(TREE, "n6").map((n) => n.id)).toEqual(["n1", "n2", "n4", "n5", "n6"]);
    expect(layerPath(TREE, "nope")).toEqual([]);
    expect(layerPath(TREE, null)).toEqual([]);
  });

  it("flattens open rows; closed rows hide their children; deep rows start closed", () => {
    expect(visibleRows(TREE, new Set(), new Set()).map((r) => r.node.id)).toEqual(["n1", "n2", "n3", "n4", "n5", "n6"]);
    expect(visibleRows(TREE, new Set(), new Set(["n4"])).map((r) => r.node.id)).toEqual(["n1", "n2", "n3", "n4"]);
    let deep: LayerNode = node("d0", "element", "div");
    const top = deep;
    for (let i = 1; i <= DEFAULT_OPEN_DEPTH + 1; i++) {
      const next = node(`d${i}`, "element", "div");
      deep.children.push(next);
      deep = next;
    }
    expect(visibleRows([top], new Set(), new Set())).toHaveLength(DEFAULT_OPEN_DEPTH + 1);
    expect(visibleRows([top], new Set([`d${DEFAULT_OPEN_DEPTH}`]), new Set())).toHaveLength(DEFAULT_OPEN_DEPTH + 2);
  });

  it("titles a row with its component and source line", () => {
    expect(layerTitle(TREE[0]!.children[0]!.children[1]!)).toBe("<InvoiceTable> src/billing/InvoiceTable.tsx:4");
    expect(layerTitle(node("n9", "component", "Button", [], { usage: "src/billing/InvoicesPage.tsx:33:7" }))).toBe(
      "<Button> src/billing/InvoicesPage.tsx:33",
    );
  });
});

describe("layer filter (#350)", () => {
  const ids = (q: string) => filterRows(TREE, q);
  it("matches a component name, case-insensitively, and keeps its ancestors open", () => {
    const { rows, matches } = ids("invoicetable");
    expect(matches).toEqual(["n4"]);
    expect(rows.map((r) => [r.node.id, r.depth, r.open, !!r.hit])).toEqual([
      ["n1", 0, true, false],
      ["n2", 1, true, false],
      ["n4", 2, false, true],
    ]);
    expect(layerHit(TREE[0]!.children[0]!.children[1]!, "Table")).toEqual({ field: "name", range: [7, 12] });
  });
  it("matches visible text and tags", () => {
    expect(ids("custom").matches).toEqual(["n6"]);
    expect(layerHit(TREE[0]!.children[0]!.children[1]!.children[0]!.children[0]!, "custom")).toEqual({ field: "text", range: [4, 10] });
    expect(ids("tr").matches).toEqual(["n5"]);
    expect(ids("table").matches).toEqual(["n4"]);
  });
  it("matches a source file when the query looks like one", () => {
    // Elements inside InvoiceTable.tsx match its file name, but only with a `.`: "InvoiceTable" alone finds the component.
    expect(ids("InvoiceTable.tsx").matches).toEqual(["n3", "n4", "n5", "n6"]); // the fixture stamps every element in InvoiceTable.tsx
    expect(ids("invoicespage.tsx").matches).toEqual(["n2"]);
    expect(layerHit(node("n9", "component", "Button", [], { usage: "src/billing/InvoicesPage.tsx:33:7" }), "invoicespage.")).toEqual({ field: "file", range: null });
  });
  it("matches text inside a component instance on the innermost row holding it (Overdue finds the pill)", () => {
    // Component rows are labelled with their name only; `text` carries the element's first ~40 chars.
    const pill = node("p3", "component", "StatusPill", [], { tag: "span", text: "Overdue" });
    const rows = [
      node("p1", "element", "tr", [node("p2", "element", "td", [pill], { text: "Overdue" })], { text: "Acme Corp $1,200.00 Overdue" }),
      node("p4", "element", "tr", [], { text: "Globex $90.00 Paid" }),
    ];
    expect(layerHit(pill, "overdue")).toEqual({ field: "text", range: null, textRange: [0, 7] });
    const { rows: shown, matches } = filterRows(rows, "Overdue");
    expect(matches).toEqual(["p3"]); // not the tr/td whose text is the pill's
    expect(shown.map((r) => [r.node.id, r.open, !!r.hit])).toEqual([
      ["p1", true, false],
      ["p2", true, false],
      ["p3", false, true],
    ]);
    expect(filterRows(rows, "acme").matches).toEqual(["p1"]); // the row's own text still counts
    render(<LayersPanel tree={rows} selectedId={null} onSelect={() => {}} onHover={() => {}} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Find layer" }), { target: { value: "overdue" } });
    expect(screen.getByTestId("layer-text-hit").textContent).toBe(" “Overdue”");
    expect(screen.getByTestId("layer-text-hit").querySelector("mark")?.textContent).toBe("Overdue");
  });
  it("finds nothing for a miss or a blank query", () => {
    expect(ids("zzz")).toEqual({ rows: [], matches: [] });
    expect(ids("  ").matches).toEqual([]);
  });
});

describe("<LayersPanel> (#235)", () => {
  it("renders the tree with component rows distinct from elements, and expand/collapse", () => {
    render(<LayersPanel tree={TREE} selectedId={null} onSelect={() => {}} onHover={() => {}} />);
    const tree = screen.getByRole("tree", { name: "Page layers" });
    const items = within(tree).getAllByRole("treeitem");
    expect(items.map((i) => i.textContent?.replace(/^[▾▸]?[◇▫]/, ""))).toEqual(["App", "InvoicesPage", 'h1 "Invoices"', "InvoiceTable", "tr", 'th "Customer"']);
    const table = items[3]!;
    expect(table.getAttribute("data-kind")).toBe("component");
    expect(items[4]!.getAttribute("data-kind")).toBe("element");
    expect(table.className).toContain("ip-layer--component");
    expect(table.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(within(table).getByRole("button", { name: "Collapse InvoiceTable" }));
    expect(within(tree).getAllByRole("treeitem")).toHaveLength(4);
    fireEvent.click(screen.getByRole("button", { name: "Expand InvoiceTable" }));
    expect(within(tree).getAllByRole("treeitem")).toHaveLength(6);
  });

  it("hovering a row outlines it, clicking selects it", () => {
    const onSelect = vi.fn();
    const onHover = vi.fn();
    render(<LayersPanel tree={TREE} selectedId={null} onSelect={onSelect} onHover={onHover} />);
    const row = screen.getByRole("treeitem", { name: /InvoiceTable/ });
    fireEvent.mouseEnter(row);
    expect(onHover).toHaveBeenLastCalledWith("n4");
    fireEvent.click(row);
    expect(onSelect).toHaveBeenCalledWith("n4");
    fireEvent.mouseLeave(screen.getByRole("tree"));
    expect(onHover).toHaveBeenLastCalledWith(null);
    fireEvent.keyDown(screen.getByRole("treeitem", { name: /Customer/ }), { key: "Enter" });
    expect(onSelect).toHaveBeenLastCalledWith("n6");
  });

  it("a canvas selection opens its collapsed ancestors and highlights the row", () => {
    const { rerender } = render(<LayersPanel tree={TREE} selectedId={null} onSelect={() => {}} onHover={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Collapse InvoicesPage" }));
    expect(screen.queryByRole("treeitem", { name: /Customer/ })).toBeNull();
    rerender(<LayersPanel tree={TREE} selectedId="n6" onSelect={() => {}} onHover={() => {}} />);
    const row = screen.getByRole("treeitem", { name: /Customer/ });
    expect(row.getAttribute("aria-selected")).toBe("true");
    expect(row.className).toContain("ip-layer--selected");
  });

  it("says when it is waiting for the app or the page has no stamps", () => {
    const { rerender } = render(<LayersPanel tree={null} selectedId={null} onSelect={() => {}} onHover={() => {}} />);
    expect(screen.getByRole("region", { name: "Layers" }).textContent).toContain("Waiting for your app");
    rerender(<LayersPanel tree={[]} selectedId={null} onSelect={() => {}} onHover={() => {}} />);
    expect(screen.getByRole("region", { name: "Layers" }).textContent).toContain("No stamped elements");
  });
});

describe("<LayersPanel> find (#350)", () => {
  it("filters as you type, highlights, counts, steps with arrows, Enter selects, Esc clears", () => {
    const onSelect = vi.fn();
    render(<LayersPanel tree={TREE} selectedId={null} onSelect={onSelect} onHover={() => {}} />);
    const find = screen.getByRole("searchbox", { name: "Find layer" });
    fireEvent.change(find, { target: { value: "INVOICE" } });
    const tree = screen.getByRole("tree", { name: "Page layers" });
    const items = within(tree).getAllByRole("treeitem");
    expect(items.map((i) => i.getAttribute("data-node-id"))).toEqual(["n1", "n2", "n3", "n4"]);
    expect(items.filter((i) => i.getAttribute("data-match")).map((i) => i.getAttribute("data-node-id"))).toEqual(["n2", "n3", "n4"]);
    expect(screen.getByTestId("layers-find-count").textContent).toBe("3 matches");
    expect(items[3]!.querySelector("mark")?.textContent).toBe("Invoice");
    expect(items[1]!.className).toContain("ip-layer--active");

    fireEvent.keyDown(find, { key: "ArrowDown" });
    fireEvent.keyDown(find, { key: "ArrowDown" });
    expect(items[3]!.className).toContain("ip-layer--active");
    fireEvent.keyDown(find, { key: "Enter" });
    expect(onSelect).toHaveBeenLastCalledWith("n4");
    fireEvent.keyDown(find, { key: "ArrowDown" }); // wraps to the first match
    fireEvent.keyDown(find, { key: "ArrowUp" });
    fireEvent.keyDown(find, { key: "ArrowUp" });
    fireEvent.keyDown(find, { key: "Enter" });
    expect(onSelect).toHaveBeenLastCalledWith("n3");

    fireEvent.change(find, { target: { value: "nothing here" } });
    expect(screen.getByTestId("layers-find-count").textContent).toBe("0 matches");
    expect(screen.getByRole("region", { name: "Layers" }).textContent).toContain("No layers match");
    fireEvent.keyDown(find, { key: "Escape" });
    expect((find as HTMLInputElement).value).toBe("");
    expect(within(screen.getByRole("tree")).getAllByRole("treeitem")).toHaveLength(6);
  });

  it("focuses the filter when findRequest bumps", () => {
    const { rerender } = render(<LayersPanel tree={TREE} selectedId={null} onSelect={() => {}} onHover={() => {}} findRequest={0} />);
    expect(document.activeElement).not.toBe(screen.getByRole("searchbox"));
    rerender(<LayersPanel tree={TREE} selectedId={null} onSelect={() => {}} onHover={() => {}} findRequest={1} />);
    expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "Find layer" }));
  });
});

describe("<LayerBreadcrumbs> (#235)", () => {
  it("shows the selection's ancestors; clicking one selects it", () => {
    const onSelect = vi.fn();
    render(<LayerBreadcrumbs tree={TREE} selectedId="n6" onSelect={onSelect} />);
    const nav = screen.getByRole("navigation", { name: "Selection path" });
    expect(within(nav).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["App", "InvoicesPage", "InvoiceTable", "tr", 'th "Customer"']);
    fireEvent.click(within(nav).getByRole("button", { name: "InvoiceTable" }));
    expect(onSelect).toHaveBeenCalledWith("n4");
    expect(within(nav).queryByRole("button", { name: 'th "Customer"' })).toBeNull(); // the current one isn't a link
  });

  it("renders nothing without a selection in the tree", () => {
    const { container } = render(<LayerBreadcrumbs tree={TREE} selectedId={null} onSelect={() => {}} />);
    expect(container.textContent).toBe("");
  });
});

describe("App + Layers (#235)", () => {
  const APP = "http://localhost:5173";
  const post = (data: unknown) =>
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
    });

  it("asks for the tree on ready, selects and hovers through the overlay, and follows canvas selections", async () => {
    const api: InspaApi = { getConfig: vi.fn(async () => ({ appUrl: APP })), edit: vi.fn(async () => ({ ok: true })) };
    render(<App api={api} search="" />);
    const frame = (await screen.findByTitle("Your app")) as HTMLIFrameElement;
    await act(async () => {});
    const spy = vi.spyOn(frame.contentWindow!, "postMessage");
    const sent = () => spy.mock.calls.map((c) => c[0] as { type: string; id?: string | null });

    post({ type: "inspa:ready", version: PROTOCOL_VERSION, url: APP });
    expect(sent().map((m) => m.type)).toContain("inspa:get-tree");
    expect(panelTab("Layers").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("region", { name: "Layers" }).textContent).toContain("Waiting for your app");

    post({ type: "inspa:tree", version: PROTOCOL_VERSION, nodes: TREE, selected: null });
    const row = screen.getByRole("treeitem", { name: /InvoiceTable/ });
    fireEvent.mouseEnter(row);
    expect(sent().at(-1)).toEqual({ type: "inspa:hover-node", version: PROTOCOL_VERSION, id: "n4" });
    fireEvent.click(row);
    expect(sent().at(-1)).toEqual({ type: "inspa:select-node", version: PROTOCOL_VERSION, id: "n4" });

    // The overlay answers with the usual select: chip, breadcrumbs and the row follow.
    post({
      type: "inspa:select",
      version: PROTOCOL_VERSION,
      src: "src/billing/InvoiceTable.tsx:12:5",
      source: { file: "src/billing/InvoiceTable.tsx", line: 12, column: 5 },
      component: "InvoiceTable",
      tag: "table",
      props: {},
      rect: { x: 0, y: 0, width: 10, height: 10 },
      label: "<InvoiceTable> src/billing/InvoiceTable.tsx:12",
      text: "",
      nodeId: "n4",
    });
    expect(screen.getByTestId("selection-chip").textContent).toContain("<InvoiceTable> src/billing/InvoiceTable.tsx:12");
    expect(screen.getByRole("treeitem", { name: /InvoiceTable/ }).getAttribute("aria-selected")).toBe("true");
    const crumbs = screen.getByTestId("layer-breadcrumbs");
    expect(crumbs.textContent).toContain("InvoicesPage");
    fireEvent.click(within(crumbs).getByRole("button", { name: "InvoicesPage" }));
    expect(sent().at(-1)).toEqual({ type: "inspa:select-node", version: PROTOCOL_VERSION, id: "n2" });

    post({ type: "inspa:deselect", version: PROTOCOL_VERSION });
    expect(screen.queryByTestId("layer-breadcrumbs")).toBeNull();
    expect(screen.getByRole("treeitem", { name: /InvoiceTable/ }).getAttribute("aria-selected")).toBe("false");

    // ⌘F / Ctrl+F (#350) from another tab opens Layers and focuses the filter; Enter selects the match.
    openPanel("Pages");
    expect(screen.queryByRole("searchbox", { name: "Find layer" })).toBeNull();
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    expect(panelTab("Layers").getAttribute("aria-selected")).toBe("true");
    const find = screen.getByRole("searchbox", { name: "Find layer" });
    expect(document.activeElement).toBe(find);
    fireEvent.change(find, { target: { value: "customer" } });
    fireEvent.keyDown(find, { key: "Enter" });
    expect(sent().at(-1)).toEqual({ type: "inspa:select-node", version: PROTOCOL_VERSION, id: "n6" });
  });
});

describe("Layers eye toggle and Hidden only (#496)", () => {
  const HIDDEN_TREE: LayerNode[] = [
    node("n1", "component", "App", [
      node("n2", "component", "InvoicesPage", [
        node("n3", "element", 'h1 "Invoices"', [], { hidden: true }),
        node("n4", "component", "InvoiceTable", [node("n5", "element", "tr", [node("n6", "element", 'th "Customer"')])], { tag: "table" }),
      ]),
    ]),
  ];

  it("filterRows keeps only the nodes `only` keeps, with their ancestors; a query narrows them further", () => {
    const hidden = (n: LayerNode) => !!n.hidden;
    const r = filterRows(HIDDEN_TREE, "", hidden);
    expect(r.matches).toEqual(["n3"]);
    expect(r.rows.map((x) => [x.node.id, !!x.hit])).toEqual([
      ["n1", false],
      ["n2", false],
      ["n3", true],
    ]);
    expect(r.rows[2]!.hit).toEqual({ field: "hidden", range: null });
    expect(filterRows(HIDDEN_TREE, "invoices", hidden).matches).toEqual(["n3"]);
    expect(filterRows(HIDDEN_TREE, "customer", hidden).matches).toEqual([]);
    // Without `only`, a blank query still finds nothing.
    expect(filterRows(HIDDEN_TREE, "").rows).toEqual([]);
  });

  it("each row's eye hides a shown element and shows a hidden one; the hidden row's eye is marked", () => {
    const onToggleHidden = vi.fn();
    const onSelect = vi.fn();
    render(<LayersPanel tree={HIDDEN_TREE} selectedId={null} onSelect={onSelect} onHover={() => {}} onToggleHidden={onToggleHidden} toggleHiddenKeys="⇧⌘H" />);
    const shown = within(screen.getByRole("treeitem", { name: "InvoiceTable" })).getAllByTestId("layer-eye")[0]!;
    expect(shown.getAttribute("aria-label")).toBe("Hide InvoiceTable");
    expect(shown.getAttribute("aria-pressed")).toBe("false");
    expect(shown.className).not.toContain("ip-layer-eye--hidden");
    expect(shown.title).toContain("⇧⌘H");
    fireEvent.click(shown);
    expect(onToggleHidden).toHaveBeenLastCalledWith(expect.objectContaining({ id: "n4" }), true);
    expect(onSelect).not.toHaveBeenCalled(); // the eye doesn't select the row

    const hiddenRow = screen.getByRole("treeitem", { name: 'h1 "Invoices" hidden' });
    const eye = within(hiddenRow).getByTestId("layer-eye");
    expect(eye.getAttribute("aria-label")).toBe('Show h1 "Invoices"');
    expect(eye.getAttribute("aria-pressed")).toBe("true");
    expect(eye.className).toContain("ip-layer-eye--hidden"); // always visible, not only on hover
    fireEvent.click(eye);
    expect(onToggleHidden).toHaveBeenLastCalledWith(expect.objectContaining({ id: "n3" }), false);
  });

  it("the eye follows the hidden override (pending or fresher state), and rows have no eye without onToggleHidden", () => {
    const onToggleHidden = vi.fn();
    const override = new Map([
      ["src/billing/InvoiceTable.tsx:3:5|", false],
      ["src/billing/InvoiceTable.tsx:6:5|", true],
    ]);
    const { rerender } = render(
      <LayersPanel tree={HIDDEN_TREE} selectedId={null} onSelect={() => {}} onHover={() => {}} hiddenOverride={override} onToggleHidden={onToggleHidden} />,
    );
    const h1 = screen.getByRole("treeitem", { name: 'h1 "Invoices"' });
    expect(h1.getAttribute("data-hidden")).toBeNull();
    expect(within(h1).getByTestId("layer-eye").getAttribute("aria-pressed")).toBe("false");
    const th = screen.getByRole("treeitem", { name: 'th "Customer" hidden' });
    expect(th.getAttribute("data-hidden")).toBe("true");
    fireEvent.click(within(th).getByTestId("layer-eye"));
    expect(onToggleHidden).toHaveBeenLastCalledWith(expect.objectContaining({ id: "n6" }), false);

    rerender(<LayersPanel tree={HIDDEN_TREE} selectedId={null} onSelect={() => {}} onHover={() => {}} />);
    expect(screen.queryByTestId("layer-eye")).toBeNull();
  });

  it("Hidden only lists hidden elements with their ancestors as context, and combines with the find box", () => {
    render(<LayersPanel tree={HIDDEN_TREE} selectedId={null} onSelect={() => {}} onHover={() => {}} onToggleHidden={() => {}} />);
    const chip = screen.getByTestId("layers-hidden-only");
    expect(chip.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(chip);
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    const rows = screen.getAllByRole("treeitem");
    expect(rows.map((r) => r.getAttribute("data-node-id"))).toEqual(["n1", "n2", "n3"]);
    expect(rows.map((r) => r.getAttribute("data-match"))).toEqual([null, null, "true"]);
    expect(rows[0]!.className).toContain("ip-layer--context");
    expect(screen.getByTestId("layers-find-count").textContent).toBe("1 match");

    const find = screen.getByRole("searchbox", { name: "Find layer" });
    fireEvent.change(find, { target: { value: "customer" } });
    expect(screen.queryAllByRole("treeitem")).toHaveLength(0);
    expect(screen.getByText(/No hidden layers match “customer”/)).toBeTruthy();
    fireEvent.keyDown(find, { key: "Escape" });
    expect(screen.getAllByRole("treeitem").map((r) => r.getAttribute("data-node-id"))).toEqual(["n1", "n2", "n3"]);

    fireEvent.click(chip);
    expect(screen.getAllByRole("treeitem")).toHaveLength(6);
  });

  it("Hidden only says so when nothing is hidden", () => {
    render(<LayersPanel tree={TREE} selectedId={null} onSelect={() => {}} onHover={() => {}} />);
    fireEvent.click(screen.getByTestId("layers-hidden-only"));
    expect(screen.getByText("No hidden layers on this page.")).toBeTruthy();
  });
});

describe("Layers eye in the app (#496)", () => {
  const APP = "http://localhost:5173";
  const post = (data: unknown) =>
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
    });
  const SEL = {
    type: "inspa:select",
    version: PROTOCOL_VERSION,
    src: "src/billing/InvoiceTable.tsx:4:5",
    source: { file: "src/billing/InvoiceTable.tsx", line: 4, column: 5 },
    component: "InvoiceTable",
    tag: "table",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: "<InvoiceTable> src/billing/InvoiceTable.tsx:4",
    text: "",
    nodeId: "n4",
  };
  const HIDDEN = [{ ...TREE[0]!, children: [{ ...TREE[0]!.children[0]!, children: [{ ...TREE[0]!.children[0]!.children[0]!, hidden: true as const }, TREE[0]!.children[0]!.children[1]!] }] }];

  async function setup() {
    const api = {
      getConfig: vi.fn(async () => ({ appUrl: APP })),
      edit: vi.fn(async () => ({ ok: true, files: ["src/billing/InvoiceTable.tsx"] })),
      undo: vi.fn(async () => ({ files: ["src/billing/InvoiceTable.tsx"] })),
    } satisfies InspaApi;
    render(<App api={api} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    post({ type: "inspa:ready", version: PROTOCOL_VERSION, url: APP });
    post({ type: "inspa:tree", version: PROTOCOL_VERSION, nodes: HIDDEN, selected: null });
    const prompts = () => (api.edit.mock.calls as unknown as Array<[{ prompt: string; selection: { src: string } }]>).map((c) => c[0]);
    return { api, prompts };
  }

  it("the eye hides an element as one edit (display: none), with Undo, without selecting it", async () => {
    const { api, prompts } = await setup();
    const row = screen.getByRole("treeitem", { name: "InvoiceTable" });
    await act(async () => {
      fireEvent.click(within(row).getAllByTestId("layer-eye")[0]!);
    });
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    expect(prompts()[0]!.prompt).toContain("- display: none");
    expect(prompts()[0]!.selection.src).toBe("src/billing/InvoiceTable.tsx:4:5");
    expect(screen.queryByTestId("pending-changes")).toBeNull(); // applied at once, not left pending
    await waitFor(() => expect((screen.getByRole("button", { name: /^undo/i }) as HTMLButtonElement).disabled).toBe(false));
  });

  it("the eye on an element the code hides shows it with display: revert", async () => {
    const { api, prompts } = await setup();
    const row = screen.getByRole("treeitem", { name: 'h1 "Invoices" hidden' });
    await act(async () => {
      fireEvent.click(within(row).getByTestId("layer-eye"));
    });
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    expect(prompts()[0]!.prompt).toContain("- display: revert");
  });

  it("⇧⌘H toggles hidden on the selection as one edit", async () => {
    const { api, prompts } = await setup();
    post(SEL);
    await act(async () => {
      fireEvent.keyDown(window, { key: "H", metaKey: true, shiftKey: true });
    });
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    expect(prompts()[0]!.prompt).toContain("- display: none");
    expect(prompts()[0]!.selection.src).toBe("src/billing/InvoiceTable.tsx:4:5");
  });
});
