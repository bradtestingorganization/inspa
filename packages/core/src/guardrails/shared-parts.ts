/**
 * What a change reaches: the parts of the app it changes, and every place and page that shows each. A component's
 * places are its call sites; its pages are the routes that draw one of them, directly or through other components
 * (`fileRouteReach`). A stylesheet's rule reaches the components whose code names its classes, and a module that is no
 * component (a list of links, a hook) the files that import it. Read by the ask-first rule (a shared part is never
 * changed everywhere without asking), the "Only here, or everywhere?" question on a hand edit, and the counts of
 * changed pages.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import ts = require("typescript");
import { fileRouteReach } from "../component-catalogue.js";
import { componentScan } from "../components.js";
import { walkProjectFiles } from "../context.js";
import { lockedSpan } from "./ask-first.js";
import { routeMatches } from "../screen-scope.js";
import { discoverRoutes, type RouteDiscovery } from "../routes.js";

export interface SharedPart {
  /** The component (`PageHeader`), or what the changed code is called. */
  name: string;
  file: string;
  /** How many places in the code use it. */
  places: number;
  /** The routes that show it. */
  pages: string[];
}

/** One changed file: its diff hunks (from the first `@@`), as `FileDiff.diff` holds them. */
export interface ReachChange {
  file: string;
  diff: string;
}

const SOURCE = /\.(?:tsx|jsx|ts|js|mts|mjs)$/;
const NOT_APP = /\.(?:test|spec|stories)\.[^.]+$|\.d\.ts$|(?:^|\/)__tests__\//;
const STYLE = /\.(?:css|scss|sass|less)$/;

/** `local`: not exported, so only its own file uses it. */
type Component = { name: string; file: string; local?: true };

/** A use, with the name its file gives the component. */
type Site = { file: string; line: number; tag: string };

interface Reach {
  root: string;
  routes: RouteDiscovery;
  components: Component[];
  sites: Map<string, Site[]>;
  pagesOfFile: (file: string) => Set<string>;
  read(file: string): string;
  sources(): string[];
}

function reachOf(root: string): Reach {
  const abs = path.resolve(root);
  const { components, callSites } = componentScan(abs);
  const routes = discoverRoutes(abs);
  const texts = new Map<string, string>();
  let files: string[] | undefined;
  return {
    root: abs,
    routes,
    components,
    sites: callSites,
    pagesOfFile: fileRouteReach(components, callSites, routes),
    read: (file) => {
      let t = texts.get(file);
      if (t === undefined) {
        try {
          t = readFileSync(path.join(abs, file), "utf8");
        } catch {
          t = "";
        }
        texts.set(file, t);
      }
      return t;
    },
    sources: () =>
      (files ??= [...walkProjectFiles(abs)].map((f) => path.relative(abs, f).split(path.sep).join("/")).filter((f) => SOURCE.test(f) && !NOT_APP.test(f))),
  };
}

const stem = (f: string) => f.replace(/\.[^./]+$/, "").replace(/\/index$/, "");

