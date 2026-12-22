/**
 * System audit shapes and parsers, extracted from the removed `systemHealthModel.ts` so `api/tokens.ts` and
 * `editor2/designTokens.ts` keep reading `/api/system/audit`.
 */
export type RawKind = "color" | "spacing" | "radius" | "font-size";

export interface RawValue {
  kind: RawKind;
  value: string;
  prop: string;
  file: string;
  line: number;
}

export interface SystemAudit {
  uses: Record<string, { n: number; files: string[] }>;
  raw: RawValue[];
  rawTruncated: boolean;
  imports: Record<string, string[]>;
  files: number;
}

/** A fix the server makes (`POST /api/system/fix`, core `parseSystemFix`). */
export type SystemFix =
  | { kind: "snap"; items: Array<{ file: string; line: number; value: string; token: string }> }
  | { kind: "merge"; from: string; into: string }
  | { kind: "remove"; name: string }
  | { kind: "make-token"; name: string; value: string; tokenKind?: string; items: Array<{ file: string; line: number; value: string }> };

/** The preview of a fix: every line it changes (`after: null` = deleted, `line: 0` = added). */
export interface SystemFixPlan {
  kind: SystemFix["kind"];
  changes: Array<{ file: string; line: number; before: string; after: string | null }>;
  files: string[];
  stale: number;
  summary: string;
}

const KINDS: readonly RawKind[] = ["color", "spacing", "radius", "font-size"];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The audit from untrusted JSON: anything malformed is dropped. */
export function parseSystemAudit(raw: unknown): SystemAudit {
  const o = isObj(raw) ? raw : {};
  const uses: SystemAudit["uses"] = {};
  if (isObj(o.uses)) {
    for (const [k, v] of Object.entries(o.uses)) {
      if (isObj(v) && typeof v.n === "number")
        uses[k] = { n: v.n, files: Array.isArray(v.files) ? v.files.filter((f): f is string => typeof f === "string") : [] };
    }
  }
  const rawList = (Array.isArray(o.raw) ? o.raw : []).filter(
    (r): r is RawValue =>
      isObj(r) &&
      KINDS.includes(r.kind as RawKind) &&
      typeof r.value === "string" &&
      typeof r.prop === "string" &&
      typeof r.file === "string" &&
      typeof r.line === "number",
  );
  const imports: SystemAudit["imports"] = {};
  if (isObj(o.imports)) for (const [k, v] of Object.entries(o.imports)) if (Array.isArray(v)) imports[k] = v.filter((f): f is string => typeof f === "string");
  return {
    uses,
    raw: rawList.map(({ kind, value, prop, file, line }) => ({ kind, value, prop, file, line })),
    rawTruncated: o.rawTruncated === true,
    imports,
    files: typeof o.files === "number" ? o.files : 0,
  };
}

export function parseFixPlan(raw: unknown): SystemFixPlan {
  const o = isObj(raw) ? raw : {};
  const changes = (Array.isArray(o.changes) ? o.changes : []).filter(
    (c): c is SystemFixPlan["changes"][number] =>
      isObj(c) && typeof c.file === "string" && typeof c.line === "number" && typeof c.before === "string" && (typeof c.after === "string" || c.after === null),
  );
  return {
    kind: (typeof o.kind === "string" ? o.kind : "snap") as SystemFix["kind"],
    changes: changes.map(({ file, line, before, after }) => ({ file, line, before, after })),
    files: Array.isArray(o.files) ? o.files.filter((f): f is string => typeof f === "string") : [],
    stale: typeof o.stale === "number" ? o.stale : 0,
    summary: typeof o.summary === "string" ? o.summary : "",
  };
}
