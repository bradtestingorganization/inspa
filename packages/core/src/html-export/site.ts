/**
 * What an HTML/CSS project ships (#301, P2-5 "export + simple hosting"): the files of a self-contained site that
 * opens from `file://`, from a sub-path, or from any static host, and that Inspa Cloud takes as a hosted version.
 *
 * {@link collectSite} walks the project folder and returns, in path order:
 * - every page: an `.html` / `.htm` file with an `<html>` element (an `.html` file without one is a partial, the
 *   same rule the static server uses), with each `<html-include src=…>` replaced by the partial it names, filled in
 *   exactly as `scripts/include.js` does in the browser (`{{key}}` gets the include's `data-key`, escaped; a key with
 *   no value becomes empty; partials may include partials; `src` resolves against the page). The include runtime's
 *   `<script>` is dropped from the page, since nothing is left for it to do (and a module script never runs from
 *   `file://`);
 * - every other file, wherever it sits (`styles/`, `assets/`, a root `styles.css` and `hero.png`, `css/`, `img/`,
 *   `js/`, ...), as it is but for stylesheets, whose links are rewritten;
 * - except what never ships: partials, the include runtime (any script that defines `<html-include>`), the
 *   top-level `.inspa/`, `inspa/`, `handoffs/`, `inspa-handoff.json`, README and `package.json`/`package-lock.json`,
 *   any `node_modules/`, and any dotted file or folder (`.git`, `.env`, `.DS_Store`).
 *
 * When a shipped page or stylesheet references a project file that is left out on purpose (a link to a partial, to
 * `README.md`, to something under `inspa/` or a dotted folder), the reference is listed in `warnings`, since it will
 * not resolve in the export.
 *
 * Links are made relative: a root-absolute reference (`/styles/base.css`, `/assets/logo.svg`, `/pricing.html`, `/`)
 * in a page's `href`/`src`/`srcset`/`poster`/`action`, or in a `url(...)`/`@import` of a stylesheet or a page's own
 * CSS, is rewritten relative to the file that holds it (`/` and `/blog/` become `index.html`, `blog/index.html`).
 * Relative links and full URLs are left as they are.
 *
 * Pure over the folder: reads only, writes nothing.
 */
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

export interface SiteFile {
  /** POSIX path relative to the project folder. */
  path: string;
  data: Buffer;
}

export interface CollectSiteOptions {
  /**
   * Gets one line per problem: what the browser would also show (a missing partial, an include loop), and every
   * reference from a shipped file to a project file the export leaves out.
   */
  warnings?: string[];
}

/** Top-level names that never ship (inspa's own files), besides any dotted name, `node_modules` and partials. */
export const NEVER_SHIPPED = ["inspa", "handoffs", "node_modules", "inspa-handoff.json"] as const;
/** Top-level project metadata that never ships. */
const PROJECT_METADATA = /^(readme(\.[^/]*)?|package\.json|package-lock\.json)$/i;

const PAGE_EXT = /\.html?$/i;
const MAX_INCLUDE_DEPTH = 16;

/** True for HTML that is a page (has an `<html>` element), false for a partial. */
export function isPage(html: string): boolean {
  return /<html[\s>]/i.test(html);
}

/** True for a script that defines the `<html-include>` element (the template's `scripts/include.js`). */
export function isIncludeRuntime(js: string): boolean {
  return /customElements\.define\(\s*["']html-include["']/.test(js);
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
/** The escape `scripts/include.js` applies to a `data-*` value. */
const escapeValue = (s: string) => s.replace(/[&<>"]/g, (c) => ESCAPES[c] ?? c);
const escapeText = (s: string) => s.replace(/[&<>]/g, (c) => ESCAPES[c] ?? c);

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
/** Attribute value as the HTML parser hands it to `getAttribute` (the common character references). */
function decodeAttr(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, ref: string) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    }
    return NAMED[ref.toLowerCase()] ?? all;
  });
}

/** The attributes of a start tag's attribute text, names lower-cased, values decoded. */
export function parseAttributes(text: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const re = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const m of text.matchAll(re)) {
    const name = m[1]!.toLowerCase();
    if (!attrs.has(name)) attrs.set(name, decodeAttr(m[2] ?? m[3] ?? m[4] ?? ""));
  }
  return attrs;
}

/**
 * The project path `ref` points at from the file `from` (both POSIX, relative to the project), or null for a full
 * URL, a protocol-relative one, a fragment, or a path that leaves the project. Query and fragment are dropped.
 */
