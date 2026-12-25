/**
 * Sample data: believable made-up answers for an app with no backend, worked out from the shapes its own code expects.
 *
 * The things an app is about (customers, invoices) are found in its shapes; each gets one row of records, and every
 * answer is cut from those same records. So a customer in a list is the same one on its own page, and an invoice names a
 * customer that exists. Nothing is random: the same model always answers the same.
 *
 * Pure (no files, no clock): `store.ts` keeps the model, the local proxy and the dev server's preload ask it.
 */
import { matchEnd, parseFixtureName } from "../codec.js";
import { isListKey } from "../gap.js";
import type { Shape } from "../shape.js";
import { graphqlShape } from "./graphql-shape.js";
import { serviceAnswer } from "./services.js";
import { supabaseRows } from "./supabase.js";
import { ARTICLES, COMPANIES, DAYS, EVENTS, JOBS, MONTHS, PEOPLE, PLACES, PRODUCTS, PROJECTS, SENTENCES, STREETS, TAGS, TASKS, TEAMS } from "./words.js";

/** A place on a map as a pair of numbers: `latlng`, `coordinates`. */
export const PLACE = /^(?:lat_?l(?:o?ng|on)|l(?:o?ng|on)_?lat|coordinates|coords|geo_?point)$/i;

export interface SampleShape {
  /** `GET api.customers.[id]`. */
  key: string;
  shape: Shape;
  /** The type's own name, when it has one (`Customer`). */
  type?: string;
}
export interface SampleModel {
  version: 1;
  /** Changes every record ("Make new data"). */
  seed: number;
  /** The day it was made: dates are around it. */
  made: string;
  shapes: SampleShape[];
  /** What the app compares its fields to (`status` → `paid`). */
  words: Record<string, string[]>;
  /** What the person changed: `customer/3` → `{ name: "…" }`. */
  edits: Record<string, Record<string, unknown>>;
  /** What the person's AI wrote, by record like `edits`; an edit wins over it. */
  written?: Record<string, Record<string, unknown>>;
  /** Requests whose answer the code never describes, and the shape the AI read out of how it is used. */
  learned?: Record<string, Shape>;
  /** The AI that wrote it (its adapter's name), and what the person asked it for. */
  writtenBy?: { agent: string; about?: string };
}
/** `empty`, `few` and `lots` are states a page can be put in; anything else is the normal data. */
export type SampleState = "normal" | "empty" | "few" | "lots";
export interface SampleRequest {
  method: string;
  url: string;
  body?: string | undefined;
  /** What the request's `Accept` header asks for. */
  accept?: string | undefined;
  state?: SampleState;
  /** The record the page is about has this value: a {@link SampleLook}'s id. */
  look?: string | undefined;
}
/** A way one record's page can look because of a word in it: an invoice that is overdue. */
export interface SampleLook {
  /** `status-overdue`. */
  id: string;
  label: string;
}
export interface SampleAnswer {
  status: number;
  body: unknown;
  /** Nothing in the app says what this answer looks like, so it is a guess. */
  guessed: boolean;
  headers?: Record<string, string>;
}

/** One thing's records as rows to change: `i` names the record in {@link SampleModel.edits}. */
export interface SampleTable {
  id: string;
  fields: Array<{ name: string; kind: "text" | "number" | "choice"; choices?: string[] }>;
  rows: Array<{ i: number; values: Record<string, unknown> }>;
}

type Obj = Record<string, unknown>;
type ObjectShape = Extract<Shape, { type: "object" }>;
interface Rec {
  i: number;
  own: Obj;
}
interface Entity {
  name: string;
  props: Record<string, Shape>;
}
/** What the page itself changed since it was loaded, by thing. */
interface Changes {
  added: Rec[];
  changed: Map<number, Obj>;
  removed: Set<number>;
}
export type SampleSession = Map<string, Changes>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isObjectShape = (s: Shape | undefined): s is ObjectShape => s?.type === "object";
/** A shape without its `null` and with one member chosen: the richest. */
function solid(s: Shape | undefined): Shape {
  if (!s) return { type: "any" };
  if (s.type !== "union") return s;
  const rank = (m: Shape) => ["object", "array", "enum", "string", "number", "boolean"].indexOf(m.type);
  return [...s.of].filter((m) => m.type !== "null" && m.type !== "any").sort((a, b) => rank(a) - rank(b))[0] ?? { type: "null" };
}
/** Rows told one by one (an app's settings, each with its key), not one kind of row there are many of. */
function givenRows(s: Extract<Shape, { type: "array" }>): Array<Record<string, unknown>> | null {
  if (s.items.type !== "union") return null;
  const rows = s.items.of.map((m) => (m.type === "object" ? Object.entries(m.props) : []));
  if (!rows.every((r) => r.some(([, v]) => v.type === "enum" && v.values.length === 1))) return null;
  return rows.map((r) =>
    Object.fromEntries(r.map(([k, v]) => [k, v.type === "enum" ? v.values[0] : v.type === "array" ? [] : v.type === "object" ? {} : null])),
  );
}
const canBeNull = (s: Shape) => s.type === "union" && s.of.some((m) => m.type === "null");

export const singular = (w: string): string =>
  /^(?:people|persons)$/i.test(w)
    ? "person"
    : /ies$/i.test(w)
      ? `${w.slice(0, -3)}y`
      : /(?:ss|us|is|news|status)$/i.test(w)
        ? w
        : /(?:xes|ches|shes|sses)$/i.test(w)
          ? w.slice(0, -2)
          : w.replace(/s$/i, "");
/** `recentInvoices` → [`recent`, `invoices`]. */
const parts = (w: string): string[] =>
  w
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((x) => x.toLowerCase());
const norm = (w: string): string => parts(w).join("");

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  return (h ^ (h >>> 15)) >>> 0;
}

const GENERIC_LIST = /^(?:data|items|results?|rows|records|list|content|nodes|entries|docs|hits|values)$/i;
const META = /^(?:meta|pagination|page ?info|paging|links|pageInfo)$/i;
const DATABASE_TABLE = /^\/?database\/[^/]+$/;
const SELF = /^(?:me|self|current|profile|session|account|whoami|viewer)$/i;
const ROLES: Record<string, string> = Object.fromEntries(
  "author,owner,assignee,creator,createdby,updatedby,reviewer,manager,member,sender,recipient,reporter,approver,commenter,employee,contact,participant,attendee"
    .split(",")
    .map((r) => [r, "user"]),
);
/** Things there are more of than there are customers. */
const MANY = /^(?:invoice|order|payment|transaction|comment|message|event|log|activity|notification|review)$/;

const PERSON =
  /^(?:user|person|employee|member|contact|author|owner|profile|patient|student|teacher|lead|candidate|driver|guest|doctor|admin|viewer|agent|account|assignee|session)(?:s|ies)?(?:summary|view|overview)?$/;
const COMPANY =
  /^(?:customer|client|compan(?:y|ie)|vendor|supplier|organization|organisation|org|business|merchant|partner|tenant|workspace|store|shop|brand)(?:s|ies)?(?:summary|view|overview)?$/;

