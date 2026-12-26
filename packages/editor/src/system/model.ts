/**
 * The Library screens' models, pure: which of a project's tokens are its colors, text styles, spacing and corners, what
 * a value comes to, and where an edit of one goes.
 */
import type { LibToken, LibTokenDefinition } from "../panels/commands.js";
import type { LibraryPart } from "./commands.js";
import { lengthPx, tokenKind, tokenLabel } from "../panels/library.js";

/** Every mode a token is declared in: Light (base), then each theme. */
export function modesOf(t: LibToken): Array<{ mode: string; label: string; value: string }> {
  const themes = Object.entries(t.themes ?? {}).map(([mode, value]) => ({ mode, label: mode[0]!.toUpperCase() + mode.slice(1), value }));
  return [{ mode: "base", label: themes.length ? "Light" : "Value", value: t.value }, ...themes];
}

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

/** The value with every `var(--x)` in it written out, or null when one is missing or points back at itself. */
export function expand(value: string, tokens: readonly Pick<LibToken, "name" | "value">[]): string | null {
  const by = new Map(tokens.map((t) => [t.name, t.value]));
  let v = value;
  for (let i = 0; i < 8 && v.includes("var("); i++)
    v = v.replace(/var\(\s*(--[\w-]+)\s*(?:,([^()]*))?\)/g, (all, name: string, other?: string) => by.get(name) ?? other ?? all);
  return v.includes("var(") ? null : v.trim();
}

/** A length in px, sums included: `calc(0.625rem - 4px)` is 6. */
export function pxOf(value: string): number | null {
  const terms = value
    .replace(/calc|[()]/g, " ")
    .trim()
    .split(/\s+(?=[+-]\s)/);
  let sum = 0;
  for (const t of terms) {
    const n = lengthPx(t.replace(/^\+\s*/, "").replace(/^-\s+/, "-"));
    if (n === null) return null;
    sum += n;
  }
  return Math.round(sum * 100) / 100;
}

/** One color, text size, space or corner of the library. */
export interface LibraryStyle {
  token: LibToken;
  /** As a person reads it: `primary`, `sm`. */
  label: string;
  /** What it comes to: a CSS color, or a length. */
  value: string;
  px: number | null;
}

export interface LibraryStyles {
  colors: LibraryStyle[];
  text: LibraryStyle[];
  spacing: LibraryStyle[];
  corners: LibraryStyle[];
}

/** Tailwind's own values, which a project has without writing them. */
const BUILT_IN = "tailwind";
/** A color keeps its "text-": `--color-text-2` is "text-2", not "2". */
const styleLabel = (name: string, kind: string) => (kind === "color" ? tokenLabel(name) : tokenLabel(name).replace(/^(font-size|text|type|font)-(?=.)/, ""));

/**
 * The project's own styles. A name written twice (`--primary` and `--color-primary: var(--primary)`) is one. A project
 * that writes no text sizes or spaces of its own shows the ones Tailwind gives it: the sizes its pages use, and the
 * common spaces.
 */
export function libraryStyles(tokens: readonly LibToken[], uses: Readonly<Record<string, unknown>>): LibraryStyles {
  const of = (list: readonly LibToken[], kind: "color" | "type" | "spacing" | "radius"): LibraryStyle[] => {
    const out = new Map<string, LibraryStyle>();
    for (const token of list) {
      if (tokenKind(token, tokens) !== kind && !(kind === "radius" && token.name === "--radius")) continue;
      const value = expand(token.value, tokens);
      if (value === null) continue;
      const px = kind === "color" ? null : pxOf(value);
      if (kind !== "color" && (px === null || (kind === "type" && !/size|text-/.test(token.name)))) continue;
      const label = styleLabel(token.name, kind);
      const had = out.get(label);
      if (!had || (aliasOf(had.token.value) && !aliasOf(token.value))) out.set(label, { token, label, value, px });
    }
    return [...out.values()];
  };
  const own = tokens.filter((t) => t.file !== BUILT_IN);
  const given = tokens.filter((t) => t.file === BUILT_IN);
  const text = of(own, "type");
  const spacing = of(own, "spacing");
  const corners = of(own, "radius");
  return {
    colors: of(own, "color"),
    text: (text.length
      ? text
      : of(
          given.filter((t) => uses[t.name]),
          "type",
        )
    ).sort((a, b) => b.px! - a.px!),
    spacing: (spacing.length ? spacing : of(given, "spacing").filter((s) => [4, 8, 12, 16, 24, 32].includes(s.px!))).sort((a, b) => a.px! - b.px!),
    corners: (corners.length
      ? corners
      : of(
          given.filter((t) => uses[t.name]),
          "radius",
        )
    ).sort((a, b) => a.px! - b.px!),
  };
}

/** `iconSize` or `icon-size` as words: "Icon size". */
export function words(name: string): string {
  const w = name
    .replace(/([a-z0-9])([A-Z])|([A-Za-z]{2})(\d)/g, "$1$3 $2$4")
    .replace(/[-_]+/g, " ")
    .trim()
    .toLowerCase();
  return w.charAt(0).toUpperCase() + w.slice(1);
}

const SIZES: Record<string, string> = { xs: "Extra small", sm: "Small", md: "Medium", base: "Body", lg: "Large", xl: "Extra large" };
/** A text size's name as words: `sm` is "Small", `2xl` "2x large". */
export const textName = (label: string): string => SIZES[label] ?? words(label.replace(/^(\d)xl$/, "$1x large"));

/** One of a kind's values as words: `lg` is "Large". */
export const kindWord = (v: string): string => (v !== "base" && SIZES[v]) || words(v);

/** What a kind's row is called: `variant` picks the kind, the rest are their own name. */
export const kindTitle = (prop: string): string => (/^(variant|kind|tone|intent|type|appearance)$/.test(prop) ? "Kind" : words(prop));

/** A part's usual kinds, given outright: the use it is drawn from may be another kind. */
export const usual = (part: Pick<LibraryPart, "kinds">): Record<string, string> =>
  Object.fromEntries(part.kinds.flatMap((k) => (k.default ? [[k.prop, k.default]] : [])));

/** The props of `look` that say something: one set back to what it is anyway is left out of the code. */
export function setProps(
  part: Pick<LibraryPart, "kinds" | "props" | "snippet">,
  look: { props: Readonly<Record<string, string | number | boolean>> } | undefined,
) {
  const plain = (name: string) => part.kinds.find((k) => k.prop === name)?.default ?? part.props.find((p) => p.name === name)?.default ?? "false";
  return Object.fromEntries(
    Object.entries(look?.props ?? {}).filter(([name, v]) => String(v) !== plain(name) || new RegExp(`\\s${name}[\\s=/>]`).test(part.snippet?.jsx ?? "")),
  );
}

/** The props a component can't do without (a choice's first value, a number, a placeholder), so a render or an insert never crashes. */
export function cardProps(c: Pick<LibraryPart, "props">): Record<string, string | number> {
  const props: Record<string, string | number> = {};
  for (const p of c.props) {
    if (p.optional || p.default !== undefined || p.name === "children" || /^on[A-Z]/.test(p.name)) continue;
    if (p.values?.length) props[p.name] = p.values[0]!;
    else if (/^\s*number\s*$/.test(p.type)) props[p.name] = 1;
    else if (/string/.test(p.type)) props[p.name] = p.name;
  }
  return props;
}

/** WCAG contrast of two colors' bytes. */
export function contrast(a: readonly number[], b: readonly number[]): number {
  const lum = (c: readonly number[]) => {
    const [r, g, bl] = c.slice(0, 3).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}