/** Whether `from` imports `file`, by a relative path or an alias whose end is the file's own path. */
function importsFile(r: Reach, from: string, file: string): boolean {
  for (const m of r.read(from).matchAll(/(?:\bfrom|\bimport|\brequire\s*\(|\bimport\s*\()\s*["']([^"'\n]+)["']/g)) {
    const spec = m[1]!;
    if (spec.startsWith(".")) {
      const at = path.posix.join(path.posix.dirname(from), spec);
      if (at === file || stem(at) === stem(file)) return true;
    } else {
      const tail = spec.replace(/^[@~#]?\//, "").replace(/^\//, "");
      if (tail.includes("/") && (`/${file}`.endsWith(`/${tail}`) || `/${stem(file)}`.endsWith(`/${stem(tail)}`))) return true;
    }
  }
  return false;
}

/** The uses of a component. Two components of one name are told apart by what each file imports. */
function sitesOf(r: Reach, c: Component): Site[] {
  const all = r.sites.get(c.name) ?? [];
  if (c.local) return all.filter((s) => s.file === c.file);
  if (r.components.filter((x) => x.name === c.name).length < 2) return all;
  const own = all.filter((s) => s.file === c.file || importsFile(r, s.file, c.file));
  return own.length ? own : all;
}

/**
 * The lock (`file:line`) that `src` is inside of, or null: in the locked element's own code, or in a component that every
 * use of is inside a locked element. One that is also used elsewhere stays free, or a lock on a page would lock every
 * button of the app.
 */
export function lockAround(root: string, locks: readonly string[], src: string): string | null {
  const place = (at: string) => {
    const m = /^(?:\.\/)?(.+?):(\d+)(?::\d+)?$/.exec(at);
    return m && { file: m[1]!, line: Number(m[2]) };
  };
  const start = place(src);
  const held = locks.flatMap((lock) => place(lock) ?? []);
  if (!start || !held.length) return null;
  const r = reachOf(root);
  const spans = held.map((l) => ({ ...l, span: lockedSpan(l.file, r.read(l.file), l.line) }));
  const inside = (file: string, line: number, seen: readonly string[]): string | null => {
    const lock = spans.find((x) => x.file === file && line >= x.span[0] && line <= x.span[1]);
    if (lock) return `${lock.file}:${lock.line}`;
    const sf = ts.createSourceFile(file, r.read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const at = sf.getLineStarts()[line - 1];
    const st = at === undefined ? undefined : sf.statements.find((x) => at < x.getEnd());
    const c = st && componentOf(r, file, st);
    if (!c) return null;
    const me = `${file}#${c.name}`;
    // One that draws itself is where the others draw it.
    if (seen.includes(me)) return "";
    const over = sitesOf(r, c)
      .map((x) => inside(x.file, x.line, [...seen, me]))
      .filter((x) => x !== "");
    return over.length && over.every(Boolean) ? over[0]! : null;
  };
  return inside(start.file, start.line, []);
}

/**
 * What one function returns whole is one place, however many of its returns draw it: a page's loading, empty and filled
 * states are `return <InvoicesPage …/>` each. On one page only, so are the functions that each return it whole.
 */
function placesOf(r: Reach, c: Component, sites: Site[], pages: number): number {
  if (sites.length < 2) return sites.length;
  const places = new Set<string>();
  const tags = new Set(sites.map((s) => s.tag.split(".")[0]));
  for (const file of new Set(sites.map((s) => s.file))) {
    const lines = new Set(sites.filter((s) => s.file === file).map((s) => s.line));
    const sf = ts.createSourceFile(file, r.read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const seen = new Set<number>();
    const visit = (n: ts.Node): void => {
      if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && tags.has(n.tagName.getText(sf).split(".")[0]!)) {
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
        if (lines.has(line)) {
          seen.add(line);
          let up: ts.Node = ts.isJsxOpeningElement(n) ? n.parent.parent : n.parent;
          while (ts.isParenthesizedExpression(up) || ts.isConditionalExpression(up) || ts.isBinaryExpression(up) || ts.isReturnStatement(up)) up = up.parent;
          while (ts.isBlock(up) || ts.isIfStatement(up) || ts.isSwitchStatement(up) || ts.isCaseBlock(up) || ts.isCaseOrDefaultClause(up)) up = up.parent;
          places.add(`${file}:${ts.isFunctionLike(up) ? `in ${up.pos}` : n.pos}`);
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    for (const l of lines) if (!seen.has(l)) places.add(`${file}:line ${l}`);
  }
  return pages < 2 && [...places].every((p) => p.includes(":in ")) ? 1 : places.size;
}

/** The routes whose page `c` is, as the router names it. */
const routesOf = (r: Reach, c: Component) => r.routes.routes.filter((x) => x.page?.component === c.name && x.page.file === c.file);

/** The pages a use shows on. A page written in a file with other pages (an `App.tsx` with its routes) is on its own only. */
function pagesOfSite(r: Reach, site: { file: string; line: number }): Iterable<string> {
  if (r.routes.routes.some((x) => x.page?.file === site.file)) {
    const sf = ts.createSourceFile(site.file, r.read(site.file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const at = sf.getLineStarts()[site.line - 1] ?? 0;
    const st = sf.statements.find((x) => at < x.getEnd());
    const own = st && declaredNames(st).flatMap((name) => routesOf(r, { name, file: site.file }));
    if (own?.length) return own.map((x) => x.path);
  }
  return r.pagesOfFile(site.file);
}

function partOf(r: Reach, c: Component): SharedPart {
  const sites = sitesOf(r, c);
  const own = routesOf(r, c);
  const pages = new Set(own.map((x) => x.path));
  // A page a hand-written router picks is on its own route, though that router is on all.
  const drawnOn = r.pagesOfFile(c.file);
  // Where the router names it is not a use on every page the router draws.
  const inRouter = (file: string) => own.filter((x) => x.file === file).length >= sites.filter((s) => s.file === file).length;
  for (const s of sites) if (!inRouter(s.file)) for (const p of pagesOfSite(r, s)) if (drawnOn.has(p)) pages.add(p);
  // A page, or a layout the router names, has no call site.
  if (!sites.length && !own.length) for (const p of drawnOn) pages.add(p);
  return { name: c.name, file: c.file, places: placesOf(r, c, sites, pages.size), pages: [...pages].sort() };
}

/** `sidebar-data.ts` → `Sidebar data`. */
const fileName = (file: string) => {
  const words = stem(file)
    .split("/")
    .pop()!
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s._-]+/)
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const word = (name: string) => new RegExp(`(?<![\\w-])${name.replace(/[$.*+?^{}()|[\]\\]/g, "\\$&")}(?![\\w-])`);

/** The changed lines of the new file: written ones, and where a removed one was. */
function changedLines(diff: string): { lines: number[]; onlyAdds: boolean } {
  const lines = new Set<number>();
  let at = 0;
  let onlyAdds = true;
  for (const l of diff.split("\n")) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (h) at = h[2] === "0" ? Number(h[1]) + 1 : Number(h[1]);
    else if (l.startsWith("+")) lines.add(at++);
    else if (l.startsWith("-")) {
      onlyAdds = false;
      lines.add(at);
    } else if (l.startsWith(" ")) at++;
  }
  return { lines: [...lines], onlyAdds };
}

/** A line that is new and changes nothing by itself: another kind of the component (`variants: { … }`). */
function addsKind(sf: ts.SourceFile, pos: number): boolean {
  let hit = false;
  const visit = (n: ts.Node): void => {
    if (hit || pos < n.getStart(sf) || pos >= n.getEnd()) return;
    if (ts.isPropertyAssignment(n) && n.name.getText(sf) === "variants" && pos > n.initializer.getStart(sf)) hit = true;
    else n.forEachChild(visit);
  };
  visit(sf);
  return hit;
}

function declaredNames(st: ts.Statement): string[] {
  if (ts.isVariableStatement(st)) return st.declarationList.declarations.flatMap((d) => (ts.isIdentifier(d.name) ? [d.name.text] : []));
  if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) return [st.name.text];
  return [];
}

/** The component a top-level statement declares, exported or not; undefined for anything else. */
function componentOf(r: Reach, file: string, st: ts.Statement): Component | undefined {
  const names = declaredNames(st);
  const known = r.components.find((c) => c.file === file && names.includes(c.name));
  if (known) return known;
  const name = names.find((n) => /^[A-Z][a-zA-Z0-9]*[a-z]/.test(n) && r.sites.get(n)?.some((s) => s.file === file));
  return name ? { name, file, local: true } : undefined;
}

function sourceParts(r: Reach, file: string, diff: string): SharedPart[] {
  const text = r.read(file);
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.[cm]?ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.TSX);
  const { lines, onlyAdds } = changedLines(diff);
  const starts = sf.getLineStarts();
  const mine = sf.statements.flatMap((st) => {
    const c = componentOf(r, file, st);
    return c ? [{ c, st }] : [];
  });
  const hit = new Set<Component>();
  const loose = new Set<string>();
  for (const line of lines) {
    const from = starts[line - 1];
    if (from === undefined) continue;
    const raw = text.slice(from, starts[line] ?? text.length);
    if (!raw.trim()) continue;
    const pos = from + raw.search(/\S/);
    const st = sf.statements.find((s) => pos >= s.getStart(sf) && pos < s.getEnd());
    if (!st || ts.isImportDeclaration(st) || ts.isTypeAliasDeclaration(st) || ts.isInterfaceDeclaration(st)) continue;
    if (onlyAdds && addsKind(sf, pos)) continue;
    const names = declaredNames(st);
    const own = mine.find((m) => m.st === st);
    if (own) hit.add(own.c);
    else {
      // A value beside the components: those that use it, else whoever imports it.
      const users = mine.filter((m) => names.some((n) => word(n).test(m.st.getText(sf))));
      if (users.length) for (const { c } of users) hit.add(c);
      else for (const n of names) loose.add(n);
    }
  }
  const parts = [...hit].map((c) => partOf(r, c));
  if (loose.size) {
    const users = r.sources().filter((f) => f !== file && [...loose].some((n) => word(n).test(r.read(f))) && importsFile(r, f, file));
    const pages = new Set([...r.pagesOfFile(file), ...users.flatMap((f) => [...r.pagesOfFile(f)])]);
    parts.push({ name: fileName(file), file, places: users.length, pages: [...pages].sort() });
  }
  return parts;
}

/** The selectors of the rules a stylesheet's changed lines are in. */
export function changedSelectors(css: string, lines: readonly number[]): string[] {
  const out = new Set<string>();
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  const stack: { selector: string; from: number }[] = [];
  const rules: { selector: string; from: number; to: number }[] = [];
  let line = 1;
  let head = "";
  let headLine = 1;
  for (const ch of text) {
    if (ch === "{") {
      stack.push({ selector: head.trim(), from: headLine });
      head = "";
    } else if (ch === "}") {
      const s = stack.pop();
      if (s) rules.push({ ...s, to: line });
      head = "";
    } else if (ch === ";") head = "";
    else {
      if (!head.trim() && ch.trim()) headLine = line;
      head += ch;
    }
    if (ch === "\n") line++;
  }
  for (const n of lines) {
    // The innermost rule: they close inside out.
    const rule = rules.find((x) => n >= x.from && n <= x.to && x.selector && !/^@(?!theme)/.test(x.selector));
    if (rule) out.add(rule.selector);
  }
  return [...out];
}

/** Whether a line of a stylesheet declares a custom property that is declared nowhere else in it. */
function addsToken(css: string, line: number): boolean {
  const name = /^\s*(--[\w-]+)\s*:[^;{}]*;\s*$/.exec(css.split("\n")[line - 1] ?? "")?.[1];
  return !!name && css.split(new RegExp(`(?<![\\w-])${name}\\s*:`)).length === 2;
}

function styleParts(r: Reach, file: string, diff: string): SharedPart[] {
  const parts: SharedPart[] = [];
  const importers = r.sources().filter((f) => importsFile(r, f, file));
  const everyPage = r.routes.routes.map((x) => x.path);
  const css = r.read(file);
  const { lines, onlyAdds } = changedLines(diff);
  // A token that was not there before changes nothing on any page until something uses it.
  const changed = onlyAdds ? lines.filter((n) => !addsToken(css, n)) : lines;
  for (const selector of changedSelectors(css, changed)) {
    const classes = [...selector.matchAll(/\.(-?[A-Za-z_][\w-]*)/g)].map((m) => m[1]!);
    if (!classes.length) {
      parts.push({ name: "Shared styles", file, places: 0, pages: [...everyPage].sort() });
      continue;
    }
    // The last class is the one that is styled; `btn--primary` is often put together in code from `btn--`.
    const cls = classes.at(-1)!;
    const pool = /\.module\./.test(file) ? importers : r.sources();
    const naming = (test: RegExp) => pool.filter((f) => test.test(r.read(f)));
    let users = naming(word(cls));
    if (!users.length && cls.includes("--")) users = naming(new RegExp(`(?<![\\w-])${cls.slice(0, cls.indexOf("--") + 2)}`));
    if (!users.length) users = importers;
    if (users.length === 1) {
      const own = r.components.filter((c) => c.file === users[0]);
      const main = own.find((c) => c.name === stem(users[0]!).split("/").pop()) ?? (own.length === 1 ? own[0] : undefined);
      if (main) {
        parts.push(partOf(r, main));
        continue;
      }
    }
    const pages = new Set(users.flatMap((f) => [...r.pagesOfFile(f)]));
    parts.push({ name: `The ${cls.replace(/[-_]+/g, " ")} style`, file, places: users.length, pages: [...pages].sort() });
  }
  return parts;
}

/** Every part `changes` touch, the widest first. New files and code nothing draws are left out. Never throws. */
export function changedParts(root: string, changes: readonly ReachChange[]): SharedPart[] {
  try {
    const todo = changes.filter((c) => c.diff && (SOURCE.test(c.file) || STYLE.test(c.file)) && !NOT_APP.test(c.file) && !/^@@ -0,0 /.test(c.diff));
    if (!todo.length) return [];
    const r = reachOf(root);
    const out = new Map<string, SharedPart>();
    for (const c of todo)
      for (const p of STYLE.test(c.file) ? styleParts(r, c.file, c.diff) : sourceParts(r, c.file, c.diff)) out.set(`${p.file}#${p.name}`, p);
    return [...out.values()].sort((a, b) => b.pages.length - a.pages.length || b.places - a.places);
  } catch {
    return [];
  }
}

/** The component whose code holds `file:line`; undefined when none does. */
export function partAt(root: string, file: string, line: number): SharedPart | undefined {
  try {
    const r = reachOf(root);
    const sf = ts.createSourceFile(file, r.read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const at = sf.getLineStarts()[line - 1] ?? Infinity;
    const st = sf.statements.find((s) => at < s.getEnd());
    const c = st && componentOf(r, file, st);
    return c && partOf(r, c);
  } catch {
    return undefined;
  }
}

/** Whether the pages a part is on go beyond the page at `route`. */
export function onOtherPages(part: Pick<SharedPart, "pages">, route: string | undefined): boolean {
  const at = route?.replace(/[?#].*$/, "");
  return part.pages.some((p) => p !== at && !(at && routeMatches(p, at)));
}

/**
 * The parts to ask about before they change: for a picked element, one used in several places or on several pages; for a
 * whole page, one that other pages show too.
 */
export function partsToAsk(parts: readonly SharedPart[], at: { route?: string; element: boolean }): SharedPart[] {
  return parts.filter((p) => (at.element ? p.places > 1 || p.pages.length > 1 : onOtherPages(p, at.route)));
}

/** Words that already say everywhere, so there is nothing to ask. */
const EVERYWHERE =
  /\b(?:every|all|each)\s+(?:of\s+)?(?:the\s+|my\s+|our\s+)?(?:\w+\s+){0,2}?(?:pages?|screens?|places?|uses?)\b|\beverywhere\b|\b(?:whole|entire) (?:app|site)\b|\bacross the (?:app|site)\b/i;
export const saysEverywhere = (prompt: string): boolean => EVERYWHERE.test(prompt.split("\n\n")[0]!);
