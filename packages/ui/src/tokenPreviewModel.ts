import { type Token, tokenKind } from "./tokens.js";

/**
 * Visual previews for the Tokens tab (#750): what each token looks like, not just its text.
 * Pure: the component (`TokenPreview.tsx`) only turns a model into elements.
 */

/**
 * How a token is drawn. `none`: no preview (colour tokens keep the panel's swatch). `color`: a swatch for a token that
 * only resolves to a colour through `var()` (it isn't in the Color group). `text`: the value is the preview.
 */
export type PreviewKind = "none" | "color" | "spacing" | "radius" | "font-size" | "font-weight" | "font-family" | "shadow" | "text";

export type TokenPreviewModel =
  | { kind: "none" }
  | { kind: "text"; value: string }
  | { kind: "color"; value: string }
  /** `width` is the bar's drawn width in px (capped at `SPACING_CAP_PX`); `px` the real value. */
  | { kind: "spacing"; value: string; px: number; width: number; capped: boolean }
  | { kind: "radius"; value: string }
  /** `size` is the CSS font-size to draw "Ag" at (capped at `FONT_SIZE_CAP_PX`). */
  | { kind: "font-size"; value: string; size: string; capped: boolean }
  | { kind: "font-weight"; value: string }
  | { kind: "font-family"; value: string }
  | { kind: "shadow"; value: string };

/** Widest a spacing bar is drawn; bigger values show the cap and their px value. */
export const SPACING_CAP_PX = 96;
/** Largest "Ag" a font-size preview draws, so a 64px display size doesn't blow up the row. */
export const FONT_SIZE_CAP_PX = 24;
/** px per rem/em when converting (the browser default). */
export const ROOT_FONT_PX = 16;
/** How deep a `var()` chain is followed before giving up. */
const MAX_DEPTH = 16;

const VAR = /^var\(\s*(--[\w-]+)\s*(?:,\s*([\s\S]*))?\)$/;

/**
 * Follow `var(--x)` (and `var(--x, fallback)`) through the token list to a concrete value.
 * Cycle-safe: a reference back to a token already on the chain, an unknown name without a fallback,
 * or a chain deeper than `MAX_DEPTH` resolves to null.
 */
export function resolveTokenValue(value: string, tokens: readonly Token[]): string | null {
  const byName = new Map(tokens.map((t) => [t.name, t.value]));
  const seen = new Set<string>();
  let v = value.trim();
  for (let i = 0; i <= MAX_DEPTH; i++) {
    const m = VAR.exec(v);
    if (!m) return v;
    const name = m[1]!;
    const fallback = m[2]?.trim();
    if (seen.has(name)) return null;
    seen.add(name);
    const next = byName.get(name);
    if (next === undefined) {
      if (!fallback) return null;
      v = fallback;
    } else {
      v = next.trim();
    }
  }
  return null;
}

/** `16px` → 16, `1.5rem` → 24, `0` → 0; anything else (%, vw, calc()) → null. */
export function lengthToPx(value: string): number | null {
  const v = value.trim();
  if (v === "0") return 0;
  const m = /^(-?\d*\.?\d+)(px|rem|em)$/.exec(v);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] === "px" ? n : n * ROOT_FONT_PX;
}

const LENGTH = /^-?\d*\.?\d+(px|rem|em|%|vw|vh)$|^0$/;
const DURATION = /^-?\d*\.?\d+m?s$/;
const EASING = /^(cubic-bezier|steps|linear)\(|^(ease|ease-in|ease-out|ease-in-out|linear|step-start|step-end)$/;
const WEIGHT_VALUE = /^([1-9]00|normal|bold|bolder|lighter)$/;
const FAMILY_VALUE = /["',]|\b(sans-serif|serif|monospace|system-ui|cursive|fantasy|ui-sans-serif|ui-monospace|ui-serif)\b/;
/** Two or more lengths then (usually) a colour: `0 1px 2px rgba(...)`, `inset 0 0 0 1px #000`. */
const SHADOW_VALUE = /^(inset\s+)?-?\d*\.?\d+(px)?\s+-?\d*\.?\d+(px)?\b/;

const seg = (re: string) => new RegExp(`(^|[-_.])(${re})([-_.]|$)`);
const NAME_SHADOW = seg("shadow|shadows|elevation|ring|focus-ring");
const NAME_DURATION = seg("dur|duration|delay|ease|easing|motion|transition");
const NAME_SIZE = /font-?size|text-?size|type-?size|(^|[-_.])(fs|size)([-_.]|$)/;
const NAME_WEIGHT = /font-?weight|(^|[-_.])(fw|weight)([-_.]|$)/;
const NAME_FAMILY = /font-?family|(^|[-_.])(font|family|mono|sans|serif|typeface)([-_.]|$)/;

/** Which preview a token gets, from its name and its resolved value. */
export function previewKind(token: Pick<Token, "name" | "value">, resolved: string | null): PreviewKind {
  const name = token.name.toLowerCase();
  const v = (resolved ?? "").trim();
  if (tokenKind(token) === "color") return "none";
  if (resolved !== null && resolved !== token.value.trim() && tokenKind({ name: token.name, value: resolved }) === "color") return "color";
  if (!v) return "text";
  if (DURATION.test(v) || EASING.test(v) || NAME_DURATION.test(name)) return "text";
  if (NAME_SHADOW.test(name) || (SHADOW_VALUE.test(v) && !LENGTH.test(v))) return "shadow";
  if (/radius|rounded|corner/.test(name)) return "radius";
  if (NAME_WEIGHT.test(name) && WEIGHT_VALUE.test(v)) return "font-weight";
  if (NAME_SIZE.test(name) && LENGTH.test(v)) return "font-size";
  if (NAME_FAMILY.test(name) && !LENGTH.test(v) && !WEIGHT_VALUE.test(v)) return "font-family";
  if (!NAME_FAMILY.test(name) && FAMILY_VALUE.test(v) && !/\d/.test(v)) return "font-family";
  if (lengthToPx(v) !== null) return "spacing";
  return "text";
}

/** The preview for one token, resolving `var()` through the whole list. */
export function tokenPreview(token: Token, tokens: readonly Token[]): TokenPreviewModel {
  const resolved = resolveTokenValue(token.value, tokens);
  const kind = previewKind(token, resolved);
  const value = resolved ?? token.value;
  switch (kind) {
    case "none":
      return { kind: "none" };
    case "spacing": {
      const px = lengthToPx(value)!;
      const abs = Math.abs(px);
      return { kind, value, px, width: Math.min(abs, SPACING_CAP_PX), capped: abs > SPACING_CAP_PX };
    }
    case "font-size": {
      const px = lengthToPx(value);
      const capped = px !== null && px > FONT_SIZE_CAP_PX;
      return { kind, value, size: capped ? `${FONT_SIZE_CAP_PX}px` : value, capped };
    }
    case "color":
    case "radius":
    case "font-weight":
    case "font-family":
    case "shadow":
      return { kind, value };
    case "text":
      return { kind, value };
  }
}

/** `16` → "16px", `13.5` → "13.5px". */
export function pxLabel(px: number): string {
  return `${Math.round(px * 100) / 100}px`;
}
