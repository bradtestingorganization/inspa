/**
 * Make this ×3 on a shared HTML section (DX-14, #1601; master doc › C07-HtmlCss, PF-Explore). With `<site-header>`
 * selected in an HTML/CSS project, the composer's ×3 doesn't ask for three variants of the page: it asks the daemon
 * for three HTML takes of the section's own file (`POST /api/explore-drafts` with `parent: { route, file }`), which land
 * as one explore set (A, B, C, each with Pick) beside the page, previewed in place. Make it real on the pick writes
 * the section's file back, so every page that includes it changes (one undo step, #1684).
 *
 * Pure: `sectionTakesAsk` says whether a prompt is that ask and builds its body; the host posts it.
 */

/** The parts of a composer prompt this needs (the editor's `ComposerPrompt`). */
export interface SectionPromptLike {
  text: string;
  x3: boolean;
  target: { section?: string; element?: { src: string } };
}

/** The body `POST /api/explore-drafts` takes for a section's three takes. */
export interface SectionTakesAsk {
  prompt: string;
  takes: 3;
  name: string;
  parent: { route: string; file: string };
}

/** The file of a `data-inspa-src` (`components/site-header.html:3:5`, with or without a column). */
const fileOf = (src: string): string => src.split("#")[0]!.replace(/:\d+(?::\d+)?$/, "");

/**
 * The explore-drafts ask for a ×3 prompt on a shared HTML section on the page at `route`, or null when the prompt is
 * anything else (one take, no section, a section written in a file that isn't HTML, a path that leaves the project).
 * The set is named for the section (`site-header` → takes `site-header-a`, `-b`, `-c`).
 */
export function sectionTakesAsk(p: SectionPromptLike, route: string): SectionTakesAsk | null {
  const section = p.target.section;
  const src = p.target.element?.src;
  if (!p.x3 || !section || !src || !route.startsWith("/")) return null;
  const file = fileOf(src.trim());
  if (!/\.html?$/i.test(file) || file.startsWith("/") || file.split("/").includes("..")) return null;
  const name =
    section
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "section";
  return { prompt: p.text, takes: 3, name, parent: { route, file } };
}

/**
 * What the toast says once the takes are on the canvas: the section by its tag, and how many pages the pick changes,
 * said once (C07's "3 pages"; `pages` from `GET /api/sections`). Without a count it says "every page that has it". No
 * closing full stop: toasts drop it.
 */
export function sectionTakesMade(section: string, pages?: number): string {
  const where = pages && pages > 1 ? `all ${pages} pages` : pages === 1 ? "the 1 page that has it" : "every page that has it";
  return `Made 3 takes of <${section}> to pick from. The one you make real changes ${where}`;
}

/** How many pages include `section`, from `GET /api/sections`' answer (`{ sections: [{ name, pages }] }`); undefined if unknown. */
export function sectionPageCount(answer: unknown, section: string): number | undefined {
  const list = (answer as { sections?: unknown } | null)?.sections;
  if (!Array.isArray(list)) return undefined;
  const row = list.find((s) => (s as { name?: unknown })?.name === section) as { pages?: unknown } | undefined;
  return Array.isArray(row?.pages) ? row.pages.length : undefined;
}
