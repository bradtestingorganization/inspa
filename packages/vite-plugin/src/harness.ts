/**
 * Isolated component view (#211): a dev-only page at `/__inspa/component?name=Button`
 * that renders one component on its own, once per distinct prop combination it is
 * really used with in the app (plus its defaults), each cell labelled with its props.
 *
 * The page is served by the app's own Vite dev server, so the component goes
 * through the same transforms (stamping, React refresh) as in the app, the app's
 * global CSS (the `.css` imports of its entry module, or `componentHarness.styles`)
 * is applied, and the Inspa overlay works on it: selecting an element inside a
 * cell and prompting edits the component's real source.
 *
 * Call sites are found with a syntax-only scan of the project's `.jsx`/`.tsx`
 * files (the same name-based matching as the component catalog, #210). Only
 * literal props (strings, numbers, booleans, bare attributes) and plain-text
 * children are reproduced; a use whose other props are expressions is still
 * shown with its literal ones. Each cell has an error boundary, so a combination
 * that needs props we can't reproduce shows the error instead of a blank page.
 *
 * Never part of a build: it is wired up in `configureServer` only (see index.ts).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parse } from "@babel/parser";
import { IMPORT_REACT, importBare, importModOrEmpty, importWrapperOrNone, moduleCode } from "./codegen.js";
import { DRAFTS_DIR } from "./prototype.js";

/** The harness page. */
export const HARNESS_PATH = "/__inspa/component";
/** Module the harness page loads (`?name=…&file=…`). */
export const HARNESS_MODULE = "/@inspa/harness";
/** At most this many cells (defaults included). */
export const MAX_CASES = 24;

export interface ComponentHarnessOptions {
  /**
   * Module (root-relative, e.g. `src/Providers.tsx`) whose default export wraps each
   * cell: `({ children }) => <ThemeProvider>{children}</ThemeProvider>`. For apps whose
   * components need context providers.
   */
  wrapper?: string;
  /**
   * Stylesheets to load (root-relative). Default: the `.css` files imported by the
   * app's entry module (the `<script type="module" src>` in index.html).
   */
  styles?: string[];
}

/** Literal prop values for one cell; `children` is plain text. */
export type HarnessCase = Record<string, string | number | boolean>;

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", ".inspa", ".vite"]);
const JSX_FILE = /\.(tsx|jsx)$/;
const SKIP_FILE = /\.(test|spec|stories)\.[jt]sx$/;

interface Node {
  type: string;
  [key: string]: unknown;
}
const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && typeof (v as Node).type === "string";

const toPosix = (p: string) => p.split(path.sep).join("/");

/** Root-relative POSIX paths of the project's `.jsx`/`.tsx` files (tests, stories and `inspa/drafts/` skipped). */
export function jsxFiles(root: string, limit = 5000): string[] {
  const out: string[] = [];
  const drafts = path.join(root, DRAFTS_DIR);
  const walk = (dir: string) => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (out.length >= limit) return;
      if (name.startsWith(".") && name !== ".") continue;
      const full = path.join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        // The drafts folder (#28) is not the app: its screens and proposals are not app components, nor uses of them.
        if (!SKIP_DIRS.has(name) && full !== drafts) walk(full);
      } else if (JSX_FILE.test(name) && !SKIP_FILE.test(name)) out.push(toPosix(path.relative(root, full)));
    }
  };
  walk(root);
  return out.sort();
}

function parseFile(code: string, file: string): Node | undefined {
  try {
    return parse(code, {
      sourceType: "module",
      plugins: file.endsWith(".tsx") ? ["jsx", "typescript"] : ["jsx"],
      errorRecovery: true,
    }) as unknown as Node;
  } catch {
    return undefined;
  }
}

function visit(node: unknown, fn: (n: Node) => void): void {
  if (Array.isArray(node)) {
    for (const c of node) visit(c, fn);
    return;
  }
  if (!isNode(node)) return;
  fn(node);
  for (const key of Object.keys(node)) {
    if (key === "loc" || key === "start" || key === "end" || key.endsWith("Comments") || key === "extra") continue;
    const v = node[key];
    if (typeof v === "object" && v !== null) visit(v, fn);
  }
}

