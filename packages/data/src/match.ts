/**
 * The matcher (DA-3): a request + the frame's state -> the fixture that answers it. Pure: no fs, no Node APIs, only
 * `URL` and JSON, so a service worker (DA-1) and the Node preload (DA-2) can import it.
 *
 * - REST: method + path with `[param]` segments, any host unless the manifest pins one; query strings are ignored
 *   unless the file name carries them (every pair in the name must be in the request).
 * - GraphQL: by operation name (`gql.<Operation>`), from the body, a batch array, or `?operationName=`.
 * - tRPC: by procedure (`trpc.<path>`); `/trpc/a.b,c.d` batch calls are split and answered as one batch.
 * - States: the frame's state picks the folder; a missing file falls back to `data/`. `loading` is held, never
 *   answered. Error files carry their own status, headers and delay.
 */

import { type DataFixture, DataFixtureSchema, type FixtureManifest, FixtureManifestSchema } from "@inspa/protocol";
import { type FixtureKey, fixtureStem, matchPath, parseFixtureName } from "./codec.js";

/** A fixture file as read: its state folder, its name (with or without `.json`) and its parsed JSON. */
export interface FixtureFile {
  state: string;
  name: string;
  content: unknown;
}

export interface FixtureEntry {
  state: string;
  /** The file name without `.json`; the manifest's key. */
  stem: string;
  key: FixtureKey;
  fixture: DataFixture;
}

export interface FixtureSet {
  manifest: FixtureManifest;
  entries: FixtureEntry[];
  /** Files that were skipped, one line each (a name that is no fixture's, an envelope that does not parse). */
  problems: string[];
}

/** A file is an envelope when it is an object with only `status`/`headers`/`delay`/`body` keys, at least one of them; else it is the bare body. */
export function parseDataFixture(content: unknown): DataFixture {
  const isObject = typeof content === "object" && content !== null && !Array.isArray(content);
  if (isObject && ["status", "headers", "delay", "body"].some((k) => k in content)) {
    const parsed = DataFixtureSchema.safeParse(content);
    if (parsed.success) return parsed.data;
  }
  return DataFixtureSchema.parse({ body: content });
}

export function createFixtureSet(files: readonly FixtureFile[], manifest?: unknown): FixtureSet {
  const problems: string[] = [];
  const m = FixtureManifestSchema.safeParse(manifest ?? { version: 1 });
  if (!m.success) problems.push("_manifest.json: not a fixture manifest; ignored");
  const entries: FixtureEntry[] = [];
  for (const f of files) {
    const key = parseFixtureName(f.name);
    if (!key) {
      problems.push(`${f.state}/${f.name}: not a fixture file name`);
      continue;
    }
    entries.push({ state: f.state, stem: fixtureStem(key), key, fixture: parseDataFixture(f.content) });
  }
  return { manifest: m.success ? m.data : { version: 1, endpoints: {} }, entries, problems };
}

export interface MatchRequest {
  method: string;
  /** Absolute (`https://api.x.com/a?b=1`) or a path with its query. */
  url: string;
  /** The request body: parsed JSON, or its text (read for GraphQL operations). */
  body?: unknown;
  /** The frame's state folder. Default `data`. */
  state?: string;
}

export interface FixtureAnswer {
  status: number;
  headers: Record<string, string>;
  delayMs: number;
  /** The JSON value to send, or a string sent as it is. Undefined: no body. */
  body: unknown;
}

export type MatchResult =
  | { kind: "none" }
  /** The `loading` state: a fixture exists, so the request is never answered. */
  | { kind: "held"; sources: string[] }
  | {
      kind: "answer";
      answer: FixtureAnswer /** `state/stem` of each file used. */;
      sources: string[] /** Path parameters (REST). */;
      params: Record<string, string>;
    };

/** The body as the bytes to send and its content type. */
export function answerBody(answer: FixtureAnswer): { text: string; contentType: string } {
  const ct = Object.entries(answer.headers).find(([k]) => k.toLowerCase() === "content-type")?.[1];
  if (answer.body === undefined) return { text: "", contentType: ct ?? "application/json" };
  if (typeof answer.body === "string") return { text: answer.body, contentType: ct ?? "text/plain; charset=utf-8" };
  return { text: JSON.stringify(answer.body), contentType: ct ?? "application/json" };
}

interface Hit {
  entry: FixtureEntry;
  params: Record<string, string>;
  score: number;
}

