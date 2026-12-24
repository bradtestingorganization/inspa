/**
 * Swap component (#405): replace the selected JSX element's tag with another Library
 * component, at its call site, as one deterministic edit (no agent).
 *
 *   rewriteJsxSwap(code, "src/billing/InvoicesPage.tsx", { line: 33, column: 13 },
 *     { name: "Card", accepts: (p) => … }, { name: "Card", from: "../components/Card.js" })
 *     → `<Button variant="primary">New invoice</Button>` becomes `<Card>New invoice</Card>`
 *
 * - The opening (and closing) tag names change; children and the formatting of everything
 *   that is kept stay byte for byte.
 * - Props the new component accepts (by name, from the catalog's prop info, see
 *   {@link acceptsProp}) are kept; the others are removed and listed as `dropped`, so the UI
 *   can show them before applying. `key` and spreads (`{...rest}`) are always kept.
 * - The new component is imported when the file lacks it (#339's import handling, same
 *   quote/semicolon/extension style); the old one's import is removed when nothing else in
 *   the file uses it any more (the specifier, or the whole statement when it was the only one).
 * - Only the call site changes: a shared component's definition is never edited (the server
 *   refuses a target inside a shared component's file, see `swapJsxElement`).
 *
 * Refused, with a reason: `same` (it already is that component), `name-clash` (the file has
 * another binding of that name), `not-found`, `definition`, `invalid`.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import ts = require("typescript");
import { type CatalogComponent, componentCatalog } from "../components.js";
import { loadConfig, resolveInsideRoot } from "../context.js";
import { buildFileDiff, type FileDiff } from "./diff.js";
import { bareSpecifier, importBinding, importSpecifier, importStatementEdit, type InsertImport, isDefaultExport } from "./insert.js";
import { findJsxElement } from "./text.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { commitSource, readResolved, resolveSource } from "../source-resolve.js";

export type SwapRefusal = "same" | "name-clash" | "not-found" | "definition" | "invalid";

/** Thrown by {@link rewriteJsxSwap} / {@link swapJsxElement} when the swap can't be done in place. */
export class SwapEditError extends Error {
  readonly reason: SwapRefusal;
  constructor(reason: SwapRefusal, message: string) {
    super(message);
    this.name = "SwapEditError";
    this.reason = reason;
  }
}

const TAG_NAME = /^[A-Z][A-Za-z0-9_$]*$/;

/** Attributes every DOM element takes, kept when the new component passes HTML attributes through. */
const GLOBAL_ATTRS = new Set([
  "className",
  "style",
  "id",
  "title",
  "role",
  "tabIndex",
  "hidden",
  "lang",
  "dir",
  "draggable",
  "slot",
  "translate",
  "inputMode",
  "autoFocus",
  "contentEditable",
  "spellCheck",
  "accessKey",
]);
/** Extra attributes of specific HTML attribute types (`ButtonHTMLAttributes<…>` → `type`, `disabled`, …). */
const TYPED_ATTRS: Array<[RegExp, string[]]> = [
  [/^Button/, ["type", "disabled", "name", "value", "form", "formAction"]],
  [/^Anchor/, ["href", "target", "rel", "download", "hrefLang"]],
  [
    /^Input/,
    [
      "type",
      "disabled",
      "name",
      "value",
      "defaultValue",
      "checked",
      "defaultChecked",
      "placeholder",
      "required",
      "readOnly",
      "min",
      "max",
      "step",
      "pattern",
      "autoComplete",
    ],
  ],
  [/^Img/, ["src", "alt", "width", "height", "loading", "srcSet", "sizes"]],
  [/^Label/, ["htmlFor", "form"]],
  [/^(TextArea|Textarea)/, ["disabled", "name", "value", "defaultValue", "placeholder", "rows", "cols", "required", "readOnly"]],
  [/^Select/, ["disabled", "name", "value", "defaultValue", "multiple", "required"]],
  [/^Form/, ["action", "method", "noValidate", "encType"]],
];

/** `ComponentProps<"a">` → the `AnchorHTMLAttributes` family. */
const ELEMENT_TYPES: Record<string, string> = {
  a: "Anchor",
  button: "Button",
  input: "Input",
  img: "Img",
  label: "Label",
  textarea: "TextArea",
  select: "Select",
  form: "Form",
};

/** The HTML attribute types a component's props extend (`HTMLAttributes<HTMLElement>`, `ComponentProps<"button">`). */
function htmlExtends(c: Pick<CatalogComponent, "extends">): string[] {
  return c.extends.filter((t) => /HTMLAttributes|ComponentProps(WithoutRef|WithRef)?\s*<|HTMLProps\s*</.test(t));
}

