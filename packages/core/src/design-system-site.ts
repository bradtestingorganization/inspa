/**
 * The design-system site (#1509, DS-1; master doc › PF-Features › Tokens, Components): a static site generated from the
 * repo's own token model (#1505, `token-model.ts`), its component catalogue (#1607, `component-catalogue.ts`) and its
 * house rules (`rules.ts`):
 *
 *   index.html                 the overview: links to the token page and to one page per component
 *   tokens.html                swatches per mode, the type scale, spacing, radii and shadows
 *   components/<slug>.html     one per component: its variants (fixture props, and the still when there is one), its
 *                              props table and the screens that use it ("Used on")
 *   rules.html                 the house rules as do / don't
 *
 * Generation is pure ({@link renderDesignSystemSite} takes the data and returns the files); {@link readDesignSystemSite}
 * reads a project and {@link writeDesignSystemSite} writes the files to a folder. It never reads app data: variants carry
 * only the fixture props the catalogue already holds (component types, stories), so the site shows synthetic data only.
 * Every value is HTML-escaped. No network, no scripts in the generated pages.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type CatalogueComponent, componentCatalogue } from "./component-catalogue.js";
import { loadConfig } from "./context.js";
import { type HouseRules, readHouseRules } from "./rules.js";
import { type TokenModelEntry, readTokenModel } from "./token-model.js";

export type TokenGroup = "color" | "type" | "spacing" | "radius" | "shadow" | "other";

export const TOKEN_GROUPS: { id: TokenGroup; title: string }[] = [
  { id: "color", title: "Colour" },
  { id: "type", title: "Type scale" },
  { id: "spacing", title: "Spacing" },
  { id: "radius", title: "Radii" },
  { id: "shadow", title: "Shadows" },
  { id: "other", title: "Other tokens" },
];

export interface DesignSystemSiteInput {
  /** The project's name, shown as the site's title. */
  title: string;
  tokens: TokenModelEntry[];
  components: CatalogueComponent[];
  rules?: HouseRules;
}

export interface DesignSystemSiteFile {
  /** Site-relative, POSIX. */
  path: string;
  content: string;
}

export interface DesignRule {
  kind: "do" | "dont";
  text: string;
}

const COLOR_VALUE = /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color)\(.*\)|transparent|currentcolor)$/i;

/** Which section of the token page a token belongs on, from its name first and then its resolved base value. */
export function tokenGroup(token: Pick<TokenModelEntry, "name" | "resolved">): TokenGroup {
  const n = token.name.toLowerCase();
  const v = (token.resolved.base ?? Object.values(token.resolved)[0] ?? "").trim();
  if (/shadow|elevation/.test(n)) return "shadow";
  if (/radius|rounded|corner/.test(n)) return "radius";
  if (/color|colour|bg|background|foreground|fg|border-color|accent|brand/.test(n) || COLOR_VALUE.test(v)) return "color";
  if (/font|text|leading|line-height|tracking|letter|type/.test(n)) return "type";
  if (/space|spacing|gap|gutter|inset|padding|margin|size/.test(n)) return "spacing";
  return "other";
}

/**
 * The house rules as do / don't: each list item (or line) of the rules is one rule; a line that says never, don't,
 * avoid or no is a don't, everything else (an "Allow" exception included) is a do. Headings and blank lines are skipped.
 */
