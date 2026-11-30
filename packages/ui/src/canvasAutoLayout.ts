/**
 * Canvas auto layout (#1374): build the canvas from the app's routes on the first run (one screen
 * per route, one section per first path segment), **Tidy**, and flows from the links seen in the
 * running pages. Pure, so it's unit-tested (canvasModel.test.ts). The geometry rules (title bars,
 * section padding, gaps) are canvasModel's.
 */
import { arrangeByFlow } from "@inspa/editor/pure";
import {
  boundsOf,
  componentBox,
  type ComponentNode,
  componentsOf,
  extentWidth,
  type Bounds,
  type Flow,
  flowsOf,
  newId,
  nextFlowName,
  removeScreen,
  removeSection,
  flowArrows,
  type Screen,
  SCREEN_GAP,
  SCREEN_VIEWPORTS,
  type ScreenPreset,
  type Section,
  SECTION_PAD,
  sectionBoxFor,
  sectionsOf,
  scratchItemBox,
  TITLE_BAR,
  type WorkspaceDoc,
} from "./canvasModel.js";
import type { ScratchItem } from "./scratchModel.js";

/** Most screens the first run lays out; the rest are offered as "Add N more". */
export const AUTO_LAYOUT_CAP = 24;
/** Space between two sections (or a section and loose screens) after Tidy: room for a section's name above it down to 25% zoom. */
export const SECTION_GAP = 240;
/** Screens per row inside a section that Tidy lays out. */
export const SECTION_COLUMNS = 4;
/** Most flows the link scan adds, so a densely linked app doesn't cover the canvas in arrows. */
export const MAX_LINK_FLOWS = 12;

/** A route as the canvas needs it: its path and whether it has `:param` / `*` segments. */
export interface RouteRef {
  path: string;
  dynamic: boolean;
}

