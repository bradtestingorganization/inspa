/**
 * Detach instance (#495): inline one usage of a repo component as plain JSX, so this one usage
 * can diverge from the shared component without touching the others. Figma's "Detach instance",
 * as one deterministic, formatting-aware edit of the call site's file (no agent).
 *
 *   rewriteJsxDetach(code, "src/billing/Page.tsx", { line: 12, column: 9 }, load)
 *     `<StatusPill status="Paid" />`  →  `<span className="pill pill--paid">Paid</span>`
 *
 * - Works for a *simple* function component: one JSX return (an expression body, or a block that
 *   is only `return (…)`), props destructured (`{ title, tone = "neutral" }`) or read as
 *   `props.title`.
 * - The call site's props are substituted: string / number / boolean literals, JSX values
 *   (`action={<Button>…</Button>}`), plain references (`subtitle={subtitle}`, `inv.title`) and
 *   `children`. Expressions that only depend on literals are folded (`{description && <p>…</p>}`
 *   with no description disappears, `` className={`pill--${tone}`} `` becomes `className="pill--paid"`,
 *   `LABEL[status]` reads a module `const` object).
 * - Imports the inlined JSX needs (components, helpers, CSS side-effect imports) are added with
 *   their relative paths rewritten for the call site's file. The component's import is dropped
 *   when nothing else in the file uses it. Other usages are untouched.
 * - Refused, with a plain reason and no code change, when it can't be done safely: hooks, early
 *   returns / logic before the return, spreads (`{...rest}`), props it can't substitute (a call
 *   such as `status={statusOf(inv)}`), module-local helpers it can't import, name clashes. The
 *   message suggests prompting the agent instead.
 */
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import ts = require("typescript");
import { resolveInsideRoot } from "../context.js";
import { buildFileDiff, type FileDiff } from "./diff.js";
import { bareSpecifier, importBinding } from "./insert.js";
import { lineStart, scriptKind } from "./move.js";
import { importRemoval, type Splice, usedElsewhere } from "./swap.js";
import { findJsxElement } from "./text.js";
import { commitSource, readResolved, resolveSource } from "../source-resolve.js";

export type DetachRefusal =
  | "invalid"
  | "not-found"
  | "not-instance"
  | "not-repo"
  | "hooks"
  | "early-return"
  | "logic"
  | "spread"
  | "props"
  | "local"
  | "name-clash";

const AGENT = " Prompt the agent to detach it instead.";

/** Thrown when the instance can't be detached in place; `reason` says why, `message` is for the designer. */
export class DetachError extends Error {
  readonly reason: DetachRefusal;
  constructor(reason: DetachRefusal, message: string, hint = true) {
    super(hint ? message + AGENT : message);
    this.name = "DetachError";
    this.reason = reason;
  }
}

export interface JsxDetachResult {
  code: string;
  /** 1-based line and column where the inlined JSX starts. */
  line: number;
  column: number;
  /** The detached component, e.g. `StatusPill`. */
  tag: string;
  /** Repo-root-relative file the component is defined in. */
  componentFile: string;
  /** Props the call site set that the component never reads (they are gone). */
  dropped: string[];
  /** Import statements added for the inlined JSX. */
  importsAdded: string[];
  /** The component whose import was removed (nothing else in the file uses it), if any. */
  importRemoved?: string;
}

/** Reads a repo-root-relative file, or undefined when it doesn't exist. */
export type LoadSource = (file: string) => string | undefined;

type Prim = string | number | boolean | null | undefined;
const TRUTHY = Symbol("truthy");
type Obj = { obj: Record<string, Val> };
type Val = Prim | typeof TRUTHY | Obj;
const NOPE = Symbol("nope");
type Ev = Val | typeof NOPE;

/** A prop's value as the call site gives it. */
type PropVal =
  | { kind: "lit"; value: Prim }
  /** A JSX value (an element, or children that aren't plain text): truthy, inserted as written. */
  | { kind: "jsx"; text: string; node?: ts.Node; multi?: boolean }
  /** A plain reference at the call site (`subtitle`, `inv.title`): inserted as written, value unknown. */
  | { kind: "ref"; text: string; root: string };

const isObj = (v: Val): v is Obj => typeof v === "object" && v !== null;
const truthy = (v: Val): boolean => (v === TRUTHY || isObj(v) ? true : !!v);

function eolOf(code: string): string {
  return code.includes("\r\n") ? "\r\n" : "\n";
}

function indentUnit(code: string): string {
  if (/^\t/m.test(code)) return "\t";
  let min = 0;
  // (Not counting the ` * ` lines of doc comments.)
  for (const m of code.matchAll(/^( +)[^\s*]/gm)) if (!min || m[1]!.length < min) min = m[1]!.length;
  return " ".repeat(min || 2);
}

const lineIndent = (code: string, pos: number) => /^[ \t]*/.exec(code.slice(lineStart(code, pos)))![0];

function stripParens(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
}

function stripAssertions(e: ts.Expression): ts.Expression {
  for (;;) {
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isTypeAssertionExpression(e) || ts.isNonNullExpression(e))
      e = e.expression;
    else return e;
  }
}

const isJsx = (n: ts.Node): n is ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment =>
  ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n);

/** `inv`, `inv.title`, `a?.b`: a reference with no calls, safe to move into the JSX. */
function refRoot(e: ts.Expression): string | null {
  e = stripParens(e);
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.name)) return refRoot(e.expression);
  return null;
}

