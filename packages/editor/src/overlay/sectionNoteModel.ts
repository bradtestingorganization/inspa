/**
 * C07's canvas note (#1413, master doc › C07-HtmlCss): the first time a shared section of an HTML/CSS project is
 * selected, a quiet note says what it is: "<site-header> is a shared section. Edit it once, it changes on all 2
 * pages." It shows once per project: the project is remembered in this browser when the note first shows, so a
 * reload or a later selection doesn't bring it back. Storage can be missing or throw (a private window, blocked site
 * data): then it shows once per window.
 */
import type { SharedSection } from "../doc.js";

const KEY = "inspa.editor.section-note-seen:";

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** This window's memory, for when storage is blocked. */
const seenHere = new Set<string>();

/** Whether the note has already shown in `project` (no project: never remembered, so it shows once per window). */
export function noteSeen(project: string | null, store: Storage | null = storage()): boolean {
  const key = project ?? "";
  if (seenHere.has(key)) return true;
  if (!project || !store) return false;
  try {
    return store.getItem(KEY + project) === "1";
  } catch {
    return false;
  }
}

/** Remember that the note showed in `project`. */
export function markNoteSeen(project: string | null, store: Storage | null = storage()): void {
  seenHere.add(project ?? "");
  if (!project || !store) return;
  try {
    store.setItem(KEY + project, "1");
  } catch {
    // Remembered for this window only.
  }
}

/** Test hook: forget this window's memory. */
export function resetNoteMemory(): void {
  seenHere.clear();
}

/** C07's words: "<site-header> is a shared section. Edit it once, it changes on all 2 pages." */
export function sectionNoteText(section: Pick<SharedSection, "name" | "pages">): string {
  const n = section.pages.length;
  const where = n === 1 ? "on its 1 page" : `on all ${n} pages`;
  return `<${section.name}> is a shared section. Edit it once, it changes ${where}.`;
}
