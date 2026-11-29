/**
 * Shared sections as web components (#566 part 2, was #302; P2-5 "shared sections as web components either way").
 *
 * Each partial in an HTML/CSS project's `components/` folder becomes one ES module, `components/<name>.js`, that
 * defines a standard custom element, so the same header or pricing block drops into any site, CMS or framework:
 *
 * - **Names**: `<site-<name>>`, where `<name>` is {@link htmlComponentName} in kebab case (`feature-card.html` →
 *   `<site-feature-card>`). A name that already starts with `site-` keeps it once (`site-header.html` →
 *   `<site-header>`, not `<site-site-header>`). Every name has a dash, as custom element names must.
 * - **Values**: a partial's `{{key}}` placeholders are filled from the element's `data-key` attributes, escaped the
 *   way `scripts/include.js` escapes them, so `<html-include src="components/x.html" data-title="…">` becomes
 *   `<site-x data-title="…">` with the same result. A placeholder with no value becomes empty. Changing a `data-*`
 *   attribute re-renders. A partial that includes another partial uses that partial's tag.
 * - **Light DOM**: the element renders into itself (no shadow root), so the page's `tokens.css` and shared rules
 *   still apply, and it is `display: contents`, so it adds no box (`.grid > *` still lays out the cards).
 * - **Slots**: none. The template has no marked editable regions, and no marker convention exists yet; when one
 *   does, its regions become `<slot>`s here.
 * - **CSS**: a rule goes with a partial only when that partial is the one partial holding every class of every
 *   selector in it (`.brand` goes with the header; `.container`, used by header and footer, does not). Rules with
 *   no class (element rules in `base.css`, `:root` tokens), with an id or attribute selector, or inside an at-rule
 *   stay in the shared stylesheets and are listed in `components/README.md`. A module adds its rules to the
 *   document once, in a `<style data-site-component="<name>">`.
 *
 * `components/index.js` imports them all; `components/README.md` shows the one `<script type="module">` line and
 * each tag. Pure: {@link webComponentFiles} reads the project folder and returns files; nothing is written.
 */
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { htmlComponentName } from "../html-stamp.js";
import { isPage, parseAttributes, resolveRef, type SiteFile } from "./site.js";

export interface Partial {
  /** POSIX path relative to the project, e.g. `components/feature-card.html`. */
  file: string;
  html: string;
}

export interface CssRule {
  /** The stylesheet it came from (POSIX, relative to the project). */
  file: string;
  /** The selector list, or the at-rule prelude for an at-rule. */
  selector: string;
  /** The whole rule as written. */
  text: string;
  atRule: boolean;
}

/** `components/feature-card.html` → `site-feature-card`; `components/site-header.html` → `site-header`. */
export function webComponentTag(file: string): string {
  const kebab = htmlComponentName(file)
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
    .toLowerCase();
  return kebab.startsWith("site-") ? kebab : `site-${kebab}`;
}

/** The class names an HTML fragment uses in its `class` attributes. */
export function classesIn(html: string): Set<string> {
  const out = new Set<string>();
  for (const m of html.matchAll(/<[a-z][\w-]*\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    const cls = parseAttributes(m[1]!).get("class");
    if (cls) for (const c of cls.split(/\s+/)) if (c && !c.includes("{{")) out.add(c);
  }
  return out;
}

/** The top-level rules of a stylesheet, comments dropped. A `{` or `}` inside a string is not expected. */
export function splitCss(css: string, file: string): CssRule[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: CssRule[] = [];
  let start = 0;
  let depth = 0;
  let open = -1;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "{") {
      if (depth === 0) open = i;
      depth++;
    } else if (c === "}") {
      depth--;
      if (depth === 0) {
        const selector = src.slice(start, open).trim();
        rules.push({ file, selector, text: src.slice(start, i + 1).trim(), atRule: selector.startsWith("@") });
        start = i + 1;
      }
    } else if (c === ";" && depth === 0) {
      const stmt = src.slice(start, i + 1).trim(); // `@import …;`, `@charset …;`
      if (stmt) rules.push({ file, selector: stmt, text: stmt, atRule: true });
      start = i + 1;
    }
  }
  return rules;
}

