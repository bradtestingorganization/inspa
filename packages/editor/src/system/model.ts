/**
 * The Design system sheet's models, pure: a token's rows (per mode, with its uses), the variant grid of a component,
 * and the health read from the audit (off-token values, unused tokens). Ported in spirit from the classic
 * systemCanvasModel.ts, systemHealthModel.ts and canvasComponents.ts, on the Library's models (../panels/library.ts).
 */
import type { LibComponent, LibToken, LibTokenDefinition, SystemAuditLite } from "../panels/commands.js";
import { lengthPx, resolveValue, tokenKind } from "../panels/library.js";
import type { SystemFix } from "./commands.js";

/** Every mode a token is declared in: Light (base), then each theme. */
export function modesOf(t: LibToken): Array<{ mode: string; label: string; value: string }> {
  const themes = Object.entries(t.themes ?? {}).map(([mode, value]) => ({ mode, label: mode[0]!.toUpperCase() + mode.slice(1), value }));
  return [{ mode: "base", label: themes.length ? "Light" : "Value", value: t.value }, ...themes];
}

/** The `#rrggbb` a native colour picker takes for a value, or null when it is not a hex colour (oklch, rgb… keep the text field). */
export function pickerHex(value: string): string | null {
  const v = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  if (/^#[0-9a-f]{3}$/.test(v)) return `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`;
  if (/^#[0-9a-f]{8}$/.test(v)) return v.slice(0, 7);
  return null;
}

/** What the native colour input starts at when the value is not a hex colour. */
// allow-raw-hex: the native colour input needs some #rrggbb when the value is oklch or an alias; data, not a style
export const PICKER_FALLBACK = "#000000";

/** The token a value points at when it is exactly `var(--name)`, else null. */
export function aliasOf(value: string): string | null {
  const m = /^var\(\s*(--[A-Za-z0-9_-]+)\s*\)$/.exec(value.trim());
  return m ? m[1]! : null;
}

/** A new token's custom property from what was typed (`brand-700` or `--brand-700`), or null when it can't be one. */
export function newTokenName(typed: string): string | null {
  const t = typed.trim().replace(/^-*/, "");
  return /^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(t) ? `--${t}` : null;
}

/** Where an edit of one mode lands (TK-2 line 7, from TK-4's model), or why it is refused. */
export type EditTarget = { file: string; generated?: string } | { refused: string };

/**
 * Where writing `mode` of a token goes, from its definitions (`GET /api/tokens/model`): a definition in a built file
 * sends the edit to its source (`generatedFrom`); a mode with only refused definitions says why; else the editable
 * definition's own file. A mode with no definition of its own is written next to the base one. Null when the model
 * has nothing for the token.
 */
export function editTarget(defs: readonly LibTokenDefinition[] | undefined, mode: string): EditTarget | null {
  if (!defs?.length) return null;
  const own = defs.filter((d) => d.mode === mode);
  const base = own.length ? own : defs.filter((d) => d.mode === "base");
  const pool = base.length ? base : defs;
  const built = pool.find((d) => d.editable === true && d.generatedFrom);
  if (built) return { file: built.generatedFrom!, generated: built.file };
  const plain = pool.find((d) => d.editable === true);
  if (plain) return { file: plain.file };
  const refused = pool.find((d) => d.editable !== true);
  return refused && refused.editable !== true ? { refused: refused.editable.reason } : null;
}

/** The line the sheet shows before an edit: "Edits go to tokens/tokens.json", one per file when modes differ. */
export function editTargetLine(targets: ReadonlyArray<{ label: string; target: EditTarget | null }>): string | null {
  const files = targets.flatMap((t) => (t.target && "file" in t.target ? [{ label: t.label, file: t.target.file, generated: t.target.generated }] : []));
  if (!files.length) return null;
  const unique = [...new Set(files.map((f) => f.file))];
  const built = [...new Set(files.flatMap((f) => (f.generated ? [f.generated] : [])))];
  const where = unique.length === 1 ? `Edits go to ${unique[0]}` : files.map((f) => `${f.label} edits go to ${f.file}`).join(" · ");
  return built.length ? `${where}. ${built.join(", ")} ${built.length === 1 ? "is" : "are"} generated from it.` : where;
}

/** A token's uses in code, or null when the audit has not been read (or does not know the name). */
export const usesOf = (audit: SystemAuditLite | null, name: string): number | null => audit?.uses[name]?.n ?? null;

/** 0 for none, up to 1 for the most used: a log scale, so one hot token does not flatten the rest (the usage heat line). */
export function heat(n: number | null, max: number): number {
  if (n === null || n <= 0 || max <= 0) return 0;
  return Math.max(0.08, Math.log(1 + n) / Math.log(1 + max));
}

// ---- Components ----

export interface VariantRow {
  prop: string | null;
  value: string | null;
  label: string;
}

/** At most this many rows are drawn live: each cell is an iframe. */
export const MAX_ROWS = 12;

/** One row per value of each union-typed prop (a boolean prop is one row, `true`); a single Default row without any. */
export function variantRows(c: Pick<LibComponent, "props">): VariantRow[] {
  const rows: VariantRow[] = [];
  for (const p of c.props) {
    if (p.name === "disabled") continue;
    if (p.values && p.values.length > 1) for (const v of p.values) rows.push({ prop: p.name, value: v, label: `${p.name}: ${v}` });
    else if (p.type === "boolean") rows.push({ prop: p.name, value: "true", label: p.name });
  }
  return rows.length ? rows.slice(0, MAX_ROWS) : [{ prop: null, value: null, label: "Default" }];
}

/** The columns: Default and Hover, and Disabled when the component takes `disabled`. */
export function variantColumns(c: Pick<LibComponent, "props">): Array<{ id: "hover" | "disabled" | null; label: string }> {
  return [
    { id: null, label: "Default" },
    { id: "hover", label: "Hover" },
    ...(c.props.some((p) => p.name === "disabled") ? [{ id: "disabled" as const, label: "Disabled" }] : []),
  ];
}

/** The props one cell renders with: required props at their first value, the row's variant on top. */
export function cellProps(c: Pick<LibComponent, "props">, row: VariantRow): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const p of c.props) {
    if (p.default !== undefined || p.optional) continue;
    if (p.values?.length) out[p.name] = p.values[0]!;
    else if (p.type === "boolean") out[p.name] = false;
    else if (p.type === "string") out[p.name] = p.name;
  }
  if (row.prop && row.value !== null) out[row.prop] = row.value === "true" ? true : row.value;
  return out;
}

