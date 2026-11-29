/**
 * Shopify sections (#566 part 3, was #303; P2-5 "clean exports to a zip, Shopify sections and Webflow").
 *
 * An HTML/CSS project's shared sections and page sections become Online Store 2.0 theme sections a merchant's
 * developer drops into a theme. No store is ever called: this only writes files.
 *
 * - **What becomes a section**: each partial in `components/` (`sections/<name>.liquid`, `<name>` the partial's kebab
 *   name: `site-header`, `feature-card`) and each top-level `<section>` of a page, with its includes filled in
 *   (`sections/<page>-<class>.liquid`: `index-grid`, `pricing-grid`; a number when one page has two alike).
 * - **Settings**: every plain text node (a heading, a paragraph, a button label, a nav link) becomes a `text` setting
 *   whose `default` is the text, output as `{{ section.settings.<id> | escape }}`. A partial's `{{key}}` placeholder
 *   becomes the setting `<key>` (default: its value at the first page that includes it), in text or in an attribute.
 *   Ids are Shopify-legal (lowercase letters, digits, underscores, starting with a letter) and unique per section.
 * - **Liquid-escaped**: any `{{` or `{%` left in the markup (literal text in an attribute) is wrapped in
 *   `{% raw %}`, so user text never runs as Liquid.
 * - **CSS**: a section's `{% stylesheet %}` holds every class rule whose classes the section all uses. Element-only
 *   rules (`body`, `h1`), id or attribute selectors and at-rules stay out and are listed in `README.md`; `:root`
 *   tokens ship as `assets/inspa-tokens.css`, linked by `snippets/inspa-tokens.liquid`, which every section renders.
 * - **Images**: an `<img src>` (or `srcset`) of a project file is copied to `assets/<file name>` (flat, as Shopify's
 *   `assets/` has no folders; a clash gets its folder in the name) and becomes `{{ '<file>' | asset_url }}`.
 * - **Schema**: `{% schema %}` JSON with `name` (25 characters at most), `settings` and one `presets`
 *   entry, so the section shows in the theme editor's Add section list.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { htmlComponentName } from "../html-stamp.js";
import { collectSite, isPage, parseAttributes, resolveRef, type SiteFile } from "./site.js";
import { classesIn, readPartials, splitCss, type CssRule, type Partial } from "./web-components.js";
import { writeZip } from "./zip.js";

export interface ShopifySetting {
  type: "text";
  id: string;
  label: string;
  /** Left out when there is no text to start with (a placeholder no page fills). */
  default?: string;
}

export interface ShopifySchema {
  name: string;
  settings: ShopifySetting[];
  presets: { name: string }[];
}

export interface ShopifySection {
  /** The section's file name without `.liquid`, e.g. `site-header`, `index-grid`. */
  name: string;
  /** Where it came from: the partial's path, or `<page>` for a page section. */
  from: string;
  liquid: string;
  schema: ShopifySchema;
}

export interface ShopifyExport {
  files: SiteFile[];
  sections: ShopifySection[];
  /** Rules no section carries (element-only, id, attribute, at-rules), listed in `README.md`. */
  left: CssRule[];
  warnings: string[];
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
/** Text as the browser shows it: the common character references decoded. */
export function decodeText(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, ref: string) => {
    if (ref[0] === "#") {
      const code = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    }
    return NAMED[ref.toLowerCase()] ?? all;
  });
}

