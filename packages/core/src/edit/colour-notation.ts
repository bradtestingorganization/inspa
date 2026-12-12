/**
 * Colour tokens keep their notation (TK-5, #1692). The inspector's colour model and Figma speak hex (or the
 * `rgb()` a computed style gives), but a Tailwind v4 or shadcn theme writes `oklch()`, and other files `hsl()` or
 * `rgb(… / 50%)`. Writing the picker's hex over `--color-brand-500: oklch(0.62 0.19 259)` is churn, and lossy:
 * oklch reaches P3 colours hex can't.
 *
 * {@link formatColourLike} writes the new colour in the previous value's notation and precision: the same function
 * (`rgb`/`rgba`, `hsl`/`hsla`, `oklch`), comma or space syntax, the number of decimals per channel, `%` or unitless
 * lightness, `deg` on the hue, the alpha syntax (`/ 50%`, `/ 0.5`, `, 0.5`) and the hex length and case.
 *
 * Rules:
 * - Only a picker form is converted: `next` in hex or `rgb()`/`rgba()`. A value a person typed in another notation
 *   (`hsl()`, `oklch()`, `var(…)`, a named colour, `color-mix()`) is theirs and is written as typed.
 * - A no-op stays byte-identical: when `next` is the colour `previous` already shows (both rounded to 8-bit sRGB,
 *   `previous` clamped into sRGB first), `previous` comes back unchanged. That is what keeps an out-of-sRGB oklch
 *   value, which the editor can only show as its clamped hex, from being rewritten by a no-op edit.
 * - Alpha: `next`'s own alpha when it has one (8-digit hex, `rgb(… / a)`), else `previous`'s alpha.
 * - When the new colour is grey (no chroma or saturation), the previous hue is kept, so a hue doesn't churn to 0.
 *
 * Pure: no imports, so it can run anywhere (core writers, Figma accept, the browser).
 */

type Rgba = [number, number, number, number];

interface AlphaFmt {
  /** `/` (space syntax) or `,` (legacy comma syntax). */
  sep: "/" | ",";
  pct: boolean;
  dec: number;
}

type Notation =
  | { kind: "hex"; len: 3 | 4 | 6 | 8; upper: boolean }
  | {
      kind: "rgb";
      fn: string;
      commas: boolean;
      pct: boolean;
      dec: number;
      alpha: AlphaFmt | null;
    }
  | {
      kind: "hsl";
      fn: string;
      commas: boolean;
      dec: [number, number, number];
      unitless: boolean;
      deg: boolean;
      alpha: AlphaFmt | null;
      hue: number;
    }
  | {
      kind: "oklch";
      fn: string;
      lPct: boolean;
      dec: [number, number, number];
      deg: boolean;
      alpha: AlphaFmt | null;
      hue: number;
    };

const NUM = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/** Decimals written in a number token (`0.620` → 3, `259` → 0, `62.5%` → 1). */
function decimals(tok: string): number {
  const m = /\.(\d+)/.exec(tok.replace(/(%|deg)$/i, ""));
  return m ? m[1]!.length : 0;
}

function num(tok: string | undefined, unit = ""): number | null {
  if (tok === undefined) return null;
  let t = tok.trim().toLowerCase();
  if (unit && t.endsWith(unit)) t = t.slice(0, -unit.length);
  return NUM.test(t) ? Number(t) : null;
}

interface Fn {
  fn: string;
  commas: boolean;
  /** The colour channels, as written. */
  parts: string[];
  /** The alpha token, as written, or null. */
  alpha: string | null;
}

