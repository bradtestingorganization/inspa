/**
 * Connectors found in the code (FR-12, master doc › E05): which element navigates where, for the
 * editor's arrows between frames. Read from the syntax tree only (TypeScript compiler API, one file
 * at a time), next to route discovery (routes.ts), so nothing is stored: every call recomputes them.
 *
 * Two kinds come from the code:
 *
 * - **link**: a JSX `href="/…"` / `to="/…"` (a `<Link>`, an `<a>`, a `<NavLink>`), a `<form
 *   action="/…">`, or a `{ href: "/…", label: "…" }` object (a nav list). Its text is the element's
 *   static text or the object's label.
 * - **redirect**: a navigation in code: `navigate("/…")`, `router.push|replace("/…")`,
 *   `history.push|replace("/…")`, `redirect("/…")` / `permanentRedirect("/…")`, or a
 *   `<Navigate to="/…">`. Its text is "after <handler>", from the enclosing function's name
 *   (`handleCreate` → "after Create") or the static text of the element whose handler it sits in.
 *
 * A template target (`` `/invoices/${id}` ``) becomes `/invoices/:param` and is matched to the
 * app's dynamic route. `from` is the routes whose screen is this file (file routes, Next pages);
 * it is empty for a file every screen can render (a nav, a layout, a shared component), which the
 * editor draws from the frame that shows the element. "Opens" (into a pinned state) and "seen"
 * (observed in Interact mode) are not found here.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { walkProjectFiles } from "./context.js";
import { renderedJsxText } from "./edit/text.js";
import { discoverRoutes, type AppRoute, type RouteDiscovery } from "./routes.js";

export type ConnectorKind = "link" | "redirect";

export interface CodeConnector {
  /**
   * `<file>:<kind>:<href>#<n>`, n counting that kind and href in the file from 1: it survives edits elsewhere in
   * the file, so a connector hidden on the canvas stays hidden after an agent edit.
   */
  id: string;
  kind: ConnectorKind;
  /** Routes whose screen is declared in this file; empty when the file is shared by every screen. */
  from: string[];
  /** The route it navigates to: a discovered route's path when one matches, else the target as written. */
  to: string;
  /** The target as written, query and hash dropped; template holes are `:param`. */
  href: string;
  /** The navigating element's text ("Globex row"), or "after Create" for a redirect in a handler. */
  text?: string;
  /** Where it is in the code, root-relative POSIX, 1-based line. */
  source: { file: string; line: number };
  found: "code";
}

export interface ConnectorDiscovery {
  connectors: CodeConnector[];
}

/** One raw connector in a file, before routes are matched. */
export interface FoundConnector {
  kind: ConnectorKind;
  href: string;
  text?: string;
  file: string;
  line: number;
  col: number;
}

const SOURCE_FILE = /\.(?:tsx|jsx|ts|js|mts|mjs)$/;
const SKIP_FILE = /(?:\.test|\.spec|\.stories|\.d)\.[^.]+$|(?:^|[\\/])__tests__[\\/]/;
const MAX_CONNECTORS = 500;
const LABEL_KEYS = new Set(["label", "title", "name", "text"]);
const REDIRECT_CALLS = new Set(["navigate", "redirect", "permanentRedirect"]);
const REDIRECT_METHODS = new Set(["push", "replace", "navigate"]);
const REDIRECT_OBJECTS = /^(?:router|history|navigation|navigator)$/i;

const toPosix = (p: string) => p.split(path.sep).join("/");

/** An in-app target: `/x`, not `//host`; query and hash dropped. */
function inAppPath(v: string): string | null {
  if (!/^\/(?![/\\])/.test(v)) return null;
  const p = v.replace(/[?#].*$/, "");
  return p.length > 1 ? p.replace(/\/+$/, "") || "/" : p;
}

/** A string or template literal as a path; `${…}` holes become `:param`. */
function targetOf(node: ts.Node | undefined): string | null {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return inAppPath(node.text);
  if (ts.isTemplateExpression(node)) {
    let s = node.head.text;
    for (const span of node.templateSpans) s += `:param${span.literal.text}`;
    return inAppPath(s);
  }
  if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) return targetOf(node.expression);
  return null;
}

function stringValue(node: ts.Node | undefined): string | undefined {
  if (!node) return undefined;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) return stringValue(node.expression);
  return undefined;
}

