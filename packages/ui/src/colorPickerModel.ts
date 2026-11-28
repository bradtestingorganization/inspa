/**
 * The Ink colour picker's maths (ColorPicker.tsx): CSS colour text ⇄ HSV + alpha, and the recent custom colours.
 * Pure: no React, no DOM (the recent list takes its storage as an argument).
 */

/** Hue 0–360, saturation and value 0–1, alpha 0–1. */
export interface Hsva {
  h: number;
  s: number;
  v: number;
  a: number;
}

/** Red, green, blue 0–255 and alpha 0–1. */
export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()` / `rgba()` (comma or space syntax, `/ a`), else null. */
export function parseCss(value: string): Rgba | null {
  const s = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
  if (hex) {
    let h = hex[1]!;
    if (h.length <= 4) h = [...h].map((c) => c + c).join("");
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? Math.round((n(6) / 255) * 1000) / 1000 : 1 };
  }
  const fn = /^rgba?\(\s*([\d.]+%?)[\s,]+([\d.]+%?)[\s,]+([\d.]+%?)\s*(?:[,/]\s*([\d.]+%?))?\s*\)$/.exec(s);
  if (fn) {
    const ch = (t: string) => clamp(Math.round(t.endsWith("%") ? (parseFloat(t) / 100) * 255 : parseFloat(t)), 0, 255);
    const a = fn[4] === undefined ? 1 : fn[4].endsWith("%") ? parseFloat(fn[4]) / 100 : parseFloat(fn[4]);
    return { r: ch(fn[1]!), g: ch(fn[2]!), b: ch(fn[3]!), a: clamp(a, 0, 1) };
  }
  if (s === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  return null;
}

export function rgbToHsv({ r, g, b, a }: Rgba): Hsva {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const d = max - Math.min(R, G, B);
  let h = 0;
  if (d) {
    if (max === R) h = ((G - B) / d) % 6;
    else if (max === G) h = (B - R) / d + 2;
    else h = (R - G) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max ? d / max : 0, v: max, a };
}

export function hsvToRgb({ h, s, v, a }: Hsva): Rgba {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255);
  };
  return { r: f(5), g: f(3), b: f(1), a };
}

const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, "0");

/** `#rrggbb` (alpha dropped). */
export function rgbHex({ r, g, b }: Rgba): string {
  return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
}

/** Two decimals at most: `0.5`, `0.33`, `1`. */
const alpha = (a: number) => String(Math.round(a * 100) / 100);

/** The CSS a pick writes: `#rrggbb` when opaque, else `rgba(r, g, b, a)`. */
export function toCss(c: Hsva): string {
  const rgb = hsvToRgb(c);
  return c.a >= 1 ? rgbHex(rgb) : `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha(c.a)})`;
}

/** A colour as HSVA, or null when it can't be read (a token reference, a named colour). */
export function parseHsva(value: string): Hsva | null {
  const rgb = parseCss(value);
  return rgb ? rgbToHsv(rgb) : null;
}

/** The hex field's text: `#rrggbb`, or `#rrggbbaa` when translucent. */
export function hexText(c: Hsva): string {
  const rgb = hsvToRgb(c);
  return c.a >= 1 ? rgbHex(rgb) : `${rgbHex(rgb)}${hex2(c.a * 255)}`;
}

/** What the hex field accepts: with or without `#`, 3/4/6/8 digits. */
export function parseHexInput(text: string): Hsva | null {
  const t = text.trim().replace(/^#?/, "#");
  return /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(t) ? parseHsva(t) : null;
}

/** Arrow-key step on a slider: 1, or 10 with Shift; Home/End jump to the ends. Null for other keys. */
export function sliderKey(key: string, shift: boolean, value: number, min: number, max: number): number | null {
  const step = shift ? 10 : 1;
  switch (key) {
    case "ArrowRight":
    case "ArrowUp":
      return clamp(value + step, min, max);
    case "ArrowLeft":
    case "ArrowDown":
      return clamp(value - step, min, max);
    case "PageUp":
      return clamp(value + 10, min, max);
    case "PageDown":
      return clamp(value - 10, min, max);
    case "Home":
      return min;
    case "End":
      return max;
    default:
      return null;
  }
}

/** Recent custom colours: newest first, no repeats (case-insensitive), at most `max`. */
export function pushRecent(list: readonly string[], colour: string, max = 8): string[] {
  const c = colour.trim();
  if (!c) return [...list];
  return [c, ...list.filter((x) => x.toLowerCase() !== c.toLowerCase())].slice(0, max);
}

export const RECENT_KEY = "inspa:recent-colours";

/** The stored recent list; empty when storage is missing, blocked or holds something else. */
export function readRecent(storage: Pick<Storage, "getItem"> | null | undefined): string[] {
  try {
    const raw = storage?.getItem(RECENT_KEY);
    const v: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 8) : [];
  } catch {
    return [];
  }
}

export function writeRecent(storage: Pick<Storage, "setItem"> | null | undefined, list: readonly string[]): void {
  try {
    storage?.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    // Private window or blocked storage: the list lives for this session only.
  }
}
