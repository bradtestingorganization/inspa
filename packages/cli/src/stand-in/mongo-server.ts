/**
 * The program that is the stand-in MongoDB: it speaks its language on the wire, so Mongoose, Prisma and the plain driver
 * can talk to it, and keeps the documents in memory and one file. What a query means is worked out by `mingo`, what a
 * document looks like on the wire by `bson`; both are fetched once into Inspa's tools folder. It runs in a process of its
 * own and ends with the one that started it (its stdin closes).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createServer as httpServer } from "node:http";
import { createRequire } from "node:module";
import { createServer, type Socket } from "node:net";
import path from "node:path";

type Doc = Record<string, unknown>;
interface Mingo {
  Query: new (q: Doc, o: Doc) => { test(d: Doc): boolean; find(list: Doc[], projection?: Doc): Cursor };
  Aggregator: new (stages: Doc[], o: Doc) => { run(list: Doc[]): Doc[] };
  updateOne(list: Doc[], q: Doc, change: Doc | Doc[], config: Doc, o: Doc): unknown;
  Context: { init(ops: Doc): Doc };
}
interface Cursor {
  sort(by: Doc): Cursor;
  skip(n: number): Cursor;
  limit(n: number): Cursor;
  all(): Doc[];
}
interface Bson {
  serialize(d: Doc, o?: Doc): Uint8Array;
  deserialize(b: Uint8Array, o?: Doc): Doc;
  ObjectId: { new (hex?: string): { toHexString(): string }; isValid(v: unknown): boolean };
  EJSON: { stringify(v: unknown, o?: Doc): string; parse(s: string, o?: Doc): unknown };
  Timestamp: { fromNumber(n: number): unknown };
  Long: { fromNumber(n: number): unknown };
}
class Refused extends Error {
  constructor(
    readonly code: number,
    readonly codeName: string,
    message: string,
    readonly more: Doc = {},
  ) {
    super(message);
  }
}

async function main(): Promise<void> {
  const { tools, file, state, key, usual } = JSON.parse(process.env.INSPA_STAND_IN!) as {
    tools: string;
    file: string;
    state: string;
    key: string;
    usual?: boolean;
  };
  const need = createRequire(path.join(tools, "package.json"));
  const bson = need("bson") as Bson;
  // The bare ones: the others put their own words before those given below.
  const { Query } = need("mingo/query") as Pick<Mingo, "Query">;
  const { Aggregator } = need("mingo/aggregator") as Pick<Mingo, "Aggregator">;
  const { updateOne } = need("mingo/updater") as Pick<Mingo, "updateOne">;
  const { Context } = need("mingo/core") as Pick<Mingo, "Context">;

  // ── The documents ──

  const data = new Map<string, Map<string, Doc[]>>();
  const unique = new Map<string, Array<{ name: string; keys: string[]; sparse: boolean }>>();
  try {
    const kept = bson.EJSON.parse(readFileSync(file, "utf8"), { relaxed: true }) as Record<string, Record<string, Doc[]>>;
    for (const [name, all] of Object.entries(kept)) data.set(name, new Map(Object.entries(all)));
  } catch {
    // Nothing kept yet.
  }
  let saving: NodeJS.Timeout | null = null;
  const save = () => {
    if (saving) clearTimeout(saving);
    saving = null;
    writeFileSync(file, bson.EJSON.stringify(Object.fromEntries([...data].map(([n, c]) => [n, Object.fromEntries(c)])), { relaxed: false }));
  };
  const changed = () => void (saving ??= setTimeout(save, 300));
  const database = (name: string) => data.get(name) ?? data.set(name, new Map()).get(name)!;
  const collection = (db: string, name: string, make = false): Doc[] => {
    const had = data.get(db)?.get(name);
    if (had) return had;
    const made: Doc[] = [];
    if (make) database(db).set(name, made);
    return made;
  };

  // An id as text, which mingo has no word for.
  const asText = (v: unknown) => (v && typeof v === "object" && "toHexString" in v ? (v as { toHexString(): string }).toHexString() : v);
  const own = need("mingo/operators/expression") as Record<string, (o: unknown, e: unknown, x: unknown) => unknown>;
  const evaluated = (o: unknown, e: unknown, x: unknown) => own.$ifNull!(o, [e, null], x);
  const context = Context.init({
    accumulator: need("mingo/operators/accumulator") as Doc,
    expression: {
      ...own,
      $toString: (o: unknown, e: unknown, x: unknown) => {
        const v = evaluated(o, e, x);
        return v && typeof v === "object" && "toHexString" in v ? asText(v) : own.$toString!(o, e, x);
      },
      $toObjectId: (o: unknown, e: unknown, x: unknown) => {
        const v = evaluated(o, e, x);
        return typeof v === "string" && bson.ObjectId.isValid(v) ? new bson.ObjectId(v) : v;
      },
    },
    pipeline: need("mingo/operators/pipeline") as Doc,
    projection: need("mingo/operators/projection") as Doc,
    query: need("mingo/operators/query") as Doc,
    window: need("mingo/operators/window") as Doc,
  });
  const optionsOf = (db: string, lets?: unknown): Doc => ({
    context,
    collectionResolver: (n: string) => collection(db, n),
    ...(lets ? { variables: lets } : {}),
  });

  /** The value at `a.b`, through lists. */
  const at = (d: unknown, keys: string[]): unknown => {
    if (!keys.length || d === null || d === undefined) return d;
    if (Array.isArray(d) && !/^\d+$/.test(keys[0]!)) return d.map((x) => at(x, keys));
    return at((d as Doc)[keys[0]!], keys.slice(1));
  };
  const text = (v: unknown) => bson.EJSON.stringify(v ?? null);
  const mustBeOne = (db: string, name: string, list: Doc[], d: Doc) => {
    for (const u of [{ name: "_id_", keys: ["_id"], sparse: false }, ...(unique.get(`${db}.${name}`) ?? [])]) {
      const mine = u.keys.map((k) => at(d, k.split(".")));
      if (u.sparse && mine.every((v) => v === undefined)) continue;
      const same = text(mine);
      if (list.some((x) => x !== d && text(u.keys.map((k) => at(x, k.split(".")))) === same)) {
        const keyValue = Object.fromEntries(u.keys.map((k, i) => [k, mine[i] ?? null]));
        throw new Refused(11000, "DuplicateKey", `E11000 duplicate key error collection: ${db}.${name} index: ${u.name} dup key: ${text(keyValue)}`, {
          keyPattern: Object.fromEntries(u.keys.map((k) => [k, 1])),
          keyValue,
        });
      }
    }
  };
  const insert = (db: string, name: string, d: Doc) => {
    const list = collection(db, name, true);
    const made = "_id" in d ? d : { _id: new bson.ObjectId(), ...d };
    mustBeOne(db, name, list, made);
    list.push(made);
    changed();
    return made;
  };
  const found = (db: string, name: string, q: Doc, o: { sort?: Doc; skip?: number; limit?: number; projection?: Doc; let?: unknown } = {}): Doc[] => {
    let c = new Query(q, optionsOf(db, o.let)).find(collection(db, name), o.projection && Object.keys(o.projection).length ? o.projection : undefined);
    if (o.sort && Object.keys(o.sort).length) c = c.sort(o.sort);
    if (o.skip) c = c.skip(Number(o.skip));
    if (o.limit) c = c.limit(Math.abs(Number(o.limit)));
    return c.all();
  };
  const isChange = (u: Doc | Doc[]) => Array.isArray(u) || Object.keys(u)[0]?.startsWith("$");
  /** Change one document in place; says whether it is another now. */
  const change = (db: string, name: string, d: Doc, u: Doc | Doc[], filters: Doc[] | undefined, isNew: boolean, q: Doc): boolean => {
    const before = text(d);
    const old = { ...d };
    if (!isChange(u)) {
      for (const k of Object.keys(d)) if (k !== "_id") delete d[k];
      Object.assign(d, { ...(u as Doc), _id: old._id });
    } else {
      // mingo has no word for what is only set when made.
      const { $setOnInsert, ...rest } = (Array.isArray(u) ? {} : u) as Doc;
      const all = Array.isArray(u)
        ? u
        : { ...rest, ...(isNew && $setOnInsert ? { $set: { ...($setOnInsert as Doc), ...((rest.$set as Doc | undefined) ?? {}) } } : {}) };
      const words = Array.isArray(all) ? all.length : Object.values(all).some((v) => Object.keys(v as Doc).length);
      if (words) {
        // The condition stays: `list.$` is what it found.
        const known = !isNew && Object.keys(q).length ? { ...q, _id: d._id } : { _id: d._id };
        updateOne(
          [d],
          known,
          Array.isArray(all) ? all : (Object.fromEntries(Object.entries(all).filter(([, v]) => Object.keys(v as Doc).length)) as Doc),
          filters?.length ? { arrayFilters: filters } : {},
          optionsOf(db),
        );
      }
    }
    if (text(d) === before) return false;
    try {
      mustBeOne(db, name, collection(db, name), d);
    } catch (e) {
      for (const k of Object.keys(d)) delete d[k];
      Object.assign(d, old);
      throw e;
    }
    changed();
    return true;
  };
  /** A new document from what was looked for: `{ email }`, `{ $and: [{ email }] }`, `{ email: { $eq } }`. */
  const made = (q: Doc): Doc => {
    const out: Doc = {};
    const put = (k: string, v: unknown) => {
      const keys = k.split(".");
      let to = out;
      for (const part of keys.slice(0, -1)) to = (to[part] ??= {}) as Doc;
      to[keys.at(-1)!] = v;
    };
    for (const [k, v] of Object.entries(q)) {
      if (k === "$and") for (const x of v as Doc[]) Object.assign(out, made(x));
      else if (k.startsWith("$")) continue;
      else if (v && typeof v === "object" && !(v instanceof Date) && Object.keys(v).some((x) => x.startsWith("$"))) {
        if ("$eq" in v) put(k, v.$eq);
      } else put(k, v);
    }
    return "_id" in out ? out : { _id: new bson.ObjectId(), ...out };
  };
  const upsert = (db: string, name: string, q: Doc, u: Doc | Doc[], filters?: Doc[]) => {
    const list = collection(db, name, true);
    const d = made(q);
    if (!isChange(u) && "_id" in u) d._id = (u as Doc)._id;
    list.push(d);
    try {
      change(db, name, d, u, filters, true, {});
      mustBeOne(db, name, list, d);
    } catch (e) {
      list.splice(list.indexOf(d), 1);
      throw e;
    }
    changed();
    return d;
  };

  // ── What is asked ──

  const cursors = new Map<number, { ns: string; rows: Doc[] }>();
  let cursorIds = 1;
  const page = (ns: string, rows: Doc[], size: unknown, first = true): Doc => {
    const n = size === undefined ? (first ? 101 : 100_000) : Number(size);
    const now = rows.slice(0, n);
    const id = rows.length > n ? cursorIds++ : 0;
    if (id) cursors.set(id, { ns, rows: rows.slice(n) });
    return { cursor: { id: bson.Long.fromNumber(id), ns, [first ? "firstBatch" : "nextBatch"]: now } };
  };
  const hello = (): Doc => ({
    helloOk: true,
    ismaster: true,
    isWritablePrimary: true,
    setName: "rs0",
    setVersion: 1,
    hosts: [`127.0.0.1:${port}`],
    me: `127.0.0.1:${port}`,
    primary: `127.0.0.1:${port}`,
    maxBsonObjectSize: 16_777_216,
    maxMessageSizeBytes: 48_000_000,
    maxWriteBatchSize: 100_000,
    localTime: new Date(),
    logicalSessionTimeoutMinutes: 30,
    connectionId: 1,
    minWireVersion: 0,
    maxWireVersion: 21,
    readOnly: false,
  });
  const written = <T>(list: T[], ordered: unknown, each: (x: T, i: number) => void): Doc[] => {
    const errors: Doc[] = [];
    for (const [index, x] of list.entries())
      try {
        each(x, index);
      } catch (e) {
        const r = e instanceof Refused ? e : new Refused(9, "FailedToParse", (e as Error).message);
        errors.push({ index, code: r.code, errmsg: r.message, ...r.more });
        if (ordered !== false) break;
      }
    return errors;
  };
  const COMMANDS: Record<string, (c: Doc, db: string, name: string) => Doc> = {
    hello,
    ismaster: hello,
    ping: () => ({}),
    buildinfo: () => ({ version: "7.0.0", versionArray: [7, 0, 0, 0], maxBsonObjectSize: 16_777_216, modules: [] }),
    getparameter: () => ({ featureCompatibilityVersion: { version: "7.0" } }),
    find: (c, db, name) => page(`${db}.${name}`, found(db, name, (c.filter ?? {}) as Doc, c as object), c.singleBatch ? 1e9 : c.batchSize),
    getmore: (c) => {
      const id = Number(c.getMore);
      const open = cursors.get(id);
      cursors.delete(id);
      if (!open) throw new Refused(43, "CursorNotFound", `cursor id ${id} not found`);
      return page(open.ns, open.rows, c.batchSize, false);
    },
    killcursors: (c) => {
      for (const id of c.cursors as unknown[]) cursors.delete(Number(id));
      return { cursorsKilled: c.cursors, cursorsNotFound: [], cursorsAlive: [], cursorsUnknown: [] };
    },
    aggregate: (c, db, name) => {
      const stages = [...(c.pipeline as Doc[])];
      const last = stages.at(-1);
      const to = last && ((last.$out ?? (last.$merge as Doc | undefined)?.into) as string | undefined);
      if (to) stages.pop();
      // Searching by Atlas is a service of its own: everything is found.
      const asked = stages.filter((s) => !("$search" in s || "$vectorSearch" in s || "$changeStream" in s));
      const rows = new Aggregator(asked, optionsOf(db, c.let)).run(name === "1" ? [{}] : collection(db, name));
      if (to) {
        database(db).set(typeof to === "string" ? to : String((to as Doc).coll), rows);
        changed();
      }
      return page(`${db}.${name}`, to ? [] : rows, (c.cursor as Doc | undefined)?.batchSize);
    },
    count: (c, db, name) => ({
      n: found(db, name, (c.query ?? {}) as Doc, { ...(c.skip ? { skip: c.skip as number } : {}), ...(c.limit ? { limit: c.limit as number } : {}) }).length,
    }),
    distinct: (c, db, name) => {
      const seen = new Map<string, unknown>();
      for (const d of found(db, name, (c.query ?? {}) as Doc))
        for (const v of [at(d, String(c.key).split("."))].flat(3)) if (v !== undefined) seen.set(text(v), v);
      return { values: [...seen.values()] };
    },
    insert: (c, db, name) => {
      let n = 0;
      const writeErrors = written(c.documents as Doc[], c.ordered, (d) => void (insert(db, name, d), n++));
      return { n, ...(writeErrors.length ? { writeErrors } : {}) };
    },
    update: (c, db, name) => {
      let [n, nModified] = [0, 0];
      const upserted: Doc[] = [];
      const writeErrors = written(c.updates as Array<{ q: Doc; u: Doc; multi?: boolean; upsert?: boolean; arrayFilters?: Doc[] }>, c.ordered, (one, index) => {
        const rows = new Query(one.q, optionsOf(db))
          .find(collection(db, name))
          .all()
          .slice(0, one.multi ? undefined : 1);
        // The documents themselves, not copies.
        const ids = new Set(rows.map((r) => text(r._id)));
        const real = ids.size ? collection(db, name).filter((d) => ids.has(text(d._id))) : [];
        for (const d of real) if (change(db, name, d, one.u, one.arrayFilters, false, one.q)) nModified++;
        n += real.length;
        if (!real.length && one.upsert) {
          upserted.push({ index, _id: upsert(db, name, one.q, one.u, one.arrayFilters)._id });
          n++;
        }
      });
      return { n, nModified, ...(upserted.length ? { upserted } : {}), ...(writeErrors.length ? { writeErrors } : {}) };
    },
    delete: (c, db, name) => {
      let n = 0;
      const writeErrors = written(c.deletes as Array<{ q: Doc; limit: number }>, c.ordered, ({ q, limit }) => {
        const list = collection(db, name);
        const test = new Query(q, optionsOf(db));
        for (let i = 0; i < list.length; i++) {
          if (!test.test(list[i]!)) continue;
          list.splice(i--, 1);
          n++;
          if (Number(limit) === 1) break;
        }
        changed();
      });
      return { n, ...(writeErrors.length ? { writeErrors } : {}) };
    },
    findandmodify: (c, db, name) => {
      const q = (c.query ?? {}) as Doc;
      const id = found(db, name, q, { ...(c.sort ? { sort: c.sort as Doc } : {}), limit: 1 })[0]?._id;
      const list = collection(db, name);
      let d = id === undefined ? undefined : list.find((x) => text(x._id) === text(id));
      const before = d && (bson.deserialize(bson.serialize(d)) as Doc);
      const existed = !!d;
      if (c.remove) {
        if (d) list.splice(list.indexOf(d), 1);
        changed();
      } else if (d) change(db, name, d, c.update as Doc, c.arrayFilters as Doc[] | undefined, false, q);
      else if (c.upsert) d = upsert(db, name, q, c.update as Doc, c.arrayFilters as Doc[] | undefined);
      const value = c.new && !c.remove ? d : before;
      const shown = value && c.fields ? new Query({}, optionsOf(db)).find([value], c.fields as Doc).all()[0] : value;
      return {
        lastErrorObject: { n: d ? 1 : 0, ...(c.remove ? {} : { updatedExisting: existed, ...(!existed && d ? { upserted: d._id } : {}) }) },
        value: shown ?? null,
      };
    },
    createindexes: (c, db, name) => {
      const all = unique.get(`${db}.${name}`) ?? [];
      for (const i of c.indexes as Array<{ name: string; key: Doc; unique?: boolean; sparse?: boolean; partialFilterExpression?: Doc }>)
        if (i.unique && !i.partialFilterExpression && !all.some((x) => x.name === i.name))
          all.push({ name: i.name, keys: Object.keys(i.key), sparse: !!i.sparse });
      unique.set(`${db}.${name}`, all);
      collection(db, name, true);
      return { numIndexesBefore: 1, numIndexesAfter: 1 + all.length, createdCollectionAutomatically: false };
    },
    create: (_, db, name) => (collection(db, name, true), {}),
    drop: (_, db, name) => (data.get(db)?.delete(name), changed(), {}),
    dropdatabase: (_, db) => (data.delete(db), changed(), { dropped: db }),
    listcollections: (c, db) => {
      const all = [...database(db).keys()].map((name) => ({
        name,
        type: "collection",
        options: {},
        info: { readOnly: false },
        idIndex: { v: 2, key: { _id: 1 }, name: "_id_" },
      }));
      return page(`${db}.$cmd.listCollections`, new Query((c.filter ?? {}) as Doc, optionsOf(db)).find(all).all(), 1e9);
    },
    listindexes: (_, db, name) =>
      page(
        `${db}.${name}`,
        [
          { v: 2, key: { _id: 1 }, name: "_id_" },
          ...(unique.get(`${db}.${name}`) ?? []).map((u) => ({ v: 2, key: Object.fromEntries(u.keys.map((k) => [k, 1])), name: u.name, unique: true })),
        ],
        1e9,
      ),
    listdatabases: () => ({ databases: [...data.keys()].map((name) => ({ name, sizeOnDisk: 1, empty: false })), totalSize: data.size }),
    collstats: (_, db, name) => ({ ns: `${db}.${name}`, count: collection(db, name).length, size: 0 }),
  };
  /** One after another in one process: a transaction has nothing to wait for, and keeps what it wrote. */
  const NOTHING =
    /^(?:endsessions|refreshsessions|startsession|committransaction|aborttransaction|dropindexes|collmod|setparameter|saslstart|saslcontinue|logout|createuser|killsessions)$/;

  const answer = (c: Doc): Doc => {
    const word = Object.keys(c)[0]!;
    const low = word.toLowerCase();
    // One for all: the app may give its database another name than the address does, or several.
    const db = "app";
    try {
      const f = COMMANDS[low];
      if (!f && !NOTHING.test(low)) throw new Refused(59, "CommandNotFound", `no such command: '${word}'`);
      return { ...f?.(c, db, String(low === "getmore" ? c.collection : c[word])), ok: 1 };
    } catch (e) {
      const r = e instanceof Refused ? e : new Refused(2, "BadValue", (e as Error).message);
      if (process.env.INSPA_STAND_IN_LOG) process.stderr.write(`${(e as Error).stack ?? r.message}\n  ${text(c).slice(0, 1500)}\n`);
      return { ok: 0, errmsg: r.message, code: r.code, codeName: r.codeName, ...r.more };
    }
  };

  // ── The language on the wire ──

  const READ = { promoteValues: true, promoteBuffers: false };
  const talk = (socket: Socket) => {
    let held: Buffer = Buffer.alloc(0);
    let ids = 1;
    const send = (to: number, code: number, body: Buffer) => {
      const head = Buffer.alloc(16);
      head.writeInt32LE(16 + body.length, 0);
      head.writeInt32LE(ids++, 4);
      head.writeInt32LE(to, 8);
      head.writeInt32LE(code, 12);
      socket.write(Buffer.concat([head, body]));
    };
    const one = (m: Buffer) => {
      const id = m.readInt32LE(4);
      const code = m.readInt32LE(12);
      const doc = (from: number) => bson.deserialize(m.subarray(from, from + m.readInt32LE(from)), READ);
      if (code === 2004) {
        // The first greeting of older drivers.
        const end = m.indexOf(0, 20);
        const d = doc(end + 9);
        const head = Buffer.alloc(20);
        head.writeInt32LE(8, 0);
        head.writeInt32LE(1, 16);
        return send(id, 1, Buffer.concat([head, bson.serialize(answer({ ...d, $db: m.subarray(20, end).toString().split(".")[0] }))]));
      }
      if (code !== 2013) return void socket.destroy();
      const flags = m.readUInt32LE(16);
      let c: Doc = {};
      const lists: Doc = {};
      for (let at = 20, end = m.length - (flags & 1 ? 4 : 0); at < end; ) {
        const kind = m[at++];
        const size = m.readInt32LE(at);
        if (kind === 0) c = doc(at);
        else {
          const name = m.subarray(at + 4, m.indexOf(0, at + 4)).toString();
          const all: Doc[] = [];
          for (let i = at + 5 + name.length; i < at + size; i += m.readInt32LE(i)) all.push(doc(i));
          lists[name] = all;
        }
        at += size;
      }
      const said = answer({ ...c, ...lists });
      if (flags & 2) return; // it wants no answer
      send(id, 2013, Buffer.concat([Buffer.alloc(5), bson.serialize(said, { ignoreUndefined: true })]));
    };
    socket.on("error", () => undefined);
    socket.on("data", (d) => {
      held = held.length ? Buffer.concat([held, d]) : d;
      while (held.length >= 4 && held.length >= held.readInt32LE(0)) {
        const size = held.readInt32LE(0);
        if (size < 16) return void socket.destroy();
        one(held.subarray(0, size));
        held = held.subarray(size);
      }
    });
  };

  // ── For Inspa, which fills it: the same commands, as JSON ──

  const web = httpServer((req, res) => {
    let said = "";
    req
      .on("data", (d) => (said += d))
      .on("end", () => {
        if (req.headers["x-stand-in"] !== key) return void res.writeHead(403).end();
        const commands = bson.EJSON.parse(said, { relaxed: true }) as Doc[];
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(commands.map(answer)));
      });
  });
  await new Promise<void>((done) => web.listen(0, "127.0.0.1", done));

  const listen = (at: number) =>
    new Promise<number | null>((done) => {
      const s = createServer(talk);
      s.once("error", () => done(null)).listen(at, "127.0.0.1", () => done((s.address() as { port: number }).port));
    });
  let had = 0;
  try {
    had = (JSON.parse(readFileSync(state, "utf8")) as { port: number }).port;
  } catch {
    // The first time.
  }
  const port = (usual ? await listen(27017) : null) ?? (had ? await listen(had) : null) ?? (await listen(0))!;
  writeFileSync(state, JSON.stringify({ pid: process.pid, port, http: (web.address() as { port: number }).port, key }), { mode: 0o600 });
  process.stdout.write("ready\n");
  const end = () => {
    if (saving) save();
    process.exit(0);
  };
  process.on("SIGTERM", end);
  process.stdin.resume().once("end", end).once("close", end);
}

void main();
