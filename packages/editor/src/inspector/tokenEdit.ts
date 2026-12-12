/**
 * TK-2 (#1534; master doc › PM-Specs-TK, "Inspector colour rows say the token's name and offer Edit token or Just this
 * one"; V3-07 Colour row). A field that holds a token can change in two ways:
 *
 * - Just this one: the element moves to another token or a raw value (the picker's usual pick, an element write).
 * - Edit token: the token's own value changes, in the mode the scope chip is on, so every place that uses it changes.
 *
 * This is the pure part: which token a field can edit, in which mode, what the edit says, and whether a typed value can
 * be written. The picker (./TokenPicker.tsx) draws it; Design.tsx sends it through the host's `setTokenValue`.
 */
import { isMixed, parseLength, tokenLabel, type FieldValue, type Token } from "./fieldModel.js";
import type { Theme } from "./scope.js";

export type TokenChange = "one" | "token";

export interface TokenEditTarget {
  token: Token;
  /** The mode the edit writes: the scope chip's theme when it is dark; light is the token's base value (no mode). */
  mode?: string;
  /** "Edit token brand-500" (the segment's title and the button's name). */
  label: string;
  /** One sentence on what the edit will change. */
  says: string;
}

/** The token a field's value can edit, or null (a raw value, a CSS variable that isn't a token, Mixed). */
export function tokenEditTarget(value: FieldValue, theme: Theme): TokenEditTarget | null {
  if (isMixed(value) || !("token" in value)) return null;
  const token = value.token;
  const name = tokenLabel(token.name);
  const where = theme === "dark" ? " in dark mode" : "";
  return {
    token,
    ...(theme === "dark" ? { mode: "dark" } : {}),
    label: `Edit token ${name}`,
    says: `Changes ${name}${where} everywhere it is used${token.uses !== undefined ? ` (${token.uses} ${token.uses === 1 ? "place" : "places"})` : ""}.`,
  };
}

/** The value as typed, trimmed, or null when it can't be written as this kind of token (or didn't change). */
export function tokenEditValue(typed: string, token: Token, colour: boolean): string | null {
  const v = typed.trim();
  if (!v || v === token.value.trim()) return null;
  if (/[;{}]/.test(v)) return null;
  if (colour) return isColour(v) ? v : null;
  return parseLength(v) !== null || /^var\(--[\w-]+\)$/.test(v) || /^calc\(.+\)$/.test(v) ? v : null;
}

/** A CSS colour as a token would hold it: hex, a colour function, a named colour or another token. */
export function isColour(v: string): boolean {
  return (
    /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v) ||
    /^(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color)\(.+\)$/i.test(v) ||
    /^var\(--[\w-]+\)$/.test(v) ||
    /^[a-z]{3,20}$/i.test(v)
  );
}

/** The value for a native colour input (#rrggbb), or null when the token's value isn't a plain hex. */
export function hexForInput(v: string): string | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim());
  if (!m) return null;
  const h = m[1]!;
  return `#${(h.length === 3 ? [...h].map((c) => c + c).join("") : h).toLowerCase()}`;
}
