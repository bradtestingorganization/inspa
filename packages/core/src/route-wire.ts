/**
 * Route declaration codemod (SR-5, #1141): make a page a real route of the app.
 *
 * {@link addRouteDeclaration} adds one route to the app's router so `discoverRoutes` finds it with
 * its `page` set:
 *
 * - **react-router JSX**: a `<Route path element={<X />} />` beside its siblings, plus `X`'s import;
 * - **react-router route objects**: a `{ path, element: <X /> }` entry in the siblings' array, plus the import;
 * - **React Router 7 `routes.ts`** (`@react-router/dev/routes`): a `route("x", "routes/x.tsx")` entry;
 * - **an empty `<Routes>`** (a new project, with no pages yet): its first `<Route>`;
 * - **file routers** (pages/, app/ routes, Next): nothing to write, the file is the route already.
 *
 * It is a text splice, not a reprint: only the new lines are added, written the way Prettier's defaults
 * print them (the siblings' indentation, quotes, semicolons, trailing commas and absolute or relative
 * paths; attributes broken one per line past the project's `printWidth`). It refuses rather than guesses
 * ({@link RouteWireError}): a duplicate route, an unnamed dynamic segment (`/x/:`, `*`), a hand-rolled
 * router (links only), routes spread over several router files, no clear sibling list, a page that does
 * not export the component, or a result `discoverRoutes` can't read back (the file is then put back).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { discoverRoutes, emptyRoutesElement, joinRoute, type RouteDiscovery } from "./routes.js";

export type RouteWireReason =
  | "invalid"
  | "duplicate"
  | "unnamed-param"
  | "no-router"
  | "unsupported"
  | "no-export"
  | "name-taken"
  /** Repoint only: the app declares no such route. */
  | "not-found"
  /** Repoint only: the route has a page of its own already. */
  | "has-page";

export class RouteWireError extends Error {
  constructor(
    message: string,
    readonly reason: RouteWireReason,
  ) {
    super(message);
    this.name = "RouteWireError";
  }
}

export interface RouteWirePlan {
  /** How the app routes (`discoverRoutes`'s `router`). */
  router: RouteDiscovery["router"];
  /** False for a file router, whose page file is its route already. */
  changed: boolean;
  /** The router file written (root-relative, POSIX), when `changed`. */
  file?: string;
  before?: string;
  after?: string;
}

export type RouteWireResult = Omit<RouteWirePlan, "before" | "after">;

const SOURCE = /\.(?:tsx|jsx|ts|js|mts|mjs)$/;
const COMPONENT = /^[A-Z][A-Za-z0-9_$]*$/;
const PARAM = /^:[A-Za-z_$][\w$]*\??$/;
const SEGMENT = /^[A-Za-z0-9._~-]+$/;

/** The route checked and normalized (`/pricing/` → `/pricing`). Throws {@link RouteWireError}. */
export function checkRoutePath(route: string): string {
  if (typeof route !== "string" || !route.startsWith("/") || /[\s?#\\]/.test(route) || route.length > 200)
    throw new RouteWireError("A route starts with / and has no spaces, ? or #, e.g. /pricing", "invalid");
  const p = route.length > 1 ? route.replace(/\/+$/, "") : route;
  if (p === "/") return p;
  for (const seg of p.slice(1).split("/")) {
    if (!seg) throw new RouteWireError("A route has no empty segments (//)", "invalid");
    if (seg === "*" || seg === ":" || seg === ":?" || /^\$|^\[/.test(seg))
      throw new RouteWireError(`Name the dynamic segment "${seg}", e.g. /invoices/:id`, "unnamed-param");
    if (seg.startsWith(":")) {
      if (!PARAM.test(seg)) throw new RouteWireError(`"${seg}" isn't a parameter name; use letters and digits, e.g. :id`, "unnamed-param");
    } else if (!SEGMENT.test(seg)) throw new RouteWireError(`"${seg}" can't be part of a route; use letters, digits, - . _ or ~`, "invalid");
  }
  return p;
}

/** `/invoices/:id` and `/invoices/:invoiceId` are the same route. */
const pattern = (p: string) => p.replace(/:[^/]+/g, ":").replace(/\/+$/, "") || "/";

function checkFile(root: string, file: string): string {
  const rel = file.replace(/\\/g, "/");
  if (!rel || path.posix.isAbsolute(rel) || /^[A-Za-z]:/.test(rel) || rel.split("/").includes("..") || !SOURCE.test(rel))
    throw new RouteWireError("The page is a project file (src/pages/Pricing.tsx), inside the project", "invalid");
  const norm = path.posix.normalize(rel);
  if (!existsSync(path.join(root, norm))) throw new RouteWireError(`There is no page file ${norm} yet`, "invalid");
  return norm;
}

/** The project's Prettier `printWidth` from `.prettierrc(.json)` or package.json (default 80). */
function printWidth(root: string): number {
  for (const f of [".prettierrc", ".prettierrc.json"]) {
    try {
      const w = (JSON.parse(readFileSync(path.join(root, f), "utf8")) as { printWidth?: unknown }).printWidth;
      if (typeof w === "number" && w > 20) return w;
    } catch {
      /* none, or not JSON */
    }
  }
  try {
    const w = (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { prettier?: { printWidth?: unknown } }).prettier?.printWidth;
    if (typeof w === "number" && w > 20) return w;
  } catch {
    /* no package.json */
  }
  return 80;
}

const parse = (file: string, text: string) =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.[jt]sx$/.test(file) || /\.m?js$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

const propName = (n: ts.PropertyName | ts.JsxAttributeName): string | undefined => (ts.isIdentifier(n) || ts.isStringLiteral(n) ? n.text : undefined);

function literal(n: ts.Node | undefined): { text: string; quote: string } | undefined {
  while (n && (ts.isJsxExpression(n) || ts.isParenthesizedExpression(n))) n = n.expression;
  if (n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n))) return { text: n.text, quote: n.getText().charAt(0) };
  return undefined;
}

/** One list of sibling routes: a JSX parent's `<Route>` children, a route-object array, or an RR 7 config array. */
interface Container {
  base: string;
  depth: number;
  kids: ts.Node[];
  /** Each kid's literal path (undefined for index / pathless), in order. */
  paths: Array<{ text: string; quote: string } | undefined>;
}

const isRouteTag = (n: ts.Node): n is ts.JsxElement | ts.JsxSelfClosingElement =>
  (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) && /(^|\.)Route$/.test((ts.isJsxElement(n) ? n.openingElement : n).tagName.getText());
const openOf = (n: ts.JsxElement | ts.JsxSelfClosingElement) => (ts.isJsxElement(n) ? n.openingElement : n);
const jsxAttr = (open: ts.JsxOpeningLikeElement, name: string) =>
  open.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && propName(a.name) === name);

