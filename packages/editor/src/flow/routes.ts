/**
 * Screens from the app's routes (master doc › E03 Canvas, first run; classic canvasAutoLayout.ts without sections): the
 * pure parts. One desktop frame per page (a route without parameters), in route order, at most AUTO_LAYOUT_CAP; the
 * rest offered as "Add N more". A route with parameters (`/invoices/:id`) needs a real URL as an example, found in the
 * links the pages have. Links between screens make flows (arrows); navigation links are left out.
 */

export const AUTO_LAYOUT_CAP = 24;
export const MAX_LINK_FLOWS = 12;
export const PAGE_W = 1280;
export const PAGE_H = 800;
export const PAGE_GAP = 120;
export const PAGE_COLUMNS = 4;

/** A route as the canvas needs it: its path and whether it has `:param` / `*` segments. */
export interface RouteRef {
  path: string;
  dynamic: boolean;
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

/** Pages (routes without parameters), in route order, no duplicates. */
export function pagesOf(routes: readonly RouteRef[]): string[] {
  return [...new Set(routes.filter((r) => !r.dynamic && r.path.startsWith("/")).map((r) => routePath(r.path)))];
}

/** Where the n-th new frame goes: a grid, left to right, below `below` (the lowest edge of what is already there). */
export function gridAt(n: number, origin: { x: number; y: number } = { x: 0, y: 0 }): { x: number; y: number } {
  return { x: origin.x + (n % PAGE_COLUMNS) * (PAGE_W + PAGE_GAP), y: origin.y + Math.floor(n / PAGE_COLUMNS) * (PAGE_H + PAGE_GAP) };
}

/** Pages with no screen on the canvas yet. */
export function missingPages(have: readonly { route: string }[], routes: readonly RouteRef[]): string[] {
  const on = new Set(have.map((s) => routePath(s.route)));
  return pagesOf(routes).filter((p) => !on.has(p));
}

/** Routes with parameters that no screen shows yet: they need a real URL as an example. */
export function routesNeedingExample(have: readonly { route: string }[], routes: readonly RouteRef[]): string[] {
  const paths = have.map((s) => routePath(s.route));
  const isPage = (p: string) => routes.some((r) => !r.dynamic && routePath(r.path) === p);
  return [...new Set(routes.filter((r) => r.dynamic).map((r) => r.path))].filter((pattern) => !paths.some((p) => !isPage(p) && matchRoute(pattern, p)));
}

/** What one scanned page links to (the overlay's `inspa:links`): its content, and only its navigation. */
export interface PageLinkSet {
  links: string[];
  nav: string[];
}
export type PageLinks = Record<string, PageLinkSet>;

/** A real URL for each route that needs one: the first link that fits the pattern and is not a page of its own. */
export function examplesFromLinks(have: readonly { route: string }[], routes: readonly RouteRef[], pages: PageLinks): Array<{ pattern: string; path: string }> {
  const links = [
    ...new Set(
      Object.values(pages)
        .flatMap((p) => [...p.links, ...p.nav])
        .map(routePath),
    ),
  ];
  const out: Array<{ pattern: string; path: string }> = [];
  for (const pattern of routesNeedingExample(have, routes)) {
    const path = links.find((l) => routeFor(routes, l)?.path === pattern);
    if (path) out.push({ pattern, path });
  }
  return out;
}

/**
 * Chains of real links between screens: each chain is a list of screen ids, every step a link the page has. The app's
 * navigation is left out: only content links count, and in an app that marks no navigation a link nearly every page
 * has is taken for navigation. Pairs `joined` already has (either direction) are skipped, so running it twice adds nothing.
 */
export function chainsFromLinks(screens: readonly { id: string; route: string }[], pages: PageLinks, joined: ReadonlySet<string> = new Set()): string[][] {
  const screenAt = new Map<string, string>();
  for (const s of screens) if (!screenAt.has(routePath(s.route))) screenAt.set(routePath(s.route), s.id);
  const scanned = Object.keys(pages).map(routePath);
  const marksNav = Object.values(pages).some((p) => p.nav.length > 0);
  const linkedFrom = new Map<string, number>();
  for (const [page, { links }] of Object.entries(pages))
    for (const l of new Set(links.map(routePath))) if (l !== routePath(page)) linkedFrom.set(l, (linkedFrom.get(l) ?? 0) + 1);
  const isNav = (t: string) => !marksNav && scanned.length >= 3 && (linkedFrom.get(t) ?? 0) >= scanned.length - 1;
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
  const used = new Set<string>();
  const taken = (a: string, b: string) => used.has(`${a}>${b}`) || joined.has(`${a}>${b}`);
  const out: string[][] = [];
  for (const s of screens) {
    while (out.length < MAX_LINK_FLOWS) {
      const chain = [s.id];
      for (let at = s.id; ; ) {
        const next = (edges.get(at) ?? []).find((to) => !taken(at, to) && !taken(to, at) && !chain.includes(to));
        if (!next) break;
        used.add(`${at}>${next}`);
        chain.push(next);
        at = next;
      }
      if (chain.length < 2) break;
      out.push(chain);
    }
  }
  return out;
}

/** The first segment of a route as a name (`/invoices/3` is "Invoices"), "Home" for `/`. */
export function nameForRoute(route: string): string {
  const s = segments(route)[0];
  return s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/[-_]+/g, " ") : "Home";
}
