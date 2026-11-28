/**
 * Eyedropper (#382): which design token a colour sampled from the page is.
 *
 * The overlay (`vite-plugin/src/overlay/eyedropper.ts`) reports an element's
 * computed text, background and border colours; this module names each one
 * with the colour token it equals, or the nearest token and how far off it is
 * (ΔE, CIE76 in CIELAB: under ~2.3 is barely visible), and turns a pick into the
 * Inspector's pending change (`StyleChange`): the token (default) or the raw
 * value marked off-system, like the Page audit.
 *
 * Pure: no React, no DOM. `Eyedropper.tsx` renders it.
 */
import { parseRgba } from "@inspa/core/contrast";
import { tokensFor, tokenChange } from "./inspectorModel.js";
import type { ColorSample, StyleChange } from "./protocol.js";
import type { Token } from "./tokens.js";

/** One sampled colour, named against the tokens. */
export interface ColorMatch {
  /** The computed value as sampled (`rgb(227, 246, 236)`). */
  value: string;
  /** The value as `#rrggbb` (or `#rrggbbaa` with alpha), or "" when it isn't a colour. */
  hex: string;
  /**
   * - `token`: equals a token (`token` is its name)
   * - `nearest`: off-token (`token` is the nearest, `deltaE` how far)
   * - `transparent`: fully transparent and no token is
   * - `none`: not a colour, or the repo has no colour tokens
   */
  kind: "token" | "nearest" | "transparent" | "none";
  token?: string;
  /** ΔE (CIE76) to `token`, 1 decimal; alpha differences count as 100 per unit. */
  deltaE?: number;
}

/** The three colours a pick can take, and the property each one sets. */
export type ColorRole = "text" | "background" | "border";
export const COLOR_ROLES: readonly ColorRole[] = ["text", "background", "border"];
export const ROLE_LABELS: Record<ColorRole, string> = { text: "Text", background: "Background", border: "Border" };
export const ROLE_PROPS: Record<ColorRole, string> = { text: "color", background: "background-color", border: "border-color" };

type Rgba = [number, number, number, number];

const hex2 = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");

/** `#rrggbb`, or `#rrggbbaa` when not opaque. */
export function toHex(c: Rgba): string {
  const a = c[3] >= 0.999 ? "" : hex2(c[3] * 255);
  return `#${hex2(c[0])}${hex2(c[1])}${hex2(c[2])}${a}`;
}

/** sRGB (0–255) → CIELAB (D65). */
export function toLab(r: number, g: number, b: number): [number, number, number] {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const x = (R * 0.4124564 + G * 0.3575761 + B * 0.1804375) / 0.95047;
  const y = R * 0.2126729 + G * 0.7151522 + B * 0.072175;
  const z = (R * 0.0193339 + G * 0.119192 + B * 0.9503041) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (t * 24389) / 27 / 116 + 16 / 116);
  const [fx, fy, fz] = [f(x), f(y), f(z)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** ΔE (CIE76) between two colours, plus 100 × their alpha difference. */
export function deltaE(a: Rgba, b: Rgba): number {
  const [l1, a1, b1] = toLab(a[0], a[1], a[2]);
  const [l2, a2, b2] = toLab(b[0], b[1], b[2]);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2) + Math.abs(a[3] - b[3]) * 100;
}

/** Name a sampled colour with the colour token it equals, else the nearest one. */
export function matchColor(value: string, tokens: readonly Token[]): ColorMatch {
  const v = value.trim();
  const c = parseRgba(v) as Rgba | undefined;
  if (!c) return { value: v, hex: "", kind: "none" };
  const hex = toHex(c);
  const list = tokensFor("color", tokens)
    .map((t) => ({ t, c: parseRgba(t.value) as Rgba | undefined }))
    .filter((x): x is { t: Token; c: Rgba } => !!x.c);
  const transparent = c[3] <= 0.001;
  // Fully transparent: any transparent token is it, whatever its RGB.
  if (transparent) {
    const t = list.find((x) => x.c[3] <= 0.001);
    return t ? { value: v, hex, kind: "token", token: t.t.name, deltaE: 0 } : { value: v, hex, kind: "transparent" };
  }
  let best: { t: Token; d: number } | null = null;
  for (const x of list) {
    if (x.c[3] <= 0.001) continue;
    const d = deltaE(c, x.c);
    if (!best || d < best.d) best = { t: x.t, d };
  }
  if (!best) return { value: v, hex, kind: "none" };
  // Same 8-bit RGB and alpha within rounding is the token itself.
  const exact = list.find((x) => x.c[0] === c[0] && x.c[1] === c[1] && x.c[2] === c[2] && Math.abs(x.c[3] - c[3]) < 0.005);
  if (exact) return { value: v, hex, kind: "token", token: exact.t.name, deltaE: 0 };
  return { value: v, hex, kind: "nearest", token: best.t.name, deltaE: Math.round(best.d * 10) / 10 };
}

/** `--color-success-bg`, `nearest: --color-ink (ΔE 2.3)`, `transparent`, `off-system`. */
export function matchLabel(m: ColorMatch): string {
  if (m.kind === "token") return m.token!;
  if (m.kind === "nearest") return `nearest: ${m.token} (ΔE ${m.deltaE})`;
  if (m.kind === "transparent") return "transparent";
  return m.hex ? "off-system" : "none";
}

/** A sample's three colours, matched. A role whose colour is missing (no border) is left out. */
export function matchSample(sample: ColorSample, tokens: readonly Token[]): Partial<Record<ColorRole, ColorMatch>> {
  const out: Partial<Record<ColorRole, ColorMatch>> = {};
  for (const role of COLOR_ROLES) {
    const v = sample[role];
    if (typeof v === "string" && v.trim()) out[role] = matchColor(v, tokens);
  }
  return out;
}

/** Which colour of a picked element to offer first: its background, unless that is transparent. */
export function defaultRole(matches: Partial<Record<ColorRole, ColorMatch>>): ColorRole {
  const bg = matches.background;
  if (bg && bg.kind !== "transparent" && bg.kind !== "none") return "background";
  return matches.text ? "text" : (COLOR_ROLES.find((r) => matches[r]) ?? "background");
}

/**
 * The pending Inspector change a pick makes on `target`: the token itself, the
 * nearest token (default for off-token picks) or, with `raw`, the sampled value as
 * hex marked off-system. Null when there is nothing to set.
 */
export function pickChange(m: ColorMatch, target: ColorRole, raw = false): StyleChange | null {
  const prop = ROLE_PROPS[target];
  if (m.kind === "token") return tokenChange(prop, m.token!);
  if (m.kind === "transparent") return { prop, value: "transparent" };
  if (m.kind === "nearest" && !raw) return tokenChange(prop, m.token!);
  if (!m.hex) return null;
  return { prop, value: m.hex, offSystem: true };
}
