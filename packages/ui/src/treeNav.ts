/**
 * Keyboard tree navigation (#504), Figma-style: Enter selects the first child, Shift+Enter or `\`
 * selects the parent, Tab / Shift+Tab select the next / previous sibling (wrapping around).
 * Pure: works on the Layers tree (`inspa:tree`) and returns the node to select, which the
 * workspace then selects through the same path a Layers row click uses.
 */
import { layerPath, layerSiblings } from "./layers.js";
import type { LayerNode } from "./protocol.js";

export type TreeNavDir = "parent" | "first-child" | "next-sibling" | "prev-sibling";

/** The node to select, or a short hint when the move has nowhere to go. */
export type TreeNavResult = { id: string } | { hint: string };

const nameOf = (n: LayerNode): string => `<${n.component || n.tag}>`;

/** Where `dir` goes from `id` in the tree. Parent stops at the page root; siblings wrap around. */
export function treeNavTarget(nodes: readonly LayerNode[], id: string | null, dir: TreeNavDir): TreeNavResult {
  const path = layerPath(nodes, id);
  const node = path[path.length - 1];
  if (!node) return { hint: "Select an element first" };
  if (dir === "first-child") {
    const child = node.children[0];
    return child ? { id: child.id } : { hint: `${nameOf(node)} has no children` };
  }
  if (dir === "parent") {
    const parent = path[path.length - 2];
    return parent ? { id: parent.id } : { hint: `${nameOf(node)} is already at the top of the page` };
  }
  const sibs = layerSiblings(nodes, node.id) ?? [node];
  if (sibs.length < 2) return { hint: `${nameOf(node)} has no siblings` };
  const at = sibs.findIndex((n) => n.id === node.id);
  const step = dir === "next-sibling" ? 1 : -1;
  return { id: sibs[(at + step + sibs.length) % sibs.length]!.id };
}

/** The shortcut ids that move through the tree, and the direction each one goes. */
export const TREE_NAV_DIRS = {
  "select-child": "first-child",
  "select-parent": "parent",
  "select-next": "next-sibling",
  "select-prev": "prev-sibling",
} as const satisfies Record<string, TreeNavDir>;

export type TreeNavShortcut = keyof typeof TREE_NAV_DIRS;

export const isTreeNavShortcut = (id: string): id is TreeNavShortcut => id in TREE_NAV_DIRS;

interface TargetLike {
  tagName?: string;
  isContentEditable?: boolean;
  closest?: (sel: string) => unknown;
}

/**
 * Whether a tree-navigation key pressed on `target` may move the selection. Never while typing
 * (input, textarea, select, contenteditable). Enter and Tab also keep their usual meaning on a
 * focused button, link or other control (activate it, move focus), so they only navigate from the
 * page itself, the canvas frame, or a key the overlay forwarded (no target); `\` works anywhere
 * outside a text field.
 */
export function treeNavAllowed(target: unknown, key: string): boolean {
  const t = target as TargetLike | null | undefined;
  if (!t || !t.tagName) return true;
  if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable) return false;
  if (key === "\\") return true;
  return t.tagName === "BODY" || t.tagName === "HTML" || t.tagName === "IFRAME";
}
