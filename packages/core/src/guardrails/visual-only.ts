/**
 * Visual only (#239, master doc › PANEL-Actions › P0-3, Decisions › Visual only): is an agent's change
 * to one file only about how things look, or does it change how the app behaves?
 *
 *   classifyChange("src/InvoiceTable.tsx", before, after) // → { kind: "behaviour", reasons: ["sorting/logic: \"const rows = sortBy(…)\""] }
 *
 * Pure: file contents in, verdict out (no fs, no git), like `checkDiff`. Read with the TypeScript
 * compiler API, as the edit engine reads code.
 *
 * **Visual**: changes only in
 *  - `className` / `class` / `style` attribute values, and Inspa's own `data-inspa-*` markers (but a call,
 *    `new`, assignment or `await` inside one is logic: `style={{ color: deleteAll() }}`);
 *  - an image's `src` / `srcSet` (`<img>`, `<source>`, and components named `…Image`, `…Icon`, `…Logo`, `…Avatar`);
 *  - the string arguments of `cn()` / `clsx()` (and `classnames`, `cx`, `twMerge`, `twJoin`, `cva`, `tv`, and the
 *    helpers a file makes with `cva` / `tv`: `const button = cva(…)`, then `button({ size })`);
 *  - JSX text (also `{"text"}` and the copy attributes `alt`, `title`, `placeholder`, `aria-label`);
 *  - adding, removing, wrapping or reordering JSX elements;
 *  - imports of stylesheets, images and fonts;
 *  - CSS, CSS Module and token files, images and fonts, Markdown (a token file in TS/JS is visual only while
 *    its calls, functions, control flow, conditions and non-token imports stay the same: values and keys may
 *    change, also inside the object and array literals a wrapping call is given, `defineConfig({ … })`);
 *  - Inspa's scratch and drafts (`.inspa/`, `inspa/drafts/`): the app never imports them.
 *
 * **Behaviour**: anything else in a TS/JS file (hooks, handlers, conditions, data fetching, sorting and
 * filtering, imports of non-style modules, props other than the visual ones, any other statement), any
 * `package.json` or lockfile change, a `<script>` or inline handler change in HTML, and a file of a kind
 * this cannot read.
 *
 * How: each side is reduced to what can change behaviour. The code with every JSX tree cut out
 * (its skeleton), plus, from the JSX, the multiset of its non-visual attributes and `{expressions}`.
 * Equal on both sides: visual. Otherwise behaviour, with reasons read from what differs: each
 * statement (with nested blocks folded) and each JSX attribute or expression only one side has.
 */
import { isTokenFile } from "@inspa/agents";
import ts = require("typescript");

// moved to @inspa/agents with the leases that need it (#200); re-exported so callers are unchanged.
export { isTokenFile };

export type ChangeKind = "visual" | "behaviour";

export interface ChangeClass {
  kind: ChangeKind;
  /** Why it is a behaviour change, in plain words with a short quote of the code. Empty for a visual one. */
  reasons: string[];
}

/**
 * A step whose change touches logic (#239), as the edit's done event and the step carry it: each reason names its
 * file (`src/InvoiceTable.tsx: sorting/logic: "const rows = …"`). A visual step carries none.
 */
export interface BehaviourChange {
  reasons: string[];
}

/** One file of a step: its text before (null: new) and after (null: deleted); `unread` when it was too large to read. */
export interface FileChange {
  file: string;
  before: string | null;
  after: string | null;
  unread?: boolean;
}

/** At most this many reasons per file, and per step ({@link classifyChanges}). */
export const MAX_FILE_REASONS = 5;
export const MAX_STEP_REASONS = 8;
/** Longest quote of code in a reason. */
const MAX_QUOTE = 80;

const visual = (): ChangeClass => ({ kind: "visual", reasons: [] });
const behaviour = (reasons: string[]): ChangeClass => ({ kind: "behaviour", reasons: reasons.slice(0, MAX_FILE_REASONS) });

const CODE_EXT = /\.(?:[cm]?[jt]sx?)$/i;
const STYLE_EXT = /\.(?:css|scss|sass|less|styl|pcss|postcss)$/i;
const ASSET_EXT = /\.(?:svg|png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot)$/i;
const TEXT_EXT = /\.(?:md|markdown|txt)$/i;
const HTML_EXT = /\.html?$/i;
const ASTRO_EXT = /\.astro$/i;
const LOCKFILES = new Set(["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock"]);

/** Inspa's own scratch and drafts: never imported by the app (docs/architecture.md › drafts). */
function isScratch(file: string): boolean {
  return file.startsWith(".inspa/") || file.startsWith("inspa/drafts/");
}

