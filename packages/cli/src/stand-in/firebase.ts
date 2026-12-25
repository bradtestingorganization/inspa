/**
 * A stand-in for Firebase, for an app without a project of its own and for any while sample data is on: its page is
 * answered by Inspa's proxy, which keeps the documents in one file. Firestore's library asks in two ways: over one channel
 * kept open (WebChannel: what it listens to, and what it writes), and by a single request each (counts, transactions).
 * Sign-in is answered as the sample person's.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { SAMPLE_PERSON } from "@inspa/data/node";

/** Where the page asks instead of `*.googleapis.com`, on the proxy. */
export const FIREBASE_PATH = "/__inspa/firebase";

/** A value as Firestore writes it: `{ stringValue: "…" }`. */
export type Value = Record<string, unknown>;
export type Fields = Record<string, Value>;
interface Kept<T = Fields> {
  fields: T;
  at: string;
}

// ── The documents ──

/** The documents by path (`users/1/posts/2`), as the file has them now: whoever fills it may be another process. */
export class Documents<T = Fields> {
  private docs = new Map<string, Kept<T>>();
  private seen = -1;
  constructor(
    private readonly dir: string,
    private readonly name = "firebase.json",
  ) {}
  all(): Map<string, Kept<T>> {
    const now = statSync(path.join(this.dir, this.name), { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (now !== this.seen) {
      this.seen = now;
      try {
        this.docs = new Map(Object.entries(JSON.parse(readFileSync(path.join(this.dir, this.name), "utf8")) as Record<string, Kept<T>>));
      } catch {
        this.docs = new Map();
      }
    }
    return this.docs;
  }
  save(): void {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(path.join(this.dir, this.name), JSON.stringify(Object.fromEntries(this.docs)));
    this.seen = statSync(path.join(this.dir, this.name)).mtimeMs;
  }
}

/** Made-up things as Firestore values. A time is a `Date`. */
export function toValue(v: unknown): Value {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  if (typeof v === "object") return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toValue(x)])) } };
  return { stringValue: String(v) };
}
export function fromValue(v: Value): unknown {
  if ("integerValue" in v || "doubleValue" in v) return Number(v.integerValue ?? v.doubleValue);
  if ("arrayValue" in v) return ((v.arrayValue as { values?: Value[] }).values ?? []).map(fromValue);
  if ("mapValue" in v) return Object.fromEntries(Object.entries((v.mapValue as { fields?: Fields }).fields ?? {}).map(([k, x]) => [k, fromValue(x)]));
  if ("nullValue" in v) return null;
  return Object.values(v)[0];
}

// ── What a query finds ──

const ORDER = [
  "nullValue",
  "booleanValue",
  "number",
  "timestampValue",
  "stringValue",
  "bytesValue",
  "referenceValue",
  "geoPointValue",
  "arrayValue",
  "mapValue",
];
const kind = (v: Value) => {
  const k = Object.keys(v)[0] ?? "nullValue";
  return k === "integerValue" || k === "doubleValue" ? "number" : k;
};
/** Firestore's order of any two values: by kind, then by what they say. */
export function compare(a: Value, b: Value): number {
  const [x, y] = [kind(a), kind(b)];
  if (x !== y) return ORDER.indexOf(x) - ORDER.indexOf(y);
  if (x === "arrayValue") {
    const [l, r] = [a, b].map((v) => (v.arrayValue as { values?: Value[] }).values ?? []) as [Value[], Value[]];
    for (let i = 0; i < Math.min(l.length, r.length); i++) {
      const c = compare(l[i]!, r[i]!);
      if (c) return c;
    }
    return l.length - r.length;
  }
  if (x === "timestampValue") return Date.parse(a.timestampValue as string) - Date.parse(b.timestampValue as string);
  const [p, q] = x === "mapValue" || x === "geoPointValue" ? [JSON.stringify(a), JSON.stringify(b)] : [fromValue(a) as string, fromValue(b) as string];
  return p === q ? 0 : p < q ? -1 : 1;
}
const equal = (a: Value, b: Value) => compare(a, b) === 0;