export function createSample(model: SampleModel) {
  const { seed } = model;
  const day = 86_400_000;
  const now = Date.parse(model.made);
  const pickFrom = <T>(list: readonly T[], i: number, salt = ""): T => list[(i + hash(`${seed}${salt}`)) % list.length]!;
  const rnd = (key: string): number => hash(`${seed}/${key}`) / 2 ** 32;

  // ---- The things the app is about ----

  const entities = new Map<string, Entity>();
  const byKey = model.shapes.flatMap((s) => {
    const key = parseFixtureName(s.key);
    return key ? [{ ...s, parsed: key }] : [];
  });
  const lastWord = (path: string): string => {
    const segs = path.split("/").filter((x) => x && !x.startsWith("["));
    const last = segs.at(-1) ?? "";
    // `/customers/search`, `/invoices/recent`: the word before says what they are.
    return /^(?:search|list|all|recent|latest|top|popular|featured|feed|query|find|count|summary|stats)$/i.test(last) &&
      segs.length > 1 &&
      !/^(?:api|v\d+)$/i.test(segs.at(-2)!)
      ? segs.at(-2)!
      : last;
  };
  const resourceOf = (key: (typeof byKey)[number]["parsed"]): string => {
    const w =
      key.kind === "rest"
        ? lastWord(key.path)
        : key.kind === "trpc"
          ? (key.procedure.split(".").at(-2) ?? key.procedure)
          : key.operation.replace(/^(?:get|list|fetch|all|query|load)/i, "").replace(/(?:query|list|byid)$/i, "");
    const s = norm(singular(w));
    // A database's own `profiles` table is one of its things, not the person looking.
    if (key.kind === "rest" && DATABASE_TABLE.test(key.path)) return s;
    return SELF.test(s) || /^(?:login|register|signin|signup|auth)$/.test(s) ? "user" : s;
  };
  /** A list of things in an object: `{ data: [...] }`, `{ invoices: [...] }`. */
  const isWrapperProp = (prop: string, resource: string): boolean => GENERIC_LIST.test(prop) || norm(singular(prop)) === resource;
  /** `{ data: [...], total }` or `{ customer: {...} }`: the answer is inside. */
  const wrapped = (s: ObjectShape, resource: string): boolean =>
    Object.entries(s.props).some(([k, v]) => {
      const inner = solid(v);
      return isWrapperProp(k, resource) && (inner.type === "array" || inner.type === "object" || (inner.type === "any" && GENERIC_LIST.test(k)));
    });
  const register = (name: string, s: Shape) => {
    if (!isObjectShape(s) || !name) return;
    const e = entities.get(name) ?? { name, props: {} };
    for (const [k, v] of Object.entries(s.props)) {
      const had = e.props[k];
      if (!had || had.type === "any") e.props[k] = v;
    }
    entities.set(name, e);
  };
  const isRecordShape = (s: Shape): boolean =>
    isObjectShape(s) && ("id" in s.props || "_id" in s.props || "slug" in s.props || "uuid" in s.props || Object.keys(s.props).length >= 3);
  for (const { parsed, shape, type } of byKey) {
    if (parsed.kind === "rest" && /^(?:DELETE|HEAD|OPTIONS)$/.test(parsed.method)) continue;
    const resource = resourceOf(parsed);
    const root = solid(shape);
    const lists = (s: Shape, name: string, depth: number): void => {
      if (s.type === "array") {
        const item = solid(s.items);
        if (isRecordShape(item) || (isObjectShape(item) && parsed.kind === "rest" && DATABASE_TABLE.test(parsed.path))) register(name, item);
      } else if (isObjectShape(s)) {
        const inside = wrapped(s, resource);
        if (!inside && depth === 0 && type && (norm(type) === resource || (parsed.kind === "rest" && parsed.path.endsWith("]"))) && isRecordShape(s))
          return register(resource, s);
        if (!inside && depth === 0 && parsed.kind === "rest" && parsed.path.endsWith("]") && isRecordShape(s)) return register(resource, s);
        if (depth > 1) return;
        for (const [k, v] of Object.entries(s.props)) {
          const inner = solid(v);
          const self = isWrapperProp(k, resource);
          if (inner.type === "array") lists(inner, self ? resource : norm(singular(parts(k).at(-1) ?? k)), depth + 1);
          else if (isObjectShape(inner) && !META.test(k)) {
            if (/^(?:data|item|record|result)$/i.test(k) && wrapped(inner, resource)) lists(inner, resource, depth + 1);
            else if (self || (norm(k) === "user" && isRecordShape(inner))) register(self ? resource : "user", inner);
            else if (parsed.kind === "gql") lists(inner, norm(singular(k)), depth + 1);
          }
        }
      }
    };
    lists(root, resource, 0);
  }

  /** The thing a field is about, or null: by its name (`author`, `customer`, `recentInvoices`), else by what it holds. */
  function entityOf(prop: string, s?: Shape): Entity | null {
    const words = parts(singular(prop));
    for (let n = 0; n < words.length; n++) {
      const w = words.slice(n).join("");
      const e = entities.get(w) ?? (ROLES[w] ? entities.get(ROLES[w]!) : undefined);
      if (e) return e;
    }
    if (!isObjectShape(s) || !("id" in s.props)) return null;
    const keys = Object.keys(s.props);
    return keys.length >= 3 ? ([...entities.values()].find((e) => keys.every((k) => k in e.props)) ?? null) : null;
  }

  // ---- Their records ----

  const sizeOf = (e: string, state: SampleState = "normal"): number => (e === "user" ? 8 : MANY.test(e) ? 24 : 12) * (state === "lots" ? 20 : 1);
  const editsOf = (e: Entity, i: number): Obj => ({ ...model.written?.[`${e.name}/${i}`], ...model.edits[`${e.name}/${i}`] });

  /** Which record of `to` the record `i` belongs to. Every one of them is used before any is used twice. */
  const linkOf = (role: string, i: number, to: Entity): number => (i * 7 + (norm(role) === to.name ? 0 : (hash(norm(role)) % 5) + 1)) % sizeOf(to.name);

  interface Ctx {
    state: SampleState;
    session: SampleSession;
    look?: string | undefined;
    /** How deep records are inside records: a customer's invoices name the customer, not the customer's invoices again. */
    depth: number;
  }

  function recordAt(e: Entity, i: number, c: Ctx): Rec {
    const added = c.session.get(e.name)?.added.find((r) => r.i === i);
    return added ?? { i, own: { ...editsOf(e, i), ...c.session.get(e.name)?.changed.get(i) } };
  }
  function allOf(e: Entity, c: Ctx): Rec[] {
    if (c.state === "empty") return [];
    const ch = c.session.get(e.name);
    const base = Array.from({ length: c.state === "few" ? 2 : sizeOf(e.name, c.state) }, (_, i) => i).filter((i) => !ch?.removed.has(i));
    return [...(ch?.added ?? []), ...base.map((i) => recordAt(e, i, c))];
  }

  const relatedTo = (e: Entity, r: Rec, role: string, to: Entity, c: Ctx): Rec => {
    const id = r.own[`${role}Id`] ?? r.own[`${role}_id`] ?? r.own[`${role}ID`];
    if (id !== undefined) {
      const hit = allOf(to, { ...c, state: "normal" }).find((x) => String(idOf(to, x)) === String(id));
      if (hit) return hit;
    }
    return recordAt(to, linkOf(role, r.i, to), c);
  };
  /** `customerId` → [`customer`, `id`]; `authorName` → [`author`, `name`]. */
  const roleField = (prop: string): [string, string] | null => {
    const m = /^(.+?)_?(Id|ID|_id|id|Name|name|Email|email|Avatar|avatar|Slug|slug|Company|company|Phone|phone)$/.exec(prop);
    return m && m[1]!.length > 1 ? [m[1]!.replace(/_$/, ""), m[2]!.replace("_", "").toLowerCase()] : null;
  };

  const idProp = (e: Entity): string => ["id", "_id", "uuid", "slug", "username", "handle", "key", "code"].find((k) => k in e.props) ?? "id";
  function idOf(e: Entity, r: Rec): unknown {
    const k = idProp(e);
    return field(e, r, k, e.props[k] ?? { type: "string" }, { state: "normal", session: new Map(), depth: 9 });
  }
  function makeId(name: string, i: number, prop: string, s: Shape): unknown {
    if (s.type === "number") return i + 1;
    if (/uuid|guid/i.test(prop)) {
      const h = (n: number) => hash(`${name}${i}${n}`).toString(16).padStart(8, "0");
      return `${h(1)}-${h(2).slice(0, 4)}-4${h(2).slice(5, 8)}-a${h(3).slice(1, 4)}-${h(4)}${h(3).slice(4)}`;
    }
    if (prop === "_id") return [1, 2, 3].map((n) => hash(`${name}${i}${n}`).toString(16).padStart(8, "0")).join("");
    if (/^(?:invoice|order|payment|ticket|issue)$/.test(name)) return `${name.slice(0, 3).toUpperCase()}-${1042 + i}`;
    return `${name.slice(0, 4) || "item"}-${101 + i}`;
  }

  const slug = (t: string) =>
    t
      .normalize("NFD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s_]+/g, "-");
  const picture = (label: string, i: number, square: boolean): string => {
    const hue = (hash(label) + i * 47) % 360;
    const initials = label
      .split(/\s+/)
      .map((w) => w[0] ?? "")
      .join("")
      .replace(/[^\p{L}]/gu, "")
      .slice(0, 2)
      .toUpperCase();
    const [w, h] = square ? [96, 96] : [640, 400];
    const words = square
      ? `<text x="48" y="60" font-family="sans-serif" font-size="34" text-anchor="middle" fill="hsl(${hue} 45% 28%)">${initials}</text>`
      : `<circle cx="470" cy="130" r="60" fill="hsl(${hue} 60% 92%)"/><path d="M0 400L220 170L380 320L480 230L640 400Z" fill="hsl(${hue} 35% 58%)"/>`;
    return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="hsl(${hue} 45% 82%)"/>${words}</svg>`)}`;
  };

  /** What a record of `name` is called. */
  function title(name: string, i: number, prop = "name"): string {
    if (PERSON.test(name)) return pickFrom(PEOPLE, i);
    if (COMPANY.test(name)) return pickFrom(COMPANIES, i);
    if (/product|item|sku|listing|variant|line/.test(name)) return pickFrom(PRODUCTS, i);
    if (/article|post|blog|discussion|topic|story|thread|page|document|note|news/.test(name)) return pickFrom(ARTICLES, i);
    if (/task|todo|ticket|issue|bug|notification|activity|log/.test(name)) return pickFrom(TASKS, i);
    if (/event|meeting|booking|appointment|session|class/.test(name)) return pickFrom(EVENTS, i);
    if (/job|position|opening/.test(name)) return pickFrom(JOBS, i);
    if (/tag|category|label|topic|skill/.test(name)) return cap(pickFrom(TAGS, i));
    if (/team|department|group/.test(name)) return pickFrom(TEAMS, i);
    if (/city|location|place|branch|office/.test(name)) return pickFrom(PLACES, i)[0];
    return prop === "title" ? pickFrom(ARTICLES, i) : pickFrom(PROJECTS, i);
  }
  const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

  // ---- One field of a record ----

  function field(e: Entity, r: Rec, prop: string, shape: Shape, c: Ctx): unknown {
    const s = solid(shape);
    if (prop in r.own) {
      const own = r.own[prop];
      if (!isObjectShape(s) || isObj(own)) return own;
    }
    const at = `${e.name}/${r.i}/${prop}`;
    if (prop === idProp(e) && !/^(?:slug|username|handle)$/.test(prop)) return makeId(e.name, r.i, prop, s);
    // Another thing: the whole of it, or its id, name or email.
    if (isObjectShape(s) && connectionOf(s)) {
      const items = c.depth > 4 ? [] : listIn(e, r, prop, { type: "array", items: connectionOf(s)!.item }, c);
      return connected(prop, s, items, items.length);
    }
    if (isObjectShape(s)) {
      const to = entityOf(prop, s);
      if (to) return c.depth > 3 ? null : project(to, relatedTo(e, r, prop, to, c), s, { ...c, depth: c.depth + 1 });
      return Object.fromEntries(
        Object.entries(s.props)
          .map(([k, v]) => [k, part(`${at}.${k}`, norm(prop), k, v, r.i, c)])
          .filter(([, v]) => v !== undefined),
      );
    }
    if (s.type === "array") return listIn(e, r, prop, s, c);
    const link = roleField(prop);
    if (link && s.type !== "boolean") {
      const to = entityOf(link[0]);
      if (to && to !== e) {
        const other = relatedTo(e, r, link[0], to, c);
        if (link[1] === "id") return idOf(to, other);
        const same =
          Object.keys(to.props).find((k) => norm(k) === link[1]) ?? (link[1] === "name" ? ["name", "fullName", "title"].find((k) => k in to.props) : undefined);
        const v = same ? field(to, other, same, to.props[same]!, c) : link[1] === "name" ? nameOf(to, other, c) : undefined;
        if (v !== undefined && typeof v !== "object") return v;
      }
    }
    if (s.type === "string" || s.type === "any") {
      const to = entityOf(prop);
      if (to && to !== e && !/s$/.test(prop)) return nameOf(to, relatedTo(e, r, prop, to, c), c);
    }
    // Rows that add up: an invoice's total is its lines' total.
    if (s.type === "number" || s.type === "any") {
      const sum = lineTotal(e, r, prop, c);
      if (sum !== null) return sum;
      const count = s.type === "number" || /count|total|num/i.test(prop) ? countOf(e, r, prop, c) : null;
      if (count !== null) return count;
    }
    if (
      canBeNull(shape) &&
      (/^(?:deleted|archived|cancell?ed|error|parent)/i.test(prop) || (rnd(`${at}?`) < 0.15 && !/name$|^title$|email|price|amount/i.test(prop)))
    )
      return null;
    return part(at, e.name, prop, shape, r.i, c, { e, r });
  }

  /** What a list with pages holds (`{ edges: [{ node }] }`, `{ nodes: [] }`), or null for anything else. */
  function connectionOf(s: Shape): { item: Shape; edge: ObjectShape | null } | null {
    if (!isObjectShape(s)) return null;
    const edges = solid(s.props.edges);
    const edge = edges.type === "array" ? solid(edges.items) : undefined;
    if (isObjectShape(edge) && edge.props.node) return { item: solid(edge.props.node), edge };
    const nodes = solid(s.props.nodes);
    return nodes.type === "array" && isObjectShape(solid(nodes.items)) ? { item: solid(nodes.items), edge: null } : null;
  }
  function connected(name: string, s: ObjectShape, items: unknown[], total: number): Obj {
    const con = connectionOf(s)!;
    const out: Obj = {};
    for (const [k, v] of Object.entries(s.props)) {
      if (k === "edges" && con.edge) out[k] = items.map((node, j) => ({ ...("cursor" in con.edge!.props ? { cursor: String(j + 1) } : {}), node }));
      else if (k === "nodes") out[k] = items;
      else if (k === "pageInfo") out[k] = { hasNextPage: false, hasPreviousPage: false, startCursor: null, endCursor: null };
      else
        out[k] =
          solid(v).type === "number" || /count|total/i.test(k) ? total : part(`${name}/${k}`, name, k, v, 0, { state: "normal", session: new Map(), depth: 9 });
    }
    return out;
  }
  /** Learn the things a shape is about that no code described: the `node`s of its lists, and what has a handle or an id. */
  function learnFrom(s: Shape, name: string): void {
    const con = connectionOf(s);
    if (con) {
      const thing = norm(singular(parts(name).at(-1) ?? name));
      if (isRecordShape(con.item)) register(thing, con.item);
      return learnFrom(con.item, thing);
    }
    if (s.type === "array") {
      const item = solid(s.items);
      const thing = norm(singular(parts(name).at(-1) ?? name));
      if (isRecordShape(item)) register(thing, item);
      return learnFrom(item, thing);
    }
    if (!isObjectShape(s)) return;
    for (const [k, v] of Object.entries(s.props)) {
      const inner = solid(v);
      if (isObjectShape(inner) && ("id" in inner.props || "handle" in inner.props || "slug" in inner.props) && Object.keys(inner.props).length > 3)
        register(norm(k), inner);
      learnFrom(inner, k);
    }
  }

  function nameOf(e: Entity, r: Rec, c: Ctx): string {
    const full = [
      ("firstName" in e.props || "first_name" in e.props) && ["firstName", "first_name"],
      ("lastName" in e.props || "last_name" in e.props) && ["lastName", "last_name"],
    ]
      .flatMap((ks) => (ks || []).filter((k) => k in e.props))
      .map((k) => String(field(e, r, k, e.props[k]!, c)));
    const k = ["name", "fullName", "full_name", "displayName", "title", "company", "username"].find((x) => x in e.props);
    return k ? String(r.own[k] ?? part(`${e.name}/${r.i}/${k}`, e.name, k, e.props[k]!, r.i, c, { e, r })) : full.join(" ") || title(e.name, r.i);
  }

  const MONEY =
    /amount|price|total|balance|revenue|cost|cents|salary|budget|spent|spend|paid$|fee|tax|subtotal|value|mrr|arr$|income|expense|sales|earning|profit|limit/i;
  const lineProp = (e: Entity): [string, ObjectShape] | null => {
    for (const [k, v] of Object.entries(e.props)) {
      const s = solid(v);
      const item = s.type === "array" ? solid(s.items) : undefined;
      if (isObjectShape(item) && Object.keys(item.props).some((p) => MONEY.test(p))) if (!entities.has(norm(singular(k)))) return [k, item];
    }
    return null;
  };
  function lineTotal(e: Entity, r: Rec, prop: string, c: Ctx): number | null {
    if (!/^(?:sub_?total|total|amount|grand_?total|tax|total_?amount|amount_?cents|total_?cents)$/i.test(prop) || c.depth > 8) return null;
    const line = lineProp(e);
    if (!line) return null;
    const rows = field(e, r, line[0], e.props[line[0]]!, { ...c, state: "normal", depth: 9 });
    if (!Array.isArray(rows)) return null;
    const sum = rows.reduce((n: number, row: Obj) => {
      const whole = Object.keys(row).find((k) => /amount|total/i.test(k));
      const each = Object.keys(row).find((k) => /price|rate|cost|cents/i.test(k));
      const qty = Object.keys(row).find((k) => /qty|quantity|count|hours/i.test(k));
      return n + (whole ? Number(row[whole]) : Number(each ? row[each] : 0) * Number(qty ? row[qty] : 1));
    }, 0);
    const tax = Object.keys(e.props).some((k) => /^tax$/i.test(k)) ? Math.round(sum * 10) / 100 : 0;
    const out = /tax/i.test(prop) ? tax : /sub/i.test(prop) ? sum : sum + tax;
    return Math.round(out * 100) / 100;
  }
  /** `invoiceCount`, `openInvoices`, `totalCustomers`, `customers: number`: as many as there are. */
  function countOf(e: Entity | null, r: Rec | null, prop: string, c: Ctx): number | null {
    const w = parts(prop).filter((x) => !/^(?:total|count|num|number|of|open|active|new)$/.test(x));
    const counts = parts(prop).some((x) => /^(?:count|num|number)$/.test(x));
    if (!w.length || (!counts && !/s$/.test(w.at(-1)!))) return null;
    const to = entities.get(norm(singular(w.join(""))));
    if (!to || to === e) return null;
    if (e && r) {
      const mine = allOf(to, { ...c, state: "normal" }).filter((x) => backLink(to, x, e, r, c)).length;
      return parts(prop).includes("open") ? Math.ceil(mine / 2) : mine;
    }
    const n = c.state === "empty" ? 0 : sizeOf(to.name, c.state);
    return parts(prop).includes("open") ? Math.ceil(n / 3) : n;
  }
  /** Does `x` (of `to`) belong to record `r` of `e`? */
  function backLink(to: Entity, x: Rec, e: Entity, r: Rec, c: Ctx): boolean {
    for (const k of Object.keys(to.props)) {
      const link = roleField(k);
      const role = link?.[1] === "id" || link?.[1] === "name" ? link[0] : k;
      if (entityOf(role) === e) return relatedTo(to, x, role, e, c).i === r.i;
    }
    return linkOf(e.name, x.i, e) === r.i;
  }

  function listIn(e: Entity | null, r: Rec | null, prop: string, s: Extract<Shape, { type: "array" }>, c: Ctx): unknown[] {
    const i = r?.i ?? 0;
    const item = solid(s.items);
    const at = `${e?.name ?? ""}/${i}/${prop}`;
    if (item.type === "null") return [];
    if (PLACE.test(prop) && /^(?:number|any)$/.test(item.type)) return [39 + (i % 5), -8 + (i % 5)];
    if (isObjectShape(item)) {
      const to = entityOf(prop, item);
      if (to) {
        if (c.depth > 2) return [];
        const all = allOf(to, c);
        const mine = e && r ? all.filter((x) => backLink(to, x, e, r, c)) : all;
        return mine.slice(0, e ? 8 : 6).map((x) => project(to, x, item, { ...c, depth: c.depth + 1 }));
      }
      if (c.state === "empty") return [];
      const series = Object.keys(item.props).find((k) => /^(?:month|day|date|week|label|name|period|time|x)$/i.test(k));
      const plain = series && Object.values(item.props).some((v) => solid(v).type === "number") && !("id" in item.props) && !e;
      const n = plain ? (/day|week/i.test(series) ? 7 : 12) : 2 + (hash(`${seed}${at}`) % 3);
      return Array.from({ length: n }, (_, j) =>
        Object.fromEntries(
          Object.entries(item.props).map(([k, v]) => [
            k,
            plain && k === series && solid(v).type !== "number"
              ? point(k, j, n)
              : part(`${at}/${j}.${k}`, norm(singular(prop)), k, v, plain ? j : i * 3 + j, c, undefined, plain ? j / n : undefined),
          ]),
        ),
      ).map(lineAmounts);
    }
    if (c.state === "empty") return [];
    if (item.type === "number") return Array.from({ length: 12 }, (_, j) => Math.round(40 + 30 * Math.sin(j / 2) + j * 4 + rnd(`${at}${j}`) * 20));
    const k = norm(singular(prop));
    const n = /image|photo|picture|gallery/.test(k) ? 4 : /tag|label|skill|categor|topic/.test(k) ? 2 + (i % 2) : 3;
    return Array.from({ length: n }, (_, j) => part(`${at}/${j}`, k, k, s.items, i + j, c)).filter((v, j, all) => all.indexOf(v) === j);
  }
  const point = (k: string, j: number, n: number): string => {
    if (/date|time/i.test(k)) return new Date(now - (n - 1 - j) * day * 30).toISOString().slice(0, 10);
    if (/day/i.test(k)) return DAYS[j % 7]!;
    if (/week/i.test(k)) return `Week ${j + 1}`;
    return MONTHS[(new Date(now).getUTCMonth() + 1 + j) % 12]!;
  };
  /** `quantity × price = amount` on a line. */
  const lineAmounts = (row: Obj): Obj => {
    const find = (re: RegExp) => Object.keys(row).find((k) => re.test(k) && typeof row[k] === "number");
    const qty = find(/^(?:qty|quantity|hours|units)$/i);
    const each = find(/price|rate|unit_?cost/i);
    const all = find(/^(?:amount|total|line_?total|subtotal)/i);
    return qty && each && all ? { ...row, [all]: Math.round(Number(row[qty]) * Number(row[each]) * 100) / 100 } : row;
  };

  /** A plain value by its name and kind. `owner`: the record it is in, so an email is its own name's. `step`: its place in a chart, 0 to 1. */
  function part(at: string, name: string, prop: string, shape: Shape, i: number, c: Ctx, owner?: { e: Entity; r: Rec }, step?: number): unknown {
    const s = solid(shape);
    const k = prop.toLowerCase().replace(/_/g, "");
    const r = rnd(at);
    const sibling = (names: string[]): string | undefined => {
      const key = owner && names.find((n) => n in owner.e.props && n !== prop);
      const v = key ? field(owner.e, owner.r, key, owner.e.props[key]!, c) : null;
      return v === null || v === undefined ? undefined : String(v);
    };
    if (s.type === "object") {
      const to = entityOf(prop, s);
      if (to && c.depth < 3) return project(to, recordAt(to, i % sizeOf(to.name), c), s, { ...c, depth: c.depth + 1 });
      const own = Object.entries(s.props).map(([p, v]) => [p, part(`${at}.${p}`, norm(prop) || name, p, v, i, c)]);
      if (own.length || !s.additional) return Object.fromEntries(own);
      return Object.fromEntries(TAGS.slice(0, 4).map((t, j) => [t, part(`${at}.${t}`, t, t, s.additional!, i + j, c)]));
    }
    if (s.type === "array") return listIn(null, null, prop, s, c);
    if (s.type === "null") return null;
    // What is billed is billed by the month, mostly.
    if (s.type === "enum" && s.values.includes("month") && i % 3 !== 2) return "month";
    if (s.type === "enum") return s.values.length ? spread(s.values, i, at) : null;
    // The first person is the one signed in: they see what there is to see.
    if (s.type === "boolean") return (i === 0 && /admin|superuser|staff/.test(k)) || truth(k, r);
    const isDate =
      /(?:date|time|at|on|since|until|deadline|birthday|expires|expiry)$/.test(k) &&
      !/^(?:location|format|lat|flat|seat|description|version|position|rate|state|status|category|duration|lifetime|template|chat|that|what|action|option|question|session|region|icon|season|reason|person|button|section|caption|organization|occupation)$/.test(
        k,
      ) &&
      !/(?:tion|sion|son|format|template|lat|state|rate|status|icon|float|chat)$/.test(k);
    const due = /due|deadline|expir|end|until|renew|next/.test(k);
    if (
      s.type === "number" ||
      (s.type === "any" && (MONEY.test(k) || /count|quantity|qty|percent|rate$|score|rating|age$|stock|progress|views|likes/.test(k)))
    ) {
      if (isDate || (/^(?:created|updated|start|end|timestamp)/.test(k) && !/by|count/.test(k))) return dateOf(k, i, at, due, owner);
      return number(k, r, i, at, c, step);
    }
    if (s.type === "any") {
      if (/^(?:is|has|can|should)[A-Z_]/.test(prop) || /^(?:active|enabled|completed|done|verified|archived|deleted|favorited|following)$/.test(k))
        return truth(k, r);
      if (isDate) return new Date(dateOf(k, i, at, due, owner)).toISOString();
      if (/s$/.test(k) && !/status|address|news|details|notes|ss$/.test(k)) return [];
    }
    if (isDate) {
      const iso = new Date(dateOf(k, i, at, due, owner)).toISOString();
      return /at$|time|timestamp/.test(k) ? iso : iso.slice(0, 10);
    }
    // Words.
    if (/token|jwt|password|secret|apikey/.test(k)) return "sample";
    const words = model.words[prop] ?? model.words[parts(prop).at(-1) ?? ""];
    if (words && words.length > 1 && /status|state|type|role|kind|priority|category|plan|tier|severity|stage/.test(k)) return spread(words, i, at);
    if (/^(?:id|uuid|key)$/.test(k) || /(?:Id|_id|ID)$/.test(prop)) return makeId(norm(prop.replace(/_?id$/i, "")) || name, i, prop, s);
    const person = pickFrom(PEOPLE, i);
    const full = /^(?:user|person)$/.test(name) || PERSON.test(name) ? person : undefined;
    if (/firstname|givenname/.test(k)) return person.split(" ")[0];
    if (/lastname|surname|familyname/.test(k)) return person.split(" ").slice(1).join(" ");
    const called = () =>
      sibling(["name", "fullName", "full_name", "displayName", "title", "company"]) ??
      (owner && ("firstName" in owner.e.props || "first_name" in owner.e.props) ? person : (full ?? title(name, i)));
    if (/email|mail$/.test(k))
      return COMPANY.test(name) && called() !== person
        ? `hello@${slug(called()).replace(/-+/g, "")}.example.com`
        : `${slug(called()).replace(/-+/g, ".")}@example.com`;
    if (k === "handle" && !full) return slug(called());
    if (/username|handle|login|nickname/.test(k)) return slug(full ?? called()).replace(/-/g, "");
    if (/slug|permalink/.test(k)) return slug(called());
    if (
      /^(?:url|src|href|uri|path|publicurl|originalsrc|transformedsrc)$/.test(k) &&
      /image|photo|avatar|picture|thumbnail|media|logo|cover|gallery/.test(name)
    )
      return picture(pickFrom(PRODUCTS, i), i, /avatar|logo/.test(name));
    if (/avatar|photo|headshot|portrait|logo/.test(k)) return picture(called(), i, true);
    if (/image|picture|thumbnail|cover|banner|poster|img/.test(k)) return picture(called(), i, false);
    if (/url|link|href|website|site$|homepage|domain/.test(k))
      return /domain/.test(k) ? `${slug(called())}.example.com` : `https://${slug(called()).slice(0, 30)}.example.com`;
    if (/phone|mobile|tel$|fax|contactn(?:o|umber)$/.test(k))
      return `(555) 01${String(10 + (i % 90)).slice(-2)}-${String(1000 + (hash(at) % 9000))}`.replace(/01(\d\d)-(\d)/, "01$1 $2");
    const place = pickFrom(PLACES, i, "place");
    if (/city|town/.test(k)) return place[0];
    if (/^(?:iso|iso2|iso3|alpha2|alpha3|numcode)$/.test(k)) {
      const [two, three, digits] = pickFrom(COUNTRY_CODES, i).split(" ");
      return k === "numcode" ? digits : /3$/.test(k) ? three : two;
    }
    if (name === "country" && /name$/.test(k)) return pickFrom(COUNTRIES, i);
    if (/country|nation/.test(k)) return /code/.test(k) ? "US" : place[1];
    if (/^(?:state|region|province)$/.test(k) && ("city" in (owner?.e.props ?? {}) || name === "address")) return place[2];
    if (/zip|postal|postcode/.test(k)) return String(10000 + (hash(at) % 89999));
    if (/street|address(?:line)?1?$/.test(k))
      return `${12 + (i % 80)} ${pickFrom(STREETS, i)}${/street|line/.test(k) || (owner && "city" in owner.e.props) ? "" : `, ${place[0]}`}`;
    if (/location|venue|office/.test(k)) return `${place[0]}, ${place[1]}`;
    if (/timezone/.test(k)) return "Europe/Lisbon";
    if (/currency/.test(k)) return "USD";
    if (/locale|language|lang$/.test(k)) return "en";
    // allow-raw-hex: made-up data, not a style
    if (/color|colour/.test(k)) return ["#2563eb", "#16a34a", "#d97706", "#dc2626", "#7c3aed", "#0891b2"][i % 6];
    if (/company|organi[sz]ation|employer|vendor|merchant|supplier|brand|client|customer/.test(k)) return pickFrom(COMPANIES, i);
    if (/(?:author|owner|assignee|manager|contact|by|user|person|member|sender|recipient|rep|doctor|physician|teacher|instructor)(?:name)?$/.test(k))
      return person;
    if (/jobtitle|position|occupation|designation|headline/.test(k) || (k === "title" && full)) return pickFrom(JOBS, i);
    if (
      /^(?:invoice|order|ticket|payment|reference|ref|tracking|account|\w*(?:policy|licen[cs]e|identification|passport|serial))?(?:number|no|code|ref|reference)$|sku/.test(
        k,
      )
    )
      return `${
        (parts(prop)[0] ?? name)
          .replace(/number|code|reference|ref|no/, "")
          .slice(0, 3)
          .toUpperCase() ||
        name.slice(0, 3).toUpperCase() ||
        "REF"
      }-${1042 + i}`;
    if (/^(?:name|title|subject|label|heading|summary)$|name$|title$/.test(k))
      return title(/^(?:name|title|subject|label|heading|summary|displayname|fullname)$/.test(k) ? name : norm(prop.replace(/_?name$|_?title$/i, "")), i, k);
    if (/priority|severity/.test(k)) return spread(["Medium", "High", "Low"], i, at);
    if (/status|state$|stage/.test(k)) return spread(["Active", "Pending", "Completed"], i, at);
    if (/^role$/.test(k)) return spread(["Member", "Admin", "Editor"], i, at);
    if (/plan|tier|subscription/.test(k)) return spread(["Pro", "Starter", "Team"], i, at);
    if (/category|department|tag|topic|industry|type|kind|genre|group|team|skill/.test(k))
      return /team|department/.test(k) ? pickFrom(TEAMS, i) : cap(pickFrom(TAGS, i));
    if (/method$/.test(k)) return spread(["Card", "Bank transfer", "Cash"], i, at);
    if (/version/.test(k)) return `1.${i % 9}.0`;
    if (/month/.test(k)) return MONTHS[i % 12];
    if (/^day/.test(k)) return DAYS[i % 7];
    if (/duration|length/.test(k)) return `${15 + (i % 5) * 15} min`;
    if (/error/.test(k)) return "";
    if (/^(?:comment|message|reply|review|note|notification)$/.test(name) && /body|content|text/.test(k)) return pickFrom(SENTENCES, i);
    if (/body|content|markdown|html|article/.test(k))
      return [0, 1, 2, 3].map((j) => `${pickFrom(SENTENCES, i + j)} ${pickFrom(SENTENCES, i + j + 4)}`).join("\n\n");
    if (k === "description" && /^(?:line|item|lineitem|orderitem|product)$/.test(name)) return pickFrom(PRODUCTS, i);
    if (/description|bio|about|note|comment|message|text|excerpt|details|review|feedback|reason|instructions|answer|caption/.test(k))
      return pickFrom(SENTENCES, i);
    if (/question/.test(k)) return "How do I change my plan?";
    // Something said of a person, not what they are called.
    return full ? pickFrom(SENTENCES, i) : title(name, i, k);
  }

  const COUNTRY_CODES = ["us usa 840", "gb gbr 826", "ca can 124", "de deu 276", "fr fra 250", "es esp 724"];
  const COUNTRIES = ["United States", "United Kingdom", "Canada", "Germany", "France", "Spain"];

  function truth(k: string, r: number): boolean {
    if (/delet|archiv|disab|block|ban|suspend|error|hidden|locked|expired|loading/.test(k)) return false;
    // The person looking has been let in and shown round.
    if (/onboard|setup|initiali|confirmed|completedprofile/.test(k)) return true;
    return r < (/active|enabled|verified|visible|public|available|instock|published/.test(k) ? 0.85 : 0.4);
  }
  /** The first word most often, the others now and then: how a real list looks. */
  function spread<T>(values: readonly T[], i: number, at: string): T {
    return values[(i < values.length ? i : hash(`${seed}${at}`)) % values.length]!;
  }
  function dateOf(k: string, i: number, at: string, due: boolean, owner?: { e: Entity; r: Rec }): number {
    const hours = (hash(at) % 9) * 3_600_000 + (hash(at) % 60) * 60_000;
    const morning = Math.floor(now / day) * day + 8 * 3_600_000 + hours;
    if (/birth|dob/.test(k)) return Date.UTC(1972 + (hash(at) % 30), hash(at) % 12, 1 + (hash(at) % 27));
    if (due) {
      // Overdue is in the past, waiting is still to come.
      const status = owner && Object.keys(owner.e.props).find((p) => /status|state$/i.test(p));
      const word = status ? String(field(owner!.e, owner!.r, status, owner!.e.props[status]!, { state: "normal", session: new Map(), depth: 9 })) : "";
      const past = /over|late|expired|paid|done|complete|closed/i.test(word);
      return morning + (past ? -1 : 1) * (3 + (i % 9) * 3) * day;
    }
    if (/start|begin|schedul/.test(k)) return morning + ((i % 12) - 3) * 2 * day;
    if (/update|modif|last|recent|seen|edited/.test(k)) return morning - (i % 6) * day - hours;
    if (/since|join|hire|member/.test(k)) return morning - (200 + i * 61) * day;
    return morning - (1 + i * 4) * day;
  }
  function number(k: string, r: number, i: number, at: string, c: Ctx, step?: number): number {
    if (/^(?:page|currentpage|pagenumber|pageindex)$/.test(k)) return 1;
    if (/^(?:pages|totalpages|pagecount|lastpage)$/.test(k)) return 1;
    if (/^(?:perpage|pagesize|limit)$/.test(k)) return 20;
    const count = countOf(null, null, at.split(/[/.]/).at(-1) ?? k, c);
    if (count !== null && step === undefined) return count;
    if (c.state === "empty" && step === undefined && /total|count|revenue|sales|balance/.test(k)) return 0;
    if (/percent|pct|growth|change|trend|conversion|ratio/.test(k)) return Math.round((r * 24 - 4) * 10) / 10;
    if (/^rate$|taxrate|interest/.test(k)) return Math.round(r * 90) / 10 + 1;
    if (/rating|stars/.test(k)) return Math.round((3.4 + r * 1.6) * 10) / 10;
    if (/^lat|latitude/.test(k)) return 38.7 + r;
    if (/^l(?:o?ng|on)|longitude/.test(k)) return -9.1 + r;
    if (/age$/.test(k) && !/page|usage|average|storage|percentage/.test(k)) return 22 + Math.floor(r * 40);
    if (/year/.test(k)) return new Date(now).getUTCFullYear() - (i % 6);
    if (/progress|completion|score/.test(k)) return Math.round(20 + r * 80);
    if (/qty|quantity|units|seats|hours/.test(k)) return 1 + Math.floor(r * 6);
    if (MONEY.test(k)) {
      const big = /revenue|sales|income|mrr|budget|salary|profit|expense|arr$/.test(k);
      const unit = (/price|fee|rate|cost/.test(k) || (/^(?:amount|value)$/.test(k) && /price/i.test(at))) && !big;
      const base = step !== undefined ? 8200 + step * 5200 + r * 2600 : big ? 24_000 + r * 60_000 : unit ? 12 + r * 160 : 180 + r * r * 9000;
      if (/cents/.test(k)) return Math.round(base) * 100 + (hash(at) % 4) * 25;
      return big || step !== undefined ? Math.round(base) : Math.round(base) + [0, 0.5, 0.99, 0.25][hash(at) % 4]!;
    }
    if (/views|visits|impressions|followers|downloads|visitors|clicks/.test(k)) return Math.round((step ?? 0) * 400 + 300 + r * 4000);
    if (/duration|minutes|seconds/.test(k)) return 5 + Math.floor(r * 55);
    if (/order|index|position|sort|level|rank/.test(k)) return i + 1;
    if (/version|major|minor/.test(k)) return 1 + (i % 3);
    return step !== undefined ? Math.round(40 + step * 50 + r * 30) : Math.round(2 + r * 40);
  }

  // ---- Answers ----

  /** The record as this shape asks for it. */
  function project(e: Entity, r: Rec, s: Shape, c: Ctx): Obj {
    const own = isObjectShape(solid(s)) ? (solid(s) as ObjectShape) : { props: e.props };
    const out: Obj = {};
    for (const [k, v] of Object.entries(own.props)) {
      if (/^(?:error|errors|message)$/i.test(k) && isObjectShape(solid(s)) && !(solid(s) as ObjectShape).required.includes(k)) continue;
      const value = field(e, r, k, v, c);
      if (value !== undefined) out[k] = value;
    }
    // What the page sent for a new one, also where the shape doesn't name it.
    if (r.i >= NEW) for (const [k, v] of Object.entries(r.own)) out[k] ??= v;
    return out;
  }
  const NEW = 1_000_000;

  interface Asked {
    resource: string;
    params: Record<string, string>;
    query: URLSearchParams;
    /** `/customers/7/invoices`: the thing the list belongs to. */
    parent: { e: Entity; r: Rec } | null;
    one: boolean;
    /** What the address says to do with the thing before it (`/invoice/list`), in small letters. */
    verb?: string;
  }

  function findRecord(e: Entity, id: string, c: Ctx): Rec {
    const all = allOf(e, { ...c, state: c.state === "empty" ? "normal" : c.state });
    const hit = all.find(
      (r) =>
        String(idOf(e, r)) === id ||
        ["slug", "username", "handle", "id", "key", "code"].some((k) => k in e.props && String(field(e, r, k, e.props[k]!, { ...c, depth: 9 })) === id),
    );
    if (hit) return hit;
    // An address the canvas made up (`/customers/1`): a real record, under the id the page asked for.
    const i = (/^\d+$/.test(id) ? Math.max(0, Number(id) - 1) : hash(id)) % sizeOf(e.name);
    const k = idProp(e);
    const r = recordAt(e, i, c);
    return { i: r.i, own: { ...r.own, [k]: solid(e.props[k]).type === "number" && /^\d+$/.test(id) ? Number(id) : id } };
  }

  function listed(e: Entity, a: Asked, c: Ctx): { rows: Rec[]; total: number; page: number; per: number } {
    let rows = allOf(e, c);
    if (a.parent) {
      const { e: pe, r: pr } = a.parent;
      const mine = rows.filter((x) => backLink(e, x, pe, pr, c));
      rows = mine.length || c.state === "empty" ? mine : rows.slice(0, 3);
    }
    const num = (...names: string[]) =>
      names
        .map((n) => a.query.get(n))
        .filter((v) => v && /^\d+$/.test(v))
        .map(Number)[0];
    for (const [k, v] of a.query) {
      if (!v || /^(?:_?page|_?limit|offset|per_?page|page_?size|size|skip|take|_?sort|_?order|cursor|_?start|_?end|include|expand|fields)$/i.test(k)) continue;
      if (/^(?:q|query|search|term|keyword|filter)$/i.test(k)) {
        const has = v.toLowerCase();
        rows = rows.filter((r) =>
          Object.values(project(e, r, { type: "any" }, { ...c, depth: 3 })).some(
            (x) => typeof x === "string" && !x.startsWith("data:") && x.toLowerCase().includes(has),
          ),
        );
        continue;
      }
      const prop = Object.keys(e.props).find((p) => p === k) ?? Object.keys(e.props).find((p) => norm(p) === norm(k));
      const to = prop ? null : entityOf(k.replace(/_?id$/i, ""));
      const test = (r: Rec): boolean =>
        prop
          ? [field(e, r, prop, e.props[prop]!, { ...c, depth: 3 })].flat().some((x) => String(x).toLowerCase() === v.toLowerCase())
          : String(idOf(to!, relatedTo(e, r, k.replace(/_?id$/i, ""), to!, c))) === v || Object.values(relatedTo(e, r, k, to!, c).own).includes(v);
      if (!prop && !to) continue;
      const kept = rows.filter(test);
      // A word no record has (`status=all`) asks for everything.
      if (kept.length || allOf(e, c).some(test)) rows = kept;
    }
    const sort = a.query.get("sort") ?? a.query.get("_sort") ?? a.query.get("sortBy") ?? "";
    const by = Object.keys(e.props).find((p) => p === sort.replace(/^-/, ""));
    if (by) {
      const down = sort.startsWith("-") || /desc/i.test(a.query.get("order") ?? a.query.get("_order") ?? a.query.get("sortOrder") ?? "");
      const v = (r: Rec) => field(e, r, by, e.props[by]!, c) as string | number;
      rows = [...rows].sort((x, y) => (v(x) < v(y) ? -1 : v(x) > v(y) ? 1 : 0) * (down ? -1 : 1));
    }
    const total = rows.length;
    const per = num("limit", "_limit", "per_page", "perPage", "pageSize", "page_size", "size", "take");
    const page = num("page", "_page") ?? 1;
    const skip = num("offset", "skip", "_start") ?? (Math.max(page, 1) - 1) * (per ?? 10);
    if (per || a.query.has("page") || a.query.has("_page")) rows = rows.slice(skip, skip + (per ?? 10));
    return { rows, total, page: Math.max(page, 1), per: per ?? (a.query.has("page") ? 10 : Math.max(total, 1)) };
  }

  function answerShape(shape: Shape, a: Asked, c: Ctx): unknown {
    const s = solid(shape);
    const e = entities.get(a.resource) ?? null;
    const main = (x: Shape, name: string): unknown => {
      const inner = solid(x);
      if (inner.type === "array") {
        const given = givenRows(inner);
        if (given) return given;
        const item = solid(inner.items);
        const to = name === a.resource ? e : entityOf(name, item);
        if (to && (isObjectShape(item) || item.type === "any")) return listed(to, a, c).rows.map((r) => project(to, r, item, c));
        return listIn(null, null, name, inner, c);
      }
      if (isObjectShape(inner) && connectionOf(inner)) {
        const to = entityOf(name, connectionOf(inner)!.item);
        const all = to ? listed(to, { ...a, one: false, parent: null }, c) : null;
        const items = to
          ? all!.rows.slice(0, 12).map((r) => project(to, r, connectionOf(inner)!.item, { ...c, depth: c.depth + 1 }))
          : listIn(null, null, name, { type: "array", items: connectionOf(inner)!.item }, c);
        return connected(name, inner, items, all?.total ?? items.length);
      }
      if (isObjectShape(inner)) {
        const to = name === a.resource ? e : entityOf(name, inner);
        if (to && !wrapped(inner, a.resource)) return project(to, theOne(to, a, c), inner, c);
        return object(inner);
      }
      if (inner.type === "any" && e && GENERIC_LIST.test(name))
        return a.one ? project(e, theOne(e, a, c), { type: "any" }, c) : listed(e, a, c).rows.map((r) => project(e, r, { type: "any" }, c));
      if (inner.type === "any" && !e && name === a.resource) return guess(a, `/${a.resource}`, c);
      return part(`${a.resource}/${name}`, a.resource, name, inner, 0, c);
    };
    const object = (o: ObjectShape): Obj => {
      const out: Obj = {};
      const inside = wrapped(o, a.resource);
      for (const [k, v] of Object.entries(o.props)) {
        const inner = solid(v);
        if (/^(?:error|errors)$/i.test(k)) {
          if (o.required.includes(k)) out[k] = inner.type === "array" ? [] : inner.type === "object" ? {} : null;
          continue;
        }
        if (inside && isWrapperProp(k, a.resource)) out[k] = isObjectShape(inner) && wrapped(inner, a.resource) ? object(inner) : main(v, a.resource);
        else if (isObjectShape(inner) && (META.test(k) || !entityOf(k, inner))) out[k] = object(inner);
        else if (inner.type === "number" && META_NUMBER.test(norm(k)) && e) out[k] = metaNumber(norm(k), listed(e, a, c));
        else if (inner.type === "boolean" && /^has(?:next|more|prev)/i.test(k) && e) {
          const l = listed(e, a, c);
          out[k] = /prev/i.test(k) ? l.page > 1 : l.page * l.per < l.total;
        } else if (/cursor$/i.test(k)) out[k] = null;
        else if (inner.type === "boolean" && /^(?:ok|success)$/i.test(k)) out[k] = true;
        else if (inner.type === "any" && !inside && HOLDS.test(k)) out[k] = guess(a, `/${a.resource}`, c);
        else if (inner.type === "any" && /^(?:pagination|paging|page_?info|meta)$/i.test(k)) {
          const l = listed(e ?? { name: a.resource, props: {} }, a, c);
          out[k] = { page: l.page, pages: Math.max(1, Math.ceil(l.total / l.per)), limit: l.per, count: l.total, total: l.total };
        } else if (/^message$/i.test(k) && ("success" in o.props || "ok" in o.props)) out[k] = "OK";
        else out[k] = main(v, k);
      }
      return out;
    };
    if (s.type === "array") return main(s, a.resource);
    if (isObjectShape(s)) return e && !wrapped(s, a.resource) && isTheRecord(s, e, a) ? project(e, theOne(e, a, c), s, c) : object(s);
    return s.type === "any" ? null : part(a.resource, a.resource, a.resource, s, 0, c);
  }
  /** Where an answer keeps what was asked for. */
  const HOLDS = /^(?:result|results|data|payload|response|items|records|rows|list)$/i;
  const META_NUMBER =
    /^(?:total|count|totalcount|totalitems|totalresults|totalelements|totalrecords|itemcount|page|currentpage|pagenumber|pages|totalpages|pagecount|lastpage|perpage|pagesize|limit|size|offset)$|scount$/;
  const metaNumber = (k: string, l: ReturnType<typeof listed>): number =>
    /^(?:page|currentpage|pagenumber)$/.test(k)
      ? l.page
      : /^(?:pages|totalpages|pagecount|lastpage)$/.test(k)
        ? Math.max(1, Math.ceil(l.total / l.per))
        : /^(?:perpage|pagesize|limit|size)$/.test(k)
          ? l.per
          : k === "offset"
            ? (l.page - 1) * l.per
            : l.total;
  const isTheRecord = (s: ObjectShape, e: Entity, a: Asked): boolean =>
    a.one || Object.keys(s.props).filter((k) => k in e.props).length > Object.keys(s.props).length / 2;
  /** The words a thing's records can have in its fields that say how it is doing: `status` can be `paid` or `overdue`. */
  const looksOf = (e: Entity): Array<SampleLook & { field: string; value: string }> =>
    Object.entries(e.props).flatMap(([name, shape]) => {
      if (!/status|state$|stage|phase|plan|tier|type$|kind$|role$/i.test(name)) return [];
      const s = solid(shape);
      const values = s.type === "enum" ? s.values : s.type === "string" ? (model.words[name] ?? []) : [];
      const all = values.filter((v): v is string => typeof v === "string" && !!slug(v));
      return all.length < 2
        ? []
        : all.slice(0, 6).map((value) => ({ id: `${norm(name)}-${slug(value)}`.slice(0, 50), label: cap(parts(value).join(" ")), field: name, value }));
    });
  function theOne(e: Entity, a: Asked, c: Ctx): Rec {
    const r = oneOf(e, a, c);
    const look = a.one && c.look ? looksOf(e).find((l) => l.id === c.look) : undefined;
    return look ? { i: r.i, own: { ...r.own, [look.field]: look.value } } : r;
  }
  function oneOf(e: Entity, a: Asked, c: Ctx): Rec {
    const ids = Object.values(a.params);
    return a.one && ids.length ? findRecord(e, ids.at(-1)!, c) : a.parent && a.parent.e === e ? a.parent.r : recordAt(e, 0, c);
  }

  /** The shape that describes a request: its method and the end of its path (`/api/v1/customers/7` is `/customers/[id]`). */
  function describe(method: string, pathname: string) {
    let best: { s: (typeof byKey)[number]; params: Record<string, string>; score: number } | null = null;
    for (const s of byKey) {
      if (s.parsed.kind !== "rest" || s.parsed.method !== method) continue;
      const m = matchEnd(s.parsed.path, pathname);
      if (m && m.score > (best?.score ?? 0)) best = { s, ...m };
    }
    return best;
  }

  /** Addresses that end in what to do: the thing is the word before. */
  const VERB =
    /^(?:list|list-?all|all|index|search|filter|query|paginated?|read|get|find|fetch|view|show|detail|details|create|add|new|store|save|update|edit|patch|delete|remove|destroy|summary|stats|statistics|overview)$/i;
  const LISTS = /^(?:list|list-?all|all|index|search|filter|query|paginated?|find|fetch)$/;
  const looksLikeId = (seg: string) => /\d/.test(seg) || /^[0-9a-f-]{16,}$/i.test(seg);
  function askedOf(pathname: string, query: URLSearchParams, hit: ReturnType<typeof describe>, c: Ctx): Asked {
    const segs = pathname
      .split("/")
      .filter(Boolean)
      .map((x) => decodeURIComponent(x));
    // `/invoice/list`, `/invoice/read/7`
    const at = segs.length - 1 - [...segs].reverse().findIndex((x) => VERB.test(x));
    if (at > 0 && at < segs.length && at >= segs.length - 2 && !/^(?:api|v\d+)$/i.test(segs[at - 1]!)) {
      const id = segs[at + 1];
      return {
        resource: norm(singular(segs[at - 1]!)),
        params: id === undefined ? {} : { id },
        query,
        parent: null,
        one: id !== undefined,
        verb: segs[at]!.toLowerCase(),
      };
    }
    if (hit && hit.s.parsed.kind === "rest") {
      const pattern = hit.s.parsed.path.split("/").filter(Boolean);
      const one = pattern.at(-1)!.startsWith("[");
      const tail = segs.slice(-pattern.length);
      let parent: Asked["parent"] = null;
      for (let i = 0; i < pattern.length - 1; i++)
        if (pattern[i + 1]!.startsWith("[") && !pattern[i]!.startsWith("[") && !(one && i === pattern.length - 2)) {
          const e = entities.get(norm(singular(pattern[i]!)));
          if (e) parent = { e, r: findRecord(e, tail[i + 1]!, c) };
        }
      return { resource: resourceOf(hit.s.parsed), params: hit.params, query, parent, one };
    }
    const last = segs.at(-1) ?? "";
    const before = segs.at(-2);
    const one = !!before && (entities.has(norm(singular(before))) || looksLikeId(last)) && !entities.has(norm(singular(last)));
    const word = one ? before! : last;
    const owner = one ? null : segs.length > 2 ? entities.get(norm(singular(segs.at(-3)!))) : undefined;
    return {
      resource: SELF.test(word) ? "user" : norm(singular(word)),
      params: one ? { id: last } : {},
      query,
      parent: owner ? { e: owner, r: findRecord(owner, before!, c) } : null,
      one,
    };
  }

  /** Something plausible where the app says nothing about the answer. */
  function guess(a: Asked, pathname: string, c: Ctx): unknown {
    let e = entities.get(a.resource);
    if (!e && /^(?:status|health\w*|setup|ping|ready|heartbeat|installation)$/.test(a.resource)) {
      const yes = Object.fromEntries(
        ["ok", "installed", "configured", "connected", "initialized", "ready", "healthy", "setup", "completed"].map((k) => [k, true]),
      );
      return { success: true, ...yes, status: "ok", result: yes, data: yes, message: "OK" };
    }
    if (!e) {
      const str: Shape = { type: "string" };
      e = { name: a.resource, props: { id: str, name: str, title: str, email: str, description: str, status: str, createdAt: str } };
    }
    const list =
      !a.one && (LISTS.test(a.verb ?? "") || isListKey(`GET ${pathname.split("/").filter(Boolean).slice(-1)[0] ?? "x"}`) || (!a.verb && /s$/.test(pathname)));
    return list ? listed(e, a, c).rows.map((r) => project(e!, r, { type: "any" }, c)) : project(e, theOne(e, a, c), { type: "any" }, c);
  }

  function write(method: string, a: Asked, sent: Obj, c: Ctx): { rec: Rec; e: Entity } | null {
    const e = entities.get(a.resource);
    if (!e) return null;
    const ch: Changes = c.session.get(e.name) ?? { added: [], changed: new Map(), removed: new Set() };
    // `{ customer: { … } }` around what was sent.
    const inner = Object.keys(sent).length === 1 && isObj(Object.values(sent)[0]) ? (Object.values(sent)[0] as Obj) : sent;
    if (method === "POST" && !a.one) {
      const i = NEW + ch.added.length;
      const k = idProp(e);
      const id =
        solid(e.props[k]).type === "number"
          ? sizeOf(e.name) + ch.added.length + 1
          : k === "slug"
            ? undefined
            : makeId(e.name, sizeOf(e.name) + ch.added.length, k, solid(e.props[k]));
      const parent = a.parent ? { [`${a.parent.e.name}Id`]: idOf(a.parent.e, a.parent.r) } : {};
      const created = Object.fromEntries(
        Object.keys(e.props)
          .filter((p) => /^(?:created|updated)/i.test(p) && !/by$/i.test(p))
          .map((p) => [p, solid(e.props[p]).type === "number" ? now : new Date(now).toISOString()]),
      );
      const rec: Rec = { i, own: { ...(id === undefined ? {} : { [k]: id }), ...created, ...parent, ...inner } };
      ch.added.unshift(rec);
      c.session.set(e.name, ch);
      return { rec, e };
    }
    const id = Object.values(a.params).at(-1);
    if (id === undefined) return null;
    const rec = findRecord(e, id, c);
    if (method === "DELETE") {
      ch.removed.add(rec.i);
      ch.added = ch.added.filter((x) => x.i !== rec.i);
    } else if (rec.i >= NEW) Object.assign(rec.own, inner);
    else ch.changed.set(rec.i, { ...ch.changed.get(rec.i), ...inner });
    c.session.set(e.name, ch);
    return { rec: { i: rec.i, own: { ...rec.own, ...inner } }, e };
  }

  function operations(url: URL, sent: unknown): Array<{ name: string; vars: Obj; query: string }> | null {
    const list = Array.isArray(sent) ? sent : isObj(sent) ? [sent] : url.searchParams.has("query") ? [Object.fromEntries(url.searchParams)] : [];
    const out = list.map((o) => {
      const query = isObj(o) && typeof o.query === "string" ? o.query : "";
      const name =
        isObj(o) && typeof o.operationName === "string" && o.operationName ? o.operationName : /\b(?:query|mutation)\s+([A-Za-z_]\w*)/.exec(query)?.[1];
      const gql = /graphql|gql/i.test(url.pathname);
      if (!(name && (query || gql)) && !(gql && query)) return null;
      return { name: name ?? "", vars: isObj(o) && isObj(o.variables) ? o.variables : {}, query };
    });
    return out.length && out.every((o) => o) ? (out as Array<{ name: string; vars: Obj; query: string }>) : null;
  }
  const byName = (kind: "gql" | "trpc", name: string) =>
    byKey.find((s) => s.parsed.kind === kind && (s.parsed.kind === "gql" ? s.parsed.operation : (s.parsed as { procedure: string }).procedure) === name);
  const named = (kind: "gql" | "trpc", name: string, vars: Obj, c: Ctx, query = ""): { value: unknown; known: boolean } => {
    let s = byName(kind, name);
    if (query && (!s || solid(s.shape).type === "any")) {
      // The request says itself what it wants back.
      const shape = graphqlShape(query, name || null);
      const parsed = { kind: "gql" as const, operation: name || "query" };
      if (shape) learnFrom(shape, name);
      if (shape) s = { key: `gql.${name}`, shape, parsed } as (typeof byKey)[number];
    }
    if (!s) return { value: kind === "gql" ? {} : isListKey(`trpc.${name}`) ? [] : null, known: false };
    const id = Object.entries(vars).find(([k]) => /^(?:id|slug|handle|username)$|Id$/.test(k))?.[1];
    const a: Asked = {
      resource: resourceOf(s.parsed),
      params: id === undefined ? {} : { id: String(id) },
      query: new URLSearchParams(),
      parent: null,
      one: id !== undefined,
    };
    return { value: answerShape(s.shape, a, c), known: true };
  };

  function answer(req: SampleRequest, session: SampleSession): SampleAnswer {
    const url = new URL(req.url, "http://sample.local");
    const method = req.method.toUpperCase();
    const c: Ctx = { state: req.state ?? "normal", session, depth: 0, look: req.look };
    let sent: unknown;
    try {
      sent = req.body ? JSON.parse(req.body) : undefined;
    } catch {
      sent = req.body?.includes("=") ? Object.fromEntries(new URLSearchParams(req.body)) : undefined;
    }
    const ops = operations(url, sent);
    if (ops) {
      const all = ops.map((o) => named("gql", o.name, o.vars, c, o.query));
      const bodies = all.map((x) => ({ data: x.value }));
      return { status: 200, body: Array.isArray(sent) ? bodies : bodies[0], guessed: all.some((x) => !x.known) };
    }
    const trpc = /\/trpc\/([^/]+)$/.exec(url.pathname)?.[1];
    if (trpc) {
      const all = decodeURIComponent(trpc)
        .split(",")
        .map((p) => named("trpc", p, {}, c));
      const bodies = all.map((x) => ({ result: { data: x.value } }));
      return { status: 200, body: url.searchParams.get("batch") === "1" ? bodies : bodies[0], guessed: all.some((x) => !x.known) };
    }

    const service = serviceAnswer(method, url, now, req.body);
    if (service) return { ...service, guessed: false };
    // A database behind an address (Supabase): the table's name, and whether one row or all of them.
    if (/\/rest\/v1\/[^/]+$/.test(url.pathname) && (method === "GET" || method === "HEAD")) {
      const one = /pgrst\.object/.test(req.accept ?? "");
      const name = decodeURIComponent(url.pathname.split("/").at(-1)!);
      if (entities.has(norm(singular(name)))) {
        const rows = c.state === "empty" ? [] : supabaseRows(url, (t) => records(t));
        const headers = { "content-range": rows.length ? `0-${rows.length - 1}/${rows.length}` : "*/0" };
        if (one && !rows.length)
          return {
            status: 406,
            body: { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: "The result contains 0 rows", hint: null },
            guessed: false,
          };
        return { status: 200, body: one ? rows[0] : rows, headers, guessed: false };
      }
      const a: Asked = {
        resource: norm(singular(url.pathname.split("/").at(-1)!)),
        params: one ? { id: "1" } : {},
        query: new URLSearchParams(),
        parent: null,
        one,
      };
      return { status: 200, body: guess(a, one ? "/one" : "/rows", c), guessed: false };
    }

    const hit = describe(method === "HEAD" ? "GET" : method, url.pathname);
    const a = askedOf(url.pathname, url.searchParams, hit ?? (method === "GET" ? null : describe("GET", url.pathname)), c);
    if (method === "GET" || method === "HEAD") {
      if (hit && solid(hit.s.shape).type !== "any") return { status: 200, body: answerShape(hit.s.shape, a, c), guessed: false };
      return { status: 200, body: guess(a, url.pathname, c), guessed: true };
    }
    const last = url.pathname.split("/").filter(Boolean).at(-1) ?? "";
    const signIn = /^(?:log-?in|sign-?in|register|sign-?up|token|refresh|auth|session|logout|sign-?out)$/i.test(last);
    const done = signIn ? null : write(method, a, isObj(sent) ? sent : {}, c);
    if (method === "DELETE")
      return hit && isObjectShape(solid(hit.s.shape))
        ? { status: 200, body: answerShape(hit.s.shape, a, c), guessed: false }
        : { status: 204, body: undefined, guessed: false };
    const status = method === "POST" && !signIn ? 201 : 200;
    if (hit && solid(hit.s.shape).type !== "any") {
      const s = solid(hit.s.shape);
      if (done && isObjectShape(s)) {
        const key = wrapped(s, a.resource) ? Object.keys(s.props).find((k) => isWrapperProp(k, a.resource) && solid(s.props[k]).type !== "array") : undefined;
        const row = project(done.e, done.rec, key ? s.props[key]! : s, c);
        return { status, body: key ? { ...(answerShape(s, a, c) as Obj), [key]: row } : row, guessed: false };
      }
      return { status, body: answerShape(s, a, c), guessed: false };
    }
    if (done) return { status, body: project(done.e, done.rec, { type: "any" }, c), guessed: false };
    const user = entities.get("user");
    if (signIn)
      return {
        status,
        body: {
          token: "sample",
          user: user ? project(user, recordAt(user, 0, c), { type: "any" }, c) : { id: 1, name: PEOPLE[0], email: "maya.chen@example.com" },
        },
        guessed: true,
      };
    return { status, body: isObj(sent) ? { id: 1, ...sent } : {}, guessed: true };
  }

  /** The records as a table the person can change: the plain fields of each thing. */
  function tables(): SampleTable[] {
    const c: Ctx = { state: "normal", session: new Map(), depth: 0 };
    return [...entities.values()].flatMap((e) => {
      const fields = Object.entries(e.props).flatMap(([name, shape]): SampleTable["fields"] => {
        const s = solid(shape);
        const link = roleField(name);
        const linked = entityOf(link ? link[0] : name);
        if (
          name === idProp(e) ||
          (linked && linked !== e) ||
          /(?:token|jwt|avatar|image|photo|logo|thumbnail|cover|password)/i.test(name) ||
          lineTotal(e, { i: 0, own: {} }, name, c) !== null
        )
          return [];
        if (s.type === "enum" && s.values.every((v) => typeof v === "string")) return [{ name, kind: "choice", choices: s.values as string[] }];
        return s.type === "number"
          ? [{ name, kind: "number" }]
          : s.type === "string" || (s.type === "any" && typeof field(e, { i: 0, own: {} }, name, shape, c) === "string")
            ? [{ name, kind: "text" }]
            : [];
      });
      if (!fields.length) return [];
      return [
        {
          id: e.name,
          fields,
          rows: allOf(e, c).map((r) => ({ i: r.i, values: Object.fromEntries(fields.map((f) => [f.name, field(e, r, f.name, e.props[f.name]!, c)])) })),
        },
      ];
    });
  }

  /** The ways a page that asked for these addresses can look, when it is about one record. */
  function looks(paths: readonly string[]): SampleLook[] {
    const c: Ctx = { state: "normal", session: new Map(), depth: 0 };
    for (const p of paths) {
      const a = askedOf(p, new URLSearchParams(), describe("GET", p), c);
      const e = a.one ? entities.get(a.resource) : undefined;
      const found = e ? looksOf(e) : [];
      if (found.length) return found.slice(0, 6).map(({ id, label }) => ({ id, label }));
    }
    return [];
  }

  /** Every record of one thing, all its fields: what a stand-in database is filled with. */
  function records(name: string): Obj[] {
    const e = entities.get(norm(singular(name)));
    const c: Ctx = { state: "normal", session: new Map(), depth: 9 };
    return e ? allOf(e, c).map((r) => project(e, r, { type: "any" }, c)) : [];
  }

  return { answer, tables, looks, records };
}
