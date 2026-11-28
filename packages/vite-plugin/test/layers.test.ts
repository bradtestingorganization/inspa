// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildLayerTree, elementLabel, findText, LAYER_FIND_TEXT_MAX, layerIds, MAX_LAYER_NODES } from "../src/overlay/layers.js";
import { installOverlay, OVERLAY_ATTRIBUTE, type OverlayHandle } from "../src/overlay/client.js";
import type { LayerNode, OverlayToUiMessage, TreeMessage } from "../src/overlay/protocol.js";

const PAGE = `
  <div id="root">
    <main id="page" data-inspa-src="src/billing/InvoicesPage.tsx:10:5" data-inspa-component="InvoicesPage">
      <h1 id="title" data-inspa-src="src/billing/InvoicesPage.tsx:11:7" data-inspa-component="InvoicesPage">Invoices</h1>
      <button id="new" data-inspa-src="src/ui/Button.tsx:5:3" data-inspa-component="Button"
        data-inspa-usage="src/billing/InvoicesPage.tsx:12:7">New invoice</button>
      <section class="lib-wrapper"><div>
        <table id="table" data-inspa-src="src/billing/InvoiceTable.tsx:12:5" data-inspa-component="InvoiceTable">
          <thead><tr id="headrow" data-inspa-src="src/billing/InvoiceTable.tsx:14:9" data-inspa-component="InvoiceTable">
            <th id="customer" data-inspa-src="src/billing/InvoiceTable.tsx:15:11" data-inspa-component="InvoiceTable">Customer</th>
          </tr></thead>
        </table>
      </div></section>
    </main>
  </div>`;

/** `label (kind)` lines, indented by depth: easy to read in a failing test. */
function outline(nodes: LayerNode[], depth = 0): string[] {
  return nodes.flatMap((n) => [`${"  ".repeat(depth)}${n.label} (${n.kind})`, ...outline(n.children, depth + 1)]);
}

describe("buildLayerTree (#235)", () => {
  beforeEach(() => {
    document.body.innerHTML = PAGE;
  });

  it("nests stamped elements as rendered, collapses unstamped wrappers, and marks component instances", () => {
    const ids = layerIds();
    const tree = buildLayerTree(document.body, ids.idOf);
    expect(outline(tree.nodes)).toEqual([
      "InvoicesPage (component)",
      '  h1 "Invoices" (element)',
      "  Button (component)",
      "  InvoiceTable (component)",
      "    tr (element)",
      '      th "Customer" (element)',
    ]);
    expect(tree.count).toBe(6);
    expect(tree.truncated).toBe(false);
    const button = tree.nodes[0]!.children[1]!;
    expect(button).toMatchObject({ component: "Button", tag: "button", src: "src/ui/Button.tsx:5:3", usage: "src/billing/InvoicesPage.tsx:12:7" });
  });

  it("marks elements hidden with display: none (#404), and only those", () => {
    (document.getElementById("new") as HTMLElement).style.display = "none";
    const tree = buildLayerTree(document.body, layerIds().idOf);
    const [page] = tree.nodes;
    expect(page!.hidden).toBeUndefined();
    expect(page!.children[1]).toMatchObject({ component: "Button", hidden: true });
    expect(page!.children[0]!.hidden).toBeUndefined();
  });

  it("keeps ids stable for the same DOM node and finds the element by id", () => {
    const ids = layerIds();
    const first = buildLayerTree(document.body, ids.idOf).nodes[0]!.children[2]!;
    const again = buildLayerTree(document.body, ids.idOf).nodes[0]!.children[2]!;
    expect(again.id).toBe(first.id);
    expect(ids.find(first.id)).toBe(document.getElementById("table"));
    document.getElementById("table")!.remove();
    expect(ids.find(first.id)).toBeNull();
    ids.prune();
    expect(ids.find("n999")).toBeNull();
  });

  it("skips the overlay's own layer and stops at the node limit", () => {
    const layer = document.createElement("div");
    layer.setAttribute(OVERLAY_ATTRIBUTE, "");
    layer.innerHTML = `<span data-inspa-src="x.tsx:1:1" data-inspa-component="X">overlay</span>`;
    document.body.append(layer);
    const ids = layerIds();
    expect(buildLayerTree(document.body, ids.idOf).count).toBe(6);
    const capped = buildLayerTree(document.body, ids.idOf, 3);
    expect(capped.count).toBe(3);
    expect(capped.truncated).toBe(true);
    expect(MAX_LAYER_NODES).toBeGreaterThan(100);
  });

  it("sends each node's first ~40 chars of visible text for the Layers filter (#350)", () => {
    const tree = buildLayerTree(document.body, layerIds().idOf);
    expect(tree.nodes[0]!.children[1]).toMatchObject({ label: "Button", text: "New invoice" });
    expect(tree.nodes[0]!.children[2]!.children[0]).toMatchObject({ label: "tr", text: "Customer" });
    expect(tree.nodes[0]!.text).toBe("Invoices New invoice Customer");
    const long = document.createElement("div");
    long.innerHTML = "<b>Lorem   ipsum</b> dolor sit amet, consectetur adipiscing elit, sed do";
    expect(findText(long)).toBe("Lorem ipsum dolor sit amet, consectetur ");
    expect(findText(long)).toHaveLength(LAYER_FIND_TEXT_MAX);
    expect(findText(document.createElement("div"))).toBe("");
    const empty = document.createElement("div");
    empty.setAttribute("data-inspa-src", "src/x.tsx:1:1");
    document.body.appendChild(empty);
    expect(buildLayerTree(document.body, layerIds().idOf).nodes[1]).not.toHaveProperty("text");
  });

  it("labels elements by tag plus short text", () => {
    const p = document.createElement("p");
    p.textContent = "A very long paragraph of text that goes on and on and on";
    expect(elementLabel(p, false)).toBe('p "A very long paragraph of text t…"');
    const wrap = document.createElement("div");
    wrap.innerHTML = "<span>inner</span>";
    expect(elementLabel(wrap, true)).toBe("div");
    expect(elementLabel(wrap, false)).toBe('div "inner"');
    const input = document.createElement("input");
    input.setAttribute("placeholder", "Search");
    expect(elementLabel(input, false)).toBe('input "Search"');
  });
});