/**
 * Does component `c` accept prop `name`? Yes when its props declare it (inherited ones from
 * the destructuring too), when it is `key`, or when its props extend an HTML attribute type
 * and `name` is an attribute of that kind of element (`className`, `aria-*`, `data-*`,
 * handlers such as `onClick`, and the element's own ones such as a button's `disabled`).
 */
export function acceptsProp(c: Pick<CatalogComponent, "props" | "extends">, name: string): boolean {
  if (name === "key") return true;
  if (c.props.some((p) => p.name === name)) return true;
  const html = htmlExtends(c);
  if (!html.length) return false;
  if (/^(aria|data)-/.test(name) || /^on[A-Z]/.test(name) || GLOBAL_ATTRS.has(name)) return true;
  for (const t of html) {
    const kind = /ComponentProps\w*\s*<\s*["'](\w+)["']/.exec(t)?.[1];
    const typeName = kind ? (ELEMENT_TYPES[kind] ?? kind) : t;
    for (const [re, attrs] of TYPED_ATTRS) if (re.test(typeName) && attrs.includes(name)) return true;
  }
  return false;
}

/** Does `c` show children? A `children` prop, or props that extend HTML attributes / PropsWithChildren. */
export function showsChildren(c: Pick<CatalogComponent, "props" | "extends">): boolean {
  return c.props.some((p) => p.name === "children") || htmlExtends(c).length > 0 || c.extends.some((t) => /PropsWithChildren/.test(t));
}

/** Required props of `c` the swapped element doesn't set (the designer sets them next, in Props). */
function missingRequired(c: Pick<CatalogComponent, "props">, set: readonly string[]): string[] {
  return c.props.filter((p) => !p.optional && !p.inherited && p.default === undefined && p.name !== "children" && !set.includes(p.name)).map((p) => p.name);
}

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

function lineStart(code: string, pos: number): number {
  return code.lastIndexOf("\n", pos - 1) + 1;
}

function lineEndAfterBreak(code: string, pos: number): number {
  const nl = code.indexOf("\n", pos);
  return nl < 0 ? code.length : nl + 1;
}

export interface Splice {
  from: number;
  to: number;
  text: string;
}

/** The component to swap to, as far as the rewrite needs it. */
export interface SwapTo {
  name: string;
  /** Does it accept this prop? Default: every prop (no catalog info). */
  accepts?: (prop: string) => boolean;
}

export interface JsxSwapResult {
  code: string;
  /** 1-based line and column where the swapped element starts now. */
  line: number;
  column: number;
  /** The old tag as written, e.g. `Button` or `div`. */
  fromTag: string;
  /** Attributes kept (as names; spreads as written, e.g. `{...rest}`). */
  kept: string[];
  /** Attributes removed because the new component doesn't take them. */
  dropped: string[];
  /** True when the element has children (they are kept). */
  children: boolean;
  /** The import statement added, if any. */
  importAdded?: string;
  /** The old component whose import was removed (nothing else in the file used it), if any. */
  importRemoved?: string;
}

/** Is `name` used in `sf` outside import declarations and the given tag-name nodes? */
export function usedElsewhere(sf: ts.SourceFile, name: string, skip: ReadonlySet<ts.Node>): boolean {
  let used = false;
  const visit = (n: ts.Node): void => {
    if (used || ts.isImportDeclaration(n) || skip.has(n)) return;
    if (ts.isIdentifier(n) && n.text === name) {
      used = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return used;
}

/** The splice that removes `name` from its import: the specifier, or the whole statement when it is the only binding. */
export function importRemoval(code: string, sf: ts.SourceFile, name: string): { splice: Splice; whole?: ts.ImportDeclaration } | null {
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause || st.importClause.isTypeOnly) continue;
    const c = st.importClause;
    const nb = c.namedBindings;
    const named = nb && ts.isNamedImports(nb) ? nb.elements : undefined;
    const whole = (): { splice: Splice; whole: ts.ImportDeclaration } => ({
      splice: { from: lineStart(code, st.getStart(sf)), to: lineEndAfterBreak(code, st.end), text: "" },
      whole: st,
    });
    if (c.name?.text === name) {
      if (!nb || (named && named.length === 0)) return whole();
      // `Button, { x }` → `{ x }`
      return { splice: { from: c.name.getStart(sf), to: nb.getStart(sf), text: "" } };
    }
    if (!named) continue;
    const i = named.findIndex((el) => el.name.text === name);
    if (i < 0) continue;
    if (named.length === 1) {
      if (!c.name) return whole();
      // `X, { Button }` → `X`
      return { splice: { from: c.name.end, to: nb!.end, text: "" } };
    }
    const el = named[i]!;
    if (i < named.length - 1) return { splice: { from: el.getStart(sf), to: named[i + 1]!.getStart(sf), text: "" } };
    return { splice: { from: named[i - 1]!.end, to: el.end, text: "" } };
  }
  return null;
}

/**
 * Swap the element at `target` (1-based line/column in `file`) to component `to`, keeping the
 * props it accepts and the children, importing it with `imp` unless the file already has it,
 * and removing the old component's import when it is no longer used. Throws {@link SwapEditError}.
 */
export function rewriteJsxSwap(code: string, file: string, target: { line: number; column: number }, to: SwapTo, imp?: InsertImport): JsxSwapResult {
  if (!TAG_NAME.test(to.name)) throw new SwapEditError("invalid", `\`${to.name}\` isn't a component name.`);
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const el = findJsxElement(sf, target.line, target.column);
  if (!el) {
    throw new SwapEditError(
      "not-found",
      `No JSX element starts at ${file}:${target.line}:${target.column}; the file may have changed. Reload the app and try again.`,
    );
  }
  const opening = ts.isJsxElement(el) ? el.openingElement : el;
  const fromTag = opening.tagName.getText(sf);
  if (fromTag === to.name) throw new SwapEditError("same", `This already is a <${to.name}>.`);
  const accepts = to.accepts ?? (() => true);
  const start = el.getStart(sf);

  const splices: Splice[] = [];
  const skip = new Set<ts.Node>([opening.tagName]);
  splices.push({ from: opening.tagName.getStart(sf), to: opening.tagName.end, text: to.name });
  if (ts.isJsxElement(el)) {
    skip.add(el.closingElement.tagName);
    splices.push({ from: el.closingElement.tagName.getStart(sf), to: el.closingElement.tagName.end, text: to.name });
  }

  const kept: string[] = [];
  const dropped: string[] = [];
  let prevEnd = opening.tagName.end;
  for (const attr of opening.attributes.properties) {
    if (ts.isJsxSpreadAttribute(attr)) {
      kept.push(attr.getText(sf));
    } else {
      const name = attr.name.getText(sf);
      if (accepts(name)) kept.push(name);
      else {
        dropped.push(name);
        // Remove it with the whitespace before it, so the rest keeps its layout.
        splices.push({ from: prevEnd, to: attr.end, text: "" });
        // Expressions in a dropped prop no longer count as uses.
        skip.add(attr);
      }
    }
    prevEnd = attr.end;
  }

  // The new component's import (#339's handling: same module or barrel is fine, another binding clashes).
  let importAdded: string | undefined;
  let add: Splice | undefined;
  if (imp) {
    const has = importBinding(sf, imp.name);
    if (has?.kind === "import") {
      const same = bareSpecifier(has.from) === bareSpecifier(imp.from) || bareSpecifier(imp.from).startsWith(`${bareSpecifier(has.from)}/`);
      if (!same)
        throw new SwapEditError("name-clash", `${file} already imports a different \`${imp.name}\` (from "${has.from}"), so it can't swap to the library's.`);
    } else if (has?.kind === "declared") {
      throw new SwapEditError("name-clash", `${file} already declares its own \`${imp.name}\`, so it can't swap to the library's.`);
    } else {
      const ie = importStatementEdit(code, sf, imp);
      if (ie.at > start) throw new SwapEditError("invalid", "The element sits before the file's imports.");
      add = { from: ie.at, to: ie.at, text: ie.text };
      importAdded = ie.text.trim();
    }
  }

  // The old component's import, once nothing else in the file uses it.
  let importRemoved: string | undefined;
  if (TAG_NAME.test(fromTag) && importBinding(sf, fromTag)?.kind === "import" && !usedElsewhere(sf, fromTag, skip)) {
    const rm = importRemoval(code, sf, fromTag);
    if (rm) {
      importRemoved = fromTag;
      if (add && rm.whole) {
        // The new import takes the removed statement's place (they'd touch otherwise).
        const st = rm.whole;
        splices.push({ from: st.getStart(sf), to: st.end, text: add.text.replace(/^\r?\n/, "").replace(/\r?\n$/, "") });
        add = undefined;
      } else splices.push(rm.splice);
    }
  }
  if (add) splices.push(add);

  splices.sort((a, b) => b.from - a.from || b.to - a.to);
  let next = code;
  let at = start;
  for (const s of splices) {
    next = next.slice(0, s.from) + s.text + next.slice(s.to);
    if (s.to <= start) at += s.text.length - (s.to - s.from);
  }
  const before = next.slice(0, at);
  const line = before.split("\n").length;
  const column = at - (before.lastIndexOf("\n") + 1) + 1;
  const children = ts.isJsxElement(el) && el.children.some((c) => !(ts.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces));
  return {
    code: next,
    line,
    column,
    fromTag,
    kept,
    dropped,
    children,
    ...(importAdded ? { importAdded } : {}),
    ...(importRemoved ? { importRemoved } : {}),
  };
}

export interface SwapPlan {
  /** Repo-root-relative file of the call site (forward slashes). */
  file: string;
  /** The call site that changes. */
  target: string;
  /** Where the swapped element starts afterwards (`file:line:col`). */
  src: string;
  fromTag: string;
  toTag: string;
  kept: string[];
  dropped: string[];
  /** Required props of the new component that the element doesn't set. */
  missing: string[];
  /** The element has children (kept), but the new component may not show them. */
  childrenHidden: boolean;
  children: boolean;
  importAdded?: string;
  importRemoved?: string;
}

export interface SwapEditResult extends SwapPlan {
  diff: FileDiff;
}

/** The step's description: `Swapped <Button> → <Card>`, plus what was dropped. */
export function swapStepPrompt(plan: Pick<SwapPlan, "fromTag" | "toTag" | "dropped">): string {
  const d = plan.dropped.length ? ` (dropped ${plan.dropped.join(", ")})` : "";
  return `Swapped <${plan.fromTag}> → <${plan.toTag}>${d}`;
}

/**
 * Work out (and, with `write`, apply) swapping the element at `target` (`file:line:col`, the
 * call site) to `component` (`{ name, file }`, a component of the catalog).
 */
async function swapOnDisk(
  root: string,
  opts: { target: string; component: { name: string; file: string } },
  write: boolean,
): Promise<{ plan: SwapPlan; code: string; next: string }> {
  let loc;
  try {
    loc = resolveSource(root, opts.target);
  } catch (e) {
    throw new SwapEditError("invalid", (e as Error).message);
  }
  const compFile = opts.component.file.replace(/\\/g, "/");
  const abs = resolveInsideRoot(root, loc.file);
  const compAbs = resolveInsideRoot(root, compFile);
  const catalog = componentCatalog(root, loadConfig(root));
  const comp = catalog.find((c) => c.name === opts.component.name && c.file === compFile);
  if (!comp) throw new SwapEditError("invalid", `<${opts.component.name}> isn't a component in ${compFile}.`);
  const owner = catalog.find((c) => c.shared && c.file === loc.file);
  if (owner) {
    throw new SwapEditError(
      "definition",
      `${loc.file} is the shared <${owner.name}> component's own file; Swap only changes call sites. Select an instance in your app instead.`,
    );
  }
  const code = await readResolved(loc).catch(() => {
    throw new SwapEditError("not-found", `${loc.file} doesn't exist.`);
  });
  let imp: InsertImport | undefined;
  if (path.resolve(compAbs) !== path.resolve(abs)) {
    const compCode = await readFile(compAbs, "utf8").catch(() => {
      throw new SwapEditError("invalid", `${compFile} doesn't exist.`);
    });
    imp = {
      name: comp.name,
      from: importSpecifier(code, loc.file, compFile, root),
      ...(isDefaultExport(compCode, compFile, comp.name) ? { default: true } : {}),
    };
  }
  const r = rewriteJsxSwap(code, loc.file, { line: loc.line, column: loc.column ?? 1 }, { name: comp.name, accepts: (p) => acceptsProp(comp, p) }, imp);
  if (write) {
    assertInDesignerScope(root, [abs]);
    commitSource(loc, r.code);
  }
  const plan: SwapPlan = {
    file: loc.file,
    target: opts.target,
    src: `${loc.file}:${r.line}:${r.column}`,
    fromTag: r.fromTag,
    toTag: comp.name,
    kept: r.kept,
    dropped: r.dropped,
    missing: missingRequired(comp, r.kept),
    children: r.children,
    childrenHidden: r.children && !showsChildren(comp),
    ...(r.importAdded ? { importAdded: r.importAdded } : {}),
    ...(r.importRemoved ? { importRemoved: r.importRemoved } : {}),
  };
  return { plan, code, next: r.code };
}

/** What a swap would do (kept / dropped props, imports), without writing anything. */
export async function planSwap(root: string, opts: { target: string; component: { name: string; file: string } }): Promise<SwapPlan> {
  return (await swapOnDisk(root, opts, false)).plan;
}

/** Swap the element at `target` to `component` on disk, as one formatting-preserving edit of its file. */
export async function swapJsxElement(root: string, opts: { target: string; component: { name: string; file: string } }): Promise<SwapEditResult> {
  const { plan, code, next } = await swapOnDisk(root, opts, true);
  const dir = await mkdtemp(join(tmpdir(), "inspa-swap-diff-"));
  let diff: FileDiff;
  try {
    diff = await buildFileDiff(dir, plan.file, Buffer.from(code), Buffer.from(next));
  } catch {
    diff = { file: plan.file, status: "modified", diff: "", added: 0, removed: 0 };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return { ...plan, diff };
}
