/**
 * What the pages build by hand more than once, and turning it into one component.
 *
 * Two pieces of JSX are the same thing when their tags, their nesting and their classes are the same. What may differ
 * is what the component takes: words, attribute values and handlers. So swapping them for the component changes no
 * page: each use passes exactly what it had. No agent; the same source always gives the same answer.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import ts = require("typescript");
import { componentCatalog } from "../components.js";
import { loadConfig, resolveInsideRoot, walkProjectFiles } from "../context.js";
import { FileCache } from "../file-cache.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { importsOf, outsideNames, readLibrarySettings } from "../library.js";
import { commitSource, resolveProjectFile } from "../source-resolve.js";
import {
  applyEdits,
  componentsFolder,
  dropUnusedImports,
  ExtractComponentError,
  importExtStyle,
  relSpecifier,
  rewriteExtractComponent,
} from "./extract-component.js";
import { scriptKind } from "./move.js";

type Element = ts.JsxElement | ts.JsxSelfClosingElement;

/** Something that may differ between two uses. */
interface Hole {
  /** The same place in every use of the shape. */
  at: string;
  /** The element it is on, by its order in the piece. */
  element: number;
  /** The attribute, or undefined for words inside the element. */
  attr?: string;
  /** The value as it is written at a call: `"Save"`, `{onSave}`. */
  value: string;
  /** A plain string (its text), so the component's prop is a string. */
  text?: string;
  /** Needs nothing from the page, so it can stay in the component. */
  fixed: boolean;
  start: number;
  end: number;
}

interface Site {
  file: string;
  src: string;
  line: number;
  column: number;
  start: number;
  end: number;
  holes: Hole[];
  tags: string[];
  /** Where each opening tag's name ends, to add an attribute some uses don't have. */
  tagEnds: number[];
  key?: string;
}

interface Shape {
  sig: string;
  size: number;
  sites: Site[];
}

const SOURCE = /\.(tsx|jsx)$/;
const SKIP = /\.(test|spec|stories)\.[jt]sx$/;
/** Attributes that don't change how a piece looks: two uses may differ in having one. */
const UNSEEN = /^(on[A-Z]\w*|aria-[\w-]+|data-[\w-]+|id|title|name)$/;
const SMALL = new Set(["button", "a", "input", "textarea", "select", "span"]);
/** A piece that needs more than this given each time saves nobody anything. */
const MAX_FIELDS = 8;

const opening = (e: Element) => (ts.isJsxElement(e) ? e.openingElement : e);