/** `a.b` and `` `a-b`.c `` in its fields. */
const keysOf = (at: string): string[] => [...at.matchAll(/`((?:[^`\\]|\\.)*)`|([^.`]+)/g)].map((m) => m[1]?.replace(/\\(.)/g, "$1") ?? m[2]!);
function valueAt(fields: Fields, at: string): Value | undefined {
  let now: Value | undefined = { mapValue: { fields } };
  for (const k of keysOf(at)) now = (now?.mapValue as { fields?: Fields } | undefined)?.fields?.[k];
  return now;
}
function setAt(fields: Fields, at: string, v: Value | undefined): void {
  const keys = keysOf(at);
  let now = fields;
  for (const k of keys.slice(0, -1)) {
    const inside = (now[k]?.mapValue as { fields?: Fields } | undefined) ?? {};
    now[k] = { mapValue: inside };
    now = inside.fields ??= {};
  }
  if (v) now[keys.at(-1)!] = v;
  else delete now[keys.at(-1)!];
}

interface Filter {
  compositeFilter?: { op: string; filters: Filter[] };
  fieldFilter?: { field: { fieldPath: string }; op: string; value: Value };
  unaryFilter?: { field: { fieldPath: string }; op: string };
}
export interface Query {
  from?: Array<{ collectionId: string; allDescendants?: boolean }>;
  where?: Filter;
  orderBy?: Array<{ field: { fieldPath: string }; direction?: string }>;
  startAt?: { values?: Value[]; before?: boolean };
  endAt?: { values?: Value[]; before?: boolean };
  offset?: number;
  limit?: number | { value: number };
}
export interface Found {
  /** Its path in the database: `users/1`. */
  path: string;
  fields: Fields;
  at: string;
}
const NAME = "__name__";

function passes(f: Filter | undefined, d: Found, root: string): boolean {
  if (!f) return true;
  if (f.compositeFilter) {
    const { op, filters } = f.compositeFilter;
    return op === "OR" ? filters.some((x) => passes(x, d, root)) : filters.every((x) => passes(x, d, root));
  }
  const { field, op } = (f.fieldFilter ?? f.unaryFilter)!;
  const v = field.fieldPath === NAME ? { referenceValue: `${root}/${d.path}` } : valueAt(d.fields, field.fieldPath);
  if (!v) return false;
  if (f.unaryFilter) {
    const none = kind(v) === "nullValue";
    return op === "IS_NULL" ? none : op === "IS_NOT_NULL" ? !none : op === "IS_NAN" ? Number.isNaN(fromValue(v)) : !Number.isNaN(fromValue(v));
  }
  const want = f.fieldFilter!.value;
  const list = (x: Value) => (x.arrayValue as { values?: Value[] } | undefined)?.values ?? [];
  const same = kind(v) === kind(want);
  switch (op) {
    case "EQUAL":
      return equal(v, want);
    case "NOT_EQUAL":
      return kind(v) !== "nullValue" && !equal(v, want);
    case "LESS_THAN":
      return same && compare(v, want) < 0;
    case "LESS_THAN_OR_EQUAL":
      return same && compare(v, want) <= 0;
    case "GREATER_THAN":
      return same && compare(v, want) > 0;
    case "GREATER_THAN_OR_EQUAL":
      return same && compare(v, want) >= 0;
    case "ARRAY_CONTAINS":
      return list(v).some((x) => equal(x, want));
    case "ARRAY_CONTAINS_ANY":
      return list(v).some((x) => list(want).some((y) => equal(x, y)));
    case "IN":
      return list(want).some((x) => equal(v, x));
    case "NOT_IN":
      return kind(v) !== "nullValue" && !list(want).some((x) => equal(v, x));
    default:
      return true;
  }
}

