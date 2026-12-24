/**
 * Component catalogue (#1607, DS-1's component half; master doc › PM-Specs-TK, PF-Features › Components): the repo's
 * components as the design-system site (#1509) and the design system panel (#1534) show them. Built on the component
 * catalog (`components.ts`, #210: its scan, prop extraction and call sites, not a fork of them) and the route → page
 * map (`routes.ts`, SR-1).
 *
 * For each component:
 *   - `exportName`: how its file exports it (`default` for a default export, else its name).
 *   - `props`: name, type as written, `required`, `default` (from the destructuring).
 *   - `variants`: one per story of a sibling `X.stories.tsx` (CSF `export const Primary = { args: {…} }`, literal args
 *     only), then one per value of each union-literal prop (`variant?: "primary" | "secondary"` gives two), else one
 *     `Default`. Every variant's props are fixtures: literals written in the component's own source or its stories,
 *     never values from the app's call sites or data, so a still never shows real data.
 *   - `usedOn`: the routes whose page (or layout) renders it, directly or through other components, with how many of
 *     its call sites each reaches.
 *   - `stillUrl`: the first variant's still, when the app serves the component harness (not a Next app yet, #1219).
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { type InspaConfig, loadConfig } from "./context.js";
import { componentScan, type ComponentProp } from "./components.js";
import { discoverRoutes, isNextProject, type RouteDiscovery } from "./routes.js";

/** A fixture prop value: what the harness's single render takes. */
export type FixtureValue = string | number | boolean;

export interface CatalogueProp {
  name: string;
  type: string;
  required: boolean;
  default?: string;
  /** The literal values of a union type. */
  values?: string[];
}

export interface CatalogueVariant {
  /** `primary`, `size: sm`, a story's name, or `Default`. */
  label: string;
  /** Where the props come from when it isn't the component's own types: `src/components/Button.stories.tsx#Primary`. */
  fixture?: string;
  props: Record<string, FixtureValue>;
}

export interface CatalogueUse {
  route: string;
  count: number;
}

export interface CatalogueComponent {
  name: string;
  /** Root-relative, POSIX. */
  file: string;
  exportName: string;
  props: CatalogueProp[];
  variants: CatalogueVariant[];
  usedOn: CatalogueUse[];
  stillUrl?: string;
}

/** At most this many variants per component (the harness's own cap is 24 cells). */
export const MAX_VARIANTS = 24;

/** `Name`, or `file#Name` when another component has the same name: the id `GET /api/components/:id` takes. */
export function componentId(name: string, file: string, clash: boolean): string {
  return clash ? `${file}#${name}` : name;
}

/** The URL of one variant's still. */
export function stillUrl(id: string, variant: string): string {
  return `/api/components/${encodeURIComponent(id)}/still?variant=${encodeURIComponent(variant)}`;
}

/** The catalogue's props: the catalog's, with `required` (not optional, no default, not inherited). */
export function catalogueProps(props: ComponentProp[]): CatalogueProp[] {
  return props.map((p) => ({
    name: p.name,
    type: p.type,
    required: !p.optional && p.default === undefined && !p.inherited,
    ...(p.default !== undefined ? { default: p.default } : {}),
    ...(p.values?.length ? { values: [...p.values] } : {}),
  }));
}

/** Whether the component takes children (declared, or through an extended HTML attributes type). */
function takesChildren(props: ComponentProp[], extendsTypes: string[]): boolean {
  return props.some((p) => p.name === "children") || extendsTypes.some((t) => /HTMLAttributes|PropsWithChildren/.test(t));
}

