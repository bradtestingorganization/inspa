/**
 * Text tracer (#337): find the source literal a rendered string comes from, wherever it lives.
 *
 * Inline text editing (#236) only handled literal JSX text. Designers don't know or care where a
 * string lives, so when the selected element's only child is an expression (`{title}`,
 * `{STATUS_LABEL[status]}`, `{inv.customer}`), the tracer follows it statically:
 *
 *   - a prop: `{title}` in `PageHeader` → every `<PageHeader title=…>` call site; a string
 *     attribute is a hit, an expression attribute is traced on from the call site's file;
 *   - a constant or a label map: `const X = "…"`, `MAP[key]`, `MAP.key`, also through imports;
 *   - seed / fixture data: `inv.customer` where `inv` can't be resolved (a `.map` callback
 *     parameter) → every `customer: "<the rendered text>"` property in the project;
 *   - a translation (#1005): `t("invoices.title")`, `i18n.t(…)`, `$t(…)`, `formatMessage({ id })`
 *     with a literal key → that key's string in the project's locale files
 *     (`src/locales/en.json`, `public/locales/en/common.json`, `messages/en.json`; nested or
 *     dotted keys, an i18next `ns:key` prefix). Only the locale whose value is the rendered text
 *     is a hit, which picks the current locale; the same value in two files is `ambiguous`.
 *
 * A literal is only ever a hit when its value **is** the rendered string (exact match after
 * whitespace normalization), so the tracer never proposes editing a literal that isn't what the
 * designer saw. Each hit has a rank (the number of hops it took; a property-name search counts
 * extra); the best rank must be unique, otherwise the result is `ambiguous` and the UI falls back
 * to the agent. Nothing found is `untraced` (computed text, i18n, API data): agent too.
 *
 * Pure and synchronous over a {@link TextProject}, so it is unit tested on in-memory files.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import ts = require("typescript");
import { decodeJsxEntities, findJsxElement, normalizeText } from "./text.js";

/** Where the literal sits, for the editor chip. */
export type TextSourceKind = "jsx-text" | "prop" | "constant" | "data" | "locale";

/** One literal that renders as the designer's text. */
export interface TextSource {
  kind: TextSourceKind;
  /** Repo-root-relative file (forward slashes). */
  file: string;
  /** 1-based line and column of the literal. */
  line: number;
  column: number;
  /** `file:line:col` of the literal; the edit checks it is still the one traced. */
  at: string;
  /** The literal's value as it renders. */
  text: string;
  /** How it was reached, for the chip: `<PageHeader title>`, `STATUS_LABEL`, `customer`, a locale key `invoices.title`. */
  via?: string;
}

export type TextTrace =
  | { found: true; source: TextSource }
  | {
      found: false;
      /** `untraced`: no literal found; `ambiguous`: several equally likely literals. */
      reason: "untraced" | "ambiguous";
      /** The expression the text comes from, e.g. `invoice.number`. */
      expr: string;
      candidates: TextSource[];
      message: string;
    };

/** The files the tracer may read: repo-root-relative paths with forward slashes. */
export interface TextProject {
  files(): readonly string[];
  read(file: string): string | undefined;
  /** Locale JSON files (#1005), kept apart from `files()` so prop and data searches never parse them. */
  localeFiles?(): readonly string[];
}

/** A locale file in a common layout: `<dir>/<lang>.json` or `<dir>/<lang>/<ns>.json` under a locale directory. */
const LOCALE_FILE_RE = /(^|\/)(locales?|messages|i18n|lang|langs|translations)\/([^/]+\/)?[^/]+\.json$/i;
const MAX_LOCALE_FILES = 200;

const EXTENSIONS = [".ts", ".tsx", ".js", ".jsx"];
const SOURCE_RE = /\.(tsx?|jsx?|mjs|cjs)$/i;
const SKIP_FILE_RE = /(\.d\.ts|\.(test|spec|stories)\.[cm]?[jt]sx?)$/i;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", "e2e", "__tests__", "test", "tests"]);
const MAX_FILES = 3000;
const MAX_BYTES = 1_000_000;

