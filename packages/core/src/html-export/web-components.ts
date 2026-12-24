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
import { isPage } from "./site.js";

export interface Partial {
  /** POSIX path relative to the project, e.g. `components/feature-card.html`. */
  file: string;
  html: string;
}

/** `components/feature-card.html` → `site-feature-card`; `components/site-header.html` → `site-header`. */
export function webComponentTag(file: string): string {
  const kebab = htmlComponentName(file)
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
    .toLowerCase();
  return kebab.startsWith("site-") ? kebab : `site-${kebab}`;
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
