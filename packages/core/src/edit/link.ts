/**
 * Link to screen (#437): make an element navigate to another screen (another prototype at
 * `/__inspa/proto/<slug>`, or any route). No agent: a deterministic splice of the source.
 *
 * - An `<a>` (or any element that already has `href`) gets its `href` set.
 * - A router link (`<Link>` / `<NavLink>`, or anything with a `to` prop) gets its `to` set.
 * - A `<button>` becomes the link itself; a button component renders one (`asChild` or `render`), or goes there on click
 *   when it can do neither. A link never holds a button: that is not valid HTML, and both would answer the click.
 * - A table cell or list item has the link inside it, a table row in its first cell.
 * - Anything else is wrapped in the link.
 *
 * What the element did on click before goes, with what only that used. The link is `<a href>`, or with `router` the
 * app's own router link. Inside the hidden prototype route it goes to the other prototype page.
 *
 * At handoff, links to promoted prototypes are rewritten to their real routes ({@link promotePrototypeSource}).
 */
import { readFileSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import ts = require("typescript");
import { buildFileDiff, type FileDiff } from "./diff.js";
import { findJsxElement } from "./text.js";
import { PropEditError, rewriteJsxProp } from "./props.js";
import { resolveDraftImport } from "../draft-imports.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { commitSource, readResolved, resolveSource } from "../source-resolve.js";

export interface LinkEditResult {
  file: string;
  src: string;
  /** The element's tag, e.g. `h1` or `Button`. */
  tag: string;
  href: string;
  /** How it was linked: `href` / `to` on the element, `click` when it goes there on click, or `wrapped` round or inside it. */
  how: "href" | "to" | "click" | "wrapped";
  diff: FileDiff;
}

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

/** An href the link edit writes: a root-relative path (no protocol, no quotes or braces). */
export function validLinkHref(href: unknown): href is string {
  return typeof href === "string" && /^\/[A-Za-z0-9\-._~/:?=&#%]*$/.test(href) && !href.startsWith("//");
}

/** What a link is written with. */
export interface LinkTag {
  tag: string;
  prop: "href" | "to";
  /** Where the tag comes from; none for `<a>`. */
  from?: { module: string; named: boolean };
}
const PLAIN_LINK: LinkTag = { tag: "a", prop: "href" };

const ROUTERS = ["@tanstack/react-router", "react-router-dom", "react-router"];

/**
 * The link of the app's own router, which goes to a page without loading the app again. In a monorepo the app may not
 * list its router itself: then the one `source`, the file that gets the link, already imports.
 */
export function routerLink(root: string, source = ""): LinkTag {
  let deps: Record<string, unknown> = {};
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Record<string, Record<string, unknown>>;
    deps = { ...pkg.dependencies, ...pkg.devDependencies };
  } catch {
    /* no package.json */
  }
  const imports = (m: string) => source.includes(`from "${m}"`) || source.includes(`from '${m}'`);
  if (deps.next || imports("next/link")) return { tag: "Link", prop: "href", from: { module: "next/link", named: false } };
  const module = ROUTERS.find((m) => deps[m]) ?? ROUTERS.find(imports);
  return module ? { tag: "Link", prop: "to", from: { module, named: true } } : PLAIN_LINK;
}

/** How a component lets another element take its place, read from its own source. */
export type LinkSlot = "asChild" | "render";

type Element = ts.JsxElement | ts.JsxSelfClosingElement;
interface Splice {
  start: number;
  end: number;
  text: string;
}
const opening = (el: Element) => (ts.isJsxElement(el) ? el.openingElement : el);
const tagOf = (el: Element) => opening(el).tagName.getText();
const attr = (el: Element, name: string) =>
  opening(el).attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name);
const isRouterLink = (el: Element) => /^(?:\w+\.)?(?:Link|NavLink)$/.test(tagOf(el)) || !!attr(el, "to");
const isLink = (el: Element) => tagOf(el) === "a" || !!attr(el, "href") || isRouterLink(el);
const isButton = (el: Element) => tagOf(el) === "button" || /Button$/.test(tagOf(el));
const jsxKids = (el: Element) => (ts.isJsxElement(el) ? el.children.filter((c): c is Element => ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c)) : []);