function objProp(o: ts.ObjectLiteralExpression, name: string): ts.ObjectLiteralElementLike | undefined {
  return o.properties.find((p) => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && propName(p.name) === name);
}
const isRouteObject = (n: ts.Node): n is ts.ObjectLiteralExpression =>
  ts.isObjectLiteralExpression(n) &&
  ["path", "index"].some((k) => objProp(n, k)) &&
  ["element", "Component", "lazy", "children", "index"].some((k) => objProp(n, k));

/** Route containers of a react-router file (JSX and route objects). */
function routerContainers(sf: ts.SourceFile): Container[] {
  const out: Container[] = [];
  const visit = (node: ts.Node, base: string, depth: number): void => {
    if (ts.isJsxElement(node)) {
      let next = base;
      let d = depth;
      if (isRouteTag(node)) {
        const p = literal(jsxAttr(node.openingElement, "path")?.initializer);
        if (p) next = joinRoute(base, p.text);
        d = depth + 1;
      }
      const kids = node.children.filter(isRouteTag);
      if (kids.length) out.push({ base: next, depth: d, kids, paths: kids.map((k) => literal(jsxAttr(openOf(k), "path")?.initializer)) });
      for (const c of node.children) visit(c, next, d);
      return;
    }
    if (isRouteObject(node)) {
      const pp = objProp(node, "path");
      const p = pp && ts.isPropertyAssignment(pp) ? literal(pp.initializer) : undefined;
      const next = p ? joinRoute(base, p.text) : base;
      node.forEachChild((c) => visit(c, next, depth + 1));
      return;
    }
    if (ts.isArrayLiteralExpression(node)) {
      const kids = node.elements.filter(isRouteObject);
      if (kids.length && kids.length === node.elements.length)
        out.push({
          base,
          depth,
          kids,
          paths: kids.map((k) => {
            const pp = objProp(k as ts.ObjectLiteralExpression, "path");
            return pp && ts.isPropertyAssignment(pp) ? literal(pp.initializer) : undefined;
          }),
        });
    }
    node.forEachChild((c) => visit(c, base, depth));
  };
  visit(sf, "/", 0);
  return out;
}

const RR7_FNS = new Set(["route", "index", "layout", "prefix"]);
const rr7Call = (n: ts.Node): n is ts.CallExpression => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && RR7_FNS.has(n.expression.text);