/** Entries of `state`, else of `data`. `held` is set when the state is `loading`. */
function folders(state: string): string[] {
  return state === "data" ? ["data"] : [state, "data"];
}

function entryHost(set: FixtureSet, e: FixtureEntry): string | undefined {
  return set.manifest.endpoints[e.stem]?.host ?? set.manifest.host;
}

function findRest(set: FixtureSet, state: string, method: string, url: URL, absolute: boolean): Hit | null {
  for (const folder of folders(state)) {
    let best: Hit | null = null;
    for (const e of set.entries) {
      if (e.state !== folder || e.key.kind !== "rest" || e.key.method !== method) continue;
      const host = entryHost(set, e);
      if (host && !(absolute && url.host === host)) continue;
      const m = matchPath(e.key.path, url.pathname);
      if (!m) continue;
      const q = Object.entries(e.key.query ?? {});
      if (!q.every(([k, v]) => url.searchParams.getAll(k).includes(v))) continue;
      const score = m.literals * 100 + q.length;
      if (!best || score > best.score) best = { entry: e, params: m.params, score };
    }
    if (best) return best;
  }
  return null;
}

function findNamed(set: FixtureSet, state: string, kind: "gql" | "trpc", name: string, url: URL, absolute: boolean): Hit | null {
  for (const folder of folders(state)) {
    const e = set.entries.find(
      (x) => x.state === folder && x.key.kind === kind && (x.key.kind === "gql" ? x.key.operation : (x.key as { procedure: string }).procedure) === name,
    );
    if (!e) continue;
    const host = entryHost(set, e);
    if (host && !(absolute && url.host === host)) continue;
    return { entry: e, params: {}, score: 0 };
  }
  return null;
}

function toAnswer(f: DataFixture, body: unknown = f.body): FixtureAnswer {
  return { status: f.status, headers: { ...f.headers }, delayMs: f.delay, body };
}

const source = (h: Hit): string => `${h.entry.state}/${h.entry.stem}`;

