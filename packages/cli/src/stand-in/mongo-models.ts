/**
 * What an app keeps in its MongoDB, read from its code, as the database itself knows no shapes: Mongoose schemas, a Prisma
 * schema, or the type a document is given. `fill.ts` makes the documents from it.
 */
import { readFileSync } from "node:fs";
import type { SampleShape } from "@inspa/data/node";
import type ts from "typescript";

type Shape = SampleShape["shape"];
export interface MongoField {
  name: string;
  /** As in `fill.ts`, and `oid` (an id) and `oids` (a list of them). */
  kind: string;
  choices?: string[];
  /** For `object` and `list`: what is in it. */
  shape?: Shape;
  required: boolean;
  hasDefault: boolean;
  unique: boolean;
  /** The model an id is of. */
  to?: string;
  /** The type it is written as, when that is one of the app's own. */
  of?: string;
  /** Appwrite: the other thing itself is found in its place, not its id. */
  whole?: boolean;
  /** Null when there is none, rather than left out: `parent: Post | null`. */
  orNull?: boolean;
}
export interface MongoModel {
  model: string;
  collection: string;
  fields: MongoField[];
  /** Firestore: the collection whose documents each have one of these. */
  under?: string;
}

const SAME =
  /^(?:advice|energy|excretion|digestion|cooperation|health|justice|labour|machinery|equipment|information|pollution|sewage|paper|money|species|series|rain|rice|fish|sheep|moose|deer|news|expertise|status|media)$/;
const MANY: Array<[RegExp, string]> = [
  [/human$/, "humans"],
  [/(m)an$/, "$1en"],
  [/(pe)rson$/, "$1ople"],
  [/(child)$/, "$1ren"],
  [/^(ox)$/, "$1en"],
  [/(ax|test)is$/, "$1es"],
  [/(octop|vir)us$/, "$1i"],
  [/(alias|status)$/, "$1es"],
  [/(bu)s$/, "$1ses"],
  [/(buffal|tomat|potat)o$/, "$1oes"],
  [/([ti])um$/, "$1a"],
  [/sis$/, "ses"],
  [/(?:([^f])fe|([lr])f)$/, "$1$2ves"],
  [/([^aeiouy]|qu)y$/, "$1ies"],
  [/(x|ch|ss|sh)$/, "$1es"],
  [/(matr|vert|ind)(?:ix|ex)$/, "$1ices"],
  [/(m|l)ouse$/, "$1ice"],
  [/(quiz)$/, "$1zes"],
  [/s$/, "s"],
  [/([^a-z])$/, "$1"],
  [/$/, "s"],
];
/** The collection Mongoose keeps a model in. */
export function collectionOf(model: string): string {
  const low = model.toLowerCase();
  if (SAME.test(low)) return low;
  const rule = MANY.find(([re]) => re.test(low))!;
  return low.replace(rule[0], rule[1]);
}

// ── Prisma ──