/** Route containers of an RR 7 `routes.ts`: arrays whose every element is a `route` / `index` / `layout` / `prefix` call. */
function configContainers(sf: ts.SourceFile): Container[] {
  const out: Container[] = [];
  const visit = (node: ts.Node, base: string, depth: number): void => {
    if (ts.isArrayLiteralExpression(node) && node.elements.length && node.elements.every(rr7Call)) {
      const kids = node.elements.filter((e) => {
        const fn = ((e as ts.CallExpression).expression as ts.Identifier).text;
        return fn === "route" || fn === "index";
      });
      if (kids.length)
        out.push({
          base,
          depth,
          kids,
          paths: kids.map((k) =>
            ((k as ts.CallExpression).expression as ts.Identifier).text === "route" ? literal((k as ts.CallExpression).arguments[0]) : undefined,
          ),
        });
      for (const e of node.elements) {
        const call = e as ts.CallExpression;
        const fn = (call.expression as ts.Identifier).text;
        const arg0 = literal(call.arguments[0]);
        const next = (fn === "route" || fn === "prefix") && arg0 ? joinRoute(base, arg0.text) : base;
        for (const a of call.arguments) visit(a, next, depth + 1);
      }
      return;
    }
    node.forEachChild((c) => visit(c, base, depth));
  };
  visit(sf, "/", 0);
  return out;
}

const segs = (p: string) => p.split("/").filter(Boolean);

/** The container the route belongs in: the longest parent path, then the deepest (inside the layout). */
function pickContainer(all: Container[], route: string): Container {
  const r = segs(route);
  const fits = all.filter((c) => {
    const b = segs(c.base);
    return b.length <= r.length && b.every((s, i) => s === r[i]);
  });
  if (!fits.length) throw new RouteWireError("Couldn't find where this app lists its routes, so the route wasn't added", "unsupported");
  fits.sort((a, b) => segs(b.base).length - segs(a.base).length || b.depth - a.depth);
  const [best, second] = fits;
  if (second && segs(second.base).length === segs(best!.base).length && second.depth === best!.depth)
    throw new RouteWireError("This app lists routes in more than one place at the same level, so inspa can't tell where the new one goes", "unsupported");
  return best!;
}

/** The last sibling that isn't a catch-all (`*`), which the new route goes after. */
function anchorOf(c: Container): ts.Node {
  for (let i = c.kids.length - 1; i >= 0; i--) if (c.paths[i]?.text !== "*" && c.paths[i]?.text !== "/*") return c.kids[i]!;
  throw new RouteWireError("The router only has a catch-all route here, so inspa can't tell how routes are written", "unsupported");
}

/** The whitespace before `node` on its line; it must start the line. */
function indentOf(text: string, sf: ts.SourceFile, node: ts.Node): string {
  const start = node.getStart(sf);
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const indent = text.slice(lineStart, start);
  if (/\S/.test(indent)) throw new RouteWireError("The routes here share a line, so inspa can't add one without reformatting the file", "unsupported");
  return indent;
}

/** The path as the siblings write theirs: absolute when they are, else relative to the parent route. */
function written(c: Container, route: string): string {
  const lit = c.paths.filter((p): p is { text: string; quote: string } => !!p && p.text !== "*" && p.text !== "/*" && p.text !== "/");
  const absolute = lit.length ? lit.filter((p) => p.text.startsWith("/")).length * 2 >= lit.length : false;
  if (absolute) return route;
  return c.base === "/" ? route.slice(1) : route.slice(c.base.length + 1);
}

/** Insert `entry` after `anchor` in a comma-separated list, keeping the list's trailing-comma style. */
function afterInList(text: string, anchor: ts.Node, indent: string, entry: string): { at: number; insert: string } {
  const end = anchor.getEnd();
  const m = /^\s*,/.exec(text.slice(end));
  if (m) return { at: end + m[0].length, insert: `\n${indent}${entry},` };
  return { at: end, insert: `,\n${indent}${entry}` };
}

interface Edit {
  at: number;
  /** Where the replaced text ends; an insert when unset. */
  end?: number;
  insert: string;
}

/** Applies non-overlapping edits, last first, so each offset still points into the original text. */
const apply = (text: string, edits: Edit[]) =>
  [...edits].sort((a, b) => b.at - a.at).reduce((t, e) => t.slice(0, e.at) + e.insert + t.slice(e.end ?? e.at), text);

/** The page's export for `component`: a named export of that name, else its default export. */
function pageExport(root: string, file: string, component: string): "named" | "default" {
  const sf = parse(file, readFileSync(path.join(root, file), "utf8"));
  let def = false;
  const mods = (n: ts.Node) => (ts.canHaveModifiers(n) ? (ts.getModifiers(n) ?? []) : []);
  const exported = (n: ts.Node) => mods(n).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
  for (const st of sf.statements) {
    if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && exported(st)) {
      if (mods(st).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) def = true;
      else if (st.name?.text === component) return "named";
    }
    if (ts.isVariableStatement(st) && exported(st) && st.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === component))
      return "named";
    if (ts.isExportAssignment(st) && !st.isExportEquals) def = true;
    if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause))
      for (const el of st.exportClause.elements) {
        if (el.name.text === component) return "named";
        if (el.name.text === "default") def = true;
      }
  }
  if (def) return "default";
  throw new RouteWireError(`${file} doesn't export ${component} (or a default export), so the router can't render it`, "no-export");
}

