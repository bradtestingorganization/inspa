import { canonicalJson } from "./shape-hash.js";

/** A normalized, JSON-schema-like shape (DA-5). An optional property is one not listed in `required`; `null` is a union member. */
export type Shape =
  | { type: "any" }
  | { type: "string" | "number" | "boolean" | "null" }
  | { type: "enum"; values: Array<string | number | boolean> }
  | { type: "array"; items: Shape }
  | { type: "object"; props: Record<string, Shape>; required: string[] /** Shape of every other key (a Record / index signature). */; additional?: Shape }
  | { type: "union"; of: Shape[] };

export interface CheckResult {
  ok: boolean;
  /** Readable, one per problem: `body[2].amountCents: expected number, got string`. */
  errors: string[];
}

const ANY: Shape = { type: "any" };
const kindOf = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

/** A short name for a shape, for error messages. */
export function describeShape(s: Shape): string {
  if (s.type === "enum") return s.values.map((v) => JSON.stringify(v)).join(" | ");
  if (s.type === "union") return s.of.map(describeShape).join(" | ");
  if (s.type === "array") return `${describeShape(s.items)}[]`;
  return s.type === "object" ? "object" : s.type;
}

function walk(s: Shape, v: unknown, at: string, errors: string[]): void {
  switch (s.type) {
    case "any":
      return;
    case "string":
    case "number":
    case "boolean":
    case "null":
      if (kindOf(v) !== s.type) errors.push(`${at}: expected ${s.type}, got ${kindOf(v)}`);
      return;
    case "enum":
      if (!s.values.some((x) => x === v)) errors.push(`${at}: expected ${describeShape(s)}, got ${JSON.stringify(v)}`);
      return;
    case "array":
      if (!Array.isArray(v)) return void errors.push(`${at}: expected array, got ${kindOf(v)}`);
      v.forEach((item, i) => walk(s.items, item, `${at}[${i}]`, errors));
      return;
    case "object": {
      if (kindOf(v) !== "object") return void errors.push(`${at}: expected object, got ${kindOf(v)}`);
      const o = v as Record<string, unknown>;
      for (const k of s.required) if (!(k in o) || o[k] === undefined) errors.push(`${at}: missing "${k}"`);
      for (const [k, val] of Object.entries(o)) {
        const sub = s.props[k] ?? s.additional;
        if (sub && val !== undefined) walk(sub, val, `${at}.${k}`, errors);
      }
      return;
    }
    case "union": {
      const tries = s.of.map((m) => {
        const e: string[] = [];
        walk(m, v, at, e);
        return e;
      });
      if (!tries.some((e) => e.length === 0)) {
        // Say what is wrong with the closest member when the value is an object, else list the kinds.
        const closest = v && typeof v === "object" ? tries.reduce((a, b) => (b.length < a.length ? b : a)) : null;
        errors.push(...(closest && closest.length ? closest : [`${at}: expected ${describeShape(s)}, got ${kindOf(v)}`]));
      }
    }
  }
}

/**
 * Check a fixture body against a shape. Types are checked and every required field must exist; extra fields are fine
 * (an app ignores them). A shape from Usage has `any` for every field, so it only demands the fields the components read.
 */
export function checkFixture(shape: Shape, body: unknown): CheckResult {
  const errors: string[] = [];
  walk(shape, body, "body", errors);
  return { ok: errors.length === 0, errors };
}

/** Put a list of members in a stable order and merge literals: the one shape of `a | b`. */
export function unionOf(members: Shape[]): Shape {
  const flat = members.flatMap((m) => (m.type === "union" ? m.of : [m]));
  if (flat.some((m) => m.type === "any")) return ANY;
  const values = flat.flatMap((m) => (m.type === "enum" ? m.values : []));
  const rest = flat.filter((m) => m.type !== "enum");
  const out = [...rest, ...(values.length ? [{ type: "enum", values: [...new Set(values)] } as Shape] : [])];
  const seen = new Set<string>();
  const uniq = out.filter((m) => !seen.has(canonicalJson(m)) && !!seen.add(canonicalJson(m)));
  if (uniq.length === 1) return uniq[0]!;
  return uniq.length === 0 ? ANY : { type: "union", of: uniq.sort((a, b) => (canonicalJson(a) < canonicalJson(b) ? -1 : 1)) };
}

/** A shape that also accepts null. */
export const nullable = (s: Shape): Shape => unionOf([s, { type: "null" }]);

/** An object shape with its `required` sorted (so the hash does not depend on source order). */
export const objectOf = (props: Record<string, Shape>, optional: Iterable<string> = [], additional?: Shape): Shape => {
  const opt = new Set(optional);
  return {
    type: "object",
    props,
    required: Object.keys(props)
      .filter((k) => !opt.has(k))
      .sort(),
    ...(additional ? { additional } : {}),
  };
};
