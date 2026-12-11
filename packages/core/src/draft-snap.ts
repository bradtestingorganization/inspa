/**
 * Drafts speak the repo's tokens (#1538, master doc › PM-Specs-DX › DX-10): Make it real refuses nothing, but every
 * off-token value in the draft's take is either snapped onto the project's token (a colour within ΔE 2 of a colour
 * token, a length within 2 px of a token of its scale) or reported, file and line, in what Make it real returns.
 *
 * {@link snapDraftToTokens} finds the off-token values with the design check's own matcher (`checkDiff`), so "0
 * off-token values" here means 0 in the check pass. A snapped value becomes `var(--token)`; a unitless JSX length
 * (`borderRadius: 6`) becomes the string `"var(--token)"` so the code still parses. Pure: text in, text out.
 */
import { checkDiff, parseColor, type Finding, type TokenInput } from "./guardrails/offSystem.js";

/** A colour is snapped onto a token when its CIE76 ΔE (CIELAB distance) is at most this. */
export const SNAP_DELTA_E = 2;
/** A spacing, font-size or radius is snapped onto a token of its scale when it is at most this many px away. */
export const SNAP_PX = 2;

type Token = { name: string; value: string };
type Rgb = readonly [number, number, number];
type Lab = readonly [number, number, number];

export interface SnappedValue {
  file: string;
  /** 1-based line of the value. */
  line: number;
  kind: Finding["kind"];
  /** The value as it was written. */
  value: string;
  /** The token it now uses (`--brand-500`). */
  token: string;
  /** How far the value was from the token: ΔE for a colour, px for a length. */
  distance: number;
}

export interface DraftSnap {
  /** Each file's text with the snapped values replaced (files with nothing to snap are unchanged). */
  files: Record<string, string>;
  /** Values moved onto a token. */
  snapped: SnappedValue[];
  /** Off-token values left as they are: no token close enough. Each one is listed in the plan. */
  left: Finding[];
}

const VALUE_KINDS = new Set<Finding["kind"]>(["color", "spacing", "font-size", "radius"]);

/** Token names of each length scale, as the matcher reads them. */
const LENGTH_FAMILY: Record<"spacing" | "font-size" | "radius", RegExp> = {
  spacing: /(^|[^a-z])spac(e|ing)([^a-z]|$)/i,
  "font-size": /font-?size|(^|[-_.])text-(xs|sm|md|base|lg|xl|\dxl)/i,
  radius: /radius|rounded|corner/i,
};

function normalizeTokens(tokens: TokenInput): Token[] {
  if (Array.isArray(tokens)) return (tokens as readonly Token[]).map((t) => ({ name: t.name, value: t.value }));
  return Object.entries(tokens as Readonly<Record<string, string>>).map(([name, value]) => ({ name: name.startsWith("--") ? name : `--${name}`, value }));
}

/** `13px` → 13, `0.875rem` → 14, `6` → 6; NaN for anything else. */
export function toPx(value: string): number {
  const m = /^\s*(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem)?\s*$/i.exec(value);
  if (!m) return NaN;
  return m[2]?.toLowerCase() === "rem" ? Number(m[1]) * 16 : Number(m[1]);
}

