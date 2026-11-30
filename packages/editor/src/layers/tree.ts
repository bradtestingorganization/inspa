/**
 * The Layers panel's tree (master doc › E08 Panels, PN-4): the selected screen's `inspa:tree` (LayerNode in
 * @inspa/protocol) turned into the rows the panel draws. Pure; unit-tested in tree.test.ts.
 *
 * - `flatten` walks the tree in document order and keeps a node's children only when it is open, each row with its
 *   depth (12 px a level, `--v-depth`).
 * - `searchTree` keeps the matches and their ancestors, and says which rows are hits.
 * - `refOfNode` / `nodeOfRef` join a row to the canvas selection: an element is its source location and which of the
 *   elements written there it is (`nth`, in document order), exactly as the overlay store keys it (overlay/selection.ts).
 * - `pathTo` is the ancestors to open so the selection's row shows.
 *
 * Conditional parts ("EmptyState when empty", in italics) need a condition the tree doesn't carry yet: no LayerNode
 * field says it, so none are drawn (#548).
 */
import type { LayerNode } from "@inspa/protocol";

export interface LayerRow {
  node: LayerNode;
  depth: number;
  /** It has children (a twisty). */
  parent: boolean;
  open: boolean;
  /** The row's parent id, for ← (SY-2). */
  parentId: string | null;
  /** A search hit (marked). */
  hit: boolean;
}

/** The row's words: the component's name, else the tag; text a row only shows quoted. */
export function rowName(n: LayerNode): string {
  if (n.kind === "component") return n.component || n.label;
  return n.tag || n.label;
}

/** Quoted text ("Globex Corporation"), for an element that shows text and has no children of its own. */
export function rowText(n: LayerNode): string | null {
  return n.text && !n.children.length ? `"${n.text}"` : null;
}

/** Every node in document order (pre-order), with its parent. */
export function walk(nodes: readonly LayerNode[], visit: (n: LayerNode, parent: LayerNode | null, depth: number) => void): void {
  const go = (list: readonly LayerNode[], parent: LayerNode | null, depth: number) => {
    for (const n of list) {
      visit(n, parent, depth);
      go(n.children, n, depth + 1);
    }
  };
  go(nodes, null, 0);
}

/** The ids of `id`'s ancestors, outermost first; null when `id` isn't in the tree. */
export function pathTo(nodes: readonly LayerNode[], id: string): string[] | null {
  const trail: string[] = [];
  const go = (list: readonly LayerNode[]): boolean => {
    for (const n of list) {
      if (n.id === id) return true;
      trail.push(n.id);
      if (go(n.children)) return true;
      trail.pop();
    }
    return false;
  };
  return go(nodes) ? trail : null;
}

/** The rows to draw: open nodes show their children. With `keep`, only those ids show (a search) and all are open. */
export function flatten(nodes: readonly LayerNode[], open: ReadonlySet<string>, search?: { keep: ReadonlySet<string>; hits: ReadonlySet<string> }): LayerRow[] {
  const rows: LayerRow[] = [];
  const go = (list: readonly LayerNode[], depth: number, parentId: string | null) => {
    for (const n of list) {
      if (search && !search.keep.has(n.id)) continue;
      const kids = search ? n.children.filter((c) => search.keep.has(c.id)) : n.children;
      const isOpen = kids.length > 0 && (search ? true : open.has(n.id));
      rows.push({ node: n, depth, parent: kids.length > 0, open: isOpen, parentId, hit: !!search?.hits.has(n.id) });
      if (isOpen) go(n.children, depth + 1, n.id);
    }
  };
  go(nodes, 0, null);
  return rows;
}

/** Whether `n` matches `query` (case-insensitive, in its name, label or text). */
export function matches(n: LayerNode, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return false;
  return [rowName(n), n.label, n.text ?? ""].some((s) => s.toLowerCase().includes(q));
}

/**
 * "Find a layer": the hits, and every node to keep (the hits and their ancestors). Null for an empty query, unless
 * `only` narrows it ("Hidden": just the nodes it says yes to, whatever the query, which then narrows them further).
 */
