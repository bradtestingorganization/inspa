/**
 * Guardrail v0: flag hard-coded colours, px spacing, and off-scale font sizes and
 * border radii (#752) that an agent *added* instead of using the project's design
 * tokens (MISSION principle 2).
 *
 * Pure: no fs, no git. Callers pass file contents before and after the edit.
 */

/**
 * Same shape as the agent's `DesignToken`, declared here so this module has no
 * imports at all: the UI's style inspector (#189) imports it in the browser as
 * `@inspa/core/guardrails`.
 */
interface DesignToken {
  name: string;
  value: string;
  file?: string;
}

/**
 * `rebuilt-component` (#753): a raw element where a shared component wraps it (`guardrails/rebuilt.ts`).
 * `client-boundary`: a Next Server Component using a client-only feature (#1174).
 * `font-size` / `radius` (#752): an off-scale font size or border radius on an added line.
 */
export type FindingKind = "color" | "spacing" | "font-size" | "radius" | "rebuilt-component" | "client-boundary";

export interface Finding {
  /** File path as given in `after` (forward slashes). */
  file: string;
  /** 1-based line number in the *after* contents. */
  line: number;
  kind: FindingKind;
  /** The hard-coded value as written, e.g. `#3a5bff`, `rgb(0, 0, 0)`, `12px`, `0.8125rem`. */
  value: string;
  /**
   * Nearest token name, when one exists: exact match for spacing; for colours, the closest
   * token of the property's kind (`bg`/`surface` for a background, `border` for a border
   * colour, text tokens for `color`) when one is close, else the closest by value (#193).
   * For font sizes and radii: the nearest token of that scale by px value (#752).
   */
  suggestion?: string;
  /** Plain-language explanation, for kinds whose `value` alone doesn't say what's wrong (#1174). */
  message?: string;
}

/** Tokens as the context builder produces them, or a plain `{ name: value }` map (e.g. `tokens.json`). */
export type TokenInput = readonly DesignToken[] | Readonly<Record<string, string>>;

export interface CheckDiffInput {
  /** File path → contents before the edit. A file missing here is treated as new (every line added). */
  before: Readonly<Record<string, string>>;
  /** File path → contents after the edit. Files missing here (deleted) are ignored. */
  after: Readonly<Record<string, string>>;
  tokens?: TokenInput;
}

/** File extensions that are checked. */
export const CHECKED_EXTENSIONS = [".ts", ".tsx", ".css"] as const;

/** Style properties whose px values count as spacing (camelCase or kebab-case). */
const SPACING_PROPS =
  /^(margin|padding|gap|row-?gap|column-?gap|inset|top|right|bottom|left)([A-Z-].*)?$/i;

/** Font-size props: `font-size` / `fontSize`. */
const FONT_SIZE_PROP = /^font-?size$/i;
/** Radius props: `border-radius`, `borderTopLeftRadius`, `border-start-end-radius` ... */
const RADIUS_PROP = /^border(-?(top|bottom|start|end)-?(left|right|start|end))?-?radius$/i;

/**
 * Token names of each scale, the same rules as the UI's Inspector and Page audit
 * (`tokensFor` in ui/src/inspectorModel.ts), so the diff check and the live audit agree.
 */
const SCALE_TOKEN_NAME: Record<"font-size" | "radius", RegExp> = {
  "font-size": /font-?size|(^|[-_.])text-(xs|sm|md|base|lg|xl|\dxl)/i,
  radius: /radius|rounded|corner/i,
};

/** Root font size used to compare `rem` values with px tokens. */
const REM_PX = 16;

/** `13px` → 13, `0.875rem` → 14, `13` → 13; NaN for anything else (`clamp(...)`, `1em`). */
function lengthPx(value: string): number {
  const m = /^\s*(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem)?\s*$/i.exec(value);
  if (!m) return NaN;
  const n = Number(m[1]);
  return m[2]?.toLowerCase() === "rem" ? n * REM_PX : n;
}