const PRISMA: Record<string, string> = {
  String: "text",
  Int: "int",
  BigInt: "int",
  Float: "number",
  Decimal: "number",
  Boolean: "bool",
  DateTime: "time",
  Json: "json",
  Bytes: "other",
};
export function prismaModels(schema: string): MongoModel[] {
  const text = schema.replace(/\/\/[^\n]*/g, "");
  const enums = new Map(
    [...text.matchAll(/\benum\s+(\w+)\s*\{([^}]*)\}/g)].map((m) => [
      m[1]!,
      m[2]!
        .split("\n")
        .map((l) => /^\s*(\w+)/.exec(l)?.[1] ?? "")
        .filter(Boolean),
    ]),
  );
  return [...text.matchAll(/\bmodel\s+(\w+)\s*\{([^}]*)\}/g)].map((m) => {
    const lines = m[2]!.split("\n").map((l) => l.trim());
    /** `authorId` → `User`. */
    const links = new Map<string, string>();
    for (const l of lines) {
      const at = /^\w+\s+(\w+)(?:\[\])?\??\s.*@relation\([^)]*fields:\s*\[(\w+)\]/.exec(l);
      if (at) links.set(at[2]!, at[1]!);
    }
    const fields = lines.flatMap((l): MongoField[] => {
      const f = /^(\w+)\s+(\w+)(\[\])?(\?)?(.*)$/.exec(l);
      if (!f) return [];
      const [, name, type, many, maybe, rest] = f as unknown as [string, string, string, string?, string?, string?];
      const words = enums.get(type);
      if (!PRISMA[type] && !words) return []; // another model: the ids are what is kept
      const oid = /@db\.ObjectId/.test(rest ?? "");
      const kept = /@map\("([^"]+)"\)/.exec(rest ?? "")?.[1] ?? name;
      const to = links.get(name) ?? (many && oid ? name.replace(/Ids?$/, "").replace(/^./, (c) => c.toUpperCase()) : undefined);
      return [
        {
          name: kept,
          kind: oid ? (many ? "oids" : "oid") : many ? "list" : words ? "enum" : PRISMA[type]!,
          ...(words ? { choices: words } : {}),
          ...(many && !oid ? { shape: { type: "array", items: { type: type === "Int" || type === "Float" ? "number" : "string" } } as Shape } : {}),
          required: !maybe,
          hasDefault: /@default|@updatedAt/.test(rest ?? "") && kept !== "_id" && type !== "DateTime",
          unique: /@unique/.test(rest ?? ""),
          ...(to ? { to } : {}),
        },
      ];
    });
    return { model: m[1]!, collection: /@@map\("([^"]+)"\)/.exec(m[2]!)?.[1] ?? m[1]!, fields };
  });
}

// ── Mongoose, and types ──

/** What a collection is about, from what the app calls its id: `NEXT_PUBLIC_PATIENT_COLLECTION_ID`, `usersTableId`. */
export function collectionWord(name: string): string {
  const words = name
    .replace(/([a-z\d])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z\d]+/)
    .filter((w) => w && !/^(?:next|public|vite|expo|react|app|nuxt|appwrite|collections?|tables?|id|name|db|database|env|config)$/.test(w));
  return words.length ? collectionOf(words.join("_")) : "";
}

