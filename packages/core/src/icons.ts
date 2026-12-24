/**
 * Icon picker (#473): the icons a repo actually has, and swapping the selected icon for another
 * one as a single deterministic JSX edit (no agent).
 *
 * Sources, detected from the project root:
 *
 *   - icon libraries in package.json (dependencies or devDependencies): `lucide-react`,
 *     `@heroicons/react` (24/outline and 24/solid) and `@radix-ui/react-icons`. Their names are
 *     read from the installed package (type declarations or module files); when it isn't
 *     installed, a short list of common icons stands in, so the picker still offers something;
 *   - local icon components: the exported PascalCase components of `.tsx`/`.jsx`/`.ts`/`.js`
 *     files in a `components/icons` folder (`src/components/icons`, `components/icons`,
 *     `app/components/icons`) or an `icons` folder inside the assets folder (`assets.ts`);
 *   - SVG files in the assets folder, imported as components, when the repo has SVGR
 *     (`vite-plugin-svgr` → `./x.svg?react`, `@svgr/webpack` → `./x.svg`).
 *
 * The swap ({@link rewriteIconSwap}): the element at the target is the icon when its tag is
 * imported from one of those sources; otherwise its one direct icon child is ("a button that
 * directly wraps an icon"). The tag changes, every prop (`size`, `className`, `aria-*`, …) stays
 * byte for byte, the new icon is imported unless the file has it, and the old import goes when
 * nothing else uses it (Swap component's #405 rewrite does the splicing). Anything else is
 * refused with `not-icon` and nothing changes.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import ts = require("typescript");
import { detectAssetsFolder } from "./assets.js";
import { resolveInsideRoot } from "./context.js";
import { buildFileDiff, type FileDiff } from "./edit/diff.js";
import { importSpecifier } from "./edit/insert.js";
import { rewriteJsxSwap, SwapEditError } from "./edit/swap.js";
import { findJsxElement } from "./edit/text.js";
import { commitSource, readResolved, resolveSource } from "./source-resolve.js";

export type IconSourceKind = "lucide-react" | "@heroicons/react" | "@radix-ui/react-icons" | "local" | "svg";

/** One icon the picker offers. */
export interface RepoIcon {
  /** The component name it is imported as, e.g. `Download`, `ArrowDownTrayIcon`, `HelpIcon`. */
  name: string;
  /** Where it comes from: a package specifier (`lucide-react`, `@heroicons/react/24/outline`) or a root-relative file. */
  from: string;
  source: IconSourceKind;
  /** `import Name from …` (a default export or an SVGR file) instead of `import { Name } from …`. */
  default?: boolean;
  /** The picker can show a preview (`iconPreviewSvg`). */
  preview?: boolean;
}

export interface IconSourceInfo {
  kind: IconSourceKind;
  /** The package, or the folder the local icons were found in. */
  label: string;
  count: number;
  /** A library that isn't installed: the names are a common subset, not the full set. */
  partial?: boolean;
}

export interface IconCatalog {
  sources: IconSourceInfo[];
  icons: RepoIcon[];
}

export const ICON_PACKAGES = ["lucide-react", "@heroicons/react", "@radix-ui/react-icons"] as const;
/** Local icon component folders, root-relative. */
export const ICON_COMPONENT_DIRS = ["src/components/icons", "components/icons", "app/components/icons"];
const CODE_FILE_RE = /\.(tsx|jsx|ts|js)$/;
const MAX_LIBRARY_ICONS = 3000;