/** One element's shape: a signature two uses share, and what they may differ in. Null when it can't be compared (a spread). */
function shapeOf(
  root: Element,
  file: string,
  sf: ts.SourceFile,
  known: ReturnType<typeof importsOf>,
): { sig: string; size: number; classes: number; site: Site } | null {
  const holes: Hole[] = [];
  const tags: string[] = [];
  const tagEnds: number[] = [];
  let classes = 0;
  let key: string | undefined;
  let ok = true;
  const closed = (n: ts.Node) => {
    const names = outsideNames(n, sf);
    return !!names && [...names].every((x) => known.has(x));
  };
  const walk = (e: Element): string => {
    const at = tags.length;
    const o = opening(e);
    const tag = o.tagName.getText(sf);
    tags.push(tag);
    tagEnds.push((o.typeArguments?.end ?? o.tagName.end) + (o.typeArguments ? 1 : 0));
    // A component is the same one only when it comes from the same place.
    const from = /^[A-Z]/.test(tag) ? (known.get(tag.split(".")[0]!)?.spec ?? "") : "";
    const attrs: string[] = [];
    for (const a of o.attributes.properties) {
      if (ts.isJsxSpreadAttribute(a)) {
        ok = false;
        continue;
      }
      const name = a.name.getText(sf);
      if (name === "ref") ok = false;
      if (name === "key") {
        if (at === 0) key = a.getText(sf);
        continue;
      }
      const v = a.initializer;
      if (name === "className" && v && ts.isStringLiteral(v)) {
        const c = v.text.split(/\s+/).filter(Boolean);
        classes += c.length;
        attrs.push(`class=${c.join(" ")}`);
        continue;
      }
      if (!UNSEEN.test(name)) attrs.push(name);
      const plain = v && ts.isStringLiteral(v) ? v.text : undefined;
      holes.push({
        at: `${at}.${name}`,
        element: at,
        attr: name,
        value: v ? v.getText(sf) : "{true}",
        ...(plain !== undefined ? { text: plain } : {}),
        fixed: !v || ts.isStringLiteral(v) || closed(v),
        start: a.getStart(sf),
        end: a.end,
      });
    }
    let kids = "";
    let run: ts.JsxChild[] = [];
    let nth = 0;
    const flush = () => {
      const parts = run.filter((c) => !(ts.isJsxText(c) && !c.text.trim()) && !(ts.isJsxExpression(c) && !c.expression));
      run = [];
      if (!parts.length) return;
      const first = parts[0]!;
      const start = first.pos + (/^\s*/.exec(sf.text.slice(first.pos, first.end))?.[0].length ?? 0);
      const last = parts[parts.length - 1]!;
      const end = last.end - (/\s*$/.exec(sf.text.slice(last.pos, last.end))?.[0].length ?? 0);
      const raw = sf.text.slice(start, end);
      const words = parts.every((p) => ts.isJsxText(p)) ? raw.replace(/\s+/g, " ") : undefined;
      const simple = words !== undefined && !/["&\\{}<>]/.test(words);
      holes.push({
        at: `${at}:${nth++}`,
        element: at,
        value: simple ? `"${words}"` : parts.length === 1 && ts.isJsxExpression(first) ? raw : `{<>${raw}</>}`,
        ...(simple ? { text: words } : {}),
        fixed: parts.every((p) => ts.isJsxText(p) || closed(p)),
        start,
        end,
      });
      kids += "?";
    };
    if (ts.isJsxElement(e)) {
      for (const c of e.children) {
        if (ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c)) {
          flush();
          kids += walk(c);
        } else if (ts.isJsxFragment(c)) ok = false;
        else run.push(c);
      }
      flush();
    }
    return `<${tag}${from ? `@${from.replace(/^[./]+/, "")}` : ""} ${attrs.sort().join(" ")}>${kids}</>`;
  };
  const sig = walk(root);
  if (!ok) return null;
  const { line, character } = sf.getLineAndCharacterOfPosition(root.getStart(sf));
  return {
    sig,
    size: tags.length,
    classes,
    site: {
      file,
      src: `${file}:${line + 1}:${character + 1}`,
      line: line + 1,
      column: character + 1,
      start: root.getStart(sf),
      end: root.end,
      holes,
      tags,
      tagEnds,
      ...(key ? { key } : {}),
    },
  };
}

type Piece = { sig: string; size: number; site: Site };