/** The import line for the page, or nothing when the router file already imports it. */
function importEdit(root: string, routerFile: string, sf: ts.SourceFile, pageFile: string, component: string): Edit | undefined {
  const imports = sf.statements.filter(ts.isImportDeclaration);
  const dir = path.posix.dirname(routerFile);
  const relSpecs = imports.map((i) => (ts.isStringLiteral(i.moduleSpecifier) ? i.moduleSpecifier.text : "")).filter((s) => s.startsWith("."));
  let spec = path.posix.relative(dir, pageFile).replace(/\.(?:tsx|jsx|ts|js|mts|mjs)$/, "");
  if (relSpecs.length && relSpecs.filter((s) => s.endsWith(".js")).length * 2 > relSpecs.length) spec += ".js";
  if (!spec.startsWith(".")) spec = `./${spec}`;
  const same = (s: string) => {
    const strip = (x: string) => path.posix.normalize(path.posix.join(dir, x)).replace(/\.(?:tsx|jsx|ts|js|mts|mjs)$/, "");
    return strip(s) === strip(spec);
  };
  // The name is already bound in the router file: fine if it is this page, else refuse.
  for (const imp of imports) {
    const c = imp.importClause;
    if (!c || !ts.isStringLiteral(imp.moduleSpecifier)) continue;
    const names = [
      c.name?.text,
      ...(c.namedBindings && ts.isNamedImports(c.namedBindings) ? c.namedBindings.elements.map((e) => e.name.text) : []),
      c.namedBindings && ts.isNamespaceImport(c.namedBindings) ? c.namedBindings.name.text : undefined,
    ];
    if (names.includes(component)) {
      if (same(imp.moduleSpecifier.text)) return undefined;
      throw new RouteWireError(`${routerFile} already uses the name ${component} for something else`, "name-taken");
    }
  }
  for (const st of sf.statements) {
    const named =
      ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name?.text === component) ||
      (ts.isVariableStatement(st) && st.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === component));
    if (named) throw new RouteWireError(`${routerFile} already declares ${component}`, "name-taken");
  }
  const kind = pageExport(root, pageFile, component);
  const last = imports[imports.length - 1];
  const quote = last && ts.isStringLiteral(last.moduleSpecifier) ? last.moduleSpecifier.getText(sf).charAt(0) : '"';
  const semi = last ? last.getText(sf).trimEnd().endsWith(";") : true;
  const line = `import ${kind === "named" ? `{ ${component} }` : component} from ${quote}${spec}${quote}${semi ? ";" : ""}`;
  if (!last) return { at: 0, insert: `${line}\n` };
  return { at: last.getEnd(), insert: `\n${line}` };
}

const unitOf = (indent: string) => (indent.includes("\t") ? "\t" : "  ");

/** The JSX `<Route>` for the route, one line or one attribute per line past `width`. */
function jsxRoute(anchor: ts.JsxElement | ts.JsxSelfClosingElement, c: Container, route: string, component: string, indent: string, width: number): string {
  const open = openOf(anchor);
  const quote = c.paths.find((p) => p)?.quote === "'" ? "'" : '"';
  const tag = open.tagName.getText();
  const useComponent = !jsxAttr(open, "element") && !!jsxAttr(open, "Component");
  const attrs = [
    route === c.base ? "index" : `path=${quote}${written(c, route)}${quote}`,
    useComponent ? `Component={${component}}` : `element={<${component} />}`,
  ];
  const one = `<${tag} ${attrs.join(" ")} />`;
  if (indent.length + one.length <= width) return one;
  const u = unitOf(indent);
  return `<${tag}\n${attrs.map((a) => `${indent}${u}${a}`).join("\n")}\n${indent}/>`;
}

/** The route object for the route, mirroring the anchor's layout and keys. */
function objectRoute(
  anchor: ts.ObjectLiteralExpression,
  c: Container,
  route: string,
  component: string,
  jsx: boolean,
  indent: string,
  width: number,
  sf: ts.SourceFile,
): string {
  const pp = objProp(anchor, "path");
  const q = (pp && ts.isPropertyAssignment(pp) ? literal(pp.initializer)?.quote : undefined) ?? c.paths.find((p) => p)?.quote ?? '"';
  const useComponent = !jsx || (!objProp(anchor, "element") && !!objProp(anchor, "Component"));
  const props = [
    route === c.base ? "index: true" : `path: ${q}${written(c, route)}${q}`,
    useComponent ? `Component: ${component}` : `element: <${component} />`,
  ];
  const multi = anchor.getText(sf).includes("\n");
  const one = `{ ${props.join(", ")} }`;
  if (!multi && indent.length + one.length + 1 <= width) return one;
  const u = unitOf(indent);
  const lastProp = anchor.properties[anchor.properties.length - 1];
  const trailing = !multi || (lastProp ? /^\s*,/.test(sf.text.slice(lastProp.getEnd())) : true);
  return `{\n${props.map((p, i) => `${indent}${u}${p}${i < props.length - 1 || trailing ? "," : ""}`).join("\n")}\n${indent}}`;
}