/** Statically known literal (`"x"`, `3`, `-1`, `true`, `null`, `undefined`), or NOPE. */
function literalOf(e: ts.Expression): Prim | typeof NOPE {
  e = stripParens(e);
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (ts.isNumericLiteral(e)) return Number(e.text);
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(e.operand)) return -Number(e.operand.text);
  if (e.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (e.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (e.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isIdentifier(e) && e.text === "undefined") return undefined;
  return NOPE;
}

/** A primitive as a JS expression. */
function exprText(v: Prim): string {
  if (v === undefined) return "undefined";
  if (typeof v === "string") return JSON.stringify(v);
  return String(v);
}

/** A string as JSX text: as is when it reads the same, else `{"…"}`. */
function jsxText(s: string): string {
  return s !== "" && s === s.trim() && !/[{}<>&\r\n]/.test(s) ? s : `{${JSON.stringify(s)}}`;
}

type FnLike = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;

/** The component's function in its file: `function X`, `const X = (…) =>`, or the default export. */
function findComponent(sf: ts.SourceFile, name: string, isDefault: boolean): { fn: FnLike; name: string } | null {
  const byName = (n: string): FnLike | null => {
    for (const st of sf.statements) {
      if (ts.isFunctionDeclaration(st) && st.name?.text === n && st.body) return st;
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.name.text === n && d.initializer) {
            const init = stripAssertions(d.initializer);
            if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return init;
            return null;
          }
        }
      }
    }
    return null;
  };
  if (!isDefault) {
    const fn = byName(name);
    return fn ? { fn, name } : null;
  }
  for (const st of sf.statements) {
    const mods = ts.canHaveModifiers(st) ? (ts.getModifiers(st) ?? []) : [];
    const isDef = mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    if (ts.isFunctionDeclaration(st) && isDef && st.body) return { fn: st, name: st.name?.text ?? name };
    if (ts.isExportAssignment(st) && !st.isExportEquals) {
      const e = stripAssertions(st.expression);
      if (ts.isIdentifier(e)) {
        const fn = byName(e.text);
        return fn ? { fn, name: e.text } : null;
      }
      if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return { fn: e, name };
    }
  }
  return null;
}

/** Names declared anywhere under `node` (parameters, variables, functions, catch clauses). */
function declaredNames(node: ts.Node): Set<string> {
  const out = new Set<string>();
  const addName = (n: ts.BindingName): void => {
    if (ts.isIdentifier(n)) out.add(n.text);
    else for (const el of n.elements) if (!ts.isOmittedExpression(el)) addName(el.name);
  };
  const visit = (n: ts.Node): void => {
    if (ts.isParameter(n) || ts.isVariableDeclaration(n) || ts.isBindingElement(n)) addName(n.name);
    else if ((ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isClassDeclaration(n)) && n.name) out.add(n.name.text);
    ts.forEachChild(n, visit);
  };
  visit(node);
  return out;
}

/** Is this identifier read as a value (not a property name, attribute name, tag of an HTML element or a declaration)? */
function isReference(id: ts.Identifier): boolean {
  const p = id.parent;
  if (!p) return true;
  if (ts.isPropertyAccessExpression(p) && p.name === id) return false;
  if (ts.isJsxAttribute(p) && p.name === id) return false;
  if ((ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p)) && p.name === id) return false;
  if ((ts.isParameter(p) || ts.isVariableDeclaration(p) || ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p)) && p.name === id) return false;
  if (ts.isBindingElement(p) && (p.name === id || p.propertyName === id)) return false;
  if ((ts.isJsxOpeningElement(p) || ts.isJsxSelfClosingElement(p) || ts.isJsxClosingElement(p)) && p.tagName === id && /^[a-z]/.test(id.text)) return false;
  if (ts.isQualifiedName(p) || ts.isTypeReferenceNode(p)) return false;
  return true;
}

function hasTypeSyntax(node: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isTypeNode(n) && !(ts.isTypeReferenceNode(n) && n.typeName.getText() === "const")) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

/** Where a top-level name of the component's file comes from. */
type TopLevel =
  | { kind: "import"; name: string; from: string; isDefault: boolean; imported: string; namespace?: boolean; typeOnly: boolean }
  | { kind: "const"; init: ts.Expression; exported: boolean }
  | { kind: "declared"; exported: boolean };

function topLevelOf(sf: ts.SourceFile): Map<string, TopLevel> {
  const out = new Map<string, TopLevel>();
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && st.importClause && ts.isStringLiteral(st.moduleSpecifier)) {
      const from = st.moduleSpecifier.text;
      const c = st.importClause;
      if (c.name) out.set(c.name.text, { kind: "import", name: c.name.text, from, isDefault: true, imported: "default", typeOnly: c.isTypeOnly });
      const nb = c.namedBindings;
      if (nb && ts.isNamespaceImport(nb))
        out.set(nb.name.text, { kind: "import", name: nb.name.text, from, isDefault: false, imported: "*", namespace: true, typeOnly: c.isTypeOnly });
      else if (nb) {
        for (const el of nb.elements) {
          out.set(el.name.text, {
            kind: "import",
            name: el.name.text,
            from,
            isDefault: false,
            imported: (el.propertyName ?? el.name).text,
            typeOnly: c.isTypeOnly || el.isTypeOnly,
          });
        }
      }
      continue;
    }
    const mods = ts.canHaveModifiers(st) ? (ts.getModifiers(st) ?? []) : [];
    const exported = mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (ts.isVariableStatement(st)) {
      const isConst = (st.declarationList.flags & ts.NodeFlags.Const) !== 0;
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) continue;
        out.set(d.name.text, isConst && d.initializer ? { kind: "const", init: d.initializer, exported } : { kind: "declared", exported });
      }
    } else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st) || ts.isEnumDeclaration(st)) && st.name) {
      out.set(st.name.text, { kind: "declared", exported });
    }
  }
  // `export { X }` later in the file.
  for (const st of sf.statements) {
    if (ts.isExportDeclaration(st) && !st.moduleSpecifier && st.exportClause && ts.isNamedExports(st.exportClause)) {
      for (const el of st.exportClause.elements) {
        const local = (el.propertyName ?? el.name).text;
        const t = out.get(local);
        if (t && t.kind !== "import" && el.name.text === local) t.exported = true;
      }
    }
  }
  return out;
}

