/**
 * Rows for the stand-in database, from sample data. The tables say what there is (their columns, kinds and links); the
 * same made-up records the app's requests are answered with go in them, so a customer in a list is the one on its page.
 *
 * Whatever belongs to someone belongs mostly to the first person, who is the one signed in: their pages have something
 * to show.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { createSample, readSampleModel, SAMPLE_PERSON, type SampleShape, sampleDirOf, writeSampleTables } from "@inspa/data/node";
import { askDatabase } from "./database.js";
import type { People } from "./sign-in.js";
import { standInDirOf, standInNote } from "./index.js";

type Shape = SampleShape["shape"];
interface Column {
  name: string;
  /** `int`, `number`, `text`, `bool`, `time`, `date`, `uuid`, `json`, `enum`, `list`, `other`. */
  kind: string;
  choices?: string[];
  nullable: boolean;
  hasDefault: boolean;
  /** The database makes it: `generated always`. */
  made: boolean;
  max?: number;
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
  one(sql: string): Promise<Record<string, unknown> | undefined>;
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
    one: async (sql) => (await ask(sql)).rows[0],
    close: () => {},
  };
}

/** What is used of `node:sqlite` (Node 22.5 and later). */
interface Sqlite {
  prepare(sql: string): { all(...p: unknown[]): Array<Record<string, unknown>>; run(...p: unknown[]): unknown };
  exec(sql: string): void;
  close(): void;
}
async function sqlite(file: string): Promise<Database> {
  const { DatabaseSync } = (await import("node:sqlite" as string)) as { DatabaseSync: new (f: string) => Sqlite };
  const db = new DatabaseSync(file);
  const all = (sql: string) => db.prepare(sql).all();
  return {
    tables: () =>
      Promise.resolve(
        all("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'")
          .map((r) => r.name as string)
          .filter((n) => !OURS.test(n))
          .map((name): Table => {
            const cols = all(`pragma table_info(${quoted(name)})`);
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
                const kind = /date|time/.test(type)
                  ? "time"
                  : /bool/.test(type)
                    ? "bool"
                    : /int/.test(type)
                      ? /_?at$|date/i.test(n)
                        ? "stamp"
                        : "int"
                      : /real|dec|num|floa|doub/.test(type)
                        ? "number"
                        : /blob/.test(type)
                          ? "other"
                          : /json/.test(type)
                            ? "json"
                            : "text";
                return { name: n, kind, nullable: Number(c.notnull) === 0, hasDefault: c.dflt_value !== null, made: false };
              }),
            };
          }),
      ),
    insert(t, row) {
      try {
        const names = Object.keys(row);
        db.prepare(`insert or ignore into ${quoted(t.name)} (${names.map(quoted).join(", ")}) values (${names.map(() => "?").join(", ")})`).run(
          ...Object.values(row).map((v) => (typeof v === "boolean" ? Number(v) : v instanceof Date ? v.getTime() : v === undefined ? null : v)),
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
    one: (sql) => Promise.resolve(all(sql)[0]),
    close: () => db.close(),
  };
}

async function open(root: string): Promise<Database | null> {
  const engine = standInNote(root)?.database;
  const dir = standInDirOf(root);
  try {
    if (engine === "postgres") return (await askDatabase(dir, "select 1")) ? postgres(dir) : null;
    const file = path.join(dir, "app.db");
    return engine === "sqlite" && existsSync(file) ? await sqlite(file) : null;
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
              .map((c) => [c.name, c.choices ? { type: "enum", values: c.choices } : (SHAPES[c.kind] ?? { type: "string" })] as [string, Shape]),
          ),
          required: t.columns.filter((c) => !c.nullable).map((c) => c.name),
        },
      } as Shape,
    }));
/** Tables sign-in keeps its own things in. */
const PLUMBING =
  /^(?:_?(?:user_?)?(?:sessions?|accounts?|verifications?|verification_?tokens?|authenticators?|password_?resets?\w*|refresh_?tokens?|passkeys?|two_?factors?|jwks|rate_?limits?))$/i;
