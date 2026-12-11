/**
 * Shell-aware selection (master doc › Canvas screens › PM-Specs-SR, SR-4; research screen-routing.md §3.4): a press on
 * a screen's blank area selects the screen, not the app shell around it. The shell is what every route draws: the
 * `<div class="app">`, the `<main>` and the Sidebar written in App.tsx or a layout. Selecting one of those by accident
 * edits every screen at once, so a plain press on one selects the screen; ⌘-click still reaches it on purpose, and its
 * chip says "on every screen".
 *
 * Pure, so it is unit tested directly. The classification of a frame's tree is computed once per tree and shell set
 * (`shellNodes`), and the hit test only looks it up: hover stays arithmetic on the cached tree (OV-1).
 */
import type { BoxTree } from "./hit.js";

/** What the chip adds to a shell element reached by ⌘-click. */
export const ON_EVERY_SCREEN = "on every screen";

/** The file of a `data-inspa-src` (`src/App.tsx:42:7` is `src/App.tsx`); a path with no position is itself. */
export function fileOf(src: string): string {
  return src.replace(/:\d+(?::\d+)?$/, "");
}

/**
 * The shell files: the files present on every live route frame, from each frame's `inspa:page-srcs` (one entry per
 * route: two frames of the same route say nothing about what is shared). Only with two or more routes reporting:
 * a lone frame's files are all "on every screen" and would make the whole page shell, so one frame is never classified
 * from itself. Until then, the static `layouts` from `GET /api/routes` (SR-1) stand in.
 */
export function shellFiles(srcsByFrame: Readonly<Record<string, readonly string[]>>, layouts: readonly string[] = []): ReadonlySet<string> {
  const lists = Object.values(srcsByFrame).filter((l) => l.length > 0);
  if (lists.length < 2) return new Set(layouts.map(fileOf).filter(Boolean));
  let shared = new Set(lists[0]!.map(fileOf));
  for (const l of lists.slice(1)) {
    const files = new Set(l.map(fileOf));
    shared = new Set([...shared].filter((f) => files.has(f)));
    if (!shared.size) break;
  }
  return shared;
}

/**
 * The shell elements of one frame's tree, as node indexes. A frame's own elements are those written in a file outside
 * the shell; the page sits inside the nearest element that holds all of them, widened to the app root's file (`<main>`
 * in ledgerly, not the Card the page wraps its table in). An element is
 * shell when it is written in a shell file and is not inside that element: so `<main>` itself, the app's root and the
 * Sidebar are shell, while a PageHeader or a Card the page draws (shared files, but inside `<main>`) are the page's.
 * A frame with no own elements (a placeholder screen with no page of its own) is all shell.
 */
export function shellNodes(tree: BoxTree, shell: ReadonlySet<string>): ReadonlySet<number> {
  const out = new Set<number>();
  if (!shell.size || !tree.nodes.length) return out;
  const isShellFile = (i: number) => {
    const src = tree.nodes[i]!.box.src;
    return !!src && shell.has(fileOf(src));
  };
  // The nearest common ancestor of the own elements (inclusive): the page's slot.
  let slot: number[] | null = null;
  for (const n of tree.nodes) {
    if (!n.box.src || isShellFile(n.i)) continue;
    const chain: number[] = [];
    for (let k: number | null = n.i; k !== null; k = tree.nodes[k]!.parent) chain.unshift(k);
    if (!slot) slot = chain;
    else {
      let d = 0;
      while (d < slot.length && d < chain.length && slot[d] === chain[d]) d++;
      slot = slot.slice(0, d);
    }
  }
  // Shared components the page wraps its content in (a Card) are the page's too: the slot is the deepest element on
  // that path written in the same file as the app's root (ledgerly's <main> in App.tsx), else the common ancestor.
  let lca: number | null = null;
  if (slot && slot.length) {
    const rootFile = fileOf(tree.nodes[slot[0]!]!.box.src ?? "");
    lca = slot[slot.length - 1]!;
    for (let d = slot.length - 1; d >= 0; d--) {
      if (fileOf(tree.nodes[slot[d]!]!.box.src ?? "") === rootFile) {
        lca = slot[d]!;
        break;
      }
    }
  }
  const inSlot = (i: number) => {
    if (lca === null) return false;
    for (let k = tree.nodes[i]!.parent; k !== null; k = tree.nodes[k]!.parent) if (k === lca) return true;
    return false;
  };
  // Own elements exist but share no ancestor (two root-level pages): nothing is classified, to stay safe.
  if (slot && !slot.length) return out;
  for (const n of tree.nodes) if (isShellFile(n.i) && !inSlot(n.i)) out.add(n.i);
  return out;
}

/**
 * A cache of `shellNodes` per tree, for the current shell set: computed on the first hit in a tree, then looked up.
 * A new shell set (a frame reported its srcs) starts the cache again.
 */
export function createShellCache() {
  let shell: ReadonlySet<string> = new Set();
  let byTree = new WeakMap<BoxTree, ReadonlySet<number>>();
  return {
    set(next: ReadonlySet<string>) {
      if (next.size === shell.size && [...next].every((f) => shell.has(f))) return;
      shell = next;
      byTree = new WeakMap();
    },
    /** Is node `i` of `tree` a shell element? */
    has(tree: BoxTree, i: number): boolean {
      if (!shell.size) return false;
      let nodes = byTree.get(tree);
      if (!nodes) {
        nodes = shellNodes(tree, shell);
        byTree.set(tree, nodes);
      }
      return nodes.has(i);
    },
  };
}