/** Stand-ins when a library is in package.json but not installed (e.g. before `npm install`). */
const COMMON = {
  lucide: [
    "ArrowLeft",
    "ArrowRight",
    "Bell",
    "Calendar",
    "Check",
    "ChevronDown",
    "ChevronRight",
    "CircleHelp",
    "Copy",
    "Download",
    "Ellipsis",
    "ExternalLink",
    "Eye",
    "File",
    "Filter",
    "Heart",
    "House",
    "Info",
    "Link",
    "Lock",
    "LogOut",
    "Mail",
    "Menu",
    "Minus",
    "Pencil",
    "Plus",
    "RefreshCw",
    "Search",
    "Settings",
    "Share",
    "Star",
    "Trash2",
    "Upload",
    "User",
    "X",
  ],
  heroicons: [
    "ArrowDownTrayIcon",
    "ArrowLeftIcon",
    "ArrowRightIcon",
    "ArrowUpTrayIcon",
    "BellIcon",
    "CalendarIcon",
    "CheckIcon",
    "ChevronDownIcon",
    "ChevronRightIcon",
    "Cog6ToothIcon",
    "DocumentIcon",
    "EnvelopeIcon",
    "EyeIcon",
    "FunnelIcon",
    "HeartIcon",
    "HomeIcon",
    "InformationCircleIcon",
    "LinkIcon",
    "LockClosedIcon",
    "MagnifyingGlassIcon",
    "MinusIcon",
    "PencilIcon",
    "PlusIcon",
    "QuestionMarkCircleIcon",
    "ShareIcon",
    "StarIcon",
    "TrashIcon",
    "UserIcon",
    "XMarkIcon",
  ],
  radix: [
    "ArrowLeftIcon",
    "ArrowRightIcon",
    "BellIcon",
    "CalendarIcon",
    "CheckIcon",
    "ChevronDownIcon",
    "ChevronRightIcon",
    "CopyIcon",
    "Cross2Icon",
    "DownloadIcon",
    "EnvelopeClosedIcon",
    "ExternalLinkIcon",
    "EyeOpenIcon",
    "FileIcon",
    "GearIcon",
    "HeartIcon",
    "HomeIcon",
    "InfoCircledIcon",
    "Link2Icon",
    "LockClosedIcon",
    "MagnifyingGlassIcon",
    "MinusIcon",
    "Pencil1Icon",
    "PlusIcon",
    "QuestionMarkCircledIcon",
    "Share1Icon",
    "StarIcon",
    "TrashIcon",
    "UploadIcon",
    "PersonIcon",
  ],
};

const isDir = (abs: string) => {
  try {
    return statSync(abs).isDirectory();
  } catch {
    return false;
  }
};
const readText = (abs: string): string | null => {
  try {
    return readFileSync(abs, "utf8");
  } catch {
    return null;
  }
};
const uniqSorted = (names: Iterable<string>) => [...new Set(names)].sort((a, b) => a.localeCompare(b));

function packageDeps(root: string): Set<string> {
  const raw = readText(join(root, "package.json"));
  if (!raw) return new Set();
  try {
    const pkg = JSON.parse(raw) as Record<string, unknown>;
    const out = new Set<string>();
    for (const k of ["dependencies", "devDependencies", "peerDependencies"]) {
      const deps = pkg[k];
      if (deps && typeof deps === "object") for (const name of Object.keys(deps)) out.add(name);
    }
    return out;
  } catch {
    return new Set();
  }
}

function lucideNames(root: string): string[] | null {
  const dts = readText(join(root, "node_modules", "lucide-react", "dist", "lucide-react.d.ts"));
  if (dts) {
    const names = [...dts.matchAll(/declare const ([A-Z][A-Za-z0-9]*)\s*:/g)].map((m) => m[1]!).filter((n) => !/^Lucide|Icon$/.test(n) && n !== "Icon");
    if (names.length) return uniqSorted(names);
  }
  const dir = join(root, "node_modules", "lucide-react", "dist", "esm", "icons");
  if (isDir(dir)) {
    const names = readdirSync(dir)
      .filter((f) => /^[a-z0-9-]+\.js$/.test(f))
      .map((f) => f.replace(/\.js$/, "").replace(/(^|-)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase()));
    if (names.length) return uniqSorted(names);
  }
  return null;
}

function heroiconNames(root: string, style: string): string[] | null {
  const dir = join(root, "node_modules", "@heroicons", "react", ...style.split("/"));
  if (!isDir(dir)) return null;
  const names = readdirSync(dir)
    .filter((f) => /^[A-Z][A-Za-z0-9]*Icon\.js$/.test(f))
    .map((f) => f.replace(/\.js$/, ""));
  return names.length ? uniqSorted(names) : null;
}