/** A path without its query, hash or trailing slash (`/invoices/?x=1` → `/invoices`). */
export function routePath(route: string): string {
  const p = route.replace(/[?#].*$/, "");
  return p.length > 1 ? p.replace(/\/+$/, "") || "/" : p || "/";
}

const segments = (path: string) => routePath(path).split("/").filter(Boolean);

/** Does `path` (a real URL path) fit the route pattern (`/invoices/:id`, `/docs/*`)? */
export function matchRoute(pattern: string, path: string): boolean {
  const want = segments(pattern);
  const have = segments(path);
  for (let i = 0; i < want.length; i++) {
    const w = want[i]!;
    if (w.startsWith("*")) return true;
    const h = have[i];
    if (h === undefined) return false;
    if (w.startsWith(":")) continue;
    if (w !== h) return false;
  }
  return want.length === have.length;
}

/** The route a path belongs to: the static route that equals it, else the first pattern it fits. */
export function routeFor<R extends RouteRef>(routes: R[], path: string): R | undefined {
  const p = routePath(path);
  return routes.find((r) => !r.dynamic && routePath(r.path) === p) ?? routes.find((r) => r.dynamic && matchRoute(r.path, p));
}

/** The section a route goes in: its first path segment as a name (`/invoices/:id` → "Invoices", `/` → "Home"). */
export function sectionNameFor(path: string): string {
  const first = segments(path)[0];
  if (!first) return "Home";
  if (first.startsWith(":") || first.startsWith("*")) return "Pages";
  const words = decodeSegment(first)
    .replace(/[-_.]+/g, " ")
    .trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Pages";
}

function decodeSegment(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Where a screen's route comes in the app's route order (its own route, or the pattern it fits); unknown routes last. */
function routeIndex(order: RouteRef[], route: string): number {
  const p = routePath(route);
  const exact = order.findIndex((r) => !r.dynamic && routePath(r.path) === p);
  if (exact >= 0) return exact;
  const fits = order.findIndex((r) => r.dynamic && matchRoute(r.path, p));
  return fits >= 0 ? fits : Number.MAX_SAFE_INTEGER;
}

const sizeOf = (v: ScreenPreset) => SCREEN_VIEWPORTS.find((p) => p.id === v)!;

// ---- Tidy ----

export interface TidyOptions {
  /** Also lay out the screens inside each section in route order (Shift + Tidy); default keeps them where the designer put them. */
  reset?: boolean;
}

interface Block {
  /** The section, or null for the screens in no section. */
  section: Section | null;
  screens: Screen[];
  /** The section's component nodes (#1377), which move with it. */
  nodes: ComponentNode[];
  /** The section's Scratch items, which move with it. */
  scratch: ScratchItem[];
  /** The block's box around its screens and nodes (a section's includes its padding and label). */
  box: Bounds;
  order: number;
}

const union = (a: Bounds, b: Bounds): Bounds => {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};
/** A component node's box with a section's padding around it. */
const nodeArea = (c: ComponentNode): Bounds => {
  const b = componentBox(c);
  return { x: b.x - SECTION_PAD, y: b.y - SECTION_PAD, w: b.w + SECTION_PAD * 2, h: b.h + SECTION_PAD * 2 };
};
/** A Scratch item's box with a section's padding around it. */
const scratchArea = (i: ScratchItem): Bounds => {
  const b = scratchItemBox(i);
  return { x: b.x - SECTION_PAD, y: b.y - SECTION_PAD, w: b.w + SECTION_PAD * 2, h: b.h + SECTION_PAD * 2 };
};

/** These screens left to right in navigation order from the entry route (the editor's rule, `arrangeByFlow`), from (0, 0). */
function arrangedByFlow(screens: Screen[], links: { from: string; to: string }[]): Screen[] {
  const place = arrangeByFlow(
    screens.map((s) => ({ id: s.id, route: s.route, x: s.x, y: s.y, w: extentWidth(s), h: s.h + TITLE_BAR })),
    links,
    { everything: true },
  );
  return screens.map((s) => {
    const at = place.get(s.id);
    return at ? { ...s, x: at.x, y: at.y + TITLE_BAR } : s;
  });
}

/** A grid of these screens from (0, 0), in this order: rows of `SECTION_COLUMNS`, each row as tall as its tallest screen. */
export function gridScreens(screens: Screen[]): Screen[] {
  const out: Screen[] = [];
  let y = 0;
  for (let i = 0; i < screens.length; i += SECTION_COLUMNS) {
    const row = screens.slice(i, i + SECTION_COLUMNS);
    let x = 0;
    for (const s of row) {
      out.push({ ...s, x, y });
      x += extentWidth(s) + SCREEN_GAP;
    }
    y += Math.max(...row.map((s) => s.h)) + TITLE_BAR + SCREEN_GAP;
  }
  return out;
}

/**
 * **Tidy** (#1374): sections in the app's route order, packed in rows without overlap, each one
 * sized to its screens; empty sections removed (#1137). Screens keep their places inside their
 * section unless `reset`. Screens in no section stay together as one group, first. The layout
 * starts at the canvas's current top-left corner, so nothing jumps far away.
 *
 * Component nodes (#1377) in a section move with it and count for its size (a section that holds
 * only nodes is not empty); with `reset` they go in a row under the section's screens. Nodes in
 * no section stay where they are.
 */
export function tidyCanvas(doc: WorkspaceDoc, routes: RouteRef[], opts: TidyOptions = {}): WorkspaceDoc {
  if (!doc.screens.length) return withoutEmptySections(doc);
  const index = (s: Screen) => routeIndex(routes, s.route);
  const byRoute = (list: Screen[]) => [...list].sort((a, b) => index(a) - index(b));
  const inSection = new Set<string>();
  const blocks: Block[] = [];
  // A Scratch or Options group (B2, ./canvasGroupsModel.ts) holds no screens or nodes of its own: it stays as it is.
  const kept = sectionsOf(doc).filter(keepsItsPlace);
  sectionsOf(doc).forEach((sec, i) => {
    if (keepsItsPlace(sec)) return;
    const members = doc.screens.filter((s) => sec.screens.includes(s.id) && !inSection.has(s.id));
    const held = componentsOf(doc).filter((c) => sec.components?.includes(c.id));
    const notes = (doc.scratch ?? []).filter((i) => sec.scratch?.includes(i.id));
    if (!members.length && !held.length && !notes.length) return; // an empty section is dropped
    members.forEach((s) => inSection.add(s.id));
    const screens = opts.reset ? gridScreens(byRoute(members)) : members;
    const under = boundsOf(screens);
    let nx = under ? under.x : 0;
    const nodes = opts.reset
      ? held.map((c) => {
          const at = { ...c, x: nx, y: under ? under.y + under.h + SCREEN_GAP + TITLE_BAR : 0 };
          nx += c.w + SCREEN_GAP;
          return at;
        })
      : held;
    const box = [sectionBoxFor(screens), ...nodes.map(nodeArea), ...notes.map(scratchArea)].filter((b): b is Bounds => !!b).reduce(union);
    // A section of nodes only has no route to sort by: after the others, in its own order.
    blocks.push({ section: sec, screens, nodes, scratch: notes, box, order: members.length ? Math.min(...members.map(index)) + i / 1e6 : 1e9 + i });
  });
  const loose = doc.screens.filter((s) => !inSection.has(s.id));
  if (loose.length) {
    // No screen groups (E00): the screens are free frames. Arrange by flow (E05 FR-15): left to right in navigation order from
    // the entry route, one column per depth, 80 px between frames; a doc with no flows lines up in route order instead.
    const links = flowArrows(doc).map((l) => ({ from: l.from, to: l.to }));
    const screens = links.length ? arrangedByFlow(loose, links) : gridScreens(byRoute(loose));
    blocks.push({ section: null, screens, nodes: [], scratch: [], box: boundsOf(screens)!, order: -1 });
  }
  blocks.sort((a, b) => a.order - b.order);

  // Start where the canvas starts now.
  const all = [boundsOf(doc.screens)!, ...sectionsOf(doc).filter((s) => s.screens.length)];
  const x0 = Math.min(...all.map((b) => b.x));
  const y0 = Math.min(...all.map((b) => b.y));
  // Rows about as wide as a 16:10 view of everything, never narrower than the widest block.
  const area = blocks.reduce((n, b) => n + (b.box.w + SECTION_GAP) * (b.box.h + SECTION_GAP), 0);
  const rowWidth = Math.max(...blocks.map((b) => b.box.w), Math.sqrt(area * 1.6));

  const moved = new Map<string, Screen>();
  const movedNodes = new Map<string, ComponentNode>();
  const movedNotes = new Map<string, ScratchItem>();
  const sections: Section[] = [];
  let x = x0;
  let y = y0;
  let rowH = 0;
  for (const b of blocks) {
    if (x > x0 && x + b.box.w - x0 > rowWidth) {
      x = x0;
      y += rowH + SECTION_GAP;
      rowH = 0;
    }
    const dx = Math.round(x - b.box.x);
    const dy = Math.round(y - b.box.y);
    for (const s of b.screens) moved.set(s.id, { ...s, x: s.x + dx, y: s.y + dy });
    for (const c of b.nodes) movedNodes.set(c.id, { ...c, x: c.x + dx, y: c.y + dy });
    for (const i of b.scratch) movedNotes.set(i.id, { ...i, x: i.x + dx, y: i.y + dy });
    if (b.section) sections.push({ ...b.section, x: b.box.x + dx, y: b.box.y + dy, w: b.box.w, h: b.box.h, screens: b.screens.map((s) => s.id) });
    x += b.box.w + SECTION_GAP;
    rowH = Math.max(rowH, b.box.h);
  }
  sections.push(...kept);
  const { sections: _old, ...rest } = doc;
  return {
    ...rest,
    screens: doc.screens.map((s) => moved.get(s.id) ?? s),
    ...(sections.length ? { sections } : {}),
    ...(doc.components ? { components: doc.components.map((c) => movedNodes.get(c.id) ?? c) } : {}),
    ...(doc.scratch ? { scratch: doc.scratch.map((i) => movedNotes.get(i.id) ?? i) } : {}),
  };
}

/** Scratch and Options groups (B2) are never emptied or moved by Tidy: their contents are not screens. */
const keepsItsPlace = (s: Section) => s.kind === "scratch" || s.kind === "options";

/**
 * Screen groups are gone (master doc › Decisions, E00): a layout saved with route sections reads without them, and its
 * screens keep their places. Scratch, Options and System groups (the drafts lane's) stay.
 */
export function withoutScreenGroups(doc: WorkspaceDoc): WorkspaceDoc {
  const keep = sectionsOf(doc).filter((s) => s.kind === "scratch" || s.kind === "options" || s.kind === "system");
  if (keep.length === sectionsOf(doc).length) return doc;
  const { sections: _old, ...rest } = doc;
  return keep.length ? { ...rest, sections: keep } : rest;
}

/** Drop sections with no screens (#1137), no component nodes (#1377) and no Scratch items. */
export function withoutEmptySections(doc: WorkspaceDoc): WorkspaceDoc {
  const keep = sectionsOf(doc).filter(
    (s) => keepsItsPlace(s) || s.screens.some((id) => doc.screens.some((x) => x.id === id)) || !!s.components?.length || !!s.scratch?.length,
  );
  if (keep.length === sectionsOf(doc).length) return doc;
  const { sections: _old, ...rest } = doc;
  return keep.length ? { ...rest, sections: keep } : rest;
}

/** Remove a section and everything in it: its screens, component nodes and Scratch items (Delete on a section). */
export function removeSectionAndScreens(doc: WorkspaceDoc, id: string): WorkspaceDoc {
  const sec = sectionsOf(doc).find((s) => s.id === id);
  if (!sec) return doc;
  let next = removeSection(sec.screens.reduce(removeScreen, doc), id);
  if (sec.components?.length && next.components) {
    const components = next.components.filter((c) => !sec.components!.includes(c.id));
    const { components: _c, ...rest } = next;
    next = components.length ? { ...rest, components } : rest;
  }
  if (sec.scratch?.length && next.scratch) {
    const scratch = next.scratch.filter((i) => !sec.scratch!.includes(i.id));
    const { scratch: _s, ...rest } = next;
    next = scratch.length ? { ...rest, scratch } : rest;
  }
  return next;
}

// ---- Screens from routes ----

/**
 * Add one desktop screen per path, each in the section named for its first path segment (made
 * when there is none), then Tidy so nothing overlaps. Paths already on the canvas are skipped.
 * `reset` lays the sections' screens out in route order (the first run); otherwise screens the
 * designer placed stay where they are inside their section.
 */
export function addRoutesGrouped(doc: WorkspaceDoc, paths: string[], routes: RouteRef[], opts: TidyOptions & { viewport?: ScreenPreset } = {}): WorkspaceDoc {
  const viewport = opts.viewport ?? "desktop";
  const { w, h } = sizeOf(viewport);
  const have = new Set(doc.screens.map((s) => routePath(s.route)));
  let screens = [...doc.screens];
  for (const raw of paths) {
    const path = routePath(raw);
    if (!path.startsWith("/") || have.has(path)) continue;
    have.add(path);
    // Screens are free frames (E00: no screen groups): a new one goes right of the others, on their top line.
    const all = boundsOf(screens);
    const at = all ? { x: all.x + all.w + SCREEN_GAP, y: all.y } : { x: 0, y: 0 };
    screens = [...screens, { id: newId(screens), route: path, viewport, ...at, w, h }];
  }
  if (screens.length === doc.screens.length) return doc;
  return opts.reset ? tidyCanvas({ ...doc, screens }, routes, opts) : { ...doc, screens };
}

export interface RouteLayout {
  doc: WorkspaceDoc;
  /** How many screens and sections were laid out. */
  screens: number;
  sections: number;
  /** Pages left out by the cap, offered as "Add N more". */
  more: string[];
}

/**
 * The first run's canvas (#1374): one desktop screen per page (routes without parameters, in
 * route order, at most `cap`), grouped into sections by first path segment. Null when the app
 * has no such routes (the canvas then keeps its default screen).
 */
export function layoutFromRoutes(routes: RouteRef[], cap = AUTO_LAYOUT_CAP): RouteLayout | null {
  const pages = [...new Set(routes.filter((r) => !r.dynamic && r.path.startsWith("/")).map((r) => routePath(r.path)))];
  if (!pages.length) return null;
  const doc = addRoutesGrouped({ schemaVersion: 2, screens: [] }, pages.slice(0, cap), routes, { reset: true });
  return { doc, screens: doc.screens.length, sections: sectionsOf(doc).length, more: pages.slice(cap) };
}

/** Pages (routes without parameters) that have no screen on the canvas. */
export function missingPages(doc: WorkspaceDoc, routes: RouteRef[]): string[] {
  const have = new Set(doc.screens.map((s) => routePath(s.route)));
  return [...new Set(routes.filter((r) => !r.dynamic).map((r) => routePath(r.path)))].filter((p) => !have.has(p));
}

/** Routes with parameters that no screen on the canvas shows yet: they need a real URL as an example. */
export function routesNeedingExample(doc: WorkspaceDoc, routes: RouteRef[]): string[] {
  const paths = doc.screens.map((s) => routePath(s.route));
  const isPage = (p: string) => routes.some((r) => !r.dynamic && routePath(r.path) === p);
  return [...new Set(routes.filter((r) => r.dynamic).map((r) => r.path))].filter((pattern) => !paths.some((p) => !isPage(p) && matchRoute(pattern, p)));
}

// ---- Links seen in the running pages ----

/** What one scanned page links to (the overlay's `inspa:links`). */
export interface PageLinkSet {
  /** Pages the page's content links to. */
  links: string[];
  /** Pages only its navigation (a `<nav>`, the header, the footer) links to. */
  nav: string[];
}
/** The links each scanned page has, by page path. */
export type PageLinks = Record<string, PageLinkSet>;

/**
 * A real URL for each route that needs one, from the links the pages have (#1374): the first
 * link that fits the pattern and isn't a page of its own.
 */
export function examplesFromLinks(doc: WorkspaceDoc, routes: RouteRef[], pages: PageLinks): Array<{ pattern: string; path: string }> {
  const out: Array<{ pattern: string; path: string }> = [];
  const links = [
    ...new Set(
      Object.values(pages)
        .flatMap((p) => [...p.links, ...p.nav])
        .map(routePath),
    ),
  ];
  for (const pattern of routesNeedingExample(doc, routes)) {
    const path = links.find((l) => routeFor(routes, l)?.path === pattern);
    if (path) out.push({ pattern, path });
  }
  return out;
}

export interface LinkFlows {
  doc: WorkspaceDoc;
  /** Flows added, and the arrows they draw. */
  flows: number;
  arrows: number;
}

/**
 * Flows from links (#1374): where one screen's page links to another screen's page, an arrow.
 * Each flow is a chain of real links (every arrow in it is a link the page has), named for the
 * section its first screen is in. The app's navigation is left out, or every screen would point
 * at every other: only links in a page's content count, and in an app that marks no navigation
 * (no `<nav>`, header or footer links on any page) a link that almost every page has is taken
 * for navigation. Pairs an existing flow already joins are skipped, so running it twice adds nothing.
 */
export function flowsFromLinks(doc: WorkspaceDoc, pages: PageLinks): LinkFlows {
  const screenAt = new Map<string, string>();
  for (const s of doc.screens) if (!screenAt.has(routePath(s.route))) screenAt.set(routePath(s.route), s.id);
  const scanned = Object.keys(pages).map(routePath);
  // An app that marks its navigation: its content links are what they seem. One that doesn't:
  // count how many pages link to each target, since navigation shows up on (nearly) all of them.
  const marksNav = Object.values(pages).some((p) => p.nav.length > 0);
  const linkedFrom = new Map<string, number>();
  for (const [page, { links }] of Object.entries(pages)) {
    for (const l of new Set(links.map(routePath))) if (l !== routePath(page)) linkedFrom.set(l, (linkedFrom.get(l) ?? 0) + 1);
  }
  const isNav = (target: string) => !marksNav && scanned.length >= 3 && (linkedFrom.get(target) ?? 0) >= scanned.length - 1;

  const edges = new Map<string, string[]>();
  for (const [page, { links }] of Object.entries(pages)) {
    const from = screenAt.get(routePath(page));
    if (!from) continue;
    for (const l of links.map(routePath)) {
      const to = screenAt.get(l);
      if (!to || to === from || isNav(l)) continue;
      const list = edges.get(from) ?? [];
      if (!list.includes(to)) edges.set(from, [...list, to]);
    }
  }
  const joined = new Set<string>();
  for (const f of flowsOf(doc)) for (let i = 1; i < f.screens.length; i++) joined.add(`${f.screens[i - 1]}>${f.screens[i]}`);

  const flows: Flow[] = [...flowsOf(doc)];
  let cur: WorkspaceDoc = doc;
  let added = 0;
  let arrows = 0;
  const used = new Set<string>();
  for (const s of doc.screens) {
    for (;;) {
      if (added >= MAX_LINK_FLOWS) break;
      const chain = [s.id];
      for (let at = s.id; ; ) {
        // A pair already joined, in either direction, gets no second arrow (a detail page's "back" link).
        const taken = (a: string, b: string) => used.has(`${a}>${b}`) || joined.has(`${a}>${b}`);
        const next = (edges.get(at) ?? []).find((to) => !taken(at, to) && !taken(to, at) && !chain.includes(to));
        if (!next) break;
        used.add(`${at}>${next}`);
        chain.push(next);
        at = next;
      }
      if (chain.length < 2) break;
      const base = s.route ? sectionNameFor(s.route) : nextFlowName(cur);
      const names = new Set(flows.map((f) => f.name));
      let name = base;
      for (let n = 2; names.has(name); n++) name = `${base} ${n}`;
      const ids = new Set(flows.map((f) => f.id));
      let n = ids.size + 1;
      while (ids.has(`flow${n}`)) n++;
      flows.push({ id: `flow${n}`, name, screens: chain });
      cur = { ...cur, flows: [...flows] };
      added++;
      arrows += chain.length - 1;
    }
  }
  return { doc: added ? cur : doc, flows: added, arrows };
}
