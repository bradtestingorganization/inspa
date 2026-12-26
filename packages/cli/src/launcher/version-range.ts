/** Version ranges as projects write them, for Node.js (./runtime.ts) and the package managers (./package-manager.ts). */
/** Node's LTS code names, for `.nvmrc` files that say `lts/iron`. */
const LTS: Readonly<Record<string, number>> = {
  argon: 4,
  boron: 6,
  carbon: 8,
  dubnium: 10,
  erbium: 12,
  fermium: 14,
  gallium: 16,
  hydrogen: 18,
  iron: 20,
  jod: 22,
  krypton: 24,
};

export type V = [number, number, number];
export const compareVersions = (a: V, b: V): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

export function parseVersion(v: string): V | null {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)] : null;
}

/** A partial version: "20", "20.1", "20.x", "*". Missing parts are null. */
type P = [number | null, number | null, number | null];
function parsePartial(v: string): P | null {
  const s = v
    .trim()
    .replace(/^v/, "")
    .replace(/[-+].*$/, "");
  if (s === "" || s === "*" || s === "x" || s === "X") return [null, null, null];
  const parts = s.split(".");
  if (parts.length > 3) return null;
  const out: (number | null)[] = [];
  for (const p of parts) {
    if (/^[xX*]$/.test(p)) out.push(null);
    else if (/^\d+$/.test(p)) out.push(Number(p));
    else return null;
  }
  const p: P = [out[0] ?? null, out[1] ?? null, out[2] ?? null];
  // "20.x.3" is not a version.
  if (p[0] === null && (p[1] !== null || p[2] !== null)) return null;
  if (p[1] === null && p[2] !== null) return null;
  return p;
}

type Test = (v: V) => boolean;
const lo = (p: P): V => [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0];
/** The first version past a partial: 20 -> 21.0.0, 20.1 -> 20.2.0, 20.1.2 -> 20.1.3. */
const past = (p: P): V | null => {
  if (p[0] === null) return null;
  if (p[1] === null) return [p[0] + 1, 0, 0];
  if (p[2] === null) return [p[0], p[1] + 1, 0];
  return [p[0], p[1], p[2] + 1];
};

function comparator(token: string): Test | null {
  const m = /^(\^|~>?|>=|<=|>|<|=)?(.*)$/.exec(token);
  if (!m) return null;
  const op = m[1] ?? "";
  const p = parsePartial(m[2] ?? "");
  if (!p) return null;
  const min = lo(p);
  const end = past(p);
  switch (op) {
    case "":
    case "=":
      return end === null ? () => true : (v) => compareVersions(v, min) >= 0 && compareVersions(v, end) < 0;
    case ">=":
      return (v) => compareVersions(v, min) >= 0;
    case ">":
      return end === null ? () => false : (v) => compareVersions(v, end) >= 0;
    case "<":
      return p[0] === null ? () => false : (v) => compareVersions(v, min) < 0;
    case "<=":
      return end === null ? () => true : (v) => compareVersions(v, end) < 0;
    case "^": {
      if (p[0] === null) return () => true;
      const top: V = p[0] > 0 || p[1] === null ? [p[0] + 1, 0, 0] : p[1] > 0 || p[2] === null ? [0, p[1] + 1, 0] : [0, 0, (p[2] ?? 0) + 1];
      return (v) => compareVersions(v, min) >= 0 && compareVersions(v, top) < 0;
    }
    default: {
      // ~ and ~>: the minor is fixed when given.
      if (p[0] === null) return () => true;
      const top: V = p[1] === null ? [p[0] + 1, 0, 0] : [p[0], p[1] + 1, 0];
      return (v) => compareVersions(v, min) >= 0 && compareVersions(v, top) < 0;
    }
  }
}

/**
 * Does Node `version` satisfy `range`? The forms Node projects use: an exact or partial version (`20`, `20.11`,
 * `v20.11.1`), `x` wildcards, `^ ~ > >= < <= =`, `a - b`, space for "and", `||` for "or", and the `.nvmrc` aliases
 * `node`, `lts/*`, `lts/<name>`. Null when the range is not one of these (the caller then does not judge).
 */
export function satisfies(version: string, range: string): boolean | null {
  const v = parseVersion(version);
  if (!v) return null;
  const r = range.trim().toLowerCase();
  if (["", "*", "node", "stable", "latest", "current", "lts/*", "lts"].includes(r)) return true;
  const lts = /^lts\/(\w+)$/.exec(r);
  if (lts) {
    const major = LTS[lts[1] ?? ""];
    return major === undefined ? null : v[0] === major;
  }
  let any = false;
  for (const alt of r.split("||")) {
    const set = alt.trim().replace(/(>=|<=|>|<|=|\^|~>?)\s+/g, "$1");
    const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(set);
    const tokens = hyphen ? [`>=${hyphen[1]}`, `<=${hyphen[2]}`] : set.split(/\s+/).filter(Boolean);
    const tests = tokens.map(comparator);
    if (tests.some((t) => t === null)) return null;
    if ((tests as Test[]).every((t) => t(v))) any = true;
  }
  return any;
}