function radixNames(root: string): string[] | null {
  const base = join(root, "node_modules", "@radix-ui", "react-icons", "dist");
  for (const f of ["index.d.ts", "index.d.mts"]) {
    const dts = readText(join(base, f));
    if (!dts) continue;
    const names = [...dts.matchAll(/\b([A-Z][A-Za-z0-9]*Icon)\b/g)].map((m) => m[1]!).filter((n) => n !== "IconProps");
    if (names.length) return uniqSorted(names);
  }
  return null;
}

/** The PascalCase components a file exports: `[{ name, default }]`. */
export function exportedComponents(code: string, file: string): Array<{ name: string; default: boolean }> {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const out: Array<{ name: string; default: boolean }> = [];
  const pascal = (n: string | undefined): n is string => !!n && /^[A-Z][A-Za-z0-9_$]*$/.test(n);
  for (const st of sf.statements) {
    const mods = ts.canHaveModifiers(st) ? (ts.getModifiers(st) ?? []) : [];
    const exported = mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault = mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    if (ts.isFunctionDeclaration(st) && exported && pascal(st.name?.text)) out.push({ name: st.name!.text, default: isDefault });
    else if (ts.isVariableStatement(st) && exported) {
      for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && pascal(d.name.text)) out.push({ name: d.name.text, default: false });
    } else if (ts.isExportAssignment(st) && !st.isExportEquals && ts.isIdentifier(st.expression) && pascal(st.expression.text)) {
      if (!out.some((o) => o.name === (st.expression as ts.Identifier).text)) out.push({ name: st.expression.text, default: true });
      else out.find((o) => o.name === (st.expression as ts.Identifier).text)!.default = true;
    } else if (ts.isExportDeclaration(st) && !st.moduleSpecifier && st.exportClause && ts.isNamedExports(st.exportClause)) {
      for (const el of st.exportClause.elements) if (pascal(el.name.text)) out.push({ name: el.name.text, default: false });
    }
  }
  // A component exported both ways is imported by name.
  const seen = new Map<string, { name: string; default: boolean }>();
  for (const o of out) {
    const prev = seen.get(o.name);
    seen.set(o.name, prev ? { name: o.name, default: prev.default && o.default } : o);
  }
  return [...seen.values()];
}

/** `help-circle.svg` → `HelpCircleIcon`. */
export function svgComponentName(file: string): string {
  const stem = path.posix.basename(file).replace(/\.svg$/i, "");
  const pascal = stem.replace(/(^|[^A-Za-z0-9]+)([A-Za-z0-9])/g, (_, __, c: string) => c.toUpperCase()).replace(/^[0-9]/, (d) => `I${d}`);
  return /Icon$/.test(pascal) ? pascal : `${pascal || "Svg"}Icon`;
}

