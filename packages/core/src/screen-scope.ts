/**
 * The edit scope of a screen (#1138, SR-2): what a prompt aimed at a screen (a route on the canvas) may change. Built
 * from route discovery (routes.ts, SR-1's `page` and `layouts`) plus a bounded walk of local imports (depth ≤ 3,
 * ≤ 20 files, project files only), never from the client's word: the client's `own` list is a hint that can only
 * narrow the server's.
 *
 * - `page`: the component file that draws the route (`AppRoute.page`).
 * - `own`: the page plus the files it imports that no other route uses (its exclusive imports).
 * - `shared`: everything else the screen stands on, with how many screens use each: its layouts (and what they import),
 *   the file that declares the route (the router), and imports other routes use too. Read-only in a screen run.
 *
 * A route with no resolved page (a links-only or hand-rolled router) has no screen scope: the edit keeps today's path.
 */
import { readFileSync } from "node:fs";
import type { ScreenScope, SharedScreenFile } from "@inspa/agents";
import { resolveInsideRoot } from "./context.js";
import { makeSelectionToken } from "./source-resolve.js";
import { walkImports } from "./open-run-context.js";
import { type AppRoute, discoverRoutes, type RouteDiscovery } from "./routes.js";

/** The walk from a page or layout: at most this many hops and files. */
export const SCREEN_WALK_DEPTH = 3;
export const SCREEN_WALK_FILES = 20;

/** What a screen edit request names: the route the frame shows, and optionally the client's own-files hint. */
export interface ScreenRequest {
  route: string;
  /** Root-relative files the client saw only this screen draw. A hint: intersected with the server's walk. */
  own?: string[];
}

