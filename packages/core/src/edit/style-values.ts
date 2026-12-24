/** What the stylesheet edits (style-rule.ts) and the inline ones (inline-style.ts) both read out of a CSS value or a JSX file. */
import ts = require("typescript");

/** Longhands that, next to their shorthand in one rule, make the result depend on their order. */
export function longhandsOf(prop: string): RegExp | null {
  if (prop === "padding" || prop === "margin") return new RegExp(`^${prop}-(?:top|right|bottom|left|inline|block)`);
  if (prop === "gap") return /^(?:row|column)-gap$/;
  if (prop === "border-radius") return /^border-(?:top|bottom|start|end)-(?:left|right|start|end)-radius$/;
  return null;
}

/** The property names that set `prop` in a rule: itself, and the shorthand that can hold it (`background`, `border`). */
export function namesFor(prop: string): string[] {
  if (prop === "background-color" || prop === "background-image") return [prop, "background"];
  if (prop === "text-decoration") return [prop, "text-decoration-line"];
  if (/^border-(?:width|style|color)$/.test(prop)) return [prop, "border"];
  return [prop];
}

/** A value with a picture or a gradient in it. */
const IMAGE = /(?:^|[\s,])(?:url|image-set|(?:repeating-)?(?:linear|radial|conic)-gradient)\(/i;

/**
 * Whether the declaration `name: value` says anything about `prop`: `background: #fff` sets no picture, and
 * `background: linear-gradient(…)` no colour, so the other one is a declaration of its own after it.
 */
export function saysAbout(prop: string, name: string, value: string): boolean {
  if (name !== "background") return true;
  const image = IMAGE.test(value);
  return prop === "background-image" ? image : !(image && valueParts(value).length === 1);
}

const LINE = /^(?:none|hidden|dotted|dashed|solid|double|groove|ridge|inset|outset)$/i;
const WIDTH = /^(?:-?\d*\.?\d+[a-z]*|thin|medium|thick)$/i;
const BORDER = ["border-width", "border-style", "border-color"] as const;

/** `1px solid var(--line)` as its width, line and colour, whatever their order; null for one it can't tell apart. */
function borderOf(value: string): Array<string | undefined> | null {
  const out: Array<string | undefined> = [undefined, undefined, undefined];
  const rest: string[] = [];
  for (const p of valueParts(value)) {
    const i = LINE.test(p) ? 1 : WIDTH.test(p) ? 0 : -1;
    if (i < 0) rest.push(p);
    else if (out[i] !== undefined) return null;
    else out[i] = p;
  }
  // `var(--w) solid var(--line)`: the width comes first.
  if (rest.length === 2 && out[0] === undefined) out[0] = rest.shift();
  if (rest.length > 1) return null;
  out[2] = rest[0];
  return out;
}

/** The part of a `border` that `prop` (`border-color`) is; undefined when it leaves it out, null when it can't be told. */
export function borderPart(prop: string, value: string): string | undefined | null {
  const parts = borderOf(value);
  return parts ? parts[BORDER.indexOf(prop as (typeof BORDER)[number])] : null;
}

/** `border`'s value with `prop` set to `next`. */
export function withBorderPart(prop: string, value: string, next: string): string {
  const parts = borderOf(value) ?? [];
  parts[BORDER.indexOf(prop as (typeof BORDER)[number])] = next;
  return parts.filter(Boolean).join(" ");
}

/** Split a CSS value on top-level whitespace: `var(--a) 16px` → [`var(--a)`, `16px`]. */
export function valueParts(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of value.trim()) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (cur) parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) parts.push(cur);
  return parts;
}

export function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}
