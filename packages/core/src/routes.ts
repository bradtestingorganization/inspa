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
 *    `{ href: "/…", label: "…" }` objects (a nav list), and the paths a page switch compares with. This is how a hand-rolled
 *    router is found (the demo app), and it labels routes the router found.
 *
 * With none of these, the result is empty (`router: "none"`) and the UI falls back
 * to the routes visited this session. Only the syntax tree is used (TypeScript
 * compiler API, one file at a time); nothing outside the project root is read.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { walkProjectFiles } from "./context.js";
import { FileCache } from "./file-cache.js";
import { PageResolver, type RouteTarget } from "./route-pages.js";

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
  /**
   * The component that draws the route (SR-1): its file (project-relative, POSIX), line
   * and name when known. Unset when it can't be resolved statically (links-only routers,
   * dynamic elements, more than one hop of re-export).
   */
  page?: { file: string; line: number; component?: string };
  /** Layout files that wrap the page and are shared by sibling routes, outer first. */
  layouts?: string[];
}

export interface RouteDiscovery {
  /** How the routes were found: the strongest source that gave any. */
  router: "react-router" | "file-routes" | "links" | "none";
  routes: AppRoute[];
  /** A React Router app with no pages yet (`<Routes>` with nothing in it): the file its routes go in. `routes` is empty. */
  emptyRouter?: string;
}

const SOURCE_FILE = /\.(?:tsx|jsx|ts|js|mts|mjs)$/;
const SKIP_FILE = /(?:\.test|\.spec|\.stories|\.d)\.[^.]+$|(?:^|[\\/])__tests__[\\/]/;
/**
 * #1894: the project's top-level test folders. A test's router stub (`createRoutesStub([{ path: "/" ... }])` in
 * `tests/setup.browser.tsx`) is not the app's router, and must not stand in for its file routes.
 */
const TEST_DIR = /^(?:tests?|e2e|cypress|playwright)\//;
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
  return parts.map((s) => (s.startsWith(":") || s === "*" ? s : s.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase()))).join(" / ");
}

const isDynamic = (p: string) => /(^|\/)(:|\*)/.test(p);

/** What a link can point at that is no page: an icon, a feed, a download, the app's own API. */
const NOT_A_PAGE = /\.(?:png|jpe?g|gif|svg|webp|avif|ico|css|json|xml|txt|csv|pdf|zip|mp[34]|webmanifest)$|^\/(?:api\/.*|index)$/i;

/** A page inside the app a link points at: `/x`, not `//host`; query and hash dropped, TanStack's `$id` as `:id`. */
function linkPath(v: string): string | null {
  if (!/^\/(?![/\\])/.test(v)) return null;
  const p = v.replace(/[?#].*$/, "").replace(/\/\$(?=[A-Za-z_])/g, "/:");
  if (NOT_A_PAGE.test(p)) return null;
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
  /** What a router route renders, as written (resolved in `discoverRoutes`). */
  target?: RouteTarget;
  /** What its parent layout routes render, outer first. */
  parents?: RouteTarget[];
  page?: AppRoute["page"];
  layouts?: string[];
  /** A file route of a framework that serves its page files and nothing else. */
  fileRouter?: boolean;
}

const stripExpr = (node: ts.Node | undefined): ts.Node | undefined => {
  while (node && (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node))) node = node.expression;
  return node;
};

/** The component tag of a JSX element expression: `<Invoices />` → `Invoices`, also inside a guard or a `<Suspense>`. */
function jsxTag(node: ts.Node | undefined): string | undefined {
  node = stripExpr(node);
  if (!node) return undefined;
  if (ts.isJsxElement(node)) {
    const inside = node.children.filter((c) => !ts.isJsxText(c) || c.text.trim());
    const only = inside.length === 1 ? jsxTag(inside[0]) : undefined;
    if (only) return only;
  }
  const open = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : undefined;
  if (!open) return undefined;
  const t = open.tagName.getText();
  return /^[A-Z]/.test(t) || t.includes(".") ? t : undefined;
}

/** `import("./x")` inside a `lazy` value, or a `{ Component }` object (RR 7.5). */
function lazyTarget(node: ts.Node | undefined): RouteTarget | undefined {
  node = stripExpr(node);
  if (!node) return undefined;
  if (ts.isObjectLiteralExpression(node)) {
    for (const prop of node.properties) {
      const name = ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop) ? propName(prop.name) : undefined;
      if (name !== "Component" && name !== "element") continue;
      if (ts.isShorthandPropertyAssignment(prop)) return { kind: "name", name: prop.name.text };
      if (ts.isPropertyAssignment(prop)) {
        const t = elementTarget(name, prop.initializer);
        if (t) return t;
      }
    }
    return undefined;
  }
  let found: RouteTarget | undefined;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const arg = n.arguments[0];
      if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
        // `import("./x").then((m) => ({ default: m.Invoices }))` names the export.
        let name: string | undefined;
        const then = n.parent;
        if (ts.isPropertyAccessExpression(then) && then.name.text === "then" && ts.isCallExpression(then.parent)) {
          const m = /\.\s*([A-Za-z_$][\w$]*)\s*[,})]/.exec(then.parent.arguments[0]?.getText() ?? "");
          if (m && m[1] !== "default") name = m[1];
        }
        // `const { Invoices } = await import("./x")` does too.
        const into = ts.isAwaitExpression(then) && ts.isVariableDeclaration(then.parent) ? then.parent.name : undefined;
        const only = into && ts.isObjectBindingPattern(into) && into.elements.length === 1 ? into.elements[0]! : undefined;
        const taken = only && (only.propertyName ?? only.name).getText();
        if (taken && taken !== "default") name = taken;
        found = { kind: "import", spec: arg.text, ...(name ? { name } : {}) };
      }
      return;
    }
    n.forEachChild(visit);
  };
  visit(node);
  return found;
}