function baseName(file: string): string {
  return file.slice(file.lastIndexOf("/") + 1);
}

/**
 * Classify one file's change. `before` null: a new file; `after` null: a deleted one.
 * Equal sides are visual (nothing changed).
 */
export function classifyChange(file: string, before: string | null, after: string | null): ChangeClass {
  const f = cleanPath(file);
  const base = baseName(f);
  if (before === after) return visual();
  if (base === "package.json") return behaviour(packageReasons(before, after));
  if (isTokenFile(f) && CODE_EXT.test(f)) return tokenModuleChange(f, before ?? "", after ?? "");
  const known = byPath(f);
  if (known) return known;
  if (HTML_EXT.test(f)) return htmlChange(before ?? "", after ?? "");
  if (ASTRO_EXT.test(f) && before !== null && after !== null) return astroChange(f, before, after);
  if (CODE_EXT.test(f)) {
    if (after === null) return behaviour([`removes the code file ${base}`]);
    return codeChange(f, before ?? "", after);
  }
  return behaviour([`changes ${base}, which is not a style, token or component file`]);
}

const cleanPath = (file: string) => file.replace(/\\/g, "/").replace(/^\.\//, "");

/** The verdict a file's path alone decides: scratch, styles, assets, text and tokens are visual; a lockfile is not. */
function byPath(f: string): ChangeClass | undefined {
  if (isScratch(f) || STYLE_EXT.test(f) || ASSET_EXT.test(f) || TEXT_EXT.test(f) || isTokenFile(f)) return visual();
  const base = baseName(f);
  if (LOCKFILES.has(base)) return behaviour([`dependencies: ${base} changed`]);
  return undefined;
}

/** A changed file whose text could not be read (too large): visual only when its path says so. */
export function classifyUnread(file: string): ChangeClass {
  const f = cleanPath(file);
  const tooLarge = behaviour([`${baseName(f)} changed and is too large to check`]);
  // A token file written as code is visual only when its code can be read (`tokenModuleChange`).
  if (isTokenFile(f) && CODE_EXT.test(f)) return tooLarge;
  return byPath(f) ?? tooLarge;
}

/** One step's change across its files: behaviour when any file's is, with each reason prefixed by its file. */
export function classifyChanges(changes: ReadonlyArray<FileChange>): ChangeClass {
  const reasons: string[] = [];
  let kind: ChangeKind = "visual";
  for (const c of changes) {
    const r = c.unread ? classifyUnread(c.file) : classifyChange(c.file, c.before, c.after);
    if (r.kind === "visual") continue;
    kind = "behaviour";
    for (const why of r.reasons) reasons.push(`${c.file}: ${why}`);
  }
  return kind === "visual" ? visual() : { kind, reasons: reasons.slice(0, MAX_STEP_REASONS) };
}

// ---------------------------------------------------------------------------------------------------------------
// package.json

const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

function packageReasons(before: string | null, after: string | null): string[] {
  const parse = (t: string | null): Record<string, unknown> | undefined => {
    if (t === null) return {};
    try {
      const v = JSON.parse(t) as unknown;
      return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  };
  const a = parse(before);
  const b = parse(after);
  if (!a || !b) return ["package.json changed"];
  const deps = (o: Record<string, unknown>) => {
    const out = new Map<string, string>();
    for (const field of DEP_FIELDS) {
      const d = o[field];
      if (d && typeof d === "object") for (const [k, v] of Object.entries(d)) out.set(k, String(v));
    }
    return out;
  };
  const was = deps(a);
  const now = deps(b);
  const reasons: string[] = [];
  for (const [name, v] of now) {
    if (!was.has(name)) reasons.push(`new dependency ${name}`);
    else if (was.get(name) !== v) reasons.push(`dependency ${name} changed from ${was.get(name)} to ${v}`);
  }
  for (const name of was.keys()) if (!now.has(name)) reasons.push(`removes dependency ${name}`);
  if (JSON.stringify(a.scripts ?? null) !== JSON.stringify(b.scripts ?? null)) reasons.push("package.json scripts changed");
  return reasons.length ? reasons : ["package.json changed"];
}

// ---------------------------------------------------------------------------------------------------------------
// HTML: only scripts and inline handlers can change behaviour.

function htmlChange(before: string, after: string): ChangeClass {
  const scripts = (t: string) => [...t.matchAll(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi)].map((m) => m[0].replace(/\s+/g, " "));
  const handlers = (t: string) => [...t.matchAll(/\s(on[a-z]+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi)].map((m) => `${m[1]!.toLowerCase()}=${m[2]}`);
  const reasons: string[] = [];
  if (scripts(before).join("\n") !== scripts(after).join("\n")) reasons.push("a <script> changed");
  const h = diffMultiset(handlers(before), handlers(after));
  for (const x of [...h.added, ...h.removed]) {
    const name = x.slice(0, x.indexOf("="));
    const why = `event handler ${name}`;
    if (!reasons.includes(why)) reasons.push(why);
  }
  return reasons.length ? behaviour(reasons) : visual();
}

/** An Astro component's `---` frontmatter (TypeScript) and its template, split. */
function astroParts(text: string): { code: string; template: string } {
  const m = /^\s*---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  return m ? { code: m[1]!, template: text.slice(m[0].length) } : { code: "", template: text };
}

/** The `{expressions}` of an Astro template that are not a visual attribute's value (`class`, `style`, `data-inspa-*`). */
function astroExpressions(markup: string): string[] {
  // A `<style>` body is CSS and a `<script>` body is htmlChange's: their braces are no template expressions.
  const template = markup.replace(/(<(style|script)\b[^>]*>)[\s\S]*?(<\/\2\s*>)/gi, "$1$3");
  const out: string[] = [];
  for (let i = 0; i < template.length; i++) {
    if (template[i] !== "{") continue;
    let depth = 0;
    let j = i;
    for (; j < template.length; j++) {
      if (template[j] === "{") depth++;
      else if (template[j] === "}" && --depth === 0) break;
    }
    const attr = /([\w:-]+)\s*=\s*$/.exec(template.slice(Math.max(0, i - 40), i))?.[1];
    if (!attr || !(isVisualAttr(attr) || attr === "class:list")) out.push(template.slice(i, j + 1).replace(/\s+/g, " "));
    i = j;
  }
  return out;
}

/**
 * #1894: an Astro page (its markup is the screen's page, as `index.astro` is). Its frontmatter is code, read as TS;
 * its template is HTML whose scripts, inline handlers and `{expressions}` (other than visual attributes') are behaviour.
 */
function astroChange(file: string, before: string, after: string): ChangeClass {
  const a = astroParts(before);
  const b = astroParts(after);
  const reasons: string[] = [];
  if (a.code !== b.code) reasons.push(...codeChange(`${file}.ts`, a.code, b.code).reasons);
  reasons.push(...htmlChange(a.template, b.template).reasons);
  const d = diffMultiset(astroExpressions(a.template), astroExpressions(b.template));
  for (const x of [...d.added, ...d.removed]) reasons.push(`expression: "${x.length > MAX_QUOTE ? `${x.slice(0, MAX_QUOTE - 1)}…` : x}"`);
  return reasons.length ? behaviour(reasons) : visual();
}

// ---------------------------------------------------------------------------------------------------------------
// TS / JS

/** Attributes whose value is visual. `data-inspa-*` are Inspa's own markers (source stamps, the fake agent's edit). */
function isVisualAttr(name: string): boolean {
  return name === "className" || name === "class" || name === "style" || name.startsWith("data-inspa-");
}
/** An element that shows an image: its `src` / `srcSet` is visual (an asset drop, #296, sets it). */
function isImageTag(tag: string): boolean {
  return tag === "img" || tag === "source" || tag === "image" || /(?:Image|Img|Icon|Logo|Avatar)$/.test(tag);
}
/** Attributes that hold copy, like JSX text. */
const COPY_ATTRS = new Set(["alt", "title", "placeholder", "aria-label"]);
/** Calls that build class lists: their string arguments are visual. */
const CLASS_CALLS = new Set(["cn", "clsx", "classnames", "classNames", "cx", "twMerge", "twJoin", "cva", "tv"]);
/** `buttonVariants({ size })` (cva / tv results, shadcn/ui): builds a class list too. */
const isClassCall = (name: string | undefined) => !!name && (CLASS_CALLS.has(name) || /^[a-z]\w*Variants$/.test(name));
/** Calls that make a class-list helper: `const button = cva(…)`, `const card = tv({ … })`. */
const HELPER_MAKERS = new Set(["cva", "tv"]);

/** The class-list helpers a file makes itself (`const button = cva(…)`): calling one builds a class list too. */
function classHelpers(sf: ts.SourceFile): Set<string> {
  const out = new Set<string>();
  const walk = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
      const init = unparen(n.initializer);
      if (ts.isCallExpression(init) && HELPER_MAKERS.has(calleeName(init.expression) ?? "")) out.add(n.name.text);
    }
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return out;
}

type AtomKind = "statement" | "import" | "attr" | "spread" | "expr" | "call";
interface Atom {
  kind: AtomKind;
  /** What is compared: the node's tokens, with JSX trees, visual parts and (statements) nested blocks folded. */
  key: string;
  /** The code as written, on one line and clipped, for the reason. */
  quote: string;
  /** The attribute's name; the module of an import. */
  name?: string;
}

/**
 * A whole declaration that is gone when the code runs: a type alias, an interface, a type-only import or export, an
 * ambient (`declare`) one, an overload signature. Not a `declare const enum`: the compiler copies its values into
 * the code that uses them (`E.A` becomes `1`), so they run.
 */
function isTypeOnlyDeclaration(n: ts.Node): boolean {
  if (ts.isTypeAliasDeclaration(n) || ts.isInterfaceDeclaration(n)) return true;
  if (ts.isImportDeclaration(n)) return !!n.importClause?.isTypeOnly;
  if (ts.isExportDeclaration(n) || ts.isImportEqualsDeclaration(n)) return n.isTypeOnly;
  if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && !n.body) return true;
  if (!ts.canHaveModifiers(n)) return false;
  const modifiers = ts.getModifiers(n) ?? [];
  if (ts.isEnumDeclaration(n) && modifiers.some((m) => m.kind === ts.SyntaxKind.ConstKeyword)) return false;
  return modifiers.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword);
}