export function houseRulesAsDoDont(rules: Pick<HouseRules, "text"> | undefined): DesignRule[] {
  if (!rules) return [];
  const out: DesignRule[] = [];
  for (const raw of rules.text.split(/\r?\n/)) {
    const line = raw.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim();
    if (!line || /^#/.test(line)) continue;
    const dont = /^(never|don'?t|do not|avoid|no)\b/i.test(line) || /\b(never|must not|should not)\b/i.test(line);
    out.push({ kind: dont ? "dont" : "do", text: line });
  }
  return out;
}

/** A file-safe page name for a component: `Button`, or `src-ui-Button` when two share a name. */
export function componentSlug(c: Pick<CatalogueComponent, "name" | "file">, clash: boolean): string {
  const base = clash ? `${c.file.replace(/\.[^./]+$/, "")}-${c.name}` : c.name;
  return base.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "component";
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** A CSS value safe to put in a style attribute: no quotes, braces, semicolons or `url(`; else null. */
function safeCssValue(v: string): string | null {
  return /[;{}"'<>\\]|url\(|expression\(/i.test(v) ? null : v;
}

const STYLE = `
:root{color-scheme:light dark;--bg:Canvas;--fg:CanvasText;--muted:GrayText;--line:color-mix(in srgb,CanvasText 12%,Canvas);--card:color-mix(in srgb,CanvasText 3%,Canvas);--ok:seagreen;--no:crimson}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,sans-serif}
main{max-width:960px;margin:0 auto;padding:24px 16px 64px}a{color:inherit}nav{display:flex;gap:16px;flex-wrap:wrap;margin-bottom:24px;color:var(--muted)}
h1{font-size:28px;margin:0 0 8px}h2{font-size:20px;margin:32px 0 12px}h3{font-size:16px;margin:20px 0 8px}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}
code{font:13px ui-monospace,monospace}.muted{color:var(--muted)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:12px}
.card{border:1px solid var(--line);border-radius:8px;background:var(--card);padding:10px;overflow:hidden}
.sw{height:48px;border-radius:6px;border:1px solid var(--line);margin-bottom:6px}
.bar{height:12px;background:var(--fg);border-radius:2px}.box{width:64px;height:64px;border:1px solid var(--line);background:var(--card)}
.do{color:var(--ok)}.dont{color:var(--no)}img{max-width:100%;border-radius:6px;border:1px solid var(--line)}
`;

function page(title: string, siteTitle: string, depth: number, body: string): string {
  const up = depth ? "../".repeat(depth) : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} · ${escapeHtml(siteTitle)}</title><style>${STYLE}</style></head>
<body><main><nav><a href="${up}index.html">${escapeHtml(siteTitle)}</a><a href="${up}tokens.html">Tokens</a><a href="${up}index.html#components">Components</a><a href="${up}rules.html">Rules</a></nav>
${body}
<p class="muted">Generated by inspa from the repo's tokens, components and house rules. Fixture data only.</p></main></body></html>
`;
}

function tokenPreview(group: TokenGroup, value: string): string {
  const v = safeCssValue(value);
  if (!v) return "";
  switch (group) {
    case "color":
      return `<div class="sw" style="background:${escapeHtml(v)}"></div>`;
    case "type":
      return /^[\d.]+(px|rem|em)$/.test(v) ? `<div style="font-size:${escapeHtml(v)};line-height:1.2">Aa</div>` : "";
    case "spacing":
      return /^[\d.]+(px|rem|em)$/.test(v) ? `<div class="bar" style="width:${escapeHtml(v)}"></div>` : "";
    case "radius":
      return `<div class="box" style="border-radius:${escapeHtml(v)}"></div>`;
    case "shadow":
      return `<div class="box" style="box-shadow:${escapeHtml(v)}"></div>`;
    default:
      return "";
  }
}

function tokensPage(input: DesignSystemSiteInput): string {
  const modes = [...new Set(input.tokens.flatMap((t) => Object.keys(t.values)))];
  let body = `<h1>Tokens</h1><p class="muted">${input.tokens.length} tokens${modes.length > 1 ? ` in ${modes.length} modes: ${modes.map(escapeHtml).join(", ")}` : ""}.</p>`;
  for (const g of TOKEN_GROUPS) {
    const tokens = input.tokens.filter((t) => tokenGroup(t) === g.id);
    if (!tokens.length) continue;
    body += `<h2 id="${g.id}">${g.title}</h2>`;
    for (const mode of modes) {
      const inMode = tokens.filter((t) => t.resolved[mode] !== undefined);
      if (!inMode.length) continue;
      if (modes.length > 1) body += `<h3>${escapeHtml(mode)}</h3>`;
      body += `<div class="grid">`;
      for (const t of inMode) {
        const value = t.resolved[mode]!;
        const alias = t.aliases[mode]?.[0];
        body += `<div class="card" data-token="${escapeHtml(t.name)}" data-mode="${escapeHtml(mode)}">${tokenPreview(g.id, value)}<code>${escapeHtml(t.name)}</code><br><code class="muted">${escapeHtml(value)}</code>${alias ? `<br><span class="muted">→ <code>${escapeHtml(alias)}</code></span>` : ""}</div>`;
      }
      body += `</div>`;
    }
  }
  if (!input.tokens.length) body += `<p>No tokens found in this repo.</p>`;
  return page("Tokens", input.title, 0, body);
}

function componentPage(c: CatalogueComponent, siteTitle: string): string {
  let body = `<h1>${escapeHtml(c.name)}</h1><p class="muted"><code>${escapeHtml(c.file)}</code> · <code>${escapeHtml(c.exportName)}</code></p>`;
  body += `<h2>Variants</h2>`;
  if (c.variants.length) {
    body += `<div class="grid">`;
    for (const v of c.variants) {
      const props = Object.entries(v.props);
      body += `<div class="card" data-variant="${escapeHtml(v.label)}"><strong>${escapeHtml(v.label)}</strong>${props.length ? `<br><code class="muted">${props.map(([k, val]) => escapeHtml(`${k}=${JSON.stringify(val)}`)).join(" ")}</code>` : ""}</div>`;
    }
    body += `</div>`;
  } else body += `<p class="muted">No variants.</p>`;
  body += `<h2>Props</h2>`;
  body += c.props.length
    ? `<table><tr><th>Prop</th><th>Type</th><th>Required</th><th>Default</th></tr>${c.props
        .map(
          (p) =>
            `<tr><td><code>${escapeHtml(p.name)}</code></td><td><code>${escapeHtml(p.values?.length ? p.values.map((x) => JSON.stringify(x)).join(" | ") : p.type)}</code></td><td>${p.required ? "yes" : ""}</td><td>${p.default !== undefined ? `<code>${escapeHtml(p.default)}</code>` : ""}</td></tr>`,
        )
        .join("")}</table>`
    : `<p class="muted">No props.</p>`;
  body += `<h2 id="used-on">Used on</h2>`;
  body += c.usedOn.length
    ? `<ul>${c.usedOn.map((u) => `<li data-route="${escapeHtml(u.route)}"><code>${escapeHtml(u.route)}</code> <span class="muted">×${u.count}</span></li>`).join("")}</ul>`
    : `<p class="muted">Not used on any screen yet.</p>`;
  return page(c.name, siteTitle, 1, body);
}

function rulesPage(input: DesignSystemSiteInput): string {
  const rules = houseRulesAsDoDont(input.rules);
  let body = `<h1>House rules</h1>`;
  if (!rules.length) body += `<p class="muted">This repo has no house rules yet.</p>`;
  for (const kind of ["do", "dont"] as const) {
    const list = rules.filter((r) => r.kind === kind);
    if (!list.length) continue;
    body += `<h2 class="${kind}">${kind === "do" ? "Do" : "Don't"}</h2><ul>${list.map((r) => `<li class="${kind}">${escapeHtml(r.text)}</li>`).join("")}</ul>`;
  }
  return page("House rules", input.title, 0, body);
}

/** The site's files for `input` (see the module comment). Deterministic: the same input gives the same files. */
export function renderDesignSystemSite(input: DesignSystemSiteInput): DesignSystemSiteFile[] {
  const counts = new Map<string, number>();
  for (const c of input.components) counts.set(c.name, (counts.get(c.name) ?? 0) + 1);
  const slugs = input.components.map((c) => componentSlug(c, (counts.get(c.name) ?? 0) > 1));
  const files: DesignSystemSiteFile[] = [];
  let index = `<h1>${escapeHtml(input.title)} design system</h1>`;
  index += `<p><a href="tokens.html">${input.tokens.length} tokens</a> · ${input.components.length} components · <a href="rules.html">house rules</a></p>`;
  index += `<h2 id="components">Components</h2>`;
  index += input.components.length
    ? `<table><tr><th>Component</th><th>Variants</th><th>Used on</th></tr>${input.components
        .map(
          (c, i) =>
            `<tr><td><a href="components/${slugs[i]}.html">${escapeHtml(c.name)}</a></td><td>${c.variants.length}</td><td>${c.usedOn.map((u) => `<code>${escapeHtml(u.route)}</code>`).join(" ") || '<span class="muted">none</span>'}</td></tr>`,
        )
        .join("")}</table>`
    : `<p class="muted">No components found in this repo.</p>`;
  files.push({ path: "index.html", content: page("Overview", input.title, 0, index) });
  files.push({ path: "tokens.html", content: tokensPage(input) });
  files.push({ path: "rules.html", content: rulesPage(input) });
  input.components.forEach((c, i) => files.push({ path: `components/${slugs[i]}.html`, content: componentPage(c, input.title) }));
  return files;
}

/** Read the project at `root` into the site's input: its tokens, its component catalogue and its house rules. */
export function readDesignSystemSite(root: string, title: string = path.basename(path.resolve(root))): DesignSystemSiteInput {
  const config = loadConfig(root);
  const rules = readHouseRules(root);
  return { title, tokens: readTokenModel(root), components: componentCatalogue(root, config), ...(rules ? { rules } : {}) };
}

/** Generate the site for `root` and write it under `outDir`; returns the files written (site-relative). */
export function writeDesignSystemSite(root: string, outDir: string, title?: string): string[] {
  const files = renderDesignSystemSite(readDesignSystemSite(root, title));
  for (const f of files) {
    const target = path.join(outDir, f.path);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, f.content);
  }
  return files.map((f) => f.path);
}