/** The classes of one selector, or null when it can't be judged by classes (no class, an id, an attribute). */
function selectorClasses(selector: string): string[] | null {
  if (/[#[]/.test(selector)) return null;
  const classes = [...selector.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]!);
  return classes.length ? classes : null;
}

/** The tag of the one partial that owns `rule`, or null when it stays shared. */
export function ruleOwner(rule: CssRule, classesByTag: ReadonlyMap<string, ReadonlySet<string>>): string | null {
  if (rule.atRule) return null;
  const selectors = rule.selector.split(",").map((s) => selectorClasses(s.trim()));
  if (selectors.some((s) => s === null)) return null;
  const owners = [...classesByTag].filter(([, set]) => selectors.every((s) => s!.every((c) => set.has(c)))).map(([tag]) => tag);
  return owners.length === 1 ? owners[0]! : null;
}

const PLACEHOLDER = /\{\{\s*([\w-]+)\s*\}\}/g;
const INCLUDE = /<html-include\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/html-include\s*>/gi;

/** The placeholder keys of a partial, in first-use order. */
export function placeholderKeys(html: string): string[] {
  return [...new Set([...html.matchAll(PLACEHOLDER)].map((m) => m[1]!))];
}

/** The partial with its `@component` comment dropped and each `<html-include>` of a known partial made its tag. */
function templateOf(p: Partial, tagByFile: ReadonlyMap<string, string>): string {
  return p.html
    .replace(/^\s*<!--\s*@component[\s\S]*?-->\s*/, "")
    .replace(INCLUDE, (all, attrText: string) => {
      const attrs = parseAttributes(attrText);
      const file = resolveRef(p.file, attrs.get("src") ?? "");
      const tag = file ? tagByFile.get(file) : undefined;
      if (!tag) return all;
      const rest = attrText.replace(/\s+src\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, "");
      return `<${tag}${rest}></${tag}>`;
    })
    .trim();
}

/** The ES module that defines `tag` for partial `p`. */
export function elementModule(tag: string, template: string, css: string): string {
  const className = tag
    .split("-")
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join("");
  const keys = placeholderKeys(template);
  return `// <${tag}>: generated by inspa from an HTML/CSS project's partial. Light DOM; fill it with data-* attributes.
const tag = ${JSON.stringify(tag)};
const css = ${JSON.stringify(`${tag} { display: contents; }\n${css}`)};
const template = ${JSON.stringify(template)};
const escape = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

class ${className} extends HTMLElement {
  static observedAttributes = ${JSON.stringify(keys.map((k) => `data-${k}`))};
  connectedCallback() {
    if (!document.querySelector(\`style[data-site-component="\${tag}"]\`)) {
      const style = document.createElement("style");
      style.dataset.siteComponent = tag;
      style.textContent = css;
      document.head.append(style);
    }
    if (!this.rendered) this.render();
  }
  attributeChangedCallback() {
    if (this.rendered) this.render();
  }
  render() {
    this.rendered = true;
    const values = {};
    for (const { name, value } of this.attributes) if (name.startsWith("data-")) values[name.slice(5)] = escape(value);
    this.innerHTML = template.replace(/\\{\\{\\s*([\\w-]+)\\s*\\}\\}/g, (_, key) => values[key] ?? "");
  }
}

if (!customElements.get(tag)) customElements.define(tag, ${className});
export default ${className};
`;
}

export interface WebComponentsResult {
  /** `components/<name>.js` per partial, `components/index.js` and `components/README.md`. */
  files: SiteFile[];
  /** Tag per partial file. */
  tags: Map<string, string>;
  /** The rules that stay in the shared stylesheets (listed in the README). */
  shared: CssRule[];
}

/** The partials in the project's `components/` folder (an `.html` file without `<html>`), in path order. */
export function readPartials(dir: string): Partial[] {
  const root = realpathSync(dir);
  const out: Partial[] = [];
  const visit = (abs: string, rel: string) => {
    let names: string[];
    try {
      names = readdirSync(abs).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (name.startsWith(".")) continue;
      const a = path.join(abs, name);
      const r = `${rel}/${name}`;
      const st = statSync(a);
      if (st.isDirectory()) visit(a, r);
      else if (/\.html?$/i.test(name)) {
        const html = readFileSync(a, "utf8");
        if (!isPage(html)) out.push({ file: r, html });
      }
    }
  };
  visit(path.join(root, "components"), "components");
  return out;
}

/**
 * The web component files for `partials`, with CSS split from `stylesheets` (the site's `.css` files, as shipped).
 * Throws when two partials would get the same tag.
 */
export function webComponents(partials: readonly Partial[], stylesheets: readonly SiteFile[]): WebComponentsResult {
  const tags = new Map<string, string>();
  const byTag = new Map<string, string>();
  for (const p of partials) {
    const tag = webComponentTag(p.file);
    const clash = byTag.get(tag);
    if (clash) throw new Error(`${p.file} and ${clash} would both be <${tag}>; rename one of them.`);
    byTag.set(tag, p.file);
    tags.set(p.file, tag);
  }
  const classesByTag = new Map(partials.map((p) => [tags.get(p.file)!, classesIn(p.html)] as const));
  const owned = new Map<string, string[]>();
  const shared: CssRule[] = [];
  for (const sheet of stylesheets) {
    for (const rule of splitCss(sheet.data.toString("utf8"), sheet.path)) {
      const owner = ruleOwner(rule, classesByTag);
      if (owner) owned.set(owner, [...(owned.get(owner) ?? []), rule.text]);
      else shared.push(rule);
    }
  }

  const files: SiteFile[] = [];
  const modules: { tag: string; file: string; module: string; keys: string[] }[] = [];
  for (const p of partials) {
    const tag = tags.get(p.file)!;
    const template = templateOf(p, tags);
    const module = `components/${tag}.js`;
    files.push({ path: module, data: Buffer.from(elementModule(tag, template, (owned.get(tag) ?? []).join("\n\n")), "utf8") });
    modules.push({ tag, file: p.file, module, keys: placeholderKeys(template) });
  }
  const index = `// Registers every <site-*> element of this site. Load it once: <script type="module" src="components/index.js"></script>\n${modules
    .map((m) => `import "./${m.tag}.js";`)
    .join("\n")}\n`;
  files.push({ path: "components/index.js", data: Buffer.from(index, "utf8") });
  files.push({ path: "components/README.md", data: Buffer.from(readme(modules, shared), "utf8") });
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { files, tags, shared };
}

function readme(modules: readonly { tag: string; file: string; keys: string[] }[], shared: readonly CssRule[]): string {
  const lines = [
    "# Web components",
    "",
    "Each shared section of this site is a standard web component. Add this line once to any page, then use the tags:",
    "",
    "```html",
    '<link rel="stylesheet" href="styles/tokens.css" />',
    '<script type="module" src="components/index.js"></script>',
    "```",
    "",
    "The elements render into the page itself (no shadow DOM), so the page's tokens and shared styles apply. Fill a",
    "section with `data-*` attributes; changing one re-renders it.",
    "",
    "| Tag | From | Attributes |",
    "| --- | --- | --- |",
    ...modules.map((m) => `| \`<${m.tag}>\` | \`${m.file}\` | ${m.keys.map((k) => `\`data-${k}\``).join(", ") || "none"} |`),
    "",
    "Names are `site-` plus the partial's name; a partial already named `site-…` keeps one `site-`.",
    "",
    "## Styles left in the shared stylesheets",
    "",
    "Each component carries the rules that only it uses. These rules stay shared (no class, an id or attribute",
    "selector, an at-rule, or classes more than one section uses), so link the stylesheets they are in as well:",
    "",
    ...(shared.length ? shared.map((r) => `- \`${r.file}\`: \`${r.selector.replace(/\s+/g, " ")}\``) : ["- none"]),
    "",
  ];
  return lines.join("\n");
}