function walkFiles(root: string, rel: string, re: RegExp, depth = 0, out: string[] = []): string[] {
  if (depth > 4) return out;
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(resolveInsideRoot(root, rel), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const child = `${rel}/${e.name}`;
    if (e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules") walkFiles(root, child, re, depth + 1, out);
    else if (e.isFile() && re.test(e.name) && !/\.(test|spec|stories)\.[jt]sx?$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(child);
  }
  return out;
}

/** The assets folder, or undefined when its config is broken (icons are still listed). */
function assetsFolder(root: string): string | undefined {
  try {
    return detectAssetsFolder(root).folder;
  } catch {
    return undefined;
  }
}

/** Every icon the repo has (see the module comment), with where each came from. */
export function detectIcons(root: string): IconCatalog {
  const deps = packageDeps(root);
  const sources: IconSourceInfo[] = [];
  const icons: RepoIcon[] = [];
  const addLibrary = (kind: IconSourceKind, from: string, names: string[] | null, fallback: string[]) => {
    const list = (names ?? fallback).slice(0, MAX_LIBRARY_ICONS);
    sources.push({ kind, label: from, count: list.length, ...(names ? {} : { partial: true }) });
    for (const name of list) icons.push({ name, from, source: kind });
  };
  if (deps.has("lucide-react")) addLibrary("lucide-react", "lucide-react", lucideNames(root), COMMON.lucide);
  if (deps.has("@heroicons/react")) {
    for (const style of ["24/outline", "24/solid"]) addLibrary("@heroicons/react", `@heroicons/react/${style}`, heroiconNames(root, style), COMMON.heroicons);
  }
  if (deps.has("@radix-ui/react-icons")) addLibrary("@radix-ui/react-icons", "@radix-ui/react-icons", radixNames(root), COMMON.radix);

  // Local icon components.
  const assets = assetsFolder(root);
  const dirs = [...ICON_COMPONENT_DIRS, ...(assets ? [`${assets}/icons`] : [])].filter((d) => isDir(join(root, d)));
  for (const dir of [...new Set(dirs)]) {
    let count = 0;
    for (const file of walkFiles(root, dir, CODE_FILE_RE)) {
      if (/\/index\.[jt]sx?$/.test(file)) continue;
      const code = readText(join(root, file));
      if (!code) continue;
      for (const c of exportedComponents(code, file)) {
        icons.push({
          name: c.name,
          from: file,
          source: "local",
          ...(c.default ? { default: true } : {}),
          ...(/\.[jt]sx$/.test(file) ? { preview: true } : {}),
        });
        count++;
      }
    }
    if (count) sources.push({ kind: "local", label: dir, count });
  }

  // SVG files as components, with SVGR.
  if (assets && (deps.has("vite-plugin-svgr") || deps.has("@svgr/webpack")) && isDir(join(root, assets))) {
    const files = walkFiles(root, assets, /\.svg$/i);
    for (const file of files) icons.push({ name: svgComponentName(file), from: file, source: "svg", default: true, preview: true });
    if (files.length) sources.push({ kind: "svg", label: assets, count: files.length });
  }
  return { sources, icons };
}

// ─── Is this element an icon? ────────────────────────────────────────────────────────────────

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

/** `./icons/Help.js` imported from `src/layout/Sidebar.tsx` → `src/layout/icons/Help` (no extension, no query). */
function resolveRelative(fromFile: string, spec: string): string {
  return path.posix
    .join(path.posix.dirname(fromFile.replace(/\\/g, "/")), spec.replace(/\?.*$/, ""))
    .replace(/\.(?:[cm]?[jt]sx?)$/, "")
    .replace(/\/index$/, "");
}
const bare = (file: string) => file.replace(/\.(?:[cm]?[jt]sx?)$/, "");

/** Is an import of `spec` in `fromFile` an icon source of this catalog? */
export function isIconSpecifier(spec: string, fromFile: string, catalog: IconCatalog): boolean {
  if (ICON_PACKAGES.some((p) => spec === p || spec.startsWith(`${p}/`))) return true;
  if (!spec.startsWith(".")) return false;
  const target = resolveRelative(fromFile, spec);
  for (const icon of catalog.icons) {
    if (icon.source === "local" || icon.source === "svg") {
      const f = icon.source === "svg" ? icon.from : bare(icon.from);
      if (f === target) return true;
      // A barrel in the icons folder (`./icons` → `src/components/icons/index.ts`).
      if (icon.source === "local" && path.posix.dirname(icon.from) === target) return true;
    }
  }
  return false;
}

export type IconSwapRefusal = "not-icon" | "not-found" | "same" | "name-clash" | "unknown-icon" | "invalid";

/** Thrown when the icon can't be swapped in place; `reason` says why. */
export class IconSwapError extends Error {
  readonly reason: IconSwapRefusal;
  constructor(reason: IconSwapRefusal, message: string) {
    super(message);
    this.name = "IconSwapError";
    this.reason = reason;
  }
}

/** The icon element found at (or directly inside) the target. */
export interface IconAt {
  /** The icon's tag as written, e.g. `HelpIcon`. */
  name: string;
  /** Its import specifier as written, e.g. `../components/icons/HelpIcon.js` or `lucide-react`. */
  from: string;
  /** 1-based line/column where the icon element starts (the target itself, or its child). */
  line: number;
  column: number;
  /** True when the target wraps the icon rather than being it. */
  wrapped: boolean;
}

type JsxEl = ts.JsxElement | ts.JsxSelfClosingElement;

function iconImportOf(sf: ts.SourceFile, el: JsxEl, file: string, catalog: IconCatalog): { name: string; from: string } | null {
  const tag = (ts.isJsxElement(el) ? el.openingElement : el).tagName;
  if (!ts.isIdentifier(tag)) return null;
  const name = tag.text;
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause || st.importClause.isTypeOnly || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    const c = st.importClause;
    const binds =
      c.name?.text === name || (c.namedBindings && ts.isNamedImports(c.namedBindings) && c.namedBindings.elements.some((e) => e.name.text === name));
    if (!binds) continue;
    const spec = st.moduleSpecifier.text;
    return isIconSpecifier(spec, file, catalog) ? { name, from: spec } : null;
  }
  return null;
}

/**
 * The icon at `target` in `file`: the element itself when it is an icon, else its one direct
 * child element that is. Throws {@link IconSwapError} (`not-found`, `not-icon`).
 */
export function iconAt(code: string, file: string, target: { line: number; column: number }, catalog: IconCatalog): IconAt {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const el = findJsxElement(sf, target.line, target.column);
  if (!el)
    throw new IconSwapError(
      "not-found",
      `No JSX element starts at ${file}:${target.line}:${target.column}; the file may have changed. Reload the app and try again.`,
    );
  const pos = (n: JsxEl) => {
    const lc = sf.getLineAndCharacterOfPosition(n.getStart(sf));
    return { line: lc.line + 1, column: lc.character + 1 };
  };
  const self = iconImportOf(sf, el, file, catalog);
  if (self) return { ...self, ...pos(el), wrapped: false };
  const tagText = (ts.isJsxElement(el) ? el.openingElement : el).tagName.getText(sf);
  if (ts.isJsxElement(el)) {
    const kids = el.children.filter((c): c is JsxEl => ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c));
    const found = kids.map((k) => ({ k, icon: iconImportOf(sf, k, file, catalog) })).filter((x) => x.icon);
    if (found.length === 1) return { ...found[0]!.icon!, ...pos(found[0]!.k), wrapped: true };
    if (found.length > 1) throw new IconSwapError("not-icon", `<${tagText}> holds ${found.length} icons; select the one to swap.`);
  }
  throw new IconSwapError("not-icon", `<${tagText}> isn't an icon from the repo's icon set (and doesn't directly wrap one), so there's nothing to swap.`);
}

