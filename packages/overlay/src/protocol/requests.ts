/**
 * Inspa overlay protocol: request holds (loading / error / network states). Re-exported by `../protocol.ts`; see its header for the rules.
 *
 * The message shapes are zod schemas in `@inspa/protocol` (packages/protocol/src/overlay/requests.ts) and their types
 * are re-exported here, and the constants the schemas are built from come from the zod-free
 * `@inspa/protocol/overlay/constants` (#51). This file keeps what the overlay runs: its own constants and the helpers.
 */

import { REQUEST_HOLD_MODES } from "@inspa/protocol/overlay/constants";
import type { RequestHold, RequestHoldMode } from "@inspa/protocol";

export type {
  RequestHold,
  RequestHoldMessage,
  RequestHoldMode,
  RequestsMessage,
  RequestsToOverlayMessage,
  RequestsToUiMessage,
} from "@inspa/protocol";

export { REQUEST_HOLD_MODES };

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

/** `Loading`, `Request error (500)`, `Request error (network)`, `Request error (404)`, `Request error (403)`. */
export function requestHoldLabel(hold: Pick<RequestHold, "mode">): string {
  if (hold.mode === "loading") return "Loading";
  return `Request error (${{ error: "500", network: "network", "not-found": "404", "no-access": "403" }[hold.mode]})`;
}

/**
 * Whether a forced request state applies to a request for `url` made by a page at
 * `origin`: same-origin only, never the dev server's own requests (`/@vite/…`,
 * `/__inspa/…`, `/node_modules/…`, Next's `/_next/…`). With a filter: a substring of the URL, or with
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
  // Next's own files (#1898): its Pages Router fetches /_next/static/<build>/_devMiddlewareManifest.json and calls
  // `.some` on the JSON, so a forced 500 body there threw in the page, and a held one stalled its navigation.
  if (p.startsWith("/_next/")) return false;
  // The app's own code, which Inspa reads to say where an element is written: never the page's data.
  if (/\.(?:[cm]?[jt]sx?|css|map|vue|svelte|astro|mdx)$/.test(p)) return false;
  const filter = match?.trim();
  if (!filter) return true;
  const rel = p + u.search;
  if (filter.includes("*")) {
    const re = new RegExp(
      "^" +
        filter
          .split("*")
          .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
          .join(".*") +
        "$",
    );
    return re.test(rel) || re.test(u.href);
  }
  return u.href.includes(filter) || rel.includes(filter);
}
