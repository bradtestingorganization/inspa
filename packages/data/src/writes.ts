/**
 * Writes (DA-7, master doc › Architecture 3 · Data without a backend): POST, PUT, PATCH and DELETE change an in-memory
 * copy of the fixtures, so "Create invoice" adds a row and the list shows it. Pure (no fs, no clock): the service worker
 * keeps one `WriteStore` per page load (a reload starts clean) and the Node preload one per process; nothing is written to
 * files (`Save as state` does that, from `dirtyFiles`).
 *
 * A collection is a `GET` fixture with a literal path whose body is an array (`GET api.invoices`). Its rows are copied
 * into the store on the first write; after that `GET /api/invoices` answers the copy, and `GET /api/invoices/<id>`
 * (with no explicit `GET api.invoices.[id]` file; an explicit file wins) answers the row with that id.
 * A write to a path with no collection fixture is no match here; the worker echoes it (`echoWrite`, no gap).
 * An explicit write fixture (`POST api.invoices.json`) still answers with its own status and body, and the copy changes anyway.
 *
 * shortcuts: only array bodies are collections (a `{ data: [...] }` envelope is not), ids are matched on the row's `id`,
 * a nested collection with a `[param]` in its path is not tracked, and GraphQL / tRPC writes are not mutated (their
 * fixture answers unchanged), since there is no schema to know what a mutation did.
 */
import { matchPath } from "./codec.js";
import { type FixtureAnswer, type FixtureEntry, type FixtureSet, type MatchRequest, type MatchResult, matchRequest } from "./match.js";

export interface WriteStore {
  /** The edited collections' rows, by fixture stem (`GET api.invoices`). */
  rows: Map<string, unknown[]>;
  /** Writes applied since the store was made or cleared. */
  count: number;
}
export const createWriteStore = (): WriteStore => ({ rows: new Map(), count: 0 });
export function clearWrites(store: WriteStore): void {
  store.rows.clear();
  store.count = 0;
}

/** The edited collections as `Save as state` writes them. */
export const dirtyFiles = (store: WriteStore): { key: string; body: unknown[] }[] => [...store.rows].map(([key, body]) => ({ key, body }));

const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const json = { "content-type": "application/json" };
const reply = (status: number, body: unknown, delayMs = 0): FixtureAnswer => ({ status, headers: json, delayMs, body });
const isRow = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const parse = (body: unknown): unknown => {
  if (typeof body !== "string") return body;
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
};

/** The collection fixture of `state` (else `data`) whose literal path is `pathname`. */
function collectionAt(set: FixtureSet, state: string, pathname: string): FixtureEntry | null {
  for (const folder of state === "data" ? ["data"] : [state, "data"]) {
    const e = set.entries.find(
      (x) =>
        x.state === folder &&
        x.key.kind === "rest" &&
        x.key.method === "GET" &&
        !x.key.query &&
        !x.key.path.includes("[") &&
        Array.isArray(x.fixture.body) &&
        matchPath(x.key.path, pathname),
    );
    if (e) return e;
  }
  return null;
}

const rowsOf = (store: WriteStore, e: FixtureEntry): unknown[] => store.rows.get(e.stem) ?? (e.fixture.body as unknown[]);

/** The id a new row gets: the next number, the next `PREFIX-n` in the style the rows use, or a uuid. */
function nextId(rows: readonly unknown[]): string | number {
  const ids = rows.flatMap((r) => (isRow(r) && (typeof r.id === "string" || typeof r.id === "number") ? [r.id] : []));
  if (ids.length && ids.every((i) => typeof i === "number")) return Math.max(...(ids as number[])) + 1;
  const m = ids.map((i) => /^(.*?)(\d+)$/.exec(String(i)));
  if (m.length && m.every(Boolean)) {
    const best = m.reduce((a, b) => (Number(b![2]) > Number(a![2]) ? b : a))!;
    const next = String(Number(best[2]) + 1);
    return `${best[1]}${next.padStart(best[2]!.length, "0")}`;
  }
  return globalThis.crypto.randomUUID();
}

