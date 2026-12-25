/**
 * Rows for the stand-in database, from sample data. The tables say what there is (their columns, kinds and links); the
 * same made-up records the app's requests are answered with go in them, so a customer in a list is the one on its page.
 *
 * Whatever belongs to someone belongs mostly to the first person, who is the one signed in: their pages have something
 * to show.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { CLERK_USER, createSample, PLACE, readSampleModel, SAMPLE_PERSON, type SampleShape, sampleDirOf, writeSampleTables } from "@inspa/data/node";
import { askDatabase, askMongo } from "./database.js";
import { APPWRITE_FILE } from "./appwrite.js";
import { Documents, type Fields, fromValue, toValue } from "./firebase.js";
import { collectionOf, type MongoModel } from "./mongo-models.js";
import type { People } from "./sign-in.js";
import { standInDirOf, standInNote } from "./index.js";

type Shape = SampleShape["shape"];
interface Column {
  name: string;
  /** `int`, `number`, `text`, `bool`, `time`, `date`, `uuid`, `json`, `enum`, `list`, `other`; MongoDB's `oid`, `oids` and `object`. */
  kind: string;
  choices?: string[];
  nullable: boolean;
  hasDefault: boolean;
  /** The database makes it: `generated always`. */
  made: boolean;
  max?: number;
  /** What is in an `object` or a `list`. */
  shape?: Shape;
}
interface Table {
  schema: string;
  name: string;
  columns: Column[];
  key: string[];
  /** Column sets that can't repeat. */
  unique: string[][];
  links: Array<{ column: string; table: string; to: string }>;
}
interface Database {
  tables(): Promise<Table[]>;
  /** Null when it went in, else why not. */
  insert(t: Table, row: Record<string, unknown>): Promise<string | null>;
  clear(tables: readonly Table[]): Promise<void>;
  /** Numbered keys go on after the rows that were given one. */
  settle(tables: readonly Table[]): Promise<void>;
  count(t: Table): Promise<number>;
  rows(t: Table): Promise<Array<Record<string, unknown>>>;
  /** The first row, or the first that has this. */
  find(t: Table, column?: string, is?: unknown): Promise<Record<string, unknown> | undefined>;
  close(): void;
}

const quoted = (n: string) => `"${n.replace(/"/g, '""')}"`;
const full = (t: Table) => (t.schema ? `${quoted(t.schema)}.${quoted(t.name)}` : quoted(t.name));
const OURS = /^_prisma_migrations$|^__drizzle|^knex_|^schema_migrations$|^typeorm_/;

