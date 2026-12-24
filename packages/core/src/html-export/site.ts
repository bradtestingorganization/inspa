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
import path from "node:path";

/** Top-level names that never ship (inspa's own files), besides any dotted name, `node_modules` and partials. */
export const NEVER_SHIPPED = ["inspa", "handoffs", "node_modules", "inspa-handoff.json"] as const;

/** True for HTML that is a page (has an `<html>` element), false for a partial. */
export function isPage(html: string): boolean {
  return /<html[\s>]/i.test(html);
}

/** True for a script that defines the `<html-include>` element (the template's `scripts/include.js`). */
export function isIncludeRuntime(js: string): boolean {
  return /customElements\.define\(\s*["']html-include["']/.test(js);
}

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
