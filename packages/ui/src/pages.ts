/**
 * Pages (#264): which route the canvas is on, a back/forward stack the UI owns, and the
 * list the Pages tab shows (discovered routes plus the ones visited this session).
 *
 * The UI keeps its own stack instead of trusting the frame's history: `history.back()`
 * inside the iframe walks the *joint* session history, so at the app's first entry it
 * would navigate the Inspa UI itself. Back/forward are only offered when the stack has
 * somewhere to go.
 */
import type { AppRoute } from "./api.js";

/** `/path?query#hash` of an app URL; null for something that isn't a URL. */
export function routeOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.pathname + u.search + u.hash;
  } catch {
    return null;
  }
}

/** The path part of a route (no query or hash), for matching it to a discovered route. */
export const pathPart = (route: string) => route.replace(/[?#].*$/, "") || "/";

export interface NavState {
  stack: string[];
  at: number;
  /** A back/forward the UI asked the app for and is waiting to see. */
  pending: "back" | "forward" | null;
}

export const EMPTY_NAV: NavState = { stack: [], at: -1, pending: null };

export type NavAction =
  /** The app reported a route (`inspa:ready` on a full load, `inspa:route` otherwise). */
  | { type: "seen"; route: string }
  /** The UI asked the app to go back or forward. */
  | { type: "go"; to: "back" | "forward" };

const MAX_STACK = 100;

export function navReducer(s: NavState, a: NavAction): NavState {
  if (a.type === "go") {
    if (a.to === "back" ? !canBack(s) : !canForward(s)) return s;
    return { ...s, pending: a.to };
  }
  const cur = s.stack[s.at];
  if (a.route === cur) return s.pending ? { ...s, pending: null } : s;
  if (s.pending === "back" && s.stack[s.at - 1] === a.route) return { ...s, at: s.at - 1, pending: null };
  if (s.pending === "forward" && s.stack[s.at + 1] === a.route) return { ...s, at: s.at + 1, pending: null };
  // Anything else (a link clicked in the app, a redirect) is a new entry; forward history is dropped.
  const stack = [...s.stack.slice(0, s.at + 1), a.route].slice(-MAX_STACK);
  return { stack, at: stack.length - 1, pending: null };
}

export const canBack = (s: NavState) => s.at > 0;
export const canForward = (s: NavState) => s.at >= 0 && s.at < s.stack.length - 1;
export const currentRoute = (s: NavState): string | null => s.stack[s.at] ?? null;

export interface PageItem {
  /** What to navigate to (a discovered path, or a visited route with its query). */
  route: string;
  label: string;
  dynamic: boolean;
  /** Where it comes from: the app's source, or only seen while designing. */
  origin: "app" | "visited";
  /** `file:line` of the declaration, for discovered routes. */
  where?: string;
}

/** Discovered routes first (in their order), then visited routes that aren't one of them. */
export function pageItems(routes: AppRoute[], visited: string[]): PageItem[] {
  const items: PageItem[] = routes.map((r) => ({
    route: r.path,
    label: r.label,
    dynamic: r.dynamic,
    origin: "app",
    ...(r.file ? { where: `${r.file}:${r.line}` } : {}),
  }));
  const known = new Set(routes.map((r) => r.path));
  const seen = new Set<string>();
  for (const v of visited) {
    if (known.has(v) || seen.has(v)) continue;
    seen.add(v);
    items.push({ route: v, label: v, dynamic: false, origin: "visited" });
  }
  return items;
}

/** Is `route` (with its query) the page `item` stands for? */
export function isCurrent(item: PageItem, route: string | null): boolean {
  if (!route) return false;
  return item.origin === "visited" ? item.route === route : item.route === pathPart(route);
}
