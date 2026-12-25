/**
 * Supabase: a database behind an address. Its tables are read from what its tool writes into the project (the
 * `Database` type) or from its migrations, and a page's query says itself which of them it joins, what a row must be
 * like and how many it wants (`/rest/v1/orders?select=*,customer:users(name)&status=eq.open&limit=5`).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Shape } from "../shape.js";
import type { SampleShape } from "./engine.js";

type Obj = Record<string, unknown>;

const KINDS: Record<string, Shape> = { string: { type: "string" }, number: { type: "number" }, boolean: { type: "boolean" } };
const table = (name: string, props: Record<string, Shape>, optional: ReadonlySet<string>): SampleShape => ({
  key: `GET database.${name}`,
  type: name,
  shape: { type: "array", items: { type: "object", props, required: Object.keys(props).filter((k) => !optional.has(k)) } } as Shape,
});

/** The tables of the generated `Database` type. */
export function tablesOfTypes(code: string): SampleShape[] {
  const enums = new Map<string, string[]>();
  for (const block of code.matchAll(/\bEnums:\s*\{([\s\S]*?)\n\s*\}/g))
    for (const m of block[1]!.matchAll(/(\w+):\s*((?:\|?\s*["'][^"']+["']\s*)+)/g))
      enums.set(
        m[1]!,
        [...m[2]!.matchAll(/["']([^"']+)["']/g)].map((x) => x[1]!),
      );
  const out: SampleShape[] = [];
  for (const m of code.matchAll(/(\w+|"[\w ]+")\s*:\s*\{\s*Row:\s*\{([\s\S]*?)\n\s*\}/g)) {
    const props: Record<string, Shape> = {};
    const optional = new Set<string>();
    for (const f of m[2]!.matchAll(/^\s*["']?(\w+)["']?\??:\s*([^\n]+?);?\s*$/gm)) {
      const [, name = "", text = ""] = f;
      if (/\|\s*null/.test(text)) optional.add(name);
      const type = text.replace(/\s*\|\s*null/, "").trim();
      const choices = enums.get(/\["Enums"\]\["(\w+)"\]/.exec(type)?.[1] ?? "");
      props[name] = choices
        ? { type: "enum", values: choices }
        : /^string\[\]/.test(type)
          ? { type: "array", items: { type: "string" } }
          : (KINDS[type] ?? { type: "any" });
      if (props[name]!.type === "any") delete props[name];
    }
    if (Object.keys(props).length) out.push(table(m[1]!.replace(/"/g, ""), props, optional));
  }
  return out;
}

/** The tables of a project's migrations. */
export function tablesOfSql(sql: string): SampleShape[] {
  const text = sql.replace(/--[^\n]*/g, "");
  const enums = new Map<string, string[]>();
  for (const m of text.matchAll(/create\s+type\s+(?:"?\w+"?\.)?"?(\w+)"?\s+as\s+enum\s*\(([^)]*)\)/gi))
    enums.set(
      m[1]!.toLowerCase(),
      [...m[2]!.matchAll(/'([^']+)'/g)].map((x) => x[1]!),
    );
  const out = new Map<string, SampleShape>();
  for (const m of text.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:"?(\w+)"?\.)?"?(\w+)"?\s*\(/gi)) {
    if (m[1] && !/^public$/i.test(m[1])) continue;
    let depth = 1;
    let at = m.index + m[0].length;
    const from = at;
    const parts: string[] = [];
    let start = from;
    for (; at < text.length && depth > 0; at++) {
      const ch = text[at];
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      if ((ch === "," && depth === 1) || depth === 0) {
        parts.push(text.slice(start, at).trim());
        start = at + 1;
      }
    }
    const props: Record<string, Shape> = {};
    const optional = new Set<string>();
    for (const p of parts) {
      const c = /^"?(\w+)"?\s+(?:"?public"?\.)?"?([a-z_][\w ]*)/i.exec(p);
      if (!c || /^(?:constraint|primary|foreign|unique|check|exclude|like)$/i.test(c[1]!)) continue;
      const type = c[2]!.toLowerCase();
      const choices = enums.get(type.split(/\s/)[0]!);
      if (/^json|^bytea|^vector|^tsvector/.test(type)) continue;
      props[c[1]!] = choices
        ? { type: "enum", values: choices }
        : /\[\]/.test(p)
          ? { type: "array", items: { type: "string" } }
          : /^(?:big|small)?(?:int|serial)|^(?:numeric|decimal|real|double|float|money)/.test(type)
            ? { type: "number" }
            : /^bool/.test(type)
              ? { type: "boolean" }
              : { type: "string" };
      if (!/not\s+null|primary\s+key/i.test(p)) optional.add(c[1]!);
    }
    if (Object.keys(props).length) out.set(m[2]!, table(m[2]!, props, optional));
  }
  const columns = (name: string) =>
    ((out.get(name)?.shape as { items?: { props?: Record<string, Shape> } } | undefined)?.items?.props ?? {}) as Record<string, Shape>;
  // A view is asked like a table. Its columns: those of the tables it takes whole, and the names it gives.
  for (const m of text.matchAll(
    /create\s+(?:or\s+replace\s+)?view\s+(?:"?(\w+)"?\.)?"?(\w+)"?\s*(?:with\s*\([^)]*\)\s*)?as\s*\(?\s*(?:with\b[\s\S]*?\)\s*)?select\s+([\s\S]*?);/gi,
  )) {
    if (m[1] && !/^public$/i.test(m[1])) continue;
    const props: Record<string, Shape> = {};
    let depth = 0;
    let word = "";
    const end = () => {
      const c = word.trim();
      word = "";
      const whole = /^(?:"?(\w+)"?\s*\.\s*)?\*$/.exec(c);
      if (whole) {
        const from = whole[1]
          ? new RegExp(`(?:from|join)\\s+\\(*\\s*(?:"?\\w+"?\\.)?"?(\\w+)"?\\s+(?:as\\s+)?"?${whole[1]}"?\\b`, "i").exec(m[3]!)?.[1]
          : /from\s+\(*\s*(?:"?\w+"?\.)?"?(\w+)/i.exec(m[3]!)?.[1];
        Object.assign(props, columns(from ?? whole[1] ?? ""));
        return;
      }
      const name = /\bas\s+"?(\w+)"?$/i.exec(c)?.[1] ?? /(?:^|\.)"?(\w+)"?$/.exec(c)?.[1];
      if (name)
        props[name] = Object.assign({}, ...[...out.keys()].map(columns))[name] ?? (/^count\(|\bcount\(/i.test(c) ? { type: "number" } : { type: "any" });
    };
    for (const part of m[3]!.split(/([(),]|\bfrom\b)/i)) {
      if (part === "(") depth++;
      if (part === ")") depth--;
      if (depth === 0 && part === ",") end();
      else if (depth === 0 && /^from$/i.test(part)) break;
      else word += part;
    }
    end();
    if (Object.keys(props).length) out.set(m[2]!, table(m[2]!, props, new Set()));
  }
  return [...out.values()];
}

const read = (file: string): string => {
  const b = readFileSync(file);
  // Their tool's output piped to a file on Windows is UTF-16.
  return b[0] === 0xff && b[1] === 0xfe ? b.toString("utf16le") : b[1] === 0 ? b.toString("utf16le") : b.toString("utf8");
};

/** The tables of the project's Supabase database, or none for a project without one. */
export function supabaseTables(root: string): SampleShape[] {
  const sql: string[] = [];
  let types: SampleShape[] = [];
  let left = 6000;
  const visit = (dir: string, depth: number): void => {
    for (const e of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
      const at = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 7 && !e.name.startsWith(".") && !/^(?:node_modules|dist|build|out|public)$/.test(e.name)) visit(at, depth + 1);
      } else if (left-- > 0) {
        if (/\.sql$/.test(e.name) && /supabase|migrations|schema/.test(at)) sql.push(at);
        else if (/\.ts$/.test(e.name) && /types|database|supabase|schema/i.test(at)) {
          const code = read(at);
          if (/\bRow:\s*\{/.test(code) && /\bTables:\s*\{/.test(code)) {
            const found = tablesOfTypes(code);
            if (found.length > types.length) types = found;
          }
        }
      }
    }
  };
  const uses = (dir: string) => /"@supabase\//.test(existsSync(path.join(dir, "package.json")) ? readFileSync(path.join(dir, "package.json"), "utf8") : "");
  if (!uses(root)) return [];
  visit(root, 0);
  if (!types.length && !sql.length)
    for (let top = path.dirname(root), n = 0; n < 3 && top !== path.dirname(top); top = path.dirname(top), n++)
      if (existsSync(path.join(top, "package.json"))) {
        visit(top, 0);
        break;
      }
  return types.length ? types : tablesOfSql(sql.sort().map(read).join("\n"));
}

// ---- its queries ----

interface Embed {
  as: string;
  table: string;
  hint: string;
  select: Array<string | Embed>;
}
/** `*, customer:users!owner_id(name, team(*))` */
export function readSelect(text: string): Array<string | Embed> {
  let i = 0;
  const list = (): Array<string | Embed> => {
    const out: Array<string | Embed> = [];
    let word = "";
    const end = () => {
      if (word.trim()) out.push(word.trim());
      word = "";
    };
    for (; i < text.length; i++) {
      const ch = text[i]!;
      if (ch === "(") {
        i++;
        const [names = "", ...hints] = word.trim().split("!");
        const [a, b] = names.split(":");
        word = "";
        const select = list();
        if (b === undefined && select.length === 0) out.push(a!);
        else
          out.push({
            as: (a ?? "").replace(/^\.\.\./, ""),
            table: b ?? a!.replace(/^\.\.\./, ""),
            hint: hints.filter((h) => !/^(?:inner|left)$/.test(h)).join("!"),
            select,
          });
      } else if (ch === ")") {
        end();
        return out;
      } else if (ch === ",") end();
      else word += ch;
    }
    end();
    return out;
  };
  return list();
}

const FILTER = /^(?:not\.)?(eq|neq|gt|gte|lt|lte|in|is|like|ilike|cs|cd|fts|match)\.([\s\S]*)$/;
const plain = (v: string): unknown =>
  v === "true" ? true : v === "false" ? false : v === "null" ? null : /^-?\d+(?:\.\d+)?$/.test(v) ? Number(v) : v.replace(/^"|"$/g, "");
const singular = (t: string) =>
  t
    .replace(/ies$/, "y")
    .replace(/(ss|x|ch|sh)es$/, "$1")
    .replace(/([^s])s$/, "$1");

/**
 * The rows a query asks for. A condition is met by making the rows so (`status=eq.open`: they are open), not by
 * leaving the others out: the page is there to be seen with something in it.
 */
export function supabaseRows(url: URL, all: (table: string) => Obj[]): Obj[] {
  const q = url.searchParams;
  const made = (table: string, under: string, seen: number): Obj[] => {
    let rows = all(table).map((r) => ({ ...r }));
    for (const [k, v] of q) {
      const own = under ? (k.startsWith(`${under}.`) ? k.slice(under.length + 1) : null) : k.includes(".") ? null : k;
      const f = own && !/^(?:select|order|limit|offset|or|and|on_conflict|columns)$/.test(own) ? FILTER.exec(v) : null;
      if (!own || !f || v.startsWith("not.")) continue;
      const list =
        f[1] === "in"
          ? f[2]!
              .replace(/^\(|\)$/g, "")
              .split(",")
              .map(plain)
          : [plain(f[2]!)];
      if (f[1] === "eq" || f[1] === "in" || f[1] === "is") {
        const hit = rows.filter((r) => list.some((x) => String(x) === String(r[own])));
        const key = own === "id" || /(?:^|_)(?:slug|handle|username)$/.test(own);
        // A key is one row's; anything else is what these rows are.
        rows = key
          ? hit.length
            ? hit
            : rows.slice(0, list.length).map((r, i) => ({ ...r, [own]: list[i] }))
          : rows.map((r, i) => ({ ...r, [own]: list[i % list.length] }));
      }
    }
    const [by, way] = (q.get(under ? `${under}.order` : "order") ?? "").split(",")[0]!.split(".");
    if (by && rows.some((r) => by in r)) rows.sort((a, b) => (a[by]! < b[by]! ? -1 : a[by]! > b[by]! ? 1 : 0) * (way === "desc" ? -1 : 1));
    const from = under ? 0 : Number(q.get("offset") ?? 0);
    const limit = Number(q.get(under ? `${under}.limit` : "limit") ?? (seen ? 5 : 1000));
    return rows.slice(from, from + limit);
  };
  const joined = (row: Obj, from: string, e: Embed, seen: number): unknown => {
    const rows = made(e.table, e.as, seen);
    // The key that ties them: here to one row there, or there to this one.
    const mine = [e.hint, e.table, `${e.as}_id`, `${singular(e.as)}_id`, `${singular(e.table)}_id`].find((k) => k in row && !Array.isArray(row[k]));
    if (mine !== undefined)
      return pick(
        rows.find((r) => r.id === row[mine]) ??
          rows[
            Number(
              String(row.id ?? 0)
                .replace(/\D/g, "")
                .slice(-3),
            ) % Math.max(1, rows.length)
          ] ??
          null,
        e.table,
        e.select,
        seen + 1,
      );
    const back = `${singular(from)}_id`;
    const tied = rows.filter((r) => r[back] === row.id);
    const some = tied.length ? tied : rows.slice(0, 3).map((r) => (back in r ? { ...r, [back]: row.id } : r));
    if (e.select.length === 1 && e.select[0] === "count") return [{ count: some.length }];
    return some.map((r) => pick(r, e.table, e.select, seen + 1));
  };
  const pick = (row: Obj | null, table: string, select: Array<string | Embed>, seen: number): Obj | null => {
    if (!row || seen > 4) return row;
    const out: Obj = {};
    for (const s of select)
      if (typeof s !== "string") out[s.as] = joined(row, table, s, seen);
      else if (s === "*") Object.assign(out, row);
      else {
        const [a, b] = s.replace(/::\w+/g, "").split(":");
        const col = b ?? a!;
        if (col in row || !/^count\b|\(/.test(col)) out[a!.split(/->>?/).at(-1)!] = row[col.split("->")[0]!] ?? null;
      }
    return out;
  };
  const name = decodeURIComponent(url.pathname.split("/").at(-1)!);
  const select = readSelect(q.get("select") ?? "*");
  return made(name, "", 0).map((r) => pick(r, name, select, 0)!);
}
