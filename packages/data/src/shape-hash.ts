/** JSON with object keys sorted at every depth: the same value always gives the same text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v) || "null").join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    const parts = Object.keys(o)
      .sort()
      .flatMap((k) => (o[k] === undefined ? [] : [`${JSON.stringify(k)}:${canonicalJson(o[k])}`]));
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** cyrb53: a fast 53-bit string hash with no Node or DOM API. Not cryptographic; it only has to notice a changed shape. */
function cyrb53(str: string, seed: number): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** A stable hash of a shape (any JSON value: a JSON Schema, a type's description): key order does not matter. `s1:` + 14 hex digits. */
export function shapeHash(shape: unknown): string {
  return `s1:${cyrb53(canonicalJson(shape), 0).toString(16).padStart(14, "0")}`;
}
