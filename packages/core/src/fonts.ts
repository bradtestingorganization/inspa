/**
 * Font library (#341): the Inspector's "Add font…" adds a typeface to the design
 * system, as a new `--font-<name>` token in the project's CSS tokens file.
 *
 * - **Google Fonts:** `searchFonts` matches a bundled list of popular families (no
 *   network or API key needed to search), and `addFont` writes an `@import` of the
 *   Google Fonts stylesheet at the top of the tokens file plus the token.
 * - **Local file:** a dropped `.woff2` / `.woff` / `.ttf` / `.otf` is written into a
 *   `fonts/` folder next to the tokens file (never overwriting), with an `@font-face`
 *   rule and the token.
 *
 * This changes the shared tokens, so callers record it as a `tokens` session step
 * (labelled "Design system" in History and in the handoff).
 */
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { isBase64 } from "@inspa/protocol";
import { writeFileAtomic } from "./atomic-write.js";
import { discoverTokens, loadConfig } from "./context.js";
import { assertInDesignerScope } from "./designer-scope.js";

export class FontError extends Error {}

export type FontCategory = "sans-serif" | "serif" | "display" | "handwriting" | "monospace";

export interface LibraryFont {
  family: string;
  category: FontCategory;
}

/** Popular Google Fonts families, searchable offline. Any other family name can still be added by name. */
export const GOOGLE_FONTS: readonly LibraryFont[] = [
  ["Inter", "sans-serif"],
  ["Roboto", "sans-serif"],
  ["Open Sans", "sans-serif"],
  ["Lato", "sans-serif"],
  ["Montserrat", "sans-serif"],
  ["Poppins", "sans-serif"],
  ["Source Sans 3", "sans-serif"],
  ["Noto Sans", "sans-serif"],
  ["Raleway", "sans-serif"],
  ["Nunito", "sans-serif"],
  ["Nunito Sans", "sans-serif"],
  ["Work Sans", "sans-serif"],
  ["DM Sans", "sans-serif"],
  ["Manrope", "sans-serif"],
  ["IBM Plex Sans", "sans-serif"],
  ["Plus Jakarta Sans", "sans-serif"],
  ["Figtree", "sans-serif"],
  ["Outfit", "sans-serif"],
  ["Rubik", "sans-serif"],
  ["Karla", "sans-serif"],
  ["Mulish", "sans-serif"],
  ["Barlow", "sans-serif"],
  ["Archivo", "sans-serif"],
  ["Public Sans", "sans-serif"],
  ["Space Grotesk", "sans-serif"],
  ["Geist", "sans-serif"],
  ["Lexend", "sans-serif"],
  ["Sora", "sans-serif"],
  ["Urbanist", "sans-serif"],
  ["Onest", "sans-serif"],
  ["Merriweather", "serif"],
  ["Playfair Display", "serif"],
  ["Lora", "serif"],
  ["PT Serif", "serif"],
  ["Noto Serif", "serif"],
  ["Source Serif 4", "serif"],
  ["Libre Baskerville", "serif"],
  ["EB Garamond", "serif"],
  ["Crimson Pro", "serif"],
  ["DM Serif Display", "serif"],
  ["Fraunces", "serif"],
  ["IBM Plex Serif", "serif"],
  ["Bitter", "serif"],
  ["Roboto Slab", "serif"],
  ["Oswald", "display"],
  ["Bebas Neue", "display"],
  ["Anton", "display"],
  ["Abril Fatface", "display"],
  ["Righteous", "display"],
  ["Caveat", "handwriting"],
  ["Dancing Script", "handwriting"],
  ["Pacifico", "handwriting"],
  ["JetBrains Mono", "monospace"],
  ["Fira Code", "monospace"],
  ["Roboto Mono", "monospace"],
  ["Source Code Pro", "monospace"],
  ["IBM Plex Mono", "monospace"],
  ["Space Mono", "monospace"],
  ["Geist Mono", "monospace"],
  ["DM Mono", "monospace"],
].map(([family, category]) => ({ family: family!, category: category as FontCategory }));

