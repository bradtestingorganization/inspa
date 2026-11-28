/** Pure helpers for the Layers tab (#235): finding a node and its ancestors in `inspa:tree`. */
import { PROTOCOL_VERSION, type LayerNode, type ReorderPreviewMessage } from "./protocol.js";

/** Rows deeper than this start collapsed (the designer can open them; the selection's ancestors always open). */
export const DEFAULT_OPEN_DEPTH = 6;

/** Nodes from the top of the tree down to `id` (both included), or [] when it isn't there. */
export function layerPath(nodes: readonly LayerNode[], id: string | null): LayerNode[] {
  if (!id) return [];
  for (const n of nodes) {
    if (n.id === id) return [n];
    const sub = layerPath(n.children, id);
    if (sub.length) return [n, ...sub];
  }
  return [];
}

/** One visible row of the flattened tree. */
export interface LayerRow {
  node: LayerNode;
  depth: number;
  open: boolean;
}

/**
 * The rows to render, top to bottom. A node is open when the designer opened it
 * (`opened`), or it is shallower than `DEFAULT_OPEN_DEPTH` and they didn't close it (`closed`).
 */
export function visibleRows(
  nodes: readonly LayerNode[],
  opened: ReadonlySet<string>,
  closed: ReadonlySet<string>,
  depth = 0,
  out: LayerRow[] = [],
): LayerRow[] {
  for (const node of nodes) {
    const open = node.children.length > 0 && (opened.has(node.id) || (depth < DEFAULT_OPEN_DEPTH && !closed.has(node.id)));
    out.push({ node, depth, open });
    if (open) visibleRows(node.children, opened, closed, depth + 1, out);
  }
  return out;
}

/** Text for a tree row's hover title: `<InvoiceTable> src/billing/InvoiceTable.tsx:12`. */
export function layerTitle(node: LayerNode): string {
  const m = /^(.+):(\d+):\d+$/.exec(node.usage ?? node.src);
  const where = m ? `${m[1]}:${m[2]}` : node.usage ?? node.src;
  return `<${node.component || node.tag}> ${where}`;
}

/** Where a filter query hit a node (#350). */
export interface LayerHit {
  /** `hidden`: kept by the "Hidden only" filter (#496) with no query. */
  field: "name" | "tag" | "text" | "file" | "hidden";
  /** The matched range in the row's label, for highlighting; null when the hit isn't in the label. */
  range: [number, number] | null;
  /** For a hit in `node.text` outside the label (a component's caption): the matched range in `node.text`. */
  textRange?: [number, number];
}

/** The file part of `src/billing/InvoiceTable.tsx:12:5`. */
const fileOf = (loc: string | undefined): string => (loc ?? "").replace(/(:\d+){1,2}$/, "");

/**
 * Whether `query` finds `node` (#350), case-insensitively: a component's name, an element's tag, the
 * row's visible text (its label, or `node.text`: the first ~40 chars of the element's text, so
 * "Overdue" finds a `StatusPill` row), or its source file. Files are only searched when the query
 * looks like one (has a `.` or `/`), since every element inside `InvoiceTable.tsx` would otherwise
 * match "InvoiceTable".
 */
export function layerHit(node: LayerNode, query: string): LayerHit | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const label = node.label.toLowerCase();
  const at = label.indexOf(q);
  const range: [number, number] | null = at >= 0 ? [at, at + q.length] : null;
  if (node.kind === "component" && node.component.toLowerCase().includes(q)) return { field: "name", range };
  if (node.tag.toLowerCase().includes(q)) return { field: "tag", range };
  if (range) return { field: "text", range };
  const tat = (node.text ?? "").toLowerCase().indexOf(q);
  if (tat >= 0) return { field: "text", range: null, textRange: [tat, tat + q.length] };
  if (/[./]/.test(q) && [node.src, node.usage].some((s) => fileOf(s).toLowerCase().includes(q))) return { field: "file", range: null };
  return null;
}

/** One row of a filtered tree: `hit` is null for an ancestor kept only to show where a match sits. */
export interface FilteredRow extends LayerRow {
  hit: LayerHit | null;
}

