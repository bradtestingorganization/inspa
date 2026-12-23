/**
 * The Library screens' models, pure: which of a project's tokens are its colors, text styles, spacing and corners, what
 * a value comes to, and where an edit of one goes.
 */
import type { LibToken, LibTokenDefinition } from "../panels/commands.js";
import { lengthPx, tokenKind, tokenLabel } from "../panels/library.js";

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

/** The value with every `var(--x)` in it written out, or null when one is missing or points back at itself. */
export function expand(value: string, tokens: readonly Pick<LibToken, "name" | "value">[]): string | null {
  const by = new Map(tokens.map((t) => [t.name, t.value]));
  let v = value;
  for (let i = 0; i < 8 && v.includes("var("); i++) v = v.replace(/var\(\s*(--[\w-]+)\s*(?:,([^()]*))?\)/g, (all, name: string, other?: string) => by.get(name) ?? other ?? all);
  return v.includes("var(") ? null : v.trim();
}

/** A length in px, sums included: `calc(0.625rem - 4px)` is 6. */
export function pxOf(value: string): number | null {
  const terms = value.replace(/calc|[()]/g, " ").trim().split(/\s+(?=[+-]\s)/);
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
const styleLabel = (name: string) => tokenLabel(name).replace(/^(font-size|text|type|font)-(?=.)/, "");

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
      const label = styleLabel(token.name);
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
    text: (text.length ? text : of(given.filter((t) => uses[t.name]), "type")).sort((a, b) => b.px! - a.px!),
    spacing: (spacing.length ? spacing : of(given, "spacing").filter((s) => [4, 8, 12, 16, 24, 32].includes(s.px!))).sort((a, b) => a.px! - b.px!),
    corners: (corners.length ? corners : of(given.filter((t) => uses[t.name]), "radius")).sort((a, b) => a.px! - b.px!),
  };
}

/** `iconSize` or `icon-size` as words: "Icon size". */
export function words(name: string): string {
  const w = name.replace(/([a-z0-9])([A-Z])|([A-Za-z]{2})(\d)/g, "$1$3 $2$4").replace(/[-_]+/g, " ").trim().toLowerCase();
  return w.charAt(0).toUpperCase() + w.slice(1);
}

const SIZES: Record<string, string> = { xs: "Extra small", sm: "Small", md: "Medium", base: "Body", lg: "Large", xl: "Extra large" };
/** A text size's name as words: `sm` is "Small", `2xl` "2x large". */
export const textName = (label: string): string => SIZES[label] ?? words(label.replace(/^(\d)xl$/, "$1x large"));

/** What a kind's row is called: `variant` picks the kind, the rest are their own name. */
export const kindTitle = (prop: string): string => (/^(variant|kind|tone|intent|type|appearance)$/.test(prop) ? "Kind" : words(prop));

/** WCAG contrast of two colors' bytes. */
export function contrast(a: readonly number[], b: readonly number[]): number {
  const lum = (c: readonly number[]) => {
    const [r, g, bl] = c.slice(0, 3).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}