/** The target of one route prop: `element`, `Component` / `component` or `lazy`. */
function elementTarget(name: string, init: ts.Node | undefined): RouteTarget | undefined {
  if (!init) return undefined;
  if (name === "element") {
    const t = jsxTag(init);
    return t ? { kind: "name", name: t } : undefined;
  }
  if (name === "Component" || name === "component") {
    const e = stripExpr(init);
    if (e && (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e))) return { kind: "name", name: e.getText() };
    return e ? lazyTarget(e) : undefined; // component: lazy(() => import("./x"))
  }
  if (name === "lazy") return lazyTarget(init);
  return undefined;
}

/** What a path constant such as `paths.home.path` or `ROUTES.USERS` holds: its names in, its text out. */
type ConstantReader = (names: string[]) => string | undefined;

/** The text of a path written as a string, a constant or a mix of them (`${ROUTES.users}/:id`). */
function pathText(node: ts.Node | undefined, constant: ConstantReader): string | undefined {
  node = stripExpr(node);
  if (!node) return undefined;
  const plain = stringValue(node);
  if (plain !== undefined) return plain;
  if (ts.isTemplateExpression(node)) {
    let out = node.head.text;
    for (const span of node.templateSpans) {
      const v = pathText(span.expression, constant);
      if (v === undefined) return undefined;
      out += v + span.literal.text;
    }
    return out;
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const [a, b] = [pathText(node.left, constant), pathText(node.right, constant)];
    return a === undefined || b === undefined ? undefined : a + b;
  }
  const names: string[] = [];
  let at: ts.Node = node;
  while (ts.isPropertyAccessExpression(at)) {
    names.unshift(at.name.text);
    at = at.expression;
  }
  return ts.isIdentifier(at) ? constant([at.text, ...names]) : undefined;
}

/** A React Router app's `<Routes>` with no routes in it (a comment aside), in this file. */
export function emptyRoutesElement(sf: ts.SourceFile): ts.JsxElement | ts.JsxSelfClosingElement | undefined {
  let found: ts.JsxElement | ts.JsxSelfClosingElement | undefined;
  const isEmpty = (c: ts.JsxChild) => (ts.isJsxText(c) ? c.containsOnlyTriviaWhiteSpaces : ts.isJsxExpression(c) && !c.expression);
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isJsxSelfClosingElement(n) && n.tagName.getText(sf) === "Routes") found = n;
    else if (ts.isJsxElement(n) && n.openingElement.tagName.getText(sf) === "Routes" && n.children.every(isEmpty)) found = n;
    else n.forEachChild(visit);
  };
  visit(sf);
  return found;
}