/** What `q` finds under `parent` (`""`, or a document's path). `root` is how the app names the database's documents. */
export function find(docs: ReadonlyMap<string, Kept>, parent: string, q: Query, root: string): Found[] {
  const from = q.from?.[0];
  let out: Found[] = [];
  for (const [at, d] of docs) {
    const parts = at.split("/");
    const under = parts.slice(0, -2).join("/");
    if (from && parts.at(-2) !== from.collectionId) continue;
    if (from?.allDescendants ? parent && !at.startsWith(`${parent}/`) : under !== parent) continue;
    const one = { path: at, ...d };
    if (passes(q.where, one, root)) out.push(one);
  }
  const order = [...(q.orderBy ?? [])];
  if (!order.some((o) => o.field.fieldPath === NAME)) order.push({ field: { fieldPath: NAME }, direction: order.at(-1)?.direction ?? "ASCENDING" });
  const of = (d: Found, at: string): Value | undefined => (at === NAME ? { referenceValue: `${root}/${d.path}` } : valueAt(d.fields, at));
  out = out.filter((d) => order.every((o) => of(d, o.field.fieldPath)));
  const by = (d: Found, values: readonly Value[]) => {
    for (const [i, v] of values.entries()) {
      const c = compare(of(d, order[i]!.field.fieldPath)!, v);
      if (c) return order[i]!.direction === "DESCENDING" ? -c : c;
    }
    return 0;
  };
  out.sort((a, b) =>
    by(
      a,
      order.map((o) => of(b, o.field.fieldPath)!),
    ),
  );
  if (q.startAt?.values) out = out.filter((d) => (q.startAt!.before ? by(d, q.startAt!.values!) >= 0 : by(d, q.startAt!.values!) > 0));
  if (q.endAt?.values) out = out.filter((d) => (q.endAt!.before ? by(d, q.endAt!.values!) < 0 : by(d, q.endAt!.values!) <= 0));
  const limit = typeof q.limit === "object" ? q.limit.value : q.limit;
  return out.slice(q.offset ?? 0, limit ? (q.offset ?? 0) + limit : undefined);
}

// ── What a page writes ──

export interface Write {
  update?: { name: string; fields?: Fields };
  updateMask?: { fieldPaths?: string[] };
  updateTransforms?: Transform[];
  transform?: { document: string; fieldTransforms?: Transform[] };
  delete?: string;
}
interface Transform {
  fieldPath: string;
  setToServerValue?: string;
  increment?: Value;
  maximum?: Value;
  minimum?: Value;
  appendMissingElements?: { values?: Value[] };
  removeAllFromArray?: { values?: Value[] };
}
const short = (name: string) => name.replace(/^projects\/[^/]+\/databases\/[^/]+\/documents\/?/, "");

/** @returns what each one's counting and clocks came to */
export function write(docs: Map<string, Kept>, writes: readonly Write[], now: string): Value[][] {
  return writes.map((w) => {
    if (w.delete) {
      docs.delete(short(w.delete));
      return [];
    }
    const at = short(w.update?.name ?? w.transform?.document ?? "");
    if (!at) return [];
    const old = docs.get(at)?.fields ?? {};
    let fields: Fields = structuredClone(old);
    if (w.update) {
      const given = w.update.fields ?? {};
      if (w.updateMask) for (const p of w.updateMask.fieldPaths ?? []) setAt(fields, p, valueAt(given, p));
      else fields = given;
    }
    const results = (w.updateTransforms ?? w.transform?.fieldTransforms ?? []).map((t): Value => {
      const had = valueAt(fields, t.fieldPath);
      const list = (had?.arrayValue as { values?: Value[] } | undefined)?.values ?? [];
      const number = had && kind(had) === "number" ? (fromValue(had) as number) : 0;
      if (t.setToServerValue) setAt(fields, t.fieldPath, { timestampValue: now });
      else if (t.increment) setAt(fields, t.fieldPath, toValue(number + (fromValue(t.increment) as number)));
      else if (t.maximum) setAt(fields, t.fieldPath, toValue(Math.max(number, fromValue(t.maximum) as number)));
      else if (t.minimum) setAt(fields, t.fieldPath, toValue(Math.min(number, fromValue(t.minimum) as number)));
      else if (t.appendMissingElements)
        setAt(fields, t.fieldPath, {
          arrayValue: { values: [...list, ...(t.appendMissingElements.values ?? []).filter((v) => !list.some((x) => equal(x, v)))] },
        });
      else if (t.removeAllFromArray)
        setAt(fields, t.fieldPath, { arrayValue: { values: list.filter((v) => !(t.removeAllFromArray!.values ?? []).some((x) => equal(x, v))) } });
      // The library knows a list's outcome by itself.
      return t.appendMissingElements || t.removeAllFromArray ? { nullValue: null } : valueAt(fields, t.fieldPath)!;
    });
    docs.set(at, { fields, at: now });
    return results;
  });
}

