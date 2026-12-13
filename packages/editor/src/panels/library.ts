/**
 * The Library panel's models (master doc › E08 Panels, PN-5 to PN-7), pure: the components grouped by folder, the
 * tokens by kind with their colours resolved for the light and dark swatches, and the properties a token's uses are
 * looked for in. Moved from the classic editor's `components.ts`, `tokens.ts` and `tokenUsage.ts` (the editor can't
 * import @inspa/ui).
 */
import type { LibComponent, LibToken } from "./commands.js";

/** Case-insensitive match on name, folder or prop names. */
export function filterComponents<T extends LibComponent>(list: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...list];
  return list.filter((c) => c.name.toLowerCase().includes(q) || c.folder.toLowerCase().includes(q) || c.props.some((p) => p.name.toLowerCase() === q));
}

export interface FolderGroup {
  folder: string;
  components: LibComponent[];
}

/** By folder, in the server's order (shared components first), each folder with its count. */
export function groupByFolder(list: readonly LibComponent[]): FolderGroup[] {
  const groups = new Map<string, LibComponent[]>();
  for (const c of list) (groups.get(c.folder) ?? groups.set(c.folder, []).get(c.folder)!).push(c);
  return [...groups].map(([folder, components]) => ({ folder, components }));
}

/** The line under a card's name: "4 variants", "3 statuses" (the first union prop), "slot", or the props' count. */
export function variantLine(c: LibComponent): string {
  const union = c.props.find((p) => p.values && p.values.length > 1);
  if (union?.values) return `${union.values.length} ${union.name === "size" ? "sizes" : union.name === "status" ? "statuses" : "variants"}`;
  if (c.props.some((p) => p.type === "ReactNode" || p.type.includes("ReactNode"))) return "slot";
  return c.props.length ? `${c.props.length} prop${c.props.length === 1 ? "" : "s"}` : "";
}

/** `file#Name` when another component shares the name, else `Name`. */
export function componentKey(c: Pick<LibComponent, "name" | "file">, all: readonly Pick<LibComponent, "name">[]): string {
  return all.filter((x) => x.name === c.name).length > 1 ? `${c.file}#${c.name}` : c.name;
}

// ---- Tokens ----

export type TokenKind = "color" | "type" | "spacing" | "radius" | "shadow" | "other";

const COLOR_VALUE = /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color)\(.*\))$/i;

/**
 * A token's kind, from its name first, then its value. With `all`, an alias (`var(--x)`) is read through to the value
 * it settles on, so `--color-accent: var(--color-brand-600)` is a colour; without it an alias stays "other".
 */
export function tokenKind(t: Pick<LibToken, "name" | "value">, all?: readonly Pick<LibToken, "name" | "value">[]): TokenKind {
  const name = t.name.toLowerCase();
  const literal = t.value.trim();
  const value = all && VAR.test(literal) ? (resolveValue(literal, all) ?? literal) : literal;
  const colourName = /(^|[-_.])(color|colour|bg|background|fg|border-color)([-_.]|$)/.test(name);
  if (/radius|rounded|corner/.test(name)) return "radius";
  // Shadow and type come before spacing: --inset-shadow-sm and --letter-spacing-wide are not spacing steps.
  if (/shadow|elevation/.test(name) && !COLOR_VALUE.test(value)) return "shadow";
  if (/(^|[-_.])(font|text|leading|tracking|line-height|letter-spacing|weight|family)([-_.]|$)/.test(name) && !colourName && !COLOR_VALUE.test(value))
    return "type";
  if (/(^|[-_.])(space|spacing|gap|gutter|inset|pad|padding|margin)([-_.]|$)/.test(name)) return "spacing";
  if (COLOR_VALUE.test(value)) return "color";
  if (colourName && !/^var\(/.test(value)) return "color";
  return "other";
}

export const KIND_LABELS: Record<TokenKind, string> = {
  color: "Colour",
  type: "Type",
  spacing: "Spacing",
  radius: "Radius",
  shadow: "Shadow",
  other: "Other",
};
const ORDER: TokenKind[] = ["color", "type", "spacing", "radius", "shadow", "other"];

/** By kind, in a stable order. `all` is the whole list aliases are read through (pass it when `tokens` is filtered). */
export function groupTokens(tokens: readonly LibToken[], all: readonly LibToken[] = tokens): Array<{ kind: TokenKind; tokens: LibToken[] }> {
  const by = new Map<TokenKind, LibToken[]>(ORDER.map((k) => [k, []]));
  for (const t of tokens) by.get(tokenKind(t, all))!.push(t);
  return ORDER.map((kind) => ({ kind, tokens: by.get(kind)! })).filter((g) => g.tokens.length);
}

export function filterTokens(tokens: readonly LibToken[], query: string): LibToken[] {
  const q = query.trim().toLowerCase();
  return q ? tokens.filter((t) => t.name.toLowerCase().includes(q) || t.value.toLowerCase().includes(q)) : [...tokens];
}

const VAR = /^var\(\s*(--[\w-]+)\s*(?:,\s*([^)]*))?\)$/;

