/**
 * Select matching count (#279; master doc › E08 Panels › PN-4 Layers, E06 OV-3 chip "3 like this"), moved from
 * `packages/ui/src/matchingCount.ts` (closed PR #286) with no behaviour change. Select matching card (C04 Layers pane): how far "Select matching" (#445) reaches before you
 * click it, "3 StatusPills on this screen, 11 across the app".
 *
 * "On this screen" counts what the first press selects, from the layers tree the panel already has:
 * every node with the selection's source location and call site (the overlay's `line` scope,
 * `packages/overlay/src/matching.ts`). "Across the app" is the component's use count the editor already
 * fetches by the component's name (`api.usages`, `GET /api/usages?component=<Name>`), whether or not the
 * selected instance carries a call-site attribute; it is left out when unknown, for a plain element (the
 * count is a component's), or when the tree was truncated (then the screen count isn't known either).
 * Never guessed. Pure; unit-tested in matchingCount.test.ts.
 */
import type { LayerNode } from "@inspa/protocol";
import { nodeOfRef } from "./tree.js";

/**
 * Simple's name for a selection (#31): `StatCard` → `Stat card`, `HTMLPreview` → `HTML preview`. Mirrors `plainName` in
 * `packages/ui/src/protocol.ts` (the editor can't import @inspa/ui); the OV-3 chip can use it in Simple.
 */
export function plainName(component: string): string {
  const words = component
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_-]+/)
    .filter(Boolean);
  if (!words.length) return component;
  return words.map((w, i) => (i === 0 || /^[A-Z0-9]+$/.test(w) ? w : w.toLowerCase())).join(" ");
}

export interface MatchingCount {
  /** Nodes on this screen the first press selects (the selection included). */
  onScreen: number;
  /** Every instance of the component on this screen (any call site); equals `onScreen` for a plain element. */
  component: number;
  /** The component's uses across the app, when known. */
  acrossApp?: number;
  /** The selection is a component's row (the tree's `component` kind). */
  isComponent: boolean;
  /** The component (or, for a plain element, the tag). */
  name: string;
}

function find(nodes: readonly LayerNode[], id: string): LayerNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    const hit = find(n.children, id);
    if (hit) return hit;
  }
  return null;
}

function walk(nodes: readonly LayerNode[], visit: (n: LayerNode) => void): void {
  for (const n of nodes) {
    visit(n);
    walk(n.children, visit);
  }
}

/** The component the selected layer row is (its name, for the uses count), or null for a plain element or no selection. */
export function matchingComponent(tree: readonly LayerNode[] | null, selectedId: string | null): string | null {
  const sel = tree && selectedId ? find(tree, selectedId) : null;
  return sel && sel.kind === "component" && sel.component ? sel.component : null;
}

/** The selection's matches in `tree`; null when nothing is selected, it isn't in the tree, or the tree was truncated. */
export function matchingCount(
  tree: readonly LayerNode[] | null,
  selectedId: string | null,
  opts: { uses?: number | undefined; truncated?: boolean | undefined } = {},
): MatchingCount | null {
  if (!tree || !selectedId || opts.truncated) return null;
  const sel = find(tree, selectedId);
  if (!sel || !sel.src) return null;
  const usage = sel.usage ?? "";
  let onScreen = 0;
  let component = 0;
  walk(tree, (n) => {
    if (n.src !== sel.src) return;
    component++;
    if ((n.usage ?? "") === usage) onScreen++;
  });
  const isComponent = sel.kind === "component" && !!sel.component;
  const out: MatchingCount = { onScreen, component, isComponent, name: isComponent ? sel.component : sel.tag };
  // The uses count is a component's (its call sites across the app): it says nothing about a plain element.
  if (isComponent && opts.uses !== undefined) out.acrossApp = opts.uses;
  return out;
}

const plural = (n: number, word: string) => (n === 1 ? word : `${word}s`);

/**
 * The card's line: "3 StatusPills on this screen, 11 across the app" (a component), "3 matching <button>s
 * on this screen" (a plain element). `filePaths` false (Simple, #31): the plain name the selection chip
 * shows, no brackets ("3 Status pills…", "3 matching buttons…").
 */
export function matchingText(c: MatchingCount, filePaths = true): string {
  const n = c.onScreen;
  const where = `${n} ${c.isComponent ? "" : "matching "}`;
  const name = c.isComponent ? (filePaths ? c.name : plainName(c.name)) : filePaths ? `<${c.name}>` : c.name;
  const app = c.acrossApp !== undefined ? `, ${c.acrossApp} across the app` : "";
  return `${where}${plural(n, name)} on this screen${app}`;
}

/**
 * The one like-this count (#1191, master doc › V3-03 Selection, T-SEL-08; audit #1156 saw 11 in the bar, 12 in the
 * inspector): how many elements a Like this edit changes, so "Like this · n" in the selection bar, the ⌘⇧A tab count,
 * the overlay's announcement and the inspector's Applies to all say the same number.
 *
 * It includes the selected element, and counts every instance on the screen with the selection's source location
 * and call site (`usage`), from the frame's layers tree, which lists every instance, not only the ones inside the
 * frame's viewport (the overlay's box tree does, so it can only draw rings for those). Null when it isn't known: no
 * tree, a truncated tree, or the selection not in it. Never guessed.
 */
export function likeThisCount(
  tree: { nodes: readonly LayerNode[]; truncated?: boolean | undefined } | null | undefined,
  el: { src: string; nth?: number | undefined; usage?: string | undefined },
): number | null {
  if (!tree || tree.truncated || !el.src) return null;
  // The call site the selection carries; without one, the one its row in the tree has (the nth with its source).
  const usage = el.usage ?? (el.nth !== undefined ? nodeOfRef(tree.nodes, el.src, el.nth)?.usage : undefined) ?? "";
  let n = 0;
  walk(tree.nodes, (x) => {
    if (x.src === el.src && (x.usage ?? "") === usage) n++;
  });
  return n > 0 ? n : null;
}