/** The first `<Route>` of an empty `<Routes>`, and `Route`'s import when the file doesn't have it. */
function firstRoute(text: string, sf: ts.SourceFile, routes: ts.JsxElement | ts.JsxSelfClosingElement, route: string, component: string): Edit[] {
  const indent = indentOf(text, sf, routes);
  const line = `\n${indent}${unitOf(indent)}<Route path="${route}" element={<${component} />} />\n${indent}`;
  const edits: Edit[] = [];
  if (ts.isJsxElement(routes)) {
    const end = routes.closingElement.getStart(sf);
    edits.push({ at: text.slice(0, end).trimEnd().length, end, insert: line });
  } else edits.push({ at: routes.getStart(sf), end: routes.getEnd(), insert: `<Routes>${line}</Routes>` });
  for (const st of sf.statements) {
    const names = ts.isImportDeclaration(st) ? st.importClause?.namedBindings : undefined;
    if (!names || !ts.isNamedImports(names)) continue;
    const has = (n: string) => names.elements.find((e) => e.name.text === n);
    const at = has("Routes");
    if (at && !has("Route")) edits.push({ at: at.getStart(sf), insert: "Route, " });
  }
  return edits;
}

/**
 * The change {@link addRouteDeclaration} would make, without writing it. Throws {@link RouteWireError}.
 */