/** The new file contents with the element at `line:column` linking to `href`. Throws `PropEditError`. */
export function linkJsxElement(
  code: string,
  file: string,
  line: number,
  column: number,
  href: string,
  opts: { link?: LinkTag; slotOf?: (tag: string) => LinkSlot | undefined } = {},
): { code: string; tag: string; how: LinkEditResult["how"] } {
  if (!validLinkHref(href)) throw new PropEditError("invalid", `"${href}" isn't a page path like /billing.`);
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const picked = findJsxElement(sf, line, column);
  if (!picked) throw new PropEditError("not-found", `No JSX element starts at ${file}:${line}:${column}; reload the app and try again.`);
  let el: Element = picked;
  // The words of a button or a link are clicked as the button or the link.
  if (!isLink(el) && !isButton(el))
    for (let p: ts.Node = el.parent; p; p = p.parent)
      if (ts.isJsxElement(p) && (isLink(p) || isButton(p))) {
        el = p;
        break;
      }
  while (attr(el, "asChild") && jsxKids(el).length === 1) el = jsxKids(el)[0]!;

  const tag = tagOf(el);
  const edits: Splice[] = [];
  const drop = (name: string) => {
    const a = attr(el, name);
    if (a) edits.push({ start: a.getFullStart(), end: a.end, text: "" });
  };
  const done = (how: LinkEditResult["how"]) => {
    const next = splice(code, edits);
    return { code: onClick ? withoutUnused(file, code, next) : next, tag, how };
  };
  const onClick = !!attr(el, "onClick");

  if (isLink(el)) {
    const how = isRouterLink(el) && !attr(el, "href") ? "to" : "href";
    const at = sf.getLineAndCharacterOfPosition(el.getStart(sf));
    const set = rewriteJsxProp(code, file, at.line + 1, at.character + 1, how, { kind: "string", value: href });
    if (!onClick) return { code: set, tag, how };
    const again = ts.createSourceFile(file, set, ts.ScriptTarget.Latest, true, scriptKind(file));
    const a = attr(findJsxElement(again, at.line + 1, at.character + 1)!, "onClick")!;
    return { code: withoutUnused(file, code, splice(set, [{ start: a.getFullStart(), end: a.end, text: "" }])), tag, how };
  }

  const link = named(sf, opts.link ?? PLAIN_LINK);
  const quoted = /[\w-]='/.test(code) && !/[\w-]="/.test(code) ? `'${href}'` : `"${href}"`;
  const open = `<${link.tag} ${link.prop}=${quoted}>`;
  const close = `</${link.tag}>`;
  const use = () => link.importEdit && edits.push(link.importEdit);
  const around = (start: number, end: number) => edits.push({ start, end: start, text: open }, { start: end, end, text: close });
  const inside = (cell: Element) => {
    if (!ts.isJsxElement(cell) || !cell.children.length) return false;
    around(cell.openingElement.end, cell.closingElement.getStart(sf));
    return true;
  };

  if (tag === "button") {
    for (const name of ["onClick", "type", "disabled", "name", "value", "form"]) drop(name);
    const o = opening(el);
    edits.push({ start: o.tagName.getStart(sf), end: o.tagName.end, text: `${link.tag} ${link.prop}=${quoted}` });
    if (ts.isJsxElement(el)) edits.push({ start: el.closingElement.tagName.getStart(sf), end: el.closingElement.tagName.end, text: link.tag });
    use();
    return done(link.prop);
  }
  if (/^[A-Z]/.test(tag) && (isButton(el) || onClick)) {
    const slot = opts.slotOf?.(tag);
    const name = opening(el).tagName.end;
    if (slot === "render" || (slot === "asChild" && ts.isJsxElement(el))) {
      drop("onClick");
      drop("type");
      if (slot === "render") edits.push({ start: name, end: name, text: ` render={<${link.tag} ${link.prop}=${quoted} />}` });
      else {
        edits.push({ start: name, end: name, text: " asChild" });
        inside(el);
      }
      use();
      return done("wrapped");
    }
    // A file whose elements have handlers runs in the browser; in any other, a handler could stop a server page.
    if (onClick || /^\s*["']use client["']/m.test(code)) {
      drop("onClick");
      edits.push({ start: name, end: name, text: ` onClick={() => window.location.assign(${quoted})}` });
      return done("click");
    }
  }
  drop("onClick");
  use();
  const cell = /^(?:tr|TableRow)$/.test(tag) ? jsxKids(el)[0] : /^(?:td|th|li|TableCell|TableHead)$/.test(tag) ? el : undefined;
  // A JSX element that is a whole expression (`return <x/>`, `cond && <x/>`) is still one element when wrapped.
  if (!cell || !inside(cell)) around(el.getStart(sf), el.end);
  return done("wrapped");
}

function splice(code: string, edits: readonly Splice[]): string {
  // At one place, what is taken out goes first, then the later insert, so they read in the order they were made.
  return edits
    .map((e, i) => ({ ...e, i }))
    .sort((a, b) => b.start - a.start || b.end - a.end || b.i - a.i)
    .reduce((t, e) => t.slice(0, e.start) + e.text + t.slice(e.end), code);
}

/** The link's tag as this file can call it, and its import when the file has none. */
function named(sf: ts.SourceFile, link: LinkTag): LinkTag & { importEdit?: Splice } {
  if (!link.from) return link;
  const { module, named } = link.from;
  const imports = sf.statements.filter(ts.isImportDeclaration);
  const from = (i: ts.ImportDeclaration) => (ts.isStringLiteral(i.moduleSpecifier) ? i.moduleSpecifier.text : "");
  const own = imports.filter((i) => from(i) === module || (named && /^react-router(?:-dom)?$/.test(module) && /^react-router(?:-dom)?$/.test(from(i))));
  for (const i of own) {
    const c = i.importClause;
    if (!named && c?.name) return { ...link, tag: c.name.text };
    const list = c?.namedBindings && ts.isNamedImports(c.namedBindings) ? c.namedBindings.elements : [];
    const has = named && list.find((e) => (e.propertyName ?? e.name).text === link.tag);
    if (has) return { ...link, tag: has.name.text };
  }
  const taken = new RegExp(`\\b${link.tag}\\b`).test(sf.text);
  const tag = taken ? "PageLink" : link.tag;
  const what = named ? (taken ? `${link.tag} as ${tag}` : tag) : tag;
  const joined = named && own.map((i) => i.importClause?.namedBindings).find((b): b is ts.NamedImports => !!b && ts.isNamedImports(b) && b.elements.length > 0);
  if (joined && !(joined.parent as ts.ImportClause).isTypeOnly) {
    const at = joined.elements.at(-1)!.end;
    return { ...link, tag, importEdit: { start: at, end: at, text: `, ${what}` } };
  }
  const last = imports.at(-1);
  const quote = last?.moduleSpecifier.getText(sf).charAt(0) ?? '"';
  const semi = !last || last.getText(sf).endsWith(";") ? ";" : "";
  const text = `import ${named ? `{ ${what} }` : what} from ${quote}${module}${quote}${semi}`;
  const at = last?.end ?? sf.statements[0]?.getFullStart() ?? 0;
  return { ...link, tag, importEdit: { start: at, end: at, text: last ? `\n${text}` : `${text}\n` } };
}

/** `after` without the imports and names that `before` used and it no longer does: an app that checks for them would not build. */
function withoutUnused(file: string, before: string, after: string): string {
  let text = before;
  let version = 0;
  const name = `/${file.split(/[\\/]/).pop()}`;
  const service = ts.createLanguageService({
    getCompilationSettings: () => ({ jsx: ts.JsxEmit.Preserve, allowJs: true, noLib: true, noResolve: true, target: ts.ScriptTarget.Latest }),
    getScriptFileNames: () => [name],
    getScriptVersion: () => String(version),
    getScriptSnapshot: (f) => (f === name ? ts.ScriptSnapshot.fromString(text) : undefined),
    getCurrentDirectory: () => "/",
    getDefaultLibFileName: () => "",
    fileExists: (f) => f === name,
    readFile: (f) => (f === name ? text : undefined),
  });
  const unused = () =>
    service.getSuggestionDiagnostics(name).flatMap((d) => ([6133, 6192, 6196, 6198].includes(d.code) ? [{ ...d, what: text.substr(d.start, d.length) }] : []));
  try {
    const had = new Set(unused().map((d) => d.what));
    text = after;
    for (version = 1; version < 20; version++) {
      let next: string | undefined;
      for (const d of unused()) {
        if (had.has(d.what)) continue;
        const fix = service
          .getCodeFixesAtPosition(name, d.start, d.start + d.length, [d.code], {}, {})
          .find((f) => /^unusedIdentifier/.test(f.fixName) && /^Remove/.test(f.description));
        if (!fix) continue;
        next = splice(
          text,
          fix.changes.flatMap((c) => c.textChanges.map((t) => ({ start: t.span.start, end: t.span.start + t.span.length, text: t.newText }))),
        );
        break;
      }
      if (next === undefined || next === text) break;
      text = next;
    }
    return text;
  } catch {
    return after;
  } finally {
    service.dispose();
  }
}

/** Whether the component `tag` of `file` can have a link take its place. */
function slotIn(root: string, file: string, code: string): (tag: string) => LinkSlot | undefined {
  return (tag) => {
    const name = tag.split(".")[0]!;
    const spec = new RegExp(`import[^;]*?\\b${name}\\b[^;]*?from\\s*["']([^"']+)["']`).exec(code)?.[1];
    const at = spec && resolveDraftImport(root, spec, join(root, dirname(file)));
    const found =
      at && ["", ".tsx", ".jsx", ".ts", ".js", "/index.tsx", "/index.ts"].map((x) => at + x).find((f) => statSync(f, { throwIfNoEntry: false })?.isFile());
    const source = found ? readFileSync(found, "utf8") : "";
    return /\basChild\b/.test(source) ? "asChild" : /@base-ui/.test(source) ? "render" : undefined;
  };
}

/** Link element `src` (`file:line:col`) to `href` on disk. `router`: with the app's own router link. */
export async function linkElement(root: string, opts: { src: string; href: string; router?: boolean }): Promise<LinkEditResult> {
  const loc = resolveSource(root, opts.src);
  const abs = loc.abs;
  const before = await readResolved(loc);
  const next = linkJsxElement(before, loc.file, loc.line, loc.column ?? 1, opts.href, {
    ...(opts.router ? { link: routerLink(root, before) } : {}),
    slotOf: slotIn(root, loc.file, before),
  });
  assertInDesignerScope(root, [abs]);
  commitSource(loc, next.code);
  const dir = await mkdtemp(join(tmpdir(), "inspa-link-diff-"));
  let diff: FileDiff;
  try {
    diff = await buildFileDiff(dir, loc.file, Buffer.from(before), Buffer.from(next.code));
  } catch {
    diff = { file: loc.file, status: "modified", diff: "", added: 0, removed: 0 };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return { file: loc.file, src: opts.src, tag: next.tag, href: opts.href, how: next.how, diff };
}
