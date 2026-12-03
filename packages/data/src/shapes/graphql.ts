/**
 * A small GraphQL reader (no `graphql` dependency): schema definitions (SDL) and operation documents, enough to turn
 * `query GetCustomers { customers { id name } }` into the shape of its `data`. Variables, directives and arguments are skipped.
 */
import { objectOf, type Shape, unionOf } from "../shape.js";

type TypeRef = { name: string; list: boolean; itemNonNull: boolean; nonNull: boolean } | null;
interface Field {
  type: TypeRef;
}
type Def = { kind: "object"; fields: Record<string, Field> } | { kind: "enum"; values: string[] } | { kind: "union"; members: string[] } | { kind: "scalar" };
export interface Selection {
  /** Response key (the alias, else the field name). */
  key: string;
  name: string;
  children?: Selection[];
  /** `... on T` inline fragments and `...Name` spreads are flattened into `children` with this set: the fields are optional. */
  optional?: boolean;
}
export interface GqlOperation {
  name: string;
  kind: "query" | "mutation" | "subscription";
  selection: Selection[];
}
export interface GqlDocument {
  schema: Record<string, Def>;
  operations: GqlOperation[];
}

function tokenize(src: string): string[] {
  const out: string[] = [];
  const re = /"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|#[^\n]*|\.\.\.|[A-Za-z_]\w*|-?\d[\w.]*|[{}()[\]:!=@|&$,]/g;
  for (const m of src.matchAll(re)) if (!m[0].startsWith("#") && m[0] !== ",") out.push(m[0]);
  return out;
}

export function parseGraphql(src: string): GqlDocument {
  const t = tokenize(src);
  let i = 0;
  const schema: Record<string, Def> = {};
  const operations: GqlOperation[] = [];
  const fragments: Record<string, Selection[]> = {};
  const skipBalanced = (open: string, close: string) => {
    let depth = 0;
    do {
      if (t[i] === open) depth++;
      else if (t[i] === close) depth--;
      i++;
    } while (depth > 0 && i < t.length);
  };
  const skipDirectives = () => {
    while (t[i] === "@") {
      i += 2;
      if (t[i] === "(") skipBalanced("(", ")");
    }
  };
  const typeRef = (): TypeRef => {
    if (t[i] === "[") {
      i++;
      const inner = typeRef();
      i++; // ]
      const nonNull = t[i] === "!" ? (i++, true) : false;
      return inner && { name: inner.name, list: true, itemNonNull: inner.nonNull, nonNull };
    }
    const name = t[i++]!;
    const nonNull = t[i] === "!" ? (i++, true) : false;
    return { name, list: false, itemNonNull: false, nonNull };
  };
  const selectionSet = (): Selection[] => {
    const out: Selection[] = [];
    i++; // {
    while (i < t.length && t[i] !== "}") {
      if (t[i] === "...") {
        i++;
        if (t[i] === "on") {
          i += 2;
          skipDirectives();
          for (const s of selectionSet()) out.push({ ...s, optional: true });
        } else if (t[i] === "{") for (const s of selectionSet()) out.push({ ...s, optional: true });
        else {
          const name = t[i++]!;
          skipDirectives();
          out.push({ key: `...${name}`, name: `...${name}` });
        }
        continue;
      }
      let name = t[i++]!;
      const key = name;
      if (t[i] === ":") {
        i++;
        name = t[i++]!;
      }
      if (t[i] === "(") skipBalanced("(", ")");
      skipDirectives();
      out.push(t[i] === "{" ? { key, name, children: selectionSet() } : { key, name });
    }
    i++; // }
    return out;
  };
  while (i < t.length) {
    const word = t[i++]!;
    if (word === "extend") continue;
    if ((word === "type" || word === "interface" || word === "input") && t[i + 1] !== undefined) {
      const name = t[i++]!;
      while (t[i] !== "{" && i < t.length) i++;
      i++;
      const fields: Record<string, Field> = {};
      while (i < t.length && t[i] !== "}") {
        const fname = t[i++]!;
        if (t[i] === "(") skipBalanced("(", ")");
        if (t[i] === ":") {
          i++;
          fields[fname] = { type: typeRef() };
          if (t[i] === "=") i += 2; // default value
          skipDirectives();
        }
      }
      i++;
      const prev = schema[name];
      schema[name] = { kind: "object", fields: { ...(prev?.kind === "object" ? prev.fields : {}), ...fields } };
    } else if (word === "enum") {
      const name = t[i++]!;
      skipDirectives();
      const values: string[] = [];
      i++;
      while (i < t.length && t[i] !== "}") values.push(t[i++]!);
      i++;
      schema[name] = { kind: "enum", values };
    } else if (word === "union") {
      const name = t[i++]!;
      const members: string[] = [];
      if (t[i] === "=") i++;
      while (t[i] === "|" || /^[A-Za-z_]/.test(t[i] ?? "")) members.push(...(t[i] === "|" ? (i++, []) : [t[i++]!]));
      schema[name] = { kind: "union", members };
    } else if (word === "scalar") schema[t[i++]!] = { kind: "scalar" };
    else if (word === "fragment") {
      const name = t[i++]!;
      i += 2; // on T
      skipDirectives();
      fragments[name] = selectionSet();
    } else if (word === "query" || word === "mutation" || word === "subscription" || word === "{") {
      if (word === "{") i--;
      const name = /^[A-Za-z_]/.test(t[i] ?? "") && t[i] !== "{" ? t[i++]! : "";
      if (t[i] === "(") skipBalanced("(", ")");
      skipDirectives();
      if (t[i] !== "{") continue;
      const selection = selectionSet();
      if (name) operations.push({ name, kind: word === "{" ? "query" : word, selection });
    } else if (word === "schema") {
      while (t[i] !== "{" && i < t.length) i++;
      skipBalanced("{", "}");
    }
  }
  // Inline the named fragments (once deep enough to stop recursion).
  const inline = (sel: Selection[], depth = 0): Selection[] =>
    sel.flatMap((s) =>
      s.name.startsWith("...")
        ? depth < 6
          ? inline(fragments[s.name.slice(3)] ?? [], depth + 1).map((f) => ({ ...f, optional: true }))
          : []
        : [{ ...s, ...(s.children ? { children: inline(s.children, depth) } : {}) }],
    );
  for (const op of operations) op.selection = inline(op.selection);
  return { schema, operations };
}