/** sRGB (0–255) to CIELAB, D65. */
export function rgbToLab([r, g, b]: Rgb): Lab {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const x = (R * 0.4124564 + G * 0.3575761 + B * 0.1804375) / 0.95047;
  const y = R * 0.2126729 + G * 0.7151522 + B * 0.072175;
  const z = (R * 0.0193339 + G * 0.119192 + B * 0.9503041) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const [fx, fy, fz] = [f(x), f(y), f(z)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** CIE76 colour difference between two sRGB colours. */
export function deltaE(a: Rgb, b: Rgb): number {
  const [l1, a1, b1] = rgbToLab(a);
  const [l2, a2, b2] = rgbToLab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

type Near = { token: string; distance: number };

/** True when the colour carries an alpha below 1 (`rgba(0,0,0,.5)`, `#0008`, `hsl(0 0% 0% / 40%)`). */
function translucent(value: string): boolean {
  const v = value.trim().toLowerCase();
  const hex = /^#(?:[0-9a-f]{3}([0-9a-f])|[0-9a-f]{6}([0-9a-f]{2}))$/.exec(v);
  if (hex) return (hex[1] ?? hex[2]) !== (hex[1] ? "f" : "ff");
  const alpha = /(?:,|\/)\s*([\d.]+)(%?)\s*\)$/.exec(v);
  if (!alpha || !/^(?:rgba?|hsla?)\(/.test(v)) return false;
  // `rgb(1, 2, 3)` has three parts and no alpha: only a fourth part (or a `/` part) is one.
  if (!v.includes("/") && v.split(",").length < 4) return false;
  const a = Number(alpha[1]) / (alpha[2] ? 100 : 1);
  return a < 1;
}

/** The closest colour token within {@link SNAP_DELTA_E}, ties to the first listed. */
function nearestColor(value: string, tokens: readonly Token[]): Near | undefined {
  const rgb = parseColor(value);
  if (!rgb) return undefined;
  // A translucent value is not the same colour as an opaque token, however close its channels.
  if (translucent(value)) return undefined;
  let best: Near | undefined;
  for (const t of tokens) {
    const trgb = parseColor(t.value);
    if (!trgb) continue;
    const d = deltaE(rgb, trgb);
    if (d <= SNAP_DELTA_E && (!best || d < best.distance)) best = { token: t.name, distance: Math.round(d * 100) / 100 };
  }
  return best;
}

/** The closest token of the value's scale within {@link SNAP_PX}. */
function nearestLength(kind: "spacing" | "font-size" | "radius", value: string, tokens: readonly Token[]): Near | undefined {
  const n = toPx(value);
  if (!Number.isFinite(n)) return undefined;
  let best: Near | undefined;
  for (const t of tokens) {
    if (!LENGTH_FAMILY[kind].test(t.name.replace(/^--/, ""))) continue;
    const tp = toPx(t.value);
    if (!Number.isFinite(tp)) continue;
    const d = Math.abs(n - tp);
    if (d <= SNAP_PX && (!best || d < best.distance)) best = { token: t.name, distance: d };
  }
  return best;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Replace the first stand-alone `value` on `line` with the token. A bare number (a unitless JSX length) becomes a
 * quoted `"var(--token)"` string; anything else becomes `var(--token)` where it stands. Undefined when the value is
 * not found as written (it is then reported, not guessed at).
 */
function replaceOnLine(line: string, value: string, token: string): string | undefined {
  const bare = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value.trim());
  const re = new RegExp(`(^|[^\\w#.-])(${escapeRe(value)})(?![\\w.%-])`, "i");
  const m = re.exec(line);
  if (!m) return undefined;
  const at = m.index + m[1]!.length;
  // A bare number not inside quotes is a JSX length: it becomes a string so the code still parses.
  const quoteCount = (line.slice(0, at).match(/["'`]/g) ?? []).length;
  const replacement = bare && quoteCount % 2 === 0 ? `"var(${token})"` : `var(${token})`;
  return line.slice(0, at) + replacement + line.slice(at + value.length);
}

/**
 * Snap a draft take's off-token values onto the project's tokens. `files` is file → text (only `.ts`, `.tsx`, `.jsx`,
 * `.css` and the other files the design check reads are looked at); `tokens` is the project's token list. Every
 * off-token value is either in `snapped` (and replaced in `files`) or in `left`.
 */
export function snapDraftToTokens(files: Readonly<Record<string, string>>, tokens: TokenInput): DraftSnap {
  const list = normalizeTokens(tokens);
  const out: Record<string, string> = { ...files };
  const snapped: SnappedValue[] = [];
  const left: Finding[] = [];
  if (!list.length) {
    // Nothing to snap onto: every value the check finds is left.
    return { files: out, snapped, left: checkDiff({ before: {}, after: files, tokens }).filter((f) => VALUE_KINDS.has(f.kind)) };
  }
  for (const file of Object.keys(files).sort()) {
    const findings = checkDiff({ before: {}, after: { [file]: files[file]! }, tokens: list }).filter((f) => VALUE_KINDS.has(f.kind));
    if (!findings.length) continue;
    const lines = files[file]!.split("\n");
    for (const f of findings) {
      const near = f.kind === "color" ? nearestColor(f.value, list) : nearestLength(f.kind as "spacing" | "font-size" | "radius", f.value, list);
      const lineText = lines[f.line - 1];
      const next = near && lineText !== undefined ? replaceOnLine(lineText, f.value, near.token) : undefined;
      if (!near || next === undefined) {
        left.push(f);
        continue;
      }
      lines[f.line - 1] = next;
      snapped.push({ file: f.file, line: f.line, kind: f.kind, value: f.value, token: near.token, distance: near.distance });
    }
    out[file] = lines.join("\n");
  }
  return { files: out, snapped, left };
}
