/**
 * Appwrite for an app without a project of its own, a program of its own: the calls its library makes, from the page and
 * from the app's server alike, on documents kept in one file. Whoever says they are signed in is the sample person.
 */
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import path from "node:path";
import { SAMPLE_PERSON } from "@inspa/data/node";
import { APPWRITE_FILE, APPWRITE_PATH, APPWRITE_PEOPLE, APPWRITE_SESSION } from "./appwrite.js";
import { Documents } from "./firebase.js";
import { collectionOf, type MongoModel } from "./mongo-models.js";

type Doc = Record<string, unknown>;
interface Query {
  method: string;
  attribute?: string;
  values?: unknown[];
}
interface Answer {
  status?: number;
  body?: unknown;
  /** Another kind of answer than JSON. */
  type?: string;
  headers?: Record<string, string>;
}

/** `{"method":"equal",…}`, and as it was before Appwrite 1.5: `equal("a", ["b"])`. */
export function readQuery(text: unknown): Query | null {
  if (text && typeof text === "object") return text as Query;
  try {
    return JSON.parse(String(text)) as Query;
  } catch {
    const m = /^(\w+)\(([\s\S]*)\)$/.exec(String(text));
    if (!m) return null;
    try {
      const said = JSON.parse(`[${m[2]!}]`) as unknown[];
      return /^(?:limit|offset|cursor|select)/.test(m[1]!)
        ? { method: m[1]!, values: said.flat() }
        : { method: m[1]!, attribute: String(said[0]), values: said.slice(1).flat() };
    } catch {
      return null;
    }
  }
}

const idOf = (v: unknown): unknown => (v && typeof v === "object" && "$id" in v ? v.$id : v);
const plain = (v: unknown): string | number => {
  const x = idOf(v);
  return typeof x === "number" ? x : typeof x === "boolean" ? Number(x) : String(x ?? "").toLowerCase();
};
const compare = (a: unknown, b: unknown): number => {
  const [x, y] = [plain(a), plain(b)];
  return x === y ? 0 : x < y ? -1 : 1;
};
const passes = (q: Query, d: Doc): boolean => {
  const v = d[q.attribute ?? ""];
  const [one, two] = q.values ?? [];
  const all = Array.isArray(v) ? v : [v];
  const text = String(idOf(v) ?? "").toLowerCase();
  const said = String(one ?? "").toLowerCase();
  switch (q.method) {
    case "equal":
      return (q.values ?? []).some((x) => all.some((y) => compare(x, y) === 0));
    case "notEqual":
      return !(q.values ?? []).some((x) => all.some((y) => compare(x, y) === 0));
    case "lessThan":
      return v !== undefined && v !== null && compare(v, one) < 0;
    case "lessThanEqual":
      return v !== undefined && v !== null && compare(v, one) <= 0;
    case "greaterThan":
      return v !== undefined && v !== null && compare(v, one) > 0;
    case "greaterThanEqual":
      return v !== undefined && v !== null && compare(v, one) >= 0;
    case "between":
      return compare(v, one) >= 0 && compare(v, two) <= 0;
    case "search":
      return said.split(/\s+/).some((w) => text.includes(w));
    case "contains":
      return (q.values ?? []).some((x) => (Array.isArray(v) ? v.some((y) => compare(x, y) === 0) : text.includes(String(x).toLowerCase())));
    case "startsWith":
      return text.startsWith(said);
    case "endsWith":
      return text.endsWith(said);
    case "isNull":
      return v === null || v === undefined;
    case "isNotNull":
      return v !== null && v !== undefined;
    case "or":
      return (q.values ?? []).map(readQuery).some((x) => x && passes(x, d));
    case "and":
      return (q.values ?? []).map(readQuery).every((x) => !x || passes(x, d));
    default:
      return true;
  }
};

/** What the queries leave, and how many there are before a page of them is taken. */
export function select(docs: readonly Doc[], queries: readonly Query[]): { total: number; list: Doc[] } {
  let list = docs.filter((d) => queries.every((q) => passes(q, d)));
  const total = list.length;
  const number = (method: string, or: number) => Number(queries.filter((q) => q.method === method).at(-1)?.values?.[0] ?? or);
  const orders = queries.filter((q) => /^order(?:Asc|Desc)$/.test(q.method));
  if (orders.length)
    list = [...list].sort((a, b) => {
      for (const o of orders) {
        const c = compare(a[o.attribute || "$createdAt"], b[o.attribute || "$createdAt"]);
        if (c) return o.method === "orderDesc" ? -c : c;
      }
      return 0;
    });
  const cursor = queries.find((q) => /^cursor(?:After|Before)$/.test(q.method));
  const at = cursor ? list.findIndex((d) => d.$id === idOf(cursor.values?.[0])) : -1;
  const limit = number("limit", 25);
  if (cursor && at >= 0) list = cursor.method === "cursorAfter" ? list.slice(at + 1) : list.slice(Math.max(0, at - limit), at);
  const from = number("offset", 0);
  return { total, list: list.slice(from, from + limit) };
}