/** Resolve a relative module specifier from `fromFile` to a repo file that `load` finds. */
function resolveModule(fromFile: string, spec: string, load: LoadSource): { file: string; code: string } | null {
  const base = path.posix.join(path.posix.dirname(fromFile), spec);
  const stem = base.replace(/\.(?:[cm]?[jt]sx?)$/, "");
  const cands = [
    ...(stem !== base ? [`${stem}.tsx`, `${stem}.ts`, `${stem}.jsx`, `${stem}.js`, base] : []),
    `${base}.tsx`,
    `${base}.ts`,
    `${base}.jsx`,
    `${base}.js`,
    `${base}/index.tsx`,
    `${base}/index.ts`,
    `${base}/index.jsx`,
    `${base}/index.js`,
  ];
  for (const f of cands) {
    const code = load(f);
    if (code !== undefined) return { file: f, code };
  }
  return null;
}

/** `spec` as written in `fromFile`, rewritten to be imported from `toFile`. */
function respecify(spec: string, fromFile: string, toFile: string): string {
  if (!spec.startsWith(".")) return spec;
  const abs = path.posix.join(path.posix.dirname(fromFile), spec);
  let rel = path.posix.relative(path.posix.dirname(toFile), abs);
  if (!rel.startsWith(".")) rel = `./${rel}`;
  return rel;
}

/**
 * Inline the component instance at `target` (1-based line/column in `file`, its call site) as
 * plain JSX. `load` reads the component's file (repo-root-relative). Throws {@link DetachError}.
 */
