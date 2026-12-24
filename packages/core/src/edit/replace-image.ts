/**
 * Replace image (#410): swap the selected image's `src` for a repo asset (or a new upload) as
 * one deterministic code edit, no agent.
 *
 *   rewriteImageSrc(code, "src/Header.tsx", { line: 4, column: 7 }, { path: "src/assets/new-logo.svg" })
 *     `<img src={logoUrl} alt="Acme" />` + `import logoUrl from "./assets/logo.svg";`
 *     → `import logoUrl from "./assets/new-logo.svg";` (only this element used it)
 *
 * The `src` is rewritten where it is written:
 *
 *   - a string literal (`src="/logo.svg"`, `src={"…"}`) becomes the new asset's URL for a
 *     `public/` asset, or `src={newLogoUrl}` plus `import newLogoUrl from "./assets/new-logo.svg"`
 *     for a bundled one (Vite turns the import into the URL);
 *   - an imported asset (`src={logoUrl}`, a default import of an image file) gets its import
 *     path updated when only this element uses it, or a new import when others share it (they
 *     keep the old image). A `public/` asset replaces it with a URL literal, and the old import
 *     goes when nothing else uses it;
 *   - anything else (a prop, a variable, a call, a template with `${…}`) is **computed**: refused
 *     with a message, nothing changes.
 *
 * `alt` and every other attribute stay byte for byte. Undo is the session's: the step's
 * checkpoint holds the file and, for an upload, the new asset file, so undoing it restores the
 * old `src` and removes the asset that only this step wrote.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import ts = require("typescript");
import { AssetError, type AssetUpload, detectAssetsFolder, parseAssetUpload, prepareAsset, writeAsset } from "../assets.js";
import { resolveInsideRoot } from "../context.js";
import { buildFileDiff, type FileDiff } from "./diff.js";
import { importStatementEdit } from "./insert.js";
import { findJsxElement } from "./text.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { commitSource, readResolved, resolveSource } from "../source-resolve.js";

export type ReplaceImageRefusal = "computed" | "no-src" | "not-found" | "same" | "invalid";

/** Thrown when the image can't be replaced in place; `reason` says why. */
export class ReplaceImageError extends Error {
  readonly reason: ReplaceImageRefusal;
  constructor(reason: ReplaceImageRefusal, message: string) {
    super(message);
    this.name = "ReplaceImageError";
    this.reason = reason;
  }
}

/** Files that can be picked as the new image. */
export const IMAGE_FILE_RE = /\.(svg|png|jpe?g|webp|gif|avif)$/i;
/** An import that is an image asset (`./logo.svg`, `../img/a.png?url`). */
const IMAGE_IMPORT_RE = /\.(svg|png|jpe?g|webp|gif|avif)(\?[\w=&-]*)?$/i;

/** Where the current `src` comes from. */
export interface ImageSource {
  /** `literal`: a string in the JSX; `import`: a default import of an image file. */
  kind: "literal" | "import";
  /** The URL (literal) or module specifier (import) as written. */
  value: string;
  /** The imported binding, for `import`. */
  binding?: string;
  /** For `import`: other code in the file uses the binding too. */
  shared?: boolean;
  /** The element's tag as written, e.g. `img`. */
  tag: string;
  /** Its `alt`, when it is a plain string. */
  alt?: string;
}

/** The asset to point at: a root-relative POSIX path. `public/…` is served from `/`. */
export interface ImageAssetRef {
  path: string;
}

export interface ImageRewrite {
  code: string;
  from: ImageSource;
  /** The new `src` as written: a URL, or the binding of the (new or updated) import. */
  to: string;
  importAdded?: string;
  importUpdated?: string;
  importRemoved?: string;
  /** Where the element starts now (imports above it may have moved it). */
  line: number;
  column: number;
}

interface Splice {
  from: number;
  to: number;
  text: string;
}

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

const isPublic = (p: string) => p === "public" || p.startsWith("public/");