type ScaleToken = { name: string; px: number };

type Rgb = readonly [number, number, number];

/** Check the added lines of every changed file; returns findings sorted by file, then line. */
export function checkDiff({ before, after, tokens }: CheckDiffInput): Finding[] {
  const list = normalizeTokens(tokens);
  const colorTokens = list
    .map((t) => ({ name: t.name, rgb: parseColor(t.value) }))
    .filter((t): t is { name: string; rgb: Rgb } => t.rgb !== undefined);
  const spaceTokens = list.filter((t) => /^-?\d+(\.\d+)?px$/.test(t.value.trim()));
  // With a token list, `var(--not-a-token, #fde68a)` is really the raw fallback: check it.
  const known = list.length ? new Set(list.map((t) => bareName(t.name))) : undefined;
  // Font-size / radius scales. A kind the project has no tokens for is not checked
  // (nothing to be off-scale from), as in the Page audit.
  const scales = {
    "font-size": scaleTokens(list, "font-size"),
    radius: scaleTokens(list, "radius"),
  };

  const findings: Finding[] = [];
  for (const rawFile of Object.keys(after).sort()) {
    const file = rawFile.replace(/\\/g, "/");
    if (!CHECKED_EXTENSIONS.some((ext) => file.endsWith(ext))) continue;
    const afterText = after[rawFile] ?? "";
    const beforeText = before[rawFile] ?? before[file];
    for (const { line, text } of addedLines(beforeText, afterText)) {
      for (const f of scanLine(text, known)) {
        if (f.kind === "font-size" || f.kind === "radius") {
          const scale = scales[f.kind];
          if (!scale.length || scale.some((t) => t.px === f.px)) continue;
        }
        const finding: Finding = { file, line, kind: f.kind, value: f.value };
        const suggestion =
          f.kind === "color"
            ? suggestColor(f.rgb, colorTokens, f.prop)
            : f.kind === "spacing"
              ? exactSpacing(f.px, spaceTokens)
              : nearestScale(f.px, scales[f.kind]);
        if (suggestion) finding.suggestion = suggestion;
        findings.push(finding);
      }
    }
  }
  return findings;
}

/** Split into lines, accepting LF and CRLF. */
function splitLines(text: string): string[] {
  return text.split(/\r?\n/);
}

/**
 * Lines of `after` that are not in `before`, by longest common subsequence
 * (after trimming the common prefix/suffix, so typical small edits are cheap).
 */
export function addedLines(
  before: string | undefined,
  after: string,
): { line: number; text: string }[] {
  const b = before === undefined ? [] : splitLines(before);
  const a = splitLines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const added: { line: number; text: string }[] = [];
  if (midB.length === 0 || midA.length * midB.length > 4_000_000) {
    // Pure insertion, or too big to diff precisely: treat the whole middle as added.
    midA.forEach((text, i) => added.push({ line: start + i + 1, text }));
    return added;
  }
  // LCS table over the middle section.
  const n = midA.length;
  const m = midB.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    const row = dp[i]!;
    const next = dp[i + 1]!;
    for (let j = m - 1; j >= 0; j--) {
      row[j] = midA[i] === midB[j] ? next[j + 1]! + 1 : Math.max(next[j]!, row[j + 1]!);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n) {
    if (j < m && midA[i] === midB[j]) {
      i++;
      j++;
    } else if (j < m && dp[i]![j + 1]! >= dp[i + 1]![j]!) {
      j++; // removed line from before
    } else {
      added.push({ line: start + i + 1, text: midA[i]! });
      i++;
    }
  }
  return added;
}

type RawFinding =
  | { kind: "color"; value: string; rgb: Rgb; prop?: string }
  | { kind: "spacing" | "font-size" | "radius"; value: string; px: number };

const COLOR_RE =
  /(?<![\w&])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w])|\b(?:rgba?|hsla?)\([^()]*\)/gi;