export function rewriteJsxDetach(code: string, file: string, target: { line: number; column: number }, load: LoadSource): JsxDetachResult {
  file = file.replace(/\\/g, "/");
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const el = findJsxElement(sf, target.line, target.column);
  if (!el) {
    throw new DetachError(
      "not-found",
      `No JSX element starts at ${file}:${target.line}:${target.column}; the file may have changed. Reload the app and try again.`,
      false,
    );
  }
  const opening = ts.isJsxElement(el) ? el.openingElement : el;
  const tag = opening.tagName.getText(sf);
  if (!/^[A-Z][A-Za-z0-9_$]*$/.test(tag)) {
    throw new DetachError("not-instance", `<${tag}> isn't a component instance, so there is nothing to detach.`, false);
  }

  // ---- The component's source.
  const binding = importBinding(sf, tag);
  let compFile: string;
  let compCode: string;
  let isDefault = false;
  let compName = tag;
  if (binding?.kind === "import") {
    if (!binding.from.startsWith("."))
      throw new DetachError("not-repo", `<${tag}> comes from the package "${binding.from}", not from this repo, so its code can't be inlined.`, false);
    const imp = topLevelOf(sf).get(tag);
    if (imp?.kind === "import") {
      if (imp.namespace) throw new DetachError("not-repo", `<${tag}> is a namespace import.`);
      isDefault = imp.isDefault;
      compName = imp.imported === "default" ? tag : imp.imported;
    }
    const r = resolveModule(file, binding.from, load);
    if (!r) throw new DetachError("not-repo", `Couldn't find the file "${binding.from}" that <${tag}> comes from.`);
    compFile = r.file;
    compCode = r.code;
  } else if (binding?.kind === "declared") {
    compFile = file;
    compCode = code;
  } else {
    throw new DetachError("not-repo", `<${tag}> isn't imported or declared in ${file}.`);
  }
  const sameFile = compFile === file;
  const csf = sameFile ? sf : ts.createSourceFile(compFile, compCode, ts.ScriptTarget.Latest, true, scriptKind(compFile));
  const found = findComponent(csf, compName, isDefault);
  if (!found) {
    throw new DetachError("logic", `<${tag}> isn't a plain function component in ${compFile} (it may be wrapped in memo/forwardRef or be a class).`);
  }
  const { fn } = found;
  const where = `<${tag}> (${compFile})`;

  // ---- Refusals on the component.
  if (fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) || fn.asteriskToken) {
    throw new DetachError("logic", `${where} is async or a generator.`);
  }
  let hook: string | undefined;
  const findHooks = (n: ts.Node): void => {
    if (hook) return;
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      const nm = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
      if (/^use[A-Z0-9]/.test(nm) || nm === "use") {
        hook = nm;
        return;
      }
    }
    ts.forEachChild(n, findHooks);
  };
  if (fn.body) findHooks(fn.body);
  if (hook) throw new DetachError("hooks", `${where} uses the hook ${hook}(), so its JSX can't be copied without its state.`);

  const rest = fn.parameters[0] && ts.isObjectBindingPattern(fn.parameters[0].name) ? fn.parameters[0].name.elements.find((b) => b.dotDotDotToken) : undefined;
  if (rest)
    throw new DetachError(
      "spread",
      `${where} collects the rest of its props (\`...${rest.name.getText(csf)}\`) and spreads them, so they can't be substituted.`,
    );

  let returned: ts.Expression | undefined;
  const body = fn.body!;
  if (ts.isBlock(body)) {
    const returns: ts.ReturnStatement[] = [];
    const findReturns = (n: ts.Node): void => {
      if (ts.isFunctionLike(n)) return;
      if (ts.isReturnStatement(n)) returns.push(n);
      ts.forEachChild(n, findReturns);
    };
    body.statements.forEach(findReturns);
    if (returns.length > 1) throw new DetachError("early-return", `${where} has more than one return (an early return), so there is no single JSX to inline.`);
    if (body.statements.length !== 1 || !returns[0] || body.statements[0] !== returns[0]) {
      throw new DetachError("logic", `${where} computes values before its return, so its JSX can't be inlined on its own.`);
    }
    returned = returns[0].expression;
  } else {
    returned = body;
  }
  const jsx = returned ? stripParens(returned) : undefined;
  if (!jsx || !isJsx(jsx)) throw new DetachError("logic", `${where} doesn't return plain JSX.`);
  if (hasTypeSyntax(jsx)) throw new DetachError("logic", `${where} uses TypeScript types inside its JSX.`);

  // Props: `{ a, b = 1, c: alias }` or `props`.
  const propOfLocal = new Map<string, string>(); // local name → prop name
  const defaults = new Map<string, ts.Expression>(); // prop name → default
  let propsName: string | undefined;
  if (fn.parameters.length > 1) throw new DetachError("props", `${where} takes more than one parameter.`);
  const param = fn.parameters[0];
  if (param) {
    if (param.dotDotDotToken) throw new DetachError("spread", `${where} collects its props with a rest parameter.`);
    if (ts.isIdentifier(param.name)) propsName = param.name.text;
    else if (ts.isObjectBindingPattern(param.name)) {
      for (const b of param.name.elements) {
        if (b.dotDotDotToken)
          throw new DetachError(
            "spread",
            `${where} collects the rest of its props (\`...${b.name.getText(csf)}\`) and spreads them, so they can't be substituted.`,
          );
        if (!ts.isIdentifier(b.name)) throw new DetachError("props", `${where} destructures its props in nested patterns.`);
        const pn = b.propertyName ? (ts.isIdentifier(b.propertyName) || ts.isStringLiteral(b.propertyName) ? b.propertyName.text : null) : b.name.text;
        if (pn === null) throw new DetachError("props", `${where} has a computed prop name.`);
        propOfLocal.set(b.name.text, pn);
        if (b.initializer) defaults.set(pn, b.initializer);
      }
    } else throw new DetachError("props", `${where} takes its props in an array pattern.`);
  }

  // Spreads in the returned JSX.
  const findSpread = (n: ts.Node): ts.Node | undefined => {
    if (ts.isJsxSpreadAttribute(n) || (ts.isJsxExpression(n) && n.dotDotDotToken)) return n;
    return ts.forEachChild(n, findSpread);
  };
  const spread = findSpread(jsx);
  if (spread) throw new DetachError("spread", `${where} spreads \`${spread.getText(csf)}\` in its JSX, so the result can't be written out prop by prop.`);

  const inner = declaredNames(jsx);
  const top = topLevelOf(csf);

  /** Which prop does this node read, if any (`title` or `props.title`)? */
  const propRead = (n: ts.Node): string | undefined => {
    if (ts.isIdentifier(n) && isReference(n) && !inner.has(n.text)) {
      if (propOfLocal.has(n.text)) return propOfLocal.get(n.text);
    }
    if (propsName && ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === propsName && !inner.has(propsName))
      return n.name.text;
    return undefined;
  };
  const used = new Set<string>();
  const scan = (n: ts.Node): void => {
    const p = propRead(n);
    if (p !== undefined) {
      used.add(p);
      return;
    }
    if (propsName && ts.isIdentifier(n) && n.text === propsName && isReference(n) && !inner.has(n.text)) {
      throw new DetachError("props", `${where} passes \`${propsName}\` on as a whole.`);
    }
    ts.forEachChild(n, scan);
  };
  scan(jsx);
  for (const [local, pn] of propOfLocal) if (inner.has(local)) throw new DetachError("props", `${where} reuses the prop name \`${pn}\` inside its JSX.`);

  // ---- The call site's props.
  const given = new Map<string, PropVal>();
  const givenText = new Map<string, string>(); // as written, for messages
  let keyAttr: string | undefined;
  for (const a of opening.attributes.properties) {
    if (ts.isJsxSpreadAttribute(a)) throw new DetachError("spread", `This <${tag}> spreads \`${a.getText(sf)}\` into its props, so they can't be substituted.`);
    const name = a.name.getText(sf);
    if (name === "key") {
      keyAttr = a.getText(sf);
      continue;
    }
    if (name === "ref") throw new DetachError("props", `This <${tag}> passes a \`ref\`.`);
    const init = a.initializer;
    let v: PropVal | null = null;
    if (!init) v = { kind: "lit", value: true };
    else if (ts.isStringLiteral(init)) v = { kind: "lit", value: init.text };
    else if (ts.isJsxExpression(init) && init.expression) {
      const e = init.expression;
      const lit = literalOf(e);
      const inner = stripParens(e);
      if (lit !== NOPE) v = { kind: "lit", value: lit };
      else if (ts.isJsxFragment(inner)) {
        // A fragment's children are inserted as children (no `<>` inside an element).
        const kids = inner.children.filter((k) => !(ts.isJsxText(k) && k.containsOnlyTriviaWhiteSpaces));
        const one = kids.length === 1 && isJsx(kids[0]!);
        v = { kind: "jsx", text: code.slice(inner.openingFragment.end, inner.closingFragment.getStart(sf)), multi: !one };
      } else if (isJsx(inner)) v = { kind: "jsx", text: inner.getText(sf), node: inner };
      else {
        const root = refRoot(e);
        if (root) v = { kind: "ref", text: stripParens(e).getText(sf), root };
      }
      givenText.set(name, e.getText(sf));
    } else if (init && isJsx(init)) v = { kind: "jsx", text: init.getText(sf), node: init };
    if (v) given.set(name, v);
    else if (used.has(name)) {
      throw new DetachError(
        "props",
        `This <${tag}>'s \`${name}\` is \`${givenText.get(name) ?? init?.getText(sf)}\`, which can't be substituted safely (only literals, JSX and plain references can).`,
      );
    }
  }
  if (ts.isJsxElement(el)) {
    const kids = el.children.filter((k) => !(ts.isJsxText(k) && k.containsOnlyTriviaWhiteSpaces));
    if (kids.length) {
      if (given.has("children")) throw new DetachError("props", `This <${tag}> sets \`children\` twice.`);
      const raw = code.slice(el.openingElement.end, el.closingElement.getStart(sf));
      const onlyText = kids.every((k) => ts.isJsxText(k));
      if (onlyText && !/[\r\n]/.test(raw)) given.set("children", { kind: "lit", value: raw });
      else if (onlyText && kids.length === 1) given.set("children", { kind: "lit", value: raw.trim().replace(/\s*\r?\n\s*/g, " ") });
      else {
        const one = kids.length === 1 && isJsx(kids[0]!);
        given.set("children", { kind: "jsx", text: raw, multi: !one });
      }
    }
  }
  for (const [name, v] of given) {
    if (v.kind === "ref" && inner.has(v.root) && used.has(name)) {
      throw new DetachError("name-clash", `This <${tag}>'s \`${name}\` reads \`${v.root}\`, a name ${where} uses for something else inside its JSX.`);
    }
  }
  if (keyAttr && ts.isJsxFragment(jsx)) throw new DetachError("props", `This <${tag}> has a \`key\` but ${where} returns a fragment.`);

  // Defaults, then the value of every used prop.
  const values = new Map<string, PropVal>();
  for (const pn of used) {
    const g = given.get(pn);
    if (g && !(g.kind === "lit" && g.value === undefined)) values.set(pn, g);
    else if (defaults.has(pn)) {
      const lit = literalOf(defaults.get(pn)!);
      if (lit === NOPE) throw new DetachError("props", `${where}'s default for \`${pn}\` isn't a literal.`);
      values.set(pn, { kind: "lit", value: lit });
    } else values.set(pn, { kind: "lit", value: undefined });
  }
  const dropped = [...given.keys()].filter((k) => !used.has(k));

  // ---- Evaluation of expressions that only depend on literals.
  const evalConst = new Map<string, Ev>();
  const ev = (n: ts.Expression, compScope = true): Ev => {
    n = stripAssertions(n);
    const lit = literalOf(n);
    if (lit !== NOPE) return lit;
    const p = compScope ? propRead(n) : undefined;
    if (p !== undefined) {
      const v = values.get(p)!;
      return v.kind === "lit" ? v.value : v.kind === "jsx" ? TRUTHY : NOPE;
    }
    if (ts.isIdentifier(n)) {
      if (inner.has(n.text)) return NOPE;
      const t = top.get(n.text);
      if (t?.kind !== "const") return NOPE;
      if (evalConst.has(n.text)) return evalConst.get(n.text)!;
      evalConst.set(n.text, NOPE); // no cycles
      const r = ev(t.init, false);
      evalConst.set(n.text, r);
      return r;
    }
    if (ts.isObjectLiteralExpression(n)) {
      const obj: Record<string, Val> = {};
      for (const pr of n.properties) {
        if (!ts.isPropertyAssignment(pr)) return NOPE;
        const k = ts.isIdentifier(pr.name) || ts.isStringLiteral(pr.name) || ts.isNumericLiteral(pr.name) ? pr.name.text : null;
        if (k === null) return NOPE;
        const v = ev(pr.initializer, compScope);
        if (v === NOPE) return NOPE;
        obj[k] = v;
      }
      return { obj };
    }
    if (ts.isElementAccessExpression(n)) {
      const o = ev(n.expression, compScope);
      const k = ev(n.argumentExpression, compScope);
      if (o === NOPE || k === NOPE || !isObj(o) || (typeof k !== "string" && typeof k !== "number")) return NOPE;
      return Object.prototype.hasOwnProperty.call(o.obj, String(k)) ? o.obj[String(k)]! : undefined;
    }
    if (ts.isPropertyAccessExpression(n)) {
      const o = ev(n.expression, compScope);
      if (o === NOPE) return NOPE;
      if (isObj(o)) return Object.prototype.hasOwnProperty.call(o.obj, n.name.text) ? o.obj[n.name.text]! : undefined;
      if (typeof o === "string" && n.name.text === "length") return o.length;
      return NOPE;
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.arguments.length === 0) {
      const o = ev(n.expression.expression, compScope);
      const m = n.expression.name.text;
      if (typeof o === "string" && (m === "toLowerCase" || m === "toUpperCase" || m === "trim")) return o[m]();
      return NOPE;
    }
    if (ts.isTemplateExpression(n)) {
      let s = n.head.text;
      for (const span of n.templateSpans) {
        const v = ev(span.expression, compScope);
        if (v === NOPE || v === TRUTHY || isObj(v)) return NOPE;
        s += String(v) + span.literal.text;
      }
      return s;
    }
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) {
      const v = ev(n.operand, compScope);
      return v === NOPE ? NOPE : !truthy(v);
    }
    if (ts.isConditionalExpression(n)) {
      const c = ev(n.condition, compScope);
      if (c === NOPE) return NOPE;
      return ev(truthy(c) ? n.whenTrue : n.whenFalse, compScope);
    }
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.kind;
      const l = ev(n.left, compScope);
      if (l === NOPE) return NOPE;
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) return truthy(l) ? ev(n.right, compScope) : l;
      if (op === ts.SyntaxKind.BarBarToken) return truthy(l) ? l : ev(n.right, compScope);
      if (op === ts.SyntaxKind.QuestionQuestionToken) return l === null || l === undefined ? ev(n.right, compScope) : l;
      const r = ev(n.right, compScope);
      if (r === NOPE || l === TRUTHY || r === TRUTHY || isObj(l) || isObj(r)) return NOPE;
      switch (op) {
        case ts.SyntaxKind.EqualsEqualsEqualsToken:
          return l === r;
        case ts.SyntaxKind.ExclamationEqualsEqualsToken:
          return l !== r;
        case ts.SyntaxKind.EqualsEqualsToken:
          return l == r;
        case ts.SyntaxKind.ExclamationEqualsToken:
          return l != r;
        case ts.SyntaxKind.PlusToken:
          return typeof l === "string" || typeof r === "string" ? String(l) + String(r) : typeof l === "number" && typeof r === "number" ? l + r : NOPE;
        default:
          return NOPE;
      }
    }
    return NOPE;
  };
  const prim = (v: Ev): v is Prim => v !== NOPE && v !== TRUTHY && !(typeof v === "object" && v !== null);

  // ---- Imports the inlined JSX needs.
  const needed = new Map<string, TopLevel & { kind: "import" }>();
  const needLocal: string[] = [];
  const needIdent = (name: string): void => {
    if (sameFile || inner.has(name)) return;
    const t = top.get(name);
    if (!t) return; // a global
    if (t.kind === "import") {
      if (t.typeOnly) throw new DetachError("logic", `${where} uses the type-only import \`${name}\` as a value.`);
      if (t.namespace) throw new DetachError("local", `${where} uses \`${name}\`, a namespace import.`);
      if (t.imported !== "default" && t.imported !== name) throw new DetachError("local", `${where} imports \`${t.imported}\` as \`${name}\`.`);
      needed.set(name, t);
    } else if (t.exported) {
      needLocal.push(name);
    } else {
      const refs = [...values].filter(([, v]) => v.kind === "ref").map(([k, v]) => `\`${k}={${(v as { text: string }).text}}\``);
      const why = refs.length ? ` This instance sets ${refs.join(", ")}, not a literal, so it can't be worked out ahead of time.` : "";
      throw new DetachError("local", `${where} uses \`${name}\`, which is local to ${compFile} (not exported), so the inlined JSX couldn't reach it.${why}`);
    }
  };

  // ---- Write the component's JSX out with the props substituted.
  const compIndent = lineIndent(compCode, jsx.getStart(csf));
  const siteIndent = lineIndent(code, el.getStart(sf));
  const unit = indentUnit(code);
  const eol = eolOf(code);
  const reindent = (s: string): string =>
    s.replace(/\n([ \t]*)/g, (_m, ind: string) => "\n" + (ind.startsWith(compIndent) ? siteIndent + ind.slice(compIndent.length) : ind));
  const seg = (from: number, to: number): string => reindent(compCode.slice(from, to));
  /** The indentation a component line at `pos` gets at the call site. */
  const indentAt = (pos: number): string => {
    const ind = lineIndent(compCode, pos);
    return ind.startsWith(compIndent) ? siteIndent + ind.slice(compIndent.length) : ind;
  };

  /** A prop's value written in expression position. */
  const valueExpr = (v: PropVal): string => {
    if (v.kind === "lit") return exprText(v.value);
    if (v.kind === "ref") return v.text;
    const t = v.text.trim();
    return v.multi ? `<>${t}</>` : t;
  };
  /** A prop's JSX value written as a child, at the indentation of the `{…}` it replaces. */
  const valueChild = (v: PropVal & { kind: "jsx" }, pos: number): string => {
    const t = v.text.trim();
    if (!/\n/.test(v.multi ? v.text : t)) return t;
    const ind = indentAt(pos);
    const lines = t.split(/\r?\n/);
    if (!v.multi) {
      // One element: its later lines keep their depth relative to its closing line.
      const base = /^[ \t]*/.exec(lines[lines.length - 1]!)![0];
      return lines.map((l, i) => (i === 0 ? l : !l.trim() ? "" : ind + (l.startsWith(base) ? l.slice(base.length) : l.trimStart()))).join(eol);
    }
    // Several children: each on its own line, one level in.
    const rest = lines.slice(1).filter((l) => l.trim());
    const min = rest.length ? Math.min(...rest.map((l) => /^[ \t]*/.exec(l)![0].length)) : 0;
    const body = lines.map((l, i) => (!l.trim() ? "" : ind + unit + (i === 0 ? l : l.slice(min)))).filter(Boolean);
    return eol + body.join(eol) + eol + ind;
  };

  const rewrite = (n: ts.Node): string => {
    // A prop read.
    const p = ts.isIdentifier(n) || ts.isPropertyAccessExpression(n) ? propRead(n) : undefined;
    if (p !== undefined) {
      const v = values.get(p)!;
      const text = valueExpr(v);
      if (ts.isShorthandPropertyAssignment(n.parent) && n.parent.name === n) return `${n.getText(csf)}: ${text}`;
      if (v.kind === "jsx" && /\n/.test(text)) return `(${text})`;
      return text;
    }
    if (ts.isIdentifier(n) && isReference(n)) {
      needIdent(n.text);
      return n.text;
    }
    if (ts.isJsxExpression(n) && n.expression && (ts.isJsxElement(n.parent) || ts.isJsxFragment(n.parent))) {
      return child(n.expression, n.getStart(csf), n);
    }
    if (ts.isJsxAttributes(n)) {
      let out = "";
      let pos = n.pos;
      for (const a of n.properties) {
        const lead = compCode.slice(pos, a.getStart(csf));
        const t = attr(a as ts.JsxAttribute);
        if (t !== null) out += seg(pos, a.getStart(csf)) + t;
        else if (!/\S/.test(lead)) {
          /* dropped with the whitespace before it */
        } else out += seg(pos, a.getStart(csf));
        pos = a.end;
      }
      return out + seg(pos, n.end);
    }
    return generic(n);
  };
  const generic = (n: ts.Node): string => {
    let out = "";
    let pos = n.getStart(csf);
    ts.forEachChild(n, (c) => {
      const s = ts.isJsxAttributes(c) ? c.pos : c.getStart(csf);
      if (s < pos) return;
      out += seg(pos, s) + rewrite(c);
      pos = c.end;
    });
    return out + seg(pos, n.end);
  };
  /** An attribute with its value folded; null drops it (the value is undefined / null). */
  const attr = (a: ts.JsxAttribute): string | null => {
    const init = a.initializer;
    if (!init || !ts.isJsxExpression(init) || !init.expression) return rewrite(a);
    const name = a.name.getText(csf);
    const v = ev(init.expression);
    if (prim(v)) {
      if (v === undefined || v === null) return null;
      if (typeof v === "string" && !/["\r\n]/.test(v)) return `${name}="${v}"`;
      return `${name}={${exprText(v)}}`;
    }
    return `${name}={${rewrite(init.expression)}}`;
  };
  /** `{expr}` as a JSX child: folded to text, an element, nothing, or kept as `{…}`. */
  const child = (e: ts.Expression, pos: number, wrapper?: ts.JsxExpression): string => {
    e = stripParens(e);
    if (isJsx(e)) return rewrite(e);
    const p = propRead(e);
    if (p !== undefined) {
      const v = values.get(p)!;
      if (v.kind === "jsx") return valueChild(v, pos);
      if (v.kind === "lit") return v.value === undefined || v.value === null || typeof v.value === "boolean" ? "" : jsxText(String(v.value));
      return `{${v.text}}`;
    }
    const v = ev(e);
    if (prim(v)) return v === undefined || v === null || typeof v === "boolean" ? "" : jsxText(String(v));
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      const l = ev(e.left);
      if (l !== NOPE) {
        if (op === ts.SyntaxKind.AmpersandAmpersandToken) return truthy(l) ? child(e.right, pos) : child(e.left, pos);
        if (op === ts.SyntaxKind.BarBarToken) return truthy(l) ? child(e.left, pos) : child(e.right, pos);
        if (op === ts.SyntaxKind.QuestionQuestionToken) return l === null || l === undefined ? child(e.right, pos) : child(e.left, pos);
      }
    }
    if (ts.isConditionalExpression(e)) {
      const c = ev(e.condition);
      if (c !== NOPE) return child(truthy(c) ? e.whenTrue : e.whenFalse, pos);
    }
    return wrapper ? generic(wrapper) : `{${rewrite(e)}}`;
  };

  let inlined = rewrite(jsx);
  // Children folded away leave whitespace-only lines behind.
  inlined = inlined.replace(/\n[ \t]*(?=\r?\n)/g, "");
  if (keyAttr) {
    const tn = ts.isJsxElement(jsx) ? jsx.openingElement.tagName : (jsx as ts.JsxSelfClosingElement).tagName;
    const at = tn.end - jsx.getStart(csf);
    // The tag name is written as is, so the offset into the rewritten text is the same.
    inlined = inlined.slice(0, at) + " " + keyAttr + inlined.slice(at);
  }

  // ---- Imports for the call site's file.
  const imports = sf.statements.filter(ts.isImportDeclaration);
  const q = imports[0] ? (code[imports[0].moduleSpecifier.getStart(sf)] ?? '"') : '"';
  const lastImp = imports[imports.length - 1];
  const semi = lastImp ? code.slice(lastImp.getStart(sf), lastImp.end).trimEnd().endsWith(";") : true;
  const stmts: string[] = [];
  const siteDecls = declaredNames(sf);
  const sameModule = (a: string, b: string) => bareSpecifier(a) === bareSpecifier(b);
  const wantImport = (name: string, spec: string, dflt: boolean): void => {
    const has = importBinding(sf, name);
    if (has?.kind === "import") {
      if (sameModule(has.from, spec)) return;
      throw new DetachError("name-clash", `${file} already imports a different \`${name}\` (from "${has.from}") than ${where} uses.`);
    }
    if (has?.kind === "declared" || siteDecls.has(name))
      throw new DetachError("name-clash", `${file} already has its own \`${name}\`, which isn't the one ${where} uses.`);
    stmts.push(`import ${dflt ? name : `{ ${name} }`} from ${q}${spec}${q}${semi ? ";" : ""}`);
  };
  if (!sameFile) {
    for (const t of needed.values()) wantImport(t.name, respecify(t.from, compFile, file), t.isDefault);
    // Exported helpers of the component's own file come from where the component did.
    if (binding?.kind === "import") for (const name of needLocal) wantImport(name, binding.from, false);
    // The component's side-effect imports (its CSS), unless the file already has them.
    for (const st of csf.statements) {
      if (!ts.isImportDeclaration(st) || st.importClause || !ts.isStringLiteral(st.moduleSpecifier)) continue;
      const spec = respecify(st.moduleSpecifier.text, compFile, file);
      const have = imports.some((i) => !i.importClause && ts.isStringLiteral(i.moduleSpecifier) && i.moduleSpecifier.text === spec);
      if (!have) stmts.push(`import ${q}${spec}${q}${semi ? ";" : ""}`);
    }
  }

  // ---- Splices.
  const start = el.getStart(sf);
  const splices: Splice[] = [{ from: start, to: el.end, text: inlined }];
  let importRemoved: string | undefined;
  let addText = stmts.map((s) => eol + s).join("");
  const skip = new Set<ts.Node>([el]);
  if (binding?.kind === "import" && !usedElsewhere(sf, tag, skip) && !needed.has(tag)) {
    const rmv = importRemoval(code, sf, tag);
    if (rmv) {
      importRemoved = tag;
      if (addText && rmv.whole) {
        splices.push({ from: rmv.whole.getStart(sf), to: rmv.whole.end, text: addText.slice(eol.length) });
        addText = "";
      } else splices.push(rmv.splice);
    }
  }
  if (addText) {
    if (lastImp) splices.push({ from: lastImp.end, to: lastImp.end, text: addText });
    else splices.push({ from: 0, to: 0, text: addText.slice(eol.length) + eol });
  }
  splices.sort((a, b) => b.from - a.from || b.to - a.to);
  let next = code;
  let at = start;
  for (const s of splices) {
    next = next.slice(0, s.from) + s.text + next.slice(s.to);
    if (s.to <= start && s.from !== start) at += s.text.length - (s.to - s.from);
  }
  const before = next.slice(0, at);
  return {
    code: next,
    line: before.split("\n").length,
    column: at - (before.lastIndexOf("\n") + 1) + 1,
    tag,
    componentFile: compFile,
    dropped,
    importsAdded: stmts,
    ...(importRemoved ? { importRemoved } : {}),
  };
}