/** The URL a `public/` asset is served at: `public/img/logo.svg` → `/img/logo.svg`. */
export function publicAssetUrl(assetPath: string): string {
  return assetPath.slice("public".length) || "/";
}

/** The import specifier for `assetPath` from `fromFile`: `./assets/logo.svg`. */
export function assetSpecifier(fromFile: string, assetPath: string): string {
  let rel = path.posix.relative(path.posix.dirname(fromFile.replace(/\\/g, "/")), assetPath);
  if (!rel.startsWith(".")) rel = `./${rel}`;
  return rel;
}

/** `new-logo.svg` → `newLogoUrl` (a valid identifier). */
export function assetBindingName(assetPath: string): string {
  const stem = path.posix.basename(assetPath).replace(/\.[^.]+$/, "");
  const camel = stem.replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) => (c ? c.toUpperCase() : "")).replace(/^[A-Z]/, (c) => c.toLowerCase());
  return `${(camel || "image").replace(/^[0-9]/, (d) => `_${d}`)}Url`;
}

function identifiers(sf: ts.SourceFile): Set<string> {
  const out = new Set<string>();
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) out.add(n.text);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** Is `name` used anywhere except its import and the nodes in `skip`? */
function usedElsewhere(sf: ts.SourceFile, name: string, skip: ts.Node): boolean {
  let used = false;
  const visit = (n: ts.Node): void => {
    if (used || ts.isImportDeclaration(n) || n === skip) return;
    if (ts.isIdentifier(n) && n.text === name) {
      used = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return used;
}

/** The default import that binds `name` (`import name from "…"`), if that's what it is. */
function defaultImportOf(sf: ts.SourceFile, name: string): ts.ImportDeclaration | undefined {
  for (const st of sf.statements) {
    if (
      ts.isImportDeclaration(st) &&
      st.importClause &&
      !st.importClause.isTypeOnly &&
      st.importClause.name?.text === name &&
      ts.isStringLiteral(st.moduleSpecifier)
    )
      return st;
  }
  return undefined;
}

/** The binding of an existing default import of `spec`, so a second element reuses it. */
function existingImportOf(sf: ts.SourceFile, spec: string): string | undefined {
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && st.importClause?.name && ts.isStringLiteral(st.moduleSpecifier) && st.moduleSpecifier.text === spec)
      return st.importClause.name.text;
  }
  return undefined;
}

function lineStart(code: string, pos: number): number {
  return code.lastIndexOf("\n", pos - 1) + 1;
}
function lineEndAfterBreak(code: string, pos: number): number {
  const nl = code.indexOf("\n", pos);
  return nl < 0 ? code.length : nl + 1;
}

/** Remove the default binding from its import: the whole line, or `name, ` before `{ … }`. */
function removeDefaultImport(code: string, sf: ts.SourceFile, st: ts.ImportDeclaration): Splice {
  const c = st.importClause!;
  if (!c.namedBindings) return { from: lineStart(code, st.getStart(sf)), to: lineEndAfterBreak(code, st.end), text: "" };
  return { from: c.name!.getStart(sf), to: c.namedBindings.getStart(sf), text: "" };
}

interface Found {
  sf: ts.SourceFile;
  el: ts.JsxElement | ts.JsxSelfClosingElement;
  attr: ts.JsxAttribute;
  source: ImageSource;
  /** For a literal: the string node to rewrite. For an import: its declaration. */
  literal?: ts.StringLiteralLike;
  decl?: ts.ImportDeclaration;
}