/**
 * A Tailwind utility with an arbitrary length (#444, RN-11): `p-[13px]`, `hover:-mt-[0.5rem]`, `!gap-x-[6px]`,
 * `text-[13px]`, `rounded-tl-[6px]`. Only utilities a theme has a scale for (spacing, font size, radius) and a plain
 * px or rem value: `w-[calc(100%-2rem)]`, `top-[50%]`, `grid-cols-[1fr_2fr]` and `p-[var(--x)]` are not findings.
 * Groups: 1 a leading minus, 2 the utility, 3 the value as written. (A colour, `bg-[#d92d20]`, is found as a colour.)
 */
const ARBITRARY_CLASS =
  /(?<![\w\-[\]])!?(?:[\w-]+:)*!?(-?)(p[xytrblse]?|m[xytrblse]?|gap(?:-[xy])?|space-[xy]|inset(?:-[xy])?|top|right|bottom|left|start|end|scroll-[mp][xytrblse]?|text|rounded(?:-(?:[trblse]|tl|tr|br|bl|ss|se|es|ee))?)-\[(-?(?:\d+(?:\.\d+)?|\.\d+)(?:px|rem))\]!?(?![\w\-[\]])/g;

/** The kind of finding an arbitrary-value utility is: `text-[…]` a font size, `rounded-[…]` a radius, else spacing. */
function arbitraryKind(utility: string): "spacing" | "font-size" | "radius" {
  return utility === "text" ? "font-size" : utility.startsWith("rounded") ? "radius" : "spacing";
}

