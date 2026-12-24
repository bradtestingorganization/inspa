/**
 * The shape finder (DA-5, "Shapes: what fixtures are checked against"): every call the app's screens make and the
 * shape each expects, from the best source there is: OpenAPI > GraphQL > zod/valibot > TypeScript types > Usage.
 * The app's code is only read, never changed.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { walkProjectFiles } from "@inspa/core";
import type { ShapeSource } from "@inspa/protocol";
import ts = require("typescript");
import { fixtureStem } from "../codec.js";
import { type Shape } from "../shape.js";
import { shapeHash } from "../shape-hash.js";
import { type Candidate, comparedWords, findCalls, readFields } from "./calls.js";
import { operationShape, parseGraphql } from "./graphql.js";
import { isOpenApi, openApiShapes } from "./openapi.js";

export interface FoundShape {
  /** The fixture stem, the manifest key: `GET api.invoices`, `gql.GetCustomers`, `trpc.invoices.list`. */
  key: string;
  shape: Shape;
  source: ShapeSource;
  /** `shapeHash(shape)`. */
  hash: string;
}
export interface ShapeReport {
  shapes: FoundShape[];
  /** Calls found with no shape from any source (the agent can write the fixture, but nothing checks it). */
  unresolved: string[];
  /** What the app compares its fields to (`status` → `paid`, `due`), for values that fit. */
  words: Record<string, string[]>;
}

const RANK: Record<ShapeSource["kind"], number> = { openapi: 0, graphql: 1, zod: 2, typescript: 3, usage: 4 };
const norm = (key: string) => key.replace(/\[[^\]]*\]/g, "[]");
const rel = (root: string, f: string) => path.relative(root, f).split(path.sep).join("/");
const read = (f: string): string => {
  try {
    return readFileSync(f, "utf8");
  } catch {
    return "";
  }
};
const singular = (w: string) => (/ies$/.test(w) ? `${w.slice(0, -3)}y` : /(?:ss|us)$/.test(w) ? w : w.replace(/s$/, ""));

export function findShapes(root: string): ShapeReport {
  const byKey = new Map<string, { key: string; called: boolean; path?: string; candidates: Candidate[] }>();
  const entry = (key: string) => {
    const n = norm(key);
    let e = byKey.get(n);
    if (!e) byKey.set(n, (e = { key, called: false, candidates: [] }));
    return e;
  };

  // Calls in the source (and the types, schemas and documents they use).
  const { calls, files } = findCalls(root);
  for (const call of calls) {
    const e = entry(call.key);
    if (!e.called) e.key = call.key; // the app's own parameter names win over the spec's
    e.called = true;
    e.candidates.push(...call.candidates);
  }

  // OpenAPI files in the repo (json only: see the README's limits).
  for (const file of walkProjectFiles(root)) {
    if (!/(?:^|[\\/])(?:openapi|swagger)[^\\/]*\.json$/i.test(file)) continue;
    let doc: unknown;
    try {
      doc = JSON.parse(read(file));
    } catch {
      continue;
    }
    if (!isOpenApi(doc)) continue;
    for (const { key, shape } of openApiShapes(doc)) entry(key).candidates.push({ kind: "openapi", shape, ref: rel(root, file) });
  }

  // GraphQL: .graphql files and gql`...` / graphql(`...`) documents in the source.
  const docs: Array<{ text: string; ref: string }> = [];
  for (const file of walkProjectFiles(root)) if (/\.(?:graphql|gql|graphqls)$/.test(file)) docs.push({ text: read(file), ref: rel(root, file) });
  for (const sf of files) {
    const visit = (n: ts.Node) => {
      const tag = ts.isTaggedTemplateExpression(n) ? n.tag : ts.isCallExpression(n) ? n.expression : undefined;
      if (tag && ts.isIdentifier(tag) && /^(?:gql|graphql)$/.test(tag.text)) {
        const t = ts.isTaggedTemplateExpression(n) ? n.template : (n as ts.CallExpression).arguments[0];
        if (t && ts.isNoSubstitutionTemplateLiteral(t)) docs.push({ text: t.text, ref: rel(root, sf.fileName) });
        else if (t && ts.isTemplateExpression(t))
          docs.push({ text: t.head.text + t.templateSpans.map((s) => s.literal.text).join(""), ref: rel(root, sf.fileName) });
        else if (t && ts.isStringLiteralLike(t)) docs.push({ text: t.text, ref: rel(root, sf.fileName) });
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  if (docs.length) {
    const parsed = docs.map((d) => ({ ...d, doc: parseGraphql(d.text) }));
    const schema = Object.assign({}, ...parsed.map((p) => p.doc.schema));
    for (const p of parsed)
      for (const op of p.doc.operations) {
        const e = entry(fixtureStem({ kind: "gql", operation: op.name }));
        e.called = true;
        e.candidates.push({ kind: "graphql", shape: operationShape({ schema, operations: [] }, op), ref: `${p.ref}#${op.name}` });
      }
  }

  // Usage: the fields the components read, for a call nothing else describes.
  for (const e of byKey.values()) {
    if (e.candidates.length || !e.called || !e.key.includes(" ")) continue;
    const last = e.key
      .slice(e.key.indexOf(" ") + 1)
      .split(/[.~]/)
      .filter((s) => s && !s.startsWith("[") && !s.startsWith("_"))
      .pop();
    const name = last && singular(last);
    const one = name ? readFields(files, name) : null;
    if (one)
      e.candidates.push({ kind: "usage", shape: name !== last && !e.key.endsWith("]") ? { type: "array", items: one } : one, ref: `usage of \`${name}\`` });
  }

  const shapes: FoundShape[] = [];
  const unresolved: string[] = [];
  for (const e of [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : 1))) {
    const best = [...e.candidates].sort((a, b) => RANK[a.kind]! - RANK[b.kind]! || Number(!!a.byName) - Number(!!b.byName))[0];
    if (!best) {
      if (e.called) unresolved.push(e.key);
      continue;
    }
    shapes.push({ key: e.key, shape: best.shape, source: { kind: best.kind, ref: best.ref }, hash: shapeHash(best.shape) });
  }
  return { shapes, unresolved, words: comparedWords(files) };
}