/** The import a file writes for `icon`: the package, or a relative path to the local file. */
export function iconImport(code: string, file: string, icon: RepoIcon): { name: string; from: string; default?: boolean } {
  if (icon.source === "local") return { name: icon.name, from: importSpecifier(code, file, icon.from), ...(icon.default ? { default: true } : {}) };
  if (icon.source === "svg") {
    let rel = path.posix.relative(path.posix.dirname(file), icon.from);
    if (!rel.startsWith(".")) rel = `./${rel}`;
    return { name: icon.name, from: `${rel}?react`, default: true };
  }
  return { name: icon.name, from: icon.from };
}

export interface IconRewrite {
  code: string;
  from: IconAt;
  to: RepoIcon;
  /** Where the target (the icon, or the element wrapping it) starts now. */
  line: number;
  column: number;
  importAdded?: string;
  importRemoved?: string;
}

/**
 * Swap the icon at `target` (the element, or the one it directly wraps) for `icon`, keeping every
 * prop. Throws {@link IconSwapError}.
 */
export function rewriteIconSwap(code: string, file: string, target: { line: number; column: number }, icon: RepoIcon, catalog: IconCatalog): IconRewrite {
  const at = iconAt(code, file, target, catalog);
  const imp = iconImport(code, file, icon);
  if (at.name === icon.name && (at.from === imp.from || resolveSame(file, at.from, imp.from)))
    throw new IconSwapError("same", `This already is the ${icon.name} icon.`);
  try {
    const r = rewriteJsxSwap(code, file, { line: at.line, column: at.column }, { name: icon.name }, imp);
    // Imports above move the target by whole lines; a wrapper keeps its column.
    const pos = at.wrapped ? { line: target.line + (r.line - at.line), column: target.column } : { line: r.line, column: r.column };
    return {
      code: r.code,
      from: at,
      to: icon,
      ...pos,
      ...(r.importAdded ? { importAdded: r.importAdded } : {}),
      ...(r.importRemoved ? { importRemoved: r.importRemoved } : {}),
    };
  } catch (e) {
    if (e instanceof SwapEditError) {
      const reason: IconSwapRefusal =
        e.reason === "same" ? "same" : e.reason === "name-clash" ? "name-clash" : e.reason === "not-found" ? "not-found" : "invalid";
      throw new IconSwapError(reason, e.message.replace("the library's", "that icon"));
    }
    throw e;
  }
}