function tagName(n: Node): string {
  if (n.type === "JSXIdentifier") return n.name as string;
  if (n.type === "JSXMemberExpression") return `${tagName(n.object as Node)}.${tagName(n.property as Node)}`;
  return "";
}

/** `name` as written (`Button`) or as the last part of a member tag (`Ui.Button`). */
const matchesTag = (tag: string, name: string) => tag === name || tag.endsWith(`.${name}`);

function literalOf(v: Node | null | undefined): string | number | boolean | undefined {
  if (!v) return true; // bare attribute
  if (v.type === "StringLiteral") return v.value as string;
  if (v.type === "JSXExpressionContainer") {
    const e = v.expression as Node;
    if (e.type === "StringLiteral") return e.value as string;
    if (e.type === "NumericLiteral") return e.value as number;
    if (e.type === "BooleanLiteral") return e.value as boolean;
    if (e.type === "TemplateLiteral" && (e.expressions as unknown[]).length === 0) {
      const q = (e.quasis as Node[])[0];
      return (q?.value as { cooked?: string } | undefined)?.cooked ?? undefined;
    }
  }
  return undefined;
}

/** Plain-text children (`<Button>Send</Button>`), or undefined when they include elements or expressions. */
function textChildren(children: Node[]): string | undefined {
  if (!children.length) return undefined;
  let text = "";
  for (const c of children) {
    if (c.type === "JSXText") text += c.value as string;
    else if (c.type === "JSXExpressionContainer" && (c.expression as Node).type === "StringLiteral") {
      text += (c.expression as Node).value as string;
    } else if (c.type === "JSXExpressionContainer" && (c.expression as Node).type === "JSXEmptyExpression") continue;
    else return undefined;
  }
  const t = text.replace(/\s+/g, " ").trim();
  return t || undefined;
}

/** The literal props (and plain-text children) of every `<name …>` in one file. */
export function casesInSource(code: string, file: string, name: string): HarnessCase[] {
  if (!code.includes(name)) return [];
  const ast = parseFile(code, file);
  if (!ast) return [];
  const out: HarnessCase[] = [];
  visit(ast, (n) => {
    if (n.type !== "JSXElement") return;
    const open = n.openingElement as Node;
    if (!matchesTag(tagName(open.name as Node), name)) return;
    const c: HarnessCase = {};
    for (const a of open.attributes as Node[]) {
      if (a.type !== "JSXAttribute") continue;
      const an = a.name as Node;
      if (an.type !== "JSXIdentifier") continue;
      const key = an.name as string;
      if (key === "key" || key === "ref") continue;
      const v = literalOf(a.value as Node | null);
      if (v !== undefined) c[key] = v;
    }
    const text = textChildren(n.children as Node[]);
    if (text !== undefined) c.children = text;
    out.push(c);
  });
  return out;
}

/** A stable key for a case: props sorted by name. */
export const caseKey = (c: HarnessCase) =>
  JSON.stringify(
    Object.keys(c)
      .sort()
      .map((k) => [k, c[k]]),
  );

/** Props that change the look: everything but children (text) and handlers. */
function lookKey(c: HarnessCase): string {
  const keys = Object.keys(c).filter((k) => k !== "children" && !/^on[A-Z]/.test(k));
  return JSON.stringify(keys.sort().map((k) => [k, c[k]]));
}

/**
 * The cells to render: the defaults first, then one per distinct combination of
 * look-changing props found at call sites (the first use's children text kept as
 * its label/content), capped at `MAX_CASES`.
 */
