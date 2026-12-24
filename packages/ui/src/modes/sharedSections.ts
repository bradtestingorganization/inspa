/**
 * Shared sections on the canvas (#1413, master doc › C07-HtmlCss; Decisions › HTML/CSS projects, P2-5): what the
 * host needs to show an HTML/CSS project's partials as sections. The list comes from `GET /api/sections` (the
 * core model, `sharedSections`); these helpers resolve a selection to its section and hold C07's words.
 *
 * - A selected element carries `data-inspa-src="components/site-header.html:3:5"` (the static server stamps
 *   partials with their own file), so a selection inside an included section resolves to the section by file.
 * - The chip and inspector header read `<site-header>`, the scope chip "all pages", the composer placeholder
 *   "Describe a change to every page", and the canvas note says it changes on every page that has it.
 * No git words: an HTML/CSS folder with no repo is a draft file (SY-3).
 */
export const SECTIONS_API_PATH = "/api/sections";

/** One shared section as `GET /api/sections` sends it. */
export interface SharedSectionInfo {
  name: string;
  tag: string;
  file: string;
  pages: string[];
  uses: number;
  usesByPage: Record<string, number>;
  label: string;
}

/** The sections from a `GET /api/sections` reply; anything else (a React project, an old host) is none. */
export function readSections(reply: unknown): SharedSectionInfo[] {
  const list = (reply as { sections?: unknown } | null)?.sections;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (s): s is SharedSectionInfo =>
      !!s &&
      typeof s === "object" &&
      typeof (s as SharedSectionInfo).name === "string" &&
      typeof (s as SharedSectionInfo).file === "string" &&
      Array.isArray((s as SharedSectionInfo).pages),
  );
}