function postgres(dir: string): Database {
  const ask = async (sql: string, params?: unknown[]) => (await askDatabase(dir, sql, params)) ?? { rows: [], error: "not running" };
  return {
    async tables() {
      const where = "not in ('pg_catalog','information_schema','drizzle')";
      const cols = await ask(`select c.table_schema s, c.table_name t, c.column_name n, c.data_type d, c.udt_name u, c.is_nullable = 'YES' nullable,
          c.column_default is not null or c.is_identity = 'YES' def, c.is_generated = 'ALWAYS' or coalesce(c.identity_generation = 'ALWAYS', false) made, c.character_maximum_length max
        from information_schema.columns c join information_schema.tables x using (table_schema, table_name)
        where c.table_schema ${where} and x.table_type = 'BASE TABLE' order by c.ordinal_position`);
      const enums = await ask(
        "select t.typname n, array_agg(e.enumlabel::text order by e.enumsortorder) v from pg_enum e join pg_type t on t.oid = e.enumtypid group by 1",
      );
      const keys =
        await ask(`select n.nspname s, r.relname t, c.contype k, array(select a.attname::text from unnest(c.conkey) with ordinality x(i, o) join pg_attribute a on a.attrelid = c.conrelid and a.attnum = x.i order by x.o) cols,
          f.relname ft, array(select a.attname::text from unnest(c.confkey) with ordinality x(i, o) join pg_attribute a on a.attrelid = c.confrelid and a.attnum = x.i order by x.o) fcols
        from pg_constraint c join pg_class r on r.oid = c.conrelid join pg_namespace n on n.oid = r.relnamespace left join pg_class f on f.oid = c.confrelid where c.contype in ('p','u','f') and n.nspname ${where}`);
      const indexes =
        await ask(`select n.nspname s, r.relname t, array(select a.attname::text from unnest(i.indkey) x(k) join pg_attribute a on a.attrelid = i.indrelid and a.attnum = x.k) cols
        from pg_index i join pg_class r on r.oid = i.indrelid join pg_namespace n on n.oid = r.relnamespace where i.indisunique and not i.indisprimary and n.nspname ${where}`);
      const words = new Map(enums.rows.map((e) => [e.n as string, e.v as string[]]));
      const out = new Map<string, Table>();
      for (const c of cols.rows) {
        const at = `${c.s as string}.${c.t as string}`;
        const t = out.get(at) ?? { schema: c.s as string, name: c.t as string, columns: [], key: [], unique: [], links: [] };
        out.set(at, t);
        const u = c.u as string;
        const kind =
          c.d === "ARRAY"
            ? "list"
            : words.has(u)
              ? "enum"
              : /^int|serial/.test(u)
                ? "int"
                : /^(?:numeric|float|money)/.test(u)
                  ? "number"
                  : u === "bool"
                    ? "bool"
                    : u === "date"
                      ? "date"
                      : /^time/.test(u)
                        ? "time"
                        : u === "uuid"
                          ? "uuid"
                          : /^json/.test(u)
                            ? "json"
                            : /char|text|citext|name/.test(u)
                              ? "text"
                              : "other";
        t.columns.push({
          name: c.n as string,
          kind,
          nullable: !!c.nullable,
          hasDefault: !!c.def,
          made: !!c.made,
          ...(words.has(u) ? { choices: words.get(u)! } : {}),
          ...(c.max ? { max: Number(c.max) } : {}),
        });
      }
      for (const k of keys.rows) {
        const t = out.get(`${k.s as string}.${k.t as string}`);
        const own = k.cols as string[];
        if (!t) continue;
        if (k.k === "p") t.key = own;
        if (k.k === "u") t.unique.push(own);
        if (k.k === "f" && own.length === 1) t.links.push({ column: own[0]!, table: k.ft as string, to: (k.fcols as string[])[0]! });
      }
      for (const i of indexes.rows) out.get(`${i.s as string}.${i.t as string}`)?.unique.push(i.cols as string[]);
      return [...out.values()].filter((t) => !OURS.test(t.name));
    },
    async insert(t, row) {
      const names = Object.keys(row);
      const r = await ask(
        `insert into ${full(t)} (${names.map(quoted).join(", ")}) values (${names.map((_, i) => `$${i + 1}`).join(", ")}) on conflict do nothing`,
        Object.values(row),
      );
      return r.error ?? null;
    },
    async clear(tables) {
      if (tables.length) await ask(`truncate ${tables.map(full).join(", ")} restart identity cascade`);
    },
    async settle(tables) {
      for (const t of tables)
        for (const c of t.columns.filter((x) => x.kind === "int" && x.hasDefault && t.key.includes(x.name)))
          await ask(
            `select setval(pg_get_serial_sequence('${full(t).replace(/'/g, "''")}', '${c.name.replace(/'/g, "''")}'), (select coalesce(max(${quoted(c.name)}), 1) from ${full(t)}))`,
          );
    },
    count: async (t) => Number((await ask(`select count(*)::int n from ${full(t)}`)).rows[0]?.n ?? 0),
    rows: async (t) => (await ask(`select * from ${full(t)} limit 100`)).rows,
    find: async (t, column, is) => (await ask(`select * from ${full(t)}${column ? ` where ${quoted(column)} = $1` : ""} limit 1`, column ? [is] : [])).rows[0],
    close: () => {},
  };
}

