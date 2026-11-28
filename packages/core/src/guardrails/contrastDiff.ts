/**
 * Static contrast check of a diff (#466): for each CSS rule or style object a branch
 * changed that sets both a text colour and a background, resolve both (literal colours,
 * or `var(--token)` resolved through the tokens file) and report pairs that fail WCAG AA
 * (4.5:1 normal text, 3:1 large text: >= 24px, or >= 18.66px and bold).
 *
 * Only what can be resolved from the source is checked; anything else is skipped, never
 * guessed: a colour from an unknown variable, a JS expression, a class name, a gradient or
 * image background, a translucent background (what's behind it isn't known statically), a
 * colour in the shorthand `background` alongside other layers. When the font size can't be
 * resolved, a pair is only reported if it fails even the large-text threshold. Rendered
 * contrast (inherited backgrounds, class-based styles) is the canvas's job:
 * Accessibility in the Inspector and the page Audit.
 *
 * Pure: no fs, no git, like {@link checkDiff}, whose added-line diff it reuses.
 */
import {
  composite,
  contrastRatio,
  isLargeText,
  parseRgba,
  passingTokens,
  toHex,
  WCAG,
  type ContrastFinding,
  type ContrastToken,
  type RgbTriple,
} from "./contrast.js";
import { addedLines, CHECKED_EXTENSIONS, type TokenInput } from "./offSystem.js";

// `ContrastFinding` and its one-line text (`contrastFindingText`) live in contrast.ts so the
// browser (the Hand off sheet) shares them.

export interface CheckContrastDiffInput {
  before: Readonly<Record<string, string>>;
  after: Readonly<Record<string, string>>;
  tokens?: TokenInput;
}

/** Contrast failures in the rules/style objects the diff touched; sorted by file, then line. */
export function checkContrastDiff({ before, after, tokens }: CheckContrastDiffInput): ContrastFinding[] {
  const tokenMap = tokenValues(tokens);
  const resolvedTokens: ContrastToken[] = [];
  for (const [name, raw] of tokenMap) {
    const v = resolve(raw, tokenMap);
    if (v !== undefined) resolvedTokens.push({ name: name.startsWith("--") ? name : `--${name}`, value: v });
  }
  const out: ContrastFinding[] = [];
  for (const rawFile of Object.keys(after).sort()) {
    const file = rawFile.replace(/\\/g, "/");
    if (!CHECKED_EXTENSIONS.some((ext) => file.endsWith(ext))) continue;
    const text = after[rawFile] ?? "";
    const added = new Set(addedLines(before[rawFile] ?? before[file], text).map((a) => a.line));
    if (added.size === 0) continue;
    const lineAt = lineIndex(text);
    for (const block of blocks(text)) {
      const first = lineAt(block.start);
      const last = lineAt(block.end);
      let touched = false;
      for (let l = first; l <= last && !touched; l++) touched = added.has(l);
      if (!touched) continue;
      const f = checkBlock(block.own, block.start, tokenMap, resolvedTokens);
      if (f) out.push({ file, line: lineAt(f.at), ...f.finding });
    }
  }
  return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
}


interface Block {
  /** Offset of the `{`. */
  start: number;
  /** Offset of the `}`. */
  end: number;
  /** The block's text with nested blocks blanked (same length, offsets from `start`). */
  own: string;
}

/** Every `{ … }` block, innermost content only (nested blocks blanked so their declarations aren't the parent's). */
function blocks(text: string): Block[] {
  const out: Block[] = [];
  const stack: Array<{ start: number; kids: Array<[number, number]> }> = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "{") stack.push({ start: i, kids: [] });
    else if (c === "}" && stack.length) {
      const b = stack.pop()!;
      let own = text.slice(b.start, i + 1);
      for (const [s, e] of b.kids) own = own.slice(0, s - b.start) + " ".repeat(e - s + 1) + own.slice(e - b.start + 1);
      out.push({ start: b.start, end: i, own });
      stack[stack.length - 1]?.kids.push([b.start, i]);
    }
  }
  return out;
}