/** One file's pieces that could be a component. */
function piecesIn(abs: string, file: string): Piece[] {
  let code: string;
  try {
    code = readFileSync(abs, "utf8");
  } catch {
    return [];
  }
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const known = importsOf(sf);
  const out: Piece[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
      const s = shapeOf(n, file, sf, known);
      // One plain element is only worth a component when it is a control or a tag with a look of its own.
      if (s && s.classes && !/class=sr-only>/.test(s.sig) && (s.size > 1 || SMALL.has(s.site.tags[0]!))) out.push(s);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** Per project, so a file is read again only when it changed. */
const caches = new Map<string, FileCache<Piece[]>>();

/** Every piece of JSX in the project's pages (its component folders left out), grouped by shape. */
function shapes(root: string): Map<string, Shape> {
  const top = path.resolve(root);
  const cache = caches.get(top) ?? new FileCache<Piece[]>();
  caches.set(top, cache);
  const seen = new Set<string>();
  const dirs = loadConfig(root).components ?? ["src/components"];
  const out = new Map<string, Shape>();
  for (const abs of walkProjectFiles(top)) {
    const file = path.relative(top, abs).split(path.sep).join("/");
    if (!SOURCE.test(file) || SKIP.test(file) || dirs.some((d) => file.startsWith(`${d.replace(/\/+$/, "")}/`))) continue;
    seen.add(abs);
    for (const { sig, size, site } of cache.get(abs, () => piecesIn(abs, file)) ?? []) {
      const g = out.get(sig) ?? { sig, size, sites: [] };
      g.sites.push(site);
      out.set(sig, g);
    }
  }
  cache.prune(seen);
  return out;
}

const idOf = (sig: string) => createHash("sha1").update(sig).digest("hex").slice(0, 12);

/** One thing that may be different each time, as the designer sees it. */
export interface RepeatField {
  /** Its place in the piece; the same in every use. */
  at: string;
  /** The prop the component gets. */
  name: string;
  /** What the first use says. */
  value: string;
  /** It has to be given each time: it differs, or comes from the page. */
  needed: boolean;
}

export interface RepeatSite {
  src: string;
  file: string;
  /** The words in it, for a list. */
  words: string;
  /** What differs from the first use; empty when it is the same. */
  differs: Array<{ name: string; value: string }>;
}

export interface Repeat {
  id: string;
  /** A name to start from. */
  name: string;
  tag: string;
  sites: RepeatSite[];
  fields: RepeatField[];
}

const pascal = (s: string) => s.replace(/(^|[^A-Za-z0-9]+)([A-Za-z0-9])/g, (_, __, c: string) => c.toUpperCase());
const camel = (s: string) => s.replace(/-+(\w)/g, (_, c: string) => c.toUpperCase());

/** The prop each hole becomes: an attribute keeps its name, words are named after the element they are in. */
function propNames(sites: readonly Site[]): Map<string, string> {
  const out = new Map<string, string>();
  const used = new Set<string>(["key", "ref"]);
  for (const s of sites) {
    for (const h of s.holes) {
      if (out.has(h.at)) continue;
      const tag = s.tags[h.element]!;
      const base = h.attr
        ? h.attr === "d"
          ? "icon"
          : camel(h.attr)
        : /^h\d$|Title$/.test(tag)
          ? "title"
          : /^p$|Description$/.test(tag)
            ? "description"
            : /^(button|a|label)$|Button$/.test(tag)
              ? "label"
              : "text";
      let name = base;
      for (let i = 2; used.has(name); i++) name = `${base}${i}`;
      used.add(name);
      out.set(h.at, name);
    }
  }
  return out;
}

/** The parts of a drawing: how it is drawn is nobody's choice, unless it differs from use to use. */
const DRAWN = /^(svg|g|path|circle|ellipse|rect|line|polyline|polygon|defs|mask|clipPath)$/;

const NAMES: Record<string, string> = { button: "ActionButton", a: "TextLink", input: "TextInput", textarea: "TextArea", select: "SelectInput", span: "Tag" };

function suggestName(shape: Shape, taken: ReadonlySet<string>): string {
  const s = shape.sites[0]!;
  // A class written for this piece (`settings__field`) names it; a utility class doesn't.
  const own = /class=(\S+)/.exec(shape.sig)?.[1]?.match(/^[a-z]+(?:-[a-z]+)*__[a-z-]+$/)?.[0];
  const inner = s.tags.find((t, i) => i > 0 && /^[A-Z]/.test(t));
  const base = own
    ? pascal(own)
    : (NAMES[s.tags[0]!] ?? (/^[A-Z]/.test(s.tags[0]!) ? `${pascal(s.tags[0]!)}Block` : inner ? `${pascal(inner)}Row` : "ContentBlock"));
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}${i}`;
  return name;
}

function describe(shape: Shape, name: string): Repeat {
  const names = propNames(shape.sites);
  const first = shape.sites[0]!;
  const values = (s: Site) => new Map(s.holes.map((h) => [h.at, h]));
  const base = values(first);
  const shown = (h: Hole | undefined) => (h ? (h.text ?? h.value.replace(/^\{|\}$/g, "")) : "none");
  return {
    id: idOf(shape.sig),
    name,
    tag: first.tags[0]!,
    sites: shape.sites.map((s) => {
      const mine = values(s);
      return {
        src: s.src,
        file: s.file,
        words: s.holes
          .filter((h) => !h.attr && h.text)
          .map((h) => h.text)
          .join(" · "),
        differs: [...names].filter(([at]) => shown(mine.get(at)) !== shown(base.get(at))).map(([at, n]) => ({ name: n, value: shown(mine.get(at)) })),
      };
    }),
    fields: [...names]
      .map(([at, n]) => ({
        at,
        name: n,
        value: shown(base.get(at)),
        needed: shape.sites.some((s) => shown(values(s).get(at)) !== shown(base.get(at)) || values(s).get(at)?.fixed === false),
      }))
      .filter((f) => f.needed || !DRAWN.test(first.tags[base.get(f.at)?.element ?? -1] ?? "")),
  };
}

function takenNames(root: string): Set<string> {
  try {
    return new Set(componentCatalog(root).map((c) => c.name));
  } catch {
    return new Set();
  }
}

/** What the pages build by hand more than once, the most repeated first; what the designer said is no component is left out. */
export function findRepeats(root: string): Repeat[] {
  const ignored = new Set(readLibrarySettings(root).notComponents);
  const groups = [...shapes(root).values()]
    .filter((g) => g.sites.length > 1 && !ignored.has(idOf(g.sig)))
    .sort((a, b) => b.size - a.size || b.sites.length - a.sites.length);
  const kept: Shape[] = [];
  const inside = (s: Site, t: Site) => s.file === t.file && s.start >= t.start && s.end <= t.end;
  for (const g of groups) {
    // Part of a bigger repeat, and never on its own: the bigger one is the component.
    if (kept.some((k) => g.sites.every((s) => k.sites.some((t) => inside(s, t))))) continue;
    kept.push(g);
  }
  const taken = takenNames(root);
  return kept
    .sort((a, b) => b.sites.length - a.sites.length || b.size - a.size)
    .map((g) => {
      const name = suggestName(g, taken);
      taken.add(name);
      return describe(g, name);
    })
    .filter((r) => r.fields.filter((f) => f.needed).length <= MAX_FIELDS)
    .slice(0, 30);
}

/** The piece at `src` and every other one like it, whether or not it is repeated; undefined when it can't be a component this way. */
export function repeatAt(root: string, src: string): Repeat | undefined {
  for (const g of shapes(root).values()) {
    const i = g.sites.findIndex((s) => s.src === src);
    if (i < 0) continue;
    const sites = [g.sites[i]!, ...g.sites.filter((_, j) => j !== i)];
    return describe({ ...g, sites }, suggestName({ ...g, sites }, takenNames(root)));
  }
  return undefined;
}

export interface MakeRepeatRequest {
  /** The uses to swap; the first is the one the component is made from. */
  sites: string[];
  name: string;
  /** What the component takes, by `at`; whatever has to be given each time is always taken. */
  fields?: string[];
}

export interface MakeRepeatResult {
  name: string;
  /** The new component's file. */
  componentFile: string;
  /** Every file written, the component's first. */
  files: string[];
  props: string[];
  swapped: number;
}

/** The component and every rewritten file, as text; throws {@link ExtractComponentError} when it can't be made. */
export function planRepeat(root: string, req: MakeRepeatRequest): MakeRepeatResult & { code: Map<string, string> } {
  const wanted = new Set(req.sites);
  const shape = [...shapes(root).values()].find((g) => g.sites.some((s) => s.src === req.sites[0]));
  const sites = shape ? [...shape.sites].filter((s) => wanted.has(s.src)).sort((a, b) => Number(b.src === req.sites[0]) - Number(a.src === req.sites[0])) : [];
  if (!shape || !sites.length || sites.length !== wanted.size)
    throw new ExtractComponentError("not-found", "The pages changed since this was opened. Open it again and try once more.");
  const names = propNames(shape.sites);
  const asked = new Set(req.fields ?? []);
  const value = (s: Site, at: string) => s.holes.find((h) => h.at === at);
  const all = [...new Set(sites.flatMap((s) => s.holes.map((h) => h.at)))];
  const taken = all.filter((at) => asked.has(at) || sites.some((s) => value(s, at)?.value !== value(sites[0]!, at)?.value || value(s, at)?.fixed === false));
  const read = (file: string) => readFileSync(path.join(root, file), "utf8");

  // The component, from the first use, with a stand-in where each prop goes.
  const model = sites[0]!;
  const source = read(model.file);
  const edits: Array<{ start: number; end: number; text: string }> = [];
  taken.forEach((at, i) => {
    const h = value(model, at);
    if (h) edits.push({ start: h.start, end: h.end, text: h.attr ? `${h.attr}={__hole${i}__}` : `{__hole${i}__}` });
    else {
      const other = sites.map((s) => value(s, at)).find((x) => x)!;
      if (!other.attr) return;
      const end = model.tagEnds[other.element]!;
      edits.push({ start: end, end, text: ` ${other.attr}={__hole${i}__}` });
    }
  });
  const dir = componentsFolder(root, path.posix.dirname(model.file));
  const out = rewriteExtractComponent(applyEdits(source, edits), model.file, { line: model.line, column: model.column }, req.name, {
    dir,
    taken: takenNames(root),
  });
  const tsx = /\.tsx$/i.test(model.file);
  let component = out.component.code;
  const nl = component.includes("\r\n") ? "\r\n" : "\n";
  let node = false;
  let props = false;
  const types = taken.map((at) => {
    const h = sites.map((s) => value(s, at)).find((x) => x)!;
    const optional = sites.some((s) => !value(s, at)) ? "?" : "";
    const tag = model.tags[h.element]!;
    let type: string;
    if (h.attr) {
      props = true;
      type = `ComponentProps<${/^[a-z]/.test(tag) ? `"${tag}"` : `typeof ${tag}`}>["${h.attr}"]`;
    } else if (sites.every((s) => value(s, at)?.text !== undefined)) type = "string";
    else {
      node = true;
      type = "ReactNode";
    }
    return `  ${names.get(at)}${optional}: ${type};`;
  });
  taken.forEach((at, i) => (component = component.replaceAll(`__hole${i}__`, names.get(at)!)));
  const list = taken.map((at) => names.get(at)!);
  if (list.length) {
    const args = `{ ${list.join(", ")} }`;
    const head = `export function ${req.name}()`;
    const typed = tsx
      ? [`export interface ${req.name}Props {`, ...types, "}", "", `export function ${req.name}(${args}: ${req.name}Props)`].join(nl)
      : `export function ${req.name}(${args})`;
    component = component.replace(head, () => typed);
    if (tsx && (node || props))
      component = `import type { ${[props && "ComponentProps", node && "ReactNode"].filter(Boolean).join(", ")} } from "react";${nl}${component.startsWith("import") ? "" : nl}${component}`;
  }
  if (/^\s*["']use client["']/.test(source)) component = `"use client";${nl}${nl}${component}`;

  const code = new Map<string, string>([[out.component.file, component]]);
  for (const file of new Set(sites.map((s) => s.file))) {
    const text = read(file);
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
    const swaps = sites
      .filter((s) => s.file === file)
      .map((s) => {
        const given = taken.flatMap((at) => {
          const h = value(s, at);
          return h ? [`${names.get(at)}=${h.value}`] : [];
        });
        return { start: s.start, end: s.end, text: `<${[req.name, s.key, ...given].filter(Boolean).join(" ")} />` };
      });
    const fileNl = text.includes("\r\n") ? "\r\n" : "\n";
    const last = [...sf.statements].reverse().find(ts.isImportDeclaration);
    const line = last?.getText(sf) ?? "";
    const quote = line.includes("'") ? "'" : '"';
    const spec = relSpecifier(path.posix.dirname(file), out.component.file, importExtStyle(sf, out.component.file));
    const add = `import { ${req.name} } from ${quote}${spec}${quote}${line && !line.endsWith(";") ? "" : ";"}`;
    const bindings = sf.statements.filter(ts.isImportDeclaration).flatMap((d) => {
      const c = d.importClause;
      const b = c?.namedBindings;
      return [...(c?.name ? [c.name.text] : []), ...(b ? (ts.isNamespaceImport(b) ? [b.getText(sf)] : b.elements.map((e) => e.getText(sf))) : [])];
    });
    // Only an import the swapped pieces used can have become unused.
    const before = new Set(sites.filter((s) => s.file === file).flatMap((s) => text.slice(s.start, s.end).match(/[A-Za-z_$][\w$]*/g) ?? []));
    const next = applyEdits(text, [
      ...swaps,
      last ? { start: last.end, end: last.end, text: `${fileNl}${add}` } : { start: 0, end: 0, text: `${add}${fileNl}${fileNl}` },
    ]);
    code.set(
      file,
      dropUnusedImports(
        next,
        file,
        bindings.filter((b) => before.has(b.split(/\s+as\s+/).pop()!)),
      ),
    );
  }
  return { name: req.name, componentFile: out.component.file, files: [...code.keys()], props: list, swapped: sites.length, code };
}

/** Makes the component and swaps the chosen uses for it on disk: all of it, or nothing. */
export async function makeRepeat(root: string, req: MakeRepeatRequest): Promise<MakeRepeatResult> {
  const { code, ...result } = planRepeat(root, req);
  const component = resolveInsideRoot(root, result.componentFile);
  if (existsSync(component)) throw new ExtractComponentError("exists", `${result.componentFile} already exists. Pick another name.`);
  assertInDesignerScope(
    root,
    result.files.map((f) => resolveInsideRoot(root, f)),
  );
  const pages = result.files.slice(1).map((f) => ({ at: resolveProjectFile(root, f), text: code.get(f)! }));
  const was = pages.map((p) => p.at.code);
  await mkdir(path.dirname(component), { recursive: true });
  await writeFile(component, code.get(result.componentFile)!, { encoding: "utf8", flag: "wx" });
  let done = 0;
  try {
    for (const p of pages) {
      commitSource(p.at, p.text);
      done++;
    }
  } catch (e) {
    for (let i = 0; i < done; i++) await writeFile(pages[i]!.at.abs, was[i]!, "utf8").catch(() => undefined);
    await unlink(component).catch(() => undefined);
    throw e;
  }
  return result;
}