function propName(name: ts.PropertyName | ts.JsxAttributeName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return undefined;
}

function jsxAttr(attrs: ts.JsxAttributes, name: string): ts.JsxAttribute | undefined {
  return attrs.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && propName(a.name) === name);
}

/** An element's text when all of its children are plain text. */
function staticText(el: ts.JsxElement): string | undefined {
  const parts: string[] = [];
  for (const c of el.children) {
    if (ts.isJsxText(c)) parts.push(renderedJsxText(c.text));
    else return undefined;
  }
  const t = parts.join(" ").replace(/\s+/g, " ").trim();
  return t || undefined;
}

/** `handleCreateInvoice` → "Create invoice"; `onSave` → "Save"; `submit` → "Submit". */
export function handlerLabel(name: string): string | undefined {
  const bare = name.replace(/^(?:handle|on)(?=[A-Z])/, "");
  const words = bare
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .trim()
    .toLowerCase();
  return words ? words.replace(/^\w/, (c) => c.toUpperCase()) : undefined;
}

function nameOfFunction(node: ts.Node): string | undefined {
  if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name) return node.name.getText();
  if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && node.parent) {
    const p = node.parent;
    if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
    if (ts.isPropertyAssignment(p)) return propName(p.name);
  }
  return undefined;
}

/** "after <what>" for a redirect: the JSX element whose handler it is in, else the nearest named function. */
function redirectText(node: ts.Node): string | undefined {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isJsxAttribute(n)) {
      const open = n.parent.parent;
      const el = ts.isJsxOpeningElement(open) ? open.parent : undefined;
      const t = el && ts.isJsxElement(el) ? staticText(el) : undefined;
      if (t) return `after ${t}`;
      continue;
    }
    if (ts.isFunctionLike(n)) {
      const name = nameOfFunction(n);
      // A component (PascalCase) is not a handler: the redirect runs on render.
      if (name && !/^[A-Z]/.test(name)) {
        const label = handlerLabel(name);
        if (label) return `after ${label}`;
      }
    }
  }
  return undefined;
}

/** Is this call a navigation: `navigate(…)`, `redirect(…)`, `router.push(…)`, `history.replace(…)`? */
function isRedirectCall(call: ts.CallExpression): boolean {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return REDIRECT_CALLS.has(callee.text);
  if (ts.isPropertyAccessExpression(callee) && REDIRECT_METHODS.has(callee.name.text)) {
    const obj = callee.expression;
    const objName = ts.isIdentifier(obj) ? obj.text : ts.isPropertyAccessExpression(obj) ? obj.name.text : "";
    return REDIRECT_OBJECTS.test(objName);
  }
  return false;
}

/** Every link and redirect in one file's source. */
export function extractConnectors(text: string, file = "App.tsx"): FoundConnector[] {
  if (!text.includes("/")) return [];
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.[cm]?ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.TSX);
  const out: FoundConnector[] = [];
  const add = (kind: ConnectorKind, href: string, node: ts.Node, label?: string) => {
    const at = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    out.push({ kind, href, ...(label ? { text: label } : {}), file, line: at.line + 1, col: at.character + 1 });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const open = ts.isJsxElement(node) ? node.openingElement : node;
      const tag = open.tagName.getText();
      const label = ts.isJsxElement(node) ? staticText(node) : undefined;
      if (/(^|\.)Navigate$/.test(tag)) {
        const p = targetOf(jsxAttr(open.attributes, "to")?.initializer);
        if (p) add("redirect", p, open, redirectText(open));
      } else {
        for (const attrName of tag === "form" ? ["action"] : ["href", "to"]) {
          const p = targetOf(jsxAttr(open.attributes, attrName)?.initializer);
          if (p) add("link", p, open, label);
        }
      }
    } else if (ts.isCallExpression(node) && isRedirectCall(node)) {
      const p = targetOf(node.arguments[0]);
      if (p) add("redirect", p, node, redirectText(node));
    } else if (ts.isObjectLiteralExpression(node)) {
      let p: string | null = null;
      let label: string | undefined;
      for (const prop of node.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        const name = propName(prop.name);
        if (!name) continue;
        if (name === "href" || name === "to") p = targetOf(prop.initializer);
        else if (LABEL_KEYS.has(name)) label ??= stringValue(prop.initializer)?.trim() || undefined;
      }
      if (p) add("link", p, node, label);
    }
    node.forEachChild(visit);
  };
  visit(sf);
  return out;
}

