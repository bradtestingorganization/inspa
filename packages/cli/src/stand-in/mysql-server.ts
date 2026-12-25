/**
 * The program that is the stand-in MySQL: it speaks MySQL's own language on the wire, so every driver can talk to it, and
 * keeps the tables in one SQLite file, which Inspa fills. It runs in a process of its own and ends with the one that
 * started it (its stdin closes).
 *
 * One session for everyone, as SQLite has one writer: a connection in a transaction keeps it until it is done, or has
 * said nothing for a while.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer as httpServer } from "node:http";
import { createServer, type Socket } from "node:net";
import { query, split, tables as tablesOf } from "./mysql-dialect.js";

type Value = null | number | bigint | string | Uint8Array;
interface Statement {
  all(...p: Value[]): Array<Record<string, Value>>;
  run(...p: Value[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  columns(): Array<{ name: string; type: string | null; table: string | null; column: string | null }>;
  setReadBigInts(on: boolean): void;
  setReturnArrays?(on: boolean): void;
}
interface Database {
  prepare(sql: string): Statement;
  exec(sql: string): void;
  function(name: string, options: { varargs?: boolean; deterministic?: boolean }, f: (...a: Value[]) => Value): void;
}

// ── What MySQL can do and SQLite can't ──

const two = (n: number, size = 2) => String(n).padStart(size, "0");
/** `2026-01-02 03:04:05[.678]`: how a time is kept, whoever gives it. */
const stamp = (d: Date): string =>
  `${two(d.getUTCFullYear(), 4)}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}${d.getUTCMilliseconds() ? `.${two(d.getUTCMilliseconds(), 3)}` : ""}`;
