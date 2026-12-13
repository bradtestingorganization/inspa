/**
 * DTCG 2025.10 token values (#1694, TK-6). Since the format's first stable version a colour
 * `$value` is an object (`{ "colorSpace": "srgb", "components": [1, 0, 0], "alpha"?, "hex"? }`)
 * and a dimension is `{ "value": 16, "unit": "px" }`. inspa's token model holds CSS text, so
 * this module converts both ways: object → CSS for reading, CSS → object parts for writing
 * (token-json.ts splices only the parts that change) and for the handoff export.
 *
 * The type of an object value comes from `$type` (the token's own or the nearest group's),
 * never from the value's shape: the format says tools must not guess it.
 */

export interface DtcgColor {
  colorSpace: string;
  components: Array<number | "none">;
  alpha?: number;
  hex?: string;
}

export interface DtcgDimension {
  value: number;
  unit: string;
}

/** A number as short text: at most `decimals` places, no trailing zeros, no `-0`. */
export function formatDtcgNumber(n: number, decimals = 4): string {
  const r = Number(n.toFixed(decimals));
  return String(Object.is(r, -0) ? 0 : r);
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** `{ "$ref": "#/color/brand" }` (or `#/color/brand/$value`) → `{color.brand}`; else undefined. */
export function dtcgRefAlias(value: unknown): string | undefined {
  if (!isObj(value) || Object.keys(value).length !== 1 || typeof value.$ref !== "string") return undefined;
  const m = /^#\/(.+?)(?:\/\$value)?$/.exec(value.$ref);
  if (!m) return undefined;
  const parts = m[1]!.split("/").map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  if (parts.some((p) => !p || p.startsWith("$"))) return undefined;
  return `{${parts.join(".")}}`;
}

/** `{color.brand}` → `#/color/brand/$value`. */
export function dtcgAliasRef(alias: string): string | undefined {
  const m = /^\{([^{}]+)\}$/.exec(alias.trim());
  if (!m) return undefined;
  return `#/${m[1]!
    .split(".")
    .map((p) => p.replace(/~/g, "~0").replace(/\//g, "~1"))
    .join("/")}/$value`;
}

/** Whether any part of `value` (below the top level) is a `$ref`: a property-level reference. */
export function hasPropertyRef(value: unknown): boolean {
  const walk = (v: unknown, top: boolean): boolean => {
    if (Array.isArray(v)) return v.some((x) => walk(x, false));
    if (!isObj(v)) return false;
    if (!top && "$ref" in v) return true;
    return Object.values(v).some((x) => walk(x, false));
  };
  return walk(value, true);
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** CSS text for a DTCG colour object; undefined when it isn't one. */
export function dtcgColorToCss(value: unknown): string | undefined {
  if (!isObj(value) || typeof value.colorSpace !== "string" || !Array.isArray(value.components)) return undefined;
  const comps = value.components as unknown[];
  if (comps.length !== 3 || !comps.every((c) => num(c) || c === "none")) return undefined;
  const alpha = num(value.alpha) ? value.alpha : undefined;
  const space = value.colorSpace;
  const hex = typeof value.hex === "string" && /^#[0-9a-fA-F]{6}$/.test(value.hex) ? value.hex : undefined;
  if (space === "srgb" && hex) {
    if (alpha === undefined || alpha === 1) return hex;
    return `${hex}${Math.round(alpha * 255)
      .toString(16)
      .padStart(2, "0")}`;
  }
  const c = comps.map((x) => (x === "none" ? "none" : formatDtcgNumber(x as number, 6)));
  const a = alpha === undefined || alpha === 1 ? "" : ` / ${formatDtcgNumber(alpha, 4)}`;
  switch (space) {
    case "hsl":
      return `hsl(${c[0]} ${c[1]}% ${c[2]}%${a})`;
    case "hwb":
      return `hwb(${c[0]} ${c[1]}% ${c[2]}%${a})`;
    case "oklch":
    case "oklab":
    case "lab":
    case "lch":
      return `${space}(${c.join(" ")}${a})`;
    case "srgb":
    case "srgb-linear":
    case "display-p3":
    case "a98-rgb":
    case "prophoto-rgb":
    case "rec2020":
    case "xyz-d65":
    case "xyz-d50":
      return `color(${space} ${c.join(" ")}${a})`;
    default:
      return undefined;
  }
}

/** The DTCG 2025.10 dimension units. */
const DIMENSION_UNITS = new Set(["px", "rem"]);

/** CSS text for a DTCG dimension (or duration) object: `{ value: 16, unit: "px" }` → `16px`. */
export function dtcgDimensionToCss(value: unknown): string | undefined {
  if (!isObj(value) || !num(value.value) || typeof value.unit !== "string" || !/^[a-z%]+$/i.test(value.unit)) return undefined;
  return `${formatDtcgNumber(value.value, 6)}${value.unit}`;
}

/** CSS text for an object `$value` of `type`, or undefined when inspa doesn't model it. */
export function dtcgObjectToCss(value: unknown, type: string | undefined): string | undefined {
  const alias = dtcgRefAlias(value);
  if (alias) return alias;
  if (type === "color") return dtcgColorToCss(value);
  if (type === "dimension" || type === "duration") return dtcgDimensionToCss(value);
  return undefined;
}

/** `16px` / `1.5rem` → `{ value, unit }`; units outside `units` → undefined. */
export function cssToDtcgDimension(css: string, units: ReadonlySet<string> = DIMENSION_UNITS): DtcgDimension | undefined {
  const m = /^\s*(-?(?:\d+\.?\d*|\.\d+))([a-z%]+)\s*$/i.exec(css);
  if (m && units.has(m[2]!.toLowerCase())) return { value: Number(m[1]), unit: m[2]!.toLowerCase() };
  if (/^\s*0\s*$/.test(css)) return { value: 0, unit: "px" };
  return undefined;
}

// ------------------------------------------------------------------- colour parsing and spaces

/** A parsed CSS colour: its own space and components, plus alpha. */
interface ParsedColor {
  space: string;
  components: number[];
  alpha: number;
}

const toNum = (s: string, pct = 1): number => (s.endsWith("%") ? (Number(s.slice(0, -1)) / 100) * pct : Number(s));

function parseCssColor(css: string): ParsedColor | undefined {
  const v = css.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(v);
  if (hex) {
    let h = hex[1]!;
    if (h.length <= 4) h = [...h].map((x) => x + x).join("");
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255;
    return { space: "srgb", components: [n(0), n(2), n(4)], alpha: h.length === 8 ? n(6) : 1 };
  }
  const fn = /^([a-z0-9-]+)\(\s*(.*?)\s*\)$/.exec(v);
  if (!fn) return undefined;
  let name = fn[1]!;
  let args = fn[2]!
    .replace(/,/g, " ")
    .replace(/\s*\/\s*/, " / ")
    .split(/\s+/);
  if (name === "color") {
    name = args[0]!;
    args = args.slice(1);
  }
  const slash = args.indexOf("/");
  const alphaText = slash >= 0 ? args[slash + 1] : args.length === 4 ? args[3] : undefined;
  const c = (slash >= 0 ? args.slice(0, slash) : args.slice(0, 3)).slice(0, 3);
  if (c.length !== 3 || c.some((x) => !/^-?(?:\d+\.?\d*|\.\d+)(?:%|deg)?$/.test(x))) return undefined;
  const alpha = alphaText === undefined ? 1 : toNum(alphaText);
  if (!Number.isFinite(alpha)) return undefined;
  const d = (x: string) => Number(x.replace(/deg$/, ""));
  switch (name) {
    case "rgb":
    case "rgba":
      return { space: "srgb", components: c.map((x) => (x.endsWith("%") ? toNum(x) : Number(x) / 255)), alpha };
    case "hsl":
    case "hsla":
      return { space: "hsl", components: [d(c[0]!), Number(c[1]!.replace("%", "")), Number(c[2]!.replace("%", ""))], alpha };
    case "oklch":
      return { space: "oklch", components: [toNum(c[0]!), toNum(c[1]!, 0.4), d(c[2]!)], alpha };
    case "oklab":
      return { space: "oklab", components: [toNum(c[0]!), toNum(c[1]!, 0.4), toNum(c[2]!, 0.4)], alpha };
    default:
      if (["srgb", "srgb-linear", "display-p3", "a98-rgb", "prophoto-rgb", "rec2020", "xyz-d65", "xyz-d50", "lab", "lch", "hwb"].includes(name)) {
        return { space: name, components: c.map((x) => (x.endsWith("%") ? toNum(x) : d(x))), alpha };
      }
      return undefined;
  }
}

function hslToSrgb([h, s, l]: number[]): number[] {
  const S = s! / 100;
  const L = l! / 100;
  const f = (n: number) => {
    const k = (n + h! / 30) % 12;
    return L - S * Math.min(L, 1 - L) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

function srgbToHsl([r, g, b]: number[]): number[] {
  const max = Math.max(r!, g!, b!);
  const min = Math.min(r!, g!, b!);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d) {
    s = l === 0 || l === 1 ? 0 : (max - l) / Math.min(l, 1 - l);
    if (max === r) h = (g! - b!) / d + (g! < b! ? 6 : 0);
    else if (max === g) h = (b! - r!) / d + 2;
    else h = (r! - g!) / d + 4;
    h *= 60;
  }
  return [h, s * 100, l * 100];
}

const lin = (c: number) => (Math.abs(c) <= 0.04045 ? c / 12.92 : Math.sign(c) * ((Math.abs(c) + 0.055) / 1.055) ** 2.4);
const gam = (c: number) => (Math.abs(c) <= 0.0031308 ? c * 12.92 : Math.sign(c) * (1.055 * Math.abs(c) ** (1 / 2.4) - 0.055));

function srgbToOklab(rgb: number[]): number[] {
  const [r, g, b] = rgb.map(lin) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToSrgb([L, a, b]: number[]): number[] {
  const l = (L! + 0.3963377774 * a! + 0.2158037573 * b!) ** 3;
  const m = (L! - 0.1055613458 * a! - 0.0638541728 * b!) ** 3;
  const s = (L! - 0.0894841775 * a! - 1.291485548 * b!) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map(gam);
}

const labToLch = ([L, a, b]: number[]): number[] => {
  const C = Math.hypot(a!, b!);
  const h = C < 1e-7 ? 0 : ((Math.atan2(b!, a!) * 180) / Math.PI + 360) % 360;
  return [L!, C, h];
};
const lchToLab = ([L, C, h]: number[]): number[] => [L!, C! * Math.cos((h! * Math.PI) / 180), C! * Math.sin((h! * Math.PI) / 180)];

/** sRGB components of a colour in one of the spaces inspa converts between; undefined for others. */
function toSrgb(p: ParsedColor): number[] | undefined {
  switch (p.space) {
    case "srgb":
      return p.components;
    case "hsl":
      return hslToSrgb(p.components);
    case "oklab":
      return oklabToSrgb(p.components);
    case "oklch":
      return oklabToSrgb(lchToLab(p.components));
    default:
      return undefined;
  }
}

function fromSrgb(rgb: number[], space: string): number[] | undefined {
  switch (space) {
    case "srgb":
      return rgb;
    case "hsl":
      return srgbToHsl(rgb);
    case "oklab":
      return srgbToOklab(rgb);
    case "oklch":
      return labToLch(srgbToOklab(rgb));
    default:
      return undefined;
  }
}

/** The space a colour is naturally written in: `oklch(…)` → oklch, `#fff` / `rgb(…)` → srgb. */
const naturalSpace = (p: ParsedColor) => p.space;

/** `#rrggbb` of sRGB components (clamped). */
export function srgbHex(rgb: readonly number[]): string {
  return `#${rgb
    .map((c) =>
      Math.round(Math.min(1, Math.max(0, c)) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/**
 * A CSS colour as a DTCG colour in `colorSpace` (default: the space the CSS is written in;
 * hex, rgb() and color(srgb …) are srgb). `hex` is set for srgb. `decimals` rounds components.
 * Undefined when the CSS isn't a colour inspa can read or convert to that space.
 */
export function cssToDtcgColor(css: string, colorSpace?: string, decimals = 4): DtcgColor | undefined {
  const p = parseCssColor(css);
  if (!p) return undefined;
  const space = colorSpace ?? naturalSpace(p);
  let comps: number[] | undefined;
  if (space === p.space) comps = p.components;
  else {
    const rgb = toSrgb(p);
    comps = rgb && fromSrgb(rgb, space);
  }
  if (!comps) return undefined;
  const out: DtcgColor = { colorSpace: space, components: comps.map((c) => Number(formatDtcgNumber(c, decimals))) };
  if (p.alpha !== 1) out.alpha = Number(formatDtcgNumber(p.alpha, 4));
  if (space === "srgb") out.hex = srgbHex(comps);
  return out;
}

/** The value at a JSON Pointer (`#/color/brand/$value/hex`) in `root`; undefined when missing. */
function atPointer(root: unknown, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined;
  let cur: unknown = root;
  for (const raw of ref.slice(2).split("/")) {
    const k = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(cur)) cur = cur[Number(k)];
    else if (isObj(cur)) cur = cur[k];
    else return undefined;
  }
  return cur;
}

/** `value` with every property-level `{ "$ref": … }` replaced by what it points at in `root` (one level). */
export function resolveDtcgRefs(value: unknown, root: unknown): unknown {
  const walk = (v: unknown, top: boolean): unknown => {
    if (Array.isArray(v)) return v.map((x) => walk(x, false));
    if (!isObj(v)) return v;
    if (!top && typeof v.$ref === "string") return atPointer(root, v.$ref);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, false)]));
  };
  return walk(value, true);
}
