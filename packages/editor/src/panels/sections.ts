/**
 * Screens › Shared sections (#1413, master doc › C07-HtmlCss): an HTML/CSS project's partials, listed under the
 * pages with a diamond and C07's count ("2 pages", "6 uses"). A row's click goes to the first page frame on the
 * canvas that has the section, as a screen row's click does, and selects the section on it (chip `<site-header>`).
 * A project with none (React, Ledgerly) shows no group.
 */
import type { Frame, SharedSection } from "../doc.js";
import { overlayLink } from "../layers/overlayLink.js";
import type { ViewStore } from "../view.js";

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

/** How often, and how many times, a row's click looks for the section on a page that is still coming live. */
export const SECTION_SELECT_EVERY_MS = 150;
export const SECTION_SELECT_TRIES = 40;

/**
 * Selects `section` on the frame `frameId` (its first use there), as soon as the page has drawn it: at once when the
 * frame is live, else when its boxes arrive. Gives up when another frame gets selected meanwhile, or after about 6 s.
 * Returns the cancel.
 */
export function selectSectionOn(
  view: ViewStore,
  frameId: string,
  section: SharedSection,
  every = SECTION_SELECT_EVERY_MS,
  tries = SECTION_SELECT_TRIES,
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let left = tries;
  const attempt = () => {
    timer = null;
    if (view.getState().selected !== frameId) return;
    const link = overlayLink(view);
    const ref = link?.sectionRef?.(frameId, section) ?? null;
    if (ref && link) {
      const cur = link.store.getState().selection;
      if (!(cur.length === 1 && cur[0]!.frameId === frameId && cur[0]!.src === ref.src && cur[0]!.nth === ref.nth)) link.store.getState().select(ref);
      return;
    }
    if (--left > 0) timer = setTimeout(attempt, every);
  };
  attempt();
  return () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
}