/** A literal from a union's value as written: `"primary"` → `primary`, `3` → 3, `true` → true. */
function literalValue(v: string): FixtureValue {
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  return v.replace(/^["'`]|["'`]$/g, "");
}

/** A literal expression's value, or undefined when it isn't one. */
function literalOf(e: ts.Expression): FixtureValue | undefined {
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (ts.isNumericLiteral(e)) return Number(e.text);
  if (e.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (e.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(e.operand)) return -Number(e.operand.text);
  return undefined;
}

/** Literal props of an object literal; other values are left out. */
function literalArgs(o: ts.ObjectLiteralExpression): Record<string, FixtureValue> {
  const out: Record<string, FixtureValue> = {};
  for (const p of o.properties) {
    if (!ts.isPropertyAssignment(p)) continue;
    const key = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : undefined;
    const v = key ? literalOf(p.initializer) : undefined;
    if (key && v !== undefined) out[key] = v;
  }
  return out;
}

/**
 * The stories of a CSF file as variants: each `export const Name = { args: {…} }` (or `satisfies`/`as` typed), with
 * the default export's `args` under each. Only literal args are kept.
 */
export function storyVariants(text: string, file = "Component.stories.tsx"): CatalogueVariant[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.[cm]?ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.TSX);
  const unwrap = (e: ts.Expression): ts.Expression =>
    ts.isSatisfiesExpression(e) || ts.isAsExpression(e) || ts.isParenthesizedExpression(e) ? unwrap(e.expression) : e;
  const argsOf = (e: ts.Expression | undefined): Record<string, FixtureValue> | undefined => {
    const o = e ? unwrap(e) : undefined;
    if (!o || !ts.isObjectLiteralExpression(o)) return undefined;
    const args = o.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === "args");
    const a = args ? unwrap(args.initializer) : undefined;
    return a && ts.isObjectLiteralExpression(a) ? literalArgs(a) : {};
  };
  let base: Record<string, FixtureValue> = {};
  const stories: { name: string; args: Record<string, FixtureValue> }[] = [];
  const metaNames = new Map<string, ts.Expression>();
  for (const st of sf.statements) {
    if (ts.isVariableStatement(st)) {
      const exported = st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) continue;
        metaNames.set(d.name.text, d.initializer);
        if (!exported || !/^[A-Z]/.test(d.name.text)) continue;
        const args = argsOf(d.initializer);
        if (args) stories.push({ name: d.name.text, args });
      }
    } else if (ts.isExportAssignment(st) && !st.isExportEquals) {
      const e = unwrap(st.expression);
      base = argsOf(ts.isIdentifier(e) ? metaNames.get(e.text) : e) ?? {};
    }
  }
  return stories.map((s) => ({ label: s.name, fixture: `${file}#${s.name}`, props: { ...base, ...s.args } }));
}

/** The variants of a component: its stories, then one per union-literal value, else `Default`. */
export function componentVariants(c: { name: string; props: ComponentProp[]; extends: string[] }, stories: CatalogueVariant[] = []): CatalogueVariant[] {
  const children: Record<string, FixtureValue> = takesChildren(c.props, c.extends) ? { children: c.name } : {};
  const out: CatalogueVariant[] = stories.map((s) => ({ ...s, props: { ...children, ...s.props } }));
  const unions = c.props.filter((p) => p.values?.length && !p.slot && !p.inherited);
  for (const p of unions) {
    for (const v of p.values ?? []) {
      const label = unions.length === 1 ? String(literalValue(v)) : `${p.name}: ${literalValue(v)}`;
      out.push({ label, props: { ...children, [p.name]: literalValue(v) } });
    }
  }
  if (!out.length) out.push({ label: "Default", props: { ...children } });
  const seen = new Set<string>();
  return out.filter((v) => !seen.has(v.label) && (seen.add(v.label), true)).slice(0, MAX_VARIANTS);
}

/** How the file exports `name`: `default` for `export default Name` / `export default function Name`, else `name`. */
export function exportNameIn(text: string, name: string): string {
  const re = new RegExp(`export\\s+default\\s+(?:(?:async\\s+)?function\\s+|class\\s+|(?:React\\.)?(?:memo|forwardRef)\\()?${name}\\b`);
  return re.test(text) ? "default" : name;
}

/** The stories file beside a component's file, if any (root-relative). */
function storiesFile(root: string, file: string): string | undefined {
  const base = file.replace(/\.[jt]sx?$/, "");
  for (const ext of [".stories.tsx", ".stories.jsx", ".stories.ts", ".stories.js"]) {
    if (existsSync(path.join(root, base + ext))) return base + ext;
  }
  return undefined;
}

const readText = (abs: string): string => {
  try {
    return readFileSync(abs, "utf8");
  } catch {
    return "";
  }
};

/** A component's name as a route word: `InvoicesPage` → `invoices`, `CustomersRoute` → `customers`. */
const routeWord = (name: string): string => name.replace(/(Page|Route|Screen|View)$/, "").toLowerCase();

/**
 * The page files of a route the router doesn't map to a page (links-only and hand-rolled routers): the components
 * named after its last static segment (`/invoices` → `InvoicesPage`, `InvoicesRoute`, `Invoices`).
 */
export function pageFilesByName(routePath: string, components: { name: string; file: string }[]): string[] {
  const seg = routePath
    .split("/")
    .filter((s) => s && !s.startsWith(":") && s !== "*")
    .pop();
  if (!seg) return [];
  const word = seg.replace(/[-_]/g, "").toLowerCase();
  const out = new Set<string>();
  for (const c of components) {
    if (routeWord(c.name) === word && !c.file.startsWith("src/components/")) out.add(c.file);
  }
  return [...out];
}

