/**
 * Tailwind class rewriter (#732): turn the Inspector's CSS changes (`padding: 24px`,
 * `background-color: var(--color-blue-600)`) into utilities (`p-6`, `bg-blue-600`) and
 * splice them into a class list, replacing the utility of the same property and keeping
 * every other class where it was.
 *
 *   rewriteClassList("flex p-4 text-sm", [{ prop: "padding", value: "24px" }], theme)
 *     → { ok: true, classes: "flex p-6 text-sm", added: ["p-6"], removed: ["p-4"], offSystem: [] }
 *
 * - Values on the theme scale become named utilities (`p-6`, `rounded-md`, `text-sm`,
 *   `bg-red-500`); anything else an arbitrary value (`p-[13px]`, `bg-[#ff3366]`), listed in
 *   `offSystem` so the step says so, like any off-token edit.
 * - A change in a state (`hover`, `expanded` …) gets that variant (`hover:bg-blue-600`,
 *   `aria-expanded:…`) and only replaces utilities with the same variants.
 * - A property it can't express (a `border` or `box-shadow` shorthand, `revert` …) answers
 *   `{ ok: false, prop }`, and the caller hands the whole change to the agent.
 *
 * Pure: no files, no DOM.
 */
import { parseColor } from "../guardrails/offSystem.js";
import { SPACING_STEPS, lengthPx, type TailwindTheme } from "./theme.js";

export interface ClassChange {
  prop: string;
  value: string;
  /** The design token the value came from (`--spacing-6`, `--color-blue-600`). */
  token?: string;
  /** What the browser computed before the change (`12px`). */
  from?: string;
  /** Forced state (#265): `hover`, `focus-visible`, `expanded`, … */
  state?: string | null;
}

export type ClassRewrite = { ok: true; classes: string; added: string[]; removed: string[]; offSystem: string[] } | { ok: false; prop: string; error: string };

/** One utility to add and how to recognise the ones it replaces. */
interface Planned {
  add: string[];
  /** True for an existing utility (variants stripped) this change replaces. */
  replaces: (base: string) => boolean;
  offSystem: boolean;
}

const STATE_VARIANT: Record<string, string> = { expanded: "aria-expanded", selected: "aria-selected" };

/** `hover:bg-red-500` → { variants: "hover:", base: "bg-red-500" }; brackets may contain `:`. */
export function splitVariants(cls: string): { variants: string; base: string } {
  let depth = 0;
  let cut = 0;
  for (let i = 0; i < cls.length; i++) {
    const ch = cls[i];
    if (ch === "[" || ch === "(") depth++;
    else if (ch === "]" || ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === ":" && depth === 0) cut = i + 1;
  }
  const base = cls.slice(cut).replace(/^!/, "").replace(/!$/, "");
  return { variants: cls.slice(0, cut), base };
}

const fmt = (n: number) => String(Math.round(n * 1000) / 1000);
const arbitrary = (v: string) => `[${v.trim().replace(/\s+/g, "_")}]`;
const tokenIn = (v: string): string | undefined => /^\s*var\(\s*(--[\w.-]+)\s*(?:,[^)]*)?\)\s*$/.exec(v)?.[1];
const tokenName = (c: ClassChange): string | undefined => c.token ?? tokenIn(c.value);

// ---- value → utility suffix -------------------------------------------------------------

interface Suffix {
  suffix: string;
  off: boolean;
}