/** `name(a b c / d)` or `name(a, b, c, d)` split into its tokens; null for anything else. */
function splitFn(value: string): Fn | null {
  const m = /^([a-z]+)\(\s*([^()]*?)\s*\)$/i.exec(value.trim());
  if (!m) return null;
  const fn = m[1]!;
  const body = m[2]!;
  if (body.includes(",")) {
    const parts = body.split(",").map((s) => s.trim());
    if (parts.length !== 3 && parts.length !== 4) return null;
    if (parts.some((p) => !p || /\s|\//.test(p))) return null;
    return {
      fn,
      commas: true,
      parts: parts.slice(0, 3),
      alpha: parts[3] ?? null,
    };
  }
  const [main, alpha, extra] = body.split("/").map((s) => s.trim());
  if (extra !== undefined || main === undefined) return null;
  const parts = main.split(/\s+/).filter(Boolean);
  if (parts.length !== 3) return null;
  if (alpha !== undefined && (!alpha || /\s/.test(alpha))) return null;
  return { fn, commas: false, parts, alpha: alpha ?? null };
}

function alphaValue(tok: string | null): number | null {
  if (tok === null) return 1;
  const pct = tok.endsWith("%");
  const n = num(tok, "%");
  if (n === null) return null;
  return clamp(pct ? n / 100 : n, 0, 1);
}

function alphaFmt(f: Fn): AlphaFmt | null {
  if (f.alpha === null) return null;
  return {
    sep: f.commas ? "," : "/",
    pct: f.alpha.endsWith("%"),
    dec: decimals(f.alpha),
  };
}

const clamp = (n: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, n));

// ---- colour maths (sRGB 0..255 ⇄ HSL, OKLCH) ----

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] =
    hue < 60
      ? [c, x, 0]
      : hue < 120
        ? [x, c, 0]
        : hue < 180
          ? [0, c, x]
          : hue < 240
            ? [0, x, c]
            : hue < 300
              ? [x, 0, c]
              : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [Number.NaN, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h =
    max === R
      ? ((G - B) / d) % 6
      : max === G
        ? (B - R) / d + 2
        : (R - G) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return [h, s, l];
}

const toLinear = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (v: number) =>
  255 *
  (v <= 0.0031308
    ? 12.92 * v
    : 1.055 * Math.sign(v) * Math.abs(v) ** (1 / 2.4) - 0.055);

function rgbToOklch(r: number, g: number, b: number): [number, number, number] {
  const [R, G, B] = [toLinear(r), toLinear(g), toLinear(b)];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const C = Math.hypot(a, bb);
  let H = (Math.atan2(bb, a) * 180) / Math.PI;
  if (H < 0) H += 360;
  return [L, C, C < 1e-4 ? Number.NaN : H];
}

