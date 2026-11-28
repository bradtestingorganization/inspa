/**
 * A session-level prompt plans first (#1358, ui-revamp §11.4). Pure: which screens a prompt from
 * the canvas home would change, the file found for each, and what the bar says when it lands.
 *
 * **How it runs** (the simplest correct way, documented here because the hook in
 * `./sessionPrompt.tsx` follows it):
 *
 * 1. The plan is every page on the canvas, once (two screens of one route at two viewports are one
 *    page). It never guesses which screens the words mean (§11.3): all are ticked and the designer
 *    unticks.
 * 2. "The file found" comes from the page itself: each page is asked for its layers
 *    (`inspa:get-tree`, one hidden frame, like the first run's link scan), and the pages are
 *    compared so the app's shell (sidebar, header) is not what gets edited ({@link pageTargets}); a page is
 *    compared with the pages of its own layout (the same outermost layer) only:
 *    - a page's target is its outermost layer written in a file the other pages don't all use: the
 *      page's own file. A component instance is edited at its call site, never at the shared
 *      component's definition;
 *    - a page with no file of its own (the shell shows a shared component for it) gets the layer
 *      around what differs, where the shell puts the page in;
 *    - with nothing to compare (one page, or identical pages), the page's content inside `<main>`,
 *      else the page's outermost layer.
 *    Each target carries the page's proof of its places (#1754), so a project without the build
 *    plugin takes the edit.
 * 3. Run sends one scoped edit per page through the edit API (`POST /api/edit`, the composer's
 *    path), one after the other: the server runs one edit at a time, and each edit is one session
 *    step with its page as `route`, so each can be dropped alone from Changes. An earlier edit can
 *    move a later page's code (two pages written in one file), so each page after the first is
 *    asked for its layers again just before its edit ({@link refreshTarget}).
 */
import { routePath } from "./sessionScreens.js";
import type { Screen } from "./canvasModel.js";
import { screenTitle } from "./canvasModel.js";
import type { LayerNode } from "./protocol.js";

/** One page of the plan: every canvas screen that shows it. */
export interface PlanPage {
  /** The page's path (no query): the key the layer scan and the results use. */
  path: string;
  /** The route the edit is recorded on (the first screen's, with its query). */
  route: string;
  title: string;
  /** Ids of the canvas screens showing this page. */
  screens: string[];
  /** The first screen's frame, for the step's before / after shots. */
  view: { width: number; height: number; theme?: string };
}

/** The pages a session prompt can change: this session's screens (not `main` ones), one row per page, in canvas order. */
export function planPages(screens: readonly Screen[]): PlanPage[] {
  const out: PlanPage[] = [];
  for (const s of screens) {
    if (s.branch) continue;
    const path = routePath(s.route);
    if (!path) continue;
    const hit = out.find((p) => p.path === path);
    if (hit) hit.screens.push(s.id);
    else out.push({ path, route: s.route, title: screenTitle(s), screens: [s.id], view: { width: s.w, height: s.h, ...(s.theme ? { theme: s.theme } : {}) } });
  }
  return out;
}

/** What one page's edit is sent on: a plain element where it is written, or a component instance at its call site, as the composer sends a selection. */
export interface PageTarget {
  src: string;
  component: string;
  usage?: string;
  scope?: "instance";
  /** With `instance`: where the component is defined. */
  definition?: string;
  /** `src/billing/InvoicesPage.tsx`: the file found, shown in the plan. */
  file: string;
  /** The layer without its line: the same layer is found again after an edit moved it ({@link refreshTarget}). */
  key: string;
  /**
   * #1754: the page's proof of the layer's places (`src`, `usage`), from the layers it answered with. A project without
   * the build plugin takes no location without it; the server takes the tokens out of the request body.
   */
  tokens?: Record<string, string>;
}

const fileOf = (src: string) => src.replace(/:\d+(?::\d+)?$/, "");
/** A layer where it is written, without the line: its definition, and its call site when it is an instance. */
const defKey = (n: LayerNode) => `${fileOf(n.src)}|${n.component}|${n.tag}`;
const layerKey = (n: LayerNode) => (n.usage ? `${fileOf(n.usage)}>${defKey(n)}` : defKey(n));