function find(code: string, file: string, target: { line: number; column: number }): Found {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const el = findJsxElement(sf, target.line, target.column);
  if (!el)
    throw new ReplaceImageError(
      "not-found",
      `No JSX element starts at ${file}:${target.line}:${target.column}; the file may have changed. Reload the app and try again.`,
    );
  const opening = ts.isJsxElement(el) ? el.openingElement : el;
  const tag = opening.tagName.getText(sf);
  let attr: ts.JsxAttribute | undefined;
  let alt: string | undefined;
  for (const p of opening.attributes.properties) {
    if (!ts.isJsxAttribute(p)) continue;
    const name = p.name.getText(sf);
    if (name === "src") attr = p;
    if (name === "alt" && p.initializer && ts.isStringLiteral(p.initializer)) alt = p.initializer.text;
  }
  if (!attr || !attr.initializer) throw new ReplaceImageError("no-src", `<${tag}> at ${file}:${target.line} has no src to replace.`);
  const base = { tag, ...(alt !== undefined ? { alt } : {}) };
  const init = attr.initializer;
  if (ts.isStringLiteral(init)) return { sf, el, attr, literal: init, source: { kind: "literal", value: init.text, ...base } };
  const expr = ts.isJsxExpression(init) ? init.expression : undefined;
  if (expr && (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr))) {
    return { sf, el, attr, literal: expr, source: { kind: "literal", value: expr.text, ...base } };
  }
  if (expr && ts.isIdentifier(expr)) {
    const decl = defaultImportOf(sf, expr.text);
    const spec = decl && (decl.moduleSpecifier as ts.StringLiteral).text;
    if (decl && spec && IMAGE_IMPORT_RE.test(spec)) {
      return { sf, el, attr, decl, source: { kind: "import", value: spec, binding: expr.text, shared: usedElsewhere(sf, expr.text, attr), ...base } };
    }
  }
  const written = expr ? expr.getText(sf) : init.getText(sf);
  throw new ReplaceImageError(
    "computed",
    `This image's src is computed (\`${written.length > 60 ? `${written.slice(0, 57)}…` : written}\`), so Inspa can't tell which file to change. Ask the agent to replace it instead.`,
  );
}

/** Where the element's current `src` comes from. Throws {@link ReplaceImageError} (`computed`, `no-src`, `not-found`). */
export function imageSourceAt(code: string, file: string, target: { line: number; column: number }): ImageSource {
  return find(code, file, target).source;
}

/**
 * Point the `src` of the element at `target` (1-based line/column in `file`) at `asset`, in place.
 * Throws {@link ReplaceImageError}.
 */
