/**
 * A change by hand to one element of a CSS project. Its own rule takes it when it has one (style-rule.ts); when its class
 * styles other elements too, or it has none, it gets a class of its own (or its class gets a rule), and the others stay as they are:
 *
 *   <article className="roll">Buns</article>  →  <article className="roll roll-buns">, and `.roll.roll-buns { padding: 30px }`
 *
 * Only where the new rule is sure to show: a rule that would win over it, or one for a size that sets the same property,
 * leaves the change to the agent, as does an element that isn't written in JSX or whose className is worked out.
 */
import ts = require("typescript");
import { writeFileAtomic } from "../atomic-write.js";
import { assertInDesignerScope } from "../designer-scope.js";
import {
  checkOwnRule,
  type ClassSource,
  type ClassScope,
  declarationsOf,
  diffsOf,
  editOwnRule,
  forwardedClassName,
  importedSheet,
  indentOf,
  isUnset,
  mediaBlocks,
  PSEUDO_ELEMENT,
  readAt,
  readClasses,
  scopeOf,
  type Sheet,
  StyleRuleError,
  type StyleRuleEditRequest,
  type StyleRuleEditResult,
  subjectOf,
  topLevelRules,
} from "./style-rule.js";
import { namesFor, scriptKind } from "./style-values.js";
import { findJsxElement } from "./text.js";

type Tokens = Parameters<typeof editOwnRule>[2];

/** The refusals that say "no rule of its own to change", which a class of its own answers. */
const NO_RULE = new Set(["shared", "no-class", "no-rule"]);

/** Write the changes for the element at `src`, in its own rule or a new one. Throws {@link StyleRuleError}; nothing is written on a refusal. */
export async function editStyleRule(root: string, req: StyleRuleEditRequest, tokens: Tokens): Promise<StyleRuleEditResult> {
  try {
    return await editOwnRule(root, req, tokens);
  } catch (e) {
    if (!(e instanceof StyleRuleError) || !NO_RULE.has(e.reason) || req.media || req.themes?.includes("dark")) throw e;
    const usage = req.usage?.trim();
    // One use of a component is its call site's business, which has been tried.
    if (usage && usage !== req.src.trim()) throw e;
    const done = await plan(root, req);
    if (!done) throw e;
    assertInDesignerScope(
      root,
      done.writes.map((w) => w.abs),
    );
    for (const w of done.writes) await writeFileAtomic(w.abs, w.after, "utf8");
    return {
      files: done.writes.map((w) => w.file),
      diffs: await diffsOf(done.writes),
      tag: done.tag,
      changes: req.changes.map((c) => ({ prop: c.prop, file: done.sheet, selector: done.selector, before: null, after: c.value.trim() })),
    };
  }
}

/** Whether `editStyleRule` could write any property of the element at `src` (#1493); throws the refusal it would give. */
export async function checkStyleRuleTarget(root: string, src: string): Promise<void> {
  try {
    await checkOwnRule(root, src);
  } catch (e) {
    if (!(e instanceof StyleRuleError) || !NO_RULE.has(e.reason) || !(await plan(root, { src, changes: [] }))) throw e;
  }
}

interface Plan {
  tag: string;
  sheet: string;
  selector: string;
  writes: Array<{ file: string; abs: string; before: string; after: string }>;
}

async function plan(root: string, req: Pick<StyleRuleEditRequest, "src" | "changes">): Promise<Plan | null> {
  const at = await readAt(root, req.src);
  if (!/\.[cm]?[jt]sx?$/i.test(at.file)) return null;
  // What a component does with a class is up to it; one that is given a className says which use this is about.
  if (forwardedClassName(at.code, at.file, at.line, at.column)) return null;
  let el: ClassSource;
  let scope: ClassScope & { classes: string[] };
  try {
    el = readClasses(at.code, at.file, at.line, at.column, true);
    if (!/^[a-z]/.test(el.tag)) return null;
    if (!el.classes.length) el = { ...el, ...onlyModule(at.code) };
    scope = scopeOf(root, at.file, el);
  } catch (e) {
    if (e instanceof StyleRuleError) return null;
    throw e;
  }
  const { classes, sheets } = scope;
  const rules = sheets.flatMap((sheet) => topLevelRules(sheet.text).map((rule) => ({ sheet, rule })));
  // Next to the rule of the class it has, or in the stylesheet of its file.
  const beside = rules.filter(({ rule }) => classes.some((c) => rule.selector === `.${c}`)).at(-1);
  const sheet = beside?.sheet ?? (el.module ? sheets[0] : (importedSheet(at.code, at.file, sheets) ?? mostUsed(at.code, sheets)));
  if (!sheet) return null;

  const wins = (weight: number[]) =>
    req.changes.every(({ prop }) => {
      const names = namesFor(prop);
      return !rival(sheets, el.tag, classes, names, weight) && !rival(scope.around, el.tag, [], names, weight);
    });
  // A class only it has, with no rule yet: the rule is all that is missing. One the stylesheets never name can be a
  // library's, which can't be read here, so what the page shows has to be what nothing has set.
  const known = (c: string) => sheets.some((s) => new RegExp(`\\.${c}(?![\\w-])`).test(s.text));
  const free = classes.find((c) => !rules.some(({ rule }) => rule.selector === `.${c}`) && scope.uses(c) <= 1 && (known(c) || req.changes.every(isUnset)));
  const single = !!free && !beside && wins([0, 1, 0]);

  // `.roll.roll-buns` wins over any rule with one class, wherever the two load.
  const lead = single ? "" : beside ? beside.rule.selector : classes[0] ? `.${classes[0]}` : "";
  if (!single && !wins([0, lead ? 2 : 1, 0])) return null;

  const stem = [classes[0] ? "" : (NAMES[el.tag] ?? el.tag), words(textOf(at.code, at.file, at.line, at.column))].filter(Boolean);
  const name = [...(classes[0] ? [classes[0]] : []), ...(stem.length ? stem : ["own"])].join("-");
  const spell = (s: string) => (el.module ? s.replace(/-+([a-zA-Z0-9])/g, (_, c: string) => c.toUpperCase()) : s);
  const taken = (c: string) => scope.uses(c) > 0 || known(c);
  let cls = single ? free : spell(name);
  for (let i = 2; !single && taken(cls); i++) cls = spell(`${name}-${i}`);

  const selector = `${lead}.${cls}`;
  const first = topLevelRules(sheet.text)[0];
  const ind = first ? indentOf(sheet.text, first) : "  ";
  const text = `${selector} {\n${req.changes.map((c) => `${ind}${c.prop}: ${c.value.trim()};`).join("\n")}\n}`;
  const trimmed = sheet.text.replace(/\s*$/, "");
  const css = beside
    ? `${sheet.text.slice(0, beside.rule.close + 1)}\n\n${text}${sheet.text.slice(beside.rule.close + 1)}`
    : `${trimmed}${trimmed ? "\n\n" : ""}${text}\n`;
  return {
    tag: el.tag,
    sheet: sheet.rel,
    selector,
    writes: [
      ...(single ? [] : [{ file: at.file, abs: at.abs, before: at.code, after: el.add(cls, el.module?.name) }]),
      { file: sheet.rel, abs: sheet.abs, before: sheet.text, after: css },
    ],
  };
}

