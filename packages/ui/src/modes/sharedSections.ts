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
export const SECTION_SCOPE = "all pages";
export const SECTION_COMPOSER_PLACEHOLDER = "Describe a change to every page";
export const SHARED_SECTIONS_TITLE = "Shared sections";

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

/** The file part of a `data-inspa-src` stamp (`components/x.html:3:5` → `components/x.html`), or null. */
export function stampFile(src: string | null | undefined): string | null {
  const m = /^(.+?):\d+(?::\d+)?$/.exec(src?.trim() ?? "");
  return m ? m[1]! : null;
}

/** The section a stamped element belongs to, or null when it is the page's own markup. */
export function sectionForStamp(sections: readonly SharedSectionInfo[], src: string | null | undefined): SharedSectionInfo | null {
  const file = stampFile(src);
  return (file && sections.find((s) => s.file === file)) || null;
}

/** The chip and inspector header: `<site-header>`. */
export function sectionChip(section: Pick<SharedSectionInfo, "name">): string {
  return `<${section.name}>`;
}

/** C07's canvas note, shown the first time a section is selected in a project. */
export function sectionNote(section: Pick<SharedSectionInfo, "name" | "pages">): string {
  const n = section.pages.length;
  const where = n === 1 ? "on its 1 page" : `on all ${n} pages`;
  return `${sectionChip(section)} is a shared section. Edit it once, it changes ${where}.`;
}

/** "Used on" (IN-11): "2 pages". */
export function sectionUsedOn(section: Pick<SharedSectionInfo, "pages">): string {
  const n = section.pages.length;
  return `${n} ${n === 1 ? "page" : "pages"}`;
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

/** The first page that has the section (a Screens row's click selects it there), or null. */
export function firstPageWith(section: Pick<SharedSectionInfo, "pages">, pageOrder: readonly string[]): string | null {
  return pageOrder.find((p) => section.pages.includes(p)) ?? section.pages[0] ?? null;
}