// ── What is asked of them ──

interface Target {
  targetId: number;
  query?: { parent: string; structuredQuery: Query };
  documents?: { documents: string[] };
}
type Message = Record<string, unknown>;
/** A line kept open, on which the library listens or writes. */
export interface Line {
  hear(m: Message): void;
  close(): void;
}
const token = (at: string) => Buffer.from(at).toString("base64");
const shown = (root: string, d: Found) => ({ name: `${root}/${d.path}`, fields: d.fields, createTime: d.at, updateTime: d.at });

/** Everything Firestore's library can ask, whichever way it comes: the page's (`firebaseServer`) or a server's (`firebase-server.ts`). */
export class Store {
  private readonly documents: Documents;
  private readonly lines = new Set<{ news(): void }>();
  private clock = 0;
  constructor(dir: string) {
    this.documents = new Documents(dir);
  }
  /** Each later than the one before: the library tells news from old by it. */
  private now(): string {
    return new Date((this.clock = Math.max(Date.now(), this.clock + 1))).toISOString();
  }
  private commit(writes: readonly Write[]) {
    const at = this.now();
    const results = write(this.documents.all(), writes, at);
    this.documents.save();
    return { writeResults: results.map((r) => ({ updateTime: at, ...(r.length ? { transformResults: r } : {}) })), commitTime: at };
  }
  /** Tell everyone who listens what changed. */
  tell(): void {
    for (const l of this.lines) l.news();
  }

  open(kindOf: string, id: string, say: (m: Message) => void): Line {
    const targets = new Map<number, { target: Target; had: Map<string, string> }>();
    let root = "projects/stand-in/databases/(default)/documents";
    let said = 0;
    const news = (first?: number) => {
      const all = this.documents.all();
      const at = this.now();
      for (const [n, t] of targets) {
        if (first !== undefined && n !== first) continue;
        const list = t.target.documents
          ? t.target.documents.documents.map(short).flatMap((p): Found[] => (all.has(p) ? [{ path: p, ...all.get(p)! }] : []))
          : find(all, short(t.target.query!.parent), t.target.query!.structuredQuery, root);
        const have = new Map(list.map((d) => [d.path, JSON.stringify(d.fields)]));
        for (const d of list) if (t.had.get(d.path) !== have.get(d.path)) say({ documentChange: { document: shown(root, d), targetIds: [n] } });
        const gone =
          first !== undefined && t.target.documents
            ? t.target.documents.documents.map(short).filter((p) => !have.has(p))
            : [...t.had.keys()].filter((p) => !have.has(p));
        for (const p of gone) say({ [all.has(p) ? "documentRemove" : "documentDelete"]: { document: `${root}/${p}`, removedTargetIds: [n], readTime: at } });
        t.had = have;
        if (first !== undefined) say({ targetChange: { targetChangeType: "CURRENT", targetIds: [n], resumeToken: token(at), readTime: at } });
      }
      say({ targetChange: { targetChangeType: "NO_CHANGE", targetIds: [], resumeToken: token(at), readTime: at } });
    };
    const line = { news: () => void (targets.size && news()) };
    this.lines.add(line);
    return {
      close: () => void this.lines.delete(line),
      hear: (m) => {
        if (m.database) root = `${m.database as string}/documents`;
        if (kindOf === "Write") {
          // The first message says hello; the library waits for the token it goes on with.
          const writes = m.writes as Write[] | undefined;
          if (!m.streamToken) return say({ streamId: id, streamToken: token("0") });
          say({ streamToken: token(String(++said)), ...(writes?.length ? this.commit(writes) : { commitTime: this.now() }) });
          if (writes?.length) this.tell();
          return;
        }
        const target = m.addTarget as Target | undefined;
        if (target) {
          targets.set(target.targetId, { target, had: new Map() });
          say({ targetChange: { targetChangeType: "ADD", targetIds: [target.targetId] } });
          news(target.targetId);
        }
        if (m.removeTarget !== undefined) {
          targets.delete(Number(m.removeTarget));
          say({ targetChange: { targetChangeType: "REMOVE", targetIds: [Number(m.removeTarget)] } });
        }
      },
    };
  }