const time = (v: Value): Date | null => {
  if (v === null || v === undefined) return null;
  const d = new Date(/^\d{4}-\d\d-\d\d(?:[ T][\d:.]+)?$/.test(String(v)) ? `${String(v).replace(" ", "T")}${String(v).length > 10 ? "Z" : ""}` : String(v));
  return Number.isNaN(d.getTime()) ? null : d;
};
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
function formatted(v: Value, how: Value): Value {
  const d = time(v);
  if (!d || how === null) return null;
  const h = d.getUTCHours();
  const words: Record<string, string> = {
    Y: two(d.getUTCFullYear(), 4),
    y: two(d.getUTCFullYear() % 100),
    m: two(d.getUTCMonth() + 1),
    c: String(d.getUTCMonth() + 1),
    d: two(d.getUTCDate()),
    e: String(d.getUTCDate()),
    H: two(h),
    k: String(h),
    h: two(h % 12 || 12),
    I: two(h % 12 || 12),
    l: String(h % 12 || 12),
    i: two(d.getUTCMinutes()),
    s: two(d.getUTCSeconds()),
    S: two(d.getUTCSeconds()),
    p: h < 12 ? "AM" : "PM",
    M: MONTHS[d.getUTCMonth()]!,
    b: MONTHS[d.getUTCMonth()]!.slice(0, 3),
    W: DAYS[d.getUTCDay()]!,
    a: DAYS[d.getUTCDay()]!.slice(0, 3),
    w: String(d.getUTCDay()),
    T: stamp(d).slice(11, 19),
    f: `${two(d.getUTCMilliseconds(), 3)}000`,
  };
  return String(how).replace(/%(.)/g, (_, c: string) => words[c] ?? c);
}
function moved(v: Value, n: Value, unit: Value, sign: number): Value {
  const d = time(v);
  if (!d || n === null) return null;
  const by = Number(n) * sign;
  const u = String(unit).toLowerCase();
  if (u === "month" || u === "quarter" || u === "year") {
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + by * (u === "year" ? 12 : u === "quarter" ? 3 : 1));
    d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  } else
    d.setTime(
      d.getTime() +
        by * (({ week: 604_800_000, day: 86_400_000, hour: 3_600_000, minute: 60_000, second: 1000, microsecond: 0.001 } as Record<string, number>)[u] ?? 0),
    );
  return String(v).length === 10 && !/hour|minute|second/.test(u) ? stamp(d).slice(0, 10) : stamp(d);
}
const of = (get: (d: Date) => number) => (v: Value) => {
  const d = time(v);
  return d ? get(d) : null;
};
let lastId = 0;
const FUNCTIONS: Record<string, (...a: Value[]) => Value> = {
  now: () => stamp(new Date()).slice(0, 19),
  utc_timestamp: () => stamp(new Date()).slice(0, 19),
  curdate: () => stamp(new Date()).slice(0, 10),
  curtime: () => stamp(new Date()).slice(11, 19),
  unix_timestamp: (v = null) => Math.floor((v === null ? Date.now() : (time(v)?.getTime() ?? 0)) / 1000),
  from_unixtime: (v) => (v === null ? null : stamp(new Date(Number(v) * 1000))),
  date_format: formatted,
  date_add: (v, n, u = "day") => moved(v!, n!, u, 1),
  date_sub: (v, n, u = "day") => moved(v!, n!, u, -1),
  datediff: (a, b) => {
    const [x, y] = [time(a!), time(b!)];
    return x && y ? Math.floor(x.getTime() / 86_400_000) - Math.floor(y.getTime() / 86_400_000) : null;
  },
  year: of((d) => d.getUTCFullYear()),
  month: of((d) => d.getUTCMonth() + 1),
  quarter: of((d) => Math.floor(d.getUTCMonth() / 3) + 1),
  day: of((d) => d.getUTCDate()),
  dayofmonth: of((d) => d.getUTCDate()),
  dayofweek: of((d) => d.getUTCDay() + 1),
  weekday: of((d) => (d.getUTCDay() + 6) % 7),
  hour: of((d) => d.getUTCHours()),
  minute: of((d) => d.getUTCMinutes()),
  second: of((d) => d.getUTCSeconds()),
  monthname: (v) => formatted(v!, "%M"),
  dayname: (v) => formatted(v!, "%W"),
  concat: (...a) => (a.includes(null) ? null : a.map(String).join("")),
  concat_ws: (by, ...a) =>
    a
      .filter((x) => x !== null)
      .map(String)
      .join(String(by)),
  char_length: (v) => (v === null ? null : [...String(v)].length),
  left_: (v, n) => (v === null ? null : String(v).slice(0, Number(n))),
  right_: (v, n) => (v === null ? null : String(v).slice(-Number(n))),
  substring_index: (v, by, n) => {
    if (v === null) return null;
    const all = String(v).split(String(by));
    return (Number(n) < 0 ? all.slice(Number(n)) : all.slice(0, Number(n))).join(String(by));
  },
  regexp: (p, v) => (v === null || p === null ? null : Number(new RegExp(String(p), "i").test(String(v)))),
  json_unquote: (v) => {
    if (typeof v !== "string" || !v.startsWith('"')) return v!;
    try {
      return JSON.parse(v) as string;
    } catch {
      return v;
    }
  },
  json_contains: (v, x) => Number(v !== null && String(v).includes(String(x))),
  rand: () => Math.random(),
  uuid: () => randomUUID(),
  md5: (v) => (v === null ? null : createHash("md5").update(String(v)).digest("hex")),
  sha1: (v) => (v === null ? null : createHash("sha1").update(String(v)).digest("hex")),
  truncate: (v, n = 0) => (v === null ? null : Math.trunc(Number(v) * 10 ** Number(n)) / 10 ** Number(n)),
  field: (v, ...a) => a.findIndex((x) => String(x) === String(v)) + 1,
  version: () => VERSION,
  database: () => NAME,
  connection_id: () => 1,
  last_insert_id: (v = null) => v ?? lastId,
  found_rows: () => 0,
  uuid_to_bin: (v) => (v === null ? null : Buffer.from(String(v).replace(/-/g, ""), "hex")),
  bin_to_uuid: (v) =>
    v instanceof Uint8Array
      ? Buffer.from(v)
          .toString("hex")
          .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5")
      : v!,
};

// ── The language on the wire ──

const VERSION = "8.0.36";
/** What the database is called in its address, unless the app calls it something else. */
let NAME = "app";
const T = {
  decimal: 246,
  tiny: 1,
  short: 2,
  long: 3,
  float: 4,
  double: 5,
  timestamp: 7,
  longlong: 8,
  int24: 9,
  date: 10,
  time: 11,
  datetime: 12,
  year: 13,
  json: 245,
  blob: 252,
  varstring: 253,
  string: 254,
};
interface Column {
  name: string;
  table: string;
  type: number;
  size: number;
  scale: number;
  binary: boolean;
}
const uint = (n: number, size: number) => {
  const b = Buffer.alloc(size);
  b.writeUIntLE(n, 0, size);
  return b;
};
const lenc = (n: number) =>
  n < 251
    ? uint(n, 1)
    : n < 65_536
      ? Buffer.concat([Buffer.from([0xfc]), uint(n, 2)])
      : n < 16_777_216
        ? Buffer.concat([Buffer.from([0xfd]), uint(n, 3)])
        : Buffer.concat([Buffer.from([0xfe]), uint(n, 6), Buffer.alloc(2)]);
