/**
 * Route discovery (#264): the app's pages, for the UI's Pages tab, read from the
 * source so the designer can jump between them without clicking through the app.
 *
 * Three sources, merged (deduplicated by path):
 *
 * 1. **react-router** config, in files that import `react-router` / `react-router-dom`:
 *    `<Route path="…">` elements (nested routes joined to their parent) and route
 *    objects (`createBrowserRouter([{ path, children: [...] }])`); `index` routes
 *    take their parent's path.
 * 2. **File routes**, when there is no router config: `src/pages/**` or
 *    `src/routes/**` (`index` → the folder, `[id]` / `$id` → `:id`, `(group)`
 *    folders dropped, `_`-prefixed and test files skipped). In a **Next.js** app
 *    (`next.config.*` or a `next` dependency, #1173) Next's own rules are used
 *    instead: App Router `app/…/page.*` / `src/app/…` and Pages Router
 *    `pages/…` / `src/pages/…` (see `nextAppRoutePath` / `nextPagesRoutePath`).
 * 3. **Links** the app renders: static `href="/…"` / `to="/…"` JSX attributes and
 *    `{ href: "/…", label: "…" }` objects (a nav list). This is how a hand-rolled
 *    router is found (the demo app), and it labels routes the router found.
 *
 * With none of these, the result is empty (`router: "none"`) and the UI falls back
 * to the routes visited this session. Only the syntax tree is used (TypeScript
 * compiler API, one file at a time); nothing outside the project root is read.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { walkProjectFiles } from "./context.js";

export type RouteSource = "router" | "file" | "link";

export interface AppRoute {
  /** The route path, e.g. `/invoices` or `/invoices/:id`. */
  path: string;
  /** A name for the list: the nav link's text, else from the path. */
  label: string;
  /** Has `:param` or `*` segments, so it needs a value before it can be opened. */
  dynamic: boolean;
  source: RouteSource;
  /** Where it is declared (root-relative, POSIX) and the line. */
  file: string;
  line: number;
}

export interface RouteDiscovery {
  /** How the routes were found: the strongest source that gave any. */
  router: "react-router" | "file-routes" | "links" | "none";
  routes: AppRoute[];
}

const SOURCE_FILE = /\.(?:tsx|jsx|ts|js|mts|mjs)$/;
const SKIP_FILE = /(?:\.test|\.spec|\.stories|\.d)\.[^.]+$|(?:^|[\\/])__tests__[\\/]/;
const ROUTER_IMPORT = /from\s+["'](?:react-router|react-router-dom)["']|require\(\s*["'](?:react-router|react-router-dom)["']\s*\)/;
const MAX_ROUTES = 200;
const LABEL_KEYS = new Set(["label", "title", "name", "text"]);

const toPosix = (p: string) => p.split(path.sep).join("/");

/** Join a child route path to its parent, react-router style (absolute child paths stand alone). */
export function joinRoute(parent: string, child: string): string {
  const joined = child.startsWith("/") ? child : `${parent.replace(/\/+$/, "")}/${child}`;
  const clean = joined.replace(/\/{2,}/g, "/").replace(/(.)\/$/, "$1");
  return clean.startsWith("/") ? clean : `/${clean}`;
}

/** `/invoices/:id` → "Invoices / :id"; `/` → "Home". */
export function labelFromPath(p: string): string {
  const parts = p.split("/").filter(Boolean);
  if (!parts.length) return "Home";
  return parts
    .map((s) => (s.startsWith(":") || s === "*" ? s : s.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase())))
    .join(" / ");
}

const isDynamic = (p: string) => /(^|\/)(:|\*)/.test(p);

/** A link target inside the app: `/x`, not `//host`; query and hash dropped. */
function linkPath(v: string): string | null {
  if (!/^\/(?![/\\])/.test(v)) return null;
  const p = v.replace(/[?#].*$/, "");
  return p.length > 1 ? p.replace(/\/+$/, "") || "/" : p;
}

function stringValue(node: ts.Node | undefined): string | undefined {
  if (!node) return undefined;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isJsxExpression(node)) return stringValue(node.expression);
  if (ts.isParenthesizedExpression(node)) return stringValue(node.expression);
  return undefined;
}

function propName(name: ts.PropertyName | ts.JsxAttributeName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return undefined;
}

function jsxAttr(attrs: ts.JsxAttributes, name: string): ts.JsxAttribute | undefined {
  return attrs.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && propName(a.name) === name);
}

function tagName(node: ts.JsxOpeningLikeElement): string {
  return node.tagName.getText();
}

function staticText(el: ts.JsxElement): string | undefined {
  const parts: string[] = [];
  for (const c of el.children) {
    if (ts.isJsxText(c)) parts.push(c.text);
    else return undefined;
  }
  const t = parts.join(" ").replace(/\s+/g, " ").trim();
  return t || undefined;
}

interface Found {
  path: string;
  label?: string;
  source: RouteSource;
  file: string;
  line: number;
}