  /** One question under `parent`; null for one there is no answer to, a list where the answers come one by one. */
  once(method: string, root: string, parent: string, said: Message): Message | Message[] | null {
    const all = this.documents.all();
    const readTime = this.now();
    // A question may start a transaction too, which it is then told the name of.
    const begun = said.newTransaction ? { transaction: token(readTime) } : {};
    const one = (name: string) => {
      const d = all.get(short(name));
      return d ? shown(root, { path: short(name), ...d }) : null;
    };
    const under = [...all.keys()].filter((at) => at.split("/").slice(0, -2).join("/") === parent);
    switch (method) {
      case "commit":
      case "batchWrite": {
        const done = this.commit((said.writes ?? []) as Write[]);
        this.tell();
        return method === "commit" ? done : { writeResults: done.writeResults, status: done.writeResults.map(() => ({})) };
      }
      case "beginTransaction":
        return { transaction: token(readTime) };
      case "rollback":
        return {};
      case "getDocument":
        return one(said.name as string);
      case "listDocuments":
        return { documents: under.filter((at) => at.split("/").at(-2) === said.collectionId).map((at) => one(at)) };
      case "listCollectionIds":
        return { collectionIds: [...new Set(under.map((at) => at.split("/").at(-2)!))] };
      case "batchGet":
      case "batchGetDocuments":
        return ((said.documents ?? []) as string[]).map((name, i) => {
          const found = one(name);
          return { ...(found ? { found } : { missing: name }), ...(i ? {} : begun), readTime };
        });
      case "runQuery": {
        const found = find(all, parent, said.structuredQuery as Query, root);
        return found.length ? found.map((d, i) => ({ document: shown(root, d), ...(i ? {} : begun), readTime })) : [{ ...begun, readTime }];
      }
      case "runAggregationQuery": {
        const { structuredQuery, aggregations } = said.structuredAggregationQuery as {
          structuredQuery: Query;
          aggregations: Array<{ alias: string; count?: object; sum?: { field: { fieldPath: string } }; avg?: { field: { fieldPath: string } } }>;
        };
        const found = find(all, parent, structuredQuery, root);
        const numbers = (p: string) => found.map((d) => valueAt(d.fields, p)).flatMap((v) => (v && kind(v) === "number" ? [fromValue(v) as number] : []));
        const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
        const answer = ({ sum: total, avg }: (typeof aggregations)[number]) => {
          if (total) return sum(numbers(total.field.fieldPath));
          const list = avg && numbers(avg.field.fieldPath);
          return list ? (list.length ? sum(list) / list.length : null) : found.length;
        };
        return [{ result: { aggregateFields: Object.fromEntries(aggregations.map((a) => [a.alias, toValue(answer(a))])) }, readTime }];
      }
      default:
        return null;
    }
  }
}

