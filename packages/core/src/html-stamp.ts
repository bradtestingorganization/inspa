/**
 * Source stamps for plain HTML (the HTML/CSS workflow, the HTML/CSS workflow docs page).
 *
 * A React app gets `data-inspa-src="file:line:col"` from the build plugin (vite-plugin/src/transform.ts)
 * or from the runtime lookup. A plain `.html` page has neither, so the static server
 * (packages/cli/src/static/server.ts) stamps each page and each partial as it serves it:
 * every element in the file gets the place of its own `<` in that file, so selecting it on the
 * canvas, the inspector and an agent's edit all point at the line the designer wrote.
 *
 * It is a scanner, not a parser: it walks the text once, skips comments, `<!doctype>`, closing
 * tags and the raw text of `<script>`, `<style>`, `<textarea>` and `<title>`, and inserts the
 * attributes right after each opening tag's name, so the rest of the tag (attributes with `>` in
 * quotes included) is never read or rewritten. Elements that already carry a stamp are left alone.
 * The document's frame (`html`, `head`, `body`) and head-only elements are not stamped.
 */

export const HTML_SRC_ATTRIBUTE = "data-inspa-src";
export const HTML_COMPONENT_ATTRIBUTE = "data-inspa-component";

/** Elements never stamped: the frame of the page, and what is never drawn. */
const UNSTAMPED = new Set(["html", "head", "body", "meta", "link", "script", "style", "title", "base", "noscript", "template", "slot"]);
/** Elements whose content is raw text: no tag inside them is a tag. */
const RAW_TEXT = new Set(["script", "style", "textarea", "title", "xmp"]);

const escapeAttr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** `components/site-header.html` → `SiteHeader`; `index.html` → `Index`. */
export function htmlComponentName(relPath: string): string {
  const base = relPath.split("/").pop()!.replace(/\.html?$/i, "");
  const name = base
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join("");
  return /^[A-Za-z]/.test(name) ? name : `Page${name}`;
}

export interface HtmlStampResult {
  code: string;
  /** How many elements were stamped. */
  count: number;
}

/**
 * Stamp every element of `html` with its place in `relPath` (relative to the project, POSIX
 * slashes). Lines and columns are 1-based and count `\r\n` as one line break.
 */
export function stampHtml(html: string, relPath: string, component: string = htmlComponentName(relPath)): HtmlStampResult {
  const out: string[] = [];
  let last = 0;
  let count = 0;
  let line = 1;
  let lineStart = 0;
  let i = 0;
  const n = html.length;
  /** Move the line counter up to `to`. */
  let counted = 0;
  const countTo = (to: number) => {
    for (let k = counted; k < to; k++) {
      if (html.charCodeAt(k) === 10) {
        line++;
        lineStart = k + 1;
      }
    }
    counted = Math.max(counted, to);
  };
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt < 0) break;
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    const next = html[lt + 1];
    if (next === "!" || next === "?" || next === "/") {
      const end = html.indexOf(">", lt + 1);
      i = end < 0 ? n : end + 1;
      continue;
    }
    const m = /^[A-Za-z][A-Za-z0-9-]*/.exec(html.slice(lt + 1, lt + 65));
    if (!m) {
      i = lt + 1;
      continue;
    }
    const name = m[0].toLowerCase();
    const nameEnd = lt + 1 + m[0].length;
    const tagEnd = endOfTag(html, nameEnd);
    const tagText = html.slice(nameEnd, tagEnd);
    if (!UNSTAMPED.has(name) && !/\sdata-inspa-src\s*=/i.test(tagText)) {
      countTo(lt);
      const col = lt - lineStart + 1;
      out.push(html.slice(last, nameEnd), ` ${HTML_SRC_ATTRIBUTE}="${escapeAttr(`${relPath}:${line}:${col}`)}" ${HTML_COMPONENT_ATTRIBUTE}="${escapeAttr(component)}"`);
      last = nameEnd;
      count++;
    }
    i = tagEnd;
    if (RAW_TEXT.has(name)) {
      const close = html.toLowerCase().indexOf(`</${name}`, i);
      i = close < 0 ? n : close;
    }
  }
  out.push(html.slice(last));
  return { code: out.join(""), count };
}

/** The index just past the `>` that ends the tag whose attributes start at `from` (quotes respected). */
function endOfTag(html: string, from: number): number {
  let quote: string | null = null;
  for (let k = from; k < html.length; k++) {
    const c = html[k]!;
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === ">") return k + 1;
  }
  return html.length;
}