function resolveSame(file: string, a: string, b: string): boolean {
  return a.startsWith(".") && b.startsWith(".") && resolveRelative(file, a) === resolveRelative(file, b);
}

// ─── Previews ─────────────────────────────────────────────────────────────────────────────────

const KEEP_CASE = new Set(["viewBox", "preserveAspectRatio", "gradientUnits", "gradientTransform", "patternUnits", "clipPathUnits", "xmlns"]);
const attrName = (n: string) => (n === "className" ? "class" : KEEP_CASE.has(n) ? n : n.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`));
const escAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** Static SVG markup for a JSX `<svg>` tree: literal attributes only, expressions and spreads dropped. */
function jsxToSvg(sf: ts.SourceFile, el: JsxEl): string {
  const opening = ts.isJsxElement(el) ? el.openingElement : el;
  const tag = opening.tagName.getText(sf);
  const attrs: string[] = [];
  for (const p of opening.attributes.properties) {
    if (!ts.isJsxAttribute(p) || !p.initializer) continue;
    const name = p.name.getText(sf);
    if (/^(on[A-Z]|ref$|key$|style$|dangerouslySetInnerHTML$)/.test(name)) continue;
    let value: string | undefined;
    const init = p.initializer;
    if (ts.isStringLiteral(init)) value = init.text;
    else if (ts.isJsxExpression(init) && init.expression) {
      const x = init.expression;
      if (ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x)) value = x.text;
      else if (ts.isNumericLiteral(x)) value = x.text;
    }
    if (value !== undefined) attrs.push(`${attrName(name)}="${escAttr(value)}"`);
  }
  if (tag === "svg" && !attrs.some((a) => a.startsWith("xmlns="))) attrs.unshift('xmlns="http://www.w3.org/2000/svg"');
  const kids = ts.isJsxElement(el)
    ? el.children.filter((c): c is JsxEl => ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c)).map((c) => jsxToSvg(sf, c))
    : [];
  const open = `<${tag}${attrs.length ? ` ${attrs.join(" ")}` : ""}`;
  return kids.length ? `${open}>${kids.join("")}</${tag}>` : `${open}/>`;
}

/** The first `<svg>` in `code` that belongs to component `name` (or anywhere, failing that), as static SVG. */
export function svgFromComponent(code: string, file: string, name: string): string | null {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const firstSvg = (n: ts.Node): JsxEl | undefined => {
    let found: JsxEl | undefined;
    const visit = (x: ts.Node): void => {
      if (found) return;
      if ((ts.isJsxElement(x) || ts.isJsxSelfClosingElement(x)) && (ts.isJsxElement(x) ? x.openingElement : x).tagName.getText(sf) === "svg") {
        found = x;
        return;
      }
      ts.forEachChild(x, visit);
    };
    visit(n);
    return found;
  };
  let scope: ts.Node | undefined;
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name?.text === name) scope = st;
    else if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === name) scope = d;
  }
  const svg = (scope && firstSvg(scope)) ?? firstSvg(sf);
  return svg ? jsxToSvg(sf, svg) : null;
}

/** An SVG preview of a local icon or SVGR file (the catalog's `preview: true` ones), or null. */
export function iconPreviewSvg(root: string, icon: Pick<RepoIcon, "name" | "from">, catalog: IconCatalog = detectIcons(root)): string | null {
  const known = catalog.icons.find((i) => i.name === icon.name && i.from === icon.from && i.preview);
  if (!known) return null;
  const code = readText(resolveInsideRoot(root, known.from));
  if (code === null) return null;
  if (known.source === "svg") return code;
  return svgFromComponent(code, known.from, known.name);
}

// ─── On disk ──────────────────────────────────────────────────────────────────────────────────

export interface IconSwapRequest {
  /** The selected element (`file:line:col`, its call site): the icon, or what directly wraps it. */
  target: string;
  /** The icon to show: one of {@link detectIcons}' (by `name` and `from`). */
  icon: { name: string; from: string };
}

export interface IconSwapResult {
  file: string;
  /** Where the target (the icon, or the element wrapping it) starts now (`file:line:col`). */
  src: string;
  from: IconAt;
  to: RepoIcon;
  importAdded?: string;
  importRemoved?: string;
  files: string[];
  diff: FileDiff;
}

/** The step's line in History: `Swapped icon HelpIcon → InfoIcon`. */
export function iconSwapStepPrompt(from: string, to: string): string {
  return `Swapped icon ${from} → ${to}`;
}

/** Read the target file and find its icon (for the picker's header and the Inspector button). */
export async function iconAtOnDisk(root: string, target: string, catalog: IconCatalog = detectIcons(root)): Promise<IconAt & { src: string }> {
  let loc;
  try {
    loc = resolveSource(root, target);
  } catch (e) {
    throw new IconSwapError("invalid", (e as Error).message);
  }
  const code = await readResolved(loc).catch(() => {
    throw new IconSwapError("not-found", `${loc.file} doesn't exist.`);
  });
  const at = iconAt(code, loc.file, { line: loc.line, column: loc.column ?? 1 }, catalog);
  return { ...at, src: `${loc.file}:${at.line}:${at.column}` };
}

