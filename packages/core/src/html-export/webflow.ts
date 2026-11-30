/**
 * Webflow-ready export (#566 part 4, was #304; P2-5 "clean exports to a zip, Shopify sections and Webflow", "Don't
 * half-build Webflow": no CMS, no interactions). Only writes files; nothing calls Webflow.
 *
 * **The rules followed, and where they come from (30 Nov 2026).** Webflow publishes no specification for importing a
 * whole HTML/CSS site (searched help.webflow.com and webflow.com on 30 Nov 2026: none found). What Webflow does
 * document is its Style panel ("Webflow Way › Design systems › Styles", webflow.com/webflow-way/design-systems/styles,
 * as indexed on 30 Nov 2026; the page itself would not load here): the Style panel styles **class** selectors (with
 * combo classes), **tag** selectors and **states** (`:hover`, `:focus`, ...); anything else (descendant chains, ids,
 * attributes, sibling combinators, advanced pseudo-selectors) only survives as custom code. The variable types used
 * in `variables.json` (colour, size, number, percentage, font family) are those of Webflow's Variables panel as it is
 * commonly described; not checked against a Webflow page on 30 Nov 2026. So this export:
 *
 * - writes **one stylesheet** for the site, `css/site.css`: every shipped stylesheet merged in the order the pages
 *   link them, and each page links only it;
 * - keeps **class selectors only**: a pure class selector (`.button`, `.a.b`, `.button:hover`) stays; an element
 *   selector or a descendant chain of tags and classes (`h1`, `body`, `.site-header nav a`) becomes one added class
 *   (`.wf-h1`, `.wf-body`, `.wf-site-header-nav-a`, states kept), and that class is put on every element of every page
 *   the old selector matched. A selector that can't be rewritten (`*`, an id, an attribute, `>`/`+`/`~`, `:not(...)`)
 *   stays as it is and is listed in `WEBFLOW.md` for custom code;
 * - turns `:root` tokens into **Webflow variables**: `variables.json` lists each (name, Webflow type, value), the
 *   `:root` block is dropped, and every `var(--x)` gets its literal value as a fallback (`var(--x, #0f6e66)`), so the
 *   CSS renders the same with or without the variables defined;
 * - puts **images** in `images/` (flat; a clash gets its folder in the name), links rewritten in pages and CSS;
 * - has the **partials inlined** (from {@link collectSite}: the include runtime is gone too);
 * - writes `WEBFLOW.md`: what was rewritten, what Webflow will not keep (scripts, inline `<style>`, the selectors
 *   above, tokens with no Webflow variable type), and the steps to bring it in.
 */
import path from "node:path";
import { collectSite, parseAttributes, resolveRef, type SiteFile } from "./site.js";
import { splitCss } from "./web-components.js";
import { writeZip } from "./zip.js";

export type WebflowVariableType = "color" | "size" | "number" | "percentage" | "font-family" | "other";

export interface WebflowVariable {
  /** The custom property without `--`, e.g. `color-accent`. */
  name: string;
  type: WebflowVariableType;
  /** Its value with every `var()` resolved to a literal. */
  value: string;
}

export interface WebflowExport {
  files: SiteFile[];
  variables: WebflowVariable[];
  /** Old selector → the class that replaced it (without the dot). */
  rewritten: Map<string, string>;
  /** Selectors left as they are: Webflow keeps them only as custom code. */
  kept: string[];
  warnings: string[];
}

