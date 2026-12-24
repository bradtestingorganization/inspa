/**
 * A change to an element whose styles are in the page's code: `<h1 style={{ color: "var(--color-text)" }}>`. Projects
 * started in Inspa with a look of their own are written this way, and have no stylesheet rules to change.
 *
 * An inline style wins over the stylesheet, so a property the object doesn't have can be added and is sure to show. What
 * isn't written out (`color: primary ? "#fff" : ink`, `style={cell}`) is refused, and the agent makes the change.
 */
import ts = require("typescript");
import { borderPart, longhandsOf, namesFor, saysAbout, scriptKind, valueParts, withBorderPart } from "./style-values.js";
import { findJsxElement } from "./text.js";

interface InlineChange {
  prop: string;
  value: string;
}

export type InlineStyleEdit = {
  tag: string;
  /** The element's component hands its own `style` on to it (`{ …, ...style }`), so one use can have its own. */
  forwards: boolean;
} & (
  | {
      code: string;
      /** Each change's value before, or null when it was added. */
      before: Array<string | null>;
    }
  | { reason: "mismatch" | "unchanged"; message: string }
);

const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const camel = (prop: string) => prop.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

/** A number where React takes one (`fontWeight: 600`, `width: 40` for 40px), a string otherwise, in the file's quotes. */
function written(value: string, wasNumber: boolean, quote: string): string {
  const v = value.trim();
  if (/^-?\d+(?:\.\d+)?$/.test(v)) return v;
  if (wasNumber && /^-?\d+(?:\.\d+)?px$/.test(v)) return v.slice(0, -2);
  const text = JSON.stringify(v).slice(1, -1);
  return quote === "'" ? `'${text.replace(/\\"/g, '"').replace(/'/g, "\\'")}'` : `"${text}"`;
}

/**
 * Which of `props` the element's own inline style sets, whole or in part (`padding: 16` for `padding-left`): a class says
 * nothing there, so a change to one of these belongs in the inline style.
 */
export function setInline(code: string, file: string, line: number, column: number, props: readonly string[]): string[] {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const el = findJsxElement(sf, line, column);
  if (!el) return [];
  const open = ts.isJsxElement(el) ? el.openingElement : el;
  const attr = open.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText(sf) === "style") as ts.JsxAttribute | undefined;
  const object = attr?.initializer && ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : undefined;
  if (!object || !ts.isObjectLiteralExpression(object)) return [];
  const own = object.properties.flatMap((p) => {
    return p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? [kebab(p.name.text)] : [];
  });
  return props.filter((prop) => {
    const whole =
      /^(padding|margin)-/.exec(prop)?.[1] ?? (/^border-\w+-\w+-radius$/.test(prop) ? "border-radius" : /^(row|column)-gap$/.test(prop) ? "gap" : "");
    const names = [...namesFor(prop), whole];
    const parts = longhandsOf(prop);
    return own.some((name) => names.includes(name) || parts?.test(name));
  });
}

/**
 * The file with `changes` in the style of the element at `line:column`. Null when the element has no inline style and the
 * stylesheet is the place to look. `start` gives an element without one a style of its own; a file with inline styles and
 * no classes does that by itself.
 */