/** `class A implements B`: the clause is a type. (`extends B` is not: B runs.) */
const isImplements = (n: ts.Node) => ts.isHeritageClause(n) && n.token === ts.SyntaxKind.ImplementsKeyword;

/** A type in the code (`: Props`, `string[]`). `ExpressionWithTypeArguments` counts as a type node in TS, but in `extends B` its B runs. */
const isTypeAnnotation = (n: ts.Node) => ts.isTypeNode(n) && !ts.isExpressionWithTypeArguments(n);

interface Reading {
  skeleton: string;
  atoms: Atom[];
}

function scriptKind(file: string): ts.ScriptKind {
  const ext = /\.([cm]?[jt]sx?)$/i.exec(file)?.[1]?.toLowerCase() ?? "tsx";
  if (ext.endsWith("tsx")) return ts.ScriptKind.TSX;
  if (ext.endsWith("jsx")) return ts.ScriptKind.JSX;
  // `.js` files often hold JSX too (CRA, older Vite): read them as JSX.
  if (ext.endsWith("js")) return ts.ScriptKind.JSX;
  return ts.ScriptKind.TS;
}

function unparen(n: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(n)) n = n.expression;
  return n;
}

const isJsxRoot = (n: ts.Node) => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n);
/** A stylesheet, image or font: importing one is visual (an asset drop, #296, imports its file). */
const isVisualModule = (spec: string) => {
  const bare = spec.replace(/[?#].*$/, "");
  return STYLE_EXT.test(bare) || ASSET_EXT.test(bare);
};

function isStyleImport(n: ts.Node): boolean {
  return ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && isVisualModule(n.moduleSpecifier.text);
}

function calleeName(e: ts.Expression): string | undefined {
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  return undefined;
}

function attrName(n: ts.JsxAttributeName): string {
  return ts.isIdentifier(n) ? n.text : `${n.namespace.text}:${n.name.text}`;
}

/** The statement containers: a node whose parent is one of these is a statement. */
function isStatementParent(n: ts.Node): boolean {
  return ts.isSourceFile(n) || ts.isBlock(n) || ts.isModuleBlock(n) || ts.isCaseClause(n) || ts.isDefaultClause(n);
}

function read(file: string, text: string): Reading {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  const helpers = classHelpers(sf);
  const isClass = (name: string | undefined) => isClassCall(name) || (!!name && helpers.has(name));
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard);
  /** Tokens of `s` joined by one space: comments and formatting never count. */
  const tokens = (s: string): string => {
    scanner.setText(s);
    const out: string[] = [];
    // A `}` that closes a template's `${…}` goes on with the template, not as a brace.
    const nest: Array<"brace" | "template"> = [];
    for (let k = scanner.scan(); k !== ts.SyntaxKind.EndOfFileToken; k = scanner.scan()) {
      if (k === ts.SyntaxKind.CloseBraceToken && nest.at(-1) === "template") {
        k = scanner.reScanTemplateToken(false);
        if (k === ts.SyntaxKind.TemplateTail) nest.pop();
      } else if (k === ts.SyntaxKind.CloseBraceToken) nest.pop();
      else if (k === ts.SyntaxKind.OpenBraceToken) nest.push("brace");
      else if (k === ts.SyntaxKind.TemplateHead) nest.push("template");
      out.push(scanner.getTokenText());
    }
    return out.join(" ");
  };
  const quote = (n: ts.Node): string => {
    const one = n.getText(sf).replace(/\s+/g, " ").trim();
    return one.length <= MAX_QUOTE ? one : `${one.slice(0, MAX_QUOTE - 1).trimEnd()}…`;
  };
  const atoms: Atom[] = [];

  /** Where a type annotation starts: at its `:` when it has one, so `(x)` and `(x: string)` read the same. */
  const annotationStart = (n: ts.Node): number => {
    const kids = n.parent.getChildren(sf);
    const prev = kids[kids.indexOf(n) - 1];
    return prev?.kind === ts.SyntaxKind.ColonToken ? prev.getStart(sf) : n.getStart(sf);
  };
  /** The `<…>` type argument and type parameter lists of `n` (`useState<Row[]>()`, `function f<T>()`), from `<` to `>`. */
  const typeLists = (n: ts.Node): Array<{ start: number; end: number }> => {
    const generic = n as { typeArguments?: unknown; typeParameters?: unknown };
    if (!generic.typeArguments && !generic.typeParameters) return [];
    const kids = n.getChildren(sf);
    const out: Array<{ start: number; end: number }> = [];
    for (let i = 0; i + 2 < kids.length; i++) {
      if (
        kids[i]!.kind === ts.SyntaxKind.LessThanToken &&
        kids[i + 1]!.kind === ts.SyntaxKind.SyntaxList &&
        kids[i + 2]!.kind === ts.SyntaxKind.GreaterThanToken
      ) {
        out.push({ start: kids[i]!.getStart(sf), end: kids[i + 2]!.end });
      }
    }
    return out;
  };

  /**
   * `node`'s tokens with: every JSX tree as `<JSX/>` (its atoms collected when `collect`), the string
   * arguments of class-list calls as `""`, stylesheet imports left out, every type left out (types are gone when
   * the code runs: annotations, type aliases and interfaces, `as` / `satisfies` / `!`, type arguments, type-only
   * imports), and (with `fold`) every nested block as `{…}`.
   */
  const render = (node: ts.Node, opts: { fold: boolean; collect: boolean }): string => {
    const start = node.getStart(sf);
    const reps: Array<{ start: number; end: number; text: string }> = [];
    const visit = (n: ts.Node, inClassCall: boolean): void => {
      // `return (<div/>)` and `return <div/>` read the same.
      if (ts.isParenthesizedExpression(n) && isJsxRoot(unparen(n))) {
        reps.push({ start: n.getStart(sf), end: n.end, text: " <JSX/> " });
        if (opts.collect) jsx(unparen(n));
        return;
      }
      if (isJsxRoot(n)) {
        reps.push({ start: n.getStart(sf), end: n.end, text: " <JSX/> " });
        if (opts.collect) jsx(n);
        return;
      }
      // Types (#239): erased when the code runs, so a change to one never changes behaviour.
      if (isTypeOnlyDeclaration(n) || isImplements(n)) {
        reps.push({ start: n.getStart(sf), end: n.end, text: " " });
        return;
      }
      if (isTypeAnnotation(n)) {
        reps.push({ start: annotationStart(n), end: n.end, text: " " });
        return;
      }
      if (ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isNonNullExpression(n)) {
        visit(n.expression, inClassCall);
        reps.push({ start: n.expression.end, end: n.end, text: " " });
        return;
      }
      if (ts.isTypeAssertionExpression(n)) {
        reps.push({ start: n.getStart(sf), end: n.expression.getStart(sf), text: " " });
        visit(n.expression, inClassCall);
        return;
      }
      if (opts.fold && ts.isBlock(n)) {
        reps.push({ start: n.getStart(sf), end: n.end, text: " {…} " });
        return;
      }
      if (isStyleImport(n)) {
        reps.push({ start: n.getStart(sf), end: n.end, text: " " });
        return;
      }
      if (inClassCall && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n))) {
        reps.push({ start: n.getStart(sf), end: n.end, text: ' "" ' });
        return;
      }
      if (ts.isCallExpression(n) && isClass(calleeName(n.expression))) {
        visit(n.expression, inClassCall);
        for (const a of n.arguments) visit(a, true);
        return;
      }
      const lists = typeLists(n);
      for (const l of lists) reps.push({ ...l, text: " " });
      ts.forEachChild(n, (c) => {
        if (!lists.some((l) => c.getStart(sf) >= l.start && c.end <= l.end)) visit(c, inClassCall);
      });
    };
    if (node === sf) ts.forEachChild(node, (c) => visit(c, false));
    else if (isJsxRoot(node)) visit(node, false);
    else ts.forEachChild(node, (c) => visit(c, false));
    let s = sf.text.slice(start, node.end);
    for (const r of reps.sort((a, b) => b.start - a.start)) s = s.slice(0, r.start - start) + r.text + s.slice(r.end - start);
    return tokens(s);
  };

  /** The atoms of one JSX tree: its non-visual attributes and `{expressions}`, all the way down. */
  const jsx = (root: ts.Node): void => {
    const walk = (n: ts.Node): void => {
      if (ts.isJsxAttribute(n)) {
        const name = attrName(n.name);
        if (isVisualAttr(name)) {
          for (const e of sideEffects(n.initializer, isClass))
            atoms.push({ kind: "call", name, key: `${name}:${render(e, { fold: false, collect: true })}`, quote: quote(e) });
          return;
        }
        if ((name === "src" || name === "srcSet") && isImageTag(n.parent.parent.tagName.getText(sf))) return;
        const init = n.initializer;
        if (COPY_ATTRS.has(name) && (!init || ts.isStringLiteral(init) || (ts.isJsxExpression(init) && (!init.expression || isText(init.expression))))) return;
        const value = !init ? "" : ts.isStringLiteral(init) ? init.getText(sf) : render(init, { fold: false, collect: true });
        atoms.push({ kind: "attr", name, key: `${name}=${value}`, quote: quote(n) });
        return;
      }
      if (ts.isJsxSpreadAttribute(n)) {
        atoms.push({ kind: "spread", key: render(n, { fold: false, collect: true }), quote: quote(n) });
        return;
      }
      if (ts.isJsxExpression(n) && !ts.isJsxAttribute(n.parent)) {
        if (!n.expression || isText(n.expression)) return; // `{"text"}` or `{/* comment */}`
        atoms.push({ kind: "expr", key: render(n, { fold: false, collect: true }), quote: quote(n) });
        return;
      }
      if (ts.isJsxText(n)) return;
      ts.forEachChild(n, walk);
    };
    walk(root);
  };

  const skeleton = render(sf, { fold: false, collect: true });

  // Statements at every depth, nested blocks folded, so a reason names the statement that changed.
  const statements = (n: ts.Node): void => {
    if (isTypeOnlyDeclaration(n)) return; // gone when the code runs, like the types `render` leaves out
    if (!ts.isSourceFile(n) && isStatementParent(n.parent) && !ts.isBlock(n) && !isStyleImport(n) && !ts.isEmptyStatement(n)) {
      if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
        atoms.push({ kind: "import", name: n.moduleSpecifier.text, key: render(n, { fold: true, collect: false }), quote: quote(n) });
      } else {
        atoms.push({ kind: "statement", key: render(n, { fold: true, collect: false }), quote: quote(n) });
      }
    }
    ts.forEachChild(n, statements);
  };
  statements(sf);
  return { skeleton, atoms };
}