const PERSON = /^(?:_?(?:app_?)?users?|profiles?|members|accounts?)$/i;
const OWNER = /^(?:_?users?|profiles?|teams?|organi[sz]ations?|orgs?|workspaces?|tenants?|stores?|projects?|websites?|sites?|companies|company|spaces?)$/i;

const MEMBERS =
  /(?:^|_)(?:members?(?:ships?)?|participants?|collaborators?)$|(?:users?_?(?:to|on)?_?(?:teams?|org\w*|projects?|workspaces?))|(?:teams?|org\w*|projects?|workspaces?)_?users?$/i;

const hash = (t: string): number => createHash("sha1").update(t).digest().readUInt32BE(0);
const uuid = (t: string): string => {
  const h = createHash("sha1").update(t).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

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
    for (const l of [...t.links.filter(must), ...t.links.filter((x) => !must(x))]) {
      const other = to(l);
      if (other && other !== t) visit(other);
    }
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
    case "json":
      return "{}";
    case "list":
      return Array.isArray(given) ? given.filter((x) => typeof x === "string") : [];
    default: {
      const text = given === null || given === undefined ? "" : String(given);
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
    const person = async () =>
      people &&
      db.one(
        `select * from ${full(people)}${people.key[0] ? ` order by ${quoted(people.key[0])} = ${literal((await firstOf(people)) ?? "")} desc` : ""} limit 1`,
      );
    const firstOf = async (t: Table) => {
      const email = t.columns.find((c) => /^email(?:_?address)?$/i.test(c.name));
      return email
        ? ((await db.one(`select ${quoted(t.key[0]!)} k from ${full(t)} where ${quoted(email.name)} = ${literal(SAMPLE_PERSON.email)}`))?.k as
            | string
            | number
            | undefined)
        : undefined;
    };
    const firstOrg = async () => {
      const t = tables.find((x) => /(?:^|_)organi[sz]ations?$/i.test(x.name));
      const mine = tables.find((x) => /(?:^|_)members?(?:ships?)?$/i.test(x.name));
      const link = mine?.links.find((l) => l.table === t?.name);
      const user = mine?.columns.find((c) => /^user_?id$/i.test(c.name));
      const who = await person();
      if (!t || !mine || !link || !user || !who) return null;
      return (await db.one(`select ${quoted(link.column)} o from ${full(mine)} where ${quoted(user.name)} = ${literal(who.id as string)} limit 1`))?.o ?? null;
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
const literal = (v: string | number): string => `'${String(v).replace(/'/g, "''")}'`;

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
          if (link) {
            const there = link.table === t.name ? [] : (kept.get(link.table) ?? []);
            // Who belongs to a team: each person once.
            const alone = (MEMBERS.test(t.name) && PERSON.test(link.table)) || isKey || t.unique.some((u) => u.length === 1 && u[0] === c.name);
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
            row[c.name] = c.kind === "int" ? i + 1 : c.kind === "uuid" ? uuid(`${salt}/${t.name}/${i}`) : String(given[c.name] ?? `${t.name}-${i + 1}`);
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
          const made = given[c.name];
          if (
            /^(?:deleted|archived|banned|cancell?ed|revoked|disabled|suspended|expires?)_?(?:at|on|until)?$|ban_?(?:reason|expires)/i.test(c.name) &&
            c.nullable
          )
            continue;
          if ((c.kind === "json" || c.kind === "other") && (c.nullable || c.hasDefault)) continue;
          // An id of another service, or a secret: nothing to show, and a wrong one breaks things.
          if (/stripe|_?token$|secret|external_?id|provider_?id/i.test(c.name) && c.nullable) continue;
          if (made === undefined && c.hasDefault) continue;
          if (made === null && c.nullable) continue;
          row[c.name] = value(c, made, t, i, salt);
        }
        if (left) break;
        if (i === 0 && PERSON.test(t.name)) {
          const has = (re: RegExp) => t.columns.find((c) => c.kind === "text" && re.test(c.name))?.name;
          const [name, email, role] = [has(/^(?:full_?)?name$|^display_?name$/i), has(/^email(?:_?address)?$/i), t.columns.find((c) => /^role$/i.test(c.name))];
          if (name) row[name] = SAMPLE_PERSON.name;
          if (email) row[email] = SAMPLE_PERSON.email;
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