/** An instance is edited at its call site: the page's use of the component, never the component every page shares. */
function toTarget(n: LayerNode): PageTarget {
  const component = n.component || n.tag;
  const proof = n.tokens && Object.keys(n.tokens).length ? { tokens: { ...n.tokens } } : {};
  if (!n.usage) return { src: n.src, component, file: fileOf(n.src), key: layerKey(n), ...proof };
  return { src: n.usage, component, usage: n.usage, scope: "instance", definition: n.src, file: fileOf(n.usage), key: layerKey(n), ...proof };
}

/** A tree's nodes, outermost first (level by level, document order within a level), each with its parent. */
function outermostFirst(nodes: readonly LayerNode[]): Array<{ node: LayerNode; parent: LayerNode | null }> {
  const out: Array<{ node: LayerNode; parent: LayerNode | null }> = [];
  let level: Array<{ node: LayerNode; parent: LayerNode | null }> = nodes.map((node) => ({ node, parent: null }));
  while (level.length) {
    out.push(...level);
    level = level.flatMap(({ node }) => node.children.map((child) => ({ node: child, parent: node })));
  }
  return out;
}

/** The file a layer is written in on this page: an instance's call site, a plain element's own file. */
const writtenIn = (n: LayerNode) => fileOf(n.usage ?? n.src);

/** A page's layout: its outermost layer where it is written (pages of one layout share it, `<AppShell>` or `<MarketingLayout>`). */
const shellOf = (nodes: readonly LayerNode[]) => defKey(nodes[0]!);

/**
 * The layer each page's edit goes to, by page path. `trees` has the layers each page answered
 * with; a page that didn't answer (it failed to load, or has no overlay) gets no target.
 *
 * A page is compared only with the pages of its own layout (the same outermost layer): an app whose
 * marketing pages and signed-in pages have different shells would otherwise take one shell's
 * layout (it is not on every page) for the page's own file, and edit the sidebar instead of the page.
 */
export function pageTargets(trees: Readonly<Record<string, readonly LayerNode[] | undefined>>): Record<string, PageTarget | undefined> {
  const groups = new Map<string, Record<string, readonly LayerNode[]>>();
  const out: Record<string, PageTarget | undefined> = {};
  for (const [p, nodes] of Object.entries(trees)) {
    if (!nodes?.length) {
      out[p] = undefined;
      continue;
    }
    const k = shellOf(nodes);
    groups.set(k, { ...groups.get(k), [p]: nodes });
  }
  for (const group of groups.values()) Object.assign(out, targetsAmong(group));
  // In the order the pages were given.
  return Object.fromEntries(Object.keys(trees).map((p) => [p, out[p]]));
}

/**
 * The pages most like `path` first: the most leading route segments in common (`/app/team` → `/app/projects`, `/app`,
 * then the rest), in canvas order otherwise. A one-screen prompt compares its page with these to tell its shell.
 */
export function nearestPages<P extends { path: string }>(pages: readonly P[], path: string, n: number): P[] {
  const segs = (p: string) => p.split("/").filter(Boolean);
  const mine = segs(path);
  const common = (p: string) => {
    const s = segs(p);
    let i = 0;
    while (i < mine.length && i < s.length && s[i] === mine[i]) i++;
    return i;
  };
  return pages
    .filter((p) => p.path !== path)
    .map((p, i) => ({ p, i, c: common(p.path) }))
    .sort((a, b) => b.c - a.c || a.i - b.i)
    .slice(0, n)
    .map((x) => x.p);
}

/**
 * The layer a screen-level prompt goes to when the page has nothing to be compared with (the editor's own page): the
 * page's content in the layout's `<main>` (its first layer written in another file than the `<main>`, else its first
 * layer), or undefined when the page has no `<main>`.
 */
export function pageContent(nodes: readonly LayerNode[]): LayerNode | undefined {
  const main = outermostFirst(nodes).find((x) => x.node.tag === "main")?.node;
  if (!main) return undefined;
  return main.children.find((c) => writtenIn(c) !== fileOf(main.src)) ?? main.children[0];
}