/** Routes declared with react-router in one file (JSX `<Route>`s and route objects). */
export function extractRouterRoutes(text: string, file = "routes.tsx"): Found[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Found[] = [];
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const add = (p: string, node: ts.Node) => {
    if (p === "/*" || p === "*") return;
    out.push({ path: p, source: "router", file, line: lineOf(node) });
  };

  const visit = (node: ts.Node, base: string): void => {
    // <Route path="invoices" element={…}>…</Route>
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const open = ts.isJsxElement(node) ? node.openingElement : node;
      if (/(^|\.)Route$/.test(tagName(open))) {
        const p = stringValue(jsxAttr(open.attributes, "path")?.initializer);
        const index = !!jsxAttr(open.attributes, "index");
        let next = base;
        if (p !== undefined) {
          next = joinRoute(base, p);
          add(next, open);
        } else if (index) add(base, open);
        if (ts.isJsxElement(node)) for (const c of node.children) visit(c, next);
        return;
      }
    }
    // { path: "invoices", element: …, children: [...] }
    if (ts.isObjectLiteralExpression(node)) {
      let p: string | undefined;
      let index = false;
      let hasElement = false;
      for (const prop of node.properties) {
        if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) continue;
        const name = propName(prop.name);
        if (name === "path" && ts.isPropertyAssignment(prop)) p = stringValue(prop.initializer);
        if (name === "index" && ts.isPropertyAssignment(prop) && prop.initializer.kind === ts.SyntaxKind.TrueKeyword) index = true;
        if (name === "element" || name === "Component" || name === "component" || name === "lazy" || name === "children") hasElement = true;
      }
      if (p !== undefined || (index && hasElement)) {
        const next = p !== undefined ? joinRoute(base, p) : base;
        if (p !== undefined && (hasElement || p.startsWith("/"))) add(next, node);
        else if (index) add(base, node);
        node.forEachChild((c) => visit(c, next));
        return;
      }
    }
    node.forEachChild((c) => visit(c, base));
  };
  visit(sf, "/");
  return out;
}

/** Static in-app link targets in one file, with the link's text or its object's `label`. */
export function extractLinks(text: string, file = "App.tsx"): Found[] {
  if (!text.includes("/")) return [];
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Found[] = [];
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const open = ts.isJsxElement(node) ? node.openingElement : node;
      for (const attrName of ["href", "to"]) {
        const v = stringValue(jsxAttr(open.attributes, attrName)?.initializer);
        const p = v === undefined ? null : linkPath(v);
        if (p) {
          const label = ts.isJsxElement(node) ? staticText(node) : undefined;
          out.push({ path: p, ...(label ? { label } : {}), source: "link", file, line: lineOf(open) });
        }
      }
    } else if (ts.isObjectLiteralExpression(node)) {
      let p: string | null = null;
      let label: string | undefined;
      for (const prop of node.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        const name = propName(prop.name);
        const v = stringValue(prop.initializer);
        if (v === undefined || !name) continue;
        if (name === "href" || name === "to") p = linkPath(v);
        else if (LABEL_KEYS.has(name) && v.trim()) label ??= v.trim();
      }
      if (p) out.push({ path: p, ...(label ? { label } : {}), source: "link", file, line: lineOf(node) });
    }
    node.forEachChild(visit);
  };
  visit(sf);
  return out;
}

/** A file-route path from a file under a pages/routes directory, or null to skip it. */
export function fileRoutePath(rel: string): string | null {
  const noExt = rel.replace(/\.[^./]+$/, "");
  const segs: string[] = [];
  for (const raw of noExt.split("/")) {
    if (raw.startsWith("_")) return null; // layouts, _app, _document
    if (/^\(.*\)$/.test(raw)) continue; // (group) folders
    // Remix flat routes: `invoices.$id` → `invoices/$id`.
    for (const s of /^\[.*\]$/.test(raw) ? [raw] : raw.split(".")) {
      if (s === "index" || s === "route" || s === "") continue;
      const param = /^\[(.+)\]$/.exec(s)?.[1];
      if (param) segs.push(param.startsWith("...") ? "*" : `:${param}`);
      else if (s.startsWith("$")) segs.push(s === "$" ? "*" : `:${s.slice(1)}`);
      else segs.push(s);
    }
  }
  return `/${segs.join("/")}`;
}

const FILE_ROUTE_DIRS = ["src/pages", "src/routes", "app/routes", "pages"];

/** One Next.js dynamic segment: `[id]` → `:id`, `[...slug]` / `[[...slug]]` → `*`; else unchanged. */
function nextSegment(s: string): string {
  const optionalCatchAll = /^\[\[\.\.\.(.+)\]\]$/.exec(s);
  if (optionalCatchAll) return "*";
  const param = /^\[(.+)\]$/.exec(s)?.[1];
  if (param) return param.startsWith("...") ? "*" : `:${param}`;
  return s;
}

