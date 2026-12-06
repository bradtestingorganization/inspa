/**
 * Context menus (master doc › E12 Surfaces, SF-3): one menu, 248 px, 28 px rows, keys in mono on the right, type to
 * filter, arrow keys. Each target (the empty canvas, a rail row, an element, a frame header) registers its items;
 * the element and frame menus get their verbs with #487 and #560. An item with no handler yet is left out, never
 * shown disabled, and a menu item and its button share a name and a key.
 */
export type MenuTarget = "canvas" | "rail-row" | "element" | "frame" | (string & {});

export interface MenuItem {
  id: string;
  label: string;
  /** The key that does the same without the menu, as shown ("⇧1"). */
  keys?: string;
  /** Starts a new group: a separator goes above it. */
  group?: boolean;
  /** Danger action: placed last after a separator. */
  danger?: boolean;
  /** Nested submenu items (MO-SF-3). */
  children?: readonly MenuItem[];
  /** Left out when missing (no handler yet, unless children provide actions). */
  run?: (() => void) | undefined;
}

/** Runnable submenu entries of `item` (MO-SF-3). */
export function submenuItems(item: MenuItem): MenuItem[] {
  return (item.children ?? []).filter((c) => typeof c.run === "function" || submenuItems(c).length > 0);
}

/** What a target's menu shows for the thing it opened on (a rail row's id, say). */
export type MenuItems = (context: unknown) => readonly MenuItem[];

const registry = new Map<MenuTarget, MenuItems>();

/** Registers (or replaces) a target's items; returns the unregister. */
export function registerMenu(target: MenuTarget, items: MenuItems | readonly MenuItem[]): () => void {
  const fn: MenuItems = typeof items === "function" ? items : () => items;
  registry.set(target, fn);
  return () => {
    if (registry.get(target) === fn) registry.delete(target);
  };
}

/** The items a target's menu shows: only those with a handler. */
export function menuItems(target: MenuTarget, context?: unknown): MenuItem[] {
  const fn = registry.get(target);
  return fn ? fn(context).filter((i) => typeof i.run === "function" || submenuItems(i).length > 0) : [];
}

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Type to filter: every word typed starts a word of the label, in any order; case and accents ignored. */
export function filterItems(items: readonly MenuItem[], query: string): MenuItem[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [...items];
  return items.filter((i) => {
    const label = fold(i.label).split(/[\s/·-]+/);
    return words.every((w) => label.some((l) => l.startsWith(w)));
  });
}

/** Arrow keys walk the shown items and wrap; -1 is nothing highlighted yet. */
export function stepIndex(at: number, count: number, dir: 1 | -1): number {
  if (count === 0) return -1;
  if (at < 0) return dir === 1 ? 0 : count - 1;
  return (at + dir + count) % count;
}

/**
 * The empty canvas's menu, in the board's order: Paste, Add a draft frame, Add a note, then Arrange by flow (and
 * Rearrange everything, once a frame was moved by hand since the last arrange), Show all
 * connectors, Show hidden connectors, Fit all. Only the ones given a handler show.
 */
export function emptyCanvasItems(h: {
  paste?: () => void;
  addDraft?: () => void;
  addNote?: () => void;
  arrange?: () => void;
  rearrange?: () => void;
  /** Crit deck… (P1-6): a review page of the selected screens, the picked flow's, or all. */
  critDeck?: () => void;
  showConnectors?: () => void;
  showHidden?: () => void;
  fitAll?: () => void;
}): MenuItem[] {
  return [
    { id: "paste", label: "Paste", keys: "⌘V", run: h.paste },
    { id: "draft", label: "Add a draft frame", keys: "D", run: h.addDraft },
    { id: "note", label: "Add a note", keys: "N", run: h.addNote },
    { id: "arrange", label: "Arrange by flow", group: true, run: h.arrange },
    { id: "rearrange", label: "Rearrange everything", run: h.rearrange },
    { id: "crit", label: "Crit deck…", run: h.critDeck },
    { id: "connectors", label: "Show connectors", keys: "⇧C", run: h.showConnectors },
    { id: "hidden", label: "Show hidden connectors", run: h.showHidden },
    { id: "fit", label: "Fit all", keys: "⇧1", run: h.fitAll },
  ];
}

/** The shown items, each with whether a separator goes above it: only between two shown items of different groups. */
export function withSeparators(items: readonly MenuItem[], all: readonly MenuItem[]): { item: MenuItem; sep: boolean }[] {
  const groupOf = new Map<string, number>();
  let g = 0;
  for (const i of all) {
    if (i.group) g++;
    groupOf.set(i.id, g);
  }
  return items.map((item, n) => ({ item, sep: n > 0 && groupOf.get(item.id) !== groupOf.get(items[n - 1]!.id) }));
}

/** V3-11 SF-2: how long typed letters build one type-ahead query. */
export const TYPE_AHEAD_MS = 500;

/**
 * Type-ahead (V3-11 SF-2, T-SF-05): the letters typed within 500 ms of each other make a query, and the highlight goes
 * to the first row whose label starts with it, searching from the row after the highlighted one when the query is one
 * repeated letter (so "r r r" walks the rows that start with r). No match keeps the highlight where it is.
 */
export function typeAhead(
  labels: readonly string[],
  state: { buffer: string; at: number },
  key: string,
  now: number,
  from: number,
): { index: number; buffer: string; at: number } {
  const k = key.toLowerCase();
  const buffer = now - state.at <= TYPE_AHEAD_MS ? state.buffer + k : k;
  const repeat = buffer.length > 1 && [...buffer].every((c) => c === k);
  const query = repeat ? k : buffer;
  const n = labels.length;
  const start = repeat || buffer.length === 1 ? from + 1 : from;
  for (let i = 0; i < n; i++) {
    const at = (((start + i) % n) + n) % n;
    if (fold(labels[at] ?? "").startsWith(query)) return { index: at, buffer, at: now };
  }
  return { index: from, buffer, at: now };
}

/** ↑ ↓ (V3-11 SF-2): the next row that can act, wrapping; -1 when none can. -1 as `at` starts at the first or last. */
export function stepEnabled(enabled: readonly boolean[], at: number, dir: 1 | -1): number {
  const n = enabled.length;
  for (let i = 1; i <= n; i++) {
    const next = at < 0 ? (dir === 1 ? i - 1 : n - i) : (((at + dir * i) % n) + n) % n;
    if (enabled[next]) return next;
  }
  return -1;
}
