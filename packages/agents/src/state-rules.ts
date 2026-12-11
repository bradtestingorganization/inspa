/**
 * State-scoped edits (#453): with a state forced in the canvas and the Inspector's scope on
 * that state, Apply writes the changes into the element's real state rule
 * (`.btn--secondary:hover`, `:focus-visible`, `:disabled`, `[aria-expanded="true"]`) in its
 * stylesheet: the rule is extended (an existing declaration overridden) when it is there,
 * and created right after the element's resting rule when it is not. Values are written as
 * given, so `var(--token)` stays a token reference. The FakeAgent does this for tests; the
 * real agent gets the same selector and file on the prompt's `- :<state> rule:` line.
 */

/** How CSS writes each state the canvas can force (#265, #368). */
export function stateSuffix(state: string): string {
  if (state === "expanded" || state === "selected") return `[aria-${state}="true"]`;
  return `:${state}`;
}

/** `.btn--secondary` + `hover` → `.btn--secondary:hover` (every part of a selector list). */
export function stateSelector(base: string, state: string): string {
  return base
    .split(",")
    .map((p) => `${p.trim()}${stateSuffix(state)}`)
    .join(", ");
}

/** The resting selector of a state selector: `.btn--secondary:hover` → `.btn--secondary`; null when it has no trailing state. */
export function restSelector(selector: string): string | null {
  const m = /^(.+?)(?::(?:hover|focus-visible|focus|active|disabled|checked|invalid)|\[aria-(?:expanded|selected|checked|invalid)=["']?true["']?\])$/.exec(
    selector.trim(),
  );
  return m ? m[1]!.trim() : null;
}

const norm = (s: string) =>
  s
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, " ")
    .trim();

/** One top-level style rule: its selector list, and offsets of its body and closing brace. */
interface TopRule {
  selector: string;
  bodyStart: number;
  close: number;
}

/** The style rules at the top level of a stylesheet (not inside `@media` and other at-rules), in order. */
function topRules(css: string): TopRule[] {
  const out: TopRule[] = [];
  let depth = 0;
  let start = 0;
  let quote: string | null = null;
  let open = -1;
  let atRule = false;
  for (let i = 0; i < css.length; i++) {
    const c = css[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      i = end < 0 ? css.length : end + 1;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === ";" && depth === 0) start = i + 1;
    else if (c === "{") {
      if (depth === 0) {
        const head = norm(css.slice(start, i));
        atRule = head.startsWith("@");
        open = i;
        if (!atRule) out.push({ selector: head, bodyStart: i + 1, close: -1 });
      }
      depth++;
    } else if (c === "}") {
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        if (!atRule && open >= 0) out[out.length - 1]!.close = i;
        start = i + 1;
        open = -1;
      }
    }
  }
  return out.filter((r) => r.close >= 0);
}

/** `part` is `rest` itself or `rest` in a state (`.btn--secondary`, `.btn--secondary:hover`). */
const isOrStates = (part: string, rest: string) => part === rest || restSelector(part) === rest;

const hasPart = (list: string, selector: string) => list.split(",").some((p) => norm(p) === norm(selector));

/** The longhands a shorthand covers that an edit of it replaces, and the shorthand a longhand edit replaces. */
const SAME: Record<string, string[]> = {
  "background-color": ["background-color", "background"],
  background: ["background", "background-color"],
};

/** Set declarations in a rule body, keeping its indentation: an existing declaration is overridden, anything else appended. */
export function setDeclarations(body: string, decls: ReadonlyArray<readonly [string, string]>): string {
  const indent = /\n([ \t]+)\S/.exec(body)?.[1] ?? "  ";
  for (const [prop, value] of decls) {
    let done = false;
    for (const name of SAME[prop] ?? [prop]) {
      const d = new RegExp(`(^|[;{\\s])(${name.replace(/-/g, "\\-")})\\s*:\\s*[^;}]*`, "m");
      if (d.test(body)) {
        body = body.replace(d, `$1${name === prop ? "$2" : name}: ${value}`);
        done = true;
        break;
      }
    }
    if (!done) {
      const multiline = body.includes("\n");
      const head = body.replace(/\s*$/, "");
      const sep = head.trim() && !head.endsWith(";") ? ";" : "";
      body = multiline || !head.trim() ? `${head}${sep}\n${indent}${prop}: ${value};\n` : `${head}${sep} ${prop}: ${value}; `;
    }
  }
  return body;
}

/**
 * Write `decls` into the top-level rule for `selector` (a state selector such as
 * `.btn--secondary:hover`). An existing rule is extended, overriding a declaration of the
 * same property (`background-color` and the `background` shorthand count as the same);
 * a missing rule is created right after the last top-level rule for its resting selector
 * or one of its states (`.btn--secondary`, `.btn--secondary:hover`), or at the end of the
 * file when there is none.
 */
export function applyStateRule(css: string, selector: string, decls: ReadonlyArray<readonly [string, string]>): string {
  const rules = topRules(css);
  const own = rules.filter((r) => hasPart(r.selector, selector)).at(-1);
  if (own) {
    const body = css.slice(own.bodyStart, own.close);
    return css.slice(0, own.bodyStart) + setDeclarations(body, decls) + css.slice(own.close);
  }
  const block = `${selector} {\n${decls.map(([p, v]) => `  ${p}: ${v};`).join("\n")}\n}\n`;
  const rest = restSelector(selector);
  const after = rest ? rules.filter((r) => r.selector.split(",").some((p) => isOrStates(norm(p), norm(rest)))).at(-1) : undefined;
  if (after) {
    const at = after.close + 1;
    const tail = css.slice(at).replace(/^\s*/, "");
    return `${css.slice(0, at)}\n\n${block}${tail ? `\n${tail}` : ""}`;
  }
  return css.replace(/\s*$/, "") + `\n\n${block}`;
}
