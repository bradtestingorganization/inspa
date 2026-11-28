/**
 * Inspa overlay protocol: routes, data states and the canvas view. Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/routes.ts) and their types
 * are re-exported here. This file keeps what the overlay runs: the constants and the helpers.
 */

import type { DataStates } from "@inspa/protocol";

export type {
  DataStates,
  GetLinksMessage,
  GetViewMessage,
  GotoMessage,
  LinksMessage,
  NavigateMessage,
  PageSrcsMessage,
  RouteGoMessage,
  RouteMessage,
  RoutesToOverlayMessage,
  RoutesToUiMessage,
  ViewMessage,
  WatchViewMessage,
} from "@inspa/protocol";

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

/** A path the overlay will navigate to: starts with one `/`, no scheme or host, at most 2000 chars. */
export function isAppPath(path: unknown): path is string {
  if (typeof path !== "string" || path.length > 2000 || !/^\/(?![/\\])/.test(path)) return false;
  for (let i = 0; i < path.length; i++) if (path.charCodeAt(i) < 0x20) return false;
  return true;
}

/** Most links one `inspa:links` answer carries. */
export const MAX_PAGE_LINKS = 200;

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
