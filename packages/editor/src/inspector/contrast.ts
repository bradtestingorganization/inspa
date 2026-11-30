/**
 * IN-9 contrast (master doc › E09 Inspector): WCAG 2 contrast of the text colour on the nearest opaque background, from
 * the facts the frame's overlay reports (`inspa:styles`' a11y: the element's `color`, then its backgrounds innermost
 * first). Pure.
 */

export interface A11yLite {
  color: string;
  backgrounds: readonly string[];
  fontSize: string;
  fontWeight: string;
  backgroundImage?: boolean;
  missingLabel: boolean;
  role: string;
}

type Rgba = [number, number, number, number];

/** `rgb(r, g, b)` / `rgba(r, g, b, a)` (what getComputedStyle gives) as numbers, or null. */
export function parseRgb(v: string): Rgba | null {
  const m = /^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(v.trim());
  if (!m) return null;
  const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  return [Number(m[1]), Number(m[2]), Number(m[3]), a];
}

const lin = (c: number) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const lum = ([r, g, b]: Rgba) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);

/** `fg` over `bg` when `fg` is translucent. */
const over = (fg: Rgba, bg: Rgba): Rgba => [0, 1, 2].map((i) => fg[i]! * fg[3] + bg[i]! * (1 - fg[3])).concat(1) as Rgba;

export interface Contrast {
  ratio: number;
  /** WCAG AA for this text size: 3 for large text (18.66 px bold, 24 px), else 4.5. */
  need: number;
  pass: boolean;
  /** An image sits behind the text, so the ratio is a guess. */
  approximate: boolean;
}

/** The text's contrast, or null when a colour isn't readable (a gradient, `color-mix`). */
export function contrastOf(f: A11yLite): Contrast | null {
  const fg = parseRgb(f.color);
  if (!fg) return null;
  // The backgrounds are innermost first; the last one is the first opaque one (or the page, taken as white).
  let bg: Rgba = [255, 255, 255, 1];
  for (const b of [...f.backgrounds].reverse()) {
    const c = parseRgb(b);
    if (c && c[3] > 0) bg = c[3] >= 1 ? c : over(c, bg);
  }
  const text = fg[3] < 1 ? over(fg, bg) : fg;
  const [hi, lo] = [lum(text), lum(bg)].sort((a, b) => b - a) as [number, number];
  const ratio = Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
  const px = parseFloat(f.fontSize) || 16;
  const bold = (parseInt(f.fontWeight, 10) || 400) >= 700;
  const need = px >= 24 || (bold && px >= 18.66) ? 3 : 4.5;
  return { ratio, need, pass: ratio >= need, approximate: !!f.backgroundImage };
}

/** `rgb(r, g, b)` as `#rrggbb`, or null. */
export function toHex(v: string): string | null {
  const c = parseRgb(v);
  return c
    ? "#" +
        c
          .slice(0, 3)
          .map((n) => Math.round(n).toString(16).padStart(2, "0"))
          .join("")
    : null;
}