/** The value through `var(--x)` chains, or null when it can't be settled (a cycle, a missing token). */
export function resolveValue(value: string, tokens: readonly Pick<LibToken, "name" | "value">[]): string | null {
  const byName = new Map(tokens.map((t) => [t.name, t.value]));
  const seen = new Set<string>();
  let v = value.trim();
  for (let i = 0; i < 8; i++) {
    const m = VAR.exec(v);
    if (!m) return v;
    if (seen.has(m[1]!)) return null;
    seen.add(m[1]!);
    const next = byName.get(m[1]!);
    if (next === undefined) {
      if (!m[2]?.trim()) return null;
      v = m[2].trim();
    } else v = next.trim();
  }
  return null;
}

const darkOf = (t: Pick<LibToken, "themes">): string | null => (t.themes ? (Object.entries(t.themes).find(([k]) => /dark/i.test(k))?.[1] ?? null) : null);

/**
 * A token's colour in the light and dark theme, resolved; dark falls back to light. Null when it isn't a colour. The
 * dark colour reads every alias through the dark values, so `--color-accent: var(--color-brand-600)` with no dark value
 * of its own shows brand-600's dark colour.
 */
export function swatches(t: LibToken, all: readonly LibToken[]): { light: string; dark: string } | null {
  const light = resolveValue(t.value, all);
  if (!light || !COLOR_VALUE.test(light)) return null;
  const darkAll = all.map((x) => ({ name: x.name, value: darkOf(x) ?? x.value }));
  const dark = resolveValue(darkOf(t) ?? t.value, darkAll);
  return { light, dark: dark && COLOR_VALUE.test(dark) ? dark : light };
}

/** `16px` → 16, `1.5rem` → 24; anything else (%, vw, calc()) → null. */
export function lengthPx(value: string): number | null {
  const m = /^(-?\d*\.?\d+)(px|rem|em)?$/.exec(value.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] === "rem" || m[2] === "em" ? n * 16 : n;
}

const COLOR_PROPS = [
  "color",
  "background-color",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "outline-color",
  "fill",
  "stroke",
];
const SPACING_PROPS = [
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "row-gap",
  "column-gap",
];
const RADIUS_PROPS = ["border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius"];

/** The CSS properties a token's uses are looked for in, from its kind, or its name for the rest. */
export function usageProperties(t: Pick<LibToken, "name" | "value">): string[] {
  const kind = tokenKind(t);
  if (kind === "color") return COLOR_PROPS;
  if (kind === "spacing") return SPACING_PROPS;
  if (kind === "radius") return RADIUS_PROPS;
  const n = t.name.toLowerCase();
  if (/shadow|elevation/.test(n)) return ["box-shadow"];
  if (/weight/.test(n)) return ["font-weight"];
  if (/leading|line-height/.test(n)) return ["line-height"];
  if (/tracking|letter-spacing/.test(n)) return ["letter-spacing"];
  if (/size|text-|type-/.test(n)) return ["font-size"];
  if (/font|family/.test(n)) return ["font-family"];
  return [...COLOR_PROPS, ...SPACING_PROPS, ...RADIUS_PROPS];
}

/** A token's name as a person reads it: `--color-danger-400` → `danger-400`. */
export function tokenLabel(name: string): string {
  return name.replace(/^--(color|colour|space|spacing|radius)-/, "").replace(/^--/, "");
}