function oklchToRgb(L: number, C: number, H: number): [number, number, number] {
  const hr = ((Number.isFinite(H) ? H : 0) * Math.PI) / 180;
  const a = C * Math.cos(hr);
  const b = C * Math.sin(hr);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

// ---- reading a value ----

interface Parsed {
  notation: Notation;
  /** Unclamped sRGB 0..255 (an out-of-gamut oklch can fall outside) and alpha 0..1. */
  rgba: Rgba;
  /** Whether the value wrote an alpha of its own. */
  hasAlpha: boolean;
}

function parseColour(value: string): Parsed | null {
  const v = value.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(v);
  if (hex) {
    const h = hex[1]!;
    const full = h.length <= 4 ? [...h].map((c) => c + c).join("") : h;
    const [r, g, b] = [0, 2, 4].map((k) =>
      parseInt(full.slice(k, k + 2), 16),
    ) as [number, number, number];
    const a = full.length === 8 ? parseInt(full.slice(6, 8), 16) / 255 : 1;
    return {
      notation: {
        kind: "hex",
        len: h.length as 3 | 4 | 6 | 8,
        upper: /[A-F]/.test(h) && !/[a-f]/.test(h),
      },
      rgba: [r, g, b, a],
      hasAlpha: full.length === 8,
    };
  }
  const f = splitFn(v);
  if (!f) return null;
  const a = alphaValue(f.alpha);
  if (a === null) return null;
  const fn = f.fn.toLowerCase();
  if (fn === "rgb" || fn === "rgba") {
    const pct = f.parts.map((p) => p.endsWith("%"));
    if (pct.some((p) => p !== pct[0])) return null;
    const ch = f.parts.map((p) => num(p, "%"));
    if (ch.some((n) => n === null)) return null;
    const rgb = (ch as number[]).map((n) => (pct[0] ? (n / 100) * 255 : n)) as [
      number,
      number,
      number,
    ];
    return {
      notation: {
        kind: "rgb",
        fn: f.fn,
        commas: f.commas,
        pct: pct[0]!,
        dec: Math.max(...f.parts.map(decimals)),
        alpha: alphaFmt(f),
      },
      rgba: [...rgb, a],
      hasAlpha: f.alpha !== null,
    };
  }
  if (fn === "hsl" || fn === "hsla") {
    const deg = /deg$/i.test(f.parts[0]!);
    const h = num(f.parts[0], "deg");
    const unitless = !f.parts[1]!.endsWith("%");
    if (unitless !== !f.parts[2]!.endsWith("%")) return null;
    const s = num(f.parts[1], "%");
    const l = num(f.parts[2], "%");
    if (h === null || s === null || l === null) return null;
    return {
      notation: {
        kind: "hsl",
        fn: f.fn,
        commas: f.commas,
        dec: f.parts.map(decimals) as [number, number, number],
        unitless,
        deg,
        alpha: alphaFmt(f),
        hue: h,
      },
      rgba: [...hslToRgb(h, clamp(s / 100, 0, 1), clamp(l / 100, 0, 1)), a],
      hasAlpha: f.alpha !== null,
    };
  }
  if (fn === "oklch") {
    const lPct = f.parts[0]!.endsWith("%");
    const deg = /deg$/i.test(f.parts[2]!);
    const L = num(f.parts[0], "%");
    const C = num(f.parts[1]);
    const H = num(f.parts[2], "deg");
    if (L === null || C === null || H === null) return null;
    return {
      notation: {
        kind: "oklch",
        fn: f.fn,
        lPct,
        dec: f.parts.map(decimals) as [number, number, number],
        deg,
        alpha: alphaFmt(f),
        hue: H,
      },
      rgba: [...oklchToRgb(lPct ? L / 100 : L, Math.max(0, C), H), a],
      hasAlpha: f.alpha !== null,
    };
  }
  return null;
}

// ---- writing a value ----

/** `n` with at most `dec` decimals, trailing zeros dropped (`0.600` → `0.6`, `-0` → `0`). */
function fmt(n: number, dec: number): string {
  const s = n.toFixed(dec);
  const t = dec > 0 ? s.replace(/\.?0+$/, "") : s;
  return t === "-0" ? "0" : t;
}

function alphaText(a: number, f: AlphaFmt | null, commas: boolean): string {
  const af: AlphaFmt = f ?? { sep: commas ? "," : "/", pct: false, dec: 2 };
  const body = af.pct
    ? `${fmt(a * 100, af.dec)}%`
    : fmt(a, Math.max(af.dec, af.dec === 0 ? 2 : 0));
  return af.sep === "," ? `, ${body}` : ` / ${body}`;
}

function byte(n: number): number {
  return Math.round(clamp(n, 0, 255));
}

function write(
  n: Notation,
  [r, g, b, a]: Rgba,
  keepAlphaSyntax: boolean,
): string {
  const showAlpha = a < 1 || keepAlphaSyntax;
  if (n.kind === "hex") {
    const bytes = [byte(r), byte(g), byte(b)];
    const ab = Math.round(clamp(a, 0, 1) * 255);
    const withAlpha = n.len === 8 || n.len === 4 || ab < 255;
    const all = withAlpha ? [...bytes, ab] : bytes;
    const short =
      (n.len === 3 || n.len === 4) && all.every((x) => x % 17 === 0);
    const out = short
      ? all.map((x) => (x / 17).toString(16)).join("")
      : all.map((x) => x.toString(16).padStart(2, "0")).join("");
    return `#${n.upper ? out.toUpperCase() : out}`;
  }
  const sep = n.kind !== "oklch" && n.commas ? ", " : " ";
  if (n.kind === "rgb") {
    const ch = [r, g, b].map((c) =>
      n.pct
        ? `${fmt((clamp(c, 0, 255) / 255) * 100, n.dec)}%`
        : fmt(clamp(c, 0, 255), n.dec),
    );
    return `${n.fn}(${ch.join(sep)}${showAlpha ? alphaText(a, n.alpha, n.commas) : ""})`;
  }
  if (n.kind === "hsl") {
    const [h, s, l] = rgbToHsl(
      clamp(r, 0, 255),
      clamp(g, 0, 255),
      clamp(b, 0, 255),
    );
    const hue = Number.isFinite(h) && s > 1e-4 ? h : n.hue;
    const pc = n.unitless ? "" : "%";
    const parts = [
      `${fmt(hue, n.dec[0])}${n.deg ? "deg" : ""}`,
      `${fmt(s * 100, n.dec[1])}${pc}`,
      `${fmt(l * 100, n.dec[2])}${pc}`,
    ];
    return `${n.fn}(${parts.join(sep)}${showAlpha ? alphaText(a, n.alpha, n.commas) : ""})`;
  }
  const [L, C, H] = rgbToOklch(r, g, b);
  const c = fmt(C, n.dec[1]);
  const hue = Number.isFinite(H) && Number(c) !== 0 ? H : n.hue;
  const parts = [
    n.lPct ? `${fmt(L * 100, n.dec[0])}%` : fmt(L, n.dec[0]),
    c,
    `${fmt(hue, n.dec[2])}${n.deg ? "deg" : ""}`,
  ];
  return `${n.fn}(${parts.join(" ")}${showAlpha ? alphaText(a, n.alpha, false) : ""})`;
}

const sameColour = (x: Rgba, y: Rgba) =>
  x.slice(0, 3).every((c, i) => byte(c) === byte(y[i]!)) &&
  Math.round(x[3] * 255) === Math.round(y[3] * 255);

/** Whether `value` is a form a colour picker writes (hex or `rgb()`), the only forms {@link formatColourLike} converts. */
export function isPickerColour(value: string): boolean {
  const p = parseColour(value);
  return !!p && (p.notation.kind === "hex" || p.notation.kind === "rgb");
}

/**
 * `next` written in `previous`'s colour notation and precision (see the module comment). Returns `next` unchanged
 * when either isn't a colour this reads, or `next` isn't a picker form; returns `previous` unchanged when `next` is
 * the colour it already is.
 */
export function formatColourLike(previous: string, next: string): string {
  if (previous === next) return previous;
  const prev = parseColour(previous);
  const nx = parseColour(next);
  if (!prev || !nx) return next;
  if (nx.notation.kind !== "hex" && nx.notation.kind !== "rgb") return next;
  const rgba: Rgba = [
    nx.rgba[0],
    nx.rgba[1],
    nx.rgba[2],
    nx.hasAlpha ? nx.rgba[3] : prev.rgba[3],
  ];
  if (sameColour(prev.rgba, rgba)) return previous;
  return write(prev.notation, rgba, prev.hasAlpha);
}

/**
 * A new colour token's value written like `sample`, the colour token it is placed next to (Make token, Figma accept
 * of a new variable): `sample`'s notation and precision, but `next`'s own colour and alpha (a new token doesn't
 * inherit its neighbour's alpha). Returns `next` unchanged when either isn't a colour this reads, `next` isn't a
 * picker form (hex or `rgb()`), or `next` is already in `sample`'s notation (hex next to hex, rgb next to rgb).
 */
export function formatNewColourLike(sample: string, next: string): string {
  const prev = parseColour(sample);
  const nx = parseColour(next);
  if (!prev || !nx) return next;
  if (nx.notation.kind !== "hex" && nx.notation.kind !== "rgb") return next;
  // Already in the neighbour's notation (hex next to hex, rgb next to rgb): as given, so a typed `#f0f` stays.
  if (nx.notation.kind === prev.notation.kind) return next;
  // Alpha is written only when the new colour has some (in the sample's alpha syntax when it has one).
  const n = prev.notation;
  const opaqueHex =
    n.kind === "hex" && Math.round(nx.rgba[3] * 255) === 255
      ? { ...n, len: n.len === 4 ? 3 : n.len === 8 ? 6 : n.len }
      : n;
  return write(opaqueHex as Notation, nx.rgba, false);
}
