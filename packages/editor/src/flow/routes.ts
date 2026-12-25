/**
 * Pages from the app's routes: the pure parts. One desktop frame per route, in route order, at most AUTO_LAYOUT_CAP, on
 * a grid; the rest offered as "Add N more". A route with parameters (`/invoices/:id`) has its frame too, which waits
 * for an example URL: one found in the links the pages have, or one the person types when they open it.
 */

export const AUTO_LAYOUT_CAP = 24;
export const PAGE_W = 1280;
export const PAGE_H = 800;
/** Between columns, and between rows (which also hold the next row's header, 28 px on screen at any zoom). */
export const PAGE_GAP_X = 120;
export const PAGE_GAP_Y = 200;

/** A route as the canvas needs it: its path, with its `:param` / `*` segments. */
export interface RouteRef {
  path: string;
}

/** A path without its query, hash or trailing slash (`/invoices/?x=1` is `/invoices`). */
export function routePath(route: string): string {
  const p = route.replace(/[?#].*$/, "");
  return p.length > 1 ? p.replace(/\/+$/, "") || "/" : p || "/";
}

const segments = (path: string) => routePath(path).split("/").filter(Boolean);

/** Does `path` (a real URL path) fit the route pattern (`/invoices/:id`, `/docs/*`)? */
export function matchRoute(pattern: string, path: string): boolean {
  const p = segments(pattern);
  const a = segments(path);
  for (let i = 0; i < p.length; i++) {
    if (p[i] === "*" || p[i]!.startsWith("*")) return true;
    if (i >= a.length) return false;
    if (!p[i]!.startsWith(":") && p[i] !== a[i]) return false;
  }
  return p.length === a.length;
}

/** The most specific route a real path fits (static segments beat parameters), if any. */
export function routeFor<R extends RouteRef>(routes: readonly R[], path: string): R | undefined {
  const score = (r: R) => segments(r.path).filter((s) => !s.startsWith(":") && !s.startsWith("*")).length;
  return routes.filter((r) => matchRoute(r.path, path)).sort((x, y) => score(y) - score(x))[0];
}

/** A route pattern (`/invoices/:id`, `/docs/*`) has no page of its own to load: it needs an example URL. */
export const needsExample = (route: string): boolean => segments(route).some((s) => s.startsWith(":") || s.startsWith("*"));

/** A page someone lands on when something went wrong: `/404`, `/errors/500`, `/not-found`. */
const ERROR_PAGE = /^(?:[45]\d\d|_?errors?|not-?found|forbidden|unauthori[sz]ed)$/i;

/** The app's pages, one per route in route order, no duplicates. Error pages come last: nobody opens an app to work on those. */
export function pagesOf(routes: readonly RouteRef[]): string[] {
  const all = [...new Set(routes.filter((r) => r.path.startsWith("/")).map((r) => routePath(r.path)))];
  const isError = (path: string) => segments(path).some((s) => ERROR_PAGE.test(s));
  return [...all.filter((p) => !isError(p)), ...all.filter(isError)];
}

/** Pages with no screen on the canvas yet. A route with parameters is there as itself or as an example of it. */
export function missingPages(have: readonly { route: string }[], routes: readonly RouteRef[]): string[] {
  const on = new Set(have.flatMap((s) => [routePath(s.route), routeFor(routes, s.route)?.path ?? ""]));
  return pagesOf(routes).filter((p) => !on.has(p));
}

type Box = { x: number; y: number; w: number; h: number };

/** How many columns draw `n` pages largest in a free area of this shape (the fewest, when two draw them the same). */
export function gridColumns(n: number, area: { w: number; h: number }): number {
  let best = 1;
  let bestZoom = 0;
  for (let cols = 1; cols <= n; cols++) {
    const zoom = Math.min(area.w / (cols * (PAGE_W + PAGE_GAP_X) - PAGE_GAP_X), area.h / (Math.ceil(n / cols) * (PAGE_H + PAGE_GAP_Y) - PAGE_GAP_Y));
    if (zoom > bestZoom) [best, bestZoom] = [cols, zoom];
  }
  return best;
}

/** Where the `i`-th page of a grid of `cols` columns goes. */
export const gridAt = (i: number, cols: number) => ({ x: (i % cols) * (PAGE_W + PAGE_GAP_X), y: Math.floor(i / cols) * (PAGE_H + PAGE_GAP_Y) });

/** The next place for a page. With none yet: the middle of the canvas, or right of what is `taken`. After the pages `have`: right of the last one if nothing `taken` is there and the grid gets no wider (three pages, at least), else a new row. */
export function nextPlace(have: readonly Box[], taken: readonly Box[] = have): { x: number; y: number } {
  if (!have.length) return taken.length ? { x: Math.max(...taken.map((b) => b.x + b.w)) + PAGE_GAP_X, y: Math.min(...taken.map((b) => b.y)) } : { x: 0, y: 0 };
  const left = Math.min(...have.map((b) => b.x));
  const right = Math.max(left + gridAt(2, 3).x + PAGE_W, ...have.map((b) => b.x + b.w));
  const last = have.reduce((a, b) => (b.y > a.y || (b.y === a.y && b.x > a.x) ? b : a));
  const at = { x: last.x + last.w + PAGE_GAP_X, y: last.y };
  const free = taken.every((b) => at.x >= b.x + b.w || at.x + PAGE_W <= b.x || at.y >= b.y + b.h || at.y + PAGE_H <= b.y);
  if (free && at.x + PAGE_W <= right) return at;
  return { x: left, y: Math.max(...[...have, ...taken].map((b) => b.y + b.h)) + PAGE_GAP_Y };
}

/** What one scanned page links to (the overlay's `inspa:links`): its content, and only its navigation. */
export interface PageLinkSet {
  links: string[];
  nav: string[];
}
export type PageLinks = Record<string, PageLinkSet>;

/**
 * A real URL for each route on the canvas that needs one: the first link that fits it and is not a page of its own, or
 * one made with what stands in the same place of another link (`/users/7` gives `/users/:id/edit` its 7).
 */
export function examplesFromLinks(have: readonly { route: string }[], routes: readonly RouteRef[], pages: PageLinks): string[] {
  const links = Object.values(pages).flatMap((p) => [...p.links, ...p.nav].map(routePath));
  /** By the address up to it: `/users/:id` is 7. */
  const known = new Map<string, string>();
  for (const link of links) {
    const pattern = routeFor(routes, link)?.path.split("/") ?? [];
    const said = link.split("/");
    pattern.forEach((part, i) => {
      const at = pattern.slice(0, i + 1).join("/");
      if (part.startsWith(":") && said[i] && !known.has(at)) known.set(at, said[i]);
    });
  }
  const made = (route: string): string | undefined => {
    const parts = route.split("/");
    const said = parts.map((part, i) => (part.startsWith(":") ? known.get(parts.slice(0, i + 1).join("/")) : part));
    return said.includes(undefined) || route.includes("*") ? undefined : said.join("/");
  };
  return have.filter((s) => needsExample(s.route)).flatMap((s) => links.find((l) => routeFor(routes, l)?.path === s.route) ?? made(s.route) ?? []);
}
