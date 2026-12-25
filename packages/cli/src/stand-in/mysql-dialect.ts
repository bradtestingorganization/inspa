/**
 * MySQL's way of saying things, said SQLite's way: what the stand-in MySQL (`mysql-server.ts`) does to a query before
 * SQLite runs it, and to the `CREATE TABLE`s of a project before its tables are made. As much of it as the libraries apps
 * use write (Prisma, Drizzle, Knex, Sequelize, TypeORM) and people write by hand; the functions SQLite lacks are given to it by the server.
 */

/** Literals and comments out of the way (`\ue001n\ue001`), so that what is left can be read as words. MySQL's strings become standard ones. */
function mask(sql: string): { text: string; back: (t: string) => string } {
  const kept: string[] = [];
  const text = sql.replace(/'(?:[^'\\]|\\[\s\S]|'')*'|"(?:[^"\\]|\\[\s\S]|"")*"|`[^`]*`|--[ \t][^\n]*|#[^\n]*|\/\*[\s\S]*?\*\//g, (m) => {
    if (m[0] === "`") return m;
    if (m[0] !== "'" && m[0] !== '"') return " ";
    const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", "0": "\0", b: "\b", Z: "\x1a", "%": "\\%", _: "\\_" };
    const inside = m
      .slice(1, -1)
      .replace(/\\([\s\S])|''|""/g, (x, c: string | undefined) => (c === undefined ? (x[0] === m[0] ? x[0]! : x) : (ESCAPES[c] ?? c)));
    kept.push(`'${inside.replace(/'/g, "''")}'`);
    return `\ue001${kept.length - 1}\ue001`;
  });
  return { text, back: (t) => t.replace(/\ue001(\d+)\ue001/g, (_, i: string) => kept[Number(i)]!) };
}

/** Where the bracket opened at `at` closes. */
function closing(text: string, at: number): number {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    if (text[i] === "`") i = text.indexOf("`", i + 1);
    else if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return i;
    if (i < 0) break;
  }
  return text.length;
}
/** Split at the commas that are in no bracket. */
function parts(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "(") i = closing(text, i);
    else if (text[i] === ",") {
      out.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  out.push(text.slice(from).trim());
  return out.filter(Boolean);
}
const bare = (name: string) => name.trim().replace(/^`|`$/g, "");
const TICKED = "(?:`[^`]*`|\\w+)";

/** Each statement of a text with several. */
export function split(sql: string): string[] {
  const { text, back } = mask(sql);
  return text
    .split(";")
    .map((s) => back(s).trim())
    .filter(Boolean);
}

/** `left join lateral (…) x on true`, which SQLite has not: where the one value it gives is used, the question itself. */
function withoutLateral(text: string): string {
  for (let n = 0; n < 40; n++) {
    const m = /\s(?:left|inner|cross)?\s*join\s+lateral\s*\(/i.exec(text);
    if (!m) return text;
    const open = m.index + m[0].length - 1;
    const end = closing(text, open);
    const rest = new RegExp(`^\\)\\s*(?:as\\s+)?(${TICKED})(?:\\s+on\\s+(?:true|1\\s*=\\s*1))?`, "i").exec(text.slice(end));
    if (!rest) return text;
    const name = bare(rest[1]!);
    const question = text.slice(open, end + 1);
    text = text.slice(0, m.index) + text.slice(end + rest[0].length);
    // Only outside it: inside, the same name can be something else's.
    text = text.replace(new RegExp(`(?:\`${name}\`|\\b${name}\\b)\\.${TICKED}`, "g"), () => question);
  }
  return text;
}

/** `values (default, ?)`: a column that is `default` in every row is left out; in some, it is empty. */
function withoutDefault(text: string): string {
  const head = /^\s*(?:insert|replace)\b[\s\S]*?\binto\s+(?:`[^`]*`|\w+)(?:\.(?:`[^`]*`|\w+))?\s*(\()/i.exec(text);
  if (!head) return text;
  const open = head[0].length - 1;
  const end = closing(text, open);
  const values = /^\)\s*values?\s*/i.exec(text.slice(end));
  if (!values) return text;
  const columns = parts(text.slice(open + 1, end));
  const rows: string[][] = [];
  let at = end + values[0].length;
  while (text[at] === "(") {
    const close = closing(text, at);
    rows.push(parts(text.slice(at + 1, close)));
    at = close + 1;
    const comma = /^\s*,\s*/.exec(text.slice(at));
    if (!comma) break;
    at += comma[0].length;
  }
  const given = (i: number) => rows.some((r) => !/^default$/i.test(r[i] ?? ""));
  const stay = columns.map((_, i) => given(i));
  const kept = <T>(list: T[]) => list.filter((_, i) => stay[i]);
  const tail = text.slice(at);
  if (!stay.some(Boolean)) return `${text.slice(0, open)} default values${tail}`;
  const row = (r: string[]) => `(${kept(r.map((v) => (/^default$/i.test(v) ? "null" : v))).join(", ")})`;
  return `${text.slice(0, open)}(${kept(columns).join(", ")}) values ${rows.map(row).join(", ")}${tail}`;
}