const text = (v: string | Uint8Array) => {
  const b = Buffer.from(v as string);
  return Buffer.concat([lenc(b.length), b]);
};

/** A result's column: what its table says it is, else what is in it. */
function described(c: ReturnType<Statement["columns"]>[number], first: Value | undefined, json: boolean): Column {
  const m = /^(\w+)(?:\((\d+)(?:,(\d+))?)?/.exec(c.type ?? "");
  const word = m?.[1]?.toUpperCase() ?? "";
  const known: Record<string, number> = {
    TINYINT: T.tiny,
    SMALLINT: T.short,
    MEDIUMINT: T.int24,
    INT: T.long,
    INTEGER: T.long,
    BIGINT: T.longlong,
    FLOAT: T.float,
    DOUBLE: T.double,
    REAL: T.double,
    DECIMAL: T.decimal,
    NUMERIC: T.decimal,
    DATE: T.date,
    DATETIME: T.datetime,
    TIMESTAMP: T.timestamp,
    TIME: T.time,
    YEAR: T.year,
    JSON: T.json,
    ENUM: T.string,
    CHAR: T.string,
  };
  const binary = /BLOB|BINARY/.test(word);
  const guess = () =>
    typeof first === "bigint"
      ? T.longlong
      : typeof first === "number"
        ? T.double
        : first instanceof Uint8Array
          ? T.blob
          : json && typeof first === "string" && /^[[{]/.test(first)
            ? T.json
            : T.varstring;
  let type = known[word] ?? (binary || /TEXT/.test(word) ? T.blob : word ? T.varstring : guess());
  if (type === T.long && typeof first === "bigint" && (first > 2_147_483_647n || first < -2_147_483_648n)) type = T.longlong;
  return { name: c.name, table: c.table ?? "", type, size: Number(m?.[2] ?? 0), scale: Number(m?.[3] ?? 0), binary: binary || first instanceof Uint8Array };
}
const definition = (c: Column): Buffer => {
  const number = c.type <= T.double || c.type === T.longlong || c.type === T.int24 || c.type === T.decimal || c.type === T.year;
  return Buffer.concat([
    text("def"),
    text(NAME),
    text(c.table),
    text(c.table),
    text(c.name),
    text(c.name),
    Buffer.from([0x0c]),
    uint(number || c.binary || c.type === T.datetime || c.type === T.date || c.type === T.timestamp ? 63 : 45, 2),
    uint(c.type === T.tiny ? c.size || 4 : number ? 20 : (c.size || 16_383) * 4, 4),
    uint(c.type, 1),
    uint(number || c.binary ? 0x80 : 0, 2),
    uint(c.type === T.decimal ? c.scale : c.type === T.double || c.type === T.float ? 31 : 0, 1),
    Buffer.alloc(2),
  ]);
};
const written = (v: Exclude<Value, null>, c: Column): string | Uint8Array => {
  if (v instanceof Uint8Array) return v;
  if (c.type === T.decimal) return Number(v).toFixed(c.scale);
  if (c.type === T.date) return String(v).slice(0, 10);
  if (c.type === T.datetime || c.type === T.timestamp) {
    const d = time(typeof v === "bigint" ? Number(v) : v);
    return d ? stamp(d) : String(v);
  }
  return String(v);
};
function binaryValue(v: Exclude<Value, null>, c: Column): Buffer {
  const b = Buffer.alloc(8);
  switch (c.type) {
    case T.tiny:
      return Buffer.from([Number(v) & 0xff]);
    case T.short:
    case T.year:
      b.writeInt16LE(Number(v));
      return b.subarray(0, 2);
    case T.long:
    case T.int24:
      b.writeInt32LE(Number(v) | 0);
      return b.subarray(0, 4);
    case T.longlong:
      b.writeBigInt64LE(BigInt.asIntN(64, typeof v === "bigint" ? v : BigInt(Math.trunc(Number(v)))));
      return b;
    case T.float:
      b.writeFloatLE(Number(v));
      return b.subarray(0, 4);
    case T.double:
      b.writeDoubleLE(Number(v));
      return b;
    case T.date:
    case T.datetime:
    case T.timestamp: {
      const d = time(typeof v === "bigint" ? Number(v) : v);
      if (!d) return Buffer.from([0]);
      const day = [...uint(d.getUTCFullYear(), 2), d.getUTCMonth() + 1, d.getUTCDate()];
      if (c.type === T.date) return Buffer.from([4, ...day]);
      return Buffer.from([11, ...day, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), ...uint(d.getUTCMilliseconds() * 1000, 4)]);
    }
    case T.time: {
      const [h = 0, m = 0, s = 0] = String(v).split(":").map(Number);
      return Buffer.from([8, 0, ...uint(Math.floor(h / 24), 4), h % 24, m, Math.floor(s)]);
    }
    default:
      return text(written(v, c));
  }
}

/** The values a client sent with a prepared query. */
function sent(b: Buffer, count: number, types: { list?: number[] }, long: Map<number, Buffer[]>): Value[] {
  let at = 10;
  if (!count) return [];
  const empty = b.subarray(at, (at += (count + 7) >> 3));
  if (b[at++] === 1) {
    types.list = Array.from({ length: count }, (_, i) => b.readUInt16LE(at + i * 2));
    at += count * 2;
  }
  const size = () => {
    const n = b[at++]!;
    if (n < 251) return n;
    const w = n === 0xfc ? 2 : n === 0xfd ? 3 : 8;
    const v = w === 8 ? Number(b.readBigUInt64LE(at)) : b.readUIntLE(at, w);
    at += w;
    return v;
  };
  return (types.list ?? []).map((t, i): Value => {
    const pieces = long.get(i);
    if (pieces) return Buffer.concat(pieces).toString();
    if (empty[i >> 3]! & (1 << (i & 7))) return null;
    const unsigned = t & 0x8000;
    const take = (n: number) => b.subarray(at, (at += n));
    switch (t & 0xff) {
      case T.tiny:
        return unsigned ? take(1).readUInt8() : take(1).readInt8();
      case T.short:
      case T.year:
        return unsigned ? take(2).readUInt16LE() : take(2).readInt16LE();
      case T.long:
      case T.int24:
        return unsigned ? take(4).readUInt32LE() : take(4).readInt32LE();
      case T.longlong:
        return BigInt.asIntN(64, take(8).readBigInt64LE());
      case T.float:
        return take(4).readFloatLE();
      case T.double: {
        const n = take(8).readDoubleLE();
        return Number.isSafeInteger(n) ? BigInt(n) : n;
      }
      case T.date:
      case T.datetime:
      case T.timestamp: {
        const d = take(b[at++]!);
        if (!d.length) return "0000-00-00";
        const ms = d.length > 7 ? d.readUInt32LE(7) / 1000 : 0;
        const made = stamp(new Date(Date.UTC(d.readUInt16LE(0), d[2]! - 1, d[3], d[4] ?? 0, d[5] ?? 0, d[6] ?? 0, ms)));
        return (t & 0xff) === T.date ? made.slice(0, 10) : made;
      }
      case T.time: {
        const d = take(b[at++]!);
        return d.length ? `${two(d.readUInt32LE(1) * 24 + d[5]!)}:${two(d[6]!)}:${two(d[7]!)}` : "00:00:00";
      }
      default: {
        const v = take(size());
        const s = v.toString();
        // Bytes that are no text stay bytes.
        return s.includes("\ufffd")
          ? new Uint8Array(v)
          : /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?Z?$/.test(s)
            ? stamp(time(s.replace(/Z$/, "").replace("T", " "))!)
            : s;
      }
    }
  });
}

// ── The server ──

type Result = { columns: Column[]; rows: Value[][] } | { changes: number; id: number };

async function main(): Promise<void> {
  const { file, state, key, usual } = JSON.parse(process.env.INSPA_STAND_IN!) as { file: string; state: string; key: string; usual?: boolean };
  const { DatabaseSync } = (await import("node:sqlite" as string)) as { DatabaseSync: new (f: string, o?: object) => Database };
  const db = new DatabaseSync(file, { timeout: 5000 });
  db.exec("pragma journal_mode = wal; attach ':memory:' as information_schema");
  db.exec(
    "create table information_schema.tables (table_catalog, table_schema, table_name, table_type, engine); create table information_schema.columns (table_schema, table_name, column_name, ordinal_position, column_default, is_nullable, data_type, column_type, column_key, extra)",
  );
  for (const [name, f] of Object.entries(FUNCTIONS))
    db.function(name, { varargs: true }, (...a) => f(...a.map((v) => (typeof v === "bigint" ? Number(v) : v))));

  /** What an app that asks MySQL about its tables is told. */
  const json: string[] = [];
  let known = -1;
  const learn = () => {
    // The tables may be made anew by Inspa while this runs.
    const now = Number(db.prepare("pragma main.schema_version").all()[0]!.schema_version);
    if (now === known) return;
    known = now;
    json.length = 0;
    db.exec("delete from information_schema.tables; delete from information_schema.columns");
    for (const { name } of db.prepare("select name from main.sqlite_master where type = 'table' and name not like 'sqlite_%'").all()) {
      db.prepare("insert into information_schema.tables values ('def', ?, ?, 'BASE TABLE', 'InnoDB')").run(NAME, name!);
      for (const c of db.prepare(`pragma main.table_info(\`${String(name)}\`)`).all()) {
        const type = String(c.type).toLowerCase();
        if (type === "json" && !json.includes(String(c.name))) json.push(String(c.name));
        db.prepare("insert into information_schema.columns values (?, ?, ?, ?, ?, ?, ?, ?, ?, '')").run(
          NAME,
          name!,
          c.name!,
          Number(c.cid) + 1,
          c.dflt_value!,
          c.notnull ? "NO" : "YES",
          type.replace(/\(.*/, ""),
          type,
          c.pk ? "PRI" : "",
        );
      }
    }
  };

  let owner: object | null = null;
  const row = (columns: string[], values: Value[][]): Result => ({
    columns: columns.map((name) => ({ name, table: "", type: T.varstring, size: 0, scale: 0, binary: false })),
    rows: values,
  });
  const VARS: Record<string, Value> = {
    max_allowed_packet: 67_108_864,
    wait_timeout: 28_800,
    socket: "",
    version: VERSION,
    version_comment: "stand-in",
    sql_mode: "",
    transaction_isolation: "READ-COMMITTED",
    tx_isolation: "READ-COMMITTED",
    lower_case_table_names: 0,
    autocommit: 1,
    time_zone: "+00:00",
    system_time_zone: "UTC",
    character_set_server: "utf8mb4",
    collation_server: "utf8mb4_unicode_ci",
  };

  /** The few things that aren't questions about the app's tables. */
  function special(sql: string, who: object): Result | null {
    const done: Result = { changes: 0, id: 0 };
    if (/^(?:set|use|lock|unlock|flush|analyze|optimize|alter\s+database|create\s+database|drop\s+database)\b/i.test(sql)) return done;
    if (/^(?:start\s+transaction|begin)\b/i.test(sql)) {
      if (!owner) {
        db.exec("begin immediate");
        owner = who;
      }
      return done;
    }
    if (/^(?:commit|rollback)\s*(?:work\s*)?$/i.test(sql)) {
      if (owner === who) {
        db.exec(sql);
        owner = null;
      }
      return done;
    }
    const vars = /^select\s+(@@[\s\S]*?)(?:\s+limit\s+\d+)?$/i.exec(sql)?.[1];
    if (vars) {
      const each = vars.split(",").map((v) => /@@(?:(?:global|session)\.)?(\w+)(?:\s+as\s+`?(\w+)`?)?/i.exec(v));
      return row(
        each.map((m) => m?.[2] ?? `@@${m?.[1] ?? ""}`),
        [each.map((m) => VARS[m?.[1]?.toLowerCase() ?? ""] ?? null)],
      );
    }
    const show = /^show\s+(?:full\s+|global\s+|session\s+)*(\w+)(?:\s+(?:from|in)\s+`?(\w+)`?)?/i.exec(sql);
    if (show) {
      learn();
      const what = show[1]!.toLowerCase();
      if (what === "tables")
        return row(
          [`Tables_in_${NAME}`],
          db
            .prepare("select table_name n from information_schema.tables")
            .all()
            .map((r) => [r.n!]),
        );
      if (what === "databases") return row(["Database"], [[NAME]]);
      if (what === "columns" || what === "fields")
        return row(
          ["Field", "Type", "Null", "Key", "Default", "Extra"],
          db
            .prepare(
              "select column_name a, column_type b, is_nullable c, column_key d, column_default e from information_schema.columns where table_name = ? order by ordinal_position",
            )
            .all(show[2] ?? "")
            .map((r) => [r.a!, r.b!, r.c!, r.d!, r.e!, ""]),
        );
      const like = /like\s+'([^']*)'/i.exec(sql)?.[1]?.toLowerCase();
      return row(
        ["Variable_name", "Value"],
        Object.entries(VARS)
          .filter(([k]) => what === "variables" && (!like || k === like))
          .map(([k, v]) => [k, v]),
      );
    }
    return null;
  }

  const ready = (sql: string): string => (learn(), query(sql.replace(new RegExp(`\`${NAME.replace(/\W/g, "\\$&")}\`\\.(?=\`)`, "g"), ""), json));
  function run(sql: string, params: Value[], who: object): Result {
    const one = sql.replace(/^(?:\s|\/\*[\s\S]*?\*\/|--[^\n]*\n)+/, "").replace(/[;\s]+$/, "");
    const other = special(one, who);
    if (other) return other;
    if (/^(?:create|alter|drop|truncate)\b/i.test(one)) {
      const t = /^truncate\s+(?:table\s+)?([`\w]+)/i.exec(one)?.[1];
      for (const s of t ? [`delete from ${t}`] : /^create\s+table/i.test(one) ? tablesOf(one) : [ready(one)]) db.exec(s);
      return { changes: 0, id: 0 };
    }
    const made = ready(one);
    const s = db.prepare(made);
    s.setReadBigInts(true);
    const about = s.columns();
    if (!about.length) {
      const r = s.run(...params);
      const changes = Number(r.changes);
      const insert = /^(?:insert|replace)\b/i.test(one);
      // MySQL tells the first of several.
      if (insert && changes) lastId = Number(r.lastInsertRowid) - changes + 1;
      return { changes, id: insert ? lastId : 0 };
    }
    // As lists: two columns of a join can have one name.
    s.setReturnArrays?.(true);
    const rows = s.all(...params) as unknown as Value[][];
    const lists = s.setReturnArrays ? rows : rows.map((r) => Object.values(r));
    const json = /\bjson_/i.test(made);
    return { columns: about.map((c, i) => described(c, lists.find((r) => r[i] !== null)?.[i], json)), rows: lists };
  }

  const waiting: Array<{ who: object; work: () => void }> = [];
  let used = 0;
  const go = () => {
    for (;;) {
      // A transaction that waits for another connection of the same app would wait forever.
      const i = owner && Date.now() - used < 1500 ? waiting.findIndex((w) => w.who === owner) : 0;
      const next = i >= 0 ? waiting.splice(i, 1)[0] : undefined;
      if (!next) break;
      next.work();
      if (next.who === owner) used = Date.now();
    }
    if (waiting.length) setTimeout(go, 250);
  };

  class Connection {
    private held: Buffer = Buffer.alloc(0);
    private seq = 0;
    private greeted = false;
    private statements = new Map<number, { sql: string; count: number; types: { list?: number[] }; long: Map<number, Buffer[]> }>();
    private ids = 0;
    private out: Buffer[] = [];
    constructor(private readonly socket: Socket) {
      const salt = randomBytes(20).map((b) => (b % 90) + 33);
      // Everything a client may ask for but a secure connection, and the newer way to end a list.
      const can = 0x00ff_f7ff & ~0x0800 & ~0x20;
      this.packet(
        Buffer.concat([
          Buffer.from([10]),
          Buffer.from(`${VERSION}\0`),
          uint(1, 4),
          salt.subarray(0, 8),
          Buffer.from([0]),
          uint(can & 0xffff, 2),
          Buffer.from([45]),
          uint(2, 2),
          uint(can >>> 16, 2),
          Buffer.from([21]),
          Buffer.alloc(10),
          salt.subarray(8),
          Buffer.from([0]),
          Buffer.from("mysql_native_password\0"),
        ]),
      );
      this.flush();
      socket.on("data", (d) => this.take(d));
      socket.on("error", () => undefined);
      socket.on("close", () => {
        for (let i = waiting.length; i--; ) if (waiting[i]!.who === this) waiting.splice(i, 1);
        if (owner === this) {
          db.exec("rollback");
          owner = null;
          go();
        }
      });
    }
    private packet(body: Buffer): void {
      let at = 0;
      do {
        const piece = body.subarray(at, at + 0xff_ffff);
        this.out.push(uint(piece.length, 3), Buffer.from([this.seq++ & 0xff]), piece);
        at += 0xff_ffff;
      } while (at <= body.length);
    }
    private flush(): void {
      if (this.out.length) this.socket.write(Buffer.concat(this.out.splice(0)));
    }
    private status = (more = false) => uint((owner === this ? 1 : 0) | 2 | (more ? 8 : 0), 2);
    private ok(changes = 0, id = 0, more = false): void {
      this.packet(Buffer.concat([Buffer.from([0]), lenc(changes), lenc(Math.max(0, id)), this.status(more), Buffer.alloc(2)]));
    }
    private eof(more = false): void {
      this.packet(Buffer.concat([Buffer.from([0xfe]), Buffer.alloc(2), this.status(more)]));
    }
    private wrong(e: unknown): void {
      const said = e instanceof Error ? e.message : String(e);
      const twice = /UNIQUE constraint failed: (.*)/.exec(said)?.[1];
      const [code, state, words] = twice
        ? [1062, "23000", `Duplicate entry '' for key '${twice.split(",")[0]!.trim()}'`]
        : /no such table: (?:main\.)?(.*)/.test(said)
          ? [1146, "42S02", `Table '${NAME}.${/no such table: (?:main\.)?(.*)/.exec(said)![1]!}' doesn't exist`]
          : /FOREIGN KEY/.test(said)
            ? [1452, "23000", "Cannot add or update a child row: a foreign key constraint fails"]
            : [1064, "42000", said];
      this.packet(Buffer.concat([Buffer.from([0xff]), uint(code as number, 2), Buffer.from(`#${state}${words}`)]));
    }
    private answer(r: Result, binary: boolean, more: boolean): void {
      if (!("rows" in r)) return this.ok(r.changes, r.id, more);
      this.packet(lenc(r.columns.length));
      for (const c of r.columns) this.packet(definition(c));
      this.eof(more);
      for (const values of r.rows) {
        if (!binary) this.packet(Buffer.concat(values.map((v, i) => (v === null ? Buffer.from([0xfb]) : text(written(v, r.columns[i]!))))));
        else {
          const empty = Buffer.alloc((values.length + 9) >> 3);
          values.forEach((v, i) => v === null && (empty[(i + 2) >> 3]! |= 1 << ((i + 2) & 7)));
          this.packet(Buffer.concat([Buffer.from([0]), empty, ...values.flatMap((v, i) => (v === null ? [] : [binaryValue(v, r.columns[i]!)]))]));
        }
      }
      this.eof(more);
    }
    private take(d: Buffer): void {
      this.held = this.held.length ? Buffer.concat([this.held, d]) : d;
      while (this.held.length >= 4) {
        let size = this.held.readUIntLE(0, 3);
        let whole = 4 + size;
        const pieces: Array<[number, number]> = [[4, whole]];
        while (size === 0xff_ffff) {
          if (this.held.length < whole + 4) return;
          size = this.held.readUIntLE(whole, 3);
          pieces.push([whole + 4, whole + 4 + size]);
          whole += 4 + size;
        }
        if (this.held.length < whole) return;
        const seq = this.held[3]!;
        const body = Buffer.concat(pieces.map(([a, b]) => this.held.subarray(a, b)));
        this.held = this.held.subarray(whole);
        waiting.push({ who: this, work: () => this.command(body, seq) });
      }
      go();
    }
    private command(b: Buffer, seq: number): void {
      this.seq = seq + 1;
      if (!this.greeted) {
        this.greeted = true;
        // The name, what it was sent of the password, then the database, when it says it names one.
        const name = b.indexOf(0, 32) + 1;
        const at = name + 1 + (b[name] ?? 0);
        if (b.readUInt16LE(0) & 8 && at < b.length) NAME = b.subarray(at, b.indexOf(0, at) < 0 ? b.length : b.indexOf(0, at)).toString() || NAME;
        this.ok();
        return this.flush();
      }
      try {
        switch (b[0]) {
          case 1:
            return void this.socket.end();
          case 2:
            NAME = b.subarray(1).toString() || NAME;
            this.ok();
            break;
          case 3: {
            const all = split(b.subarray(1).toString());
            all.forEach((sql, i) => this.answer(run(sql, [], this), false, i < all.length - 1));
            if (!all.length) this.ok();
            break;
          }
          case 0x16: {
            const sql = b.subarray(1).toString();
            const id = ++this.ids;
            // Counted where they are no part of a text.
            const count = [...sql.replace(/'(?:[^'\\]|\\[\s\S]|'')*'|"(?:[^"\\]|\\[\s\S]|"")*"|`[^`]*`|\/\*[\s\S]*?\*\/|--[ \t][^\n]*/g, "").matchAll(/\?/g)]
              .length;
            let columns: Column[] = [];
            if (/^\s*(?:select|with|\()/i.test(sql))
              try {
                columns = db
                  .prepare(ready(sql.replace(/[;\s]+$/, "")))
                  .columns()
                  .map((c) => described(c, undefined, false));
              } catch (e) {
                if (!/^\s*select\s+@@/i.test(sql)) throw e;
              }
            this.statements.set(id, { sql, count, types: {}, long: new Map() });
            this.packet(Buffer.concat([Buffer.from([0]), uint(id, 4), uint(columns.length, 2), uint(count, 2), Buffer.alloc(3)]));
            const any: Column = { name: "?", table: "", type: T.varstring, size: 0, scale: 0, binary: false };
            for (let i = 0; i < count; i++) this.packet(definition(any));
            if (count) this.eof();
            for (const c of columns) this.packet(definition(c));
            if (columns.length) this.eof();
            break;
          }
          case 0x17: {
            const s = this.statements.get(b.readUInt32LE(1));
            if (!s) throw new Error("Unknown prepared statement");
            this.answer(run(s.sql, sent(b, s.count, s.types, s.long), this), true, false);
            s.long.clear();
            break;
          }
          case 0x18: {
            const s = this.statements.get(b.readUInt32LE(1));
            const i = b.readUInt16LE(5);
            s?.long.set(i, [...(s.long.get(i) ?? []), b.subarray(7)]);
            return;
          }
          case 0x19:
            this.statements.delete(b.readUInt32LE(1));
            return;
          default:
            this.ok(); // ping, a database, a reset
        }
      } catch (e) {
        if (process.env.INSPA_STAND_IN_LOG)
          process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n  ${b.subarray(1).toString().slice(0, 1500)}\n`);
        this.wrong(e);
      }
      this.flush();
    }
  }

  /** PlanetScale's driver, which asks over the web (`register-sample` brings it here): its own way of saying an answer. */
  const sessions = new Map<string, object>();
  const web = httpServer((req, res) => {
    let said = "";
    req
      .on("data", (d) => (said += d))
      .on("end", () => {
        if (req.headers["x-stand-in"] !== key) return void res.writeHead(403).end();
        const { query: sql, session } = JSON.parse(said) as { query?: string; session?: { id: string } | null };
        const id = session?.id ?? randomUUID();
        const who = sessions.get(id) ?? {};
        sessions.set(id, who);
        if (sessions.size > 500) sessions.delete(sessions.keys().next().value!);
        const names: Record<number, string> = {
          [T.tiny]: "INT8",
          [T.short]: "INT16",
          [T.int24]: "INT24",
          [T.long]: "INT32",
          [T.longlong]: "INT64",
          [T.float]: "FLOAT32",
          [T.double]: "FLOAT64",
          [T.decimal]: "DECIMAL",
          [T.date]: "DATE",
          [T.datetime]: "DATETIME",
          [T.timestamp]: "TIMESTAMP",
          [T.time]: "TIME",
          [T.json]: "JSON",
          [T.blob]: "TEXT",
          [T.string]: "CHAR",
        };
        const work = () => {
          let out: object;
          try {
            const r = sql ? run(sql, [], who) : { changes: 0, id: 0 };
            out = {
              result:
                "rows" in r
                  ? {
                      fields: r.columns.map((c) => ({
                        name: c.name,
                        type: c.binary ? "BLOB" : (names[c.type] ?? "VARCHAR"),
                        table: c.table,
                        columnLength: c.size,
                        charset: c.binary ? 63 : 255,
                      })),
                      rows: r.rows.map((values) => {
                        const cells = values.map((v, i) => (v === null ? null : Buffer.from(written(v, r.columns[i]!) as string)));
                        return {
                          lengths: cells.map((c) => String(c ? c.length : -1)),
                          values: Buffer.concat(cells.filter((c) => c !== null)).toString("base64"),
                        };
                      }),
                    }
                  : { rowsAffected: String(r.changes), insertId: String(r.id) },
            };
          } catch (e) {
            out = { error: { code: "UNKNOWN", message: (e as Error).message } };
          }
          res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ session: { id }, timing: 0, ...out }));
        };
        waiting.push({ who, work });
        go();
      });
  });
  await new Promise<void>((done) => web.listen(0, "127.0.0.1", done));

  const listen = (port: number) =>
    new Promise<number | null>((done) => {
      const s = createServer((c) => void new Connection(c));
      s.once("error", () => done(null)).listen(port, "127.0.0.1", () => done((s.address() as { port: number }).port));
    });
  let had = 0;
  try {
    had = (JSON.parse(readFileSync(state, "utf8")) as { port: number }).port;
  } catch {
    // The first time.
  }
  // An app whose address is written in its code gets MySQL's usual port; else the one it had, as a running app keeps its address.
  const port = (usual ? await listen(3306) : null) ?? (had ? await listen(had) : null) ?? (await listen(0))!;
  writeFileSync(state, JSON.stringify({ pid: process.pid, port, http: (web.address() as { port: number }).port, key }), { mode: 0o600 });
  process.stdout.write("ready\n");
  process.stdin
    .resume()
    .once("end", () => process.exit(0))
    .once("close", () => process.exit(0));
}

void main();