export function distinctCases(uses: HarnessCase[], max = MAX_CASES, name = ""): HarnessCase[] {
  const seen = new Map<string, HarnessCase>();
  seen.set(lookKey({}), {});
  for (const u of uses) {
    const k = lookKey(u);
    const prev = seen.get(k);
    if (!prev) seen.set(k, u);
    else if (prev.children === undefined && u.children !== undefined) seen.set(k, { ...prev, children: u.children });
    if (seen.size >= max) break;
  }
  // Defaults: give them content when the component is used with text children.
  const withText = uses.some((u) => u.children !== undefined);
  return [...seen.values()].map((c, i) => (i === 0 && withText && name ? { children: name } : c));
}

/** All call-site cases for `name` across the project. */
export function findCases(root: string, name: string, files = jsxFiles(root)): HarnessCase[] {
  return distinctCases(findUses(root, name, files), MAX_CASES, name);
}

/** Every call site's literal props for `name`, in file order, not deduped. */
export function findUses(root: string, name: string, files = jsxFiles(root)): HarnessCase[] {
  const uses: HarnessCase[] = [];
  for (const f of files) {
    let code: string;
    try {
      code = readFileSync(path.join(root, f), "utf8");
    } catch {
      continue;
    }
    uses.push(...casesInSource(code, f, name));
  }
  return uses;
}

/** Whether `code` exports a component called `name` (function, const, class or `export { name }`). */
export function exportsName(code: string, name: string): boolean {
  const n = name.replace(/[$]/g, "\\$");
  return new RegExp(`export\\s+(default\\s+)?(async\\s+)?(function|const|let|var|class)\\s+${n}\\b|export\\s*\\{[^}]*\\b${n}\\b[^}]*\\}`).test(code);
}

/** The root-relative file that exports `name`, preferring `src/components`. */
export function findComponentFile(root: string, name: string, files = jsxFiles(root)): string | undefined {
  const hits: string[] = [];
  for (const f of files) {
    let code: string;
    try {
      code = readFileSync(path.join(root, f), "utf8");
    } catch {
      continue;
    }
    if (exportsName(code, name)) hits.push(f);
  }
  const byName = hits.find((f) => path.posix.basename(f).replace(/\.[^.]+$/, "") === name);
  return byName ?? hits.find((f) => f.includes("components/")) ?? hits[0];
}

/** A root-relative path inside `root`, or undefined (absolute, `..`, or missing). */
export function safeRelative(root: string, rel: string | null | undefined): string | undefined {
  if (!rel) return undefined;
  const clean = rel.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean || /^[A-Za-z]:/.test(clean) || clean.includes("\0")) return undefined;
  const abs = path.resolve(root, clean);
  const back = path.relative(root, abs);
  if (!back || back.startsWith("..") || path.isAbsolute(back)) return undefined;
  if (!existsSync(abs)) return undefined;
  return toPosix(back);
}