describe("overlay layers messages (#235)", () => {
  let messages: { msg: OverlayToUiMessage; origin?: string }[];
  let overlay: OverlayHandle;
  const send = (data: unknown, origin = "http://localhost:4400") =>
    window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...(data as object) }, source: window.parent, origin }));
  const trees = () => messages.filter((m) => m.msg.type === "inspa:tree") as { msg: TreeMessage; origin?: string }[];
  const flush = () => new Promise((r) => requestAnimationFrame(() => r(null)));

  beforeEach(() => {
    sessionStorage.clear();
    document.body.innerHTML = PAGE;
    messages = [];
    overlay = installOverlay({ post: (msg, origin) => messages.push({ msg, origin }), mode: "edit" });
  });
  afterEach(() => overlay.destroy());

  it("sends nothing until asked, then the tree to the asking origin only", () => {
    expect(trees()).toHaveLength(0);
    send({ type: "inspa:get-tree" }, "null"); // opaque origin: refused
    expect(trees()).toHaveLength(0);
    send({ type: "inspa:get-tree" });
    expect(trees()).toHaveLength(1);
    const { msg, origin } = trees()[0]!;
    expect(origin).toBe("http://localhost:4400");
    expect(msg.selected).toBeNull();
    expect(outline(msg.nodes)[0]).toBe("InvoicesPage (component)");
  });

  it("select-node selects like a click (inspa:select with nodeId), and the tree follows", () => {
    send({ type: "inspa:get-tree" });
    const table = trees()[0]!.msg.nodes[0]!.children[2]!;
    send({ type: "inspa:select-node", id: table.id });
    expect(overlay.selected).toBe(document.getElementById("table"));
    const sel = messages.filter((m) => m.msg.type === "inspa:select").at(-1)!.msg;
    expect(sel).toMatchObject({ type: "inspa:select", component: "InvoiceTable", tag: "table", nodeId: table.id });

    // A canvas click carries the node id too.
    document.getElementById("customer")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    const th = table.children[0]!.children[0]!;
    expect(messages.filter((m) => m.msg.type === "inspa:select").at(-1)!.msg).toMatchObject({ nodeId: th.id });
  });

  it("select-node of a removed element re-sends the tree instead of selecting", () => {
    send({ type: "inspa:get-tree" });
    const title = trees()[0]!.msg.nodes[0]!.children[0]!;
    document.getElementById("title")!.remove();
    send({ type: "inspa:select-node", id: title.id });
    expect(overlay.selected).toBeNull();
    expect(trees().length).toBeGreaterThanOrEqual(2);
    expect(outline(trees().at(-1)!.msg.nodes)).not.toContain('  h1 "Invoices" (element)');
  });

  it("re-sends the tree after DOM changes (hot reload), with the selection's id", async () => {
    send({ type: "inspa:get-tree" });
    overlay.select(document.getElementById("new"));
    const before = trees().length;
    const row = document.createElement("p");
    row.setAttribute("data-inspa-src", "src/billing/InvoicesPage.tsx:20:7");
    row.setAttribute("data-inspa-component", "InvoicesPage");
    row.textContent = "Added by the agent";
    document.getElementById("page")!.append(row);
    // Poll instead of sleeping TREE_SETTLE_MS + slack: the debounce can fire late under load (#539).
    await vi.waitFor(() => expect(trees().length).toBe(before + 1), { timeout: 5000, interval: 10 });
    const last = trees().at(-1)!.msg;
    expect(outline(last.nodes)).toContain('  p "Added by the agent" (element)');
    expect(last.selected).toBe(last.nodes[0]!.children[1]!.id);
  });

  it("hover-node outlines the element like a hover, and null removes it", async () => {
    send({ type: "inspa:get-tree" });
    const h1 = trees()[0]!.msg.nodes[0]!.children[0]!;
    const box = () => document.querySelector(`[${OVERLAY_ATTRIBUTE}="hover"]`) as HTMLElement;
    send({ type: "inspa:hover-node", id: h1.id });
    await flush();
    expect(box().style.display).toBe("block");
    send({ type: "inspa:hover-node", id: null });
    await flush();
    expect(box().style.display).toBe("none");
  });
});