const norm = (f: string) => f.trim().replace(/\\/g, "/").replace(/^\.\//, "");
const trimSlash = (p: string) => (p.length > 1 ? p.replace(/\/+$/, "") : p);

/** Whether the concrete URL path `path` is drawn by the route pattern `pattern` (`/projects/orchard` ↔ `/projects/:id`). */
export function routeMatches(pattern: string, path: string): boolean {
  const want = trimSlash(path.split(/[?#]/)[0] || "/").split("/");
  const have = trimSlash(pattern).split("/");
  for (let i = 0; i < have.length; i++) {
    const seg = have[i]!;
    if (seg === "*" || seg.startsWith("*")) return true;
    if (i >= want.length) return seg.endsWith("?");
    if (seg.startsWith(":") || (seg.startsWith("$") && seg.length > 1) || /^\[.+\]$/.test(seg)) {
      if (!want[i]) return false;
      continue;
    }
    if (seg !== want[i]) return false;
  }
  return have.length === want.length;
}

/** The discovered route that draws `path`: an exact path first, then a pattern; routes with a page first. */
function routeFor(routes: readonly AppRoute[], path: string): AppRoute | undefined {
  const exact = routes.filter((r) => trimSlash(r.path) === trimSlash(path));
  const pool = exact.length ? exact : routes.filter((r) => routeMatches(r.path, path));
  return pool.find((r) => r.page) ?? pool[0];
}

/** A screen as route discovery found it (#1387): its route (with SR-1's page when resolved) and its shell. */
export interface DiscoveredScreen {
  route: AppRoute;
  /**
   * The files around the page that other screens share, outer first: SR-1's layouts, else, for a router route, the
   * file that declares it (an app that renders its routes inside its own chrome). Empty when discovery knows none.
   */
  shell: string[];
}

/** A route's shell (see `DiscoveredScreen.shell`). */
export function routeShell(r: AppRoute): string[] {
  if (r.layouts?.length) return [...r.layouts];
  return r.source === "router" && r.file && r.file !== r.page?.file ? [r.file] : [];
}

/**
 * The project's screens from route discovery, one per route path (the route with a resolved page wins), in discovery
 * order, each with its page and shell. The one place screen runs (SR-2) and open runs (OP-4) get page and shell from.
 */
export function discoveredScreens(discovery: RouteDiscovery): DiscoveredScreen[] {
  const byPath = new Map<string, AppRoute>();
  for (const r of discovery.routes) {
    const prev = byPath.get(r.path);
    if (!prev || (!prev.page && r.page)) byPath.set(r.path, r);
  }
  return [...byPath.values()].map((route) => ({ route, shell: routeShell(route) }));
}

/**
 * The scope of an edit aimed at the screen `req.route` in the project at `root` (see the module comment), or
 * undefined when the route is unknown or has no page file. Never throws.
 */
export function screenScope(root: string, req: ScreenRequest, discovery?: RouteDiscovery): ScreenScope | undefined {
  try {
    const found = discovery ?? discoverRoutes(root);
    const route = routeFor(found.routes, req.route);
    if (!route?.page) return undefined;
    const walks = new Map<string, string[]>();
    const walk = (file: string) => {
      let files = walks.get(file);
      if (!files) {
        files = walkImports(root, file, { depth: SCREEN_WALK_DEPTH, max: SCREEN_WALK_FILES });
        walks.set(file, files);
      }
      return files;
    };
    // Every file a route stands on: its page and what that imports, its layouts and theirs, and the file declaring it.
    const usedBy = (r: AppRoute): Set<string> => {
      const files = new Set<string>();
      if (r.page) for (const f of walk(r.page.file)) files.add(f);
      for (const l of r.layouts ?? []) for (const f of walk(l)) files.add(f);
      if (r.source !== "file" && r.file) files.add(r.file);
      return files;
    };
    const screens = discoveredScreens(found).map((s) => s.route);
    const others = screens.filter((r) => r.path !== route.path);
    const uses = new Map<string, number>();
    for (const r of [route, ...others]) for (const f of usedBy(r)) uses.set(f, (uses.get(f) ?? 0) + 1);
    const page = route.page.file;
    const hint = req.own ? new Set(req.own.map(norm)) : undefined;
    const exclusive = walk(page).filter((f) => f !== page && (uses.get(f) ?? 0) <= 1);
    const own = [page, ...exclusive.filter((f) => !hint || hint.has(f))];
    const shared: SharedScreenFile[] = [...usedBy(route)]
      .filter((f) => f !== page && !exclusive.includes(f))
      .map((file) => ({ file, uses: uses.get(file) ?? 1 }))
      .sort((a, b) => b.uses - a.uses || a.file.localeCompare(b.file));
    return {
      route: req.route,
      ...(route.path !== req.route ? { pattern: route.path } : {}),
      page: { ...route.page },
      own,
      shared,
      screens: screens.length,
      ...(route.file && route.file !== page ? { declaredAt: `${route.file}:${route.line}` } : {}),
    };
  } catch {
    return undefined;
  }
}

/**
 * The selection a screen run is anchored on (#1138): the page's first JSX element at or after the component's line (the
 * screen's root element), as a selection token the server makes itself (it read the file), so a zero-config project
 * takes it like one the editor sent. Falls back to the page's plain `file:line`.
 */
export function screenSelectionSrc(root: string, screen: Pick<ScreenScope, "page">): string {
  const { file, line } = screen.page;
  try {
    const text = readFileSync(resolveInsideRoot(root, file), "utf8");
    const lines = text.split("\n");
    // #1894: an Astro page's markup starts after its `---` frontmatter (TypeScript, where `<T>` is no element).
    const fence = file.endsWith(".astro") && lines[0]?.trim() === "---" ? lines.findIndex((l, i) => i > 0 && l.trim() === "---") : -1;
    for (let i = Math.max(0, line - 1, fence + 1); i < lines.length; i++) {
      const col = lines[i]!.search(/<[A-Za-z_$]/);
      if (col < 0) continue;
      return makeSelectionToken(`${file}:${i + 1}:${col + 1}`, text, i + 1, col + 1) ?? `${file}:${i + 1}:${col + 1}`;
    }
  } catch {
    // Unreadable: the plain location, which resolveSelection then judges.
  }
  return `${file}:${line}`;
}