/** The `.css` files the app's entry module imports (root-relative), i.e. its global styles and tokens. */
export function entryStyles(root: string): string[] {
  let html: string;
  try {
    html = readFileSync(path.join(root, "index.html"), "utf8");
  } catch {
    return [];
  }
  const out: string[] = [];
  const scripts = [...html.matchAll(/<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["']/gi)].map((m) => m[1]!);
  for (const src of scripts) {
    const entry = safeRelative(root, src.split("?")[0]);
    if (!entry) continue;
    let code: string;
    try {
      code = readFileSync(path.join(root, entry), "utf8");
    } catch {
      continue;
    }
    for (const m of code.matchAll(/^\s*import\s+["']([^"']+\.css)["']/gm)) {
      const spec = m[1]!;
      if (!spec.startsWith(".") && !spec.startsWith("/")) continue; // package CSS: left to the app's own components
      const rel = spec.startsWith("/") ? safeRelative(root, spec) : safeRelative(root, path.posix.join(path.posix.dirname(entry), spec));
      if (rel && !out.includes(rel)) out.push(rel);
    }
  }
  return out;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The harness page's HTML (run through Vite's `transformIndexHtml`, which adds the overlay client and React refresh). */
export function harnessHtml(name: string, query: string): string {
  const title = `<${name}> · Inspa component view`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(title)}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="${escapeHtml(`${HARNESS_MODULE}?${query}`)}"></script>
  </body>
</html>
`;
}

/** Label for a cell, e.g. `variant="secondary" children="Send"`, or `defaults`. */
export function caseLabel(c: HarnessCase): string {
  const parts = Object.keys(c).map((k) => (typeof c[k] === "string" ? `${k}="${c[k]}"` : c[k] === true ? k : `${k}={${c[k]}}`));
  return parts.length ? parts.join(" ") : "defaults";
}

/** `defaults`, plus the stand-in children text when there is one. */
export const defaultsLabel = (c: HarnessCase) => (Object.keys(c).length ? `defaults · ${caseLabel(c)}` : "defaults");

export interface HarnessModuleInfo {
  name: string;
  /** Root-relative file of the component, or undefined when not found. */
  file?: string;
  cases: HarnessCase[];
  styles: string[];
  wrapper?: string;
}

const HARNESS_CSS = `
.ip-harness{font-family:system-ui,sans-serif;padding:24px;display:grid;gap:16px;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));align-items:start}
.ip-harness-head{grid-column:1/-1;margin:0;font:600 14px/1.4 system-ui,sans-serif;color:#555}
.ip-harness-cell{border:1px dashed #c8c8d0;border-radius:8px;padding:12px;display:flex;flex-direction:column;gap:10px;min-width:0}
.ip-harness-label{font:12px/1.4 ui-monospace,monospace;color:#666;word-break:break-word;margin:0}
.ip-harness-stage{display:flex;align-items:center;justify-content:flex-start;min-height:32px}
.ip-harness-error{color:#b00020;font:12px/1.4 ui-monospace,monospace;white-space:pre-wrap}
`;

/*
 * QUIET_CAUGHT_DOC (#1667): both rendering modules give their root an `onCaughtError` that stays silent for errors
 * their own `Boundary` catches. A component rendered on its own often needs props only the app passes (Ledgerly's
 * `<InvoiceTable invoices={…}>`), so it throws and the cell's `Boundary` shows "needs props" in its place. That is
 * the designed outcome, not an app error, but React's default `onCaughtError` logged it as a page error with a stack
 * on every Library open. Errors caught by any other boundary (the app's own, in its wrapper) are logged as before.
 */

/** Source of the harness module: imports the component and mounts the grid. No JSX, so it needs no transform. */
export function harnessModuleSource(info: HarnessModuleInfo): string {
  const head = [
    IMPORT_REACT,
    ...info.styles.map((s) => importBare(`/${s}`)),
    importModOrEmpty(info.file && `/${info.file}`),
    importWrapperOrNone(info.wrapper && `/${info.wrapper}`),
  ];
  // The first case is always the defaults (see distinctCases).
  const cases = info.cases.map((c, i) => ({ props: c, label: i === 0 ? defaultsLabel(c) : caseLabel(c) }));
  // `React`, `createRoot`, `Mod` and `Wrapper` come from the lines above (see codegen.ts).
  const body = moduleCode`
    const h = React.createElement;
    // The root's onCaughtError (React 19; React 18 ignores the option), see QUIET_CAUGHT_DOC (#1667).
    function quietCaught(Ours) { return function (error, info) { if (info && info.errorBoundary instanceof Ours) return; console.error(error); }; }
    const NAME = ${JSON.stringify(info.name)};
    const FILE = ${JSON.stringify(info.file ?? null)};
    const CASES = ${JSON.stringify(cases)};
    const C = Mod[NAME] ?? (Mod.default && (Mod.default.name === NAME || Mod.default.displayName === NAME) ? Mod.default : undefined);
    const style = document.createElement("style");
    style.textContent = ${JSON.stringify(HARNESS_CSS)};
    document.head.appendChild(style);
    class Boundary extends React.Component {
      constructor(p) { super(p); this.state = { error: null }; }
      static getDerivedStateFromError(error) { return { error }; }
      render() { return this.state.error ? h("div", { className: "ip-harness-error", role: "alert" }, "Couldn't render with these props: " + (this.state.error && this.state.error.message || String(this.state.error))) : this.props.children; }
    }
    function Harness() {
      if (!C) return h("p", { className: "ip-harness-error", role: "alert" }, FILE ? "No export named " + NAME + " in " + FILE + "." : "Couldn't find a component named " + NAME + " in this project.");
      return h("main", { className: "ip-harness", "data-inspa-harness": NAME },
        h("p", { className: "ip-harness-head" }, "<" + NAME + "> · " + FILE + " · " + CASES.length + (CASES.length === 1 ? " variant" : " variants")),
        CASES.map((c, i) => h("section", { key: i, className: "ip-harness-cell", "data-testid": "harness-cell", "aria-label": c.label },
          h("p", { className: "ip-harness-label" }, c.label),
          h("div", { className: "ip-harness-stage" }, h(Boundary, null, h(Wrapper, null, h(C, c.props)))))));
    }
    createRoot(document.getElementById("root"), { onCaughtError: quietCaught(Boundary) }).render(h(Harness));
  `;
  return head.join("") + body;
}

/*
 * Component library render (#338): `/__inspa/component?name=Button&single=1&props={…}&state=hover`
 * renders ONE instance of the component with the given literal props, in the app's
 * styles and wrapper, forces an interaction state on it the same way the canvas
 * States row does (#265), and posts the tokens the render really uses to the parent
 * (the Library panel): every `var(--…)` in a rule that matches the rendered elements,
 * forced-state copies included. A component that throws without real props shows a
 * plain "needs props" message instead of an error.
 */

/** `postMessage` type the single render sends to its parent (not an `inspa:` overlay message). */
export const LIBRARY_MESSAGE = "inspa-library:render";
/** The editor's token preview message (`inspa:token-preview`), which the single render follows without the overlay. */
export const TOKEN_PREVIEW_MESSAGE = "inspa:token-preview";
/** Marker in the single render's HTML: the overlay client isn't injected there. */
export const SINGLE_MARKER = '<meta name="inspa-harness" content="single" />';
/** Module that exposes the overlay's forced-state CSS rewriting (overlay/states.ts) to the single render. */
export const STATES_VIRTUAL_ID = "virtual:inspa/states";

const LIBRARY_STATES = ["hover", "focus-visible", "active", "disabled"] as const;
export type LibraryState = (typeof LIBRARY_STATES)[number];

/** A forced state from a query parameter, or undefined. */
export function parseLibraryState(s: string | null | undefined): LibraryState | undefined {
  return (LIBRARY_STATES as readonly string[]).includes(s ?? "") ? (s as LibraryState) : undefined;
}

/** Literal props from the `props` query parameter (JSON object of strings, numbers, booleans); junk → `{}`. */
export function parseLibraryProps(json: string | null | undefined): HarnessCase {
  if (!json) return {};
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return {};
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
  const out: HarnessCase = {};
  for (const [k, x] of Object.entries(v).slice(0, 50)) {
    if (!/^[A-Za-z_$][\w$-]*$/.test(k) || k === "key" || k === "ref" || k === "dangerouslySetInnerHTML") continue;
    if (typeof x === "string" || typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x))) out[k] = x;
  }
  return out;
}

/** Children text for a single render: the first call site's plain-text children (from {@link findUses}), if any. */
export function fallbackChildren(uses: HarnessCase[]): string | undefined {
  const c = uses.find((x) => typeof x.children === "string");
  return c ? String(c.children) : undefined;
}

/** The single render's HTML: like {@link harnessHtml}, marked so the overlay client is left out. */
export function singleHtml(name: string, query: string): string {
  return harnessHtml(name, query).replace("<head>", `<head>\n    ${SINGLE_MARKER}`);
}

export interface SingleModuleInfo extends Omit<HarnessModuleInfo, "cases"> {
  props: HarnessCase;
  state?: LibraryState;
  /** Children text used when `props` has none (the first call site's). */
  children?: string;
}

const SINGLE_CSS = `
html,body{margin:0;background:transparent}
.ip-lib-stage{padding:16px;display:flex;align-items:flex-start;justify-content:flex-start;min-height:24px}
.ip-harness-error{color:#8a1c1c;background:#fff4f4;border:1px dashed #e0b4b4;border-radius:6px;padding:8px 10px;font:12px/1.45 system-ui,sans-serif;max-width:420px}
`;

/** Source of the single render module. No JSX, so it needs no transform. */
export function singleModuleSource(info: SingleModuleInfo): string {
  const head = [
    IMPORT_REACT,
    `import{forcedCss}from${JSON.stringify(STATES_VIRTUAL_ID)};`,
    ...info.styles.map((s) => importBare(`/${s}`)),
    importModOrEmpty(info.file && `/${info.file}`),
    importWrapperOrNone(info.wrapper && `/${info.wrapper}`),
  ];
  // `React`, `createRoot`, `forcedCss`, `Mod` and `Wrapper` come from the lines above (see codegen.ts).
  const body = moduleCode`
    const h = React.createElement;
    // The root's onCaughtError (React 19; React 18 ignores the option), see QUIET_CAUGHT_DOC (#1667).
    function quietCaught(Ours) { return function (error, info) { if (info && info.errorBoundary instanceof Ours) return; console.error(error); }; }
    const NAME = ${JSON.stringify(info.name)};
    const FILE = ${JSON.stringify(info.file ?? null)};
    const STATE = ${JSON.stringify(info.state ?? null)};
    const MSG = ${JSON.stringify(LIBRARY_MESSAGE)};
    const PROPS = Object.assign({}, ${JSON.stringify(info.props)});
    const KIDS = ${JSON.stringify(info.children === undefined ? [] : [info.children])};
    if (KIDS.length && PROPS.children === undefined) PROPS.children = KIDS[0];
    if (STATE === "disabled") PROPS.disabled = true;
    const C = Mod[NAME] ?? (Mod.default && (Mod.default.name === NAME || Mod.default.displayName === NAME) ? Mod.default : undefined);
    const css = document.createElement("style");
    css.textContent = ${JSON.stringify(SINGLE_CSS)};
    document.head.appendChild(css);
    function post(m) { try { if (window.parent !== window) window.parent.postMessage(Object.assign({ type: MSG, name: NAME, state: STATE }, m), "*"); } catch (e) {} }
    // The editor's instant token preview (TK-2), as the overlay takes it (#423): an explore take renders here with no
    // overlay, so it follows a token being edited from this listener (DX-20, #1997). Only from the parent; the value
    // goes on :root's inline style, null puts back what was there.
    const PREVIEWED = new Map();
    window.addEventListener("message", (e) => {
      const d = e.data;
      if (e.source !== window.parent || !d || d.type !== ${JSON.stringify(TOKEN_PREVIEW_MESSAGE)}) return;
      if (typeof d.name !== "string" || !/^--[A-Za-z0-9_-]{1,64}$/.test(d.name)) return;
      const st = document.documentElement.style;
      if (typeof d.value === "string" && d.value.length <= 200 && !/[;{}]/.test(d.value)) {
        if (!PREVIEWED.has(d.name)) PREVIEWED.set(d.name, { value: st.getPropertyValue(d.name), priority: st.getPropertyPriority(d.name) });
        st.setProperty(d.name, d.value);
      } else if (d.value === null && PREVIEWED.has(d.name)) {
        const was = PREVIEWED.get(d.name);
        PREVIEWED.delete(d.name);
        if (was.value) st.setProperty(d.name, was.value, was.priority); else st.removeProperty(d.name);
      }
    });
    const errText = (e) => (e && e.message) || String(e);
    class Boundary extends React.Component {
      constructor(p) { super(p); this.state = { error: null }; }
      static getDerivedStateFromError(error) { return { error }; }
      componentDidCatch(error) { post({ ok: false, error: errText(error) }); }
      render() { return this.state.error ? h("p", { className: "ip-harness-error", role: "alert", "data-testid": "library-needs-props" }, "<" + NAME + "> needs props to render on its own (" + errText(this.state.error) + "). Choose values for its props, or find it in the app.") : this.props.children; }
    }
    // Every "prop: value" of a rule or inline style, with the var(--…)s it uses.
    function decls(cssText) {
      const out = [];
      for (const d of String(cssText).split(";")) {
        const i = d.indexOf(":"); if (i < 0) continue;
        const value = d.slice(i + 1);
        out.push({ prop: d.slice(0, i).trim(), important: /!important/.test(value), vars: [...value.matchAll(/var\\(\\s*(--[A-Za-z0-9_-]+)/g)].map((m) => m[1]) });
      }
      return out;
    }
    function rulesOf(x) { try { return x.cssRules ? Array.from(x.cssRules) : []; } catch (e) { return []; } }
    function eachStyleRule(rules, fn) {
      for (const r of rules) {
        if (typeof r.selectorText === "string" && r.style) { fn(r); continue; }
        if (!r.cssRules) continue;
        const cond = r.media ? r.media.mediaText : null;
        if (cond && !window.matchMedia(cond).matches) continue;
        eachStyleRule(rulesOf(r), fn);
      }
    }
    // Per element and property, the last matching declaration wins (document order; specificity
    // is not compared, which is right for the usual one-class-per-rule component CSS).
    function tokensUsed(stage) {
      const els = [stage.firstElementChild, ...stage.firstElementChild.querySelectorAll("*")].slice(0, 300);
      const win = new Map();
      const apply = (i, d, selector) => { const k = i + "|" + d.prop; const cur = win.get(k); if (!cur || !cur.important || d.important) win.set(k, Object.assign({ selector }, d)); };
      for (const sheet of Array.from(document.styleSheets)) eachStyleRule(rulesOf(sheet), (r) => {
        els.forEach((el, i) => {
          try { if (!el.matches(r.selectorText)) return; } catch (e) { return; }
          for (const d of decls(r.style.cssText)) apply(i, d, r.selectorText);
        });
      });
      els.forEach((el, i) => { if (el.getAttribute("style")) for (const d of decls(el.getAttribute("style"))) apply(i, d, "style"); });
      const out = [];
      for (const d of win.values()) for (const name of d.vars) if (!out.some((t) => t.name === name && t.prop === d.prop)) out.push({ name, prop: d.prop, selector: d.selector });
      return out;
    }
    let forced = null;
    function measure(stage) {
      const root = stage && stage.firstElementChild;
      if (!root) return post({ ok: true, empty: true, tokens: [] });
      if (root.getAttribute("data-testid") === "library-needs-props") return;
      if (STATE) {
        root.setAttribute("data-inspa-force", STATE);
        if (!forced) { forced = document.createElement("style"); forced.setAttribute("data-inspa-library-forced", ""); document.head.appendChild(forced); }
        forced.textContent = forcedCss(document.styleSheets, STATE, undefined, (s) => s.ownerNode === forced || s.ownerNode === css).css;
      }
      post({ ok: true, tokens: tokensUsed(stage) });
    }
    function Single() {
      const ref = React.useRef(null);
      React.useEffect(() => { const t = setTimeout(() => measure(ref.current), 30); return () => clearTimeout(t); });
      if (!C) return h("p", { className: "ip-harness-error", role: "alert" }, FILE ? "No export named " + NAME + " in " + FILE + "." : "Couldn't find a component named " + NAME + " in this project.");
      return h("div", { className: "ip-lib-stage", ref, "data-inspa-library": NAME }, h(Boundary, null, h(Wrapper, null, h(C, PROPS))));
    }
    if (!C) post({ ok: false, error: "not found" });
    createRoot(document.getElementById("root"), { onCaughtError: quietCaught(Boundary) }).render(h(Single));
  `;
  return head.join("") + body;
}