export const WEBFLOW_CSS = "css/site.css";
const IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp|avif|ico)$/i;
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const TOKEN = /<!--[\s\S]*?-->|<(script|style|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>|<\/?[a-z][\w-]*\b(?:[^>"']|"[^"]*"|'[^']*')*>|[^<]+|</gi;

interface El {
  tag: string;
  classes: Set<string>;
  parent: El | null;
  /** Offsets of the start tag in the page. */
  start: number;
  end: number;
  add: Set<string>;
}

/** The elements of a page, each with its parent (a forgiving tag-stack walk, enough for authored HTML). */
export function elementsOf(html: string): El[] {
  const out: El[] = [];
  const stack: El[] = [];
  for (const m of html.matchAll(TOKEN)) {
    const tok = m[0];
    const at = m.index!;
    if (m[1]) {
      // <script>/<style>/<title>/<textarea>: one element, its content skipped.
      const open = tok.match(/^<([a-z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/i)!;
      out.push(element(open[1]!, open[2]!, stack.at(-1) ?? null, at, at + open[0].length));
      continue;
    }
    const tag = tok.match(/^<(\/?)([a-z][\w-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>$/i);
    if (!tag) continue;
    const name = tag[2]!.toLowerCase();
    if (tag[1]) {
      const i = stack.map((e) => e.tag).lastIndexOf(name);
      if (i >= 0) stack.length = i;
      continue;
    }
    const el = element(name, tag[3]!, stack.at(-1) ?? null, at, at + tok.length);
    out.push(el);
    if (!VOID.has(name) && !/\/\s*$/.test(tag[3]!)) stack.push(el);
  }
  return out;
}

function element(tag: string, attrs: string, parent: El | null, start: number, end: number): El {
  const cls = parseAttributes(attrs).get("class") ?? "";
  return { tag: tag.toLowerCase(), classes: new Set(cls.split(/\s+/).filter(Boolean)), parent, start, end, add: new Set() };
}

interface Compound {
  tag: string | null;
  classes: string[];
}

/** A rewritable selector: compounds joined by descendant spaces, states on the last; null when it isn't one. */
export function parseSelector(sel: string): { parts: Compound[]; state: string } | null {
  const s = sel.trim();
  if (!s || /[#[>+~*()]|\\/.test(s)) return null;
  const words = s.split(/\s+/);
  const last = words.at(-1)!;
  const cut = last.search(/:/);
  const state = cut < 0 ? "" : last.slice(cut);
  if (state && !/^(:{1,2}[a-z-]+)+$/i.test(state)) return null;
  words[words.length - 1] = cut < 0 ? last : last.slice(0, cut);
  const parts: Compound[] = [];
  for (const w of words) {
    const m = w.match(/^([a-z][\w-]*)?((?:\.-?[_a-z][\w-]*)*)$/i);
    if (!m || (!m[1] && !m[2])) return null;
    parts.push({ tag: m[1]?.toLowerCase() ?? null, classes: m[2] ? m[2].slice(1).split(".") : [] });
  }
  return { parts, state };
}

/** True for a selector Webflow's Style panel takes as it is: one compound of classes, with states. */
export function isClassSelector(sel: string): boolean {
  const p = parseSelector(sel);
  return !!p && p.parts.length === 1 && p.parts[0]!.tag === null && p.parts[0]!.classes.length > 0;
}

/** The class that replaces a rewritable selector: `.site-header nav a` → `wf-site-header-nav-a`. */
export function rewrittenClass(parts: readonly Compound[]): string {
  const words = parts.map((p) => [p.tag, ...p.classes].filter(Boolean).join("-"));
  return `wf-${words.join("-")}`.toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
}

const matchesCompound = (el: El, c: Compound) => (c.tag === null || el.tag === c.tag) && c.classes.every((k) => el.classes.has(k));

/** True when `el` matches the descendant chain `parts` (right to left, greedy: exact for descendant combinators). */
export function matches(el: El, parts: readonly Compound[]): boolean {
  if (!matchesCompound(el, parts.at(-1)!)) return false;
  let i = parts.length - 2;
  for (let a = el.parent; a && i >= 0; a = a.parent) if (matchesCompound(a, parts[i]!)) i--;
  return i < 0;
}

/** `:root` custom properties of a block's declarations, and whatever else it holds. */
function declarations(body: string): { name: string; value: string }[] {
  return body
    .split(";")
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => {
      const i = d.indexOf(":");
      return { name: d.slice(0, i).trim(), value: d.slice(i + 1).trim() };
    });
}

/** The Webflow variable type a token value fits, `other` when Webflow has none for it (a shadow, a gradient). */
export function variableType(name: string, value: string): WebflowVariableType {
  const v = value.trim();
  if (/^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color)\(.*\)|transparent|currentcolor)$/i.test(v)) return "color";
  if (/^-?[\d.]+(px|rem|em|vh|vw|vmin|vmax|ch|ex)$/i.test(v)) return "size";
  if (/^-?[\d.]+%$/.test(v)) return "percentage";
  if (/^-?[\d.]+$/.test(v)) return "number";
  if (/font/i.test(name) || /,/.test(v) || /^["']/.test(v)) return /\(/.test(v) ? "other" : "font-family";
  return "other";
}

const VAR = /var\(\s*(--[\w-]+)\s*\)/g;

/** `value` with every `var(--x)` (no fallback) given the token's literal value as its fallback. */
export function withFallbacks(css: string, tokens: ReadonlyMap<string, string>): string {
  return css.replace(VAR, (all, name: string) => (tokens.has(name) ? `var(${name}, ${tokens.get(name)})` : all));
}

function resolveTokens(raw: ReadonlyMap<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  const resolve = (name: string, depth: number): string => {
    const v = raw.get(name)!;
    if (depth > 16) return v;
    return v.replace(/var\(\s*(--[\w-]+)\s*(?:,([^()]*))?\)/g, (all, n: string, fb?: string) =>
      raw.has(n) ? resolve(n, depth + 1) : fb !== undefined ? fb.trim() : all,
    );
  };
  for (const name of raw.keys()) out.set(name, resolve(name, 0));
  return out;
}

const relFrom = (from: string, to: string) => path.posix.relative(path.posix.dirname(from), to) || path.posix.basename(to);

/** Every element-and-descendant selector of a site rewritten to classes, tokens to variables, one stylesheet. */
export function webflowSite(dir: string): WebflowExport {
  const warnings: string[] = [];
  const site = collectSite(dir, { warnings });
  const pages = site.filter((f) => /\.html?$/i.test(f.path));
  const sheets = new Map(site.filter((f) => /\.css$/i.test(f.path)).map((f) => [f.path, f.data.toString("utf8")]));

  // Images go flat into images/.
  const imageMap = new Map<string, string>();
  const taken = new Set<string>();
  for (const f of site.filter((x) => IMAGE_EXT.test(x.path))) {
    let name = path.posix.basename(f.path);
    if (taken.has(name)) name = f.path.replace(/\//g, "-");
    taken.add(name);
    imageMap.set(f.path, `images/${name}`);
  }
  const target = (p: string) => imageMap.get(p) ?? p;

  // One stylesheet, in link order.
  const order: string[] = [];
  const LINK = /<link\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  const linkedSheet = (page: string, attrs: string): string | null => {
    const a = parseAttributes(attrs);
    if (!/\bstylesheet\b/i.test(a.get("rel") ?? "")) return null;
    const ref = resolveRef(page, a.get("href") ?? "");
    return ref !== null && sheets.has(ref) ? ref : null;
  };
  for (const p of pages) {
    for (const m of p.data.toString("utf8").matchAll(LINK)) {
      const s = linkedSheet(p.path, m[1]!);
      if (s && !order.includes(s)) order.push(s);
    }
  }
  for (const s of [...sheets.keys()].sort()) if (!order.includes(s)) order.push(s);

  // Tokens: every custom property of a top-level `:root` block.
  const rawTokens = new Map<string, string>();
  const kept: string[] = [];
  const rules: { file: string; text: string; selector: string; atRule: boolean }[] = [];
  for (const file of order) {
    for (const r of splitCss(sheets.get(file)!, file)) {
      const css = r.text.replace(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi, (all, q: string, ref: string) => {
        const to = resolveRef(file, ref);
        return to === null ? all : `url(${q}${relFrom(WEBFLOW_CSS, target(to))}${q})`;
      });
      if (r.atRule && /^@import\b/i.test(r.selector)) {
        const ref = r.selector.match(/@import\s+(?:url\()?\s*["']?([^"')\s;]+)/i)?.[1] ?? "";
        const to = resolveRef(file, ref);
        if (to !== null && sheets.has(to)) continue; // merged anyway
        kept.push(r.selector);
      }
      if (!r.atRule && r.selector.trim() === ":root") {
        const body = css.slice(css.indexOf("{") + 1, css.lastIndexOf("}"));
        const rest: string[] = [];
        for (const d of declarations(body)) {
          if (d.name.startsWith("--")) rawTokens.set(d.name, d.value);
          else rest.push(`${d.name}: ${d.value};`);
        }
        if (rest.length) {
          rules.push({ file, selector: ":root", atRule: false, text: `:root {\n  ${rest.join("\n  ")}\n}` });
          kept.push(":root");
        }
        continue;
      }
      rules.push({ file, selector: r.selector, atRule: r.atRule, text: css });
    }
  }
  const tokens = resolveTokens(rawTokens);

  // Selectors: class ones stay, element and descendant ones become a class put on what they match.
  const els = new Map(pages.map((p) => [p.path, elementsOf(p.data.toString("utf8"))]));
  const rewritten = new Map<string, string>();
  const rewriteList = (list: string): string =>
    list
      .split(",")
      .map((raw) => {
        const sel = raw.trim();
        if (isClassSelector(sel)) return sel;
        const parsed = parseSelector(sel);
        if (!parsed) {
          if (!kept.includes(sel)) kept.push(sel);
          return sel;
        }
        const cls = rewrittenClass(parsed.parts);
        rewritten.set(sel.slice(0, sel.length - parsed.state.length).trim(), cls);
        for (const pageEls of els.values()) for (const el of pageEls) if (matches(el, parsed.parts)) el.add.add(cls);
        return `.${cls}${parsed.state}`;
      })
      .join(",\n");
  const rewriteRule = (text: string): string => {
    const open = text.indexOf("{");
    const head = text.slice(0, open).trim();
    const body = text.slice(open + 1, text.lastIndexOf("}"));
    if (head.startsWith("@")) {
      if (!/^@(media|supports|container|layer)\b/i.test(head)) return text; // @font-face, @keyframes: as they are
      const inner = splitCss(body, "").map((r) => (r.atRule ? r.text : rewriteRule(r.text)));
      return `${head} {\n${inner.join("\n\n")}\n}`;
    }
    return `${rewriteList(head)} {${body}}`;
  };
  const cssOut = rules.map((r) => (r.atRule && !r.text.includes("{") ? r.text : rewriteRule(r.text))).join("\n\n");
  const header = `/* One stylesheet for the whole site (Webflow-ready export by inspa). Tokens: variables.json; see WEBFLOW.md. */\n\n`;
  const siteCss = header + withFallbacks(cssOut, tokens) + "\n";

  // Pages: the added classes, one stylesheet link, images moved, var() fallbacks in inline styles.
  const scripts: string[] = [];
  const inlineStyles: string[] = [];
  const outPages: SiteFile[] = pages.map((p) => {
    let html = p.data.toString("utf8");
    const list = [...els.get(p.path)!].filter((e) => e.add.size).sort((a, b) => b.start - a.start);
    for (const el of list) {
      const tag = html.slice(el.start, el.end);
      const add = [...el.add].filter((c) => !el.classes.has(c)).join(" ");
      const cls = /(\sclass\s*=\s*)("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;
      const next = cls.test(tag)
        ? tag.replace(cls, (_a, lead: string, _v, d?: string, s?: string, u?: string) => `${lead}"${[d ?? s ?? u ?? "", add].filter(Boolean).join(" ")}"`)
        : tag.replace(/^<[a-z][\w-]*/i, (n) => `${n} class="${add}"`);
      html = html.slice(0, el.start) + next + html.slice(el.end);
    }
    let linked = false;
    html = html.replace(/[ \t]*<link\b((?:[^>"']|"[^"]*"|'[^']*')*)>\n?/gi, (all, attrs: string) => {
      if (!linkedSheet(p.path, attrs)) return all;
      if (linked) return "";
      linked = true;
      const indent = all.match(/^[ \t]*/)![0];
      return `${indent}<link rel="stylesheet" href="${relFrom(p.path, WEBFLOW_CSS)}" />\n`;
    });
    html = html.replace(/(\s(?:src|href|poster)\s*=\s*)(["'])([^"']*)\2/gi, (all, lead: string, q: string, ref: string) => {
      const to = resolveRef(p.path, ref);
      return to !== null && imageMap.has(to) ? `${lead}${q}${relFrom(p.path, imageMap.get(to)!)}${q}` : all;
    });
    html = html.replace(/(\ssrcset\s*=\s*)(["'])([^"']*)\2/gi, (_all, lead: string, q: string, set: string) => {
      const next = set.replace(/(^|,)(\s*)(\S+)/g, (a, c: string, sp: string, ref: string) => {
        const to = resolveRef(p.path, ref);
        return to !== null && imageMap.has(to) ? `${c}${sp}${relFrom(p.path, imageMap.get(to)!)}` : a;
      });
      return `${lead}${q}${next}${q}`;
    });
    html = withFallbacks(html, tokens);
    for (const m of html.matchAll(/<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
      scripts.push(`${p.path}: ${parseAttributes(m[1]!).get("src") ?? "inline script"}`);
    }
    if (/<style\b/i.test(html)) inlineStyles.push(p.path);
    return { path: p.path, data: Buffer.from(html, "utf8") };
  });

  const variables: WebflowVariable[] = [...tokens].map(([name, value]) => ({
    name: name.slice(2),
    type: variableType(name, value),
    value,
  }));
  const rest = site
    .filter((f) => !/\.html?$/i.test(f.path) && !sheets.has(f.path))
    .map((f) => (imageMap.has(f.path) ? { path: imageMap.get(f.path)!, data: f.data } : f));
  const files: SiteFile[] = [
    ...outPages,
    ...rest,
    { path: WEBFLOW_CSS, data: Buffer.from(siteCss, "utf8") },
    { path: "variables.json", data: Buffer.from(JSON.stringify({ variables }, null, 2) + "\n", "utf8") },
    { path: "WEBFLOW.md", data: Buffer.from(webflowReadme({ rewritten, kept, variables, scripts, inlineStyles, sheets: order }), "utf8") },
  ].sort((a, b) => (a.path < b.path ? -1 : 1));
  return { files, variables, rewritten, kept, warnings };
}

function webflowReadme(o: {
  rewritten: ReadonlyMap<string, string>;
  kept: readonly string[];
  variables: readonly WebflowVariable[];
  scripts: readonly string[];
  inlineStyles: readonly string[];
  sheets: readonly string[];
}): string {
  const lines = [
    "# Webflow-ready export",
    "",
    "Made by inspa for bringing this site into Webflow. It follows what Webflow's Style panel works with (class",
    "selectors with combo classes and states, and Variables), as Webflow documented it on 30 Nov 2026. Webflow has no",
    "documented import for a whole HTML/CSS site, so nothing here was sent to Webflow: these are the files to build from.",
    "",
    "## What changed from the project",
    "",
    `- One stylesheet, \`${WEBFLOW_CSS}\`, merged from ${o.sheets.map((s) => `\`${s}\``).join(", ") || "nothing"} in that order.`,
    "- Shared sections (partials) are written into each page; the include script is gone.",
    "- Images are in `images/`.",
    "- Design tokens are in `variables.json`; every `var(--name)` in the CSS also carries its value, so the site looks",
    "  the same before the variables exist.",
    "",
  ];
  if (o.rewritten.size) {
    lines.push("## Selectors rewritten to classes", "", "Each class below is on every element the old selector matched.", "");
    lines.push("| Was | Now |", "| --- | --- |");
    for (const [from, to] of o.rewritten) lines.push(`| \`${from}\` | \`.${to}\` |`);
    lines.push("");
  }
  const other = o.variables.filter((v) => v.type === "other");
  lines.push("## What Webflow will not keep", "");
  if (o.kept.length) {
    lines.push("Selectors left as they are (put them in Site settings › Custom code, inside a `<style>` tag):", "");
    for (const k of o.kept) lines.push(`- \`${k}\``);
    lines.push("");
  }
  if (other.length) {
    lines.push("Tokens with no Webflow variable type (their values stay written into the CSS):", "");
    for (const v of other) lines.push(`- \`--${v.name}\`: \`${v.value}\``);
    lines.push("");
  }
  if (o.scripts.length) {
    lines.push("Scripts (Webflow drops them from pasted markup; add them as custom code):", "");
    for (const s of o.scripts) lines.push(`- ${s}`);
    lines.push("");
  }
  if (o.inlineStyles.length) {
    lines.push(`Inline \`<style>\` blocks in: ${o.inlineStyles.join(", ")}.`, "");
  }
  if (!o.kept.length && !other.length && !o.scripts.length && !o.inlineStyles.length) lines.push("Nothing: every rule is a class.", "");
  lines.push(
    "## Bringing it into Webflow",
    "",
    "1. In the Variables panel, make each variable in `variables.json` (same name and value; its `type` is the",
    "   Webflow variable type).",
    "2. Build each page from its HTML with the same class names: every selector in the stylesheet is one Webflow class",
    "   (combo classes where an element has several), with its styles in `css/site.css`.",
    "3. Add what is listed under \"What Webflow will not keep\" as custom code.",
    "4. Upload the files in `images/` to the Assets panel.",
    "",
    "No CMS collections and no interactions are made: inspa isn't a site builder.",
    "",
  );
  return lines.join("\n");
}

/** {@link webflowSite} zipped. */
export function exportWebflowZip(dir: string): { zip: Buffer; files: SiteFile[]; warnings: string[] } {
  const { files, warnings } = webflowSite(dir);
  return { zip: writeZip(files), files, warnings };
}
