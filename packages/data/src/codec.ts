/**
 * The file name of a fixture <-> what it answers (DA-3).
 *
 *   `GET api.invoices.json`          GET /api/invoices
 *   `GET api.invoices.[id].json`     GET /api/invoices/:id (a `[param]` segment matches any one segment)
 *   `GET api.invoices~page=2.json`   the same, only when the query has page=2 (`~` starts the query)
 *   `gql.GetCustomers.json`          the GraphQL operation GetCustomers
 *   `trpc.invoices.list.json`        the tRPC procedure invoices.list
 *
 * Path segments are joined with `.`; characters a file name or the codec cannot carry are `%XX` escaped, so a
 * segment with a dot (`v1.2`) is `v1%2E2`. The root path is `GET _root.json`.
 */

export type FixtureKey =
  | { kind: "rest"; method: string /** `/api/invoices/[id]` */; path: string; query?: Record<string, string> }
  | { kind: "gql"; operation: string }
  | { kind: "trpc"; procedure: string };

const ESCAPE = /[%.<>:"\\|?*~\s/[\]]/g;
const hex = (c: string): string => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`;
const PARAM = /^\[([A-Za-z_][\w-]*)\]$/;

function encodeSegment(segment: string): string {
  return PARAM.test(segment) ? segment : segment.replace(ESCAPE, hex);
}
function decodeSegment(segment: string): string {
  if (PARAM.test(segment)) return segment;
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}
const encodeQueryPart = (s: string): string => s.replace(/[%.<>:"\\|?*~\s/&=]/g, hex);

/** The path as segments: `/api/invoices/` -> [`api`, `invoices`]. Empty for the root. */
export function pathSegments(path: string): string[] {
  return path.split("/").filter(Boolean);
}

/** `fixtureFileName({ kind: "rest", method: "get", path: "/api/invoices/[id]" })` -> `GET api.invoices.[id].json`. */
export function fixtureFileName(key: FixtureKey): string {
  return `${fixtureStem(key)}.json`;
}

/** The file name without `.json`: the key of the manifest's `endpoints`. */
export function fixtureStem(key: FixtureKey): string {
  if (key.kind === "gql") return `gql.${key.operation}`;
  if (key.kind === "trpc") return `trpc.${key.procedure}`;
  const segs = pathSegments(key.path).map(encodeSegment).join(".") || "_root";
  const q = Object.entries(key.query ?? {})
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${encodeQueryPart(k)}=${encodeQueryPart(v)}`)
    .join("&");
  return `${key.method.toUpperCase()} ${segs}${q ? `~${q}` : ""}`;
}

/** The inverse of `fixtureFileName`; null for a name that is not a fixture's (`.json` optional). */
export function parseFixtureName(fileName: string): FixtureKey | null {
  const stem = fileName.replace(/\.json$/, "");
  if (stem.startsWith("gql.")) return stem.length > 4 && !/[\s/]/.test(stem) ? { kind: "gql", operation: stem.slice(4) } : null;
  if (stem.startsWith("trpc.")) return stem.length > 5 && !/[\s/]/.test(stem) ? { kind: "trpc", procedure: stem.slice(5) } : null;
  const space = stem.indexOf(" ");
  const method = stem.slice(0, space);
  if (space < 1 || !/^[A-Za-z]+$/.test(method)) return null;
  const rest = stem.slice(space + 1);
  const tilde = rest.indexOf("~");
  const pathPart = tilde < 0 ? rest : rest.slice(0, tilde);
  if (!pathPart) return null;
  const segs = pathPart === "_root" ? [] : pathPart.split(".").map(decodeSegment);
  if (segs.some((s) => s === "")) return null;
  const key: FixtureKey = { kind: "rest", method: method.toUpperCase(), path: `/${segs.join("/")}` };
  if (tilde >= 0) {
    const query: Record<string, string> = {};
    for (const pair of rest.slice(tilde + 1).split("&")) {
      const eq = pair.indexOf("=");
      if (eq < 1) return null;
      query[decodeSegment(pair.slice(0, eq))] = decodeSegment(pair.slice(eq + 1));
    }
    key.query = query;
  }
  return key;
}

/** The `[param]` names of a path pattern. */
export function paramNames(path: string): string[] {
  return pathSegments(path).flatMap((s) => PARAM.exec(s)?.[1] ?? []);
}

/**
 * `pattern` (`/api/invoices/[id]`) against a concrete path: the parameters, or null. Literal segments are compared
 * exactly (after decoding); `literals` counts them, so a literal match can outrank a parameter one.
 */
export function matchPath(pattern: string, path: string): { params: Record<string, string>; literals: number } | null {
  const want = pathSegments(pattern);
  const got = pathSegments(path);
  if (want.length !== got.length) return null;
  const params: Record<string, string> = {};
  let literals = 0;
  for (let i = 0; i < want.length; i++) {
    const w = want[i] as string;
    const g = decodeSegment(got[i] as string);
    const p = PARAM.exec(w);
    if (p) params[p[1] as string] = g;
    else if (decodeSegment(w) === g) literals++;
    else return null;
  }
  return { params, literals };
}

/**
 * How well `pattern` (`/invoices/[id]`) fits the end of an address, or null: more of its words count most, then that the
 * last one is among them (`/articles/feed` is the feed, not an article called so).
 */
export function matchEnd(pattern: string, path: string): { params: Record<string, string>; score: number } | null {
  const [want, got] = [pathSegments(pattern), pathSegments(path)];
  const m = want.length && want.length <= got.length ? matchPath(pattern, `/${got.slice(-want.length).join("/")}`) : null;
  return m?.literals ? { params: m.params, score: m.literals * 100 + (PARAM.test(want.at(-1)!) ? 0 : 50) + want.length } : null;
}
