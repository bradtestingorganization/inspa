/** A token's kind, its colours resolved for light and dark, and its name as a person reads it. */
import type { LibToken } from "./commands.js";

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

/** A token's name as a person reads it: `--color-danger-400` → `danger-400`. */
export function tokenLabel(name: string): string {
  return name.replace(/^--(color|colour|space|spacing|radius)-/, "").replace(/^--/, "");
}