/** Swap the icon at `req.target` on disk. A refusal changes nothing. */
export async function swapIconOnDisk(root: string, req: IconSwapRequest): Promise<IconSwapResult> {
  let loc;
  try {
    loc = resolveSource(root, req.target);
  } catch (e) {
    throw new IconSwapError("invalid", (e as Error).message);
  }
  const catalog = detectIcons(root);
  const icon = catalog.icons.find((i) => i.name === req.icon.name && i.from === req.icon.from);
  if (!icon) throw new IconSwapError("unknown-icon", `${req.icon.name} (${req.icon.from}) isn't one of the repo's icons.`);
  const abs = resolveInsideRoot(root, loc.file);
  if (!existsSync(abs)) throw new IconSwapError("not-found", `${loc.file} doesn't exist.`);
  const code = await readResolved(loc);
  const r = rewriteIconSwap(code, loc.file, { line: loc.line, column: loc.column ?? 1 }, icon, catalog);
  commitSource(loc, r.code);
  const dir = await mkdtemp(join(tmpdir(), "inspa-icon-diff-"));
  let diff: FileDiff;
  try {
    diff = await buildFileDiff(dir, loc.file, Buffer.from(code), Buffer.from(r.code));
  } catch {
    diff = { file: loc.file, status: "modified", diff: "", added: 0, removed: 0 };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return {
    file: loc.file,
    src: `${loc.file}:${r.line}:${r.column}`,
    from: r.from,
    to: r.to,
    ...(r.importAdded ? { importAdded: r.importAdded } : {}),
    ...(r.importRemoved ? { importRemoved: r.importRemoved } : {}),
    files: [loc.file],
    diff,
  };
}