function lineIndex(text: string): (offset: number) => number {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

type Prop = "color" | "background" | "fontSize" | "fontWeight";

const DECL_RE = /(?<![\w-])["']?(color|background-color|backgroundColor|background|font-size|fontSize|font-weight|fontWeight)["']?\s*:/g;

function propOf(name: string): Prop {
  if (name === "color") return "color";
  if (name.startsWith("background")) return "background";
  return /size/i.test(name) ? "fontSize" : "fontWeight";
}

/** The value after a `:`, up to `;`, `}`, a newline, or a `,` outside parentheses. */
function readValue(s: string, from: number): string {
  let depth = 0;
  let i = from;
  for (; i < s.length; i++) {
    const c = s[i]!;
    if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && (c === ";" || c === "}" || c === "\n" || c === ",")) break;
  }
  return s.slice(from, i).trim();
}

function checkBlock(
  own: string,
  offset: number,
  tokenMap: ReadonlyMap<string, string>,
  tokens: readonly ContrastToken[],
): { at: number; finding: Omit<ContrastFinding, "file" | "line"> } | undefined {
  const decls = new Map<Prop, { value: string; at: number }>();
  for (const m of own.matchAll(DECL_RE)) {
    // `a:hover` in a selector, or `color:` with nothing after it, is not a declaration.
    const value = readValue(own, m.index + m[0].length);
    if (!value) continue;
    decls.set(propOf(m[1]!), { value: unquote(value), at: offset + m.index });
  }
  const color = decls.get("color");
  const background = decls.get("background");
  if (!color || !background) return undefined;
  const fgValue = resolve(color.value, tokenMap);
  const bgValue = resolve(background.value, tokenMap);
  if (fgValue === undefined || bgValue === undefined) return undefined;
  const fg = parseRgba(fgValue);
  const bgRgba = parseRgba(bgValue);
  // A translucent background shows whatever is behind it: not known statically.
  if (!fg || !bgRgba || bgRgba[3] < 1) return undefined;
  const bg: RgbTriple = [bgRgba[0], bgRgba[1], bgRgba[2]];
  const ratio = Math.round(contrastRatio(composite(fg, bg), bg) * 100) / 100;

  const sizeRaw = decls.get("fontSize")?.value;
  const size = sizeRaw === undefined ? 16 : fontPx(sizeRaw, tokenMap);
  const weightRaw = decls.get("fontWeight")?.value;
  const weight = weightRaw === undefined ? "400" : resolve(weightRaw, tokenMap);
  // Unknown size/weight: report only what fails even as large text.
  const sure = size !== undefined && weight !== undefined;
  const large = sure ? isLargeText(size, weight) : true;
  const required = large ? WCAG.aa.large : WCAG.aa.normal;
  if (ratio >= required) return undefined;

  const input = {
    color: toHex([fg[0], fg[1], fg[2]]) + (fg[3] < 1 ? Math.round(fg[3] * 255).toString(16).padStart(2, "0") : ""),
    backgrounds: [toHex(bg)],
    fontSize: `${size ?? 24}px`,
    fontWeight: String(weight ?? 400),
  };
  // Prefer changing the text colour (least visual change); else the background.
  const byColor = passingTokens({ change: "color", input, tokens, limit: 1 })[0];
  const byBackground = byColor ? undefined : passingTokens({ change: "background-color", input, tokens, limit: 1 })[0];
  const fix = byColor ?? byBackground;
  const property = byColor ? "color" : "background-color";
  return {
    at: color.at,
    finding: {
      foreground: color.value,
      background: background.value,
      ratio,
      required,
      large,
      ...(fix ? { suggestion: { property, token: fix.token, ratio: fix.ratio } } : {}),
    },
  };
}

function unquote(v: string): string {
  const m = /^(["'`])(.*)\1$/.exec(v.trim());
  return m ? m[2]!.trim() : v.trim();
}

/** `--name` → value, from a token list or map (names with or without `--`). */
function tokenValues(tokens: TokenInput | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!tokens) return map;
  const list: Array<{ name: string; value: string }> = Array.isArray(tokens)
    ? (tokens as Array<{ name: string; value: string }>)
    : Object.entries(tokens as Record<string, string>).map(([name, value]) => ({ name, value }));
  for (const t of list) {
    if (typeof t.name === "string" && typeof t.value === "string") map.set(t.name.trim().replace(/^--/, ""), t.value.trim());
  }
  return map;
}

/**
 * A value with `var(--token)` resolved through the tokens. Undefined when it can't be resolved
 * statically: an unknown variable (it may be defined elsewhere, so its fallback isn't trusted),
 * a JS expression, or a cycle.
 */
function resolve(raw: string, tokens: ReadonlyMap<string, string>, depth = 0): string | undefined {
  const v = unquote(raw).replace(/\s*!important$/i, "");
  if (depth > 8) return undefined;
  const m = /^var\(\s*--([\w-]+)\s*(?:,[^]*)?\)$/i.exec(v);
  if (m) {
    const t = tokens.get(m[1]!);
    return t === undefined ? undefined : resolve(t, tokens, depth + 1);
  }
  if (/[${}]|var\(/.test(v)) return undefined;
  return v;
}

/** Font size in px from `14px`, `1.5rem` (16px root), a bare JS number or a token; else undefined (`em`, `%`, …). */
function fontPx(raw: string, tokens: ReadonlyMap<string, string>): number | undefined {
  const v = resolve(raw, tokens);
  if (v === undefined) return undefined;
  const m = /^(\d+(?:\.\d+)?)(px|rem)?$/.exec(v);
  if (!m) return undefined;
  const n = Number(m[1]);
  return m[2] === "rem" ? n * 16 : n;
}