/** What is used of `node:sqlite` (Node 22.5 and later). */
interface Sqlite {
  prepare(sql: string): { all(...p: unknown[]): Array<Record<string, unknown>>; run(...p: unknown[]): unknown };
  exec(sql: string): void;
  close(): void;
}
/** The file is the stand-in MySQL's too, whose tables say more: which numbers are a yes or no, and the words a column takes. */
async function sqlite(file: string, mysql = false): Promise<Database> {
  const { DatabaseSync } = (await import("node:sqlite" as string)) as { DatabaseSync: new (f: string, o?: object) => Sqlite };
  const db = new DatabaseSync(file, { timeout: 5000 });
  const all = (sql: string) => db.prepare(sql).all();
  return {
    tables: () =>
      Promise.resolve(
        all("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'")
          .map((r) => r.name as string)
          .filter((n) => !OURS.test(n))
          .map((name): Table => {
            const cols = all(`pragma table_info(${quoted(name)})`);
            const made = mysql ? String(db.prepare("select sql from sqlite_master where name = ?").all(name)[0]?.sql ?? "") : "";
            const words = new Map(
              [...made.matchAll(/check \(`([^`]*)` in \(((?:'(?:[^']|'')*'|[,\s])*)\)\)/g)].map((m) => [
                m[1]!,
                [...m[2]!.matchAll(/'((?:[^']|'')*)'/g)].map((w) => w[1]!.replace(/''/g, "'")),
              ]),
            );
            return {
              schema: "",
              name,
              key: cols.filter((c) => Number(c.pk) > 0).map((c) => c.name as string),
              unique: all(`pragma index_list(${quoted(name)})`)
                .filter((i) => Number(i.unique) === 1)
                .map((i) => all(`pragma index_info(${quoted(i.name as string)})`).map((c) => c.name as string)),
              links: all(`pragma foreign_key_list(${quoted(name)})`).map((f) => ({
                column: f.from as string,
                table: f.table as string,
                to: (f.to as string | null) ?? "id",
              })),
              columns: cols.map((c) => {
                const type = String(c.type).toLowerCase();
                const n = c.name as string;
                const kind = words.has(n)
                  ? "enum"
                  : mysql && type === "date"
                    ? "date"
                    : /date|time/.test(type)
                      ? "time"
                      : /bool/.test(type) || type === "tinyint(1)"
                        ? "bool"
                        : /int/.test(type)
                          ? !mysql && /_?at$|date/i.test(n)
                            ? "stamp"
                            : "int"
                          : /real|dec|num|floa|doub/.test(type)
                            ? "number"
                            : /blob/.test(type)
                              ? "other"
                              : /json/.test(type)
                                ? "json"
                                : "text";
                const max = Number(/char\((\d+)\)/.exec(type)?.[1] ?? 0);
                // Its numbered keys are its own to give.
                const numbered = type === "integer" && Number(c.pk) > 0;
                return {
                  name: n,
                  kind,
                  nullable: Number(c.notnull) === 0,
                  hasDefault: c.dflt_value !== null || (mysql && numbered),
                  made: false,
                  ...(words.has(n) ? { choices: words.get(n)! } : {}),
                  ...(mysql && max ? { max } : {}),
                };
              }),
            };
          }),
      ),
    insert(t, row) {
      try {
        const names = Object.keys(row);
        db.prepare(`insert or ignore into ${quoted(t.name)} (${names.map(quoted).join(", ")}) values (${names.map(() => "?").join(", ")})`).run(
          ...Object.values(row).map((v) =>
            mysql && typeof v === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v)
              ? v.replace("T", " ").replace("Z", "")
              : typeof v === "boolean"
                ? Number(v)
                : v instanceof Date
                  ? v.getTime()
                  : v === undefined
                    ? null
                    : v,
          ),
        );
        return Promise.resolve(null);
      } catch (e) {
        return Promise.resolve((e as Error).message);
      }
    },
    clear(tables) {
      db.exec("pragma foreign_keys = off");
      for (const t of tables) db.exec(`delete from ${quoted(t.name)}`);
      db.exec("pragma foreign_keys = on");
      return Promise.resolve();
    },
    settle: () => Promise.resolve(),
    count: (t) => Promise.resolve(Number(all(`select count(*) n from ${quoted(t.name)}`)[0]?.n ?? 0)),
    rows: (t) => Promise.resolve(all(`select * from ${quoted(t.name)} limit 100`)),
    find: (t, column, is) =>
      Promise.resolve(db.prepare(`select * from ${quoted(t.name)}${column ? ` where ${quoted(column)} = ?` : ""} limit 1`).all(...(column ? [is] : []))[0]),
    close: () => db.close(),
  };
}

/** Collections, as tables. */
function tablesOf(models: readonly MongoModel[], key: string): Table[] {
  return models.map((m) => ({
    schema: "",
    name: m.collection,
    key: [key],
    unique: m.fields.filter((f) => f.unique).map((f) => [f.name]),
    columns: m.fields.map((f) => ({
      name: f.name,
      kind: f.kind,
      nullable: !f.required,
      hasDefault: f.hasDefault,
      made: false,
      ...(f.choices ? { choices: f.choices } : {}),
      ...(f.shape ? { shape: f.shape } : {}),
    })),
    links: m.fields.flatMap((f) => {
      const to = models.find((x) => x.model === f.to || x.collection === f.to);
      return to ? [{ column: f.name, table: to.collection, to: key }] : [];
    }),
  }));
}

function mongo(dir: string): Database {
  const ask = async (...commands: object[]) => (await askMongo(dir, commands)) ?? [];
  let known: Table[] = [];
  /** As the documents have it, and back: an id and a time have words of their own. */
  const kept = (c: Column | undefined, v: unknown): unknown =>
    c?.kind === "oid" ? { $oid: v } : c?.kind === "oids" ? (v as unknown[]).map((x) => ({ $oid: x })) : c?.kind === "time" ? { $date: v } : v;
  const read = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(read);
    if (!v || typeof v !== "object") return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, read(x)]));
  };
  const rows = async (t: Table, filter: object = {}, limit = 100) =>
    (
      ((await ask({ find: t.name, filter, limit, singleBatch: true }))[0]?.cursor as { firstBatch: Array<Record<string, unknown>> } | undefined)?.firstBatch ??
      []
    ).map((d) => {
      const row = read(d) as Record<string, unknown>;
      return "id" in row ? row : { ...row, id: row._id };
    });
  return {
    tables() {
      const models = JSON.parse(readFileSync(path.join(dir, "models.json"), "utf8")) as MongoModel[];
      known = tablesOf(models, "_id");
      return Promise.resolve(known);
    },
    async insert(t, row) {
      const d = Object.fromEntries(
        Object.entries(row).map(([k, v]) => [
          k,
          kept(
            t.columns.find((c) => c.name === k),
            v,
          ),
        ]),
      );
      const r = (await ask({ insert: t.name, documents: [d] }))[0];
      return r?.ok ? ((r.writeErrors as Array<{ errmsg: string }> | undefined)?.[0]?.errmsg ?? null) : String(r?.errmsg ?? "not running");
    },
    async clear(tables) {
      if (tables.length) await ask(...tables.map((t) => ({ delete: t.name, deletes: [{ q: {}, limit: 0 }] })));
    },
    /** Lists of ids: those that link back (a person's posts), else a few. */
    async settle(tables) {
      for (const t of tables)
        for (const l of t.links) {
          if (t.columns.find((c) => c.name === l.column)?.kind !== "oids") continue;
          const other = tables.find((x) => x.name === l.table)!;
          const [mine, theirs] = [await rows(t), await rows(other)];
          const back = other.links.find((x) => x.table === t.name && x !== l && other.columns.find((c) => c.name === x.column)?.kind === "oid");
          const updates = mine.map((d, i) => {
            const its = back ? theirs.filter((x) => x[back.column] === d._id) : other === t ? [] : theirs.filter((_, n) => (n + i) % 3 === 0).slice(0, 5);
            return { q: { _id: { $oid: d._id } }, u: { $set: { [l.column]: its.map((x) => ({ $oid: x._id })) } } };
          });
          if (updates.length) await ask({ update: t.name, updates });
        }
    },
    count: async (t) => Number((await ask({ count: t.name }))[0]?.n ?? 0),
    rows: (t) => rows(t),
    find: async (t, column, is) =>
      (
        await rows(
          t,
          column
            ? {
                [column]: kept(
                  t.columns.find((c) => c.name === column),
                  is,
                ),
              }
            : {},
          1,
        )
      )[0],
    close: () => {},
  };
}

/** Firestore's documents, in the file Inspa's proxy answers from, or Appwrite's in its own. */
function documents<T extends object>(
  dir: string,
  key: string,
  as: { to: (v: Record<string, unknown>) => T; from: (v: T) => Record<string, unknown> },
  file?: string,
): Database {
  const store = new Documents<T>(dir, file);
  const models = JSON.parse(readFileSync(path.join(dir, "models.json"), "utf8")) as MongoModel[];
  const modelOf = (t: Table) => models.find((m) => m.collection === t.name)!;
  const inside = (t: Table) => [...store.all()].filter(([at]) => at.split("/").at(-2) === t.name);
  const rows = (t: Table) => inside(t).map(([at, d]) => ({ [key]: at.split("/").at(-1), ...as.from(d.fields) }));
  return {
    tables: () => Promise.resolve(tablesOf(models, key)),
    insert(t, row) {
      const m = modelOf(t);
      const fields: Record<string, unknown> = {};
      for (const f of m.fields) {
        const v = row[f.name];
        if (v === undefined && f.orNull) fields[f.name] = null;
        else if (v !== undefined) fields[f.name] = f.kind === "time" ? new Date(v as string) : v;
      }
      const id = String(row[key]);
      let over = "";
      if (m.under) {
        const parents = [...store.all().keys()].filter((at) => at.split("/").at(-2) === m.under);
        // Mostly the first's, whose page is looked at; a few more have some too.
        const n = Number(/(\d+)$/.exec(id)?.[1] ?? 0);
        over = parents[n % 3 === 2 ? n % parents.length : 0] ?? "";
        if (!over) return Promise.resolve("nothing to be under");
        over += "/";
      }
      store.all().set(`${over}${t.name}/${id}`, { fields: as.to(fields), at: new Date().toISOString() });
      return Promise.resolve(null);
    },
    clear(tables) {
      for (const t of tables) for (const [at] of inside(t)) store.all().delete(at);
      store.save();
      return Promise.resolve();
    },
    settle: () => Promise.resolve(store.save()),
    count: (t) => Promise.resolve(inside(t).length),
    rows: (t) => Promise.resolve(rows(t)),
    find: (t, column, is) => Promise.resolve(rows(t).find((r) => !column || r[column] === is)),
    close: () => {},
  };
}

const firebase = (dir: string) =>
  documents<Fields>(dir, "id", {
    to: (v) => (toValue(v).mapValue as { fields: Fields }).fields,
    from: (v) => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fromValue(x)])),
  });
const appwrite = (dir: string) => documents<Record<string, unknown>>(dir, "$id", { to: (v) => v, from: (v) => v }, APPWRITE_FILE);

async function open(root: string): Promise<Database | null> {
  const engine = standInNote(root)?.database;
  const dir = standInDirOf(root);
  try {
    if (engine === "firebase") return firebase(dir);
    if (engine === "appwrite") return appwrite(dir);
    if (engine === "mongodb") return (await askMongo(dir, [{ ping: 1 }])) ? mongo(dir) : null;
    if (engine === "postgres") return (await askDatabase(dir, "select 1")) ? postgres(dir) : null;
    const file = path.join(dir, "app.db");
    return engine && existsSync(file) ? await sqlite(file, engine === "mysql") : null;
  } catch {
    return null;
  }
}

const SHAPES: Record<string, Shape> = {
  int: { type: "number" },
  number: { type: "number" },
  bool: { type: "boolean" },
  list: { type: "array", items: { type: "string" } },
};
/** Appwrite's own fields, `$id`, as anyone else calls them. */
const plain = (name: string) => name.replace(/^\$/, "");
/** The tables as things there is sample data of. A `password` or a link is not something to make up a word for. */
const shapesOf = (tables: readonly Table[]): SampleShape[] =>
  tables
    .filter((t) => !PLUMBING.test(t.name))
    .map((t) => ({
      key: `GET database.${t.name}`,
      type: t.name,
      shape: {
        type: "array",
        items: {
          type: "object",
          props: Object.fromEntries(
            t.columns
              .filter((c) => c.kind !== "json" && c.kind !== "other")
              .map(
                (c) =>
                  [plain(c.name), c.shape ?? (c.choices ? { type: "enum", values: c.choices } : (SHAPES[c.kind] ?? { type: "string" }))] as [string, Shape],
              ),
          ),
          required: t.columns.filter((c) => !c.nullable).map((c) => plain(c.name)),
        },
      } as Shape,
    }));
/** Tables sign-in keeps its own things in. */
const PLUMBING =
  /^(?:_?(?:user_?)?(?:sessions?|accounts?|verifications?|verification_?tokens?|authenticators?|password_?resets?\w*|refresh_?tokens?|passkeys?|two_?factors?|jwks|rate_?limits?))$/i;
const PERSON = /^(?:_?(?:app_?)?users?|profiles?|members|accounts?)$/i;
const OWNER =
  /^(?:_?(?:app_)?users?|profiles?|teams?|organi[sz]ations?|orgs?|workspaces?|tenants?|stores?|projects?|websites?|sites?|companies|company|spaces?)$/i;

const MEMBERS =
  /(?:^|_)(?:members?(?:ships?)?|participants?|collaborators?)$|(?:users?_?(?:to|on)?_?(?:teams?|org\w*|projects?|workspaces?))|(?:teams?|org\w*|projects?|workspaces?)_?users?$/i;

const hash = (t: string): number => createHash("sha1").update(t).digest().readUInt32BE(0);
const uuid = (t: string): string => {
  const h = createHash("sha1").update(t).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

/** `type: "question" | "answer"` beside a `typeId`: the column that says which table the id is of, and those tables by its words. */
function eitherOf(t: Table, column: string, tables: readonly Table[]): { by: string; tables: Map<string, Table> } | null {
  const of = /^(.+?)_?id$/i.exec(column)?.[1];
  const by = of && t.columns.find((c) => c.choices && new RegExp(`^${of}(?:_?type)?$`, "i").test(c.name));
  if (!by) return null;
  const found = new Map(by.choices!.flatMap((w) => tables.filter((x) => x.name.toLowerCase() === collectionOf(w)).map((x) => [w, x] as const)));
  return found.size ? { by: by.name, tables: found } : null;
}

/** Tables that others link to come first. */
function inOrder(tables: readonly Table[]): Table[] {
  const out: Table[] = [];
  const busy = new Set<Table>();
  const visit = (t: Table): void => {
    if (out.includes(t) || busy.has(t)) return;
    busy.add(t);
    // A link that can be left out doesn't have to wait for the other table, unless nothing stands in the way.
    const to = (l: Table["links"][number]) => tables.find((x) => x.name === l.table);
    const must = (l: Table["links"][number]) => !t.columns.find((c) => c.name === l.column)?.nullable;
    // A list of ids is put in when everything is there.
    const links = t.links.filter((l) => t.columns.find((c) => c.name === l.column)?.kind !== "oids");
    for (const l of [...links.filter(must), ...links.filter((x) => !must(x))]) {
      const other = to(l);
      if (other && other !== t) visit(other);
    }
    for (const c of t.columns) for (const other of eitherOf(t, c.name, tables)?.tables.values() ?? []) visit(other);
    out.push(t);
  };
  for (const t of tables) visit(t);
  return out;
}

function value(c: Column, given: unknown, t: Table, i: number, salt: string): unknown {
  const at = `${salt}/${t.name}/${c.name}/${i}`;
  const time = (): Date => {
    const d = new Date(typeof given === "string" || typeof given === "number" ? given : Number.NaN);
    return Number.isNaN(d.getTime()) ? new Date(Date.now() - (hash(at) % 90) * 86_400_000) : d;
  };
  switch (c.kind) {
    case "uuid":
      return uuid(at);
    case "int":
      return Math.round(Number(given)) || 0;
    case "number":
      return Number(given) || 0;
    case "bool":
      return typeof given === "boolean" ? given : false;
    case "time":
      return time().toISOString();
    case "stamp":
      return time().getTime();
    case "date":
      return time().toISOString().slice(0, 10);
    case "enum":
      return c.choices!.includes(String(given)) ? given : c.choices![i % c.choices!.length];
    case "oid":
      return uuid(at).replace(/-/g, "").slice(0, 24);
    case "oids":
      return [];
    case "json":
      return "{}";
    case "object":
      return given && typeof given === "object" ? given : {};
    case "list":
      // Where it is, on a map: whole numbers fit every kind of list.
      if (PLACE.test(c.name)) return [39 + (i % 5), -8 + (i % 5)];
      return Array.isArray(given) ? given.filter((x) => c.shape || typeof x === "string") : [];
    default: {
      const words = given === null || given === undefined ? "" : String(given);
      // Money kept as text: what it is about says nothing of how much.
      const text = /(?:^|_|[a-z](?=[A-Z]))(?:price|amount|total|cost|fee)$/i.test(c.name) && !/\d/.test(words) ? String(9 + (hash(at) % 190)) : words;
      // A picture that doesn't fit: a plain one that does.
      if (c.max && text.length > c.max && text.startsWith("data:image/"))
        return c.max < 160
          ? ""
          : `data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 1 1%22%3E%3Cpath fill=%22hsl(${hash(at) % 360} 45%25 70%25)%22 d=%22M0 0h1v1H0z%22/%3E%3C/svg%3E`;
      return c.max && text.length > c.max ? text.slice(0, c.max).trim() : text;
    }
  }
}

export interface Filled {
  tables: number;
  rows: number;
}

/** Learn the tables, so that sample data (and the AI that writes it) is about them too. Null when there is no stand-in database. */
export async function learnTables(root: string): Promise<number | null> {
  const db = await open(root);
  if (!db) return null;
  try {
    const tables = await db.tables();
    writeSampleTables(sampleDirOf(root), shapesOf(tables));
    return tables.length;
  } finally {
    db.close();
  }
}

/** How many rows the stand-in database has, or null when there is none. */
export async function rowsInDatabase(root: string): Promise<number | null> {
  const db = await open(root);
  if (!db) return null;
  try {
    let n = 0;
    for (const t of await db.tables()) n += await db.count(t);
    return n;
  } finally {
    db.close();
  }
}

/**
 * An address for each page that needs one (`/patients/:userId`), of things that are in the database: what a parameter is
 * of is told by its name, or by the word before it in the address. A page with a parameter nothing is known of gets none.
 */
export async function pageExamples(root: string, routes: readonly string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const db = standInNote(root)?.database ? await open(root) : null;
  if (!db) return out;
  try {
    const tables = await db.tables();
    const tableOf = (word: string) =>
      word &&
      (tables.find((t) => t.name.toLowerCase().replace(/_/g, "") === collectionOf(word)) ?? tables.find((t) => collectionOf(t.name) === collectionOf(word)));
    for (const route of routes.slice(0, 60)) {
      const parts = route.split("/");
      const said: string[] = [];
      for (const [i, part] of parts.entries()) {
        if (!part.startsWith(":")) {
          said.push(part);
          continue;
        }
        const [, word, by] = /^:(.*?)_?(id|slug|name|username|handle)?$/i.exec(part)!;
        const table =
          tableOf(word!) ||
          (/^(?:user|author|owner|profile|member)$/i.test(word!) && tables.find((t) => PERSON.test(t.name))) ||
          (!word && tableOf(parts[i - 1] ?? ""));
        const row = table ? await db.find(table) : undefined;
        const column = table && ((by && !/^id$/i.test(by) && table.columns.find((c) => c.name.toLowerCase() === by.toLowerCase())?.name) || table.key[0]);
        const value = row && column ? row[column] : undefined;
        if (value === undefined || value === null || typeof value === "object") break;
        said.push(encodeURIComponent(String(value)));
      }
      if (said.length === parts.length) out[route] = said.join("/");
    }
  } catch {
    // The page keeps asking for an address.
  } finally {
    db.close();
  }
  return out;
}

export async function emptyDatabase(root: string): Promise<void> {
  const db = await open(root);
  if (!db) return;
  try {
    await db.clear(await db.tables());
  } finally {
    db.close();
  }
}

/** A session of the first person, for a library that keeps them in the database. */
export async function withPeople<T>(root: string, use: (people: People | null) => Promise<T>): Promise<T> {
  const db = await open(root);
  if (!db) return use(null);
  try {
    const tables = await db.tables();
    const people = tables.find((t) => /^_?(?:\w+_)?users?$/i.test(t.name)) ?? tables.find((t) => PERSON.test(t.name));
    const person = async () => {
      const email = people?.columns.find((c) => /^email(?:_?address)?$/i.test(c.name));
      return people && ((email && (await db.find(people, email.name, SAMPLE_PERSON.email))) ?? (await db.find(people)));
    };
    const firstOrg = async () => {
      const t = tables.find((x) => /(?:^|_)organi[sz]ations?$/i.test(x.name));
      const mine = tables.find((x) => /(?:^|_)members?(?:ships?)?$/i.test(x.name));
      const link = mine?.links.find((l) => l.table === t?.name);
      const user = mine?.columns.find((c) => /^user_?id$/i.test(c.name));
      const who = await person();
      if (!t || !mine || !link || !user || !who) return null;
      return (await db.find(mine, user.name, who.id))?.[link.column] ?? null;
    };
    return await use({
      person,
      async addSession(token) {
        const t = tables.find((x) => /(?:^|_)sessions?$/i.test(x.name));
        const words = t?.columns.find((c) => /^(?:session_?)?token$/i.test(c.name));
        const owner = t?.columns.find((c) => /^user_?id$/i.test(c.name));
        const who = await person();
        if (!t || !words || !owner || !who) return false;
        const row: Record<string, unknown> = {};
        for (const c of t.columns) {
          if (c === words) row[c.name] = token;
          else if (c === owner) row[c.name] = who[t.links.find((l) => l.column === c.name)?.to ?? "id"];
          else if (/^active_?organi[sz]ation_?id$/i.test(c.name)) row[c.name] = await firstOrg();
          else if (/expire/i.test(c.name)) row[c.name] = value(c, Date.now() + 365 * 86_400_000, t, 0, "");
          else if (t.key.includes(c.name) && !(c.kind === "int" && c.hasDefault))
            row[c.name] = c.kind === "uuid" ? uuid(token) : c.kind === "int" ? 1 : token.slice(0, 32);
          else if (!c.nullable && !c.hasDefault && !c.made) row[c.name] = value(c, c.kind === "text" ? "" : Date.now(), t, 0, "");
        }
        return (await db.insert(t, row)) === null;
      },
    });
  } finally {
    db.close();
  }
}

/**
 * Fill every table from the project's sample data. What is there stays when `keep` (the person who has just signed up):
 * it is the first of its table, whom the rest belongs to. `password` is the one everyone has, as the app keeps it. Null when there is no stand-in database.
 */
export async function fillDatabase(root: string, keep = false, password: string | null = null): Promise<Filled | null> {
  const model = readSampleModel(sampleDirOf(root));
  const db = model && (await open(root));
  if (!model || !db) return null;
  try {
    const tables = inOrder(await db.tables());
    const sample = createSample(model);
    const ownIds = /^(?:firebase|appwrite)$/.test(standInNote(root)?.database ?? "");
    const clerk = !!standInNote(root)?.settings.some((n) => /CLERK/.test(n));
    if (!keep) await db.clear(tables);
    /** What each table's rows hold, for the links to them. */
    const kept = new Map<string, Array<Record<string, unknown>>>();
    let rows = 0;
    for (const t of tables) {
      const before: Array<Record<string, unknown>> = keep ? await db.rows(t) : [];
      kept.set(t.name, before);
      if (PLUMBING.test(t.name) && !(PERSON.test(t.name) && !tables.some((x) => x !== t && PERSON.test(x.name)))) continue;
      const records = sample.records(t.name);
      const salt = `${model.seed}`;
      const taken = t.unique.filter((u) => u.length === 1).map((u) => ({ column: u[0]!, had: new Set<string>() }));
      const count = records.length || 12;
      for (const u of taken) for (const r of before) u.had.add(String(r[u.column]));
      for (let i = before.length; i < Math.max(count, before.length); i++) {
        const given = records[i] ?? {};
        const row: Record<string, unknown> = {};
        let left = false;
        for (const c of t.columns) {
          if (c.made) continue;
          const link = t.links.find((l) => l.column === c.name);
          const isKey = t.key.length === 1 && t.key[0] === c.name;
          if (link && c.kind !== "oids") {
            const there = link.table === t.name ? [] : (kept.get(link.table) ?? []);
            // Who belongs to a team: each person once.
            const alone =
              ((MEMBERS.test(t.name) || PERSON.test(t.name)) && PERSON.test(link.table)) || isKey || t.unique.some((u) => u.length === 1 && u[0] === c.name);
            const pick = alone
              ? i
              : OWNER.test(link.table) && (i % 3 !== 2 || !PERSON.test(link.table))
                ? 0
                : (i * 7 + (hash(c.name) % 5)) % Math.max(1, there.length);
            const v = there[pick]?.[link.to];
            if (v !== undefined) row[c.name] = v;
            else if (!c.nullable) left = true;
            continue;
          }
          if (isKey) {
            if (ownIds && i === 0 && PERSON.test(t.name)) {
              row[c.name] = SAMPLE_PERSON.id;
              continue;
            }
            if (clerk && i === 0 && c.kind === "text" && PERSON.test(t.name)) {
              row[c.name] = CLERK_USER;
              continue;
            }
            row[c.name] =
              c.kind === "int"
                ? i + 1
                : c.kind === "oid"
                  ? value(c, null, t, i, salt)
                  : c.kind === "uuid"
                    ? uuid(`${salt}/${t.name}/${i}`)
                    : String(given[plain(c.name)] ?? `${t.name}-${i + 1}`);
            continue;
          }
          if (
            password &&
            c.kind === "text" &&
            (/^(?:hashed_?|encrypted_?)?password(?:_?hash|_?digest)?$/i.test(c.name) || (/^(?:password)s?$/i.test(t.name) && /^hash$/i.test(c.name)))
          ) {
            row[c.name] = password;
            continue;
          }
          const made = given[plain(c.name)];
          // Clerk's own id of a person, kept beside them or in place of a link to them.
          if (
            clerk &&
            c.kind === "text" &&
            (PERSON.test(t.name) ? /^(?:clerk_?(?:user_?)?|user_?|external_?)?id$/i : /^(?:clerk_?(?:user_?)?|user_?|owner_?|author_?)id$/i).test(c.name)
          ) {
            const first = PERSON.test(t.name) ? i === 0 : i % 3 !== 2;
            row[c.name] = first ? CLERK_USER : `${CLERK_USER}_${i + 1}`;
            continue;
          }
          if (
            /^(?:deleted|archived|banned|cancell?ed|revoked|disabled|suspended|expires?)_?(?:at|on|until)?$|ban_?(?:reason|expires)/i.test(c.name) &&
            c.nullable
          )
            continue;
          if ((c.kind === "json" || c.kind === "other") && (c.nullable || c.hasDefault)) continue;
          // An id of another service, or a secret: nothing to show, and a wrong one breaks things.
          if (/stripe|_?token$|secret|external_?id|provider_?id/i.test(c.name) && c.nullable) continue;
          // One of its own kind it is under: left out, it is a thing of its own.
          if (/^parent(?:_?\w*_?id)?$/i.test(c.name) && c.nullable) continue;
          if (made === undefined && c.hasDefault) continue;
          if (made === null && c.nullable) continue;
          row[c.name] = value(c, made === "sample" ? `sample-${i + 1}` : made, t, i, salt);
        }
        if (left) break;
        for (const c of t.columns) {
          const either = c.name in row && !t.links.some((l) => l.column === c.name) && eitherOf(t, c.name, tables);
          const there = either ? (kept.get(either.tables.get(String(row[either.by]))?.name ?? "") ?? []) : [];
          const id = there[(i * 7) % Math.max(1, there.length)];
          if (either && id) row[c.name] = id[either.tables.get(String(row[either.by]))!.key[0]!];
        }
        if (i === 0 && PERSON.test(t.name)) {
          const has = (re: RegExp) => t.columns.find((c) => c.kind === "text" && re.test(c.name))?.name;
          const [name, email, role] = [has(/^(?:full_?)?name$|^display_?name$/i), has(/^email(?:_?address)?$/i), t.columns.find((c) => /^role$/i.test(c.name))];
          if (name) row[name] = SAMPLE_PERSON.name;
          if (email) row[email] = SAMPLE_PERSON.email;
          const [first, last] = SAMPLE_PERSON.name.split(" ");
          for (const [re, word] of [
            [/^first_?name$/i, first],
            [/^last_?name$/i, last],
            [/^user_?name$|^handle$/i, SAMPLE_PERSON.email.split("@")[0]],
          ] as const) {
            const its = has(re);
            if (its) row[its] = word;
          }
          const top = role?.choices?.find((x) => /owner|admin/i.test(x));
          if (top) row[role!.name] = top;
          for (const c of t.columns) if (c.kind === "bool" && /verified|onboard|active/i.test(c.name)) row[c.name] = true;
        }
        for (const u of taken) {
          const v = row[u.column];
          if (typeof v !== "string") continue;
          if (u.had.has(v)) row[u.column] = v.includes("@") ? v.replace("@", `${i}@`) : `${v}-${i + 1}`;
          u.had.add(String(row[u.column]));
        }
        let wrong = await db.insert(t, row);
        if (wrong) {
          // Something the tables ask that a made-up value doesn't meet: only what can't be left out.
          const least = Object.fromEntries(
            Object.entries(row).filter(([k]) =>
              t.columns.some((c) => c.name === k && (!c.nullable || t.key.includes(k)) && (!c.hasDefault || t.key.includes(k))),
            ),
          );
          wrong = await db.insert(t, least);
          if (wrong) break;
        }
        kept.get(t.name)!.push(row);
        rows++;
      }
    }
    await db.settle(tables);
    return { tables: [...kept.values()].filter((r) => r.length).length, rows };
  } finally {
    db.close();
  }
}