/** The one stylesheet module a file imports, when it writes no plain classes: where an element without a class gets one. */
function onlyModule(code: string): Pick<ClassSource, "module"> {
  if (/\bclass(?:Name)?=["']/.test(code)) return {};
  const found = [...code.matchAll(/^\s*import\s+(?:\*\s+as\s+)?([\w$]+)\s+from\s+["']([^"'\n]+\.module\.css)["']/gm)];
  return found.length === 1 ? { module: { name: found[0]![1]!, path: found[0]![2]! } } : {};
}

/** The stylesheet that styles the most of the classes a file writes (`main.jsx` imports it, not the file). */
function mostUsed(code: string, sheets: Sheet[]): Sheet | undefined {
  const classes = new Set([...code.matchAll(/class(?:Name)?=["']([^"']+)["']/g)].flatMap((m) => m[1]!.split(/\s+/)));
  const scored = sheets.map((sheet) => ({ sheet, n: topLevelRules(sheet.text).filter((r) => classes.has(r.selector.slice(1))).length })).filter((s) => s.n > 0);
  return scored.sort((a, b) => b.n - a.n)[0]?.sheet;
}

/** A selector's weight: ids, classes (attributes and states too), tags. */
function weightOf(selector: string): number[] {
  const s = selector.replace(/"[^"]*"|'[^']*'/g, "");
  const count = (re: RegExp) => s.match(re)?.length ?? 0;
  return [count(/#[\w-]+/g), count(/\.[\w-]+|\[[^\]]*\]|(?<!:):(?!not|is|where|has)[\w-]+/g), count(/(?:^|[\s>+~(])[a-z][\w-]*/gi)];
}

/**
 * A rule that sets one of `names` on the element and may win over one of `weight`: as heavy or heavier, `!important`, or for
 * one size, where the change would take the size's own value away.
 */
function rival(sheets: Sheet[], tag: string, classes: string[], names: string[], weight: number[]): boolean {
  const reaches = (part: string) => {
    const last = subjectOf(part);
    if (PSEUDO_ELEMENT.test(last)) return false;
    const has = [...last.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!);
    const type = /^[a-z][a-z0-9-]*/i.exec(last)?.[0];
    if (type && type.toLowerCase() !== tag) return false;
    return has.length ? has.some((c) => classes.includes(c)) : !!type || /^[*:[]/.test(last);
  };
  const heavy = (part: string) => {
    const w = weightOf(part);
    const i = w.findIndex((n, k) => n !== weight[k]);
    return i < 0 || w[i]! > weight[i]!;
  };
  for (const s of sheets) {
    const sets = (r: { bodyStart: number; close: number }) => declarationsOf(s.text.slice(r.bodyStart, r.close)).filter((d) => names.includes(d.prop));
    for (const r of topLevelRules(s.text)) {
      const parts = r.selector.split(",").filter(reaches);
      if (!parts.length) continue;
      const set = sets(r);
      if (set.some((d) => /!important/i.test(d.value)) || (set.length && parts.some(heavy))) return true;
    }
    for (const b of mediaBlocks(s.text)) for (const r of b.rules) if (r.selector.split(",").some(reaches) && sets(r).length) return true;
  }
  return false;
}

const NAMES: Readonly<Record<string, string>> = {
  a: "link",
  div: "box",
  em: "text",
  h1: "heading",
  h2: "heading",
  h3: "heading",
  h4: "heading",
  h5: "heading",
  h6: "heading",
  img: "image",
  li: "item",
  ol: "list",
  p: "text",
  span: "text",
  strong: "text",
  ul: "list",
};

/** The words written in an element, its own and its parts', for a class anyone can read. */
function textOf(code: string, file: string, line: number, column: number): string {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const el = findJsxElement(sf, line, column);
  let out = "";
  const visit = (n: ts.Node): void => {
    if (ts.isJsxText(n)) out += ` ${n.text}`;
    ts.forEachChild(n, visit);
  };
  if (el) visit(el);
  return out;
}

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, 3)
    .join("-");