export function searchTree(nodes: readonly LayerNode[], query: string, only?: (n: LayerNode) => boolean): { keep: Set<string>; hits: Set<string> } | null {
  if (!query.trim() && !only) return null;
  const keep = new Set<string>();
  const hits = new Set<string>();
  const go = (list: readonly LayerNode[], trail: string[]) => {
    for (const n of list) {
      if ((!only || only(n)) && (!query.trim() ? !!only : matches(n, query))) {
        hits.add(n.id);
        keep.add(n.id);
        for (const a of trail) keep.add(a);
      }
      go(n.children, [...trail, n.id]);
    }
  };
  go(nodes, []);
  return { keep, hits };
}

/** A node as the overlay store keys an element: its source and which of the nodes written there it is. */
export function refOfNode(nodes: readonly LayerNode[], id: string): { src: string; nth: number } | null {
  let found: { src: string; nth: number } | null = null;
  const seen = new Map<string, number>();
  walk(nodes, (n) => {
    if (found) return;
    const nth = seen.get(n.src) ?? 0;
    seen.set(n.src, nth + 1);
    if (n.id === id) found = { src: n.src, nth };
  });
  return found;
}

/** The node the overlay's element `{src, nth}` is, or null. */
export function nodeOfRef(nodes: readonly LayerNode[], src: string, nth: number): LayerNode | null {
  let found: LayerNode | null = null;
  let k = 0;
  walk(nodes, (n) => {
    if (found || n.src !== src) return;
    if (k === nth) found = n;
    k++;
  });
  return found;
}

/** A search hit's text split for `<mark>`. */
export function markParts(text: string, query: string): { text: string; hit: boolean }[] {
  const q = query.trim().toLowerCase();
  const at = q ? text.toLowerCase().indexOf(q) : -1;
  if (at < 0) return [{ text, hit: false }];
  return [
    { text: text.slice(0, at), hit: false },
    { text: text.slice(at, at + q.length), hit: true },
    { text: text.slice(at + q.length), hit: false },
  ].filter((p) => p.text);
}

/** The node's parent's children (the top-level list for a root), or null when `id` isn't in the tree. */
export function siblingsOf(nodes: readonly LayerNode[], id: string): readonly LayerNode[] | null {
  if (nodes.some((n) => n.id === id)) return nodes;
  for (const n of nodes) {
    const sub = siblingsOf(n.children, id);
    if (sub) return sub;
  }
  return null;
}

const siteOf = (n: LayerNode): string => n.usage ?? n.src;

/** What `POST /api/move` takes to move a row `where` its sibling. */
export interface MoveRequest {
  src: string;
  target: string;
  where: "before" | "after";
  /** Rows of a list (`.map`) share a place: moving one would move every item, so the panel says so instead. */
  list: boolean;
}

/**
 * Drag a row to reorder (OV-8; classic #418): move `sourceId` `where` (before or after) its sibling `targetId`. Null
 * when the rows don't share a parent (cross-parent moves are out of scope), are the same row, or the drop wouldn't
 * change the order. The places are the ones the page proved in the tree it sent (`tokens`), when it could.
 */
export function moveRequest(nodes: readonly LayerNode[], sourceId: string, targetId: string, where: "before" | "after"): MoveRequest | null {
  if (sourceId === targetId) return null;
  const sibs = siblingsOf(nodes, sourceId);
  if (!sibs) return null;
  const from = sibs.findIndex((n) => n.id === sourceId);
  const to = sibs.findIndex((n) => n.id === targetId);
  if (to < 0) return null;
  if ((where === "before" && to === from + 1) || (where === "after" && to === from - 1)) return null;
  const source = sibs[from]!;
  const target = sibs[to]!;
  const tokens = { ...source.tokens, ...target.tokens };
  const proven = (place: string) => {
    const token = tokens[place];
    return typeof token === "string" && token.startsWith(`${place}#`) ? token : place;
  };
  return { src: proven(siteOf(source)), target: proven(siteOf(target)), where, list: siteOf(target) === siteOf(source) };
}

/** Alt+Shift+↑ or ↓ on a row: one sibling up (-1) or down (1); null at either end. */
export function stepRequest(nodes: readonly LayerNode[], id: string, dir: -1 | 1): MoveRequest | null {
  const sibs = siblingsOf(nodes, id);
  const next = sibs?.[sibs.findIndex((n) => n.id === id) + dir];
  return next ? moveRequest(nodes, id, next.id, dir < 0 ? "before" : "after") : null;
}