/** {@link pageTargets} among pages of one layout. */
function targetsAmong(trees: Readonly<Record<string, readonly LayerNode[] | undefined>>): Record<string, PageTarget | undefined> {
  const paths = Object.keys(trees).filter((p) => trees[p]?.length);
  const flat = new Map(paths.map((p) => [p, outermostFirst(trees[p]!)]));
  // How many pages each file and each layer is on. Lines are left out: they move with every edit.
  const count = (key: (n: LayerNode) => string) => {
    const on = new Map<string, number>();
    for (const nodes of flat.values()) for (const k of new Set(nodes.map((x) => key(x.node)))) on.set(k, (on.get(k) ?? 0) + 1);
    return on;
  };
  const files = count(writtenIn);
  const layers = count(layerKey);
  const everywhere = (on: Map<string, number>, key: string) => (on.get(key) ?? 0) >= paths.length;
  /** The layer around what this page has and others don't: the nearest ancestor written in another file than it. */
  const around = (nodes: Array<{ node: LayerNode; parent: LayerNode | null }>): LayerNode | undefined => {
    const parents = new Map(nodes.map((x) => [x.node, x.parent]));
    const differs = nodes.find((x) => !everywhere(layers, layerKey(x.node)))?.node;
    let up = differs ? parents.get(differs) : undefined;
    while (up && differs && fileOf(up.src) === fileOf(differs.src)) up = parents.get(up);
    return up ?? undefined;
  };
  // Where the pages part ways, as the pages that differ see it: a page that is all shell finds the same layer in its own tree.
  const partings = paths.length > 1 ? new Set(paths.map((p) => around(flat.get(p)!)).filter((n): n is LayerNode => !!n).map(layerKey)) : new Set<string>();
  const out: Record<string, PageTarget | undefined> = {};
  for (const p of Object.keys(trees)) {
    const nodes = flat.get(p);
    if (!nodes?.length) {
      out[p] = undefined;
      continue;
    }
    let pick: LayerNode | undefined;
    if (paths.length > 1) {
      // The outermost layer written in a file the other pages don't all use: this page's own file.
      pick = nodes.find((x) => !everywhere(files, writtenIn(x.node)))?.node;
      // No file of its own: the layer around what differs, where the shell puts the page in.
      pick ??= around(nodes) ?? nodes.find((x) => partings.has(layerKey(x.node)))?.node;
    }
    pick ??= pageContent(trees[p]!) ?? nodes[0]!.node;
    out[p] = toTarget(pick);
  }
  return out;
}

/** The same target in the page's layers as they are now: an earlier edit of the run may have moved its line. */
export function refreshTarget(target: PageTarget, nodes: readonly LayerNode[] | undefined): PageTarget {
  const again = nodes?.length ? outermostFirst(nodes).find((x) => layerKey(x.node) === target.key)?.node : undefined;
  return again ? toTarget(again) : target;
}

export type PageStatus = "waiting" | "running" | "done" | "failed" | "skipped";

/** One page of a run, as the bar and the canvas show it. */
export interface RunPage {
  path: string;
  title: string;
  screens: string[];
  status: PageStatus;
  /** The current step while it runs ("Reading InvoicesPage.tsx"), or why it failed. */
  note?: string;
  /** Off-system values the edit added, once it is done (undefined = the check didn't run). */
  off?: number;
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** What the bar reads when a run lands: "Changed 2 screens · on system". */
export function landedText(pages: readonly RunPage[]): string {
  const done = pages.filter((p) => p.status === "done");
  const failed = pages.filter((p) => p.status === "failed");
  const skipped = pages.filter((p) => p.status === "skipped");
  if (!done.length) return failed.length ? `No screen changed · ${failed[0]!.title}: ${failed[0]!.note ?? "the edit failed"}` : "Cancelled before any screen changed";
  const off = done.reduce((n, p) => n + (p.off ?? 0), 0);
  const checked = done.some((p) => p.off !== undefined);
  const parts = [done.length === pages.length ? `Changed ${count(done.length, "screen")}` : `Changed ${done.length} of ${count(pages.length, "screen")}`];
  if (checked) parts.push(off ? `${off} off-system` : "on system");
  if (failed.length) parts.push(`${count(failed.length, "screen")} failed`);
  if (skipped.length) parts.push(`${skipped.length} cancelled`);
  return parts.join(" · ");
}

/** The step shown under each screen being edited, by canvas screen id (#1358: the live mark and the step, never the spark). */
export function workingScreens(pages: readonly RunPage[] | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of pages ?? []) if (p.status === "running") for (const id of p.screens) out[id] = p.note ?? "Starting…";
  return out;
}

/** What the bar reads while a run is going: "1 of 2 · /invoices · Reading InvoicesPage.tsx". */
export function runningText(pages: readonly RunPage[]): string {
  const at = pages.findIndex((p) => p.status === "running");
  if (at < 0) return "Starting…";
  const p = pages[at]!;
  return `${pages.length > 1 ? `${at + 1} of ${pages.length} · ` : ""}${p.title}${p.note ? ` · ${p.note}` : ""}`;
}