/**
 * The rows to render while filtering (#350): every match plus its ancestors, all open, in tree
 * order. `matches` are the matching node ids, top to bottom (↑/↓ steps through them).
 * A hit only in `node.text` counts on the innermost row holding it: a `<tr>`/`<td>` whose text
 * includes "Overdue" because its `StatusPill` does stays as context, so Enter selects the pill.
 * `only` (#496, "Hidden only"): only the nodes it keeps can match; with an empty query, every one it keeps does.
 */
export function filterRows(
  nodes: readonly LayerNode[],
  query: string,
  only?: (node: LayerNode) => boolean,
): { rows: FilteredRow[]; matches: string[] } {
  const rows: FilteredRow[] = [];
  const matches: string[] = [];
  const q = query.trim() !== "";
  const walk = (list: readonly LayerNode[], depth: number): boolean => {
    let any = false;
    for (const node of list) {
      const at = rows.length;
      // "Hidden only" (#496): `only` narrows the matches to the nodes it keeps (a query narrows them further).
      let hit: LayerHit | null = only && !only(node) ? null : q ? layerHit(node, query) : only ? { field: "hidden", range: null } : null;
      const m = matches.length;
      if (hit) matches.push(node.id);
      rows.push({ node, depth, open: false, hit });
      const kids = walk(node.children, depth + 1);
      if (kids) rows[at]!.open = true;
      if (hit?.textRange && matches.length > m + 1) {
        // A descendant matched too: this row's text is theirs.
        matches.splice(m, 1);
        hit = rows[at]!.hit = null;
      }
      if (!hit && !kids) rows.length = at;
      else any = true;
    }
    return any;
  };
  walk(nodes, 0);
  return { rows, matches };
}

/** The node's parent's children (the top-level list for a root), or null when `id` isn't in the tree. */
export function layerSiblings(nodes: readonly LayerNode[], id: string): readonly LayerNode[] | null {
  if (nodes.some((n) => n.id === id)) return nodes;
  for (const n of nodes) {
    const sub = layerSiblings(n.children, id);
    if (sub) return sub;
  }
  return null;
}

const siteOfNode = (n: LayerNode): string => n.usage ?? n.src;

/**
 * Layers drag to reorder (#418): move `sourceId` `where` (before/after) its sibling `targetId`, as the
 * `inspa:reorder-preview` the canvas drag sends (#340). Null when the two rows don't share a parent (cross-parent
 * moves are out of scope), when they're the same row, or when the drop wouldn't change the order.
 */
export function layerMove(
  nodes: readonly LayerNode[],
  sourceId: string,
  targetId: string,
  where: "before" | "after",
  via: "drag" | "key" = "drag",
): ReorderPreviewMessage | null {
  if (sourceId === targetId) return null;
  const sibs = layerSiblings(nodes, sourceId);
  if (!sibs) return null;
  const from = sibs.findIndex((n) => n.id === sourceId);
  const to = sibs.findIndex((n) => n.id === targetId);
  if (to < 0) return null;
  if ((where === "before" && to === from + 1) || (where === "after" && to === from - 1)) return null;
  const source = sibs[from]!;
  const target = sibs[to]!;
  const site = siteOfNode(target);
  return {
    type: "inspa:reorder-preview",
    version: PROTOCOL_VERSION,
    src: source.src,
    ...(source.usage ? { usage: source.usage } : {}),
    component: source.component,
    tag: source.tag,
    ...(where === "before" ? { beforeSrc: site } : { afterSrc: site }),
    siblingComponent: target.component,
    via,
    ...(site === siteOfNode(source) ? { list: true } : {}),
    // #1754: both rows' places as the page proved them in the tree it sent.
    ...(source.tokens || target.tokens ? { tokens: { ...source.tokens, ...target.tokens } } : {}),
  };
}

/** Alt+Shift+↑/↓ on a Layers row (#418): move it one sibling up (-1) or down (1); null at either end. */
export function layerStep(nodes: readonly LayerNode[], id: string, dir: -1 | 1): ReorderPreviewMessage | null {
  const sibs = layerSiblings(nodes, id);
  if (!sibs) return null;
  const i = sibs.findIndex((n) => n.id === id);
  const next = sibs[i + dir];
  if (!next) return null;
  return layerMove(nodes, id, next.id, dir < 0 ? "before" : "after", "key");
}