const SCALARS: Record<string, Shape> = {
  String: { type: "string" },
  ID: { type: "string" },
  Int: { type: "number" },
  Float: { type: "number" },
  Boolean: { type: "boolean" },
};

function wrap(ref: NonNullable<TypeRef>, inner: Shape): Shape {
  let s: Shape = ref.list ? { type: "array", items: ref.itemNonNull ? inner : unionOf([inner, { type: "null" }]) } : inner;
  if (!ref.nonNull) s = unionOf([s, { type: "null" }]);
  return s;
}

function selectionShape(schema: Record<string, Def>, typeName: string | undefined, sel: Selection[]): Shape {
  const def = typeName ? schema[typeName] : undefined;
  const props: Record<string, Shape> = {};
  const optional: string[] = [];
  const fieldsOf = (n: string | undefined): Record<string, Field> => {
    const d = n ? schema[n] : undefined;
    return d?.kind === "object" ? d.fields : {};
  };
  const all = def?.kind === "union" ? Object.assign({}, ...def.members.map(fieldsOf)) : fieldsOf(typeName);
  for (const s of sel) {
    if (s.name === "__typename") {
      props[s.key] = { type: "string" };
      continue;
    }
    const ref = all[s.name]?.type ?? null;
    const target = ref && schema[ref.name];
    let leaf: Shape;
    if (s.children) leaf = selectionShape(schema, ref?.name, s.children);
    else if (ref && SCALARS[ref.name]) leaf = SCALARS[ref.name]!;
    else if (target?.kind === "enum") leaf = { type: "enum", values: target.values };
    else leaf = { type: "any" };
    props[s.key] = ref && (leaf.type !== "any" || s.children) ? wrap(ref, leaf) : leaf;
    if (s.optional) optional.push(s.key);
  }
  return objectOf(props, optional);
}

/** The shape of an operation's `data` against the schema (a field the schema doesn't know is `any`). */
export function operationShape(doc: GqlDocument, op: GqlOperation): Shape {
  const root = op.kind === "query" ? "Query" : op.kind === "mutation" ? "Mutation" : "Subscription";
  return selectionShape(doc.schema, root, op.selection);
}