// ── The way a page asks ──

interface Channel {
  id: string;
  /** What was sent and not yet known to have arrived. */
  sent: Array<[number, unknown[]]>;
  next: number;
  back: ServerResponse | null;
  got: number;
  line: Line;
  last: number;
}

export function firebaseServer(dir: string): (req: IncomingMessage, res: ServerResponse, url: URL) => void {
  const store = new Store(dir);
  const channels = new Map<string, Channel>();
  const chunk = (list: unknown[]) => {
    const text = JSON.stringify(list);
    return `${text.length}\n${text}`;
  };
  const say = (c: Channel, m: unknown) => {
    const now: [number, unknown[]] = [c.next++, [m]];
    c.sent.push(now);
    c.back?.write(chunk([now]));
  };
  const end = (c: Channel) => {
    c.line.close();
    c.back?.end();
    channels.delete(c.id);
  };
  const HEAD = { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no", "X-Content-Type-Options": "nosniff" };

  const channel = (kindOf: string, req: IncomingMessage, res: ServerResponse, q: URLSearchParams, body: string) => {
    for (const c of [...channels.values()]) if (Date.now() - c.last > 10 * 60_000 && !c.back) end(c);
    const c = channels.get(q.get("SID") ?? "");
    if (q.get("TYPE") === "terminate") {
      if (c) end(c);
      return void res.writeHead(200, HEAD).end();
    }
    if (q.get("SID") && !c) return void res.writeHead(400, HEAD).end("Unknown SID");
    if (c) {
      c.last = Date.now();
      const seen = Number(q.get("AID") ?? -1);
      c.sent = c.sent.filter(([n]) => n > seen);
    }
    if (c && req.method === "GET") {
      c.back?.end();
      c.back = res;
      res.writeHead(200, HEAD);
      res.on("close", () => {
        if (c.back === res) c.back = null;
      });
      if (c.sent.length) res.write(chunk(c.sent));
      // Something now and then, or the page takes the line for dead.
      const alive = setInterval(() => {
        if (c.back !== res) return void clearInterval(alive);
        const one: [number, unknown[]] = [c.next++, ["noop"]];
        c.sent.push(one);
        res.write(chunk([one]));
      }, 25_000);
      alive.unref();
      return;
    }
    const said = new URLSearchParams(body);
    const messages: Array<Record<string, unknown>> = [];
    const from = Number(said.get("ofs") ?? 0);
    for (let i = 0; i < Number(said.get("count") ?? 0); i++) {
      const text = said.get(`req${i}___data__`);
      // Sent once more when its answer was lost.
      if (text && (!c || from + i >= c.got)) messages.push(JSON.parse(text) as Record<string, unknown>);
    }
    if (c) {
      c.got = Math.max(c.got, from + Number(said.get("count") ?? 0));
      for (const m of messages) c.line.hear(m);
      return void res.writeHead(200, HEAD).end(chunk([c.back ? 1 : 0, c.next - 1, 0]));
    }
    const id = randomBytes(12).toString("hex");
    const made: Channel = {
      id,
      sent: [],
      next: 1,
      back: null,
      got: Number(said.get("count") ?? 0),
      line: store.open(kindOf, id, (m) => say(made, m)),
      last: Date.now(),
    };
    channels.set(made.id, made);
    res.writeHead(200, { ...HEAD, "X-HTTP-Session-Id": made.id });
    res.end(chunk([[0, ["c", made.id, "", 8, 12, 30_000]]]));
    for (const m of messages) made.line.hear(m);
  };

  const once = (at: string, body: string): unknown => {
    const m = /^\/v1(?:beta1)?\/(projects\/[^/]+\/databases\/[^/]+\/documents)\/?(.*?):(\w+)$/.exec(at);
    return m && store.once(m[3]!, m[1]!, decodeURIComponent(m[2]!), body ? (JSON.parse(body) as Message) : {});
  };

  return (req, res, url) => {
    const [, service = "", rest = ""] = /^\/([\w.-]+)(\/.*)?$/.exec(url.pathname.slice(FIREBASE_PATH.length)) ?? [];
    let body = "";
    req.setEncoding("utf8");
    req
      .on("data", (d: string) => (body += d))
      .on("end", () => {
        try {
          const live = /\.(Listen|Write)\/channel$|\/(Listen|Write)\/channel$/.exec(rest);
          if (live) return channel((live[1] ?? live[2])!, req, res, url.searchParams, body);
          const said = service === "firestore" ? once(rest, body) : accounts(rest, Date.now());
          res.writeHead(said === null ? 404 : 200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
          res.end(JSON.stringify(said ?? { error: { code: 404, message: "Not here" } }));
        } catch {
          if (!res.headersSent) res.writeHead(500, { "Cache-Control": "no-store" });
          res.end();
        }
      });
  };
}

// ── Who is signed in ──

/** The project's name when the app has none of its own. */
const PROJECT = "stand-in";
/** Unsigned, as the emulator's are: `firebase-admin` takes it for real then, when it names the project. */
const idToken = (now: number, project = PROJECT, from = "securetoken.google.com") => {
  const at = Math.floor(now / 1000);
  const { id: sub, name, email } = SAMPLE_PERSON;
  const said = {
    iss: `https://${from}/${project}`,
    aud: project,
    auth_time: at,
    iat: at,
    exp: at + 30 * 86_400,
    sub,
    user_id: sub,
    name,
    email,
    email_verified: true,
  };
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${part({ alg: "none", typ: "JWT" })}.${part({ ...said, firebase: { identities: {}, sign_in_provider: "password" } })}.`;
};
/** Firebase's sign-in service, for whoever the page or `firebase-admin` asks about: it is always the sample person. */
export function accounts(at: string, now: number): unknown {
  const { id: localId, name: displayName, email } = SAMPLE_PERSON;
  if (/\/token$/.test(at))
    return { access_token: idToken(now), id_token: idToken(now), refresh_token: "sample", expires_in: "3600", token_type: "Bearer", user_id: localId };
  const cookie = /\/projects\/([^/:]+):createSessionCookie$/.exec(at);
  if (cookie) return { sessionCookie: idToken(now, cookie[1], "session.firebase.google.com") };
  if (/accounts:lookup$/.test(at))
    return {
      users: [
        {
          localId,
          email,
          displayName,
          emailVerified: true,
          providerUserInfo: [{ providerId: "password", federatedId: email, rawId: email, email, displayName }],
          createdAt: String(now - 9e9),
          lastLoginAt: String(now),
        },
      ],
    };
  if (/(?:accounts:(?:signIn\w*|signUp|update)|\/accounts)$/.test(at))
    return { localId, email, displayName, idToken: idToken(now), refreshToken: "sample", expiresIn: "3600", registered: true };
  return /accounts:/.test(at) || /\/(?:projects|recaptchaConfig|recaptchaParams)$/.test(at) ? {} : null;
}
/** The sample person as Firebase's library keeps them in the browser, for the app with this key. */
export function firebasePerson(apiKey: string, now: number): Record<string, string> {
  const { id: uid, name: displayName, email } = SAMPLE_PERSON;
  const user = {
    uid,
    email,
    emailVerified: true,
    displayName,
    isAnonymous: false,
    providerData: [{ providerId: "password", uid: email, displayName, email, phoneNumber: null, photoURL: null }],
    stsTokenManager: { refreshToken: "sample", accessToken: idToken(now), expirationTime: now + 30 * 86_400_000 },
    createdAt: String(now - 9e9),
    lastLoginAt: String(now),
    apiKey,
    appName: "[DEFAULT]",
  };
  return { [`firebase:authUser:${apiKey}:[DEFAULT]`]: JSON.stringify(user) };
}