const picture = (text: string, color: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="400" height="400"><rect width="100" height="100" fill="${color}"/><text x="50" y="52" font-family="system-ui,sans-serif" font-size="36" fill="#fff" text-anchor="middle" dominant-baseline="middle">${text.replace(/[<&]/g, "")}</text></svg>`; // allow-raw-hex: a made-up picture

/** Answers one call; `signedIn` is what its headers say. */
export function appwrite(dir: string): (method: string, at: string, ask: URLSearchParams, said: Doc, signedIn: boolean) => Answer {
  const documents = new Documents<Doc>(dir, APPWRITE_FILE);
  let models: MongoModel[] = [];
  try {
    models = JSON.parse(readFileSync(path.join(dir, "models.json"), "utf8")) as MongoModel[];
  } catch {
    // Read before the app's code was.
  }
  const now = () => new Date().toISOString();
  const none = (what: string): Answer => ({
    status: 404,
    body: { message: `${what} with the requested ID could not be found.`, code: 404, type: "document_not_found", version: "1.7.4" },
  });
  const made = (body: Doc, status = 201): Answer => ({ status, body });
  /** The name a collection goes by here: an app that kept its own id for it means the one that sounds like it. */
  const nameOf = (id: string) => (models.some((m) => m.collection === id) ? id : (models.find((m) => m.collection === collectionOf(id))?.collection ?? id));
  const show = (collection: string, id: string, database: string, deep = true): Doc | null => {
    const d = documents.all().get(`${collection}/${id}`);
    if (!d) return null;
    const out: Doc = {
      $id: id,
      $sequence: 1,
      $createdAt: d.at,
      $updatedAt: d.at,
      $permissions: [],
      $databaseId: database,
      $collectionId: collection,
      $tableId: collection,
      ...d.fields,
    };
    // A relationship: the other thing is in its place.
    for (const f of models.find((m) => m.collection === collection)?.fields ?? [])
      if (f.whole && f.to && typeof out[f.name] === "string") out[f.name] = (deep && show(f.to, out[f.name] as string, database, false)) || null;
    return out;
  };
  const idsOf = (collection: string) => [...documents.all().keys()].filter((k) => k.startsWith(`${collection}/`)).map((k) => k.slice(collection.length + 1));
  const save = (collection: string, id: string, fields: Doc, over = false) => {
    const old = documents.all().get(`${collection}/${id}`);
    const next = Object.fromEntries(Object.entries({ ...(over ? {} : old?.fields), ...fields }).filter(([k]) => !k.startsWith("$") || k === "$createdAt"));
    documents.all().set(`${collection}/${id}`, { fields: Object.fromEntries(Object.entries(next).map(([k, v]) => [k, idOf(v)])), at: old?.at ?? now() });
    documents.save();
  };

  const person = (id: string): Doc | null => {
    const d = documents.all().get(`${APPWRITE_PEOPLE}/${id}`);
    if (!d && id !== SAMPLE_PERSON.id) return null;
    const { name, email, phone, $createdAt, ...prefs } = {
      name: SAMPLE_PERSON.name,
      email: SAMPLE_PERSON.email,
      phone: "+15555550100",
      $createdAt: now(),
      ...d?.fields,
    } as Doc;
    return {
      $id: id,
      $createdAt,
      $updatedAt: $createdAt,
      name,
      email,
      phone,
      registration: $createdAt,
      status: true,
      labels: [],
      passwordUpdate: $createdAt,
      emailVerification: true,
      phoneVerification: true,
      mfa: false,
      prefs,
      targets: [],
      accessedAt: now(),
    };
  };
  const session = (): Doc => ({
    $id: "sample-session",
    $createdAt: now(),
    userId: SAMPLE_PERSON.id,
    expire: new Date(Date.now() + 365 * 86_400_000).toISOString(),
    provider: "email",
    current: true,
    secret: APPWRITE_SESSION,
    countryCode: "us",
    countryName: "United States",
  });
  const SIGNED_IN = { "x-fallback-cookies": JSON.stringify({ "a_session_stand-in": APPWRITE_SESSION }) };
  const newId = (id: unknown) => (typeof id === "string" && id && id !== "unique()" ? id : randomBytes(10).toString("hex"));
  const keep = (id: string, said: Doc) =>
    save(APPWRITE_PEOPLE, id, Object.fromEntries(["name", "email", "phone"].flatMap((k) => (said[k] ? [[k, said[k]]] : []))));

  const account = (method: string, rest: string, said: Doc, signedIn: boolean): Answer => {
    if (method === "POST" && !rest) {
      const id = newId(said.userId);
      keep(id, said);
      return made(person(id)!);
    }
    if (method === "POST" && /^\/(?:sessions|tokens)/.test(rest)) return { status: 201, body: session(), headers: SIGNED_IN };
    if (!signedIn)
      return { status: 401, body: { message: "User (role: guests) missing scope (account)", code: 401, type: "general_unauthorized_scope", version: "1.7.4" } };
    if (method === "DELETE") return { status: 204, headers: { "x-fallback-cookies": "[]" } };
    if (/^\/jwts?$/.test(rest)) return made({ jwt: APPWRITE_SESSION });
    if (rest === "/sessions") return { body: { total: 1, sessions: [session()] } };
    if (rest.startsWith("/sessions/")) return { body: session() };
    if (rest === "/prefs" && method === "GET") return { body: person(SAMPLE_PERSON.id)!.prefs };
    if (rest === "/prefs") save(APPWRITE_PEOPLE, SAMPLE_PERSON.id, (said.prefs ?? {}) as Doc);
    else if (method === "PATCH") keep(SAMPLE_PERSON.id, said);
    else if (rest) return { body: { total: 0, logs: [], identities: [] } };
    return { body: person(SAMPLE_PERSON.id) };
  };

  return (method, at, ask, said, signedIn) => {
    const queries = [...ask].flatMap(([k, v]) => (/^queries(?:\[\d*\])?$/.test(k) ? [readQuery(v)] : [])).filter((q) => q !== null);
    let m =
      /^\/(?:databases\/([^/]+)\/collections\/([^/]+)\/documents|tablesdb\/([^/]+)\/tables\/([^/]+)\/rows)(?:\/([^/]+))?(?:\/([^/]+)\/(increment|decrement))?$/.exec(
        at,
      );
    if (m) {
      const database = (m[1] ?? m[3])!;
      const collection = nameOf(decodeURIComponent((m[2] ?? m[4])!));
      const list = m[1] ? "documents" : "rows";
      const id = m[5] && decodeURIComponent(m[5]);
      const data = (said.data ?? {}) as Doc;
      if (id && !documents.all().has(`${collection}/${id}`) && method !== "PUT") return none(m[1] ? "Document" : "Row");
      if (id && m[7]) {
        const had = Number(documents.all().get(`${collection}/${id}`)!.fields[m[6]!] ?? 0);
        save(collection, id, { [m[6]!]: had + Number(said.value ?? 1) * (m[7] === "increment" ? 1 : -1) });
      } else if (id && method === "DELETE") {
        documents.all().delete(`${collection}/${id}`);
        documents.save();
        return { status: 204 };
      } else if (id && method !== "GET") save(collection, id, data);
      else if (method === "POST") {
        const each = (said[list] as Doc[] | undefined) ?? [{ ...data, $id: said.documentId ?? said.rowId }];
        const ids = each.map((d) => {
          const one = newId(d.$id);
          save(collection, one, d, true);
          return one;
        });
        return made(said[list] ? { total: ids.length, [list]: ids.map((x) => show(collection, x, database)) } : show(collection, ids[0]!, database)!);
      } else if (!id) {
        const { total, list: found } = select(
          idsOf(collection).map((x) => show(collection, x, database)!),
          queries,
        );
        return { body: { total, [list]: found } };
      }
      return { body: show(collection, id!, database) };
    }
    if ((m = /^\/account(\/.*)?$/.exec(at))) return account(method, m[1] ?? "", said, signedIn);
    if ((m = /^\/users(?:\/([^/]+))?(\/.*)?$/.exec(at))) {
      const id = m[1] && decodeURIComponent(m[1]);
      if (!id || (method === "POST" && /^(?:argon2|bcrypt|md5|phpass|scrypt|scrypt-modified|sha)$/.test(id))) {
        if (method !== "POST") {
          const all = new Set([...idsOf(APPWRITE_PEOPLE), SAMPLE_PERSON.id]);
          const { total, list } = select(
            [...all].map((x) => person(x)!),
            queries,
          );
          return { body: { total, users: list } };
        }
        const made_ = newId(said.userId);
        keep(made_, said);
        return made(person(made_)!);
      }
      const who = person(id);
      if (!who) return none("User");
      if (m[2] === "/prefs") {
        if (method !== "GET") save(APPWRITE_PEOPLE, id, (said.prefs ?? {}) as Doc);
        return { body: person(id)!.prefs };
      }
      if (m[2] === "/sessions") return method === "POST" ? made(session()) : { body: { total: 0, sessions: [] } };
      if (method === "DELETE") return { status: 204 };
      if (method !== "GET") keep(id, said);
      return { body: person(id) };
    }
    if ((m = /^\/avatars\/(\w+)/.exec(at))) {
      const words = (ask.get("name") || SAMPLE_PERSON.name).split(/\s+/).map((w) => w[0]?.toUpperCase() ?? "");
      return { type: "image/svg+xml", body: picture(m[1] === "initials" ? words.slice(0, 2).join("") : "", "#7a8ba3") }; // allow-raw-hex: a made-up picture
    }
    if ((m = /^\/storage\/buckets\/([^/]+)\/files(?:\/([^/]+))?(?:\/(\w+))?$/.exec(at))) {
      if (m[3]) return { type: "image/svg+xml", body: picture("", "#9db2c8") }; // allow-raw-hex: a made-up picture
      const file = {
        $id: newId(m[2]),
        bucketId: m[1],
        $createdAt: now(),
        $updatedAt: now(),
        $permissions: [],
        name: "file",
        signature: "",
        mimeType: "image/png",
        sizeOriginal: 1,
        chunksTotal: 1,
        chunksUploaded: 1,
      };
      return method === "GET" && !m[2]
        ? { body: { total: 0, files: [] } }
        : method === "DELETE"
          ? { status: 204 }
          : { status: method === "POST" ? 201 : 200, body: file };
    }
    if (/^\/functions\/[^/]+\/executions/.test(at))
      return made({ $id: newId(null), status: "completed", responseStatusCode: 200, responseBody: "{}", response: "{}", errors: "", logs: "" });
    if ((m = /^\/teams(\/.*)?$/.exec(at)) && method === "GET") return m[1] ? none("Team") : { body: { total: 0, teams: [] } };
    // The setting up an app does by itself: all of it is there already.
    if (method === "DELETE") return { status: 204 };
    const id = decodeURIComponent(at.split("/").at(-1)!);
    if (method === "POST")
      return made({ ...said, $id: newId(said.databaseId ?? said.collectionId ?? said.tableId ?? said.bucketId ?? said.messageId), name: said.name ?? "" });
    if (/^\/(?:databases|tablesdb|storage\/buckets)(?:\/[^/]+)?(?:\/(?:collections|tables)\/[^/]+)?$/.test(at) && /\/.+\//.test(at))
      return { body: { $id: id, name: id, enabled: true } };
    return none("Resource");
  };
}

async function main(told: { state: string; key: string; dir: string }) {
  const answer = appwrite(told.dir);
  const signedIn = (req: IncomingMessage) => {
    const h = req.headers;
    return !!(h["x-appwrite-session"] || h["x-appwrite-jwt"]) || /a_session_/.test(`${String(h["x-fallback-cookies"] ?? "")}${h.cookie ?? ""}`);
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const open = {
      "access-control-allow-origin": req.headers.origin ?? "*",
      "access-control-allow-credentials": "true",
      "access-control-allow-headers": req.headers["access-control-request-headers"] ?? "*",
      "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "access-control-expose-headers": "X-Fallback-Cookies",
      "access-control-allow-private-network": "true",
      "cache-control": "no-store",
    };
    if (req.method === "OPTIONS") return void res.writeHead(204, open).end();
    let text = "";
    req
      .setEncoding("utf8")
      .on("data", (d: string) => (text += d))
      .on("end", () => {
        try {
          const json = /json/.test(req.headers["content-type"] ?? "") && text ? (JSON.parse(text) as Doc) : {};
          const a = answer(req.method ?? "GET", url.pathname.replace(APPWRITE_PATH, "").replace(/\/$/, ""), url.searchParams, json, signedIn(req));
          res.writeHead(a.status ?? 200, { ...open, ...a.headers, "content-type": a.type ?? "application/json" });
          res.end(a.body === undefined ? undefined : a.type ? a.body : JSON.stringify(a.body));
        } catch (e) {
          res.writeHead(500, { ...open, "content-type": "application/json" }).end(JSON.stringify({ message: (e as Error).message, code: 500 }));
        }
      });
  });
  const at = (port: number) =>
    new Promise<number>((done, no) => {
      server.once("error", no).listen(port, "127.0.0.1", () => done((server.address() as { port: number }).port));
    });
  let had = 0;
  try {
    had = (JSON.parse(readFileSync(told.state, "utf8")) as { port: number }).port;
  } catch {
    // The first time.
  }
  const port = await at(had).catch(() => at(0));
  writeFileSync(told.state, JSON.stringify({ pid: process.pid, port, http: port, key: told.key }), { mode: 0o600 });
  process.stdout.write("ready\n");
  const end = () => process.exit(0);
  process.on("SIGTERM", end);
  process.stdin.resume().once("end", end).once("close", end);
}

if (process.env.INSPA_STAND_IN) void main(JSON.parse(process.env.INSPA_STAND_IN) as { state: string; key: string; dir: string });