/** The app's source files under `root` (no tests, no dependencies, no build output). */
export function diskProject(root: string): TextProject {
  let list: string[] | undefined;
  const cache = new Map<string, string | undefined>();
  const walk = (rel: string, out: string[]) => {
    if (out.length >= MAX_FILES) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(child, out);
      } else if (e.isFile() && SOURCE_RE.test(e.name) && !SKIP_FILE_RE.test(e.name)) {
        out.push(child);
      }
    }
  };
  let locales: string[] | undefined;
  const walkLocales = (rel: string, depth: number, out: string[]) => {
    if (out.length >= MAX_LOCALE_FILES || depth > 6) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walkLocales(child, depth + 1, out);
      } else if (e.isFile() && LOCALE_FILE_RE.test(child)) {
        out.push(child);
      }
    }
  };
  return {
    localeFiles() {
      if (!locales) {
        locales = [];
        walkLocales("", 0, locales);
      }
      return locales;
    },
    files() {
      if (!list) {
        list = [];
        walk("", list);
      }
      return list;
    },
    read(file) {
      if (cache.has(file)) return cache.get(file);
      let code: string | undefined;
      try {
        if (!file.includes("..") && statSync(join(root, file)).size <= MAX_BYTES) code = readFileSync(join(root, file), "utf8");
      } catch {
        code = undefined;
      }
      cache.set(file, code);
      return code;
    },
  };
}

/** An in-memory project, for tests. */
export function memoryProject(files: Record<string, string>): TextProject {
  return {
    files: () => Object.keys(files).filter((f) => !f.endsWith(".json")),
    read: (f) => files[f],
    localeFiles: () => Object.keys(files).filter((f) => LOCALE_FILE_RE.test(f)),
  };
}

type Lit = ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | ts.JsxText;

/** @internal A hit with its node, so the edit can rewrite it. */
export interface TextHit {
  source: TextSource;
  sf: ts.SourceFile;
  node: Lit;
  rank: number;
}

const DATA_DIR_RE = /(^|\/)(data|fixtures?|mocks?|seeds?)\//i;
/** A property-name search is a guess about shape, so it ranks behind anything resolved. */
const SEARCH_RANK = 10;
const MAX_DEPTH = 8;

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

/**
 * @internal The tracer. With `text`, it records only literals whose value is that text (one
 * element's trace); with `null` it records every literal it reaches (find and replace, #402).
 */
export class TextTracer {
  readonly hits: TextHit[] = [];
  private readonly parsed = new Map<string, ts.SourceFile | null>();
  private readonly seen = new Set<string>();
  private readonly sfFile = new Map<ts.SourceFile, string>();
  /** Collect mode only: prop / property searches already done (every literal is kept, so once is enough). */
  private readonly searched = new Set<string>();

  constructor(
    private readonly project: TextProject,
    private readonly text: string | null,
    /** Where the traced element's own component is used (`<PageHeader title="…">`), when the page knows. */
    private callSite?: { file: string; line: number; column?: number },
  ) {}

  /** Collect mode: skip a search done before. */
  private once(key: string): boolean {
    if (this.text !== null) return true;
    if (this.searched.has(key)) return false;
    this.searched.add(key);
    return true;
  }

