/**
 * The Screens panel's rows (master doc › E08 Panels, PN-3), pure so they can be tested without a DOM: the order
 * (flows first, then every screen in flow order, then drafts), the filters (All, States, Drafts, Problems), the
 * search ("Find a screen") and where its hits are marked.
 *
 * "Flow order" is the order the links walk the screens; the panel passes the flows' steps (flows.ts `flowLinks`, FR-14)
 * first, then the links found in the code. "No manual order: the canvas is the order."
 *
 * Explore (FR-19, PF-Explore) lists the explore drafts: frames whose facts say `kind: "explore"`.
 */
import type { Arrow, Frame } from "../doc.js";
import type { MenuItem } from "../surfaces/menu.js";

/**
 * A Screens row's own menu (E12 SF-3): the same verbs as the row, with the same keys. Click or ↵ goes to the screen,
 * a double-click or the canvas's F focuses it, and ⇧-click adds it to (or takes it from) the selection.
 */
export function screenRowItems(h: { go?: () => void; focus?: () => void; toggleSelect?: () => void; inSelection: boolean }): MenuItem[] {
  return [
    { id: "go", label: "Go to", keys: "↵", run: h.go },
    { id: "focus", label: "Focus", keys: "F", run: h.focus },
    { id: "select", label: h.inSelection ? "Remove from selection" : "Add to selection", keys: "⇧ Click", group: true, run: h.toggleSelect },
  ];
}

export type ScreenFilter = "all" | "states" | "drafts" | "explore" | "problems" | "changed";

export const SCREEN_FILTERS: readonly { id: ScreenFilter; label: string }[] = Object.freeze([
  { id: "all", label: "All" },
  { id: "states", label: "States" },
  { id: "drafts", label: "Drafts" },
  { id: "explore", label: "Explore" },
  { id: "problems", label: "Problems" },
]);

/**
 * "Only changed" (PN-3, #1378): the screens whose page the session changed. It is not one of the pills until something
 * has changed (the panel adds it then), so the row of filters stays the board's.
 */
export const CHANGED_FILTER: { id: ScreenFilter; label: string } = { id: "changed", label: "Changed" };

export interface ScreenRow {
  frame: Frame;
  group: "screens" | "drafts";
  /** On the right: the route, the state count, "draft", or the problem. */
  detail: string;
  /** The screen can't render: its detail shows in danger (`.r--err`). */
  problem: boolean;
  /** How many states the screen has (0 until frames carry their states, slice 2's FR-3). */
  states: number;
  /** An explore draft (FR-19): kept outside the files until Make it real. */
  explore: boolean;
  /** The session changed this screen's page (present/changed.ts); set only when it did. */
  changed?: boolean;
}

/**
 * The screens (not drafts) in flow order: each chain of flow arrows from where it starts, following each frame's
 * arrows in the doc's order, then any screen only reached round a loop, then the screens on no arrow in the doc's
 * order. Drafts follow, in the doc's order.
 */
export function screenOrder(frames: readonly Frame[], arrows: readonly Arrow[]): { screens: Frame[]; drafts: Frame[] } {
  const live = frames.filter((f) => !f.draft);
  const drafts = frames.filter((f) => f.draft);
  const byId = new Map(live.map((f) => [f.id, f]));
  const out = new Map<string, string[]>();
  const into = new Set<string>();
  const onArrow: string[] = [];
  const seenOnArrow = new Set<string>();
  for (const a of arrows) {
    if (!byId.has(a.from) || !byId.has(a.to) || a.from === a.to) continue;
    (out.get(a.from) ?? out.set(a.from, []).get(a.from)!).push(a.to);
    into.add(a.to);
    for (const id of [a.from, a.to]) {
      if (seenOnArrow.has(id)) continue;
      seenOnArrow.add(id);
      onArrow.push(id);
    }
  }
  const order: Frame[] = [];
  const done = new Set<string>();
  const walk = (start: string) => {
    const stack = [start];
    while (stack.length) {
      const id = stack.pop()!;
      if (done.has(id)) continue;
      done.add(id);
      order.push(byId.get(id)!);
      const next = out.get(id) ?? [];
      for (let i = next.length - 1; i >= 0; i--) if (!done.has(next[i]!)) stack.push(next[i]!);
    }
  };
  for (const id of onArrow) if (!into.has(id)) walk(id);
  for (const id of onArrow) walk(id);
  for (const f of live) if (!done.has(f.id)) order.push(f);
  return { screens: order, drafts };
}