/** A spacing value: `--spacing-6`/`24px` → `6`, `1px` → `px`, `13px` → `[13px]` (off-system). */
function spacingSuffix(value: string, token: string | undefined, theme: TailwindTheme, keywords: Record<string, string> = {}): Suffix | null {
  const v = value.trim();
  if (token?.startsWith("--spacing-")) {
    const key = token.slice("--spacing-".length);
    const step = key.replace("_", ".");
    if (/^\d+(\.5)?$/.test(step)) return { suffix: step, off: false };
    if (key in theme.spacing) return { suffix: key, off: false };
  }
  if (keywords[v] !== undefined) return { suffix: keywords[v]!, off: false };
  if (token) return { suffix: `[var(${token})]`, off: false }; // the project's own token: on its system
  if (/^var\(/.test(v)) return { suffix: arbitrary(v), off: false };
  const px = lengthPx(v);
  if (Number.isNaN(px)) return /^[\w.%-]+$/.test(v) ? { suffix: arbitrary(v), off: true } : null;
  if (px === 0) return { suffix: "0", off: false };
  if (px === 1) return { suffix: "px", off: false };
  const named = Object.entries(theme.spacing).find(([, n]) => Math.abs(n - px) < 0.01);
  if (named) return { suffix: named[0], off: false };
  const step = px / theme.spacingPx;
  if (SPACING_STEPS.some((s) => Math.abs(s - step) < 1e-6)) return { suffix: fmt(step), off: false };
  return { suffix: arbitrary(v), off: true };
}

/** A colour: `--color-blue-600` / a value equal to a theme colour → `blue-600`, else `[#ff3366]`. */
function colorSuffix(value: string, token: string | undefined, theme: TailwindTheme): Suffix | null {
  const v = value.trim();
  if (token?.startsWith("--color-") && token.slice(8) in theme.colors) return { suffix: token.slice(8), off: false };
  const kw: Record<string, string> = { transparent: "transparent", currentcolor: "current", inherit: "inherit" };
  if (kw[v.toLowerCase()]) return { suffix: kw[v.toLowerCase()]!, off: false };
  if (token) return { suffix: `[var(${token})]`, off: false };
  if (/^var\(/.test(v)) return { suffix: arbitrary(v), off: false };
  const exact = Object.entries(theme.colors).find(([, c]) => c.replace(/\s+/g, " ").toLowerCase() === v.toLowerCase());
  if (exact) return { suffix: exact[0], off: false };
  const rgb = parseColor(v);
  if (!rgb) return null;
  const same = Object.entries(theme.colors).find(([, c]) => {
    const x = parseColor(c);
    return !!x && x.every((n, i) => Math.abs(n - rgb[i]!) <= 1);
  });
  if (same) return { suffix: same[0], off: false };
  return { suffix: arbitrary(v), off: true };
}

/** Pick the named entry of a px scale: `--radius-md` / `6px` → `md`. */
function namedPx(scale: Record<string, number>, prefix: string, value: string, token: string | undefined): Suffix | null {
  if (token?.startsWith(prefix) && token.slice(prefix.length) in scale) return { suffix: token.slice(prefix.length), off: false };
  if (token) return { suffix: `[var(${token})]`, off: false };
  const v = value.trim();
  if (/^var\(/.test(v)) return { suffix: arbitrary(v), off: false };
  const px = lengthPx(v);
  if (Number.isNaN(px)) return null;
  const hit = Object.entries(scale).find(([, n]) => Math.abs(n - px) < 0.01);
  return hit ? { suffix: hit[0], off: false } : { suffix: arbitrary(v), off: true };
}

/** Pick the named entry of a string scale: `--font-weight-bold` / `700` → `bold`. */
function namedValue(scale: Record<string, string>, prefix: string, value: string, token: string | undefined): Suffix | null {
  if (token?.startsWith(prefix) && token.slice(prefix.length) in scale) return { suffix: token.slice(prefix.length), off: false };
  if (token) return { suffix: `[var(${token})]`, off: false };
  const v = value.trim();
  if (/^var\(/.test(v)) return { suffix: arbitrary(v), off: false };
  const hit = Object.entries(scale).find(([, x]) => x.trim().toLowerCase() === v.toLowerCase());
  return hit ? { suffix: hit[0], off: false } : /^[^;{}<>"']+$/.test(v) ? { suffix: arbitrary(v), off: true } : null;
}

// ---- utility families -------------------------------------------------------------------

const SIDES: Record<string, string> = { top: "t", right: "r", bottom: "b", left: "l", inline: "x", block: "y", "inline-start": "s", "inline-end": "e" };
const SPACING_PREFIX = (base: "p" | "m") => new RegExp(`^-?${base}([xytrblse])?-`);
const SIZE_KW: Record<string, string> = { "100%": "full", auto: "auto", "fit-content": "fit", "min-content": "min", "max-content": "max" };
const TEXT_ALIGN = /^text-(left|center|right|justify|start|end)$/;
const TEXT_NOT_COLOR = /^text-(left|center|right|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip)$/;
const WEIGHTS = /^font-(thin|extralight|light|normal|medium|semibold|bold|extrabold|black|\[\d+\]|\((?!family-name:).*\))$/;
const DISPLAY = /^(block|inline-block|inline|flex|inline-flex|grid|inline-grid|contents|flow-root|table|hidden|list-item)$/;

function isTextSize(base: string, theme: TailwindTheme): boolean {
  const m = /^text-(.+?)(\/.+)?$/.exec(base);
  if (!m) return false;
  const k = m[1]!;
  return k in theme.fontSize || /^(xs|sm|base|lg|\d?xl)$/.test(k) || /^\[\d*\.?\d+(px|rem|em)\]$/.test(k) || /^\[length:/.test(k);
}

function isColorUtility(prefix: string, base: string, theme: TailwindTheme, exclude?: RegExp): boolean {
  if (!base.startsWith(`${prefix}-`) || exclude?.test(base)) return false;
  const rest = base.slice(prefix.length + 1).replace(/\/[\w.[\]%]+$/, "");
  if (rest in theme.colors || /^(transparent|current|inherit|black|white)$/.test(rest)) return true;
  if (/^\[(#|rgb|hsl|oklch|oklab|lab|lch|color\(|var\(|color:)/.test(rest)) return true;
  return /^[a-z]+-\d{2,3}$/.test(rest); // a palette colour the theme lost track of
}

/** Shorthand values (`8px 16px`) → per-side suffixes, collapsed the way you'd write them. */
function boxPlan(base: "p" | "m", value: string, token: string | undefined, theme: TailwindTheme): Planned | null {
  const parts = value.trim().split(/\s+(?![^(]*\))/);
  const kw: Record<string, string> = base === "m" ? { auto: "auto" } : {};
  const one = (v: string, tk?: string) => {
    const neg = base === "m" && /^-/.test(v) && !/^-?0(px)?$/.test(v);
    const s = spacingSuffix(neg ? v.slice(1) : v, tk, theme, kw);
    return s && { suffix: s.suffix, neg, off: s.off };
  };
  let sides: Array<[string, ReturnType<typeof one>]>;
  if (parts.length === 1) sides = [["", one(parts[0]!, token)]];
  else {
    const [t, r = t, b = t, l = r] = parts as [string, string?, string?, string?];
    const side = (v: string) => one(v, tokenIn(v));
    const [st, sr, sb, sl] = [side(t), side(r!), side(b!), side(l!)];
    const same = (x: typeof st, y: typeof st) => !!x && !!y && x.suffix === y.suffix && x.neg === y.neg;
    if (same(st, sb) && same(sr, sl))
      sides = same(st, sr)
        ? [["", st]]
        : [
            ["y", st],
            ["x", sr],
          ];
    else if (same(sr, sl))
      sides = [
        ["t", st],
        ["x", sr],
        ["b", sb],
      ];
    else
      sides = [
        ["t", st],
        ["r", sr],
        ["b", sb],
        ["l", sl],
      ];
  }
  if (sides.some(([, s]) => !s)) return null;
  return {
    add: sides.map(([side, s]) => `${s!.neg ? "-" : ""}${base}${side}-${s!.suffix}`),
    replaces: (cls) => SPACING_PREFIX(base).test(cls),
    offSystem: sides.some(([, s]) => s!.off),
  };
}

function simple(add: string, family: RegExp | ((b: string) => boolean), off = false): Planned {
  return { add: [add], replaces: typeof family === "function" ? family : (b) => family.test(b), offSystem: off };
}

const ENUMS: Record<string, { prefix: string; family: RegExp; map: Record<string, string> }> = {
  "flex-direction": {
    prefix: "flex",
    family: /^flex-(row|col)(-reverse)?$/,
    map: { row: "row", column: "col", "row-reverse": "row-reverse", "column-reverse": "col-reverse" },
  },
  "align-items": {
    prefix: "items",
    family: /^items-/,
    map: { stretch: "stretch", "flex-start": "start", start: "start", center: "center", "flex-end": "end", end: "end", baseline: "baseline" },
  },
  "align-self": {
    prefix: "self",
    family: /^self-/,
    map: { auto: "auto", stretch: "stretch", "flex-start": "start", start: "start", center: "center", "flex-end": "end", end: "end", baseline: "baseline" },
  },
  "justify-content": {
    prefix: "justify",
    family: /^justify-(start|end|center|between|around|evenly|stretch|normal)$/,
    map: {
      "flex-start": "start",
      start: "start",
      center: "center",
      "flex-end": "end",
      end: "end",
      "space-between": "between",
      "space-around": "around",
      "space-evenly": "evenly",
    },
  },
  "border-style": {
    prefix: "border",
    family: /^border-(solid|dashed|dotted|double|none)$/,
    map: { solid: "solid", dashed: "dashed", dotted: "dotted", double: "double", none: "none" },
  },
  overflow: {
    prefix: "overflow",
    family: /^overflow-(visible|hidden|auto|scroll|clip)$/,
    map: { visible: "visible", hidden: "hidden", auto: "auto", scroll: "scroll", clip: "clip" },
  },
  "flex-wrap": { prefix: "flex", family: /^flex-(wrap|nowrap|wrap-reverse)$/, map: { wrap: "wrap", nowrap: "nowrap", "wrap-reverse": "wrap-reverse" } },
  "object-fit": {
    prefix: "object",
    family: /^object-(contain|cover|fill|none|scale-down)$/,
    map: { contain: "contain", cover: "cover", fill: "fill", none: "none", "scale-down": "scale-down" },
  },
  "text-align": { prefix: "text", family: TEXT_ALIGN, map: { left: "left", center: "center", right: "right", justify: "justify", start: "start", end: "end" } },
};

/** Properties whose values are classes of their own: `italic`, `uppercase`, `absolute`. */
const WORDS: Record<string, Record<string, string>> = {
  position: { static: "static", relative: "relative", absolute: "absolute", fixed: "fixed", sticky: "sticky" },
  "font-style": { italic: "italic", normal: "not-italic" },
  "text-transform": { uppercase: "uppercase", lowercase: "lowercase", capitalize: "capitalize", none: "normal-case" },
  "text-decoration": { underline: "underline", "line-through": "line-through", overline: "overline", none: "no-underline" },
};

/** What one change adds and replaces; null when Tailwind can't say it (the agent does it). */
export function planChange(c: ClassChange, theme: TailwindTheme): Planned | null {
  const prop = c.prop.trim().toLowerCase();
  const v = c.value.trim();
  const token = tokenName(c);
  const box = /^(padding|margin)(?:-(top|right|bottom|left|inline|block|inline-start|inline-end))?$/.exec(prop);
  if (box) {
    const base = box[1] === "padding" ? "p" : "m";
    if (!box[2]) return boxPlan(base, v, token, theme);
    const side = SIDES[box[2]]!;
    const neg = base === "m" && /^-/.test(v) && !/^-?0(px)?$/.test(v);
    const s = spacingSuffix(neg ? v.slice(1) : v, token, theme, base === "m" ? { auto: "auto" } : undefined);
    if (!s) return null;
    // `pl-2` wins over `px-10`, so an axis replaces its two sides as well.
    const own = new RegExp(`^-?${base}${side === "x" ? "[xlrse]" : side === "y" ? "[ytb]" : side}-`);
    return simple(`${neg ? "-" : ""}${base}${side}-${s.suffix}`, own, s.off);
  }
  if (prop === "gap" || prop === "row-gap" || prop === "column-gap") {
    const parts = v.split(/\s+(?![^(]*\))/);
    if (prop === "gap" && parts.length === 2) {
      const [r, cl] = [spacingSuffix(parts[0]!, tokenIn(parts[0]!), theme), spacingSuffix(parts[1]!, tokenIn(parts[1]!), theme)];
      if (!r || !cl) return null;
      return {
        add: r.suffix === cl.suffix ? [`gap-${r.suffix}`] : [`gap-y-${r.suffix}`, `gap-x-${cl.suffix}`],
        replaces: (b) => /^gap-/.test(b),
        offSystem: r.off || cl.off,
      };
    }
    const s = spacingSuffix(v, token, theme);
    if (!s) return null;
    const p = prop === "gap" ? "gap" : prop === "row-gap" ? "gap-y" : "gap-x";
    return simple(`${p}-${s.suffix}`, prop === "gap" ? /^gap-/ : new RegExp(`^${p}-`), s.off);
  }
  const size = /^(min-|max-)?(width|height)$/.exec(prop);
  if (size) {
    const p = `${size[1] ? size[1].slice(0, 3) + "-" : ""}${size[2] === "width" ? "w" : "h"}`;
    const kw: Record<string, string> = { ...SIZE_KW, ...(size[2] === "width" ? { "100vw": "screen" } : { "100vh": "screen", "100dvh": "dvh" }) };
    if (size[1] === "max-") kw.none = "none";
    const s = spacingSuffix(v, token, theme, kw);
    if (!s) return null;
    return simple(`${p}-${s.suffix}`, (b) => b.startsWith(`${p}-`) || (!size[1] && b.startsWith("size-")), s.off);
  }
  if (prop === "flex") {
    const flexKw: Record<string, string> = {
      "1": "1",
      "1 1 0": "1",
      "1 1 0%": "1",
      "1 1 0px": "1",
      none: "none",
      "0 0 auto": "none",
      auto: "auto",
      "1 1 auto": "auto",
      initial: "initial",
      "0 1 auto": "initial",
    };
    const k = flexKw[v.replace(/\s+/g, " ")];
    return simple(k ? `flex-${k}` : `flex-${arbitrary(v)}`, /^flex-(\d+|auto|initial|none|\[.*\])$/);
  }
  if (prop === "flex-grow") return simple(v === "0" ? "grow-0" : v === "1" ? "grow" : `grow-${arbitrary(v)}`, /^(flex-)?grow(-|$)/);
  if (prop === "flex-shrink") return simple(v === "0" ? "shrink-0" : v === "1" ? "shrink" : `shrink-${arbitrary(v)}`, /^(flex-)?shrink(-|$)/);
  const en = ENUMS[prop];
  if (en) {
    const k = en.map[v];
    return k ? simple(`${en.prefix}-${k}`, en.family) : null;
  }
  if (prop === "display") {
    if (v === "none") return simple("hidden", DISPLAY);
    if (v === "revert") return { add: [], replaces: (b) => b === "hidden", offSystem: false };
    return DISPLAY.test(v) ? simple(v, DISPLAY) : null;
  }
  if (prop === "color" || prop === "background-color" || prop === "border-color") {
    const s = colorSuffix(v, token, theme);
    if (!s) return null;
    const p = prop === "color" ? "text" : prop === "background-color" ? "bg" : "border";
    const replaces =
      p === "text"
        ? (b: string) => isColorUtility("text", b, theme, TEXT_NOT_COLOR) && !isTextSize(b, theme)
        : p === "border"
          ? (b: string) => isColorUtility("border", b, theme, /^border-(\d+|[xytrblse](-|$)|solid|dashed|dotted|double|hidden|none|collapse|separate|spacing)/)
          : (b: string) => isColorUtility("bg", b, theme);
    return simple(`${p}-${s.suffix}`, replaces, s.off);
  }
  if (prop === "border-radius") {
    if (/^(9999px|50%|calc\(infinity)/.test(v)) return simple("rounded-full", /^rounded(-|$)/);
    if (/^0(px)?$/.test(v)) return simple("rounded-none", /^rounded(-|$)/);
    // A size for each corner: `8px 8px 0px 0px`.
    if (/\s/.test(v)) return simple(`rounded-${arbitrary(v)}`, /^rounded(-|$)/);
    const s = namedPx(theme.radius, "--radius-", v, token);
    return s && simple(`rounded-${s.suffix}`, /^rounded(-|$)/, s.off);
  }
  const corner = /^border-(top|bottom)-(left|right)-radius$/.exec(prop);
  if (corner) {
    const base = `rounded-${corner[1]![0]}${corner[2]![0]}`;
    const s = /^(9999px|50%|calc\(infinity)/.test(v)
      ? { suffix: "full", off: false }
      : /^0(px)?$/.test(v)
        ? { suffix: "none", off: false }
        : namedPx(theme.radius, "--radius-", v, token);
    return s && simple(`${base}-${s.suffix}`, new RegExp(`^${base}(-|$)`), s.off);
  }
  if (prop === "font-size") {
    const s = namedPx(theme.fontSize, "--text-", v, token);
    return s && simple(`text-${s.suffix}`, (b) => isTextSize(b, theme), s.off);
  }
  if (prop === "font-weight") {
    const s = namedValue(theme.fontWeight, "--font-weight-", v, token);
    return s && simple(`font-${s.suffix}`, WEIGHTS, s.off);
  }
  if (prop === "line-height") {
    const s = namedValue(theme.leading, "--leading-", v, token);
    return s && simple(`leading-${s.suffix}`, /^leading-/, s.off);
  }
  if (prop === "letter-spacing") {
    const s = namedValue(theme.tracking, "--tracking-", v, token);
    return s && simple(`tracking-${s.suffix}`, /^tracking-/, s.off);
  }
  if (prop === "font-family") {
    const s = namedValue(theme.fonts, "--font-", v, token);
    if (!s || s.off) return null; // a raw font stack: the agent knows the project's fonts better
    // `font-[var(--x)]` is a weight to Tailwind unless it is told otherwise.
    return simple(`font-${s.suffix.replace(/^\[(?=var\()/, "[family-name:")}`, (b) => /^font-/.test(b) && !WEIGHTS.test(b));
  }
  if (prop === "border-width") {
    const px = lengthPx(v);
    if (Number.isNaN(px)) return null;
    const own = /^border(-\d+|-\[[\d.]+px\])?$/;
    return simple(px === 1 ? "border" : [0, 2, 4, 8].includes(px) ? `border-${px}` : `border-[${fmt(px)}px]`, own);
  }
  if (prop === "box-shadow") {
    const own = /^shadow(-(2xs|xs|sm|md|lg|xl|2xl|none|\[.*\]))?$/;
    const named = /^--shadow-([\w-]+)$/.exec(token ?? "")?.[1];
    return simple(
      v === "none" ? "shadow-none" : named ? `shadow-${named}` : `shadow-${arbitrary(v)}`,
      (b) => own.test(b) || b === `shadow-${named}`,
      !named && v !== "none",
    );
  }
  const words = WORDS[prop];
  if (words) {
    const all = Object.values(words);
    return words[v] ? simple(words[v], (b) => all.includes(b)) : null;
  }
  if (/^(top|right|bottom|left)$/.test(prop)) {
    const neg = /^-/.test(v) && !/^-?0(px)?$/.test(v);
    const s = spacingSuffix(neg ? v.slice(1) : v, token, theme, { auto: "auto", "100%": "full", "50%": "1/2" });
    return s && simple(`${neg ? "-" : ""}${prop}-${s.suffix}`, new RegExp(`^-?${prop}-`), s.off);
  }
  if (prop === "z-index") {
    if (v !== "auto" && !/^-?\d+$/.test(v)) return null;
    const named = v === "auto" || /^[1-5]?0$/.test(v);
    return simple(named ? `z-${v}` : `z-[${v}]`, /^-?z-/);
  }
  if (prop === "object-position") {
    const side = { "50% 50%": "center", "50% 0%": "top", "50% 100%": "bottom", "0% 50%": "left", "100% 50%": "right" }[v];
    return simple(`object-${side ?? arbitrary(v)}`, /^object-(center|top|bottom|left|right|\[|\()/);
  }
  if (prop === "background-image") {
    // The stops of Tailwind's own gradient go with it: they do nothing on another one.
    return simple(v === "none" ? "bg-none" : `bg-${arbitrary(v.replace(/,\s+/g, ","))}`, (b) =>
      /^(bg-(none$|gradient-|linear-|radial(-|$)|-?conic(-|$)|\[(url|image:|(repeating-)?(linear|radial|conic)-gradient))|(from|via|to)-)/.test(b),
    );
  }
  if (prop === "aspect-ratio") {
    const r = v.replace(/\s+/g, "");
    const named = { auto: "auto", "1/1": "square", "1": "square", "16/9": "video" }[r];
    return simple(`aspect-${named ?? `[${r}]`}`, /^aspect-/);
  }
  if (prop === "rotate") {
    const deg = v === "none" ? 0 : Number(/^(-?[\d.]+)deg$/.exec(v)?.[1] ?? NaN);
    if (!Number.isFinite(deg)) return null;
    const n = Math.abs(deg);
    return simple(`${deg < 0 ? "-" : ""}rotate-${[0, 1, 2, 3, 6, 12, 45, 90, 180].includes(n) ? n : `[${fmt(n)}deg]`}`, /^-?rotate-(?![xyz]-)/);
  }
  if (prop === "filter" || prop === "backdrop-filter") {
    const px = v === "none" ? 0 : lengthPx(/^blur\(([^()]+)\)$/.exec(v)?.[1] ?? "");
    if (Number.isNaN(px)) return null;
    const p = prop === "filter" ? "blur" : "backdrop-blur";
    return simple(px ? `${p}-[${fmt(px)}px]` : `${p}-none`, new RegExp(`^${p}(-|$)`));
  }
  if (prop === "grid-template-columns") {
    const n = /^repeat\((\d+), minmax\(0(?:px)?, 1fr\)\)$/.exec(v)?.[1];
    return simple(n && Number(n) <= 12 ? `grid-cols-${n}` : `grid-cols-${arbitrary(v)}`, /^grid-cols-/);
  }
  if (prop === "opacity") {
    const n = v.endsWith("%") ? parseFloat(v) : parseFloat(v) * 100;
    if (!Number.isFinite(n) || n < 0 || n > 100) return null;
    const p = Math.round(n * 100) / 100;
    return simple(Number.isInteger(p) ? `opacity-${p}` : `opacity-[${fmt(p / 100)}]`, /^opacity-/, !Number.isInteger(p / 5));
  }
  return null;
}

const SIZES: Readonly<Record<string, number>> = { sm: 640, md: 768, lg: 1024, xl: 1280, "2xl": 1536 };

/**
 * The conditions (`has-[>svg]:`) under which `code` sets the value `c` changes: they win over the plain class, so they
 * get the new value too (shadcn's Button sets `px-4 has-[>svg]:px-3`).
 */
function conditionsOver(code: string, c: ClassChange, theme: TailwindTheme): string[] {
  const now = c.from ? planChange({ prop: c.prop, value: c.from }, theme)?.add : undefined;
  if (now?.length !== 1) return [];
  const found = code
    .split(/[\s'"`]+/)
    .map(splitVariants)
    .filter((k) => k.base === now[0] && /^(has|data|group-data|in-data)-[^\s]*:$/.test(k.variants));
  return [...new Set(found.map((k) => k.variants))];
}

/** The size prefix (`md:`) whose class sets `prop` on a page `width` px wide, or "" when the plain class does. */
function sizeInEffect(list: readonly string[], prop: string, replaces: Planned["replaces"], width: number, screens = SIZES): string {
  const box = /^(padding|margin)-/.exec(prop);
  const whole = box ? SPACING_PREFIX(box[1] === "padding" ? "p" : "m") : null;
  const reaches = (b: string) => replaces(b) || (whole !== null && whole.exec(b)?.[1] === undefined && whole.test(b));
  let best = "";
  let from = 0;
  for (const cls of list) {
    const { variants, base } = splitVariants(cls);
    const min = screens[variants.slice(0, -1)] ?? (Number(/^min-\[(\d+)px\]:$/.exec(variants)?.[1]) || undefined);
    if (min !== undefined && min <= width && min > from && reaches(base)) [best, from] = [variants, min];
  }
  return best;
}

/**
 * Apply `changes` to the class list `classes`. Keeps the other classes in place; a
 * replaced utility's first position takes the new one, so diffs stay small. With `width` (how wide the page is shown), a
 * value set for that size (`md:px-6`) is the one that changes: the plain class would not show. `inside` is the code of the
 * component the classes are passed to.
 */
export function rewriteClassList(classes: string, changes: readonly ClassChange[], theme: TailwindTheme, width?: number, inside = ""): ClassRewrite {
  let list = classes.split(/\s+/).filter(Boolean);
  const added: string[] = [];
  const removed: string[] = [];
  const offSystem: string[] = [];
  for (const c of changes) {
    const plan = planChange(c, theme);
    if (!plan) return { ok: false, prop: c.prop, error: `Tailwind has no utility for \`${c.prop}: ${c.value}\` that Inspa can write.` };
    const variants = c.state ? `${STATE_VARIANT[c.state] ?? c.state}:` : width ? sizeInEffect(list, c.prop, plan.replaces, width, theme.screens) : "";
    const over = c.state ? [] : conditionsOver(`${classes} ${inside}`, c, theme);
    const adds = [variants, ...over].flatMap((v) => plan.add.map((u) => v + u));
    let at = -1;
    const next: string[] = [];
    for (const cls of list) {
      const { variants: vs, base } = splitVariants(cls);
      if ((vs === variants || over.includes(vs)) && plan.replaces(base) && !adds.includes(cls)) {
        if (at === -1) at = next.length;
        removed.push(cls);
        continue;
      }
      next.push(cls);
    }
    const fresh = adds.filter((u) => !next.includes(u));
    if (at === -1) next.push(...fresh);
    else next.splice(at, 0, ...fresh);
    list = next;
    added.push(...fresh);
    if (plan.offSystem) offSystem.push(...adds);
  }
  // A class removed then re-added (same value) is no change at all.
  const net = (xs: string[], ys: string[]) => xs.filter((x) => !ys.includes(x));
  return { ok: true, classes: list.join(" "), added: net(added, removed), removed: net(removed, added), offSystem };
}