/** Routes declared with react-router in one file (JSX `<Route>`s and route objects). */
export function extractRouterRoutes(text: string, file = "routes.tsx", constants: ConstantReader = () => undefined): Found[] {
  /** What the parameter of a `.map` being read stands for. */
  const bound = new Map<string, string>();
  const constant: ConstantReader = (names) => (names.length === 1 ? bound.get(names[0]!) : undefined) ?? constants(names);
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.[cm]?ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.TSX);
  const out: Found[] = [];
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const add = (p: string, node: ts.Node, target: RouteTarget | undefined, parents: RouteTarget[]) => {
    if (p === "/*" || p === "*") return;
    out.push({
      path: p,
      source: "router",
      file,
      line: lineOf(node),
      ...(target ? { target } : {}),
      ...(parents.length ? { parents } : {}),
    });
  };

  const visit = (node: ts.Node, base: string, parents: RouteTarget[]): void => {
    // <Route path="invoices" element={…}>…</Route>
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const open = ts.isJsxElement(node) ? node.openingElement : node;
      if (/(^|\.)Route$/.test(tagName(open))) {
        const p = pathText(jsxAttr(open.attributes, "path")?.initializer, constant);
        const index = !!jsxAttr(open.attributes, "index");
        let target: RouteTarget | undefined;
        for (const k of ["element", "Component", "component", "lazy"]) target ??= elementTarget(k, jsxAttr(open.attributes, k)?.initializer);
        let next = base;
        if (p !== undefined) {
          next = joinRoute(base, p);
          add(next, open, target, parents);
        } else if (index) add(base, open, target, parents);
        if (ts.isJsxElement(node)) {
          const inner = target ? [...parents, target] : parents;
          for (const c of node.children) visit(c, next, inner);
        }
        return;
      }
    }
    // ["", "drafts/:id"].map((path) => ({ path, element: … }))
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "map") {
      const list = stripExpr(node.expression.expression);
      const each = node.arguments[0];
      const param = each && ts.isArrowFunction(each) ? each.parameters[0]?.name : undefined;
      const texts = list && ts.isArrayLiteralExpression(list) ? list.elements.map(stringValue) : [];
      if (param && ts.isIdentifier(param) && texts.length && texts.every((t) => t !== undefined)) {
        for (const t of texts) {
          bound.set(param.text, t);
          visit((each as ts.ArrowFunction).body, base, parents);
        }
        bound.delete(param.text);
        return;
      }
    }
    // { path: "invoices", element: …, children: [...] }
    if (ts.isObjectLiteralExpression(node)) {
      let p: string | undefined;
      let index = false;
      let hasElement = false;
      let answersData = false;
      let hasChildren = false;
      let target: RouteTarget | undefined;
      for (const prop of node.properties) {
        // async lazy() { const { Invoices } = await import("./invoices"); return { Component: Invoices }; }
        if (ts.isMethodDeclaration(prop) && propName(prop.name) === "lazy") {
          hasElement = true;
          target ??= lazyTarget(prop.body);
        }
        if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) continue;
        const name = propName(prop.name);
        if (name === "path") p = ts.isPropertyAssignment(prop) ? pathText(prop.initializer, constant) : bound.get("path");
        if (name === "index" && ts.isPropertyAssignment(prop) && prop.initializer.kind === ts.SyntaxKind.TrueKeyword) index = true;
        if (name === "element" || name === "Component" || name === "component" || name === "lazy" || name === "children") hasElement = true;
        if (name === "children") hasChildren = true;
        if (name === "action" || name === "loader") answersData = true;
        if (name === "element" || name === "Component" || name === "component" || name === "lazy") {
          target ??= ts.isPropertyAssignment(prop)
            ? elementTarget(name, prop.initializer)
            : name !== "element" && name !== "lazy"
              ? { kind: "name", name: prop.name.getText() }
              : undefined;
        }
      }
      if (p !== undefined || (index && hasElement) || (hasChildren && target)) {
        const next = p !== undefined ? joinRoute(base, p) : base;
        // `{ path: "/" }` on its own is a cookie's or a request's options; in a list it is a route.
        if (p !== undefined && (hasElement || (p.startsWith("/") && !answersData && ts.isArrayLiteralExpression(node.parent))))
          add(next, node, target, parents);
        else if (index) add(base, node, target, parents);
        const inner = target && hasChildren ? [...parents, target] : parents;
        node.forEachChild((c) => visit(c, next, inner));
        return;
      }
    }
    node.forEachChild((c) => visit(c, base, parents));
  };
  visit(sf, "/", []);
  return out;
}

