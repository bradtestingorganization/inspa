/**
 * Shared sections of an HTML/CSS project (#1413, C07, P2-5): the partials in `components/` that pages pull in with
 * `<html-include>`, each with the pages that include it and how many times. The canvas lists them under Screens ›
 * Shared sections ("site-header · 2 pages", "feature-card · 5 uses") and scopes a selection inside one to "all
 * pages".
 *
 * Reuses the html-export partial reader ({@link readPartials}) and include parsing (`parseAttributes`,
 * `resolveRef`); no second parser. A partial included from another partial counts once per use of its includer,
 * so a footer that holds a button gives the button a use on every page with the footer. Pure apart from reading
 * the project folder.
 */
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { isPage, NEVER_SHIPPED, parseAttributes, resolveRef } from "./site.js";
import { readPartials, webComponentTag, type Partial } from "./web-components.js";

export interface SharedSection {
  /** The partial's file name without `.html`: `site-header`. What the canvas shows (`<site-header>`). */
  name: string;
  /** Its web component tag on export (`<site-feature-card>`), see {@link webComponentTag}. */
  tag: string;
  /** POSIX path relative to the project: `components/site-header.html`. */
  file: string;
  /** The pages that include it (directly or through another partial), in path order. */
  pages: string[];
  /** Every use across those pages. */
  uses: number;
  /** Uses per page. */
  usesByPage: Record<string, number>;
  /** "2 pages" when each page uses it once, else "5 uses" (C07). */
  label: string;
}

export interface PageSource {
  /** POSIX path relative to the project. */
  file: string;
  html: string;
}

const INCLUDE = /<html-include\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
const MAX_DEPTH = 16;

/** The partial files `html` (at `from`) includes directly, once per `<html-include>`. */
export function includesIn(html: string, from: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(INCLUDE)) {
    const src = parseAttributes(m[1]!).get("src");
    const file = src ? resolveRef(from, src) : null;
    if (file) out.push(file);
  }
  return out;
}

/** "1 page", "2 pages", or "5 uses" when some page uses it more than once. */
export function sectionLabel(pages: number, uses: number): string {
  if (uses > pages) return `${uses} uses`;
  return `${pages} ${pages === 1 ? "page" : "pages"}`;
}

/**
 * The shared sections of `partials` as used by `pages`, in C07's order: on the most pages first; on as many pages,
 * a section used once per page ("2 pages") before a repeated part ("5 uses"); then the order the pages first include
 * them (the header before the footer). Unused partials have 0 pages and come last, in path order.
 */
export function sectionsOf(pages: readonly PageSource[], partials: readonly Partial[]): SharedSection[] {
  const byFile = new Map(partials.map((p) => [p.file, p] as const));
  const counts = new Map<string, Map<string, number>>(partials.map((p) => [p.file, new Map()] as const));
  const seen = new Map<string, number>(); // file -> the order it was first included in, across the pages
  const visit = (html: string, from: string, page: string, depth: number) => {
    if (depth > MAX_DEPTH) return; // an include loop: stop counting, the page shows "Missing partial"
    for (const file of includesIn(html, from)) {
      const partial = byFile.get(file);
      if (!partial) continue;
      const perPage = counts.get(file)!;
      perPage.set(page, (perPage.get(page) ?? 0) + 1);
      if (!seen.has(file)) seen.set(file, seen.size);
      // `scripts/include.js` resolves a nested src against the page, as the browser does for fetched markup.
      visit(partial.html, page, page, depth + 1);
    }
  };
  for (const page of pages) visit(page.html, page.file, page.file, 0);
  const sections = partials.map((p) => {
    const perPage = counts.get(p.file)!;
    const pageList = [...perPage.keys()].sort();
    const uses = [...perPage.values()].reduce((a, b) => a + b, 0);
    return {
      name: path.posix.basename(p.file).replace(/\.html?$/i, ""),
      tag: webComponentTag(p.file),
      file: p.file,
      pages: pageList,
      uses,
      usesByPage: Object.fromEntries(pageList.map((f) => [f, perPage.get(f)!])),
      label: sectionLabel(pageList.length, uses),
    };
  });
  const first = (s: SharedSection) => seen.get(s.file) ?? Number.MAX_SAFE_INTEGER;
  const repeated = (s: SharedSection) => (s.uses > s.pages.length ? 1 : 0);
  // Array.prototype.sort is stable, so unused partials keep their path order.
  return sections.sort((a, b) => b.pages.length - a.pages.length || repeated(a) - repeated(b) || first(a) - first(b));
}

/** The pages of a project folder (`.html` files with `<html>`), skipping dotted paths and inspa's own folders. */
export function readPages(dir: string): PageSource[] {
  const root = realpathSync(dir);
  const skip = new Set<string>([...NEVER_SHIPPED, "components"]);
  const out: PageSource[] = [];
  const walk = (abs: string, rel: string) => {
    let names: string[];
    try {
      names = readdirSync(abs).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (name.startsWith(".") || (!rel && skip.has(name))) continue;
      const a = path.join(abs, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = statSync(a);
      if (st.isDirectory()) walk(a, r);
      else if (/\.html?$/i.test(name)) {
        const html = readFileSync(a, "utf8");
        if (isPage(html)) out.push({ file: r, html });
      }
    }
  };
  walk(root, "");
  return out;
}

/**
 * The shared sections of the HTML/CSS project at `dir` that at least one page includes. `pageFiles` (POSIX, relative)
 * names the pages to count, so a host can pass the pages it shows as screens; left out, every page in the folder.
 */
export function sharedSections(dir: string, pageFiles?: readonly string[]): SharedSection[] {
  const pages = pageFiles
    ? pageFiles.flatMap((file) => {
        try {
          return [{ file, html: readFileSync(path.join(dir, ...file.split("/")), "utf8") }];
        } catch {
          return []; // listed a moment ago; gone now
        }
      })
    : readPages(dir);
  return sectionsOf(pages, readPartials(dir)).filter((s) => s.uses > 0);
}