export function planRouteDeclaration(root: string, route: string, file: string, component: string): RouteWirePlan {
  const abs = path.resolve(root);
  const p = checkRoutePath(route);
  const page = checkFile(abs, file);
  const found = discoverRoutes(abs);
  const same = found.routes.filter((r) => r.source !== "link" && pattern(r.path) === pattern(p));
  if (found.router === "file-routes") {
    if (same.some((r) => r.page?.file === page)) return { router: found.router, changed: false };
    if (same.length) throw new RouteWireError(`${p} is already a route, drawn by ${same[0]!.page?.file ?? same[0]!.file}`, "duplicate");
    throw new RouteWireError(`This app takes its routes from its files, and ${page} isn't where its router looks for ${p}`, "unsupported");
  }
  if (found.router === "links" || found.router === "none")
    throw new RouteWireError("This app has no router config inspa can read (its pages are switched by hand), so the route wasn't added", "no-router");
  if (same.length) throw new RouteWireError(`${p} is already a route, declared in ${same[0]!.file}:${same[0]!.line}`, "duplicate");
  const files = found.emptyRouter ? [found.emptyRouter] : [...new Set(found.routes.filter((r) => r.source === "router").map((r) => r.file))];
  if (files.length !== 1)
    throw new RouteWireError(`Routes are declared in ${files.length} files (${files.join(", ")}), so inspa can't tell where the new one goes`, "unsupported");
  const routerFile = files[0]!;
  const before = readFileSync(path.join(abs, routerFile), "utf8");
  const sf = parse(routerFile, before);
  const width = printWidth(abs);
  const edits: Edit[] = [];

  if (/from\s+["']@react-router\/dev\/routes["']/.test(before)) {
    // React Router 7 framework mode: `route("pricing", "routes/pricing.tsx")`; the file is the page, no import.
    const c = pickContainer(configContainers(sf), p);
    const anchor = anchorOf(c) as ts.CallExpression;
    const indent = indentOf(before, sf, anchor);
    const fn = p === c.base ? "index" : "route";
    const bound = sf.statements.some(
      (s) =>
        ts.isImportDeclaration(s) &&
        s.importClause?.namedBindings &&
        ts.isNamedImports(s.importClause.namedBindings) &&
        s.importClause.namedBindings.elements.some((e) => e.name.text === fn),
    );
    if (!bound) throw new RouteWireError(`${routerFile} doesn't import ${fn}() from @react-router/dev/routes`, "unsupported");
    const q = literal(anchor.arguments[0])?.quote ?? literal(anchor.arguments[1])?.quote ?? '"';
    const dir = path.posix.dirname(routerFile);
    const target = path.posix.relative(dir === "." ? "" : dir, page);
    if (target.startsWith("..")) throw new RouteWireError(`${page} is outside ${dir}/, where React Router looks for route modules`, "unsupported");
    const entry = fn === "index" ? `index(${q}${target}${q})` : `route(${q}${written(c, p)}${q}, ${q}${target}${q})`;
    edits.push(afterInList(before, anchor, indent, entry));
  } else if (/from\s+["']@tanstack\//.test(before)) {
    throw new RouteWireError("TanStack Router code routes aren't supported yet, so the route wasn't added", "unsupported");
  } else {
    if (!COMPONENT.test(component)) throw new RouteWireError("The component's name starts with a capital letter, e.g. Pricing", "invalid");
    const empty = found.emptyRouter ? emptyRoutesElement(sf) : undefined;
    if (empty) {
      edits.push(...firstRoute(before, sf, empty, p, component));
      const imp = importEdit(abs, routerFile, sf, page, component);
      if (imp) edits.push(imp);
      return { router: found.router, changed: true, file: routerFile, before, after: apply(before, edits) };
    }
    const c = pickContainer(routerContainers(sf), p);
    const anchor = anchorOf(c);
    const indent = indentOf(before, sf, anchor);
    if (isRouteTag(anchor)) {
      edits.push({ at: anchor.getEnd(), insert: `\n${indent}${jsxRoute(anchor, c, p, component, indent, width)}` });
    } else {
      const jsx = /\.(?:tsx|jsx|js|mjs)$/.test(routerFile);
      edits.push(afterInList(before, anchor, indent, objectRoute(anchor as ts.ObjectLiteralExpression, c, p, component, jsx, indent, width, sf)));
    }
    const imp = importEdit(abs, routerFile, sf, page, component);
    if (imp) edits.push(imp);
  }
  return { router: found.router, changed: true, file: routerFile, before, after: apply(before, edits) };
}

/**
 * Add `route`, drawn by `component` in the project file `file`, to the app's router (see the module doc).
 * Writes at most one file, the router file, and checks that `discoverRoutes` then finds the route with
 * `page` set to `file`; when it doesn't, the file is put back and the call refuses. Throws {@link RouteWireError}.
 */
export function addRouteDeclaration(root: string, route: string, file: string, component: string): RouteWireResult {
  const plan = planRouteDeclaration(root, route, file, component);
  if (!plan.changed || !plan.file || plan.after === undefined || plan.before === undefined) return { router: plan.router, changed: false };
  return writeAndReadBack(root, { ...plan, file: plan.file, after: plan.after }, route, file);
}

/** Writes the plan's router file and checks `discoverRoutes` reads `route` back drawn by `file`; else puts it back. */
function writeAndReadBack(root: string, plan: RouteWirePlan & { file: string; after: string }, route: string, file: string): RouteWireResult {
  const abs = path.join(path.resolve(root), plan.file);
  const raw = readFileSync(abs);
  writeFileSync(abs, plan.after);
  const p = checkRoutePath(route);
  const page = path.posix.normalize(file.replace(/\\/g, "/"));
  let ok: boolean;
  try {
    ok = discoverRoutes(root).routes.some((r) => r.source === "router" && pattern(r.path) === pattern(p) && r.page?.file === page);
  } catch {
    ok = false;
  }
  if (!ok) {
    writeFileSync(abs, raw);
    throw new RouteWireError("inspa changed the route but couldn't read it back, so it put the router file back as it was", "unsupported");
  }
  return { router: plan.router, changed: true, file: plan.file };
}

/** A route declaration found by its full path: a JSX `<Route>` or a route object, and whether it has child routes. */
function findDeclaration(
  sf: ts.SourceFile,
  route: string,
): Array<{ node: ts.JsxElement | ts.JsxSelfClosingElement | ts.ObjectLiteralExpression; kids: boolean }> {
  const out: Array<{ node: ts.JsxElement | ts.JsxSelfClosingElement | ts.ObjectLiteralExpression; kids: boolean }> = [];
  const want = pattern(route);
  const visit = (node: ts.Node, base: string): void => {
    if (isRouteTag(node)) {
      const open = openOf(node);
      const p = literal(jsxAttr(open, "path")?.initializer);
      const index = !!jsxAttr(open, "index");
      const here = p ? joinRoute(base, p.text) : base;
      if ((p || index) && pattern(here) === want) out.push({ node, kids: ts.isJsxElement(node) && node.children.some(isRouteTag) });
      node.forEachChild((c) => visit(c, here));
      return;
    }
    if (isRouteObject(node)) {
      const pp = objProp(node, "path");
      const p = pp && ts.isPropertyAssignment(pp) ? literal(pp.initializer) : undefined;
      const index = !!objProp(node, "index");
      const here = p ? joinRoute(base, p.text) : base;
      if ((p || index) && pattern(here) === want) out.push({ node, kids: !!objProp(node, "children") });
      node.forEachChild((c) => visit(c, here));
      return;
    }
    node.forEachChild((c) => visit(c, base));
  };
  visit(sf, "/");
  return out;
}

/**
 * The change {@link repointRouteDeclaration} would make, without writing it. Throws {@link RouteWireError}.
 */
export function planRouteRepoint(root: string, route: string, file: string, component: string): RouteWirePlan {
  const abs = path.resolve(root);
  const p = checkRoutePath(route);
  const page = checkFile(abs, file);
  const found = discoverRoutes(abs);
  if (found.router === "links" || found.router === "none")
    throw new RouteWireError("This app has no router config inspa can read (its pages are switched by hand), so the route wasn't changed", "no-router");
  if (found.router === "file-routes")
    throw new RouteWireError("This app takes its routes from its files, so each route has a page of its own already", "unsupported");
  const same = found.routes.filter((r) => r.source === "router" && pattern(r.path) === pattern(p));
  if (!same.length) throw new RouteWireError(`${p} isn't a route of this app yet`, "not-found");
  const declared = same[0]!;
  if (declared.page?.file === page) return { router: found.router, changed: false };
  const own = declared.page && !found.routes.some((r) => r !== declared && r.page?.file === declared.page!.file);
  if (own) throw new RouteWireError(`${p} already has a page of its own, ${declared.page!.file}`, "has-page");
  const routerFile = declared.file;
  const before = readFileSync(path.join(abs, routerFile), "utf8");
  if (/from\s+["']@react-router\/dev\/routes["']/.test(before) || /from\s+["']@tanstack\//.test(before))
    throw new RouteWireError("This kind of route config can't point a route at a new page yet, so the route wasn't changed", "unsupported");
  if (!COMPONENT.test(component)) throw new RouteWireError("The component's name starts with a capital letter, e.g. Pricing", "invalid");
  const sf = parse(routerFile, before);
  const hits = findDeclaration(sf, p);
  if (hits.length !== 1)
    throw new RouteWireError(
      hits.length
        ? `${p} is declared ${hits.length} times in ${routerFile}, so inspa can't tell which to change`
        : `Couldn't find where ${routerFile} declares ${p}`,
      "unsupported",
    );
  const { node, kids } = hits[0]!;
  if (kids) throw new RouteWireError(`${p} also draws the routes inside it, so pointing it at a new page would change them too`, "unsupported");
  const edits: Edit[] = [];
  if (ts.isObjectLiteralExpression(node)) {
    const jsx = /\.(?:tsx|jsx|js|mjs)$/.test(routerFile);
    const el = objProp(node, "element");
    const comp = objProp(node, "Component");
    const lazyProp = objProp(node, "lazy");
    if (lazyProp) throw new RouteWireError(`${p} loads its page lazily in ${routerFile}, so inspa can't point it at a new page`, "unsupported");
    if (el && ts.isPropertyAssignment(el) && jsx) edits.push({ at: el.initializer.getStart(sf), end: el.initializer.getEnd(), insert: `<${component} />` });
    else if (comp && ts.isPropertyAssignment(comp)) edits.push({ at: comp.initializer.getStart(sf), end: comp.initializer.getEnd(), insert: component });
    else if (!el && !comp) {
      const pp = objProp(node, "path") ?? objProp(node, "index");
      edits.push({ at: pp!.getEnd(), insert: `, ${jsx ? `element: <${component} />` : `Component: ${component}`}` });
    } else throw new RouteWireError(`Couldn't read what ${p} draws in ${routerFile}`, "unsupported");
  } else {
    const open = openOf(node);
    const el = jsxAttr(open, "element");
    const comp = jsxAttr(open, "Component");
    if (el?.initializer) edits.push({ at: el.initializer.getStart(sf), end: el.initializer.getEnd(), insert: `{<${component} />}` });
    else if (comp?.initializer) edits.push({ at: comp.initializer.getStart(sf), end: comp.initializer.getEnd(), insert: `{${component}}` });
    else if (!el && !comp) {
      const anchor = jsxAttr(open, "path") ?? jsxAttr(open, "index");
      edits.push({ at: anchor!.getEnd(), insert: ` element={<${component} />}` });
    } else throw new RouteWireError(`Couldn't read what ${p} draws in ${routerFile}`, "unsupported");
  }
  const imp = importEdit(abs, routerFile, sf, page, component);
  if (imp) edits.push(imp);
  return { router: found.router, changed: true, file: routerFile, before, after: apply(before, edits) };
}

/**
 * Point the route `route`, which the app declares already but which has no page of its own (a placeholder element,
 * a shared stand-in component, or no element at all), at `component` in the project file `file` (SR-6's Make it a
 * page, #1462). Rewrites that one declaration's `element` / `Component` in the router file and adds the page's
 * import; nothing else in the file changes (the old element's import stays). Refuses rather than guesses
 * ({@link RouteWireError}): no such route (`not-found`), a route with a page of its own (`has-page`), a layout route
 * with child routes, a route declared more than once or lazily, React Router 7 / TanStack configs (`unsupported`),
 * and a hand-rolled router (`no-router`). Checks that `discoverRoutes` then reads the route back with `page` set to
 * `file`; when it doesn't, the file is put back and the call refuses.
 */
export function repointRouteDeclaration(root: string, route: string, file: string, component: string): RouteWireResult {
  const plan = planRouteRepoint(root, route, file, component);
  if (!plan.changed || !plan.file || plan.after === undefined) return { router: plan.router, changed: false };
  return writeAndReadBack(root, { ...plan, file: plan.file, after: plan.after }, route, file);
}

/**
 * Takes `route`'s declaration out of the router file, with the imports only it used. `lazy`: the page that was loaded
 * by a `const X = lazy(() => import("./X"))` which went too. Throws
 * {@link RouteWireError} with nothing written: a route that holds others, one declared twice, or a router it can't read.
 */
export function removeRouteDeclaration(root: string, route: string): { file: string; lazy?: string } {
  const abs = path.resolve(root);
  const at = (r: string) => discoverRoutes(abs).routes.filter((x) => x.source === "router" && pattern(x.path) === pattern(r));
  const file = at(route)[0]?.file;
  if (!file) throw new RouteWireError(`${route} isn't a route of this app`, "not-found");
  const before = readFileSync(path.join(abs, file), "utf8");
  if (/from\s+["']@tanstack\//.test(before)) throw new RouteWireError("TanStack Router code routes aren't supported yet", "unsupported");
  const sf = parse(file, before);
  const hits: Array<{ node: ts.Node; kids: boolean }> = /from\s+["']@react-router\/dev\/routes["']/.test(before)
    ? configContainers(sf).flatMap((c) =>
        c.kids.flatMap((node, i) => {
          const own = c.paths[i] ? joinRoute(c.base, c.paths[i]!.text) : c.base;
          return pattern(own) === pattern(route) ? [{ node, kids: (node as ts.CallExpression).arguments.some(ts.isArrayLiteralExpression) }] : [];
        }),
      )
    : findDeclaration(sf, route);
  if (hits.length !== 1) throw new RouteWireError(`${route} is declared ${hits.length} times in ${file}`, "unsupported");
  const { node, kids } = hits[0]!;
  if (kids) throw new RouteWireError(`${route} also holds the routes inside it`, "unsupported");
  let start: number;
  let end = node.getEnd();
  if (ts.isArrayLiteralExpression(node.parent)) {
    start = ts.getTrailingCommentRanges(before, node.getFullStart())?.at(-1)?.end ?? node.getFullStart();
    end += /^\s*,/.exec(before.slice(end))?.[0].length ?? 0;
  } else if (isRouteTag(node) && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
    start = node.getStart(sf);
    while (/\s/.test(before[start - 1] ?? "")) start--;
  } else throw new RouteWireError(`Couldn't tell what is around ${route} in ${file}`, "unsupported");
  const names = new Set<string>();
  const collect = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) names.add(n.text);
    n.forEachChild(collect);
  };
  collect(node);
  const { text: after, lazy } = withoutUnused(file, before.slice(0, start) + before.slice(end), names);
  const raw = readFileSync(path.join(abs, file));
  writeFileSync(path.join(abs, file), after);
  if (at(route).length) {
    writeFileSync(path.join(abs, file), raw);
    throw new RouteWireError("the route was still there, so the router file was put back as it was", "unsupported");
  }
  return { file, ...(lazy ? { lazy } : {}) };
}

/** `text` without the imports, and the `const X = lazy(...)`, of those `names` nothing uses any more. */
function withoutUnused(file: string, text: string, names: ReadonlySet<string>): { text: string; lazy?: string } {
  const sf = parse(file, text);
  let lazy: string | undefined;
  const uses = new Map<string, number>();
  const count = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) uses.set(n.text, (uses.get(n.text) ?? 0) + 1);
    n.forEachChild(count);
  };
  count(sf);
  const unused = (id: ts.Identifier) => names.has(id.text) && uses.get(id.text) === 1;
  const edits: Edit[] = [];
  const line = (n: ts.Node) => {
    const end = n.getEnd();
    edits.push({ at: n.getStart(sf), end: end + (/^[ \t]*\r?\n/.exec(text.slice(end))?.[0].length ?? 0), insert: "" });
  };
  for (const st of sf.statements) {
    if (ts.isVariableStatement(st)) {
      const d = st.declarationList.declarations;
      if (d.length === 1 && ts.isIdentifier(d[0]!.name) && unused(d[0]!.name)) {
        const spec = /\bimport\(\s*["']([^"']+)["']/.exec(d[0]!.getText(sf))?.[1];
        if (spec) line(st);
        lazy ??= spec;
      }
      continue;
    }
    if (!ts.isImportDeclaration(st) || !st.importClause) continue;
    const { name, namedBindings: b } = st.importClause;
    if (!b && name && unused(name)) line(st);
    if (!b || !ts.isNamedImports(b)) continue;
    const left = b.elements.filter((e) => !unused(e.name) || (e.propertyName && uses.get(e.propertyName.text) !== 1));
    if (left.length === b.elements.length) continue;
    if (!left.length && !name) line(st);
    else if (left.length) edits.push({ at: b.getStart(sf), end: b.getEnd(), insert: `{ ${left.map((e) => e.getText(sf)).join(", ")} }` });
  }
  const after = edits.length ? apply(text, edits) : text;
  // With the last `lazy(...)` gone, its own import is unused too.
  return lazy ? { text: names.has("lazy") ? after : withoutUnused(file, after, new Set(["lazy"])).text, lazy } : { text: after };
}