/** Literal markup with every `{{` / `{%` wrapped in `{% raw %}`, so Liquid prints it instead of running it. */
export function liquidEscape(s: string): string {
  return s.replace(/\{[{%]/g, (m) => `{% raw %}${m}{% endraw %}`);
}

/** A Shopify-legal setting id: lowercase letters, digits and underscores, starting with a letter. */
export function settingId(raw: string): string {
  const id = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return /^[a-z]/.test(id) ? id : `s_${id || "text"}`;
}

/** `components/feature-card.html` → `feature-card`; the section file name of a partial. */
export function sectionName(file: string): string {
  return htmlComponentName(file)
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
    .toLowerCase();
}

const title = (name: string) =>
  name
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(" ");

/** The `{{ … }}` placeholder pattern of `scripts/include.js`. */
const PLACEHOLDER = /\{\{\s*([\w-]+)\s*\}\}/g;
const TOKEN = /<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<\/?[a-z][\w-]*\b(?:[^>"']|"[^"]*"|'[^']*')*>|[^<]+|</gi;
const KIND: Record<string, string> = {
  h1: "heading",
  h2: "heading",
  h3: "heading",
  h4: "heading",
  h5: "heading",
  h6: "heading",
  p: "text",
  a: "link",
  button: "button",
  li: "item",
  span: "text",
  label: "label",
};

interface Built {
  liquid: string;
  settings: ShopifySetting[];
}

/**
 * Markup → Liquid: text nodes become settings, placeholders become settings (defaults from `defaults`), images go
 * through `image(src)`, the rest is Liquid-escaped. `defaults` is null for page markup, whose `{{` is literal text.
 */
export function toLiquid(html: string, defaults: Readonly<Record<string, string>> | null, image: (src: string) => string | null): Built {
  const placeholders = defaults !== null;
  const settings: ShopifySetting[] = [];
  const ids = new Set<string>();
  const counts = new Map<string, number>();
  const add = (base: string, label: string, def: string, fixed = false): string => {
    const stem = settingId(base);
    let n = counts.get(stem) ?? 0;
    let id = fixed ? stem : `${stem}_${++n}`;
    while (ids.has(id)) id = `${stem}_${++n}`;
    counts.set(stem, n);
    ids.add(id);
    settings.push(def ? { type: "text", id, label, default: def } : { type: "text", id, label });
    return id;
  };
  const byKey = new Map<string, string>();
  const placeholder = (key: string) => {
    let id = byKey.get(key);
    if (!id) {
      id = add(key, title(key), defaults?.[key] ?? "", true);
      byKey.set(key, id);
    }
    return `{{ section.settings.${id} | escape }}`;
  };
  // Literal text with its placeholders made settings; the literal parts Liquid-escaped.
  const fill = (s: string) => {
    let out = "";
    let last = 0;
    for (const m of placeholders ? s.matchAll(PLACEHOLDER) : []) {
      out += liquidEscape(s.slice(last, m.index));
      out += placeholder(m[1]!);
      last = m.index! + m[0].length;
    }
    return out + liquidEscape(s.slice(last));
  };

  const stack: string[] = [];
  let out = "";
  for (const m of html.matchAll(TOKEN)) {
    const tok = m[0];
    if (tok.startsWith("<!--")) continue;
    if (/^<(script|style)\b/i.test(tok)) {
      out += liquidEscape(tok);
      continue;
    }
    const tag = tok.match(/^<\/?([a-z][\w-]*)/i);
    if (tag) {
      const name = tag[1]!.toLowerCase();
      if (tok.startsWith("</")) {
        const at = stack.lastIndexOf(name);
        if (at >= 0) stack.length = at;
      } else if (!/\/>$/.test(tok) && !/^(img|br|hr|input|meta|link|source|wbr|area|col|embed)$/.test(name)) stack.push(name);
      let t = tok.replace(/(\s(?:src|srcset)\s*=\s*)(["'])([^"']*)\2/gi, (all, pre: string, q: string, v: string) => {
        if (placeholders && /\{\{/.test(v)) return all;
        const parts = v.split(",").map((part) =>
          part.replace(/^(\s*)(\S+)/, (pm, ws: string, url: string) => {
            const liquid = image(url);
            return liquid ? ws + `\uE000${liquid}\uE001` : pm;
          }),
        );
        return `${pre}${q}${parts.join(",")}${q}`;
      });
      // Keep the asset_url Liquid we just wrote; escape and fill the rest.
      t = t
        .split(/(\uE000[^\uE001]*\uE001)/)
        .map((piece) => (piece.startsWith("\uE000") ? piece.slice(1, -1) : fill(piece)))
        .join("");
      out += t;
      continue;
    }
    if (!tok.trim()) {
      out += tok;
      continue;
    }
    // A text node: whitespace around it stays; the text itself is a setting (or placeholders are).
    const lead = tok.match(/^\s*/)![0];
    const trail = tok.match(/\s*$/)![0];
    const text = tok.slice(lead.length, tok.length - trail.length);
    if (placeholders && /\{\{\s*[\w-]+\s*\}\}/.test(text)) {
      out += lead + fill(text) + trail;
      continue;
    }
    const parent = stack[stack.length - 1] ?? "";
    const kind = KIND[parent] ?? "text";
    const id = add(kind, "", decodeText(text).replace(/\s+/g, " "));
    settings[settings.length - 1]!.label = title(id);
    out += `${lead}{{ section.settings.${id} | escape }}${trail}`;
  }
  return { liquid: out, settings };
}

/** The top-level `<section>` elements of a page's body, in order. */
export function topSections(html: string): { attrs: Map<string, string>; html: string }[] {
  const out: { attrs: Map<string, string>; html: string }[] = [];
  const re = /<(\/?)section\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  let depth = 0;
  let start = -1;
  let attrs = new Map<string, string>();
  for (const m of html.matchAll(re)) {
    if (m[1]) {
      depth--;
      if (depth === 0 && start >= 0) {
        out.push({ attrs, html: html.slice(start, m.index! + m[0].length) });
        start = -1;
      }
    } else {
      if (depth === 0) {
        start = m.index!;
        attrs = parseAttributes(m[2]!);
      }
      depth++;
    }
  }
  return out;
}

const INCLUDE = /<html-include\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;

/** Per partial file: the `data-*` values of the first `<html-include>` that uses it, in page order. */
function firstUses(pages: readonly { file: string; html: string }[]): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  for (const page of pages) {
    for (const m of page.html.matchAll(INCLUDE)) {
      const attrs = parseAttributes(m[1]!);
      const file = resolveRef(page.file, attrs.get("src") ?? "");
      if (!file || out.has(file)) continue;
      const values: Record<string, string> = {};
      for (const [k, v] of attrs) if (k.startsWith("data-")) values[k.slice(5)] = v;
      out.set(file, values);
    }
  }
  return out;
}

/** The class rules that go with markup using `classes`; null when the rule can't go with any section. */
function ruleFits(rule: CssRule, classes: ReadonlySet<string>): boolean | null {
  if (rule.atRule) return null;
  const selectors = rule.selector.split(",").map((s) => s.trim());
  if (selectors.some((s) => /[#[]/.test(s))) return null;
  const sets = selectors.map((s) => [...s.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]!));
  if (sets.some((s) => s.length === 0)) return null;
  return sets.some((s) => s.every((c) => classes.has(c)));
}

function section(name: string, from: string, built: Built, css: string): ShopifySection {
  const schema: ShopifySchema = {
    name: title(name).slice(0, 25).trim(),
    settings: built.settings,
    presets: [{ name: title(name).slice(0, 25).trim() }],
  };
  const liquid = [
    `{%- comment -%} Generated by inspa from ${from}. {%- endcomment -%}`,
    "{%- render 'inspa-tokens' -%}",
    built.liquid.trim(),
    "",
    "{% stylesheet %}",
    css.trim(),
    "{% endstylesheet %}",
    "",
    "{% schema %}",
    JSON.stringify(schema, null, 2),
    "{% endschema %}",
    "",
  ].join("\n");
  return { name, from, liquid, schema };
}

/** The Shopify theme files for the HTML/CSS project in `dir` (see the file header). Pure: nothing is written. */
export function shopifySections(dir: string): ShopifyExport {
  const warnings: string[] = [];
  const site = collectSite(dir, { warnings });
  const root = path.resolve(dir);
  const sheets = site.filter((f) => /\.css$/i.test(f.path));
  const rules = sheets.flatMap((s) => splitCss(s.data.toString("utf8"), s.path));
  const tokenRules = rules.filter((r) => /^:root\b/.test(r.selector));
  const partials: Partial[] = readPartials(dir);
  const rawPages = site
    .filter((f) => /\.html?$/i.test(f.path))
    .map((f) => ({ file: f.path, html: readFileSync(path.join(root, ...f.path.split("/")), "utf8") }))
    .filter((p) => isPage(p.html));
  const uses = firstUses(rawPages);
  const shipped = new Map(site.map((f) => [f.path, f.data]));

  const assets = new Map<string, Buffer>();
  const assetName = new Map<string, string>();
  const imageFor = (from: string) => (src: string) => {
    const file = resolveRef(from, src);
    if (!file || !shipped.has(file) || /\.(html?|css|m?js)$/i.test(file)) return null;
    let name = assetName.get(file);
    if (!name) {
      name = path.posix.basename(file);
      if (assets.has(name)) name = file.replace(/\//g, "-");
      assets.set(name, shipped.get(file)!);
      assetName.set(file, name);
    }
    return `{{ ${JSON.stringify(name).replace(/^"|"$/g, "'")} | asset_url }}`;
  };

  const used = new Set<CssRule>(tokenRules);
  const cssFor = (classes: ReadonlySet<string>) => {
    const out: string[] = [];
    for (const r of rules) {
      if (ruleFits(r, classes)) {
        out.push(r.text);
        used.add(r);
      }
    }
    return out.join("\n\n");
  };

  const sections: ShopifySection[] = [];
  const names = new Set<string>();
  const unique = (base: string) => {
    let name = base;
    for (let n = 2; names.has(name); n++) name = `${base}-${n}`;
    names.add(name);
    return name;
  };
  for (const p of partials) {
    const name = unique(sectionName(p.file));
    const html = p.html.replace(/^\s*<!--\s*@component[\s\S]*?-->\s*/, "");
    const built = toLiquid(html, uses.get(p.file) ?? {}, imageFor(p.file));
    sections.push(section(name, p.file, built, cssFor(classesIn(html))));
  }
  for (const page of site.filter((f) => /\.html?$/i.test(f.path))) {
    const html = page.data.toString("utf8");
    const stem = settingId(page.path.replace(/\.html?$/i, "")).replace(/_/g, "-");
    for (const s of topSections(html)) {
      const cls = s.attrs.get("class")?.trim();
      const base = `${stem}-${(cls?.split(/\s+/)[0] ?? "section").toLowerCase().replace(/[^a-z0-9-]+/g, "-")}`;
      const name = unique(base);
      const built = toLiquid(s.html, null, imageFor(page.path));
      sections.push(section(name, page.path, built, cssFor(classesIn(s.html))));
    }
  }

  const tokens = tokenRules.map((r) => r.text).join("\n\n");
  const left = rules.filter((r) => !used.has(r));
  const files: SiteFile[] = [
    ...sections.map((s) => ({ path: `sections/${s.name}.liquid`, data: Buffer.from(s.liquid, "utf8") })),
    { path: "snippets/inspa-tokens.liquid", data: Buffer.from("{{ 'inspa-tokens.css' | asset_url | stylesheet_tag }}\n", "utf8") },
    { path: "assets/inspa-tokens.css", data: Buffer.from(`${tokens}\n`, "utf8") },
    ...[...assets].map(([name, data]) => ({ path: `assets/${name}`, data })),
    { path: "README.md", data: Buffer.from(readme(sections, left), "utf8") },
  ].sort((a, b) => (a.path < b.path ? -1 : 1));
  return { files, sections, left, warnings };
}

/** The Shopify sections of the project in `dir`, zipped. */
export function exportShopifyZip(dir: string): { zip: Buffer; files: SiteFile[]; warnings: string[] } {
  const out = shopifySections(dir);
  return { zip: writeZip(out.files), files: out.files, warnings: out.warnings };
}

function readme(sections: readonly ShopifySection[], left: readonly CssRule[]): string {
  return [
    "# Shopify sections",
    "",
    "Theme sections for an Online Store 2.0 theme, made from this site. Copy `sections/`, `snippets/` and `assets/`",
    "into the theme's folders of the same names (or upload them in Online Store > Themes > Edit code), then add a",
    "section from the theme editor's Add section list. Every heading, paragraph and label is a setting there.",
    "",
    "| Section | From | Settings |",
    "| --- | --- | --- |",
    ...sections.map((s) => `| \`sections/${s.name}.liquid\` | \`${s.from}\` | ${s.schema.settings.length} |`),
    "",
    "Links between pages (`pricing.html`) are kept as written; point them at the store's pages after you add a section.",
    "",
    "## Styles not carried by a section",
    "",
    "These rules style elements, ids or classes no section uses; the element rules would restyle the whole theme. Add",
    "the ones you want to the theme's own stylesheet:",
    "",
    ...(left.length ? left.map((r) => `- \`${r.file}\`: \`${r.selector.replace(/\s+/g, " ")}\``) : ["- none"]),
    "",
  ].join("\n");
}