/**
 * The routes each file's code is drawn on: a page or layout file's own, and for any other file those of every place
 * that renders one of its components.
 */
export function fileRouteReach(
  components: { name: string; file: string }[],
  callSites: Map<string, { file: string }[]>,
  routes: RouteDiscovery,
): (file: string) => Set<string> {
  const routesOfFile = new Map<string, Set<string>>();
  /** Page files: their routes are their own, never their callers' (a router or shell renders every page). */
  const pageFiles = new Set<string>();
  const add = (file: string, route: string, page = false) => {
    const s = routesOfFile.get(file) ?? new Set<string>();
    s.add(route);
    routesOfFile.set(file, s);
    if (page) pageFiles.add(file);
  };
  const namesInFile = new Map<string, string[]>();
  for (const c of components) namesInFile.set(c.file, [...(namesInFile.get(c.file) ?? []), c.name]);
  const app = components.find((c) => c.name === "App" && !c.file.startsWith("src/components/"));
  for (const r of routes.routes) {
    if (r.page) add(r.page.file, r.path, true);
    else for (const f of pageFilesByName(r.path, components)) add(f, r.path, true);
    for (const l of r.layouts ?? []) add(l, r.path);
    // A router with no layouts (links only, a hand-rolled switch): the app's root component wraps every route.
    if (!r.layouts?.length && app) add(app.file, r.path);
  }
  const memo = new Map<string, Set<string>>();
  return (file) => {
    const hit = memo.get(file);
    if (hit) return hit;
    const out = new Set<string>();
    const seen = new Set([file]);
    for (const f of seen) {
      for (const r of routesOfFile.get(f) ?? []) out.add(r);
      if (pageFiles.has(f)) continue;
      for (const name of namesInFile.get(f) ?? []) for (const site of callSites.get(name) ?? []) seen.add(site.file);
    }
    memo.set(file, out);
    return out;
  };
}

/**
 * Used on: for each component name, the routes that render it, with how many of its call sites reach each. A call
 * site in a route's page or layout file reaches that route; one inside another component reaches every route that
 * component reaches.
 */
export function usedOnRoutes(
  components: { name: string; file: string }[],
  callSites: Map<string, { file: string }[]>,
  routes: RouteDiscovery,
): Map<string, CatalogueUse[]> {
  const fileRoutes = fileRouteReach(components, callSites, routes);
  const result = new Map<string, CatalogueUse[]>();
  for (const c of components) {
    const counts = new Map<string, number>();
    for (const site of callSites.get(c.name) ?? []) {
      for (const r of fileRoutes(site.file)) counts.set(r, (counts.get(r) ?? 0) + 1);
    }
    result.set(
      c.name,
      [...counts].map(([route, count]) => ({ route, count })).sort((a, b) => b.count - a.count || a.route.localeCompare(b.route)),
    );
  }
  return result;
}

/** The catalogue of `root`'s components (#1607): shared components first, as the catalog orders them. */
export function componentCatalogue(root: string, config: InspaConfig = loadConfig(root)): CatalogueComponent[] {
  const { components, callSites } = componentScan(root, config);
  const harness = !isNextProject(root);
  const used = usedOnRoutes(components, callSites, discoverRoutes(root));
  const counts = new Map<string, number>();
  for (const c of components) counts.set(c.name, (counts.get(c.name) ?? 0) + 1);
  return components.map((c) => {
    const id = componentId(c.name, c.file, (counts.get(c.name) ?? 0) > 1);
    const stories = storiesFile(root, c.file);
    const variants = componentVariants(c, stories ? storyVariants(readText(path.join(root, stories)), stories) : []);
    return {
      name: c.name,
      file: c.file,
      exportName: exportNameIn(readText(path.join(root, c.file)), c.name),
      props: catalogueProps(c.props),
      variants,
      usedOn: used.get(c.name) ?? [],
      ...(harness && variants[0] ? { stillUrl: stillUrl(id, variants[0].label) } : {}),
    };
  });
}

/** One catalogue component by id (`Name` or `file#Name`); undefined when none. */
export function catalogueComponent(root: string, id: string, config: InspaConfig = loadConfig(root)): CatalogueComponent | undefined {
  const [file, name] = id.includes("#") ? (id.split("#", 2) as [string, string]) : [undefined, id];
  return componentCatalogue(root, config).find((c) => c.name === name && (file === undefined || c.file === file));
}