export function rewriteImageSrc(code: string, file: string, target: { line: number; column: number }, asset: ImageAssetRef): ImageRewrite {
  const assetPath = asset.path.replace(/\\/g, "/").replace(/^\.\/+/, "");
  if (!IMAGE_FILE_RE.test(assetPath)) throw new ReplaceImageError("invalid", `${assetPath} isn't an image file.`);
  const f = find(code, file, target);
  const { sf, attr, source } = f;
  const pub = isPublic(assetPath);
  const url = pub ? publicAssetUrl(assetPath) : undefined;
  const spec = pub ? undefined : assetSpecifier(file, assetPath);
  if ((source.kind === "literal" && url !== undefined && source.value === url) || (source.kind === "import" && spec !== undefined && source.value === spec)) {
    throw new ReplaceImageError("same", `This image already is ${assetPath}.`);
  }
  const splices: Splice[] = [];
  const init = attr.initializer!;
  const out: Omit<ImageRewrite, "code" | "line" | "column"> = { from: source, to: "" };
  const quote = (s: string) => {
    const q = f.literal && ts.isStringLiteral(f.literal) ? code[f.literal.getStart(sf)] : '"';
    return q === "'" ? `'${s.replace(/'/g, "&apos;")}'` : `"${s.replace(/"/g, "&quot;")}"`;
  };
  /** Point `src` at a binding, importing `spec` unless the file already does. */
  const useImport = (spec: string, avoid?: string) => {
    let binding = existingImportOf(sf, spec);
    if (!binding || binding === avoid) {
      const taken = identifiers(sf);
      const stem = assetBindingName(assetPath);
      binding = stem;
      for (let i = 2; taken.has(binding); i++) binding = `${stem.replace(/Url$/, "")}${i}Url`;
      const ie = importStatementEdit(code, sf, { name: binding, from: spec, default: true });
      splices.push({ from: ie.at, to: ie.at, text: ie.text });
      out.importAdded = ie.text.trim();
    }
    splices.push({ from: init.getStart(sf), to: init.end, text: `{${binding}}` });
    out.to = binding;
  };

  if (source.kind === "literal") {
    if (url !== undefined) {
      // Same kind of string, same quotes: only the URL changes.
      const lit = f.literal!;
      const text = ts.isStringLiteral(lit) && lit.parent === attr ? quote(url) : JSON.stringify(url);
      splices.push({ from: lit.getStart(sf), to: lit.end, text });
      out.to = url;
    } else useImport(spec!);
  } else {
    const decl = f.decl!;
    const binding = source.binding!;
    if (url !== undefined) {
      splices.push({ from: init.getStart(sf), to: init.end, text: quote(url) });
      out.to = url;
      if (!source.shared) {
        splices.push(removeDefaultImport(code, sf, decl));
        out.importRemoved = decl.getText(sf);
      }
    } else if (!source.shared && !existingImportOf(sf, spec!)) {
      const ms = decl.moduleSpecifier;
      const q = code[ms.getStart(sf)] === "'" ? "'" : '"';
      splices.push({ from: ms.getStart(sf), to: ms.end, text: `${q}${spec}${q}` });
      out.importUpdated = `${source.value} → ${spec}`;
      out.to = binding;
    } else {
      useImport(spec!, binding);
      if (!source.shared) {
        splices.push(removeDefaultImport(code, sf, decl));
        out.importRemoved = decl.getText(sf);
      }
    }
  }

  const start = f.el.getStart(sf);
  splices.sort((a, b) => b.from - a.from || b.to - a.to);
  let next = code;
  let at = start;
  for (const s of splices) {
    next = next.slice(0, s.from) + s.text + next.slice(s.to);
    if (s.to <= start) at += s.text.length - (s.to - s.from);
  }
  const before = next.slice(0, at);
  return { code: next, ...out, line: before.split("\n").length, column: at - (before.lastIndexOf("\n") + 1) + 1 };
}

/** One image the picker can offer. */
export interface ImageAsset {
  /** Root-relative POSIX path. */
  path: string;
  name: string;
  bytes: number;
}

export const MAX_LISTED_IMAGES = 500;
const SKIP_DIRS = new Set(["node_modules", ".git", ".inspa", "dist", "build", ".next", "coverage"]);

/**
 * The images the picker offers: everything under the project's assets folder, plus `public/`
 * and `src/assets` when they exist (a project often has both), sorted by path.
 */
export function listImageAssets(root: string): { folder: string; kind: "public" | "bundled"; assets: ImageAsset[]; truncated: boolean } {
  const folder = detectAssetsFolder(root);
  const dirs = [...new Set([folder.folder, "public", "src/assets"])];
  const assets: ImageAsset[] = [];
  let truncated = false;
  const walk = (rel: string, depth: number) => {
    if (depth > 6 || truncated) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(resolveInsideRoot(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const child = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) walk(child, depth + 1);
      } else if (e.isFile() && IMAGE_FILE_RE.test(e.name)) {
        if (assets.length >= MAX_LISTED_IMAGES) {
          truncated = true;
          return;
        }
        let bytes = 0;
        try {
          bytes = statSync(resolveInsideRoot(root, child)).size;
        } catch {
          /* listed anyway */
        }
        assets.push({ path: child, name: e.name, bytes });
      }
    }
  };
  const seen = new Set<string>();
  for (const d of dirs) {
    // `src/assets` inside a configured `src` is walked once.
    if ([...seen].some((s) => d === s || d.startsWith(`${s}/`))) continue;
    seen.add(d);
    walk(d, 0);
  }
  const unique = [...new Map(assets.map((a) => [a.path, a])).values()].sort((a, b) => a.path.localeCompare(b.path));
  return { folder: folder.folder, kind: folder.kind, assets: unique, truncated };
}