/**
 * The outermost calls, `new`s, assignments, `delete`s, `await`s and `yield`s inside a visual attribute's value:
 * what in it can do something. Class-list calls (`cn()`, and the file's own `cva` / `tv` helpers) are looked into,
 * not counted.
 */
function sideEffects(init: ts.Node | undefined, isClass: (name: string | undefined) => boolean): ts.Node[] {
  const out: ts.Node[] = [];
  const walk = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && isClass(calleeName(n.expression))) {
      ts.forEachChild(n, walk);
      return;
    }
    if (isEffect(n)) {
      out.push(n);
      return;
    }
    ts.forEachChild(n, walk);
  };
  if (init) walk(init);
  return out;
}

function isEffect(n: ts.Node): boolean {
  if (ts.isCallExpression(n) || ts.isNewExpression(n) || ts.isTaggedTemplateExpression(n)) return true;
  if (ts.isDeleteExpression(n) || ts.isAwaitExpression(n) || ts.isYieldExpression(n)) return true;
  if (ts.isBinaryExpression(n)) {
    const k = n.operatorToken.kind;
    return k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment;
  }
  if (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) {
    return n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken;
  }
  return false;
}

function isText(e: ts.Expression): boolean {
  return ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e);
}

/**
 * What kind of logic a piece of code is, by what it calls: the first that matches. Read from an atom's
 * key (tokens joined by spaces, JSX folded), so markup inside it never counts.
 */