/** The models in `files`: `new Schema({ … })` given to `model("Name", …)`, else the types of documents that `collection("name")` is asked for. */
export async function codeModels(files: readonly string[], learnt: { prefs?: MongoField[] } = {}): Promise<MongoModel[]> {
  const { default: ts } = await import("typescript");
  const schemas = new Map<string, { fields: MongoField[]; collection?: string }>();
  const types = new Map<string, ts.TypeElement[]>();
  /** `type Status = "open" | "done"`. */
  const others = new Map<string, ts.TypeNode>();
  /** Texts by the name they are given: `const usersCollection = "users"`, `{ usersCollection: "users" }`. */
  const texts = new Map<string, string>();
  /** Appwrite: what is asked for, as the code calls it, and what is written there. */
  const called = new Map<string, string>();
  const listed: Array<{ named: ts.Expression; fields: MongoField[]; column?: boolean }> = [];
  const models: Array<{ model: string; schema: ts.Expression; collection?: string; from: string }> = [];
  const asked = new Map<string, string | undefined>();
  /** Firestore: the collection each one is under, and what the app writes in it. */
  const under = new Map<string, string>();
  const wrote = new Map<string, MongoField[]>();
  let mongoose = false;

  const textOf = (e: ts.Node | undefined) => (e && ts.isStringLiteralLike(e) ? e.text : undefined);
  const nameOf = (e: ts.Node): string => (ts.isPropertyAccessExpression(e) ? e.name.text : ts.isIdentifier(e) ? e.text : "");
  const prop = (o: ts.ObjectLiteralExpression, name: string) =>
    o.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && nameOf(p.name) === name)?.initializer;
  const bare = (e: ts.Expression): ts.Expression =>
    ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression(e) ? bare(e.expression) : e;
  const isSchema = (e: ts.Expression): e is ts.NewExpression => ts.isNewExpression(e) && /^(?:\w*Schema)$/.test(nameOf(e.expression));
  const KINDS: Record<string, string> = {
    String: "text",
    Number: "number",
    Boolean: "bool",
    Date: "time",
    ObjectId: "oid",
    ObjectID: "oid",
    Decimal128: "number",
    Timestamp: "time",
    FieldValue: "time",
    Mixed: "json",
    Map: "json",
    Buffer: "other",
    BigInt: "int",
    Int32: "int",
    Double: "number",
    UUID: "uuid",
    string: "text",
    number: "number",
    boolean: "bool",
    date: "time",
  };
  /** `consts`: words kept apart from the schema (`enum: ROLES`). */
  const words = (e: ts.Expression | undefined, file: ts.SourceFile): string[] | undefined => {
    if (!e) return undefined;
    const at = bare(e);
    if (ts.isArrayLiteralExpression(at)) {
      const all = at.elements.map(textOf);
      return all.length && all.every((w) => w !== undefined) ? (all as string[]) : undefined;
    }
    if (ts.isObjectLiteralExpression(at)) return words(prop(at, "values"), file);
    if (!ts.isIdentifier(at)) return undefined;
    for (const s of file.statements)
      if (ts.isVariableStatement(s))
        for (const d of s.declarationList.declarations) if (nameOf(d.name) === at.text && d.initializer) return words(d.initializer, file);
    return undefined;
  };
  type Kind = Pick<MongoField, "kind"> & Partial<MongoField>;
  const shapeOf = (k: Kind): Shape =>
    k.shape ??
    ((k.choices
      ? { type: "enum", values: k.choices }
      : { type: ({ number: "number", int: "number", bool: "boolean" } as Record<string, string>)[k.kind] ?? "string" }) as Shape);
  const objectOf = (fields: MongoField[]): Shape =>
    ({
      type: "object",
      props: Object.fromEntries(fields.filter((f) => f.kind !== "json" && f.kind !== "other").map((f) => [f.name, shapeOf(f)])),
      required: fields.filter((f) => f.required).map((f) => f.name),
    }) as Shape;
  const kindOf = (given: ts.Expression, file: ts.SourceFile): Kind => {
    const e = bare(given);
    if (isSchema(e)) return { kind: "object", shape: objectOf(fieldsOf(e.arguments?.[0], file)) };
    if (ts.isArrayLiteralExpression(e)) {
      const one: Kind = e.elements[0] ? kindOf(e.elements[0], file) : { kind: "text" };
      if (one.kind === "oid") return { kind: "oids", ...(one.to ? { to: one.to } : {}) };
      return { kind: "list", shape: { type: "array", items: shapeOf(one) } as Shape };
    }
    if (ts.isObjectLiteralExpression(e)) {
      const type = prop(e, "type");
      // `type` can be a field of its own: `{ type: { type: String }, … }`.
      if (type && !(ts.isObjectLiteralExpression(bare(type)) && prop(bare(type) as ts.ObjectLiteralExpression, "type"))) {
        const k = kindOf(type, file);
        const to = textOf(prop(e, "ref"));
        const choices = words(prop(e, "enum"), file);
        const must = prop(e, "required");
        const yes = (x: ts.Expression | undefined) => !!x && x.kind !== ts.SyntaxKind.FalseKeyword;
        return {
          ...k,
          ...(to ? { to } : {}),
          ...(choices && k.kind === "text" ? { kind: "enum", choices } : {}),
          required: yes(must),
          hasDefault: !!prop(e, "default"),
          unique: yes(prop(e, "unique")),
        };
      }
      return e.properties.length ? { kind: "object", shape: objectOf(fieldsOf(e, file)) } : { kind: "json" };
    }
    const text = textOf(e);
    const known = KINDS[text ?? nameOf(e)];
    if (known) return { kind: known };
    const other = ts.isIdentifier(e) && schemas.get(e.text);
    return other ? { kind: "object", shape: objectOf(other.fields) } : { kind: "json" };
  };
  const fieldsOf = (given: ts.Expression | undefined, file: ts.SourceFile): MongoField[] => {
    const e = given && bare(given);
    if (!e || !ts.isObjectLiteralExpression(e)) return [];
    return e.properties.flatMap((p) => {
      if (!ts.isPropertyAssignment(p)) return [];
      const name = textOf(p.name) ?? nameOf(p.name);
      return name ? [{ required: false, hasDefault: false, unique: false, ...kindOf(p.initializer, file), name }] : [];
    });
  };
  const fromType = (t: ts.TypeNode | undefined, depth = 0): Kind => {
    if (!t) return { kind: "json" };
    if (ts.isArrayTypeNode(t)) {
      const one = fromType(t.elementType, depth);
      return one.kind === "oid" ? { kind: "oids" } : { kind: "list", shape: { type: "array", items: shapeOf(one) } as Shape };
    }
    if (ts.isUnionTypeNode(t)) {
      const real = t.types.filter(
        (x) => x.kind !== ts.SyntaxKind.UndefinedKeyword && !(ts.isLiteralTypeNode(x) && x.literal.kind === ts.SyntaxKind.NullKeyword),
      );
      const orNull = t.types.some((x) => ts.isLiteralTypeNode(x) && x.literal.kind === ts.SyntaxKind.NullKeyword);
      const choices = real.map((x) => (ts.isLiteralTypeNode(x) ? textOf(x.literal) : undefined));
      const one: Kind = choices.length && choices.every((c) => c !== undefined) ? { kind: "enum", choices: choices as string[] } : fromType(real[0], depth);
      return orNull ? { ...one, orNull } : one;
    }
    if (t.kind === ts.SyntaxKind.StringKeyword) return { kind: "text" };
    if (t.kind === ts.SyntaxKind.NumberKeyword) return { kind: "number" };
    if (t.kind === ts.SyntaxKind.BooleanKeyword) return { kind: "bool" };
    if (ts.isTypeLiteralNode(t)) return { kind: "object", shape: objectOf(membersOf(t.members, depth + 1)) };
    if (ts.isTypeReferenceNode(t)) {
      const name = ts.isQualifiedName(t.typeName) ? t.typeName.right.text : t.typeName.text;
      if (name === "Array" && t.typeArguments?.[0]) return fromType(ts.factory.createArrayTypeNode(t.typeArguments[0]), depth);
      if (KINDS[name]) return { kind: KINDS[name] };
      const other = depth < 3 && types.get(name);
      if (other) return { kind: "object", shape: objectOf(membersOf(other, depth + 1)), of: name };
      const alias = depth < 3 && others.get(name);
      if (alias) return fromType(alias, depth + 1);
    }
    return { kind: "json" };
  };
  const membersOf = (all: readonly ts.TypeElement[], depth = 0): MongoField[] =>
    all.flatMap((m) =>
      ts.isPropertySignature(m)
        ? [
            {
              hasDefault: false,
              unique: false,
              ...fromType(m.type, depth),
              required: !m.questionToken && !(fromType(m.type, depth) as Partial<MongoField>).orNull,
              name: textOf(m.name) ?? nameOf(m.name),
            },
          ]
        : [],
    );

  /** Where in Firestore a call goes: `collection(db, "users", id, "posts")`, `doc(db, `users/${id}`)`. */
  const placeOf = (n: ts.Expression): { name: string; under?: string } | null => {
    if (!ts.isCallExpression(n) || !/^(?:collection|doc|collectionGroup)$/.test(nameOf(n.expression)) || n.arguments.length < 2) return null;
    const parts = n.arguments.slice(1).flatMap((a) => {
      if (ts.isStringLiteralLike(a)) return a.text.split("/").filter(Boolean);
      if (ts.isTemplateExpression(a)) return [a.head.text, ...a.templateSpans.map((x) => `*${x.literal.text}`)].join("").split("/").filter(Boolean);
      return ["*"];
    });
    const last = nameOf(n.expression) === "doc" && parts.length % 2 === 0 ? parts.length - 2 : parts.length - 1;
    const name = parts[last];
    const over = parts[last - 2];
    return name && /^\w[\w-]*$/.test(name) ? { name, ...(over && /^\w[\w-]*$/.test(over) ? { under: over } : {}) } : null;
  };
  /** What kind of thing is written: by what it is, else by what it is called. */
  const written = (o: ts.ObjectLiteralExpression): MongoField[] =>
    o.properties.flatMap((p): MongoField[] => {
      const name = p.name && (textOf(p.name) ?? nameOf(p.name));
      if (!name) return [];
      const v = ts.isPropertyAssignment(p) ? bare(p.initializer) : undefined;
      const kind =
        v && (ts.isStringLiteralLike(v) || ts.isTemplateExpression(v))
          ? "text"
          : v && (v.kind === ts.SyntaxKind.TrueKeyword || v.kind === ts.SyntaxKind.FalseKeyword)
            ? "bool"
            : (v && ts.isNumericLiteral(v)) || /(?:count|price|total|amount|quantity|rating|number|age|likes|views)$/i.test(name)
              ? "number"
              : (v &&
                    ((ts.isCallExpression(v) && /serverTimestamp|now/.test(nameOf(v.expression))) ||
                      (ts.isNewExpression(v) && /Date|Timestamp/.test(nameOf(v.expression))))) ||
                  /(?:At|_at|[dD]ate|[tT]imestamp)$/.test(name)
                ? "time"
                : v && ts.isArrayLiteralExpression(v)
                  ? "list"
                  : v && ts.isObjectLiteralExpression(v)
                    ? "object"
                    : /^(?:is|has)[A-Z_]/.test(name)
                      ? "bool"
                      : "text";
      const shape =
        kind === "list"
          ? ({ type: "array", items: { type: "string" } } as Shape)
          : kind === "object"
            ? objectOf(written(v as ts.ObjectLiteralExpression))
            : undefined;
      return [{ name, kind, required: true, hasDefault: false, unique: false, ...(shape ? { shape } : {}) }];
    });

  /** `databases.listDocuments(db, users, …)`, and as it is told by name since Appwrite 1.8: `tables.listRows({ databaseId, tableId, … })`. */
  const appwriteCall = (n: ts.CallExpression, called: string): (typeof listed)[number] | null => {
    const column = /^create(\w+)(?:Attribute|Column)$/.exec(called)?.[1];
    if (!column && !/^(?:list|get|create|update|upsert|delete)(?:Document|Row)s?$/.test(called)) return null;
    const first = n.arguments[0] && bare(n.arguments[0]);
    const byName = first && ts.isObjectLiteralExpression(first) ? first : undefined;
    const of = (name: string) => byName && prop(byName, name);
    const named = byName ? (of("collectionId") ?? of("tableId")) : n.arguments[1];
    if (!named) return null;
    if (column) {
      const key = textOf(byName ? of("key") : n.arguments[2]);
      const list =
        (byName ? of("array") : n.arguments.at(-1))?.kind === ts.SyntaxKind.TrueKeyword && (!!byName || n.arguments.length >= (column === "Enum" ? 7 : 6));
      const kind = { Boolean: "bool", Integer: "int", Float: "number", Datetime: "time" }[column] ?? "text";
      const must = (byName ? of("required") : n.arguments[column === "String" || column === "Enum" ? 4 : 3])?.kind === ts.SyntaxKind.TrueKeyword;
      const choices = column === "Enum" ? words(byName ? of("elements") : n.arguments[3], n.getSourceFile()) : undefined;
      const one = choices ? { kind: "enum", choices } : { kind };
      const field = {
        name: key ?? "",
        required: must,
        hasDefault: false,
        unique: false,
        ...(list ? { kind: "list", shape: { type: "array", items: shapeOf(one) } as Shape } : one),
      };
      return { named: bare(named), fields: key ? [field] : [], column: true };
    }
    const data = byName ? of("data") : n.arguments[3];
    const given = data && bare(data);
    return { named: bare(named), fields: given && ts.isObjectLiteralExpression(given) ? written(given) : [] };
  };

  for (const file of files) {
    let code: string;
    try {
      code = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (code.length > 300_000 || !/Schema|mongo|\bcollection\b|\bdoc\(|interface\s|type\s|appwrite|databases/i.test(code)) continue;
    const at = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : undefined);
    if (/from\s+["']mongoose|require\(\s*["']mongoose/.test(code)) mongoose = true;
    const visit = (n: ts.Node): void => {
      if (ts.isInterfaceDeclaration(n)) types.set(n.name.text, [...n.members]);
      if (ts.isTypeAliasDeclaration(n)) {
        // `Models.Document & { … }` too.
        const parts = (ts.isIntersectionTypeNode(n.type) ? [...n.type.types] : [n.type]).filter(ts.isTypeLiteralNode);
        if (parts.length)
          types.set(
            n.name.text,
            parts.flatMap((t) => [...t.members]),
          );
        else others.set(n.name.text, n.type);
      }
      if (ts.isVariableDeclaration(n) || ts.isPropertyAssignment(n)) {
        const text = n.initializer && textOf(bare(n.initializer));
        if (text && /collection|table/i.test(nameOf(n.name))) texts.set(nameOf(n.name), text);
      }
      if (ts.isVariableDeclaration(n) && n.initializer && isSchema(bare(n.initializer)) && /mongoose/.test(code)) {
        const made = bare(n.initializer) as ts.NewExpression;
        const options = made.arguments?.[1] && bare(made.arguments[1]);
        const fields = fieldsOf(made.arguments?.[0], at);
        const given = options && ts.isObjectLiteralExpression(options) ? options : undefined;
        if (given && prop(given, "timestamps"))
          for (const name of ["createdAt", "updatedAt"])
            if (!fields.some((f) => f.name === name)) fields.push({ name, kind: "time", required: true, hasDefault: false, unique: false });
        const own = given && textOf(prop(given, "collection"));
        schemas.set(nameOf(n.name), { fields, ...(own ? { collection: own } : {}) });
      }
      if (ts.isCallExpression(n)) {
        const called = nameOf(n.expression);
        const name = textOf(n.arguments[0]);
        const appwrite = appwriteCall(n, called);
        if (appwrite) listed.push(appwrite);
        if (called === "model" && name && n.arguments[1]) {
          const own = textOf(n.arguments[2]);
          models.push({ model: name, schema: bare(n.arguments[1]), from: file, ...(own ? { collection: own } : {}) });
        }
        const place = placeOf(n);
        if (place) {
          asked.set(place.name, asked.get(place.name));
          if (place.under) under.set(place.name, place.under);
        }
        const given = /^(?:addDoc|setDoc)$/.test(called) && n.arguments[0] && n.arguments[1] && bare(n.arguments[1]);
        const to = given && placeOf(n.arguments[0]!);
        if (to && ts.isObjectLiteralExpression(given)) wrote.set(to.name, [...(wrote.get(to.name) ?? []), ...written(given)]);
        if (called === "collection" && name && !asked.get(name)) {
          const t = n.typeArguments?.[0];
          asked.set(name, t && ts.isTypeReferenceNode(t) && ts.isIdentifier(t.typeName) ? t.typeName.text : undefined);
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(at);
  }
  // What the app says a thing has goes before what it is seen to write.
  for (const { named, fields } of listed.sort((a, b) => Number(!!b.column) - Number(!!a.column))) {
    // `process.env.USERS_ID!`
    const at = ts.isNonNullExpression(named) ? named.expression : named;
    const id = textOf(at) ?? texts.get(nameOf(at));
    const word = collectionWord(id && /^[a-z][a-z_-]*$/i.test(id) ? id : nameOf(at));
    if (!word) continue;
    if (id && id !== word) called.set(id, word);
    asked.set(id ?? word, asked.get(id ?? word));
    wrote.set(id ?? word, [...(wrote.get(id ?? word) ?? []), ...fields]);
  }
  learnt.prefs = membersOf([...types].find(([name]) => /^\w*Pref(?:erence)?s$/.test(name))?.[1] ?? []);
  const out: MongoModel[] = [];
  for (const m of models) {
    const schema = ts.isIdentifier(m.schema)
      ? schemas.get(m.schema.text)
      : isSchema(m.schema)
        ? { fields: fieldsOf(m.schema.arguments?.[0], m.schema.getSourceFile()), collection: undefined }
        : undefined;
    if (schema?.fields.length && !out.some((x) => x.model === m.model))
      out.push({ model: m.model, collection: m.collection ?? schema.collection ?? collectionOf(m.model), fields: schema.fields });
  }
  if (!mongoose || !out.length)
    for (const [name, given] of asked) {
      const type =
        given ??
        [...types.keys()].find(
          (t) =>
            collectionOf(t.replace(/^I(?=[A-Z])/, "").replace(/(?:Props|Type|Doc(?:ument)?|Model|Schema|Data|Entity|Record)$/, "")) ===
            (called.get(name) ?? name).toLowerCase(),
        );
      const own = (type ? membersOf(types.get(type) ?? []) : []).concat(wrote.get(name) ?? []);
      const fields = own.filter((f, i) => own.findIndex((x) => x.name === f.name) === i);
      const over = under.get(name);
      if (fields.length) out.push({ model: type ?? name, collection: name, fields, ...(over ? { under: over } : {}) });
    }
  for (const m of out) {
    // Every document has one; a class or a schema may not say so.
    if (!m.fields.some((f) => f.name === "_id")) m.fields.unshift({ name: "_id", kind: "oid", required: true, hasDefault: false, unique: false });
    else for (const f of m.fields) if (f.name === "_id") f.required = true;
  }
  return out;
}

/** The same for Firestore, whose documents have a name and no ids inside: which text is another's name is told by what it is called. */
export function firestoreModels(described: readonly MongoModel[]): MongoModel[] {
  const field = (name: string, kind = "text"): MongoField => ({ name, kind, required: true, hasDefault: false, unique: false });
  // `users/1/posts/2` where the code never says what is in a user.
  const over = [...new Set(described.flatMap((m) => m.under ?? []))].filter((n) => !described.some((m) => m.collection === n));
  const found = [
    ...described,
    ...over.map((n): MongoModel => {
      const person = /user|profile|member|account/i.test(n);
      return { model: n, collection: n, fields: person ? [field("uid"), field("displayName"), field("email"), field("createdAt", "time")] : [field("name")] };
    }),
  ];
  const people = found.find((m) => /^(?:users?|profiles?|members|accounts)$/i.test(m.collection));
  return found.map((m) => ({
    ...m,
    fields: [
      { name: "id", kind: "text", required: true, hasDefault: false, unique: false },
      ...m.fields
        .filter((f) => f.name !== "id" && f.name !== "_id")
        .map((f): MongoField => {
          if (f.kind !== "text") return f;
          const word = /^(.+?)_?id$/i.exec(f.name)?.[1]?.toLowerCase();
          const to =
            m !== people && people && /^(?:created_?by|(?:user|author|creator|owner|sender|seller|customer)_?(?:u?id)|uid|author|owner|creator)$/i.test(f.name)
              ? people
              : word && found.find((x) => x !== m && (x.collection.toLowerCase() === collectionOf(word) || x.model.toLowerCase() === word));
          return to ? { ...f, to: to.collection } : f;
        }),
    ],
  }));
}

/** The collections Auth.js keeps people and their sessions in, when the app leaves that to it. */
export const authModels = (): MongoModel[] => {
  const field = (name: string, kind: string, more: Partial<MongoField> = {}): MongoField => ({
    name,
    kind,
    required: true,
    hasDefault: false,
    unique: false,
    ...more,
  });
  return [
    {
      model: "User",
      collection: "users",
      fields: [field("_id", "oid"), field("name", "text"), field("email", "text", { unique: true }), field("image", "text", { required: false })],
    },
    {
      model: "Session",
      collection: "sessions",
      fields: [field("_id", "oid"), field("sessionToken", "text"), field("userId", "oid", { to: "User" }), field("expires", "time")],
    },
  ];
};