/** Library fonts whose family contains every word of `query` (case-insensitive), best match first. */
export function searchFonts(query: string, limit = 12): LibraryFont[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return GOOGLE_FONTS.slice(0, limit);
  const hits = GOOGLE_FONTS.filter((f) => words.every((w) => f.family.toLowerCase().includes(w)));
  const q = words.join(" ");
  const rank = (f: LibraryFont) => (f.family.toLowerCase() === q ? 0 : f.family.toLowerCase().startsWith(q) ? 1 : 2);
  return hits.sort((a, b) => rank(a) - rank(b)).slice(0, limit);
}

/** A family name we accept: letters, digits, spaces and a few punctuation marks, 1–60 characters. */
export function validFamily(family: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9 ._'-]{0,59}$/.test(family.trim());
}

/** `Playfair Display` → `playfair-display`. */
export function fontSlug(family: string): string {
  return family
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** `Playfair Display` → `--font-playfair-display`. */
export function fontTokenName(family: string): string {
  return `--font-${fontSlug(family)}`;
}

/** The fallback stack for a category: `"Inter", ui-sans-serif, system-ui, sans-serif`. */
export function fontStack(family: string, category: FontCategory = "sans-serif"): string {
  const tail: Record<FontCategory, string> = {
    "sans-serif": "ui-sans-serif, system-ui, sans-serif",
    serif: "ui-serif, Georgia, serif",
    display: "ui-sans-serif, system-ui, sans-serif",
    handwriting: "cursive",
    monospace: "ui-monospace, SFMono-Regular, Menlo, monospace",
  };
  return `"${family.trim()}", ${tail[category]}`;
}

/** The Google Fonts stylesheet URL for a family (regular to bold). */
export function googleFontsUrl(family: string, weights: readonly number[] = [400, 500, 600, 700]): string {
  return `https://fonts.googleapis.com/css2?family=${family.trim().replace(/ /g, "+")}:wght@${[...weights].sort((a, b) => a - b).join(";")}&display=swap`;
}

/** Font files that can be added, by media type. */
export const FONT_TYPES = {
  "font/woff2": "woff2",
  "font/woff": "woff",
  "font/ttf": "truetype",
  "font/otf": "opentype",
} as const;
export type FontMediaType = keyof typeof FONT_TYPES;
const FONT_EXT: Record<FontMediaType, string> = { "font/woff2": "woff2", "font/woff": "woff", "font/ttf": "ttf", "font/otf": "otf" };
/** Largest font file that can be added, decoded. */
export const MAX_FONT_BYTES = 5 * 1024 * 1024;

export type AddFontRequest =
  | { source: "google"; family: string; category?: FontCategory }
  | { source: "local"; family: string; category?: FontCategory; mediaType: FontMediaType; data: string };

/** Validate an `AddFontRequest` from JSON. Throws FontError with a message the designer can act on. */
export function parseAddFont(raw: unknown): AddFontRequest {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const family = typeof r.family === "string" ? r.family.trim() : "";
  if (!validFamily(family)) throw new FontError("Give the font a name (letters, digits and spaces, up to 60 characters)");
  const categories: FontCategory[] = ["sans-serif", "serif", "display", "handwriting", "monospace"];
  const known = GOOGLE_FONTS.find((f) => f.family.toLowerCase() === family.toLowerCase());
  const category = categories.includes(r.category as FontCategory) ? (r.category as FontCategory) : known?.category;
  const base = { family: known?.family ?? family, ...(category ? { category } : {}) };
  if (r.source === "google") return { source: "google", ...base };
  if (r.source !== "local") throw new FontError('source must be "google" or "local"');
  if (typeof r.mediaType !== "string" || !Object.hasOwn(FONT_TYPES, r.mediaType)) {
    throw new FontError("The font file must be a .woff2, .woff, .ttf or .otf");
  }
  if (typeof r.data !== "string" || !r.data) throw new FontError("data must be base64");
  // Size first, then the alphabet without a regexp: `data` runs to megabytes (#1278).
  const bytes = Math.floor((r.data.length * 3) / 4);
  if (bytes > MAX_FONT_BYTES) throw new FontError("The font file is too large (at most 5 MB)");
  if (!isBase64(r.data)) throw new FontError("data must be base64");
  return { source: "local", ...base, mediaType: r.mediaType as FontMediaType, data: r.data };
}

/**
 * Where a rule goes among the first lines: after a leading `@charset`, comments and existing `@import`s. With `remote`,
 * before the first import of a file: a bundler puts that file's rules in its place (`@import "tailwindcss"`), and a
 * browser drops an `@import` of an address that comes after a rule.
 */
function importInsertAt(css: string, remote = false): number {
  // A `;` inside a quoted string (e.g. Google Fonts' `wght@400;500`) does not end the rule.
  const body = String.raw`(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^;"'])*;`;
  const re = new RegExp(String.raw`\s*(?:\/\*[\s\S]*?\*\/|@charset\s+${body}|@import\s+${body})`, "y");
  let at = 0;
  for (let m = re.exec(css); m; m = re.exec(css)) {
    if (remote && /^\s*@import/.test(m[0]) && !/^\s*@import\s+(?:url\(\s*)?["']?(?:https?:)?\/\//.test(m[0])) break;
    at = re.lastIndex;
  }
  return at;
}

export interface FontCssInput {
  family: string;
  token: string;
  value: string;
  /** Google Fonts: the stylesheet to `@import`. */
  importUrl?: string;
  /** Local file: the `@font-face` src (relative to the tokens file) and its format. */
  face?: { url: string; format: string };
}

/**
 * The tokens CSS with a font added: the `@import` (or `@font-face`) near the top and
 * the token at the end of the first `@theme { … }` block (Tailwind 4, which makes its `font-*` class from it), else of
 * the first `:root { … }` block (a new `:root` block when there is none).
 * Throws FontError when the token already exists.
 */
export function addFontToCss(css: string, font: FontCssInput): string {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  if (new RegExp(`${font.token.replace(/[-]/g, "\\-")}\\s*:`).test(stripped)) {
    throw new FontError(`The design system already has ${font.token}`);
  }
  let out = css;
  const at = importInsertAt(out, !!font.importUrl);
  const head = font.importUrl
    ? `@import url("${font.importUrl}");\n`
    : font.face
      ? `@font-face {\n  font-family: "${font.family}";\n  src: url("${font.face.url}") format("${font.face.format}");\n  font-display: swap;\n}\n`
      : "";
  if (head) {
    const before = out.slice(0, at).trimEnd();
    out = `${before}${before ? "\n" : ""}${head}\n${out.slice(at).replace(/^\s+/, "")}`;
  }
  const decl = `  ${font.token}: ${font.value};`;
  // A `@theme` in a comment is not one: comments are blanked, so places stay the same.
  const code = out.replace(/\/\*[\s\S]*?\*\//g, (c) => " ".repeat(c.length));
  const root = /@theme\b[^{;]*\{/.exec(code) ?? /:root\s*\{/.exec(code);
  if (!root) return `${out.replace(/\s*$/, "\n")}\n:root {\n${decl}\n}\n`;
  // End of that block: the matching closing brace.
  let depth = 0;
  for (let i = root.index + root[0].length - 1; i < out.length; i++) {
    if (code[i] === "{") depth++;
    else if (code[i] === "}" && --depth === 0) {
      const before = out.slice(0, i).replace(/\s*$/, "");
      return `${before}\n\n  /* Added with Inspa */\n${decl}\n${out.slice(i)}`;
    }
  }
  throw new FontError("Couldn't find the end of the :root block in the tokens file");
}

export interface AddFontResult {
  family: string;
  token: string;
  value: string;
  /** Root-relative tokens file that got the token. */
  tokensFile: string;
  /** Every root-relative file written (the tokens file, plus the font file for a local font); none when the project had the font. */
  files: string[];
}

/** Where an app names the stylesheet every page loads. */
const ENTRIES = [
  ...["main", "index"].flatMap((n) => ["tsx", "jsx", "ts", "js"].map((e) => `src/${n}.${e}`)),
  ...["app/layout", "src/app/layout", "pages/_app", "src/pages/_app", "app/root", "src/app/root", "src/root", "src/routes/__root"].flatMap((n) =>
    ["tsx", "jsx", "js"].map((e) => `${n}.${e}`),
  ),
  "index.html",
];

/** The first stylesheet of its own that an entry file of the app loads, root-relative. */
function globalStylesheet(root: string): string | undefined {
  for (const entry of ENTRIES) {
    let code: string;
    try {
      code = readFileSync(path.join(root, entry), "utf8");
    } catch {
      continue;
    }
    for (const [, spec] of code.matchAll(/["']([^"'\s]+\.css)(?:\?[^"']*)?["']/g)) {
      if (/^(?:https?:)?\/\//.test(spec!) || /\.module\.css$/.test(spec!)) continue;
      const alias = /^[@~]\/(.+)$/.exec(spec!)?.[1];
      const near = entry === "index.html" ? [spec!.replace(/^\//, "")] : /^\.\.?\//.test(spec!) ? [path.posix.join(path.posix.dirname(entry), spec!)] : [];
      const found = [...near, ...(alias ? [`src/${alias}`, `app/${alias}`, alias] : [])].find((f) => !f.startsWith("../") && existsSync(path.join(root, f)));
      if (found) return path.posix.normalize(found);
    }
  }
  return undefined;
}

/** The project's CSS file to add fonts to, root-relative: the first discovered tokens file, else the stylesheet every page loads. */
export function fontTokensFile(root: string): string {
  let files: string[];
  try {
    files = discoverTokens(root, loadConfig(root)).files;
  } catch (err) {
    throw new FontError((err as Error).message);
  }
  const css = files.find((f) => f.endsWith(".css")) ?? globalStylesheet(root);
  if (!css) throw new FontError("Inspa didn't find the stylesheet every page of this app loads, so it can't add a font here. Ask for it in the chat instead.");
  return css;
}

/** Add a font to the project's design system (see the module comment). */
export async function addFont(root: string, req: AddFontRequest): Promise<AddFontResult> {
  const tokensFile = fontTokensFile(root);
  const abs = path.join(root, tokensFile);
  const token = fontTokenName(req.family);
  const value = fontStack(req.family, req.category);
  const css = await readFile(abs, "utf8");
  // A Google font is the same font each time. A file could be another one of that name, so it is refused below.
  if (req.source === "google" && css.includes(googleFontsUrl(req.family)) && new RegExp(`${token}\\s*:`).test(css))
    return { family: req.family, token, value, tokensFile, files: [] };
  const files = [tokensFile];
  let next: string;
  if (req.source === "google") {
    next = addFontToCss(css, { family: req.family, token, value, importUrl: googleFontsUrl(req.family) });
  } else {
    const dir = path.join(path.dirname(abs), "fonts");
    const name = `${fontSlug(req.family)}.${FONT_EXT[req.mediaType]}`;
    const fontAbs = path.join(dir, name);
    if (existsSync(fontAbs)) throw new FontError(`${path.posix.join(path.posix.dirname(tokensFile), "fonts", name)} already exists`);
    next = addFontToCss(css, { family: req.family, token, value, face: { url: `./fonts/${name}`, format: FONT_TYPES[req.mediaType] } });
    assertInDesignerScope(root, [abs, fontAbs]);
    await mkdir(dir, { recursive: true });
    await writeFileAtomic(fontAbs, Buffer.from(req.data, "base64"));
    files.push(path.relative(root, fontAbs).split(path.sep).join("/"));
  }
  assertInDesignerScope(root, [abs]);
  await writeFileAtomic(abs, next, "utf8");
  return { family: req.family, token, value, tokensFile, files };
}

/** History / handoff line for the step: `Design system: added font "Inter" as --font-inter`. */
export function fontStepPrompt(r: Pick<AddFontResult, "family" | "token">): string {
  return `Design system: added font "${r.family}" as ${r.token}`;
}