export function resolveRef(from: string, ref: string): string | null {
  const bare = ref.trim().replace(/[?#].*$/s, "");
  if (!bare || /^[a-z][a-z\d+.-]*:/i.test(bare) || bare.startsWith("//")) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(bare);
  } catch {
    return null;
  }
  const joined = decoded.startsWith("/") ? decoded.slice(1) : path.posix.join(path.posix.dirname(from), decoded);
  const normal = path.posix.normalize(joined || ".");
  if (normal === ".." || normal.startsWith("../") || normal.startsWith("/")) return null;
  return normal === "." ? "" : normal;
}

/**
 * `ref` rewritten relative to the file `from` when it is root-absolute (`/x`, not `//x`), else `ref` unchanged.
 * A folder (`/`, `/blog/`) gets its `index.html`, since `file://` serves no index.
 */
export function relativizeRef(from: string, ref: string): string {
  const lead = ref.match(/^\s*/)![0];
  const body = ref.slice(lead.length);
  if (!body.startsWith("/") || body.startsWith("//")) return ref;
  const cut = body.search(/[?#]/);
  const pathname = cut < 0 ? body : body.slice(0, cut);
  const suffix = cut < 0 ? "" : body.slice(cut);
  let target = pathname.slice(1);
  if (target === "" || target.endsWith("/")) target += "index.html";
  const rel = path.posix.relative(path.posix.dirname(from), path.posix.normalize(target));
  return lead + (rel || path.posix.basename(target)) + suffix;
}

/** CSS with every root-absolute `url(...)` and `@import "..."` made relative to `from`. */
export function relativizeCss(css: string, from: string): string {
  return css
    .replace(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi, (all, q: string, ref: string) =>
      ref.startsWith("/") && !ref.startsWith("//") ? `url(${q}${relativizeRef(from, ref)}${q})` : all,
    )
    .replace(/@import\s+(["'])([^"']*)\1/gi, (all, q: string, ref: string) =>
      ref.startsWith("/") && !ref.startsWith("//") ? `@import ${q}${relativizeRef(from, ref)}${q}` : all,
    );
}

const URL_ATTRS = /(\s(?:href|src|poster|action|data)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi;
const SRCSET_ATTR = /(\s(?:srcset|imagesrcset)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi;

/** A page with its root-absolute links (attributes, `srcset`, inline and `<style>` CSS) made relative to `from`. */
export function relativizeHtml(html: string, from: string): string {
  const quoted = (pre: string, dq: string | undefined, sq: string | undefined, map: (v: string) => string) =>
    dq !== undefined ? `${pre}"${map(dq)}"` : `${pre}'${map(sq ?? "")}'`;
  return relativizeCss(html, from)
    .replace(URL_ATTRS, (_all, pre: string, dq?: string, sq?: string) => quoted(pre, dq, sq, (v) => relativizeRef(from, v)))
    .replace(SRCSET_ATTR, (_all, pre: string, dq?: string, sq?: string) =>
      quoted(pre, dq, sq, (v) =>
        v
          .split(",")
          .map((part) => part.replace(/^(\s*)(\S+)/, (_m, ws: string, url: string) => ws + relativizeRef(from, url)))
          .join(","),
      ),
    );
}

const INCLUDE = /<html-include\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/html-include\s*>/gi;

/**
 * `html` (the page at `page`) with every `<html-include>` replaced by its partial, as `scripts/include.js` does in
 * the browser. `read(path)` returns a partial's text, or null when there is none. An include with no `src` is left
 * as it is (the browser leaves it too); a missing partial becomes the browser's "Missing partial: …" text.
 */
export function inlineIncludes(
  html: string,
  page: string,
  read: (file: string) => string | null,
  warnings: string[] = [],
  depth = 0,
): string {
  return html.replace(INCLUDE, (all, attrText: string) => {
    const attrs = parseAttributes(attrText);
    const src = attrs.get("src");
    if (!src) return all;
    const file = resolveRef(page, src);
    const text = file ? read(file) : null;
    if (text === null) {
      warnings.push(`${page}: missing partial ${src}`);
      return escapeText(`Missing partial: ${src}`);
    }
    if (depth >= MAX_INCLUDE_DEPTH) {
      warnings.push(`${page}: partials nested more than ${MAX_INCLUDE_DEPTH} deep at ${src} (an include loop?)`);
      return escapeText(`Missing partial: ${src}`);
    }
    const values: Record<string, string> = {};
    for (const [name, value] of attrs) if (name.startsWith("data-")) values[name.slice(5)] = escapeValue(value);
    const filled = text.replace(/\{\{\s*([\w-]+)\s*\}\}/g, (_m, key: string) => (Object.hasOwn(values, key) ? values[key]! : ""));
    return inlineIncludes(filled, page, read, warnings, depth + 1);
  });
}

/** `html` without the `<script src=…>` tags whose source (resolved from `page`) is in `drop`. */
export function dropScripts(html: string, page: string, drop: ReadonlySet<string>): string {
  if (drop.size === 0) return html;
  return html.replace(/[ \t]*<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>\s*<\/script\s*>[ \t]*\r?\n?/gi, (all, attrText: string) => {
    const src = parseAttributes(attrText).get("src");
    const file = src ? resolveRef(page, src) : null;
    return file && drop.has(file) ? "" : all;
  });
}

interface Found {
  rel: string;
  abs: string;
}

/** Every regular file under `root` but dotted names, `node_modules` and {@link NEVER_SHIPPED}, in path order. */
function walk(root: string): Found[] {
  const out: Found[] = [];
  const visit = (dir: string, rel: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith(".")) continue;
      if (!rel && (NEVER_SHIPPED as readonly string[]).includes(name)) continue;
      if (name === "node_modules") continue;
      const abs = path.join(dir, name);
      const relPath = rel ? `${rel}/${name}` : name;
      let real: string;
      try {
        real = realpathSync(abs);
      } catch {
        continue; // a dangling link
      }
      if (real !== root && !real.startsWith(root + path.sep)) continue; // a link out of the project
      const st = statSync(real);
      if (st.isDirectory()) visit(abs, relPath);
      else if (st.isFile()) out.push({ rel: relPath, abs: real });
    }
  };
  visit(root, "");
  return out;
}

/** The files of the site in project folder `dir`, in path order (see the file header). */
export function collectSite(dir: string, opts: CollectSiteOptions = {}): SiteFile[] {
  const root = realpathSync(dir);
  const warnings = opts.warnings ?? [];
  const found = walk(root);
  const byPath = new Map(found.map((f) => [f.rel, f.abs]));
  const text = new Map<string, string>();
  const readText = (rel: string): string | null => {
    const abs = byPath.get(rel);
    if (!abs) return null;
    let t = text.get(rel);
    if (t === undefined) {
      t = readFileSync(abs, "utf8");
      text.set(rel, t);
    }
    return t;
  };
  const runtimes = new Set(found.filter((f) => /\.m?js$/i.test(f.rel) && isIncludeRuntime(readText(f.rel)!)).map((f) => f.rel));
  const partials = new Set<string>();

  const files: SiteFile[] = [];
  for (const { rel, abs } of found) {
    if (PAGE_EXT.test(rel)) {
      const html = readText(rel)!;
      if (!isPage(html)) {
        partials.add(rel); // inlined into the pages that use it
        continue;
      }
      const inlined = inlineIncludes(html, rel, readText, warnings);
      files.push({ path: rel, data: Buffer.from(relativizeHtml(dropScripts(inlined, rel, runtimes), rel), "utf8") });
      continue;
    }
    if (runtimes.has(rel) || excludedByName(rel)) continue;
    if (/\.css$/i.test(rel)) files.push({ path: rel, data: Buffer.from(relativizeCss(readText(rel)!, rel), "utf8") });
    else files.push({ path: rel, data: readFileSync(abs) });
  }

  // A shipped page or stylesheet that points at a project file the export leaves out: that link breaks in the export.
  const shipped = new Set(files.map((f) => f.path));
  const leftOut = (rel: string): string | null => {
    if (partials.has(rel)) return "a partial";
    if (runtimes.has(rel)) return "the include runtime";
    const why = excludedByName(rel);
    if (!why) return null; // shipped, or no such file
    try {
      const real = realpathSync(path.join(root, ...rel.split("/")));
      return real.startsWith(root + path.sep) && statSync(real).isFile() ? why : null;
    } catch {
      return null;
    }
  };
  for (const f of files) {
    const isHtml = PAGE_EXT.test(f.path);
    if (!isHtml && !/\.css$/i.test(f.path)) continue;
    const content = f.data.toString("utf8");
    const seen = new Set<string>();
    for (const ref of isHtml ? htmlRefs(content) : cssRefs(content)) {
      const target = resolveRef(f.path, ref);
      if (!target || shipped.has(target) || seen.has(target)) continue;
      seen.add(target);
      const why = leftOut(target);
      if (why) warnings.push(`${f.path}: ${ref.trim()} is left out of the export (${why})`);
    }
  }
  return files;
}

/** Why the file at project path `rel` never ships, judged by its name alone, or null. */
function excludedByName(rel: string): string | null {
  const parts = rel.split("/");
  if (parts.some((p) => p.startsWith("."))) return "a dotted name";
  if (parts.includes("node_modules")) return "dependencies";
  if ((NEVER_SHIPPED as readonly string[]).includes(parts[0]!)) return "inspa's own files";
  if (parts.length === 1 && PROJECT_METADATA.test(rel)) return "project metadata";
  return null;
}

/** Every `url(...)` and `@import "..."` reference in CSS. */
function cssRefs(css: string): string[] {
  const refs: string[] = [];
  for (const m of css.matchAll(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi)) refs.push(m[2]!);
  for (const m of css.matchAll(/@import\s+(["'])([^"']*)\1/gi)) refs.push(m[2]!);
  return refs;
}

/** Every reference in a page's URL attributes, its `srcset`s and its CSS. */
function htmlRefs(html: string): string[] {
  const refs = cssRefs(html);
  for (const m of html.matchAll(URL_ATTRS)) refs.push(m[2] ?? m[3] ?? "");
  for (const m of html.matchAll(SRCSET_ATTR)) {
    for (const part of (m[2] ?? m[3] ?? "").split(",")) {
      const url = part.trim().split(/\s+/)[0];
      if (url) refs.push(url);
    }
  }
  return refs;
}