const RR_DEV_IMPORT = /from\s+["']@react-router\/dev\/routes["']/;
const TANSTACK_IMPORT = /from\s+["']@tanstack\/(?:react|solid)-router["']/;

/**
 * React Router 7 framework mode `app/routes.ts` (`@react-router/dev/routes`):
 * `index(file)`, `route(path, file, [children])`, `layout(file, [children])` and
 * `prefix(path, [children])`. Files are relative to the config's folder; each route's
 * page is its file, and the `layout` / parent `route` files around it are its layouts.
 */
export function extractRouteConfig(text: string, file = "app/routes.ts", rootLayout?: string): Found[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: Found[] = [];
  const dir = path.posix.dirname(file);
  const rel = (f: string) => path.posix.normalize(path.posix.join(dir === "." ? "" : dir, f));
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const visit = (node: ts.Node, base: string, layouts: string[]): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const fn = node.expression.text;
      const args = node.arguments;
      const str = (i: number) => stringValue(args[i]);
      const kids = (i: number) => (args[i] && ts.isArrayLiteralExpression(args[i]!) ? args[i] : undefined);
      const push = (p: string, f: string | undefined) => {
        if (p === "/*" || p === "*") return;
        out.push({
          path: p,
          source: "router",
          file,
          line: lineOf(node),
          ...(f ? { page: { file: rel(f), line: 1 } } : {}),
          ...(layouts.length ? { layouts } : {}),
        });
      };
      if (fn === "index" && str(0) !== undefined) return push(base, str(0));
      if (fn === "route" && str(0) !== undefined) {
        const p = joinRoute(base, str(0)!);
        push(p, str(1));
        const c = kids(2);
        if (c) c.forEachChild((n) => visit(n, p, str(1) ? [...layouts, rel(str(1)!)] : layouts));
        return;
      }
      if (fn === "layout" && str(0) !== undefined) {
        const c = kids(1);
        if (c) c.forEachChild((n) => visit(n, base, [...layouts, rel(str(0)!)]));
        return;
      }
      if (fn === "prefix" && str(0) !== undefined) {
        const c = kids(1);
        if (c) c.forEachChild((n) => visit(n, joinRoute(base, str(0)!), layouts));
        return;
      }
    }
    node.forEachChild((c) => visit(c, base, layouts));
  };
  // `root.tsx` beside the config wraps every route in framework mode.
  visit(sf, "/", rootLayout ? [rootLayout] : []);
  return out;
}

/**
 * TanStack Router code routes: `createRoute({ getParentRoute: () => parent, path, component })`
 * and `createRootRoute({ component })`. Paths join up the parent chain; the parents'
 * components are the layouts.
 */
export function extractTanStackRoutes(text: string, file = "router.tsx"): Found[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.[cm]?ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.TSX);
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  interface Def {
    path?: string;
    parent?: string;
    target?: RouteTarget;
    root: boolean;
    line: number;
  }
  const defs = new Map<string, Def>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      let call: ts.Expression = node.initializer;
      // createRoute({...}).lazy(...) / .update(...)
      while (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && ts.isCallExpression(call.expression.expression))
        call = call.expression.expression;
      if (ts.isCallExpression(call)) {
        const callee = call.expression.getText(sf);
        const m = /^(createRoute|createRootRoute|createRootRouteWithContext(?:<[^>]*>)?\(\))$/.exec(callee);
        const arg = call.arguments[0];
        if (m && (!arg || ts.isObjectLiteralExpression(arg))) {
          const d: Def = { root: m[1] !== "createRoute", line: lineOf(node) };
          for (const prop of arg?.properties ?? []) {
            if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) continue;
            const name = propName(prop.name);
            if (name === "path" && ts.isPropertyAssignment(prop)) d.path = stringValue(prop.initializer);
            if (name === "getParentRoute" && ts.isPropertyAssignment(prop)) {
              let e: ts.Node | undefined = prop.initializer;
              if (e && ts.isArrowFunction(e)) e = e.body;
              e = stripExpr(e);
              if (e && ts.isIdentifier(e)) d.parent = e.text;
            }
            if (name === "component") {
              d.target ??= ts.isPropertyAssignment(prop) ? elementTarget("component", prop.initializer) : { kind: "name", name: "component" };
            }
          }
          defs.set(node.name.text, d);
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(sf);
  const out: Found[] = [];
  for (const [, d] of defs) {
    if (d.root || d.path === undefined) continue;
    let p = d.path;
    const parents: RouteTarget[] = [];
    const seen = new Set<string>();
    for (let up = d.parent; up && !seen.has(up); ) {
      seen.add(up);
      const pd = defs.get(up);
      if (!pd) break;
      if (pd.path !== undefined) p = joinRoute(pd.path.startsWith("/") ? pd.path : `/${pd.path}`, p);
      if (pd.target) parents.unshift(pd.target);
      up = pd.parent;
    }
    const full = joinRoute("/", p);
    if (full === "/*" || full.endsWith("/$")) continue;
    const tanPath = full.replace(/\/\$([^/]+)/g, "/:$1");
    out.push({
      path: tanPath,
      source: "router",
      file,
      line: d.line,
      ...(d.target ? { target: d.target } : {}),
      ...(parents.length ? { parents } : {}),
    });
  }
  return out;
}

