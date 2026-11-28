/** Inspa overlay protocol: routes, data states and the canvas view. Re-exported by `../protocol.ts`; see its header for the rules. */

import { PROTOCOL_VERSION } from "./core.js";

/**
 * Data states (#291): the app shows each one when the URL query parameter `query`
 * is set to that value (e.g. `?state=empty`); without it, the app shows live data.
 */
export interface DataStates {
  query: string;
  values: string[];
}

/** Most data states the UI offers. */
export const MAX_DATA_STATES = 12;

/** The declaration if it is well-formed (a short query name, 1–12 short distinct values), else null. */
export function parseDataStates(v: unknown): DataStates | null {
  if (!v || typeof v !== "object") return null;
  const o = v as { query?: unknown; values?: unknown };
  if (typeof o.query !== "string" || !/^[\w.-]{1,64}$/.test(o.query) || !Array.isArray(o.values)) return null;
  const values: string[] = [];
  for (const x of o.values) {
    if (typeof x !== "string" || !/^[\w.-]{1,64}$/.test(x) || values.includes(x)) continue;
    values.push(x);
    if (values.length === MAX_DATA_STATES) break;
  }
  return values.length ? { query: o.query, values } : null;
}

/**
 * `route` (path + query + hash) with the data-state parameter set to `value`, or
 * removed with null. Other query parameters and the hash are kept.
 */
export function withDataState(route: string, query: string, value: string | null): string {
  const u = new URL(route, "http://x");
  if (value === null) u.searchParams.delete(query);
  else u.searchParams.set(query, value);
  return u.pathname + u.search + u.hash;
}

/** The declared data state `route` shows, or null for live data (absent or undeclared value). */
export function dataStateOf(route: string, decl: DataStates): string | null {
  let v: string | null;
  try {
    v = new URL(route, "http://x").searchParams.get(decl.query);
  } catch {
    return null;
  }
  return v !== null && decl.values.includes(v) ? v : null;
}

/**
 * UI → app: walk the selection to the nearest stamped ancestor (`parent`) or
 * back to the child it came from (`child`). Same as Alt+ArrowUp / Alt+ArrowDown
 * inside the app; the UI forwards those keys when focus is in its own window.
 */
export interface NavigateMessage {
  type: "inspa:navigate";
  version: typeof PROTOCOL_VERSION;
  to: "parent" | "child";
}

/** App → UI (#264): the app's URL changed without a reload (client-side navigation). */
export interface RouteMessage {
  type: "inspa:route";
  version: typeof PROTOCOL_VERSION;
  /** `location.href` of the app. */
  url: string;
}

/**
 * UI → app (#264): navigate. `path` (same-origin, starting with one `/`) is pushed
 * onto the app's history and announced with `popstate`; `to` walks the history.
 */
export interface RouteGoMessage {
  type: "inspa:route-go";
  version: typeof PROTOCOL_VERSION;
  path?: string;
  to?: "back" | "forward";
  /** With `path` (#291): replace the current history entry instead of pushing one. */
  replace?: boolean;
}

/** A path the overlay will navigate to: starts with one `/`, no scheme or host, at most 2000 chars. */
export function isAppPath(path: unknown): path is string {
  if (typeof path !== "string" || path.length > 2000 || !/^\/(?![/\\])/.test(path)) return false;
  for (let i = 0; i < path.length; i++) if (path.charCodeAt(i) < 0x20) return false;
  return true;
}

/** UI → app (#187): ask where the app is (URL and scroll). Answered with `inspa:view` to the asking origin. */
export interface GetViewMessage {
  type: "inspa:get-view";
  version: typeof PROTOCOL_VERSION;
}

/** App → UI (#187): answer to `inspa:get-view`. */
export interface ViewMessage {
  type: "inspa:view";
  version: typeof PROTOCOL_VERSION;
  /** `location.href` of the app. */
  url: string;
  scrollX: number;
  scrollY: number;
  /** Peek before (#1369): the primary selection's box in the viewport right now, when something is selected. */
  selected?: { x: number; y: number; width: number; height: number };
}

/**
 * UI → app (#187): scroll to this position. The overlay retries for a short
 * while (about 2 s) until the page is tall enough, since the app may still be rendering.
 */
export interface GotoMessage {
  type: "inspa:goto";
  version: typeof PROTOCOL_VERSION;
  scrollX: number;
  scrollY: number;
}

/** UI → app (#272): post `inspa:view` to this origin whenever the URL or scroll changes (`on: false` stops). */
export interface WatchViewMessage {
  type: "inspa:watch-view";
  version: typeof PROTOCOL_VERSION;
  on: boolean;
}

/** App → UI (#299): every distinct `data-inspa-src` on the page, after `inspa:note-markers` and on change. */
export interface PageSrcsMessage {
  type: "inspa:page-srcs";
  version: typeof PROTOCOL_VERSION;
  url: string;
  srcs: string[];
}

/** Most links one `inspa:links` answer carries. */
export const MAX_PAGE_LINKS = 200;

/**
 * UI → app (#1374): ask which pages this page links to. Answered with `inspa:links` to the
 * asking origin. The canvas asks each page once on a project's first run, to draw arrows
 * between the screens that link to each other.
 */
export interface GetLinksMessage {
  type: "inspa:get-links";
  version: typeof PROTOCOL_VERSION;
}

/** App → UI (#1374): answer to `inspa:get-links`. */
export interface LinksMessage {
  type: "inspa:links";
  version: typeof PROTOCOL_VERSION;
  /** `location.href` of the app. */
  url: string;
  /**
   * The same-origin paths the anchors (`<a href>`, which is what router links render) in the
   * page's content point to: no query or hash, each once, in document order. With `nav`, at
   * most `MAX_PAGE_LINKS`.
   */
  links: string[];
  /** Paths that only the app's navigation (a `<nav>`, the page's header or footer) points to. */
  nav: string[];
}

/** Keep the well-formed app paths of an `inspa:links` answer. */
export function parsePageLinks(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const x of v) {
    if (!isAppPath(x) || out.includes(x)) continue;
    out.push(x);
    if (out.length === MAX_PAGE_LINKS) break;
  }
  return out;
}

/** This file's messages by direction: ../protocol.ts builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export type RoutesToUiMessage = ViewMessage | RouteMessage | PageSrcsMessage | LinksMessage;
export type RoutesToOverlayMessage = NavigateMessage | GetViewMessage | GotoMessage | WatchViewMessage | RouteGoMessage | GetLinksMessage;