export function inlineStyleEdit(
  code: string,
  file: string,
  line: number,
  column: number,
  changes: readonly InlineChange[],
  start = false,
): InlineStyleEdit | null {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const el = findJsxElement(sf, line, column);
  if (!el) return null;
  const open = ts.isJsxElement(el) ? el.openingElement : el;
  const tag = open.tagName.getText(sf);
  const props = open.attributes.properties;
  const named = (name: string) => props.findIndex((p) => ts.isJsxAttribute(p) && p.name.getText(sf) === name);
  const at = named("style");
  const refuse = (message: string, forwards = false): InlineStyleEdit => ({ tag, forwards, reason: "mismatch", message });
  const quote = /style=\{\{[^}]*'/.test(code) && !/style=\{\{[^}]*"/.test(code) ? "'" : '"';
  const entry = (c: InlineChange) => `${camel(c.prop)}: ${written(c.value, false, quote)}`;

  if (at < 0) {
    const plain = /^[a-z]/.test(tag) && !/\bclass(?:Name)?=/.test(code) && /\bstyle=\{\{/.test(code);
    if (!start && !plain) return null;
    if (props.some(ts.isJsxSpreadAttribute)) return start ? refuse(`<${tag}> takes props that may hold a style, so the agent will make this change.`) : null;
    const end = (open.typeArguments ?? open.tagName).end;
    return {
      tag,
      forwards: false,
      code: changes.length ? `${code.slice(0, end)} style={{ ${changes.map(entry).join(", ")} }}${code.slice(end)}` : code,
      before: changes.map(() => null),
    };
  }

  const init = (props[at] as ts.JsxAttribute).initializer;
  const object = init && ts.isJsxExpression(init) ? init.expression : undefined;
  if (!object || !ts.isObjectLiteralExpression(object))
    return refuse(`The inline styles of <${tag}> aren't written out here, so the agent will make this change.`);
  if (props.slice(at + 1).some(ts.isJsxSpreadAttribute)) return refuse(`<${tag}> takes props after its inline styles, so the agent will make this change.`);

  // `{ …, ...style }`: what the component is given goes last, and stays last.
  const last = object.properties.at(-1);
  const given = last && ts.isSpreadAssignment(last) && /^(?:props\.)?style$/.test(last.expression.getText(sf)) ? last : undefined;
  const forwards = !!given;
  const own = object.properties.filter((p) => p !== given);
  const spread = own.map(ts.isSpreadAssignment).lastIndexOf(true);
  const nameOf = (p: ts.ObjectLiteralElementLike) => (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? kebab(p.name.text) : "");

  const splices: Array<{ start: number; end: number; text: string }> = [];
  const added: string[] = [];
  const before: Array<string | null> = [];
  for (const c of changes) {
    const names = namesFor(c.prop);
    const long = longhandsOf(c.prop);
    if (long && own.some((p) => long.test(nameOf(p)))) return refuse(`<${tag}> sets ${c.prop} side by side, so the agent will make this change.`, forwards);
    const says = (p: ts.ObjectLiteralElementLike) => {
      const v = ts.isPropertyAssignment(p) ? p.initializer : undefined;
      return !v || !(ts.isStringLiteral(v) || ts.isNoSubstitutionTemplateLiteral(v)) || saysAbout(c.prop, nameOf(p), v.text);
    };
    const all = own.filter((p) => names.includes(nameOf(p)) && says(p));
    // One before `...shared` may not be what shows; a new one after it does.
    const setters = all.filter((p) => own.indexOf(p) > spread);
    if (!setters.length) {
      if (all.length) return refuse(`The ${c.prop} of <${tag}> may come from styles it shares, so the agent will make this change.`, forwards);
      added.push(entry(c));
      before.push(null);
      continue;
    }
    const set = setters[0]!;
    const value = ts.isPropertyAssignment(set) ? set.initializer : undefined;
    const isNumber = !!value && ts.isNumericLiteral(value);
    if (setters.length > 1 || !value || !(isNumber || ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)))
      return refuse(`The ${c.prop} of <${tag}> is worked out in the code, so the agent will make this change.`, forwards);
    const old = value.text;
    const parts = valueParts(old);
    let next = c.value.trim();
    if (nameOf(set) === "border") {
      if (borderPart(c.prop, old) === null)
        return refuse(`The border of <${tag}> isn't written as a width, a line and a color, so the agent will make this change.`, forwards);
      // Another change to the same border may have come first.
      const earlier = splices.find((s) => s.start === value.getStart(sf));
      next = withBorderPart(c.prop, earlier ? earlier.text.slice(1, -1) : old, next);
      if (earlier) splices.splice(splices.indexOf(earlier), 1);
    } else if (nameOf(set) === "background" && parts.length !== 1) {
      return refuse(`The background of <${tag}> is more than a color, so the agent will make this change.`, forwards);
    }
    before.push(old);
    splices.push({ start: value.getStart(sf), end: value.end, text: written(next, isNumber, code[value.getStart(sf)] === "'" ? "'" : quote) });
  }

  if (added.length) {
    const text = added.join(", ");
    const prev = own.at(-1);
    const lines = object.getText(sf).includes("\n");
    const gap = lines && prev ? `\n${/[^\S\n]*$/.exec(code.slice(0, prev.getStart(sf)))![0]}` : " ";
    if (prev) splices.push({ start: prev.end, end: prev.end, text: `,${gap}${lines ? added.join(`,${gap}`) : text}` });
    else if (given) splices.push({ start: given.getStart(sf), end: given.getStart(sf), text: `${text}, ` });
    else splices.push({ start: object.getStart(sf), end: object.end, text: `{ ${text} }` });
  }
  let out = code;
  for (const s of splices.sort((a, b) => b.start - a.start)) out = out.slice(0, s.start) + s.text + out.slice(s.end);
  if (changes.length && out === code) return { tag, forwards, reason: "unchanged", message: "The page already has that value." };
  return { tag, forwards, code: out, before };
}
