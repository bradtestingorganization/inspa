/** Inspa overlay protocol: request holds (loading / error / network states). Re-exported by `../protocol.ts`; see its header for the rules. */

import { PROTOCOL_VERSION } from "./core.js";

/**
 * Forced request states (#307): the overlay holds the page's same-origin `fetch`
 * calls (Loading) or answers them with an error (Request error: a 500, or a
 * network error), so a designer can see and design those states with no app
 * changes. The state lives in the app's URL as `?__inspa_requests=<mode>`
 * (plus `__inspa_requests_match=<filter>`), so it survives a reload, is
 * recorded on every session step's route, and step screenshots are shot in it.
 * The UI switches it with `inspa:request-hold`; the overlay reloads the page
 * so its data is fetched again (switching Loading off just releases the held
 * requests) and reports `inspa:requests` whenever the count changes.
 */
export const REQUEST_HOLD_MODES = ["loading", "error", "network"] as const;
export type RequestHoldMode = (typeof REQUEST_HOLD_MODES)[number];
export interface RequestHold {
  /** `loading`: hold until switched off. `error`: answer with a 500. `network`: fail like a dropped connection. */
  mode: RequestHoldMode;
  /** Only requests whose URL contains this (or matches it as a glob with `*`). Empty/absent: all same-origin requests. */
  match?: string;
}
/** The app URL query parameters that carry the forced request state. */
export const REQUESTS_QUERY = "__inspa_requests";
export const REQUESTS_MATCH_QUERY = "__inspa_requests_match";

/** The hold if well-formed, else null. The filter is trimmed and capped at 200 chars. */
export function parseRequestHold(v: unknown): RequestHold | null {
  if (!v || typeof v !== "object") return null;
  const o = v as { mode?: unknown; match?: unknown };
  if (typeof o.mode !== "string" || !(REQUEST_HOLD_MODES as readonly string[]).includes(o.mode)) return null;
  const match = typeof o.match === "string" ? o.match.trim().slice(0, 200) : "";
  return { mode: o.mode as RequestHoldMode, ...(match ? { match } : {}) };
}

/** The forced request state a route (path + query + hash, or a full URL) carries, or null. */
export function requestHoldOf(route: string): RequestHold | null {
  let q: URLSearchParams;
  try {
    q = new URL(route, "http://x").searchParams;
  } catch {
    return null;
  }
  return parseRequestHold({ mode: q.get(REQUESTS_QUERY), match: q.get(REQUESTS_MATCH_QUERY) ?? undefined });
}

/** `route` with the forced request state set to `hold`, or removed with null. Other parameters and the hash are kept. */
export function withRequestHold(route: string, hold: RequestHold | null): string {
  const u = new URL(route, "http://x");
  u.searchParams.delete(REQUESTS_QUERY);
  u.searchParams.delete(REQUESTS_MATCH_QUERY);
  if (hold) {
    u.searchParams.set(REQUESTS_QUERY, hold.mode);
    if (hold.match) u.searchParams.set(REQUESTS_MATCH_QUERY, hold.match);
  }
  return u.pathname + u.search + u.hash;
}

/** Same hold (mode and filter), treating null as off. */
export function sameRequestHold(a: RequestHold | null, b: RequestHold | null): boolean {
  return a === b || (!!a && !!b && a.mode === b.mode && (a.match ?? "") === (b.match ?? ""));
}

/** `Loading`, `Request error (500)`, `Request error (network)`. */
export function requestHoldLabel(hold: Pick<RequestHold, "mode">): string {
  return hold.mode === "loading" ? "Loading" : hold.mode === "error" ? "Request error (500)" : "Request error (network)";
}

/**
 * Whether a forced request state applies to a request for `url` made by a page at
 * `origin`: same-origin only, never the dev server's own requests (`/@vite/…`,
 * `/__inspa/…`, `/node_modules/…`). With a filter: a substring of the URL, or with
 * `*` a glob over the whole path + query (or the whole URL).
 */
export function requestMatches(url: string, origin: string, match?: string): boolean {
  const base = origin.replace(/\/+$/, "");
  let u: URL;
  try {
    u = new URL(url, base + "/");
  } catch {
    return false;
  }
  if (u.origin !== base) return false;
  const p = u.pathname;
  if (p.startsWith("/@") || p.startsWith("/__") || p.startsWith("/node_modules/")) return false;
  const filter = match?.trim();
  if (!filter) return true;
  const rel = p + u.search;
  if (filter.includes("*")) {
    const re = new RegExp("^" + filter.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
    return re.test(rel) || re.test(u.href);
  }
  return u.href.includes(filter) || rel.includes(filter);
}

/** UI → app (#307): force (or with null, stop forcing) a request state on the page. */
export interface RequestHoldMessage {
  type: "inspa:request-hold";
  version: typeof PROTOCOL_VERSION;
  hold: RequestHold | null;
}

/** App → UI (#307): the forced request state, how many requests it holds right now, and the requests seen on this page. */
export interface RequestsMessage {
  type: "inspa:requests";
  version: typeof PROTOCOL_VERSION;
  hold: RequestHold | null;
  held: number;
  /** Same-origin request paths (path + query) this page made, newest last, at most 20: suggestions for the filter. */
  seen: string[];
}

/** This file's messages by direction: ../protocol.ts builds `OverlayToUiMessage` / `UiToOverlayMessage` from these. */
export type RequestsToUiMessage = RequestsMessage;
export type RequestsToOverlayMessage = RequestHoldMessage;