/** Static in-app link targets in one file, with the link's text or its object's `label`. */
export function extractLinks(text: string, file = "App.tsx"): Found[] {
  if (!text.includes("/")) return [];
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.[cm]?ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.TSX);
  const out: Found[] = [];
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const open = ts.isJsxElement(node) ? node.openingElement : node;
      const notAPage = tagName(open) === "link" || !!jsxAttr(open.attributes, "download"); // a stylesheet, an icon, a download
      for (const attrName of notAPage ? [] : ["href", "to"]) {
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
      // `{ layout: "/admin", path: "/profile", component: … }`: the page lists of Creative Tim's and Horizon's dashboards.
      const inLayout: { layout?: string; path?: string } = {};
      let target: RouteTarget | undefined;
      for (const prop of node.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        const name = propName(prop.name);
        if (name === "component" || name === "element") target = elementTarget("element", prop.initializer) ?? elementTarget("component", prop.initializer);
        const v = stringValue(prop.initializer);
        if (v === undefined || !name) continue;
        if (name === "rel") {
          p = null; // `{ rel: "icon", href: "/x" }`: a tag of the page's head
          break;
        }
        if (name === "layout" || name === "path") inLayout[name] = v;
        if (name === "href" || name === "to") p = linkPath(v);
        else if (LABEL_KEYS.has(name) && v.trim()) label ??= v.trim();
      }
      const page = inLayout.layout?.startsWith("/") && inLayout.path?.startsWith("/") ? linkPath(joinRoute(inLayout.layout, inLayout.path.slice(1))) : null;
      p ??= page;
      if (p) out.push({ path: p, ...(label ? { label } : {}), source: "link", file, line: lineOf(node), ...(page && target ? { target } : {}) });
    } else {
      // A page an app switches to by hand: `pathname === "/board"`, or `case "/board":`.
      const [value, against] =
        ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken].includes(node.operatorToken.kind)
          ? [node.right, node.left]
          : ts.isCaseClause(node)
            ? [node.expression, node.parent.parent.expression]
            : [];
      const p = value && ts.isStringLiteralLike(value) && /path|route|location/i.test(against!.getText(sf)) ? linkPath(value.text) : null;
      if (p) out.push({ path: p, source: "link", file, line: lineOf(node) });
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
  const parts = noExt.split("/");
  // #1894: a `_` segment is pathless (TanStack `_authenticated/`, Remix `_auth.login`) and `_index` is its folder's
  // index route. A file that is itself a `_` name (`__root`, `_layout`, `_app`, `_document`, `_auth.tsx`), or the
  // `route` file of a pathless folder, is a layout, not a page.
  const flat = (raw: string) => (/^\[[^\]]*\]$/.test(raw) ? [raw] : raw.split("."));
  // `[.]` writes a dot that is part of the address: `sitemap[.]xml` is a file the app serves, not a page.
  if (parts.some((p) => p.includes("[.]") || p.startsWith("+") || p.startsWith("-"))) return null;
  const last = flat(parts[parts.length - 1]!);
  if (last.length > 1 && last[last.length - 1] === "lazy") last.pop();
  const stem = last[last.length - 1]!;
  if ((stem.startsWith("_") && stem !== "_index") || (last.length > 1 && /^(?:server|client)$/.test(stem))) return null;
  if (stem === "route" && parts.length > 1 && parts[parts.length - 2]!.startsWith("_")) return null;
  for (const [i, raw] of parts.entries()) {
    if (/^\(.*\)$/.test(raw)) continue; // (group) folders
    // Remix flat routes: `invoices.$id` → `invoices/$id`; `$id_` leaves its layout and `users+` is a plain folder.
    for (const piece of i === parts.length - 1 ? last : flat(raw)) {
      const s = piece.length > 1 ? piece.replace(/[_+]$/, "") : piece;
      if (s === "index" || s === "_index" || s === "route" || s === "" || s.startsWith("_")) continue;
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
 * The layout files around a file route, outer first: Next App Router `layout.*` in each
 * ancestor folder, Next Pages Router `_app.*`, TanStack `__root.*` and Remix / RR `root.*`
 * (next to the routes folder), and `_layout.*` folder layouts.
 */
export function fileRouteLayouts(root: string, rel: string, next: boolean): string[] {
  const out: string[] = [];
  const parts = rel.split("/");
  parts.pop();
  const exts = ["tsx", "jsx", "ts", "js"];
  const has = (dir: string, stem: string) => {
    for (const e of exts) {
      const f = dir ? `${dir}/${stem}.${e}` : `${stem}.${e}`;
      if (f !== rel && existsSync(path.join(root, f))) return f;
    }
    return undefined;
  };
  const isApp = next && /^(?:src\/)?app\//.test(rel);
  const isPages = next && /^(?:src\/)?pages\//.test(rel);
  if (isPages) {
    const app = has(rel.startsWith("src/") ? "src/pages" : "pages", "_app");
    if (app) out.push(app);
    return out;
  }
  if (!isApp) {
    // TanStack `__root` in the routes folder; Remix / RR 7 `root` beside `app/routes`.
    const routesDir = FILE_ROUTE_DIRS.find((d) => rel.startsWith(`${d}/`));
    if (routesDir) {
      const r = has(routesDir, "__root") ?? has(path.posix.dirname(routesDir) === "." ? "" : path.posix.dirname(routesDir), "root");
      if (r) out.push(r);
    }
  }
  // TanStack: a folder's `route.tsx`, or the file named like the folder beside it (`settings.tsx`), wraps what is in it.
  const tanstack = out.some((f) => /\/__root\.\w+$/.test(f)) ? out[0]!.split("/").length - 1 : 0;
  for (let i = 1; i <= parts.length; i++) {
    const dir = parts.slice(0, i).join("/");
    const f = has(dir, isApp ? "layout" : "_layout");
    if (f && !out.includes(f)) out.push(f);
    if (!tanstack || i <= tanstack) continue;
    const own = has(dir, "route") ?? has(parts.slice(0, i - 1).join("/"), parts[i - 1]!);
    if (own && !out.includes(own)) out.push(own);
  }
  return out;
}

/** Whether a route file has a component to show. */
function drawsPage(abs: string): boolean {
  try {
    return /\bexport\s+default\b|\bas\s+default\b|\bcreateFileRoute\b/.test(readFileSync(abs, "utf8"));
  } catch {
    return false;
  }
}

/** The component a TanStack file route's `component:` names, resolved to where it is written; undefined otherwise. */
function fileRouteComponent(abs: string, rel: string, resolver: PageResolver): AppRoute["page"] | undefined {
  if (!/\.[jt]sx?$/.test(rel)) return undefined;
  try {
    const text = readFileSync(path.join(abs, rel), "utf8");
    const m = /\bcreateFileRoute\s*\(\s*(?:"[^"]*"|'[^']*'|`[^`]*`)?\s*\)\s*\(\s*\{[\s\S]*?\bcomponent\s*:\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)/.exec(
      text,
    );
    return m ? resolver.resolve(rel, { kind: "name", name: m[1]! }) : undefined;
  } catch {
    return undefined;
  }
}

/** What one source file declares: router routes and in-app links (before page resolution). */
interface FileRoutes {
  router: Found[];
  links: Found[];
  /** It has a React Router `<Routes>` with nothing in it. */
  empty?: boolean;
}

/**
 * One cache per project root (#1285): a file is re-read and re-parsed only when it changed (or, for an RR 7
 * `routes.ts`, when its `root.*` layout appeared or went). Every `/api/routes` call used to parse every source
 * file again, which held the server (and a designer's first text lookup) up on a busy machine.
 */
const routeCaches = new Map<string, FileCache<FileRoutes>>();

function routeCache(abs: string): FileCache<FileRoutes> {
  let c = routeCaches.get(abs);
  if (!c) routeCaches.set(abs, (c = new FileCache<FileRoutes>()));
  return c;
}

/** Files parsed (cache misses) for `root` since its route cache was created; for tests and benchmarks. */
export function routeScanParses(root: string): number {
  return routeCaches.get(path.resolve(root))?.computed ?? 0;
}

/** Forget cached route scans (one root, or all). */
export function clearRouteCache(root?: string): void {
  if (root === undefined) routeCaches.clear();
  else routeCaches.delete(path.resolve(root));
}

/** A file route discovery reads: a source file, not a test, story or declaration, outside node_modules. */
const isRouteSource = (rel: string) => SOURCE_FILE.test(rel) && !SKIP_FILE.test(rel) && !TEST_DIR.test(rel) && !rel.split("/").includes("node_modules");

function scanRouteFile(abs: string, f: string, rel: string, dep: (p: string) => void): FileRoutes {
  const out: FileRoutes = { router: [], links: [] };
  let text: string;
  try {
    text = readFileSync(f, "utf8");
  } catch {
    return out;
  }
  try {
    if (ROUTER_IMPORT.test(text)) {
      const resolver = new PageResolver(abs);
      const constant: ConstantReader = (names) => {
        const found = resolver.constant(rel, names);
        if (found && found.file !== rel) dep(path.join(abs, found.file));
        return found?.value;
      };
      out.router.push(...extractRouterRoutes(text, rel, constant));
      if (!out.router.length && text.includes("<Routes"))
        out.empty = !!emptyRoutesElement(ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
    } else if (RR_DEV_IMPORT.test(text)) {
      const dir = path.posix.dirname(rel);
      const candidates = ["tsx", "jsx", "ts", "js"].map((e) => (dir === "." ? `root.${e}` : `${dir}/root.${e}`));
      for (const c of candidates) dep(path.join(abs, c));
      const rootLayout = candidates.find((c) => existsSync(path.join(abs, c)));
      out.router.push(...extractRouteConfig(text, rel, rootLayout));
    } else if (TANSTACK_IMPORT.test(text) && text.includes("createRoute")) out.router.push(...extractTanStackRoutes(text, rel));
    out.links.push(...extractLinks(text, rel));
  } catch {
    /* unparsable file: skip */
  }
  return out;
}

/** A copy of a cached route a caller may change (discoverRoutes sets `page` and `layouts` on its routes). */
const copyFound = (r: Found): Found => ({
  ...r,
  ...(r.page ? { page: { ...r.page } } : {}),
  ...(r.parents ? { parents: [...r.parents] } : {}),
  ...(r.layouts ? { layouts: [...r.layouts] } : {}),
});

/**
 * Fill the route scan's per-file cache, yielding to the event loop every few milliseconds (#1285), so the first
 * `/api/routes` of a project (the editor asks for it while the app's screens load) does not hold the server up for
 * the whole parse. {@link discoverRoutes} then answers from the cache. Same files and results; never throws.
 */
export async function warmRouteScan(root: string, sliceMs = 8): Promise<void> {
  const abs = path.resolve(root);
  const cache = routeCache(abs);
  let since = performance.now();
  try {
    for (const f of walkProjectFiles(abs)) {
      const rel = toPosix(path.relative(abs, f));
      if (!isRouteSource(rel)) continue;
      cache.get(f, (dep) => scanRouteFile(abs, f, rel, dep));
      if (performance.now() - since >= sliceMs) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        since = performance.now();
      }
    }
  } catch {
    /* best effort: discoverRoutes reports nothing worse */
  }
}

/** What the addresses of a route look like. A root catch-all of a file router other than Next's is its "not found" page. */
function routePattern(route: string): RegExp {
  const parts = route.split("/").filter(Boolean);
  const body = parts.map((s) => (s === "*" ? "/.+" : s.startsWith(":") ? "/[^/]+" : `/${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`)).join("");
  return new RegExp(`^${body || "/"}$`);
}

/**
 * `<Route path="account/*" element={<Account />}>` whose page has `<Routes>` of its own: those start at `/account`. A
 * splat with none is one page at its own address.
 */
function mountDescendants(router: Found[]): void {
  const splats = router.filter((r) => r.path.endsWith("/*"));
  if (!splats.length) return;
  const own = new Map<string, Found[]>();
  for (const r of router) own.set(r.file, [...(own.get(r.file) ?? []), r]);
  const inside = new Set(splats.flatMap((s) => (s.page && s.page.file !== s.file ? (own.get(s.page.file) ?? []) : [])));
  const out: Found[] = router.filter((r) => !inside.has(r) && !splats.includes(r));
  const mount = (s: Found, base: string, depth: number) => {
    const at = joinRoute(base, s.path).slice(0, -2) || "/";
    const kids = s.page && s.page.file !== s.file && depth < 5 ? (own.get(s.page.file) ?? []) : [];
    if (!kids.length) out.push({ ...s, path: at });
    for (const k of kids) {
      if (k.path.endsWith("/*")) mount(k, at, depth + 1);
      else out.push({ ...k, path: joinRoute(at, k.path.slice(1)) });
    }
  };
  for (const s of splats) if (!inside.has(s)) mount(s, "/", 0);
  router.splice(0, router.length, ...out);
}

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
  const cache = routeCache(abs);
  const seen = new Set<string>();
  let emptyRouter: string | undefined;

  for (const f of walkProjectFiles(abs)) {
    const rel = toPosix(path.relative(abs, f));
    if (next && !SKIP_FILE.test(rel)) {
      const nextDir = NEXT_DIRS.find(([d]) => rel.startsWith(d));
      const p = nextDir?.[1](rel.slice(nextDir[0].length));
      if (p && !NOT_A_PAGE.test(p)) files.push({ path: p, source: "file", file: rel, line: 1 });
    }
    // #1894: Astro pages (`src/pages/**/*.astro`) are file routes too; a React island is not the screen's page.
    if (!next && rel.startsWith("src/pages/") && rel.endsWith(".astro")) {
      const p = fileRoutePath(rel.slice("src/pages/".length));
      if (p && !NOT_A_PAGE.test(p)) files.push({ path: p, source: "file", file: rel, line: 1, fileRouter: true });
    }
    if (!isRouteSource(rel)) continue;
    seen.add(f);
    const found = cache.get(f, (dep) => scanRouteFile(abs, f, rel, dep));
    if (found) {
      router.push(...found.router.map(copyFound));
      links.push(...found.links.map(copyFound));
      if (found.empty) emptyRouter ??= rel;
    }
    const dir = next ? undefined : fileDirs.find((d) => rel.startsWith(d));
    if (dir && /\.(?:tsx|jsx)$/.test(rel)) {
      const p = fileRoutePath(rel.slice(dir.length));
      // A root splat is these routers' "not found" page, and a Remix or React Router file with no component answers data.
      if (p && p !== "/*" && !(dir === "app/routes/" && !drawsPage(f))) files.push({ path: p, source: "file", file: rel, line: 1 });
    }
  }

  cache.prune(seen);

  // The app's own router has no page yet: a file in `src/pages`, or a link in a part, is not one.
  if (emptyRouter && !router.length && !next) return { router: "react-router", routes: [], emptyRouter };

  // SR-1: what draws each route. Router routes follow their element's import; file
  // routes are their own page, wrapped by the layout files their folder has.
  const resolver = new PageResolver(abs);
  for (const r of router) {
    try {
      const page = r.target ? resolver.resolve(r.file, r.target) : undefined;
      if (page) r.page = page;
      const layouts = (r.parents ?? []).map((t) => resolver.resolve(r.file, t)?.file).filter((f): f is string => !!f);
      if (layouts.length) r.layouts = [...new Set(layouts)];
    } catch {
      /* leave page unset */
    }
  }
  for (const r of files) {
    // #1894: a TanStack file route names its component (`createFileRoute("/")({ component: Dashboard })`), often
    // imported from a feature folder: that component's file draws the screen, not the route file.
    const tanstack = fileRouteComponent(abs, r.file, resolver);
    if (tanstack) r.fileRouter = true;
    r.page = tanstack ?? { file: r.file, line: 1 };
    const layouts = [...new Set(fileRouteLayouts(abs, r.file, next).map((f) => fileRouteComponent(abs, f, resolver)?.file ?? f))].filter(
      (f) => f !== r.page?.file,
    );
    if (layouts.length) r.layouts = layouts;
  }

  mountDescendants(router);

  // A layout route and its index child share a path (`/` with `<Root>` and `index <Home>`):
  // the page is the deepest one's, so the shell is never a screen's page. The first
  // entry keeps its declaration line.
  const deepest = new Map<string, Found>();
  const depth = (r: Found) => (r.parents?.length ?? 0) + (r.layouts?.length ?? 0);
  for (const r of router) {
    const d = deepest.get(r.path);
    if (!d || depth(r) > depth(d)) deepest.set(r.path, r);
  }
  for (const r of router) {
    const d = deepest.get(r.path)!;
    if (d === r) continue;
    if (d.page) r.page = d.page;
    else delete r.page;
    if (d.layouts) r.layouts = d.layouts;
    else delete r.layouts;
  }

  const primary = router.length ? router : files;
  // Where the framework makes a page of each file and of nothing else, a link that fits none of them is broken or leads
  // outside the app.
  const complete = !router.length && files.length > 0 && (next || files.some((r) => r.fileRouter));
  const exact = (p: string) => p.split("/").length - (p.endsWith("/*") ? 0.5 : 0);
  // The most exact address first: `/docs/:slug` draws `/docs/start` when `/*` would too.
  const patterns = complete ? files.map((r) => ({ r, re: routePattern(r.path) })).sort((a, b) => exact(b.r.path) - exact(a.r.path)) : [];
  const leads = links.filter((l) => !primary.some((r) => r.path === l.path) && !l.path.includes(":"));
  const drawnBy = new Map(leads.map((l) => [l, patterns.find(({ re }) => re.test(l.path))?.r]));
  const pages = complete ? leads.filter((l) => drawnBy.get(l)) : leads;
  // What draws a page of a dashboard's page list; a menu's link to it may come first.
  const listed = new Map(pages.flatMap((l) => (l.target ? [[l.path, resolver.resolve(l.file, l.target)] as const] : [])));
  for (const l of pages) {
    const page = drawnBy.get(l)?.page ?? listed.get(l.path);
    if (page) l.page = page;
  }
  // `pages/[...slug]` has no address of its own to show: the pages it draws are in the list.
  const spent = pages.some((l) => drawnBy.get(l)?.path === "/*");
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
      ...(r.page ? { page: r.page } : {}),
      ...(r.layouts?.length ? { layouts: r.layouts } : {}),
    });
  };
  for (const r of primary) {
    // `sign-in/[[...step]]` answers `/sign-in` too: that page needs no example.
    if (/\[\[\.\.\.[^/]+\]\][^/]*(?:\/page\.\w+)?$/.test(r.file)) put({ ...r, path: r.path.replace(/\/\*$/, "") || "/" });
    else if (!(spent && r.path === "/*")) put(r);
  }
  for (const r of links) if (byPath.has(r.path) || pages.includes(r)) put(r);
  const routes = [...byPath.values()].sort((a, b) => (a.path === "/" ? -1 : b.path === "/" ? 1 : a.path.localeCompare(b.path)));
  return { router: kind, routes };
}
