/**
 * Screens › Shared sections (#1413, master doc › C07-HtmlCss): an HTML/CSS project's partials, listed under the
 * pages with a diamond and C07's count ("2 pages", "6 uses"). A row's click goes to the first page frame on the
 * canvas that has the section, as a screen row's click does. A project with none (React, Ledgerly) shows no group.
 */
import type { Frame, SharedSection } from "../doc.js";

export const SHARED_SECTIONS_TITLE = "Shared sections";

/** A section row: the section and the frame its click goes to (the first page on the canvas that has it), if any. */
export interface SectionRow {
  section: SharedSection;
  frame: Frame | null;
}

/** The route the static server gives a page file: `index.html` is `/`, any other is `/<file>` (`/pricing.html`). */
export function pageRoute(page: string): string {
  const p = page.replace(/^\/+/, "");
  return p === "index.html" ? "/" : `/${p}`;
}

function routeKey(route: string): string {
  const r = route.split(/[?#]/)[0] ?? "";
  return r === "/index.html" ? "/" : r;
}

/** One row per section, each with the first frame (in Screens order) whose page includes it; states and drafts aside. */
export function sectionRows(sections: readonly SharedSection[] | undefined, frames: readonly Frame[]): SectionRow[] {
  if (!sections?.length) return [];
  const screens = frames.filter((f) => !f.draft && !f.stateOf);
  return sections.map((section) => {
    const routes = new Set(section.pages.map(pageRoute));
    return { section, frame: screens.find((f) => routes.has(routeKey(f.route))) ?? null };
  });
}