const CASTS: Array<[RegExp, string]> = [
  [/\bas\s+(?:un)?signed(?:\s+integer)?\s*\)/gi, "as integer)"],
  [/\bas\s+(?:n?char|binary|datetime|date|time|json)(?:\s*\(\d+\))?(?:\s+character\s+set\s+\w+)?\s*\)/gi, "as text)"],
  [/\bas\s+(?:decimal|double|float)(?:\s*\([\d\s,]+\))?\s*\)/gi, "as real)"],
];

/** One query (not a `CREATE TABLE`), for SQLite. `json` names the columns that hold JSON: put in more of it, they stay it. */
export function query(sql: string, json: readonly string[] = []): string {
  const masked = mask(sql);
  let t = masked.text;
  t = withoutDefault(withoutLateral(t));
  t = t
    .replace(/\s(?:for\s+(?:update|share)(?:\s+of\s+[\w`,\s]+)?(?:\s+(?:nowait|skip\s+locked))?|lock\s+in\s+share\s+mode)\s*$/i, "")
    .replace(/^(\s*insert)\s+ignore\b/i, "$1 or ignore")
    .replace(
      /\bon\s+duplicate\s+key\s+update\b([\s\S]*)$/i,
      (_, set: string) => `on conflict do update set${set.replace(/\bvalues\s*\(\s*(`[^`]*`|\w+)\s*\)/gi, "excluded.$1")}`,
    )
    .replace(/\b(?:use|force|ignore)\s+(?:index|key)\s*\([^)]*\)/gi, "")
    .replace(/\bfrom\s+dual\b/gi, "")
    .replace(/\bsql_calc_found_rows\b/gi, "")
    .replace(/\bcollate\s+utf8\w*/gi, "")
    .replace(/\b_utf8(?:mb4)?(?=\s*\ue001)/gi, "")
    .replace(/<=>/g, " is ")
    .replace(/&&/g, " and ")
    .replace(/\|\|/g, " or ")
    .replace(/\bdiv\b/gi, "/")
    .replace(/\brlike\b/gi, "regexp")
    .replace(/\bbinary\s+(?=[`?\ue001\w])/gi, "")
    .replace(/\blimit\s+18446744073709551615\b/gi, "limit -1")
    .replace(/\b(date_add|date_sub|adddate|subdate)\s*\(/gi, (_, f: string) => `${/add/i.test(f) ? "date_add" : "date_sub"}(`)
    .replace(/,\s*interval\s+(\([^()]*\)|[^\s()]+)\s+(\w+)\s*\)/gi, ", $1, '$2')")
    .replace(
      /(\w+\s*\([^()]*\)|(?:`[^`]*`\.)?`[^`]*`|\?|\ue001\d+\ue001)\s*([+-])\s*interval\s+(\([^()]*\)|[^\s()]+)\s+(\w+)/gi,
      (_, x: string, op: string, n: string, unit: string) => `${op === "+" ? "date_add" : "date_sub"}(${x}, ${n}, '${unit}')`,
    )
    .replace(/\b(?:now|current_timestamp|localtimestamp|localtime|sysdate)\s*\(\s*\d*\s*\)/gi, "now()")
    .replace(/\bif\s*\(/gi, "iif(")
    .replace(/\bjson_arrayagg\s*\(/gi, "json_group_array(")
    .replace(/\bjson_objectagg\s*\(/gi, "json_group_object(")
    .replace(/\b(left|right|replace_)\s*\((?!\s*select\b)/gi, (m, f: string, at: number, all: string) =>
      /\b(?:join)\s*$/i.test(all.slice(0, at)) ? m : `${f.toLowerCase()}_(`,
    )
    .replace(/\bmatch\s*\(([^)]*)\)\s*against\s*\(\s*([^\s)]+)[^)]*\)/gi, (_, cols: string, what: string) => `(${parts(cols)[0]!} like '%' || ${what} || '%')`)
    .replace(/\s+separator\s+(\ue001\d+\ue001)\s*\)/gi, ", $1)")
    .replace(/\bgroup_concat\s*\(\s*distinct\s+([^()]*?),\s*\ue001\d+\ue001\)/gi, "group_concat(distinct $1)");
  if (json.length && /\bjson_array\s*\(/i.test(t))
    t = t.replace(new RegExp(`(?<=[(,]\\s*)((?:\`[^\`]*\`\\.)?\`(?:${json.map((c) => c.replace(/\W/g, "\\$&")).join("|")})\`)(?=\\s*[,)])`, "g"), "json($1)");
  for (const [re, to] of CASTS) t = t.replace(re, to);
  if (/^\s*(?:update|delete)\b/i.test(t))
    t = t.replace(/(?:\s+order\s+by\s+[^()]*)?\s+limit\s+(?:\d+|\?)\s*$/i, (m) => (m.includes("?") ? " and ? is not null" : ""));
  return masked.back(t);
}

interface Table {
  name: string;
  columns: Array<{ name: string; type: string; rest: string; auto: boolean; choices?: string }>;
  key: string[];
  checks: string[];
  links: string[];
  indexes: string[];
}

const list = (text: string) => parts(text).map((c) => `\`${bare(c.replace(/\(\d+\)|\s+(?:asc|desc)\b/gi, ""))}\``);

/**
 * The tables a MySQL script makes, as statements for SQLite. Links added afterwards (`alter table … add constraint`) are
 * written with their table: SQLite can't add them. What is about how MySQL keeps a table is left out.
 */
export function tables(script: string): string[] {
  const masked = mask(script.replace(/-->\s*statement-breakpoint/g, ";"));
  const made = new Map<string, Table>();
  const other: string[] = [];
  const link = (text: string): string | null => {
    const m = new RegExp(`foreign\\s+key\\s*(?:${TICKED}\\s*)?\\(([^)]*)\\)\\s*references\\s+(?:${TICKED}\\.)?(${TICKED})\\s*\\(([^)]*)\\)`, "i").exec(text);
    return m && `foreign key (${list(m[1]!).join(", ")}) references \`${bare(m[2]!)}\` (${list(m[3]!).join(", ")})`;
  };
  const index = (t: Table, text: string): boolean => {
    const m = new RegExp(
      `^(?:add\\s+)?(?:constraint\\s+(?:${TICKED}\\s+)?)?(unique|fulltext|spatial)?\\s*(?:index|key)?\\s*(${TICKED})?\\s*(?:using\\s+\\w+\\s*)?(\\()`,
      "i",
    ).exec(text);
    if (!m || !/\b(?:index|key|unique)\b/i.test(text.slice(0, m[0].length))) return false;
    const cols = text.slice(m[0].length, closing(text, m[0].length - 1));
    if (/\(/.test(cols.replace(/\(\d+\)/g, ""))) return true; // over an expression: only there to be fast
    if (/unique/i.test(m[1] ?? ""))
      t.indexes.push(`create unique index if not exists \`${t.name}_${t.indexes.length}_unique\` on \`${t.name}\` (${list(cols).join(", ")})`);
    return true;
  };
  const column = (text: string): Table["columns"][number] | null => {
    const m = new RegExp(`^(${TICKED})\\s+(\\w+)\\s*`).exec(text);
    if (!m) return null;
    let type = m[2]!.toUpperCase();
    let rest = text.slice(m[0].length);
    let choices: string | undefined;
    if (rest[0] === "(") {
      const end = closing(rest, 0);
      const inside = rest.slice(1, end);
      rest = rest.slice(end + 1);
      if (type === "ENUM") choices = inside;
      else if (type !== "SET") type += `(${inside.replace(/\s/g, "")})`;
    }
    if (type === "SERIAL") [type, rest] = ["BIGINT", `${rest} auto_increment not null`];
    if (/^BOOL/.test(type)) type = "TINYINT(1)";
    const auto = /\bauto_increment\b/i.test(rest);
    const given = /\bdefault\s+(\(|[^\s,]+(?:\(\d*\))?)/i.exec(rest);
    let value = given?.[1] ?? "";
    if (given && value === "(") value = rest.slice(given.index + given[0].length - 1, closing(rest, given.index + given[0].length - 1) + 1);
    if (/now\s*\(|current_timestamp/i.test(value)) value = "current_timestamp";
    else if (/uuid\s*\(/i.test(value)) value = "(lower(hex(randomblob(16))))";
    else if (/\w+\s*\(/.test(value)) value = "";
    const own = link(`foreign key (${m[1]!}) ${/\breferences\b[\s\S]*/i.exec(rest)?.[0] ?? ""}`);
    return {
      name: bare(m[1]!),
      type,
      auto,
      ...(choices ? { choices } : {}),
      rest: [
        /\bnot\s+null\b/i.test(rest) || /\bprimary\s+key\b/i.test(rest) ? " not null" : "",
        value ? ` default ${value}` : "",
        /\bprimary\s+key\b/i.test(rest) ? " primary key" : /\bunique\b/i.test(rest) ? " unique" : "",
        /CHAR|TEXT|ENUM/.test(type) ? " collate nocase" : "",
        own ? `\ue002${own}` : "",
      ].join(""),
    };
  };
  for (const raw of masked.text.split(";")) {
    const s = raw.trim();
    const make = new RegExp(`^create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?(?:${TICKED}\\.)?(${TICKED})\\s*(\\()`, "i").exec(s);
    if (make) {
      const t: Table = { name: bare(make[1]!), columns: [], key: [], checks: [], links: [], indexes: [] };
      for (const p of parts(s.slice(make[0].length, closing(s, make[0].length - 1)))) {
        const key = new RegExp(`^(?:constraint\\s+(?:${TICKED}\\s+)?)?primary\\s+key\\s*(?:using\\s+\\w+\\s*)?\\(([^)]*)\\)`, "i").exec(p);
        const to = /^(?:constraint\b|foreign\s+key\b)/i.test(p) ? link(p) : null;
        if (key) t.key = list(key[1]!);
        else if (to) t.links.push(to);
        else if (/^(?:constraint\b[\s\S]*)?check\s*\(/i.test(p) || (/^(?:unique|index|key|fulltext|spatial|constraint)\b/i.test(p) && index(t, p))) continue;
        else {
          const c = column(p);
          if (!c) continue;
          const [rest = "", own] = c.rest.split("\ue002");
          if (own) t.links.push(own);
          if (/ primary key/.test(rest)) t.key = [`\`${c.name}\``];
          t.columns.push({ ...c, rest: rest.replace(" primary key", "") });
        }
      }
      if (t.columns.length) made.set(t.name.toLowerCase(), t);
      continue;
    }
    const about = new RegExp(`^alter\\s+table\\s+(?:${TICKED}\\.)?(${TICKED})\\s+([\\s\\S]*)$`, "i").exec(s);
    const t = about && made.get(bare(about[1]!).toLowerCase());
    if (t) {
      for (const p of parts(about[2]!)) {
        const to = link(p);
        const added = /^add\s+(?:column\s+)?(?!constraint|unique|index|key|primary|foreign|fulltext)([\s\S]*)$/i.exec(p)?.[1];
        const gone = new RegExp(`^drop\\s+column\\s+(${TICKED})`, "i").exec(p)?.[1];
        const now = new RegExp(`^(?:modify|change)\\s+(?:column\\s+)?([\\s\\S]*)$`, "i").exec(p)?.[1];
        const key = /^add\s+(?:constraint\s+\S+\s+)?primary\s+key\s*\(([^)]*)\)/i.exec(p)?.[1];
        if (to) t.links.push(to);
        else if (key) t.key = list(key);
        else if (gone) t.columns = t.columns.filter((c) => c.name !== bare(gone));
        else if (added || now) {
          const old = now && /^change/i.test(p) ? new RegExp(`^(${TICKED})\\s+`).exec(now)! : null;
          const c = column(old ? now!.slice(old[0].length) : (added ?? now)!);
          if (!c) continue;
          const [rest = "", own] = c.rest.split("\ue002");
          if (own) t.links.push(own);
          const i = t.columns.findIndex((x) => x.name === (old ? bare(old[1]!) : c.name));
          if (i >= 0) t.columns[i] = { ...c, rest: rest.replace(" primary key", "") };
          else t.columns.push({ ...c, rest: rest.replace(" primary key", "") });
        } else index(t, p);
      }
      continue;
    }
    const on = new RegExp(`^create\\s+unique\\s+index\\s+${TICKED}\\s+on\\s+(${TICKED})\\s*(\\([\\s\\S]*)$`, "i").exec(s);
    const its = on && made.get(bare(on[1]!).toLowerCase());
    if (its) index(its, `unique index ${on[2]!}`);
    const drop = new RegExp(`^drop\\s+table\\s+(?:if\\s+exists\\s+)?(${TICKED})`, "i").exec(s)?.[1];
    if (drop) made.delete(bare(drop).toLowerCase());
    if (/^(?:insert|replace|update)\b/i.test(s)) other.push(query(masked.back(s)));
  }
  const out = [...made.values()].flatMap((t) => {
    const only = t.columns.find((c) => c.auto && (!t.key.length || (t.key.length === 1 && t.key[0] === `\`${c.name}\``)));
    const lines = t.columns.map((c) => {
      const type = c === only ? "INTEGER primary key autoincrement" : c.type;
      const check = c.choices ? ` check (\`${c.name}\` in (${c.choices}))` : "";
      return `\`${c.name}\` ${type}${c === only ? "" : c.rest}${check}`;
    });
    if (t.key.length && !only) lines.push(`primary key (${t.key.join(", ")})`);
    // A link to a table this script doesn't make can't be kept.
    lines.push(...t.links.filter((l) => made.has((/references `([^`]*)`/.exec(l)?.[1] ?? "").toLowerCase())));
    return [`create table if not exists \`${t.name}\` (${lines.join(", ")})`, ...t.indexes];
  });
  return [...out, ...other].map(masked.back);
}