// ---- Health ----

export interface RawGroup {
  kind: "color" | "spacing" | "radius" | "font-size";
  value: string;
  sites: SystemAuditLite["raw"];
  /** The token with exactly this value, when there is one. */
  token?: string;
}

/** One spelling per value: `#FFF` becomes `#ffffff`, spaces gone, lowercase. */
export function normalize(value: string): string {
  const v = value.trim().toLowerCase().replace(/\s+/g, "");
  const m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v);
  return m ? `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}` : v;
}

function same(kind: RawGroup["kind"], a: string, b: string): boolean {
  if (kind === "color") return normalize(a) === normalize(b);
  const x = lengthPx(a);
  return x !== null && x === lengthPx(b);
}

const KIND_OF: Record<RawGroup["kind"], (t: LibToken) => boolean> = {
  color: (t) => tokenKind(t) === "color",
  spacing: (t) => tokenKind(t) === "spacing",
  radius: (t) => tokenKind(t) === "radius",
  "font-size": (t) => /size|text|type|font/.test(t.name),
};

/** Hand-written values grouped by kind and value, most repeated first; `token` is set when a token has the same value. */
export function rawGroups(audit: SystemAuditLite | null, tokens: readonly LibToken[]): RawGroup[] {
  if (!audit) return [];
  const by = new Map<string, RawGroup>();
  for (const r of audit.raw) {
    const key = `${r.kind}|${r.kind === "color" ? normalize(r.value) : (lengthPx(r.value) ?? r.value)}`;
    let g = by.get(key);
    if (!g) {
      const token = tokens.find((t) => KIND_OF[r.kind](t) && same(r.kind, resolveValue(t.value, tokens) ?? t.value, r.value));
      g = { kind: r.kind, value: r.kind === "color" ? normalize(r.value) : r.value.trim(), sites: [], ...(token ? { token: token.name } : {}) };
      by.set(key, g);
    }
    g.sites.push(r);
  }
  return [...by.values()].sort((a, b) => b.sites.length - a.sites.length);
}

/** The snap fix for these groups: every site of every group that has a token with the same value. */
export function snapFix(groups: readonly RawGroup[]): SystemFix | null {
  const items = groups.filter((g) => g.token).flatMap((g) => g.sites.map((s) => ({ file: s.file, line: s.line, value: s.value, token: g.token! })));
  return items.length ? { kind: "snap", items } : null;
}

/** Tokens nothing uses; tokens in Tailwind's theme or a JSON file are not ours to remove. */
export function unusedTokens(tokens: readonly LibToken[], audit: SystemAuditLite | null): LibToken[] {
  return tokens.filter((t) => t.file !== "tailwind" && !t.file.endsWith(".json") && usesOf(audit, t.name) === 0);
}

export const KIND_WORDS: Record<RawGroup["kind"], string> = { color: "Colour", spacing: "Spacing", radius: "Radius", "font-size": "Font size" };

/** "On system", or the count of things to fix. */
export function healthLabel(groups: readonly RawGroup[], unused: readonly LibToken[]): string {
  const n = groups.reduce((a, g) => a + g.sites.length, 0) + unused.length;
  return n ? `${n} to fix` : "On system";
}
