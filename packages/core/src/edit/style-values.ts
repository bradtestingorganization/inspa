/** What the stylesheet edits (style-rule.ts) and the inline ones (inline-style.ts) both read out of a CSS value or a JSX file. */
import ts = require("typescript");

/** Longhands that, next to their shorthand in one rule, make the result depend on their order. */
export function longhandsOf(prop: string): RegExp | null {
  if (prop === "padding" || prop === "margin") return new RegExp(`^${prop}-(?:top|right|bottom|left|inline|block)`);
  if (prop === "gap") return /^(?:row|column)-gap$/;
  if (prop === "border-radius") return /^border-(?:top|bottom|start|end)-(?:left|right|start|end)-radius$/;
  return null;
}

/** The property names that set `prop` in a rule: itself, and `background` for a background colour. */
export function namesFor(prop: string): string[] {
  return prop === "background-color" ? ["background-color", "background"] : [prop];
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
