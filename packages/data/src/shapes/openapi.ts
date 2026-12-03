import { fixtureStem } from "../codec.js";
import { objectOf, type Shape, unionOf } from "../shape.js";

type J = Record<string, unknown>;
const isObj = (v: unknown): v is J => !!v && typeof v === "object" && !Array.isArray(v);

/** A JSON Schema (OpenAPI 3 / Swagger 2 flavour) -> Shape. `$ref`s into the same document are followed (depth-limited). */
export function schemaToShape(doc: J, schema: unknown, depth = 0): Shape {
  if (!isObj(schema) || depth > 8) return { type: "any" };
  if (typeof schema.$ref === "string") {
    const target = schema.$ref
      .replace(/^#\//, "")
      .split("/")
      .reduce<unknown>((o, k) => (isObj(o) ? o[k.replace(/~1/g, "/").replace(/~0/g, "~")] : undefined), doc);
    return schemaToShape(doc, target, depth + 1);
  }
  const sub = (s: unknown) => schemaToShape(doc, s, depth + 1);
  let base: Shape;
  if (Array.isArray(schema.enum)) base = { type: "enum", values: schema.enum.filter((v) => ["string", "number", "boolean"].includes(typeof v)) as never };
  else if (Array.isArray(schema.oneOf) || Array.isArray(schema.anyOf)) base = unionOf(((schema.oneOf ?? schema.anyOf) as unknown[]).map(sub));
  else if (Array.isArray(schema.allOf)) {
    const parts = schema.allOf.map(sub);
    const objs = parts.filter((p): p is Extract<Shape, { type: "object" }> => p.type === "object");
    base =
      objs.length === parts.length
        ? { type: "object", props: Object.assign({}, ...objs.map((o) => o.props)), required: [...new Set(objs.flatMap((o) => o.required))].sort() }
        : { type: "any" };
  } else {
    const t = Array.isArray(schema.type) ? schema.type.filter((x) => x !== "null") : schema.type;
    const single = Array.isArray(t) ? (t.length === 1 ? t[0] : undefined) : t;
    if (single === "string" || single === "boolean") base = { type: single };
    else if (single === "number" || single === "integer") base = { type: "number" };
    else if (single === "array") base = { type: "array", items: sub(schema.items) };
    else if (single === "object" || isObj(schema.properties)) {
      const props = Object.fromEntries(Object.entries(isObj(schema.properties) ? schema.properties : {}).map(([k, v]) => [k, sub(v)]));
      const req = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
      const additional = isObj(schema.additionalProperties) ? sub(schema.additionalProperties) : undefined;
      base = objectOf(
        props,
        Object.keys(props).filter((k) => !req.has(k)),
        additional,
      );
    } else base = { type: "any" };
    if (Array.isArray(schema.type) && schema.type.includes("null")) base = unionOf([base, { type: "null" }]);
  }
  return schema.nullable === true ? unionOf([base, { type: "null" }]) : base;
}

export interface OpenApiShape {
  key: string;
  shape: Shape;
}

/** True for a parsed JSON document that is an OpenAPI 3 or Swagger 2 file. */
export const isOpenApi = (doc: unknown): doc is J => isObj(doc) && (typeof doc.openapi === "string" || typeof doc.swagger === "string") && isObj(doc.paths);

/** The success response shape of every operation: keys are fixture stems (`GET api.invoices.[id]`). */
export function openApiShapes(doc: J): OpenApiShape[] {
  const server = Array.isArray(doc.servers) && isObj(doc.servers[0]) && typeof doc.servers[0].url === "string" ? doc.servers[0].url : "";
  const prefix = (typeof doc.basePath === "string" ? doc.basePath : server.replace(/^[a-z]+:\/\/[^/]*/i, "")).replace(/\/+$/, "");
  const out: OpenApiShape[] = [];
  for (const [p, item] of Object.entries(doc.paths as J)) {
    if (!isObj(item)) continue;
    for (const method of ["get", "post", "put", "patch", "delete"]) {
      const op = item[method];
      if (!isObj(op) || !isObj(op.responses)) continue;
      const code = Object.keys(op.responses)
        .filter((c) => /^2\d\d$/.test(c) || c === "default")
        .sort()[0];
      const res = code ? op.responses[code] : undefined;
      if (!isObj(res)) continue;
      const content = isObj(res.content)
        ? (res.content["application/json"] ?? res.content["*/*"] ?? Object.entries(res.content).find(([m]) => /json/.test(m))?.[1])
        : undefined;
      const schema = isObj(content) ? content.schema : res.schema;
      if (!schema) continue;
      const path = `${prefix}${p}`.replace(/\{([^}]+)\}/g, "[$1]");
      out.push({ key: fixtureStem({ kind: "rest", method, path }), shape: schemaToShape(doc, schema) });
    }
  }
  return out;
}