const LOGIC: ReadonlyArray<[RegExp, (m: RegExpExecArray) => string]> = [
  [/\bfetch\s*\(|\baxios\b|\buse(?:Query|SWR|Mutation|InfiniteQuery|SuspenseQuery)\b|\bXMLHttpRequest\b|\bEventSource\b|\bWebSocket\b/, () => "data fetching"],
  [/\.\s*(?:sort|toSorted)\s*\(|\bsortBy\b|\borderBy\b/, () => "sorting/logic"],
  [/\.\s*filter\s*\(|\bfilterBy\b|\bwhere\s*\(/, () => "filtering/logic"],
  [/\b(use[A-Z]\w*)\s*\(/, (m) => `hook ${m[1]}`],
  [/\b(on[A-Z]\w*)\s*[=:]|\baddEventListener\b|\bremoveEventListener\b/, (m) => (m[1] ? `event handler ${m[1]}` : "event handler")],
  [/\bif\s*\(|\?(?![.?])|&&|\|\||\bswitch\s*\(/, () => "condition"],
];

function logicLabel(code: string, fallback: string): string {
  for (const [re, label] of LOGIC) {
    const m = re.exec(code);
    if (m) return label(m);
  }
  return fallback;
}

function diffMultiset<T>(before: T[], after: T[]): { added: T[]; removed: T[] } {
  const count = new Map<T, number>();
  for (const x of before) count.set(x, (count.get(x) ?? 0) + 1);
  const added: T[] = [];
  for (const x of after) {
    const c = count.get(x) ?? 0;
    if (c > 0) count.set(x, c - 1);
    else added.push(x);
  }
  const left = new Map(count);
  const removed: T[] = [];
  for (const x of before) {
    const c = left.get(x) ?? 0;
    if (c > 0) {
      removed.push(x);
      left.set(x, c - 1);
    }
  }
  return { added, removed };
}

// ---------------------------------------------------------------------------------------------------------------
// Token files written as code (`tokens.ts`, `tailwind.config.js`): data, unless what runs in them changes.

/** Modules a token file may import: stylesheets, images, fonts, other token files, Tailwind and its plugins. */
function isTokenModule(spec: string): boolean {
  const bare = spec.replace(/[?#].*$/, "");
  return isVisualModule(bare) || isTokenFile(bare) || isTokenFile(`${bare}.ts`) || /^(?:tailwindcss(?:\/.*)?|@tailwindcss\/.*)$/.test(bare);
}

/** The text of `n` as tokens joined by one space: comments and formatting never count. */
function tokenText(sf: ts.SourceFile, n: ts.Node): string {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, n.getText(sf));
  const out: string[] = [];
  for (let k = scanner.scan(); k !== ts.SyntaxKind.EndOfFileToken; k = scanner.scan()) out.push(scanner.getTokenText());
  return out.join(" ");
}

/**
 * What can run in a token file: its outermost calls (but not the object and array literals a call is given),
 * functions, classes, control flow and conditions, and imports of non-token modules.
 */
function tokenModuleCode(file: string, text: string): Atom[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  const atoms: Atom[] = [];
  const add = (n: ts.Node, name?: string, key = tokenText(sf, n)) => {
    const one = n.getText(sf).replace(/\s+/g, " ").trim();
    atoms.push({
      kind: name ? "import" : "statement",
      key,
      quote: one.length <= MAX_QUOTE ? one : `${one.slice(0, MAX_QUOTE - 1).trimEnd()}…`,
      ...(name ? { name } : {}),
    });
  };
  const isLiteral = (a: ts.Expression) => {
    const u = unparen(a);
    return ts.isObjectLiteralExpression(u) || ts.isArrayLiteralExpression(u);
  };
  const walk = (n: ts.Node): void => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      if (!isTokenModule(n.moduleSpecifier.text)) add(n, n.moduleSpecifier.text);
      return;
    }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "require" && n.arguments[0] && ts.isStringLiteral(n.arguments[0])) {
      const spec = n.arguments[0].text;
      if (!isTokenModule(spec)) add(n, spec);
      return;
    }
    // `module.exports = { … }` / `exports.x = …` is how CommonJS declares the tokens: read its value.
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && /^(?:module\.exports|exports)(?:\.\w+)?$/.test(n.left.getText(sf))) {
      walk(n.right);
      return;
    }
    // A call that wraps the tokens (`withMT({ … })`, `defineConfig({ … })`, `Object.freeze({ … })`): its callee and
    // its other arguments count as code; the object and array literals it is given are read like any token values.
    if (ts.isCallExpression(n)) {
      const args = n.arguments.map((a) => (isLiteral(a) ? "{…}" : tokenText(sf, a)));
      add(n, undefined, `${tokenText(sf, n.expression)} ( ${args.join(" , ")} )`);
      for (const a of n.arguments) if (isLiteral(a)) walk(a);
      return;
    }
    if (
      isEffect(n) ||
      isLogicalOperator(n) ||
      ts.isFunctionLike(n) ||
      ts.isClassLike(n) ||
      ts.isIfStatement(n) ||
      ts.isIterationStatement(n, false) ||
      ts.isSwitchStatement(n) ||
      ts.isTryStatement(n) ||
      ts.isThrowStatement(n) ||
      ts.isConditionalExpression(n)
    ) {
      add(n);
      return;
    }
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return atoms;
}

/** `a && b`, `a || b`, `a ?? b`: a condition, like a ternary. */
function isLogicalOperator(n: ts.Node): boolean {
  if (!ts.isBinaryExpression(n)) return false;
  const k = n.operatorToken.kind;
  return k === ts.SyntaxKind.AmpersandAmpersandToken || k === ts.SyntaxKind.BarBarToken || k === ts.SyntaxKind.QuestionQuestionToken;
}

function tokenModuleChange(file: string, before: string, after: string): ChangeClass {
  const a = tokenModuleCode(file, before);
  const b = tokenModuleCode(file, after);
  const d = diffMultiset(
    a.map((x) => x.key),
    b.map((x) => x.key),
  );
  if (!d.added.length && !d.removed.length) return visual();
  const reasons: string[] = [];
  const say = (r: string) => {
    if (!reasons.includes(r)) reasons.push(r);
  };
  const label = (x: Atom) => (x.kind === "import" ? `import of ${x.name}` : logicLabel(x.key, "code in a token file"));
  const addedLabels = new Set<string>();
  for (const key of d.added) {
    const x = b.find((y) => y.key === key)!;
    addedLabels.add(label(x));
    say(x.kind === "import" ? label(x) : `${label(x)}: "${x.quote}"`);
  }
  for (const key of d.removed) {
    const x = a.find((y) => y.key === key)!;
    if (!addedLabels.has(label(x))) say(x.kind === "import" ? `removes the ${label(x)}` : `${label(x)} removed: "${x.quote}"`);
  }
  return behaviour(reasons);
}

function codeChange(file: string, before: string, after: string): ChangeClass {
  const a = read(file, before);
  const b = read(file, after);
  const byKey = (atoms: Atom[]) => atoms.map((x) => `${x.kind}\0${x.key}`);
  const d = diffMultiset(byKey(a.atoms), byKey(b.atoms));
  if (a.skeleton === b.skeleton && !d.added.length && !d.removed.length) return visual();

  const pick = (keys: string[], atoms: Atom[]): Atom[] => {
    const pool = new Map<string, Atom[]>();
    for (const x of atoms) pool.set(`${x.kind}\0${x.key}`, [...(pool.get(`${x.kind}\0${x.key}`) ?? []), x]);
    return keys.map((k) => pool.get(k)!.shift()!);
  };
  const added = pick(d.added, b.atoms);
  const removed = pick(d.removed, a.atoms);
  const reasons: string[] = [];
  const say = (r: string) => {
    if (!reasons.includes(r)) reasons.push(r);
  };

  // JSX attributes, by name: new, changed or removed.
  const attrs = (xs: Atom[]) => new Set(xs.filter((x) => x.kind === "attr").map((x) => x.name!));
  const addedAttrs = attrs(added);
  const removedAttrs = attrs(removed);
  for (const name of new Set([...addedAttrs, ...removedAttrs])) {
    const what = /^on[A-Z]/.test(name) ? `event handler ${name}` : `prop ${name}`;
    say(addedAttrs.has(name) && removedAttrs.has(name) ? `${what} changed` : addedAttrs.has(name) ? `new ${what}` : `${what} removed`);
  }
  // Imports of other modules.
  for (const x of added) if (x.kind === "import") say(`import of ${x.name}`);
  for (const x of removed) if (x.kind === "import" && !added.some((y) => y.kind === "import" && y.name === x.name)) say(`removes the import of ${x.name}`);
  // Statements, `{expressions}` and spreads: what kind of logic, and the code.
  const GENERIC: Partial<Record<AtomKind, string>> = { statement: "logic", expr: "JSX expression", spread: "props spread" };
  const labelled = (x: Atom) => logicLabel(x.key, x.kind === "call" ? `call in ${x.name}` : (GENERIC[x.kind] ?? "logic"));
  const addedLabels = new Set<string>();
  const addedKinds = new Set<AtomKind>();
  for (const x of added) {
    if (x.kind === "attr" || x.kind === "import") continue;
    const label = labelled(x);
    addedLabels.add(label);
    addedKinds.add(x.kind);
    say(`${label}: "${x.quote}"`);
  }
  // A removal is said when it is not the other half of a change the added side already names.
  for (const x of removed) {
    if (x.kind === "attr" || x.kind === "import") continue;
    const label = labelled(x);
    if (addedLabels.has(label) || (label === GENERIC[x.kind] && addedKinds.has(x.kind))) continue;
    say(`${label} removed: "${x.quote}"`);
  }
  if (!reasons.length) say("logic reordered or moved");
  return behaviour(reasons);
}