/** The History / handoff line: `Detach <StatusPill>`. */
export function detachStepPrompt(tag: string): string {
  return `Detach <${tag}>`;
}

export interface DetachEditResult {
  /** Repo-root-relative file that changed. */
  file: string;
  /** Where the inlined JSX starts (`file:line:col`), to select after the reload. */
  src: string;
  tag: string;
  componentFile: string;
  dropped: string[];
  importsAdded: string[];
  importRemoved?: string;
  diff: FileDiff;
}

/** Detach the instance at `src` (its `file:line:col` call site) on disk, as one edit of its file. */
export async function detachInstance(root: string, opts: { src: string }): Promise<DetachEditResult> {
  let loc;
  try {
    loc = resolveSource(root, opts.src);
  } catch (e) {
    throw new DetachError("invalid", (e as Error).message, false);
  }
  const file = loc.file;
  const code = await readResolved(loc).catch(() => {
    throw new DetachError("not-found", `${file} doesn't exist.`, false);
  });
  const load: LoadSource = (f) => {
    try {
      return readFileSync(resolveInsideRoot(root, f), "utf8");
    } catch {
      return undefined;
    }
  };
  const r = rewriteJsxDetach(code, file, { line: loc.line, column: loc.column ?? 1 }, load);
  commitSource(loc, r.code);
  const dir = await mkdtemp(join(tmpdir(), "inspa-detach-diff-"));
  let diff: FileDiff;
  try {
    diff = await buildFileDiff(dir, file, Buffer.from(code), Buffer.from(r.code));
  } catch {
    diff = { file, status: "modified", diff: "", added: 0, removed: 0 };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return {
    file,
    src: `${file}:${r.line}:${r.column}`,
    tag: r.tag,
    componentFile: r.componentFile,
    dropped: r.dropped,
    importsAdded: r.importsAdded,
    ...(r.importRemoved ? { importRemoved: r.importRemoved } : {}),
    diff,
  };
}
