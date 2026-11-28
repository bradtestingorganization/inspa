/**
 * The layers tree (#235): the page's stamped elements, nested as rendered.
 * Pure DOM reading, no overlay state, so it is unit tested directly.
 *
 * - Every element with `data-inspa-src` is a node; unstamped wrappers
 *   (`<tbody>`, a library's `<div>`) are skipped and their stamped
 *   descendants hang off the nearest stamped ancestor.
 * - A node is a `component` row when it is the root element of a component
 *   instance: no stamped ancestor, a different `data-inspa-component` than
 *   that ancestor, or a call site (`data-inspa-usage`). Otherwise `element`.
 * - Labels: the component name for component rows; the tag plus a short text
 *   (own text, else the text of a leaf) for element rows: `th "Customer"`.
 */
import { locationProof } from "./element.js";
import type { LayerNode } from "./protocol.js";

export const LAYER_SRC_ATTRIBUTE = "data-inspa-src";
export const LAYER_COMPONENT_ATTRIBUTE = "data-inspa-component";
export const LAYER_USAGE_ATTRIBUTE = "data-inspa-usage";
const OVERLAY_ATTRIBUTE = "data-inspa-overlay";

/** At most this many nodes are sent; the rest is cut (and the tree marked `truncated`). */
export const MAX_LAYER_NODES = 2000;
/** Longest text in an element row's label. */
export const LAYER_TEXT_MAX = 32;
/** Longest `LayerNode.text` (#350): the first visible text the Layers filter searches. */
export const LAYER_FIND_TEXT_MAX = 40;

function clip(t: string, max: number): string {
  const s = t.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Label of an element row: `th "Customer"`, `button "Pay"`, or just `div`. */
export function elementLabel(el: Element, hasStampedChildren: boolean): string {
  const tag = el.tagName.toLowerCase();
  let own = "";
  for (const n of el.childNodes) if (n.nodeType === 3) own += n.textContent ?? "";
  let text = clip(own, LAYER_TEXT_MAX);
  if (!text && !hasStampedChildren) text = clip(el.textContent ?? "", LAYER_TEXT_MAX);
  if (!text) {
    const aria = el.getAttribute("aria-label") ?? el.getAttribute("alt") ?? el.getAttribute("placeholder");
    if (aria) text = clip(aria, LAYER_TEXT_MAX);
  }
  return text ? `${tag} "${text}"` : tag;
}

/**
 * The first ~40 chars of an element's visible text (#350), whitespace collapsed, for the Layers
 * filter: a `StatusPill` row's label is only its name, but "Overdue" should still find it.
 */
export function findText(el: Element): string {
  // Walk text nodes only until there is enough: a page-wide wrapper's full textContent can be huge.
  const walker = el.ownerDocument.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
  let raw = "";
  for (let n = walker.nextNode(); n && raw.replace(/\s+/g, " ").trim().length < LAYER_FIND_TEXT_MAX; n = walker.nextNode()) {
    raw += n.textContent ?? "";
  }
  return raw.replace(/\s+/g, " ").trim().slice(0, LAYER_FIND_TEXT_MAX);
}

/** `display: none` on the element itself (#404): Layers marks the row so a hidden element can be found and shown again. */
export function isHidden(el: Element): boolean {
  const view = el.ownerDocument.defaultView;
  if (!view || typeof view.getComputedStyle !== "function") return false;
  try {
    return view.getComputedStyle(el).display === "none";
  } catch {
    return false;
  }
}

export interface LayerTree {
  nodes: LayerNode[];
  /** Number of nodes in `nodes` (all levels). */
  count: number;
  truncated: boolean;
}

/**
 * Build the tree under `root` (usually `document.body`). `idOf` gives each
 * element its stable id (the overlay keeps a WeakMap).
 */
export function buildLayerTree(root: Element, idOf: (el: Element) => string, max = MAX_LAYER_NODES): LayerTree {
  let count = 0;
  let truncated = false;

  const walk = (parent: Element, stamped: Element | null, out: LayerNode[]) => {
    for (const child of parent.children) {
      if (count >= max) {
        truncated = true;
        return;
      }
      if (child.hasAttribute(OVERLAY_ATTRIBUTE)) continue;
      const src = child.getAttribute(LAYER_SRC_ATTRIBUTE);
      if (src === null) {
        walk(child, stamped, out);
        continue;
      }
      count++;
      const component = child.getAttribute(LAYER_COMPONENT_ATTRIBUTE) ?? "";
      const usage = child.getAttribute(LAYER_USAGE_ATTRIBUTE) ?? undefined;
      const parentComponent = stamped ? (stamped.getAttribute(LAYER_COMPONENT_ATTRIBUTE) ?? "") : null;
      const isComponent = !!component && (parentComponent === null || parentComponent !== component || !!usage);
      const node: LayerNode = {
        id: idOf(child),
        kind: isComponent ? "component" : "element",
        label: "",
        component,
        tag: child.tagName.toLowerCase(),
        src,
        ...(usage ? { usage } : {}),
        children: [],
      };
      out.push(node);
      walk(child, child, node.children);
      node.label = isComponent ? component : elementLabel(child, node.children.length > 0);
      const text = findText(child);
      if (text) node.text = text;
      if (isHidden(child)) node.hidden = true;
      // #1754: the row's places as the page can prove them now, for a move made from the tree.
      const { tokens } = locationProof(child);
      if (Object.keys(tokens).length) node.tokens = tokens;
    }
  };

  const nodes: LayerNode[] = [];
  walk(root, null, nodes);
  return { nodes, count, truncated };
}

/** A per-overlay id source: the same element keeps its id for as long as it lives. */
export interface LayerIds {
  idOf(el: Element): string;
  /** The live element with this id, or null when it is gone. */
  find(id: string): Element | null;
  /** Forget ids of elements that are no longer in the document. */
  prune(): void;
}

export function layerIds(): LayerIds {
  const ids = new WeakMap<Element, string>();
  const byId = new Map<string, WeakRef<Element> | Element>();
  let next = 1;
  const deref = (v: WeakRef<Element> | Element | undefined): Element | null =>
    !v ? null : typeof (v as WeakRef<Element>).deref === "function" ? ((v as WeakRef<Element>).deref() ?? null) : (v as Element);
  return {
    idOf(el) {
      let id = ids.get(el);
      if (!id) {
        id = `n${next++}`;
        ids.set(el, id);
        byId.set(id, typeof WeakRef === "function" ? new WeakRef(el) : el);
      }
      return id;
    },
    find(id) {
      const el = deref(byId.get(id));
      if (!el || !el.isConnected) {
        byId.delete(id);
        return null;
      }
      return el;
    },
    prune() {
      for (const [id, v] of byId) {
        const el = deref(v);
        if (!el || !el.isConnected) byId.delete(id);
      }
    },
  };
}