/** What a row says on the right, and whether it is a problem. */
function detailOf(f: Frame, simple: boolean): { detail: string; problem: boolean } {
  if (f.crashed) return { detail: "won't load", problem: true };
  if (f.draft) return { detail: "draft", problem: false };
  // Simple has no routes (SY-3): the name says it.
  return { detail: simple ? "" : f.route || "/", problem: false };
}

/** What the host's frame facts say of a frame, for the rows: how many states it has, and whether it is an explore draft. */
export type RowFacts = (id: string) => { states: number; explore: boolean; changed?: boolean } | null;

export function screenRows(frames: readonly Frame[], arrows: readonly Arrow[], simple = false, facts?: RowFacts): ScreenRow[] {
  const { screens, drafts } = screenOrder(frames, arrows);
  const row = (frame: Frame, group: ScreenRow["group"]): ScreenRow => {
    const f = facts?.(frame.id);
    return { frame, group, states: f?.states ?? 0, explore: f?.explore ?? false, ...(f?.changed ? { changed: true } : {}), ...detailOf(frame, simple) };
  };
  return [...screens.map((f) => row(f, "screens")), ...drafts.map((f) => row(f, "drafts"))];
}

/**
 * Whether the canvas shows the options that lost a pick (E04 FR-9, E11 RN-8: "hidden unless Screens › Drafts is on").
 * They are explore drafts (FR-19), so the Explore filter, which lists them, shows them too.
 */
export function showsRejected(filter: ScreenFilter): boolean {
  return filter === "drafts" || filter === "explore";
}

export function matchesFilter(r: ScreenRow, filter: ScreenFilter): boolean {
  switch (filter) {
    case "states":
      return r.states > 1;
    // Explore drafts are drafts too (Terms), and Drafts is what brings the rejected ones onto the canvas (RN-8).
    case "drafts":
      return r.group === "drafts" || r.explore;
    case "explore":
      return r.explore;
    case "problems":
      return r.problem;
    case "changed":
      return !!r.changed;
    default:
      return true;
  }
}

const norm = (s: string) => s.trim().toLowerCase();

/** A search hit: the query in the name or in the route (case and surrounding spaces ignored). */
export function matchesQuery(r: ScreenRow, query: string): boolean {
  const q = norm(query);
  if (!q) return true;
  return r.frame.name.toLowerCase().includes(q) || (!!r.detail && r.detail.toLowerCase().includes(q));
}

export function visibleRows(rows: readonly ScreenRow[], filter: ScreenFilter, query: string): ScreenRow[] {
  return rows.filter((r) => matchesFilter(r, filter) && matchesQuery(r, query));
}

/** How many rows each filter keeps (the pills' counts: "Drafts 3", "Problems 1"). */
export function filterCounts(rows: readonly ScreenRow[]): Record<Exclude<ScreenFilter, "changed">, number> {
  const c: Record<Exclude<ScreenFilter, "changed">, number> = { all: rows.length, states: 0, drafts: 0, explore: 0, problems: 0 };
  for (const r of rows) {
    if (matchesFilter(r, "states")) c.states++;
    if (matchesFilter(r, "drafts")) c.drafts++;
    if (r.explore) c.explore++;
    if (matchesFilter(r, "problems")) c.problems++;
  }
  return c;
}

export interface Segment {
  text: string;
  hit: boolean;
}

/** `text` cut into the parts the query hits (each drawn in a <mark>) and the parts between. */
export function markSegments(text: string, query: string): Segment[] {
  const q = norm(query);
  if (!q || !text) return text ? [{ text, hit: false }] : [];
  const lower = text.toLowerCase();
  const out: Segment[] = [];
  let at = 0;
  for (let i = lower.indexOf(q); i !== -1; i = lower.indexOf(q, i + q.length)) {
    if (i > at) out.push({ text: text.slice(at, i), hit: false });
    out.push({ text: text.slice(i, i + q.length), hit: true });
    at = i + q.length;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out;
}

/** The words of the panel's state when nothing is listed: no screens at all, or none the filter and search keep. */
export function noRowsText(filter: ScreenFilter, query: string, simple = false): { title: string; body: string } {
  const what = simple ? "pages" : "screens";
  if (norm(query)) return { title: `No ${what} match “${query.trim()}”`, body: "Try another name or route." };
  switch (filter) {
    case "states":
      return { title: `No ${what} with states yet`, body: "Screens with more than one state show here." };
    case "drafts":
      return { title: "No drafts", body: "Drafts you start show here." };
    case "explore":
      return { title: "No explore drafts", body: "Takes you explore show here." };
    case "problems":
      return { title: "No problems", body: `Every ${simple ? "page" : "screen"} loads.` };
    case "changed":
      return { title: `No ${what} changed`, body: "Screens this session changed show here." };
    default:
      return { title: `No ${what} yet`, body: "" };
  }
}