const segments = (p: string) => p.split("/").filter(Boolean);

/**
 * The discovered route a target lands on: an exact path first, else segment by segment, where a
 * route's `:id` takes any one segment, its `*` the rest, and a target's `:param` hole only a route's
 * `:id` or `*`. Static routes beat dynamic ones. Null when none matches.
 */
export function matchRouteTarget(target: string, routes: readonly Pick<AppRoute, "path">[]): string | null {
  if (routes.some((r) => r.path === target)) return target;
  const t = segments(target);
  let best: { path: string; score: number } | null = null;
  for (const r of routes) {
    const s = segments(r.path);
    let score = 0;
    let ok = true;
    for (let i = 0; i < s.length; i++) {
      const seg = s[i]!;
      if (seg === "*") break; // the rest, whatever it is
      const tseg = t[i];
      if (tseg === undefined) {
        ok = false;
        break;
      }
      if (seg.startsWith(":")) continue;
      if (tseg.startsWith(":") || tseg !== seg) {
        ok = false;
        break;
      }
      score++;
    }
    if (ok && !s.includes("*") && s.length !== t.length) ok = false;
    if (ok && (!best || score > best.score)) best = { path: r.path, score };
  }
  return best?.path ?? null;
}

/** Routes keyed by the file that is their screen: file routes and Next pages (`source: "file"`). */
function screensByFile(routes: readonly AppRoute[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const r of routes) {
    if (r.source !== "file") continue;
    out.set(r.file, [...(out.get(r.file) ?? []), r.path]);
  }
  return out;
}

/**
 * Every connector the code declares under `root` (see the module doc), matched to the app's routes.
 * Pass `routes` when the caller already discovered them. Never throws on a file it can't parse.
 */
export function discoverConnectors(root: string, routes: RouteDiscovery = discoverRoutes(root)): ConnectorDiscovery {
  const abs = path.resolve(root);
  const screens = screensByFile(routes.routes);
  // Route discovery also lists each link's own target as a route; a declared route (router, file) wins over it,
  // so `/invoices/7` lands on `/invoices/:id`.
  const declared = routes.routes.filter((r) => r.source !== "link");
  const connectors: CodeConnector[] = [];
  for (const f of walkProjectFiles(abs)) {
    const rel = toPosix(path.relative(abs, f));
    if (!SOURCE_FILE.test(rel) || SKIP_FILE.test(rel) || rel.split("/").includes("node_modules")) continue;
    let found: FoundConnector[];
    try {
      found = extractConnectors(readFileSync(f, "utf8"), rel);
    } catch {
      continue; // unreadable or unparsable: skip
    }
    const seen = new Map<string, number>();
    for (const c of found) {
      if (connectors.length >= MAX_CONNECTORS) break;
      const key = `${c.file}:${c.kind}:${c.href}`;
      const n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      connectors.push({
        id: `${key}#${n}`,
        kind: c.kind,
        from: screens.get(c.file) ?? [],
        to: matchRouteTarget(c.href, declared) ?? matchRouteTarget(c.href, routes.routes) ?? c.href,
        href: c.href,
        ...(c.text ? { text: c.text } : {}),
        source: { file: c.file, line: c.line },
        found: "code",
      });
    }
  }
  connectors.sort((a, b) => a.source.file.localeCompare(b.source.file) || a.source.line - b.source.line);
  return { connectors };
}
