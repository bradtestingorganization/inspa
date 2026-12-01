/**
 * Gaps (DA-6, "Gaps, Live URL and data SDKs"): a request of the frame that no fixture answers. Pure, so the service
 * worker, the overlay's relay and the editor's chip all use the same words.
 */
import { fixtureStem, parseFixtureName } from "./codec.js";

/** What the worker reports for one unanswered call, and the editor lists. `key` is the matcher's stem (`GET api.invoices`). */
export interface DataGap {
  key: string;
  method: string;
  /** Path and query, origin stripped: `/api/invoices?page=2`. */
  path: string;
  /** The empty answer is a list (`[]`), not an object. */
  list: boolean;
  /** Firebase and friends: nothing here can answer them, only a Live URL (DA-9 adapts them later). */
  needsLive?: boolean;
}

const ID = /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{24})$/i;
const NEEDS_LIVE = /(?:^|\.)(?:firestore\.googleapis\.com|firebaseio\.com|identitytoolkit\.googleapis\.com|securetoken\.googleapis\.com)$/;
const API_PATH = /^\/(?:api|trpc|graphql|gql|rest|v\d+|_next\/data)(?:\/|$)/i;

/** The host is one the worker can't answer from files (Firebase). WebSockets never reach a service worker; they need a Live URL too. */
export const needsLiveHost = (host: string): boolean => NEEDS_LIVE.test(host.toLowerCase());

const text = (b: unknown): string => (typeof b === "string" ? b : "");
function gqlOperation(url: URL, body: unknown): string | null {
  let o: unknown = url.searchParams.has("query") ? { operationName: url.searchParams.get("operationName"), query: url.searchParams.get("query") } : undefined;
  try {
    o ??= JSON.parse(text(body));
  } catch {
    return null;
  }
  const one = Array.isArray(o) ? o[0] : o;
  const r = one as { operationName?: unknown; query?: unknown } | null;
  if (!r || typeof r !== "object") return null;
  if (typeof r.operationName === "string" && r.operationName) return r.operationName;
  return /\b(?:query|mutation|subscription)\s+([A-Za-z_]\w*)/.exec(text(r.query))?.[1] ?? null;
}

/** The fixture stem that would answer this call: ids in the path become `[id]`, the query is left out, GraphQL and tRPC use their names. */
export function gapKey(method: string, rawUrl: string, body?: unknown): string {
  const url = new URL(rawUrl, "http://inspa.local");
  const m = method.toUpperCase();
  const trpc = /^\/(?:api\/)?trpc\/([^/]+)$/.exec(url.pathname)?.[1];
  if (trpc) return `trpc.${decodeURIComponent(trpc).split(",")[0]}`;
  if (m === "POST" || url.searchParams.has("query")) {
    const op = /graphql|gql/i.test(url.pathname) ? gqlOperation(url, body) : null;
    if (op) return `gql.${op}`;
  }
  const path = `/${url.pathname
    .split("/")
    .filter(Boolean)
    .map((s) => (ID.test(s) ? "[id]" : s))
    .join("/")}`;
  return fixtureStem({ kind: "rest", method: m, path });
}

const NOT_LISTS = /(?:status|news|series|access|address|progress|settings|stats|analytics|metadata|ss|us|is)$/i;
/** Is the empty answer a list? A GET whose last segment is a plural noun (`/api/invoices`); `[id]`, a verb or a singular name is an object. */
export function isListKey(key: string): boolean {
  const k = parseFixtureName(key);
  if (!k) return false;
  if (k.kind === "trpc") return /(?:^|\.)(?:list|getAll|all|search|find(?:Many)?)$/i.test(k.procedure);
  if (k.kind !== "rest" || k.method !== "GET") return false;
  const last = k.path.split("/").filter(Boolean).pop() ?? "";
  return /[a-z]s$/i.test(last) && !NOT_LISTS.test(last);
}

/** The empty 200 body for a gap. */
export function emptyBody(key: string): unknown {
  if (key.startsWith("gql.")) return { data: {} };
  if (key.startsWith("trpc.")) return { result: { data: isListKey(key) ? [] : null } };
  return isListKey(key) ? [] : {};
}

/**
 * A call the app makes for data (not a page's own asset): a write, one that asks for JSON, or a path that is an API's.
 * Anything else (a font, a static file, analytics) goes on to the network as it always did.
 */
export function looksLikeApiCall(method: string, rawUrl: string, accept: string | null, sameOrigin: boolean): boolean {
  const m = method.toUpperCase();
  if (m === "OPTIONS" || m === "HEAD") return false;
  if (m !== "GET") return true;
  const url = new URL(rawUrl, "http://inspa.local");
  if (needsLiveHost(url.hostname)) return true;
  if (/\bjson\b/i.test(accept ?? "")) return true;
  return sameOrigin ? API_PATH.test(url.pathname) : /^(?:api|rest|graphql)\.|\/(?:api|rest|graphql|trpc)(?:\/|$)/i.test(url.hostname + url.pathname);
}

/** One gap from a request. */
export function gapOf(method: string, rawUrl: string, body?: unknown): DataGap {
  const url = new URL(rawUrl, "http://inspa.local");
  const key = gapKey(method, rawUrl, body);
  return {
    key,
    method: method.toUpperCase(),
    path: `${url.pathname}${url.search}`,
    list: isListKey(key),
    ...(needsLiveHost(url.hostname) ? { needsLive: true } : {}),
  };
}