/** The answer to a write no fixture covers (the worker gives it for API calls, with no gap): 201 for POST, 204 for DELETE, else 200, echoing the body. */
export function echoWrite(method: string, bodyText: string | undefined): FixtureAnswer | null {
  const m = method.toUpperCase();
  if (!WRITES.has(m)) return null;
  if (m === "DELETE") return { status: 204, headers: {}, delayMs: 0, body: undefined };
  return reply(m === "POST" ? 201 : 200, parse(bodyText) ?? {});
}

/** A request that is GraphQL or tRPC is the matcher's alone. */
function isOperation(url: URL, body: unknown): boolean {
  if (/\/trpc\//.test(url.pathname)) return true;
  const items = Array.isArray(body) ? body : [body];
  return items.some((i) => isRow(i) && typeof i.query === "string") || /graphql/i.test(url.pathname);
}

/**
 * `matchRequest` with the writes: a write changes the in-memory copy, a read of an edited collection (or of an item of
 * one) answers from it. Same results as `matchRequest` for everything else, including `held` (the loading state).
 */
export function matchWithWrites(set: FixtureSet, store: WriteStore, req: MatchRequest): MatchResult {
  const base = matchRequest(set, req);
  if (base.kind === "held") return base;
  const method = req.method.toUpperCase();
  const state = req.state ?? "data";
  const url = new URL(req.url, "http://inspa.local");
  const body = parse(req.body);
  const delayMs = base.kind === "answer" ? base.answer.delayMs : 0;
  const answer = (a: FixtureAnswer): MatchResult => ({ kind: "answer", answer: a, sources: ["writes"], params: {} });

  if (method === "GET" || method === "HEAD") {
    const list = collectionAt(set, state, url.pathname);
    if (list && store.rows.has(list.stem) && base.kind === "answer") return answer({ ...base.answer, body: rowsOf(store, list) });
    if (base.kind === "answer") return base; // an explicit item fixture wins
    const at = url.pathname.replace(/\/+$/, "").lastIndexOf("/");
    const parent = at > 0 ? collectionAt(set, state, url.pathname.slice(0, at)) : null;
    if (!parent) return base;
    const id = decodeURIComponent(url.pathname.replace(/\/+$/, "").slice(at + 1));
    const row = rowsOf(store, parent).find((r) => isRow(r) && String(r.id) === id);
    return answer(row === undefined ? reply(404, { error: "not found" }, parent.fixture.delay) : reply(200, row, parent.fixture.delay));
  }

  if (!WRITES.has(method) || isOperation(url, body)) return base;
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const at = path.lastIndexOf("/");
  const coll = collectionAt(set, state, path);
  const parent = coll ? null : collectionAt(set, state, path.slice(0, at) || "/");
  const target = coll ?? parent;
  const sent = isRow(body) ? body : {};
  const explicit = (fallback: FixtureAnswer): MatchResult => (base.kind === "answer" ? base : answer(fallback));
  if (!target) return base;

  const rows = [...rowsOf(store, target)];
  const commit = (next: unknown[]): void => {
    store.rows.set(target.stem, next);
    store.count++;
  };
  if (coll) {
    if (method !== "POST") return explicit(reply(405, { error: "method not allowed" }, delayMs));
    const created = { ...sent, ...("id" in sent ? {} : { id: nextId(rows) }) };
    commit([...rows, created]);
    return explicit(reply(201, created, delayMs));
  }
  const id = decodeURIComponent(path.slice(at + 1));
  const i = rows.findIndex((r) => isRow(r) && String(r.id) === id);
  if (i < 0) return explicit(reply(404, { error: "not found" }, delayMs));
  if (method === "POST") return explicit(reply(405, { error: "method not allowed" }, delayMs));
  if (method === "DELETE") {
    commit(rows.filter((_, j) => j !== i));
    return explicit({ status: 204, headers: {}, delayMs, body: undefined });
  }
  const old = rows[i] as Record<string, unknown>;
  const next = method === "PUT" ? { ...sent, id: old.id } : { ...old, ...sent };
  rows[i] = next;
  commit(rows);
  return explicit(reply(200, next, delayMs));
}