/**
 * A Next.js App Router path from a file under `app/` (or `src/app/`), or null when it
 * is not a page: only `page.{tsx,jsx,ts,js,mdx}` counts (`route.ts`, layouts etc. don't);
 * `(group)` folders are dropped; `@slot` parallel routes, `_private` folders and
 * `(.)` / `(..)` / `(...)` intercepting routes are skipped.
 */
export function nextAppRoutePath(rel: string): string | null {
  const parts = rel.split("/");
  const file = parts.pop()!;
  if (!/^page\.(?:tsx|jsx|ts|js|mdx)$/.test(file)) return null;
  const segs: string[] = [];
  for (const s of parts) {
    if (s.startsWith("@") || s.startsWith("_") || s.startsWith("(.")) return null;
    if (/^\(.*\)$/.test(s)) continue;
    segs.push(nextSegment(s));
  }
  return `/${segs.join("/")}`;
}

/**
 * A Next.js Pages Router path from a file under `pages/` (or `src/pages/`), or null to
 * skip it: `pages/api/**` and `_`-prefixed files (`_app`, `_document`, `_error`) are not
 * pages; `index` is its folder.
 */
export function nextPagesRoutePath(rel: string): string | null {
  if (!/\.(?:tsx|jsx|ts|js|mdx)$/.test(rel)) return null;
  const parts = rel.replace(/\.[^./]+$/, "").split("/");
  if (parts[0] === "api") return null;
  const segs: string[] = [];
  for (const s of parts) {
    if (s.startsWith("_")) return null;
    if (s === "index") continue;
    segs.push(nextSegment(s));
  }
  return `/${segs.join("/")}`;
}

const NEXT_CONFIG = ["next.config.js", "next.config.mjs", "next.config.cjs", "next.config.ts", "next.config.mts"];

/** A Next.js app: a `next.config.*` at the root, or `next` in package.json's dependencies. */
export function isNextProject(root: string): boolean {
  if (NEXT_CONFIG.some((f) => existsSync(path.join(root, f)))) return true;
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as Record<string, unknown>;
    return ["dependencies", "devDependencies", "peerDependencies"].some((k) => {
      const deps = pkg[k];
      return !!deps && typeof deps === "object" && "next" in deps;
    });
  } catch {
    return false;
  }
}

const NEXT_DIRS: Array<[string, (rel: string) => string | null]> = [
  ["app/", nextAppRoutePath],
  ["src/app/", nextAppRoutePath],
  ["pages/", nextPagesRoutePath],
  ["src/pages/", nextPagesRoutePath],
];

/**
 * Find the app's routes under `root` (see the module doc). Never throws on a file it
 * can't parse; returns `{ router: "none", routes: [] }` when nothing is found.
 */
export function discoverRoutes(root: string): RouteDiscovery {
  const abs = path.resolve(root);
  const router: Found[] = [];
  const files: Found[] = [];
  const links: Found[] = [];
  const fileDirs = FILE_ROUTE_DIRS.map((d) => `${d}/`);
  const next = isNextProject(abs);

  for (const f of walkProjectFiles(abs)) {
    const rel = toPosix(path.relative(abs, f));
    if (next && !SKIP_FILE.test(rel)) {
      const nextDir = NEXT_DIRS.find(([d]) => rel.startsWith(d));
      const p = nextDir?.[1](rel.slice(nextDir[0].length));
      if (p) files.push({ path: p, source: "file", file: rel, line: 1 });
    }
    if (!SOURCE_FILE.test(rel) || SKIP_FILE.test(rel) || rel.split("/").includes("node_modules")) continue;
    let text: string;
    try {
      text = readFileSync(f, "utf8");
    } catch {
      continue;
    }
    try {
      if (ROUTER_IMPORT.test(text)) router.push(...extractRouterRoutes(text, rel));
      links.push(...extractLinks(text, rel));
    } catch {
      /* unparsable file: skip */
    }
    const dir = next ? undefined : fileDirs.find((d) => rel.startsWith(d));
    if (dir && /\.(?:tsx|jsx)$/.test(rel)) {
      const p = fileRoutePath(rel.slice(dir.length));
      if (p) files.push({ path: p, source: "file", file: rel, line: 1 });
    }
  }

  const primary = router.length ? router : files;
  const kind: RouteDiscovery["router"] = router.length ? "react-router" : files.length ? "file-routes" : links.length ? "links" : "none";
  const byPath = new Map<string, AppRoute>();
  const put = (r: Found) => {
    const existing = byPath.get(r.path);
    if (existing) {
      if (existing.label === labelFromPath(existing.path) && r.label) existing.label = r.label;
      return;
    }
    if (byPath.size >= MAX_ROUTES) return;
    byPath.set(r.path, {
      path: r.path,
      label: r.label ?? labelFromPath(r.path),
      dynamic: isDynamic(r.path),
      source: r.source,
      file: r.file,
      line: r.line,
    });
  };
  for (const r of primary) put(r);
  for (const r of links) put(r);
  const routes = [...byPath.values()].sort((a, b) => (a.path === "/" ? -1 : b.path === "/" ? 1 : a.path.localeCompare(b.path)));
  return { router: kind, routes };
}