export interface ReplaceImageRequest {
  /** The image element, `file:line:col` (its `data-inspa-src`). */
  target: string;
  /** An image already in the repo (root-relative)… */
  asset?: string;
  /** …or a new one to add to the assets folder first (validated like Asset drop: type, 2 MB, SVG scripts). */
  upload?: AssetUpload | unknown;
}

export interface ReplaceImageResult {
  file: string;
  /** Where the element starts now (`file:line:col`). */
  src: string;
  /** The asset it shows now. */
  asset: string;
  /** True when `asset` was uploaded by this edit. */
  added: boolean;
  from: ImageSource;
  to: string;
  importAdded?: string;
  importUpdated?: string;
  importRemoved?: string;
  /** Changed files: the source file, and the new asset when one was added. */
  files: string[];
  diff: FileDiff;
}

/** The step's line in History: `Replaced image logo.svg → new-logo.svg`. */
export function replaceImageStepPrompt(from: ImageSource, asset: string): string {
  const name = (s: string) => s.split(/[/\\]/).pop()!.replace(/\?.*$/, "") || s;
  return `Replaced image ${name(from.value)} → ${name(asset)}`;
}

/**
 * Replace the image at `req.target` on disk: check the upload (if any), rewrite the source, then
 * write the new asset and the file. A refusal changes nothing.
 */
export async function replaceImageOnDisk(root: string, req: ReplaceImageRequest): Promise<ReplaceImageResult> {
  let loc;
  try {
    loc = resolveSource(root, req.target);
  } catch (e) {
    throw new ReplaceImageError("invalid", (e as Error).message);
  }
  if (!!req.asset === !!req.upload) throw new ReplaceImageError("invalid", "Choose an image from the repo or upload one.");
  const abs = resolveInsideRoot(root, loc.file);
  const code = await readResolved(loc).catch(() => {
    throw new ReplaceImageError("not-found", `${loc.file} doesn't exist.`);
  });
  let assetPath: string;
  let prepared;
  if (req.upload) {
    try {
      prepared = prepareAsset(root, parseAssetUpload(req.upload));
    } catch (e) {
      if (e instanceof AssetError) throw new ReplaceImageError("invalid", e.message);
      throw e;
    }
    assetPath = prepared.path;
  } else {
    assetPath = req.asset!.replace(/\\/g, "/").replace(/^\.\/+/, "");
    let assetAbs: string;
    try {
      assetAbs = resolveInsideRoot(root, assetPath);
    } catch {
      throw new ReplaceImageError("invalid", `${assetPath} is outside the project.`);
    }
    if (!IMAGE_FILE_RE.test(assetPath) || !existsSync(assetAbs)) throw new ReplaceImageError("invalid", `${assetPath} isn't an image in the project.`);
  }
  const r = rewriteImageSrc(code, loc.file, { line: loc.line, column: loc.column ?? 1 }, { path: assetPath });
  assertInDesignerScope(root, prepared ? [abs, prepared.path] : [abs]);
  if (prepared) {
    try {
      await writeAsset(root, prepared);
    } catch (e) {
      if (e instanceof AssetError) throw new ReplaceImageError("invalid", e.message);
      throw e;
    }
  }
  commitSource(loc, r.code);
  const dir = await mkdtemp(join(tmpdir(), "inspa-image-diff-"));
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
    asset: assetPath,
    added: !!prepared,
    from: r.from,
    to: r.to,
    ...(r.importAdded ? { importAdded: r.importAdded } : {}),
    ...(r.importUpdated ? { importUpdated: r.importUpdated } : {}),
    ...(r.importRemoved ? { importRemoved: r.importRemoved } : {}),
    files: prepared ? [loc.file, assetPath] : [loc.file],
    diff,
  };
}