function asJson(body: unknown): unknown {
  if (typeof body !== "string") return body;
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** The GraphQL operation names of a request, one per batch item; null when it is not a GraphQL request. */
function graphqlOperations(url: URL, body: unknown): string[] | null {
  const items = asJson(body);
  const list = Array.isArray(items) ? items : items && typeof items === "object" ? [items] : [];
  const names: string[] = [];
  for (const item of list as Record<string, unknown>[]) {
    const op = typeof item?.operationName === "string" && item.operationName ? item.operationName : undefined;
    const fromQuery = typeof item?.query === "string" ? /\b(?:query|mutation|subscription)\s+([A-Za-z_]\w*)/.exec(item.query)?.[1] : undefined;
    const name = op ?? fromQuery;
    if (!name) return null;
    names.push(name);
  }
  if (names.length) return names;
  const op = url.searchParams.get("operationName") ?? /\b(?:query|mutation|subscription)\s+([A-Za-z_]\w*)/.exec(url.searchParams.get("query") ?? "")?.[1];
  return op ? [op] : null;
}

function trpcProcedures(url: URL): string[] | null {
  const m = /\/trpc\/([^/]+)$/.exec(url.pathname);
  if (!m) return null;
  let last = m[1] as string;
  try {
    last = decodeURIComponent(last);
  } catch {
    /* keep it raw */
  }
  return last.split(",").filter(Boolean);
}

const hasBodyEnvelope = (b: unknown): boolean => typeof b === "object" && b !== null && !Array.isArray(b) && ("data" in b || "errors" in b);

/** Answer many calls of one HTTP request (a GraphQL or tRPC batch) from their hits: held if any is, else one body. */
function combine(state: string, hits: Hit[], one: (h: Hit) => unknown, many: boolean): MatchResult {
  const sources = hits.map(source);
  if (state === "loading") return { kind: "held", sources };
  const answers = hits.map((h) => toAnswer(h.entry.fixture));
  const bodies = hits.map(one);
  const first = answers[0] as FixtureAnswer;
  return {
    kind: "answer",
    sources,
    params: {},
    answer: {
      // shortcut: a batch carries its calls' statuses inside the body, so it is a 200; a single call keeps its file's status.
      status: many ? 200 : first.status,
      headers: { "content-type": "application/json", ...(many ? {} : first.headers) },
      delayMs: Math.max(...answers.map((a) => a.delayMs)),
      body: many ? bodies : bodies[0],
    },
  };
}

/**
 * The fixture (or fixtures, for a batch) that answers a request. `none`: nothing matches, so the request goes on to
 * the Live URL or is a gap. `held`: the frame is in `loading` and a fixture exists.
 */
export function matchRequest(set: FixtureSet, req: MatchRequest): MatchResult {
  const state = req.state ?? "data";
  const method = req.method.toUpperCase();
  const absolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(req.url);
  let url: URL;
  try {
    url = new URL(req.url, "http://inspa.local");
  } catch {
    return { kind: "none" };
  }

  const ops = graphqlOperations(url, req.body);
  if (ops) {
    const hits = ops.map((o) => findNamed(set, state, "gql", o, url, absolute));
    if (hits.every(Boolean)) {
      // shortcut: a fixture body is the `data` payload (wrapped as `{ data }`), or already `{ data/errors }`.
      const wrap = (h: Hit): unknown => (hasBodyEnvelope(h.entry.fixture.body) ? h.entry.fixture.body : { data: h.entry.fixture.body ?? null });
      return combine(state, hits as Hit[], wrap, Array.isArray(asJson(req.body)));
    }
  }

  const procs = trpcProcedures(url);
  if (procs?.length) {
    const hits = procs.map((p) => findNamed(set, state, "trpc", p, url, absolute));
    if (hits.every(Boolean)) {
      // shortcut: no transformer (superjson) wrapping; a fixture body is the procedure's output.
      const wrap = (h: Hit): unknown => {
        const f = h.entry.fixture;
        if (f.status < 400) return { result: { data: f.body ?? null } };
        const message = typeof (f.body as { message?: unknown } | null)?.message === "string" ? (f.body as { message: string }).message : "Error";
        return { error: { message, code: -32603, data: { httpStatus: f.status } } };
      };
      return combine(state, hits as Hit[], wrap, procs.length > 1 || url.searchParams.get("batch") === "1");
    }
  }

  const hit = findRest(set, state, method, url, absolute);
  // DA-7: sign-in calls answer from the manifest's `auth`. An explicit fixture wins, except that in `signed-out` only a
  // file of that very folder does (a `data/GET api.me.json` must not sign the frame in again).
  if (!hit || (state === SIGNED_OUT && hit.entry.state !== state)) {
    const auth = authAnswer(set.manifest, method, url.pathname, state);
    if (auth) return { kind: "answer", answer: auth, sources: ["manifest/auth"], params: {} };
  }
  if (!hit) return { kind: "none" };
  if (state === "loading") return { kind: "held", sources: [source(hit)] };
  return { kind: "answer", answer: toAnswer(hit.entry.fixture), sources: [source(hit)], params: hit.params };
}

/** The state folder whose frame is signed out (DA-7): sign-in checks answer the manifest's `signedOutStatus`. */
export const SIGNED_OUT = "signed-out";
const ME_PATHS = new Set(["/api/me", "/api/user", "/api/session", "/api/auth/session", "/auth/v1/user", "/api/auth/me"]);
const LOGIN_PATHS = new Set(["/api/login", "/api/auth/login", "/auth/v1/token"]);

/** The fake-auth answer for a conventional sign-in call, or null (no `auth` in the manifest, or not such a call). */
export function authAnswer(manifest: FixtureManifest, method: string, pathname: string, state: string): FixtureAnswer | null {
  const auth = manifest.auth;
  const p = pathname.replace(/\/+$/, "") || "/";
  if (!auth) return null;
  const json = { "content-type": "application/json" };
  if (method === "GET" && ME_PATHS.has(p)) {
    return state === SIGNED_OUT
      ? { status: auth.signedOutStatus, headers: json, delayMs: 0, body: { error: "unauthorized" } }
      : { status: 200, headers: json, delayMs: 0, body: auth.user };
  }
  // shortcut: logging in works in every state (a Signed out frame's login form can succeed); upgrade when a flow needs a failing login.
  if (method === "POST" && LOGIN_PATHS.has(p)) return { status: 200, headers: json, delayMs: 0, body: { user: auth.user, token: "inspa-fake-token" } };
  return null;
}

/** The state folder for a frame state: a kind with fixtures keeps its name; any other id is its own folder; none is `data`. */
export function stateFolder(state: string | null | undefined): string {
  return state && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(state) ? state : "data";
}