  parse(file: string): ts.SourceFile | undefined {
    if (this.parsed.has(file)) return this.parsed.get(file) ?? undefined;
    const code = this.project.read(file);
    const kind = /\.json$/i.test(file) ? ts.ScriptKind.JSON : scriptKind(file);
    const sf = code === undefined ? null : ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, kind);
    this.parsed.set(file, sf);
    if (sf) this.sfFile.set(sf, file);
    return sf ?? undefined;
  }

  fileOf(sf: ts.SourceFile): string {
    return this.sfFile.get(sf) ?? sf.fileName;
  }

  /** Record `node` if its value is exactly the rendered text. */
  literal(sf: ts.SourceFile, node: Lit, rank: number, via?: string, kind?: TextSourceKind): void {
    const value = literalText(sf, node);
    if (value === undefined || (this.text !== null && normalizeText(value) !== this.text)) return;
    const file = this.fileOf(sf);
    const start = node.getStart(sf);
    const lc = sf.getLineAndCharacterOfPosition(start);
    const at = `${file}:${lc.line + 1}:${lc.character + 1}`;
    const existing = this.hits.find((h) => h.source.at === at);
    if (existing) {
      if (rank < existing.rank) existing.rank = rank;
      return;
    }
    const k: TextSourceKind =
      kind ?? (ts.isJsxText(node) ? "jsx-text" : ts.isJsxAttribute(node.parent) ? "prop" : DATA_DIR_RE.test(file) ? "data" : "constant");
    this.hits.push({
      source: { kind: k, file, line: lc.line + 1, column: lc.character + 1, at, text: normalizeText(value), ...(via ? { via } : {}) },
      sf,
      node,
      rank,
    });
  }

  /** Follow an expression to the literals it can evaluate to. */
  expr(sf: ts.SourceFile, e: ts.Expression, rank: number, depth: number, via?: string): void {
    if (depth > MAX_DEPTH) return;
    const key = `${this.fileOf(sf)}:${e.pos}:${e.end}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    e = unwrap(e);
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return this.literal(sf, e, rank, via);
    if (ts.isConditionalExpression(e)) {
      this.expr(sf, e.whenTrue, rank, depth + 1, via);
      this.expr(sf, e.whenFalse, rank, depth + 1, via);
      return;
    }
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) this.expr(sf, e.left, rank, depth + 1, via);
      if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.AmpersandAmpersandToken) {
        this.expr(sf, e.right, rank, depth + 1, via);
      }
      return;
    }
    if (ts.isIdentifier(e)) return this.identifier(sf, e, rank, depth, via);
    if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) return this.member(sf, e, rank, depth, via);
    // A translation with a literal key: its string in the locale files. One element's trace only,
    // so find and replace (#402) keeps to source literals.
    if (ts.isCallExpression(e) && this.text !== null) {
      const key = translationKey(e);
      if (key !== undefined) this.locale(key, rank);
    }
  }

  /** The string `key` names in each locale file (#1005); `ns:key` looks only in `<ns>.json`. */
  private locale(key: string, rank: number): void {
    const files = this.project.localeFiles?.() ?? [];
    const colon = key.indexOf(":");
    const ns = colon > 0 ? key.slice(0, colon) : undefined;
    for (const file of files) {
      const base = posix.basename(file, ".json");
      const lookup = ns !== undefined && base === ns ? key.slice(colon + 1) : key;
      const sf = this.parse(file);
      const top = sf?.statements[0];
      if (!sf || !top || !ts.isExpressionStatement(top) || !ts.isObjectLiteralExpression(top.expression)) continue;
      for (const node of jsonKey(top.expression, lookup)) this.literal(sf, node, rank + 1, key, "locale");
    }
  }

  private identifier(sf: ts.SourceFile, id: ts.Identifier, rank: number, depth: number, via?: string): void {
    const b = findBinding(sf, id, id.text);
    if (!b) return;
    if (b.kind === "var") {
      if (b.decl.initializer) this.expr(sf, b.decl.initializer, rank + 1, depth + 1, via ?? id.text);
      return;
    }
    if (b.kind === "import") {
      const target = this.resolveImport(sf, b.module, b.name);
      if (target) this.expr(target.sf, target.expr, rank + 1, depth + 1, via ?? id.text);
      return;
    }
    if (b.kind === "param" && b.prop) this.prop(sf, b.fn, b.prop, rank, depth);
  }

  private member(sf: ts.SourceFile, e: ts.PropertyAccessExpression | ts.ElementAccessExpression, rank: number, depth: number, via?: string): void {
    const name = ts.isPropertyAccessExpression(e) ? e.name.text : keyOf(e.argumentExpression);
    const obj = this.object(sf, e.expression, depth + 1);
    if (obj && ts.isObjectLiteralExpression(obj.node)) {
      const label = via ?? e.expression.getText(sf);
      for (const p of obj.node.properties) {
        if (!ts.isPropertyAssignment(p)) continue;
        if (name !== undefined && propName(p.name) !== name) continue;
        this.expr(obj.sf, p.initializer, rank + 1, depth + 1, label);
      }
      return;
    }
    if (obj && ts.isArrayLiteralExpression(obj.node) && !ts.isPropertyAccessExpression(e)) {
      for (const el of obj.node.elements) this.expr(obj.sf, el, rank + 1, depth + 1, via ?? e.expression.getText(sf));
      return;
    }
    // `props.title` in a component.
    const base = unwrap(e.expression);
    if (name !== undefined && ts.isIdentifier(base)) {
      const b = findBinding(sf, base, base.text);
      if (b?.kind === "param" && b.whole && componentName(b.fn)) return this.prop(sf, b.fn, name, rank, depth);
    }
    // Seed data: `inv.customer` → every `customer: "<text>"` in the project.
    if (name !== undefined && ts.isPropertyAccessExpression(e)) this.searchProperty(name, rank + SEARCH_RANK);
  }

  /** Resolve an expression to an object or array literal, through consts, imports and members. */
  object(sf: ts.SourceFile, e: ts.Expression, depth: number): { sf: ts.SourceFile; node: ts.Expression } | undefined {
    if (depth > MAX_DEPTH) return undefined;
    e = unwrap(e);
    if (ts.isObjectLiteralExpression(e) || ts.isArrayLiteralExpression(e)) return { sf, node: e };
    if (ts.isIdentifier(e)) {
      const b = findBinding(sf, e, e.text);
      if (b?.kind === "var" && b.decl.initializer) return this.object(sf, b.decl.initializer, depth + 1);
      if (b?.kind === "import") {
        const t = this.resolveImport(sf, b.module, b.name);
        return t ? this.object(t.sf, t.expr, depth + 1) : undefined;
      }
      return undefined;
    }
    if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) {
      const name = ts.isPropertyAccessExpression(e) ? e.name.text : keyOf(e.argumentExpression);
      if (name === undefined) return undefined;
      const parent = this.object(sf, e.expression, depth + 1);
      if (!parent || !ts.isObjectLiteralExpression(parent.node)) return undefined;
      const p = parent.node.properties.find((q): q is ts.PropertyAssignment => ts.isPropertyAssignment(q) && propName(q.name) === name);
      return p ? this.object(parent.sf, p.initializer, depth + 1) : undefined;
    }
    return undefined;
  }

  /** A prop of component `fn`: its value at every call site. */
  private prop(sf: ts.SourceFile, fn: ts.SignatureDeclaration, prop: string, rank: number, depth: number): void {
    const name = componentName(fn);
    if (!name) return;
    const home = this.fileOf(sf);
    if (!this.once(`prop:${home}:${fn.pos}:${prop}`)) return;
    const via = `<${name} ${prop}>`;
    // The use the page rendered decides between several that pass the same words. It is the traced element's own
    // component's, so only the first prop asked for is looked up in it.
    const used = this.callSite;
    this.callSite = undefined;
    const site = used && this.parse(used.file);
    const el = site && findJsxElement(site, used.line, used.column ?? 1);
    if (site && el && (ts.isJsxElement(el) || ts.isJsxSelfClosingElement(el))) {
      const before = this.hits.length;
      this.passed(site, el, prop, rank, depth, via);
      if (this.hits.length > before) return;
    }
    const isDefault = isDefaultExport(sf, fn, name);
    for (const file of this.project.files()) {
      const site = this.parse(file);
      if (!site || !(site.text.includes(`<${name}`) || (isDefault && site.text.includes(posix.basename(home).replace(/\.\w+$/, ""))))) continue;
      const visit = (node: ts.Node): void => {
        if ((ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) && this.refersTo(site, tagOf(node), name, home, isDefault)) {
          this.passed(site, node, prop, rank, depth, via);
        }
        ts.forEachChild(node, visit);
      };
      visit(site);
    }
  }

  /** What one use of a component passes as `prop`. */
  private passed(site: ts.SourceFile, node: ts.JsxElement | ts.JsxSelfClosingElement, prop: string, rank: number, depth: number, via: string): void {
    if (prop === "children" && ts.isJsxElement(node)) this.children(site, node, rank + 1, depth + 1, via);
    for (const a of (ts.isJsxElement(node) ? node.openingElement : node).attributes.properties) {
      if (!ts.isJsxAttribute(a) || a.name.getText(site) !== prop || !a.initializer) continue;
      if (ts.isStringLiteral(a.initializer)) this.literal(site, a.initializer, rank + 1, via, "prop");
      else if (ts.isJsxExpression(a.initializer) && a.initializer.expression) this.expr(site, a.initializer.expression, rank + 1, depth + 1);
    }
  }

  /** The single text child of a JSX element, or its single expression child, traced. */
  children(sf: ts.SourceFile, el: ts.JsxElement, rank: number, depth: number, via?: string): void {
    const kids = el.children.filter((c) => !(ts.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces) && !(ts.isJsxExpression(c) && !c.expression));
    if (kids.length !== 1) return;
    const k = kids[0]!;
    if (ts.isJsxText(k)) this.literal(sf, k, rank, via, via ? "prop" : "jsx-text");
    else if (ts.isJsxExpression(k) && k.expression) this.expr(sf, k.expression, rank, depth, via);
  }

  /** Is `tag` in `site` the component `name` defined in `home`? A default import can call it anything. */
  private refersTo(site: ts.SourceFile, tag: ts.Node, name: string, home: string, isDefault: boolean): boolean {
    if (!ts.isIdentifier(tag)) return false;
    const siteFile = this.fileOf(site);
    const b = findBinding(site, tag, tag.text);
    if (b?.kind !== "import") return tag.text === name && siteFile === home;
    if (tag.text !== name && !(b.name === "default" ? isDefault : b.name === name)) return false;
    return resolveModule(this.project, siteFile, b.module) === home;
  }

  /** Every `name: "<text>"` property in the project. */
  private searchProperty(name: string, rank: number): void {
    if (!this.once(`search:${name}`)) return;
    for (const file of this.project.files()) {
      const sf = this.parse(file);
      if (!sf || !sf.text.includes(name)) continue;
      const visit = (node: ts.Node): void => {
        if (ts.isPropertyAssignment(node) && propName(node.name) === name) {
          const init = unwrap(node.initializer);
          if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) this.literal(sf, init, rank, name, "data");
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
  }

  /** The expression an imported binding names in its module (`export const X = …`, re-exports, default). */
  private resolveImport(sf: ts.SourceFile, spec: string, name: string, hops = 0): { sf: ts.SourceFile; expr: ts.Expression } | undefined {
    if (hops > 4) return undefined;
    const file = resolveModule(this.project, this.fileOf(sf), spec);
    const target = file ? this.parse(file) : undefined;
    if (!target) return undefined;
    for (const st of target.statements) {
      if (name === "default" && ts.isExportAssignment(st)) return { sf: target, expr: st.expression };
      if (ts.isVariableStatement(st) && st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer) return { sf: target, expr: d.initializer };
        }
      }
      if (ts.isExportDeclaration(st)) {
        const from = st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) ? st.moduleSpecifier.text : undefined;
        if (st.exportClause && ts.isNamedExports(st.exportClause)) {
          for (const el of st.exportClause.elements) {
            if (el.name.text !== name) continue;
            const local = (el.propertyName ?? el.name).text;
            if (from) return this.resolveImport(target, from, local, hops + 1);
            for (const s2 of target.statements) {
              if (!ts.isVariableStatement(s2)) continue;
              for (const d of s2.declarationList.declarations) {
                if (ts.isIdentifier(d.name) && d.name.text === local && d.initializer) return { sf: target, expr: d.initializer };
              }
            }
          }
        } else if (!st.exportClause && from) {
          const r = this.resolveImport(target, from, name, hops + 1);
          if (r) return r;
        }
      }
    }
    return undefined;
  }
}

function unwrap(e: ts.Expression): ts.Expression {
  for (;;) {
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isTypeAssertionExpression(e)) e = e.expression;
    else if (ts.isSatisfiesExpression(e)) e = e.expression;
    else return e;
  }
}

/** Translation functions, as the editor's `LOCALE_CALL` names them: `t`, `i18n.t`, `$t`, `translate`, `formatMessage`. */
const TRANSLATE_FNS = new Set(["t", "$t", "translate", "formatMessage"]);

/** The literal key of a translation call (`t("a.b")`, `formatMessage({ id: "a.b" })`); undefined when computed. */
function translationKey(e: ts.CallExpression): string | undefined {
  const callee = unwrap(e.expression);
  const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
  if (!name || !TRANSLATE_FNS.has(name) || !e.arguments.length) return undefined;
  const arg = unwrap(e.arguments[0]!);
  if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) return arg.text || undefined;
  if (ts.isObjectLiteralExpression(arg)) {
    const id = arg.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && propName(p.name) === "id");
    const v = id && unwrap(id.initializer);
    if (v && (ts.isStringLiteral(v) || ts.isNoSubstitutionTemplateLiteral(v))) return v.text || undefined;
  }
  return undefined;
}

/** The string values `key` names in a locale object: nested (`{a: {b}}`), flat (`{"a.b"}`) or mixed. */
function jsonKey(obj: ts.ObjectLiteralExpression, key: string, depth = 0): ts.StringLiteral[] {
  if (depth > 16) return [];
  const out: ts.StringLiteral[] = [];
  for (const p of obj.properties) {
    if (!ts.isPropertyAssignment(p)) continue;
    const name = propName(p.name);
    if (name === undefined) continue;
    if (name === key && ts.isStringLiteral(p.initializer)) out.push(p.initializer);
    else if (key.startsWith(`${name}.`) && ts.isObjectLiteralExpression(p.initializer)) {
      out.push(...jsonKey(p.initializer, key.slice(name.length + 1), depth + 1));
    }
  }
  return out;
}

function keyOf(e: ts.Expression): string | undefined {
  e = unwrap(e);
  return ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e) || ts.isNumericLiteral(e) ? e.text : undefined;
}

function propName(n: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNumericLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
  return undefined;
}

/** The rendered value of a literal node. */
export function literalText(sf: ts.SourceFile, node: Lit): string | undefined {
  if (ts.isJsxText(node)) {
    const lines = node.text.split(/\r\n|\r|\n/);
    if (lines.length === 1) return decodeJsxEntities(node.text);
    const out: string[] = [];
    lines.forEach((l, i) => {
      let s = l.replace(/\t/g, " ");
      if (i > 0) s = s.replace(/^[ ]+/, "");
      if (i < lines.length - 1) s = s.replace(/[ ]+$/, "");
      if (s) out.push(s);
    });
    return decodeJsxEntities(out.join(" "));
  }
  if (ts.isStringLiteral(node) && ts.isJsxAttribute(node.parent)) {
    // JSX attribute strings have no escapes but do decode entities.
    const raw = node.getText(sf);
    return decodeJsxEntities(raw.slice(1, -1));
  }
  return node.text;
}

type Binding =
  | { kind: "var"; decl: ts.VariableDeclaration }
  | { kind: "import"; module: string; name: string }
  /** `prop`: the destructured prop name; `whole`: the parameter is the props object itself. */
  | { kind: "param"; fn: ts.SignatureDeclaration; prop?: string; whole?: boolean }
  | { kind: "opaque" };

/** The prop a name binds to in a parameter pattern (`{ title }`, `{ title: t }`), or true if bound otherwise. */
function bindingIn(name: ts.BindingName, wanted: string, top: boolean): { prop?: string } | undefined {
  if (ts.isIdentifier(name)) return name.text === wanted ? {} : undefined;
  if (ts.isObjectBindingPattern(name)) {
    for (const el of name.elements) {
      if (ts.isIdentifier(el.name) && el.name.text === wanted) {
        if (el.dotDotDotToken || !top) return {};
        const p = el.propertyName ? propName(el.propertyName) : wanted;
        return p !== undefined ? { prop: p } : {};
      }
      if (!ts.isIdentifier(el.name) && bindingIn(el.name, wanted, false)) return {};
    }
    return undefined;
  }
  for (const el of name.elements) if (ts.isBindingElement(el) && bindingIn(el.name, wanted, false)) return {};
  return undefined;
}

function findBinding(sf: ts.SourceFile, from: ts.Node, name: string): Binding | undefined {
  for (let n: ts.Node | undefined = from.parent; n; n = n.parent) {
    if (ts.isFunctionLike(n)) {
      for (const [i, p] of n.parameters.entries()) {
        const r = bindingIn(p.name, name, true);
        if (!r) continue;
        if (i !== 0) return { kind: "opaque" };
        return { kind: "param", fn: n, ...(r.prop ? { prop: r.prop } : {}), ...(ts.isIdentifier(p.name) ? { whole: true } : {}) };
      }
    }
    if ((ts.isForOfStatement(n) || ts.isForInStatement(n) || ts.isForStatement(n)) && n.initializer && ts.isVariableDeclarationList(n.initializer)) {
      for (const d of n.initializer.declarations) if (bindingIn(d.name, name, false)) return { kind: "opaque" };
    }
    if (ts.isCatchClause(n) && n.variableDeclaration && bindingIn(n.variableDeclaration.name, name, false)) return { kind: "opaque" };
    if (ts.isBlock(n) || ts.isSourceFile(n) || ts.isModuleBlock(n) || ts.isCaseClause(n) || ts.isDefaultClause(n)) {
      for (const st of n.statements) {
        if (ts.isVariableStatement(st)) {
          for (const d of st.declarationList.declarations) {
            if (ts.isIdentifier(d.name) && d.name.text === name) return { kind: "var", decl: d };
            if (!ts.isIdentifier(d.name) && bindingIn(d.name, name, false)) return { kind: "opaque" };
          }
        } else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name?.text === name) {
          return { kind: "opaque" };
        } else if (ts.isImportDeclaration(st) && st.importClause && ts.isStringLiteral(st.moduleSpecifier)) {
          const c = st.importClause;
          const module = st.moduleSpecifier.text;
          if (c.name?.text === name) return { kind: "import", module, name: "default" };
          if (c.namedBindings && ts.isNamedImports(c.namedBindings)) {
            for (const el of c.namedBindings.elements) {
              if (el.name.text === name) return { kind: "import", module, name: (el.propertyName ?? el.name).text };
            }
          }
          if (c.namedBindings && ts.isNamespaceImport(c.namedBindings) && c.namedBindings.name.text === name) return { kind: "opaque" };
        }
      }
    }
  }
  return undefined;
}

/** The component a function is: `function PageHeader(…)`, `const PageHeader = (…) =>`, `memo(…)`. */
function componentName(fn: ts.SignatureDeclaration): string | undefined {
  const named = (n: string | undefined) => (n && /^[A-Z]/.test(n) ? n : undefined);
  if (ts.isFunctionDeclaration(fn)) return named(fn.name?.text);
  let p: ts.Node = fn.parent;
  while (ts.isCallExpression(p) || ts.isParenthesizedExpression(p) || ts.isAsExpression(p)) p = p.parent;
  if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return named(p.name.text);
  return undefined;
}

function tagOf(node: ts.JsxElement | ts.JsxSelfClosingElement): ts.Node {
  return (ts.isJsxElement(node) ? node.openingElement : node).tagName;
}

/** Is `fn` (the component `name`) what its module exports as default? */
function isDefaultExport(sf: ts.SourceFile, fn: ts.SignatureDeclaration, name: string): boolean {
  if (ts.isFunctionDeclaration(fn) && fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) return true;
  return sf.statements.some((st) => {
    if (!ts.isExportAssignment(st)) return false;
    let e = unwrap(st.expression);
    while (ts.isCallExpression(e) && e.arguments[0]) e = unwrap(e.arguments[0]); // memo(PageHeader)
    return ts.isIdentifier(e) && e.text === name;
  });
}

/** What imports resolve against, read once per project. */
interface Modules {
  files: Set<string>;
  /** Per directory with a tsconfig/jsconfig that sets them: its `paths` and `baseUrl`; null when it has none. */
  aliases: Map<string, ((spec: string) => string[]) | null>;
}
const modules = new WeakMap<TextProject, Modules>();

/** The aliases the config in `dir` sets (`"@/*": ["./src/*"]`), as the project paths a specifier can mean. */
function aliasesIn(project: TextProject, dir: string): ((spec: string) => string[]) | null {
  for (const name of ["tsconfig.json", "tsconfig.app.json", "jsconfig.json"]) {
    const file = posix.join(dir, name);
    const text = project.read(file);
    if (text === undefined) continue;
    const config = ts.parseConfigFileTextToJson(file, text).config as { compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } } | undefined;
    const { baseUrl, paths } = config?.compilerOptions ?? {};
    if (!paths && baseUrl === undefined) continue;
    const base = posix.join(dir, baseUrl ?? ".");
    return (spec) => {
      const out: string[] = [];
      for (const [pattern, targets] of Object.entries(paths ?? {})) {
        const [before = "", after] = pattern.split("*");
        if (after === undefined ? spec !== pattern : spec.length < before.length + after.length || !spec.startsWith(before) || !spec.endsWith(after)) continue;
        const star = after === undefined ? "" : spec.slice(before.length, spec.length - after.length);
        for (const t of targets)
          out.push(
            posix.join(
              base,
              t.replace("*", () => star),
            ),
          );
      }
      if (baseUrl !== undefined) out.push(posix.join(base, spec));
      return out;
    };
  }
  return null;
}

/**
 * Resolve an import to a project file: `./PageHeader.js` → `src/layout/PageHeader.tsx`, and
 * `@/layout/PageHeader` through the `paths` or `baseUrl` of the nearest tsconfig that sets them.
 */
export function resolveModule(project: TextProject, from: string, spec: string): string | undefined {
  let known = modules.get(project);
  if (!known) modules.set(project, (known = { files: new Set(project.files()), aliases: new Map() }));
  const { files, aliases } = known;
  let bases: string[] = [];
  if (spec.startsWith(".")) bases = [posix.join(posix.dirname(from), spec)];
  else {
    for (let dir = posix.dirname(from); ; dir = posix.dirname(dir)) {
      if (!aliases.has(dir)) aliases.set(dir, aliasesIn(project, dir));
      const alias = aliases.get(dir);
      if (alias) bases = alias(spec);
      if (alias || dir === ".") break;
    }
  }
  for (const base of bases) {
    const stem = base.replace(/\.(m|c)?jsx?$/i, "");
    const tries = [base, ...EXTENSIONS.map((e) => stem + e), ...EXTENSIONS.map((e) => `${base}/index${e}`)];
    const file = tries.find((t) => files.has(t));
    if (file) return file;
  }
  return undefined;
}

/**
 * Trace the text of the element at `file:line:column` whose only child is an expression.
 * Returns undefined when the element doesn't have exactly one expression child (the caller's
 * static-text path applies), or the trace otherwise. `usage` is where the element's component is
 * used on the page: a prop is read there first.
 */
export function traceElementText(
  project: TextProject,
  where: { file: string; line: number; column?: number },
  text: string,
  usage?: { file: string; line: number; column?: number },
): (TextTrace & { hits?: TextHit[] }) | undefined {
  const t = new TextTracer(project, normalizeText(text), usage);
  const sf = t.parse(where.file);
  if (!sf) return undefined;
  const el = findJsxElement(sf, where.line, where.column ?? 1);
  if (!el || !ts.isJsxElement(el)) return undefined;
  const kids = el.children.filter((c) => !(ts.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces) && !(ts.isJsxExpression(c) && !c.expression));
  if (kids.some((k) => !ts.isJsxText(k) && !ts.isJsxExpression(k))) return undefined; // nested elements: "mixed"
  const exprs = kids.filter((k): k is ts.JsxExpression => ts.isJsxExpression(k) && !!k.expression);
  if (!exprs.length) return undefined;
  const exprText = exprs.map((k) => k.expression!.getText(sf)).join(" ");
  if (kids.length === 1 && normalizeText(text)) t.expr(sf, exprs[0]!.expression!, 0, 0);
  return pick(t.hits, exprText);
}

function pick(hits: TextHit[], expr: string): TextTrace & { hits?: TextHit[] } {
  if (!hits.length) {
    return {
      found: false,
      reason: "untraced",
      expr,
      candidates: [],
      message: `Inspa can't find a literal for this text (it comes from {${expr}}); the agent will make the change.`,
    };
  }
  const best = Math.min(...hits.map((h) => h.rank));
  const top = hits.filter((h) => h.rank === best);
  if (top.length === 1) return { found: true, source: top[0]!.source, hits: top };
  return {
    found: false,
    reason: "ambiguous",
    expr,
    candidates: top.map((h) => h.source),
    message: `This text matches ${top.length} places in the code (${top
      .slice(0, 3)
      .map((h) => `${h.source.file}:${h.source.line}`)
      .join(", ")}${top.length > 3 ? ", …" : ""}); the agent will make the change.`,
  };
}

/** Quote `text` like the original literal, for a JS/TS string or a JSX attribute. */
export function writeLiteral(sf: ts.SourceFile, node: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral, text: string): string {
  const raw = node.getText(sf);
  if (ts.isJsxAttribute(node.parent)) {
    const q = raw[0] === "'" ? "'" : '"';
    if (!text.includes(q) && !text.includes("&") && !/[\r\n]/.test(text)) return `${q}${text}${q}`;
    return `{${JSON.stringify(text)}}`;
  }
  const q = raw[0];
  if (q === "'") return `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n")}'`;
  if (q === "`") return `\`${text.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${")}\``;
  return JSON.stringify(text);
}