/** Find hard-coded colours and spacing on one source line. */
function scanLine(rawText: string, known?: ReadonlySet<string>): RawFinding[] {
  // Declaring a custom property (`--space-9: 40px;`) *is* defining a token, not bypassing one.
  if (/^\s*--[\w-]+\s*:/.test(rawText)) return [];
  const text = stripComments(stripVarCalls(rawText, known));
  const out: { index: number; f: RawFinding }[] = [];

  for (const m of text.matchAll(COLOR_RE)) {
    const rgb = parseColor(m[0]);
    if (!rgb) continue;
    const prop = propertyBefore(text.slice(0, m.index));
    out.push({ index: m.index, f: { kind: "color", value: m[0], rgb, ...(prop ? { prop } : {}) } });
  }

  // `padding: 12px`, `padding: "12px 8px"`, `marginTop: 12` (React unitless px) ...
  // The value is captured in a lookahead so it isn't consumed: in `s = { padding: 5 }` the
  // "value" of `s` is `padding`, and scanning must resume there to see `padding: 5` (#816).
  const declRe = /([A-Za-z][\w-]*)\s*[:=]\s*(?=(\{?\s*["'`]?)([^;,"'`{}:=\n]*))/g;
  const claimed = new Set<number>();
  for (const m of text.matchAll(declRe)) {
    const prop = m[1]!;
    const valueStart = m.index + m[0].length + m[2]!.length;
    const value = m[3]!;
    const quoted = /["'`]/.test(m[2]!);
    const scaleKind = FONT_SIZE_PROP.test(prop) ? "font-size" : RADIUS_PROP.test(prop) ? "radius" : undefined;
    if (scaleKind) {
      // `font-size: 13px`, `fontSize: 13`, `border-radius: 6px 4px`, `borderRadius: "0.5rem"`.
      // `0`, keywords, `%` (incl. `50%`), `em` and `var(--x)` (blanked above) never match.
      for (const pm of value.matchAll(/(?<![\w.#-])(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem)?(?![\w.%])/gi)) {
        const abs = valueStart + pm.index;
        claimed.add(abs);
        if (!pm[2]) {
          // Unitless: px only for an unquoted JS value that is just the number (`fontSize: 13`).
          if (quoted || /[(]/.test(value) || pm.index !== value.search(/\S/)) continue;
        }
        const px = lengthPx(pm[0]);
        if (!px) continue;
        out.push({ index: abs, f: { kind: scaleKind, value: pm[0], px } });
      }
      continue;
    }
    const isSpacing = SPACING_PROPS.test(prop);
    for (const pm of value.matchAll(/(?<![\w.#-])(-?\d+(?:\.\d+)?)(px)?(?![\w.%])/g)) {
      const abs = valueStart + pm.index;
      if (claimed.has(abs)) continue; // the lookahead can revisit a value; report it once
      if (!pm[2]) {
        // Unitless number: only counts as px for an unquoted JS spacing prop (`padding: 12`).
        if (!isSpacing || quoted || /[(]/.test(value)) continue;
        if (pm.index !== value.search(/\S/)) continue; // `top: x + 4` etc.
      }
      claimed.add(abs);
      if (!isSpacing) continue;
      const px = Number(pm[1]);
      if (px === 0) continue;
      out.push({ index: abs, f: { kind: "spacing", value: pm[0], px } });
    }
  }
  // Tailwind arbitrary values (#444): `p-[13px]`, `md:-mt-[0.5rem]`, `text-[13px]`, `rounded-[6px]`. Read wherever
  // they appear (a className, a `cn(...)` string, a template), so each is one finding of its utility's kind.
  const taken = new Set<number>();
  for (const m of text.matchAll(ARBITRARY_CLASS)) {
    const value = m[3]!;
    const px = lengthPx(value);
    if (!px) continue;
    const kind = arbitraryKind(m[2]!);
    const index = m.index + m[0].lastIndexOf(`[${value}]`) + 1;
    taken.add(index);
    if (out.some((o) => o.index === index)) continue;
    out.push({ index, f: { kind, value, px } });
  }
  // px values without a recognisable property (e.g. inside a template string) are still flagged.
  for (const m of text.matchAll(/(?<![\w.#-])(-?\d+(?:\.\d+)?)px\b/g)) {
    if (claimed.has(m.index) || taken.has(m.index)) continue;
    const px = Number(m[1]);
    if (px === 0) continue;
    out.push({ index: m.index, f: { kind: "spacing", value: m[0], px } });
  }

  return out.sort((x, y) => x.index - y.index).map((x) => x.f);
}

/**
 * Blank out comments on one line: `/* ... *\/` spans, a line that is a comment
 * (`// ...`, `* ...`, the tail of a block comment), and a trailing ` // ...`.
 * A diff is checked line by line, so a multi-line block comment is only recognised
 * on its `/*` line and on `*`-prefixed continuation lines. Column positions are preserved.
 */
function stripComments(text: string): string {
  // `* text` is a comment line; `* {` / `*, *::before {` is the universal selector.
  if (/^\s*(\/\/|\*(?=\/|\s|$)(?!\s*[{,>~+]))/.test(text)) return " ".repeat(text.length);
  let out = text.replace(/\/\*.*?(\*\/|$)/g, (m) => " ".repeat(m.length));
  const trailing = /(^|\s)\/\/.*$/.exec(out);
  if (trailing) out = out.slice(0, trailing.index) + " ".repeat(out.length - trailing.index);
  return out;
}

/** `--color-accent` and `color-accent` name the same token. */
function bareName(name: string): string {
  return name.trim().replace(/^--/, "");
}

/**
 * Blank out `var(...)` calls (including their fallbacks): a token reference is on-system.
 * When `known` is given and the referenced custom property is not a project token,
 * only the `var(--name,` wrapper is blanked and the fallback is kept, so a raw value
 * hidden behind an unknown variable is still checked. Column positions are preserved.
 */
function stripVarCalls(text: string, known?: ReadonlySet<string>): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const at = text.toLowerCase().indexOf("var(", i);
    if (at === -1) {
      out += text.slice(i);
      break;
    }
    if (at > 0 && /[\w-]/.test(text[at - 1]!)) {
      out += text.slice(i, at + 4);
      i = at + 4;
      continue;
    }
    out += text.slice(i, at);
    let depth = 0;
    let j = at + 3;
    for (; j < text.length; j++) {
      if (text[j] === "(") depth++;
      else if (text[j] === ")" && --depth === 0) break;
    }
    const end = Math.min(j, text.length - 1);
    const inner = text.slice(at + 4, end === j ? j : text.length);
    const m = /^\s*(--[\w-]+)\s*,/.exec(inner);
    if (known && m && !known.has(bareName(m[1]!))) {
      const head = 4 + m[0].length;
      out += " ".repeat(head) + stripVarCalls(text.slice(at + head, end === j ? j : text.length), known);
      if (end === j) out += " ";
    } else {
      out += " ".repeat(end - at + 1);
    }
    i = j + 1;
  }
  return out;
}

function normalizeTokens(tokens: TokenInput | undefined): DesignToken[] {
  if (!tokens) return [];
  if (Array.isArray(tokens)) return tokens as DesignToken[];
  return Object.entries(tokens as Record<string, string>).map(([name, value]) => ({ name, value }));
}

/** Parse `#rgb[a]`, `#rrggbb[aa]`, `rgb[a](...)`, `hsl[a](...)`, `oklch(...)` to RGB (alpha ignored). */
export function parseColor(value: string): Rgb | undefined {
  const v = value.trim().toLowerCase();
  let m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(v);
  if (m) {
    let hex = m[1]!;
    if (hex.length <= 4) hex = [...hex].map((c) => c + c).join("");
    return [0, 2, 4].map((k) => parseInt(hex.slice(k, k + 2), 16)) as unknown as Rgb;
  }
  const ok = /^oklch\(([^()]*)\)$/.exec(v);
  if (ok) return oklchToRgb(ok[1]!);
  m = /^(rgba?|hsla?)\(([^()]*)\)$/.exec(v);
  if (!m) return undefined;
  const parts = m[2]!.split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3) return undefined;
  const nums = parts.slice(0, 3);
  if (m[1]!.startsWith("rgb")) {
    const rgb = nums.map((p) =>
      p.endsWith("%") ? (parseFloat(p) / 100) * 255 : parseFloat(p),
    );
    if (rgb.some((n) => !Number.isFinite(n))) return undefined;
    return rgb.map((n) => Math.round(Math.min(255, Math.max(0, n)))) as unknown as Rgb;
  }
  const h = parseFloat(nums[0]!);
  const s = parseFloat(nums[1]!) / 100;
  const l = parseFloat(nums[2]!) / 100;
  if (![h, s, l].every(Number.isFinite)) return undefined;
  return hslToRgb(h, s, l);
}

/** `oklch(L C H)` (L as 0–1 or a percentage; Tailwind v4's palette, #732) → sRGB, clamped. */
function oklchToRgb(body: string): Rgb | undefined {
  const parts = body.split(/[\s/]+/).filter(Boolean);
  if (parts.length < 3) return undefined;
  const L = parts[0]!.endsWith("%") ? parseFloat(parts[0]!) / 100 : parseFloat(parts[0]!);
  const C = parts[1]!.endsWith("%") ? (parseFloat(parts[1]!) / 100) * 0.4 : parseFloat(parts[1]!);
  const H = parts[2] === "none" ? 0 : parseFloat(parts[2]!);
  if (![L, C, H].every(Number.isFinite)) return undefined;
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return lin.map((x) => {
    const c = x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(Math.max(0, x), 1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, c)) * 255);
  }) as unknown as Rgb;
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const mm = l - c / 2;
  const [r, g, b] =
    hue < 60 ? [c, x, 0] : hue < 120 ? [x, c, 0] : hue < 180 ? [0, c, x]
      : hue < 240 ? [0, x, c] : hue < 300 ? [x, 0, c] : [c, 0, x];
  return [r, g, b].map((n) => Math.round((n + mm) * 255)) as unknown as Rgb;
}

/**
 * The property a value on this line belongs to, from the text before it:
 * `background: ` / `borderColor: "` / `border: 1px solid ` → that property name.
 */
function propertyBefore(prefix: string): string | undefined {
  const m = /([A-Za-z][\w-]*)\s*[:=]\s*\{?\s*["'`]?[^;:={}"'`]*$/.exec(prefix);
  return m?.[1];
}

export type ColorRole = "bg" | "border" | "text";

/** What a colour is for, from its CSS property (camelCase or kebab-case); undefined = no preference. */
export function colorRole(prop: string | undefined): ColorRole | undefined {
  if (!prop) return undefined;
  const p = prop.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
  if (/^(background|bg)(-|$)/.test(p)) return "bg";
  if (/^(border|outline|column-rule|stroke)(-|$)/.test(p) || p === "divide-color") return "border";
  if (p === "color" || p === "text-color" || p === "caret-color" || p === "-webkit-text-fill-color" || p === "text-decoration-color") {
    return "text";
  }
  return undefined;
}

/** Token names of each role: `--color-surface-muted`, `bg.subtle`, `--color-border`, `--color-ink-muted`. */
const ROLE_TOKEN: Record<ColorRole, RegExp> = {
  bg: /(^|[-_.])(bg|background|surface|canvas|backdrop|fill)([-_.]|$)/i,
  border: /(^|[-_.])(border|outline|divider|stroke|line|rule)([-_.]|$)/i,
  text: /(^|[-_.])(text|ink|fg|foreground|heading|label|link|on)([-_.]|$)/i,
};

function distance(a: Rgb, b: Rgb): number {
  return Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
}

function nearest(rgb: Rgb, tokens: { name: string; rgb: Rgb }[]): { name: string; dist: number } | undefined {
  let best: { name: string; dist: number } | undefined;
  for (const t of tokens) {
    const d = distance(t.rgb, rgb);
    if (!best || d < best.dist) best = { name: t.name, dist: d };
  }
  return best;
}

/** Farthest (RGB distance) a token of the property's role may be and still be preferred. */
const ROLE_MAX_DISTANCE = 80;

/**
 * Token to suggest for a hard-coded colour: the nearest token of the property's role, if it
 * is close (within {@link ROLE_MAX_DISTANCE}, and at most twice as far as the nearest token
 * overall, or within 24), else the nearest token by value.
 */
export function suggestColor(rgb: Rgb, tokens: { name: string; rgb: Rgb }[], prop?: string): string | undefined {
  const any = nearest(rgb, tokens);
  const role = colorRole(prop);
  if (!any || !role) return any?.name;
  const pick = nearest(
    rgb,
    tokens.filter((t) => ROLE_TOKEN[role].test(t.name.replace(/^--/, ""))),
  );
  if (pick && pick.dist <= ROLE_MAX_DISTANCE && pick.dist <= Math.max(2 * any.dist, 24)) return pick.name;
  return any.name;
}

/** Spacing-scale tokens only (`space-2`, `--spacing-md`, `space.4`): never font-size, radius, etc. */
const SPACING_TOKEN_NAME = /(^|[^a-z])spac(e|ing)([^a-z]|$)/i;

function exactSpacing(px: number, tokens: DesignToken[]): string | undefined {
  return tokens.find((t) => SPACING_TOKEN_NAME.test(t.name) && parseFloat(t.value) === px)?.name;
}

/** The tokens of a font-size or radius scale, with their px values (rem × 16). */
function scaleTokens(tokens: DesignToken[], kind: "font-size" | "radius"): ScaleToken[] {
  return tokens
    .filter((t) => SCALE_TOKEN_NAME[kind].test(t.name))
    .map((t) => ({ name: t.name, px: lengthPx(t.value) }))
    .filter((t) => Number.isFinite(t.px));
}

/** The token of the scale nearest to `px` (the first on a tie). */
function nearestScale(px: number, scale: readonly ScaleToken[]): string | undefined {
  let best: ScaleToken | undefined;
  for (const t of scale) if (!best || Math.abs(t.px - px) < Math.abs(best.px - px)) best = t;
  return best?.name;
}
